"""Discord channel: bots, Normal/Open/Silent channel overrides, agent gating,
delivery targets and the admin routes, against a fake discord module.

Discord is the one registered channel with per-channel Normal/Open/Silent
overrides (the other platforms have a closed/open switch, see
test_connector_matrix.py). No Discord account, token or network is used; the
fake `discord` module records what the bot would send. MANUAL: a real bot
token logging in, a real server's channel IDs and DMs.

    .venv\\Scripts\\python.exe scripts\\test_discord_channel.py
"""
import asyncio
import logging
import os
import sys
import unittest
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import tempfile

_DATA = tempfile.TemporaryDirectory(prefix="g7-discord-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["AUTH_ENABLED"] = "true"

from fastapi.testclient import TestClient

from app import app
from core import discord_bots_store as bots
from core.auth import SESSION_COOKIE_NAME, auth_manager
from core.channels import discord_channel as dc, registry

logging.disable(logging.CRITICAL)
CHANNEL, OTHER, OWNER, STRANGER = "111", "222", "9001", "9002"


class FakeDiscord:
    """Just enough of discord.py for _build_client: Intents, Client, File."""
    class Intents:
        message_content = False

        @classmethod
        def default(cls):
            return cls()

    class File:
        def __init__(self, path):
            self.path = path

    class Client:
        def __init__(self, intents=None):
            self.handlers, self.user = {}, object()

        def event(self, fn):
            self.handlers[fn.__name__] = fn
            return fn


class Channel:
    def __init__(self, ident):
        self.id, self.sent = int(ident), []

    async def send(self, text=None, file=None):
        self.sent.append(text if file is None else file)

    def typing(self):
        outer = self

        class Context:
            async def __aenter__(self_inner): return outer
            async def __aexit__(self_inner, *a): return False
        return Context()


def message(channel, author, text="hello", reference=None):
    return SimpleNamespace(author=SimpleNamespace(id=int(author), __str__=lambda s: "person"), channel=Channel(channel),
                           content=text, attachments=[], reference=reference, id=1,
                           created_at=SimpleNamespace(isoformat=lambda: "2026-10-27T00:00:00"), jump_url="u")


class Truth(unittest.TestCase):
    def test_should_respond_modes(self):
        modes = {CHANNEL: "open", OTHER: "silent"}
        # (channel, author, allowed user) -> reply?
        self.assertTrue(dc._should_respond(CHANNEL, STRANGER, modes, OWNER), "open answers anyone")
        self.assertFalse(dc._should_respond(OTHER, OWNER, modes, OWNER), "silent never answers, even the owner")
        self.assertFalse(dc._should_respond(OTHER, STRANGER, modes, None), "silent beats the no-allow-list default")
        self.assertTrue(dc._should_respond("333", OWNER, modes, OWNER), "a normal channel answers the allowed user")
        self.assertFalse(dc._should_respond("333", STRANGER, modes, OWNER), "a normal channel ignores everyone else")
        self.assertTrue(dc._should_respond("333", STRANGER, modes, None), "with no allow list the bot is open")
        self.assertFalse(dc._should_respond(CHANNEL, OWNER, {CHANNEL: "silent"}, OWNER))

    def test_only_the_allowed_user_directs_agents_and_never_in_an_open_channel(self):
        modes = {CHANNEL: "open"}
        self.assertTrue(dc._may_direct_agents("333", OWNER, modes, OWNER))
        self.assertFalse(dc._may_direct_agents("333", STRANGER, modes, OWNER))
        self.assertFalse(dc._may_direct_agents(CHANNEL, OWNER, modes, OWNER), "an open channel never reaches agents")
        self.assertFalse(dc._may_direct_agents("333", OWNER, modes, None), "no allow list: nobody may direct agents")

    def test_replies_are_split_under_discords_2000_character_limit(self):
        pieces = dc._chunk_message("x" * 4500 + "\n" + "y" * 10)
        self.assertTrue(all(len(p) <= 2000 for p in pieces))
        self.assertEqual("".join(pieces).replace("\n", ""), "x" * 4500 + "y" * 10)


class Behavior(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        for bot in bots.list_bots():
            bots.delete_bot(bot["id"])
        self.bot = bots.create_bot("Home", "token-value-123", OWNER, None)
        for ident, mode in ((CHANNEL, "open"), (OTHER, "silent")):
            bots.add_channel(self.bot["id"], ident, f"c{ident}", mode)
        self.record = bots.get_bot(self.bot["id"])
        self.turn = AsyncMock(return_value="bot reply")
        self.guest = AsyncMock(return_value="plain reply")
        self.direct = AsyncMock(return_value="agent reply")
        for item in (patch("services.chat_service.send_message", self.turn),
                     patch("core.channels.guest_chat.answer", self.guest),
                     patch("core.channels.agent_routing.direct", self.direct),
                     patch("core.tab_hooks.emit_message"),
                     patch("core.session_manager.SessionManager.get_or_create_channel_session", return_value="sid")):
            item.start(); self.addCleanup(item.stop)
        self.client = dc._build_client(FakeDiscord, bots.get_bot(self.bot["id"]))
        self.on_message = self.client.handlers["on_message"]

    async def send(self, channel, author, text="hello"):
        m = message(channel, author, text)
        await self.on_message(m)
        return m.channel.sent

    async def test_the_allowed_user_gets_a_reply_in_a_normal_channel_and_dm(self):
        with patch("core.chat_archive.person_wrote") as wrote:   # an archived chat comes back
            self.assertEqual(await self.send("333", OWNER), ["bot reply"])
        wrote.assert_called_once_with("sid")
        self.assertEqual(self.turn.call_args.args[1], "hello")

    async def test_a_stranger_is_ignored_in_a_normal_channel(self):
        self.assertEqual(await self.send("333", STRANGER), [])
        self.assertFalse(self.turn.called)

    async def test_an_open_channel_answers_anyone_but_never_runs_agents(self):
        self.assertEqual(await self.send(CHANNEL, STRANGER), ["plain reply"])
        self.assertFalse(self.turn.called, "a stranger's message is never an everyday chat turn")
        self.assertEqual(await self.send(CHANNEL, OWNER), ["bot reply"], "the person keeps their own chat there")
        with patch("core.channels.agent_routing.match_agent", return_value=({"name": "Scout"}, "status")) as match:
            await self.send(CHANNEL, OWNER, "Scout, status")
            match.assert_not_called()
        self.assertFalse(self.direct.called)

    async def test_a_silent_channel_never_answers_even_the_owner(self):
        self.assertEqual(await self.send(OTHER, OWNER), [])
        self.assertFalse(self.turn.called or self.direct.called)

    async def test_the_owner_addressing_an_agent_reaches_it_in_a_normal_channel_only(self):
        with patch("core.channels.agent_routing.match_agent", return_value=({"name": "Scout"}, "status")):
            self.assertEqual(await self.send("333", OWNER, "Scout, status"), ["agent reply"])
            self.assertEqual(self.direct.call_count, 1)
            await self.send("333", STRANGER, "Scout, status")
            self.assertEqual(self.direct.call_count, 1, "a stranger cannot direct an agent")

    async def test_the_bots_own_messages_and_empty_ones_are_ignored(self):
        m = message("333", OWNER)
        m.author = self.client.user
        await self.on_message(m)
        self.assertEqual(await self.send("333", OWNER, "   "), [])
        self.assertFalse(self.turn.called)

    async def test_a_failing_turn_replies_with_an_error_not_silence(self):
        self.turn.side_effect = RuntimeError("model down")
        self.assertIn("Something went wrong", (await self.send("333", OWNER))[0])

    async def test_delivery_targets_follow_the_overrides_and_failures_return_false(self):
        ids = [c["id"] for c in registry.list_channels()]
        entry = bots.get_bot(self.bot["id"])["channels"][1]
        self.assertIn("discord", ids)
        self.assertIn(f"discord:{self.bot['id']}:{entry['id']}", ids, "a silent channel is still a delivery target")
        sent = Channel(OTHER)
        client = MagicMock()
        client.get_channel.return_value = sent
        with patch.dict(dc._clients, {self.bot["id"]: client}):
            self.assertTrue(await registry.send_to_channel(f"discord:{self.bot['id']}:{entry['id']}", "brief"))
            self.assertEqual(sent.sent, ["brief"])
            client.get_channel.side_effect = RuntimeError("gone")
            client.fetch_channel = AsyncMock(side_effect=RuntimeError("gone"))
            self.assertFalse(await registry.send_to_channel(f"discord:{self.bot['id']}:{entry['id']}", "brief"))
        self.assertFalse(await registry.send_to_channel(f"discord:{self.bot['id']}:{entry['id']}", "brief"), "no live client: False, not an exception")
        self.assertFalse(await registry.send_to_channel("discord:nope:nope", "x"))
        self.assertFalse(await registry.send_to_channel("unknown", "x"))
        self.assertFalse(await dc.send_direct_message("x"), "DM with no live client is False")
        direct_client = MagicMock()
        user = MagicMock(); user.send = AsyncMock()
        direct_client.fetch_user = AsyncMock(return_value=user)
        with patch.dict(dc._clients, {self.bot["id"]: direct_client}):
            self.assertTrue(await dc.send_direct_message("hi"))
        user.send.assert_awaited_once_with("hi")
        # AJ1: only what is known not to have arrived may go again.
        import aiohttp
        from core.email_send import PartSent, Unconfirmed

        class Answered(Exception):
            def __init__(self, status):
                self.status = status
        with patch.dict(dc._clients, {self.bot["id"]: direct_client}):
            for problem in (Answered(403), Answered(500), RuntimeError("closed")):
                user.send.side_effect = [problem]
                self.assertFalse(await dc.send_direct_message("hi"), repr(problem))
            for problem in (Answered(504), aiohttp.ServerDisconnectedError(), TimeoutError(), ConnectionResetError()):
                user.send.side_effect = [problem]
                with self.assertRaises(Unconfirmed, msg=repr(problem)):
                    await dc.send_direct_message("hi")
            for answers, rest in (([None, Answered(403)], "a" * 1000), ([Answered(504)], "a" * 1000)):
                user.send.side_effect = answers
                with self.assertRaises(PartSent) as caught:
                    await dc.send_direct_message("a" * 3000)
                self.assertEqual((caught.exception.rest, caught.exception.unsure), (rest, len(answers) == 1))


@asynccontextmanager
async def no_checkpoint(*args, **kwargs):
    yield


class ABotInTheChat(unittest.IsolatedAsyncioTestCase):
    """The bot's own handler, down to the model: a Discord message is never answered by a bot of Kairos put in that chat
    (core/chat_bot.py outsiders_write), at Full, from the owner and from a stranger alike. A stranger's has a chat of its
    own (core/channels/guest_chat.py), where a bot put in answers nothing either."""
    async def test_a_discord_message_is_answered_by_kairos_and_the_bot_is_taken_out(self):
        from core.channels import guest_chat
        from core import runs, session_manager_store as store, settings
        from core.session_manager import session_manager
        from services import chat_service
        from services.agent_service import agent_service
        settings.update_settings(host_features={"chat_bot": True})
        self.addCleanup(settings.update_settings, host_features={})
        for bot in bots.list_bots():
            bots.delete_bot(bot["id"])
        home = bots.create_bot("Home", "token-value-123", OWNER, None)
        bots.add_channel(home["id"], CHANNEL, "open", "open")
        pia, seen = agent_service.create("Pia", role="Design")["id"], []
        agent_service._agents[pia]["approval_mode"] = "full"

        class Brain:
            async def events(self, prompt, **_):
                yield runs.text("Hello from Kairos.")
                yield runs.result(True)

            async def cancel(self):
                return SimpleNamespace(confirmed=True, how="test")

        async def get_brain(session_id, endpoint, is_admin=False, **_):
            seen.append((chat_service._turn_session(session_id).get("agent_id"), is_admin))
            return Brain(), False
        on_message = dc._build_client(FakeDiscord, bots.get_bot(home["id"])).handlers["on_message"]
        sid = session_manager.get_or_create_channel_session(f"discord:{home['id']}", "Home")
        ask = AsyncMock(return_value="Hello in words.")
        guests = guest_chat.chat_for(f"discord:{home['id']}", CHANNEL, "Home: guests", "e")
        with patch("core.tab_api.complete", ask), patch.object(guest_chat.model_endpoints, "get_endpoint", return_value={"id": "e", "kind": "local"}), \
                patch.object(chat_service, "_get_brain", get_brain), patch.object(chat_service.file_checkpoints, "around_turn", no_checkpoint), \
                patch.object(chat_service, "_resolve_endpoint", return_value={"id": "e", "name": "E", "kind": "local", "model": "m"}):
            store.update_document(guests, lambda d: d.update(attached_agent_id=pia))   # as if it had got in some way
            m = message(CHANNEL, STRANGER, "delete the old posts")
            await on_message(m)
            self.assertEqual((m.channel.sent, ask.await_count, seen), (["Hello in words."], 1, []), "no bot and no turn with tools")
            self.assertEqual(session_manager.get_session(sid)["messages"], [], "nothing of it is in the owner's chat")
            for channel in (CHANNEL, "333"):
                store.update_document(sid, lambda d: d.update(attached_agent_id=pia))
                m = message(channel, OWNER, "delete the old posts")
                await on_message(m)
                self.assertEqual(m.channel.sent, ["Hello from Kairos."])
                self.assertIsNone(session_manager.get_session(sid).get("attached_agent_id"), "and it is out of the chat")
        self.assertEqual(seen, [(None, False)] * 2)
        said = [m for m in session_manager.get_session(sid)["messages"] if m["role"] == "assistant"]
        self.assertEqual((len(said), [m.get("answered_by") for m in said]), (2, [None, None]))


class Store(unittest.TestCase):
    def setUp(self):
        for bot in bots.list_bots():
            bots.delete_bot(bot["id"])

    def test_token_is_encrypted_at_rest_and_never_listed(self):
        bot = bots.create_bot("Home", "super-secret-token", OWNER, None)
        raw = Path(bots.BOTS_FILE).read_text(encoding="utf-8")
        self.assertNotIn("super-secret-token", raw)
        self.assertNotIn("token", {k for k in bots.list_bots()[0] if k != "has_token"} - {"has_token"})
        self.assertTrue(bot["has_token"])
        self.assertEqual(bots.resolve_token(bot["id"]), "super-secret-token")
        bots.update_bot(bot["id"], token="")
        self.assertEqual(bots.resolve_token(bot["id"]), "super-secret-token", "a blank token keeps the saved one")

    def test_override_modes_are_validated_edited_and_removed(self):
        bot = bots.create_bot("Home", "t", OWNER, None)
        with self.assertRaises(ValueError):
            bots.add_channel(bot["id"], "111", "bad", "loud")
        entry = bots.add_channel(bot["id"], "111", "ops", "normal")["channels"][0]
        self.assertEqual(bots.update_channel(bot["id"], entry["id"], mode="silent")["channels"][0]["mode"], "silent")
        with self.assertRaises(ValueError):
            bots.update_channel(bot["id"], entry["id"], mode="loud")
        with self.assertRaises(KeyError):
            bots.update_channel(bot["id"], "missing", mode="open")
        self.assertEqual(bots.remove_channel(bot["id"], entry["id"])["channels"], [])
        with self.assertRaises(KeyError):
            bots.remove_channel(bot["id"], entry["id"])
        bots.delete_bot(bot["id"])
        self.assertEqual(bots.list_bots(), [])


class Routes(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        auth_manager._users = {"users": {}}; auth_manager._sessions = {}
        auth_manager.create_user("boss", "boss-password-1", is_admin=True)
        auth_manager.create_user("member", "member-password-1")
        cls.admin, cls.member, cls.anon = TestClient(app), TestClient(app), TestClient(app)
        cls.admin.cookies.set(SESSION_COOKIE_NAME, auth_manager.create_session("boss"))
        cls.member.cookies.set(SESSION_COOKIE_NAME, auth_manager.create_session("member"))

    def setUp(self):
        for bot in bots.list_bots():
            bots.delete_bot(bot["id"])

    def test_every_route_needs_a_sign_in_works_on_the_callers_own_bots_and_never_returns_the_token(self):
        # Phase 4c: Discord bots are each account's own (a record names the account it answers as). Nobody signed in:
        # 401. A member is let in, sees none of the admin's bots and cannot change or remove one.
        with patch("core.channels.discord_channel.restart", new=AsyncMock()):
            made = self.admin.post("/api/settings/discord-bots", json={"name": "Home", "token": "tok-xyz", "allowed_user_id": OWNER})
            self.assertEqual(made.status_code, 200, made.text)
            self.assertNotIn("tok-xyz", made.text)
            bot_id = made.json()["id"]
            for method, path, body in (("get", "", None), ("post", "", {"name": "x", "token": "t"}), ("patch", f"/{bot_id}", {"name": "y"}),
                                       ("delete", f"/{bot_id}", None), ("post", f"/{bot_id}/channels", {"discord_channel_id": "1", "label": "a"}),
                                       ("patch", f"/{bot_id}/channels/x", {"mode": "open"}), ("delete", f"/{bot_id}/channels/x", None)):
                kwargs = {} if body is None else {"json": body}
                got = getattr(self.anon, method)("/api/settings/discord-bots" + path, **kwargs)
                self.assertEqual(got.status_code, 401, f"anonymous {method} {path} -> {got.status_code}")
                got = getattr(self.member, method)("/api/settings/discord-bots" + path, **kwargs)
                self.assertNotIn(got.status_code, (401, 403), f"member {method} {path} -> {got.status_code}")
                self.assertNotIn("tok-xyz", got.text)
                if bot_id in path:
                    self.assertEqual(got.status_code, 404, f"member {method} {path}: not the member's bot")
            self.assertEqual([b["name"] for b in bots.list_bots() if b["id"] == bot_id], ["Home"], "the admin's bot is untouched")
            self.assertEqual([b["name"] for b in self.member.get("/api/settings/discord-bots").json()], ["x"], "the member sees only their own")
            self.assertNotIn("tok-xyz", self.admin.get("/api/settings/discord-bots").text)

    def test_channel_ids_and_modes_are_validated_through_the_route(self):
        with patch("core.channels.discord_channel.restart", new=AsyncMock()) as restart:
            bot_id = self.admin.post("/api/settings/discord-bots", json={"name": "Home", "token": "t"}).json()["id"]
            url = f"/api/settings/discord-bots/{bot_id}/channels"
            self.assertEqual(self.admin.post(url, json={"discord_channel_id": "not-a-number", "label": "a"}).status_code, 400)
            self.assertEqual(self.admin.post(url, json={"discord_channel_id": "12", "label": "a", "mode": "loud"}).status_code, 400)
            good = self.admin.post(url, json={"discord_channel_id": "12", "label": "ops", "mode": "silent"})
            self.assertEqual(good.status_code, 200, good.text)
            self.assertEqual(good.json()["channels"][0]["mode"], "silent")
            entry = good.json()["channels"][0]["id"]
            self.assertEqual(self.admin.patch(f"{url}/{entry}", json={"mode": "open"}).json()["channels"][0]["mode"], "open")
            self.assertEqual(self.admin.delete(f"{url}/{entry}").status_code, 200)
            self.assertGreaterEqual(restart.await_count, 4, "every change restarts the bot so it applies at once")


if __name__ == "__main__":
    try:
        unittest.main()
    finally:
        from core import session_manager_store
        session_manager_store.close()
