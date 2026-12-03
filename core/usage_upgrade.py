"""Verify retained CLI runs against their own sign-in's persisted provider traces (schema v12, once).

Three steps, so trace files are never read while the store is locked: snapshot() reads the runs and chats (under
the lock), plan() reads the trace files (no lock), apply() writes only rows and readings that are still as the
snapshot saw them (under the lock, in one transaction, with the marker). Nothing is erased: the numbers as first
recorded are kept in `legacy_usage` whenever the check replaces or withholds them.
"""
from datetime import date
import json

from core import cli_env, model_catalog, model_endpoints, provider_usage, token_usage

TOKEN_COLUMNS = ("input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "fresh_input_tokens",
                 "total_tokens")


def run_pending(stop=None):
    """The background step after startup (core/session_manager_store.py): the current account's check, if pending."""
    from core import session_manager_store as store
    if not store.usage_upgrade_pending() or (stop is not None and stop.is_set()):
        return False
    plan_ = plan(store.usage_upgrade_snapshot(), stop)
    if plan_ is None:
        return False
    return store.apply_usage_upgrade(plan_)


def upgrade(conn):
    """All three steps on one connection (tests, and a caller that already holds the store)."""
    apply(conn, plan(snapshot(conn)))


def snapshot(conn):
    runs = [dict(row) for row in conn.execute(
        "SELECT * FROM runs WHERE usage_status IS NULL AND (cost_source = 'subscription' OR endpoint_id IS NOT NULL)")]
    sessions = {session_id: json.loads(document) for session_id, document in conn.execute("SELECT id, doc FROM sessions")}
    return {"runs": runs, "sessions": sessions}


def _home(kind, endpoint):
    """The trace folder of the sign-in this connection's runs used: an added sign-in's own folder, the account's,
    or none when the connection is shared (another account's) or its sign-in is gone."""
    if endpoint.get("shared"):
        return None
    try:
        who = cli_env.account_for_endpoint(endpoint)
        return cli_env.codex_dir(who) if kind == "codex_cli" else cli_env.claude_dir(who)
    except cli_env.SignInUnavailable:
        return None


def plan(snap, stop=None):
    all_endpoints = model_endpoints.list_endpoints()
    endpoints = {ep["id"]: ep for ep in all_endpoints if ep["kind"] in ("claude_cli", "codex_cli")}
    known_ids = {ep["id"] for ep in all_endpoints}
    # Claude's per-turn totals were already the deduplicated request sums (token-usage report); only Codex's
    # recorded thread snapshots are wrong, so only Codex history is withheld until a trace confirms it. A deleted
    # connection's kind is unknown: its subscription runs are withheld unless a Claude model answered them.
    withheld = {row["id"] for row in snap["runs"] if
                (endpoints.get(row["endpoint_id"]) or {}).get("kind") == "codex_cli"
                or (row["endpoint_id"] not in known_ids and row.get("cost_source") == "subscription"
                    and not (row.get("model") or "").startswith("claude"))}
    by_session = {}
    for row in snap["runs"]:
        if row.get("session_id") and row.get("surface") == "chat" and row.get("purpose") is None:
            by_session.setdefault(row["session_id"], []).append(row)
    backfills, history, readings = [], {}, {}
    homes = {}
    for session_id, session in snap["sessions"].items():
        if stop is not None and stop.is_set():
            return None
        rows = sorted(by_session.get(session_id, []), key=lambda r: r["started_at"] or 0)
        head = session.get("context_state")
        current_endpoint = endpoints.get(session.get("model_endpoint_id"))
        for endpoint_id, endpoint in endpoints.items():
            kind = endpoint["kind"]
            thread = session.get("codex_thread_id" if kind == "codex_cli" else "claude_session_id")
            if not thread or not any(row["endpoint_id"] == endpoint_id for row in rows):
                continue
            if endpoint_id not in homes:
                homes[endpoint_id] = _home(kind, endpoint)
            if homes[endpoint_id] is None:
                continue
            path = (provider_usage.find_rollout(homes[endpoint_id], thread) if kind == "codex_cli"
                    else provider_usage.find_claude_log(homes[endpoint_id], thread))
            for row, usage, last, window in provider_usage.legacy_runs(rows, path, thread, kind):
                if row["endpoint_id"] != endpoint_id:
                    continue
                backfills.append((row, usage))
                if kind == "codex_cli":  # Claude's own counters were right and stay in token_usage's files.
                    read = usage.cache_read_tokens or 0
                    key = (endpoint_id, date.fromtimestamp(row["ended_at"]).isoformat())
                    fresh, cached = history.get(key, (0, 0))
                    history[key] = (fresh + usage.total_tokens - read, cached + read)
                if rows and row["id"] == rows[-1]["id"] and current_endpoint == endpoint and head:
                    capacity = ({"effective": window, "source": "provider_thread", "estimated": False} if window
                                else _claude_capacity(head.get("model")) if kind == "claude_cli" else None)
                    head = token_usage.build_context_state(last, capacity, head.get("model"))
                    if head:
                        head["updated_at"] = row["ended_at"]
        if current_endpoint and session.get("context_state"):
            new = head if head and head.get("measurement") == "request" else None
            readings[session_id] = (session.get("context_state"), new)
    return {"withheld": withheld, "backfills": backfills, "history": history, "readings": readings}


def _original(row):
    return json.dumps({key: row.get(key) for key in TOKEN_COLUMNS})


def apply(conn, plan_):
    conn.execute("DELETE FROM verified_usage_history")
    backfilled = set()
    for row, usage in plan_["backfills"]:
        changed = conn.execute(
            "UPDATE runs SET legacy_usage=?, input_tokens=?, output_tokens=?, cache_read_tokens=?, cache_write_tokens=?, "
            "total_tokens=?, fresh_input_tokens=?, usage_complete=1, usage_status='backfilled' "
            "WHERE id=? AND usage_status IS NULL",
            (_original(row), usage.prompt_tokens, usage.output_tokens, usage.cache_read_tokens, usage.cache_write_tokens,
             usage.total_tokens, usage.uncached_input_tokens, row["id"])).rowcount
        if changed:
            backfilled.add(row["id"])
    for row_id in plan_["withheld"] - backfilled:
        # Withheld from every total, but never erased: the numbers as recorded stay in legacy_usage.
        conn.execute(
            "UPDATE runs SET legacy_usage = json_object('input_tokens', input_tokens, 'output_tokens', output_tokens, "
            "'cache_read_tokens', cache_read_tokens, 'cache_write_tokens', cache_write_tokens, "
            "'fresh_input_tokens', fresh_input_tokens, 'total_tokens', total_tokens), "
            "input_tokens=NULL, output_tokens=NULL, cache_read_tokens=NULL, cache_write_tokens=NULL, "
            "fresh_input_tokens=NULL, total_tokens=NULL, usage_complete=0, usage_status='unverified' "
            "WHERE id=? AND usage_status IS NULL", (row_id,))
    for (endpoint_id, day), (fresh, cached) in plan_["history"].items():
        conn.execute("INSERT INTO verified_usage_history VALUES (?, ?, ?, ?)", (endpoint_id, day, fresh, cached))
    for session_id, (seen, new) in plan_["readings"].items():
        row = conn.execute("SELECT doc FROM sessions WHERE id = ?", (session_id,)).fetchone()
        if row is None:
            continue
        session = json.loads(row[0])
        if session.get("context_state") != seen:
            continue  # a reply measured it since the snapshot: that reading is the right one
        session["context_state"] = new
        conn.execute("UPDATE sessions SET doc=? WHERE id=?", (json.dumps(session, ensure_ascii=False), session_id))


def _claude_capacity(model):
    """The window Claude Code compacts in (services/chat_service.py measures the footer the same way)."""
    from core.compaction_limits import claude_window
    capacity = model_catalog.context_capacity("claude_cli", model)
    window = claude_window(model)
    if capacity and window and window < capacity["effective"]:
        capacity = {**capacity, "effective": window, "source": "claude_code_window"}
    return capacity
