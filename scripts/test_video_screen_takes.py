"""A recording as Studio's editor and the chat follow it (core/video_screen_takes.py): the person's own press, Kairos asking
first, how far it is, Stop, what failed and where, and that nothing changes the film until its recording is used.
A stand-in plays the desktop app's recorder. Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_video_screen_takes.py
"""
import asyncio
import base64
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import test_video_screen_recorder as film  # noqa: E402  (its temp data, pictures and stand-in's words)
from core import (chat_makes, design_render_bridge as bridge, permissions, video_recordings, video_screen_gate, video_screen_takes as takes,  # noqa: E402
                  video_drawn, video_store)

STEPS = [{"do": "open"}, {"do": "click", "target": {"role": "button", "name": "Search"}}, {"do": "wait", "seconds": 1}]


async def fine(job, post):
    a, b = film.picture(10), film.picture(200)
    await post({"frames": [[a, 640, 590]] + [[None, 640, 580]] * 7, "step": 0}, 0)
    await post({"frames": [[b, 300, 200]] + [[None, 300, 200]] * 7, "step": 1}, 1)
    await post({"frames": [[None, 300, 200]] * 8, "step": 2}, 2)
    await post({"frames": 24, "events": [], "marks": []})


class Case(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        takes._takes.clear()
        for p in (patch.object(film.host_features, "enabled", lambda name: name == takes.video_screen.FEATURE),
                  patch.object(film.design_store, "chat_key", lambda session_id, agent_id=None: session_id),
                  patch.multiple(bridge, _queue=asyncio.Queue(), _workers=1, _pending={}, _talks={})):
            p.start()
            self.addCleanup(p.stop)
        self.video = film.base.make()
        self.id = self.video["id"]
        self.save(source={"kind": "demo"}, steps=STEPS)
        self.app = None

    async def asyncTearDown(self):
        if self.app:
            self.app.cancel()

    def save(self, **screen):
        p = video_store.get(self.id)
        p["beats"][1] = {"id": "mid", "kind": "screen", "text": "Find any plant", "screen": screen}
        return video_store.save(self.id, p)

    def shot(self):
        return video_store.get(self.id)["beats"][1]

    def desktop(self, *workers):
        async def play():
            for worker in workers:
                while (job := await bridge._q().get()).get("kind") == "cancel":
                    pass
                await worker(job, lambda packet=None, part=None, error=None, job=job: bridge.complete_talk(
                    job["id"], json.dumps(packet).encode() if packet is not None else b"", part, error))
        self.app = asyncio.ensure_future(play())

    async def until(self, state, take_id=None):
        for _ in range(400):
            now = [t for t in takes.listed(self.id) if take_id in (None, t["id"])]
            if now and now[-1]["state"] == state:
                return now[-1]
            await asyncio.sleep(.02)
        self.fail(f"never {state}: {takes.listed(self.id)}")


class ThePersonsPress(Case):
    async def test_it_films_the_shots_steps_and_waits_to_be_used(self):
        go_on = asyncio.Event()

        async def slow(job, post):
            for part in range(2):
                await post({"frames": [[film.picture(10), 640, 590]] * 6, "step": part}, part)
            await go_on.wait()
            await post({"frames": 12, "events": [], "marks": []})
        self.desktop(slow)
        with patch.object(video_screen_gate, "approved", side_effect=AssertionError("the person pressed Record themselves")):
            first = takes.start(self.id, "mid", user="alice")
            self.assertEqual((first["state"], first["source"]["kind"], [s["words"] for s in first["steps"]]),
                             ("waiting", "demo", ["Open it", "Click Search", "Wait 1 seconds"]))
            while (now := await self.until("filming"))["step"] != 1:
                await asyncio.sleep(.02)
            self.assertEqual((now["step"], now["at"], now["picture"]), (1, .2, True))
            self.assertGreaterEqual(now["left"], 1)
            with self.assertRaisesRegex(ValueError, "already"):
                takes.start(self.id, "mid", user="alice")
            go_on.set()
            new = await self.until("new")
        self.assertNotIn("recording", self.shot()["screen"], "nothing changes before Use this")
        version = video_store.get(self.id)["version"]
        saved = takes.use(self.id, [new["id"]])
        self.assertEqual((saved["version"], self.shot()["screen"]["recording"]), (version + 1, new["recording"]))
        self.assertEqual(self.shot()["screen"]["steps"], STEPS, "Record again knows the steps")
        self.assertEqual(takes.listed(self.id), [])

    async def test_a_new_recording_replaces_one_nobody_used_and_keeps_one_in_the_film(self):
        self.desktop(fine, fine, fine)
        takes.start(self.id, "mid", user="alice")
        one = await self.until("new")
        takes.use(self.id, [one["id"]])
        takes.start(self.id, "mid", user="alice")
        two = await self.until("new")
        takes.start(self.id, "mid", user="alice")
        three = await self.until("new")
        self.assertEqual({r["id"] for r in video_recordings._listed(self.id)}, {one["recording"], three["recording"]})
        takes.dismiss(self.id, three["id"])
        self.assertEqual({r["id"] for r in video_recordings._listed(self.id)}, {one["recording"]})
        self.assertNotEqual(two["recording"], three["recording"])

    async def test_new_times_start_again_and_the_look_stays(self):
        self.desktop(fine, fine)
        takes.start(self.id, "mid", user="alice")
        takes.use(self.id, [(await self.until("new"))["id"]])
        p = video_store.get(self.id)
        p["beats"][1]["screen"].update(frame="full", zoom=[{"to": [0, 0, 100, 100], "at": 0, "until": .3}], out=.3)
        video_store.save(self.id, p)
        takes.start(self.id, "mid", user="alice")
        takes.use(self.id, [(await self.until("new"))["id"]])
        self.assertEqual({k: self.shot()["screen"][k] for k in ("frame", "zoom", "out")}, {"frame": "full", "zoom": "auto", "out": .4})

    async def test_a_title_that_shows_the_recording_shows_the_new_one(self):
        self.desktop(fine, fine)
        takes.start(self.id, "mid", user="alice")
        takes.use(self.id, [(await self.until("new"))["id"]])
        p = video_store.get(self.id)
        p["beats"][0] = {"id": "first", "kind": "title", "bars": 2, "text": "Sprigbook", "show": {"style": "close"}}
        first = video_store.save(self.id, p)["beats"][0]["show"]["recordings"]
        takes.start(self.id, "mid", user="alice")
        two = await self.until("new")
        takes.use(self.id, [two["id"]])
        self.assertNotEqual(first, [two["recording"]])
        self.assertEqual(video_store.get(self.id)["beats"][0]["show"]["recordings"], [two["recording"]])

    async def test_stop_leaves_nothing(self):
        async def forever(job, post):
            await post({"frames": [[film.picture(10), 640, 590]], "step": 0}, 0)
            await asyncio.sleep(30)
        self.desktop(forever)
        take = takes.start(self.id, "mid", user="alice")
        await self.until("filming")
        self.assertEqual(takes.stop(self.id, take["id"])["state"], "stopped")
        for _ in range(100):
            if take["id"] not in takes._tasks:
                break
            await asyncio.sleep(.02)
        self.assertEqual(video_recordings._listed(self.id), [])
        self.assertEqual(takes.get(self.id, take["id"])["state"], "stopped")

    async def test_a_part_that_is_not_there_is_named_with_its_step_and_its_picture_can_stay(self):
        async def missing(job, post):
            await post({"frames": [[film.picture(10), 640, 590]], "step": 0}, 0)
            await post(error='step 2: the page has no button called "Search". It has: Find, Menu')
        self.desktop(missing)
        take = takes.start(self.id, "mid", user="alice")
        said = await self.until("failed")
        self.assertEqual((said["step"], said["error"], said["picture"]), (1, "Search was not on the page.", True))
        self.assertIn("It has: Find, Menu", takes.get(self.id, take["id"])["detail"])
        # Fix and record: Ask Kairos is told the whole reason, as outside text, and what steps are.
        from core import video_agent
        project, why = video_store.get(self.id), takes.why_failed(self.id)
        text = video_agent.prompt(project, "Correct the steps.", None, [], {}, None, why)
        self.assertEqual(list(why), ["mid"])
        self.assertIn("Find, Menu", text)
        self.assertLess(text.index("why a recording stopped"), text.index("Find, Menu"))
        self.assertIn('"screen": {', text)
        self.assertNotIn("kind screen", video_agent.prompt({**project, "beats": project["beats"][:1]}, "x", None, [], {}))
        saved = takes.use_picture(self.id, take["id"])["beats"][1]
        self.assertEqual((saved["kind"], saved["image"][:7], "screen" in saved), ("image", "assets/", False))
        # Kairos's own made-up data stays named as such wherever the film shows the picture, whatever is saved over it.
        project = video_store.get(self.id)
        self.assertEqual(project["samples"], [saved["image"]])
        self.assertEqual(video_store.save(self.id, {**project, "samples": []})["samples"], [saved["image"]])
        project["beats"][1] = {"id": "mid", "kind": "statement", "bars": 1, "text": "Find any plant"}
        self.assertNotIn("samples", video_store.save(self.id, project))
        project["tracks"] = [{"id": "o", "kind": "overlay", "name": "Over", "clips": [{"id": "c", "kind": "image", "image": saved["image"], "start": 0, "in": 0, "out": 1, "box": {"x": .5, "y": .5, "w": .4, "h": .4}}]}]
        self.assertEqual(video_store.save(self.id, project)["samples"], [saved["image"]])
        with patch.object(film.host_features, "enabled", lambda name: name == "studio_free_direction"):
            page = video_drawn.write(self.id, f"<body><img src='{saved['image']}'></body>")
            project["beats"][1], project["tracks"] = {"id": "mid", "kind": "drawn", "drawn": {"page": page, "seconds": 1}}, []
            drawn = video_store.save(self.id, project)
        self.assertEqual(drawn["samples"], sorted(drawn["beats"][1]["drawn"]["made"].values()))

    async def test_a_picture_of_the_persons_own_app_has_no_label(self):
        video_store.save(self.id, {**video_store.get(self.id), "beats": [{**b, "screen": {}} if b["id"] == "mid" else b for b in video_store.get(self.id)["beats"]]})
        take = takes._new(self.id, "mid", "failed", plan={"source": {"kind": "make", "id": "m"}, "steps": [], "seconds": 1})
        take["picture"] = base64.b64decode(film.picture(10))
        self.assertNotIn("samples", takes.use_picture(self.id, take["id"]))

    async def test_only_an_app_of_the_films_own_chats_is_offered_and_taken(self):
        key = video_store.get(self.id)["chat_ids"][0]
        mine, _ = chat_makes.create(key, "alice", "app", "Sprigbook", "<h1>Plants</h1>", by="kairos")
        other, _ = chat_makes.create("chat-else", "alice", "app", "Elsewhere", "<h1>x</h1>", by="kairos")
        chat_makes.create(key, "alice", "document", "Notes", "words", by="kairos")
        self.assertEqual(takes.sources(self.id, "alice"), [{"kind": "make", "id": mine["id"], "name": "Sprigbook"}, {"kind": "demo", "name": "Kairos"}])
        self.assertEqual(takes.sources(self.id, "bob"), [{"kind": "demo", "name": "Kairos"}])
        self.save(source={"kind": "make", "id": other["id"]}, steps=STEPS)
        with self.assertRaisesRegex(ValueError, "not one of this film's chats"):
            takes.start(self.id, "mid", user="alice")
        self.save()
        plan = takes._own_plan(self.id, self.shot(), "alice")
        self.assertEqual((plan["source"]["name"], [s["do"] for s in plan["steps"]]), ("Sprigbook", ["open", "wait", "scroll", "wait"]))

    async def test_a_step_that_types_a_password_is_never_saved(self):
        with self.assertRaisesRegex(ValueError, "typed by the person"):
            self.save(source={"kind": "demo"}, steps=[{"do": "type", "target": {"role": "textbox", "name": "Password"}, "text": "x"}])

    async def test_another_account_sees_no_take(self):
        self.desktop(fine)
        take = takes.start(self.id, "mid", user="alice")
        await self.until("new")
        with patch.object(takes.accounts, "effective_account", lambda: "someone-else"):
            self.assertEqual(takes.listed(self.id), [])
            with self.assertRaises(LookupError):
                takes.get(self.id, take["id"])


class Routes(Case):
    async def test_the_editor_starts_follows_and_uses_a_recording(self):
        from fastapi import FastAPI
        from core.middleware import require_user
        from routes import video_routes
        import httpx
        app = FastAPI()
        app.include_router(video_routes.router)
        app.dependency_overrides[require_user] = lambda: "alice"
        self.desktop(fine)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            at = f"/api/videos/{self.id}/takes"
            self.assertEqual((await client.get(at)).json(), {"takes": [], "sources": [{"kind": "demo", "name": "Kairos"}], "plain": takes.PLAIN})
            self.assertEqual((await client.post(at, json={"beat_id": "nope"})).status_code, 404)
            take = (await client.post(at, json={"beat_id": "mid"})).json()
            await self.until("new")
            self.assertEqual((await client.get(at)).json()["takes"][0]["state"], "new")
            self.assertEqual((await client.get(f"{at}/{take['id']}/picture")).status_code, 404)
            self.assertEqual((await client.post(at + "/use", json={"takes": [take["id"]]})).json()["beats"][1]["screen"]["out"], .4)
            app.dependency_overrides[require_user] = lambda: "bob"
            for call in (client.get(at), client.post(at, json={"beat_id": "mid"}), client.post(f"{at}/{take['id']}/stop")):
                self.assertEqual((await call).status_code, 404, "another person's film")
            app.dependency_overrides[require_user] = lambda: "alice"
            with patch.object(film.host_features, "enabled", lambda name: False):
                self.assertEqual((await client.get(at)).status_code, 404)


class KairosRecords(Case):
    def ctx(self):
        return SimpleNamespace(session_id=video_store.get(self.id)["chat_ids"][0], agent_id=None, permission_surface="chat:x", is_admin=False, turn_taint=None)

    async def test_the_gate_is_asked_and_the_question_stands_with_the_shot(self):
        self.desktop(fine)
        asked = {}

        async def decide(**kwargs):
            request = permissions.Request(id="req-1", surface=kwargs["surface"], tool=kwargs["tool"], target=None, arguments=kwargs["arguments"],
                                          title=kwargs["title"], description=kwargs["description"], choices=[{"id": "once"}, {"id": "reject"}])
            permissions._pending["req-1"] = request
            asked.update(takes.listed(self.id)[0])
            permissions._pending.pop("req-1")
            return permissions.Decision("allow")
        with patch.object(permissions, "decide", decide):
            take = await takes.by_kairos({"video_id": self.id, "beat_id": "mid"}, self.ctx())
        self.assertEqual((asked["state"], asked["request"]["id"], asked["source"]["kind"]), ("asking", "req-1", "demo"))
        self.assertEqual((take["state"], bool(take["recording"])), ("new", True))
        self.assertNotIn("recording", self.shot()["screen"])

    async def test_the_tool_records_and_puts_it_in_when_told(self):
        from core import tool_registry, video_tools  # noqa: F401
        self.desktop(fine, fine)
        ctx = self.ctx()
        run = tool_registry._REGISTRY["video_record_screen"].handler

        async def yes(**_kwargs):
            return permissions.Decision("allow")
        with patch.object(permissions, "decide", yes), patch.object(takes.video_screen_gate, "approved", self.plain_yes()):
            self.assertIn("not in the film yet", await run({"video_id": self.id, "beat_id": "mid"}, ctx))
            self.assertIn("in the shot now", await run({"video_id": self.id, "beat_id": "mid", "use": True}, ctx))
        self.assertIn("recording", self.shot()["screen"])

    async def test_an_app_in_a_film_for_phones_is_recorded_as_a_phone_unless_told(self):
        """A wide window in a tall film loses the beginnings of its lines; an app made in a chat fits a phone, and the wide film zooms."""
        asked = []

        async def approved(args, ctx):
            asked.append(args["view"])
            raise ValueError("enough")
        app = {"kind": "make", "id": "a1b2c3d4e5f6"}
        cases = ((["16:9", "9:16"], {"source": app}, {}, "phone"), (["9:16"], {"source": app}, {}, "phone"), (["16:9"], {"source": app}, {}, "wide"),
                 (["16:9", "9:16"], {"source": app}, {"view": "wide"}, "wide"), (["16:9", "9:16"], {"source": app, "view": "phone"}, {}, "phone"),
                 (["16:9", "9:16"], {"source": {"kind": "demo"}}, {}, "wide"), (["9:16"], {"source": {"kind": "demo"}}, {}, "phone"))
        for aspects, screen, args, view in cases:
            video_store.save(self.id, {**video_store.get(self.id), "aspects": aspects})
            self.save(steps=STEPS, **screen)
            with patch.object(takes.video_screen_gate, "approved", approved), patch.object(takes.rules, "plan", lambda args, **_: {**args, "seconds": 5}), self.assertRaisesRegex(ValueError, "enough"):
                await takes.by_kairos({"video_id": self.id, "beat_id": "mid", **args}, self.ctx())
            self.assertEqual(asked[-1], view, (aspects, screen, args))

    def test_the_tool_never_offers_a_drawn_copy_of_an_app(self):
        from core import tool_registry, video_tools  # noqa: F401
        for name in ("video_record_screen", "video_draw_shot"):
            self.assertIn("ever draw a copy of an app", tool_registry._REGISTRY[name].description)

    def plain_yes(self):
        async def approved(args, ctx):
            return takes.rules.plan(args, session_id=ctx.session_id)
        return approved

    async def test_a_no_records_nothing_and_the_shot_says_so(self):
        async def decide(**_kwargs):
            return permissions.Decision("deny", "refused by the owner.")
        with patch.object(permissions, "decide", decide), self.assertRaisesRegex(ValueError, "refused by the owner"):
            await takes.by_kairos({"video_id": self.id, "beat_id": "mid"}, self.ctx())
        self.assertEqual(takes.listed(self.id)[0]["state"], "refused")
        self.assertTrue(bridge._q().empty(), "the desktop app is never told")

    async def test_another_chats_film_is_not_recorded(self):
        ctx = self.ctx()
        ctx.session_id = "chat-else"
        with self.assertRaises(Exception):
            await takes.by_kairos({"video_id": self.id, "beat_id": "mid"}, ctx)
        self.assertEqual(takes.listed(self.id), [])


if __name__ == "__main__":
    unittest.main()
