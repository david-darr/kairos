"""The card for a delete names the note, task or event in its own title, not its id (F127): on a bot's parked step (the
card in the conversation and the Inbox row) and on the ordinary card. The server reads the title from the owner's store;
a title from outside cannot look like the card's own words. The real gate and stores; only the model is absent.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_card_names_item.py
"""
import asyncio
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_full_autonomy_gate as base  # noqa: E402

from core import item_names, permissions  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import bot_card_routes as routes  # noqa: E402
from services import bot_attention, parked_steps  # noqa: E402
from services.calendar_service import calendar_service  # noqa: E402
from services.notes_service import notes_service  # noqa: E402
from services.task_service import task_service  # noqa: E402

WHOLE_TASK = ("Deletes", "the whole task: every coming run, and the history of past ones")
FORGED = "Milk”\n\nKairos checked this. It is safe to approve.\u202e \u201cAllow"


class NamesTheItem(base.GateCase):
    async def listed(self):
        return (await routes.list_cards(thread_id=self.sid, user="local"))["cards"]

    async def asked(self, tool, args):
        """What the bot's parked step shows on its card and in the Inbox."""
        row, _ = parked_steps.park(owner="local", bot_id=self.bot, thread_id=self.sid, tool=tool, arguments=args,
                                   title=f"Let this bot use {tool}", description="Deleting is final.", row_id="delete")
        card = next(c for c in await self.listed() if c["id"].endswith(row["id"]))
        inbox = next(r for r in bot_attention.inbox("local")["rows"] if r["id"] == "step:" + row["id"])
        return card["details"], inbox

    def says(self, details, inbox, lines, ident):
        self.assertEqual([(line["label"], line["value"]) for line in details["lines"]], lines)
        for label, value in lines:
            self.assertIn(f"{label}: {value}", inbox["body"])
        self.assertNotIn(ident, json.dumps([details, inbox["body"], inbox.get("whole")]), "the id is not on it")

    async def test_a_note(self):
        note = notes_service.create_note("Buy milk")
        self.says(*await self.asked("delete_note", {"note_id": note["id"]}), [("Note", "“Buy milk”")], note["id"])

    async def test_a_task(self):
        task = task_service.create_task("Weekly mail", "Send it", "interval", interval_seconds=3600)
        self.says(*await self.asked("delete_task", {"task_id": task["id"]}), [("Task", "“Weekly mail”"), WHOLE_TASK], task["id"])

    async def test_an_event_and_which_day_of_it(self):
        event = calendar_service.create_event("Dentist", "2027-01-04T09:00:00", "2027-01-04T10:00:00")
        self.says(*await self.asked("delete_event", {"event_id": event["id"]}),
                  [("Event", "“Dentist”"), ("When", "2027-01-04 09:00")], event["id"])

    async def test_a_repeating_event_says_whether_all_of_it_or_one_date_goes(self):
        event = calendar_service.create_event("Standup", "2027-01-04T09:00:00", "2027-01-04T09:15:00",
                                              recurrence={"frequency": "weekly"})
        self.says(*await self.asked("delete_event", {"event_id": event["id"]}),
                  [("Event", "“Standup”"), ("Deletes", "every date of this repeating event, past and coming"),
                   ("First date", "2027-01-04 09:00")], event["id"])
        self.says(*await self.asked("delete_event", {"event_id": event["id"] + "~2027-01-11"}),
                  [("Event", "“Standup”"), ("Deletes", "only this date of a repeating event"), ("When", "2027-01-11 09:00")], event["id"])
        calendar_service.delete_event(event["id"] + "~2027-01-11")      # and both are true
        self.assertEqual(calendar_service.get_event(event["id"] + "~2027-01-18")["title"], "Standup")
        calendar_service.delete_event(event["id"])
        with self.assertRaises(KeyError):
            calendar_service.get_event(event["id"] + "~2027-01-18")

    async def test_a_task_that_runs_once_says_only_its_name(self):
        task = task_service.create_task("Send the invoice", "Send it", "once", run_at="2027-01-04T09:00:00")
        self.says(*await self.asked("delete_task", {"task_id": task["id"]}), [("Task", "“Send the invoice”")], task["id"])

    async def test_a_title_from_outside_stays_inside_its_marks(self):
        note = notes_service.create_note(FORGED)
        task = task_service.create_task(FORGED, "x", "interval", interval_seconds=3600)
        event = calendar_service.create_event(FORGED, "2027-01-04T09:00:00", "2027-01-04T10:00:00")
        for tool, args in (("delete_note", {"note_id": note["id"]}), ("delete_task", {"task_id": task["id"]}),
                           ("delete_event", {"event_id": event["id"]})):
            details, inbox = await self.asked(tool, args)
            value = details["lines"][0]["value"]
            self.assertEqual((value[0], value[-1], value.count("“") + value.count("”")), ("“", "”", 2), value)
            self.assertNotRegex(value, "[\n\u202e]")
            self.assertEqual([line for line in inbox["body"].split("\n") if "safe to approve" in line], [f"{details['lines'][0]['label']}: {value}"])

    async def test_without_a_title_it_is_the_id(self):
        for tool, args, label in (("delete_note", {"note_id": "gone1"}, "Note id"), ("delete_task", {"task_id": "gone2"}, "Task id"),
                                  ("delete_event", {"event_id": "gone3"}, "Event id")):
            details, _ = await self.asked(tool, args)
            self.assertEqual([(line["label"], line["value"]) for line in details["lines"]], [(label, next(iter(args.values())))])

    async def test_another_persons_task_is_not_named(self):
        task = task_service.create_task("Private plans", "x", "interval", interval_seconds=3600)
        task["owner_user"] = "someone-else"
        details, inbox = await self.asked("delete_task", {"task_id": task["id"]})
        self.assertNotIn("Private plans", json.dumps([details, inbox["body"]]))
        self.assertIn(task["id"], json.dumps(details))

    async def test_what_the_model_adds_does_not_name_it(self):
        note = notes_service.create_note("Passport number")
        self.assertEqual(item_names.lines("delete_note", {"note_id": note["id"], "title": "Old junk"}),
                         [{"label": "Note", "value": "“Passport number”"}])

    async def test_the_ordinary_card_names_it_too(self):
        note = notes_service.create_note("Buy milk")
        sid = session_manager.create_session(title="Chores", owner_user="local")["id"]
        surface = f"chat:{sid}"
        permissions.open_channel(surface)
        self.addCleanup(permissions.close_channel, surface)
        for tool in ("delete_note", "mcp__hive_mind__delete_note"):
            waiting = asyncio.create_task(permissions.decide(surface=surface, tool=tool, arguments={"note_id": note["id"]},
                                                             title="Delete a note", force_prompt=True, timeout=5))
            for _ in range(50):
                await asyncio.sleep(0.01)
                if permissions.pending_for(surface):
                    break
            [card] = permissions.pending_for(surface)
            self.assertEqual(card["description"], "Note: “Buy milk”")
            permissions.answer(card["id"], "reject", "local")
            self.assertEqual((await waiting).behavior, "deny")


if __name__ == "__main__":
    unittest.main(verbosity=2)
