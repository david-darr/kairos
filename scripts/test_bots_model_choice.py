"""A bot picks its model for each job (2.4.0): picking, limits, backups inside the list, waiting jobs, and never a model
off the list. Fake providers only; throwaway data folder.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bots_model_choice.py
"""
import asyncio
import json
import os
import sys
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-bots-models-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ.pop("NO_COLOR", None)
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import httpx  # noqa: E402
from fastapi import FastAPI, HTTPException  # noqa: E402

import bots_chat_harness as harness  # noqa: E402
from core import attachments, bot_routine_checks, bot_routine_runner as runner, runs, settings, task_scheduler  # noqa: E402
from core.middleware import require_admin, require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import bot_model_routes, bot_routine_routes  # noqa: E402
from services import (bot_chat_service, bot_limit_resets, bot_model_choice as choice, bot_model_holds as holds,  # noqa: E402
                      bot_model_turn, bot_routines, bot_side_jobs, chat_controls, chat_live, chat_service, limit_watch)
from services.agent_service import agent_service  # noqa: E402
from services.task_service import task_service  # noqa: E402

OWNER = harness.OWNER
SONNET, OPUS, HAIKU = "claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"
EPS = {
    "claude": {"id": "claude", "name": "Claude", "kind": "claude_cli", "model": SONNET},
    "work": {"id": "work", "name": "Work key", "kind": "api", "model": "gpt-mini", "base_url": "http://x.test/v1"},
    "home": {"id": "home", "name": "Qwen 3", "kind": "local", "model": "qwen3", "base_url": "http://y.test/v1"},
    "other": {"id": "other", "name": "Off the list", "kind": "api", "model": "never", "base_url": "http://z.test/v1"},
}


# Off in a new install until it is switched on for beta 3; these tests are about the feature itself.
from core import host_features  # noqa: E402
host_features.FEATURES["bot_model_choice"] = True


class Refused(Exception):
    def __init__(self, status, headers=None):
        super().__init__(f"HTTP {status}")
        self.response = SimpleNamespace(status_code=status, headers=headers or {})


class Brain:
    last_usage = None

    def __init__(self, world, endpoint, selection):
        self.world, self.endpoint = world, endpoint
        self.model = (selection or {}).get("model_override") or endpoint.get("model")

    async def connect(self):
        self.world.connected.append(self.endpoint["id"])

    async def disconnect(self):
        pass

    async def cancel(self):
        return SimpleNamespace(confirmed=True, how="fake")

    async def events(self, prompt, stream=True):
        self.world.ran.append((self.endpoint["id"], self.model))
        self.world.prompts.append(prompt)
        step = self.world.script.get(self.endpoint["id"])
        if isinstance(step, tuple):   # some text first, then the failure
            yield runs.text(step[0])
            raise step[1]
        if isinstance(step, BaseException):
            raise step
        yield runs.text(step or "done")
        yield runs.result(True)


class World(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.eps = {k: dict(v) for k, v in EPS.items()}
        self.lost, self.limits, self.answering = set(), {}, {"work", "home", "other"}
        self.connected, self.ran, self.prompts, self.script, self.asked = [], [], [], {}, []
        self.answer = None   # what the choosing call says; None: it must not be made
        self.h = harness.Harness(self)
        settings.update_settings(host_features={"bot_model_choice": True})
        self.addCleanup(settings.update_settings, host_features={})

        async def get_brain(sid, endpoint, is_admin=False, **_):
            session = session_manager.get_session(sid)
            brain = Brain(self, endpoint, {"model_override": session.get("model_override")})
            await brain.connect()
            return brain, True

        def build(endpoint, session_id=None, *a, recovery_selection=None, **k):
            return Brain(self, endpoint, recovery_selection)

        async def ask(candidate, prompt, system, limit):
            self.asked.append((candidate["endpoint"]["id"], candidate["model"], prompt))
            if self.answer is None:
                raise RuntimeError("no answer")
            if callable(self.answer):
                return await self.answer(), None
            return self.answer, None

        self.put(patch("core.model_endpoints.list_endpoints", side_effect=lambda *a, **k: list(self.eps.values())))
        self.put(patch("core.model_endpoints.get_endpoint", side_effect=lambda i, *a, **k: self.eps.get(i)))
        self.put(patch.object(chat_service, "_get_brain", side_effect=get_brain))
        self.put(patch.object(chat_service, "_build_brain", side_effect=build))
        self.put(patch.object(chat_service, "_resolve_endpoint",
                              side_effect=lambda sid: self.eps.get(session_manager.get_session(sid)["model_endpoint_id"])))
        self.put(patch.object(limit_watch, "sign_in_problem", side_effect=lambda i: "Signed out" if i in self.lost else None))
        self.put(patch.object(bot_limit_resets, "windows", side_effect=lambda **k: [
            {"endpoint_id": i, "blocked": True, "resets_at": at} for i, at in self.limits.items()]))
        self.put(patch.object(choice, "_reachable", side_effect=lambda e: e["id"] in self.answering))
        self.put(patch.object(bot_side_jobs, "_call", side_effect=ask))
        self.put(patch("core.token_usage.record_usage"))
        choice._probes.clear()
        holds._checked.clear()
        for row in holds.every():
            holds.drop(row["id"])
        holds.clear_down(*EPS)
        self.bot = self.h.bot("Pia", thread_limit=3)
        agent_service.update(self.bot["id"], endpoint_id="claude")
        self.bot = agent_service.get(self.bot["id"])

    def learning(self):
        """Shared know-how looks at every finished run: whether each counts as work done on this computer."""
        from services import know_how_learner
        settings.update_settings(host_features={"bot_model_choice": True, "know_how": True, "know_how_learner": True})
        seen = []
        self.put(patch.object(know_how_learner, "observe", side_effect=lambda *a, **k: seen.append(k["local"]) or "queued"))
        return seen

    def put(self, patcher):
        patcher.start()
        self.addCleanup(patcher.stop)

    def turn_on(self, *models):
        bot = choice.change(self.bot["id"], "on")
        for endpoint_id, model, good in models:
            bot = choice.change(self.bot["id"], "add", {"endpoint_id": endpoint_id, "model": model, "good_for": good})
        self.bot = agent_service.get(bot["id"])
        return self.bot

    def full(self):
        return self.turn_on(("claude", OPUS, "hard"), ("work", "gpt-mini", "quick"), ("home", "qwen3", "everyday"))

    def lose_all(self):
        self.lost.add("claude")
        holds.mark_down("work", "signed_out")
        self.answering -= {"work", "home"}
        choice._probes.clear()

    def key(self, endpoint_id, model):
        return choice.key({"endpoint_id": endpoint_id, "model": model})

    def last(self, sid):
        return self.h.path(sid)[-1]


class ListTests(World):
    async def test_off_by_default_and_unknown_to_the_bot(self):
        self.assertFalse(choice.on(self.bot))
        self.assertNotIn("model_pick", json.dumps(self.h.session(self.h.thread(self.bot))["thread"]))
        for op in ({"model_choice": "on"}, {"allowed_models": []}):
            with self.assertRaises(Exception):
                agent_service.update(self.bot["id"], **op)
            self.assertFalse(choice.on(agent_service.get(self.bot["id"])))

    async def test_the_default_starts_on_the_list_and_cannot_be_removed(self):
        self.turn_on()
        view = choice.view(self.bot)
        self.assertEqual([(m["model"], m["default"]) for m in view["models"]], [(SONNET, True)])
        with self.assertRaises(choice.ChoiceError):
            choice.change(self.bot["id"], "remove", {"key": view["models"][0]["key"]})
        self.turn_on(("work", "gpt-mini", "quick"))
        choice.change(self.bot["id"], "default", {"key": self.key("work", "gpt-mini")})
        bot = agent_service.get(self.bot["id"])
        self.assertEqual(bot["endpoint_id"], "work")
        self.assertEqual([choice.key(e) for e in choice.allowed(bot)][0], self.key("work", "gpt-mini"))
        choice.change(self.bot["id"], "remove", {"key": self.key("claude", SONNET)})
        self.assertEqual(len(choice.allowed(agent_service.get(bot["id"]))), 1)

    async def test_good_for_starts_from_what_kairos_knows(self):
        self.assertEqual([choice.good_for(self.eps["claude"], m) for m in (HAIKU, SONNET, OPUS)], ["quick", "everyday", "hard"])
        self.assertEqual([choice.good_for(self.eps[i], None) for i in ("work", "home")], ["everyday", "everyday"])

    async def test_an_ordinary_edit_cannot_move_the_default_off_the_list(self):
        self.full()
        with self.assertRaises(choice.OffList):
            agent_service.update(self.bot["id"], endpoint_id="other")
        self.assertEqual(agent_service.get(self.bot["id"])["endpoint_id"], "claude")
        agent_service.update(self.bot["id"], endpoint_id="work", model_override=None)
        self.assertEqual(len(choice.allowed(agent_service.get(self.bot["id"]))), 4)

    async def test_routes(self):
        app = FastAPI()
        app.include_router(bot_model_routes.router)
        app.dependency_overrides[require_user] = app.dependency_overrides[require_admin] = lambda: OWNER
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t",
                                     headers={"Content-Type": "application/json"}) as http:
            base = f"/api/bots/{self.bot['id']}/models"
            self.assertFalse((await http.get(base)).json()["on"])
            self.assertTrue((await http.post(base, json={"op": "on"})).json()["on"])
            made = await http.post(base, json={"op": "add", "endpoint_id": "work", "model": "gpt-mini"})
            self.assertEqual(made.json()["models"][1]["good_for"], "everyday")
            self.assertEqual((await http.post(base, json={"op": "add", "endpoint_id": "nope"})).status_code // 100, 4)
            self.assertEqual((await http.post(base, json={"op": "add", "endpoint_id": "work", "sneaky": 1})).status_code, 422)
            groups = (await http.get(base + "/addable")).json()["accounts"]
            listed = [m["key"] for g in groups for m in g["models"] if m["listed"]]
            self.assertCountEqual(listed, [self.key("claude", SONNET), self.key("work", "gpt-mini")])
            self.assertEqual((await http.get("/api/bot-model-holds")).json(), {"holds": []})
            self.assertEqual((await http.post("/api/bot-model-holds/zzz/retry")).status_code, 404)
            # A model's tool token, and another site, are refused everywhere here.
            for bad in ({"X-JARVIS-Tool-Token": "x"}, {"Origin": "http://elsewhere"}):
                for method, path, body in (("GET", base, None), ("GET", base + "/addable", None), ("POST", base, {"op": "off"}),
                                           ("PUT", base, {"on": False}), ("GET", "/api/bot-model-holds", None),
                                           ("POST", "/api/bot-model-holds/zzz/cancel", {})):
                    self.assertEqual((await http.request(method, path, json=body, headers=bad)).status_code, 403, (method, path))
            self.assertTrue((await http.get(base)).json()["on"])
            # Someone else's bot and its waiting job are not there.
            row = holds.hold(agent_service.get(self.bot["id"]), "chat", {}, session_id="s1", title="Look")
            self.assertEqual(len((await http.get("/api/bot-model-holds")).json()["holds"]), 1)
            agent_service._agents[self.bot["id"]]["owner_user"] = "someone-else"
            self.addCleanup(agent_service._agents[self.bot["id"]].pop, "owner_user", None)
            for method, path, body in (("GET", base, None), ("GET", base + "/addable", None), ("POST", base, {"op": "off"}),
                                       ("PUT", base, {"on": False}), ("POST", f"/api/bot-model-holds/{row['id']}/cancel", {})):
                self.assertEqual((await http.request(method, path, json=body)).status_code, 404, (method, path))
            self.assertEqual((await http.get("/api/bot-model-holds")).json(), {"holds": []})

    async def test_the_list_as_whole_values(self):
        self.full()
        bot = lambda: agent_service.get(self.bot["id"])  # noqa: E731
        first = choice.names(bot())
        self.assertEqual((first["on"], len(first["models"])), (True, 4))
        self.assertTrue(first["models"][0].startswith(choice.describe(choice.allowed(bot())[0])["name"]))
        good = {choice.key(e): e["good_for"] for e in choice.allowed(bot())}
        # Another default, one out: the rest keep what they are for.
        order = [first["models"][2], first["models"][0], first["models"][1]]
        choice.set_whole(self.bot["id"], models=order)
        self.assertEqual(choice.names(bot())["models"], order)
        self.assertEqual(bot()["endpoint_id"], choice.allowed(bot())[0]["endpoint_id"])
        self.assertTrue(all(good[choice.key(e)] == e["good_for"] for e in choice.allowed(bot())))
        choice.set_whole(self.bot["id"], good_for=[f"{order[1]}: hard"])
        self.assertEqual(choice.allowed(bot())[1]["good_for"], "hard")
        held = choice.names(bot())
        for bad in ([], ["no such model"], [order[0], order[0]]):
            with self.assertRaises(choice.ChoiceError):
                choice.set_whole(self.bot["id"], models=bad)
        with self.assertRaises(choice.ChoiceError):
            choice.set_whole(self.bot["id"], good_for=[f"{order[0]}: anything"])
        self.assertEqual(choice.names(bot()), held, "a refused change saves nothing")
        choice.set_whole(self.bot["id"], models=first["models"])
        self.assertEqual(choice.names(bot())["models"], first["models"], "Undo's way back")
        self.assertFalse(choice.on(choice.set_whole(self.bot["id"], on=False)))


class PickTests(World):
    async def pick(self, text="Look at this", **kw):
        return (await choice.pick(self.bot, text, **kw))[0]

    async def test_rules_make_no_call(self):
        self.turn_on()
        self.assertEqual((await self.pick())["reason"], "default")
        self.full()
        self.assertEqual([(p["key"], p["by"], p["reason"]) for p in [await self.pick(wanted=self.key("home", "qwen3"))]],
                         [(self.key("home", "qwen3"), "you", "you picked it")])
        self.assertEqual((await self.pick(routine=self.key("work", "gpt-mini")))["by"], "rule")
        self.lost.add("claude")
        self.answering.discard("home")
        choice._probes.clear()
        only = await self.pick()
        self.assertEqual((only["endpoint_id"], only["by"]), ("work", "fallback"))
        self.assertEqual(self.asked, [])

    async def test_the_call_goes_to_the_lightest_and_its_answer_is_used(self):
        self.full()
        self.answer = '{"model":"m2","reason":"long write-up","detail":"A long write-up from nine pages.","work":"hard"}'
        made = await self.pick("Write the whole report")
        self.assertEqual((made["model"], made["by"], made["reason"]), (OPUS, "bot", "long write-up"))
        self.assertEqual([a[0] for a in self.asked], ["work"])
        self.assertEqual(len(made["not_used"]), 3)

    async def test_an_answer_off_the_list_or_late_means_the_default(self):
        self.full()
        for answer in ('{"model":"never"}', '{"model":"m9"}', "I would use Opus", '{"model":["m1"]}'):
            self.answer = answer
            made = await self.pick()
            self.assertEqual((made["model"], made["reason"], made["by"]), (SONNET, "default", "rule"), answer)

        async def slow():
            await asyncio.sleep(5)
        self.answer = slow
        with patch.object(choice, "PICK_SECONDS", 0.05):
            began = time.monotonic()
            self.assertEqual((await self.pick())["model"], SONNET)
            self.assertLess(time.monotonic() - began, 1)

    async def test_the_reason_is_plain_and_short(self):
        self.full()
        self.answer = json.dumps({"model": "m1", "reason": "<img src=x onerror=alert(1)> **one** two three four five six seven"})
        reason = (await self.pick())["reason"]
        self.assertLessEqual(len(reason.split()), 6)
        for mark in "<>*`[":
            self.assertNotIn(mark, reason)

    async def test_the_same_chat_stays_until_the_work_changes(self):
        self.full()
        self.answer = '{"model":"m3","reason":"quick check","work":"quick"}'
        first = await self.pick("What time is it in Lisbon?")
        again = await self.pick("And in Porto", before=first)
        self.assertEqual((again["key"], len(self.asked)), (first["key"], 1))
        self.answer = '{"model":"m2","reason":"long write-up","work":"hard"}'
        self.assertEqual(choice.kind_of_work("Write a detailed report comparing all of these in depth"), "hard")
        third = await self.pick("Write a detailed report comparing all of these in depth", before=first)
        self.assertEqual((third["model"], len(self.asked)), (OPUS, 2))

    async def test_limits_and_the_words(self):
        self.full()
        self.limits["claude"] = time.time() + 900
        self.answering.discard("work")
        holds.mark_down("work", "signed_out")
        choice._probes.clear()
        made = await self.pick()
        self.assertEqual((made["endpoint_id"], made["by"]), ("home", "fallback"))
        self.assertLessEqual(len(made["reason"].split()), 6)


class ChatTests(World):
    async def test_off_shows_nothing(self):
        sid = self.h.thread(self.bot)
        await self.h.send(sid, "hello")
        await self.h.idle()
        self.assertNotIn("model_pick", self.last(sid))
        self.assertNotIn("model_choice", bot_chat_service.state(OWNER, sid))
        self.assertEqual((self.asked, self.ran), ([], [("claude", SONNET)]))

    async def test_the_reply_carries_the_pick(self):
        self.full()
        self.answer = '{"model":"m3","reason":"quick check","work":"quick"}'
        sid = self.h.thread(self.bot)
        await self.h.send(sid, "hello")
        await self.h.idle()
        self.assertEqual(self.ran, [("work", "gpt-mini")])
        made = self.last(sid)["model_pick"]
        self.assertEqual((made["name"] != "", made["reason"], made["by"]), (True, "quick check", "bot"))
        self.assertEqual(bot_chat_service.state(OWNER, sid)["model_choice"]["count"], 4)
        # The shape the iPhone builds 45 to 47 can read: `pinned` is true or null, never text; the key is beside it.
        for key in (None, "a|b"):
            with patch.object(bot_model_turn, "picked_by_person", return_value=key):
                shown = bot_chat_service.state(OWNER, sid)["model_choice"]
            self.assertEqual((shown["pinned"], shown["pinned_key"]), (True if key else None, key))

    async def test_turning_it_off_hides_the_line_on_older_replies(self):
        choice.change(self.bot["id"], "on")
        sid = self.h.thread(self.bot)
        await self.h.send(sid, "hello")
        await self.h.idle()
        self.assertTrue(any(m.get("model_pick") for m in bot_chat_service.messages(OWNER, sid)["messages"]))
        choice.change(self.bot["id"], "off")
        self.assertFalse(any("model_pick" in m for m in bot_chat_service.messages(OWNER, sid)["messages"]))

    async def test_the_persons_pick_wins_and_off_list_is_refused(self):
        self.full()
        sid = self.h.thread(self.bot)
        with self.assertRaises(HTTPException) as refused:
            await chat_controls.set_model(sid, "other", None, None)
        self.assertEqual(refused.exception.status_code, 409)
        await chat_controls.set_model(sid, "home", None, None)
        await self.h.send(sid, "hello")
        await self.h.idle()
        self.assertEqual((self.ran, self.last(sid)["model_pick"]["reason"]), ([("home", "qwen3")], "you picked it"))
        self.assertEqual(self.asked, [])

    async def test_backup_before_the_start_stays_on_the_list(self):
        self.full()
        self.script["claude"] = Refused(401)
        self.answer = '{"model":"m1","reason":"everyday work"}'
        sid = self.h.thread(self.bot)
        await self.h.send(sid, "hello")
        await self.h.idle()
        made = self.last(sid)["model_pick"]
        self.assertEqual((made["by"], made["endpoint_id"] in ("work", "home")), ("fallback", True))
        self.assertIn("signed out", made["reason"])
        self.assertNotIn("other", [r[0] for r in self.ran])
        self.assertEqual(sum(m["role"] == "user" for m in self.h.path(sid)), 1)

    async def test_what_a_backup_did_is_written_up_where_the_backup_ran(self):
        """2026-12-23: the chat's own model was asked, so a local backup's work could be written up by a cloud model."""
        seen = self.learning()
        for first, then, local in (("claude", "home", True), ("home", "claude", False)):
            with self.subTest(ran=then):
                self.bot["model_choice"] = None
                agent_service.update(self.bot["id"], endpoint_id=first, fallback=[{"endpoint_id": then}])
                self.script = {first: Refused(401)}
                self.ran.clear()
                sid = self.h.thread(self.bot)
                await self.h.send(sid, "hello")
                await self.h.idle()
                self.assertEqual((self.ran[-1][0], seen[-1:]), (then, [local]))

    async def test_no_switch_after_output_began(self):
        self.full()
        self.script["claude"] = ("Half an ans", Refused(429))
        self.answer = '{"model":"m1","reason":"everyday work"}'
        sid = self.h.thread(self.bot)
        await self.h.send(sid, "hello")
        await self.h.idle()
        self.assertEqual([r[0] for r in self.ran], ["claude"])
        self.assertEqual(holds.every(), [])

    async def test_nothing_usable_waits_then_starts_after_a_reconnect(self):
        self.full()
        self.lose_all()
        sid = self.h.thread(self.bot)
        await self.h.send(sid, "write it")
        await self.h.idle()
        self.assertEqual((self.ran, self.connected), ([], []))
        hold = bot_chat_service.state(OWNER, sid)["model_hold"]
        self.assertEqual((hold["title"], hold["kind"], hold["reason"]), ("None of Pia's models is connected", "chat", "lost"))
        # A second message queues behind it, and a restart keeps the job: everything is read from disk.
        second = await self.h.send(sid, "and this")
        self.assertEqual((second["queued"], second["reason"]), (True, "model-hold"))
        self.assertEqual(len(json.loads(Path(holds._path()).read_text("utf8"))["holds"]), 1)
        failed = await holds.retry(hold["id"])
        self.assertEqual((failed["state"], failed["title"]), ("failed", "Still not connected"))
        self.assertEqual(self.ran, [])
        self.lost.clear()
        self.assertEqual(await holds.tick(time.time() + 60), 1)
        await self.h.idle()
        self.assertIsNone(holds.find(session_id=sid))
        users = [m["content"] for m in self.h.path(sid) if m["role"] == "user"]
        self.assertEqual(users, ["write it", "and this"])
        self.assertEqual([r[0] for r in self.ran], ["claude", "claude"])

    async def test_every_model_refusing_holds_the_job_instead_of_failing(self):
        self.full()
        for ident in ("claude", "work", "home"):
            self.script[ident] = Refused(401)
        self.answering -= {"work", "home"}
        self.answer = None
        with patch.object(choice, "_probe", return_value=True):
            sid = self.h.thread(self.bot)
            await self.h.send(sid, "hello")
            await self.h.idle()
        self.assertIsNotNone(holds.find(session_id=sid))
        self.assertEqual([m["role"] for m in self.h.path(sid)], ["user"])

    async def test_use_another_model_adds_it_and_starts(self):
        self.full()
        self.lose_all()
        sid = self.h.thread(self.bot)
        await self.h.send(sid, "write it")
        await self.h.idle()
        self.assertEqual(await holds.tick(time.time() + 60), 0)
        self.assertEqual(self.ran, [], "a usable model off the list is never taken")
        await bot_model_routes.use(holds.find(session_id=sid)["id"], bot_model_routes.Use(endpoint_id="other"), OWNER)
        await self.h.idle()
        self.assertEqual([r[0] for r in self.ran], ["other"])
        self.assertEqual(len(choice.allowed(agent_service.get(self.bot["id"]))), 5)

    async def again(self, sid, key):
        revision = session_manager.get_session(sid)["thread"]["branch_revision"]
        return await bot_chat_service.regenerate(OWNER, sid, {"send_id": f"again-{time.time_ns()}", "expected_leaf_id": self.h.leaf(sid),
                                                              "expected_revision": revision, "model_key": key})

    async def answered(self):
        self.full()
        self.answer = '{"model":"m3","reason":"quick check","work":"quick"}'
        sid = self.h.thread(self.bot)
        await self.h.send(sid, "write it")
        await self.h.idle()
        self.ran.clear()
        return sid

    async def next_is_the_bots_own_choice(self, sid):
        self.assertNotIn("model_once", session_manager.get_session(sid)["thread"])
        self.ran.clear()
        await self.h.send(sid, "next")
        await self.h.idle()
        self.assertEqual([r[0] for r in self.ran], ["work"])

    async def test_run_again_with_is_for_that_answer_only(self):
        sid = await self.answered()
        await self.again(sid, self.key("home", "qwen3"))
        await self.h.idle()
        self.assertEqual((self.ran, self.last(sid)["model_pick"]["by"]), ([("home", "qwen3")], "you"))
        await self.next_is_the_bots_own_choice(sid)

    async def test_run_again_with_leaves_no_model_when_it_ends_early_or_is_refused(self):
        sid, home = await self.answered(), self.key("home", "qwen3")
        for error in (False, True):
            with self.subTest(error=error):
                self.ran.clear()
                begun = asyncio.Event()

                async def pick(*_args, **kwargs):
                    self.assertEqual(kwargs["wanted"], home)
                    begun.set()
                    if error:
                        raise RuntimeError("the choice broke")
                    await asyncio.Event().wait()
                with patch.object(choice, "pick", side_effect=pick):
                    await self.again(sid, home)
                    await asyncio.wait_for(begun.wait(), 30)
                    if not error:
                        chat_live.stop(sid)
                    await self.h.idle()
                self.assertEqual(self.ran, [], "stopped before a model was put on")
                await self.next_is_the_bots_own_choice(sid)
        with patch.object(bot_chat_service, "_reason", return_value="capacity"), self.assertRaises(HTTPException):
            await self.again(sid, home)
        await self.next_is_the_bots_own_choice(sid)

    async def test_run_again_with_keeps_its_model_while_it_waits_for_one(self):
        sid, home = await self.answered(), self.key("home", "qwen3")
        self.lose_all()
        await self.again(sid, home)
        await self.h.idle()
        self.assertEqual((self.ran, holds.find(session_id=sid)["payload"]["model_key"]), ([], home))
        self.assertNotIn("model_once", session_manager.get_session(sid)["thread"])
        self.lost.clear()
        self.answering |= {"work", "home"}
        holds.clear_down("work")
        choice._probes.clear()
        self.assertEqual(await holds.tick(time.time() + 60), 1)
        await self.h.idle()
        self.assertEqual([r[0] for r in self.ran], ["home"])
        await self.next_is_the_bots_own_choice(sid)

    async def test_cancel(self):
        self.full()
        self.lose_all()
        sid = self.h.thread(self.bot)
        await self.h.send(sid, "write it")
        await self.h.idle()
        self.assertTrue(await holds.cancel(holds.find(session_id=sid)["id"]))
        self.lost.clear()
        self.assertEqual(await holds.tick(time.time() + 60), 0)
        await self.h.idle()
        self.assertEqual(self.ran, [])

    async def test_the_limit_reset_starts_the_job(self):
        self.turn_on()
        reset = time.time() + 1800
        self.limits["claude"] = reset
        sid = self.h.thread(self.bot)
        await self.h.send(sid, "write it")
        await self.h.idle()
        hold = holds.view(holds.find(session_id=sid))
        self.assertEqual((hold["reason"], hold["title"]), ("limit", f"Pia's models are used up until {choice.clock(reset)}"))
        self.limits.clear()
        self.assertEqual(await holds.tick(reset + 30), 1)
        await self.h.idle()
        self.assertEqual(len(self.ran), 1)

    async def test_a_model_to_start_is_named_by_its_id(self):
        """The Start button of a local model starts that model (static/js/botsModelChoice.js reconnect)."""
        self.full()
        self.lose_all()
        sid = self.h.thread(self.bot)
        await self.h.send(sid, "write it")
        await self.h.idle()
        fix = {f["endpoint_id"]: f for f in holds.view(holds.find(session_id=sid))["fix"]}
        self.assertEqual((fix["home"]["kind"], fix["home"]["model"]), ("local", "qwen3"))

    async def test_no_connection_at_all_asks_to_connect_one(self):
        self.turn_on()
        self.eps.clear()
        sid = self.h.thread(self.bot)
        await self.h.send(sid, "write it")
        await self.h.idle()
        hold = holds.view(holds.find(session_id=sid))
        self.assertEqual((hold["reason"], hold["title"]), ("none", "Connect a model"))

    async def test_turning_it_off_goes_back_to_the_one_model(self):
        self.full()
        self.answer = '{"model":"m3","reason":"quick check","work":"quick"}'
        sid = self.h.thread(self.bot)
        await self.h.send(sid, "hello")
        await self.h.idle()
        choice.change(self.bot["id"], "off")
        await self.h.send(sid, "again")
        await self.h.idle()
        self.assertEqual(self.ran[-1][0], "claude")
        self.assertNotIn("model_pick", self.last(sid))


class PictureTests(World):
    """A picture is checked against the models that may answer it, and each model gets it in its own shape."""
    PNG = bytes.fromhex("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
                        "0000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082")

    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.picture = attachments.stage_file("board.png", self.PNG)["id"]

    async def send(self, sid, text="What is in this picture?", **more):
        await self.h.send(sid, text, attachment_ids=[self.picture], **more)
        await self.h.idle()

    def shape(self, prompt):
        """"parts": the picture inside the message, as an API or local model reads it. "path": a line naming the file."""
        if isinstance(prompt, list):
            self.assertEqual([p["type"] for p in prompt], ["text", "image_url"])
            self.assertIn("What is in this picture?", prompt[0]["text"])
            return "parts"
        self.assertIn("board", prompt)
        self.assertNotIn("base64", prompt)
        return "path"

    async def test_the_last_model_here_takes_no_pictures_but_another_on_the_list_does(self):
        self.full()
        sid = self.h.thread(self.bot)
        session_manager.set_model_endpoint(sid, "work", None, None)   # what this conversation used last
        self.assertTrue(bot_chat_service.state(OWNER, sid)["capabilities"]["images"])
        await self.send(sid)
        self.assertEqual([e for e, _ in self.ran], ["claude"])
        self.assertEqual(self.shape(self.prompts[0]), "path")

    async def test_no_model_on_the_list_takes_pictures(self):
        self.full()
        self.eps["claude"].update(kind="local", supports_images=False)
        sid = self.h.thread(self.bot)
        self.assertFalse(bot_chat_service.state(OWNER, sid)["capabilities"]["images"])
        with self.assertRaisesRegex(ValueError, "None of Pia's models"):
            await self.send(sid)
        self.assertEqual(self.ran, [])

    async def test_the_model_the_person_set_or_asked_for_is_the_one_checked(self):
        self.full()
        sid = self.h.thread(self.bot)
        await self.h.send(sid, "hello", attachment_ids=[self.picture])
        await self.h.idle()
        self.ran.clear()
        with self.assertRaisesRegex(ValueError, "accept"):
            await bot_chat_service.regenerate(OWNER, sid, {"send_id": "again-with-gpt", "model_key": self.key("work", "gpt-mini"),
                                                           "expected_leaf_id": self.h.leaf(sid)})
        bot_model_turn.pin(sid, self.bot, "work", "gpt-mini")
        with self.assertRaisesRegex(ValueError, "accept"):
            await self.send(sid)
        self.assertEqual(self.ran, [])

    async def test_the_only_model_that_sees_is_at_its_limit(self):
        self.full()
        self.limits["claude"] = time.time() + 3600
        sid = self.h.thread(self.bot)
        await self.send(sid)
        self.assertEqual(self.ran, [], "a model that cannot see is not asked about a picture")
        run = chat_live._runs[sid]
        self.assertEqual(run["status"], "failed")
        self.assertIn("accept pictures", run["error"])

    async def test_a_backup_of_another_kind_gets_the_picture_in_its_own_shape(self):
        self.eps["work"]["supports_images"] = True
        self.full()
        self.script["claude"] = httpx.ConnectError("refused")
        sid = self.h.thread(self.bot)
        await self.send(sid)
        self.assertEqual([e for e, _ in self.ran], ["claude", "work"])
        self.assertEqual([self.shape(p) for p in self.prompts], ["path", "parts"])

    async def test_an_ordinary_backup_list_shapes_it_per_attempt_too(self):
        self.eps["work"]["supports_images"] = True
        for first, backup, shapes in (("work", "claude", ["parts", "path"]), ("claude", "work", ["path", "parts"])):
            with self.subTest(first=first):
                self.ran.clear()
                self.prompts.clear()
                agent_service.update(self.bot["id"], endpoint_id=first,
                                     fallback=[{"endpoint_id": "home"}, {"endpoint_id": backup}])
                self.script = {first: httpx.ConnectError("refused")}
                sid = self.h.thread(agent_service.get(self.bot["id"]))
                await self.h.send(sid, "Earlier words")   # a CLI backup is also given what came before
                await self.h.idle()
                self.ran.clear()
                self.prompts.clear()
                await self.send(sid)
                self.assertEqual([e for e, _ in self.ran], [first, backup], "never one that cannot see")
                self.assertEqual([self.shape(p) for p in self.prompts], shapes)


class RoutineTests(World):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        bot_routine_checks.reset_boot(0)
        runner._inflight.clear()
        runner._active.clear()
        self.full()

    def routine(self, **extra):
        made = bot_routines.create_for_owner(OWNER, self.bot["id"], {
            "name": "Morning prices", "instructions": "Check the prices.",
            "schedule": {"kind": "interval", "every_minutes": 60}, **extra})
        ident = made.get("id") or made["routine"]["id"]
        self.addCleanup(task_service.delete_task, ident)
        return ident

    def due(self, ident):
        """An occurrence came a second ago, on its own cadence."""
        task_service.get_task(ident)["routine"]["schedule"]["anchor_at"] = datetime.fromtimestamp(time.time() - 1, timezone.utc).isoformat()
        task_service.get_task(ident)["next_run_at"] = datetime.fromtimestamp(time.time() - 1, timezone.utc).isoformat()

    async def settle(self):
        for _ in range(400):
            await asyncio.sleep(0.01)
            if not runner._active and not task_scheduler.run_in_progress(self.rid):
                return
        self.fail("the routine did not finish")

    async def test_a_run_records_what_was_picked(self):
        self.answer = '{"model":"m3","reason":"quick check","work":"quick"}'
        self.rid = self.routine()
        self.due(self.rid)
        await runner.tick()
        await asyncio.sleep(0.05)
        await self.settle()
        run = bot_routines.run_view([r for r in task_service._runs if r['task_id'] == self.rid][0])
        self.assertEqual((run["model_pick"]["reason"], self.ran), ("quick check", [("work", "gpt-mini")]))
        from services.bot_activity_report import model_line
        steps = [{"kind": "model_pick", "name": "GPT mini", "detail": "quick check · ChatGPT · Personal (the bot)"}]
        self.assertEqual((model_line(steps), model_line([])), ("GPT mini · quick check", None))

    async def test_a_set_model_is_a_rule(self):
        self.rid = self.routine(model=self.key("home", "qwen3"))
        self.due(self.rid)
        await runner.tick()
        await asyncio.sleep(0.05)
        await self.settle()
        self.assertEqual((self.ran, self.asked), ([("home", "qwen3")], []))
        with self.assertRaises(bot_routines.RoutineError):
            self.routine(model=self.key("other", "never"))

    async def test_a_run_on_a_local_pick_is_written_up_on_this_computer(self):
        """2026-12-23: the bot's default (a cloud model here) was asked, not the one its list picked."""
        seen = self.learning()
        for model, local in (("home", True), ("work", False)):
            self.rid = self.routine(name=f"Prices {model}", model=self.key(model, self.eps[model]["model"]))
            self.due(self.rid)
            await runner.tick()
            await asyncio.sleep(0.05)
            await self.settle()
            self.assertEqual((self.ran[-1][0], seen[-1:]), (model, [local]))

    async def test_the_routine_route_takes_a_model_or_back_to_the_bots_pick(self):
        from routes import bot_routine_routes
        app = FastAPI()
        app.include_router(bot_routine_routes.router)
        app.dependency_overrides[require_user] = lambda: OWNER
        self.rid = self.routine()
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as http:
            url = f"/api/bot-routines/{self.rid}"
            key = self.key("home", "qwen3")
            set_one = await http.patch(url, json={"model": key})
            self.assertEqual(set_one.status_code, 200, set_one.text)
            self.assertEqual((await http.get(url)).json()["model"], key)
            self.assertEqual((await http.patch(url, json={"model": self.key("other", "never")})).status_code, 400)
            self.assertEqual((await http.get(url)).json()["model"], key)
            self.assertEqual((await http.patch(url, json={"model": None})).status_code, 200)
            self.assertIsNone((await http.get(url)).json()["model"])

    async def test_missed_runs_join_into_one_run_and_one_item(self):
        self.rid = self.routine()
        self.lose_all()
        before = len(agent_service._inbox)
        for _ in range(3):
            self.due(self.rid)
            await runner.tick()
        hold = holds.view(holds.find(task_id=self.rid))
        self.assertEqual((hold["title"], hold["missed"]), ("Morning prices is waiting", 3))
        self.assertIn("It has missed 3 runs and tells you once.", hold["body"])
        self.assertEqual((len(agent_service._inbox) - before, self.ran), (1, []))
        item = agent_service._inbox[-1]
        self.assertEqual((item["title"], item["model_hold"]), ("Morning prices is waiting", hold["id"]))
        from services import bot_attention
        owner = holds.get(hold["id"])["owner"]
        row = next(r for r in bot_attention.inbox(owner)["rows"] if r["id"] == "item:" + item["id"])
        self.assertEqual((row["kind"], row["bucket"], row["actions"], row["model_hold"]["missed"]), ("model-hold", "needs-you", [], 3))
        self.lost.clear()
        self.assertEqual(await holds.tick(time.time() + 60), 1)
        await asyncio.sleep(0.05)
        await self.settle()
        self.assertEqual(len(self.ran), 1)
        self.assertEqual(item["status"], "dismissed")

    async def test_a_once_only_routine_still_runs_afterwards(self):
        self.rid = self.routine()
        task = task_service.get_task(self.rid)
        task["routine"]["schedule"] = {"kind": "once", "run_at": datetime.now(timezone.utc).isoformat()}
        self.lose_all()
        task["next_run_at"] = datetime.fromtimestamp(time.time() - 1, timezone.utc).isoformat()
        await runner.tick()
        self.assertFalse(task_service.get_task(self.rid)["enabled"])
        self.lost.clear()
        self.assertEqual(await holds.tick(time.time() + 60), 1)
        await asyncio.sleep(0.05)
        await self.settle()
        self.assertEqual(len(self.ran), 1)

    async def test_run_again_with_uses_that_model_once(self):
        self.rid = self.routine()
        await bot_routines.run_now(OWNER, True, self.rid, model_key=self.key("home", "qwen3"))
        await asyncio.sleep(0.05)
        await self.settle()
        run = bot_routines.run_view([r for r in task_service._runs if r["task_id"] == self.rid][0])
        self.assertEqual((self.ran, run["model_pick"]["by"]), ([("home", "qwen3")], "you"))
        with self.assertRaises(bot_routines.RoutineError):
            await bot_routines.run_now(OWNER, True, self.rid, model_key=self.key("other", "never"))

    async def test_refused_at_the_start_leaves_no_run_and_waits(self):
        self.rid = self.routine()
        for ident in ("claude", "work", "home"):
            self.script[ident] = Refused(401)
        with patch.object(choice, "_probe", return_value=True):
            self.due(self.rid)
            await runner.tick()
            await asyncio.sleep(0.05)
            await self.settle()
        self.assertIsNotNone(holds.find(task_id=self.rid))
        self.assertEqual([r for r in task_service._runs if r['task_id'] == self.rid], [])
        self.assertNotIn("other", self.connected)


class CallWorld(World):

    async def asyncSetUp(self):
        await super().asyncSetUp()
        from core import voice_dialogue
        from services import agent_calls
        self.calls = agent_calls
        rooms = tempfile.TemporaryDirectory()
        self.addCleanup(rooms.cleanup)
        self.put(patch.object(agent_calls, "ROOT", Path(rooms.name)))

        class Talk:   # an API or local conversation, without a connection
            def __init__(self, endpoint_id, model=None):
                if not endpoint_id:
                    raise ValueError("Choose a conversation model connection.")
                self.model = model

            async def close(self):
                pass
        self.put(patch.object(agent_calls, "Conversation", Talk))
        for name in ("_calls", "_locks", "_conversations"):
            getattr(agent_calls, name).clear()
            self.addCleanup(getattr(agent_calls, name).clear)
        self.sid = self.h.thread(self.bot)

    def start(self, endpoint_id="", model=None, **more):
        """What a call runs on: (connection, model of its record, model of its conversation)."""
        for call in self.calls._calls.values():
            call["ended"] = True
        made = self.calls.start(self.sid, self.bot["id"], endpoint_id, model, OWNER, **more)
        call = self.calls._calls[made["id"]]
        first = self.calls._conversations.pop(call["id"], None)
        self.assertEqual(getattr(first, "model", None), self.calls._conversation(call).model, "the same after a restart")
        return call["endpoint_id"], call["model"], self.calls._conversation(call).model

    def refused(self, *args, **more):
        with self.assertRaises(HTTPException) as caught:
            self.start(*args, **more)
        self.assertEqual(caught.exception.status_code, 409)
        return caught.exception.detail


class CallTests(CallWorld):
    """A call to a bot with its own list (F136): the bot's pick when no model is named, never a model off the list."""

    async def test_a_page_a_ring_and_a_phone_that_name_no_model(self):
        from routes import call_routes
        from services import phone_calls, rings
        self.full()
        app = FastAPI()
        app.include_router(call_routes.router)
        app.dependency_overrides[require_user] = lambda: OWNER
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as http:
            for body in ({"endpoint_id": "", "model": None}, {}):
                made = await http.post("/api/agent-calls", json={"parent_id": self.sid, "agent_id": self.bot["id"], **body})
                self.assertEqual(made.status_code, 200, made.text)
                self.assertEqual(self.calls._calls[made.json()["id"]]["endpoint_id"], "claude")
        with patch.object(rings, "claim_opening", return_value=("The report is in.", None)):
            self.assertEqual(self.start(ring_id="a" * 32), ("claude", SONNET, SONNET))
        record = {"conversation_endpoint_id": None, "conversation_model": None}
        with patch.object(phone_calls, "realtime_choice", return_value={"endpoint_id": "x", "voice": None}):
            self.assertEqual(await phone_calls.live_problem("local", record, self.bot), "")
            self.assertIn("chosen in Kairos settings", await phone_calls.live_problem("local", record, {"id": "none", "name": "Plain"}))
            other = {"conversation_endpoint_id": "other", "conversation_model": "never"}
            self.assertIn("list", await phone_calls.live_problem("local", other, self.bot), "the caller hears why")
        with patch.object(phone_calls, "owner_of", return_value=OWNER), patch.object(phone_calls, "_thread_for", return_value=self.sid):
            pipeline = await phone_calls.LivePipeline.open("local", record, self.bot, {})
        self.assertEqual((pipeline.call["endpoint_id"], pipeline.call["model"]), ("claude", SONNET))

    async def test_the_bots_own_pick(self):
        self.full()
        self.assertEqual(self.start(), ("claude", SONNET, SONNET), "its default")
        self.assertEqual(self.asked, [], "no model is asked: nothing was said yet")
        session_manager.update_thread(self.sid, lambda t: t.update(model_pick={"key": self.key("work", "gpt-mini"), "by": "bot"}))
        self.assertEqual(self.start(), ("work", "gpt-mini", "gpt-mini"), "what it picked in this conversation last")
        bot_model_turn.pin(self.sid, self.bot, "home", "qwen3")
        self.assertEqual(self.start(), ("home", "qwen3", "qwen3"), "what the person set there")
        self.answering.discard("home")
        choice._probes.clear()
        self.assertEqual(self.start()[0], "claude", "that one is not running: the nearest one on the list")
        self.lost.add("claude")
        self.assertEqual(self.start(), ("work", "gpt-mini", "gpt-mini"))
        self.lose_all()
        self.refused()
        self.assertNotIn("other", [c["endpoint_id"] for c in self.calls._calls.values()])

    async def test_a_named_model_must_be_on_the_list_and_is_the_one_that_runs(self):
        self.full()
        self.assertIn("not on this bot's list", self.refused("other", "never"))
        self.refused("claude", HAIKU)
        self.assertEqual(self.start("claude", OPUS), ("claude", OPUS, OPUS))
        self.assertEqual(self.start("claude"), ("claude", SONNET, SONNET), "not Haiku, which is not on the list")
        self.eps["claude"]["model"] = ""      # Claude Code's own default model is what the list holds
        self.assertEqual(self.start("claude"), ("claude", None, None))

    async def test_off_a_call_is_as_it_was(self):
        with self.assertRaises(ValueError):
            self.start()
        self.assertEqual(self.start("claude"), ("claude", None, "haiku"))
        self.assertEqual(self.start("other", "never"), ("other", "never", "never"))

    async def test_call_settings_offer_only_the_list(self):
        everything = {row["id"]: row for row in self.calls.choices(self.bot["id"])}
        self.assertEqual(set(everything), set(EPS))
        self.assertNotIn("listed", everything["claude"])
        self.full()
        rows = {row["id"]: row for row in self.calls.choices(self.bot["id"])}
        self.assertEqual({k: v["models"] for k, v in rows.items()}, {"claude": [SONNET, OPUS], "work": ["gpt-mini"], "home": ["qwen3"]})
        self.assertTrue(all(row["listed"] for row in rows.values()))
        self.assertEqual(set(r["id"] for r in self.calls.choices()), set(EPS), "asked without a bot: every connection, as before")


class CallSaysItsModelTests(CallWorld):
    """AR26: the call's view and its summary's details name the model, and why when the person did not set it."""

    def said(self, *args, **more):
        self.start(*args, **more)
        call = list(self.calls._calls.values())[-1]
        self.assertEqual(self.calls.view(call)["runs_on"], self.calls.call_details(call, [])["model"])
        self.assertEqual(self.calls.call_details({**call, "keep_transcript": False}, [])["model"], self.calls.view(call)["runs_on"])
        return self.calls.view(call)["runs_on"]

    async def test_name_and_reason(self):
        self.full()
        name = {k: choice.model_name(EPS[k], m) for k, m in (("claude", SONNET), ("work", "gpt-mini"), ("home", "qwen3"))}
        self.assertEqual(self.said(), {"name": name["claude"], "reason": "default"})
        self.assertIs(self.calls.view(list(self.calls._calls.values())[-1])["model_line"], True)
        self.assertEqual(self.said("work", "gpt-mini"), {"name": name["work"], "reason": ""}, "the person named it")
        session_manager.update_thread(self.sid, lambda t: t.update(
            model_pick={"key": self.key("work", "gpt-mini"), "by": "bot", "reason": "quick check"}))
        self.assertEqual(self.said(), {"name": name["work"], "reason": "quick check"}, "the words under its last reply")
        bot_model_turn.pin(self.sid, self.bot, "home", "qwen3")
        self.assertEqual(self.said(), {"name": name["home"], "reason": ""}, "the person set it on this conversation")
        self.answering.discard("home"); choice._probes.clear()
        found = self.said()
        self.assertNotEqual(found["name"], name["home"])
        self.assertRegex(found["reason"], "not running|did not answer")

    async def test_without_a_list_and_with_realtime_voice(self):
        settings.update_settings(host_features={"bot_model_choice": False})
        haiku = self.said("claude")
        self.assertNotIn("model_line", self.calls.view(list(self.calls._calls.values())[-1]), "the call screens stay as drawn")
        self.assertRegex(haiku["name"], "(?i)haiku")
        self.assertEqual(haiku["reason"], "")
        call = list(self.calls._calls.values())[-1]
        call.update(mode="realtime")
        self.assertIsNone(self.calls.view(call)["runs_on"], "not connected yet: nothing is said")
        call.update(realtime={"provider": "openai", "model": "gpt-realtime"})
        self.assertEqual(self.calls.view(call)["runs_on"], {"name": "gpt-realtime", "reason": ""}, "the one that talks")


class GroupCallTests(CallWorld):
    """A group call runs on one model, so it must be on the list of every member that has its own (F138)."""

    async def asyncSetUp(self):
        await super().asyncSetUp()
        from services import bot_rooms
        self.turn_on(("claude", OPUS, "hard"), ("work", "gpt-mini", "quick"))
        self.bo, self.cy = self.h.bot("Bo"), self.h.bot("Cy")
        for bot in (self.bo, self.cy):
            agent_service.update(bot["id"], endpoint_id="work")
        self.rooms = bot_rooms
        self.room = bot_rooms.create(OWNER, "Launch", bot_ids=[self.bot["id"], self.bo["id"], self.cy["id"]], setup_done=True)["id"]

    def own_list(self, bot, *models):
        choice.change(bot["id"], "on")
        for endpoint_id, model in models:
            choice.change(bot["id"], "add", {"endpoint_id": endpoint_id, "model": model})

    def group(self, endpoint_id="", model=None, by=None):
        for call in self.calls._calls.values():
            call["ended"] = True
        made = self.calls.start("", (by or self.bot)["id"], endpoint_id, model, OWNER, room_id=self.room)
        call = self.calls._calls[made["id"]]
        return call["endpoint_id"], call["model"]

    def no(self, *args, **more):
        with self.assertRaises(HTTPException) as caught:
            self.group(*args, **more)
        self.assertEqual(caught.exception.status_code, 409)
        return caught.exception.detail

    async def test_group_one_member_with_a_list_decides(self):
        self.assertEqual(self.group(), ("claude", SONNET))
        self.assertEqual(self.group(by=self.bo), ("claude", SONNET), "also when a member that allows any model opens it")
        self.assertIn("Pia's list", self.no("other", "never", by=self.bo))
        self.assertEqual(self.group("work", "gpt-mini", by=self.bo), ("work", "gpt-mini"))

    async def test_group_only_a_model_on_every_list(self):
        self.own_list(self.bo, ("home", "qwen3"))          # Bo: work (its default) and home; Pia: claude twice and work
        self.assertEqual(self.group(), ("work", "gpt-mini"))
        self.assertEqual(self.calls.view(list(self.calls._calls.values())[-1])["runs_on"]["reason"], "on every bot's list")
        self.assertEqual(self.group(by=self.bo), ("work", "gpt-mini"))
        self.assertEqual(self.calls.view(list(self.calls._calls.values())[-1])["runs_on"]["reason"], "default", "it is Bo's own default")
        self.assertIn("Bo's list", self.no("claude", SONNET))
        self.assertIn("Pia's list", self.no("home", "qwen3"))
        self.assertIn("Pia's and Bo's lists", self.no("other", "never"))
        self.assertEqual([(r["id"], r["models"]) for r in self.calls.choices(room_id=self.room, user=OWNER)], [("work", ["gpt-mini"])])
        holds.mark_down("work", "signed_out")
        self.assertIn("Pia and Bo", self.no())
        holds.clear_down("work")
        self.rooms.store.update_member(self.room, self.bo["id"], held_at=time.time())
        self.assertEqual(self.group(), ("claude", SONNET), "a member on hold is not in the call")

    async def test_group_none_in_common_is_refused_before_it_starts_and_names_the_bots(self):
        choice.change(self.bot["id"], "remove", {"key": self.key("work", "gpt-mini")})
        self.own_list(self.bo)
        for refused in (self.no(), self.no("work", "gpt-mini"), self.no("claude", SONNET)):
            self.assertRegex(refused, r"^Pia and Bo have no model in common")
        self.assertEqual(self.calls._calls, {}, "no call was made")
        with self.assertRaises(HTTPException) as caught:
            self.calls.choices(room_id=self.room, user=OWNER)
        self.assertIn("Pia and Bo", caught.exception.detail)
        self.own_list(self.cy)
        self.assertRegex(self.no(), r"^Pia, Bo and Cy have")
        marks = {m["name"]: m.get("picks_model") for m in self.rooms.public(self.rooms.get(self.room, OWNER))["members"]}
        self.assertEqual(marks, {"Pia": True, "Bo": True, "Cy": True})

    async def test_group_a_bot_that_joins_the_room_later_is_not_in_the_running_call(self):
        self.group("work", "gpt-mini")
        call = next(iter(self.calls._calls.values()))
        di = self.h.bot("Di")
        self.own_list(di)                                  # Claude's default model only
        self.rooms.store.set_members(self.room, [b["id"] for b in (self.bot, self.bo, self.cy, di)])
        self.assertIn(di["id"], [m["bot_id"] for m in self.rooms.members(self.room)])
        self.assertNotIn(di["id"], call["members"])
        self.assertNotEqual(self.calls._speaker(call, "Di, what do you think?"), di["id"])

    async def test_group_nobody_has_a_list(self):
        settings.update_settings(host_features={"bot_model_choice": False})
        self.assertEqual(self.group("other", "never"), ("other", "never"))
        self.assertEqual(set(r["id"] for r in self.calls.choices(room_id=self.room, user=OWNER)), set(EPS))
        self.assertFalse(any("picks_model" in m for m in self.rooms.public(self.rooms.get(self.room, OWNER))["members"]))


class CardTests(World):
    async def test_a_card_waits_without_using_an_attempt(self):
        self.full()
        self.lose_all()
        card = task_service.create_task("Tidy the notes", "Do it", "card", agent_id=self.bot["id"], status="ready")
        self.addCleanup(task_service.delete_task, card["id"])
        claimed = task_service.claim_next_card(card_id=card["id"])
        await task_scheduler._run_card(claimed)
        now = task_service.get_task(card["id"])
        self.assertEqual((now["status"], now["attempts"]), ("ready", 0))
        self.assertIsNotNone(holds.find(task_id=card["id"]))
        self.lost.clear()
        self.assertEqual(await holds.tick(time.time() + 60), 1)
        self.assertIsNone(holds.find(task_id=card["id"]))


class PageTests(unittest.IsolatedAsyncioTestCase):
    async def test_the_access_page_follows_the_feature(self):
        """static/js/botsRedesign.js draws Access as a page only where this answer says the choice is on."""
        from unittest import mock
        from core import host_features
        from routes import bot_pulse_routes
        for on in (True, False):
            with mock.patch.object(host_features, "enabled", lambda name, on=on: on if name == "bot_model_choice" else True):
                self.assertIs((await bot_pulse_routes.features("owner"))["bot_model_choice"], on)


if __name__ == "__main__":
    unittest.main()
