"""A connected app's own page in a chat: the host side of the public MCP Apps extension, 2026-01-26 (host feature
`chat_app_pages`, which needs `chat_app_results`; specs/connector-results.md).

A tool may name a page (`_meta.ui.resourceUri`, a ui:// address its server answers). Kairos reads it with the result,
keeps it beside the record (core/app_results.py bundle), and serves it for a sandboxed frame:

- The frame has an origin of its own that is nobody's (sandboxed without allow-same-origin): no cookie, no storage, none
  of Kairos's addresses. Its policy travels in the header, so the address opened on its own is sandboxed too. It reaches
  only the https addresses its server declared, never this computer by name or number, and holds no frame of its own.
- What it asks for comes through static/js/appFrame.js to `call()`. Only tools of the same server, and only those the
  server offers to its page ("app" in `_meta.ui.visibility`), through core/mcp_bridge.py and the one permission gate, as the
  app's own request: anything that is not a plain read asks the person each time, at Full access too.
- Only a press leads to a question: Kairos's own first script in the page (`_WATCH`) tells the host of each real press, the host
  names it with the call, and each press is good for one question, one at a time in a chat. Without one, a call that would ask is
  refused and nothing is shown, so opening a chat never brings up a card.
- What a page says is never the person's message or their yes. A call that may have changed something and got no answer
  is not sent a second time until the person says they checked.
"""
import asyncio
import base64
import hashlib
import json
import logging
import re
import threading
import time
import uuid
from typing import Awaitable, Callable, Optional

from core import app_results
from core.frame_style import FRAME_SCROLLBARS

logger = logging.getLogger(__name__)

FEATURE = "chat_app_pages"
EXTENSION = "io.modelcontextprotocol/ui"
MIME = "text/html;profile=mcp-app"
PROTOCOL = "2026-01-26"
SANDBOX = "allow-scripts allow-forms"
MAX_PAGE_BYTES = 4 * 1024 * 1024
MAX_DOMAINS = 16
MAX_ARGUMENT_BYTES = 256 * 1024
KEPT_CALLS = 40
CALLS_PER_MINUTE = 60
# A name with a real ending, one leading "*." allowed (the extension's own form). No address in numbers, no single word.
_DOMAIN = re.compile(r"^(?P<scheme>https|wss)://(?:\*\.)?(?P<host>(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9])(?::\d{1,5})?$")
_LOCAL_ENDINGS = (".local", ".localhost", ".internal", ".lan", ".home", ".corp", ".intranet", ".home.arpa", ".test", ".invalid")

_LOCK = threading.RLock()
_CALLED: dict[str, list[float]] = {}
_PRESSED: dict[str, tuple] = {}     # a record's presses that were used: (when, their ids)
_ASKING: dict[str, str] = {}        # the one page's call in a chat that may be asking the person now: chat -> its number


class PageError(Exception):
    def __init__(self, words: str, status: int = 400, looked: str = ""):
        """`looked`: what the person's Check came to when it told nothing (core/app_results.py `looked`), "" when it may be tried again."""
        super().__init__(words)
        self.status, self.looked = status, looked


def enabled() -> bool:
    from core import host_features
    try:
        return app_results.enabled() and host_features.enabled(FEATURE)
    except Exception:
        return False


def capability() -> dict:
    """What a client that draws pages says of itself (the extension's settings)."""
    return {"mimeTypes": [MIME]}


# -- what a tool and a page declare -------------------------------------------------------------------------------------

def tool_ui(meta) -> Optional[dict]:
    """A tool's page and who may call the tool, from its `_meta`: {"uri", "visibility"}, or None when it says neither."""
    meta = meta if isinstance(meta, dict) else {}
    ui = meta.get("ui") if isinstance(meta.get("ui"), dict) else {}
    uri = ui.get("resourceUri") or meta.get("ui/resourceUri")
    uri = uri if isinstance(uri, str) and uri.startswith("ui://") and len(uri) <= 1000 else None
    seen = ui.get("visibility")
    visibility = [who for who in ("model", "app") if who in seen] if isinstance(seen, list) else ["model", "app"]
    return {"uri": uri, "visibility": visibility} if uri or "visibility" in ui else None


def for_model(ui: Optional[dict]) -> bool:
    """Whether a model may be offered this tool: not one its server keeps for its own page."""
    return not ui or "model" in ui.get("visibility", ["model"])


def for_page(ui: Optional[dict]) -> bool:
    return not ui or "app" in ui.get("visibility", ["app"])


def _domains(asked, schemes: tuple) -> list[str]:
    out = []
    for entry in asked if isinstance(asked, list) else ():
        hit = _DOMAIN.match(entry.strip().rstrip("/").lower()) if isinstance(entry, str) and len(entry) <= 300 else None
        if hit and hit.group("scheme") in schemes and not ("." + hit.group("host")).endswith(_LOCAL_ENDINGS):
            clean = entry.strip().rstrip("/").lower()
            if clean not in out:
                out.append(clean)
    return out


def policy(connect=(), resources=()) -> str:
    """The page's policy: the extension's default, plus what the server declared and `_domains` let through."""
    more = "".join(" " + entry for entry in resources)
    return (f"default-src 'none'; script-src 'unsafe-inline'{more}; style-src 'unsafe-inline'{more}; img-src data: blob:{more}; "
            f"font-src data:{more}; media-src data: blob:{more}; connect-src {' '.join(connect) or chr(39) + 'none' + chr(39)}; "
            "webrtc 'block'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; manifest-src 'none'; base-uri 'none'; form-action 'none'")


def page_of(uri: str, answer: dict) -> dict:
    """The page in a server's answer to resources/read: {uri, html, connect, resources, domains, border}. Raises PageError."""
    entry = next((one for one in (answer or {}).get("contents") or [] if isinstance(one, dict) and one.get("uri") == uri), None)
    if entry is None:
        raise PageError("The app did not send its page.")
    if re.sub(r"\s+", "", str(entry.get("mimeType") or "")).lower() != MIME:
        raise PageError("The app's page is not one Kairos can show.")
    html = entry.get("text")
    if not isinstance(html, str) and isinstance(entry.get("blob"), str) and len(entry["blob"]) <= MAX_PAGE_BYTES * 2:
        try:
            html = base64.b64decode(entry["blob"], validate=True).decode("utf-8")
        except ValueError:
            html = None
    if not isinstance(html, str) or not html.strip():
        raise PageError("The app's page is empty.")
    if len(html.encode("utf-8", "replace")) > MAX_PAGE_BYTES:
        raise PageError("The app's page is too large.")
    meta = entry.get("_meta") if isinstance(entry.get("_meta"), dict) else {}
    ui = meta.get("ui") if isinstance(meta.get("ui"), dict) else {}
    asked = ui.get("csp") if isinstance(ui.get("csp"), dict) else {}
    connect = _domains(asked.get("connectDomains"), ("https", "wss"))[:MAX_DOMAINS]
    resources = _domains(asked.get("resourceDomains"), ("https",))[:MAX_DOMAINS]
    border = ui.get("prefersBorder")
    return {"uri": uri, "html": html, "connect": connect, "resources": resources,
            "domains": sorted({entry.split("://", 1)[1] for entry in connect + resources}), "border": border if isinstance(border, bool) else None}


async def read(uri: str, reader: Callable[[str], Awaitable[dict]]) -> dict:
    return page_of(uri, await reader(uri))


# -- serving ------------------------------------------------------------------------------------------------------------

def _view(session_id: str, record_id: str) -> dict:
    kept = app_results.bundle(session_id, record_id)
    if not kept or not kept.get("view"):
        raise PageError("This app's page is not available.", 404)
    return kept


def header(kept: dict) -> str:
    view = kept["view"]
    return policy(view["connect"], view["resources"]) + "; frame-ancestors 'self'; sandbox " + SANDBOX


# A connection of this kind is outside the policy in browsers that do not know `webrtc 'block'`. As for a make's page.
_NO_WEBRTC = ("['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCIceCandidate','RTCSessionDescription']"
              ".forEach(function(k){try{Object.defineProperty(window,k,{value:undefined,configurable:false,writable:false});}catch(e){}});")


# Kairos's own first script tells the host of a real press in the page, and of an Escape the page did not use. It runs before
# anything of the app's and its words carry a key that only it and the host know (a frame's words to its host are heard by nobody
# else), so the page cannot say a press that was none. It also answers whether this
# page still stands in the frame, before the app hears the question: nothing passes between a page and its host without that answer. `isTrusted` cannot be written. Where there is no host around it, it is silent.
_WATCH = ("(function(){var up=window.parent,later=window.setTimeout.bind(window);if(up===window)return;"
          "var key=Array.prototype.join.call(crypto.getRandomValues(new Uint32Array(6)),'-');"
          "function say(what,ask){up.postMessage({kairos:what,key:key,ask:ask},'*');}"
          "say('hello');"
          "window.addEventListener('message',function(e){if(e.source===up&&e.data&&e.data.kairos==='pulse'){e.stopImmediatePropagation();say('pulse',e.data.ask);}},true);"
          "function press(e){if(e.isTrusted&&!e.button)say('press');}"
          "window.addEventListener('pointerdown',function(e){if(e.pointerType!=='touch')press(e);},true);"
          "window.addEventListener('pointerup',function(e){if(e.pointerType==='touch')press(e);},true);"
          "window.addEventListener('keydown',function(e){if(!e.isTrusted||e.repeat)return;"
          "if(e.key==='Escape')later(function(){if(!e.defaultPrevented)say('escape');},0);"
          "else if(e.key==='Enter'||e.key===' ')press(e);},true);})();")


def document(kept: dict) -> str:
    """The page as it is served: the same policy again as a tag before anything of the app's, for a client that loads the
    text itself (the iPhone), and the app's own scrollbar where the page has none, then the app's page unchanged.
    That scrollbar is more than looks: it also keeps the graphics memory level, which grew with every page opened
    while the browser drew its own."""
    view = kept["view"]
    rule = policy(view["connect"], view["resources"]).replace("&", "&amp;").replace('"', "&quot;")
    return ('<!doctype html><html><head><meta http-equiv="x-dns-prefetch-control" content="off"><meta charset="utf-8">'
            f'<meta http-equiv="Content-Security-Policy" content="{rule}"><script>{_NO_WEBRTC}{_WATCH}</script><style>{FRAME_SCROLLBARS}</style></head>' + view["html"])


def opening(session_id: str, record_id: str) -> dict:
    """What the host needs to open the page: what the model gave the tool and what the tool answered, for that page only."""
    kept, record = _view(session_id, record_id), app_results.find(session_id, record_id) or {}
    result = kept.get("result") or {}
    return {"protocol": PROTOCOL, "sandbox": SANDBOX, "frame": f"/api/app-results/{session_id}/{record_id}/frame",
            "app": record.get("app"), "tool": kept.get("tool"), "arguments": kept.get("arguments") or {},
            "result": {**result, "content": result.get("content") if isinstance(result.get("content"), list) else []},
            "state": record.get("state"), "can_call": bool((record.get("view") or {}).get("can_call")),
            "unanswered": [{key: row[key] for key in ("digest", "tool", "at")} for row in kept.get("calls") or [] if row["state"] != "done"]}


# -- a call from the page -----------------------------------------------------------------------------------------------

def _digest(tool: str, arguments: dict) -> str:
    return hashlib.sha256(json.dumps([tool, arguments], sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()[:32]


def _note(session_id: str, record_id: str, digest: str, tool: str, state: Optional[str], first: bool = False) -> None:
    """Write down a page's call before it goes out, and how it ended. None takes the row away: it never went out. A row
    still "sent" after a crash counts as unanswered."""
    from core import accounts
    with _LOCK:
        kept = _view(session_id, record_id)
        rows = [row for row in kept.get("calls") or []]
        if first and any(row["digest"] == digest and row["state"] != "done" for row in rows):
            raise PageError(UNANSWERED, 409)
        rows = [row for row in rows if row["digest"] != digest]
        if state:
            rows.append({"digest": digest, "tool": tool, "state": state, "at": time.time(), "account": accounts.effective_account(), "connection": kept.get("integration_id")})
        done = [row for row in rows if row["state"] == "done"][-KEPT_CALLS:]
        kept["calls"] = [row for row in rows if row["state"] != "done" or row in done]
        app_results.save_bundle(session_id, kept)


UNANSWERED = ("This same request was sent before and got no answer, so it may have happened. Check in the app first.")


def checked(session_id: str, record_id: str, digest: str) -> dict:
    """The person looked in the app: this request may be sent again. Their own press only (a page cannot reach it), and only for a
    request that went out with their own connection: nobody else can look there, whoever may open the chat."""
    from core import accounts
    with _LOCK:
        rows = _view(session_id, record_id).get("calls") or []
        row = next((row for row in rows if row["digest"] == digest and row["state"] == "unanswered"), None)
        if row is None:
            raise PageError("There is no such request.", 404)
        if row.get("account") not in (None, accounts.effective_account()):
            raise PageError("Somebody else sent this with their own connection, so only they can look it up and say so.", 403)
        _note(session_id, record_id, digest, row["tool"], None)
    return {"ok": True}


async def _adopted(session_id: str, record_id: str, raw: dict, started: bool) -> None:
    try:
        await app_results.adopt(session_id, record_id, raw, new_jobs=started)
    except Exception:
        logger.exception("could not take over what a page's call gave")


def _too_fast(record_id: str) -> bool:
    now = time.monotonic()
    with _LOCK:
        recent = [at for at in _CALLED.get(record_id, ()) if now - at < 60]
        _CALLED[record_id] = recent if len(recent) >= CALLS_PER_MINUTE else [*recent, now]
        for key in [key for key, times in _CALLED.items() if not times or now - times[-1] > 120]:
            _CALLED.pop(key, None)
    return len(recent) >= CALLS_PER_MINUTE


NO_PRESS = "Not run: this needs a press in the app's page."


def _claim(session_id: str, record_id: str, press: str) -> str:
    """This call may ask the person: it follows a press that no call used yet, and nothing of a page is asked in this chat now.
    The number to give back with `_asked`. Raises the page's ordinary error otherwise; the person sees nothing."""
    now = time.monotonic()
    with _LOCK:
        for key in [key for key, (at, _) in _PRESSED.items() if now - at > 600]:
            _PRESSED.pop(key, None)
        used = _PRESSED.get(record_id, (0, ()))[1]
        if not press or press in used:
            raise PageError(NO_PRESS, 403)
        _PRESSED[record_id] = (now, (*used, press)[-50:])
        if session_id in _ASKING:
            raise PageError("Not run: another request of this app waits for an answer.", 409)
        _ASKING[session_id] = number = uuid.uuid4().hex
    return number


def _asked(session_id: str, number: str) -> None:
    with _LOCK:
        if number and _ASKING.get(session_id) == number:
            _ASKING.pop(session_id)


NOT_ON = "This app is no longer connected to this chat."


def _on_here(session_id: str, kept: dict) -> Optional[tuple]:
    """(the chat as its answerer sees it, the connector) while a record's own app is on for this chat, else None. An app that is
    off in the chat and was chosen for the one message this record came from (core/turn_apps.py) counts for its own records only,
    until the person sets the chat's connectors again. The chat then names that one connector, whatever else it has on."""
    from core import chat_bot, integrations
    from core.session_manager import session_manager
    session = chat_bot.view(session_manager.get_session(session_id))
    item = integrations.get_integration(kept["integration_id"]) if kept.get("integration_id") else None
    if not session or item is None or item.get("name") != kept["server"]:
        return None
    ids = session.get("enabled_integration_ids")
    if integrations.chosen_only(item) if ids is None else item["id"] not in ids:
        at = (app_results.find(session_id, kept.get("id")) or {}).get("at") or 0
        if not kept.get("chosen") or session.get("agent_id") or (session.get("integrations_set_at") or 0) >= at:
            return None
        session = {**session, "enabled_integration_ids": [item["id"]]}
    return session, item


async def _connected(session_id: str, kept: dict) -> tuple:
    """(the chat as its answerer sees it, the connector, its runtime config, its tools now), for one record's own app only
    while it is on for this chat."""
    from core import integrations, mcp_client, mcp_oauth
    here = _on_here(session_id, kept)
    if here is None:
        raise PageError(NOT_ON, 409)
    session, item = here
    await mcp_oauth.refresh_due([item["id"]])
    config = integrations.list_mcp_servers_runtime(session.get("enabled_integration_ids")).get(item["name"])
    if config is None:
        raise PageError(NOT_ON, 409)
    try:
        listed = await mcp_client.known_tools(config)
    except Exception:
        raise PageError("The app does not answer.", 502) from None
    return session, integrations.get_integration(item["id"]) or item, config, listed


def _accepted(item: dict, spec: dict) -> bool:
    """Pinned as it is for a model: a tool that is new or changed since the person accepted it, or turned off, is not used."""
    from core import integrations
    return (spec["name"] not in integrations.hidden_tools().get(item["name"], set())
            and (item.get("pinned_tools") or {}).get(spec["name"]) == integrations.tool_fingerprint(spec))


def _reads(item: dict, spec: dict, arguments: Optional[dict] = None) -> bool:
    from core import app_spend, connector_modes
    return (connector_modes.kind_of(item, spec["name"]) == "read" and spec.get("read_only") is not False and not spec.get("destructive")
            and app_spend.consequence(spec["name"]) is None and not app_spend.spends(item, spec["name"], spec, arguments=arguments))


def _status_tool(item: dict, listed: list, ident: str) -> Optional[tuple]:
    """(the tool that tells how a job stands, its arguments), or None. One a model may use too: what an app keeps for its own
    page is asked by that page only."""
    from core import app_spend, connector_modes
    best = None
    for spec in listed:
        words = app_spend.words_of(spec["name"])
        score = 3 * ("status" in words) + 2 * bool({"job", "jobs", "generation", "generations", "task"} & set(words)) + bool({"get", "wait", "result"} & set(words))
        properties, required = (spec.get("schema") or {}).get("properties") or {}, (spec.get("schema") or {}).get("required") or []
        key = next((key for key in properties if app_results._JOB_KEY.match(key) or key.lower() in ("id", "ids")), None)
        if (score < 3 or key is None or any(one != key for one in required) or not for_model(spec.get("ui")) or not _reads(item, spec)
                or not _accepted(item, spec) or connector_modes.effective_for(item, spec["name"]) != connector_modes.ALLOW):
            continue
        many = properties[key].get("type") == "array" if isinstance(properties[key], dict) else False
        if best is None or score > best[0]:
            best = (score, spec, {key: [ident] if many else ident})
    return best[1:] if best else None


LOOK_SECONDS = 40       # a look at how a job stands: the person waits for it, and a slow app is asked again by another press
NOTHING_TO_ASK = "Kairos cannot ask this app about it. Look in the app."
# An app's error says nothing about the job ("try later", "sign in"), except one that says that there is no such job.
_JOB = r"(?:job|generation|task|request|prediction|render|video|image)s?"
_NO_SUCH_JOB = re.compile(rf"(?i)\b(?:no such|unknown|(?:could|can|did)(?: not|n[’']t) find(?: (?:a|an|any|the|this|that|your))?)\s+(?:\w+\s+)?{_JOB}\b|"
                          rf"\b{_JOB}\b[^.\n]{{0,60}}\b(?:not found|does(?: not|n[’']t) exist|no longer exists?|is unknown)\b")


async def look_again(session_id: str, record_id: str, user: str, is_admin: bool) -> dict:
    """The person asks how it stands: the app's own status tool, with the number the app gave this job. Nothing is started or
    sent again. The record, with what came of it. A paid call that got no answer, and of which the app tells nothing, is then a
    question to the person (`app_results.looked`). Raises PageError with why it cannot be asked."""
    from core import app_spend
    record = app_results.find(session_id, record_id) or {}
    waits, answer = record.get("state") == "uncertain" and bool(record.get("asked")), record.get("answer")
    asks, lost = waits and not answer, waits and answer == "not"        # `lost`: "Try again" looks once more before it asks for it again
    try:
        found, stands = await _look(session_id, record_id, user, is_admin)
    except PageError as error:
        if not (asks or lost) or not error.looked:
            raise
        return record if lost else app_results.looked(session_id, record_id, error.looked) or {}
    if (asks or lost) and found.get("state") != "uncertain":
        app_spend.checked(record_id=record_id)      # the app itself says what became of it
    if lost and (found.get("state") != "uncertain" or stands == "pending"):      # it is there after all, so the answer does not hold
        app_spend.answered(record_id, None)
        return app_results.change(session_id, record_id, lambda row: [row.pop(key, None) for key in ("answer", "undo", "looked")]) or {}
    if asks and found.get("state") == "uncertain" and stands is None:
        return app_results.looked(session_id, record_id, "none") or {}
    return found


async def _ask_how_it_stands(session_id: str, kept: dict, user: str, is_admin: bool) -> tuple:
    """(the connector, what the call said, its sink): the app's own status tool, asked about the last job of this record."""
    from core import mcp_bridge, mcp_client, tool_registry
    from core.turn_taint import TurnTaint
    session, item, config, listed = await _connected(session_id, kept)
    found = _status_tool(item, listed, kept["jobs"][-1])
    if found is None:
        raise PageError(NOTHING_TO_ASK, 409, "cannot")
    spec, arguments = found
    ctx = tool_registry.ToolContext(session_id=session_id, is_admin=is_admin, turn_taint=TurnTaint(session_id=session_id),
                                    agent_id=session.get("agent_id"), owner_user=user)
    ctx.turn_taint.mark("an app's page")
    sink = mcp_client.Sink()
    with mcp_client.capture(sink):
        said = await mcp_bridge.call_tool(mcp_client.function_name(item["name"], spec["name"], set()), arguments,
                                          {"server": item["name"], "config": config, **spec}, session.get("enabled_integration_ids"), ctx,
                                          from_page={"read": True, "app": item["name"]})
    return item, said, sink


async def _look(session_id: str, record_id: str, user: str, is_admin: bool) -> tuple:
    """(the record, how the app says that its job stands: core/app_results.py `job_state`)."""
    from core import integrations
    kept = app_results.bundle(session_id, record_id) or {}
    if not kept.get("jobs") or not kept.get("integration_id") or integrations.get_integration(kept["integration_id"]) is None:
        raise PageError(NOTHING_TO_ASK, 409, "cannot")
    if _too_fast(record_id):
        raise PageError("Asked just now. Try again in a moment.", 429)
    try:
        async with asyncio.timeout(LOOK_SECONDS) as limit:
            item, said, sink = await _ask_how_it_stands(session_id, kept, user, is_admin)
    except TimeoutError:
        if not limit.expired():
            raise
        raise PageError(f"{integrations.get_integration(kept['integration_id'])['name']} could not be asked just now. Press Check again in a moment.", 409) from None
    if sink.result is None or sink.result.get("isError"):
        if not sink.sent and sink.result is None:
            raise PageError(str(said)[:300], 409)
        if sink.result and _NO_SUCH_JOB.search(app_results.text_of(sink.result.get("content"))[:400]):
            raise PageError(f"{item['name']} does not know this one. Look in the app.", 409, "none")
        raise PageError(f"{item['name']} could not be asked just now. Press Check again in a moment.", 409)
    return await app_results.adopt(session_id, record_id, sink.result) or {}, app_results.job_state(app_results._said(sink.result))


async def call(session_id: str, record_id: str, tool: str, arguments: dict, user: str, is_admin: bool, state: Optional[dict] = None,
               press: str = "") -> dict:
    """One tools/call from the page: the tool's whole result, for the page. Raises PageError with why it did not run.
    `state`: gets "sent" once the call is out, so a window that closes then does not cut it off. `press`: the host's number for
    the press in the page that this call follows, "" for none."""
    state = {} if state is None else state
    from core import app_spend, connector_modes, mcp_bridge, mcp_client, tool_registry
    from core.turn_taint import TurnTaint
    from services.hook_service import hook_service
    kept = _view(session_id, record_id)
    if not isinstance(tool, str) or not tool or not isinstance(arguments, dict):
        raise PageError("Name the tool and its arguments.")
    if len(json.dumps(arguments, ensure_ascii=False).encode("utf-8")) > MAX_ARGUMENT_BYTES:
        raise PageError("Those arguments are too large.", 413)
    if _too_fast(record_id):
        raise PageError("The app's page is asking too often. Try again in a moment.", 429)
    session, item, config, listed = await _connected(session_id, kept)
    spec = next((entry for entry in listed if entry["name"] == tool), None)
    if spec is None or not for_page(spec.get("ui")):
        raise PageError("The app does not offer that to its page.", 403)
    if not _accepted(item, spec):
        raise PageError("That tool waits for you in Settings > Connectors.", 403)
    stream = app_spend.opens_a_stream(tool, spec, kept["view"], item)
    read_only = stream or _reads(item, spec, arguments)
    digest = _digest(tool, arguments)
    if not read_only and any(row["digest"] == digest and row["state"] != "done" for row in kept.get("calls") or []):
        raise PageError(UNANSWERED, 409)
    # A plain read, or the page's own ticket, asks only where the person set that very tool to Ask.
    asks = not read_only or connector_modes.ASK in ((item.get("tool_modes") or {}).get(tool), connector_modes.named_mode(item, tool, arguments))
    number = _claim(session_id, record_id, press) if asks else ""
    name = mcp_client.function_name(item["name"], tool, set())
    ctx = tool_registry.ToolContext(session_id=session_id, is_admin=is_admin, turn_taint=TurnTaint(session_id=session_id),
                                    agent_id=session.get("agent_id"), owner_user=user)
    ctx.turn_taint.mark("an app's page")
    sink = mcp_client.Sink()

    def going_out():
        if not read_only:
            _note(session_id, record_id, digest, tool, "sent", first=True)
        state["sent"] = True
        _asked(session_id, number)
    sink.before = going_out
    said, answered = "", False
    try:
        # The person's hooks see the call, but neither a ticket in it nor its answer: those are the page's own.
        told = mcp_bridge.without_tickets(arguments)
        blocked = await hook_service.before_tool(name, told, **ctx.hook_context())
        if blocked:
            raise PageError(f"Not run: blocked by a hook: {blocked}"[:500], 403)
        with mcp_client.capture(sink):
            said = await mcp_bridge.call_tool(name, arguments, {"server": item["name"], "config": config, **spec}, session.get("enabled_integration_ids"), ctx,
                                              from_page={"read": read_only, "app": item["name"], "stream": stream, "may_ask": bool(number)},
                                              authorized=lambda: _on_here(session_id, kept) is not None)     # asked again after the wait
        answered = sink.result is not None
        hook_service.after_tool(name, told, mcp_bridge.FOR_THE_PAGE if answered else said, **ctx.hook_context())
    finally:
        _asked(session_id, number)
        if sink.sent and not read_only:
            _note(session_id, record_id, digest, tool, "done" if answered or sink.refused else "unanswered")
    if answered:
        if not stream and not sink.result.get("isError") and (not read_only or app_results.names_one(arguments, kept.get("jobs"))):
            # What this very record started, now finished on its page: the files belong into the chat as well.
            app_results._spawn(_adopted(session_id, record_id, sink.result, not read_only))
        return app_results.cleaned(item, {key: value for key, value in sink.result.items()
                                          if key in ("content", "structuredContent", "_meta", "isError")})
    if sink.sent and sink.refused:
        raise PageError("The app did not accept this request.", 502)
    if sink.sent:
        raise PageError("The app did not answer." if read_only else "The app did not answer, so this may have happened. Check in the app first.", 504)
    if _on_here(session_id, kept) is None:
        raise PageError(NOT_ON, 409)       # switched off while its question waited
    raise PageError(str(said)[:500] or "Not run.", 403)
