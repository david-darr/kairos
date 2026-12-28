"""Studio render builder: the reviewer packet (core/studio_reviewer.py, host feature studio_reviewer_packet): short motion
loops for the fastest motion and both sides of each cut, the eight-sheet limit shown, covered and omitted seconds, long
work in pages, and the plain statement that not every frame was inspected. Real FFmpeg for the loops where it is present."""
import os
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
fixture = TestDataDirectory(prefix="studio-reviewer-")
os.environ["JARVIS_DATA_DIR"] = fixture.name

from fastapi import FastAPI
from fastapi.testclient import TestClient
from core import ffmpeg_tools, settings, studio_reviewer as rv, video_delivery, video_lookfix, video_store
from core.middleware import require_user
from routes import video_routes
from scripts.feature_isolation import start_off
start_off("studio_reviewer_packet")  # on for everyone; each test here switches on what it checks

READY = bool(ffmpeg_tools.find())


def make(bars=(2, 2, 2, 2), transitions=("whip", "cut", "zoom", None)):
    beats = [{"id": f"b{i}", "kind": "statement" if i else "title", "bars": b, "text": f"Beat {i}", **({"transition": transitions[i % len(transitions)]} if transitions[i % len(transitions)] else {})}
             for i, b in enumerate(bars)]
    beats[-1]["kind"] = "end"
    return video_store.create(title="Reviewer", look="sport", bpm=120, fps=30, aspects=["16:9"], beats=beats,
                              music={"mood": "calm", "volume": .5}, owner="alice", chat_key_="chat-alice")


def long_film(n=30):
    """A 480 s film as a project dict (a long video is not saved through make(): a plain video holds 120 s)."""
    p = make()
    p["beats"] = [{"id": f"b{i}", "kind": "statement", "bars": 8, "text": f"Beat {i}", **({"transition": "whip"} if i % 3 == 0 else {})} for i in range(n)]
    return p


def sheets(seconds):
    n = max(1, -(-int(seconds * video_delivery.SHEET_FPS) // (video_delivery.SHEET_COLS * video_delivery.SHEET_ROWS)))
    return [{"name": f"sheet-{i + 1:03d}.png", "from": round(i * video_delivery.SHEET_SECONDS, 2),
             "to": round(min((i + 1) * video_delivery.SHEET_SECONDS, seconds), 2)} for i in range(n)]


def report(seconds, file="16-9-w1.mp4"):
    return {"file": file, "kind": "workprint", "expected": {"seconds": seconds}, "sheets": sheets(seconds)}


def layouts(project):
    """Two elements: one still, one that sprints between 3 s and 4 s."""
    out = []
    for i in range(0, 17):
        t = i * .5
        x = 100 + (900 if 3 <= t < 4 else 0) * ((t - 3) if 3 <= t < 4 else 0)
        out.append({"time": t, "elements": [{"beat": "b1", "kind": "text", "role": "h", "x": x, "y": 100, "w": 400, "h": 100},
                                             {"beat": "b0", "kind": "text", "role": "k", "x": 50, "y": 50, "w": 300, "h": 80}]})
    return out


class Plan(unittest.TestCase):
    def test_a_short_film_is_one_page_with_loops_at_the_cuts_and_the_fastest_motion(self):
        p = make()
        packet = rv.plan(p, report(16.0), layouts(p))
        self.assertEqual((packet["page"], packet["pages"], packet["next_page"]), (1, 1, None))
        self.assertEqual(packet["sheets"]["limit"], video_lookfix.MAX_SHEETS)
        self.assertEqual((packet["sheets"]["total"], packet["sheets"]["on_page"], packet["sheets"]["omitted_from_this_page"]), (2, 2, 0))
        reasons = [l["why"] for l in packet["loops"]]
        self.assertEqual(reasons.count("cut") + 1, 3, "three joins: two have a loop of their own, one is inside the fastest-motion loop")
        self.assertIn("fastest motion", reasons)
        fast = next(l for l in packet["loops"] if l["why"] == "fastest motion")
        self.assertTrue(fast["from"] <= 3.6 <= fast["to"] + .5, fast)
        self.assertEqual(packet["motion_from"], "layouts")
        for l in packet["loops"]:
            self.assertLessEqual(l["to"] - l["from"], rv.LOOP_SECONDS + 1e-6)
            self.assertEqual(l["status"], "planned")
        spans = sorted((l["from"], l["to"]) for l in packet["loops"])
        self.assertTrue(all(a[1] <= b[0] + 1e-6 for a, b in zip(spans, spans[1:])), "no two loops overlap")
        self.assertFalse(packet["frames"]["inspected_all"])
        self.assertIn("Not every frame was inspected", packet["statement"])

    def test_without_layouts_the_motion_comes_from_the_beats(self):
        p = make()
        packet = rv.plan(p, report(16.0), [])
        self.assertEqual(packet["motion_from"], "beats")
        self.assertTrue(packet["loops"])

    def test_a_long_film_is_read_a_page_at_a_time_and_never_claims_all_of_it(self):
        p = long_film()
        rep = report(480.0)
        self.assertEqual(len(rep["sheets"]), 32)
        one = rv.plan(p, rep, [])
        self.assertEqual((one["pages"], one["next_page"], one["sheets"]["on_page"], one["sheets"]["omitted_from_this_page"]), (4, 2, 8, 24))
        self.assertEqual(one["covered"][0]["from"], 0.0)
        self.assertEqual(one["covered"][-1]["to"], 120.0)
        self.assertEqual(one["omitted"], [{"from": 120.0, "to": 480.0, "why": "a later page"}])
        self.assertIn("page 1 of 4", one["statement"])
        last = rv.plan(p, rep, [], page=4)
        self.assertEqual((last["page"], last["next_page"]), (4, None))
        self.assertEqual(last["omitted"], [{"from": 0.0, "to": 360.0, "why": "an earlier page"}])
        self.assertEqual(rv.plan(p, rep, [], page=99)["page"], 4, "a page past the end is the last")
        for page in range(1, 5):
            got = rv.plan(p, rep, [], page=page)
            self.assertLessEqual(got["sheets"]["on_page"], video_lookfix.MAX_SHEETS)
            self.assertFalse(got["frames"]["inspected_all"])
            for loop in got["loops"]:
                self.assertTrue(got["covered"][0]["from"] <= loop["from"] and loop["to"] <= got["covered"][-1]["to"], "a page's loops sit inside its sheets")

    def test_a_per_page_count_is_never_above_the_look_limit(self):
        p = long_film()
        self.assertEqual(rv.plan(p, report(480.0), [], per_page=50)["sheets"]["per_page"], video_lookfix.MAX_SHEETS)
        self.assertEqual(rv.plan(p, report(480.0), [], per_page=3)["pages"], 11)

    def test_a_file_with_no_sheets_says_so_and_plans_no_loops(self):
        p = make()
        packet = rv.plan(p, {"file": "x.mp4", "kind": "workprint", "expected": {"seconds": 16.0}, "sheets": []}, layouts(p))
        self.assertEqual((packet["sheets"]["on_page"], packet["loops"]), (0, []))
        self.assertEqual(packet["omitted"][0]["why"], "the file has no contact sheets")


class Loops(unittest.TestCase):
    def setUp(self):
        self.p = make()
        self.addCleanup(lambda: settings.update_settings(host_features={}))

    def test_with_no_file_the_loops_stay_planned_and_say_they_need_a_live_run(self):
        packet = rv.plan(self.p, report(16.0), layouts(self.p))
        out = rv.make_loops(Path(fixture.name) / "missing.mp4", packet)
        self.assertTrue(all(l["status"] in ("needs a live run", "planned") for l in out["loops"]))
        self.assertNotIn("made", [l["status"] for l in out["loops"]])
        self.assertIn("need a live run", out["loops_status"])

    @unittest.skipUnless(READY, "FFmpeg is not available here")
    def test_real_ffmpeg_cuts_short_loops_the_route_serves(self):
        folder = video_store._folder(self.p["id"]) / "renders"
        folder.mkdir(parents=True, exist_ok=True)
        video = folder / "16-9-w1.mp4"
        subprocess.run([ffmpeg_tools.find(), "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=30:duration=16", "-pix_fmt", "yuv420p", str(video)], check=True)
        video_delivery._finish(video, "workprint", [{"key": "decode", "label": "d", "ok": True, "message": "ok"}], {"seconds": 16.0}, {}, sheets=[])
        stored = video_delivery.load(video)
        stored["sheets"] = sheets(16.0)
        video_delivery.write_json_atomic(str(video_delivery.report_path(video)), stored)
        app = FastAPI()
        app.include_router(video_routes.router)
        app.dependency_overrides[require_user] = lambda: "alice"
        http = TestClient(app)
        base = f"/api/videos/{self.p['id']}/renders/16-9-w1.mp4/reviewer-packet"
        self.assertEqual(http.get(base).status_code, 404, "off")
        settings.update_settings(host_features={"studio_reviewer_packet": True})
        planned = http.get(base).json()
        self.assertTrue(planned["loops"] and all(l["status"] == "planned" for l in planned["loops"]))
        self.assertFalse(planned["frames"]["inspected_all"])
        made = http.post(base + "/loops").json()
        self.assertTrue(all(l["status"] == "made" for l in made["loops"]), made["loops"])
        first = made["loops"][0]
        got = http.get(first["url"])
        self.assertEqual((got.status_code, got.headers["content-type"]), (200, "video/mp4"))
        self.assertGreater(len(got.content), 1000)
        probe = subprocess.run([ffmpeg_tools.ffprobe(), "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(rv.loop_path(video, first["name"]))],
                               capture_output=True, text=True)
        self.assertAlmostEqual(float(probe.stdout), first["to"] - first["from"], delta=.35)
        again = http.get(base).json()
        self.assertEqual({l["status"] for l in again["loops"]}, {"made"}, "a reload finds the loops already cut")
        self.assertEqual(http.get(base + "/loops/..%2Fx.mp4").status_code, 404)
        self.assertEqual(http.get(base + "/loops/loop-999.mp4").status_code, 404)


if __name__ == "__main__":
    unittest.main()
