"""Small edits to a make, applied on the server (Library Redesign build spec section 3, items 2 to 4; phase 4b, 2026-12-11).

The Library's make tab lets a person pick one part of a make and change its words (Edit text) or a few of its looks
(Tweak). The browser never sends markup or code: it sends a patch, and this module applies it to the make's stored
source and returns the new text, which routes/make_routes.py saves as the next version.

A patch names one place, in the grammar of core/make_comments.valid_place:

    app        html:path=body>div:nth-of-type(2)>h1:nth-of-type(1)
    diagram    svg:path=svg>g:nth-of-type(1)>text:nth-of-type(3)
    document   md:lines=4-6
    code       text:line=12

and then exactly one of:

    text    the part's new words. For an app or a diagram they replace the element's content as text: escaped, so
            "<script>" is stored as &lt;script&gt; and shows as those characters. Only an element with no child
            elements can take new words, and never a script, style or other element whose content is not text.
            For a document they replace the block's words, keeping its heading or list marker; "<" and ">" are stored
            as entities. For code they replace the line, as code text, one line.
    style   up to five Tweak properties from TWEAKS, each checked: a colour by its token name (COLOURS), sizes in px
            within bounds, an alignment from a fixed list. For an app they go into the element's style attribute;
            for a diagram, colour is its fill. Documents and code take no Tweak.

`expect`, when given, is the part's current words as the person saw them; the edit is refused if they differ, so an
edit never lands on a part that moved. The route also refuses an edit made on a version that is not the latest.

Parts an app's code draws while it runs are not in its source: the edit is refused with a plain reason, and Ask
Kairos is the way to change them.
"""
from __future__ import annotations

import html
import re
from html.parser import HTMLParser

from core import make_comments

MAX_TEXT = 2000
MAX_EXPECT = 4000
MAX_STYLES = 5
# Deeper than this, a make's markup is not edited here (review 4b M1: a page of 85,000 unclosed tags would otherwise cost
# the server memory and time with the square of its depth). Ask Kairos still can.
MAX_DEPTH = 256
# Theme colours by token: the Kairos palette, as fixed values (a make's page does not have Kairos's CSS variables).
COLOURS = {
    "ink": "#2b2118", "ink-soft": "#5c4f42", "paper": "#fffaf2", "cream": "#f3eadb", "gold": "#c8963e",
    "gold-deep": "#9a6d24", "sage": "#6f8a6a", "clay": "#b5654a", "sky": "#4f7396", "night": "#1b1714",
}
# name: (kind, low, high); kind is "colour", "px" or a tuple of the allowed words.
TWEAKS = {
    "color": ("colour", None, None),
    "font-size": ("px", 8, 160),
    "letter-spacing": ("px", -5, 20),
    "border-radius": ("px", 0, 200),
    "text-align": (("left", "center", "right", "justify"), None, None),
}
SVG_TWEAKS = ("color", "font-size", "letter-spacing")
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
NOT_TEXT = {"script", "style", "template", "textarea", "title", "noscript", "iframe", "object", "svg", "math", "head",
            "html", "body", "select", "option", "canvas", "video", "audio"}
HEAD_ONLY = {"title", "meta", "link", "base", "style", "script", "noscript"}
_STEP = re.compile(r"([A-Za-z][A-Za-z0-9-]*)(?::nth-of-type\(([1-9][0-9]{0,4})\))?")
_MD_MARK = re.compile(r"^(\s{0,3}(?:#{1,6}\s+|[-*+]\s+|\d{1,9}[.)]\s+|>\s?)?)")
_ATTR = re.compile(r"""\s([^\s"'>/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?""")


class PatchError(ValueError):
    """A patch that cannot be applied, with a reason fit to show the person. `status` is the HTTP code."""
    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.status = status


# -- finding an element in HTML or SVG source -------------------------------------------------------------------------

class _Element:
    __slots__ = ("name", "key", "start", "open_end", "close_start", "end", "children", "counts", "depth", "on_path", "parent")

    def __init__(self, name, key, start, open_end, parent):
        self.name, self.key, self.start, self.open_end, self.parent = name, key, start, open_end, parent
        self.close_start = self.end = None
        self.children, self.counts, self.depth, self.on_path = 0, {}, 0, False


class _Locator(HTMLParser):
    """Walks the source once, keeping where each element's tags begin and end, and finds the one element at `want` (the
    path's steps, as the browser names them with nth-of-type). Only the elements on the way to it are remembered, and
    the depth is capped, so a page of deeply nested tags costs no more than its length (review 4b M1). `root` is "body"
    for an app (the model's head parts and the html/head/body tags are folded as the browser folds them) or "svg" for a
    diagram, whose tag names keep their case, as the browser's do. `count` is every element seen; `tangled` is set when
    a script or style holds "<!--" or "<![CDATA[", where a browser may read the tags after it differently."""

    def __init__(self, text: str, root: str, want: tuple = ()):
        super().__init__(convert_charrefs=True)
        self.text, self.root, self.want = text, root, want
        self.lines = [0]
        for match in re.finditer("\n", text):
            self.lines.append(match.end())
        self.top = _Element(root, root, 0, 0, None)
        self.top.on_path = True
        self.stack = [self.top]
        self.target = self.top if len(want) == 1 else None
        self.count = 0
        self.tangled = False
        self.in_head = False
        self.body_seen = False
        self.started = False  # an svg root opened

    def handle_data(self, data):
        if self.cdata_elem and ("<!--" in data or "<![CDATA[" in data):
            self.tangled = True

    def _index(self) -> int:
        line, col = self.getpos()
        return self.lines[line - 1] + col

    def _parent_for(self, name: str):
        if self.root == "body":
            if name in ("html", "body", "head"):
                return None
            if self.in_head or (not self.body_seen and len(self.stack) == 1 and name in HEAD_ONLY):
                return None
        elif not self.started:
            return None
        return self.stack[-1]

    def handle_starttag(self, tag, attrs):
        self._open(tag, closes=tag in VOID)

    def handle_startendtag(self, tag, attrs):
        self._open(tag, closes=True)

    def _open(self, tag, closes):
        start = self._index()
        raw = self.get_starttag_text() or ""
        key = tag.lower()
        name = key
        if self.root == "svg":
            spelled = re.match(r"<\s*([^\s/>]+)", raw)
            name = spelled.group(1) if spelled and spelled.group(1).lower() == key else key
        if self.root == "body" and self.in_head and name not in HEAD_ONLY and name not in ("head", "body", "html"):
            # Content in a head ends it, as in the browser: the element and what follows are the body's.
            self.in_head = False
        if self.root == "body":
            if name == "head":
                self.in_head = not closes
                return
            if name == "body":
                self.body_seen, self.in_head = True, False
                return
        elif key == "svg" and not self.started:
            self.started = True
            self.top.start, self.top.open_end = start, start + len(raw)
            if closes:
                self.top.close_start = self.top.end = start + len(raw)
            return
        parent = self._parent_for(name)
        if parent is None:
            return
        if self.root == "body" and not self.in_head and name not in HEAD_ONLY:
            self.body_seen = True  # content opens the body, so later scripts and styles are in it, as the browser does
        element = _Element(name, key, start, start + len(raw), parent)
        n = parent.counts.get(name, 0) + 1
        parent.counts[name] = n
        parent.children += 1
        self.count += 1
        element.depth = parent.depth + 1
        if element.depth > MAX_DEPTH:
            raise PatchError("This make's markup is nested too deeply to edit here. Ask Kairos instead.")
        if parent.on_path and element.depth < len(self.want) and self.want[element.depth] == f"{name}#{n}":
            element.on_path = True
            if element.depth == len(self.want) - 1:
                self.target = element
        if closes:
            element.close_start = element.end = element.open_end
        else:
            self.stack.append(element)

    def handle_endtag(self, tag):
        name = tag.lower()
        if self.root == "body" and name == "head":
            self.in_head = False
            return
        start = self._index()
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].key == name:
                # Elements left open inside it (an unclosed <p> or <li>) end where it ends, before its end tag.
                for open_element in self.stack[i + 1:]:
                    open_element.close_start = open_element.end = start
                self.stack[i].close_start, self.stack[i].end = start, self.text.find(">", start) + 1
                del self.stack[i:]
                return
        if self.root == "svg" and name == "svg" and len(self.stack) == 1 and self.top.close_start is None:
            self.top.close_start, self.top.end = start, self.text.find(">", start) + 1


def _steps(path: str, root: str) -> tuple:
    parts = path.split(">")
    if not parts or parts[0].lower() != root or len(parts) > MAX_DEPTH:
        raise PatchError("That part is not in this make.", 404)
    steps = [root]
    for part in parts[1:]:
        match = _STEP.fullmatch(part)
        if not match:
            raise PatchError("That part is not in this make.", 404)
        name = match.group(1) if root == "svg" else match.group(1).lower()
        steps.append(f"{name}#{int(match.group(2) or 1)}")
    return tuple(steps)


def _parse(text: str, path: str, root: str) -> _Locator:
    locator = _Locator(text, root, _steps(path, root))
    try:
        locator.feed(text)
        locator.close()
    except PatchError:
        raise
    except Exception:  # noqa: BLE001 - the model's markup can be anything; it is only read
        raise PatchError("This make's source could not be read for an edit. Ask Kairos instead.") from None
    return locator


def _locate(text: str, path: str, root: str, locator: "_Locator | None" = None) -> _Element:
    locator = locator or _parse(text, path, root)
    element = locator.target
    if element is None or element.close_start is None:
        raise PatchError("That part is drawn by the make's own code while it runs, so it is not in its source. "
                         "Ask Kairos to change it instead.", 404)
    return element


def _words(fragment: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]*>", "", fragment))).strip()


def _check_expect(current: str, expect) -> None:
    if expect is None:
        return
    if not isinstance(expect, str) or len(expect) > MAX_EXPECT:
        raise PatchError("That edit is not valid.")
    if re.sub(r"\s+", " ", expect).strip() != current:
        raise PatchError("That part changed since you picked it. Pick it again.", 409)


# -- the style attribute ----------------------------------------------------------------------------------------------

def _clean_style(style, kind: str) -> dict:
    allowed = SVG_TWEAKS if kind == "diagram" else tuple(TWEAKS)
    if not isinstance(style, dict) or not 1 <= len(style) <= MAX_STYLES:
        raise PatchError("Choose what to change.")
    out = {}
    for name, value in style.items():
        if name not in allowed:
            raise PatchError(f"{name!s:.40} is not something Tweak can change here.")
        rule, low, high = TWEAKS[name]
        if rule == "colour":
            if value not in COLOURS:
                raise PatchError("Pick one of the theme colours.")
            out["fill" if kind == "diagram" else "color"] = COLOURS[value]
        elif rule == "px":
            if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value or not low <= value <= high:
                raise PatchError(f"{name} goes from {low} to {high} px.")
            number = round(float(value), 1)
            out[name] = f"{int(number) if number.is_integer() else number}px"
        else:
            if value not in rule:
                raise PatchError(f"{name} is one of: {', '.join(rule)}.")
            out[name] = value
    return out


def _with_style(open_tag: str, changes: dict) -> str:
    """The start tag with `changes` set in its style attribute, and nothing else of it touched."""
    body_end = len(open_tag) - (2 if open_tag.endswith("/>") else 1)
    found = None
    for match in _ATTR.finditer(open_tag, 1, body_end):
        if match.group(1).lower() == "style":
            found = match
    declarations = {}
    if found is not None and found.group(2):
        value = found.group(2)
        value = html.unescape(value[1:-1] if value[0] in "\"'" else value)
        for part in value.split(";"):
            if ":" in part:
                key, _, val = part.partition(":")
                if key.strip():
                    declarations[key.strip().lower()] = val.strip()
    declarations.update(changes)
    css = "; ".join(f"{k}: {v}" for k, v in declarations.items())
    attribute = f' style="{html.escape(css, quote=True)}"'
    if found is not None:
        return open_tag[:found.start()] + attribute + open_tag[found.end():]
    return open_tag[:body_end].rstrip() + attribute + open_tag[body_end:]


# -- applying a patch ---------------------------------------------------------------------------------------------------

def _markup(kind: str, source: str, path: str, text, style, expect) -> str:
    root = "svg" if kind == "diagram" else "body"
    before = _parse(source, path, root)
    if before.tangled:
        # A script or style holding "<!--" or "<![CDATA[" may hide tags from the browser that this parser sees (review
        # 4b S2): an edit could then land where the person did not pick, even inside a script.
        raise PatchError("This make's source is too tangled to edit here safely. Ask Kairos instead.")
    element = _locate(source, path, root, before)
    inner = source[element.open_end:element.close_start]
    _check_expect(_words(inner), expect)
    if text is not None:
        if (element.children or element.key in NOT_TEXT or element.key in VOID or element.open_end == element.end
                or (kind == "diagram" and element.key not in ("text", "tspan"))):
            raise PatchError("Only a part with words and nothing inside it can take new words. Ask Kairos instead.")
        new = source[:element.open_end] + html.escape(text, quote=True) + source[element.close_start:]
    else:
        changes = _clean_style(style, kind)
        open_tag = source[element.start:element.open_end]
        new = source[:element.start] + _with_style(open_tag, changes) + source[element.open_end:]
    # Read it again: the same elements, the same part at the same path, holding just the new words (review 4b S2).
    after = _parse(new, path, root)
    moved = after.target
    if (after.count != before.count or after.tangled or moved is None or moved.key != element.key
            or (text is not None and (moved.children or _words(new[moved.open_end:moved.close_start]) != " ".join(text.split())))):
        raise PatchError("That edit would change more than the part you picked. Ask Kairos instead.")
    return new


def _document(source: str, place: str, text, style) -> str:
    if style is not None:
        raise PatchError("A document's look comes from Kairos. Change its words, or ask Kairos.")
    first, last = (int(n) for n in place.split("=", 1)[1].split("-"))
    lines = source.split("\n")
    if first > last or last > len(lines):
        raise PatchError("Those lines are not in this version.", 404)
    words = " ".join(text.split())
    if not words:
        raise PatchError("Write something first.")
    words = words.replace("<", "&lt;").replace(">", "&gt;")
    mark = _MD_MARK.match(lines[first - 1]).group(1)
    return "\n".join(lines[:first - 1] + [mark + words] + lines[last:])


def _code(source: str, place: str, text, style, expect) -> str:
    if style is not None:
        raise PatchError("Code has no look to tweak. Change the line, or ask Kairos.")
    n = int(place.split("=", 1)[1])
    lines = source.split("\n")
    if n > len(lines):
        raise PatchError("That line is not in this version.", 404)
    if "\n" in text or "\r" in text:
        raise PatchError("Edit one line at a time.")
    if expect is not None and expect.rstrip("\r") != lines[n - 1].rstrip("\r"):
        raise PatchError("That line changed since you picked it. Pick it again.", 409)
    ending = "\r" if lines[n - 1].endswith("\r") else ""
    lines[n - 1] = text + ending
    return "\n".join(lines)


def apply(kind: str, source: str, place, *, text=None, style=None, expect=None) -> str:
    """The make's source with the patch applied. Raises PatchError (with an HTTP status) when it cannot be."""
    if not make_comments.valid_place(kind, place):
        raise PatchError("That part is not one this make can name.")
    if (text is None) == (style is None):
        raise PatchError("An edit changes the words or the look, one at a time.")
    if text is not None:
        if not isinstance(text, str) or len(text) > MAX_TEXT:
            raise PatchError(f"New words are at most {MAX_TEXT} characters.")
        # No control characters (a diagram with one is not valid XML and stops drawing), but lines and tabs stay.
        text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", text)
    if expect is not None and (not isinstance(expect, str) or len(expect) > MAX_EXPECT):
        raise PatchError("That edit is not valid.")
    path = place.split("=", 1)[1]
    if kind in ("app", "diagram"):
        new = _markup(kind, source, path, text, style, expect)
    elif kind == "document":
        new = _document(source, place, text, style)
    else:
        new = _code(source, place, text, style, expect)
    if new == source:
        raise PatchError("That is already how it is.", 409)
    return new


def excerpt(kind: str, source: str, place: str, limit: int = 4000) -> str:
    """The source of one place, for Ask Kairos (core/chat_makes.resolve_change): an element's markup, a document's
    lines, or a line of code with two lines either side. Raises LookupError or ValueError when it is not there."""
    if not make_comments.valid_place(kind, place):
        raise ValueError("Invalid place")
    value = place.split("=", 1)[1]
    if kind in ("app", "diagram"):
        try:
            element = _locate(source, value, "svg" if kind == "diagram" else "body")
        except PatchError as error:
            raise LookupError(str(error)) from None
        return source[element.start:element.end][:limit]
    lines = source.split("\n")
    if kind == "document":
        first, last = (int(n) for n in value.split("-"))
    else:
        first = last = int(value)
        first, last = max(1, first - 2), last + 2
    if first > len(lines):
        raise LookupError("Not in this version")
    return "\n".join(lines[first - 1:last])[:limit]
