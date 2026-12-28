"""Audit row 30 (Token §6): a rollback rehearsal. Every Token and Context policy is turned on, a chat and a run with
attempt rows are stored, each policy is rolled back one at a time (core/token_rollback.py), and after every one the
stored history is byte for byte what it was, the policy reads off, and the others keep their setting.
Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_token_rollback.py"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

_DATA = tempfile.TemporaryDirectory(prefix="kairos-rollback-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from core import host_features, session_manager_store as store, settings, token_rollback  # noqa: E402
from core.session_manager import session_manager  # noqa: E402


def snapshot(sid, run_id):
    return json.dumps({"messages": session_manager.get_session(sid)["messages"],
                       "attempts": store.run_attempts(run_id)}, sort_keys=True, default=str)


class Rehearsal(unittest.TestCase):
    def setUp(self):
        settings.update_settings(host_features={name: True for name in token_rollback.POLICIES})
        self.sid = session_manager.create_session("rollback")["id"]
        for n in range(6):
            session_manager.append_message(self.sid, "user" if n % 2 == 0 else "assistant", f"message {n}")
        self.run_id = "rollback-run"
        store.record_run({"id": self.run_id, "session_id": self.sid, "surface": "chat", "outcome": "done", "started_at": 1.0, "ended_at": 2.0,
                          "detail": "{}"}, [], [{"id": "a1", "run_id": self.run_id, "seq": 0, "at": 1.5, "model": "m",
                                                   "input_tokens": 10, "output_tokens": 5}])

    def test_every_policy_is_known_to_host_features_and_starts_on_in_the_rehearsal(self):
        for name in token_rollback.POLICIES:
            self.assertTrue(host_features.enabled(name), name)

    def test_each_rollback_turns_only_its_own_policy_off_and_keeps_usage_history(self):
        before = snapshot(self.sid, self.run_id)
        self.assertIn('"a1"', before)
        names = list(token_rollback.POLICIES)
        for index, name in enumerate(names):
            done = token_rollback.rollback(name)
            self.assertTrue(done["was_on"])
            self.assertFalse(host_features.enabled(name), name)
            for other in names[index + 1:]:
                self.assertTrue(host_features.enabled(other), f"{other} changed when {name} rolled back")
            self.assertEqual(snapshot(self.sid, self.run_id), before, f"{name}: stored history changed")

    def test_a_second_rollback_is_harmless_and_an_unknown_name_is_refused(self):
        token_rollback.rollback("fit_offer")
        self.assertFalse(token_rollback.rollback("fit_offer")["was_on"])
        with self.assertRaises(ValueError):
            token_rollback.rollback("kip_outreach_live")

    def test_policies_that_remember_forget_when_rolled_back(self):
        from services import compaction_meter
        compaction_meter.discard(self.sid, "cancelled_stale")
        self.assertEqual(compaction_meter.stats(self.sid)["discarded"], 1)
        token_rollback.rollback("compaction_meter_guard")
        self.assertEqual(compaction_meter.stats(self.sid)["discarded"], 0)
        self.assertEqual(token_rollback.rollback("bot_context_delta")["forgot"], 2)

    def test_rollback_all_leaves_every_policy_off_and_the_chat_readable(self):
        before = snapshot(self.sid, self.run_id)
        token_rollback.rollback_all()
        self.assertFalse(any(host_features.enabled(n) for n in token_rollback.POLICIES))
        self.assertEqual(snapshot(self.sid, self.run_id), before)
        self.assertEqual(len(session_manager.effective_messages(self.sid)), 6)


if __name__ == "__main__":
    unittest.main(verbosity=1)
