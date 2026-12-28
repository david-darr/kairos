"""One plain answer from a model connection, recorded as a side run: Studio's Ask Kairos, a style from a brief, a bot from one
sentence; `Words`: shortening a chat and the summary of a spoken stretch. The model writes text and does nothing else, whichever
connection it is, so a model that cannot use tools does this work too.

What it reads may hold other people's words (a video's transcript, a mail), so none of the four ways has a tool: Claude, a key and a
local model as in services/bot_side_jobs.py (no tool, no settings of the person's, one turn), Codex with its own tools switched off
(core/codex_frames.py), Antigravity ended at the first tool it reaches for (core/antigravity_frames.py)."""
from __future__ import annotations

import asyncio
import tempfile
from typing import Optional

TIMEOUT = 900       # a whole film's plan at a high thinking level takes minutes
SYSTEM = "Answer in text, from the message alone."


async def ask(endpoint: dict, text: str, purpose: str, effort: Optional[str] = None) -> str:
    """`endpoint["model"]`: the model within the connection. `effort`: a level it offers, None sends none."""
    from core import runs
    model = endpoint.get("model") or None
    with runs.SideRun(purpose, endpoint=endpoint, model=model) as side:
        async with asyncio.timeout(TIMEOUT):
            reply, usage = await _way(endpoint)(endpoint, model, text, effort)
        if usage:
            side.usage(usage)
        side.text(reply)
    return reply


class Words:
    """The same answers for a caller that drives a brain (runs.side_call records them). Every message stands alone."""

    def __init__(self, endpoint: dict):
        self.endpoint, self.model, self.last_usage = endpoint, endpoint.get("model") or None, None

    async def connect(self) -> None:
        pass

    async def disconnect(self) -> None:
        pass

    async def run_turn(self, text: str) -> str:
        reply, self.last_usage = await _way(self.endpoint)(self.endpoint, self.model, text, None)
        return reply


def _way(endpoint):
    return {"claude_cli": _claude, "codex_cli": _codex, "antigravity_cli": _antigravity}.get(endpoint["kind"], _provider)


async def _claude(endpoint, model, text, effort):
    from core import claude_cli, cli_env
    from services import bot_side_jobs
    return await bot_side_jobs._run_claude(model, text, SYSTEM, TIMEOUT, cli_env.account_for_endpoint(endpoint), effort=effort,
                                           cli_path=claude_cli.preferred_cli_path(), extra_args={"no-session-persistence": None})


async def _provider(endpoint, model, text, effort):
    from services import bot_side_jobs
    return await bot_side_jobs._run_api(endpoint, model, text, SYSTEM, TIMEOUT)     # these offer no thinking level


async def _codex(endpoint, model, text, effort):
    from core import codex_frames
    with tempfile.TemporaryDirectory(prefix="kairos-answer-", ignore_cleanup_errors=True) as folder:
        return await codex_frames.answer(endpoint, model, text, folder, effort)


async def _antigravity(endpoint, model, text, effort):
    from core import antigravity_frames
    return await antigravity_frames.answer(model, text, effort)
