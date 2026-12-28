"""Whether a shell command only looks: a short list of programs, read strictly, for deciding if a run that stopped may go again by
itself (services/task_recovery.py). Never the approval gate's answer: core/bot_policy.py still holds every command.

Bash, PowerShell and cmd read the same line in different ways, so whatever one of them could take for more than plain words makes
the answer no: a variable, a bracket, a redirect, a second command, an odd quote or space. In doubt a command acts.
"""
from __future__ import annotations

import re
import shlex
from typing import Optional

# In PowerShell cat and type are Get-Content, ls and dir Get-ChildItem, pwd Get-Location.
PLAIN = frozenset("ls dir cat type head tail wc pwd grep get-content get-childitem get-location select-string".split())
SED_LINES = re.compile(r"[0-9]+(?:,(?:[0-9]+|\$))?p")     # sed -n with this prints lines; any other sed may write or run
FIND_ACTS = re.compile(r"-(?:delete|exec|ok|fprint|fls)")
RG_ACTS = frozenset({"--pre", "--hostname-bin"})
GIT_LOOKS = frozenset({"status", "log", "diff", "show"})
GIT_ACTS = ("--output", "--ext-diff", "--textconv", "--show-signature")     # write a file, or run a program
SHELLS = frozenset({"Bash", "PowerShell", "run_shell", "shell"})            # "shell": a Codex command
# Where the shell is known, how it throws errors away; ' quotes in it too. run_shell is cmd on Windows, where ' is a letter like any
# other, and so may a Codex command be that does not name its shell.
NOWHERE = {"Bash": "/dev/null", "PowerShell": "$null"}
_WRAPPER = re.compile(r"(?:(?:/usr)?/bin/)?(?:ba|z)?sh"
                      r"|(?:[a-z]:[\\/]+windows[\\/]+system32[\\/]+windowspowershell[\\/]+v1\.0[\\/]+)?powershell(?:\.exe)?"
                      r"|(?:[a-z]:[\\/]+program files[\\/]+powershell[\\/]+7[\\/]+)?pwsh(?:\.exe)?"
                      r"|(?:[a-z]:[\\/]+windows[\\/]+system32[\\/]+)?cmd(?:\.exe)?", re.I)
_ANYWHERE = re.compile(r"[^\S \t]|[\x00-\x08\x0e-\x1f…‘’‚‛“”„‐-―]|--%")    # PowerShell takes curly quotes and long dashes for plain ones, and reads no quotes after --%
_OUTSIDE = frozenset(";&<>(){}$`^,")


def command(tool: str, text) -> bool:
    """`tool`: the step's name without a server's prefix; `text`: the whole command, as it was run."""
    if tool not in SHELLS or not isinstance(text, str):
        return False
    inner = _unwrapped(text) if tool == "shell" else None
    if inner:
        tool, text = inner
    nowhere = NOWHERE.get(tool)
    if nowhere:     # the one redirect that is let through: errors thrown away, at the very end
        text = re.sub(rf"[ \t]2>{re.escape(nowhere)}[ \t]*\Z", "", text)
    parts = _parts(text, bool(nowhere))
    return bool(parts) and all(_looks(words) for words in parts)


def _unwrapped(text: str) -> Optional[tuple[str, str]]:
    """Codex records `bash -lc '...'` or `powershell.exe -Command '...'`: (the shell, the line inside)."""
    try:
        words = shlex.split(text)
    except ValueError:
        return None
    if len(words) < 3 or not _WRAPPER.fullmatch(words[0]):
        return None
    shell, flags = words[0].lower(), [word.lower() for word in words[1:-1]]
    if "powershell" in shell or "pwsh" in shell:
        name, fits = "PowerShell", flags[-1] == "-command" and set(flags[:-1]) <= {"-noprofile", "-nologo", "-noninteractive"}
    elif "cmd" in shell:
        name, fits = "cmd", flags == ["/c"]
    else:
        name, fits = "Bash", flags in (["-c"], ["-lc"], ["-l", "-c"])
    return (name, words[-1]) if fits else None


def _parts(text: str, quoting: bool) -> Optional[list[list[str]]]:
    """The words of each command between pipes, without their quotes; None when any shell could read more than that in it."""
    if _ANYWHERE.search(text) or not quoting and ("%" in text or "!" in text):      # a cmd variable may hold a second command
        return None
    parts, word, quote, opened = [[]], None, "", False       # opened: the word began with this quote
    for at, char in enumerate(text):
        if quote:
            if char == quote:
                # PowerShell makes two words of 'a'b, and Windows ends no word at a quote after a backslash.
                if text[at - 1] == "\\" or text[at + 1:at + 2] == char or opened and text[at + 1:at + 2] not in ("", " ", "\t", "|"):
                    return None
                quote = ""
            elif quote == '"' and char in "$`" or quote == "'" and (char == '"' or not quoting and char in _OUTSIDE | {"|"}):
                return None
            else:
                word += char
        elif char in "\"'":
            if text[at - 1:at] == "\\":
                return None
            quote, opened, word = char, word is None, word or ""
        elif char in _OUTSIDE or char == "\\" and text[at + 1:at + 2] in ("", " ", "\t", "|"):       # Bash joins a\ b to one word
            return None
        elif char in " \t|":
            if word is not None:
                parts[-1].append(word)
                word = None
            if char == "|":
                parts.append([])
        else:
            word = word or ""
            if char in "*?[" and (not word or word[0] == "-" and "=" not in word):   # it may stand for a file named like an option
                return None
            word += char
    if quote:
        return None
    if word is not None:
        parts[-1].append(word)
    return parts if all(parts) else None


def _looks(words: list[str]) -> bool:
    program, rest = words[0].lower(), words[1:]
    if any("\\" in word and word.replace("\\", "").startswith("-") for word in rest):
        return False
    if program in PLAIN:
        return True
    names = [word.split("=", 1)[0] for word in rest]
    if program == "sed":
        return len(rest) > 2 and rest[0] == "-n" and bool(SED_LINES.fullmatch(rest[1])) and not any(word.startswith("-") for word in rest[2:])
    if program == "find":
        return not any(FIND_ACTS.match(word) for word in rest)
    if program == "rg":
        return not RG_ACTS.intersection(names)
    if program != "git":
        return False
    while rest and rest[0] in ("--no-pager", "-C"):
        rest = rest[2 if rest[0] == "-C" else 1:]
    return bool(rest) and rest[0] in GIT_LOOKS and not any(
        name.startswith(act) or len(name) > 2 and act.startswith(name) for name in names for act in GIT_ACTS)
