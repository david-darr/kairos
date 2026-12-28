"""Was outside text in the turn that wrote this skill? (host feature skill_sharing_by_level, off)

The answer is a fact taken from core/turn_taint.py by trusted code when the skill is written, never from a model's
argument, and it is stored with the skill version and with a request to share it: `{"known": bool, "sources": [...]}`.
Clean means known with no sources. Anything else, a missing fact included, counts as outside text, so the person is asked
before the skill reaches another bot, even at Full (services/bot_skill_sharing.py).

The background reviewer writes a skill from a whole conversation, so each finished turn's fact is kept by its run id
(`note_turn`), and the reviewer's fact is the sum over the replies it was shown (`of_messages`).
"""
import time

from services.bot_skills import LOCK, read_json, state_path, write_json

FEATURE = "skill_sharing_by_level"
UNKNOWN = {"known": False, "sources": []}
CLEAN = {"known": True, "sources": []}
MAX_TURNS, MAX_SOURCES = 2000, 12
_FILE = "turn-origins.json"

# What the person is told, by the start of the mark (first match wins). The words follow "read".
_WORDS = (("web", "a web page"), ("browse", "a web page"), ("computer page", "a web page"), ("email", "an email"),
          ("front-desk watch mail", "an email"), ("vault", "a file"), ("library document", "a file"),
          ("selected reference", "a file"), ("attach", "a file"), ("google calendar", "a calendar"),
          ("message from another bot", "a message from another bot"), ("chat history", "an earlier chat"),
          ("mcp result", "something from a connector"), ("mcp output", "something from a connector"),
          ("google workspace", "something from Google"), ("microsoft 365", "something from Microsoft 365"),
          ("video", "a video"), ("computer desktop", "another app’s screen"))


def enabled() -> bool:
    from core import host_features
    from services import know_how
    return know_how.enabled() and host_features.enabled(FEATURE)


def of_taint(bot_id, taint) -> dict:
    """From the live turn. No record, or one that sees only Kairos's own calls, is not knowing."""
    if taint is None or not hasattr(taint, "sources"):
        return dict(UNKNOWN)
    fact = of_sources(bot_id, list(taint.sources) or (["outside content"] if taint.tainted else []))
    return {**fact, "known": False} if getattr(taint, "partial", False) else fact


def of_sources(bot_id, sources) -> dict:
    if sources is None:
        return dict(UNKNOWN)
    kept = [str(s)[:120] for s in dict.fromkeys(sources) if not _own_skill(bot_id, str(s))]
    return {"known": True, "sources": kept[:MAX_SOURCES]}


def _own_skill(bot_id, source) -> bool:
    """Kairos marks a turn that read the bot's own reviewed skills. Those are not outside text, unless one of them went on
    by itself after a turn that was: otherwise outside text could pass through one skill into the next."""
    if source == "bot skills":
        named = None
    elif source.startswith("bot skill "):
        named = source[len("bot skill "):]
    else:
        return False
    from services import bot_skill_learning, bot_skills
    try:
        values = [s for s in bot_skills.list_private(bot_id) if named in (None, s["name"])]
        return all(clean(value.get("outside")) or not bot_skill_learning.applied_by_itself(bot_id, value) for value in values)
    except bot_skills.SkillError:
        return False


def clean(fact) -> bool:
    return isinstance(fact, dict) and fact.get("known") is True and not fact.get("sources")


def words(fact) -> str:
    """What was read, for "Pia read a web page while writing this skill"."""
    for source in (fact or {}).get("sources") or []:
        low = source.lower()
        found = next((said for start, said in _WORDS if low.startswith(start)), None)
        if found:
            return found
    return "something from outside" if (fact or {}).get("sources") else ""


def join(facts) -> dict:
    facts = list(facts)
    if not facts:
        return dict(UNKNOWN)
    sources = list(dict.fromkeys(s for f in facts for s in (f or {}).get("sources") or []))
    return {"known": all(isinstance(f, dict) and f.get("known") is True for f in facts), "sources": sources[:MAX_SOURCES]}


# -- the turns of a conversation ------------------------------------------------------------------------------

def note_turn(session, run_id, brain) -> None:
    """Keep one finished turn's fact, for the reviewer that may later write a skill from it."""
    bot_id = (session or {}).get("agent_id")
    if not bot_id or not run_id or not enabled():
        return
    from core.task_scheduler import turn_taint_sources
    fact = of_sources(bot_id, turn_taint_sources(brain))
    with LOCK:
        path = state_path(bot_id, _FILE)
        data = read_json(path, {"turns": {}})
        data["turns"][str(run_id)] = {**fact, "at": time.time()}
        if len(data["turns"]) > MAX_TURNS:
            for old in sorted(data["turns"], key=lambda k: data["turns"][k]["at"])[:len(data["turns"]) - MAX_TURNS]:
                del data["turns"][old]
        write_json(path, data)


def of_messages(bot_id, messages) -> dict:
    """The fact for text made of these messages: every reply's turn must be known and clean."""
    replies = [m for m in messages if m.get("role") == "assistant"]
    turns = read_json(state_path(bot_id, _FILE), {"turns": {}})["turns"]
    return join([turns.get(str(m.get("run_id"))) for m in replies])
