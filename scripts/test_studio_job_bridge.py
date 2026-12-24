"""Studio render builder: real renders and creation drafts as typed Studio jobs (core/studio_job_bridge.py, host feature
studio_jobs). The job is acknowledged before the work, moves through its states, ends ready, failed or cancelled, is
interrupted on a restart, and its id rides on the answer as `studio_job_id`. The render queue is a stand-in. Off, nothing
changes."""
import json
import os
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
DATA = TestDataDirectory(prefix="studio-job-bridge-")
os.environ["JARVIS_DATA_DIR"] = DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(DATA.name, "vault"))

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from core import custom_tabs, settings, studio_job_bridge as bridge, studio_jobs, tab_api, video_render, video_store
from core.middleware import require_user
from routes import video_routes
settings.update_settings(enabled_tab_templates=["studio"])
custom_tabs.discover()
from kairos_tabs.studio import routes as tab_routes


def make():
    return video_store.create(title="Jobs", look="sport", bpm=120, fps=30, aspects=["16:9"],
                              beats=[{"id": "a", "kind": "title", "bars": 1, "text": "Hi"}, {"id": "b", "kind": "end", "bars": 1, "text": "Bye"}],
                              music={"mood": "calm", "volume": .5}, owner="alice", chat_key_="chat-alice")


def until(check, seconds=3.0):
    stop = time.time() + seconds
    while time.time() < stop:
        if check():
            return True
        time.sleep(.02)
    return False


class Queue:
    """A stand-in render queue: start() returns a job, status() reads the script the test sets."""
    def __init__(self):
        self.status = "queued"
        self.extra = {}
        self.seen_at_start = None
        self.fail_with = None

    def start(self, video_id, aspect, sample_of, mode):
        if self.fail_with:
            raise self.fail_with
        self.seen_at_start = [j["state"] for j in studio_jobs.drawer(video_id)]
        return {"id": "r1", "video_id": video_id, "status": "queued", "mode": mode}

    def read(self, job_id):
        return {"id": job_id, "status": self.status, "version": 1, **self.extra}


class RenderJobs(unittest.TestCase):
    def setUp(self):
        bridge.POLL = .02
        self.queue = Queue()
        for target, value in (("start", self.queue.start), ("status", self.queue.read)):
            patcher = patch.object(video_render, target, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        app = FastAPI()
        app.include_router(video_routes.router)
        app.dependency_overrides[require_user] = lambda: "alice"
        self.http = TestClient(app)
        self.http.__enter__()
        self.addCleanup(self.http.__exit__, None, None, None)
        self.addCleanup(lambda: settings.update_settings(host_features={}))
        self.project = make()
        self.url = f"/api/videos/{self.project['id']}/render"

    def on(self):
        settings.update_settings(host_features={"studio_jobs": True})

    def post(self, **body):
        return self.http.post(self.url, json={"aspect": "16:9", **body})

    def job(self, answer):
        return studio_jobs.get(answer["studio_job_id"])

    def test_off_the_answer_and_the_drawer_are_as_before(self):
        before = len(studio_jobs.drawer())
        answer = self.post().json()
        self.assertEqual(answer["id"], "r1")
        self.assertNotIn("studio_job_id", answer)
        self.assertEqual(len(studio_jobs.drawer()), before)

    def test_the_job_is_acknowledged_before_the_work_and_moves_to_ready(self):
        self.on()
        answer = self.post(mode="workprint").json()
        self.assertEqual(answer["id"], "r1")
        self.assertEqual(self.queue.seen_at_start, ["queued"], "the job existed, queued, when the render was asked to start")
        job = self.job(answer)
        self.assertEqual((job["kind"], job["mode"], job["aspect"], job["project_id"]), ("render", "workprint", "16:9", self.project["id"]))
        self.assertEqual(job["expected_revision"], self.project["version"])
        self.queue.status = "rendering 12/60"
        self.assertTrue(until(lambda: self.job(answer)["state"] == "workprint"))
        self.queue.status = "checking the finished file"
        self.assertTrue(until(lambda: self.job(answer)["state"] == "checking"))
        self.queue.status, self.queue.extra = "ready", {"file": "16-9-w1.mp4", "delivered": "delivered"}
        self.assertTrue(until(lambda: self.job(answer)["state"] == "ready"))
        done = self.job(answer)
        self.assertEqual(done["last_verified"], "checking")
        self.assertEqual(done["artifacts"][0]["path"], "16-9-w1.mp4")
        self.assertEqual([t["state"] for t in done["timings"]], ["queued", "workprint", "checking", "ready"])

    def test_a_render_that_is_ready_at_once_still_walks_every_state(self):
        self.on()
        self.queue.status, self.queue.extra = "ready", {"file": "16-9-v1.mp4"}
        answer = self.post().json()
        self.assertTrue(until(lambda: self.job(answer)["state"] == "ready"))
        self.assertEqual([t["state"] for t in self.job(answer)["timings"]], ["queued", "workprint", "checking", "ready"])

    def test_a_failed_render_is_a_failed_job_with_a_class(self):
        self.on()
        answer = self.post().json()
        self.queue.status = "failed: the renderer closed"
        self.assertTrue(until(lambda: self.job(answer)["state"] == "failed"))
        self.assertEqual(self.job(answer)["error"]["class"], "render")

    def test_a_cancelled_render_is_a_cancelled_job(self):
        self.on()
        answer = self.post().json()
        self.queue.status = "failed: cancelled"
        self.assertTrue(until(lambda: self.job(answer)["state"] == "cancelled"))
        self.assertEqual(self.job(answer)["error"]["class"], "cancelled")

    def test_a_render_refused_at_the_start_never_leaves_a_live_job(self):
        self.on()
        self.queue.fail_with = HTTPException(422, "cast: a character is gone")
        got = self.post()
        self.assertEqual(got.status_code, 422)
        latest = studio_jobs.drawer(self.project["id"])[0]
        self.assertEqual((latest["state"], latest["error"]["class"]), ("failed", "validation"))
        self.queue.fail_with = RuntimeError("FFmpeg is missing")
        try:
            self.assertGreaterEqual(self.post().status_code, 500)
        except RuntimeError:
            pass
        self.assertEqual(studio_jobs.drawer(self.project["id"])[0]["state"], "failed")
        self.assertEqual(studio_jobs.drawer(self.project["id"])[0]["error"]["class"], "render")

    def test_a_restart_interrupts_a_live_render_and_keeps_its_last_verified_step(self):
        self.on()
        live = bridge.begin_render(self.project, "master", "16-9")
        studio_jobs.move(live["id"], "workprint", verified=True)
        waiting = studio_jobs.start("create", "draft-x")
        for state in ("preparing", "planning", "proposed"):
            studio_jobs.move(waiting["id"], state)
        hit = bridge.interrupt_on_start()
        self.assertIn(live["id"], hit)
        self.assertNotIn(waiting["id"], hit, "a job waiting for the person is not interrupted")
        stopped = studio_jobs.get(live["id"])
        self.assertEqual((stopped["state"], stopped["last_verified"], stopped["error"]["class"]), ("interrupted", "queued", "interrupted"))
        self.assertEqual(studio_jobs.get(waiting["id"])["state"], "proposed")
        self.assertEqual(studio_jobs.retry(live["id"])["resume_from"], "queued")

    def test_off_a_restart_touches_nothing(self):
        live = studio_jobs.start("render", self.project["id"])
        self.assertEqual(bridge.interrupt_on_start(), [])
        self.assertEqual(studio_jobs.get(live["id"])["state"], "queued")


class CreateJobs(unittest.TestCase):
    GOOD = {"version": 1, "shots": [{"id": "open", "kind": "title", "seconds": 6, "text": "Meet Kairos"},
                                    {"id": "close", "kind": "end", "seconds": 6, "text": "Try it"}]}

    def setUp(self):
        app = FastAPI()
        app.include_router(tab_routes.router)
        app.dependency_overrides[require_user] = lambda: "alice"
        self.http = TestClient(app)
        patcher = patch.object(tab_api, "is_admin", return_value=False)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(lambda: settings.update_settings(host_features={}))
        import uuid
        self.draft = "draft-" + uuid.uuid4().hex[:12]
        self.base = f"/api/tab-studio/drafts/{self.draft}"

    def flags(self, jobs=True):
        settings.update_settings(host_features={"studio_drafts": True, "studio_storyboard": True, **({"studio_jobs": True} if jobs else {})})

    def model(self, *answers):
        from core import video_agent
        calls = []

        async def answer(text, endpoint_id=None):
            calls.append(text)
            item = answers[min(len(calls), len(answers)) - 1]
            return item if isinstance(item, str) else json.dumps(item)
        stub = patch.object(video_agent, "ask_model", answer)
        stub.start()
        self.addCleanup(stub.stop)
        return calls

    def start(self):
        self.http.put(self.base, json={"expected_revision": 0, "idea": "A 12-second launch film", "targets": [{"aspect": "16:9", "seconds": 12}]})
        return self.http.post(f"{self.base}/start", json={"request_id": "request-0001"})

    def test_off_the_draft_answers_carry_no_job(self):
        self.flags(jobs=False)
        self.model(self.GOOD)
        started = self.start().json()
        self.assertNotIn("studio_job_id", started)
        self.assertNotIn("studio_job_id", self.http.post(f"{self.base}/plan", json={"request_id": "plan-0001"}).json())

    def test_start_plan_and_apply_are_one_job_from_queued_to_ready(self):
        self.flags()
        self.model(self.GOOD)
        started = self.start().json()
        job_id = started["studio_job_id"]
        self.assertEqual(studio_jobs.get(job_id)["state"], "planning")
        self.assertEqual(studio_jobs.get(job_id)["kind"], "create")
        self.assertEqual(self.start().json()["studio_job_id"], job_id, "a retried start is the same job")
        planned = self.http.post(f"{self.base}/plan", json={"request_id": "plan-0001"}).json()
        self.assertEqual((planned["status"], planned["studio_job_id"]), ("proposed", job_id))
        self.assertEqual(studio_jobs.get(job_id)["state"], "proposed")
        applied = self.http.post(f"{self.base}/plans/plan-0001/apply")
        self.assertEqual(applied.status_code, 200, applied.text)
        self.assertEqual(applied.json()["studio_job_id"], job_id)
        done = studio_jobs.get(job_id)
        self.assertEqual((done["state"], done["last_verified"]), ("ready", "applying"))
        self.assertEqual([t["state"] for t in done["timings"]], ["queued", "preparing", "planning", "proposed", "applying", "ready"])
        replay = self.http.post(f"{self.base}/plans/plan-0001/apply").json()
        self.assertTrue(replay["replayed"])
        self.assertEqual(studio_jobs.get(job_id)["state"], "ready", "a replayed apply does not move an ended job")

    def test_planning_again_moves_the_same_job_back_and_a_failed_plan_fails_it(self):
        self.flags()
        self.model(self.GOOD, "not json at all", "still not json")
        job_id = self.start().json()["studio_job_id"]
        self.http.post(f"{self.base}/plan", json={"request_id": "plan-0001"})
        self.assertEqual(studio_jobs.get(job_id)["state"], "proposed")
        failed = self.http.post(f"{self.base}/plan", json={"request_id": "plan-0002"}).json()
        self.assertEqual(failed["status"], "failed")
        job = studio_jobs.get(job_id)
        self.assertEqual((job["state"], job["error"]["class"]), ("failed", "provider"))
        self.assertEqual(studio_jobs.retry(job_id)["resume_from"], "proposed")

    def test_a_stale_apply_leaves_the_job_waiting_for_the_person(self):
        self.flags()
        self.model(self.GOOD)
        started = self.start().json()
        self.http.post(f"{self.base}/plan", json={"request_id": "plan-0001"})
        project = video_store.get(started["video_id"])
        project["title"] = "Edited meanwhile"
        video_store.save(started["video_id"], project)
        self.assertEqual(self.http.post(f"{self.base}/plans/plan-0001/apply").status_code, 409)
        self.assertEqual(studio_jobs.get(started["studio_job_id"])["state"], "proposed")


if __name__ == "__main__":
    unittest.main()
