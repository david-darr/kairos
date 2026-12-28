"""Deleting characters and styles (Delete Characters and Styles build spec, 2026-11-15; core/content_trash.py,
routes/content_trash_routes.py): delete to the account's trash, restore (a taken name gets a free one, and the answer says
so), purge only after 30 days (the clock injected), the in-use refusals listing every use, switch-and-delete, isolation
between two accounts, the person-only ways in (the desktop shell's secret or a paired phone; never a terminal token, a
model's tool token or a plain session), and no model tool that deletes.

Two real accounts on a throwaway data folder, through the store and the real routes.
"""
import inspect
import os
import threading
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-content-trash-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
os.environ["AUTH_ENABLED"] = "true"
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

from fastapi.testclient import TestClient  # noqa: E402

import app as kairos  # noqa: E402
from core import accounts, bot_policy, character_store as cs, cli_access, content_trash as trash  # noqa: E402
from core import settings, style_pack_store as store, tool_registry, video_store  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from routes import bot_approval_routes, content_trash_routes  # noqa: E402
from services.content_studio import close_all, studio  # noqa: E402
import atexit  # noqa: E402


def _let_go():
    import logging
    from core import bot_rooms_store
    close_all()
    bot_rooms_store.close()
    for logger in [logging.getLogger()] + [logging.getLogger(n) for n in logging.root.manager.loggerDict]:
        for handler in list(getattr(logger, "handlers", [])):
            if isinstance(handler, logging.FileHandler):
                handler.close()
                logger.removeHandler(handler)


atexit.register(_let_go)
DAY = 86400.0
SECRET = "desktop-secret-for-trash"
_N = [0]


def unique(prefix):
    _N[0] += 1
    return f"{prefix} {_N[0]}"


def approved_character(name):
    meta = cs.create(cs.starter("round", name=name))
    cs.set_sheet(meta["id"], 1, b"\x89PNG test sheet", {"ok": True})
    return cs.decide(meta["id"], 1, True, "test")


def pack(name, cast=(), approve=False):
    from copy import deepcopy
    data = {**deepcopy(store.STARTER), "name": name, "characters": [{"character": c, "version": 1} for c in cast]}
    meta = store.create(data, by="test")
    if approve:
        for c in cast:
            if not cs.is_approved(c, 1):
                cs.set_sheet(c, 1, b"\x89PNG test sheet", {"ok": True})
                cs.decide(c, 1, True, "test")
        store.submit(meta["id"], 1, {"video_id": "000000000000", "seconds": 20.0, "notes": []})
        meta = store.decide(meta["id"], 1, True, "test")
    return meta


_CHANNEL = {}


def channel():
    key = accounts.effective_account()
    if key not in _CHANNEL:
        niche = studio.create_niche("Trash niche")
        _CHANNEL[key] = studio.create_channel(niche["id"], "youtube", "@trash" + key[:4])
    return _CHANNEL[key]


def video(title, cast=(), style=None, rendered=False, recorded=True):
    options = {"cast": [{"character": c, "version": 1} for c in cast]} if cast else {}
    if style:
        options["style_pack"] = {"id": style, "version": 1}
    p = video_store.create(title, look="nordic", owner="david", beats=[{"id": "a", "kind": "title", "text": title, "bars": 1}], **options)
    if rendered:
        (video_store._folder(p["id"]) / "renders" / "16-9-v1.mp4").write_bytes(b"x")
        if recorded:          # what the renderer records when it finishes (video_store.mark_rendered)
            video_store.mark_rendered(p["id"], p["version"], "16-9-v1.mp4")
    return p


class Accounts(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        auth_manager._users = {"users": {}}
        auth_manager._sessions = {}
        auth_manager.create_user("david", "first-password-1", is_admin=True)
        auth_manager.create_user("bea", "second-password-2")
        cls.david, cls.bea = auth_manager.account_id("david"), auth_manager.account_id("bea")
        cls.clients = {}
        for name, password in (("david", "first-password-1"), ("bea", "second-password-2")):
            client = TestClient(kairos.app)
            r = client.post("/api/auth/login", json={"username": name, "password": password})
            assert r.status_code == 200, r.text
            cls.clients[name] = client

    def setUp(self):
        self._scope = accounts.as_account(self.david)
        self._scope.__enter__()
        patcher = patch.object(bot_approval_routes, "DESKTOP_SECRET", SECRET)
        patcher.start()
        self.addCleanup(patcher.stop)

    def tearDown(self):
        self._scope.__exit__(None, None, None)

    # The desktop way: the page asks for a code, the shell reads it and acts with its secret.
    def ask(self, action, kind=None, item_id=None, to=None, who="david", headers=None):
        body = {"action": action, **({"kind": kind} if kind else {}), **({"id": item_id} if item_id else {}), **({"to": to} if to else {})}
        return self.clients[who].post("/api/content-trash/ask", json=body, headers=headers or {})

    def shell(self, path, nonce, headers=None, host="127.0.0.1"):
        return TestClient(kairos.app, client=(host, 5)).post(f"/api/content-trash/internal/{path}", json={"nonce": nonce},
                                                              headers={"X-Kairos-Desktop": SECRET} if headers is None else headers)

    def desktop(self, action, kind=None, item_id=None, to=None, who="david"):
        r = self.ask(action, kind, item_id, to, who)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertIn("nonce", r.json(), r.json())
        described = self.shell("describe", r.json()["nonce"])
        self.assertEqual(described.status_code, 200, described.text)
        return self.shell("act", r.json()["nonce"])


class DeleteAndRestore(Accounts):
    def test_delete_moves_the_folder_into_the_accounts_own_trash_and_restore_puts_it_back(self):
        c = cs.create(cs.starter("square", name=unique("Moved")))
        live = cs._folder(c["id"])
        r = self.desktop("delete", "character", c["id"])
        self.assertEqual(r.status_code, 200, r.text)
        self.assertFalse(live.exists())
        held = trash.trash_root("character") / c["id"]
        self.assertTrue((held / "meta.json").is_file() and (held / "v1.json").is_file())
        self.assertEqual(held.resolve().parents[2], Path(accounts.account_dir()).resolve(), "inside this account's folder")
        with self.assertRaises(LookupError):
            cs.get(c["id"])
        self.assertNotIn(c["id"], [m["id"] for m in cs.list_all()])
        listed = self.clients["david"].get("/api/content-trash").json()
        item = next(i for i in listed["items"] if i["id"] == c["id"])
        self.assertEqual((item["kind"], item["name"], item["days_left"], listed["retention_days"]), ("character", c["name"], 30, 30))
        r = self.desktop("restore", "character", c["id"])
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((r.json()["renamed"], r.json()["message"]), (False, f"Restored the character {c['name']}."))
        self.assertEqual(cs.get(c["id"])["name"], c["name"])
        self.assertFalse(held.exists())
        self.assertFalse((live / trash.RECORD).exists())

    def test_a_taken_name_is_renamed_on_restore_and_the_answer_says_so(self):
        name = unique("Clash")
        first = cs.create(cs.starter("round", name=name))
        self.assertEqual(self.desktop("delete", "character", first["id"]).status_code, 200)
        cs.create(cs.starter("round", name=name))           # the name is free again, and taken
        r = self.desktop("restore", "character", first["id"])
        self.assertEqual(r.status_code, 200, r.text)
        out = r.json()
        self.assertEqual((out["renamed"], out["renamed_from"], out["name"]), (True, name, f"{name} 2"))
        self.assertIn(f"as {name} 2, because {name} is taken", out["message"])
        self.assertEqual(cs.get(first["id"])["name"], f"{name} 2")
        # A new version keeps the new name without being told it again.
        meta = cs.new_version(first["id"], {"accessory": "cap"})
        self.assertEqual((meta["name"], cs.spec(first["id"], 2)["name"]), (f"{name} 2", f"{name} 2"))
        # A style too.
        pname = unique("Pack clash")
        p = pack(pname)
        self.assertEqual(self.desktop("delete", "style_pack", p["id"]).status_code, 200)
        pack(pname)
        out = self.desktop("restore", "style_pack", p["id"]).json()
        self.assertTrue(out["renamed"])
        self.assertEqual(store.get(p["id"])["name"], out["name"])
        self.assertNotEqual(out["name"], pname)

    def test_a_restored_style_brings_its_trashed_characters_back(self):
        c = cs.create(cs.starter("round", name=unique("Cast")))
        p = pack(unique("With cast"), [c["id"]])
        self.assertEqual(self.desktop("delete", "style_pack", p["id"]).status_code, 200)
        self.assertEqual(self.desktop("delete", "character", c["id"]).status_code, 200, "the style in the trash does not hold it")
        out = self.desktop("restore", "style_pack", p["id"]).json()
        self.assertEqual(out["restored_with"], [c["name"]])
        self.assertIn("Its characters came back too", out["message"])
        self.assertEqual(cs.get(c["id"])["name"], c["name"])

    def test_a_deleted_starter_style_can_be_installed_again(self):
        with accounts.as_account(self.bea):
            first = store.install_starter(store.STARTER_3D_ID, by="bea")
            with self.assertRaises(store.ApprovalError):
                store.install_starter(store.STARTER_3D_ID, by="bea")
            trash.delete("style_pack", first["id"], "bea", "desktop")
            again = store.install_starter(store.STARTER_3D_ID, by="bea")
            self.assertNotEqual(again["id"], first["id"])

    def test_the_store_itself_refuses_any_surface_but_the_app(self):
        c = cs.create(cs.starter("round", name=unique("Surface")))
        for surface in (None, "", "routine", "bot", "cli", "tool"):
            with self.assertRaises(PermissionError):
                trash.delete("character", c["id"], "a bot", surface)
        with self.assertRaises(PermissionError):
            trash.purge_now("a bot", "routine")
        cs.get(c["id"])


class Purge(Accounts):
    def test_the_startup_sweep_makes_no_studio_database(self):
        """2026-12-23: every start left an open, empty Studio database in each account that had never used Studio."""
        from services import content_studio
        auth_manager.create_user("cal", "third-password-3")
        with accounts.as_account(auth_manager.account_id("cal")):
            self.assertEqual(trash.purge_expired(), [])
            self.assertFalse(os.path.exists(content_studio.db_path()))

    def test_nothing_younger_than_30_days_is_purged_and_older_ones_go(self):
        t0 = time.time()
        c = cs.create(cs.starter("triangle", name=unique("Old")))
        young = cs.create(cs.starter("triangle", name=unique("Young")))
        trash.delete("character", c["id"], "david", "desktop", now=t0)
        trash.delete("character", young["id"], "david", "desktop", now=t0 + 5 * DAY)
        self.assertEqual(next(i for i in trash.list_trash(now=t0 + 10 * DAY) if i["id"] == c["id"])["days_left"], 20)
        self.assertEqual(trash.purge_expired(now=t0 + 30 * DAY - 1), [])
        self.assertTrue((trash.trash_root("character") / c["id"]).is_dir())
        gone = trash.purge_expired(now=t0 + 30 * DAY)
        self.assertEqual([g["id"] for g in gone], [c["id"]])
        self.assertFalse((trash.trash_root("character") / c["id"]).exists())
        self.assertTrue((trash.trash_root("character") / young["id"]).is_dir(), "deleted 25 days before: kept")
        # A future time on a record (a clock that moved back) is never old enough.
        self.assertEqual(trash.purge_expired(now=t0), [])
        # A trashed folder whose record is missing starts its 30 days now.
        (trash.trash_root("character") / young["id"] / trash.RECORD).unlink()
        later = t0 + 400 * DAY
        self.assertEqual(trash.purge_expired(now=later), [], "not purged on a missing record")
        self.assertTrue((trash.trash_root("character") / young["id"]).is_dir())
        self.assertEqual(trash.purge_expired(now=later + 30 * DAY - 1), [])
        self.assertEqual([g["id"] for g in trash.purge_expired(now=later + 30 * DAY)], [young["id"]])

    def test_the_sweep_runs_for_every_account_in_its_own_account(self):
        t0 = time.time() - 31 * DAY
        mine = cs.create(cs.starter("round", name=unique("Sweep")))
        trash.delete("character", mine["id"], "david", "desktop", now=t0)
        with accounts.as_account(self.bea):
            hers = cs.create(cs.starter("round", name=unique("Sweep bea")))
            trash.delete("character", hers["id"], "bea", "desktop", now=t0)
            keep = cs.create(cs.starter("round", name=unique("Keep bea")))
            trash.delete("character", keep["id"], "bea", "desktop")
        self.assertGreaterEqual(trash.sweep_all_accounts(), 2)
        self.assertFalse((trash.trash_root("character") / mine["id"]).exists())
        with accounts.as_account(self.bea):
            self.assertFalse((trash.trash_root("character") / hers["id"]).exists())
            self.assertTrue((trash.trash_root("character") / keep["id"]).is_dir())

    def test_purge_now_is_the_persons_and_keeps_the_30_days(self):
        c = cs.create(cs.starter("round", name=unique("Now")))
        trash.delete("character", c["id"], "david", "desktop")
        r = self.desktop("purge")
        self.assertEqual(r.status_code, 200, r.text)
        self.assertNotIn(c["id"], [g["id"] for g in r.json()["removed"]])
        self.assertTrue((trash.trash_root("character") / c["id"]).is_dir())

    def test_the_startup_and_daily_sweeps_are_wired(self):
        source = (ROOT / "app.py").read_text(encoding="utf-8")
        self.assertIn("content_trash.purge_expired()", source)
        self.assertIn("_content_trash.start()", source)
        self.assertIn("await _content_trash.stop()", source)
        self.assertEqual(trash.SWEEP_SECONDS, DAY)


class DeleteForever(Accounts):
    """Delete forever for one character or style (host feature studio_delete_forever)."""

    def on(self, value=True):
        settings.update_settings(host_features={"studio_delete_forever": value})
        self.addCleanup(settings.update_settings, host_features={})

    def test_off_it_is_refused_and_nothing_is_offered(self):
        self.on(False)
        c = cs.create(cs.starter("round", name=unique("Stays")))
        trash.delete("character", c["id"], "david", "desktop")
        with self.assertRaises(ValueError):
            trash.purge_item("character", c["id"], "david", "desktop")
        r = self.clients["david"].post("/api/content-trash/forever/ask", json={"kind": "character", "id": c["id"]})
        self.assertEqual(r.status_code, 422)
        self.assertTrue((trash.trash_root("character") / c["id"]).is_dir())

    def test_on_the_desktop_removes_it_after_asking_and_only_from_the_trash(self):
        self.on()
        c = cs.create(cs.starter("round", name=unique("Gone")))
        client = self.clients["david"]
        self.assertEqual(client.post("/api/content-trash/forever/ask", json={"kind": "character", "id": c["id"]}).status_code, 404, "live")
        trash.delete("character", c["id"], "david", "desktop")
        with accounts.as_account(self.bea):
            self.assertRaises(LookupError, trash.purge_item, "character", c["id"], "bea", "desktop")
        asked = client.post("/api/content-trash/forever/ask", json={"kind": "character", "id": c["id"]})
        self.assertEqual(asked.json()["name"], c["name"])
        self.assertEqual(self.shell("describe", asked.json()["nonce"]).json()["action"], "forever")
        done = self.shell("act", asked.json()["nonce"])
        self.assertEqual(done.status_code, 200, done.text)
        self.assertIn(f"Deleted the character {c['name']} forever.", done.json()["message"])
        self.assertFalse((trash.trash_root("character") / c["id"]).exists())
        self.assertRaises(PermissionError, trash.purge_item, "character", c["id"], "david", "terminal")

    def test_something_that_still_uses_it_refuses_it(self):
        self.on()
        c = approved_character(unique("Cast"))
        p = pack(unique("Casting"), cast=[c["id"]])
        trash.delete("style_pack", p["id"], "david", "desktop")
        trash.delete("character", c["id"], "david", "desktop")
        with self.assertRaises(trash.InUse) as caught:          # restoring the trashed style would need the character
            trash.purge_item("character", c["id"], "david", "desktop")
        self.assertIn("Recently deleted", str(caught.exception))
        self.assertTrue((trash.trash_root("character") / c["id"]).is_dir())
        kept = pack(unique("Kept by a video"))          # a use that got past the delete is still found at Delete forever
        video(unique("Still needs it"), style=kept["id"])
        with patch.object(trash, "style_pack_uses", return_value=[]):
            trash.delete("style_pack", kept["id"], "david", "desktop")
        p = kept
        with self.assertRaises(trash.InUse) as caught:
            trash.purge_item("style_pack", p["id"], "david", "desktop")
        self.assertIn("video project", str(caught.exception))
        self.assertTrue((trash.trash_root("style_pack") / p["id"]).is_dir())


class InUse(Accounts):
    def test_a_style_in_use_is_refused_with_every_use_listed(self):
        p = pack(unique("Busy style"), approve=True)
        ch = channel()
        studio.edit_channel(ch["id"], style_pack=p["id"])
        post = studio.create_post(ch["id"], "Unposted one")
        done = studio.create_post(ch["id"], "Posted one", style_pack=p["id"])
        studio._update("posts", done["id"], state="posted")
        project = video(unique("Busy video"), style=p["id"])
        video(unique("Finished video"), style=p["id"], rendered=True)
        with self.assertRaises(trash.InUse) as caught:
            trash.delete("style_pack", p["id"], "david", "desktop")
        labels = [u["label"] for u in caught.exception.uses]
        self.assertEqual(sorted(u["kind"] for u in caught.exception.uses), ["channel", "post", "video"])
        self.assertTrue(caught.exception.switchable)
        self.assertIn(f"the default style of {ch['handle']} on Youtube", labels)
        self.assertIn(f"the post \"Unposted one\" for {ch['handle']} (drafted)", labels)
        self.assertIn(f"the video project \"{project['title']}\" (not rendered yet)", labels)
        self.assertIn("Switch those to another style", str(caught.exception))
        self.assertNotIn("Posted one", str(caught.exception))
        # The route answers with the uses and no code.
        r = self.ask("delete", "style_pack", p["id"])
        self.assertEqual(r.status_code, 200, r.text)
        self.assertNotIn("nonce", r.json())
        self.assertEqual(len(r.json()["uses"]), 3)
        self.assertTrue(r.json()["switchable"])
        store.get(p["id"])
        self.assertEqual(post["style_pack"], p["id"])

    def test_a_character_in_any_style_version_or_unrendered_video_is_refused(self):
        c = approved_character(unique("Busy"))
        p = pack(unique("Casting"), [c["id"]])
        other = cs.create(cs.starter("square", name=unique("Other")))
        store.new_version(p["id"], {"characters": [{"character": other["id"], "version": 1}]})   # version 2 drops it
        with self.assertRaises(trash.InUse) as caught:
            trash.delete("character", c["id"], "david", "desktop")
        self.assertEqual(caught.exception.uses[0]["label"], f"the style \"{store.get(p['id'])['name']}\" (version 1)")
        self.assertFalse(caught.exception.switchable)
        self.assertIn("Take it out of those first", str(caught.exception))
        lone = approved_character(unique("Lone"))
        v = video(unique("Lone video"), cast=[lone["id"]])
        with self.assertRaises(trash.InUse) as caught:
            trash.delete("character", lone["id"], "david", "desktop")
        self.assertEqual([u["id"] for u in caught.exception.uses], [v["id"]])
        (video_store._folder(v["id"]) / "renders" / "16-9-v1.partial.mp4").write_bytes(b"x")
        with self.assertRaises(trash.InUse):
            trash.delete("character", lone["id"], "david", "desktop")
        (video_store._folder(v["id"]) / "renders" / "16-9-v1.mp4").write_bytes(b"x")
        with self.assertRaises(trash.InUse):
            trash.delete("character", lone["id"], "david", "desktop")   # a file without its recorded revision does not count
        video_store.mark_rendered(v["id"], v["version"], "16-9-v1.mp4")
        trash.delete("character", lone["id"], "david", "desktop")    # a rendered video keeps its files and does not hold it
        self.assertTrue((video_store._folder(v["id"]) / "renders" / "16-9-v1.mp4").is_file())

    def test_switch_and_delete_moves_every_use_then_deletes(self):
        old = pack(unique("Old style"), approve=True)
        new = pack(unique("New style"), approve=True)
        ch = channel()
        studio.edit_channel(ch["id"], style_pack=old["id"])
        post = studio.create_post(ch["id"], "Moves")
        posted = studio.create_post(ch["id"], "Stays", style_pack=old["id"])
        studio._update("posts", posted["id"], state="posted")
        project = video(unique("Switching video"), style=old["id"])
        r = self.ask("switch", "style_pack", old["id"], to=new["id"])
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["to_name"], new["name"])
        described = self.shell("describe", r.json()["nonce"]).json()
        self.assertEqual((described["action"], described["name"], described["to_name"]), ("switch", old["name"], new["name"]))
        done = self.shell("act", r.json()["nonce"])
        self.assertEqual(done.status_code, 200, done.text)
        self.assertEqual(done.json()["switched"], {"channels": 1, "posts": 1, "ports": 0, "videos": 1})
        self.assertEqual(studio.get_channel(ch["id"])["style_pack"], new["id"])
        self.assertEqual(studio.get_post(post["id"])["style_pack"], new["id"])
        self.assertEqual(studio.get_post(posted["id"])["style_pack"], old["id"], "a posted post keeps its own")
        self.assertEqual(video_store.get(project["id"])["style_pack"], {"id": new["id"], "version": 1})
        with self.assertRaises(LookupError):
            store.get(old["id"])
        # Switching to a built-in drops a video's pin; to itself, to a draft or to nothing is refused.
        third = pack(unique("Third style"), approve=True)
        studio.edit_channel(ch["id"], style_pack=third["id"])
        v2 = video(unique("Pinned"), style=third["id"])
        draft = pack(unique("Draft style"))
        self.assertEqual(self.ask("switch", "style_pack", third["id"], to=third["id"]).status_code, 422)
        self.assertEqual(self.ask("switch", "style_pack", third["id"], to=draft["id"]).status_code, 422)
        self.assertEqual(self.ask("switch", "style_pack", third["id"], to="ffffffffffff").status_code, 404)
        self.assertEqual(self.desktop("switch", "style_pack", third["id"], to="motion-type").status_code, 200)
        self.assertNotIn("style_pack", video_store.get(v2["id"]))
        self.assertEqual(studio.get_channel(ch["id"])["style_pack"], "motion-type")

    def test_a_style_rendering_its_sample_is_refused(self):
        from core import style_pack_sample

        class Live:
            def done(self):
                return False
        p = pack(unique("Sampling"))
        store.set_sample_status(p["id"], 1, "rendering")
        with patch.dict(style_pack_sample._running, {(p["id"], 1): Live()}):
            with self.assertRaises(trash.InUse) as caught:
                trash.delete("style_pack", p["id"], "david", "desktop")
        self.assertEqual(caught.exception.uses[0]["kind"], "sample")
        self.assertFalse(caught.exception.switchable)
        # Final review, 2026-11-16: a status left at "rendering" with no sample running (a restart, a failed start)
        # no longer blocks the delete for good.
        trash.delete("style_pack", p["id"], "david", "desktop")

    def test_switching_to_a_scene_preset_gives_the_video_that_preset(self):
        from core import style_packs
        old = pack(unique("To preset"), approve=True)
        project = video(unique("Preset video"), style=old["id"])
        trash.switch_and_delete(old["id"], style_packs.ILLUSTRATED, "david", "desktop")
        saved = video_store.get(project["id"])
        self.assertEqual(saved.get("style_preset"), style_packs.ILLUSTRATED)
        self.assertNotIn("style_pack", saved)

    def test_a_failed_switch_puts_every_video_back_and_keeps_the_style(self):
        # Final review, 2026-11-16: the Studio rows were committed before the videos, so a failure left it half done.
        old = pack(unique("Half switch"), approve=True)
        new = pack(unique("Half target"), approve=True)
        ch = channel()
        studio.edit_channel(ch["id"], style_pack=old["id"])
        first = video(unique("First"), style=old["id"])
        second = video(unique("Second"), style=old["id"])
        with patch.object(studio, "switch_style_pack", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                trash.switch_and_delete(old["id"], new["id"], "david", "desktop")
        for v in (first, second):
            self.assertEqual(video_store.get(v["id"])["style_pack"]["id"], old["id"])
        self.assertEqual(studio.get_channel(ch["id"])["style_pack"], old["id"])
        self.assertEqual(store.get(old["id"])["id"], old["id"])


class PersonOnly(Accounts):
    def test_a_code_alone_or_a_plain_session_deletes_nothing(self):
        c = cs.create(cs.starter("round", name=unique("Guarded")))
        r = self.ask("delete", "character", c["id"])
        nonce = r.json()["nonce"]
        client = self.clients["david"]
        # A session (the app's page, the accounts-on terminal, anything with the cookie) cannot act over HTTP.
        self.assertEqual(client.post("/api/content-trash/act", json={"nonce": nonce}).status_code, 403)
        self.assertIn(client.post("/api/content-trash/internal/act", json={"nonce": nonce}).status_code, (403, 404))
        # The shell's secret is the desktop's way in: without it, a wrong one, with a tool token, or from another computer, no.
        self.assertEqual(self.shell("act", nonce, headers={}).status_code, 404)
        self.assertEqual(self.shell("act", nonce, headers={"X-Kairos-Desktop": "wrong"}).status_code, 404)
        self.assertEqual(self.shell("act", nonce, headers={"X-Kairos-Desktop": SECRET, "X-JARVIS-Tool-Token": "t"}).status_code, 403)
        self.assertEqual(self.shell("act", nonce, host="10.1.1.1").status_code, 403)
        cs.get(c["id"])
        # Asking: JSON from this site only, never a model's tool token, never nobody.
        self.assertEqual(TestClient(kairos.app).post("/api/content-trash/ask", json={"action": "purge"}).status_code, 401)
        self.assertEqual(self.ask("delete", "character", c["id"], headers={"Origin": "http://evil.example"}).status_code, 403)
        self.assertEqual(self.ask("delete", "character", c["id"], headers={"Sec-Fetch-Site": "cross-site"}).status_code, 403)
        self.assertEqual(self.ask("delete", "character", c["id"], headers={"X-JARVIS-Tool-Token": "t"}).status_code, 403)
        self.assertEqual(client.post("/api/content-trash/ask", content=b"action=purge",
                                     headers={"Content-Type": "application/x-www-form-urlencoded"}).status_code, 403)
        # A code is used once and expires.
        self.assertEqual(self.shell("act", nonce).status_code, 200)
        self.assertEqual(self.shell("act", nonce).status_code, 409, "used once")
        c2 = cs.create(cs.starter("round", name=unique("Expiring")))
        old = self.ask("delete", "character", c2["id"]).json()["nonce"]
        later = time.time() + content_trash_routes.NONCE_SECONDS + 5
        with patch.object(content_trash_routes.time, "time", return_value=later):
            self.assertEqual(self.shell("act", old).status_code, 409, "expired")
        cs.get(c2["id"])

    def test_a_terminal_token_never_reaches_these_routes(self):
        for path in ("/api/content-trash/ask", "/api/content-trash/act", "/api/content-trash/forever/ask", "/api/content-trash/internal/act",
                     "/api/content-trash/internal/describe"):
            self.assertFalse(cli_access.token_route_allowed(path), path)
        self.assertTrue(cli_access.token_route_allowed("/api/content-trash"), "reading the list is fine")
        # With accounts off and the app locked to its window, a paired terminal's token is what a CLI holds.
        record = type("T", (), {"id": "t1"})()
        request = type("R", (), {})()
        request.headers = {cli_access.HEADER: "token"}
        request.client = type("C", (), {"host": "127.0.0.1"})()
        request.url = type("U", (), {"path": "/api/content-trash/ask"})()
        with patch.object(cli_access, "pairing_needed", return_value=True), patch.object(cli_access, "validate", return_value=record):
            self.assertFalse(cli_access.request_allowed(request))
            request.url.path = "/api/content-trash"
            self.assertTrue(cli_access.request_allowed(request))

    def test_the_paired_phone_acts_with_its_own_token(self):
        c = cs.create(cs.starter("round", name=unique("Phone")))
        nonce = self.ask("delete", "character", c["id"]).json()["nonce"]
        client = self.clients["david"]
        with patch.object(content_trash_routes, "phone_device", return_value={"id": "phone-1"}):
            self.assertIn(client.post("/api/content-trash/act", content=b'{"nonce": "%s"}' % nonce.encode(),
                                      headers={"Content-Type": "text/plain"}).status_code, (403,), "JSON only")
            cs.get(c["id"])
            r = client.post("/api/content-trash/act", json={"nonce": nonce})
            self.assertEqual(r.status_code, 200, r.text)
            self.assertEqual(client.post("/api/content-trash/act", json={"nonce": nonce}).status_code, 409, "used once")
        record = (trash.trash_root("character") / c["id"] / trash.RECORD).read_text(encoding="utf-8")
        self.assertIn('"surface": "phone"', record)

    def test_no_model_tool_deletes_restores_or_purges(self):
        for name, tool in tool_registry._REGISTRY.items():
            source = Path(inspect.getsourcefile(tool.handler)).read_text(encoding="utf-8")
            self.assertNotIn("content_trash", source, f"{name} reaches the trash")
        for word in ("trash", "purge", "restore_character", "delete_character", "character_delete", "style_delete", "delete_style"):
            self.assertFalse([n for n in tool_registry._REGISTRY if word in n], word)
        # Bot permission levels grant by tool name; no name a bot policy lists is one of these, and a delete-shaped
        # name is never read as a harmless read.
        lists = [v for k, v in vars(bot_policy).items() if k.endswith("_TOOLS") and isinstance(v, frozenset)]
        for listed in lists:
            self.assertFalse([n for n in listed if "trash" in n or "purge" in n or n.startswith("character_delete")], listed)
        for name in ("character_delete", "style_pack_delete", "trash_purge"):
            self.assertIn(bot_policy.classify(name).kind, (bot_policy.DESTRUCTIVE, bot_policy.OPAQUE), name)
        # No grant reaches the store: it refuses every surface but the app's own.
        with self.assertRaises(PermissionError):
            trash.restore("character", "aaaaaaaaaaaa", "a bot", "full")


class Review(Accounts):
    """The security review of 2026-11-16: purge judges each item again under its lock, a video counts as rendered only for
    its latest revision, references made during a delete are seen or refused, switch-and-delete never overwrites a
    concurrent edit, and two restores never take the same name."""

    def in_thread(self, fn):
        out = {}

        def body():
            with accounts.as_account(self.david):
                try:
                    out["value"] = fn()
                except Exception as error:      # noqa: BLE001 - the test reads it
                    out["error"] = error
        thread = threading.Thread(target=body, daemon=True)
        thread.start()
        return thread, out

    def test_purge_rereads_the_record_under_the_lock_and_keeps_an_item_deleted_again(self):
        t0 = time.time()
        c = cs.create(cs.starter("round", name=unique("Again")))
        trash.delete("character", c["id"], "david", "desktop", now=t0)
        stale = [i for i in trash.list_trash(now=t0 + 31 * DAY) if i["id"] == c["id"]]     # the sweep's list: expired
        self.assertEqual(stale[0]["days_left"], 0)
        trash.restore("character", c["id"], "david", "desktop")
        trash.delete("character", c["id"], "david", "desktop", now=t0 + 31 * DAY)   # deleted again: a fresh 30 days
        with patch.object(trash, "list_trash", return_value=stale):
            self.assertEqual(trash.purge_expired(now=t0 + 31 * DAY), [])
        self.assertTrue((trash.trash_root("character") / c["id"] / "meta.json").is_file(), "the fresh trash folder is kept")
        # Restored meanwhile: nothing to remove; and a damaged record is never read as old.
        other = cs.create(cs.starter("round", name=unique("Back")))
        trash.delete("character", other["id"], "david", "desktop", now=t0)
        stale = [i for i in trash.list_trash(now=t0 + 31 * DAY) if i["id"] == other["id"]]
        trash.restore("character", other["id"], "david", "desktop")
        with patch.object(trash, "list_trash", return_value=stale):
            self.assertEqual(trash.purge_expired(now=t0 + 31 * DAY), [])
        cs.get(other["id"])
        self.assertFalse((cs._folder(other["id"]) / trash.RECORD).exists())

    def test_only_a_render_of_the_latest_revision_counts(self):
        c = approved_character(unique("Revised"))
        v = video(unique("Revised video"), cast=[c["id"]], rendered=True)
        video_store.mark_rendered(v["id"], 1, "16-9-v1.mp4")
        self.assertEqual(trash.character_uses(c["id"]), [], "revision 1 is rendered")
        edited = video_store.save(v["id"], {**{k: x for k, x in video_store.get(v["id"]).items() if k not in video_store.META},
                                            "title": "Edited after the render"})
        self.assertEqual(edited["version"], 2)
        self.assertEqual([u["id"] for u in trash.character_uses(c["id"])], [v["id"]], "an edit since the render holds it again")
        (video_store._folder(v["id"]) / "renders" / "16-9-v2.mp4").write_bytes(b"x")
        self.assertEqual(len(trash.character_uses(c["id"])), 1, "a file alone, without the record, does not count")
        video_store.mark_rendered(v["id"], 2, "16-9-v2.mp4")
        self.assertEqual(trash.character_uses(c["id"]), [])
        # Without a recorded revision the latest one is unrendered, however new the file (second review, 2026-11-16: a
        # render of revision 1 finishing after revision 2 was saved is newer than it, and shows revision 1).
        legacy = video(unique("Legacy video"), cast=[c["id"]], rendered=True, recorded=False)
        mp4 = video_store._folder(legacy["id"]) / "renders" / "16-9-v1.mp4"
        os.utime(mp4, (legacy["updated"] + 600, legacy["updated"] + 600))
        self.assertIn(legacy["id"], [u["id"] for u in trash.character_uses(c["id"])])
        # The renderer records what it rendered (both finishing paths).
        for name in ("video_render.py", "video_longform.py"):
            self.assertIn("video_store.mark_rendered(", (ROOT / "core" / name).read_text(encoding="utf-8"), name)

    def hold_the_delete(self, kind, item_id, make_reference):
        """Start a delete that holds its locks at the move, try to add a reference meanwhile, then let it finish. The
        reference waits for the delete and is then refused; the item is in the trash."""
        entered, go = threading.Event(), threading.Event()
        original = trash._move_to_trash

        def slow(*args, **kwargs):
            entered.set()
            go.wait(10)
            return original(*args, **kwargs)
        with patch.object(trash, "_move_to_trash", slow):
            deleting, deleted = self.in_thread(lambda: trash.delete(kind, item_id, "david", "desktop"))
            self.assertTrue(entered.wait(10))
            adding, added = self.in_thread(make_reference)
            adding.join(0.4)
            self.assertTrue(adding.is_alive(), "the new reference waits for the delete")
            go.set()
            deleting.join(10)
            adding.join(10)
        self.assertNotIn("error", deleted, deleted)
        self.assertIn("error", added, f"a reference made during the delete was kept: {added}")
        return added["error"]

    def test_a_reference_added_during_a_delete_is_refused(self):
        from services.content_studio import StudioError
        ch = channel()
        p = pack(unique("Racing style"), approve=True)
        self.assertIsInstance(self.hold_the_delete("style_pack", p["id"], lambda: studio.edit_channel(ch["id"], style_pack=p["id"])), StudioError)
        p = pack(unique("Racing post"), approve=True)
        self.hold_the_delete("style_pack", p["id"], lambda: studio.create_post(ch["id"], "Racing", style_pack=p["id"]))
        p = pack(unique("Racing video"), approve=True)
        v = video(unique("Racing video"))
        base = {k: x for k, x in video_store.get(v["id"]).items() if k not in video_store.META}
        self.hold_the_delete("style_pack", p["id"], lambda: video_store.save(v["id"], {**base, "style_pack": {"id": p["id"], "version": 1}}))
        self.assertNotIn("style_pack", video_store.get(v["id"]))
        c = cs.create(cs.starter("round", name=unique("Racing cast")))
        self.hold_the_delete("character", c["id"], lambda: pack(unique("Casting race"), [c["id"]]))
        c = cs.create(cs.starter("round", name=unique("Racing video cast")))
        self.hold_the_delete("character", c["id"], lambda: video(unique("Cast race"), cast=[c["id"]]))
        for path in ("services/content_studio/store.py", "core/video_store.py", "core/style_pack_store.py", "core/character_store.py"):
            self.assertIn("content_lock.held()", (ROOT / path).read_text(encoding="utf-8"), path)

    def test_switch_and_delete_never_overwrites_a_concurrent_edit(self):
        old, new = pack(unique("Switch from"), approve=True), pack(unique("Switch to"), approve=True)
        v = video(unique("Switch video"), style=old["id"])
        base = {k: x for k, x in video_store.get(v["id"]).items() if k not in video_store.META}
        with self.assertRaisesRegex(ValueError, "changed since it was read"):
            video_store.save(v["id"], {**base, "title": "Stale"}, expected_version=v["version"] + 1)
        # An edit that arrives while the switch holds the video waits; it is then refused (its style is gone), never lost
        # under the switch's write, and the switch's own write is made from the video as it was under its lock.
        entered, go = threading.Event(), threading.Event()
        original = studio.switch_style_pack

        def slow(*args):
            entered.set()
            go.wait(10)
            return original(*args)
        with patch.object(studio, "switch_style_pack", slow):
            switching, switched = self.in_thread(lambda: trash.switch_and_delete(old["id"], new["id"], "david", "desktop"))
            self.assertTrue(entered.wait(10))
            editing, edited = self.in_thread(lambda: video_store.save(v["id"], {**base, "title": "Edited meanwhile"}))
            editing.join(0.4)
            self.assertTrue(editing.is_alive(), "the edit waits for the video's lock")
            go.set()
            switching.join(10)
            editing.join(10)
        self.assertNotIn("error", switched, switched)
        self.assertIn("error", edited)
        now = video_store.get(v["id"])
        self.assertEqual((now["style_pack"], now["title"]), ({"id": new["id"], "version": 1}, v["title"]))
        # An edit saved before the switch locks the video is kept.
        a, b = pack(unique("Keep from"), approve=True), pack(unique("Keep to"), approve=True)
        w = video(unique("Kept edit"), style=a["id"])
        video_store.save(w["id"], {**{k: x for k, x in video_store.get(w["id"]).items() if k not in video_store.META}, "title": "Kept title"})
        trash.switch_and_delete(a["id"], b["id"], "david", "desktop")
        self.assertEqual(video_store.get(w["id"])["title"], "Kept title")

    def test_concurrent_restores_never_take_the_same_name(self):
        name = unique("Twin")
        first = cs.create(cs.starter("round", name=name))
        trash.delete("character", first["id"], "david", "desktop")
        second = cs.create(cs.starter("round", name=name))
        trash.delete("character", second["id"], "david", "desktop")
        original = trash._free_character_name

        def slow(value):
            chosen = original(value)
            time.sleep(0.3)                             # wide open, were the choice not under the lock
            return chosen
        with patch.object(trash, "_free_character_name", slow):
            runs = [self.in_thread(lambda i=i: trash.restore("character", i, "david", "desktop")) for i in (first["id"], second["id"])]
            making, made = self.in_thread(lambda: cs.create(cs.starter("round", name=name)))
            for thread, _ in runs:
                thread.join(10)
            making.join(10)
        names = [cs.get(first["id"])["name"].lower(), cs.get(second["id"])["name"].lower()]
        self.assertEqual(len(set(names)), 2, names)
        everyone = [m["name"].lower() for m in cs.list_all()]
        self.assertEqual(len(everyone), len(set(everyone)), "no two characters share a name")
        self.assertTrue("value" in made or "already has a character" in str(made.get("error")), made)


    def test_a_channels_illustrated_mascot_holds_its_character(self):
        mascot = approved_character(unique("Mascot"))
        ch = channel()
        studio.edit_channel(ch["id"], illustrated_mascot=f"{mascot['id']}:1")
        with self.assertRaises(trash.InUse) as caught:
            trash.delete("character", mascot["id"], "david", "desktop")
        self.assertEqual(caught.exception.uses[0]["label"], f"the Illustrated Stories mascot of {ch['handle']} on Youtube")
        studio.edit_channel(ch["id"], illustrated_mascot="")
        trash.delete("character", mascot["id"], "david", "desktop")
        # Picked during the delete: it waits, then is refused.
        other = approved_character(unique("Mascot race"))
        from services.content_studio import StudioError
        self.assertIsInstance(self.hold_the_delete("character", other["id"],
                                                     lambda: studio.edit_channel(ch["id"], illustrated_mascot=f"{other['id']}:1")), StudioError)

    def test_listing_never_writes_and_leaves_no_ghost_after_a_restore(self):
        # Second review (2026-11-16): listing raced a restore and recreated the moved folder with a new record.
        c = cs.create(cs.starter("round", name=unique("Ghost")))
        trash.delete("character", c["id"], "david", "desktop")
        held = trash.trash_root("character") / c["id"]
        (held / trash.RECORD).unlink()
        original = trash._folder_name

        def restored_meanwhile(folder, kind):
            name = original(folder, kind)
            os.rename(held, cs._folder(c["id"]))         # the restore's rename lands between the listing's looks
            return name
        with patch.object(trash, "_folder_name", restored_meanwhile):
            trash.list_trash()
        self.assertFalse(held.exists(), "no ghost folder in the trash")
        cs.get(c["id"])
        trash.delete("character", c["id"], "david", "desktop")       # a later delete is not blocked
        self.assertIsNone(trash._read_record(trash.trash_root("character") / "bbbbbbbbbbbb", "character", time.time()))
        self.assertFalse((trash.trash_root("character") / "bbbbbbbbbbbb").exists())
        # A missing record is not written by a listing; the sweep stamps it under the item's lock.
        (held / trash.RECORD).unlink()
        listed = next(i for i in trash.list_trash() if i["id"] == c["id"])
        self.assertTrue(listed["unstamped"])
        self.assertFalse((held / trash.RECORD).exists(), "listing wrote nothing")
        self.assertNotIn(c["id"], [g["id"] for g in trash.purge_expired(now=time.time() + 400 * DAY)])
        self.assertTrue((held / trash.RECORD).is_file())

    def test_a_render_registers_before_the_guard_or_is_refused_after(self):
        # Second review (2026-11-16): a render checked its cast, paused, then registered after the delete had moved it.
        from core import video_render
        c = approved_character(unique("Rendering"))
        v = video(unique("Rendering video"), cast=[c["id"]], rendered=True)
        self.assertEqual(trash.character_uses(c["id"]), [])
        error = self.hold_the_delete("character", c["id"], lambda: video_render.start(v["id"], "16:9"))
        self.assertIn("cast:", str(error))
        self.assertEqual([j for j in video_render.jobs_for(v["id"])], [], "no job registered after the move")
        # A job registered first (queued or running) holds the character, even over a recorded finished render.
        d = approved_character(unique("Queued"))
        w = video(unique("Queued video"), cast=[d["id"]], rendered=True)
        video_render._owners["test-job"], video_render._jobs["test-job"] = accounts.effective_account(), {
            "id": "test-job", "video_id": w["id"], "aspect": "16:9", "version": w["version"], "status": "queued"}
        try:
            self.assertEqual([u["id"] for u in trash.character_uses(d["id"])], [w["id"], "test-job"])
        finally:
            video_render._jobs.pop("test-job", None)
            video_render._owners.pop("test-job", None)
        self.assertIn("content_lock.held()", (ROOT / "core" / "video_render.py").read_text(encoding="utf-8"))

    def queued(self, project, version=None):
        """A render job registered for a revision, as video_render.start leaves it (queued, then running)."""
        from core import video_render
        job_id = "job" + project["id"]
        video_render._owners[job_id] = accounts.effective_account()
        video_render._jobs[job_id] = {"id": job_id, "video_id": project["id"], "aspect": "16:9", "status": "rendering 3/90",
                                      "version": version or project["version"], "uses": video_render.dependencies(project)}
        self.addCleanup(video_render._jobs.pop, job_id, None)
        self.addCleanup(video_render._owners.pop, job_id, None)
        return job_id

    def test_switch_and_delete_refuses_while_a_queued_render_needs_the_style(self):
        # Third review (2026-11-16): the switch saved the replacement and trashed the style under a running render.
        from core import video_render
        old, new = pack(unique("Rendering from"), approve=True), pack(unique("Rendering to"), approve=True)
        v = video(unique("Render pinned"), style=old["id"], rendered=True)
        job = self.queued(v)
        with self.assertRaises(trash.InUse) as caught:
            trash.switch_and_delete(old["id"], new["id"], "david", "desktop")
        self.assertEqual([u["kind"] for u in caught.exception.uses], ["render"])
        self.assertIn(f"a render of the video project \"{v['title']}\" (revision 1, rendering now)", str(caught.exception))
        self.assertIn("Wait for its renders to finish", str(caught.exception))
        self.assertFalse(caught.exception.switchable)
        store.get(old["id"])
        self.assertEqual(video_store.get(v["id"])["style_pack"], {"id": old["id"], "version": 1}, "nothing switched")
        r = self.ask("delete", "style_pack", old["id"])
        self.assertEqual((r.json()["switchable"], "nonce" in r.json()), (False, False))
        video_render._jobs[job]["status"] = "ready"           # finished: the switch goes ahead
        self.assertEqual(trash.switch_and_delete(old["id"], new["id"], "david", "desktop")["switched"]["videos"], 0)

    def test_editing_it_out_does_not_free_it_while_an_older_revision_renders(self):
        from core import video_render
        c = approved_character(unique("Edited out"))
        v = video(unique("Edited out video"), cast=[c["id"]])
        job = self.queued(v)
        base = {k: x for k, x in video_store.get(v["id"]).items() if k not in video_store.META}
        base.pop("cast", None)
        self.assertEqual(video_store.save(v["id"], base)["version"], 2)          # revision 2 no longer casts it
        with self.assertRaises(trash.InUse) as caught:
            trash.delete("character", c["id"], "david", "desktop")
        self.assertEqual([(u["kind"], u["id"]) for u in caught.exception.uses], [("render", job)])
        p = pack(unique("Edited out style"), approve=True)
        w = video(unique("Edited out style video"), style=p["id"])
        self.queued(w)
        plain = {k: x for k, x in video_store.get(w["id"]).items() if k not in video_store.META}
        plain["style_pack"] = None
        video_store.save(w["id"], plain)
        with self.assertRaises(trash.InUse) as caught:
            trash.delete("style_pack", p["id"], "david", "desktop")
        self.assertEqual([u["kind"] for u in caught.exception.uses], ["render"])
        video_render._jobs[job]["status"] = "failed: cancelled"
        trash.delete("character", c["id"], "david", "desktop")

    def test_a_render_holds_what_it_recorded_even_after_its_revision_leaves_history(self):
        # Fourth review (2026-11-16): the guard read the job's revision from history, which keeps 30 saves; with it pruned
        # it fell back to the latest revision and let the delete through. The job's own recorded needs decide now.
        from core import video_render
        c = approved_character(unique("Long held"))
        p = pack(unique("Long held style"), approve=True)
        v = video(unique("Long held video"), cast=[c["id"]], style=p["id"])
        job = self.queued(v)
        video_render._jobs[job]["uses"] = video_render.dependencies(video_store.get(v["id"]))
        self.assertEqual(video_render._jobs[job]["uses"], {"style_packs": [{"id": p["id"], "version": 1}],
                                                           "cast": [{"character": c["id"], "version": 1}]})
        base = {k: x for k, x in video_store.get(v["id"]).items() if k not in video_store.META}
        base.pop("cast", None)
        base["style_pack"] = None
        for n in range(31):
            video_store.save(v["id"], {**base, "title": f"Revision {n + 2}"})
        self.assertEqual(video_store.get(v["id"])["version"], 32)
        self.assertTrue((video_store._folder(v["id"]) / "history" / "1.json").is_file(), "the revision a render plays is kept")
        self.assertFalse((video_store._folder(v["id"]) / "history" / "2.json").exists(), "others are still pruned")
        for kind, item in (("character", c["id"]), ("style_pack", p["id"])):
            with self.assertRaises(trash.InUse) as caught:
                trash.delete(kind, item, "david", "desktop")
            self.assertEqual([u["id"] for u in caught.exception.uses], [job])
        # A job with no recorded needs fails closed: it holds everything while it runs.
        other = approved_character(unique("Unrecorded"))
        video_render._jobs[job].pop("uses")
        with self.assertRaises(trash.InUse) as caught:
            trash.delete("character", other["id"], "david", "desktop")
        self.assertIn("whose needs were not recorded", str(caught.exception))
        video_render._jobs[job]["status"] = "ready"
        trash.delete("character", c["id"], "david", "desktop")
        # Both registration paths record the needs, under the content lock.
        source = (ROOT / "core" / "video_render.py").read_text(encoding="utf-8")
        self.assertIn('"uses": dependencies(project)', source)
        self.assertIn('_jobs[job["id"]]["uses"] = dependencies(project)', source)

    def test_a_revision_a_job_adopts_while_running_joins_its_needs(self):
        # Fifth review (2026-11-16): the narration pass hands the render the latest revision; a style added after the
        # render registered was not in its needs, so it could be deleted mid-render.
        from core import video_render
        p = pack(unique("Added mid render"), approve=True)
        v = video(unique("Narrated later"))
        job = self.queued(v)
        state = video_render._jobs[job]
        self.assertEqual(state["uses"], {"style_packs": [], "cast": []})
        base = {k: x for k, x in video_store.get(v["id"]).items() if k not in video_store.META}
        latest = video_store.save(v["id"], {**base, "style_pack": {"id": p["id"], "version": 1}})   # the person adds it
        video_render.adopt(state, latest)                   # what the narration pass and a long render do
        self.assertEqual((state["version"], state["uses"]["style_packs"]), (2, [{"id": p["id"], "version": 1}]))
        video_store.save(v["id"], {**base, "style_pack": None, "title": "Taken out again"})
        with self.assertRaises(trash.InUse) as caught:
            trash.delete("style_pack", p["id"], "david", "desktop")
        self.assertEqual([u["id"] for u in caught.exception.uses], [job], "the running job still holds it")
        # A revision whose style was deleted before the job adopts it is refused, not rendered.
        q = pack(unique("Gone before adopting"), approve=True)
        newer = video_store.save(v["id"], {**base, "style_pack": {"id": q["id"], "version": 1}})
        trash._move_to_trash("style_pack", q["id"], q["name"], "david", "desktop", time.time())
        with self.assertRaises(ValueError):
            video_render.adopt(state, newer)
        self.assertEqual(state["version"], 2, "the job kept the revision it had")
        # Every place a job changes revision goes through adopt; an export job records that it needs nothing itself.
        for name, inside_adopt in (("video_render.py", 1), ("video_longform.py", 0)):
            source = (ROOT / "core" / name).read_text(encoding="utf-8")
            self.assertEqual(source.count('state["version"] = project["version"]'), inside_adopt, f"{name}: only adopt changes it")
            self.assertIn("adopt(state, project)", source, name)
        self.assertIn('"uses": {"style_packs": [], "cast": []}', (ROOT / "core" / "video_export.py").read_text(encoding="utf-8"))

    def test_a_style_sample_adopts_its_own_draft_pack(self):
        # Sixth review (2026-11-16): normal jobs dropped sample_of, so adopt() refused the sample's own draft pack and
        # narrated style samples could never finish (no pack could reach approval).
        from core import video_render
        p = pack(unique("Draft sample"))                      # not approved: only its own sample may render it
        v = video(unique("Sample video"))
        job = self.queued(v)
        state = video_render._jobs[job]
        state["sample_of"] = (p["id"], 1)                     # what start() now records on every job
        base = {k: x for k, x in video_store.get(v["id"]).items() if k not in video_store.META}
        latest = video_store.save(v["id"], {**base, "style_pack": {"id": p["id"], "version": 1}})
        video_render.adopt(state, latest)                     # the narration pass
        self.assertEqual(state["version"], latest["version"])
        state["sample_of"] = None                             # any other render of an unapproved pack is still refused
        newer = video_store.save(v["id"], {**base, "style_pack": {"id": p["id"], "version": 1}, "title": "again"})
        with self.assertRaises(ValueError):
            video_render.adopt(state, newer)
        source = (ROOT / "core" / "video_render.py").read_text(encoding="utf-8")
        self.assertIn('"uses": dependencies(project), "sample_of": sample_of}', source, "normal jobs keep sample_of")

    def test_an_export_after_a_restart_uses_the_render_recorded_on_disk(self):
        # Seventh review (2026-11-16): export found its master only among this run's jobs, so after a restart it rendered
        # again and failed once the character was deleted, though the MP4 of that revision was kept.
        from core import video_export, video_render
        c = approved_character(unique("Exported"))
        v = video(unique("Exported video"), cast=[c["id"]], rendered=True)
        self.assertEqual(video_render.jobs_for(v["id"]), [], "no job of this run: as after a restart")
        trash.delete("character", c["id"], "david", "desktop")
        master, job = video_export._ready_master(v["id"], "16:9", v["version"])
        self.assertEqual((master.name, job["file"]), ("16-9-v1.mp4", "16-9-v1.mp4"))
        self.assertEqual(video_export._ready_master(v["id"], "9:16", v["version"]), (None, None), "another aspect")
        self.assertEqual(video_export._ready_master(v["id"], "16:9", v["version"] + 1), (None, None), "another revision")
        (video_store._folder(v["id"]) / "renders" / "16-9-v1.mp4").unlink()
        self.assertEqual(video_export._ready_master(v["id"], "16:9", v["version"]), (None, None), "the file is gone")

    def capture_held(self, start, waiting):
        """Run an async capture in its own thread and loop, held at the render worker until `waiting` is released."""
        import asyncio
        return self.in_thread(lambda: asyncio.run(start()))

    def test_a_preview_or_a_sheet_holds_what_it_draws_until_captured(self):
        # Seventh review (2026-11-16): a preview (and a character sheet) never registered, so a delete could take its
        # character or style while it waited behind another capture.
        from core import character_sheet, design_render_bridge, video_render
        c = approved_character(unique("Previewed"))
        p = pack(unique("Previewed style"), approve=True)
        v = video(unique("Previewed video"), cast=[c["id"]], style=p["id"], rendered=True)
        reached, go = threading.Event(), threading.Event()

        async def worker(job, consume):
            reached.set()
            go.wait(10)
            await consume([], [])

        async def sheet_worker(path, w, h):
            reached.set()
            go.wait(10)
            return b"\x89PNG"
        with patch.object(design_render_bridge, "video", worker), patch.object(design_render_bridge, "sheet", sheet_worker), \
                patch.object(design_render_bridge, "available", return_value=True):
            previewing, previewed = self.capture_held(lambda: video_render.preview(v["id"], "16:9", [0.1]), go)
            self.assertTrue(reached.wait(10))
            for kind, item in (("character", c["id"]), ("style_pack", p["id"])):
                with self.assertRaises(trash.InUse) as caught:
                    trash.delete(kind, item, "david", "desktop")
                self.assertIn(f"a preview of the video project \"{v['title']}\"", str(caught.exception))
            go.set()
            previewing.join(10)
            self.assertNotIn("error", previewed, previewed)
            self.assertEqual([j for j in video_render.live_jobs() if j.get("kind") == "preview"], [], "released when done")
            # A character sheet being drawn holds its character.
            reached.clear(), go.clear()
            s = cs.create(cs.starter("round", name=unique("Sheeted")))
            drawing, drawn = self.capture_held(lambda: character_sheet.render(s["id"], 1), go)
            self.assertTrue(reached.wait(10))
            with self.assertRaises(trash.InUse) as caught:
                trash.delete("character", s["id"], "david", "desktop")
            self.assertIn(f"the reference sheet of {s['name']} version 1", str(caught.exception))
            go.set()
            drawing.join(10)
            trash.delete("character", s["id"], "david", "desktop")
            # Deleted before the preview starts: refused, nothing drawn.
        e = approved_character(unique("Gone first"))
        w = video(unique("Gone first video"), cast=[e["id"]], rendered=True)
        trash.delete("character", e["id"], "david", "desktop")
        with self.assertRaises(ValueError):
            import asyncio
            asyncio.run(video_render.preview(w["id"], "16:9", [0.1]))
        self.assertEqual([j for j in video_render.live_jobs() if j.get("kind") == "preview"], [])

class Isolation(Accounts):
    def test_each_accounts_trash_holds_only_its_own(self):
        mine = cs.create(cs.starter("round", name=unique("Mine")))
        self.assertEqual(self.ask("delete", "character", mine["id"], who="bea").status_code, 404, "another account's character")
        self.assertEqual(self.desktop("delete", "character", mine["id"]).status_code, 200)
        self.assertNotIn(mine["id"], [i["id"] for i in self.clients["bea"].get("/api/content-trash").json()["items"]])
        self.assertEqual(self.ask("restore", "character", mine["id"], who="bea").status_code, 404)
        with accounts.as_account(self.bea):
            with self.assertRaises(LookupError):
                trash.restore("character", mine["id"], "bea", "desktop")
            self.assertFalse((trash.trash_root("character") / mine["id"]).exists())
            self.assertNotEqual(trash.trash_root("character").resolve(), (Path(accounts.account_dir(self.david)) / "trash" / "characters").resolve())
        # A code issued to one account acts only in that account, even when the shell sends it.
        with accounts.as_account(self.bea):
            hers = cs.create(cs.starter("round", name=unique("Hers")))
        nonce = self.ask("delete", "character", hers["id"], who="bea").json()["nonce"]
        self.assertEqual(self.shell("act", nonce).status_code, 200)
        with accounts.as_account(self.bea):
            self.assertTrue((trash.trash_root("character") / hers["id"]).is_dir())
        self.assertFalse((trash.trash_root("character") / hers["id"]).exists())
        self.assertEqual(self.desktop("restore", "character", mine["id"]).status_code, 200)

    def test_a_move_never_leaves_the_account(self):
        src = Path(accounts.account_dir(self.david)) / "characters" / "aaaaaaaaaaaa"
        dst = Path(accounts.account_dir(self.bea)) / "trash" / "characters" / "aaaaaaaaaaaa"
        with self.assertRaises(PermissionError):
            trash._same_account(src, dst)
        trash._same_account(src, Path(accounts.account_dir(self.david)) / "trash" / "characters" / "aaaaaaaaaaaa")


if __name__ == "__main__":
    unittest.main()
