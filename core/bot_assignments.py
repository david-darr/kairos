"""Durable admission, lifecycle and recovery for card-backed delegated work.

No provider is started here. Cards remain the execution vehicle. Mutations and
their replay events share one SQLite transaction; callbacks run after commit.
"""
import hashlib
import json
import logging
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Optional

from core import accounts

PATH: Optional[str] = None  # a test can point it at its own file
# "escalated" ends an assignment the delegator could not accept after its revision rounds: the person decides.
# "reviewing" (the delegator checks a result) and "revising" (sent back with notes) are live states.
TERMINAL = frozenset(("completed", "failed", "cancelled", "escalated"))
STATUSES = TERMINAL | {"queued", "running", "needs_input", "waiting", "resume", "reviewing", "revising"}
MAX_REVISIONS = 2
OUTCOMES = {"done", "partial", "needs_input", "stalled", "interrupted", "budget", "provider_error", "denied",
            "expired", "stopped", "refused", "duplicate", "loop"}
_LOCK = threading.RLock()
_SINKS = {}
_LISTENERS = []
logger = logging.getLogger(__name__)


class Refused(ValueError):
    pass


def db_path() -> str:
    return PATH or accounts.path("bot_assignments.sqlite3")


@contextmanager
def _db():
    with _LOCK:
        path = Path(db_path())
        path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(path, timeout=15)
        connection.row_factory = sqlite3.Row
        try:
            connection.executescript("""
                CREATE TABLE IF NOT EXISTS assignments (
                  id TEXT PRIMARY KEY, root_id TEXT NOT NULL, parent_id TEXT,
                  status TEXT NOT NULL, assignee_bot_id TEXT NOT NULL,
                  fingerprint TEXT UNIQUE NOT NULL, payload TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS assignment_root ON assignments(root_id);
                CREATE TABLE IF NOT EXISTS events (
                  seq INTEGER PRIMARY KEY AUTOINCREMENT, assignment_id TEXT NOT NULL,
                  at REAL NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS budgets (
                  root_id TEXT PRIMARY KEY, requests INTEGER NOT NULL DEFAULT 0,
                  executions INTEGER NOT NULL DEFAULT 0, wakes INTEGER NOT NULL DEFAULT 0,
                  progress_at REAL NOT NULL);
                CREATE TABLE IF NOT EXISTS ceilings (
                  root_id TEXT PRIMARY KEY, input_tokens INTEGER NOT NULL, set_at REAL NOT NULL);
                CREATE TABLE IF NOT EXISTS reservations (
                  id TEXT PRIMARY KEY, root_id TEXT NOT NULL, assignment_id TEXT NOT NULL, tokens INTEGER NOT NULL,
                  estimate INTEGER NOT NULL DEFAULT 1, state TEXT NOT NULL, created_at REAL NOT NULL,
                  expires_at REAL NOT NULL, actual INTEGER);
                CREATE INDEX IF NOT EXISTS reservation_root ON reservations(root_id, state);
                CREATE TABLE IF NOT EXISTS overrides (
                  assignment_id TEXT NOT NULL, step INTEGER NOT NULL, revision INTEGER NOT NULL,
                  approved_at REAL NOT NULL, expires_at REAL NOT NULL, used_at REAL,
                  PRIMARY KEY (assignment_id, step));
            """)
            connection.execute("BEGIN IMMEDIATE")
            yield connection
            connection.commit()
        except BaseException:
            connection.rollback()
            raise
        finally:
            connection.close()


def _get(db, aid):
    row = db.execute("SELECT payload FROM assignments WHERE id=?", (aid,)).fetchone()
    return json.loads(row[0]) if row else None


def _rows(db, root_id=None):
    rows = db.execute("SELECT payload FROM assignments" + (" WHERE root_id=?" if root_id else ""),
                      (root_id,) if root_id else ()).fetchall()
    return [json.loads(row[0]) for row in rows]


def _put(db, node, kind, now):
    node["updated_at"] = now
    db.execute("INSERT INTO assignments VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET "
               "status=excluded.status,payload=excluded.payload", (node["id"], node["root_id"], node["parent_id"],
               node["status"], node["assignee_bot_id"], node["fingerprint"], json.dumps(node)))
    db.execute("INSERT INTO events(assignment_id,at,kind,detail) VALUES(?,?,?,?)",
               (node["id"], now, kind, json.dumps(node)))


def on_change(fn):
    if fn not in _LISTENERS:
        _LISTENERS.append(fn)
    return lambda: _LISTENERS.remove(fn) if fn in _LISTENERS else None


def register_sink(kind, fn):
    _SINKS[kind] = fn
    return lambda: _SINKS.pop(kind, None)


def _changed(node):
    for fn in tuple(_LISTENERS):
        try:
            fn(dict(node))
        except Exception:
            logger.exception("assignment observer failed")


def get(aid):
    with _db() as db:
        return _get(db, aid)


def tree(root_id=None, *, bot_id=None, status=None):
    with _db() as db:
        rows = _rows(db, root_id)
    return sorted((n for n in rows if (not bot_id or n["assignee_bot_id"] == bot_id or
                  n["requester"].get("bot_id") == bot_id) and (not status or n["status"] == status)),
                  key=lambda n: (n["created_at"], n["id"]))


def events(aid):
    with _db() as db:
        return [{"at": r[0], "kind": r[1], "detail": json.loads(r[2])} for r in db.execute(
            "SELECT at,kind,detail FROM events WHERE assignment_id=? ORDER BY seq", (aid,))]


def _text(value, maximum, label, required=False):
    if not isinstance(value, str) or len(value) > maximum or (required and not value.strip()):
        raise Refused(f"{label} must be {'1' if required else '0'} to {maximum} characters.")
    return value.strip()


def admit(requester, assignee_bot_id, brief, *, parent_id=None, origin="person", destination="work_thread",
          mode="work", reply="resume", done_when="", reason="", title="", rework=False,
          room_lane=False, now=None, approved=False, request_id=None):
    from services import bot_peers
    now = time.time() if now is None else now
    brief = _text(brief, 12000, "Brief", True)
    done_when, reason, title = (_text(done_when, 1000, "Done when"), _text(reason, 200, "Reason"), _text(title, 80, "Title"))
    requester = dict(requester)
    requester.setdefault("bot_id", requester.get("agent_id"))
    if requester.get("kind") not in ("chat", "bot", "room") or not requester.get("run_id"):
        raise Refused("Start this from a run or conversation.")
    if origin not in ("person", "routine", "room", "outside") or destination not in (
            "work_thread", "standing_thread", "room_thread") or mode not in ("work", "consult", "notify") or reply not in ("resume", "none"):
        raise Refused("Invalid assignment options.")
    if mode == "consult" and reply == "none":
        raise Refused("A consult needs a reply.")
    if mode == "notify":
        reply = "none"
    target = bot_peers._bot(assignee_bot_id)
    if target.get("hidden"):
        raise Refused("The assignee is unavailable.")
    source = requester.get("bot_id")
    if source == assignee_bot_id:
        raise Refused("This would create a bot delegation cycle.")
    if source:
        bot_peers.authorize(source, assignee_bot_id, approved=approved, session_id=requester.get("session_id"))
    fingerprint = hashlib.sha256(json.dumps([requester, parent_id, assignee_bot_id, brief, mode,
        rework, request_id], sort_keys=True).encode()).hexdigest()
    with _db() as db:
        existing = db.execute("SELECT payload FROM assignments WHERE fingerprint=?", (fingerprint,)).fetchone()
        if existing:
            return json.loads(existing[0])
        parent = _get(db, parent_id) if parent_id else None
        if parent_id and not parent:
            raise Refused("Parent assignment not found.")
        if parent and (parent["assignee_bot_id"] != source or parent["status"] in TERMINAL):
            raise Refused("This bot cannot delegate from that assignment.")
        depth = parent["depth"] + 1 if parent else 1
        if depth > 4:
            raise Refused("A delegation chain may have at most 4 hops.")
        ancestor, path = parent, []
        while ancestor:
            path.insert(0, ancestor["assignee_bot_id"])
            if assignee_bot_id in (ancestor["assignee_bot_id"], ancestor["requester"].get("bot_id")):
                raise Refused(_cycle(ancestor, path, assignee_bot_id))
            ancestor = _get(db, ancestor["parent_id"]) if ancestor["parent_id"] else None
        if source == assignee_bot_id:
            raise Refused("This would create a bot delegation cycle.")
        rows = _rows(db)
        siblings = [n for n in rows if n["parent_id"] == parent_id and n["requester"].get("session_id") == requester.get("session_id")
                    and n["requester"].get("bot_id") == source and n["assignee_bot_id"] == assignee_bot_id
                    and n["brief"] == brief and n["mode"] == mode]
        if siblings and not (rework and all(n["status"] in TERMINAL for n in siblings)):
            raise Refused("Duplicate assignment. Use rework after it finishes.")
        if sum(n["requester"].get("run_id") == requester["run_id"] and n["requester"].get("bot_id") == source for n in rows) >= 5:
            raise Refused("At most 5 assignments per turn.")
        aid = uuid.uuid4().hex[:16]
        root_id = parent["root_id"] if parent else aid
        db.execute("INSERT OR IGNORE INTO budgets(root_id,progress_at) VALUES(?,?)", (root_id, now))
        budget = db.execute("SELECT * FROM budgets WHERE root_id=?", (root_id,)).fetchone()
        if budget["requests"] >= 64 or budget["executions"] >= 96:
            raise Refused("The assignment tree reached its budget.")
        db.execute("UPDATE budgets SET requests=requests+1 WHERE root_id=?", (root_id,))
        node = dict(id=aid, root_id=root_id, parent_id=parent_id, depth=depth, origin=origin, requester=requester,
                    assignee_bot_id=assignee_bot_id, destination=destination, mode=mode, reply=reply, brief=brief,
                    done_when=done_when, reason=reason, title=title, card_id=None, work_session_id=None,
                    room_lane=bool(room_lane), status="queued", outcome=None, level_source="own", executions=0,
                    restarts=0, restart_marker=None, result="", evidence={}, rework=bool(rework), question=None,
                    answer=None, batch_key=requester["run_id"], created_at=now, updated_at=now,
                    fingerprint=fingerprint, reported=False, stale_continuations=0, identical_errors=0,
                    review={"rounds": 0, "state": None, "notes": [], "failures": 0})
        _put(db, node, "admitted", now)
    _changed(node)
    return node


def _cycle(ancestor, path, assignee):
    """The refusal for a cycle. With dispatch_checks on it names the edges it would close (Bots §2: "decline cycles
    with the conflicting edges visible"); off, the 2.3 text."""
    from core import host_features
    if not host_features.enabled("dispatch_checks"):
        return "This would create a bot delegation cycle."
    from services import bot_team_dispatch
    chain = [ancestor["requester"].get("bot_id")] if ancestor["requester"].get("bot_id") else []
    chain += path + [assignee]
    return "This would create a bot delegation cycle: " + bot_team_dispatch.cycle_text(chain) + "."


def update(aid, *, now=None, **fields):
    allowed = {"card_id", "work_session_id", "status", "outcome", "question", "answer", "result", "evidence",
               "level_source", "level", "run_id", "restart_marker", "reported", "review", "restarts", "stale_continuations", "identical_errors", "last_error", "progress_marker", "paused",
               "generation", "declined", "partial", "blocker", "due_at"}
    if set(fields) - allowed or ("status" in fields and fields["status"] not in STATUSES):
        raise ValueError("Invalid assignment update")
    now = time.time() if now is None else now
    with _db() as db:
        node = _get(db, aid)
        if not node:
            raise KeyError(aid)
        if node["status"] in TERMINAL and fields.get("status", node["status"]) != node["status"]:
            return node
        if fields.get("status") == "running" and node["status"] != "running":
            budget = db.execute("SELECT executions FROM budgets WHERE root_id=?", (node["root_id"],)).fetchone()[0]
            if budget >= 96:
                fields.update(status="failed", outcome="budget")
            else:
                db.execute("UPDATE budgets SET executions=executions+1 WHERE root_id=?", (node["root_id"],))
                node["executions"] += 1
        if fields.get("status") in TERMINAL and fields.get("outcome") not in OUTCOMES:
            raise ValueError("A terminal assignment needs an outcome")
        if all(node.get(k) == v for k, v in fields.items()):
            return node
        node.update(fields)
        _put(db, node, "changed", now)
    _changed(node)
    return node


def reassign(aid, to_bot_id, *, now=None):
    """The person moves work that is not over to another bot, in place (services/bot_room_review.py checks who may take
    it). The move is kept on the assignment and in its events."""
    now = time.time() if now is None else now
    with _db() as db:
        node = _get(db, aid)
        if not node:
            raise KeyError(aid)
        if node["status"] in TERMINAL:
            raise Refused("This work is already over.")
        node["reassigned"] = (node.get("reassigned") or []) + [{"from": node["assignee_bot_id"], "to": to_bot_id,
                                                                  "at": now}]
        node["assignee_bot_id"] = to_bot_id
        db.execute("UPDATE assignments SET assignee_bot_id=? WHERE id=?", (to_bot_id, aid))
        _put(db, node, "reassigned", now)
    _changed(node)
    return node


def progress(aid, marker, *, now=None):
    """Only a new durable artifact/result renews budgets. Activity does not."""
    now = time.time() if now is None else now
    with _db() as db:
        node = _get(db, aid)
        if not node:
            raise KeyError(aid)
        if not marker or marker == node.get("progress_marker"):
            return False
        node["progress_marker"] = marker
        db.execute("UPDATE budgets SET requests=0,executions=0,wakes=0,progress_at=? WHERE root_id=?", (now, node["root_id"]))
        _put(db, node, "progress", now)
    _changed(node)
    return True


def renew(aid, *, now=None):
    """The person decided or answered: the time they took is not the job's, so its clocks start again. Its counts of turns
    and runs stay. For what the person does only: bots that talk to each other do not keep a job alive."""
    now = time.time() if now is None else now
    with _db() as db:
        node = _get(db, aid)
        if not node or node["status"] in TERMINAL:
            return
        node["renewed_at"] = now
        db.execute("UPDATE budgets SET progress_at=? WHERE root_id=?", (now, node["root_id"]))
        _put(db, node, "renewed", now)


def settle(aid, outcome="done", result="", *, evidence=None, now=None):
    node = get(aid)
    if not node:
        raise KeyError(aid)
    if node["status"] in TERMINAL:
        return node
    result = str(result)[:12000]
    if outcome == "done":
        progress(aid, hashlib.sha256(result.encode()).hexdigest() if result else None, now=now)
    return update(aid, status="completed" if outcome in ("done", "partial") else "failed", outcome=outcome,
                  result=result, evidence=evidence or {}, now=now)


def cancel(aid, outcome="stopped", *, whole_tree=False, now=None):
    node = get(aid)
    if not node:
        raise KeyError(aid)
    rows = tree(node["root_id"])
    selected = {aid}
    for row in sorted(rows, key=lambda n: n["depth"]):
        if row["parent_id"] in selected:
            selected.add(row["id"])
    for row in rows:
        if row["status"] not in TERMINAL and (whole_tree or row["id"] in selected):
            update(row["id"], status="cancelled", outcome=outcome, now=now)
    return get(aid)


def stop_room(room_id, *, now=None) -> list[str]:
    """The person stopped the room: its open work ends, with whatever was handed on from it. Finished work that waits for
    the person's review stays. They stopped it themselves, so the room gets no report."""
    ended = []
    for node in tree():
        if node["requester"].get("room_id") != room_id or node["status"] in TERMINAL \
                or (node["status"] == "needs_input" and (node.get("review") or {}).get("state") == "awaiting_person"):
            continue
        cancel(node["id"], "stopped", now=now)
        update(node["id"], reported=True, now=now)
        ended.append(node["id"])
    return ended


def live_edges(limit=12):
    return [{"assignment_id": n["id"], "source": n["requester"].get("bot_id"), "target": n["assignee_bot_id"],
             "reason": n["reason"], "status": n["status"], "room_id": n["requester"].get("room_id")}
            for n in tree() if n["status"] not in TERMINAL][:min(limit, 12)]


def has_work(bot_id):
    """True when the bot ever asked for or received delegated work, finished or not."""
    with _db() as db:
        return any(n["assignee_bot_id"] == bot_id or n["requester"].get("bot_id") == bot_id for n in _rows(db))


def consume_wake(root_id):
    with _db() as db:
        row = db.execute("SELECT wakes FROM budgets WHERE root_id=?", (root_id,)).fetchone()
        if not row or row[0] >= 48:
            return False
        db.execute("UPDATE budgets SET wakes=wakes+1 WHERE root_id=?", (root_id,))
    return True


def refund_wake(root_id):
    """A turn that was refused before it started gives its wake back."""
    with _db() as db:
        db.execute("UPDATE budgets SET wakes=MAX(wakes-1,0) WHERE root_id=?", (root_id,))


def continuation(aid, marker=None, error=None, *, now=None):
    node = get(aid)
    stale = node["stale_continuations"] + 1 if not marker or marker == node.get("progress_marker") else 0
    errors = node["identical_errors"] + 1 if error and error == node.get("last_error") else int(bool(error))
    if marker and not stale:
        progress(aid, marker, now=now)
    update(aid, stale_continuations=stale, identical_errors=errors, last_error=error, now=now)
    if stale >= 2 or errors >= 3:
        return settle(aid, "loop", "Delegated work stopped making progress.", now=now)
    return update(aid, status="queued", now=now)


def evidence(run_id, card_id=None):
    from core import host_features, session_manager_store, work_steps
    timeline = session_manager_store.run_events(run_id) if run_id else []
    if run_id and not timeline and host_features.enabled("rerun_guard"):
        timeline = session_manager_store.live_steps(run_id)     # Kairos was closed while it ran
    tools, files, errors, outward = [], [], [], []
    for event in timeline:
        name, detail = event.get("name") or "", event.get("detail") or ""
        if event.get("kind") == "tool_started":
            tools.append(name)
            if _outward(name, detail):
                outward.append({"tool": name, "detail": _redact(detail)})
            if work_steps.kind_of(name) == "edit" or any(word in name.lower() for word in ("write", "edit", "patch")):
                files.append(_redact(detail))
        if event.get("ok") is False:
            errors.append(_redact(detail))
    proof = {"tools": tools[:200], "files_changed": files[:100], "errors": errors[:100], "outward_actions": outward[:100]}
    if card_id and host_features.enabled("review_evidence_v2"):
        proof.update(version=2, checks=_checks(timeline), artifacts=_artifacts(card_id))
        from services import bot_review_evidence
        proof.update(bot_review_evidence.v3(timeline, card_id))   # review_evidence_v3; nothing while off
    return proof


_CHECK = None


def _checks(timeline):
    """The test, lint or check commands the run ran, each with whether it passed (None while unknown). Run events carry
    no call id, so an outcome is matched to the next finish of the same tool: with two run_shell calls in flight at
    once, a check can show the other command's outcome."""
    import re
    global _CHECK
    _CHECK = _CHECK or re.compile(r"\b(?:pytest|unittest|jest|vitest|mocha|tox|ruff|flake8|eslint|mypy|tsc|"
                                  r"(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:test|lint|check)|cargo\s+(?:test|check|clippy)|"
                                  r"go\s+(?:test|vet)|test_\w+\.py|\w+[-_]checks?\.c?js)\b", re.I)
    found, waiting = [], {}
    for event in timeline:
        name, detail = event.get("name") or "", event.get("detail") or ""
        if event.get("kind") == "tool_started" and name in ("run_shell", "run_code") and _CHECK.search(detail):
            found.append({"tool": name, "command": _redact(detail)[:500], "ok": None})
            waiting.setdefault(name, []).append(found[-1])
        elif event.get("kind") == "tool_finished" and waiting.get(name):
            waiting[name].pop(0)["ok"] = event.get("ok")
    return found[:50]


def _artifacts(card_id):
    """What the card's latest run changed: each file with the blob id it went from and to (git-style sha1), from the
    run's own file checkpoint. Empty when nothing was checkpointed."""
    from core import file_checkpoints
    try:
        events = file_checkpoints.list_events(limit=20, source=f"card:{card_id}")
    except Exception:
        return []
    try:
        from services.task_service import task_service
        last = (task_service.list_runs(card_id) or [{}])[0]
        since = last.get("admitted_at") or last.get("started_at") or 0
    except Exception:
        since = 0
    # Only this run's own checkpoint: an earlier run's changes are not this result's evidence.
    events = [e for e in events if (e.get("created") or 0) >= since]
    if not events:
        return []
    latest = max(events, key=lambda e: e.get("created") or 0)
    # The working folder's own name, not its full path on this computer: the reviewer is another bot.
    return [{"root": Path(root.get("path") or "").name, "path": change.get("path"), "before": change.get("before"),
             "after": change.get("after"), "checkpoint": latest.get("id")}
            for root in latest.get("roots") or [] for change in root.get("changes") or []][:100]


def _redact(text):
    from core.logs import scrub_credentials
    return scrub_credentials(str(text))[:2000]


def _outward(name, detail):
    # Phase 2's tool catalogue only knows read and write, not outward, so the
    # outward test is explicit: git push or commit, and sending or destroying tools.
    import re
    return bool(re.search(r"\bgit\s+(?:[^;&|\n]*\s)?(?:push|commit)\b", detail, re.I) or
                re.search(r"send|publish|payment|pay_invoice|delete|remove|post_to_room", name, re.I))


def reconcile_startup(*, now=None, read_evidence=None):
    read_evidence = read_evidence or (lambda n: evidence(n.get("run_id")))
    rows = tree()
    for node in rows:
        if node["status"] == "needs_input":
            continue
        if node["status"] != "running":
            continue
        proof = read_evidence(node)
        if proof.get("outward_actions"):
            settle(node["id"], "interrupted", "Work was interrupted after an outward action.", evidence=proof, now=now)
        elif any(n["parent_id"] == node["id"] for n in rows):
            update(node["id"], status="waiting", restart_marker="cut", now=now)
        elif node["restarts"]:
            settle(node["id"], "interrupted", "Work was interrupted twice.", evidence=proof, now=now)
        else:
            update(node["id"], status="queued", restarts=1, restart_marker="rerun", now=now)
    return tree()


def tick(*, now=None, parked=None, reachable=None):
    from services import bot_peers
    now = time.time() if now is None else now
    parked = parked or (lambda n: False)
    reachable = reachable or (lambda n: not n["requester"].get("bot_id") or bot_peers.can_reach(n["requester"]["bot_id"], n["assignee_bot_id"]))
    rows = tree()
    with _db() as db:
        budgets = {row["root_id"]: dict(row) for row in db.execute("SELECT * FROM budgets")}
    for node in rows:
        if node["status"] in TERMINAL:
            continue
        aid, age = node["id"], now - node["updated_at"]
        if not reachable(node):
            cancel(aid, "refused", whole_tree=True, now=now)
        elif node["status"] == "queued" and now - (node.get("renewed_at") or node["created_at"]) > 86400 and not parked(node):
            settle(aid, "expired", now=now)
        elif node["status"] == "needs_input" and age > 1800 and not parked(node):
            settle(aid, "expired", now=now)
        elif node["status"] == "running" and age > 1200 and not parked(node):
            settle(aid, "stalled", now=now)
        elif now - budgets[node["root_id"]]["progress_at"] > 14400 and not any(
                parked(n) for n in rows if n["root_id"] == node["root_id"]):
            cancel(aid, "stalled", whole_tree=True, now=now)
    rows = tree()
    for node in rows:
        children = [n for n in rows if n["parent_id"] == node["id"]]
        if node["status"] == "waiting" and children and all(n["status"] in TERMINAL for n in children):
            update(node["id"], status="resume", now=now)
        if node["status"] in TERMINAL and not node["reported"]:
            sink = _SINKS.get(node["requester"]["kind"])
            if sink:
                try:
                    sink(node)  # sink must deduplicate by assignment ID
                    update(node["id"], reported=True, now=now)
                except Exception:
                    logger.exception("assignment report delivery failed")
    with _db() as db:
        for root in {n["root_id"] for n in rows}:
            group = [n for n in rows if n["root_id"] == root]
            if all(n["status"] in TERMINAL and now - n["updated_at"] > 30 * 86400 for n in group):
                db.execute("DELETE FROM events WHERE assignment_id IN (SELECT id FROM assignments WHERE root_id=?)", (root,))
                db.execute("DELETE FROM assignments WHERE root_id=?", (root,))
                db.execute("DELETE FROM budgets WHERE root_id=?", (root,))
    return tree()


# -- input ceilings and reservations (2.4.0, stage 4, Token §5; host feature team_token_reservations) ------------------
#
# Observe only by default. With the feature on, a job's root may carry an input ceiling (tokens, cached input
# included). Before a card of that job starts, its projected input is reserved against what the root has left:
# observed input of the runs so far plus every live reservation. A start that would pass the ceiling is paused, not
# run; nothing running is stopped. A reservation expires (a lost process cannot hold room forever) and is released
# with the run's reported input when the run ends. Estimates are labelled: no hard cap is promised. A single-use
# override lets exactly one more step of one assignment start past the ceiling; a second approval of the same step
# from another device is refused.

RESERVATION_SECONDS = 3600
OVERRIDE_SECONDS = 3600
RESERVATIONS = "team_token_reservations"


class Paused(Refused):
    """A start would pass the job's input ceiling."""


def reservations_on() -> bool:
    from core import host_features
    return host_features.enabled(RESERVATIONS)


def _observed(root_id) -> int:
    """Input tokens the root's runs reported so far, cached input included; unreported runs count as zero here and
    are named by bot_team_work's unknown_token_runs."""
    from services import bot_team_work
    run_ids = []
    for node in tree(root_id):
        run_ids += bot_team_work._run_ids(node.get("card_id"))
    usage = bot_team_work._usage(run_ids)
    return int(usage.get("input_tokens") or 0) + int(usage.get("cache_read_tokens") or 0)


def set_ceiling(root_id, input_tokens, *, now=None):
    """None clears it. Positive whole tokens otherwise."""
    now = time.time() if now is None else now
    with _db() as db:
        if not db.execute("SELECT 1 FROM assignments WHERE root_id=?", (root_id,)).fetchone():
            raise KeyError(root_id)
        if input_tokens is None:
            db.execute("DELETE FROM ceilings WHERE root_id=?", (root_id,))
            return None
        if not isinstance(input_tokens, int) or isinstance(input_tokens, bool) or not 1 <= input_tokens <= 10**10:
            raise Refused("An input ceiling is a whole number of tokens.")
        db.execute("INSERT INTO ceilings VALUES(?,?,?) ON CONFLICT(root_id) DO UPDATE SET input_tokens=excluded.input_tokens,"
                   "set_at=excluded.set_at", (root_id, input_tokens, now))
    return input_tokens


def _live(db, root_id, now):
    return int(db.execute("SELECT COALESCE(SUM(tokens),0) FROM reservations WHERE root_id=? AND state='held' AND expires_at>?",
                          (root_id, now)).fetchone()[0])


def budget_view(root_id, *, now=None, observed=None):
    """The root's ceiling, observed input, live reservations and what is left (None without a ceiling)."""
    now = time.time() if now is None else now
    observed = _observed(root_id) if observed is None else observed
    with _db() as db:
        row = db.execute("SELECT input_tokens FROM ceilings WHERE root_id=?", (root_id,)).fetchone()
        held = _live(db, root_id, now)
    ceiling = row[0] if row else None
    return {"ceiling": ceiling, "observed_input": observed, "reserved": held,
            "left": None if ceiling is None else ceiling - observed - held, "estimate": True}


def ceiling_left(root_id, *, now=None):
    if not reservations_on():
        return None
    return budget_view(root_id, now=now)["left"]


def reserve(aid, projected, *, now=None, observed=None):
    """Reserve `projected` input tokens for the next step of `aid`. Returns the reservation id, or None when the
    feature is off or the root has no ceiling. Raises Paused when it would pass the ceiling and no override covers
    this step. Atomic: two starts of one root cannot both take the last room."""
    if not reservations_on():
        return None
    now = time.time() if now is None else now
    node = get(aid)
    if not node:
        raise KeyError(aid)
    observed = _observed(node["root_id"]) if observed is None else observed
    projected = max(0, int(projected))
    with _db() as db:
        row = db.execute("SELECT input_tokens FROM ceilings WHERE root_id=?", (node["root_id"],)).fetchone()
        if row is None:
            return None
        db.execute("UPDATE reservations SET state='expired' WHERE state='held' AND expires_at<=?", (now,))
        left = row[0] - observed - _live(db, node["root_id"], now)
        if projected > left:
            step = int(node.get("executions") or 0)
            ok = db.execute("UPDATE overrides SET used_at=? WHERE assignment_id=? AND step=? AND used_at IS NULL "
                            "AND expires_at>?", (now, aid, step, now)).rowcount
            if not ok:
                raise Paused(f"Paused before passing this job's input ceiling: about {projected} tokens projected, "
                             f"{max(left, 0)} left (an estimate).")
        rid = uuid.uuid4().hex[:16]
        db.execute("INSERT INTO reservations(id,root_id,assignment_id,tokens,estimate,state,created_at,expires_at) "
                   "VALUES(?,?,?,?,1,'held',?,?)", (rid, node["root_id"], aid, projected, now, now + RESERVATION_SECONDS))
    return rid


def release(reservation_id, actual=None, *, now=None):
    """The step ended: its hold goes; its reported input (if any) is kept for the record. Idempotent."""
    if not reservation_id:
        return False
    with _db() as db:
        return bool(db.execute("UPDATE reservations SET state='released', actual=? WHERE id=? AND state IN ('held','expired')",
                               (None if actual is None else int(actual), reservation_id)).rowcount)


def reservations(root_id):
    with _db() as db:
        return [dict(r) for r in db.execute("SELECT * FROM reservations WHERE root_id=? ORDER BY created_at", (root_id,))]


def approve_override(aid, revision, *, now=None):
    """The person lets the next step of `aid` start past the ceiling once. `revision` is the assignment's review round
    they saw; a stale one, or a second approval of the same step, is refused."""
    now = time.time() if now is None else now
    node = get(aid)
    if not node:
        raise KeyError(aid)
    current = int((node.get("review") or {}).get("rounds") or 0)
    if revision != current:
        raise Refused("This assignment changed since you looked. Reload it first.")
    if node["status"] in TERMINAL:
        raise Refused("This assignment has finished.")
    step = int(node.get("executions") or 0)
    with _db() as db:
        try:
            db.execute("INSERT INTO overrides VALUES(?,?,?,?,?,NULL)", (aid, step, revision, now, now + OVERRIDE_SECONDS))
        except sqlite3.IntegrityError:
            raise Refused("This step was already approved.") from None
    return {"assignment_id": aid, "step": step, "revision": revision, "expires_at": now + OVERRIDE_SECONDS}


def has_override(aid, *, now=None):
    now = time.time() if now is None else now
    node = get(aid)
    if not node:
        return False
    with _db() as db:
        return bool(db.execute("SELECT 1 FROM overrides WHERE assignment_id=? AND step=? AND used_at IS NULL AND expires_at>?",
                               (aid, int(node.get("executions") or 0), now)).fetchone())
