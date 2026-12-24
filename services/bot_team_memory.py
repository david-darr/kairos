"""Revision-checked team facts. Accepted text is always prompt data."""
import copy
import hashlib
import json
import os
import time
import uuid

from fastapi import HTTPException
from core.logs import scrub_credentials
from core.untrusted import wrap_untrusted
from services import bot_departments as teams

KINDS = ("person", "place", "decision", "term")
FIELDS = ("kind", "name", "detail", "aliases", "key", "pinned", "source_quote")
# 2.4.0 Bots §4 (host feature team_memory_rules, off by default): a fact may also name where it came from and when it
# stops being true. Off, these fields are refused as before.
RULE_FIELDS = ("source", "expires_at")


def _rules() -> bool:
    from core import host_features
    return host_features.enabled("team_memory_rules")


def _fields_allowed():
    return FIELDS + RULE_FIELDS if _rules() else FIELDS


def claim_key(entry) -> str:
    """The normalized claim two proposals are the same fact by: kind, name and detail, case and spacing ignored."""
    return "|".join(" ".join(str(entry.get(k) or "").casefold().split()) for k in ("kind", "name", "detail"))


def _subject(entry) -> str:
    return "|".join(" ".join(str(entry.get(k) or "").casefold().split()) for k in ("kind", "name"))


def retrievable(entry, team_id=None, user=None, *, now=None, members=None) -> bool:
    """Whether a fact reaches team retrieval. Off: every accepted fact, as before. On: accepted, not superseded, not
    expired, and, when a bot proposed it, that bot is still on the team (membership checked again at retrieval)."""
    if entry.get("status") != "accepted":
        return False
    if not _rules():
        return True
    now = time.time() if now is None else now
    if entry.get("superseded_by"):
        return False
    if entry.get("expires_at") is not None and entry["expires_at"] <= now:
        return False
    if entry.get("source_bot_id") and team_id is not None:
        if members is None:
            members = {b["id"] for b in teams.members(team_id, user)}
        if entry["source_bot_id"] not in members:
            return False
    return True


def _path(team_id, user=None):
    return teams.directory(team_id, user) / "memory.json"


def _read(team_id, user=None):
    data = teams.load(_path(team_id, user), {"version": 1, "entries": []})
    if (not isinstance(data, dict) or data.get("version") != 1 or not isinstance(data.get("entries"), list) or
            any(not isinstance(e, dict) or not isinstance(e.get("id"), str) or
                e.get("kind") not in KINDS or e.get("status") not in ("proposed", "accepted") or
                not isinstance(e.get("revision"), str) or not isinstance(e.get("history"), list)
                for e in data["entries"])):
        raise HTTPException(503, "Team memory could not be read")
    return data


def _revision(entry):
    return hashlib.sha256(json.dumps({k: v for k, v in entry.items() if k not in ("revision", "history")},
                                    sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def _clean(fields, base=None):
    unknown = set(fields) - set(_fields_allowed())
    if unknown:
        raise HTTPException(400, "Unknown team memory field")
    result = {**(base or {}), **fields}
    if _rules():
        source = result.get("source", "")
        if not isinstance(source, str) or len(source) > 500:
            raise HTTPException(400, "Invalid memory source")
        result["source"] = scrub_credentials(source.strip())
        expires = result.get("expires_at")
        if expires is not None and (isinstance(expires, bool) or not isinstance(expires, (int, float))
                                    or ("expires_at" in fields and expires <= time.time())):
            raise HTTPException(400, "A memory's end must be a time in the future")
    if result.get("kind") not in KINDS:
        raise HTTPException(400, "Choose a memory kind")
    for key, limit, required in (("name", 120, True), ("detail", 600, True), ("key", 240, False),
                                  ("source_quote", 2000, False)):
        value = result.get(key, "")
        if not isinstance(value, str) or len(value) > limit or (required and not value.strip()):
            raise HTTPException(400, f"Invalid memory {key.replace('_', ' ')}")
        result[key] = scrub_credentials(value.strip())
    aliases = result.get("aliases", [])
    if not isinstance(aliases, list) or len(aliases) > 8 or any(not isinstance(a, str) or not 1 <= len(a.strip()) <= 120 for a in aliases):
        raise HTTPException(400, "Use up to 8 short aliases")
    result["aliases"] = list(dict.fromkeys(scrub_credentials(a.strip()) for a in aliases))
    if type(result.get("pinned", False)) is not bool:
        raise HTTPException(400, "Pinned must be true or false")
    result.setdefault("pinned", False)
    return result


def listing(team_id, user=None):
    with teams.LOCK:
        entries = copy.deepcopy(_read(team_id, user)["entries"])
        return {"entries": entries, "max_prompt_bytes": 6000}


def propose(team_id, fields, source_bot_id=None, *, accept=False, user=None):
    with teams.LOCK:
        teams.get(team_id, user)
        if source_bot_id and source_bot_id not in {b["id"] for b in teams.members(team_id, user)}:
            raise HTTPException(403, "Only a team member can propose memory")
        clean = _clean(fields)
        data = _read(team_id, user)
        conflicts = []
        if _rules():
            # The same claim again is the same fact: no second entry. A different claim about the same subject is a
            # conflict, shown with both sources for review; accepting it supersedes the other.
            same = next((e for e in data["entries"] if not e.get("superseded_by") and claim_key(e) == claim_key(clean)), None)
            if same is not None:
                return {**copy.deepcopy(same), "duplicate": True}
            conflicts = [e["id"] for e in data["entries"] if e["status"] == "accepted" and not e.get("superseded_by")
                         and _subject(e) == _subject(clean)]
        if len(data["entries"]) >= 2000:
            raise HTTPException(409, "Team memory is full")
        entry = {**clean, "id": uuid.uuid4().hex, "status": "proposed", "source_bot_id": source_bot_id,
                 "created_at": time.time(), "updated_at": time.time(), "history": []}
        if _rules():
            entry.update(scope="team", conflicts_with=conflicts)
        entry["revision"] = _revision(entry)
        data["entries"].append(entry)
        teams.save(_path(team_id, user), data)
        if accept:
            return action(team_id, entry["id"], "accept", entry["revision"], user=user)
        return copy.deepcopy(entry)


def _entry(data, ident, expected):
    entry = next((e for e in data["entries"] if e["id"] == ident), None)
    if not entry:
        raise HTTPException(404, "Memory entry not found")
    if entry["revision"] != expected:
        raise HTTPException(409, "Team memory changed. Reload it first")
    return entry


def _remember(entry):
    return [{k: copy.deepcopy(v) for k, v in entry.items() if k != "history"}, *entry["history"]][:50]


def edit(team_id, ident, fields, expected_revision, user=None):
    with teams.LOCK:
        data = _read(team_id, user)
        entry = _entry(data, ident, expected_revision)
        after = _clean(fields, entry)
        after.update(history=_remember(entry), updated_at=time.time())
        after["revision"] = _revision(after)
        entry.clear()
        entry.update(after)
        teams.save(_path(team_id, user), data)
        return copy.deepcopy(entry)


def _journal_path(team_id, user=None):
    return teams.directory(team_id, user) / "journal.ndjson"


def _journal(team_id, user=None):
    path = _journal_path(team_id, user)
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
        rows = [json.loads(line) for line in lines if line.strip()]
        if any(not isinstance(r, dict) or "id" not in r for r in rows):
            raise ValueError("invalid journal")
        return rows
    except FileNotFoundError:
        return []
    except (OSError, ValueError, UnicodeError) as error:
        raise HTTPException(503, "Team memory history could not be read") from error


def action(team_id, ident, action, expected_revision, *, user=None, restore_revision=None):
    with teams.LOCK:
        data = _read(team_id, user)
        entry = _entry(data, ident, expected_revision)
        journal = _journal(team_id, user)  # damaged audit state blocks any mutation
        if action in ("delete", "skip"):
            if action == "skip" and entry["status"] != "proposed":
                raise HTTPException(409, "This entry was already accepted")
            data["entries"].remove(entry)
            teams.save(_path(team_id, user), data)
            return {"ok": True}
        before = copy.deepcopy(entry)
        superseded = []
        if action == "accept":
            if entry["status"] != "proposed":
                raise HTTPException(409, "This entry was already accepted")
            entry["status"] = "accepted"
            if _rules():
                # Who approved it is the person signed in (the route's user), never a model argument.
                entry.update(approved_by=user or "person", approved_at=time.time())
                for other in data["entries"]:
                    if other["id"] in (entry.get("conflicts_with") or []) and other["status"] == "accepted" \
                            and not other.get("superseded_by"):
                        other.update(superseded_by=ident, superseded_at=time.time())
                        other["revision"] = _revision(other)
                        superseded.append(other["id"])
        elif action == "restore":
            old = next((h for h in entry["history"] if h["revision"] == restore_revision), None)
            if not old:
                raise HTTPException(404, "Memory version not found")
            entry.update({k: old[k] for k in FIELDS if k in old})
        elif action == "undo":
            receipt = next((j for j in reversed(journal) if j.get("entry_id") == ident and
                            j.get("after_revision") == expected_revision and j.get("kind") == "accept"), None)
            if not receipt:
                raise HTTPException(409, "This memory change can no longer be undone")
            entry.clear()
            entry.update(copy.deepcopy(receipt["before"]))
            for other in data["entries"]:
                # Undoing an accept also gives back the facts it superseded.
                if other["id"] in (receipt.get("superseded") or []) and other.get("superseded_by") == ident:
                    other.pop("superseded_by", None)
                    other.pop("superseded_at", None)
                    other["revision"] = _revision(other)
        else:
            raise HTTPException(400, "Unknown memory action")
        entry.update(history=_remember(before), updated_at=time.time())
        entry["revision"] = _revision(entry)
        receipt = {"id": uuid.uuid4().hex, "entry_id": ident, "kind": action, "before": before,
                   "after_revision": entry["revision"], "at": time.time()}
        if superseded:
            receipt["superseded"] = superseded
        # Write ahead. A torn or unavailable journal never allows an accept.
        path = _journal_path(team_id, user)
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8", newline="\n") as stream:
            stream.write(json.dumps(receipt, ensure_ascii=False) + "\n")
            stream.flush()
            os.fsync(stream.fileno())
        teams.save(_path(team_id, user), data)
        return copy.deepcopy(entry)


def search(team_id, query, user=None):
    if not isinstance(query, str) or len(query) > 500:
        raise HTTPException(400, "Use a short memory search")
    needle = query.casefold()
    members = {b["id"] for b in teams.members(team_id, user)} if _rules() else None
    return [e for e in listing(team_id, user)["entries"] if retrievable(e, team_id, user, members=members) and
            needle in " ".join(str(e.get(k, "")) for k in ("name", "detail", "aliases", "key")).casefold()][:50]


def prompt(team_id):
    members = {b["id"] for b in teams.members(team_id)} if _rules() else None
    accepted = [e for e in listing(team_id)["entries"] if retrievable(e, team_id, members=members)]
    if not accepted:
        return ""
    accepted.sort(key=lambda e: (not e.get("pinned"), -e.get("updated_at", e["created_at"]), e["id"]))
    chosen = []
    def block(rows):
        content = "\n".join(f"{e['kind']}: {e['name']}: {e['detail']}" for e in rows)
        return "Team memory\n" + wrap_untrusted("team memory", f"Loaded {len(rows)} of {len(accepted)}\n{content}\nSearch team memory for other facts.")
    for entry in accepted:
        if len(block(chosen + [entry]).encode("utf-8")) > 6000:
            break
        chosen.append(entry)
    return block(chosen)
