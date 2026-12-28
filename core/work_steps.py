"""A reply's work strip (chat workspace A2, 2026-12-04): the steps a turn took, kept on the reply as `work`.

Names, kinds, targets and outcomes only, never what a tool returned (a result stays in the run's own timeline, which the
strip reads when a step is opened). `kind_of` is the one place that sorts a tool by name, for the live feed and the saved
reply alike. `answer_from` is the character where the reply's final answer starts: the text before it is the model's
working notes between tools, which the screen folds into the strip. The stored reply text is never changed.
"""
from __future__ import annotations

from typing import Callable, Optional

from core import quiet_steps

MAX_STEPS = 100
TARGET = 160
NAME = 80

# Antigravity's names for steps the other command lines have too, for whatever judges a step by its name (the approval classes in
# core/bot_policy.py know Claude's).
AS_CLAUDE = {"grep_search": "Grep", "write_to_file": "Write", "replace_file_content": "Edit", "multi_replace_file_content": "MultiEdit"}
TERMINAL = quiet_steps.SHELL
EDIT = {"edit", "write", "multiedit", "notebookedit", "apply_patch", "edit_file", "write_file", "create_file", "replace_in_file",
        "write_to_file", "replace_file_content", "multi_replace_file_content"}
READ = {"read", "glob", "grep", "ls", "read_file", "list_dir", "list_files", "list_directory", "find_files", "search_files",
        "view_file", "grep_search", "find_by_name"}
SEARCH = {"websearch", "web_search", "search_web"}
WEB = {"webfetch", "web_fetch", "fetch_url", "http_get", "fetch", "read_url_content"}
SKILLS = {"skill", "use_skill", "load_skill"}


def kind_of(name: Optional[str]) -> str:
    """terminal, edit, read, search, web, browser, computer, memory, skills, agent or other. A connector's call is
    'connector' (the caller knows, from core/connector_products.chip_for)."""
    text = str(name or "").strip()
    if text.startswith("mcp__"):
        server, _, tool = text[5:].partition("__")
        text = tool if server == "hive_mind" and tool else text
    low = text.lower()
    if low in TERMINAL:
        return "terminal"
    if low in EDIT:
        return "edit"
    if low in READ:
        return "read"
    if low in SEARCH:
        return "search"
    if low in WEB:
        return "web"
    if low in SKILLS or "skill" in low:
        return "skills"
    if "browser" in low:
        return "browser"
    if low == "computer" or low.endswith("__computer"):
        return "computer"
    if any(word in low for word in ("note", "memory", "remember", "recall", "vault")):
        return "memory"
    if low in ("task", "agent", "start_chat", "message_chat") or low.startswith("spawn"):
        return "agent"
    return "other"


def answer_start(text: str, marks: list[int]) -> int:
    """Where the final answer starts in `text`, given the reply-text length at each tool step (`marks`): after the last
    tool call. A reply that ended on a tool call has nothing after it, so its last non-empty stretch of text (the one
    between the previous two marks) is the answer and everything before that is working notes."""
    size = len(text)
    cuts = sorted({min(max(int(m), 0), size) for m in marks})
    if not cuts:
        return 0
    edges = [0, *cuts, size]
    for start, end in zip(reversed(edges[:-1]), reversed(edges[1:])):
        if text[start:end].strip():
            return start
    return size


def build(timeline: list[dict], chars_at: dict, reply: str, target_of: Callable[[str], str],
          chip_of: Callable[[str, str], Optional[dict]], times: bool = False, quiet: Optional[dict] = None) -> dict:
    """The `work` field for a finished (or stopped) reply, or {} when it made no tool call. `timeline` is the run's
    kept steps, `chars_at` the reply length at each, `target_of(detail)` the short target of a call's input, and
    `chip_of(name, detail)` the connector chip a call earns, if any. `times` (host feature step_times) adds each step's
    started_at and ended_at, Unix seconds; ended_at is None for a call that never finished. Steps a chat never shows are
    left out (core/quiet_steps.py; `quiet` is the turn's own verdicts), but still end the working notes before them."""
    marks = [chars_at[step["at"]] for step in timeline or []
             if step.get("kind") in ("tool_started", "tool_finished") and step.get("at") in chars_at]
    timeline = quiet_steps.visible(timeline, quiet)
    steps, first, last = [], None, 0.0
    for index, step in enumerate(timeline):
        if step.get("kind") != "tool_started":
            continue
        name = str(step.get("name") or "")
        done = next((s for s in timeline[index + 1:] if s.get("kind") == "tool_finished" and s.get("name") == step.get("name")), None)
        chip = chip_of(name, step.get("detail"))
        record = {"name": name[:NAME], "kind": "connector" if chip else kind_of(name),
                  "target": str(target_of(step.get("detail") or "") or "")[:TARGET], "ok": done.get("ok") if done else None,
                  "seconds": done.get("seconds") if done else None, "at": step.get("at")}
        if chip:
            record["chip"] = chip
        if times:
            record.update(started_at=step.get("at"), ended_at=done.get("at") if done else None)
        if len(steps) < MAX_STEPS:
            steps.append(record)
        at = step.get("at") or 0.0
        first = at if first is None else min(first, at)
        last = max(last, at + float((done or {}).get("seconds") or 0))
    if not steps:
        return {}
    return {"steps": steps, "more": max(0, sum(1 for s in timeline if s.get("kind") == "tool_started") - len(steps)),
            "seconds": round(max(0.0, last - first), 1) if first is not None else None, "answer_from": answer_start(reply, marks)}
