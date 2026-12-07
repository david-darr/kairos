"""Send bounded tool excerpts and previews while retaining chat-scoped originals."""
from dataclasses import replace
from hashlib import sha256
from pathlib import Path
import io
import logging
import os
import tempfile
import time

from fastapi import HTTPException
from PIL import Image

from core import accounts, chat_files, computer_history
from core.untrusted import wrap_untrusted

TEXT_LIMIT = 16_000
IMAGE_LIMIT = 3
PREVIEW_SIZE = (1280, 960)
PREVIEW_BYTES = 160_000
# Tools that already page their own text (an offset and "read on"): cutting a page again would break that contract.
SELF_PAGED = frozenset({"read_tool_result", "make_read"})
# A saved original lives as long as a chat that saved it in the last 30 days still exists (review N1).
RETENTION_SECONDS = 30 * 86400
GRACE_SECONDS = 600         # a file written moments ago may not be recorded on its chat yet
SWEEP_EVERY_SECONDS = 86400
_last_sweep: dict[str, float] = {}
logger = logging.getLogger(__name__)


def _save(session_id, content, suffix):
    root = Path(accounts.path("tool_results")).resolve()
    name = f"{sha256(content).hexdigest()}.{suffix}"
    root.mkdir(parents=True, exist_ok=True)
    target = root / name
    if not target.exists():
        with tempfile.NamedTemporaryFile(dir=root, delete=False) as stream:
            staged = Path(stream.name)
            stream.write(content)
        try:
            os.replace(staged, target)
        finally:
            staged.unlink(missing_ok=True)
    else:
        os.utime(target)  # in use again: the sweep's grace starts over
    # Its own kind of chat file: resolvable by this chat's model, never listed in Files, the library or exports.
    chat_files.record_local(session_id, str(root), name, "tool_result", f"Tool result {name[:8]}.{suffix}")
    if time.time() - _last_sweep.get(str(root), 0) > SWEEP_EVERY_SECONDS:
        sweep()
    return chat_files.local_url(str(root), name)


def sweep(now=None) -> int:
    """Removes this account's saved originals that no existing chat recorded in the last RETENTION_SECONDS: a
    deleted chat's results go with it (unless another chat saved the same bytes; a chat in Recently deleted still owns
    its results until it is removed for good), and every result expires after 30 days. Run at startup, daily from _save(), and when a chat is deleted. Never raises."""
    from core import session_manager_store as store
    now = time.time() if now is None else now
    try:
        root = Path(accounts.path("tool_results")).resolve()
        _last_sweep[str(root)] = now
        if not root.is_dir():
            return 0
        keep = {entry.get("path") for doc in store.session_docs(include_trashed=True) for entry in doc.get("chat_files") or []
                if entry.get("root") == str(root) and (entry.get("created_at") or 0) > now - RETENTION_SECONDS}
        removed = 0
        for path in root.iterdir():
            if path.name in keep or not path.is_file():
                continue
            try:
                if now - path.stat().st_mtime < GRACE_SECONDS:
                    continue
                path.unlink()
                removed += 1
            except OSError:
                continue
        return removed
    except Exception:
        logger.exception("could not sweep saved tool results")
        return 0


def bounded(result, ctx, *, name):
    from core.tool_registry import ToolResult

    if name in SELF_PAGED or not ctx.session_id:
        return result
    try:
        if isinstance(result, str):
            return _text(result, ctx)
        urls, previews = [], []
        for data in result.images:
            suffix = "png" if data.startswith(b"\x89PNG") else "jpg"
            urls.append(_save(ctx.session_id, data, suffix))
            if len(previews) < IMAGE_LIMIT:
                preview = _preview(data)
                if preview:
                    previews.append(preview)
        text = _text(result.text, ctx)
        if urls:
            text += "\nOriginal images (use read_tool_result for detail): " + ", ".join(urls)
        return replace(result, text=text, images=previews)
    except (OSError, ValueError, HTTPException, KeyError, Image.DecompressionBombError):
        # Failure to retain a result must not silently discard its only copy.
        return result


def _preview(data):
    """What the model sees: the image itself when small, else a JPEG. An image already within PREVIEW_SIZE keeps its pixel size, so coordinates the model
    reads off it (a 1280x800 computer screenshot, say) still land where it points; only larger ones shrink."""
    try:
        with Image.open(io.BytesIO(data)) as source:
            fits = source.width <= PREVIEW_SIZE[0] and source.height <= PREVIEW_SIZE[1]
    except (OSError, ValueError, Image.DecompressionBombError):
        return None
    if fits and len(data) <= PREVIEW_BYTES:
        return data  # already small: re-encoding would only lose detail (and can grow a small PNG)
    return computer_history.jpeg(data, PREVIEW_SIZE, None if fits else PREVIEW_BYTES)


def _text(text, ctx):
    if len(text) <= TEXT_LIMIT:
        return text
    url = _save(ctx.session_id, text.encode("utf-8"), "txt")
    if ctx.turn_taint:
        ctx.turn_taint.mark("tool result excerpt")
    return (wrap_untrusted("tool result excerpt", text[:TEXT_LIMIT])
            + f"\nFull result: {url}. Use read_tool_result with this reference and an offset.")


def read(ctx, reference, offset, crop):
    from core.tool_registry import ToolResult

    if not ctx.session_id or not reference.startswith("/chat-files/"):
        return "Tool result is unavailable in this chat."
    try:
        file_id = reference.removeprefix("/chat-files/")
        path = chat_files.resolve_local(ctx.session_id, file_id)
        if path.parent != Path(accounts.path("tool_results")).resolve():
            return "Tool result is unavailable in this chat."
        record = chat_files.local_record(ctx.session_id, file_id) or {}
        if (record.get("created_at") or 0) <= time.time() - RETENTION_SECONDS:
            return "This saved tool result has expired (they are kept for 30 days). Run the tool again if it is still needed."
        if ctx.turn_taint:
            ctx.turn_taint.mark("saved tool result")
        if path.suffix == ".txt":
            with path.open(encoding="utf-8") as stream:
                remaining = offset
                while remaining:
                    segment = stream.read(min(TEXT_LIMIT, remaining))
                    if not segment:
                        break
                    remaining -= len(segment)
                text = stream.read(TEXT_LIMIT + 1)
            more = f"\nNext offset: {offset + TEXT_LIMIT}." if len(text) > TEXT_LIMIT else ""
            return wrap_untrusted("saved tool result", text[:TEXT_LIMIT]) + more
        data = path.read_bytes()
        if crop:
            with Image.open(io.BytesIO(data)) as image:
                x, y, width, height = crop
                if x >= image.width or y >= image.height or width < 1 or height < 1:
                    return "Crop is outside the image or empty."
                region = image.crop((x, y, min(x + width, image.width), min(y + height, image.height)))
                out = io.BytesIO()
                region.convert("RGB").save(out, "JPEG", quality=90)
                data = out.getvalue()
        preview = _preview(data)
        return ToolResult(f"Image from {reference}", [preview]) if preview else "Image could not be decoded."
    except (OSError, ValueError, HTTPException, Image.DecompressionBombError):
        return "Tool result is unavailable in this chat."
