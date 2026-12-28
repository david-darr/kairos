"""What was saved before sign-in was turned on, asked for by its own person afterwards (core/accounts.py same_person).

One table: each place where Kairos keeps something under its owner's name. A row is saved for one owner and asked for as
others, always in the same data file. That is how it is in life for every file that core/account_migration.py does not list
(accounts.path): scheduled emails, the morning queue, the record of what was sent, changes without an answer, parked steps,
expired cards and standing rules are each one file for all accounts, and the owner is all that separates people.
Connected accounts and chats are in a folder for each account.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_owner_stores.py
"""
import asyncio
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_chat_bot import Base  # noqa: E402  (its temp data folder and three accounts)

from core import (accounts, email_read, email_send, google_workspace as google, microsoft_graph as graph, permissions,  # noqa: E402
                  safety_controls, send_rules, unconfirmed)
from core.atomic_io import write_json_atomic  # noqa: E402
from core.auth import SINGLE_USER, auth_manager  # noqa: E402
from fastapi import HTTPException  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import (bot_cards, bot_incidents, chat_card_inbox, email_batches, email_checks, field_alerts, front_desk_access,  # noqa: E402
                      front_desk_routing, front_desk_tasks, kip_full_access, parked_steps, send_guard, send_queue, standing_rules, task_park)
from services.email_service import EmailService  # noqa: E402

NOBODY = ("bea", "cass", "gone", "guest", "api", "", None)     # a member, another admin, no account, no name
EMAIL = {"from": "me@example.com", "to": ["lee@example.com"], "cc": [], "subject": "Hello", "body": "Hi Lee"}


def refused(call, *errors):
    """Whether this place let the person in: False when it says that there is no such thing."""
    try:
        call()
        return True
    except errors:
        return False


class Place:
    """`save(owner)` puts one thing there, `sees(user)` asks for it. `default`: no name means the person of this install
    there, as for a turn Kairos starts by itself, so that is not asked."""

    def __init__(self, name, save, sees, default=False):
        self.name, self.save, self.sees, self.default = name, save, sees, default


# -- 1. what could go out twice, or cannot be stopped ------------------------------------------------------------------

def save_batch(owner):
    message = {**EMAIL, "status": "pending", "send_at": time.time() + 90000, "note": None}
    return email_batches.save(owner, {"from": EMAIL["from"], "messages": [message], "hash": email_batches._digest([message]), "spacing": 0,
                                      "skip_if_replied": False}, approved_by=owner)


def takes_back(user):
    """Cancels the email and, with Undo, lets it go again, in a copy: the file stays as it was."""
    before = Path(email_batches._file()).read_bytes()
    try:
        ident = email_batches._load()[0]["id"]
        return refused(lambda: (email_batches.cancel(user, ident, "lee@example.com"),
                                email_batches.undo_cancel(user, ident, "lee@example.com")), email_batches.BatchError)
    finally:
        Path(email_batches._file()).write_bytes(before)


def queue_draft(owner):
    send_queue.add(owner, dict(EMAIL), send_queue._hash(EMAIL))


def turns_down(user):
    before = Path(send_queue._file()).read_bytes()
    try:
        return refused(lambda: send_queue.reject(user, [send_queue._load()[0]["id"]]), send_queue.QueueError)
    finally:
        Path(send_queue._file()).write_bytes(before)


CHANGE = ("google", "calendar", "create", {"event": {"summary": "Lunch", "start": "2027-01-04T12:00"}}, ["lee@example.com"])


def settles(user):
    before = Path(unconfirmed._file()).read_bytes()
    try:
        unconfirmed.settled(user, *CHANGE)
        return not unconfirmed._rows()
    finally:
        Path(unconfirmed._file()).write_bytes(before)


STEP = SimpleNamespace(owner=None)


def stops(user):
    """The kill switch of one account, over a step that waits."""
    picked = []
    with patch.object(permissions, "cancel_pending", lambda match, reason: picked.append(bool(match({"owner": STEP.owner}))) or 0), \
            patch("core.task_scheduler._running", {}), patch.object(safety_controls, "_stop_bot_work", return_value=0):
        safety_controls._stop_held_work("account", user)
    return picked == [True]


def written_to_lately(user):
    async def nothing(*_):
        return None
    with patch.object(send_guard, "_recent_in_gmail", nothing):
        found = asyncio.run(send_guard.blocking(user, send_rules.EMAIL, EMAIL["to"], [], "Hi Lee", {"recent_check": True}))
    return any("lee@example.com" in line for line in found)


# -- 2. what waits for an answer ---------------------------------------------------------------------------------------

def kept_as_it_was(module, call):
    """`call`, and the file of this place is put back: an answer is only tried."""
    before = Path(module._file()).read_bytes()
    try:
        return call()
    finally:
        Path(module._file()).write_bytes(before)


SEND = {"tool": "send_email", "arguments": {"to": "lee@example.com"}, "title": "Send an email"}


def expired_card(owner):
    with patch.object(chat_card_inbox, "owner_of", return_value=owner):
        chat_card_inbox.keep(session_id="a" * 32, **SEND)


def answers(module, user):
    ident = module._load()[0]["id"]
    with patch.object(permissions, "record_event"):     # its line in the log of decisions
        return kept_as_it_was(module, lambda: refused(lambda: module.answer(ident, False, user), KeyError))


def types_an_answer(user):
    with patch("core.host_features.enabled", return_value=True):
        return kept_as_it_was(chat_card_inbox, lambda: bool(
            chat_card_inbox.answer_in_words("a" * 32, chat_card_inbox._load()[0]["id"], False, user)))


def task_step(owner):
    task_park.park(task_id="t1", owner=owner, **SEND)


def held_task(user):
    """A yes to a task's step while tasks are held back: its person is told so before it is taken."""
    with patch.object(task_park, "_goes_on", return_value=True), patch("services.task_service.task_service.get_task", return_value={"id": "t1"}), \
            patch("core.task_scheduler.held_back", return_value="held"):
        return not refused(lambda: task_park._may_start(task_park._load()[0]["id"], user), ValueError)


def bot_step(owner):
    parked_steps.park(owner=owner, bot_id="b1", thread_id="t1", description="", row_id="asked-first", **SEND)


def with_bot(call):
    with patch("services.agent_service.agent_service.get", return_value={"id": "b1", "name": "Scout"}), \
            patch.object(parked_steps, "cards_on", return_value=True):
        return call()


def runs_the_yes(user):
    """A yes given before sign-in still lets that exact step of the bot run, once."""
    rows = parked_steps._load()
    rows[0].update(status="approved", answered_at=time.time())
    before = Path(parked_steps._file()).read_bytes()
    try:
        parked_steps._save(rows)
        return bool(parked_steps.consume(user, "b1", SEND["tool"], SEND["arguments"]))
    finally:
        Path(parked_steps._file()).write_bytes(before)


def over_budget(user):
    with patch("services.bot_spend.refusal", return_value="over"):
        return not refused(lambda: parked_steps._within_budget(parked_steps._load()[0]["id"], user), ValueError)


CARDS = {}


def cards():
    return CARDS["store"]


def bot_card(owner):
    CARDS["store"] = bot_cards.CardStore(accounts.path("cards-under-test.json"))
    with patch.object(bot_cards, "_owner", lambda name: name):
        CARDS["id"] = cards().open_card(owner=owner, bot_id="b1", thread_id="t1", kind="question", title="Which one?", persistent=True,
                                        source_key="k1", questions=[{"question": "Which one?", "options": [{"label": "A"}, {"label": "B"}]}])["id"]


def asked_once(user):
    """The same question again is the card that waits, not a second one."""
    held = cards()
    before = Path(held.path).read_bytes()
    try:
        return held.open_card(owner=user, bot_id="b1", thread_id="t1", kind="question", title="Which one?", persistent=True, source_key="k1",
                              questions=[{"question": "Which one?", "options": [{"label": "A"}, {"label": "B"}]}])["id"] == CARDS["id"]
    finally:
        for ident in [ident for ident in held._cards if ident != CARDS["id"]]:
            del held._cards[ident]
        Path(held.path).write_bytes(before)


def incident(owner):
    write_json_atomic(bot_incidents._path(), {"incidents": [{"id": "i1", "owner_user": owner, "bot_id": "b1", "thread_id": "t1", "kind": "failed"}],
                                              "version": 1, "buckets": {}})


def tries_again(user):
    if user is None:
        return False    # no name: Kairos itself tries again (`automatic`), nobody asked
    with patch.object(bot_incidents, "_session", side_effect=LookupError):
        try:
            asyncio.run(bot_incidents.retry_thread("i1", user=user))
        except LookupError:
            return True
        except HTTPException:
            return False


# -- 3. what is kept under a name --------------------------------------------------------------------------------------

def google_account(owner, ident="g1", email="me@example.com", more=None):
    path = google._accounts_file()
    held = {"accounts": {}, "default_account": ident} if more is None else more
    held["accounts"][ident] = {"id": ident, "owner": owner, "email": email, "refresh_token": "made-up", "added_at": len(held["accounts"]) + 1,
                               "granted_scopes": [google.GMAIL_READ_SCOPE, google.GMAIL_SEND_SCOPE, google.CALENDAR_SCOPE]}
    write_json_atomic(path, held)
    return held


def microsoft_account(owner, ident="m1", email="me@example.org", more=None):
    held = {"accounts": {}, "defaults": {}, "blocked": [{"id": "blk_1", "owner": owner, "who": email}]} if more is None else more
    held["accounts"][ident] = {"id": ident, "owner": owner, "email": email, "refresh_token": "made-up", "added_at": len(held["accounts"]) + 1,
                               "granted_scopes": ["mail.read", "mail.send"], "chosen": ["mail_read", "mail_send"]}
    write_json_atomic(graph._accounts_file(), held)
    return held


def mailbox(owner, ident="i1", email="me@example.net", more=False):
    from services import email_service as module
    held = module.email_service if more else EmailService(accounts.path("mailboxes-under-test.json"))
    if not more:
        held._accounts = {}
    held._accounts[ident] = {"id": ident, "owner": owner, "email": email, "read_enabled": True}
    held._save()
    patch.object(module, "email_service", held).start()


def kips_mailbox(user):
    return any(row["provider"] == "imap" for row in front_desk_access.sources(user))


def removes_rule(user):
    ident = standing_rules._all()[0]["id"]
    return kept_as_it_was(standing_rules, lambda: refused(lambda: standing_rules.remove(user, ident), standing_rules.RuleError))


def rewrites_rule(user):
    ident = standing_rules._all()[0]["id"]
    return kept_as_it_was(standing_rules, lambda: refused(lambda: standing_rules.update(user, ident, "Short answers"), standing_rules.RuleError))


def rule_told(user):
    with patch.object(standing_rules, "enabled", return_value=True):
        return "Answer in one line" in standing_rules.prompt_block(user)


OLD = {}


def old_chat(owner):
    OLD["id"] = session_manager.create_session("Pelican plans", owner_user=owner)["id"]


def of_kip(user, call):
    """`call` as Kip working for this person."""
    with patch.object(kip_full_access, "owner", return_value=user), patch.object(front_desk_routing, "owner", return_value=user), \
            patch.object(kip_full_access, "record"), patch.object(front_desk_routing, "wrapped", lambda _, rows, ctx: rows):
        return call(SimpleNamespace(session_id=None))


def kip_opens(user):
    return refused(lambda: kip_full_access._own_chat(OLD["id"], user), kip_full_access.Refused)


def kip_lists(user):
    return OLD["id"] in [row["id"] for row in of_kip(user, kip_full_access.list_chats)]


def kip_finds(user):
    return OLD["id"] in [row["id"] for row in of_kip(user, lambda ctx: front_desk_routing.find_chat("pelican plans", ctx))]


def kips_task(owner):
    old_chat(owner)
    OLD["owner"] = owner


def with_task(call):
    """Kip's own conversation is as old as the task."""
    rows = [{"id": "t1", "thread_id": OLD["id"]}]
    chat = {"id": OLD["id"], "agent_id": "kip", "owner_user": OLD["owner"]}
    with patch.object(front_desk_tasks, "front_context", return_value=({"id": "kip"}, OLD["owner"])), \
            patch.object(front_desk_tasks, "read_rows", return_value=rows), patch.object(session_manager, "get_session", return_value=chat):
        return call()


PLACES = [
    Place("already sent: one email", lambda owner: send_guard.record(EMAIL, owner, "sent"), lambda user: bool(send_guard.check(EMAIL, user))),
    Place("already sent: a list", lambda owner: send_guard.record(EMAIL, owner, "unsure"), lambda user: bool(send_guard.already([EMAIL], user))),
    Place("already sent: someone new to them", lambda owner: send_guard.record(EMAIL, owner, "sent"), lambda user: bool(email_checks._ledger_sent(user))),
    Place("already sent: someone written to lately", lambda owner: send_guard.record(EMAIL, owner, "sent"), written_to_lately),
    Place("a change with no answer", lambda owner: unconfirmed.note(owner, *CHANGE), lambda user: bool(unconfirmed.held(user, *CHANGE))),
    Place("a change with no answer, now settled", lambda owner: unconfirmed.note(owner, *CHANGE), settles),
    Place("scheduled emails", save_batch, lambda user: bool(email_batches.list_for(user))),
    Place("scheduled emails: cancel and undo", save_batch, takes_back),
    Place("the send queue", queue_draft, lambda user: bool(send_queue.list_for(user))),
    Place("the send queue: turn down", queue_draft, turns_down),
    Place("the kill switch, a waiting step", lambda owner: setattr(STEP, "owner", owner), stops),
    Place("a chat's expired card", expired_card, lambda user: bool(chat_card_inbox.waiting_for(user))),
    Place("a chat's expired card: answer", expired_card, lambda user: answers(chat_card_inbox, user)),
    Place("a chat's expired card: answer in words", expired_card, types_an_answer),
    Place("a task's step", task_step, lambda user: bool(task_park.waiting_for(user))),
    Place("a task's step: answer", task_step, lambda user: answers(task_park, user)),
    Place("a task's step: why it cannot start", task_step, held_task),
    Place("a bot's step", bot_step, lambda user: with_bot(lambda: bool(parked_steps.waiting_for(user)))),
    Place("a bot's step: its card", bot_step, lambda user: with_bot(lambda: bool(parked_steps.cards_for(user)))),
    Place("a bot's step: answer", bot_step, lambda user: answers(parked_steps, user)),
    Place("a bot's step: a yes from before", bot_step, runs_the_yes),
    Place("a bot's step: over the month's limit", bot_step, over_budget),
    Place("a bot's question", bot_card, lambda user: bool(cards().list_cards(user)), default=True),
    Place("a bot's question: open it", bot_card, lambda user: refused(lambda: cards().get(CARDS["id"], user), bot_cards.CardNotFound), default=True),
    Place("a bot's question: asked once", bot_card, asked_once, default=True),
    Place("a bot's incident", incident, lambda user: bool(bot_incidents.listing(user))),
    Place("a bot's incident: try again", incident, tries_again),
    Place("a Google account", google_account, lambda user: refused(lambda: google.resolve_account(user), google.GoogleError)),
    Place("a Google account by its address", google_account, lambda user: refused(lambda: google.resolve_account(user, "me@example.com"), google.GoogleError)),
    Place("a Google account: whose it is", google_account, lambda user: google.owns(user, "g1")),
    Place("a Google account in Library", google_account, lambda user: user is not None and google.status(user)["connected"]),
    Place("a Google account: its calendar", google_account, lambda user: refused(lambda: google.resolve_calendar_account(user, "g1"), google.GoogleError)),
    Place("a Microsoft account", microsoft_account, lambda user: refused(lambda: graph.resolve_account(user), graph.MicrosoftError)),
    Place("a Microsoft account: whose it is", microsoft_account, lambda user: graph.owns(user, "m1")),
    Place("a Microsoft account in Library", microsoft_account, lambda user: graph.status(user)["connected"]),
    Place("a Microsoft account an organization blocked", microsoft_account, lambda user: bool(graph.status(user)["blocked"])),
    *[Place(f"an inbox to read ({name})", save, lambda user: bool(email_read.readable_accounts(user)))
      for name, save in (("Google", google_account), ("Microsoft", microsoft_account), ("Email tab", mailbox))],
    *[Place(f"an address to send from ({name})", save, lambda user: bool(email_send.accounts(user)))
      for name, save in (("Google", google_account), ("Microsoft", microsoft_account), ("Email tab", mailbox))],
    Place("an inbox in Kip's settings", mailbox, kips_mailbox),
    Place("a standing rule", lambda owner: standing_rules.add(owner, "Answer in one line"), lambda user: bool(standing_rules.list_for(user))),
    Place("a standing rule in a new chat", lambda owner: standing_rules.add(owner, "Answer in one line"), rule_told),
    Place("a standing rule: remove", lambda owner: standing_rules.add(owner, "Answer in one line"), removes_rule),
    Place("a standing rule: change", lambda owner: standing_rules.add(owner, "Answer in one line"), rewrites_rule),
    Place("a chat Kip opens", old_chat, kip_opens),
    Place("a chat in Kip's list", old_chat, kip_lists),
    Place("a chat Kip finds", old_chat, kip_finds),
    Place("Kip's tasks", kips_task, lambda user: user is not None and bool(with_task(lambda: front_desk_tasks.list_tasks(user)))),
    Place("Kip's tasks: may they", kips_task, lambda user: with_task(lambda: refused(lambda: front_desk_tasks.require_owner(user), KeyError))),
]


class Stores(Base):
    """rowan is the account that took the "local" folder over, as the first account of an install does."""

    def setUp(self):
        super().setUp()
        self.addCleanup(patch.stopall)
        patch.dict(auth_manager._users["users"]["rowan"], {"account_id": accounts.LOCAL_ID}).start()
        patch.object(field_alerts, "tell_owner_soon", lambda *_, **__: None).start()
        inside = accounts.as_account(accounts.LOCAL_ID)
        inside.__enter__()
        self.addCleanup(inside.__exit__, None, None, None)
        self.folder = Path(accounts.path("x")).parent

    def files(self):
        return {str(p.relative_to(self.folder)): p.read_bytes() for p in self.folder.rglob("*.json") if p.is_file()}

    def each(self, owner, check):
        """`check` for every place with one thing of this owner in it, and nothing of anyone else."""
        for place in PLACES:
            before = self.files()
            with self.subTest(place=place.name, owner=str(owner)):
                try:
                    patch("services.email_service.email_service", EmailService(accounts.path("no-mailboxes.json"))).start()
                    place.save(owner)
                    check(place)
                finally:
                    for name in self.files().keys() - before.keys():
                        (self.folder / name).unlink()
                    for name, content in before.items():
                        (self.folder / name).write_bytes(content)

    def test_its_own_person(self):
        def check(place):
            saved = self.files()
            self.assertTrue(place.sees("rowan"))
            self.assertEqual(saved, self.files(), "the owner that was saved stays as it is")
        self.each("local", check)

    def test_nobody_else(self):
        self.each("local", lambda place: self.assertEqual([who for who in NOBODY if (who or not place.default) and place.sees(who)], []))

    def test_the_other_way_with_accounts_off(self):
        """With accounts turned off again the one local person is the first admin, rowan."""
        with patch("core.auth.auth_enabled", return_value=False):
            self.each("rowan", lambda place: self.assertTrue(place.sees(SINGLE_USER)))
            self.each("bea", lambda place: self.assertFalse(place.sees(SINGLE_USER)))

    def test_another_persons_stays_theirs(self):
        for owner in ("bea", "cass", "gone"):
            self.each(owner, lambda place: self.assertFalse(place.sees("rowan")))

    def test_an_account_of_the_same_name_made_later(self):
        """rowan was deleted and made again: the name is the same, the folder is not."""
        with patch.dict(auth_manager._users["users"]["rowan"], {"account_id": "0123456789ab"}):
            self.each("local", lambda place: self.assertFalse(place.sees("rowan")))

    def test_a_bots_step_runs_as_the_one_who_said_yes(self):
        """So that a message which has to wait is in the queue its person sees."""
        self.addCleanup(Path(parked_steps._file()).unlink, missing_ok=True)
        with patch.object(parked_steps, "_within_budget"), patch.object(parked_steps, "_carry_on", return_value=True) as started:
            bot_step("local")
            row = parked_steps.answer(parked_steps._load()[-1]["id"], True, "rowan")
        self.assertEqual(started.call_args.args[0]["owner"], "rowan")
        self.assertEqual((row["owner"], parked_steps._load()[-1]["owner"]), ("local", "local"), "what is stored stays as it is")


if __name__ == "__main__":
    unittest.main(verbosity=1)
