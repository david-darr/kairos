"""Sends one frame review to Codex (2.4.0, Studio §8; host feature `studio_model_probes`): the run's own pictures from
the per-run bridge (core/frame_bridge.py) are attached to one `codex exec` message on the person's sign-in.

Nothing wider than the bridge: only files this run added are attached, by their bridge names; Codex starts in the bridge
folder, with a read-only sandbox, no saved session, none of the person's own Codex settings, servers or skill names, and its
command, app, browser and computer tools switched off. One thing of theirs still goes along: the AGENTS.md in their Codex folder, which
Codex 0.177.1 has no switch for (`codex debug prompt-input` shows what is sent, without a model). API keys are taken out of its environment, so it is always the sign-in.
Cancelling or timing out ends the process and everything it started."""
from __future__ import annotations

import asyncio
import json
import os
import subprocess
from pathlib import Path

KEYS = ("OPENAI_API_KEY", "CODEX_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN")
OFF = ("shell_tool", "unified_exec", "apps", "browser_use", "browser_use_external", "browser_use_full_cdp_access",
       "in_app_browser", "computer_use", "image_generation", "multi_agent", "plugins", "hooks",
       "view_image")


def command(codex: str, model: str | None, root: Path, names: list[str]) -> list[str]:
    out = [codex, "exec", "--json", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check",
           "--sandbox", "read-only", "--cd", str(root)]
    for name in OFF:
        out += ["-c", f"features.{name}=false"]
    out += ["-c", 'web_search="disabled"']      # on by default, and a search can carry words out
    out += ["-c", "skills.include_instructions=false"]      # else the names and folders of the person's skills are sent
    if model:
        out += ["--model", model]
    for name in names:
        out += ["--image", str(root / name)]
    return out + ["-"]


def read_events(stdout: str) -> tuple[str, dict]:
    """(the last message, token counts) from `codex exec --json`. Raises when the turn failed."""
    text, usage = "", {}
    for line in stdout.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if not isinstance(event, dict):
            continue
        item = event.get("item") or {}
        if event.get("type") == "item.completed" and item.get("type") == "agent_message":
            text = str(item.get("text") or "")
        elif event.get("type") == "turn.completed":
            for key, value in (event.get("usage") or {}).items():
                usage[key] = usage.get(key, 0) + int(value or 0)
        elif event.get("type") == "turn.failed":
            raise RuntimeError("Codex could not finish.")
    return text.strip(), usage


async def answer(endpoint: dict, model: str | None, prompt: str, folder: str, effort: str | None = "low") -> tuple[str, dict]:
    """One text-only answer (services/bot_side_jobs.py, core/one_answer.py): (text, token counts), with the same switched-off
    tools and an empty folder. Low effort for a small background job; None leaves it to Codex."""
    from core import codex_cli
    codex = codex_cli.find_codex()
    if not codex:
        raise RuntimeError("Codex is not installed on this computer.")
    return await _ask(text_command(codex, model, folder, effort), _env(endpoint), folder, prompt)


def text_command(codex: str, model: str | None, folder: str, effort: str | None = None) -> list[str]:
    """Text in, text out: also a call's turn (core/cli_dialogue.py)."""
    args = command(codex, model, Path(folder), [])
    args[-1:-1] = [*(["-c", f'model_reasoning_effort="{effort}"'] if effort else []), "-c", 'approval_policy="never"']
    return args


def _env(endpoint: dict) -> dict:
    from core import cli_env
    env = {k: v for k, v in os.environ.items() if k.upper() not in (*KEYS, "JARVIS_TOOL_TOKEN", "JARVIS_API_BASE")}
    env.update(cli_env.homes(cli_env.account_for_endpoint(endpoint)))
    return env


async def _ask(args: list[str], env: dict, folder: str, prompt: str) -> tuple[str, dict]:
    process = await asyncio.create_subprocess_exec(
        *args, env=env, cwd=folder,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    try:
        stdout, _ = await process.communicate(prompt.encode("utf-8"))
    except BaseException:
        if process.returncode is None:
            await asyncio.shield(_end(process))
        raise
    reply, usage = read_events(stdout.decode("utf-8", "replace"))
    if process.returncode or not reply:
        raise RuntimeError("Codex did not answer.")
    return reply, usage


async def look(endpoint: dict, system: str, text: str, grant: dict, bridge) -> str:
    from core import cli_env, codex_cli, runs
    codex = codex_cli.find_codex()
    if not codex:
        raise ValueError("Codex is not installed on this computer.")
    names = [f["name"] for f in grant["files"]]
    for name in names:
        bridge.read(grant["token"], name)           # refuses anything this run did not add, and a closed grant
    listed = "\n".join(f"Picture {i}: {f['label']}" for i, f in enumerate(grant["files"], 1))
    env = {k: v for k, v in os.environ.items() if k.upper() not in KEYS}
    env.update(cli_env.homes(cli_env.account_for_endpoint(endpoint)))
    prompt = f"{system}\n\nLook only at the attached pictures. Do not run commands or open other files.\n{listed}\n\n{text}"
    with runs.SideRun("studio_look_and_fix", endpoint=endpoint, model=endpoint.get("model") or None) as side:
        process = await asyncio.create_subprocess_exec(
            *command(codex, endpoint.get("model") or None, Path(grant["root"]), names), env=env, cwd=grant["root"],
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        try:
            stdout, _ = await process.communicate(prompt.encode("utf-8"))
        except BaseException:
            if process.returncode is None:
                await asyncio.shield(_end(process))
            raise
        reply, usage = read_events(stdout.decode("utf-8", "replace"))
        if usage:
            side.usage(usage)
        if process.returncode or not reply:
            raise RuntimeError("Codex did not answer the frame review.")
        side.text(reply)
        return reply


async def _end(process) -> None:
    import psutil
    try:
        family = [*psutil.Process(process.pid).children(recursive=True), psutil.Process(process.pid)]
    except psutil.Error:
        family = []
    for each in family:
        try:
            each.kill()
        except psutil.Error:
            pass
    await process.wait()
