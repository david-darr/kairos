"""After a restore nothing that waited when the backup was made starts or goes out by itself.

A backup is a picture of an earlier day: an email approved then may be long sent, and a step approved then may be done. So
before any store is opened, every account's restored files are settled (core/backup.py `disable_restored_automations`, for the
encrypted backup and the plain ZIP alike):

- an approved email or text waits again, and needs a new yes ("check Sent"); a message to a channel is not sent, and says so;
- an approved step and a job that waited for a model are dropped;
- a bot's turn with a teammate's results, its review of one and a question asked of it are the person's to decide;
- an open alert is not passed on to the backup contact, nor a bot's problem to its chief;
- messages that waited in a line stay where they were written, and start nothing;
- hands-off posting and the schedules of Swarm companies are off.

It works on the files: no service is loaded here, because one would hold the data from before. Tasks, cards, webhooks and app
triggers are settled in core/backup.py itself. A new store that can start or send something by itself is settled here, or
scripts/test_restore_settle.py says so."""
from __future__ import annotations

import json
import os
import sqlite3
import time
import uuid
from contextlib import closing

CHECK_SENT = "Kairos was restored from a backup, so this was not sent. It may have gone out before: check Sent, then schedule it again."
NOT_TOLD = "Kairos was restored from a backup, so the bot that asked was not started with this result. The result stays here."
NOT_REVIEWED = "Kairos was restored from a backup before this was reviewed."
UNSURE = "Kairos was restored from a backup made while this was being sent. Check Sent before you send it again."
NOT_POSTED = "Kairos was restored from a backup, so this was not sent. Check whether it arrived before you try it again."
NOT_ROUTED = "restored"   # an incident's `delivery`: neither the chief nor the person is told of it any more
GIVEN_UP = 3           # one failed turn more than a batch may have (services/agent_handoff.py `_resting`)


def _json(folder: str, *name: str, default):
    path = os.path.join(folder, *name)
    if not os.path.exists(path):
        return path, default
    with open(path, encoding="utf-8-sig") as file:
        value = json.load(file)
    return path, value if isinstance(value, type(default)) else default


def _write(path: str, value) -> None:
    from core.atomic_io import write_json_atomic
    write_json_atomic(path, value)


def _rows(value: list) -> list[dict]:
    return [row for row in value if isinstance(row, dict)]


def _columns(db, table: str) -> set:
    return {row[1] for row in db.execute(f"PRAGMA table_info({table})")}


def _emails(folder: str, found: dict) -> set:
    """Approved scheduled emails and mailings; the ids of the batches that are held now."""
    path, batches = _json(folder, "email_batches.json", default=[])
    held, changed = set(), False
    for batch in _rows(batches):
        if batch.get("status") != "approved":
            continue
        for message in _rows(batch.get("messages") or []):
            if message.get("status") == "sending":
                message.update(status="unsure", note=UNSURE)
                changed = True
            elif message.get("status") == "pending":
                message.update(status="held", note=CHECK_SENT)
                batch["status"], changed = "held", True
                held.add(batch.get("id"))
                found["emails"] += 1
    if changed:
        _write(path, batches)
    return held


def _queue(folder: str, found: dict, held: set) -> None:
    """The morning queue: what was not sent asks again there. A draft nobody had approved yet may be out by now too."""
    path, queue = _json(folder, "send_queue.json", default=[])
    changed = False
    for row in _rows(queue):
        if row.get("status") not in ("queued", "approved") or row.get("batch_id") and row["batch_id"] not in held:
            continue
        if row["status"] == "approved" and row.get("kind"):
            found["texts"] += 1
        for key in ("approved_at", "approved_hash", "approval_id", "batch_id", "result"):
            row.pop(key, None)
        row.update(status="queued", restored=True)
        changed = True
    if changed:
        _write(path, queue)


def _steps(folder: str, found: dict) -> None:
    """Steps the person had approved and no run had used. One that still waits for its yes stays a question."""
    for name, status in (("parked_steps.json", "void"), ("task_parked.json", "cancelled")):
        path, steps = _json(folder, name, default=[])
        approved = [row for row in _rows(steps) if row.get("status") == "approved" and not row.get("used_at")]
        for row in approved:
            row["status"] = status
        if approved:
            found["steps"] += len(approved)
            _write(path, steps)


def _jobs(folder: str, found: dict) -> set:
    """Jobs that waited for one of their bot's models. A chat's message is in its chat, a routine is off, a card is on the board.
    The ids of their Inbox items."""
    path, holds = _json(folder, "bot_model_holds.json", default={})
    waiting = holds.get("holds") if isinstance(holds.get("holds"), dict) else {}
    if not waiting:
        return set()
    items = {row.get("item_id") for row in waiting.values() if isinstance(row, dict) and row.get("item_id")}
    found["jobs"] += len(waiting)
    holds["holds"] = {}
    _write(path, holds)
    return items


def _dismiss(folder: str, items: set) -> None:
    path, inbox = _json(folder, "agents", "inbox.json", default=[])
    gone = [item for item in _rows(inbox) if item.get("id") in items and item.get("status") == "open"]
    for item in gone:
        item["status"] = "dismissed"
    if gone:
        _write(path, inbox)


def _reports(folder: str, found: dict) -> None:
    """A nested chat's report that its parent chat had not read yet: the nested chat still has it."""
    path, family = _json(folder, "chat_family.json", default={})
    if family.get("pending"):
        found["reports"] += len(family["pending"])
        family["pending"] = []
        _write(path, family)


def _messages(folder: str, found: dict) -> None:
    """Messages in line for a bot, in its own chat, an ordinary chat or a room."""
    path = os.path.join(folder, "sessions.db")
    if os.path.exists(path):
        with closing(sqlite3.connect(path)) as db, db:
            if {"id", "session_id", "state"} <= _columns(db, "bot_followups") and "doc" in _columns(db, "sessions"):
                sessions = {row[0] for row in db.execute("SELECT session_id FROM bot_followups WHERE state='pending'")}
                # Kept in the chat's line, where the person presses Resume, as after a turn that was cut off.
                found["messages"] += db.execute("UPDATE bot_followups SET state='interrupted' WHERE state='pending'").rowcount
                for session_id in sessions:
                    db.execute("UPDATE sessions SET doc=json_set(doc,'$.thread.queue_paused',json('true')) "
                               "WHERE id=? AND json_type(doc,'$.thread')='object'", (session_id,))
            if {"status", "last_error", "finished_at"} <= _columns(db, "deliveries"):   # the outbox (core/outbox.py)
                found["deliveries"] += db.execute("UPDATE deliveries SET status='failed', finished_at=?, last_error=? WHERE status='pending'",
                                                  (time.time(), NOT_POSTED)).rowcount
            if "doc" in _columns(db, "sessions"):
                found["messages"] += db.execute("UPDATE sessions SET doc=json_remove(doc,'$.attached_wait') "
                                                "WHERE json_type(doc,'$.attached_wait') IS NOT NULL").rowcount
    path = os.path.join(folder, "bot_rooms.sqlite3")
    if os.path.exists(path):
        with closing(sqlite3.connect(path)) as db, db:
            if "state" in _columns(db, "room_queue"):
                found["messages"] += db.execute("UPDATE room_queue SET state='cancelled' WHERE state='pending'").rowcount


def _handed_on(folder: str, found: dict) -> None:
    """Work a bot gave to another bot: no turn for the bot that asked. Its reviews and questions go to the person."""
    now = time.time()
    path, tasks = _json(folder, "tasks.json", default={})
    cards = {key: card for key, card in tasks.items() if isinstance(card, dict) and (card.get("requester") or {}).get("kind") == "bot"}
    inbox_path, inbox = _json(folder, "agents", "inbox.json", default=[])
    raised = []

    def raise_item(bot_id: str, kind: str, title: str, body: str, **more) -> str:
        raised.append({"id": uuid.uuid4().hex[:12], "agent_id": bot_id, "kind": kind, "created_at": now, "status": "open",
                       "title": title[:200], "body": body, "card_id": None, "task_id": None, "answer": None, **more})
        return raised[-1]["id"]

    decisions = {}
    store = os.path.join(folder, "bot_assignments.sqlite3")
    if os.path.exists(store):
        with closing(sqlite3.connect(store)) as db, db:
            nodes = [json.loads(row[0]) for row in db.execute("SELECT payload FROM assignments")] \
                if "payload" in _columns(db, "assignments") else []
            for node in nodes:
                review = node.get("review") or {}
                decisions[node["id"]] = len(review.get("decisions") or [])
                if node.get("status") != "reviewing":
                    continue
                node.update(status="escalated", outcome="needs_input", updated_at=now,
                            review={**review, "state": "escalated", "notes": [*(review.get("notes") or []), NOT_REVIEWED]})
                db.execute("UPDATE assignments SET status='escalated', payload=? WHERE id=?", (json.dumps(node), node["id"]))
                title = node.get("title") or (node.get("brief") or "A teammate's result").splitlines()[0]
                raise_item(node["requester"]["bot_id"], "report", f"Review needed: {title[:80]}",
                           NOT_REVIEWED + " Open the card on the work board (Review) to accept it or send it back.",
                           assignment_id=node["id"], card_ref=node.get("card_id"))
                found["reviews"] += 1

    groups: dict = {}
    for card in cards.values():
        groups.setdefault(card["requester"].get("run_id"), []).append(card)
    for group in groups.values():
        # Told when a card of it that the person starts again is over (`since`), or when they decide on one (`knew`).
        knows = {card.get("id"): decisions.get(card.get("assignment_id"), 0) for card in group}
        if any(card.get("batch_resumed_at") for card in group):
            for card in group:      # a decision the bot had not heard yet
                (card.get("turn_tries") or {}).pop("turn_at", None)     # a turn that ran when the backup was made
                if knows[card.get("id")]:
                    card["decisions_told"] = knows[card.get("id")]
            continue
        if any((card.get("turn_tries") or {}).get("failed", 0) >= GIVEN_UP and "since" not in card["turn_tries"] for card in group):
            continue
        found["batches"] += 1
        for card in group:          # as after its last failed try
            card["turn_tries"] = {"failed": GIVEN_UP, "next_at": 0, "knew": knows, "since": now}
            if not card.get("batch_dropped_at"):
                card["batch_dropped_at"] = now
                card.setdefault("comments", []).append({"at": now, "kind": "note", "text": NOT_TOLD, "by": "jarvis"})
    if cards:
        _write(path, tasks)

    for item in _rows(inbox):
        card = cards.get(item.get("card_id"))
        if (card and item.get("kind") == "question" and item.get("status") == "open"
                and not item.get("bot_delivered_at") and not item.get("escalated_item_id")):
            item["escalated_item_id"] = raise_item(card["requester"]["agent_id"], "question", item.get("title") or "",
                                                   item.get("body") or "", escalates_item_id=item["id"])
            found["questions"] += 1
    if raised:
        _write(inbox_path, [*inbox, *raised])


def _alerts(folder: str, found: dict) -> None:
    """An alert the owner had not answered goes to their backup contact, another person (services/watchdog.py). Each counts as
    answered: while its cause still lasts it is not raised again, and a new cause is told as ever."""
    path, alerts = _json(folder, "watch_alerts.json", default=[])
    waiting = [row for row in _rows(alerts) if not row.get("acked_at")]
    for row in waiting:
        row.update(acked_at=time.time(), acked_by="restore")
    if waiting:
        found["alerts"] += len(waiting)
        _write(path, alerts)
    path, ledger = _json(folder, "bot-teams", "incident-ledger.json", default={})
    waiting = [row for row in _rows(ledger.get("incidents") or []) if row.get("delivery") == "pending"]
    for row in waiting:
        row["delivery"] = NOT_ROUTED
    if waiting:
        found["incidents"] += len(waiting)
        _write(path, ledger)


def _posting(folder: str, found: dict) -> None:
    path = os.path.join(folder, "content_studio", "studio.db")
    if os.path.exists(path):
        with closing(sqlite3.connect(path)) as db, db:
            if "value" in _columns(db, "settings"):
                found["posting"] += db.execute("UPDATE settings SET value='false' WHERE key='hands_off' AND value='true'").rowcount


def _companies(data_dir: str, found: dict) -> None:
    """Swarm companies, one store for the whole install: no scheduled shift starts, and one at work is paused."""
    path = os.path.join(data_dir, "swarm", "swarm.sqlite3")
    if not os.path.exists(path):
        return
    with closing(sqlite3.connect(path)) as db, db:
        if "configuration" not in _columns(db, "systems"):
            return
        found["companies"] += db.execute(
            "UPDATE systems SET configuration=json_set(configuration,'$.schedule.enabled',json('false')) "
            "WHERE json_extract(configuration,'$.schedule.enabled')=1").rowcount
        db.execute("UPDATE runs SET state='paused' WHERE state='running' AND system_id IN (SELECT id FROM systems WHERE state='active')")
        db.execute("UPDATE systems SET state='paused', reason='[\"manual\"]', pause_epoch=pause_epoch+1, revision=revision+1 "
                   "WHERE state='active'")


KINDS = ("emails", "texts", "deliveries", "steps", "jobs", "reports", "messages", "reviews", "questions", "batches", "alerts", "incidents", "posting", "companies")


def settle(data_dir: str, folders: list[str]) -> dict:
    """Settle the restored files of each account folder. Returns how many of each kind; any failure aborts the restore."""
    found = dict.fromkeys(KINDS, 0)
    # A store is in the data folder itself or in its account's folder (core/accounts.py `path`), so what belongs together
    # is looked for in all of them.
    held = set().union(*(_emails(folder, found) for folder in folders))
    items = set().union(*(_jobs(folder, found) for folder in folders))
    for folder in folders:
        _queue(folder, found, held)
        _dismiss(folder, items)
        for part in (_steps, _reports, _messages, _handed_on, _alerts, _posting):
            part(folder, found)
    _companies(data_dir, found)
    return found


def words(found: dict) -> str:
    """What was settled, in plain sentences for Settings. Empty when nothing waited."""
    def many(count: int, one: str, more: str) -> str:
        return f"{count} {one if count == 1 else more}"
    n = {kind: found.get(kind) or 0 for kind in KINDS}
    said = []
    sends = [many(n[kind], one, one + "s") for kind, one in (("emails", "approved email"), ("texts", "approved text")) if n[kind]]
    if sends:
        one = n["emails"] + n["texts"] == 1
        said.append(f"{' and '.join(sends)} {'was' if one else 'were'} not sent and {'needs' if one else 'need'} a new yes: check Sent first.")
    for kind, one, more in (("deliveries", "message to a channel was not sent: check whether it arrived", "messages to a channel were not sent: check whether they arrived"),
                            ("steps", "step you had approved was dropped", "steps you had approved were dropped"),
                            ("jobs", "job that waited for a model was dropped", "jobs that waited for a model were dropped"),
                            ("messages", "message that waited for a bot was not started", "messages that waited for a bot were not started"),
                            ("reports", "report of a nested chat was not passed on", "reports of nested chats were not passed on"),
                            ("alerts", "open alert was closed: your backup contact is not told of it", "open alerts were closed: your backup contact is not told of them"),
                            ("incidents", "bot problem was not passed on to its team's chief", "bot problems were not passed on to their team's chief")):
        if n[kind]:
            said.append(many(n[kind], one, more) + ".")
    asks = n["reviews"] + n["questions"]
    if asks:
        said.append(many(asks, "decision between bots waits for you in the Inbox.", "decisions between bots wait for you in the Inbox."))
    if n["posting"]:
        said.append("Hands-off posting is off.")
    if n["companies"]:
        said.append("Swarm schedules are off.")
    return " ".join(said)
