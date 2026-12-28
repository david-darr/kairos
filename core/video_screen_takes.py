"""A recording as it is made: asked for, filming, new, stopped, failed or refused, for Studio's editor and the chat to follow.

One take per shot (`beat_id`), in memory: a restart ends what was filming, as it ends the recorder. The person's own press in the
editor (`start`) films the shot's steps as they stand there; Kairos (`by_kairos`, the tool video_record_screen) passes the one gate
first. A finished take shows nothing by itself: `use` puts its recording into the shot, as a new version of the film.
What a page calls its parts may stand in `error`: the editor shows it as text, a tool wraps it as outside text.
"""
from __future__ import annotations

import asyncio
import logging
import re
import secrets
import time

from core import accounts, chat_makes, permissions, video_recordings, video_screen, video_screen_gate, video_screen_recorder, video_store
from core import video_screen_steps as rules

log = logging.getLogger(__name__)
LIVE = ("asking", "waiting", "filming")
KEEP = 200              # ended takes remembered, newest
_takes: dict[str, dict] = {}
_tasks: dict[str, asyncio.Task] = {}


def _new(video_id, beat_id, state, surface=None, plan=None) -> dict:
    beat = _beat(video_store.get(video_id), beat_id)
    if any(t["state"] in LIVE for t in _of(video_id, beat_id)):
        raise ValueError("this shot is being recorded already.")
    for old in _of(video_id, beat_id):
        _drop(old)
    take = {"id": "take-" + secrets.token_hex(6), "account": accounts.effective_account(), "video_id": video_id, "beat_id": beat_id,
            "title": beat.get("name") or beat.get("text") or "", "state": state, "surface": surface, "began": time.time(), "filming": None,
            "at": 0., "step": None, "recording": None, "error": None, "picture": None, "plan": plan}
    _takes[take["id"]] = take
    for old in [t for t in _takes.values() if t["state"] not in LIVE][:-KEEP]:
        _takes.pop(old["id"], None)
    return take


def _beat(project, beat_id) -> dict:
    beat = next((b for b in project["beats"] if b["id"] == beat_id), None)
    if beat is None:
        raise LookupError("No such shot.")
    if beat["kind"] != "screen":
        raise ValueError("beat_id: only a screen shot is recorded; set the shot's kind to screen first.")
    return beat


def _of(video_id, beat_id=None) -> list[dict]:
    account = accounts.effective_account()
    return [t for t in _takes.values() if t["account"] == account and t["video_id"] == video_id and beat_id in (None, t["beat_id"])]


def get(video_id, take_id) -> dict:
    """The caller has checked the video."""
    take = next((t for t in _of(video_id) if t["id"] == take_id), None)
    if take is None:
        raise LookupError("No such recording.")
    return take


def _drop(take):
    """Forget a take; a recording nobody used goes with it."""
    _takes.pop(take["id"], None)
    if take["state"] == "new":
        try:
            _delete(take)
        except (LookupError, ValueError, OSError):
            log.info("an unused recording stays: %s", take["recording"], exc_info=True)


def _delete(take):
    if take["recording"] not in video_screen.shown_in(video_store.get(take["video_id"])):
        video_recordings.delete(take["video_id"], take["recording"], **take["who"])


def listed(video_id) -> list[dict]:
    return [public(t) for t in _of(video_id)]


def public(take) -> dict:
    """What the editor and the chat's card show."""
    plan, out = take["plan"], {k: take[k] for k in ("id", "beat_id", "title", "state", "recording", "error")}
    out["seconds"] = plan["seconds"] if plan else 0
    if plan:
        out.update(source=plan["source"], steps=step_words(plan["steps"]), step=take["step"])
    if take["state"] in ("filming", "failed", "stopped"):
        out["at"] = round(take["at"], 1)
    if take["state"] == "new":
        out["seconds"] = take["length"]
    if take["state"] == "filming" and take["at"]:
        rate = (time.time() - take["filming"]) / take["at"]
        out["left"] = round(max(1., (plan["seconds"] - take["at"]) * rate))
    out["picture"] = take["picture"] is not None
    if take["state"] == "asking":
        waiting = next((r for r in list(permissions._pending.values()) if r.tool == video_screen_gate.TOOL and r.surface == take["surface"]
                        and r.arguments == plan and permissions.pending_request(r.id)), None)
        out["request"] = {"id": waiting.id, "choices": waiting.choices} if waiting else None
    return out


def why_failed(video_id) -> dict:
    """{beat id: the recorder's whole words} of the shots whose last recording failed; what a page calls its parts is outside text."""
    return {t["beat_id"]: t["detail"] for t in _of(video_id) if t["state"] == "failed" and t.get("detail")}


def step_words(steps) -> list[dict]:
    """Each step as the inspector lists it: {do, words}. A typed text is whole."""
    out = []
    for s in steps:
        name = (s.get("target") or {}).get("name", "")
        out.append({"do": s["do"], "words": {
            "open": "Open it", "move": f"Move to {name}", "click": f"Click {name}", "type": f"Type “{rules.shown(s.get('text', ''))[1:-1]}”",
            "scroll": f"Scroll {'down' if s.get('by', 1) > 0 else 'up'}", "key": f"Press {s.get('key')}",
            "wait": f"Wait {s.get('seconds', 0):g} seconds", "mark": f"Name this moment “{s.get('name', '')}”"}[s["do"]]})
    return out


def sources(video_id, user) -> list[dict]:
    """What the person can choose in the editor: the apps made in this film's chats, newest first, then Kairos's own demo."""
    apps = {}
    for key in video_store.get(video_id).get("chat_ids") or []:
        for make in chat_makes.for_session(key):
            if make["type"] == "app" and make.get("owner", user) == user:
                apps[make["id"]] = {"kind": "make", "id": make["id"], "name": rules.plain(make.get("title") or "App", 80), "updated": make.get("updated") or 0}
    return [{k: v for k, v in a.items() if k != "updated"} for a in sorted(apps.values(), key=lambda a: -a["updated"])] + [{"kind": "demo", "name": "Kairos"}]


# What a shot with an app and no steps of its own shows: the app as it opens, and what is below.
PLAIN = [{"do": "open"}, {"do": "wait", "seconds": 2}, {"do": "scroll", "by": 1}, {"do": "wait", "seconds": 1.5}]


def _own_plan(video_id, beat, user) -> dict:
    """The shot's steps, for the person who pressed Record: only what `sources` offers them."""
    screen = beat["screen"]
    offered = sources(video_id, user)
    source = screen.get("source") or next((s for s in offered if s["kind"] == "make"), offered[-1])
    if source["kind"] == "demo":
        chat = None
    elif any(s.get("id") == source["id"] for s in offered):
        chat = chat_makes.require_user(source["id"], user, False)["session_id"]
    else:
        raise ValueError("source: this app is not one of this film's chats, or it was deleted. Choose another.")
    return rules.plan({"source": {k: source[k] for k in ("kind", "id") if k in source}, "view": screen.get("view", "wide"),
                       "steps": screen.get("steps") or PLAIN}, session_id=chat)


def start(video_id, beat_id, *, user, is_admin=False) -> dict:
    """The person pressed Record: film the shot's steps as saved. Runs on in the background; call on the event loop."""
    plan = _own_plan(video_id, _beat(video_store.get(video_id), beat_id), user)
    _ready()
    take = _new(video_id, beat_id, "waiting", plan=plan)
    take["who"] = {"user": user, "is_admin": is_admin}

    async def run():
        try:
            await _film(take, made_by=user)
        except (ValueError, LookupError, RuntimeError):
            pass                # the take says it
        except Exception:
            log.exception("a screen recording ended")
    _tasks[take["id"]] = task = asyncio.get_running_loop().create_task(run())
    task.add_done_callback(lambda _: _tasks.pop(take["id"], None))
    return public(take)


def _ready():
    from core import design_render_bridge as bridge, host_features
    if not host_features.enabled(video_screen.FEATURE):
        raise bridge.Unavailable("Screen recordings are not available in this version.")
    if not bridge.available():
        raise bridge.Unavailable("Recording a screen needs the Kairos desktop app. Open the desktop app and try again.")


def _fitting(source, aspects) -> str:
    """The window nobody chose. An app made in a chat is recorded as on a phone as soon as the film has a tall version: a wide window
    loses the beginnings of its lines there, and the wide version zooms into a phone. Kairos itself only when every version is tall."""
    tall = [a == "9:16" for a in aspects]
    made = isinstance(source, dict) and source.get("kind") == "make"
    return "phone" if tall and (any(tall) if made else all(tall)) else "wide"


async def by_kairos(args, ctx) -> dict:
    """Kairos records a shot of this chat's film: the gate first, as in every tool. Returns the ended take; ValueError says why not."""
    from core import design_store, video_tools
    _ready()
    video = video_tools._video(args, ctx)
    screen = _beat(video, args.get("beat_id"))["screen"]
    asked = {"source": screen.get("source"), "view": screen.get("view"), "steps": screen.get("steps"),
             **{k: args[k] for k in ("source", "view", "steps") if args.get(k) is not None}}
    asked["view"] = asked["view"] or _fitting(asked["source"], video["aspects"])
    if not asked["source"] or not asked["steps"]:
        raise ValueError("give source and steps, or set them in the shot's screen first.")
    plan = rules.plan(asked, session_id=ctx.session_id)
    take = _new(video["id"], args["beat_id"], "asking", surface=ctx.permission_surface, plan=plan)
    take["who"] = {"key": design_store.chat_key(ctx.session_id, ctx.agent_id)}
    _tasks[take["id"]] = asyncio.current_task()
    try:
        try:
            take["plan"] = await video_screen_gate.approved(asked, ctx)
        except ValueError as error:
            take.update(state="refused", error=str(error))
            raise
        except BaseException:
            take["state"] = "stopped"
            raise
        await _film(take, made_by=ctx.agent_id or "kairos")
    finally:
        _tasks.pop(take["id"], None)
    return take


async def _film(take, *, made_by):
    take["state"] = "waiting"

    def heard(at, step, picture):
        take["filming"] = take["filming"] or time.time()
        take.update(state="filming" if take["state"] in LIVE else take["state"], at=at, picture=picture)
        if step is not None:
            take["step"] = step
    try:
        rec = await video_screen_recorder.film(take["video_id"], take["plan"], **take["who"], made_by=made_by, heard=heard)
    except asyncio.CancelledError:
        take["state"] = "stopped"
        raise
    except Exception as error:
        step, said = failure(take["plan"]["steps"], str(error))
        take.update(state="failed", error=said, detail=str(error), step=take["step"] if step is None else step)
        raise
    take.update(state="new", recording=rec["id"], length=rec["seconds"], picture=None)


def failure(steps, error) -> tuple[int | None, str]:
    """(which step, why in a sentence) from what the recorder said."""
    error = re.sub(r"^recording: ", "", error)
    found = re.match(r"step (\d+): (.*)", error, re.S)
    step = int(found[1]) - 1 if found and 0 < int(found[1]) <= len(steps) else None
    said = found[2] if found else error
    if step is not None and said.startswith("the page has no "):
        said = f"{(steps[step].get('target') or {}).get('name') or 'It'} was not on the page"
    said = rules.plain(said, 300)
    return step, said[:1].upper() + said[1:] + ("" if said.endswith((".", "!", "?")) else ".")


def stop(video_id, take_id) -> dict:
    take = get(video_id, take_id)
    task = _tasks.get(take_id)
    if take["state"] in LIVE and task:
        if take["state"] == "asking":
            raise ValueError("answer the question first.")
        take["state"] = "stopped"
        task.cancel()
    return public(take)


def dismiss(video_id, take_id) -> None:
    """Put an ended take away, with its recording when no shot shows it."""
    take = get(video_id, take_id)
    if take["state"] in LIVE:
        raise ValueError("stop the recording first.")
    _drop(take)


def use(video_id, take_ids) -> dict:
    """The recordings of these takes go into their shots, all in one new version. What was set for another recording, by its times
    or its parts, starts again; how it looks stays."""
    with video_store._lock("video:" + video_id):
        project, takes = video_store.get(video_id), [get(video_id, i) for i in take_ids]
        for take in takes:
            if take["state"] != "new":
                raise ValueError("there is no new recording to use.")
            screen = _beat(project, take["beat_id"])["screen"]
            for key in ("in", "out"):
                screen.pop(key, None)
            screen["zoom"] = video_screen.for_new_recording(screen.get("zoom", "auto"))
            old, screen["recording"] = screen.get("recording"), take["recording"]
            # A title or an end that shows the recording this one replaces shows the new one.
            if old and not any((b.get("screen") or {}).get("recording") == old for b in project["beats"]):
                for b in project["beats"]:
                    if old in (b.get("show") or {}).get("recordings", ()):
                        b["show"]["recordings"] = [take["recording"] if n == old else n for n in b["show"]["recordings"]]
        saved = video_store.save(video_id, project)
    for take in takes:
        _takes.pop(take["id"], None)
    return saved


def use_picture(video_id, take_id) -> dict:
    """The shot shows the last picture of a recording that failed or was stopped, as a still, instead."""
    take = get(video_id, take_id)
    if take["state"] in LIVE or not take["picture"]:
        raise ValueError("there is no picture of this recording.")
    asset = video_store.add_asset(video_id, take["picture"], "jpg")
    if take["plan"]["source"]["kind"] == "demo":        # the film still says that these are made-up data
        video_store.add_sample(video_id, asset)
    with video_store._lock("video:" + video_id):
        project = video_store.get(video_id)
        beat = _beat(project, take["beat_id"])
        beat.pop("screen")
        beat.update(kind="image", image=asset)
        saved = video_store.save(video_id, project)
    _drop(take)
    return saved
