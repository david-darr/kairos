"""What nothing brings back asks once outside text counts for the turn or the chat (core/full_autonomy.py NO_WAY_BACK): a note, a
task, an event and a standing rule, with one plain card, in every chat mode and at every bot level, for every kind of model, in a
call too. A chat that read nothing from outside goes on as before. The real gate and stores; only the model is absent.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_deletes_after_outside.py
"""
import asyncio
import unittest
from unittest.mock import patch

from bots_approvals_harness import ApprovalCase, ctx_for, make_bot, make_thread, set_mode
from core import bot_policy, full_autonomy, permissions, session_manager_store as store, tool_registry as registry
from core.session_manager import session_manager
from core.turn_taint import TurnTaint
from services import standing_rules
from services.calendar_service import calendar_service
from services.notes_service import notes_service
from services.task_service import task_service

MODES = ("auto", "base")


class Case(ApprovalCase):
    def setUp(self):
        super().setUp()
        self.chat = session_manager.create_session()["id"]
        held = patch.object(registry, "_rules_owner_or_refusal", lambda ctx: ("local", None))
        held.start()
        self.addCleanup(held.stop)

    def things(self):
        """One of each: (tool, arguments, whether it is still there)."""
        note = notes_service.create_note("Buy milk")["id"]
        event = calendar_service.create_event("Dentist", "2027-01-04T09:00:00", "2027-01-04T10:00:00")["id"]
        task = task_service.create_task("Weekly mail", "Write it", "interval", interval_seconds=3600)["id"]
        rule = standing_rules.add("local", f"Be brief {note}")["id"]

        def event_there():
            try:
                return bool(calendar_service.get_event(event))
            except KeyError:
                return False
        return [("delete_note", {"note_id": note}, lambda: any(n["id"] == note for n in notes_service.list_notes())),
                ("delete_event", {"event_id": event}, event_there),
                ("delete_task", {"task_id": task}, lambda: bool(task_service.get_task(task))),
                ("remove_standing_rule", {"id": rule}, lambda: any(r["id"] == rule for r in standing_rules.list_for("local")))]

    def mode(self, name):
        session_manager.set_permission_mode(self.chat, name)

    def ctx(self, mark="", **about):
        ctx = registry.ToolContext(session_id=self.chat, is_admin=True, turn_taint=TurnTaint(), owner_user="local")
        if mark:
            ctx.turn_taint.mark(mark)
        for key, value in about.items():
            setattr(ctx.turn_taint, key, value)
        return ctx

    async def run_it(self, tool, args, ctx, answer="once", surface=registry.OPENAI):
        """(what the model reads, the cards that showed), with the chat's window open."""
        queue, cards = permissions.open_channel(ctx.permission_surface), []
        work = asyncio.create_task(registry.call(tool, args, ctx, surface))
        while not work.done():
            waiting = asyncio.create_task(queue.get())
            await asyncio.wait({work, waiting}, timeout=10, return_when=asyncio.FIRST_COMPLETED)
            if waiting.done():
                if "permission_closed" in waiting.result():
                    continue
                cards.append(waiting.result())
                self.assertTrue(permissions.answer(cards[-1]["id"], answer, "local"))
            else:
                waiting.cancel()
        return str(await work), cards


class InAChat(Case):
    async def test_a_chat_that_read_nothing_from_outside_stays_as_it_was(self):
        self.mode("auto")
        for tool, args, there in self.things():
            with self.subTest(tool):
                _said, cards = await self.run_it(tool, args, self.ctx())
                self.assertEqual((cards, there()), ([], False))
        self.mode("base")
        for tool, args, there in self.things()[:3]:
            with self.subTest(tool, mode="base"):
                _said, cards = await self.run_it(tool, args, self.ctx())
                self.assertEqual((cards, there()), ([], False))

    async def test_a_turn_that_read_outside_text_asks_with_one_plain_card(self):
        for mode in MODES:
            self.mode(mode)
            for surface in (registry.OPENAI, registry.CLAUDE, registry.CODEX):
                for answer, stays in (("reject", True), ("once", False)):
                    for tool, args, there in self.things():
                        with self.subTest(tool, mode=mode, surface=surface, answer=answer):
                            said, cards = await self.run_it(tool, args, self.ctx("a mail"), answer, surface)
                            self.assertEqual((len(cards), there()), (1, stays), said)
                            if stays:
                                self.assertTrue(said.startswith("Not "), said)

    async def test_the_card_names_the_thing_and_offers_no_always(self):
        self.mode("auto")
        for (tool, args, _there), name in zip(self.things()[:3], ("Buy milk", "Dentist", "Weekly mail")):
            _said, (card,) = await self.run_it(tool, args, self.ctx("a mail"), "reject")
            self.assertIn(name, card["description"])
            self.assertEqual([c["id"] for c in card["choices"]], ["once", "reject"])

    async def test_a_saved_yes_does_not_answer_it(self):
        self.mode("base")
        permissions._remember({"id": "r", "tool": "delete_note", "content": None, "behavior": "allow", "scope": "forever",
                               "granted_at": 0, "granted_by": "local", "source": "asked"}, f"chat:{self.chat}")
        tool, args, there = self.things()[0]
        _said, cards = await self.run_it(tool, args, self.ctx("a mail"), "reject")
        self.assertEqual((len(cards), there()), (1, True))

    async def test_the_message_right_after_asks_too(self):
        self.mode("auto")
        tool, args, there = self.things()[0]
        _said, cards = await self.run_it(tool, args, self.ctx())
        self.assertEqual((cards, there()), ([], False))
        read = TurnTaint(session_id=self.chat)
        read.mark("a mail")
        for tool, args, there in self.things():
            with self.subTest(tool):
                _said, cards = await self.run_it(tool, args, self.ctx(), "reject")
                self.assertEqual((len(cards), there()), (1, True))

    async def test_a_look_of_the_command_lines_own_counts(self):
        self.mode("auto")
        tool, args, there = self.things()[0]
        _said, cards = await self.run_it(tool, args, self.ctx(looked_outside=True), "reject")
        self.assertEqual((len(cards), there()), (1, True))

    async def test_a_chat_started_with_a_mails_words_asks(self):
        self.mode("auto")
        store.update_document(self.chat, lambda doc: doc.update(untrusted_context="a mail's words"))
        self.assertTrue(store.turn_mark(session_manager.get_session(self.chat)))
        for tool, args, there in self.things():
            with self.subTest(tool):
                _said, cards = await self.run_it(tool, args, self.ctx(), "reject")
                self.assertEqual((len(cards), there()), (1, True))

    async def test_nobody_there_nothing_goes(self):
        for surface in ("task:none", f"chat:{self.chat}"):
            for tool, args, there in self.things():
                with self.subTest(tool, surface=surface), \
                        patch.object(registry.ToolContext, "permission_surface", property(lambda _ctx, at=surface: at)), \
                        patch.object(permissions, "background_owner", lambda _surface: None):
                    said = str(await asyncio.wait_for(registry.call(tool, args, self.ctx("a mail"), registry.OPENAI), 10))
                    self.assertTrue(said.startswith("Not "), said)
                    self.assertTrue(there())

    async def test_in_a_call_it_is_refused_and_handed_on(self):
        self.mode("auto")
        token = permissions.SPOKEN_STEP.set({"on": True})
        self.addCleanup(permissions.SPOKEN_STEP.set, None)
        for tool, args, there in self.things():
            with self.subTest(tool):
                said, cards = await self.run_it(tool, args, self.ctx("a mail"))
                self.assertEqual((cards, there()), ([], True), said)
                self.assertIn(permissions.IN_A_CALL[:30], said)
        permissions.SPOKEN_STEP.reset(token)


class WithABot(Case):
    async def test_every_level_asks_after_outside_text(self):
        bot = make_bot("Heron")
        sid = make_thread(bot)
        TurnTaint(session_id=sid).mark("a mail")
        for level in ("ask", "edits", "auto", "full"):
            set_mode(bot, level)
            for ctx in (ctx_for(bot, sid), ctx_for(bot, sid)):
                for tool, args, there in self.things():
                    with self.subTest(tool, level=level):
                        said, cards = await self.run_it(tool, args, ctx, "reject")
                        self.assertTrue(said.startswith("Not "), said)
                        self.assertTrue(there())
                        self.assertLessEqual(len(cards), 1)


class TheList(unittest.TestCase):
    # A deleting tool that needs no question here, and what brings the thing back or who asks.
    COVERED = {"design_boards": "the design's own versions", "manage_routine": "its trash and Undo", "manage_trigger": "its Undo",
               "google_drive": "its own card", "google_sheets": "its own card", "google_forms": "its own card",
               "google_calendar": "its own card", "microsoft_files": "its own card", "microsoft_calendar": "its own card",
               "manage_email_filter": "asks every time", "propose_bot_deletion": "a proposal only"}

    def test_every_tool_that_deletes_is_judged(self):
        import app  # noqa: F401 - every module registers its tools
        found = set()
        for name, spec in registry._REGISTRY.items():
            if spec.effect == registry.READ:
                continue
            actions = ((spec.schema.get("properties") or {}).get("action") or {}).get("enum") or [""]
            for action in actions:
                if bot_policy.classify(name, {"action": action} if action else {}).kind == bot_policy.DESTRUCTIVE:
                    found.add(name)
        self.assertEqual(sorted(found - set(self.COVERED) - full_autonomy.NO_WAY_BACK), [],
                         "say what brings it back, or put it in core/full_autonomy.py NO_WAY_BACK")


if __name__ == "__main__":
    unittest.main()
