"""2.4.0 stage 1 (Token and Context §1, shared contracts): what a run's provider calls, chain and coverage record,
and what the host tells its clients it can do. What these prove:

- each provider call whose usage was reported leaves one attempt row, numbers only, unknown fields null;
- recording the same run again replaces its rows, and a replayed provider response id is one row;
- a run knows the first run of its chain, through any depth, and its trigger and transport;
- an older database gains the new columns and table by name, without a version bump, and keeps its rows;
- deleting a chat, wiping chats and the run cap take the attempts with the runs;
- the run detail says when attempts are unknown (a run recorded before 2.4.0) rather than "no calls";
- bot usage totals say how many runs are missing token figures (S3), as they already do for cost;
- the host advertises only registered features, at their defaults unless the install setting turns one, and a
  stale or wrong-typed setting changes nothing.
"""
import asyncio
import os
import sqlite3
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_data_support import TestDataDirectory
environment = TestDataDirectory("jarvis-run-attempts-")
os.environ["JARVIS_DATA_DIR"] = environment.name

from core import host_features, runs, session_manager_store as store, settings  # noqa: E402
from routes import phone_app_routes, run_routes  # noqa: E402
from services import bot_usage  # noqa: E402
from feature_isolation import BETA2, BETA3  # noqa: E402

K = runs.EventKind


def finished_run(context, usages, *, models=(), response_ids=(), complete=True):
    tally = runs.Tally()
    for n, raw in enumerate(usages):
        item = runs.usage_event(raw, model=models[n] if n < len(models) else None,
                                response_id=response_ids[n] if n < len(response_ids) else None)
        if item is not None:
            tally.add(item)
    tally.add(runs.text("done"))
    tally.add(runs.result(complete))
    runs.record(context, tally, "finished")
    return tally


class Attempts(unittest.TestCase):
    def test_one_row_per_reported_call_numbers_only(self):
        context = runs.RunContext("chat", session_id="s-attempts", model_kind="api", model="m-1")
        finished_run(context, [{"prompt_tokens": 100, "completion_tokens": 20},
                               {"input_tokens": 50, "output_tokens": 5, "cache_read_input_tokens": 40}],
                     models=["m-2", None])
        rows = store.run_attempts(context.run_id)
        self.assertEqual([r["seq"] for r in rows], [0, 1])
        self.assertEqual(rows[0]["id"], f"{context.run_id}:0")
        self.assertEqual((rows[0]["input_tokens"], rows[0]["output_tokens"]), (100, 20))
        self.assertEqual((rows[0]["model"], rows[1]["model"]), ("m-2", "m-2"))  # the model the provider named last
        self.assertEqual({r["transport"] for r in rows}, {"api"})
        self.assertIsNotNone(rows[0]["at"])
        self.assertIsNone(rows[0]["response_id"])
        self.assertIsNone(rows[0]["cache_write_tokens"])  # not reported: null, never zero
        self.assertEqual(set(rows[0]), set(store._ATTEMPT_COLUMNS) - {"run_id"})

    def test_a_call_that_reported_nothing_leaves_no_row_and_the_run_says_incomplete(self):
        context = runs.RunContext("chat", session_id="s-none")
        finished_run(context, [None], complete=False)
        self.assertEqual(store.run_attempts(context.run_id), [])
        self.assertEqual(store.get_run(context.run_id)["usage_complete"], 0)

    def test_recording_again_replaces_and_a_replayed_response_is_one_row(self):
        context = runs.RunContext("chat", session_id="s-replay")
        finished_run(context, [{"input_tokens": 10, "output_tokens": 1}] * 2, response_ids=["resp-1", "resp-1"])
        self.assertEqual([r["id"] for r in store.run_attempts(context.run_id)], [f"{context.run_id}:resp-1"])
        finished_run(context, [{"input_tokens": 10, "output_tokens": 1}, {"input_tokens": 7, "output_tokens": 2}],
                     response_ids=["resp-1", "resp-2"])
        rows = store.run_attempts(context.run_id)
        self.assertEqual([r["response_id"] for r in rows], ["resp-1", "resp-2"])

    def test_a_chain_knows_its_first_run(self):
        top = runs.RunContext("chat", session_id="s-chain", trigger="person")
        child = runs.RunContext("helper", parent_run_id=top.run_id)
        grandchild = runs.RunContext("helper", parent_run_id=child.run_id)
        self.assertEqual(top.root_run_id, top.run_id)
        self.assertEqual((child.root_run_id, grandchild.root_run_id), (top.run_id, top.run_id))
        stranger = runs.RunContext("helper", parent_run_id="gone-parent")  # parent not in this process
        self.assertEqual(stranger.root_run_id, "gone-parent")
        explicit = runs.RunContext("task", root_run_id="named-root")
        self.assertEqual(explicit.root_run_id, "named-root")
        finished_run(top, [{"input_tokens": 1, "output_tokens": 1}])
        finished_run(grandchild, [{"input_tokens": 1, "output_tokens": 1}])
        self.assertEqual(store.get_run(grandchild.run_id)["root_id"], top.run_id)
        self.assertEqual(store.get_run(top.run_id)["trigger_kind"], "person")

    def test_the_root_registry_stays_bounded(self):
        with patch.object(runs, "ROOTS_KEPT", 5):
            for _ in range(20):
                runs.RunContext("helper")
            self.assertLessEqual(len(runs._ROOTS), 5)

    def test_deleting_a_chat_takes_its_attempts(self):
        context = runs.RunContext("chat", session_id="s-delete")
        finished_run(context, [{"input_tokens": 3, "output_tokens": 1}])
        self.assertTrue(store.run_attempts(context.run_id))
        store.delete_session("s-delete")
        self.assertEqual(store.run_attempts(context.run_id), [])

    def test_the_run_cap_takes_the_oldest_runs_attempts(self):
        first = runs.RunContext("task", started_at=1.0)
        finished_run(first, [{"input_tokens": 3, "output_tokens": 1}])
        with patch.object(store, "RUNS_KEPT", 1):
            finished_run(runs.RunContext("task"), [{"input_tokens": 3, "output_tokens": 1}])
        self.assertIsNone(store.get_run(first.run_id))
        self.assertEqual(store.run_attempts(first.run_id), [])

    def test_runs_made_on_many_threads_never_fail(self):
        import threading
        errors = []

        def make():
            try:
                for _ in range(300):
                    runs.RunContext("helper")
            except Exception as error:  # a trim race used to raise KeyError here
                errors.append(error)
        with patch.object(runs, "ROOTS_KEPT", 8):
            threads = [threading.Thread(target=make) for _ in range(8)]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
            self.assertEqual(errors, [])
            self.assertLessEqual(len(runs._ROOTS), 8)

    def test_a_run_cut_short_has_unknown_attempts(self):
        context = runs.RunContext("task")
        runs.record(context, runs.Tally(), "failed")  # as a restart or a spend cap records it: no usage at all
        detail = asyncio.run(run_routes.get_run(context.run_id, user="admin"))
        self.assertEqual((detail["attempts"], detail["attempts_known"]), ([], False))

    def test_the_run_detail_says_when_attempts_are_unknown(self):
        context = runs.RunContext("task")
        finished_run(context, [{"input_tokens": 3, "output_tokens": 1}])
        detail = asyncio.run(run_routes.get_run(context.run_id, user="admin"))
        self.assertTrue(detail["attempts_known"])
        self.assertEqual(len(detail["attempts"]), 1)
        old = {"id": "pre-240", "surface": "task", "outcome": "finished", "started_at": 2.0, "ended_at": 3.0}
        store.record_run(old)  # as a 2.3 build wrote it: no chain, no attempts
        detail = asyncio.run(run_routes.get_run("pre-240", user="admin"))
        self.assertEqual((detail["attempts"], detail["attempts_known"]), ([], False))


class OlderDatabase(unittest.TestCase):
    def test_columns_and_table_are_added_by_name_and_rows_kept(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        conn.execute("CREATE TABLE runs (id TEXT PRIMARY KEY, surface TEXT NOT NULL, outcome TEXT NOT NULL)")
        conn.execute("INSERT INTO runs VALUES ('old-run', 'chat', 'finished')")
        conn.execute("CREATE TABLE run_attempts (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, seq INTEGER NOT NULL)")
        # An older build deleted a run without knowing its attempts: the orphan goes, the live run's stays.
        conn.executemany("INSERT INTO run_attempts VALUES (?, ?, 0)", [("gone:0", "gone"), ("old-run:0", "old-run")])
        store._ensure_chain_columns(conn)
        self.assertEqual([r[0] for r in conn.execute("SELECT id FROM run_attempts")], ["old-run:0"])
        store._ensure_chain_columns(conn)  # twice is harmless
        columns = {r["name"] for r in conn.execute("PRAGMA table_info(runs)")}
        self.assertTrue({"root_id", "trigger_kind", "transport"} <= columns)
        row = conn.execute("SELECT * FROM runs WHERE id = 'old-run'").fetchone()
        self.assertEqual((row["outcome"], row["root_id"], row["transport"]), ("finished", None, None))

    def test_no_version_bump(self):
        self.assertEqual(store.SCHEMA_VERSION, 12)

    def test_a_23_style_write_still_works_against_the_new_table(self):
        old_columns = [c for c in store._RUN_COLUMNS if c not in {n for n, _ in store.CHAIN_COLUMNS}]
        with store._LOCK:
            conn = store._connect()
            with store._atomic(conn):
                conn.execute(f"INSERT OR REPLACE INTO runs ({', '.join(old_columns)}) VALUES "
                             f"({', '.join('?' for _ in old_columns)})",
                             tuple({"id": "w23", "surface": "chat", "outcome": "finished"}.get(c) for c in old_columns))
        self.assertEqual(store.get_run("w23")["outcome"], "finished")


class ChatCoverage(unittest.TestCase):
    def test_chat_totals_count_runs_with_per_call_detail(self):
        from core import session_usage
        result = session_usage.totals([{"root_id": "r", "usage_complete": 1, "input_tokens": 1},
                                       {"root_id": "r", "usage_complete": 0, "input_tokens": 1},
                                       {"root_id": None, "usage_complete": 1, "input_tokens": 2}, {}])
        self.assertEqual((result["runs"], result["attempts_known_runs"]), (4, 1))


class BotUsageCoverage(unittest.TestCase):
    def test_runs_missing_token_figures_are_counted(self):
        rows = [{"tokens": {"input": 10, "output": 2}, "cost_usd": 0.1},
                {"tokens": {"input": None, "output": 3}, "cost_usd": None},
                {"tokens": {}, "cost_usd": 0.2},
                {"tokens": None}]
        result = bot_usage.totals(rows)
        self.assertEqual(result["tokens"], 15)  # what was reported, as before
        self.assertEqual(result["unknown_token_runs"], 3)
        self.assertEqual(result["unknown_cost_runs"], 2)

    def test_complete_runs_report_zero_unknown(self):
        self.assertEqual(bot_usage.totals([{"tokens": {"input": 1, "output": 1}}])["unknown_token_runs"], 0)
        self.assertEqual(bot_usage.totals([])["unknown_token_runs"], 0)


class HostFeatures(unittest.TestCase):
    def setUp(self):
        self.saved = dict(host_features.FEATURES)
        self.addCleanup(lambda: (host_features.FEATURES.clear(), host_features.FEATURES.update(self.saved),
                                 settings.update_settings(host_features={})))

    def test_every_feature_is_off_until_turned_on(self):
        self.assertTrue(self.saved)
        # The features deliberately on by default; everything else stays off until turned on.
        on_by_default = {
            "plan_approval_hash",       # the approval is bound to the plan's hash
            "connector_space_names",    # connector spaces keep their names (2.4.0)
            "home_scenes",              # the painted Home scenes (2.4.0)
            *BETA2,                     # the field reports' features and remote updating (beta 2, David 2026-12-22)
            *(name for names in BETA3.values() for name in names.split()),     # what is finished, area by area (beta 3)
        }
        self.assertEqual({name for name, on in self.saved.items() if on}, on_by_default)
        self.assertEqual(phone_app_routes._server()["features"], {name: name in on_by_default for name in self.saved})

    def test_defaults_overrides_and_stale_settings(self):
        host_features.FEATURES.clear()
        host_features.FEATURES.update({"studio_conflicts": True, "chat_item_ids": False})
        self.assertEqual(host_features.advertised(), {"chat_item_ids": False, "studio_conflicts": True})
        settings.update_settings(host_features={"chat_item_ids": True, "studio_conflicts": "no", "made_up": True})
        self.assertTrue(host_features.enabled("chat_item_ids"))
        self.assertTrue(host_features.enabled("studio_conflicts"))  # a wrong type keeps the default
        self.assertFalse(host_features.enabled("made_up"))  # not registered: never on
        self.assertNotIn("made_up", host_features.advertised())
        settings.update_settings(host_features=["not", "a", "map"])
        self.assertEqual(host_features.advertised(), {"chat_item_ids": False, "studio_conflicts": True})

    def test_the_phone_session_keeps_its_fields(self):
        server = phone_app_routes._server()
        self.assertEqual(server["name"], "Kairos")
        self.assertIn("version", server)
        self.assertIsInstance(server["features"], dict)


class AttemptDetail(unittest.TestCase):
    """2.4.0 Token §1, audit row 1: each attempt's status, duration and purpose, and rows written per call."""

    def test_status_duration_and_purpose_per_call(self):
        context = runs.RunContext("chat", session_id="s-detail", model_kind="api", model="m-1")
        tally = runs.Tally()
        tally._call_began = context.started_at
        tally.add(runs.usage_event({"prompt_tokens": 10, "completion_tokens": 2}))
        tally.add(runs.tool_started("c1", "read_repo_file", {}))
        tally.add(runs.tool_finished("c1", True, "ok"))
        tally.add(runs.usage_event({"prompt_tokens": 30, "completion_tokens": 3}))
        tally.add(runs.usage_event({"prompt_tokens": 31, "completion_tokens": 1}))
        tally.add(runs.result(True))
        runs.record(context, tally, "finished")
        rows = store.run_attempts(context.run_id)
        self.assertEqual([r["purpose"] for r in rows], ["reply", "tool_round", "continue"])
        self.assertEqual({r["status"] for r in rows}, {"ok"})
        self.assertTrue(all(isinstance(r["seconds"], float) and r["seconds"] >= 0 for r in rows))

    def test_a_side_run_names_its_own_purpose(self):
        context = runs.RunContext("chat", session_id="s-detail-2", model_kind="api", purpose="chat_summary")
        finished_run(context, [{"prompt_tokens": 5, "completion_tokens": 1}])
        self.assertEqual(store.run_attempts(context.run_id)[0]["purpose"], "chat_summary")

    def test_a_failed_primary_leaves_a_failed_row_with_null_counts(self):
        context = runs.RunContext("chat", session_id="s-detail-3", model_kind="api", model="m-1")
        runs.note_failed_call(context, "HTTP 503 service unavailable", context.started_at)
        finished_run(context, [{"prompt_tokens": 5, "completion_tokens": 1}])
        rows = store.run_attempts(context.run_id)
        self.assertEqual([r["status"] for r in rows], ["ok", "failed"])
        self.assertEqual(rows[1]["purpose"], "overload")
        self.assertIsNone(rows[1]["input_tokens"])
        self.assertIsNone(rows[1]["total_tokens"])

    def test_rows_are_written_as_each_call_reports_when_the_feature_is_on(self):
        context = runs.RunContext("chat", session_id="s-live", model_kind="api", model="m-1")
        tally = runs.Tally()
        tally.live = context
        with patch.object(host_features, "enabled", lambda name: name == "attempt_rows_live"):
            tally.add(runs.usage_event({"prompt_tokens": 10, "completion_tokens": 2}, response_id="r-1"))
            mid = store.run_attempts(context.run_id)
            self.assertEqual(len(mid), 1)           # written before the run ended
            self.assertEqual(mid[0]["id"], f"{context.run_id}:r-1")
            tally.add(runs.usage_event({"prompt_tokens": 20, "completion_tokens": 2}))
            tally.add(runs.result(True))
            runs.record(context, tally, "finished")
        rows = store.run_attempts(context.run_id)
        self.assertEqual(len(rows), 2)              # the final record rewrites, never adds
        self.assertEqual(sum(r["input_tokens"] for r in rows), 30)

    def test_off_nothing_is_written_until_the_run_ends(self):
        from core import host_features
        self.enterContext(patch.dict(host_features.FEATURES, {"attempt_rows_live": False}))
        context = runs.RunContext("chat", session_id="s-live-off", model_kind="api")
        tally = runs.Tally()
        tally.live = context
        tally.add(runs.usage_event({"prompt_tokens": 10, "completion_tokens": 2}))
        self.assertEqual(store.run_attempts(context.run_id), [])

    def test_an_older_attempts_table_gains_the_columns_by_name(self):
        path = Path(environment.name) / "older-attempts.db"
        conn = sqlite3.connect(path)
        conn.row_factory = sqlite3.Row
        conn.execute("CREATE TABLE runs (id TEXT PRIMARY KEY, started_at REAL)")
        conn.execute("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)")
        conn.execute("CREATE TABLE run_attempts (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, seq INTEGER NOT NULL)")
        conn.execute("INSERT INTO runs VALUES ('r', 1)")
        conn.execute("INSERT INTO run_attempts VALUES ('r:0', 'r', 0)")
        store._ensure_chain_columns(conn)
        names = {r["name"] for r in conn.execute("PRAGMA table_info(run_attempts)")}
        self.assertTrue({"status", "seconds", "purpose"} <= names)
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM run_attempts").fetchone()[0], 1)
        conn.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
