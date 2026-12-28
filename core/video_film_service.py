"""The service that films a shot of a Studio film (core/video_filmed.py): Higgsfield, over the connection the person has.

Two ways lead there, one at a time: the add-on's own sign-in (creative_tools.py), or, with the host feature `higgsfield_connector`,
the connector of Settings > Connectors (core/creative_move.py `carried`). `_line` picks it. Everything after that is the same for both.

- What is asked by itself: which models there are, how a job stands, the account's list; only tools that surely look (core/app_spend.py).
- The price and what is left come from the shared `app_spend.quote`: the app's own price tool, or "price unknown". The paid tool is never
  asked for its price, whatever its fields say.
- `film_submit` is the only step that spends credits. It takes nothing but a call that a yes named (`film_ask`), each of them once, and a
  call that got no answer is never made again: `film_find` looks for it in the account's own list. The guard is the connection's own: the
  add-on's jobs, or the connector's paid calls (`app_spend.going_out`), so a chat and a film know of each other's.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import threading
import time
import uuid

from core import accounts, addons, app_spend, creative_move, integrations, mcp_client, mcp_oauth, permissions

SERVICE = "Higgsfield"
FILM = "generate_video"
# What filming looks at: the tool, and the field it must take. One counts only when the account lists it as it was accepted, declares that
# it only reads, is known to only look (app_spend.known_look), and does not keep it for the service's own screens.
_LOOKS = {"models": {"models_explore": "type", "models_list": "type"}, "job": {"jobs_wait": "jobs", "job_status": "jobId"}, "list": {"show_generations": None}}
_yes: dict[str, dict] = {}
_lists: dict[tuple, dict] = {}      # what a connection offered when its film was begun
_busy: set[str] = set()
_connected: dict = {}
_lock = threading.RLock()


class FilmUnanswered(Exception):
    """The paid call was made and no answer came: it may be running, and paid for."""


class FilmRefused(ValueError):
    """The service said no: nothing was made."""


class FilmBusy(ValueError):
    """The account's connection is at work: nothing was sent, and it may be tried again."""


class FilmStopped(Exception):
    """The person stopped it before the call left: nothing was sent."""


# -- the two ways to the account ----------------------------------------------------------------------------------------

def _digest(args) -> str:
    return app_spend.digest(SERVICE, FILM, args)


class _AddOn:
    """The add-on's own sign-in and its list of jobs."""
    where, ident = "in the Tool Store", None

    def __init__(self, user, made):
        self.user, self.made, self.row = user, made, made._account(user, "higgsfield")
        self.epoch = self.row.get("epoch")
        self.ready = bool(self.epoch and (self.row.get("oauth") or {}).get("tokens"))
        self.key = ("add-on", user)

    async def config(self):
        return await self.made._config(self.user)

    async def check(self):
        await self.made.check(self.user, "higgsfield")
        self.row = self.made._account(self.user, "higgsfield")

    def accepted(self, tools) -> list:
        """Those that are word for word what the person accepted in the Tool Store."""
        kept = {t["name"]: t for t in self.row.get("tools", []) if t["name"] not in self.row.get("app_only", [])}
        return [t for t in tools if (was := kept.get(t["name"])) and (was["description"], was["schema"] or {}, was["read_only"]) == (
            t["description"], t["schema"] if was["schema"] else {}, t["read_only"] is True)]

    def item(self) -> dict:
        """The connection as the shared price question knows an app: what was accepted is what the film was begun with."""
        tools = (_lists.get(self.key) or {}).get("tools", {})
        from core import connector_modes
        return {"name": SERVICE, "url": integrations.HIGGSFIELD["url"], "price_made_something": self.row.get("price_made_something") == self.epoch,
                "held_tools": {name: {} for name in self.hidden()}, "pinned_tools": {name: integrations.tool_fingerprint(t) for name, t in tools.items()},
                "pinned_marks": {name: app_spend.marks_of(connector_modes.hints_of(t)) for name, t in tools.items()}}

    def hidden(self) -> set:
        return set(self.row.get("held_tools", []))

    def pin(self):
        return (self.row.get("pins") or {}).get(FILM)

    def price_closed(self):
        self.made._update(self.user, "higgsfield", expected_epoch=self.epoch, price_made_something=self.epoch)

    def _job(self, args, state, begun=None):
        return self.made._job(self.user, "higgsfield", FILM, args, state, begun)

    def begin(self, args) -> str:
        begun = self._job(args, "pending")
        app_spend.asked_and_sent(f"add-on {self.user}", FILM, args)
        return begun

    def end(self, begun, args, answered) -> None:
        self._job(args, "completed" if answered else "uncertain", begun)

    def _rows(self, data, args):
        return [j for j in data["jobs"] if j["owner"] == self.user and j["digest"] == _digest(args)]

    def unclear(self, args) -> bool:
        return any(j["state"] in {"pending", "uncertain"} for j in self._rows(self.made._load(), args))

    def cleared(self, args, since) -> bool:
        """One that was answered while its shot does not know it (Kairos closed in between) is put there to be cleared."""
        with self.made._lock:
            data = self.made._load()
            row = max(self._rows(data, args), key=lambda j: j["at"], default=None)
            if row and row["state"] == "completed":
                row["state"] = "uncertain"; self.made._save(data)
            return bool(row) and row["state"] == "reviewed"

    def found(self, args, state="completed") -> None:
        with self.made._lock:
            data = self.made._load()
            for row in self._rows(data, args):
                if row["state"] in {"pending", "uncertain"}: row["state"] = state
            self.made._save(data)

    def answered(self, args, went) -> bool:
        """One that went through stays on the list: it is known, so nothing like it is sent. None takes a "not" back."""
        with self.made._lock:
            data = self.made._load()
            row = max(self._rows(data, args), key=lambda j: j["at"], default=None)
            if row is None or row["state"] == "completed":
                return False        # the same was asked for again since, and answered
            row["state"] = "reviewed" if went is False else "uncertain"
            self.made._save(data)
        return True


class _Connector:
    """The connector of Settings > Connectors, with the pins, the modes and the retry guard of every connector."""
    where = "in Settings > Connectors"

    def __init__(self, user, ident):
        self.user, self.ident, self.row = user, ident, integrations.get_integration(ident) or {}
        self.name = self.row.get("name") or SERVICE
        self.epoch = f"{ident}:{self.row.get('sign_in') or 'first'}"        # a new sign-in may be another account (app_spend.connected_again)
        self.ready = bool((self.row.get("oauth") or {}).get("tokens"))
        self.key = ("connector", accounts.effective_account())

    async def config(self):
        await mcp_oauth.refresh_due([self.ident])
        config = integrations.list_mcp_servers_runtime([self.ident]).get(self.name)
        if config is None:
            raise ValueError("Sign in to Higgsfield again in Settings > Connectors first.")
        return config

    async def check(self):
        await mcp_client.check(self.ident)
        self.row = integrations.get_integration(self.ident) or {}

    def accepted(self, tools) -> list:
        return [t for t in tools if app_spend._facts(self.row, t["name"], t)["same"]]

    def item(self) -> dict:
        return self.row

    def hidden(self) -> set:
        return integrations.hidden_tools([self.ident]).get(self.name, set())

    def pin(self):
        return (self.row.get("pinned_tools") or {}).get(FILM), (self.row.get("pinned_marks") or {}).get(FILM)

    def price_closed(self):
        """app_spend has written it down on the connector."""

    def begin(self, args) -> str:
        if self.unclear(args):
            raise ValueError("This request may already be running. Look in your Higgsfield account first.")
        return app_spend.going_out(self.name, FILM, args, connection=self.ident)

    def end(self, begun, args, answered) -> None:
        app_spend.ended(begun, answered)

    def unclear(self, args) -> bool:
        return app_spend.running(self.name, FILM, args, self.ident) or bool(app_spend.unanswered(self.name, FILM, args, self.ident))

    def cleared(self, args, since) -> bool:
        """The person's "checked" takes it off the list. The list forgets one after two weeks too: that says nothing."""
        return not self.unclear(args) and bool(since) and time.time() - since < app_spend.KEEP_SECONDS - 3600

    def found(self, args) -> None:
        app_spend.settled(self.name, FILM, args, self.ident)

    def answered(self, args, went) -> bool:
        return app_spend.answered_call(self.name, FILM, args, went, self.ident)


def _line(user):
    """This person's way to the account, or None. Never another person's: a connector is the current account's own."""
    if not user:
        return None
    if creative_move.moved():
        try:
            ident = creative_move.carried() if accounts.account_for_owner(user) == accounts.effective_account() else None
        except accounts.NoAccount:
            return None
        return _Connector(user, ident) if ident else None
    made = _add_on()
    return _AddOn(user, made) if made else None


def _add_on():
    if not addons.enabled("higgsfield"):
        return None
    try:
        return addons.module("creative_tools")
    except (OSError, ValueError):
        return None


def there() -> bool:
    """Is there a way at all, whoever asks."""
    return creative_move.moved() or _add_on() is not None


def connected() -> bool:
    """May a model be offered to film: the connector is there and signed in, or the add-on is installed. Nothing is asked of the service.
    Asked before each message, so the connectors are read again only when their file is another one."""
    if not creative_move.moved():
        return _add_on() is not None
    path = integrations.integrations_file()
    try:
        now = os.stat(path)
    except OSError:
        return False
    seen = (path, now.st_mtime_ns, now.st_size, now.st_ino)
    if _connected.get("seen") != seen:
        ident = creative_move.carried()
        _connected.update(seen=seen, is_=bool(ident and ((integrations.get_integration(ident) or {}).get("oauth") or {}).get("tokens")))
    return _connected["is_"]


def where(user) -> str:
    """Where the person sees to this connection, in words."""
    return _Connector.where if creative_move.moved() else _AddOn.where


CLEAR = "Look in your Higgsfield account and say under Render, Jobs whether it went through."


def site() -> str:
    """Where the person sees what their account made."""
    return app_spend.site_of(integrations.HIGGSFIELD, integrations.HIGGSFIELD)


def allowed(ctx) -> tuple:
    """(whose account, may this chat or bot film with it), from the session and the bot's grants, never from an argument."""
    if not creative_move.moved():
        made = _add_on()
        user, selected = made.principal(ctx.session_id, ctx.agent_id) if made else (None, [])
        return user, bool(user) and "higgsfield" in selected
    from core.session_manager import session_manager
    if ctx.agent_id:
        from core import tool_registry
        from services import bot_grants
        user = tool_registry._bot_scope(ctx)["owner"]
        line = _line(user)
        return user, bool(line and line.ready) and not bot_grants.mcp_refusal(
            ctx, {"server": line.name, "name": FILM}, mcp_client.function_name(line.name, FILM, set()), {})
    from core import turn_apps
    from core.auth import SINGLE_USER, auth_enabled
    session = session_manager.get_session(ctx.session_id) if ctx.session_id else None
    user = (session or {}).get("owner_user") or (SINGLE_USER if session and not auth_enabled() else None)
    line = _line(user)
    if not line or not line.ready:
        return user, False
    return user, line.name in integrations.list_mcp_servers_runtime(turn_apps.with_chosen(session, session.get("enabled_integration_ids")))


# -- what is asked of it ------------------------------------------------------------------------------------------------

def film_ready(user):
    """Is there an account that may film. Nothing is asked of the service."""
    line = _line(user)
    return bool(line and line.ready)


def _open(user, epoch):
    line = _line(user)
    if not epoch or not line or line.epoch != epoch or (_lists.get(line.key) or {}).get("epoch") != epoch:
        raise ValueError("The Higgsfield connection was removed or changed.")
    return line


def _spec(user, epoch, name):
    line = _open(user, epoch)
    spec = _lists[line.key]["tools"].get(name)
    if name in line.hidden():
        raise ValueError(f"Higgsfield's {name} is switched off or waits for your review {line.where}.")
    if spec is None:
        raise ValueError(f"This Higgsfield account offers no {name}.")
    return spec


async def film_open(user):
    """Read the account's tools again and say with which connection this film goes on."""
    line = _line(user)
    if not line or not line.ready:
        raise ValueError(f"Connect Higgsfield {where(user)} first.")
    await line.check()
    async with mcp_client._client(await line.config(), 25) as client:
        tools = await mcp_client.listed(client)
        screens = {t.name for t in await mcp_client.every_tool(client) if _screens_only(t)}
    line = _line(user)
    if line is None:
        raise ValueError("The Higgsfield connection was removed or changed.")
    _lists[line.key] = {"epoch": line.epoch, "tools": {t["name"]: t for t in line.accepted(tools) if t["name"] not in screens}}
    fields = _fields(_spec(user, line.epoch, FILM))
    if "params" not in fields and not {"model", "prompt"} <= set(fields):
        raise ValueError("Higgsfield's video tool takes something Kairos does not know yet.")
    if not _tool(line, "job") or not _tool(line, "list"):
        raise ValueError("This Higgsfield account offers no way to follow a video that was sent.")
    return line.epoch


def _screens_only(tool) -> bool:
    """Does the service keep this tool for its own screens (MCP Apps: _meta.ui.visibility)?"""
    ui = (getattr(tool, "meta", None) or {}).get("ui")
    seen = ui.get("visibility") if isinstance(ui, dict) else None
    return isinstance(seen, list) and "model" not in seen


def _fields(spec):
    return (spec["schema"] or {}).get("properties") or {}


def _tool(line, role):
    """The account's own tool for one of the looks, or None."""
    listed, item, hidden = _lists[line.key]["tools"], line.item(), line.hidden()
    return next((listed[name] for name, field in _LOOKS[role].items() if name in listed and name not in hidden and listed[name]["read_only"] is True
                 and (field is None or field in _fields(listed[name])) and app_spend.known_look(item, name, listed[name]) and app_spend._by_itself(item, name)), None)


def _answer(result):
    """What a tool answered as an object: its typed content, or the JSON it wrote."""
    found = getattr(result, "structured_content", None)
    if not isinstance(found, dict):
        text = "\n".join(t for t in (getattr(b, "text", None) for b in result.content or []) if t)
        try:
            found = json.loads(text)
        except ValueError:
            found = {"text": text}
        if not isinstance(found, dict):
            found = {"items": found}
    if set(found) == {"result"} and isinstance(found["result"], dict):
        found = found["result"]
    if getattr(result, "is_error", False):      # with words of its own it is a refusal; a bare failure says nothing about what was made
        found = {**found, "error": found.get("error") or found.get("text") or "it failed", "unsure": not found.get("error")}
    return found


async def _call(user, epoch, name, args, timeout):
    _spec(user, epoch, name)
    async with mcp_client._client(await _open(user, epoch).config(), timeout) as client:
        mcp_client.take_as_it_comes(client)
        return _answer(await client.call_tool(name, args))


async def _look(user, epoch, role, args):
    """Ask one of the account's reading tools, with those of the arguments that it takes."""
    spec = _tool(_open(user, epoch), role)
    if spec is None:
        raise ValueError("This Higgsfield account offers no tool for that.")
    return await _call(user, epoch, spec["name"], {k: v for k, v in args.items() if k in _fields(spec)}, 40)


def _rows(said):
    return next((v for v in (said.get("items"), said.get("models"), said.get("generations"), *said.values()) if isinstance(v, list)), [])


def _number(value, least=0, most=1e6):
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) and least <= value < most else None


def _walk(value, depth=0):
    if depth < 8:
        if isinstance(value, dict):
            yield value
        for inner in value.values() if isinstance(value, dict) else value if isinstance(value, list) else ():
            yield from _walk(inner, depth + 1)


def _text(value, most=300):
    if isinstance(value, dict):
        value = value.get("message") or value.get("detail") or value.get("code")
    return " ".join(str(value or "").split())[:most]


async def film_models(user, epoch):
    """The account's video models that film from words alone, in the service's order: [{id, name, durations, range, aspects}]."""
    try:
        said = await _look(user, epoch, "models", {"action": "list", "type": "video", "input": "text", "limit": 100})
    except ValueError:
        return []       # it lists none: the person names one
    out = []
    for row in _rows(said):
        ident = isinstance(row, dict) and (row.get("id") or row.get("model_id"))
        if ident and (row.get("output_type") not in (None, "video") or any(isinstance(m, dict) and m.get("required") is True for m in row.get("medias") or [])):
            continue        # it makes something else, or needs a picture or a video to begin with
        takes = {p["name"]: p for p in row["parameters"] if isinstance(p, dict) and isinstance(p.get("name"), str)} if isinstance(row.get("parameters"), list) else None
        if takes and any(p.get("required") in (True, "required") for name, p in takes.items() if name not in ("model", "prompt", "duration", "aspect_ratio")):
            continue        # it must be told something Kairos does not ask the person
        length = (takes or {}).get("duration") or {}
        if takes is not None and not (row.get("durations") or row.get("duration_range") or length.get("options") or length.get("default") or _number(length.get("max"), 1, 600)):
            continue        # it names no length of its own: it works on a video it is given
        if isinstance(ident, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}", ident):
            numbers = row.get("durations") or length.get("options")
            numbers = [d for d in numbers if isinstance(d, (int, float)) and not isinstance(d, bool) and 0 < d <= 60] if isinstance(numbers, list) else []
            span = row.get("duration_range") if isinstance(row.get("duration_range"), dict) else length
            least = span.get("min")
            if span is length and _number(least, -10, 1) is not None:
                least = 1       # "-1" there means: the model chooses
            span = [_number(least, 0, 600), _number(span.get("max"), 1, 600)]
            out.append({"id": ident, "name": _text(row.get("name") or ident, 60), "durations": sorted(numbers), "range": None if None in span or numbers else span,
                        "aspects": [a for a in row.get("aspect_ratios") or [] if isinstance(a, str)] if isinstance(row.get("aspect_ratios"), list) else []})
    # "auto" is the service's name for its first choice: the person reads which one that is.
    named = next((m["name"] for m in out if m["id"] == "auto"), None)
    first = next((m for m in out if m["id"] != "auto" and m["name"] == named), None)
    return [first, *(m for m in out if m is not first and m["id"] != "auto")] if first else out


def _film_args(spec, params):
    """The call in the form this account's own tool takes: its fields in `params`, as an object or as text, or on their own."""
    params = {k: int(v) if isinstance(v, float) and v.is_integer() else v for k, v in params.items()}
    field = (spec["schema"].get("properties") or {}).get("params")
    if field is None:
        return params
    return {"params": json.dumps(params, ensure_ascii=False) if isinstance(field, dict) and field.get("type") == "string" else params}


def film_call(user, epoch, *, model, prompt, seconds, aspect):
    """The paid call for one shot, exactly as it will be made."""
    return _film_args(_spec(user, epoch, FILM), {"model": model, "prompt": prompt, "duration": seconds, "aspect_ratio": aspect})


def _job_of(said):
    for row in _walk({k: said[k] for k in ("results", "jobs", "generation", "generations", "job", "result") if k in said}):
        ident = next((row[k] for k in ("job_id", "jobId", "id") if isinstance(row.get(k), str) and row[k]), None)
        if ident:
            return ident[:200]
    return next((said[k][:200] for k in ("job_id", "jobId", "id") if isinstance(said.get(k), str) and said[k]), None)


async def film_price(user, epoch, args):
    """What this very call would cost, by the shared rule (app_spend.quote): {price, unit, left}, each None when the service does not surely
    say it; `made`: it started something instead; the model, seconds and aspect it would really use, and `used`: whatever else it names."""
    line = _open(user, epoch)
    _spec(user, epoch, FILM)
    listed, hidden = _lists[line.key]["tools"], line.hidden()
    said = await app_spend.quote(await line.config(), FILM, args, item=line.item(), allowed=lambda name: name in listed and name not in hidden)
    if said.get("made"):
        line.price_closed()
    used, ours = said.get("used") or {}, {"model", "duration", "aspect_ratio"}
    out = {"price": said["amount"], "unit": said["unit"], "left": said["left"], "made": bool(said.get("made")), "used": {k: v for k, v in used.items() if k not in ours}}
    if _number(used.get("duration"), .5, 61): out["seconds"] = used["duration"]
    if re.fullmatch(r"[1-9]\d{0,2}:[1-9]\d{0,2}", str(used.get("aspect_ratio"))): out["aspect"] = used["aspect_ratio"]
    if isinstance(used.get("model"), str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}", used["model"]): out["model"] = used["model"]
    if len(ours & set(used)) != len({"model", "seconds", "aspect"} & set(out)):
        out["price"] = None         # it would use something Kairos cannot send: the price is not for this call
    return out


def film_changed(user, epoch, calls) -> bool:
    """Was one of these very calls asked about before, for another sign-in, and not sent since?"""
    line = _line(user)
    now = app_spend.account_of(line.row) if line and line.ident else str(epoch)
    return bool(line) and any([app_spend.asked_for_another(line.ident or f"add-on {user}", now, FILM, call) for call in calls])


def film_changed_words(user) -> str:
    line = _line(user)
    return app_spend.changed_words(line.row if line and line.ident else None, SERVICE)


async def film_ask(user, epoch, calls, *, title, description, whole, price, surface, hold="", shown=None, is_admin=False, agent_id=None, tainted=False):
    """One question for exactly these calls, at every level. Returns (what the yes is known by, or None, and why not)."""
    line = _open(user, epoch)
    spec, pin = _spec(user, epoch, FILM), line.pin()
    decision = await permissions.decide(
        surface=surface, tool="creative_tools", title=title, description=description, whole=whole, is_admin=is_admin, agent_id=agent_id, force_prompt=True,
        arguments={"account_owner": user, "provider": "higgsfield", "action": "call", "name": spec["name"], "arguments": {"calls": calls}, "price": price,
                   **({"connector": line.ident} if line.ident else {})},
        mcp=(line.ident, FILM) if line.ident and agent_id else None, choices=app_spend.CHOICES, shown=shown,
        # The account it is asked for: a yes kept in the Inbox counts for that sign-in only (app_spend.account_of).
        bot_context={"tainted": tainted, "about": str(epoch), **({"hold": hold} if hold else {})})
    if decision.behavior != "allow":
        return None, decision.reason
    token = uuid.uuid4().hex
    _yes[token] = {"user": user, "epoch": epoch, "pin": pin, "left": [_digest(c) for c in calls]}
    return token, ""


def film_done(token):
    """What a yes still named is not sent any more."""
    _yes.pop(token, None)


async def film_submit(token, args, leaving=None, landed=None):
    """Make one paid call that the yes named, once. Returns the service's job id. `leaving` is asked on the open connection, directly before
    the call: it writes the call down, or answers False when the person has stopped it. `landed` is told the job before the guard lets the
    call go, so that a stop in between leaves it unanswered, never forgotten. Any error but FilmUnanswered: nothing was made."""
    yes, digest = _yes.get(token), _digest(args)
    if not yes or digest not in yes["left"]:
        raise ValueError("Nobody said yes to this call.")
    user = yes["user"]
    _spec(user, yes["epoch"], FILM)
    line = _open(user, yes["epoch"])
    if line.pin() != yes["pin"]:
        raise ValueError(f"The tool changed after the yes. Review it {line.where} first.")
    config = await line.config()        # a sign-in that ran out ends here, before anything is sent
    busy, key = (line.made._busy, (user, "higgsfield")) if line.ident is None else (_busy, line.ident)      # the add-on's own lock, or ours
    with _lock:
        if key in busy: raise FilmBusy("This creative connection is busy")
        busy.add(key)
    ours = said = None
    try:
        try:
            async with mcp_client._client(config, 120) as client:
                if digest not in yes["left"] or _yes.get(token) is not yes:
                    raise ValueError("Nobody said yes to this call.")
                now = _open(user, yes["epoch"])
                if now.pin() != yes["pin"] or FILM in now.hidden():
                    raise ValueError(f"The tool changed after the yes. Review it {line.where} first.")
                mcp_client.take_as_it_comes(client)
                begun = line.begin(args)
                try:
                    if not app_spend.still_wanted(None, None) or leaving is not None and not leaving():
                        raise FilmStopped
                except BaseException:
                    line.end(begun, args, True)
                    raise
                yes["left"].remove(digest)
                ours = begun        # from here on it may be paid for; nothing was waited for since `leaving`
                said = _answer(await client.call_tool(FILM, args))
        except BaseException as error:
            stopped = isinstance(error, (KeyboardInterrupt, SystemExit, asyncio.CancelledError))
            if ours is None:
                if stopped or not isinstance(error, BaseExceptionGroup): raise
                inner = error
                while isinstance(inner, BaseExceptionGroup) and len(inner.exceptions) == 1: inner = inner.exceptions[0]     # as the connection wraps it
                raise inner from None
            if stopped or said is None:     # with an answer, only closing the connection failed
                line.end(ours, args, False)
                if stopped: raise
                raise FilmUnanswered("Higgsfield did not answer.") from None
        ident = _job_of(said)
        if ident:
            try:
                if landed is not None: landed(ident)
            finally:
                line.end(ours, args, True)
            return ident
        if said.get("error") and not said.get("unsure") or said.get("unlim_choice"):
            line.end(ours, args, True)
            raise FilmRefused("Higgsfield did not take this shot: " + (_text(said.get("error")) or "it asks first whether to spend your free generations; no video was started"))
        line.end(ours, args, False)
        raise FilmUnanswered("Higgsfield failed without saying whether the video is being made." if said.get("unsure") else "Higgsfield answered without naming a job.")
    finally:
        with _lock: busy.discard(key)


_ENDED = {"failed", "error", "canceled", "cancelled", "nsfw", "ip_detected", "rejected", "expired"}


def _film_url(value):
    """The finished video's address: a small preview only when there is nothing else, never a still or what the video was made from."""
    found = []
    for row in _walk({k: v for k, v in value.items() if k not in ("params", "medias")}):
        for key, said in row.items():
            if isinstance(said, str) and re.match(r"https?://", said):
                key = key.replace("_", "").lower()
                if key in ("rawurl", "resulturl", "videourl", "url"): found.append((0 if key != "url" else 1, said))
                elif re.search(r"\.(mp4|mov|webm|m4v)(\?|$)", said, re.I) and not re.search(r"thumb|poster|image|input|reference", key): found.append((2, said))
    return min(found, key=lambda f: f[0])[1] if found else None


async def film_state(user, epoch, job):
    """{state: running | done | failed, url, error, model, again: seconds}"""
    said = await _look(user, epoch, "job", {"jobId": job, "sync": True, "jobs": [{"index": 0, "job_id": job}], "timeout_seconds": 15})
    if isinstance(said.get("jobs"), list):
        made = next((j for j in said["jobs"] if isinstance(j, dict) and j.get("job_id") == job), {"status": "not named"})
    else:
        made = said.get("generation") if isinstance(said.get("generation"), dict) else said
    status, url = _text(made.get("status") or said.get("status"), 40).lower(), _film_url(made)
    wait = said.get("poll_after_seconds")
    again = min(max(wait, 1), 60) if isinstance(wait, (int, float)) and not isinstance(wait, bool) else 5
    if status in _ENDED:
        back = made["charge"].get("outcome") if isinstance(made.get("charge"), dict) else None
        paid = {"refunded": ". It says the credits were given back", "not_charged": ". It says nothing was charged"}.get(back, "")
        return {"state": "failed", "error": (_text(made.get("error") or said.get("error")).rstrip(".") or f"it ended as {status}") + paid, "again": again}
    if url and status in {"", "completed", "complete", "succeeded", "success", "done", "ready", "finished"}:
        return {"state": "done", "url": url, "again": again, "model": _text(made.get("model"), 60)}
    return {"state": "running", "again": again}


async def _film_list(user, epoch):
    said = await _look(user, epoch, "list", {"type": "video", "size": 100})
    if said.get("error"):
        raise ValueError("Higgsfield does not show its list of videos now.")
    return [r for r in _rows(said) if isinstance(r, dict) and isinstance(r.get("id"), str)]


async def film_known(user, epoch):
    """The jobs the account's list has now, so that a new one can be told from them."""
    return [r["id"] for r in await _film_list(user, epoch)]


async def film_find(user, epoch, prompt, known):
    """The job of a call that got no answer: one the list did not have before, with this shot's own words. None when it is not there."""
    for row in await _film_list(user, epoch):
        if row["id"] not in known and any(isinstance(v, str) and v.strip() == prompt.strip() for r in _walk(row) for v in r.values()):
            return row["id"]
    return None


def film_unclear(user, args):
    """Did this very call go out and get no answer yet?"""
    line = _line(user)
    return bool(line and line.unclear(args))


def film_cleared(user, args, since=None):
    """Did the person look in their account and clear this call? Only that says that it was not made. `since`: when it went out."""
    line = _line(user)
    return bool(line and line.cleared(args, since))


def film_answered(user, args, went):
    """What the person found in their account about a call without an answer, None to take it back: their own press
    (video_filmed.answer). False when the call is known no more."""
    line = _line(user)
    return bool(line and line.answered(args, went))


def film_found(user, args):
    """The unanswered call was found: its guard is settled."""
    line = _line(user)
    if line: line.found(args)
