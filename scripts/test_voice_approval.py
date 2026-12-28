"""Approving an action by voice (2.4.0 audit row 37, field report items): read-back, a confirm phrase, the paired device only,
logged, one action per yes, and unclear audio never counts. Through the one gate (core/permissions.py). No audio, no model.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_voice_approval.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

DATA = tempfile.TemporaryDirectory(prefix="kairos-voice-approval-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import httpx  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from core import accounts, host_features, permissions, phone_devices, voice_approval  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes.call_routes import router  # noqa: E402
from services import agent_calls as calls, chat_live  # noqa: E402

app = FastAPI()
app.include_router(router)
app.dependency_overrides[require_user] = lambda: "david"
PAIRED = {"id": "dev-1", "username": "david"}


class FakeConversation:
    def __init__(self, *args): pass
    async def close(self): pass


class Base(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        permissions._pending.clear(); permissions._channels.clear(); voice_approval._offers.clear()
        calls._calls.clear(); calls._locks.clear(); calls._turns.clear(); calls._conversations.clear()
        self.temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.perm = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        for p in (patch.object(calls, "ROOT", Path(self.temp.name)), patch.object(calls, "Conversation", FakeConversation), patch.object(calls, "schedule_summary", lambda call: None),
                  patch.object(chat_live, "broadcast_owner", lambda packet: None),
                  patch.object(permissions, "PERMISSIONS_FILE", os.path.join(self.perm.name, "permissions.json")),
                  patch.object(host_features, "enabled", lambda name: name in ("chat_calls", "voice_approval"))):
            p.start(); self.addCleanup(p.stop)
        self.chat = session_manager.create_session(owner_user="david")["id"]
        self.call = calls.require(calls.start(self.chat, "", "fast", "small", "david")["id"], "david")
        self.queue = permissions.open_channel(f"chat:{self.chat}")

    async def ask(self, command="send the note to Maya"):
        task = asyncio.create_task(permissions.decide(surface=f"chat:{self.chat}", tool="Bash", arguments={"command": command},
                                                      title="Run a command", description=command))
        card = await asyncio.wait_for(self.queue.get(), 5)
        return task, card["id"]

    def hear(self, text, confidence=0.95, noise=False, device=PAIRED):
        return voice_approval.hear(self.call, "david", text=text, confidence=confidence, noise=noise, device=device)


class Approval(Base):
    async def test_read_back_then_the_phrase_approves_through_the_gate_once(self):
        task, request_id = await self.ask()
        offer = voice_approval.offer(self.call, request_id, "david")
        self.assertIn("Run a command", offer["readback"]); self.assertIn("send the note to Maya", offer["readback"])
        self.assertRegex(offer["phrase"], r"^confirm [a-z]+ \d\d$")
        self.assertIn(f'say "{offer["phrase"]}"', offer["say"])
        self.assertFalse(task.done(), "reading it back approves nothing")
        self.assertEqual(self.hear("yes please go ahead")["result"], "not_confirmed", "a plain yes is not the phrase")
        self.assertEqual(self.hear("okay")["result"], "not_confirmed")
        self.assertFalse(task.done())
        self.assertEqual(self.hear(f"yes, {offer['phrase']}")["result"], "approved")
        decision = await asyncio.wait_for(task, 5)
        self.assertEqual(decision.behavior, "allow")
        self.assertEqual(self.hear(offer["phrase"])["result"], "no_offer", "one action per yes: the phrase is spent")
        rows = [r for r in voice_approval.history() if r["request"] == request_id]
        self.assertEqual([r["outcome"] for r in rows], ["offered", "not_confirmed", "not_confirmed", "approved"])
        self.assertNotIn(offer["phrase"].split()[1], str(rows), "no words are logged")
        audit = [e for e in permissions.audit() if e.get("request_id") == request_id]
        self.assertEqual(audit[-1]["via"], "voice", "the gate's own audit shows it was spoken")

    async def test_unclear_audio_never_counts(self):
        task, request_id = await self.ask()
        phrase = voice_approval.offer(self.call, request_id, "david")["phrase"]
        for kwargs in ({"confidence": 0.4}, {"confidence": None}, {"noise": True}, {"confidence": True}):
            self.assertEqual(self.hear(phrase, **{"confidence": 0.95, **kwargs})["result"], "unclear", kwargs)
        self.assertEqual(self.hear("")["result"], "unclear")
        self.assertEqual(self.hear("uh " * 12 + phrase)["result"], "unclear", "a long run of words is a conversation, not an answer")
        self.assertFalse(task.done(), "nothing was approved, nothing declined")
        task.cancel()

    async def test_only_a_paired_phone_can_approve(self):
        task, request_id = await self.ask()
        phrase = voice_approval.offer(self.call, request_id, "david")["phrase"]
        self.assertEqual(self.hear(phrase, device=None)["result"], "not_paired", "a browser session or a bridge")
        self.assertEqual(self.hear(phrase, device={"id": "x", "username": "someone"})["result"], "not_paired", "another account's phone")
        self.assertFalse(task.done())
        task.cancel()

    async def test_no_declines_and_a_negated_phrase_does_not_approve(self):
        task, request_id = await self.ask()
        phrase = voice_approval.offer(self.call, request_id, "david")["phrase"]
        self.assertEqual(self.hear(f"don't {phrase}")["result"], "not_confirmed")
        self.assertEqual(self.hear(f"no do not {phrase}")["result"], "not_confirmed")
        self.assertFalse(task.done())
        self.assertEqual(self.hear("no thanks")["result"], "declined")
        self.assertEqual((await asyncio.wait_for(task, 5)).behavior, "deny")

    async def test_what_was_read_back_must_still_be_what_is_waiting_and_an_offer_expires(self):
        task, request_id = await self.ask()
        offer = voice_approval.offer(self.call, request_id, "david", now=1000)
        self.assertEqual(voice_approval.hear(self.call, "david", text=offer["phrase"], confidence=0.9, device=PAIRED, now=1000 + 500)["result"], "expired")
        offer = voice_approval.offer(self.call, request_id, "david")
        permissions._pending[request_id].arguments["command"] = "something else entirely"
        self.assertEqual(self.hear(offer["phrase"])["result"], "changed")
        self.assertFalse(task.done())
        task.cancel()

    async def test_another_request_needs_its_own_phrase(self):
        first, first_id = await self.ask("one")
        phrase_one = voice_approval.offer(self.call, first_id, "david")["phrase"]
        second, second_id = await self.ask("two")
        phrase_two = voice_approval.offer(self.call, second_id, "david")["phrase"]
        self.assertEqual(self.hear(phrase_one)["result"] if phrase_one != phrase_two else "not_confirmed", "not_confirmed",
                         "the first phrase no longer approves: the offer moved to the second request")
        self.assertFalse(first.done()); self.assertFalse(second.done())
        self.assertEqual(self.hear(phrase_two)["result"], "approved")
        self.assertEqual((await asyncio.wait_for(second, 5)).behavior, "allow"); self.assertFalse(first.done())
        first.cancel()

    async def test_what_cannot_be_approved_by_voice_is_refused(self):
        with self.assertRaises(voice_approval.VoiceApprovalRefused):
            voice_approval.offer(self.call, "no-such-request", "david")
        task, request_id = await self.ask()
        other = calls.require(calls.start(session_manager.create_session(owner_user="david")["id"], "", "fast", "small", "david")["id"], "david")
        with self.assertRaises(voice_approval.VoiceApprovalRefused):
            voice_approval.offer(other, request_id, "david")             # another chat's request
        task.cancel()

    async def test_a_background_step_from_before_sign_in_is_its_own_persons(self):
        """Asked for "local", the owner everything had before sign-in was turned on."""
        step = permissions.Request(
            id="older", surface="chat:another", tool="run_command", target=None, title="Run a command", description="x", arguments={},
            choices=[{"id": "once", "behavior": "allow", "scope": "once"}], answer=asyncio.get_running_loop().create_future())
        step.kind, step.background, step.owner = "permission", True, "local"
        permissions._pending[step.id] = step
        for person, theirs in ((None, False), ("someone-else", False), ("david", True)):
            with self.subTest(took_the_folder_over=person), \
                    patch.object(accounts, "account_for_owner", lambda owner: "local" if owner in ("local", person) else owner):
                if theirs:
                    phrase = voice_approval.offer(self.call, step.id, "david")["phrase"]
                    self.assertEqual(self.hear(phrase)["result"], "approved")
                    self.assertTrue(step.answer.done())
                else:
                    with self.assertRaises(voice_approval.VoiceApprovalRefused):
                        voice_approval.offer(self.call, step.id, "david")

    async def test_an_ended_call_drops_its_offer(self):
        task, request_id = await self.ask()
        voice_approval.offer(self.call, request_id, "david")
        calls.end(self.call)
        self.assertNotIn(self.call["id"], voice_approval._offers)
        task.cancel()


class Routes(Base):
    async def test_the_routes_work_on_a_paired_phone_only_and_are_404_while_off(self):
        task, request_id = await self.ask()
        base = f"/api/agent-calls/{self.call['id']}/approval"
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as client:
            offer = (await client.post(base + "/offer", json={"request_id": request_id})).json()
            heard = (await client.post(base + "/hear", json={"text": offer["phrase"], "confidence": 0.95})).json()
            self.assertEqual(heard["result"], "not_paired", "a browser session cannot approve by voice")
            with patch.object(phone_devices, "device_for", lambda request: PAIRED):
                heard = (await client.post(base + "/hear", json={"text": offer["phrase"], "confidence": 0.95})).json()
            self.assertEqual(heard["result"], "approved")
            self.assertEqual((await asyncio.wait_for(task, 5)).behavior, "allow")
            with patch.object(host_features, "enabled", lambda name: False):
                self.assertEqual((await client.post(base + "/offer", json={"request_id": request_id})).status_code, 404)


if __name__ == "__main__":
    unittest.main(verbosity=1)
