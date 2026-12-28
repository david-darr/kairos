"""Chats made while Kairos had no accounts, after its person turned sign-in on (core/accounts.py same_person).

Their owner is written as "local". That is the account that took the "local" folder over, so its person answers a
question in them, opens their Workspace and deletes them with their branches as before. Nobody else does.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_owner_before_sign_in.py
"""
import asyncio
import sys
import unittest
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_chat_bot import Base  # noqa: E402  (its temp data folder and three accounts)

from core import accounts, permissions  # noqa: E402
from core.auth import SINGLE_USER, auth_manager  # noqa: E402
from services import background_tasks, bot_attention, chat_family, chat_text_controls, chat_workspace  # noqa: E402


class OlderChats(Base):
    def setUp(self):
        super().setUp()
        self.old = self.chat(owner="local")
        took = patch.dict(auth_manager._users["users"]["rowan"], {"account_id": accounts.LOCAL_ID})
        self.took_over = took
        self.addCleanup(patch.stopall)

    def opens(self, user):
        try:
            return bool(chat_workspace.owned(self.old, user))
        except KeyError:
            return False

    def answer(self, who):
        """The route itself, with the chat's own question waiting."""
        waiting = SimpleNamespace(kind="question", surface=f"chat:{self.old}", background=False, owner=None)
        session = self.doc(self.old)
        with patch.object(permissions, "pending_request", return_value=waiting), \
                patch.object(permissions, "respond", return_value=None) as given, patch.object(permissions, "_card_settle"), \
                patch("services.chat_service.session_manager.get_session", return_value=session):
            code = self.clients[who].post("/api/permissions/q1/respond", json={"answers": {"a": "b"}}).status_code
        return code, given.called

    def test_nobody_while_no_account_took_the_folder_over(self):
        for who in ("rowan", "bea", "cass"):
            self.assertFalse(self.opens(who), who)
            self.assertFalse(chat_family.can_delete(self.doc(self.old), who), who)

    def test_its_own_person_opens_the_workspace_deletes_and_types_controls(self):
        session = self.doc(self.old)
        with patch.object(chat_workspace.session_manager, "get_session", return_value=session), self.took_over:
            self.assertTrue(self.opens("rowan"))
            self.assertTrue(chat_family.can_delete(session, "rowan"))
            self.assertTrue(chat_text_controls.owns(session, "rowan"))

    def test_its_own_person_answers_a_question(self):
        with self.took_over:
            self.assertEqual(self.answer("rowan"), (200, True))

    def test_nobody_else(self):
        session = self.doc(self.old)
        with patch.object(chat_workspace.session_manager, "get_session", return_value=session), self.took_over:
            for who in ("bea", "cass"):
                self.assertFalse(self.opens(who), who)
                self.assertFalse(chat_family.can_delete(session, who), who)
                self.assertFalse(chat_text_controls.owns(session, who), who)
                self.assertEqual(self.answer(who), (404, False), who)

    def waiting(self, kind="permission"):
        """A step of this chat's background work that waits for its person, as core/permissions.py keeps it."""
        choices = [{"id": "once", "behavior": "allow", "scope": "once"}, {"id": "reject", "behavior": "deny", "scope": "once"}]
        request = permissions.Request(
            id=uuid.uuid4().hex, surface=f"chat:{self.old}", tool="run_command", target=None, title="Run a command", description="dir",
            arguments={}, choices=choices, answer=self.loop.create_future())
        request.kind, request.background, request.owner, request.origin = kind, True, "local", "a background step"
        permissions._pending[request.id] = request
        self.addCleanup(permissions._pending.pop, request.id, None)
        return request

    def test_a_background_step_asks_its_own_person_and_nobody_else(self):
        self.loop = asyncio.new_event_loop()
        self.addCleanup(self.loop.close)
        session = self.doc(self.old)
        chats = patch("services.chat_service.session_manager.get_session", return_value=session)
        with chats, self.took_over:
            for who, mine in (("bea", False), ("cass", False), ("rowan", True)):
                step = self.waiting()
                code = 200 if mine else 404
                rows = [row["id"] for row in bot_attention.background_rows(who)]
                self.assertEqual(f"permission:{step.id}" in rows, mine, who)
                self.assertEqual(background_tasks.owner_allowed(self.old, who), mine, who)
                page = self.clients[who]
                self.assertEqual(page.post(f"/api/permissions/{step.id}/typed", json={"text": "later"}).status_code, code, who)
                said = page.post(f"/api/permissions/{step.id}/answer", json={"choice": "once"})
                self.assertEqual((said.status_code, step.answer.done()), (code, mine), (who, said.text))
                asked = self.waiting("question")
                with patch.object(permissions, "respond", return_value=None) as given, patch.object(permissions, "_card_settle"):
                    said = page.post(f"/api/permissions/{asked.id}/respond", json={"answers": {"a": "b"}})
                self.assertEqual((said.status_code, given.called), (code, mine), (who, said.text))

    def test_its_person_answers_a_background_step_in_the_inbox(self):
        self.loop = asyncio.new_event_loop()
        self.addCleanup(self.loop.close)
        with self.took_over:
            for who, mine in (("cass", False), ("rowan", True)):
                step = self.waiting()
                row = {"id": f"permission:{step.id}", "kind": "approval"}
                with patch.object(bot_attention.store, "set_inbox"), patch.object(bot_attention.store, "set_outcome"):
                    try:
                        bot_attention._settle(who, row, "allow", "", None)
                    except HTTPException as refused:
                        self.assertEqual((refused.status_code, mine), (404, False), who)
                self.assertEqual(step.answer.done(), mine, who)

    def test_an_account_never_counts_as_another(self):
        with self.took_over:
            self.assertFalse(accounts.same_person("rowan", "cass"))
            self.assertFalse(accounts.same_person("gone", "rowan"))
            self.assertFalse(accounts.same_person("gone", "also gone"))
            self.assertFalse(accounts.same_person(None, "rowan"))
            self.assertFalse(accounts.same_person("local", None))
            self.assertTrue(accounts.same_person(SINGLE_USER, "rowan"))


if __name__ == "__main__":
    unittest.main(verbosity=1)
