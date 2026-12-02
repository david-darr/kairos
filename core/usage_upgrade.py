"""Verify retained CLI runs against their own account's persisted provider traces."""
from datetime import date
import json

from core import cli_env, model_catalog, model_endpoints, provider_usage, token_usage


def upgrade(conn):
    conn.execute("DELETE FROM verified_usage_history")
    cli_kinds = {"claude_cli", "codex_cli"}
    all_endpoints = model_endpoints.list_endpoints()
    endpoints = {ep["id"]: ep for ep in all_endpoints if ep["kind"] in cli_kinds}
    known_ids = {ep["id"] for ep in all_endpoints}
    # Claude's per-turn totals were already the deduplicated request sums (token-usage report); only Codex's
    # recorded thread snapshots are wrong, so only Codex history is withheld until a trace confirms it.
    for (removed,) in conn.execute("SELECT DISTINCT endpoint_id FROM runs WHERE cost_source = 'subscription'"):
        if removed and removed not in known_ids:
            conn.execute("UPDATE runs SET usage_status='unverified', usage_complete=0 WHERE endpoint_id=? "
                         "AND (model IS NULL OR model NOT LIKE 'claude%')", (removed,))
    for endpoint_id, endpoint in endpoints.items():
        if endpoint["kind"] == "codex_cli":
            conn.execute("UPDATE runs SET usage_status='unverified', usage_complete=0 WHERE endpoint_id=?", (endpoint_id,))
    for session_id, document in conn.execute("SELECT id, doc FROM sessions"):
        session = json.loads(document)
        rows = [dict(row) for row in conn.execute(
            "SELECT * FROM runs WHERE session_id = ? AND surface = 'chat' AND purpose IS NULL ORDER BY started_at",
            (session_id,))]
        head = session.get("context_state")
        current_endpoint = endpoints.get(session.get("model_endpoint_id"))
        for endpoint_id, endpoint in endpoints.items():
            if endpoint.get("shared"):
                continue
            kind = endpoint["kind"]
            thread = session.get("codex_thread_id" if kind == "codex_cli" else "claude_session_id")
            if not thread or not any(row["endpoint_id"] == endpoint_id for row in rows):
                continue
            path = (provider_usage.find_rollout(cli_env.codex_dir(), thread) if kind == "codex_cli"
                    else provider_usage.find_claude_log(cli_env.claude_dir(), thread))
            for row, usage, last, window in provider_usage.legacy_runs(rows, path, thread, kind):
                if row["endpoint_id"] != endpoint_id:
                    continue
                conn.execute(
                    "UPDATE runs SET input_tokens=?, output_tokens=?, cache_read_tokens=?, cache_write_tokens=?, "
                    "total_tokens=?, fresh_input_tokens=?, usage_complete=1, usage_status='backfilled' WHERE id=?",
                    (usage.prompt_tokens, usage.output_tokens, usage.cache_read_tokens, usage.cache_write_tokens,
                     usage.total_tokens, usage.uncached_input_tokens, row["id"]),
                )
                read = usage.cache_read_tokens or 0
                if kind == "codex_cli":  # Claude's own counters were right and stay in token_usage's files.
                    conn.execute(
                        "INSERT INTO verified_usage_history VALUES (?, ?, ?, ?) ON CONFLICT(endpoint_id, day) DO UPDATE SET "
                        "fresh_tokens = fresh_tokens + excluded.fresh_tokens, cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens",
                        (endpoint_id, date.fromtimestamp(row["ended_at"]).isoformat(), usage.total_tokens - read, read),
                    )
                if rows and row["id"] == rows[-1]["id"] and current_endpoint == endpoint and head:
                    capacity = ({"effective": window, "source": "provider_thread", "estimated": False} if window
                                else _claude_capacity(head.get("model")) if kind == "claude_cli" else None)
                    head = token_usage.build_context_state(last, capacity, head.get("model"))
                    if head:
                        head["updated_at"] = row["ended_at"]
        if current_endpoint and session.get("context_state"):
            session["context_state"] = head if head and head.get("measurement") == "request" else None
            conn.execute("UPDATE sessions SET doc=? WHERE id=?", (json.dumps(session, ensure_ascii=False), session_id))
    conn.execute("UPDATE runs SET input_tokens=NULL, output_tokens=NULL, cache_read_tokens=NULL, "
                 "cache_write_tokens=NULL, fresh_input_tokens=NULL, total_tokens=NULL WHERE usage_status='unverified'")


def _claude_capacity(model):
    """The window Claude Code compacts in (services/chat_service.py measures the footer the same way)."""
    from core.compaction_limits import claude_window
    capacity = model_catalog.context_capacity("claude_cli", model)
    window = claude_window(model)
    if capacity and window and window < capacity["effective"]:
        capacity = {**capacity, "effective": window, "source": "claude_code_window"}
    return capacity
