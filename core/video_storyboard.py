"""From a brief to an editable shot plan (2.4.0, Studio change set E, host feature studio_storyboard).

The model answers one small versioned contract: a list of shots, each with a stable id, what the viewer should take
away, its kind, length, words, camera and transition, and optionally one blocking question. Kairos owns the rest:
it checks every field, turns the shots into the project's own beats in the engine's time units (half bars at the
project's tempo), puts any rounding left over into shots the person did not lock, and validates the result with the
same validator every project passes (core/video_store.py). A reply that does not fit gets one repair, with the field
errors listed; a second failure keeps the draft and saves nothing. A film's own written direction and the notes of a shot are
no reason to refuse a plan whose shots fit: a note is shortened, and what a shot will be drawn from is asked for once more. Careless form
is read as it was meant (`reread`; `scripts/test_video_storyboard.py` holds real answers of small models). Nothing here
writes a project: apply() does, after the person said yes, through the same edit operations as everything else
(core/video_tools.py) and only if the project is still at the version the plan was made for.

The brief is the person's own words. Picture handles are the project's own assets; the model can only name those.
"""
import copy
import json
import re

from core import video_filmed, video_store, video_style_shots

VERSION = 1
KINDS = ("title", "statement", "big-number", "list", "image", "quote", "logo", "end")   # plain 2D beats only
MAX_SHOTS = 40
PLAN_ONLY = ("takeaway", "action", "sound_cue", "locked")       # kept in the plan for the person, not compiled into the beat
_ID = re.compile(r"[a-zA-Z][a-zA-Z0-9_-]{0,31}")

SYSTEM = (
    "You plan short product films for Kairos Studio. Answer with one JSON object only, no prose around it:\n"
    '{"version": 1, "question": optional string (only when the answer would change the film a lot), '
    '"shots": [{"id": "s1", "takeaway": what the viewer should understand, "kind": one of ' + ", ".join(KINDS) + ', '
    '"seconds": length, "text": on-screen words (140 characters at most), "sub": optional supporting words (100), '
    '"number": for big-number, "items": for list (5 at most, 60 characters each), "camera": one of '
    + ", ".join(video_store.CAMERAS) + ', "transition": one of ' + ", ".join(video_store.TRANSITIONS) + ', '
    '"say": optional narration line, "image": optional picture handle from the list given, "action": optional, '
    '"sound_cue": optional (120), "locked": true when one of the person\'s locks fixes this shot\'s length or words}]}\n'
    "Order the shots so each causes the next. Keep the total close to the target length. Use only picture handles from "
    "the list; when the film needs a real screen recording that is not in the list, say so in the shot's takeaway "
    "instead of inventing one. Respect every lock the person gave."
)


# A film without a picked style (core/video_direction.py): the same contract, with the film's own direction and shots the model draws
# itself, and without our kinds as the frame, our cameras and joins as a list, or a word on how a film should be built.
OWN_KINDS = ("drawn", *KINDS[:5], "split", *KINDS[5:])
OWN = (
    "You direct a film. Answer with one JSON object only, no prose around it:\n"
    '{"version": 1, "question": optional string (only when the answer would change the film a lot), "idea": the film\'s direction in your own words '
    '(1500 characters at most), "shots": [{"id": "s1", "takeaway": what the viewer should understand, "kind": see below, "seconds": length, '
    '"text": words (140 characters at most), "action": what is seen, from its first moment to how it hands over (300), "say": optional spoken line, '
    '"image": optional picture handle from the list given, "sound_cue": optional (120), "locked": true when one of the person\'s locks fixes this shot}]}\n'
    "%s"
    "Use only picture handles from the list. Everything said or shown about something real must be true: when the film needs a fact or a real picture that you do not have, "
    "say so in the shot's takeaway instead of inventing it. Respect every lock the person gave.")
OWN_DRAWN = ("A shot of kind drawn is drawn by you afterwards, whole, as a page of its own (canvas, SVG, CSS, 3D): text is then only its name in the plan, and the words in the picture "
             "belong in action. One such shot may be the whole film. The other kinds are set plainly by Kairos's engine, for a shot that needs no picture of its own: ")
# Only while the person's own AI camera is connected (core/video_filmed.py); every such shot is paid for.
OWN_FILMED = ("filmed: a real-looking moving picture made by the person's own AI camera from action, which names subject, place, light and camera movement; text is only its name in "
              "the plan. Each one costs the person credits and is asked first, so plan it only where the film truly needs a filmed look that drawing can not give; most films need "
              "none. At most 15 seconds, no words, logo, real person or real screen in it.\n")
OWN_PLAIN = "Kinds of shot, set plainly by Kairos's engine: "
OWN_FIELDS = ("title, statement, quote (text, sub), big-number (number, text), list (items: 5 at most, 60 characters each), image and split (image, text), logo, end (text, sub).\n")
OWN_WAY = {"own": "Nobody picked a style. One that the brief names holds; otherwise find the direction in this subject before you plan a shot. Write it down as idea. When "
                  "the brief asks for freedom (surprise me, your own idea, no style, in any language), add \"free\": true.\n",
           "free": "The person gives you full freedom.\n"}


class PlanError(ValueError):
    """The model's plan did not fit after one repair. `errors` lists the field errors; the draft is untouched."""

    def __init__(self, errors):
        self.errors = list(errors)
        super().__init__("The plan did not fit: " + "; ".join(self.errors[:6]))


def system(way=None, draws=True, style=None, films=False) -> str:
    if not way:
        return SYSTEM + ("\n" + style["words"] if style else "")
    return OWN % (OWN_WAY[way] + (OWN_DRAWN if draws else OWN_PLAIN) + OWN_FIELDS + (OWN_FILMED if films else ""))


def kinds(way=None, draws=True, style=None, films=False) -> tuple:
    if style:                               # a picked style's own kind of shot (core/video_style_shots.py)
        return (style["kind"],) if style["alone"] else (*KINDS, style["kind"])
    return KINDS if not way else (OWN_KINDS if draws else OWN_KINDS[1:]) + (("filmed",) if films else ())


def prompt(brief, *, seconds, aspect, locks=(), handles=(), errors=None, previous=None, kept=(), way=None, draws=True, style=None, films=False) -> str:
    parts = [system(way, draws, style, films), f"Target: about {seconds:g} seconds, aspect {aspect}.",
             "The person's brief:\n" + brief]
    if locks:
        parts.append("Locks (keep exactly):\n" + "\n".join("- " + x for x in locks))
    if kept:
        parts.append("Shots the person kept from the last plan. Return each one exactly as given, with the same id, and "
                     "plan the other shots around them:\n" + "\n".join(json.dumps(s, sort_keys=True) for s in kept))
    # Only where no shot is drawn by the model: one that draws needs no telling, and splits its film when it is told.
    none = "none" if "drawn" in kinds(way, draws, style) else "none, so plan no shot of kind image or split"
    parts.append("Picture handles you may use: " + (", ".join(handles) if handles else none))
    if errors:
        parts.append("Your previous answer did not fit. Fix exactly these fields and keep everything else:\n"
                     + "\n".join("- " + e for e in errors[:30]) + "\nYour previous answer:\n" + previous[:12000])
    return "\n\n".join(parts)


def parse(reply) -> dict:
    if not isinstance(reply, str) or "{" not in reply:
        raise PlanError(["the answer was not a JSON object"])
    text = reply[reply.index("{"):]
    try:
        value, _ = json.JSONDecoder().raw_decode(text)
    except (ValueError, RecursionError):
        try:
            value = json.loads(text.rstrip("` \r\n") + "}")      # every shot is there, only the last bracket is not
        except (ValueError, RecursionError):
            raise PlanError(["the answer was not readable JSON"]) from None
    if not isinstance(value, dict):
        raise PlanError(["the answer was not a JSON object"])
    said = {k: v for k, v in value.items() if v is not None and (k, v) != ("question", "")}       # null for a field with nothing to say
    if isinstance(said.get("shots"), list):
        said["shots"] = [{k: v for k, v in s.items() if v is not None} if isinstance(s, dict) else s for s in said["shots"]]
    return said


_SECONDS = re.compile(r"\s*([0-9]{1,3}(?:\.[0-9]{1,6})?)\s*(?:s|secs?|seconds?)?\s*", re.I)
_WORDS = ("title", "statement", "quote", "list")            # kinds that show words and nothing else


def _kind(value, allowed):
    """The kind meant by "Quote (text, sub)", "big_number" or "image and split"; anything else as it came."""
    if not isinstance(value, str) or value in allowed:
        return value
    name = re.sub(r"[\s_]+", "-", value.split("(")[0].strip().lower())
    first = name.split("-and-")[0]
    return name if name in allowed else first if first in allowed else value


def _note(value) -> str:
    if isinstance(value, list) and value:
        said = [x.get("text") if isinstance(x, dict) else x for x in value]
        if all(isinstance(x, str) for x in said):
            return "; ".join(x.strip() for x in said if x.strip())
    return value if isinstance(value, str) else ""          # no words: nothing was noted


def _blank(s) -> bool:
    """Nothing would be seen of it."""
    if s.get("kind") == "logo" and not s.get("image"):
        return not any(s.get(k) for k in ("text", "sub", "say"))
    return s.get("kind") in _WORDS and not any(x.strip() if isinstance(x, str) else x for x in map(s.get, ("text", "items", "sub", "say")))


def _reread_shot(s, allowed) -> dict:
    """One shot as it was meant. Only its form changes."""
    s = {k: v for k, v in s.items() if v != "" or k in ("text", "kind", "seconds")}
    s["kind"] = _kind(s.get("kind"), allowed)
    if isinstance(s.get("seconds"), str) and (said := _SECONDS.fullmatch(s["seconds"])):
        s["seconds"] = float(said[1]) if "." in said[1] else int(said[1])
    if s.get("seconds") == 0 and s["seconds"] is not False:
        del s["seconds"]
    for field in ("takeaway", "sound_cue", *(() if s["kind"] == "drawn" else ("action",))):
        if field in s and not (said := _note(s[field])):
            del s[field]
        elif field in s:
            s[field] = said
    if s["kind"] == "list" and isinstance(s.get("text"), list) and "items" not in s:
        s["items"] = s.pop("text")
    for field, choices in (("camera", video_store.CAMERAS), ("transition", video_store.TRANSITIONS)):
        if field in s and s[field] not in choices:
            del s[field]
    if "locked" in s and not isinstance(s["locked"], bool):
        if s.pop("locked") == "true":
            s["locked"] = True
    return s


def _named(shots, which) -> str:
    return ", ".join(str(shots[i]["id"]) for i in which[:8]) + (f" and {len(which) - 8} more" if len(which) > 8 else "")


def reread(plan, handles, allowed, seconds, kept=(), locks=()) -> tuple[dict, list[str], list[str], list[str]]:
    """The plan as it was meant, for a model that is careless with the form (small ones on this computer mostly are): a number written as
    text, an unknown camera, our own notation copied. Never a word that the model did not write. Then three lists: what is wrong for good,
    what is asked for once more before the plan is used without it (a picture nobody has, a length, words), and what the person is told then."""
    plan, shots = {"version": VERSION, **plan}, plan.get("shots")
    if plan["version"] == str(VERSION):
        plan["version"] = VERSION
    wrong, missed, notes = [], [], []
    if not isinstance(shots, list) or not all(isinstance(s, dict) for s in shots):
        return plan, wrong, missed, notes
    mine = [i for i, s in enumerate(shots) if s.get("id") not in list(kept)]         # a shot the person kept stays as it is
    shots = [_reread_shot(s, allowed) if i in mine else s for i, s in enumerate(shots)]
    if not locks and len(mine) > 1 and all(shots[i].get("locked") for i in mine):    # the person gave no lock, so this names none
        for i in mine:
            del shots[i]["locked"]
    empty = []
    for i in mine:
        s = shots[i]
        if not (isinstance(s.get("id"), str) and _ID.fullmatch(s["id"])) or any(s["id"] == x.get("id") for x in shots[:i]):
            s["id"] = next(n for n in (f"s{x}" for x in range(i + 1, i + 2 + len(shots))) if all(n != x.get("id") for x in shots))
        words = isinstance(s.get("text"), str) and s["text"].strip()
        pictured = s["kind"] in ("image", "split")
        lost = "image" in s and s["image"] not in handles
        if lost:
            del s["image"]
        if (pictured or s["kind"] == "logo") and "image" not in s:
            missed.append((f"shots[{i}].image: use a picture handle from the list, or leave it out" if pictured else
                           f"shots[{i}].image: a logo shot needs a picture handle from the list; without one choose another kind") if handles else
                          f"shots[{i}].kind: there is no picture to show; choose " + ", ".join(k for k in allowed if k not in ("image", "split", *(["logo"] if s["kind"] == "logo" else []))))
            if s["kind"] == "logo":             # never the empty place where its picture would be
                if _blank(s):
                    empty.append(i)
                    continue
                s["kind"], said = "statement", s.get("say")
                shown = any(isinstance(s.get(k), str) and s[k].strip() for k in ("text", "sub"))
                if not shown and isinstance(said, str) and len(said) <= 140:
                    s["text"] = said
                notes.append(f"{s['id']}: {'there is no such' if lost else 'it has no'} picture, so this shot " + ("shows its words." if shown else "shows its spoken words." if s.get("text") else "has only its spoken words."))
            elif words and "statement" in allowed:
                s["kind"] = "statement"
                notes.append(f"{s['id']}: there is no such picture, so this shot shows its words.")
            else:
                wrong.append(missed.pop())
        elif s["kind"] == "big-number" and words and not str(s.get("number", "")).strip() and "statement" in allowed:
            missed.append(f"shots[{i}].number: a big-number shot needs its number")
            s["kind"] = "statement"
            notes.append(f"{s['id']}: the number was missing, so this shot shows its words.")
        elif _blank(s):
            empty.append(i)
    faults = [f"shots[{i}].text: the words of this shot" for i in empty]
    if empty and not any(i not in empty and (s.get("kind") not in ("logo", "end") or any(s.get(k) for k in ("text", "sub", "say", "image"))) for i, s in enumerate(shots)):
        wrong += faults                 # nothing would be seen or heard in the whole film
        empty = []
    elif empty:
        missed += faults
        notes.append("Left out, because they had no words to show: " + _named(shots, empty) + ".")
    unsaid = [i for i in mine if "seconds" not in shots[i] and i not in empty]
    for i in empty:
        shots[i].setdefault("seconds", 1)
    if unsaid:
        left = seconds - sum(s["seconds"] for i, s in enumerate(shots) if i not in empty and type(s.get("seconds")) in (int, float) and 0.5 <= s["seconds"] <= 60)
        each = max(1, min(8, round(left / len(unsaid) * 2) / 2))
        for i in unsaid:
            shots[i]["seconds"] = int(each) if each == int(each) else each
            missed.append(f"shots[{i}].seconds: a length from 0.5 to 30")
        notes.append("No length was given for " + _named(shots, unsaid) + f", so each lasts {each:g} s.")
    return {**plan, "shots": shots}, wrong, missed, notes


def _action(shot, way) -> int:
    return 300 if way or shot.get("kind") == "drawn" else 200


def _cut(words, limit) -> str:
    """At most `limit` characters, at the end of a word when there is one past half of them (many languages write none)."""
    if len(words) <= limit:
        return words
    space = max((i for i in range(limit // 2 + 1, limit + 1) if words[i].isspace()), default=limit)
    return words[:space].rstrip(" ,;:")


def shortened(plan, way=None) -> tuple[dict, list[str], list[str]]:
    """The plan with notes that are too long cut, an error for each one a shot will be drawn from, and what the person is told: an
    action holds the words on the screen too."""
    shots, missed, told = plan.get("shots"), [], []
    if not isinstance(shots, list):
        return plan, [], []
    shots = list(shots)
    for i, s in enumerate(shots):
        if not isinstance(s, dict):
            continue
        for field, limit in (("takeaway", 300), ("action", _action(s, way)), ("sound_cue", 120)):
            if isinstance(s.get(field), str) and len(s[field]) > limit:
                shots[i] = {**shots[i], field: _cut(s[field], limit)}
                if field == "action" and s.get("kind") in ("drawn", "filmed"):
                    told.append(f"{s.get('id')}: what this shot shows was longer than {limit} characters, so its end was left out. Check that no words meant for the screen are missing.")
                    missed.append(f"shots[{i}].action: words, {limit} characters at most")
    return {**plan, "shots": shots}, missed, told


def undirected(plan) -> list[str]:
    """What is wrong with the direction the model wrote down for a film of its own."""
    errors = []
    if not (isinstance(plan.get("idea"), str) and 0 < len(plan["idea"].strip()) <= 1500):
        errors.append("idea: the film's direction in your own words, 1500 characters at most")
    if not isinstance(plan.get("free", False), bool):
        errors.append("free: true, or leave it out")
    return errors


def check(plan, handles=(), way=None, draws=True, style=None, films=False) -> list[str]:
    """Every field error in a parsed plan, in the plan's own paths."""
    errors = []
    if plan.get("version") != VERSION:
        errors.append(f"version: use {VERSION}")
    if "question" in plan and not (isinstance(plan["question"], str) and 0 < len(plan["question"]) <= 300):
        errors.append("question: one short question, or leave it out")
    if way:
        errors += undirected(plan)
    allowed = kinds(way, draws, style, films)
    if style and not isinstance(plan.get("cast", []), list):
        errors.append("cast: a list of {character, design}")
    shots = plan.get("shots")
    if not isinstance(shots, list) or not 1 <= len(shots) <= MAX_SHOTS:
        return errors + [f"shots: give 1 to {MAX_SHOTS} shots"]
    seen = set()
    for i, s in enumerate(shots):
        path = f"shots[{i}]"
        if not isinstance(s, dict):
            errors.append(path + ": give a shot object")
            continue
        if not isinstance(s.get("id"), str) or not _ID.fullmatch(s["id"]) or s["id"] in seen:
            errors.append(path + ".id: a unique id, a letter then letters, numbers, - or _")
        if isinstance(s.get("id"), str):
            seen.add(s["id"])
        if "locked" in s and not isinstance(s["locked"], bool):
            errors.append(path + ".locked: true or false")
        if s.get("kind") not in allowed:
            errors.append(path + ".kind: choose " + ", ".join(allowed))
        elif style and s["kind"] == style["kind"] != "drawn" and not isinstance(s.get(s["kind"]), dict):
            errors.append(f"{path}.{s['kind']}: a {s['kind']} shot needs its {s['kind']} object")
        elif style and s["kind"] == style["kind"] and video_style_shots.unknown(s, plan, style):
            errors.append(f"{path}: give the plan's cast a design for " + ", ".join(video_style_shots.unknown(s, plan, style)[:4]))
        longest = {"drawn": 60, "filmed": video_filmed.LONGEST}.get(s.get("kind"), 30)
        if s.get("kind") == "filmed" and not (isinstance(s.get("action"), str) and s["action"].strip()):
            errors.append(path + ".action: what the camera sees; a filmed shot is made from it")
        if isinstance(s.get("seconds"), bool) or not isinstance(s.get("seconds"), (int, float)) or not 0.5 <= s["seconds"] <= longest:
            errors.append(f"{path}.seconds: a length from 0.5 to {longest}")
        for field, limit in (("text", 140), ("sub", 100), ("say", 400), ("takeaway", 300), ("action", _action(s, way)), ("sound_cue", 120)):
            if field in s and not (isinstance(s[field], str) and len(s[field]) <= limit):
                errors.append(f"{path}.{field}: words, {limit} characters at most")
        if s.get("kind") == "big-number" and str(s.get("number", "")).strip() == "":
            errors.append(path + ".number: a big-number shot needs its number")
        if "items" in s and not (isinstance(s["items"], list) and len(s["items"]) <= 5
                                 and all(isinstance(x, str) and len(x) <= 60 for x in s["items"])):
            errors.append(path + ".items: at most 5 items of 60 characters")
        for field, choices in (("camera", video_store.CAMERAS), ("transition", video_store.TRANSITIONS)):
            if field in s and s[field] not in choices:
                errors.append(f"{path}.{field}: choose " + ", ".join(choices))
        if "image" in s and s["image"] not in handles:
            errors.append(path + ".image: use a picture handle from the list, or leave it out")
    return errors


def with_kept(plan, kept) -> dict:
    """The plan with the person's kept shots exactly as they were: a kept shot the model changed is put back, one it
    dropped goes back at its old place. Kept shots are always locked, so the rounding never moves them."""
    shots = plan.get("shots")
    if not kept or not isinstance(shots, list):
        return plan
    shots = list(shots)
    for index, shot in kept:
        same = next((i for i, s in enumerate(shots) if isinstance(s, dict) and s.get("id") == shot["id"]), None)
        if same is None:
            shots.insert(min(index, len(shots)), {**shot, "locked": True})
        else:
            shots[same] = {**shot, "locked": True}
    return {**plan, "shots": shots}


def _put_back(answer, before, errors, wishes=()) -> dict:
    """A second answer with only part of the plan, every shot it was asked to mend among it and named by its id: those go back to their
    places, and the rest stays as it was. Any other answer as it came. `wishes`: what else was asked for, and may stay away."""
    shots, mended = before.get("shots"), answer.get("shots")
    if not all(isinstance(x, list) and all(isinstance(s, dict) and isinstance(s.get("id"), str) for s in x) for x in (shots, mended)) or len(mended) >= len(shots):
        return answer
    ids = [s["id"] for s in shots]
    asked, wished = ({ids[int(m[1])] for m in (re.match(r"(?:shots|beats)\[(\d+)\]", e) for e in said) if m} for said in (errors, wishes))
    new = {s["id"]: s for s in mended}
    if len(set(ids)) < len(ids) or len(new) < len(mended) or not asked or not asked <= set(new) <= set(ids) or any(e.startswith("shots:") for e in errors):
        return answer
    new = {k: s for k, s in new.items() if k in asked | wished}
    whole = {**answer, **{k: v for k, v in before.items() if v != ""}, "shots": [new.get(s["id"], s) for s in shots]}
    if undirected(before) and not undirected(answer):
        whole["idea"] = answer["idea"]
    if isinstance(answer.get("cast"), list) and answer["cast"]:         # its designs are why the shot fits now
        named = [c.get("character") for c in answer["cast"] if isinstance(c, dict)]
        rest = before["cast"] if isinstance(before.get("cast"), list) else []
        whole["cast"] = answer["cast"] + [c for c in rest if isinstance(c, dict) and c.get("character") not in named]
    return whole


def _bars(seconds, bpm) -> float:
    return min(8., max(.5, round(seconds * bpm / 240 * 2) / 2))


def _long(beat, bpm) -> float:
    if beat["kind"] == "shot":
        return beat["shot"]["seconds"]
    if "hold" in beat:
        return beat["hold"]
    return beat["bars"] * 240 / bpm if "bars" in beat else beat["drawn"]["seconds"]


def compile_beats(plan, project, target_seconds, locked=(), style=None) -> tuple[list, list]:
    """The plan's shots as beats in the engine's half-bar units, with warnings. Rounding left over goes to the
    longest shots the person did not lock, half a bar at a time, never across a locked shot."""
    bpm = project.get("bpm", 120)
    taken = {b["id"] for b in project["beats"]} | video_filmed.used(project.get("id"))
    named = {s["id"] for s in plan["shots"]}
    beats, warnings = [], []
    for s in plan["shots"]:
        ident = s["id"] if s["id"] not in taken else next(x for n in range(1, len(taken) + len(named) + 2)
                                                          if (x := f"{s['id']}-p{n if n > 1 else ''}") not in taken | named)
        if s["kind"] == "filmed":           # a drawn shot that waits for its clip: without one it is drawn after all
            beats.append({"id": ident, "kind": "drawn", "drawn": {"seconds": s["seconds"], "filmed": {"prompt": s["action"].strip()}},
                          **{k: s[k] for k in ("text", "say") if s.get(k)}, "direction": s["action"]})
            continue
        if s["kind"] == "drawn":            # as long as it is planned, in seconds; its page is written once the plan is approved
            beats.append({"id": ident, "kind": "drawn", "drawn": {"seconds": s["seconds"]}, **{k: s[k] for k in ("text", "say") if s.get(k)},
                          **({"direction": s["action"]} if s.get("action") else {})})
            continue
        if style and s["kind"] == style["kind"] and s["kind"] in ("shot", "story"):     # these last their own seconds, or their line
            fields = video_style_shots.beat_fields(s)
            beats.append({"id": ident, "kind": s["kind"], **{k: s[k] for k in ("text", "say", "transition") if s.get(k) and not (s["kind"] == "story" and k == "text")},
                          **({"bars": _bars(s["seconds"], bpm)} if "hold" not in fields and s["kind"] == "story" else {}), **fields})
            continue
        beat = {"id": ident, "kind": s["kind"], "bars": _bars(s["seconds"], bpm), **({"direction": s["action"]} if project.get("direction") and s.get("action") else {})}
        for field in ("text", "sub", "number", "items", "image", "camera", "transition", "say"):
            if field in s:
                beat[field] = s[field]
        if style and s["kind"] == style["kind"]:
            beat.update(video_style_shots.beat_fields(s))
        if beat["kind"] != "big-number":
            beat.pop("number", None)
        beats.append(beat)
        if beat["bars"] * 240 / bpm != s["seconds"]:
            warnings.append(f"{s['id']}: {s['seconds']:g} s became {beat['bars'] * 240 / bpm:g} s (half-bar steps at {bpm:g} BPM).")
    step, target = 120 / bpm, target_seconds                    # half a bar, in seconds
    # Locks name the plan's shot ids; a shot renamed because its id is taken keeps its lock.
    held = {beat["id"] for shot, beat in zip(plan["shots"], beats) if shot["id"] in set(locked)}
    free = sorted((b for b in beats if b["id"] not in held and "say" not in b and "bars" in b), key=lambda b: -b["bars"])
    total = sum(_long(b, bpm) for b in beats)
    for _ in range(4 * len(beats)):
        gap = target - total
        if abs(gap) < step / 2 or not free:
            break
        grow = gap > 0
        movable = [b for b in free if (b["bars"] < 8 if grow else b["bars"] > .5)]
        if not movable:
            break
        movable[0]["bars"] += .5 if grow else -.5
        total += step if grow else -step
        free = sorted(free, key=lambda b: -b["bars"])
    if abs(target - total) >= step / 2:
        warnings.append(f"The shots add up to {total:g} s against a {target:g} s target; shorten the narration or change the target.")
    return beats, warnings


def _project_with(project, beats, cast=None):
    draft = copy.deepcopy(project)
    if cast is not None:
        draft["cast"] = cast
    draft["beats"] = beats
    return video_store.validate(draft)


def _faults(project, beats, cast, first) -> list[str]:
    """What does not fit, in every beat: the check of a whole film stops at the first one, and a plan is mended once."""
    found = [first]
    for i, beat in enumerate(beats):
        try:
            _project_with(project, [beat], cast)
        except ValueError as error:
            said = str(error).strip("'\"")
            if said.startswith("beats[0]") and (said := f"beats[{i}]" + said[len("beats[0]"):]) not in found:
                found.append(said)
    return found


async def plan(brief, project, *, seconds, aspect, model, endpoint_id=None, locks=(), handles=(), locked_shots=(), kept=(), draws=True, style=None, films=False) -> dict:
    """Ask once, repair at most once (a picked style's plan twice), return {version, question, shots, beats, warnings, seconds}. `model(text,
    endpoint_id)` is the completion (core/video_agent.ask_model in the app, a stand-in in tests). `kept`: shots of an
    earlier plan the person kept, as (index, shot) pairs; they come back exactly as they were. `style`: a picked style's own kind of shot (core/video_style_shots.offer); when the model cannot
    plan with it, the film is planned with the plain kinds and the answer has no "styled"."""
    kept = [(int(i), dict(s)) for i, s in kept]
    locked_shots = set(locked_shots) | {s["id"] for _, s in kept}
    own = {"way": (project.get("direction") or {}).get("way"), "draws": draws, "style": style, "films": films}
    text = prompt(brief, seconds=seconds, aspect=aspect, locks=locks, handles=handles, kept=[s for _, s in kept], **own)
    reply = await model(text, endpoint_id)
    last = 3 if style else 2        # a picked style's own shots have more to get right than plain ones
    ready = None                    # a plan that fits, while the model is asked once more for what its shots are drawn from
    before = None                   # the last answer, as it was read, for a next one that holds only what was asked for
    first = 0                       # how many shots the first answer had, when it was refused
    for attempt in range(1, last + 1):
        cast, missed, notes = None, [], []
        try:
            answer = with_kept(_put_back(parse(reply), *before) if before else parse(reply), kept)
            before = (answer, [])
            parsed, wrong, missed, notes = reread(answer, handles, kinds(**own), seconds, [s["id"] for _, s in kept], locks)
            parsed, long, told = shortened(parsed, own["way"])
            missed, notes, errors = missed + long, notes + told, check(parsed, handles, **own)
            if own["way"] and errors and errors == undirected(parsed):
                errors, missed = [], (errors if any(s.get("kind") == "drawn" for s in parsed["shots"]) else []) + missed
            errors = wrong + errors
            if style:
                errors += video_style_shots.too_few([s for s in parsed["shots"] if s.get("id") not in {k["id"] for _, k in kept}] if not errors else [], style)
            if not errors:
                places = [i for i, s in enumerate(parsed["shots"]) if not _blank(s) or s["id"] in {k["id"] for _, k in kept}]
                parsed["shots"] = [parsed["shots"][i] for i in places]
                beats, warnings = compile_beats(parsed, project, seconds,
                                            set(locked_shots) | {s["id"] for s in parsed["shots"] if s.get("locked")}, style)
                try:
                    if style:
                        beats, cast = video_style_shots.cast(project, beats, parsed.get("cast"))
                    _project_with(project, beats, cast)
                except ValueError as error:
                    # Numbered as in the model's own answer: a shot left out is not among the beats.
                    errors = [re.sub(r"^beats\[(\d+)\]", lambda m: f"beats[{places[int(m[1])]}]", e) for e in _faults(project, beats, cast, str(error).strip("'\""))]
        except PlanError as error:
            parsed, before, errors = None, None, error.errors
        except (ArithmeticError, RecursionError, TypeError, ValueError):     # nothing here is worth a program's own message
            parsed, before, errors = None, None, ["the answer was not readable JSON"]
        if not errors:
            unsupported = [f"{s['id']}: {s['action']}" for s in parsed["shots"] if s.get("action") and not own["way"] and s["kind"] != "drawn"]
            mine = [style["kind"], "speaker", "flashback", "gap"] if style else []
            idea = _cut(parsed["idea"].strip(), 1500) if own["way"] and isinstance(parsed.get("idea"), str) else ""
            if idea and len(parsed["idea"].strip()) > 1500:
                notes.append("The film's direction was longer than 1500 characters, so its end was left out.")
            if len(answer["shots"]) < first:
                notes.append(f"The model's first answer had {first} shots and did not fit; this plan has {len(parsed['shots'])}.")
            made = {**({"idea": idea} if idea else {}), **({"free": own["way"] == "free" or parsed.get("free") is True} if own["way"] else {}),
                    **({"styled": True, "cast": cast} if style else {}), "version": VERSION, "question": parsed.get("question"),
                    "shots": [{k: s[k] for k in ("id", "kind", "seconds", "text", "sub", "say", "camera", "transition", "image", *PLAN_ONLY, *mine) if k in s}
                              for s in parsed["shots"]],
                    "beats": beats, "warnings": notes + warnings + (["Planned actions are notes for now: " + "; ".join(unsupported[:8])] if unsupported else []),
                    "seconds": round(sum(_long(b, project.get("bpm", 120)) for b in beats), 3)}
            if ready and len(made["shots"]) < len(ready["shots"]):
                return ready                # only what was mended, or less: the plan that works stays whole
            if not missed or ready or attempt == last:
                return made
            ready = made
        elif ready:
            return ready
        if attempt == 1 and errors and before and isinstance(before[0].get("shots"), list):
            first = len(before[0]["shots"])
        if attempt == last and style and not any(s.get("kind") not in KINDS for _, s in kept):
            return await plan(brief, project, seconds=seconds, aspect=aspect, model=model, endpoint_id=endpoint_id, locks=locks, handles=handles,
                              locked_shots=locked_shots, kept=kept)
        if attempt == last:
            raise PlanError(errors)
        if before:
            before = (before[0], errors or missed, missed)
        try:
            reply = await model(prompt(brief, seconds=seconds, aspect=aspect, locks=locks, handles=handles, kept=[s for _, s in kept],
                                       errors=errors + missed, previous=json.dumps(before[0]) if before and attempt > 1 else reply if isinstance(reply, str) else "", **own), endpoint_id)
        except Exception:
            if ready:
                return ready
            raise


def ops_for(project, beats) -> list:
    """Edit operations that replace the project's beats with the plan's. The old beats go first except one kept as
    the place to insert before, then the new ones, then that last old one, so the project never holds both sets."""
    old = [b["id"] for b in project["beats"]]
    anchor = old[0]
    return ([{"op": "remove", "id": x} for x in old[1:]] + [{"op": "insert", "before": anchor, "beat": b} for b in beats]
            + [{"op": "remove", "id": anchor}])


OPS_PER_EDIT = 200   # core/video_tools.edit's own limit


def apply(video_id, beats, base_version, idea=None, cast=None, free=False, asked=None) -> dict:
    """Save the plan's beats into the project, only if it is still at base_version (else VersionConflict). A large
    project's operations go through the edit in batches, saved once at the end."""
    from core import video_tools
    with video_store._lock("video:" + video_id):
        current = video_store.get(video_id)
        if current["version"] != base_version:
            raise video_store.VersionConflict(current["version"], base_version)
        ops, draft = ops_for(current, beats), current
        if cast is not None:
            draft = {**copy.deepcopy(current), "cast": cast}
        for i in range(0, len(ops), OPS_PER_EDIT):
            draft = video_tools.edit(draft, ops[i:i + OPS_PER_EDIT])
        if idea and draft.get("direction"):
            draft["direction"] = {**draft["direction"], "idea": idea, **({"way": "free"} if free else {})}
        if asked and any(b["kind"] == "drawn" for b in draft["beats"]):
            draft["asked"] = asked          # whoever draws its shots, now or later, reads the person's own words
        return video_store.save(video_id, draft)
