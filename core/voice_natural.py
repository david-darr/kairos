"""Natural sound (2.4.0 audit, Voice §3; host feature `voice_natural`, off by default): what is said, where it is cut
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
import json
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
    if max_sentences > 1:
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
        if not after:
            # The text ends at this dot: an amount or a date may continue in the next piece ("$3." then "50").
            if _CURRENCY.search(before + "."):
                return bool(re.search(r"[$€£¥]\s?\d[\d,]*$", before))
        last = re.split(r"[\s(\"'\[]+", before)[-1].lower().rstrip(".")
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

    def finish(self) -> list:
        out = self.feed("")
        rest = self.pending.strip()
        self.pending = ""
        if rest:
            out.append(rest)
            self.sent += 1
        return out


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
    return Path(accounts.path("voice_guide.json"))


def load_guide() -> dict:
    try:
        return clean_guide(json.loads(_guide_path().read_text(encoding="utf-8")))
    except (OSError, ValueError):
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
