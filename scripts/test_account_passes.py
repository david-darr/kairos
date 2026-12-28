"""One person's background pass leaves the other person's work alone (core/accounts.py mine, own).

Kairos does its background work once per account. A store that no migration step moved is one file for everybody on the
install, so a pass must take only the rows of its own account, or the store must be the account's own file (accounts.own).

Two kinds of check: each pass by itself, and all of them at once over every shared store. SHARED names every store that is
still one file for everybody and what keeps two people's rows apart in it; a new one fails until it is written down here
and, when a pass works on it, given a row in `test_no_pass_of_one_account_touches_the_others_rows`.

Nothing is sent: the mail server, the mailbox and the Mac are stand-ins.
Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_account_passes.py
"""
import ast
import asyncio
import json
import os
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory  # noqa: E402
_fixture = TestDataDirectory(prefix="kairos-account-passes-")
os.environ["JARVIS_DATA_DIR"] = str(Path(_fixture.name))
os.environ["AUTH_ENABLED"] = "true"

from core import account_migration  # noqa: E402
account_migration.run()   # as app.py does first: each account has its own chats, tasks and bots
from core import accounts, context_results, email_read, email_send, host_features, mac_channel  # noqa: E402
from core import session_manager_store as store, task_scheduler  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from core.constants import DATA_DIR  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import bot_model_holds, chat_family, email_batches, email_checks, field_alerts, send_guard  # noqa: E402
from services import send_queue, send_queue_texts  # noqa: E402

for _name, _admin in (("ana", True), ("ben", False)):
    auth_manager.create_user(_name, "a long test password 1", is_admin=_admin)
ANA, BEN = (auth_manager.account_id(name) for name in ("ana", "ben"))
ON = ("email_batches", "morning_send_queue", "morning_queue_texts", "email_reply_checks", "kip_fair_tick")

# Every store that is one file or folder for everybody, and what keeps two people apart in it. Better for a new store:
# accounts.own(name), and it is not in this list at all.
OWNER = "each row has its owner, and is read, changed and worked on by that owner only"
SHARED = {
    "email_batches.json": OWNER, "send_queue.json": OWNER, "send_ledger.json": OWNER, "task_parked.json": OWNER,
    "parked_steps.json": OWNER, "chat_cards_expired.json": OWNER, "action_record.json": OWNER, "standing_rules.json": OWNER,
    "unconfirmed_changes.json": OWNER, "bot_changes.json": OWNER, "connector_grants.json": OWNER,
    "setting_changes.json": OWNER, "chat_archive_batches.json": OWNER,
    "chat_family.json": "each report names its account and its chat; a turn count is kept by the chat's id",
    "email_read_usage.json": "counted under the account's id",
    "voice_approvals.json": "a log nothing acts on",
    "tool_results": "removed only when no account's chat has it",
    "makes": "each make has its owner; no pass removes one",
    "email_attachments": "found only by the path the chat was given; no pass works on it",
    "voice_fillers": "sounds no call plays any more; they are only removed",
}


def shared_names():
    """The stores the code asks accounts.path() for that no migration step moved, read from the source."""
    steps = {name for step in account_migration.STEPS for name in step.entries}
    import fnmatch
    found, unread = {}, []
    files = [ROOT / "app.py"] + [p for top in ("core", "services", "routes", "tabs", "mcp_servers") for p in (ROOT / top).rglob("*.py")]
    for file in files:
        tree = ast.parse(file.read_text(encoding="utf-8"))
        words = {node.targets[0].id: node.value.value for node in tree.body if isinstance(node, ast.Assign)
                 and isinstance(node.targets[0], ast.Name) and isinstance(node.value, ast.Constant)}
        for call in ast.walk(tree):
            if not (isinstance(call, ast.Call) and isinstance(call.func, ast.Attribute) and call.func.attr == "path"
                    and isinstance(call.func.value, ast.Name) and "accounts" in call.func.value.id and call.args):
                continue
            first = call.args[0]
            if isinstance(first, ast.Attribute) and first.attr == "ROOT" and "library" in ast.unparse(first):
                from services import bot_skill_library
                name = bot_skill_library.ROOT
            elif ast.unparse(first) == "SECRET_FOLDER":
                from services import bot_logins
                name = bot_logins.SECRET_FOLDER
            else:
                name = first.value if isinstance(first, ast.Constant) else words.get(getattr(first, "id", None))
            where = f"{file.relative_to(ROOT).as_posix()}:{call.lineno}"
            if not isinstance(name, str):
                unread.append(f"{where} {ast.unparse(first)}")
            elif not any(fnmatch.fnmatch(name, step) for step in steps):
                found.setdefault(name, where)
    return found, unread


def email_row(ident, owner):
    message = {"from": f"{owner}@example.com", "to": ["friend@example.com"], "cc": [], "subject": "Hello", "body": "Hi.",
               "send_at": time.time() - 5, "status": "pending"}
    return {"id": ident, "owner": owner, "from": message["from"], "status": "approved", "hash": email_batches._digest([message]),
            "spacing": 300, "skip_if_replied": False, "created_at": time.time(), "approved_by": owner, "messages": [message]}


def text_row(ident, owner, **more):
    message = {"chat": "c1", "name": "Robin", "handle": "+15550100", "service": "Messages", "to": ["Robin"], "body": f"From {owner}"}
    hashed = send_queue_texts.text_hash(message)
    return {"id": ident, "owner": owner, "kind": "text", "status": "approved", "message": message, "hash": hashed, "approved_hash": hashed,
            "approved_at": time.time(), "approval_id": "x", "created_at": time.time(), "result": "", **more}


def report_row(parent, **more):
    return {"key": f"{parent}:child:1", "parent_id": parent, "id": "child", "title": "Job", "status": "stopped", "line": "Done.",
            "text": "Done.", "clipped": False, "at": 1.0, **more}


class Two(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.mail, self.texts, self.told = [], [], []

        async def send(message, owner):
            self.mail.append((accounts.effective_account(), owner))
            return {"id": "m1"}

        async def call(account, tool, args, approval=None):
            self.texts.append((account, args["text"]))
            return {"ok": True}

        async def tell(key, text, *rest, **more):
            self.told.append((accounts.effective_account(), text))
        from core import safety_controls, send_rules
        for item in (patch.dict(host_features.FEATURES, {name: True for name in ON if name in host_features.FEATURES}),
                     patch.object(email_send, "send", send), patch.object(mac_channel, "call", call),
                     patch.object(mac_channel, "connected", lambda account: True), patch.object(mac_channel, "refusal", lambda *a, **k: None),
                     patch.object(mac_channel, "describe", AsyncMock(return_value={"handle": "+15550100"})),
                     patch.object(send_rules, "refusal", AsyncMock(return_value=None)), patch.object(send_rules, "after_allow", lambda *a, **k: None),
                     patch.object(send_rules, "on", lambda name: False), patch.object(safety_controls, "halted", lambda *a, **k: None),
                     patch.object(field_alerts, "tell_owner", tell), patch.object(field_alerts, "tell_owner_soon", lambda *a, **k: None)):
            item.start()
            self.addCleanup(item.stop)
        self.clear()
        self.addCleanup(self.clear)

    def clear(self):
        for folder in (Path(DATA_DIR), Path(accounts.account_dir(ANA)), Path(accounts.account_dir(BEN))):
            for name in [n for n in SHARED if n.endswith(".json")] + ["bot_model_holds.json"]:
                (folder / name).unlink(missing_ok=True)

    def chat(self, account):
        with accounts.as_account(account):
            return session_manager.create_session(owner_user="ana" if account == ANA else "ben", title="Chat")["id"]

    def saved(self, account):
        """A long tool result, saved as a chat of this account saves it, and older than the clean-up's grace."""
        sid = self.chat(account)
        with accounts.as_account(account):
            context_results._save(sid, f"the long result of {account} {time.time_ns()}".encode(), "txt")
            path = max((Path(accounts.path("tool_results"))).iterdir(), key=lambda p: p.stat().st_mtime_ns)
        os.utime(path, (time.time() - 7200,) * 2)
        return sid, path


class Passes(Two):
    async def test_an_approved_text_goes_only_through_its_owners_mac(self):
        with accounts.as_account(ANA):
            send_queue._save([text_row("b1", "ben"), text_row("a1", "ana")])
            self.assertEqual(await send_queue_texts.send_due(), ["a1: sent"])
            self.assertEqual(await send_queue_texts.send_due(), [])
        self.assertEqual(self.texts, [(ANA, "From ana")])
        with accounts.as_account(BEN):
            self.assertEqual(await send_queue_texts.send_due(), ["b1: sent"])
        self.assertEqual(self.texts[1:], [(BEN, "From ben")])

    async def test_a_scheduled_email_goes_only_in_its_owners_pass(self):
        with accounts.as_account(ANA):
            email_batches._save([email_row("b1", "ben"), email_row("a1", "ana")])
            await email_batches.send_due()
            self.assertEqual(self.mail, [(ANA, "ana")])
            self.assertEqual(email_batches._load()[0]["messages"][0]["status"], "pending")
        with accounts.as_account(BEN):
            await email_batches.send_due()
        self.assertEqual(self.mail, [(ANA, "ana"), (BEN, "ben")])

    async def test_an_email_cut_off_while_sending_is_told_only_to_its_owner(self):
        def soon(key, text, *rest, **more):
            self.told.append((accounts.effective_account(), text))
        row = email_row("b1", "ben")
        row["messages"][0].update(status="sending", marked_at=time.time() - email_batches.STUCK_SECONDS - 60)
        with patch.object(field_alerts, "tell_owner_soon", soon):
            with accounts.as_account(ANA):
                email_batches._save([row])
                await email_batches.send_due()
                self.assertEqual((self.told, email_batches._load()[0]["messages"][0]["status"]), ([], "sending"))
            with accounts.as_account(BEN):
                await email_batches.send_due()
                self.assertEqual(email_batches._load()[0]["messages"][0]["status"], "unsure")
        self.assertEqual([account for account, _ in self.told], [BEN])
        self.assertEqual(self.mail, [])

    async def test_nobody_sends_what_a_person_who_is_gone_had_waiting(self):
        for account in (ANA, BEN):
            with accounts.as_account(account):
                email_batches._save([email_row("g1", "gone")])
                send_queue._save([text_row("g2", "gone")])
                await email_batches.send_due()
                await send_queue_texts.send_due()
        self.assertEqual((self.mail, self.texts), ([], []))

    async def test_a_returned_email_is_looked_for_and_told_in_its_owners_pass(self):
        looked = []

        async def rows(owner, account, address, **more):
            looked.append((accounts.effective_account(), owner))
            return [{"from": "mailer-daemon@example.com", "subject": "Undeliverable", "date": time.time()}]
        ledger = [{"owner": o, "from": f"{o}@example.com", "to": [f"friend-of-{o}@example.com"], "outcome": "sent", "at": time.time() - 60}
                  for o in ("ben", "ana")]
        Path(send_guard._file()).write_text(json.dumps(ledger), encoding="utf-8")
        with patch.object(email_checks, "_rows", rows), patch.object(email_checks, "_when", lambda row: row["date"]):
            for account in (ANA, BEN):
                with accounts.as_account(account):
                    await email_checks.bounce_sweep()
        self.assertEqual(looked, [(ANA, "ana"), (BEN, "ben")])
        self.assertEqual([(a, "friend-of-ana" in t, "friend-of-ben" in t) for a, t in self.told], [(ANA, True, False), (BEN, False, True)])

    async def test_a_waiting_job_is_not_dropped_by_the_other_accounts_pass(self):
        bot = {"id": "bot-ben", "name": "Ada"}
        with accounts.as_account(BEN):
            bot_model_holds.open_hold(bot, "routine", {}, owner="ben", task_id="t1", title="Water", facts={"reason": "none", "until": None})
        with accounts.as_account(ANA):
            self.assertEqual(bot_model_holds.every(), [])
            await bot_model_holds.tick()
        with accounts.as_account(BEN):
            self.assertEqual([row["title"] for row in bot_model_holds.every()], ["Water"])

    async def test_a_job_an_earlier_beta_kept_in_the_shared_file_goes_to_its_owner(self):
        row = {"id": "h1", "kind": "routine", "bot_id": "bot-ben", "owner": "ben", "session_id": None, "task_id": "t1", "title": "Water",
               "state": "waiting", "missed": 1, "item_id": None, "tried": None, "created_at": 1.0, "reason": "none", "until": None}
        (Path(DATA_DIR) / "bot_model_holds.json").write_text(json.dumps({"holds": {"h1": row}, "down": {}}), encoding="utf-8")
        with accounts.as_account(ANA):
            await bot_model_holds.tick()
            self.assertEqual(bot_model_holds.every(), [])
        with accounts.as_account(BEN):
            self.assertEqual(bot_model_holds.every(), [row])

    async def test_a_report_waits_for_the_account_that_has_its_chat(self):
        mine, theirs = self.chat(ANA), self.chat(BEN)
        where = []

        async def deliver(parent_id, report, **more):
            where.append((accounts.effective_account(), parent_id))
        with accounts.as_account(ANA):   # 2.3.5 names no account; from now on a report does
            chat_family._save({"budget": {}, "pending": [report_row(theirs), {**report_row(mine), "account": ANA}, report_row("gone-for-good")]})
        with patch.object(chat_family, "_deliver", deliver):
            self.assertEqual(await chat_family.resume_pending(), 2)
            await asyncio.gather(*list(chat_family._delivering.values()))
        self.assertEqual(sorted(where), sorted([(BEN, theirs), (ANA, mine)]))
        self.assertEqual([r["parent_id"] for r in chat_family.pending_reports()], [theirs, mine], "only the one no account has is dropped")

    async def test_a_report_is_really_delivered_to_the_other_account(self):
        theirs = self.chat(BEN)
        with accounts.as_account(ANA):
            chat_family._save({"budget": {}, "pending": [report_row(theirs)]})
        await chat_family.resume_pending()
        await asyncio.gather(*list(chat_family._delivering.values()))
        with accounts.as_account(BEN):
            self.assertEqual([m["child_report"]["line"] for m in session_manager.get_session(theirs)["messages"]], ["Done."])
        self.assertEqual(chat_family.pending_reports(), [])

    async def test_a_report_stays_while_an_accounts_chats_cannot_be_read(self):
        with accounts.as_account(ANA):
            chat_family._save({"budget": {}, "pending": [report_row("somewhere")]})
        with patch.object(store, "get_session_header", side_effect=OSError("in use")):
            self.assertEqual(await chat_family.resume_pending(), 0)
        self.assertEqual(len(chat_family.pending_reports()), 1)

    async def test_a_new_report_names_its_account(self):
        parent, child = self.chat(BEN), self.chat(BEN)
        with accounts.as_account(BEN), patch.object(chat_family, "_schedule"):
            chat_family.turn_ended(child, {"_report_to": parent, "status": "done", "_said": "Done."})
            self.assertEqual([(r["parent_id"], r["account"]) for r in chat_family.pending_reports()], [(parent, BEN)])

    async def test_the_two_accounts_have_chats_of_their_own_here(self):
        """What the rest of this file stands on."""
        mine, theirs = self.chat(ANA), self.chat(BEN)
        with accounts.as_account(ANA):
            self.assertEqual([bool(store.get_session_header(i)) for i in (mine, theirs)], [True, False])

    async def test_one_accounts_clean_up_keeps_the_others_saved_results(self):
        (_, mine), (sid, theirs) = self.saved(ANA), self.saved(BEN)
        with accounts.as_account(ANA):
            context_results.sweep()
        self.assertEqual((mine.exists(), theirs.exists()), (True, True))
        with accounts.as_account(BEN):
            store.delete_session(sid)
        with accounts.as_account(ANA):
            context_results.sweep()
        self.assertEqual((mine.exists(), theirs.exists()), (True, False), "a result no chat has is still removed")

    async def test_nothing_is_cleaned_up_while_an_accounts_chats_cannot_be_read(self):
        _, theirs = self.saved(BEN)
        real = store.session_docs

        def docs(*args, **more):
            if accounts.effective_account() == BEN:
                raise OSError("in use")
            return real(*args, **more)
        with accounts.as_account(ANA), patch.object(store, "session_docs", docs):
            context_results.sweep()
        self.assertTrue(theirs.exists())


class AllowedSteps(Two):
    async def test_each_person_reads_in_their_own_chat_what_became_of_a_step_when_kairos_ended(self):
        """AR262: the first account's pass took everybody's steps, and the others' conversations never heard of theirs."""
        from services import parked_steps
        nothing = AsyncMock()
        for order in ([ANA, BEN], [BEN, ANA]):
            with self.subTest(first=order[0]):
                chats = {(name, what): self.chat(account) for name, account in (("ana", ANA), ("ben", BEN)) for what in ("waits", "tried")}
                rows = [{"id": f"{name}-{what}", "owner": name, "answered_by": name, "bot_id": f"bot-{name}", "thread_id": chat, "under_way": chat,
                         "tool": "send_email", "hash": f"{name}{what}", "arguments": "{}", "title": "Send", "description": "", "status": "approved",
                         "created_at": time.time(), "answered_at": time.time(), **({"used_at": time.time()} if what == "tried" else {})}
                        for (name, what), chat in chats.items()]
                parked_steps._save(rows)
                with patch.object(accounts, "all_accounts", lambda: order), self.assertNoLogs("services.parked_steps", "ERROR"), \
                        patch.multiple(task_scheduler, _loop_task=None, _bots_task=None, _watch_task=None, _poll_loop=nothing, _bots_loop=nothing,
                                       _watch_loop=nothing):
                    task_scheduler.start()
                    await asyncio.sleep(0)
                left = {row["id"]: row for row in parked_steps._load()}
                for (name, what), chat in chats.items():
                    row = left[f"{name}-{what}"]
                    self.assertEqual((row["status"], "under_way" in row), ("waiting" if what == "waits" else "approved", False), row["id"])
                    with accounts.as_account(ANA if name == "ana" else BEN):
                        self.assertEqual([m["content"] for m in session_manager.get_session(chat)["messages"]],
                                         [parked_steps.STOPPED if what == "waits" else parked_steps.TRIED], row["id"])


class All(Two):
    def test_every_store_for_everybody_is_written_down(self):
        found, unread = shared_names()
        self.assertEqual(unread, [], "say the store's name in the call, or in a constant of the same file")
        self.assertEqual({k: v for k, v in found.items() if k not in SHARED}, {},
                         "one file for everybody on the install: use accounts.own(name), or write down here what keeps two people apart")
        self.assertEqual(sorted(set(SHARED) - set(found)), [], "no longer shared: take it out of the list")

    async def test_no_pass_of_one_account_touches_the_others_rows(self):
        """Every pass Kairos makes for an account, run for ana only, with a row of ben's in every shared store that has rows."""
        long_ago = time.time() - 40 * 86400
        chat = self.chat(BEN)
        waiting = {"owner": "ben", "tool": "send_email", "hash": "h", "title": "Send", "created_at": long_ago, "at": long_ago, "status": "waiting"}
        rows = {
            "email_batches.json": [email_row("b1", "ben")],
            "send_queue.json": [text_row("b2", "ben"), text_row("b3", "ben", status="sending", marked_at=long_ago)],
            "send_ledger.json": [{"owner": "ben", "from": "ben@example.com", "to": ["friend@example.com"], "outcome": "sent", "at": time.time() - 60}],
            "task_parked.json": [{"id": "p1", "task_id": "t1", **waiting}],
            "parked_steps.json": [{"id": "p2", "bot_id": "bot-ben", "thread_id": chat, **waiting}],
            "chat_cards_expired.json": [{"id": "p3", "session_id": chat, **waiting}],
            "action_record.json": [{"id": "r1", "kind": "sent", "what": "an email", **waiting}],
            "standing_rules.json": [{"id": "r2", "text": "Be brief", "kind": "rule", **waiting}],
            "unconfirmed_changes.json": [{"service": "mail", "area": "a", "action": "b", **waiting}],
            "bot_changes.json": [{"id": "c1", "session_id": chat, "changes": [], **waiting}],
            "connector_grants.json": [{"id": "c2", "session_id": chat, "grants": [], **waiting}],
            "setting_changes.json": [{"id": "c3", "session_id": chat, "key": "x", **waiting}],
            "chat_archive_batches.json": [{"id": "c4", "session_id": chat, "chats": [], **waiting}],
            "chat_family.json": {"budget": {chat: 3}, "pending": [{**report_row(chat), "account": BEN}]},
        }
        self.assertEqual(set(rows), {n for n, how in SHARED.items() if how == OWNER} | {"chat_family.json"}, "a row for every such store")
        for name, value in rows.items():
            (Path(DATA_DIR) / name).write_text(json.dumps(value), encoding="utf-8")
        _, result = self.saved(BEN)
        from core import bot_routine_runner, front_desk_tick
        from services import agent_handoff, bot_chat_service, bot_rooms, chat_bot_service, kip_full_access, routine_access, watchdog
        looked = AsyncMock(return_value=[])
        email_checks._last_sweep.clear()
        with patch.object(accounts, "all_accounts", lambda: [ANA]), patch.object(email_checks, "_rows", looked), \
                patch.object(email_read, "list_messages", AsyncMock(return_value={"rows": []})), \
                patch.object(task_scheduler, "_check_mcp_servers", lambda loop: None), \
                patch.object(chat_family, "_home", self.whole(chat_family._home)), \
                patch.object(context_results, "sweep", self.whole(context_results.sweep)):
            before = set(asyncio.all_tasks())
            agent_handoff.forget_waits()
            await bot_chat_service.startup()
            await chat_family.resume_pending()
            await chat_bot_service.startup()
            await bot_rooms.startup()
            kip_full_access.first_start()
            routine_access.first_start()
            store._run_tool_index_migration(SimpleNamespace(is_set=lambda: False))
            await task_scheduler._tick()
            with accounts.as_account(ANA):
                await bot_model_holds.tick()
                await bot_routine_runner.tick()
            await front_desk_tick.tick()
            await watchdog.sweep_all()
            started = [t for t in asyncio.all_tasks() - before if t is not asyncio.current_task()]
            _, late = await asyncio.wait(started, timeout=20) if started else (set(), set())
            for task in late:
                task.cancel()
            await asyncio.gather(*late, return_exceptions=True)
        self.assertEqual((self.mail, self.texts), ([], []))
        self.assertFalse([c for c in looked.await_args_list if c.args[0] == "ben"], "ben's mailbox is not looked in")
        self.assertFalse([t for _, t in self.told if "friend" in t])
        self.assertTrue(result.exists())
        # A report goes to the chat it is for, in the account that has it, whoever's turn it is.
        rows["chat_family.json"] = {"budget": {chat: 3}, "pending": []}
        with accounts.as_account(BEN):
            self.assertEqual([m["child_report"]["line"] for m in session_manager.get_session(chat)["messages"]], ["Done."])
        for name, value in rows.items():
            self.assertEqual(json.loads((Path(DATA_DIR) / name).read_text(encoding="utf-8")), value, name)

    def whole(self, real):
        """The two that look into every account of the install do so here too, while the passes run for ana only."""
        def run(*args):
            with patch.object(accounts, "all_accounts", lambda: [ANA, BEN]):
                return real(*args)
        return run


if __name__ == "__main__":
    unittest.main()
