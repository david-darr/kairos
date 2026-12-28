"""The viewer's picture tools (Designs/Chats "The viewer", approved with its tools 2026-12-18).

Five tools, each through the one permission gate (core/permissions.py) before it does anything:

- Remove background, Erase, Resize (host features chat_media_cutout for the first two, chat_media_tools for
  Resize): a new picture made from one of the chat's pictures by core/image_edit.py, on this computer, saved as a
  new generated picture. The original is never changed. The copy is recorded on the chat (`media_copies`), so the
  chat shows it right after its source, and is registered like any published file so the viewer can open it.
- Mark up and Comment (host feature chat_media_tools): the picture with the person's marks (or the area they
  marked, with its note) drawn by the viewer, staged as an attachment for the message they are writing, exactly
  like a picture they attached themselves.

Nothing here calls a model or an outside service. The surface is "chat-media:<chat>": the viewer's request opens
it for its own approval and nothing else asks there (routes/chat_media_routes.py).
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import os
import re
import time
import uuid
from pathlib import Path

from fastapi import HTTPException

from core import attachments, chat_artifacts, chat_files, host_features, image_edit, image_gen, permissions
from core.session_manager import session_manager

EDITS = {"remove_background": "chat_media_cutout", "erase": "chat_media_cutout", "resize": "chat_media_tools"}
MARKS = {"markup", "comment"}
SUFFIX = {"remove_background": "cut-out", "erase": "erased", "resize": "resized"}
TITLES = {"remove_background": "Remove the background?", "erase": "Erase the marked area?",
          "resize": "Resize the picture?", "markup": "Attach your marks?", "comment": "Attach the marked area?"}
TARGET = "chat pictures"
MAX_MARKED_BYTES = 20 * 1024 * 1024
DATA_URL = re.compile(r"data:image/png;base64,([A-Za-z0-9+/=\s]+)")


def features() -> dict[str, bool]:
    return {"reply_media": host_features.enabled("chat_reply_media"),
            "tools": host_features.enabled("chat_media_tools"),
            "cutout": host_features.enabled("chat_media_cutout"),
            "maths": host_features.enabled("chat_maths"),
            "notes": host_features.enabled("chat_note_boxes"),
            "shapes": host_features.enabled("reply_shapes")}


def surface(session_id: str) -> str:
    return f"chat-media:{session_id}"


def _require(feature: str) -> None:
    if not host_features.enabled(feature):
        raise HTTPException(404, "This picture tool is not turned on.")


def _source(session_id: str, url: str) -> tuple[Path, dict]:
    path, meta = chat_artifacts.resolve(session_id, url)
    if meta["kind"] != "image":
        raise HTTPException(400, "Only pictures can be edited here.")
    return path, meta


async def _ask(surface_name: str, tool: str, arguments: dict, description: str, is_admin: bool) -> None:
    decision = await permissions.decide(surface=surface_name, tool=f"image_{tool}", arguments=arguments,
                                        title=TITLES[tool], description=description, target=TARGET, is_admin=is_admin)
    if decision.behavior != "allow":
        raise ValueError(decision.reason or "The picture tool was not allowed.")


def copies(session_id: str) -> list[dict]:
    session = session_manager.get_session(session_id) or {}
    return list(session.get("media_copies") or [])


async def make_copy(session_id: str, tool: str, url: str, params: dict, surface_name: str, is_admin: bool) -> dict:
    """Run Remove background, Erase or Resize on one of the chat's pictures and keep the result as a new picture."""
    if tool not in EDITS:
        raise ValueError("Unknown picture tool.")
    _require(EDITS[tool])
    path, meta = _source(session_id, url)
    arguments = {"tool": tool, "picture": meta["filename"], **params}
    detail = {"resize": f"A new copy of {meta['filename']} at {params.get('width')} × {params.get('height')} pixels.",
              "erase": f"A new copy of {meta['filename']} with the marked area filled from around it.",
              "remove_background": f"A new copy of {meta['filename']} with its plain background made clear."}[tool]
    await _ask(surface_name, tool, arguments, detail + " The original stays as it is. Runs on this computer.", is_admin)
    data = path.read_bytes()
    try:
        if tool == "resize":
            out, ext = await asyncio.to_thread(image_edit.resize, data, int(params["width"]), int(params["height"]))
        elif tool == "erase":
            box = params["box"]
            out, ext = await asyncio.to_thread(image_edit.erase, data, tuple(float(v) for v in box))
        else:
            out, ext = await asyncio.to_thread(image_edit.remove_background, data)
    except image_edit.EditRefused as refused:
        raise ValueError(str(refused)) from refused
    stem = re.sub(r"[^\w.-]+", "-", Path(meta["filename"]).stem).strip("-")[:60] or "picture"
    name = f"{stem}-{SUFFIX[tool]}.{ext}"
    folder = Path(image_gen.generated_dir())
    folder.mkdir(parents=True, exist_ok=True)
    stored = f"{uuid.uuid4().hex[:12]}_{name}"
    (folder / stored).write_bytes(out)
    copy_url = f"{image_gen.GENERATED_URL_PREFIX}/{stored}"
    session_manager.register_artifact(session_id, copy_url)
    entry = {"source": url, "url": copy_url, "name": name, "tool": tool, "at": time.time()}
    session_manager.add_media_copy(session_id, entry)
    return entry


def _decode(image: str) -> bytes:
    match = DATA_URL.fullmatch(image or "")
    if not match:
        raise ValueError("The marked picture must be a PNG.")
    try:
        data = base64.b64decode(match.group(1), validate=False)
    except (binascii.Error, ValueError) as error:
        raise ValueError("The marked picture could not be read.") from error
    if len(data) > MAX_MARKED_BYTES:
        raise ValueError("The marked picture is too large.")
    image_edit.open_picture(data)
    return data


async def stage_marks(session_id: str, tool: str, url: str, image: str, label: str, note: str,
                      surface_name: str, is_admin: bool) -> dict:
    """The picture with the person's marks, staged as an attachment for their next message."""
    if tool not in MARKS:
        raise ValueError("Unknown picture tool.")
    _require("chat_media_tools")
    _path, meta = _source(session_id, url)
    try:
        data = _decode(image)
    except image_edit.EditRefused as refused:
        raise ValueError(str(refused)) from refused
    arguments = {"tool": tool, "picture": meta["filename"], **({"note": note[:500]} if note else {})}
    what = "your marks drawn on it" if tool == "markup" else "the area you marked" + (f" and your note: {note[:200]}" if note else "")
    await _ask(surface_name, tool, arguments, f"{meta['filename']} with {what}, attached to your message.", is_admin)
    stem = re.sub(r"[^\w.-]+", "-", Path(meta["filename"]).stem).strip("-")[:60] or "picture"
    staged = attachments.stage_file(f"{stem}-{'marked' if tool == 'markup' else 'area'}.png", data)
    staged["url"] = chat_files.local_url(attachments.staging_dir(), f"{staged['id']}_{staged['filename']}")
    staged["label"] = (label or meta["filename"])[:120]
    return staged


def remove_copy_file(url: str) -> None:
    """Tests only: drop a copy's file."""
    name = url.rsplit("/", 1)[-1]
    target = Path(image_gen.generated_dir()) / name
    if target.is_file():
        os.remove(target)
