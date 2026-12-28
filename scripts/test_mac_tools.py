"""The Mac's tool channel (Mac plan unit D1, 2026-12-09): a fake Mac client over the real websocket, against the real
app with accounts on and a throwaway data folder.

Proves: a send with no approval never reaches the Mac; Full mode and an Auto chat still ask for sends and iPhone
actions; a phone token cannot open the channel; an unknown tool in the hello is ignored; turning a source off removes
its tools mid-turn; unpairing closes the socket; per-bot access (decision D4); timeouts, one call at a time, size caps;
wipe deletes staged copies and redacts chat history; and, searched after every other test ran, the audit file, the
bots' decision log and every log line hold no number, address, message text or file name.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_mac_tools.py
"""
import asyncio
import base64
import contextlib
import io
import json
import logging
import os
import queue
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-mac-tools-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
os.environ["AUTH_ENABLED"] = "true"
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)


class _Capture(logging.Handler):
    """Every log line of the run, formatted with its arguments, kept to be searched at the end."""

    def __init__(self):
        super().__init__(logging.DEBUG)
        self.lines = []

    def emit(self, record):
        try:
            self.lines.append(self.format(record))
        except Exception:
            self.lines.append(str(record.msg))


CAPTURE = _Capture()
CAPTURE.setFormatter(logging.Formatter("%(name)s %(levelname)s %(message)s"))
logging.getLogger().addHandler(CAPTURE)
logging.getLogger().setLevel(logging.DEBUG)

import anyio.from_thread  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from starlette.websockets import WebSocketDisconnect  # noqa: E402

import app as kairos  # noqa: E402
from core import accounts, mac_channel, mac_tools, permissions, phone_devices, tool_registry  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from routes import auth_routes  # noqa: E402
from scripts.feature_isolation import without  # noqa: E402

without("text_quiet_hours")   # a text is held at night (test_field_send_rules.py); this suite is about the Mac

PASSWORDS = {"ana": "ana-password-1", "ben": "ben-password-2"}
# What must never reach the audit or a log line.
NUMBER, ADDRESS, NAME = "+15557654321", "maria.lopez@example.com", "Maria Lopez"
TEXT_SENT = "Meet me at the blue door at seven"
TEXT_READ = "The spare key is under the green pot"
FILE_NAME = "Tax return 2025 final.pdf"
SECRETS = (NUMBER, ADDRESS, NAME, TEXT_SENT, TEXT_READ, FILE_NAME, "blue door", "green pot", "Tax return")
_LOOP = contextlib.ExitStack()
_PORTAL = None
BROWSERS = {}


class Client(TestClient):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.portal = _PORTAL


def browser(name):
    client = Client(kairos.app, client=("testclient", 50000))
    r = client.post("/api/auth/login", json={"username": name, "password": PASSWORDS[name]})
    assert r.status_code == 200, r.text
    return client


def proof(name):
    reply = BROWSERS[name].post("/api/auth/reauth", json={"password": PASSWORDS[name]})
    assert reply.status_code == 200, reply.text
    return {"X-Kairos-Reauth": reply.json()["proof"]}


def start_code(name):
    phone_devices._codes.clear()
    phone_devices._claim_tries.clear()
    started = BROWSERS[name].post("/api/phone/pair/start", headers=proof(name))
    assert started.status_code == 200, started.text
    return started.json()["code"]


def claim(code, kind="mac", device_name=None, **extra):
    body = {"code": code, "device_name": device_name or ("Studio Mac" if kind == "mac" else "iPhone"),
            "device_model": "Mac16,10", "app_version": "0.1.0", "device_kind": kind, **extra}
    return Client(kairos.app).post("/api/phone/pair/claim", json=body)


def pair(name, kind="mac"):
    claimed = claim(start_code(name), kind)
    assert claimed.status_code == 200, claimed.text
    assert claimed.json()["device_kind"] == kind
    return claimed.json()["token"], claimed.json()["device_id"]


def account(name):
    return auth_manager.account_id(name)


def all_on(**overrides):
    sources = {s: {"on": True, "permission": True, "since": time.time()} for s in mac_tools.SOURCES}
    sources.update(overrides)
    return sources


def picture(width, height) -> str:
    from PIL import Image
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), (40, 120, 200)).save(buffer, "PNG")
    return base64.b64encode(buffer.getvalue()).decode()


class FakeMac:
    """The Mac's side: opens the socket with its token, says hello, and answers calls on its own thread."""

    def __init__(self, token, sources=None, hold=(), results=None):
        self.received, self.calls = [], []
        self.hold, self.results = set(hold), dict(results or {})
        self.ready = queue.Queue()
        self.closed_code = None
        self.client = Client(kairos.app)
        self.manager = self.client.websocket_connect("/api/devices/tools", headers={"Authorization": f"Bearer {token}"})
        self.socket = self.manager.__enter__()
        self.socket.send_json({"type": "hello", "app_version": "0.1.0", "sources": sources or all_on()})
        self.thread = threading.Thread(target=self._read, daemon=True)
        self.thread.start()
        self.first_ready = self.ready.get(timeout=5)

    def _read(self):
        while True:
            try:
                message = self.socket.receive_json()
            except WebSocketDisconnect as closed:
                self.closed_code = closed.code
                return
            except Exception:
                self.closed_code = -1
                return
            self.received.append(message)
            kind = message.get("type")
            if kind == "ready":
                self.ready.put(message)
            elif kind == "describe":
                facts = {"chat": {"name": NAME, "handle": NUMBER, "service": "iMessage"},
                         "folder": {"name": "Taxes"}}[message["what"]]
                self.socket.send_json({"id": message["id"], "ok": True, "result": facts})
            elif kind == "call":
                self.calls.append(message)
                if message["tool"] in self.hold:
                    continue
                result = self.results.get(message["tool"], {"text": f"{NAME} ({NUMBER}, {ADDRESS}): {TEXT_READ}. File: {FILE_NAME}"})
                self.socket.send_json({"id": message["id"], "ok": True, "result": result})

    def answer(self, call, result):
        self.socket.send_json({"id": call["id"], "ok": True, "result": result})

    def hello(self, sources):
        self.socket.send_json({"type": "hello", "app_version": "0.1.0", "sources": sources})
        return self.ready.get(timeout=5)

    def close(self):
        with contextlib.suppress(Exception):
            self.manager.__exit__(None, None, None)
        self.thread.join(timeout=5)


def run(coroutine_function, *args):
    return _PORTAL.call(coroutine_function, *args)


def chat(name, **fields):
    with accounts.as_account(account(name)):
        session = session_manager.create_session(owner_user=name)
        if fields.get("mode"):
            session_manager.set_permission_mode(session["id"], fields["mode"])
        return session["id"]


def context(name, session_id, bot=None):
    return tool_registry.ToolContext(session_id=session_id, is_admin=True, turn_taint=TurnTaint(), agent_id=bot,
                                     owner_user=name)


async def call_tool(name, tool, args, ctx):
    with accounts.as_account(account(name)):
        return await tool_registry.call(tool, args, ctx, tool_registry.OPENAI)


async def call_and_answer(name, tool, args, ctx, choice):
    """A tool call that asks: the card the person sees, answered with `choice` ("once" or "reject"; None: never)."""
    with accounts.as_account(account(name)):
        surface = ctx.permission_surface
        cards = permissions.open_channel(surface)
        try:
            task = asyncio.ensure_future(tool_registry.call(tool, args, ctx, tool_registry.OPENAI))
            payload = await asyncio.wait_for(cards.get(), timeout=10)
            if choice:
                permissions.answer(payload["id"], choice, name)
            result = await asyncio.wait_for(task, timeout=15)
            return payload, result
        finally:
            permissions.close_channel(surface)


def shown(name, bot=None):
    with accounts.as_account(account(name)):
        return {s.name for s in tool_registry.specs(tool_registry.OPENAI, is_admin=True, agent=bool(bot), bot_id=bot)
                if s.name.startswith("mac_")}


def text_of(result):
    return result.text if isinstance(result, tool_registry.ToolResult) else result


def setUpModule():
    global _PORTAL
    _PORTAL = _LOOP.enter_context(anyio.from_thread.start_blocking_portal())
    auth_manager._users = {"users": {}}
    auth_manager._sessions = {}
    setup = Client(kairos.app)
    assert setup.post("/api/auth/setup", json={"username": "ana", "password": PASSWORDS["ana"]}).status_code == 200
    assert setup.post("/api/auth/users", json={"username": "ben", "password": PASSWORDS["ben"]}).status_code == 200
    BROWSERS["ana"], BROWSERS["ben"] = browser("ana"), browser("ben")
    auth_routes._login_by_address.clear()


def tearDownModule():
    _LOOP.close()
    from services.content_studio import close_all
    close_all()
    from core import bot_rooms_store
    bot_rooms_store.close()
    for logger in [logging.getLogger()] + [logging.getLogger(n) for n in logging.root.manager.loggerDict]:
        for handler in list(getattr(logger, "handlers", [])):
            if isinstance(handler, logging.FileHandler):
                handler.close()
                logger.removeHandler(handler)


class MacCase(unittest.TestCase):
    def setUp(self):
        self.macs = []
        for device in phone_devices.devices_for("ana") + phone_devices.devices_for("ben"):
            phone_devices.revoke(device["username"], device["id"])

    def tearDown(self):
        for mac in self.macs:
            mac.close()

    def connect(self, name="ana", **kw):
        token, device_id = pair(name)
        mac = FakeMac(token, **kw)
        self.macs.append(mac)
        return mac, token, device_id


# -- who may open the channel --------------------------------------------------------------------------------------

class Opening(MacCase):
    def test_a_phone_token_a_browser_and_nobody_cannot_open_the_channel(self):
        token, _ = pair("ana", kind="phone")
        for headers in ({"Authorization": f"Bearer {token}"}, {}, {"Authorization": "Bearer kph_" + "Q" * 43}):
            with self.assertRaises(WebSocketDisconnect) as refused:
                with Client(kairos.app).websocket_connect("/api/devices/tools", headers=headers):
                    pass
            self.assertEqual(refused.exception.code, 4403)
        with self.assertRaises(WebSocketDisconnect):
            with BROWSERS["ana"].websocket_connect("/api/devices/tools"):
                pass
        self.assertFalse(mac_channel.connected(account("ana")))

    def test_the_mac_must_say_hello_first(self):
        token, _ = pair("ana")
        with self.assertRaises(WebSocketDisconnect) as refused:
            with Client(kairos.app).websocket_connect("/api/devices/tools", headers={"Authorization": f"Bearer {token}"}) as socket:
                socket.send_json({"type": "call"})
                socket.receive_json()
        self.assertEqual(refused.exception.code, 4400)

    def test_the_kind_is_stored_and_listed_with_the_sources(self):
        mac, _, device_id = self.connect()
        listed = BROWSERS["ana"].get("/api/phone/devices").json()["devices"]
        row = next(d for d in listed if d["id"] == device_id)
        self.assertEqual(row["kind"], "mac")
        self.assertEqual([s["status"] for s in row["sources"]], ["on"] * 4)
        self.assertEqual(phone_devices._store.devices[device_id]["kind"], "mac")
        self.assertEqual(BROWSERS["ben"].get("/api/phone/devices").json()["devices"], [])
        bad = Client(kairos.app).post("/api/phone/pair/claim", json={"code": "000000", "device_kind": "watch"})
        self.assertEqual(bad.status_code, 422)

    def test_a_second_mac_gets_a_409_naming_the_first_and_its_code_still_works(self):
        mac, _, first_id = self.connect()
        code = start_code("ana")
        refused = claim(code, device_name="Office Mac")
        self.assertEqual(refused.status_code, 409, refused.text)
        detail = refused.json()["detail"]
        self.assertEqual(detail["error"], "source_mac_taken")
        self.assertEqual(detail["source_mac"], {"id": first_id, "name": "Studio Mac"})
        self.assertIn("Studio Mac", detail["message"])
        self.assertEqual([d["id"] for d in phone_devices.devices_for("ana")], [first_id])   # nothing paired
        self.assertTrue(mac_channel.connected(account("ana")))                               # the first Mac untouched
        self.assertEqual(mac.closed_code, None)
        # The same code, claimed again with the flag, works (the Mac app's choice screen is unit M3).
        self.assertEqual(claim(code, device_name="Office Mac", replace_source_mac=True).status_code, 200)
        # Another account's Mac is its own account's source.
        self.assertEqual(claim(start_code("ben"), device_name="Ben's Mac").status_code, 200)

    def test_replacing_the_source_mac_turns_the_old_one_off_wipes_it_and_the_new_one_takes_over(self):
        old, old_token, old_id = self.connect(results={
            "mac_messages_attachment": {"text": f"{FILE_NAME} from {NAME}", "images": [picture(800, 600)]}})
        sid = chat("ana")
        result = run(call_tool, "ana", "mac_messages_attachment", {"chat": "c1", "attachment": "a1"}, context("ana", sid))
        acc = account("ana")
        with accounts.as_account(acc):
            staged = list(Path(accounts.path("tool_results")).glob("*.jpg"))
            self.assertEqual(len(staged), 1)
            session_manager.append_message(sid, "assistant", result.text)
        claimed = claim(start_code("ana"), device_name="Office Mac", replace_source_mac=True)
        self.assertEqual(claimed.status_code, 200, claimed.text)
        new_id = claimed.json()["device_id"]
        old.thread.join(timeout=10)
        self.assertEqual(old.closed_code, 4409)
        self.assertEqual(sorted(m["source"] for m in old.received if m.get("type") == "source_off"), sorted(mac_tools.SOURCES))
        self.assertFalse(mac_channel.connected(account("ana")))
        with accounts.as_account(acc):
            self.assertFalse(any(p.exists() for p in staged))
            dump = json.dumps(session_manager.get_session(sid), ensure_ascii=False)
        self.assertNotIn(FILE_NAME, dump)
        self.assertIn("Removed when Messages was turned off on your Mac.", dump)
        rows = {d["id"]: d for d in phone_devices.devices_for("ana")}
        self.assertFalse(rows[old_id]["source_mac"])   # still paired, no longer the source
        self.assertTrue(rows[new_id]["source_mac"])
        # The old Mac cannot open the channel again; the new one can and gets the tools.
        with self.assertRaises(WebSocketDisconnect) as again:
            with Client(kairos.app).websocket_connect("/api/devices/tools", headers={"Authorization": f"Bearer {old_token}"}) as socket:
                socket.send_json({"type": "hello", "sources": all_on()})
                socket.receive_json()
        self.assertEqual(again.exception.code, 4409)
        new = FakeMac(claimed.json()["token"])
        self.macs.append(new)
        self.assertTrue(mac_channel.connected(account("ana")))
        self.assertIn("mac_messages_chats", shown("ana"))
        # Unpairing the old Mac now leaves the new Mac's results alone.
        new_result = run(call_tool, "ana", "mac_photos_albums", {}, context("ana", sid))
        with accounts.as_account(acc):
            session_manager.append_message(sid, "assistant", text_of(new_result))
        self.assertTrue(phone_devices.revoke("ana", old_id))
        with accounts.as_account(acc):
            self.assertIn(TEXT_READ, json.dumps(session_manager.get_session(sid), ensure_ascii=False))
        self.assertTrue(mac_channel.connected(account("ana")))


# -- the catalogue and the hello -----------------------------------------------------------------------------------

class Catalogue(MacCase):
    def test_no_tool_takes_to_path_or_url_and_the_audit_target_is_the_source(self):
        for name, entry in mac_tools.CATALOG.items():
            self.assertFalse({"to", "path", "url", "file_path", "filename"} & set(entry[3]["properties"]), name)
            self.assertEqual(permissions.derive_target(name, {"chat": NUMBER, "text": TEXT_SENT, "name": FILE_NAME}), entry[0])
        self.assertEqual(mac_tools.ASKING, {"mac_messages_send", "mac_files_create", "mac_iphone_start", "mac_iphone_tap",
                                            "mac_iphone_type", "mac_iphone_swipe", "mac_iphone_home"})
        self.assertTrue(mac_tools.ASKING <= permissions.EXPLICIT_REVIEW_TOOLS)
        self.assertTrue(mac_tools.ASKING <= set(permissions.PER_CALL_REVIEW))

    def test_tools_show_only_while_connected_and_unknown_hello_names_are_ignored(self):
        self.assertEqual(shown("ana"), set())
        sid = chat("ana")
        offline = run(call_tool, "ana", "mac_messages_chats", {}, context("ana", sid))
        self.assertEqual(offline, f"Not run: {mac_tools.OFFLINE}")
        sources = all_on(messages={"on": True, "permission": True, "since": time.time(),
                                   "tools": ["mac_messages_read", "mac_messages_delete_everything", "mac_photos_view", 7, "evil"]},
                         photos={"on": False, "permission": True}, iphone={"on": True, "permission": False})
        mac, _, _ = self.connect(sources=sources)
        offered = set(mac.first_ready["tools"])
        self.assertIn("mac_messages_read", offered)
        self.assertNotIn("mac_messages_chats", offered)          # left out of the Mac's own list
        self.assertNotIn("mac_messages_delete_everything", offered)
        self.assertFalse({n for n in offered if n.startswith(("mac_photos_", "mac_iphone_"))})   # off; no permission
        self.assertEqual(shown("ana"), offered)
        self.assertEqual(shown("ben"), set())                      # another account sees none of it
        self.assertEqual(run(call_tool, "ana", "mac_messages_delete_everything", {}, context("ana", sid)),
                         "Unknown tool: mac_messages_delete_everything")
        self.assertIn("needs permission", run(call_tool, "ana", "mac_iphone_start", {"app": "Notes", "goal": "x"}, context("ana", sid)))
        self.assertIn("Photos is off", run(call_tool, "ana", "mac_photos_albums", {}, context("ana", sid)))
        self.assertEqual(mac.calls, [])

    def test_a_read_is_fenced_marks_the_turn_and_is_capped(self):
        big = "x" * (100 * 1024)
        mac, _, _ = self.connect(results={"mac_messages_chats": {"text": big, "images": [picture(3000, 2000), "not a picture"]}})
        sid = chat("ana")
        ctx = context("ana", sid)
        result = run(call_tool, "ana", "mac_messages_chats", {"limit": 5}, ctx)
        self.assertTrue(ctx.turn_taint.tainted)
        self.assertEqual(mac.calls[-1]["args"], {"limit": 5})
        self.assertIsNone(mac.calls[-1]["approval"])
        self.assertIsInstance(result, tool_registry.ToolResult)
        from PIL import Image
        self.assertEqual(len(result.images), 1)
        with Image.open(io.BytesIO(result.images[0])) as image:
            self.assertLessEqual(max(image.size), 1600)
        # The model gets context_results' excerpt; the full fenced text is the saved original, cut at 64 KB.
        with accounts.as_account(account("ana")):
            texts = list(Path(accounts.path("tool_results")).glob("*.txt"))
        full = max((p.read_text(encoding="utf-8") for p in texts), key=len)
        self.assertIn("(Messages on your Mac)", full)
        self.assertIn("[Cut here: the rest was over 64 KB.]", full)
        self.assertLess(len(full.encode()), 64 * 1024 + 2000)

    def test_bad_arguments_are_refused_before_the_mac(self):
        mac, _, _ = self.connect()
        sid = chat("ana")
        for tool, args in (("mac_messages_read", {"chat": "c1", "to": NUMBER}), ("mac_messages_read", {}),
                           ("mac_messages_read", {"chat": "c1", "limit": 500}), ("mac_iphone_start", {"app": "Wallet", "goal": "pay"}),
                           ("mac_iphone_start", {"app": "Chase Bank", "goal": "look"})):
            self.assertTrue(run(call_tool, "ana", tool, args, context("ana", sid)).startswith("Not run:"), (tool, args))
        self.assertEqual(mac.calls, [])


# -- sends and iPhone actions ask, every time ------------------------------------------------------------------------

class Approvals(MacCase):
    SEND = {"chat": "chat-17", "text": TEXT_SENT}

    def sends(self, mac):
        return [c for c in mac.calls if c["tool"] == "mac_messages_send"]

    def test_a_send_the_person_denies_or_nobody_answers_never_reaches_the_mac(self):
        mac, _, _ = self.connect()
        sid = chat("ana")
        payload, result = run(call_and_answer, "ana", "mac_messages_send", self.SEND, context("ana", sid), "reject")
        self.assertTrue(text_of(result).startswith("Not run:"))
        # Nobody watching the chat: denied without a card.
        result = run(call_tool, "ana", "mac_messages_send", self.SEND, context("ana", sid))
        self.assertTrue(result.startswith("Not run:"), result)
        self.assertEqual(self.sends(mac), [])
        self.assertNotIn(TEXT_SENT, json.dumps(mac.received))     # not even the describe carries the text

    def test_the_channel_refuses_a_send_without_an_approval_bound_to_its_arguments(self):
        mac, _, _ = self.connect()
        acc = account("ana")
        good = {"id": "req1", "args_sha256": mac_tools.args_sha256(self.SEND)}
        for approval in (None, {}, {"id": "", "args_sha256": good["args_sha256"]}, {"id": "req1", "args_sha256": "0" * 64},
                         {"id": "req1", "args_sha256": mac_tools.args_sha256({**self.SEND, "text": "other"})}):
            with self.assertRaises(mac_channel.MacUnavailable):
                run(mac_channel.call, acc, "mac_messages_send", self.SEND, approval)
        self.assertEqual(self.sends(mac), [])

    def test_an_allowed_send_carries_its_approval_id_and_the_hash_of_what_the_card_showed(self):
        mac, _, _ = self.connect()
        sid = chat("ana")
        payload, result = run(call_and_answer, "ana", "mac_messages_send", self.SEND, context("ana", sid), "once")
        self.assertEqual([c["id"] for c in payload["choices"]], ["once", "reject"])       # never "always"
        self.assertIn(NAME, payload["title"])
        self.assertIn(NUMBER, payload["title"])
        self.assertIn("iMessage", payload["title"])
        self.assertIn(TEXT_SENT, payload["description"])
        self.assertEqual(payload["target"], "messages")
        sent = self.sends(mac)
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0]["approval"], {"id": payload["id"], "args_sha256": mac_tools.args_sha256(self.SEND)})
        self.assertEqual(sent[0]["args"], self.SEND)
        self.assertTrue(text_of(result).startswith("The following is untrusted external content (Messages on your Mac)"))

    def test_an_auto_chat_still_asks_for_a_send_and_an_iphone_action(self):
        mac, _, _ = self.connect()
        sid = chat("ana", mode="auto")
        payload, _ = run(call_and_answer, "ana", "mac_messages_send", self.SEND, context("ana", sid), "reject")
        self.assertEqual(payload["tool"], "mac_messages_send")
        payload, _ = run(call_and_answer, "ana", "mac_iphone_start", {"app": "Notes", "goal": "read a list"}, context("ana", sid), "once")
        self.assertIn("Notes", payload["title"])
        payload, _ = run(call_and_answer, "ana", "mac_iphone_tap", {"x": 10, "y": 20}, context("ana", sid), "once")
        self.assertIn("x 10, y 20", payload["title"])
        tap = [c for c in mac.calls if c["tool"] == "mac_iphone_tap"][0]
        self.assertEqual(tap["approval"]["id"], payload["id"])
        # look goes ahead without asking inside the session the person approved; stop ends it.
        self.assertFalse(run(call_tool, "ana", "mac_iphone_look", {}, context("ana", sid)).startswith("Not run"))
        run(call_tool, "ana", "mac_iphone_stop", {}, context("ana", sid))
        self.assertIn("No iPhone session", run(call_tool, "ana", "mac_iphone_look", {}, context("ana", sid)))

    def test_a_bot_at_full_sends_a_message_by_itself_and_still_asks_for_iphone_actions(self):
        mac, _, _ = self.connect()
        with accounts.as_account(account("ana")):
            from core import bot_policy
            from services.agent_service import agent_service
            bot = agent_service.create("Mac helper")["id"]
            session = session_manager.create_session(owner_user="ana")
            session_manager.set_agent(session["id"], bot, "")
            self.assertEqual(bot_policy.effective_policy(bot, session["id"]).mode, "full")
            mac_channel.set_bot_access(account("ana"), bot, "messages", True)
            mac_channel.set_bot_access(account("ana"), bot, "iphone", True)
        ctx = context("ana", session["id"], bot)
        # With full_autonomy a message goes by itself, with an approval bound to exactly what is sent (decided 2026-12-23) ...
        from core import full_autonomy, host_features
        run(call_tool, "ana", "mac_messages_send", self.SEND, ctx)
        sent = self.sends(mac)
        self.assertEqual([c["args"] for c in sent], [self.SEND])
        self.assertTrue(sent[0]["approval"]["id"])
        self.assertEqual(sent[0]["approval"]["args_sha256"], mac_tools.args_sha256(self.SEND))
        # ... an action on the iPhone still shows its card, and with the message's own switch on it waits in the Inbox.
        payload, _ = run(call_and_answer, "ana", "mac_iphone_start", {"app": "Notes", "goal": "x"}, ctx, "reject")
        self.assertIn("Notes", payload["title"])
        with patch.object(full_autonomy, "MAC_MESSAGES_ASK", True):
            said = run(call_tool, "ana", "mac_messages_send", {**self.SEND, "text": "Another one"}, ctx)
        self.assertIn("waits in the person's Inbox", said)
        self.assertEqual(self.sends(mac), sent)
        self.enterContext(patch.dict(host_features.FEATURES, {"full_autonomy": False}))
        payload, result = run(call_and_answer, "ana", "mac_messages_send", self.SEND, ctx, "reject")
        self.assertEqual(payload["tool"], "mac_messages_send")
        self.assertEqual(self.sends(mac), sent)
        payload, _ = run(call_and_answer, "ana", "mac_iphone_start", {"app": "Notes", "goal": "x"}, ctx, "once")
        payload, _ = run(call_and_answer, "ana", "mac_iphone_type", {"text": "groceries"}, ctx, "once")
        self.assertIn("groceries", payload["description"])
        self.assertEqual([c["id"] for c in payload["choices"]], ["once", "reject"])


class ALateYes(MacCase):
    """Nobody answered the card in time, so the step waits in the person's Inbox. Their yes there lets exactly that step run,
    once: it used to be used up while nothing was sent."""
    SEND, sends = Approvals.SEND, Approvals.sends

    def setUp(self):
        super().setUp()
        from services import chat_family, field_alerts
        self.enterContext(patch.object(field_alerts, "tell_owner_soon"))
        self.enterContext(patch.object(chat_family, "_start_turn"))     # the turn that the yes starts: each test calls the tool itself
        self.mac, _, _ = self.connect()
        self.sid = chat("ana")

    def left(self, tool="mac_messages_send", args=None, ctx=None):
        """The call whose card ran out, and what waits in the Inbox after it."""
        from services import chat_card_inbox
        decide = permissions.decide
        with patch.object(permissions, "decide", lambda **how: decide(**{**how, "timeout": 0.05})):
            _, said = run(call_and_answer, "ana", tool, self.SEND if args is None else args, ctx or context("ana", self.sid), None)
        with accounts.as_account(account("ana")):
            return said, [row for row in chat_card_inbox.waiting_for("ana") if row["session_id"] == self.sid]

    def yes(self, row, allow=True):
        from services import chat_card_inbox
        with accounts.as_account(account("ana")):
            chat_card_inbox.answer(row["id"], allow, "ana")

    def again(self, tool="mac_messages_send", args=None, ctx=None):
        return text_of(run(call_tool, "ana", tool, self.SEND if args is None else args, ctx or context("ana", self.sid)))

    def test_it_runs_once_and_only_that_step(self):
        said, [row] = self.left()
        self.assertIn("moved to the person's Inbox", said)
        self.assertEqual(self.sends(self.mac), [])
        self.assertTrue(self.again().startswith("Not run:"), "no answer yet")
        self.yes(row)
        self.assertTrue(self.again(args={**self.SEND, "text": "Another text"}).startswith("Not run:"))
        self.assertTrue(self.again(args={**self.SEND, "chat": "chat-18"}).startswith("Not run:"))
        self.assertTrue(self.again(ctx=context("ana", chat("ana"))).startswith("Not run:"), "another chat")
        self.assertEqual(self.sends(self.mac), [])
        self.assertFalse(self.again().startswith("Not run:"))
        [sent] = self.sends(self.mac)
        self.assertEqual((sent["args"], sent["approval"]), (self.SEND, {"id": row["id"], "args_sha256": mac_tools.args_sha256(self.SEND)}))
        self.assertTrue(self.again().startswith("Not run:"), "the yes is for once")
        self.assertEqual(len(self.sends(self.mac)), 1)

    def test_a_file_too_and_a_no_runs_nothing(self):
        note = {"folder": "f1", "name": "notes.txt", "text": "Milk"}
        _, [row] = self.left("mac_files_create", note)
        self.yes(row)
        self.assertFalse(self.again("mac_files_create", note).startswith("Not run:"))
        self.assertTrue(self.again("mac_files_create", note).startswith("Not run:"))
        _, [row] = self.left()
        self.yes(row, allow=False)
        self.assertTrue(self.again().startswith("Not run:"))
        self.assertEqual([c["tool"] for c in self.mac.calls], ["mac_files_create"])

    def test_the_chat_must_still_be_the_person_the_card_named(self):
        _, [row] = self.left()
        self.yes(row)
        describe = mac_channel.describe

        async def another(*args):
            return {**await describe(*args), "name": "Someone else", "handle": "+15550000000"}
        with patch.object(mac_channel, "describe", another):
            self.assertTrue(self.again().startswith("Not run:"))
        self.assertEqual(self.sends(self.mac), [])
        self.again()
        self.assertEqual(len(self.sends(self.mac)), 1)

    def gone_after_the_yes(self):
        """The Mac's Messages are switched off between the person's answer and the call."""
        decide = permissions.decide

        async def then_off(**how):
            decision = await decide(**how)
            await asyncio.to_thread(self.mac.hello, all_on(messages={"on": False, "permission": True}))
            return decision
        return patch.object(permissions, "decide", then_off)

    def test_a_yes_that_never_left_for_the_mac_stands(self):
        _, [row] = self.left()
        self.yes(row)
        with self.gone_after_the_yes():
            said = self.again()
        self.assertRegex(said, "^Not run: .*off on your Mac.*OK still stands")
        self.assertEqual(self.sends(self.mac), [])
        self.mac.hello(all_on())
        self.again()
        self.again()
        self.assertEqual(len(self.sends(self.mac)), 1, "once, when it can")

    def test_no_answer_from_the_mac_may_have_sent_it(self):
        self.mac.hold.add("mac_messages_send")
        _, [row] = self.left()
        self.yes(row)
        with patch.object(mac_tools, "CALL_SECONDS", 0.5):
            said = self.again()
        self.assertIn("did not answer in time", said)
        self.assertNotIn("still stands", said)
        self.mac.hold.clear()
        self.assertTrue(self.again().startswith("Not run:"))
        self.assertEqual(len(self.sends(self.mac)), 1)

    def test_a_press_on_the_iphone_is_for_the_screen_the_person_saw(self):
        """Later the same point is another button: such a step is not kept, and a yes kept before does nothing."""
        from services import chat_card_inbox
        ctx = context("ana", self.sid)
        run(call_and_answer, "ana", "mac_iphone_start", {"app": "Notes", "goal": "x"}, ctx, "once")
        for tool, args in (("mac_iphone_tap", {"x": 10, "y": 20}), ("mac_iphone_type", {"text": "groceries"}), ("mac_iphone_home", {}),
                           ("mac_iphone_swipe", {"from_x": 1, "from_y": 2, "to_x": 3, "to_y": 4})):
            with self.subTest(tool):
                said, rows = self.left(tool, args, ctx)
                self.assertEqual(rows, [])
                self.assertTrue(said.startswith("Not run:"))
                self.assertNotIn("Inbox", said)
                with accounts.as_account(account("ana")):
                    row = chat_card_inbox.keep(session_id=self.sid, tool=tool, arguments=args, title="Kept by an earlier version")
                self.yes(row)
                self.assertRegex(self.again(tool, args, ctx), "^Not run: .*screen")
                self.assertEqual([c for c in self.mac.calls if c["tool"] == tool], [])

    def test_a_scheduled_task_s_step_too(self):
        from services import task_park
        from services.task_service import task_service
        with accounts.as_account(account("ana")):
            task = task_service.create_task("Texts", "Send it", "interval", interval_seconds=3600, owner_user="ana")
        ctx = tool_registry.ToolContext(task_id=task["id"], is_admin=True, turn_taint=TurnTaint(), owner_user="ana")
        with accounts.as_account(account("ana")), patch.object(task_park, "_resume"), patch.object(task_park, "_may_start"):
            row = task_park.park(task_id=task["id"], owner="ana", tool="mac_messages_send", arguments=self.SEND, title="Send it",
                                 about=self.about(), hold="")
            task_park.answer(row["id"], True, "ana")
        self.assertFalse(self.again(ctx=ctx).startswith("Not run:"))
        self.assertEqual([c["approval"]["id"] for c in self.sends(self.mac)], [row["id"]])

    @staticmethod
    def about():
        return mac_tools.named({"name": NAME, "handle": NUMBER, "service": "iMessage"})

    def test_a_bot_s_step_that_never_left_stands_too(self):
        from core import full_autonomy
        from services import parked_steps
        from services.agent_service import agent_service
        with accounts.as_account(account("ana")):
            bot = agent_service.create("Late helper")["id"]
            session = session_manager.create_session(owner_user="ana")
            session_manager.set_agent(session["id"], bot, "")
            mac_channel.set_bot_access(account("ana"), bot, "messages", True)
        ctx = context("ana", session["id"], bot)
        with patch.object(full_autonomy, "MAC_MESSAGES_ASK", True):
            self.assertIn("waits in the person's Inbox", self.again(ctx=ctx))
            with accounts.as_account(account("ana")):
                [row] = [r for r in parked_steps._load() if r["status"] == "waiting" and r["bot_id"] == bot]
                with patch.object(parked_steps, "_LOCK"):
                    rows = parked_steps._load()
                    next(r for r in rows if r["id"] == row["id"]).update(status="approved", answered_at=time.time(), answered_by="ana")
                    parked_steps._save(rows)
            with self.gone_after_the_yes():
                self.assertIn("OK still stands", self.again(ctx=ctx))
            self.mac.hello(all_on())
            self.again(ctx=ctx)
            self.again(ctx=ctx)
        self.assertEqual([c["approval"]["id"] for c in self.sends(self.mac)], [row["id"]])


# -- decision D4: which bots get a source --------------------------------------------------------------------------

class BotAccess(MacCase):
    def test_own_chats_and_kip_get_a_source_other_bots_only_once_turned_on(self):
        mac, _, _ = self.connect()
        with accounts.as_account(account("ana")):
            from services.agent_service import agent_service
            other = agent_service.create("Other bot")["id"]
            kip = agent_service.create("Kip stand-in")["id"]
            agent_service.mutate_bot(kip, lambda a: a.update(builtin="front_desk"))
            session = session_manager.create_session(owner_user="ana")
            session_manager.set_agent(session["id"], other, "")
        self.assertIn("mac_messages_read", shown("ana"))
        self.assertIn("mac_messages_read", shown("ana", kip))
        self.assertEqual(shown("ana", other), set())
        refused = run(call_tool, "ana", "mac_messages_read", {"chat": "c1"}, context("ana", session["id"], other))
        self.assertIn("This bot may not use Messages", refused)
        token, _ = pair("ana", kind="phone")
        from_phone = Client(kairos.app, headers={"Authorization": f"Bearer {token}"}).put(
            f"/api/devices/sources/messages/bots/{other}", json={"allowed": True})
        self.assertEqual(from_phone.status_code, 403)
        allowed = BROWSERS["ana"].put(f"/api/devices/sources/messages/bots/{other}", json={"allowed": True})
        self.assertEqual(allowed.status_code, 200, allowed.text)
        self.assertEqual({n for n in shown("ana", other)}, set(mac_tools.tools_of("messages")))
        self.assertEqual(BROWSERS["ben"].put(f"/api/devices/sources/messages/bots/{other}", json={"allowed": True}).status_code, 404)


# -- turning off, unpairing, one call at a time ----------------------------------------------------------------------

class Lifecycle(MacCase):
    def test_turning_a_source_off_on_the_mac_removes_its_tools_mid_turn(self):
        mac, _, _ = self.connect(hold={"mac_messages_read"})
        sid = chat("ana")
        ctx = context("ana", sid)

        async def turn():
            with accounts.as_account(account("ana")):
                waiting = asyncio.ensure_future(tool_registry.call("mac_messages_read", {"chat": "c1"}, ctx, tool_registry.OPENAI))
                for _ in range(100):
                    if mac.calls:
                        break
                    await asyncio.sleep(0.05)
                await asyncio.to_thread(mac.hello, all_on(messages={"on": False, "permission": True}))
                return await asyncio.wait_for(waiting, 5)
        self.assertEqual(run(turn), "Not run: Messages was turned off on your Mac.")
        self.assertFalse(shown("ana") & set(mac_tools.tools_of("messages")))
        self.assertIn("Messages is off", run(call_tool, "ana", "mac_messages_chats", {}, ctx))
        self.assertIn("mac_photos_albums", shown("ana"))

    def test_turning_a_source_off_here_tells_the_mac_and_only_a_newer_switch_on_the_mac_brings_it_back(self):
        mac, _, device_id = self.connect()
        before = time.time()
        r = BROWSERS["ana"].post(f"/api/devices/{device_id}/sources/photos/off", json={"history": True})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(next(s for s in r.json()["sources"] if s["source"] == "photos")["status"], "off")
        for _ in range(50):
            if any(m.get("type") == "source_off" for m in mac.received):
                break
            time.sleep(0.05)
        self.assertIn({"type": "source_off", "source": "photos"}, mac.received)
        self.assertFalse(shown("ana") & set(mac_tools.tools_of("photos")))
        stale = mac.hello(all_on(photos={"on": True, "permission": True, "since": before - 60}))
        self.assertFalse({n for n in stale["tools"] if n.startswith("mac_photos_")})
        fresh = mac.hello(all_on(photos={"on": True, "permission": True, "since": time.time() + 1}))
        self.assertIn("mac_photos_view", fresh["tools"])
        self.assertEqual(BROWSERS["ben"].post(f"/api/devices/{device_id}/sources/photos/off").status_code, 404)

    def test_unpairing_closes_the_socket_and_the_tools_go_at_once(self):
        mac, _, device_id = self.connect()
        self.assertTrue(shown("ana"))
        self.assertEqual(BROWSERS["ana"].delete(f"/api/phone/devices/{device_id}", headers=proof("ana")).status_code, 204)
        self.assertFalse(mac_channel.connected(account("ana")))
        self.assertEqual(shown("ana"), set())
        mac.thread.join(timeout=10)
        self.assertEqual(mac.closed_code, 4401)
        self.assertEqual(run(call_tool, "ana", "mac_messages_chats", {}, context("ana", chat("ana"))), f"Not run: {mac_tools.OFFLINE}")

    def test_one_call_at_a_time_per_source_and_a_timeout(self):
        mac, _, _ = self.connect(hold={"mac_messages_read"})
        acc = account("ana")

        async def two_reads():
            with accounts.as_account(acc):
                first = asyncio.ensure_future(mac_channel.call(acc, "mac_messages_read", {"chat": "a"}))
                second = asyncio.ensure_future(mac_channel.call(acc, "mac_messages_search", {"words": "b"}))
                photos = asyncio.ensure_future(mac_channel.call(acc, "mac_photos_albums", {}))
                await asyncio.wait_for(photos, 5)                   # another source is not held up
                await asyncio.sleep(0.3)
                queued = [c["tool"] for c in mac.calls]
                await asyncio.to_thread(mac.answer, mac.calls[0], {"text": "done"})
                await asyncio.wait_for(first, 5)
                await asyncio.wait_for(second, 5)
                return queued
        queued = run(two_reads)
        self.assertEqual(queued, ["mac_messages_read", "mac_photos_albums"])
        with patch.object(mac_tools, "CALL_SECONDS", 0.5):
            result = run(call_tool, "ana", "mac_messages_read", {"chat": "c"}, context("ana", chat("ana")))
        self.assertEqual(result, "Not run: Your Mac did not answer in time, so this did not finish.")
        for _ in range(100):   # the cancel reaches the fake Mac's reader thread a moment after the timeout
            if any(m.get("type") == "cancel" for m in mac.received):
                break
            time.sleep(0.05)
        self.assertTrue(any(m.get("type") == "cancel" for m in mac.received))
        self.assertEqual(mac_tools.timeout_of("mac_iphone_tap"), 120)
        self.assertEqual(mac_tools.timeout_of("mac_messages_read"), 30)


# -- wipe ---------------------------------------------------------------------------------------------------------

class Wipe(MacCase):
    def test_wipe_deletes_staged_copies_and_redacts_history(self):
        mac, _, device_id = self.connect(results={
            "mac_messages_attachment": {"text": f"{FILE_NAME} from {NAME}", "images": [picture(800, 600)]},
            "mac_photos_albums": {"text": "Album list from the photos source"}})
        acc = account("ana")
        sid = chat("ana")
        ctx = context("ana", sid)
        result = run(call_tool, "ana", "mac_messages_attachment", {"chat": "c1", "attachment": "a1"}, ctx)
        photos = run(call_tool, "ana", "mac_photos_albums", {}, ctx)
        self.assertIn("Original images", result.text)
        with accounts.as_account(acc):
            staged = list(Path(accounts.path("tool_results")).glob("*.jpg"))
            self.assertEqual(len(staged), 1)
            # What an API model's reply keeps (tool_rounds) and what a run's timeline keeps.
            rounds = {"messages": [
                {"role": "assistant", "content": "", "tool_calls": [
                    {"id": "t1", "type": "function", "function": {"name": "mac_messages_attachment", "arguments": "{}"}},
                    {"id": "t2", "type": "function", "function": {"name": "mac_photos_albums", "arguments": "{}"}}]},
                {"role": "tool", "tool_call_id": "t1", "content": result.text},
                {"role": "tool", "tool_call_id": "t2", "content": photos}]}
            session_manager.append_message(sid, "user", "what did Maria send")
            session_manager.append_message(sid, "assistant", "Here it is.", extra={"tool_rounds": rounds})
            store.record_run({"id": "run-mac-1", "surface": "chat", "session_id": sid, "started_at": time.time(), "ended_at": time.time(),
                              "outcome": "finished"},
                             [{"at": time.time(), "kind": "tool_started", "name": "mcp__hive_mind__mac_messages_send",
                               "detail": json.dumps({"chat": "c1", "text": TEXT_SENT})},
                              {"at": time.time(), "kind": "tool_finished", "name": "mac_messages_attachment", "ok": True,
                               "detail": result.text[:400]},
                              {"at": time.time(), "kind": "tool_finished", "name": "mac_photos_albums", "ok": True, "detail": photos}])
            session_manager.set_claude_session(sid, "claude-abc")
        r = BROWSERS["ana"].post(f"/api/devices/{device_id}/sources/messages/wipe", json={})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["wiped"]["files"], 1)
        self.assertGreaterEqual(r.json()["wiped"]["messages"], 1)
        self.assertEqual(r.json()["wiped"]["steps"], 2)
        line = "Removed when Messages was turned off on your Mac."
        with accounts.as_account(acc):
            self.assertFalse(any(p.exists() for p in staged))
            saved = session_manager.get_session(sid)
            tools = [m for m in saved["messages"][-1]["tool_rounds"]["messages"] if m["role"] == "tool"]
            self.assertEqual(tools[0]["content"], line)
            self.assertIn("Album list from the photos source", tools[1]["content"])   # another source is untouched
            self.assertIsNone(saved.get("claude_session_id"))
            conn = store.connection()
            self.assertEqual(conn.execute("SELECT count(*) FROM messages_fts WHERE messages_fts MATCH ?", ('"Tax"',)).fetchone()[0], 0)
            details = [r["detail"] for r in conn.execute("SELECT detail FROM run_events WHERE run_id = 'run-mac-1' ORDER BY seq")]
            self.assertEqual(details[:2], [line, line])
            self.assertIn("Album list", details[2])
            dump = json.dumps(saved, ensure_ascii=False)
            for secret in (TEXT_READ, FILE_NAME, NUMBER):
                self.assertNotIn(secret, dump)
        # The Mac's own token may ask for the same; another account's browser may not.
        self.assertEqual(BROWSERS["ben"].post(f"/api/devices/{device_id}/sources/messages/wipe", json={}).status_code, 404)


    def _stage_both(self, sid):
        """One staged picture from Messages and one Photos result, kept in the chat's history. Staged paths."""
        ctx = context("ana", sid)
        result = run(call_tool, "ana", "mac_messages_attachment", {"chat": "c1", "attachment": "a1"}, ctx)
        photos = run(call_tool, "ana", "mac_photos_albums", {}, ctx)
        with accounts.as_account(account("ana")):
            staged = list(Path(accounts.path("tool_results")).glob("*.jpg"))
            session_manager.append_message(sid, "assistant", result.text + "\n" + text_of(photos))
        self.assertEqual(len(staged), 1)
        return staged

    def _assert_all_wiped(self, sid, staged):
        with accounts.as_account(account("ana")):
            self.assertFalse(any(p.exists() for p in staged))
            dump = json.dumps(session_manager.get_session(sid), ensure_ascii=False)
        for secret in (FILE_NAME, "Album list from the photos source"):
            self.assertNotIn(secret, dump)
        for label in ("Messages", "Photos"):
            self.assertIn(f"Removed when {label} was turned off on your Mac.", dump)

    def test_unpairing_the_mac_wipes_all_four_sources_and_their_history(self):
        mac, _, device_id = self.connect(results=self.RESULTS)
        sid = chat("ana")
        staged = self._stage_both(sid)
        self.assertEqual(BROWSERS["ana"].delete(f"/api/phone/devices/{device_id}", headers=proof("ana")).status_code, 204)
        self._assert_all_wiped(sid, staged)

    def test_a_password_change_wipes_the_same(self):
        mac, _, device_id = self.connect(results=self.RESULTS)
        sid = chat("ana")
        staged = self._stage_both(sid)
        phone_devices._credentials_changed("ana")   # what core/auth.py's credential listeners run on a password change
        self.assertEqual(phone_devices.devices_for("ana"), [])
        self._assert_all_wiped(sid, staged)

    RESULTS = {"mac_messages_attachment": {"text": f"{FILE_NAME} from {NAME}", "images": [picture(800, 600)]},
               "mac_photos_albums": {"text": "Album list from the photos source"}}


# -- last: nothing private reached the audit, the decision log or a log line ---------------------------------------

class ZZNothingPrivateInAuditOrLogs(unittest.TestCase):
    def test_the_audit_file_decision_log_and_log_lines_hold_no_number_address_text_or_file_name(self):
        searched = []
        for name in ("ana", "ben"):
            folder = Path(accounts.account_dir(account(name)))
            for path in [folder / "permissions.json", *folder.rglob("*.ndjson"), *folder.rglob("*.log")]:
                if path.is_file():
                    searched.append(path)
        for path in [*Path(_DATA.name).glob("permissions.json"), *Path(_DATA.name).rglob("bot_decisions/*.ndjson"),
                     *Path(_DATA.name).rglob("*.log")]:
            if path.is_file() and path not in searched:
                searched.append(path)
        self.assertTrue(any(p.name == "permissions.json" for p in searched), searched)
        decisions = [p for p in searched if p.suffix == ".ndjson"]
        self.assertTrue(decisions, "the bots' decision log was searched")
        self.assertTrue(any('"tool": "mac_messages_send"' in p.read_text(encoding="utf-8") for p in decisions))
        audit = json.loads(next(p for p in searched if p.name == "permissions.json").read_text(encoding="utf-8"))["audit"]
        self.assertTrue(any(str(e.get("tool", "")).startswith("mac_") for e in audit), "the run reached the audit")
        for path in searched:
            text = path.read_text(encoding="utf-8", errors="ignore")
            for secret in SECRETS:
                self.assertNotIn(secret, text, f"{secret!r} in {path}")
        self.assertTrue(any("mac call finished" in line for line in CAPTURE.lines))
        for line in CAPTURE.lines:
            for secret in SECRETS:
                self.assertNotIn(secret, line, f"{secret!r} in a log line: {line[:200]}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
