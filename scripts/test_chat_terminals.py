"""A chat's own terminals (services/chat_terminals.py, routes/chat_workspace_routes.py, 2.4.0 Workspace card, host
feature workspace_terminal): the Forge terminal engine, started in the folder the card shows. The chat's owner, an
admin with machine access, on this computer only. An in-memory PTY; no shell is started.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_chat_terminals.py
"""
import os
import queue
import shutil
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
fixture_path = ROOT / "data" / f"test-chat-terminals-{os.getpid()}"
shutil.rmtree(fixture_path, ignore_errors=True)   # of an ended run whose process number came round again
fixture_path.mkdir(parents=True, exist_ok=True)
os.environ["JARVIS_DATA_DIR"] = str(fixture_path)
os.environ.pop("AUTH_ENABLED", None)
os.environ.pop("NO_COLOR", None)

from fastapi import FastAPI  # noqa: E402
from core import accounts, host_features, remote_tunnel  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from core.middleware import SecurityHeadersMiddleware, require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import chat_workspace_routes  # noqa: E402
from services import chat_terminals as module  # noqa: E402
from services.chat_terminals import ChatTerminals, _Chats  # noqa: E402

app = FastAPI()
app.add_middleware(SecurityHeadersMiddleware)
app.include_router(chat_workspace_routes.router)


def tearDownModule():
    store.close()
    shutil.rmtree(fixture_path, ignore_errors=True)


class FakePty:
    made = []

    def __init__(self, args, **kwargs):
        self.args, self.cwd, self.dimensions = args, kwargs["cwd"], kwargs["dimensions"]
        self.queue, self.closed, self.pid = queue.Queue(), False, 0
        FakePty.made.append(self)

    def read(self, _size):
        value = self.queue.get()
        if value is None:
            raise EOFError()
        return value

    def write(self, data):
        self.queue.put(data)

    def setwinsize(self, rows, cols):
        self.dimensions = rows, cols

    def close(self, force=False):
        self.closed = True
        self.queue.put(None)


class ChatTerminalTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.flags = {"workspace_terminal"}
        flag = patch.object(host_features, "enabled", side_effect=lambda name: name in self.flags)
        flag.start()
        self.addCleanup(flag.stop)
        self.admins = {"amy"}
        admin = patch.object(auth_manager, "is_admin", side_effect=lambda user=None: user in self.admins)
        admin.start()
        self.addCleanup(admin.stop)
        FakePty.made = []
        self.service = ChatTerminals(_Chats(), FakePty)
        swap = patch.object(module, "chat_terminals", self.service)
        swap.start()
        self.addCleanup(swap.stop)
        self.addCleanup(self.service.shutdown)
        self.addCleanup(store.delete_all_sessions)
        app.dependency_overrides[require_user] = lambda: "amy"
        self.addCleanup(app.dependency_overrides.clear)
        self.client = self.browser()
        self.folder = fixture_path / "repo"
        (self.folder / "src").mkdir(parents=True, exist_ok=True)

    def browser(self, peer=("127.0.0.1", 50000), base="http://127.0.0.1:8000"):
        client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app, client=peer), base_url=base)
        self.addAsyncCleanup(client.aclose)
        return client

    def chat(self, owner="amy", folder=None):
        session = session_manager.create_session("Terminal chat", owner_user=owner)
        session["workspace_dir"] = str(folder or self.folder)
        return store.save_session(session)["id"]

    def base(self, sid):
        return f"/api/sessions/{sid}/workspace/terminals"

    async def start(self, sid, **body):
        reply = await self.client.post(self.base(sid), json=body)
        self.assertEqual(reply.status_code, 200, reply.text)
        return reply.json()

    async def test_a_terminal_starts_in_the_folder_the_card_shows_and_is_listed(self):
        sid = self.chat()
        first = await self.start(sid, rows=30, cols=100)
        self.assertEqual((first["name"], first["root"], Path(first["folder"])), ("Terminal 1", "folder", self.folder.resolve()))
        self.assertEqual((Path(FakePty.made[0].cwd), FakePty.made[0].dimensions), (self.folder.resolve(), (30, 100)))
        self.assertTrue(first["shell"])
        self.assertEqual((first["label"], first["renamed"]), ("repo", False), "the folder's name, as the card shows it")
        second = await self.start(sid, root="folder")
        self.assertEqual(second["name"], "Terminal 2")
        listed = (await self.client.get(self.base(sid))).json()
        self.assertEqual([t["id"] for t in listed["terminals"]], [first["id"], second["id"]])
        self.assertEqual(listed["shell"], first["shell"])
        self.assertEqual([t["label"] for t in listed["terminals"]], ["repo", "repo"])

    async def test_no_shell_starts_in_another_folder_than_the_card_shows(self):
        other = fixture_path / "other"
        other.mkdir(exist_ok=True)
        sid = self.chat()
        shown = (await self.start(sid, folder=str(self.folder.resolve())))["folder"]
        session = session_manager.get_session(sid)
        session["workspace_dir"] = str(other)
        store.save_session(session)
        refused = await self.client.post(self.base(sid), json={"root": "folder", "folder": shown})
        self.assertEqual((refused.status_code, len(FakePty.made)), (409, 1), refused.text)
        self.assertEqual(Path((await self.start(sid, folder=str(other.resolve())))["folder"]), other.resolve())

    async def test_a_tab_can_be_renamed_and_keeps_its_name_while_the_terminal_lives(self):
        sid = self.chat()
        one, two = (await self.start(sid))["id"], (await self.start(sid))["id"]
        reply = await self.client.patch(f"{self.base(sid)}/{one}", json={"name": "  dev \t server\n"})
        self.assertEqual((reply.status_code, reply.json()["name"], reply.json()["renamed"]), (200, "dev server", True))
        await self.client.post(f"{self.base(sid)}/{one}/input", json={"data": "npm run dev\r"})
        listed = (await self.client.get(self.base(sid))).json()["terminals"]
        self.assertEqual([(t["id"], t["name"], t["renamed"]) for t in listed],
                         [(one, "dev server", True), (two, "Terminal 2", False)], "a reload reads the name; it never follows the command")
        long = (await self.client.patch(f"{self.base(sid)}/{two}", json={"name": "x" * 120})).json()["name"]
        self.assertEqual(long, "x" * ChatTerminals.NAME_CHARS)
        self.assertEqual((await self.client.patch(f"{self.base(sid)}/{two}", json={"name": "a\x00b\x1b[31m"})).json()["name"], "a b [31m")
        for empty in ("", "   ", "\x00\n"):   # an empty name restores the default
            await self.client.patch(f"{self.base(sid)}/{one}", json={"name": "kept"})
            reply = await self.client.patch(f"{self.base(sid)}/{one}", json={"name": empty})
            self.assertEqual((reply.json()["name"], reply.json()["renamed"]), ("Terminal 1", False), repr(empty))
        for bad in ({"name": 5}, {"name": None}, {}, {"name": "x" * 201}):
            self.assertEqual((await self.client.patch(f"{self.base(sid)}/{one}", json=bad)).status_code, 422, bad)
        # A renamed terminal still holds its number; closed, the number and the default name are free again.
        await self.client.patch(f"{self.base(sid)}/{one}", json={"name": "dev server"})
        self.assertEqual((await self.start(sid))["name"], "Terminal 3")
        await self.client.delete(f"{self.base(sid)}/{one}")
        self.assertEqual((await self.client.patch(f"{self.base(sid)}/{one}", json={"name": "late"})).status_code, 404)
        again = await self.start(sid)
        self.assertEqual((again["name"], again["renamed"]), ("Terminal 1", False))

    async def test_a_terminal_whose_shell_ended_is_not_renamed(self):
        import asyncio
        sid = self.chat()
        one = (await self.start(sid))["id"]
        FakePty.made[0].queue.put(None)
        for _ in range(200):
            if self.service.output(sid, one)["ended"]:
                break
            await asyncio.sleep(.01)
        self.assertEqual((await self.client.patch(f"{self.base(sid)}/{one}", json={"name": "late"})).status_code, 400)

    async def test_input_resize_output_and_close(self):
        sid = self.chat()
        one = (await self.start(sid))["id"]
        self.assertEqual((await self.client.post(f"{self.base(sid)}/{one}/input", json={"data": "dir\r"})).status_code, 200)
        self.assertEqual((await self.client.post(f"{self.base(sid)}/{one}/resize", json={"rows": 10, "cols": 40})).status_code, 200)
        self.assertEqual(FakePty.made[0].dimensions, (10, 40))
        for _ in range(100):
            if self.service.output(sid, one)["events"]:
                break
            import asyncio
            await asyncio.sleep(.01)
        self.assertEqual("".join(e["data"] for e in self.service.output(sid, one)["events"]), "dir\r", "the fake shell echoes")
        self.assertEqual((await self.client.delete(f"{self.base(sid)}/{one}")).status_code, 200)
        self.assertTrue(FakePty.made[0].closed)
        self.assertEqual((await self.client.get(self.base(sid))).json()["terminals"], [])
        self.assertEqual((await self.client.post(f"{self.base(sid)}/{one}/input", json={"data": "x"})).status_code, 404)
        self.assertEqual((await self.client.get(f"{self.base(sid)}/{one}/output")).status_code, 404)

    async def test_the_output_stream_replays_what_the_shell_wrote_and_says_when_it_ended(self):
        import asyncio
        sid = self.chat()
        one = (await self.start(sid))["id"]
        await self.client.post(f"{self.base(sid)}/{one}/input", json={"data": "hello"})
        FakePty.made[0].queue.put(None)   # the shell exits by itself
        for _ in range(200):
            if self.service.output(sid, one)["ended"]:
                break
            await asyncio.sleep(.01)
        reply = await self.client.get(f"{self.base(sid)}/{one}/output")
        self.assertEqual((reply.status_code, reply.headers["content-type"].split(";")[0], reply.headers["cache-control"]),
                         (200, "text/event-stream", "no-store"))
        self.assertIn('data: {"output": "hello"}', reply.text)
        self.assertTrue(reply.text.rstrip().endswith("event: closed\ndata: {}"), reply.text)
        self.assertEqual((await self.client.get(self.base(sid))).json()["terminals"], [], "an ended shell is not listed")
        self.assertEqual((await self.start(sid))["name"], "Terminal 1", "and its number is free again")

    async def test_a_closed_number_is_used_again_and_four_is_the_most(self):
        sid = self.chat()
        made = [await self.start(sid) for _ in range(4)]
        reply = await self.client.post(self.base(sid), json={})
        self.assertEqual((reply.status_code, reply.json()["detail"]), (400, ChatTerminals.LIMIT))
        await self.client.delete(f"{self.base(sid)}/{made[1]['id']}")
        self.assertEqual((await self.start(sid))["name"], "Terminal 2")

    async def test_the_flag_off_hides_every_route(self):
        sid = self.chat()
        one = (await self.start(sid))["id"]
        self.flags.clear()
        for method, path, body in (("GET", "", None), ("POST", "", {}), ("GET", f"/{one}/output", None),
                                   ("POST", f"/{one}/input", {"data": "x"}), ("POST", f"/{one}/resize", {"rows": 5, "cols": 5}),
                                   ("PATCH", f"/{one}", {"name": "mine"}), ("DELETE", f"/{one}", None)):
            reply = await self.client.request(method, self.base(sid) + path, json=body)
            self.assertEqual(reply.status_code, 404, (method, path))
        self.flags.add("workspace_terminal")
        self.assertEqual((await self.client.get(self.base(sid))).json()["terminals"][0]["name"], "Terminal 1", "and nothing was renamed")
        self.assertFalse(FakePty.made[0].closed)

    async def test_only_on_this_computer_never_over_remote_access(self):
        sid = self.chat()
        one = (await self.start(sid))["id"]
        from core import settings as settings_store
        with patch.object(settings_store, "get_setting", return_value=True):   # the Forge terminal's own remote setting
            for client in (self.browser(peer=("203.0.113.5", 40000)), self.browser(base="https://127.0.0.1:8000"),
                           self.browser(base="http://192.168.1.20:8000")):
                for method, path, body in (("GET", "", None), ("POST", "", {}), ("GET", f"/{one}/output", None),
                                           ("POST", f"/{one}/input", {"data": "x"}), ("PATCH", f"/{one}", {"name": "far"}),
                                           ("DELETE", f"/{one}", None)):
                    reply = await client.request(method, self.base(sid) + path, json=body)
                    self.assertEqual(reply.status_code, 403, (method, path, reply.text))
        self.assertEqual(len(FakePty.made), 1)

        class Tunnel:   # the public address's listener marks its requests; the peer is this computer's own tunnel
            def __init__(self, inner): self.inner = inner
            async def __call__(self, scope, receive, send):
                await self.inner({**scope, remote_tunnel.TUNNEL_MARK: remote_tunnel.TUNNEL_VALUE}, receive, send)
        tunnel = httpx.AsyncClient(transport=httpx.ASGITransport(app=Tunnel(app), client=("127.0.0.1", 5)), base_url="http://127.0.0.1:8000")
        self.addAsyncCleanup(tunnel.aclose)
        self.assertEqual((await tunnel.post(self.base(sid), json={})).status_code, 403)
        self.assertEqual((await tunnel.post(f"{self.base(sid)}/{one}/input", json={"data": "x"})).status_code, 403)
        self.assertEqual((await tunnel.patch(f"{self.base(sid)}/{one}", json={"name": "far"})).status_code, 403)
        self.assertEqual((await self.client.get(self.base(sid))).json()["terminals"][0]["name"], "Terminal 1", "nothing was renamed from afar")
        self.assertEqual(len(FakePty.made), 1)
        self.assertEqual(FakePty.made[0].queue.qsize(), 0, "nothing reached the shell")
        from core import route_access   # and the public address's own gate refuses the routes before they are reached
        for method, path in (("GET", ""), ("POST", ""), ("GET", f"/{one}/output"), ("POST", f"/{one}/input"), ("PATCH", f"/{one}"),
                             ("DELETE", f"/{one}")):
            self.assertEqual(route_access.classify(self.base(sid) + path, method), route_access.DESKTOP_ONLY, (method, path))

    async def test_over_remote_access_only_with_two_step_sign_in_in_a_browser(self):
        sid = self.chat()
        one = (await self.start(sid))["id"]
        far = self.browser(base="http://192.168.1.20:8000")
        from core.auth import auth_manager
        with patch.object(auth_manager, "totp_enabled", return_value=True):
            self.assertEqual((await far.get(self.base(sid))).status_code, 403, "the flag is off")
            self.flags.update({"workspace_terminal_remote", "two_step_signin"})
            self.assertEqual((await far.get(self.base(sid))).status_code, 200)
            self.assertEqual((await far.post(f"{self.base(sid)}/{one}/input", json={"data": "x"})).status_code, 200)
            phone = await far.get(self.base(sid), headers={"Authorization": "Bearer kph_" + "a" * 40})
            self.assertEqual(phone.status_code, 403, "a paired phone's token never opens a shell")

            class Tunnel:
                def __init__(self, inner): self.inner = inner
                async def __call__(self, scope, receive, send):
                    await self.inner({**scope, remote_tunnel.TUNNEL_MARK: remote_tunnel.TUNNEL_VALUE}, receive, send)
            tunnel = httpx.AsyncClient(transport=httpx.ASGITransport(app=Tunnel(app), client=("127.0.0.1", 5)),
                                       base_url="http://127.0.0.1:8000")
            self.addAsyncCleanup(tunnel.aclose)
            self.assertEqual((await tunnel.get(self.base(sid))).status_code, 403, "never the public address")
        with patch.object(auth_manager, "totp_enabled", return_value=False):
            self.assertEqual((await far.get(self.base(sid))).status_code, 403, "two-step off for this admin")

    async def test_only_the_owner_and_only_an_admin_with_machine_access(self):
        theirs = self.chat(owner="bob")
        self.assertEqual((await self.client.post(self.base(theirs), json={})).status_code, 404)
        self.assertEqual((await self.client.get(self.base(theirs))).status_code, 404)
        sid = self.chat()
        one = (await self.start(sid))["id"]
        self.admins = {"amy", "bob"}   # an admin flag alone is not ownership
        app.dependency_overrides[require_user] = lambda: "bob"
        self.assertEqual((await self.client.post(f"{self.base(sid)}/{one}/input", json={"data": "x"})).status_code, 404)
        self.assertEqual((await self.client.patch(f"{self.base(sid)}/{one}", json={"name": "bob's"})).status_code, 404)
        self.assertEqual((await self.client.delete(f"{self.base(sid)}/{one}")).status_code, 404)
        app.dependency_overrides[require_user] = lambda: "amy"
        self.admins = set()
        self.assertEqual((await self.client.post(self.base(sid), json={})).status_code, 403)
        self.assertEqual((await self.client.patch(f"{self.base(sid)}/{one}", json={"name": "no admin"})).status_code, 403)
        self.assertEqual((await self.client.post(f"{self.base(sid)}/{one}/input", json={"data": "x"})).status_code, 403)
        self.admins = {"amy"}
        with patch.object(accounts, "has_machine_access", return_value=False):
            self.assertEqual((await self.client.post(self.base(sid), json={})).status_code, 400)
        self.assertEqual(len(FakePty.made), 1)
        self.assertFalse(FakePty.made[0].closed)
        self.assertEqual((await self.client.get(self.base(sid))).json()["terminals"][0]["name"], "Terminal 1")

    async def test_a_terminal_of_another_chat_is_not_found_and_a_made_up_root_starts_nothing(self):
        mine, other = self.chat(), self.chat()
        one = (await self.start(mine))["id"]
        self.assertEqual((await self.client.post(f"{self.base(other)}/{one}/input", json={"data": "x"})).status_code, 404)
        self.assertEqual((await self.client.patch(f"{self.base(other)}/{one}", json={"name": "x"})).status_code, 404)
        self.assertEqual((await self.client.delete(f"{self.base(other)}/{one}")).status_code, 404)
        self.assertEqual((await self.client.post(self.base(mine), json={"root": "pdeadbeef0000"})).status_code, 404)
        self.assertEqual((await self.client.post(self.base(mine), json={"root": "../.."})).status_code, 404)
        gone = self.chat(folder=fixture_path / "never-made")
        self.assertEqual((await self.client.post(self.base(gone), json={})).status_code, 404)
        self.assertEqual(len(FakePty.made), 1)

    async def test_deleting_the_chat_closes_its_terminals(self):
        sid, kept = self.chat(), self.chat()
        await self.start(sid)
        await self.start(kept)
        session_manager.delete_session(sid)
        self.assertEqual([pty.closed for pty in FakePty.made], [True, False])
        self.assertEqual((await self.client.get(self.base(sid))).status_code, 404)


if __name__ == "__main__":
    unittest.main()
