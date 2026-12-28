"""Whose message on Discord or a messaging connector counts as the owner's own (core/channels/agent_routing.py direct `theirs`):
only one the platform proves is from the person who set the channel up, in a conversation with nobody else
in it. Never another sender, a group or a server's channel, a channel open to strangers, a forwarded message, or a channel whose
sender can be written by anybody. No account, network or model is used.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_owners_channel_message.py
"""
import asyncio
import contextlib
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-owners-message-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core.channels import agent_routing, discord_channel, guest_chat  # noqa: E402
from core.connectors import KINDS  # noqa: E402
from core.connectors.base import Inbound  # noqa: E402
from core.connectors.hub import Hub  # noqa: E402

OWNER, OTHER = "9001", "9002"
SCOUT = {"id": "scout", "name": "Scout"}


class Case(unittest.TestCase):
    def setUp(self):
        self.marks = []

        async def direct(*_, theirs=False, **__):
            self.marks.append(theirs)
            return "done"
        for item in (patch.object(agent_routing, "direct", direct),
                     patch.object(agent_routing, "match_agent", lambda text: (SCOUT, text[7:]) if text.startswith("Scout, ") else None),
                     patch.object(guest_chat, "answer", AsyncMock(return_value="plain")), patch("core.tab_hooks.emit_message"),
                     patch("services.chat_service.send_message", AsyncMock(return_value="a chat"))):
            item.start()
            self.addCleanup(item.stop)


class OnAConnector(Case):
    def says(self, *, kind="telegram", sender=OWNER, private=True, allowed=(OWNER,), is_open=False, to=""):
        """[whether it counts as the owner's], or [] when no bot was reached."""
        self.marks.clear()
        hub = Hub(KINDS)
        record = {"id": "c1", "kind": kind, "name": "Home", "owner_account": None, "allowed_senders": list(allowed), "open": is_open,
                  "settings": {KINDS[kind].target_field: to} if to else {}, "model_endpoint_id": None}
        adapter = KINDS[kind](record, {}, hub)
        with patch.object(type(adapter), "send", AsyncMock()), patch.object(type(adapter), "default_target", to):
            asyncio.run(hub._receive(adapter, Inbound(conversation=sender, sender=sender, text="Scout, write it down", private=private)))
        return self.marks[:]

    def test_the_owner_alone_with_it(self):
        self.assertEqual(self.says(), [True])

    def test_nobody_else(self):
        self.assertEqual(self.says(private=False), [False], "others may be in it")
        self.assertEqual(self.says(sender=OTHER), [], "not let in at all")
        self.assertEqual(self.says(is_open=True), [], "open to strangers: no bot is reached, by the owner neither")
        self.assertEqual(self.says(sender=OTHER, is_open=True), [])

    def test_when_several_people_may_write(self):
        both = (OWNER, OTHER)
        self.assertEqual(self.says(allowed=both), [False], "nothing says which of them is the owner")
        self.assertEqual(self.says(allowed=both, to=OWNER), [True], "the one Kairos itself writes to")
        self.assertEqual(self.says(allowed=both, to=OWNER, sender=OTHER), [False])


class WhatAPlatformSays(unittest.TestCase):
    """Private only when the platform says so, and only where a sender cannot be made up."""

    def got(self, kind, **settings):
        hub = SimpleNamespace(inbound=[])
        hub.receive = AsyncMock(side_effect=lambda _, message: hub.inbound.append(message))
        hub.spawn = lambda _, message: hub.inbound.append(message)
        adapter = KINDS[kind]({"id": "c1", "kind": kind, "name": "Home", "settings": settings, "allowed_senders": [OWNER]}, {}, hub)
        return adapter, hub.inbound

    def test_telegram(self):
        adapter, _ = self.got("telegram")

        def private(**more):
            message = {"message_id": 1, "from": {"id": 9001}, "chat": {"id": 9001, "type": "private"}, "text": "Scout, hi", **more}
            return asyncio.run(adapter._inbound(message, None, "t")).private
        self.assertTrue(private())
        for name, more in (("a group", {"chat": {"id": -5, "type": "group"}}), ("a supergroup", {"chat": {"id": -5, "type": "supergroup"}}),
                           ("a channel", {"chat": {"id": -5, "type": "channel"}}), ("not said", {"chat": {"id": 9001}}),
                           ("forwarded", {"forward_origin": {"type": "user"}}), ("forwarded, as older servers say it", {"forward_date": 1}),
                           ("put in through another bot", {"via_bot": {"id": 7, "is_bot": True}})):
            with self.subTest(name):
                self.assertFalse(private(**more))

    def test_signal(self):
        adapter, _ = self.got("signal")
        said = {"sourceNumber": "+1", "dataMessage": {"message": "Scout, hi"}}
        self.assertTrue(adapter._inbound(said, "+2").private)
        self.assertFalse(adapter._inbound({**said, "dataMessage": {"message": "Scout, hi", "groupInfo": {"groupId": "g"}}}, "+2").private)

    def test_slack(self):
        adapter, _ = self.got("slack")
        api = SimpleNamespace(get=AsyncMock(side_effect=RuntimeError("offline")))
        for kind, private in (("im", True), ("mpim", False), ("channel", False), ("group", False), (None, False)):
            with self.subTest(kind):
                event = {"user": "U1", "channel": "D1", "text": "Scout, hi", "channel_type": kind}
                self.assertEqual(asyncio.run(adapter._inbound(api, event)).private, private)

    def test_whatsapp(self):
        for name, context, more, private in (("their own", {}, {}, True), ("forwarded", {"forwarded": True}, {}, False),
                                             ("often forwarded", {"frequently_forwarded": True}, {}, False),
                                             ("in a group, where `from` is still the writer", {}, {"group_id": "G1"}, False)):
            adapter, inbound = self.got("whatsapp", app_secret="s")
            body = json.dumps({"entry": [{"changes": [{"value": {"messages": [
                {"from": "1", "type": "text", "text": {"body": "Scout, hi"}, "context": context, **more}]}}]}]}).encode()
            with self.subTest(name), patch("core.connectors.platforms.webhooks.hmac.compare_digest", return_value=True), \
                    patch.object(type(adapter), "setting", lambda *_: "s"), patch.object(type(adapter), "note_inbound", lambda *_: None):
                asyncio.run(adapter.handle_webhook("POST", {"X-Hub-Signature-256": "x"}, {}, body))
                self.assertEqual([message.private for message in inbound], [private])

    def test_where_nothing_says_so_it_is_not(self):
        """A name anybody can write (email, texts, IRC, a script), or a room: the field is not set there."""
        self.assertFalse(Inbound(conversation="a", sender="a", text="hi").private)
        sets = {path.stem for path in (Path(__file__).resolve().parents[1] / "core" / "connectors" / "platforms").glob("*.py")
                if "private=" in path.read_text(encoding="utf-8")}
        self.assertEqual(sets, {"telegram", "signal", "slack", "webhooks"}, "a new one needs a line above")
        # Every kind that can bring a message in: private is said by four, and never by the others.
        self.assertEqual({kind for kind, adapter in KINDS.items() if adapter.two_way},
                         {"telegram", "signal", "slack", "whatsapp"} | {"email", "sms", "irc", "webhook", "matrix", "mattermost", "bluebubbles", "line"},
                         "a new kind: look at what tells a group there")
        for kind in ("sms", "webhook", "line"):
            adapter, inbound = self.got(kind, secret="s", auth_token="s", public_url="https://x", channel_secret="s")
            body = {"sms": b"From=1&Body=Scout", "webhook": b'{"sender": "1", "text": "Scout, hi"}',
                    "line": b'{"events": [{"type": "message", "message": {"type": "text", "text": "Scout, hi"}, "source": {"userId": "1"}}]}'}[kind]
            with self.subTest(kind), patch("core.connectors.platforms.webhooks.hmac.compare_digest", return_value=True):
                asyncio.run(adapter.handle_webhook("POST", {}, {}, body))
                self.assertEqual([message.private for message in inbound], [False])


class OnDiscord(Case):
    def says(self, *, author=OWNER, kind="private", mode="normal", allowed=OWNER, **more):
        self.marks.clear()
        class Client:
            def __init__(self, intents=None):
                self.user = object()

            def event(self, fn):
                setattr(self, fn.__name__, fn)
                return fn
        fake = SimpleNamespace(Intents=SimpleNamespace(default=lambda: SimpleNamespace()), Client=Client)
        channel = SimpleNamespace(id=5, type=kind, send=AsyncMock(), typing=lambda: contextlib.nullcontext())
        channel.typing = lambda: _Typing()
        message = SimpleNamespace(author=SimpleNamespace(id=int(author), bot=False), channel=channel, content="Scout, write it down", attachments=[],
                                  reference=None, id=1, jump_url="u", created_at=SimpleNamespace(isoformat=lambda: "2026-12-25"), **more)
        bot = {"id": "b1", "name": "Home", "allowed_user_id": allowed, "model_endpoint_id": None, "owner_account": None,
               "channels": [{"discord_channel_id": "5", "mode": mode}]}
        with patch.object(discord_channel, "_stage_attachments", AsyncMock(return_value=[])), \
                patch.object(guest_chat, "person_chat", return_value="s"), patch.object(discord_channel, "_send_words", AsyncMock()), \
                patch.object(discord_channel.discord_bots_store, "account_of", return_value=None), \
                patch.object(discord_channel, "_send_reply", AsyncMock()), patch("core.chat_archive.person_wrote"):
            asyncio.run(discord_channel._build_client(fake, bot).on_message(message))
        return self.marks[:]

    def test_a_direct_message_from_the_allowed_user(self):
        self.assertEqual(self.says(), [True])

    def test_nobody_else_and_nowhere_else(self):
        for kind in ("text", "group", "public_thread", "private_thread", None):
            with self.subTest(kind):
                self.assertEqual(self.says(kind=kind), [False], "others may read and write there")
        self.assertEqual(self.says(author=OTHER), [])
        self.assertEqual(self.says(allowed=None), [], "nobody is known")
        self.assertEqual(self.says(mode="open"), [])
        self.assertEqual(self.says(webhook_id=7), [])


class _Typing:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        return False


if __name__ == "__main__":
    unittest.main()
