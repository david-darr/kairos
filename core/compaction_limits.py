"""Automatic chat compaction limits shared by Settings and provider adapters."""
from core import model_catalog, settings

CLAUDE_WINDOW = 400_000
CLAUDE_RESERVE = 33_000
SOFT_PERCENT = 85
HARD_PERCENT = 95


def override():
    value = settings.get_setting("auto_compact_tokens")
    return value if type(value) is int and 100_000 <= value <= 1_000_000 else None


def claude_window(model):
    entry = model_catalog.get_model("claude_cli", model)
    return override() or (CLAUDE_WINDOW if not model or (entry and entry["context_window"] == 1_000_000) else None)


def codex_args():
    value = override()
    return ["-c", f"model_auto_compact_token_limit={value}"] if value else []


def codex_threshold(model, usable_window):
    meta = model_catalog.get_model("codex_cli", model) or {}
    # The provider's 90% default uses the nominal context, before the CLI's
    # effective-window percentage. Without the nominal value, defer to Codex.
    window = meta.get("context_window") or (500_000 if model == "gpt-6.1-sol" else None)
    if not window:
        return None
    limit = window * 9 // 10
    configured = override() or meta.get("auto_compact_token_limit")
    return min(configured or limit, limit, usable_window)


def external_threshold(model, window):
    """Prefer the matching CLI's threshold when the endpoint can fit it."""
    if not window:
        return None
    explicit = override()
    claude = model_catalog.get_model("claude_cli", (model or "").removeprefix("anthropic/"))
    if claude and claude["context_window"] == 1_000_000:
        automatic = CLAUDE_WINDOW - CLAUDE_RESERVE
    else:
        automatic = codex_threshold((model or "").removeprefix("openai/"), window)
    desired = explicit or automatic or CLAUDE_WINDOW - CLAUDE_RESERVE
    hard = window * HARD_PERCENT // 100
    return desired if desired < hard else window * SOFT_PERCENT // 100
