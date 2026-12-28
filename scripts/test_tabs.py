"""Folder/legacy tab contracts with real FastAPI apps and TestClient.
No external server, subprocesses or real user data.
Run: python scripts/test_tabs.py
"""
import asyncio
import time
import importlib
import json
import os
import shutil
import sys
import tempfile
import io
import base64
import stat
import zipfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import scripts.no_real_models  # noqa: E402,F401  (a real model's program is refused)
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix=".tab-test-", dir=str(Path(__file__).resolve().parent))
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import FastAPI
from fastapi.testclient import TestClient
from core import custom_tabs as tabs, settings, tab_folders, tab_api, tab_hooks
from core.middleware import require_user, require_admin
from routes import system_routes

REPO = Path(__file__).resolve().parents[1]
ROUTES = '''from fastapi import APIRouter
from . import service
router = APIRouter(prefix="/fixture/{slug}")
@router.get("")
def answer(): return {{"answer": service.answer}}
'''


class TabTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory(dir=_DATA.name)
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.users = self.root / "data" / "tabs"
        self.prebuilt = self.root / "tabs"
        self.routes = self.users / "routes"
        self.services = self.users / "services"
        self.views = self.users / "views"
        self.prebuilt.mkdir(parents=True)
        for directory in (self.routes, self.services, self.views, self.root / "routes"):
            directory.mkdir(parents=True)
        self.saved = {}
        for name, value in dict(USER_TABS_DIR=str(self.users), USER_ROUTES_DIR=str(self.routes),
                USER_SERVICES_DIR=str(self.services), USER_VIEWS_DIR=str(self.views),
                USER_TAB_CODE_DIRS=tuple(map(str, (self.routes, self.services, self.views))),
                PREBUILT_TABS_DIR=str(self.prebuilt), ROUTES_DIR=str(self.root / "routes"),
                _paths_extended=False).items():
            p = patch.object(tabs, name, value)
            p.start(); self.addCleanup(p.stop)
        for p in (patch.object(settings, "get_setting", side_effect=lambda key: self.saved.get(key)),
                  patch.object(settings, "update_settings", side_effect=lambda **fields: self.saved.update(fields) or self.saved)):
            p.start(); self.addCleanup(p.stop)
        import routes, services
        old_paths = (list(routes.__path__), list(services.__path__))
        self.addCleanup(lambda: setattr(routes, "__path__", old_paths[0]))
        self.addCleanup(lambda: setattr(services, "__path__", old_paths[1]))
        self.addCleanup(self.clear_modules)
        self.addCleanup(lambda: asyncio.run(tab_hooks.stop_all()))
        self.clear_modules()
        self.app = FastAPI()
        self.app.include_router(system_routes.router)
        self.app.include_router(system_routes.custom_views_router)
        self.app.dependency_overrides[require_user] = lambda: "reviewer"
        self.app.dependency_overrides[require_admin] = lambda: "reviewer"
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

    def clear_modules(self):
        for slug in list(tab_folders._registered):
            tab_folders.unregister(slug)
        for name in list(sys.modules):
            if name in ("routes.tab_jobs", "routes.tab_minecraft", "routes.tab_school",
                        "services.jobs_service", "services.minecraft_service"):
                del sys.modules[name]

    def folder(self, folder_slug="alpha", *, user=True, answer=42, **meta):
        slug = folder_slug
        folder = (self.users if user else self.prebuilt) / slug
        folder.mkdir()
        manifest = dict(slug=slug, name=slug.title(), version="1.0.0", description="Fixture tab",
                        api=1, hooks=[], icon_svg="<svg/>", blurb="A blurb", detail="Some detail")
        manifest.update(meta)
        (folder / "tab.json").write_text(json.dumps(manifest), encoding="utf-8")
        (folder / "routes.py").write_text(ROUTES.format(slug=slug), encoding="utf-8")
        (folder / "service.py").write_text(f"answer = {answer}\n", encoding="utf-8")
        (folder / "view.js").write_text("export function render(container) {}\n", encoding="utf-8")
        (folder / "view.css").write_text(".fixture { color: blue; }\n", encoding="utf-8")
        return folder

    def approve(self, slug):
        pending = next(e for e in tabs.pending_approvals() if e["id"] == slug)
        return tabs.approve_user_tab(slug, pending["fingerprint"])

    def status(self, slug, kind="user"):
        return next(e for e in tabs.list_tabs() if e["slug"] == slug and e["kind"] == kind)

    def settle(self, *folders):
        """Backdate every file and folder so the two-second racy-timestamp rule trusts the scan cache."""
        old = time.time() - 3600
        for folder in folders:
            for root, dirs, files in os.walk(folder):
                for name in dirs + files:
                    os.utime(os.path.join(root, name), (old, old))
            os.utime(folder, (old, old))

    def test_tab_listing_cache_is_identical_fast_and_never_stale(self):
        # Efficiency (Part 2 /api/system/tabs): the three source hashes per tab are skipped while no
        # tab file changed; every state change shows up on the very next listing.
        self.folder("alpha"); self.folder("beta", user=False)
        self.settle(self.users / "alpha", self.prebuilt / "beta", self.users, self.prebuilt)
        tabs.set_template_enabled("beta", True)
        fresh = [{k: v for k, v in e.items()} for e in tabs.list_tabs()]
        real = tab_folders.inspect_folder
        with patch.object(tab_folders, "inspect_folder", side_effect=real) as spy:
            tab_folders.invalidate_scans()
            first = tabs.list_tabs()
            cold_runs = spy.call_count
            spy.reset_mock()
            self.assertEqual(tabs.list_tabs(), first)
            self.assertEqual(tabs.list_tabs(), fresh)
            self.assertEqual(spy.call_count, 0, "a second listing must not inspect any tab folder")
        self.assertGreaterEqual(cold_runs, 2)
        for _ in range(10):   # a busy PC can slow one batch of 20, not all of them
            timings = []
            for _ in range(20):
                started = time.perf_counter(); tabs.list_tabs(); timings.append(time.perf_counter() - started)
            if sorted(timings)[10] * 1000 < 25:
                break
            time.sleep(.5)
        self.assertLess(sorted(timings)[10] * 1000, 25, "warm tab listing p50 (regression bound; measured about 2 ms)")
        # Cached entries are copies: changing a result never changes the next listing.
        first[0]["status"] = "tampered"
        self.assertNotEqual(tabs.list_tabs()[0]["status"], "tampered")
        # Policy is applied live, not cached: approval and enable/disable show immediately.
        self.assertEqual(self.status("alpha")["status"], "needs_approval")
        self.approve("alpha")
        self.assertEqual(self.status("alpha")["status"], "on")
        tabs.set_user_tab_enabled("alpha", False)
        self.assertEqual(self.status("alpha")["status"], "off")
        tabs.set_user_tab_enabled("alpha", True)
        self.assertEqual(self.status("alpha")["status"], "on")
        tabs.set_template_enabled("beta", False)
        self.assertEqual(self.status("beta", "prebuilt")["status"], "off")
        # An in-place edit of the same size (and a restored timestamp) is caught by the file stat key
        # whenever the size or time moves; an edit that changes the bytes changes the fingerprint.
        before = self.status("alpha")["fingerprint"]
        (self.users / "alpha" / "service.py").write_text("answer = 43\n", encoding="utf-8")
        self.settle(self.users / "alpha", self.users)
        (self.users / "alpha" / "service.py").write_text("answer = 4444\n", encoding="utf-8")
        self.assertNotEqual(self.status("alpha")["fingerprint"], before)
        # Remove and reinstall are visible at once.
        self.settle(self.users / "alpha", self.users)
        tabs.list_tabs()
        tabs.delete("alpha")
        self.assertFalse([e for e in tabs.list_tabs() if e["slug"] == "alpha"])
        self.folder("alpha"); self.settle(self.users / "alpha", self.users)
        self.assertEqual(self.status("alpha")["status"], "needs_approval")
        # Guards never use the cache: approval of changed bytes is refused even right after a listing.
        self.approve("alpha")
        tabs.mount_all(self.app)
        self.assertEqual(self.client.get("/fixture/alpha").status_code, 200)
        (self.users / "alpha" / "service.py").write_text("answer = 99\n", encoding="utf-8")
        self.assertEqual(self.client.get("/fixture/alpha").status_code, 409)

    def test_folder_mounts_and_serves_views_and_styles(self):
        self.folder()
        self.approve("alpha")
        tabs.mount_all(self.app)
        self.assertEqual(self.client.get("/fixture/alpha").json(), {"answer": 42})
        manifest = next(m for m in tabs.list_manifests() if m["id"] == "alpha")
        self.assertEqual(manifest, dict(id="alpha", label="Alpha", icon_svg="<svg/>",
            view_url="/tab-files/alpha/view.js", style_url="/tab-files/alpha/view.css", style="shared", user_tab=True, format="folder"))
        for filename, mime in (("view.js", "application/javascript"), ("view.css", "text/css")):
            response = self.client.get(f"/tab-files/alpha/{filename}")
            self.assertEqual(response.status_code, 200)
            self.assertTrue(response.headers["content-type"].startswith(mime))
            self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(self.status("alpha")["status"], "on")
        self.assertFalse((self.users / "alpha" / "__pycache__").exists())

    def test_relative_imports_and_identically_named_modules_are_isolated(self):
        for slug, answer in (("alpha", 1), ("beta", 2)):
            self.folder(slug, answer=answer)
            self.approve(slug)
        tabs.mount_all(self.app)
        self.assertEqual(self.client.get("/fixture/alpha").json()["answer"], 1)
        self.assertEqual(self.client.get("/fixture/beta").json()["answer"], 2)
        self.assertIsNot(sys.modules["kairos_tabs.alpha.service"], sys.modules["kairos_tabs.beta.service"])
        self.assertEqual(sys.modules["kairos_tabs.alpha"].__path__, [str(self.users / "alpha")])

    def test_mounted_folder_blocks_edits_and_requires_restart_after_approval(self):
        folder = self.folder()
        first = self.approve("alpha")
        tabs.mount_all(self.app)
        mounted = self.app.state.custom_tab_modules["alpha"]
        routes = list(self.app.state.custom_tab_routes["alpha"])
        self.assertEqual(self.client.get("/fixture/alpha").json(), {"answer": 42})
        (folder / "service.py").write_text("answer = 17\n", encoding="utf-8")
        blocked = self.client.get("/fixture/alpha")
        self.assertEqual(blocked.status_code, 409)
        self.assertEqual(blocked.json()["detail"],
            "This tab was removed or changed. Restart Kairos to load the current version.")
        current = next(e for e in tabs.pending_approvals() if e["id"] == "alpha")
        self.assertNotEqual(first["fingerprint"], current["fingerprint"])
        approved = self.client.post("/api/system/custom-tabs/alpha/approve",
            json={"fingerprint": current["fingerprint"]})
        self.assertEqual(approved.status_code, 200)
        self.assertTrue(approved.json()["restart_required"])
        self.assertFalse(tabs.mount_one(self.app, "alpha"))
        self.assertIs(self.app.state.custom_tab_modules["alpha"], mounted)
        self.assertEqual(self.app.state.custom_tab_routes["alpha"], routes)
        self.assertEqual(self.client.get("/fixture/alpha").status_code, 409)
        restarted = FastAPI()
        tabs.mount_all(restarted)
        with TestClient(restarted) as client:
            self.assertEqual(client.get("/fixture/alpha").json(), {"answer": 17})

    def test_mounted_user_routes_block_removal_for_both_formats(self):
        self.folder()
        self.legacy()
        for slug, url in (("alpha", "/fixture/alpha"), ("jobs", "/legacy/jobs")):
            with self.subTest(format=slug):
                self.approve(slug)
                tabs.mount_all(self.app)
                self.assertEqual(self.client.get(url).status_code, 200)
                removed = self.client.delete(f"/api/system/custom-tabs/{slug}")
                self.assertEqual(removed.status_code, 200)
                self.assertTrue(removed.json()["restart_required"])
                response = self.client.get(url)
                self.assertEqual(response.status_code, 409)
                self.assertEqual(response.json()["detail"],
                    "This tab was removed or changed. Restart Kairos to load the current version.")

    def test_mounted_legacy_approval_stays_bound_to_loaded_tree(self):
        self.legacy()
        self.approve("jobs")
        tabs.mount_all(self.app)
        loaded = self.app.state.custom_tab_entries["jobs"]["fingerprint"]
        (self.services / "jobs_service.py").write_text("answer = 17\n", encoding="utf-8")
        self.assertEqual(self.client.get("/legacy/jobs").status_code, 409)
        current = next(e for e in tabs.pending_approvals() if e["id"] == "jobs")
        approved = self.client.post("/api/system/custom-tabs/jobs/approve",
            json={"fingerprint": current["fingerprint"]})
        self.assertEqual(approved.status_code, 200)
        self.assertTrue(approved.json()["restart_required"])
        # Discovery must not attach the new approval to cached old Python code.
        tabs.discover()
        self.assertEqual(sys.modules["routes.tab_jobs"]._jarvis_tab_entry["fingerprint"], loaded)
        self.assertFalse(tabs.mount_one(self.app, "jobs"))
        self.assertEqual(self.client.get("/legacy/jobs").status_code, 409)

    def test_prebuilt_off_and_on_reuses_unchanged_mounted_routes(self):
        self.folder(user=False)
        enabled = self.client.post("/api/system/tab-templates/alpha", json={"enabled": True})
        self.assertEqual(enabled.status_code, 200)
        self.assertFalse(enabled.json()["restart_required"])
        mounted = self.app.state.custom_tab_modules["alpha"]
        routes = list(self.app.state.custom_tab_routes["alpha"])
        self.assertEqual(self.client.get("/fixture/alpha").json(), {"answer": 42})
        disabled = self.client.post("/api/system/tab-templates/alpha", json={"enabled": False})
        self.assertEqual(disabled.status_code, 200)
        self.assertTrue(disabled.json()["restart_required"])
        response = self.client.get("/fixture/alpha")
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["detail"], "This tab is off.")
        enabled = self.client.post("/api/system/tab-templates/alpha", json={"enabled": True})
        self.assertEqual(enabled.status_code, 200)
        self.assertFalse(enabled.json()["restart_required"])
        self.assertIs(self.app.state.custom_tab_modules["alpha"], mounted)
        self.assertEqual(self.app.state.custom_tab_routes["alpha"], routes)
        self.assertEqual(self.client.get("/fixture/alpha").json(), {"answer": 42})

    def test_changed_prebuilt_cannot_remount_after_switching_back_on(self):
        folder = self.folder(user=False)
        self.client.post("/api/system/tab-templates/alpha", json={"enabled": True}).raise_for_status()
        self.client.post("/api/system/tab-templates/alpha", json={"enabled": False}).raise_for_status()
        (folder / "service.py").write_text("answer = 17\n", encoding="utf-8")
        enabled = self.client.post("/api/system/tab-templates/alpha", json={"enabled": True})
        self.assertEqual(enabled.status_code, 200)
        self.assertTrue(enabled.json()["restart_required"])
        self.assertEqual(self.client.get("/fixture/alpha").status_code, 409)

    def test_unchanged_approved_routes_keep_working_and_hash_only_their_folder(self):
        self.folder()
        self.folder("beta")
        self.legacy()
        for slug in ("alpha", "beta", "jobs"):
            self.approve(slug)
        tabs.mount_all(self.app)
        with patch.object(tab_folders, "fingerprint", wraps=tab_folders.fingerprint) as fingerprint:
            for _ in range(2):
                self.assertEqual(self.client.get("/fixture/alpha").json(), {"answer": 42})
            self.assertEqual(fingerprint.call_count, 2)
            self.assertTrue(all(call.args[0] == str(self.users / "alpha") for call in fingerprint.call_args_list))
        for _ in range(2):
            self.assertEqual(self.client.get("/legacy/jobs").json(), {"answer": 99})
        current = next(e for e in tabs.pending_approvals() if e["id"] == "alpha")
        approved = self.client.post("/api/system/custom-tabs/alpha/approve",
            json={"fingerprint": current["fingerprint"]})
        self.assertEqual(approved.status_code, 200)
        self.assertFalse(approved.json()["restart_required"])
        self.assertEqual(self.client.get("/fixture/alpha").json(), {"answer": 42})

    def test_guard_detects_same_size_edits_with_restored_timestamp(self):
        folder = self.folder()
        self.approve("alpha")
        tabs.mount_all(self.app)
        service = folder / "service.py"
        original = service.stat()
        service.write_text("answer = 17\n", encoding="utf-8")
        os.utime(service, ns=(original.st_atime_ns, original.st_mtime_ns))
        self.assertEqual(service.stat().st_size, original.st_size)
        self.assertEqual(service.stat().st_mtime_ns, original.st_mtime_ns)
        self.assertEqual(self.client.get("/fixture/alpha").status_code, 409)

    def test_revoked_approval_and_user_override_block_already_mounted_routes(self):
        self.folder()
        self.approve("alpha")
        self.folder("beta", user=False)
        tabs.set_template_enabled("beta", True)
        tabs.mount_all(self.app)
        self.saved[tabs._FOLDER_APPROVALS_KEY].pop("alpha")
        self.assertEqual(self.client.get("/fixture/alpha").status_code, 409)
        self.folder("beta", answer=17)
        self.assertEqual(self.client.get("/fixture/beta").status_code, 409)
        self.approve("beta")
        self.assertFalse(tabs.mount_one(self.app, "beta"))
        self.assertEqual(self.client.get("/fixture/beta").status_code, 409)

    def test_removing_unmounted_source_does_not_require_restart(self):
        self.folder()
        removed = self.client.delete("/api/system/custom-tabs/alpha")
        self.assertEqual(removed.status_code, 200)
        self.assertFalse(removed.json()["restart_required"])
        self.folder("beta", user=False)
        disabled = self.client.post("/api/system/tab-templates/beta", json={"enabled": False})
        self.assertEqual(disabled.status_code, 200)
        self.assertFalse(disabled.json()["restart_required"])

    def test_unapproved_tab_cannot_execute_mount_serve_or_be_imported(self):
        folder = self.folder("beta")
        marker = self.root / "executed"
        (folder / "routes.py").write_text(f"from pathlib import Path\nPath({str(marker)!r}).touch()\n", encoding="utf-8")
        self.folder("alpha")
        (self.users / "alpha" / "routes.py").write_text("import kairos_tabs.beta.service\n", encoding="utf-8")
        self.approve("alpha")
        tabs.mount_all(self.app)
        self.assertFalse(marker.exists())
        self.assertEqual(self.status("beta")["status"], "needs_approval")
        self.assertEqual(self.status("alpha")["status"], "failed")
        self.assertNotIn("kairos_tabs.beta", sys.modules)
        with self.assertRaises(ModuleNotFoundError):
            importlib.import_module("kairos_tabs.beta.service")
        self.assertEqual(self.client.get("/fixture/beta").status_code, 404)
        self.assertEqual(self.client.get("/tab-files/beta/view.js").status_code, 404)

    def test_approval_and_edits_are_per_folder(self):
        alpha = self.folder()
        self.folder("beta")
        first = self.approve("alpha")
        self.assertFalse(tabs.user_tab_is_approved("beta"))
        self.approve("beta")
        tabs.discover()
        (alpha / "service.py").write_text("answer = 7\n", encoding="utf-8")
        self.assertFalse(tabs.user_tab_is_approved("alpha"))
        self.assertTrue(tabs.user_tab_is_approved("beta"))
        tabs.discover()
        self.assertNotIn("kairos_tabs.alpha", sys.modules)
        self.assertIn("kairos_tabs.beta", sys.modules)
        with self.assertRaisesRegex(ValueError, "source changed"):
            tabs.approve_user_tab("alpha", first["fingerprint"])
        self.assertIsNone(tabs.folder_file_bytes("alpha", "view.js"))

    def test_manifest_validation(self):
        for name, change in (("badslug", {"slug": "Wrong-Slug"}), ("mismatch", {"slug": "other"}),
                ("boolapi", {"api": True}), ("floatapi", {"api": 1.0}), ("badname", {"name": 42}),
                ("badhooks", {"hooks": "sync"})):
            with self.subTest(name=name):
                self.folder(name, **change)
                entry = self.status(name)
                self.assertEqual(entry["status"], "invalid")
                self.assertTrue(entry["reason"])
                self.assertNotIn(f"kairos_tabs.{name}", sys.modules)
        folder = self.folder("broken")
        (folder / "tab.json").write_text("{broken", encoding="utf-8")
        self.assertEqual(self.status("broken")["status"], "invalid")

    def test_preflight_missing_manifest_never_traverses_an_unrelated_project(self):
        for user in (True, False):
            with self.subTest(user=user):
                folder = (self.users if user else self.prebuilt) / "unrelated_project"
                cache = folder / "android" / "app" / "build" / "__pycache__"
                cache.mkdir(parents=True)
                payload = cache / "keep.pyc"
                payload.write_bytes(b"unrelated project cache")
                with patch.object(tab_folders, "fingerprint", side_effect=AssertionError("fingerprinted unrelated project")) as fingerprint, \
                     patch.object(os, "walk", side_effect=AssertionError("walked unrelated project")) as walk, \
                     patch.object(shutil, "rmtree", side_effect=AssertionError("deleted unrelated project cache")) as remove:
                    entries = tab_folders.scan(str(folder.parent), user=user, api_version=1)
                entry = next(item for item in entries if item["slug"] == folder.name)
                self.assertEqual(entry["status"], "invalid")
                self.assertIsNone(entry["fingerprint"])
                self.assertEqual(entry["files"], [])
                fingerprint.assert_not_called(); walk.assert_not_called(); remove.assert_not_called()
                self.assertEqual(payload.read_bytes(), b"unrelated project cache")

    def test_preflight_invalid_metadata_never_fingerprints_or_removes_caches(self):
        cases = [("malformed", b"{broken"), ("encoding", b"\xff"), ("array", b"[]"),
                 ("missing_fields", b"{}"), ("directory", None)]
        changes = [("slug", "Wrong-Slug"), ("slug", "other"), ("name", ""),
                   ("version", 1), ("description", []), ("api", True),
                   ("hooks", [1]), ("icon_svg", {})]
        for user in (True, False):
            for index, (label, content) in enumerate(cases + [(key, value) for key, value in changes]):
                with self.subTest(user=user, case=label, index=index):
                    folder = self.folder(f"invalid_{index}", user=user)
                    manifest = folder / "tab.json"
                    if index >= len(cases):
                        value = json.loads(manifest.read_text(encoding="utf-8"))
                        value[label] = content
                        manifest.write_text(json.dumps(value), encoding="utf-8")
                    elif label == "directory":
                        manifest.unlink(); manifest.mkdir()
                    else:
                        manifest.write_bytes(content)
                    cache = folder / "__pycache__"
                    cache.mkdir(); (cache / "keep.pyc").write_bytes(b"keep")
                    with patch.object(tab_folders, "fingerprint", side_effect=AssertionError("fingerprinted invalid metadata")) as fingerprint, \
                         patch.object(os, "walk", side_effect=AssertionError("walked invalid metadata")) as walk, \
                         patch.object(shutil, "rmtree", side_effect=AssertionError("deleted cache")) as remove:
                        entry = tab_folders.inspect_folder(str(folder), user=user, api_version=1)
                    self.assertEqual(entry["status"], "invalid")
                    self.assertTrue(entry["reason"])
                    self.assertEqual(entry["_metadata"], {})
                    fingerprint.assert_not_called(); walk.assert_not_called(); remove.assert_not_called()
                    self.assertEqual((cache / "keep.pyc").read_bytes(), b"keep")

    def test_preflight_links_and_junctions_are_rejected_before_manifest_open(self):
        folder = self.folder()
        for mechanism in ("islink", "isjunction"):
            for target in (folder.parent, folder, folder / "tab.json"):
                with self.subTest(mechanism=mechanism, target=target.name), \
                     patch.object(os.path, mechanism, side_effect=lambda path, target=target: Path(path) == target, create=True), \
                     patch("builtins.open", side_effect=AssertionError("opened linked manifest")) as opened, \
                     patch.object(tab_folders, "fingerprint", side_effect=AssertionError("fingerprinted linked root")) as fingerprint:
                    with self.assertRaisesRegex(ValueError, "symlinks or junctions"):
                        tab_folders.metadata(str(folder))
                    for user in (True, False):
                        entry = tab_folders.inspect_folder(str(folder), user=user, api_version=1)
                        self.assertEqual(entry["status"], "invalid")
                    opened.assert_not_called(); fingerprint.assert_not_called()

    def test_preflight_valid_metadata_is_reread_between_complete_fingerprints(self):
        for user in (True, False):
            folder = self.folder(user=user)
            order = []
            original_metadata, original_fingerprint = tab_folders.metadata, tab_folders.fingerprint
            def read_metadata(*args, **kwargs):
                order.append("metadata")
                return original_metadata(*args, **kwargs)
            def fingerprint(*args, **kwargs):
                order.append("fingerprint")
                return original_fingerprint(*args, **kwargs)
            with patch.object(tab_folders, "metadata", side_effect=read_metadata), \
                 patch.object(tab_folders, "fingerprint", side_effect=fingerprint):
                entry = tab_folders.inspect_folder(str(folder), user=user, api_version=1)
            self.assertIsNone(entry["status"])
            self.assertEqual(order, ["metadata", "fingerprint", "metadata", "fingerprint"])
            self.assertEqual(entry["_metadata"], original_metadata(str(folder)))
            self.assertEqual(entry["_snapshot"], original_fingerprint(str(folder), user=user)[0])
            self.assertEqual(entry["fingerprint"], entry["_snapshot"] if user else None)
            self.assertIn("routes.py", entry["files"])

    def test_preflight_metadata_change_before_first_hash_cannot_leave_stale_metadata(self):
        for user in (True, False):
            for valid in (True, False):
                with self.subTest(user=user, replacement_valid=valid):
                    folder = self.folder("changed" if valid else "broken", user=user)
                    manifest = folder / "tab.json"
                    original = tab_folders.metadata
                    calls = 0
                    def change_after_preflight(*args, **kwargs):
                        nonlocal calls
                        value = original(*args, **kwargs)
                        calls += 1
                        if calls == 1:
                            manifest.write_text(json.dumps({**value, "name": "Replacement metadata"}) if valid else "{broken", encoding="utf-8")
                        return value
                    with patch.object(tab_folders, "metadata", side_effect=change_after_preflight):
                        entry = tab_folders.inspect_folder(str(folder), user=user, api_version=1)
                    if valid:
                        self.assertIsNone(entry["status"])
                        self.assertEqual(entry["name"], "Replacement metadata")
                        self.assertEqual(entry["_metadata"]["name"], "Replacement metadata")
                        self.assertEqual(entry["_snapshot"], tab_folders.fingerprint(str(folder), user=user)[0])
                    else:
                        self.assertEqual(entry["status"], "invalid")
                        self.assertEqual(entry["_metadata"], {})

    def test_preflight_metadata_change_after_first_hash_is_still_rejected(self):
        folder = self.folder()
        original = tab_folders.fingerprint
        calls = 0
        def change_after_hash(*args, **kwargs):
            nonlocal calls
            result = original(*args, **kwargs)
            calls += 1
            if calls == 1:
                manifest = folder / "tab.json"
                value = json.loads(manifest.read_text(encoding="utf-8"))
                manifest.write_text(json.dumps({**value, "name": "Changed after snapshot"}), encoding="utf-8")
            return result
        with patch.object(tab_folders, "fingerprint", side_effect=change_after_hash):
            entry = tab_folders.inspect_folder(str(folder), user=True, api_version=1)
        self.assertEqual(entry["status"], "invalid")
        self.assertIn("source changed", entry["reason"])
        self.assertEqual(entry["_metadata"], {})
        self.assertEqual(calls, 2)

    def test_preflight_source_change_after_authoritative_metadata_is_rejected(self):
        folder = self.folder()
        original = tab_folders.metadata
        calls = 0
        def change_after_read(*args, **kwargs):
            nonlocal calls
            result = original(*args, **kwargs)
            calls += 1
            if calls == 2:
                source = folder / "service.py"
                before = source.stat()
                source.write_text("answer = 17\n", encoding="utf-8")
                os.utime(source, ns=(before.st_atime_ns, before.st_mtime_ns))
                self.assertEqual(source.stat().st_size, before.st_size)
            return result
        with patch.object(tab_folders, "metadata", side_effect=change_after_read):
            entry = tab_folders.inspect_folder(str(folder), user=True, api_version=1)
        self.assertEqual(entry["status"], "invalid")
        self.assertIn("source changed", entry["reason"])
        self.assertEqual(entry["_metadata"], {})

    def test_style_own_opts_a_tab_out_of_the_shared_look(self):
        """"style": "own" in tab.json reaches the manifest the page reads (2026-11-17); the default is "shared"; a typo is refused."""
        self.folder("alpha")
        self.folder("beta", style="own")
        self.folder("gamma", style="shared")
        for slug in ("alpha", "beta", "gamma"):
            self.approve(slug)
        tabs.mount_all(self.app)
        by_id = {m["id"]: m for m in tabs.list_manifests()}
        self.assertEqual({slug: by_id[slug]["style"] for slug in ("alpha", "beta", "gamma")}, {"alpha": "shared", "beta": "own", "gamma": "shared"})
        # Any other value is inert, like an unknown key: a tab that already carried one (a string, a number, a list) still works.
        for slug, odd in (("delta", "dark"), ("epsilon", 3), ("zeta", ["own"])):
            self.folder(slug, style=odd)
            self.assertNotEqual(self.status(slug)["status"], "invalid", slug)
            self.assertNotIn("style", tab_folders.metadata(str(self.users / slug)))
        self.assertEqual(tab_folders.metadata(str(self.users / "beta"))["style"], "own")

    def test_unknown_metadata_is_ignored_and_missing_routes_is_invalid(self):
        folder = self.folder(extra={"future": True})
        self.approve("alpha")
        self.assertEqual(self.status("alpha")["status"], "on")
        self.assertNotIn("extra", tab_folders.metadata(str(folder)))
        (folder / "routes.py").unlink()
        self.assertEqual(self.status("alpha")["status"], "invalid")

    def test_newer_api_is_not_imported_even_if_enabled_or_hash_approved(self):
        folder = self.folder(api=2)
        self.saved[tabs._FOLDER_APPROVALS_KEY] = {"alpha": tab_folders.fingerprint(str(folder))[0]}
        self.folder("future", user=False, api=2)
        self.saved["enabled_tab_templates"] = ["future"]
        self.assertEqual(self.status("alpha")["status"], "needs_newer_kairos")
        self.assertEqual(self.status("future", "prebuilt")["status"], "needs_newer_kairos")
        self.assertNotIn("kairos_tabs.alpha", sys.modules)
        self.assertIsNone(tabs.folder_file_bytes("alpha", "view.js"))
        with self.assertRaises(ValueError):
            self.approve("alpha")

    def legacy(self, slug="jobs"):
        # Copy split-layout fixtures unchanged: their absolute helper import
        # is the compatibility contract, not a rewritten folder-format tab.
        fixture = self.root / "legacy_fixture"
        fixture.mkdir(exist_ok=True)
        route = fixture / f"tab_{slug}.py"
        route.write_text(f'''from fastapi import APIRouter
from services.{slug}_service import answer
TAB_MANIFEST = {{"id": "{slug}", "label": "{slug.title()}"}}
router = APIRouter(prefix="/legacy/{slug}")
@router.get("")
def value(): return {{"answer": answer}}
''', encoding="utf-8")
        service = fixture / f"{slug}_service.py"
        service.write_text("answer = 99\n", encoding="utf-8")
        view = fixture / f"{slug}.js"
        view.write_text("export default {};\n", encoding="utf-8")
        for source, target in ((route, self.routes), (service, self.services), (view, self.views)):
            shutil.copyfile(source, target / source.name)

    def test_a_legacy_tab_opens_only_in_the_first_admins_account(self):
        from core import accounts
        self.legacy()
        self.legacy("minecraft")
        route = self.routes / "tab_minecraft.py"
        route.write_text(route.read_text(encoding="utf-8") + "TAB_PER_ACCOUNT = True\n", encoding="utf-8")
        self.approve("jobs")
        self.approve("minecraft")
        tabs.mount_all(self.app)
        with patch.object(accounts, "local_account", return_value="aaaaaaaaaaaa"):
            with patch.object(accounts, "effective_account", return_value="aaaaaaaaaaaa"):
                self.assertEqual(self.client.get("/legacy/jobs").json(), {"answer": 99})
                self.assertIn("jobs", [m["id"] for m in tabs.list_manifests()])
                self.assertEqual(self.client.get("/custom-views/jobs.js").status_code, 200)
            with patch.object(accounts, "effective_account", return_value="bbbbbbbbbbbb"):
                self.assertEqual(self.client.get("/legacy/jobs").status_code, 404)
                ids = [m["id"] for m in tabs.list_manifests()]
                self.assertNotIn("jobs", ids, "a shared legacy tab is hidden from other accounts")
                self.assertIn("minecraft", ids, "a legacy tab that keeps accounts apart is listed")
                self.assertEqual(self.client.get("/legacy/minecraft").json(), {"answer": 99})
                self.assertEqual(self.client.get("/custom-views/jobs.js").status_code, 404)
                self.assertEqual(self.client.get("/custom-views/minecraft.js").status_code, 200)
            with patch.object(accounts, "effective_account", side_effect=accounts.NoAccount("nobody")):
                self.assertEqual(self.client.get("/legacy/jobs").status_code, 401)

    def test_legacy_absolute_imports_urls_and_whole_tree_approval_survive(self):
        self.legacy()
        self.legacy("minecraft")
        self.approve("jobs")
        self.assertFalse(tabs.user_tab_is_approved("minecraft"))
        self.approve("minecraft")
        tabs.mount_all(self.app)
        self.assertEqual(self.client.get("/legacy/jobs").json(), {"answer": 99})
        self.assertEqual(self.client.get("/custom-views/jobs.js").content, (self.views / "jobs.js").read_bytes())
        manifest = next(m for m in tabs.list_manifests() if m["id"] == "jobs")
        self.assertEqual(manifest["format"], "legacy")
        self.assertIsNone(manifest["style_url"])
        self.folder("alpha")
        self.approve("alpha")
        self.assertTrue(tabs.user_tab_is_approved("jobs"))
        (self.services / "minecraft_service.py").write_text("answer = 0\n", encoding="utf-8")
        self.assertFalse(tabs.user_tab_is_approved("jobs"))
        self.assertFalse(tabs.user_tab_is_approved("minecraft"))
        self.assertTrue(tabs.user_tab_is_approved("alpha"))

    def test_user_override_wins_even_before_approval(self):
        self.folder(user=False, answer=1)
        self.folder(answer=2)
        tabs.set_template_enabled("alpha", True)
        self.assertFalse(tabs.mount_one(self.app, "alpha"))
        self.assertIsNone(tabs.folder_file_bytes("alpha", "view.js"))
        self.approve("alpha")
        self.assertTrue(tabs.mount_one(self.app, "alpha"))
        self.assertEqual(self.client.get("/fixture/alpha").json()["answer"], 2)
        self.assertTrue(next(m for m in tabs.list_manifests() if m["id"] == "alpha")["user_tab"])
        self.assertEqual(self.status("alpha", "prebuilt")["status"], "off")

    def test_school_loads_only_when_enabled_and_crm_stays_in_gallery(self):
        with patch.object(tabs, "PREBUILT_TABS_DIR", str(REPO / "tabs")):
            self.assertEqual({e["slug"] for e in tabs.list_templates()}, {"school", "crm", "studio"})
            school = next(e for e in tabs.list_templates() if e["slug"] == "school")
            self.assertIn("courses", school["blurb"])
            self.assertEqual(self.status("school", "prebuilt")["status"], "off")
            self.assertFalse(tabs.mount_one(self.app, "school"))
            self.assertNotIn("kairos_tabs.school", sys.modules)
            self.assertIsNone(tabs.folder_file_bytes("school", "view.js"))
            tabs.set_template_enabled("school", True)
            self.assertTrue(tabs.mount_one(self.app, "school"))
            mod = sys.modules["kairos_tabs.school.routes"]
            self.assertEqual(Path(mod.__file__), REPO / "tabs" / "school" / "routes.py")
            self.assertEqual(self.client.get("/api/tab-school/courses").json(), [])
            self.assertEqual(self.client.get("/tab-files/school/view.js").status_code, 200)
            self.assertEqual(self.client.get("/api/tab-school/assignments/missing/draft").status_code, 200)
            tabs.set_template_enabled("school", False)
            tabs.discover()
            self.assertNotIn("kairos_tabs.school", sys.modules)
            self.assertEqual(self.client.get("/tab-files/school/view.js").status_code, 404)
            self.assertNotIn("school", {m["id"] for m in tabs.list_manifests()})

    def test_files_refuse_traversal_and_python_source(self):
        self.folder()
        self.approve("alpha")
        for slug, filename in (("../alpha", "view.js"), ("alpha/..", "view.js"), ("alpha", "../view.js"),
                                ("alpha", "routes.py"), ("alpha", "tab.json"), ("alpha", "view.js/..")):
            self.assertIsNone(tabs.folder_file_bytes(slug, filename))
        for url in ("/tab-files/alpha/routes.py", "/tab-files/alpha/tab.json", "/tab-files/alpha/%2e%2e%2fview.js"):
            self.assertEqual(self.client.get(url).status_code, 404)

    def test_serving_rechecks_bytes_after_read(self):
        folder = self.folder()
        self.approve("alpha")
        original = tab_folders.fingerprint
        calls = 0
        def change_during_read(*args, **kwargs):
            nonlocal calls
            calls += 1
            # file_bytes is tested directly to place the edit precisely
            # between its before/after captures, not in metadata scanning.
            if calls == 2:
                (folder / "view.js").write_text("unapproved bytes", encoding="utf-8")
            return original(*args, **kwargs)
        entry = tabs._candidates()["alpha"]
        with patch.object(tab_folders, "fingerprint", side_effect=change_during_read):
            self.assertIsNone(tab_folders.file_bytes(entry, "view.js", lambda _e: True))
        self.assertIsNone(tabs.folder_file_bytes("alpha", "view.js"))

    def test_symlinked_file_is_invalid_and_never_served(self):
        folder = self.folder()
        self.approve("alpha")
        outside = self.root / "outside.js"
        outside.write_text("outside", encoding="utf-8")
        view = folder / "view.js"
        view.unlink()
        try:
            view.symlink_to(outside)
        except OSError as exc:
            self.skipTest(f"symlinks unavailable: {exc}")
        self.assertEqual(self.status("alpha")["status"], "invalid")
        self.assertIsNone(tabs.folder_file_bytes("alpha", "view.js"))

    def test_link_and_junction_checks_include_bytecode_caches(self):
        folder = self.folder()
        cache = folder / "__pycache__"
        cache.mkdir()
        (cache / "planted.pyc").write_bytes(b"planted")
        with patch.object(os.path, "isjunction", side_effect=lambda p: Path(p) == cache, create=True):
            self.assertEqual(self.status("alpha")["status"], "invalid")
        self.approve("alpha")
        self.assertFalse(cache.exists())

    def test_prebuilt_loader_never_needs_install_folder_writes(self):
        folder = self.folder(user=False)
        cache = folder / "__pycache__"
        cache.mkdir()
        (cache / "service.cpython-313.pyc").write_bytes(b"planted")
        tabs.set_template_enabled("alpha", True)
        with patch.object(shutil, "rmtree", side_effect=PermissionError("read-only install")):
            tabs.mount_all(self.app)
        self.assertEqual(self.client.get("/fixture/alpha").json()["answer"], 42)
        self.assertEqual(list(cache.iterdir()), [cache / "service.cpython-313.pyc"])

    def test_lazy_import_uses_source_and_is_blocked_after_edit(self):
        folder = self.folder()
        (folder / "late.py").write_text("answer = 5\n", encoding="utf-8")
        self.approve("alpha")
        tabs.discover()
        self.assertEqual(importlib.import_module("kairos_tabs.alpha.late").answer, 5)
        self.assertFalse((folder / "__pycache__").exists())
        (folder / "later.py").write_text("answer = 6\n", encoding="utf-8")
        with self.assertRaises(ModuleNotFoundError):
            importlib.import_module("kairos_tabs.alpha.later")

    def test_status_endpoint_hides_review_material_from_non_admins(self):
        self.folder()
        for admin in (False, True):
            with self.subTest(admin=admin), patch.object(system_routes.auth_manager, "is_admin", return_value=admin):
                response = self.client.get("/api/system/tabs")
                self.assertEqual(response.status_code, 200)
                entry = next(e for e in response.json() if e["slug"] == "alpha")
                self.assertEqual("fingerprint" in entry, admin)
                self.assertEqual("files" in entry, admin)
                if admin:
                    approved = self.client.post("/api/system/custom-tabs/alpha/approve", json={"fingerprint": entry["fingerprint"]})
                    self.assertEqual(approved.status_code, 200)

    def test_failed_router_does_not_take_down_other_tabs(self):
        folder = self.folder()
        (folder / "routes.py").write_text("router = None\n", encoding="utf-8")
        self.approve("alpha")
        self.folder("beta")
        self.approve("beta")
        tabs.mount_all(self.app)
        self.assertEqual(self.status("alpha")["status"], "failed")
        self.assertIn("APIRouter", self.status("alpha")["reason"])
        self.assertEqual(self.client.get("/fixture/beta").status_code, 200)

    def test_deleting_override_preserves_shipped_folder(self):
        self.folder(user=False)
        self.folder()
        self.approve("alpha")
        tabs.delete("alpha")
        self.assertTrue((self.prebuilt / "alpha" / "routes.py").is_file())
        self.assertFalse((self.users / "alpha").exists())
        with self.assertRaises(ValueError):
            tabs.delete("../tabs")

    def test_legacy_user_overrides_folder_prebuilt_without_rewriting_source(self):
        self.folder("jobs", user=False, answer=1)
        self.legacy()
        tabs.set_template_enabled("jobs", True)
        original = (self.routes / "tab_jobs.py").read_bytes()
        self.approve("jobs")
        tabs.mount_all(self.app)
        self.assertEqual(self.client.get("/legacy/jobs").json()["answer"], 99)
        self.assertEqual(self.client.get("/fixture/jobs").status_code, 404)
        self.assertNotIn("kairos_tabs.jobs", sys.modules)
        self.assertIsNone(tabs.folder_file_bytes("jobs", "view.js"))
        self.assertEqual((self.routes / "tab_jobs.py").read_bytes(), original)

    def test_relative_subpackages_work_and_router_mount_is_idempotent(self):
        folder = self.folder()
        helpers = folder / "helpers"
        helpers.mkdir()
        (helpers / "__init__.py").write_text("from .values import answer\n", encoding="utf-8")
        (helpers / "values.py").write_text("answer = 17\n", encoding="utf-8")
        (folder / "service.py").write_text("from .helpers import answer\n", encoding="utf-8")
        self.approve("alpha")
        tabs.mount_all(self.app)
        tabs.mount_one(self.app, "alpha")
        self.assertEqual(self.client.get("/fixture/alpha").json()["answer"], 17)
        self.assertIs(self.app.state.custom_tab_modules["alpha"], sys.modules["kairos_tabs.alpha.routes"])
        self.assertEqual(len(self.app.state.custom_tab_routes["alpha"]), 1)
        self.assertFalse(list(folder.rglob("__pycache__")))

    def test_fingerprints_include_assets_paths_and_removals(self):
        folder = self.folder()
        assets = folder / "assets"
        assets.mkdir()
        asset = assets / "one.txt"
        asset.write_text("same bytes", encoding="utf-8")
        first = self.approve("alpha")
        self.assertIn("assets/one.txt", first["files"])
        asset.rename(assets / "two.txt")
        self.assertFalse(tabs.user_tab_is_approved("alpha"))
        self.approve("alpha")
        (assets / "two.txt").unlink()
        self.assertFalse(tabs.user_tab_is_approved("alpha"))

    @staticmethod
    def let_go(slug):
        """End a hook a test held on purpose, so its thread does not outlive the test."""
        module = sys.modules.get(f"kairos_tabs.{slug}.hooks")
        if module is not None:
            module.held.set()

    def hook_folder(self, slug="alpha", *, user=True, hooks=None, source=None):
        folder = self.folder(slug, user=user, hooks=hooks or ["start", "stop", "on_message", "calendar_items"])
        (folder / "hooks.py").write_text(source or """from core import tab_api
api = tab_api.for_tab(__package__)
events = []
async def start(): events.append("start")
async def stop(): events.append("stop")
def on_message(source, message): events.append((source, message))
def calendar_items(user, start, end):
    return [{"id": "fixture", "title": user, "start": start, "end": end,
             "source": "tab", "source_label": "Fixture", "toggle_url": "/api/fixture/completed"}]
""", encoding="utf-8")
        if user:
            self.approve(slug)
        return folder

    def test_single_tab_policy_import_and_serve_never_scan_neighbours(self):
        folder = self.folder()
        (folder / "late.py").write_text("answer = 7\n", encoding="utf-8")
        self.folder("beta")
        self.approve("alpha")
        tabs.discover()
        original = tab_folders.fingerprint
        calls = []
        def fingerprint(folder, **kwargs):
            calls.append(Path(folder).name)
            return original(folder, **kwargs)
        with patch.object(tab_folders, "fingerprint", side_effect=fingerprint), \
             patch.object(tabs, "_folder_entries", side_effect=AssertionError("full scan")):
            self.assertEqual(importlib.import_module("kairos_tabs.alpha.late").answer, 7)
            self.assertTrue(tabs.user_tab_is_approved("alpha"))
            self.assertIsNotNone(tabs.folder_file_bytes("alpha", "view.js"))
            (self.users / "alpha" / "__pycache__").mkdir(exist_ok=True)
            self.assertTrue(tabs._folder_allowed(tab_folders._registered["alpha"]))
        self.assertEqual(set(calls), {"alpha"})

    def test_tab_api_confinement_and_one_time_adoption(self):
        self.folder()
        self.approve("alpha")
        tabs.discover()
        with patch.object(tab_api, "DATA_DIR", str(self.root / "data")), patch.object(tab_api, "TAB_DATA_DIR", str(self.root / "data" / "tab-data")):
            api = tab_api.for_tab("kairos_tabs.alpha")
            directory = self.root / "data/tab-data/alpha"
            self.assertFalse(directory.exists())
            self.assertEqual(Path(api.data_dir), directory)
            for name in ("../escape.json", "sub/file.json", "C:\\escape.json", "file:stream", "..", "CON.json"):
                with self.subTest(name=name), self.assertRaises(ValueError):
                    api.write_json(name, {})
            self.assertEqual(api.read_json("missing.json", []), [])
            old = self.root / "data/alpha.json"
            old.write_text('{"kept": 1}', encoding="utf-8")
            api.adopt_data_file("alpha.json")
            self.assertFalse(old.exists())
            self.assertEqual(api.read_json("alpha.json", {}), {"kept": 1})
            old.write_text('{"kept": 2}', encoding="utf-8")
            api.adopt_data_file("alpha.json")
            self.assertTrue(old.exists())
            api.write_json("alpha.json", {"kept": 3})
            self.assertEqual(api.read_json("alpha.json", {}), {"kept": 3})
            with self.assertRaises(ValueError):
                api.adopt_data_file("settings.json")
            with self.assertRaises(ValueError):
                tab_api.for_tab("core")
            with self.assertRaises(ValueError):
                tab_api.for_tab("kairos_tabs.unregistered")

    def test_encryption_is_owned_by_one_tab_and_migration_is_idempotent(self):
        from core import secret_storage
        api = tab_api.TabAPI("alpha", {})
        other = tab_api.TabAPI("beta", {})
        own = api.encrypt("canvas-token")
        self.assertEqual(api.decrypt(own), "canvas-token")
        for token in (secret_storage.encrypt("email-password"), other.encrypt("model-key")):
            with self.assertRaises(ValueError):
                api.decrypt(token)
        with patch.object(tab_api, "DATA_DIR", str(self.root / "data")), patch.object(tab_api, "TAB_DATA_DIR", str(self.root / "data" / "tab-data")):
            old = self.root / "data/alpha.json"
            legacy = secret_storage.encrypt("old-canvas-token")
            old.write_text(json.dumps({"nested": [{"token": legacy}], "plain": "kept"}), encoding="utf-8")
            api.adopt_data_file("alpha.json")
            adopted = api.read_json("alpha.json", {})
            token = adopted["nested"][0]["token"]
            self.assertEqual(api.decrypt(token), "old-canvas-token")
            self.assertNotEqual(token, legacy)
            api.adopt_data_file("alpha.json")
            self.assertEqual(api.read_json("alpha.json", {}), adopted)
            # Simulate data already moved by A2, and a plain token discovered
            # later. Only core adoption can convert it, once per value.
            api.write_json("alpha.json", {"token": legacy, "own": own})
            api.adopt_data_file("alpha.json")
            converted = api.read_json("alpha.json", {})
            self.assertEqual(api.decrypt(converted["token"]), "old-canvas-token")
            self.assertEqual(converted["own"], own)
            api.adopt_data_file("alpha.json")
            self.assertEqual(api.read_json("alpha.json", {}), converted)

    def archive(self, slug="portable", extras=None, **meta):
        manifest = dict(slug=slug, name="Portable", version="1", description="A portable tab", api=1, hooks=[])
        manifest.update(meta)
        files = {f"{slug}/tab.json": json.dumps(manifest),
                 f"{slug}/routes.py": "from fastapi import APIRouter\nrouter = APIRouter()\n",
                 f"{slug}/view.js": "export function render() {}\n"}
        files.update(extras or {})
        output = io.BytesIO()
        with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
            for name, content in files.items(): archive.writestr(name, content)
        return output.getvalue()

    def install_archive(self, content=None, **options):
        from core import tab_install
        with patch.object(tab_install, "DATA_DIR", str(self.root / "data")):
            return self.client.post("/api/system/tabs/install", files={"file": ("portable.kairostab", content or self.archive())}, data=options)

    def test_export_install_roundtrip_stays_unapproved_and_replace_revokes(self):
        folder = self.folder("portable")
        self.approve("portable")
        exported = self.client.get("/api/system/tabs/portable/export")
        self.assertEqual(exported.status_code, 200)
        self.assertIn("portable.kairostab", exported.headers["content-disposition"])
        expected = {p.name: p.read_bytes() for p in folder.iterdir()}
        self.assertEqual(self.install_archive(exported.content).status_code, 400)
        (folder / "obsolete.txt").write_text("remove me", encoding="utf-8")
        self.install_archive(exported.content, replace="true").raise_for_status()
        self.assertEqual({p.name: p.read_bytes() for p in folder.iterdir()}, expected)
        entry = next(e for e in tabs.list_tabs() if e["slug"] == "portable")
        self.assertEqual(entry["status"], "needs_approval")
        self.assertNotIn("portable", self.saved[tabs._FOLDER_APPROVALS_KEY])
        self.assertFalse(tabs.mount_one(self.app, "portable"))
        self.assertEqual(self.client.get("/tab-files/portable/view.js").status_code, 404)

    def test_install_refuses_unsafe_archive_paths_and_special_files(self):
        for name in ("/escape", "../escape", "portable/../escape", "C:/escape", "portable/C:escape", "portable\\escape",
                     "other/file.txt", "portable/CON.txt", "portable/alias.", "portable//file.txt", "portable/__pycache__/x.pyc"):
            with self.subTest(name=name):
                # ZipInfo normalizes the writer's Windows separators. Put a
                # literal backslash into both zip filename records instead.
                content = self.archive(extras={name.replace("\\", "/"): "bad"})
                if "\\" in name:
                    content = content.replace(name.replace("\\", "/").encode(), name.encode())
                self.assertEqual(self.install_archive(content).status_code, 400)
                self.assertFalse((self.users / "portable").exists())
        for mode in (stat.S_IFLNK, stat.S_IFIFO, stat.S_IFSOCK, stat.S_IFCHR, stat.S_IFBLK):
            buffer = io.BytesIO(self.archive())
            with zipfile.ZipFile(buffer, "a") as archive:
                info = zipfile.ZipInfo("portable/special"); info.create_system = 3; info.external_attr = (mode | 0o777) << 16
                archive.writestr(info, "outside")
            self.assertEqual(self.install_archive(buffer.getvalue()).status_code, 400)

    def test_install_limits_metadata_python_and_binary_checks(self):
        from core import tab_install
        for options in ({"api": "1"}, {"reads": []}, {"slug": "wrong"}):
            content = self.archive(**options) if "slug" not in options else self.archive(extras={"portable/tab.json": json.dumps(dict(slug="wrong"))})
            self.assertEqual(self.install_archive(content).status_code, 400)
        for filename, content in (("routes.py", "not python !!!"), ("helper.py", "from core import settings"),
                                  ("helper.py", "import services.email_service"), ("helper.py", "from core.tab_api import complete\nfrom app import app"),
                                  ("bad.pyc", b"compiled"), ("bad.dll", b"MZ"), ("bad.txt", b"\x00binary"), ("bad.unknown", b"\xff\xfe")):
            with self.subTest(file=filename, content=content):
                self.assertEqual(self.install_archive(self.archive(extras={"portable/" + filename: content})).status_code, 400)
        for limit, value in (("MAX_COMPRESSED", 10), ("MAX_UNPACKED", 10), ("MAX_FILES", 2)):
            with patch.object(tab_install, limit, value):
                self.assertEqual(self.install_archive().status_code, 400)
        self.folder("portable", user=False)
        self.assertEqual(self.install_archive(replace="true").status_code, 400)
        self.assertEqual(self.client.get("/api/system/tabs/portable/export").status_code, 400)
        self.assertEqual(self.client.get("/api/system/tabs/missing/export").status_code, 400)

    def test_install_scans_every_file_and_caution_requires_exact_confirmation(self):
        from core import tab_install
        from services import skills_guard
        finding = skills_guard.Finding("fixture", "high", "execution", "extra.unknown", 1, "fixture", "Review this")
        # Unknown extensions and ignore files still get the shared scanner.
        content = self.archive(extras={"portable/extra.unknown": "flag", "portable/.skillignore": "extra.unknown"})
        with patch.object(skills_guard, "scan_file", side_effect=lambda path, *a, **kw: [finding] if path.name == "extra.unknown" else []) as scanner:
            response = self.install_archive(content)
            self.assertEqual(response.status_code, 409)
            detail = response.json()["detail"]
            self.assertTrue(detail["needs_confirmation"])
            self.assertFalse((self.users / "portable").exists())
            self.assertEqual(self.install_archive(content, confirmed="true").status_code, 409)
            self.assertEqual(self.install_archive(content, confirmed="true", expected_fingerprint="wrong").status_code, 409)
            self.install_archive(content, confirmed="true", expected_fingerprint=detail["fingerprint"]).raise_for_status()
            self.assertTrue(all(call.kwargs["force_text"] for call in scanner.call_args_list))
        finding.severity = "critical"
        with patch.object(skills_guard, "scan_file", return_value=[finding]):
            response = self.install_archive(content, replace="true", confirmed="true", expected_fingerprint=detail["fingerprint"])
            self.assertEqual(response.status_code, 409)
            self.assertFalse(response.json()["detail"]["needs_confirmation"])

    def test_github_install_uses_contents_api_and_refuses_links_and_other_hosts(self):
        from core import tab_install
        meta = dict(slug="portable", name="Portable", version="1", description="", api=1, hooks=[])
        sources = {"tab.json": json.dumps(meta).encode(), "routes.py": b"from fastapi import APIRouter\nrouter = APIRouter()\n", "nested/helper.py": b"from core import tab_api\n"}
        folder = "plugins/portable"
        def network(url):
            from urllib.parse import urlsplit, unquote, parse_qs
            parsed = urlsplit(url)
            self.assertEqual(parsed.netloc, "api.github.com")
            self.assertEqual(parse_qs(parsed.query), {"ref": ["main"]})
            path = unquote(parsed.path).split("/contents/", 1)[1]
            if path == folder:
                return [{"name": n, "path": path + "/" + n, "type": "dir" if n == "nested" else "file", "size": 1} for n in ("tab.json", "routes.py", "nested")]
            if path == folder + "/nested":
                return [{"name": "helper.py", "path": path + "/helper.py", "type": "file", "size": 1}]
            data = sources[path[len(folder) + 1:]]
            return {"type": "file", "encoding": "base64", "size": len(data), "content": base64.b64encode(data).decode()}
        with patch.object(tab_install, "_github_json", side_effect=network), patch.object(tab_install, "DATA_DIR", str(self.root / "data")):
            response = self.client.post("/api/system/tabs/install", json={"github_url": "https://github.com/owner/repo/tree/main/plugins/portable"})
            response.raise_for_status()
            self.assertEqual(response.json()["status"], "needs_approval")
        for url in ("https://evil.com/a/b/tree/main/portable", "http://github.com/a/b/tree/main/portable", "https://github.com/a/b/blob/main/portable", "https://github.com/a/b/tree/main/../portable", "https://github.com:443/a/b/tree/main/portable"):
            with patch.object(tab_install, "_github_json") as forbidden_network:
                with self.assertRaises(ValueError): tab_install.github_archive(url)
                forbidden_network.assert_not_called()
        for kind in ("symlink", "submodule"):
            with patch.object(tab_install, "_github_json", return_value=[{"name": "escape", "path": folder + "/escape", "type": kind}]):
                with self.assertRaises(ValueError): tab_install.github_archive("https://github.com/owner/repo/tree/main/plugins/portable")
        # Branches containing slashes still use the same bounded API path.
        import httpx
        request = httpx.Request("GET", "https://api.github.com/contents")
        missing = httpx.HTTPStatusError("Not found", request=request, response=httpx.Response(404, request=request))
        calls = []
        def slash_ref(url):
            calls.append(url)
            if "ref=feature%2Ftabs" not in url:
                raise missing
            return network(url.replace("ref=feature%2Ftabs", "ref=main"))
        with patch.object(tab_install, "_github_json", side_effect=slash_ref):
            content = tab_install.github_archive("https://github.com/owner/repo/tree/feature/tabs/plugins/portable")
            self.assertTrue(content)
            self.assertIn("ref=feature%2Ftabs", calls[1])

    def test_non_admin_cannot_install_export_approve_or_enable(self):
        from fastapi import HTTPException
        def denied(): raise HTTPException(status_code=403, detail="Admin required")
        self.app.dependency_overrides[require_admin] = denied
        for method, url, options in (
            ("post", "/api/system/tabs/install", {"json": {"github_url": "https://github.com/o/r/tree/main/tab"}}),
            ("get", "/api/system/tabs/alpha/export", {}),
            ("post", "/api/system/custom-tabs/alpha/approve", {"json": {"fingerprint": "hash"}}),
            ("post", "/api/system/tab-templates/alpha", {"json": {"enabled": True}})):
            self.assertEqual(getattr(self.client, method)(url, **options).status_code, 403)

    def test_tab_api_rejects_linked_data(self):
        self.folder()
        self.approve("alpha")
        tabs.discover()
        with patch.object(tab_api, "DATA_DIR", str(self.root / "data")), patch.object(tab_api, "TAB_DATA_DIR", str(self.root / "data" / "tab-data")):
            api = tab_api.for_tab("kairos_tabs.alpha")
            api.write_json("test.json", {})
            target = Path(api.data_dir) / "test.json"
            with patch.object(tab_folders, "is_link", side_effect=lambda p: Path(p) == target):
                with self.assertRaises(ValueError):
                    api.read_json("test.json", {})
            parent = self.root / "data/tab-data"
            with patch.object(tab_folders, "is_link", side_effect=lambda p: Path(p) == parent):
                with self.assertRaises(ValueError):
                    api.write_json("test.json", {})

    def test_mailbox_exposes_only_read_only_operations(self):
        from unittest.mock import MagicMock
        from services.email_service import email_service
        box = MagicMock()
        box.__enter__.return_value = box
        box.select.return_value = ("OK", [])
        account = {"imap_host": "mail", "imap_port": 993, "email": "person@test", "password_encrypted": "opaque"}
        with patch.object(email_service, "get_account", return_value=account), \
             patch.object(tab_api.imaplib, "IMAP4_SSL", return_value=box), \
             patch.object(tab_api.secret_storage, "decrypt", return_value="password"):
            with tab_api.open_mailbox("id", "INBOX") as mailbox:
                box.select.assert_called_once_with('"INBOX"', readonly=True)
                mailbox.uid("search", None, "ALL")
                mailbox.uid("fetch", b"1", "(RFC822.SIZE BODY.PEEK[])")
                mailbox.uid("fetch", b"1", "(BODY.PEEK[]<0.1000000>)")
                box.uid.assert_called_with("fetch", b"1", "(BODY.PEEK[]<0.1000000>)")
                mailbox.response("UIDVALIDITY")
                for command, args in (("store", (b"1", "+FLAGS", "\\Seen")),
                        ("fetch", (b"1", "(BODY[])")), ("fetch", (b"1", "(RFC822)")),
                        ("fetch", (b"1", "(BODY.PEEK[] FLAGS)")),
                        ("fetch", (b"1", "(BODY[]<0.1000000>)")),
                        ("fetch", (b"1", "(BODY.PEEK[]<0.1000001>)")),
                        ("fetch", (b"1", "(BODY.PEEK[]<0.0>)")),
                        ("fetch", (b"1", "(BODY.PEEK[]<1.1000000>)"))):
                    with self.assertRaises(ValueError):
                        mailbox.uid(command, *args)
                with self.assertRaises(ValueError):
                    mailbox.uid("search", None, "ALL\r\nCREATE mailbox")
                with self.assertRaises(ValueError):
                    mailbox.response("PASSWORD")
                self.assertFalse(hasattr(mailbox, "login"))
                self.assertFalse(hasattr(mailbox, "select"))
                self.assertFalse(hasattr(mailbox, "password"))
            box.__exit__.assert_called_once()

    def test_codex_and_antigravity_complete_as_plain_text_with_their_tools_off(self):
        """Their locks: scripts/test_know_how_learner.py and scripts/test_antigravity_frames.py."""
        from core import antigravity_frames, codex_frames, model_endpoints
        seen = []
        async def codex(endpoint, model, prompt, folder, effort=None):
            seen.append((model, prompt, os.listdir(folder)))
            return "answer", {"input_tokens": 2, "output_tokens": 1}
        async def antigravity(model, prompt, effort=None):
            seen.append((model, prompt, []))
            return "answer", {}
        with patch.object(codex_frames, "answer", codex), patch.object(antigravity_frames, "answer", antigravity), \
             patch("core.providers.openai_compatible.run_turn", new_callable=AsyncMock) as provider:
            for kind in ("codex_cli", "antigravity_cli"):
                with patch.object(model_endpoints, "get_endpoint", return_value={"id": "m", "kind": kind, "model": "own"}):
                    self.assertEqual(asyncio.run(tab_api.complete("m", "RULES", "WORK")), "answer")
                    self.assertEqual(asyncio.run(tab_api.complete("m", "RULES", "WORK", model="picked")), "answer")
                    with self.assertRaises(ValueError):
                        asyncio.run(tab_api.complete("m", "RULES", "WORK", model="--sandbox"))
            provider.assert_not_called()
        self.assertEqual(seen, [(model, "RULES\n\nWORK", []) for _ in range(2) for model in ("own", "picked")])

    def test_antigravity_reads_nothing_for_a_tab_where_it_would_keep_a_copy(self):
        from core import antigravity_frames, model_endpoints
        with patch.object(antigravity_frames, "answer", side_effect=AssertionError("asked")), \
             patch.object(antigravity_frames, "keeps_to_itself", return_value=False), \
             patch.object(model_endpoints, "get_endpoint", return_value={"id": "m", "kind": "antigravity_cli", "model": ""}):
            with self.assertRaisesRegex(ValueError, "keep a copy"):
                asyncio.run(tab_api.complete("m", "RULES", "WORK"))
        with patch.object(antigravity_frames, "keeps_to_itself", return_value=True):
            self.assertEqual(tab_api.left_out("antigravity_cli"), "")

    def test_complete_records_tool_free_usage(self):
        from core import model_endpoints
        async def reply(*args, **kwargs):
            kwargs["on_usage"]({"input_tokens": 2, "output_tokens": 1})
            return "answer"
        with patch.object(model_endpoints, "get_endpoint", return_value={"kind": "local"}), \
             patch.object(model_endpoints, "resolve_runtime", return_value=("http://test", "model", "key", 8192)), \
             patch("core.providers.openai_compatible.run_turn", new=AsyncMock(side_effect=reply)) as provider, \
             patch.object(tab_api.token_usage, "record_usage") as usage:
            self.assertEqual(asyncio.run(tab_api.complete("local", "system", "prompt")), "answer")
            self.assertIsNone(provider.call_args.kwargs["tools"])
            self.assertIsNone(provider.call_args.kwargs["tool_executor"])
            usage.assert_called_once_with("local", {"input_tokens": 2, "output_tokens": 1})

    def test_adoption_cannot_take_an_app_credentials_store(self):
        self.folder("model_endpoints")
        self.approve("model_endpoints")
        tabs.discover()
        api = tab_api.for_tab("kairos_tabs.model_endpoints")
        with self.assertRaises(ValueError):
            api.adopt_data_file("model_endpoints.json")

    def test_complete_enforces_its_timeout(self):
        async def wait(*args, **kwargs):
            await asyncio.sleep(10)
        with patch.object(tab_api.model_endpoints, "get_endpoint", return_value={"kind": "local"}), \
             patch.object(tab_api.model_endpoints, "resolve_runtime", return_value=("http://test", "model", None, 8192)), \
             patch("core.providers.openai_compatible.run_turn", new=wait):
            with self.assertRaises(TimeoutError):
                asyncio.run(tab_api.complete("local", "system", "prompt", timeout=.02))

    def test_model_and_email_metadata_never_include_credentials(self):
        with patch.object(tab_api.model_endpoints, "list_endpoints", return_value=[{
                "id": "m", "name": "Model", "kind": "api", "model": "test", "api_key": "secret"}]):
            self.assertEqual(tab_api.list_models(), [{"id": "m", "name": "Model", "kind": "api", "model": "test"}])
        with patch("services.email_service.email_service.list_accounts", return_value=[{
                "id": "e", "email": "a@test", "name": "Work", "password_encrypted": "secret"}]):
            self.assertEqual(tab_api.email_accounts(), [{"id": "e", "email": "a@test", "name": "Work"}])

    def test_hooks_only_run_for_on_tabs_that_declare_them(self):
        self.hook_folder()
        self.hook_folder("beta", user=False)
        self.hook_folder("gamma", hooks=["calendar_items"])
        tabs.discover()
        async def run():
            await tab_hooks.reconcile()
            alpha = sys.modules["kairos_tabs.alpha.hooks"]
            gamma = sys.modules["kairos_tabs.gamma.hooks"]
            self.assertEqual(alpha.events, ["start"])
            self.assertEqual(gamma.events, [])
            self.assertNotIn("kairos_tabs.beta", sys.modules)
            result = await tab_hooks.calendar_items("owner", "first", "last")
            self.assertEqual(len(result), 2)
            tab_hooks.emit_message({"kind": "connector", "connection_id": "id"}, {"message_id": "1"})
            end = time.monotonic() + 20
            while len(alpha.events) < 2 and time.monotonic() < end:
                await asyncio.sleep(.05)
            await asyncio.sleep(.1)
            self.assertEqual(len(alpha.events), 2)
            self.assertEqual(gamma.events, [])
            # Edits revoke hook access without requiring another discovery pass.
            (self.users / "alpha/view.js").write_text("changed", encoding="utf-8")
            self.assertEqual(len(await tab_hooks.calendar_items("owner", "first", "last")), 1)
            await tab_hooks.reconcile()
            self.assertEqual(alpha.events[-1], "stop")
            await tab_hooks.stop_all()
        asyncio.run(run())

    def test_home_cards_api_scopes_namespaces_and_retains_other_valid_cards(self):
        source = '''def home_cards(user):
    return [{"id": "bad", "title": "bad", "kind": "html"},
            {"id": "count", "title": user, "kind": "stat", "value": 3, "label": "open",
             "slug": "other", "tab_name": "other", "url": "https://example.test"}]
'''
        self.hook_folder(source=source, hooks=["home_cards"])
        tabs.discover()
        response = self.client.get("/api/home/tab-cards")
        response.raise_for_status()
        self.assertEqual(response.json(), {"cards": [{"id": "tab:alpha:count", "title": "reviewer",
            "kind": "stat", "value": 3, "label": "open", "slug": "alpha", "tab_name": "Alpha", "tab_icon": "<svg/>", "shipped": False}]})
        from fastapi import HTTPException
        def denied(): raise HTTPException(401, "Sign in")
        self.app.dependency_overrides[require_user] = denied
        self.assertEqual(self.client.get("/api/home/tab-cards").status_code, 401)

    def test_home_cards_figures_tiles_and_size_are_plain_validated_data(self):
        """The New chat board draws five kinds from data alone; markup, wrong shapes and unknown tones are dropped."""
        source = '''def home_cards(user):
    return [{"id": "fig", "title": "Figures", "kind": "figures", "size": "m",
             "figures": [{"value": 14, "label": "applied"}, {"value": "1", "label": "<b>offer</b>", "tone": "ok"}]},
            {"id": "tiles", "title": "Tiles", "kind": "tiles", "tiles": [{"title": "Short <i>1</i>", "badge": "Review", "tone": "warn"}], "detail": "1 video"},
            {"id": "toomany", "title": "Dropped by the two-card limit", "kind": "stat", "value": 1, "label": "x"}]
'''
        self.hook_folder(source=source, hooks=["home_cards"])
        tabs.discover()
        cards = self.client.get("/api/home/tab-cards").json()["cards"]
        self.assertEqual([c["id"] for c in cards], ["tab:alpha:fig", "tab:alpha:tiles"])
        self.assertEqual(cards[0]["size"], "m")
        self.assertEqual(cards[0]["figures"][1], {"value": "1", "label": "offer", "tone": "ok"}, "tags are stripped")
        self.assertEqual(cards[1]["tiles"][0]["title"], "Short 1")
        self.assertNotIn("size", cards[1])
        self.assertIs(cards[0]["shipped"], False)

    def test_home_card_shapes_that_must_be_refused(self):
        from core.home_cards import validate_card
        base = {"id": "x", "title": "T"}
        bad = [{**base, "kind": "figures", "figures": []}, {**base, "kind": "figures", "figures": [{"value": 1}]},
               {**base, "kind": "figures", "figures": [{"value": 1, "label": "a", "tone": "loud"}]},
               {**base, "kind": "figures", "figures": [{"value": 1, "label": "a"}] * 5},
               {**base, "kind": "tiles", "tiles": [{"title": "a"}] * 5}, {**base, "kind": "tiles", "tiles": "no"},
               {**base, "kind": "tiles", "tiles": [{"title": ""}]}, {**base, "kind": "stat", "value": 1, "label": "a", "size": "xl"},
               {**base, "kind": "list", "rows": [], "size": 2}, {**base, "kind": "figures", "figures": [{"value": float("nan"), "label": "a"}]}]
        for raw in bad:
            with self.assertRaises(ValueError, msg=str(raw)):
                validate_card(raw)
        self.assertEqual(validate_card({**base, "kind": "tiles", "tiles": []})["tiles"], [], "an empty tile list is allowed")

    def test_job_tracker_fixture_tab_offers_a_home_card_that_is_off_until_added(self):
        """scripts/fixtures/tabs/job_tracker: the example of a tab the person built, with a Home card."""
        import shutil
        source = Path(__file__).resolve().parent / "fixtures" / "tabs" / "job_tracker"
        shutil.copytree(source, self.users / "job_tracker")
        self.approve("job_tracker")
        tabs.discover()
        self.assertEqual(self.client.get("/api/home/tab-cards").json(), {"cards": []}, "no roles, no card")
        from core import tab_api
        entry = tab_folders._registered["job_tracker"]
        data_dir = Path(tab_api.TabAPI("job_tracker", entry).data_dir)
        data_dir.mkdir(parents=True, exist_ok=True)
        (data_dir / "roles.json").write_text(json.dumps({"reviewer": [{"stage": "applied"}] * 11 + [{"stage": "interview"}] * 3 + [{"stage": "offer"}]}), encoding="utf-8")
        card = self.client.get("/api/home/tab-cards").json()["cards"][0]
        self.assertEqual((card["id"], card["kind"], card["shipped"], card["tab_name"]), ("tab:job_tracker:pipeline", "figures", False, "Job Tracker"))
        self.assertEqual([(f["value"], f["label"]) for f in card["figures"]], [(15, "applied"), (3, "interviews"), (1, "offer")])

    def test_studio_card_lists_the_latest_videos_and_what_is_rendering(self):
        from unittest import mock
        from core import tab_api
        studio = Path(__file__).resolve().parents[1] / "tabs" / "studio" / "hooks.py"
        self.hook_folder(source=studio.read_text(encoding="utf-8"), hooks=["home_cards"])
        tabs.discover()
        videos = [{"id": f"{n:012x}", "title": f"Video {n}", "beats": n + 3, "updated": n} for n in range(6)]
        with mock.patch.object(tab_api, "video_projects", return_value=[]):
            self.assertEqual(self.client.get("/api/home/tab-cards").json(), {"cards": []}, "no videos, no card")
        with mock.patch.object(tab_api, "video_projects", return_value=videos),                 mock.patch.object(tab_api, "video_render_jobs", return_value=[{"video_id": videos[1]["id"], "status": "narrating"}]):
            card = self.client.get("/api/home/tab-cards").json()["cards"][0]
        self.assertEqual((card["kind"], card["size"], card["title"]), ("tiles", "m", "Studio"))
        self.assertEqual(len(card["tiles"]), 4, "the latest four")
        self.assertEqual((card["tiles"][1]["badge"], card["tiles"][1]["tone"]), ("Rendering", "ok"))
        self.assertEqual(card["tiles"][0]["badge"], "3 beats")
        self.assertEqual(card["detail"], "6 videos · 1 rendering")

    def test_a_shipped_tab_card_says_so(self):
        from core.home_cards import validate_cards
        import logging
        entry = {"slug": "x", "kind": "prebuilt", "_metadata": {"name": "X"}}
        card = validate_cards([{"id": "a", "title": "A", "kind": "stat", "value": 1, "label": "l"}], entry, logging.getLogger("t"))[0]
        self.assertIs(card["shipped"], True)
        entry["kind"] = "user"
        self.assertIs(validate_cards([{"id": "a", "title": "A", "kind": "stat", "value": 1, "label": "l"}], entry, logging.getLogger("t"))[0]["shipped"], False)

    def test_home_cards_skip_off_undeclared_unapproved_and_revoked_tabs(self):
        source = 'def home_cards(user): return [{"id":"count", "title":user, "kind":"stat", "value":1, "label":"open"}]'
        self.hook_folder(source=source, hooks=["home_cards"])
        self.hook_folder("beta", user=False, source=source, hooks=["home_cards"])
        self.hook_folder("gamma", source=source, hooks=["calendar_items"])
        self.folder("pending", hooks=["home_cards"])
        tabs.discover()
        self.assertEqual(len(asyncio.run(tab_hooks.home_cards("owner"))), 1)
        self.assertNotIn("kairos_tabs.pending.hooks", sys.modules)
        self.assertNotIn("kairos_tabs.beta.hooks", sys.modules)
        self.saved[tabs._FOLDER_APPROVALS_KEY].pop("alpha")
        self.assertEqual(asyncio.run(tab_hooks.home_cards("owner")), [])
        self.approve("alpha")
        tabs.set_user_tab_enabled("alpha", False)
        self.assertEqual(asyncio.run(tab_hooks.home_cards("owner")), [])
        tabs.set_user_tab_enabled("alpha", True)
        tabs.discover()
        self.assertEqual(len(asyncio.run(tab_hooks.home_cards("owner"))), 1)

    def test_home_cards_timeout_failure_and_logs_never_include_content(self):
        # The slow hook is held far longer than the limit below, so a wait for it can't be mistaken for a busy PC.
        self.hook_folder(source="import threading\nheld = threading.Event()\ndef home_cards(user): held.wait(60); return []", hooks=["home_cards"])
        self.addCleanup(self.let_go, "alpha")
        self.hook_folder("beta", source="def home_cards(user): raise ValueError('private follow-up')", hooks=["home_cards"])
        self.hook_folder("gamma", source='def home_cards(user): return [{"id":"ok", "kind":"list", "title":"Good", "rows":[]}]', hooks=["home_cards"])
        tabs.discover()
        with patch.object(tab_hooks, "TIMEOUT", 3), self.assertLogs("core.tab_hooks", level="WARNING") as logs:
            before = time.monotonic()
            cards = asyncio.run(tab_hooks.home_cards("owner"))
            self.assertLess(time.monotonic() - before, 30)
        self.assertEqual([c["id"] for c in cards], ["tab:gamma:ok"])
        self.assertIn("category=timeout", " ".join(logs.output))
        self.assertIn("category=exception", " ".join(logs.output))
        self.assertNotIn("private follow-up", " ".join(logs.output))

    def test_home_cards_turned_off_during_hook_are_not_returned(self):
        self.hook_folder(source='async def home_cards(user):\n    return [{"id":"ok", "kind":"list", "title":"Good", "rows":[]}]', hooks=["home_cards"])
        tabs.discover()
        original = tab_hooks._declared
        async def turn_off(entry, name, *args):
            result = await original(entry, name, *args)
            tabs.set_user_tab_enabled("alpha", False)
            return result
        with patch.object(tab_hooks, "_declared", side_effect=turn_off):
            self.assertEqual(asyncio.run(tab_hooks.home_cards("owner")), [])

    def test_hook_exception_and_timeout_isolation_without_reply_delay(self):
        source = """import asyncio, threading
held = threading.Event()
async def on_message(source, message):
    await asyncio.sleep(60)
def calendar_items(user, start, end):
    held.wait(60)
    return []
"""
        self.addCleanup(self.let_go, "alpha")
        self.hook_folder(source=source, hooks=["on_message", "calendar_items"])
        self.hook_folder("beta", source="def calendar_items(*args): raise ValueError('broken')", hooks=["calendar_items"])
        self.hook_folder("gamma")
        tabs.discover()
        async def run():
            with patch.object(tab_hooks, "TIMEOUT", 3), self.assertLogs("core.tab_hooks", level="WARNING") as logs:
                before = time.monotonic()
                tab_hooks.emit_message({"kind": "connector", "connection_id": "id"}, {"text": "hi"})
                self.assertLess(time.monotonic() - before, 1)
                result = await tab_hooks.calendar_items("owner", "first", "last")
                self.assertEqual(len(result), 1)
                self.assertLess(time.monotonic() - before, 30)
                while not any("on_message exceeded" in line for line in logs.output) and time.monotonic() - before < 40:
                    await asyncio.sleep(.05)
            self.assertTrue(any("on_message exceeded" in line for line in logs.output))
            self.assertTrue(any("exceeded" in line for line in logs.output))
            self.assertTrue(any("failed" in line for line in logs.output))
        asyncio.run(run())

    def test_missing_and_exit_hooks_cannot_break_lifecycle_or_calendar(self):
        self.hook_folder(source="def calendar_items(*args): raise SystemExit('tab exit')")
        self.hook_folder("beta")
        tabs.discover()
        async def run():
            with self.assertLogs("core.tab_hooks", level="ERROR"):
                await tab_hooks.reconcile()
                items = await tab_hooks.calendar_items("user", "first", "last")
                self.assertEqual(len(items), 1)
                await tab_hooks.stop_all()
        asyncio.run(run())

    def test_lifecycle_enable_disable_reenable_approval_and_delete(self):
        self.hook_folder(user=False)
        self.folder("beta")
        self.client.post("/api/system/tab-templates/alpha", json={"enabled": True}).raise_for_status()
        old = sys.modules["kairos_tabs.alpha.hooks"]
        service = sys.modules["kairos_tabs.alpha.service"]
        service.answer = 99
        self.assertEqual(old.events, ["start"])
        self.client.post("/api/system/tab-templates/alpha", json={"enabled": False}).raise_for_status()
        self.assertEqual(old.events, ["start", "stop"])
        self.assertEqual(self.client.get("/fixture/alpha").status_code, 409)
        self.client.post("/api/system/tab-templates/alpha", json={"enabled": True}).raise_for_status()
        current = sys.modules["kairos_tabs.alpha.hooks"]
        self.assertIs(old, current)
        self.assertEqual(current.events, ["start", "stop", "start"])
        self.assertIs(sys.modules["kairos_tabs.alpha.service"], service)
        self.assertEqual(self.client.get("/fixture/alpha").json(), {"answer": 99})
        folder = self.users / "beta"
        (folder / "hooks.py").write_text((self.prebuilt / "alpha/hooks.py").read_text(), encoding="utf-8")
        meta = json.loads((folder / "tab.json").read_text())
        meta["hooks"] = ["start", "stop"]
        (folder / "tab.json").write_text(json.dumps(meta), encoding="utf-8")
        pending = next(e for e in tabs.pending_approvals() if e["id"] == "beta")
        self.client.post("/api/system/custom-tabs/beta/approve", json={"fingerprint": pending["fingerprint"]}).raise_for_status()
        beta = sys.modules["kairos_tabs.beta.hooks"]
        self.assertEqual(beta.events, ["start"])
        self.assertEqual(self.client.get("/fixture/beta").status_code, 200)
        self.client.delete("/api/system/custom-tabs/beta").raise_for_status()
        self.assertEqual(beta.events, ["start", "stop"])
        self.assertEqual(self.client.get("/fixture/beta").status_code, 409)

    def test_calendar_merges_tab_items_and_owned_toggle(self):
        from routes import calendar_routes
        with patch.object(tabs, "PREBUILT_TABS_DIR", str(REPO / "tabs")):
            tabs.set_template_enabled("crm", True)
            tabs.mount_one(self.app, "crm")
            self.app.include_router(calendar_routes.router)
            route = sys.modules["kairos_tabs.crm.routes"]
            task = route.crm_service.create_task("reviewer", {"title": "Calendar follow-up", "due_date": "2026-10-09"})
            with patch.object(calendar_routes.calendar_service, "list_range", return_value=[{"id": "base"}]):
                response = self.client.get("/api/calendar/events", params={"start": "2026-10-09T00:00:00Z", "end": "2026-10-10T00:00:00Z"})
            response.raise_for_status()
            items = response.json()
            self.assertEqual(items[0]["id"], "base")
            item = next(i for i in items if i.get("id") == task["id"])
            self.assertEqual(item["source"], "tab")
            self.assertEqual(item["source_label"], "From CRM")
            self.client.patch(item["toggle_url"], json={"completed": True}).raise_for_status()
            self.assertEqual(route.crm_service.task("reviewer", task["id"])["status"], "done")
            self.client.patch(item["toggle_url"], json={"completed": False}).raise_for_status()
            self.assertEqual(route.crm_service.task("reviewer", task["id"])["status"], "active")
            self.app.dependency_overrides[require_user] = lambda: "other"
            self.assertEqual(self.client.patch(item["toggle_url"], json={"completed": True}).status_code, 404)

    def test_school_sync_starts_and_stops_and_preserves_chats_and_tokens(self):
        from core import sync_engine
        with patch.object(tabs, "PREBUILT_TABS_DIR", str(REPO / "tabs")):
            self.client.post("/api/system/tab-templates/school", json={"enabled": True}).raise_for_status()
            self.assertIn("School (Canvas)", sync_engine.list_providers())
            route = sys.modules["kairos_tabs.school.routes"]
            settings = self.client.put("/api/tab-school/settings", json={"canvas_api_token": "test-token"})
            self.assertTrue(settings.json()["canvas_api_token_configured"])
            stored = route.school_service._data["settings"]["canvas_api_token_encrypted"]
            self.assertNotEqual(stored, "test-token")
            self.assertEqual(route.api.decrypt(stored), "test-token")
            first = self.client.get("/api/tab-school/courses/session", params={"course": "CS/405"}).json()
            self.assertEqual(first, self.client.get("/api/tab-school/courses/session", params={"course": "CS/405"}).json())
            self.client.post("/api/system/tab-templates/school", json={"enabled": False}).raise_for_status()
            self.assertNotIn("School (Canvas)", sync_engine.list_providers())
            self.assertEqual(self.client.get("/api/tab-school/courses").status_code, 409)

    def test_school_adopts_app_key_token_and_syncs_with_scoped_token(self):
        from core import secret_storage
        data = self.root / "data"
        old = data / "school.json"
        old.write_text(json.dumps({"settings": {"canvas_base_url": "https://canvas.example",
            "canvas_api_token_encrypted": secret_storage.encrypt("legacy-canvas")}}), encoding="utf-8")
        with patch.object(tabs, "PREBUILT_TABS_DIR", str(REPO / "tabs")), patch.object(tab_api, "DATA_DIR", str(data)), patch.object(tab_api, "TAB_DATA_DIR", str(Path(data) / "tab-data")):
            self.client.post("/api/system/tab-templates/school", json={"enabled": True}).raise_for_status()
            service = sys.modules["kairos_tabs.school.service"]
            stored = service.school_service._data["settings"]["canvas_api_token_encrypted"]
            self.assertFalse(old.exists())
            self.assertEqual(service.api.decrypt(stored), "legacy-canvas")
            with patch.object(service, "_sync_from_api", new_callable=AsyncMock, return_value=[]) as sync:
                asyncio.run(service.school_service.sync())
                sync.assert_awaited_once_with("https://canvas.example", "legacy-canvas")
            service.api.adopt_data_file("school.json")
            self.assertEqual(service.api.read_json("school.json", {})["settings"]["canvas_api_token_encrypted"], stored)

    def test_folder_tab_source_write_roots_and_file_tools_stay_in_data(self):
        from core import codex_brain, memory_tools, own_files
        self.folder()
        config = self.root / "codex"
        config.mkdir()
        (config / "config.toml").write_text('sandbox_workspace_write.writable_roots = ["retained-root"]\n', encoding="utf-8")
        with patch.object(codex_brain, "USER_TABS_DIR", str(self.users)), patch.dict(os.environ, {"CODEX_HOME": str(config)}):
            self.assertEqual(json.loads(codex_brain._writable_roots_override()), ["retained-root", str(self.users)])
        kind = lambda path: own_files.place("Write", {"file_path": str(path)}, cwd=str(self.root)).kind
        self.assertEqual(kind(self.users / "alpha/routes.py"), own_files.TAB)
        self.assertNotEqual(kind(self.root / "data/settings.json"), own_files.TAB)
        self.assertEqual(memory_tools._resolve_repo_path("custom-tabs/alpha/routes.py"), str(self.users / "alpha/routes.py"))
        self.assertIn("alpha/", memory_tools.list_repo_directory("custom-tabs"))
        for name in ("custom-tabs/alpha/../../settings.json", "custom-tabs/../settings.json", "custom-tabs/alpha/../beta/routes.py"):
            with self.assertRaises(ValueError): memory_tools._resolve_repo_path(name)


class HomeCardValidationTests(unittest.TestCase):
    def validate(self, cards):
        from core.home_cards import validate_cards
        entry = {"slug": "fixture", "_metadata": {"name": "Fixture", "icon_svg": "<svg/>"}}
        return validate_cards(cards, entry, tab_hooks.logger)

    def stat(self, **fields):
        return {"id": "count", "title": "Count", "kind": "stat", "value": 1, "label": "Open", **fields}

    def test_plain_text_and_unknown_fields(self):
        card = self.validate([self.stat(title="<b>Count</b>\x00\n", label="Open\u202e", value="<i>3</i>", detail="A &amp; B", url="https://evil")])[0]
        self.assertEqual((card["title"], card["label"], card["value"], card["detail"]), ("Count", "Open", "3", "A & B"))
        self.assertNotIn("url", card)
        rows = self.validate([{"id": "rows", "title": "Rows", "kind": "list", "rows": [{"title": "<b>Hi</b>", "meta": "A\x01B", "badge": "<i>Review</i>", "tone": "warn"}], "empty_text": "<p>Empty</p>"}])[0]
        self.assertEqual(rows["rows"][0], {"title": "Hi", "meta": "AB", "badge": "Review", "tone": "warn"})
        self.assertEqual(rows["empty_text"], "Empty")
        malformed = self.validate([self.stat(title="<![broken]>Count")])[0]
        self.assertEqual(malformed["title"], "Count")

    def test_invalid_individual_cards_do_not_discard_good_cards_and_limit_is_two(self):
        cards = self.validate([self.stat(kind="unknown"), self.stat(id="first"), self.stat(id="first"),
                               self.stat(id="../escape"), self.stat(id="second"), self.stat(id="third")])
        self.assertEqual([c["id"] for c in cards], ["tab:fixture:first", "tab:fixture:second"])
        self.assertEqual(self.validate({"cards": []}), [])

    def test_text_limits_types_and_empty_required_fields(self):
        for field, limit in (("title", 40), ("label", 40), ("detail", 80), ("value", 12)):
            with self.subTest(field=field):
                self.assertEqual(len(self.validate([self.stat(**{field: "x" * limit})])), 1)
                self.assertEqual(self.validate([self.stat(**{field: "x" * (limit + 1)})]), [])
                self.assertEqual(self.validate([self.stat(**{field: []})]), [])
        for field in ("title", "label", "value"):
            self.assertEqual(self.validate([self.stat(**{field: "<b></b>"})]), [])

    def test_list_limits_optional_fields_and_tones(self):
        base = {"id": "rows", "title": "Rows", "kind": "list", "rows": []}
        self.assertEqual(len(self.validate([base])), 1)
        self.assertEqual(len(self.validate([{**base, "rows": [{"title": "Row"}] * 5}])), 1)
        self.assertEqual(self.validate([{**base, "rows": [{"title": "Row"}] * 6}]), [])
        for key, limit in (("title", 80), ("meta", 80), ("badge", 20)):
            self.assertEqual(len(self.validate([{**base, "rows": [{"title": "Row", key: "x" * limit}]}])), 1)
            self.assertEqual(self.validate([{**base, "rows": [{"title": "Row", key: "x" * (limit + 1)}]}]), [])
        for tone in ("default", "warn", "danger", "ok"):
            self.assertEqual(len(self.validate([{**base, "rows": [{"title": "Row", "tone": tone}]}])), 1)
        for rows in (None, "rows", [None], [{"title": "Row", "tone": "bad"}]):
            self.assertEqual(self.validate([{**base, "rows": rows}]), [])
        self.assertEqual(self.validate([{**base, "empty_text": "x" * 81}]), [])

    def test_stat_and_progress_invalid_numbers(self):
        base = self.stat(kind="progress", value=1, total=2)
        self.assertEqual(len(self.validate([base])), 1)
        self.assertEqual(len(self.validate([{**base, "value": 0}])), 1)
        self.assertEqual(len(self.validate([{**base, "value": 3}])), 1)
        for number in (float("nan"), float("inf"), float("-inf"), True, None, {}, 10**1000):
            self.assertEqual(self.validate([self.stat(value=number)]), [])
            for key in ("value", "total"):
                self.assertEqual(self.validate([{**base, key: number}]), [])
        for fields in ({"total": 0}, {"total": -1}, {"value": -1}, {"value": "1"}):
            self.assertEqual(self.validate([{**base, **fields}]), [])
        self.assertEqual(len(self.validate([self.stat(value=-1)])), 1)


class TabWorkTests(unittest.TestCase):
    """tab_api pieces for working on records: email replies and chats that
    carry outside text (2026-10-08)."""

    def send(self, *args, admin=True, **kwargs):
        sent = []
        accounts = [{"id": "acct", "email": "me@example.com", "name": "Me"}]
        from services.email_service import email_service
        with patch.object(tab_api, "is_admin", return_value=admin), \
             patch.object(tab_api, "email_accounts", return_value=accounts), \
             patch.object(email_service, "send_message", lambda *a, **k: sent.append((a, k))):
            tab_api.send_email(*args, **kwargs)
        return sent

    def test_send_email_is_admin_only_and_threads_the_reply(self):
        sent = self.send("alice", "acct", "bob@example.com", "Re: Proposal", "Thanks", in_reply_to="<m1@example.com>")
        self.assertEqual(sent, [(("acct", "bob@example.com", "Re: Proposal", "Thanks"), {"in_reply_to": "<m1@example.com>"})])
        with self.assertRaises(PermissionError):
            self.send("bob", "acct", "bob@example.com", "Hi", "Body", admin=False)

    def test_send_email_refuses_header_injection_and_odd_recipients(self):
        for to, subject, reply in (("bob@example.com\nBcc: x@example.com", "Hi", None),
                                   ("bob@example.com", "Hi\r\nBcc: x@example.com", None),
                                   ("bob@example.com", "Hi", "<a>\nBcc: x"),
                                   ("bob@example.com, eve@example.com", "Hi", None),
                                   ("not an address", "Hi", None)):
            with self.assertRaises(ValueError):
                self.send("alice", "acct", to, subject, "Body", in_reply_to=reply)
        with self.assertRaises(ValueError):
            self.send("alice", "other", "bob@example.com", "Hi", "Body")
        with self.assertRaises(ValueError):
            self.send("alice", "acct", "bob@example.com", "Hi", "   ")

    def test_untrusted_tab_chat_taints_every_turn(self):
        from core.session_manager import session_manager
        from core.external_brain import ExternalBrain
        from services import chat_service
        handle = tab_api.TabAPI("worktab", {})
        marked = handle.chat_session("record-1", "Work chat", untrusted="source messages")
        self.assertEqual(handle.chat_session("record-1", "Work chat", untrusted="source messages"), marked)
        self.assertEqual(session_manager.get_session(marked)["untrusted_context"], "worktab tab: source messages")
        plain = handle.chat_session("record-2", "Plain chat")
        brain = ExternalBrain.__new__(ExternalBrain)
        for session_id, reference, expected in ((marked, "", "worktab tab: source messages"),
                                                (plain, "", False), (plain, "picked note", True)):
            brain.pending_reference_taint = False
            chat_service._taint_turn(session_id, brain, reference)
            self.assertEqual(brain.pending_reference_taint, expected)

    def test_tab_chat_model_applies_only_to_a_known_endpoint(self):
        from core.session_manager import session_manager
        handle = tab_api.TabAPI("worktab", {})
        with patch.object(tab_api.model_endpoints, "get_endpoint", return_value=None):
            chat = handle.chat_session("record-3", "Chat", model_endpoint_id="missing")
        self.assertIsNone(session_manager.get_session(chat)["model_endpoint_id"])


if __name__ == "__main__":
    try:
        unittest.main()
    finally:
        _DATA.cleanup()
