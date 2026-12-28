"""The hard send rules (2.4.0 field reports 7, 8, 9, 12, 20, 21, 22; core/send_rules.py): the blocked list takes phone
numbers, per-bot allow-lists, daily limits, quiet hours, the blocking guard, draft means draft, no deletes after a send.
Every rule refuses and fails closed. Nothing is sent and no model is called.
Run: python scripts/test_field_send_rules.py
"""
import asyncio
import os
import sys
import tempfile
import time
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-sendrules-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path[:0] = [str(Path(__file__).resolve().parents[1]), str(Path(__file__).resolve().parent / "fixtures")]

import send_kind_before as before  # noqa: E402
from core import bot_policy, bot_tool_catalog, email_read, permissions, safety_controls, send_rules, settings, tool_registry  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from services import send_guard  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()

ALL = {name: True for name in send_rules.FLAGS}
NOON = datetime(2026, 12, 21, 12, 0).timestamp()
NIGHT = datetime(2026, 12, 21, 23, 30).timestamp()


def run(coro):
    return asyncio.run(coro)


def email(**over):
    return {"to": "pat@example.com", "subject": "Notes", "body": "Thanks for today.", "from_account": "me@mine.com", **over}


async def no_gmail(owner, address, now):
    return None


class Base(unittest.TestCase):
    def setUp(self):
        settings.update_settings(host_features=dict(ALL))
        for name in (send_rules.SETTINGS_FILE, send_rules.COUNTS_FILE, "send_ledger.json", "safety_controls.json"):
            path = os.path.join(os.path.dirname(send_rules._settings_path()), name)
            if os.path.exists(path):
                os.remove(path)
        send_rules._turn_sends.clear()
        safety_controls._cache.clear()
        self.patches = [patch.object(send_guard, "_recent_in_gmail", no_gmail),
                        patch.object(send_guard, "_owner_addresses", lambda owner: {"me@mine.com"})]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        settings.update_settings(host_features={})

    def ask(self, tool="send_email", args=None, now=NOON, **kw):
        return run(send_rules.refusal("none", tool, args or email(), now=now, **kw))

    def allow(self, tool="send_email", args=None, now=NOON, **kw):
        return send_rules.after_allow("none", tool, args or email(), now=now, **kw)


class Phones(Base):
    def test_numbers_are_e164(self):
        self.assertEqual(send_rules.normalize_phone("(555) 010-0199"), "+15550100199")
        self.assertEqual(send_rules.normalize_phone("+44 20 7946 0000"), "+442079460000")
        for bad in ("12345", "abc", "+0123456789", "555"):
            with self.assertRaises(ValueError):
                send_rules.normalize_phone(bad)

    def test_blocked_list_takes_a_number_and_refuses_a_text(self):
        safety_controls.set_blocked(["(555) 010-0199", "x@bad.com"], by="t")
        self.assertIn("+15550100199", safety_controls.blocked_lists()["account"])
        why = self.ask("mac_messages_send", {"chat": "c1", "text": "hi"}, facts={"handle": "+1 555 010 0199"})
        self.assertIn("blocked list", why or "")
        self.assertIsNone(self.ask("mac_messages_send", {"chat": "c1", "text": "hi"}, facts={"handle": "+15550100100"}))

    def test_off_a_phone_is_not_a_list_entry(self):
        settings.update_settings(host_features={})
        with self.assertRaises(ValueError):
            safety_controls.normalize_entry("(555) 010-0199")


class OnlyThese(Base):
    def setUp(self):
        super().setUp()
        send_rules.save_settings({"only_these": {"bot1": {"on": True, "people": ["pat@example.com", "@team.org", "+15550100199"]}}}, user="t")

    def test_listed_people_pass_and_others_are_refused(self):
        self.assertIsNone(self.ask(args=email(), agent_id="bot1"))
        self.assertIsNone(self.ask(args=email(to="ann@sub.team.org"), agent_id="bot1"))
        self.assertIn("not on it", self.ask(args=email(to="eve@example.com"), agent_id="bot1"))
        self.assertIsNone(self.ask(args=email(to="eve@example.com"), agent_id="bot2"), "another bot has no list")

    def test_a_send_nobody_can_read_is_refused(self):
        self.assertIn("could not read", self.ask("mac_messages_send", {"chat": "c", "text": "hi"}, agent_id="bot1"))

    def test_connector_text_by_number(self):
        why = self.ask("mcp__messages__send_sms", {"to": "+15550100777", "body": "hi"}, agent_id="bot1")
        self.assertIn("not on it", why or "")
        self.assertIsNone(self.ask("mcp__messages__send_sms", {"to": "+15550100199", "body": "hi"}, agent_id="bot1"))

    def test_off_nothing_changes(self):
        settings.update_settings(host_features={})
        self.assertIsNone(self.ask(args=email(to="eve@example.com"), agent_id="bot1"))

    def test_broken_settings_fail_closed(self):
        Path(send_rules._settings_path()).write_text("{not json", encoding="utf-8")
        self.assertIn("could not read", self.ask())


class Limits(Base):
    def setUp(self):
        super().setUp()
        settings.update_settings(host_features={"send_daily_limits": True})

    def test_ten_a_day_to_one_person(self):
        for i in range(10):
            self.assertIsNone(self.ask(args=email(body=f"m{i}")))
            self.allow(args=email(body=f"m{i}"))
        why = self.ask(args=email(body="one more"))
        self.assertIn("daily limit of 10 per person", why)
        self.assertIsNone(self.ask(args=email(to="ann@example.com", body="m3")))

    def test_the_same_send_judged_twice_counts_once(self):
        send_rules.save_settings({"per_person": 1}, user="t")
        self.assertIsNone(self.ask())
        self.allow()
        self.assertIsNone(self.ask(), "the registry gate and the tool's own card judge one send")
        self.assertIn("daily limit", self.ask(args=email(body="another")))

    def test_per_bot_limit_counts_texts_too(self):
        send_rules.save_settings({"per_bot": 3, "per_person": 20}, user="t")
        for i in range(3):
            args = {"to": f"+1555010{i:04d}", "body": f"hi{i}"}
            self.assertIsNone(self.ask("mcp__m__send_sms", args, agent_id="b"))
            self.allow("mcp__m__send_sms", args, agent_id="b")
        self.assertIn("limit of 3", self.ask(args=email(to="new@example.com"), agent_id="b"))
        self.assertIsNone(self.ask(args=email(to="new@example.com"), agent_id="other"), "each bot has its own count")

    def test_limits_are_the_owners_and_validated(self):
        with self.assertRaises(ValueError):
            send_rules.save_settings({"per_person": -1}, user="t")
        with self.assertRaises(ValueError):
            send_rules.save_settings({"per_bot": "lots"}, user="t")

    def test_an_unreadable_count_refuses(self):
        Path(send_rules._counts_path(None)).write_text("[oops", encoding="utf-8")
        self.assertIn("could not read", self.ask())

    def test_the_owner_reach_tools_are_never_counted(self):
        self.assertIsNone(send_rules.send_kind("message_me", {"text": "hi"}))


class Quiet(Base):
    def setUp(self):
        super().setUp()
        settings.update_settings(host_features={"text_quiet_hours": True})

    def test_texts_wait_until_morning_emails_do_not(self):
        text = ("mcp__m__send_sms", {"to": "+15550100199", "body": "hi"})
        self.assertIn("quiet hours", self.ask(*text, now=NIGHT))
        self.assertIsNone(self.ask(*text, now=NOON))
        self.assertIsNone(self.ask(args=email(), now=NIGHT))
        early = datetime(2026, 12, 21, 7, 59).timestamp()
        self.assertIn("quiet hours", self.ask(*text, now=early))

    def test_a_call_to_someone_else_waits_too_and_is_named_as_a_call(self):
        call = ("dial_someone", {"to": "+15550100199", "who": "A shop", "topic": "hours", "goal": "Ask when it opens."})
        self.assertIn("no texts or calls", self.ask(*call, now=NIGHT))
        self.assertIsNone(self.ask(*call, now=NOON))

    def both_ways(self, name, args):
        """As a connector's call reaches the gate: with the app and the tool apart, and by the whole name alone."""
        yield self.ask(f"mcp__m__{name}", args, now=NIGHT, mcp=("m", name))
        yield self.ask(f"mcp__m__{name}", args, now=NIGHT)

    # A message to a person, whether or not the call says to whom in a way Kairos can read.
    HELD = ("send_sms", "send_text", "text_contact", "sendText", "sendSMS", "send_text_message", "reply_text", "send_whatsapp",
            "send_imessage", "text", "text_customer", "text_back", "text_message", "text_number", "text_blast", "text_reminder",
            "text_to_customer", "text_to_subscribers", "text_to_pay", "text_to_join", "quick_text", "bulk_text", "new_text",
            "respond_to_text", "compose_and_text", "generate_and_text_contact", "translate_text_to_customer",
            "generate_text_message", "extract_text_and_send", "send_text_to_speech", "text_to_speech_dial", "text_something_new")
    # Text is what it works on; nobody gets a message.
    NOT_HELD = ("text_to_speech", "textToSpeech", "text_search", "extract_text", "text_to_image", "text_to_video", "text_to_voice",
                "text_to_sound_effects", "text_to_dialogue", "text_to_sql", "text_summary", "text_classification", "text_generation",
                "text_embeddings", "extract_text_from_image", "extract_pdf_text", "translate_text", "generate_text",
                "generate_alt_text", "summarize_text", "convert_text_to_speech", "detect_text", "replace_text", "rewrite_text",
                "analyze_text", "render_text", "speech_to_text", "image_to_text", "extract_text_from_message", "full_text_search")

    def test_a_tool_that_texts_a_person_is_held(self):
        for name in self.HELD:
            for args in ({"text": "hi"}, {"to": "+15550100199", "text": "hi"}, {"contact_id": "c1", "text": "hi"}):
                for held in self.both_ways(name, args):
                    with self.subTest(name, args=args):
                        self.assertIn("quiet hours", held or "")

    def test_a_tool_that_works_on_text_is_not(self):
        for name in self.NOT_HELD:
            for args in ({"text": "Call me at +1 555 010 0199, pat@example.com"}, {"language": "en", "to_format": "mp3"},
                         {"text": "hi", "voice_id": "v1", "to": "", "include_contacts": True}):
                for held in self.both_ways(name, args):
                    with self.subTest(name, args=args):
                        self.assertIsNone(held)
        for name, to in (("translate_text", "German"), ("convert_text", "html")):
            for held in self.both_ways(name, {"text": "hi", "to": to}):
                self.assertIsNone(held)

    def test_whoever_is_named_in_the_call_decides_over_the_name(self):
        for name in ("text_to_speech", "extract_text", "translate_text"):
            for who in ({"to": "+15550100199"}, {"phone_number": "+15550100199"}, {"to": "whatsapp:+15550100199"},
                        {"contact_id": "c1"}, {"recipient": "Sam"}, {"recipients": ["Sam"]}, {"toNumber": "15550100199"},
                        {"options": {"contact": {"id": 7}}}):
                for held in self.both_ways(name, {"text": "hi", **who}):
                    with self.subTest(name, who=who):
                        self.assertIn("quiet hours", held or "")
        for held in self.both_ways("text_to_speech", {"text": "hi", "to": "Sam"}):
            self.assertIn("quiet hours", held or "")

    def test_a_tool_that_works_on_text_counts_toward_no_limit(self):
        self.assertIsNone(send_rules.send_kind("mcp__m__text_to_speech", {"text": "hi"}, ("m", "text_to_speech")))
        self.assertEqual(send_rules.send_kind("mcp__m__send_text", {"text": "hi"}, ("m", "send_text")), send_rules.TEXT)

    def test_the_owner_sets_the_hours(self):
        send_rules.save_settings({"quiet_start": "22:00", "quiet_end": "06:00"}, user="t")
        self.assertIsNone(self.ask("mcp__m__send_sms", {"to": "+15550100199", "body": "hi"},
                                   now=datetime(2026, 12, 21, 21, 0).timestamp()))
        self.assertTrue(send_rules.in_quiet_hours("08:00", "20:00", NOON))
        self.assertFalse(send_rules.in_quiet_hours("08:00", "08:00", NOON))


NUMBER = {"to": "+15550100199", "body": "hi"}
# name, and what the call says about who gets it
CALLS_AND_TEXTS = [(name, args) for name in (
    "make_call", "create_call", "start_call", "place_call", "initiate_call", "makeCall", "make_phone_call", "create_phone_call",
    "start_outbound_call", "trigger_call", "queue_call", "retry_call", "calls_create", "create_batch_call", "call", "phone_call",
    "create_agent_call", "drop_voicemail", "leave_voicemail", "redial", "call_contact", "call_customer", "call_number", "call_and_record",
    "schedule_text", "create_text", "create_sms", "schedule_sms", "create_sms_message", "summarize_and_text", "summarize_and_call",
    "text_contact", "schedule_text_message", "schedule_whatsapp")
    for args in (NUMBER, {"phone_number": "+15550100199"}, {"contact_id": "c1"}, {"customer": {"number": "+15550100199"}},
                 {"toNumber": "15550100199", "from_number": "+15550100100"}, {"recipients": [{"phone": "+15550100199"}]})]
CALLS_AND_TEXTS += [("create_message", args) for args in (
    NUMBER, {"to": "whatsapp:+15550100199", "body": "hi"}, {"phone": "+15550100199"}, {"customer_phone": "+15550100199"},
    {"to": "+15550100199", "body": "hi", "draft": True})]
CALLS_AND_TEXTS += [("messages_create", NUMBER), ("message_user", NUMBER), ("alert_contact", NUMBER), ("whatsapp_create_message", {"contact_id": "c1"}),
                    ("schedule_call", {"phone_number": "+15550100199", "at": "21:00"}), ("schedule_call", {"contact_id": "c1"}),
                    ("call_customer", {"goal": "Ask"}), ("make_outbound_call", {"goal": "Ask"}), ("dial_number", {"contact_id": "c1"}),
                    ("ring_contact", {"contact_id": "c1"}), ("send_message", {"to": "whatsapp:+15550100199", "body": "hi"})]
# Reaches people, but is no text or call: quiet hours leave it, a bot's list does not.
MESSAGES = [("create_message", {"channel": "C1", "text": "hi"}), ("create_message", {"channel_id": "1", "content": "hi"}),
            ("create_chat_message", {"chat_id": "19:x", "body": "hi"}), ("message_user", {"user_id": "u1", "text": "hi"}),
            ("remind_customer", {"customer_id": "7", "text": "hi"}),
            ("add_message", {"conversation_id": "7", "body": "hi"}), ("schedule_message", {"channel": "C1", "text": "hi"}),
            ("create_message", {"recipient": {"id": "u1"}}), ("messages_create", {"space": "s1", "text": "hi"}),
            ("schedule_mail", {"to": "pat@example.com", "body": "hi"}), ("create_email", {"to": ["pat@example.com"], "body": "hi"}),
            ("create_message", {"to": "pat@example.com", "body": "hi"})]
WHO = {"to": "+15550100199", "phone": "+15550100199", "contact_id": "c1", "channel": "C1", "user_id": "u1", "body": "hi"}
# Nobody gets anything, whoever is named.
NOBODY = [(name, WHO) for name in (
    "list_calls", "trace_call", "get_call", "end_call", "log_call", "answer_call", "transcribe_call", "analyze_calls", "update_call",
    "cancel_call", "calls", "recent_calls", "call_list", "call_function", "call_tool", "call_api", "make_api_call", "make_http_call",
    "create_function_call", "create_tool_call", "eth_call", "call_contract", "rpc_call", "call_workflow", "start_call_trace",
    "create_call_note", "add_note_to_call", "create_call_log", "create_call_task", "start_call_recording", "create_call_summary",
    "create_call_script", "list_messages", "messages", "unread_messages", "new_messages", "delete_message", "update_message",
    "pin_message", "mark_message_read", "add_message_reaction", "create_message_template", "create_message_queue",
    "generate_message", "generate_commit_message", "create_draft_message", "create_note_message", "create_internal_note",
    "draft_message", "draft_text", "get_text_messages", "create_text_channel", "create_text_box", "create_text_note",
    "verify_sms_code", "create_sms_template", "whatsapp_create_group", "create_contact", "add_phone", "add_email", "create_email_address",
    "create_email_template", "update_email", "create_text_layer", "hold_call", "ping_server", "create_page")]
NOBODY += [("create_message", {"channel": "C1", "text": "hi", "draft": True}), ("create_message", {"conversation_id": "7", "private": True}),
           ("create_message", {"conversation_id": "7", "message_type": "note"}), ("create_message", {"chat_id": "7", "status": "draft"}),
           ("create_message", {"thread_id": "t", "role": "user", "content": "hi"}), ("create_message", {"text": "hi"}),
           ("create_message", {"model": "m", "max_tokens": 5, "messages": [{"role": "user", "content": "Call +1 555 010 0199"}]}),
           ("create_call", {"title": "Call +1 555 010 0199"}), ("start_call", {"from_number": "+15550100100", "agent_id": "a"}),
           ("make_call", {"recipient": "", "to": None, "contacts": []}), ("schedule_call", {"attendees": ["pat@example.com"]}),
           ("create_email", {"to": "pat@example.com"}), ("create_text", {"text": "hi", "x": 10, "y": 1234567})]


class ReachesPeople(Base):
    """A connector's call, text or message whose name has no word for sending: make_call, create_message, schedule_text."""

    def held(self, name, args, **kw):
        yield self.ask(f"mcp__m__{name}", args, mcp=("m", name), **kw)
        yield self.ask(f"mcp__m__{name}", args, **kw)

    def test_calls_and_texts_wait_for_the_morning(self):
        settings.update_settings(host_features={"text_quiet_hours": True})
        for name, args in CALLS_AND_TEXTS:
            with self.subTest(name, args=args):
                for held in self.held(name, args, now=NIGHT):
                    self.assertIn("no texts or calls", held or "")
                for held in self.held(name, args, now=NOON):
                    self.assertIsNone(held)

    def test_what_the_server_says_about_a_tool_does_not_change_it(self):
        settings.update_settings(host_features={"text_quiet_hours": True})
        for effect in ("read", "write"):
            with patch.object(bot_tool_catalog, "declared_effect", lambda server, tool: effect):
                for name in ("make_call", "text_contact", "schedule_text", "create_message"):
                    with self.subTest(name, effect=effect):
                        self.assertIn("no texts or calls", self.ask(f"mcp__m__{name}", NUMBER, mcp=("m", name), now=NIGHT) or "")

    def test_messages_and_mail_are_not_texts(self):
        settings.update_settings(host_features={"text_quiet_hours": True})
        for name, args in MESSAGES:
            with self.subTest(name, args=args):
                for held in self.held(name, args, now=NIGHT):
                    self.assertIsNone(held)

    def test_what_reaches_nobody_is_left_alone(self):
        """With every rule on, a bot held to a list, at night. A tool that was a send before by its words (delete_message) stays one
        (test_send_kind_kept.py); nothing more is held than that."""
        settings.update_settings(host_features={"text_quiet_hours": True, "send_recipient_lists": True, "send_daily_limits": True})
        send_rules.save_settings({"per_person": 0, "per_bot": 0, "only_these": {"b": {"on": True, "people": ["ann@example.com"]}}}, user="t")
        for name, args in NOBODY:
            with self.subTest(name, args=args):
                if before.send_kind(f"mcp__m__{name}", args) is None:
                    self.assertIsNone(self.ask(f"mcp__m__{name}", args, now=NIGHT, agent_id="b", mcp=("m", name)))
                self.assertIsNone(send_rules._reaches(send_rules._words(name), args))

    def test_a_draft_or_a_note_is_not_held_at_night(self):
        settings.update_settings(host_features={"text_quiet_hours": True})
        for name, args in NOBODY:
            if name == "create_message":
                with self.subTest(args=args):
                    for held in self.held(name, args, now=NIGHT):
                        self.assertIsNone(held)

    def test_only_these_people(self):
        settings.update_settings(host_features={"send_recipient_lists": True})
        send_rules.save_settings({"only_these": {"b": {"on": True, "people": ["+15550100199", "pat@example.com"]}}}, user="t")
        for name in ("make_call", "schedule_text", "create_message", "start_call", "summarize_and_text"):
            for field in ("to", "phone_number", "customer_phone"):
                with self.subTest(name, field=field):
                    for held in self.held(name, {field: "+15550100199"}, agent_id="b"):
                        self.assertIsNone(held)
                    for held in self.held(name, {field: "+15550100777"}, agent_id="b"):
                        self.assertIn("not on it", held or "")
            for held in self.held(name, {"contact_id": "c1"}, agent_id="b"):
                self.assertIn("could not read", held or "")
            for held in self.held(name, {"to": "+15550100777"}, agent_id="another"):
                self.assertIsNone(held)
        for name, args in MESSAGES:
            with self.subTest(name, args=args):
                for held in self.held(name, args, agent_id="b"):
                    if "pat@example.com" in str(args):
                        self.assertIsNone(held)
                    else:
                        self.assertIn("could not read", held or "")

    def test_the_days_limits(self):
        settings.update_settings(host_features={"send_daily_limits": True})
        send_rules.save_settings({"per_person": 2, "per_bot": 3}, user="t")
        for name in ("make_call", "schedule_text"):
            self.assertIsNone(self.ask(f"mcp__m__{name}", NUMBER, agent_id="b"))
            self.assertIsNone(self.allow(f"mcp__m__{name}", NUMBER | {"body": name}, agent_id="b"))
        self.assertIn("limit of 2 per person", self.ask("mcp__m__create_call", NUMBER | {"body": "three"}, agent_id="b") or "")
        self.assertIsNone(self.allow("mcp__m__start_call", {"contact_id": "c1"}, agent_id="b"))
        self.assertIn("daily limit of 3", self.ask("mcp__m__make_call", {"contact_id": "c2"}, agent_id="b") or "", "another person")
        self.assertIsNone(self.ask("mcp__m__start_call", {"contact_id": "c1"}, agent_id="b"), "the very send that was just counted")

    def test_kairos_own_tools_are_as_before(self):
        """Its calls with the person themself, its chats with them, and its own app tools."""
        texts = {name for name in tool_registry._REGISTRY if send_rules.send_kind(name, WHO) == send_rules.TEXT}
        self.assertEqual(texts, {"mac_messages_send", "dial_someone"} | {
            name for name in texts if bot_policy.classify(name, WHO).kind == bot_policy.OUTBOUND}, "only sends, as named there")
        with patch.object(send_rules, "_reaches", side_effect=AssertionError("asked about a tool of Kairos's own")):
            for name in tool_registry._REGISTRY:
                send_rules.send_kind(name, WHO)
                send_rules.send_kind(f"mcp__hive_mind__{name}", WHO)
        for name in send_rules.SELF_ONLY:
            self.assertIsNone(send_rules.send_kind(name, WHO))


class Blocking(Base):
    def setUp(self):
        super().setUp()
        settings.update_settings(host_features={"send_guard_block": True})
        send_rules.save_settings({"preferred_name": "Alexander", "other_names": ["Alex", "Xander"],
                                  "ai_check": True, "recent_check": True}, user="t")

    def test_ai_wording_and_72_hours_start_off(self):
        self.assertFalse(send_rules.DEFAULTS["ai_check"] or send_rules.DEFAULTS["recent_check"])
        send_rules.save_settings({"ai_check": False, "recent_check": False}, user="t")
        self.allow(args=email(body="first"), now=NOON - 3600)

        async def broken(owner, address, now):
            raise email_read.ReadRefused("no Gmail inbox with reading turned on")
        with patch.object(send_guard, "_recent_in_gmail", broken):
            self.assertIsNone(self.ask(args=email(body="Kairos can help with your AI plan.")))

    def test_a_post_that_names_nobody_is_not_refused_for_that(self):
        settings.update_settings(host_features=dict(ALL))
        self.assertIsNone(self.ask("mcp__slack__post_message", {"channel": "C01", "text": "Hello"}))
        self.assertIsNone(self.ask("mcp__gmail__reply_to_thread", {"thread_id": "t1", "body": "Thanks"}))
        self.assertIsNone(self.ask("mac_messages_send", {"chat": "c1", "text": "Hi"}))
        self.assertTrue(self.ask("mcp__slack__post_message", {"channel": "C01", "text": "Hello [Name]"}))
        send_rules.defer("t", "pat@example.com")
        self.assertIn("who asked to wait", self.ask("mcp__slack__post_message", {"channel": "C01", "text": "Hello"}))

    def test_a_deferral_after_outside_content_asks_first(self):
        settings.update_settings(host_features=dict(ALL))
        asked = []

        async def decide(**kw):
            asked.append(kw)
            return permissions.Decision("deny" if len(asked) == 1 else "allow", "not approved")

        def call(mark):
            taint = TurnTaint()
            if mark:
                taint.mark("a web page")
            ctx = tool_registry.ToolContext(session_id="s1", owner_user="t", turn_taint=taint)
            return run(tool_registry.call("defer_contact", {"who": "pat@example.com", "until": "2099-01-15"}, ctx, tool_registry.OPENAI))
        with patch.object(permissions, "decide", decide), patch.object(tool_registry, "_tab_task_owner", lambda ctx: "t"):
            self.assertIn("Not recorded", call(True))
            self.assertFalse(send_rules.settings("t").get("deferred"))
            self.assertTrue(asked[0]["force_prompt"])
            self.assertIn("pat@example.com", asked[0]["title"])
            self.assertIn("2099-01-15", asked[0]["description"])
            self.assertIn("is now marked", call(True))
            self.assertIn("is now marked", call(False))
        self.assertEqual(len(asked), 2, "a clean turn does not ask")

    def test_a_share_or_an_invite_is_not_a_message(self):
        self.assertEqual(send_rules.send_kind("google_drive_share", {"action": "share", "email": "a@b.com"}), send_rules.CONNECTOR)

    def test_each_check_refuses(self):
        cases = {
            "weekday": email(body="See you Monday, December 22."),
            "nickname": email(body="Hi Alex, thanks."),
            "ai": email(body="This was written by Kairos."),
            "ai2": email(body="Our AI assistant noted this."),
            "placeholder": email(body="Dear [Name], hello"),
            "braces": email(body="Dear {{first}}, hello"),
            "dotless": email(to="pat@localhost"),
        }
        for label, args in cases.items():
            self.assertTrue(self.ask(args=args), label)
        self.assertIsNone(self.ask(args=email(body="See you Tuesday, December 22.")))

    def test_ai_wording_to_the_owner_is_fine_and_the_owner_can_turn_it_off(self):
        self.assertIsNone(self.ask(args=email(to="me@mine.com", body="Kairos drafted this.")))
        send_rules.save_settings({"ai_check": False}, user="t")
        self.assertIsNone(self.ask(args=email(body="Kairos drafted this.")))

    def test_the_owner_adds_words(self):
        send_rules.save_settings({"ai_words": ["our assistant"]}, user="t")
        self.assertTrue(self.ask(args=email(body="Per our assistant, yes.")))

    def test_no_name_is_hard_coded(self):
        send_rules.save_settings({"preferred_name": "", "other_names": []}, user="t")
        self.assertIsNone(self.ask(args=email(body="Hi Alex")))

    def test_someone_written_to_in_72_hours_by_the_ledger_or_gmail(self):
        self.allow(args=email(body="first"), now=NOON - 3600)
        self.assertIn("72 hours", self.ask(args=email(body="second")))
        self.assertIsNone(self.ask(args=email(body="second"), now=NOON + 80 * 3600))

        async def gmail(owner, address, now):
            return now - 5 * 3600
        with patch.object(send_guard, "_recent_in_gmail", gmail):
            self.assertIn("72 hours", self.ask(args=email(to="new@example.com")))

    def test_gmail_that_cannot_be_read_refuses(self):
        async def broken(owner, address, now):
            raise email_read.ReadRefused("sign in again")
        with patch.object(send_guard, "_recent_in_gmail", broken):
            self.assertIn("could not read Gmail Sent", self.ask())

    def test_texts_are_guarded_too(self):
        self.assertTrue(self.ask("mcp__m__send_sms", {"to": "+15550100199", "body": "Hi [Name]"}))
        self.assertIsNone(self.ask("mcp__m__send_sms", {"to": "+15550100199", "body": "Ticket [#1234] and [OPS-1234] are done"}))
        self.assertTrue(self.ask("mcp__m__send_sms", {"to": "+15550100199", "body": "Hi {first_name}, see you soon"}))

    BLANKS = ("[Name]", "[Your company]", "[insert date]", "{first_name}", "{{first_name}}", "<<amount>>", "[CLIENT NAME]",
              "[Recipient's Name]", "[Company]", "[date]", "[firstName]", "[your_name]", "${amount}", "{contact.first_name}",
              "[Order number]", "[Add details here]", "TBD")

    def test_an_unfilled_blank_is_refused_wherever_it_stands(self):
        for blank in self.BLANKS:
            for args in (email(subject=f"Offer for {blank}"), email(subject=f"{blank} offer"), email(body=f"Dear {blank}, hello"),
                         email(subject=f"Re: {blank} offer"), email(subject="Re: Offer", body=f"Dear {blank}, hello", in_reply_to="<a1@example.com>")):
                self.assertIn("placeholder", self.ask(args=args) or "", args)
        for blank in ("[reason for the delay]", "[Weekly report]", "[describe the issue]"):   # the writer's own text: as before
            self.assertIn("placeholder", self.ask(args=email(body=f"The cause is {blank}.")) or "", blank)

    def test_a_tag_in_a_subject_is_no_blank(self):
        for tag in ("[EXTERNAL]", "[Project X]", "[Weekly report]", "[JIRA-1234]", "[Ticket 1234]", "[#1234]", "[Action required]",
                    "[Save the date]", "[Client meeting]", "[Company update]", "[Day 3]", "[Acme Company]", "[URGENT]"):
            for subject in (f"Re: {tag} Invoice", f"{tag} Re: Invoice", f"{tag} update", f"Invoice {tag}", f"Fwd: {tag} update"):
                self.assertIsNone(self.ask(args=email(subject=subject)), subject)
            # The same tag named in the text, as in "about your mail [Project X] update".
            self.assertIsNone(self.ask(args=email(subject=f"Re: {tag} update", body=f'About "{tag} update": yes.')), tag)
        self.assertTrue(self.ask(args=email(subject="Re: [Service] update", body="Thank you for choosing [service].")), "spelled another way it is a blank")

    def test_the_subject_of_the_mail_a_reply_answers_is_not_the_writers(self):
        for subject in ("Re: [Name] offer", "RE: Dear {{first_name}}, your offer", "AW: Offer for [Your company]", "[EXTERNAL] Re: [Client]",
                        "Re: Date TBD"):
            self.assertIsNone(self.ask(args=email(subject=subject, in_reply_to="<a1@example.com>")), subject)
            self.assertIsNone(self.ask("mcp__gmail__send_email", {"to": "pat@example.com", "subject": subject, "body": "Yes.", "threadId": "t1"}), subject)
            self.assertIn("in_reply_to", self.ask(args=email(subject=subject)) or "", "with no mail to answer it stays a blank, and says how")
        self.assertTrue(self.ask(args=email(subject="[Your company] offer", in_reply_to="<a1@example.com>")), "a subject of its own")
        self.assertTrue(self.ask(args=email(subject="Re: [Name] offer", in_reply_to="")))

    def test_a_quoted_mail_below_is_not_the_writers(self):
        yes = "Yes, that works.\n\n"
        below = (
            "On Mon, Dec 21, 2026 at 3:04 PM Pat <pat@example.com> wrote:\n> Dear [Name],\n> your {{plan}} is TBD\n",
            "On Mon, Dec 21, 2026 at 3:04 PM Pat Example\n<pat@example.com> wrote:\n\n> Dear [Name],\n",
            "-----Original Message-----\nFrom: Pat\nSubject: Offer\n\nDear [Name], your offer",
            "---------- Forwarded message ---------\nFrom: Pat <pat@example.com>\n\nDear [Your company]",
            "From: Pat Example <pat@example.com>\nSent: Monday, December 21, 2026 3:04 PM\nTo: Sam\nSubject: Offer\n\nDear [Name]",
            "Am 21.12.2026 um 15:04 schrieb Pat Example:\n> Dear [Name]",
        )
        for text in below:
            self.assertIsNone(self.ask(args=email(body=yes + text)), text)
            self.assertTrue(self.ask(args=email(body="Dear [Name],\n\n" + text)), "above the quote it is the writer's")
        self.assertIsNone(self.ask(args=email(body='<p>Yes.</p><blockquote type="cite">Dear [Name]<blockquote>{{x}}</blockquote> TBD</blockquote>')))
        self.assertTrue(self.ask(args=email(body="<blockquote>Hello</blockquote><p>Dear [Name]</p>")))
        # An answer written between and below quoted lines is the writer's own.
        self.assertTrue(self.ask(args=email(body="On Mon, Dec 21, 2026 Pat wrote:\n> When?\n\nOn [date].\n")))
        # A memo's own head is no quoted mail.
        self.assertTrue(self.ask(args=email(body="From: Sam\nTo: Pat\nDate: [Date]\n\nHello")))
        self.assertTrue(self.ask(args=email(body="On [date] you wrote:\nHello [Name]")))
        # Nor is a line or a block the writer typed: what stands below it is theirs to fill in.
        for head in ("On 3 May 2026 she wrote:", "On 3 May at 9:14 she wrote:", "On May 3, 2026 Pat wrote:",
                     "From: Sam\nSent: 3 May 2026\nTo: Pat", "From: Sam\nSent: 3 May 2026\nTo: Pat\nSubject: Plan",
                     "From: Sam\nDate: 03.05.2026\nTo: Pat\nSubject: Plan"):
            self.assertIn("placeholder", self.ask(args=email(body=f"Hello,\n\n{head}\n\nDear [Name], see you soon")) or "", head)
        for head in ("On May 3, 2026, at 9:14 AM, Pat Example wrote:", "From: Pat\nDate: 3 May 2026 at 09.14\nTo: Sam\nSubject: Plan"):
            self.assertIsNone(self.ask(args=email(body=f"Yes.\n\n{head}\n\nDear [Name], see you soon")), head)

    def test_what_only_looks_like_a_blank_in_the_text(self):
        for body in ("See ticket [#1234] and [OPS-1234].", "Read [the plan](https://example.com/plan).", "[x] Paid\n[ ] Sent",
                     "He said it was \"definate\" [sic].", "Sources: [1] and [2].", "Open /users/{id} in the page."):
            self.assertIsNone(self.ask(args=email(body=body)), body)
        for body in ("See [insert link](https://example.com).", "Pay [amount] by Friday.", "[X] dollars"):
            self.assertTrue(self.ask(args=email(body=body)), body)

    def test_a_mailing_is_judged_by_the_same_words(self):
        # As services/email_batches.py asks for each message when it goes: no in_reply_to.
        args = {"to": "pat@example.com", "cc": "", "subject": "[Project X] update", "body": "Hello Pat.", "from_account": "me@mine.com"}
        self.assertIsNone(self.ask(args=args))
        self.assertTrue(self.ask(args={**args, "subject": "[Project X] update for [Client]"}))
        self.assertTrue(self.ask(args={**args, "body": "Hello {first_name}."}))

    def test_a_very_long_text_is_read_quickly(self):
        import time
        for body in ("<blockquote" * 4000, "[" * 45000, "On 1 " * 9000, "{a" * 20000, "> x\n" * 12000):
            start = time.perf_counter()
            self.ask(args=email(body=body))
            self.assertLess(time.perf_counter() - start, 3, body[:12])


class DraftMeansDraft(Base):
    def setUp(self):
        super().setUp()
        settings.update_settings(host_features={"draft_means_draft": True})

    def with_chat(self, *texts):
        messages = [{"role": "user", "content": t} for t in texts]
        return patch.object(send_rules, "_owner_messages", lambda sid: [m["content"] for m in messages])

    def test_a_draft_request_blocks_every_send_until_send_or_approve(self):
        for tool, args in (("send_email", email(to="me@mine.com")), ("mac_messages_send", {"chat": "c", "text": "x"}),
                           ("mcp__g__reply", {"to": "a@b.com", "body": "x"})):
            with self.with_chat("Draft a reply to Pat"):
                self.assertIn("draft", run(send_rules.refusal("chat:s1", tool, args, now=NOON)) or "", tool)
            with self.with_chat("Draft a reply to Pat", "ok, send it"):
                self.assertNotIn("draft or for review", run(send_rules.refusal("chat:s1", tool, args, now=NOON)) or "")
            with self.with_chat("Draft a reply to Pat", "looks good, approve"):
                self.assertNotIn("draft or for review", run(send_rules.refusal("chat:s1", tool, args, now=NOON)) or "")

    def test_for_review_and_dont_send(self):
        with self.with_chat("Write it up for review"):
            self.assertTrue(run(send_rules.refusal("chat:s1", "send_email", email(), now=NOON)))
        with self.with_chat("Write it but don't send it"):
            self.assertTrue(run(send_rules.refusal("chat:s1", "send_email", email(), now=NOON)))

    def test_saving_a_draft_is_not_blocked(self):
        with self.with_chat("Draft a reply"):
            self.assertIsNone(run(send_rules.refusal("chat:s1", "draft_email", email(), now=NOON)))

    def test_no_draft_word_no_hold(self):
        with self.with_chat("Email Pat the notes"):
            self.assertIsNone(run(send_rules.refusal("chat:s1", "send_email", email(), now=NOON)))


class DeleteAfterSend(Base):
    def setUp(self):
        super().setUp()
        settings.update_settings(host_features={"delete_after_send_guard": True})

    def test_delete_draft_waits_for_the_sent_id_read_back(self):
        self.assertIsNone(self.ask("mcp__g__delete_draft", {"id": "d1"}), "nothing sent yet")
        self.allow()
        send_rules.note_result("none", "send_email", email(), "Sent from me to pat: Notes (Gmail message 18c0ffee12ab)")
        self.assertIn("read back", self.ask("mcp__g__delete_draft", {"id": "d1"}))
        self.assertIn("read back", self.ask("mcp__g__trash_message", {"id": "m1"}))
        send_rules.note_result("none", "mcp__g__get_message", {"id": "x"}, '{"id": "18c0ffee12ab", "labels": ["SENT"]}')
        self.assertIsNone(self.ask("mcp__g__delete_draft", {"id": "d1"}))

    def test_a_send_with_no_id_is_never_proven(self):
        self.allow()
        send_rules.note_result("none", "send_email", email(), "Sent from me to pat")
        send_rules.note_result("none", "mcp__g__get_message", {}, "anything")
        self.assertIn("read back", self.ask("mcp__g__delete_draft", {"id": "d1"}))


class Gate(Base):
    """Through core/permissions.decide: a refusal never reaches a card, and Full cannot lift it."""
    def test_decide_refuses_without_asking(self):
        from core import permissions
        settings.update_settings(host_features={"send_daily_limits": True})
        send_rules.save_settings({"per_person": 0}, user="t")
        got = run(permissions.decide(surface="none", tool="send_email", arguments=email(), timeout=1))
        self.assertEqual(got.behavior, "deny")
        self.assertIn("daily limit", got.reason)


if __name__ == "__main__":
    unittest.main()
