"""What Claude Code and Codex chats can honestly say about their context, beyond the total (R2, 2026-12-06).

Neither engine is built like a local or API chat, where Kairos holds the whole request and can measure every part
(core/context_breakdown.py). What each one reports:

- Claude Code: the Agent SDK's `ClaudeSDKClient.get_context_usage()` (the CLI's `/context`) answers with token counts
  by category (system prompt, tools, memory files, messages, ...), the window and the autocompact threshold
  (claude_agent_sdk/types.py ContextUsageResponse). Those categories are shown as the engine reports them.
- Codex: `token_count` events carry the last request's usage, the thread's total and `model_context_window` (read in
  core/codex_brain.py and core/provider_usage.py). Nothing by part. Its chat shows the total, the window, and what
  Kairos itself sends.

What Kairos itself sends is measured here: its instructions (characters counted exactly; tokens at about four
characters each, marked as an estimate) and, for Claude Code, its own tool server's tokens as the engine reports
them. The rest is never split by guess.

The reading is stored with the chat's context state (services/chat_service.py _record_turn_telemetry) as
`engine_parts`, `engine_total_tokens` and `kairos_parts`, and reaches the Session Rail and Chat details through the
same /context, /rail and /usage answers.
"""
import logging
import math
import re
from typing import Optional

logger = logging.getLogger(__name__)

CHARS_PER_TOKEN = 4
# Categories Claude Code lists that are not content in the window: the room still free and the room kept for compaction.
_NOT_CONTENT = {"free space", "autocompact buffer", "compact buffer"}
KAIROS_TOOL_SERVER = "hive_mind"


def _tokens(value) -> Optional[int]:
    return value if type(value) is int and value >= 0 else None


def claude_report(response) -> Optional[dict]:
    """The engine's own reading from a `get_context_usage()` answer, or None when it is not the shape the SDK documents
    (never a partial guess). Deferred categories are not in the window and are left out."""
    if not isinstance(response, dict) or not isinstance(response.get("categories"), list):
        return None
    total = _tokens(response.get("totalTokens"))
    if total is None:
        return None
    parts = []
    for category in response["categories"]:
        if not isinstance(category, dict) or category.get("isDeferred") or category.get("kind") in ("free", "buffer", "deferred"):
            continue
        name, tokens = category.get("name"), _tokens(category.get("tokens"))
        if not isinstance(name, str) or not name.strip() or name.strip().lower() in _NOT_CONTENT or not tokens:
            continue
        key = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_") or "part"
        parts.append({"key": key, "label": name.strip(), "tokens": tokens, "estimated": False})
    ours = [tool.get("tokens") for tool in response.get("mcpTools") or []
            if isinstance(tool, dict) and tool.get("serverName") == KAIROS_TOOL_SERVER and tool.get("isLoaded", True)]
    tool_tokens = sum(t for t in ours if type(t) is int and t >= 0) if ours else None
    return {"parts": parts, "total_tokens": total, "kairos_tool_tokens": tool_tokens}


def instructions_part(text) -> Optional[dict]:
    """Kairos's own instructions to the engine, measured: exact characters, tokens at about four characters each."""
    if not isinstance(text, str) or not text.strip():
        return None
    return {"key": "kairos_instructions", "label": "Kairos instructions", "chars": len(text),
            "tokens": math.ceil(len(text) / CHARS_PER_TOKEN), "estimated": True}


def for_brain(brain) -> dict:
    """The fields to store with a Claude Code or Codex chat's context reading; empty for any other brain or when
    nothing could be read. A reading that cannot be taken leaves its fields out, it never fills them with a guess."""
    out = {}
    report = getattr(brain, "context_report", None)
    if isinstance(report, dict) and report.get("parts"):
        out["engine_parts"] = report["parts"]
        out["engine_total_tokens"] = report.get("total_tokens")
    sent = []
    describe = getattr(brain, "kairos_instructions", None)
    if callable(describe):
        try:
            part = instructions_part(describe())
        except Exception:
            logger.exception("could not measure Kairos's instructions")
            part = None
        if part:
            sent.append(part)
    tool_tokens = report.get("kairos_tool_tokens") if isinstance(report, dict) else None
    if tool_tokens:
        sent.append({"key": "kairos_tools", "label": "Kairos tools", "tokens": tool_tokens, "estimated": False})
    if sent:
        out["kairos_parts"] = sent
    return out
