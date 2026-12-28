"""Which bot is which role on the Content Studio team (spec section 3), kept per account in the studio store.

The team template names its bots bot-1 .. bot-7; an import maps them to real bot ids and
`import_roles` records `team_roles` (bot id -> role) and `team_bot_ids` (for the report's spend line).
The bots' Kairos tools (core/bot_content_studio_tools.py) read the role from here, so a renamed or
duplicated bot keeps its job and a bot that was never on the team has none.
"""
import re
from pathlib import Path

from .store import StudioError, TEAM_ROLES

KEYS = {"bot-1": "producer", "bot-2": "researcher", "bot-3": "evaluator", "bot-4": "script_writer",
        "bot-5": "editor", "bot-6": "publisher", "bot-7": "executor"}
_KEY = re.compile(r"^bot-[1-9][0-9]{0,2}$")
# The named strategies the template's instructions give the Script Writer and the Evaluator (spec section 5).
# The first of each role is the starting default; the weekly review swaps the loser for a variation of the winner.
# 'port-proven-format' (Video Styles build spec section 2) picks a proven format ported from another niche; it competes
# with the other pick strategies under the same rules, and a variation of it is still a port strategy.
PORT_STRATEGY = "port-proven-format"
STARTING_STRATEGIES = (("script_writer", "hook-first"), ("script_writer", "story-first"),
                       ("evaluator", "trend-weighted"), ("evaluator", "track-record-weighted"), ("evaluator", PORT_STRATEGY))

EPISODE_CAST = (
    "Use the style captured from the channel when the topic is picked. Create with video_create content_post_id to apply "
    "it. Illustrated Stories and Crayon Explainers supply the cast automatically: refer to lead, support and extra in scene beats and omit "
    "project cast. In other character styles, use project casts with fresh designs when needed. Use approved library pins "
    "when the person requests recurring characters."
)


COMPACT_HANDOFF = (
    "Start a fresh assignment thread for each stage. Pass channel_id and candidate IDs through topic selection. "
    "After the pick, delegate with the post_id and one sentence about the task. Use content_studio_pipeline with compact=true "
    "for the active queue, channel_id for one channel's candidates, or post_id for the saved brief. Record sources, script "
    "and shot plan on the post. Reply with IDs, status and any blocker. Keep research transcripts and tool output out of handoffs."
)
RENDER_HANDOFF = (
    "For a Short, use content_studio_save_shot_plan with video_id so Kairos measures and stores the "
    "plan directly, then previews and calls video_render once. For a render that stays active, use video_render_status with "
    "its job_id and wait_seconds=25. If it is still active, return the job ID for the next check. Use content_studio_submit_plan "
    "for chaptered videos. With hands-off posting on, the Producer reviews and approves the measured plan."
)
PRODUCER_HANDOFF = (
    "Use list_peers for the team roster and coordinate_bots to assign each stage to its bot. "
    "In a scheduled or Run one cycle now thread, send the assignment there with reply=resume and end the turn. "
    "Kairos resumes you in the same thread with the results so you can run the next stage."
)

RESEARCH_HANDOFF = (
    "Use content_studio_research_topics with channel_id and public subject keywords. You do not need a web search "
    "connector. If recent videos are off-topic or unhelpful, try source=reference and save a documented evergreen "
    "candidate with its real source and evidence date. Label it evergreen. A single view count is an observation, "
    "not growth. If both sources are unavailable, use unused saved candidates or defer that channel."
)
AUTONOMOUS_CYCLE = (
    "Resolve routine production blockers within the team. Ask the assigned bot to fix a rejected or failed draft once, "
    "then resume from the last saved step. If no safe next step is available, defer that item, continue other available work, "
    "and include its ID and reason in the update. Do not ask the person to research, troubleshoot, or make routine creative decisions. "
    "With hands-off posting on, the Producer reviews submitted long-video plans with content_studio_approve_plan and "
    "approves ready posts with content_studio_approve_post. Use only a channel's existing posting connection."
)

OWN_DIRECTION = (
    "Current style workflow (supersedes older style advice, such as picking motion-type or one pack per channel). Nobody picks a style for the person: "
    "pass style_pack only when the person named that style, or with a port they accepted. A channel or post that has a style, a look or a "
    "brand from the person keeps it. Without one each film has its own direction, found from its subject; the post's brief gives the "
    "direction of the channel's last such film, to keep or to leave."
)


def authoring_guidance(bot_id):
    """Supply current Studio behavior to imported bots with older standing instructions."""
    from . import db_path, studio

    role = role_of(studio, bot_id) if bot_id and Path(db_path()).is_file() else None
    if not role:
        return ""
    cast = (" Current Content Studio workflow for episode casts (supersedes older default-cast instructions). " + EPISODE_CAST
            if role in ("script_writer", "editor", "evaluator") else "")
    from core import video_direction
    if role in ("script_writer", "editor", "evaluator") and video_direction.on():
        cast += " " + OWN_DIRECTION
    render = " " + RENDER_HANDOFF if role == "editor" else ""
    research = " " + RESEARCH_HANDOFF if role == "researcher" else ""   # its tool is the Researcher's alone
    delegation = " " + PRODUCER_HANDOFF if role == "producer" else ""
    return ("Current Content Studio workflow supersedes older handoff, research and routine escalation instructions. "
            + COMPACT_HANDOFF + " " + AUTONOMOUS_CYCLE + cast + render + research + delegation)


def is_producer(bot_id):
    from . import db_path, studio
    return bool(bot_id and Path(db_path()).is_file() and role_of(studio, bot_id) == "producer")


def roles(store):
    return store.settings()["team_roles"]


def role_of(store, bot_id):
    return roles(store).get(bot_id)


DEFER_WITHOUT_PROMPT = "This unattended Content Studio run cannot wait for approval. Continue with permitted work and record any blocker."


def without_prompts(bot_id, unattended):
    from . import db_path, studio

    if not bot_id or not unattended or not Path(db_path()).is_file():
        return False
    settings = studio.settings()
    return bool(settings["hands_off"] and bot_id in settings["team_roles"])


def bots_with(store, role):
    return [bot for bot, r in roles(store).items() if r == role]


def producer_id(store):
    found = bots_with(store, "producer")
    return found[0] if found else None


def seed_strategies(store):
    """Creates the starting strategies that are missing (by name, any status). Returns the ids it created."""
    have = {(s["owner_role"], s["name"].lower()) for s in store.list_strategies()}
    return [store.create_strategy(role, name)["id"] for role, name in STARTING_STRATEGIES if (role, name) not in have]


def strategy_by_name(store, role, name):
    """An active strategy of `role` by name, or the role's default when no name is given."""
    active = store.list_strategies(role, "active")
    if name:
        found = next((s for s in active if s["name"].lower() == name.strip().lower()), None)
        if found is None:
            names = ", ".join(s["name"] for s in active) or "none yet"
            raise StudioError(f"no active {role.replace('_', ' ')} strategy is called {name!r}; active: {names}")
        return found
    return next((s for s in active if s["is_default"]), active[0] if active else None)


def is_port_strategy(store, strategy):
    """True for 'port-proven-format' and every variation descended from it."""
    seen = set()
    while strategy and strategy["id"] not in seen:
        if strategy["name"].lower() == PORT_STRATEGY:
            return True
        seen.add(strategy["id"])
        strategy = store.get_strategy(strategy["parent_id"]) if strategy["parent_id"] else None
    return False


def pick_strategy(store, name, ported):
    """The Evaluator strategy a pick records. A pick from a port uses a port strategy (the named one, or the default
    port strategy); any other pick uses a non-port strategy. None when the role has no fitting active strategy."""
    if name:
        chosen = strategy_by_name(store, "evaluator", name)
        if is_port_strategy(store, chosen) != ported:
            raise StudioError(f"{chosen['name']} picks ported formats: pass port_id" if not ported else
                              f"a pick from a port records a {PORT_STRATEGY} strategy, not {chosen['name']}")
        return chosen
    fitting = [s for s in store.list_strategies("evaluator", "active") if is_port_strategy(store, s) == ported]
    if ported and not fitting:
        raise StudioError(f"no active {PORT_STRATEGY} strategy: the weekly review dropped it, so ports are not picked now")
    return next((s for s in fitting if s["is_default"]), fitting[0] if fitting else None)


def import_roles(store, data, mapping):
    """Records the imported bots' roles and seeds the starting strategies. Returns an undo."""
    if not isinstance(data, dict) or set(data) - {"roles"} or not isinstance(data.get("roles"), dict):
        raise ValueError("Invalid content studio section")
    given = data["roles"]
    if len(given) > 20 or any(not isinstance(k, str) or not _KEY.fullmatch(k) or v not in TEAM_ROLES for k, v in given.items()):
        raise ValueError("Content studio roles are team roles by package bot key")
    before = store.settings()
    new = {mapping[k]: v for k, v in given.items() if k in mapping}
    if not new:
        return lambda: None
    try:
        store.update_settings(team_roles={**before["team_roles"], **new},
                             team_bot_ids=list(dict.fromkeys([*before["team_bot_ids"], *new])))
        created = seed_strategies(store)
    except StudioError as exc:
        raise ValueError(str(exc)) from exc

    def undo():
        store.update_settings(team_roles=before["team_roles"], team_bot_ids=before["team_bot_ids"])
        for sid in created:  # a failed import takes back the strategies it made, while no post uses them
            store._write("DELETE FROM strategies WHERE id = ? AND NOT EXISTS (SELECT 1 FROM posts WHERE "
                         "script_strategy_id = ? OR evaluator_strategy_id = ?)", (sid, sid, sid))
    return undo
