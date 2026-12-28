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
from core import custom_tabs, settings, studio_job_bridge as bridge, studio_jobs, tab_api, video_author, video_render, video_store
from core.middleware import require_user
from routes import video_routes
settings.update_settings(enabled_tab_templates=["studio"])
custom_tabs.discover()
from kairos_tabs.studio import routes as tab_routes
from scripts.feature_isolation import start_off
start_off("studio_jobs", "studio_cancel", "studio_drafts", "studio_storyboard")  # on for everyone; each test here switches on what it checks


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

    def cancel(self, job_id):
        self.cancelled = [*getattr(self, "cancelled", []), job_id]
        self.status = "failed: cancelled"
        return self.read(job_id)

    def read(self, job_id):
        return {"id": job_id, "status": self.status, "version": 1, **self.extra}


class RenderJobs(unittest.TestCase):
    def setUp(self):
        bridge.POLL = .02
        self.queue = Queue()
        for target, value in (("start", self.queue.start), ("status", self.queue.read), ("cancel", self.queue.cancel)):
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

    def test_cancel_stops_the_render_itself(self):
        settings.update_settings(host_features={"studio_jobs": True, "studio_cancel": True})
        self.queue.status = "rendering 40%"
        job = self.post().json()["studio_job_id"]
        self.assertTrue(until(lambda: studio_jobs.get(job)["state"] == "workprint"))
        self.assertEqual(self.http.post(f"/api/studio/jobs/{job}/cancel").json()["state"], "cancelled")
        self.assertEqual(self.queue.cancelled, ["r1"])
        self.queue.status = "ready"
        time.sleep(.1)
        self.assertEqual(studio_jobs.get(job)["state"], "cancelled", "a late result is not applied")
        self.assertEqual(self.http.post(f"/api/studio/jobs/{job}/cancel").status_code, 422)
        self.assertEqual(self.queue.cancelled, ["r1"], "told once")

    def test_retry_renders_again_and_a_second_press_starts_nothing(self):
        self.on()
        self.queue.status = "failed: out of disk"
        old = self.post(mode="workprint").json()["studio_job_id"]
        self.assertTrue(until(lambda: studio_jobs.get(old)["state"] == "failed"))
        self.queue.status = "rendering 5%"
        with patch.object(video_render, "start", side_effect=self.queue.start) as started:
            new = self.http.post(f"/api/studio/jobs/{old}/retry").json()
            twice = self.http.post(f"/api/studio/jobs/{old}/retry").json()
            self.assertEqual([c.args for c in started.call_args_list], [(self.project["id"], "16:9", None, "workprint")])
        self.assertEqual((new["repeats"], new["render_job_id"], new["costs_provider_call"]), (old, "r1", False))
        self.assertEqual(twice["id"], new["id"])
        self.queue.status = "ready"
        self.assertTrue(until(lambda: studio_jobs.get(new["id"])["state"] == "ready"))
        self.assertEqual(self.http.post(f"/api/studio/jobs/{new['id']}/retry").status_code, 409, "a finished job has nothing to retry")

    def test_a_stopped_drawing_goes_on_with_retry_for_its_owner_only(self):
        settings.update_settings(host_features={"studio_jobs": True, "studio_cancel": True, "studio_free_direction": True})
        film = video_store.create(title="Drawn", look="own", direction={"way": "free"}, owner="alice", chat_key_=None,
                                  beats=[{"id": "d", "kind": "drawn", "text": "Sky", "drawn": {"seconds": 2}}])
        old = studio_jobs.start("draw", film["id"], model="m1", endpoint="e1")
        path, begun = f"/api/studio/jobs/{old['id']}", []
        waiting = self.http.post(f"/api/videos/{film['id']}/drawn", json={"aspect": "16:9"})
        self.assertEqual((waiting.status_code, waiting.json()["waits"], waiting.json()["failed"]), (200, ["d"], {}), "an unwritten shot waits; it did not fail")
        self.assertEqual(self.http.post(path + "/cancel").json()["state"], "cancelled")
        with patch.object(video_author, "start", side_effect=lambda *a: begun.append(a) or True):
            new = self.http.post(path + "/retry").json()
            self.assertEqual(self.http.post(path + "/retry").json()["id"], new["id"], "a second press starts nothing")
        self.assertEqual((new["repeats"], new["costs_provider_call"], [a[:2] for a in begun]), (old["id"], True, [(film["id"], "e1")]))
        self.http.post(f"/api/studio/jobs/{new['id']}/cancel")
        with patch.object(video_store, "get", return_value={**film, "owner": "bob"}):
            self.assertEqual(self.http.post(f"/api/studio/jobs/{new['id']}/retry").status_code, 404)
        with patch.object(video_author, "waiting", return_value=[]):
            self.assertEqual(self.http.post(f"/api/studio/jobs/{new['id']}/retry").status_code, 409)

    def test_a_retry_that_cannot_start_ends_failed(self):
        self.on()
        self.queue.status = "failed: x"
        old = self.post().json()["studio_job_id"]
        self.assertTrue(until(lambda: studio_jobs.get(old)["state"] == "failed"))
        self.queue.fail_with = ValueError("FFmpeg is missing.")
        self.assertEqual(self.http.post(f"/api/studio/jobs/{old}/retry").status_code, 422)
        self.assertEqual({j["state"] for j in studio_jobs.drawer(self.project["id"])}, {"failed"}, "nothing is left queued")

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
        self.assertIn("This model could not write a shot plan", failed["error"])
        self.assertIn("choose another model", failed["error"])
        job = studio_jobs.get(job_id)
        self.assertEqual((job["state"], job["error"]["class"]), ("failed", "provider"))
        self.assertEqual(studio_jobs.retry(job_id)["resume_from"], "proposed")

    def test_what_did_not_fit_is_said_without_our_field_names(self):
        self.flags()
        self.model(*[json.dumps({"version": 1, "shots": [{"id": "s1", "kind": "poem", "seconds": 4, "text": "x"}]})] * 2)
        self.start()
        failed = self.http.post(f"{self.base}/plan", json={"request_id": "plan-0001"}).json()
        self.assertTrue(any(e.startswith("Shot 1, kind: choose title") for e in failed["errors"]), failed["errors"])
        self.assertNotIn("shots[", str(failed["errors"]))
        # A direction is never the reason for a refusal, and an answer that is no plan is said so (a film without a style).
        for name, answer, said in (("plan-0002", json.dumps({"version": 1, "shots": [{"id": "s1", "kind": "poem", "seconds": 4, "text": "x"}]}), None),
                                   ("plan-0003", "no plan at all", ["The answer was not a plan."]), ("plan-0004", '{"version": 1, "shots": [', ["The answer was not a plan."])):
            self.model(answer, answer)
            errors = self.http.post(f"{self.base}/plan", json={"request_id": name}).json()["errors"]
            self.assertFalse([e for e in errors if e.startswith(("idea", "free")) or "JSON" in e], errors)
            self.assertEqual(errors, said or errors)
        # What the page then does with Create: the failed draft's idea, style, format and references as a new draft that starts.
        failed = self.http.get(self.base).json()
        again = self.base.rsplit("/", 1)[0] + "/draft-again-0001"
        body = {k: failed[k] for k in ("idea", "style", "targets", "binding", "references")}
        self.assertEqual(self.http.put(again, json={"expected_revision": 0, **body}).status_code, 200)
        started = self.http.post(again + "/start", json={"request_id": "start-again-0001"})
        self.assertEqual(started.status_code, 200, started.text)
        self.assertNotEqual(started.json()["video_id"], failed["video_id"])

    def jobs(self):
        app = FastAPI()
        app.include_router(tab_routes.router)
        app.include_router(video_routes.router)
        app.dependency_overrides[require_user] = lambda: "alice"
        self.http = TestClient(app)
        self.http.__enter__()
        self.addCleanup(self.http.__exit__, None, None, None)

    def test_retry_plans_the_draft_again_in_the_background(self):
        self.jobs()
        self.flags()
        calls = self.model("no", "still no", self.GOOD)
        started = self.start().json()
        old = started["studio_job_id"]
        self.http.post(f"{self.base}/plan", json={"request_id": "plan-0001"})
        self.assertEqual(studio_jobs.get(old)["state"], "failed")
        self.assertIn(old, [j["id"] for j in studio_jobs.drawer(started["video_id"])], "a creation shows in its video's list")
        new = self.http.post(f"/api/studio/jobs/{old}/retry").json()
        self.assertEqual((new["repeats"], new["draft_id"]), (old, self.draft))
        self.assertEqual(self.http.get(f"{self.base}/plans/{new['plan_request_id']}").status_code, 200, "the plan is there as soon as this answers")
        self.assertTrue(until(lambda: studio_jobs.get(new["id"])["state"] == "proposed"), studio_jobs.get(new["id"]))
        self.assertEqual(len(calls), 3)
        self.assertEqual(self.http.get(f"{self.base}/plans/{new['plan_request_id']}").json()["status"], "proposed")
        self.assertEqual(self.http.post(f"{self.base}/plans/{new['plan_request_id']}/apply").status_code, 200)
        self.assertEqual(studio_jobs.get(new["id"])["state"], "ready")

    def test_cancel_stops_the_model_call(self):
        import asyncio
        self.jobs()
        settings.update_settings(host_features={"studio_drafts": True, "studio_storyboard": True, "studio_jobs": True, "studio_cancel": True})
        from core import video_agent
        seen = []
        self.model("no", "still no")
        old = self.start().json()["studio_job_id"]
        self.http.post(f"{self.base}/plan", json={"request_id": "plan-0001"})

        async def slow(text, endpoint_id=None):
            seen.append("asked")
            try:
                await asyncio.sleep(30)
            except asyncio.CancelledError:
                seen.append("stopped")
                raise
        with patch.object(video_agent, "ask_model", slow):
            new = self.http.post(f"/api/studio/jobs/{old}/retry").json()
            self.assertTrue(until(lambda: seen == ["asked"]))
            self.assertEqual(self.http.post(f"/api/studio/jobs/{new['id']}/cancel").status_code, 200)
            self.assertTrue(until(lambda: seen == ["asked", "stopped"]))
        self.assertTrue(until(lambda: self.http.get(f"{self.base}/plans/{new['plan_request_id']}").json()["status"] == "failed"))
        self.assertEqual(studio_jobs.get(new["id"])["state"], "cancelled")

    def test_a_creation_that_was_never_made_cannot_be_retried_and_leaves_no_job(self):
        self.jobs()
        self.flags()
        self.http.put(self.base, json={"expected_revision": 0, "idea": "A film"})
        old = studio_jobs.start("create", self.draft)
        studio_jobs.move(old["id"], "failed", error="x")
        answer = self.http.post(f"/api/studio/jobs/{old['id']}/retry")
        self.assertEqual((answer.status_code, "Send it from Create" in answer.text), (409, True))
        self.assertEqual(len(studio_jobs.drawer(self.draft)), 1)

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
