#!/usr/bin/env python3
"""Count raw one-shot motion declarations per CSS file (Unit 10, 2026-11-23).

One motion language: every one-shot transition or animation duration and curve should read the
shared --rd-* tokens in static/css/redesign-motion.css. This prints how many declarations still
hand-type a value, per file, so the count can be watched going down.

A declaration counts when it is `transition*` or `animation*` and, once every var(...) is
stripped, it still holds a literal duration over 1 ms (ms / s), a cubic-bezier(...), a linear(...)
curve, or an ease* keyword (steps() frame counts are not curves). Comments are ignored. A declaration containing `infinite` is a loop:
reported separately, never counted. A `0s` / `0ms` alone (motion turned off) is not counted.

Usage: python scripts/motion_audit.py [--verbose]   (--verbose lists every counted declaration)
"""
import re
import sys
from pathlib import Path

CSS_DIR = Path(__file__).resolve().parent.parent / "static" / "css"

DECL = re.compile(r"(?<![\w-])((?:transition|animation)[\w-]*)\s*:\s*([^;{}]+)", re.I)
DURATION = re.compile(r"(?<![\w.#-])(\d*\.?\d+)(ms|s)(?![\w-])", re.I)
CURVE = re.compile(r"cubic-bezier\(|(?<![\w-])linear\(", re.I)
EASE_KW = re.compile(r"(?<![\w-])ease(?:-in|-out|-in-out)?(?![\w-])", re.I)


def strip_comments(text):
    return re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group(0).count("\n"), text, flags=re.S)


def strip_vars(value):
    """Remove every var(...), including nested ones and fallbacks."""
    while True:
        start = value.find("var(")
        if start < 0:
            return value
        depth, i = 0, start + 3
        while i < len(value):
            if value[i] == "(":
                depth += 1
            elif value[i] == ")":
                depth -= 1
                if depth == 0:
                    break
            i += 1
        value = value[:start] + " " + value[i + 1:]


def is_raw(prop, value):
    """True when the declaration still hand-types a one-shot timing."""
    bare = strip_vars(value)
    if prop.lower() in ("transition-property", "animation-name", "animation-fill-mode",
                        "animation-iteration-count", "animation-direction", "animation-play-state",
                        "transition-behavior", "animation-composition", "animation-timeline"):
        return False
    for num, unit in DURATION.findall(bare):
        ms = float(num) * (1000 if unit.lower() == "s" else 1)
        if ms > 1:  # 0 and the .01ms reduced-motion idiom switch motion off, so they stay as they are
            return True
    return bool(CURVE.search(bare) or EASE_KW.search(bare))


def audit():
    rows, loops = {}, {}
    detail = []
    for path in sorted(CSS_DIR.glob("*.css")):
        text = strip_comments(path.read_text(encoding="utf-8", errors="replace"))
        for m in DECL.finditer(text):
            prop, value = m.group(1), m.group(2).strip()
            if not is_raw(prop, value):
                continue
            line = text.count("\n", 0, m.start()) + 1
            if re.search(r"(?<![\w-])infinite(?![\w-])", value, re.I):
                loops[path.name] = loops.get(path.name, 0) + 1
                continue
            rows[path.name] = rows.get(path.name, 0) + 1
            detail.append((path.name, line, prop, value))
    return rows, loops, detail


def main():
    rows, loops, detail = audit()
    for name, n in sorted(rows.items(), key=lambda kv: (-kv[1], kv[0])):
        print(f"{n:4d}  {name}")
    print(f"{sum(rows.values()):4d}  TOTAL raw one-shot declarations in {len(rows)} files")
    print(f"{sum(loops.values()):4d}  loops (infinite), reported only, in {len(loops)} files")
    if "--verbose" in sys.argv:
        print()
        for name, line, prop, value in detail:
            print(f"{name}:{line}: {prop}: {value}")


if __name__ == "__main__":
    main()
