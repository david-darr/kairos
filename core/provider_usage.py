"""Read request usage without treating a thread counter as a model request."""
from datetime import datetime
import json
from pathlib import Path
from uuid import UUID

from core import runs


def _session_file(home, session_id, pattern):
    try:
        UUID(session_id)
        paths = list(Path(home).glob(pattern.format(session_id)))
    except (ValueError, TypeError, AttributeError, OSError):
        return None
    return paths[0] if len(paths) == 1 else None


def find_rollout(home, thread_id):
    return _session_file(home, thread_id, "sessions/*/*/*/rollout-*-{}.jsonl")


def find_claude_log(home, session_id):
    return _session_file(home, session_id, "projects/*/{}.jsonl")


def event_time(event):
    try:
        return datetime.fromisoformat(event["timestamp"].replace("Z", "+00:00")).timestamp()
    except (ValueError, KeyError, TypeError, AttributeError, OverflowError):
        return None


def claude_requests(events, session_id):
    messages = {}
    for event in events:
        if event.get("type") != "assistant" or event.get("sessionId") != session_id or event.get("isSidechain"):
            continue
        message = event.get("message")
        if isinstance(message, dict) and message.get("id") and runs.normalize_usage(message.get("usage")):
            messages[message["id"]] = (event_time(event), message["usage"])
    return list(messages.values())


def legacy_runs(rows, path, thread_id, kind):
    """Only repair finished runs with an unambiguous trace interval and matching old totals."""
    events = rollout_events(path)
    window_readings = []
    if kind == "claude_cli":
        requests = [(at, raw, None) for at, raw in claude_requests(events, thread_id)]
    else:
        def with_time():
            for event in events:
                window = codex_window(event)
                if window:
                    window_readings.append((event_time(event), window))
                if event.get("type") == "token_usage_record" and isinstance(event.get("payload"), dict):
                    yield {**event, "payload": {**event["payload"], "recorded_at": event_time(event)}}
        requests = [(record["recorded_at"], record["usage"], record)
                    for record in codex_requests(with_time(), thread_id)]
    for row in rows:
        if row["outcome"] != "finished" or row["started_at"] is None or row["ended_at"] is None:
            continue
        start, end = row["started_at"], row["ended_at"]
        if any(other["id"] != row["id"] and other["started_at"] is not None and other["ended_at"] is not None
               and other["started_at"] <= end and other["ended_at"] >= start for other in rows):
            continue
        matched = [(raw, record) for at, raw, record in requests if at is not None and start <= at <= end]
        if not matched:
            continue
        last, record = matched[-1]
        if kind == "codex_cli":
            # Never accept a subset of a turn that happened to fall inside the run.
            turns = {r["turn_id"] for _, r in matched if r.get("turn_id")}
            if not turns or any(r.get("turn_id") in turns and (at is None or not start <= at <= end) for at, _, r in requests):
                continue
            verified = codex_total([r for _, r in matched])
            old = runs.normalize_usage(record.get("thread_token_usage"))
        else:
            old = verified = runs.total(runs.normalize_usage(raw) for raw, _ in matched)
        if verified and any(_matches_row(usage, row) for usage in (old, verified)):
            measured_windows = [window for at, window in window_readings if at is not None and start <= at <= end]
            yield row, verified, last, measured_windows[-1] if measured_windows else None


def _matches_row(usage, row):
    return usage is not None and all(getattr(usage, field) == row[column] for field, column in (
        ("prompt_tokens", "input_tokens"), ("output_tokens", "output_tokens"),
        ("total_tokens", "total_tokens"), ("cache_read_tokens", "cache_read_tokens"),
    ))


def rollout_events(path, offset=0):
    if path is None:
        return
    try:
        with path.open("rb") as source:
            source.seek(offset)
            for line in source:
                try:
                    item = json.loads(line)
                except (ValueError, UnicodeError):
                    continue
                if isinstance(item, dict):
                    yield item
    except OSError:
        return


def codex_requests(events, thread_id):
    """Yield each Codex 0.162+ request once, in recorded order."""
    seen = set()
    for event in events:
        if event.get("type") != "token_usage_record":
            continue
        record = event.get("payload")
        if not isinstance(record, dict) or record.get("thread_id") != thread_id:
            continue
        response = record.get("response_id")
        raw = record.get("usage")
        if not isinstance(response, str) or not response or response in seen or not isinstance(raw, dict):
            continue
        if not all(type(raw.get(key)) is int and raw[key] >= 0 for key in ("input_tokens", "output_tokens")):
            continue
        seen.add(response)
        yield record


def codex_window(event):
    if event.get("type") == "event_msg":
        payload = event.get("payload") or {}
        if isinstance(payload, dict) and payload.get("type") == "token_count":
            info = payload.get("info") or {}
            window = info.get("model_context_window")
            if type(window) is int and window > 0:
                return window
    return None


def codex_occupancy(raw):
    """Codex's recomputed count after installing compacted history.

    The engine encodes it in last.totalTokens while clearing the billed
    input/output fields. It is a local provider estimate.
    """
    if raw.get("input_tokens") == 0 and raw.get("output_tokens") == 0:
        size = raw.get("total_tokens")
        if type(size) is int and size > 0:
            return size
    return None


def codex_wire(raw):
    """App-server's camel-case TokenUsageBreakdown."""
    return {wire: raw[key] for key, wire in (
        ("inputTokens", "input_tokens"), ("outputTokens", "output_tokens"),
        ("cachedInputTokens", "cached_input_tokens"), ("cacheWriteInputTokens", "cache_write_input_tokens"),
        ("totalTokens", "total_tokens"),
    ) if type(raw.get(key)) is int and raw[key] >= 0}


def codex_total(records):
    """Sum distinct response IDs and reconcile against each structured turn total."""
    per_turn = {}
    for record in records:
        key = record.get("turn_id")
        if not key:
            return None
        per_turn.setdefault(key, []).append(record)
    totals = []
    for group in per_turn.values():
        measured = runs.total(runs.normalize_usage(record["usage"]) for record in group)
        reported = runs.normalize_usage(group[-1].get("turn_token_usage"))
        if not same_usage(measured, reported):
            return None
        totals.append(measured)
    return runs.total(totals)


def same_usage(left, right):
    return left is not None and right is not None and all(
        getattr(left, key) == getattr(right, key)
        for key in ("prompt_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "total_tokens")
    )


CLAUDE_MODEL_TOKEN_FIELDS = {
    "inputTokens": "input_tokens",
    "cacheReadInputTokens": "cache_read_input_tokens",
    "cacheCreationInputTokens": "cache_creation_input_tokens",
    "outputTokens": "output_tokens",
}


def claude_model_snapshot(model_usage):
    """The CLI's cumulative modelUsage counters (also used in its cost-state records)."""
    if not isinstance(model_usage, dict):
        return None
    snapshot = {}
    for model, usage in model_usage.items():
        if not isinstance(usage, dict):
            return None
        counts = {key: usage.get(wire) for wire, key in CLAUDE_MODEL_TOKEN_FIELDS.items()}
        if any(type(value) is not int or value < 0 for value in counts.values()):
            return None
        snapshot[model] = counts
    return snapshot


def claude_resume_snapshot(path, session_id):
    """A resumed CLI can restore the prior process's counters from its transcript."""
    if path is None:
        return None
    snapshot = {}
    try:
        with path.open("rb") as stream:
            for line in stream:
                if b'"cost-state"' not in line:
                    continue
                event = json.loads(line)
                if event.get("type") == "cost-state" and event.get("sessionId") == session_id:
                    snapshot = claude_model_snapshot(event.get("modelUsage"))
    except (OSError, ValueError, AttributeError):
        return None
    return snapshot


def claude_model_delta(previous, current):
    if previous is None or current is None or previous.keys() - current.keys():
        return None
    delta = dict.fromkeys(CLAUDE_MODEL_TOKEN_FIELDS.values(), 0)
    for model, counts in current.items():
        prior = previous.get(model, {})
        for key, value in counts.items():
            change = value - prior.get(key, 0)
            if change < 0:
                return None
            delta[key] += change
    return runs.normalize_usage(delta) if any(delta.values()) else None


def usage_covers(total, known):
    """Check every reported component before replacing a measured total."""
    return known is None or all(
        (getattr(total, key) or 0) >= (getattr(known, key) or 0)
        for key in ("prompt_tokens", "uncached_input_tokens", "cache_read_tokens", "cache_write_tokens",
                    "output_tokens", "total_tokens")
    )
