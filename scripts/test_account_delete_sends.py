"""A deleted person's scheduled emails, drafts, texts and warnings (services/account_closing.py).

Nothing of theirs goes out afterwards: not for a new account of the same name, not once sign-in is turned off. The rows
stay for the record. The sending itself is a stand-in; made-up addresses only.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_account_delete_sends.py
"""
import asyncio
import copy
import json
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_chat_bot import Base  # noqa: E402  (its temp data folder and three accounts)

from core import accounts, atomic_io, auth as auth_file, email_send, send_rules, unconfirmed  # noqa: E402
from core.atomic_io import StoreBusy  # noqa: E402
from core.auth import SINGLE_USER, auth_manager  # noqa: E402
from services import account_closing, email_batches, send_guard, send_queue  # noqa: E402

TO = "maya@example.com"
MESSAGE = {"from": "me@example.com", "to": [TO], "cc": [], "subject": "Hello", "body": "Hi"}
EVENT = {"event": {"summary": "Lunch", "start": {"dateTime": "2027-01-02T12:00"}}}


class DeletedPerson(Base):
    def setUp(self):
        super().setUp()
        self.addCleanup(patch.stopall)
        kept = copy.deepcopy(auth_manager._users)
        self.addCleanup(lambda: setattr(auth_manager, "_users", kept))
        for path in (email_batches._file(), send_queue._file(), send_guard._file(), unconfirmed._file()):
            Path(path).unlink(missing_ok=True)
            self.addCleanup(Path(path).unlink, missing_ok=True)
        auth_manager._users["users"]["rowan"]["account_id"] = accounts.LOCAL_ID     # the first account of an install
        self.sent = AsyncMock(return_value={"id": "m1"})
        patch.object(email_send, "send", self.sent).start()
        patch.object(send_rules, "refusal", AsyncMock(return_value=None)).start()
        patch.object(send_rules, "after_allow", return_value=None).start()
        for module in (email_batches, send_queue):
            patch.object(module, "enabled", return_value=True).start()

    def leaves(self, owner):
        """One of each, due now."""
        planned = {"from": MESSAGE["from"], "messages": [{**MESSAGE, "send_at": time.time() - 5, "status": "pending"}], "skip_if_replied": False, "spacing": 0}
        planned["hash"] = email_batches._digest(planned["messages"])
        email_batches.save(owner, planned, approved_by=owner)
        send_queue.add(owner, dict(MESSAGE), send_queue._hash(MESSAGE))
        text = send_queue.add(owner, {"to": "+15550100", "body": "Hi"}, "h", kind="text")
        rows = send_queue._load()
        next(r for r in rows if r["id"] == text["id"])["status"] = "approved"
        send_queue._save(rows)
        send_guard.record(MESSAGE, owner, "sent")
        unconfirmed.note(owner, "google", "calendar", "create", EVENT)

    def sees(self, user):
        return (len(email_batches.list_for(user)), len(send_queue.list_for(user)), len(send_guard._went_out(user)),
                bool(unconfirmed.held(user, "google", "calendar", "create", EVENT)))

    def passes(self, *who):
        for name in who:
            with accounts.as_account(auth_manager.account_id(name)):
                asyncio.run(email_batches.send_due())
        return self.sent.await_count

    NOTHING, ALL = (0, 0, 0, False), (1, 2, 1, True)

    def recorded(self, was):
        """Still there, cancelled with the reason."""
        batch, = email_batches._load()
        self.assertEqual((batch["status"], batch["owner"], batch["was_owner"]), ("cancelled", None, was))
        self.assertEqual([(m["status"], m["note"]) for m in batch["messages"]], [("cancelled", account_closing.WHY)])
        self.assertEqual([(r["status"], r["result"], r["message"]["body"]) for r in send_queue._load()], [("cancelled", account_closing.WHY, "Hi")] * 2)
        self.assertEqual((len(send_guard._ledger()), len(unconfirmed._rows())), (1, 1))

    def test_a_new_account_of_the_same_name_gets_none_of_it(self):
        self.leaves("bea")
        self.assertEqual(self.sees("bea"), self.ALL)
        auth_manager.delete_user("bea")
        auth_manager.create_user("bea", "another-password-2")
        self.assertEqual(self.sees("bea"), self.NOTHING)
        self.assertEqual(self.passes("bea", "rowan", "cass"), 0)
        self.recorded("bea")

    def test_what_the_first_account_had_from_before_sign_in_goes_with_it(self):
        self.leaves(SINGLE_USER)
        self.assertEqual(self.sees("rowan"), self.ALL)
        auth_manager.delete_user("rowan")
        with patch("core.auth.auth_enabled", return_value=False):   # and sign-in is turned off
            self.assertEqual(self.sees(SINGLE_USER), self.NOTHING)
            asyncio.run(email_batches.send_due())
        self.assertEqual(self.passes("cass"), 0)
        self.recorded(SINGLE_USER)

    def test_everybody_elses_stays(self):
        self.leaves("cass")
        auth_manager.delete_user("bea")
        self.assertEqual(self.sees("cass"), self.ALL)
        self.assertEqual(self.passes("cass"), 1)

    def test_an_account_whose_email_cannot_be_stopped_is_not_deleted(self):
        self.leaves("bea")
        with patch.object(email_batches, "_save", side_effect=StoreBusy(email_batches._file())), self.assertRaises(StoreBusy):
            auth_manager.delete_user("bea")
        self.assertIn("bea", auth_manager._users["users"])

    def test_a_file_that_cannot_be_written_or_read_leaves_everything_as_it_was(self):
        """Whichever of the four it is."""
        files = [Path(p) for p in (email_batches._file(), send_queue._file(), send_guard._file(), unconfirmed._file())]
        self.leaves("bea")
        before = [json.loads(path.read_text(encoding="utf-8")) for path in files]
        replace, read = atomic_io._replace, atomic_io.read_text
        for held in files:
            def refused(tmp, target, *args, **kwargs):
                if Path(target) == held:
                    raise PermissionError(13, "Permission denied", str(target))
                return replace(tmp, target, *args, **kwargs)

            def unread(path, *args, **kwargs):
                if Path(path) == held:
                    raise PermissionError(13, "Permission denied", str(path))
                return read(path, *args, **kwargs)
            for name, refusal in (("_replace", refused), ("read_text", unread)):
                with self.subTest(name, file=held.name), patch.object(atomic_io, name, refusal), self.assertRaises(OSError):
                    auth_manager.delete_user("bea")
                self.assertIn("bea", auth_manager._users["users"])
                self.assertEqual([json.loads(path.read_text(encoding="utf-8")) for path in files], before)
        self.assertEqual(self.sees("bea"), self.ALL)

    def holding(self, held):
        """Another program holds this one file: it cannot be written."""
        replace = atomic_io._replace

        def refused(tmp, target, *args, **kwargs):
            if Path(target) == Path(held):
                raise PermissionError(13, "Permission denied", str(target))
            return replace(tmp, target, *args, **kwargs)
        return patch.object(atomic_io, "_replace", refused)

    def signed_in(self, name):
        """A session, and the list of what the listeners were told had ended."""
        kept, auth_manager._sessions = auth_manager._sessions, {}
        self.addCleanup(lambda: setattr(auth_manager, "_sessions", kept))
        ended = []
        auth_file.revoke_listeners.append(ended.extend)
        self.addCleanup(auth_file.revoke_listeners.pop)
        return auth_manager.create_session(name), ended

    def test_an_account_whose_own_file_cannot_be_written_keeps_everything(self):
        """The list of accounts is held, the four others are not: the account, its email and its sign-in stay, and a second try works."""
        files = [Path(p) for p in (email_batches._file(), send_queue._file(), send_guard._file(), unconfirmed._file())]
        self.leaves("bea")
        token, ended = self.signed_in("bea")
        before = [json.loads(path.read_text(encoding="utf-8")) for path in files]
        with self.holding(auth_file.AUTH_FILE), self.assertRaises(OSError):
            auth_manager.delete_user("bea")
        self.assertEqual([json.loads(path.read_text(encoding="utf-8")) for path in files], before)
        self.assertEqual((self.sees("bea"), auth_manager.validate_session(token), ended), (self.ALL, "bea", []))
        auth_manager.delete_user("bea")
        self.assertNotIn("bea", json.loads(Path(auth_file.AUTH_FILE).read_text(encoding="utf-8"))["users"])
        self.recorded("bea")
        self.assertEqual((auth_manager.validate_session(token), ended), (None, [token]))

    def test_the_admin_is_told_that_nothing_was_deleted(self):
        from fastapi import HTTPException
        from routes import auth_routes
        self.leaves("bea")
        with patch.object(auth_routes, "require_recent_auth"):
            for held in (auth_file.AUTH_FILE, email_batches._file()):
                with self.subTest(Path(held).name), self.holding(held), self.assertRaises(HTTPException) as refused:
                    asyncio.run(auth_routes.delete_user("bea", None, "rowan"))
                self.assertEqual(refused.exception.status_code, 503)
                self.assertRegex(refused.exception.detail, "was not deleted.*Try again")
            self.assertEqual(self.sees("bea"), self.ALL)
            self.assertEqual(asyncio.run(auth_routes.delete_user("bea", None, "rowan")), {"ok": True})

    def test_a_deleted_person_is_signed_out_also_when_that_cannot_be_saved(self):
        """The account is gone by then, so it is a deletion, and its sessions, phones and open pages end."""
        for held in (auth_file.SESSIONS_FILE, auth_file.PASSWORD_RESETS_FILE):
            with self.subTest(Path(held).name):
                if "bea" not in auth_manager._users["users"]:
                    auth_manager.create_user("bea", "another-password-2")
                token, ended = self.signed_in("bea")
                auth_manager._resets["bea"] = {"digest": "x", "requested_at": time.time()}
                self.addCleanup(auth_manager._resets.pop, "bea", None)
                phones = []
                with self.holding(held), patch.object(auth_file, "credential_listeners", [phones.append]):
                    auth_manager.delete_user("bea")
                self.assertNotIn("bea", auth_manager._users["users"])
                self.assertEqual((token in auth_manager._sessions, ended, phones[:1]), (False, [token], ["bea"]))
                self.assertNotIn("digest", auth_manager._resets.get("bea", {}))

    def test_an_email_that_was_going_out_at_that_moment(self):
        """It cannot be stopped. What is kept of it is under no name, however it ended, also when Kairos closed meanwhile."""
        for how, status in ((None, "sent"), (RuntimeError("refused"), "failed"), (email_send.Unconfirmed("no answer"), "unsure")):
            with self.subTest(status):
                for path in (email_batches._file(), send_queue._file(), send_guard._file()):
                    Path(path).unlink(missing_ok=True)
                self.leaves("bea")

                async def going(*_, **__):
                    auth_manager.delete_user("bea")
                    if how:
                        raise how
                    return {"id": "m1"}
                self.sent.side_effect = going
                self.assertEqual(self.passes("bea"), len(self.sent.await_args_list))
                batch, = email_batches._load()
                self.assertEqual((batch["owner"], batch["messages"][0]["status"]), (None, status))
                self.assertEqual([row["owner"] for row in send_guard._ledger()], [None, None])
                auth_manager.create_user("bea", "another-password-2")
                self.assertEqual(self.sees("bea")[2], 0, "a new account of that name has sent nothing")
        rows = email_batches._load()
        rows[0]["messages"][0].update(status="sending", marked_at=1)
        email_batches._save(rows)
        with patch.object(email_batches, "_tell_unsure") as told:
            self.passes("cass")
        self.assertEqual((email_batches._load()[0]["messages"][0]["status"], told.called), ("unsure", False))

    def test_the_last_admin_is_not_deleted_and_loses_nothing(self):
        auth_manager.delete_user("cass")
        self.leaves("rowan")
        with self.assertRaises(ValueError):
            auth_manager.delete_user("rowan")
        self.assertEqual(self.sees("rowan"), self.ALL)


if __name__ == "__main__":
    unittest.main(verbosity=1)
