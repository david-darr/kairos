"""Live drafts of a make while the model writes it (Makes unit C, 2026-11-30).

A model writes a make_create / make_update `content`, or a design_create / design_add_board board's `html`, as the
arguments of a tool call. A provider that streams tool arguments (core/brain.py: Claude Code's input_json_delta; API
and local models through core/providers/tool_stream.py, 2026-12-02) hands them over piece by piece as runs.tool_input events; this module turns those pieces into `make_draft` packets
for the live feed (services/chat_live.py), so the Makes pane's Code view fills while the model writes.

What a draft is and is not:
- Shown, never kept. Nothing here writes anywhere: no store, no session, no run record. Only the text not yet sent
  is held, and only until the next packet. A turn that is stopped or fails before the tool runs saves nothing,
  because the make (or the design's version) exists only once the tool itself runs on the whole call.
- Model output, never trusted. The client shows it as text in a <pre> (static/js/makesDraft.js); a Preview only
  ever comes from the stored version, in the existing sandboxed frame.
- Only Kairos's own four tools, by their own names, on Kairos's own in-process MCP server (hive_mind), or through
  the tool-search bridge's kairos_tool_call naming one of them by its bare name (an MCP tool there is always
  mcp__<server>__<tool>, and the bridge resolves Kairos's own first). A connected third-party server's tool of the
  same name is never drafted.

Providers that do not stream tool arguments send no tool_input events, and the pane works exactly as before: the
make opens when its tool has run (make_changed).
"""
from __future__ import annotations

import json
import re
import time
from typing import Optional

# The argument each tool's content is written in. design_create's boards are a list: each board's html in turn.
CONTENT = {"make_create": ("content",), "make_update": ("content",), "design_add_board": ("html",),
           "design_create": ("boards", None, "html")}
# Short top-level arguments worth naming the draft by, read once they are whole.
META = ("title", "type", "language", "make_id", "design_id")
# Tools whose draft opens the pane as soon as the call starts; the others (changes to something that already
# exists, which may well be small find/replace edits) only once their content actually starts.
OPEN_AT_START = ("make_create", "design_create")
BRIDGE = ("kairos_tool_call", "jarvis_tool_call")
# Kairos's own tools reach Claude Code on its in-process server alone (core/hive_mind_server.py). The Bots proxy
# (kairos_apps) carries third-party apps, named <server>__<tool>, never these; a person's own MCP server can take
# neither name (core/integrations.py RESERVED_SERVER_NAMES). Review L2.
KAIROS_SERVERS = ("hive_mind",)
MAX_TEXT = 512 * 1024      # a make is at most 256 KB; past this the draft stops growing and says so (and stops reading)
MAX_DEPTH = 64             # deeper arguments stop the reader: no tool of ours nests near this
MAX_NAME = 200             # a key, a meta value or the bridge's tool name: longer is cut
FLUSH_SECONDS = 0.1        # at most about ten text packets a second per call
FLUSH_BYTES = 16 * 1024
_HEX = re.compile(r"^[0-9a-fA-F]{4}$")
_MAKE_LINK = re.compile(r"/makes/([a-f0-9]{12})\b")
_MAKE_NAMED = re.compile(r"\bmake ([a-f0-9]{12})\b", re.I)
_DESIGN_LINK = re.compile(r"/designs/([a-f0-9]{12})\b")
_TEXT_BLOCK = re.compile(r'"text"\s*:\s*"((?:\\.|[^"\\])*)')
REFUSED = ("Not run", "Not created", "Not opened", "Nothing", "Tool error", "No make", "No design")


def reply_text(output) -> str:
    """The tool's reply as text. Claude Code hands an MCP tool's reply over as its content blocks, which runs.clip()
    JSON-encodes (and may cut at 2000 characters): `[{"type": "text", "text": "Not run: ..."}]`. Unwrapped here, so a
    refusal reads as one whatever the adapter (review L1)."""
    text = output if isinstance(output, str) else str(output or "")
    stripped = text.lstrip()
    if not stripped.startswith(("[", "{")):
        return text
    try:
        value = json.loads(stripped)
    except ValueError:
        value = None
    if isinstance(value, dict):
        value = [value]
    if isinstance(value, list):
        parts = [str(block.get("text") or "") for block in value if isinstance(block, dict) and block.get("type", "text") == "text"]
        if parts:
            return "\n".join(parts)
        return text
    found = _TEXT_BLOCK.search(stripped)   # cut short by the clip: its first text block, as far as it goes
    if not found:
        return text
    raw = found.group(1)
    while raw:
        try:
            return json.loads('"' + raw + '"')
        except ValueError:
            raw = raw[:-1]   # a half escape at the cut
    return ""


def tool_name(raw: Optional[str], servers: tuple = KAIROS_SERVERS) -> Optional[str]:
    """The Kairos tool a call names, or None. MCP names (mcp__<server>__<tool>) count only on Kairos's own servers:
    `servers`, which a provider narrows to the ones it really started as Kairos's (core/brain.py, review L2). A
    person's own MCP server can never be named one of these (core/integrations.py reserves them)."""
    if not isinstance(raw, str):
        return None
    name = raw
    if raw.startswith("mcp__"):
        parts = raw.split("__", 2)
        if len(parts) != 3 or parts[1] not in servers:
            return None
        name = parts[2]
    return name if name in CONTENT or name in BRIDGE else None


def wanted(raw: Optional[str], servers: tuple = KAIROS_SERVERS) -> bool:
    """Should a provider pass this call's argument pieces on (runs.tool_input)? Cheap, called once per tool call."""
    return tool_name(raw, servers) is not None


class _Lexer:
    """An incremental JSON reader for one tool call's arguments. It follows the path of the value being read and
    reports strings: `on_start(path)` (returns "stream", "meta" or None), `on_text(path, text)` for streamed and meta
    strings as they decode, and `on_end(path)`. Malformed input stops it quietly (the draft just stops growing)."""

    def __init__(self, on_start, on_text, on_end):
        self.on_start, self.on_text, self.on_end = on_start, on_text, on_end
        self.stack: list[list] = []   # frames: ["obj", key, expecting] or ["arr", index, expecting]
        self.state = "value"          # value, after, key, colon, string, literal
        self.string_kind = None       # "key", or what on_start said for a value
        self.key = ""
        self.escape = ""              # a partial escape sequence (from the backslash on)
        self.high = None              # a high surrogate waiting for its low half
        self.broken = False

    def path(self) -> tuple:
        return tuple(frame[1] for frame in self.stack)

    def feed(self, text: str) -> None:
        i, n = 0, len(text)
        while i < n and not self.broken:
            if self.state == "string":
                i = self._string(text, i)
                continue
            c = text[i]
            if c in " \t\r\n":
                i += 1
                continue
            if self.state == "literal":
                if c in ",}]":
                    self.state = "after"
                    continue
                i += 1
                continue
            if self.state == "value":
                if c in "{[" and len(self.stack) >= MAX_DEPTH:
                    self.broken = True   # no tool of ours nests this deep; path() stays cheap (review L6c)
                elif c == "{":
                    self.stack.append(["obj", None, "key"])
                    self.state = "key"
                elif c == "[":
                    self.stack.append(["arr", 0, "value"])
                    self.state = "value"
                elif c == "]" and self.stack and self.stack[-1][0] == "arr":
                    self.stack.pop()
                    self.state = "after"
                elif c == '"':
                    self.string_kind = self.on_start(self.path())
                    self.state = "string"
                else:
                    self.state = "literal"
                    continue
                i += 1
            elif self.state == "key":
                if c == '"':
                    self.string_kind, self.key, self.state = "key", "", "string"
                elif c == "}":
                    self.stack.pop()
                    self.state = "after"
                else:
                    self.broken = True
                i += 1
            elif self.state == "colon":
                if c != ":":
                    self.broken = True
                self.state = "value"
                i += 1
            elif self.state == "after":
                if not self.stack:
                    self.broken = True   # trailing text after the whole object
                elif c == ",":
                    frame = self.stack[-1]
                    if frame[0] == "obj":
                        frame[1] = None
                        self.state = "key"
                    else:
                        frame[1] += 1
                        self.state = "value"
                elif c in "}]":
                    self.stack.pop()
                    self.state = "after"
                else:
                    self.broken = True
                i += 1

    def _emit(self, text: str) -> None:
        if not text:
            return
        if self.string_kind == "key":
            self.key = (self.key + text)[:MAX_NAME]
        elif self.string_kind:
            self.on_text(self.path(), text)

    def _close(self) -> None:
        if self.string_kind == "key":
            self.stack[-1][1] = self.key
            self.state = "colon"
        else:
            if self.string_kind:
                self.on_end(self.path())
            self.state = "after"
        self.string_kind = None

    def _string(self, text: str, i: int) -> int:
        n = len(text)
        out: list[str] = []
        while i < n:
            if self.escape:
                self.escape += text[i]
                i += 1
                decoded = self._decode()
                if self.broken:
                    self._emit("".join(out))
                    return n
                if decoded is None:
                    continue
                out.append(decoded)
                continue
            # The plain run up to the next quote or backslash, in one slice.
            j = i
            while j < n and text[j] not in '"\\':
                j += 1
            if j > i:
                if self.string_kind:
                    if self.high is not None:
                        out.append("�")  # a high surrogate with no low half after it
                        self.high = None
                    out.append(text[i:j])
                i = j
                continue
            if text[i] == "\\":
                self.escape = "\\"
                i += 1
                continue
            # The closing quote.
            if self.high is not None:
                out.append("�")
                self.high = None
            self._emit("".join(out))
            self._close()
            return i + 1
        self._emit("".join(out))
        return i

    def _decode(self) -> Optional[str]:
        """The character a complete escape stands for, or None while it is still partial."""
        esc = self.escape
        if len(esc) < 2:
            return None
        kind = esc[1]
        if kind != "u":
            self.escape = ""
            simple = {'"': '"', "\\": "\\", "/": "/", "b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t"}
            if kind not in simple:
                self.broken = True
                return ""
            return self._pair(simple[kind])
        if len(esc) < 6:
            return None
        self.escape = ""
        if not _HEX.match(esc[2:6]):
            self.broken = True
            return ""
        code = int(esc[2:6], 16)
        if 0xD800 <= code <= 0xDBFF:
            pending = "�" if self.high is not None else ""
            self.high = code
            return pending
        if 0xDC00 <= code <= 0xDFFF and self.high is not None:
            high, self.high = self.high, None
            return chr(0x10000 + ((high - 0xD800) << 10) + (code - 0xDC00))
        return self._pair(chr(code) if not 0xDC00 <= code <= 0xDFFF else "�")

    def _pair(self, char: str) -> str:
        if self.high is not None:
            self.high = None
            return "�" + char
        return char


class _Draft:
    """One tool call being written."""

    def __init__(self, call_id: str, raw_name: str):
        self.call_id = call_id
        self.tool = tool_name(raw_name) or ""
        self.bridged = self.tool in BRIDGE
        self.inner = None if self.bridged else self.tool
        self.meta: dict = {}
        self.sent_meta: dict = {}
        self.pending = ""          # decoded text not yet sent
        self.size = 0
        self.truncated = False
        self.started = False       # the start packet went out
        self.boards = 0            # design_create: boards whose html began
        self.last_flush = 0.0
        self.seq = 0
        self._meta_text: dict = {}
        self.late = False
        self.lexer = _Lexer(self._on_start, self._on_text, self._on_end)

    # -- what the lexer sees ------------------------------------------------------------------------------------
    def _args_path(self, path: tuple) -> Optional[tuple]:
        """The path inside the drafted tool's own arguments, or None for anything else."""
        if not self.bridged:
            return path
        return path[1:] if path[:1] == ("arguments",) and self.inner else None

    def _content(self, path: tuple) -> bool:
        target = CONTENT.get(self.inner or "")
        if target is None or path is None or len(path) != len(target):
            return False
        return all(want is None and isinstance(got, int) or want == got for want, got in zip(target, path))

    def _on_start(self, path: tuple) -> Optional[str]:
        if self.bridged and path == ("name",):
            return None if self.late else "meta"
        if self.bridged and path[:1] == ("arguments",) and not self.inner:
            self.late = True   # its arguments began before the bridge named the tool: this call is not drafted
            return None
        inner = self._args_path(path)
        if self._content(inner):
            if self.inner == "design_create" and self.boards:
                self._add("\n\n")
            self.boards += 1
            return "stream"
        if inner is not None and len(inner) == 1 and inner[0] in META:
            return "meta"
        return None

    def _on_text(self, path: tuple, text: str) -> None:
        if self.bridged and path == ("name",):
            self._meta_text["__name"] = (self._meta_text.get("__name", "") + text)[:MAX_NAME]
            return
        inner = self._args_path(path)
        if self._content(inner):
            self._add(text)
        elif inner is not None and len(inner) == 1:
            value = self._meta_text.get(inner[0], "") + text
            self._meta_text[inner[0]] = value[:MAX_NAME]

    def _on_end(self, path: tuple) -> None:
        if self.bridged and path == ("name",):
            name = self._meta_text.pop("__name", "")
            self.inner = name if name in CONTENT else None
            return
        inner = self._args_path(path)
        if inner is not None and len(inner) == 1 and inner[0] in self._meta_text:
            self.meta[inner[0]] = self._meta_text.pop(inner[0])

    def _add(self, text: str) -> None:
        if self.truncated:
            return
        room = MAX_TEXT - self.size
        if len(text) > room:
            text, self.truncated = text[:room], True
        self.pending += text
        self.size += len(text)


class Drafts:
    """The drafts of one turn. Each method returns the packets to send, in order; the caller adds the session and
    turn ids and broadcasts them (services/chat_live.py)."""

    def __init__(self, clock=time.monotonic):
        self._calls: dict[str, _Draft] = {}
        self._clock = clock

    def __bool__(self) -> bool:
        return bool(self._calls)

    def _packet(self, draft: _Draft, phase: str, **fields) -> dict:
        draft.seq += 1
        packet = {"type": "make_draft", "callId": draft.call_id, "tool": draft.inner or draft.tool, "seq": draft.seq,
                  "phase": phase}
        if draft.meta != draft.sent_meta:
            packet["meta"] = dict(draft.meta)
            draft.sent_meta = dict(draft.meta)
        packet.update(fields)
        return packet

    def _opened(self, draft: _Draft) -> list[dict]:
        """The start packet, once the draft is worth showing."""
        if draft.started or not draft.inner:
            return []
        if draft.inner not in OPEN_AT_START and not draft.boards:
            return []
        draft.started = True
        return [self._packet(draft, "start")]

    def _flush(self, draft: _Draft, force: bool = False) -> list[dict]:
        if not draft.started:
            return []
        now = self._clock()
        meta_changed = draft.meta != draft.sent_meta
        if not draft.pending and not meta_changed:
            return []
        due = force or meta_changed or draft.seq <= 1 or now - draft.last_flush >= FLUSH_SECONDS or len(draft.pending) >= FLUSH_BYTES
        if not due:
            return []
        fields = {"text": draft.pending}
        if draft.truncated:
            fields["truncated"] = True
        draft.pending, draft.last_flush = "", now
        return [self._packet(draft, "text", **fields)]

    def feed(self, call_id: str, raw_name: str, fragment: str) -> list[dict]:
        """A piece of a call's arguments (or "" when the call starts)."""
        if not call_id or not wanted(raw_name):
            return []
        draft = self._calls.get(call_id)
        if draft is None:
            draft = self._calls[call_id] = _Draft(call_id, raw_name)
        # Past the size cap nothing more is shown, so nothing more is read (review L6c).
        if fragment and not draft.lexer.broken and not draft.truncated:
            draft.lexer.feed(fragment)
        return self._opened(draft) + self._flush(draft)

    def written(self, call_id: str) -> list[dict]:
        """The model finished writing the call; the tool is about to run."""
        draft = self._calls.get(call_id)
        if draft is None or not draft.started:
            return []
        return self._flush(draft, force=True) + [self._packet(draft, "written")]

    def finished(self, call_id: str, ok: bool, output: str = "") -> list[dict]:
        """The tool ran. Names what it made or changed, read from its own reply, so the pane can show it."""
        draft = self._calls.pop(call_id, None)
        if draft is None or not draft.started:
            return []
        fields: dict = {"ok": bool(ok)}
        text = reply_text(output).strip()
        # Only the tool's own reply names what it made or changed; never the id the model sent (review L1): a refusal
        # names nothing, and the pane goes back to what it showed.
        if ok and not text.startswith(REFUSED):
            if draft.inner in ("make_create", "make_update"):
                found = _MAKE_LINK.search(text) or _MAKE_NAMED.search(text)
                if found:
                    fields["makeId"] = found.group(1)
            else:
                found = _DESIGN_LINK.search(text)
                if found:
                    fields["designId"] = found.group(1)
        return self._flush(draft, force=True) + [self._packet(draft, "done", **fields)]

    def drop_all(self) -> list[dict]:
        """The turn ended (stopped, failed or done) with calls still open: their drafts are thrown away."""
        packets = []
        for call_id in list(self._calls):
            draft = self._calls.pop(call_id)
            if draft.started:
                packets.append(self._packet(draft, "dropped"))
        return packets
