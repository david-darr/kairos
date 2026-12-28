"""The tool channel a paired Mac opens to this desktop (Mac plan unit D1, 2026-12-09): GET /api/devices/tools.

The Mac never listens on a port. It pairs like a phone (core/phone_devices.py, device kind "mac"), then holds one
websocket open, signed in with its own token; the desktop sends calls down it and the Mac answers. The tools
themselves are core/mac_tools.py's fixed catalogue.

The conversation, all JSON text frames:
- Mac first, within HELLO_SECONDS: {"type": "hello", "app_version", "sources": {source: {"on", "permission",
  "since", "tools": [names]}}}. It may send a new hello at any time (a switch turned on or off). Unknown sources and
  tool names are ignored; "tools" left out means every catalogue tool of that source. "since" is when the person last
  turned the source on, in Unix seconds: after the desktop turns a source off, a hello only turns it back on with a
  newer "since".
- Desktop: {"type": "ready", "tools": [names now offered]} after each hello.
- Desktop: {"type": "call", "id", "tool", "args", "approval": {"id", "args_sha256"} | null}. Mac: {"id", "ok",
  "result" | "error"}. A send, a create and an iPhone action always carry the approval; args_sha256 is the SHA-256 of
  mac_tools.canonical(args), and the Mac refuses a call whose hash differs or that has no approval.
- Desktop: {"type": "describe", "id", "source", "what": "chat" | "folder", "ref"}: name a chat (name, handle,
  service) or a folder (name) for an approval card. It never acts and carries no text to send.
- Desktop: {"type": "cancel", "id"} after a timeout; {"type": "source_off", "source"} when the person turns a source
  off here.

Limits: one call at a time per source; 30 seconds a call (120 for the iPhone); text over 64 KB is cut; pictures are
re-encoded as JPEG at most 1600 px; a frame over MAX_FRAME closes the socket. One Mac per account provides sources:
another Mac's socket is refused while one is connected. The socket closes when the token ends (core/middleware.py's
guard), and ended() forgets the channel at once and deletes that Mac's staged copies.

Logs hold event names and counts only: never a result, an argument, a name, a number or a file name.
"""
import asyncio
import base64
import hashlib
import io
import json
import logging
import os
import re
import threading
import time
import uuid

from core import mac_tools
from core.mac_tools import ASKING, SOURCES, SOURCE_LABELS, NAMES, OFFLINE

logger = logging.getLogger(__name__)

HELLO_SECONDS = 10
MAX_FRAME = 16 * 1024 * 1024
MAX_PICTURE_BYTES = 12 * 1024 * 1024
STAGED_KEPT = 5000

_lock = threading.RLock()
_channels: dict = {}          # account id -> Channel


class MacUnavailable(Exception):
    """A call that cannot reach the Mac, or that the Mac did not finish; the text is for the model and the person.
    `not_sent`: it is certain that nothing left for the Mac, so an approval it carried has not been used."""

    def __init__(self, text: str, *, not_sent: bool = False):
        super().__init__(text)
        self.not_sent = not_sent


class Channel:
    def __init__(self, device_id: str, account: str, send, close, loop):
        self.device_id, self.account = device_id, account
        self._send, self._close = send, close
        self.loop = loop
        self.app_version = ""
        self.sources: dict = {}        # source -> {"on", "permission", "tools": set}
        self.pending: dict = {}        # call id -> (future, source)
        self.locks = {source: asyncio.Lock() for source in SOURCES}
        self.iphone_session = False
        self.closed = False

    def tools(self) -> set:
        return {name for source, state in self.sources.items() if state["on"] and state["permission"]
                for name in state["tools"]}

    def fail(self, source: str | None, message: str) -> int:
        """Ends the waiting calls of one source (None: all of them) with a plain reason."""
        failed = 0
        for call_id, (future, call_source) in list(self.pending.items()):
            if (source is None or call_source == source) and not future.done():
                future.set_exception(MacUnavailable(message))
                failed += 1
        return failed

    async def send(self, message: dict) -> None:
        await self._send(json.dumps(message, ensure_ascii=False))

    async def request(self, source: str, message: dict, timeout: float) -> dict:
        async with self.locks[source]:
            if self.closed:
                raise MacUnavailable(OFFLINE, not_sent=True)
            if message["type"] == "call" and message["tool"] not in self.tools():
                raise MacUnavailable(_off_text(self, source), not_sent=True)
            call_id = uuid.uuid4().hex
            future = self.loop.create_future()
            self.pending[call_id] = (future, source)
            try:
                await self.send({**message, "id": call_id})
                return await asyncio.wait_for(future, timeout)
            except asyncio.TimeoutError:
                try:
                    await self.send({"type": "cancel", "id": call_id})
                except Exception:
                    pass
                logger.info("mac call timed out (%s)", source)
                raise MacUnavailable("Your Mac did not answer in time, so this did not finish.")
            except (ConnectionError, RuntimeError, OSError):
                raise MacUnavailable(OFFLINE)
            finally:
                self.pending.pop(call_id, None)


def _off_text(channel, source: str) -> str:
    state = channel.sources.get(source) or {}
    label = SOURCE_LABELS[source]
    if state.get("on") and not state.get("permission"):
        return f"{label} needs permission in System Settings on your Mac."
    if state.get("on"):
        return f"That tool is not turned on in Kairos on your Mac."
    return f"{label} is off on your Mac. It can be turned on only in Kairos on the Mac."


# -- what a turn is offered -------------------------------------------------------------------------------------------

def _channel(account: str):
    with _lock:
        channel = _channels.get(account)
    return channel if channel is not None and not channel.closed else None


def enabled_tools(account: str) -> set:
    channel = _channel(account)
    return channel.tools() if channel else set()


def connected(account: str) -> bool:
    return _channel(account) is not None


def bot_allowed(account: str, bot_id: str | None, source: str) -> bool:
    """Decision D4: the person's own chats and Kip get a source once it is on; every other bot only once the person
    turned that source on for that bot (set_bot_access)."""
    if not bot_id:
        return True
    try:
        from services.agent_service import agent_service
        if (agent_service.get(bot_id) or {}).get("builtin") == "front_desk":
            return True
    except Exception:
        return False
    return bot_id in (_state(account).get("bots") or {}).get(source, [])


def refusal(account: str, name: str, bot_id: str | None) -> str | None:
    """Why this call cannot go to the Mac now, or None."""
    channel = _channel(account)
    if channel is None:
        return OFFLINE
    source = mac_tools.source_of(name)
    if name not in channel.tools():
        return _off_text(channel, source)
    if not bot_allowed(account, bot_id, source):
        return (f"This bot may not use {SOURCE_LABELS[source]} on your Mac. The person can allow it for this bot in "
                "Kairos on the desktop.")
    if source == "iphone" and name not in ("mac_iphone_start", "mac_iphone_stop") and not channel.iphone_session:
        return "No iPhone session is running. Start one with mac_iphone_start; the person approves it."
    return None


def set_iphone_session(account: str, running: bool) -> None:
    channel = _channel(account)
    if channel is not None:
        channel.iphone_session = running


# -- calls --------------------------------------------------------------------------------------------------------

async def _on_channel_loop(channel, coroutine_factory):
    """Run on the channel's own event loop (a call from another loop, a test's or a worker's, is handed over)."""
    try:
        running = asyncio.get_running_loop()
    except RuntimeError:
        running = None
    if running is channel.loop:
        return await coroutine_factory()
    future = asyncio.run_coroutine_threadsafe(coroutine_factory(), channel.loop)
    return await asyncio.wrap_future(future)


async def call(account: str, name: str, args: dict, approval: dict | None = None) -> dict:
    """Send one catalogue call and wait for the Mac's answer ({"ok", "result" | "error"}). A tool that asks never
    leaves here without an approval bound to exactly these arguments."""
    if name not in NAMES:
        raise MacUnavailable("That is not a Mac tool.")
    if name in ASKING:
        if (not isinstance(approval, dict) or not isinstance(approval.get("id"), str) or not approval["id"]
                or approval.get("args_sha256") != mac_tools.args_sha256(args)):
            logger.warning("mac call refused: no approval bound to its arguments")
            raise MacUnavailable("This needs your approval first, so it was not sent to your Mac.")
    channel = _channel(account)
    if channel is None:
        raise MacUnavailable(OFFLINE, not_sent=True)
    source = mac_tools.source_of(name)
    message = {"type": "call", "tool": name, "args": args, "approval": approval if name in ASKING else None}
    answer = await _on_channel_loop(channel, lambda: channel.request(source, message, mac_tools.timeout_of(name)))
    logger.info("mac call finished (%s, ok=%s)", source, bool(answer.get("ok")))
    return answer


async def describe(account: str, source: str, what: str, ref: str) -> dict | None:
    """What the Mac calls a chat or a folder, for the approval card; None when it does not know it."""
    channel = _channel(account)
    if channel is None:
        raise MacUnavailable(OFFLINE)
    message = {"type": "describe", "source": source, "what": what, "ref": ref}
    answer = await _on_channel_loop(channel, lambda: channel.request(source, message, mac_tools.CALL_SECONDS))
    result = answer.get("result") if answer.get("ok") else None
    if not isinstance(result, dict):
        return None
    return {key: str(result.get(key) or "")[:200] for key in ("name", "handle", "service")}


# -- results ------------------------------------------------------------------------------------------------------

def cap_text(text: str, limit_bytes: int) -> str:
    data = str(text or "").encode("utf-8")
    if len(data) <= limit_bytes:
        return str(text or "")
    return data[:limit_bytes].decode("utf-8", errors="ignore") + "\n[Cut here: the rest was over 64 KB.]"


def small_pictures(items) -> list:
    """Pictures from the Mac as JPEG bytes, at most IMAGE_SIDE on the longest side and IMAGE_LIMIT of them. Anything
    that is not a picture is dropped."""
    from PIL import Image
    out = []
    for item in (items if isinstance(items, list) else [])[:mac_tools.IMAGE_LIMIT]:
        if not isinstance(item, str) or len(item) > MAX_PICTURE_BYTES * 4 // 3 + 4:
            continue
        try:
            data = base64.b64decode(item, validate=True)
            with Image.open(io.BytesIO(data)) as picture:
                picture.load()
                image = picture.convert("RGB")
            image.thumbnail((mac_tools.IMAGE_SIDE, mac_tools.IMAGE_SIDE))
            buffer = io.BytesIO()
            image.save(buffer, "JPEG", quality=85)
            out.append(buffer.getvalue())
        except Exception:   # not a picture, or a broken one: left out, never an error
            continue
    return out


# -- the per-account state: sources the desktop turned off, bots allowed (D4), staged copies -----------------------

def _state_file(account: str) -> str:
    from core import accounts
    return os.path.join(accounts.account_dir(account), "mac_sources.json")


def _state(account: str) -> dict:
    from core.atomic_io import read_json
    data = read_json(_state_file(account), {})
    return data if isinstance(data, dict) else {}


def _save_state(account: str, data: dict) -> None:
    from core.atomic_io import write_json_atomic
    write_json_atomic(_state_file(account), data)


def set_bot_access(account: str, bot_id: str, source: str, allowed: bool) -> list:
    with _lock:
        data = _state(account)
        bots = data.setdefault("bots", {})
        chosen = [b for b in bots.get(source, []) if b != bot_id] + ([bot_id] if allowed else [])
        bots[source] = chosen
        _save_state(account, data)
    return chosen


def note_staged(account: str, source: str, fenced: str, images: list) -> None:
    """Names of the copies core/context_results.py keeps of this result (a long text, each picture), so turning the
    source off can delete them."""
    from core import context_results
    names = [hashlib.sha256(image).hexdigest() + ".jpg" for image in images]
    if len(fenced) > context_results.TEXT_LIMIT:
        names.append(hashlib.sha256(fenced.encode("utf-8")).hexdigest() + ".txt")
    if not names:
        return
    with _lock:
        data = _state(account)
        staged = data.setdefault("staged", {}).setdefault(source, [])
        staged.extend(name for name in names if name not in staged)
        del staged[:-STAGED_KEPT]
        _save_state(account, data)


def _delete_staged(account: str, source: str) -> int:
    from core import accounts
    with _lock:
        data = _state(account)
        names = (data.get("staged") or {}).pop(source, [])
        _save_state(account, data)
    removed = 0
    with accounts.as_account(account):
        root = accounts.path("tool_results")
    for name in names:
        if not re.fullmatch(r"[0-9a-f]{64}\.(jpg|txt)", name):
            continue
        try:
            os.remove(os.path.join(root, name))
            removed += 1
        except OSError:
            continue
    return removed


# -- turning a source off and wiping -----------------------------------------------------------------------------

def device_sources(account: str, device_id: str) -> list:
    """The Mac's sources for Settings: each one's state in plain words, never what it holds."""
    channel = _channel(account)
    live = channel if channel is not None and channel.device_id == device_id else None
    rows = []
    for source in SOURCES:
        state = (live.sources.get(source) if live else None) or {}
        if live is None:
            status = "not_connected"
        elif state.get("on") and not state.get("permission"):
            status = "needs_permission"
        else:
            status = "on" if state.get("on") else "off"
        rows.append({"source": source, "label": SOURCE_LABELS[source], "status": status})
    return rows


async def turn_off(account: str, device_id: str, source: str) -> None:
    """The person turned a source off here (Settings, Devices): its tools leave every turn at once, its running call
    ends, the Mac is told, and a later hello cannot turn it back on unless the person turns it on on the Mac."""
    with _lock:
        data = _state(account)
        data.setdefault("off", {}).setdefault(device_id, {})[source] = time.time()
        _save_state(account, data)
    channel = _channel(account)
    if channel is None or channel.device_id != device_id:
        return
    _switch_off(channel, source)

    async def tell():
        await channel.send({"type": "source_off", "source": source})
    try:
        await _on_channel_loop(channel, tell)
    except Exception:
        logger.info("mac source_off could not be sent")


def _switch_off(channel, source: str) -> None:
    state = channel.sources.get(source)
    if state:
        state["on"] = False
    if source == "iphone":
        channel.iphone_session = False
    label = SOURCE_LABELS[source]
    channel.loop.call_soon_threadsafe(channel.fail, source, f"{label} was turned off on your Mac.")


def wipe(account: str, source: str, history: bool = True) -> dict:
    """Deletes this desktop's staged copies of a source's results and, when asked (decision D5, on by default),
    replaces its tool results in chat history with removed_line(). Counts only."""
    files = _delete_staged(account, source)
    redacted = {"messages": 0, "steps": 0}
    if history:
        from core import accounts
        with accounts.as_account(account):
            redacted = redact_history(source)
    logger.info("mac source wiped (%s): %d files, %d messages, %d steps", source, files, redacted["messages"],
                redacted["steps"])
    return {"files": files, **redacted}


def _fence_pattern(source: str):
    from core import untrusted
    policy = untrusted._POLICY.format(label=mac_tools.fence_label(source))
    return re.compile(re.escape(policy) + r"\n<<<UNTRUSTED-([0-9a-f]{8})>>>\n.*?(?:\n<<<END-UNTRUSTED-\1>>>|\Z)", re.S)


def _redact_value(value, pattern, line):
    """(value with every fenced result of the source replaced, changed?)."""
    if isinstance(value, str):
        new = pattern.sub(line, value)
        return new, new != value
    if isinstance(value, list):
        changed = False
        out = []
        for item in value:
            item, hit = _redact_value(item, pattern, line)
            out.append(item)
            changed = changed or hit
        return out, changed
    if isinstance(value, dict):
        changed = False
        out = {}
        for key, item in value.items():
            item, hit = _redact_value(item, pattern, line)
            out[key] = item
            changed = changed or hit
        return out, changed
    return value, False


def _redact_message(message: dict, names: set, pattern, line) -> bool:
    changed = False
    rounds = (message.get("tool_rounds") or {}).get("messages") if isinstance(message.get("tool_rounds"), dict) else None
    if isinstance(rounds, list):
        called = {}
        for item in rounds:
            for call_item in (item.get("tool_calls") or []) if isinstance(item, dict) else []:
                if isinstance(call_item, dict):
                    called[call_item.get("id")] = (call_item.get("function") or {}).get("name")
        for item in rounds:
            if isinstance(item, dict) and item.get("role") == "tool" and called.get(item.get("tool_call_id")) in names \
                    and item.get("content") != line:
                item["content"] = line
                changed = True
    for key in list(message):
        value, hit = _redact_value(message[key], pattern, line)
        if hit:
            message[key] = value
            changed = True
    return changed


def redact_history(source: str) -> dict:
    """The current account's chats and run timelines: every result of this source's tools becomes removed_line().
    The chats it touched start their provider session again from the saved history, so no copy is resumed."""
    from core import session_manager_store as store
    names = set(mac_tools.tools_of(source))
    names |= {"mcp__hive_mind__" + name for name in names}
    pattern, line = _fence_pattern(source), mac_tools.removed_line(source)
    marker = f"untrusted external content ({mac_tools.fence_label(source)})"
    prefix = f"mac_{source}_"
    sessions, messages, steps = set(), 0, 0
    with store.transaction() as conn:
        rows = conn.execute("SELECT session_id, idx, doc FROM messages WHERE instr(doc, ?) > 0 OR instr(doc, ?) > 0",
                            (prefix, marker)).fetchall()
        for row in rows:
            message = json.loads(row["doc"])
            if not _redact_message(message, names, pattern, line):
                continue
            conn.execute("UPDATE messages SET doc = ?, content = ? WHERE session_id = ? AND idx = ?",
                         (json.dumps(message, ensure_ascii=False), message.get("content") or "", row["session_id"], row["idx"]))
            conn.execute("UPDATE messages_fts SET content = ? WHERE session_id = ? AND idx = ?",
                         (store.search_text(message), row["session_id"], row["idx"]))
            sessions.add(row["session_id"])
            messages += 1
        marks = ", ".join("?" for _ in names)
        events = conn.execute(f"SELECT run_id, seq, name, detail FROM run_events WHERE name IN ({marks}) OR instr(detail, ?) > 0",
                              (*sorted(names), marker)).fetchall()
        runs = set()
        for event in events:
            detail = line if event["name"] in names else pattern.sub(line, event["detail"] or "")
            if detail != event["detail"]:
                conn.execute("UPDATE run_events SET detail = ? WHERE run_id = ? AND seq = ?", (detail, event["run_id"], event["seq"]))
                runs.add(event["run_id"])
                steps += 1
        if runs:
            marks = ", ".join("?" for _ in runs)
            sessions |= {r["session_id"] for r in conn.execute(f"SELECT session_id FROM runs WHERE id IN ({marks})", tuple(runs))
                         if r["session_id"]}

    def restart(doc):
        doc["claude_session_id"] = None
        doc["claude_synced_through"] = 0
        doc["codex_thread_id"] = None
        doc["codex_developer_thread_id"] = None
        doc["antigravity_conversation_id"] = None
    for session_id in sessions:
        try:
            store.update_document(session_id, restart, include_trashed=True)
        except Exception:
            logger.exception("could not restart a chat's provider session after a mac wipe")
    return {"messages": messages, "steps": steps}


# -- the socket ---------------------------------------------------------------------------------------------------

def _apply_hello(channel, hello: dict) -> None:
    channel.app_version = str(hello.get("app_version") or "")[:20]
    given = hello.get("sources") if isinstance(hello.get("sources"), dict) else {}
    off = ((_state(channel.account).get("off") or {}).get(channel.device_id) or {})
    cleared = []
    for source in SOURCES:
        entry = given.get(source) if isinstance(given.get(source), dict) else {}
        on = entry.get("on") is True
        since = entry.get("since")
        if on and source in off:
            if isinstance(since, (int, float)) and not isinstance(since, bool) and since > off[source]:
                cleared.append(source)      # the person turned it on again on the Mac after it was turned off here
            else:
                on = False
        listed = entry.get("tools")
        tools = set(mac_tools.tools_of(source))
        if isinstance(listed, list):
            tools &= {name for name in listed if isinstance(name, str)}   # unknown names are ignored
        was_on = (channel.sources.get(source) or {}).get("on")
        channel.sources[source] = {"on": on, "permission": entry.get("permission") is True, "tools": tools}
        if was_on and not on:
            channel.fail(source, f"{SOURCE_LABELS[source]} was turned off on your Mac.")
            if source == "iphone":
                channel.iphone_session = False
    if cleared:
        with _lock:
            data = _state(channel.account)
            mine = (data.get("off") or {}).get(channel.device_id) or {}
            for source in cleared:
                mine.pop(source, None)
            _save_state(channel.account, data)


def _still_off(channel) -> list:
    off = ((_state(channel.account).get("off") or {}).get(channel.device_id) or {})
    return [source for source in off if not (channel.sources.get(source) or {}).get("on")]


def _answer(channel, message: dict) -> None:
    entry = channel.pending.get(message.get("id")) if isinstance(message.get("id"), str) else None
    if entry is None or entry[0].done():
        return
    entry[0].set_result({"ok": message.get("ok") is True, "result": message.get("result"), "error": message.get("error")})


async def serve(socket, device: dict) -> None:
    """One Mac's socket, from its hello to its close. `device` is the paired device the token resolved to."""
    account, device_id = device["account_id"], device["id"]
    if not device.get("source_mac"):
        await _close(socket, 4409, "Another Mac provides this account's sources. Pair this Mac again and choose it to move them.")
        return
    try:
        first = await asyncio.wait_for(socket.receive_text(), HELLO_SECONDS)
        hello = json.loads(first) if len(first) <= MAX_FRAME else None
    except Exception:
        hello = None
    if not isinstance(hello, dict) or hello.get("type") != "hello":
        await _close(socket, 4400, "Send hello first.")
        return
    loop = asyncio.get_running_loop()
    channel = Channel(device_id, account, socket.send_text, socket.close, loop)
    with _lock:
        other = _channels.get(account)
        if other is not None and not other.closed and other.device_id != device_id:
            busy = True
        else:
            busy = False
            if other is not None:
                other.closed = True
                other.loop.call_soon_threadsafe(other.fail, None, OFFLINE)
            _channels[account] = channel
    if busy:
        await _close(socket, 4409, "Another Mac already provides sources for this account.")
        return
    logger.info("mac channel opened")
    try:
        _apply_hello(channel, hello)
        await _ready(channel)
        while not channel.closed:
            message = await socket.receive()
            if message.get("type") == "websocket.disconnect":
                break
            text = message.get("text")
            if text is None or len(text) > MAX_FRAME:
                await _close(socket, 1009, "Too large.")
                break
            try:
                data = json.loads(text)
            except ValueError:
                continue
            if not isinstance(data, dict):
                continue
            if data.get("type") == "hello":
                _apply_hello(channel, data)
                await _ready(channel)
            elif "ok" in data:
                _answer(channel, data)
    except Exception:
        logger.info("mac channel ended with an error")
    finally:
        channel.closed = True
        channel.fail(None, OFFLINE)
        with _lock:
            if _channels.get(account) is channel:
                _channels.pop(account, None)
        logger.info("mac channel closed")


async def _ready(channel) -> None:
    await channel.send({"type": "ready", "tools": sorted(channel.tools())})
    for source in _still_off(channel):
        await channel.send({"type": "source_off", "source": source})


async def _close(socket, code: int, reason: str) -> None:
    try:
        await socket.close(code=code, reason=reason)
    except Exception:
        pass


# -- a token ending ------------------------------------------------------------------------------------------------

def _drop_channel(account: str, device_id: str) -> None:
    with _lock:
            channel = _channels.get(account)
            if channel is not None and channel.device_id == device_id:
                channel.closed = True
                _channels.pop(account, None)
                try:
                    channel.loop.call_soon_threadsafe(channel.fail, None, OFFLINE)
                except RuntimeError:
                    pass


def _wipe_all(account: str, device_id: str, username: str) -> None:
    """All four sources: staged copies deleted and history redacted (Mac plan, Privacy: "Unpairing the Mac does the
    same for all four"). Skipped for a deleted account: its folder, history included, is already gone."""
    try:
        from core.auth import auth_manager
        if not account or auth_manager.account_id(username) != account:
            return
        for source in SOURCES:
            wipe(account, source, history=True)
        with _lock:
            data = _state(account)
            (data.get("off") or {}).pop(device_id, None)
            _save_state(account, data)
    except Exception:
        logger.exception("mac sources could not be wiped")


def ended(rows: list) -> None:
    """A Mac was unpaired, or its account's password changed or the account was deleted: forget its channel at once
    (the socket itself is closed by core/middleware.py's guard) and, if it provided the sources, wipe all four. A Mac
    that had already handed its sources to another Mac was wiped then; wiping again would remove the new Mac's results."""
    for device_id, row in rows:
        if (row.get("kind") or "phone") != "mac":
            continue
        _drop_channel(row.get("account_id"), device_id)
        if row.get("source_mac"):
            _wipe_all(row.get("account_id"), device_id, row.get("username"))


def replaced(device_id: str, row: dict) -> None:
    """A newly paired Mac took the account's sources (claim with replace_source_mac): this one's channel closes, the
    Mac is told every source is off, and all four are wiped. The Mac stays paired."""
    account = row.get("account_id")
    channel = _channel(account)
    if channel is not None and channel.device_id == device_id:
        async def tell():
            for source in SOURCES:
                await channel.send({"type": "source_off", "source": source})
            await channel._close(code=4409, reason="Another Mac now provides this account's sources.")
        try:
            asyncio.run_coroutine_threadsafe(tell(), channel.loop)   # fire and forget; the wipe below does not wait on it
        except Exception:
            pass
    _drop_channel(account, device_id)
    _wipe_all(account, device_id, row.get("username"))


from core import phone_devices as _phone_devices  # noqa: E402
_phone_devices.ended_row_listeners.append(ended)
_phone_devices.source_mac_replaced_listeners.append(replaced)
