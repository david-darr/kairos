"""A bot's own skill, shared by the bot's level (host feature skill_sharing_by_level, on by default; needs know_how).

At Full a reviewed skill goes to every bot at once: nobody is asked and nothing is announced. One line in Bots > Inbox >
Activity says so, with Undo. Below Full, and when outside text was in the turn that wrote the skill (or nobody knows,
services/bot_skill_origin.py), one line waits in the Inbox instead. A stopped or declined version is remembered by its
hash, so the bot does not share or ask about that version again; a person still can.

Kept in the account's `bot-skills-library/`: `pending.json` (the requests, shared with bot_skill_sharing.py) and
`shares.json` (what is shared by whom, its versions, the activity lines, the refused hashes). The library's own files
decide what a bot can use; `_sync` follows a person who changes the library directly. Nothing here is ever posted to a
chat, a notification, Home or Kip's conversation. Every call that acts for a bot goes through the one gate first.
"""
import re
import time
import uuid
from pathlib import Path

from core import accounts
from services import bot_skill_library as library, bot_skill_origin as origin, bot_skill_sharing as sharing, bot_skills
from services.bot_skills import ABSENT, LOCK, SkillError, checked, ident, name, read_json, write_json

TOOL = "skill_share"
KEEP_DAYS = 30
MAX_EVENTS, MAX_VERSIONS, MAX_REFUSED = 1000, 50, 100
SHARED, STOPPED = "shared", "stopped"
enabled = origin.enabled


def _path():
    return checked(Path(accounts.path(library.ROOT, "shares.json")))


def _read():
    return read_json(_path(), {"version": 1, "skills": {}, "events": [], "refused": {}})


def _save(data):
    del data["events"][:-MAX_EVENTS]
    write_json(_path(), data)


# -- who and what ---------------------------------------------------------------------------------------------

def _bots():
    from services.agent_service import agent_service
    return [a for a in agent_service.list_agents() if not a.get("hidden")]


def _bot(bot_id):
    from services.agent_service import agent_service
    return agent_service.get(bot_id)


def _bot_name(bot_id):
    return str((_bot(bot_id) or {}).get("name") or "The bot")[:100]


def owner_of(bot_id):
    from services import bot_attention
    return bot_attention.owner_of(_bot(bot_id) or {}) or bot_attention.legacy_owner()


def _private(bot_id, skill_name):
    """The bot's own reviewed, switched-on copy, or None."""
    value = next((s for s in bot_skills.list_private(bot_id) if s["name"] == skill_name), None)
    return value if value and value["effective_enabled"] else None


def _library(skill_name):
    try:
        value = library.get(skill_name)
    except SkillError as error:
        if error.status == 404:
            return None
        raise
    return None if value["retired"] else value


def may_offer(bot_id) -> bool:
    """Whether this bot shares or asks at all: never when its Learning is Private or Off, or its sharing is off."""
    from services import know_how
    bot = _bot(bot_id)
    return bool(bot) and not bot.get("hidden") and _stored(bot_id) != "off" \
        and know_how.bot_mode(owner_of(bot_id), bot_id) == "shared"


def _stored(bot_id):
    """What the person picked for this bot's sharing, or None when they never did."""
    return read_json(bot_skills.state_path(bot_id, "sharing.json"), {}).get("mode")


def _full(bot_id, thread_id=None) -> bool:
    from core import bot_policy
    return bot_policy.effective_policy(bot_id, thread_id).mode == "full"


def setting(bot_id) -> str:
    """The sharing setting as it works now: the person's choice, else the bot's level."""
    chosen = _stored(bot_id)
    if chosen in ("off", "ask"):
        return chosen
    return "auto" if _full(bot_id) else "ask"


def fact_of(value) -> dict:
    """Was outside text in the turn that wrote this skill? A command the person typed is theirs."""
    if str(value.get("source") or "").startswith("written:"):
        return dict(origin.CLEAN)
    fact = value.get("outside")
    return fact if isinstance(fact, dict) else dict(origin.UNKNOWN)


def outside_line(bot_name, fact) -> str:
    if origin.clean(fact):
        return ""
    read = origin.words(fact)
    if read:
        return f"{bot_name} read {read} while writing this skill."
    return f"Kairos can’t tell whether {bot_name} read something from outside while writing this skill."


def _refused(data, bot_id, skill_name):
    return data["refused"].get(bot_id, {}).get(skill_name, [])


def _refuse(data, bot_id, skill_name, hashes):
    kept = data["refused"].setdefault(bot_id, {}).setdefault(skill_name, [])
    kept.extend(sha for sha in dict.fromkeys(hashes) if sha not in kept)
    del kept[:-MAX_REFUSED]


def _forgive(data, bot_id, skill_name, sha):
    mine = data["refused"].get(bot_id, {})
    if sha in mine.get(skill_name, []):
        mine[skill_name].remove(sha)


# -- the bot's side -------------------------------------------------------------------------------------------

def _gate(bot_id, skill_name, thread_id):
    """The one gate's answer when no tool call carried this (the reviewer, a learned skill just switched on)."""
    from core import bot_policy, permissions
    arguments = {"name": skill_name}
    surface = f"chat:{thread_id}" if thread_id else f"agent:{bot_id}"
    denied = permissions.ceiling_denial(surface, TOOL, arguments, bot_id, None, True)
    if denied is not None:
        return "deny"
    return bot_policy.authorize_operation(bot_id=bot_id, tool=TOOL, arguments=arguments, surface=surface,
                                          session_id=thread_id).action


def offer(bot_id, skill_name, *, actor, thread_id=None) -> dict:
    """A bot wants every bot to have its skill. Returns {"status": "published" | "pending" | "already", "message"}.
    `actor`: "model" when its own tool call brought it here (already gated), else "reviewer"."""
    ident(bot_id), name(skill_name)
    if not may_offer(bot_id):
        raise SkillError("Sharing is off for this bot.", 403)
    with LOCK:
        value = _private(bot_id, skill_name)
        if value is None:
            raise SkillError("Only a reviewed, switched-on skill can be shared.", 409)
        data = _synced()
        if value["sha256"] in _refused(data, bot_id, skill_name):
            raise SkillError("The person does not want this version shared. Do not ask again unless the skill changes.", 409)
        current = _library(skill_name)
        if current and current.get("shared_by") != bot_id:
            raise SkillError("The library already has another skill with this name.", 409)
        if current and not current["enabled"]:
            raise SkillError("The person switched this skill off in the library.", 409)
        if current and current["every_bot"] and current["sha256"] == value["sha256"]:
            return {"status": "already", "message": "Every bot already has this version."}
        answer = "allow" if actor == "model" else _gate(bot_id, skill_name, thread_id)
        if answer == "deny":
            raise SkillError("This bot may not share skills.", 403)
        if answer == "allow" and _stored(bot_id) != "ask" and _full(bot_id, thread_id) and origin.clean(fact_of(value)):
            _publish(data, bot_id, value, by="bot", thread_id=thread_id)
            _settle(bot_id, skill_name, "approved")
            return {"status": "published", "message": "Shared with every bot. The person can undo it."}
        request = _ask(bot_id, value, actor, thread_id)
    return {"status": "pending", "request": request,
            "message": "The person is asked in their Inbox. Do not ask them about it here, and do not wait for the answer."}


def after_apply(bot_id, card, *, thread_id=None) -> None:
    """A skill the bot learned was just switched on. Quiet: anything that forbids sharing it only means it is not shared."""
    if not enabled() or card.get("actor") not in ("model", "reviewer"):
        return
    try:
        offer(bot_id, card["name"], actor="reviewer", thread_id=thread_id)
    except SkillError:
        pass


def _ask(bot_id, value, actor, thread_id):
    path = sharing._pending_path()
    data = read_json(path, {"shares": []})
    row = next((r for r in data["shares"] if r["status"] == "pending" and r["bot_id"] == bot_id and r["name"] == value["name"]), None)
    if row is None:
        row = {"id": uuid.uuid4().hex, "bot_id": bot_id, "name": value["name"], "sha256": value["sha256"], "audience": sharing.EVERY,
               "note": "", "expected_revision": ABSENT, "status": "pending", "created_at": time.time(), "actor": actor,
               "thread_id": thread_id, "description": value["description"], "outside": fact_of(value)}
        data["shares"].append(row)
        del data["shares"][:-200]
        write_json(path, data)
    # A newer version of a skill already asked about keeps its one line, which then says it changed (`_state`).
    return row["id"]


def _publish(data, bot_id, value, *, by, thread_id=None):
    """Give every bot this version and write down how to take it back."""
    skill_name, now = value["name"], time.time()
    record = data["skills"].get(skill_name)
    before = _library(skill_name)
    revision = before["storage_revision"] if before else ABSENT
    if before and before["sha256"] == value["sha256"] and not before["effective_enabled"]:
        library.set_enabled(skill_name, True, expected_revision=revision, reviewed_sha256=value["sha256"])
    sharing._publish(bot_id, value, [], "", revision, every=True)
    if not (record and record["state"] == SHARED and record["bot_id"] == bot_id):
        # A copy only some bots were given by hand goes back to what they had when the sharing stops.
        kept = before["storage_revision"] if before and before["effective_enabled"] and before["assigned_bots"] else None
        record = {"bot_id": bot_id, "shared_at": now, "by": by, "before": kept, "versions": []}
    record.update(state=SHARED, stopped_at=None)
    record["versions"].append({"sha256": value["sha256"], "revision": library.get(skill_name)["storage_revision"], "at": now, "by": by})
    del record["versions"][:-MAX_VERSIONS]
    data["skills"][skill_name] = record
    _forgive(data, bot_id, skill_name, value["sha256"])
    if by == "bot":
        data["events"].append({"id": uuid.uuid4().hex, "at": now, "bot_id": bot_id, "name": skill_name, "sha256": value["sha256"],
                               "thread_id": thread_id, "update": len(record["versions"]) > 1, "undone_at": None})
    else:
        for event in _events(data, bot_id, skill_name):
            if event["sha256"] == value["sha256"]:
                event["undone_at"] = None
    try:
        _save(data)
    except Exception:
        library.set_every(skill_name, False)   # never shared without the record that can undo it
        raise


def _events(data, bot_id, skill_name):
    return [e for e in data["events"] if e["bot_id"] == bot_id and e["name"] == skill_name]


def _synced():
    """The records, corrected by what the person did in the library itself."""
    data = _read()
    if not any(r["state"] == SHARED for r in data["skills"].values()):
        return data
    index, every = library._index()["skills"], set(library.assignments()["every"])
    changed = False
    for skill_name, record in data["skills"].items():
        if record["state"] != SHARED:
            continue
        entry = index.get(skill_name)
        live = entry is not None and not entry["retired"] and entry["enabled"] and skill_name in every
        if live and entry["sha256"] == record["versions"][-1]["sha256"]:
            continue
        changed = True
        if live:   # the person put another text in the library under this name: it is no longer this bot's share
            record.update(state=STOPPED, stopped_at=time.time(), replaced=True)
        else:
            _stopped(data, skill_name, record)
    if changed:
        _save(data)
    return data


def _stopped(data, skill_name, record):
    now = time.time()
    record.update(state=STOPPED, stopped_at=now)
    _refuse(data, record["bot_id"], skill_name, [v["sha256"] for v in record["versions"]])
    for event in _events(data, record["bot_id"], skill_name):
        if event["at"] >= record["shared_at"] and not event["undone_at"]:
            event["undone_at"] = now


# -- the person's side ----------------------------------------------------------------------------------------

def _mine(data, bot_id, skill_name):
    record = data["skills"].get(name(skill_name))
    return record if record and record["bot_id"] == bot_id else None


def stop(bot_id, skill_name) -> dict:
    """Undo, or Stop sharing: only the bot that wrote it keeps it, for as long as it is shared. Repeating it is harmless."""
    with LOCK:
        data = _synced()
        record = _mine(data, bot_id, skill_name)
        if record is None:
            raise SkillError("This skill is not shared.", 404)
        if record["state"] == SHARED:
            library.set_every(skill_name, False)
            if record.get("before") and library.get(skill_name)["assigned_bots"]:
                _restore(skill_name, record["before"], bot_id)
            _stopped(data, skill_name, record)
            _save(data)
            _settle(bot_id, skill_name, "denied", of="approved")
    return card(bot_id, skill_name)


def _archived(skill_name, revision):
    path = library._archive_path(skill_name, revision)
    return read_json(path, {}) if path.exists() else None


def _restore(skill_name, revision, bot_id):
    kept, current = _archived(skill_name, revision), library.get(skill_name)
    if kept is None or kept["sha256"] == current["sha256"]:
        return
    library.publish(skill_name, kept["skill_md"], references=kept["references"], tags=kept["tags"], source=kept["source"],
                    origin=kept.get("origin", "shared"), expected_revision=current["storage_revision"], reviewed=True,
                    shared_by=kept.get("shared_by"))


def share(bot_id, skill_name, *, sha256=None) -> dict:
    """The person shares it: Share again on the card, or Share in the bot's Skills. `sha256`: the text they were shown."""
    with LOCK:
        value = _private(bot_id, name(skill_name))
        if value is None:
            raise SkillError("Only a reviewed, switched-on skill can be shared.", 409)
        if sha256 and sha256 != value["sha256"]:
            raise SkillError("The skill changed. Read the new version first.", 409)
        data = _synced()
        current = _library(skill_name)
        if not (current and current["every_bot"] and current["sha256"] == value["sha256"] and _mine(data, bot_id, skill_name)
                and data["skills"][skill_name]["state"] == SHARED):
            _publish(data, bot_id, value, by="person")
        _settle(bot_id, skill_name, "approved")
    return card(bot_id, skill_name)


def _older(skill_name, record):
    """The version every bot had before this one, only while its text is really kept."""
    versions = record["versions"]
    if record["state"] != SHARED or len(versions) < 2 or versions[-1].get("back"):
        return None
    older = next((v for v in reversed(versions[:-1]) if v["sha256"] != versions[-1]["sha256"]), None)
    return older if older and _archived(skill_name, older["revision"]) else None


def use_old(bot_id, skill_name) -> dict:
    """Every bot goes back to the earlier shared version. The bot that wrote the newer one keeps it for itself."""
    with LOCK:
        data = _synced()
        record = _mine(data, bot_id, skill_name)
        older = _older(skill_name, record) if record else None
        if older is None:
            raise SkillError("The earlier version is no longer kept.", 409)
        left = record["versions"][-1]["sha256"]
        _restore(skill_name, older["revision"], bot_id)
        now = time.time()
        record["versions"].append({"sha256": older["sha256"], "revision": library.get(skill_name)["storage_revision"], "at": now,
                                   "by": "person", "back": True})
        _refuse(data, bot_id, skill_name, [left])
        _save(data)
    return card(bot_id, skill_name)


# -- what the side card shows ---------------------------------------------------------------------------------

_TITLES = {"when to use": "When to use it", "when to use it": "When to use it", "procedure": "Steps", "steps": "Steps",
           "pitfalls": "Watch out for", "watch out for": "Watch out for", "verification": "How it checks the result"}


def sections(skill_md, references=None) -> list:
    """The whole skill in parts a person can read: every line of it is in one of them. [{title, steps: [..]} | {title, text}]"""
    body = re.sub(r"\A---\r?\n.*?\r?\n---\r?\n", "", skill_md or "", count=1, flags=re.DOTALL)
    parts, title, lines, fenced = [], "", [], False

    def close():
        text = "\n".join(lines).strip()
        if text or title:
            rows = [r for r in text.splitlines() if r.strip()]
            numbered = [re.match(r"\d{1,3}[.)]\s+(\S.*)", r) for r in rows]
            if rows and all(numbered):
                parts.append({"title": title, "steps": [m.group(1).strip() for m in numbered]})
            else:
                parts.append({"title": title, "text": text})
    for line in body.splitlines():
        if line.lstrip().startswith("```"):
            fenced = not fenced
        heading = None if fenced else re.match(r"#{1,6}\s+(.*?)\s*#*\s*\Z", line)
        if heading:
            close()
            title, lines = _TITLES.get(heading.group(1).lower(), heading.group(1)), []
        else:
            lines.append(line)
    close()
    for path, text in sorted((references or {}).items()):
        parts.append({"title": path.removeprefix("references/"), "text": text.strip()})
    return parts


def _holders(bot_id, skill_name):
    """(bots that have the shared copy, bots that keep their own of that name), the author in neither."""
    have, own = [], []
    for bot in _bots():
        if bot["id"] == bot_id:
            continue
        who = {"id": bot["id"], "name": str(bot.get("name") or "")[:100]}
        (own if any(s["name"] == skill_name for s in bot_skills.list_private(bot["id"])) else have).append(who)
    return have, own


def card(bot_id, skill_name) -> dict:
    """One skill's side card. `state`: shared, stopped, or private (never shared)."""
    ident(bot_id)
    with LOCK:
        data = _synced()
        record = _mine(data, bot_id, skill_name)
        mine = _private(bot_id, skill_name)
        current = _library(skill_name)
        shared = bool(record and record["state"] == SHARED)
        value = current if shared else mine
        if value is None:
            raise SkillError(f"{_bot_name(bot_id)} no longer has this skill.", 404)
        have, own = _holders(bot_id, skill_name)
        out = {"bot": {"id": bot_id, "name": _bot_name(bot_id)}, "name": skill_name, "description": value["description"],
               "state": record["state"] if record else "private", "sha256": value["sha256"], "sections": sections(value["skill_md"], value["references"]),
               "skill_md": value["skill_md"], "shared_at": None, "shared_by": None, "updated_at": None, "stopped_at": None,
               "who": [], "own": [], "can_use_old": False, "can_share": mine is not None, "sharing_off": not may_offer(bot_id),
               "outside": outside_line(_bot_name(bot_id), fact_of(mine)) if mine else ""}
        if record:
            versions = record["versions"]
            out.update(shared_at=record["shared_at"], shared_by=record["by"], stopped_at=record["stopped_at"],
                       updated_at=versions[-1]["at"] if len(versions) > 1 else None, went_back=bool(versions[-1].get("back")))
        if shared:
            out.update(who=have, own=own, can_use_old=_older(skill_name, record) is not None)
        elif current:   # someone may still hold a copy the person gave them by hand
            out["who"] = [b for b in have if b["id"] in current["assigned_bots"]]
        out["wont_share_again"] = bool(mine and mine["sha256"] in _refused(data, bot_id, skill_name))
        return out


def list_shares(bot_id) -> dict:
    """This bot's shared and stopped skills, newest change first (a bot's page on the phone)."""
    with LOCK:
        data = _synced()
        rows = []
        for skill_name, record in data["skills"].items():
            if record["bot_id"] == bot_id:
                last = record["versions"][-1]["at"]
                rows.append({"name": skill_name, "state": record["state"], "shared_at": record["shared_at"], "shared_by": record["by"],
                             "at": max(last, record["stopped_at"] or 0)})
    return {"shares": sorted(rows, key=lambda r: r["at"], reverse=True)}


# -- the activity line ----------------------------------------------------------------------------------------

def activity(bot_id, now=None) -> list:
    """This bot's own shares of the last 30 days, as Bots > Inbox > Activity entries."""
    if not enabled():
        return []
    since = (time.time() if now is None else now) - KEEP_DAYS * 86400
    with LOCK:
        data = _synced()
        rows = [e for e in data["events"] if e["bot_id"] == bot_id and e["at"] >= since]
    who, out = _bot_name(bot_id), []
    for event in rows:
        record = data["skills"].get(event["name"]) or {}
        live = record.get("bot_id") == bot_id and record.get("state") == SHARED
        newest = live and record["versions"][-1]["sha256"] == event["sha256"]
        state = "undone" if event["undone_at"] else "shared" if newest else "replaced"
        out.append({"id": "skill-share:" + event["id"], "at": event["at"], "source": "kairos-runtime", "kind": "skill-share",
                    "data": {"type": "skill-share", "detail": f"Skill · {who}’s own idea",
                             "label": f"Shared {'a new version of ' if event['update'] else ''}/{event['name']} with every bot"},
                    "target": {"tab": "botsShell", "agentId": bot_id, **({"sessionId": event["thread_id"]} if _thread(bot_id, event["thread_id"]) else {})},
                    "share": {"bot_id": bot_id, "name": event["name"], "state": state, "undo": state == "shared", "undone_at": event["undone_at"]}})
    return out


def _thread(bot_id, thread_id):
    from core.session_manager import session_manager
    session = session_manager.get_session(thread_id) if thread_id else None
    return bool(session) and session.get("agent_id") == bot_id


# -- the Inbox line -------------------------------------------------------------------------------------------

def _settle(bot_id, skill_name, status, of="pending"):
    """Close this skill's Inbox line when it was answered somewhere else (its Skills page, the bot reaching Full)."""
    path = sharing._pending_path()
    data = read_json(path, {"shares": []})
    rows = [r for r in data["shares"] if r["status"] == of and r["bot_id"] == bot_id and r["name"] == skill_name]
    who = _have_names(bot_id, skill_name) if rows and status == "approved" else []
    for row in rows:
        row.update(status=status, answered_at=time.time(), answered_on="computer", who=who)
    if rows:
        write_json(path, data)


def _have_names(bot_id, skill_name):
    """Kept with the answer, so reading the Inbox never opens every bot's skills."""
    return [b["name"] for b in _holders(bot_id, skill_name)[0]]


def _state(row, value):
    if row["status"] != "pending":
        return {"approved": "shared", "denied": "not-shared"}.get(row["status"], "closed")
    if value is None:
        return "gone"
    return "changed" if value["sha256"] != row["sha256"] else "ask"


ACTIONS = {"ask": ["read", "deny", "share"], "changed": ["read", "deny"], "gone": ["dismiss"], "shared": ["undo"], "not-shared": ["undo"]}


def inbox_rows(user, now=None) -> list:
    """The requests as ordinary Inbox rows. An answered one stays under Done for 30 days."""
    if not enabled():
        return []
    from core import bot_attention_store as store
    from services import bot_attention
    now = time.time() if now is None else now
    out, records = [], _read()
    for row in read_json(sharing._pending_path(), {"shares": []})["shares"]:
        bot = _bot(row["bot_id"])
        if not bot or owner_of(row["bot_id"]) != user:
            continue
        waiting = row["status"] == "pending"
        if waiting and not may_offer(row["bot_id"]) or not waiting and (row.get("answered_at") or 0) < now - KEEP_DAYS * 86400:
            continue
        value = _private(row["bot_id"], row["name"]) if waiting else None
        state, who = _state(row, value), _bot_name(row["bot_id"])
        shown = value or {}
        fact = fact_of(value) if value else row.get("outside")
        line = {"ask": outside_line(who, fact) or shown.get("description") or row.get("description") or "",
                "changed": f"{who} changed it. Read the new version first", "gone": f"{who} no longer has this skill",
                "shared": f"{_names(row.get('who') or [])} have it", "not-shared": f"{who} won’t ask again about this version",
                "closed": ""}[state]
        source = {"title": f"Share /{row['name']} with every bot?", "body": line, "created_at": row["created_at"]}
        made = bot_attention._row(user, "skill:" + row["id"], "skill", source, bot, actions=ACTIONS.get(state, []), open=waiting, sessions={})
        actions = list(ACTIONS.get(state, []))
        if state == "shared":
            record = _mine(records, row["bot_id"], row["name"])
            if not record or record["state"] != SHARED:
                actions = []
        made.update(actions=actions, target={"tab": "botsShell", "agentId": row["bot_id"]},
                    revision=store.stable_id(row["id"], row["status"], state, row["sha256"], shown.get("sha256")),
                    _outcome={"shared": "Shared", "not-shared": "Not shared", "closed": "Dismissed"}.get(state),
                    skill={"request": row["id"], "bot_id": row["bot_id"], "name": row["name"], "state": state, "sha256": shown.get("sha256"),
                           "description": shown.get("description") or row.get("description") or "", "outside": bool(value) and not origin.clean(fact),
                           "changed_at": shown.get("imported_at") if state == "changed" else None, "answered_at": row.get("answered_at"),
                           "answered_on": row.get("answered_on")})
        out.append(made)
    return out


def _names(names) -> str:
    names = [*names, "every new bot"]
    return names[0].capitalize() if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]


def _request(request_id):
    data = read_json(sharing._pending_path(), {"shares": []})
    row = next((r for r in data["shares"] if r["id"] == ident(request_id)), None)
    if row is None:
        raise SkillError("Share request not found.", 404)
    return data, row


def answer(request_id, action, *, on="computer") -> dict:
    """The person answers a request. Nothing about the request changes when the share itself fails."""
    with LOCK:
        data, row = _request(request_id)
        value = _private(row["bot_id"], row["name"])
        state = _state(row, value)
        if action not in ACTIONS.get(state, []):
            raise SkillError("The skill changed. Read the new version first." if state == "changed" and action == "share"
                             else f"{_bot_name(row['bot_id'])} no longer has this skill." if state == "gone"
                             else "This was already answered.", 409)
        if action == "read":
            if state == "changed":   # what they are shown now is what they answer about
                row.update(sha256=value["sha256"], description=value["description"], outside=fact_of(value))
                write_json(sharing._pending_path(), data)
            return card(row["bot_id"], row["name"])
        if action == "undo" and state == "shared":
            stop(row["bot_id"], row["name"])
            return {"state": "not-shared"}
        if action == "share":
            other = _library(row["name"])
            if other and other.get("shared_by") != row["bot_id"]:
                raise SkillError("The library already has another skill with this name.", 409)
            _publish(_synced(), row["bot_id"], value, by="person")
            status, row["who"] = "approved", _have_names(row["bot_id"], row["name"])
        else:
            shares = _synced()
            if action == "deny":
                _refuse(shares, row["bot_id"], row["name"], [row["sha256"], value["sha256"]])
            elif action == "undo":
                _forgive(shares, row["bot_id"], row["name"], row["sha256"])
            _save(shares)
            status = {"deny": "denied", "undo": "pending", "dismiss": "closed"}[action]
        row.update(status=status, answered_at=None if status == "pending" else time.time(),
                   answered_on=None if status == "pending" else on)
        write_json(sharing._pending_path(), data)
        return {"state": _state(row, value)}
