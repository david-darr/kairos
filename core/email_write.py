"""Writing in the person's own inboxes (2026-11-16, David: "write means all the above"): drafts, read/unread, archive,
labels. Two tools sit on top of this module (core/tool_registry.py): draft_email and organize_email.

Same rules as reading (core/email_read.py): only the mailboxes of the Kairos user the work belongs to, and only those
whose owner turned on "Let Kairos write in this inbox" (a Google account's gmail.modify grant in Library, or an Email
tab account's switch). Nothing here sends, trashes or deletes: a draft waits in Drafts, and moving mail uses the
server's own MOVE (or Gmail labels), so a message is never lost.
"""
from __future__ import annotations

import asyncio
from typing import Optional

from core.email_read import ReadRefused, _parse_imap_ref, _pick, spend, via_of

ACTIONS = ("mark_read", "mark_unread", "archive", "move_to_inbox", "label", "unlabel")
_GMAIL_CHANGE = {"mark_read": ([], ["UNREAD"]), "mark_unread": (["UNREAD"], []),
                 "archive": ([], ["INBOX"]), "move_to_inbox": (["INBOX"], [])}


def _addresses(value, label: str) -> list[str]:
    from core.email_send import _addresses as check
    try:
        return check(value, label)
    except ValueError as problem:
        raise ReadRefused(str(problem))


def _text(value, name: str, limit: int) -> str:
    if value is None:
        return ""
    if not isinstance(value, str) or len(value) > limit or any(c in value for c in "\r\n\x00") and name == "subject":
        raise ReadRefused(f"{name} is text up to {limit} characters" + (" on one line." if name == "subject" else "."))
    return value


async def draft(user: str, *, account: Optional[str] = None, to=None, cc=None, subject=None, body=None,
                reply_to: Optional[str] = None, draft_id: Optional[str] = None, attachments=None) -> dict:
    """Save a draft (or replace a Gmail draft). With reply_to (an id from list_email) it answers that message.
    `attachments` are already-checked {name, mime, data} (core/email_attachments.py collect)."""
    to_list, cc_list = _addresses(to, "recipient"), _addresses(cc, "CC")
    subject, body = _text(subject, "subject", 300), _text(body, "body", 50_000)
    if not body.strip() and not subject.strip():
        raise ReadRefused("A draft needs a subject or a body.")
    from core import safety_controls
    try:   # the blocked-recipient list holds drafts too (field report item 41)
        safety_controls.check_recipients(to_list + cc_list, user=user, what="draft")
    except safety_controls.Blocked as problem:
        raise ReadRefused(str(problem))
    box = _pick(user, account, via=via_of(reply_to), kind="write")
    spend("write")
    if box["via"] == "Microsoft":
        from core import microsoft_graph
        if reply_to and not reply_to.startswith("m."):
            raise ReadRefused("That message id is not one list_email gave for this inbox.")
        try:
            result = await microsoft_graph.mail_draft(box["id"], to=to_list, cc=cc_list, subject=subject, body=body,
                                                      reply_to_id=reply_to[2:] if reply_to else None, draft_id=draft_id,
                                                      attachments=attachments)
        except microsoft_graph.MicrosoftError as problem:
            raise ReadRefused(str(problem))
        return {"account": box["email"], "draft_id": result.get("draft_id"), "saved_in": "Outlook Drafts",
                **({"attached": [a["name"] for a in attachments]} if attachments else {})}
    if box["via"] == "Google":
        from core import google_workspace as google
        if reply_to and not reply_to.startswith("g."):
            raise ReadRefused("That message id is not one list_email gave for this inbox.")
        try:
            result = await google.gmail_draft(box["id"], to=to_list, cc=cc_list, subject=subject, body=body,
                                              reply_to_id=reply_to[2:] if reply_to else None, draft_id=draft_id, user=user,
                                              attachments=attachments)
        except google.GoogleError as problem:
            raise ReadRefused(str(problem))
        return {"account": box["email"], "draft_id": result.get("draft_id"), "saved_in": "Gmail Drafts",
                **({"attached": [a["name"] for a in attachments]} if attachments else {})}
    if draft_id:
        raise ReadRefused("Replacing a draft works on Gmail and Outlook only. Save a new draft instead.")
    from services.email_service import email_service
    in_reply_to = None
    if reply_to:
        mailbox, validity, uid = _parse_imap_ref(reply_to)
        try:
            original = await asyncio.to_thread(email_service.fetch_message, box["id"], mailbox, uid, validity)
        except (OSError, ValueError, KeyError) as problem:
            raise ReadRefused(f"Could not find the message to reply to: {problem}")
        in_reply_to = original.get("message_id") or None
    try:
        result = await asyncio.to_thread(email_service.append_draft, box["id"], ", ".join(to_list), ", ".join(cc_list),
                                         subject, body, in_reply_to, attachments)
    except (OSError, ValueError, KeyError) as problem:
        raise ReadRefused(f"Could not save the draft: {problem}")
    return {"account": box["email"], "saved_in": result["mailbox"],
            **({"attached": [a["name"] for a in attachments]} if attachments else {})}


async def organize(user: str, ref: str, action: str, *, account: Optional[str] = None,
                   label: Optional[str] = None) -> dict:
    """mark_read, mark_unread, archive, move_to_inbox, label or unlabel one message. Never trash, never delete."""
    if action not in ACTIONS:
        raise ReadRefused("action is one of " + ", ".join(ACTIONS) + ".")
    if not isinstance(ref, str) or not ref:
        raise ReadRefused("id is a message id from list_email.")
    if action in ("label", "unlabel") and not (isinstance(label, str) and label.strip() and len(label) <= 200):
        raise ReadRefused("label names an existing label (Gmail) or folder (Email tab).")
    box = _pick(user, account, via=via_of(ref), kind="write")
    spend("write")
    if box["via"] == "Microsoft":
        from core import microsoft_graph
        if not ref.startswith("m."):
            raise ReadRefused("That message id is not one list_email gave for this inbox.")
        try:
            await microsoft_graph.mail_modify(box["id"], ref[2:], action, label)
        except microsoft_graph.MicrosoftError as problem:
            raise ReadRefused(str(problem))
        return {"account": box["email"], "done": action}
    if box["via"] == "Google":
        from core import google_workspace as google
        if not ref.startswith("g."):
            raise ReadRefused("That message id is not one list_email gave for this inbox.")
        try:
            if action in _GMAIL_CHANGE:
                add, remove = _GMAIL_CHANGE[action]
            else:
                labels = await google.gmail_labels(box["id"], user=user)
                wanted = " ".join(label.split()).lower()
                match = next((l for l in labels if l["name"].lower() == wanted or l["id"].lower() == wanted), None)
                if match is None or match["id"] in ("TRASH", "SPAM", "DRAFT", "SENT"):
                    raise ReadRefused(f"{label} is not a label Kairos can use in this inbox.")
                add, remove = ([match["id"]], []) if action == "label" else ([], [match["id"]])
            await google.gmail_modify(box["id"], ref[2:], add=add, remove=remove, user=user)
        except google.GoogleError as problem:
            raise ReadRefused(str(problem))
        return {"account": box["email"], "done": action}
    if action == "unlabel":
        raise ReadRefused("Email tab accounts have folders, not labels: use move_to_inbox or archive instead.")
    from services.email_service import email_service
    mailbox, validity, uid = _parse_imap_ref(ref)
    try:
        result = await asyncio.to_thread(email_service.modify_message, box["id"], mailbox, uid, validity, action, label)
    except (OSError, ValueError, KeyError) as problem:
        raise ReadRefused(f"Could not change that message: {problem}")
    return {"account": box["email"], **result}
