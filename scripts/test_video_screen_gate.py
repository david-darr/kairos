"""The person's yes for a screen recording (core/video_screen_gate.py): the card shows the source, every step and every typed
text whole; the level Full and a chat's Auto go ahead without asking, by one switch; everything else asks through the one gate.
And the second look at the real field before anything is typed.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_video_screen_gate.py
"""
import asyncio
import sys
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bots_approvals_harness import (ApprovalCase, bot_policy, ctx_for, make_bot, make_thread, permissions,  # noqa: E402
                                    session_manager, set_mode, tool_registry, unittest)

from core import chat_makes, full_autonomy, host_features, video_screen_gate as gate, video_tools  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from services import parked_steps  # noqa: E402

LONG = "Plan my week around " + "the garden, " * 30 + "and nothing else."
ARGS = {"source": "demo", "steps": [{"do": "open"}, {"do": "click", "target": {"role": "textbox", "name": "Message"}}, {"do": "type", "text": LONG}]}


class Case(ApprovalCase):
    def setUp(self):
        super().setUp()
        for item in (patch.object(parked_steps, "_file", lambda: self.dir.name + "/parked.json"), patch.object(parked_steps, "_carry_on", lambda row: None)):
            item.start()
            self.addCleanup(item.stop)

    def chat(self, tainted=False, admin=True, sid=None):
        turn = TurnTaint()
        if tainted:
            turn.mark("a web page")
        return replace(ctx_for(None, sid or session_manager.create_session()["id"]), turn_taint=turn, is_admin=admin)

    def auto(self, ctx):
        real = session_manager.get_session
        item = patch.object(session_manager, "get_session", lambda sid: {**real(sid), **({"permission_mode": "auto"} if sid == ctx.session_id else {})} if real(sid) else None)
        item.start()
        self.addCleanup(item.stop)

    def bot(self, mode, tainted=False):
        bot = make_bot("Screen")
        set_mode(bot, mode)
        ctx = self.chat(tainted, sid=make_thread(bot))
        return replace(ctx, agent_id=bot)

    async def card(self, ctx, args=ARGS, choice="once"):
        """The card this asks with, and what came of the answer: the checked plan, or the words of the refusal."""
        queue = permissions.open_channel(ctx.permission_surface)
        task = asyncio.create_task(gate.approved(args, ctx))
        shown = await asyncio.wait_for(queue.get(), 5)
        self.assertTrue(permissions.answer(shown["id"], choice, "local"))
        try:
            return shown, await asyncio.wait_for(task, 5)
        except ValueError as refused:
            return shown, str(refused)

    async def unasked(self, ctx, args=ARGS):
        queue = permissions.open_channel(ctx.permission_surface)
        got = await asyncio.wait_for(gate.approved(args, ctx), 5)
        self.assertTrue(queue.empty(), "no card")
        return got


class Asking(Case):
    async def test_the_card_says_everything_and_covers_one_recording(self):
        shown, got = await self.card(self.chat())
        self.assertEqual(shown["tool"], gate.TOOL)
        self.assertIn("made-up data", shown["description"])
        self.assertIn("without internet", shown["description"])
        self.assertIn(LONG, shown["description"])
        self.assertIn(LONG, shown["whole"][0]["value"], "Show all has every step too")
        self.assertEqual([c["id"] for c in shown["choices"]], ["once", "reject"], "a yes is for these steps, never for later ones")
        self.assertEqual(got["steps"][2]["text"], LONG)

    async def test_a_no_records_nothing(self):
        _shown, said = await self.card(self.chat(), choice="reject")
        self.assertIsInstance(said, str)

    async def test_what_cannot_be_recorded_never_becomes_a_question(self):
        ctx = self.chat()
        queue = permissions.open_channel(ctx.permission_surface)
        for bad in ({**ARGS, "source": "https://example.com"}, {**ARGS, "source": "screen"},
                    {"source": "demo", "steps": [{"do": "type", "target": {"role": "textbox", "name": "Password"}, "text": "x"}]}):
            with self.assertRaises(ValueError):
                await gate.approved(bad, ctx)
        self.assertTrue(queue.empty())

    async def test_not_where_people_outside_kairos_write(self):
        with patch.object(video_tools, "_outsiders_write", lambda sid: True), self.assertRaisesRegex(ValueError, "outside Kairos"):
            await gate.approved(ARGS, self.chat())

    async def test_nobody_there_is_a_no(self):
        with self.assertRaises(ValueError):
            await gate.approved(ARGS, self.chat())

    async def test_the_yes_is_for_the_version_shown(self):
        made = {"id": "m1", "type": "app", "title": "Garden", "latest": 3}
        with patch.object(chat_makes, "require_chat", lambda i, sid: dict(made)):
            ctx = self.chat()
            queue = permissions.open_channel(ctx.permission_surface)
            task = asyncio.create_task(gate.approved({**ARGS, "source": {"kind": "make", "id": "m1"}}, ctx))
            shown = await asyncio.wait_for(queue.get(), 5)
            made["latest"] = 4
            permissions.answer(shown["id"], "once", "local")
            got = await asyncio.wait_for(task, 5)
        self.assertIn("version 3", shown["description"])
        self.assertEqual(got["source"]["version"], 3)


class Levels(Case):
    async def test_full_goes_ahead(self):
        for on in (True, False):
            real = host_features.enabled
            with self.subTest(full_autonomy=on), patch.object(host_features, "enabled", lambda n: on if n == full_autonomy.FEATURE else real(n)):
                self.assertEqual((await self.unasked(self.bot("full")))["fps"], 60)

    async def test_every_lower_level_asks(self):
        for mode in ("ask", "edits", "custom"):
            with self.subTest(mode):
                self.fake_cards()
                shown, got = await self.card(self.bot(mode))
                self.assertIn(LONG, shown["description"])
                self.assertIsInstance(got, dict)

    async def test_a_chat_on_auto_goes_ahead_and_only_for_an_admin(self):
        ctx = self.chat()
        self.auto(ctx)
        await self.unasked(ctx)
        shown, _ = await self.card(replace(ctx, is_admin=False))
        self.assertEqual(shown["tool"], gate.TOOL)

    async def test_one_switch_makes_them_ask_too(self):
        ctx = self.chat()
        self.auto(ctx)
        with patch.object(gate, "ASKS_AT_FULL", True):
            shown, _ = await self.card(ctx)
            self.assertIn(gate.EVERY_ONE, shown["description"])
            real = host_features.enabled
            with patch.object(host_features, "enabled", lambda n: n != full_autonomy.FEATURE and real(n)):
                self.fake_cards()
                shown, _ = await self.card(self.bot("full"))
                self.assertIn(gate.EVERY_ONE, shown["description"])
            with patch.object(host_features, "enabled", lambda n: n == full_autonomy.FEATURE or real(n)):
                with self.assertRaises(ValueError):     # it waits in the Inbox while the rest goes on
                    await asyncio.wait_for(gate.approved(ARGS, self.bot("full")), 5)
                self.assertIn(LONG, str(parked_steps.waiting_for("local")))

    async def test_at_full_reading_a_page_first_changes_nothing(self):
        await self.unasked(self.bot("full", tainted=True))      # it reaches nobody and nothing outside Kairos

    async def test_after_reading_outside_text_no_saved_yes_stands_in(self):
        ctx = self.chat(tainted=True)
        permissions.grant_standing([gate.TOOL], "local")
        shown, _ = await self.card(ctx)
        self.assertIn("a web page", shown["description"])

    def test_it_runs_things_in_a_closed_browser(self):
        op = bot_policy.classify(gate.TOOL, ARGS)
        self.assertEqual((op.kind, op.scope), (bot_policy.EXECUTE, "computer"))

    async def test_the_tools_own_card_is_the_one_question(self):
        self.assertEqual((await permissions.gate_bot_call(self.bot("ask"), gate.TOOL, ARGS)).behavior, "allow")

    async def test_while_its_switch_is_off_no_model_sees_it_and_a_call_is_refused(self):
        from core import video_screen_recorder as recorder
        ctx = tool_registry.ToolContext(session_id="s", surface=tool_registry.OPENAI, is_admin=True)
        with patch.object(host_features, "enabled", lambda name: False), patch.object(recorder, "film") as film:
            self.assertIn(gate.TOOL, video_tools.clip_hidden())
            said = str(await tool_registry.call(gate.TOOL, ARGS, ctx, tool_registry.OPENAI))
        self.assertRegex(said, "Not run: .*(off|not available)")
        film.assert_not_called()
        with patch.object(host_features, "enabled", lambda name: name == recorder.FEATURE):
            self.assertNotIn(gate.TOOL, video_tools.clip_hidden())


class TheRealField(unittest.TestCase):
    """The page's own facts about the field, looked at again right before typing. A page can call a password "Message"."""
    good = {"tag": "input", "type": "text", "autocomplete": "", "names": ["Message", "msg"]}

    def test_an_ordinary_field(self):
        for facts in (self.good, {**self.good, "type": ""}, {**self.good, "type": "search"}, {**self.good, "type": "email", "autocomplete": "email"},
                      {"tag": "textarea", "type": "textarea", "autocomplete": "off", "names": []}, {"tag": "editable", "type": "", "autocomplete": "", "names": ["Reply"]}):
            self.assertIsNone(gate.field_problem(facts), facts)

    def test_a_private_field_by_any_of_its_facts(self):
        for change in ({"type": "password"}, {"type": "PassWord"}, {"autocomplete": "current-password"}, {"autocomplete": "section-a shipping cc-number"},
                       {"autocomplete": "one-time-code"}, {"names": ["Message", "user_password"]}, {"names": ["Message", "cardNumber"]}, {"names": ["Kennwort"]}):
            self.assertIn("typed by the person", gate.field_problem({**self.good, **change}) or "", change)

    def test_a_short_number_into_a_field_the_page_calls_a_code(self):
        self.assertTrue(gate.field_problem({**self.good, "names": ["Message", "sms_code_1"]}, "123456"))
        self.assertIsNone(gate.field_problem({**self.good, "names": ["Message", "promo_code"]}, "SPRING"))

    def test_what_is_not_known_is_refused(self):
        for facts in (None, {}, "input", {**self.good, "type": None}, {**self.good, "names": "Message"}, {**self.good, "names": [1]},
                      {**self.good, "tag": "div"}, {**self.good, "type": "file"}, {**self.good, "type": "hidden"}, {k: v for k, v in self.good.items() if k != "autocomplete"}):
            self.assertTrue(gate.field_problem(facts), facts)


if __name__ == "__main__":
    unittest.main()
