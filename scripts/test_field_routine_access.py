"""A routine's access check when it is turned on, and a pause with one alert when it loses access later (2.4.0, a
user's field report; host feature routine_access_check, services/routine_access.py).

No model, connector or phone is reached: connector records and the alert are fakes. Run:
python scripts/test_field_routine_access.py
"""
import asyncio
import contextlib
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-access-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import integrations, settings, task_scheduler  # noqa: E402
from services import field_alerts, routine_access  # noqa: E402
from services.task_service import task_service  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()

SERVER = {"id": "srv1", "kind": "mcp_server", "name": "Billing Tool", "enabled": True, "mcp_type": "http",
          "url": "https://billing.example.com/mcp", "status": {"state": "working"}}


class Access(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.task = task_service.create_task("Invoices", "check invoices", "interval", interval_seconds=3600)
        task_service._tasks[self.task["id"]]["allowed_connectors"] = ["Billing Tool"]
        self.server = dict(SERVER, status=dict(SERVER["status"]))
        self.told = []
        self.patches = [
            patch.object(integrations, "_load", lambda: {"srv1": self.server}),
            patch.object(integrations, "reachable", lambda item: True),
            patch.object(field_alerts, "tell_owner_soon", lambda key, text, level="warning": self.told.append((key, text))),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        settings.update_settings(host_features={})
        task_service.delete_task(self.task["id"])

    def on(self):
        settings.update_settings(host_features={"routine_access_check": True})

    def test_off_nothing_is_checked(self):
        self.server["status"]["state"] = "signed_out"
        self.assertIsNone(routine_access.on_enable(self.task["id"]))
        self.assertIsNone(routine_access.before_run(task_service.get_task(self.task["id"])))

    def test_turning_on_says_what_it_cannot_reach(self):
        self.on()
        self.assertEqual(routine_access.on_enable(self.task["id"])["problems"], [])
        self.server["status"]["state"] = "signed_out"
        check = routine_access.on_enable(self.task["id"])
        self.assertFalse(check["ok"])
        self.assertEqual(check["problems"][0]["what"], "Billing Tool")
        self.assertIn("Sign in", check["problems"][0]["fix"])
        self.assertEqual(task_service.get_task(self.task["id"])["access_check"], check)
        self.assertEqual((check["problems"][0]["fix_kind"], check["problems"][0]["target"]), ("sign_in", "srv1"))
        stored = task_service.get_task(self.task["id"])
        self.assertFalse(stored["enabled"], "not switched on with problems: the switch springs back")
        self.assertTrue(stored["access_paused"])
        self.assertEqual(self.told, [], "said on the task, not as an alert")

    def test_check_again_turns_a_fixed_routine_back_on(self):
        self.on()
        self.server["status"]["state"] = "signed_out"
        routine_access.on_enable(self.task["id"])
        again = routine_access.check_again(self.task["id"])
        self.assertFalse(again["turned_on"])
        self.server["status"]["state"] = "working"
        again = routine_access.check_again(self.task["id"])
        self.assertTrue(again["turned_on"])
        self.assertIn("Billing Tool", again["passed"])
        stored = task_service.get_task(self.task["id"])
        self.assertTrue(stored["enabled"])
        self.assertNotIn("access_paused", stored)
        self.assertFalse(routine_access.check_again(self.task["id"])["turned_on"], "already on")

    def test_the_sweep_turns_fixed_routines_back_on_and_says_so(self):
        self.on()
        self.server["status"]["state"] = "signed_out"
        routine_access.on_enable(self.task["id"])
        self.assertEqual(routine_access.sweep_paused(), [])
        self.server["status"]["state"] = "working"
        self.assertEqual(routine_access.sweep_paused(), [self.task["id"]])
        self.assertIn("on again", self.told[-1][1])
        routine_access._last_sweep.clear()
        self.assertTrue(routine_access.sweep_due("a", now=10_000))
        self.assertFalse(routine_access.sweep_due("a", now=10_001))

    def test_the_check_again_route(self):
        from fastapi.testclient import TestClient
        import app as app_module
        task_service._tasks[self.task["id"]]["allowed_connectors"] = ["Billing Tool"]   # the app's import reloads tasks
        self.on()
        self.server["status"]["state"] = "signed_out"
        routine_access.on_enable(self.task["id"])
        self.server["status"]["state"] = "working"
        with patch("core.auth.auth_enabled", return_value=False):
            answer = TestClient(app_module.app).post(f"/api/tasks/{self.task['id']}/access-check")
        self.assertEqual(answer.status_code, 200, answer.text)
        self.assertTrue(answer.json()["turned_on"], answer.json())
        self.assertTrue(answer.json()["task"]["enabled"])

    def test_turned_back_on_by_hand_a_repeating_task_waits_for_its_next_time(self):
        """Paused past its time: Check again and another model bring it back as Turn on does, not with a run at once. A one-time
        task has only that run, so it goes."""
        from datetime import datetime, timedelta, timezone
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from core import model_endpoints
        from routes import task_routes
        self.on()
        served = FastAPI()
        served.include_router(task_routes.router)
        now = datetime.now(timezone.utc)
        past, later = (now - timedelta(hours=5)).isoformat(), (now + timedelta(minutes=20)).isoformat()
        kinds = {"daily": {"run_time": "08:00", "time_zone": "America/New_York"}, "interval": {"interval_seconds": 3600},
                 "once": {"run_at": (now + timedelta(hours=1)).isoformat()}, "routine": {"interval_seconds": 3600}}
        with patch("core.auth.auth_enabled", return_value=False), \
                patch.object(model_endpoints, "get_endpoint", lambda ident: {"id": ident, "kind": "local"}):
            client = TestClient(served)
            for kind, when in kinds.items():
                for way in ("Check again", "another model"):
                    for stamp in (past, later):
                        with self.subTest(kind, way=way, past=stamp == past):
                            task = task_service.create_task("Send the notes", "do it", "interval" if kind == "routine" else kind, **when)
                            self.addCleanup(task_service.delete_task, task["id"])
                            stored = task_service._tasks[task["id"]]
                            stored.update(allowed_connectors=["Billing Tool"], enabled=False, access_paused=True, next_run_at=stamp)
                            if kind == "routine":
                                stored["routine"] = {"schedule": {"kind": "interval", "every_minutes": 60, "anchor_at": past}, "revision": 1}
                            self.server["status"]["state"] = "working"
                            if way == "Check again":
                                saved = client.post(f"/api/tasks/{task['id']}/access-check").json()["task"]
                            else:
                                saved = client.patch(f"/api/tasks/{task['id']}", json={"endpoint_id": "new"}).json()
                            self.assertTrue(saved["enabled"])
                            if stamp == later:
                                self.assertEqual(saved["next_run_at"], later, "its time is still to come: it keeps it")
                                continue
                            self.assertEqual(task_service.is_due(task["id"]), kind == "once")
                            if kind != "once":
                                self.assertGreater(datetime.fromisoformat(saved["next_run_at"]), now)
                                self.assertLessEqual(datetime.fromisoformat(saved["next_run_at"]), now + timedelta(days=1, hours=1))

    def test_another_model_is_checked_at_once(self):
        """Its connection was removed: picking another one is the fix, so the task is on again without waiting for the sweep."""
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from core import model_endpoints
        from routes import task_routes
        self.on()
        task_id, there = self.task["id"], {"new", "other"}
        served = FastAPI()
        served.include_router(task_routes.router)

        def change(**fields):
            answer = client.patch(f"/api/tasks/{task_id}", json=fields)
            self.assertEqual(answer.status_code, 200, answer.text)
            return answer.json()
        with patch("core.auth.auth_enabled", return_value=False), \
                patch.object(model_endpoints, "get_endpoint", lambda ident: {"id": ident, "kind": "local"} if ident in there else None):
            client = TestClient(served)
            task_service._tasks[task_id]["endpoint_id"] = "gone"
            saved = change(enabled=True)
            self.assertEqual((saved["enabled"], saved["access_paused"]), (False, True))
            saved = change(name="Invoices, weekly")
            self.assertTrue(saved["access_paused"], "another edit is no fix")
            saved = change(endpoint_id="new")
            self.assertEqual((saved["enabled"], saved["access_check"]["ok"]), (True, True))
            self.assertNotIn("access_paused", saved)
            # Something else is still missing: it stays paused and says what is left.
            self.server["status"]["state"] = "signed_out"
            change(enabled=True)
            saved = change(endpoint_id="other")
            self.assertEqual((saved["enabled"], saved["access_paused"]), (False, True))
            self.assertEqual([p["what"] for p in saved["access_check"]["problems"]], ["Billing Tool"])
            # Turned off by the person: a new model does not turn it on.
            change(enabled=False)
            self.server["status"]["state"] = "working"
            self.assertFalse(change(endpoint_id="new")["enabled"])
            self.server["status"]["state"] = "signed_out"
            change(enabled=True)
            self.server["status"]["state"] = "working"
            self.assertFalse(change(endpoint_id="other", enabled=False)["enabled"], "off in the same change is off")

    def test_each_kind_of_problem(self):
        self.on()
        task = task_service.get_task(self.task["id"])
        for change, words in ((dict(enabled=False), "turned off"), (dict(status={"state": "down"}), "did not answer"),
                              (dict(auth="oauth", oauth={}), "not signed in")):
            self.server = {**SERVER, "status": {"state": "working"}, **change}
            self.assertIn(words, routine_access.problems(task)[0]["why"])
        with patch.object(integrations, "reachable", lambda item: False):
            self.server = dict(SERVER)
            self.assertIn("may not reach", routine_access.problems(task)[0]["why"])
        task_service._tasks[self.task["id"]]["endpoint_id"] = "gone"
        self.assertTrue(any(p["what"] == "its model" for p in routine_access.problems(task)))

    async def test_a_run_that_lost_access_pauses_and_tells_the_owner_once(self):
        self.on()
        routine_access.on_enable(self.task["id"])
        self.server["status"]["state"] = "signed_out"
        ran = []

        async def fake_complete(*a, **k):
            ran.append(1)
            return "x"
        with patch.object(task_scheduler, "complete", fake_complete):
            await task_scheduler._run_task_tagged(task_service.get_task(self.task["id"]), "manual")
        self.assertEqual(ran, [], "the blocked run did not start")
        stored = task_service.get_task(self.task["id"])
        self.assertFalse(stored["enabled"], "paused, so the blocked run is not repeated")
        self.assertTrue(stored["access_paused"])
        run = task_service.list_runs(self.task["id"])[0]
        self.assertIn("cannot reach Billing Tool", run["error"])
        self.assertEqual(len(self.told), 1)
        self.assertIn("paused", self.told[0][1])
        routine_access.before_run(stored)
        self.assertEqual(len({k for k, _ in self.told}), 1, "the same problem is told once")
        self.server["status"]["state"] = "working"
        stored["enabled"] = True
        task_service._tasks[self.task["id"]]["enabled"] = True
        self.assertTrue(routine_access.on_enable(self.task["id"])["ok"])
        self.assertNotIn("access_paused", task_service.get_task(self.task["id"]))

    async def test_a_routine_that_events_start_says_that_they_wait(self):
        """It has no switch to turn on again: the events wait and are handled once the connector is back."""
        self.on()
        self.server["status"]["state"] = "signed_out"
        for kind, words, not_words in (("event", "The events that wait are handled once it is back.", "turn it on again"),
                                       ("routine", "It turns itself back on once that is fixed. Check again in Automations does it at once.", "events")):
            with self.subTest(kind):
                self.told.clear()
                stored = task_service._tasks[self.task["id"]]
                stored.update(enabled=True, routine={"kind": kind})
                stored.pop("access_paused", None)
                with patch.object(routine_access, "waits_as_retry", lambda *a: False):
                    self.assertTrue(routine_access.before_run(task_service.get_task(self.task["id"])))
                self.assertIn(words, self.told[-1][1])
                self.assertNotIn(not_words, self.told[-1][1])
                self.assertNotIn("turn it on again", self.told[-1][1], "a paused one has Check again and Turn off, no Turn on")
        stored.pop("routine")

    async def test_nobody_is_told_that_a_routine_is_on_again_while_its_trigger_is_off(self):
        from core import bot_app_events
        for state, told in (("off", 0), ("gone", 0), ("on", 1)):
            with self.subTest(state):
                self.on()
                stored = task_service._tasks[self.task["id"]]
                stored.update(enabled=False, access_paused={"at": 1, "problems": []}, routine={"kind": "event", "source": "webhook:x"})
                self.told.clear()
                with patch.object(bot_app_events, "source_state", lambda source, owner: state):
                    self.assertEqual(routine_access.sweep_paused(), [self.task["id"]], "it is back either way")
                self.assertTrue(stored["enabled"])
                self.assertEqual(len([t for t in self.told if "is on again" in t[1]]), told)
                stored.update(enabled=False, access_paused={"at": 1, "problems": []})
                with patch.object(bot_app_events, "source_state", lambda source, owner: state):
                    again = routine_access.check_again(self.task["id"])
                self.assertEqual((again["turned_on"], again["events_off"]), (True, not told), "the person's Check again")
        stored.pop("routine")
        self.assertFalse(routine_access.check_again(self.task["id"])["events_off"])

    async def test_run_now_never_turns_on_what_the_person_turned_off(self):
        self.on()
        task_service.update_task(self.task["id"], enabled=False)
        self.server["status"]["state"] = "signed_out"
        await task_scheduler._run_task_tagged(task_service.get_task(self.task["id"]), "manual")
        self.assertIn("cannot reach Billing Tool", task_service.list_runs(self.task["id"])[0]["error"])
        self.assertNotIn("paused", self.told[0][1], "it was off already")
        self.server["status"]["state"] = "working"
        self.assertEqual(routine_access.sweep_paused(), [])
        self.assertFalse(task_service.get_task(self.task["id"])["enabled"])

    def test_turning_a_paused_routine_off_keeps_it_off(self):
        self.on()
        self.server["status"]["state"] = "signed_out"
        routine_access.on_enable(self.task["id"])
        self.assertTrue(task_service.get_task(self.task["id"])["access_paused"])
        task_service.update_task(self.task["id"], enabled=False)
        self.server["status"]["state"] = "working"
        self.assertEqual(routine_access.sweep_paused(), [])
        self.assertFalse(task_service.get_task(self.task["id"])["enabled"])

    def test_what_was_gone_or_off_before_the_update_pauses_nothing(self):
        """2.3.5 ran a routine without a connector its owner had removed or turned off; only a loss from now on pauses."""
        self.on()
        self.addCleanup(lambda: os.path.exists(routine_access._before_file()) and os.remove(routine_access._before_file()))
        from services.agent_service import agent_service
        bot = {"id": "b1", "name": "Ada", "integration_ids": ["removed1", "srv1"]}
        task = {**task_service.get_task(self.task["id"]), "agent_id": "b1"}
        self.server["enabled"] = False
        with patch.object(agent_service, "get", lambda ident: bot), patch.object(agent_service, "list_agents", lambda: [bot]), \
                patch.object(agent_service, "_can_run", lambda *a, **k: (True, None)):
            self.assertEqual(len(routine_access.problems(task)), 2, "without a first start they are problems")
            routine_access.first_start()
            self.assertEqual(routine_access.problems(task), [])
            bot["integration_ids"].append("removed2")
            routine_access.first_start()
            self.assertEqual([p["what"] for p in routine_access.problems(task)], ["a connector"], "looked at once; a later loss counts")
            bot["integration_ids"].remove("removed2")
            self.server["enabled"] = True
            self.assertEqual(routine_access.problems(task), [])
            self.server["enabled"] = False
            self.assertIn("turned off", routine_access.problems(task)[0]["why"], "used since, then lost")

    def paused_then_started_again(self):
        """A routine is paused for its connector; Kairos starts again and looks twice, the connector as it is."""
        self.addCleanup(lambda: os.path.exists(routine_access._before_file()) and os.remove(routine_access._before_file()))
        self.assertFalse(os.path.exists(routine_access._before_file()))
        self.server["enabled"] = False
        self.assertIn("cannot reach Billing Tool", routine_access.before_run(task_service.get_task(self.task["id"])))
        self.assertTrue(task_service.get_task(self.task["id"])["access_paused"])

    def still_paused(self):
        self.told.clear()
        self.assertEqual(routine_access.sweep_paused(), [])
        stored = task_service.get_task(self.task["id"])
        self.assertEqual((stored["enabled"], stored["access_paused"], self.told), (False, True, []))
        self.server["enabled"] = True
        self.assertEqual(routine_access.sweep_paused(), [self.task["id"]], "on again once the connector is")

    def test_a_pause_in_an_account_made_since_the_start_outlives_the_next_start(self):
        self.on()
        self.paused_then_started_again()
        self.assertTrue(os.path.exists(routine_access._before_file()), "the check has run here: nothing is from before it")
        routine_access.first_start()
        self.still_paused()

    def test_a_pause_from_an_earlier_beta_outlives_the_first_start(self):
        self.on()
        self.paused_then_started_again()
        os.path.exists(routine_access._before_file()) and os.remove(routine_access._before_file())   # that beta wrote none
        routine_access.first_start()
        self.still_paused()

    def test_what_a_paused_routines_bot_is_missing_is_no_loss_from_before(self):
        self.on()
        self.addCleanup(lambda: os.path.exists(routine_access._before_file()) and os.remove(routine_access._before_file()))
        from services.agent_service import agent_service
        ada, bob = ({"id": "b1", "name": "Ada", "integration_ids": ["removed1"]}, {"id": "b2", "name": "Bob", "integration_ids": ["removed2"]})
        task_service._tasks[self.task["id"]].update(agent_id="b1", access_paused=True, enabled=False)
        with patch.object(agent_service, "get", lambda ident: ada), patch.object(agent_service, "list_agents", lambda: [ada, bob]):
            routine_access.first_start()
        self.assertEqual(routine_access._before(), {"removed2"}, "the other bot's older loss is kept")

    def test_turning_on_with_problems_counts_as_the_check_having_run(self):
        self.on()
        self.addCleanup(lambda: os.path.exists(routine_access._before_file()) and os.remove(routine_access._before_file()))
        self.server["enabled"] = False
        self.assertFalse(routine_access.on_enable(self.task["id"])["ok"])
        routine_access.first_start()
        self.still_paused()

    def test_a_restored_task_that_was_paused_for_its_connector_stays_off(self):
        import json
        from core import backup
        self.on()
        self.server["status"]["state"] = "signed_out"
        routine_access.on_enable(self.task["id"])
        stored = task_service._tasks[self.task["id"]]
        with tempfile.TemporaryDirectory(prefix="kairos-restored-") as folder:
            path = Path(folder) / "tasks.json"
            path.write_text(json.dumps({self.task["id"]: stored}), encoding="utf-8")
            backup.disable_restored_automations(folder)
            back = json.loads(path.read_text(encoding="utf-8"))[self.task["id"]]
        stored.clear()
        stored.update(back)
        self.server["status"]["state"] = "working"
        self.assertEqual(routine_access.sweep_paused(), [])
        self.assertFalse(stored["enabled"])

    def test_a_routine_view_carries_the_check(self):
        from services import bot_routines
        import inspect
        self.assertIn('"access_check"', inspect.getsource(bot_routines.view))


class Waiting(unittest.IsolatedAsyncioTestCase):
    """A run no later run makes up for (a one-time task's, an event's, one going on after a yes) waits for the connector."""

    def setUp(self):
        settings.update_settings(host_features={"routine_access_check": True, "task_run_recovery": True, "limit_watch": True,
                                                "task_declared_tools": True})
        self.server = dict(SERVER, status={"state": "signed_out"})
        self.told, self.ran = [], []

        async def complete(brain, prompt, task, surface, used=None):
            self.ran.append((prompt, task.get("taint")))
            return "Done."

        class Brain:
            session_id = model = None

            async def connect(self): pass
            async def disconnect(self): pass
        for p in (patch.object(integrations, "_load", lambda: {"srv1": self.server}), patch.object(integrations, "reachable", lambda item: True),
                  patch.object(field_alerts, "tell_owner_soon", lambda key, text, level="warning": self.told.append(text)),
                  patch.object(task_scheduler, "complete", complete), patch.object(task_scheduler, "_task_brain", lambda task, session_id=None: Brain()),
                  patch.object(task_scheduler.file_checkpoints, "around_turn", lambda label: contextlib.nullcontext())):
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(lambda: settings.update_settings(host_features={}))

    def make(self, kind="once", how="access"):
        from datetime import datetime, timedelta
        when = {"run_at": (datetime.now().astimezone() + timedelta(hours=1)).isoformat()} if kind == "once" else {"interval_seconds": 3600}
        task = task_service.create_task("Send the notes", "do it", kind, **when)
        self.addCleanup(task_service.delete_task, task["id"])
        stored = task_service._tasks[task["id"]]
        stored["allowed_connectors" if how == "access" else "needs"] = ["Billing Tool"]
        if kind == "once":
            stored["next_run_at"] = (datetime.now().astimezone() - timedelta(seconds=5)).isoformat()
        return stored

    def back(self):
        self.server["status"]["state"] = "working"
        routine_access.sweep_paused()

    async def test_a_one_time_task_runs_once_when_its_connector_is_back(self):
        for how in ("access", "needs"):
            with self.subTest(how=how):
                self.server["status"]["state"] = "signed_out"
                self.ran.clear(), self.told.clear()
                task = self.make(how=how)
                await task_scheduler._run_due()
                await task_scheduler._run_due()
                self.assertEqual((self.ran, len(task_service.list_runs(task["id"]))), ([], 1), "said once, not on every pass")
                self.assertIn("runs by itself", self.told[0])
                self.assertNotIn("turn it on again", self.told[0])
                routine_access.sweep_paused()
                await task_scheduler._run_due()
                self.assertEqual(self.ran, [], "still gone")
                self.back()
                self.assertFalse(task["enabled"], "its time is used: it does not read as on")
                await task_scheduler._run_due()
                routine_access.sweep_paused()
                await task_scheduler._run_due()
                self.assertEqual(len(self.ran), 1, "once")
                self.assertIn("ran late", self.ran[0][0])

    async def test_its_retry_and_its_run_after_the_reset_wait_too(self):
        for key in ("retry_at", "after_reset_at"):
            with self.subTest(key=key):
                self.server["status"]["state"] = "signed_out"
                self.ran.clear()
                task = self.make()
                task_service.claim_occurrence(task["id"])
                task.update({key: 1}, retry_count=1, retry_note="\nEarlier steps.")
                await task_scheduler._run_due()
                self.assertEqual(self.ran, [])
                self.back()
                await task_scheduler._run_due()
                self.assertEqual(len(self.ran), 1)
                self.assertEqual("Earlier steps." in self.ran[0][0], key == "retry_at")

    async def test_turn_off_calls_it_off_and_run_now_takes_it_along(self):
        task = self.make()
        await task_scheduler._run_due()
        task_service.update_task(task["id"], enabled=False)
        self.back()
        await task_scheduler._run_due()
        self.assertEqual(self.ran, [])
        self.server["status"]["state"] = "signed_out"
        task = self.make()
        await task_scheduler._run_due()
        self.server["status"]["state"] = "working"
        await task_scheduler.start_run(task_service.get_task(task["id"]), "manual")
        self.back()
        await task_scheduler._run_due()
        self.assertEqual(len(self.ran), 1, "done by hand meanwhile: not a second time")

    async def test_each_event_waits_with_its_own_text_and_mark(self):
        task = self.make("interval")
        task_service.update_task(task["id"], enabled=False)
        for n in (1, 2):
            await task_scheduler.start_run({**task_service.get_task(task["id"]), "prompt": f"event {n}", "taint": "a webhook"}, "trigger", wait=True)
        self.assertTrue(task["begun_off"], "so its row says that a run is still to come")
        self.back()
        for _ in range(4):
            await task_scheduler._run_due()
        self.assertEqual([(("event 1" in p) - ("event 2" in p), t) for p, t in self.ran], [(1, "a webhook"), (-1, "a webhook")])
        self.assertFalse(task["enabled"], "kept off by the person")

    async def test_a_flood_of_events_is_bounded_and_says_which_did_not_wait(self):
        task = self.make("interval")
        for n in range(routine_access.MAX_WAITING + 1):
            await task_scheduler.start_run({**task_service.get_task(task["id"]), "prompt": f"event {n}"}, "trigger", wait=True)
        self.assertEqual(len(task["access_runs"]), routine_access.MAX_WAITING)
        runs = task_service.list_runs(task["id"])
        self.assertNotIn("runs once", runs[0]["error"])
        self.assertIn("runs once", runs[1]["error"])

    async def test_a_run_now_that_could_not_start_is_not_run_later(self):
        task = self.make("interval")
        task_service.update_task(task["id"], enabled=False)
        await task_scheduler.start_run(task_service.get_task(task["id"]), "manual")
        self.assertIn("use Run now", self.told[0])
        self.back()
        await task_scheduler._run_due()
        self.assertEqual(self.ran, [])


if __name__ == "__main__":
    unittest.main()
