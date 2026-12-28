"""The look-and-fix loop (Studio Film and Video Upgrade, S6): its control with a stand-in reviewer, the shot-by-shot
workprint with a stand-in render worker and the real encoder, the model route, the estimate, the routes and the tool.

Needs FFmpeg and FFprobe on the machine (Kairos never installs them); the render tests skip without them. No Electron,
no network, no model: the reviewer is a function here.
"""
import asyncio
import base64
import io
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
fixture = TestDataDirectory(prefix="video-lookfix-test-")
os.environ["JARVIS_DATA_DIR"] = fixture.name
from PIL import Image
from fastapi import FastAPI
from fastapi.testclient import TestClient
from core import (design_render_bridge as bridge, ffmpeg_tools, model_endpoints, tool_registry, video_delivery, video_lookfix, video_render,
                  video_shotcache, video_store, video_tools)
from core.middleware import require_user
from routes import video_routes

READY = bool(ffmpeg_tools.find() and ffmpeg_tools.ffprobe())
COLOURS = [(200, 40, 40), (40, 160, 60), (40, 60, 200), (220, 200, 40), (160, 40, 160), (40, 180, 180)]
_jpegs = {}


def jpeg(size, colour):
    key = (size, colour)
    if key not in _jpegs:
        out = io.BytesIO()
        Image.new("RGB", size, colour).save(out, "JPEG", quality=90)
        _jpegs[key] = out.getvalue()
    return _jpegs[key]


def make(n=4, **changes):
    beats = [{"id": f"b{i + 1}", "kind": "title", "bars": .5, "text": f"Shot {i + 1}"} for i in range(n - 1)]
    beats.append({"id": "end", "kind": "end", "bars": .5, "text": "The end"})
    p = {"title": "Look test", "look": "sport", "bpm": 120, "fps": 30, "aspects": ["16:9"], "beats": beats,
         "music": {"mood": "calm", "volume": .7}, **changes}
    return video_store.create(**p, owner="alice", chat_key_="chat-alice")


def answer(*findings, well="The pacing works."):
    return json.dumps({"findings": list(findings), "looked_well": well})


def finding(beat="b2", severity="noticeable", ops=None, what="The title is hard to read against the background.", time=1.5):
    return {"beat": beat, "time": time, "picture": "Picture 1, row 1", "what": what, "severity": severity, "fix": "Shorter title.",
            "ops": ops if ops is not None else []}


class Worker:
    """The render worker's part: every video job it is sent, half-size frames coloured by the beat each frame starts in."""
    def __init__(self, stream, project_of):
        self.stream, self.jobs, self.project_of = stream, [], project_of

    async def run(self):
        while True:
            packet = {}
            while packet.get("kind") != "video":
                line = await anext(self.stream)
                packet = json.loads(line.split("data: ")[1]) if "data: " in line else {}
            self.jobs.append(packet)
            first, count = packet.get("first", 0), packet.get("count", packet["frames"])
            size = (packet["w"] // 2, packet["h"] // 2) if packet.get("scale") == .5 else (packet["w"], packet["h"])
            frames = [base64.b64encode(jpeg(size, COLOURS[(first // 30) % len(COLOURS)])).decode()] * count
            for part, offset in enumerate(range(0, count, 15)):
                raw = json.dumps({"frames": frames[offset:offset + 15], "layouts": []}).encode()
                await bridge.complete_video(packet["id"], raw, part)
            await bridge.complete_video(packet["id"], json.dumps({"frames": count}).encode())

    def shots(self):
        """The shots each job drew, by its first frame (30 frames a beat here)."""
        return [j.get("first", 0) // 30 for j in self.jobs]


class Spans(unittest.TestCase):
    def test_one_span_per_shot_covers_every_frame_once(self):
        p = make(5)
        p["beats"][1]["bars"] = .37      # a beat that does not end on a frame
        spans = video_shotcache.spans(p)
        self.assertEqual([s["id"] for s in spans], [b["id"] for b in p["beats"]])
        self.assertEqual(spans[0]["first_frame"], 0)
        for a, b in zip(spans, spans[1:]):
            self.assertEqual(a["first_frame"] + a["frames"], b["first_frame"])
        self.assertEqual(sum(s["frames"] for s in spans), video_store.frame_count(p))

    def test_an_edit_changes_its_shot_and_neighbours_keys_only(self):
        p = make(5)
        before = video_shotcache.keys(p, "16:9", "libx264")
        p2 = json.loads(json.dumps(p))
        p2["beats"][2]["text"] = "Changed"
        after = video_shotcache.keys(p2, "16:9", "libx264")
        self.assertEqual([a == b for a, b in zip(before, after)], [True, False, False, False, True])
        self.assertNotEqual(before, video_shotcache.keys(p, "16:9", "h264_nvenc"), "an encoder change draws every shot again")
        self.assertNotEqual(before[0], video_shotcache.keys(p, "9:16", "libx264")[0] if "9:16" in video_store.ASPECTS else None)


class Parse(unittest.TestCase):
    def test_findings_are_cleaned_and_bounded(self):
        p = make()
        found = video_lookfix.parse("Here you go: " + answer(finding(), finding(beat="nope", severity="awful", time=99)), p)
        self.assertEqual([f["id"] for f in found], ["f1", "f2"])
        self.assertEqual(found[1]["beat"], None, "an unknown beat id is dropped, not trusted")
        self.assertEqual(found[1]["severity"], "noticeable", "an unknown severity still counts")
        self.assertEqual(found[1]["time"], video_store.duration(p))
        for bad in ("no json at all", "{not json", json.dumps({"reply": "hi"})):
            with self.assertRaises(ValueError):
                video_lookfix.parse(bad, p)

    def test_guarded_edits_never_touch_the_look_cast_or_flat_people(self):
        p = make()
        found = [dict(finding(ops=[{"op": "project", "field": "look", "value": "nordic"}]), id="f1"),
                 dict(finding(ops=[{"op": "project", "field": "cast", "value": []}]), id="f2"),
                 dict(finding(ops=[{"op": "set", "id": "b1", "field": "scene", "value": {"cast": [{"form": "flat"}]}}]), id="f3"),
                 dict(finding(ops=[{"op": "clip_add", "track": "t", "clip": {}}]), id="f4"),
                 dict(finding(ops=[{"op": "set", "id": "b1", "field": "text", "value": "Shot 1"}]), id="f5"),
                 dict(finding(severity="minor", ops=[{"op": "set", "id": "b1", "field": "text", "value": "Minor"}]), id="f6")]
        for f in found:
            f["source"] = "looked"
        self.assertIsNone(video_lookfix.apply(p, found), "nothing applies")
        self.assertTrue(all(f["edit"].startswith("refused") for f in found[:5]), [f["edit"] for f in found])
        self.assertIn("flat-people", found[2]["edit"])
        self.assertIn("change nothing", found[4]["edit"])
        self.assertEqual(found[5]["edit"], "none", "a minor finding is never edited")


def film(**changes):
    """Three film shots: mist with a hand, a pink ruler over a purple galaxy, a wordmark."""
    beats = [{"id": "hand", "kind": "shot", "shot": {"seconds": 1, "environment": "mist", "subject": {"kind": "hand"}}},
             {"id": "ruler", "kind": "shot", "shot": {"seconds": 1, "environment": "galaxy", "tint": "#8a3df0",
                                                      "subject": {"kind": "ruler", "color": "#ff4f9e", "scale": 3.4}}},
             {"id": "mark", "kind": "shot", "text": "KAIROS", "shot": {"seconds": 1, "environment": "void", "text_at": 0}}]
    return video_store.create(**{"title": "Ruler film", "look": "kairos", "bpm": 120, "fps": 30, "aspects": ["16:9"], "beats": beats,
                                 "music": {"mood": "calm", "volume": .6}, **changes}, owner="alice", chat_key_="chat-film")


def shot_op(project, beat, **changes):
    """A set operation on a film shot that copies its current shot and changes some fields (subject fields by subject_*)."""
    value = json.loads(json.dumps(next(b for b in project["beats"] if b["id"] == beat)["shot"]))
    for key, v in changes.items():
        if key.startswith("subject_"):
            value["subject"][key[8:]] = v
        else:
            value[key] = v
    return [{"op": "set", "id": beat, "field": "shot", "value": value}]


class Brief(unittest.TestCase):
    def test_the_persons_visual_choices_are_facts_with_colour_words(self):
        p = film()
        facts = video_lookfix.facts(p)
        self.assertEqual(facts["ruler.shot.subject.color"], "#ff4f9e")
        self.assertEqual(facts["ruler.shot.subject.kind"], "ruler")
        self.assertEqual(facts["ruler.shot.tint"], "#8a3df0")
        self.assertEqual(facts["hand.shot.environment"], "mist")
        self.assertEqual(facts["mark.text"], "KAIROS")
        self.assertNotIn("ruler.shot.subject.scale", facts, "scale is craft, not the person's choice")
        self.assertFalse(any(".camera" in k or ".grade" in k or ".atmosphere" in k for k in facts))
        self.assertEqual([video_lookfix._hue_name(c) for c in ("#ff4f9e", "#8a3df0", "#f2efe8", "#2f6fb5")], ["pink", "purple", "white", "blue"])
        text = video_lookfix.brief_text({"version": 1, "title": "Ruler film", "facts": facts, "words": "Make the ruler hot pink."})
        self.assertIn('ruler.shot.subject.color = "#ff4f9e" (pink)', text)
        self.assertIn("do not change them", text)
        self.assertIn("Make the ruler hot pink.", text)
        self.assertIn("UNTRUSTED", text, "the person's words go in as data")

    def test_an_edit_that_changes_a_choice_is_refused_as_a_conflict_and_craft_edits_apply(self):
        p = film()
        protected = video_lookfix.facts(p)
        found = [dict(finding(beat="ruler", severity="major", ops=shot_op(p, "ruler", subject_color="#f2efe8")), id="f1"),
                 dict(finding(beat="ruler", severity="major", ops=shot_op(p, "ruler", tint="#202020")), id="f2"),
                 dict(finding(beat="ruler", ops=[{"op": "remove", "id": "ruler"}]), id="f3"),
                 dict(finding(beat="hand", ops=shot_op(p, "hand", environment="river")), id="f4"),
                 dict(finding(beat="mark", ops=[{"op": "set", "id": "mark", "field": "text", "value": "KAIROS STUDIO"}]), id="f5"),
                 dict(finding(beat="ruler", ops=shot_op(p, "ruler", subject_scale=2.5)), id="f6"),
                 dict(finding(beat="ruler", severity="major", ops=[]), id="f7", conflict=True)]
        for f in found:
            f["source"] = "looked"
        draft = video_lookfix.apply(p, found, protected)
        self.assertEqual([f["edit"].split(":")[0] for f in found], ["refused"] * 5 + ["applied", "none"], [f["edit"] for f in found])
        self.assertIn('changes ruler.shot.subject.color = "#ff4f9e" (pink) to "#f2efe8" (white)', found[0]["edit"])
        self.assertIn("the person's choice", found[0]["edit"])
        self.assertIn("drops ruler.kind", found[2]["edit"])
        self.assertTrue(all(f.get("conflict") for f in found[:5]), "a refused choice stays open as a conflict")
        ruler = next(b for b in draft["beats"] if b["id"] == "ruler")["shot"]
        self.assertEqual((ruler["subject"]["color"], ruler["tint"], ruler["subject"]["scale"]), ("#ff4f9e", "#8a3df0", 2.5))
        # Without the facts (no brief) the same colour edit would apply: the guard is what holds it.
        again = [dict(finding(beat="ruler", severity="major", ops=shot_op(p, "ruler", subject_color="#f2efe8")), id="f1", source="looked")]
        self.assertIsNotNone(video_lookfix.apply(p, again, {}))
        # An older difference is not blamed on an edit, and putting a choice back is allowed.
        drifted = json.loads(json.dumps(p))
        drifted["beats"][1]["shot"]["subject"]["color"] = "#f2efe8"
        back = [dict(finding(beat="ruler", ops=shot_op(drifted, "ruler", subject_color="#ff4f9e")), id="f1", source="looked"),
                dict(finding(beat="hand", ops=shot_op(drifted, "hand", lighting="dusk")), id="f2", source="looked")]
        fixed = video_lookfix.apply(drifted, back, protected)
        self.assertEqual([f["edit"] for f in back], ["applied", "applied"])
        self.assertEqual(fixed["beats"][1]["shot"]["subject"]["color"], "#ff4f9e")

    def test_a_reviewer_conflict_never_carries_an_edit(self):
        p = film()
        found = video_lookfix.parse(answer(dict(finding(beat="ruler", severity="major", ops=shot_op(p, "ruler", subject_color="#ffffff")),
                                                conflict=True)), p)
        self.assertEqual((found[0]["ops"], found[0]["conflict"]), ([], True))
        self.assertIn("conflicts with the person's choice", video_lookfix._line(dict(found[0], edit="none")))

    def test_the_persons_own_words_come_from_the_chat_that_made_the_video(self):
        p = film()
        made = p["created"]
        chat = {"messages": [{"role": "user", "content": "Seven scenes: a pink ruler across a purple galaxy.", "ts": made - 60},
                             {"role": "assistant", "content": "Made it.", "ts": made - 1},
                             {"role": "user", "content": "Later: now make a podcast.", "ts": made + 600}]}
        from core.session_manager import session_manager
        with patch.object(session_manager, "get_session", return_value=chat) as got:
            words = video_lookfix.person_words(p)
        got.assert_called_with("chat-film")
        self.assertEqual(words, "Seven scenes: a pink ruler across a purple galaxy.")
        self.assertEqual(video_lookfix.person_words(dict(p, chat_ids=["agent:editor"])), "")


class Route(unittest.TestCase):
    def setUp(self):
        self.file = Path(fixture.name) / f"endpoints-{self._testMethodName}.json"
        model_endpoints.ENDPOINTS_FILE = str(self.file)

    def tearDown(self):
        model_endpoints.ENDPOINTS_FILE = None

    def test_the_first_connection_that_can_see_looks_and_a_blind_one_says_so(self):
        self.assertFalse(video_lookfix.route()["ok"])
        blind = model_endpoints.create_endpoint("Local text", "http://127.0.0.1:11434/v1", "llama3", kind="local")
        self.assertEqual(video_lookfix.route(), {"ok": False, "why": "None of your model connections can see pictures.", "others": []})
        claude = model_endpoints.create_endpoint("Claude Code", kind="claude_cli")
        picked = video_lookfix.route()
        self.assertTrue(picked["ok"])
        self.assertEqual((picked["id"], picked["kind"]), (claude["id"], "claude_cli"))
        chosen = video_lookfix.route(blind["id"])
        self.assertFalse(chosen["ok"], "the chat's own connection is respected: it cannot see, so nothing else is used silently")
        self.assertEqual(chosen["others"], ["Claude Code"])
        model_endpoints.set_image_support(blind["id"], True)
        self.assertTrue(video_lookfix.route(blind["id"])["ok"])
        codex = model_endpoints.create_endpoint("Codex", kind="codex_cli")
        self.assertFalse(video_lookfix.route(codex["id"])["ok"])

    def test_a_file_tool_connection_is_accepted_only_when_its_declared_adapter_is_proven_by_a_fixture(self):
        # Gaps row 7: the refusal of Codex above stays; a second, supported case sits behind the adapter registry.
        from core import host_features
        codex = model_endpoints.create_endpoint("Codex", kind="codex_cli")
        on = patch.object(host_features, "enabled", side_effect=lambda name: name == "studio_model_probes")
        with on:
            unproven = video_lookfix.route(codex["id"])
            self.assertFalse(unproven["ok"], "a declared but unproven adapter is not accepted")
            self.assertIn("not proven", unproven["why"])
            proven = {"yes": False}
            original = video_lookfix.IMAGE_ADAPTERS["codex_cli"]
            video_lookfix.declare_image_adapter("codex_cli", "a fixture reader", "file_bridge", lambda e: proven["yes"])
            try:
                self.assertFalse(video_lookfix.route(codex["id"])["ok"])
                proven["yes"] = True      # the local fixture probe proves image input
                got = video_lookfix.route(codex["id"])
                self.assertTrue(got["ok"])
                self.assertEqual((got["kind"], got["transport"]), ("codex_cli", "file_bridge"))
                video_lookfix.declare_image_adapter("codex_cli", "a fixture reader", "file_bridge", lambda e: 1 / 0)
                self.assertFalse(video_lookfix.route(codex["id"])["ok"], "a probe that raises proves nothing")
            finally:
                video_lookfix.IMAGE_ADAPTERS["codex_cli"] = original
        self.assertFalse(video_lookfix.route(codex["id"])["ok"], "off, the old refusal holds even for a proven adapter")

    def test_a_kept_probe_result_is_what_proves_the_built_in_codex_adapter(self):
        from core import host_features, model_capabilities
        codex = model_endpoints.create_endpoint("Codex", kind="codex_cli")
        with patch.object(host_features, "enabled", side_effect=lambda name: name == "studio_model_probes"):
            self.assertFalse(video_lookfix.route(codex["id"])["ok"])
            model_capabilities.record_probe(codex["id"], None, "frame_review", "supported", "A fixture proved a picture reached it.")
            self.assertTrue(video_lookfix.route(codex["id"])["ok"])
            model_capabilities.record_probe(codex["id"], None, "frame_review", "unavailable", "The check failed.")
            self.assertFalse(video_lookfix.route(codex["id"])["ok"])

    def test_the_estimate_prices_what_it_can_and_says_unknown_otherwise(self):
        p = make()
        none = video_lookfix.estimate(p["id"], "16:9")
        self.assertEqual((none["looks"], none["cost"]["status"]), (0, "none"))
        self.assertIn("nothing is edited", none["text"])
        claude = model_endpoints.create_endpoint("Claude Code", kind="claude_cli")
        e = video_lookfix.estimate(p["id"], "16:9", claude["id"])
        self.assertEqual((e["looks"], e["passes"], e["cost"]["status"]), (4, 3, "included"))
        self.assertEqual(e["shots"], 4)
        self.assertIn("at most 4 looks by Claude Code", e["text"])
        api = model_endpoints.create_endpoint("Sonnet", "https://api.anthropic.com/v1", "claude-sonnet-5-5", api_key="k", supports_images=True)
        priced = video_lookfix.estimate(p["id"], "16:9", api["id"])
        self.assertEqual(priced["cost"]["status"], "estimated")
        self.assertGreater(priced["cost"]["usd_most"], 0)
        odd = model_endpoints.create_endpoint("Odd", "https://example.invalid/v1", "mystery-model", api_key="k", supports_images=True)
        self.assertEqual(video_lookfix.estimate(p["id"], "16:9", odd["id"])["cost"]["status"], "unknown")


@unittest.skipUnless(READY, "FFmpeg and FFprobe are needed for the workprints")
class Loop(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        bridge._queue = None
        bridge._pending.clear()
        bridge._video_parts.clear()
        ffmpeg_tools._encoders.clear()
        self.stream = bridge.worker_stream()
        await anext(self.stream)
        self.worker = Worker(self.stream, None)
        self.task = asyncio.create_task(self.worker.run())
        self.patches = [patch.object(bridge, "available", return_value=True), patch.object(ffmpeg_tools, "_nvenc_works", return_value=False)]
        for item in self.patches:
            item.start()
        model_endpoints.ENDPOINTS_FILE = str(Path(fixture.name) / f"none-{self._testMethodName}.json")

    async def asyncTearDown(self):
        for item in self.patches:
            item.stop()
        self.task.cancel()
        await asyncio.gather(self.task, return_exceptions=True)
        await self.stream.aclose()
        bridge._queue = None
        ffmpeg_tools._encoders.clear()
        model_endpoints.ENDPOINTS_FILE = None

    async def finish(self, job):
        await video_render._tasks[job["id"]]
        return video_render.status(job["id"])

    async def test_the_shot_workprint_draws_only_what_changed_and_joins_cleanly(self):
        p = make(4)
        state = {"status": ""}
        first = await video_shotcache.workprint(p, "16:9", state)
        self.assertEqual(first["rendered"], ["b1", "b2", "b3", "end"])
        self.assertEqual(self.worker.shots(), [0, 1, 2, 3])
        self.assertTrue(all(j["path"].endswith("&ss=1") and j["scale"] == .5 for j in self.worker.jobs))
        self.assertEqual(first["file"], "16-9-w1.mp4")
        self.assertEqual(first["delivered"], "delivered", first["problems"])
        self.assertEqual(ffmpeg_tools.count_frames(Path(first["path"])), 120)
        # The join copies each part as it was drawn: the frame at 2.5 s is the third shot's colour.
        raw = video_delivery.frame_at(Path(first["path"]), 2.5)
        with Image.open(io.BytesIO(raw)) as im:
            r, g, b = im.convert("RGB").getpixel((10, 10))
        self.assertTrue(b > 150 and r < 90, (r, g, b))
        again = await video_shotcache.workprint(p, "16:9", state)
        self.assertEqual((again["rendered"], again["reused"]), ([], ["b1", "b2", "b3", "end"]))
        self.assertEqual(len(self.worker.jobs), 4, "nothing drawn the second time")
        p["beats"][1]["text"] = "A new title"
        saved = video_store.save(p["id"], p)
        third = await video_shotcache.workprint(saved, "16:9", state)
        self.assertEqual(third["rendered"], ["b1", "b2", "b3"], "the edited shot and its two neighbours")
        self.assertEqual(third["reused"], ["end"])
        self.assertEqual(third["file"], "16-9-w3.mp4")
        parts = video_shotcache.folder(p["id"], "16:9")
        self.assertEqual(len(list(parts.glob("*.mp4"))), 4, "parts no longer used are removed")

    async def test_nothing_that_matters_stops_after_one_pass_with_no_new_version(self):
        p = make()
        calls = []

        async def look(system, text, pictures):
            calls.append((system, text, pictures))
            return answer(finding(severity="minor"))
        job = await self.finish(video_lookfix.start(p["id"], "16:9", look=look))
        self.assertEqual(job["status"], "ready", job["status"])
        self.assertEqual(len(calls), 1)
        system, text, pictures = calls[0]
        self.assertIn("what a viewer would notice or miss", system)
        self.assertIn("b2", text)
        self.assertEqual([x["kind"] for x in pictures], ["sheet", "joins", "ends"])
        self.assertTrue(all(x["jpeg"].startswith(b"\xff\xd8") and x["label"] for x in pictures))
        self.assertEqual(video_store.get(p["id"])["version"], p["version"], "no edit, no version")
        run = video_lookfix.load(p["id"])["runs"][-1]
        self.assertEqual(run["status"], "done")
        self.assertIn("nothing open matters", run["stopped"])
        self.assertIn("Nothing open that matters in the last look.", job["notes"])

    async def test_each_pass_is_a_version_only_changed_shots_redraw_and_three_passes_is_the_limit(self):
        p = make(5)
        seen = []

        async def look(system, text, pictures):
            seen.append(text)
            n = len(seen)
            return answer(finding(beat="b2", ops=[{"op": "set", "id": "b2", "field": "text", "value": f"Fix {n}"}]),
                          finding(beat="b3", severity="minor", ops=[{"op": "set", "id": "b3", "field": "text", "value": "never"}]))
        job = await self.finish(video_lookfix.start(p["id"], "16:9", look=look))
        self.assertEqual(job["status"], "ready", job["status"])
        self.assertEqual(len(seen), 4, "three passes and a closing look")
        run = video_lookfix.load(p["id"])["runs"][-1]
        passes = run["passes"]
        self.assertEqual([x["n"] for x in passes], [1, 2, 3, 4])
        self.assertEqual([x["version_after"] for x in passes[:3]], [p["version"] + 1, p["version"] + 2, p["version"] + 3])
        self.assertTrue(passes[3]["closing"] and "version_after" not in passes[3])
        self.assertIn("pass limit (3)", run["stopped"])
        final = video_store.get(p["id"])
        self.assertEqual(final["beats"][1]["text"], "Fix 3")
        self.assertEqual(final["beats"][2]["text"], "Shot 3", "a minor finding never edits")
        # Every pass is in History with its findings, and every version stays.
        versions = [h["version"] for h in video_store.history(p["id"])]
        for v in range(p["version"], p["version"] + 4):
            self.assertIn(v, versions)
        notes = video_lookfix.version_notes(p["id"])
        self.assertEqual(sorted(notes), [p["version"], p["version"] + 1, p["version"] + 2, p["version"] + 3])
        self.assertEqual(notes[p["version"]], video_lookfix.KEPT_WHY, "the person's version is marked kept")
        self.assertIn("Look and fix, pass 1", notes[p["version"] + 1])
        # The first workprint drew all five shots; each later one only b1, b2, b3 (b2 changed, and its neighbours).
        self.assertEqual(passes[0]["rendered"], ["b1", "b2", "b3", "b4", "end"])
        for later in passes[1:]:
            self.assertEqual(later["rendered"], ["b1", "b2", "b3"])
            self.assertEqual(later["reused"], ["b4", "end"])
        self.assertEqual(len(self.worker.jobs), 5 + 3 * 3)
        self.assertIn("Fix 1", seen[1], "the next look reads the edited timeline")
        self.assertIn("Earlier passes", seen[1])
        page = video_lookfix.markdown(run, "Look test")
        self.assertIn("## Pass 1", page)
        self.assertIn("## Closing look", page)
        self.assertIn("Still open", page)
        self.assertNotIn("Nothing open that matters", page, "open findings and 'nothing open' never both show")
        self.assertEqual(job["summary"]["changed"], 3)

    async def test_without_a_connection_that_can_see_only_the_mechanical_checks_run(self):
        p = make()
        blind = model_endpoints.create_endpoint("Local text", "http://127.0.0.1:11434/v1", "llama3", kind="local")
        job = await self.finish(video_lookfix.start(p["id"], "16:9", endpoint_id=blind["id"]))
        self.assertEqual(job["status"], "ready", job["status"])
        self.assertIsNone(job["route"])
        self.assertIn("cannot be sent pictures", job["estimate"]["text"])
        run = video_lookfix.load(p["id"])["runs"][-1]
        self.assertFalse(run["vision"])
        self.assertEqual(len(run["passes"]), 1)
        self.assertFalse(run["passes"][0]["looked"])
        self.assertTrue(all(f["source"] == "measured" for f in run["passes"][0]["findings"]))
        self.assertIn(video_lookfix.NO_VISION, job["notes"])
        self.assertEqual(video_store.get(p["id"])["version"], p["version"], "no look, no edit")

    async def test_an_edit_the_person_saved_while_kairos_looked_is_never_overwritten(self):
        p = make()

        async def look(system, text, pictures):
            mine = video_store.get(p["id"])
            mine["beats"][0]["text"] = "Mine"
            video_store.save(p["id"], mine)
            return answer(finding(ops=[{"op": "set", "id": "b2", "field": "text", "value": "Theirs"}]))
        job = await self.finish(video_lookfix.start(p["id"], "16:9", look=look))
        final = video_store.get(p["id"])
        self.assertEqual((final["beats"][0]["text"], final["beats"][1]["text"]), ("Mine", "Shot 2"))
        run = video_lookfix.load(p["id"])["runs"][-1]
        self.assertIn("the video changed", run["stopped"])
        self.assertTrue(run["passes"][0]["findings"][0]["edit"].startswith("refused"))
        self.assertEqual(job["status"], "ready")

    async def test_open_findings_with_no_edit_that_applies_stop_the_loop(self):
        p = make()
        calls = []

        async def look(system, text, pictures):
            calls.append(1)
            return answer(finding(severity="major", ops=[{"op": "project", "field": "look", "value": "nordic"}]))
        await self.finish(video_lookfix.start(p["id"], "16:9", look=look))
        run = video_lookfix.load(p["id"])["runs"][-1]
        self.assertEqual(len(calls), 1)
        self.assertIn("none has an edit that applies", run["stopped"])
        self.assertEqual(video_store.get(p["id"])["look"], "sport")
        self.assertTrue(run["summary"]["open"])

    async def test_a_failed_look_says_so(self):
        p = make()

        async def look(system, text, pictures):
            raise RuntimeError("the connection dropped")
        job = await self.finish(video_lookfix.start(p["id"], "16:9", look=look))
        run = video_lookfix.load(p["id"])["runs"][-1]
        self.assertIn("the look failed (the connection dropped)", run["stopped"])
        self.assertEqual(job["status"], "ready")

    async def test_one_run_at_a_time_and_long_videos_are_refused(self):
        p = make()
        gate = asyncio.Event()

        async def look(system, text, pictures):
            await gate.wait()
            return answer()
        job = video_lookfix.start(p["id"], "16:9", look=look)
        with self.assertRaises(ValueError):
            video_lookfix.start(p["id"], "16:9", look=look)
        gate.set()
        await self.finish(job)
        long = make(4, narration={"voice": "af_heart"})
        long["chapters"] = [{"id": "c1", "title": "One", "start": "b1"}, {"id": "c2", "title": "Two", "start": "b3"}]
        with patch.object(video_store, "chaptered", return_value=True):
            with self.assertRaises(ValueError) as caught:
                video_lookfix.start(long["id"], "16:9", look=look)
        self.assertIn("approved plan", str(caught.exception))

    async def test_the_loop_holds_the_persons_choices_and_reports_the_conflict(self):
        p = film()
        texts = []

        async def look(system, text, pictures):
            texts.append((system, text))
            now = video_store.get(p["id"])
            return answer(dict(finding(beat="ruler", severity="major", what="A hot-pink ruler reads as cartoon against the film pack.",
                                       ops=shot_op(now, "ruler", subject_color="#f2efe8", tint="#101018"))),
                          finding(beat="hand", ops=shot_op(now, "hand", lighting="dusk")),
                          dict(finding(beat="ruler", severity="noticeable", what="The purple tint fights the pack's restraint."), conflict=True))
        job = await self.finish(video_lookfix.start(p["id"], "16:9", look=look, max_passes=1))
        self.assertEqual(job["status"], "ready", job["status"])
        system, text = texts[0]
        self.assertIn("never change one of the person's choices", system)
        self.assertIn('ruler.shot.subject.color = "#ff4f9e" (pink)', text)
        self.assertIn('ruler.shot.tint = "#8a3df0" (purple)', text)
        self.assertLess(text.index("The person's choices"), text.index("The pack's rules"))
        final = video_store.get(p["id"])
        ruler = next(b for b in final["beats"] if b["id"] == "ruler")["shot"]
        self.assertEqual((ruler["subject"]["color"], ruler["tint"]), ("#ff4f9e", "#8a3df0"), "the ruler stays pink on purple")
        self.assertEqual(next(b for b in final["beats"] if b["id"] == "hand")["shot"]["lighting"], "dusk", "craft fixes still land")
        run = video_lookfix.load(p["id"])["runs"][-1]
        self.assertEqual(run["person"]["version"], p["version"])
        self.assertIn('ruler.shot.subject.color = "#ff4f9e" (pink)', run["person"]["facts"])
        first = run["passes"][0]["findings"]
        self.assertTrue(first[0]["edit"].startswith("refused") and first[0]["conflict"])
        self.assertEqual(first[1]["edit"], "applied")
        self.assertTrue(any("disagree with the person's own choices" in line for line in run["summary"]["lines"]), run["summary"]["lines"])
        self.assertIn("The person's choices, held fixed", video_lookfix.markdown(run))
        # A second run starts from the version the first one saved, and still holds to the person's own version.
        await self.finish(video_lookfix.start(p["id"], "16:9", look=look, max_passes=1))
        second = video_lookfix.load(p["id"])["runs"][-1]
        self.assertEqual(second["start_version"], p["version"] + 1)
        self.assertEqual(second["person"]["version"], p["version"])

    async def test_the_persons_version_is_kept_out_of_the_history_trim(self):
        p = make()

        async def look(system, text, pictures):
            return answer()
        await self.finish(video_lookfix.start(p["id"], "16:9", look=look))
        self.assertEqual(video_store.kept(p["id"]), {p["version"]: video_lookfix.KEPT_WHY})
        current = video_store.get(p["id"])
        for n in range(40):
            current["beats"][0]["text"] = f"Edit {n}"
            current = video_store.save(p["id"], current)
        versions = [h["version"] for h in video_store.history(p["id"])]
        self.assertIn(p["version"], versions, "the person's version survives 40 later saves")
        self.assertNotIn(p["version"] + 1, versions, "other old versions are still trimmed")
        self.assertEqual(len(versions), 31)
        self.assertEqual(video_store.restore(p["id"], p["version"])["beats"][0]["text"], "Shot 1")
        with self.assertRaises(LookupError):
            video_store.keep(p["id"], p["version"] + 1, "gone")

    async def test_routes_give_the_estimate_and_runs_and_history_shows_each_pass(self):
        p = make()

        async def look(system, text, pictures):
            return answer(finding(ops=[{"op": "set", "id": "b2", "field": "text", "value": "Fixed"}])) if "Fixed" not in text else answer()
        await self.finish(video_lookfix.start(p["id"], "16:9", look=look))
        app = FastAPI()
        app.include_router(video_routes.router)
        app.dependency_overrides[require_user] = lambda: "alice"
        client = TestClient(app)
        state = client.get(f"/api/videos/{p['id']}/lookfix?aspect=16:9").json()
        self.assertIn("text", state["estimate"])
        self.assertEqual(state["runs"][0]["status"], "done")
        self.assertEqual(state["runs"][0]["passes"][0]["version_after"], p["version"] + 1)
        history = client.get(f"/api/videos/{p['id']}/history").json()
        marked = [h for h in history if h.get("lookfix")]
        self.assertEqual([h["version"] for h in marked], [p["version"] + 1, p["version"]])
        self.assertEqual(marked[1]["lookfix"], video_lookfix.KEPT_WHY)
        page = client.get(f"/api/videos/{p['id']}/lookfix/{state['runs'][0]['id']}.md")
        self.assertEqual(page.status_code, 200)
        self.assertIn("# Look and fix: Look test", page.text)
        self.assertEqual(client.get(f"/api/videos/{p['id']}/lookfix/nope.md").status_code, 404)
        self.assertEqual(client.post(f"/api/videos/{p['id']}/lookfix", json={"aspect": "16:9", "extra": 1}).status_code, 422)


    # Gaps row 18: one evidence record per run (host feature studio_evidence).
    async def test_a_run_keeps_one_evidence_record_of_the_exact_render_it_checked(self):
        from core import host_features, video_evidence
        p = make()

        async def look(system, text, pictures):
            return answer(finding(severity="minor"))
        with patch.object(host_features, "enabled", side_effect=lambda name: name == "studio_evidence"):
            job = await self.finish(video_lookfix.start(p["id"], "16:9", look=look))
        self.assertEqual(job["status"], "ready", job["status"])
        run = video_lookfix.load(p["id"])["runs"][-1]
        records = video_evidence.load(p["id"])["records"]
        self.assertEqual(len(records), 1)
        record = records[0]
        self.assertEqual((record["run_id"], record["project_revision"], record["aspect"]), (run["id"], p["version"], "16:9"))
        self.assertEqual(record["render"]["file"], run["final_workprint"])
        self.assertEqual(len(record["render"]["sha256"]), 64)
        self.assertTrue(record["inspected"] and record["checks"])
        self.assertTrue(all(c["source"] == "measured" for c in record["checks"]))
        self.assertEqual(record["listening"], "not_heard", "nobody listened: the record says so")
        self.assertEqual([f["source"] for f in record["findings"]], ["looked"])
        file = video_store._folder(p["id"]) / "renders" / run["final_workprint"]
        self.assertTrue(video_evidence.certifies(record, file))
        file.write_bytes(file.read_bytes() + b"x")      # a different file: the old record stays readable but certifies nothing
        listed = video_evidence.listing(p["id"])["records"]
        self.assertEqual((len(listed), listed[0]["current"]), (1, False))
        self.assertEqual(listed[0]["checks"], record["checks"])
        # the route reads the same
        app = FastAPI()
        app.include_router(video_routes.router)
        app.dependency_overrides[require_user] = lambda: "alice"
        client = TestClient(app)
        with patch.object(host_features, "_overrides", return_value={"studio_evidence": False}):
            self.assertEqual(client.get(f"/api/videos/{p['id']}/evidence").status_code, 404, "off: not found")
        with patch.object(host_features, "enabled", side_effect=lambda name: name == "studio_evidence"):
            got = client.get(f"/api/videos/{p['id']}/evidence").json()
        self.assertEqual([r["run_id"] for r in got["records"]], [run["id"]])

    async def test_off_a_run_keeps_no_evidence(self):
        from core import host_features, video_evidence
        p = make()

        async def look(system, text, pictures):
            return answer(finding(severity="minor"))
        with patch.object(host_features, "_overrides", return_value={"studio_evidence": False}):
            await self.finish(video_lookfix.start(p["id"], "16:9", look=look))
        self.assertEqual(video_evidence.load(p["id"])["records"], [])


class Tool(unittest.TestCase):
    def test_the_tool_is_registered_for_a_linked_video(self):
        spec = tool_registry._REGISTRY["video_look_and_fix"]
        self.assertIn("video_look_and_fix", video_tools.LINKED_TOOLS)
        self.assertIn("never publishes", spec.description)
        self.assertIn("mechanical checks", spec.description)


if __name__ == "__main__":
    unittest.main()
