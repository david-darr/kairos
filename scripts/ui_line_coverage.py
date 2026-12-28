"""Which ui-smoke units a change to a start-up file can affect, from what each unit used (2.4.0, 2026-12-16).

Every ui-smoke unit loads the ~260 start-up files (scripts/fixtures/ui-unit-coverage.json "_boot"), so the file list
cannot narrow a change to prompt-bar.css or views/chat.js. scripts/fixtures/ui-unit-detail.json, recorded by
`test_changed.py --refresh-coverage` (scripts/ui-coverage-recorder.cjs), adds per unit:

- the lines of each start-up script that ran;
- every class, id, tag and short attribute value its pages showed.

resolve() answers for one changed file:
- a stylesheet: the units whose pages held every class, id, tag and attribute a touched rule's selector needs, for
  the rule as it was and as it is (a removed rule still styled what it matched);
- a script: the units that ran a changed line, or a line next to an insertion. Lines are carried from the recorded
  version of the file to the base of the change by their unchanged text.

It returns None whenever it cannot answer soundly, and the caller keeps the old choice (the core screens and "needs a
broader run"): a rule with no selector (@keyframes, @font-face), a selector every page matches, changed script lines
no unit was seen running (the recorder may have missed them), lines it cannot carry over, a file the map lacks, or
too many units to be worth narrowing.
"""
import bisect
import difflib
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DETAIL = ROOT / "scripts" / "fixtures" / "ui-unit-detail.json"
WIDE = 30  # more units than this: not worth narrowing; the caller's broader choice stands

_detail = None
_cache = {}


def git(*args):
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, encoding="utf-8").stdout


def detail():
    global _detail
    if _detail is None:
        _detail = json.loads(DETAIL.read_text(encoding="utf-8")) if DETAIL.exists() else {}
    return _detail


def hunks(path, base, commit=None):
    """[(old_start, old_count, new_start, new_count)] for the change to `path` (1-based, counts may be 0)."""
    out = git("diff", "-U0", *([f"{commit}^", commit] if commit else [base]), "--", path)
    found = []
    for line in out.splitlines():
        m = re.match(r"@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", line)
        if m:
            found.append((int(m.group(1)), int(m.group(2) or 1), int(m.group(3)), int(m.group(4) or 1)))
    return found


def sides(path, base, commit=None):
    """The file's text before and after the change ('' when it did not exist)."""
    before = git("show", f"{commit}^:{path}" if commit else f"{base}:{path}")
    if commit:
        after = git("show", f"{commit}:{path}")
    else:
        p = ROOT / path
        after = p.read_text(encoding="utf-8") if p.exists() else ""
    return before, after


# -- stylesheets --------------------------------------------------------------------------------------------------
def css_rules(text):
    """[(first_line, last_line, selector or None)] for every block in `text`. At-rules that hold rules (@media,
    @supports, @layer, @container, @scope) are not rules themselves; their inner rules are listed. Other at-rules
    (@keyframes, @font-face, @property, @page) and every block inside them get selector None."""
    text = re.sub(r"/\*.*?\*/", lambda m: re.sub(r"[^\n]", " ", m.group(0)), text, flags=re.S)
    starts = [0] + [m.end() for m in re.finditer(r"\n", text)]
    line_at = lambda pos: bisect.bisect_right(starts, pos)
    rules, stack, start, i = [], [], 0, 0
    while i < len(text):
        c = text[i]
        if c in "\"'":
            j = i + 1
            while j < len(text) and text[j] != c:
                j += 2 if text[j] == "\\" else 1
            i = j + 1
            continue
        if c == "{":
            raw = text[start:i]
            head = raw.strip()
            first = line_at(start + len(raw) - len(raw.lstrip())) if head else line_at(i)
            opaque = any(kind == "opaque" for _f, _s, kind in stack)
            if head.startswith("@"):
                grouping = re.match(r"@(media|supports|layer|container|scope|document)\b", head)
                stack.append((first, None, "group" if grouping and not opaque else "opaque"))
            else:
                stack.append((first, None if opaque else head, "rule"))
            start = i + 1
        elif c == "}":
            if stack:
                first, selector, kind = stack.pop()
                if kind != "group":
                    rules.append((first, line_at(i), selector))
            start = i + 1
        elif c == ";":
            start = i + 1
        i += 1
    return rules


def needs(selector):
    """The tokens a page must have held for one complex selector to match anything: classes, ids, tag names and
    attributes, outside any functional pseudo-class (:not(), :is(), :has() add no requirement)."""
    s = selector
    while True:
        t = re.sub(r":[\w-]+\([^()]*\)", "", s)
        if t == s:
            break
        s = t
    s = re.sub(r"::?[\w-]+", "", s)
    out = set()
    for m in re.finditer(r"\[\s*([\w-]+)\s*(?:([~|^$*]?=)\s*(?:\"([^\"]*)\"|'([^']*)'|([^\]\s]+))\s*(?:[is]\s*)?)?\]", s):
        name, op, value = m.group(1), m.group(2), m.group(3) or m.group(4) or m.group(5)
        out.add(f"@{name}={value}" if op == "=" and value is not None and len(value) <= 60 else f"@{name}")
    s = re.sub(r"\[[^\]]*\]", " ", s)
    out.update("." + c for c in re.findall(r"\.(-?[_a-zA-Z][\w-]*)", s))
    out.update("#" + c for c in re.findall(r"#(-?[_a-zA-Z][\w-]*)", s))
    for tag in re.findall(r"(?:^|[\s>+~(,])([a-zA-Z][\w-]*)", s):
        if tag.lower() not in ("html", "body"):
            out.add("<" + tag.lower())
    return out


def split_selectors(head):
    parts, depth, cur = [], 0, ""
    for c in head:
        if c in "([":
            depth += 1
        elif c in ")]":
            depth -= 1
        if c == "," and depth == 0:
            parts.append(cur)
            cur = ""
        else:
            cur += c
    parts.append(cur)
    return [p.strip() for p in parts if p.strip()]


def touched_rules(text, lines):
    """Rules of `text` that hold any of `lines` (1-based). None if a touched block has no selector."""
    found = []
    for first, last, selector in css_rules(text):
        if any(first <= n <= last for n in lines):
            if selector is None:
                return None
            found.append(selector)
    return found


def css_units(path, base, commit, units_tokens):
    before, after = sides(path, base, commit)
    old_lines, new_lines = set(), set()
    for os_, oc, ns, nc in hunks(path, base, commit):
        # A rule is changed by lines added to it or taken from it; an insertion between rules changes neither neighbour.
        old_lines.update(range(os_, os_ + oc))
        new_lines.update(range(ns, ns + nc))
    selectors = []
    for text, lines in ((before, old_lines), (after, new_lines)):
        found = touched_rules(text, lines)
        if found is None:
            return None, "a changed block has no selector (@keyframes, @font-face or the like)"
        selectors += found
    if not selectors:
        return None, "the changed lines sit outside every rule"
    chosen = set()
    for head in selectors:
        for one in split_selectors(head):
            req = needs(one)
            if not req:
                return None, f"selector {one!r} can match every page"
            chosen.update(u for u, toks in units_tokens.items() if req <= toks)
    return chosen, f"{len(selectors)} changed rule(s), matched against the classes each unit's pages showed"


# -- scripts ------------------------------------------------------------------------------------------------------
def carry(recorded, current):
    """Map line numbers of `current` (1-based) to `recorded` where the line is unchanged between them."""
    sm = difflib.SequenceMatcher(None, recorded.splitlines(), current.splitlines(), autojunk=False)
    out = {}
    for a, b, size in sm.get_matching_blocks():
        for k in range(size):
            out[b + k + 1] = a + k + 1
    return out


def js_units(path, base, commit, entry, units_lines):
    before, _ = sides(path, base, commit)
    recorded = git("cat-file", "blob", entry["blob"]) if entry.get("blob") else None
    if recorded is None or (not recorded and before):
        return None, "the recorded version of the file is not in git"
    to_rec = carry(recorded, before)
    probes = set()
    for os_, oc, _ns, _nc in hunks(path, base, commit):
        probes.update(range(os_, os_ + oc) if oc else (os_, os_ + 1))
    probes = {n for n in probes if 1 <= n <= before.count("\n") + 1}
    if not probes:
        return None, "no base lines to look up"
    mapped = set()
    for n in probes:
        if n not in to_rec:
            return None, f"line {n} changed since the map was recorded; re-record it"
        mapped.add(to_rec[n])
    chosen = {u for u, lines in units_lines.items() if lines & mapped}
    if not chosen:
        return None, "no unit was seen running the changed lines"
    return chosen, "the units seen running the changed lines"


def ranges_to_set(ranges):
    out = set()
    for a, b in ranges:
        out.update(range(a, b + 1))
    return out


def resolve(path, base, commit=None, units=None):
    """(set of units, why) for a changed start-up file, or (None, why) when the old choice must stand."""
    key = (path, base, commit)
    if key in _cache:
        return _cache[key]
    d = detail()
    result = (None, "no recorded detail map")
    if d and path.endswith(".css"):
        tokens = {u: set(map(d["tokens"].__getitem__, v["tokens"])) for u, v in d["units"].items()
                  if units is None or u in units}
        result = css_units(path, base, commit, tokens)
    elif d and path.endswith((".js", ".mjs")):
        entry = d.get("files", {}).get(path)
        if not entry:
            result = (None, "the map has no lines for this file")
        else:
            lines = {u: ranges_to_set(v["js"].get(path, [])) for u, v in d["units"].items()
                     if units is None or u in units}
            result = js_units(path, base, commit, entry, lines)
    chosen, why = result
    if chosen is not None and d:
        # Units the map cannot speak for are always chosen: ones added since it was recorded, and ones whose recording
        # failed part-way (it may have stopped before using this file).
        unknown = {u for u in (units or ()) if u not in d["units"] and u != "boot" and not u.startswith("part-")}
        unknown |= {u for u, v in d["units"].items() if v.get("incomplete") and (units is None or u in units)}
        if unknown - chosen:
            chosen = chosen | unknown
            why += f"; plus {len(unknown)} unit(s) the map cannot speak for"
        result = (chosen, why)
    if chosen is not None and len(chosen) > WIDE:
        result = (None, f"{len(chosen)} units use it: not worth narrowing")
    _cache[key] = result
    return result
