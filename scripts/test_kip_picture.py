"""Kip's custom face (2026-12-04): a picture David uploads as Kip's face is checked, kept in that account's own data only,
shown in Kip's companion record, and cleanly reset to the drawn look. Hostile input (SVG with a script, wrong type, a file that
is too big or only pretends to be a picture) is refused and nothing is written.

Runs on a throwaway data folder with two accounts. The upload routes themselves are covered by scripts/test_bots_avatar.py.

    .venv/Scripts/python.exe -B -X utf8 scripts/test_kip_picture.py
"""
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-kip-picture-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name

from PIL import Image  # noqa: E402

from core import account_migration, accounts  # noqa: E402
from core.auth import auth_manager  # noqa: E402


def picture(fmt="PNG", size=(32, 24)):
    buffer = io.BytesIO()
    Image.new("RGB", size, (200, 120, 40)).save(buffer, fmt)
    return buffer.getvalue()


class KipPicture(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        account_migration.run(_DATA.name)

    def setUp(self):
        from core import session_manager_store
        self.addCleanup(session_manager_store.close)
        auth_manager._users = {"users": {}}
        auth_manager._sessions = {}
        auth_manager.create_user("ada", "password-one-1", is_admin=True)
        auth_manager.create_user("bea", "password-two-2")
        self.ada, self.bea = (auth_manager.account_id(n) for n in ("ada", "bea"))
        from services import bot_avatar_service, front_desk
        from services.agent_service import agent_service
        self.avatars, self.front_desk, self.agents = bot_avatar_service, front_desk, agent_service
        for p in (patch("services.front_desk_cards.post_card"), patch.object(front_desk, "connections", return_value={})):
            p.start()
            self.addCleanup(p.stop)
        front_desk.ensure_all()

    def kip(self, account):
        with accounts.as_account(account):
            return self.front_desk.bot_id()

    def test_a_good_picture_is_kept_in_this_accounts_data_and_shows_in_the_companion_record(self):
        with accounts.as_account(self.ada):
            bot = self.front_desk.bot_id()
            staged = self.avatars.store(self.avatars.bot_scope(bot), picture("WEBP"))
            self.assertEqual(staged["mime"], "image/webp")
            self.agents.update(bot, avatar_image=self.avatars.framing({**staged, "shape": "rounded", "zoom": 1.5, "focus_x": 0.3}))
            record = self.front_desk.companion("ada")
            folder = Path(self.avatars._scope_dir(self.avatars.bot_scope(bot))).resolve()
            self.assertTrue(str(folder).startswith(str(Path(_DATA.name).resolve())), "inside the data folder")
            self.assertIn("accounts", folder.parts, "inside this account's own folder")
        self.assertEqual(record["picture"]["asset_id"], staged["asset_id"])
        self.assertEqual((record["picture"]["shape"], record["picture"]["zoom"], record["picture"]["focus_x"]), ("rounded", 1.5, 0.3))
        self.assertEqual(record["picture"]["url"], f"/api/agents/{bot}/avatar-image/{staged['asset_id']}")
        self.assertTrue(record["look"], "the drawn look is still there under the picture")

    def test_another_account_cannot_read_it(self):
        with accounts.as_account(self.ada):
            ada_bot = self.front_desk.bot_id()
            staged = self.avatars.store(self.avatars.bot_scope(ada_bot), picture())
        with accounts.as_account(self.bea):
            bea_bot = self.front_desk.bot_id()
            self.assertNotEqual(ada_bot, bea_bot)
            self.assertFalse(self.avatars.exists(self.avatars.bot_scope(bea_bot), staged["asset_id"]))
            self.assertFalse(self.avatars.exists(self.avatars.bot_scope(ada_bot), staged["asset_id"]), "not even under the other bot's name")
            self.assertIsNone(self.front_desk.companion("bea")["picture"])

    def test_hostile_files_are_refused_and_nothing_is_written(self):
        svg = b'<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>fetch("//evil")</script><circle r="4"/></svg>'
        bad = {"svg with a script": svg, "html": b"<html><script>1</script></html>", "text": b"hello", "empty": b"",
               "a gif header and nothing else": b"GIF89a", "a truncated png": picture()[:-20],
               "a pdf": b"%PDF-1.4\n1 0 obj<<>>endobj", "a png that is really a script": b"\x89PNG\r\n\x1a\n<script>alert(1)</script>"}
        with accounts.as_account(self.ada):
            scope = self.avatars.bot_scope(self.front_desk.bot_id())
            for name, data in bad.items():
                with self.assertRaises(self.avatars.AvatarError, msg=name):
                    self.avatars.store(scope, data)
            with self.assertRaises(self.avatars.AvatarError):
                self.avatars.store(scope, b"x" * (self.avatars.MAX_UPLOAD_BYTES + 1))
            folder = Path(self.avatars._scope_dir(scope))
            self.assertEqual(list(folder.iterdir()) if folder.exists() else [], [], "nothing was written")

    def test_a_picture_cannot_be_applied_unless_it_was_uploaded_for_this_kip(self):
        with accounts.as_account(self.ada):
            bot = self.front_desk.bot_id()
            for fake in ("../../etc/passwd", "0" * 32, "x" * 32):
                with self.assertRaises(ValueError):
                    self.agents.update(bot, avatar_image=self.avatars.framing({"asset_id": fake}))
            self.assertIsNone(self.front_desk.companion("ada")["picture"])

    def test_reset_brings_back_the_drawn_look_and_leaves_no_file(self):
        with accounts.as_account(self.ada):
            bot = self.front_desk.bot_id()
            look = self.front_desk.companion("ada")["look"]
            staged = self.avatars.store(self.avatars.bot_scope(bot), picture())
            self.agents.update(bot, avatar_image=self.avatars.framing(staged))
            self.agents.update(bot, avatar_image=None, mascot_expression=None)
            self.avatars.prune(bot, None)
            after = self.front_desk.companion("ada")
            folder = Path(self.avatars._scope_dir(self.avatars.bot_scope(bot)))
            self.assertEqual(list(folder.iterdir()), [])
        self.assertIsNone(after["picture"])
        self.assertEqual(after["look"], look)


if __name__ == "__main__":
    unittest.main()
