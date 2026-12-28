"""Email attachments, both ways (field-report list item 4, 2026-12-02).

Reading: read_email_attachment (core/tool_registry.py) fetches one attachment of a message in an inbox the person turned
reading on for (the same mailboxes and daily limit as read_email, core/email_read.py). PDF, Word, Excel, PowerPoint, CSV
and plain-text files come back as text; anything else (images, archives, programs) is saved to the account's own
email_attachments folder and only its path is returned. Kairos never opens or runs a saved file; it carries Windows's
internet zone mark, anything but a viewer-only kind gets ".blocked" added to its name, and it is removed after 30 days.
Everything is outside content: the caller fences it and
marks the turn, so a send later in that turn always asks a person.

Sending: send_email and draft_email take `attachments`, each a file in the person's own folders (the chat's workspace or
vault, this account's uploads and saved attachments, a bot's own folder; never another account's or Kairos's own data)
or a Google Drive file id, downloaded through the person's own Google sign-in (Google Docs, Sheets and Slides exported
as PDF or Excel), or a OneDrive or SharePoint file through their own Microsoft sign-in (2026-12-03). Ten files, 18 MB in all. The send keeps its approval, and the card names every file with its size.
"""
from __future__ import annotations

import asyncio
import mimetypes
import os
import re
import secrets
import tempfile
import time
from contextvars import ContextVar
from pathlib import Path
from typing import Optional

from core import accounts
from core.email_read import ReadRefused

MB = 1024 * 1024
READ_MAX = 15 * MB           # one attachment read
SEND_MAX_TOTAL = 18 * MB     # every attachment of one message: Gmail takes 25 MB once base64 has grown it
SEND_MAX_FILES = 10
TEXT_CAP = 40_000            # characters of extracted text per read
OFFICE = (".docx", ".xlsx", ".pptx")
TEXT = (".txt", ".md", ".csv", ".tsv", ".json", ".xml", ".html", ".htm", ".ics", ".vcf", ".log", ".yaml", ".yml")
# A saved attachment keeps its own name only when it is one of these kinds, which open in a viewer and run nothing;
# everything else (programs, scripts, installers, links, legacy Office files and add-ins that carry macros, archives,
# help files ...) gets ".blocked" added so it no longer opens with a double-click (review S2, 2026-12-02).
KEEPS_ITS_NAME = frozenset(""".png .jpg .jpeg .gif .webp .bmp .tif .tiff .heic .pdf .txt .md .csv .tsv .json .ics .vcf
.log .docx .xlsx .pptx .mp3 .m4a .wav .ogg .mp4 .mov .webm""".split())
SAVED_DAYS = 30            # saved attachments older than this are removed the next time one is saved


class AttachmentRefused(ValueError):
    """A plain-language refusal, shown as the tool's answer."""


def size_text(size: int) -> str:
    return f"{size / MB:.1f} MB" if size >= MB else f"{max(1, round(size / 1024))} KB"


def safe_name(name) -> str:
    base = re.split(r"[\\/]", str(name or ""))[-1]
    base = re.sub(r'[\x00-\x1f\x7f<>:"|?*]', "_", base).strip(" .")
    return base[:150] or "attachment"


def _mime(name: str, declared: Optional[str] = None) -> str:
    clean = str(declared or "").split(";")[0].strip().lower()
    if re.fullmatch(r"[a-z0-9.+-]+/[a-z0-9.+-]+", clean) and clean != "application/octet-stream":
        return clean
    return mimetypes.guess_type(name)[0] or "application/octet-stream"


# -- the person's own files ------------------------------------------------------------------------------------------

def saved_dir() -> str:
    """Where read attachments that are not text land: this account's own folder."""
    return accounts.path("email_attachments")


def own_roots(session_id=None, agent_id=None) -> list[str]:
    from core import style_reference
    return style_reference.allowed_roots(session_id, agent_id) + [saved_dir()]


def own_file(raw, session_id=None, agent_id=None) -> Path:
    """The real file a path names, only inside the person's own folders, never another account's or Kairos's own data
    nor a sensitive folder (the same rules a style reference's path follows, core/style_reference.py)."""
    from core import style_reference
    roots = own_roots(session_id, agent_id)
    candidate = style_reference.real_target(raw, roots[0])
    if candidate is None:
        raise AttachmentRefused("Give the file's path exactly: no quotes, no ~, no link.")
    if not style_reference._inside(candidate, roots):
        raise AttachmentRefused(f"{safe_name(raw)} is outside your own folders. Attach files from this chat's workspace, "
                                "your vault, your uploads or saved email attachments, or from Google Drive.")
    try:
        style_reference.own_data(candidate)
    except style_reference.ReferenceError as problem:
        raise AttachmentRefused(str(problem).replace("a reference", "an email attachment"))
    if not os.path.isfile(candidate):
        raise AttachmentRefused(f"No file is at {safe_name(raw)}.")
    return Path(candidate)


# -- attaching to a send or a draft ----------------------------------------------------------------------------------

def bot_drive_refusal(owner: str, agent_id, is_admin: bool, drive_account) -> Optional[str]:
    """Why a bot may not attach a Drive file, or None (review S1): it needs its own google_drive grant, and the account
    must be one it is pinned to (a pinned bot names it). Not a bot: None."""
    if not agent_id:
        return None
    from services import bot_grants
    args = {"action": "info", **({"account": drive_account} if drive_account else {})}
    try:
        verdict = bot_grants.verdict(bot_grants.Scope(agent_id, owner, bool(is_admin)), "google_drive", args)
    except Exception:  # noqa: BLE001 - a grant that cannot be judged refuses
        return "This bot's Google Drive access could not be checked."
    if verdict.allowed:
        return None
    return (f"Attaching a Drive file needs this bot's Google Drive (google_drive) access in Access"
            f"{' for that account' if verdict.code == 'account' else ''}. {verdict.reason}").strip()


async def plan(owner: str, items, session_id=None, agent_id=None, is_admin: bool = False) -> list[dict]:
    """What will be attached, from metadata only (review N3, 2026-12-02): nothing is downloaded or read, so no file's
    bytes are held while an approval card waits. Each entry: {kind: "path"|"drive", name, size (0 when a Google Doc is
    exported at send time), source, and the real path, or the Drive file id, account id and mime type}. Refused as a
    whole when any one is not allowed or the known sizes pass the cap. `items`: a list of {"path": ...} or
    {"drive_file_id": ..., "drive_account": ...} (a bare string is a path). A bot's Drive file needs its own
    google_drive grant and account (bot_drive_refusal)."""
    if items in (None, "", []):
        return []
    if not isinstance(items, list) or len(items) > SEND_MAX_FILES:
        raise AttachmentRefused(f"attachments is a list of up to {SEND_MAX_FILES} files.")
    from core import google_workspace as google
    out, total = [], 0
    for item in items:
        item = {"path": item} if isinstance(item, str) else item
        if not isinstance(item, dict):
            raise AttachmentRefused("Each attachment is {\"path\": ...} or {\"drive_file_id\": ...}.")
        path, drive, onedrive = item.get("path"), item.get("drive_file_id"), item.get("onedrive_item_id")
        if sum(bool(v) for v in (path, drive, onedrive)) != 1 or not isinstance(path or drive or onedrive, str):
            raise AttachmentRefused("Each attachment names one path, one drive_file_id or one onedrive_item_id.")
        if onedrive:
            entry = await _plan_onedrive(owner, item, agent_id, is_admin)
        elif path:
            file = own_file(path, session_id, agent_id)
            entry = {"kind": "path", "path": str(file), "name": safe_name(file.name), "size": file.stat().st_size,
                     "source": "your files"}
        else:
            refusal = bot_drive_refusal(owner, agent_id, is_admin, item.get("drive_account"))
            if refusal:
                raise AttachmentRefused(refusal)
            try:
                ident = google.resolve_own_account(owner, item.get("drive_account"))
                info = await google.file_info(drive, ident)
            except google.GoogleError as problem:
                raise AttachmentRefused(f"Drive file {drive[:80]}: {problem}")
            mime, name = str(info.get("mimeType") or ""), safe_name(info.get("name") or "file")
            if mime in google.DRIVE_EXPORTS:
                extension = google.DRIVE_EXPORTS[mime][1]
                name, size = (name if name.lower().endswith(extension) else name + extension), 0
            elif mime.startswith("application/vnd.google-apps."):
                raise AttachmentRefused(f"{name} is a Google {mime.rsplit('.', 1)[-1]}, which can't be attached. "
                                        "Share its link instead.")
            else:
                size = int(info.get("size") or 0)
            entry = {"kind": "drive", "file_id": drive, "account": ident, "mime": mime, "name": name, "size": size,
                     "source": f"Google Drive {(google.account_info(ident) or {}).get('email') or ''}".strip()}
        total += entry["size"]
        if total > SEND_MAX_TOTAL:
            raise AttachmentRefused(f"{entry['name']} would take the attachments past {size_text(SEND_MAX_TOTAL)}.")
        out.append(entry)
    return out


def bot_onedrive_refusal(owner: str, agent_id, is_admin: bool, account) -> Optional[str]:
    """Why a bot may not attach a OneDrive or SharePoint file, or None: as for Drive, its own microsoft_files grant for
    that account. Not a bot: None."""
    if not agent_id:
        return None
    from services import bot_grants
    args = {"action": "info", **({"account": account} if account else {})}
    try:
        verdict = bot_grants.verdict(bot_grants.Scope(agent_id, owner, bool(is_admin)), "microsoft_files", args)
    except Exception:  # noqa: BLE001 - a grant that cannot be judged refuses
        return "This bot's OneDrive access could not be checked."
    if verdict.allowed:
        return None
    return (f"Attaching a OneDrive file needs this bot's Microsoft files (microsoft_files) access in Access"
            f"{' for that account' if verdict.code == 'account' else ''}. {verdict.reason}").strip()


async def _plan_onedrive(owner: str, item: dict, agent_id, is_admin: bool) -> dict:
    """A OneDrive or SharePoint file to attach, from its details only (Microsoft 365, 2026-12-03)."""
    from core import microsoft_graph as graph
    account, ident, drive = item.get("onedrive_account"), item["onedrive_item_id"], item.get("onedrive_drive_id")
    refusal = bot_onedrive_refusal(owner, agent_id, is_admin, account)
    if refusal:
        raise AttachmentRefused(refusal)
    try:
        chosen = graph.require(owner, account, "files_read")
        info = await graph.files_info(chosen, drive, ident)
    except graph.MicrosoftError as problem:
        raise AttachmentRefused(f"OneDrive file {str(ident)[:80]}: {problem}")
    if info.get("folder") or not info.get("file"):
        raise AttachmentRefused(f"{safe_name(info.get('name'))} is a folder, which can't be attached. Share its link instead.")
    return {"kind": "onedrive", "file_id": ident, "drive_id": drive, "account": chosen,
            "mime": (info.get("file") or {}).get("mimeType") or "", "name": safe_name(info.get("name") or "file"),
            "size": int(info.get("size") or 0), "source": f"OneDrive {graph.label(chosen)}".strip()}


def _changed(entry: dict, why: str) -> AttachmentRefused:
    return AttachmentRefused(f"{entry['name']} changed after the approval ({why}), so nothing was sent. Ask again to "
                             "send the file as it is now.")


async def fetch(owner: str, planned: list[dict]) -> list[dict]:
    """Read the planned files, only now (after the approval), and check each still is what the card showed: the same
    real file and size on disk, the same Drive file, account, kind and size (an exported Google Doc: within the cap).
    Returns {name, mime, data, size, source}; refuses with plain words on any difference."""
    from core import google_workspace as google
    out, total = [], 0
    for entry in planned:
        if entry["kind"] == "onedrive":
            from core import microsoft_graph as graph
            if not graph.owns(owner, entry["account"]):
                raise _changed(entry, "its Microsoft account is no longer yours to use")
            try:
                found = await graph.files_content(entry["account"], entry.get("drive_id"), entry["file_id"],
                                                  SEND_MAX_TOTAL - total)
            except graph.MicrosoftError as problem:
                raise AttachmentRefused(f"{entry['name']}: {problem}")
            if safe_name(found["name"]) != entry["name"]:
                raise _changed(entry, "it was renamed or replaced in OneDrive")
            if len(found["data"]) != entry["size"]:
                raise _changed(entry, f"it is {size_text(len(found['data']))} now, not {size_text(entry['size'])}")
            got = {"name": entry["name"], "mime": _mime(entry["name"], found["mime"]), "data": found["data"],
                   "source": entry["source"]}
        elif entry["kind"] == "path":
            try:
                data = await asyncio.to_thread(Path(entry["path"]).read_bytes)
            except OSError:
                raise _changed(entry, "it is no longer there")
            if len(data) != entry["size"]:
                raise _changed(entry, f"it is {size_text(len(data))} now, not {size_text(entry['size'])}")
            got = {"name": entry["name"], "mime": _mime(entry["name"]), "data": data, "source": entry["source"]}
        else:
            if not google.owns(owner, entry["account"]):
                raise _changed(entry, "its Google account is no longer yours to use")
            try:
                found = await google.drive_attachment(entry["file_id"], entry["account"],
                                                      max_bytes=SEND_MAX_TOTAL - total)
            except google.GoogleError as problem:
                raise AttachmentRefused(f"{entry['name']}: {problem}")
            exported = entry["mime"] in google.DRIVE_EXPORTS
            if (not exported and found["mime"] != entry["mime"]) or safe_name(found["name"]) != entry["name"]:
                raise _changed(entry, "it was renamed or replaced in Drive")
            if not exported and len(found["data"]) != entry["size"]:
                raise _changed(entry, f"it is {size_text(len(found['data']))} now, not {size_text(entry['size'])}")
            got = {"name": entry["name"], "mime": _mime(entry["name"], found["mime"]), "data": found["data"],
                   "source": entry["source"]}
        got["size"] = len(got["data"])
        total += got["size"]
        if total > SEND_MAX_TOTAL:
            raise AttachmentRefused(f"The attachments come to more than {size_text(SEND_MAX_TOTAL)}.")
        out.append(got)
    return out


# A bot's approval card is made in core/permissions.py gate_bot_call, before its handler runs, in the same task: the
# card's file list waits here for that call's handler, which sends exactly those files or refuses.
_CARD_PLAN: ContextVar = ContextVar("email_attachments_card_plan", default=None)


def _items_key(items) -> str:
    import json
    try:
        return json.dumps(items, sort_keys=True, default=str)
    except (TypeError, ValueError):
        return ""


def card_plan(agent_id, items) -> Optional[list[dict]]:
    """The file list a bot's card showed for these very attachments, taken once (None when there was none)."""
    held = _CARD_PLAN.get()
    if not held or not agent_id or held[0] != agent_id or held[1] != _items_key(items):
        return None
    _CARD_PLAN.set(None)
    return held[2]


async def collect(owner: str, items, session_id=None, agent_id=None, is_admin: bool = False) -> list[dict]:
    """plan() then fetch() at once, for a draft (nothing waits for an approval in between)."""
    return await fetch(owner, await plan(owner, items, session_id, agent_id, is_admin))


def summary(files: list[dict]) -> str:
    """What an approval card says about the files: every name, size and source (from plan(): no bytes needed)."""
    if not files:
        return ""
    total = sum(f["size"] for f in files)
    return (f"Attachments ({len(files)}, {size_text(total)} in all):\n"
            + "\n".join(f"- {f['name']} ({size_text(f['size']) if f['size'] else 'exported when sent'}, "
                        f"from {f['source']}{', id ' + f['file_id'] if f.get('file_id') else ''})" for f in files))


CARD_TEXT = 1500        # characters of the message on its card; `whole_text` opens the rest


def whole_text(body) -> Optional[list[dict]]:
    """A message its card shortens, in full, for the card's Show all."""
    return [{"label": "The whole text", "value": str(body)}] if len(str(body or "")) > CARD_TEXT else None


async def describe_send(ctx, args: dict, draft: bool = False) -> tuple[str, str]:
    """A bot's send or draft card (core/permissions.py gate_bot_call): who it goes to and every attachment with its
    size, read without downloading (a Drive file's details only when the bot may use that Drive). Never raises: what
    cannot be checked says so, and the send itself checks again. When every file is allowed, the card's own file list
    (plan()) is kept for this call, so the handler sends exactly what the card showed or refuses (card_plan)."""
    args = args if isinstance(args, dict) else {}
    lines = [f"To: {str(args.get('to') or '')[:4000]}", *([f"Cc: {str(args['cc'])[:4000]}"] if args.get("cc") else []),
             f"Subject: {str(args.get('subject') or '')[:300]}"]
    items = args.get("attachments") if isinstance(args.get("attachments"), list) else []
    _CARD_PLAN.set(None)
    planned = None
    if items:
        try:
            from core.tool_registry import _tab_task_owner
            planned = await plan(_tab_task_owner(ctx), items, getattr(ctx, "session_id", None),
                                 getattr(ctx, "agent_id", None), getattr(ctx, "is_admin", False))
        except Exception:  # noqa: BLE001 - something is refused: the lines below say which, and the send refuses it
            planned = None
    if planned:
        _CARD_PLAN.set((getattr(ctx, "agent_id", None), _items_key(items), planned))
        lines.append(summary(planned))
        items = []
    if items:
        lines.append(f"Attachments ({len(items)}):")
    for item in items[:SEND_MAX_FILES + 1]:
        item = {"path": item} if isinstance(item, str) else item if isinstance(item, dict) else {}
        try:
            if item.get("path"):
                file = own_file(item["path"], getattr(ctx, "session_id", None), getattr(ctx, "agent_id", None))
                lines.append(f"- {file.name} ({size_text(file.stat().st_size)}, from your files)")
            elif item.get("drive_file_id"):
                from core import google_workspace as google
                from core.tool_registry import _tab_task_owner
                owner = _tab_task_owner(ctx)
                if bot_drive_refusal(owner, getattr(ctx, "agent_id", None), getattr(ctx, "is_admin", False),
                                     item.get("drive_account")):
                    lines.append(f"- Drive file {safe_name(item['drive_file_id'])} (refused: this bot has no access "
                                 "to that Google Drive)")
                    continue
                ident = google.resolve_own_account(owner, item.get("drive_account"))
                info = await google.file_info(str(item["drive_file_id"]), ident)
                size = int(info.get("size") or 0)
                lines.append(f"- {safe_name(info.get('name'))} ({size_text(size) if size else 'exported when sent'}, "
                             "from Google Drive)")
            elif item.get("onedrive_item_id"):
                # As for Drive (review S1): the bot's own grant first, then the file's name and size from its details.
                from core import microsoft_graph as graph
                from core.tool_registry import _tab_task_owner
                owner = _tab_task_owner(ctx)
                if bot_onedrive_refusal(owner, getattr(ctx, "agent_id", None), getattr(ctx, "is_admin", False),
                                        item.get("onedrive_account")):
                    lines.append(f"- OneDrive file {safe_name(item['onedrive_item_id'])} (refused: this bot has no access "
                                 "to that OneDrive)")
                    continue
                chosen = graph.require(owner, item.get("onedrive_account"), "files_read")
                info = await graph.files_info(chosen, item.get("onedrive_drive_id"), str(item["onedrive_item_id"]))
                lines.append(f"- {safe_name(info.get('name'))} ({size_text(int(info.get('size') or 0))}, from OneDrive "
                             f"{graph.label(chosen)})")
            else:
                lines.append("- (not a file: it will be refused)")
        except Exception:  # noqa: BLE001 - the card still shows; the send refuses what it cannot attach
            lines.append(f"- {safe_name(item.get('path') or item.get('drive_file_id'))} (could not be checked: the send "
                         "refuses it if it is not allowed)")
    body = str(args.get("body") or "")
    lines.append("")
    lines.append(body[:CARD_TEXT])
    if draft:
        where = str(args.get("account") or "its first writable inbox")[:200]
        return f"Let this bot save an email draft in {where}", "\n".join(lines)
    return f"Let this bot send email from {str(args.get('from_account') or '')[:200]}", "\n".join(lines)


# -- reading one ------------------------------------------------------------------------------------------------------

def extract_text(name: str, data: bytes) -> Optional[str]:
    """The text of a PDF, Office, CSV or plain-text file, capped; None for anything else, or a PDF with no text layer."""
    extension = os.path.splitext(name)[1].lower()
    if extension in TEXT:
        text = data[:TEXT_CAP * 4].decode("utf-8", errors="replace")
        if extension in (".html", ".htm"):
            from core.email_read import html_to_text
            text = html_to_text(text)
        return text
    if extension not in OFFICE and extension != ".pdf":
        return None
    with tempfile.TemporaryDirectory(prefix="kairos-attachment-") as folder:
        path = Path(folder) / ("file" + extension)
        path.write_bytes(data)
        if extension == ".pdf":
            from core import attachments
            if attachments.pdfium is None:
                return None
            try:
                pdf = attachments.pdfium.PdfDocument(str(path))
            except Exception:  # noqa: BLE001 - a damaged or locked PDF is saved instead
                return None
            try:
                pages = []
                for index in range(min(len(pdf), 60)):
                    pages.append(pdf[index].get_textpage().get_text_range())
                    if sum(map(len, pages)) >= TEXT_CAP:
                        break
            finally:
                pdf.close()
            text = "\n\n".join(pages)
            return text if text.strip() else None
        import json
        from core import office_preview
        try:
            return json.dumps(office_preview.extract(path, extension, images=False), ensure_ascii=False)
        except (office_preview.PreviewUnavailable, OSError, ValueError):
            return None


def save(name: str, data: bytes) -> str:
    """Write a non-text attachment into the account's own folder under a fresh name, never overwriting, never opened.
    On Windows it carries the internet zone mark, so SmartScreen and Office's Protected View treat it as downloaded."""
    folder = saved_dir()
    os.makedirs(folder, exist_ok=True)
    _prune(folder)
    clean = safe_name(name)
    if os.path.splitext(clean)[1].lower() not in KEEPS_ITS_NAME:
        clean += ".blocked"
    path = os.path.join(folder, f"{time.strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(3)}-{clean}")
    with open(path, "xb") as handle:
        handle.write(data)
    if os.name == "nt":
        try:
            with open(path + ":Zone.Identifier", "w", encoding="ascii") as mark:
                mark.write("[ZoneTransfer]\r\nZoneId=3\r\n")
        except OSError:   # a drive without alternate streams (FAT, some network shares): the .blocked rule still holds
            pass
    return path


def _prune(folder: str) -> None:
    """Remove saved attachments older than SAVED_DAYS (review N5)."""
    cutoff = time.time() - SAVED_DAYS * 86400
    try:
        for entry in os.scandir(folder):
            if entry.is_file(follow_symlinks=False) and entry.stat(follow_symlinks=False).st_mtime < cutoff:
                os.remove(entry.path)
    except OSError:
        pass


async def read(owner: str, ref: str, which, *, account: Optional[str] = None, zip_entry=None,
               zip_extract: bool = False) -> dict:
    """One attachment of a message from list_email: its text, or where it was saved."""
    from core import email_read
    if not isinstance(ref, str) or not ref:
        raise ReadRefused("id is a message id from list_email.")
    if which in (None, ""):
        raise ReadRefused("attachment is the file's name or its number in read_email's list.")
    box = email_read._pick(owner, account, via=email_read.via_of(ref))
    email_read.spend("read")
    if box["via"] == "Microsoft":
        from core import microsoft_graph
        if not ref.startswith("m."):
            raise ReadRefused("That message id is not one list_email gave for this inbox.")
        try:
            got = await microsoft_graph.mail_attachment(box["id"], ref[2:], which, READ_MAX)
        except microsoft_graph.MicrosoftError as problem:
            raise ReadRefused(str(problem))
    elif box["via"] == "Google":
        from core import google_workspace as google
        if not ref.startswith("g."):
            raise ReadRefused("That message id is not one list_email gave for this inbox.")
        try:
            got = await google.gmail_attachment(box["id"], ref[2:], which, user=owner, max_bytes=READ_MAX)
        except google.GoogleError as problem:
            raise ReadRefused(str(problem))
    else:
        from services.email_service import email_service
        mailbox, validity, uid = email_read._parse_imap_ref(ref)
        try:
            got = await asyncio.to_thread(email_service.fetch_attachment, box["id"], mailbox, uid, validity, which,
                                          READ_MAX)
        except (OSError, ValueError, KeyError) as problem:
            raise ReadRefused(f"Could not read that attachment: {problem}")
    name, data = safe_name(got["name"]), got["data"]
    result = {"account": box["email"], "attachment": name, "size": size_text(len(data)), "type": _mime(name, got["mime"])}
    from core import host_features
    if host_features.enabled("email_zip_open"):
        from core import email_zip
        if email_zip.is_zip(name):   # listed, one text file read, or unpacked; never run (core/email_zip.py)
            result.update(await asyncio.to_thread(email_zip.answer, name, data, zip_entry, zip_extract))
            return result
    text = await asyncio.to_thread(extract_text, name, data)
    if text is not None:
        clipped = len(text) > TEXT_CAP
        result["text"] = text[:TEXT_CAP] + ("\n[cut: the rest is longer than Kairos reads at once]" if clipped else "")
        return result
    path = await asyncio.to_thread(save, name, data)
    result.update(saved_to=path, note="Not text, so it was saved to your files and not opened. Kairos never runs it. "
                                      "It can be attached to an email by this path.")
    return result
