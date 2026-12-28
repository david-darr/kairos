"""Studio render builder, row 10: the rollback test on a project in progress. With every Studio host feature on, a project
is taken mid-work: a creation draft started and its plan applied, a render job live, a pending Ask waiting for Apply, a
long video's plan approved, a sound clip carrying the audio edit's fields. Every Studio feature is then turned off and the
project must still open, edit, save and render, with its history, its approvals, its jobs and its pending Ask intact. Turned
on again, the same work resumes. No render, no network; the render queue and the model are stand-ins."""
import asyncio
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
DATA = TestDataDirectory(prefix="studio-rollback-")
os.environ["JARVIS_DATA_DIR"] = DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(DATA.name, "vault"))

import numpy as np
from fastapi import FastAPI
from fastapi.testclient import TestClient
from core import (custom_tabs, host_features, settings, studio_job_bridge as bridge, studio_jobs, tab_api, video_agent, video_audio,
                  video_plan, video_render, video_shotcache, video_store)
from core.middleware import require_user
from routes import video_routes
settings.update_settings(enabled_tab_templates=["studio"])
custom_tabs.discover()
from kairos_tabs.studio import routes as tab_routes
from scripts.studio_render_support import put_wav
from scripts.test_video import make_long

STUDIO = {name: True for name in host_features.FEATURES if name.startswith("studio_") or name in ("plan_approval_hash", "delivery_digest")}
# "idea": with every feature on a film without a picked style has its own direction, and a plan of one says it (core/video_direction.py).
GOOD = {"version": 1, "idea": "Two plain cards, dark on light.", "shots": [{"id": "open", "kind": "title", "seconds": 6, "text": "Meet Kairos"},
                                {"id": "close", "kind": "end", "seconds": 6, "text": "Try it"}]}


def run(coro):
    return asyncio.run(coro)


class StandIn:
    def __init__(self, *answers):
        self.answers = list(answers)

    async def __call__(self, text, endpoint_id=None):
        return json.dumps(self.answers.pop(0))


def six_clips(prefix, start=4.0):
    return [{"op": "clip_add", "track": "t1", "clip": {"id": f"{prefix}{i}", "kind": "text", "start": start + i * .5, "in": 0, "out": .4,
                                                      "text": f"Point {i}", "box": {"x": .1, "y": .1, "w": .5, "h": .15}}} for i in range(6)]


class Rollback(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        settings.update_settings(host_features=dict(STUDIO))
        cls.api = FastAPI()
        cls.api.include_router(video_routes.router)
        cls.api.include_router(tab_routes.router)
        cls.api.dependency_overrides[require_user] = lambda: "alice"
        cls.http = TestClient(cls.api)
        cls.admin = patch.object(tab_api, "is_admin", return_value=False)
        cls.admin.start()
        cls.work()

    @classmethod
    def tearDownClass(cls):
        cls.admin.stop()
        settings.update_settings(host_features={})

    @classmethod
    def work(cls):
        """The project in progress, made with every Studio feature on."""
        cls.draft = "draft-rollback01"
        base = f"/api/tab-studio/drafts/{cls.draft}"
        cls.http.put(base, json={"expected_revision": 0, "idea": "A 12-second launch film", "targets": [{"aspect": "16:9", "seconds": 12}]})
        cls.started = cls.http.post(f"{base}/start", json={"request_id": "request-0001"}).json()
        cls.video = cls.started["video_id"]
        with patch.object(video_agent, "ask_model", StandIn(GOOD)):
            cls.planned = cls.http.post(f"{base}/plan", json={"request_id": "plan-0001"}).json()
        cls.applied = cls.http.post(f"{base}/plans/plan-0001/apply").json()
        # a music clip with the audio edit's own fields, and an overlay track for the Ask
        music = put_wav(cls.video, 12, .4, "music")
        project = video_store.get(cls.video)
        project["tracks"] = [{"id": "t1", "kind": "overlay", "name": "Titles", "clips": []},
                             {"id": "sound", "kind": "audio", "name": "Sound", "clips": [
                                 {"id": "music", "kind": "sound", "start": 0, "in": 1.0, "out": 11.0, "volume": .8, "fade_out": 3, "solo": True,
                                  "link": {"to": "close", "edge": "start", "fade": "out"}, "audio": music}]}]
        cls.saved = video_store.save(cls.video, project)
        # a render job live in the middle of its work
        cls.render = bridge.begin_render(cls.saved, "master", "16:9")
        studio_jobs.move(cls.render["id"], "workprint", verified=True)
        # a pending Ask: six changes wait for the person's Apply
        cls.pending = run(video_agent.ask(cls.video, "Add six points", None, [], model=StandIn({"reply": "Six points.", "ops": six_clips("a")})))
        cls.second = run(video_agent.ask(cls.video, "And six more", None, [], model=StandIn({"reply": "More.", "ops": six_clips("b", 8.0)})))
        # a long video whose plan the person approved
        cls.long = make_long()
        video_plan.submit(cls.long["id"], by="model")
        cls.approved = cls.http.post(f"/api/videos/{cls.long['id']}/plan/approve", json={"expected_hash": video_plan.plan_hash(video_store.get(cls.long["id"]))}).json()
        # a film with its own direction whose shots are still to be drawn and to be recorded, and one that has moved on to a picked look
        cls.waits = [{"id": "sky", "kind": "drawn", "text": "Waits", "drawn": {"seconds": 3}}, {"id": "app", "kind": "screen", "text": "App", "bars": 2, "screen": {"source": {"kind": "demo"}}},
                     {"id": "bye", "kind": "title", "text": "Bye", "bars": 1}]
        cls.waiting, cls.moved = [video_store.create(t, look="own", beats=cls.waits, owner="alice", direction={"way": "own", "idea": "One line."})["id"] for t in ("Waiting", "Moved on")]
        video_store.save(cls.moved, {**{k: v for k, v in video_store.get(cls.moved).items() if k != "direction"}, "look": "nordic", "beats": cls.waits[2:]})
        cls.versions_before = [h["version"] for h in video_store.history(cls.video)]

    # -- the state the work made ---------------------------------------------------------------------------------------

    def test_0_the_work_exists_with_the_features_on(self):
        self.assertEqual((self.planned["status"], self.applied["status"]), ("proposed", "applied"))
        self.assertEqual(studio_jobs.get(self.started["studio_job_id"])["state"], "ready")
        self.assertEqual(studio_jobs.get(self.render["id"])["state"], "workprint")
        self.assertEqual((self.pending["status"], self.second["status"]), ("pending", "pending"))
        self.assertEqual(self.approved["status"], "approved")
        self.assertEqual(self.http.get(f"/api/videos/{self.video}/audio-edit").status_code, 200)

    # -- off -----------------------------------------------------------------------------------------------------------

    def off(self):
        settings.update_settings(host_features={name: False for name in STUDIO})
        self.addCleanup(lambda: settings.update_settings(host_features=dict(STUDIO)))

    def test_1_off_the_project_opens_edits_saves_and_renders(self):
        self.off()
        before = video_store.get(self.video)
        opened = self.http.get(f"/api/videos/{self.video}")
        self.assertEqual(opened.status_code, 200)
        self.assertEqual([b["id"] for b in opened.json()["beats"]], ["open", "close"])
        self.assertEqual(opened.json()["tracks"][1]["clips"][0]["solo"], True, "the audio edit's stored fields are still there")
        edited = {**opened.json(), "title": "Edited while the features are off"}
        saved = self.http.put(f"/api/videos/{self.video}", json=edited)
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json()["version"], before["version"] + 1)
        # the audio mix still builds from the stored clip (solo read as a plain clip), the old cache keys still work
        samples = video_audio.synthesize(video_store.get(self.video))
        self.assertGreater(float(np.abs(samples).max()), 0)
        self.assertEqual(len(video_shotcache.keys(video_store.get(self.video), "16:9", "libx264")), 2)
        # a render starts as it always did: no job id, nothing in the job drawer is touched
        with patch.object(video_render, "start", lambda *a: {"id": "r9", "video_id": self.video, "status": "queued"}):
            answer = self.http.post(f"/api/videos/{self.video}/render", json={"aspect": "16:9", "mode": "workprint"}).json()
        self.assertEqual(answer["id"], "r9")
        self.assertNotIn("studio_job_id", answer)
        self.assertEqual(studio_jobs.get(self.render["id"])["state"], "workprint", "the live job was not touched by the render")

    def test_2_off_the_studio_routes_answer_as_if_they_did_not_exist(self):
        self.off()
        base = f"/api/tab-studio/drafts/{self.draft}"
        for method, url in (("get", base), ("get", "/api/tab-studio/capabilities"), ("get", f"/api/videos/{self.video}/camera-checks"),
                            ("get", f"/api/videos/{self.video}/audio-edit"), ("get", "/api/studio/jobs"),
                            ("get", f"/api/videos/{self.video}/render-plan")):
            self.assertEqual(getattr(self.http, method)(url).status_code, 404, url)
        self.assertEqual(studio_job_bridge_off(), [], "a restart interrupts nothing while the feature is off")

    def test_3_off_the_data_is_intact(self):
        self.off()
        drafts = tab_routes._drafts()
        self.assertEqual(drafts.get(tab_routes.api, "alice", self.draft)["video_id"], self.video)
        self.assertEqual(drafts.plan_record(tab_routes.api, "alice", self.draft, "plan-0001")["status"], "applied")
        self.assertEqual(studio_jobs.get(self.started["studio_job_id"])["state"], "ready")
        self.assertEqual(studio_jobs.get(self.render["id"])["state"], "workprint")
        self.assertEqual(video_plan.state(video_store.get(self.long["id"]))["status"], "approved")
        self.assertEqual(video_plan.record(self.long["id"])["decided_by"], "alice")
        versions = [h["version"] for h in video_store.history(self.video)]
        self.assertTrue(set(self.versions_before) <= set(versions), "history lost nothing")

    def test_4_off_a_pending_ask_can_still_be_applied_and_discarded(self):
        self.off()
        applied = video_agent.apply(self.video, self.pending["id"])
        self.assertEqual(len(applied["project"]["tracks"][0]["clips"]), 6)
        self.assertEqual(video_agent.discard(self.video, self.second["id"])["status"], "discarded")

    def test_4b_off_a_film_with_shots_that_wait_stays_the_persons_to_edit(self):
        """A shot nobody has drawn or recorded yet was refused with the features off: the film could not be saved, heard or put back."""
        self.off()
        url = f"/api/videos/{self.waiting}"
        opened = self.http.get(url)
        self.assertEqual((opened.status_code, [b["kind"] for b in opened.json()["beats"]]), (200, ["drawn", "screen", "title"]))
        kinds = lambda answer: (answer.status_code, [b["kind"] for b in answer.json()["beats"]] if answer.status_code == 200 else answer.text)  # noqa: E731
        put = lambda **more: self.http.put(url, json={**self.http.get(url).json(), **more})  # noqa: E731
        self.assertEqual(kinds(put(title="Renamed while off")), (200, ["drawn", "screen", "title"]))
        video_audio.synthesize(video_store.get(self.waiting))
        self.assertEqual(kinds(put(beats=self.waits[2:])), (200, ["title"]), "they can be taken out")
        self.assertEqual(kinds(put(beats=self.waits)), (200, ["drawn", "screen", "title"]), "and put back, as Undo does")
        back = video_store.restore(self.moved, 1)
        self.assertEqual(([b["kind"] for b in back["beats"]], back["direction"]["way"]), (["drawn", "screen", "title"], "own"), "an older version comes back whole")
        for beat in self.waits[:2]:
            self.assertEqual(put(beats=[*self.waits, {**beat, "id": "more"}]).status_code, 422, "a new one is still not made while the feature is off")
        with self.assertRaises(ValueError):
            video_store.create("New", look="own", beats=self.waits, owner="alice", direction={"way": "own", "idea": "One line."})

    def test_5_turned_on_again_everything_resumes(self):
        # (runs after 4 by name: the Ask is applied or discarded; the rest of the work is what it was)
        settings.update_settings(host_features=dict(STUDIO))
        base = f"/api/tab-studio/drafts/{self.draft}"
        self.assertEqual(self.http.get(base).json()["video_id"], self.video)
        self.assertEqual(self.http.get(f"{base}/plans/plan-0001").json()["status"], "applied")
        listed = {j["id"]: j for j in self.http.get("/api/studio/jobs", params={"project_id": self.video}).json()["jobs"]}
        self.assertEqual(listed[self.render["id"]]["state"], "workprint")
        self.assertEqual(self.http.get(f"/api/videos/{self.video}/audio-edit").status_code, 200)
        self.assertEqual(self.http.get(f"/api/videos/{self.video}/camera-checks").status_code, 200)
        self.assertEqual(self.http.get(f"/api/videos/{self.video}/render-plan").status_code, 200)
        project = self.http.get(f"/api/videos/{self.video}").json()
        self.assertEqual(project["title"], "Edited while the features are off", "the edit made while off is kept")
        self.assertEqual(project["tracks"][1]["clips"][0]["link"]["to"], "close")
        # the render job that was running when the work stopped is interrupted at the next start and can be retried
        self.assertIn(self.render["id"], bridge.interrupt_on_start())
        again = studio_jobs.retry(self.render["id"])
        self.assertEqual((again["kind"], again["resume_from"], again["state"]), ("render", "queued", "queued"))
        # a new draft plan and a new Ask work as before
        with patch.object(video_agent, "ask_model", StandIn(GOOD)):
            replanned = self.http.post(f"{base}/plan", json={"request_id": "plan-0002"}).json()
        self.assertEqual(replanned["status"], "proposed")
        self.assertEqual(video_plan.state(video_store.get(self.long["id"]))["status"], "approved", "the approval survived the round trip")


def studio_job_bridge_off():
    return bridge.interrupt_on_start()


if __name__ == "__main__":
    unittest.main()
