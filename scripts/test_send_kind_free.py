"""The other side of what counts as a send (core/send_rules.py): work that sends no text, call or email is not held as one. A table of
harmless names of connectors' tools, each with several sets of fields, a phone number inside a sentence among them: at night, at noon,
many in a row and then an email, tidying in the turn that sent. Beside it the calls that stay held. test_send_kind_kept.py holds the
stricter side over a wider table. Nothing is sent and no model is called.
Run: python scripts/test_send_kind_free.py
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

_DATA = tempfile.TemporaryDirectory(prefix="kairos-sendfree-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path[:0] = [str(Path(__file__).resolve().parents[1]), str(Path(__file__).resolve().parent / "fixtures")]

import send_kind_before as before  # noqa: E402
from core import integrations, safety_controls, send_rules, settings  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()

NOON = datetime(2026, 12, 21, 12, 0).timestamp()
NIGHT = datetime(2026, 12, 21, 23, 30).timestamp()
PHONE = "+1 555 010 0199"
ASKED = f"Questions? Call me at {PHONE} before Friday."
MAIL = "pat@example.com"

SHARES = """share_file share_folder share_document share_doc share_link share_page share_calendar share_drive share_album share_note share_board
 share_dashboard share_report share_playlist share_sheet file_share create_share create_share_link invite_user invite_guest invite_member
 invite_people invite_attendee invite_team_member invite_to_workspace invite_to_channel invite_to_board invite_collaborator user_invite
 create_invite create_invitation shareFile inviteUser shareFolder inviteMember""".split()
PUBLISHES = """publish_page publish_site publish_article publish_draft_page publish_video publish_event publish_form publish_release publish_package
 publish_workflow publish_dashboard publish_theme publish_changes publish_content publish_product publish_listing publishPage unpublish_page""".split()
POSTS = """publish_post create_post post_comment post_update post_review post_status schedule_post reply_to_comment reply_comment post_article
 forward_ticket notify_channel post_to_channel announce_release""".split()
TIDIES = """delete_message trash_message archive_message label_message mark_message_spam mark_message_read move_message pin_message star_message
 snooze_message flag_message unpin_message unlabel_message untrash_message unarchive_message restore_message trash_thread archive_thread
 label_thread mark_thread_spam move_thread delete_thread delete_email trash_email archive_email label_email move_email star_email mark_email_read
 delete_messages archive_messages label_messages move_messages mark_messages_read trashMessage labelMessage
 delete_sms delete_text_message delete_text_messages trash_text_message archive_sms mark_sms_read label_text_message""".split()
DRAFTS = """create_draft update_draft save_draft draft_email draft_reply draft_message draft_text create_draft_email create_email_draft
 create_draft_message delete_draft list_drafts""".split()
CANVAS = """create_text write_text create_text_node add_text_element export_text delete_text delete_text_layer edit_text remove_text add_text_block
 create_text_block create_text_element update_text_node set_text_style create_text_field add_text_frame create_text_layer create_text_box
 resize_text_box format_text extract_text translate_text text_to_speech text_to_image""".split()
WORK = """create_task update_task complete_task assign_task create_issue update_issue close_issue add_comment create_comment update_comment
 create_event update_event delete_event create_calendar_event add_attachment create_ticket update_ticket create_page update_page append_block
 update_row add_row append_row update_cell write_range create_sheet create_table insert_rows create_contact update_contact add_contact
 create_lead update_deal create_company add_tag remove_tag create_project create_folder upload_file rename_file copy_file move_file delete_file
 create_reminder set_reminder create_form create_note update_note create_card move_card add_checklist create_channel archive_channel
 create_template update_template create_campaign create_list add_reaction create_invoice update_invoice create_order create_product update_listing
 create_booking update_booking set_location create_place create_page_view log_call create_call_note create_call_log""".split()
READS = """get_message list_messages search_messages read_thread get_email search_email list_calls get_call get_share_link list_shares
 list_invites get_contact search_contacts""".split()
HARMLESS = SHARES + PUBLISHES + POSTS + TIDIES + DRAFTS + CANVAS + WORK + READS
GOES_OUT = [{"draft": True, "send": True}, {"status": "draft", "action": "send"}, {"send_draft": True}, {"from_draft": True}, {"delete_draft": True},
            {"discard_draft": True}, {"previous_status": "draft"}]
# Sentences and places with a number in them, in the fields such tools have for words.
PLAIN = [{}, {"id": "a1"}, {"title": "Spring plan", "description": "The plan for spring."}]
IN_WORDS = [{"title": "Spring plan", field: ASKED} for field in ("description", "location", "comment", "notes", "summary", "context", "details")] + [
    {"id": "a1", "location": f"Cafe Luna, {PHONE}"}, {"blocks": [{"type": "paragraph", "paragraph": ASKED}]}, {"properties": {"Info": ASKED}},
    {"values": [["Luna", f"Desk {PHONE}, ask for the back room"]]}, {"url": "https://example.com/a", "description": f"Tel: {PHONE}, Mon to Fri"}]


class Base(unittest.TestCase):
    def setUp(self):
        settings.update_settings(host_features={name: True for name in send_rules.FLAGS})
        folder = os.path.dirname(send_rules._settings_path())
        for name in (send_rules.SETTINGS_FILE, send_rules.COUNTS_FILE, "send_ledger.json", "safety_controls.json"):
            if os.path.exists(os.path.join(folder, name)):
                os.remove(os.path.join(folder, name))
        send_rules._turn_sends.clear()
        safety_controls._cache.clear()
        item = patch.object(integrations, "_load", lambda: {})
        item.start()
        self.addCleanup(item.stop)
        self.addCleanup(lambda: settings.update_settings(host_features={}))
        self.loop = asyncio.new_event_loop()
        self.addCleanup(self.loop.close)

    def ask(self, name, args, now=NOON, apart=True, app="m", **kw):
        """Why the call may not go. `apart`: the gate gets the app and the tool, or one name for both."""
        return self.loop.run_until_complete(send_rules.refusal("none", f"mcp__{app}__{name}", args, now=now, mcp=(app, name) if apart else None, **kw))

    def go(self, name, args, now=NOON, **kw):
        held = self.ask(name, args, now, **kw)
        return held or send_rules.after_allow("none", f"mcp__m__{name}", args, now=now, mcp=("m", name), **kw)

    def none_of(self, wrong):
        self.assertEqual(wrong[:15], [], f"{len(wrong)} in all")


class Free(Base):
    def test_the_table_is_as_wide_as_it_says(self):
        self.assertGreaterEqual(len(set(HARMLESS)), 179)

    def test_no_hour_holds_them(self):
        """Also with a phone number written in a sentence: that is nobody's address. A tool that works on text is left out of that: a number
        in a field of its own may be where the text goes, so in doubt it stays held."""
        wrong = []
        for name in HARMLESS:
            for args in PLAIN + ([] if name in CANVAS else IN_WORDS):
                for now in (NIGHT, NOON):
                    for apart in (True, False):
                        held = self.ask(name, args, now, apart)
                        if held:
                            wrong.append((name, args, apart, now == NIGHT, held[:80]))
        self.none_of(wrong)

    def test_a_number_in_a_sentence_is_not_who_gets_it(self):
        """At Full a turn that read outside content asks about a stranger: the number in a place or a comment is none."""
        self.none_of([(name, args) for name in HARMLESS for args in IN_WORDS for mcp in (("m", name), None)
                      if send_rules.recipients(f"mcp__m__{name}", args, None, mcp)[1] != before._recipients(args)[1]])
        # A number as the place of an entry or in a cell is no recipient either.
        self.none_of([(name, args) for name in SHARES + PUBLISHES + POSTS + WORK for args in ({"location": PHONE}, {"values": [["Luna", PHONE]]})
                      if send_rules.recipients(f"mcp__m__{name}", args)[1]])

    def test_shares_and_invitations_to_someone_at_night(self):
        wrong = []
        for name in SHARES + PUBLISHES:
            for who in ({"email": MAIL}, {"emails": [MAIL]}, {"to": MAIL}, {"user_id": "u1"}, {"channel": "C1"}, {"attendees": [MAIL]}):
                for args in ({"id": "a1", **who}, {"id": "a1", "message": ASKED, "description": ASKED, **who}):
                    if self.ask(name, args, NIGHT) or send_rules.send_kind(f"mcp__m__{name}", args) not in (None, send_rules.CONNECTOR):
                        wrong.append((name, args))
        self.none_of(wrong)

    def test_they_use_up_no_limit_and_none_stops_them(self):
        """Many in a row, more than either limit, and then an email still goes."""
        send_rules.save_settings({"per_person": 2, "per_bot": 3}, user="t")
        wrong = []
        for name in SHARES + PUBLISHES + POSTS + TIDIES + DRAFTS + CANVAS + WORK:
            if os.path.exists(send_rules._counts_path(None)):
                os.remove(send_rules._counts_path(None))
            send_rules._turn_sends.clear()
            who = {"email": MAIL} if name in SHARES else {}
            for at in range(5):
                held = self.go(name, {"id": f"a{at}", "title": f"{at}", **({} if name in CANVAS else {"description": ASKED}), **who}, NOON + at, agent_id="b")
                if held:
                    wrong.append((name, at, held[:90]))
                    break
            held = self.ask("send_email", {"to": MAIL, "subject": "Hi", "body": "Thanks for today."}, NOON + 9, agent_id="b")
            if held:
                wrong.append((name, "the email after", held[:90]))
        self.none_of(wrong)

    def test_thirty_in_a_row_with_the_limits_everyone_starts_with(self):
        for name in ("share_file", "invite_guest", "publish_page", "notify_channel", "label_message"):
            who = {"email": MAIL} if name in SHARES else {}
            for at in range(30):
                self.assertIsNone(self.go(name, {"id": f"a{at}", **who}, NOON + at, agent_id="b"), (name, at))
        self.assertIsNone(self.ask("send_email", {"to": MAIL, "subject": "Hi", "body": "Thanks for today."}, NOON + 99, agent_id="b"))

    def test_a_share_of_kairos_itself_uses_up_no_limit(self):
        send_rules.save_settings({"per_person": 1, "per_bot": 1}, user="t")
        for at, name in enumerate(("google_drive_share", "google_calendar_invite") * 2):
            args = {"action": "share", "email": MAIL, "id": f"a{at}"}
            self.assertIsNone(self.loop.run_until_complete(send_rules.refusal("none", name, args, now=NOON + at)))
            self.assertIsNone(send_rules.after_allow("none", name, args, now=NOON + at))
        self.assertIsNone(self.ask("send_email", {"to": MAIL, "subject": "Hi", "body": "Thanks."}, NOON + 9))

    def test_tidying_a_mailbox_goes_on(self):
        """Ten in one turn, by a bot held to a list too."""
        send_rules.save_settings({"only_these": {"b": {"on": True, "people": ["ann@example.com"]}}}, user="t")
        wrong = []
        for name in TIDIES:
            send_rules._turn_sends.clear()
            for at in range(10):
                for args in ({"id": f"m{at}"}, {"message_id": f"m{at}", "user_id": "me", "label_ids": ["L1"]}, {"channel": "C1", "ts": f"1.{at}"}):
                    held = self.go(name, args, NOON + at, agent_id="b")
                    if held:
                        wrong.append((name, args, held[:90]))
        self.none_of(wrong)

    def test_a_meeting_is_no_call(self):
        for name in ("schedule_call", "book_call"):
            for args in ({"attendees": [MAIL], "location": f"Cafe Luna, {PHONE}"}, {"guest_email": MAIL, "location": f"Cafe Luna, {PHONE}"}):
                for apart in (True, False):
                    self.assertIsNone(self.ask(name, args, NIGHT, apart), (name, args))

    def test_a_draft_without_the_word(self):
        for name, args in (("write_email", {"subject": "Hi", "body": "Hello"}), ("compose_email", {"body": "Hello"}), ("create_email", {"body": "Hello"}),
                           ("create_message", {"to": MAIL, "body": "Hello", "draft": True}), ("write_message", {"channel": "C1", "body": "Hi", "draft": True}),
                           ("create_email", {"to": MAIL, "body": "Hello", "draft": True})):
            for tool, mcp in ((f"mcp__m__{name}", ("m", name)), (f"mcp__m__{name}", None)):
                self.assertIsNone(send_rules.send_kind(tool, args, mcp), (name, args, mcp))


class Held(Base):
    """The calls beside them that do reach someone."""

    def texts(self, rows):
        self.none_of([(name, args, apart) for name, args in rows for apart in (True, False)
                      if "no texts or calls" not in (self.ask(name, args, NIGHT, apart) or "")])

    def test_a_number_that_is_the_whole_value(self):
        self.texts([(name, args) for name in ("make_call", "send_message", "send_text", "schedule_text", "message_user", "create_message") for args in (
            {"anything": PHONE}, {"args": "to=+15550100199 body=hi"}, {"args": ["--to", "+15550100199"]}, {"args": "--to +15550100199 --body hi"},
            {"uri": "tel:+15550100199"}, {"url": "https://wa.me/15550100199?text=hi,there"}, {"payload": '{"to": "+15550100199"}'},
            {"to": PHONE}, {"note": "+15550100199, +15550100198"})])

    def test_names_that_do_both(self):
        self.texts([(name, args) for args in ({"to": PHONE}, {"phone": PHONE}, {"anything": PHONE}) for name in (
            "share_by_text", "invite_by_sms", "share_via_whatsapp", "delete_and_text_customer", "archive_and_call_contact", "label_and_text_customer")])
        self.texts([(name, {field: PHONE}) for name in ("notify_customer", "invite_user", "share_file", "send_invite", "dm_user", "forward_ticket")
                    for field in ("customer", "contact", "numero", "número", "who", "an", "recipient", "\u7535\u8bdd")])
        self.texts([(name, args) for name in ("notify_customer", "share_file") for args in (
            {"fields": [{"name": "to", "value": PHONE}]}, {"args": "to=+15550100199"}, {"args": "--to +15550100199"})])
        self.texts([("invite_user", {"phone": PHONE}), ("share_file", {"to": PHONE}), ("schedule_call", {"phone": PHONE, "email": MAIL}),
                    ("schedule_call", {"contact_id": "c1"}), ("create_message", {"to": PHONE, "draft": True}), ("delete_message", {"to": PHONE}),
                    ("send_message", {"to": PHONE, "draft": True})])
        self.texts([(name, {"to": PHONE}) for name in ("delete_sms", "delete_text_message", "archive_sms", "mark_sms_read", "label_text_message")])

    def test_the_word_draft_beside_a_message_that_goes_out(self):
        """Only a field that says the message itself is a draft counts, and none that says it goes out may stand beside it."""
        for name in ("create_whatsapp_message", "schedule_whatsapp_message", "create_sms"):
            for mcp in (("m", name), None):
                for args in GOES_OUT:
                    self.assertEqual(send_rules.send_kind(f"mcp__m__{name}", {"contact_id": "c1", "body": "hi", **args}, mcp), send_rules.TEXT, (name, args))
        for mcp in (("m", "create_message"), None):
            for args in GOES_OUT:
                self.assertEqual(send_rules.send_kind("mcp__m__create_message", {"to": MAIL, "body": "hi", **args}, mcp), send_rules.EMAIL, args)
            for args in ({"draft": True}, {"is_draft": True}, {"save_as_draft": True}, {"status": "draft"}, {"draft": True, "send": False}):
                self.assertIsNone(send_rules.send_kind("mcp__m__create_message", {"to": MAIL, "body": "hi", **args}, mcp), args)

    def test_a_text_tool_told_to_text_someone(self):
        self.texts([("translate_text", {"text": "hi", "then": "text it to Sam"}), ("extract_text", {"text": "hi", "next": ["text Sam"]}),
                    ("create_text", {"text": "hi", "to": PHONE}), ("write_text", {"text": "hi", "contact": "Sam"}),
                    *(("text_to_speech", {"text": "hi", field: "Sam"}) for field in ("whom", "receiver", "addressee", "dest", "friend", "employee", "email"))])

    def test_still_a_send(self):
        for name, args in (("delete_and_reply", {"id": "m1"}), ("archive_and_notify", {"id": "m1"}), ("label_and_forward_message", {"id": "m1"}),
                           ("mark_message", {"id": "m1", "reply": True}), ("move_message", {"id": "m1", "action": "forward"}),
                           ("send_message", {"channel": "C1", "text": "hi"}), ("share_file", {"email": MAIL}), ("publish_page", {"id": "a1"}),
                           ("create_message", {"user_id": "u1", "text": "hi", "private": True}), ("write_message", {"to": MAIL, "private": True})):
            for mcp in (("m", name), None):
                self.assertIsNotNone(send_rules.send_kind(f"mcp__m__{name}", args, mcp), (name, args, mcp))
        for name in ("create_email", "write_email", "compose_email", "send_email", "send_message", "send_invite", "share_by_email", "share_and_notify"):
            for mcp in (("m", name), None):
                self.assertEqual(send_rules.send_kind(f"mcp__m__{name}", {"to": MAIL, "body": "hi"}, mcp), send_rules.EMAIL, (name, mcp))

    def test_a_bots_list_holds_a_share(self):
        send_rules.save_settings({"only_these": {"b": {"on": True, "people": ["ann@example.com"]}}}, user="t")
        for name in SHARES:
            for apart in (True, False):
                if send_rules.send_kind(f"mcp__m__{name}", {"email": MAIL}):
                    self.assertIn("not on it", self.ask(name, {"email": MAIL}, apart=apart, agent_id="b") or "", name)
                    self.assertIsNone(self.ask(name, {"email": "ann@example.com"}, apart=apart, agent_id="b"), name)
        self.assertIn("not on it", self.ask("share_file", {"email": MAIL}, agent_id="b") or "")

    def test_the_limits_still_count_emails_and_texts(self):
        send_rules.save_settings({"per_person": 2, "per_bot": 3}, user="t")
        for at in range(2):
            self.assertIsNone(self.go("send_email", {"to": MAIL, "subject": "Hi", "body": f"Thanks {at}."}, NOON + at))
        self.assertIn("daily limit", self.ask("send_email", {"to": MAIL, "subject": "Hi", "body": "Thanks 3."}, NOON + 5) or "")
        self.assertIsNone(self.ask("share_file", {"email": MAIL, "id": "a"}, NOON + 5))
        self.assertIsNone(self.go("send_sms", {"to": PHONE, "body": "hi"}, NOON + 6))
        self.assertIn("daily limit", self.ask("send_sms", {"to": "+15550100177", "body": "hi"}, NOON + 7) or "")


if __name__ == "__main__":
    started = time.time()
    unittest.main()
