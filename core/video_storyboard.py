"""From a brief to an editable shot plan (2.4.0, Studio change set E, host feature studio_storyboard, off).

The model answers one small versioned contract: a list of shots, each with a stable id, what the viewer should take
away, its kind, length, words, camera and transition, and optionally one blocking question. Kairos owns the rest:
it checks every field, turns the shots into the project's own beats in the engine's time units (half bars at the
project's tempo), puts any rounding left over into shots the person did not lock, and validates the result with the
same validator every project passes (core/video_store.py). A reply that does not fit gets one repair, with the field
errors listed; a second failure keeps the draft and saves nothing. Nothing here writes a project: apply() does, after
the person said yes, through the same edit operations as everything else (core/video_tools.py) and only if the project
is still at the version the plan was made for.

The brief is the person's own words. Picture handles are the project's own assets; the model can only name those.
"""
import copy
import json
import re

from core import video_store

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
    '"sound_cue": optional, "locked": true when one of the person\'s locks fixes this shot\'s length or words}]}\n'
    "Order the shots so each causes the next. Keep the total close to the target length. Use only picture handles from "
    "the list; when the film needs a real screen recording that is not in the list, say so in the shot's takeaway "
    "instead of inventing one. Respect every lock the person gave."
)


class PlanError(ValueError):
    """The model's plan did not fit after one repair. `errors` lists the field errors; the draft is untouched."""

    def __init__(self, errors):
        self.errors = list(errors)
        super().__init__("The plan did not fit: " + "; ".join(self.errors[:6]))


def prompt(brief, *, seconds, aspect, locks=(), handles=(), errors=None, previous=None, kept=()) -> str:
    parts = [SYSTEM, f"Target: about {seconds:g} seconds, aspect {aspect}.",
             "The person's brief:\n" + brief]
    if locks:
        parts.append("Locks (keep exactly):\n" + "\n".join("- " + x for x in locks))
    if kept:
        parts.append("Shots the person kept from the last plan. Return each one exactly as given, with the same id, and "
                     "plan the other shots around them:\n" + "\n".join(json.dumps(s, sort_keys=True) for s in kept))
    parts.append("Picture handles you may use: " + (", ".join(handles) if handles else "none"))
    if errors:
        parts.append("Your previous answer did not fit. Fix exactly these fields and keep everything else:\n"
                     + "\n".join("- " + e for e in errors[:30]) + "\nYour previous answer:\n" + previous[:12000])
    return "\n\n".join(parts)


def parse(reply) -> dict:
    if not isinstance(reply, str) or "{" not in reply:
        raise PlanError(["the answer was not a JSON object"])
    try:
        value, _ = json.JSONDecoder().raw_decode(reply[reply.index("{"):])
    except ValueError:
        raise PlanError(["the answer was not readable JSON"]) from None
    if not isinstance(value, dict):
        raise PlanError(["the answer was not a JSON object"])
    return value


def check(plan, handles=()) -> list[str]:
    """Every field error in a parsed plan, in the plan's own paths."""
    errors = []
    if plan.get("version") != VERSION:
        errors.append(f"version: use {VERSION}")
    if "question" in plan and not (isinstance(plan["question"], str) and 0 < len(plan["question"]) <= 300):
        errors.append("question: one short question, or leave it out")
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
        if s.get("kind") not in KINDS:
            errors.append(path + ".kind: choose " + ", ".join(KINDS))
        if not isinstance(s.get("seconds"), (int, float)) or not 0.5 <= s["seconds"] <= 30:
            errors.append(path + ".seconds: a length from 0.5 to 30")
        for field, limit in (("text", 140), ("sub", 100), ("say", 400), ("takeaway", 300), ("action", 200), ("sound_cue", 120)):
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


def _bars(seconds, bpm) -> float:
    return min(8., max(.5, round(seconds * bpm / 240 * 2) / 2))


def compile_beats(plan, project, target_seconds, locked=()) -> tuple[list, list]:
    """The plan's shots as beats in the engine's half-bar units, with warnings. Rounding left over goes to the
    longest shots the person did not lock, half a bar at a time, never across a locked shot."""
    bpm = project.get("bpm", 120)
    taken = {b["id"] for b in project["beats"]}
    beats, warnings = [], []
    for s in plan["shots"]:
        beat = {"id": s["id"] if s["id"] not in taken else s["id"] + "-p", "kind": s["kind"], "bars": _bars(s["seconds"], bpm)}
        for field in ("text", "sub", "number", "items", "image", "camera", "transition", "say"):
            if field in s:
                beat[field] = s[field]
        if beat["kind"] != "big-number":
            beat.pop("number", None)
        beats.append(beat)
        if beat["bars"] * 240 / bpm != s["seconds"]:
            warnings.append(f"{s['id']}: {s['seconds']:g} s became {beat['bars'] * 240 / bpm:g} s (half-bar steps at {bpm:g} BPM).")
    step, target = 120 / bpm, target_seconds                    # half a bar, in seconds
    # Locks name the plan's shot ids; a shot renamed because its id is taken keeps its lock.
    held = {beat["id"] for shot, beat in zip(plan["shots"], beats) if shot["id"] in set(locked)}
    free = sorted((b for b in beats if b["id"] not in held and "say" not in b), key=lambda b: -b["bars"])
    total = sum(b["bars"] * 240 / bpm for b in beats)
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


def _project_with(project, beats):
    draft = copy.deepcopy(project)
    draft["beats"] = beats
    return video_store.validate(draft)


async def plan(brief, project, *, seconds, aspect, model, endpoint_id=None, locks=(), handles=(), locked_shots=(), kept=()) -> dict:
    """Ask once, repair at most once, return {version, question, shots, beats, warnings, seconds}. `model(text,
    endpoint_id)` is the completion (core/video_agent.ask_model in the app, a stand-in in tests). `kept`: shots of an
    earlier plan the person kept, as (index, shot) pairs; they come back exactly as they were."""
    kept = [(int(i), dict(s)) for i, s in kept]
    locked_shots = set(locked_shots) | {s["id"] for _, s in kept}
    text = prompt(brief, seconds=seconds, aspect=aspect, locks=locks, handles=handles, kept=[s for _, s in kept])
    reply = await model(text, endpoint_id)
    for attempt in (1, 2):
        try:
            parsed = with_kept(parse(reply), kept)
            errors = check(parsed, handles)
            if not errors:
                beats, warnings = compile_beats(parsed, project, seconds,
                                            set(locked_shots) | {s["id"] for s in parsed["shots"] if s.get("locked")})
                try:
                    _project_with(project, beats)
                except ValueError as error:
                    errors = [str(error).strip("'\"")]
        except PlanError as error:
            parsed, errors = None, error.errors
        if not errors:
            unsupported = [f"{s['id']}: {s['action']}" for s in parsed["shots"] if s.get("action")]
            return {"version": VERSION, "question": parsed.get("question"),
                    "shots": [{k: s[k] for k in ("id", "kind", "seconds", "text", "sub", "say", "camera", "transition", "image", *PLAN_ONLY) if k in s}
                              for s in parsed["shots"]],
                    "beats": beats, "warnings": warnings + (["Planned actions are notes for now: " + "; ".join(unsupported[:8])] if unsupported else []),
                    "seconds": round(sum(video_store.beat_seconds(b, project.get("bpm", 120)) for b in beats), 3)}
        if attempt == 2:
            raise PlanError(errors)
        reply = await model(prompt(brief, seconds=seconds, aspect=aspect, locks=locks, handles=handles, kept=[s for _, s in kept],
                                   errors=errors, previous=reply if isinstance(reply, str) else ""), endpoint_id)


def ops_for(project, beats) -> list:
    """Edit operations that replace the project's beats with the plan's. The old beats go first except one kept as
    the place to insert before, then the new ones, then that last old one, so the project never holds both sets."""
    old = [b["id"] for b in project["beats"]]
    anchor = old[0]
    return ([{"op": "remove", "id": x} for x in old[1:]] + [{"op": "insert", "before": anchor, "beat": b} for b in beats]
            + [{"op": "remove", "id": anchor}])


OPS_PER_EDIT = 200   # core/video_tools.edit's own limit


def apply(video_id, beats, base_version) -> dict:
    """Save the plan's beats into the project, only if it is still at base_version (else VersionConflict). A large
    project's operations go through the edit in batches, saved once at the end."""
    from core import video_tools
    with video_store._lock("video:" + video_id):
        current = video_store.get(video_id)
        if current["version"] != base_version:
            raise video_store.VersionConflict(current["version"], base_version)
        ops, draft = ops_for(current, beats), current
        for i in range(0, len(ops), OPS_PER_EDIT):
            draft = video_tools.edit(draft, ops[i:i + OPS_PER_EDIT])
        return video_store.save(video_id, draft)
