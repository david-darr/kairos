"""A bot picks its model for each job, from a list its owner allows (2.4.0; Designs/Chats and bots additions, part 3).

On the bot's record: `model_choice` ("on" or absent) and `allowed_models`, a list of
{endpoint_id, model, effort, good_for}. The bot's ordinary model fields stay its default, which is always on the list,
so with the choice off nothing here runs and the bot behaves exactly as before.

- The list is the owner's. It is changed only by change(), which only the owner's route calls
  (routes/bot_model_routes.py): the two fields are not in agent_service.EDITABLE, so no bot, tool, package or team
  change can write them. A model that is not on the list is never used, at any approval level.
- Picking: rules first (what the person picked, the routine's own model, one usable model, the spend limit close, or
  the same kind of work as before in this chat). Only then one short text-only call to the lightest usable model on the
  list, PICK_SECONDS at most; the default on a timeout or an answer that is not on the list.
- When none can be used, the job waits (services/bot_model_holds.py). No other model is used instead.

A reason is a model's or a rule's few words. It is cleaned here and always shown as plain text.
"""
from __future__ import annotations

import asyncio
import copy
import json
import logging
import re
import threading
import time
from datetime import datetime
from typing import Optional

logger = logging.getLogger(__name__)

FEATURE = "bot_model_choice"
GOOD_FOR = ("quick", "everyday", "hard")
MAX_MODELS = 12
PICK_SECONDS = 3.0
REASON_WORDS = 6
REASON_CHARS = 48
DETAIL_CHARS = 120
JOB_CHARS = 1500
PROBE_SECONDS = 2.0
PROBE_FRESH = 20
PROBE_AGAIN = 120.0
DOWN_SECONDS = 15 * 60          # a connection that failed to start is left alone this long, unless it is tried again
LIMIT_SECONDS = 10 * 60         # a provider that said "too many requests" with no reset time
PROVIDER = {"claude_cli": "Claude", "codex_cli": "ChatGPT", "antigravity_cli": "Gemini"}
WHY_TEXT = {"signed_out": "Signed out", "limit": "At its limit", "not_running": "Not running",
            "unreachable": "Did not answer", "removed": "Connection removed"}
_LOCK = threading.RLock()
_probes: dict = {}              # (account, endpoint id) -> (when, reachable)


class ChoiceError(ValueError):
    """A change to the list that was not made. `status` is the HTTP code."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


class OffList(ChoiceError):
    def __init__(self, bot_name: str):
        super().__init__(f"That model is not on {bot_name}'s list. Its owner can add it in Access.", 409)


# -- the setting ------------------------------------------------------------------------------------------

def offered(bot: Optional[dict]) -> bool:
    """Whether this bot can have the setting at all. Kip has his own model settings."""
    from core import host_features
    return bool(bot) and bot.get("builtin") != "front_desk" and host_features.enabled(FEATURE)


def on(bot: Optional[dict]) -> bool:
    return offered(bot) and bot.get("model_choice") == "on"


def shown(bot_id: Optional[str], value):
    """A finished job's pick or its line, or None while its bot does not pick: off shows no model line anywhere."""
    from services.agent_service import agent_service
    return value if value and bot_id and on(agent_service.get(bot_id)) else None


def _endpoint(endpoint_id: Optional[str]) -> Optional[dict]:
    from core import model_endpoints
    return model_endpoints.get_endpoint(endpoint_id) if endpoint_id else None


def model_of(endpoint: Optional[dict], model: Optional[str]) -> str:
    """The model an entry really runs: its own, else the connection's."""
    return model or (endpoint or {}).get("model") or ""


def key(entry: dict) -> str:
    return f"{entry['endpoint_id']}|{model_of(_endpoint(entry['endpoint_id']), entry.get('model'))}"


def default_entry(bot: dict) -> Optional[dict]:
    """The bot's ordinary model as an entry of the list."""
    from services.agent_service import agent_service
    endpoint_id = agent_service.chat_endpoint(bot)
    endpoint = _endpoint(endpoint_id)
    if endpoint is None:
        return None if endpoint_id is None else {"endpoint_id": endpoint_id, "model": bot.get("model_override") or None,
                                                 "effort": bot.get("model_effort"), "good_for": "everyday"}
    # An API or local connection's model is kept by name: the entry then stays this model if the connection changes.
    model = model_of(endpoint, bot.get("model_override")) or None
    return {"endpoint_id": endpoint_id, "model": model, "effort": bot.get("model_effort"),
            "good_for": good_for(endpoint, model)}


def allowed(bot: dict) -> list[dict]:
    """The list as it holds now: the default first, then the rest, each model once."""
    out, seen = [], set()
    first = default_entry(bot)
    saved = [e for e in bot.get("allowed_models") or [] if isinstance(e, dict) and e.get("endpoint_id")]
    if first is not None:
        mine = next((e for e in saved if key(e) == key(first)), None)
        if mine:
            first = {**first, "good_for": mine.get("good_for") or first["good_for"]}
        out.append(first)
        seen.add(key(first))
    for entry in saved:
        if key(entry) not in seen:
            seen.add(key(entry))
            out.append({"endpoint_id": entry["endpoint_id"], "model": entry.get("model"), "effort": entry.get("effort"),
                        "good_for": entry.get("good_for") if entry.get("good_for") in GOOD_FOR else "everyday"})
    return out


def good_for(endpoint: Optional[dict], model: Optional[str]) -> str:
    """What Kairos knows a model is good for. An API or local model starts at Everyday."""
    kind = (endpoint or {}).get("kind")
    name = model_of(endpoint, model).lower()
    if kind == "claude_cli":
        return "quick" if "haiku" in name else "hard" if "opus" in name or "fable" in name else "everyday"
    if kind == "codex_cli":
        return "quick" if "mini" in name or "nano" in name else "everyday"
    if kind == "antigravity_cli":
        return "quick" if "flash" in name else "hard" if "argon" in name else "everyday"
    return "everyday"


# -- names ---------------------------------------------------------------------------------------------------

def model_name(endpoint: Optional[dict], model: Optional[str]) -> str:
    """The model as the app's own pickers name it."""
    from core import model_catalog
    chosen = model_of(endpoint, model)
    kind = (endpoint or {}).get("kind") or ""
    try:
        entry = model_catalog.get_model(kind, chosen) if kind in model_catalog.CATALOG_KINDS else None
    except Exception:
        entry = None
    return (entry or {}).get("display_name") or chosen or (endpoint or {}).get("name") or PROVIDER.get(kind) or "A removed model"


def account_name(endpoint: Optional[dict]) -> str:
    """"Claude · Work", "On this computer", or the API connection's own name."""
    if endpoint is None:
        return "Removed"
    kind = endpoint.get("kind")
    if kind == "local":
        return "On this computer"
    if kind not in PROVIDER:
        return endpoint.get("name") or "API key"
    try:
        from core import cli_sign_ins
        named = cli_sign_ins.names_by_endpoint().get(endpoint["id"])
        if named in cli_sign_ins.BASE_NAME.values():
            named = None
    except Exception:
        named = None
    return PROVIDER[kind] + (f" · {named}" if named else "")


def provider_name(endpoint: Optional[dict]) -> str:
    kind = (endpoint or {}).get("kind")
    return PROVIDER.get(kind) or (model_name(endpoint, None) if kind == "local" else (endpoint or {}).get("name") or "It")


def describe(entry: dict) -> dict:
    """An entry as the clients draw it."""
    endpoint = _endpoint(entry["endpoint_id"])
    mark = None
    try:
        from core import model_marks
        mark = model_marks.mark_for(endpoint) if endpoint else None
    except Exception:
        logger.debug("no mark for %s", entry["endpoint_id"], exc_info=True)
    return {"key": key(entry), "endpoint_id": entry["endpoint_id"], "model": model_of(endpoint, entry.get("model")) or None,
            "effort": entry.get("effort"), "good_for": entry.get("good_for") or "everyday",
            "name": model_name(endpoint, entry.get("model")), "account": account_name(endpoint),
            "provider": provider_name(endpoint), "kind": (endpoint or {}).get("kind"), "mark": mark}


# -- what can be used now --------------------------------------------------------------------------------------

def _account() -> str:
    from core import accounts
    try:
        return accounts.effective_account()
    except accounts.NoAccount:
        return ""


def _down() -> dict:
    from services import bot_model_holds
    return bot_model_holds.down_marks()


def note_down(endpoint_id: str, error) -> str:
    """A turn could not start on this connection: leave it alone for a while. Returns why."""
    from core import runs
    from services import bot_model_holds
    raw = getattr(error, "cause", error)
    status = getattr(getattr(raw, "response", None), "status_code", None)
    kind = runs.error_class(f"{type(raw).__name__}: {raw}")
    local = (_endpoint(endpoint_id) or {}).get("kind") == "local"
    why = ("signed_out" if status in (401, 403) or (status is None and kind == "auth") else
           "limit" if status == 429 or (status is None and kind == "rate_limit") else
           "not_running" if local else "unreachable")
    until = None
    if why == "limit":
        try:
            until = time.time() + max(1.0, float(raw.response.headers.get("retry-after")))
        except (AttributeError, TypeError, ValueError):
            until = None   # no time is known, so none is shown; it is looked at again after LIMIT_SECONDS
    bot_model_holds.mark_down(endpoint_id, why, until)
    return why


def _reachable(endpoint: dict) -> bool:
    """A free look at a local or API connection's model list. Never a model call."""
    import httpx
    from core import model_endpoints
    try:
        base, _model, api_key, _ctx = model_endpoints.resolve_runtime(endpoint["id"])
        headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        answer = httpx.get(base.rstrip("/") + "/models", headers=headers, timeout=PROBE_SECONDS)
        return answer.status_code not in (401, 403, 429) and answer.status_code < 500
    except Exception:
        return False


def _probe(endpoint: dict, fresh: bool = False) -> bool:
    slot = (_account(), endpoint["id"])
    at, value = _probes.get(slot, (0.0, True))
    if fresh or time.monotonic() - at >= PROBE_FRESH:
        value = _reachable(endpoint)
        _probes[slot] = (time.monotonic(), value)
    return value


def _status(entry: dict, marks: dict, now: float, fresh: bool) -> dict:
    from services import bot_limit_resets, bot_model_holds, limit_watch
    endpoint = _endpoint(entry["endpoint_id"])
    if endpoint is None:
        return {"ok": False, "why": "removed", "until": None}
    if limit_watch.sign_in_problem(endpoint["id"]):
        return {"ok": False, "why": "signed_out", "until": None}
    row = next((r for r in bot_limit_resets.windows(now=now) if r["endpoint_id"] == endpoint["id"]), None)
    if row and row["blocked"]:
        return {"ok": False, "why": "limit", "until": row["resets_at"]}
    mark = marks.get(endpoint["id"])
    if mark:
        age = now - mark["at"]
        over = now >= mark["until"] if mark.get("until") else age >= (LIMIT_SECONDS if mark["why"] == "limit" else DOWN_SECONDS)
        # A key or server can be asked again for free, so it comes back once it answers. Not at once: a server may
        # answer that and still refuse a turn, and a waiting job must not start over and over.
        if over or (endpoint["kind"] in ("local", "api") and mark["why"] != "limit" and
                    (fresh or age >= PROBE_AGAIN) and _probe(endpoint, fresh)):
            bot_model_holds.clear_down(endpoint["id"])
        else:
            return {"ok": False, "why": mark["why"], "until": mark.get("until")}
    if endpoint["kind"] == "local" and not _probe(endpoint, fresh):
        return {"ok": False, "why": "not_running", "until": None}
    return {"ok": True, "why": None, "until": None}


def statuses(entries: list[dict], *, fresh: bool = False, now: Optional[float] = None) -> dict:
    """key -> {ok, why, until} for each entry. Reads files and may look at a local server, so call it off the loop."""
    now = time.time() if now is None else now
    marks = _down()
    by_endpoint, out = {}, {}
    for entry in entries:
        ident = entry["endpoint_id"]
        if ident not in by_endpoint:
            by_endpoint[ident] = _status(entry, marks, now, fresh)
        out[key(entry)] = by_endpoint[ident]
    return out


def usable(bot: dict, *, fresh: bool = False) -> list[dict]:
    entries = allowed(bot)
    states = statuses(entries, fresh=fresh)
    return [e for e in entries if states[key(e)]["ok"]]


# -- picking ----------------------------------------------------------------------------------------------------

_MARKUP = re.compile(r"[<>`*_#\[\]{}|\\]")


def clean_reason(value, words: int = REASON_WORDS, chars: int = REASON_CHARS) -> str:
    """A model's words made safe to show: one plain line, no markup or control characters, short."""
    if not isinstance(value, str):
        return ""
    text = "".join(c if c.isprintable() else " " for c in _MARKUP.sub("", value))
    text = " ".join(text.split()[:words]).strip(" .,;:-\"'")
    return text[:chars].strip()


_HARD = re.compile(r"\b(write (?:up|a|an|the)|draft|report|essay|plan|analy[sz]e|research|compare|review|refactor|"
                   r"build|implement|debug|design|investigate|strategy|proposal|summari[sz]e all)\b", re.I)
_QUICK = re.compile(r"^(?:what(?:'s| is| time)|when|where|who|is |are |does |did |check|look up|remind|how (?:many|much|long)|"
                    r"list|rename)\b", re.I)
_LEANS_BACK = re.compile(r"\b(it|its|that|this|these|those|them|above|same|again|continue|more|yes|no|ok|okay|thanks)\b", re.I)


def kind_of_work(text: str) -> Optional[str]:
    """A cheap read of a message: "hard", "quick", or None when it does not say. None never causes a new pick."""
    text = " ".join((text or "").split())
    if len(text) > 700 or (_HARD.search(text) and len(text) > 24):
        return "hard"
    if 0 < len(text) <= 90 and _QUICK.search(text) and not _LEANS_BACK.search(text):
        return "quick"
    return None


def _spend_close(bot: dict) -> Optional[str]:
    """"$5 limit close" when the bots' spend limit is near, else None."""
    from services import bot_spend
    try:
        budget = bot_spend.budget()
    except Exception:
        logger.exception("could not read the spend limit for a model pick")
        return None
    cap = budget.get("monthly_usd")
    return f"${cap:g} limit close" if cap and budget.get("near_cap") else None


_WEIGHT = {"quick": 0, "everyday": 1, "hard": 2}
_START = {"api": 0, "local": 1, "claude_cli": 2, "antigravity_cli": 3, "codex_cli": 4}


def _lightness(entry: dict) -> tuple:
    return _WEIGHT.get(entry.get("good_for"), 1), _START.get((_endpoint(entry["endpoint_id"]) or {}).get("kind"), 5)


def _why_not(entries: list[dict], states: dict, first: Optional[dict] = None) -> str:
    """Why the first choice was not used, as the line says it."""
    lost = [e for e in entries if not states[key(e)]["ok"]]
    if not lost:
        return "default"
    whys = {states[key(e)]["why"] for e in lost}
    if len(lost) > 1 and whys == {"limit"}:
        return "others at their limit"
    chosen = first if first is not None and not states[key(first)]["ok"] else lost[0]
    name, why = provider_name(_endpoint(chosen["endpoint_id"])), states[key(chosen)]["why"]
    said = {"signed_out": f"{name} is signed out", "limit": f"{name} is at its limit",
            "not_running": f"{name} is not running", "unreachable": f"{name} did not answer",
            "removed": "the first choice was removed"}[why]
    return clean_reason(said)


def make_pick(entry: dict, by: str, reason: str, *, entries: list[dict], states: Optional[dict] = None,
              detail: str = "", work: Optional[str] = None) -> dict:
    """The record of one pick, kept on the reply and on the run. by: you, rule, bot or fallback."""
    states = states or {}
    shown = describe(entry)
    others = [{"name": describe(e)["name"], "account": describe(e)["account"],
               "why": (states.get(key(e)) or {}).get("why"), "until": (states.get(key(e)) or {}).get("until")}
              for e in entries if key(e) != key(entry)]
    return {**{k: shown[k] for k in ("key", "endpoint_id", "model", "effort", "name", "account", "kind", "mark")},
            "by": by, "reason": reason or "default", "detail": detail, "work": work, "not_used": others, "at": time.time()}


def _question(entries: list[dict], text: str) -> tuple[str, dict]:
    from core.untrusted import wrap_untrusted
    names = {f"m{i + 1}": entry for i, entry in enumerate(entries)}
    use = {"quick": "quick checks and short answers", "everyday": "everyday work", "hard": "hard or long work"}
    lines = [f"{ident}: {describe(entry)['name']}, good for {use[entry['good_for']]}" for ident, entry in names.items()]
    prompt = ("Pick the model for the job below. Use the lightest one that will do it well.\n\nModels:\n" + "\n".join(lines)
              + "\n\n" + wrap_untrusted("the job", " ".join((text or "").split())[:JOB_CHARS])
              + '\n\nReply with JSON only: {"model": "m1", "reason": "at most six plain words about the job", '
                '"detail": "one short sentence", "work": "quick, everyday or hard"}')
    return prompt, names


def read_answer(text: str, names: dict) -> Optional[dict]:
    """{entry, reason, detail, work}, or None when the answer does not name a model on the list."""
    match = re.search(r"\{.*\}", text or "", re.S)
    try:
        value = json.loads(match.group(0)) if match else None
    except ValueError:
        return None
    entry = names.get(value.get("model")) if isinstance(value, dict) and isinstance(value.get("model"), str) else None
    if entry is None:
        return None
    work = value.get("work") if value.get("work") in GOOD_FOR else entry["good_for"]
    return {"entry": entry, "work": work, "detail": clean_reason(value.get("detail"), 24, DETAIL_CHARS),
            "reason": clean_reason(value.get("reason")) or
            {"quick": "quick check", "everyday": "everyday work", "hard": "hard job"}[work]}


async def _ask(bot: dict, entries: list[dict], text: str) -> Optional[dict]:
    """The one short call, to the lightest usable model on the list. None on a timeout, a failure or a bad answer."""
    from services import bot_side_jobs
    prompt, names = _question(entries, text)
    judge = min(entries, key=_lightness)
    endpoint = _endpoint(judge["endpoint_id"])
    call = asyncio.ensure_future(bot_side_jobs.generate(
        bot["id"], prompt, job="model_pick", timeout=PICK_SECONDS, purpose="model_pick",
        engine={"endpoint": endpoint, "model": model_of(endpoint, judge.get("model")) or None, "helper": False}))
    try:
        # Not wait_for: closing a slow CLI must not hold the job back after the time is up.
        done, _ = await asyncio.wait({call}, timeout=PICK_SECONDS)
    except asyncio.CancelledError:
        call.cancel()
        raise
    if not done:
        call.cancel()
        call.add_done_callback(lambda c: c.cancelled() or c.exception())
        logger.info("model pick for bot %s took too long; using the default", bot["id"])
        return None
    if call.cancelled() or call.exception() is not None:
        logger.info("model pick for bot %s failed; using the default", bot["id"])
        return None
    return read_answer(call.result().text, names)


def takes_images(entry: dict) -> bool:
    endpoint = _endpoint(entry["endpoint_id"]) or {}
    return endpoint.get("kind") not in ("local", "api") or bool(endpoint.get("supports_images"))


async def pick(bot: dict, text: str, *, wanted: Optional[str] = None, routine: Optional[str] = None,
               before: Optional[dict] = None, images: bool = False) -> tuple[Optional[dict], dict]:
    """(pick, statuses) for one job; the pick is None when no allowed model can be used.
    wanted: the key the person picked. routine: the key its routine is set to. before: this chat's last pick."""
    entries = allowed(bot)
    states = await asyncio.to_thread(statuses, entries)
    ready = [e for e in entries if states[key(e)]["ok"]]
    if not ready:
        return None, states
    by_key = {key(e): e for e in entries}

    def made(entry, by, reason, **more):
        return make_pick(entry, by, reason, entries=entries, states=states, **more), states

    chosen = by_key.get(wanted) or by_key.get(routine)
    kind = kind_of_work(text)
    if chosen is not None and states[key(chosen)]["ok"]:
        return made(chosen, "you", "you picked it") if by_key.get(wanted) is chosen else \
            made(chosen, "rule", "set for this routine")
    if images and any(takes_images(e) for e in ready):
        ready = [e for e in ready if takes_images(e)]
    default = entries[0]
    if len(ready) == 1:
        return made(ready[0], "rule" if ready[0] is default else "fallback", _why_not(entries, states, chosen or default), work=kind)
    if chosen is not None:   # the person's or the routine's model cannot be used: the nearest one on the list
        return made(nearest(chosen, ready), "fallback", _why_not(entries, states, chosen), work=kind)
    close = await asyncio.to_thread(_spend_close, bot)
    if close:
        free = [e for e in ready if (_endpoint(e["endpoint_id"]) or {}).get("kind") == "local"]
        return made(min(free or ready, key=_lightness), "rule", close, work=kind)
    if before and before.get("by") in ("bot", "rule") and any(key(e) == before.get("key") for e in ready) \
            and (kind is None or kind == before.get("work")):
        # The same kind of work in the same chat: stay, and keep the provider's cache of the conversation.
        same = by_key[before["key"]]
        return made(same, before["by"], before["reason"], detail=before.get("detail") or "", work=before.get("work"))
    answer = await _ask(bot, ready, text)
    if answer is not None:
        # The heuristic's word wins when it has one: the next message is compared with the same measure.
        return made(answer["entry"], "bot", answer["reason"], detail=answer["detail"], work=kind or answer["work"])
    if states[key(default)]["ok"] and default in ready:
        return made(default, "rule", "default", work=kind)
    return made(nearest(default, ready), "fallback", _why_not(entries, states, default), work=kind)


def shared(bots: list[dict]) -> list[dict]:
    """The models on the list of every one of these bots, in the first one's order."""
    others = [{key(e) for e in allowed(bot)} for bot in bots[1:]]
    return [e for e in allowed(bots[0]) if all(key(e) in one for one in others)]


def without_asking(bot: dict, *, entries: Optional[list[dict]] = None, wanted: Optional[str] = None,
                   before: Optional[dict] = None) -> tuple[Optional[dict], dict, str]:
    """(entry, statuses, why) before anything was said, a call that starts: the rules of `pick` in the same order, with
    no work to judge and so no model asked. The entry is None when no allowed model can be used. `why` is in the words of
    the line under a reply, and empty for the model the person set. `entries`: only these of its list."""
    entries = allowed(bot) if entries is None else entries
    states = statuses(entries)
    ready = {key(e): e for e in entries if states[key(e)]["ok"]}
    if not ready:
        return None, states, ""
    chosen = next((e for e in entries if key(e) == wanted), None)
    if chosen is not None:
        return (ready[wanted], states, "") if wanted in ready else \
            (nearest(chosen, list(ready.values())), states, _why_not(entries, states, chosen))
    close = _spend_close(bot)
    if close:
        free = [e for e in ready.values() if (_endpoint(e["endpoint_id"]) or {}).get("kind") == "local"]
        return min(free or ready.values(), key=_lightness), states, close
    if before and before.get("by") in ("bot", "rule") and before.get("key") in ready:
        return ready[before["key"]], states, before.get("reason") or "default"
    if key(entries[0]) in ready:
        return entries[0], states, "default"
    return nearest(entries[0], list(ready.values())), states, _why_not(entries, states, entries[0])


def nearest(entry: dict, ready: list[dict]) -> dict:
    """The usable model closest to this one in what it is good for; a stronger one before a lighter one."""
    want = _WEIGHT.get(entry.get("good_for"), 1)
    return min(ready, key=lambda e: (abs(_WEIGHT.get(e.get("good_for"), 1) - want), -_WEIGHT.get(e.get("good_for"), 1)))


def backups(bot: dict, after: dict, states: dict) -> list[dict]:
    """The other usable models on the list, nearest first, for a turn that has not started. As in
    services/chat_service.py, never another sign-in of the same subscription engine."""
    entries = allowed(bot)
    current = next((e for e in entries if key(e) == after["key"]), None)
    if current is None:
        return []
    kind = (_endpoint(current["endpoint_id"]) or {}).get("kind") or ""
    left = [e for e in entries if e["endpoint_id"] != current["endpoint_id"] and (states.get(key(e)) or {}).get("ok")
            and not (kind.endswith("_cli") and (_endpoint(e["endpoint_id"]) or {}).get("kind") == kind)]
    out = []
    while left:
        out.append(nearest(current, left))
        left.remove(out[-1])
    return out


def selection(entry: dict) -> dict:
    """An entry as the exact choice a model connection is built with (services/chat_service.py _build_brain)."""
    endpoint = _endpoint(entry["endpoint_id"])
    return {"endpoint_id": entry["endpoint_id"], "model_override": model_of(endpoint, entry.get("model")) or "",
            "effort": entry.get("effort"), "exact": True}


# -- the owner's changes ---------------------------------------------------------------------------------------------

def _clean_entry(value: dict) -> dict:
    from services.agent_service import _check_model
    endpoint = _endpoint(value.get("endpoint_id"))
    if endpoint is None:
        raise ChoiceError("Pick a model from a connection you have.")
    model = value.get("model") or None
    if endpoint["kind"] == "local":
        if model and model != endpoint.get("model"):
            raise ChoiceError("That connection runs one model.")
        model, effort = endpoint.get("model") or None, None
    else:
        try:
            model, effort = _check_model(endpoint["id"], model, value.get("effort"))
        except ValueError as error:
            raise ChoiceError(str(error)) from None
        model = model_of(endpoint, model) or None
    good = value.get("good_for") or good_for(endpoint, model)
    if good not in GOOD_FOR:
        raise ChoiceError("Good for is quick, everyday or hard.")
    return {"endpoint_id": endpoint["id"], "model": model, "effort": effort, "good_for": good}


def change(bot_id: str, op: str, value: Optional[dict] = None) -> dict:
    """One change by the owner: on, off, add, remove, good_for or default. Returns the bot. Callers must have checked
    that the person owns the bot; nothing else may call this."""
    from services.agent_service import agent_service
    value = value or {}
    with _LOCK:
        bot = agent_service.get(bot_id)
        if bot is None:
            raise ChoiceError("That bot is gone.", 404)
        if not offered(bot):
            raise ChoiceError("This bot cannot pick its model.", 409)
        entries = copy.deepcopy(allowed(bot))
        found = next((e for e in entries if key(e) == value.get("key")), None)
        fields: dict = {}
        if op == "on":
            if not entries:
                raise ChoiceError("Connect a model first.", 409)
            fields["model_choice"] = "on"
            if not on(bot):
                from services import bot_model_turn
                bot_model_turn.keep_picks(bot)
        elif op == "off":
            fields["model_choice"] = "off"
        elif op == "add":
            entry = _clean_entry(value)
            if any(key(e) == key(entry) for e in entries):
                raise ChoiceError("That model is already on the list.", 409)
            if len(entries) >= MAX_MODELS:
                raise ChoiceError(f"A list holds up to {MAX_MODELS} models.", 409)
            if entries:
                at = value.get("at")
                entries.insert(at if type(at) is int and 1 <= at <= len(entries) else len(entries), entry)
            else:   # no default could be used: the first one added is it
                entries = [entry]
                _set_default(bot_id, entry)
        elif op in ("remove", "good_for", "default") and found is None:
            raise ChoiceError("That model is not on the list.", 404)
        elif op == "remove":
            if found is entries[0]:
                raise ChoiceError("Make another model the default first.", 409)
            entries.remove(found)
        elif op == "good_for":
            if value.get("good_for") not in GOOD_FOR:
                raise ChoiceError("Good for is quick, everyday or hard.")
            found["good_for"] = value["good_for"]
        elif op == "default":
            if _endpoint(found["endpoint_id"]) is None:
                raise ChoiceError("That connection was removed.", 409)
            _set_default(bot_id, found)
        else:
            raise ChoiceError("Unknown change.")
        fields["allowed_models"] = entries
        return agent_service.mutate_bot(bot_id, lambda agent: agent.update(fields))


# -- the list as whole values, for a setting changed from a chat (services/settings_catalog.py) ---------------------------

def _named(bot: dict, more: bool = True) -> dict[str, dict]:
    """Each model by one name a person can read, the listed ones first in their order: "Opus 5.6 (Claude · Work)". Two with
    the same name carry their connection's id too. `more`: also what could be added."""
    rows = [describe(e) for e in allowed(bot)]
    listed = {row["key"] for row in rows}
    rows += [m for group in addable(bot) for m in group["models"] if m["key"] not in listed]
    said = [f"{r['name']} ({r['account']}{' · API key' if r['kind'] not in PROVIDER and r['kind'] not in ('local', None) else ''})" for r in rows]
    out = {(name if said.count(name) == 1 else f"{name} [{row['endpoint_id']}]"): row for name, row in zip(said, rows)}
    return out if more else {name: row for name, row in out.items() if row["key"] in listed}


def names(bot: dict) -> dict:
    """What the three settings hold now: `on`, `models` (the default first) and `good_for` ("Opus 5.6 (Claude · Work): hard")."""
    rows = _named(bot, more=False)
    return {"on": on(bot), "models": list(rows), "good_for": [f"{name}: {row['good_for']}" for name, row in rows.items()]}


def _find_named(rows: dict[str, dict], said: str) -> str:
    """The one name these words mean, or ChoiceError with what there is. Never a guess between two."""
    want = " ".join(str(said).split()).casefold()
    tests = (lambda name, row: want in (name.casefold(), row["key"].casefold()),
             lambda name, row: want in (row["name"].casefold(), str(row["model"] or "").casefold()),
             lambda name, row: want in name.casefold())
    for test in tests if want else ():
        found = [name for name, row in rows.items() if test(name, row)]
        if len(found) == 1:
            return found[0]
        if found:
            raise ChoiceError(f"“{said[:80]}” could be {', '.join(found[:8])}. Give one of these names.")
    raise ChoiceError(f"There is no model called “{said[:80]}” here. There is: {', '.join(list(rows)[:40]) or 'none connected'}.")


def read_names(bot: dict, models: list) -> list[str]:
    """The list a person asked for, each by its full name. ChoiceError for an empty list, one named twice or one not there."""
    rows = _named(bot)
    found = [_find_named(rows, one) for one in models]
    if not found:
        raise ChoiceError("The list needs at least one model. The first is the default.")
    if len(set(found)) != len(found):
        raise ChoiceError("One model is on that list twice.")
    if len(found) > MAX_MODELS:
        raise ChoiceError(f"A list holds up to {MAX_MODELS} models.")
    return found


def read_good_for(bot: dict, lines: list) -> list[str]:
    """The whole "name: quick, everyday or hard" list after a change; a model left out keeps what it has."""
    rows = _named(bot, more=False)
    now = {name: row["good_for"] for name, row in rows.items()}
    for line in lines:
        said, _, good = str(line).rpartition(":")
        if good.strip().casefold() not in GOOD_FOR:
            raise ChoiceError("Write each as the model's name, a colon, and quick, everyday or hard.")
        now[_find_named(rows, said)] = good.strip().casefold()
    return [f"{name}: {good}" for name, good in now.items()]


def set_whole(bot_id: str, *, on: Optional[bool] = None, models: Optional[list] = None, good_for: Optional[list] = None) -> dict:
    """The owner's change to one of these as a whole value. Everything is checked before anything is saved."""
    from services.agent_service import agent_service
    with _LOCK:
        bot = agent_service.get(bot_id)
        if bot is None:
            raise ChoiceError("That bot is gone.", 404)
        if not offered(bot):
            raise ChoiceError("This bot cannot pick its model.", 409)
        if models is not None:
            rows, before = _named(bot), {key(e): e for e in copy.deepcopy(allowed(bot))}
            picked = [rows[name] for name in read_names(bot, models)]
            entries = [before.get(r["key"]) or _clean_entry({"endpoint_id": r["endpoint_id"], "model": r["model"]}) for r in picked]
            if _endpoint(entries[0]["endpoint_id"]) is None:
                raise ChoiceError("The default's connection was removed.", 409)
            if key(entries[0]) != next(iter(before), None):
                # The default moves only within the list (guard_default), so both are on it for this moment.
                agent_service.mutate_bot(bot_id, lambda agent: agent.update(allowed_models=entries + list(before.values())))
                _set_default(bot_id, entries[0])
            bot = agent_service.mutate_bot(bot_id, lambda agent: agent.update(allowed_models=entries))
        if good_for is not None:
            rows, entries = _named(bot, more=False), copy.deepcopy(allowed(bot))
            wanted = {rows[name]["key"]: good for name, _, good in (line.rpartition(": ") for line in read_good_for(bot, good_for))}
            for entry in entries:
                entry["good_for"] = wanted[key(entry)]
            bot = agent_service.mutate_bot(bot_id, lambda agent: agent.update(allowed_models=entries))
        return bot if on is None else change(bot_id, "on" if on else "off")


def guard_default(bot: dict, changes: dict) -> None:
    """Called by every ordinary edit of a bot's model (its page, Kip, a team change): with the choice on, the default
    can move only within the list, so no edit is a way to add a model to it."""
    if not on(bot) or not allowed(bot):
        return
    wanted = {**{k: bot.get(k) for k in ("endpoint_id", "model_override")}, **changes}
    ident = wanted.get("endpoint_id")
    if ident is None or not any(key(e) == key({"endpoint_id": ident, "model": wanted.get("model_override") or None})
                                for e in allowed(bot)):
        raise OffList(bot.get("name") or "this bot")


def _set_default(bot_id: str, entry: dict) -> None:
    from services.agent_service import agent_service
    endpoint = _endpoint(entry["endpoint_id"]) or {}
    agent_service.update(bot_id, endpoint_id=entry["endpoint_id"], model_effort=entry.get("effort"),
                         model_override=None if endpoint.get("kind") == "local" or
                         entry.get("model") == endpoint.get("model") else entry.get("model"))


# -- what the clients read ----------------------------------------------------------------------------------------------

def clock(at: Optional[float]) -> str:
    if not at:
        return ""
    moment = datetime.fromtimestamp(at)
    return f"{moment.strftime('%I').lstrip('0')}:{moment:%M %p}"


def view(bot: dict, *, fresh: bool = False) -> dict:
    """The Access page's model section."""
    from services import bot_model_tiers
    entries = allowed(bot)
    states = statuses(entries, fresh=fresh)
    first = entries[0] if entries else None
    rows = []
    for entry in entries:
        state = states[key(entry)]
        rows.append({**describe(entry), "default": entry is first, "ok": state["ok"], "why": state["why"],
                     "why_text": WHY_TEXT.get(state["why"], ""), "until": state["until"]})
    return {"bot_id": bot["id"], "offered": offered(bot), "on": on(bot), "default": rows[0] if rows else None,
            "models": rows, "usable": sum(r["ok"] for r in rows), "connected": bool(bot_model_tiers.connected()),
            "max": MAX_MODELS}


def addable(bot: dict) -> list[dict]:
    """Everything connected, grouped by account, for Add a model."""
    from core import model_catalog
    from services import bot_model_tiers
    listed = {key(e) for e in allowed(bot)}
    groups: dict[str, dict] = {}
    for summary in bot_model_tiers.connected():
        endpoint = _endpoint(summary["id"])
        if endpoint is None:
            continue
        ids = []
        if endpoint["kind"] in model_catalog.CATALOG_KINDS:
            try:
                from core import cli_env
                ids = [m["id"] for m in model_catalog.list_models(endpoint["kind"], cli_env.account_for_endpoint(endpoint))]
            except Exception:
                logger.debug("no model list for %s", endpoint["id"], exc_info=True)
        if endpoint.get("model") and endpoint["model"] not in ids:
            ids.insert(0, endpoint["model"])
        if not ids:
            ids = [None]
        account = account_name(endpoint)
        group = groups.setdefault(account, {"account": account, "kind": endpoint["kind"], "models": []})
        for model in ids[:30]:
            entry = {"endpoint_id": endpoint["id"], "model": model, "effort": None, "good_for": good_for(endpoint, model)}
            row = describe(entry)
            if any(m["key"] == row["key"] for m in group["models"]):
                continue
            group["models"].append({**row, "listed": row["key"] in listed})
    return list(groups.values())


def label_for(bot: dict) -> dict:
    """The prompt bar's words: how many models the bot may use, and whether any can be."""
    entries = allowed(bot)
    states = statuses(entries)
    return {"on": True, "count": len(entries), "usable": sum(states[key(e)]["ok"] for e in entries),
            "models": [{**describe(e), "ok": states[key(e)]["ok"], "why": states[key(e)]["why"]} for e in entries]}
