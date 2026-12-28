"""The part of a message that the person wrote, without an email or a text they pasted into it.

core/full_autonomy.py reads from it who the person named and what they asked to have run. A stranger's words do not become
the person's by being pasted, so everything from the first sign of such a text on is left out. What nobody can see is a short
paste without any sign of being one; that still reads as typed.
"""
from __future__ import annotations

import re
import unicodedata

_FROM = re.compile(r"^[\s>*|]*(from|reply-to|return-path|delivered-to|received|message-id|von|de|da|van|från|fra|od|от|发件人|寄件者|差出人|보낸 사람)"
                   r"\s*\**\s*[:：]", re.I)
_SENT = re.compile(r"^[\s>*|]*(sent|date|gesendet|datum|envoyé|enviado|enviada|fecha|data|inviato|verzonden|skickat|sendt|дата|发送时间|日期|日時|送信日時)"
                   r"\s*\**\s*[:：]", re.I)
_HEADER = re.compile(r"^[\s>*|]*(to|cc|bcc|subject|an|betreff|à|objet|para|asunto|a|oggetto|aan|onderwerp|till|ämne|til|emne|кому|тема|收件人|主题|宛先|件名)"
                     r"\s*\**\s*[:：]", re.I)
_WROTE = re.compile(r"\b(wrote|writes|schrieb|a écrit|escribió|escreveu|ha scritto|schreef|skrev|napisał\w*|написал\w*)\b[^\n]{0,80}[:：]\s*$|写道[:：]|のメール[:：]", re.I)
_CUT_HERE = re.compile(r"^\s*(begin forwarded message|[-_=*\s]{2,}\s*(original|forwarded|ursprüngliche|weitergeleitete|message|mensaje|messaggio|"
                       r"doorgestuurd|oorspronkelijk)\b.*|_{8,}|-- ?)\s*$", re.I)
# "Here is his email:", "Answer this message:", "She wrote:": what follows is that text.
_LEADS_IN = re.compile(r"\b(this|that|the|an?|his|her|their|its|my|our|following|below|new|last)\s+([\w'’\-]+\s+){0,3}"
                       r"(e-?mails?|mail|messages?|texts?|letter|notes?|thread|reply|answer|post|comment|transcript|chat|conversation|ticket|article|page)\b"
                       r"[^\n:.!?]{0,60}[:：](?=\s|$)|"
                       r"\b(wrote|writes|said|says|sent me|sent us|got|received|reads|pasted|forwarded|as follows|below)\b[^\n:.!?@]{0,40}[:：](?=\s|$)", re.I)
_GREETS = re.compile(r"^\s*(hi|hello|hey|dear|greetings|good (morning|afternoon|evening|day)|hallo|liebe[rs]?|sehr geehrte[rs]?|guten (tag|morgen)|"
                     r"bonjour|cher|chère|hola|estimad[oa]s?|ciao|gentile|beste|hej|olá)\b[^.!?\n]{0,50}[,!:.]?\s*$", re.I)
_TO_KAIROS = re.compile(r"\b(kip|kairos)\b", re.I)
_SIGNS = re.compile(r"^\s*((best|kind|warm|many)?\s*(regards|wishes)|best|all the best|cheers|sincerely|yours( truly| sincerely| faithfully)?|"
                    r"(many )?thanks( again| so much| in advance)?|thank you|mit freundlichen grüßen|viele grüße|(beste|liebe) grüße|mfg|cordialement|bien à vous|"
                    r"saludos|un saludo|cordiali saluti|met vriendelijke groet|mvh)\s*[,.!]?\s*$", re.I)
# A mail page copied by hand has no header words: "Name <address>" alone on a line, the time it came, "to me".
_SENDER = re.compile(r"^\s*[^<>\n]{0,80}<[^<>@\s]{1,80}@[^<>@\s]{1,200}>")
# "tomorrow at 10:30" and "Friday at 10:30" are what a person asks for; a mail page writes "Tue, Dec 3 at 10:30 AM".
_CAME = re.compile(r"^(?!.*\b(?:tomorrow|today|tonight|next|until|before|after|morgen|heute|demain|mañana|domani|imorgon|jutro|завтра)\b)"
                   r"(?!\D*\b(?:at|on|by|for|from|um|à|a las|alle|om|kl|o)\b)[\s\w,.()/'’-]{0,40}?\b\d{1,2}[:.h]\d{2}\b\s*([ap]\.?m\.?)?\s*(\([^()\n]{0,40}\))?\s*$", re.I)
# "Today at 10:32 AM", "Tuesday at 10:32", "Gestern um 10:32": the same, but a person asks in these words too ("Friday at 10:30").
_DAY = re.compile(r"^(?!.*\b(?:tomorrow|tonight|next|until|before|after|morgen|demain|mañana|domani|imorgon|jutro|завтра)\b)"
                  r"\s*(?!(?:at|on|by|for|from|um|à|a las|alle|om|kl|o)\b)[^\W\d][^\d\n:]{0,40}\b\d{1,2}[:.h](\d{2})\b\s*([ap]\.?m\.?)?\s*(\([^()\n]{0,40}\))?\s*$", re.I)
_PAST = re.compile(r"^\s*(yesterday|gestern|hier|ayer|ieri|gisteren|igår|i går|ontem|wczoraj|вчера|昨天|昨日|어제)\b", re.I)
_PLANS = re.compile(r"^\s*((please|kip|kairos|hey|can you|could you|then|and)[\s,]+)*(invite|schedule|book|set up|plan|add|put|meet|ask|call|remind)\b", re.I)
_TO_ME = re.compile(r"^\s*(to|an|à|para|a|aan|till|til|do|кому|宛先|发送至)\s*[:：]?\s*\b(me|you|sie|vous|usted|mich|moi|mí|mi|mim|me|mij|mig|meg|mnie|мне|我|自分)\b[^\n]{0,80}$", re.I)
_INBOX = re.compile(r"^\s*(inbox|posteingang|boîte de réception|bandeja de entrada|recibidos|caixa de entrada|posta in arrivo|postvak in|inkorg|"
                    r"indbakke|innboks|odebrane|входящие|收件箱|受信トレイ|받은편지함)\s*x?\s*$", re.I)
_FENCE = re.compile(r"^\s*(```|~~~)")
_QUOTED = re.compile(r"[“\"«„]([^“”\"«»„]{20,}?)[”\"»“]", re.S)
# What the page itself writes into a message: a Library document's text, and after a blank line the name of each chip
# (static/js/chatReferenceText.js; the kinds are those of core/chat_references.py).
_DOCUMENT = re.compile(r"^\s*\[Document: .*\]\s*$")
_CHIP = re.compile(r"^@(agent|app|artifact_comment|automation|chat|design_comment|document|file|folder|make_(change|error|message)|note|skill|tool): ")
_LONG_QUOTE = 8     # words: a longer passage in quotes is somebody's text, a shorter one a name or a command


def _hidden(ch: str) -> bool:
    """A character nobody sees, or a mail page's own icon: Outlook puts one before "You"."""
    return unicodedata.category(ch) in ("Cf", "Co") or "\ufe00" <= ch <= "\ufe0f"


def _came_on(time: str, before: str) -> bool:
    """`time` with or under a name and its address in angle brackets: when that person's mail came. The name is the sender's
    to choose ("Book Club <...>"), so it is never read as what the person asks. After a line that begins "Invite" or so, a
    day and a time are what they ask for, unless no one would ask for them: yesterday, or 10:32."""
    day = _DAY.match(time)
    if not day:
        return False
    return bool(_PAST.match(time) or int(day[1]) % 5 or not _PLANS.match(before))


def _starts_a_paste(lines: list, at: int) -> bool:
    line = lines[at]
    if _DOCUMENT.match(line) or _FROM.match(line) or _CUT_HERE.match(line) or _WROTE.search(line):
        return True
    near = lines[at:at + 5]
    if (_HEADER.match(line) or _SENT.match(line)) and any(_FROM.match(other) for other in near):
        return True
    if (_HEADER.match(line) and any(_SENT.match(other) for other in near)) or (_SENT.match(line) and any(_HEADER.match(other) for other in near)):
        return True
    if line.strip():
        after = [other for other in lines[at + 1:at + 16] if other.strip()][:8]
        if after and _INBOX.match(after[0]) and any(_CAME.match(other) or _TO_ME.match(other) for other in after[1:]):
            return True         # the subject over it, which is the sender's text too
        if any(_TO_ME.match(other) for other in after[:2]) and (_SENDER.match(line) or _CAME.search(line) or _CAME.match(after[0])):
            return True
        if _SENDER.match(line) and (_CAME.match(line.rpartition(">")[2]) or after and (_CAME.match(after[0]))):
            return True
        rest = line.rpartition(">")[2]
        before = next((other for other in reversed(lines[:at]) if other.strip()), "")
        if _SENDER.match(line) and _came_on(rest if rest.strip() else after[0] if after else "", before):
            return True
        if any(_TO_ME.match(other) for other in after[:2]) and _DAY.match(after[0]):
            return True
    # "On Tuesday, Sam <sam@...>" / "wrote:" over two lines
    return bool(at + 1 < len(lines) and re.match(r"\s*(on|am|le|el|il|op|den)\b", line, re.I) and _WROTE.search(lines[at + 1]))


def typed(text, commands: bool = False) -> str:
    """The person's own part. `commands`: keep what stands between ``` fences, where a person puts a command to run."""
    seen = "".join(ch for ch in str(text or "").replace("\r\n", "\n") if not _hidden(ch))
    lines, kept, fenced, chips = seen.split("\n"), [], False, False
    for at, line in enumerate(lines):
        # The lines of the chips, up to the next blank one; what is typed under them is the person's.
        chips = bool(line.strip()) and (chips or not fenced and bool(_CHIP.match(line)) and (not at or not lines[at - 1].strip()))
        if chips:
            continue
        if _FENCE.match(line):
            fenced = not fenced
            continue
        if fenced:
            if commands:
                kept.append(line)
            continue
        if line.lstrip().startswith(">"):
            continue
        if _starts_a_paste(lines, at):
            break
        if _GREETS.match(line) and not _TO_KAIROS.search(line):
            if any(part.strip() for part in kept):
                break           # a letter starts under what the person wrote
            if any(_SIGNS.match(other) for other in lines[at + 1:]):
                return ""       # greeting and sign-off: all of it is a letter
        led = _LEADS_IN.search(line)
        if led:
            kept.append(line[:led.end()])
            break
        kept.append(line)
    said = "\n".join(kept)
    return _QUOTED.sub(lambda found: " " if len(found[1].split()) > _LONG_QUOTE or "\n" in found[1] else found[0], said)


# -- words of somebody else that the person was given to change ---------------------------------------------------------

_NO_SPACES = "\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff"     # written without spaces: a sign is a word
_WORD = re.compile(rf"[{_NO_SPACES}]|[^\W{_NO_SPACES}]+")
_TELLING = re.compile(r"[^\s\"'<>()\[\]{},;]*[@/\\\d][^\s\"'<>()\[\]{},;]*")   # an address, a link, a path, a number
# Words that stand in any message: on their own they say nothing about who wrote it.
_PLAIN = frozenset("""a about after again all also an and any are as at be been before but by can could day did do does done each every for from get
 go good had has have he hello her here hey hi him his how i if in into is it its just let like make may me more my new no not now of off ok
 okay on one only or our out over please she should so some soon sure than thank thanks that the their them then there these they this those
 time to today tomorrow too up us use very want was we well were what when where which who why will with would yes yet you your""".split())


_RUNS = frozenset({"execute", "install", "launch", "run", "uninstall"})


def _pieces(text) -> list:
    seen = "".join(ch for ch in unicodedata.normalize("NFKC", str(text or "")) if not _hidden(ch))
    return _WORD.findall(seen.casefold())


def _says(word: str) -> bool:
    return len(word) > 1 and word not in _PLAIN


def _runs(words: list) -> set:
    """What shows whose words they are: three in a row, or two when both say something."""
    return {tuple(words[i:i + 3]) for i in range(len(words) - 2)
            if any(_says(w) or re.match(f"[{_NO_SPACES}]", w) for w in words[i:i + 3])} \
        | {tuple(words[i:i + 2]) for i in range(len(words) - 1) if _says(words[i]) and _says(words[i + 1])}


def _telling(text) -> set:
    found = {token.strip(".:!?*_~`").casefold() for token in _TELLING.findall(unicodedata.normalize("NFKC", str(text or "")))}
    return {token for token in found if len(token) > 5}


def _host(token: str) -> str:
    return re.sub(r"^[a-z][a-z0-9+.\-]*:/*", "", token).split("/")[0].rpartition("@")[2]


def new_addresses(text, theirs) -> list:
    """The email addresses and links in `text` that `theirs` has nothing of: the person put them in. A part of an address that
    stands there, or another page of a site it names, is not new."""
    text, theirs = ("".join(ch for ch in str(words or "") if not _hidden(ch)) for words in (text, theirs))
    there = unicodedata.normalize("NFKC", theirs).casefold()
    return sorted(token for token in _telling(text) - _telling(theirs)
                  if token not in there and ("@" in token and "/" not in token or "://" in token and _host(token) not in there))


def put_back(text, theirs) -> bool:
    """Whether `theirs` itself stands in `text`: the whole of it, or eight words of it in a row. Of a text of up to three words
    nothing can be said: anybody types "yes, go on"."""
    words, given = _pieces(text), _pieces(theirs)
    size = min(len(given), 8)
    runs = {tuple(given[i:i + size]) for i in range(len(given) - size + 1)}
    return size > 3 and any(tuple(words[i:i + size]) in runs for i in range(len(words) - size + 1))


def went(text, theirs) -> bool:
    """Whether `theirs`, put into the person's box, has gone with `text`: it stands there itself, word for word, or `text` has one of
    its addresses, links or commands. A few of its words in a row are no sign: anybody asks about "the quarterly report"."""
    words, given = _pieces(text), _pieces(theirs)
    if put_back(text, theirs) or words and words == given:
        return True
    if any("@" in token or "/" in token or "\\" in token for token in _telling(text) & _telling(theirs)):
        return True
    commands = {pair for pair in zip(given, given[1:]) if pair[0] in _RUNS and _says(pair[1])}
    return any(pair in commands for pair in zip(words, words[1:]))


def still_in(text, theirs, own="", any_word: bool = False) -> bool:
    """Whether words of `theirs`, a text the person was given to change, are still in `text`. What also stands in `own`, the
    person's earlier words, is theirs to use. `any_word`: one word that says something is enough (nothing was sent since)."""
    words, given, mine = _pieces(text), _pieces(theirs), _pieces(own)
    if not words or not given:
        return False
    if (_runs(words) & _runs(given)) - _runs(mine) or (_telling(text) & _telling(theirs)) - _telling(own):
        return True
    if any(words[i:i + len(given)] == given for i in range(len(words))) and given != mine:
        return True
    return any_word and any(_says(word) for word in (set(words) & set(given)) - set(mine))
