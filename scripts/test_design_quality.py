"""Design quality (David, 2026-12-04): real references first, every board looked at, the strongest model.

Offline: the render worker is replaced by a function that returns a picture and a layout, so the tools' results,
the cuts of a tall page, the measured notes, the brand kit, the graphic format, the relaxed colour note and the
model a design chat runs on are all checked without Electron or a model call.
"""
import asyncio
import io
import json
import os
import re
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory  # noqa: E402
_fixture = TestDataDirectory(prefix="kairos-design-quality-")
os.environ["JARVIS_DATA_DIR"] = _fixture.name

from PIL import Image  # noqa: E402

from core import (attachments, creative_direction, design_formats, design_grounding, design_html, design_look,  # noqa: E402
                  design_render_bridge, design_store, design_systems, design_tools, design_turns, settings,
                  system_prompt, tool_registry)
from core.session_manager import session_manager  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402

REPO = Path(__file__).resolve().parents[1]
POSTER = [{"title": "Poster", "format": "poster", "orientation": "portrait",
           "html": '<main style="background: var(--ds-bg)"><h1>Jazz brunch</h1><p>June 14</p></main>'}]


def png(w, h, colour="#336699"):
    out = io.BytesIO()
    Image.new("RGB", (w, h), colour).save(out, "PNG")
    return out.getvalue()


def run(coro):
    return asyncio.run(coro)


def ctx(sid):
    return tool_registry.ToolContext(session_id=sid, is_admin=True, turn_taint=TurnTaint(), surface=tool_registry.OPENAI)


def call(name, args, sid):
    return run(tool_registry.call(name, args, ctx(sid), tool_registry.OPENAI))


def text(result):
    return result.text if isinstance(result, tool_registry.ToolResult) else result


def chat(title="design chat"):
    return session_manager.create_session(title, owner_user="local")["id"]


def worker(layout=None):
    """The render worker, offline: a picture the board's own size and the given layout."""
    async def render(design_id, slug, kind="png", **kw):
        info = design_store.manifest(design_id)["boards"][slug]
        if kind == "layout":
            return json.dumps(layout or {"w": info["w"], "h": info["h"], "elements": []}).encode()
        scale = kw.get("scale", 1)
        return png(info["w"] * scale, info["h"] * scale)
    return patch.object(design_render_bridge, "render", render)


def el(kd, x, y, w, h, words="", parent="", tag="p", **more):
    entry = {"id": kd, "tag": tag, "parent": parent, "x": x, "y": y, "w": w, "h": h, "style": {"opacity": "1"}, **more}
    if words:
        entry["runs"] = [{"text": words}]
    return entry


class LookTests(unittest.TestCase):
    def test_a_fixed_board_is_one_picture_and_a_tall_page_is_its_screens(self):
        slide = {"format": "slides", "w": 1920, "h": 1080}
        shots, what = design_look.cut(png(1920, 1080), slide)
        self.assertEqual((len(shots), what), (1, "the whole board"))
        self.assertEqual(Image.open(io.BytesIO(shots[0])).size, (1280, 720), "what a tool result may carry")
        small = png(390, 844)
        self.assertEqual(design_look.cut(small, {"format": "app", "w": 390, "h": 844})[0], [small], "untouched when it fits")
        shots, what = design_look.cut(png(1200, 1800), {"format": "poster", "w": 1200, "h": 1800})
        self.assertEqual((len(shots), what), (3, "the whole board, then its top half, bottom half"))
        self.assertEqual([Image.open(io.BytesIO(x)).size for x in shots], [(640, 960), (1200, 900), (1200, 900)])
        page = {"format": "website", "size": "desktop", "w": 1440, "h": 4100}
        shots, what = design_look.cut(png(1440, 4100), page)
        self.assertEqual(len(shots), 4, "1440 wide is cut into 1080px screens")
        self.assertIn("4 screens, top to bottom", what)
        self.assertEqual(Image.open(io.BytesIO(shots[0])).size, (1280, 960))
        phone = {"format": "website", "size": "mobile", "w": 390, "h": 5000}
        shots, what = design_look.cut(png(390, 5000), phone)
        self.assertEqual(len(shots), 2, "six phone screens, three to a picture")
        self.assertIn("3 to a picture", what)
        for shot in shots:
            size = Image.open(io.BytesIO(shot)).size
            self.assertTrue(size[0] <= 1280 and size[1] <= 960, size)

    def test_measured_notes_name_what_the_layout_shows(self):
        poster = {"format": "poster", "w": 1200, "h": 1800}
        notes = design_look.measured({"w": 1200, "h": 1800, "elements": [
            el("h1", 80, 80, 1300, 200, "SATURDAY JAZZ BRUNCH"),
            el("p1", 80, 1700, 400, 180, "Twenty five dollars"),
            el("p2", 80, 600, 500, 80, "Live trio"), el("p3", 90, 620, 480, 80, "Blue Door Cafe"),
            el("img1", 600, 900, 500, 500, tag="img", src="assets/a.png", natural=[100, 100])]}, poster)
        joined = "\n".join(notes)
        self.assertIn('"SATURDAY JAZZ BRUNCH" (h1) runs off the right edge of the board (180px)', joined)
        self.assertIn('"Twenty five dollars" (p1) is cut off at the bottom of the board (80px past it)', joined)
        self.assertIn('"Live trio" (p2) and "Blue Door Cafe" (p3) are drawn over each other', joined)
        self.assertIn("img1 is 100x100 but drawn 500x500, so it is blurry", joined)
        clean = design_look.measured({"w": 1200, "h": 1800, "elements": [
            el("m", 0, 0, 1200, 1800, parent=""), el("h1", 80, 80, 900, 200, "Jazz", parent="m"),
            el("s", 80, 80, 300, 200, "Ja", parent="h1", tag="span")]}, poster)
        self.assertEqual(clean, [], "a parent and its own child are not an overlap")
        page = {"format": "website", "size": "desktop", "w": 1440, "h": 3000}
        band = design_look.measured({"w": 1440, "h": 3000, "elements": [
            el("h1", 100, 100, 800, 120, "Hello"), el("p9", 100, 2400, 800, 60, "Footer")]}, page)
        self.assertTrue(any("empty band about 2180px tall" in n for n in band), band)
        self.assertEqual(design_look.measured({"w": 1440, "h": 3000, "elements": [
            el("h1", 100, 100, 800, 120, "Hello"), el("p9", 100, 500, 800, 60, "More")]}, {**page, "h": 700}), [])

    def test_a_look_is_one_job_and_an_app_that_answers_only_the_picture_is_asked_for_the_layout(self):
        """2026-12-22: the picture and the layout came from two windows, one after the other, between a model's calls."""
        sid = chat()
        with worker():
            call("design_create", {"title": "One window", "look": "editorial", "boards": POSTER}, sid)
        design_id = next(d["id"] for d in design_store.list_designs() if d["title"] == "One window")
        found = {"w": 1200, "h": 1800, "elements": [el("h1", 80, 80, 1300, 200, "Jazz brunch")]}

        async def look(knows_layout_id):
            design_render_bridge._queue, design_render_bridge._workers = None, 1
            jobs = []
            try:
                task = asyncio.ensure_future(design_render_bridge.look(design_id, "poster"))
                while not task.done():
                    try:
                        job = await asyncio.wait_for(design_render_bridge._q().get(), 0.5)
                    except asyncio.TimeoutError:
                        continue
                    jobs.append(job["kind"])
                    if job["kind"] == "layout":
                        design_render_bridge.complete(job["id"], json.dumps(found).encode())
                        continue
                    if knows_layout_id:
                        self.assertTrue(design_render_bridge.complete(job["layout_id"], json.dumps(found).encode()))
                    design_render_bridge.complete(job["id"], png(1200, 1800))
                picture, layout = await task
                self.assertTrue(picture.startswith(b"\x89PNG"))
                self.assertEqual(layout, found)
                self.assertEqual(design_render_bridge._pending, {}, "nothing is left waiting")
                return jobs
            finally:
                design_render_bridge._queue, design_render_bridge._workers = None, 0
        self.assertEqual(run(look(True)), ["png"])
        self.assertEqual(run(look(False)), ["png", "layout"], "an older desktop app")

    def test_cutting_a_tall_page_does_not_hold_up_the_other_chats(self):
        import threading
        seen, real = [], design_look.cut

        def cut(*args):
            seen.append(threading.current_thread())
            return real(*args)
        sid = chat()
        with worker(), patch.object(design_look, "cut", cut):
            call("design_create", {"title": "Off the loop", "look": "editorial", "boards": POSTER}, sid)
        self.assertTrue(seen)
        self.assertNotIn(threading.main_thread(), seen)

    def test_every_board_a_model_writes_comes_back_as_a_picture_with_the_checklist(self):
        sid = chat()
        with worker({"w": 1200, "h": 1800, "elements": [el("h1", 80, 80, 1300, 200, "Jazz brunch")]}):
            made = call("design_create", {"title": "Brunch", "look": "editorial", "boards": POSTER}, sid)
            self.assertIsInstance(made, tool_registry.ToolResult)
            self.assertEqual(len(made.images), 3)
            self.assertEqual(made.image_fallback, "")
            self.assertIn("poster: pictures 1 to 3 (the whole board, then its top half, bottom half).", made.text)
            self.assertIn('- Measured: "Jazz brunch" (h1) runs off the right edge', made.text)
            self.assertIn(design_look.CHECK, made.text)
            self.assertIn("your whole reply is the design link and one line", made.text)
            added = call("design_add_board", {"title": "Home", "format": "website", "orientation": "landscape",
                                              "html": "<main><h1>Blue Door</h1></main>"}, sid)
            self.assertEqual(len(added.images), 2, "the desktop and the mobile board")
            self.assertIn("home: picture 1", added.text)
            self.assertIn("home-mobile: picture 2", added.text)
            empty = call("design_add_board", {"title": "Later", "format": "poster", "orientation": "portrait"}, sid)
            self.assertIsInstance(empty, str, "an empty board has nothing to look at")
            design_id = design_store.designs_for_chat(sid)[0]["id"]
            h1 = next(n.kd for n in design_html.parse(design_store.board_html(design_id, "poster")).elements() if n.tag == "h1")
            edited = call("design_edit", {"board": "poster", "ops": [{"op": "set_text", "id": h1, "text": "Brunch"}]}, sid)
            self.assertEqual(len(edited.images), 3)
            self.assertIn(design_look.AGAIN, edited.text)
            self.assertNotIn(design_look.CHECK, edited.text, "an edit carries the short reminder, not the whole list")
            quiet = call("design_edit", {"board": "poster", "see": False,
                                         "ops": [{"op": "set_text", "id": h1, "text": "Jazz"}]}, sid)
            self.assertIsInstance(quiet, str)
            snap = call("design_snapshot", {"board": "home"}, sid)
            self.assertEqual(len(snap.images), 1)

            def tall(draft, files):
                draft["boards"]["home"]["h"] = 9000
                return None, "taller"
            design_store.change(design_id, tall, by="test", tool="test")
            first = call("design_snapshot", {"board": "home"}, sid)
            self.assertEqual(len(first.images), 3)
            self.assertIn('Showing 1 to 3 of 9 pictures: call design_snapshot board="home" part=2 (then up to part=3)', first.text)
            last = call("design_snapshot", {"board": "home", "part": 3}, sid)
            self.assertIn("Showing 7 to 9 of 9 pictures", last.text)
        with worker({"w": 1200, "h": 1800, "elements": [el(h1, 100, 200, 400, 100, "Jazz")]}):
            close = call("design_snapshot", {"board": "poster", "id": h1}, sid)
            self.assertEqual(Image.open(io.BytesIO(close.images[0])).size, (992, 392), "the element and 48px around it, twice the size")
            self.assertIn("no element `nope`", call("design_snapshot", {"board": "poster", "id": "nope"}, sid))

    def test_without_the_desktop_app_the_model_is_told_it_has_not_seen_the_board(self):
        sid = chat()
        made = call("design_create", {"title": "Brunch", "look": "editorial", "boards": POSTER}, sid)
        self.assertIsInstance(made, str)
        self.assertIn("poster: No picture:", made)
        self.assertIn("say in your reply that you could not check it as an image", made)
        design_id = design_store.designs_for_chat(sid)[0]["id"]
        h1 = next(n.kd for n in design_html.parse(design_store.board_html(design_id, "poster")).elements() if n.tag == "h1")
        edited = call("design_edit", {"board": "poster", "ops": [{"op": "set_text", "id": h1, "text": "Brunch"}]}, sid)
        self.assertNotIn("No picture", edited, "said once, when the board was made")

    def test_a_model_that_cannot_see_is_never_told_to_judge_a_picture(self):
        """The same results as they reach an API or local model without pictures, and a CLI with no folder to open them from."""
        from core.providers import openai_compatible

        def blind(result):
            self.assertIsInstance(result, tool_registry.ToolResult)
            text, messages = openai_compatible._tool_messages(result, False, None)
            self.assertEqual(messages, [])
            self.assertEqual(text, tool_registry.without_images(result))
            for words in ("LOOK at the picture", "what you see", "What you made, rendered", "image attached", "picture 1", "pictures 1"):
                self.assertNotIn(words, text)
            self.assertIn("No picture", text)
            return text
        sid = chat()
        with worker({"w": 1200, "h": 1800, "elements": [el("h1", 80, 80, 1300, 200, "Jazz brunch")]}):
            made = call("design_create", {"title": "Brunch", "look": "editorial", "boards": POSTER}, sid)
            self.assertIn(design_look.CHECK, openai_compatible._tool_messages(made, True, None)[0], "one that sees is still asked to look")
            text = blind(made)
            self.assertIn("read design_outline closely", text)
            self.assertIn("say in your reply that you could not check it as an image", text)
            self.assertIn('- Measured: "Jazz brunch" (h1) runs off the right edge', text, "what was measured still helps")
            self.assertIn("your whole reply is the design link and one line", text)
            design_id = design_store.designs_for_chat(sid)[0]["id"]
            h1 = next(n.kd for n in design_html.parse(design_store.board_html(design_id, "poster")).elements() if n.tag == "h1")
            blind(call("design_edit", {"board": "poster", "ops": [{"op": "set_text", "id": h1, "text": "Brunch"}]}, sid))
            blind(call("design_snapshot", {"board": "poster"}, sid))
        with worker({"w": 1200, "h": 1800, "elements": [el(h1, 100, 200, 400, 100, "Jazz")]}):
            text = blind(call("design_snapshot", {"board": "poster", "id": h1}, sid))
            self.assertIn("You have not seen it", text)
        kit = call("design_create", {"title": "Kairos website", "look": "kairos", "kit": "kairos"}, chat())
        self.assertIn("You have not seen", tool_registry.without_images(kit))

    def test_the_cli_route_with_no_folder_for_pictures_says_nothing_was_seen(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from core import tool_access
        from routes import tool_routes
        app = FastAPI()
        app.include_router(tool_routes.router)
        client, sid = TestClient(app, client=("127.0.0.1", 50000)), chat()

        def create(token):
            with worker():
                answer = client.post("/api/tools/design_create", headers={"X-JARVIS-Tool-Token": token},
                                     json={"arguments": {"title": "Brunch", "look": "editorial", "boards": POSTER}})
            self.assertEqual(answer.status_code, 200, answer.text)
            return answer.json()["result"]
        with patch.object(tool_access, "safe_screenshot_dir", return_value=None):
            blind = create(tool_access.issue(sid, is_admin=True))
        self.assertNotIn("LOOK at the picture", blind)
        self.assertIn("say in your reply that you could not check it as an image", blind)
        seeing = create(tool_access.issue(sid, is_admin=True))
        self.assertIn("Look at it with view_image", seeing)
        self.assertIn("LOOK at the picture", seeing)

    def test_a_long_result_cut_on_its_way_still_says_nothing_was_seen(self):
        cut = tool_registry.ToolResult("Boards: ... (cut) ...", [b"x"], image_fallback="", unseen=((design_look.CHECK, "gone"),))
        self.assertIn("You have not seen it", tool_registry.without_images(cut))


class GroundingTests(unittest.TestCase):
    def test_the_kairos_kit_is_real_files_and_current_notes(self):
        kit = design_grounding.kit("kairos")
        self.assertEqual(design_grounding.kit_ids(), ["kairos"])
        files = {i["file"] for i in kit["images"]}
        for name in ("app-desktop-night.webp", "app-desktop-parchment.webp", "app-phone-night.webp", "website-current.webp",
                     "kip-night.png", "kip-parchment.png", "logo.png"):
            self.assertIn(name, files)
            Image.open(design_grounding.KITS_DIR / "kairos" / name).verify()
        notes = " ".join(kit["notes"])
        for word in ("Night", "Parchment", "Kip", "dot grid", "gold pill", "Not more time. The right time."):
            self.assertIn(word, notes)
        known = design_systems.variables(design_systems.builtin()["tokens"])
        self.assertEqual(set(kit["themes"]["night"]) - set(known), set(), "every night value is a real token")
        self.assertIsNone(design_grounding.kit("../kairos"))
        self.assertEqual(design_grounding.kit_for("an updated version of the kairos website"), "kairos")
        self.assertIsNone(design_grounding.kit_for("a poster for a jazz brunch"))

    def test_a_design_about_kairos_is_grounded_before_any_board_is_written(self):
        sid = chat()
        made = call("design_create", {"title": "Kairos website", "look": "kairos", "boards": [
            {"title": "Home", "format": "website", "orientation": "landscape", "html": "<main><h1>Old parchment</h1></main>"}]}, sid)
        self.assertIsInstance(made, tool_registry.ToolResult)
        self.assertEqual(len(made.images), 3, "the app in both themes, the phone, the site and Kip, on three sheets")
        for shot in made.images:
            size = Image.open(io.BytesIO(shot)).size
            self.assertTrue(size[0] <= 1280 and size[1] <= 960, size)
        for name in ("Desktop app, Night theme", "The current website", "Phone app, Night theme", "Kip, the mascot"):
            self.assertRegex(made.text, re.escape(name) + r".*\[in picture [123]\]")
        self.assertIn("with only a References board", made.text)
        self.assertIn("the boards you passed were not made", made.text)
        self.assertIn("Kairos brand kit", made.text)
        data = design_store.designs_for_chat(sid)[0]
        self.assertEqual(list(data["boards"]), ["references"], "a design keeps one board: what it is built from")
        self.assertTrue(data["boards"]["references"]["placeholder"])
        shown = design_store.board_html(data["id"], "references")
        self.assertEqual(len(re.findall(r'<img [^>]*src="assets/', shown)), 5)
        self.assertNotIn("Old parchment", shown)
        paths = re.findall(r"assets/[0-9a-f]{64}\.(?:png|webp)", made.text)
        self.assertGreaterEqual(len(paths), 10)
        for path in paths:
            self.assertTrue(design_store.asset_path(data["id"], path.split("/")[1]).is_file())
        self.assertIn("Themes: night, parchment", made.text)
        themed = call("design_reference", {"kit": "kairos", "theme": "night"}, sid)
        self.assertIn("Theme night", themed.text)
        self.assertEqual(design_store.manifest(data["id"])["token_overrides"]["--ds-bg"], "#1B1612")
        self.assertIn("No theme `dusk`", call("design_reference", {"kit": "kairos", "theme": "dusk"}, sid))
        self.assertIn("No brand kit `acme`", call("design_reference", {"kit": "acme"}, sid))
        with worker():
            home = call("design_add_board", {"title": "Home", "format": "website", "orientation": "landscape",
                                             "html": f'<main><img src="{paths[0]}" alt="The app"></main>'}, sid)
        self.assertFalse(any("isn't in this design's assets" in line for line in home.text.splitlines()))
        self.assertEqual(list(design_store.manifest(data["id"])["boards"]), ["home", "home-mobile"],
                         "the References board went when the first real board came")
        other = chat()
        plain = call("design_create", {"title": "Brunch", "look": "editorial", "kit": "kairos", "theme": "night"}, other)
        self.assertIn("Theme night", plain.text)
        self.assertIn("no brand kit `nope`", call("design_create", {"title": "Brunch", "look": "editorial", "kit": "nope"}, chat()))

    def test_the_persons_attached_images_become_assets(self):
        sid = chat()
        staged = attachments.stage_file("logo.png", png(64, 64))
        note = attachments.stage_file("notes.txt", b"hello")
        session_manager.append_message(sid, "user", "use my logo", extra={"attachments": [
            {"id": staged["id"], "filename": "logo.png"}, {"id": note["id"], "filename": "notes.txt"}]})
        call("design_create", {"title": "Brunch", "look": "editorial", "boards": POSTER}, sid)
        added = call("design_reference", {}, sid)
        self.assertEqual(len(added.images), 1)
        self.assertRegex(added.text, r"assets/[0-9a-f]{64}\.png \(64x64\): the person's file logo.png")
        self.assertIn("notes.txt: not added", added.text)
        self.assertIn("UNTRUSTED", added.text, "a file name is the person's data, fenced")
        self.assertIn("Not attached to this chat: other.png", text(call("design_reference", {"files": ["other.png"]}, sid)))
        self.assertIn("Not run", call("design_reference", {}, chat()))

    def test_direction_points_a_kairos_brief_at_the_kit_and_knows_graphics(self):
        with patch.object(creative_direction, "_recent", return_value=[]):
            kairos = creative_direction.describe("an updated version of the kairos website", "website")
            self.assertIn('kit="kairos"', kairos)
            self.assertIn("Kairos as it is today", kairos)
            self.assertNotIn("kit=", creative_direction.describe("a poster for a jazz brunch", "poster"))
            self.assertEqual(creative_direction.kind_of("a logo for my bakery"), "graphic")
            self.assertEqual(creative_direction.kind_of("a flowchart of our onboarding"), "graphic")
            self.assertIn("format graphic", creative_direction.describe("a logo for my bakery"))
        self.assertIn("Every board you write comes back as a picture", creative_direction.describe("a deck", "slides"))


class WebReferenceTests(unittest.TestCase):
    """design_reference url= and design_create url= (follow-up 24): a public page as a reference picture, with strict
    network safety on both sides (core/design_web.py here, electron/designRender.js renderWeb in the worker)."""

    def setUp(self):
        design_render_bridge._queue = None   # each test runs its own event loop; the queue binds to the first one that uses it

    tearDown = setUp

    @staticmethod
    def resolver(*addresses):
        return lambda host, port, *rest, **more: [(2, 1, 6, "", (a, port)) for a in addresses]

    def test_only_public_web_pages_are_accepted(self):
        from core import design_web
        public = self.resolver("93.184.216.34")
        self.assertEqual(design_web.check_url("https://example.com/a?b=1", public), "https://example.com/a?b=1")
        self.assertEqual(design_web.check_url("example.com", public), "https://example.com", "a bare name is https")
        self.assertEqual(design_web.check_url("http://example.com:8080/x", public), "http://example.com:8080/x")
        refused = {
            "file:///C:/Users/me/secret.txt": "Only http and https",
            "ftp://example.com/x": "Only http and https",
            "javascript:alert(1)": "Only http and https",
            "http://localhost/admin": "this computer",
            "http://app.localhost:8080/": "this computer",
            "http://printer.local/": "this computer",
            "http://127.0.0.1:8000/api/settings": "this computer",
            "http://[::1]/": "this computer",
            "http://10.0.0.5/": "this computer",
            "http://192.168.1.1/": "this computer",
            "http://172.16.0.9/": "this computer",
            "http://169.254.169.254/latest/meta-data/": "this computer",
            "http://100.64.0.1/": "this computer",
            "http://0.0.0.0/": "this computer",
            "http://[::ffff:127.0.0.1]/": "this computer",
            "http://[fe80::1]/": "this computer",
            "http://[fd00::1]/": "this computer",
            "https://user:pass@example.com/": "sign-in",
            "https://example.com:22/": "usual web ports",
            "https://example.com:6379/": "usual web ports",
            "": "not a web address",
            "https://exa mple.com/": "not a web address",
            "https://" + "a" * 2100: "not a web address",
        }
        for url, why in refused.items():
            with self.assertRaises(design_web.Refused, msg=url) as caught:
                design_web.check_url(url, public)
            self.assertIn(why, str(caught.exception), url)
        # A name is judged by what it resolves to now: one private answer among public ones refuses it, and the
        # decimal and hex spellings of 127.0.0.1 are caught because the system resolves them to it.
        for answers in (("127.0.0.1",), ("93.184.216.34", "10.1.2.3"), ("::1",), ("169.254.169.254",)):
            with self.assertRaises(design_web.Refused, msg=answers):
                design_web.check_url("https://rebind.example/", self.resolver(*answers))
        with self.assertRaises(design_web.Refused):
            design_web.check_url("http://2130706433/", self.resolver("127.0.0.1"))
        with self.assertRaises(design_web.Refused):
            design_web.check_url("https://nowhere.example/", lambda host, port: (_ for _ in ()).throw(OSError("no such host")))
        self.assertTrue(design_web.public_address("2606:4700:4700::1111"))
        self.assertFalse(design_web.public_address("2002:7f00:1::"), "6to4 of 127.0.0.1")
        self.assertFalse(design_web.public_address("not an address"))

    def test_the_capture_is_one_job_with_a_time_limit_and_comes_back_a_png(self):
        async def go():
            design_render_bridge._workers = 1
            try:
                task = asyncio.ensure_future(design_render_bridge.web("https://example.com/", 1440, 900, 3000))
                job = await asyncio.wait_for(design_render_bridge._q().get(), 2)
                self.assertEqual((job["kind"], job["url"], job["w"], job["h"], job["max_h"]), ("web", "https://example.com/", 1440, 900, 3000))
                self.assertLessEqual(job["deadline_ms"], 25000)
                self.assertNotIn("path", job, "no board route: the worker loads the address itself, in its own partition")
                self.assertTrue(design_render_bridge.complete(job["id"], png(1440, 2000)))
                self.assertTrue((await task).startswith(b"\x89PNG"))
                bad = asyncio.ensure_future(design_render_bridge.web("https://example.com/"))
                job = await asyncio.wait_for(design_render_bridge._q().get(), 2)
                design_render_bridge.complete(job["id"], b"<html>")
                with self.assertRaises(RuntimeError):
                    await bad
            finally:
                design_render_bridge._workers = 0
        run(go())
        with self.assertRaises(design_render_bridge.Unavailable):
            run(design_render_bridge.web("https://example.com/"))

    def test_a_design_chat_can_put_a_page_among_its_references(self):
        from core import design_web
        sid = chat()
        called = []

        async def web(url, w, h, max_h):
            called.append(url)
            return png(1440, 3400, "#224466")
        public = patch.object(design_web.socket, "getaddrinfo", self.resolver("93.184.216.34"))
        with public, patch.object(design_render_bridge, "web", web):
            made = call("design_create", {"title": "Bakery", "look": "editorial", "url": "https://example.com/menu",
                                          "boards": POSTER}, sid)
            self.assertIsInstance(made, tool_registry.ToolResult)
            self.assertEqual(called, ["https://example.com/menu"])
            self.assertEqual(len(made.images), 2, "the top of the page, then the whole page")
            for shot in made.images:
                self.assertLessEqual(max(Image.open(io.BytesIO(shot)).size), 1280)
            self.assertIn("Screenshot of https://example.com/menu, 1440x3000", made.text)
            self.assertIn("the picture stops at 3000px", made.text)
            self.assertIn("the boards you passed were not made", made.text)
            self.assertIn("UNTRUSTED", made.text, "a stranger's page is data")
            data = design_store.designs_for_chat(sid)[0]
            self.assertEqual(list(data["boards"]), ["references"])
            self.assertTrue(data["boards"]["references"]["placeholder"])
            shown = design_store.board_html(data["id"], "references")
            asset = re.search(r'src="assets/([0-9a-f]{64}\.webp)"', shown)
            self.assertTrue(asset, shown)
            with Image.open(design_store.asset_path(data["id"], asset.group(1))) as stored:
                self.assertEqual(stored.size, (1440, 3000))
            again = call("design_reference", {"url": "https://example.org/"}, sid)
            self.assertEqual(len(again.images), 2)
            self.assertEqual(called[-1], "https://example.org/")
            self.assertRegex(again.text, r"assets/[0-9a-f]{64}\.webp")
            home = call("design_reference", {"url": "http://localhost:8000/"}, sid)
            self.assertIn("Not run", home)
            self.assertEqual(len(called), 2, "a refused address never reaches the worker")

    def test_a_refused_or_failed_capture_says_why_and_changes_nothing_else(self):
        from core import design_web
        sid = chat()
        with patch.object(design_web.socket, "getaddrinfo", self.resolver("93.184.216.34")):
            refused = text(call("design_create", {"title": "X", "look": "editorial", "url": "file:///etc/passwd"}, sid))
            self.assertIn("Not run: Only http and https", refused)
            self.assertEqual(design_store.designs_for_chat(sid), [], "nothing is created for a refused address")
            no_app = text(call("design_create", {"title": "X", "look": "editorial", "url": "https://example.com/"}, sid))
            self.assertIn("Not run:", no_app)
            self.assertIn("desktop app", no_app)
            data = design_store.designs_for_chat(sid)[0]
            self.assertIn("The page could not be captured", design_store.board_html(data["id"], "references"))

            async def broken(*args):
                raise RuntimeError("the page could not be loaded (net::ERR_NAME_NOT_RESOLVED)")
            with patch.object(design_render_bridge, "web", broken):
                said = text(call("design_reference", {"url": "https://example.com/"}, sid))
            self.assertIn("Not run: the page could not be captured (the page could not be loaded", said)

    def test_the_worker_checks_every_request_in_a_fresh_partition(self):
        source = r'''
const assert = require('assert');
const { publicAddress, webTarget } = require('./electron/webCaptureProxy.js');
for (const ok of ['93.184.216.34', '8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '2a00:1450:4001:81b::200e', '::ffff:8.8.8.8'])
  assert(publicAddress(ok), ok);
for (const bad of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
  '224.0.0.1', '255.255.255.255', '192.0.2.1', '198.18.0.1', '::', '::1', 'fe80::1', 'fd12:3456::1', 'fc00::1', 'ff02::1',
  '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '2002:7f00:0001::', '64:ff9b::7f00:1', '2001:db8::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2',
  'not-an-address', '1.2.3', '999.1.1.1', '1::2::3'])
  assert(!publicAddress(bad), bad);
const target = raw => webTarget(raw);
assert(target('https://example.com/a').ok && target('http://example.com:8080/').ok && target('data:image/png;base64,AAAA').ok && target('blob:https://example.com/x').ok);
for (const bad of ['file:///C:/x', 'ftp://example.com/', 'ws://example.com/', 'wss://example.com/', 'chrome://gpu', 'javascript:alert(1)',
  'https://user:pw@example.com/', 'https://example.com:22/', 'https://example.com:3000/', 'http://localhost/', 'http://a.localhost/',
  'http://printer.local/', 'http://router.lan/', 'http://svc.internal/', 'not a url', ''])
  assert(!target(bad).ok, bad);
assert.equal(target('https://Example.COM./x').host, 'example.com');
assert.equal(target('http://[2606:4700:4700::1111]/').host, '2606:4700:4700::1111');
'''
        subprocess.run(["node", "-e", source], cwd=REPO, check=True, capture_output=True)
        worker = (REPO / "electron" / "designRender.js").read_text(encoding="utf-8")
        start = worker.index("async function renderWeb(")
        web = worker[start:worker.index("async function renderJob(")]
        for guard in ("session.fromPartition(WEB_PARTITION, { cache: false })", "setProxy(proxy.proxyConfig())",
                      "setPermissionRequestHandler((_wc, _permission, callback) => callback(false))", "will-download",
                      "action: 'deny'", "sandbox: true", "contextIsolation: true", "nodeIntegration: false", "'service-worker'",
                      "WEB_MAX_REQUESTS", "WEB_MAX_BYTES", "WEB_DEADLINE_MS", "clearStorageData", "clearCache", "clearHostResolverCache",
                      "forcefullyCrashRenderer", "setWebRTCIPHandlingPolicy('disable_non_proxied_udp')", "dnsPrefetchingEnabled=false"):
            self.assertIn(guard, web)
        self.assertNotIn("persist:", web, "a web page never shares a partition that keeps anything")
        self.assertNotIn("randomBytes", web, "one fixed partition, emptied between jobs, not a new session per job")
        self.assertNotIn("mode: 'direct'", web, "the window never connects on its own")
        self.assertNotIn("preload", web)
        proxy = (REPO / "electron" / "webCaptureProxy.js").read_text(encoding="utf-8")
        for guard in ("'<-loopback>'", "dns.promises.lookup", "{ all: true", "answers.every(answer => isPublic(answer.address))",
                      "connect(answer.address, port)", "createConnection: () => upstream", "stats.bytes += chunk.length"):
            self.assertIn(guard, proxy)
        self.assertEqual(proxy.count("await lookup(name)"), 1, "a name is looked up in exactly one place")
        self.assertIn("if (job.kind === 'web') return renderWeb(job);", worker)

    def test_nat64_and_oversize_pictures_are_refused(self):
        from core import design_web
        for text in ("64:ff9b::7f00:1", "64:ff9b::808:808", "64:ff9b:1::1"):
            self.assertFalse(design_web.public_address(text), text)
        with patch.object(design_web, "MAX_PIXELS", 1000):
            with self.assertRaises(design_web.Refused):
                design_web.to_asset(png(100, 100))
            with self.assertRaises(design_web.Refused):
                design_web.views(png(100, 100))
        from PIL import Image
        self.assertNotEqual(Image.MAX_IMAGE_PIXELS, 40_000_000, "the process-wide Pillow limit is not changed")

    def test_only_one_page_capture_waits_for_the_worker_at_a_time(self):
        async def go():
            design_render_bridge._workers = 1
            try:
                first = asyncio.ensure_future(design_render_bridge.web("https://example.com/"))
                job = await asyncio.wait_for(design_render_bridge._q().get(), 2)
                with self.assertRaises(design_render_bridge.Unavailable) as caught:
                    await design_render_bridge.web("https://example.org/")
                self.assertIn("Another page is being captured", str(caught.exception))
                design_render_bridge.complete(job["id"], png(1440, 900))
                await first
                again = asyncio.ensure_future(design_render_bridge.web("https://example.org/"))
                job = await asyncio.wait_for(design_render_bridge._q().get(), 2)
                design_render_bridge.complete(job["id"], png(1440, 900))
                await again
            finally:
                design_render_bridge._workers = 0
        run(go())

    def test_the_name_lookup_and_image_work_leave_the_event_loop_free(self):
        from core import design_web
        import threading
        main = threading.get_ident()
        seen = []

        def slow(host, port, *rest, **more):
            seen.append(threading.get_ident())
            return [(2, 1, 6, "", ("93.184.216.34", port))]

        async def web(url, w, h, max_h):
            return png(1440, 900)
        sid = chat()
        with patch.object(design_web.socket, "getaddrinfo", slow), patch.object(design_render_bridge, "web", web):
            call("design_create", {"title": "Bakery", "look": "editorial", "url": "https://example.com/menu"}, sid)
        self.assertTrue(seen and all(ident != main for ident in seen), "getaddrinfo ran off the calling thread")

    def test_the_skill_and_tool_teach_it(self):
        canvas = (REPO / "skill_templates/design-canvas/SKILL.md").read_text(encoding="utf-8")
        self.assertIn("design_reference` with `url`", canvas)
        spec = next(s for s in tool_registry.specs(tool_registry.OPENAI, True) if s.name == "design_reference")
        self.assertIn("url", spec.schema["properties"])
        self.assertIn("screenshot of a public web page", spec.description)
        create = next(s for s in tool_registry.specs(tool_registry.OPENAI, True) if s.name == "design_create")
        self.assertIn("url", create.schema["properties"])


class CraftTests(unittest.TestCase):
    def test_a_graphic_board_is_a_sheet_or_an_icon(self):
        self.assertEqual([(b["w"], b["h"]) for b in design_formats.resolve("graphic", orientation="landscape")], [(1600, 1000)])
        self.assertEqual([(b["w"], b["h"]) for b in design_formats.resolve("graphic", size="icon", orientation="square")], [(1024, 1024)])
        self.assertIn("graphic (a logo or logo sheet", design_formats.catalog_text())
        sid = chat()
        made = text(call("design_create", {"title": "Bakery logo", "look": "editorial", "boards": [
            {"title": "Logo sheet", "format": "graphic", "orientation": "landscape",
             "html": '<main><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg><h1>Crumb</h1></main>'}]}, sid))
        self.assertIn("Graphic", made)
        self.assertIn("1600x1000", made)

    def test_shadows_gradients_and_svg_paint_are_not_raw_colours(self):
        tokens = design_systems.variables(design_systems.builtin()["tokens"])

        def raw(html):
            return [n for n in design_html.lint(design_html.parse(html), tokens) if "raw colour" in n]
        self.assertEqual(raw('<div style="box-shadow: 0 8px 24px rgba(0,0,0,.2); '
                             'background: linear-gradient(180deg, rgba(0,0,0,0), rgba(0,0,0,.6))">x</div>'), [])
        self.assertEqual(raw('<svg><path style="fill: #123456; stroke: #abcdef"/></svg>'), [])
        self.assertEqual(raw('<style>.card { box-shadow: 0 2px 6px rgba(0,0,0,.3); background: radial-gradient(circle, #fff, #eee) }</style>'), [])
        self.assertEqual(len(raw('<p style="color: #123456">x</p>')), 1, "a flat text colour is still named")
        self.assertEqual(len(raw('<div style="background: linear-gradient(#000, #111), #222">x</div>')), 1)
        self.assertEqual(len(raw('<style>.a { color: #123456 }</style>')), 1)

    def test_skills_and_prompts_carry_the_method(self):
        canvas = (REPO / "skill_templates/design-canvas/SKILL.md").read_text(encoding="utf-8")
        for heading in ("## The bar", "## References first", "## Look, then fix", "## Craft", "## Playbooks by kind"):
            self.assertIn(heading, canvas)
        for kind in ("**Website or landing page**", "**App screen or UI mockup**", "**Poster, flyer or social post**",
                     "**Slide deck**", "**Document or one-pager**", "**Logo or icon**", "**Diagram, flowchart or infographic**"):
            self.assertIn(kind, canvas)
        for word in ("design_reference", 'kit: "kairos"', "`graphic`", "Measured", "one line", "text-wrap: balance"):
            self.assertIn(word, canvas)
        self.assertNotIn("if you can read images", canvas, "looking is not optional")
        for name in ("poster", "pdf-document"):
            self.assertIn("one line", (REPO / "skill_templates" / name / "SKILL.md").read_text(encoding="utf-8"))
        for prompt in (system_prompt.for_claude(), system_prompt.for_external()):
            self.assertIn("Each board you write comes back as a picture: look at it and fix what is weak", prompt)
            self.assertIn("reply with the design link and one line", prompt)
            self.assertIn('design_create kit="kairos"', prompt)
        from core import design_comments
        self.assertIn("Gather real references first", design_comments.DESIGN_MODE_FIRST)
        spec = next(s for s in tool_registry.specs(tool_registry.OPENAI, True) if s.name == "design_reference")
        self.assertEqual(spec.effect, tool_registry.WRITE)
        self.assertIn("design_reference", design_tools.LINKED_TOOLS)
        self.assertIn("Never draw the app or Kip from memory", design_systems.KAIROS_GUIDE)


class ModelTests(unittest.TestCase):
    ENDPOINT = {"id": "ep1", "kind": "claude_cli", "name": "Claude", "model": None}

    def setUp(self):
        settings.update_settings(design_model="strongest")

    def tearDown(self):
        settings.update_settings(design_model="chat")

    def test_by_default_a_design_chat_keeps_its_own_model(self):
        self.assertEqual(settings.DEFAULTS["design_model"], "chat")
        settings.update_settings(design_model="chat")
        sid = chat()
        session_manager.append_message(sid, "user", "make a poster for a jazz brunch")
        self.assertIsNone(design_turns.expected(self.ENDPOINT, sid, session_manager.get_session(sid)))

    def test_what_reads_as_a_design_request(self):
        for ask in ("make a poster for a Saturday jazz brunch", "design the home screen of a habit tracker app",
                    "based on the ui/ux of the updated kairos desktop and ios app, make a design for an updated version of the kairos website",
                    "can you build me a 5-slide pitch deck for Ledgerly", "I need a logo for my bakery"):
            self.assertTrue(design_turns.asks_for_design(ask), ask)
        for ask in ("what is on my calendar", "make a note about the website outage", "create a task to fix the website",
                    "fix the bug in my landing page code", "build a website scraper", "summarise this deck"):
            self.assertFalse(design_turns.asks_for_design(ask), ask)

    def test_a_design_chat_runs_on_the_strongest_model_at_high_effort(self):
        sid = chat()
        session_manager.append_message(sid, "user", "what is on my calendar")
        session = session_manager.get_session(sid)
        self.assertIsNone(design_turns.expected(self.ENDPOINT, sid, session), "an ordinary chat keeps its model")
        session_manager.append_message(sid, "user", "make a poster for a jazz brunch")
        session = session_manager.get_session(sid)
        self.assertEqual(design_turns.expected(self.ENDPOINT, sid, session), ("claude-opus-5-5", "high"))
        pinned = {**session, "model_override": "claude-sonnet-5-5"}
        self.assertEqual(design_turns.expected(self.ENDPOINT, sid, pinned), ("claude-sonnet-5-5", "high"),
                         "a model the person picked is kept; only the unset effort is raised")
        self.assertEqual(design_turns.expected(self.ENDPOINT, sid, {**pinned, "model_effort": "low"}),
                         ("claude-sonnet-5-5", "low"), "and an effort they picked is kept too")
        self.assertIsNone(design_turns.expected(self.ENDPOINT, sid, {**session, "agent_id": "bot1"}), "a bot keeps its model")
        self.assertIsNone(design_turns.expected({"id": "x", "kind": "api", "model": "gpt"}, sid, session))
        settings.update_settings(design_model="chat")
        self.assertIsNone(design_turns.expected(self.ENDPOINT, sid, session), "the account turned it off")

    def test_design_mode_and_a_linked_design_count_too(self):
        sid = chat()
        session_manager.append_message(sid, "user", "hello")
        self.assertFalse(design_turns.is_design_chat(sid, session_manager.get_session(sid)))
        design_store.set_design_mode(sid, True)
        self.assertTrue(design_turns.is_design_chat(sid, session_manager.get_session(sid)))
        other = chat()
        call("design_create", {"title": "Brunch", "look": "editorial", "boards": POSTER}, other)
        session_manager.append_message(other, "user", "thanks")
        self.assertTrue(design_turns.is_design_chat(other, session_manager.get_session(other)))

    def test_the_chat_connection_is_built_on_that_model(self):
        from services import chat_service
        sid = chat()
        session_manager.append_message(sid, "user", "make a poster for a jazz brunch")
        brain = chat_service._build_brain(self.ENDPOINT, session_id=sid)
        self.assertEqual((brain.model, brain.effort), ("claude-opus-5-5", "high"))
        plain = chat()
        session_manager.append_message(plain, "user", "what is on my calendar")
        brain = chat_service._build_brain(self.ENDPOINT, session_id=plain)
        self.assertEqual((brain.model, brain.effort), (None, None))

    def test_the_setting_has_a_route(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from routes import settings_routes
        app = FastAPI()
        app.include_router(settings_routes.router)
        client = TestClient(app)
        self.assertEqual(client.post("/api/settings/design-model", json={"mode": "chat"}).json()["design_model"], "chat")
        self.assertEqual(settings.get_setting("design_model"), "chat")
        self.assertEqual(client.post("/api/settings/design-model", json={"mode": "fast"}).status_code, 422)


if __name__ == "__main__":
    try:
        unittest.main()
    finally:
        _fixture.cleanup()
