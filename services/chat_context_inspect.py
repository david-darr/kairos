"""What the next request of a chat will carry, part by part (2.4.0, stage 3, context inspector data).

Read only, no model call, owner only (routes/session_routes.py GET /api/sessions/{id}/context/inspect, behind the
host feature `context_inspector`, off by default). Built from the measures chat_service already uses to fit a
request: the model's window, the fixed system prompt and tool list of a live API or local brain, the transcript a
fresh connection would replay (after compaction) and what of it would be left out, the provider thread a CLI brain
keeps, the bot resources plan (bot_context_plan, when its shadow is on), and the saved tool results the chat can
re-read. Sizes are characters; tokens are characters over four and always labelled as an estimate. A part that
cannot be measured says so instead of showing 0.
"""
import copy
from typing import Optional

from core import model_endpoints
from core.session_manager import sent_text, session_manager

CHARS_PER_TOKEN = 4


def _estimate(chars: Optional[int]) -> Optional[dict]:
    if chars is None:
        return None
    return {"chars": chars, "tokens": chars // CHARS_PER_TOKEN, "estimated": True}


def _conversation(session: dict):
    """The prior conversation a brain would get, without writing anything. A bot chat whose message tree has not
    been upgraded yet would be upgraded (and saved) by effective_messages, so it is left unmeasured instead."""
    if session.get("agent_id"):
        from core import bot_message_tree as tree
        if tree.upgrade(copy.deepcopy(session)):
            return None, "measured after this bot chat's next turn (its message history is upgraded then)"
    try:
        return session_manager.effective_messages(session["id"]), None
    except ValueError:
        return None, "this chat's message history could not be read"


CLI_KINDS = ("claude_cli", "codex_cli", "antigravity_cli")


def _added_by_kairos(session: dict, messages: list) -> dict:
    """Audit row 7 (host feature cli_added_context): on a CLI route, what Kairos put into messages beyond the person's
    words (attachment notes, reference context, bot resources, goal notes), kept apart from what the provider
    reported. The CLI's own instructions and tools are inside the provider's totals and are never estimated here, and
    nothing is subtracted from them."""
    from core import session_manager_store as store, session_usage
    added = sum(max(0, len(sent_text(m)) - len(m.get("content") or "")) for m in messages if m.get("role") == "user")
    rows = store.session_runs(session["id"])
    whole = session_usage.totals([r for r in rows if r.get("surface") == "chat"])
    return {"part": "added by Kairos", "size": _estimate(added), "measured": bool(messages),
            "messages_with_additions": sum(1 for m in messages if m.get("role") == "user"
                                           and len(sent_text(m)) > len(m.get("content") or "")),
            "provider_reported": {k: whole.get(k) for k in ("runs", "reported_runs", "partial_runs", "input_tokens",
                                                            "fresh_input_tokens", "cache_read_tokens", "output_tokens")},
            "note": "what Kairos added to your messages, estimated from the text it sent; the provider's own totals "
                    "(which also hold the CLI's own instructions and tools) are shown apart and are not reduced by it"}


def _result_groups(saved: list) -> list:
    """The three biggest kinds of saved result, by how many there are: the first word of each result's name (audit
    rows 3 and 31, the result strip). Counts only: a result's size is not recorded with it, so none is shown."""
    import re
    counts: dict = {}
    for f in saved:
        word = (re.split(r"[^A-Za-z]+", str(f.get("name") or "").strip())[0] or "other").lower()[:40]
        counts[word] = counts.get(word, 0) + 1
    return [{"label": k, "count": v} for k, v in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:3]]


def inspect(session: dict, fixed: int = 0) -> dict:
    """fixed: chat_service._fixed_prompt_chars, read by the caller on the event loop, where the live brain is
    changed, rather than from this worker thread."""
    from services import bot_context_plan, chat_service
    sid = session["id"]
    endpoint = model_endpoints.get_endpoint(session.get("model_endpoint_id") or "") or {}
    kind = endpoint.get("kind")
    window = chat_service._model_window_tokens(endpoint, sid) if endpoint else None
    messages, unread = _conversation(session)
    measured = messages is not None
    messages = messages or []
    lines = [f'{m["role"]}: {sent_text(m)}' for m in messages]
    history_chars = sum(len(line) + 2 for line in lines)
    budget = chat_service._replay_budget_chars(endpoint, sid) if endpoint else None
    omitted = chat_service._fit_replay(messages, budget)[1] if budget and messages else 0
    compactions = session.get("compactions") or []
    thread = {"claude_cli": bool(session.get("claude_session_id")),
              "codex_cli": bool(session.get("codex_thread_id"))}.get(kind)
    parts = [
        {"part": "system prompt and tools",
         **({"size": _estimate(fixed), "measured": True} if fixed else
            {"size": None, "measured": False,
             "reason": "measured only while an API or local model is connected" if kind in ("api", "local")
             else "kept by the provider's own tool, not measured here"})},
        {"part": "conversation", "messages": len(messages) if measured else None,
         "size": _estimate(history_chars) if measured else None, "measured": measured,
         **({} if measured else {"reason": unread}),
         "replay_budget": _estimate(budget), "left_out_if_replayed": omitted if measured else None,
         "compactions": len(compactions),
         "compacted_through": compactions[-1].get("through_index") if compactions else None},
    ]
    if thread is not None:
        parts.append({"part": "provider thread", "resumes": thread,
                      "note": "the provider keeps this chat's earlier turns; Kairos sends only what is new"
                      if thread else "no thread to resume: the next turn starts from the saved conversation"})
    if session.get("agent_id"):
        plans = bot_context_plan.latest(sid)
        parts.append({"part": "bot resources", **(
            {"last_plan": plans[-1]} if plans else
            {"last_plan": None, "reason": "no plan recorded" if bot_context_plan.enabled()
             else "the per-section plan is off on this Kairos"})})
    from core import host_features
    if host_features.enabled("stable_prefix_watch") and kind in ("api", "local"):
        from core import prefix_watch
        watched = prefix_watch.stats(sid)
        parts.append({"part": "stable request start", **(watched or {"requests": 0}),
                      "note": "how often the cached start of the request (system text, then tools) changed"})
    if kind in CLI_KINDS and host_features.enabled("cli_added_context"):
        parts.append(_added_by_kairos(session, messages if measured else []))
    from services import compaction_meter
    if compaction_meter.enabled():
        waste = compaction_meter.stats(sid)
        parts.append({"part": "discarded summaries", **waste,
                      "note": "summaries written ahead and thrown away; tokens are the provider's own figures, and "
                              "tokens_unknown counts discards whose run reported none"})
    saved = [f for f in session.get("chat_files") or [] if f.get("origin") == "tool_result"]
    parts.append({"part": "saved tool results", "count": len(saved), "groups": _result_groups(saved),
                  "note": "full results the model can read again with read_tool_result; not sent unless read"})
    return {"session_id": sid, "model": {"kind": kind, "model": session.get("model_override") or endpoint.get("model"),
                                         "window_tokens": window},
            "parts": parts, "context_state": session.get("context_state"), "estimated": True}
