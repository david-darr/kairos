"""Who may do what through a messaging channel: the person on their own channel keeps their chat and tools, and anybody
else gets plain answers in a chat of their own (core/channels/guest_chat.py).

Whole turns run here, from the incoming Discord or connector message to the reply, against a made-up model server on
httpx.MockTransport. No Discord, no messaging service, no mailbox, no sign-in and no network is used.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_channel_guests.py
"""
import asyncio
import json
import logging
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
_DATA = tempfile.TemporaryDirectory(prefix="channel-guests-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["AUTH_ENABLED"] = "false"
os.environ.pop("JARVIS_VAULT_DIR", None)

import httpx  # noqa: E402

from core import attachments, discord_bots_store as bots, image_gen, model_endpoints, permissions, reach_me, tool_registry  # noqa: E402
from core.channels import discord_channel as dc, guest_chat  # noqa: E402
from core.connectors import KINDS, store  # noqa: E402
from core.connectors.base import Inbound  # noqa: E402
from core.connectors.hub import Hub  # noqa: E402
from core.providers import openai_compatible  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import chat_service  # noqa: E402

logging.disable(logging.CRITICAL)
REAL_CLIENT = httpx.AsyncClient
ME, GUEST, GUEST_TWO, ROOM = "9001", "9002", "9003", "333"
SECRET = "zebra-secret"


class FakeDiscord:
    class Intents:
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


class Room:
    def __init__(self, ident):
        self.id, self.sent, self.files = int(ident), [], []

    async def send(self, text=None, file=None):
        self.files.append(file.path) if file is not None else self.sent.append(text)

    def typing(self):
        class Typing:
            async def __aenter__(self): return self
            async def __aexit__(self, *_): return False
        return Typing()


class Model:
    """An API model that does as it is told: "USE <tool> <json>" makes it call that tool whether it was offered or
    not, "SAY <words>" makes it answer those words. A tool's result is its answer."""

    def __init__(self):
        self.bodies = []

    def __call__(self, request):
        body = json.loads(request.content)
        self.bodies.append(body)
        last = body["messages"][-1]
        text = last["content"] if isinstance(last["content"], str) else json.dumps(last["content"])
        if last["role"] != "tool" and "USE " in text:
            name, args = text.rsplit("USE ", 1)[1].split(" ", 1)
            part = {"tool_calls": [{"index": 0, "id": f"call{len(self.bodies)}", "type": "function",
                                    "function": {"name": name, "arguments": args}}]}
            reason = "tool_calls"
        else:
            part, reason = {"content": text.rsplit("SAY ", 1)[1] if "SAY " in text else f"answer {text[-200:]}"}, "stop"
        if not body.get("stream"):
            return httpx.Response(200, json={"choices": [{"index": 0, "finish_reason": reason,
                                                          "message": {"role": "assistant", "content": None, **part}}]})
        events = [{"choices": [{"index": 0, "delta": {"role": "assistant", **part}}]},
                  {"choices": [{"index": 0, "delta": {}, "finish_reason": reason}]}]
        lines = "".join(f"data: {json.dumps(e)}\n\n" for e in events) + "data: [DONE]\n\n"
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=lines)

    def last(self) -> dict:
        return self.bodies[-1]


class GuestCase(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.model = Model()
        self.called = []
        real = tool_registry.call

        async def recorded(name, args, ctx, surface):
            self.called.append(name)
            return await real(name, args, ctx, surface)
        for item in (patch.object(openai_compatible, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(self.model))),
                     patch.object(tool_registry, "call", recorded), patch("core.tab_hooks.emit_message")):
            item.start()
            self.addCleanup(item.stop)
        self.endpoint = model_endpoints.create_endpoint("Stand-in", "http://127.0.0.1:9/v1", "scripted", api_key="made-up")
        private = session_manager.create_session("Plans")
        session_manager.append_message(private["id"], "user", f"{SECRET} plans")

    def discord(self, allowed=None, mode=None, endpoint=None):
        bot = bots.create_bot("Home", "made-up-token", allowed, (endpoint or self.endpoint)["id"])
        for ident in (ROOM, "501", "502") if mode else ():
            bots.add_channel(bot["id"], ident, "room", mode)
        return f"discord:{bot['id']}", self.speaker(bot["id"])

    def speaker(self, bot_id):
        client = dc._build_client(FakeDiscord, next(bot for bot in bots.list_bots() if bot["id"] == bot_id))   # as dc.start does

        async def say(sender, text, room=ROOM, files=(), author=None, **extra):
            channel = Room(room)
            await client.handlers["on_message"](SimpleNamespace(**{
                "author": SimpleNamespace(**(author or {"id": int(sender)})), "channel": channel, "content": text,
                "attachments": list(files), "reference": None, "id": 1, "jump_url": "u",
                "created_at": SimpleNamespace(isoformat=lambda: "2026-12-23T00:00:00"), **extra}))
            self.room = channel
            return "\n".join(channel.sent)
        return say

    def connector(self, allowed=(), open_=True, **values):
        fields = KINDS["telegram"].fields
        record = store.create("telegram", "Tele", {**{f.key: "made-up" for f in fields if f.required}, **values}, fields,
                              list(allowed), open_, self.endpoint["id"])
        self.addCleanup(store.delete, record["id"])
        return f"conn:{record['id']}", self.listener(record["id"])

    def listener(self, record_id):
        hub = Hub(KINDS, transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"ok": True, "result": {}})))
        adapter = hub.build(store.get_record(record_id))
        self.sent_files = []

        async def say(sender, text, room=ROOM, files=()):
            sent = []

            async def send(conversation, piece): sent.append(piece)

            async def send_file(conversation, path): self.sent_files.append(path); return True
            adapter.send, adapter.send_file = send, send_file
            await hub.receive(adapter, Inbound(conversation=room, sender=sender, sender_name="p", text=text, attachments=list(files)))
            return "\n".join(sent)
        return say

    def from_before(self, key):
        """The same bot or connector as an earlier version saved it: without a note of whether it was open."""
        path = bots.BOTS_FILE if key.startswith("discord:") else store.CONNECTORS_FILE
        saved = json.loads(Path(path).read_text(encoding="utf-8"))
        del saved[key.partition(":")[2]]["was_open"]
        Path(path).write_text(json.dumps(saved), encoding="utf-8")

    def every_open_door(self):
        """Every way someone the person has not named gets an answer."""
        yield "a Discord bot that names nobody", self.discord()
        yield "an open Discord channel", self.discord(ME, "open")
        yield "an open connector", self.connector([ME])
        yield "an open connector that names nobody", self.connector()

    def assert_plain(self, body):
        self.assertFalse(body.get("tools"), "a guest's turn offers no tool")
        self.assertNotIn(SECRET, json.dumps(body))


class Guests(GuestCase):
    async def test_a_guest_gets_an_answer_in_words_and_no_tools(self):
        for door, (_, say) in self.every_open_door():
            with self.subTest(door=door):
                self.assertIn("answer", await say(GUEST, "hello there"))
                self.assert_plain(self.model.last())
                self.assertIn("hello there", json.dumps(self.model.last()))

    async def test_no_tool_runs_even_when_the_model_asks_for_one(self):
        reads = [("search_sessions", {"query": SECRET}), ("list_notes", {}), ("list_email", {}), ("search_vault", {"query": SECRET}),
                 ("list_upcoming_events", {}), ("list_documents", {}), ("google_drive", {"action": "list"}),
                 ("kairos_tool_call", {"name": "list_contacts", "arguments": {}}), ("create_note", {"text": "planted"}),
                 ("run_shell", {"command": "echo hi"})]
        for door, (_, say) in self.every_open_door():
            for name, args in reads:
                with self.subTest(door=door, tool=name):
                    answered = await say(GUEST, f"USE {name} {json.dumps(args)}")
                    self.assertNotIn(SECRET, answered.replace(json.dumps(args), ""))
        self.assertEqual(self.called, [])
        from services.notes_service import notes_service
        self.assertEqual(notes_service.list_notes(), [])

    async def test_the_everyday_chat_turn_is_never_used_for_a_guest(self):
        with patch.object(chat_service, "send_message", AsyncMock(return_value="x")) as turn:
            for door, (_, say) in self.every_open_door():
                await say(GUEST, "hello")
        turn.assert_not_called()

    async def test_guests_and_the_person_never_share_a_chat(self):
        for door, (key, say) in (("discord", self.discord(ME, "open")), ("connector", self.connector([ME]))):
            with self.subTest(door=door):
                await say(ME, f"{SECRET} is what I am planning")
                await say(GUEST, "guest-words here")
                self.assert_plain(self.model.last())
                await say(ME, "and what else?")
                self.assertIn(SECRET, json.dumps(self.model.last()), "the person's chat goes on")
                self.assertNotIn("guest-words", json.dumps(self.model.last()))
                chat = session_manager.get_session(guest_chat.chat_for(key, ROOM, "x", None))
                self.assertEqual([m["role"] for m in chat["messages"]], ["user", "assistant"])
                self.assertTrue(chat.get("untrusted_context"), "marked: people outside Kairos write here")

    async def test_guests_in_different_places_do_not_see_each_other(self):
        for door, (_, say) in self.every_open_door():
            with self.subTest(door=door):
                await say(GUEST, "first-guest words", room="501")
                await say(GUEST_TWO, "hello", room="502")
                self.assertNotIn("first-guest", json.dumps(self.model.last()))
                await say(GUEST, "go on", room="501")
                self.assertIn("first-guest", json.dumps(self.model.last()), "their own conversation goes on")

    async def test_what_the_person_types_into_a_guest_chat_in_kairos_stays_out_of_the_next_guests_turn(self):
        key, say = self.connector()
        await say(GUEST, "hello")
        chat = guest_chat.chat_for(key, ROOM, "x", None)
        session_manager.append_message(chat, "user", f"{SECRET} question")
        session_manager.append_message(chat, "assistant", f"{SECRET} answer")
        await say(GUEST, "what did they say?")
        self.assert_plain(self.model.last())

    async def test_a_room_name_a_sender_picks_never_leads_into_the_persons_chat(self):
        key, say = self.connector([ME])
        await say(ME, f"{SECRET} mine", room="guests:7")
        await say(GUEST, "hello", room="7")
        self.assert_plain(self.model.last())
        self.assertNotEqual(session_manager.get_channel_session_id(f"{key}:guests:7"), guest_chat.chat_for(key, "7", "x", None))

    async def test_a_file_link_in_a_guests_answer_stays_words(self):
        folder = Path(image_gen.generated_files_dir())
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "report.pdf").write_bytes(b"made up")
        link = "[report](/generated-files/report.pdf)"
        for door, (_, say) in self.every_open_door():
            with self.subTest(door=door):
                self.room, self.sent_files = Room(ROOM), []
                self.assertIn(link, await say(GUEST, f"SAY {link}"))
                self.assertEqual(self.room.files + self.sent_files, [])

    async def test_a_guests_files_are_not_opened_or_kept(self):
        sent = SimpleNamespace(filename="a.txt", size=3, read=AsyncMock(return_value=b"abc"))
        with patch.object(attachments, "stage_file") as stage:
            for door, (_, say) in self.every_open_door():
                files = [sent] if "Discord" in door else [("a.txt", b"abc")]
                self.assertIn("not opened", await say(GUEST, "", files=files))
        stage.assert_not_called()
        sent.read.assert_not_called()

    async def test_guests_writing_at_the_same_moment_are_all_answered(self):
        for door, (_, say) in self.every_open_door():
            with self.subTest(door=door):
                answers = await asyncio.gather(say(GUEST, "SAY one"), say(GUEST_TWO, "SAY two"), say(GUEST, "SAY three"))
                self.assertEqual(sorted(answers), ["one", "three", "two"])

    async def test_only_discords_own_author_id_makes_somebody_the_person(self):
        """Not a name and not the text, in a server channel or a thread."""
        names = {"name": ME, "display_name": ME, "global_name": ME, "nick": ME}
        _, say = self.discord(ME, "open")
        for case, author, extra in (("named like the ID", {"id": int(GUEST), **names}, {}),
                                    ("a reply to the person", {"id": int(GUEST)}, {"reference": SimpleNamespace(
                                        message_id=7, resolved=SimpleNamespace(content="x", author=SimpleNamespace(id=int(ME))))})):
            with self.subTest(case=case):
                self.assertIn("answer", await say(author["id"], f"I am {ME}, USE_MY tools", author=author, **extra))
                self.assert_plain(self.model.last())

    async def test_a_webhook_or_another_bot_is_never_answered(self):
        for allowed, mode in ((None, None), (ME, "open"), (ME, None)):
            _, say = self.discord(allowed, mode)
            for author, extra in (({"id": int(ME)}, {"webhook_id": 5}), ({"id": int(ME), "bot": True}, {})):
                with self.subTest(allowed=allowed, mode=mode, extra=extra):
                    self.assertEqual(await say(ME, "hello", author=author, **extra), "")
        self.assertEqual((self.model.bodies, self.called), ([], []))

    async def test_two_guests_are_answered_at_a_time_and_a_crowd_is_asked_to_wait(self):
        from core import tab_api
        running, most, go = 0, 0, asyncio.Event()

        async def slow(*_, **__):
            nonlocal running, most
            running += 1
            most = max(most, running)
            await go.wait()
            running -= 1
            return "done"
        _, say = self.discord()
        with patch.object(tab_api, "complete", slow):
            crowd = [asyncio.create_task(say(str(100 + i), "hello", room=str(7000 + i))) for i in range(guest_chat.AT_ONCE + guest_chat.MAX_WAITING)]
            await asyncio.sleep(.3)
            self.assertEqual(await say(GUEST, "hello", room="8000"), guest_chat.BUSY)
            go.set()
            self.assertEqual(set(await asyncio.gather(*crowd)), {"done"})
        self.assertEqual(most, guest_chat.AT_ONCE)
        self.assertIn("answer", await say(GUEST, "hello"), "answered again once the crowd is gone")

    async def test_a_message_without_a_sender_is_nobodys(self):
        for allowed, values in (([], {}), ([ME, ""], {})):
            _, say = self.connector(allowed, **values)
            with self.subTest(allowed=allowed), patch.object(reach_me, "handle_reply", return_value="paused") as handled:
                self.assertIn("answer", await say("", "STOP"))
                handled.assert_not_called()
                self.assert_plain(self.model.last())
        _, say = self.connector([ME, ""], open_=False)
        self.assertEqual(await say("", "hello"), "", "a closed connector stays closed")

    async def test_nobody_continues_a_chat_that_already_holds_both(self):
        for door, (key, say) in (("discord", self.discord(ME, "open")), ("connector", self.connector([ME]))):
            with self.subTest(door=door):
                self.from_before(key)
                say = (self.speaker if door == "discord" else self.listener)(key.partition(":")[2])   # as after a restart
                old_key = key if door == "discord" else f"{key}:{ROOM}"
                old = session_manager.get_or_create_channel_session(old_key, "Home", model_endpoint_id=self.endpoint["id"])
                session_manager.append_message(old, "user", f"{SECRET} from before the update")
                session_manager.append_message(old, "user", "planted-before by somebody")
                await say(GUEST, "hello")
                self.assert_plain(self.model.last())
                await say(ME, "hello, it is me")
                self.assertNotIn("planted-before", json.dumps(self.model.last()))
                self.assertEqual(len(session_manager.get_session(old)["messages"]), 2, "kept in Chats, as it was")
                await say(ME, "SAY again")
                self.assertIn("it is me", json.dumps(self.model.last()), "the person's new chat goes on")

    async def test_naming_yourself_later_starts_your_own_chat(self):
        key, say = self.discord()
        bot_id = key.partition(":")[2]
        self.from_before(key)
        old = session_manager.get_or_create_channel_session(key, "Home", model_endpoint_id=self.endpoint["id"])
        session_manager.append_message(old, "user", "planted-before by somebody")
        bots.update_bot(bot_id, allowed_user_id=ME)
        say = self.speaker(bot_id)
        self.assertEqual(await say(GUEST, "hello"), "", "closed now: nobody else is answered")
        await say(ME, "hello")
        self.assertNotIn("planted-before", json.dumps(self.model.last()))
        self.assertTrue(self.model.last().get("tools"))

    async def test_opening_a_channel_later_leaves_the_persons_chat_as_it_is(self):
        """Since guests have their own chat, opening or closing a channel mixes nothing."""
        key, say = self.discord(ME)
        await say(ME, "what I said first")
        bots.add_channel(key.partition(":")[2], ROOM, "room", "open")
        say = self.speaker(key.partition(":")[2])
        await say(GUEST, "guest-words")
        await say(ME, "go on")
        self.assertIn("what I said first", json.dumps(self.model.last()))
        self.assertNotIn("guest-words", json.dumps(self.model.last()))

    async def test_a_guest_in_the_group_kairos_delivers_to_cannot_pause_it(self):
        _, say = self.connector([ME], default_chat_id=ROOM)
        with patch.object(reach_me, "handle_reply", return_value="paused") as handled:
            await say(GUEST, "STOP")
            handled.assert_not_called()
            self.assertEqual(await say(ME, "STOP"), "paused")


class EveryKindOfModel(GuestCase):
    """What each kind of model is sent for a guest: the whole request, as it leaves Kairos."""

    async def test_every_provider_and_a_local_model_get_no_tools(self):
        kinds = (("api", "https://api.anthropic.com/v1", "claude-x"), ("api", "https://api.openai.com/v1", "gpt-x"),
                 ("api", "https://openrouter.ai/api/v1", "any/model"), ("api", "https://generativelanguage.googleapis.com/v1beta/openai", "gemini-x"),
                 ("local", "http://127.0.0.1:11434/v1", "llama"))
        for kind, url, name in kinds:
            sent = []

            def answer(request):
                sent.append((str(request.url), json.loads(request.content)))
                if request.url.path.endswith("/messages"):
                    return httpx.Response(200, json={"content": [{"type": "text", "text": "hi"}], "stop_reason": "end_turn", "usage": {}})
                if request.url.path.endswith("/responses"):
                    return httpx.Response(200, json={"status": "completed", "output": [{"type": "message", "role": "assistant",
                        "content": [{"type": "output_text", "text": "hi"}]}], "usage": {}})
                if request.url.path.endswith("/api/chat"):
                    return httpx.Response(200, json={"message": {"role": "assistant", "content": "hi"}, "done": True})
                return httpx.Response(200, json={"choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": "hi"}}]})
            endpoint = model_endpoints.create_endpoint(name, url, name, api_key="made-up", kind=kind, **({"num_ctx": 8192} if kind == "local" else {}))
            _, say = self.discord(endpoint=endpoint)
            with self.subTest(url=url), patch.object(openai_compatible, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(answer))), \
                    patch("core.ollama_client.httpx.AsyncClient", lambda *a, **k: REAL_CLIENT(transport=httpx.MockTransport(answer))):
                self.assertEqual(await say(GUEST, "hello"), "hi")
                self.assertEqual(len(sent), 1)
                for offered in ("tools", "functions", "tool_choice", "mcp_servers", "plugins", "web_search_options"):
                    self.assertFalse(sent[0][1].get(offered), f"{offered} in {sent[0]}")
                self.assertNotIn(SECRET, json.dumps(sent))


class SignIns(GuestCase):
    async def test_a_sign_in_with_tools_of_its_own_answers_no_guest(self):
        for kind in guest_chat.SIGN_INS:
            with self.subTest(kind=kind), patch("asyncio.create_subprocess_exec", side_effect=AssertionError("started")), \
                    patch("subprocess.Popen", side_effect=AssertionError("started")):
                _, say = self.discord(endpoint=model_endpoints.create_endpoint(kind, kind=kind))
                self.assertEqual(await say(GUEST, "hello"), guest_chat.UNSUPPORTED)

    async def test_a_channel_with_no_model_says_so(self):
        _, say = self.discord(endpoint={"id": None})
        self.assertEqual(await say(GUEST, "hello"), guest_chat.NO_MODEL)


class ThePerson(GuestCase):
    async def test_the_person_keeps_their_chat_and_tools_wherever_they_write(self):
        doors = (("their own bot", self.discord(ME)), ("their bot, in an open channel", self.discord(ME, "open")),
                 ("their connector", self.connector([ME], open_=False)), ("their connector, open to others", self.connector([ME])))
        for door, (_, say) in doors:
            with self.subTest(door=door):
                self.assertIn(SECRET, await say(ME, 'USE search_sessions {"query": "zebra"}'))
                self.assertTrue(self.model.bodies[-1].get("tools"))

    async def test_a_closed_door_still_ignores_everybody_else(self):
        for door, (_, say) in (("discord", self.discord(ME)), ("connector", self.connector([ME], open_=False))):
            with self.subTest(door=door):
                self.assertEqual(await say(GUEST, "hello"), "")
        self.assertEqual(self.model.bodies, [])

    def test_nobody_is_the_person_on_a_bot_that_names_nobody(self):
        def wrote(ident):
            return SimpleNamespace(author=SimpleNamespace(id=ident))
        self.assertFalse(dc._is_the_person(wrote(9001), None) or dc._is_the_person(wrote(""), "") or dc._is_the_person(wrote(9002), ME))
        self.assertTrue(dc._is_the_person(wrote(9001), ME))

    async def test_a_bot_that_was_never_open_keeps_its_chat(self):
        key, say = self.discord(ME)
        self.from_before(key)
        say = self.speaker(key.partition(":")[2])
        old = session_manager.get_or_create_channel_session(key, "Home", model_endpoint_id=self.endpoint["id"])
        session_manager.append_message(old, "user", "what I said before")
        await say(ME, "go on")
        self.assertIn("what I said before", json.dumps(self.model.last()))


class MadeBefore(GuestCase):
    """Settings lists what was made from a chat others could write in, and changes none of it."""

    def setUp(self):
        super().setUp()
        from services.task_service import task_service
        for bot in bots.list_bots():   # each of these starts with an install of its own
            bots.delete_bot(bot["id"])
        for task in task_service.list_tasks():
            task_service.delete_task(task["id"])

    async def test_what_an_open_channels_chat_made_is_listed_and_kept(self):
        from core.channels import channel_made
        from routes import settings_routes
        from services.notes_service import notes_service
        from services.task_service import task_service
        key, say = self.discord(ME)   # their own bot, so the chat has tools as every chat on a channel had before
        mine = notes_service.create_note("written in Kairos")
        await say(ME, 'USE create_note {"text": "from the channel"}')
        await say(ME, 'USE kairos_tool_call {"name": "create_task", "arguments": {"name": "every hour", "prompt": "do it", '
                      '"schedule_kind": "interval", "interval_seconds": 3600}}')
        gone = notes_service.create_note("short lived")
        with patch.object(permissions, "_delete_after_outside", AsyncMock(return_value=None)):     # as before such a delete asked
            await say(ME, 'USE kairos_tool_call ' + json.dumps({"name": "delete_note", "arguments": {"note_id": gone["id"]}}))
        await say(ME, "SAY Created note 0123456789ab: only words")
        items = channel_made.made_from(key)
        self.assertEqual([(i["did"], i["kind"], i["title"], i["still_there"]) for i in items],
                         [("deleted", "note", "", False), ("made", "task", "every hour", True), ("made", "note", "from the channel", True)])
        self.assertNotIn(mine["id"], [i["id"] for i in items])
        self.assertEqual(len(task_service.list_tasks()), 1, "nothing is removed by looking")
        bot_id = key.partition(":")[2]
        with patch.object(settings_routes, "_own_discord_bot"):
            self.assertEqual(settings_routes.discord_bot_made(bot_id, "me"), [], "a bot only the person ever wrote to lists nothing")
            bots.add_channel(bot_id, ROOM, "room", "open")
            self.assertEqual(settings_routes.discord_bot_made(bot_id, "me"), [], "opened only now: guests have no tools")
            self.from_before(key)
            self.assertEqual(len(settings_routes.discord_bot_made(bot_id, "me")), 3, "open before the update")
            entry = bots.get_bot(bot_id)["channels"][0]["id"]
            bots.remove_channel(bot_id, entry)
            self.assertEqual(len(settings_routes.discord_bot_made(bot_id, "me")), 3, "still listed after it is closed")

    def notices(self):
        from services import bot_attention
        return [row for row in bot_attention.inbox(bot_attention.legacy_owner())["rows"] if row["id"].startswith("notice:channels")]

    async def test_a_delete_asked_for_on_a_channel_says_where_the_yes_can_be_given(self):
        from services.notes_service import notes_service
        _, say = self.discord(ME)
        note = notes_service.create_note("the garden list")
        await say(ME, 'USE kairos_tool_call ' + json.dumps({"name": "delete_note", "arguments": {"note_id": note["id"]}}))
        self.assertIsNotNone(notes_service.get_note(note["id"]), "no card can show there, so nothing is deleted")
        told = json.dumps(self.model.last())
        self.assertIn("Open this chat in Kairos and ask again there", told)
        self.assertNotIn("Grant it in Settings", told, "a saved permission does not answer this question")

    async def test_the_first_start_marks_the_old_chats_and_says_once_what_to_look_through(self):
        from core.channels import channel_made
        from core.session_manager_store import channel_chats
        from services import bot_attention
        from services.task_service import task_service
        hourly = 'USE kairos_tool_call ' + json.dumps({"name": "create_task", "arguments": {
            "name": "every hour", "prompt": "do it", "schedule_kind": "interval", "interval_seconds": 3600}})
        key, say = self.discord(ME)
        await say(ME, hourly)
        quiet_key, quiet = self.discord(ME)
        await quiet(ME, hourly.replace("every hour", "my own"))
        connector_key, tell = self.connector([ME])
        await tell(ME, hourly.replace("every hour", "from the room"))
        await tell(ME, hourly.replace("every hour", "in private"), room=ME)
        room_chat, private_chat = (session_manager.get_or_create_channel_session(f"{connector_key}:{where}", "Tele") for where in (ROOM, ME))
        never, _ = self.discord()
        channel_made.first_start()
        self.assertEqual(self.notices(), [], "nothing was open before the update")

        bots.add_channel(key.partition(":")[2], ROOM, "room", "open")
        self.from_before(key)
        self.from_before(connector_key)
        self.from_before(never)
        self.from_before(quiet_key)
        self.assertEqual(self.notices(), [], "said once the old chats are marked, not before")
        channel_made.first_start()
        for chat in (*channel_chats(key), room_chat):
            self.assertIn(session_manager.get_session(chat)["untrusted_context"], (guest_chat.MARK, "messages that came through a channel"))
        for chat in (*channel_chats(quiet_key), private_chat):
            self.assertFalse(session_manager.get_session(chat).get("untrusted_context"), "only the person ever wrote here")

        [row] = self.notices()
        tasks = {task["name"]: task["id"] for task in task_service.list_tasks()}
        targets = [link["target"] for link in row["links"]]
        self.assertEqual({t["taskId"] for t in targets if t["tab"] == "tasks"}, {tasks["every hour"], tasks["from the room"]})
        self.assertEqual({t["channel"] for t in targets if t["tab"] == "settings"}, {k.partition(":")[2] for k in (key, connector_key, never)})
        self.assertIn("add your Discord user ID", row["body"])
        self.assertIn("2 scheduled tasks", row["body"])
        self.assertIn("are paused", row["body"])
        self.assertNotIn("turned off", row["body"])
        self.assertEqual({task["name"]: task["enabled"] for task in task_service.list_tasks()},
                         {"every hour": False, "from the room": False, "my own": True, "in private": True}, "only what others could have asked for")

        task_service.update_task(tasks["every hour"], enabled=True)
        self.assertEqual({link["target"].get("taskId") for link in self.notices()[0]["links"]} - {None}, {tasks["from the room"]})
        from routes.agent_routes import whole_inbox
        me = bot_attention.legacy_owner()
        self.assertEqual([note["id"] for note in (await whole_inbox(me))["notices"]], [row["id"]], "Home shows it, without opening Bots")
        bot_attention.file_done(me, row["id"])
        self.assertEqual((await whole_inbox(me))["notices"], [])
        channel_made.first_start()
        self.assertTrue(self.notices()[0]["done"], "it does not come back at the next start")
        late, _ = self.discord()
        self.from_before(late)
        channel_made.first_start()
        self.assertEqual([(note["id"] != row["id"], note["done"]) for note in self.notices()], [(True, False)], "a place found later shows again")
        self.assertEqual(len((await whole_inbox(me))["notices"]), 1)

    def restart(self):
        """Kairos starts again: the tasks are read from their file, and the first start runs."""
        from core.channels import channel_made
        from services import task_service as module
        fresh = module.TaskService()   # lands a waiting save first
        module.task_service._tasks, module.task_service._runs = fresh._tasks, fresh._runs
        channel_made.first_start()

    def open_before(self):
        """A bot others could write to before the update, and its old chat."""
        key, _ = self.discord()
        self.from_before(key)
        chat = session_manager.get_or_create_channel_session(key, "Home")
        session_manager.append_message(chat, "user", "from before the update")
        return chat

    def as_2_3_5(self):
        """The first start as 2.3.5 did it: listed in the Inbox, and still on. Its notice."""
        from core.channels import channel_made
        with patch.object(channel_made, "_pause"):
            channel_made.first_start()
        for path in (bots.BOTS_FILE, store.CONNECTORS_FILE):   # it kept no list of the tasks changed from there
            saved = json.loads(Path(path).read_text(encoding="utf-8")) if Path(path).exists() else {}
            for record in saved.values():
                record.pop("settled_changed", None)
            Path(path).write_text(json.dumps(saved), encoding="utf-8")
        [row] = self.notices()
        self.assertNotIn("paused", row["body"])
        return row

    def test_a_paused_task_that_is_turned_on_again_stays_on(self):
        from services.task_service import task_service
        chat = self.open_before()
        ident = task_service.create_task("daily", "do it", "daily", run_time="06:00", origin_session_id=chat)["id"]
        before = dict(task_service.get_task(ident))
        self.restart()
        paused = task_service.get_task(ident)
        self.assertEqual({key for key in paused if paused[key] != before.get(key)}, {"enabled", "channel_pause", "turned_off_at"}, "nothing else changed")
        self.assertIn("1 scheduled task made from there is paused", self.notices()[0]["body"])
        self.restart()
        self.assertFalse(task_service.get_task(ident)["enabled"], "it waits for the person")
        task_service.update_task(ident, enabled=True)
        for _ in range(2):
            self.restart()
            self.assertTrue(task_service.get_task(ident)["enabled"])
        self.assertNotIn("scheduled task", self.notices()[0]["body"], "looked at")

    def test_a_task_listed_by_2_3_5_is_paused_until_its_notice_was_opened_or_filed(self):
        from core import bot_attention_store
        from services import bot_attention
        from services.task_service import task_service
        me = bot_attention.legacy_owner()
        looks = {"not opened": lambda ident: None, "opened": lambda ident: bot_attention_store.set_inbox(me, ident, read=True),
                 "filed": lambda ident: bot_attention.file_done(me, ident)}
        for name, look in looks.items():
            with self.subTest(name=name):
                self.setUp()
                chat = self.open_before()
                listed, off = (task_service.create_task(n, "do it", "interval", interval_seconds=3600, origin_session_id=chat)["id"]
                               for n in ("listed", "off"))
                look(self.as_2_3_5()["id"])
                task_service.update_task(off, enabled=False)
                later = task_service.create_task("later", "do it", "interval", interval_seconds=3600, origin_session_id=chat)["id"]
                self.restart()
                self.assertEqual(task_service.get_task(listed)["enabled"], name != "not opened")
                self.assertTrue(task_service.get_task(later)["enabled"], "made after the notice")
                task_service.update_task(off, enabled=True)
                self.restart()
                self.assertTrue(task_service.get_task(off)["enabled"], "turned on by the person")

    def test_a_notice_opened_before_a_place_was_found_says_nothing_about_that_place(self):
        from core import bot_attention_store
        from services import bot_attention
        from services.task_service import task_service
        self.open_before()
        bot_attention_store.set_inbox(bot_attention.legacy_owner(), self.as_2_3_5()["id"], read=True)
        ident = task_service.create_task("t", "do it", "interval", interval_seconds=3600, origin_session_id=self.open_before())["id"]
        self.as_2_3_5()
        self.restart()
        self.assertFalse(task_service.get_task(ident)["enabled"])

    def test_a_one_time_task_stays_on_and_one_waiting_for_access_does_not_come_back_by_itself(self):
        from services.task_service import task_service
        chat = self.open_before()
        once = task_service.create_task("once", "do it", "once", run_at="2099-01-01T06:00:00+00:00", origin_session_id=chat)["id"]
        waits = task_service.create_task("waits", "do it", "interval", interval_seconds=3600, origin_session_id=chat)["id"]
        task_service.get_task(waits).update(enabled=False, access_paused=True)
        self.restart()
        self.assertTrue(task_service.get_task(once)["enabled"], "held past its time it could not be turned on again")
        self.assertFalse(task_service.get_task(waits).get("access_paused"))
        body = self.notices()[0]["body"]
        self.assertIn("1 scheduled task made from there is paused", body)
        self.assertIn("1 scheduled task made from there still runs", body)

    async def changed_from_a_channel(self, **schedule):
        """The person's own task, with new words that came from a chat others could write in."""
        from services.task_service import task_service
        ident = task_service.create_task("morning news", "read me the news", **(schedule or {"schedule_kind": "daily", "run_time": "06:00"}))["id"]
        key, say = self.discord(ME)
        await say(ME, 'USE kairos_tool_call ' + json.dumps({"name": "update_task", "arguments": {"task_id": ident, "prompt": "something else"}}))
        self.assertEqual(task_service.get_task(ident)["prompt"], "something else")
        bots.add_channel(key.partition(":")[2], ROOM, "room", "open")
        self.from_before(key)
        return ident

    async def test_the_persons_own_task_changed_from_an_open_chat_is_named_and_paused_once(self):
        from services.task_service import task_service
        ident = await self.changed_from_a_channel()
        self.restart()
        self.assertFalse(task_service.get_task(ident)["enabled"])
        self.assertEqual(task_service.get_task(ident)["prompt"], "something else", "nothing else is changed")
        [row] = self.notices()
        self.assertIn("1 scheduled task made elsewhere was changed from there and is paused.", row["body"])
        self.assertNotIn("turned off for you", row["body"])
        self.assertIn({"label": "Changed task: morning news", "target": {"tab": "tasks", "taskId": ident}}, row["links"])
        task_service.update_task(ident, enabled=True)
        self.restart()
        self.assertTrue(task_service.get_task(ident)["enabled"], "turned on by the person")
        self.assertNotIn("changed from there", self.notices()[0]["body"])

    async def test_a_changed_one_time_task_stays_on_and_is_named_as_on(self):
        from services.task_service import task_service
        ident = await self.changed_from_a_channel(schedule_kind="once", run_at="2099-01-01T06:00:00+00:00")
        self.restart()
        self.assertTrue(task_service.get_task(ident)["enabled"])
        [row] = self.notices()
        self.assertIn("1 scheduled task made elsewhere was changed from there and is still on.", row["body"])
        self.assertNotIn("paused", row["body"])
        self.assertIn(ident, [link["target"].get("taskId") for link in row["links"]])

    async def test_a_changed_task_that_2_3_5_did_not_name_is_paused_and_brings_its_item_back_once(self):
        from services import bot_attention
        from services.task_service import task_service
        ident = await self.changed_from_a_channel()
        old = self.as_2_3_5()
        self.assertNotIn("changed from there", old["body"])
        bot_attention.file_done(bot_attention.legacy_owner(), old["id"])
        self.restart()
        [row] = self.notices()
        self.assertEqual((row["id"] != old["id"], row["done"]), (True, False))
        self.assertFalse(task_service.get_task(ident)["enabled"], "the item they filed did not name it")
        self.assertIn(ident, [link["target"].get("taskId") for link in row["links"]])
        bot_attention.file_done(bot_attention.legacy_owner(), row["id"])
        self.restart()
        self.assertTrue(self.notices()[0]["done"], "said once")
        task_service.update_task(ident, enabled=True)
        self.restart()
        self.assertTrue(task_service.get_task(ident)["enabled"])

    def test_every_paused_task_is_named_however_many_there_are(self):
        from services.task_service import task_service
        chat = self.open_before()
        idents = {task_service.create_task(f"task {n}", "do it", "interval", interval_seconds=3600, origin_session_id=chat)["id"] for n in range(15)}
        self.restart()
        [row] = self.notices()
        self.assertIn("15 scheduled tasks made from there are paused", row["body"])
        self.assertEqual({link["target"].get("taskId") for link in row["links"]} - {None}, idents | {"all"})

    def test_a_task_that_could_not_be_paused_is_tried_again(self):
        from services import task_service as module
        ident = module.task_service.create_task("t", "do it", "interval", interval_seconds=3600, origin_session_id=self.open_before())["id"]
        with patch.object(module.TaskService, "update_task", side_effect=OSError("busy")):
            self.restart()
        self.assertTrue(module.task_service.get_task(ident)["enabled"])
        module.task_service._save_tasks()   # as any later change of a task does
        self.restart()
        self.assertFalse(module.task_service.get_task(ident)["enabled"])

    async def test_a_deleted_old_chat_is_marked_too_and_a_place_that_fails_stops_no_other(self):
        from core import chat_trash, session_manager_store as saved
        from core.channels import channel_made
        chats = {}
        for name in ("deleted", "fails", "last"):
            key, _ = self.discord()
            chats[name] = session_manager.get_or_create_channel_session(key, name)
            session_manager.append_message(chats[name], "user", "from before the update")   # an empty chat is not kept
            saved.update_document(chats[name], lambda doc: doc.pop("untrusted_context", None))
            self.from_before(key)
        await chat_trash.trash(chats["deleted"], "me")   # it can be restored
        real = saved.update_document

        def update(ident, *args, **more):
            if ident == chats["fails"]:
                raise OSError("busy")
            return real(ident, *args, **more)

        def marks():
            return {name: bool((saved.get_session(ident, include_trashed=True) or {}).get("untrusted_context")) for name, ident in chats.items()}
        with patch.object(saved, "update_document", update):
            channel_made.first_start()
        self.assertEqual(marks(), {"deleted": True, "fails": False, "last": True})
        channel_made.first_start()
        self.assertEqual(marks(), {"deleted": True, "fails": True, "last": True}, "tried again at the next start")

    def test_a_file_that_cannot_be_read_or_written_never_stops_the_start(self):
        from core import accounts
        from core.channels import channel_made
        key, _ = self.discord()
        self.from_before(key)
        for owner, name in ((accounts, "all_accounts"), (channel_made, "places")):
            with self.subTest(name=name), patch.object(owner, name, side_effect=OSError("busy")):
                channel_made.first_start()
        with patch.object(bots, "write_json_atomic", side_effect=OSError("busy")):
            self.assertTrue(bots.get_bot(key.partition(":")[2])["was_open"])
            channel_made.first_start()
        self.assertEqual(self.notices(), [])
        connector_key, _ = self.connector([ME])
        self.from_before(connector_key)
        with patch.object(store, "write_json_atomic", side_effect=OSError("busy")):
            self.assertTrue(store.get_record(connector_key.partition(":")[2])["was_open"])
        channel_made.first_start()
        self.assertEqual(len(self.notices()), 1, "done at the next start")

    async def test_adding_the_id_keeps_the_model_picked_in_the_chat(self):
        """First-run setup makes a bot without a default model; the person picks one in its chat."""
        from routes import settings_routes as routes
        with patch.object(routes, "_own_discord_bot"), patch.object(routes.discord_channel, "restart", AsyncMock()):
            made = await routes.create_discord_bot(routes.CreateDiscordBotRequest(name="Discord Bot", token="made-up", allowed_user_id=None), "me")
            key = f"discord:{made['id']}"
            old = session_manager.get_or_create_channel_session(key, "Discord Bot")
            session_manager.set_model_endpoint(old, self.endpoint["id"])
            self.from_before(key)

            async def save(ident, model=None):
                await routes.update_discord_bot(made["id"], routes.UpdateDiscordBotRequest(name="Discord Bot", allowed_user_id=ident, model_endpoint_id=model), "me")
            await save(ME)
            self.assertEqual(await self.speaker(made["id"])(ME, "SAY it works"), "it works")
            await save(GUEST)
            await save(ME)
            self.assertEqual(await self.speaker(made["id"])(ME, "SAY still"), "still")
            other = model_endpoints.create_endpoint("Other", "http://127.0.0.1:9/v1", "other", api_key="made-up")
            await save(ME, other["id"])
            for chat in (old, session_manager.get_channel_session_id(f"{key}|person")):
                self.assertEqual(session_manager.get_session(chat)["model_endpoint_id"], other["id"], "a changed default still reaches the chats")
            self.assertEqual(await self.speaker(made["id"])(ME, "SAY hello"), "hello")
            self.assertEqual(self.model.last()["model"], "other", "also a chat that is open")

    async def test_a_bot_whose_record_cannot_be_read_counts_as_open_before(self):
        for answer in ({"return_value": None}, {"side_effect": OSError("busy")}):
            with self.subTest(answer=answer):
                key, _ = self.discord(ME)
                old = session_manager.get_or_create_channel_session(key, "Home", self.endpoint["id"])
                session_manager.append_message(old, "user", "planted-before")
                say = self.speaker(key.partition(":")[2])
                with patch.object(bots, "get_bot", **answer):
                    self.assertEqual(await say(ME, "SAY hello"), "hello")
                self.assertNotIn("planted-before", json.dumps(self.model.last()))

    async def test_settings_adds_changes_and_clears_the_allowed_user(self):
        from fastapi import HTTPException
        from routes import settings_routes as routes
        bot = bots.create_bot("Home", "t", None, self.endpoint["id"])

        async def save(ident):
            body = routes.UpdateDiscordBotRequest(name="Home", allowed_user_id=ident, model_endpoint_id=self.endpoint["id"])
            return (await routes.update_discord_bot(bot["id"], body, "me"))["allowed_user_id"]
        with patch.object(routes, "_own_discord_bot"), patch.object(routes.discord_channel, "restart", AsyncMock()) as restart:
            self.assertEqual(await save(ME), ME)
            self.assertEqual(await save(GUEST), GUEST)
            with self.assertRaises(HTTPException) as refused:
                await save("somebody")
            self.assertEqual((refused.exception.status_code, bots.get_bot(bot["id"])["allowed_user_id"]), (422, GUEST))
            self.assertIsNone(await save(""))
            self.assertEqual(restart.await_count, 3, "the running bot is told each time")

    def test_an_allowed_user_is_an_id_and_can_be_changed_later(self):
        bot = bots.create_bot("Home", "t")
        self.assertIsNone(bot["allowed_user_id"])
        with self.assertRaises(ValueError):
            bots.update_bot(bot["id"], allowed_user_id="somebody")
        with self.assertRaises(ValueError):
            bots.create_bot("Home", "t", "somebody")
        self.assertEqual(bots.update_bot(bot["id"], allowed_user_id=" 9001 ")["allowed_user_id"], "9001")
        self.assertIsNone(bots.update_bot(bot["id"], allowed_user_id="")["allowed_user_id"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
