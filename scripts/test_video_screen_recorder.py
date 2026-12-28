"""A screen recording from the approved plan to the stored recording (core/video_screen_recorder.py), with a stand-in for the
desktop app's recorder: what the job carries, pictures arriving in order, the look at each field before anything is typed, and
nothing left behind when it fails, is refused or is stopped. The real window: scripts/screen-recorder-checks.cjs.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_video_screen_recorder.py
"""
import asyncio
import base64
import io
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import test_video_motion_media as base  # noqa: E402  (its temp data and project helper)
from core import (chat_makes, design_render_bridge as bridge, design_store, host_features, tool_registry, video_recordings,  # noqa: E402
                  video_screen_gate, video_screen_recorder as recorder, video_store)

MESSAGE = {"tag": "textarea", "type": "textarea", "autocomplete": "", "names": ["Message"]}
STEPS = [{"do": "open"}, {"do": "type", "target": {"role": "textbox", "name": "Message"}, "text": "Plan my week"}, {"do": "mark", "name": "typed"}]


def picture(shade, size=(2560, 1440)):
    from PIL import Image
    out = io.BytesIO()
    Image.new("RGB", size, (shade, 40, 90)).save(out, "JPEG")
    return base64.b64encode(out.getvalue()).decode()


class Case(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(host_features, "enabled", lambda name: name == recorder.FEATURE))
        self.enterContext(patch.object(design_store, "chat_key", lambda session_id, agent_id=None: session_id))
        self.enterContext(patch.multiple(bridge, _queue=None, _workers=1, _pending={}, _talks={}))
        self.ctx = SimpleNamespace(session_id="chat-alice", agent_id=None)
        self.video = base.make()

    async def record(self, worker, steps=STEPS, source="demo", **over):
        """`worker(job, post)` plays the desktop app; the plan passes the gate as at Full."""
        async def yes(args, ctx):
            return video_screen_gate.steps.plan(args, session_id=ctx.session_id)

        async def play():
            job = await bridge._q().get()
            post = lambda packet=None, part=None, error=None: bridge.complete_talk(job["id"], json.dumps(packet).encode() if packet is not None else b"", part, error)  # noqa: E731
            self.job = job
            try:
                await worker(job, post)
            except AssertionError as error:         # a stand-in that saw something wrong ends the test, not the wait
                self.wrong = error
                await post(error="the stand-in stopped")
        self.wrong, bridge._queue = None, None      # a queue belongs to one event loop
        playing = asyncio.ensure_future(play())
        try:
            with patch.object(video_screen_gate, "approved", AsyncMock(side_effect=yes)) as self.gate:
                return await asyncio.wait_for(recorder.record({"video_id": self.video["id"], "source": source, "steps": steps, **over}, self.ctx), 20)
        finally:
            playing.cancel()
            if self.wrong:
                raise self.wrong

    def left(self):
        folder = video_recordings._folder(self.video["id"])
        return sorted(p.name for p in folder.iterdir()) if folder.is_dir() else []


async def whole(job, post):
    a, b = picture(10), picture(200)
    assert (await post({"frames": [[a, 640, 590], [None, 640, 580]]}, 0)) == {"ok": True}
    assert (await post({"field": MESSAGE, "step": 1}, 1)) == {"ok": True, "problem": None}
    assert (await post({"frames": [[b, 300, 200]]}, 2)) == {"ok": True}
    await post({"frames": 3, "events": [{"t": .05, "kind": "key", "target": {"name": "Message", "role": "textbox", "box": [10, 10, 200, 40]}}],
                "marks": [{"name": "typed", "t": .1}], "hidden": 0})


class Recorder(Case):
    def test_an_approved_plan_becomes_a_recording_of_the_video(self):
        made = asyncio.run(self.record(whole))
        self.gate.assert_awaited_once()
        self.assertEqual({k: self.job[k] for k in ("kind", "source", "view", "fps")},
                         {"kind": "record", "source": {"kind": "demo"}, "view": {"width": 1280, "height": 720, "scale": 2}, "fps": 60})
        self.assertEqual([s["do"] for s in self.job["steps"]], ["open", "type", "mark"])
        kept = video_recordings._get(self.video["id"], made["id"])
        self.assertEqual((kept["frames"], kept["pictures"], kept["index"], kept["size"]), (3, 2, [0, 0, 1], [2560, 1440]))
        self.assertEqual(kept["pointer"], [[640, 590], [640, 580], [300, 200]])
        self.assertEqual(kept["marks"], [{"name": "typed", "t": .1}])
        self.assertEqual(self.left(), [made["id"]])

    def test_an_app_is_opened_at_the_version_that_was_approved(self):
        with patch.object(chat_makes, "require_chat", lambda mid, sid: {"id": mid, "type": "app", "title": "Planner", "latest": 4}):
            asyncio.run(self.record(whole, source={"kind": "make", "id": "a1b2c3d4e5f6"}))
        self.assertEqual(self.job["source"], {"kind": "make", "path": "/api/makes/a1b2c3d4e5f6/frame?v=4&channel=kscreena1b2c3"})

    def test_a_private_field_is_refused_before_anything_is_typed(self):
        said = []

        async def worker(job, post):
            for part, field in enumerate([{**MESSAGE, "tag": "input", "type": "password"}, None, {**MESSAGE, "names": ["One-time code"]}, MESSAGE]):
                said.append(await post({"field": field, "step": 1}, part))
            await post(error="step 2: " + said[0]["problem"])
        with self.assertRaisesRegex(ValueError, "typed by the person"):
            asyncio.run(self.record(worker))
        self.assertEqual([bool(s["problem"]) for s in said], [True, True, True, False])
        self.assertEqual(self.left(), [])

    def test_a_code_typed_in_pieces_is_seen_whole(self):
        said, field = [], {"tag": "input", "type": "text", "autocomplete": "", "names": ["Postal code"]}

        async def worker(job, post):
            said.extend([await post({"field": field, "step": n}, n - 1) for n in (1, 2)])
            await post(error="stopped")
        steps = [{"do": "open"}, {"do": "type", "target": "textbox First", "text": "48"}, {"do": "type", "target": "textbox Second", "text": "21"}]
        with self.assertRaises(ValueError):
            asyncio.run(self.record(worker, steps))
        self.assertEqual([bool(s["problem"]) for s in said], [False, True])

    def test_only_a_typing_step_of_the_plan_can_be_asked_about(self):
        for step in (0, 2, 9, -1, True, "1", None):
            async def worker(job, post):
                self.assertFalse((await post({"field": MESSAGE, "step": step}, 0))["ok"])
            with self.assertRaises(ValueError):
                asyncio.run(self.record(worker))

    def test_parts_out_of_order_or_unreadable_end_it(self):
        good = picture(10)
        for packet, part in (({"frames": [[good, 1, 1]]}, 1), ({"frames": [[good, 1, 1]]}, True), ({"frames": []}, 0), ({"frames": [[None, 1, 1]]}, 0),
                             ({"frames": [["%%", 1, 1]]}, 0), ({"frames": [[good, 1]]}, 0), ({"frames": [[good, 1, 1]] * 9}, 0), ([], 0), ({"other": 1}, 0)):
            async def worker(job, post):
                self.assertFalse((await post(packet, part))["ok"])
            with self.assertRaises(ValueError, msg=str(packet)[:60]):
                asyncio.run(self.record(worker))
            self.assertEqual(self.left(), [])

    def test_an_end_that_does_not_match_what_arrived_is_no_recording(self):
        async def worker(job, post):
            await post({"frames": [[picture(10), 1, 1]]}, 0)
            await post({"frames": 2, "events": [], "marks": [], "hidden": 0})
        with self.assertRaisesRegex(ValueError, "not every picture"):
            asyncio.run(self.record(worker))
        self.assertEqual(self.left(), [])

    def test_what_went_wrong_in_the_window_is_said(self):
        async def worker(job, post):
            await post({"frames": [[picture(10), 1, 1]]}, 0)
            await post(error='step 2: the page has no textbox called "Message". It has: Search')
        with self.assertRaisesRegex(ValueError, "It has: Search"):
            asyncio.run(self.record(worker))
        self.assertEqual(self.left(), [])

    def test_a_stopped_recording_closes_its_window_and_leaves_nothing(self):
        async def go():
            started = asyncio.Event()

            async def worker(job, post):
                await post({"frames": [[picture(10), 1, 1]]}, 0)
                started.set()
                await asyncio.sleep(30)
            task = asyncio.ensure_future(self.record(worker))
            await started.wait()
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertEqual(await bridge._q().get(), {"id": self.job["id"], "kind": "cancel"})
            self.assertFalse((await bridge.complete_talk(self.job["id"], b"{}", 1))["ok"])
        asyncio.run(go())
        self.assertEqual(self.left(), [])

    def test_nothing_runs_when_it_is_off_without_the_desktop_app_or_without_a_yes(self):
        never = AsyncMock(side_effect=AssertionError("no job may be made"))
        with patch.object(host_features, "enabled", lambda name: False), self.assertRaises(bridge.Unavailable):
            asyncio.run(self.record(never))
        self.gate.assert_not_awaited()
        bridge._workers = 0
        with self.assertRaisesRegex(bridge.Unavailable, "desktop app"):
            asyncio.run(self.record(never))
        bridge._workers = 1
        with patch.object(video_screen_gate, "approved", AsyncMock(side_effect=ValueError("the recording was not allowed."))), \
                patch.object(bridge, "talk", never), self.assertRaisesRegex(ValueError, "not allowed"):
            asyncio.run(recorder.record({"video_id": self.video["id"], "source": "demo", "steps": STEPS}, self.ctx))
        self.assertEqual(self.left(), [])

    def test_another_chats_video_is_not_recorded_into(self):
        self.ctx.session_id = "chat-bob"
        with self.assertRaises((LookupError, video_store.AccessError)):
            asyncio.run(self.record(AsyncMock(side_effect=AssertionError)))
        self.gate.assert_not_awaited()

    def test_it_is_offered_and_switched_off_offered_nowhere(self):
        self.assertIs(host_features.FEATURES[recorder.FEATURE], True, "on for everyone")
        self.assertIn(video_screen_gate.TOOL, {s["function"]["name"] for s in tool_registry.openai_tools(session_id="chat-alice")})
        with patch.object(host_features, "enabled", lambda name: False):
            self.assertNotIn(video_screen_gate.TOOL, {s["function"]["name"] for s in tool_registry.openai_tools(session_id="chat-alice")})
            self.assertIn("switched off", asyncio.run(tool_registry._REGISTRY[video_screen_gate.TOOL].handler({"beat_id": "x"}, self.ctx)))


if __name__ == "__main__":
    unittest.main(verbosity=2)
