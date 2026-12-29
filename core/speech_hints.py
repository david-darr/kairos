"""Names a speech model cannot know: the app's, Kip's, the person's bots, projects and tabs, a few words of the settings.

Whisper takes such words as a prompt. With them it hears many more names, but it also writes whole sentences that nobody said
where the sound was unclear ("[INAUDIBLE]" became "Good, good, good"; scripts/bench_call_hearing.py). So the prompt never
writes the text. The plain transcript stands, and only a word in it that already sounds like one of the names is heard a
second time with the prompt; if that hearing says the name there too, the name replaces the word. Nothing else is taken over.
"""
import difflib
import logging
import re
import threading
import time

logger = logging.getLogger(__name__)

APP_WORDS = ["Kip", "Round Table", "Forge", "Studio", "Tool Store", "Smart Turn", "Open Mic", "Kokoro", "Codex", "Claude Code", "Antigravity"]
MAX_NAMES = 40        # whisper's prompt holds about 200 tokens
KEEP_S = 30
NEAR = .6             # how alike the letters have to be: "Cairo" and "Kairos" .73, "keep" and "Kip" .57

MERGED = .85          # and of more words than the name has ("for me" is .8 of Forge), or of everyday words only
# Everyday words, which the plain hearing writes correctly: one of them alone is never a misheard name. Without this every third
# everyday sentence was heard twice ("chairs" for Kairos, "start" for Stuart), and the second hearing takes as long as the first.
COMMON = frozenset("""
    a about after again all alone along already also always am an and another any anybody anything are around as ask asleep at away back
    bad be because been before begin beginning best better between big black blue book both bottom box bring brother but buy by call
    called came can car card care chair chairs change changed chart charts cheap cheaper cheapest check child children choose city clean
    clear close closed coffee cold color come comes coming cook cookies cost could count course cut dad daughter day days dear did
    dinner do does doing dollar dollars done door down draft drink drive drop each early eat eight either else email end enough even
    evening ever every everybody everything face family far fast father few fifty file files fill find fine finish finished first five
    fix follow food for forget forgot form forty forward found four free friday friend friends from front full fun funny gave get gets
    getting girl give given glad go goes going gone good got great green guess guest guests guy guys had half hand happen happy hard has
    have he hear heard held hello help her here hers high him his hold home hope hot hour hours house how hundred i idea if important in
    inside instead into is it its job just keep keeps kept key kid kids kind kitchen knew know known large last late later learn least
    leave left less let letter light lights like line list listen little live long longer look looks lost lot louder love lunch made
    make makes making man many match maybe me mean means meant meat meet meeting message middle might milk mind mine minute minutes miss
    moment monday money month more morning most mother move much mum music must my name names near need needs never new news next nice
    night nine no nobody none noon nor not note nothing now number of off office often oh okay old on once one only open or order other
    others our out outside over own page paper part party pay people person phone photo pick picture place plan play please point
    possible press price problem put question quick quickly quiet quite rain rather read ready real really reason red remember repeat
    rest right road room round run said same sat saturday save saw say says school second see seem seen sell send sent set seven share
    she shop short shorter should shoulder show shows shut side since sister sit six skip sleep slow slower small so some somebody
    something son soon sorry sort sound sounds speak spend stand start started starts state stay step still stood stop stopped stops
    store story street strong stuff such sunday sure table take taken takes talk tea tell ten text than thank thanks that the their them
    then there these they thing things think third thirty this those though thought three through thursday time times tired to today
    together told tomorrow too took top town train tried trip true try tuesday turn twelve twenty twice two under understand until up us
    use used very voice wait walk want wanted wants warm was wash watch water way we wednesday week weekend weeks well went were what
    when where which while white who whole why will window with without woman won word words work works worry would write wrong wrote
    year years yellow yes yesterday yet you young your yours
""".split())

_kept: dict = {}
_lock = threading.Lock()
_WORD = re.compile(r"[^\W_]+(?:['’][^\W_]+)*")
_FIRST = {**dict.fromkeys("bfpv", 1), **dict.fromkeys("cgjkqsxz", 2), **dict.fromkeys("dt", 3), "l": 4, **dict.fromkeys("mn", 5), "r": 6,
          **dict.fromkeys("aeiouyhw", 0), "9": 7}


def app_name() -> str:
    try:
        from core.app_name import APP_NAME
        return APP_NAME
    except ImportError:
        return "Kairos"


def _of_account() -> list[str]:
    """The account's own names, newest first where that is known. A part that cannot be read is left out."""
    found: list[str] = []

    def bots():
        from services.agent_service import agent_service
        return [a.get("name") for a in reversed(agent_service.list_agents())]

    def projects():
        from core import projects as store
        return [p.get("name") for p in store.list_projects()]

    def tabs():
        from core import tab_folders
        return tab_folders.titles()
    for part in (bots, projects, tabs):
        try:
            found += [str(n).strip() for n in part() if n and str(n).strip()]
        except Exception as error:  # noqa: BLE001 - names are a help, never a reason not to hear
            logger.debug("speech hints: %s left out (%s)", part.__name__, type(error).__name__)
    return found


def names() -> list[str]:
    """The names for the signed-in account, kept for half a minute."""
    from core import accounts
    key = accounts.current_account()
    with _lock:
        kept = _kept.get(key)
        if kept and time.monotonic() - kept[0] < KEEP_S:
            return kept[1]
    out, seen = [], set()
    for name in [app_name(), *APP_WORDS, *_of_account()]:
        words = _WORD.findall(name)
        flat = _flat(name)
        if flat in seen or not 1 <= len(words) <= 4 or not 3 <= len(flat) <= 32 or not re.fullmatch(r"[\w .'’&-]+", name):
            continue
        seen.add(flat); out.append(name)
    out = out[:MAX_NAMES]
    with _lock:
        if len(_kept) > 50:
            _kept.clear()
        _kept[key] = (time.monotonic(), out)
    return out


def prompt(known: list[str]) -> str:
    return "Glossary: " + ", ".join(known) + "."


def _flat(text: str) -> str:
    return "".join(c for c in text.lower() if c.isalnum())


def _sounds(word: str) -> str:
    """The consonants as groups of like sounds: "guy rose" and "Kairos" are both 2-6-2."""
    out, last = "", 0
    for c in re.sub("[cst]h", "9", word):          # "chairs" and "that" begin with other sounds than "Kairos" and "Tool Store"
        group = _FIRST.get(c, 0)
        if group and group != last:
            out += str(group)
        last = group
    return out


def _alike(heard: str, name: str) -> float:
    if not heard or not name or _FIRST.get(heard[0], 9) != _FIRST.get(name[0], 9) or min(len(heard), len(name)) < .6 * max(len(heard), len(name)):
        return 0.0
    if len(_sounds(name)) >= 3 and _sounds(heard) == _sounds(name):
        return .9
    return difflib.SequenceMatcher(None, heard, name, autojunk=False).ratio()


def _windows(count: int, size: int):
    """Every run of words that could be `size` words misheard: "guy rose" for Kairos, "HarborLights" for Harbor Lights."""
    for length in range(max(1, size - 1), size + 2):
        for start in range(count - length + 1):
            yield start, start + length


def _spans(text: str):
    return [(m.start(), m.end(), m.group()) for m in _WORD.finditer(text)]


def _places(text: str, name: str):
    """(likeness, from word, to word) of the words in `text` that sound like `name`, best first; not where it stands already."""
    words, flat = [w for _, _, w in _spans(text)], _flat(name)
    size = len(_WORD.findall(name))
    found = [(_alike(_flat("".join(words[a:b])), flat), a, b) for a, b in _windows(len(words), size)
             if b - a > 1 or words[a].lower() not in COMMON]
    def enough(a, b):
        return MERGED if b - a > size or all(w.lower() in COMMON for w in words[a:b]) else NEAR
    return sorted((f for f in found if f[0] >= enough(*f[1:])), key=lambda f: (-f[0], f[2] - f[1]))


def _has(text: str, name: str) -> bool:
    return f" {' '.join(w.lower() for w in _WORD.findall(name))} " in f" {' '.join(w.lower() for w in _WORD.findall(text))} "


def suspects(text: str, known: list[str]) -> list[str]:
    """The names some words of a plain transcript sound like, without being them."""
    return [name for name in known if not _has(text, name) and _places(text, name)]


def settle(text: str, second: str, known: list[str]) -> str:
    """`text` with the names that a second hearing with the prompt said as well, each in the place of the words like it."""
    # A second hearing that tells another story is one of the made-up ones.
    if difflib.SequenceMatcher(None, _flat(text), _flat(second), autojunk=False).ratio() < .6:
        return text
    for name in suspects(text, known):
        if not _has(second, name):
            continue
        said, size = [w.lower() for _, _, w in _spans(second)], len(_WORD.findall(name))
        flat = [w.lower() for w in _WORD.findall(name)]
        at = next(i for i in range(len(said)) if said[i:i + size] == flat) / max(1, len(said))
        spans = _spans(text)
        place = next(((a, b) for _, a, b in _places(text, name) if abs(a / len(spans) - at) <= .34), None)
        if place:
            word = spans[place[1] - 1][2]
            ending = "'s" if re.search(r"['’]s$", word) and _alike(_flat(word[:-2]), _flat(name)) > _alike(_flat(word), _flat(name)) else ""
            text = text[:spans[place[0]][0]] + name + ending + text[spans[place[1] - 1][1]:]
    return text


def settle_part(part: str, whole: str, second: str, known: list[str]) -> str:
    """The same for one timed piece of the transcript: only names that settle() took over for the whole."""
    whole_now = settle(whole, second, known)
    for name in suspects(part, known):
        if _has(whole_now, name) and not _has(whole, name):
            _, a, b = _places(part, name)[0]
            spans = _spans(part)
            part = part[:spans[a][0]] + name + part[spans[b - 1][1]:]
    return part
