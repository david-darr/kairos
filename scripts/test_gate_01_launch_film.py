"""F69 combined check 01, where Kip, a team and Studio meet: the person asks Kip privately for a launch film; Kip hands it
to Nora; Nora makes the film and hands copy and cover to two teammates; the person then changes one shot from a Studio chat
and approves the shot plan. Real stores, tools, permission gate, scheduler and review; the models are scripted.

The journey runs once (setUpModule); each test reads one claim of the check from what it left behind. An expected failure
is a step the app does not do today (results-gate-01.md): it turns red when it is repaired.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_gate_01_launch_film.py  (KAIROS_GATE_ACCEPTED=1: with the cover's switch on)"""
import asyncio
import io
import os
import socket
import sys
import unittest
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory
DATA = TestDataDirectory(prefix="kairos-gate-01-")
os.environ["JARVIS_DATA_DIR"] = DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(DATA.name, "vault"))

from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from core import (bot_assignments, custom_tabs, design_store, email_send, host_features, outbox, permissions, runs, settings, task_scheduler,
                  task_scope, tool_registry, video_plan, video_render, video_store)
from core.middleware import require_user
from core.session_manager import session_manager
from core.turn_taint import TurnTaint
from routes import video_routes
from services import agent_handoff, bot_attention, bot_departments, chat_live, front_desk, front_desk_cards, kip_jobs, outbound_calls
from services.agent_service import agent_service
from services.task_service import task_service

settings.update_settings(enabled_tab_templates=["studio"])
if os.environ.get("KAIROS_GATE_ACCEPTED"):
    host_features.FEATURES["bot_accepted_results"] = True
custom_tabs.discover()
from kairos_tabs.studio import routes as studio_routes

PRIVATE = "It is a surprise for Robin, so keep the plum notebook out of it."      # said to Kip and to nobody else
BRIEF = "Make a short launch film for the Lantern app."
COPY, COVER = "Write the opening line of the film.", "Describe the cover picture."
LINE = "A light for every path."
BEATS = [{"id": "open", "kind": "title", "bars": 2, "text": "Working title", "say": "Meet Lantern."},
         {"id": "middle", "kind": "statement", "bars": 2, "text": "It stays lit.", "say": "It stays lit."},
         {"id": "end", "kind": "end", "bars": 2, "text": "Soon", "say": "Coming soon."}]
W = SimpleNamespace(prompts=[], replies={}, scripts={}, asked=[], reached=[], cards=[], unscripted=[])


class ScriptedBrain:
    """A bot's model: the next scripted turn makes its tool calls through the real tool layer, as that bot."""
    pending_reference_taint = False

    def __init__(self, agent_id, session_id):
        self.agent_id, self.session_id = agent_id, session_id

    async def connect(self): pass

    async def disconnect(self): pass

    async def events(self, prompt, stream=True):
        who = W.names[self.agent_id]
        W.prompts.append((who, str(prompt)))
        if not W.scripts[who]:
            W.unscripted.append((who, str(prompt)[-300:]))
        steps, answer = W.scripts[who].pop(0) if W.scripts[who] else ([], "Nothing to add.")
        ctx = tool_registry.ToolContext(session_id=self.session_id, agent_id=self.agent_id, turn_taint=TurnTaint(),
                                        owner_user=task_scope.current_owner(self.agent_id))
        for key, name, args in steps:
            W.replies[key] = plain(await tool_registry.call(name, args() if callable(args) else args, ctx, tool_registry.CLAUDE))
        yield runs.text(answer)
        yield runs.result(False)


def plain(reply):
    return reply if isinstance(reply, str) else getattr(reply, "text", str(reply))


def film():
    (only,) = video_store._list()
    return only


def receipt():
    (card,) = [m for m in session_manager.get_session(W.kip_chat)["messages"] if m.get("fd_kind") == "route"]
    return card["fd_status"], (card["fd_data"] or {}).get("job")


async def settle():
    for _ in range(25):
        await asyncio.sleep(0.01)


async def run_card(who):
    card = next(t for t in task_service.list_tasks() if t.get("agent_id") == W.bots[who] and t.get("status") == "ready")
    await task_scheduler.start_run(task_service.claim_next_card(card_id=card["id"]))
    await settle()


async def reviews(count):
    for _ in range(count):
        await agent_handoff.review_pending()
        await settle()


def draw_cover():
    """Vera's picture, on the first board of the design she has just made."""
    (design,) = design_store.designs_for_chat(f"agent:{W.bots['Vera']}")
    out = io.BytesIO()
    Image.new("RGB", (32, 32), "green").save(out, "PNG")
    asset = design_store.add_asset(design["id"], out.getvalue(), "png")

    def place(draft, files):
        files[next(iter(draft["boards"]))] = f'<main><img src="{asset}"></main>'
        return None, "The cover"
    design_store.change(design["id"], place, by="Vera", tool="test")
    W.cover = {"design_id": design["id"], "asset": asset}
    return {"design_id": design["id"]}


async def journey():
    session_manager.append_message(W.kip_chat, "user", f"Have the team make a launch film for Lantern. {PRIVATE}")
    kip = tool_registry.ToolContext(session_id=W.kip_chat, agent_id=W.kip, turn_taint=TurnTaint(), assignment_run_id="kip-1",
                                    owner_user=W.me)
    route = lambda: tool_registry.call("fd_route", {"bot": "Nora", "task": BRIEF}, kip, tool_registry.CLAUDE)
    W.replies["route"] = plain(await route())
    W.replies["route again"] = plain(await route())
    agent_handoff.close_batch(W.kip, session_id=W.kip_chat)

    hand = lambda who, work, done: {"bot_ids": [W.bots[who]], "message": work, "done_when": done}
    W.scripts["Nora"] = [([("create", "video_create", {"title": "Lantern launch", "look": "nordic", "beats": BEATS}),
                           ("copy", "coordinate_bots", hand("Cole", COPY, "One line.")),
                           ("cover", "coordinate_bots", hand("Vera", COVER, "One picture."))], "Copy and cover are handed out.")]
    W.scripts["Kip"] = [([], "REVIEW: ACCEPT"), ([], "The team is on it.")]
    await run_card("Nora")
    await reviews(1)
    W.after_noras_part = receipt()

    W.scripts["Cole"] = [([], LINE)]
    W.scripts["Vera"] = [([("make cover", "design_create", {"title": "Cover", "look": "nordic", "boards": [
        {"title": "Cover", "frame": "slide"}]}), ("read cover", "design_outline", draw_cover)], "A lantern on a dark hill.")]
    W.scripts["Nora"] = [([], "REVIEW: ACCEPT")]
    await run_card("Cole")
    await reviews(1)
    W.after_copy = receipt()

    def put_in():
        W.in_noras_last_turn = receipt()
        return {"video_id": film()["id"], "ops": [{"op": "set", "id": "open", "field": "text", "value": LINE}]}
    W.scripts["Nora"] = [([], "REVIEW: ACCEPT"), (
        [("use copy", "video_edit", put_in),
         ("use cover", "video_add_image", lambda: {"video_id": film()["id"], "source": W.cover}),
         ("second round", "coordinate_bots", hand("Vera", "Make the cover darker.", "A darker picture."))], "The film is ready.")]
    await run_card("Vera")
    await reviews(1)
    await agent_handoff.wake_batches()
    await settle()
    W.after_job = film()


def setUpModule():
    W.me = bot_attention.legacy_owner()
    W.kip = front_desk.ensure()["id"]
    W.kip_chat = front_desk.main_thread_id()
    W.bots = {name: agent_service.create(name, role=role)["id"]
              for name, role in (("Nora", "Producer"), ("Cole", "Copywriter"), ("Vera", "Designer"))}
    W.names = {ident: name for name, ident in W.bots.items()} | {W.kip: "Kip"}
    W.scripts = {name: [] for name in W.names.values()}
    bot_departments.create("Launch", list(W.bots.values()), W.me)

    @asynccontextmanager
    async def no_checkpoints(*args, **kwargs):
        yield
    real_update, real_connect = front_desk_cards.update_card, socket.socket.connect

    def update(session_id, key, fields):
        W.cards.append(fields)
        return real_update(session_id, key, fields)

    def connect(sock, address):
        if isinstance(address, tuple) and address[0] not in ("127.0.0.1", "::1", "localhost"):
            W.reached.append(address)
            raise OSError("no network in this test")
        return real_connect(sock, address)

    def never(name):
        return lambda *a, **k: W.reached.append(name)
    for target, name, does in (
            (task_scheduler, "_task_brain", lambda task, session_id=None: ScriptedBrain(task["agent_id"], session_id)),
            (task_scheduler.file_checkpoints, "around_turn", no_checkpoints),
            (task_scheduler.events, "emit", None), (agent_service, "_announce", None),
            (chat_live, "current_turn", lambda session_id: {"turn_id": "kip-1"} if session_id == W.kip_chat else None),
            (permissions, "_card_open", lambda *a, **k: W.asked.append(a)),
            (front_desk_cards, "update_card", update),
            (outbox, "kick", never("outbox")), (email_send, "send", never("email")),
            (outbound_calls, "place", never("call")), (video_render, "start", never("render"))):
        patcher = patch.object(target, name, side_effect=does)
        patcher.start()
        unittest.addModuleCleanup(patcher.stop)
    patcher = patch.object(socket.socket, "connect", connect)
    patcher.start()
    unittest.addModuleCleanup(patcher.stop)
    asyncio.run(journey())


def client():
    app = FastAPI()
    app.include_router(studio_routes.router)
    app.include_router(video_routes.router)
    app.dependency_overrides[require_user] = lambda: W.me
    return TestClient(app)


class OneJob(unittest.TestCase):
    def test_every_turn_was_one_the_job_needs(self):
        self.assertEqual(W.unscripted, [], "a turn nobody planned: work or a review done twice")
        self.assertEqual({who: len(left) for who, left in W.scripts.items() if left}, {}, "a planned turn that never came")

    def test_one_root_and_each_part_a_child_of_it(self):
        nodes = {W.names[n["assignee_bot_id"]]: n for n in bot_assignments.tree()}
        self.assertEqual(sorted(nodes), ["Cole", "Nora", "Vera"], "asked twice in one turn, handed on once")
        self.assertEqual(len(bot_assignments.tree()), 3)
        root = nodes["Nora"]
        self.assertTrue(W.replies["route again"].startswith("Already handed to Nora"), W.replies["route again"])
        self.assertIsNone(root["parent_id"])
        self.assertEqual({n["root_id"] for n in nodes.values()}, {root["id"]})
        self.assertEqual([nodes[w]["parent_id"] for w in ("Cole", "Vera")], [root["id"]] * 2)
        self.assertEqual(kip_jobs.known(root["id"])["session_id"], W.kip_chat)

    def test_each_teammate_reads_its_own_part_only(self):
        read = lambda who: "\n".join(text for name, text in W.prompts if name == who)
        self.assertIn(BRIEF, read("Nora"))
        self.assertIn(COPY, read("Cole"))
        self.assertIn(COVER, read("Vera"))
        for who, foreign in (("Nora", (PRIVATE,)), ("Cole", (PRIVATE, BRIEF, COVER)), ("Vera", (PRIVATE, BRIEF, COPY, LINE))):
            for text in foreign:
                self.assertNotIn(text, read(who), f"{who} was given: {text}")
        for card in task_service.list_tasks():
            self.assertNotIn(PRIVATE, card["prompt"])

    def test_one_receipt_and_only_when_the_whole_job_is_over(self):
        self.assertEqual(W.after_noras_part, ("open", None), "copy and cover are still to come")
        self.assertEqual(W.after_copy, ("open", None), "the cover is still to come")
        self.assertEqual(W.in_noras_last_turn, ("open", None), "every part is in, and Nora is still putting them together")
        status, job = receipt()
        self.assertEqual((status, job["state"], job["steps"]), ("done", "done", {"completed": 3}))
        self.assertEqual(len([fields for fields in W.cards if "job" in (fields.get("fd_data") or {})]), 1)
        kip_jobs.sweep()
        self.assertEqual(len([fields for fields in W.cards if "job" in (fields.get("fd_data") or {})]), 1, "never a second one")


class OneFilm(unittest.TestCase):
    def test_nora_puts_the_copy_in_her_own_film_when_she_goes_on(self):
        self.assertNotIn("Not run", W.replies["use copy"])
        self.assertEqual(W.after_job["beats"][0]["text"], LINE)
        self.assertEqual((W.after_job["version"], W.after_job["chat_ids"]), (2, [f"agent:{W.bots['Nora']}"]),
                         "her second version, and no chat was added to the film")

    def test_the_person_changes_one_shot_from_a_studio_chat(self):
        before = film()
        http = client()
        edit = {"video_id": before["id"], "ops": [{"op": "set", "id": "middle", "field": "text", "value": "It never goes out."}]}

        def ask(session_id):
            ctx = tool_registry.ToolContext(session_id=session_id, is_admin=True, turn_taint=TurnTaint(), owner_user=W.me)
            return plain(asyncio.run(tool_registry.call("video_edit", edit, ctx, tool_registry.CLAUDE)))
        other = session_manager.create_session("Something else", owner_user=W.me)["id"]
        self.assertIn("cannot change that video", ask(other), "a chat the film was not opened in")
        self.assertEqual(film()["version"], before["version"])
        opened = http.post("/api/tab-studio/chat", json={"video_id": before["id"]})
        self.assertEqual(opened.status_code, 200, opened.text)
        ask(opened.json()["session_id"])
        after = film()          # film() also says there is still only one project
        self.assertEqual((after["id"], after["version"]), (before["id"], before["version"] + 1))
        shots = lambda p: {b["id"]: b for b in p["beats"]}
        self.assertEqual(shots(after)["middle"]["text"], "It never goes out.")
        self.assertEqual([shots(after)[k] for k in ("open", "end")], [shots(before)[k] for k in ("open", "end")])
        history = video_store.history(after["id"])
        self.assertEqual([h["version"] for h in history][:2], [after["version"], before["version"]])
        self.assertEqual(shots(video_store.revision(after["id"], before["version"]))["middle"]["text"], shots(before)["middle"]["text"])


class Approval(unittest.TestCase):
    def test_approving_the_shot_plan_sends_publishes_and_renders_nothing(self):
        http, p = client(), film()
        video_store.save(p["id"], {**p, "chapters": [{"id": "one", "title": "Lantern", "start": "open"}, {"id": "two", "title": "Soon", "start": "end"}]})
        video_plan.submit(p["id"], by="model")
        seen = http.get(f"/api/videos/{p['id']}/plan").json()
        self.assertEqual(seen["status"], "awaiting_approval")
        done = http.post(f"/api/videos/{p['id']}/plan/approve", json={"expected_hash": seen["current_hash"]})
        self.assertEqual((done.status_code, done.json()["status"], done.json()["decided_by"]), (200, "approved", W.me), done.text)
        self.assertEqual(W.reached, [], "no message, call, render or connection, from the first request to the approval")
        self.assertEqual(W.asked, [], "and nothing waited for a yes to do so")
        self.assertEqual(len(bot_assignments.tree()), 3, "no new work either")
        self.assertFalse(list((video_store._folder(p["id"]) / "renders").glob("*.mp4")))


class WhatTheCheckAsksBeyondThat(unittest.TestCase):
    """The cover, which waits for its switch, and a second round of work, which comes after the release (F157)."""

    @unittest.expectedFailure
    def test_nora_asks_for_a_second_round_in_the_same_job(self):
        self.assertNotIn("refused", W.replies["second round"])

    @(unittest.expectedFailure if not host_features.enabled("bot_accepted_results") else lambda test: test)
    def test_a_cover_a_teammate_made_can_go_in_the_film(self):
        """Host feature bot_accepted_results: passes while it is on, an expected failure while it is off."""
        self.assertIn("Image copied", W.replies["use cover"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
