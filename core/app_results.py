"""What a connected app returned, kept on the chat's reply as it was, not only as text (host feature `chat_app_results`;
the shape and its rules: specs/connector-results.md).

One record for one connector call, the same for every model: Claude Code makes the call itself and hands us the typed
result (core/brain.py), every other model's call goes through core/mcp_bridge.py, and the Higgsfield add-on makes its own.
What the model reads is not changed by any of this.

- `begin()` when a call is about to go out, then `progress()`, then `finished()`, `failed()` or `drop()`.
- The turn's live feed gets the whole record on every change (`RunContext.app_queue`). `take()` puts the records on the
  reply; a file that is still on its way then changes the saved reply when it lands.
- Pictures, video, sound and files become the chat's own files (core/app_media.py). Nothing is shown from the app's address.
- Beside the record a private file holds what is too large for a reply and what only the app's own page may see (its
  arguments, the whole result with `_meta`, the page): `bundle()`. It is listed nowhere and served by no file route.

Everything here is the app's words: text for a screen, never an instruction, and never the person's.
"""
import asyncio
import base64
import binascii
import hashlib
import json
import logging
import re
import time
import uuid
import weakref
from copy import deepcopy
from pathlib import Path
from typing import Awaitable, Callable, Optional

from core import accounts, app_media, runs
from core.app_media import Refused

logger = logging.getLogger(__name__)

FEATURE = "chat_app_results"
TEXT_CHARS = 2000
DATA_BYTES = 32 * 1024            # structured content kept inline on a record
REPLY_DATA_BYTES = 256 * 1024     # and on all of one reply's records together
BUNDLE_BYTES = 8 * 1024 * 1024
BUNDLE_VALUES = 200_000             # and so many values at most: going through more of them holds up everything else
MAX_RECORDS = 60                  # as many as a reply's chips (core/connector_products.py)
MAX_MEDIA, MAX_LINKS = 12, 20
REPLY_MEDIA, REPLY_MEDIA_BYTES = 40, 800 * 1024 * 1024      # all of one reply's records together
MAX_NOTES, NOTE_CHARS = 5, 1000
MAX_JOBS = 40
STILL_BYTES = 2 * 1024 * 1024
PROGRESS_SECONDS = 0.3
SAVE_TRIES = 20
SWEEP_GRACE_SECONDS = 3600

# Records whose files are still on their way in this process. A saved "fetching" that is not here was cut off.
_ACTIVE: set[str] = set()
_CALLS: "weakref.WeakValueDictionary[str, Call]" = weakref.WeakValueDictionary()    # whose record is still written from here
_ADOPTING: "weakref.WeakValueDictionary[str, asyncio.Lock]" = weakref.WeakValueDictionary()
_TASKS: set[asyncio.Task] = set()

# What Claude Code writes in place of bytes it saved itself (measured with 2.1.310).
_SAVED_PICTURE = re.compile(r"^\[Image: source: (?P<path>[^\n]+)\]$")
_SAVED_FILE = re.compile(r"^\[(?:Audio|Resource|Image|Video)[^\n]*\] Binary content \((?P<mime>[^,()\s]+)[^)]*\) saved to (?P<path>[^\n]+)$")
_LINK_LINE = re.compile(r"^\[Resource link: [^\n]*\] \S+$")
_MEDIA_KEY = re.compile(r"(image|video|audio)(?:_|)ur[il]$", re.I)
_ADDRESS = re.compile(r"https://[^\s<>\"'`)\]}]+")
# Mail holds other people's pictures, and fetching one tells its sender that the mail was read. Only what such an app
# hands over as a file is taken, never an address found in its words.
_MAIL = frozenset({"gmail", "email", "outlook"})
_JOB_KEY = re.compile(r"(?i)^(?:job|request|generation|task|prediction|render)s?_?ids?$|^(?:job|generation|task|prediction)$")
_JOB_PLACE = re.compile(r"(?i)^(?:jobs?|results?|generations?|items|data|tasks?|predictions?)$")
# Where an answer repeats what the call was given: a picture that stands there was not made by it, and its number is no job.
_GIVEN = re.compile(r"(?i)^(?:params|parameters|args|arguments|inputs?|(?:input|reference)_?(?:images?|videos?|audios?|medias?|files?)(?:_?ur[il]s?)?)$")
_JOB_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{5,127}")
_JOB_STATES = {"completed": "completed complete succeeded success done finished ready", "failed": "failed failure error errored canceled cancelled rejected expired nsfw",
               "pending": "queued pending processing running in_progress in_queue waiting submitted started starting created rendering generating accepted"}
_NO_ANSWER = re.compile(r"(?i)\btimed? ?out\b|\btimeout\b|connection (?:was )?(?:closed|lost|reset|dropped)|\baborted\b|no answer"
                        # What Claude Code writes when a call went out and nothing it can read came back (measured with 2.1.310).
                        r"|(?:^|: )(?:fetch failed|terminated$)|unable to connect\. is the computer|\bE(?:CONN[A-Z]+|PIPE|TIMEDOUT)\b|socket hang up"
                        r"|unexpected content type|\bsse stream\b|connection to mcp server .{0,200}? was closed|the tool may have"
                        r"|unexpected end of json|json parse error|unexpected token .{0,200}? is not valid json"
                        r"|^(?:error: )?internal (?:server )?error\b")
_POSTED = re.compile(r"(?i)error posting to endpoint(?: \(HTTP (\d+)\))?")
_CODE = re.compile(r"(?i)\bMCP error (-?\d+)\b")
# The protocol's errors for a request that was not taken up: malformed, no such tool, wrong arguments. Any other may come after the work began.
REFUSED = (-32600, -32601, -32602)
# A check of what the tool made, not of what was asked: the tool ran, whatever number the error has.
_RAN = re.compile(r"(?i)\boutput schema\b|\bstructured content\b|\boutput validation\b")
_SIGN_IN = re.compile(r"(?i)\b401\b|unauthori[sz]ed|authentication required|requires? (?:re-?)?auth|sign[- ]?in (?:again|required|expired)|token (?:has )?expired|re-?authenticate")


def enabled() -> bool:
    from core import host_features
    try:
        return host_features.enabled(FEATURE)
    except Exception:
        return False


def _clip(text: str, limit: int) -> str:
    text = str(text or "").replace("\x00", "")
    return text if len(text) <= limit else text[:limit - 1].rstrip() + "…"


def _spawn(work: Awaitable) -> asyncio.Task:
    task = asyncio.ensure_future(work)
    _TASKS.add(task)
    task.add_done_callback(_TASKS.discard)
    return task


def more_than(value, limit: int) -> bool:
    """Whether data holds more than `limit` values. Looks no further than that."""
    left, seen = [value], 0
    while left:
        entry = left.pop()
        seen += 1
        if isinstance(entry, (dict, list)):
            seen += len(entry)
            if seen <= limit:
                left += [inner for inner in (entry.values() if isinstance(entry, dict) else entry) if isinstance(inner, (dict, list))]
        if seen > limit:
            return True
    return False


def cleaned(item: Optional[dict], value):
    """`value` without the secrets of its connection or of a bot, through nested lists and dicts."""
    from core import integrations
    from core.bot_held_secrets import held
    secrets = sorted(integrations.secret_values(item), key=len, reverse=True) if item else []

    def walk(entry, depth):
        if isinstance(entry, str):
            for secret in secrets:
                entry = entry.replace(secret, "[hidden]")
            return held.scrub(entry)
        if depth > 40:
            return None
        if isinstance(entry, dict):
            return {walk(str(key), depth): walk(inner, depth + 1) for key, inner in entry.items()}
        if isinstance(entry, list):
            return [walk(inner, depth + 1) for inner in entry]
        return entry
    return walk(value, 0)


def text_of(content) -> str:
    """The words of a result's content, however it came."""
    if isinstance(content, str):
        return content
    return "\n".join(str(block.get("text") or "") for block in content or [] if isinstance(block, dict) and block.get("type") == "text")


def no_answer(content) -> bool:
    """Whether an error leaves open what became of the call: nobody waited any longer, or what came back is no answer of the app's."""
    said = text_of(content)
    if ran(said):
        return True
    posted, coded = _POSTED.search(said[:400]), _CODE.search(said[:400])
    if posted:      # the app's web address answered with an error: only its own words in the body can say that it refused
        return posted[1] != "401" and not _refused(said[posted.end():])
    if coded:
        return int(coded[1]) not in (*REFUSED, 401) and not sign_in_refused(said[coded.end():])
    return bool(_NO_ANSWER.search(said[:400]))


def _refused(body: str) -> bool:
    """Whether the body of a web error is the app's plain no: one of the protocol's refusals, or a sign-in it does not take."""
    try:
        found = json.JSONDecoder().raw_decode(body[body.index("{"):])[0]
    except (ValueError, RecursionError):
        return False
    error = found.get("error")
    inner = error if isinstance(error, dict) else {}
    codes = [inner.get("code"), inner.get("status"), found.get("code"), found.get("status")]
    words = " ".join(str(one) for one in (error if isinstance(error, str) else "", inner.get("message"), found.get("message")) if one)
    return inner.get("code") in REFUSED or 401 in codes or sign_in_refused(words)


def ran(words: str) -> bool:
    return bool(_RAN.search(str(words or "")[:2000]))


def sign_in_refused(words: str) -> bool:
    return bool(_SIGN_IN.search(str(words or "")[:600]))


def jobs_in(value) -> list[str]:
    """The app's own numbers for what it is making, from the data of a result."""
    found, left, looked = [], [(None, value, True)], 0
    while left and looked < 2000 and len(found) < MAX_JOBS:
        (key, entry, near), looked = left.pop(0), looked + 1
        if isinstance(entry, dict):
            left += [(str(name), inner, bool(_JOB_PLACE.match(str(name)))) if isinstance(inner, (dict, list)) else (str(name) if str(name).lower() != "id" or near else None, inner, False)
                     for name, inner in list(entry.items())[:300] if not (isinstance(inner, (dict, list)) and _GIVEN.match(str(name)))]
        elif isinstance(entry, list):
            left += [(key, inner, near) for inner in entry[:300]]
        elif isinstance(entry, str) and key and (_JOB_KEY.match(key) or key.lower() == "id") and _JOB_ID.fullmatch(entry) and entry not in found:
            found.append(entry)
    return found


def names_one(value, jobs) -> bool:
    """Whether the arguments of a call name one of these jobs, wherever they stand."""
    known, left, looked = set(jobs or ()), [value], 0
    while known and left and looked < 2000:
        entry, looked = left.pop(0), looked + 1
        if isinstance(entry, str) and entry in known:
            return True
        left += list(entry.values())[:300] if isinstance(entry, dict) else entry[:300] if isinstance(entry, list) else []
    return False


def job_state(value) -> Optional[str]:
    """completed, failed or pending, when the app's answer says how its job stands; None when it says nothing, or both."""
    said, left, looked = set(), [value], 0
    while left and looked < 500:
        entry, looked = left.pop(0), looked + 1
        if isinstance(entry, dict):
            for key, inner in entry.items():
                if str(key).lower() in ("status", "state", "job_status") and isinstance(inner, str):
                    said |= {name for name, named in _JOB_STATES.items() if inner.strip().lower().replace(" ", "_").replace("-", "_") in named.split()}
                elif isinstance(inner, (dict, list)):
                    left.append(inner)
        elif isinstance(entry, list):
            left += entry[:100]
    return "pending" if "pending" in said else next(iter(said)) if len(said) == 1 else None


class Call:
    """One connector call while it is recorded. Every method is safe to call late or twice; none ever raises."""

    def __init__(self, context: "runs.RunContext", record: dict, *, item: Optional[dict], server: str, name: str,
                 arguments: dict, read: bool):
        self.context, self.record, self.item = context, record, item
        self.server, self.name, self.arguments, self.read = server, name, arguments, read
        self.begun, self.sent = record["at"], False
        self.placed = self.taken = self.over = self.dropped = False
        self._told, self._changed, self._saving = 0.0, False, False
        self.chosen = False             # its app is off in the chat and was chosen for this one message
        self.jobs: list[str] = []       # the app's numbers for what this call started
        self.sources: list[str] = []    # which addresses its files came from, as a digest: the same one is not taken twice
        if record["id"]:
            _CALLS[record["id"]] = self

    # -- telling --------------------------------------------------------------------------------------------------------
    def tell(self) -> None:
        if self.dropped:
            return
        if self.taken:
            self._changed = True
            if not self._saving:
                self._saving = True
                _spawn(self._save())
        else:
            self.context.app_queue.put_nowait(self)

    async def _save(self) -> None:
        """One writer at a time, so an older state never lands on a newer one."""
        try:
            tries = 0
            while self._changed and tries < SAVE_TRIES:      # the reply is written a moment after its records are taken
                self._changed, state = False, deepcopy(self.record)
                if await asyncio.to_thread(_update_saved, self.context.session_id, self.context.run_id, state):
                    from services import chat_live
                    chat_live.broadcast_owner({"type": "app_result_saved", "sessionId": self.context.session_id,
                                               "runId": self.context.run_id, "value": state})
                else:
                    self._changed, tries = True, tries + 1
                    await asyncio.sleep(0.25)
        except Exception:
            logger.exception("could not update a saved app result")
        finally:
            self._saving = False

    # -- the call's life ------------------------------------------------------------------------------------------------
    def went_out(self) -> None:
        self.sent = True

    def paid_for(self, about: Optional[dict]) -> None:
        """What the person said yes to, with its price (app_spend.told): a screen names it when no answer comes."""
        if about:
            self.record["asked"] = about

    def copy(self) -> dict:
        return deepcopy(self.record)

    def progress(self, value, total=None, message=None) -> None:
        if self.over:
            return
        number = lambda v: v if isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and abs(v) < 1e12 else None
        self.record["progress"] = {"value": number(value), "total": number(total), "message": _clip(self.clean(message), 200)}
        if time.monotonic() - self._told >= PROGRESS_SECONDS:
            self._told = time.monotonic()
            self.tell()

    def clean(self, text) -> str:
        return cleaned(self.item, str(text or ""))

    def clean_data(self, value):
        return cleaned(self.item, value)

    def job(self, ident: str, state: str) -> None:
        """The app's own job this call started (Higgsfield's, addon_packages/_creative)."""
        self.record["job"] = {"id": ident, "state": state}

    def drop(self) -> None:
        """The call was refused before it went out: nothing came back, so nothing is kept."""
        if self.over or self.dropped:
            return
        self.record.update(state="stopped", progress=None, dropped=True)      # on the live feed only: nothing of it is saved
        self.tell()
        self.over = self.dropped = True

    @property
    def may_have_happened(self) -> bool:
        """It went out and may have changed something, or cost something: the person was asked about its price, whatever the server calls it."""
        return self.sent and (not self.read or bool(self.record.get("asked")))

    def failed(self, why: str = "", uncertain: Optional[bool] = None) -> None:
        """No result came. A call that may have changed something and went out without an answer is `uncertain`: it may have
        happened, so no screen offers to try it again. A caller that knows says so itself."""
        if self.over:
            return
        self.over = True
        if uncertain is None:
            uncertain = self.may_have_happened and not (self.read and sign_in_refused(why))
        self.record.update(state="uncertain" if uncertain else "failed", progress=None, text=_clip(self.clean(why), TEXT_CHARS))
        self._needs(why)
        self.tell()

    def _needs(self, why) -> None:
        """What only the person can put right before this app works again."""
        if self.item and self.record["state"] == "failed" and sign_in_refused(why):
            self.record.update(need="sign_in", connector=self.item["id"])

    def _follows(self, state: Optional[str]) -> None:
        """This call asked after something an earlier one of the turn started: both records say so, and the earlier one's job
        moves on. A screen can show the two as one."""
        for other in self.context.app_calls:
            if other is not self and not other.dropped and names_one(self.arguments, other.jobs):
                self.record["about"] = other.record["id"]
                if state and other.record["job"]:
                    other.record["job"]["state"] = state
                    other.tell()
                return

    def cut_off(self) -> None:
        """The turn ended while the call was out."""
        if not self.over:
            self.record.update(state="uncertain" if self.may_have_happened else "stopped", progress=None)

    def finished(self, raw: dict, *, saved_in: Optional[Path] = None, view: Optional[Callable] = None) -> None:
        """`raw`: the result as the protocol writes it (content, structuredContent, _meta, isError). `saved_in`: the one
        folder where Claude Code put this conversation's files. `view`: finds the app's page for this result, as (address, reader,
        whether its buttons can call), or None when the tool names none; awaited beside the turn, never in it."""
        if self.over:
            return
        self.over = True
        try:
            wanted = self._read_result(raw, saved_in)
        except Exception:
            logger.exception("could not read an app's result")
            wanted = []
            self.record["state"] = "failed" if raw.get("isError") else "done"
        try:
            from core import app_uploads
            app_uploads.noted(self.context.session_id, self.name or self.record["tool"], self.record["app"], raw)
        except Exception:
            logger.exception("could not read an app's upload addresses")
        try:
            from core import app_spend
            if self.item and not raw.get("isError"):
                app_spend.noticed(self.item.get("id"), self.name, raw)
            if not raw.get("isError"):
                app_spend.heard_of(self.item, self.server or self.record["tool"][5:].partition("__")[0], self.name, raw)
        except Exception:
            logger.exception("could not note that an app's tool is paid for")
        structured = raw.get("structuredContent")
        if wanted or structured is not None or view or self.jobs:
            _ACTIVE.add(self.record["id"])
            _spawn(self._complete(raw, wanted, view))
        self.tell()

    def _read_result(self, raw: dict, saved_in: Optional[Path]) -> list[tuple]:
        record, texts, wanted, links, seen = self.record, [], [], [], set()

        def media(kind_mime: str, name, source, size=None, url=""):
            if url:
                if url in seen or _address_key(url) in self.sources:
                    return
                seen.add(url)
            if len(wanted) >= MAX_MEDIA or self.context.app_state.get("media", 0) >= REPLY_MEDIA:
                record["left_out"] = record.get("left_out", 0) + 1       # said, never dropped without a word
                return
            self.context.app_state["media"] = self.context.app_state.get("media", 0) + 1
            if url:
                self.sources.append(_address_key(url))
            kind = app_media.kind_of(kind_mime)
            entry = {"key": str(len(wanted) + 1), "id": None, "kind": kind, "name": app_media.shown_name(self.clean(name), url, kind),
                     "mime": app_media.base_mime(kind_mime) or None, "size": size if isinstance(size, int) and size >= 0 else None,
                     "state": "fetching"}
            record["media"].append(entry)
            wanted.append((entry, source))

        def link(block: dict):
            url, mime = str(block.get("uri") or ""), app_media.base_mime(block.get("mimeType"))
            mime = mime or app_media.ending_mime(url) or ""
            name = block.get("title") or block.get("name")
            if app_media.web_address(url) and mime and (app_media.kind_of(mime) != "file" or mime in app_media.FILE_TYPES
                                                        or mime in app_media.EXTENSIONS):
                media(mime, name, ("url", url, mime), block.get("size"), url)
            elif shown_host(url) and url not in seen and len(links) < MAX_LINKS:
                seen.add(url)
                links.append({"title": _clip(" ".join(self.clean(name or url).split()), 120), "url": self.clean(url), "host": shown_host(url)})

        content = raw.get("content")
        blocks = content if isinstance(content, list) else [{"type": "text", "text": content}] if isinstance(content, str) else []
        pictures = []       # a picture Claude Code also saved whole: the next line names the file
        for block in blocks:
            if not isinstance(block, dict):
                continue
            kind = block.get("type")
            if kind == "text":
                line = str(block.get("text") or "")
                hit = (_SAVED_PICTURE.match(line) or _SAVED_FILE.match(line)) if saved_in else None
                if hit:
                    path = _inside(saved_in, hit.group("path"))
                    if path is None:
                        continue
                    if "mime" in hit.groupdict():
                        media(hit.group("mime"), "", ("file", path, hit.group("mime")))
                    elif pictures:
                        entry, source = pictures.pop(0)
                        wanted[[w[0] for w in wanted].index(entry)] = (entry, ("file", path, source[2], source))
                    continue
                if saved_in and _LINK_LINE.match(line):
                    continue
                texts.append(line)
            elif kind in ("image", "audio"):
                inner = block.get("source") if isinstance(block.get("source"), dict) else {}
                data, mime = block.get("data") or inner.get("data"), block.get("mimeType") or inner.get("media_type") or kind + "/unknown"
                if isinstance(data, str) and data:
                    before = len(wanted)
                    media(mime, "", ("base64", data, mime))
                    if saved_in and kind == "image" and len(wanted) > before:
                        pictures.append(wanted[-1])
            elif kind == "resource" and isinstance(block.get("resource"), dict):
                inner = block["resource"]
                if str(inner.get("uri") or "").startswith("ui://"):
                    continue        # a page, not a file: core/app_views.py reads the one the tool names
                name = Path(str(inner.get("uri") or "").split("?")[0]).name
                mime = inner.get("mimeType") or app_media.MIME_BY_ENDING.get(Path(name).suffix.lower()) or "application/octet-stream"
                if isinstance(inner.get("blob"), str):
                    media(mime, name, ("base64", inner["blob"], mime))
                elif isinstance(inner.get("text"), str):
                    media(mime if app_media.kind_of(mime) == "file" else "text/plain", name, ("text", inner["text"], mime))
            elif kind == "resource_link":
                link(block)
        for entry in raw.get("resourceLinks") or []:
            if isinstance(entry, dict):
                link(entry)

        structured = raw.get("structuredContent")
        text = "\n".join(texts).strip()
        parsed = _json(text)
        if structured is not None and parsed == structured:
            text = ""        # Claude Code writes the structured content in place of the app's own words
        if record["app"]["product"] not in _MAIL:
            for found, mime in _addresses(structured if structured is not None else parsed):
                media(mime, "", ("url", found, mime), None, found)
            if not self.read and parsed is None:       # a tool that made something says where it is
                for found in _ADDRESS.findall(text):
                    found = found.rstrip(".,;:!?")
                    mime = app_media.ending_mime(found)
                    if mime and app_media.kind_of(mime) != "file" and app_media.web_address(found):
                        media(mime, "", ("url", found, mime), None, found)
        record.update(state="failed" if raw.get("isError") else "done", progress=None, links=links,
                      text=_clip(self.clean(text), TEXT_CHARS))
        said = structured if structured is not None else parsed
        if said is not None and not self.read:
            from core import app_spend
            record["cost"] = self.clean_data(app_spend.said_cost({"structuredContent": said}))
        state = job_state(said)
        self._follows(state)
        if not self.read and record["state"] == "done":
            self.jobs = jobs_in(said)
            if self.jobs and state and record["job"] is None:
                record["job"] = {"id": self.jobs[0], "state": state}
        if raw.get("isError"):
            self._needs(text or texts)
        if structured is not None:
            # What has more values than this is longer than DATA_BYTES in any case: only its size is told, so it need not be gone through.
            far = more_than(structured, DATA_BYTES // 2)
            data = structured if far else self.clean_data(structured)
            size = max(len(json.dumps(data, ensure_ascii=False).encode("utf-8")), DATA_BYTES + 1 if far else 0)
            record["data_size"] = size
            record["data"] = data if size <= DATA_BYTES else None
        return wanted

    async def _complete(self, raw: dict, wanted: list, view: Optional[Callable]) -> None:
        try:
            await asyncio.gather(*(self._keep(entry, source) for entry, source in wanted))
            page = None
            try:
                view = await view() if view else None
            except Exception as error:
                logger.info("an app's page could not be looked up: %s", type(error).__name__)
                view = None
            if view:
                uri, reader, can_call = view
                from core import app_views
                try:
                    page = await app_views.read(uri, reader)
                    self.record["view"] = {"state": "ready", "border": page["border"], "domains": page["domains"], "can_call": bool(can_call)}
                except Exception as error:
                    logger.info("an app's page could not be read: %s", type(error).__name__)
                    self.record["view"] = {"state": "unavailable", "border": None, "domains": [], "can_call": False}
            if page or raw.get("structuredContent") is not None or self.jobs:
                body = await asyncio.to_thread(self._bundle, raw, page)
                if body:
                    new_bundle(self.context.session_id, body, self.record["at"])
                elif page:
                    self.record["view"].update(state="unavailable")
        except Exception:
            logger.exception("could not finish an app's result")
        finally:
            _ACTIVE.discard(self.record["id"])
            self.tell()

    async def _keep(self, entry: dict, source: tuple) -> None:
        try:
            kept = await _bring(source, entry["name"])
            used = self.context.app_state.get("media_bytes", 0) + kept["size"]
            if used > REPLY_MEDIA_BYTES:
                raise Refused("too_large")      # of the whole reply; the file is taken by nobody, so the sweep removes it
            self.context.app_state["media_bytes"] = used
            entry.update(_register(self.context.session_id, kept, entry, self.record["at"]))    # on this thread, as every writer of a chat's document
        except Refused as refused:
            entry.update(state="failed" if refused.reason in ("unreachable", "expired") else "refused", reason=refused.reason)
        except Exception:
            logger.exception("an app's file could not be kept")
            entry.update(state="failed", reason="unreachable")
        if len(self.record["media"]) > 1:
            self.tell()

    def _bundle(self, raw: dict, page: Optional[dict]) -> Optional[dict]:
        result = {key: raw[key] for key in ("content", "structuredContent", "_meta", "isError") if key in raw}
        if more_than(result, BUNDLE_VALUES):
            return None
        result = self.clean_data(result)
        body = {"v": 1, "id": self.record["id"], "server": self.server, "tool": self.name,
                "integration_id": (self.item or {}).get("id"), "arguments": self.clean_data(self.arguments), "result": result,
                "view": page, "calls": [], "jobs": self.jobs, "sources": self.sources,
                **({"chosen": True} if self.chosen else {})}
        if len(json.dumps(body, ensure_ascii=False).encode("utf-8")) > BUNDLE_BYTES:
            result["content"] = [block if isinstance(block, dict) and block.get("type") == "text" else
                                 {"type": "text", "text": "[left out: too large]"} for block in result.get("content") or []
                                 ] if isinstance(result.get("content"), list) else []
        if len(json.dumps(body, ensure_ascii=False).encode("utf-8")) > BUNDLE_BYTES:
            return None
        return body


# -- files --------------------------------------------------------------------------------------------------------------

def _inside(folder: Path, path: str) -> Optional[Path]:
    """The file Claude Code named, only when it really lies in this conversation's own folder. The line that names it can
    have been written by the app."""
    try:
        folder, found = Path(folder).resolve(strict=True), Path(path.strip()).resolve(strict=True)
        return found if found.is_file() and found.is_relative_to(folder) else None
    except (OSError, ValueError):
        return None


async def _bring(source: tuple, name: str) -> dict:
    kept = await _kept(source, name)
    return {**kept, "sides": await asyncio.to_thread(app_media.sides, kept["path"], kept["mime"])}


async def _kept(source: tuple, name: str) -> dict:
    how = source[0]
    if how == "url":
        return await app_media.fetch(source[1], source[2], name)
    if how == "file":
        try:
            return await asyncio.to_thread(app_media.keep_file, source[1], source[2], name)
        except (Refused, OSError):
            if len(source) > 3:
                return await _kept(source[3], name)
            raise
    if how == "text":
        return await asyncio.to_thread(app_media.keep_bytes, source[1].encode("utf-8"), source[2], name)
    if len(source[1]) * 3 // 4 > app_media.LIMITS[app_media.kind_of(source[2])] + 4:
        raise Refused("too_large")
    try:
        data = await asyncio.to_thread(base64.b64decode, source[1], None, True)
    except (binascii.Error, ValueError):
        raise Refused("wrong_type") from None
    return await asyncio.to_thread(app_media.keep_bytes, data, source[2], name)


def _register(session_id: str, kept: dict, entry: dict, at: float) -> dict:
    from core import chat_files
    name = app_media.shown_name(entry["name"], "", app_media.kind_of(kept["mime"]), kept["ending"])
    ident = chat_files.record_local(session_id, str(app_media.folder()), kept["path"].name, "app", name, created_at=at)
    return {"id": ident, "kind": app_media.kind_of(kept["mime"]), "name": name, "mime": kept["mime"], "size": kept["size"],
            "state": "ready", "url": f"/chat-files/{ident}", **(kept.get("sides") or {})}


def _address_key(url: str) -> str:
    """An address without the part that changes each time it is signed."""
    return hashlib.sha256(url.split("?")[0].split("#")[0].encode("utf-8", "replace")).hexdigest()[:16]


def shown_host(url: str) -> str:
    """Where a link of an app's really goes, for the screen to show beside its title: the host as the network reads it. ""
    for anything that is not a plain web address: another scheme, a name and password in it, no host."""
    from urllib.parse import urlsplit
    if not isinstance(url, str) or len(url) > 4000 or re.search(r"[\s\x00-\x1f\\\u202a-\u202e\u2066-\u2069]", url):
        return ""
    try:
        parts = urlsplit(url)
        host = (parts.hostname or "").encode("idna").decode("ascii") if parts.hostname else ""
        port = f":{parts.port}" if parts.port else ""
    except ValueError:      # UnicodeError is one
        return ""
    return host + port if parts.scheme in ("http", "https") and host and "@" not in parts.netloc else ""


def _json(text: str):
    if not text or text[0] not in "{[":
        return None
    try:
        return json.loads(text)
    except ValueError:
        return None


def _addresses(value) -> list[tuple[str, str]]:
    """The media addresses in structured content: a whole value that is one address, by its ending or by its field's name
    ("video_url"). An address inside a sentence is not one, and neither is one of what the call was given (_GIVEN)."""
    found, left = [], [(None, value)]
    while left and len(found) < MAX_MEDIA:
        key, entry = left.pop(0)
        if isinstance(entry, dict):
            left += [(name, inner) for name, inner in list(entry.items())[:500] if not _GIVEN.match(str(name))]
        elif isinstance(entry, list):
            left += [(key, inner) for inner in entry[:500]]
        elif isinstance(entry, str) and app_media.web_address(entry) and " " not in entry:
            mime = app_media.ending_mime(entry)
            named = _MEDIA_KEY.search(key) if isinstance(key, str) else None
            if mime and app_media.kind_of(mime) != "file":
                found.append((entry, mime))
            elif not mime and named:
                found.append((entry, named.group(1).lower() + "/unknown"))
        if len(left) > 5000:
            break
    return found


# -- one turn's records -------------------------------------------------------------------------------------------------

def begin(session_id: Optional[str], tool: str, arguments: dict, *, server: str = "", name: str = "", item: Optional[dict] = None,
          read: bool = False, admin: bool = False, chip: Optional[dict] = None) -> Optional[Call]:
    """The record of a call that is about to go out, or None (the feature is off, no chat, too many in this turn)."""
    if not session_id or not enabled():
        return None
    try:
        context = runs.of_session(session_id) or runs.current_for(session_id)
        if (context is None or context.session_id != session_id or context.app_state.get("over")
                or len(context.app_calls) >= MAX_RECORDS):
            return None
        from core import app_spend, connector_products
        chip = chip or connector_products.chip_for(tool, arguments, None, admin) or {}
        app = {key: chip.get(key) for key in ("product", "name", "mark", "color", "account", "kind")}
        app.update(product=app["product"] or "connector", name=app["name"] or server or "Connector", kind=app["kind"] or "mcp")
        if chip.get("icon"):
            app["icon"] = chip["icon"]
        record = {"v": 1, "id": "ar_" + uuid.uuid4().hex, "tool": tool[:200], "at": time.time(), "app": app,
                  "action": chip.get("action") or "Used a tool", "state": "running", "progress": None, "text": "", "media": [],
                  "links": [], "data": None, "data_size": 0, "view": None, "job": None, "cost": None}
        expected = app_spend.expects(name or tool.rsplit("__", 1)[-1], arguments) if not read else {}
        if expected:
            record["expects"] = expected
        if not read and app_spend.makes(name or tool.rsplit("__", 1)[-1]):
            record["makes"] = True
        call = Call(context, record, item=item, server=server, name=name, read=read,
                    arguments=arguments if isinstance(arguments, dict) else {})
        from core import turn_apps
        call.chosen = turn_apps.added(session_id, (item or {}).get("id"))
        context.app_calls.append(call)
        call.tell()
        return call
    except Exception:
        logger.exception("could not start an app result")
        return None


def _finished_at(timeline: list, index: int) -> Optional[float]:
    name = timeline[index].get("name")
    return next((step.get("at") for step in timeline[index + 1:] if step.get("kind") == "tool_finished" and step.get("name") == name), None)


def place(call: Call, timeline: list) -> None:
    """Give the record its step's own time, so a screen finds the step (and its chip) it belongs to. The step is the first
    one of that tool that no other record has and that had not ended when the call went out."""
    if call.placed:
        return
    from core import bot_tool_catalog, connector_products
    proxied = "mcp__kairos_apps__" + bot_tool_catalog.proxy_name(call.server, call.name, set()) if call.server else None
    claimed = {other.record["at"] for other in call.context.app_calls if other.placed}
    for index, step in enumerate(timeline or []):
        if step.get("kind") != "tool_started" or step.get("at") in claimed:
            continue
        if connector_products.called_tool(step.get("name"), step.get("detail")) != call.record["tool"] and step.get("name") != proxied:
            continue
        ended = _finished_at(timeline, index)
        if ended is not None and ended < call.begun - 0.05:
            continue
        call.record["at"], call.placed = step["at"], True
        return


def live(call: Call, timeline: list) -> Optional[dict]:
    """What the live feed sends for a change that came from the queue."""
    place(call, timeline)
    return deepcopy(call.record)


def take(context: "runs.RunContext", timeline: list) -> dict:
    """The turn is over: its records, for the reply. From here on a change goes to the saved reply."""
    context.app_state["over"] = True
    calls = [call for call in getattr(context, "app_calls", None) or [] if not call.dropped]
    room, kept = REPLY_DATA_BYTES, []
    for call in calls:
        call.cut_off()
        place(call, timeline)
        call.taken = True
        record = call.record
        if record["data"] is not None:
            if record["data_size"] > room:
                record["data"] = None
            else:
                room -= record["data_size"]
        kept.append(deepcopy(record))
    return {"app_results": sorted(kept, key=lambda record: record["at"])} if kept else {}


# -- saved records ------------------------------------------------------------------------------------------------------

def _update_saved(session_id: str, run_id: str, record: dict) -> bool:
    from core import session_manager_store as store
    with store.transaction():
        found = store.reply_for_run(session_id, run_id)
        rows = (found[1].get("app_results") or []) if found else []
        if not any(row.get("id") == record["id"] for row in rows):
            return False
        store.update_message_fields(session_id, found[0], {"app_results": [record if row.get("id") == record["id"] else row for row in rows]})
    return True


def shown(message: dict) -> dict:
    """A saved reply as a chat shows it: a file that was still on its way when Kairos closed (or when the chat was copied)
    did not come. The stored reply is not changed."""
    rows = message.get("app_results")
    if not isinstance(rows, list) or not any((entry.get("state") == "fetching" or row.get("state") == "running") and row.get("id") not in _ACTIVE
                                             for row in rows for entry in [{}, *(row.get("media") or [])]):
        return message
    rows = deepcopy(rows)
    for row in rows:
        if row.get("state") == "running":       # no saved call still runs: one that may have been paid for may have happened
            row.update(state="uncertain" if row.get("job") else "stopped", progress=None)
        for entry in row.get("media") or []:
            if entry.get("state") == "fetching" and row.get("id") not in _ACTIVE:
                entry.update(state="failed", reason="unreachable")
    return {**message, "app_results": rows}


def find(session_id: str, record_id: str) -> Optional[dict]:
    """One record of this chat, live or saved."""
    if not re.fullmatch(r"ar_[0-9a-f]{32}", str(record_id or "")):
        return None
    context = runs.of_session(session_id)
    for call in getattr(context, "app_calls", None) or []:
        if call.record["id"] == record_id and not call.dropped:
            return deepcopy(call.record)
    from core import session_manager_store as store
    message = store.reply_containing(session_id, record_id)
    return next((row for row in shown(message or {}).get("app_results") or [] if row.get("id") == record_id), None)


def change(session_id: str, record_id: str, alter: Callable[[dict], None]) -> Optional[dict]:
    """Change one record of this chat where it lives now, tell the screens, and give it back; None when there is none."""
    call = _CALLS.get(record_id)
    if call is not None and call.context.session_id == session_id and not call.dropped:
        alter(call.record)
        call.tell()
        return deepcopy(call.record)
    from core import session_manager_store as store
    from services import chat_live
    with store.transaction():
        found = store.reply_row_containing(session_id, record_id)
        rows = deepcopy(found[1].get("app_results") or []) if found else []
        record = next((row for row in rows if row.get("id") == record_id), None)
        if record is None:
            return None
        alter(record)
        store.update_message_fields(session_id, found[0], {"app_results": rows})
    chat_live.broadcast_owner({"type": "app_result_saved", "sessionId": session_id, "runId": found[1].get("run_id"), "value": record})
    return deepcopy(record)


async def adopt(session_id: str, record_id: str, raw: dict, *, new_jobs: bool = False) -> Optional[dict]:
    """What the app said later of what this record started (its page asked, or the person did): the files it names now come
    into the chat, and the job moves on. `new_jobs`: a call from the page that the person allowed started more of them."""
    lock = _ADOPTING.setdefault(record_id, asyncio.Lock())
    async with lock:
        kept, record = bundle(session_id, record_id), find(session_id, record_id)
        if not kept or not record or raw.get("isError"):
            return record
        from types import SimpleNamespace
        from core import integrations
        scratch = {"id": "", "tool": record["tool"], "at": record["at"], "app": record["app"], "media": [], "links": [], "job": None, "state": "done"}
        call = Call(SimpleNamespace(session_id=session_id, app_state={"media": len(record["media"])}, app_calls=[]), scratch,
                    item=integrations.get_integration(kept["integration_id"]) if kept.get("integration_id") else None,
                    server=kept["server"], name=kept["tool"], arguments={}, read=False)
        call.sources = list(kept.get("sources") or [])
        wanted, state = call._read_result(raw, None), job_state(_said(raw))
        if len(record["media"]) + len(wanted) > MAX_MEDIA * 2:
            wanted = wanted[:max(0, MAX_MEDIA * 2 - len(record["media"]))]
        kept["sources"] = call.sources[-200:]
        if new_jobs:
            kept["jobs"] = list(dict.fromkeys([*(kept.get("jobs") or []), *call.jobs]))[:MAX_JOBS]
        save_bundle(session_id, kept)
        for number, (entry, _) in enumerate(wanted, len(record["media"]) + 1):
            entry["key"] = str(number)

        def put(row: dict) -> None:
            if state and row.get("job"):
                row["job"]["state"] = state
            if wanted or state == "completed":
                row["state"] = "done"
            elif state == "failed" and not row["media"]:
                row["state"] = "failed"
            row["media"] = [*row["media"], *(dict(entry) for entry, _ in wanted)]

        def landed(row: dict) -> None:
            ready = {entry["key"]: entry for entry, _ in wanted}
            row["media"] = [dict(ready.get(entry["key"], entry)) for entry in row["media"]]
        if not wanted and not (state and (record.get("job") or {}).get("state") != state) and record["state"] != "uncertain":
            return record
        _ACTIVE.add(record_id)
        try:
            change(session_id, record_id, put)
            await asyncio.gather(*(call._keep(entry, source) for entry, source in wanted))
        finally:
            _ACTIVE.discard(record_id)
        return change(session_id, record_id, landed)


def _said(raw: dict):
    from core import app_spend
    return app_spend.data_of(raw)


def looked(session_id: str, record_id: str, how: str) -> Optional[dict]:
    """The person pressed Check and it is still open: the app does not show the call ("none"), or cannot be asked about it ("cannot").
    Only now they are asked themself."""
    def put(record: dict) -> None:
        if record["state"] == "uncertain" and record.get("asked") and not record.get("answer"):
            record["looked"] = how
    return change(session_id, record_id, put)


def answer(session_id: str, record_id: str, went: Optional[bool]) -> Optional[dict]:
    """What the person found in the app about a paid call that got no answer, on its record; None takes it back, which `undo` on the
    record allows until the same is asked for again (core/app_spend.py `asked_anew`). ValueError when it is no question (any more)."""
    def put(record: dict) -> None:
        if record["state"] != "uncertain" or not record.get("asked"):
            raise ValueError("This result is not waiting for your answer.")
        if went is None:
            if not record.pop("undo", None):
                raise ValueError(ANEW)
            record.pop("answer", None)
        elif record.get("answer"):
            raise ValueError("You have answered this already.")
        elif not record.get("looked"):
            raise ValueError("Press Check first: Kairos looks in the app before it asks you.")
        else:
            record.update(answer="went" if went else "not", undo=True)
    return change(session_id, record_id, put)


ANEW = "This can't be undone any more: the same was asked for again since."


def add_note(session_id: str, record_id: str, text: str, by: str = "") -> Optional[dict]:
    """The person's own note under a result; `by` "app": what the app's page said for the chat, kept as the app's words and never
    as the person's. It goes to no model and to no app. Raises ValueError with why not."""
    text = "".join(sign for sign in str(text or "") if sign == "\n" or sign.isprintable()).strip()
    if not text or len(text) > NOTE_CHARS:
        raise ValueError(f"Write a note of at most {NOTE_CHARS} characters.")

    def put(record: dict) -> None:
        if sum(1 for note in record.get("notes") or [] if note.get("by", "") == by) >= MAX_NOTES:
            raise ValueError(f"This result already has {MAX_NOTES} notes.")
        record["notes"] = [*(record.get("notes") or []), {"text": text, "at": time.time(), **({"by": by} if by else {})}]
    return change(session_id, record_id, put)


def keep_still(session_id: str, record_id: str, png: bytes) -> Optional[dict]:
    """A still picture of the app's page as it looked, for when the chat is opened later. From Kairos's own window only."""
    from core import chat_files
    kept = bundle(session_id, record_id)
    if not kept or not kept.get("view"):
        return None
    if len(png) > STILL_BYTES or not png.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("Send a PNG picture of at most 2 MB.")
    try:
        found = app_media.keep_bytes(png, "image/png", "still.png")
    except Refused:
        raise ValueError("That picture cannot be read.") from None
    chat_files.record_local(session_id, str(app_media.folder()), found["path"].name, "app_view", "App picture")
    kept["still"] = found["path"].name
    save_bundle(session_id, kept)
    return change(session_id, record_id, lambda record: record["view"].update(still=True))


def still(session_id: str, record_id: str) -> Optional[Path]:
    name = (bundle(session_id, record_id) or {}).get("still")
    return _private_file(session_id, name) if isinstance(name, str) else None


def _private_file(session_id: str, name: str) -> Optional[Path]:
    from fastapi import HTTPException
    from core import chat_files
    from core.session_manager import session_manager
    for entry in (session_manager.get_session(session_id) or {}).get("chat_files") or []:
        if entry.get("origin") == "app_view" and entry.get("path") == name:
            try:
                return chat_files._safe_local(entry)
            except HTTPException:
                return None
    return None


def _bundle_file(session_id: str, record_id: str) -> Optional[Path]:
    return _private_file(session_id, f"{record_id}.json")


def bundle(session_id: str, record_id: str) -> Optional[dict]:
    """The private side of a record of this chat, or None."""
    from core.atomic_io import read_json
    path = _bundle_file(session_id, record_id) if re.fullmatch(r"ar_[0-9a-f]{32}", str(record_id or "")) else None
    found = read_json(str(path), None) if path and path.is_file() else None
    return found if isinstance(found, dict) and found.get("id") == record_id else None


def new_bundle(session_id: str, body: dict, at: float) -> None:
    from core import chat_files
    from core.atomic_io import write_json_atomic
    app_media.folder().mkdir(parents=True, exist_ok=True)
    name = f"{body['id']}.json"
    write_json_atomic(str(app_media.folder() / name), body)
    chat_files.record_local(session_id, str(app_media.folder()), name, "app_view", "App result", created_at=at)


def save_bundle(session_id: str, body: dict) -> bool:
    """Write a bundle back where it was read from."""
    from core.atomic_io import write_json_atomic
    path = _bundle_file(session_id, body["id"])
    if path is None:
        return False
    write_json_atomic(str(path), body)
    return True


def words(message: dict) -> list[str]:
    """One line for each record, for a chat written out as text: the app, what it did and the files it gave."""
    out = []
    for row in shown(message).get("app_results") or []:
        files = [entry["name"] for entry in row.get("media") or [] if entry.get("state") == "ready"]
        state = {"failed": " (failed)", "stopped": " (stopped)", "uncertain": " (no answer: it may have happened)"}.get(row.get("state"), "")
        if row.get("state") == "uncertain" and row.get("answer"):
            state = " (no answer; looked up in the app: " + ("it went through)" if row["answer"] == "went" else "it did not go through)")
        out.append(f"{(row.get('app') or {}).get('name') or 'Connector'}: {row.get('action') or 'Used a tool'}{state}"
                   + (f" [{', '.join(files)}]" if files else ""))
    return out


def sweep(now: Optional[float] = None) -> int:
    """Remove the app files that no chat of the same account holds any more (a chat in Recently deleted still holds its
    own). While one account's chats cannot be read, its files stay. Never raises."""
    from core import session_manager_store as store
    now, removed = time.time() if now is None else now, 0
    for account in {accounts.effective_account(), *accounts.all_accounts()}:
        try:
            with accounts.as_account(account):
                folder = app_media.folder()
                if not folder.is_dir():
                    continue
                keep = {entry.get("path") for doc in store.session_docs(include_trashed=True) for entry in doc.get("chat_files") or []
                        if entry.get("origin") in ("app", "app_view")}
                for path in folder.iterdir():
                    if path.is_file() and path.name not in keep and now - path.stat().st_mtime >= SWEEP_GRACE_SECONDS:
                        path.unlink()
                        removed += 1
        except Exception:
            logger.exception("could not sweep app files")
    return removed
