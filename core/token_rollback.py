"""Rolling back one Token and Context policy at a time (2.4.0 Token §6, audit row 30).

Each policy is a host feature (core/host_features.py). Switching one off returns the behaviour the plan keeps beside
it, but a policy that remembers things (what a provider thread acknowledged, what a chat was already given, what a
summary covered) must forget them too, or the old path would trust a snapshot nobody keeps up. `rollback(name)` does
both and nothing else: the setting is turned off, that policy's in-memory state is dropped, and nothing stored is
touched. Transcripts, run rows, attempt rows and saved tool results stay as they are, so usage history is kept and
every chat can be rebuilt from its authorised sources. There is never a history migration to undo.
"""
from typing import Callable

# feature -> what it remembers, as callables that forget it (all called with no argument)


def _plan():
    from services import bot_context_plan
    bot_context_plan.forget()


def _rebuild():
    from services import bot_context_rebuild
    bot_context_rebuild.forget()


def _seen():
    from services import bot_turn_context
    bot_turn_context.forget_seen()


def _reuse():
    from core import result_reuse
    result_reuse.reset()


def _prefix():
    from core import prefix_watch
    prefix_watch.reset()


def _meter():
    from services import compaction_meter
    compaction_meter.forget()


POLICIES: dict[str, tuple[Callable, ...]] = {
    "attempt_rows_live": (), "tool_result_digest": (), "tool_result_digest_more": (), "tool_result_range_merge": (),
    "skip_exact_screenshots": (), "defer_optional_tools": (), "short_routine_outcomes": (), "fit_offer": (),
    "cli_added_context": (), "scheduled_check_skip": (), "event_version_coalesce": (),
    "bot_context_shadow": (_plan,), "bot_context_delta": (_plan, _seen), "bot_context_insert_delta": (_plan, _seen),
    "bot_context_rebuild": (_rebuild, _seen), "bot_thread_reset_on_narrow": (_plan,),
    "bot_task_scoped_context": (_seen,), "result_reuse": (_reuse,), "stable_prefix_watch": (_prefix,),
    "compaction_meter_guard": (_meter,), "compaction_cancel_stale": (), "compaction_protected_facts": (),
    "compaction_fit_estimate": (), "repeat_read_guard": (), "team_token_reservations": (),
}


def rollback(name: str) -> dict:
    """Turn one policy off and drop what it remembered. Returns {feature, was_on, forgot}. Unknown name: ValueError."""
    from core import host_features, settings
    if name not in POLICIES or name not in host_features.FEATURES:
        raise ValueError(f"not a Token and Context policy: {name}")
    was_on = host_features.enabled(name)
    stored = settings.get_setting("host_features")
    stored = dict(stored) if isinstance(stored, dict) else {}
    stored[name] = False
    settings.update_settings(host_features=stored)
    for forget in POLICIES[name]:
        forget()
    return {"feature": name, "was_on": was_on, "forgot": len(POLICIES[name])}


def rollback_all() -> list[dict]:
    return [rollback(name) for name in POLICIES]
