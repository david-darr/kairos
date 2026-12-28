"""Send bounded tool excerpts and previews while retaining chat-scoped originals."""
from dataclasses import replace
from hashlib import sha256
from pathlib import Path
import io
import logging
import os
import re
import time
from typing import Optional

from fastapi import HTTPException
from PIL import Image

from core import accounts, chat_files, computer_history
from core.atomic_io import temp_beside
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


# Long command output (2.4.0, Token §3, host feature tool_result_digest): instead of the first 16,000
# characters, the model gets the start, every line that looks like a failure with two lines around it, the end, how
# much was left out and the output's revision, and still the saved original to read on. A test run's failure is
# usually near the end, which the plain excerpt never reaches.
DIGEST_TOOLS = frozenset({"run_shell", "run_code"})
DIGEST_HEAD, DIGEST_TAIL, DIGEST_AROUND, DIGEST_HITS, DIGEST_LINE = 40, 60, 2, 40, 400
FAILURE = re.compile(r"\b(?:FAIL(?:ED|URE)?|ERROR|\w*Error|\w*Exception|Traceback|panic|fatal|not ok)\b|[✗×]|^E\s{2,}"
                     r"|^exit_code=(?!0\b)\d+", re.MULTILINE)


def digest_enabled() -> bool:
    try:
        from core import host_features
        return host_features.enabled("tool_result_digest")
    except Exception:
        return False


# Row 12 (host feature tool_result_digest_more, off: core/host_features.py says what it still lacks): file reads and connector (MCP) results get the same digest.
# A file's lines that look like failures are only its text, so a read shows its start, its end and what was left out.
DIGEST_READ_TOOLS = frozenset({"read_repo_file", "read_vault_file", "read_spec", "read_document", "forge_app_logs"})


def digest_more_enabled() -> bool:
    try:
        from core import host_features
        return host_features.enabled("tool_result_digest_more")
    except Exception:
        return False


def digest_kind(name) -> Optional[str]:
    """How a tool's long text is digested: "output" (command output, failure lines shown), "read" (a file or document:
    start and end only), "mcp" (a connector result: start, failure lines and end), or None (the plain excerpt)."""
    if name in DIGEST_TOOLS:
        return "output" if digest_enabled() else None
    if not digest_more_enabled():
        return None
    if name in DIGEST_READ_TOOLS:
        return "read"
    if isinstance(name, str) and name.startswith("mcp__"):
        return "mcp"
    return None


def digest(text: str, url: str, kind: str = "output") -> Optional[str]:
    """The digest of a long result (`digest_kind`), or None when it would not fit, or would say less than the plain
    excerpt, which is used then: a result of a few very long lines (JSON on one line, a document's paragraphs)."""
    # Offsets as read_tool_result counts them: it reads the saved text with \r\n and \r read as \n.
    plain = text.replace("\r\n", "\n").replace("\r", "\n")
    lines = plain.splitlines()
    starts, at = [], 0
    for line in plain.splitlines(keepends=True):
        starts.append(at)
        at += len(line)
    if len(lines) < DIGEST_HEAD:
        return None
    revision = sha256(text.encode('utf-8')).hexdigest()[:12]
    # Smaller shapes are tried before giving up, so output with long lines still gets a digest.
    for head_n, tail_n, line_cap in ((DIGEST_HEAD, DIGEST_TAIL, DIGEST_LINE), (20, 30, 240), (10, 15, 160)):
        body, omitted, cut = _digest_body(lines, starts, len(text), revision, head_n, tail_n, line_cap, kind)
        if kind != "output" and cut > len(body):
            return None
        if len(body) <= TEXT_LIMIT:
            lost = f"{omitted:,} lines are not shown" + (f" and {cut:,} characters of long lines are cut" if cut else "")
            return (wrap_untrusted("tool result digest", body)
                    + f"\n{lost}. Full result: {url}. Use read_tool_result with this reference and an offset.")
    return None


DIGEST_WORDS = {"output": "Command output", "read": "The text", "mcp": "The result"}


def _digest_body(lines, starts, length, revision, head_n, tail_n, line_cap, kind="output"):
    cut, failures = 0, kind != "read"     # a file's lines that look like failures are only its text

    def clip(i):
        nonlocal cut
        if len(lines[i]) <= line_cap:
            return lines[i]
        cut += len(lines[i]) - line_cap
        return lines[i][:line_cap] + " [line cut]"

    head = set(range(min(head_n, len(lines))))
    tail = set(range(max(len(lines) - tail_n, 0), len(lines))) - head
    hits = [i for i, line in enumerate(lines) if failures and FAILURE.search(line) and i not in head and i not in tail]
    shown_hits = hits[:DIGEST_HITS]
    around = sorted({j for i in shown_hits for j in range(i - DIGEST_AROUND, i + DIGEST_AROUND + 1)
                     if 0 <= j < len(lines)} - head - tail)
    out = [f"{DIGEST_WORDS[kind]}, {len(lines):,} lines and {length:,} characters (revision {revision}); "
           + ("the start, lines that look like failures and the end:" if failures else "the start and the end:"), ""]
    out += [clip(i) for i in sorted(head)]
    if around:
        out += ["", f"Lines that look like failures ({len(shown_hits)} of {len(hits)} shown, with {DIGEST_AROUND} lines around each):"]
        previous = None
        for j in around:
            if previous is not None and j != previous + 1:
                out.append("  ...")
            out.append(f"  {j + 1:>6} (offset {starts[j]}): {clip(j)}")
            previous = j
    if tail:
        # 2.4.0 review: the end always shows, also when it overlaps the start's window (41 to 100 lines).
        out += ["", f"The end (lines {min(tail) + 1} to {len(lines)}):"]
        out += [clip(i) for i in sorted(tail)]
    omitted = len(lines) - len(head | tail | set(around))
    return "\n".join(out), omitted, cut


def _save(session_id, content, suffix):
    root = Path(accounts.path("tool_results")).resolve()
    name = f"{sha256(content).hexdigest()}.{suffix}"
    root.mkdir(parents=True, exist_ok=True)
    target = root / name
    if not target.exists():
        handle, staged = temp_beside(target, suffix=".tmp")
        try:
            with os.fdopen(handle, "wb") as stream:
                stream.write(content)
            os.replace(staged, target)
        finally:
            Path(staged).unlink(missing_ok=True)
    else:
        os.utime(target)  # in use again: the sweep's grace starts over
    # Its own kind of chat file: resolvable by this chat's model, never listed in Files, the library or exports.
    chat_files.record_local(session_id, str(root), name, "tool_result", f"Tool result {name[:8]}.{suffix}")
    if time.time() - _last_sweep.get(str(root), 0) > SWEEP_EVERY_SECONDS:
        sweep()
    return chat_files.local_url(str(root), name)


def sweep(now=None) -> int:
    """Removes the saved originals that no existing chat of any account recorded in the last RETENTION_SECONDS (they are in
    one folder for everybody; while one account's chats cannot be read, nothing is removed): a
    deleted chat's results go with it (unless another chat saved the same bytes; a chat in Recently deleted still owns
    its results until it is removed for good), and every result expires after 30 days. Run at startup, daily from _save(), and when a chat is deleted. Never raises."""
    from core import session_manager_store as store
    now = time.time() if now is None else now
    try:
        root = Path(accounts.path("tool_results")).resolve()
        _last_sweep[str(root)] = now
        if not root.is_dir():
            return 0
        keep = set()
        for account in {accounts.effective_account(), *accounts.all_accounts()}:
            with accounts.as_account(account):
                keep |= {entry.get("path") for doc in store.session_docs(include_trashed=True) for entry in doc.get("chat_files") or []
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
            return _text(result, ctx, name)
        urls, previews = [], []
        for data in result.images:
            suffix = "png" if data.startswith(b"\x89PNG") else "jpg"
            urls.append(_save(ctx.session_id, data, suffix))
            if len(previews) < IMAGE_LIMIT:
                preview = _preview(data)
                if preview:
                    previews.append(preview)
        text = _text(result.text, ctx, name)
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


def merge_enabled() -> bool:
    try:
        from core import host_features
        return host_features.enabled("tool_result_range_merge")
    except Exception:
        return False


_ASKED = "!asked"   # read_ranges key: the (file id, offset) pages answered with a part left out
RANGES_KEPT = 64   # saved results tracked per turn; past it the oldest is forgotten and simply reads whole again


def _returned(taint, file_id, start, end):
    """Record that characters [start, end) of a saved result went to the model in this turn."""
    if taint is None or end <= start:
        return
    spans = sorted([*taint.read_ranges.get(file_id, ()), (start, end)])
    merged = [spans[0]]
    for a, b in spans[1:]:
        if a <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], b))
        else:
            merged.append((a, b))
    if file_id not in taint.read_ranges and len(taint.read_ranges) > RANGES_KEPT:
        taint.read_ranges.pop(next(k for k in taint.read_ranges if k != _ASKED))
    taint.read_ranges[file_id] = merged


def _fresh(taint, file_id, start, end):
    """The parts of [start, end) not yet returned in this turn, in order."""
    out, at = [], start
    for a, b in (taint.read_ranges.get(file_id, ()) if taint is not None else ()):
        if b <= at or a >= end:
            continue
        if a > at:
            out.append((at, a))
        at = max(at, b)
    if at < end:
        out.append((at, end))
    return out


def _text(text, ctx, name=None):
    if len(text) <= TEXT_LIMIT:
        return text
    url = _save(ctx.session_id, text.encode("utf-8"), "txt")
    if ctx.turn_taint:
        ctx.turn_taint.mark("tool result excerpt")
    kind = digest_kind(name)
    if kind:
        summary = digest(text, url, kind)
        if summary is not None:
            return summary
    if merge_enabled():
        _returned(ctx.turn_taint, url.removeprefix("/chat-files/"), 0, TEXT_LIMIT)
    return (wrap_untrusted("tool result excerpt", text[:TEXT_LIMIT])
            + f"\nFull result: {url}. Use read_tool_result with this reference and an offset.")


def read(ctx, reference, offset, crop):
    """One page of a saved tool result. With range merging on (2.4.0 Token §3, host feature tool_result_range_merge)
    a page that overlaps what this turn already returned from the same saved result carries only the new characters
    and says which were left out; asking for the same offset once more returns the whole page (the refresh). A saved
    result never changes, so its reference is its revision; nothing is merged across turns, results or tools."""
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
            page = text[:TEXT_LIMIT]
            if merge_enabled() and ctx.turn_taint is not None and page:
                taint, end = ctx.turn_taint, offset + len(page)
                asked = taint.read_ranges.setdefault(_ASKED, set())
                refresh = (file_id, offset) in asked     # the same page asked for again after a part was left out
                asked.discard((file_id, offset))
                fresh = [(offset, end)] if refresh else _fresh(taint, file_id, offset, end)
                _returned(taint, file_id, offset, end)
                again = " Ask for this same offset again to have them again."
                if fresh != [(offset, end)]:
                    if len(asked) < RANGES_KEPT:
                        asked.add((file_id, offset))
                    if not fresh:
                        return (f"Not sent again: characters {offset} to {end} of this saved result were already "
                                f"returned earlier in this task.{again}{more}")
                    parts = [f"Characters {a} to {b}:\n" + wrap_untrusted("saved tool result", page[a - offset:b - offset])
                             for a, b in fresh]
                    left = len(page) - sum(b - a for a, b in fresh)
                    return ("\n".join(parts) + f"\nLeft out: {left} characters of this page (between {offset} and "
                            f"{end}) already returned earlier in this task.{again}{more}")
            return wrap_untrusted("saved tool result", page) + more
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
