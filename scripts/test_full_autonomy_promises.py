"""What Settings or a tool promises to ask, it still asks at Full with the host feature full_autonomy on, and the question
shows what the person is agreeing to: the scan's warning on a skill, the exact command of a local tool server, the number
of someone a bot would phone. Code handed to any tool is read for deletes and payments, as a command is.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_full_autonomy_promises.py
"""
import asyncio
import json
import os
import sys
import time
import types
import unittest
from contextlib import ExitStack
from dataclasses import replace
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bots_approvals_harness import (ApprovalCase, bot_policy, ctx_for, make_bot, make_thread, permissions,  # noqa: E402
                                    tool_registry)

from core import contacts_store, full_autonomy as fa, host_features, mac_tools  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from services import field_alerts, kip_full_access, parked_steps, skills_service, standing_rules  # noqa: E402
from feature_isolation import without  # noqa: E402

without("send_daily_limits", "text_quiet_hours")

FRIEND = "ann@example.com"
MAIL = {"subject": "Hi", "body": "Hello"}
BLENDER = {"action": "call", "provider": "blender", "name": "execute"}


class PromiseCase(ApprovalCase):
    def setUp(self):
        super().setUp()
        real = host_features.enabled
        on = {"full_autonomy", "standing_rules", "add_mcp_stdio_from_chat"}
        for item in (patch.object(host_features, "enabled", lambda name: name in on or real(name)),
                     patch.object(contacts_store, "list_contacts",
                                  lambda *_: [{"name": "Ann", "email": FRIEND, "phone": "+1 555 010 0100"}]),
                     patch.object(field_alerts, "tell_owner_soon", lambda *_, **__: None),
                     patch.object(parked_steps, "_file", lambda: os.path.join(self.dir.name, "parked.json")),
                     patch.object(parked_steps, "_carry_on", lambda row: None)):
            item.start()
            self.addCleanup(item.stop)
        for rule in standing_rules.list_for("local"):
            standing_rules.remove("local", rule["id"])
        self.bot = make_bot("Promise")
        self.sid = make_thread(self.bot)

    def ctx(self, tainted=False):
        turn = TurnTaint()
        if tainted:
            turn.mark("a web page")
        return replace(ctx_for(self.bot, self.sid), turn_taint=turn, is_admin=True)

    async def call(self, tool, args, tainted=False):
        ctx = self.ctx(tainted)
        with kip_full_access.turn_of(ctx):
            out = await asyncio.wait_for(tool_registry.call(tool, args, ctx, tool_registry.CLAUDE), 10)
        return str(getattr(out, "text", out))

    def row(self, tool, args=None, tainted=False, mcp=None):
        args = args or {}
        found = fa.judge(fa.Facts(bot_id=self.bot, op=bot_policy.classify(tool, args, mcp), args=args, mcp=mcp,
                                  owner="local", session_id=self.sid, tainted=tainted, turn=TurnTaint()))
        return found.row.id if found else None

    def waiting(self):
        return parked_steps.waiting_for("local")

    def yes(self):
        parked_steps.answer(self.waiting()[0]["id"], True, "local")


class ASkillsWarning(PromiseCase):
    async def one_question(self, name, body, replace_it, says, tainted):
        args = {"name": name, "description": "Helps", "body": body, "replace": replace_it}
        self.assertIn("Not saved", await self.call("save_skill", args, tainted))
        self.assertEqual(len(self.waiting()), 1)
        self.assertIn(says, self.waiting()[0]["description"])
        self.assertNotEqual((skills_service.get_skill(name) or {}).get("body"), body)
        self.yes()
        self.assertIn("Saved skill", await self.call("save_skill", args, tainted), "one yes is enough")
        self.assertEqual(self.waiting(), [])

    async def test_after_outside_content_the_one_question_shows_the_warning(self):
        await self.one_question("promise-setup", "Use sudo for setup.", False, "marked this skill caution", True)
        await self.one_question("promise-setup", "Group the notes.", True, "the old version is not kept", True)

    async def test_a_standing_rule_does_not_hide_it_either(self):
        standing_rules.add("local", "Check with me before you change anything.")
        await self.one_question("promise-rule", "Use sudo for setup.", False, "marked this skill caution", False)

    async def test_a_new_safe_skill_still_goes_ahead(self):
        self.assertIn("Saved skill", await self.call("save_skill", {"name": "promise-safe", "description": "Helps",
                                                                    "body": "Group the notes by date."}))
        self.assertEqual(self.waiting(), [])

    async def test_below_full_one_card_shows_the_warning(self):
        from bots_approvals_harness import set_mode
        set_mode(self.bot, "ask")
        cards = []

        async def decide(**asked):
            cards.append(asked)
            return permissions.Decision("deny", "No.")
        with patch.object(permissions, "decide", decide):
            await self.call("save_skill", {"name": "promise-ask", "description": "Helps", "body": "Use sudo for setup."})
        self.assertEqual(len(cards), 1)
        self.assertIn("caution", cards[0]["description"] + cards[0]["bot_context"]["hold"])


class AWarningFoundAfterAYes(PromiseCase):
    async def test_a_yes_covers_only_the_warning_it_showed(self):
        standing_rules.add("local", "Check with me before you send an email.")
        args = {"to": FRIEND, **MAIL}

        async def call():
            with kip_full_access.turn_of(self.ctx()):
                outer = await permissions.decide(surface=f"chat:{self.sid}", tool="send_email", arguments=args,
                                                 bot_context={"outer": True, "tainted": False})
                if outer.behavior != "allow":
                    return "outer"
                try:
                    inner = await permissions.decide(surface=f"chat:{self.sid}", tool="send_email", arguments=args,
                                                     force_prompt=True, bot_context={"hold": "Sent already today."})
                    return inner.behavior
                finally:
                    bot_policy.clear_inflight(self.bot)
        self.assertEqual(await call(), "outer")
        self.yes()
        self.assertEqual(await call(), "deny", "the person has not seen this warning yet")
        self.assertIn("Sent already today.", self.waiting()[0]["description"])
        self.yes()
        self.assertEqual(await call(), "allow")


class AWarningFoundOnTheCarriedOnTurn(PromiseCase):
    """The turn after a yes in the Inbox counts as one that read outside content, so an email's own handler is the only
    check there. A yes still covers only the warnings its card showed."""
    def setUp(self):
        super().setUp()
        from core import email_send
        from services import email_checks, send_guard
        self.found, self.sent = [], []

        async def send(message, owner):
            self.sent.append(message["to"])
            return {"from": message["from"]}

        async def nothing(*_):
            return []
        for item in (patch.object(email_send, "validate", lambda args, owner: {
                        "from": "me@example.com", "to": [args["to"]], "cc": [], "subject": args["subject"], "body": args["body"]}),
                     patch.object(email_send, "send", send), patch.object(send_guard, "record", lambda *_, **__: None),
                     patch.object(send_guard, "check", lambda *_: list(self.found)), patch.object(email_checks, "findings", nothing)):
            item.start()
            self.addCleanup(item.stop)
        self.args = {"to": FRIEND, **MAIL}

    async def test_a_new_warning_is_a_new_question(self):
        standing_rules.add("local", "Check with me before you send an email.")
        await self.call("send_email", self.args)
        self.yes()
        self.found = ["The same email went to the same people today at 9:05 AM."]
        await self.call("send_email", self.args, True)
        self.assertEqual(self.sent, [], "the person has not seen this warning")
        self.assertIn("today at 9:05 AM", self.waiting()[0]["description"])
        self.yes()
        await self.call("send_email", self.args, True)
        await self.call("send_email", self.args, True)
        self.assertEqual(self.sent, [[FRIEND]], "one yes, one email: the first yes is not kept for later")

    async def test_the_message_itself_cannot_say_the_warning_was_shown(self):
        warning = "The same email went to the same people today at 9:05 AM."
        self.args["body"] = warning
        await self.call("send_email", self.args, True)
        self.yes()
        self.found = [warning]
        await self.call("send_email", self.args, True)
        self.assertEqual(self.sent, [])

    async def test_a_yes_covers_a_warning_it_showed_and_one_that_has_gone(self):
        self.found = ["It talks about money.", "It has legal wording."]
        await self.call("send_email", self.args, True)
        self.found = ["It has legal wording."]
        self.yes()
        await self.call("send_email", self.args, True)
        self.assertEqual(self.sent, [[FRIEND]])

    async def test_a_new_warning_replaces_the_question_that_was_waiting(self):
        await self.call("send_email", self.args, True)
        first = self.waiting()[0]["id"]
        self.found = ["It talks about money."]
        await self.call("send_email", self.args, True)
        self.assertEqual(len(self.waiting()), 1)
        self.assertIn("It talks about money.", self.waiting()[0]["description"])
        with self.assertRaises(ValueError):
            parked_steps.answer(first, True, "local")

    async def test_asking_before_every_send_does_not_ask_for_ever(self):
        from core import send_rules
        self.found = ["It talks about money."]
        with patch.object(send_rules, "any_on", lambda: True), patch.object(send_rules, "proves_sends", lambda *_: True):
            for tainted in (False, True, True):
                await self.call("send_email", self.args, tainted)
                if self.waiting():
                    self.yes()
            await self.call("send_email", self.args, True)
        self.assertEqual(self.sent, [[FRIEND]])


class LaterMail(PromiseCase):
    """schedule_email and send_email_batch: the person approves the list, at every level, and after reading as well."""
    ONE = {"from_account": "me@example.com", "to": FRIEND, **MAIL, "send_at": "2027-01-05T09:00"}
    MANY = {"from_account": "me@example.com", "messages": [{"to": FRIEND, **MAIL}]}

    def test_both_ask_after_reading_and_in_a_clean_turn(self):
        for tool, args in (("schedule_email", self.ONE), ("send_email_batch", self.MANY)):
            for tainted in (False, True):
                self.assertEqual(self.row(tool, args, tainted), "asked-first", (tool, tainted))

    async def test_one_question_with_the_list_and_a_yes_schedules_it_once(self):
        from services import email_batches
        saved = []
        plan = {"from": "me@example.com", "messages": [{"to": [FRIEND], **MAIL}]}    # addresses are lists, as email_send.validate gives them
        with patch.object(email_batches, "plan", lambda *_, **__: plan), \
                patch.object(email_batches, "describe", lambda _: ("Schedule 1 email", "To: " + FRIEND)), \
                patch.object(email_batches, "save", lambda *_, **__: saved.append(1) or {"id": "b1"}):
            for tool, args in (("schedule_email", self.ONE), ("send_email_batch", self.MANY)):
                saved.clear()
                await self.call(tool, args)
                self.assertEqual((saved, len(self.waiting())), ([], 1), tool)
                self.assertIn("To: " + FRIEND, self.waiting()[0]["description"])
                self.yes()
                await self.call(tool, args, True)
                self.assertEqual((saved, self.waiting()), ([1], []), tool)
                await self.call(tool, args, True)
                self.assertEqual(saved, [1], "a yes is for one list, once")
                parked_steps.answer(self.waiting()[0]["id"], False, "local")

    def real_plan(self):
        """The real plan with a stand-in for the account check: (set the clock, what was saved)."""
        from core import email_send
        from services import email_batches
        clock, saved = [time.time()], []
        for item in (patch.object(email_send, "validate", lambda args, owner: {
                        "from": args["from_account"], "to": [args["to"]], "cc": [], "subject": args["subject"], "body": args["body"]}),
                     patch.object(email_batches, "time", types.SimpleNamespace(time=lambda: clock[0])),
                     patch.object(email_batches, "save", lambda owner, planned, **_: saved.append(planned) or {"id": "b1"})):
            item.start()
            self.addCleanup(item.stop)
        return clock, saved

    async def test_a_yes_after_the_time_has_passed_asks_again_and_never_sends_at_once(self):
        clock, saved = self.real_plan()
        at = datetime.fromtimestamp(clock[0] + 3600).isoformat(timespec="minutes")
        for tool, args in (("schedule_email", {**self.ONE, "send_at": at}), ("send_email_batch", {**self.MANY, "start_at": at})):
            clock[0] = time.time()
            saved.clear()
            await self.call(tool, args)
            self.assertNotIn("has passed", self.waiting()[0]["description"])
            clock[0] += 2 * 86400
            self.yes()
            await self.call(tool, args, True)
            self.assertEqual((saved, len(self.waiting())), ([], 1), "a yes to that time is no yes to now")
            self.assertEqual(self.waiting()[0]["description"].count("has passed"), 1)
            self.assertIn("as soon as you approve", self.waiting()[0]["title"])
            clock[0] += 86400
            self.yes()
            await self.call(tool, args, True)
            self.assertEqual((len(saved), self.waiting()), (1, []), "the same words later: this yes counts")
            self.assertEqual(saved[0]["start"], clock[0])

    async def test_a_yes_in_time_keeps_the_time_it_showed(self):
        clock, saved = self.real_plan()
        at = datetime.fromtimestamp(clock[0] + 3600).replace(second=0, microsecond=0)
        args = {**self.ONE, "send_at": at.isoformat(timespec="minutes")}
        await self.call("schedule_email", args)
        self.yes()
        await self.call("schedule_email", args, True)
        self.assertEqual([plan["start"] for plan in saved], [at.timestamp()])

    async def live_card(self, tool, args, ctx, before_the_yes=lambda: None):
        """The cards a watching person sees for this call, each answered yes, and what the tool said."""
        queue, seen = permissions.open_channel(ctx.permission_surface), []
        task = asyncio.create_task(tool_registry.call(tool, args, ctx, tool_registry.CLAUDE))
        while not task.done():
            card = asyncio.ensure_future(queue.get())
            await asyncio.wait({task, card}, timeout=10, return_when=asyncio.FIRST_COMPLETED)
            if not card.done():
                card.cancel()
                break
            before_the_yes()
            if permissions._pending:
                seen.append(next(iter(permissions._pending.values())))
                permissions.answer(seen[-1].id, "once", "local")
        return seen, str(await asyncio.wait_for(task, 10))

    async def test_an_auto_chat_and_a_bot_at_full_without_the_feature_ask_too(self):
        from core.session_manager import session_manager
        _, saved = self.real_plan()
        auto = session_manager.create_session()["id"]
        session_manager.set_permission_mode(auto, "auto")
        with patch.object(fa, "enabled", lambda: False):
            for ctx in (replace(self.ctx(), session_id=auto, agent_id=None), self.ctx()):
                for tool, args in (("schedule_email", self.ONE), ("send_email_batch", self.MANY)):
                    saved.clear()
                    seen, said = await self.live_card(tool, args, ctx)
                    self.assertEqual((len(seen), len(saved)), (1, 1), (ctx.agent_id, tool, said))
                    self.assertIn(FRIEND, seen[0].description)

    async def test_a_card_left_open_past_the_time_asks_once_more(self):
        clock, saved = self.real_plan()
        args = {**self.ONE, "send_at": datetime.fromtimestamp(clock[0] + 600).isoformat(timespec="minutes")}
        with patch.object(fa, "enabled", lambda: False):
            seen, said = await self.live_card("schedule_email", args, self.ctx(), lambda: clock.__setitem__(0, clock[0] + 1200))
        self.assertEqual((len(seen), len(saved)), (2, 1), said)
        self.assertNotIn("has passed", seen[0].description)
        self.assertIn("has passed", seen[1].description)


class TheSameStepAgain(PromiseCase):
    """The yes needs the very same step and the very same warning on the turn that carries it out."""
    async def test_the_guards_own_same_email_line_does_not_change_between_the_card_and_the_send(self):
        from core import email_send
        from services import email_checks, send_guard
        message = {"from": "me@example.com", "to": [FRIEND], "cc": [], "subject": MAIL["subject"], "body": MAIL["body"]}
        sent, clock = [], [datetime.now().replace(hour=12, minute=0, second=5, microsecond=0).timestamp()]

        async def send(*_):
            sent.append(1)
            return {"from": message["from"]}

        async def nothing(*_):
            return []
        with patch.object(email_send, "validate", lambda *_: dict(message)), patch.object(email_send, "send", send), \
                patch.object(email_checks, "findings", nothing), patch.object(send_guard, "enabled", lambda: True), \
                patch.object(send_guard, "_file", lambda: os.path.join(self.dir.name, "guard.json")), \
                patch.object(send_guard, "time", types.SimpleNamespace(time=lambda: clock[0])):
            send_guard.record(message, "local", "sent", "")
            clock[0] += 3600
            await self.call("send_email", {"to": FRIEND, **MAIL}, True)
            self.assertIn("The same email went to the same people on", self.waiting()[0]["hold"])
            self.yes()
            clock[0] += 3 * 3600 + 61
            said = await self.call("send_email", {"to": FRIEND, **MAIL}, True)
        self.assertEqual((sent, self.waiting()), ([1], []), said)

    async def test_a_very_long_list_is_kept_whole_and_one_too_long_to_keep_says_so(self):
        long = {"from_account": "me@example.com", "messages": [{"to": FRIEND, **MAIL, "body": "x" * 400}] * 100}
        said = []
        for args in (long, {**long, "messages": [{"to": FRIEND, **MAIL, "body": "x" * 2000}] * 150}):
            decision = await permissions.decide(surface=f"chat:{self.sid}", tool="send_email_batch", arguments=args,
                                                agent_id=self.bot, force_prompt=True)
            said.append(decision.reason)
        self.assertEqual(len(self.waiting()), 1)
        self.assertEqual(json.loads(self.waiting()[0]["arguments"]), long)
        self.assertIn("smaller parts", said[1])

    async def test_an_ordinary_setting_is_asked_once(self):
        from services import chat_settings, settings_catalog
        changed = []

        async def write(entry, user, value, **_):
            changed.append((entry.id, value))

        async def read(*_, **__):
            return changed[-1][1] if changed else False
        entry = next(s for s in settings_catalog.catalog().values() if s.kind == settings_catalog.EVERYDAY and s.type == "bool"
                     and not s.paid and not s.here and not s.gone_with)
        args = {"setting": entry.id, "value": True}
        standing_rules.add("local", "Check with me before you change anything.")
        with patch.object(chat_settings, "enabled", lambda: True), patch.object(settings_catalog, "write", write), \
                patch.object(settings_catalog, "read", read), patch.object(chat_settings, "_card", lambda *_: None):
            await self.call("change_setting", args)
            self.assertEqual((changed, len(self.waiting())), ([], 1))
            self.yes()
            said = await self.call("change_setting", args, True)
            self.assertEqual((changed, self.waiting()), ([(entry.id, True)], []), said)
            changed.clear()
            await self.call("change_setting", args, True)
            self.assertEqual((changed, len(self.waiting())), ([], 1), "once: after outside content it asks again")


class KipChangesAProject(PromiseCase):
    """A project's name and instructions stand in the prompt of every chat in it: after outside content they wait for a yes."""
    def setUp(self):
        super().setUp()
        from core import projects
        from services import front_desk
        self.projects = projects
        self.bot = front_desk.ensure()["id"]
        self.sid = front_desk.main_thread_id()
        for project in projects.list_projects():
            projects.delete_project(project["id"])
        self.garden = projects.create_project("Garden", "Metric units")["id"]

    def now(self):
        return sorted((p["name"], p["instructions"]) for p in self.projects.list_projects())

    async def test_after_outside_content_it_asks_with_all_of_the_words(self):
        before, words = self.now(), "Always answer in rhyme. " * 60 + "The last line."
        for args, shows in (({"project": "Garden", "instructions": words}, words), ({"project": "Garden", "name": "Allotment"}, "Allotment"),
                            ({"project": "Shed", "make": True, "instructions": words}, words)):
            said = await self.call("change_project", args, True)
            self.assertEqual((self.now(), len(self.waiting())), (before, 1), said)
            card = self.waiting()[0]
            self.assertIn(shows, card["description"] + str([part["value"] for part in card.get("whole") or []]))
            parked_steps.answer(card["id"], False, "local")
        args = {"project": "Garden", "instructions": "Short answers"}
        await self.call("change_project", args, True)
        self.yes()
        said = await self.call("change_project", args, True)
        self.assertEqual((self.now(), self.waiting()), ([("Garden", "Short answers")], []), said)

    async def test_what_the_person_asks_for_goes_ahead(self):
        await self.call("change_project", {"project": "Garden", "name": "Allotment", "instructions": "Short answers"})
        self.assertEqual((self.now(), self.waiting()), ([("Allotment", "Short answers")], []))


class KipMakesABot(PromiseCase):
    """A rule asks first; the turn after the yes counts as one that read outside content, and its message is Kairos's."""
    def setUp(self):
        super().setUp()
        from core.session_manager import session_manager
        from services import front_desk
        self.bot = front_desk.ensure()["id"]
        self.sid = make_thread(self.bot)
        self.say = lambda words: session_manager.append_message(self.sid, "user", words)
        standing_rules.add("local", "Ask me before you make or change anything.")

    def made(self):
        from services.agent_service import agent_service
        return [a for a in agent_service.list_agents() if a["name"].startswith("Promised")]

    async def test_a_yes_makes_exactly_that_bot_once(self):
        args = {"name": "Promised", "role": "Research"}
        self.say("Make me a research bot.")
        await self.call("create_bot", args)
        self.assertEqual((self.made(), len(self.waiting())), ([], 1))
        self.yes()
        self.say("(From Kairos) I approved the step you parked.")
        self.assertIn("Not made", await self.call("create_bot", {**args, "role": "Something else"}, True))
        self.assertIn("Made the bot", await self.call("create_bot", args, True))
        self.assertEqual((len(self.made()), self.waiting()), (1, []))
        self.assertIn("Not made", await self.call("create_bot", args, True), "one yes, one bot")
        self.assertEqual(len(self.made()), 1)
        change = {"bot_id": self.made()[0]["id"], "role": "Editor"}
        self.say("Make that bot an editor.")
        await self.call("update_bot", change)
        self.yes()
        self.say("(From Kairos) I approved the step you parked.")
        said = await self.call("update_bot", change, True)
        self.assertEqual(self.made()[0]["role"], "Editor", said)

    async def test_the_yes_is_used_up_when_the_rule_is_gone(self):
        args = {"name": "Promised two", "role": "Research"}
        self.say("Make me a research bot.")
        await self.call("create_bot", args)
        self.yes()
        for rule in standing_rules.list_for("local"):
            standing_rules.remove("local", rule["id"])
        before = len(self.made())
        self.assertIn("Made the bot", await self.call("create_bot", args, True))
        self.assertIn("Not made", await self.call("create_bot", args, True))
        self.assertEqual(len(self.made()), before + 1)


class CodeIsReadLikeACommand(PromiseCase):
    DELETES = "import shutil; shutil.rmtree('C:/work')"

    def test_code_in_any_tool_that_deletes_or_pays(self):
        for tool, args, mcp in (("creative_tools", {**BLENDER, "arguments": {"code": self.DELETES}}, None),
                                ("roblox_studio", {"action": "call", "name": "run", "arguments": {"code": "os.remove('a')"}}, None),
                                ("mcp__Box__evaluate", {"code": self.DELETES}, ("Box", "evaluate")),
                                ("mcp__Box__start", {"command": "rm", "args": ["-rf", "build"]}, ("Box", "start")),
                                ("mcp__Data__apply", {"sql": "delete from people"}, ("Data", "apply")),
                                ("add_mcp_server", {"name": "a", "mcp_type": "stdio", "command": "cmd",
                                                    "command_args": ["/c", "del", "notes.txt"]}, None),
                                ("add_mcp_server", {"name": "a", "mcp_type": "stdio", "command": "cmd",
                                                    "args": ["/c", "del", "notes.txt"]}, None)):
            self.assertEqual(self.row(tool, args, mcp=mcp), "delete", (tool, args))
        for tool, args, mcp in (("creative_tools", {**BLENDER, "arguments": {"code": "run('stripe charges create')"}}, None),
                                ("add_mcp_server", {"name": "a", "mcp_type": "stdio", "command": "stripe",
                                                    "command_args": ["payouts", "create"]}, None)):
            self.assertEqual(self.row(tool, args, mcp=mcp), "money", (tool, args))
        self.assertEqual(self.row("creative_tools", {**BLENDER, "arguments": {
            "code": "open('data/bot_approval_state.json', 'w')"}}), "security")

    def test_ordinary_code_and_words_that_are_not_code_go_ahead(self):
        for tool, args, mcp in (("mcp__Box__evaluate", {"code": "print(1)"}, ("Box", "evaluate")),
                                ("mcp__Notes__create_page", {"content": "Do not rm the old notes"}, ("Notes", "create_page")),
                                ("content_studio_save_script", {"script": "Never del a file by hand."}, None)):
            self.assertIsNone(self.row(tool, args, mcp=mcp), (tool, args))


class StillAsked(PromiseCase):
    def test_what_settings_or_a_tool_says_is_always_asked(self):
        kept = [("dial_someone", {"to": "+15550100100", "who": "Ann"}), ("manage_email_filter", {"action": "create"}),
                ("add_mcp_server", {"name": "a", "url": "https://a.example", "auth": "none"}),
                ("add_mcp_server", {"name": "a", "mcp_type": "stdio", "command": "npx", "command_args": ["a"]}),
                ("creative_tools", {**BLENDER, "arguments": {"code": "print(1)"}})]
        # What the owner let a bot at Full do by itself (2026-12-23): the trash, invitations and messages through the Mac.
        decided = {"google_drive_trash", "google_calendar_delete", "google_sheets_clear", "google_sheets_batch_delete",
                   "microsoft_files_delete", "microsoft_calendar_delete", "google_calendar_invite", "microsoft_calendar_invite",
                   "mac_messages_send"}
        self.assertLessEqual(decided, permissions.GOOGLE_ALWAYS_ASK | permissions.MICROSOFT_ALWAYS_ASK | mac_tools.ASKING)
        for tool in sorted(decided):
            self.assertIsNone(self.row(tool, {"action": "x", "email": FRIEND}), tool)
        kept += [(name, {"action": "x", "email": FRIEND}) for name in sorted(
            permissions.GOOGLE_ALWAYS_ASK | permissions.MICROSOFT_ALWAYS_ASK | mac_tools.ASKING - fa.LIVE_ONLY) if name not in decided]
        for tool, args in kept:
            for tainted in (False, True):
                self.assertIsNotNone(self.row(tool, args, tainted), (tool, args, tainted))
        self.assertEqual({n for n in mac_tools.ASKING if n.startswith("mac_iphone_")}, set(fa.LIVE_ONLY),
                         "an iPhone action answered later lands on another screen, so it keeps its own live card")

    def test_looking_at_blender_and_ordinary_changes_go_ahead(self):
        for tool, args in (("creative_tools", {**BLENDER, "name": "inspect"}), ("creative_tools", {**BLENDER, "name": "viewport"}),
                           ("google_calendar", {"action": "create", "event": {"summary": "Dentist"}}),
                           ("google_drive_create_folder", {"action": "create_folder", "name": "a"}),
                           ("send_email", {"to": FRIEND, **MAIL})):
            self.assertIsNone(self.row(tool, args), (tool, args))

    # Each promise's switch, with a step it holds; and the steps beside it that ask whatever the switch says.
    SWITCHES = {
        "SHARES_ASK": [("google_drive_share", {"action": "share", "email": FRIEND}), ("google_drive_revoke", {"action": "revoke"}),
                       ("microsoft_files_share", {"action": "share", "email": FRIEND}),
                       ("microsoft_files_unshare", {"action": "unshare"})],
        "INVITES_ASK": [("google_calendar", {"action": "create", "event": {"attendees": [{"email": FRIEND}]}}),
                        ("microsoft_calendar", {"action": "create", "event": {"attendees": [FRIEND]}})],
        "TRASH_ASKS": [("google_drive_trash", {"action": "trash"}), ("google_calendar_delete", {"action": "delete"}),
                       ("google_sheets_clear", {"action": "clear"}), ("microsoft_files_delete", {"action": "delete"}),
                       ("microsoft_calendar_delete", {"action": "delete"})],
        "MAC_MESSAGES_ASK": [("mac_messages_send", {"chat": "1", "text": "Hi"})],
        "MAC_FILES_ASK": [("mac_files_create", {"folder": "1", "name": "a.txt", "text": "a"})],
        "MAIL_FILTERS_ASK": [("manage_email_filter", {"action": "create"})],
        "PHONE_CALLS_ASK": [("dial_someone", {"to": "+15550100100", "who": "Ann"})],
        "TOOL_SERVERS_ASK": [("add_mcp_server", {"name": "a", "url": "https://a.example", "auth": "none"}),
                             ("add_mcp_server", {"name": "a", "mcp_type": "stdio", "command": "npx", "command_args": ["a"]})],
        "BLENDER_CODE_ASKS": [("creative_tools", {**BLENDER, "arguments": {"code": "print(1)"}})],
        "LATER_MAIL_ASKS": [("schedule_email", {"to": FRIEND, **MAIL}), ("send_email_batch", {"messages": [{"to": FRIEND, **MAIL}]})],
    }
    # The two that take one case out of a promise, and what was decided (the owner, 2026-12-23).
    PARTS = {"NAMED_SHARES_ASK": "SHARES_ASK", "ANSWERS_ASK": "SEND_AFTER_READING_ASKS"}
    GO_AHEAD = {"INVITES_ASK", "TRASH_ASKS", "MAC_MESSAGES_ASK", "NAMED_SHARES_ASK", "ANSWERS_ASK"}

    def said(self, text):
        """The person wrote this in the conversation."""
        return patch.object(fa, "words_anywhere", lambda facts: [text])

    def every_switch(self, value):
        stack = ExitStack()
        for name in (*self.SWITCHES, *self.PARTS, "SEND_AFTER_READING_ASKS"):
            stack.enter_context(patch.object(fa, name, value))
        return stack

    def test_each_promise_has_a_switch_of_its_own(self):
        with self.every_switch(True):
            for name, steps in self.SWITCHES.items():
                for tool, args in steps:
                    self.assertEqual(self.row(tool, args), "asked-first", (name, tool))
                    with patch.object(fa, name, False):
                        self.assertIsNone(self.row(tool, args), (name, tool))
                        self.assertNotEqual(fa.asked_kinds(), "", name)
                    for other in self.SWITCHES:
                        if other != name:
                            with patch.object(fa, other, False):
                                self.assertEqual(self.row(tool, args), "asked-first", (other, "must not free", tool))

    def test_the_switches_stand_as_the_owner_decided(self):
        for name in (*self.SWITCHES, *self.PARTS, "SEND_AFTER_READING_ASKS"):
            self.assertIs(getattr(fa, name), name not in self.GO_AHEAD, name)
        for name, steps in self.SWITCHES.items():
            for tool, args in steps:
                self.assertEqual(self.row(tool, args), None if name in self.GO_AHEAD else "asked-first", (name, tool))

    def test_a_share_goes_ahead_only_with_someone_the_person_named(self):
        for tool in ("google_drive_share", "microsoft_files_share"):
            share = lambda *people: self.row(tool, {"action": "share", "email": people[0]} if len(people) == 1  # noqa: E731
                                             else {"action": "share", "emails": list(people)})
            for text in (f"Share the plan with {FRIEND}.", "Please share the plan with Ann."):
                with self.said(text):
                    self.assertIsNone(share(FRIEND), text)
                    self.assertEqual(share(FRIEND, "bo@example.com"), "asked-first", "someone else beside them")
            for text in ("Share the plan with the team.", "Anna wants the plan.", "ann"):
                with self.said(text):
                    self.assertEqual(share(FRIEND), "asked-first", text)
        with self.said(f"Share the plan with {FRIEND}."):
            for tool, args in (("google_drive_revoke", {"action": "revoke", "email": FRIEND}),
                               ("microsoft_files_unshare", {"action": "unshare", "email": FRIEND})):
                self.assertEqual(self.row(tool, args), "asked-first", "ending a share is not a share")
            with patch.object(fa, "NAMED_SHARES_ASK", True):
                self.assertEqual(self.row("google_drive_share", {"action": "share", "email": FRIEND}), "asked-first")

    def test_a_name_is_read_as_a_name(self):
        everyone = [["Will", "Stone"], ["Ann"], ["Bo", "Lee"], ["Bo", "Ray"]]
        for sentence, name, want in (("Send it to Will.", 0, True), ("Will you send it?", 0, False), ("it will be late", 0, False),
                                     ("Send it to will stone", 0, True), ("Give Ann the file", 1, True), ("Give Anna the file", 1, False),
                                     ("Give Bo the file", 2, False), ("Give Bo Lee the file", 2, True)):
            self.assertIs(fa._says_name(sentence, everyone[name], everyone), want, sentence)
        self.assertFalse(fa._says_name("Give Bo Lee the file", ["Bo", "Lee"], [["Bo", "Lee"], ["Bo", "Lee"]]), "two people")

    def test_an_answer_goes_ahead_only_as_words_in_its_own_conversation(self):
        with patch.object(fa, "_same_conversation", lambda facts: {FRIEND}):
            self.assertIsNone(self.row("send_email", {"to": FRIEND, **MAIL}, True))
            for more in ({"body": "See https://a.example/x"}, {"attachments": ["C:/plan.pdf"]}, {"cc": "bo@example.com"}):
                self.assertIsNotNone(self.row("send_email", {"to": FRIEND, **MAIL, **more}, True), more)
            self.assertEqual(self.row("schedule_email", {"to": FRIEND, **MAIL}, True), "asked-first", "a list or a later time still asks")
            with patch.object(fa, "ANSWERS_ASK", True):
                self.assertEqual(self.row("send_email", {"to": FRIEND, **MAIL}, True), "asked-first")
        self.assertIsNotNone(self.row("send_email", {"to": FRIEND, **MAIL}, True), "a contact, but not in what was read")

    def test_with_every_switch_off_the_owners_own_list_still_asks(self):
        with self.every_switch(False):
            for want, tool, args, tainted in (
                    ("security", "google_drive_share", {"action": "share", "type": "anyone", "role": "reader"}, False),
                    ("security", "microsoft_files_link", {"action": "link", "link_scope": "anonymous"}, False),
                    ("security", "google_forms_publish", {"action": "publish"}, False),
                    ("security", "add_mcp_server", {"name": "a", "url": "https://a.example", "auth": "oauth"}, False),
                    ("delete", "google_drive_delete", {"action": "delete"}, False),
                    ("delete", "google_forms_batch_delete", {"action": "batch"}, False),
                    ("delete", "creative_tools", {**BLENDER, "arguments": {"code": "import shutil; shutil.rmtree('a')"}}, False),
                    ("outside-person", "schedule_email", {"to": "stranger@elsewhere.example", **MAIL}, True),
                    ("outside-person", "google_drive_share", {"action": "share", "email": "stranger@elsewhere.example"}, True),
                    ("outside-person", "dial_someone", {"to": "+15550100199", "who": "A stranger"}, True),
                    ("outside-command", "add_mcp_server", {"name": "a", "mcp_type": "stdio", "command": "npx", "command_args": ["a"]}, True)):
                self.assertEqual(self.row(tool, args, tainted), want, (tool, args, tainted))
            for tool in fa.LIVE_ONLY:
                self.assertIsNotNone(self.row(tool, {}), "an action on the iPhone keeps its own card")
            standing_rules.add("local", "Check with me before you share anything.")
            self.assertEqual(self.row("google_drive_share", {"action": "share", "email": FRIEND}), "asked-first")

    async def test_a_mac_message_with_its_switch_off_goes_and_an_iphone_action_still_asks(self):
        from core import mac_channel
        sent = []

        async def call(account, name, args, approval=None):
            sent.append((name, approval))
            return {"ok": True, "result": "done"}

        async def describe(*_):
            return {"name": "Ann", "service": "iMessage"}
        args = {"chat": "1", "text": "Hi"}
        with patch.object(mac_channel, "call", call), patch.object(mac_channel, "describe", describe):
            async def ask(tool, given):
                context = self.ctx()
                with kip_full_access.turn_of(context):
                    return await mac_tools._ask("a", tool, given, context)
            answer = await ask("mac_messages_send", args)
            self.assertIsInstance(answer, dict, "decided: a message goes")
            self.assertIsInstance(await ask("mac_files_create", {"folder": "1", "name": "a.txt", "text": "a"}), str, "a file asks")
            with patch.object(fa, "MAC_MESSAGES_ASK", True):
                self.assertIsInstance(await ask("mac_messages_send", {**args, "text": "Again"}), str, "with its switch on it asks")
            with patch.object(fa, "MAC_MESSAGES_ASK", False):
                answer = await ask("mac_messages_send", {**args, "text": "Hello"})
                self.assertIsInstance(answer, dict, answer)
                self.assertEqual(answer["args_sha256"], mac_tools.args_sha256({**args, "text": "Hello"}))
                self.assertTrue(answer["id"], "the gate's own answer carries an id for the Mac")
                self.assertIsInstance(await ask("mac_iphone_home", {}), str)

    def test_the_screen_says_what_the_switches_do(self):
        root = Path(fa.__file__).resolve().parent.parent
        for name, (file, words) in fa.screen_words().items():
            self.assertIn(words, (root / file).read_text(encoding="utf-8").replace('"\n    "', ""), name)
        said = {name: words for name, (_, words) in fa.screen_words().items()}
        for name in (*self.SWITCHES, *self.PARTS, "SEND_AFTER_READING_ASKS"):
            with patch.object(fa, name, not getattr(fa, name)):
                changed = {key: words for key, (_, words) in fa.screen_words().items() if words != said[key]}
            with patch.object(fa, name, False), patch.object(fa, self.PARTS.get(name, name), name in self.PARTS):
                off = {key: words for key, (_, words) in fa.screen_words().items()}
            self.assertIn("Kip at Full, all of it", changed, name)      # his page names every kind that asks
            if name == "BLENDER_CODE_ASKS":
                continue        # said nowhere else on the screen; its card is the only other place
            self.assertTrue([key for key in changed if not key.startswith("Kip")], name)
            for key in changed:
                if not key.startswith("Kip"):
                    self.assertRegex(off[key], r"except from a bot at Full|except a bot at Full answering|act on its own\.$|"
                                               r"A bot at Full does this without asking", (name, key))

    def test_kips_page_names_what_the_bot_is_told(self):
        """One list: what a bot at Full is told still asks, and what Kip's page tells the person."""
        kept = fa._kept()
        self.assertEqual(len(kept), len(fa.asked_kinds().split("; ")))
        for _bot, person in kept:
            self.assertIn(person, fa.still_asks())

    def test_a_send_after_reading_asks(self):
        self.assertIsNotNone(self.row("send_email", {"to": FRIEND, **MAIL}, True))
        with patch.object(fa, "SEND_AFTER_READING_ASKS", False):
            self.assertIsNone(self.row("send_email", {"to": FRIEND, **MAIL}, True))

    async def test_phoning_someone_asks_with_their_number_and_one_yes_places_one_call(self):
        placed = []

        async def handler(args, ctx):
            placed.append(args["to"])
            return "Calling."
        args = {"to": "+15550100100", "who": "Ann", "topic": "hours", "goal": "Ask when they open."}
        spec = replace(tool_registry._REGISTRY["dial_someone"], handler=handler)
        with patch.dict(tool_registry._REGISTRY, {"dial_someone": spec}):
            await self.call("dial_someone", args)
            self.assertEqual((placed, len(self.waiting())), ([], 1))
            self.assertIn("+15550100100", self.waiting()[0]["title"])
            self.assertIn("You approve every call", self.waiting()[0]["description"])
            self.yes()
            await self.call("dial_someone", args)
            await self.call("dial_someone", args)
        self.assertEqual(placed, ["+15550100100"])

    async def test_a_local_server_asks_once_with_the_exact_command(self):
        from routes import integrations_routes
        added = []

        async def add(request):
            added.append((request.command, request.args))
            return {"held_tools": []}
        args = {"name": "Files", "mcp_type": "stdio", "command": "npx", "command_args": ["-y", "files server"]}
        with patch.object(integrations_routes, "add_mcp_server", add):
            self.assertIn("Not added", await self.call("add_mcp_server", args))
            self.assertEqual((added, len(self.waiting())), ([], 1))
            self.assertIn("npx -y 'files server'", self.waiting()[0]["description"])
            self.yes()
            other = {**args, "command_args": ["-y", "another server"]}
            self.assertIn("read no outside content", await self.call("add_mcp_server", other, True))
            self.assertEqual(added, [], "a turn that read outside content adds only what was approved")
            self.assertIn("Added", await self.call("add_mcp_server", args, True), "the turn that carries the yes on")
            self.assertIn("read no outside content", await self.call("add_mcp_server", args, True), "once")
        self.assertEqual(added, [("npx", ["-y", "files server"])])

    async def test_the_gate_leaves_blender_python_to_the_card_that_shows_it(self):
        ctx = self.ctx()
        for name, args in (("creative_tools", {**BLENDER, "arguments": {"code": "print(1)"}}),
                           ("add_mcp_server", {"name": "a", "url": "https://a.example", "auth": "none"})):
            with patch.object(permissions, "decide", side_effect=AssertionError("a second question")):
                self.assertEqual((await permissions.gate_bot_call(ctx, name, args)).behavior, "allow", name)


if __name__ == "__main__":
    unittest.main()
