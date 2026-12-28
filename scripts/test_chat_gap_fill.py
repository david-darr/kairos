"""2.4.0, Chat §1: a viewer whose live feed drops mid-turn fills the gap by item id when it comes back.

services/chat_live.py items() and GET /api/chat/live/items (host feature chat_gap_fill, with chat_item_ids). What these
prove, on a real server-owned turn whose model stream is scripted:

- a viewer that lost the feed in the middle of a turn, then read the snapshot and the turn's items, holds exactly what a
  viewer that never left holds: the same narration lines in order, steps, events and reply text, each item once;
- the ended segments are kept only while item ids are on, and the route answers only while chat_gap_fill is on, for
  the session's current turn;
- a stopped turn stays stopped: its items say so, and nothing after the stop is added to it.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_chat_gap_fill.py
"""
import asyncio
import os
import sys
import unittest
from contextlib import asynccontextmanager
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_data_support import TestDataDirectory
environment = TestDataDirectory("jarvis-chat-gap-fill-")
os.environ["JARVIS_DATA_DIR"] = environment.name

import httpx  # noqa: E402
from fastapi import FastAPI  # noqa: E402

from core import settings  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import chat_routes  # noqa: E402
from services import chat_live, chat_service  # noqa: E402
from feature_isolation import start_off  # noqa: E402

start_off("chat_item_ids", "chat_item_kinds", "chat_gap_fill", "chat_gap_fill_history")   # each test switches on what it is about

app = FastAPI()
app.include_router(chat_routes.router)
ENDPOINT = {"id": "local-test", "name": "Test model", "kind": "local", "model": "test"}


@asynccontextmanager
async def no_checkpoint(*args, **kwargs):
    yield


class Viewer:
    """What a chat window keeps of one turn, merged as static/js/chatStream.js merges it: packets in revision order,
    a step or event once per item id, a narration line per ended segment; then, after a drop, the snapshot and the
    turn's items fill what it lacks by id."""

    def __init__(self):
        self.revision = 0
        self.text = ""
        self.lines: dict[str, str] = {}
        self.steps: dict[str, dict] = {}
        self.events: dict[str, dict] = {}
        self.status = "processing"
        self.duplicates = 0

    def packet(self, packet: dict) -> None:
        if packet.get("type") == "started":
            self.revision = packet["run"]["revision"]
            return
        if packet.get("type") not in ("chunk", "interim", "tool_step", "tool_event", "update"):
            return
        if self.status != "processing" or packet["revision"] <= self.revision:
            return
        assert packet["revision"] == self.revision + 1, f"a gap the viewer would fill first: {packet}"
        self.revision = packet["revision"]
        item = packet.get("itemId")
        if packet["type"] == "chunk":
            self.text += packet["chunk"]
        elif packet["type"] == "interim":
            self.lines.setdefault(item, " ".join(self.text.split()))
            self.text = ""
        elif packet["type"] in ("tool_step", "tool_event"):
            held = self.steps if packet["type"] == "tool_step" else self.events
            if item in held:
                self.duplicates += 1
            held[item] = packet["value"]
        elif packet["changes"].get("status"):
            self.status = packet["changes"]["status"]

    def snapshot(self, run: dict) -> None:
        if run["revision"] <= self.revision:
            return
        self.revision, self.text, self.status = run["revision"], run["text"], run["status"]

    def fill(self, result: dict) -> None:
        if self.status != "processing" and result["run"]["status"] == "processing":
            raise AssertionError("a finished turn was reopened")
        for item in result["items"]:
            if item["kind"] == "text_end":
                self.lines.setdefault(item["itemId"], " ".join(item["text"].split()))
            else:
                (self.steps if item["kind"] == "tool_step" else self.events)[item["itemId"]] = item["value"]
        self.revision = result["revision"]
        self.text = result["run"]["text"]
        self.status = result["run"]["status"]

    def view(self) -> dict:
        order = lambda held: [held[key] for key in sorted(held, key=lambda key: int(key.rsplit(":", 1)[1]))]
        return {"lines": [line for line in order(self.lines) if line], "steps": order(self.steps),
                "events": order(self.events), "text": self.text, "status": self.status}


def drain(queue: asyncio.Queue) -> list[dict]:
    out = []
    while not queue.empty():
        out.append(queue.get_nowait())
    return out


class GapFill(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        settings.update_settings(host_features={"chat_item_ids": True, "chat_gap_fill": True})
        self.session_id = session_manager.create_session()["id"]
        self.gates = [asyncio.Event() for _ in range(3)]
        self.patches = [patch.object(chat_service, "_resolve_endpoint", return_value=ENDPOINT),
                        patch.object(chat_service, "close_session_brain", AsyncMock()),
                        patch.object(chat_service.file_checkpoints, "around_turn", no_checkpoint),
                        patch.object(chat_live, "_mobile_packet", lambda packet: None),
                        patch.object(chat_service, "stream_message", self.stream)]
        for patcher in self.patches:
            patcher.start()
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")

    async def asyncTearDown(self):
        for gate in self.gates:
            gate.set()
        await chat_live.shutdown()
        await self.client.aclose()
        for patcher in self.patches:
            patcher.stop()
        chat_live._runs.clear()
        chat_live._past.clear()
        chat_live._subscribers.clear()
        chat_live._ticker = None
        chat_service._busy.clear()
        settings.update_settings(host_features={})

    async def stream(self, *args, **kwargs):
        """A turn with narration, steps and events, paused at three points so a viewer can leave and come back."""
        yield "Reading the  page first."
        yield {"tool_step": {"phase": "started", "id": "a", "name": "Read", "at": 1}}
        await self.gates[0].wait()
        yield {"tool_step": {"phase": "finished", "id": "a", "name": "Read", "ok": True, "at": 2}}
        yield {"type": "interim"}
        yield "Now the header."
        yield {"tool_event": {"kind": "write", "path": "index.html"}}
        yield {"type": "interim"}
        yield {"type": "interim"}
        yield {"tool_step": {"phase": "started", "id": "b", "name": "Check", "at": 3}}
        await self.gates[1].wait()
        yield {"tool_step": {"phase": "finished", "id": "b", "name": "Check", "ok": True, "at": 4}}
        yield "Updated the header."
        await self.gates[2].wait()
        yield " Two files changed."

    async def wait_for(self, condition):
        for _ in range(200):
            if condition():
                return
            await asyncio.sleep(0.01)
        self.fail(f"the turn did not get there: {chat_live.snapshot()}")

    def live(self) -> dict:
        return chat_live.snapshot()["runs"][self.session_id]

    async def start(self) -> str:
        result = await self.client.post("/api/chat/live", json={"session_id": self.session_id, "message": "Fix the header"})
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()["turn_id"]

    async def items(self, turn_id: str) -> httpx.Response:
        return await self.client.get("/api/chat/live/items", params={"session_id": self.session_id, "turn_id": turn_id})

    async def test_a_viewer_that_dropped_mid_turn_ends_up_with_what_a_watching_viewer_has(self):
        watching, _ = chat_live.subscribe()
        dropping, _ = chat_live.subscribe()
        kept, left = Viewer(), Viewer()
        turn = await self.start()
        await self.wait_for(lambda: len(self.live()["toolSteps"]) == 1)
        for packet in drain(dropping):
            left.packet(packet)
        chat_live.unsubscribe(dropping)                    # the window loses its connection mid-turn
        self.gates[0].set()
        await self.wait_for(lambda: len(self.live()["toolSteps"]) == 3)
        back, initial = chat_live.subscribe()              # and comes back: the feed opens with a snapshot
        left.snapshot(initial["runs"][self.session_id])
        filled = await self.items(turn)
        self.assertEqual(filled.status_code, 200, filled.text)
        left.fill(filled.json())
        self.gates[1].set()
        self.gates[2].set()
        await self.wait_for(lambda: self.live()["status"] == "done")
        for packet in drain(back):
            left.packet(packet)
        for packet in drain(watching):
            kept.packet(packet)
        self.assertEqual(left.view(), kept.view())
        self.assertEqual(kept.view()["lines"], ["Reading the page first.", "Now the header."])
        self.assertEqual(kept.view()["text"], "Updated the header. Two files changed.")
        self.assertEqual([step["phase"] for step in kept.view()["steps"]], ["started", "finished", "started", "finished"])
        self.assertEqual((left.duplicates, kept.duplicates), (0, 0))
        ids = [item["itemId"] for item in filled.json()["items"]]
        self.assertEqual(len(ids), len(set(ids)), "each item once")
        self.assertEqual(ids, [f"{turn}:text:0", f"{turn}:text:1", f"{turn}:text:2",
                               f"{turn}:step:0", f"{turn}:step:1", f"{turn}:step:2", f"{turn}:event:0"])

    async def test_the_items_carry_the_ids_the_packets_carried(self):
        viewer, _ = chat_live.subscribe()
        turn = await self.start()
        for gate in self.gates:
            gate.set()
        await self.wait_for(lambda: self.live()["status"] == "done")
        sent = {packet["itemId"] for packet in drain(viewer) if packet.get("kind") in ("text_end", "tool_step", "tool_event")}
        listed = {item["itemId"] for item in (await self.items(turn)).json()["items"]}
        self.assertEqual(sent, listed)

    async def test_a_stopped_turn_stays_stopped(self):
        viewer = Viewer()
        queue, _ = chat_live.subscribe()
        turn = await self.start()
        await self.wait_for(lambda: len(self.live()["toolSteps"]) == 1)
        for packet in drain(queue):
            viewer.packet(packet)
        chat_live.unsubscribe(queue)
        stopped = await self.client.post("/api/chat/live/stop", json={"session_id": self.session_id, "turn_id": turn})
        self.assertEqual(stopped.json(), {"stopping": True})
        await self.wait_for(lambda: self.live()["status"] == "stopped")
        for gate in self.gates:
            gate.set()
        await asyncio.sleep(0.05)
        result = (await self.items(turn)).json()
        self.assertEqual(result["run"]["status"], "stopped")
        viewer.fill(result)
        self.assertEqual(viewer.view()["status"], "stopped")
        self.assertEqual(viewer.view()["text"], "Reading the  page first.")
        self.assertEqual(len(viewer.view()["steps"]), 1, "nothing after the stop")
        # A late packet for the stopped turn changes nothing for a viewer that holds it as stopped.
        viewer.packet({"type": "chunk", "revision": result["revision"] + 1, "chunk": " more", "itemId": f"{turn}:text:0"})
        self.assertEqual(viewer.view()["text"], "Reading the  page first.")
        # And a fill can never turn a finished turn back into a running one.
        with self.assertRaises(AssertionError):
            viewer.fill({**result, "run": {**result["run"], "status": "processing"}})

    async def test_the_route_answers_only_for_the_current_turn_and_only_while_on(self):
        turn = await self.start()
        await self.wait_for(lambda: len(self.live()["toolSteps"]) == 1)
        self.assertEqual((await self.items("another-turn")).status_code, 404)
        missing = await self.client.get("/api/chat/live/items", params={"session_id": "no-such-chat", "turn_id": turn})
        self.assertEqual(missing.status_code, 404)
        settings.update_settings(host_features={"chat_item_ids": True})
        self.assertEqual((await self.items(turn)).status_code, 404, "chat_gap_fill off: no route")
        settings.update_settings(host_features={"chat_item_ids": True, "chat_gap_fill": True})
        self.assertEqual((await self.items(turn)).status_code, 200)

    async def test_without_item_ids_nothing_is_kept(self):
        settings.update_settings(host_features={"chat_gap_fill": True})
        turn = await self.start()
        for gate in self.gates:
            gate.set()
        await self.wait_for(lambda: self.live()["status"] == "done")
        self.assertNotIn("_ended", chat_live._runs[self.session_id])
        self.assertIsNone(chat_live.items(self.session_id, turn))
        self.assertEqual((await self.items(turn)).status_code, 404)


class EarlierTurns(GapFill):
    """chat_gap_fill_history: a turn that already ended is filled from its saved reply, settled, never reopened."""

    def finished(self, status="done"):
        session_manager.append_message(self.session_id, "user", "Fix the header")
        session_manager.append_message(self.session_id, "assistant", "Updated the header. Two files changed.",
                                       extra={"run_id": "run-old", "work": {"steps": [
                                           {"name": "Read", "kind": "read", "target": "index.html", "ok": True}],
                                           "more": 0}})
        chat_live._remember_turn(self.session_id, {"_items": True, "runId": "run-old", "turnId": "turn-old",
                                                   "status": status})

    async def test_an_earlier_turn_is_filled_from_its_saved_reply(self):
        settings.update_settings(host_features={"chat_item_ids": True, "chat_gap_fill": True,
                                                "chat_gap_fill_history": True})
        self.finished()
        await self.start()                                   # a newer turn is now the current one
        result = await self.items("turn-old")
        self.assertEqual(result.status_code, 200, result.text)
        body = result.json()
        self.assertTrue(body["settled"])
        self.assertEqual(body["status"], "done")
        self.assertEqual(body["text"], "Updated the header. Two files changed.")
        self.assertEqual([item["itemId"] for item in body["items"]], ["turn-old:text:0", "turn-old:step:0"])
        self.assertEqual(body["items"][1]["value"]["target"], "index.html")

    async def test_a_stopped_earlier_turn_stays_stopped(self):
        settings.update_settings(host_features={"chat_item_ids": True, "chat_gap_fill": True,
                                                "chat_gap_fill_history": True})
        self.finished("stopped")
        body = (await self.items("turn-old")).json()
        self.assertEqual(body["status"], "stopped")
        self.assertTrue(body["settled"])

    async def test_off_earlier_turns_are_not_found(self):
        self.finished()
        self.assertEqual((await self.items("turn-old")).status_code, 404, "chat_gap_fill_history off")

    async def test_another_chat_cannot_read_it(self):
        settings.update_settings(host_features={"chat_item_ids": True, "chat_gap_fill": True,
                                                "chat_gap_fill_history": True})
        self.finished()
        other = session_manager.create_session()["id"]
        self.assertIsNone(chat_live.items(other, "turn-old"), "the turn belongs to its own chat")

    async def test_only_the_last_twenty_turns_are_kept(self):
        for number in range(25):
            chat_live._remember_turn(self.session_id, {"_items": True, "runId": f"r{number}", "turnId": f"t{number}",
                                                       "status": "done"})
        self.assertEqual(len(chat_live._past[self.session_id]), 20)
        self.assertNotIn("t0", chat_live._past[self.session_id])


if __name__ == "__main__":
    unittest.main(verbosity=2)
