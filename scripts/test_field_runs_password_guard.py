"""A password typed into a chat is refused and removed (2.4.0 field runs, field report item 38; host feature
password_guard).

- The detector finds "my password is x", "pw: x", "passcode = x" and leaves ordinary sentences alone.
- Off: nothing is read.
- On, an ordinary chat: no model turn starts, the saved message holds the mark and never the password, and the reply
  points to Saved logins.
- On, a Bots conversation: refused with the same line, nothing saved.

Fakes only. Run: python scripts/test_field_runs_password_guard.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-password-guard-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import HTTPException  # noqa: E402

from core import settings  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import chat_live, password_guard  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()

SECRET = "Tr0ub4dor-9x"


class Guard(unittest.TestCase):
    def tearDown(self):
        settings.update_settings(host_features={})

    def test_the_detector(self):
        for text in (f"my password is {SECRET}", f"login with pw: {SECRET}", f'passcode = "{SECRET}"', f"Password - {SECRET} ok?"):
            out = password_guard.redact(text)
            self.assertIsNotNone(out, text)
            self.assertNotIn(SECRET, out)
            self.assertIn(password_guard.MARK, out)
        for text in ("the password is wrong", "my password is saved in Kairos", "what is a good password?",
                     "password reset email", "pw: ok"):
            self.assertIsNone(password_guard.redact(text), text)

    def test_off_reads_nothing(self):
        sid = session_manager.create_session("Chat", owner_user="ana")["id"]
        self.assertIsNone(asyncio.run(password_guard.handle(sid, "ana", f"my password is {SECRET}")))

    def test_an_ordinary_chat_keeps_the_mark_and_never_the_password(self):
        settings.update_settings(host_features={"password_guard": True})
        sid = session_manager.create_session("Chat", owner_user="ana")["id"]
        with patch.object(chat_live, "text_control_turn", lambda *a, **k: {"turn_id": "t1"}):
            result = asyncio.run(password_guard.handle(sid, "ana", f"my password is {SECRET}"))
        self.assertEqual(result["turn_id"], "t1")
        self.assertEqual(result["text_control"]["kind"], "password_refused")
        saved = str(session_manager.get_session(sid)["messages"])
        self.assertNotIn(SECRET, saved)
        self.assertIn(password_guard.MARK, saved)
        self.assertIn("Saved logins", saved)
        self.assertIsNone(asyncio.run(password_guard.handle(sid, "ana", "hello there")))

    def test_a_bots_conversation_is_refused_and_saves_nothing(self):
        settings.update_settings(host_features={"password_guard": True})
        sid = session_manager.create_session("Bot chat", owner_user="ana")["id"]
        with patch.object(chat_live, "require_session", lambda session_id, user: {"id": session_id, "agent_id": "bot1"}):
            return self._bots(sid)

    def _bots(self, sid):
        with self.assertRaises(HTTPException) as caught:
            asyncio.run(password_guard.handle(sid, "ana", f"password: {SECRET}"))
        self.assertEqual(caught.exception.status_code, 422)
        self.assertNotIn(SECRET, str(session_manager.get_session(sid)))
        self.assertEqual(session_manager.get_session(sid)["messages"], [])


if __name__ == "__main__":
    unittest.main()
