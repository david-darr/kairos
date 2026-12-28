"""A step held for the person, as a card in the conversation it was held in, and Undo in Kip's Recent activity (host
features parked_step_cards and kip_activity_undo). The real gate, the real store and the real routes' functions; only the
model is absent. Off: both reads are what they were.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_parked_step_cards.py
"""
import asyncio
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_full_autonomy_gate import GateCase, make_thread  # noqa: E402

from fastapi import HTTPException  # noqa: E402

from core import host_features  # noqa: E402
from routes import bot_card_routes as routes  # noqa: E402
from services import bot_attention, bot_automation_changes as changes, bot_cards, front_desk_panel, kip_full_access, parked_steps  # noqa: E402

STEP = {"command": "rm -rf build"}


class CardCase(GateCase):
    shown = True

    def setUp(self):
        super().setUp()
        real = host_features.enabled
        flag = patch.object(host_features, "enabled", lambda name: self.shown if name == "parked_step_cards" else real(name))
        flag.start()
        self.addCleanup(flag.stop)

    async def listed(self, sid=None, user="local", **more):
        return (await routes.list_cards(thread_id=sid or self.sid, user=user, **more))["cards"]

    async def reply(self, card, action, user="local", **more):
        return await routes.respond(card, routes.RespondBody(action=action, **more), user=user)


class InTheConversation(CardCase):
    async def test_the_step_shows_where_it_was_held_and_nowhere_else(self):
        heard = []
        self.addCleanup(bot_cards.store().add_listener(heard.append))
        await self.gate("Bash", STEP)
        cards = await self.listed()
        self.assertEqual([(c["kind"], c["parked"], c["status"], c["waiting"]) for c in cards], [("approval", True, "pending", True)])
        self.assertEqual((await self.listed(status="pending"), await self.listed(status="denied")), (cards, []))
        self.assertEqual(await self.listed(make_thread(self.bot)), [], "another conversation of the same bot")
        self.assertEqual([(e["event"], e["card"]["id"]) for e in heard], [("opened", cards[0]["id"])], "an open chat hears of it")
        with self.assertRaises(HTTPException):
            await self.listed(user="someone-else")

    async def test_it_says_what_would_be_done_on_the_card_and_in_the_inbox(self):
        await self.gate("Bash", {**STEP, "description": "Tidy up"})
        self.assertEqual((await self.listed())[0]["details"]["lines"], [{"label": "Command", "value": "rm -rf build"}])
        row = next(r for r in bot_attention.inbox("local")["rows"] if r["id"].startswith("step:"))
        self.assertIn("Command: rm -rf build", str(row))

    async def test_what_the_card_shows_of_a_step(self):
        lines = lambda tool, args, said="": [(r["label"], r["value"]) for r in parked_steps.shown_lines(tool, args, said)]  # noqa: E731
        self.assertEqual(lines("send_email", {"to": ["a@example.com", "b@example.com"], "bcc": "c@example.com", "subject": "Hi", "body": "Long"}),
                         [("To", "a@example.com, b@example.com"), ("Hidden copy to", "c@example.com")])
        self.assertEqual(lines("send_email", {"to": "a@example.com", "cc": "b@example.com"}, "Send this email to a@example.com"),
                         [("Copy to", "b@example.com")], "what the title says is not said twice")
        self.assertEqual(lines("mcp__files__delete", {"arguments": {"path": "C:/Work/plan.docx"}}), [("File", "C:/Work/plan.docx")])
        self.assertEqual(lines("web_post", {"url": "https://example.com/pay"}), [("Address", "https://example.com/pay")])
        self.assertEqual(lines("order_item", {"item_name": "Desk", "count": 2}), [("Item name", "Desk"), ("Count", "2")], "no known one: the first ones")
        self.assertEqual(lines("sign_in", {"password": "hunter2"}), [("Password", "[hidden]")])
        self.assertEqual(lines("change_setting", {"setting": "voice_choice", "value": "elevenlabs"}), [], "the title says it")
        self.assertEqual(lines("Bash", None), [])

    async def test_a_command_cannot_hide_its_end_or_its_letters(self):
        [line] = parked_steps.shown_lines("Bash", {"command": "echo " + "a" * 5000 + " && rm -rf /home"})
        self.assertLess(len(line["value"]), 300)
        self.assertIn("rm -rf /home", line["value"])
        self.assertIn("5,0", line["value"], "and it says how long the whole is")
        [line] = parked_steps.shown_lines("Bash", {"command": "ls \u202e\u200bfr- mr\nrm x AKIAABCDEFGHIJKLMNOP"})
        self.assertNotRegex(line["value"], "[\u202e\u200b\n]")
        self.assertIn("↵ rm x", line["value"])
        self.assertIn("[hidden]", line["value"])

    async def test_show_all_gives_what_the_lines_shorten_or_leave_out(self):
        code = "import bpy\n" + "\n".join(f"bpy.data.objects['Part {i}'].hide_render = True" for i in range(40)) + "\nprint('done')"
        self.assertNotIn("Part 20", parked_steps.shown_lines("creative_tools", {"arguments": {"code": code}})[0]["value"])
        parked_steps.park(owner="local", bot_id=self.bot, thread_id=self.sid, tool="mcp__chat__send", row_id="asked-first",
                          title="Send a message", description="You asked first.",
                          arguments={"to": "ann", "message": "Dear Ann,\nthe price is 40.\u202e", "token": "AKIAABCDEFGHIJKLMNOP", "arguments": {"code": code}})
        inbox = lambda: [r for r in bot_attention.inbox("local")["rows"] if r["id"].startswith("step:")]  # noqa: E731
        for shown in ((await self.listed())[0]["details"]["whole"], inbox()[0]["whole"]):
            said = {entry["label"]: entry["value"] for entry in shown}
            self.assertEqual(said["Command"], code, "every line of it, as written")
            self.assertEqual(said["Message"], "Dear Ann,\nthe price is 40.", "what the lines leave out, with nothing invisible")
            self.assertNotIn("AKIA", str(shown))
            self.assertNotIn("To", said, "its line already says it")
        parked_steps.answer(parked_steps.waiting_for("local")[0]["id"], False, "local")
        self.assertNotIn("Part 20", Path(parked_steps._file()).read_text(encoding="utf-8").split('"arguments"')[0])
        self.assertNotIn("whole", (await self.listed())[0]["details"], "once answered it is not kept a second time")

    async def test_a_short_step_has_no_show_all_and_a_long_message_does(self):
        await self.gate("Bash", STEP)
        self.assertNotIn("whole", (await self.listed())[0]["details"])
        parked_steps.answer(parked_steps.waiting_for("local")[0]["id"], False, "local")
        body = "To: a@example.com\n\n" + "word " * 700 + "the end"
        parked_steps.park(owner="local", bot_id=self.bot, thread_id=self.sid, tool="send_email", row_id="asked-first",
                          title="Send this email", description=body, arguments={"to": "a@example.com", "body": body.split("\n\n")[1]})
        row = next(c for c in await self.listed() if c["waiting"])
        self.assertEqual([e["label"] for e in row["details"]["whole"]], ["The whole text"])
        self.assertTrue(row["details"]["whole"][0]["value"].endswith("the end"))

    async def test_allow_once_is_the_inbox_answer_and_settles_both(self):
        await self.gate("Bash", STEP)
        card = (await self.listed())[0]
        done = await self.reply(card["id"], "allow", remember="once")
        self.assertEqual((done["ok"], done["card"]["status"], len(self.carried)), (True, "allowed", 1))
        self.assertEqual([r for r in bot_attention.inbox("local")["rows"] if r["id"].startswith("step:")], [])
        self.assertEqual((await self.gate("Bash", STEP, True)).behavior, "allow")
        self.assertEqual((await self.gate("Bash", STEP, True)).behavior, "deny", "once")
        with self.assertRaises(HTTPException) as again:
            await self.reply(card["id"], "allow")
        self.assertEqual(again.exception.status_code, 409)

    async def test_a_no_runs_nothing_and_an_inbox_answer_settles_the_card(self):
        await self.gate("Bash", STEP)
        self.assertEqual((await self.reply((await self.listed())[0]["id"], "deny"))["card"]["status"], "denied")
        self.assertEqual(self.carried, [])
        await self.gate("Bash", {"command": "rm -rf dist"})
        row = next(r for r in bot_attention.inbox("local")["rows"] if r["id"].startswith("step:"))
        bot_attention.respond("local", row["id"], action="deny", expected_revision=row["revision"])
        self.assertEqual([c["status"] for c in await self.listed()], ["denied", "denied"])

    async def test_only_the_owner_answers_and_nothing_can_be_remembered(self):
        await self.gate("Bash", STEP)
        card = (await self.listed())[0]["id"]
        with self.assertRaises(HTTPException) as other:
            await self.reply(card, "allow", user="someone-else")
        self.assertEqual(other.exception.status_code, 404)
        for wrong in ({"action": "allow", "remember": "always"}, {"action": "answer"}, {"action": "allow", "choice_id": "x"}):
            with self.assertRaises(HTTPException) as refused:
                await self.reply(card, **wrong)
            self.assertEqual(refused.exception.status_code, 422)
        self.assertEqual(len(self.waiting()), 1, "still waiting")

    async def test_a_secret_in_the_words_is_hidden(self):
        with patch.object(parked_steps, "_show", lambda *_: None):
            parked_steps.park(owner="local", bot_id=self.bot, thread_id=self.sid, tool="Bash", arguments={"a": 1}, title="Run it",
                              description="uses AKIAABCDEFGHIJKLMNOP", row_id="delete")
        self.assertIn("[hidden]", (await self.listed())[0]["details"]["summary"])


class Off(CardCase):
    shown = False

    async def test_off_only_the_inbox_shows_it(self):
        heard = []
        self.addCleanup(bot_cards.store().add_listener(heard.append))
        await self.gate("Bash", STEP)
        self.assertEqual((await self.listed(), heard, len(self.waiting())), ([], [], 1))
        with self.assertRaises(HTTPException):
            await self.reply(parked_steps.CARD + self.waiting()[0]["id"], "allow")
        self.assertEqual(len(self.waiting()), 1)


class Undo(unittest.TestCase):
    def rows(self, on, user="local"):
        now = time.time()
        receipt = {"summary": "Made the routine Morning tidy", "state": "applied", "undoable": True, "undo_expired": False}
        known = {"r-can": receipt, "r-undone": {**receipt, "state": "undone", "undoable": False},
                 "r-late": {**receipt, "undoable": False, "undo_expired": True}}

        class Store:
            def get(self, ident, owner):
                if owner != "local" or ident not in known:
                    raise changes.NotFound()
                return known[ident]
        kept = [{"at": now - i, "text": f"Used it {i}", "why": "own", "undo": ident} for i, ident in enumerate((*known, "r-gone"))]
        with patch.object(kip_full_access, "activity", lambda: [dict(r) for r in kept]), patch.object(kip_full_access, "enabled", lambda: True), \
                patch.object(changes, "store", Store), \
                patch.object(host_features, "enabled", lambda name: on if name == "kip_activity_undo" else False):
            return [(r["text"], r.get("undo"), r.get("undo_state")) for r in front_desk_panel.activity(user) if r.get("kind") == "action"]

    def test_each_change_says_what_became_of_it(self):
        words = "Made the routine Morning tidy (its own idea)"
        self.assertEqual(self.rows(True), [(words, "r-can", "can"), (words, "r-undone", "undone"), (words, "r-late", "expired"),
                                           ("Used it 3", None, None)])
        self.assertEqual({r[1] for r in self.rows(True, "someone-else")}, {None}, "never another person's receipt")

    def test_off_the_rows_are_what_they_were(self):
        self.assertEqual(self.rows(False), [(f"Used it {i}", ident, None) for i, ident in enumerate(("r-can", "r-undone", "r-late", "r-gone"))])


del CardCase, GateCase   # the shared cases above are bases only

if __name__ == "__main__":
    unittest.main()
