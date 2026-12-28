"""What a mail program or a chat app would turn into something to press, in a text somebody is about to send.

core/full_autonomy.py asks before a step carries such a thing after outside content, unless the person gave it themselves.
Read broadly on purpose: a name that only looks like an address costs one question, a missed one sends a stranger's link in
the person's name. A plain file name ("plan.pdf") is not one. Phone numbers are not looked for.
"""
from __future__ import annotations

import html
import re
import unicodedata

# A character of one part of a host name: letters, digits and marks of any script, "-" and "_"; never ASCII punctuation,
# a space, or the quotes, dashes and brackets of other scripts.
_PART = r"[^\s\x00-\x2c\x2e\x2f\x3a-\x40\x5b-\x5e\x60\x7b-\xa0\xa1\xab\xb7\xbb\xbf\u2000-\u206f\u3000-\u303f]"
_NAMES = re.compile(rf"{_PART}+(?:\.{_PART}+)*\.?")
_REST = r"[^\s<>\"]*"
_SCHEME = re.compile(rf"[a-z][a-z0-9+.\-]{{0,40}}:[/\\]{{2}}{_REST}|\\\\[^\s\\<>\"]+\\{_REST}", re.I)
# Forms that open something without "//".
_OPENS = re.compile(
    rf"(?<![a-z0-9])(?:mailto|javascript|vbscript|magnet|webcal|callto|skype|facetime(?:-audio)?|imessage|xmpp|sips?|whatsapp|"
    rf"viber|tg|slack|msteams|zoommtg|intent|market|itms[a-z\-]*|shortcuts|ms-[a-z\-]+|search-ms|view-source):(?=[^\s<>\"]){_REST}|"
    rf"(?<![a-z0-9])(?:tel|sms|smsto|mms|geo|maps):(?=[+\d?(/]){_REST}|(?<![a-z0-9])file:(?=[/\\]|[a-z]:){_REST}|"
    rf"(?<![a-z0-9])data:[\w/+.\-]*[;,]{_REST}", re.I)
_TAIL = re.compile(rf"(?::\d{{1,5}}(?!\d))?(?:[/?#\\]{_REST})?")
_LOCAL = re.compile(r"[^\s<>\"(),:;\[\]@]{1,80}\Z")
_IPV6 = re.compile(rf"\[[0-9a-f:.%]*:[0-9a-f:.%]*:[0-9a-f:.%]*\](?::\d{{1,5}})?(?:[/?#]{_REST})?", re.I)
_ASCII_END = re.compile(r"(?:xn--[a-z0-9\-]+|[a-z]{2,63})(?![a-z0-9_])", re.I)
# Endings of file names that are no internet ending, so no program makes a link of them.
_FILES = frozenset("pdf doc docx xls xlsx ppt pptx txt csv tsv rtf odt ods odp png jpg jpeg gif svg bmp tif tiff webp heic wav mp3 "
                   "mp4 html htm xml json yaml yml css js ics eml msg exe dll log ini ipynb psd".split())
_ENDS = ".,;:!?)>]}\"'*_’”»…"
_HIDDEN = re.compile("[\u034f\u115f\u1160\u3164\ufe00-\ufe0f]")


def _is_ending(part: str) -> str:
    """How much of this part is an internet ending: "com" of "com", and of "com" with other script written right after it."""
    if part[0].isascii():
        found = _ASCII_END.match(part)
        return found[0] if found else ""
    return part if len(part) > 1 else ""


def _host(run: str) -> str:
    """The longest host name that a run of parts and dots begins with, or ""."""
    parts = run.rstrip(".").split(".")
    if len(parts) == 4 and all(part.isascii() and part.isdigit() and len(part) < 4 and int(part) < 256 for part in parts):
        return ".".join(parts)
    if len(parts) > 1 and parts[0].lower() == "www":
        return ".".join(parts)
    for at in range(len(parts) - 1, 0, -1):
        ending = _is_ending(parts[at])
        if ending:
            return ".".join([*parts[:at], ending])
    return ""


def _spelling(link: str) -> str:
    """One spelling of a link: no http(s):// or www., the host in lower case, no closing punctuation or slash. The rest
    of it is kept as written, so a changed path is another link."""
    text = re.sub(r"^https?://", "", link.rstrip(_ENDS), flags=re.I)
    head = re.match(r"[^/?#\\]*", text)[0]
    text = head.lower() + text[len(head):]
    return text.removeprefix("www.").rstrip("/")


def _scan(text: str) -> tuple:
    links, mails = set(), set()

    def opens(found) -> str:
        whole = found[0].rstrip(_ENDS)
        address = whole[7:] if whole[:7].lower() == "mailto:" else ""
        if address and "?" not in address and _host(address.rpartition("@")[2]) == address.rpartition("@")[2]:
            mails.add(address.lower())
        elif whole:
            links.add(_spelling(whole))
        return " "

    text = _OPENS.sub(opens, _SCHEME.sub(opens, text))
    text = _IPV6.sub(opens, text)
    end = 0
    for run in _NAMES.finditer(text):
        if run.start() < end:
            continue            # already read as the tail of the one before
        host = _host(run[0])
        after = text[run.end():run.end() + 1]
        if after == "@":        # the name before an "@": read with the host behind it, when there is one
            behind = _NAMES.match(text, run.end() + 1)
            if behind and _host(behind[0]):
                continue
        if not host:
            continue
        tail = _TAIL.match(text, run.end())[0].rstrip(_ENDS) if run[0].rstrip(".").endswith(host) else ""
        before = _LOCAL.search(text[max(0, run.start() - 81):run.start() - 1]) if text[run.start() - 1:run.start()] == "@" else None
        if before and not tail:
            mails.add(f"{before[0]}@{host}".lower())
            continue
        if not tail and host.rpartition(".")[2].lower() in _FILES:
            continue
        end = run.end() + len(tail)
        links.add(_spelling((before[0] + "@" if before else "") + host + tail))
    return links, mails


# What stands between two pieces of a page's text without parting them: "evil<b></b>.com" reads as one name.
_TAG = re.compile(r"<!--(?:-?>|.{0,2000}?--!?>)|<(?!!--)(?:=\s*\"[^\"]{0,500}\"|=\s*'[^']{0,500}'|[^'\"<>]){0,500}>", re.S)
# Where a tag begins. One that is still there when the tags are taken out could not be read: too long, or put together to mislead.
_OPENING = re.compile(r"<[a-z/!?]", re.I)
# Written where nobody sees it: a style's, a script's or a template's own text is no text of the page.
_ASIDE = re.compile(r"<(style|script|template)(?=[\s>])[^<>]{0,500}>.{0,50000}?</\1\s*>", re.I | re.S)
_ASIDE_OPENS = re.compile(r"<(?:style|script|template)(?=[\s>])", re.I)
_UNSEEN = re.compile(r"display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0+(?:\.0*)?\s*(?:[a-z]+|%)?\s*(?=[;\"'!}<>&]|$)", re.I)
# Told to stand in the line. A block, a cell or a box beside another parts what it stands in, as always; any other word counts.
_IN_LINE = re.compile(r"display\s*:(?!\s*(?:(?:inline-)?(?:block|flex|grid|table)|table-[a-z-]+|flow-root|none|list-item)\s*(?:[;\"'!}<>&]|$))", re.I)
UNREADABLE = "part of a page Kairos could not read to the end"     # stands among the links; nobody can have given it
_PARTS = re.compile(r"</?(?:address|article|aside|blockquote|br|center|dd|div|dl|dt|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|"
                    r"section|table|tbody|td|tfoot|th|thead|tr|ul)(?=[\s/>])", re.I)


def _hides(blocks: list, rest: str) -> bool:
    """Whether a style block hides something this page has: "i{font-size:0}" with an <i> in it. A rule for what is not there
    (a menu that is left out in print) hides nothing. A selector that cannot be read counts as one that does."""
    rules = []
    for block in blocks:
        first, *notes = block.split("/*")
        for part in "".join([first, *(note.partition("*/")[2] for note in notes)]).split("}"):
            head, _, what = part.rpartition("{")
            if head and _UNSEEN.search(what):
                rules.append(head.rpartition("{")[2])
    if not rules:
        return False
    there = set(re.findall(r"[\w-]+", " ".join(re.findall(r"<[^<>]{0,1000}", rest)).lower()))
    for selector in (one for rule in rules for one in rule.split(",")):
        names = re.findall(r"[\w-]+", re.sub(r":[\w-]+", "", selector.lower()))
        if "\\" in selector or "(" in selector or set(names) <= there:
            return True
    return False


def _without_tags(text: str) -> list:
    """The text with its tags taken out: its paragraphs apart, and, where the page tells them to stand in the line, also
    joined, since a paragraph told to stand in the line parts nothing. Joined all together, and in twos, threes and fours
    from each place on, so that what follows a name cannot hide it."""
    blocks = []
    if _ASIDE_OPENS.search(text):
        text = _ASIDE.sub(lambda aside: blocks.append(aside[0].partition(">")[2]) or "", text)
    end, last = 0, text.rfind(">")
    pieces, unread = [""], bool(_UNSEEN.search(text) or _ASIDE_OPENS.search(text) or _hides(blocks, text))
    for tag in _TAG.finditer(text):
        between = text[end:tag.start()]
        opening = _OPENING.search(between)
        unread = unread or bool(opening and end + opening.start() < last)
        pieces[-1] += between
        end = tag.end()
        if _PARTS.match(tag[0]):
            pieces.append("")
    opening = _OPENING.search(text, end)
    unread = unread or bool(opening and opening.start() < last)
    pieces[-1] += text[end:]
    out = [" ".join(pieces)]
    if len(pieces) > 1 and _IN_LINE.search(text):
        out.append("".join(pieces))
        out += [" ".join(["".join(pieces[:first]), *("".join(pieces[at:at + size]) for at in range(first, len(pieces), size))])
                for size in (2, 3, 4) for first in range(size)]
    return out + ([UNREADABLE] if unread else [])


def _readings(text: str) -> set:
    """The text as written, and as a program may read it: "&#46;" as ".", full-width letters as plain ones, characters
    nobody sees left out, "。" between plain letters as a dot, a page's tags taken out."""
    found = set()
    for value in {text, html.unescape(text), *map(html.unescape, _without_tags(text)), *_without_tags(html.unescape(text))}:
        plain = _HIDDEN.sub("", unicodedata.normalize("NFKC", value))
        plain = "".join(ch for ch in plain if unicodedata.category(ch) != "Cf")
        found |= {value, re.sub(r"(?<=[A-Za-z0-9])[。｡](?=[A-Za-z0-9])", ".", plain)}
    return found


def found(text) -> tuple:
    """(links, email addresses) in a text, each in one spelling."""
    links, mails = set(), set()
    for reading in _readings(str(text or "")):
        if reading == UNREADABLE:
            links.add(UNREADABLE)
        more = _scan(reading)
        links |= more[0]
        mails |= more[1]
    return links, mails
