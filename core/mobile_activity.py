"""Durable mobile projection of chat_live, device enrollment and notification outbox.

Separate SQLite store, no writes on import. All operations use short transactions.
No transcript or tool arguments are included in the notification payload.
"""
import hashlib
import json
import os
import sqlite3
import time
import uuid
from contextlib import contextmanager

from cryptography.hazmat.primitives.asymmetric import ec
from core.constants import DATA_DIR
from core import web_push

DB_FILE = os.path.join(DATA_DIR, "mobile_activity.db")
TERMINAL = {"completed", "failed", "stopped", "interrupted"}
EVENT_LIMIT = 1000


@contextmanager
def database():
    os.makedirs(os.path.dirname(DB_FILE), exist_ok=True)
    db = sqlite3.connect(DB_FILE, timeout=10)
    db.row_factory = sqlite3.Row
    try:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS config (id INTEGER PRIMARY KEY, private TEXT, public TEXT, subject TEXT);
        CREATE TABLE IF NOT EXISTS activity (
          id TEXT PRIMARY KEY, session_id TEXT NOT NULL, owner TEXT NOT NULL,
          request_id TEXT, fingerprint TEXT, state TEXT NOT NULL, snapshot TEXT NOT NULL,
          revision INTEGER NOT NULL DEFAULT 0, updated REAL NOT NULL,
          UNIQUE(owner, session_id, request_id));
        CREATE INDEX IF NOT EXISTS activity_session ON activity(session_id, updated);
        CREATE TABLE IF NOT EXISTS events (
          run_id TEXT, revision INTEGER, payload TEXT, PRIMARY KEY(run_id, revision));
        CREATE TABLE IF NOT EXISTS devices (
          id TEXT PRIMARY KEY, owner TEXT NOT NULL, endpoint TEXT UNIQUE NOT NULL,
          subscription TEXT NOT NULL, binding TEXT NOT NULL, preferences TEXT NOT NULL,
          created REAL NOT NULL, last_status INTEGER, last_delivery REAL);
        CREATE TABLE IF NOT EXISTS outbox (
          id TEXT PRIMARY KEY, device_id TEXT NOT NULL, run_id TEXT NOT NULL, kind TEXT NOT NULL,
          permission_id TEXT, payload TEXT NOT NULL, expires REAL NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0, next_attempt REAL NOT NULL, status TEXT NOT NULL DEFAULT 'pending');
        CREATE INDEX IF NOT EXISTS outbox_due ON outbox(status, next_attempt);
        CREATE TABLE IF NOT EXISTS relay_removals (
          install_id TEXT PRIMARY KEY, url TEXT NOT NULL, secret TEXT NOT NULL, created REAL NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0, next_attempt REAL NOT NULL);
        """)
        with db:
            yield db
    finally:
        db.close()


def config(create=False, subject=None) -> dict | None:
    with database() as db:
        row = db.execute("SELECT * FROM config WHERE id=1").fetchone()
        if not row and create:
            key = ec.generate_private_key(ec.SECP256R1())
            # A contact URI is supplied by the host; default is the app project.
            contact = os.getenv("KAIROS_PUSH_CONTACT") or subject or ""
            private = web_push.b64(key.private_numbers().private_value.to_bytes(32, "big"))
            db.execute("INSERT INTO config VALUES(1,?,?,?)", (private, web_push.b64(web_push.public_key(key)), contact))
            row = db.execute("SELECT * FROM config WHERE id=1").fetchone()
        if row and not row["subject"] and subject:
            db.execute("UPDATE config SET subject=? WHERE id=1", (subject,))
            row = db.execute("SELECT * FROM config WHERE id=1").fetchone()
        return dict(row) if row else None


def create_run(run_id, session, owner, request_id, fingerprint, *, who="", from_phone=False, by_hand=False):
    """`who` is the model's name for a model chat (a phone push's title); `from_phone` marks a turn a paired phone
    started, whose "reply ready" push always goes (QUIET_REPLY_SECONDS); `by_hand` marks a turn a person started
    from the desktop, the only kind the quiet rule can hold back."""
    now = time.time()
    snapshot = {"id": run_id, "session_id": session["id"], "state": "running", "text": "",
                "title": session.get("title", "Chat"), "forge": bool(session.get("forge")),
                "who": str(who or ""), "from_phone": bool(from_phone), "by_hand": bool(by_hand),
                "started_at": now, "updated_at": now, "revision": 0,
                "permissions": [], "tool_steps": [], "tool_events": []}
    with database() as db:
        db.execute("INSERT INTO activity VALUES(?,?,?,?,?,?,?,?,?)",
                   (run_id, session["id"], owner, request_id, fingerprint, "running", json.dumps(snapshot), 0, now))
    return snapshot


def drop_run(run_id) -> None:
    """A turn that never started: no "running" entry stays for a phone, and the same request can be sent again."""
    with database() as db:
        for table, column in (("events", "run_id"), ("outbox", "run_id"), ("activity", "id")):
            db.execute(f"DELETE FROM {table} WHERE {column}=?", (run_id,))


def find_request(owner, session_id, request_id):
    if not request_id:
        return None
    with database() as db:
        row = db.execute("SELECT id,fingerprint FROM activity WHERE owner=? AND session_id=? AND request_id=?",
                         (owner, session_id, request_id)).fetchone()
        return dict(row) if row else None


def read_run(run_id):
    with database() as db:
        row = db.execute("SELECT * FROM activity WHERE id=?", (run_id,)).fetchone()
        return {**dict(row), "snapshot": json.loads(row["snapshot"])} if row else None


def list_runs(owner, *, session_id=None, active=True):
    with database() as db:
        sql, args = "SELECT snapshot FROM activity WHERE owner=?", [owner]
        if session_id:
            sql += " AND session_id=?"
            args.append(session_id)
        if active:
            sql += " AND state IN ('running','awaiting_permission')"
        return [json.loads(row[0]) for row in db.execute(sql + " ORDER BY updated DESC LIMIT 100", args)]


def publish(run_id, payload, state=None):
    with database() as db:
        row = db.execute("SELECT * FROM activity WHERE id=?", (run_id,)).fetchone()
        snap = json.loads(row["snapshot"])
        if payload.get("type") == "interim":
            snap["text"] = ""
        if "chunk" in payload:
            snap["text"] += payload["chunk"]
        if "permission" in payload:
            snap["permissions"].append(payload["permission"])
        if "permission_closed" in payload:
            snap["permissions"] = [p for p in snap["permissions"] if p["id"] != payload["permission_closed"]]
            db.execute("UPDATE outbox SET status='expired' WHERE run_id=? AND permission_id=? AND status='pending'",
                       (run_id, payload["permission_closed"]))
        for field, key in (("tool_steps", "tool_step"), ("tool_events", "tool_event")):
            if key in payload:
                snap[field] = (snap[field] + [payload[key]])[-200:]
        if "handoffs" in payload:
            snap["handoffs"] = payload["handoffs"]
        if "error" in payload:
            snap["error"] = payload["error"]
        if "run_id" in payload:
            snap["run_id"] = payload["run_id"]
        snap["state"] = state or ("awaiting_permission" if snap["permissions"] else "running")
        if snap["state"] in TERMINAL:
            snap["permissions"] = []
            db.execute("UPDATE outbox SET status='expired' WHERE run_id=? AND kind='permission' AND status='pending'", (run_id,))
        snap["revision"] += 1
        snap["updated_at"] = time.time()
        db.execute("UPDATE activity SET state=?,snapshot=?,revision=?,updated=? WHERE id=?",
                   (snap["state"], json.dumps(snap), snap["revision"], snap["updated_at"], run_id))
        if snap["state"] != row["state"]:
            _enqueue_activity(db, run_id, row["owner"], snap)
        db.execute("INSERT INTO events VALUES(?,?,?)", (run_id, snap["revision"], json.dumps(payload)))
        db.execute("DELETE FROM events WHERE run_id=? AND revision<=?", (run_id, snap["revision"] - EVENT_LIMIT))
    return snap


def project_live(packet):
    """Translate live packets to mobile persistence and alerts only."""
    if packet["type"] == "snapshot":
        return
    run_id = packet.get("turnId") or packet.get("run", {}).get("turnId")
    if not run_id or not read_run(run_id):
        return
    if packet["type"] == "started":
        return
    if packet["type"] == "chunk":
        publish(run_id, {"chunk": packet["chunk"]})
    elif packet["type"] == "interim":
        publish(run_id, {"type": "interim"})
    elif packet["type"] in ("tool_event", "tool_step"):
        publish(run_id, {packet["type"]: packet["value"]})
    elif packet["type"] == "update":
        changes = packet["changes"]
        payload = {}
        if "runId" in changes:
            payload["run_id"] = changes["runId"]
        if "handoffs" in changes:
            payload["handoffs"] = changes["handoffs"]
        previous = read_run(run_id)["snapshot"]["permissions"]
        if "permission" in changes:
            for permission in previous:
                if not changes["permission"] or permission["id"] != changes["permission"]["id"]:
                    publish(run_id, {"permission_closed": permission["id"]})
            if changes["permission"] and not any(p["id"] == changes["permission"]["id"] for p in previous):
                payload["permission"] = changes["permission"]
        state = {"done": "completed", "failed": "failed", "stopped": "stopped"}.get(changes.get("status"))
        if changes.get("error"):
            payload["error"] = changes["error"]
        snap = publish(run_id, payload, state)
        if payload.get("permission", {}).get("expires_at"):
            enqueue(run_id, "permission", payload["permission"])
        # A failure always notifies; a finished turn with hand-offs leaves its notice to the bot (enqueue_bot).
        if state == "failed" or (state == "completed" and not snap.get("handoffs")):
            enqueue(run_id, state)


def replay(run_id, after):
    with database() as db:
        rows = db.execute("SELECT revision,payload FROM events WHERE run_id=? AND revision>? ORDER BY revision", (run_id, after)).fetchall()
        return [(r[0], json.loads(r[1])) for r in rows]


def recover():
    """Host restarts never replay tool calls. Mark unfinished work interrupted."""
    with database() as db:
        ids = [r[0] for r in db.execute("SELECT id FROM activity WHERE state IN ('running','awaiting_permission')")]
        cutoff = time.time() - 7 * 86400
        db.execute("DELETE FROM events WHERE run_id IN (SELECT id FROM activity WHERE updated<?)", (cutoff,))
        db.execute("DELETE FROM activity WHERE updated<?", (cutoff,))
        db.execute("DELETE FROM outbox WHERE expires<? OR status!='pending'", (time.time(),))
    from core import accounts
    for run_id in ids:
        record = read_run(run_id)
        if record:
            publish(run_id, {"error": "The Kairos host restarted. This response was interrupted.", "done": True, "state": "interrupted"}, "interrupted")
            # The chat is in its owner's account (Multi-Account group 3); a user that no longer exists has none.
            account_id = accounts.account_for_owner(record["owner"])
            if account_id is not None:
                with accounts.as_account(account_id):
                    _close_interrupted_chat(run_id, record)


def _close_interrupted_chat(run_id, record):
    from core.session_manager import session_manager
    from core import runs, session_manager_store
    session = session_manager.get_session(record["session_id"])
    canonical_id = record["snapshot"].get("run_id") or run_id
    if session and not any(m.get("run_id") == canonical_id and m["role"] == "assistant" for m in session.get("messages", [])):
        session_manager.append_message(record["session_id"], "assistant", record["snapshot"]["text"],
                                       status="interrupted", extra={"run_id": canonical_id})
    if not session_manager_store.get_run(canonical_id):
        runs.record(runs.RunContext("chat", run_id=canonical_id, session_id=record["session_id"],
                                    started_at=record["snapshot"]["started_at"]),
                    runs.Tally(), "stopped", detail="The Kairos host restarted; this run was interrupted.")


def binding(token):
    return hashlib.sha256(token.encode()).hexdigest() if token else "local"


def enroll(owner, subscription, session_binding):
    subscription = web_push.validate(subscription)
    with database() as db:
        row = db.execute("SELECT * FROM devices WHERE endpoint=?", (subscription["endpoint"],)).fetchone()
        if row and row["owner"] != owner:
            # An endpoint belongs to one account. It must be removed before
            # another account can claim it, even if a user copies its URL.
            raise ValueError("This device is enrolled for another account. Disable its notifications first.")
        if not row and db.execute("SELECT COUNT(*) FROM devices WHERE owner=? AND endpoint NOT LIKE ?", (owner, PHONE_ROWS)).fetchone()[0] >= 10:
            raise ValueError("Remove an old device before adding another (10 device limit)")
        device_id = row["id"] if row else uuid.uuid4().hex
        prefs = row["preferences"] if row else json.dumps({"completed": True, "failed": True, "permission": True,
                                                          "bot_needs_you": True, "bot_results": True, "bot_calls": True})
        db.execute("INSERT INTO devices(id,owner,endpoint,subscription,binding,preferences,created) VALUES(?,?,?,?,?,?,?) "
                   "ON CONFLICT(id) DO UPDATE SET subscription=excluded.subscription,binding=excluded.binding",
                   (device_id, owner, subscription["endpoint"], json.dumps(subscription), session_binding, prefs, time.time()))
        return device_id


def devices(owner, session_binding=None):
    """The account's Web Push enrollments (browsers). A paired phone's native push is not one of these: it is
    listed with the phone itself (GET /api/phone/devices) and ends with it."""
    with database() as db:
        return [{"id": r["id"], "preferences": json.loads(r["preferences"]), "created_at": r["created"],
                 "last_status": r["last_status"], "last_delivery": r["last_delivery"],
                 "current_login": r["binding"] == session_binding if session_binding else True}
                for r in db.execute("SELECT * FROM devices WHERE owner=? AND endpoint NOT LIKE ?", (owner, PHONE_ROWS))]


def change_device(owner, device_id, preferences=None):
    with database() as db:
        if db.execute("SELECT 1 FROM devices WHERE owner=? AND id=? AND endpoint LIKE ?", (owner, device_id, PHONE_ROWS)).fetchone():
            return False    # a paired phone's push: only that phone (or unpairing it) changes it
        if preferences is None:
            db.execute("DELETE FROM outbox WHERE device_id IN (SELECT id FROM devices WHERE owner=? AND id=?)", (owner, device_id))
            cursor = db.execute("DELETE FROM devices WHERE owner=? AND id=?", (owner, device_id))
        else:
            cursor = db.execute("UPDATE devices SET preferences=? WHERE owner=? AND id=?", (json.dumps(preferences), owner, device_id))
            if cursor.rowcount:
                for kind, enabled in preferences.items():
                    if not enabled:
                        db.execute("UPDATE outbox SET status='disabled' WHERE device_id=? AND kind=? AND status='pending'", (device_id, kind))
        return cursor.rowcount > 0


def rebind(old_binding, new_binding):
    """A session from before the account switcher got a remembered sign-in (routes/auth_routes.py _device): the
    device's push enrollment follows it, so notifications keep working without enrolling again."""
    if old_binding and new_binding and old_binding != new_binding:
        with database() as db:
            db.execute("UPDATE devices SET binding=? WHERE binding=?", (new_binding, old_binding))


def revoke(*, owner=None, session_binding=None):
    with database() as db:
        field, value = ("owner", owner) if owner is not None else ("binding", session_binding)
        _forget_at_relay(db, db.execute(f"SELECT * FROM devices WHERE {field}=? AND endpoint LIKE ?", (value, PHONE_ROWS)).fetchall())
        db.execute(f"DELETE FROM outbox WHERE device_id IN (SELECT id FROM devices WHERE {field}=?)", (value,))
        db.execute(f"DELETE FROM devices WHERE {field}=?", (value,))


# -- a paired phone's native push (Kairos iPhone app, 2026-11-12; specs/phone-api.md) -------------------------
# A phone that registers for push gets a row in `devices` like a browser does, so every notification kind above
# reaches it through the same outbox, the same preferences and the same checks at send time. What differs is the
# last hop: its `subscription` holds the phone's Apple tokens and its registration at the Kairos push relay
# (core/phone_push.py), and services/mobile_notifications.py posts to the relay instead of a browser push
# service. Its row id is the paired phone's id (core/phone_devices.py) and its binding is "phone:<id>": it is
# valid exactly as long as that phone stays paired. With no relay (phone_push.relay_url), nothing is queued for a phone.
PHONE_ENDPOINT = "kairos-phone:"
PHONE_ROWS = PHONE_ENDPOINT + "%"
MAX_ACTIVITIES = 8
ACTIVITY_KEEP_SECONDS = 12 * 3600
REMOVAL_KEEP_SECONDS = 7 * 86400
_DEFAULT_PREFERENCES = {"completed": True, "failed": True, "permission": True,
                        "bot_needs_you": True, "bot_results": True, "bot_calls": True}


def is_phone(row) -> bool:
    """Is this devices row (or outbox item joined to one) a paired phone's? A row with no endpoint is not."""
    try:
        endpoint = row["endpoint"]
    except (KeyError, IndexError):
        return False
    return str(endpoint or "").startswith(PHONE_ENDPOINT)


def _phone_ready() -> bool:
    from core import phone_push
    return phone_push.relay_url() is not None


def _phone_row(db, device_id):
    return db.execute("SELECT * FROM devices WHERE id=? AND endpoint=?", (device_id, PHONE_ENDPOINT + device_id)).fetchone()


def _forget_at_relay(db, rows) -> None:
    """These phone rows are going away: remember their relay registrations so the sender can ask the relay to
    delete them (it keeps a phone's tokens until told, or until Apple says they are dead)."""
    now = time.time()
    for row in rows:
        relay = json.loads(row["subscription"]).get("relay") or {}
        if relay.get("install_id") and relay.get("secret") and relay.get("url"):
            db.execute("INSERT OR REPLACE INTO relay_removals(install_id,url,secret,created,next_attempt) VALUES(?,?,?,?,?)",
                       (relay["install_id"], relay["url"], relay["secret"], now, now))


def phone_register(owner, device_id, registration) -> None:
    """A paired phone's push tokens: one registration per phone, replaced when sent again. The relay
    registration it already has is kept and marked to be updated with the new tokens before the next push."""
    from core import phone_push
    with database() as db:
        row = _phone_row(db, device_id)
        if row and row["owner"] != owner:
            raise ValueError("That phone is paired to another account.")
        old = json.loads(row["subscription"]) if row else {}
        new = {"phone": device_id, "apns_token": registration["apns_token"].lower(),
               "voip_token": (registration.get("voip_token") or "").lower() or None,
               "environment": registration["environment"], "locale": registration.get("locale") or "",
               "detail": phone_push.notice_detail(registration.get("detail")),
               "activities": old.get("activities") or {}}
        relay = old.get("relay")
        if relay:
            same = all(old.get(key) == new[key] for key in ("apns_token", "voip_token", "environment"))
            if relay.get("install_id"):
                new["relay"] = {**relay, "synced": bool(relay.get("synced")) and same}
            elif same:
                new["relay"] = relay    # the relay refused these very tokens: do not ask again until they change
        _save_phone(db, owner, device_id, new, row)


def _save_phone(db, owner, device_id, subscription, row) -> None:
    if row:
        db.execute("UPDATE devices SET subscription=? WHERE id=?", (json.dumps(subscription), device_id))
    else:
        db.execute("INSERT INTO devices(id,owner,endpoint,subscription,binding,preferences,created) VALUES(?,?,?,?,?,?,?)",
                   (device_id, owner, PHONE_ENDPOINT + device_id, json.dumps(subscription), "phone:" + device_id,
                    json.dumps(_DEFAULT_PREFERENCES), time.time()))


def phone_unregister(device_id) -> bool:
    """The phone turned push off, or was unpaired: its row, anything queued for it and its Live Activity tokens go,
    and its relay registration is queued for removal."""
    with database() as db:
        row = _phone_row(db, device_id)
        if not row:
            return False
        _forget_at_relay(db, [row])
        db.execute("DELETE FROM outbox WHERE device_id=?", (device_id,))
        db.execute("DELETE FROM devices WHERE id=?", (device_id,))
        return True


def phone_registration(device_id) -> dict | None:
    with database() as db:
        row = _phone_row(db, device_id)
        return json.loads(row["subscription"]) if row else None


def phone_notice_state(device_id) -> str:
    """Whether notifications can reach this paired phone, as far as this desktop knows: "off" (none are sent from this
    Kairos), "not_allowed" (the phone has not sent its push token: it does once the person allows notifications),
    "refused" (the relay would not take this phone's token) or "on"."""
    from core import phone_push
    url = phone_push.relay_url()
    if not url:
        return "off"
    registration = phone_registration(device_id)
    if not registration:
        return "not_allowed"
    relay = registration.get("relay") or {}
    return "refused" if relay.get("refused") and relay.get("url") == url else "on"


def phone_set_relay(device_id, relay) -> None:
    """Keep (or, with None, drop) what the relay answered for this phone. The secret arrives already encrypted."""
    with database() as db:
        row = _phone_row(db, device_id)
        if row:
            subscription = json.loads(row["subscription"])
            if relay is None:
                subscription.pop("relay", None)
            else:
                subscription["relay"] = relay
            db.execute("UPDATE devices SET subscription=? WHERE id=?", (json.dumps(subscription), device_id))


PUSH_TO_START = "push-to-start"


def phone_set_activity(owner, device_id, activity_id, kind, push_token) -> None:
    """A Live Activity's own push token, for one of this person's own chat runs. LookupError when the run is not
    theirs (or not there). A run that already ended gets its closing update at once.

    The phone also sends the token that lets a Live Activity be started for it from outside, as the activity
    "push-to-start". It is kept with the phone and not used yet: when to start one, and what its title may say
    to the relay, is not decided (specs/phone-api.md)."""
    now = time.time()
    with database() as db:
        run = None if activity_id == PUSH_TO_START else db.execute("SELECT * FROM activity WHERE id=? AND owner=?", (activity_id, owner)).fetchone()
        if not run and activity_id != PUSH_TO_START:
            raise LookupError(activity_id)
        row = _phone_row(db, device_id)
        if row and row["owner"] != owner:
            raise LookupError(activity_id)
        subscription = json.loads(row["subscription"]) if row else {"phone": device_id, "apns_token": None, "voip_token": None,
                                                                    "environment": "production", "locale": ""}
        if activity_id == PUSH_TO_START:
            subscription["push_to_start"] = {"push_token": push_token.lower(), "at": now}
            _save_phone(db, owner, device_id, subscription, row)
            return
        kept = {k: v for k, v in (subscription.get("activities") or {}).items() if v.get("at", 0) > now - ACTIVITY_KEEP_SECONDS and k != activity_id}
        for stale in sorted(kept, key=lambda k: kept[k]["at"])[:max(0, len(kept) - (MAX_ACTIVITIES - 1))]:
            del kept[stale]
        kept[activity_id] = {"kind": kind, "push_token": push_token.lower(), "at": now}
        subscription["activities"] = kept
        _save_phone(db, owner, device_id, subscription, row)
        if run["state"] in TERMINAL:
            _enqueue_activity(db, activity_id, owner, json.loads(run["snapshot"]))


def phone_drop_activity(device_id, push_token) -> None:
    """Apple said this Live Activity token is dead."""
    with database() as db:
        row = _phone_row(db, device_id)
        if row:
            subscription = json.loads(row["subscription"])
            subscription["activities"] = {k: v for k, v in (subscription.get("activities") or {}).items() if v.get("push_token") != push_token}
            db.execute("UPDATE devices SET subscription=? WHERE id=?", (json.dumps(subscription), device_id))


def _enqueue_activity(db, run_id, owner, snap) -> None:
    """A chat run changed state (running, waiting on a permission, finished): one update for each of the owner's
    phones showing a Live Activity for it. Only the phase travels, never text from the chat."""
    if not _phone_ready():
        return
    now = time.time()
    ended = snap["state"] in TERMINAL
    for device in db.execute("SELECT * FROM devices WHERE owner=? AND endpoint LIKE ?", (owner, PHONE_ROWS)).fetchall():
        subscription = json.loads(device["subscription"])
        activity = (subscription.get("activities") or {}).get(run_id)
        if not activity:
            continue
        # Only the state and when the run began: core/phone_push.py turns them into the phone's own content state.
        payload = {"kind": "activity", "event": "end" if ended else "update", "push_token": activity["push_token"],
                   "activity_kind": activity.get("kind") or "reply", "state": snap["state"],
                   "started_at": snap.get("started_at") or now}
        event_id = hashlib.sha256(f"{device['id']}:activity:{run_id}:{snap.get('revision')}:{payload['event']}".encode()).hexdigest()
        expiry = now + (3600 if ended else 300)
        db.execute("INSERT OR IGNORE INTO outbox(id,device_id,run_id,kind,permission_id,payload,expires,next_attempt) VALUES(?,?,?,?,?,?,?,?)",
                   (event_id, device["id"], run_id, "activity", None, json.dumps(payload), expiry, now))
        if ended:
            del subscription["activities"][run_id]
            db.execute("UPDATE devices SET subscription=? WHERE id=?", (json.dumps(subscription), device["id"]))


def relay_removals_due(url):
    """Relay registrations waiting to be deleted at this relay address. Ones for another address, or older than
    a week, are not sent anywhere: the old ones are dropped."""
    now = time.time()
    with database() as db:
        db.execute("DELETE FROM relay_removals WHERE created<?", (now - REMOVAL_KEEP_SECONDS,))
        return [dict(r) for r in db.execute("SELECT * FROM relay_removals WHERE url=? AND next_attempt<=? ORDER BY next_attempt LIMIT 10", (url, now))]


def relay_removal_result(install_id, done) -> None:
    with database() as db:
        if done:
            db.execute("DELETE FROM relay_removals WHERE install_id=?", (install_id,))
        else:
            row = db.execute("SELECT attempts FROM relay_removals WHERE install_id=?", (install_id,)).fetchone()
            if row:
                attempts = row["attempts"] + 1
                db.execute("UPDATE relay_removals SET attempts=?,next_attempt=? WHERE install_id=?",
                           (attempts, time.time() + min(3600, 2 ** attempts * 30), install_id))


def phone_result(item, outcome, retry_after=0) -> None:
    """How one relay push ended: "sent", "retry" (the relay or Apple is busy), "failed" (it will never go),
    "skipped" (nothing to send for this kind) or "gone" (Apple no longer knows this phone: its registration goes)."""
    with database() as db:
        if outcome == "gone":
            row = _phone_row(db, item["device_id"])
            if row:
                _forget_at_relay(db, [row])
            db.execute("DELETE FROM outbox WHERE device_id=?", (item["device_id"],))
            db.execute("DELETE FROM devices WHERE id=?", (item["device_id"],))
            return
        attempts = item["attempts"] + 1
        if outcome == "retry" and attempts >= 5:
            outcome = "failed"
        state = {"sent": "sent", "retry": "pending", "failed": "failed", "skipped": "skipped"}[outcome]
        if outcome in ("sent", "failed", "retry"):
            db.execute("UPDATE devices SET last_status=?,last_delivery=? WHERE id=?",
                       ({"sent": 200, "failed": 400, "retry": 503}[outcome], time.time(), item["device_id"]))
        delay = min(900, max(2 ** attempts * 5, int(retry_after or 0)))
        db.execute("UPDATE outbox SET status=?,attempts=?,next_attempt=? WHERE id=?", (state, attempts, time.time() + delay, item["id"]))


def enqueue(run_id, kind, permission=None):
    from core import phone_push
    with database() as db:
        run = db.execute("SELECT * FROM activity WHERE id=?", (run_id,)).fetchone()
        snap = json.loads(run["snapshot"])
        now = time.time()
        expiry = permission["expires_at"] if permission else now + 3600
        text = {"completed": "Your reply is ready. Tap to open the chat.", "failed": "A chat could not finish. Tap to review.",
                "permission": "A chat needs your permission. Tap to review before the request expires.",
                "test": "Notifications are enabled on this device."}[kind]
        if kind == "permission" and (permission or {}).get("kind") == "question":
            text = "A chat is waiting for your answer. Tap to respond."
        payload = {"title": "Kairos", "body": text, "url": "/?chat=" + run["session_id"],
                   "tag": "kairos-" + run_id, "kind": kind, "expires_at": expiry}
        # A phone's push carries no message text (the relay writes the sentence): what kind, who (the model's name;
        # a bot's is looked up at send time), the chat's title, and ids to open.
        phone_payload = {"kind": kind, "session_id": run["session_id"], "run_id": run_id, "collapse_id": "kairos-" + run_id,
                         "expires_at": expiry, "title": snap.get("title") or "", "who": snap.get("who") or "",
                         **({"request_id": permission["id"]} if (permission or {}).get("id") else {}),
                         **({"ask": "question"} if kind == "permission" and (permission or {}).get("kind") == "question" else {})}
        quiet = _quiet_reply(kind, snap, now)
        phones = _phone_ready() and not quiet
        queued = False
        for device in db.execute("SELECT * FROM devices WHERE owner=?", (run["owner"],)).fetchall():
            if kind != "test" and not json.loads(device["preferences"]).get(kind):
                continue
            if is_phone(device) and not phones:
                continue
            sent = payload
            if is_phone(device):
                # A phone set to Private gets no chat title, so the relay never receives it.
                hidden = phone_push.hides_titles(json.loads(device["subscription"] or "{}"))
                sent = {**phone_payload, "title": ""} if hidden else phone_payload
            event_id = hashlib.sha256(f"{device['id']}:{run_id}:{kind}:{(permission or {}).get('id', '')}".encode()).hexdigest()
            db.execute("INSERT OR IGNORE INTO outbox(id,device_id,run_id,kind,permission_id,payload,expires,next_attempt) VALUES(?,?,?,?,?,?,?,?)",
                       (event_id, device["id"], run_id, kind, (permission or {}).get("id"),
                        json.dumps(sent), expiry, now))
            queued = True
        if kind in ("completed", "failed"):
            # What became of this turn's chat push, read by enqueue_bot: one notification per turn, never none.
            snap["push"] = "queued" if queued else ("quiet" if quiet else "none")
            db.execute("UPDATE activity SET snapshot=? WHERE id=?", (json.dumps(snap), run_id))


# Quieter replies (2026-11-12): a short turn started at the desktop finished while the person was plainly there,
# so its "reply ready" push to a phone is skipped. Model chats have no presence or focus signal on the desktop, so
# the rule is time: the push goes when the turn ran this long or longer, or a paired phone started it. Only a turn a
# person started from the desktop (`by_hand`) is held: one a bot launched itself or a queued message drained later
# never is. Approvals, questions, failures and calls always go. Browsers (Web Push) are not affected.
QUIET_REPLY_SECONDS = 30


def _quiet_reply(kind, snap, now) -> bool:
    if kind != "completed" or snap.get("from_phone") or not snap.get("by_hand"):
        return False
    return now - float(snap.get("started_at") or now) < QUIET_REPLY_SECONDS


BOT_KINDS = {"bot_needs_you", "bot_results", "bot_call", "bot_call_end"}
# A ring buzzes again at these seconds while nobody has answered (the existing minute is the timeout).
RING_REPEATS = (0, 20, 40)
RING_END_SECONDS = 600


def enqueue_bot(kind, agent_id, allowed_owner, who=None, account=None, turn_id=None):
    """A bot needs the person or has results (Agents 2.0, 2026-10-14). Bots
    belong to admins, so only devices whose owner passes allowed_owner get it.
    Pushes coalesce: one pending push per device, bot and kind per minute,
    held ten seconds for the burst to settle, so six results are one push.
    The text is generic, as for chats: nothing a lock screen should not show.

    One finished turn is one notification (2026-11-12). A result for a `turn_id`
    that is a chat run here queues nothing when that run's own "reply ready" (or
    "could not finish") was queued, or was held back because the person started
    the turn at the desktop and it was short (they are there). When the chat
    push was skipped for any other reason (hand-offs, no device took it), this
    notice goes, so a finished turn is never silent.

    "failed" is a bot's failure (2026-12-26): the kind and the switch of a chat that could not finish. A chat run
    always sends its own, to every device that wants it, so for its turn nothing is added here."""
    if kind not in (BOT_KINDS | {"failed"}) - {"bot_call_end"}:
        raise ValueError(kind)
    if kind == "failed" and turn_id:
        run = read_run(str(turn_id))
        if run and run["snapshot"].get("push"):
            return
    if kind == "bot_results" and turn_id:
        run = read_run(str(turn_id))
        if run and run["snapshot"].get("push") in ("queued", "quiet"):
            return
    now = time.time()
    bucket = int(now // 60)
    payload = {"kind": kind, "url": "/?agent=" + agent_id, "tag": "kairos-bot-" + agent_id, "expires_at": now + 3600}
    # A phone's push names the bot ("Kip needs you"; the sender looks the name up in the owner's own account), so
    # it goes only to phones of the account the bot belongs to: `account`, else the one this work is running as.
    # With no account known, to no phone at all.
    phone_payload = {"kind": kind, "agent_id": agent_id, "who": who or "", "collapse_id": "kairos-bot-" + agent_id, "expires_at": now + 3600}
    phones = _phone_ready()
    if account is None:
        from core import accounts
        account = accounts.current_account()
    with database() as db:
        for device in db.execute("SELECT * FROM devices").fetchall():
            if not allowed_owner(device["owner"]) or not json.loads(device["preferences"]).get(kind, True):
                continue
            if is_phone(device) and not (phones and account and _account_of(device["owner"]) == account):
                continue
            event_id = hashlib.sha256(f"{device['id']}:bot:{agent_id}:{kind}:{bucket}".encode()).hexdigest()
            db.execute("INSERT OR IGNORE INTO outbox(id,device_id,run_id,kind,permission_id,payload,expires,next_attempt) VALUES(?,?,?,?,?,?,?,?)",
                       (event_id, device["id"], "", kind, None, json.dumps(phone_payload if is_phone(device) else payload), now + 3600, now + 10))


def _account_of(owner):
    from core import accounts
    return accounts.account_for_owner(owner)


def ring_payload(ring):
    """What a ringing call's push carries (2026-11-10, call-style): who is calling as the title, never why; the bot's own
    picture when it has one (the service worker falls back to its Kip, then the app icon); a deep link that answers this
    ring once and stops working when the ring does (`exp`)."""
    name = str(ring.get("bot_name") or "A bot")[:60]
    expiry = float(ring["expires_at"])
    payload = {"kind": "bot_call", "title": f"{name} is calling", "body": "Tap to answer.",
               "url": f"/?agent={ring['agent_id']}&ring={ring['id']}&exp={int(expiry)}", "tag": "kairos-ring-" + ring["id"],
               "ring_id": ring["id"], "agent_id": ring["agent_id"], "bot_name": name, "expires_at": expiry}
    if ring.get("avatar"):
        payload["avatar"] = ring["avatar"]
    return payload


def enqueue_ring(owner, ring):
    """A bot is ringing the person (services/rings.py): a high-urgency push to each of that person's devices, sent at
    once and again at RING_REPEATS while nobody answers, good only while it rings. The lock screen says who is calling,
    never why. The URL answers it: the app opens the call screen. Only the ring's own user is ever reached."""
    now = time.time()
    expiry = float(ring["expires_at"])
    payload = json.dumps(ring_payload(ring))
    # A phone rings once, as a real incoming call (who is calling and until when, never why); no repeats.
    phone_payload = json.dumps({"kind": "bot_call", "ring_id": ring["id"], "agent_id": ring["agent_id"],
                                "who": str(ring.get("bot_name") or "A bot")[:60], "expires_at": expiry})
    phones = _phone_ready()
    with database() as db:
        for device in db.execute("SELECT * FROM devices WHERE owner=?", (owner,)).fetchall():
            if not json.loads(device["preferences"]).get("bot_calls", True):
                continue
            if is_phone(device):
                if phones:
                    event_id = hashlib.sha256(f"{device['id']}:ring:{ring['id']}".encode()).hexdigest()
                    db.execute("INSERT OR IGNORE INTO outbox(id,device_id,run_id,kind,permission_id,payload,expires,next_attempt) VALUES(?,?,?,?,?,?,?,?)",
                               (event_id, device["id"], ring["id"], "bot_call", None, phone_payload, expiry, now))
                continue
            for number, delay in enumerate(RING_REPEATS):
                if now + delay >= expiry:
                    break
                suffix = f":{number}" if number else ""
                event_id = hashlib.sha256(f"{device['id']}:ring:{ring['id']}{suffix}".encode()).hexdigest()
                db.execute("INSERT OR IGNORE INTO outbox(id,device_id,run_id,kind,permission_id,payload,expires,next_attempt) VALUES(?,?,?,?,?,?,?,?)",
                           (event_id, device["id"], ring["id"], "bot_call", None, payload, expiry, now + delay))


def close_ring(ring_id, outcome="", bot_name=""):
    """The ring ended (answered, declined or missed): anything not yet sent is dropped, and each device that was rung
    gets one quiet push that takes the ringing notification down (a missed call stays as "Missed call from ...")."""
    now = time.time()
    with database() as db:
        db.execute("UPDATE outbox SET status='expired' WHERE run_id=? AND kind='bot_call' AND status='pending'", (ring_id,))
        if not outcome:
            return
        # A phone is told too, once the relay can send it a background push (never a call push: each of those must
        # show an incoming call). Until then a phone asks GET /api/rings/{id} and nothing is queued for it.
        from core import phone_push
        phones = PHONE_ROWS if not (_phone_ready() and "ring_end" in phone_push.RELAY_KINDS) else ""
        rung = [row[0] for row in db.execute("SELECT DISTINCT o.device_id FROM outbox o JOIN devices d ON d.id=o.device_id "
                                             "WHERE o.run_id=? AND o.kind='bot_call' AND o.status='sent' AND d.endpoint NOT LIKE ?",
                                             (ring_id, phones))]
        name = str(bot_name or "A bot")[:60]
        payload = json.dumps({"kind": "bot_call_end", "ring_id": ring_id, "tag": "kairos-ring-" + ring_id, "outcome": outcome,
                              "bot_name": name, "url": "/", "expires_at": now + RING_END_SECONDS})
        for device_id in rung:
            event_id = hashlib.sha256(f"{device_id}:ring-end:{ring_id}".encode()).hexdigest()
            db.execute("INSERT OR IGNORE INTO outbox(id,device_id,run_id,kind,permission_id,payload,expires,next_attempt) VALUES(?,?,?,?,?,?,?,?)",
                       (event_id, device_id, ring_id, "bot_call_end", None, payload, now + RING_END_SECONDS, now))


def due():
    with database() as db:
        db.execute("UPDATE outbox SET status='expired' WHERE status='pending' AND expires<=?", (time.time(),))
        return [dict(r) for r in db.execute("SELECT o.*,d.subscription,d.owner,d.binding,d.endpoint FROM outbox o JOIN devices d ON d.id=o.device_id "
                                          "WHERE o.status='pending' AND o.next_attempt<=? ORDER BY o.next_attempt LIMIT 20", (time.time(),))]


def enqueue_test(owner, device_id):
    with database() as db:
        device = db.execute("SELECT id FROM devices WHERE id=? AND owner=? AND endpoint NOT LIKE ?", (device_id, owner, PHONE_ROWS)).fetchone()
        if not device:
            return False
        now = time.time()
        # Bound repeated taps without needing a general broadcast endpoint.
        recent = db.execute("SELECT id FROM outbox WHERE device_id=? AND kind='test' AND expires>?", (device_id, now)).fetchone()
        if recent:
            return True
        payload = {"kind": "test", "url": "/", "tag": "kairos-test", "expires_at": now + 60}
        db.execute("INSERT INTO outbox(id,device_id,run_id,kind,payload,expires,next_attempt) VALUES(?,?,?,?,?,?,?)",
                   (uuid.uuid4().hex, device_id, "", "test", json.dumps(payload), now + 60, now))
        return True


def delivery_result(item, status, retry_after=0):
    with database() as db:
        db.execute("UPDATE devices SET last_status=?,last_delivery=? WHERE id=?", (status, time.time(), item["device_id"]))
        if status in (404, 410):
            db.execute("DELETE FROM devices WHERE id=?", (item["device_id"],))
            db.execute("DELETE FROM outbox WHERE device_id=?", (item["device_id"],))
            return
        attempts = item["attempts"] + 1
        retry = (status == 0 or status in (408, 429) or status >= 500) and attempts < 5
        state = "sent" if 200 <= status < 300 else "pending" if retry else "failed"
        delay = min(900, max(2 ** attempts * 5, retry_after))
        db.execute("UPDATE outbox SET status=?,attempts=?,next_attempt=? WHERE id=?", (state, attempts, time.time() + delay, item["id"]))


def _phones_ended(device_ids) -> None:
    for device_id in device_ids:
        phone_unregister(device_id)


# A phone that is unpaired (or whose account password changed) loses its push with it. Registered here, at the
# bottom, so the store above exists first; core/phone_devices.py imports nothing from this module.
from core import phone_devices as _phone_devices  # noqa: E402
_phone_devices.ended_listeners.append(_phones_ended)
