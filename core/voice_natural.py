"""Natural sound (2.4.0 audit, Voice §3; host feature `voice_natural`): what is said, where it is cut
into clauses, how the pieces join, and how each voice is chosen. Pure text and PCM rules: no model, no audio device, no
network, so every part is checked offline (scripts/test_voice_natural.py). Whether it *sounds* better is a listening
test and needs a live run (scripts/voice_listening.py builds the protocol).

- `wants_verbatim` / `spoken_projection`: a long written answer becomes the outcome and one useful detail; tables, code,
  links and citations stay on screen; numbers, negations and names are kept as they are; "I've saved it" is said only
  when it was verified. Someone who asks for the words read out gets all of them.
- `ClauseBuffer`: streamed text cut at semantic pauses, locale aware; it holds an unfinished amount, abbreviation or date,
  and its first clause is a complete short one so the voice starts early.
- `PrefetchPlanner`: how many clauses are rendered ahead, raised by an underrun (playback caught up with synthesis) and
  lowered after a clean run.
- `join` / `trim_silence`: the silence at a join between two rendered clauses is capped, never cut into a consonant.
- `Guide`: the person's pace and pronunciation list (Kip, Kairos, people's names), kept per account, checked against what
  a voice engine can do; no filler, laughter or emotion effects are ever added.
- `profile`: a calm, concise default for Kip, a neutral readout for ordinary chat, one stable voice for each bot.
"""
import hashlib
import re
from array import array
from pathlib import Path
from typing import Optional

from core import voice_style

FEATURE = "voice_natural"


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


# -- the spoken projection -------------------------------------------------------------------------------------------

_VERBATIM = re.compile(
    r"\b(?:read|say|speak)\b[^.?!]{0,40}\b(?:(?:word|verbatim)[\s-]*(?:for|by)?[\s-]*(?:word)?|exactly|exact words|"
    r"in full|out loud|aloud|all of it|the whole (?:thing|message|text)|it back to me)\b|\bverbatim\b|\bword for word\b", re.I)
_TABLE_ROW = re.compile(r"^\s*\|.*\|\s*$|^\s*[-:| ]{3,}$", re.M)
_CITATION = re.compile(r"\s*\[(?:\d{1,3}|[a-z]\d?)\]|\s*\((?:source|sources|see|via|ref)[^)]*\)|\s*†\d*", re.I)
_CLAIM = re.compile(r"\b(?:i(?:'ve| have)?|we(?:'ve| have)?)\s+(?:just\s+)?(?:updated|saved|sent|created|booked|scheduled|deleted|"
                    r"posted|added|moved|renamed|filed|published)\b", re.I)
_SENTENCE = re.compile(r"(?<=[.!?])\s+(?=[A-Z\"'(\[0-9])")
_DETAIL = re.compile(r"\d|\b(?:not|no|never|cannot|can't|won't|don't|doesn't|isn't|wasn't|without|except)\b|(?<=[a-z,] )[A-Z][a-z]+")
_MAX_SENTENCE_WORDS = 34
_COUNT = re.compile(r"\b(?:two|three|four|five|several|a few|[2-5])\b", re.I)
_ORDINAL = re.compile(r"(?:the |an?)?(?:first|second|third|fourth|fifth|other|another|last)\b", re.I)


def wants_verbatim(request: str) -> bool:
    """The person asked for the words themselves, not a summary of them ("read it back to me word for word")."""
    return bool(_VERBATIM.search(str(request or "")))


def _sentences(text: str) -> list:
    return [s.strip() for s in _SENTENCE.split(" ".join(str(text or "").split())) if s.strip()]


def spoken_projection(answer: str, *, verbatim: bool = False, verified: bool = True, max_sentences: int = 2) -> str:
    """The words to say for a written answer. The outcome comes first, then one useful detail, and a closing question only
    when the answer ends in one. `verified`: the work the answer reports (a saved draft, a sent note) is confirmed; when it
    is not, a sentence that claims it is left out, so a voice never says "I've saved it" before it has. `verbatim`
    bypasses all of this: the whole answer is read, only made speakable (markdown removed). The written answer is never changed."""
    if verbatim:
        return voice_style.strip_for_speech(answer)
    text = _TABLE_ROW.sub("", str(answer or ""))
    text = voice_style.strip_for_speech(text)
    text = _CITATION.sub("", text)
    sentences = _sentences(text)
    if not verified:
        sentences = [s for s in sentences if not _CLAIM.search(s)]
    if not sentences:
        return ""
    question = sentences[-1] if len(sentences) > 2 and sentences[-1].endswith("?") else ""
    body = sentences[:-1] if question else sentences
    if not body:
        return question
    chosen = [body[0]]
    listed = [s for s in body[1:] if _ORDINAL.match(s)]
    if max_sentences > 1 and len(listed) > 1 and _COUNT.search(body[0]):
        chosen += listed                    # "There are two ways": naming only the first would mislead
    elif max_sentences > 1:
        # One useful detail: the first later sentence that carries a number, a name or a negation, short enough to say.
        rest = body[1:]
        detail = next((s for s in rest if _DETAIL.search(s) and len(s.split()) <= _MAX_SENTENCE_WORDS), None)
        if detail is None and rest and len(rest[0].split()) <= _MAX_SENTENCE_WORDS:
            detail = rest[0]
        if detail:
            chosen.append(detail)
    return " ".join(chosen + ([question] if question else []))


_EFFECTS = re.compile(r"\[(?:laughs?|laughter|sighs?|chuckles?|gasps?|whispers?|excited|sad|angry|cheerful|pause|breath)[^\]]*\]|"
                      r"\((?:laughs?|laughter|sighs?|chuckles?|gasps?|whispers?)\)|\*(?:laughs?|sighs?|chuckles?|gasps?)\*", re.I)


def strip_effects(text: str) -> str:
    """No fabricated laughter, sighs or emotion tags: whatever a model wrote as a stage direction is not read or acted on."""
    cleaned = re.sub(r"\s{2,}", " ", _EFFECTS.sub(" ", str(text or "")))
    return re.sub(r"\s+([.,;:!?])", r"\1", cleaned).strip()


# -- the locale clause buffer ----------------------------------------------------------------------------------------

_ABBREVIATIONS = {
    "en": {"mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "mt", "vs", "etc", "inc", "ltd", "co", "no", "fig", "approx", "dept",
           "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec", "a.m", "p.m", "e.g", "i.e", "u.s", "u.k"},
    "es": {"sr", "sra", "dr", "dra", "av", "etc", "ud", "uds", "pág", "núm", "ej"},
    "fr": {"m", "mme", "mlle", "dr", "pr", "st", "ste", "etc", "av", "cf", "env"},
    "de": {"hr", "fr", "dr", "prof", "nr", "str", "bzw", "ca", "usw", "z.b", "d.h", "u.a"},
}
_CLOSERS = {"en": ".!?", "es": ".!?", "fr": ".!?", "de": ".!?", "ja": "。！？", "zh": "。！？", "ko": ".!?"}
_SOFT = {"en": ",;:—–", "es": ",;:—", "fr": ",;:—", "de": ",;:—", "ja": "、，", "zh": "，、；：", "ko": ","}
_CURRENCY = re.compile(r"(?:[$€£¥]\s?\d[\d,]*|\d[\d,]*)\.?$")
FIRST_CLAUSE_MIN_WORDS = 3
SOFT_MIN_WORDS = 7
HARD_MAX_CHARS = 220


class ClauseBuffer:
    """Cuts streamed text into clauses to speak. `feed(delta)` returns the clauses that are complete; `finish()` returns the
    rest. A cut is held back when it would split an amount ("$3.50"), an abbreviation ("Dr. Lee", "a.m."), a date ("Dec. 19")
    or a decimal, and a comma is only a cut once the clause is long enough to be said as one phrase. The first clause is the
    first complete short one (at least three words), so the voice starts while the rest is still being written."""

    def __init__(self, locale: str = "en"):
        self.language = (locale or "en").lower().split("-")[0].split("_")[0]
        self.closers = _CLOSERS.get(self.language, _CLOSERS["en"])
        self.soft = _SOFT.get(self.language, _SOFT["en"])
        self.abbreviations = _ABBREVIATIONS.get(self.language, set())
        self.pending = ""
        self.sent = 0

    def _words(self, text: str) -> int:
        return len(text.split()) if self.language not in ("ja", "zh") else max(1, len(text) // 2)

    def _held(self, text: str, at: int) -> bool:
        """Is the closer at text[at] part of something that is not finished?"""
        mark = text[at]
        if mark not in ".":
            return False
        before = text[:at]
        after = text[at + 1:at + 2]
        if after and after.isdigit():
            return True                                     # 3.5, 12.30, v2.1
        if after and after.isalpha() and self.language not in ("ja", "zh"):
            return True                                     # summary_v2.docx, example.com
        if not after:
            # The text ends at this dot: an amount or a date may continue in the next piece ("$3." then "50").
            if _CURRENCY.search(before + "."):
                return bool(re.search(r"[$€£¥]\s?\d[\d,]*$", before))
        last = re.split(r"[\s(\"'\[]+", before)[-1].lower().rstrip(".")
        if last == "no" and after and not re.match(r"\s*\d", text[at + 1:]):
            return False                                    # "No. Not yet." is a sentence; "No. 4" is not
        if last in self.abbreviations or (len(last) == 1 and last.isalpha()):
            return True                                     # Dr. / St. / initials (J. Smith)
        if re.search(r"(?:^|\s)(?:jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)$", before.lower()) and not after:
            return True
        return False

    def _cut(self, final: bool) -> Optional[int]:
        text = self.pending
        words_seen = 0
        for index, char in enumerate(text):
            if char in self.closers:
                end = index + 1
                while end < len(text) and text[end] in "\"')]”’":
                    end += 1
                if end >= len(text) and not final:
                    # A closer at the very end of what has arrived: wait for the next character before cutting
                    # (the next one may be a digit, a quote or the rest of an abbreviation).
                    if char == "." or self.language in ("en", "es", "fr", "de"):
                        return None
                if self._held(text, index) and not (final and end >= len(text)):
                    continue
                if char in "?!" and end < len(text) and text[end] not in " \n" and self.language in ("en", "es", "fr", "de"):
                    continue
                return end
            if char in self.soft:
                if self.language not in ("ja", "zh") and index + 1 < len(text):
                    beside = text[index + 1]
                    if char in ",;:" and not beside.isspace():
                        continue                           # 3:30, 1,200, a:b
                    if char in "—–" and beside.isdigit() and text[index - 1:index].isdigit():
                        continue                           # 4–5 days
                head = text[:index + 1]
                limit = FIRST_CLAUSE_MIN_WORDS + 1 if self.sent == 0 and char in ",—–;:" else SOFT_MIN_WORDS
                if self._words(head) >= limit and (index + 1 < len(text) or final) and not re.search(r"\d,$", head):
                    if index + 1 < len(text) and text[index + 1].isdigit() and char == ",":
                        continue                           # 1,200
                    return index + 1
            if char == "\n":
                if self._words(text[:index]) >= 1:
                    return index + 1
        if len(text) >= HARD_MAX_CHARS:
            space = text.rfind(" ", 0, HARD_MAX_CHARS)
            return space + 1 if space > 0 else HARD_MAX_CHARS
        return None

    def feed(self, delta: str) -> list:
        self.pending += str(delta or "")
        out = []
        while True:
            end = self._cut(False)
            if end is None:
                break
            clause, self.pending = self.pending[:end].strip(), self.pending[end:].lstrip(" ")
            if clause:
                out.append(clause)
                self.sent += 1
        return out

    def holds_sentence(self) -> bool:
        """The text so far ends a sentence, but the next token could still change that."""
        text = self.pending.rstrip()
        if not text or not re.search(r"[.!?。！？][\"')\]”’]?$", text):
            return False
        at = max(text.rfind(c) for c in self.closers)
        return at >= 0 and not re.search(r"\d\.$", text) and not self._held(text, at)

    def flush_sentence(self) -> list:
        """No more text came for a moment: a finished sentence goes now instead of waiting for the next one."""
        if not self.holds_sentence():
            return []
        clause, self.pending = self.pending.strip(), ""
        self.sent += 1
        return [clause]

    def finish(self) -> list:
        out = self.feed("")
        rest = self.pending.strip()
        self.pending = ""
        if rest:
            out.append(rest)
            self.sent += 1
        return out


# -- what a call says, as it streams ----------------------------------------------------------------------------------

OFFER = "There's more in the chat. Want the rest?"
SPOKEN_SENTENCES, SPOKEN_WORDS = 3, 40      # said in full before anything may be held back
WORTH_DROPPING = 20                         # fewer held words than this are just said
_NUMBER_WORDS = (r"one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|sixty|seventy|"
                 r"eighty|ninety|hundred|thousand|million|half|quarter|dozen|once|twice")
_PROTECTED = re.compile(
    r"\d|[$€£¥%]|\?|```|\||"
    rf"\b(?:{_NUMBER_WORDS}|january|february|march|april|june|july|august|september|october|november|december|monday|tuesday|"
    r"wednesday|thursday|friday|saturday|sunday|today|tonight|tomorrow|yesterday|noon|midnight|morning|afternoon|evening|"
    r"not|no|never|cannot|without|except|unless|only|but|"
    r"i(?:'ll| will|'ve| have|'m going to| am going to| can| sent| saved| booked)|we(?:'ll| will|'ve| have| can)|promise|"
    r"confirm(?:ed)?|deadline|due|must|need to|have to|should|make sure|remember|don't forget|careful|warning|"
    r"or|either|option|options|choose|pick|prefer|alternatively|instead|first|second|third|next|also)\b|"
    r"\b\w+n't\b", re.I)
_STARTERS = frozenset(("A An The This That These Those It Its There Here They Their We Our You Your I He She His Her So And "
                       "Also Overall In On At For If As When While Then Now Basically Generally Usually Often Sometimes "
                       "Both Each Some Many Most All Another One That's It's There's They're You're After Before With "
                       "From By To Of Which What How Why Because Since Once Just Even Still Plus Besides Meanwhile Everything Nothing "
                       "Something Anything Everyone Someone Nobody Sure Okay Yes Right Good Great Here's").split())
_DOES = frozenset("will can could would may might is was has had told said made went came took gave got saw met left paid sent found".split())


def keeps_every_word(sentence: str) -> bool:
    """A sentence a call never leaves out: a number, a date or time, a negation, a commitment, something the person has to
    choose or do, a question, code or a table, or a name (a capitalised word that is not an ordinary sentence opener)."""
    text = " ".join(str(sentence or "").split())
    if _PROTECTED.search(text):
        return True
    words = re.findall(r"[A-Za-z][\w'’-]*", text)
    if any(w[0].isupper() and w != "I" for w in words[1:]):
        return True
    if not words or not words[0][0].isupper() or words[0] in _STARTERS or words[0].endswith("ing"):
        return False
    # A sentence's first word is capitalised anyway: it is a name when it reads as one person or thing doing something
    # ("Priya agreed", "Sam takes it"), which "Herbs take the corner" does not.
    after = words[1].lower() if len(words) > 1 else ""
    return not after or after in _DOES or after.endswith(("s", "ed")) or bool(re.match(re.escape(words[0]) + r"(?:['’]s\b|,)", text))


class SpeechPlan:
    """What a call says of a streamed reply, piece by piece. The written reply is never touched: this only decides where
    the voice cuts it and, for a long reply, which plain elaboration stays on screen.

    `first` is a chunker with the call's own first-piece rule (feed/flush_sentence/holds_sentence/finish, `buffer`): the
    first piece comes from it, so the first words are never later than without this. `clauses`: the voice is one of
    Kairos's own local ones, so the rest is cut at natural pauses; a voice that makes its own prosody keeps whole
    sentences. `shorten`: a long reply says its point and offers the rest. `feed` and friends return (text, offer)
    pairs; `offer` marks the one line that is not part of the reply."""

    def __init__(self, first, *, clauses: bool = True, shorten: bool = True, locale: str = "en"):
        self.first, self.buffer = first, ClauseBuffer(locale) if clauses else None
        self.shorten = shorten
        self.started = False
        self.said_sentences = self.said_words = 0
        self.part: list = []           # pieces of the sentence being gathered, once shortening may apply
        self.held: list = []           # whole sentences not said (so far)
        self.shortened = False
        self.unsaid = ""               # what stayed on screen, for the next turn ("yes, the rest")

    def _source(self):
        return self.buffer if (self.started and self.buffer) else self.first

    def feed(self, delta: str) -> list:
        if self.started and self.buffer:
            return self._take(self.buffer.feed(delta))
        pieces = self.first.feed(delta)
        if not pieces:
            return []
        self.started = True
        if not self.buffer:
            return self._take(pieces)
        out = self._take(pieces[:1])
        self.buffer.sent = 1
        rest = " ".join(pieces[1:] + [self.first.buffer]) if pieces[1:] else self.first.buffer
        self.first.buffer = ""
        return out + self._take(self.buffer.feed(rest))

    def holds_sentence(self) -> bool:
        return self._source().holds_sentence()

    def flush_sentence(self) -> list:
        pieces = self._source().flush_sentence()
        if pieces:
            self.started = True
        return self._take(pieces)

    def finish(self) -> list:
        out = self._take(self._source().finish())
        if self.part:
            out += self._sentence(self.part)
            self.part = []
        if self.held:
            if len(" ".join(self.held).split()) < WORTH_DROPPING:
                out += [(s, False) for s in self.held]
            else:
                self.shortened, self.unsaid = True, " ".join(self.held)
                out.append((OFFER, True))
            self.held = []
        return out

    def _take(self, pieces: list) -> list:
        out: list = []
        for piece in pieces:
            ends = bool(re.search(r"[.!?。！？][\"')\]”’]?$", piece.strip()))
            if not self.shorten:
                out.append((piece, False))
                continue
            if self.part or (self.said_sentences >= SPOKEN_SENTENCES and self.said_words >= SPOKEN_WORDS):
                self.part.append(piece)
                if ends:
                    out += self._sentence(self.part)
                    self.part = []
                continue
            out.append((piece, False))
            self.said_words += len(piece.split())
            self.said_sentences += ends
        return out

    def _sentence(self, pieces: list) -> list:
        """One whole sentence past the point of the reply: held, unless it must be said; then everything held is said in
        order and nothing more is left out."""
        sentence = " ".join(pieces)
        if not keeps_every_word(sentence):
            self.held.append(sentence)
            return []
        out = [(s, False) for s in self.held] + [(sentence, False)]
        self.held, self.shorten = [], False
        return out


# -- how a local voice is given a piece -------------------------------------------------------------------------------

LOCAL_PROTOCOLS = ("kokoro", "pocket", "voicebox", "compatible")     # Kairos's own engines; the others make their own prosody
_PAUSE_MS = {",": 90, ";": 140, ":": 140, "—": 110, "–": 110, ".": 240, "!": 240, "?": 300}
_MONTHS = "January February March April May June July August September October November December".split()


def pause_ms(text: str) -> int:
    """The silence left after a rendered piece: short at a comma, longer where a sentence falls or a question hangs."""
    end = str(text or "").rstrip(" \"')]”’")[-1:]
    return _PAUSE_MS.get(end, 90)


def readable(text: str) -> str:
    """Numbers and times as a person would say them, and a closing mark so the voice lets the sentence fall or rise.
    Only the words handed to a local voice change; nothing written does."""
    out = str(text or "").strip()

    def clock(match):
        hour, minute, half = str(int(match.group(1))), match.group(2), match.group(3)
        suffix = f" {half.replace('.', '').upper()}" if half else ""
        if minute == "00":
            return f"{hour}{suffix}" if half else f"{hour} o'clock"
        return f"{hour} {'oh ' + minute[1] if minute[0] == '0' else minute}{suffix}"

    out = re.sub(r"(?<![\d:.])([01]?\d|2[0-3]):([0-5]\d)(?!:?\d)(?:\s*([ap]\.?m\.?)(?![a-z]))?", clock, out, flags=re.I)

    def date(match):
        year, month, day = int(match.group(1)), int(match.group(2)), int(match.group(3))
        if not (1 <= month <= 12 and 1 <= day <= 31):
            return match.group(0)
        return f"{_MONTHS[month - 1]} {day}, {year}"

    out = re.sub(r"(?<![\d-])((?:19|20)\d\d)-(\d\d)-(\d\d)(?![\d-])", date, out)
    out = re.sub(r"(?<=\d)\s?[–—]\s?(?=[$€£]?\d)", " to ", out)       # a range written with a dash, not a phone number's hyphen
    out = re.sub(r"(?<!\w)~(?=[$€£]?\d)", "about ", out)
    out = re.sub(r"(?<=\s)&(?=\s)", "and", out)
    out = re.sub(r"\s*[—–]\s*$", ",", out)
    if out and out[-1] not in ".!?,;:…\"')]”’。！？":
        out += "."
    return out


def for_engine(text: str, protocol: str) -> str:
    """The words one voice engine gets while the feature is on: stage directions gone for all of them; the pronunciation
    list only where the engine takes one; number, time and punctuation help only for Kairos's own local voices."""
    out = strip_effects(text)
    if not out:
        return ""
    if capability(protocol or "device")["pronunciation"]:
        out = apply_words(out, load_guide())
    return readable(out) if protocol in LOCAL_PROTOCOLS else out


# -- prefetch and underruns -------------------------------------------------------------------------------------------

class PrefetchPlanner:
    """How many clauses are rendered ahead of the one playing. One by default; an underrun (the next clause was not ready
    when the last one ended) raises it, up to three, and a clean stretch lowers it again, so a slow engine is covered
    without a fast one holding back rendered work it will not use."""

    def __init__(self, depth: int = 1, ceiling: int = 3, calm_after: int = 6):
        self.depth, self.ceiling, self.calm_after = max(1, depth), ceiling, calm_after
        self.underruns = 0
        self.clean = 0

    def played(self, ready_ahead: bool) -> int:
        """One clause finished. `ready_ahead`: the next one was already rendered. Returns the depth to use now."""
        if ready_ahead:
            self.clean += 1
            if self.clean >= self.calm_after and self.depth > 1:
                self.depth, self.clean = self.depth - 1, 0
        else:
            self.underruns += 1
            self.clean = 0
            self.depth = min(self.ceiling, self.depth + 1)
        return self.depth


# -- joins ------------------------------------------------------------------------------------------------------------

JOIN_GAP_MS = 110          # the pause left between two clauses; the engines' own lead and tail silence is trimmed to it
SILENCE_LEVEL = 0.012      # of full scale: below this a sample is silence
KEEP_EDGE_MS = 12          # never trimmed: the edge of a consonant sits just outside the level


def _samples(pcm: bytes) -> array:
    data = array("h")
    data.frombytes(pcm[:len(pcm) - (len(pcm) % 2)])
    return data


def _edges(data: array, rate: int, level: float = SILENCE_LEVEL) -> tuple:
    floor = int(level * 32767)
    start = 0
    while start < len(data) and abs(data[start]) < floor:
        start += 1
    end = len(data)
    while end > start and abs(data[end - 1]) < floor:
        end -= 1
    return start, end


def trim_silence(pcm: bytes, rate: int, *, lead_ms: int, tail_ms: int) -> bytes:
    """Keep at most `lead_ms` of silence before the first sound and `tail_ms` after the last, never cutting inside the
    sound (KEEP_EDGE_MS of margin is kept either side of it, so a soft consonant is whole)."""
    data = _samples(pcm)
    if not len(data):
        return b""
    start, end = _edges(data, rate)
    if start >= end:
        return pcm[:0]
    keep_lead = max(lead_ms, KEEP_EDGE_MS) * rate // 1000
    keep_tail = max(tail_ms, KEEP_EDGE_MS) * rate // 1000
    return data[max(0, start - keep_lead):min(len(data), end + keep_tail)].tobytes()


def join(first: bytes, second: bytes, rate: int, gap_ms: int = JOIN_GAP_MS) -> bytes:
    """Two rendered clauses as one stream: the silence that ends the first and starts the second is cut to `gap_ms` in all,
    split evenly, so there is one natural pause at the join, never two stacked. Rate and sample width must match: a
    clause rendered at another rate is a bug in the caller, not something to guess at."""
    half = gap_ms // 2
    return trim_silence(first, rate, lead_ms=10_000, tail_ms=half) + trim_silence(second, rate, lead_ms=gap_ms - half, tail_ms=10_000)


# -- the pace and pronunciation guide ---------------------------------------------------------------------------------

PACE_MIN, PACE_MAX = 0.75, 1.3
GUIDE_WORDS = 60
CAPABILITIES = {          # what each engine can do; an option outside it is refused, not quietly ignored
    "kokoro": {"pace": True, "pronunciation": True},
    "pocket": {"pace": False, "pronunciation": True},
    "hd": {"pace": True, "pronunciation": True},
    "elevenlabs": {"pace": True, "pronunciation": False},
    "voicebox": {"pace": False, "pronunciation": True},
    "device": {"pace": True, "pronunciation": True},
}


def capability(engine: str) -> dict:
    return dict(CAPABILITIES.get(str(engine or ""), {"pace": False, "pronunciation": False}))


def clean_guide(raw) -> dict:
    """A guide from the person: `pace` (0.75-1.3) and `words`, a spelling to say as another ("Kairos": "KY-ross")."""
    raw = raw if isinstance(raw, dict) else {}
    guide = {}
    if raw.get("pace") is not None:
        try:
            pace = float(raw["pace"])
        except (TypeError, ValueError) as error:
            raise ValueError("pace is a number between 0.75 and 1.3") from error
        if not PACE_MIN <= pace <= PACE_MAX:
            raise ValueError("pace is a number between 0.75 and 1.3")
        guide["pace"] = round(pace, 2)
    words = raw.get("words") or {}
    if not isinstance(words, dict) or len(words) > GUIDE_WORDS:
        raise ValueError(f"words: at most {GUIDE_WORDS} entries")
    cleaned = {}
    for written, spoken in words.items():
        written, spoken = " ".join(str(written).split()), " ".join(str(spoken).split())
        if not written or not spoken or len(written) > 60 or len(spoken) > 80:
            raise ValueError("each word needs how it is written and how to say it (under 80 characters)")
        cleaned[written] = spoken
    if cleaned:
        guide["words"] = cleaned
    return guide


def check_options(engine: str, guide: dict) -> None:
    """Reject, with the reason, what this voice engine cannot do (capability layer): pace on an engine with no speed control."""
    caps = capability(engine)
    if "pace" in guide and not caps["pace"]:
        raise ValueError("This voice cannot change its pace. Choose another voice or clear the pace.")
    if guide.get("words") and not caps["pronunciation"]:
        raise ValueError("This voice cannot take a pronunciation list. Choose another voice or clear the list.")


def apply_words(text: str, guide: dict) -> str:
    """The text with each listed word replaced by how to say it. Whole words only, longest first; the written text is untouched."""
    words = (guide or {}).get("words") or {}
    out = str(text or "")
    for written in sorted(words, key=len, reverse=True):
        out = re.sub(r"(?<![\w])" + re.escape(written) + r"(?![\w])", lambda _m, w=words[written]: w, out)
    return out


def _guide_path() -> Path:
    from core import accounts
    return Path(accounts.own("voice_guide.json"))


def load_guide(strict: bool = False) -> dict:
    """The saved guide. While another program holds the file a voice speaks without it; `strict`, for the page that edits
    it, raises StoreBusy instead: shown empty, the next Save would make it so."""
    from core.atomic_io import StoreBusy, read_store
    try:
        return clean_guide(read_store(str(_guide_path()), {}))
    except StoreBusy:
        if strict:
            raise
        return {}
    except ValueError:
        return {}


def save_guide(raw) -> dict:
    from core.atomic_io import write_json_atomic
    guide = clean_guide(raw)
    write_json_atomic(str(_guide_path()), guide)
    return guide


# -- who speaks how ---------------------------------------------------------------------------------------------------

KIP_PACE = 0.95


def profile(kind: str, guide: Optional[dict] = None) -> dict:
    """The starting point for a voice: Kip calm and concise (a touch slower, short answers), ordinary chat a neutral
    readout, a bot its own persona's. The person's guide wins over every default."""
    base = {"kip": {"pace": KIP_PACE, "style": "calm", "sentences": 2},
            "chat": {"pace": 1.0, "style": "neutral", "sentences": 3}}.get(kind, {"pace": 1.0, "style": "neutral", "sentences": 3})
    out = dict(base)
    if guide and "pace" in guide:
        out["pace"] = guide["pace"]
    return out


def stable_voice(bot_id: str, voices: list, chosen: Optional[str] = None) -> Optional[str]:
    """One voice for one bot, the same every call: the one the person chose when it is still available, otherwise one picked
    from the bot's id (never random, never rotated), so a bot does not sound like someone else tomorrow."""
    ids = sorted(str(v) for v in voices or [])
    if not ids:
        return None
    if chosen and chosen in ids:
        return chosen
    return ids[int(hashlib.sha256(f"kairos-voice:{bot_id}".encode()).hexdigest(), 16) % len(ids)]
