"""Writing and sending in the person's own inboxes (2026-11-16): draft_email and organize_email over Gmail and Email tab
accounts, the per-account write and send switches, sending opened to non-admin runs but owner-scoped, and a send in a
turn that read outside content always asking (every bot level, an admin's Auto chat too).

Google's HTTP layer and the IMAP server are stand-ins. Run: python scripts/test_email_write.py
"""
import base64
import email
import json
import os
import sys
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-email-write-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import httpx  # noqa: E402

from core import email_read, email_send, email_write, google_workspace as google, permissions, tool_registry  # noqa: E402
from core import bot_tool_catalog as catalog  # noqa: E402
from core.secret_storage import encrypt  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from services import email_service as email_module  # noqa: E402
from services.email_service import EmailService  # noqa: E402

REAL_CLIENT = httpx.AsyncClient
LIBRARY = list(google.SCOPES)


def google_account(ident, email_address, owner, extra=(), **flags):
    return {"id": ident, "email": email_address, "owner": owner, "added_at": 1, "refresh_token": encrypt("r"),
            "access_token": encrypt("a-" + ident), "expires_at": 9e12, "granted_scopes": LIBRARY + list(extra), **flags}


class FakeImap:
    def __init__(self, folders, caps):
        self.folders, self.caps, self.calls = folders, caps, []
        self.capabilities = ("IMAP4REV1",)   # what imaplib knew before signing in

    def list(self):
        return "OK", self.folders

    def capability(self):
        return "OK", [self.caps]

    def uid(self, *args):
        self.calls.append(args)
        return "OK", [b""]


class Imap(unittest.TestCase):
    FOLDERS = [b'(\\HasNoChildren) "/" "INBOX"', b'(\\HasNoChildren \\Trash) "/" "[Gmail]/Trash"',
               b'(\\HasNoChildren) "/" "Junk"', b'(\\HasNoChildren) "/" "Clients"',
               b'(\\HasNoChildren \\Archive) "/" "Archive"']

    def run_modify(self, action, folder=None, caps=b"IMAP4rev1 UIDPLUS MOVE"):
        imap = FakeImap(self.FOLDERS, caps)

        class Session:
            def __enter__(s):
                return imap

            def __exit__(s, *a):
                return False
        store = EmailService(os.path.join(tempfile.mkdtemp(dir=_DATA.name), "a.json"))
        box = store.create_account("box@club.example", "pw", "imap.x", 993, "smtp.x", 465, owner="riley")
        imap.login = lambda *a: ("OK", [])
        imap.select = lambda *a, **k: ("OK", [])
        imap.response = lambda name: ("UIDVALIDITY", [b"3"])
        with patch("services.email_service.imaplib.IMAP4_SSL", lambda *a, **k: Session()):
            result = store.modify_message(box["id"], "INBOX", "9", "3", action, folder)
        return result, imap

    def test_labels_never_reach_trash_spam_or_drafts(self):
        for bad in ("[Gmail]/Trash", "Junk"):
            with self.assertRaises(ValueError):
                self.run_modify("label", bad)
        result, imap = self.run_modify("label", "clients")
        self.assertEqual(result["folder"], "Clients")
        self.assertEqual(imap.calls[-1][0], "copy")

    def test_archive_reads_move_support_after_signing_in(self):
        result, imap = self.run_modify("archive")
        self.assertEqual((result["folder"], imap.calls[-1][0]), ("Archive", "move"))
        with self.assertRaises(ValueError):
            self.run_modify("archive", caps=b"IMAP4rev1 UIDPLUS")


class Mail(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.data = {"client_id": "123-abc.apps.googleusercontent.com", "default_account": "g1", "accounts": {
            "g1": google_account("g1", "riley@club.example", "riley", (google.GMAIL_READ_SCOPE, google.GMAIL_MODIFY_SCOPE)),
            "g2": google_account("g2", "sam@northwind.com", "sam", (google.GMAIL_MODIFY_SCOPE,)),
            "g3": google_account("g3", "noperm@club.example", "riley"),
            "g4": google_account("g4", "off@club.example", "riley", (google.GMAIL_MODIFY_SCOPE,), email_write_off=True,
                                 email_send_off=True)}}
        self.requests = []

        def save(data):
            self.data = deepcopy(data)
        self.store = EmailService(os.path.join(tempfile.mkdtemp(dir=_DATA.name), "email_accounts.json"))
        for change in (patch.object(google, "_load", lambda: deepcopy(self.data)), patch.object(google, "_save", save),
                       patch.object(google.httpx, "AsyncClient",
                                    lambda **kw: REAL_CLIENT(transport=httpx.MockTransport(self.http), **kw)),
                       patch.object(email_module, "email_service", self.store),
                       patch.object(email_read, "_usage_file", lambda: os.path.join(_DATA.name, f"use-{id(self)}.json")),
                       patch.object(email_read, "_is_admin", lambda user: user == "riley")):
            change.start()
            self.addCleanup(change.stop)

    def http(self, request):
        self.requests.append(request)
        path, method = request.url.path, request.method
        if method == "GET" and path.endswith("/users/me/messages/m1"):
            return httpx.Response(200, json={"id": "m1", "threadId": "t1", "payload": {"headers": [
                {"name": "Message-ID", "value": "<m1@x>"}]}})
        if method == "POST" and path.endswith("/users/me/drafts"):
            return httpx.Response(200, json={"id": "d1", "message": {"id": "m9", "threadId": "t1"}})
        if method == "PUT" and path.endswith("/users/me/drafts/d1"):
            return httpx.Response(200, json={"id": "d1", "message": {"id": "m9", "threadId": "t1"}})
        if method == "GET" and path.endswith("/users/me/labels"):
            return httpx.Response(200, json={"labels": [{"id": "Label_7", "name": "Clients"}, {"id": "TRASH", "name": "TRASH"}]})
        if method == "POST" and path.endswith("/users/me/messages/m1/modify"):
            body = json.loads(request.content)
            return httpx.Response(200, json={"id": "m1", "labelIds": body["addLabelIds"]})
        return httpx.Response(404, json={"error": {"message": "not found"}})

    # -- switches -------------------------------------------------------------------------------

    def test_write_and_send_switches(self):
        self.assertEqual([r["email"] for r in email_read.mailboxes("riley", "write")], ["riley@club.example"])
        self.assertEqual([r["email"] for r in email_read.mailboxes("riley", "send")], ["riley@club.example", "noperm@club.example"],
                         "sending stays on where it always was; switched off is off")
        google.set_email_switch("g1", "send", False, "riley")
        self.assertNotIn("riley@club.example", [r["email"] for r in email_read.mailboxes("riley", "send")])
        row = next(a for a in google.status("riley")["accounts"] if a["id"] == "g1")
        self.assertFalse(row["can_send_email"])
        self.assertTrue(row["email_granted"]["send"], "Library can tell switched off from never granted")
        with self.assertRaises(google.GoogleError):
            google.set_email_switch("g3", "write", True, "riley")   # never granted: the route asks Google instead
        url = google.start_sign_in("http://127.0.0.1:8420/api/google/oauth/callback", "riley", add=True, account_id="g1")
        self.assertIn("gmail.modify", url, "a reconnect keeps writing on")
        self.assertIn("gmail.readonly", url)

    async def test_switched_off_sending_refuses_at_send_time(self):
        with self.assertRaises(google.GoogleError) as caught:
            await google.send_gmail("g4", ["a@b.c"], "s", "b", user="riley")
        self.assertIn("turned off", str(caught.exception))
        rows = {r["email"]: r for r in email_send.accounts("riley")}
        self.assertFalse(rows["off@club.example"]["can_send"])
        self.assertIn("turned off", rows["off@club.example"]["note"])
        imap = self.store.create_account("box@club.example", "pw", "imap.x", 993, "smtp.x", 465, owner="riley")
        self.store.set_switch(imap["id"], "send", False)
        message = {"via": "Email tab", "account_id": imap["id"], "from": "box@club.example", "to": ["a@b.c"], "cc": [],
                   "subject": "s", "body": "b", "in_reply_to": None}
        with patch.object(self.store, "send_message", lambda *a, **k: self.fail("sent while switched off")):
            with self.assertRaises(ValueError):
                await email_send.send(message, "riley")   # switched off while an approval waited
        # The switch is about Kairos sending: a person's own Send button and password resets still go out.
        with patch("services.email_service.smtplib.SMTP_SSL") as smtp:
            self.store.send_message(imap["id"], "a@b.c", "s", "b")
        self.assertTrue(smtp.return_value.sendmail.called)

    def test_sending_accounts_are_the_owners_own(self):
        self.store.create_account("legacy@club.example", "pw", "imap.x", 993, "smtp.x", 465, owner=None)
        self.assertNotIn("legacy@club.example", [r["email"] for r in email_send.accounts("sam")],
                         "a member never sends from an account from before ownership")
        self.assertNotIn("sam@northwind.com", [r["email"] for r in email_send.accounts("riley")])
        self.assertIn("legacy@club.example", [r["email"] for r in email_send.accounts("riley")])

    # -- Gmail writing --------------------------------------------------------------------------

    async def test_gmail_reply_draft_joins_the_thread(self):
        result = await email_write.draft("riley", to="sam@x.com", subject="Re: build", body="Thanks", reply_to="g.m1")
        self.assertEqual(result["draft_id"], "d1")
        create = next(r for r in self.requests if r.method == "POST")
        message = json.loads(create.content)["message"]
        self.assertEqual(message["threadId"], "t1")
        raw = email.message_from_bytes(base64.urlsafe_b64decode(message["raw"] + "=="))
        self.assertEqual(raw["In-Reply-To"], "<m1@x>")
        self.assertEqual(raw["From"], "riley@club.example")
        again = await email_write.draft("riley", subject="Re: build", body="Thanks again", draft_id="d1")
        self.assertEqual(again["draft_id"], "d1")
        self.assertTrue(any(r.method == "PUT" for r in self.requests))
        with self.assertRaises(email_read.ReadRefused):
            await email_write.draft("riley", subject="x", body="y", draft_id="persons-own-draft")
        self.assertFalse(any("send" in r.url.path for r in self.requests), "drafting never sends")

    async def test_gmail_organize(self):
        await email_write.organize("riley", "g.m1", "archive")
        await email_write.organize("riley", "g.m1", "label", label="clients")
        bodies = [json.loads(r.content) for r in self.requests if r.url.path.endswith("/modify")]
        self.assertEqual(bodies[0], {"addLabelIds": [], "removeLabelIds": ["INBOX"]})
        self.assertEqual(bodies[1], {"addLabelIds": ["Label_7"], "removeLabelIds": []})
        for bad in (("label", "TRASH"), ("label", "Nope")):
            with self.assertRaises(email_read.ReadRefused):
                await email_write.organize("riley", "g.m1", bad[0], label=bad[1])
        with self.assertRaises(email_read.ReadRefused):
            await email_write.organize("riley", "g.m1", "delete")
        with self.assertRaises(google.GoogleError):
            await google.gmail_modify("g1", "m1", add=["TRASH"], user="riley")

    async def test_writing_needs_the_switch_and_the_owner(self):
        with self.assertRaises(email_read.ReadRefused):
            await email_write.draft("riley", account="off@club.example", subject="x", body="y")
        with self.assertRaises(email_read.ReadRefused):
            await email_write.draft("riley", account="sam@northwind.com", subject="x", body="y")
        with self.assertRaises(email_read.ReadRefused):
            await email_write.draft("riley", subject="a\r\nBcc: x@y.z", body="y")
        self.assertEqual(self.requests, [])

    def test_a_bots_gmail_draft_or_label_change_is_not_a_send(self):
        self.assertIsNone(google.request_kind("gmail", "POST", "/users/me/drafts", {}))
        self.assertIsNone(google.request_kind("gmail", "PUT", "/users/me/drafts/d1", {}))
        self.assertIsNone(google.request_kind("gmail", "POST", "/users/me/messages/m1/modify", {}))
        self.assertIsNotNone(google.request_kind("gmail", "POST", "/users/me/messages/send", {}))

    # -- IMAP writing ---------------------------------------------------------------------------

    async def test_imap_draft_and_organize(self):
        box = self.store.create_account("box@club.example", "pw", "imap.x", 993, "smtp.x", 465, owner="riley")
        self.store.set_switch(box["id"], "write", True)
        calls = []
        with patch.object(self.store, "append_draft", lambda *a: calls.append(("draft", a)) or {"mailbox": "Drafts"}), \
                patch.object(self.store, "modify_message", lambda *a: calls.append(("modify", a)) or {"done": a[4]}):
            saved = await email_write.draft("riley", account="box@club.example", to="a@b.c", subject="s", body="b")
            ref = email_read._ref_imap({"mailbox": "INBOX", "uidvalidity": "3", "uid": "9"})
            await email_write.organize("riley", ref, "mark_read")
        self.assertEqual(saved["saved_in"], "Drafts")
        self.assertEqual(calls[1][1], (box["id"], "INBOX", "9", "3", "mark_read", None))
        with self.assertRaises(email_read.ReadRefused):
            await email_write.organize("riley", ref, "unlabel", label="x")

    # -- tools and approval ---------------------------------------------------------------------

    def test_tools_for_non_admin_runs_and_bots(self):
        names = {s.name for s in tool_registry.specs("claude", is_admin=False)}
        self.assertTrue({"draft_email", "organize_email", "send_email", "list_email_accounts"} <= names)
        self.assertEqual(tool_registry._REGISTRY["draft_email"].effect, tool_registry.WRITE)
        self.assertTrue({"draft_email", "organize_email"} <= catalog.OPT_IN)
        self.assertNotIn("send_email", catalog.OPT_IN, "existing bots keep their sending rules")
        self.assertFalse(tool_registry.helper_tool(tool_registry._REGISTRY["draft_email"]))

    def test_only_the_owner_flips_an_accounts_switches(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from core.middleware import require_user
        from routes import google_routes
        self.data["accounts"]["g0"] = google_account("g0", "shared@club.example", None, (google.GMAIL_MODIFY_SCOPE,),
                                                     email_send_off=True)
        app = FastAPI()
        app.include_router(google_routes.router)
        web = TestClient(app)
        app.dependency_overrides[require_user] = lambda: "sam"      # a member
        refused = web.post("/api/google/accounts/g0/email-switch", json={"kind": "send", "enabled": True})
        self.assertEqual(refused.status_code, 404)
        self.assertTrue(self.data["accounts"]["g0"]["email_send_off"], "a member cannot turn the admin's sending back on")
        app.dependency_overrides[require_user] = lambda: "riley"     # the admin
        allowed = web.post("/api/google/accounts/g0/email-switch", json={"kind": "send", "enabled": True})
        self.assertEqual(allowed.status_code, 200, allowed.text)
        self.assertNotIn("email_send_off", self.data["accounts"]["g0"])

    def test_organizing_is_an_outside_change_never_kairos_data(self):
        from core import bot_policy
        op = bot_policy.classify("organize_email", {"id": "g.m1", "action": "archive"})
        self.assertEqual(op.scope, "external")
        self.assertFalse(bot_policy.safe_operation(op) if hasattr(bot_policy, "safe_operation") else False)
        self.assertIsNotNone(bot_policy.internal_tool_problem("organize_email"), "a team cannot make it internal")

    async def test_a_tainted_bot_send_asks_once_in_its_own_card(self):
        ctx = SimpleNamespace(agent_id="b1", turn_taint=SimpleNamespace(tainted=True), permission_surface="agent:b1",
                              is_admin=False, invocation_id=None)

        async def never(**kw):
            raise AssertionError("the outer gate asked too")
        with patch.object(permissions, "decide", never):
            outer = await permissions.gate_bot_call(ctx, "send_email", {"to": "a@b.c"})
        self.assertEqual(outer.behavior, "allow", "the handler's own card is the one ask")
        clean = SimpleNamespace(**{**vars(ctx), "turn_taint": SimpleNamespace(tainted=False)})
        seen = {}

        async def record(**kw):
            seen.update(kw)
            return SimpleNamespace(behavior="allow")
        with patch.object(permissions, "decide", record):
            await permissions.gate_bot_call(clean, "send_email", {"to": "a@b.c"})
        self.assertEqual(seen.get("tool"), "send_email", "a clean turn keeps the bot's usual gate")

    async def test_a_send_after_reading_asks_even_on_auto_and_at_full(self):
        self.assertIn("send_email", permissions.EXPLICIT_REVIEW_TOOLS)
        session = {"permission_mode": "auto"}
        with patch("core.session_manager.session_manager.get_session", lambda sid: session), \
                patch.object(permissions, "PERMISSIONS_FILE", os.path.join(tempfile.mkdtemp(dir=_DATA.name), "p.json")):
            clean = await permissions.decide(surface="chat:s1", tool="send_email", arguments={}, target="x",
                                             is_admin=True, force_prompt=False, timeout=0.01)
            tainted = await permissions.decide(surface="chat:s1", tool="send_email", arguments={}, target="x",
                                               is_admin=True, force_prompt=True, timeout=0.01)
        self.assertEqual(clean.behavior, "allow", "a clean turn in an Auto chat is unchanged")
        self.assertNotEqual(tainted.behavior, "allow", "after reading, Auto no longer answers for a send")
        from core import bot_policy
        with patch.object(bot_policy, "_agent", lambda bot: {"id": bot, "approval_mode": "full"}):
            verdict = bot_policy.authorize_operation(bot_id="b1", tool="send_email", arguments={}, mcp=None,
                                                     surface="agent:b1", force_prompt=True, explicit_review=True)
        self.assertEqual(verdict.action, "ask", "a bot at Full asks before a send in a turn that read email")


if __name__ == "__main__":
    unittest.main()
