"""Texts in the morning send queue (host feature morning_queue_texts; services/send_queue_texts.py). The real app on a
throwaway folder with a pretend Mac: no real text is sent. What this proves: a queued text goes nowhere until the owner's tap;
it then goes once, exactly as shown, to the person shown; and it is judged again right before (kill switch, blocked list,
limits, quiet hours, the bot's own access, who the chat is with now). An answer that never came is not sent again.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_send_queue_texts.py
"""
import os
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import test_mac_tools as base  # noqa: E402
from core import accounts, host_features, mac_channel, mac_tools, safety_controls, send_rules, tool_registry  # noqa: E402
from services import send_queue, send_queue_texts as texts  # noqa: E402

setUpModule, tearDownModule = base.setUpModule, base.tearDownModule
BODY = "Running ten minutes late.\nSee you there."
URL = "/api/safety/send-queue"


class QueuedTexts(base.MacCase):
    def setUp(self):
        super().setUp()
        on = {name: name in ("morning_send_queue", "morning_queue_texts") for name in host_features.FEATURES
              if name in texts_flags()}
        flags = patch.dict(host_features.FEATURES, on)
        flags.start()
        self.addCleanup(flags.stop)
        with self.as_ana():
            if os.path.exists(send_queue._file()):
                os.remove(send_queue._file())
        self.web = base.BROWSERS["ana"]
        self.session = base.chat("ana")
        self.mac = self.connect()[0]

    def as_ana(self):
        return accounts.as_account(base.account("ana"))

    def queue(self, body=BODY, bot=None, **more):
        said = base.text_of(base.run(call_and_go, "ana", "queue_text", {"chat": "c1", "text": body, **more},
                                     base.context("ana", self.session, bot)))
        return said

    def item(self):
        return self.web.get(URL).json()["items"][0]

    def approve(self, item=None):
        item = item or self.item()
        return self.web.post(URL + "/approve", json={"items": [{"id": item["id"], "hash": item["hash"]}]}).json()

    def tick(self, now=None):
        async def one():
            with self.as_ana():
                return await texts.send_due(now)
        return base.run(one)

    def held(self, words):
        self.assertIn("held", self.tick()[0])
        self.assertIn(words, self.item()["result"])
        self.assertEqual((self.item()["status"], self.mac.calls), ("held", []))

    def test_it_waits_for_the_tap_then_goes_once_exactly_as_shown(self):
        self.assertIn("Nothing was sent", self.queue())
        item = self.item()
        self.assertEqual((item["kind"], item["status"], item["message"]["body"]), ("text", "queued", BODY))
        self.assertEqual(item["message"]["to"], [f"{base.NAME} ({base.NUMBER})"], "who the Mac says it is, not the model")
        self.assertEqual((self.tick(), self.mac.calls), ([], []))
        self.assertEqual(self.approve()["approved"], [item["id"]])
        self.assertEqual(self.mac.calls, [], "the tap itself sends nothing; the scheduler's step does")
        self.assertEqual(self.tick(), [f"{item['id']}: sent"])
        self.assertEqual(self.tick(), [])
        self.assertEqual(len(self.mac.calls), 1)
        call = self.mac.calls[0]
        self.assertEqual((call["tool"], call["args"]), ("mac_messages_send", {"chat": "c1", "text": BODY}))
        self.assertEqual(call["approval"]["args_sha256"], mac_tools.args_sha256(call["args"]))
        self.assertEqual(self.item()["status"], "sent")

    def test_it_says_when_the_turn_had_read_outside_content(self):
        self.queue()
        self.assertFalse(self.item()["outside"])
        ctx = base.context("ana", self.session)
        ctx.turn_taint.mark("a web page")
        base.run(call_and_go, "ana", "queue_text", {"chat": "c1", "text": "Second"}, ctx)
        self.assertEqual((self.item()["message"]["body"], self.item()["outside"]), ("Second", True))

    def test_a_changed_text_needs_a_new_look(self):
        self.queue()
        seen = self.item()
        edited = self.web.put(f"{URL}/{seen['id']}", json={"body": BODY.replace("\n", " "), "to": "someone else"}).json()["items"][0]
        self.assertEqual(edited["message"]["to"], seen["message"]["to"], "an edit changes the words, never the person")
        self.assertIn("changed since you looked", self.approve(seen)["refused"][0]["why"])
        self.approve(edited)
        with self.as_ana():
            rows = send_queue._load()
            rows[0]["message"]["body"] = "Something else"
            send_queue._save(rows)
        self.held("changed after you approved")
        self.assertEqual(self.web.put(f"{URL}/{seen['id']}", json={"body": "x"}).status_code, 400)

    def test_every_rule_is_judged_again_right_before_it_goes(self):
        def fresh():
            with self.as_ana():
                send_queue._save([])
            self.queue()
            self.approve()
        fresh()
        with patch.object(safety_controls, "halted", return_value="The kill switch is on."):
            self.held("kill switch")
        fresh()
        with patch.object(safety_controls, "blocked_phone", return_value=base.NUMBER):
            self.held("blocked list")
        fresh()
        with patch.object(mac_channel, "describe", other_person):
            self.held("no longer with the person")
        fresh()
        with patch.object(send_rules, "refusal", refuse):
            self.held("the daily limit")
        fresh()
        with patch.object(mac_channel, "refusal", return_value="This bot may not use Messages on your Mac."):
            self.held("may not use Messages")
        fresh()
        with patch.object(send_rules, "refusal", side_effect=RuntimeError("broken")):
            self.held("could not check")

    def test_quiet_hours_and_an_absent_mac_make_it_wait_then_hold(self):
        self.queue()
        self.approve()
        with patch.dict(host_features.FEATURES, {"text_quiet_hours": True}), patch.object(send_rules, "in_quiet_hours", return_value=True):
            self.assertEqual(self.tick(), [])
            self.assertIn("Waiting for quiet hours", self.item()["result"])
        with patch.object(mac_channel, "connected", return_value=False):
            self.assertEqual(self.tick(), [])
            self.assertEqual((self.item()["status"], self.item()["result"]), ("approved", "Waiting for your Mac to connect."))
            self.tick(time.time() + (texts.WAIT_HOURS + 1) * 3600)
        self.assertEqual((self.item()["status"], self.mac.calls), ("held", []))
        self.assertEqual(self.tick(), [], "a held text never goes by itself")

    def test_an_approved_text_that_waits_can_be_taken_back(self):
        self.queue()
        self.approve()
        self.assertEqual(self.web.post(URL + "/reject", json={"ids": [self.item()["id"]]}).status_code, 200)
        self.assertEqual((self.tick(), self.item()["status"], self.mac.calls), ([], "rejected", []))

    def test_no_answer_is_unsure_and_never_sent_again(self):
        self.queue()
        self.approve()
        with patch.object(mac_channel, "call", side_effect=mac_channel.MacUnavailable("no answer")):
            self.assertIn("unsure", self.tick()[0])
        self.assertEqual((self.tick(), self.item()["status"], self.mac.calls), ([], "unsure", []))
        with self.as_ana():
            rows = send_queue._load()
            rows[0].update(status="sending", marked_at=time.time() - texts.STUCK_SECONDS - 1)
            send_queue._save(rows)
        self.assertEqual((self.tick(), self.item()["status"], self.mac.calls), ([], "unsure", []), "Kairos closed while sending")

    def test_only_the_owner_sees_approves_or_edits_it(self):
        self.queue()
        item = self.item()
        ben = base.BROWSERS["ben"]
        self.assertEqual(ben.get(URL).json()["items"], [])
        self.assertEqual(ben.post(URL + "/approve", json={"items": [{"id": item["id"], "hash": item["hash"]}]}).json()["approved"], [])
        self.assertEqual(ben.put(f"{URL}/{item['id']}", json={"body": "x"}).status_code, 400)
        self.assertEqual(self.item()["status"], "queued")

    def test_what_cannot_be_queued(self):
        for body in ("", "   ", "x" * (texts.MAX_TEXT + 1)):
            self.assertIn("Not queued", self.queue(body))
        with patch.object(mac_channel, "describe", nobody):
            self.assertIn("could not say who", self.queue())
        with patch.object(safety_controls, "blocked_phone", return_value=base.NUMBER):
            self.assertIn("blocked list", self.queue())
        with patch.object(mac_channel, "refusal", return_value="This bot may not use Messages on your Mac."):
            self.assertIn("may not use Messages", self.queue())
        self.assertEqual(self.web.get(URL).json()["items"], [])

    def test_on_by_default_and_off_sends_nothing(self):
        self.assertIn('"morning_queue_texts": True,', Path(host_features.__file__).read_text(encoding="utf-8"))

        def offered():
            with self.as_ana():
                return "queue_text" in {s.name for s in tool_registry.specs(tool_registry.OPENAI, is_admin=True)}
        self.assertTrue(offered())
        self.queue()
        self.approve()
        for flag in ("morning_queue_texts", "morning_send_queue"):
            with patch.dict(host_features.FEATURES, {flag: False}):
                self.assertFalse(offered(), flag)
                self.assertEqual(self.tick(), [], flag)
        self.queue()
        with patch.dict(host_features.FEATURES, {"morning_queue_texts": False}):
            self.assertIn("off on this Kairos", self.approve()["refused"][0]["why"])
        self.mac.close()
        self.macs.remove(self.mac)
        self.assertFalse(offered(), "no Mac, no text to queue")
        self.assertEqual(self.mac.calls, [])


def texts_flags():
    return {"morning_send_queue", "morning_queue_texts", "text_quiet_hours", "send_daily_limits", "send_guard_block",
            "send_recipient_lists", "deferred_by_request", "draft_means_draft", "delete_after_send_guard"}


async def other_person(*_args):
    return {"name": "Someone Else", "handle": "+15550009999", "service": "iMessage"}


async def nobody(*_args):
    return None


async def refuse(*_args, **_kwargs):
    return "You reached the daily limit."


async def call_and_go(name, tool, args, ctx):
    """A write tool's call; where the chat's mode asks first, the person says yes."""
    import asyncio
    with accounts.as_account(base.account(name)):
        surface = ctx.permission_surface
        cards = base.permissions.open_channel(surface)
        try:
            task = asyncio.ensure_future(tool_registry.call(tool, args, ctx, tool_registry.OPENAI))
            card = asyncio.ensure_future(cards.get())
            await asyncio.wait({task, card}, timeout=10, return_when=asyncio.FIRST_COMPLETED)
            if card.done():
                base.permissions.answer(card.result()["id"], "once", name)
            card.cancel()
            return await asyncio.wait_for(task, timeout=15)
        finally:
            base.permissions.close_channel(surface)


if __name__ == "__main__":
    unittest.main()
