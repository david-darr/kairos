"""Emailed zip files, opened safely (a user's field report, 2.4.0; host feature `email_zip_open`, off by default).

read_email_attachment on a .zip lists what is inside; with `zip_entry` it reads one text file from it, and with
`zip_extract` it unpacks the zip into the account's own email_attachments folder. Nothing inside is ever opened or run:
every unpacked file that is not a viewer-only kind gets ".blocked" added, as a saved attachment does
(core/email_attachments.py), and carries Windows's internet zone mark.

Limits, checked from the zip's own directory before a byte is unpacked and again while unpacking (a directory can lie):
at most MAX_ENTRIES files, MAX_TOTAL unpacked bytes, MAX_ENTRY per file and MAX_RATIO packed-to-unpacked, so a
zip bomb is refused. A name that is absolute, has a drive, climbs with "..", or is a link is skipped and named. An
encrypted file is skipped. A zip inside the zip is listed and saved, never opened. Everything read from the zip is
outside content: the caller fences it and marks the turn (core/tool_registry.py `_email_read_answer`).
"""
from __future__ import annotations

import io
import os
import re
import secrets
import stat
import time
import zipfile
from typing import Optional

from core.email_read import ReadRefused

FEATURE = "email_zip_open"
MB = 1024 * 1024
MAX_ENTRIES = 500
MAX_TOTAL = 200 * MB       # every file unpacked
MAX_ENTRY = 50 * MB        # one file unpacked
MAX_RATIO = 100            # unpacked size over packed size, per file
LIST_SHOWN = 200           # names shown in one listing


def is_zip(name: str) -> bool:
    return os.path.splitext(str(name or ""))[1].lower() == ".zip"


def _unsafe_path(name: str) -> Optional[str]:
    """Why an entry's name cannot be unpacked where it says, or None."""
    clean = name.replace("\\", "/")
    if clean.startswith("/") or re.match(r"^[a-zA-Z]:", clean):
        return "an absolute path"
    if any(part == ".." for part in clean.split("/")):
        return "a path that climbs out of the folder"
    if "\x00" in clean or ":" in clean:
        return "a name Windows cannot keep safely"
    return None


def _is_link(info: zipfile.ZipInfo) -> bool:
    return stat.S_ISLNK(info.external_attr >> 16)


def _open(data: bytes) -> zipfile.ZipFile:
    try:
        return zipfile.ZipFile(io.BytesIO(data))
    except (zipfile.BadZipFile, ValueError, OSError):
        raise ReadRefused("That file is not a zip Kairos can read (damaged, or not really a zip).")


def inspect(data: bytes) -> dict:
    """The zip's files and the ones that will be skipped, or a refusal when the zip as a whole breaks a limit."""
    with _open(data) as archive:
        infos = archive.infolist()
        files = [info for info in infos if not info.is_dir()]
        if len(files) > MAX_ENTRIES:
            raise ReadRefused(f"Not opened: the zip holds {len(files)} files; Kairos opens at most {MAX_ENTRIES}.")
        total = sum(max(0, info.file_size) for info in files)
        if total > MAX_TOTAL:
            raise ReadRefused(f"Not opened: unpacked it would be {total // MB} MB; Kairos unpacks at most "
                              f"{MAX_TOTAL // MB} MB.")
        entries, skipped = [], []
        for info in files:
            why = _skip_reason(info)
            if why:
                skipped.append({"name": info.filename[:200], "why": why})
            else:
                entries.append({"name": info.filename[:200], "size": info.file_size,
                                **({"note": "a zip inside the zip: listed and saved, never opened"}
                                   if is_zip(info.filename) else {})})
        return {"files": len(files), "unpacked_size": total, "entries": entries, "skipped": skipped}


def _skip_reason(info: zipfile.ZipInfo) -> Optional[str]:
    if _is_link(info):
        return "a link"
    unsafe = _unsafe_path(info.filename)
    if unsafe:
        return unsafe
    if info.flag_bits & 0x1:
        return "encrypted"
    if info.file_size > MAX_ENTRY:
        return f"larger than {MAX_ENTRY // MB} MB unpacked"
    if info.file_size > max(1, info.compress_size) * MAX_RATIO and info.file_size > MB:
        return "packed too tightly to be ordinary (a zip bomb guard)"
    return None


def _read_capped(archive: zipfile.ZipFile, info: zipfile.ZipInfo) -> bytes:
    """One entry's bytes, stopped at its declared size and MAX_ENTRY, whatever the stream really holds."""
    cap = min(info.file_size, MAX_ENTRY)
    with archive.open(info) as stream:
        data = stream.read(cap + 1)
    if len(data) > cap:
        raise ReadRefused(f"Not read: {info.filename[:120]} unpacks larger than its zip says.")
    return data


def _find(archive: zipfile.ZipFile, wanted) -> zipfile.ZipInfo:
    files = [info for info in archive.infolist() if not info.is_dir()]
    text = str(wanted or "").strip()
    if text.isdigit() and 1 <= int(text) <= len(files):
        return files[int(text) - 1]
    for info in files:
        if info.filename == text or info.filename.replace("\\", "/").split("/")[-1] == text:
            return info
    raise ReadRefused("No file of that name in the zip. List it first (read the attachment without zip_entry).")


def read_entry(data: bytes, wanted) -> dict:
    """One file from inside the zip: its text when it is a text kind, else it is saved, never opened."""
    from core import email_attachments
    inspect(data)   # the whole-zip limits first
    with _open(data) as archive:
        info = _find(archive, wanted)
        why = _skip_reason(info)
        if why:
            raise ReadRefused(f"Not read: {info.filename[:120]} is {why}.")
        if is_zip(info.filename):
            raise ReadRefused("That is a zip inside the zip; Kairos does not open nested zips. Unpack the outer zip "
                              "with zip_extract and it is saved as a file.")
        body = _read_capped(archive, info)
    name = email_attachments.safe_name(info.filename)
    result = {"zip_entry": info.filename[:200], "size": email_attachments.size_text(len(body))}
    text = email_attachments.extract_text(name, body)
    if text is not None:
        clipped = len(text) > email_attachments.TEXT_CAP
        result["text"] = text[:email_attachments.TEXT_CAP] + ("\n[cut: the rest is longer than Kairos reads at once]"
                                                              if clipped else "")
        return result
    result.update(saved_to=email_attachments.save(name, body),
                  note="Not text, so it was saved to your files and not opened. Kairos never runs it.")
    return result


def extract(data: bytes, zip_name: str) -> dict:
    """Unpack every safe file into a fresh folder of the account's own email_attachments, keeping the zip's folders.
    Never overwrites; nothing is opened or run."""
    from core import email_attachments
    listing = inspect(data)
    root = email_attachments.saved_dir()
    os.makedirs(root, exist_ok=True)
    base = os.path.splitext(email_attachments.safe_name(zip_name))[0] or "zip"
    folder = os.path.join(root, f"{time.strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(3)}-{base}")
    os.makedirs(folder)
    real_root = os.path.realpath(folder)
    written, skipped, total = [], list(listing["skipped"]), 0
    with _open(data) as archive:
        for info in archive.infolist():
            if info.is_dir() or _skip_reason(info):
                continue
            body = _read_capped(archive, info)
            total += len(body)
            if total > MAX_TOTAL:
                skipped.append({"name": info.filename[:200], "why": f"past the {MAX_TOTAL // MB} MB unpack limit"})
                break
            parts = [email_attachments.safe_name(part) for part in info.filename.replace("\\", "/").split("/") if part]
            leaf = parts[-1] if parts else "file"
            if os.path.splitext(leaf)[1].lower() not in email_attachments.KEEPS_ITS_NAME:
                leaf += ".blocked"
            target = os.path.join(folder, *parts[:-1], leaf)
            if not os.path.realpath(target).startswith(real_root + os.sep):
                skipped.append({"name": info.filename[:200], "why": "a path outside the folder"})
                continue
            os.makedirs(os.path.dirname(target), exist_ok=True)
            try:
                with open(target, "xb") as handle:
                    handle.write(body)
            except FileExistsError:
                skipped.append({"name": info.filename[:200], "why": "a second file of the same name"})
                continue
            _mark_downloaded(target)
            written.append(os.path.relpath(target, folder).replace("\\", "/"))
    return {"unpacked_to": folder, "files": written[:LIST_SHOWN], "file_count": len(written), "skipped": skipped,
            "note": "Unpacked into your files and not opened. Kairos never runs anything from a zip; programs and "
                    "scripts got .blocked added."}


def _mark_downloaded(path: str) -> None:
    if os.name != "nt":
        return
    try:
        with open(path + ":Zone.Identifier", "w", encoding="ascii") as mark:
            mark.write("[ZoneTransfer]\r\nZoneId=3\r\n")
    except OSError:
        pass


def answer(name: str, data: bytes, zip_entry=None, zip_extract: bool = False) -> dict:
    """What read_email_attachment returns for a zip, with the flag on."""
    if zip_entry not in (None, ""):
        return read_entry(data, zip_entry)
    if zip_extract:
        return extract(data, name)
    listing = inspect(data)
    shown = listing["entries"][:LIST_SHOWN]
    return {"zip": {"files": listing["files"], "unpacked_size": listing["unpacked_size"], "entries": shown,
                    "skipped": listing["skipped"],
                    **({"more": len(listing["entries"]) - len(shown)} if len(listing["entries"]) > len(shown) else {})},
            "note": "A zip: listed, not opened. Read one text file with zip_entry (its name or number), or unpack it "
                    "into the person's files with zip_extract=true. Nothing in it is ever run."}
