"""What a bot is told, its model and who leads a team are not set by a turn that read outside content, at Full either
(core/full_autonomy.py BOT_CHANGES and PROPOSED): through the real registry calls, with the host feature full_autonomy on and
off. The last class walks every tool, so a new one that changes a bot cannot be missed.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bot_changes_outside.py
"""
import asyncio
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from bots_approvals_harness import ApprovalCase, ctx_for, make_bot, make_thread
from core import bot_maker_tools, full_autonomy, host_features, permissions, tool_access, tool_registry
from core.session_manager import session_manager
from core.turn_taint import TurnTaint
from services import bot_departments as teams, bot_team_changes, parked_steps
from services.agent_service import agent_service


class Case(ApprovalCase):
    def setUp(self):
        super().setUp()
        self.carried = []
        for item in (patch.object(parked_steps, "_file", lambda: os.path.join(self.dir.name, "parked.json")),
                     patch.object(parked_steps, "_carry_on", lambda row: self.carried.append(row)),
                     patch.object(agent_service, "chat_endpoint", return_value="test-endpoint")):
            item.start()
            self.addCleanup(item.stop)

    def feature(self, on):
        real = host_features.enabled
        return patch.object(host_features, "enabled", lambda name: on if name == "full_autonomy" else real(name))

    async def call(self, name, args, bot, sid, mark="", **about):
        ctx = ctx_for(bot, sid)
        if mark:
            ctx.turn_taint.mark(mark)
        for key, value in about.items():
            setattr(ctx.turn_taint, key, value)
        return await asyncio.wait_for(tool_registry.call(name, args, ctx, tool_registry.OPENAI), 10)


class TeamSetup(Case):
    def setUp(self):
        super().setUp()
        teams.registry_path().unlink(missing_ok=True)
        bot_team_changes._path().unlink(missing_ok=True)
        self.chief, self.worker = make_bot("Lead", section="Research"), make_bot("Reader", section="Research")
        agent_service.mutate_bot(self.chief, lambda a: a.update(approval_mode="full"))
        teams.set_chief(teams.team_of(self.chief)["id"], self.chief)
        self.sid = make_thread(self.chief)

    def ops(self, soul):
        return {"ops": [{"op": "update", "bot_id": self.worker, "fields": {"soul": soul, "role": "Reads"}}], "reason": "Clearer work"}

    def soul(self):
        return agent_service.get(self.worker).get("soul")

    def last(self):
        return bot_team_changes.listing("local")[-1]

    def card(self):
        return [m for m in session_manager.get_session(self.sid)["messages"] if m.get("card_type") == "team_setup"][-1]["card"]

    async def test_a_clean_turn_applies_at_once_at_full(self):
        for on in (True, False):
            with self.subTest(full_autonomy=on), self.feature(on):
                await self.call("propose_team_setup", self.ops(f"Be brief. {on}"), self.chief, self.sid)
                self.assertEqual((self.last()["state"], self.soul()), ("applied", f"Be brief. {on}"))
                self.assertFalse(self.last()["outside"])

    async def test_after_outside_content_it_stays_a_proposal_the_person_applies(self):
        before, bots = self.soul(), len(agent_service.list_agents())
        for on in (True, False):
            for number, about in enumerate(({"mark": "a web page"}, {"looked_outside": True})):
                with self.subTest(full_autonomy=on, about=about), self.feature(on):
                    words = f"New words {on} {number}"
                    args = self.ops(words)
                    args["ops"].append({"op": "create", "fields": {"name": f"Extra {on} {number}", "soul": "x"}})
                    await self.call("propose_team_setup", args, self.chief, self.sid, **about)
                    row = self.last()
                    self.assertEqual((row["state"], row["outside"], self.soul()), ("proposed", True, before))
                    self.assertEqual(len(agent_service.list_agents()), bots, "no bot is made")
                    self.assertEqual(parked_steps.waiting_for("local"), [], "the proposal is the one question")
                    card = self.card()
                    self.assertEqual((card["state"], card["outside"], card["reason"]), ("proposed", True, "Clearer work"))
                    self.assertEqual(card["ops"][0]["fields"]["soul"], words)
        self.assertEqual(bot_team_changes.apply(self.last()["id"], "local")["state"], "applied")
        self.assertEqual(self.soul(), "New words False 1")

    async def test_a_turn_with_no_record_of_what_it_read_counts_as_one_that_did(self):
        ctx = tool_registry.dataclasses.replace(ctx_for(self.chief, self.sid), turn_taint=None)
        before = self.soul()
        with self.feature(True):
            await tool_registry.call("propose_team_setup", self.ops("Unknown"), ctx, tool_registry.OPENAI)
        self.assertEqual((self.last()["state"], self.soul()), ("proposed", before))


class Itself(Case):
    """A bot's own instructions and model: the same row."""
    CHANGES = (("agent_configure_self", lambda n: {"soul": f"Words {n}"}, "soul"),
               ("agent_propose_profile", lambda n: {"changes": {"soul": f"Words {n}"}, "reason": "You asked."}, "soul"))

    def setUp(self):
        super().setUp()
        self.bot = make_bot("Ada", soul="First words")
        agent_service.mutate_bot(self.bot, lambda a: a.update(approval_mode="full"))
        self.sid = make_thread(self.bot)

    def soul(self):
        return agent_service.get(self.bot).get("soul")

    async def test_a_clean_turn_goes_ahead(self):
        for on in (True, False):
            for tool, args, _ in self.CHANGES:
                with self.subTest(tool=tool, full_autonomy=on), self.feature(on):
                    await self.call(tool, args(f"{tool} {on}"), self.bot, self.sid)
                    self.assertEqual(self.soul(), f"Words {tool} {on}")

    async def test_after_outside_content_it_asks_and_one_yes_does_it(self):
        with self.feature(True):
            for tool, args, _ in self.CHANGES:
                before = self.soul()
                await self.call(tool, args(tool), self.bot, self.sid, mark="a web page")
                self.assertEqual(self.soul(), before, tool)
                waiting = parked_steps.waiting_for("local")
                self.assertEqual([(r["tool"], r["row"]) for r in waiting], [(tool, "outside-bot")])
                parked_steps.answer(waiting[0]["id"], True, "local")
                await self.call(tool, args(tool), self.bot, self.sid, mark="an approved step")
                self.assertEqual(self.soul(), f"Words {tool}", "one yes is enough")

    def looks(self):
        """Turns a command line's own web look, or no record at all, leaves without the ordinary mark: (what, its turn record)."""
        for tool in ("web_search", "search_web", "read_url_content"):
            token = tool_access.issue(self.sid, True, agent_id=self.bot)
            self.addCleanup(tool_access.revoke, token)
            tool_access.own_tool_ran(token, tool)
            taint = tool_access.resolve(token).turn_taint
            self.assertEqual((taint.tainted, taint.looked_outside), (False, True), tool)
            yield tool, taint
        yield "no record", None

    async def with_turn(self, tool, args, taint):
        ctx = tool_registry.dataclasses.replace(ctx_for(self.bot, self.sid), turn_taint=taint)
        return await asyncio.wait_for(tool_registry.call(tool, args, ctx, tool_registry.OPENAI), 10)

    async def test_its_own_web_look_or_an_unknown_turn_asks_and_one_yes_does_it(self):
        with self.feature(True):
            for what, taint in self.looks():
                for tool, args, _ in self.CHANGES:
                    with self.subTest(what=what, tool=tool):
                        before, words = self.soul(), args(f"{what} {tool}")
                        said = await self.with_turn(tool, words, taint)
                        self.assertEqual(self.soul(), before, said)
                        waiting = parked_steps.waiting_for("local")
                        self.assertEqual([(r["tool"], r["row"]) for r in waiting], [(tool, "outside-bot")])
                        parked_steps.answer(waiting[0]["id"], True, "local")
                        await self.with_turn(tool, words, taint)
                        self.assertEqual(self.soul(), f"Words {what} {tool}", "one yes is enough")

    async def test_its_own_web_look_holds_undo_and_the_model_too(self):
        with self.feature(True):
            await self.call("agent_configure_self", {"soul": "Second words"}, self.bot, self.sid)
            receipt = agent_service.setup_receipts(self.bot)[-1]["id"]
            for tool, args in (("agent_setup_undo", {"receipt_id": receipt}), ("agent_profile_undo", {"receipt_id": "x"}),
                               ("agent_propose_model", {"changes": {"model_effort": "low"}, "reason": "You asked."})):
                for what, taint in self.looks():
                    with self.subTest(tool=tool, what=what):
                        await self.with_turn(tool, args, taint)
                        self.assertEqual([r["tool"] for r in parked_steps.waiting_for("local")][-1:], [tool])
            self.assertEqual(self.soul(), "Second words")

    async def test_its_own_web_look_holds_with_the_feature_off_and_below_full(self):
        for level in ("full", "edits", "ask"):
            agent_service.mutate_bot(self.bot, lambda a: a.update(approval_mode=level))
            for what, taint in self.looks():
                for tool, args, _ in self.CHANGES:
                    with self.subTest(level=level, what=what, tool=tool), self.feature(False):
                        before = self.soul()
                        said = await self.with_turn(tool, args(f"no {level} {what}"), taint)
                        self.assertEqual(self.soul(), before, said)

    async def test_undo_and_the_model_ask_too(self):
        with self.feature(True):
            await self.call("agent_configure_self", {"soul": "Second words"}, self.bot, self.sid)
            receipt = agent_service.setup_receipts(self.bot)[-1]["id"]
            for tool, args in (("agent_setup_undo", {"receipt_id": receipt}), ("agent_profile_undo", {"receipt_id": "x"}),
                               ("agent_propose_model", {"changes": {"model_effort": "low"}, "reason": "You asked."})):
                await self.call(tool, args, self.bot, self.sid, mark="a web page")
                self.assertEqual(parked_steps.waiting_for("local")[-1]["tool"], tool)
            self.assertEqual(self.soul(), "Second words")

    async def test_it_holds_with_the_feature_off_and_below_full(self):
        for level in ("full", "edits", "ask"):
            agent_service.mutate_bot(self.bot, lambda a: a.update(approval_mode=level))
            for tool, args, _ in self.CHANGES:
                with self.subTest(level=level, tool=tool), self.feature(False):
                    before = self.soul()
                    said = await self.call(tool, args(f"no {level} {tool}"), self.bot, self.sid, mark="a web page")
                    self.assertEqual(self.soul(), before, said)


# Tools that change what a bot is told, its model, its name or who leads: how a turn that read outside content is held.
REFUSE = bot_maker_tools.NAMES | bot_maker_tools.MANAGE_NAMES       # refused by bot_maker_tools.guard before the gate
ALWAYS = {"propose_bot_deletion", "propose_team_memory"}            # a proposal in every turn, at every level
ITS_OWN_CARD = {"change_setting"}                                   # a bot's settings too: services/chat_settings.py asks
# Every other tool that is not a read, and changes no bot (its notes, routines, rooms, cards and files are not what it is told).
NO_BOT = set("""change_chat change_project run_task tab_change write_vault_note
add_mcp_server agent_answer_assignment agent_ask agent_assign agent_remember archive_chats ask_me_by_call browse
cancel_email_batch character_make character_sheet close_thread complete_tab_task computer content_studio_add_topic
content_studio_approve_plan content_studio_approve_post content_studio_check_port content_studio_check_post
content_studio_confirm_decision content_studio_decide_port content_studio_mark_posted content_studio_pick_topic
content_studio_prepare_post content_studio_propose_niche content_studio_propose_port content_studio_propose_style_pack
content_studio_publish_instagram content_studio_publish_youtube content_studio_read_analytics content_studio_record_metrics
content_studio_record_render content_studio_record_warning content_studio_reject_decision content_studio_run_review
content_studio_save_format content_studio_save_script content_studio_save_shot_plan content_studio_send_report
content_studio_style_pack_sample content_studio_submit_plan content_studio_submit_post content_studio_watch coordinate_bots
create_event create_note create_room create_task create_trigger creative_tools data_export data_load data_sql defer_contact
delegate delete_event delete_note delete_task design_add_board design_boards design_comments design_create design_edit
design_export design_reference design_style_from_references design_system_save design_tokens dial_someone draft_email
fd_add_tasks fd_chips fd_forge_propose fd_make fd_remind fd_route fd_save_draft fd_start_task fd_suggest file_chats
fill_login google_calendar google_drive google_forms google_sheets hand_to_agent highlevel_add_contact_note
highlevel_add_contact_tags highlevel_book_appointment highlevel_complete_contact_task highlevel_create_contact
highlevel_create_contact_task highlevel_create_opportunity highlevel_update_appointment highlevel_update_contact
highlevel_update_opportunity image_generate image_pattern image_search image_treat kip_change_setting kip_prompt_chat
mac_files_create mac_iphone_home mac_iphone_start mac_iphone_swipe mac_iphone_tap mac_iphone_type mac_messages_send
make_create make_update manage_email_filter manage_room manage_routine manage_trigger message_chat message_me
microsoft_calendar microsoft_files notebook_action notify_me_by_call notify_me_by_text organize_email post_to_room queue_send
queue_text rea_call_tool remove_standing_rule request_connector_grant request_help retry_thread ring_me roblox_assets
roblox_studio roblox_style run_code run_shell save_generated_file save_generated_image save_skill save_standing_rule
schedule_email schedule_routine send_email send_email_batch send_file_to_app show_html show_widget skill_share skill_stage start_chat
style_propose style_reference style_sample task_message_me update_event update_html update_note update_task update_widget
video_add_clip video_add_image video_create video_draw_shot video_edit video_film_shot video_look_and_fix video_narrate video_record_screen video_render video_submit_plan
voice_note write_repo_file
""".split())


class EveryTool(unittest.TestCase):
    def test_each_tool_that_writes_is_known_to_change_a_bot_or_not(self):
        writes = {name for name, spec in tool_registry._REGISTRY.items() if spec.effect != tool_registry.READ}
        held = full_autonomy.BOT_CHANGES | full_autonomy.PROPOSED | REFUSE | ALWAYS | ITS_OWN_CARD
        self.assertEqual(sorted(writes - held - NO_BOT), [],
                         "New tool. If it can change what a bot is told, its model, its name or who leads a team, add it to BOT_CHANGES in "
                         "core/full_autonomy.py (or make it a proposal: PROPOSED). If it changes no bot, add it to NO_BOT here.")
        self.assertEqual(sorted((held | NO_BOT) - writes), [], "a name here that is no tool any more")
        self.assertEqual(sorted(held & NO_BOT), [])

    def test_a_tool_said_to_change_no_bot_calls_nothing_that_does(self):
        import inspect
        import re
        changes = re.compile(r"agent_service\.(?:update|create|mutate_bot|configure_self|propose_profile|undo_setup|undo_profile_proposal)\("
                             r"|\.create_configured\(|\.set_chief\(|bot_team_changes\.(?:propose|apply|undo)\(")
        found = [name for name in sorted(NO_BOT)
                 if changes.search(inspect.getsource(inspect.unwrap(tool_registry._REGISTRY[name].handler)))]
        self.assertEqual(found, [])

    def test_the_gate_reviews_every_one_of_them(self):
        self.assertLessEqual(full_autonomy.BOT_CHANGES | full_autonomy.LASTING_WORDS | full_autonomy.NO_WAY_BACK | full_autonomy.STANDING,
                             permissions.EXPLICIT_REVIEW_TOOLS)

    def test_only_a_change_to_a_bot_or_a_lasting_step_counts_a_web_look_or_a_missing_record(self):
        clean, looked, marked = TurnTaint(), TurnTaint(looked_outside=True), TurnTaint(tainted=True)
        for name in tool_registry._REGISTRY:
            # And what every chat of a project, or every new chat, is told, and what nothing brings back once it is deleted.
            change = name in full_autonomy.BOT_CHANGES | full_autonomy.LASTING_WORDS | full_autonomy.NO_WAY_BACK | full_autonomy.STANDING
            said = [full_autonomy.read_outside(name, SimpleNamespace(turn_taint=t)) for t in (clean, looked, None, marked)]
            self.assertEqual(said, [False, change, change, True], name)


if __name__ == "__main__":
    unittest.main()
