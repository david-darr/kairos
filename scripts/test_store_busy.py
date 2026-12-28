"""A store another program holds is never taken for an empty one (core/atomic_io.py read_store), nor written over: saved
permissions, accounts, settings, tasks, bots, what others shared, the send rules, the background writer and the start.

The file is really held, by another process with no sharing, as a virus scanner or a backup program does (Windows; on
other systems open() is made to refuse).

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_store_busy.py
"""
import asyncio
import builtins
import contextlib
import json
import logging
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
_DATA = tempfile.TemporaryDirectory(prefix="kairos-store-busy-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ.pop("AUTH_ENABLED", None)
os.environ.pop("APP_PORT", None)

from core import atomic_io, auth, events, permissions, send_rules, settings, shared_with_me, store_writer  # noqa: E402
from services import agent_service as agent_module, task_service as task_module  # noqa: E402

HOLDER = """
import ctypes, sys
k = ctypes.WinDLL("kernel32", use_last_error=True)
k.CreateFileW.restype = ctypes.c_void_p
k.CreateFileW.argtypes = (ctypes.c_wchar_p, ctypes.c_uint, ctypes.c_uint, ctypes.c_void_p, ctypes.c_uint, ctypes.c_uint, ctypes.c_void_p)
h = k.CreateFileW(sys.argv[1], 0x80000000, int(sys.argv[2]), None, 3, 0, None)
print("held" if h not in (None, ctypes.c_void_p(-1).value) else "failed", flush=True)
sys.stdin.read()
"""


@contextlib.contextmanager
def held(path, readable=False):
    """Another process holds this file and shares it with nobody; `readable`: others may read it, as a backup allows."""
    if os.name != "nt" and readable:
        replace = atomic_io._replace

        def refused(tmp, target, *args, **kwargs):
            if str(target) == str(path):
                raise PermissionError(13, "Permission denied", str(tmp), None, str(target))
            return replace(tmp, target, *args, **kwargs)
        with patch.object(atomic_io, "_replace", refused):
            yield
        return
    if os.name != "nt":
        real = builtins.open

        def refusing(file, *args, **kwargs):
            if isinstance(file, (str, os.PathLike)) and os.fspath(file) == str(path):
                raise PermissionError(13, "Permission denied", file)
            return real(file, *args, **kwargs)
        with patch.object(builtins, "open", refusing):
            yield
        return
    process = subprocess.Popen([sys.executable, "-c", HOLDER, str(path), "1" if readable else "0"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        assert process.stdout.readline().strip() == "held"
        yield
    finally:
        process.stdin.close()
        process.wait(10)
        process.stdout.close()


class Case(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(dir=_DATA.name))
        logging.disable(logging.CRITICAL)
        self.addCleanup(logging.disable, logging.NOTSET)

    def store(self, name, value):
        path = self.dir / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value), encoding="utf-8")
        return path

    def swap(self, target, name, value):
        p = patch.object(target, name, value)
        p.start()
        self.addCleanup(p.stop)

    def read(self, path):
        """As Kairos reads: a file that is just being replaced is refused for a moment, and is there right after. A plain
        read here met the background writer's own replace (1 run in 72)."""
        return json.loads(atomic_io.read_text(str(path), wait=5))


class Reader(Case):
    def test_missing_broken_and_refused_are_three_answers(self):
        path = self.store("a.json", {"kept": 1})
        self.assertEqual(atomic_io.read_store(str(self.dir / "none.json"), 5), 5)
        with held(path), self.assertRaises(atomic_io.StoreBusy) as caught:
            atomic_io.read_store(str(path), 5)
        self.assertIn("a.json", str(caught.exception))
        self.assertIn("another program", str(caught.exception))
        self.assertEqual(atomic_io.read_store(str(path), 5), {"kept": 1})
        path.write_text("{broken", encoding="utf-8")
        self.assertEqual(atomic_io.read_store(str(path), 5), 5)
        self.assertTrue([n for n in os.listdir(self.dir) if ".corrupt-" in n], "a copy of the broken one is kept")

    @unittest.skipUnless(os.name == "nt", "only Windows waits")
    def test_it_waits_as_long_as_it_is_told(self):
        path = self.store("a.json", {"kept": 1})
        with contextlib.ExitStack() as stack:
            stack.enter_context(held(path))
            release = threading.Timer(1.0, stack.close)
            release.start()
            self.assertEqual(atomic_io.read_store(str(path), 5, wait=8), {"kept": 1})
            release.join()

    def test_a_store_whose_last_read_was_refused_is_not_written_over(self):
        path = self.store("a.json", {"kept": 1})
        with held(path):
            data = atomic_io.read_json(str(path), {})       # one of its many callers: gets its default, as before
        self.assertEqual(data, {})
        with self.assertRaises(atomic_io.StoreBusy):
            atomic_io.write_json_atomic(str(path), {**data, "new": 2})
        self.assertEqual(self.read(path), {"kept": 1})
        data = atomic_io.read_json(str(path), {})           # read again: from here on it is as always
        atomic_io.write_json_atomic(str(path), {**data, "new": 2})
        self.assertEqual(self.read(path), {"kept": 1, "new": 2})

    def test_a_refused_store_that_is_gone_since_may_be_made_again(self):
        path = self.store("a.json", {"kept": 1})
        with held(path):
            atomic_io.read_json(str(path), {})
        path.unlink()
        atomic_io.write_json_atomic(str(path), {"new": 2})
        self.assertEqual(self.read(path), {"new": 2})


class Permissions(Case):
    def setUp(self):
        super().setUp()
        self.path = self.store("permissions.json", {
            "rules": [{"id": "r1", "tool": "read_skill", "content": None, "behavior": "allow", "scope": "forever"}],
            "audit": [{"decision": "revoked", "rule_id": "r0"}], "seeded": ["read_skill", "Bash"]})
        self.before = self.read(self.path)
        self.swap(permissions, "PERMISSIONS_FILE", str(self.path))
        self.swap(permissions, "_late", [])

    def test_the_gate_refuses_with_a_plain_word_and_writes_nothing(self):
        with held(self.path):
            decision = asyncio.run(permissions.decide(surface="chat:c1", tool="read_skill", arguments={}, is_admin=True, timeout=1))
        self.assertEqual(decision.behavior, "deny")
        self.assertIn("saved permissions", decision.reason)
        self.assertIn("another program", decision.reason)
        self.assertEqual(self.read(self.path), self.before)

    def test_a_terminal_that_pairs_before_any_sign_in_is_asked_about(self):
        """Nobody's saved permissions exist yet for it: that is no file in use, and no reason to refuse it unasked."""
        from core import accounts, cli_access
        asked = []

        async def judged(**kwargs):
            asked.append(kwargs["surface"])
            return permissions.Decision("allow", "Allowed by the owner.")
        with patch.object(permissions, "permissions_file", side_effect=accounts.NoAccount("nobody is signed in")), \
                patch.object(permissions, "_judged", judged):
            decision = asyncio.run(permissions.decide(surface=cli_access.SURFACE, tool=cli_access.TOOL, arguments={}, force_prompt=True))
        self.assertEqual((decision.behavior, asked), ("allow", [cli_access.SURFACE]))

    def test_an_audit_line_with_nobody_signed_in_stops_nothing(self):
        """A terminal paired before any sign-in: there is no audit it belongs to, and whoever reports it goes on."""
        from core import accounts
        logging.disable(logging.NOTSET)
        with patch.object(permissions, "permissions_file", side_effect=accounts.NoAccount("nobody is signed in")), \
                self.assertLogs("core.permissions", "WARNING") as log:
            permissions.record_event({"decision": "terminal_paired", "words": "made up"})
        self.assertEqual(len(log.records), 1)
        self.assertIsNone(log.records[0].exc_info)
        self.assertEqual(permissions._late, [])

    def test_nothing_is_consumed_when_the_gate_cannot_read(self):
        from services import task_park
        with held(self.path), patch.object(task_park, "consume", return_value=True) as consume:
            decision = asyncio.run(permissions.decide(surface="task:t1", tool="Bash", arguments={"command": "ls"}, timeout=1))
        self.assertEqual(decision.behavior, "deny")
        consume.assert_not_called()

    def approved(self, module, **row):
        """One step the person approved, in the real store of the module that keeps it."""
        self.steps = self.store("steps.json", [{"id": "p1", "owner": "sam", "tool": "Bash", "title": "Bash", "status": "approved",
                                                "hash": module.action_hash("Bash", {"command": "ls"}), "hold": "",
                                                "created_at": time.time(), "answered_at": time.time(), **row}])
        self.swap(module, "_file", lambda: str(self.steps))
        if hasattr(module, "enabled"):
            self.swap(module, "enabled", lambda: True)

    def decide(self, surface, **more):
        return asyncio.run(permissions.decide(surface=surface, tool="Bash", arguments={"command": "ls"}, timeout=1, **more))

    def sources(self):
        return [row.get("source") for row in self.read(self.path)["audit"]]

    def test_an_approved_step_runs_while_the_log_cannot_be_written(self):
        from services import chat_card_inbox, task_park
        for module, surface, row, source in ((task_park, "task:t1", {"task_id": "t1"}, "parked-approval"),
                                             (chat_card_inbox, "chat:c1", {"session_id": "c1"}, "inbox-approval")):
            with self.subTest(source):
                self.approved(module, **row)
                with held(self.path, readable=True):
                    decision = self.decide(surface)
                self.assertEqual(decision.behavior, "allow")
                self.assertTrue(self.read(self.steps)[0]["used_at"], "once, and that was it")
                self.assertNotIn(source, self.sources())
                self.assertEqual(self.decide(surface).behavior, "deny")
                permissions.record_event({"decision": "allow", "source": "later"})
                self.assertIn(source, self.sources(), "its line is written with the next save")

    def test_auto_goes_on_while_the_log_cannot_be_written(self):
        from core.session_manager import session_manager
        with patch.object(session_manager, "get_session", return_value={"permission_mode": "auto"}):
            with held(self.path, readable=True):
                decision = self.decide("chat:c1", is_admin=True)
        self.assertEqual((decision.behavior, decision.reason), ("allow", "Allowed by this chat's Auto mode."))
        permissions.record_event({"decision": "allow", "source": "later"})
        self.assertIn("chat_auto", self.sources())

    def test_an_approval_is_used_up_only_when_the_step_may_go(self):
        from services import chat_card_inbox, task_park
        for module, surface, row in ((task_park, "task:t1", {"task_id": "t1"}), (chat_card_inbox, "chat:c1", {"session_id": "c1"})):
            for name, last_look in (("refused", {"return_value": "over the limit"}), ("failed", {"side_effect": RuntimeError("x")})):
                with self.subTest(surface=surface, last_look=name):
                    self.approved(module, **row)
                    with patch.object(send_rules, "any_on", return_value=True), patch.object(send_rules, "after_allow", **last_look):
                        with contextlib.suppress(RuntimeError):
                            self.assertEqual(self.decide(surface).behavior, "deny")
                    self.assertFalse(self.read(self.steps)[0].get("used_at"))
                    self.assertEqual(self.decide(surface).behavior, "allow")
                    self.assertTrue(self.read(self.steps)[0]["used_at"])

    def test_a_bots_approved_step_is_given_back_too(self):
        from services import parked_steps
        self.approved(parked_steps, bot_id="b1")
        row = parked_steps.consume("sam", "b1", "Bash", {"command": "ls"})
        self.assertIsNone(parked_steps.consume("sam", "b1", "Bash", {"command": "ls"}))
        parked_steps.give_back(row["id"])
        self.assertTrue(parked_steps.consume("sam", "b1", "Bash", {"command": "ls"}))

    def test_an_approval_that_cannot_be_marked_as_used_does_not_run(self):
        from services import task_park
        self.approved(task_park, task_id="t1")
        with held(self.steps, readable=True):
            decision = self.decide("task:t1")
        self.assertEqual(decision.behavior, "deny")
        self.assertIn("steps.json", decision.reason)
        self.assertFalse(self.read(self.steps)[0].get("used_at"))

    def test_a_rule_that_cannot_be_kept_is_told_in_plain_words(self):
        with held(self.path, readable=True):
            for call in (lambda: permissions.revoke("r1"), lambda: permissions.grant_standing(["Bash"], "sam")):
                with self.assertRaises(atomic_io.StoreBusy) as caught:
                    call()
                self.assertIn("another program", str(caught.exception))
        self.assertEqual(self.read(self.path), self.before)

    def test_an_audit_line_waits_and_no_rule_is_lost(self):
        with held(self.path):
            permissions.record_tool_use("tool used", "send_email", "external", {}, "chat c1")
            permissions.record_event({"decision": "deny", "source": "safety"})
            permissions.record_mode_change("c1", "auto", "sam")
        self.assertEqual(self.read(self.path), self.before)
        permissions.record_event({"decision": "allow", "source": "later"})
        data = self.read(self.path)
        self.assertEqual(data["rules"], self.before["rules"])
        self.assertEqual(data["seeded"], self.before["seeded"])
        self.assertEqual([row.get("decision") for row in data["audit"]],
                         ["revoked", "tool used", "deny", "chat_mode_changed", "allow"])
        self.assertLess(data["audit"][1]["at"], data["audit"][-1]["at"], "each keeps the time it happened")

    def test_nothing_is_seeded_again_and_no_grant_is_given_out(self):
        with held(self.path):
            for call in (lambda: permissions.ensure_seeded(["Bash"]), permissions.standing_grants, permissions.list_rules,
                         lambda: permissions.grant_standing(["Bash"], "sam"), lambda: permissions.revoke("r1")):
                self.assertRaises(atomic_io.StoreBusy, call)
        self.assertEqual(self.read(self.path), self.before)
        permissions.ensure_seeded(["Bash"])
        self.assertEqual(permissions.standing_grants(), {"read_skill"}, "what the person took away stays away")

    def test_an_answer_that_cannot_be_kept_leaves_the_card_open(self):
        async def run():
            queue = permissions.open_channel("chat:c2")
            try:
                waiting = asyncio.create_task(permissions.decide(surface="chat:c2", tool="Bash",
                                                                 arguments={"command": "ls -la"}, timeout=30))
                card = await asyncio.wait_for(queue.get(), 5)
                with held(self.path):
                    self.assertRaises(atomic_io.StoreBusy, permissions.answer, card["id"], "forever", "sam")
                self.assertFalse(waiting.done())
                self.assertTrue(permissions.answer(card["id"], "forever", "sam"))
                return await waiting
            finally:
                permissions.close_channel("chat:c2")
        self.assertEqual(asyncio.run(run()).behavior, "allow")
        self.assertEqual(len(self.read(self.path)["rules"]), 2, "kept once")


class Turn(Case):
    """A new turn while the saved permissions are held: the person reads which file it is, and no model is blamed."""

    def turn(self, kind):
        from core.session_manager import session_manager
        from services import chat_live, chat_service
        path = self.store("permissions.json", {"rules": [], "audit": [], "seeded": []})
        self.swap(permissions, "PERMISSIONS_FILE", str(path))
        self.swap(permissions, "_late", [])
        endpoint = {"id": f"e-{kind}", "name": "Sample", "kind": kind, "base_url": "http://127.0.0.1:9", "model": "m", "api_key": ""}
        sid = session_manager.create_session("held", owner_user="sam")["id"]

        async def run():
            async for _ in chat_service.stream_message(sid, "hello", is_admin=True):
                pass
        with patch.object(chat_service, "_resolve_endpoint", return_value=endpoint), \
                patch.object(chat_service.model_endpoints, "get_endpoint", return_value=endpoint), held(path):
            with self.assertRaises(Exception) as caught:
                asyncio.run(run())
        last = session_manager.get_session(sid)["messages"][-1]
        return chat_live._client_error(caught.exception), chat_service.failure_kind(caught.exception), last

    def test_each_kind_of_model(self):
        for kind in ("local", "api", "claude_cli"):
            with self.subTest(kind):
                said, sort, saved = self.turn(kind)
                self.assertIn("permissions.json is in use by another program", said)
                self.assertNotIn("model", said)
                self.assertEqual((sort, saved["failure_kind"]), ("request_error", "request_error"), "no other model is offered")
                self.assertEqual((saved["status"], saved["failure_text"]), ("failed", said), "and the chat says it later too")

    def test_no_backup_model_is_tried_and_no_connection_is_left_alone(self):
        from services import bot_fallback, bot_model_turn, chat_service
        busy = atomic_io.StoreBusy("x/permissions.json", PermissionError(13, "Permission denied"))
        for error in (busy, bot_fallback.NotStarted(busy)):
            self.assertIn("permissions.json", chat_service.user_error_message(error))
            self.assertEqual(chat_service.failure_kind(error), "request_error")
        self.assertFalse(bot_model_turn.not_started(atomic_io.StoreBusy("x/credentials.json")))


class Accounts(Case):
    def setUp(self):
        super().setUp()
        self.users = {"users": {"sam": {"password_hash": "x", "is_admin": True, "account_id": "abc", "created_at": 1}}}
        self.path = self.store("auth.json", self.users)
        self.swap(auth, "AUTH_FILE", str(self.path))
        self.swap(auth, "SESSIONS_FILE", str(self.dir / "sessions.json"))
        self.swap(auth, "PASSWORD_RESETS_FILE", str(self.dir / "password_resets.json"))
        self.swap(auth, "START_WAIT", 0.3)

    def test_a_refused_accounts_file_never_starts_empty(self):
        with held(self.path), self.assertRaises(atomic_io.StoreBusy):
            auth.AuthManager()
        self.assertEqual(self.read(self.path), self.users)
        self.assertTrue(auth.AuthManager().has_any_users())

    def test_refused_sign_ins_and_resets_never_start_empty(self):
        for name in ("sessions.json", "password_resets.json"):
            path = self.store(name, {})
            with held(path), self.assertRaises(atomic_io.StoreBusy):
                auth.AuthManager()

    def test_accounts_stay_on_while_the_settings_are_refused(self):
        path = self.store("settings.json", {"auth_enabled": True, "remote_access_port": 9123})
        self.swap(settings, "SETTINGS_FILE", str(path))
        self.swap(settings, "_known", {})
        self.swap(settings, "_refused", {})
        with held(path):
            self.assertTrue(auth.auth_enabled(), "never known: on, so nobody is taken for the one local person")
        self.assertTrue(auth.auth_enabled())
        with held(path):
            self.assertTrue(auth.auth_enabled())
            self.assertEqual(settings.get_setting("remote_access_port"), 9123)
            started = time.monotonic()
            for _ in range(20):
                settings.get_setting("remote_access_port")
            self.assertLess(time.monotonic() - started, 2, "a held file does not make every read wait")
            with self.assertRaises(atomic_io.StoreBusy):
                settings.update_settings(remote_access_port=9200)
        self.assertEqual(self.read(path), {"auth_enabled": True, "remote_access_port": 9123})
        path.write_text(json.dumps({"auth_enabled": False}), encoding="utf-8")
        self.assertFalse(auth.auth_enabled())
        with held(path):
            self.assertFalse(auth.auth_enabled(), "one person's Kairos asks for no sign-in either")


class Services(Case):
    def test_tasks_and_runs(self):
        tasks = self.store("tasks.json", {f"t{n}": {"id": f"t{n}", "name": "x", "created_at": n} for n in range(6)})
        runs = self.store("task_runs.json", [{"id": "r1", "task_id": "t1", "outcome": "succeeded"}])
        for path in (tasks, runs):
            with held(path), self.assertRaises(atomic_io.StoreBusy):
                task_module.TaskService(str(tasks))
        service = task_module.TaskService(str(tasks))
        self.assertEqual((len(service._tasks), len(service._runs)), (6, 1))

    def test_a_service_that_could_not_load_is_loaded_at_the_next_use(self):
        from core import accounts
        tasks = self.store("tasks.json", {"t1": {"id": "t1", "name": "x", "created_at": 1}})
        service = accounts.PerAccount(task_module.TaskService, lambda: str(tasks))
        with held(tasks), self.assertRaises(atomic_io.StoreBusy):
            service.current()
        self.assertEqual(len(service._tasks), 1)

    def test_bots_and_their_inbox(self):
        bots = self.store("agents.json", {})
        inbox = self.store("agents/inbox.json", [{"id": "i1"}])
        for path in (bots, inbox):
            with held(path), self.assertRaises(atomic_io.StoreBusy):
                agent_module.AgentService(str(bots))
        self.assertEqual(agent_module.AgentService(str(bots))._inbox, [{"id": "i1"}])

    def test_the_activity_feed(self):
        path = self.store("events.json", [{"message": "before"}])
        self.swap(events, "EVENTS_FILE", str(path))
        with held(path):
            events.emit("task.run", "while it was held")
        events.emit("task.run", "after")
        store_writer.flush(str(path))
        self.assertEqual([e["message"] for e in self.read(path)], ["before", "after"])

    def test_what_others_shared(self):
        kept = {"items": {"i1": {"id": "i1", "origin": "https://a.example", "key": "k"}}, "pending": {}, "install": "a" * 24}
        path = self.store("shared.json", kept)
        self.swap(shared_with_me, "_path", lambda: str(path))
        with held(path), self.assertRaises(atomic_io.StoreBusy):
            shared_with_me.install_id()
        self.assertEqual(self.read(path), kept)
        self.assertEqual(shared_with_me.install_id(), "a" * 24)

    def test_one_send_setting_saved_keeps_the_others(self):
        path = self.store("send_rules.json", {"per_person": 3, "quiet_start": "21:30", "other_names": ["Sam"]})
        self.swap(send_rules, "_settings_path", lambda user: str(path))
        with held(path), self.assertRaises(atomic_io.StoreBusy):
            send_rules.save_settings({"per_bot": 40}, user="sam")
        send_rules.save_settings({"per_bot": 40}, user="sam")
        saved = self.read(path)
        self.assertEqual((saved["per_person"], saved["per_bot"], saved["quiet_start"], saved["other_names"]),
                         (3, 40, "21:30", ["Sam"]))
        path.write_text("{broken", encoding="utf-8")
        send_rules.save_settings({"per_bot": 41}, user="sam")      # a broken file: the owner's save repairs it, as before
        self.assertEqual(self.read(path)["per_bot"], 41)


class Writer(Case):
    def setUp(self):
        super().setUp()
        self.swap(store_writer, "RETRY_SECONDS", 0.05)
        self.path = str(self.store("tasks.json", {"v": "old"}))
        self.refused, self.tries, self.real = True, 0, atomic_io._replace
        self.swap(store_writer, "_replace", self.replace)

    def replace(self, tmp, path, *args, **kwargs):
        if path == self.path and self.refused:
            self.tries += 1
            raise PermissionError(13, "Permission denied", path)
        return self.real(tmp, path, *args, **kwargs)

    def save_on_a_loop(self, value, path=None):
        async def run():
            store_writer.save(path or self.path, lambda: value)
            await asyncio.sleep(store_writer.COALESCE_SECONDS + 0.2)
        asyncio.run(run())

    def until(self, check):
        end = time.monotonic() + 5
        while not check() and time.monotonic() < end:
            time.sleep(0.02)
        self.assertTrue(check())

    def test_a_refused_write_is_tried_again_and_holds_no_other_store_up(self):
        self.save_on_a_loop({"v": "new"})
        other = str(self.dir / "other.json")
        self.save_on_a_loop({"v": "other"}, other)
        self.until(lambda: os.path.exists(other) and self.read(other) == {"v": "other"})
        self.until(lambda: self.tries > 1)
        self.assertTrue(store_writer.waiting())
        self.refused = False
        self.until(lambda: self.read(self.path) == {"v": "new"})
        self.until(lambda: not store_writer.waiting())

    def test_a_newer_state_is_never_followed_by_the_older_one(self):
        self.save_on_a_loop({"v": "new"})
        self.save_on_a_loop({"v": "newest"})
        self.refused = False
        self.until(lambda: self.read(self.path) == {"v": "newest"})
        time.sleep(0.3)
        self.assertEqual(self.read(self.path), {"v": "newest"})

    def test_the_flush_at_quit_writes_it(self):
        self.swap(store_writer, "RETRY_SECONDS", 60)        # the background writer will not come by again
        self.save_on_a_loop({"v": "new"})
        self.assertRaises(PermissionError, store_writer.flush)
        self.assertTrue(store_writer.waiting(), "a flush that was refused loses nothing either")
        threading.Timer(0.5, setattr, (self, "refused", False)).start()
        store_writer._at_exit()
        self.assertEqual(self.read(self.path), {"v": "new"})

    def test_a_flush_never_calls_a_write_done_that_is_just_being_refused(self):
        """The background writer is in the middle of the write when the flush comes: a backup or the end of Kairos."""
        inside, go_on = threading.Event(), threading.Event()

        def slow(tmp, path, *args, **kwargs):
            if threading.current_thread().name == "store-writer" and not inside.is_set():
                inside.set()
                go_on.wait(10)
            return self.replace(tmp, path, *args, **kwargs)
        self.swap(store_writer, "RETRY_SECONDS", 60)
        self.swap(store_writer, "_replace", slow)
        self.save_on_a_loop({"v": "new"})
        self.assertTrue(inside.wait(5))
        threading.Timer(0.3, go_on.set).start()
        self.assertRaises(PermissionError, store_writer.flush)
        self.assertTrue(store_writer.waiting())
        self.refused = False
        store_writer.flush()
        self.assertEqual(self.read(self.path), {"v": "new"})

    def test_a_folder_that_is_gone_is_not_waited_for(self):
        gone = self.dir / "gone"
        gone.mkdir()

        async def run():
            store_writer.save(str(gone / "tasks.json"), lambda: {})
            gone.rmdir()
            await asyncio.sleep(store_writer.COALESCE_SECONDS + 0.3)
        asyncio.run(run())
        self.assertFalse(store_writer.waiting())


class Start(Case):
    def setUp(self):
        super().setUp()
        from core import start_stores, startup_progress
        self.gate, self.progress = start_stores, startup_progress
        self.store("auth.json", {"users": {"sam": {}}})
        self.store("settings.json", {})
        self.tasks = self.store("accounts/abc/tasks.json", {})
        self.addCleanup(startup_progress.stop)

    def test_it_looks_at_every_store_that_is_read_once(self):
        for name in ("sessions.json", "password_resets.json", "layout.json", "tasks.json", "accounts/abc/agents.json",
                     "accounts/abc/agents/inbox.json", "accounts/abc/permissions.json", "accounts/abc/task_runs.json",
                     "accounts/abc/notes.json"):
            self.store(name, {})
        found = {Path(p).relative_to(self.dir).as_posix() for p in self.gate.files(str(self.dir))}
        self.assertEqual(found, {"auth.json", "settings.json", "sessions.json", "password_resets.json", "layout.json",
                                 "tasks.json", "accounts/abc/tasks.json", "accounts/abc/agents.json",
                                 "accounts/abc/agents/inbox.json", "accounts/abc/permissions.json",
                                 "accounts/abc/task_runs.json"})

    def test_free_stores_cost_no_wait(self):
        started = time.monotonic()
        self.assertFalse(self.gate.wait_until_free(str(self.dir), patience=5))
        self.assertLess(time.monotonic() - started, 1)

    def test_a_held_store_is_told_and_the_start_goes_on_when_it_is_free(self):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        said = {}

        def look():
            for _ in range(100):
                try:
                    urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=2)
                except urllib.error.HTTPError as error:
                    said.update(json.loads(error.read()), code=error.code)
                    if said["status"] == "blocked":
                        break
                except OSError:
                    pass
                time.sleep(0.05)
            with contextlib.suppress(urllib.error.HTTPError):
                urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=2)
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=2)
            except urllib.error.HTTPError as error:
                said["page"] = error.read().decode()
            stack.close()
        with patch.dict(os.environ, {"APP_PORT": str(port)}), contextlib.ExitStack() as stack:
            stack.enter_context(held(self.tasks))
            looking = threading.Thread(target=look)
            looking.start()
            self.assertTrue(self.gate.wait_until_free(str(self.dir), patience=0.5))
            looking.join()
        self.assertEqual((said["code"], said["status"]), (503, "blocked"))
        self.assertIn("tasks.json", said["detail"])
        self.assertIn("another program", said["detail"])
        self.assertIn("tasks.json", said["page"])
        self.assertEqual(self.progress.snapshot()["status"], "updating", "and then it starts")

    def test_a_store_taken_between_the_look_and_its_load_is_waited_for_too(self):
        self.swap(self.gate, "DATA_DIR", str(self.dir))
        self.swap(self.gate, "PATIENCE", 0.3)
        said = []
        self.swap(self.progress, "block", said.append)
        other = self.store("accounts/abc/notes.json", {"kept": 1})
        with contextlib.ExitStack() as stack:
            stack.enter_context(held(self.tasks))
            release = threading.Timer(2.5, stack.close)
            release.start()
            self.addCleanup(self.gate.end)
            self.gate.begin()
            self.assertEqual(atomic_io.read_store(str(self.tasks), None), {})
            release.join()
        self.assertEqual(len(said), 1)
        self.assertIn("tasks.json", said[0])
        with held(other):                               # not one of the stores the start needs: its reader deals with it
            self.assertRaises(atomic_io.StoreBusy, atomic_io.read_store, str(other), None)
        self.gate.end()
        with held(self.tasks):                          # after the start nothing waits like this
            self.assertRaises(atomic_io.StoreBusy, atomic_io.read_store, str(self.tasks), None)

    def test_the_app_looks_before_anything_reads_a_store(self):
        source = (ROOT / "app.py").read_text(encoding="utf-8")
        first, second = source.index("_start_stores.wait_until_free()"), source.rindex("_start_stores.wait_until_free()")
        self.assertLess(first, source.index("_account_migration.pending()"))
        self.assertLess(source.index("_account_migration.run()"), second)
        self.assertLess(second, source.index("from core.middleware import"))
        # Between that look and the end of the start a store that is taken is waited for as well.
        order = [source.index(text) for text in ("_start_stores.begin()", "_account_migration.pending()", "async def lifespan(")]
        order += [source.rindex("_start_stores.begin()"), source.index("await agent_calls.recover()"), source.index("_start_stores.end()"),
                  source.index("startup_progress.stop()"), source.rindex("_start_stores.end()")]
        self.assertEqual(order, sorted(order))
        self.assertTrue(source.rstrip().splitlines()[-1].startswith("_start_stores.end()"))

    def test_a_request_gets_the_plain_word(self):
        self.assertIn("@app.exception_handler(StoreBusy)", (ROOT / "app.py").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
