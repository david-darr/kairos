"""Every feature works with whatever a person has connected (core/default_model.py): one table, feature by feature.
Real stores in a temporary folder; no model is called.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_any_model.py"""
import asyncio
import contextlib
import os
import sys
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory

_DATA = TestDataDirectory(prefix="kairos-any-model-")
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = os.path.join(_DATA.name, "vault")
os.makedirs(os.environ["JARVIS_VAULT_DIR"], exist_ok=True)

from core import accounts, default_model, model_endpoints, task_models, task_scheduler  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import (agent_handoff, bot_attention, bot_make_draft, bot_model_tiers, bot_record, bot_rooms, bot_side_jobs, bot_threads,  # noqa: E402
                      chat_bot_service, field_alerts, front_desk, front_desk_proactive, key_consent, kip_prep, limit_watch,
                      routine_access)
from services.agent_service import agent_service  # noqa: E402
from services.task_service import task_service  # noqa: E402

ME = bot_attention.legacy_owner()
REAL_TASK_BRAIN = task_scheduler._task_brain
KINDS = {"Claude": "claude_cli", "Codex": "codex_cli", "Antigravity": "antigravity_cli", "a key": "api", "local": "local"}
# What is connected, in that order -> what a feature uses when the person picked nothing.
TABLE = [((), None)] + [((name,), name) for name in KINDS] + [
    (("Codex", "a key"), "Codex"), (("a key", "Codex"), "Codex"), (("a key", "Antigravity"), "Antigravity"),
    (("a key", "local"), "local"), (("local", "Codex"), "Codex"), (("a key", "local", "Antigravity", "Codex"), "Codex"),
    # Who has Claude keeps it, wherever it stands in the list.
    (("Codex", "Claude"), "Claude"), (("a key", "local", "Codex", "Antigravity", "Claude"), "Claude")]


def connect(*names):
    """Exactly these connections, in this order. {name: id}"""
    for row in model_endpoints.list_endpoints():
        model_endpoints.delete_endpoint(row["id"])
    return {name: model_endpoints.create_endpoint(name, "http://127.0.0.1:9/v1" if KINDS[name] in ("api", "local") else "", "made-up",
                                                  "made-up-key" if KINDS[name] == "api" else None, KINDS[name])["id"] for name in names}


class Case(unittest.TestCase):
    def setUp(self):
        connect()
        self.bot = agent_service.create("Nora", role="Producer")
        self.limited, self.out = set(), set()
        for name, fake in (("blocked_until", lambda ident: 9e12 if ident in self.limited else None),
                           ("sign_in_problem", lambda ident: "its sign-in has run out" if ident in self.out else None)):
            patcher = patch.object(limit_watch, name, side_effect=fake)
            patcher.start()
            self.addCleanup(patcher.stop)
        # No test here may start a real model's program, not even one that fails before its repair.
        for start in ("asyncio.create_subprocess_exec", "anyio.open_process"):   # the second is how the Claude SDK starts its own
            patcher = patch(start, side_effect=AssertionError("a test started a real program"))
            patcher.start()
            self.addCleanup(patcher.stop)
        # Whether Claude Code is signed in on the computer the test runs on is not part of any case.
        patcher = patch.object(default_model, "claude_here", return_value=False)
        self.claude_here = patcher.start()
        self.addCleanup(patcher.stop)

    def tearDown(self):
        connect()
        agent_service.delete(self.bot["id"])

    def table(self, feature, rows=TABLE):
        """feature(ids) -> the id it uses, or None."""
        for names, want in rows:
            with self.subTest(connected=" + ".join(names) or "nothing"):
                ids = connect(*names)
                self.assertEqual(feature(ids), ids.get(want))


class Bots(Case):
    def test_a_bot_on_default(self):
        self.table(lambda ids: agent_service.chat_endpoint(self.bot))

    def test_the_bots_own_pick_wins(self):
        ids = connect("Claude", "a key")
        self.assertEqual(agent_service.chat_endpoint({**self.bot, "endpoint_id": ids["a key"]}), ids["a key"])

    def test_a_new_conversation(self):
        def feature(ids):
            if not ids:
                with self.assertRaisesRegex(ValueError, "(?i)connect a model"):
                    bot_threads.create_thread(self.bot, ME)
                return None
            return bot_threads.create_thread(self.bot, ME)["model_endpoint_id"]
        self.table(feature)

    def test_a_room_seat(self):
        self.table(lambda ids: agent_service.get(self.bot["id"]) and session_manager.get_session(self.seat())["model_endpoint_id"])

    def seat(self):
        room = bot_rooms.create(ME, "Studio " + os.urandom(3).hex(), bot_ids=[self.bot["id"]])
        return bot_rooms.ensure_seat(room["id"], self.bot["id"])

    def test_what_new_bots_are_told_they_use(self):
        self.table(lambda ids: bot_record.defaults_view([])["model_selection"]["endpoint_id"])
        connect("Codex")
        self.assertNotIn("Claude", bot_record.defaults_view([])["model_selection"]["source"])
        self.table(lambda ids: (bot_model_tiers.preferred(bot_model_tiers.connected()) or {}).get("id"))

    def test_its_background_jobs(self):
        self.table(lambda ids: next((e["endpoint"]["id"] for e in bot_side_jobs.engines_for(self.bot["id"], by_person=True)), None))
        # By themselves they never start on a key: BackgroundJobs.
        self.table(lambda ids: next((e["endpoint"]["id"] for e in bot_side_jobs.engines_for(self.bot["id"])), None),
                   [(names, None if want == "a key" else want) for names, want in TABLE])

    def test_a_bot_in_an_ordinary_chat_brings_a_model(self):
        def feature(ids):
            chat = session_manager.create_session("Plans", owner_user=ME)["id"]
            session_manager.set_model_endpoint(chat, next(iter(ids.values()), None))
            chat_bot_service._set(chat, self.bot)
            return session_manager.get_session(chat)["model_endpoint_id"]
        self.table(feature)


class Conversations(Case):
    """A bot's conversation made before anything was connected, Kip's above all (made when Kairos first starts)."""
    def empty(self, bot=None):
        ident = session_manager.create_session("Kip", owner_user=ME)["id"]
        agent_service.make_agent_chat(ident, bot or self.bot)
        self.assertIsNone(session_manager.get_session(ident)["model_endpoint_id"])
        return ident

    def test_it_gets_its_model_when_one_is_connected(self):
        for name in KINDS:
            with self.subTest(name):
                connect()
                chat = self.empty()
                ids = connect(name)
                self.assertEqual(session_manager.get_session(chat)["model_endpoint_id"], ids[name])

    def test_kips_own_does_too(self):
        front_desk.ensure()
        chat = front_desk.main_thread_id()
        self.assertIsNone(session_manager.get_session(chat)["model_endpoint_id"])
        ids = connect("Codex")
        self.assertEqual(session_manager.get_session(chat)["model_endpoint_id"], ids["Codex"])

    def test_one_that_was_left_empty_by_an_earlier_version(self):
        from services import chat_service
        chat = self.empty()
        ids = connect("Antigravity")
        clear = lambda: session_manager.set_model_endpoint(chat, None)
        clear()
        self.assertEqual((chat_service._resolve_endpoint(chat) or {}).get("id"), ids["Antigravity"], "at its next message")
        clear()
        front_desk.ensure_all()
        self.assertEqual(session_manager.get_session(chat)["model_endpoint_id"], ids["Antigravity"], "when Kairos starts")

    def test_what_the_person_picked_there_stays_and_an_ordinary_chat_gets_none(self):
        ids = connect("a key")
        chat = self.empty_with(ids["a key"])
        plain = session_manager.create_session("Mine", owner_user=ME)["id"]
        model_endpoints.create_endpoint("Claude", kind="claude_cli")
        self.assertEqual(session_manager.get_session(chat)["model_endpoint_id"], ids["a key"])
        self.assertIsNone(session_manager.get_session(plain)["model_endpoint_id"])

    def on(self, chat):
        return session_manager.get_session(chat)["model_endpoint_id"]

    def later(self, *names):
        """Connected one after another, the ones before stay."""
        return {name: model_endpoints.create_endpoint(name, "http://127.0.0.1:9/v1" if KINDS[name] in ("api", "local") else "", "made-up",
                                                      "made-up-key" if KINDS[name] == "api" else None, KINDS[name])["id"] for name in names}

    def test_one_that_was_given_a_key_moves_to_a_sign_in_connected_later(self):
        front_desk.ensure()
        session_manager.set_model_endpoint(front_desk.main_thread_id(), None)
        chats = [front_desk.main_thread_id(), self.empty()]
        key = self.later("a key")["a key"]
        chats.append(bot_threads.create_thread(self.bot, ME)["id"])     # made while there was only the key
        self.assertEqual([self.on(chat) for chat in chats], [key] * 3)
        for name in ("local", "Antigravity", "Codex", "Claude"):
            ident = self.later(name)[name]
            self.assertEqual([self.on(chat) for chat in chats], [ident] * 3, name)
        self.later("a key", "local", "Codex")
        self.assertEqual([self.on(chat) for chat in chats], [ident] * 3, "never to one that comes later in the rule")

    def test_the_key_the_person_picked_there_stays(self):
        key = self.later("a key")["a key"]
        picked, made, own = self.empty_with(key), bot_threads.create_thread(self.bot, ME)["id"], agent_service.create("Rosa", role="Editor")
        self.addCleanup(agent_service.delete, own["id"])
        session_manager.set_model_endpoint(made, key, "a-version")
        agent_service.update(own["id"], endpoint_id=key)
        hers = bot_threads.create_thread(agent_service.get(own["id"]), ME)["id"]
        self.later("Codex")
        self.assertEqual([self.on(chat) for chat in (picked, made, hers)], [key] * 3)

    def test_one_in_the_middle_of_an_answer_moves_when_it_is_over(self):
        from services import chat_service
        chat = self.empty()
        key = self.later("a key")["a key"]
        chat_service.claim_session(chat)
        codex = self.later("Codex")["Codex"]
        self.assertEqual(self.on(chat), key, "not under a running answer")
        chat_service.release_session(chat)
        self.assertEqual(self.on(chat), codex)

    def test_the_key_taken_away_before_the_sign_in_is_connected(self):
        chat = self.empty()
        model_endpoints.delete_endpoint(self.later("a key")["a key"])
        codex = self.later("Codex")["Codex"]
        self.assertEqual(self.on(chat), codex)
        model_endpoints.delete_endpoint(codex)
        self.later("a key")
        self.assertEqual(self.on(chat), codex, "never by itself from a sign-in to a key")

    def empty_with(self, endpoint):
        """A conversation in which the person picked this connection."""
        chat = bot_threads.create_thread(self.bot, ME)["id"]
        session_manager.set_model_endpoint(chat, endpoint)
        return chat


class Tasks(Case):
    def built(self, task):
        """The connection a run without a pick is built on; "Claude" for the plain Claude Code path it always had."""
        made = []

        class Claude:
            def __init__(self, **kw):
                made.append("Claude")
        with patch.object(task_scheduler, "Brain", Claude), \
                patch("services.chat_service._build_brain", side_effect=lambda ep, **kw: made.append(ep["id"]) or type("B", (), {})()):
            task_scheduler._task_brain(task)
        return made[0]

    def feature(self, task):
        def run(ids):
            if not ids:
                with self.assertRaisesRegex(ValueError, "(?i)connect a model"):
                    self.built(task)
                return None
            built = self.built(task)
            return ids.get("Claude", "Claude Code") if built == "Claude" else built
        return run

    def test_a_task_without_a_pick(self):
        self.table(self.feature({"id": "t1"}))

    def test_a_bots_card_or_routine(self):
        self.table(self.feature({"id": "t1", "agent_id": self.bot["id"]}))

    def test_its_use_and_its_limit_are_counted_on_that_connection(self):
        self.table(lambda ids: task_scheduler.task_endpoint_id({"id": "t1"}))
        ids = connect("Claude")
        model_endpoints.create_endpoint("Claude (Work)", kind="claude_cli")
        self.assertIsNone(task_scheduler.task_endpoint_id({"id": "t1"}), "two Claude sign-ins: not guessed, as before")

    def test_claude_code_signed_in_without_a_connection_still_runs_tasks(self):
        self.claude_here.return_value = True
        self.assertEqual(self.built({"id": "t1"}), "Claude")
        connect("a key")
        self.assertEqual(self.built({"id": "t1"}), "Claude", "never a key in its place")

    def brief(self, task):
        used = []

        async def generate(who, prompt, **kw):
            used.append(kw["engine"]["endpoint"]["id"])
            return type("R", (), {"text": "Your day.", "run_id": "r1"})()
        with patch.object(bot_side_jobs, "generate", side_effect=generate), patch.object(task_scheduler.task_service, "note_run"):
            asyncio.run(task_scheduler._tool_free_builtin(task, "Write it.", "daily_brief"))
        return used[0]

    def test_the_daily_brief(self):
        def run(ids):
            if not ids:
                with self.assertRaisesRegex(ValueError, "(?i)connect a model"):
                    self.brief({"id": "t1"})
                return None
            return self.brief({"id": "t1"})
        self.table(run)

    def test_the_daily_brief_says_so_when_the_named_connection_cannot_write_it(self):
        from core import host_features
        ids = connect("Codex", "a key")
        with patch.dict(host_features.FEATURES, {"side_jobs_any_model": False}):
            with self.assertRaisesRegex(ValueError, "Codex cannot write this"):
                self.brief({"id": "t1", "endpoint_id": ids["Codex"]})

    def test_the_daily_brief_uses_the_connection_the_person_named(self):
        ids = connect("a key", "Codex", "Antigravity", "Claude")
        for name in ids:
            with self.subTest(name):
                self.assertEqual(self.brief({"id": "t1", "endpoint_id": ids[name]}), ids[name], "never another in its place")


class MailTriage(Case):
    """Triage Email is switched on for everybody, so it has to run on whatever a person has, and leave them alone with nothing."""
    def setUp(self):
        super().setUp()
        from core import builtin_tasks, email_triage
        self.jobs, self.triage = builtin_tasks, email_triage
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.asked, self.mail = [], [{"id": "m1", "email": "me@example.test"}]
        self.read = Mock(return_value=[{"from": "Ann", "subject": "Contract due", "date": "d"}])

        async def generate(who, prompt, **kw):
            self.asked.append((kw["engine"]["endpoint"]["id"], kw["job"], prompt, kw["taint"].tainted))
            return SimpleNamespace(text="0 | needs a reply by Friday", run_id="r1")
        for patcher in (patch.object(email_triage, "TRIAGE_FILE", os.path.join(self.folder.name, "triage.json")),
                        patch.object(builtin_tasks.email_service, "list_accounts", side_effect=lambda: self.mail),
                        patch.object(builtin_tasks.email_service, "list_messages", self.read),
                        patch("core.brain.Brain.connect", AsyncMock(side_effect=AssertionError("a test reached a real model"))),
                        patch.object(bot_side_jobs, "generate", side_effect=generate)):
            patcher.start()
            self.addCleanup(patcher.stop)

    def run_it(self):
        self.asked.clear()
        said = asyncio.run(self.jobs.BUILTIN_TASKS["triage_email"]["run"]())
        return self.asked[0][0] if self.asked else None, said

    def saved(self, **more):
        made = task_service.create_task("Triage Email", "(built-in)", "daily", run_time="05:50", builtin_action="triage_email", **more)
        self.addCleanup(task_service.delete_task, made["id"])
        return made["id"]

    def test_it_runs_on_whatever_is_connected(self):
        self.table(lambda ids: self.run_it()[0])
        self.claude_here.return_value = True
        connect("a key")
        self.assertIsNone(self.run_it()[0], "Claude Code on this computer, never a key in its place")
        self.assertEqual(len(self.asked), 1)

    def test_the_model_only_reads_and_answers(self):
        connect("Codex")
        self.run_it()
        _, job, prompt, outside = self.asked[0]
        self.assertEqual((job, outside), ("triage_email", True))
        self.assertIn("Contract due", prompt)
        self.assertEqual([i["reason"] for i in self.triage.load()["items"]], ["needs a reply by Friday"])

    def test_the_model_the_person_named_for_it(self):
        ids = connect("Claude", "a key")
        self.saved(endpoint_id=ids["a key"])
        self.assertEqual(self.run_it()[0], ids["a key"])

    def test_with_nothing_connected_it_is_quiet_and_keeps_what_it_had(self):
        kept = self.triage.save([{"account": "me@example.test", "subject": "Kept"}], 3)
        task_id = self.saved()
        self.assertEqual(self.run_it()[0], None)
        with patch.object(task_scheduler.events, "emit") as told:
            asyncio.run(task_scheduler._run_task_tagged(task_service.get_task(task_id), "schedule"))
        self.assertNotIn("task.failed", [c.args[0] for c in told.call_args_list])
        self.assertFalse(task_service.get_task(task_id).get("last_error"))
        self.assertEqual((self.read.call_count, self.triage.load()), (0, kept), "no mail is read for nothing")

    def test_a_person_with_only_a_key_is_asked_only_when_there_is_mail(self):
        ids = connect("a key")
        job = {"id": "t", "builtin_action": "triage_email"}
        self.assertEqual(key_consent.asks(job)["id"], ids["a key"])
        self.mail = []
        self.assertIsNone(key_consent.asks(job), "it would not ask any model")

    def test_the_page_is_told_what_it_runs_on(self):
        from fastapi import HTTPException
        from routes import email_routes
        with patch.object(email_routes.auth_manager, "is_admin", return_value=True):
            page = lambda: asyncio.run(email_routes.get_triage(user="local"))
            for names, connect_first, key in (((), True, None), (("a key",), False, "a key"), (("Codex", "a key"), False, None), (("local",), False, None)):
                with self.subTest(names):
                    connect(*names)
                    self.assertEqual((page().get("connect"), page().get("key")), (default_model.CONNECT if connect_first else None, key))
            connect()
            with self.assertRaises(HTTPException) as refused:
                asyncio.run(email_routes.run_triage(user="local"))
            self.assertEqual((refused.exception.status_code, refused.exception.detail), (409, default_model.CONNECT))
            connect("Codex")
            self.assertEqual(len(asyncio.run(email_routes.run_triage(user="local"))["items"]), 1)


class NamedForTasks(Case):
    """A task without a pick may run on Claude Code itself, signed in on this computer and never connected: the pages say so."""
    def named(self):
        from routes import model_routes
        return asyncio.run(model_routes.tasks_default(user="local"))

    def test_the_page_names_what_a_task_runs_on(self):
        for names in ((), ("Codex",), ("a key",), ("Codex", "a key"), ("Claude",), ("Codex", "Claude")):
            for here in (False, True):
                with self.subTest(names=names, claude_code=here):
                    ids = connect(*names)
                    self.claude_here.return_value = here
                    said = self.named()
                    try:
                        runs_on = task_scheduler._default_endpoint()
                    except ValueError:
                        self.assertEqual(said, {"id": None, "name": None, "kind": None})
                        continue
                    if runs_on:
                        self.assertEqual(said["id"], runs_on)
                    elif "Claude" in names:
                        self.assertEqual(said["id"], ids["Claude"])
                    else:
                        self.assertEqual(said, {"id": None, "name": "Claude Code on this computer", "kind": "claude_cli"})


class OnAKey(Case):
    """AR128: what runs by itself does not start on an API key nobody chose for it. It waits, asks once, and one yes is enough."""

    def setUp(self):
        super().setUp()
        self.told = []
        for where, name, fake in ((field_alerts, "tell_owner_soon", lambda key, text, level="warning": self.told.append((key, text))),
                                  (task_scheduler, "_task_brain", self.brain),
                                  # A run copies its folder first; that would be a real one of the computer the test runs on.
                                  (task_scheduler.file_checkpoints, "around_turn", lambda *a, **k: contextlib.nullcontext())):
            patcher = patch.object(where, name, fake)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.addCleanup(lambda: Path(accounts.own("unattended_keys.json")).unlink(missing_ok=True))
        self.ran = []

    def brain(self, task, session_id=None):
        self.ran.append(task["name"])
        return SimpleNamespace(session_id=None, model=None, connect=self.nothing, disconnect=self.nothing)

    async def nothing(self):
        pass

    def task(self, name="Invoices", **more):
        made = task_service.create_task(name, "Check them.", "interval", interval_seconds=3600, **more)
        self.addCleanup(task_service.delete_task, made["id"])
        return made["id"]

    def run_it(self, task_id, source="schedule"):
        self.ran.clear()

        async def done(brain, prompt, task, surface, used=None):
            return "Done."
        with patch.object(task_scheduler, "complete", done):
            asyncio.run(task_scheduler._run_task_tagged(task_service.get_task(task_id), source))
        return bool(self.ran)

    def paused(self, task_id):
        task = task_service.get_task(task_id)
        return bool(task.get("access_paused")) and not task["enabled"]


class UnwatchedOnAKey(OnAKey):
    def test_only_a_key_waits_and_goes_on_after_one_yes(self):
        ids = connect("a key")
        first, second = self.task(), self.task("Report")
        self.assertFalse(self.run_it(first))
        self.assertTrue(self.paused(first))
        self.assertFalse(self.run_it(second))
        self.assertEqual(len(dict(self.told)), 1, "asked once: an alert with the same key is sent once (field_alerts)")
        text = self.told[0][1]
        for word in ("a key", "costs money each time", "Invoices"):
            self.assertIn(word, text)
        check = task_service.get_task(first)["access_check"]
        self.assertEqual([(p["fix_kind"], p["target"], p["what"]) for p in check["problems"]], [("key", ids["a key"], "a key")])
        self.assertTrue(routine_access.allow_key(first)["turned_on"])
        for task_id in (first, second):
            self.assertFalse(self.paused(task_id), "one yes is for everything that runs by itself on that key")
            self.assertTrue(self.run_it(task_id))
        self.assertEqual(len(dict(self.told)), 1)
        ids = connect("a key")
        self.assertFalse(self.run_it(first), "another key is another question")

    def test_the_yes_is_the_accounts_own(self):
        """A key can be shared between two people; a yes to spending on it is one person's."""
        ids, place = connect("a key"), {}
        with tempfile.TemporaryDirectory() as folder, patch.object(accounts, "account_dir", lambda account=None: place["now"]):
            for person in ("first", "second"):
                (Path(folder) / person).mkdir()
            place["now"] = str(Path(folder) / "first")
            key_consent.allow(ids["a key"])
            self.assertIsNone(key_consent.asks({"id": "t"}))
            place["now"] = str(Path(folder) / "second")
            self.assertIsNotNone(key_consent.asks({"id": "t"}), "this person never said yes")

    def test_a_no_given_while_it_waits_stays(self):
        connect("a key")
        task_id, other = self.task(), self.task("Report")
        self.run_it(task_id), self.run_it(other)
        task_service.update_task(task_id, enabled=False)
        routine_access.allow_key(other)
        self.assertEqual([task_service.get_task(i)["enabled"] for i in (task_id, other)], [False, True])

    def test_a_one_time_tasks_later_try_waits_too(self):
        connect("a key")
        for source in ("retry", "catch_up", "queued"):
            with self.subTest(source):
                made = task_service.create_task("Once", "Check them.", "once", run_at="2099-01-01T09:00:00+00:00")
                self.addCleanup(task_service.delete_task, made["id"])
                task_service._tasks[made["id"]].update(enabled=False, next_run_at=None, once_used=True)
                self.assertFalse(self.run_it(made["id"], source))
                self.assertEqual(len(task_service.get_task(made["id"])["access_runs"]), 1)

    def test_a_one_time_task_is_not_lost_while_it_waits(self):
        connect("a key")
        made = task_service.create_task("Once", "Check them.", "once", run_at="2099-01-01T09:00:00+00:00")
        self.addCleanup(task_service.delete_task, made["id"])
        task_service._tasks[made["id"]]["next_run_at"] = datetime.fromtimestamp(datetime.now().timestamp() - 2, timezone.utc).isoformat()
        claimed = task_service.claim_occurrence(made["id"])
        asyncio.run(task_scheduler._run_task_tagged(claimed, "schedule"))
        self.assertEqual((self.ran, routine_access.due_back()), ([], []), "it waits, also while the access check is off")
        self.assertEqual([p["fix_kind"] for p in task_service.get_task(made["id"])["access_check"]["problems"]], ["key"])
        routine_access.allow_key(self.task("Another"))
        self.assertEqual([t["id"] for t in routine_access.due_back()], [made["id"]], "one yes, also given at another task, and it runs")
        self.goes_once(made["id"])
        self.assertFalse(task_service.get_task(made["id"])["enabled"], "its one time is over")

    def goes_once(self, task_id):
        async def done(brain, prompt, task, surface, used=None):
            return "Done."
        with patch.object(task_scheduler, "complete", done):
            asyncio.run(task_scheduler._run_task_tagged(routine_access.take(task_service.get_task(task_id)), "after_access"))
        self.assertEqual((len(self.ran), routine_access.due_back()), (1, []))

    def test_a_one_time_task_that_waits_for_a_key_and_a_connector_runs_once(self):
        from core import integrations
        server = {"id": "srv1", "kind": "mcp_server", "name": "Billing Tool", "enabled": True, "status": {"state": "signed_out"}}
        connect("a key")
        made = task_service.create_task("Once", "Check them.", "once", run_at="2099-01-01T09:00:00+00:00")
        self.addCleanup(task_service.delete_task, made["id"])
        task_service._tasks[made["id"]].update(allowed_connectors=["Billing Tool"],
                                               next_run_at=datetime.fromtimestamp(datetime.now().timestamp() - 2, timezone.utc).isoformat())
        with patch.object(integrations, "_load", lambda: {"srv1": server}), patch.object(integrations, "reachable", lambda item: True):
            asyncio.run(task_scheduler._run_task_tagged(task_service.claim_occurrence(made["id"]), "schedule"))
            check = task_service.get_task(made["id"])["access_check"]
            self.assertEqual(sorted(p["fix_kind"] for p in check["problems"]), ["key", "sign_in"])
            routine_access.allow_key(made["id"])
            routine_access.sweep_paused()
            self.assertEqual((self.ran, routine_access.due_back()), ([], []), "the yes alone is not enough")
            server["status"]["state"] = "working"
            routine_access.sweep_paused()
            self.assertEqual([t["id"] for t in routine_access.due_back()], [made["id"]])
            self.goes_once(made["id"])
            routine_access.sweep_paused()
            self.assertEqual((len(self.ran), routine_access.due_back()), (1, []))

    def test_with_the_check_off_neither_order_of_yes_and_connector_loses_it(self):
        """AR141: a plain task that names what it needs, the yes first or the connector first."""
        from core import host_features, integrations
        for first in ("yes", "connector"):
            with self.subTest(first), patch.dict(host_features.FEATURES, {"routine_access_check": False}):
                server = {"id": "srv1", "kind": "mcp_server", "name": "Billing Tool", "enabled": True, "status": {"state": "signed_out"}}
                connect("a key")
                self.ran.clear()
                made = task_service.create_task("Once", "Check them.", "once", run_at="2099-01-01T09:00:00+00:00")
                self.addCleanup(task_service.delete_task, made["id"])
                task_service._tasks[made["id"]].update(needs=["Billing Tool"], next_run_at=datetime.fromtimestamp(
                    datetime.now().timestamp() - 2, timezone.utc).isoformat())

                async def done(brain, prompt, task, surface, used=None):
                    return "Done."

                def passes():
                    with patch.object(task_scheduler, "complete", done):
                        for _ in range(3):
                            asyncio.run(task_scheduler._run_due())
                    return len(self.ran)
                with patch.object(integrations, "_load", lambda: {"srv1": server}), patch.object(integrations, "reachable", lambda item: True):
                    self.assertEqual(passes(), 0)
                    for step in (first, "connector" if first == "yes" else "yes"):
                        self.assertEqual(self.ran, [], "one of the two is not enough")
                        if step == "yes":
                            routine_access.allow_key(made["id"])
                        else:
                            server["status"]["state"] = "working"
                        ran = passes()
                    self.assertEqual((ran, passes()), (1, 1), "once")

    def test_a_one_time_task_waits_with_the_access_check_off_too(self):
        from core import host_features
        with patch.dict(host_features.FEATURES, {"routine_access_check": False}):
            self.test_a_one_time_task_is_not_lost_while_it_waits()

    def test_a_step_that_waits_does_not_turn_on_a_task_the_person_turned_off(self):
        connect("a key")
        task_id = self.task()
        task_service.update_task(task_id, enabled=False)
        task_service._tasks[task_id]["begun_off"] = True
        run = {**task_service.get_task(task_id), "resume_of": "run-1", "resume_note": "Approved."}
        asyncio.run(task_scheduler._run_task_tagged(run, "resume"))
        self.assertEqual(len(task_service.get_task(task_id).get("access_runs") or []), 1)
        routine_access.allow_key(task_id)
        self.assertFalse(task_service.get_task(task_id)["enabled"])
        self.goes_once(task_id)

    def test_the_last_sign_in_is_taken_away(self):
        connect("Codex", "a key")
        task_id = self.task()
        self.assertTrue(self.run_it(task_id))
        model_endpoints.delete_endpoint(next(e["id"] for e in model_endpoints.list_endpoints() if e["kind"] == "codex_cli"))
        self.assertFalse(self.run_it(task_id), "never a silent change from a sign-in to a key")
        self.assertTrue(self.paused(task_id))
        connect("a key", "Codex")
        self.assertEqual(routine_access.sweep_paused(), [task_id], "a sign-in again: it goes on by itself")

    def test_what_never_asks(self):
        ids = connect("a key")
        self.assertTrue(self.run_it(self.task(endpoint_id=ids["a key"])), "the person picked the key for it")
        self.assertTrue(self.run_it(self.task(), "manual"), "started by hand")
        for names in (("Codex", "a key"), ("a key", "local"), ("Claude",)):
            connect(*names)
            self.assertTrue(self.run_it(self.task()), names)
        connect("a key")
        self.claude_here.return_value = True
        self.assertTrue(self.run_it(self.task()), "Claude Code on this computer runs it")
        self.assertEqual(self.told, [])

    def test_a_bots_routine_and_the_daily_brief(self):
        ids = connect("a key")
        self.assertIsNotNone(key_consent.asks({"id": "t", "agent_id": self.bot["id"]}))
        agent_service.update(self.bot["id"], endpoint_id=ids["a key"])
        self.assertIsNone(key_consent.asks({"id": "t", "agent_id": self.bot["id"]}), "the bot's own pick")
        self.assertIsNotNone(key_consent.asks({"id": "t", "builtin_action": "daily_brief"}))
        self.assertIsNone(key_consent.asks({"id": "t", "builtin_action": next(
            name for name, job in task_scheduler.BUILTIN_TASKS.items() if job["kind"] == "action" and name not in key_consent.WRITES)}), "it asks no model")
        brief = self.task("Daily Brief")
        task_service._tasks[brief]["builtin_action"] = "daily_brief"
        with patch.object(task_scheduler, "_run_builtin_task", AsyncMock()) as ran:
            asyncio.run(task_scheduler._run_task_tagged(task_service.get_task(brief), "schedule"))
            self.assertEqual((ran.await_count, self.paused(brief)), (0, True))

    def test_with_the_access_check_off_it_still_asks(self):
        from core import host_features
        connect("a key")
        task_id = self.task()
        with patch.dict(host_features.FEATURES, {"routine_access_check": False}):
            self.assertFalse(self.run_it(task_id))
            self.assertTrue(self.paused(task_id))
            self.assertTrue(routine_access.allow_key(task_id)["turned_on"])
            self.assertTrue(self.run_it(task_id))

    def test_turning_it_on_is_not_the_yes_and_the_route_is(self):
        from fastapi.testclient import TestClient
        from fastapi import FastAPI
        from routes import task_routes
        served = FastAPI()
        served.include_router(task_routes.router)
        connect("a key")
        task_id = self.task()
        with patch("core.auth.auth_enabled", return_value=False):
            client = TestClient(served)
            saved = client.patch(f"/api/tasks/{task_id}", json={"enabled": True}).json()
            self.assertEqual((saved["enabled"], saved["access_paused"]), (False, True), "a model may turn a task on, never say yes to a cost")
            answer = client.post(f"/api/tasks/{task_id}/allow-key")
        self.assertEqual((answer.status_code, answer.json()["turned_on"]), (200, True), answer.text)
        self.assertTrue(task_service.get_task(task_id)["enabled"])

    def test_another_model_and_check_again_without_the_access_check(self):
        """The question about a key pauses a task also while that check is off, so what the page offers works there too."""
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from core import host_features
        from routes import task_routes
        served = FastAPI()
        served.include_router(task_routes.router)
        ids = connect("a key")
        for off in (False, True):
            with self.subTest(check_off=off), patch.dict(host_features.FEATURES, {"routine_access_check": not off}), \
                    patch("core.auth.auth_enabled", return_value=False):
                client = TestClient(served)
                picked, again = self.task(), self.task("Report")
                for task_id in (picked, again):
                    self.assertFalse(self.run_it(task_id))
                    self.assertTrue(self.paused(task_id))
                saved = client.patch(f"/api/tasks/{picked}", json={"endpoint_id": ids["a key"]}).json()
                self.assertTrue(saved["enabled"], "its own pick is the answer")
                answer = client.post(f"/api/tasks/{again}/access-check")
                self.assertEqual((answer.status_code, answer.json()["turned_on"]), (200, False), answer.text)
                with patch.object(key_consent, "asks", lambda task: None):       # a sign-in was connected
                    self.assertTrue(client.post(f"/api/tasks/{again}/access-check").json()["turned_on"])

    def test_the_library_and_the_list_say_the_same_of_a_built_in_task(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from routes import task_routes
        served = FastAPI()
        served.include_router(task_routes.router)
        connect("a key")
        with patch("core.auth.auth_enabled", return_value=False):
            client = TestClient(served)

            def row():
                return next(b for b in client.get("/api/tasks/builtin").json() if b["action_id"] == "daily_brief")
            for round_ in ("made", "turned on again"):
                with self.subTest(round_):
                    saved = client.post("/api/tasks/builtin/daily_brief/enable", json={}).json()
                    if round_ == "made":
                        self.addCleanup(task_service.delete_task, saved["id"])
                    self.assertEqual((saved["enabled"], saved.get("access_paused")), (False, True), "asked now, not at the next run")
                    self.assertEqual([p["fix_kind"] for p in saved["access_check"]["problems"]], ["key"])
                    self.assertEqual((row()["enabled"], row()["access_paused"], row()["access_check"]), (False, True, saved["access_check"]))
                    client.patch(f"/api/tasks/{saved['id']}", json={"enabled": False})
                    self.assertEqual((row()["enabled"], row()["access_paused"]), (False, False), "off by choice")
            client.post("/api/tasks/builtin/daily_brief/enable", json={})
            client.post(f"/api/tasks/{saved['id']}/allow-key")
            self.assertEqual((row()["enabled"], row()["access_paused"]), (True, False))


class CardsOnAKey(OnAKey):
    """The same question for a board card nobody starts by hand: one the board takes up, a trigger's, a bot's for a teammate."""

    def card(self, name="Draft it", **more):
        made = task_service.create_task(name, "Draft it.", "card", status=more.pop("status", "ready"), **more)
        self.addCleanup(task_service.delete_task, made["id"])
        return made["id"]

    def board(self):
        """One pass of the board. Returns the cards that really ran."""
        self.ran.clear()

        async def done(brain, prompt, task, surface, used=None):
            return "Done."

        async def one():
            await task_scheduler.dispatch_cards()
        with patch.object(task_scheduler, "complete", done), patch("services.agent_handoff.wake_batches", AsyncMock()), \
                patch("services.agent_handoff.wake_questions", AsyncMock()), patch("services.agent_handoff.review_pending", AsyncMock()):
            asyncio.run(one())
        return list(self.ran)

    def waits(self, card_id):
        card = task_service.get_task(card_id)
        return card["status"] == "ready" and [p["fix_kind"] for p in (card.get("access_check") or {}).get("problems") or []] == ["key"]

    def test_a_card_waits_and_goes_after_the_one_yes(self):
        ids = connect("a key")
        first, second, routine = self.card(), self.card("Second"), self.task()
        self.assertEqual((self.board(), self.board()), ([], []))
        self.assertTrue(self.waits(first) and self.waits(second))
        self.assertEqual(task_service.get_task(first)["attempts"], 0)
        self.assertEqual([key for key in dict(self.told)], [f"access-key:{ids['a key']}"], "one question for each key")
        self.assertIn("work board", self.told[0][1])
        self.run_it(routine)
        routine_access.allow_key(first)
        self.assertFalse(self.waits(first) or self.waits(second) or self.paused(routine))
        self.assertEqual((self.board(), self.board()), (["Draft it"], ["Second"]))

    def test_a_yes_given_at_a_task_lets_the_cards_go(self):
        connect("a key")
        card, task = self.card(), self.task()
        self.board(), self.run_it(task)
        routine_access.allow_key(task)
        self.assertFalse(self.waits(card))
        self.assertEqual(self.board(), ["Draft it"])

    def test_one_that_waits_does_not_hold_up_another(self):
        ids = connect("a key")
        self.card()
        self.card("On its own model", endpoint_id=ids["a key"])
        self.assertEqual(self.board(), ["On its own model"])

    def test_a_sign_in_or_a_model_of_its_own_and_it_goes(self):
        connect("a key")
        card = self.card()
        self.board()
        connect("a key", "Codex")
        self.assertEqual(self.board(), ["Draft it"])
        self.assertNotIn("access_check", task_service.get_task(card))

    def by_hand(self, card_id, source):
        self.ran.clear()

        async def done(brain, prompt, task, surface, used=None):
            return "Done."
        with patch.object(task_scheduler, "complete", done):
            return asyncio.run(task_scheduler.start_run(task_service.get_task(card_id), source))

    def test_run_now_is_the_persons_own_and_an_event_is_not(self):
        connect("a key")
        self.assertFalse(self.by_hand(self.card("An event"), "trigger"))
        self.assertEqual(self.ran, [])
        self.assertFalse(self.by_hand(self.card("Asked by a bot", requester={"kind": "voice_call", "by_hand": False}), "voice_call"))
        self.assertEqual(self.ran, [], "a call it started, and nobody has spoken")
        self.assertTrue(self.by_hand(self.card("By hand", status="backlog"), "manual"))
        self.assertEqual(self.ran, ["By hand"])
        self.assertTrue(self.by_hand(self.card("In a call", requester={"kind": "voice_call", "by_hand": True}), "voice_call"))
        self.assertEqual(self.ran, ["In a call"])

    def test_a_retry_of_one_started_by_hand_is_not_asked_about(self):
        connect("a key")
        card = self.card()

        async def fails(brain, prompt, task, surface, used=None):
            raise RuntimeError("the line dropped")
        with patch.object(task_scheduler, "complete", fails):
            asyncio.run(task_scheduler.start_run(task_service.get_task(card), "manual"))
            asyncio.run(task_scheduler.start_run(task_service.get_task(card), "schedule"))
        self.assertEqual([task_service.get_task(card)[key] for key in ("status", "attempts")], ["ready", 2])
        self.assertEqual(self.board(), ["Draft it"])

    def fails_once(self, card, source):
        async def fails(brain, prompt, task, surface, used=None):
            raise RuntimeError("the line dropped")
        with patch.object(task_scheduler, "complete", fails):
            asyncio.run(task_scheduler.start_run(task_service.get_task(card), source))
        self.assertEqual(task_service.get_task(card)["status"], "ready")

    def test_run_now_on_a_sign_in_is_no_yes_to_a_key(self):
        """AR143: what the person started ran on their sign-in. The sign-in goes, and the later try would cost money."""
        for source in ("manual", "voice_call"):
            with self.subTest(source):
                connect("Codex", "a key")
                card = self.card(requester={"kind": "voice_call", "call_id": "c1", "user": "alex"} if source == "voice_call" else None)
                self.fails_once(card, source)
                model_endpoints.delete_endpoint(next(e["id"] for e in model_endpoints.list_endpoints() if e["kind"] == "codex_cli"))
                self.assertEqual(self.board(), [])
                self.assertTrue(self.waits(card))
                task_service.delete_task(card)

    def test_a_call_on_that_very_key_is_not_asked_about_nor_is_what_it_hands_on(self):
        from core import bot_assignments
        connect("a key")
        call = {"kind": "voice_call", "call_id": "c1", "user": "alex"}
        first = self.card(requester=call)
        self.fails_once(first, "voice_call")
        self.assertIsNone(key_consent.asks(task_service.get_task(first)))
        nodes = {"second": {"id": "second", "root_id": "first", "card_id": "none"},
                 "first": {"id": "first", "root_id": "first", "card_id": first, "requester": call}}
        with patch.object(bot_assignments, "get", nodes.get):
            handed = {"id": "x", "schedule_kind": "card", "assignment_id": "second", "requester": {"kind": "bot", "by_hand": True}}
            self.assertIsNone(key_consent.asks(handed), "a job the person started on that very key")
            connect("a key")
            self.assertIsNotNone(key_consent.asks(handed), "another key")

    def test_what_a_card_started_by_hand_hands_on_is_the_same_job(self):
        """AR213, through the real path: the card the person starts has no assignment of its own, so the teammate's is the job's first."""
        cole = agent_service.create("Cole", role="Writer")["id"]
        self.addCleanup(lambda: (task_service.delete_agent_work(cole), agent_service.delete(cole)))
        for source in ("manual", "voice_call"):
            with self.subTest(source):
                connect("a key")
                first = self.card(agent_id=self.bot["id"],
                                  requester={"kind": "voice_call", "call_id": "c1", "user": ME} if source == "voice_call" else None)
                handed = []

                async def hands_on(brain, prompt, task, surface, used=None):
                    handed.append(agent_handoff.assign_typed(self.bot["id"], cole, "Write the line.", source_card_id=first)["card_id"])
                    return "Handed on."
                with patch.object(task_scheduler, "complete", hands_on):
                    asyncio.run(task_scheduler.start_run(task_service.get_task(first), source))
                card = task_service.get_task(handed[0])
                self.assertIsNone(key_consent.asks(card), "the job the person started on that very key")
                connect("a key")
                self.assertIsNotNone(key_consent.asks(card), "another key")
        connect("a key")
        started = self.card(agent_id=self.bot["id"])
        card = agent_handoff.assign_typed(self.bot["id"], cole, "Write another line.", source_card_id=started)["card_id"]
        self.assertIsNotNone(key_consent.asks(task_service.get_task(card)), "nobody started that one by hand")

    def job(self, key, by_hand=True, **thread):
        """A card a bot handed on from a conversation that runs on `key`, in a job the person started (core/job_origin.py) or not."""
        session = session_manager.create_session("Launch", owner_user="alex")
        self.addCleanup(session_manager.delete_session, session["id"])
        session_manager.set_model_endpoint(session["id"], key)
        if thread:
            session_manager.set_thread(session["id"], **thread)
        return self.card(requester={"kind": "bot", "agent_id": "x", "session_id": session["id"], **({"by_hand": True} if by_hand else {})},
                         agent_id=self.bot["id"])

    def test_a_job_the_person_started_on_that_very_key(self):
        used = connect("a key")["a key"]
        other = model_endpoints.create_endpoint("Another key", "http://127.0.0.1:9/v1", "made-up", "made-up-key", "api")["id"]
        self.assertEqual(default_model.for_tasks()["id"], used)
        self.assertIsNone(key_consent.asks(task_service.get_task(self.job(used))))
        self.assertIsNone(key_consent.asks(task_service.get_task(self.job(used, opened_by="room"))), "a person reads a room")
        self.assertIsNotNone(key_consent.asks(task_service.get_task(self.job(other))), "on another key")
        self.assertIsNotNone(key_consent.asks(task_service.get_task(self.job(used, by_hand=False, opened_by="routine"))), "a routine started it")
        self.assertIsNotNone(key_consent.asks(task_service.get_task(self.job(used, opened_by="routine"))), "they allowed a step of it, not the key")
        for where in ({}, {"opened_by": "room"}):
            self.assertIsNotNone(key_consent.asks(task_service.get_task(self.job(used, by_hand=False, **where))),
                                 "work that started by itself, in the person's own chat or room")

    def test_who_started_it_is_the_one_answer(self):
        from core import job_origin
        used = connect("a key")["a key"]
        card = task_service.get_task(self.job(used))
        for by_hand in (True, False):
            with patch.object(job_origin, "of_task", return_value=by_hand) as asked:
                self.assertIs(key_consent.asks(card) is None, by_hand)
                asked.assert_called_once()

    def test_the_job_is_the_first_ones_however_often_it_was_handed_on(self):
        from core import bot_assignments
        used = connect("a key")["a key"]
        card_id = self.job(used, opened_by="handoff")          # a teammate's own work thread hands on again
        card = task_service._tasks[card_id]
        card["assignment_id"] = "second"
        started = task_service.get_task(self.job(used))["requester"]
        self.assertIsNotNone(key_consent.asks({**card, "assignment_id": None}), "not known who started it")
        nodes = {"second": {"id": "second", "root_id": "first", "requester": card["requester"]},
                 "first": {"id": "first", "root_id": "first", "requester": {**started, "bot_id": "x"}}}
        with patch.object(bot_assignments, "get", nodes.get):
            self.assertIsNone(key_consent.asks(card))
            nodes["first"]["requester"] = {}
            self.assertIsNotNone(key_consent.asks(card))

    def test_what_waits_for_the_yes_does_not_run_out(self):
        from core import bot_assignments
        connect("a key")
        card_id = self.job("none")
        card = task_service._tasks[card_id]
        node = bot_assignments.admit({"kind": "bot", "agent_id": "x", "bot_id": None, "run_id": "r1", "session_id": card["requester"]["session_id"]},
                                     self.bot["id"], "Draft it")
        bot_assignments.update(node["id"], card_id=card_id)
        card["assignment_id"] = node["id"]
        self.board()
        self.assertTrue(self.waits(card_id))
        later = time.time() + 3 * 86400
        from services import agent_handoff
        agent_handoff._assignment_tick(later)
        self.assertEqual(bot_assignments.get(node["id"])["status"], "queued")
        with patch("time.time", return_value=later):
            routine_access.allow_key(card_id)
        agent_handoff._assignment_tick(later + 60)
        self.assertEqual(bot_assignments.get(node["id"])["status"], "queued", "the time the person took is not the job's")


class TurnsAfterARun(OnAKey):
    """AR212: a routine or a card ran on Claude Code of this computer. Its bot's review and its next turn go on there, not on the only
    key, which nobody was asked about."""

    def setUp(self):
        super().setUp()
        self.claude_here.return_value = True
        self.key = connect("a key")["a key"]
        self.cole = agent_service.create("Cole", role="Writer")["id"]
        self.addCleanup(lambda: (task_service.delete_agent_work(self.cole), agent_service.delete(self.cole)))
        self.addCleanup(task_service.delete_agent_work, self.bot["id"])

    def handed_on(self, kind):
        """The request a teammate's result goes back to: from a routine's run, or from a card of the board."""
        from core import bot_routine_runner
        if kind == "routine":
            task = {"id": "r1", "name": "Evening round-up", "agent_id": self.bot["id"], "owner_user": ME}
            where = {"session_id": bot_routine_runner._hidden_session(task, {}, "run-1"), "run_id": "run-1"}
        else:
            where = {"source_card_id": task_service.create_task("Launch", "Make it.", "card", status="backlog", agent_id=self.bot["id"])["id"]}
        made = agent_handoff.assign_typed(self.bot["id"], self.cole, "Write the line.", **{"session_id": None, **where})
        self.assertEqual(made["outcome"], "assigned", made)
        return task_service.get_task(made["card_id"])["requester"]

    def goes_on(self, request, review):
        """What that turn runs on."""
        self.ran.clear()

        async def done(brain, prompt, task, surface, used=None):
            return "I go on."
        sent = AsyncMock(return_value="on the conversation's own model")
        with patch.object(task_scheduler, "complete", done), patch("services.chat_service.send_message", sent):
            asyncio.run(agent_handoff._resume(dict(request), "Your work is back.", review=review))
        return "the key" if sent.await_count else "Claude Code"

    def brain(self, task, session_id=None):
        self.ran.append(task.get("id"))
        return SimpleNamespace(session_id=session_id, model=None, connect=self.nothing, disconnect=self.nothing)

    def test_they_stay_where_the_run_was(self):
        for kind in ("routine", "card"):
            for review in (True, False):
                with self.subTest(kind, review=review):
                    self.assertIsNone(key_consent.asks({"id": "t", "agent_id": self.bot["id"]}), "nobody was asked, for nothing cost money")
                    self.assertEqual(self.goes_on(self.handed_on(kind), review), "Claude Code")
                    self.assertEqual(len(self.ran), 1)

    def test_signed_out_since_they_do_not_move_to_the_key_unasked(self):
        for kind in ("routine", "card"):
            with self.subTest(kind):
                request = self.handed_on(kind)
                self.claude_here.return_value = False
                with self.assertRaisesRegex(ValueError, "signed out"):
                    self.goes_on(request, False)
                key_consent.allow(self.key)
                self.assertEqual(self.goes_on(request, False), "the key", "after the person's yes")
                Path(accounts.own("unattended_keys.json")).unlink()
                self.claude_here.return_value = True

    def test_the_persons_own_chat_and_a_picked_model_stay(self):
        chat = bot_threads.create_thread(self.bot, ME)["id"]
        self.assertEqual(self.goes_on({"agent_id": self.bot["id"], "session_id": chat, "run_id": "x"}, False), "the key")
        request = self.handed_on("routine")
        agent_service.update(self.bot["id"], endpoint_id=self.key)
        self.assertEqual(self.goes_on(request, False), "the key", "the bot's own pick")

    def test_the_conversations_own_model_reads_that_turn_afterwards(self):
        """The person opens that conversation and writes there: its model, if it was open, has not seen the turn."""
        reset = AsyncMock()
        with patch("services.chat_service.reset_provider_state", reset):
            request = self.handed_on("routine")
            self.goes_on(request, False)
        self.assertIn(request["session_id"], [call.args[0] for call in reset.await_args_list])

    def test_work_that_ran_on_the_key_after_a_yes_goes_on_there(self):
        self.claude_here.return_value = False
        request = self.handed_on("card")
        self.assertEqual(self.goes_on(request, True), "the key")

    def test_a_teammates_part_comes_back_to_kips_task(self):
        """What the person writes in a task of Kip's stays on the model the page names; a turn nobody asked for goes where runs go."""
        from services import front_desk_tasks
        front_desk.ensure()
        with patch.object(front_desk_tasks, "send_internal") as sent:
            chat = front_desk_tasks.start("Plan the launch week.", origin="asked", send_id="made-up-" + os.urandom(4).hex())["thread_id"]
        sent.assert_called_once()
        request = {"agent_id": front_desk.bot_id(), "session_id": chat, "run_id": "x"}
        self.assertEqual(session_manager.get_session(chat)["model_endpoint_id"], self.key, "what the person writes there")
        self.assertEqual(self.goes_on(request, False), "Claude Code")
        self.claude_here.return_value = False
        self.assertEqual(self.goes_on(request, False), "the key", "the person started this very task on that key")

    def dispatched(self, chat, bot_id):
        from services import bot_incidents
        self.ran.clear()

        async def done(brain, prompt, task, surface, used=None):
            return "I go on."
        sent = AsyncMock(return_value="on the conversation's own model")
        with patch.object(task_scheduler, "complete", done), patch("services.chat_service.send_message", sent):
            asyncio.run(bot_incidents._dispatch(bot_id, chat, "Again.", "incident:" + os.urandom(4).hex(), retry=True))
        return "the key" if sent.await_count else "Claude Code"

    def test_an_automatic_retry_runs_where_the_turn_did(self):
        self.assertEqual(self.dispatched(self.handed_on("routine")["session_id"], self.bot["id"]), "Claude Code")
        self.assertEqual(self.dispatched(bot_threads.create_thread(self.bot, ME)["id"], self.bot["id"]), "the key",
                         "the person's own message, on the model of their own chat")

    def test_a_report_to_the_chief_uses_no_key_unasked(self):
        from services import bot_incidents
        chief = agent_service.get(self.cole)
        with patch.object(bot_incidents.teams, "service", return_value=agent_service):
            notice = bot_incidents._notice_thread(self.cole, ME)
        self.assertEqual(self.dispatched(notice, chief["id"]), "Claude Code")
        self.claude_here.return_value = False
        row = {"id": "i1", "bot_id": self.bot["id"], "thread_id": "t", "owner_user": ME, "kind": "failed", "detail": "It failed.",
               "chief_bot_id": self.cole, "chief_thread_id": notice}
        sent = AsyncMock()
        with patch.object(bot_incidents, "_notify") as told, patch.object(bot_incidents, "_dispatch", sent), \
                patch.object(bot_incidents, "_patch", lambda ident, **fields: {**row, **fields}):
            self.assertEqual(asyncio.run(bot_incidents._deliver(row))["delivery"], "person")
            told.assert_called_once()
            sent.assert_not_awaited()
            key_consent.allow(self.key)
            self.assertEqual(asyncio.run(bot_incidents._deliver(row))["delivery"], "chief")


class AllowedSteps(OnAKey):
    """AR209: a step a routine parked, allowed by the person. The yes is to the step, not to a key: its turn goes where the run was,
    and with only a key nobody chose the step waits on and says why."""

    def setUp(self):
        super().setUp()
        self.claude_here.return_value = True
        self.key = connect("a key")["a key"]
        self.addCleanup(task_service.delete_agent_work, self.bot["id"])
        self.finish = AsyncMock(return_value="Done.")

    def routine(self):
        from core import bot_routine_runner
        return bot_routine_runner._hidden_session({"id": "r1", "name": "Evening round-up", "agent_id": self.bot["id"], "owner_user": ME}, {}, "run-1")

    def park(self, chat):
        from services import parked_steps
        return parked_steps.park(owner=ME, bot_id=self.bot["id"], thread_id=chat, tool="made_up_tool", arguments={"to": os.urandom(4).hex()},
                                 title="Send the round-up", description="", row_id="outside")[0]["id"]

    def step(self, ident):
        from services import parked_steps
        return next(row for row in parked_steps._load() if row["id"] == ident)

    def brain(self, task, session_id=None):
        self.ran.append(session_id)
        return SimpleNamespace(session_id=session_id, model=None, connect=self.nothing, disconnect=self.nothing)

    def allow(self, ident):
        """What the turn of an allowed step runs on."""
        from services import bot_chat_service, parked_steps
        self.ran.clear()

        async def press():
            parked_steps.answer(ident, True, ME)
            await asyncio.gather(*getattr(parked_steps, "_RUNNING", ()))
        with patch.object(bot_chat_service, "_admit") as live, patch.object(task_scheduler, "complete", self.finish), \
                patch("services.chat_service.reset_provider_state", AsyncMock()):
            asyncio.run(press())
        if live.called:
            chat = live.call_args.args[1]
            return next(name for name, ident in self.names.items() if ident == session_manager.get_session(chat)["model_endpoint_id"])
        self.assertEqual(len(self.ran), 1)
        return "Claude Code"

    @property
    def names(self):
        return {row["name"]: row["id"] for row in model_endpoints.list_endpoints()}

    def test_it_goes_on_where_the_routine_ran(self):
        chat = self.routine()
        ident = self.park(chat)
        self.assertEqual(self.allow(ident), "Claude Code")
        self.assertEqual(self.ran, [chat])
        said = [m["content"] for m in session_manager.get_session(chat)["messages"]]
        self.assertIn("I approved the step you parked", said[0])
        self.assertIn(self.step(ident)["arguments"].split('"')[3], said[0], "with the step's own details")
        self.assertIn("Done.", said[-1])
        self.assertEqual(self.step(ident)["status"], "approved")

    def test_the_allowed_step_is_the_persons_job(self):
        from core import job_origin
        seen, finish = [], self.finish

        async def look(*args, **kwargs):
            seen.append((job_origin.by_hand(), job_origin.hands_on()))
            return await finish(*args, **kwargs)
        self.finish = look
        self.assertEqual(self.allow(self.park(self.routine())), "Claude Code")
        self.assertEqual(seen, [(True, False)], "that step, not what it hands on")
        with job_origin.job(True):
            ident = self.park(self.routine())
        self.assertEqual(self.allow(ident), "Claude Code")
        self.assertEqual(seen[1:], [(True, True)], "a step of a job they started leaves it as it was")

    def test_signed_out_since_it_waits_and_says_why(self):
        ident = self.park(self.routine())
        self.claude_here.return_value = False
        with self.assertRaisesRegex(ValueError, "signed out.*pick a model for this bot.*keeps waiting"):
            self.allow(ident)
        self.assertEqual((self.ran, self.step(ident)["status"], self.step(ident).get("answered_at")), ([], "waiting", None))
        key_consent.allow(self.key)
        self.assertEqual(self.allow(ident), "a key", "after the one yes to the key")

    def test_started_by_hand_on_that_very_key_it_goes_on_there(self):
        self.claude_here.return_value = False
        self.assertEqual(self.allow(self.park(self.routine())), "a key")

    def test_in_the_persons_own_chat_it_stays_on_its_model(self):
        self.assertEqual(self.allow(self.park(bot_threads.create_thread(self.bot, ME)["id"])), "a key")

    def test_its_conversation_is_gone(self):
        ident = self.park("a-deleted-one")
        self.claude_here.return_value = False
        with self.assertRaisesRegex(ValueError, "a key.*nobody allowed.*keeps waiting"):
            self.allow(ident)
        self.assertEqual(self.step(ident)["status"], "waiting")
        self.claude_here.return_value = True
        self.assertEqual(self.allow(ident), "Claude Code")

    def test_a_turn_that_started_is_not_called_back_when_its_mark_stays(self):
        """AR263: the file was held for a moment after the start, and the person read that nothing ran."""
        from services import bot_chat_service, parked_steps
        ident = self.park(bot_threads.create_thread(self.bot, ME)["id"])
        with patch.object(bot_chat_service, "_admit") as started, patch.object(parked_steps, "_over", side_effect=OSError("in use")), \
                self.assertLogs("services.parked_steps", "ERROR"):
            parked_steps.answer(ident, True, ME)
        self.assertEqual((started.call_count, self.step(ident)["status"]), (1, "approved"))
        self.assertEqual(started.call_args.args[3]["send_id"], f"{parked_steps.SEND}{ident}")

    def test_a_turn_that_did_not_start_leaves_the_step_waiting(self):
        chat = self.routine()
        ident = self.park(chat)
        self.finish = AsyncMock(side_effect=RuntimeError("no connection"))
        self.allow(ident)
        self.assertEqual(self.step(ident)["status"], "waiting")
        self.assertIn("waiting for your OK again", session_manager.get_session(chat)["messages"][-1]["content"])

    def stop_midway(self, ident, tried=False, before=False):
        """The turn is cancelled, as Stop everything and closing Kairos do; before: it had not taken its first breath."""
        from services import parked_steps

        async def go():
            begun = asyncio.Event()

            async def turn(*args, **kwargs):
                if tried:
                    rows = parked_steps._load()
                    next(row for row in rows if row["id"] == ident)["used_at"] = time.time()
                    parked_steps._save(rows)
                begun.set()
                await asyncio.sleep(60)
            with patch.object(task_scheduler, "complete", turn), patch("services.chat_service.reset_provider_state", AsyncMock()):
                parked_steps.answer(ident, True, ME)
                task, = parked_steps._RUNNING
                if not before:
                    await asyncio.wait_for(begun.wait(), 10)
                task.cancel()
                self.assertIsInstance((await asyncio.gather(task, return_exceptions=True))[0], asyncio.CancelledError, "the stop goes on")
                await asyncio.sleep(0)
        asyncio.run(go())

    def said_last(self, chat):
        return session_manager.get_session(chat)["messages"][-1]["content"]

    def test_stopped_before_the_step_ran_it_waits_again(self):
        """AR234: the yes was kept, nothing started it again, and nothing said so."""
        for before in (False, True):
            with self.subTest(before=before):
                chat = self.routine()
                ident = self.park(chat)
                self.stop_midway(ident, before=before)
                self.assertEqual(self.step(ident)["status"], "waiting")
                self.assertRegex(self.said_last(chat), "stopped before.*waiting for your OK again")
                self.assertEqual(self.allow(ident), "Claude Code", "and a new yes does it")

    def test_stopped_after_the_step_ran_it_is_not_asked_again(self):
        chat = self.routine()
        ident = self.park(chat)
        self.stop_midway(ident, tried=True)
        self.assertEqual(self.step(ident)["status"], "approved")
        self.assertIn("already tried: check it", self.said_last(chat))

    def start_kairos(self):
        """The real start of the scheduler, without its loops."""
        async def go():
            with patch.multiple(task_scheduler, _loop_task=None, _bots_task=None, _watch_task=None, _poll_loop=self.nothing,
                                _bots_loop=self.nothing, _watch_loop=self.nothing):
                task_scheduler.start()
                await asyncio.sleep(0)
        asyncio.run(go())

    def test_kairos_ended_in_the_middle_and_the_next_start_tidies_up(self):
        """Nothing could be written when it ended: the row still says that its turn is under way."""
        from services import parked_steps
        chats = {name: self.routine() for name in ("not run", "run", "over", "denied")}
        steps = {name: self.park(chat) for name, chat in chats.items()}
        with patch.object(parked_steps, "_ended", lambda *args: None):
            for name in ("not run", "run"):
                self.stop_midway(steps[name], tried=name == "run")
        self.allow(steps["over"])       # its turn ended without the step: that yes stays as it was
        parked_steps.answer(steps["denied"], False, ME)
        for start in range(2):
            before = {name: len(session_manager.get_session(chat)["messages"]) for name, chat in chats.items()}
            self.ran.clear()
            self.start_kairos()
            self.assertEqual({name: self.step(ident)["status"] for name, ident in steps.items()},
                             {"not run": "waiting", "run": "approved", "over": "approved", "denied": "denied"})
            self.assertEqual(self.ran, [], "nothing is started by itself")
            new = {name: len(session_manager.get_session(chat)["messages"]) - before[name] for name, chat in chats.items()}
            self.assertEqual(new, {"not run": 1 - start, "run": 1 - start, "over": 0, "denied": 0}, "said once")
        self.assertIn("waiting for your OK again", self.said_last(chats["not run"]))
        self.assertIn("already tried: check it", self.said_last(chats["run"]))

    def test_a_turn_that_broke_after_the_step_was_tried_does_not_ask_again(self):
        from services import parked_steps
        chat = self.routine()
        ident = self.park(chat)

        async def tried(*args, **kwargs):
            rows = parked_steps._load()
            next(row for row in rows if row["id"] == ident)["used_at"] = time.time()
            parked_steps._save(rows)
            raise RuntimeError("the line dropped")
        self.finish = tried
        self.allow(ident)
        self.assertEqual(self.step(ident)["status"], "approved")
        self.assertIn("already tried: check it", session_manager.get_session(chat)["messages"][-1]["content"])

    def test_the_bots_own_pick_is_used_for_its_older_work_too(self):
        """What the words ask for works: the conversation of a run does not go on on a key the bot is not set to."""
        ident = self.park(self.routine())
        other = model_endpoints.create_endpoint("another key", "http://127.0.0.1:9/v1", "made-up", "made-up-key", "api")["id"]
        agent_service.update(self.bot["id"], endpoint_id=other)
        self.assertEqual(self.allow(ident), "another key")


class BackgroundJobs(OnAKey):
    """A bot's small jobs (its notes, tidying up, the dream, reading its work for a skill) follow its runs: on Claude Code of this computer
    where they go there, and never on a key nobody chose without the yes. They wait quietly and nothing is lost."""

    def setUp(self):
        super().setUp()
        from services import bot_memory_capture, bot_memory_upkeep, bot_turn_context
        self.capture, self.upkeep = bot_memory_capture, bot_memory_upkeep
        agent_service.update(self.bot["id"], memory_enabled=True, memory_upkeep=True)
        self.asked = []

        async def answer(endpoint, model, prompt, system, timeout):
            self.asked.append(endpoint["id"])
            return '{"items": [], "pairs": [], "moves": []}', None
        bot_side_jobs.set_runner(answer)
        self.addCleanup(bot_side_jobs.set_runner, None)
        self.addCleanup(self.capture.forget_bot, self.bot["id"])
        self.owner_conversation = patch.object(bot_turn_context, "owner_conversation", return_value=True)
        self.owner_conversation.start()
        self.addCleanup(self.owner_conversation.stop)
        daily = patch.object(bot_memory_upkeep, "_tidy_due", return_value=False)   # tidying and the dream: once a day for all tests
        daily.start()
        self.addCleanup(daily.stop)

    def engines(self, **more):
        return [e["endpoint"]["id"] for e in bot_side_jobs.engines_for(self.bot["id"], **more)]

    def talk(self, turns):
        chat = bot_threads.create_thread(agent_service.get(self.bot["id"]), ME)["id"]
        for n in range(turns):
            said = session_manager.append_message(chat, "user", f"Please remember that our stand number {n} is in hall {n}.")
            reply = session_manager.append_message(chat, "assistant", "Noted.")
            self.capture.note_turn(self.bot["id"], chat, owner=ME, user_text="a sentence that is long enough to matter", reply_text="Noted.",
                                   user_ref={"index": said}, reply_ref={"index": reply}, run_id=None, now=1000.0 + n)
        return chat

    def tick(self):
        async def both():
            started = await self.upkeep.tick(time.time())
            await self.upkeep.settle()
            return started
        self.asked.clear()
        self.upkeep._memory["last_check"] = 0
        return asyncio.run(both())

    def test_they_go_where_its_runs_go(self):
        connect("a key")
        self.claude_here.return_value = True
        self.assertEqual(self.engines(), [None])
        self.assertEqual(bot_side_jobs.engines_for(self.bot["id"])[0]["endpoint"]["kind"], "claude_cli")
        self.assertIsNone(bot_side_jobs.waits_for_key(self.bot["id"]))
        ids = connect("a key", "Claude")
        self.assertEqual(self.engines(), [ids["Claude"]])

    def test_only_a_key_waits_for_the_one_yes(self):
        key = connect("a key")["a key"]
        self.assertEqual(self.engines(), [])
        self.assertEqual(bot_side_jobs.waits_for_key(self.bot["id"])["id"], key)
        self.assertFalse(self.upkeep.status(self.bot["id"])["model_available"])
        self.assertEqual(self.upkeep.status(self.bot["id"])["waits_for_key"], "a key")
        key_consent.allow(key)
        self.assertEqual(self.engines(), [key])
        self.assertIsNone(self.upkeep.status(self.bot["id"])["waits_for_key"])

    def test_the_memory_page_is_told_what_they_wait_for(self):
        from services import bot_memory
        key = connect("a key")["a key"]
        told = lambda: bot_memory.overview(self.bot["id"])["maintenance"]["waits_for_key"]
        self.assertEqual(told(), "a key")
        agent_service.update(self.bot["id"], endpoint_id=key)
        self.assertIsNone(told(), "what the line asks for, a model for this bot, ends the waiting")

    def test_a_model_the_person_chose_stays(self):
        ids = connect("a key", "Codex")
        self.claude_here.return_value = True
        agent_service.update(self.bot["id"], endpoint_id=ids["a key"])
        self.assertEqual(self.engines(), [ids["a key"]])
        self.assertIsNone(bot_side_jobs.waits_for_key(self.bot["id"]))

    def test_what_was_said_while_they_wait_is_read_after_the_yes(self):
        key = connect("a key")["a key"]
        chat = self.talk(15)
        for _ in range(3):
            self.assertEqual(self.tick()["capture"], [], "not even started")
        self.assertEqual((self.asked, self.told), ([], []))
        self.assertEqual(len(self.capture.pending(self.bot["id"])[chat]["turns"]), 15)
        key_consent.allow(key)
        passes = 0
        while self.capture.pending(self.bot["id"]) and passes < 9:
            self.tick()
            self.assertEqual(set(self.asked), {key})
            passes += 1
        self.assertEqual((self.capture.pending(self.bot["id"]), passes), ({}, 3), "six turns at a time, as ever")

    def said(self, on, *, mark=True, turns=1, chat=None, start=0):
        """Turns that ended as the chat ends them: what the person typed (`mark`) or somebody else's words, run on this connection."""
        from core import full_autonomy, runs
        from services import bot_turn_context, chat_service
        if chat is None:
            chat = bot_threads.create_thread(agent_service.get(self.bot["id"]), ME)["id"]
        for n in range(start, start + turns):
            text = f"Please remember that our stand number {n} is in hall {n}."
            session_manager.append_message(chat, "user", text, extra={full_autonomy.BY_PERSON: True} if mark else {})
            session_manager.append_message(chat, "assistant", "Noted.")
            context = runs.RunContext("chat", session_id=chat, endpoint_id=on, model_kind="api")
            with patch.object(self.capture.time, "time", return_value=1000.0 + n):
                chat_service._turn_done(bot_turn_context.scope_for_session(chat), context, "done", text, "Noted.")
        return chat

    def left(self, chat):
        return len((self.capture.pending(self.bot["id"]).get(chat) or {"turns": []})["turns"])

    def test_what_the_person_wrote_on_that_very_key_is_not_asked_about(self):
        ids = connect("a key")
        key = ids["a key"]
        for name, on, mark, left, asked in (("the same key", key, True, 0, [key]), ("words nobody typed here (a channel, a guest, a retry)", key, False, 1, []),
                                            ("a connection that is gone", "gone", True, 1, [])):
            with self.subTest(name):
                chat = self.said(on, mark=mark)
                self.tick()
                self.assertEqual((self.left(chat), self.asked), (left, asked))
                self.capture.forget_bot(self.bot["id"])
        self.assertEqual(self.told, [])

    def test_a_changed_default_does_not_move_them_to_another_key(self):
        old = connect("a key")["a key"]
        chat = self.said(old)
        new = model_endpoints.create_endpoint("Second key", "http://127.0.0.1:9/v1", "made-up", "made-up-key", "api")["id"]
        listed = sorted(model_endpoints.list_endpoints(), key=lambda row: row["id"] != new)
        with patch.object(model_endpoints, "list_endpoints", return_value=listed):
            self.assertEqual(default_model.for_tasks()["id"], new)
            self.tick()
            self.assertEqual((self.left(chat), self.asked), (0, [old]))
            other = self.said(old)
            model_endpoints.delete_endpoint(old)
            self.tick()
            self.assertEqual((self.left(other), self.asked), (1, []), "never on the new one unasked")
            key_consent.allow(new)
            self.tick()
            self.assertEqual((self.left(other), self.asked), (0, [new]))

    def test_a_sign_in_connected_since_does_it(self):
        chat = self.said(connect("a key")["a key"])
        model_endpoints.create_endpoint("Claude", "", "made-up", None, "claude_cli")
        self.tick()
        self.assertEqual(self.left(chat), 0)
        self.assertNotIn("api", {model_endpoints.get_endpoint(i)["kind"] for i in self.asked})

    def test_in_one_chat_only_the_persons_own_turns_are_read(self):
        key = connect("a key")["a key"]
        chat = self.said(key, turns=8)
        self.said(key, mark=False, turns=2, chat=chat, start=8)
        prompts, answer = [], bot_side_jobs._runner

        async def reading(endpoint, model, prompt, system, timeout):
            prompts.append(prompt)
            return await answer(endpoint, model, prompt, system, timeout)
        bot_side_jobs.set_runner(reading)
        for want in (4, 2, 2):
            self.tick()
            self.assertEqual(self.left(chat), want, "six at a time; the two nobody typed wait")
        self.assertEqual(len(prompts), 2)
        self.assertNotIn("hall 8", " ".join(prompts))
        self.assertEqual(self.tick()["capture"], [], "nothing is started for what waits")
        key_consent.allow(key)
        self.tick()
        self.assertEqual(self.left(chat), 0)
        self.assertIn("hall 8", prompts[-1])

    def test_a_room_leaves_no_notes_at_all(self):
        from services import bot_turn_context
        key = connect("a key")["a key"]
        room = bot_rooms.create(ME, "Studio " + os.urandom(3).hex(), bot_ids=[self.bot["id"]])
        seat = bot_rooms.ensure_seat(room["id"], self.bot["id"])
        self.owner_conversation.stop()
        try:
            self.assertFalse(bot_turn_context.owner_conversation(session_manager.get_session(seat)))
            self.said(key, chat=seat)
        finally:
            self.owner_conversation.start()
        self.assertEqual(self.capture.pending(self.bot["id"]), {})

    def test_a_waiting_review_and_dream_use_nothing_up(self):
        from services import bot_memory_dream, bot_skill_review
        key = connect("a key")["a key"]
        mine = lambda bot: bot == self.bot["id"]
        with patch.object(bot_skill_review, "due_threads", side_effect=lambda scope, now=None: ["t1"] if mine(scope["bot_id"]) else []), \
                patch.object(self.upkeep, "_review_job", AsyncMock()) as review, patch.object(self.upkeep, "_tidy_due", return_value=True), \
                patch.object(bot_memory_dream, "eligible", side_effect=lambda bot, now: (ME, []) if mine(bot) else None):
            started = self.tick()
            self.assertEqual((started["review"], started["dream"], self.asked), ([], False, []))
            review.assert_not_awaited()
            self.assertIn(self.bot["id"], started["tidy"], "expired and repeated notes need no model")
            key_consent.allow(key)
            started = self.tick()
            self.assertEqual((started["review"], started["dream"]), ([self.bot["id"]], True), "the same day")
        self.assertEqual(self.told, [])

    def test_tidy_now_is_the_persons_own_act(self):
        key = connect("a key")["a key"]
        self.assertEqual(self.engines(by_person=True), [key])
        with patch.object(self.upkeep, "_check_file", AsyncMock(return_value=0)) as check:
            asyncio.run(self.upkeep.tidy(self.bot["id"], force=True))
            self.assertEqual([e["endpoint"]["id"] for e in check.await_args.args[-1]], [key])
            check.reset_mock()
            asyncio.run(self.upkeep.tidy(self.bot["id"], now=time.time() + 90000))
            check.assert_not_awaited()

    def test_kips_daily_note_waits_too(self):
        ids = connect("a key")
        chosen = front_desk_proactive.select_model
        self.assertEqual(front_desk_proactive.waits_for_key(None, chosen()), "a key")
        self.assertIsNone(front_desk_proactive.waits_for_key(ids["a key"], chosen(ids["a key"])), "chosen for his notes")
        with patch.object(agent_service, "get", return_value={"endpoint_id": ids["a key"]}):
            self.assertIsNone(front_desk_proactive.waits_for_key(None, chosen()), "chosen under Model in his settings, as his line says")
        key_consent.allow(ids["a key"])
        self.assertIsNone(front_desk_proactive.waits_for_key(None, chosen()))
        # AR233: with two keys, the one chosen or allowed writes it, wherever it stands; it does not wait for the other.
        other = model_endpoints.create_endpoint("another key", "http://127.0.0.1:9/v1", "made-up", "made-up-key", "api")["id"]
        for mine in (ids["a key"], other):
            Path(accounts.own("unattended_keys.json")).unlink(missing_ok=True)
            with patch.object(agent_service, "get", return_value={"endpoint_id": mine}):
                self.assertEqual((chosen()["id"], front_desk_proactive.waits_for_key(None, chosen())), (mine, None), "his own model")
            key_consent.allow(mine)
            self.assertEqual((chosen()["id"], front_desk_proactive.waits_for_key(None, chosen())), (mine, None), "allowed")
        Path(accounts.own("unattended_keys.json")).unlink()
        self.claude_here.return_value = True
        self.assertEqual((chosen()["id"], chosen()["kind"]), (None, "claude_cli"))
        ids = connect("local", "a key")
        self.assertEqual(chosen()["id"], ids["local"], "as until now")


class AskedAndThenChanged(OnAKey):
    """AR214: the sign-in is taken away in the moment between the question and the start. The run does not start on the key."""

    def setUp(self):
        super().setUp()
        self.built = []
        patcher = patch.object(task_scheduler, "_task_brain", REAL_TASK_BRAIN)
        patcher.start()
        self.addCleanup(patcher.stop)
        patcher = patch("services.chat_service._build_brain", side_effect=self.build)
        patcher.start()
        self.addCleanup(patcher.stop)

    def build(self, endpoint, **kw):
        self.built.append(endpoint["name"])
        return SimpleNamespace(session_id=None, model=None, connect=self.nothing, disconnect=self.nothing)

    def gone(self):
        for row in model_endpoints.list_endpoints():
            if row["kind"] == "codex_cli":
                model_endpoints.delete_endpoint(row["id"])

    def run_as(self, task_id, source):
        real = task_service.landed

        async def landed():
            await real()
            if self.after():
                self.gone()

        async def done(brain, prompt, task, surface, used=None):
            return "Done."
        with patch.object(task_service, "landed", landed), patch.object(task_scheduler, "complete", done):
            asyncio.run(task_scheduler.start_run(task_service.get_task(task_id), source))
        self.assertEqual([e["name"] for e in model_endpoints.list_endpoints()], ["a key"])
        return task_service.get_task(task_id)

    def test_a_task_a_routine_like_one_and_a_card(self):
        for source in ("trigger", "manual"):
            with self.subTest("task", source=source):
                connect("a key", "Codex")
                calls = []
                self.after = lambda: calls.append(1) or len(calls) == 2      # the save after the question
                self.run_as(self.task(), source)
                self.assertEqual(self.built, [])
        connect("a key", "Codex")
        self.after = lambda: True
        card = task_service.create_task("Draft it", "Draft it.", "card", status="ready")
        self.addCleanup(task_service.delete_task, card["id"])
        self.assertEqual(self.run_as(card["id"], "schedule")["status"], "ready", "tried again, and then asked about")
        self.assertEqual(self.built, [])
        self.assertTrue(routine_access.card_waits(task_service.get_task(card["id"])))

    def test_a_built_in_job_that_reads_first(self):
        used = []

        async def reads():
            self.gone()
            return "What the day holds."

        async def generate(who, prompt, **kw):
            used.append(kw["engine"]["endpoint"].get("name"))
            return SimpleNamespace(text="Your day.", run_id="r1")
        connect("a key", "Codex")
        self.after = lambda: False
        task = self.task("Daily brief", builtin_action="daily_brief")
        with patch.dict(task_scheduler.BUILTIN_TASKS["daily_brief"], {"build_prompt": reads}), patch.object(bot_side_jobs, "generate", generate):
            self.run_as(task, "trigger")
        self.assertEqual(used, [])

    def test_the_next_run_is_asked_about_anew(self):
        connect("a key", "Codex")
        self.after = lambda: False
        task = self.task()
        with patch.object(task_scheduler, "complete", AsyncMock(return_value="Done.")):
            asyncio.run(task_scheduler.start_run(task_service.get_task(task), "trigger"))
        self.assertEqual(self.built, ["Codex"])
        self.gone()
        self.assertEqual(self.run_as(task, "manual")["id"], task)
        self.assertEqual(self.built, ["Codex", "a key"], "Run now is the person's own, on what is there now")


class OneCall(Case):
    """One request now: a sign-in at its limit is passed over, and never for a key."""
    FEATURES = {
        "Kip's notes": lambda ids: (front_desk_proactive.select_model() or {}).get("id"),
        "what Kip prepares": lambda ids: (front_desk_proactive.select_model(billed=False) or {}).get("id"),
        "Studio's Ask, plan and styles": lambda ids: (task_models.choose("text").get("endpoint") or {}).get("id"),
        "a bot from one sentence": lambda ids: OneCall.drafted(),
    }

    @staticmethod
    def drafted():
        from core import video_agent
        try:
            return video_agent.endpoint(None)["id"]
        except LookupError:
            return None

    def test_each_with_every_connection(self):
        for name, feature in self.FEATURES.items():
            with self.subTest(name):
                rows = [(names, None if want == "a key" and name == "what Kip prepares" else want) for names, want in TABLE]
                self.table(feature, rows)

    def test_a_sign_in_that_cannot_answer_now(self):
        rows = [(("Claude", "Codex"), ("Claude",), "Codex"), (("Codex", "Antigravity"), ("Codex",), "Antigravity"),
                (("Codex", "local"), ("Codex",), "local"), (("Codex", "a key"), ("Codex",), "Codex"),
                (("Codex", "Antigravity", "a key"), ("Codex", "Antigravity"), "Codex")]
        for name, feature in self.FEATURES.items():
            for state in ("limited", "out"):
                for names, down, want in rows:
                    with self.subTest(name, state=state, connected=names):
                        ids = connect(*names)
                        setattr(self, state, {ids[n] for n in down})
                        self.assertEqual(feature(ids), ids[want])
                        setattr(self, state, set())

    def test_a_bots_own_model_does_not_change_with_a_limit(self):
        """Its conversations and its backup model hang on it, and it waits for the reset by itself."""
        ids = connect("Claude", "Codex")
        self.limited = {ids["Claude"]}
        self.assertEqual(agent_service.chat_endpoint(self.bot), ids["Claude"])
        self.assertEqual(task_scheduler.task_endpoint_id({"id": "t1"}), ids["Claude"])

    def test_the_persons_pick_wins_or_is_said_to_be_gone(self):
        ids = connect("Claude", "a key")
        self.assertEqual(front_desk_proactive.select_model(ids["a key"])["id"], ids["a key"])
        self.assertIsNone(front_desk_proactive.select_model("gone"))
        self.assertEqual(task_models.choose("text", ids["a key"])["endpoint"]["id"], ids["a key"])

    def test_only_a_key_and_kip_asks_first(self):
        connect("a key")
        self.assertTrue(kip_prep.only_a_key())
        connect("a key", "Codex")
        self.assertFalse(kip_prep.only_a_key())

    def test_pictures_go_to_one_that_sees(self):
        eyes = lambda: model_endpoints.create_endpoint("Eyes", "http://127.0.0.1:9/v1", "made-up", None, "local", supports_images=True)["id"]
        connect("Codex", "local")
        seeing = eyes()
        self.assertEqual(task_models.choose("see")["endpoint"]["id"], seeing)
        connect("Codex")
        model_endpoints.create_endpoint("Paid eyes", "http://127.0.0.1:9/v1", "made-up", "made-up-key", "api", supports_images=True)
        refused = task_models.choose("see")
        self.assertEqual((refused["ok"], refused["others"]), (False, ["Paid eyes"]))
        self.assertIn("costs money", refused["why"])

    def test_a_small_local_window_comes_after_a_larger_one(self):
        connect()
        model_endpoints.create_endpoint("Small", "http://127.0.0.1:9/v1", "made-up", None, "local", num_ctx=4096)
        large = model_endpoints.create_endpoint("Large", "http://127.0.0.1:9/v1", "made-up", None, "local", num_ctx=32768)["id"]
        self.assertEqual(agent_service.chat_endpoint(self.bot), large)


class Summary(Case):
    def test_a_sign_in_that_runs_as_an_agent_summarises_without_tools(self):
        from services import chat_summary
        for name, where in (("Codex", "core.codex_frames.answer"), ("Antigravity", "core.antigravity_frames.answer")):
            with self.subTest(name):
                ids, seen = connect(name), []

                async def answer(*args, **kw):
                    seen.append(args)
                    return "What it was about.", {"input_tokens": 3, "output_tokens": 2}
                with patch(where, answer), patch("services.chat_service._build_brain", side_effect=AssertionError):
                    said = asyncio.run(chat_summary._model_summary(model_endpoints.get_endpoint(ids[name]), "m1", "The chat."))
                self.assertEqual(said, "What it was about.")
                self.assertEqual(len(seen), 1)
                self.assertIn("The chat.", seen[0])


class OneAnswer(Case):
    """Studio, styles and the Make page ask for text only: Codex and Antigravity never as agents with tools."""
    def asked(self, name, ask):
        ids, seen = connect(name), []

        async def codex(endpoint, model, prompt, folder, effort="low"):
            seen.append((endpoint["id"], prompt, effort, os.listdir(folder)))
            return "{}", {"input_tokens": 3, "output_tokens": 1}

        async def antigravity(model, prompt, effort=None):     # scripts/test_antigravity_frames.py: no tool, no file, no key
            seen.append((ids[name], prompt, effort, []))
            return "{}", {}
        with patch("core.codex_frames.answer", codex), patch("core.antigravity_frames.answer", antigravity), \
                patch("services.chat_service._build_brain", side_effect=AssertionError("an agent with tools")):
            self.assertEqual(asyncio.run(ask()), "{}")
        self.assertEqual((seen[0][0], seen[0][3]), (ids[name], []))
        return seen[0]

    def test_a_sign_in_that_runs_as_an_agent_answers_without_tools(self):
        from core import style_pack_brief, video_agent
        for name in ("Codex", "Antigravity"):
            for ask in (lambda: video_agent.ask_model("Plan it."), lambda: style_pack_brief.ask_model("Warm light."),
                        lambda: bot_make_draft.ask_model("A mail bot.", None)):
                with self.subTest(name):
                    self.assertIsNone(self.asked(name, ask)[2], "the model's own thinking level")

    def test_claude_a_key_and_a_local_model_answer_without_tools_too(self):
        """A video's words are in Studio's question, so no tool may be there for them to reach."""
        from core import runs, video_agent
        from core.providers import openai_compatible
        from services import bot_side_jobs
        started, sent, kept = [], [], []

        class Client:
            def __init__(self, options): started.append(options)
            async def connect(self): pass
            async def disconnect(self): pass
            async def query(self, text): sent.append(text)
            async def receive_response(self):
                yield AssistantMessage(content=[TextBlock(text="{}")], model="m")
                yield ResultMessage(subtype="success", duration_ms=1, duration_api_ms=1, is_error=False, num_turns=1, session_id="s",
                                    usage={"input_tokens": 3, "output_tokens": 1})

        async def run_turn(base, model, key, messages, **kw):
            sent.append((messages[-1]["content"], kw.get("tools"), kw.get("tool_executor")))
            kw["on_usage"]({"input_tokens": 3, "output_tokens": 1})
            return "{}"
        real = runs.SideRun.usage
        from claude_agent_sdk import AssistantMessage, ResultMessage, TextBlock
        with patch("claude_agent_sdk.ClaudeSDKClient", Client), patch.object(openai_compatible, "run_turn", run_turn), \
                patch("core.model_endpoints.resolve_runtime", return_value=("http://x", "m", None, None)), \
                patch.object(runs.SideRun, "usage", lambda self, used: (kept.append(used), real(self, used))[1]), \
                patch("core.model_catalog.validate_effort", return_value=True), \
                patch("services.chat_service._build_brain", side_effect=AssertionError("the ordinary brain, with its tools")):
            for name in ("Claude", "a key", "local"):
                with self.subTest(name):
                    connect(name)
                    self.assertEqual(asyncio.run(video_agent.ask_model("Plan it.", effort="high" if name == "Claude" else None)), "{}")
        options = started[0]
        self.assertEqual((options.tools, options.allowed_tools, options.mcp_servers, options.setting_sources, options.max_turns, options.effort),
                         ([], [], {}, [], 1, "high"))
        self.assertTrue(options.strict_mcp_config, "the person's claude.ai connectors load without it")
        self.assertIn("no-session-persistence", options.extra_args)
        self.assertEqual((sent[0], len(kept)), ("Plan it.", 3))
        for text, tools, runner in sent[1:]:
            self.assertEqual((text, bool(tools), runner), ("Plan it.", False, None))

    def test_no_question_without_tools_loads_the_persons_connectors(self):
        import ast
        root, asked = Path(__file__).resolve().parents[1], []
        for file in [*root.glob("core/**/*.py"), *root.glob("services/*.py"), *root.glob("tabs/**/*.py")]:
            text = file.read_text(encoding="utf-8")
            for call in ast.walk(ast.parse(text)) if "ClaudeAgentOptions(" in text else ():
                if isinstance(call, ast.Call) and getattr(call.func, "id", None) == "ClaudeAgentOptions":
                    given = {k.arg: ast.unparse(k.value) for k in call.keywords}
                    if given.get("tools") == "[]":
                        asked.append(file.name)
                        self.assertEqual(given.get("strict_mcp_config"), "True", f"{file.name}:{call.lineno}")
        self.assertGreater(len(asked), 3)

    def test_the_thinking_level_the_person_picked_goes_with_it(self):
        from core import video_agent
        with patch("core.model_catalog.validate_effort", return_value=True):
            for name in ("Codex", "Antigravity"):
                self.assertEqual(self.asked(name, lambda: video_agent.ask_model("Plan it.", effort="high"))[2], "high")


class WordsOnly(Case):
    """AR138: shortening a chat and the voice summary want words, so a model without tools does them, with no tool on offer."""

    def refusing(self):
        import httpx
        import json
        from core.providers import openai_compatible
        sent = []

        async def handler(request):
            sent.append(json.loads(request.content))
            if sent[-1].get("tools"):
                return httpx.Response(400, json={"error": "m does not support tools"})
            return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", "content": "Notes."}}],
                                             "usage": {"prompt_tokens": 9, "completion_tokens": 2, "total_tokens": 11}})
        patcher = patch.object(openai_compatible, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler)))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.transport = httpx.MockTransport(handler)
        return sent

    def test_every_page_that_wants_words_gets_them_from_a_model_without_tools(self):
        import httpx
        from core import style_pack_brief, tab_api, video_agent
        from core.swarm import architect
        real = httpx.AsyncClient
        pages = {"Ask Kairos": lambda ident: video_agent.ask_model("Plan it."), "a style": lambda ident: style_pack_brief.ask_model("Warm."),
                 "a bot": lambda ident: bot_make_draft.ask_model("A mail bot.", None), "CRM": lambda ident: tab_api.complete(ident, "Read.", "A mail."),
                 "a team": lambda ident: architect._ask_openai(model_endpoints.get_endpoint(ident), "Launch it.")}
        for name in ("local", "a key"):
            for page, ask in pages.items():
                with self.subTest(page=page, model=name):
                    ids, sent = connect(name), self.refusing()
                    with patch.object(architect.httpx, "AsyncClient", lambda **more: real(transport=self.transport)):
                        self.assertEqual(asyncio.run(ask(ids[name])), "Notes.")
                    self.assertEqual([bool(body.get("tools")) for body in sent], [False])

    def chat(self, turns=12):
        sid = session_manager.create_session("Long")["id"]
        for number in range(turns):
            session_manager.append_message(sid, "assistant" if number % 2 else "user", f"message {number}")
        return sid

    def test_a_chat_is_shortened_on_a_model_without_tools(self):
        from services import chat_service
        for name in ("local", "a key"):
            with self.subTest(name):
                ids, sent = connect(name), self.refusing()
                sid = self.chat()
                session_manager.set_model_endpoint(sid, ids[name])
                asyncio.run(chat_service.compact_session(sid))
                self.assertEqual([bool(body.get("tools")) for body in sent], [False])
                self.assertEqual(session_manager.get_session(sid)["compactions"][-1]["summary"].splitlines()[-1], "Notes.")

    def test_a_spoken_stretch_is_summed_up_on_a_model_without_tools(self):
        from services import chat_service
        ids, sent = connect("local"), self.refusing()
        sid = self.chat(0)
        session_manager.set_model_endpoint(sid, ids["local"])
        session_manager.set_open_mic(sid, True)
        for number in range(6):
            session_manager.append_message(sid, "assistant" if number % 2 else "user", f"spoken {number}")
        self.assertEqual(asyncio.run(chat_service.summarise_open_mic(sid)), {"summarised": True, "replaced": 6})
        self.assertEqual([bool(body.get("tools")) for body in sent], [False])

    def test_the_sign_ins_do_it_without_tools_too(self):
        from services import chat_service
        for name in ("Codex", "Antigravity"):
            with self.subTest(name):
                ids, asked = connect(name), []

                async def answer(*given, **more):
                    asked.append(given)
                    return "Notes.", {"input_tokens": 3, "output_tokens": 1}
                sid = self.chat()
                session_manager.set_model_endpoint(sid, ids[name])
                with patch("core.codex_frames.answer", answer), patch("core.antigravity_frames.answer", answer):
                    asyncio.run(chat_service.compact_session(sid))
                self.assertEqual(len(asked), 1)


class Drafting(Case):
    def test_with_nothing_connected_the_page_is_told_in_words(self):
        with self.assertRaises(bot_make_draft.Refused) as refused:
            asyncio.run(bot_make_draft.draft("A bot that reads my mail", ME, None))
        self.assertEqual(refused.exception.status, 409)
        self.assertRegex(str(refused.exception), "(?i)connect a model")


if __name__ == "__main__":
    unittest.main(verbosity=1)
