"""New chats start on Full access ("auto") when their owner is an admin (David, 2026-12-12); anyone else stays
Supervised ("base"). Covers the one helper (core/session_manager.default_permission_mode), forks, channel chats,
and that a non-admin can never end up RUNNING in auto, even from a saved "auto" (a demoted owner).
Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_default_permission_mode.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

fixture = tempfile.TemporaryDirectory(prefix="kairos-default-mode-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = fixture.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import HTTPException  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from core.codex_brain import CodexBrain  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.session_manager import default_permission_mode, session_manager  # noqa: E402
from services import chat_controls  # noqa: E402

ADMIN, MEMBER = "boss", "guest"


def admins_only(user):
    return user == ADMIN


class DefaultModeTests(unittest.TestCase):
    def setUp(self):
        for target in (patch.object(auth_manager, "is_admin", side_effect=admins_only),
                       patch("services.chat_controls.auth_manager.is_admin", side_effect=admins_only)):
            target.start()
            self.addCleanup(target.stop)

    def made(self, owner, **kwargs):
        sid = session_manager.create_session("t", owner_user=owner, **kwargs)["id"]
        self.addCleanup(session_manager.delete_session, sid)
        return session_manager.get_session(sid)

    def test_the_helper_is_admin_only(self):
        self.assertEqual(default_permission_mode(ADMIN), "auto")
        self.assertEqual(default_permission_mode(MEMBER), "base")
        self.assertEqual(default_permission_mode(None), "base")

    def test_new_chats_follow_the_owner(self):
        self.assertEqual(self.made(ADMIN)["permission_mode"], "auto")
        self.assertEqual(self.made(MEMBER)["permission_mode"], "base")
        self.assertEqual(self.made(None)["permission_mode"], "base")

    def test_a_caller_holding_outside_content_can_pin_base(self):
        self.assertEqual(self.made(ADMIN, permission_mode="base")["permission_mode"], "base")

    def test_channel_chats_follow_the_default(self):
        sid = session_manager.get_or_create_channel_session("test:default-mode", "Channel", owner_user=ADMIN)
        self.addCleanup(session_manager.delete_session, sid)
        self.assertEqual(session_manager.get_session(sid)["permission_mode"], "auto")

    def test_a_fork_keeps_the_mark_for_outside_text(self):
        """2026-12-23: a copy of a chat holding outside text no longer asked before an email, a share or a deletion."""
        def fork_of(sid):
            session_manager.append_message(sid, "user", "hello")
            self.addCleanup(session_manager.delete_session, sid)
            fork = session_manager.fork_session(sid, 0)["id"]
            self.addCleanup(session_manager.delete_session, fork)
            return session_manager.get_session(fork).get("untrusted_context"), fork
        plain, marked = session_manager.create_session("Plain")["id"], session_manager.create_session("Course")["id"]
        session_manager.set_untrusted_context(marked, "school tab: course material")
        self.assertIsNone(fork_of(plain)[0])
        kept, copy_id = fork_of(marked)
        self.assertEqual(kept, "school tab: course material")
        self.assertEqual(fork_of(copy_id)[0], kept, "a copy of the copy too")
        for key in ("discord:b1", "conn:c1:room"):
            self.assertEqual(fork_of(session_manager.get_or_create_channel_session(key, "Room"))[0], "messages that came through a channel")
        self.assertIsNone(fork_of(session_manager.get_or_create_channel_session("school:c1", "Course chat"))[0], "a tab marks its own")

    def test_a_channels_old_chat_is_marked_when_the_channel_gets_a_new_one(self):
        """2026-12-23: deleted, replaced, then restored, the old chat was no channel's any more, and nothing marked it."""
        for key, mark in (("discord:b2", "messages that came through a channel"), ("school:c2", None)):
            old = session_manager.get_or_create_channel_session(key, "Room")
            self.assertEqual(session_manager.get_or_create_channel_session(key, "Room"), old)
            self.assertIsNone(session_manager.get_session(old).get("untrusted_context"), "nothing moved yet")
            store.trash_sessions([old], 1.0, "david", old)
            new = session_manager.get_or_create_channel_session(key, "Room")
            self.assertNotEqual(new, old)
            store.restore_sessions([old], top=old)
            for sid in (old, new):
                self.addCleanup(session_manager.delete_session, sid)
            self.assertEqual([session_manager.get_session(i).get("untrusted_context") for i in (old, new)], [mark, None], key)
        marked = session_manager.create_session("Its own words")["id"]
        self.addCleanup(session_manager.delete_session, marked)
        session_manager.set_untrusted_context(marked, "school tab: course material")
        store.set_channel_session("discord:b3", marked)
        store.set_channel_session("discord:b3", session_manager.get_or_create_channel_session("discord:b2", "Room"))
        self.assertEqual(session_manager.get_session(marked)["untrusted_context"], "school tab: course material")

    def test_forks_start_like_new_chats_not_like_the_source(self):
        for owner, source_mode, expected in ((ADMIN, "base", "auto"), (ADMIN, "auto", "auto"),
                                             (MEMBER, "auto", "base"), (MEMBER, "base", "base")):
            source = self.made(owner)
            session_manager.append_message(source["id"], "user", "q")
            session_manager.set_permission_mode(source["id"], source_mode)
            fork = session_manager.fork_session(source["id"], 0)
            self.addCleanup(session_manager.delete_session, fork["id"])
            self.assertEqual(session_manager.get_session(fork["id"])["permission_mode"], expected, (owner, source_mode))

    def test_a_non_admin_cannot_choose_auto(self):
        sid = self.made(MEMBER)["id"]
        with self.assertRaises(HTTPException) as caught:
            asyncio.run(chat_controls.apply_permission_mode(sid, "auto", MEMBER))
        self.assertEqual(caught.exception.status_code, 403)
        self.assertEqual(session_manager.get_session(sid)["permission_mode"], "base")

    def test_a_saved_auto_never_runs_for_a_non_admin(self):
        """An owner who stops being an admin keeps their saved "auto", but the turn runs as a non-admin: the
        brain forces Supervised (core/codex_brain.py; the Claude brain and the broker gate on is_admin too)."""
        sid = self.made(ADMIN)["id"]
        self.assertEqual(session_manager.get_session(sid)["permission_mode"], "auto")
        demoted = CodexBrain(session_id=sid, is_admin=False)
        self.assertEqual(demoted.permission_mode, "base")
        self.assertNotIn("--dangerously-bypass-approvals-and-sandbox", demoted._build_args("codex"))
        self.assertEqual(CodexBrain(session_id=sid, is_admin=True).permission_mode, "auto")

    def test_the_broker_ignores_auto_unless_the_runner_is_an_admin(self):
        from core import permissions
        sid = self.made(ADMIN)["id"]
        asked = []

        async def run(is_admin):
            decision = asyncio.wait_for(permissions.decide(surface=f"chat:{sid}", tool="Bash", arguments={}, target="ls",
                                                          is_admin=is_admin, timeout=0.2), 2)
            return await decision

        with patch.object(permissions, "_load", return_value={"rules": [], "audit": []}), \
                patch.object(permissions, "_save"), patch.object(permissions, "_record", side_effect=lambda *a, **k: asked.append(k or a)):
            admin = asyncio.run(run(True))
            self.assertEqual((admin.behavior, admin.reason), ("allow", "Allowed by this chat's Auto mode."))
            outcome = asyncio.run(run(False))
            self.assertNotEqual(outcome.reason, "Allowed by this chat's Auto mode.")


if __name__ == "__main__":
    unittest.main()
