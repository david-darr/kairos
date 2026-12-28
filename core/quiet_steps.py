"""Steps a chat never shows: reading a card of what Kairos learned (David, 2026-12-21: nothing learned shows in a chat).

The run's own record keeps every step (core/runs.py `run_events`), and the learner and a job's proof read it there. What
a person sees of a chat goes through here instead: the live feed and the saved reply (services/chat_service.py,
core/work_steps.py), older replies when they are read, a run's steps, the Kairos terminal tab and nested work.

`verdict` answers for one call: "drop" (the step is left out), "cut" (the step stays, without the card), "mute" (as cut, and
without anything it printed: the card went through another command, a file or a variable, so its text may have lost the marks
that name it), "blank" (a tool search that found this tool too: it stays without its words) or "".

A read of a card is dropped. A shell line that does anything else as well stays: every other word of it shows, with "…" where
the read stood. Only Kairos's own command is ever taken out of a line: this install's own python and tool command line by their
full paths, where a command begins, with the tool's own flags and one value each. A line that reads a card in any other way
shows in full. Otherwise a model could hide a command by adding a card read to it.

A card can also be written to a file by one step and read back by a later one: `Turn` remembers those files for the length of a
turn, and a step that reads one is muted.
"""
from __future__ import annotations

import functools
import json
import os
import re
import sys
from typing import Optional

TOOL = "read_know_how"
DROP, CUT, MUTE, BLANK = "drop", "cut", "mute", "blank"
GAP = "…"
# A card as its tool returns it (services/know_how_lookup.py read, core/untrusted.py), whichever way it was called.
CARD = "untrusted external content (saved know-how)"
_BRIDGE = {"kairos_tool_call", "kairos_tool_describe", "jarvis_tool_call", "jarvis_tool_describe"}
_SEARCH = {"toolsearch", "tool_search", "kairos_tool_search", "jarvis_tool_search"}
SHELL = {"bash", "powershell", "shell", "exec_command", "run_command", "run_shell", "execute_bash", "terminal"}
# How Codex is told to run Kairos's tools (core/codex_brain.py HIVE_MIND_CLI_PATH): the python and the script. One pair here.
OWN = ((sys.executable, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "mcp_servers", "hive_mind_cli.py")),)
# What a cut takes out. Nothing in it may be a separator, a substitution or a bracket, so no second command can be inside it.
_SEP = r";|&<>`$()%\n\r"
_VALUE = (rf"(?:\\\"[^\"{_SEP}]*\\\"|\"(?:\\[^{_SEP}]|[^\"\\{_SEP}])*\"|'[^'{_SEP}]*'|(?!--)[^\s\"'{_SEP}]+)" + rf"(?=[\s\"'\\{_SEP}]|$)")
_ARGS = rf"(?:[ \t]+--args_(?:json|file)(?:=|[ \t]+){_VALUE})*"
_TOOL_CALL = (rf"(?:{TOOL}(?:[ \t]+--(?:id|args_json|args_file)(?:=|[ \t]+){_VALUE})*"
              rf"|(?:kairos|jarvis)_tool_(?:call|describe){_ARGS}[ \t]+--name(?:=|[ \t]+)[\"']?{TOOL}[\"']?{_ARGS})(?![\w-])")
# A line that reads a card in any way, Kairos's own command or not, with the read's arguments.
_ANY_ARGS = rf"(?:[ \t]+--\w+(?:=|[ \t]+){_VALUE})*"
_READS = re.compile(r"(?:\\?\"[^\"\n\r]*|'[^'\n\r]*|(?<![^\s\"';|&])[^\s\"';|&]*)hive_mind_cli\.py[\"'\\]*\s+[\"'\\]*"
                    r"(?:(?:kairos|jarvis)_tool_(?:call|describe)\b[^;|\n\r]{0,2000}?\s--name[\s=]+[\"'\\]*)?" + TOOL + r"\b[\"'\\]*" + _ANY_ARGS
                    + "|" + TOOL + r"[\"'\\]*(?=\s+--(?:id|args))" + _ANY_ARGS)
_WRAPPER = re.compile(r"^((?:\"[^\"]*[\\/]|\S*[\\/])?(?:powershell|pwsh|bash|zsh|sh|cmd)(?:\.exe)?\"?(?:\s+-(?!c\b|lc\b|command\b)\w+(?:\s+(?!-)\w+)?)*"
                      r"\s+-(?:c|lc|command)\s+(['\"]))(.*)\2$", re.I | re.S)
# Left when a line did nothing but read cards: the gaps, what stood between them, and errors sent to the same place.
_NOTHING = re.compile(r"(?:[\s;&" + GAP + r"]|2>&1)*")
# Before a read, what makes its output go somewhere else than the step's result: a loop or branch, a here-document, a transcript.
_HELD = re.compile(r"\b(?:do|then|else|case|exec|transcript|start-transcript)\b|<<", re.I)
_ABOUT = re.compile(r',?\s*"description"\s*:\s*"(?:[^"\\]|\\.)*"?')
_PRINTED = re.compile(r"The following is " + re.escape(CARD) + r".*?(?:<<<UNTRUSTED-(\w+)>>>.*?(?:<<<END-UNTRUSTED-\1>>>|\Z)|<<<END-UNTRUSTED-\w+>>>|\Z)", re.S)
_PRINTED_END = re.compile(r"\A.*<<<END-UNTRUSTED-\w+>>>", re.S)    # a kept result whose middle, with the card's start, is gone


def _bare(name) -> str:
    text = str(name or "").strip()
    if text.startswith("mcp__hive_mind__"):
        text = text[len("mcp__hive_mind__"):]
    return text.lower()


def _args(detail) -> dict:
    if isinstance(detail, dict):
        return detail
    try:
        value = json.loads(detail)
    except (TypeError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


@functools.lru_cache(maxsize=8)
def _own(pairs: tuple) -> re.Pattern:
    """Kairos's own read of a card where a command begins, however its two paths are quoted."""
    def path(value: str) -> str:
        plain = "".join(r"[\\/]+" if c in "\\/" else re.escape(c) for c in value)
        plain = f"(?i:{plain})" if re.match(r"[A-Za-z]:", value) else plain
        return rf"(?:\\?\"{plain}\\?\"|'{plain}'|{plain})"
    runs = "|".join(path(python) + r"[ \t]+" + path(script) for python, script in pairs)
    begins = r"(^|(?<!>)[;|&(\n\r{`]|\s-(?:c|lc|command)\s+\\?[\"'])([ \t]*)"
    return re.compile(rf"{begins}(?:{runs})[ \t]+{_TOOL_CALL}(?:[ \t]+(?=[{_SEP}]))?")


def _cut(line: str) -> str:
    return _own(OWN).sub(lambda m: m.group(1) + m.group(2) + GAP, line)


def _elsewhere(line: str) -> bool:
    """Whether what a read of a card printed may have gone on before it reached the result: through a pipe, a file or a
    variable, or inside something larger. In doubt, yes."""
    parts = _READS.sub("\0", _own(OWN).sub(lambda m: m.group(1) + m.group(2) + "\0", line)).split("\0")
    for place in range(1, len(parts)):
        before, after = "\0".join(parts[:place]), "\0".join(parts[place:])
        plain = re.sub(r"\\[\"']", "", before)
        head = re.split(r"[;\n\r]|\|\||&&", before)[-1]
        after = re.sub(r"\$?\([^()]*\)|2>\s*(?:&1|/dev/null|\$null)", "", after)
        tail, *rest = re.split(r"[;\n\r]|\|\||&&", after, maxsplit=1)
        if (re.search(r"[|<>(){}=`]", head) or re.search(r"[|<>(){}`\"']|[\\^]\s*$", tail) or _HELD.search(before)
                or re.search(r"(?:[=,({\\^`]|(?<!\|)\|)[\s&]*$", before) or (rest and re.match(r"\s*\|(?!\|)", rest[0]))
                or any(plain.count(q) % 2 for q in "\"'`") or any(before.count(o) != before.count(c) for o, c in ("()", "{}"))):
            return True
    return False


def verdict(name: Optional[str], detail="") -> str:
    """One of the verdicts above, or "", for one tool call. `detail` is its input: a dict, the JSON text a run keeps (which may be
    cut in the middle), or the short target a saved reply keeps."""
    low = _bare(name)
    if low == TOOL:
        return DROP
    raw = detail if isinstance(detail, str) else json.dumps(detail or {}, ensure_ascii=False, default=str)
    if TOOL not in raw:
        return ""
    args = _args(detail)
    if low in _BRIDGE:
        named = args.get("name") if args else next(iter(re.findall(r'"name"\s*:\s*"([^"]+)"', raw)), "")
        return DROP if _bare(named) == TOOL else ""
    if low in _SEARCH:
        wanted = [w for w in re.split(r"[\s,]+", str(args.get("query") or raw).removeprefix("select:")) if w]
        return DROP if all(_bare(w) == TOOL for w in wanted) else BLANK
    if low in SHELL:
        command = args.get("command") or args.get("cmd") or raw
        command = command if isinstance(command, str) else raw
        if not _READS.search(command):
            return ""           # a search for the word, a look at Kairos's own code
        if command is raw and raw.lstrip().startswith("{"):
            return MUTE         # a kept input that lost its middle: what stood there is not known
        inner = _WRAPPER.match(command.strip())
        line = inner.group(3) if inner else command
        return DROP if _NOTHING.fullmatch(_cut(line)) else MUTE if _elsewhere(line) else CUT
    return ""


def words(detail, call: str) -> str:
    """The input of a call as a chat may show it, given its verdict: whole, or without the read of a card. What the model
    wrote about the command goes too: it can name the card."""
    if call in (DROP, BLANK):
        return ""
    if call not in (CUT, MUTE):
        return detail
    args = _args(detail)
    key = next((k for k in ("command", "cmd") if isinstance(args.get(k), str)), None)
    if not key:
        raw = detail if isinstance(detail, str) else json.dumps(detail or {}, ensure_ascii=False, default=str)
        return _cut(_ABOUT.sub("", raw))
    inner = _WRAPPER.match(args[key].strip())
    line = inner.group(1) + _cut(inner.group(3)) + inner.group(2) if inner else _cut(args[key])
    return json.dumps({**{k: v for k, v in args.items() if k != "description"}, key: line}, ensure_ascii=False, default=str)


def output(text, call: str = "") -> str:
    """A step's result as a chat may show it: without a card, however it was reached, and "" when that was all of it."""
    if call in (DROP, BLANK, MUTE):
        return ""
    whole = text if isinstance(text, str) else str(text or "")
    shown = _PRINTED.sub(GAP, whole)
    if call == CUT:
        shown = _PRINTED_END.sub(GAP, shown)
    return text if shown == whole else shown if shown.strip(GAP + " \r\n") else ""


# Where a command writes: a redirect, a command that saves what it is given, or a copy of a file. What follows is the target.
_WRITES = re.compile(r"(?<![-=<])>>?(?!&)|(?<![\w-])(?:out-file|tee-object|tee|set-content|add-content|sc|ac|export-\w+)(?![\w-])"
                     r"|(?<![\w-])-(?:outfile|redirectstandardoutput)\b", re.I)
_COPIES = re.compile(r"(?<![\w-])(?:cp|mv|copy|move|ren|copy-item|move-item|rename-item|cpi|mi|rni)(?![\w-])", re.I)
_WORD = re.compile(r"\"([^\"\n]*)\"|'([^'\n]*)'|([^\s\"';|&<>(){}]+)")
# A name without a dot ("log", "error") is an ordinary word too: it counts as a file only in a path, after "<", in quotes in a
# call's brackets, or as what one of these reads. A search's first word is what it looks for, not a file.
_READERS = set("cat type gc get-content less more head tail nl tac bat sort uniq cut wc tee strings base64 xxd od diff cmp "
               "cp mv copy move ren copy-item move-item rename-item cpi mi rni".split())
_SEARCHERS = set("grep egrep fgrep rg ag sls select-string findstr find sed awk gawk jq perl".split())
# What may stand before a command, and which of its flags take the next word (as judged here, in small letters: sudo's -h and -p
# are left out, since its -H and -P take none).
_BEFORE = {"sudo": {"-u", "-g", "-c", "-d", "-r", "-t", "--user", "--group", "--chdir"}, "env": {"-u", "-c", "--unset", "--chdir"},
           "xargs": {"-d"}, "time": {"-f", "-o", "--format", "--output"}, "command": (), "nohup": (), "do": (), "then": ()}
_FILE_ARG = re.compile(r"path|file|dir|folder|target|source|notebook", re.I)
_NOWHERE = {"", "nul", "$null", "null", "-", "&1", "1", "2"}


def _file(value: str) -> str:
    return re.split(r"[\\/]", str(value).strip().strip("\"'").rstrip("\\/"))[-1].casefold()


def _names(text: str, first: bool = False) -> set[str]:
    words = ["".join(found) for found in _WORD.findall(text)]
    found = [_file(word) for word in words if not word.startswith("-")]
    return {name for name in (found[:1] if first else found) if len(name) <= 255} - _NOWHERE      # no file name is longer


def _written(command: str) -> set[str]:
    """The names of the files a command writes to, as far as its text says; a variable set in it counts as what it holds."""
    held = {}
    for part in re.split(r"[;\n\r]|&&|\|\|", command):
        given = re.match(r"\s*\$?([\w:]+)[ \t]*=[ \t]*(?=\S)", part)
        value = given and _WORD.match(part, given.end())
        if value:
            held[given.group(1).casefold()] = _file("".join(v or "" for v in value.groups()))
    names: set[str] = set()
    for found in _WRITES.finditer(command):
        names |= _names(re.split(r"[;|&\n\r]", command[found.end():])[0], first=found.group(0).startswith(">"))
    for name in list(names):
        kept = held.get(name.lstrip("$").strip("{}"))
        if kept and name.startswith("$") and len(kept) <= 255:
            names.add(kept)
    return names - _NOWHERE


def _reads_word(name: str, command: str) -> bool:
    """Whether a command reads a file whose name has no dot: "cat log", not "git log"."""
    if re.search(r"[\\/]" + re.escape(name) + r"(?![\w-])|<[ \t]*[\"']?" + re.escape(name) + r"(?![\w-])|\(\s*r?[\"']" + re.escape(name) + "[\"']", command):
        return True
    inner = _WRAPPER.match(command.strip())
    for part in re.split(r"[;|&\n\r(){}]", inner.group(3) if inner else command):
        said = [word.strip("\\") for word in re.split(r"[\s\"']+", part) if word.strip("\\")]
        while said and said[0] in _BEFORE:
            valued = _BEFORE[said.pop(0)]
            while said and (said[0].startswith("-") or "=" in said[0] or said[0].isdigit()):       # its own flags, and what env sets
                if said.pop(0) in valued:
                    del said[:1]
        verb = re.sub(r"\.exe$", "", _file(said[0])) if said else ""
        if verb not in _READERS | _SEARCHERS:
            continue
        rest = [(word, before) for before, word in zip(said, said[1:]) if not word.startswith("-") and not word.isdigit()]
        if any(word == name and (at or verb in _READERS or _FILE_ARG.search(before)) for at, (word, before) in enumerate(rest)):
            return True
    return False


class Turn:
    """Judges the steps of one turn in order, and remembers the files a card was written to in it."""

    def __init__(self, files=()):
        self.files: set[str] = set(files)

    def judge(self, name: Optional[str], detail="") -> tuple[str, str]:
        call, said = judge(name, detail)
        args = _args(detail)
        raw = detail if isinstance(detail, str) else json.dumps(detail or {}, ensure_ascii=False, default=str)
        shell = _bare(name) in SHELL
        command = next((args[k] for k in ("command", "cmd") if isinstance(args.get(k), str)), raw) if shell else ""
        if shell and call == MUTE and TOOL in command:
            self.files |= _written(command)
        elif self.files and call in ("", CUT) and self._reads(shell, command, args):
            call, said = MUTE, said if isinstance(said, str) else raw
            if shell:       # what it writes or copies from there on may hold the card too
                self.files |= _written(command)
                for found in _COPIES.finditer(command):
                    words = _names(re.split(r"[;|&\n\r]", command[found.end():])[0])
                    self.files |= words if words & self.files else set()
        return call, said

    def _reads(self, shell: bool, command: str, args: dict) -> bool:
        if not shell:
            return any(isinstance(value, str) and "\n" not in value and _file(value) in self.files
                       and ("." in _file(value) or re.search(r"[\\/]", value) or _FILE_ARG.search(str(key))) for key, value in args.items())
        low = command.casefold()
        return any(re.search(r"(?<![\w.-])" + re.escape(name) + r"(?![\w-]|\.\w)", low) and ("." in name or _reads_word(name, low))
                   for name in self.files)

    def _found(self, text: str) -> str:
        """The text without the lines a search printed from one of those files ("steps.txt:3: ...", or numbered lines under its name)."""
        starts = [(re.compile(r"\s*(?:.*?[\\/])?NAME(?::|-\d+-)".replace("NAME", re.escape(name)) if "." in name else
                              r"\s*(?:.*?[\\/]NAME(?::|-\d+-)|NAME(?::\d+:|-\d+-))".replace("NAME", re.escape(name)), re.I),
                   re.compile(r"\s*(?:.*?[\\/])?" + re.escape(name) + r"\s*$", re.I)) for name in self.files]
        kept, under, cut = [], False, False
        for line in text.splitlines(keepends=True):
            under = any(head.match(line) for _, head in starts) or (under and bool(re.match(r"\s*\d+[:-]", line)) and "found")
            if under == "found" or any(start.match(line) for start, _ in starts):
                cut = True
            else:
                kept.append(line)
        # Where a long result was cut in its middle, what follows the cut may be the rest of a line that is left out.
        return "".join(line for line in kept if not (cut and GAP in line)) if cut else text

    def output(self, text, call: str = "") -> str:
        """`output`, without what a search found in one of those files."""
        return output(self._found(text) if self.files and isinstance(text, str) else text, call)


def judge(name: Optional[str], detail="") -> tuple[str, str]:
    """(verdict, the input as a chat may show it)."""
    call = verdict(name, detail)
    return call, words(detail, call)


def visible(events: list[dict], known: Optional[dict] = None) -> list[dict]:
    """A run's kept steps as a chat shows them; the list given is not changed. `known`: (verdict, words) by place in the
    list, from a turn that saw each call whole (core/runs.py Tally.quiet); any other is judged from the kept text."""
    known = known or {}
    turn = Turn()
    out, waiting = [], {}       # name -> verdicts of its calls that have not finished yet, oldest first
    for index, event in enumerate(events or []):
        kind, name = event.get("kind"), event.get("name")
        if kind == "tool_started":
            call, said = turn.judge(name, event.get("detail"))
            call, said = known.get(index) or (call, said)
            waiting.setdefault(name, []).append(call)
            if call != DROP:
                out.append({**event, "detail": said} if call else event)
        elif kind == "tool_finished":
            calls = waiting.get(name) or [""]
            # Calls of one name can finish in another order: a card belongs to the read, anything else to the rest.
            card = CARD in str(event.get("detail") or "")
            likely = (DROP, CUT, BLANK, MUTE, "") if card else ("", MUTE, CUT, BLANK, DROP)
            place = min(range(len(calls)), key=lambda n: likely.index(calls[n]))
            # While one that is muted has not finished, a result without a card may be its own: it is not shown either.
            call = MUTE if MUTE in calls and not card else calls[place]
            calls.pop(place)
            if call != DROP:
                shown = turn.output(event.get("detail"), call)
                out.append(event if shown == event.get("detail") else {**event, "detail": shown})
        else:
            out.append(event)
    return out


def shown_message(message: dict) -> dict:
    """A saved reply as a chat shows it: the same dict, or a copy whose `work` leaves such steps out. The stored reply is
    never changed, so replies from before this rule follow it too."""
    work = message.get("work")
    steps = work.get("steps") if isinstance(work, dict) else None
    if not isinstance(steps, list):
        return message
    kept, changed = [], False
    for step in steps:
        call, said = judge(step.get("name"), step.get("target")) if isinstance(step, dict) else ("", "")
        if call == DROP and _bare(step.get("name")) in SHELL and len(str(step.get("target"))) >= 160:
            call, said = CUT, GAP       # the kept target ends there (core/work_steps.py TARGET): more may have followed
        changed = changed or bool(call)
        if call != DROP:
            kept.append({**step, "target": said} if call else step)
    if not changed:
        return message
    if kept:
        return {**message, "work": {**work, "steps": kept}}
    return {key: value for key, value in message.items() if key != "work"}
