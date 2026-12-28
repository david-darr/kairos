"""What is happening to each file a chat turn writes (2.4.0, Chat §2, host feature chat_file_status, on by default).

One Tracker per live turn, fed only by that turn's own events (services/chat_live.py): a file tool starting and
finishing, the workspace's receipt of a confirmed write, and a check command starting and finishing. It says nothing
it has not seen:

    writing      a file tool was called (the row is named by the tool's target, a basename, or "" when unknown)
    saved        the workspace confirmed the write (chat_workspace.note_write): the row now has its root and path
    unchanged    the tool finished well and the workspace found nothing new on disk
    not_saved    the tool failed
    checking     a check command started after the save (a test, lint, type or build command, by its words)
    passed       that command finished well
    failed       that command finished badly
    interrupted  the turn ended while the tool was still writing

"passed" means the command the model ran exited well, nothing more; the row names the step (`check`) so a viewer can
open it. A file saved again goes back to saved: an earlier result no longer describes it. A turn that ends while a
check runs leaves its files saved. Follow: each change names the row to `reveal` only on a confirmed write, never
because a file was mentioned; whether to follow is the viewer's own setting (the chat's Follow preference, off until
the person turns it on: session_manager.set_workspace_follow).
"""
from __future__ import annotations

import re
from typing import Optional

MAX_ROWS = 1000     # as many files as a turn's changes list (chat_workspace.MAX_CHANGES)
CHECK_KINDS = ("terminal",)
CHECK_NAMES = ("run_code",)
# A command that checks work, by its own words. Anything else that runs after a save (ls, git status) is not a check.
CHECK = re.compile(
    r"(?:^|[\s;&|(/\\'\"])(?:pytest|unittest|jest|vitest|mocha|tox|nox|ruff|flake8|pylint|mypy|pyright|eslint|tsc|"
    r"py_compile|ctest|phpunit|rspec|shellcheck)\b"
    r"|\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|lint|build|check|typecheck)\b"
    r"|\b(?:cargo|go|dotnet|mvn|gradle|gradlew|make|swift|deno)\s+(?:test|check|build|vet|clippy|verify|lint)\b"
    r"|\bnode\s+--(?:check|test)\b|\btest_\w+\.(?:py|cjs|js|mjs|ts)\b|\bpython\S*\s+-m\s+(?:pytest|unittest|compileall)\b",
    re.IGNORECASE)
TERMINAL = ("saved", "unchanged", "not_saved", "passed", "failed", "interrupted")


def enabled() -> bool:
    try:
        from core import host_features
        return host_features.enabled("chat_file_status")
    except Exception:
        return False


def is_check(step: dict) -> bool:
    if step.get("kind") not in CHECK_KINDS and str(step.get("name") or "").removeprefix("mcp__hive_mind__") not in CHECK_NAMES:
        return False
    return bool(CHECK.search(str(step.get("summary") or "")))


def _basename(target) -> str:
    text = str(target or "")
    if not text or "\n" in text or len(text) > 1024:
        return ""
    return re.split(r"[\\/]", text.rstrip("\\/"))[-1][:255]


class Tracker:
    def __init__(self):
        self.rows: dict[str, dict] = {}
        self.seq = 0

    def _change(self, rows=(), closed=(), reveal=None) -> Optional[dict]:
        if not rows and not closed:
            return None
        self.seq += 1
        return {"seq": self.seq, "files": [dict(row) for row in rows], "closed": list(closed), "reveal": reveal}

    def step(self, step: dict) -> Optional[dict]:
        """A tool_step of the turn (chat_service's projection: phase, id, name, kind, summary, ok)."""
        call, started = step.get("id"), step.get("phase") == "started"
        if not call:
            return None
        if step.get("kind") == "edit":
            key = f"call:{call}"
            if started:
                if len(self.rows) >= MAX_ROWS:
                    return None
                self.rows[key] = {"key": key, "root": None, "path": None, "name": _basename(step.get("summary")),
                                  "status": "writing", "call": call, "check": None}
                return self._change([self.rows[key]])
            row = self.rows.get(key)
            if row is None or row["status"] != "writing":
                return None   # the workspace's receipt already closed it
            row["status"] = "unchanged" if step.get("ok") else "not_saved"
            return self._change([row])
        if started and is_check(step):
            rows = [row for row in self.rows.values() if row["status"] == "saved"]
            for row in rows:
                row.update(status="checking", check=call)
            return self._change(rows)
        if not started:
            rows = [row for row in self.rows.values() if row["status"] == "checking" and row["check"] == call]
            for row in rows:
                row["status"] = "passed" if step.get("ok") else "failed"
            return self._change(rows)
        return None

    def saved(self, paths) -> Optional[dict]:
        """The workspace confirmed these writes: [{root, path, revision?}] from a workspace_changed packet."""
        rows, closed, reveal = [], [], None
        for item in paths or ():
            root, path = item.get("root"), item.get("path")
            if not path:
                continue
            name = _basename(path)
            pending = next((key for key, row in self.rows.items()
                            if row["status"] == "writing" and row["name"] in (name, "")), None)
            call = self.rows.pop(pending)["call"] if pending else None
            if pending:
                closed.append(pending)
            key = f"{root}:{path}"
            if key not in self.rows and len(self.rows) >= MAX_ROWS:
                continue
            row = self.rows[key] = {"key": key, "root": root, "path": path, "name": name, "status": "saved",
                                    "call": call or (self.rows.get(key) or {}).get("call"), "check": None}
            if item.get("revision") is not None:
                row["revision"] = item["revision"]
            rows.append(row)
            reveal = {"root": root, "path": path}
        return self._change(rows, closed, reveal)

    def end(self) -> Optional[dict]:
        """The turn is over, however it ended."""
        rows = []
        for row in self.rows.values():
            if row["status"] == "writing":
                row["status"] = "interrupted"
                rows.append(row)
            elif row["status"] == "checking":
                row.update(status="saved", check=None)
                rows.append(row)
        return self._change(rows)

    def snapshot(self) -> dict:
        return {"seq": self.seq, "files": [dict(row) for row in self.rows.values()]}
