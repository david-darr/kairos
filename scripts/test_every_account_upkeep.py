"""Work Kairos does by itself after a start, or every hour, reaches every account and not only the first admin's:
a Studio job the restart cut off, a change of who answers (or a message for a busy bot) that waited for a reply, and the
summary's copy of a call transcript whose days are over.

Nothing here sets an account, as in the app's own start. No model. Run:
.venv/Scripts/python.exe -B -X utf8 scripts/test_every_account_upkeep.py
"""
import asyncio
import atexit
import os
import sys
import tempfile
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-every-account-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
os.environ["AUTH_ENABLED"] = "true"
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

import app as kairos  # noqa: E402,F401
from core import accounts, settings, studio_job_bridge, studio_jobs  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from core.atomic_io import write_json_atomic  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import agent_calls, chat_bot_service  # noqa: E402
from services.agent_service import agent_service  # noqa: E402
from scripts.test_chat_trash import _let_go  # noqa: E402

atexit.register(_let_go)


class EveryAccount(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        auth_manager._users = {"users": {}}
        auth_manager._sessions = {}
        auth_manager.create_user("rowan", "first-password-1", is_admin=True)
        auth_manager.create_user("bea", "second-password-2")
        cls.who = {name: auth_manager.account_id(name) for name in ("rowan", "bea")}
        for account in cls.who.values():
            with accounts.as_account(account):
                settings.update_settings(host_features={"studio_jobs": True, "chat_bot": True, "call_recap": True})

    def each(self, make):
        """{name: what `make(name)` gave in that account}."""
        found = {}
        for name, account in self.who.items():
            with accounts.as_account(account):
                found[name] = make(name)
        return found

    def setUp(self):
        self.assertIsNone(accounts.current_account())

    def test_a_studio_job_cut_off_by_a_restart_is_interrupted(self):
        jobs = self.each(lambda name: studio_jobs.start("render", f"film-{name}")["id"])
        self.assertEqual(set(studio_job_bridge.interrupt_on_start()), set(jobs.values()))
        self.assertEqual(self.each(lambda name: studio_jobs.get(jobs[name])["state"]),
                         {"rowan": "interrupted", "bea": "interrupted"})

    def test_one_accounts_trouble_does_not_stop_the_next(self):
        jobs = self.each(lambda name: studio_jobs.start("render", f"other-{name}")["id"])
        real = studio_jobs.reconcile

        def reconcile(**kw):
            if accounts.current_account() == self.who["rowan"]:
                raise OSError("disk")
            return real(**kw)
        with patch.object(studio_jobs, "reconcile", reconcile), self.assertLogs("kairos.studio_job_bridge", "ERROR"):
            self.assertEqual(studio_job_bridge.interrupt_on_start(), [jobs["bea"]])

    def test_a_change_of_who_answers_and_a_waiting_message_go_on(self):
        def make(name):
            bot = agent_service.create(f"Pia of {name}")["id"]
            changed, waiting = (session_manager.create_session(t, owner_user=name)["id"] for t in ("Changed", "Waiting"))
            store.update_document(changed, lambda d: d.update(attached_pending={"agent_id": bot}))
            store.update_document(waiting, lambda d: d.update(attached_agent_id=bot, attached_wait={
                "index": 0, "at": 1, "user": name, "text": "hello", "attachment_ids": [], "metadata": None}))
            return bot, changed, waiting
        made = self.each(make)
        started = []

        async def release(session_id, **kw):
            started.append((accounts.effective_account(), session_id))
        with patch.object(chat_bot_service, "release_wait", release):
            asyncio.run(chat_bot_service.startup())
        for name, (bot, changed, waiting) in made.items():
            with accounts.as_account(self.who[name]):
                doc = session_manager.get_session(changed)
            self.assertEqual((doc.get("attached_agent_id"), doc.get("attached_pending")), (bot, None), name)
            self.assertIn((self.who[name], waiting), started, name)

    def test_the_summary_loses_its_copy_of_the_words_with_the_call(self):
        ended = time.time() - 8 * 86400

        def make(name):
            sid, call = session_manager.create_session("Call", owner_user=name)["id"], uuid.uuid4().hex
            session_manager.upsert_call_summary(sid, call, "**Call summary.** Fine.", details={
                "transcript": "secret words", "lines": ["secret words"], "recap": {"decided": []}})
            path = Path(accounts.path("agent_calls")) / f"{call}.json"
            path.parent.mkdir(parents=True, exist_ok=True)
            write_json_atomic(str(path), {"id": call, "owner": name, "parent_id": sid, "ended": True, "ended_at": ended,
                                          "keep_days": 7, "transcript_md": "secret words", "messages": []})
            return sid
        chats = self.each(make)
        self.assertEqual(agent_calls.sweep_kept(), 2)

        def left(name):
            message = next(m for m in session_manager.get_session(chats[name])["messages"] if m.get("call_summary_id"))
            return sorted(message["call_details"])
        self.assertEqual(self.each(left), {"rowan": ["recap"], "bea": ["recap"]})


if __name__ == "__main__":
    unittest.main()
