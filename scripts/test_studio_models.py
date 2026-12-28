"""2.4.0 Studio audit gaps, the models builder: probed capabilities and their revision, the shared model binding and its
stale estimate, the per-run read-only frame bridge, cancel for Ask runs and Studio jobs, failures as product states, the
model switch and its resume tokens, and the evidence record. Every behaviour is behind a host feature, tried here on its own.
No network, no model, no render: models are functions here."""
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
fixture = TestDataDirectory(prefix="studio-models-test-")
os.environ["JARVIS_DATA_DIR"] = fixture.name

from fastapi import FastAPI
from fastapi.testclient import TestClient
from core import (frame_bridge, host_features, model_capabilities, model_endpoints, studio_binding, studio_jobs, studio_states,
                  studio_switch, video_agent, video_evidence, video_lookfix, video_store)
from core.middleware import require_user
from core.session_manager import session_manager
from routes import video_routes
from scripts.feature_isolation import start_off
start_off("studio_model_probes", "studio_binding", "studio_cancel", "studio_states", "studio_switch", "studio_evidence", "studio_jobs")  # on for everyone; each test here switches on what it checks


def flags(*names):
    return patch.object(host_features, "enabled", side_effect=lambda name: name in names)


def fresh_endpoints(case):
    model_endpoints.ENDPOINTS_FILE = str(Path(fixture.name) / f"endpoints-{case._testMethodName}.json")
    case.addCleanup(setattr, model_endpoints, "ENDPOINTS_FILE", None)


def make_video(n=3):
    beats = [{"id": f"b{i + 1}", "kind": "title", "bars": .5, "text": f"Shot {i + 1}"} for i in range(n - 1)]
    beats.append({"id": "end", "kind": "end", "bars": .5, "text": "The end"})
    return video_store.create(title="Models", look="sport", bpm=120, fps=30, aspects=["16:9"], beats=beats,
                              music={"mood": "calm", "volume": .7}, owner="alice", chat_key_="chat-alice")


def client():
    app = FastAPI()
    app.include_router(video_routes.router)
    app.dependency_overrides[require_user] = lambda: "alice"
    return TestClient(app)


def edit(beat, text):
    return json.dumps({"reply": "Done.", "ops": [{"op": "set", "id": beat, "field": "text", "value": text}], "resolved": []})


class Features(unittest.TestCase):
    def test_each_new_feature_follows_its_own_switch(self):
        parts = {"studio_model_probes": model_capabilities, "studio_binding": studio_binding, "studio_states": studio_states,
                 "studio_switch": studio_switch, "studio_evidence": video_evidence}
        self.assertFalse(any(part.enabled() for part in parts.values()))
        for name in parts:
            with patch.object(host_features, "_overrides", return_value={name: True}):
                self.assertEqual({n: part.enabled() for n, part in parts.items()}, {n: n == name for n in parts})


class Capabilities(unittest.TestCase):
    def setUp(self):
        fresh_endpoints(self)
        self.claude = model_endpoints.create_endpoint("Claude Code", kind="claude_cli")
        self.codex = model_endpoints.create_endpoint("Codex", kind="codex_cli")
        self.local = model_endpoints.create_endpoint("Local text", "http://127.0.0.1:11434/v1", "llama3", kind="local")

    def test_each_task_is_supported_unavailable_or_unverified_with_a_reason(self):
        claude = model_capabilities.tasks_for(self.claude)
        self.assertEqual(claude["frame_review"]["status"], "supported")
        self.assertTrue(claude["frame_review"]["supported"] and claude["frame_review"]["why"] is None)
        codex = model_capabilities.tasks_for(self.codex)
        self.assertEqual(codex["frame_review"]["status"], "unverified", "declared adapter, not proven: unverified, not supported")
        self.assertFalse(codex["frame_review"]["supported"])
        self.assertIn("not been proven", codex["frame_review"]["reason"])
        self.assertEqual(codex["plan_and_edit"]["status"], "supported")
        self.assertEqual(codex["checks_only"]["status"], "supported")
        local = model_capabilities.tasks_for(self.local)
        self.assertEqual(local["frame_review"]["status"], "unavailable")
        self.assertIn("cannot be sent pictures", local["frame_review"]["reason"])
        for task in local.values():
            self.assertIn(task["status"], model_capabilities.STATUSES)
            self.assertTrue(task["reason"])

    def test_the_revision_moves_only_when_a_probe_result_changes(self):
        self.assertEqual(model_capabilities.revision(self.codex["id"]), 0)
        first = model_capabilities.record_probe(self.codex["id"], None, "frame_review", "supported", "Fixture proof.")
        self.assertEqual((first["changed"], first["capability_revision"]), (True, 1))
        same = model_capabilities.record_probe(self.codex["id"], None, "frame_review", "supported", "Fixture proof.")
        self.assertEqual((same["changed"], same["capability_revision"]), (False, 1))
        again = model_capabilities.record_probe(self.codex["id"], None, "frame_review", "unavailable", "Failed later.")
        self.assertEqual(again["capability_revision"], 2)
        self.assertEqual(model_capabilities.revision(self.claude["id"]), 0, "another connection is untouched")
        with self.assertRaises(ValueError):
            model_capabilities.record_probe(self.codex["id"], None, "frame_review", "maybe", "x")
        with self.assertRaises(LookupError):
            model_capabilities.record_probe("nothere", None, "frame_review", "supported", "x")

    def test_a_failed_probe_disables_that_task_only(self):
        def prober(endpoint, model, task):
            if task == "plan_and_edit":
                raise RuntimeError("the connection refused")
            return "supported", "Fine."
        failed = model_capabilities.probe(self.claude["id"], None, "plan_and_edit", prober)
        self.assertEqual(failed["status"], "unavailable")
        self.assertIn("refused", failed["reason"])
        model_capabilities.probe(self.claude["id"], None, "checks_only", prober)
        tasks = model_capabilities.tasks_for(self.claude)
        self.assertEqual(tasks["plan_and_edit"]["status"], "unavailable")
        self.assertEqual(tasks["frame_review"]["status"], "supported", "frame review is untouched by a failed plan probe")
        self.assertEqual(tasks["checks_only"]["status"], "supported")
        self.assertFalse(model_capabilities.task_ok(self.claude["id"], None, "plan_and_edit")["ok"])
        self.assertTrue(model_capabilities.task_ok(self.claude["id"], None, "frame_review")["ok"])
        odd = model_capabilities.probe(self.claude["id"], None, "checks_only", lambda e, m, t: ("great", "?"))
        self.assertEqual(odd["status"], "unverified")

    def test_results_are_kept_per_model(self):
        model_capabilities.record_probe(self.local["id"], "other-model", "plan_and_edit", "unavailable", "That model is not loaded.")
        self.assertEqual(model_capabilities.tasks_for(self.local)["plan_and_edit"]["status"], "supported")
        self.assertEqual(model_capabilities.tasks_for(self.local, "other-model")["plan_and_edit"]["status"], "unavailable")

    def test_the_local_probe_proves_only_what_this_computer_can_tell(self):
        self.assertEqual(model_capabilities.local_probe(self.codex, "", "checks_only")[0], "supported")
        self.assertEqual(model_capabilities.local_probe(self.codex, "", "frame_review")[0], "unverified")

    def test_the_connection_view_names_its_revision(self):
        model_capabilities.record_probe(self.codex["id"], None, "frame_review", "supported", "Fixture proof.")
        view = model_capabilities.connection_view(self.codex)
        self.assertEqual(view["capability_revision"], 1)
        self.assertEqual(view["tasks"]["frame_review"]["status"], "supported")
        self.assertEqual(view["tasks"]["frame_review"]["source"], "probe")


class Bridge(unittest.TestCase):
    def test_only_this_runs_generated_frames_are_readable_and_the_grant_is_revoked(self):
        evidence = Path(fixture.name) / "evidence-run"
        evidence.mkdir()
        (evidence / "sheet.jpg").write_bytes(b"\xff\xd8sheet")
        (evidence / "notes.txt").write_text("not a picture")
        outside = Path(fixture.name) / "outside.jpg"
        outside.write_bytes(b"\xff\xd8secret")
        bridge = frame_bridge.FrameBridge("run1", evidence)
        root = Path(bridge.grant()["root"])
        added = bridge.add("a frame", b"\xff\xd8frame")
        adopted = bridge.adopt(evidence / "sheet.jpg", "contact sheet")
        grant = bridge.grant()
        self.assertEqual([f["name"] for f in grant["files"]], [added, adopted])
        self.assertEqual(grant["mode"], "read")
        self.assertEqual(bridge.read(grant["token"], added), b"\xff\xd8frame")
        self.assertEqual(bridge.read(grant["token"], adopted), b"\xff\xd8sheet")
        self.assertFalse(os.access(root / added, os.W_OK), "the copy is read-only")
        # containment: nothing else is reachable
        with self.assertRaises(PermissionError):
            bridge.adopt(outside)
        with self.assertRaises(PermissionError):
            bridge.adopt(evidence / ".." / "outside.jpg")
        with self.assertRaises(ValueError):
            bridge.adopt(evidence / "notes.txt")
        with self.assertRaises(PermissionError):
            bridge.read(grant["token"], "../outside.jpg")
        with self.assertRaises(PermissionError):
            bridge.read(grant["token"], str(outside))
        with self.assertRaises(PermissionError):
            bridge.read(grant["token"], "frame-099.jpg")
        with self.assertRaises(PermissionError):
            bridge.read("not-the-token", added)
        with self.assertRaises(ValueError):
            bridge.add("text", b"x", suffix=".txt")
        # revocation: the folder goes, the token stops working, and nothing new can be added
        bridge.revoke()
        self.assertTrue(bridge.closed)
        self.assertFalse(root.exists())
        for call in (lambda: bridge.read(grant["token"], added), lambda: bridge.grant(), lambda: bridge.add("x", b"y")):
            with self.assertRaises(frame_bridge.BridgeClosed):
                call()
        bridge.revoke()      # twice is fine
        self.assertIsNone(frame_bridge.active("run1"))
        self.assertTrue(outside.exists(), "revoking never touches files outside the bridge")

    def test_a_bridge_without_an_evidence_folder_takes_bytes_only_and_the_with_block_revokes(self):
        with frame_bridge.FrameBridge("run2") as bridge:
            root = Path(bridge.grant()["root"])
            with self.assertRaises(PermissionError):
                bridge.adopt(__file__)
            self.assertIs(frame_bridge.active("run2"), bridge)
            self.assertEqual(bridge.describe()["scope"], "only this run's frames, deleted when the run ends")
        self.assertFalse(root.exists())
        self.assertTrue(frame_bridge.revoke_run("nope") is False)

    def test_a_link_out_of_the_evidence_folder_is_refused(self):
        evidence = Path(fixture.name) / "evidence-links"
        evidence.mkdir()
        target = Path(fixture.name) / "elsewhere.png"
        target.write_bytes(b"png")
        link = evidence / "link.png"
        try:
            os.symlink(target, link)
        except (OSError, NotImplementedError):
            self.skipTest("this machine cannot make links without a privilege; containment above still holds")
        with frame_bridge.FrameBridge("run3", evidence) as bridge:
            with self.assertRaises(PermissionError):
                bridge.adopt(link)

    def test_an_adapter_with_no_sender_is_unsupported_and_a_sender_runs_inside_a_bridge_that_is_revoked(self):
        fresh_endpoints(self)
        codex = model_endpoints.create_endpoint("Codex", kind="codex_cli")
        pictures = [{"label": "Picture 1", "jpeg": b"\xff\xd8one"}, {"label": "Picture 2", "jpeg": b"\xff\xd8two"}]
        seen = {}

        async def sender(endpoint, system, text, grant, bridge):
            seen["files"] = [f["name"] for f in grant["files"]]
            seen["read"] = bridge.read(grant["token"], grant["files"][0]["name"])
            seen["root"] = Path(grant["root"])
            seen["grant"] = grant
            seen["bridge"] = bridge
            return "reply"
        original = video_lookfix.IMAGE_ADAPTERS["codex_cli"]
        try:
            video_lookfix.declare_image_adapter("codex_cli", "the Codex fixture", "file_bridge", lambda e: True)
            with flags("studio_model_probes"):
                with self.assertRaises(ValueError) as refused:
                    asyncio.run(video_lookfix.ask(codex["id"], "s", "t", pictures))
                self.assertIn("unsupported", str(refused.exception))
                video_lookfix.declare_image_adapter("codex_cli", "the Codex fixture", "file_bridge", lambda e: True, sender)
                self.assertEqual(asyncio.run(video_lookfix.ask(codex["id"], "s", "t", pictures)), "reply")
            self.assertEqual((seen["files"], seen["read"]), (["frame-001.jpg", "frame-002.jpg"], b"\xff\xd8one"))
            self.assertFalse(seen["root"].exists(), "the folder is gone when the look ends")
            with self.assertRaises(frame_bridge.BridgeClosed):
                seen["bridge"].read(seen["grant"]["token"], "frame-001.jpg")
            with self.assertRaises(ValueError):       # feature off: pictures are never sent to a connection that cannot see
                asyncio.run(video_lookfix.ask(codex["id"], "s", "t", pictures))
        finally:
            video_lookfix.IMAGE_ADAPTERS["codex_cli"] = original


class States(unittest.TestCase):
    def setUp(self):
        fresh_endpoints(self)

    def test_each_state_has_its_action_and_no_private_id(self):
        endpoint = model_endpoints.create_endpoint("Mine", kind="codex_cli")
        for state, action in studio_states.ACTIONS.items():
            body = studio_states.failure("Something about " + endpoint["id"] + " and me@example.com in C:\\Users\\Someone\\file.mp4", state)
            self.assertEqual((body["state"], body["action"]), (state, action))
            for private in (endpoint["id"], "me@example.com", "Someone"):
                self.assertNotIn(private, body["message"])
        self.assertEqual(studio_states.failure("x", "field_error", "binding")["field"], "binding")
        self.assertEqual(studio_states.ACTIONS, {"field_error": "fix_field", "stale_revision": "compare", "stale_estimate": "refresh_estimate",
                                                 "endpoint_unavailable": "reconnect_or_switch", "missing_file": "relink",
                                                 "budget_exceeded": "pause", "worker_offline": "reconnect", "cancelled": "none"})
        with self.assertRaises(ValueError):
            studio_states.failure("x", "nonsense")

    def test_exceptions_map_to_states(self):
        from core import cli_env, design_render_bridge
        cases = [(ValueError("request: describe the change"), "field_error"),
                 (video_agent.ProposalConflict(["x"]), "stale_revision"),
                 (video_store.VersionConflict(5, 4) if hasattr(video_store, "VersionConflict") else video_agent.ProposalConflict([]), "stale_revision"),
                 (studio_binding.Stale(), "stale_estimate"),
                 (LookupError("No such model connection."), "endpoint_unavailable"),
                 (cli_env.SignInUnavailable("signed out"), "endpoint_unavailable"),
                 (LookupError("That image is not in this video."), "missing_file"),
                 (FileNotFoundError("gone"), "missing_file"),
                 (ValueError("The spending cap was reached"), "budget_exceeded"),
                 (design_render_bridge.Unavailable("Look and fix renders workprints, which needs the Kairos desktop app."), "worker_offline"),
                 (asyncio.CancelledError(), "cancelled"),
                 (studio_states.StudioFailure("stopped", "cancelled"), "cancelled")]
        for error, state in cases:
            self.assertEqual(studio_states.classify(error), state, repr(error))
        self.assertIsNone(studio_states.classify(ValueError("This change is not waiting to be applied.")), "a plain error stays plain")
        self.assertIsNone(studio_states.classify(KeyError("x")))

    def test_off_a_route_answers_as_before_and_on_with_a_state(self):
        p = make_video()
        web = client()
        off = web.post(f"/api/videos/{p['id']}/agent/ask", json={"request": ""})
        self.assertEqual(off.status_code, 422)
        self.assertIsInstance(off.json()["detail"], str)
        with flags("studio_states"):
            on = web.post(f"/api/videos/{p['id']}/agent/ask", json={"request": ""})
        self.assertEqual(on.status_code, 422)
        detail = on.json()["detail"]
        self.assertEqual((detail["state"], detail["action"], detail["field"]), ("field_error", "fix_field", "request"))
        self.assertIn("describe the change", detail["message"])
        with flags("studio_states"):
            gone = web.post(f"/api/videos/{p['id']}/agent/ask", json={"request": "x", "endpoint_id": "nothere1234"})
        self.assertEqual((gone.status_code, gone.json()["detail"]["state"]), (409, "endpoint_unavailable"))
        self.assertNotIn("nothere1234", json.dumps(gone.json()))
        with flags("studio_states"):
            lost = web.post(f"/api/videos/{p['id']}/agent/runs/rdeadbeef01/apply")
        self.assertEqual(lost.status_code, 404)

    def test_a_missing_connection_for_ask_is_endpoint_unavailable_and_names_no_id(self):
        p = make_video()
        with flags("studio_states"):
            got = client().post(f"/api/videos/{p['id']}/agent/ask", json={"request": "make it shorter"})
        self.assertEqual(got.status_code, 409)
        detail = got.json()["detail"]
        self.assertEqual((detail["state"], detail["action"]), ("endpoint_unavailable", "reconnect_or_switch"))


class Binding(unittest.TestCase):
    def setUp(self):
        fresh_endpoints(self)
        self.claude = model_endpoints.create_endpoint("Claude Code", kind="claude_cli")
        self.api = model_endpoints.create_endpoint("Other", "https://api.example.test/v1", "m1", api_key="k", kind="api", supports_images=True)

    def test_the_shapes_normalize_to_one_binding_and_conflicts_are_refused(self):
        a = self.api["id"]
        self.assertEqual(studio_binding.normalize({"endpoint_id": a}), {"endpoint_id": a})
        self.assertEqual(studio_binding.normalize(endpoint_id=a), {"endpoint_id": a}, "an endpoint_id-only caller works")
        self.assertEqual(studio_binding.normalize({"endpoint_id": a, "model": "m2"}, effort="high"),
                         {"endpoint_id": a, "model_id": "m2", "effort": "high"})
        self.assertEqual(studio_binding.normalize({"endpoint_id": a, "model_id": "m2"}, model_id="m2"),
                         {"endpoint_id": a, "model_id": "m2"})
        self.assertIsNone(studio_binding.normalize())
        for bad in (dict(binding={"endpoint_id": a}, endpoint_id="other"),
                    dict(binding={"endpoint_id": a, "model_id": "m1"}, model_id="m2"),
                    dict(binding={"endpoint_id": a, "model_id": "m1", "model": "m2"}),
                    dict(binding={"endpoint_id": a, "effort": "low"}, effort="high"),
                    dict(binding={"endpoint_id": a, "extra": 1}),
                    dict(binding={"model_id": "m1"}),
                    dict(binding={"endpoint_id": a, "model_id": "m; rm -rf"}),
                    dict(binding={"endpoint_id": a, "effort": "HIGH; rm"}),
                    dict(binding="nope")):
            with self.assertRaises(ValueError, msg=bad) as caught:
                studio_binding.normalize(**bad)
            self.assertTrue(str(caught.exception).startswith("binding:"), str(caught.exception))

    def test_an_unknown_connection_or_effort_is_refused_not_swapped(self):
        with self.assertRaises(LookupError):
            studio_binding.resolve({"endpoint_id": "nothere"})
        got = studio_binding.resolve({"endpoint_id": self.api["id"], "model_id": "m2"})
        self.assertEqual(got["binding"], {"endpoint_id": self.api["id"], "model_id": "m2"})
        self.assertIn("(m2)", got["label"])
        with self.assertRaises(ValueError):
            studio_binding.resolve({"endpoint_id": self.api["id"], "effort": "high"})   # an API model that publishes no effort
        with patch("core.model_catalog.supported_efforts", return_value=["low", "high"]):
            self.assertEqual(studio_binding.resolve({"endpoint_id": self.claude["id"], "effort": "high"})["binding"]["effort"], "high")
            with self.assertRaises(ValueError):
                studio_binding.resolve({"endpoint_id": self.claude["id"], "effort": "ultra"})

    def test_the_estimate_id_follows_the_binding_the_video_and_the_price(self):
        p = make_video()
        with flags("studio_binding"):
            a = video_lookfix.estimate(p["id"], "16:9", self.claude["id"])
            b = video_lookfix.estimate(p["id"], "16:9", self.claude["id"])
            self.assertEqual(a["estimate_id"], b["estimate_id"], "the same question, the same id")
            self.assertEqual(a["binding"], {"endpoint_id": self.claude["id"]})
            self.assertNotEqual(a["estimate_id"], video_lookfix.estimate(p["id"], "16:9", self.api["id"])["estimate_id"])
            self.assertNotEqual(a["estimate_id"], video_lookfix.estimate(p["id"], "16:9", self.claude["id"], "other-model")["estimate_id"])
            self.assertNotEqual(a["estimate_id"], video_lookfix.estimate(p["id"], "16:9", self.claude["id"], None, "high")["estimate_id"])
            edited = json.loads(json.dumps(video_store.get(p["id"])))
            edited["beats"][0]["text"] = "Changed"
            video_store.save(p["id"], edited)
            self.assertNotEqual(a["estimate_id"], video_lookfix.estimate(p["id"], "16:9", self.claude["id"])["estimate_id"], "the video moved")
            price = video_lookfix.estimate(p["id"], "16:9", self.api["id"])
            with patch("core.run_cost.rates_for", return_value={"rates": {"input": 1.0, "output": 2.0}, "source": "a fixture"}):
                self.assertNotEqual(price["estimate_id"], video_lookfix.estimate(p["id"], "16:9", self.api["id"])["estimate_id"], "the price terms moved")
        self.assertNotIn("estimate_id", video_lookfix.estimate(p["id"], "16:9", self.claude["id"]), "off: as before")

    def test_a_start_with_a_stale_estimate_is_refused_409_and_one_without_an_id_still_works(self):
        p = make_video()
        web = client()
        with flags("studio_binding"):
            first = web.get(f"/api/videos/{p['id']}/lookfix", params={"aspect": "16:9", "endpoint_id": self.claude["id"]}).json()["estimate"]
            self.assertTrue(first["estimate_id"].startswith("est_"))
            edited = json.loads(json.dumps(video_store.get(p["id"])))
            edited["beats"][0]["text"] = "Edited after the estimate"
            video_store.save(p["id"], edited)
            stale = web.post(f"/api/videos/{p['id']}/lookfix", json={"aspect": "16:9", "endpoint_id": self.claude["id"],
                                                                     "estimate_id": first["estimate_id"]})
            self.assertEqual(stale.status_code, 409, stale.text)
            self.assertEqual((stale.json()["detail"]["state"], stale.json()["detail"]["action"]), ("stale_estimate", "refresh_estimate"))
            junk = web.post(f"/api/videos/{p['id']}/lookfix", json={"aspect": "16:9", "endpoint_id": self.claude["id"], "estimate_id": "est_nope"})
            self.assertEqual(junk.status_code, 409)
            conflicting = web.post(f"/api/videos/{p['id']}/lookfix", json={"aspect": "16:9", "endpoint_id": self.claude["id"],
                                                                           "binding": {"endpoint_id": self.api["id"]}})
            self.assertEqual(conflicting.status_code, 422)
            unknown = web.post(f"/api/videos/{p['id']}/lookfix", json={"aspect": "16:9", "binding": {"endpoint_id": "nothere"}})
            self.assertEqual(unknown.status_code, 404)
            fresh = web.get(f"/api/videos/{p['id']}/lookfix", params={"aspect": "16:9", "endpoint_id": self.claude["id"]}).json()["estimate"]
            self.assertNotEqual(fresh["estimate_id"], first["estimate_id"])
            # a current id passes the check (the run itself is then stopped by what this test machine lacks, never as stale)
            self.assertNotEqual(web.post(f"/api/videos/{p['id']}/lookfix", json={"aspect": "16:9", "endpoint_id": self.claude["id"],
                                                                                  "estimate_id": fresh["estimate_id"]}).status_code, 409)
            self.assertNotEqual(web.post(f"/api/videos/{p['id']}/lookfix", json={"aspect": "16:9", "endpoint_id": self.claude["id"]}).status_code, 409)
        off = web.post(f"/api/videos/{p['id']}/lookfix", json={"aspect": "16:9", "estimate_id": "est_" + "0" * 24})
        self.assertEqual(off.status_code, 404, "off: the new fields do not exist")

    def test_ask_reads_the_same_binding(self):
        p = make_video()
        seen = []

        async def model(text, endpoint_id=None, **extra):
            seen.append((endpoint_id, extra))
            return json.dumps({"reply": "Nothing to change.", "ops": [], "resolved": []})
        web = client()
        with flags("studio_binding"), patch.object(video_agent, "ask_model", model):
            ok = web.post(f"/api/videos/{p['id']}/agent/ask", json={"request": "hello", "binding": {"endpoint_id": self.api["id"], "model_id": "m2"}})
            self.assertEqual(ok.status_code, 200, ok.text)
            self.assertEqual(seen, [(self.api["id"], {"model_id": "m2"})])
            clash = web.post(f"/api/videos/{p['id']}/agent/ask", json={"request": "hello", "endpoint_id": self.claude["id"],
                                                                       "binding": {"endpoint_id": self.api["id"]}})
            self.assertEqual(clash.status_code, 422)
            gone = web.post(f"/api/videos/{p['id']}/agent/ask", json={"request": "hello", "binding": {"endpoint_id": "nothere"}})
            self.assertEqual(gone.status_code, 404)
            old = web.post(f"/api/videos/{p['id']}/agent/ask", json={"request": "hello", "endpoint_id": self.api["id"]})
            self.assertEqual(old.status_code, 200, "an endpoint_id-only caller keeps working")
        off = web.post(f"/api/videos/{p['id']}/agent/ask", json={"request": "hello", "binding": {"endpoint_id": self.api["id"]}})
        self.assertEqual(off.status_code, 404, "off: no binding field")

    def test_the_draft_shape_and_mirror(self):
        binding = studio_binding.normalize({"endpoint_id": "e1", "model_id": "m", "effort": "low"})
        self.assertEqual(studio_binding.to_draft(binding), {"endpoint_id": "e1", "model": "m", "effort": "low"})
        self.assertEqual(studio_binding.mirrored({"endpoint_id": "e1", "model": "m"}), {"endpoint_id": "e1", "model": "m", "model_id": "m"})
        self.assertIsNone(studio_binding.to_draft(None))


class Cancel(unittest.TestCase):
    def setUp(self):
        fresh_endpoints(self)
        model_endpoints.create_endpoint("Claude Code", kind="claude_cli")

    def test_cancelling_an_ask_in_flight_stops_it_and_a_late_answer_is_never_applied(self):
        p = make_video()
        gate = {}

        async def go():
            gate["open"] = asyncio.Event()
            started = {"n": 0}

            async def slow(text, endpoint_id=None, **extra):
                started["n"] += 1
                await gate["open"].wait()
                return edit("b1", "Should never apply")

            async def stubborn(text, endpoint_id=None, **extra):      # a model that ignores being stopped and answers anyway
                started["n"] += 1
                try:
                    await gate["open"].wait()
                except asyncio.CancelledError:
                    pass
                return edit("b1", "Late and unwanted")
            outcomes = []
            for rid, model in (("r0000000001", slow), ("r0000000002", stubborn)):
                gate["open"].clear()
                with flags("studio_cancel"):
                    task = asyncio.ensure_future(video_agent.ask(p["id"], "change the title", model=model, run_id=rid))
                    await asyncio.sleep(0.02)
                    self.assertEqual(video_agent.cancel(p["id"], rid)["status"], "cancelled")
                    gate["open"].set()
                    outcomes.append(await task)
            return outcomes, started["n"]
        outcomes, started = asyncio.run(go())
        self.assertEqual(started, 2)
        for run, rid in zip(outcomes, ("r0000000001", "r0000000002")):
            self.assertEqual((run["id"], run["status"], run["operations"]), (rid, "cancelled", 0))
        self.assertEqual(video_store.get(p["id"])["beats"][0]["text"], "Shot 1", "nothing was applied")
        self.assertEqual(video_store.get(p["id"])["version"], p["version"])
        recorded = {r["id"]: r["status"] for r in video_agent.load(p["id"])["runs"]}
        self.assertEqual(recorded, {"r0000000001": "cancelled", "r0000000002": "cancelled"})

    def test_a_pending_run_is_cancelled_like_discard_and_an_applied_one_is_not(self):
        p = make_video(9)
        many = json.dumps({"reply": "Many.", "ops": [{"op": "set", "id": f"b{i}", "field": "text", "value": f"New {i}"} for i in range(1, 8)],
                           "resolved": []})

        async def model(text, endpoint_id=None, **extra):
            return many
        small = lambda t, e=None, **x: asyncio.sleep(0, result=edit("b1", "Applied at once"))
        with flags("studio_cancel"):
            pending = asyncio.run(video_agent.ask(p["id"], "rewrite", model=model))
            self.assertEqual(pending["status"], "pending")
            cancelled = video_agent.cancel(p["id"], pending["id"])
            self.assertEqual((cancelled["status"], cancelled["stopped"]), ("cancelled", "pending"))
            with self.assertRaises(ValueError):
                video_agent.apply(p["id"], pending["id"])
            self.assertEqual(video_agent.cancel(p["id"], pending["id"])["stopped"], "already")
            applied = asyncio.run(video_agent.ask(p["id"], "retitle", model=small))
            self.assertEqual(applied["status"], "applied")
            with self.assertRaises(ValueError):
                video_agent.cancel(p["id"], applied["id"])
            with self.assertRaises(LookupError):
                video_agent.cancel(p["id"], "r9999999999")
        self.assertEqual(video_store.get(p["id"])["beats"][1]["text"], "Shot 2", "the cancelled proposal changed nothing")

    def test_run_ids_are_checked_and_off_there_is_no_run_id_and_no_cancel(self):
        p = make_video()

        async def model(text, endpoint_id=None, **extra):
            return json.dumps({"reply": "ok", "ops": [], "resolved": []})
        with flags("studio_cancel"):
            with self.assertRaises(ValueError):
                asyncio.run(video_agent.ask(p["id"], "x", model=model, run_id="bad id"))
            first = asyncio.run(video_agent.ask(p["id"], "x", model=model, run_id="r1111111111"))
            self.assertEqual(first["id"], "r1111111111")
            with self.assertRaises(ValueError):
                asyncio.run(video_agent.ask(p["id"], "x", model=model, run_id="r1111111111"))
        with self.assertRaises(ValueError):
            asyncio.run(video_agent.ask(p["id"], "x", model=model, run_id="r2222222222"))
        web = client()
        self.assertEqual(web.post(f"/api/videos/{p['id']}/agent/runs/r1111111111/cancel").status_code, 404, "off: no cancel action")
        with flags("studio_cancel"):
            self.assertEqual(web.post(f"/api/videos/{p['id']}/agent/runs/r1111111111/cancel").status_code, 422,
                             "an answered run has nothing left to stop")

    def test_the_cancel_route_for_a_pending_run_and_an_unknown_one(self):
        p = make_video(9)
        many = json.dumps({"reply": "Many.", "ops": [{"op": "set", "id": f"b{i}", "field": "text", "value": f"New {i}"} for i in range(1, 8)],
                           "resolved": []})

        async def model(text, endpoint_id=None, **extra):
            return many
        web = client()
        with flags("studio_cancel"):
            pending = asyncio.run(video_agent.ask(p["id"], "rewrite", model=model))
            got = web.post(f"/api/videos/{p['id']}/agent/runs/{pending['id']}/cancel")
            self.assertEqual((got.status_code, got.json()["status"]), (200, "cancelled"))
            self.assertEqual(web.post(f"/api/videos/{p['id']}/agent/runs/r9999999999/cancel").status_code, 404)

    def test_a_cancelled_job_stays_cancelled_and_its_late_result_is_dropped(self):
        stopped = []
        job = studio_jobs.start("render", "0123456789ab", mode="workprint")
        studio_jobs.register_canceller(job["id"], lambda: stopped.append(job["id"]))
        studio_jobs.move(job["id"], "workprint", holder="worker")
        cancelled = studio_jobs.cancel(job["id"])
        self.assertEqual(cancelled["state"], "cancelled")
        self.assertEqual(cancelled["error"]["class"], "cancelled")
        self.assertEqual(stopped, [job["id"]], "the worker was told to stop")
        self.assertIsNone(studio_jobs.settle(job["id"], "checking"), "a late step is dropped")
        self.assertIsNone(studio_jobs.settle(job["id"], "ready", verified=True), "a late result is never applied")
        self.assertEqual(studio_jobs.get(job["id"])["state"], "cancelled")
        with self.assertRaises(ValueError):
            studio_jobs.cancel(job["id"])
        with self.assertRaises(KeyError):
            studio_jobs.cancel("job_unknown")
        self.assertEqual(studio_jobs.settle(studio_jobs.start("render", "0123456789ab")["id"], "workprint")["state"], "workprint")
        waiting = studio_jobs.start("create", "0123456789ab")
        for state in ("preparing", "planning", "needs_input"):
            studio_jobs.move(waiting["id"], state)
        self.assertEqual(studio_jobs.cancel(waiting["id"])["state"], "cancelled", "a decision the person never made can be cancelled")

    def test_the_job_cancel_route(self):
        p = make_video()
        web = client()
        job = studio_jobs.start("render", p["id"], mode="workprint")
        self.assertEqual(web.post(f"/api/studio/jobs/{job['id']}/cancel").status_code, 404, "off")
        with flags("studio_jobs"):
            self.assertEqual(web.post(f"/api/studio/jobs/{job['id']}/cancel").status_code, 404, "needs studio_cancel too")
        with flags("studio_jobs", "studio_cancel"):
            got = web.post(f"/api/studio/jobs/{job['id']}/cancel")
            self.assertEqual((got.status_code, got.json()["state"]), (200, "cancelled"))
            again = web.post(f"/api/studio/jobs/{job['id']}/cancel")
            self.assertEqual(again.status_code, 422, "a job that ended cannot be cancelled again")
            self.assertEqual(web.post("/api/studio/jobs/job_nope/cancel").status_code, 404)
            other = studio_jobs.start("render", p["id"])
            app = FastAPI()
            app.include_router(video_routes.router)
            app.dependency_overrides[require_user] = lambda: "mallory"
            self.assertEqual(TestClient(app).post(f"/api/studio/jobs/{other['id']}/cancel").status_code, 404, "not this person's video")
            self.assertEqual(studio_jobs.get(other["id"])["state"], "queued")


class Switch(unittest.TestCase):
    def setUp(self):
        fresh_endpoints(self)
        self.codex = model_endpoints.create_endpoint("Codex", kind="codex_cli", model="gpt-a")
        self.claude = model_endpoints.create_endpoint("Claude Code", kind="claude_cli")

    def session(self):
        s = session_manager.create_session("Studio", owner_user="alice")
        sid = s["id"]
        session_manager.set_model_endpoint(sid, self.codex["id"], "gpt-a")
        session_manager.set_codex_thread_id(sid, "thread-from-codex")
        session_manager.set_antigravity_conversation_id(sid, "convo-from-antigravity")
        session_manager.set_claude_session(sid, "claude-session", 3)
        return sid

    def tokens(self, sid):
        s = session_manager.get_session(sid)
        return (s["codex_thread_id"], s["antigravity_conversation_id"], s["claude_session_id"])

    def test_the_preview_says_what_is_sent_and_what_never_is(self):
        p = make_video()
        video_store.link_chat(p["id"], self.session())
        web = client()
        self.assertEqual(web.get(f"/api/videos/{p['id']}/agent/switch").status_code, 404, "off")
        with flags("studio_switch"):
            got = web.get(f"/api/videos/{p['id']}/agent/switch", params={"endpoint_id": self.claude["id"], "model_id": "opus-x"}).json()
            self.assertEqual(set(got), {"sends", "never_sends", "connection", "resume"})
            self.assertTrue(got["sends"] and all(isinstance(x, str) for x in got["sends"]))
            self.assertTrue(any("transcripts" in x for x in got["never_sends"]))
            self.assertTrue(any("resume token" in x for x in got["never_sends"]))
            self.assertEqual(got["connection"], "Claude Code (opus-x)")
            self.assertFalse(got["resume"]["reused"])
            self.assertEqual(sorted(got["resume"]["dropped"]), ["Antigravity conversation", "Claude Code session", "Codex thread"])
            same = web.get(f"/api/videos/{p['id']}/agent/switch", params={"endpoint_id": self.codex["id"], "model_id": "gpt-a"}).json()
            self.assertEqual(same["resume"]["dropped"], [], "the same connection and model keeps its own conversation")
            self.assertEqual(web.get(f"/api/videos/{p['id']}/agent/switch", params={"endpoint_id": "nothere"}).status_code, 404)
            other = TestClient(_other_user_app()).get(f"/api/videos/{p['id']}/agent/switch")
            self.assertEqual(other.status_code, 404)

    def test_a_resume_token_from_another_connection_is_never_reused(self):
        sid = self.session()
        session_manager.set_model_endpoint(sid, self.claude["id"], "")      # another connection: always cleared
        self.assertEqual(self.tokens(sid), (None, None, None))

    def test_a_model_change_on_the_same_connection_drops_the_tokens_only_with_the_feature(self):
        sid = self.session()
        session_manager.set_model_endpoint(sid, self.codex["id"], "gpt-b")
        self.assertEqual(self.tokens(sid), ("thread-from-codex", "convo-from-antigravity", "claude-session"), "off: as before")
        sid = self.session()
        with flags("studio_switch"):
            session_manager.set_model_endpoint(sid, self.codex["id"], "gpt-a", "high")
            self.assertEqual(self.tokens(sid)[0], "thread-from-codex", "an effort change keeps the thread")
            session_manager.set_model_endpoint(sid, self.codex["id"], "gpt-b", "high")
            self.assertEqual(self.tokens(sid), (None, None, None), "another model never resumes the first model's thread")

    def test_foreign_tokens(self):
        sid = self.session()
        s = session_manager.get_session(sid)
        self.assertEqual(studio_switch.foreign_tokens(s, self.codex["id"], "gpt-a"), [])
        self.assertEqual(len(studio_switch.foreign_tokens(s, self.codex["id"], "gpt-b")), 3)
        self.assertEqual(studio_switch.foreign_tokens({}, "x", None), [])
        self.assertEqual(studio_switch.foreign_tokens(None, "x", None), [])


def _other_user_app():
    app = FastAPI()
    app.include_router(video_routes.router)
    app.dependency_overrides[require_user] = lambda: "mallory"
    return app


class Evidence(unittest.TestCase):
    def render(self, p, name="16-9-w1.mp4", data=b"workprint-bytes"):
        folder = video_store._folder(p["id"]) / "renders"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / name).write_bytes(data)
        from core import video_delivery
        return {"file": name, **video_delivery.fingerprint(folder / name, fresh=True)}, folder / name

    def test_a_model_can_never_mark_a_technical_check_passed(self):
        p = make_video()
        render, _ = self.render(p)
        claimed = [{"key": "loudness", "label": "Loudness", "status": "passed", "message": "The model says it is fine."},
                   {"key": "decode", "label": "Decode", "status": "failed"}]
        entry = video_evidence.record(p["id"], "l1", revision=1, aspect="16:9", render=render, checks=claimed, checks_source="model")
        self.assertEqual([(c["key"], c["status"], c["source"]) for c in entry["checks"]],
                         [("loudness", "unverified", "claimed"), ("decode", "failed", "claimed")])
        measured = video_evidence.measured_checks({"checks": [{"key": "decode", "label": "Decode", "ok": True, "message": "Decodes."},
                                                              {"key": "duration", "label": "Length", "ok": False, "message": "Too short."}]})
        entry = video_evidence.record(p["id"], "l2", revision=1, aspect="16:9", render=render, checks=measured)
        self.assertEqual([(c["status"], c["source"]) for c in entry["checks"]], [("passed", "measured"), ("failed", "measured")])
        with self.assertRaises(ValueError):
            video_evidence.record(p["id"], "l3", revision=1, aspect="16:9", render=render, listening="loudly")

    def test_the_record_holds_every_part_of_the_audit_row(self):
        p = make_video()
        render, _ = self.render(p)
        entry = video_evidence.record(p["id"], "l4", revision=7, aspect="9:16", render=render, intervals=[(0, 4.5), (4.5, 9)],
                                      checks=[], findings=[{"beat": "b1", "time": 1.2, "severity": "major", "what": "Title hidden"}],
                                      reviewer={"kind": "claude_cli", "name": "Claude Code", "model": "m"}, listening="unavailable")
        self.assertEqual(set(entry), {"run_id", "project_revision", "aspect", "render", "inspected", "checks", "findings", "reviewer",
                                      "listening", "at"})
        self.assertEqual(set(entry["render"]), {"file", "bytes", "sha256"})
        self.assertEqual(entry["inspected"], [{"from": 0.0, "to": 4.5}, {"from": 4.5, "to": 9.0}])
        self.assertEqual(entry["reviewer"]["name"], "Claude Code")

    def test_old_evidence_stays_readable_and_cannot_certify_a_different_file(self):
        p = make_video()
        render, path = self.render(p)
        video_evidence.record(p["id"], "l5", revision=1, aspect="16:9", render=render, checks=video_evidence.measured_checks(
            {"checks": [{"key": "decode", "label": "Decode", "ok": True, "message": "ok"}]}))
        got = video_evidence.listing(p["id"])["records"][0]
        self.assertTrue(got["current"])
        path.write_bytes(b"a different render")
        got = video_evidence.listing(p["id"])["records"][0]
        self.assertFalse(got["current"], "the file changed")
        self.assertEqual(got["checks"][0]["status"], "passed", "the old record still reads as it was")
        self.assertIn("nothing now", got["certifies"])
        other, other_path = self.render(p, "16-9-w2.mp4", b"a second render")
        self.assertFalse(video_evidence.certifies(got, other_path), "evidence for one render never certifies another")
        path.unlink()
        self.assertFalse(video_evidence.listing(p["id"])["records"][0]["render_on_disk"])
        self.assertFalse(video_evidence.certifies({"render": None}, other_path))

    def test_the_route_lists_one_record_per_run_newest_first_and_is_private(self):
        p = make_video()
        render, _ = self.render(p)
        for run in ("l6", "l7", "l6"):
            video_evidence.record(p["id"], run, revision=1, aspect="16:9", render=render)
        web = client()
        self.assertEqual(web.get(f"/api/videos/{p['id']}/evidence").status_code, 404, "off")
        with flags("studio_evidence"):
            got = web.get(f"/api/videos/{p['id']}/evidence").json()
            self.assertEqual([r["run_id"] for r in got["records"]], ["l6", "l7"], "a run is one record, re-recorded in place")
            self.assertEqual(TestClient(_other_user_app()).get(f"/api/videos/{p['id']}/evidence").status_code, 404)


if __name__ == "__main__":
    unittest.main()
