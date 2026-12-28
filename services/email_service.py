"""Email: IMAP/SMTP account config + inbox/compose, the Email tab. Password
encrypted at rest via core/secret_storage, never returned in API responses
(masked instead, matching Odysseus's own account-config policy).

Google OAuth (XOAUTH2) for Gmail/Workspace accounts, scheduled send, and
AI summary/reply-draft/urgency extraction (all real Odysseus features) are
out of this pass — this is the plain IMAP/SMTP account + manual compose/send
foundation those would build on top of. Manual compose/send here is
direct-send (a real person clicking Send in a real email client), distinct
from agent-initiated sending, which should stay confirmation-first/draft-only
per the resolved harness principle — no agent email tool exists yet to need
that gate.
"""
import email
import email.utils
import re
import imaplib
import smtplib
import ssl
import time
import uuid
from core.front_desk_read_scope import recheck as recheck_watch_read
from datetime import date, datetime, timezone
from email.mime.text import MIMEText
from email.header import decode_header
from typing import Optional

from core import accounts
from core.atomic_io import read_json, write_json_atomic
from core.secret_storage import encrypt, decrypt
import os

# Each account's own email_accounts.json (Multi-Account phase 2); a test may point this at its own file.
ACCOUNTS_FILE = None


def accounts_file() -> str:
    return ACCOUNTS_FILE or accounts.path("email_accounts.json")


class EmailService:
    def __init__(self, path: Optional[str] = None) -> None:
        self._file = path or accounts_file()
        self._accounts: dict = read_json(self._file, {})

    def _save(self) -> None:
        write_json_atomic(self._file, self._accounts)

    def _masked(self, account: dict) -> dict:
        return {k: v for k, v in account.items() if k != "password_encrypted"}

    def list_accounts(self) -> list[dict]:
        return [self._masked(a) for a in self._accounts.values()]

    def get_account(self, account_id: str, decrypted: bool = False) -> Optional[dict]:
        account = self._accounts.get(account_id)
        if account is None:
            return None
        return account if decrypted else self._masked(account)

    def create_account(
        self, email_address: str, password: str,
        imap_host: str, imap_port: int,
        smtp_host: str, smtp_port: int,
        smtp_security: str = "ssl",
        owner: Optional[str] = None,
    ) -> dict:
        account_id = uuid.uuid4().hex[:12]
        account = {
            "id": account_id,
            "email": email_address,
            "password_encrypted": encrypt(password),
            "imap_host": imap_host,
            "imap_port": imap_port,
            "smtp_host": smtp_host,
            "smtp_port": smtp_port,
            "smtp_security": smtp_security,  # "ssl" | "starttls" | "none"
            "created_at": time.time(),
            "owner": owner,  # the Email tab shows an account only to its owner and admins
        }
        self._accounts[account_id] = account
        self._save()
        return self._masked(account)

    def delete_account(self, account_id: str) -> None:
        if account_id in self._accounts:
            del self._accounts[account_id]
            self._save()
            from services.front_desk_access import disconnected
            disconnected(None, "imap", account_id)

    # -- IMAP/SMTP operations ------------------------------------------

    def test_connection(self, account_id: str) -> dict:
        account = self.get_account(account_id, decrypted=True)
        if account is None:
            raise KeyError(f"no such account: {account_id}")
        password = decrypt(account["password_encrypted"])

        result = {"imap": False, "smtp": False, "imap_error": None, "smtp_error": None}

        try:
            with imaplib.IMAP4_SSL(account["imap_host"], account["imap_port"], timeout=10) as imap:
                imap.login(account["email"], password)
            result["imap"] = True
        except Exception as e:
            result["imap_error"] = str(e)

        try:
            if account["smtp_security"] == "ssl":
                smtp = smtplib.SMTP_SSL(account["smtp_host"], account["smtp_port"], timeout=10)
            else:
                smtp = smtplib.SMTP(account["smtp_host"], account["smtp_port"], timeout=10)
                if account["smtp_security"] == "starttls":
                    smtp.starttls()
            smtp.login(account["email"], password)
            smtp.quit()
            result["smtp"] = True
        except Exception as e:
            result["smtp_error"] = str(e)

        return result

    def list_messages(
        self, account_id: str, folder: str = "INBOX", limit: int = 20,
        unseen_only: bool = False, since: Optional[date] = None,
    ) -> list[dict]:
        account = self.get_account(account_id, decrypted=True)
        if account is None:
            raise KeyError(f"no such account: {account_id}")
        password = decrypt(account["password_encrypted"])

        criteria = []
        if unseen_only:
            criteria.append("UNSEEN")
        if since is not None:
            criteria.append(f'SINCE "{since.strftime("%d-%b-%Y")}"')

        messages = []
        with imaplib.IMAP4_SSL(account["imap_host"], account["imap_port"], timeout=10) as imap:
            imap.login(account["email"], password)
            imap.select(folder, readonly=True)
            status, data = imap.search(None, *(criteria or ["ALL"]))
            if status != "OK":
                return []
            ids = data[0].split()[-max(1, min(int(limit), 200)):]  # [-0:] would be the whole mailbox
            for msg_id in reversed(ids):
                status, msg_data = imap.fetch(msg_id, "(FLAGS RFC822.HEADER)")
                if status != "OK" or not msg_data or not msg_data[0]:
                    continue
                seen = b"\\Seen" in (msg_data[0][0] or b"")
                msg = email.message_from_bytes(msg_data[0][1])
                messages.append({
                    "uid": msg_id.decode(),
                    "from": _decode_header(msg.get("From", "")),
                    "subject": _decode_header(msg.get("Subject", "")),
                    "date": msg.get("Date", ""),
                    "seen": seen,
                })
        return messages

    def list_watch_messages(self, account_id: str, *, since: float, limit: int = 100) -> list[dict]:
        """Stable UID headers for the watch. Keep the Email tab's API intact.

        IMAP SINCE has day precision; the caller also filters the parsed date.
        UIDVALIDITY is part of every saved reference, so mailbox renumbering
        can never make a saved brief row refer to a different message.
        """
        account = self.get_account(account_id, decrypted=True)
        if account is None:
            raise KeyError("Email account not found")
        day = datetime.fromtimestamp(since, timezone.utc).strftime("%d-%b-%Y")
        rows = []
        recheck_watch_read()
        with imaplib.IMAP4_SSL(account["imap_host"], account["imap_port"], timeout=10) as imap:
            recheck_watch_read()
            imap.login(account["email"], decrypt(account["password_encrypted"]))
            recheck_watch_read()
            status, _ = imap.select("INBOX", readonly=True)
            if status != "OK":
                raise ValueError("Could not open the inbox")
            validity = _uidvalidity(imap)
            recheck_watch_read()
            status, data = imap.uid("search", None, "SINCE", day)
            if status != "OK":
                raise ValueError("Could not read mail headers")
            for uid in reversed(data[0].split()[-max(1, min(int(limit), 100)):]):
                recheck_watch_read()
                status, parts = imap.uid("fetch", uid, "(FLAGS BODY.PEEK[HEADER])")
                if status != "OK":
                    raise ValueError("Could not read a mail header")
                part = next((p for p in parts if isinstance(p, tuple) and isinstance(p[1], bytes)), None)
                if part is not None:
                    row = _watch_header(email.message_from_bytes(part[1]), uid.decode(), validity)
                    row["unread"] = b"\\Seen" not in part[0]
                    rows.append(row)
        return rows

    def read_message(self, account_id: str, uid: str, *, uidvalidity: str | None = None,
                     headers_only: bool = False, turn_taint=None) -> dict:
        """Read one UID without marking it seen. Model text is always fenced.

        Headers are returned separately for server-built cards. A caller that
        passes the result to a model must use `records`, never interpolate the
        header fields. Body output is plain text and bounded to 8,000 chars.
        """
        if not str(uid).isdigit() or int(uid) < 1:
            raise ValueError("Invalid message reference")
        account = self.get_account(account_id, decrypted=True)
        if account is None:
            raise KeyError("Email account not found")
        recheck_watch_read()
        with imaplib.IMAP4_SSL(account["imap_host"], account["imap_port"], timeout=10) as imap:
            recheck_watch_read()
            imap.login(account["email"], decrypt(account["password_encrypted"]))
            recheck_watch_read()
            status, _ = imap.select("INBOX", readonly=True)
            if status != "OK":
                raise ValueError("Could not open the inbox")
            validity = _uidvalidity(imap)
            if uidvalidity is not None and str(uidvalidity) != validity:
                raise KeyError("This mailbox changed. Check for new mail again.")
            # Fetch at most 256 KiB, even for a very large MIME message.
            query = "(BODY.PEEK[HEADER])" if headers_only else "(BODY.PEEK[]<0.262144>)"
            recheck_watch_read()
            status, data = imap.uid("fetch", str(uid), query)
            payload = next((p[1] for p in (data or []) if isinstance(p, tuple) and isinstance(p[1], bytes)), None)
            if status != "OK" or payload is None:
                raise KeyError("Email not found")
            msg = email.message_from_bytes(payload)
        from core.untrusted import wrap_untrusted
        from core.turn_taint import TurnTaint
        import json
        taint = turn_taint if turn_taint is not None else TurnTaint()
        taint.mark("email message")
        fields = _watch_header(msg, str(uid), validity)
        body = "" if headers_only else _plain_body(msg)
        return {**fields, "records": wrap_untrusted("email message", json.dumps({**fields, "body": body}, ensure_ascii=False)),
                "tainted": True}

    # The Email tab's switches (core/email_read.py, core/email_write.py): reading and writing start off; sending
    # starts on (it always was) and can be switched off.
    SWITCH_FIELDS = {"read": "read_enabled", "write": "write_enabled", "send": "send_off"}

    def set_switch(self, account_id: str, kind: str, enabled: bool) -> dict:
        account = self._accounts.get(account_id)
        if account is None:
            raise KeyError("Email account not found")
        field = self.SWITCH_FIELDS[kind]
        account[field] = (not enabled) if field == "send_off" else bool(enabled)
        self._save()
        return self._masked(account)

    def set_read_enabled(self, account_id: str, enabled: bool) -> dict:
        return self.set_switch(account_id, "read", enabled)

    def append_draft(self, account_id: str, to: str, cc: str, subject: str, body: str,
                     in_reply_to: str | None = None, attachments: list | None = None) -> dict:
        """Save a draft in the account's Drafts folder. Nothing is sent."""
        account = self.get_account(account_id, decrypted=True)
        if account is None:
            raise KeyError("Email account not found")
        msg = _message(body, attachments)
        msg["From"] = account["email"]
        if to:
            msg["To"] = to
        if cc:
            msg["Cc"] = cc
        msg["Subject"] = subject
        msg["Date"] = email.utils.formatdate(localtime=True)
        if in_reply_to:
            msg["In-Reply-To"] = in_reply_to
            msg["References"] = in_reply_to
        with imaplib.IMAP4_SSL(account["imap_host"], account["imap_port"], timeout=15) as imap:
            imap.login(account["email"], decrypt(account["password_encrypted"]))
            box = _special_folder(imap, "\\drafts", _DRAFT_NAMES, "Drafts")
            status, _ = imap.append(_quoted(box), "(\\Draft \\Seen)", imaplib.Time2Internaldate(time.time()),
                                    msg.as_bytes())
            if status != "OK":
                raise ValueError("The mail server refused to save the draft")
        return {"mailbox": box}

    def modify_message(self, account_id: str, mailbox: str, uid: str, uidvalidity: str, action: str,
                       folder: str | None = None) -> dict:
        """mark_read, mark_unread, archive (move to the Archive folder), move_to_inbox, or label (copy into an existing
        folder; IMAP has no labels). Never deletes: a move uses the server's MOVE and is refused where it has none."""
        if not str(uid).isdigit() or int(uid) < 1 or not str(uidvalidity).isdigit():
            raise ValueError("Invalid message reference")
        account = self.get_account(account_id, decrypted=True)
        if account is None:
            raise KeyError("Email account not found")
        with imaplib.IMAP4_SSL(account["imap_host"], account["imap_port"], timeout=15) as imap:
            imap.login(account["email"], decrypt(account["password_encrypted"]))
            status, _ = imap.select(_quoted(mailbox), readonly=False)
            if status != "OK":
                raise ValueError("Could not open that mailbox")
            if _uidvalidity(imap) != str(uidvalidity):
                raise KeyError("This mailbox changed. List the mail again.")
            if action in ("mark_read", "mark_unread"):
                status, _ = imap.uid("store", str(uid), "+FLAGS" if action == "mark_read" else "-FLAGS", "(\\Seen)")
                if status != "OK":
                    raise ValueError("The mail server refused the change")
                return {"done": action}
            if action == "label":
                target = _existing_folder(imap, folder or "", refuse_special=True)
                status, _ = imap.uid("copy", str(uid), _quoted(target))
                if status != "OK":
                    raise ValueError("The mail server refused to copy the message")
                return {"done": action, "folder": target}
            if action in ("archive", "move_to_inbox"):
                target = "INBOX" if action == "move_to_inbox" else _special_folder(imap, "\\archive", _ARCHIVE_NAMES, "Archive")
                if target == mailbox:
                    return {"done": action, "folder": target}
                # Servers list MOVE only once signed in, and imaplib keeps the list it read before login.
                _, caps = imap.capability()
                if b"MOVE" not in b" ".join(c for c in caps or [] if isinstance(c, bytes)).upper().split():
                    raise ValueError("This mail server cannot move messages safely, so Kairos leaves it where it is")
                status, _ = imap.uid("move", str(uid), _quoted(target))
                if status != "OK":
                    raise ValueError("The mail server refused to move the message")
                return {"done": action, "folder": target}
        raise ValueError("Unknown action")

    def search_messages(self, account_id: str, *, folder: str = "inbox", text: str = "", since: Optional[date] = None,
                        unseen_only: bool = False, limit: int = 20) -> list[dict]:
        """Headers of the newest matching messages in the inbox or the Sent folder, read-only, newest first. Each row
        carries its mailbox and UIDVALIDITY, so fetch_message finds exactly this message again."""
        account = self.get_account(account_id, decrypted=True)
        if account is None:
            raise KeyError("Email account not found")
        criteria: list = []
        if unseen_only:
            criteria.append("UNSEEN")
        if since is not None:
            criteria += ["SINCE", since.strftime("%d-%b-%Y")]
        rows = []
        recheck_watch_read()
        with imaplib.IMAP4_SSL(account["imap_host"], account["imap_port"], timeout=15) as imap:
            recheck_watch_read()
            imap.login(account["email"], decrypt(account["password_encrypted"]))
            box = "INBOX" if folder == "inbox" else _sent_folder(imap)
            recheck_watch_read()
            status, _ = imap.select(_quoted(box), readonly=True)
            if status != "OK":
                raise ValueError(f"Could not open {'the inbox' if folder == 'inbox' else 'the Sent folder'}")
            validity = _uidvalidity(imap)
            text = " ".join(str(text or "").split())[:200]
            recheck_watch_read()
            if text and text.isascii():
                status, data = imap.uid("search", None, *criteria, "TEXT", _quoted(text))
            elif text:
                imap.literal = text.encode("utf-8")
                status, data = imap.uid("search", "CHARSET", "UTF-8", *criteria, "TEXT")
            else:
                status, data = imap.uid("search", None, *(criteria or ["ALL"]))
            if status != "OK":
                raise ValueError("The mail server refused the search")
            for uid in reversed(data[0].split()[-max(1, min(int(limit), 50)):]):
                recheck_watch_read()
                status, parts = imap.uid("fetch", uid, "(FLAGS BODY.PEEK[HEADER])")
                if status != "OK":
                    continue
                payload = next((p[1] for p in parts if isinstance(p, tuple) and isinstance(p[1], bytes)), None)
                if payload is None:
                    continue
                flags = b" ".join(p[0] for p in parts if isinstance(p, tuple) and isinstance(p[0], bytes))
                msg = email.message_from_bytes(payload)
                rows.append({**_watch_header(msg, uid.decode(), validity), "folder": folder, "mailbox": box,
                             "to": _decode_header(msg.get("To", ""))[:1000], "cc": _decode_header(msg.get("Cc", ""))[:1000],
                             "unread": b"\\Seen" not in flags})
        return rows

    def fetch_message(self, account_id: str, mailbox: str, uid: str, uidvalidity: str) -> dict:
        """One message's headers, plain-text body and attachment names, read-only (never marked seen). The caller
        fences it as outside content (core/email_read.py)."""
        if not str(uid).isdigit() or int(uid) < 1 or not str(uidvalidity).isdigit():
            raise ValueError("Invalid message reference")
        account = self.get_account(account_id, decrypted=True)
        if account is None:
            raise KeyError("Email account not found")
        with imaplib.IMAP4_SSL(account["imap_host"], account["imap_port"], timeout=15) as imap:
            imap.login(account["email"], decrypt(account["password_encrypted"]))
            status, _ = imap.select(_quoted(mailbox), readonly=True)
            if status != "OK":
                raise ValueError("Could not open that mailbox")
            if _uidvalidity(imap) != str(uidvalidity):
                raise KeyError("This mailbox changed. List the mail again.")
            status, data = imap.uid("fetch", str(uid), "(BODY.PEEK[]<0.524288>)")
            payload = next((p[1] for p in (data or []) if isinstance(p, tuple) and isinstance(p[1], bytes)), None)
            if status != "OK" or payload is None:
                raise KeyError("Email not found")
        msg = email.message_from_bytes(payload)
        from core.email_read import html_to_text
        plain, html, names = [], [], []
        for part in msg.walk():
            if part.is_multipart():
                continue
            filename = part.get_filename()
            if filename or part.get_content_disposition() == "attachment":
                names.append(_decode_header(filename or "attachment")[:200])
                continue
            kind = part.get_content_type()
            if kind not in ("text/plain", "text/html"):
                continue
            raw = part.get_payload(decode=True) or b""
            try:
                text = raw.decode(part.get_content_charset() or "utf-8", errors="replace")
            except LookupError:
                text = raw.decode("utf-8", errors="replace")
            (plain if kind == "text/plain" else html).append(text)
        return {**_watch_header(msg, str(uid), str(uidvalidity)), "mailbox": mailbox,
                "to": _decode_header(msg.get("To", ""))[:1000], "cc": _decode_header(msg.get("Cc", ""))[:1000],
                "body": "\n".join(plain) if plain else html_to_text("\n".join(html)), "attachments": names[:50]}

    def fetch_attachment(self, account_id: str, mailbox: str, uid: str, uidvalidity: str, which,
                         max_bytes: int) -> dict:
        """One attachment of one message, read-only: {name, mime, data}, by its number in fetch_message's list or its
        name. A message larger than max_bytes (plus room for the mail around it) is refused before it is downloaded."""
        if not str(uid).isdigit() or int(uid) < 1 or not str(uidvalidity).isdigit():
            raise ValueError("Invalid message reference")
        account = self.get_account(account_id, decrypted=True)
        if account is None:
            raise KeyError("Email account not found")
        with imaplib.IMAP4_SSL(account["imap_host"], account["imap_port"], timeout=30) as imap:
            imap.login(account["email"], decrypt(account["password_encrypted"]))
            status, _ = imap.select(_quoted(mailbox), readonly=True)
            if status != "OK":
                raise ValueError("Could not open that mailbox")
            if _uidvalidity(imap) != str(uidvalidity):
                raise KeyError("This mailbox changed. List the mail again.")
            status, data = imap.uid("fetch", str(uid), "(RFC822.SIZE)")
            lines = b" ".join(p[0] if isinstance(p, tuple) else p for p in data or [] if isinstance(p, (bytes, tuple)))
            found = re.search(rb"RFC822\.SIZE\s+(\d+)", lines)
            if status != "OK" or not found:
                raise KeyError("Email not found")
            # Base64 makes an attachment a third larger in the message than on disk.
            if int(found.group(1)) > max_bytes * 4 // 3 + 1_000_000:
                raise ValueError(f"This message is larger than the {max_bytes // (1024 * 1024)} MB Kairos reads")
            status, data = imap.uid("fetch", str(uid), "(BODY.PEEK[])")
            payload = next((p[1] for p in (data or []) if isinstance(p, tuple) and isinstance(p[1], bytes)), None)
            if status != "OK" or payload is None:
                raise KeyError("Email not found")
        msg = email.message_from_bytes(payload)
        parts = []
        for part in msg.walk():   # the same order fetch_message lists the names in
            if part.is_multipart():
                continue
            filename = part.get_filename()
            if filename or part.get_content_disposition() == "attachment":
                parts.append({"name": _decode_header(filename or "attachment")[:200], "part": part})
        from core.google_workspace import GoogleError, pick_attachment
        try:
            chosen = pick_attachment(parts[:50], which)
        except GoogleError as problem:
            raise ValueError(str(problem))
        data = chosen["part"].get_payload(decode=True) or b""
        if len(data) > max_bytes:
            raise ValueError(f"{chosen['name']} is larger than the {max_bytes // (1024 * 1024)} MB Kairos reads")
        return {"name": chosen["name"], "mime": chosen["part"].get_content_type(), "data": data}

    def send_message(self, account_id: str, to: str, subject: str, body: str,
                     in_reply_to: str | None = None, cc: str | None = None, before_send=None,
                     attachments: list | None = None, *, require_tls: bool = False) -> None:
        """`before_send` runs just before the message goes (after connecting and signing in); it raises to drop it.
        `attachments` are {name, mime, data}, already checked by core/email_attachments.py."""
        account = self.get_account(account_id, decrypted=True)
        if account is None:
            raise KeyError(f"no such account: {account_id}")
        security = account["smtp_security"]
        if require_tls and security not in ("ssl", "starttls"):
            raise ValueError("This message requires TLS.")
        tls = {"context": ssl.create_default_context()} if require_tls else {}
        password = decrypt(account["password_encrypted"])

        msg = _message(body, attachments)
        msg["From"] = account["email"]
        msg["To"] = to
        msg["Subject"] = subject
        if cc:
            msg["Cc"] = cc
        if in_reply_to:
            # Threads the reply under the original in the recipient's client.
            msg["In-Reply-To"] = in_reply_to
            msg["References"] = in_reply_to

        if security == "ssl":
            smtp = smtplib.SMTP_SSL(account["smtp_host"], account["smtp_port"], timeout=10, **tls)
        else:
            smtp = smtplib.SMTP(account["smtp_host"], account["smtp_port"], timeout=10)
        try:
            if security == "starttls":
                smtp.starttls(**tls)
            smtp.login(account["email"], password)
            recipients = [a.strip() for a in f"{to},{cc or ''}".split(",") if a.strip()]
            if before_send:
                before_send()
            hand_over(smtp, lambda: smtp.sendmail(account["email"], recipients, msg.as_string()))
        finally:
            try:        # the message is taken or refused by now: a server that hangs up here changes nothing about it
                smtp.quit()
            except OSError:
                pass


# After the whole message a server scans it before it answers; the mail standard asks for patience there.
ANSWER_SECONDS = 120


def hand_over(smtp, send) -> None:
    """`send()` is the smtp's own sendmail or send_message, with a longer wait once the message itself goes out. An answer that
    refuses it raises as always; no answer once all of it is out raises Unconfirmed, because the server may have taken it. Also the
    email connector's (core/connectors/platforms/email_imap.py)."""
    from core.email_send import Unconfirmed
    going = []
    plain_data, plain_send = getattr(smtp, "data", None), getattr(smtp, "send", None)

    def data(message):
        said = []

        def send(piece):        # first the word DATA, then, when the server says go on, the message
            if not said:
                said.append(True)
                return plain_send(piece)
            smtp.sock.settimeout(ANSWER_SECONDS)
            for start in range(0, len(piece), 65536):       # Windows takes any length at once, and a drop would go unseen
                plain_send(piece[start:start + 65536])
            going.append(True)      # its end is out; a line that drops before that leaves the server nothing it could mail
        smtp.send = send
        try:
            return plain_data(message)
        finally:
            smtp.send = plain_send
            if smtp.sock is not None:
                smtp.sock.settimeout(10)
    if plain_data and plain_send:
        smtp.data = data
    try:
        send()
    except smtplib.SMTPResponseException:       # the server's own answer: refused
        raise
    except OSError as problem:                  # a time-out, a dropped line (smtplib's own errors are OSErrors too)
        if going:
            raise Unconfirmed("The mail server did not answer after it was given the whole email, so it could not be confirmed. It may "
                              "have been sent: do not send it again before the person has checked.") from problem
        raise


_SENT_NAMES = ("Sent", "Sent Items", "Sent Mail", "Sent Messages", "[Gmail]/Sent Mail", "INBOX.Sent", "INBOX/Sent")
_LIST_LINE = re.compile(r'^\((?P<flags>[^)]*)\)\s+(?:"[^"]*"|NIL)\s+(?P<name>.+)$')


_DRAFT_NAMES = ("Drafts", "Draft", "[Gmail]/Drafts", "INBOX.Drafts", "INBOX/Drafts")
_ARCHIVE_NAMES = ("Archive", "Archives", "[Gmail]/All Mail", "INBOX.Archive", "INBOX/Archive")


def _message(body: str, attachments: list | None):
    """Plain text alone, as always; with attachments, a multipart message carrying each {name, mime, data}."""
    if not attachments:
        return MIMEText(body)
    from email.message import EmailMessage
    msg = EmailMessage()
    msg.set_content(body)
    for item in attachments:
        maintype, _, subtype = str(item.get("mime") or "application/octet-stream").partition("/")
        msg.add_attachment(item["data"], maintype=maintype or "application", subtype=subtype or "octet-stream",
                           filename=item["name"])
    return msg


def _sent_folder(imap) -> str:
    return _special_folder(imap, "\\sent", _SENT_NAMES, "Sent")


def _folders(imap) -> list[tuple[str, str]]:
    """(flags, name) for every folder the server lists."""
    recheck_watch_read()
    status, data = imap.list()
    out = []
    for line in (data or []) if status == "OK" else []:
        if not isinstance(line, bytes):
            continue
        match = _LIST_LINE.match(line.decode("utf-8", errors="replace").strip())
        if not match:
            continue
        name = match["name"].strip()
        if len(name) >= 2 and name[0] == name[-1] == '"':
            name = name[1:-1].replace('\\"', '"').replace("\\\\", "\\")
        out.append((match["flags"].lower(), name))
    return out


def _special_folder(imap, flag: str, names: tuple, label: str) -> str:
    """A special folder: the one the server flags (Sent, Drafts, Archive), else the first common name it has."""
    folders = _folders(imap)
    for flags, name in folders:
        if flag in flags:
            return name
    for wanted in names:
        found = next((n for _, n in folders if n.lower() == wanted.lower()), None)
        if found:
            return found
    raise ValueError(f"Could not find this account's {label} folder")


_NEVER_FILE_FLAGS = ("\\trash", "\\junk", "\\drafts", "\\all", "\\flagged")
_NEVER_FILE_NAMES = ("trash", "deleted", "deleted items", "deleted messages", "bin", "junk", "junk e-mail", "junk email",
                     "spam", "bulk mail", "drafts", "draft")


def _existing_folder(imap, wanted: str, refuse_special: bool = False) -> str:
    wanted = " ".join(str(wanted).split())
    found = next(((f, n) for f, n in _folders(imap) if n.lower() == wanted.lower()), None) if wanted else None
    if not found:
        raise ValueError("Name a folder this mailbox already has")
    flags, name = found
    leaf = name.replace("\\", "/").split("/")[-1].split(".")[-1].strip().lower()
    if refuse_special and (any(f in flags for f in _NEVER_FILE_FLAGS) or leaf in _NEVER_FILE_NAMES):
        raise ValueError("Kairos does not file mail into Trash, Spam or Drafts")
    return name


def _quoted(value: str) -> str:
    """An IMAP quoted string: backslashes and quotes escaped, line breaks and control characters refused."""
    if any(ord(c) < 32 for c in value):
        raise ValueError("Invalid characters")
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _uidvalidity(imap) -> str:
    _, values = imap.response("UIDVALIDITY")
    if not values or not values[0] or not values[0].strip().isdigit():
        raise ValueError("The mailbox did not provide a stable message reference")
    return values[0].decode().strip()


def _watch_header(msg, uid, validity):
    return {"uid": uid, "uidvalidity": validity, "from": _decode_header(msg.get("From", ""))[:1000],
            "to": _decode_header(msg.get("To", ""))[:1000],
            "subject": _decode_header(msg.get("Subject", ""))[:1000], "date": msg.get("Date", "")[:200],
            "message_id": msg.get("Message-ID", "")[:1000], "list_unsubscribe": bool(msg.get("List-Unsubscribe")),
            "reply_to_ids": re.findall(r"<[^<>]{1,320}>", (msg.get("In-Reply-To", "") + " " +
                                                         msg.get("References", ""))[:4000]),
            "precedence": msg.get("Precedence", "")[:100], "auto_submitted": msg.get("Auto-Submitted", "")[:100]}


def _plain_body(msg):
    texts = []
    for part in msg.walk():
        if part.get_content_type() != "text/plain" or part.get_content_disposition() == "attachment":
            continue
        payload = part.get_payload(decode=True) or b""
        try:
            text = payload.decode(part.get_content_charset() or "utf-8", errors="replace")
        except LookupError:
            text = payload.decode("utf-8", errors="replace")
        texts.append(text[:8000])
        if sum(len(t) for t in texts) >= 8000:
            break
    return "\n".join(texts)[:8000]


def _decode_header(raw: str) -> str:
    if not raw:
        return ""
    parts = decode_header(raw)
    decoded = ""
    for text, enc in parts:
        if isinstance(text, bytes):
            try:
                decoded += text.decode(enc or "utf-8", errors="replace")
            except LookupError:   # the charset name comes from the sender; never let it raise (or echo it)
                decoded += text.decode("utf-8", errors="replace")
        else:
            decoded += text
    return decoded


email_service = accounts.PerAccount(EmailService, accounts_file)
