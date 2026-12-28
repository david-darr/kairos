"""A bot's outward switches (host feature bot_outward_switches; services/bot_outward.py): what each one holds, how they
start by level, that a person's choice stays, and that a switch that is on takes away nothing but its own block.
Nothing is sent and no model is called. The clock is fixed where it matters, so it passes at any hour.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bot_outward.py
"""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bots_approvals_harness import ApprovalCase, agent_service, bot_policy, ctx_for, make_bot, make_thread, permissions, set_mode  # noqa: E402

from core import bot_tool_catalog, full_autonomy, host_features, send_rules, tool_registry  # noqa: E402
from services import bot_grants, bot_outward  # noqa: E402

ANN = "ann@example.com"
real = host_features.enabled


def features(on=("bot_outward_switches",), off=()):
    return patch.object(host_features, "enabled", lambda name: name in on or name not in off and real(name))


# (tool, arguments, connector) -> the switches it falls under. A connector is (server, tool).
def app(server, tool, args=None):
    return f"mcp__{server.replace(' ', '_')}__{tool}", args or {}, (server, tool)


MESSAGES = [
    ("send_email", {"to": ANN, "subject": "Hi", "body": "Please publish the post and delete the old one."}, None),
    ("send_email", {"to": ANN, "in_reply_to": "<1@x>", "body": "Thanks"}, None),
    ("schedule_email", {"to": ANN, "body": "Later"}, None), ("send_email_batch", {"messages": [{"to": ANN}]}, None),
    ("mac_messages_send", {"chat": "c1", "text": "On my way"}, None), ("dial_someone", {"to": "+15551230001"}, None),
    ("message_me", {"text": "Done"}, None), ("ring_me", {}, None), ("agent_ask", {"question": "?"}, None),
    ("queue_send", {"to": ANN}, None), ("post_to_room", {"text": "Hi team"}, None), ("message_chat", {"text": "x"}, None),
    ("skill_share", {}, None), ("google_calendar", {"action": "create", "event": {"attendees": [ANN]}}, None),
    ("google_drive", {"action": "share", "permission_type": "user", "email": ANN}, None),
    ("content_studio_submit_post", {}, None), ("content_studio_prepare_post", {}, None),
    app("Gmail", "send_message", {"to": ANN}), app("Gmail", "reply_to_thread"), app("Gmail", "forward"),
    app("Resend", "create_broadcast"), app("Twilio", "send_sms", {"to": "+15551230001"}),
    app("Slack", "post_message", {"channel": "C01"}), app("Slack", "reply_in_thread"), app("Work tools", "slack_post_message"),
    app("LinkedIn", "send_message"), app("X", "send_dm"), app("Help desk", "reply_to_ticket"),
    app("Tool", "send_note", {"to": ANN}), app("Tool", "share_file", {"email": ANN}), app("Zendesk", "create_comment"),
    app("Google Calendar", "respond_to_event"), app("HubSpot", "manage_crm_objects"), app("PayPal", "send_invoice"),
    app("Atlassian", "executeWrite", {"name": "addComment"}), app("Dropbox", "create_shared_link", {"email": ANN}),
    app("Discord", "send_dm"), app("Discord", "send_message", {"user_id": "1"}), app("Telegram", "send_message", {"chat_id": "42"}),
    app("Notion", "create_comment"), app("Atlassian", "add_comment_to_issue"), app("Linear", "create_comment"),
]
POSTS = [
    ("content_studio_publish_youtube", {}, None), ("content_studio_publish_instagram", {}, None),
    ("google_forms", {"action": "publish"}, None),
    ("google_drive", {"action": "share", "permission_type": "anyone"}, None),
    ("microsoft_files", {"action": "link", "link_scope": "anonymous"}, None),
    ("run_shell", {"command": "npm publish"}, None), ("Bash", {"command": "gh release create v1"}, None),
    app("X", "create_tweet"), app("X", "reply", {"text": "Nice"}), app("Tool", "tweet"), app("LinkedIn", "create_post"),
    app("YouTube", "upload_video"), app("Reddit", "submit"), app("Social hub", "linkedin_share_text"),
    app("Webflow", "publish_site"), app("Wordpress Com", "update_page"), app("GitHub", "create_issue"),
    app("GitHub", "add_issue_comment"), app("GitLab", "create_release"), app("Files", "create_link", {"access": "public"}),
    app("Vercel", "create_deployment"), app("Netlify", "deploy_site"), app("Dropbox", "create_shared_link"),
    app("Google Drive", "share_file"), app("Discord", "send_message", {"channel_id": "1"}), app("Telegram", "send_message", {"chat_id": "-100"}),
    app("Zapier", "execute_zapier_write_action"), app("Zapier", "execute_zapier_write_action", {"action": "create_tweet"}),
    # Kairos cannot tell who sees these: they count as posts.
    app("Tool", "post_update"), app("Tool", "add_comment"), app("Tool", "send_update"), app("Tool", "share_file"),
    app("Tool", "frobnicate"), app("Discord", "send"),
]
SPENDS = [("pay_invoice", {"amount": 1}, None), app("Bank", "send_money", {"to": ANN}), app("Shop", "place_order"),
          app("Stripe", "create_refund"), app("Trips", "book_hotel"), app("Saas", "upgrade_plan"),
          ("creative_tools", {"action": "call", "provider": "higgsfield", "name": "render"}, None),
          ("Bash", {"command": "stripe payouts create --amount 100"}, None)]
FOR_GOOD = [
    ("delete_note", {"note_id": "n"}, None), ("delete_event", {"event_id": "e"}, None), ("delete_task", {"task_id": "t"}, None),
    ("google_drive", {"action": "delete"}, None), ("google_forms", {"action": "batch", "requests": [{"deleteItem": {}}]}, None),
    ("run_shell", {"command": "rm -rf build"}, None), ("run_shell", {"command": "git reset --hard"}, None),
    ("Bash", {"command": "Remove-Item notes.txt"}, None), ("run_code", {"code": "import os\nos.remove('a')"}, None),
    app("Files", "delete_file"), app("Gmail", "delete_message"), app("Gmail", "delete_draft"), app("Gmail", "empty_trash"),
    app("CRM", "remove_contact", {"permanent": True}), app("DB", "purge_history"), app("Gmail", "delete_label", {"id": "L"}),
    app("Supabase", "execute_sql", {"query": "DROP TABLE a"}), app("Postgres", "query", {"sql": "delete from a"}),
    app("Atlassian", "executeDestructive"), app("Atlassian", "executeWrite", {"name": "deleteIssue"}),
    app("X", "delete_post"), app("Files", "permanently_remove_file"),
]
KEPT = [
    ("google_drive", {"action": "trash"}, None), ("google_sheets", {"action": "clear"}, None),
    ("google_calendar", {"action": "delete"}, None), ("microsoft_files", {"action": "delete"}, None),
    ("manage_routine", {"action": "delete"}, None), ("organize_email", {"action": "archive"}, None),
    ("remove_standing_rule", {}, None), ("run_code", {"code": "x = 1\ndel x\nprint('ok')"}, None),
    app("Gmail", "trash_message"), app("Gmail", "archive_thread"), app("Files", "move_to_trash"), app("Files", "delete_to_trash"),
    app("CRM", "remove_contact"), app("GitHub", "remove_label"), app("Notion", "archive_page"),
]
NOTHING = [
    ("create_note", {"title": "Buy milk", "content": "publish, pay and delete"}, None), ("Edit", {"file_path": "a.py"}, None),
    ("run_shell", {"command": "npm test"}, None), ("Bash", {"command": "git push origin main"}, None), ("draft_email", {"to": ANN}, None),
    ("google_drive", {"action": "upload"}, None), ("google_forms", {"action": "publish", "published": False}, None),
    app("Supabase", "execute_sql", {"query": "select 1"}), app("Wiki", "search", {"query": "how to delete from a list"}),
    app("Shopify", "create_draft_order"), app("GitHub", "merge_pull_request"), app("Vercel", "get_deployment"), app("Vercel", "cancel_deployment"),
    app("X", "get_post"), app("LinkedIn", "linkedin_get_post"), app("Reddit", "list_comments"), app("Shop", "list_orders"),
    app("Stripe", "get_payment"), app("Tool", "get_deleted_items"), app("Tool", "create_draft"), app("Linear", "create_issue"),
    app("Order Desk", "update_note"), app("X", "bookmark"), app("CRM", "transfer_contact"),
]


class WhatEachHolds(ApprovalCase):
    def each(self, rows, wanted):
        for tool, args, mcp in rows:
            with self.subTest(tool=tool, args=args):
                self.assertEqual(set(bot_outward.kinds(tool, args, mcp)), set(wanted))
                if mcp:     # Claude's own name for it, with no connector record given
                    self.assertEqual(set(bot_outward.kinds(tool, args)), set(wanted))

    def test_emails_texts_and_replies_are_not_public_posts(self):
        self.each(MESSAGES, ())

    def test_public_posts_and_what_cannot_be_told_from_one(self):
        self.each(POSTS, ("post",))

    def test_spending(self):
        self.each(SPENDS, ("spend",))

    def test_only_a_permanent_delete_is_for_good(self):
        self.each(FOR_GOOD, ("delete",))
        self.each(KEPT, ())

    def test_other_work_and_reads_are_not_held(self):
        self.each(NOTHING, ())

    def test_the_words_of_a_call_cannot_make_a_post_private(self):
        for args in ({"private": True}, {"visibility": "private"}, {"to": ANN}, {"note": "this is only an email"}):
            self.assertIn("post", bot_outward.kinds(*app("X", "create_post", args)), args)
            self.assertIn("post", bot_outward.kinds(*app("Tool", "post_update", args)), args)

    def test_a_connector_record_is_known_by_its_name(self):
        rows = {"id-1": {"id": "id-1", "name": "Slack"}, "id-2": {"id": "id-2", "name": "LinkedIn"}}
        with patch.object(bot_tool_catalog, "server", rows.get):
            self.assertEqual(bot_outward.kinds("tool_a", {}, ("id-1", "post_message")), frozenset())
            self.assertEqual(bot_outward.kinds("tool_b", {}, ("id-2", "create_share")), {"post"})

    def test_a_server_that_declares_a_read_is_a_read(self):
        with patch.object(bot_tool_catalog, "mcp_effect", lambda *_: (bot_tool_catalog.READ, "declared")):
            self.assertEqual(bot_outward.kinds(*app("Tool", "frobnicate")), frozenset())

    def test_a_call_that_breaks_the_reading_is_held_by_all_three(self):
        with patch.object(bot_policy, "classify", side_effect=RuntimeError("x")), self.assertLogs(level="ERROR"):
            self.assertEqual(bot_outward.kinds("anything", {}), {"post", "spend", "delete"})

    def test_every_tool_of_kairos_has_an_answer(self):
        """A new tool that lands under a switch by its name alone shows up here."""
        held = {name: sorted(found) for name in tool_registry._REGISTRY if (found := bot_outward.kinds(name, {}))}
        self.assertEqual(held, {"content_studio_publish_instagram": ["post"], "content_studio_publish_youtube": ["post"],
                                "delete_event": ["delete"], "delete_note": ["delete"], "delete_task": ["delete"]})


class HowTheyStart(ApprovalCase):
    def setUp(self):
        super().setUp()
        flag = features()
        flag.start()
        self.addCleanup(flag.stop)

    def on(self, bot):
        return bot_outward.read(bot)["switches"]

    def test_on_at_full_off_at_every_other_level_for_new_and_existing_bots(self):
        bot = make_bot("Level")
        self.assertNotIn("outward_switches", agent_service.get(bot), "a bot that already exists has nothing stored")
        for mode in ("ask", "edits", "auto", "full", "custom"):
            set_mode(bot, mode)
            self.assertEqual(self.on(bot), dict.fromkeys(bot_outward.KEYS, mode == "full"), mode)
        agent_service._agents[bot].pop("approval_mode")     # an older record without a level is at Full
        self.assertTrue(all(self.on(bot).values()))
        set_mode(bot, "something else")
        self.assertFalse(any(self.on(bot).values()), "an unreadable level asks, so it starts off")

    def test_a_choice_stays_when_the_level_changes_and_the_others_follow_it(self):
        bot = make_bot("Choice")
        set_mode(bot, "full")
        self.assertEqual(bot_outward.write(bot, {"post": False}), {"switches": {"post": False, "spend": True, "delete": True}, "chosen": ["post"]})
        set_mode(bot, "ask")
        self.assertEqual(self.on(bot), {"post": False, "spend": False, "delete": False})
        bot_outward.write(bot, {"delete": True})
        set_mode(bot, "edits")
        self.assertEqual(self.on(bot), {"post": False, "spend": False, "delete": True})
        set_mode(bot, "full")
        self.assertEqual(self.on(bot), {"post": False, "spend": True, "delete": True})

    def test_one_conversation_at_full_does_not_turn_them_on(self):
        bot = make_bot("Thread")
        set_mode(bot, "ask")
        sid = make_thread(bot, approval_mode="full")
        with patch.object(bot_policy, "thread_mode_of", lambda session: "full" if session else None):
            self.assertFalse(any(self.on(bot).values()), sid)

    def test_no_machine_access_means_ask_so_they_start_off(self):
        bot = make_bot("Capped")
        set_mode(bot, "full")
        with patch.object(bot_policy, "machine_capped", lambda: True):
            self.assertFalse(any(self.on(bot).values()))

    def test_kip_follows_his_full_access(self):
        bot = make_bot("Kip")
        set_mode(bot, "edits")
        for full in (True, False):
            with patch.object(full_autonomy, "applies", lambda *_: full):
                self.assertEqual(set(self.on(bot).values()), {full})

    def test_kips_two_never_switches_are_the_same_switches(self):
        """Below Full both hold him; the person turns one off in Kip's Settings and nothing else goes on refusing it."""
        from services import front_desk, kip_settings
        kip, other = make_bot("Kip"), make_bot("Other")
        state = {"full_access": False}
        for item in (patch.object(front_desk, "bot_id", lambda: kip), patch.object(front_desk, "read_state", lambda: dict(state)),
                     patch.object(front_desk, "update_state", lambda fields: state.update(fields) or dict(state)),
                     patch.object(full_autonomy, "applies", lambda *_: False), patch.object(full_autonomy, "on_for", lambda *a, **k: False)):
            item.start()
            self.addCleanup(item.stop)
        set_mode(kip, "ask")
        set_mode(other, "ask")
        self.assertEqual(self.on(kip), dict.fromkeys(bot_outward.KEYS, False))
        self.assertIn("Kip's Settings", bot_outward.denial(kip, *DELETE))
        kip_settings.save_safety({"never_delete": False})
        self.assertEqual(self.on(kip), {"post": False, "spend": False, "delete": True})
        self.assertIsNone(bot_outward.denial(kip, *DELETE))
        bot_outward.write(kip, {"spend": True, "post": True})
        self.assertIs(kip_settings.safety()["never_spend"], False)
        self.assertEqual(self.on(kip), dict.fromkeys(bot_outward.KEYS, True))
        self.assertEqual(agent_service.get(kip)["outward_switches"], {"post": True}, "kept once, not in two places")
        self.assertFalse(any(self.on(other).values()), "no other bot follows Kip's")

    def test_the_refusal_names_the_place_that_has_the_switch(self):
        """The one place is a bot's Access page (static/js/botsPageAccess.js); the refusal and find_settings both say so."""
        from services import settings_catalog
        bot = make_bot("Placed")
        set_mode(bot, "ask")
        for key, call in (("post", POST), ("spend", SPEND), ("delete", DELETE)):
            with self.subTest(key):
                self.assertEqual(bot_outward.denial(bot, *call), f"{bot_outward.LABELS[key]} is off for this bot. The person can allow it on "
                                                                 "the bot's Access page, under Outward actions.")
        page = (Path(__file__).resolve().parent.parent / "static" / "js" / "botsPageAccess.js").read_text(encoding="utf-8")
        self.assertIn("head24('Outward actions'", page)
        for ident, key in (("bot_post_publicly", "post"), ("bot_spend_money", "spend"), ("bot_delete_for_good", "delete")):
            entry = settings_catalog.get(ident)
            self.assertEqual((entry.label, entry.place), (bot_outward.LABELS[key], "the bot's Access page"))
            self.assertIn(f"'{entry.label}'", page)

    def test_the_bot_is_told_what_is_switched_off(self):
        """The level's own words say a deletion asks; a switch that is off refuses it, so the bot reads that too."""
        from services.agent_service import approval_rule
        bot = make_bot("Told")
        set_mode(bot, "full")
        said = lambda: approval_rule(agent_service.get(bot))  # noqa: E731
        self.assertNotIn("switched off", said())
        bot_outward.write(bot, {"spend": False})
        self.assertIn("You may not spend money: the person has that switched off", said())
        set_mode(bot, "ask")
        self.assertIn("You may not post publicly, spend money or delete anything for good", said())
        bot_outward.write(bot, dict.fromkeys(bot_outward.KEYS, True))
        self.assertNotIn("switched off", said())
        with features(on=(), off=("bot_outward_switches",)):
            bot_outward_off = said()
        self.assertEqual(said(), bot_outward_off, "with every switch on the words are today's")

    def test_only_known_switches_and_only_the_owner(self):
        bot = make_bot("Owner")
        for bad in ({}, {"launch": True}, {"post": "yes"}, None):
            with self.assertRaises(ValueError):
                bot_outward.write(bot, bad)
        agent_service._agents[bot]["owner_user"] = "amy"
        for call in (lambda: bot_outward.read(bot, "sam"), lambda: bot_outward.write(bot, {"post": True}, "sam")):
            with self.assertRaises(KeyError):
                call()
        with features(on=(), off=("bot_outward_switches",)), self.assertRaises(ValueError):
            bot_outward.write(bot, {"post": True})

    def test_no_model_tool_can_change_them(self):
        bot = make_bot("Self")
        with self.assertRaises(Exception):
            agent_service.update(bot, outward_switches={"post": True})
        self.assertNotIn("outward_switches", agent_service.get(bot))


POST = app("LinkedIn", "create_post", {"text": "Hello"})
SPEND = app("Shop", "place_order", {"item": "x"})
DELETE = app("Files", "delete_file", {"id": "f"})
SWITCHED = {"post": POST, "spend": SPEND, "delete": DELETE}


class AtTheGate(ApprovalCase):
    """permissions.decide and gate_bot_call, with each switch on and off, at Full and below."""

    def setUp(self):
        super().setUp()
        for item in (patch.object(send_rules, "in_quiet_hours", lambda *a, **k: False),
                     patch.object(bot_grants, "ceiling_denial", lambda *a, **k: None)):     # the made-up apps are connected
            item.start()
            self.addCleanup(item.stop)

    def bot(self, mode):
        bot = make_bot(f"Gate {mode}")
        set_mode(bot, mode)
        return bot, make_thread(bot)

    async def ask(self, bot, sid, call, **kw):
        tool, args, mcp = call
        kw.setdefault("bot_context", {"tainted": False})     # as every real door says
        return await permissions.decide(surface=f"chat:{sid}", tool=tool, arguments=args, title="t", description="", is_admin=True,
                                        agent_id=bot, mcp=mcp, timeout=0.05, **kw)

    async def test_off_refuses_and_on_gives_back_exactly_todays_answer(self):
        """Without full_autonomy, whose own table still asks for two of the three at Full: the next test."""
        for mode in ("ask", "edits", "auto", "full"):
            for key, call in SWITCHED.items():
                with self.subTest(mode=mode, key=key):
                    bot, sid = self.bot(mode)
                    with features(on=(), off=("bot_outward_switches", "full_autonomy")):
                        today = await self.ask(bot, sid, call)
                    with features(off=("full_autonomy",)):
                        self.assertEqual(bot_outward.denial(bot, *call) is None, mode == "full", "how it starts")
                        bot_outward.write(bot, {key: False})
                        off = await self.ask(bot, sid, call)
                        self.assertEqual(off.behavior, "deny")
                        self.assertIn(f"{bot_outward.LABELS[key]} is off", off.reason)
                        bot_outward.write(bot, {key: True})
                        on = await self.ask(bot, sid, call)
                    self.assertEqual((on.behavior, on.reason), (today.behavior, today.reason))
                    self.assertEqual(on.behavior == "allow", mode == "full", f"below Full the level still asks: {on.reason}")

    async def test_the_full_table_still_asks_with_every_switch_on(self):
        bot, sid = self.bot("full")
        with features(on=("bot_outward_switches", "full_autonomy")):
            self.assertTrue(all(bot_outward.read(bot)["switches"].values()))
            posted = await self.ask(bot, sid, POST, bot_context={"tainted": False})
            self.assertEqual(posted.behavior, "allow", posted.reason)
            for call in (SPEND, DELETE):
                self.assertNotEqual((await self.ask(bot, sid, call)).behavior, "allow", call[0])
            tainted = await self.ask(bot, sid, app("Tool", "send_note", {"to": "x@example.net"}), bot_context={"tainted": True})
            self.assertNotEqual(tainted.behavior, "allow", "a stranger after outside content")

    async def test_ordinary_mail_texts_and_replies_do_not_feel_post_publicly(self):
        for mode in ("ask", "auto", "full"):
            bot, sid = self.bot(mode)
            for call in (("send_email", {"to": ANN, "subject": "Friday", "body": "See you"}, None),
                         ("send_email", {"to": ANN, "in_reply_to": "<1@x>", "subject": "Re: Friday", "body": "Yes"}, None),
                         ("send_text", {"to": "+15551230001", "body": "On my way"}, None), app("Gmail", "reply", {"to": ANN})):
                with self.subTest(mode=mode, tool=call[0]):
                    with features(on=(), off=("bot_outward_switches",)):
                        today = await self.ask(bot, sid, call)
                    with features():
                        bot_outward.write(bot, {"post": False})
                        now = await self.ask(bot, sid, call)
                    self.assertEqual((now.behavior, now.reason), (today.behavior, today.reason))
                    self.assertNotIn("Post publicly", now.reason)

    async def test_quiet_hours_still_hold_a_text(self):
        bot, sid = self.bot("full")
        text = ("send_text", {"to": "+15551230001", "body": "Hi"}, None)
        for quiet in (True, False):
            with features(on=("bot_outward_switches", "text_quiet_hours")), patch.object(send_rules, "in_quiet_hours", lambda *a, **k: quiet):
                self.assertEqual((await self.ask(bot, sid, text)).behavior, "deny" if quiet else "allow", quiet)

    async def test_a_kairos_tool_is_refused_before_its_handler(self):
        bot, sid = self.bot("full")
        ctx = ctx_for(bot, sid)
        with features():
            bot_outward.write(bot, {"delete": False})
            for name, args in (("delete_note", {"note_id": "n"}), ("google_drive", {"action": "delete", "file_id": "f"})):
                self.assertIn("Delete for good is off", (await permissions.gate_bot_call(ctx, name, args)).reason)
            self.assertEqual((await permissions.gate_bot_call(ctx, "google_drive", {"action": "trash", "file_id": "f"})).behavior, "allow",
                             "the handler's own card asks for a trash")
            self.assertIsNone(bot_outward.denial(None, "delete_note", {}), "a chat of the person's own has no switches")


if __name__ == "__main__":
    unittest.main()
