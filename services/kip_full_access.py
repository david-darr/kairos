"""Kip's full permissions (Kip spec, "Decided by David", 2026-12-17: full access is the default).

On by default, a switch the owner can turn off (Kip's own state, services/front_desk.read_state "full_access",
POST /api/front-desk/companion {"full_access": false}). With it on, Kip (the front desk bot) may:
- list and read the owner's chats (owner-scoped, wrapped as outside text, the turn marked);
- prompt a chat: a message as a turn in one of the owner's plain chats, or a new chat, started through chat_live like
  any turn nobody started by hand (unattended: its approvals wait in the owner's Inbox, Stop everything stops it);
- read and change the person's own account settings and the settings of the person's other bots, through the same
  stores and service the Settings page and the bot page use;
- reach every connected app (services/bot_grants.py _kip_reaches_all).

Rules that hold here, never as a model argument:
- Owner. The owner is the owner of Kip's own conversation (services/front_desk_routing.owner), never an argument. A chat
  is read or prompted only when its stored owner is that same owner: a chat that names no owner, or another owner, is
  not found. Settings are the current account's own "My account" keys; bots are this account's bots.
- One gate. The changes (WRITE_TOOLS) are registry tools, so core/tool_registry.call sends each through
  core/permissions.gate_bot_call. Kip holds a standing grant for them (ensure_grants: a saved rule of his own, seeded
  once per tool, in the audit, revocable in Settings > Permissions). A turn that read outside text always asks
  (core/permissions.EXPLICIT_REVIEW_TOOLS with force_prompt), at every level.
- Not here. Install-wide and safety settings (computer use, tool lists, host features, permissions, the kill switch and
  blocked list) and a bot's reach and approval (approval level, Access, outbound, always-allow) are not offered: they
  stay the person's own act. Kip does not change his own record this way.
- Activity. Every call of these tools, and every other non-read call Kip makes (connector use), is written to Kip's
  activity (record, note_call), read by services/front_desk_panel.activity.
"""
import hashlib
import json
import time
from contextlib import contextmanager
from contextvars import ContextVar

READ_TOOLS = frozenset({"kip_list_chats", "kip_read_chat", "kip_read_settings", "kip_task_status"})
WRITE_TOOLS = frozenset({"kip_prompt_chat", "kip_change_setting", "kip_change_bot"})
NAMES = READ_TOOLS | WRITE_TOOLS
GRANT_SOURCE = "kip_full_access"
ACTIVITY_NAME = "kip-actions"
ACTIVITY_KEEP = 300
MESSAGE_CHARS = 20000
TITLE_CHARS = 80
READ_CLIP = 2000

# The person's own "My account" settings Kip may change (core/settings.py ACCOUNT_KEYS), each checked exactly as its
# Settings route checks it (routes/settings_routes.py). Nothing install-wide, nothing that deletes kept data.
SETTING_LABELS = {"chat_reply_style": "Reply length", "design_model": "Design model", "auto_compact": "Compact chats",
                  "auto_compact_tokens": "Compact at", "helper_endpoint_id": "Helpers model",
                  "ring_preference": "When a bot calls you"}
# The bot settings Kip may change: who the bot is and how it answers. Never its reach or its approval.
BOT_FIELDS = {"name": str, "role": str, "blurb": str, "soul": str, "reply_style": str, "enabled": bool,
              "notifications": bool, "speak_replies": bool, "memory_enabled": bool, "endpoint_id": str,
              "model_override": str, "model_effort": str}


class Refused(ValueError):
    """Not run, with the reason the model reads."""


def enabled() -> bool:
    """On unless the owner turned it off. An unreadable Kip state reads as off: the limited Kip, never more."""
    from services import front_desk
    try:
        return front_desk.read_state()["full_access"]
    except (OSError, ValueError):
        return False


def kip_id():
    from services import front_desk
    return front_desk.bot_id()


def is_kip(agent_id) -> bool:
    if not agent_id:
        return False
    from services.agent_service import agent_service
    agent = agent_service.get(agent_id)
    return bool(agent and agent.get("builtin") == "front_desk")


# The standing allow for what the person asks Kip to do (David, 2026-12-17: "I just want kip to do whatever you want
# when you say it to do so"): one saved rule of Kip's own, under this tool name, which no real tool has.
WHEN_ASKED = "kip:when-asked"


def ensure_grants(bot_id) -> list[str]:
    """Kip's standing grants, recorded in the permission audit (core/permissions.grant_bot_standing): his changes, and
    the allow for what the person asks. Each is seeded once; one the person revoked stays revoked."""
    from core import permissions
    return permissions.grant_bot_standing(bot_id, sorted(WRITE_TOOLS) + [WHEN_ASKED], "kip_full_access", GRANT_SOURCE)


# The turn record (core/turn_taint.TurnTaint) of the registry or MCP bridge call being judged. The when-asked allow needs
# it and reads it live: a call that does not pass through those doors, or whose turn read outside text, is asked about.
_TURN: ContextVar = ContextVar("kip_judged_turn", default=None)


@contextmanager
def turn_of(ctx):
    token = _TURN.set(getattr(ctx, "turn_taint", None))
    try:
        yield
    finally:
        _TURN.reset(token)


def _clean_turn() -> bool:
    taint = _TURN.get()
    return taint is not None and not getattr(taint, "tainted", True)


def person_asked(outcome, surface: str) -> bool:
    """For core/permissions.decide: a call of Kip's that his approval level would ask about, made in a turn the person
    started in Kip's own conversation, while Kip holds the when-asked grant. Never for a routine or watch run, a
    delegated route, a turn nobody started by hand (chat_service.UNATTENDED_TURN), or another bot; and only for a call
    judged inside turn_of with a turn that has not read outside text. The caller has already applied Stop everything
    and the grant ceiling."""
    try:
        if outcome is None or outcome.run or outcome.route or not enabled() or not is_kip(outcome.bot_id):
            return False
        if not _clean_turn():
            return False
        if not surface.startswith("chat:"):
            return False
        from core.session_manager import session_manager
        from services import chat_service
        if chat_service.UNATTENDED_TURN.get():
            return False
        session = session_manager.get_session(surface.removeprefix("chat:")) or {}
        if session.get("agent_id") != outcome.bot_id:
            return False
        ensure_grants(outcome.bot_id)
        from core import permissions
        return any(rule.get("bot_id") == outcome.bot_id and rule.get("tool") == WHEN_ASKED
                   and rule.get("behavior") == "allow" for rule in permissions.list_rules())
    except Exception:
        import logging
        logging.getLogger(__name__).exception("Kip's when-asked grant could not be checked; asking instead")
        return False


def every_inbox(ctx) -> bool:
    """list_email, read_email and read_email_attachment for Kip (his own conversations and the tasks he starts, which
    are his conversations too) read every inbox whose reading switch is on (core/email_read.list_every, read_every)."""
    return enabled() and is_kip(getattr(ctx, "agent_id", None))


# -- activity ---------------------------------------------------------------------------------------------------------

def record(tool: str, text: str, outcome: str = "done", *, now=None) -> None:
    from services import front_desk_watch as store
    with store.LOCK:
        rows = store.read(ACTIVITY_NAME, [])
        rows.append({"at": time.time() if now is None else now, "tool": tool, "text": text[:300], "outcome": outcome})
        store.write(ACTIVITY_NAME, rows[-ACTIVITY_KEEP:])


def activity() -> list[dict]:
    from services import front_desk_watch as store
    return [row for row in store.read(ACTIVITY_NAME, []) if isinstance(row, dict) and isinstance(row.get("at"), (int, float))]


def note_call(ctx, name: str, result) -> None:
    """A call Kip made through the registry or the MCP bridge: his own tools when refused before they ran (their
    handlers record what they did), and any other tool that is not a read. Never fails the call."""
    try:
        if not enabled() or not is_kip(getattr(ctx, "agent_id", None)):
            return
        text = getattr(result, "text", result)
        text = text if isinstance(text, str) else ""
        refused = text.startswith(("Not run", "Not allowed", "Not saved", "Stopped"))
        failed = text.startswith("Tool error:")
        if name in NAMES:
            if refused or failed:
                record(name, f"{_LABELS.get(name, name)}: {text[:200]}", "refused" if refused else "failed")
            return
        from core import tool_registry
        if tool_registry.read_tool(name) and not name.startswith("mcp__"):
            return
        shown = name.removeprefix("mcp__hive_mind__")
        record(name, (f"Did not use {shown}: {text[:160]}" if refused else
                      f"{shown} failed" if failed else f"Used {shown}"),
               "refused" if refused else "failed" if failed else "done")
    except Exception:
        import logging
        logging.getLogger(__name__).exception("Kip's activity could not be written")


_LABELS = {"kip_task_status": "Task status", "kip_list_chats": "List chats", "kip_read_chat": "Read a chat", "kip_prompt_chat": "Message a chat",
           "kip_read_settings": "Read settings", "kip_change_setting": "Change a setting",
           "kip_change_bot": "Change a bot"}


# -- the trusted owner and the chats ----------------------------------------------------------------------------------

def owner(ctx) -> str:
    from services import front_desk_routing as routing
    return routing.owner(ctx)


def halted(user):
    from core import safety_controls
    return safety_controls.halted(user)


def _own_chat(chat_id, trusted_owner) -> dict:
    from core.session_manager import session_manager
    ident = str(chat_id or "").strip()
    session = session_manager.get_session(ident) if ident else None
    # Strict: a chat that names no owner or another owner is not one of this person's (same rule as fd_find_chat).
    if not session or session.get("owner_user") != trusted_owner:
        raise Refused("Not run: no chat of yours has that id. Use kip_list_chats to find it.")
    return session


def _kind(session_or_header) -> str:
    if session_or_header.get("agent_id"):
        return "bot"
    if session_or_header.get("forge"):
        return "forge"
    return "chat"


def list_chats(ctx, query: str = "", limit: int = 10) -> str:
    from core.session_manager import session_manager
    from services import chat_service, front_desk_routing as routing
    trusted = owner(ctx)
    query = (query or "").strip().casefold()
    # None would mean every owner to list_sessions. Never pass it here.
    headers = session_manager.list_sessions(include_agents=True, owner_user=trusted)
    hits = []
    for header in sorted(headers, key=lambda h: h.get("updated_at") or 0, reverse=True):
        if header.get("owner_user", trusted) != trusted:
            continue
        if header["id"] == getattr(ctx, "session_id", None):
            continue
        if query and query not in (header.get("title") or "").casefold():
            continue
        hits.append({"id": header["id"], "title": header.get("title") or "", "kind": _kind(header),
                     "updated_at": header.get("updated_at"), "working": bool(chat_service.is_busy(header["id"]))})
        if len(hits) >= limit:
            break
    record("kip_list_chats", f"Looked through your chats{' for “' + query + '”' if query else ''}")
    return routing.wrapped("your chats", hits, ctx)


def read_chat(ctx, chat_id: str, last: int = 20) -> str:
    from core.bot_message_tree import ancestry
    from services import front_desk_routing as routing
    session = _own_chat(chat_id, owner(ctx))
    messages = ancestry(session) if session.get("agent_id") else session.get("messages", [])
    rows = [{"role": m.get("role"), "at": m.get("ts"), "text": str(m.get("content") or "")[:READ_CLIP]}
            for m in messages if m.get("role") in ("user", "assistant") and m.get("content")][-last:]
    title = session.get("title") or "Chat"
    record("kip_read_chat", f"Read the chat “{title[:80]}”")
    return routing.wrapped(f"the chat “{title[:80]}”", {"id": session["id"], "title": title, "kind": _kind(session),
                                                       "messages": rows}, ctx)


def prompt_chat(ctx, message: str, chat_id=None, title: str = "") -> str:
    """A turn in one of the owner's plain chats, or a new chat, through chat_live (services/chat_family._start_turn is
    the same door). Unattended: run as a non-admin, approvals wait in the owner's Inbox, the kill switch stops it."""
    from core.session_manager import session_manager
    from services import chat_live, chat_service
    text = str(message or "").strip()
    if not text:
        raise Refused("Not run: the message is empty.")
    if len(text) > MESSAGE_CHARS:
        raise Refused(f"Not run: keep the message under {MESSAGE_CHARS:,} characters.")
    trusted = owner(ctx)
    held = halted(trusted)
    if held:
        raise Refused(f"Not run: {held}")
    if chat_id:
        session = _own_chat(chat_id, trusted)
        if session.get("agent_id") or session.get("forge"):
            raise Refused("Not run: Kip prompts plain chats only. Hand work to a bot with fd_route.")
        if chat_service.is_busy(session["id"]):
            raise Refused(f"Not run: “{session.get('title') or 'Chat'}” is working. Try again when its turn ends.")
        created = False
    else:
        name = " ".join(str(title or "").split())[:TITLE_CHARS] or " ".join(text.split())[:60]
        session = session_manager.create_session(name, owner_user=trusted)
        created = True
    sid = session["id"]
    tainted = bool(getattr(getattr(ctx, "turn_taint", None), "tainted", False))
    if tainted and not session.get("untrusted_context"):
        session_manager.set_untrusted_context(sid, "a message from Kip written after reading outside content")
    extra = {"from_kip": {"bot_id": getattr(ctx, "agent_id", None), "thread_id": getattr(ctx, "session_id", None)}}
    chat_service.claim_session(sid)
    try:
        index = session_manager.append_message(sid, "user", text, extra=extra)
        turn = chat_live.start(sid, text, [], False, "", [], user=trusted, claimed=True, accepted_index=index,
                               unattended=True)
    except Exception:
        chat_service.release_session(sid)
        raise
    shown = session.get("title") or "Chat"
    record("kip_prompt_chat", (f"Started the chat “{shown[:80]}”" if created else f"Sent a message to “{shown[:80]}”"))
    return json.dumps({"chat_id": sid, "title": shown, "new": created, "turn_id": (turn or {}).get("turn_id"),
                       "message": "It runs on its own now; open the chat to follow it."}, ensure_ascii=False)


# -- settings ---------------------------------------------------------------------------------------------------------

def _settings_values() -> dict:
    from core import reach_me, settings
    raw = settings.load_settings()
    values = {key: raw.get(key) for key in SETTING_LABELS if key != "ring_preference"}
    values["chat_reply_style"] = values.get("chat_reply_style") or "direct"
    values["design_model"] = values.get("design_model") or "chat"
    values["ring_preference"] = reach_me.first_call()
    return values


def _bots_view() -> list[dict]:
    from services import front_desk_routing as routing
    from services.agent_service import agent_service
    me = kip_id()
    rows = []
    for item in routing.roster():
        if item["id"] == me:
            continue
        agent = agent_service.get(item["id"]) or {}
        rows.append({"id": item["id"], **{key: agent.get(key) for key in BOT_FIELDS}})
    return rows


def read_settings(ctx) -> str:
    owner(ctx)   # a conversation of Kip's own, with a trusted owner
    record("kip_read_settings", "Read your settings and your bots' settings")
    return json.dumps({"settings": _settings_values(), "labels": SETTING_LABELS,
                       "choices": _setting_choices(), "bots": _bots_view(),
                       "bot_fields": sorted(BOT_FIELDS)}, ensure_ascii=False, default=str)


def _setting_choices() -> dict:
    from core import reach_me
    return {"chat_reply_style": ["direct", "detailed"], "design_model": ["chat", "strongest"],
            "auto_compact": [True, False], "auto_compact_tokens": "100000 to 1000000, or null for no limit",
            "helper_endpoint_id": "null (the first local model), \"off\", or a local or API model's id",
            "ring_preference": list(reach_me.CALL_CHANNELS)}


def change_setting(ctx, key: str, value) -> str:
    from core import settings
    owner(ctx)
    if key not in SETTING_LABELS:
        raise Refused("Not run: Kip may change only " + ", ".join(sorted(SETTING_LABELS)) + ".")
    before = _settings_values().get(key)
    if key == "chat_reply_style":
        if value not in ("direct", "detailed"):
            raise Refused("Not run: reply length is direct or detailed.")
        settings.update_settings(chat_reply_style=value)
    elif key == "design_model":
        if value not in ("chat", "strongest"):
            raise Refused("Not run: the design model is chat or strongest.")
        settings.update_settings(design_model=value)
    elif key == "auto_compact":
        if not isinstance(value, bool):
            raise Refused("Not run: compact chats is true or false.")
        settings.update_settings(auto_compact=value)
    elif key == "auto_compact_tokens":
        if value is not None and (isinstance(value, bool) or not isinstance(value, int) or not 100_000 <= value <= 1_000_000):
            raise Refused("Not run: compact at 100000 to 1000000 tokens, or null for no limit.")
        settings.update_settings(auto_compact_tokens=value)
    elif key == "helper_endpoint_id":
        from core import helpers, model_endpoints
        choice = value or None
        if choice is not None and not isinstance(choice, str):
            raise Refused("Not run: name a model connection's id, \"off\" or null.")
        if choice not in (None, helpers.OFF):
            endpoint = model_endpoints.get_endpoint(choice)
            if endpoint is None or endpoint.get("kind") not in ("local", "api"):
                raise Refused("Not run: helpers run on a local or API model.")
        settings.update_settings(helper_endpoint_id=choice)
    elif key == "ring_preference":
        from core import reach_me
        if value not in reach_me.CALL_CHANNELS:
            raise Refused("Not run: choose one of " + ", ".join(reach_me.CALL_CHANNELS) + ".")
        reach_me.set_first_call(value)
    after = _settings_values().get(key)
    record("kip_change_setting", f"Changed {SETTING_LABELS[key]} from {_shown(before)} to {_shown(after)}")
    return json.dumps({"setting": key, "before": before, "after": after}, ensure_ascii=False, default=str)


def _shown(value) -> str:
    return "none" if value is None else str(value)[:60]


def _target_bot(name_or_id: str) -> dict:
    from services import front_desk_routing as routing
    wanted = str(name_or_id or "").strip()
    me = kip_id()
    matches = [b for b in routing.roster() if wanted in (b["id"], b["name"])]
    if len(matches) != 1:
        raise Refused("Not run: name one of your bots exactly as kip_read_settings lists it.")
    if matches[0]["id"] == me:
        raise Refused("Not run: Kip's own settings are changed by the person, on Kip's page.")
    return matches[0]


def change_bot(ctx, bot: str, changes) -> str:
    from services import bot_record
    from services.agent_service import agent_service
    owner(ctx)
    if not isinstance(changes, dict) or not changes:
        raise Refused("Not run: give the changes as fields and values.")
    unknown = sorted(set(changes) - set(BOT_FIELDS))
    if unknown:
        raise Refused(f"Not run: Kip may change only {', '.join(sorted(BOT_FIELDS))}; not {', '.join(unknown)}. "
                      "A bot's access and approval level are the person's to change.")
    for key, value in changes.items():
        kind = BOT_FIELDS[key]
        nullable = key in ("endpoint_id", "model_override", "model_effort")
        if not (isinstance(value, kind) or (nullable and value is None)) or (kind is str and value is not None and len(value) > 20000):
            raise Refused(f"Not run: {key} takes a {'true or false' if kind is bool else 'short text'}.")
    if changes.get("endpoint_id"):
        from core import model_endpoints
        if model_endpoints.get_endpoint(changes["endpoint_id"]) is None:
            raise Refused("Not run: endpoint_id must name a model added in Settings.")
    target = _target_bot(bot)
    current = agent_service.get(target["id"]) or {}
    try:
        agent = agent_service.update(target["id"], expected_revision=current.get("revision"), actor="kip", **changes)
    except bot_record.BotConflict as error:
        raise Refused(f"Not run: {error}") from None
    except ValueError as error:
        raise Refused(f"Not run: {error}") from None
    record("kip_change_bot", f"Changed {', '.join(sorted(changes))} for {agent.get('name') or target['name']}")
    return json.dumps({"bot": agent.get("name"), "changed": sorted(changes)}, ensure_ascii=False)


# -- tasks: their status, and telling the person when one waits on them -----------------------------------------------
# Field report, 2026-12-17: a task Kip started from a call was blocked on an inbox, and the person was never told.

STATUS = {"working": "running", "needs_input": "blocked", "failed": "failed", "ready_for_review": "done",
          "resolved": "done"}
ALERTED_NAME = "kip-blocked-alerts"
ALERTED_KEEP = 500


def _projected(task):
    from services import front_desk_work
    row = front_desk_work.project(task)
    return {"id": row["id"], "title": row.get("title") or "", "status": STATUS.get(row["state"], row["state"]),
            "state": row["state"], "next_step": row.get("next_step") or "", "updated_at": row.get("updated_at"),
            "started_at": row.get("created_at"), "chat_id": row.get("thread_id"),
            "from": row.get("channel_tag") or row.get("origin") or ""}


def task_status(ctx, task_id: str = "") -> str:
    """The person's tasks Kip started, newest first: running, blocked (waiting on the person), failed or done. Each
    row's next step can quote the task's own conversation, so the answer is fenced and marks the turn."""
    from services import front_desk_routing as routing, front_desk_tasks as tasks
    trusted = owner(ctx)
    rows = [t for t in tasks.list_tasks(trusted)]
    if task_id:
        rows = [t for t in rows if t["id"] == task_id]
        if not rows:
            raise Refused("Not run: no task of yours has that id. Leave task_id out to see them all.")
    shown = sorted((_projected(t) for t in rows), key=lambda r: r.get("updated_at") or 0, reverse=True)[:25]
    record("kip_task_status", "Checked your tasks" if not task_id else f"Checked the task “{shown[0]['title'][:80]}”")
    return routing.wrapped("your tasks", shown, ctx)


def _alert_text(row) -> str:
    step = " ".join(str(row["next_step"] or "").split())[:200]
    return f"Kip's task “{row['title'][:80]}” is waiting for you. {step}".strip()


async def alert_blocked() -> list[str]:
    """Kip's minute tick (core/front_desk_tick.py) and a new approval request of Kip's (core/permissions.py): each task
    that is blocked on the person is told to them once per wait, through their Reach me order (services/reach_me.py
    message_me: its daily limit, quiet hours and STOP apply). Stop everything sends nothing. Returns the tasks told."""
    if not enabled():
        return []
    from core import accounts
    from services import front_desk_tasks as tasks, front_desk_watch as store, reach_me
    try:
        bot, trusted = tasks.front_context()
    except ValueError:
        return []
    if halted(trusted):
        return []
    told = []
    for task in tasks.list_tasks(trusted):
        try:
            row = _projected(task)
        except Exception:
            import logging
            logging.getLogger(__name__).exception("Kip could not read a task's state")
            continue
        if row["status"] != "blocked":
            continue
        key = f"{row['id']}:{row['next_step']}"
        with store.LOCK:
            sent = store.read(ALERTED_NAME, [])
            if key in sent:
                continue
            store.write(ALERTED_NAME, (sent + [key])[-ALERTED_KEEP:])
        ident = "kip-blocked-" + hashlib.sha256(key.encode()).hexdigest()[:24]
        try:
            result = await reach_me.message_me(accounts.effective_account(), bot["id"], _alert_text(row), ident)
            record("kip_task_alert", f"Told you “{row['title'][:80]}” is waiting for you. {result[:120]}")
        except reach_me.ReachRefused as problem:
            record("kip_task_alert", f"Could not tell you “{row['title'][:80]}” is waiting: {str(problem)[:160]}", "refused")
        except Exception:
            import logging
            logging.getLogger(__name__).exception("Kip could not tell the person a task is waiting")
            record("kip_task_alert", f"Could not tell you “{row['title'][:80]}” is waiting.", "failed")
        told.append(row["id"])
    return told


def soon_alert(bot_id) -> None:
    """A new request of Kip's is waiting on the person: check his tasks now, not at the next minute."""
    try:
        if not enabled() or not is_kip(bot_id):
            return
        import asyncio
        asyncio.get_running_loop().create_task(alert_blocked())
    except RuntimeError:
        pass   # no running loop: the minute tick tells them
