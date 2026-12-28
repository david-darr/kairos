"""Who writes the pages of a film's drawn shots when no chat does (host feature studio_free_direction): after the person approved a
shot plan, the model they picked writes each planned shot (core/video_drawn.py `not made yet`), one after the other, so that a
shot knows how the one before it ends. One plain, tool-free answer per shot; a page that shows nothing or breaks a limit gets one
repair with the reason, and then the shot stays planned and the film stays. A model that can not write such a page (`can_draw`) is
never asked for one: its plan has the engine's own kinds of shot.

It runs in the background as a job in Studio's job list (core/studio_jobs.py `draw`): which shot it is at, and Cancel, which ends
the model's turn and keeps every shot that is there. Nothing takes it up again by itself: after the app was closed the job
is interrupted and its other shots wait, until the person presses Retry or asks for them.
"""
from __future__ import annotations

import asyncio
import copy
import logging
import re
import time

from core import studio_jobs, video_direction, video_drawn, video_filmed, video_narration, video_store

log = logging.getLogger(__name__)
_running: dict[str, asyncio.Task] = {}
STOPPED = "You stopped it before this shot was drawn. Press Retry in the job list, or ask Kairos to draw it."
HOLDER = "studio-draw"
LINK = 60_000           # letters of the page before that a shot is shown; of a longer one its beginning and its end
_DATA = re.compile(r"data:[\w/+.-]+;base64,[A-Za-z0-9+/=]{200,}")

ASK = ("You draw one shot of a film as an HTML page. The whole picture is yours: colour, type, layout, camera, movement. "
       + video_drawn.HOW + "It is judged by craft: words readable at a glance, nothing cut off, nothing stuck, picture and spoken line together, only true claims. "
       "Answer with the page's body only (styles and scripts in it), no words around it.")


def can_draw(endpoint) -> bool:
    """A model on this computer with a small window can not hold a page and its instructions."""
    from core import tool_registry
    return endpoint.get("kind") != "local" or (endpoint.get("num_ctx") or 0) > tool_registry.SMALL_WINDOW


def page_of(reply) -> str:
    """The page in a model's answer, without a fence or a sentence around it."""
    text = reply if isinstance(reply, str) else ""
    if "```" in text:
        inside = text.split("```", 2)[1]
        text = inside.split("\n", 1)[1] if "\n" in inside and "<" not in inside.split("\n", 1)[0] else inside
    start, end = text.find("<"), text.rfind(">")
    if start < 0 or end < start:
        raise ValueError("the answer held no page.")
    return text[start:end + 1]


def _shown(page) -> str:
    page = _DATA.sub("data:...", page)
    return page if len(page) <= LINK else page[:LINK // 3] + "\n... (left out) ...\n" + page[-(LINK - LINK // 3):]


def prompt(project, beat, aspect, before="", failed="", page="") -> str:
    from core.untrusted import wrap_untrusted
    number = next(i for i, b in enumerate(project["beats"]) if b["id"] == beat["id"]) + 1
    lines = [f"{i + 1:02d} {b['kind']}, {video_store.beat_seconds(b, project.get('bpm', 120)):g} s: "
             + " | ".join(str(b[k]) for k in ("text", "sub", "direction", "say") if b.get(k)) for i, b in enumerate(project["beats"])]
    film = video_drawn.film_of(project, beat, aspect)
    parts = [ASK, video_direction.told(project),
             wrap_untrusted("the film's plan, in order", "\n".join(lines)),
             f"Draw shot {number:02d}: {film['seconds']:g} seconds, {film['width']} x {film['height']}. Its shapes: {', '.join(project['aspects'])}."]
    if beat.get("say"):
        spoken = (beat.get("spoken") or {}).get("parts")
        parts.append(wrap_untrusted("what is said in this shot, in the shot's own seconds; what is seen belongs to the words it is about",
                                    "\n".join(f"{a:g} to {b:g} s: {text}" for a, b, text in spoken) if spoken else "its times are still to be measured; window.film.words has them"))
    if before:
        parts.append(wrap_untrusted("the page of the shot before it, so that yours can take over from how it ends", _shown(before))
                     + "\nWhen your shot goes on in the same picture, begin exactly as that page ends: what stays is drawn by the same code, in the "
                       "same place, size and colours. When it cuts to something else, that is yours to choose.")
    if failed:
        parts.append(wrap_untrusted("your page for this shot", page) + "\nIt could not be used: " + failed + "\nAnswer with the whole page, mended.")
    return "\n\n".join(p for p in parts if p)


def waiting(project) -> list[dict]:
    return [b for b in project["beats"] if b["kind"] == "drawn" and not video_drawn.pictured(b) and not video_filmed.pending(b)]


def _keep(video_id, beat_id, html):
    """Save a page into a shot that is still waiting for one; None when the person or a chat was faster."""
    with video_store._lock("video:" + video_id):
        draft = copy.deepcopy(video_store.get(video_id))
        beat = next((b for b in waiting(draft) if b["id"] == beat_id), None)
        if beat is None:
            return None
        video_drawn.draw_op(video_id, beat, {"html": html})
        return video_store.save(video_id, draft)


def _mend(video_id, beat_id, was, html):
    with video_store._lock("video:" + video_id):
        draft = copy.deepcopy(video_store.get(video_id))
        beat = next((b for b in draft["beats"] if b["id"] == beat_id and b["kind"] == "drawn" and b["drawn"].get("page") == was and "filmed" not in b["drawn"]), None)
        if beat is None:
            return None
        video_drawn.draw_op(video_id, beat, {"html": html})
        return video_store.save(video_id, draft)


async def _speak(video_id):
    """Measure what is said before anything is drawn to it: the length of a shot and the moment of each word come from the voice."""
    try:
        await asyncio.to_thread(video_narration.prepare, video_id)
    except Exception as error:      # the voice's files are not on this computer: the render says so; the page follows window.film.words
        log.info("a film's voice was not measured before its shots were drawn: %s", type(error).__name__)


async def write(video_id, endpoint_id=None, model=None, tell=lambda shot, of, took=None: None) -> dict[str, str]:
    """Write and draw every shot that waits for its page; {beat: why} for those that could not be. `tell`: which one it is at."""
    from core import video_agent
    model = model or video_agent.ask_model
    bad, before, took = {}, "", None
    todo = [b["id"] for b in waiting(video_store.get(video_id))]
    tell(1, len(todo))
    await _speak(video_id)
    for number, ident in enumerate(todo, 1):
        tell(number, len(todo), took)
        began, took = time.monotonic(), None
        project = video_store.get(video_id)
        beat = next((b for b in waiting(project) if b["id"] == ident), None)
        if beat is None:
            continue
        at, aspect = project["beats"].index(beat), project["aspects"][0]
        last = project["beats"][at - 1] if at else None
        before = video_drawn.read(video_id, last["drawn"]["page"]) if last and last["kind"] == "drawn" and last["drawn"].get("page") else ""
        why = page = ""
        for attempt in (1, 2):
            reply = await model(prompt(project, beat, aspect, before, why, page), endpoint_id)
            try:
                html = page_of(reply)
                saved = await asyncio.to_thread(*((_keep, video_id, ident, html) if attempt == 1 or not beat["drawn"].get("page") else (_mend, video_id, ident, beat["drawn"]["page"], html)))
            except ValueError as error:
                why, page = str(error), str(reply)[:video_drawn.MAX_PAGE]
                continue
            if saved is None:
                why = ""
                break
            project, page = saved, html
            beat = next(b for b in saved["beats"] if b["id"] == ident)
            why = (await video_drawn.ensure(saved, aspect, only=[ident])).get(ident, "")
            if not why:
                break
        if why:
            bad[ident] = why
        else:
            took = time.monotonic() - began
    if todo:
        tell(len(todo), len(todo), took)
    return bad


def _asked(endpoint_id) -> str:
    """The model a connection answers with, by name: what the measured times are kept under."""
    from core import video_agent
    try:
        endpoint = video_agent.endpoint(endpoint_id)
    except LookupError:
        return ""
    return str(endpoint.get("model") or endpoint.get("kind") or "")


def time_for(endpoint_id, shots) -> dict:
    """How long this connection takes for so many drawn shots (core/studio_jobs.py draw_time)."""
    return studio_jobs.draw_time(_asked(endpoint_id), shots)


def going(video_id) -> bool:
    task = _running.get(video_id)
    return task is not None and not task.done()


def start(video_id, endpoint_id=None, job=None) -> bool:
    """Begin writing this film's waiting shots in the background; False when nothing waits or it is already going. `job`: the one
    in the job list that is this work, for a Retry; else there is a new one."""
    if not video_direction.on() or going(video_id) or not waiting(video_store.get(video_id)):
        return False
    if job is None and studio_jobs.enabled():
        job = studio_jobs.start("draw", video_id, holder=HOLDER, model=_asked(endpoint_id), endpoint=endpoint_id)

    def tell(shot, of, took=None):
        if job:
            studio_jobs.tell(job["id"], shot, of, took=took, holder=HOLDER)

    def ended(bad):
        studio_jobs.register_canceller(job["id"], None)
        numbers = {b["id"]: i + 1 for i, b in enumerate(video_store.get(video_id)["beats"])}
        said = " ".join(f"Shot {numbers[i]} could not be drawn: {why}" for i, why in bad.items() if i in numbers)
        studio_jobs.settle(job["id"], "failed" if said else "ready", holder=HOLDER,
                           **({"error": said, "error_class": "provider"} if said else {"verified": True}))

    async def go():
        if job:
            studio_jobs.settle(job["id"], "drawing", holder=HOLDER)
        bad = await shots()
        if job:
            try:
                ended(bad)
            except (LookupError, OSError) as error:       # the film was deleted meanwhile, or the job's record is in trouble: the shots stay
                log.warning("a film's draw job could not be ended: %s", type(error).__name__)
        return bad

    async def shots():
        try:
            return await write(video_id, endpoint_id, tell=tell)
        except asyncio.CancelledError:
            raise
        except Exception as error:      # the connection failed: the shots stay planned, and the film says why
            log.warning("the drawn shots of a film were not written: %s", type(error).__name__)
            why = str(error).strip("'\"") if isinstance(error, (LookupError, ValueError)) else "The model could not be reached. Ask Kairos to draw this shot."
            return {b["id"]: why for b in waiting(video_store.get(video_id))}
    task = _running[video_id] = asyncio.create_task(go())
    task.add_done_callback(lambda done: _running.pop(video_id, None) if _running.get(video_id) is done else None)
    if job:
        studio_jobs.register_canceller(job["id"], task.cancel)
    return True


def again(old) -> dict:
    """Go on with the shots a stopped, failed or interrupted job left; what is drawn stays. ValueError when there is nothing to do."""
    video_id = old["project_id"]
    if not video_direction.on():
        raise ValueError("Drawing shots is switched off in this Kairos.")
    if going(video_id):
        raise ValueError("Kairos is already drawing this film's shots.")
    if not waiting(video_store.get(video_id)):
        raise ValueError("No shot of this film waits to be written. Ask Kairos to change the shot that could not be drawn.")
    job = studio_jobs.retry(old["id"])
    start(video_id, job.get("endpoint"), job)
    return job


async def finished(video_id) -> dict[str, str]:
    """Wait until the shots being written are there; what could not be written, and why."""
    task = _running.get(video_id)
    if not task:
        return {}
    await asyncio.wait({task})
    return {b["id"]: STOPPED for b in waiting(video_store.get(video_id))} if task.cancelled() else task.result()
