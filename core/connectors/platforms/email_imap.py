"""Email: read new mail over IMAP, reply over SMTP. Reference: Hermes
plugins/platforms/email (MIT).

From addresses are easy to forge, so an allowed address only counts when
the person's own mail server vouched for it: the topmost
Authentication-Results header, under that server's name, must show
dmarc=pass for the address's domain (_verified). A header further down came
with the mail and says nothing. Gmail, Outlook and Fastmail all add it."""
import asyncio
import email
import imaplib
import re
import smtplib
import ssl
import uuid
from email.message import EmailMessage
from email.utils import getaddresses, parseaddr
from typing import Optional

from core.connectors import register
from core.connectors.base import Connector, ConnectorError, Field, Inbound
from core.mail_utils import message_time

_QUOTE_START = re.compile(r"^(On .+wrote:|-----Original Message-----|From: .+)$", re.MULTILINE)
SMTP_SECONDS = 30    # for each answer; the one after the whole message gets longer (services/email_service.py hand_over)
SEP = "\x1f"  # conversation = address, subject and message ID, kept together


# Providers whose results carry another name than their IMAP server's. "" is a header without a name (Microsoft's form).
_RESULTS_NAMES = {
    "gmail.com": ("google.com",), "googlemail.com": ("google.com",), "fastmail.com": ("messagingengine.com",),
    "me.com": ("icloud.com",), "aol.com": ("yahoo.com",), "gmx.com": ("gmx.net",), "zoho.com": ("zohomail.com",),
    "zoho.eu": ("zohomail.eu",), "yandex.com": ("yandex.net", "yandex.ru"), "yandex.ru": ("yandex.net",),
    "office365.com": ("",), "office.com": ("",), "outlook.com": ("",), "hotmail.com": ("",),
    "127.0.0.1": ("protonmail.ch",), "localhost": ("protonmail.ch",),   # Proton Mail Bridge
}
_RESULT = re.compile(r"([a-z0-9-]+)\s*(?:/\s*\d+\s*)?=\s*([a-z]+)")
_HEADER_FROM = re.compile(r"header\.from\s*=\s*([^\s;]+)")


def _base(host: str) -> str:
    """The domain a server's name belongs to: imap.mail.example.com -> example.com, mail.example.co.uk -> example.co.uk."""
    if re.fullmatch(r"[\d.]+", host):
        return host
    labels = host.split(".")
    return ".".join(labels[-3:] if len(labels) > 2 and len(labels[-1]) == 2 and labels[-2] in ("co", "com", "net", "org", "ac", "gov", "edu")
                    else labels[-2:])


def _within(name: str, domain: str) -> bool:
    return name == domain or name.endswith("." + domain)


def _parts(header: str) -> Optional[list[str]]:
    """The header split at its semicolons, without comments and with quoted text blanked: a sender's own words can stand
    in either. None when it is not well formed."""
    parts, depth, quoted, skip = [""], 0, False, False
    for char in header:
        if skip:
            skip = False
        elif char == "\\" and (quoted or depth):
            skip = True
        elif quoted:
            quoted = char != '"'
        elif char == '"' and not depth:
            quoted = True
            parts[-1] += '"'
        elif char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth < 0:
                return None
        elif not depth:
            if char == ";":
                parts.append("")
            else:
                parts[-1] += char
    return None if depth or quoted else [part.strip().lower() for part in parts]


def _verified(message, own_names: tuple) -> bool:
    """Whether the person's mail server says the From address is real. Only its topmost results count, or, on iCloud, which
    writes one header for each check, its topmost DMARC one above the next Received line."""
    senders = message.get_all("From") or []
    addresses = [address for _, address in getaddresses([str(value) for value in senders]) if address]
    if len(senders) != 1 or len(addresses) != 1 or "@" not in addresses[0]:
        return False
    domain, started = addresses[0].rsplit("@", 1)[1].lower(), False
    for header, value in message.items():
        if header.lower() == "received" and started:
            return False
        if header.lower() != "authentication-results":
            continue
        started = True
        parts = _parts(str(value))
        if not parts:
            return False
        name = "" if "=" in parts[0] else (parts[0].split() or [""])[0]
        if not any(_within(name, own) if own else not name for own in own_names):
            return False
        results = [(found.group(1), found.group(2), part) for part in (parts if not name else parts[1:])
                   if (found := _RESULT.match(part))]
        dmarc = [(outcome, part) for method, outcome, part in results if method == "dmarc"]
        if not dmarc and _within(name, "icloud.com"):
            continue
        if len(dmarc) != 1 or dmarc[0][0] != "pass":
            return False
        said = _HEADER_FROM.search(dmarc[0][1])
        said = said.group(1).rsplit("@", 1)[-1] if said else domain
        return _within(domain, said) or _within(said, domain)
    return False


def _body(message) -> tuple[str, list]:
    text, files = "", []
    for part in message.walk() if message.is_multipart() else [message]:
        if part.get_content_maintype() == "multipart":
            continue
        filename = part.get_filename()
        if filename:
            files.append((filename, part.get_payload(decode=True) or b""))
        elif part.get_content_type() == "text/plain" and not text:
            payload = part.get_payload(decode=True) or b""
            text = payload.decode(part.get_content_charset() or "utf-8", errors="replace")
    return text, files


def split_reply(text: str) -> tuple[str, str]:
    """(what they wrote, what they quoted)."""
    match = _QUOTE_START.search(text)
    head, quoted = (text[:match.start()], text[match.start():]) if match else (text, "")
    fresh = "\n".join(line for line in head.splitlines() if not line.startswith(">")).strip()
    quoted += "\n" + "\n".join(line[1:].strip() for line in head.splitlines() if line.startswith(">"))
    return fresh, quoted.strip()


@register
class Email(Connector):
    kind = "email"
    label = "Email"
    description = "An inbox Kairos reads and answers. Use a dedicated address, not your main one."
    docs_url = "https://support.google.com/mail/answer/185833"
    message_limit = 50000
    target_field = "default_to"
    sender_help = ("Email addresses allowed to write to Kairos, one per line. Only mail your own mail server marked "
                   "DMARC-pass counts, so a forged sender is ignored.")
    fields = (
        Field("address", "Email address", placeholder="jarvis@example.com"),
        Field("password", "Password or app password", secret=True, help="Gmail: an app password."),
        Field("imap_host", "IMAP server", placeholder="imap.gmail.com"),
        Field("imap_port", "IMAP port", kind="number", default="993", required=False),
        Field("smtp_host", "SMTP server", placeholder="smtp.gmail.com"),
        Field("smtp_port", "SMTP port", kind="number", default="465", required=False,
              help="465 for SSL, 587 for STARTTLS."),
        Field("poll_seconds", "Check every (seconds)", kind="number", default="60", required=False),
        Field("default_to", "Send notifications to", required=False, placeholder="you@example.com"),
        Field("results_name", "Your mail server's name in Authentication-Results", required=False, placeholder="mx.example.com", host=True,
              help="Only if mail from an allowed sender is ignored: the first word of the topmost Authentication-Results header."),
    )

    def _own_names(self) -> tuple:
        """The names this mailbox's server signs its results with."""
        given = self.setting("results_name").strip().lower()
        if given:
            return (given,)
        host = self.setting("imap_host").strip().lower().rstrip(".")
        known = _RESULTS_NAMES.get(_base(host))
        return known if known else (_base(host), *([d] if (d := self.setting("address").rpartition("@")[2].strip().lower()) else []))

    async def run(self) -> None:
        interval = max(15, int(self.setting("poll_seconds", "60") or 60))
        while True:
            for inbound in await asyncio.to_thread(self._fetch_new):
                await self.hub.receive(self, inbound)
            await asyncio.sleep(interval)

    def _imap(self):
        return imaplib.IMAP4_SSL(self.setting("imap_host"), int(self.setting("imap_port", "993") or 993),
                                 ssl_context=ssl.create_default_context())

    def _fetch_new(self) -> list[Inbound]:
        found = []
        with self._imap() as box:
            box.login(self.setting("address"), self.setting("password"))
            box.select("INBOX")
            status, data = box.search(None, "UNSEEN")
            if status != "OK":
                raise ConnectorError("Searching the inbox failed")
            for number in (data[0] or b"").split():
                status, parts = box.fetch(number, "(RFC822)")
                if status != "OK" or not parts or not isinstance(parts[0], tuple):
                    continue
                message = email.message_from_bytes(parts[0][1])
                address = parseaddr(message.get("From", ""))[1].lower()
                text, files = _body(message)
                fresh, quoted = split_reply(text)
                subject = message.get("Subject", "")
                # Unverified mail gets an address the allow list can never
                # contain, so it is ignored (or, on an open inbox, still
                # never reaches an agent).
                sender = address if _verified(message, self._own_names()) else f"unverified:{address}"
                found.append(Inbound(conversation=SEP.join([address, subject, message.get("Message-ID", "")]),
                                     sender=sender, text=fresh, attachments=files, replying_to=quoted,
                                     sender_name=parseaddr(message.get("From", ""))[0],
                                     message_id=message.get("Message-ID", ""),
                                     thread_id=(message.get("References", "").split() or [message.get("In-Reply-To") or message.get("Message-ID", "")])[0],
                                     sent_at=message_time(message.get("Date"))))
        return found

    async def send(self, conversation: str, text: str) -> None:
        await asyncio.to_thread(self._smtp_send, conversation, text)

    def _smtp_send(self, conversation: str, text: str) -> None:
        to, subject, in_reply_to = (conversation.split(SEP) + ["", ""])[:3]
        message = EmailMessage()
        message["From"] = self.setting("address")
        message["To"] = to
        message["Subject"] = subject if subject.lower().startswith("re:") else (f"Re: {subject}" if subject else "From Kairos")
        message["Message-ID"] = f"<{uuid.uuid4().hex}@jarvis>"
        if in_reply_to:
            message["In-Reply-To"] = in_reply_to
            message["References"] = in_reply_to
        message.set_content(text)
        port = int(self.setting("smtp_port", "465") or 465)
        context = ssl.create_default_context()
        from services.email_service import hand_over
        host, taken = self.setting("smtp_host"), False
        try:
            with (smtplib.SMTP_SSL(host, port, timeout=SMTP_SECONDS, context=context) if port == 465
                  else smtplib.SMTP(host, port, timeout=SMTP_SECONDS)) as server:
                if port != 465:
                    server.starttls(context=context)
                server.login(self.setting("address"), self.setting("password"))
                hand_over(server, lambda: server.send_message(message))
                taken = True
        except OSError:     # one that comes at the goodbye changes nothing about a message the server has taken
            if not taken:
                raise
