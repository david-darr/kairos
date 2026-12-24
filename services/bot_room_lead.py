"""Who takes an open request in a room with no lead, and whether it is a question or work (2.4.0, Bots §1).

Two host features, both off by default:

- `room_lead_ask`: a room with no lead (its responder is "mentions") used to answer an open request with "Mention a
  bot with @". Now it asks the person once per conversation who should take it, with up to three suggestions ranked
  by what the request needs (the tools a bot is allowed to use, from its grant ceiling) and who is free (not held,
  not working on a card). The question is a room line of kind `chip` with `kind_hint="lead_ask"` and the
  suggestions in its meta; asked once, later open requests get the short line as before.
- `room_simple_work`: tells a question apart from work that needs a deliverable (`classify`). A Goal-mode message
  that is a question, or small work one bot can finish, goes to that one bot as a plain turn instead of starting a
  team goal (`single_owner`), so no assignments, no plan and no review are made for it.

Read only: nothing here writes except the one chip; no model is called; the words of the request are never stored
beyond the room line itself.
"""
import re
from typing import Optional

ASK = "room_lead_ask"
SIMPLE = "room_simple_work"
MAX_SUGGESTIONS = 3

_QUESTION_START = re.compile(r"^\s*(what|who|whom|whose|when|where|why|how|which|is|are|am|was|were|do|does|did|can|"
                             r"could|should|would|will|has|have|had)\b", re.I)
# A verb that asks for something to be made or changed, and the things that make a deliverable.
_WORK_VERB = re.compile(r"\b(make|build|write|draft|prepare|design|create|produce|fix|update|edit|rewrite|translate|"
                        r"research|compare|summari[sz]e|plan|schedule|send|email|post|publish|book|order|organi[sz]e|"
                        r"collect|gather|find|check|verify|review|analy[sz]e|render|export|code|implement|test)\b", re.I)
_DELIVERABLE = re.compile(r"\b(page|report|doc|document|deck|slides?|cover|file|spreadsheet|sheet|list|brief|post|"
                          r"email|letter|plan|summary|chart|video|image|picture|logo|site|website|app|script|table|"
                          r"invoice|proposal|draft)\b", re.I)
# Words that point at more than one bot's worth of work.
_TEAM_HINT = re.compile(r"\b(team|together|each of you|everyone|both|and then|after that|step by step|then have)\b", re.I)

# What a request may need, by the words in it -> the tools that serve it. A bot "has" the need when its grant ceiling
# allows at least one of the tools.
NEEDS = (
    (re.compile(r"\b(web|search|look up|online|news|latest|site|url|link)\b", re.I), ("web_search", "web_fetch")),
    (re.compile(r"\b(email|inbox|mail|reply)\b", re.I), ("read_email", "send_email")),
    (re.compile(r"\b(calendar|meeting|event|schedule|availability)\b", re.I), ("calendar_list", "calendar_create")),
    (re.compile(r"\b(file|folder|doc|document|notes?|write up|draft)\b", re.I), ("read_file", "write_file")),
    (re.compile(r"\b(code|script|test|build|bug|repo)\b", re.I), ("run_shell", "write_file")),
    (re.compile(r"\b(image|picture|cover|logo|design|video)\b", re.I), ("creative_tools", "generate_image")),
)


def enabled(name: str) -> bool:
    from core import host_features
    return host_features.enabled(name)


def classify(text: str) -> str:
    """'question' or 'work'. Work asks for something to be made, changed or sent; a question asks to be told."""
    plain = re.sub(r"@\S+", " ", text or "").strip()
    if not plain:
        return "question"
    verb = _WORK_VERB.search(plain)
    thing = _DELIVERABLE.search(plain)
    asked = plain.rstrip().endswith("?") or bool(_QUESTION_START.match(plain))
    if verb and thing:
        # "Can you draft the cover?" is still work: a polite question that asks for a deliverable.
        return "work"
    if asked:
        return "question"
    return "work" if verb else "question"


def is_simple(text: str) -> bool:
    """Work one bot can finish: short, one deliverable, no word that asks for a team."""
    plain = text or ""
    if len(plain) > 400 or _TEAM_HINT.search(plain):
        return False
    joins = len(re.findall(r"\band\b|,|;", plain))
    return joins <= 1 and plain.count("\n") <= 2


def needs(text: str) -> list[tuple[str, ...]]:
    return [tools for pattern, tools in NEEDS if pattern.search(text or "")]


def _allowed(bot_id: str, tools: tuple[str, ...]) -> bool:
    from services import bot_grants
    for tool in tools:
        try:
            if bot_grants.ceiling_denial(bot_id, tool, {}) is None:
                return True
        except Exception:
            continue
    return False


def _busy(bot_id: str) -> bool:
    try:
        from core import bot_assignments
        return bool(bot_assignments.has_work(bot_id))
    except Exception:
        return False


def suggestions(text: str, infos: list[dict], *, limit: int = MAX_SUGGESTIONS) -> list[dict]:
    """Up to `limit` members, best first: who has the tools the request needs, then who is free. Each row says why."""
    wanted = needs(text)
    rows = []
    for order, info in enumerate(infos):
        if info.get("held"):
            continue
        has = [tools[0] for tools in wanted if _allowed(info["bot_id"], tools)]
        busy = _busy(info["bot_id"])
        why = []
        if has:
            why.append("can use " + ", ".join(t.replace("_", " ") for t in has))
        why.append("busy with other work" if busy else "free now")
        rows.append({"bot_id": info["bot_id"], "name": info["name"], "role": info.get("role") or "",
                     "tools": has, "free": not busy, "why": "; ".join(why),
                     "_rank": (-len(has), busy, order)})
    rows.sort(key=lambda r: r["_rank"])
    for row in rows:
        row.pop("_rank")
    return rows[:limit]


def _asked(room_id: str, thread_id: str) -> bool:
    from core import bot_rooms_store as store
    for message in store.messages(room_id, thread_id, limit=200):
        if message.get("kind") == "chip" and (message.get("meta") or {}).get("kind_hint") == "lead_ask":
            return True
    return False


def ask_once(room: dict, thread_id: str, text: str, infos: list[dict]) -> Optional[str]:
    """With `room_lead_ask` on and no question asked in this conversation yet: post the question (with suggestions)
    and return "" (nothing more to say). Returns None when the plain line should be shown instead."""
    if not enabled(ASK) or _asked(room["id"], thread_id):
        return None
    from services import bot_rooms as rooms
    picks = suggestions(text, infos)
    if not picks:
        return None
    kind = classify(text)
    names = ", ".join(p["name"] for p in picks)
    line = (f"This room has no lead. Who should take this {'question' if kind == 'question' else 'work'}? "
            f"Suggested: {names}. Mention one with @, or make one the lead.")
    rooms.chip(room["id"], thread_id, line, kind_hint="lead_ask", request_kind=kind,
               suggestions=[{k: p[k] for k in ("bot_id", "name", "why", "free", "tools")} for p in picks])
    return ""


def single_owner(text: str, infos: list[dict]) -> Optional[dict]:
    """With `room_simple_work` on: the one member who should answer a question or finish simple work, or None when
    the message needs a team (then the goal starts as before)."""
    if not enabled(SIMPLE):
        return None
    kind = classify(text)
    if kind == "work" and not is_simple(text):
        return None
    picks = suggestions(text, infos, limit=1)
    if not picks:
        return None
    return {"bot_id": picks[0]["bot_id"], "how": "single", "kind": kind}
