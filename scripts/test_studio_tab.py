"""Studio through the real folder loader and isolated design/video stores."""
import io
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
DATA = TestDataDirectory(prefix="studio-test-")
os.environ["JARVIS_DATA_DIR"] = DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(DATA.name, "vault"))

from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image
from core import accounts, custom_tabs, design_store, design_systems, settings, tab_api, tab_folders, video_render, video_store
from core.middleware import require_user
settings.update_settings(enabled_tab_templates=["studio"])
custom_tabs.discover()
from kairos_tabs.studio import routes


class StudioTests(unittest.TestCase):
    def setUp(self):
        self.app = FastAPI()
        self.app.include_router(routes.router)
        self.app.dependency_overrides[require_user] = lambda: "alice"
        self.client = TestClient(self.app)
        self.admin = patch.object(tab_api, "is_admin", return_value=False)
        self.admin.start()
        self.addCleanup(self.admin.stop)

    def design(self, owner="alice", boards=2):
        data, _ = design_store.create("My story", owner=owner, chat_key_=None, by="You", design_system="sport",
                                      boards=[{"title": f"Board {i + 1}", "frame": "slide"} for i in range(boards)])
        out = io.BytesIO()
        Image.new("RGB", (24, 24), "green").save(out, "PNG")
        raw = out.getvalue()
        asset = design_store.add_asset(data["id"], raw, "png")
        def edit(draft, files):
            for i, (slug, _) in enumerate(design_store.ordered_boards(draft)):
                files[slug] = f'<main><h1>Heading <span>{i + 1}</span></h1><h2>Ignore this</h2><img src="{asset}"></main>'
            return None, "Fixture headings and image"
        design_store.change(data["id"], edit, by="You", tool="test")
        return data, asset, raw

    def test_file_cuts_answer_the_owner_only_and_only_when_on(self):
        mine, theirs = (video_store.create(title="Cuts", look="sport", bpm=120, fps=30, aspects=["16:9"], owner=owner, chat_key_=None,
                                           beats=[{"id": "a", "kind": "title", "bars": 1, "text": "a"}]) for owner in ("alice", "bea"))
        path = f"/api/tab-studio/videos/{mine['id']}/cuts"
        with patch.object(tab_api, "feature_enabled", side_effect=lambda name: False):
            self.assertEqual(self.client.get(path).status_code, 404, "off")
        with patch.object(tab_api, "feature_enabled", side_effect=lambda name: name == "studio_file_cuts"):
            self.assertEqual(self.client.get(path).json(), {"now": 1, "files": {}})
            self.assertIn(self.client.get(f"/api/tab-studio/videos/{theirs['id']}/cuts").status_code, (403, 404))
            self.assertEqual(self.client.get("/api/tab-studio/videos/0123456789ab/cuts").status_code, 404)

    def test_manifest_real_loader_and_store_offer(self):
        metadata = tab_folders.metadata(str(ROOT / "tabs/studio"))
        self.assertEqual((metadata["slug"], metadata["name"], metadata["version"], metadata["api"]), ("studio", "Studio", "1.0.0", 1))
        self.assertEqual(metadata["blurb"], "Make and edit videos in any look, then download them.")
        self.assertIn("FFmpeg", metadata["reads"])
        self.assertIn("<svg", metadata["icon_svg"])
        entries = custom_tabs.discover()
        self.assertTrue(any(slug == "studio" for slug, _ in entries))
        self.assertTrue(any(e["slug"] == "studio" for e in custom_tabs.list_templates()))
        self.assertEqual(routes.__package__, "kairos_tabs.studio")
        self.assertTrue(routes.api.is_on)

    def test_from_design_preserves_look_and_copies_real_asset(self):
        data, asset, raw = self.design()
        response = self.client.post("/api/tab-studio/from-design", json={"design_id": data["id"]})
        self.assertEqual(response.status_code, 200, response.text)
        p = response.json()
        self.assertEqual((p["owner"], p["look"]), ("alice", "sport"))
        self.assertEqual([b["kind"] for b in p["beats"]], ["title", "image", "statement", "image", "end"])
        self.assertEqual([b["text"] for b in p["beats"]], ["Heading 1", "Heading 1", "Heading 2", "Heading 2", "Heading 2"])
        self.assertEqual(p["beats"][1]["image"], asset)
        self.assertEqual(video_store.asset_path(p["id"], asset[7:]).read_bytes(), raw)
        self.assertEqual(video_store.validate(p), p)
        self.assertEqual(self.client.get(f'/api/tab-studio/designs/{data["id"]}/assets').json(), [asset])

    def test_private_design_and_video_are_hidden(self):
        data, _, _ = self.design(owner="bob")
        before = len(video_store.list_for_user("alice"))
        self.assertEqual(self.client.post("/api/tab-studio/from-design", json={"design_id": data["id"]}).status_code, 404)
        self.assertEqual(self.client.get(f'/api/tab-studio/designs/{data["id"]}/assets').status_code, 404)
        self.assertEqual(len(video_store.list_for_user("alice")), before)
        p = video_store.create("Private", owner="bob", look="sport", beats=[{"id": "end", "kind": "end", "bars": 1}])
        self.assertEqual(self.client.get(f'/api/tab-studio/videos/{p["id"]}/resources').status_code, 404)
        self.assertEqual(self.client.post('/api/tab-studio/chat', json={"video_id": p["id"]}).status_code, 404)

    def test_routes_require_auth_and_enabled_tab(self):
        self.app.dependency_overrides.clear()
        auth = patch('core.middleware.auth_enabled', return_value=True)
        auth.start()
        self.addCleanup(auth.stop)
        for method, path, body in [("get", "/looks", None), ("get", "/tokens/sport", None),
                                    ("get", "/videos/012345abcdef/resources", None),
                                    ("get", "/designs/012345abcdef/assets", None),
                                    ("post", "/from-design", {"design_id": "012345abcdef"}),
                                    ("post", "/chat", {})]:
            response = getattr(self.client, method)("/api/tab-studio" + path, **({"json": body} if body is not None else {}))
            self.assertIn(response.status_code, (401, 403), response.text)
        self.app.dependency_overrides[require_user] = lambda: "alice"
        with patch.object(type(routes.api), "is_on", new_callable=unittest.mock.PropertyMock, return_value=False):
            self.assertEqual(self.client.get("/api/tab-studio/looks").status_code, 409)

    def test_tokens_match_render_player_and_default_is_visible(self):
        response = self.client.get("/api/tab-studio/tokens/sport")
        self.assertEqual(response.status_code, 200, response.text)
        system = design_systems.get("sport")
        self.assertEqual(response.json()["variables"], design_systems.variables(system["tokens"]))
        self.assertEqual(response.json()["font_css"], design_systems.font_faces("sport", "/api/design-fonts"))
        looks = self.client.get("/api/tab-studio/looks").json()
        self.assertIn(looks["default"], [look["id"] for look in looks["looks"]])
        self.assertEqual(self.client.get("/api/tab-studio/tokens/not-a-look").status_code, 404)

    def test_recover_jobs_renders_and_assets_without_exposing_paths(self):
        data, asset, _ = self.design()
        p = self.client.post("/api/tab-studio/from-design", json={"design_id": data["id"]}).json()
        folder = video_store._folder(p["id"]) / "renders"
        for name in ["16-9-v1.mp4", "sheet-16-9.png", "thumb-16-9.png", "soundtrack.wav", "secret.txt", "16-9-v0.mp4"]:
            (folder / name).write_bytes(b"fixture")
        job = {"id": "studio-job", "video_id": p["id"], "aspect": "16:9", "status": "rendering 30/60", "path": "private-path"}
        with patch.dict(video_render._jobs, {job["id"]: job}), patch.dict(video_render._owners, {job["id"]: accounts.effective_account()}):
            response = self.client.get(f'/api/tab-studio/videos/{p["id"]}/resources')
        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        self.assertEqual(result["assets"], [asset])
        self.assertIn("16-9-v1.mp4", result["renders"])
        self.assertNotIn("secret.txt", result["renders"])
        self.assertNotIn("16-9-v0.mp4", result["renders"])
        self.assertEqual(result["thumbnail"], "thumb-16-9.png")
        self.assertNotIn("path", result["jobs"][0])

    def test_chat_reused_per_owner_and_linked_for_video_tools(self):
        data, _, _ = self.design()
        p = self.client.post("/api/tab-studio/from-design", json={"design_id": data["id"]}).json()
        first = self.client.post('/api/tab-studio/chat', json={"video_id": p["id"]})
        self.assertEqual(first.status_code, 200, first.text)
        session_id = first.json()["session_id"]
        self.assertEqual(self.client.post('/api/tab-studio/chat', json={"video_id": p["id"]}).json()["session_id"], session_id)
        self.assertEqual(video_store.require_chat_access(p["id"], session_id)["id"], p["id"])
        self.assertTrue(design_store.design_mode(session_id))

    def test_waveform_reads_each_spoken_line_and_nothing_else(self):
        import wave
        import numpy as np
        from core import video_narration
        p = video_store.create("Narrated", owner="alice", look="sport", beats=[
            {"id": "a", "kind": "title", "text": "Hi", "bars": 1}, {"id": "b", "kind": "statement", "text": "Line", "bars": 1}])
        key = "0123456789abcdef"
        path = video_narration.clip_path(p["id"], key)
        path.parent.mkdir(parents=True, exist_ok=True)
        tone = (np.sin(np.linspace(0, 200 * np.pi, video_narration.RATE)) * 16000).astype("<i2")   # one second at half scale
        with wave.open(str(path), "wb") as out:
            out.setnchannels(1); out.setsampwidth(2); out.setframerate(video_narration.RATE); out.writeframes(tone.tobytes())
        stored = video_store.get(p["id"])
        stored["beats"][1]["spoken"] = {"key": key, "seconds": 1.0, "parts": [[.25, 1.25, "Line."]]}
        stored["beats"][0]["spoken"] = {"key": "fedcba9876543210", "seconds": 1.0, "parts": [[.25, 1.25, "Gone."]]}   # no file
        with patch.object(video_store, "get", return_value=stored):
            response = self.client.get(f'/api/tab-studio/videos/{p["id"]}/waveform')
        self.assertEqual(response.status_code, 200, response.text)
        beats = response.json()["beats"]
        self.assertEqual(list(beats), ["b"], "A beat without its audio file is left out")
        self.assertEqual((beats["b"]["key"], beats["b"]["rate"], beats["b"]["offset"], len(beats["b"]["peaks"])), (key, 40, video_store.LEAD, 40))
        self.assertTrue(120 <= max(beats["b"]["peaks"]) <= 130, max(beats["b"]["peaks"]))
        private = video_store.create("Private", owner="bob", look="sport", beats=[{"id": "end", "kind": "end", "bars": 1}])
        self.assertEqual(self.client.get(f'/api/tab-studio/videos/{private["id"]}/waveform').status_code, 404)

    def test_editor_lists_match_the_server(self):
        """The inspector's choices (static/js/studioEditorModel.js, tabs/studio/view.js) are the schema's own lists."""
        import re
        from core import character_store, style_packs
        model = (ROOT / "static/js/studioEditorModel.js").read_text(encoding="utf-8")
        view = (ROOT / "tabs/studio/view.js").read_text(encoding="utf-8")
        def js_list(source, name):
            body = re.search(rf"export const {name} = \[(.*?)\];|const {name} = \[(.*?)\];", source, re.S)
            return re.findall(r"'([^']+)'", body.group(1) or body.group(2))
        self.assertEqual(js_list(model, "SETTINGS"), list(style_packs.SETTINGS))
        self.assertEqual(js_list(model, "SHOTS"), list(style_packs.SHOTS))
        self.assertEqual(js_list(model, "PROPS"), list(style_packs.PROPS))
        self.assertEqual(js_list(model, "VIEWS"), list(character_store.VIEWS))
        self.assertEqual(js_list(model, "EXPRESSIONS"), list(character_store.EXPRESSIONS))
        self.assertEqual(js_list(model, "ACTIONS"), list(video_store.ACTIONS))
        self.assertEqual(js_list(view, "PALETTES"), list(style_packs.PALETTES))
        self.assertEqual(js_list(model, "STAGE_SETS"), list(style_packs.STAGE_SETS))
        self.assertEqual(js_list(model, "STAGE_PROPS"), list(style_packs.STAGE_PROPS))
        self.assertEqual(js_list(model, "STAGE_FACINGS"), list(style_packs.STAGE_FACINGS))
        self.assertIn(f"MAX_PEOPLE = {style_packs.MAX_PEOPLE}, MAX_LABELS = {style_packs.MAX_LABELS}", model)
        # Pack C's voxel form and Pack C classic's story form (polish for 2.3.0) offer the schema's own choices.
        for name in ("VOXEL_WORLDS", "VOXEL_TIMES", "VOXEL_PROPS", "VOXEL_LOOKS", "STORY_PLACES", "STORY_TIMES", "STORY_POSES", "STORY_MOODS",
                     "STORY_SHOTS", "STORY_FX", "STORY_PROPS", "STORY_SFX"):
            self.assertEqual(js_list(model, name), list(getattr(style_packs, name)), name)
        self.assertIn(f"VOXEL_MAX_PEOPLE = {style_packs.VOXEL_MAX_PEOPLE};", model)
        self.assertIn(f"STORY_MAX_CAST = {style_packs.STORY_MAX_CAST}, STORY_MAX_SHOTS = {style_packs.STORY_MAX_SHOTS}, STORY_MAX_FX = 4, STORY_MAX_PROPS = 6, STORY_MAX_SFX = 6, STORY_MAX_KEYS = 8", model)
        self.assertIn(f"STORY_GAP = [{video_store.STORY_GAP_RANGE[0]}, {video_store.STORY_GAP_RANGE[1]}], STORY_HOLD = [{video_store.STORY_HOLD_RANGE[0]}, {int(video_store.STORY_HOLD_RANGE[1])}]".replace("0.", "."), model)
        # The 2.5D World pack's world form offers core/video_world.py's own choices.
        from core import video_world
        for name, server in (("WORLD_SETS", "SETS"), ("WORLD_TIMES", "TIMES"), ("WORLD_SHOTS", "SHOTS"), ("WORLD_MOVES", "MOVES"),
                             ("WORLD_PROPS", "PROPS"), ("WORLD_FACINGS", "FACINGS"), ("WORLD_SFX", "SFX")):
            self.assertEqual(js_list(model, name), list(getattr(video_world, server)), name)
        self.assertIn(f"WORLD_MAX_CAST = {video_world.MAX_CAST}, WORLD_MAX_EXTRAS = {video_world.MAX_EXTRAS}, WORLD_MAX_PROPS = "
                      f"{video_world.MAX_PROPS}, WORLD_MAX_CAMERA = {video_world.MAX_CAMERA}, WORLD_MAX_ACTIONS = {video_world.MAX_ACTIONS}", model)
        self.assertEqual(js_list(view, "KINDS"), list(video_store.KINDS))
        self.assertEqual(js_list(view, "CAMERAS"), list(video_store.CAMERAS))
        self.assertEqual(js_list(view, "TRANSITIONS"), list(video_store.TRANSITIONS))
        self.assertIn(f"LEAD = {video_store.LEAD}".replace("0.", "."), model)
        # Tracks and clips (step 3): the editor's lists are core/video_tracks.py's.
        from core import video_tracks
        self.assertEqual(js_list(model, "CLIP_COLORS"), list(video_tracks.COLORS))
        self.assertEqual(js_list(model, "CLIP_SHAPES"), list(video_tracks.SHAPES))
        self.assertEqual(js_list(model, "TRACK_KINDS"), list(video_tracks.TRACK_KINDS))
        self.assertIn(f"MAX_TRACKS = {video_tracks.MAX_TRACKS}, MAX_TRACK_CLIPS = {video_tracks.MAX_TRACK_CLIPS}, MAX_CLIPS = {video_tracks.MAX_CLIPS}", model)
        overlay = (ROOT / "static/motion/overlay.js").read_text(encoding="utf-8")
        self.assertEqual(js_list(overlay, "COLORS"), list(video_tracks.COLORS))
        for path in ("tabs/studio/view.js", "static/js/studioEditorModel.js", "static/js/studioTimeline.js", "static/js/studioSceneForm.js", "static/js/studioStageForm.js",
                     "static/js/studioVoxelForm.js", "static/js/studioStoryForm.js", "static/js/studioShotForm.js",
                     "static/js/studioWorldForm.js",
                     "static/js/studioClipForm.js", "static/motion/overlay.js", "static/css/studio-editor.css"):
            self.assertNotIn("—", (ROOT / path).read_text(encoding="utf-8"), path + " has an em-dash")

    def test_the_editor_prompt_bar_has_no_voice_chat_button(self):
        """David, 2026-12-19: Studio's prompt bar keeps Dictate and Send; no Voice chat button opening Chats."""
        view = (ROOT / "tabs/studio/view.js").read_text(encoding="utf-8")
        self.assertNotIn("'Voice chat'", view)
        self.assertIn("[mic, sendB]", view)

    def test_failed_asset_copy_rolls_back_new_project(self):
        data, _, _ = self.design()
        before = {p["id"] for p in video_store.list_for_user("alice")}
        with patch.object(tab_api, "video_copy_design_asset", side_effect=ValueError("asset: unavailable")):
            response = self.client.post('/api/tab-studio/from-design', json={"design_id": data["id"]})
        self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(before, {p["id"] for p in video_store.list_for_user("alice")})



class DraftTests(StudioTests):
    """2.4.0 Studio change set C (host feature studio_drafts). The base class's tests run again."""

    def setUp(self):
        super().setUp()
        flag = patch.object(tab_api, "feature_enabled", side_effect=lambda name: name == "studio_drafts")
        flag.start(); self.addCleanup(flag.stop)
        import uuid
        self.draft = "draft-" + uuid.uuid4().hex[:12]

    def put(self, revision, **body):
        return self.client.put(f"/api/tab-studio/drafts/{self.draft}", json={"expected_revision": revision, **body})

    def test_off_every_draft_route_is_not_found(self):
        with patch.object(tab_api, "feature_enabled", return_value=False):
            self.assertEqual(self.put(0, idea="x").status_code, 404)
            self.assertEqual(self.client.get("/api/tab-studio/capabilities").status_code, 404)

    def test_a_stale_save_is_refused_with_the_current_draft(self):
        first = self.put(0, idea="Make a 30-second launch film for Kairos")
        self.assertEqual(first.json()["revision"], 1)
        self.assertEqual(self.put(1, idea="A 30-second launch film", targets=[{"aspect": "9:16"}]).json()["revision"], 2)
        stale = self.put(1, idea="Older window")
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(stale.json()["detail"]["current"]["idea"], "A 30-second launch film")
        self.assertEqual(self.put(2, targets=[{"aspect": "4:3"}]).status_code, 422)

    def test_one_start_request_makes_one_project_and_a_retry_returns_it(self):
        self.put(0, idea="Make a 30-second launch film for Kairos")
        before = len(video_store.list_for_user("alice", False))
        started = self.client.post(f"/api/tab-studio/drafts/{self.draft}/start", json={"request_id": "request-0001"})
        self.assertEqual(started.status_code, 200, started.text)
        again = self.client.post(f"/api/tab-studio/drafts/{self.draft}/start", json={"request_id": "request-0001"}).json()
        self.assertTrue(again["replayed"])
        self.assertEqual((again["video_id"], again["session_id"]), (started.json()["video_id"], started.json()["session_id"]))
        self.assertEqual(len(video_store.list_for_user("alice", False)), before + 1, "one video, however many retries")
        self.put(1, idea="Make a 20-second launch film for Kairos")
        clash = self.client.post(f"/api/tab-studio/drafts/{self.draft}/start", json={"request_id": "request-0001"})
        self.assertEqual(clash.status_code, 409, "the same id for a changed draft is a conflict")
        other = self.client.post(f"/api/tab-studio/drafts/{self.draft}/start", json={"request_id": "request-0002"}).json()
        self.assertEqual(other["video_id"], started.json()["video_id"], "the draft keeps its one project")

    def test_the_studio_chat_runs_on_the_picked_connection(self):
        from core import model_endpoints
        from core.session_manager import session_manager
        pick = {"id": "picked-connection", "name": "Picked", "kind": "api", "model": "m"}
        with patch.object(model_endpoints, "get_endpoint", side_effect=lambda i: pick if i == pick["id"] else None):
            self.put(0, idea="A launch film", binding={"endpoint_id": pick["id"]})
            started = self.client.post(f"/api/tab-studio/drafts/{self.draft}/start", json={"request_id": "request-0001"}).json()
        self.assertEqual(session_manager.get_session(started["session_id"])["model_endpoint_id"], pick["id"])
        self.assertEqual(started["binding"], {"endpoint_id": pick["id"]}, "the connection only")

    def test_a_model_within_the_connection_runs_the_studio_chat(self):
        # The model card (as Home's) picks a model within a connection; the Studio chat runs on it for this chat only.
        from core import model_endpoints
        from core.session_manager import session_manager
        pick = {"id": "picked-connection", "name": "Picked", "kind": "api", "model": "m"}
        with patch.object(model_endpoints, "get_endpoint", side_effect=lambda i: pick if i == pick["id"] else None):
            self.put(0, idea="A launch film", binding={"endpoint_id": pick["id"], "model": "m-older"})
            started = self.client.post(f"/api/tab-studio/drafts/{self.draft}/start", json={"request_id": "request-0001"}).json()
        session = session_manager.get_session(started["session_id"])
        self.assertEqual((session["model_endpoint_id"], session.get("model_override")), (pick["id"], "m-older"))
        self.assertEqual(started["binding"], {"endpoint_id": pick["id"], "model": "m-older"})
        self.assertEqual(self.put(1, idea="x", binding={"endpoint_id": pick["id"], "model": "m; rm -rf"}).status_code, 422)

    def test_a_save_that_changed_nothing_keeps_a_retry_valid_and_an_edit_is_named(self):
        self.put(0, idea="A launch film")
        first = self.client.post(f"/api/tab-studio/drafts/{self.draft}/start", json={"request_id": "request-0001"}).json()
        self.put(1, idea="A launch film")                                  # autosave, nothing changed
        again = self.client.post(f"/api/tab-studio/drafts/{self.draft}/start", json={"request_id": "request-0001"})
        self.assertEqual(again.status_code, 200)
        self.assertFalse(first["edited_since_made"])
        self.put(2, idea="A shorter launch film")
        edited = self.client.post(f"/api/tab-studio/drafts/{self.draft}/start", json={"request_id": "request-0002"}).json()
        self.assertTrue(edited["edited_since_made"])
        self.assertIn("not in it yet", edited["note"])

    def test_off_the_routes_are_not_found_even_while_studio_is_off(self):
        with patch.object(tab_api, "feature_enabled", return_value=False), \
                patch.object(type(routes.api), "is_on", new=property(lambda self: False)):
            self.assertEqual(self.put(0, idea="x").status_code, 404)

    def test_a_model_pick_that_is_gone_is_refused_not_swapped(self):
        self.put(0, idea="A launch film", binding={"endpoint_id": "no-such-connection"})
        before = len(video_store.list_for_user("alice", False))
        refused = self.client.post(f"/api/tab-studio/drafts/{self.draft}/start", json={"request_id": "request-0001"})
        # A product state (studio_states): the screen offers another model, whatever the words say.
        self.assertEqual(refused.status_code, 409)
        self.assertEqual((refused.json()["detail"]["state"], refused.json()["detail"]["action"]), ("endpoint_unavailable", "reconnect_or_switch"))
        self.assertIn("No such model connection", refused.json()["detail"]["message"])
        self.assertEqual(len(video_store.list_for_user("alice", False)), before)

    def test_a_saved_style_pins_only_an_approved_version(self):
        from core import style_pack_store
        from core.atomic_io import write_json_atomic
        pack = style_pack_store.create(style_pack_store.validate({"name": "Draft Pin " + self.draft, "base": "flat-2d"}))
        self.put(0, idea="A launch film", style={"kind": "saved", "pack_id": pack["id"], "version": 1})
        before = len(video_store.list_for_user("alice", False))
        draft = self.client.post(f"/api/tab-studio/drafts/{self.draft}/start", json={"request_id": "request-0001"})
        self.assertEqual(draft.status_code, 422)
        self.assertIn("not approved", draft.text)
        self.assertEqual(len(video_store.list_for_user("alice", False)), before, "no project for an unapproved style")
        meta = style_pack_store.get(pack["id"])
        meta["versions"][0]["status"] = "approved"                       # as decide() leaves it
        write_json_atomic(str(style_pack_store.folder(pack["id"]) / "meta.json"), meta)
        started = self.client.post(f"/api/tab-studio/drafts/{self.draft}/start", json={"request_id": "request-0002"}).json()
        self.assertEqual(video_store.get(started["video_id"])["style_pack"], {"id": pack["id"], "version": 1})

    def test_references_are_checked_kept_and_given_to_the_studio_chat(self):
        """2.4.0 Studio home: up to three links or uploaded files, the person's own first message in the Studio chat."""
        from core import attachments
        from core.session_manager import session_manager
        self.assertEqual(self.put(0, idea="x", references=[{"kind": "link", "url": "javascript:alert(1)"}]).status_code, 422)
        self.assertEqual(self.put(0, idea="x", references=[{"kind": "link", "url": f"https://e.com/{i}"} for i in range(4)]).status_code, 422)
        self.assertEqual(self.put(0, idea="x", references=[{"kind": "file", "id": "../../etc"}]).status_code, 422)
        staged = attachments.stage_file("sample clip.mp4", b"not really a video")
        saved = self.put(0, idea="A launch film", references=[{"kind": "link", "url": "https://example.com/look"},
                                                              {"kind": "file", "id": staged["id"], "filename": "sample clip.mp4"}]).json()
        self.assertEqual([r["kind"] for r in saved["references"]], ["link", "file"])
        started = self.client.post(f"/api/tab-studio/drafts/{self.draft}/start", json={"request_id": "request-0001"}).json()
        first = session_manager.get_session(started["session_id"])["messages"][0]
        self.assertEqual(first["role"], "user")
        self.assertIn("https://example.com/look", first["content"])
        self.assertIn("sample clip.mp4", first["content"])
        self.assertEqual([a["id"] for a in first.get("attachments") or (first.get("extra") or {}).get("attachments", [])], [staged["id"]])
        again = self.client.post(f"/api/tab-studio/drafts/{self.draft}/start", json={"request_id": "request-0001"}).json()
        self.assertTrue(again["replayed"])
        self.assertEqual(len(session_manager.get_session(started["session_id"])["messages"]), 1, "a retry adds no second message")
        cleared = self.put(1, idea="A launch film", references=[]).json()
        self.assertEqual(cleared["references"], [])

    def test_a_draft_without_references_or_effort_keeps_its_digest(self):
        from tabs.studio import drafts
        old = {"idea": "x", "style": {"kind": "auto"}, "targets": [{"aspect": "16:9"}], "binding": None, "locks": []}
        self.assertEqual(drafts._digest(old), drafts._digest({**old, "references": []}))

    def test_the_thinking_effort_runs_the_studio_chat_or_is_refused_before_anything_is_made(self):
        from core import model_endpoints
        from core.session_manager import session_manager
        pick = {"id": "picked-connection", "name": "Picked", "kind": "codex_cli", "model": "m"}
        with patch.object(model_endpoints, "get_endpoint", side_effect=lambda i: pick if i == pick["id"] else None), \
                patch.object(tab_api, "model_efforts", return_value=["low", "medium", "high"]):
            self.put(0, idea="A launch film", binding={"endpoint_id": pick["id"], "effort": "ultra"})
            before = len(video_store.list_for_user("alice", False))
            refused = self.client.post(f"/api/tab-studio/drafts/{self.draft}/start", json={"request_id": "request-0001"})
            self.assertEqual(refused.status_code, 422)
            self.assertEqual(len(video_store.list_for_user("alice", False)), before, "nothing made for an effort the model lacks")
            self.put(1, idea="A launch film", binding={"endpoint_id": pick["id"], "effort": "high"})
            started = self.client.post(f"/api/tab-studio/drafts/{self.draft}/start", json={"request_id": "request-0002"}).json()
        session = session_manager.get_session(started["session_id"])
        self.assertEqual((session["model_endpoint_id"], session["model_effort"]), (pick["id"], "high"))
        self.assertEqual(self.put(2, idea="x", binding={"endpoint_id": pick["id"], "effort": "HIGH; rm"}).status_code, 422)

    def test_the_shot_plan_brief_names_the_references(self):
        from tabs.studio import drafts
        self.assertEqual(drafts.references_text([{"kind": "link", "url": "https://a.b/c"}, {"kind": "file", "id": "0" * 12, "filename": "f.mp4"}]),
                         "References for this video, from the person:\n- https://a.b/c\n- f.mp4 (attached)")

    def test_drafts_are_per_owner(self):
        self.put(0, idea="Alice's film")
        self.app.dependency_overrides[require_user] = lambda: "bob"
        self.assertEqual(self.client.get(f"/api/tab-studio/drafts/{self.draft}").status_code, 404)
        self.assertEqual(self.put(1, idea="Bob's take").status_code, 404)

    def test_capabilities_name_each_task_and_the_reason(self):
        rows = [{"id": "codex", "name": "Codex", "kind": "codex_cli", "model": "x"},
                {"id": "claude", "name": "Claude Code", "kind": "claude_cli", "model": "y"}]
        from core import model_endpoints
        with patch.object(model_endpoints, "list_endpoints", return_value=rows), \
                patch.object(model_endpoints, "get_endpoint", side_effect=lambda i: next((r for r in rows if r["id"] == i), None)):
            got = {c["id"]: c["tasks"] for c in self.client.get("/api/tab-studio/capabilities").json()["connections"]}
        self.assertTrue(got["claude"]["frame_review"]["supported"])
        self.assertFalse(got["codex"]["frame_review"]["supported"])
        self.assertEqual(got["codex"]["frame_review"]["status"], "unverified")
        self.assertIn("not been proven on this install yet", got["codex"]["frame_review"]["why"])
        self.assertTrue(got["codex"]["plan_and_edit"]["supported"])

class ModelGapTests(DraftTests):
    """Audit gaps, models builder: probed capabilities, the shared binding on style drafts, and failures as product states
    (host features studio_model_probes, studio_binding, studio_states); `on` leaves only what it names on."""

    def on(self, *names):
        flag = patch.object(tab_api, "feature_enabled", side_effect=lambda name: name in ("studio_drafts", *names))
        flag.start(); self.addCleanup(flag.stop)
        from core import host_features
        host = patch.object(host_features, "enabled", side_effect=lambda name: name in names)
        host.start(); self.addCleanup(host.stop)

    def connections(self):
        from core import model_endpoints
        rows = [{"id": "codex", "name": "Codex", "kind": "codex_cli", "model": "x"},
                {"id": "claude", "name": "Claude Code", "kind": "claude_cli", "model": "y"}]
        for patcher in (patch.object(model_endpoints, "list_endpoints", return_value=rows),
                        patch.object(model_endpoints, "get_endpoint", side_effect=lambda i: next((r for r in rows if r["id"] == i), None))):
            patcher.start(); self.addCleanup(patcher.stop)

    def test_off_a_model_pick_that_is_gone_is_the_plain_404(self):
        self.on()
        self.put(0, idea="A launch film", binding={"endpoint_id": "no-such-connection"})
        refused = self.client.post(f"/api/tab-studio/drafts/{self.draft}/start", json={"request_id": "request-0001"})
        self.assertEqual((refused.status_code, "No such model connection" in refused.json()["detail"]), (404, True))

    def test_off_the_capability_read_is_the_older_shape(self):
        self.on()
        self.connections()
        got = self.client.get("/api/tab-studio/capabilities").json()
        self.assertNotIn("features", got)
        self.assertNotIn("capability_revision", got["connections"][0])
        self.assertNotIn("status", got["connections"][0]["tasks"]["frame_review"])
        self.assertIn("cannot be sent pictures", got["connections"][0]["tasks"]["frame_review"]["why"])

    def test_the_capability_read_carries_status_reason_and_the_revision(self):
        self.on("studio_model_probes")
        self.connections()
        got = self.client.get("/api/tab-studio/capabilities").json()
        rows = {c["id"]: c for c in got["connections"]}
        self.assertEqual(rows["claude"]["tasks"]["frame_review"]["status"], "supported")
        codex = rows["codex"]["tasks"]["frame_review"]
        self.assertEqual((codex["status"], codex["supported"]), ("unverified", False))
        self.assertTrue(codex["reason"] and codex["why"] == codex["reason"])
        self.assertEqual(rows["codex"]["capability_revision"], 0)
        self.assertTrue(got["features"]["studio_model_probes"])
        probe = self.client.post("/api/tab-studio/capabilities/probe", json={"endpoint_id": "codex", "task": "frame_review"})
        self.assertEqual(probe.status_code, 200, probe.text)
        self.assertEqual(probe.json()["status"], "unverified", "a local probe never proves what only a live run can")
        self.assertEqual(probe.json()["capability_revision"], 1)
        again = self.client.post("/api/tab-studio/capabilities/probe", json={"endpoint_id": "codex", "task": "frame_review"}).json()
        self.assertEqual(again["capability_revision"], 1, "an unchanged result does not move the revision")
        self.assertEqual(self.client.post("/api/tab-studio/capabilities/probe", json={"endpoint_id": "nothere", "task": "checks_only"}).status_code, 404)
        self.assertEqual(self.client.post("/api/tab-studio/capabilities/probe", json={"endpoint_id": "codex", "task": "paint"}).status_code, 422)
        with patch.object(tab_api, "feature_enabled", side_effect=lambda name: name == "studio_drafts"):
            self.assertEqual(self.client.post("/api/tab-studio/capabilities/probe", json={"endpoint_id": "codex", "task": "checks_only"}).status_code, 404)

    def test_a_draft_binding_is_read_like_ask_and_look_and_fix(self):
        from core import model_endpoints
        self.on("studio_binding")
        pick = {"id": "picked-connection", "name": "Picked", "kind": "api", "model": "m"}
        with patch.object(model_endpoints, "get_endpoint", side_effect=lambda i: pick if i == pick["id"] else None):
            saved = self.put(0, idea="A launch film", binding={"endpoint_id": pick["id"], "model_id": "m-older"})
            self.assertEqual(saved.status_code, 200, saved.text)
            self.assertEqual(saved.json()["binding"], {"endpoint_id": pick["id"], "model": "m-older", "model_id": "m-older"})
            self.assertEqual(self.put(1, idea="x", binding={"endpoint_id": pick["id"], "model_id": "a", "model": "b"}).status_code, 422)
            self.assertEqual(self.put(1, idea="x", binding={"endpoint_id": pick["id"], "surprise": 1}).status_code, 422)
            self.assertEqual(self.put(1, idea="x", binding={"endpoint_id": "no-such"}).status_code, 404, "unknown ids are refused when saved")
            plain = self.put(1, idea="A launch film", binding={"endpoint_id": pick["id"]})
            self.assertEqual(plain.json()["binding"], {"endpoint_id": pick["id"]}, "an endpoint-only draft keeps working")
            self.assertEqual(self.client.get(f"/api/tab-studio/drafts/{self.draft}").json()["binding"], {"endpoint_id": pick["id"]})

    def test_a_draft_failure_is_a_product_state_with_no_private_id(self):
        from core import model_endpoints
        self.on("studio_binding", "studio_states")
        pick = {"id": "picked-connection", "name": "Picked", "kind": "api", "model": "m"}
        with patch.object(model_endpoints, "get_endpoint", side_effect=lambda i: pick if i == pick["id"] else None):
            self.put(0, idea="A launch film", binding={"endpoint_id": pick["id"]})
            gone = self.put(1, idea="x", binding={"endpoint_id": "private-connection-id"})
            self.assertEqual(gone.status_code, 409)
            self.assertEqual((gone.json()["detail"]["state"], gone.json()["detail"]["action"]), ("endpoint_unavailable", "reconnect_or_switch"))
            self.assertNotIn("private-connection-id", gone.text)
            clash = self.put(1, idea="x", binding={"endpoint_id": pick["id"], "model_id": "a", "model": "b"})
            self.assertEqual((clash.status_code, clash.json()["detail"]["state"], clash.json()["detail"]["field"]), (422, "field_error", "binding"))
            stale = self.put(7, idea="x")
            self.assertEqual(stale.status_code, 409)
            self.assertEqual((stale.json()["detail"]["state"], stale.json()["detail"]["action"]), ("stale_revision", "compare"))
            self.assertIn("current", stale.json()["detail"], "the stale answer still carries the current draft")


class StoryboardTests(DraftTests):
    """2.4.0 Studio E: a started draft planned into shots and applied on the person's yes (studio_storyboard)."""

    def setUp(self):
        super().setUp()
        flag = patch.object(tab_api, "feature_enabled", side_effect=lambda name: name in ("studio_drafts", "studio_storyboard"))
        flag.start(); self.addCleanup(flag.stop)

    def started(self):
        self.put(0, idea="A 12-second launch film for Kairos", targets=[{"aspect": "16:9", "seconds": 12}])
        return self.client.post(f"/api/tab-studio/drafts/{self.draft}/start", json={"request_id": "request-0001"}).json()

    def model(self, *answers):
        from core import video_agent
        calls = []

        async def answer(text, endpoint_id=None):
            calls.append(text)
            item = answers[min(len(calls), len(answers)) - 1]
            return item if isinstance(item, str) else __import__("json").dumps(item)
        stub = patch.object(video_agent, "ask_model", answer)
        stub.start(); self.addCleanup(stub.stop)
        return calls

    def plan(self, request="plan-0001"):
        return self.client.post(f"/api/tab-studio/drafts/{self.draft}/plan", json={"request_id": request})

    GOOD = {"version": 1, "shots": [{"id": "open", "kind": "title", "seconds": 6, "text": "Meet Kairos"},
                                    {"id": "close", "kind": "end", "seconds": 6, "text": "Try it"}]}

    def test_plan_then_apply_once(self):
        video = self.started()["video_id"]
        calls = self.model(self.GOOD)
        planned = self.plan().json()
        self.assertEqual((planned["status"], planned["seconds"]), ("proposed", 12))
        self.assertEqual([b["id"] for b in video_store.get(video)["beats"]], ["title", "end"], "planning saves nothing")
        self.assertTrue(self.plan().json()["replayed"])
        self.assertEqual(len(calls), 1, "a retried request id never asks the model again")
        applied = self.client.post(f"/api/tab-studio/drafts/{self.draft}/plans/plan-0001/apply")
        self.assertEqual(applied.status_code, 200, applied.text)
        self.assertEqual([b["id"] for b in video_store.get(video)["beats"]], ["open", "close"])
        self.assertTrue(self.client.post(f"/api/tab-studio/drafts/{self.draft}/plans/plan-0001/apply").json()["replayed"])

    def test_a_project_edited_since_the_plan_is_a_conflict(self):
        video = self.started()["video_id"]
        self.model(self.GOOD)
        self.plan()
        project = video_store.get(video)
        project["title"] = "Edited meanwhile"
        video_store.save(video, project)
        clash = self.client.post(f"/api/tab-studio/drafts/{self.draft}/plans/plan-0001/apply")
        self.assertEqual(clash.status_code, 409)
        self.assertEqual(video_store.get(video)["title"], "Edited meanwhile")

    def test_a_plan_that_never_fits_keeps_the_draft(self):
        self.started()
        calls = self.model("not a plan", {"version": 1, "shots": [{"id": "x", "kind": "explosion", "seconds": 4}]})
        failed = self.plan().json()
        self.assertEqual(failed["status"], "failed")
        self.assertTrue(failed["errors"])
        self.assertEqual(len(calls), 2, "one repair, then stop")
        self.assertEqual(self.client.post(f"/api/tab-studio/drafts/{self.draft}/plans/plan-0001/apply").status_code, 422)
        self.assertEqual(self.client.get(f"/api/tab-studio/drafts/{self.draft}").json()["idea"], "A 12-second launch film for Kairos")

    def test_a_failed_model_call_is_recorded_not_left_planning(self):
        from core import video_agent
        self.started()

        async def broken(text, endpoint_id=None):
            raise RuntimeError("provider said something private")
        with patch.object(video_agent, "ask_model", broken):
            failed = self.plan().json()
        self.assertEqual((failed["status"], failed["error_kind"]), ("failed", "RuntimeError"))
        self.assertNotIn("private", failed["error"])
        self.assertEqual(self.plan().json()["status"], "failed", "the same id replays the failure, never 'planning'")
        self.model(self.GOOD)
        self.assertEqual(self.plan("plan-0002").json()["status"], "proposed", "a new id plans again")

    def test_a_plan_waiting_for_apply_outlives_newer_plans(self):
        self.started()
        self.model(self.GOOD)
        self.plan("plan-first")
        for i in range(12):
            self.plan(f"plan-more-{i:02d}")
        self.assertEqual(self.client.post(f"/api/tab-studio/drafts/{self.draft}/plans/plan-first/apply").status_code, 200)

    def test_plan_again_keeps_the_kept_shots_and_reads_back(self):
        self.started()
        self.model(self.GOOD)
        first = self.plan("plan-first").json()
        self.assertEqual(self.client.get(f"/api/tab-studio/drafts/{self.draft}/plans/plan-first").json()["status"], "proposed")
        self.assertEqual(self.client.get(f"/api/tab-studio/drafts/{self.draft}/plans/plan-unknown").status_code, 404)
        calls = self.model({"version": 1, "shots": [{"id": "open", "kind": "title", "seconds": 6, "text": "Changed words"},
                                                    {"id": "close", "kind": "end", "seconds": 6, "text": "Try it now"}]})
        again = self.client.post(f"/api/tab-studio/drafts/{self.draft}/plan",
                                 json={"request_id": "plan-again", "keep_from": "plan-first", "keep": ["open"]}).json()
        self.assertEqual(again["status"], "proposed", again)
        self.assertEqual(again["kept"], ["open"])
        self.assertEqual(again["shots"][0]["text"], first["shots"][0]["text"], "the kept shot is exactly as it was")
        self.assertEqual(again["shots"][1]["text"], "Try it now", "the others are planned again")
        self.assertIn("Meet Kairos", calls[0])
        bad = self.client.post(f"/api/tab-studio/drafts/{self.draft}/plan", json={"request_id": "plan-bad", "keep_from": "plan-first", "keep": ["nope"]})
        self.assertEqual(bad.status_code, 422)

    def test_features_say_what_is_on(self):
        got = self.client.get("/api/tab-studio/features").json()
        self.assertEqual(got, {"studio_drafts": True, "studio_storyboard": True, "studio_compare": False, "delivery_digest": False, "studio_editor_v2": False, "studio_content_v2": False,
                               "studio_scoped_edits": False, "studio_clock": False, "studio_jobs": False, "studio_cancel": False, "studio_switch": False,
                               "studio_sync": False, "studio_audio_edit": False, "studio_delivery_status": False, "studio_camera_checks": False,
                               "studio_reviewer_packet": False,
                               "studio_references": False, "studio_reference_start": False, "video_kairos_voices": False, "studio_style_traits": False,
                               "studio_delete_forever": False, "studio_channel_delete": False, "studio_posts_per_week": False,
                               "studio_model_probes": False, "studio_binding": False, "studio_evidence": False,
                               "studio_chat_videos": False, "studio_file_cuts": False, "studio_smooth_film": False, "studio_screen_recordings": False, "studio_free_direction": False})

    def test_plan_needs_a_started_draft_and_the_flag(self):
        self.put(0, idea="Not started yet")
        self.assertEqual(self.plan().status_code, 422)
        with patch.object(tab_api, "feature_enabled", side_effect=lambda name: name == "studio_drafts"):
            self.assertEqual(self.plan().status_code, 404)


if __name__ == "__main__":
    unittest.main()
