"""Combined check 02 of the 2.4.0 matrix: the same Studio shot is open on the phone and on the desktop, its style is
changed on one, and the proposal made before that is accepted on the other. The stale proposal is refused with nothing
saved, the person's edit and every way back stay, only the shots and approvals the change touches are asked for again,
and an export never hands out the older cut. Two clients of the real routes, a stand-in model, no render, no network."""
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
fixture = TestDataDirectory(prefix="gate-02-")
os.environ["JARVIS_DATA_DIR"] = fixture.name

from fastapi import FastAPI
from fastapi.testclient import TestClient
from core import video_agent, video_compare, video_export, video_plan, video_render, video_shotcache, video_shots, video_store
from core.atomic_io import write_json_atomic
from core.middleware import require_user
from routes import video_routes
from scripts.test_video import make_long

OVERLAY = {"id": "over", "kind": "overlay", "name": "Titles", "clips": [
    {"id": "k1", "kind": "text", "start": 0, "in": 0, "out": 1.5, "text": "Hello", "color": "white"}]}


def make():
    texts = ["Start here", "Then this", "Then that", "And more", "Nearly there"]
    beats = [{"id": f"s{i + 1}", "kind": "statement", "bars": 1, "text": t} for i, t in enumerate(texts)]
    return video_store.create(title="One shot, two devices", look="sport", bpm=120, fps=30, aspects=["16:9"],
                              beats=[*beats, {"id": "end", "kind": "end", "bars": 1, "text": "Try it"}],
                              tracks=[OVERLAY], music={"mood": "calm", "volume": .6}, owner="alice", chat_key_="chat-alice")


def device():
    app = FastAPI()
    app.include_router(video_routes.router)
    app.dependency_overrides[require_user] = lambda: "alice"
    return TestClient(app)


class TwoDevices(unittest.TestCase):
    def setUp(self):
        self.phone, self.desktop = device(), device()
        self.url = f"/api/videos/{make()['id']}"
        self.id = self.url.rsplit("/", 1)[1]

    def ask(self, *ops):
        """Kairos's proposal, waiting on both devices: an answer that came while the video moved always waits."""
        async def model(text, endpoint_id=None, **_):
            p = video_store.get(self.id)
            p["title"] = p["title"] + "."
            video_store.save(self.id, p)
            return json.dumps({"reply": "Shorter.", "ops": list(ops)})
        with patch.object(video_agent, "ask_model", model):
            run = self.desktop.post(self.url + "/agent/ask", json={"request": "Shorten the third shot"}).json()
        self.assertEqual(run["status"], "pending", run)
        return run["id"]

    def save(self, client, change):
        opened = client.get(self.url).json()
        change(opened)
        saved = client.put(self.url, json=opened)
        self.assertEqual(saved.status_code, 200, saved.text)
        return saved.json()

    def refused(self, run_id, *words):
        before = self.phone.get(self.url).json()
        history = [p["version"] for p in self.phone.get(self.url + "/history").json()]
        with patch.object(video_compare, "_draw", self.no_frames):
            shown = self.desktop.get(f"{self.url}/agent/runs/{run_id}/compare")
        self.assertEqual(shown.status_code, 200, shown.text)
        self.assertFalse(shown.json()["would_apply"], "the comparison says so before Apply is pressed")
        got = self.desktop.post(f"{self.url}/agent/runs/{run_id}/apply")
        self.assertEqual(got.status_code, 409, got.text)
        detail = got.json()["detail"]
        self.assertEqual((detail["state"], detail["action"]), ("stale_revision", "compare"))
        for word in words:
            self.assertIn(word, detail["message"])
        self.assertEqual(self.phone.get(self.url).json(), before, "nothing was saved")
        self.assertEqual([p["version"] for p in self.phone.get(self.url + "/history").json()], history)
        self.assertEqual(video_agent.load(self.id)["runs"][-1]["status"], "pending", "it can still be read or discarded")

    @staticmethod
    async def no_frames(project, aspect, times, unsaved=False):
        return [b"png"] * len(times)

    def test_a_shots_own_style_changed_on_the_phone(self):
        run = self.ask({"op": "set", "id": "s3", "field": "text", "value": "That"})
        self.save(self.phone, lambda p: p["beats"][2].update(transition="whip"))
        self.refused(run, "s3", "ask again")
        self.assertEqual(video_store.get(self.id)["beats"][2]["transition"], "whip")

    def test_the_videos_style_changed_on_the_phone(self):
        for field, value in (("look", "nordic"), ("palette", "mint")):
            with self.subTest(field):
                run = self.ask({"op": "set", "id": "s3", "field": "text", "value": "That"})
                self.save(self.phone, lambda p: p.update({field: value}))
                self.refused(run, "style the video had then", "ask again")
                self.assertEqual(video_store.get(self.id)[field], value)

    def test_a_restyle_does_not_hold_back_what_no_one_sees_in_it(self):
        run = self.ask({"op": "project", "field": "title", "value": "Renamed"})
        self.save(self.phone, lambda p: p.update(look="nordic"))
        # the title was moved by the stand-in while it thought, so take one nobody else touched: the shot that goes
        self.assertEqual(self.desktop.post(f"{self.url}/agent/runs/{run}/apply").status_code, 409)
        run = self.ask({"op": "remove", "id": "s3"})
        self.save(self.phone, lambda p: p.update(look="sport"))
        self.assertEqual(self.desktop.post(f"{self.url}/agent/runs/{run}/apply").status_code, 200)

    def test_the_persons_edit_and_the_way_back_stay(self):
        run = self.ask({"op": "set", "id": "s3", "field": "text", "value": "That"})
        first = video_store.get(self.id)
        styled = self.save(self.phone, lambda p: p.update(look="nordic"))
        self.refused(run)
        # The desktop still holds the video from before the phone's change: its save is refused, not merged over it.
        self.assertEqual(self.desktop.put(self.url, json={**first, "title": "From the older screen"}).status_code, 409)
        # The phone's own Undo: the step from before, saved as the next version (static/js/studioEditorModel.js asNextSave).
        undone = self.phone.put(self.url, json={**first, "version": styled["version"]})
        self.assertEqual((undone.status_code, undone.json()["look"]), (200, "sport"))
        redone = self.phone.put(self.url, json={**styled, "version": undone.json()["version"]})
        self.assertEqual((redone.status_code, redone.json()["look"]), (200, "nordic"))
        versions = {p["version"]: p["look"] for p in self.desktop.get(self.url + "/history").json()}
        self.assertEqual((versions[first["version"]], versions[styled["version"]]), ("sport", "nordic"))
        self.assertEqual(self.desktop.post(f"{self.url}/restore/{first['version']}").json()["look"], "sport")

    def test_the_page_saves_an_undo_step_as_the_next_version(self):
        page = (ROOT / "tabs/studio/view.js").read_text(encoding="utf-8")
        self.assertIn("state.p = M.asNextSave(state[from].pop(), state.p)", page)
        first = self.phone.get(self.url).json()
        saved = self.save(self.phone, lambda p: p["beats"][2].update(text="Mine"))
        self.assertEqual(self.phone.put(self.url, json=first).status_code, 409, "what Undo sent before: the old number")
        self.assertEqual(self.phone.put(self.url, json={**first, "version": saved["version"]}).status_code, 200)

    def drawn(self):
        """Every shot's own video, as if each was just made from the saved version."""
        p, where = video_store.get(self.id), video_shots.folder(self.id)
        where.mkdir(parents=True, exist_ok=True)
        parts = dict(zip([s["id"] for s in video_shotcache.spans(p)], video_shotcache.keys(p, "16:9", "libx264")))
        for shot, sound in video_shots.slice_hashes(p).items():
            path = where / video_shots.segment_name("16:9", shot)
            path.write_bytes(b"stand-in")
            write_json_atomic(str(path.with_suffix(".json")), {"part": parts[shot], "sound": sound, "encoder": "libx264", "version": p["version"]})

    def stale(self):
        return {shot for shot, meta in video_shots.segments(self.id, "16:9").items() if not meta["current"]}

    def test_only_the_shots_the_change_reaches_are_looked_at_again(self):
        self.drawn()
        self.assertEqual(self.stale(), set())
        self.save(self.phone, lambda p: p.update(title="Another name"))
        self.assertEqual(self.stale(), set(), "a new title redraws nothing")
        self.save(self.phone, lambda p: p["beats"][2].update(text="Those"))
        self.assertEqual(self.stale(), {"s2", "s3", "s4"}, "the shot and the two it is joined to")
        self.drawn()
        self.save(self.phone, lambda p: p["tracks"][0]["clips"][0].update(color="accent"))
        self.assertTrue({"s1"} <= self.stale() <= {"s1", "s2"}, self.stale())
        self.drawn()
        self.save(self.phone, lambda p: p.update(look="nordic"))
        self.assertEqual(self.stale(), {"s1", "s2", "s3", "s4", "s5", "end"}, "the whole video's style reaches them all")

    def test_a_plan_is_approved_again_only_when_what_it_says_changed(self):
        long = make_long()
        url = f"/api/videos/{long['id']}"
        seen = self.desktop.get(url + "/plan").json()["current_hash"]
        self.assertEqual(self.desktop.post(url + "/plan/approve", json={"expected_hash": seen}).status_code, 200)

        def change(**fields):
            p = self.phone.get(url).json()
            p.update(fields)
            self.assertEqual(self.phone.put(url, json=p).status_code, 200)
            return self.desktop.get(url + "/plan").json()["status"]
        music = {**long["music"], "volume": .3}
        self.assertEqual(change(music=music), "approved", "the music's volume is not in the plan")
        self.assertNotEqual(change(look="nordic"), "approved")
        self.assertTrue(video_plan.problems(video_store.get(long["id"])))
        self.assertEqual(self.desktop.post(url + "/plan/approve", json={"expected_hash": seen}).status_code, 409)
        self.assertEqual(change(look=long["look"]), "approved", "the plan that was approved is approved again when it is back")

    def test_an_export_never_hands_out_the_older_cut(self):
        renders = video_store._folder(self.id) / "renders"
        renders.mkdir(parents=True, exist_ok=True)
        old = video_store.get(self.id)["version"]
        (renders / "16-9-v1.mp4").write_bytes(b"the older cut")
        video_store.mark_rendered(self.id, old, "16-9-v1.mp4")
        self.assertEqual(video_export._ready_master(self.id, "16:9", old)[0], renders / "16-9-v1.mp4")
        new = self.save(self.phone, lambda p: p.update(look="nordic"))["version"]
        self.assertEqual(video_export._ready_master(self.id, "16:9", new), (None, None), "the new version has no finished film")
        made = []

        def start(video_id, aspect, sample_of=None, mode="master"):
            made.append((video_store.get(video_id)["look"], aspect, mode))
            raise RuntimeError("stopped here: no desktop renderer in this test")
        with patch.object(video_render, "start", start), patch.object(video_export, "make", side_effect=AssertionError("the older cut")), \
                patch("core.ffmpeg_tools.find", return_value="ffmpeg"):
            with self.desktop as client:       # one event loop, so the export's own task can end
                job = client.post(self.url + "/render", json={"aspect": "16:9", "format": "webm"})
                self.assertEqual(job.status_code, 200, job.text)
                self.assertEqual(job.json()["version"], new)
                for _ in range(100):
                    seen = client.get(f"/api/video-jobs/{job.json()['id']}").json()
                    if seen["status"].startswith(("ready", "failed")):
                        break
        self.assertIn("stopped here", seen["status"])
        self.assertEqual(made, [("nordic", "16:9", "master")], "it renders the video as it is now first")


if __name__ == "__main__":
    unittest.main()
