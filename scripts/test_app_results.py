"""What a connected app returns stays in the chat as it was, the same for every kind of model, and an app's own page asks
through the one permission gate (F227: core/app_results.py, core/app_media.py, core/app_views.py, core/claude_app_results.py,
routes/app_result_routes.py, the Higgsfield add-on). A made-up app server on this computer; its web addresses are answered
by a stand-in network, so nothing leaves it. No model runs.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_app_results.py
"""
import asyncio
import base64
import copy
import json
import os
import shutil
import sys
import tempfile
import time
import unittest
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))
from scripts.tab_test_support import TemporaryDirectory  # noqa: E402

_DATA = TemporaryDirectory(prefix="kairos-app-results-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

import httpcore2  # noqa: E402
import httpx  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from scripts.fixtures import made_up_app_server as made_up_app  # noqa: E402
from core import app_media, app_results, app_views, chat_files, connector_modes, host_features, integrations, mcp_bridge, mcp_client  # noqa: E402
from core import permissions, runs, settings, tool_registry, turn_apps  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from routes import app_result_routes, chat_routes, session_routes  # noqa: E402
from services import bot_chat_service, chat_live, chat_service  # noqa: E402

LOG = str(Path(_DATA.name) / "asked.log")
KEY = "made-up-key-77112"
ENDPOINT = {"id": "local-test", "name": "Test model", "kind": "local", "model": "test"}
FETCHED = []        # every address the stand-in network was asked to connect to


def switch(results=True, pages=True, paid=False):
    """`paid`: the question with the price (core/app_spend.py), which looks at the app's balance first; its own tests are test_app_spend.py."""
    settings.update_settings(host_features={"chat_app_results": results, "chat_app_pages": pages, "connector_paid_calls": paid})


def answer(status, body=b"", **headers):
    head = "".join(f"{key.replace('_', '-')}: {value}\r\n" for key, value in {"content-length": len(body), **headers}.items())
    return f"HTTP/1.1 {status} X\r\n{head}\r\n".encode() + body


MP4 = b"\0\0\0\x18ftypisom" + b"\0" * 60
SITE = {"/clip.mp4": answer(200, MP4, content_type="video/mp4"), "/v/9": answer(200, MP4, content_type="video/mp4"),
        "/in-words.png": answer(200, made_up_app.png(), content_type="image/png"), "/gone.png": answer(403),
        "/hop.png": answer(302, location="https://inside.example/secret.png"), "/page.png": answer(200, b"<html>" + b"x" * 90, content_type="image/png"),
        "/huge.png": answer(200, made_up_app.png() + b"\0" * 5000, content_type="image/png")}


class Line(httpcore2.AsyncNetworkStream):
    """One connection of the stand-in network: reads the request, answers from SITE."""
    def __init__(self):
        self.asked, self.out = b"", None

    async def write(self, buffer, timeout=None):
        self.asked += buffer

    async def read(self, max_bytes, timeout=None):
        if self.out is None:
            FETCHED.append(self.asked.decode("latin-1"))
            self.out = SITE.get(self.asked.split(b" ")[1].decode().split("?")[0], answer(404))
        piece, self.out = self.out[:max_bytes], self.out[max_bytes:]
        return piece

    async def aclose(self):
        pass

    async def start_tls(self, ssl_context, server_hostname=None, timeout=None):
        return self

    def get_extra_info(self, info):
        return None


class Network(httpcore2.AsyncNetworkBackend):
    async def connect_tcp(self, host, port, timeout=None, local_address=None, socket_options=None):
        return Line()

    async def sleep(self, seconds):
        await asyncio.sleep(0)


async def resolver(host, port):
    found = {"media.example": "93.184.216.34", "inside.example": "10.0.0.5"}.get(host)
    return [(0, 0, 0, "", (found, port))] if found else []


@asynccontextmanager
async def no_checkpoint(*args, **kwargs):
    yield


def ctx_of(session_id, **more):
    return tool_registry.ToolContext(session_id=session_id, is_admin=True, turn_taint=TurnTaint(session_id=session_id), **more)


class Base(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        switch()
        FETCHED.clear()
        Path(LOG).write_text("", encoding="utf-8")
        if os.path.exists(integrations.integrations_file()):
            os.remove(integrations.integrations_file())
        item = integrations.create_mcp_server("Made up", "stdio", command=sys.executable, args=[str(ROOT / "scripts/fixtures/made_up_app_server.py")])
        self._env(item["id"])
        self.item = item["id"]
        await mcp_client.check(self.item)
        integrations.accept_tools(self.item, [one["name"] for one in made_up_app.TOOLS])
        self.sid = session_manager.create_session()["id"]
        self.patches = [patch.object(app_media, "RESOLVER", resolver), patch.object(app_media, "NETWORK", Network()),
                        patch.object(chat_service, "_resolve_endpoint", return_value=ENDPOINT),
                        patch.object(chat_service, "close_session_brain", AsyncMock()),
                        patch.object(chat_service.file_checkpoints, "around_turn", no_checkpoint)]
        for one in self.patches:
            one.start()
        self.app = FastAPI()
        for one in (app_result_routes, session_routes, chat_routes):
            self.app.include_router(one.router)
        self.app.dependency_overrides[require_user] = lambda: "local"
        self.http = httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test", timeout=60)

    def _env(self, item_id):
        from core.secret_storage import encrypt
        data = integrations._load()
        data[item_id]["env_encrypted"] = {"MADE_UP_LOG": encrypt(LOG), "MADE_UP_KEY": encrypt(KEY)}
        integrations.write_json_atomic(integrations.integrations_file(), data)

    async def asyncTearDown(self):
        await self.settled()
        await chat_live.shutdown()
        await self.http.aclose()
        for one in self.patches:
            one.stop()
        chat_live._runs.clear(), chat_live._subscribers.clear(), chat_service._busy.clear(), permissions._channels.clear()
        chat_live._ticker = None

    async def settled(self):
        for _ in range(400):
            if not app_results._TASKS:
                return
            await asyncio.sleep(0.02)
        self.fail("an app result never settled")

    async def turn(self, steps, wait=True, references=()):
        """A whole chat turn whose model makes `steps`: an async generator function of events."""
        class Brain:
            is_admin = True

            async def events(self, prompt):
                async for one in steps():
                    yield one
                yield runs.text("Here you are.")
                yield runs.result(True)

            async def cancel(self):
                return NS(confirmed=True, how="test")
        with patch.object(chat_service, "_get_brain", AsyncMock(return_value=(Brain(), False))):
            chat_live.start(self.sid, "Make two shots", [], True, "", [dict(one) for one in references], by_hand=True, person_here=True)
            await asyncio.wait_for(chat_live._tasks[self.sid], 60)
            if wait:
                await self.settled()

    async def bridge(self, tool, args, **more):
        """One call as an API or local model's, or Codex's, goes."""
        found, _ = await mcp_bridge.discover([self.item])
        name = f"mcp__Made_up__{tool}"
        return await mcp_bridge.call_tool(name, args, found[name], [self.item], ctx_of(self.sid, **more))

    def calling(self, tool, args, shown=None, outputs=None, **more):
        async def steps():
            name, given = shown or (f"mcp__Made_up__{tool}", args)
            yield runs.tool_started("c1", name, given)
            task = asyncio.ensure_future(self.bridge(tool, args, **more))
            await self.allow(task)
            (outputs if outputs is not None else []).append(task.result())
            yield runs.tool_finished("c1", True, task.result())
        return steps

    async def allow(self, task, choice="once"):
        """Answer what the gate asks while `task` runs."""
        while not task.done():
            for request in list(permissions._pending.values()):
                if not request.answer.done():
                    self.asked = request
                    permissions.answer(request.id, choice, "local")
            await asyncio.sleep(0.01)

    def saved(self):
        return session_manager.get_session(self.sid)["messages"][-1]

    def requests(self, method):
        return [row for row in map(json.loads, Path(LOG).read_text(encoding="utf-8").splitlines()) if row.get("method") == method]


class EveryModel(Base):
    async def test_a_bridge_call_leaves_the_whole_result_on_the_reply(self):
        outputs, seen = [], []
        queue, _ = chat_live.subscribe()
        await self.turn(self.calling("make", {"kind": "all"}, outputs=outputs))
        while not queue.empty():
            packet = queue.get_nowait()
            if packet["type"] == "app_result":
                seen.append(packet["value"])
        message = self.saved()
        record, = message["app_results"]
        self.assertEqual((record["state"], record["app"]["name"], record["action"], record["tool"]), ("done", "Made up", "Used make", "mcp__Made_up__make"))
        self.assertEqual(record["at"], message["connectors"][0]["at"])          # a screen finds its step and chip by it
        self.assertEqual([(m["kind"], m["state"]) for m in record["media"]], [("image", "ready"), ("audio", "ready"), ("file", "ready"), ("video", "ready")])
        self.assertEqual([m["name"] for m in record["media"]], ["Picture.png", "Sound.wav", "notes.csv", "clip.mp4"])
        self.assertEqual(record["links"], [{"title": "Open in Made up", "url": "https://made-up.example/shots/7", "host": "made-up.example"}])
        self.assertEqual(record["text"], "Two shots are ready.")
        self.assertEqual(record["data"], {"shots": 2, "secret": "[hidden]"})     # never a connection's own key
        self.assertEqual(record["view"], {"state": "ready", "border": True, "domains": ["*.cdn.example", "api.made-up.example", "live.made-up.example"], "can_call": True})
        self.assertNotIn(KEY, json.dumps(message))
        self.assertIsNone(record["progress"])
        self.assertEqual(seen[0]["state"], "running")
        self.assertTrue(any((one["progress"] or {}).get("message") == "Half way" for one in seen))
        self.assertEqual({one["id"] for one in seen}, {record["id"]})
        # The model reads what it always read.
        self.assertIn("Two shots are ready.\n[image content not shown]", outputs[0])
        # The files are the chat's own, and open as such; the private side is neither listed nor served.
        listed = chat_files.list_for_session(self.sid)
        self.assertEqual(sorted(entry["name"] for entry in listed), ["Picture.png", "Sound.wav", "clip.mp4", "notes.csv"])
        self.assertEqual({entry["origin"] for entry in listed}, {"generated"})
        shown = await self.http.get("/api/chat/artifacts/content", params={"session_id": self.sid, "url": record["media"][3]["url"]})
        self.assertEqual((shown.status_code, shown.content, shown.headers["content-type"]), (200, MP4, "video/mp4"))
        hidden, = [entry for entry in session_manager.get_session(self.sid)["chat_files"] if entry["origin"] == "app_view"]
        self.assertEqual((await self.http.get("/api/chat/artifacts/content", params={"session_id": self.sid, "url": f"/chat-files/{hidden['id']}"})).status_code, 404)
        # Fetched once, with nothing of ours.
        self.assertEqual(len(FETCHED), 1)
        self.assertNotRegex(FETCHED[0].lower(), r"cookie:|authorization:|referer:")

    async def test_the_record_belongs_to_codex_s_shell_step_and_to_the_search_bridge_s(self):
        for shown in (("shell", {"command": "kairos_tool_call --name mcp__Made_up__make --args_json '{\"kind\":\"one\"}'"}),
                      ("mcp__hive_mind__kairos_tool_call", {"name": "mcp__Made_up__make", "arguments": {"kind": "one"}}),
                      ("kairos_tool_call", {"name": "mcp__Made_up__make", "arguments": {"kind": "one"}})):
            await self.turn(self.calling("make", {"kind": "one"}, shown=shown))
            message = self.saved()
            self.assertEqual([message["app_results"][0]["at"]], [chip["at"] for chip in message["connectors"]], shown[0])

    async def test_two_calls_at_once_each_keep_their_own_step(self):
        async def steps():
            yield runs.tool_started("a", "mcp__Made_up__make", {"kind": "a"})
            yield runs.tool_started("b", "mcp__Made_up__make", {"kind": "b"})
            both = asyncio.gather(self.bridge("make", {"kind": "a"}), self.bridge("make", {"kind": "b"}))
            await self.allow(both)
            yield runs.tool_finished("a", True, ""); yield runs.tool_finished("b", True, "")
        await self.turn(steps)
        message = self.saved()
        self.assertEqual([one["at"] for one in message["app_results"]], [chip["at"] for chip in message["connectors"]])
        self.assertEqual(len({one["at"] for one in message["app_results"]}), 2)

    async def test_a_refused_call_leaves_nothing_and_an_unanswered_one_says_so(self):
        async def refused():
            yield runs.tool_started("c1", "mcp__Made_up__make", {})
            task = asyncio.ensure_future(self.bridge("make", {}))
            await self.allow(task, "reject")
            self.assertIn("Not run", task.result())
            yield runs.tool_finished("c1", False, task.result())
        await self.turn(refused)
        self.assertNotIn("app_results", self.saved())
        self.assertEqual(self.requests("tools/call"), [])
        await self.turn(self.calling("quit", {}))
        self.assertEqual(self.saved()["app_results"][0]["state"], "uncertain")
        await self.turn(self.calling("make", {"kind": "error"}))
        self.assertEqual(self.saved()["app_results"][0]["state"], "failed")

    async def test_off_changes_nothing(self):
        switch(False, True)      # the pages alone do nothing either
        before = len(self.requests("initialize"))
        outputs = []
        await self.turn(self.calling("make", {"kind": "all"}, outputs=outputs))
        self.assertNotIn("app_results", self.saved())
        self.assertEqual((FETCHED, chat_files.list_for_session(self.sid)), ([], []))
        self.assertNotIn("extensions", json.dumps(self.requests("initialize")[before:]))
        self.assertNotIn("progressToken", json.dumps(self.requests("tools/call")))
        found, _ = await mcp_bridge.discover([self.item])
        self.assertIn("mcp__Made_up__app_save", found)      # as before this feature
        self.assertEqual((await self.http.get(f"/api/app-results/{self.sid}/ar_{'0' * 32}/view")).status_code, 404)

    async def test_results_without_pages(self):
        switch(True, False)
        await self.turn(self.calling("make", {"kind": "one"}))
        record, = self.saved()["app_results"]
        self.assertEqual((record["state"], record["view"]), ("done", None))
        self.assertNotIn("extensions", json.dumps(self.requests("initialize")[-1]))
        self.assertEqual(self.requests("resources/read"), [])
        self.assertEqual((await self.http.get(f"/api/app-results/{self.sid}/{record['id']}")).json(), record)
        self.assertEqual((await self.http.get(f"/api/app-results/{self.sid}/{record['id']}/frame")).status_code, 404)

    async def test_a_helper_and_a_run_without_a_chat_are_not_recorded(self):
        await self.turn(self.calling("list_shots", {}, helper=True))
        self.assertNotIn("app_results", self.saved())

    async def test_a_page_only_tool_is_not_offered_to_a_model(self):
        found, _ = await mcp_bridge.discover([self.item])
        self.assertEqual(sorted(name.split("__")[-1] for name in found), ["balance", "estimate_shot_cost", "generate_shot", "get_job_status", "get_upload", "job_status", "list_shots", "make", "model_only", "quit", "share_shot"])
        self.assertIn(app_views.EXTENSION, json.dumps(self.requests("initialize")))


class Claude(Base):
    """Claude Code's own calls, from the messages its program sends (shapes measured with 2.1.310)."""
    def brain(self, home=None):
        from core.brain import Brain
        brain = Brain(session_id=self.sid, is_admin=True, integration_ids=[self.item])
        brain._client = NS(get_mcp_status=AsyncMock(return_value={"mcpServers": [
            {"name": "Made up", "tools": [{"name": "make", "_meta": made_up_app.TOOLS[0]["_meta"]}]},
            {"name": "claude.ai Far", "tools": [{"name": "show", "_meta": made_up_app.TOOLS[0]["_meta"]}]}]}),
            _query=NS(_send_control_request=AsyncMock(return_value={"contents": [
                {"uri": made_up_app.CARD, "mimeType": app_views.MIME, "text": "<p>far</p>"}]})))
        return brain

    def messages(self, brain, name, arguments, content, whole, is_error=False, before_result=None):
        from claude_agent_sdk import AssistantMessage, ResultMessage, ToolResultBlock, ToolUseBlock
        from claude_agent_sdk.types import UserMessage

        async def stream():
            yield AssistantMessage(content=[ToolUseBlock(id="t1", name=name, input=arguments)], model="m", session_id="83e3d82a-1964-44a6-9baa-9e29b61cf63a")
            if before_result:
                await before_result()
            yield UserMessage(content=[ToolResultBlock(tool_use_id="t1", content=content, is_error=is_error)], tool_use_result=whole)
            yield ResultMessage(subtype="success", duration_ms=1, duration_api_ms=1, is_error=False, num_turns=1, session_id="83e3d82a-1964-44a6-9baa-9e29b61cf63a", result="")

        async def steps():
            async for one in brain._message_events(stream().__aiter__()):
                if one.kind is not runs.EventKind.RESULT:
                    yield one
        return steps

    async def test_the_same_record_from_claude_code_s_own_call(self):
        home = Path(tempfile.mkdtemp(dir=_DATA.name))
        kept = home / "projects" / "C--x" / "83e3d82a-1964-44a6-9baa-9e29b61cf63a" / "tool-results"
        kept.mkdir(parents=True)
        (kept / "a.png").write_bytes(made_up_app.png(20))
        (kept / "b.wav").write_bytes(made_up_app.WAV)
        (home / "other.png").write_bytes(made_up_app.png(30))
        structured = {"shots": 2, "secret": KEY}
        content = [{"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": made_up_app.b64(made_up_app.png(4))}},
                   {"type": "text", "text": f"[Image: source: {kept / 'a.png'}]"},
                   {"type": "text", "text": f"[Audio from Made up] Binary content (audio/wav, 44 bytes) saved to {kept / 'b.wav'}"},
                   {"type": "text", "text": f"[Resource from Made up at x] Binary content (image/png, 9 bytes) saved to {home / 'other.png'}"},
                   {"type": "text", "text": f"[Resource from Made up at x] Binary content (image/png, 9 bytes) saved to {kept / '..' / '..' / '..' / '..' / 'other.png'}"},
                   {"type": "text", "text": "[Resource link: clip.mp4] https://media.example/clip.mp4"},
                   {"type": "text", "text": json.dumps(structured)}]
        whole = {"content": content, "structuredContent": structured, "_meta": {"made-up/only-page": "META"},
                 "resourceLinks": [{"uri": "https://media.example/clip.mp4", "name": "clip.mp4", "mimeType": "video/mp4"}]}
        brain = self.brain()
        with patch("core.cli_env.claude_dir", return_value=str(home)):
            await self.turn(self.messages(brain, "mcp__Made_up__make", {"kind": "all"}, content, whole))
        message = self.saved()
        record, = message["app_results"]
        self.assertEqual([(m["name"], m["state"], m["size"]) for m in record["media"]],
                         [("Picture.png", "ready", len(made_up_app.png(20))), ("Sound.wav", "ready", len(made_up_app.WAV)), ("clip.mp4", "ready", len(MP4))])
        self.assertEqual([(m.get("width"), m.get("height")) for m in record["media"]], [(20, 20), (None, None), (None, None)])
        self.assertEqual((record["text"], record["data"]), ("", {"shots": 2, "secret": "[hidden]"}))
        self.assertEqual(record["view"]["state"], "ready")
        self.assertTrue(record["view"]["can_call"])
        self.assertEqual(record["at"], message["connectors"][0]["at"])
        self.assertEqual(app_results.bundle(self.sid, record["id"])["result"]["_meta"], {"made-up/only-page": "META"})

    async def test_a_claude_ai_connector_s_page_is_shown_and_cannot_call(self):
        await self.turn(self.messages(self.brain(), "mcp__claude_ai_Far__show", {}, "Fine", {"content": [{"type": "text", "text": "Fine"}]}))
        record, = self.saved()["app_results"]
        self.assertEqual((record["text"], record["app"]["kind"], record["view"]["state"], record["view"]["can_call"]), ("Fine", "claude_ai", "ready", False))

    async def test_an_error_a_refusal_and_kairos_s_own_tools(self):
        await self.turn(self.messages(self.brain(), "mcp__Made_up__make", {}, "Error: no credits", "Error: no credits", True))
        self.assertEqual([(r["state"], r["text"]) for r in self.saved()["app_results"]], [("failed", "Error: no credits")])
        brain = self.brain()

        async def refuse():
            task = asyncio.ensure_future(brain._permission("mcp__Made_up__make", {}, NS(tool_use_id="t1", suggestions=[])))
            await self.allow(task, "reject")
        await self.turn(self.messages(brain, "mcp__Made_up__make", {}, "Refused", None, True, refuse))
        self.assertNotIn("app_results", self.saved())
        await self.turn(self.messages(self.brain(), "mcp__hive_mind__search_notes", {}, "x", {"content": []}))
        self.assertNotIn("app_results", self.saved())

    async def test_claude_code_is_told_only_while_pages_are_on(self):
        for on in (True, False):
            switch(True, on)
            self.assertEqual(self.brain()._options().env.get("CLAUDE_CODE_MCP_APPS_HOST"), "1" if on else None)


class Files(Base):
    async def test_what_is_refused_and_why(self):
        files = lambda: {path for path in app_media.folder().rglob("*") if path.suffix != ".json" and path.is_file()}
        before = files()
        with patch.dict(app_media.LIMITS, {"image": 3000}):
            await self.turn(self.calling("make", {"kind": "bad"}))
        record, = self.saved()["app_results"]
        self.assertEqual([(m["state"], m.get("reason")) for m in record["media"]], [
            ("refused", "wrong_type"), ("refused", "private_address"), ("refused", "private_address"), ("refused", "private_address"),
            ("failed", "expired"), ("refused", "too_large"), ("refused", "wrong_type")])
        self.assertFalse(any("url" in m or m["id"] for m in record["media"]))
        self.assertEqual([one["url"] for one in record["links"]], ["http://media.example/plain.png"])      # not https: a link, never fetched
        self.assertEqual(files(), before)

    async def test_addresses_in_data_and_words(self):
        await self.turn(self.calling("make", {"kind": "links"}))
        record, = self.saved()["app_results"]
        self.assertEqual([(m["kind"], m["state"]) for m in record["media"]], [("video", "ready"), ("image", "ready")])
        self.assertFalse(any("not-this" in asked for asked in FETCHED))
        # Mail: a picture in a message tells its sender it was read. Only files handed over as files.
        with patch.object(app_results, "_MAIL", frozenset({record["app"]["product"]})):
            FETCHED.clear()
            await self.turn(self.calling("make", {"kind": "links"}))
        self.assertEqual((self.saved()["app_results"][0]["media"], FETCHED), ([], []))

    async def test_large_data_stays_whole_beside_the_record(self):
        await self.turn(self.calling("make", {"kind": "large"}))
        record, = self.saved()["app_results"]
        self.assertIsNone(record["data"])
        self.assertGreater(record["data_size"], app_results.DATA_BYTES)
        got = await self.http.get(f"/api/app-results/{self.sid}/{record['id']}/data")
        self.assertEqual(len(got.json()["data"]["rows"]), 1000)

    async def test_a_huge_answer_does_not_hold_up_everything_else(self):
        gaps, over = [], False

        async def ticks():
            before = time.perf_counter()
            while not over:
                await asyncio.sleep(0.01)
                now = time.perf_counter()
                gaps.append(now - before)
                before = now
        # Reading 10 MB of one answer is the protocol library's work, switched on or off: what Kairos adds to it is asked here.
        worst, took = [], []
        for on in (False, True):
            settings.update_settings(host_features={"chat_app_results": on, "chat_app_pages": on, "connector_paid_calls": on})
            gaps, over, began = [], False, time.perf_counter()
            clock = asyncio.ensure_future(ticks())
            await self.turn(self.calling("make", {"kind": "huge"}))
            await self.settled()
            over = True
            await clock
            worst.append(max(gaps))
            took.append(time.perf_counter() - began)
        print(f"a huge answer: longest stop {worst[0]:.2f} s off, {worst[1]:.2f} s on; whole turn {took[0]:.1f} s off, {took[1]:.1f} s on")
        self.assertLess(worst[1], worst[0] + 0.5)
        self.assertLess(took[1], took[0] + 5)
        record, = self.saved()["app_results"]
        self.assertEqual((record["state"], record["data"], record["text"]), ("done", None, "Huge"))
        self.assertGreater(record["data_size"], app_results.DATA_BYTES)

    async def test_a_file_that_lands_after_the_reply_changes_the_saved_reply(self):
        gate = asyncio.Event()
        real = app_media.fetch

        async def slow(*args):
            await gate.wait()
            return await real(*args)
        queue, _ = chat_live.subscribe()
        with patch.object(app_media, "fetch", slow):
            await self.turn(self.calling("make", {"kind": "links"}), wait=False)
            self.assertEqual({m["state"] for m in self.saved()["app_results"][0]["media"]}, {"fetching"})
            self.assertEqual({m["state"] for m in app_results.shown(self.saved())["app_results"][0]["media"]}, {"fetching"})
            gate.set()
            await self.settled()
        self.assertEqual({m["state"] for m in self.saved()["app_results"][0]["media"]}, {"ready"})
        kinds = []
        while not queue.empty():
            kinds.append(queue.get_nowait())
        last = [p for p in kinds if p["type"] == "app_result_saved"][-1]
        self.assertEqual((last["sessionId"], last["value"]), (self.sid, self.saved()["app_results"][0]))

    async def test_opened_copied_exported_restored_and_deleted(self):
        await self.turn(self.calling("make", {"kind": "all"}))
        opened = (await self.http.get(f"/api/sessions/{self.sid}")).json()
        record = opened["messages"][-1]["app_results"][0]
        copied = session_manager.fork_session(self.sid, len(opened["messages"]) - 1)["id"]
        self.assertEqual(session_manager.get_session(copied)["messages"][-1]["app_results"], [record])
        content = lambda sid: self.http.get("/api/chat/artifacts/content", params={"session_id": sid, "url": record["media"][0]["url"]})
        self.assertEqual((await content(copied)).status_code, 200)
        self.assertEqual((await self.http.get(f"/api/app-results/{copied}/{record['id']}/frame")).status_code, 200)
        self.assertEqual(app_results.words(opened["messages"][-1]), ["Made up: Used make [Picture.png, Sound.wav, notes.csv, clip.mp4]"])
        # Restored on another computer: the saved folder is not there, the account's own is.
        session = session_manager.get_session(copied)
        for entry in session["chat_files"]:
            entry["root"] = str(Path(_DATA.name) / "elsewhere")
        store.save_session(session, rebuild_messages_from=store.MESSAGES_UNCHANGED)
        self.assertEqual((await content(copied)).status_code, 200)
        self.assertIsNotNone(app_results.bundle(copied, record["id"]))
        # A copy cut off mid-way says the file did not come.
        cut = copy.deepcopy(opened["messages"][-1])
        cut["app_results"][0]["media"][0].update(state="fetching")
        self.assertEqual(app_results.shown(cut)["app_results"][0]["media"][0]["reason"], "unreachable")
        # The files go when the last chat that names them is gone for good.
        for other in session_manager.list_sessions():
            if other["id"] not in (self.sid, copied):
                store.delete_session(other["id"])
        later = time.time() + 7200
        app_results.sweep(later)
        self.assertEqual(app_results.sweep(later), 0)
        store.delete_session(self.sid)
        self.assertEqual(app_results.sweep(later), 0)
        store.delete_session(copied)
        self.assertEqual(app_results.sweep(later), 5)       # four files and the private side
        self.assertEqual([path for path in app_media.folder().rglob("*") if path.is_file()], [])

    async def test_a_bot_chat_s_export_names_what_apps_did(self):
        await self.turn(self.calling("make", {"kind": "all"}))
        row = {**self.saved(), "bot_message_id": "m1"}
        with patch.object(bot_chat_service, "require", return_value=({"title": "Shots"}, {"name": "Ana"})), \
                patch.object(bot_chat_service.tree, "ensure"), patch.object(bot_chat_service.tree, "ancestry", return_value=[row]):
            text = bot_chat_service.export("local", self.sid)["text"]
            rows = bot_chat_service.export("local", self.sid, "json")["messages"]
        line = "Made up: Used make [Picture.png, Sound.wav, notes.csv, clip.mp4]"
        self.assertIn(f"Apps: {line}", text)
        self.assertEqual(rows[0]["apps"], [line])

    async def test_the_folder_goes_into_a_backup(self):
        from core import backup
        self.assertNotIn(app_media.FOLDER, backup.SKIPPED_DIRS)


class PageOfAChosenApp(Base):
    """An app that is off in the chat and was chosen for one message (core/turn_apps.py): its own page works, nothing else does."""

    async def asyncSetUp(self):
        await super().asyncSetUp()
        self._session(enabled_integration_ids=[])
        await self.turn(self.calling("make", {"kind": "all"}), references=[{"kind": "app", "id": self.item, "label": "Made up"}])
        self.record = self.saved()["app_results"][0]
        self.base = f"/api/app-results/{self.sid}/{self.record['id']}"
        Path(LOG).write_text("", encoding="utf-8")
        self.asked = None

    press = _session = None     # as a page's (Pages, below)
    OFF = "no longer connected to this chat"

    def reached(self):
        return [row["params"]["name"] for row in self.requests("tools/call")]

    async def test_its_page_reads_and_a_press_still_asks(self):
        self.assertIn("result", (await self.press("get_app_status"))[-1])
        self.assertIsNone(self.asked)
        self.assertIn("error", (await self.press("app_save", {"name": "one"}, "reject"))[-1])
        self.assertIsNotNone(self.asked)
        self.assertIn("result", (await self.press("app_save", {"name": "one"}))[-1])
        self.assertEqual(session_manager.get_session(self.sid)["enabled_integration_ids"], [])
        self.assertEqual(turn_apps.chosen_ids(session_manager.get_session(self.sid)), [])       # the next message has the chat's list
        # A copy of the chat has the page too, and an app switched off since stays off in it.
        there = self.base
        for off in (False, True):
            if off:
                session_manager.set_integrations(self.sid, [])
            copied = session_manager.fork_session(self.sid, len(session_manager.get_session(self.sid)["messages"]) - 1)
            self.base = there.replace(self.sid, copied["id"])
            said = (await self.press("get_app_status"))[-1]
            self.assertEqual(self.OFF in said.get("error", ""), off, said)

    async def test_a_person_s_later_choice_for_the_chat_ends_it(self):
        session_manager.set_integrations(self.sid, [])        # "Off in this chat": the list stays as it was
        for tool in ("get_app_status", "app_save"):
            said = (await self.press(tool))[-1]
            self.assertIn(self.OFF, said["error"])
            self.assertEqual(said["status"], 409)
        self.assertEqual((self.reached(), self.asked), ([], None))
        session_manager.set_integrations(self.sid, [self.item])       # on in the chat: as any app that is on
        self.assertIn("result", (await self.press("get_app_status"))[-1])

    async def test_switched_off_while_the_question_waits_nothing_goes_out(self):
        for on in ([], [self.item]):        # chosen for the message; on in the chat
            with self.subTest(on=on):
                self._session(enabled_integration_ids=on, integrations_set_at=None)
                task = asyncio.ensure_future(self.http.post(f"{self.base}/call", json={"name": "app_save", "arguments": {}, "press": uuid.uuid4().hex}))
                while not permissions._pending:
                    self.assertFalse(task.done())
                    await asyncio.sleep(0.01)
                session_manager.set_integrations(self.sid, [])
                permissions.answer(next(iter(permissions._pending)), "once", "local")
                self.assertIn(self.OFF, (await task).text)
                self.assertEqual(self.reached(), [])

    async def test_an_app_no_message_chose_or_a_bot_s_chat_or_one_switched_off_in_settings_stays_refused(self):
        from services.agent_service import agent_service
        integrations.set_enabled(self.item, False)
        self.assertIn(self.OFF, (await self.press("get_app_status"))[-1]["error"])
        integrations.set_enabled(self.item, True)
        self.assertIn("result", (await self.press("get_app_status"))[-1])
        with patch("core.chat_bot.view", lambda session: {**session, "agent_id": "a-bot", "enabled_integration_ids": []}):
            self.assertIn(self.OFF, (await self.press("get_app_status"))[-1]["error"])
        # The same call without the choice: the chat's list alone counts, as before.
        await self.turn(self.calling("make", {"kind": "all"}))
        self.base = f"/api/app-results/{self.sid}/{self.saved()['app_results'][0]['id']}"
        self.assertIn(self.OFF, (await self.press("get_app_status"))[-1]["error"])


class Pages(Base):
    UNKNOWN = "price unknown"

    async def asyncSetUp(self):
        await super().asyncSetUp()
        await self.turn(self.calling("make", {"kind": "all"}))
        self.record = self.saved()["app_results"][0]
        self.base = f"/api/app-results/{self.sid}/{self.record['id']}"
        Path(LOG).write_text("", encoding="utf-8")
        self.asked = None

    async def press(self, name, args=None, choice="once"):
        task = asyncio.ensure_future(self.http.post(f"{self.base}/call", json={"name": name, "arguments": args or {}, "press": uuid.uuid4().hex}))
        await self.allow(task, choice)
        return [json.loads(line[6:]) for line in task.result().text.split("\n\n") if line]

    async def test_a_press_the_app_does_not_take_up_is_no_open_question(self):
        """An error for a request that was not taken up ends it; one that can come after the work began warns before the next."""
        for prompt, status, warned in (("wrong", 502, False), ("no credits", 504, True)):
            said = (await self.press("app_save", {"prompt": prompt}))[-1]
            self.assertEqual((said["status"], "may have happened" in said["error"]), (status, warned), said)
            again = (await self.http.get(f"{self.base}/view")).json()["unanswered"]
            self.assertEqual([row["tool"] for row in again], ["app_save"] if warned else [], prompt)

    async def test_the_frame_is_sandboxed_and_reaches_only_what_was_declared(self):
        page = await self.http.get(f"{self.base}/frame")
        rule = page.headers["content-security-policy"]
        self.assertIn("sandbox allow-scripts allow-forms", rule)
        self.assertNotIn("allow-same-origin", rule)
        self.assertIn("default-src 'none'", rule)
        self.assertIn("connect-src https://api.made-up.example wss://live.made-up.example;", rule)
        self.assertIn("img-src data: blob: https://*.cdn.example;", rule)
        for never in ("192.168", "localhost", "evil", "http://", "frames.example", "'self' ", "*;"):
            self.assertNotIn(never, rule.replace("frame-ancestors 'self'", ""))
        self.assertIn("frame-src 'none'", rule)
        self.assertLess(page.text.index("Content-Security-Policy"), page.text.index("Waiting"))
        from core.frame_style import FRAME_SCROLLBARS
        self.assertLess(page.text.index(FRAME_SCROLLBARS), page.text.index("Waiting"), "the app's scrollbar comes first, so a page's own wins")
        from core.middleware import _OWN_POLICY_PATHS
        self.assertTrue(any(p.fullmatch(f"{self.base}/frame") for p in _OWN_POLICY_PATHS))
        opening = (await self.http.get(f"{self.base}/view")).json()
        self.assertEqual((opening["arguments"], opening["result"]["structuredContent"]["shots"], opening["can_call"]), ({"kind": "all"}, 2, True))
        self.assertNotIn(KEY, json.dumps(opening) + page.text)

    async def test_a_read_goes_through_and_anything_else_asks_each_time_even_in_auto(self):
        self._session(permission_mode="auto")
        self.assertEqual((await self.press("get_app_status"))[-1]["result"]["content"][0]["text"], "get_app_status done")
        self.assertIsNone(self.asked)
        for _ in range(2):
            self.asked = None
            packets = await self.press("app_save", {"name": "one"})
            self.assertEqual(packets[-1]["result"]["content"][0]["text"], "app_save done")
            self.assertIn("Made up's page in this chat asks for this", self.asked.description)
            self.assertIn(self.UNKNOWN, self.asked.description)
            self.assertEqual([c["id"] for c in self.asked.choices], ["once", "reject"])
            self.assertIn("permission", packets[0])
        self.assertEqual(permissions._channels, {})
        # A no is a no, and nothing went out.
        count = len(self.requests("tools/call"))
        self.assertIn("error", (await self.press("app_save", {"name": "two"}, "reject"))[-1])
        self.assertEqual(len(self.requests("tools/call")), count)
        # What the page did is not a message of the person's, and not the model's either.
        self.assertEqual([m["role"] for m in session_manager.get_session(self.sid)["messages"]], ["user", "assistant"])

    def _session(self, **fields):
        session = {**session_manager.get_session(self.sid), **fields}
        store.save_session(session, rebuild_messages_from=store.MESSAGES_UNCHANGED)

    async def test_only_this_app_s_tools_and_only_those_for_its_page(self):
        for name in ("model_only", "no_such_tool", "creative_tools", "mcp__Made_up__app_save"):
            self.assertEqual((await self.press(name))[-1]["status"], 403, name)
        connector_modes.set_modes(self.item, {"app_save": "off"})
        self.assertEqual((await self.press("app_save"))[-1]["status"], 403)
        self._session(enabled_integration_ids=[])
        self.assertEqual((await self.press("get_app_status"))[-1]["status"], 409)
        self.assertEqual(self.requests("tools/call"), [])

    async def test_an_unanswered_call_is_not_sent_again_until_the_person_checked(self):
        # "quit" says nothing of who may use it: both may
        first = (await self.press("quit"))[-1]
        self.assertEqual(first["status"], 504)
        self.assertIn("may have happened", first["error"])
        again = (await self.press("quit"))[-1]
        self.assertEqual(again["status"], 409)
        self.assertEqual(len(self.requests("tools/call")), 1)
        waits, = (await self.http.get(f"{self.base}/view")).json()["unanswered"]
        self.assertEqual((await self.http.post(f"{self.base}/checked/{waits['digest']}")).status_code, 200)
        await self.press("quit")
        self.assertEqual(len(self.requests("tools/call")), 2)

    async def test_a_running_turn_keeps_its_own_channel(self):
        queue = permissions.open_channel(f"chat:{self.sid}")
        packets = await self.press("app_save")
        # The page's question is told to the page's own call, once: in the turn's channel it would go when the turn ends.
        self.assertEqual([next(iter(packet)) for packet in packets], ["permission", "permission_closed", "result"])
        self.assertEqual((packets[0]["permission"]["tool"], packets[0]["permission"]["from_page"]), ("mcp__Made_up__app_save", True))
        self.assertIs(permissions._channels[f"chat:{self.sid}"], queue)
        self.assertTrue(queue.empty())
        # The turn's own question stays the turn's; a yes counts once; and what this chat is not allowed, a page's press is not either.
        own = asyncio.ensure_future(permissions.decide(surface=f"chat:{self.sid}", tool="mcp__Made_up__make", arguments={}, title="The turn's own"))
        turns = await asyncio.wait_for(queue.get(), 30)
        self.assertEqual((turns["title"], turns.get("from_page")), ("The turn's own", None))
        page = asyncio.ensure_future(self.http.post(f"{self.base}/call", json={"name": "app_save", "arguments": {"n": 2}, "press": "p-2"}))
        while len(permissions._pending) < 2:
            self.assertFalse(page.done())
            await asyncio.sleep(0.01)
        its, = set(permissions._pending) - {turns["id"]}
        self.assertTrue(permissions.answer(its, "once", "local"))
        self.assertIn('"result"', (await asyncio.wait_for(page, 30)).text)
        self.assertTrue(queue.empty())
        self.assertFalse(permissions.answer(packets[0]["permission"]["id"], "once", "local"))
        self.assertEqual(list(permissions._pending), [turns["id"]])
        permissions.answer(turns["id"], "reject", "local")
        self.assertEqual((await own).behavior, "deny")
        sent = len(self.requests("tools/call"))
        connector_modes.set_modes(self.item, {"app_save": "off"})
        self.assertEqual((await self.press("app_save"))[-1]["status"], 403)
        self.assertEqual(len(self.requests("tools/call")), sent)

    async def test_a_page_s_question_that_runs_out_is_a_no_and_waits_nowhere_else(self):
        """Nobody answered: the press is over. No card goes to the Inbox, where a yes would set a model to work on it."""
        from services import chat_card_inbox
        kept = []
        with patch.object(chat_card_inbox, "enabled", return_value=True), patch.object(chat_card_inbox, "keep", side_effect=lambda **row: kept.append(row)):
            judged = permissions.decide
            with patch.object(permissions, "decide", lambda **asked: judged(**{**asked, "timeout": 1})):
                packets = await self.calling_page("p-2")
        self.assertEqual([next(iter(packet)) for packet in packets], ["permission", "permission_closed", "error"])
        self.assertEqual((packets[-1]["status"], kept, permissions._pending, self.requests("tools/call")), (403, [], {}, []))
        self.assertIn("Nobody answered the request", packets[-1]["error"])

    async def calling_page(self, press, name="app_save", args=None):
        """What the page gets, while nobody answers anything."""
        answer = await asyncio.wait_for(self.http.post(f"{self.base}/call", json={"name": name, "arguments": args or {}, "press": press}), 30)
        return [json.loads(line[6:]) for line in answer.text.split("\n\n") if line]

    async def test_only_a_press_in_the_page_leads_to_a_question(self):
        self._session(permission_mode="auto")
        with patch.object(permissions, "Request", side_effect=AssertionError("a card was made")), \
                patch("services.chat_card_inbox.keep", side_effect=AssertionError("something went to the Inbox")):
            packets = await self.calling_page("")
            self.assertEqual((len(packets), packets[0]["status"]), (1, 403))
            self.assertIn("press", packets[0]["error"])
            # Not one card for a whole burst either, and a read the person set to Ask is no way around it.
            for packets in await asyncio.gather(*(self.calling_page("", args={"n": n}) for n in range(12))):
                self.assertEqual((len(packets), packets[0]["status"]), (1, 403))
            self.assertIn("result", (await self.calling_page("", "get_app_status"))[-1])
            connector_modes.set_modes(self.item, {"get_app_status": "ask"})
            self.assertEqual((await self.calling_page("", "get_app_status"))[-1]["status"], 403)
        self.assertEqual([row["params"]["name"] for row in self.requests("tools/call")], ["get_app_status"])
        self.assertEqual((permissions._pending, app_views._ASKING), ({}, {}))
        # A press leads to it, once.
        connector_modes.set_modes(self.item, {"get_app_status": "allow"})
        self.assertIn("result", (await self.press("app_save"))[-1])

    async def test_a_burst_after_one_press_is_one_card_and_never_a_pile(self):
        most = 0

        async def watch():
            nonlocal most
            while True:
                most = max(most, len(permissions._pending))
                await asyncio.sleep(0)
        watching = asyncio.ensure_future(watch())
        burst = asyncio.ensure_future(asyncio.gather(*(self.calling_page("one press", args={"n": n}) for n in range(10))))
        await asyncio.sleep(1.5)
        # Another press while the card waits brings no second one, from this page or another of the same chat.
        self.assertEqual((await self.calling_page("second press", args={"n": 99}))[-1]["status"], 409)
        card, = permissions._pending.values()
        permissions.answer(card.id, "once", "local")
        ends = [packets[-1] for packets in await burst]
        watching.cancel()
        self.assertEqual((most, sum("result" in end for end in ends), sorted({end.get("status") for end in ends if "error" in end})), (1, 1, [403]))
        self.assertEqual(len(self.requests("tools/call")), 1)
        # Used is used, also after the answer; the next press asks again.
        for used in ("one press", "second press"):
            self.assertEqual((await self.calling_page(used, args={"n": 100}))[-1]["status"], 403)
        self.assertEqual(app_views._ASKING, {})
        self.assertIn("result", (await self.press("app_save", {"n": 101}))[-1])

    async def test_a_window_that_closes_while_it_asks_leaves_the_chat_free(self):
        task = asyncio.ensure_future(app_views.call(self.sid, self.record["id"], "app_save", {}, "local", False, None, "p"))
        permissions.open_channel(f"chat:{self.sid}")
        while not permissions._pending:
            await asyncio.sleep(0.01)
        self.assertEqual(list(app_views._ASKING), [self.sid])
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        self.assertEqual((app_views._ASKING, permissions._pending), ({}, {}))
        permissions.close_channel(f"chat:{self.sid}")

    async def test_one_reading_of_the_tool_list_serves_the_page_until_something_changes(self):
        mcp_client._LISTS.clear()
        lists = lambda: sum(not (row.get("params") or {}).get("cursor") for row in self.requests("tools/list"))
        before = lists()
        for _ in range(4):
            await self.press("get_app_status")
        self.assertEqual(lists() - before, 1)
        await mcp_client.check(self.item)
        await self.press("get_app_status")
        self.assertEqual(lists() - before, 2)
        await self.press("quit")        # it ended without an answer: read again
        await self.press("get_app_status")
        self.assertEqual(lists() - before, 3)
        # An answer that is not of the declared shape is still the answer.
        self.assertEqual((await self.press("odd"))[-1]["result"]["structuredContent"], {"unlike": "what was declared"})
        with patch("core.app_results.enabled", return_value=False):
            config = integrations.list_mcp_servers_runtime([self.item])["Made up"]
            for _ in range(2):
                await mcp_client.known_tools(config)
        self.assertEqual(lists() - before, 5)       # off: as before

    async def test_somebody_else_s_chat(self):
        self.app.dependency_overrides[require_user] = lambda: "someone"
        for path in ("", "/data", "/view", "/frame"):
            self.assertEqual((await self.http.get(self.base + path)).status_code, 404, path)
        self.assertEqual((await self.http.post(f"{self.base}/call", json={"name": "get_app_status"})).status_code, 404)


PageOfAChosenApp.press, PageOfAChosenApp._session = Pages.press, Pages._session


class Higgsfield(Base):
    """The add-on with a stand-in client: its approval, its job and its retry guard stay; the record is the same."""
    async def test_the_same_record_with_its_job(self):
        from core import addons
        for ident in addons.IDS:
            addons.change(ident, "install")
        from core import creative_tools
        tool = NS(name="generate_video", description="Make", input_schema={}, annotations=None, meta=None)

        async def works(name, args, progress_callback=None):
            if progress_callback:
                await progress_callback(1, 4, "Rendering")
            return NS(content=[NS(type="text", text="Ready https://media.example/clip.mp4")], is_error=False,
                      model_dump=lambda **k: {"content": [{"type": "text", "text": "Ready https://media.example/clip.mp4"}], "isError": False})

        class Client:
            def __init__(self, call):
                self.call_tool, self.list_tools = AsyncMock(side_effect=call), AsyncMock(return_value=NS(tools=[tool]))

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_):
                return False
        fine, dead = Client(works), Client(ConnectionError("gone"))
        with patch.object(creative_tools, "_config", AsyncMock(return_value={})), \
                patch.object(creative_tools, "principal", return_value=("local", ["higgsfield"])):
            creative_tools._update("local", "higgsfield", status="Connected")

            def calling(client, args):
                async def steps():
                    given = {"action": "call", "provider": "higgsfield", "name": "generate_video", "arguments": args}
                    yield runs.tool_started("c1", "mcp__hive_mind__creative_tools", given)
                    with patch.object(mcp_client, "_client", return_value=client):
                        task = asyncio.ensure_future(tool_registry._creative_tools(given, ctx_of(self.sid)))
                        await self.allow(task)
                    yield runs.tool_finished("c1", True, str(task.result()))
                return steps
            await self.turn(calling(fine, {"prompt": "a"}))
            message = self.saved()
            record, = message["app_results"]
            self.assertEqual((record["app"]["product"], record["state"], record["job"]["state"]), ("higgsfield", "done", "completed"))
            self.assertEqual([(m["kind"], m["state"]) for m in record["media"]], [("video", "ready")])
            self.assertIn("will not be retried automatically", self.asked.description)
            self.assertEqual(record["job"]["id"], creative_tools.jobs("local")[-1]["id"])
            await self.turn(calling(dead, {"prompt": "b"}))
            record, = self.saved()["app_results"]
            self.assertEqual((record["state"], record["job"]["state"], creative_tools.jobs("local")[-1]["state"]), ("uncertain",) * 3)
            await self.turn(calling(fine, {"prompt": "b"}))       # the guard: the same request is not sent a second time
            self.assertNotIn("app_results", self.saved())
            self.assertEqual(fine.call_tool.await_count, 1)


def with_the_price(of: type, *names: str) -> type:
    """The same tests again while a call that may be paid for asks with its price. Kairos then looks at what is left before it asks:
    that one look at the made-up app's balance, a tool that only reads, is no call of the page or the model. Any other call counts."""
    class Case(of):
        UNKNOWN = "The price is unknown"

        async def asyncSetUp(self):
            with patch.object(sys.modules[__name__], "switch", lambda *a, real=switch: real(*a, paid=True)):
                await super().asyncSetUp()

        def requests(self, method):
            return [row for row in super().requests(method) if (row.get("params") or {}).get("name") != "balance"]
    for name in dir(of):
        if name.startswith("test_") and name not in names:
            setattr(Case, name, None)
    assert all(callable(getattr(Case, name)) for name in names)
    Case.__name__ = Case.__qualname__ = f"{of.__name__}WithThePrice"
    return Case


EveryModelWithThePrice = with_the_price(EveryModel, "test_a_refused_call_leaves_nothing_and_an_unanswered_one_says_so")
PageOfAChosenAppWithThePrice = with_the_price(PageOfAChosenApp, "test_switched_off_while_the_question_waits_nothing_goes_out")
PagesWithThePrice = with_the_price(Pages, "test_a_read_goes_through_and_anything_else_asks_each_time_even_in_auto", "test_a_burst_after_one_press_is_one_card_and_never_a_pile",
                                   "test_an_unanswered_call_is_not_sent_again_until_the_person_checked")


class Rules(unittest.TestCase):
    def test_what_a_call_was_given_was_not_made_by_it(self):
        """An answer that repeats the request beside what it made: its pictures and their numbers are not the call's own."""
        given = {"medias": [{"role": "image", "data": {"id": "picture-1111", "url": "https://media.example/mine.png"}}], "job_id": "earlier-2222"}
        job = {"id": "job-9999", "status": "completed", "params": {"prompt": "A cat", **given}, "input_images": ["https://media.example/mine-too.png"],
               "reference_image_url": "https://media.example/mine-again.png", "results": {"url": "https://media.example/made.mp4"}}
        for said in ({"results": [job]}, {"items": [job]}, job):
            self.assertEqual([url for url, _ in app_results._addresses(said)], ["https://media.example/made.mp4"])
            self.assertEqual(app_results.jobs_in(said), ["job-9999"])
        self.assertEqual([url for url, _ in app_results._addresses({"medias": [{"url": "https://media.example/made.png"}]})], ["https://media.example/made.png"])

    def test_types_come_from_the_bytes(self):
        for claimed, data, good in (("image/png", made_up_app.png(), ".png"), ("image/unknown", b"\xff\xd8\xff" + b"0" * 9, ".jpg"), ("audio/mpeg", b"ID3" + b"\0" * 9, ".mp3"),
                                    ("video/mp4", MP4, ".mp4"), ("text/html", b"<html>", ".bin"), ("application/x-msdownload", b"MZ", ".bin"), ("text/csv", b"a,b", ".csv")):
            self.assertEqual(app_media.settle_type(claimed, app_media.kind_of(claimed), data)[1], good, claimed)
        for claimed, data in (("image/png", b"<svg onload=x>"), ("image/svg+xml", b"<svg/>"), ("video/mp4", made_up_app.png())):
            with self.assertRaises(app_media.Refused, msg=claimed):
                app_media.settle_type(claimed, app_media.kind_of(claimed), data)

    def test_the_size_of_a_picture_or_video_comes_from_its_headers(self):
        import io
        from PIL import Image
        folder = Path(tempfile.mkdtemp(dir=_DATA.name))

        def sides(name, data, mime):
            (folder / name).write_bytes(data)
            return app_media.sides(folder / name, mime)

        def drawn(kind, **more):
            out = io.BytesIO()
            Image.new("RGB", (40, 30)).save(out, kind, **more)
            return out.getvalue()

        def film(wide, high, turned=False, before=b""):
            box = lambda name, inner: (len(inner) + 8).to_bytes(4, "big") + name + inner
            one = (65536).to_bytes(4, "big")
            matrix = (b"\0" * 4 + one + b"\0" * 4 + (-65536).to_bytes(4, "big", signed=True) + b"\0" * 20) if turned else one + b"\0" * 12 + one + b"\0" * 16
            track = lambda w, h: box(b"trak", box(b"tkhd", b"\0" * 40 + matrix + (w << 16).to_bytes(4, "big") + (h << 16).to_bytes(4, "big")))
            return box(b"ftyp", b"isom") + before + box(b"mdat", b"x" * 500) + box(b"moov", box(b"mvhd", b"\0" * 100) + track(0, 0) + track(wide, high))
        on_its_side = Image.Exif()
        on_its_side[0x0112] = 6
        for name, data, mime, wanted in (
                ("a.png", made_up_app.png(20), "image/png", (20, 20)), ("a.jpg", drawn("JPEG"), "image/jpeg", (40, 30)), ("b.jpg", drawn("JPEG", exif=on_its_side), "image/jpeg", (30, 40)),
                ("a.webp", drawn("WEBP"), "image/webp", (40, 30)), ("a.gif", drawn("GIF"), "image/gif", (40, 30)),
                ("a.mp4", film(1280, 720), "video/mp4", (1280, 720)), ("b.mp4", film(1920, 1080, turned=True), "video/mp4", (1080, 1920))):
            self.assertEqual(sides(name, data, mime), dict(zip(("width", "height"), wanted)), name)
        # Broken, cut off, endless or without a size: kept all the same, only without one.
        endless = b"\0\0\0\x08free" * 5000
        for name, data, mime in (("c.png", made_up_app.png(20)[:20], "image/png"), ("c.mp4", MP4, "video/mp4"), ("d.mp4", film(9, 9)[:-60], "video/mp4"), ("e.mp4", endless, "video/mp4"),
                                 ("f.mp4", film(9, 9, before=b"\0\0\0\x02free"), "video/mp4"), ("g.mp4", film(65000, 9), "video/mp4"), ("a.wav", made_up_app.WAV, "audio/wav"), ("a.webm", b"\x1a\x45\xdf\xa3", "video/webm")):
            self.assertEqual(sides(name, data, mime), {}, name)
        self.assertEqual(app_media.sides(folder / "gone.png", "image/png"), {})

    def test_names_are_plain(self):
        self.assertEqual(app_media.shown_name("../../a\u202egnp.exe", "", "file", ".bin"), "a gnp.exe.bin")

    def test_the_results_are_on_and_an_apps_own_pages_off_until_judged(self):
        self.assertEqual([host_features.FEATURES[name] for name in ("chat_app_results", "chat_app_pages")], [True, False])


class PageOverASocket(Base):
    """The browser goes while a page's call is under way, over a real connection and with the middleware the app has: the web
    server then cancels every wait in the answer, again and again. The chat's question channel has to be free after it."""

    press = Pages.press

    async def asyncSetUp(self):
        await super().asyncSetUp()
        await self.turn(self.calling("make", {"kind": "all"}))
        self.record = self.saved()["app_results"][0]
        self.base = f"/api/app-results/{self.sid}/{self.record['id']}"
        Path(LOG).write_text("", encoding="utf-8")
        self.asked = None
        import uvicorn
        from core.middleware import AccountContextMiddleware, SecurityHeadersMiddleware
        self.app.add_middleware(SecurityHeadersMiddleware)
        self.app.add_middleware(AccountContextMiddleware)
        self.server = uvicorn.Server(uvicorn.Config(self.app, host="127.0.0.1", port=0, lifespan="off", log_level="error"))
        self.serving = asyncio.ensure_future(self.server.serve())
        while not self.server.started:
            self.assertFalse(self.serving.done())
            await asyncio.sleep(0.01)
        await self.http.aclose()
        port = self.server.servers[0].sockets[0].getsockname()[1]
        self.http = httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}", timeout=60, trust_env=False)

    async def asyncTearDown(self):
        permissions.cancel_pending(lambda _meta: True, "The test is over.")      # also with what a failed test left open
        self.server.should_exit = self.server.force_exit = True
        await self.serving
        await super().asyncTearDown()

    async def until(self, ask, why):
        for _ in range(500):
            if ask():
                return
            await asyncio.sleep(0.01)
        self.fail(why)

    async def send(self, name, args=None):
        port = self.server.servers[0].sockets[0].getsockname()[1]
        body = json.dumps({"name": name, "arguments": args or {}, "press": uuid.uuid4().hex}).encode()
        reader, writer = await asyncio.open_connection("127.0.0.1", port)
        writer.write(f"POST {self.base}/call HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n".encode() + body)
        await writer.drain()
        return reader, writer

    async def leave(self, name, after, args=None):
        """A press in the page, and the browser gone once `after` is there: seconds, the first packet (None), or what it asks for."""
        reader, writer = await self.send(name, args)
        if after is None:
            await asyncio.wait_for(reader.readuntil(b"data: "), 30)
        else:
            await (self.until(after, "it never came") if callable(after) else asyncio.sleep(after))
        writer.transport.abort()

    async def free(self, why):
        held = lambda: {"channel": permissions._channels, "question": permissions._pending, "calls": app_result_routes._LEFT, "asking": app_views._ASKING}
        try:
            await self.until(lambda: not any(held().values()), why)
        except AssertionError:
            self.fail(f"{why}: still held: { {name: len(rows) for name, rows in held().items() if rows} }")

    async def test_leaving_at_any_moment_before_a_yes_sends_nothing_and_the_next_press_asks(self):
        for after in (None, None, 0, 0.01, 0.02, 0.04, 0.07, 0.1, 0.15, 0.2, 0.3):
            await self.leave("app_save", after)
            await self.free(f"left after {after}")
        self.assertEqual(self.requests("tools/call"), [])
        self.assertIn("result", (await self.press("app_save"))[-1])
        self.assertIsNotNone(self.asked)
        await self.free("after an ordinary press")

    async def told(self, reader):
        """The next packet of one connection, None when the answer is over."""
        while True:
            line = await asyncio.wait_for(reader.readline(), 30)
            if line.startswith(b"data: "):
                return json.loads(line[6:])
            if line in (b"", b"0\r\n"):
                return None

    @asynccontextmanager
    async def held_back(self):
        """What comes before a question takes its time (a person's own hook, a price that is asked for first): `app_save` waits
        for the event this gives."""
        from services.hook_service import hook_service
        go, came = asyncio.Event(), asyncio.Event()

        async def before(name, *_args, **_more):
            if name.endswith("app_save"):
                came.set()
                await go.wait()
        go.came = came
        with patch.object(hook_service, "before_tool", before):
            try:
                yield go
            finally:
                go.set()

    async def test_a_question_goes_to_the_call_it_is_for_and_outlives_every_other(self):
        for first in ("the read", "the press"):
            with self.subTest(first=first):
                async with self.held_back() as go:
                    if first == "the press":
                        press = await self.send("app_save")
                        await asyncio.wait_for(go.came.wait(), 30)
                    read = await self.send("get_app_status", {"slow": 2})
                    await self.until(lambda: any(row["params"]["name"] == "get_app_status" for row in self.requests("tools/call")), "no read")
                    if first == "the read":
                        press = await self.send("app_save")
                        await asyncio.wait_for(go.came.wait(), 30)
                    go.set()
                    asked = await self.told(press[0])
                    self.assertEqual(asked["permission"]["tool"], "mcp__Made_up__app_save")
                    self.assertIn("result", await self.told(read[0]), "the read is told its answer and nothing else")
                    self.assertIsNone(await self.told(read[0]))
                    # The read is over; the question stands, is still the press's, and a yes counts.
                    self.assertEqual(list(permissions._pending), [asked["permission"]["id"]])
                    permissions.answer(asked["permission"]["id"], "once", "local")
                    self.assertEqual(await self.told(press[0]), {"permission_closed": asked["permission"]["id"]})
                    self.assertIn("result", await self.told(press[0]))
                    for _, writer in (read, press):
                        writer.close()
                    await self.free("both are over")
                    Path(LOG).write_text("", encoding="utf-8")
        self.asked = None
        self.assertIn("result", (await self.press("app_save"))[-1])
        self.assertIsNotNone(self.asked)

    async def test_a_turn_that_came_and_went_takes_no_question_to_another_call(self):
        surface = f"chat:{self.sid}"
        for turn_first in (True, False):        # the press begins during a turn, or a turn comes and goes while it is on its way
            with self.subTest(turn_first=turn_first):
                async with self.held_back() as go:
                    if turn_first:
                        permissions.open_channel(surface)
                    press = await self.send("app_save")
                    await asyncio.wait_for(go.came.wait(), 30)
                    if not turn_first:
                        permissions.open_channel(surface)
                    permissions.close_channel(surface)
                    read = await self.send("get_app_status", {"slow": 2})
                    await self.until(lambda: self.requests("tools/call"), "no read")
                    go.set()
                    asked = await self.told(press[0])
                    permissions.answer(asked["permission"]["id"], "once", "local")
                    self.assertEqual(await self.told(press[0]), {"permission_closed": asked["permission"]["id"]})
                    self.assertIn("result", await self.told(read[0]))
                    self.assertIn("result", await self.told(press[0]))
                    for _, writer in (read, press):
                        writer.close()
                    await self.free("both are over")
                    Path(LOG).write_text("", encoding="utf-8")

    async def answered(self, press, asked, why):
        """The question stands, a yes counts, and only then the call goes out."""
        self.assertEqual(list(permissions._pending), [asked["permission"]["id"]], why)
        self.assertEqual([row for row in self.requests("tools/call") if row["params"]["name"] == "app_save"], [], why)
        permissions.answer(asked["permission"]["id"], "once", "local")
        self.assertEqual(await self.told(press[0]), {"permission_closed": asked["permission"]["id"]}, why)
        self.assertIn("result", await self.told(press[0]), why)
        press[1].close()
        await self.free(why)
        Path(LOG).write_text("", encoding="utf-8")

    async def test_the_end_of_a_read_after_a_turn_leaves_the_question_standing(self):
        surface = f"chat:{self.sid}"
        async with self.held_back() as go:
            permissions.open_channel(surface)
            press = await self.send("app_save")
            await asyncio.wait_for(go.came.wait(), 30)
            permissions.close_channel(surface)
            read = await self.send("get_app_status", {"slow": 1})
            await self.until(lambda: self.requests("tools/call"), "no read")
            go.set()
            asked = await self.told(press[0])
            self.assertIn("result", await self.told(read[0]))
            self.assertIsNone(await self.told(read[0]))
            read[1].close()
            await self.answered(press, asked, "the read is over")

    async def test_a_turn_that_ends_leaves_the_page_s_question_standing(self):
        """Asked during the turn, or just after it: the page's own call is told, the turn is told nothing."""
        surface = f"chat:{self.sid}"
        for during in (True, False):
            with self.subTest(during=during):
                async with self.held_back() as go:
                    turn = permissions.open_channel(surface)
                    press = await self.send("app_save")
                    await asyncio.wait_for(go.came.wait(), 30)
                    if during:
                        go.set()
                        asked = await self.told(press[0])
                    permissions.close_channel(surface)
                    if not during:
                        go.set()
                        asked = await self.told(press[0])
                    self.assertIn("permission", asked)
                    await self.answered(press, asked, "the turn is over")
                    self.assertTrue(turn.empty())

    async def test_a_bot_s_turn_that_ends_leaves_it_standing_too(self):
        """A bot's turn refuses what it still asked for when it ends (services/chat_live.py): its own questions only."""
        press = await self.send("app_save")
        asked = await self.told(press[0])
        permissions.open_channel(f"chat:{self.sid}")
        own = asyncio.ensure_future(permissions.decide(surface=f"chat:{self.sid}", tool="mcp__Made_up__make", arguments={}, title="The turn's own"))
        await self.until(lambda: len(permissions._pending) == 2, "the turn did not ask")
        run = {"status": "stopped", "turnId": "t", "_started": True, "_agent_id": "made-up-bot", "_card_generation": "g"}
        ended = asyncio.ensure_future(asyncio.sleep(0))
        await ended
        with patch("core.bot_policy.generation", return_value="g"), patch("core.bot_policy.cards", return_value=None):
            chat_live._task_done(self.sid, run, ended)
        self.assertEqual((await own).behavior, "deny")
        permissions.close_channel(f"chat:{self.sid}")
        await self.answered(press, asked, "the bot's turn is over")

    async def test_what_somebody_else_asks_in_the_chat_is_never_told_to_a_page(self):
        """A bot's or Kip's own step in this conversation while the page's call is under way: not the page's press."""
        press = await self.send("app_save")
        asked = await self.told(press[0])
        told = await asyncio.wait_for(permissions.decide(surface=f"chat:{self.sid}", tool="mcp__Made_up__make", arguments={}, title="Somebody else's"), 5)
        self.assertEqual(told.behavior, "deny")
        self.assertIn("this surface cannot ask", told.reason)       # as without any page
        turn = permissions.open_channel(f"chat:{self.sid}")         # and with a turn it goes to the turn
        other = asyncio.ensure_future(permissions.decide(surface=f"chat:{self.sid}", tool="mcp__Made_up__make", arguments={}, title="Somebody else's"))
        self.assertEqual((await asyncio.wait_for(turn.get(), 30))["title"], "Somebody else's")
        permissions.close_channel(f"chat:{self.sid}")
        self.assertEqual((await other).behavior, "deny")
        await self.answered(press, asked, "the other one is over")

    async def test_a_call_that_is_out_ends_by_itself_and_is_written_down(self):
        task = asyncio.ensure_future(self.leave("app_save", lambda: self.requests("tools/call"), {"slow": 3}))
        await self.until(lambda: permissions._pending or task.done(), "no question")
        permissions.answer(next(iter(permissions._pending)), "once", "local")
        await task
        # Nobody is there to be asked: the channel does not wait for the app.
        await self.until(lambda: not permissions._channels, "the channel stays taken")
        self.assertEqual(len(app_result_routes._LEFT), 1)
        await self.free("the call never ended")
        self.assertEqual(len(self.requests("tools/call")), 1)
        self.assertEqual([(row["tool"], row["state"]) for row in app_views._view(self.sid, self.record["id"])["calls"]], [("app_save", "done")])


if __name__ == "__main__":
    unittest.main(verbosity=1)
