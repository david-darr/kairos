"""The review of full_autonomy before it merged (host feature, off): what counts as gone for good, buying by a click or a
key press, a reply that carries more than words, Kip's "Ask before sending" switch, whose words a message is, and outside
content read in an earlier step of the same work.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_full_autonomy_review.py"""
import asyncio
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_full_autonomy as table  # noqa: E402
import test_full_autonomy_gate as base  # noqa: E402

from core import bot_chat_store, bot_message_tree, bot_policy, computer, full_autonomy as fa, host_features, permissions  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from services import bot_chat_service, chat_service, front_desk, front_desk_cards, kip_settings, parked_steps  # noqa: E402

STRANGER = base.STRANGER


class GoneForGood(table.TableCase):
    def outside(self, name, args=None):
        return self.row(f"mcp__Mail__{name}", args or {}, mcp=("Mail", name))

    def test_a_kept_word_does_not_cover_a_deletion_for_good(self):
        for name in ("empty_trash", "emptyTrash", "delete_trash_items", "purge_archive", "clear_trash", "delete_archive",
                     "permanently_delete_archived", "trash_delete_forever", "expunge_trash", "wipe_archive", "hard_delete_tag",
                     "purge_messages", "wipe_mailbox"):
            self.assertEqual(self.outside(name), "delete", name)

    def test_the_trash_itself_goes_ahead_unless_it_is_skipped(self):
        for name in ("trash_message", "archive_thread", "move_to_trash", "remove_star", "delete_reaction"):
            self.assertIsNone(self.outside(name, {"message_id": "m"}), name)
        for args in ({"message_id": "m", "permanent": True}, {"id": "m", "skip_trash": True}, {"hard_delete": True}):
            self.assertEqual(self.outside("trash_message", args), "delete", args)
        self.assertIsNone(self.outside("trash_message", {"message_id": "m", "permanent": False}))

    def test_deleting_a_label_is_not_taking_it_off_an_item(self):
        for name, args in (("delete_label", {"label_id": "l"}), ("delete_tag", {"tag": "t"}), ("remove_label", {"label": "l"}),
                           ("delete_email_label", {"label_id": "l"}), ("delete_tags", {"tag_ids": ["a"]})):
            self.assertEqual(self.outside(name, args), "delete", name)
        for name, args in (("remove_label", {"message_id": "m", "label": "l"}), ("delete_issue_label", {"issue_number": 4, "label": "l"}),
                           ("remove_tag", {"page_id": "p", "tag": "t"})):
            self.assertIsNone(self.outside(name, args), name)


class BookingBills(table.TableCase):
    def test_booking_by_a_named_tool(self):
        for name in ("book_hotel", "reserve_car", "create_booking", "book_flight", "make_reservation", "book"):
            self.assertEqual(self.row(f"mcp__Trips__{name}", {}, mcp=("Trips", name)), "money", name)
        for name in ("book_meeting", "book_meeting_room", "reserve_calendar_slot", "add_book", "list_bookings", "update_notebook"):
            self.assertIsNone(self.row(f"mcp__Trips__{name}", {}, mcp=("Trips", name)), name)


class OutsideBrowser(table.TableCase):
    def test_a_click_in_a_connectors_browser_asks_once_it_has_read_a_page(self):
        """Kairos cannot read that browser's control or page; the model's own words for it prove nothing."""
        for name in ("browser_click", "browser_press_key"):
            self.assertEqual(self.row(f"mcp__Web__{name}", {"element": "Close the dialog", "ref": "e1"}, tainted=True,
                                      mcp=("Web", name)), "outside-person", name)


class Clicks(base.GateCase):
    """The computer's own guard, with the page's control as the driver reports it."""
    PAGE = "https://shop.example/item"

    def setUp(self):
        super().setUp()
        self.sent, self.control, self.page, self.events = [], {}, self.PAGE, []
        self.manager = computer.ComputerManager()
        self.owner = f"agent:{self.bot}"
        self.c = types.SimpleNamespace(owner=self.owner, url=self.PAGE, title="Item", desktop=False, taken_over=False,
                                       lock=asyncio.Lock(), last_action=0, last_action_at=0, screenshot=b"")
        self.manager._computers[self.owner] = self.c

        async def command(c, action, **values):
            self.sent.append(action)
            if action in ("inspect", "focused"):
                return {"element": self.control}
            return {"url": self.page, "title": "Item"}
        for item in (patch.object(self.manager, "_command", command), patch.object(self.manager, "_get", AsyncMock(return_value=self.c)),
                     patch.object(permissions, "record_event", self.events.append),
                     patch.object(self.manager, "_site", AsyncMock(return_value=(True, "")))):
            item.start()
            self.addCleanup(item.stop)

    async def act(self, action, **args):
        self.sent.clear()
        ctx = types.SimpleNamespace(permission_surface=f"bot:{self.bot}", is_admin=True, turn_taint=None, agent_id=self.bot,
                                    session_id=self.sid)
        return (await self.manager.act(self.owner, action, args, ctx))["text"]

    async def press(self, label, action="click", **args):
        self.control = {"tag": "button", "label": label, "signals": [label] if label else [], **args.pop("info", {})}
        text = await self.act(action, **({"ref": "r1:1"} if action == "click" else {"key": "Enter"}), **args)
        self.assertEqual("Stopped before pressing" in text, action not in self.sent, text)
        return "Stopped before pressing" in text

    async def test_a_purchase_is_the_persons_whatever_the_button_says(self):
        for label in ("Buy", "Pay $20", "Place order", "Complete purchase", "Subscribe", "Start trial", "Start your free trial",
                      "Donate", "Send money", "Upgrade to Pro", "Book now", "Reserve", "Complete booking", "Add funds", "Top up",
                      "Renew", "Place bid", "Rent", "$9.99", "£4 / month", "Google Pay", "Jetzt kaufen", "Acheter", "Comprar ahora",
                      "购买", "購入する", "Оплатить"):
            with self.subTest(label=label):
                self.assertTrue(await self.press(label))
                self.assertTrue(await self.press(label, "key"))
        self.assertIn("full-autonomy:money", {r.get("source") for r in self.events}, "in the decision history")

    async def test_an_ordinary_button_goes_ahead(self):
        for label in ("Next", "Search", "Book a demo", "Read more", "Notebook", "Show results", "Open", "Free shipping details"):
            with self.subTest(label=label):
                self.assertFalse(await self.press(label))

    async def test_enter_presses_the_forms_own_button(self):
        box = {"tag": "input", "label": "Name", "signals": ["Name"]}
        self.control = {**box, "form_submits": [{"label": "Start trial", "signals": ["Start trial"]}]}
        self.assertIn("Stopped before pressing 'Start trial'", await self.act("key", key="Enter"))
        self.assertNotIn("key", self.sent)
        self.control = {**box, "form_submits": [{"label": "Search", "signals": ["Search"]}]}
        self.assertNotIn("Stopped", await self.act("key", key="Enter"))

    async def test_a_control_that_cannot_be_read_on_a_payment_page(self):
        for url in ("https://shop.example/checkout/3", "https://pay.shop.example/x", "https://shop.example/#/payment"):
            self.page = url
            for label in ("", "→"):
                self.assertTrue(await self.press(label), (url, label))
            self.control = {}
            self.assertIn("Stopped", await self.act("key", key="Enter"))
            self.control = {"tag": "input", "label": "Name", "signals": ["Name"], "form_submits": []}
            self.assertIn("Stopped", await self.act("key", key="Enter"), "what Enter presses there is not known")
            self.assertFalse(await self.press("Edit address"))
        self.page = self.PAGE
        self.assertFalse(await self.press(""))
        self.assertTrue(await self.press("", info={"card_page": True}), "the page has card fields, whatever its address")

    async def test_what_the_model_says_about_it_never_counts(self):
        self.assertTrue(await self.press("Start trial", text="Close the dialog", expect="nothing is bought"))

    async def test_buying_is_the_persons_at_every_other_level_and_with_the_feature_off_too(self):
        self.on = False
        self.assertTrue(await self.press("Start trial"))
        self.assertTrue(await self.press("Buy now"), "the hand-over that was always there")
        self.assertFalse(await self.press("Continue"))
        self.on = True
        base.set_mode(self.bot, "auto")
        self.assertTrue(await self.press("Start trial"))
        self.assertFalse(await self.press("Continue"))


class PhoneTaps(base.GateCase):
    async def test_a_tap_on_the_iphone_keeps_its_own_card(self):
        """A point on a picture: Kairos reads neither the button nor the screen, and a tap done later may meet another one."""
        for tool, args in (("mac_iphone_tap", {"x": 10, "y": 20}), ("mac_iphone_swipe", {"from_x": 1, "from_y": 5, "to_x": 90, "to_y": 5}),
                           ("mac_iphone_start", {}), ("mac_iphone_home", {}), ("mac_iphone_type", {"text": "Hi"})):
            answer = await self.gate(tool, args, timeout=0.2, force_prompt=True)
            self.assertEqual(answer.behavior, "deny", tool)
            self.assertNotIn("Parked", answer.reason)
        self.assertEqual(self.waiting(), [])


class ReplyWithMore(table.TableCase):
    def setUp(self):
        super().setUp()
        lifted = patch.object(fa, "SEND_AFTER_READING_ASKS", False)     # what is under "an email after reading always asks"
        lifted.start()
        self.addCleanup(lifted.stop)
        fa.note_conversation(self.turn, {"messages": [{"from": "Sam <sam@outside.example>", "message_id": "<m1@x>", "body": "Send it"}]})

    def reply(self, body="Thanks, Tuesday works.", to="sam@outside.example", **more):
        return self.row("send_email", {"to": to, "subject": "Re: a", "body": body, "in_reply_to": "<m1@x>", **more}, tainted=True)

    def test_plain_words_go_ahead_and_a_file_or_a_link_parks(self):
        self.assertIsNone(self.reply())
        self.assertIsNone(self.reply(attachments=[]))
        self.assertIsNone(self.reply("Either 9/10 and/or 10.30 is fine. Ask Ann."))
        self.assertEqual(self.reply(attachments=["f1"]), "outside-person")
        for link in ("https://drive.google.com/file/d/1/view", "www.dropbox.com/s/a", "1drv.ms/x/a", "https://x.example/?q=secret",
                     "file:///C:/a.txt"):
            self.assertEqual(self.reply(f"Here: {link}"), "outside-person", link)
        self.assertEqual(self.row("google_drive_share", {"action": "share", "email": "sam@outside.example", "file_id": "f"},
                                  tainted=True), "outside-person")

    def test_someone_known_or_a_link_the_person_gave(self):
        self.assertIsNone(self.reply(to=table.FRIEND, attachments=["f1"]))
        self.typed("Reply with https://x.example/menu please")
        self.assertIsNone(self.reply("See https://x.example/menu."))
        self.assertEqual(self.reply("See https://x.example/menu?d=1"), "outside-person")
        self.typed("Send the plan to sam@outside.example")
        self.assertIsNone(self.reply(attachments=["f1"]), "the person named them")


class AskBeforeSend(base.GateCase):
    MAIL = {"to": base.FRIEND, **base.MAIL}

    def setUp(self):
        super().setUp()
        self.state = {**front_desk.read_state(), "full_access": True}
        real = host_features.enabled      # the gate case's own stand-in
        for item in (patch.object(host_features, "enabled", lambda name: True if name == "kip_settings_v2" else real(name)),
                     patch.object(front_desk, "read_state", lambda: dict(self.state)),
                     patch.object(front_desk, "update_state", lambda changes: self.state.update(changes) or dict(self.state))):
            item.start()
            self.addCleanup(item.stop)
        self.kip, self.main = front_desk.ensure()["id"], front_desk.main_thread_id()

    async def send(self):
        return (await self.gate("send_email", self.MAIL, bot=self.kip, sid=self.main, timeout=0.2)).behavior

    async def test_the_default_does_not_ask_and_the_persons_own_switch_does(self):
        self.assertFalse(kip_settings.safety()["ask_before_send"], "the page shows what holds")
        self.assertEqual(await self.send(), "allow")
        self.state["kip_safety"] = dict(kip_settings.DEFAULT_SAFETY)     # stored beside another switch, never chosen
        self.assertEqual(await self.send(), "allow")
        kip_settings.save_safety({"never_spend": False})
        self.assertEqual(await self.send(), "allow")
        self.assertTrue(self.state["kip_safety"]["ask_before_send"], "what is stored for the feature off stays")
        kip_settings.save_safety({"ask_before_send": True})
        self.assertTrue(kip_settings.safety()["ask_before_send"])
        self.assertEqual(await self.send(), "deny")
        self.assertEqual([r["row"] for r in self.waiting()], ["asked-first"])
        kip_settings.save_safety({"ask_before_send": False})
        self.assertEqual(await self.send(), "allow")

    async def test_with_the_feature_off_nothing_changes(self):
        self.on = False
        self.assertTrue(kip_settings.safety()["ask_before_send"])
        self.assertEqual(await self.send(), "deny")
        kip_settings.save_safety({"ask_before_send": False})
        self.assertFalse(kip_settings.safety()["ask_before_send"])
        self.assertTrue(kip_settings.safety()["never_spend"])


class WhoseWords(table.TableCase):
    """Only a message the person wrote is marked as typed by them."""
    def setUp(self):
        super().setUp()
        self.launched = []
        for item in (patch.object(bot_chat_service, "_launch", lambda *a, **k: self.launched.append(a)),
                     patch.object(bot_chat_service, "_announce", lambda *a, **k: None)):
            item.start()
            self.addCleanup(item.stop)

    def send(self, text, marks=None, send_id="send-0001"):
        payload = bot_chat_service._clean_payload({"text": text, "send_id": send_id, **({"by_hand": True} if marks is None else marks),
                                                    "expected_leaf_id": bot_message_tree.ensure(self.sid)["thread"]["active_leaf_id"]})
        self.free()
        result = bot_chat_service._admit("local", self.sid, {"id": self.bot}, payload, "")
        return bot_message_tree.message(session_manager.get_session(self.sid), result["message_id"])[1]

    def free(self):
        """The turn before is over."""
        chat_service.release_session(self.sid)
        for launch in self.launched:
            bot_chat_store.terminal(self.sid, launch[5])

    def test_the_persons_own_message_from_the_desktop_or_their_phone(self):
        self.assertTrue(self.send("Email x@example.com").get(fa.BY_PERSON))
        self.assertTrue(self.send("Email x@example.com", {"from_phone": True}, "send-0002").get(fa.BY_PERSON))
        self.assertTrue(self.send("Email x@example.com", {"by_phone": True}, "send-0003").get(fa.BY_PERSON))
        self.assertIsNone(self.send("Email x@example.com", {}, "send-0004").get(fa.BY_PERSON), "an app or a setup step")

    def test_the_turn_that_carries_an_approved_step_on_is_not_the_persons(self):
        row = {"id": "p1", "owner": "local", "bot_id": self.bot, "thread_id": self.sid, "title": f"Email {STRANGER}",
               "tool": "send_email", "arguments": "{}"}
        with patch.object(parked_steps, "_conversation", lambda *_: self.sid), \
                patch.object(parked_steps, "_load", lambda: [row]):
            parked_steps._carry_on(row)
        self.assertEqual(len(self.launched), 1)
        saved = [m for m in session_manager.get_session(self.sid)["messages"] if m["role"] == "user"][-1]
        self.assertIn(STRANGER, saved["content"])
        self.assertNotIn(fa.BY_PERSON, saved)
        self.assertTrue(chat_service_taint(self.sid), "and it counts as having read outside content, queued or not")

    def test_a_yes_carries_on_in_a_conversation_that_already_has_messages(self):
        """Live, 2026-12-23: the yes was refused as "Conversation changed" and the step never happened."""
        self.send("Tidy up my notes")
        self.free()
        row = {"id": "p2", "owner": "local", "bot_id": self.bot, "thread_id": self.sid, "title": "Delete a note",
               "tool": "delete_note", "arguments": "{}"}
        ensure, late = bot_message_tree.ensure, ["The bot's own words, written a moment before"]

        def looked(sid):
            session = ensure(sid)
            if late:
                session_manager.append_message(sid, "assistant", late.pop())
            return session
        with patch.object(parked_steps, "_conversation", lambda *_: self.sid), \
                patch.object(parked_steps, "_load", lambda: [row]), patch.object(bot_message_tree, "ensure", looked):
            parked_steps._carry_on(row)
        self.assertEqual(len(self.launched), 2, "the message before, and the turn the yes starts")
        saved = [m for m in session_manager.get_session(self.sid)["messages"] if m["role"] == "user"][-1]
        self.assertIn("I approved the step you parked: Delete a note", saved["content"])

    def test_that_text_taken_back_into_the_composer_is_still_not_theirs(self):
        text = f"(From Kairos) I approved the step you parked: Email {STRANGER} (send_email). Do that exact step once"
        self.assertNotIn(fa.BY_PERSON, self.send(text))

    def test_a_suggested_reply_the_bot_wrote_is_not_theirs(self):
        self.bot = front_desk.ensure()["id"]
        self.sid = front_desk.main_thread_id()
        front_desk_cards.post_card(self.sid, "chips", {"options": [f"Yes, email {STRANGER}", "No"]}, key="c1")
        self.assertNotIn(fa.BY_PERSON, self.send(f"Yes, email {STRANGER}"))
        self.assertTrue(self.send("Yes, email Ann", send_id="send-0002").get(fa.BY_PERSON))


def chat_service_taint(sid):
    """What a turn of this conversation starts marked with."""
    from core.external_brain import ExternalBrain
    brain = ExternalBrain.__new__(ExternalBrain)
    brain.pending_reference_taint = False
    chat_service._taint_turn(sid, brain, "")
    return brain.pending_reference_taint


class EarlierStep(table.TableCase):
    """Outside content read by an earlier turn of the same work."""
    def turn_reads(self):
        turn = TurnTaint(session_id=self.sid)
        turn.mark("web page")
        turn.reset()

    def says(self, text="Next", **extra):
        session_manager.append_message(self.sid, "user", text, extra=extra)

    def test_a_follow_up_nobody_typed_starts_marked(self):
        self.typed("Look at the page, then tidy up")
        self.assertFalse(chat_service_taint(self.sid))
        self.turn_reads()
        for extra in ({"goal_step": 2, "goal_root": "g"}, {}, {"goal_step": 3, fa.BY_PERSON: True}):
            self.says(**extra)
            self.assertIn("web page", str(chat_service_taint(self.sid)), extra)
        self.typed("Thanks. Now run the tests")
        self.assertFalse(chat_service_taint(self.sid), "a clean turn the person typed is as before")

    def test_the_same_message_run_again_after_a_restart_is_marked(self):
        self.typed("Look at the page")
        self.turn_reads()
        self.assertTrue(chat_service_taint(self.sid))

    def test_nothing_read_nothing_marked_and_off_is_as_before(self):
        self.typed("Tidy up")
        self.says(goal_step=2)
        self.assertFalse(chat_service_taint(self.sid))
        with patch.object(host_features, "enabled", lambda name: False):
            self.turn_reads()
            self.assertFalse(chat_service_taint(self.sid))
        self.assertNotIn("outside_read", session_manager.get_session(self.sid))
        self.turn_reads()
        self.says(goal_step=3)
        with patch.object(host_features, "enabled", lambda name: False):
            self.assertFalse(chat_service_taint(self.sid))

    def test_every_brain_reports_into_its_own_conversation(self):
        from core import tool_access
        from core.brain import Brain
        from core.external_brain import ExternalBrain
        self.assertEqual(Brain(session_id=self.sid).turn_taint.session_id, self.sid)
        self.assertEqual(ExternalBrain("http://x", "m", "k", session_id=self.sid).turn_taint.session_id, self.sid)
        token = tool_access.issue(self.sid, True, self.bot)
        self.addCleanup(tool_access.revoke, token)
        self.assertEqual(tool_access._grants[token].turn_taint.session_id, self.sid)


if __name__ == "__main__":
    unittest.main()
