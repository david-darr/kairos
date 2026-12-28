"""The chat people write in through Discord or a messaging connector counts as holding outside text itself, not only what
is made from it (F61): the owner's own turn there asks before an email or a hand-off, in an Auto chat too. A bot's
answer into its own channel goes out as before.

The turns are real (chat_service, ExternalBrain, the tool registry, the one gate); only the provider, the mail server and
the shell are stand-ins. Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_channel_outside_mark.py
"""
import contextlib
import itertools
import sys
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bots_approvals_harness import ApprovalCase, make_bot, permissions, session_manager, set_mode  # noqa: E402

from core import codex_app_turn, email_send, external_brain, host_features, memory_tools, runs, session_manager_store as store  # noqa: E402
from core.channels import agent_routing  # noqa: E402
from core.codex_brain import CodexBrain  # noqa: E402
from services import chat_service  # noqa: E402
from services.agent_service import agent_service  # noqa: E402

CHANNELS = ("discord:home", "conn:telegram-1:chat-7")
FROM = "me@example.com"
ENDPOINT = {"id": "e", "name": "E", "kind": "local", "model": "m", "base_url": "http://127.0.0.1:9", "api_key": None}


def mail(_count=itertools.count(1)):
    """A new message each time: the send guard holds a repeated one, which would look like the question tested here."""
    n = next(_count)
    return "send_email", {"from_account": FROM, "to": f"x{n}@example.com", "subject": f"Note {n}", "body": f"Hello number {n}"}


@contextlib.asynccontextmanager
async def no_checkpoint(*_, **__):
    yield


class Turns(ApprovalCase):
    def setUp(self):
        super().setUp()
        self.asked, self.results, self.calls = [], [], []
        self.send, self.shell = AsyncMock(return_value={"from": FROM, "id": "m1"}), \
            AsyncMock(return_value={"exit_code": 0, "stdout": "ok", "stderr": ""})
        decide = permissions.decide

        async def watched(**kw):
            decision = await decide(**{**kw, "timeout": 0.01})
            self.asked.append((kw["tool"], decision.behavior))
            return decision

        async def provider(*_, tool_executor, **__):
            for name, args in self.calls:
                self.results.append(await tool_executor(name, args))
            yield runs.text("Here is the answer.")
            yield runs.result(True)

        async def brain(session_id, endpoint, is_admin=False, **_):
            agent = (session_manager.get_session(session_id) or {}).get("agent_id")
            return external_brain.ExternalBrain("http://127.0.0.1:9", "m", None, session_id=session_id, is_admin=is_admin,
                                                agent_id=agent), True
        for item in (patch.object(permissions, "decide", watched), patch.object(external_brain.openai_compatible, "turn_events", provider),
                     patch.object(chat_service, "_get_brain", brain), patch.object(chat_service, "_resolve_endpoint", return_value=ENDPOINT),
                     patch.object(chat_service.file_checkpoints, "around_turn", no_checkpoint),
                     patch.object(email_send, "validate", lambda args, owner: {"from": args["from_account"], "to": [args["to"]], "cc": [],
                                                                               "subject": args["subject"], "body": args["body"]}),
                     patch.object(email_send, "send", self.send), patch.object(memory_tools, "run_shell", self.shell)):
            item.start()
            self.addCleanup(item.stop)

    def chat(self, key=None):
        sid = session_manager.get_or_create_channel_session(key, "Home", owner_user="local") if key \
            else session_manager.create_session("Plain", owner_user="local")["id"]
        store.update_document(sid, lambda d: d.update(permission_mode="auto"))
        return sid

    async def owner_says(self, sid, *calls):
        self.calls, self.asked[:], self.results[:] = calls, [], []
        self.send.reset_mock()
        return await chat_service.send_message(sid, "Email them the plan", [], is_admin=True)


class TheOriginalChat(Turns):
    async def test_the_owners_own_turn_there_asks_before_an_email(self):
        await self.owner_says(self.chat(), mail())
        self.assertTrue(self.send.called, f"an ordinary Auto chat sends as before: {self.asked} {self.results}")
        for key in CHANNELS:
            sid = self.chat(key)
            await self.owner_says(sid, mail())
            self.assertFalse(self.send.called, f"{key}: it was sent without asking: {self.asked}")
            self.assertEqual(self.asked, [("send_email", "deny")], "asked, and nobody was there to answer")
            self.assertIsNone(session_manager.get_session(sid).get("untrusted_context"), "nothing is written into the chat")

    async def test_a_chat_under_it_and_a_tabs_own_chat(self):
        top = self.chat(CHANNELS[0])
        child = self.chat()
        store.set_family(child, top, top)   # made before the mark existed
        await self.owner_says(child, mail())
        self.assertFalse(self.send.called)
        await self.owner_says(self.chat("school:course-1"), mail())
        self.assertTrue(self.send.called, "a tab marks its own chat when it holds outside text")

    async def test_codex_and_the_tools_that_look_at_the_chat_themselves(self):
        from core import bot_maker_tools, chat_archive_tools, tool_registry
        from services import connector_grants
        plain = self.chat()
        for key, marked in ((None, False), *((k, True) for k in CHANNELS)):
            sid = plain if key is None else self.chat(key)
            session_manager.append_message(sid, "user", "Make a bot for invoices and connect Gmail")
            broker = codex_app_turn.Broker(CodexBrain(session_id=sid, is_admin=True))
            self.assertEqual(broker.ctx.turn_taint.tainted, marked, key)
            ctx = tool_registry.ToolContext(session_id=sid, is_admin=True, owner_user="local")
            with patch.object(permissions, "decide", AsyncMock(return_value=permissions.Decision("allow", ""))):
                self.assertEqual(await chat_archive_tools._at_full(ctx, session_manager.get_session(sid), {}), not marked, key)
            with patch.object(connector_grants, "enabled", return_value=True):
                said = await tool_registry._request_connector_grant({"grants": []}, ctx)
            self.assertEqual("person's own conversation" in said, marked, (key, said))
            refused = bot_maker_tools.guard("create_bot", ctx) or ""
            self.assertEqual("carries outside content" in refused, marked, (key, refused))


class ABotInItsChannel(Turns):
    def setUp(self):
        super().setUp()
        self.new_bot()
        self.addCleanup(patch.stopall)
        patch.object(agent_service, "chat_endpoint", return_value="e").start()
        real = host_features.enabled
        patch.object(host_features, "enabled", lambda name: name == "full_autonomy" or real(name)).start()

    def new_bot(self):
        """One per channel: what a bot recalls from another conversation marks its turn too, which is not tested here."""
        self.bot = make_bot("Scout")
        set_mode(self.bot, "full")

    async def test_its_answer_goes_out_without_a_new_question(self):
        for key in CHANNELS:
            self.new_bot()
            self.calls, self.asked[:], self.results[:] = [("create_note", {"text": "Ship it"})], [], []
            said = await agent_routing.direct(agent_service.get(self.bot), "write the plan down", key, "Discord")
            self.assertEqual(said, "Here is the answer.")
            self.assertEqual([d for d in self.asked if d[1] != "allow"], [], (key, self.results))
            self.assertIn("Created note", self.results[0])

    async def test_what_its_owner_asks_it_for_there_still_runs(self):
        for key in CHANNELS:
            self.new_bot()
            self.calls, self.asked[:], self.results[:] = [("run_shell", {"command": "npm test"}), mail()], [], []
            await agent_routing.direct(agent_service.get(self.bot), "run npm test and mail them", key, "Discord")
            self.assertEqual({d for _, d in self.asked}, {"allow"}, (key, self.results))
            self.assertTrue(self.shell.called and self.send.called)
            sid = session_manager.get_channel_session_id(f"{key}:agent:{self.bot}")
            self.assertTrue(session_manager.fork_session(sid, 0)["untrusted_context"], "a chat made from it is marked as before")

    async def test_a_bot_in_a_chat_others_write_in_is_marked_whatever_the_channel_is_called(self):
        for key in ("conn:irc:chat:agent:someone-else", "discord:home:agent:"):
            sid = self.chat(key)
            agent_service.make_agent_chat(sid, agent_service.get(self.bot))
            self.calls, self.asked[:] = [mail()], []
            self.send.reset_mock()
            await chat_service.send_message(sid, "Email them", [], is_admin=True)
            self.assertFalse(self.send.called, (key, self.asked))


if __name__ == "__main__":
    unittest.main()
