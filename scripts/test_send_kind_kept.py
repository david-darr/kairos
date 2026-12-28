"""Nothing that the send rules held before is let through now: today's rule (core/send_rules.py send_kind) against the one of before
2026-12-26 (fixtures/send_kind_before.py, frozen), over a table of a connector's calls: every name with every set of fields, in apps of
several names, with app and tool apart and as one name. Let go are only the text tools named in FREED, and only where the call names
nobody. Nothing is sent and no model is called.
Run: python scripts/test_send_kind_kept.py
"""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-sendkind-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path[:0] = [str(Path(__file__).resolve().parents[1]), str(Path(__file__).resolve().parent / "fixtures")]

import send_kind_before as before  # noqa: E402
from core import bot_policy, bot_tool_catalog, integrations, send_rules  # noqa: E402

# Text is what these work on. They go free where the call names nobody.
FREED = """text_to_speech textToSpeech text_to_image text_to_video text_to_voice text_to_sound_effects text_to_dialogue text_to_sql
 text_summary text_classification text_generation text_embeddings extract_text extract_text_from_image extract_pdf_text
 translate_text generate_text generate_alt_text summarize_text convert_text_to_speech convert_text detect_text replace_text rewrite_text
 analyze_text render_text speech_to_text image_to_text extract_text_from_message type_text add_text insert_text set_text
 update_text_layer create_text_layer create_text_box create_text write_text create_text_node add_text_element export_text delete_text""".split()
# Tidying: held before for the word "message", so ten mails in a row could not be cleared. That was a fault, and the frozen rule has it
# too, so these are left out of the comparison unless the call names a number (test_send_kind_free.py has the rest).
TIDIED = "delete_message pin_message delete_file delete_sms delete_text_message archive_sms mark_sms_read label_text_message".split()
# A message to a person by its name, or by a word for one: stays held whoever is named.
MESSAGES = """send_sms send_text text_contact sendText send_text_message reply_text text text_customer text_back text_message text_blast
 text_reminder text_to_customer text_to_subscribers text_to_pay quick_text new_text respond_to_text generate_and_text_contact
 sendWhatsApp generate_text_message extract_text_and_send send_text_to_speech text_to_speech_dial text_to_speech_voicemail text_to_speech_dialer
 text_to_speech_to_phone text_to_audio_customer text_to_audio_blast text_file_to_customer text_summary_to_team generate_text_outreach
 generate_text_followup generate_text_for_customer generate_and_deliver_text translate_text_and_deliver translate_text_for_customer
 generate_text_everyone type_text_in_chat insert_text_into_chat type_text_and_submit update_customer_by_text generate_text_response
 generate_text_action send_message reply_message post_message forward_message message_user send_email reply_email share_file invite_user
 text_to_sms text_to_whatsapp text_to_telegram text_to_anything create_message generate_message update_message
 create_message_template create_text_note create_text_channel verify_sms_code send_whatsapp send_draft publish_post""".split()
# Held by one of the two ways only, or by neither, before.
CALLS = """make_call create_call start_call place_call phone_call voicemail_drop leave_voicemail dial ring_customer notify_customer call_contact
 schedule_text schedule_message create_whatsapp_message summarize_and_text summarize_then_text whatsapp_customer chat_with_customer
 page_oncall enviar_mensaje enviar_texto enviar_mensagem nachricht_senden envoyer_message llamar_cliente""".split()
OTHER = """list_calls trace_call get_call end_call call_function call_api make_api_call eth_call create_call_note add_note_to_call list_messages
 get_message search_messages get_text_messages create_contact update_customer create_draft_message draft_text chat
 list_chats create_chat page_view create_page ping get_share_link run_query create_event""".split()

PHONE = "+15550100199"
NOBODY = [{}, {"text": "hi"}, {"text": f"Call me at {PHONE} or pat@example.com"}, {"text": "hi", "voice_id": "v1", "speed": 1.1, "to": ""},
          {"input": "hi", "language": "en", "to_format": "mp3", "include_contacts": True, "send": False}, {"text": "hi", "seed": 4242424242},
          {"text": "hi", "created_at": "2026-12-26T10:00:00+01:00", "channels": 2, "settings": {"style": 0.4}},
          {"text": "hi", "image_url": "https://example.com/a/b.png", "output_path": "C:/films/a.mp3"}]
SOMEBODY = [{"text": "hi", **who} for who in (
    *({field: PHONE} for field in ("to", "phone", "phone_number", "mobile", "customer_number", "msisdn", "cell", "tel", "destination",
                                   "target", "customer", "telefon", "telefono", "teléfono", "an", "para", "numero", "número", "nummer",
                                   "电话", "телефон", "anything")),
    {"to": "5550100199"}, {"customer_number": "5550100199"}, {"anything": "5550100199"}, {"to": "Sam"}, {"contact": "Sam"},
    *({field: "c1"} for field in ("customer_id", "lead_id", "patient", "member", "conversation_id", "chat_id", "audience", "who", "cc",
                                  "client", "user_id", "channel", "group", "list_id", "contact_id", "recipient", "destinatario",
                                  "empfänger", "destinataire", "segment", "webhook")),
    {"contact_id": "c1", "draft": True, "send": True}, {"contact_id": "c1", "status": "draft", "action": "send"}, {"contact_id": "c1", "delete_draft": True},
    {"payload": f'{{"to": "{PHONE}"}}'}, {"payload": '{"recipient": "Sam"}'}, {"input": '{"contact": "Sam"}'}, {"args": f"to={PHONE}"},
    {"args": ["--to", PHONE]}, {"fields": [{"name": "to", "value": PHONE}]}, {"fields": [{"name": "recipient", "value": "Sam"}]},
    {"uri": f"tel:{PHONE}"}, {"uri": "sms:5550100199"}, {"url": "https://wa.me/15550100199"}, {"note": "mailto:pat@example.com"},
    {"anything": "pat@example.com"}, {"options": {"deep": [{"to": PHONE}]}}, {"customer": {"name": "Sam"}},
    {"action": "send"}, {"action": "send_sms"}, {"mode": "call"}, {"operation": "deliver"}, {"then": "send"}, {"then": ["notify"]},
    {"send": True}, {"call": True}, {"deliver": "now"}, {"message": {"to": PHONE}})]
APPS = ("m", "set reminders", "format", "simplify", "Text to speech", "Twilio", "Search files", "Message center", "SendGrid")
RANK = {None: 0, before.CONNECTOR: 1, before.EMAIL: 2, before.TEXT: 3}


def both(app, name):
    yield f"mcp__{app.replace(' ', '_')}__{name}", (app, name)
    yield f"mcp__{app.replace(' ', '_')}__{name}", None


class Kept(unittest.TestCase):
    def setUp(self):
        for item in (patch.object(integrations, "_load", lambda: {}),):
            item.start()
            self.addCleanup(item.stop)

    def test_nothing_held_before_is_let_through(self):
        let_go, loose, seen = set(), [], 0
        for name in FREED + MESSAGES + CALLS + OTHER:
            for app in APPS:
                for args in NOBODY + SOMEBODY:
                    for tool, mcp in both(app, name):
                        seen += 1
                        then, now = before.send_kind(tool, args, mcp), send_rules.send_kind(tool, args, mcp)
                        if RANK[now] < RANK[then]:
                            if name in FREED and args in NOBODY:
                                let_go.add(name)
                            else:
                                loose.append((tool, bool(mcp), args, then, now))
        for name in TIDIED:
            for app in APPS:
                for args in SOMEBODY[:22]:
                    for tool, mcp in both(app, name):
                        if RANK[send_rules.send_kind(tool, args, mcp)] < RANK[before.send_kind(tool, args, mcp)]:
                            loose.append((tool, bool(mcp), args, "tidied"))
        self.assertEqual(loose[:20], [], f"{len(loose)} of {seen}")
        self.assertEqual(sorted(set(FREED) - let_go), [], "named as freed, and held as before")

    def test_a_text_tool_that_names_nobody_is_no_message(self):
        for name in FREED:
            for app in ("m", "Text to speech", "set reminders"):
                for args in NOBODY:
                    for tool, mcp in both(app, name):
                        with self.subTest(tool, args=args, apart=bool(mcp)):
                            self.assertNotEqual(send_rules.send_kind(tool, args, mcp), send_rules.TEXT)
                            if name != "extract_text_from_message":
                                self.assertIsNone(send_rules.send_kind(tool, args, mcp))

    def test_an_app_for_texting_frees_nothing(self):
        for app in ("Twilio", "SMS sender", "my WhatsApp", "iMessage"):
            for tool, mcp in both(app, "generate_text"):
                self.assertEqual(send_rules.send_kind(tool, {"text": "hi"}, mcp), send_rules.TEXT)

    def test_the_answer_is_the_same_both_ways(self):
        """The gate gets app and tool apart, or one name for both; whatever the server says of the tool."""
        for said in (None, "read", "write"):
            with patch.object(bot_tool_catalog, "declared_effect", lambda server, tool: said):
                for name in FREED + MESSAGES + CALLS + OTHER:
                    for app in APPS if said is None else ("m",):
                        for args in NOBODY[:2] + SOMEBODY:
                            one, other = (send_rules.send_kind(tool, args, mcp) for tool, mcp in both(app, name))
                            if one != other:
                                self.fail(f"{app}: {name} {args}, told {said}: apart {one}, as one name {other}")

    def test_the_app_is_named_by_its_id(self):
        rows = {"i-1": {"id": "i-1", "kind": "mcp_server", "name": "Message center"}}
        with patch.object(integrations, "_load", lambda: rows):
            self.assertEqual(send_rules.send_kind("x", {"contact_id": "c1"}, ("i-1", "run")),
                             send_rules.send_kind("mcp__Message_center__run", {"contact_id": "c1"}))

    def test_calls_and_messages_to_a_number_are_held(self):
        for name in CALLS:
            for args in ({"to": PHONE, "body": "hi"}, {"phone_number": PHONE}, {"customer_number": PHONE}, {"to": "5550100199"}):
                for tool, mcp in both("m", name):
                    with self.subTest(name, args=args, apart=bool(mcp)):
                        self.assertEqual(send_rules.send_kind(tool, args, mcp), send_rules.TEXT)

    def test_the_rest_is_held_no_more_than_one_of_the_two_ways_was(self):
        for name in OTHER + TIDIED:
            for args in NOBODY + SOMEBODY:
                then = [before.send_kind(tool, args, mcp) for tool, mcp in both("m", name)]
                for tool, mcp in both("m", name):
                    if not any(then):
                        with self.subTest(name, args=args, apart=bool(mcp)):
                            self.assertIsNone(send_rules.send_kind(tool, args, mcp))

    def test_a_tool_of_kairos_itself_is_judged_as_before(self):
        from core import tool_registry
        for name in tool_registry._REGISTRY:
            for tool in (name, f"mcp__hive_mind__{name}"):
                for args in ({"text": "hi"}, {"to": PHONE, "text": "hi"}, {"contact_id": "c1"}, {"action": "send"}):
                    self.assertEqual(send_rules.send_kind(tool, args), before.send_kind(tool, args), (tool, args))
        self.assertTrue(bot_policy.SEND_TOKENS)


if __name__ == "__main__":
    unittest.main()
