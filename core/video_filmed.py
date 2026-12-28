"""A shot of a Studio film that an AI camera films: a drawn shot whose pictures are cut from a clip instead of a page (host feature
`studio_filmed_shots`).

The clip is made by the person's own Higgsfield account, through the connection Kairos has already (core/video_film_service.py: the
add-on's, or the connector of Settings > Connectors); without one a film is made as ever. `drawn.filmed` of a beat is {prompt, model}
while the shot waits for its clip and {prompt, model, clip} once it is there; `by` (which service and model) is filled in from this video's own list, never from a beat. The
pictures are cut from the clip for each shape and length of the film under a name of their own (core/video_drawn.py), so previews,
partial renders, versions and exports are those of any drawn shot.

Money. One question names every shot with its length, its model and its price, or says that the price is unknown; it is the shared one of
what is paid for (core/app_spend.py), asked at every level (core/permissions.py), and covers those calls once. A call without an answer
is looked up in the account's own list and never made again by itself. The film's shots.json remembers each shot from before it is sent, so after a stop or a restart Retry goes on with what
is paid for and asks again for the rest. A shot that could not be filmed is drawn by the film's model, or shows its words.
"""
from __future__ import annotations

import asyncio
import copy
import hashlib
import logging
import math
import re
import subprocess
import tempfile
import threading
import time
import urllib.parse
from pathlib import Path

from core import app_spend, host_features, studio_jobs, video_film_service, video_recordings
from core.atomic_io import read_json, write_json_atomic

log = logging.getLogger(__name__)
FEATURE = "studio_filmed_shots"
SERVICE = "Higgsfield"
CLIP = re.compile(r"clip-[a-f0-9]{12}")
WAY = "filmed-1"                 # goes into every name of its pictures: raised when `cut` cuts differently
FIELDS = ("prompt", "model", "clip", "was", "by")      # `was`: the clip it shows until the new one is there
MAX_PROMPT, MAX_SHOTS, MAX_CLIPS, MAX_BYTES = 1500, 8, 24, 1024 * 1024 * 1024
SHORTEST, LONGEST = .5, 15
MAX_PIXELS = 4096 * 2304
HOLDER = "studio-film"
WAITS = "It has not been filmed yet. Retry in the job list goes on with it, or ask Kairos to draw it."
PATIENCE = 30 * 60              # seconds a sent shot is waited for; it can be asked for again later
PRICE_GOOD = 60             # seconds a price holds; a yes that came later is checked against the price of then
BUSY = (2, 5, 10)           # seconds between two tries while the account's connection is at work
TWIN = ("A video with the very same words was sent before and got no answer, so this shot is not sent: the two could not be told apart. "
        "Film it again once that one is here, or with other words.")
EARLIER = ("It was sent with an earlier connection to Higgsfield, and this one does not show it as made. It may be paid for, so Kairos does not "
           "send it again.")
CHANGED = "Nothing was sent or paid for: this shot was changed or taken out after the question."
STILL = (f"This shot was sent to {SERVICE} and may be paid for, and its clip can still come in: Retry on its job under Render looks for it and pays nothing again. "
         "So it stays in the film. Only the person takes it out, in the Studio.")
INSTEAD = (" It keeps the clip it had.", " It shows its words instead.", " It is drawn instead.")     # what the film shows meanwhile
LOOKS = (5, 20, 45)             # seconds after a call without an answer at which the account's list is read
SENT = ("sending", "sent", "uncertain")     # it may be paid for: looked up, never sent again
_running: dict[str, asyncio.Task] = {}
_sending: dict[str, bool] = {}     # films with a paid call on its way; True once the person stopped it: that call ends first
_gate = threading.Lock()     # between Cancel and a paid call that is about to leave


def on() -> bool:
    from core import video_direction
    return host_features.enabled(FEATURE) and video_direction.on()


def service():
    """What films a shot, or None when nothing here leads to Higgsfield: neither its add-on nor its connector."""
    return video_film_service if video_film_service.there() else None


def offered(user) -> bool:
    """May a plan of this person's film have filmed shots: only with an account that is connected."""
    made = on() and service()
    return bool(made and made.film_ready(user))


# -- the clips of a video ---------------------------------------------------------------------------------------------

def _folder(video_id) -> Path:
    from core import video_store
    return video_store._folder(video_id) / "filmed"


def clips(video_id) -> dict:
    stored = read_json(str(_folder(video_id) / "clips.json"), {})
    return stored if isinstance(stored, dict) else {}


def _file(video_id, clip) -> Path:
    return _folder(video_id) / f"{clip}.{clips(video_id)[clip]['ext']}"


def has(video_id, clip) -> bool:
    return isinstance(clip, str) and CLIP.fullmatch(clip) is not None and clip in clips(video_id) and _file(video_id, clip).is_file()


def shots(video_id) -> dict:
    """{beat id: what is known of its filming}, kept from before a call is made."""
    stored = read_json(str(_folder(video_id) / "shots.json"), {})
    return stored if isinstance(stored, dict) else {}


def used(video_id) -> set[str]:
    """The ids of shots that were to be filmed in this film, also of those that are not in it any more: no other shot may take one, or
    a clip that comes late would go into it."""
    from core import video_store
    try:
        return set(shots(video_id))
    except LookupError:         # a film that is only thought of has none
        return set()


def _note(video_id, beat_id, **said):
    from core import video_store
    with video_store._lock("video:" + video_id):
        video_store.get(video_id)           # not deleted meanwhile
        stored = shots(video_id)
        stored[beat_id] = {**stored.get(beat_id, {}), **said, "at": time.time()}
        _folder(video_id).mkdir(parents=True, exist_ok=True)
        write_json_atomic(str(_folder(video_id) / "shots.json"), stored)


def room(video_id, more=1) -> None:
    """ValueError when the clips would not fit: said before anything is paid for."""
    from core import ffmpeg_tools
    if not ffmpeg_tools.find():
        raise ValueError(ffmpeg_tools.MISSING)
    known = clips(video_id)
    if len(known) + more > MAX_CLIPS or sum(c["bytes"] for c in known.values()) >= MAX_BYTES:
        raise ValueError(f"a video keeps at most {MAX_CLIPS} filmed clips, 1 GB together.")


def add(video_id, raw, ext, *, model, name, prompt, beat, job) -> str:
    """Keep a clip with the video, marked with what filmed it."""
    from core import ffmpeg_tools, video_media, video_store
    if ext not in video_media.TYPES or not raw or len(raw) > video_media.UPLOAD_LIMIT:
        raise ValueError("the clip is not a video file under 200 MB.")
    clip = "clip-" + hashlib.sha256(raw).hexdigest()[:12]
    folder = _folder(video_id)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{clip}.{ext}"
    path.write_bytes(raw)
    try:
        seconds, picture, _ = video_media._duration(ffmpeg_tools.find(), path, video_media.TYPES[ext], MAX_PIXELS)
        if not picture or not seconds:
            raise ValueError("the clip has no picture FFmpeg can read.")
    except BaseException:
        if clip not in clips(video_id):
            path.unlink(missing_ok=True)
        raise
    with video_store._lock("video:" + video_id):
        stored = clips(video_id)
        stored[clip] = {"ext": ext, "seconds": round(seconds, 3), "bytes": len(raw), "service": SERVICE, "model": name or model, "prompt": prompt, "beat": beat, "job": job, "at": time.time()}
        write_json_atomic(str(folder / "clips.json"), stored)
    return clip


def cut(project, beat, aspect):
    """The shot's pictures in one shape, from its clip: filled to the frame's edges, from the clip's first moment; its last picture
    stays when the shot is longer."""
    from core import ffmpeg_tools, video_drawn, video_media, video_store
    video_id, clip = project["id"], clip_of(beat)
    film, known = video_drawn.film_of(project, beat, aspect), clips(video_id)[clip]
    fps, wide, high = film["fps"], film["width"] * 2, film["height"] * 2
    count = max(1, min(math.ceil(film["seconds"] * fps - 1e-6), video_drawn.MAX_SECONDS * fps))
    view = {"width": film["width"], "height": film["height"]}
    source = {"kind": "drawn", "id": clip, "name": f"{known['service']}, {known['model']}"}
    with video_recordings.begin(video_id, user=video_store.get(video_id)["owner"], title=beat.get("name") or beat.get("text") or "Filmed shot",
                                source=source, view=view, fps=fps, name=beat["drawn"]["made"][aspect]) as new, tempfile.TemporaryDirectory(dir=str(_folder(video_id))) as temp:
        made = subprocess.run([ffmpeg_tools.find(), "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-max_pixels", str(MAX_PIXELS), "-f", video_media.TYPES[known["ext"]],
                               "-i", str(_file(video_id, clip)), "-map", "0:v:0", "-an", "-sn", "-dn", "-t", f"{count / fps:g}", "-vf",
                               f"fps={fps},scale={wide}:{high}:force_original_aspect_ratio=increase:flags=lanczos,crop={wide}:{high},setsar=1,format=yuvj420p", "-frames:v", str(count),
                               "-q:v", "3", "-start_number", "0", "-f", "image2", str(Path(temp) / "%06d.jpg")],
                              capture_output=True, timeout=600, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        pictures = sorted(Path(temp).glob("*.jpg"))
        if made.returncode or not pictures:
            raise ValueError("the clip could not be read.")
        for number in range(count):
            new.frame(pictures[min(number, len(pictures) - 1)].read_bytes(), [0, 0])
        new.finish()


# -- the beat ---------------------------------------------------------------------------------------------------------

def validate(drawn, path, video_id):
    from core import video_store
    filmed = drawn["filmed"]
    if not isinstance(filmed, dict) or filmed.keys() - set(FIELDS):
        video_store._error(path, "give {prompt, model}: what the camera sees, and a model when the person named one.")
    for key in ("clip", "was"):
        if key in filmed and not has(video_id, filmed[key]):
            video_store._error(f"{path}.{key}", "this video has no such clip; video_film_shot films one.")
    if "clip" not in filmed and not on():       # switched off meanwhile: the shot is as it was, or drawn like any other
        _undo(drawn, video_id)
        if "filmed" not in drawn:
            return
        filmed = drawn["filmed"]
    if not isinstance(filmed.get("prompt"), str) or not 0 < len(filmed["prompt"].strip()) <= MAX_PROMPT:
        video_store._error(path + ".prompt", f"say what the camera sees, {MAX_PROMPT} characters at most.")
    if "model" in filmed and (not isinstance(filmed["model"], str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 ._:/-]{0,119}", filmed["model"])):
        video_store._error(path + ".model", "a video model's name.")
    filmed.pop("by", None)
    if filmed.get("clip") or filmed.get("was"):
        known = clips(video_id)[filmed.get("clip") or filmed["was"]]
        filmed["by"] = {"service": known["service"], "model": known["model"]}


def _undo(drawn, video_id):
    """It is not filmed: back to the clip it had, or none."""
    was = drawn.pop("filmed").get("was")
    if was:
        drawn["filmed"] = {"prompt": clips(video_id)[was]["prompt"], "clip": was}
    return was


def clip_of(beat) -> str | None:
    """The clip its pictures come from now."""
    drawn = beat.get("drawn")
    filmed = drawn.get("filmed") if isinstance(drawn, dict) else None
    return (filmed.get("clip") or filmed.get("was")) if isinstance(filmed, dict) else None


def pending(beat) -> bool:
    """It waits for its clip, so nobody draws it."""
    filmed = (beat.get("drawn") or {}).get("filmed")
    return beat.get("kind") == "drawn" and bool(filmed) and not filmed.get("clip")


def _open(known) -> bool:
    """It was sent and its clip can still come: not when the person said that it went to an account Kairos cannot look into."""
    return known.get("state") in SENT and not (known.get("answer") == "went" and known.get("looked") == "cannot")


def _takes(beat, known) -> bool:
    """Can this shot, as it is now, take the clip: a drawn one, or one that shows its words because it was not filmed."""
    return beat.get("kind") == "drawn" or bool(known.get("plain")) and beat.get("kind") == "statement"


def may_come(video_id, beat) -> bool:
    """Something else stands in this shot's place, and the clip that was sent for can still come into it."""
    known = shots(video_id).get(beat.get("id"), {})
    return on() and not pending(beat) and _open(known) and _takes(beat, known)


def under_way(video_id, beat) -> str:
    """Why a model may not draw or change this shot now, or "": the person is being asked about its clip, or it was sent and may be paid for."""
    if not on() or not pending(beat):
        return ""
    if _open(shots(video_id).get(beat.get("id"), {})):
        return (f"This shot was sent to {SERVICE} and may be paid for, so it stays as it is. "
                + ("Its clip comes into the film by itself. " if going(video_id) else "Retry on its job under Render brings the clip in and pays nothing again. ")
                + "To have something drawn, add a new shot. Only the person takes this one out, in the Studio.")
    if going(video_id):
        return "Kairos is filming shots of this film, or asking the person about them. This one can be drawn when that has ended or was stopped under Render."
    return ""


def keep(before, after) -> None:
    """ValueError when a model's edit takes a shot away whose clip is asked about, on its way or may still come, or gives a new shot the
    id of one that was to be filmed."""
    new = {b.get("id"): b for b in after["beats"] if isinstance(b, dict)}
    again = ({i for i in new if isinstance(i, str)} & used(before.get("id"))) - {b["id"] for b in before["beats"]}
    if again:
        raise ValueError(f"id: a shot {min(again)} was in this film before and was to be filmed by AI. Give the new shot another id.")
    for beat in before["beats"]:
        why = under_way(before.get("id"), beat)
        now = new.get(beat["id"]) or {}
        if may_come(before.get("id"), beat) and not _takes(now, shots(before["id"])[beat["id"]]):
            raise ValueError(f"{_number(before, beat['id'])}: {STILL}")
        filmed = now["drawn"].get("filmed") if now.get("kind") == "drawn" and isinstance(now.get("drawn"), dict) else None
        if why and not (isinstance(filmed, dict) and filmed.get("prompt") == beat["drawn"]["filmed"]["prompt"] and not filmed.get("clip")):
            raise ValueError(f"{_number(before, beat['id'])}: {why}")


def leave(before, after) -> None:
    """ValueError when a change nobody asked for (look and fix) takes a clip out that an AI camera filmed: it was paid for."""
    new = {b["id"]: b for b in after["beats"]}
    for beat in before["beats"]:
        if beat.get("kind") == "drawn" and clip_of(beat) and clip_of(new.get(beat["id"], {})) != clip_of(beat):
            raise ValueError(f"{_number(before, beat['id'])} was filmed by AI and paid for. Only the person has it replaced or taken out.")


def marks(project) -> list[str]:
    """Which shots an AI camera filmed, in words, for whoever makes or checks the film."""
    return [f"Shot {i + 1:02d} was filmed by AI: {b['drawn']['filmed']['by']['service']}, {b['drawn']['filmed']['by']['model']}."
            for i, b in enumerate(project["beats"]) if b["kind"] == "drawn" and clip_of(b) and b["drawn"]["filmed"].get("by")]


def _put(video_id, beat_id, clip) -> bool:
    """The clip goes into its shot, as a new version. False when that shot is gone or has become another kind meanwhile."""
    from core import video_store
    with video_store._lock("video:" + video_id):
        draft, known = copy.deepcopy(video_store.get(video_id)), shots(video_id)[beat_id]
        beat = next((b for b in draft["beats"] if b["id"] == beat_id), None)
        if beat is None or not _takes(beat, known):
            return False
        if beat["kind"] == "statement":     # it showed its words because it could not be filmed
            beat["kind"], beat["drawn"] = "drawn", {"seconds": known["length"]}
        now = beat["drawn"].get("filmed")
        if now and now.get("clip") == clip:
            return True                     # it was put there already, and Kairos closed before it was noted
        kept = now and now.get("clip") and now["clip"] == known.get("kept")     # the clip it had before this one was sent for
        if now and not kept and (now.get("clip") or now["prompt"] != known["prompt"]):
            return False                    # the person asked for something else meanwhile
        beat["drawn"]["filmed"] = {"prompt": known["prompt"], "clip": clip}
        video_store.save(video_id, draft)
        return True


def _without(video_id, ids, endpoint_id):
    """Shots that were not filmed: the film's model draws them, or they show their words. True when they are to be drawn."""
    from core import video_agent, video_author, video_drawn, video_store
    try:
        draws = video_author.can_draw(video_agent.endpoint(endpoint_id))
    except LookupError:
        draws = False
    with video_store._lock("video:" + video_id):
        draft = copy.deepcopy(video_store.get(video_id))
        mine = [b for b in draft["beats"] if b["id"] in ids and pending(b)]
        for beat in mine:
            was = _undo(beat["drawn"], video_id)
            if was and shots(video_id).get(beat["id"], {}).get("state") in SENT:
                _note(video_id, beat["id"], kept=was)
            if not draws and not video_drawn.pictured(beat):
                _note(video_id, beat["id"], plain=True, length=beat["drawn"]["seconds"])
                seconds = beat.pop("drawn")["seconds"]
                beat.update(kind="statement", bars=min(8., max(.5, round(seconds * draft.get("bpm", 120) / 240 * 2) / 2)))
                beat["text"] = beat.get("text") or (beat.get("say") or beat.get("direction") or "Shot")[:140]
        if mine:
            video_store.save(video_id, draft)
    return draws and bool(mine)


# -- filming ----------------------------------------------------------------------------------------------------------

async def download(url, limit=None) -> tuple[bytes, str]:
    """The finished clip, fetched by the server. The address is the service's, so it is checked like any stranger's: https only, never
    this computer or its network, at each step it sends us on to."""
    from core import net_guard, video_media
    limit = limit or video_media.UPLOAD_LIMIT
    async with net_guard.client(resolver=_resolve, timeout=60, follow_redirects=False) as http:
        for _ in range(4):
            parts = urllib.parse.urlsplit(url)
            if parts.scheme != "https" or not parts.hostname or parts.username or parts.password:
                raise ValueError("the clip's address is not one Kairos fetches from.")
            async with http.stream("GET", url) as answer:
                if answer.status_code in (301, 302, 303, 307, 308):
                    url = urllib.parse.urljoin(url, answer.headers.get("location") or "")
                    continue
                if answer.status_code != 200:
                    raise ValueError(f"the clip could not be fetched ({answer.status_code}).")
                kind = (answer.headers.get("content-type") or "").split(";")[0].strip().lower()
                ext = {"video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "video/x-m4v": "m4v"}.get(kind) or Path(parts.path).suffix.lower().lstrip(".")
                if ext not in video_media.TYPES or kind and not kind.startswith(("video/", "application/octet-stream", "binary/")):
                    raise ValueError("the service sent something that is not a video.")
                parts_read, size = [], 0
                async for piece in answer.aiter_bytes():
                    size += len(piece)
                    if size > limit:
                        raise ValueError("the clip is over 200 MB.")
                    parts_read.append(piece)
                return b"".join(parts_read), ext
    raise ValueError("the clip's address leads on and on.")


async def _resolve(host, port):
    import socket
    return await asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)


def _number(project, beat_id) -> str:
    return next((f"Shot {i + 1:02d}" for i, b in enumerate(project["beats"]) if b["id"] == beat_id), "A shot that is gone")


def _credits(price, unit="credits") -> str:
    return "price unknown" if price is None else app_spend._amount_words(price, unit)


def _sum(quotes) -> tuple:
    """(what all of them cost, in what); (None, None) when one of the prices is not known or they are not in the same thing."""
    if any(q["price"] is None for q in quotes) or len({q["unit"] for q in quotes}) != 1:
        return None, None
    return app_spend._whole(round(sum(q["price"] for q in quotes), 6)), quotes[0]["unit"]


def _model_for(models, wanted, seconds, aspect):
    if wanted:
        found = next((m for m in models if wanted.casefold() in (m["id"].casefold(), m["name"].casefold())), None)
        if found is None and models:
            raise ValueError(f"this account has no video model {wanted}. It has: " + ", ".join(m["name"] for m in models[:12]) + ".")
        return found or {"id": wanted, "name": wanted, "durations": [], "range": None, "aspects": []}
    if not models:
        raise ValueError("Higgsfield does not say which video models this account has. Name the one to film with.")
    fits = [m for m in models if not m["aspects"] or aspect in m["aspects"]] or models
    return next((m for m in fits if max(m["durations"] or [(m["range"] or [0, math.inf])[1]]) >= seconds), fits[0])


def _length(model, length) -> int | float:
    """The seconds to order: the shortest the model films that covers the shot."""
    if model["durations"]:
        return next((d for d in model["durations"] if d >= length - .05), model["durations"][-1])
    least, most = model["range"] or (1, math.inf)
    return max(math.ceil(least), min(math.ceil(length - .05), int(most) if most != math.inf else most))


async def _quote(made, user, epoch, project, beats) -> list[dict]:
    """What each shot would be: the call as it will be made, and what it costs."""
    from core import video_store
    models, out, told = await made.film_models(user, epoch), [], {}
    for beat in beats:
        filmed, length = beat["drawn"]["filmed"], min(video_store.beat_seconds(beat, project.get("bpm", 120)), LONGEST)
        aspect, prompt = project["aspects"][0], filmed["prompt"].strip()
        model = _model_for(models, filmed.get("model"), length, aspect)
        order = (model["id"], _length(model, length), aspect)
        asks = (*order, re.sub(r"\S", "x", prompt))        # the words do not leave before the yes: two of the same length are one request
        if asks not in told:
            told[asks] = await made.film_price(user, epoch, made.film_call(user, epoch, model=order[0], prompt=prompt, seconds=order[1], aspect=aspect))
        says = told[asks]       # what it would really use is what is asked about, and what is sent
        ident, seconds, aspect = says.get("model", order[0]), says.get("seconds", order[1]), says.get("aspect", aspect)
        name = model["name"] if ident == model["id"] else next((m["name"] for m in models if m["id"] == ident), ident)
        call = made.film_call(user, epoch, model=ident, prompt=prompt, seconds=seconds, aspect=aspect)
        out.append({"beat": beat["id"], "shot": _number(project, beat["id"]), "prompt": prompt, "model": ident, "name": name, "seconds": seconds,
                    "length": beat["drawn"]["seconds"], "aspect": aspect, "price": says["price"], "unit": says["unit"], "left": says["left"], "made": says["made"], "used": says["used"],
                    "call": call,
                    "instead": model["name"] if filmed.get("model") and ident != model["id"] else ""})
    return out


def question(quotes, changed="") -> dict:
    """The one question, in the form of every paid call's (app_spend.question): what is made, how long, what it costs and what is left. `hold`:
    what the person must see before a yes counts; `shown`: the same for a card with a place for the price. `changed`: the line that says that
    another account may pay than the one it was asked for before."""
    (total, unit), n = _sum(quotes), len(quotes)
    left = min((q["left"] for q in quotes if q["left"] is not None), default=None)
    price, says = {"amount": total, "unit": unit, "left": left}, []

    def add(about, text):
        says.append({"about": about, "text": " ".join(text.split())})
    few = ""
    if app_spend.short(price):
        few, price["url"] = f", and only {_credits(left, '')} {'is' if left == 1 else 'are'} left", video_film_service.site()
    add("price", f"{SERVICE} says {'this costs' if n == 1 else f'these {n} shots cost'} {_credits(total, unit)}{few}{'' if n == 1 else ' together' if not few else ''}." if total is not None
        else f"This may use credits in {SERVICE}. The price is unknown.")
    if any(q["made"] for q in quotes):
        price["made"] = True
        add("made", f"When Kairos asked {SERVICE} for the price, it started something there, which may have used credits: look in {SERVICE}. Kairos does not ask it for prices any more.")
    for q in quotes:
        if q["instead"] or q["used"]:
            other = [*([f"{q['name']} instead of {q['instead']}"] if q["instead"] else []), *(f"{str(k).replace('_', ' ')} {v}" for k, v in q["used"].items())]
            add("used", f"{q['shot']}: {SERVICE} would use {', '.join(other)}.")
    if changed:
        add("account", changed)
    lines = [f"{q['shot']}: {q['seconds']:g} seconds, {q['aspect']}, filmed by {q['name']}: {_credits(q['price'], q['unit'])}." for q in quotes]
    what = f"1 video, {quotes[0]['seconds']:g} seconds, {quotes[0]['aspect']}" if n == 1 else f"{n} videos, {sum(q['seconds'] for q in quotes):g} seconds together"
    return {"title": f"Film {'one shot' if n == 1 else f'{n} shots'} with your Higgsfield account ({_credits(total, unit)})", "price": _credits(total, unit),
            "hold": "\n".join(one["text"] for one in says),
            "description": "\n".join([*(one["text"] for one in says), *lines,
                                      f"Your yes is for {'this shot' if n == 1 else f'these {n} shots'} only, each sent once. The words of {'the shot' if n == 1 else 'each shot'} go to {SERVICE}."]),
            "whole": [{"label": q["shot"], "value": q["prompt"]} for q in quotes],
            "shown": {"app": {"name": SERVICE, "mark": "higgsfield", "color": "", "icon": None}, "says": says, "price": price,
                      "makes": {"what": what, "words": quotes[0]["prompt"] if n == 1 else ""}}}


def asked(video_id, user) -> list[dict]:
    """The question about this film that waits for this person, as its card shows it, for the filming's own row in the job list."""
    from core import permissions
    return permissions.cards_of(user, film=video_id)


# How the gate says that nobody said yes (core/permissions.py), which a model reads, and the same for the person.
_NO = ((re.compile(r"was refused by the owner\.$"), "You said no, so nothing was sent or paid for."),
       (re.compile(r"^Nobody answered "), "Nobody answered the question in time, so nothing was sent or paid for. Ask Kairos in the chat to film it."),
       (re.compile(r"^The window asking for this closed"), "The chat was closed before you answered, so nothing was sent or paid for. Ask Kairos in the chat to film it."),
       (re.compile(r"this surface cannot ask"), "This film has no chat where Kairos could ask you, so nothing was sent or paid for. Ask Kairos in a chat to film it."))


def _no(why) -> str:
    return next((words for told, words in _NO if told.search(why or "")), "Nothing was sent or paid for: " + (why or "it was not allowed."))


def _why(error) -> str:
    """An error in words for the person; a connection's own errors, which come in groups, are not."""
    if isinstance(error, (LookupError, ValueError)) and not isinstance(error, UnicodeError):
        return str(error).strip("'\"")
    log.info("the AI camera's service: %s", type(error).__name__)
    return "Higgsfield could not be reached."


class _Said:
    """What is told at the end, and to whoever waits for the answer to the question."""

    def __init__(self):
        self.lines, self.answered = [], asyncio.get_running_loop().create_future()

    def add(self, words):
        self.lines.append(words)

    def tell(self, words):
        if not self.answered.done():
            self.answered.set_result(words)


def _held(known, user) -> str:
    """Why this person cannot bring in a shot that was sent and is not here, or "" when it was sent with their own account."""
    if known.get("user") == user:
        return ""
    if known.get("user"):
        return (f"It was sent with {known['user']}'s Higgsfield account and is not here yet. Only {known['user']} can bring it in; until then it is "
                "not filmed again.")
    return ("It was sent, but Kairos does not know with whose account, so it cannot look it up. It may be paid for, so it is not filmed again; "
            "a new shot can be.")


def _otherwise(quotes, now) -> str:
    """What is no longer as it was when the person was asked, in words, or "": a lower price is fine, everything else is asked anew."""
    if any(n["unit"] != q["unit"] or n["price"] != q["price"] and (n["price"] is None or q["price"] is not None and n["price"] > q["price"]) for n, q in zip(now, quotes)):
        return f"the price changed while the question waited (now {question(now)['price']})"
    if [(q["call"], q["used"], q["instead"]) for q in now] != [(q["call"], q["used"], q["instead"]) for q in quotes]:
        told = [f"{q['shot']} would now use " + ", ".join(f"{str(k).replace('_', ' ')} {v}" for k, v in n["used"].items()) for q, n in zip(quotes, now) if n["used"] and n["used"] != q["used"]]
        return ("; ".join(told) or f"{SERVICE} would make it otherwise now") + ": that changed while the question waited"
    price = question(now)["shown"]["price"]
    return f"only {_credits(price['left'], '')} {'is' if price['left'] == 1 else 'are'} left now, and it costs {_credits(price['amount'], price['unit'])}" if app_spend.short(price) else ""


def _not_now(who) -> str:
    """Why a shot that has its yes may not be sent any more, or "". Asked again directly before each one: another may have come first."""
    if not on():
        return "Nothing was sent or paid for: filming with AI was switched off."
    if who.get("may") and not who["may"]():
        return "Nothing was sent or paid for: this chat may not use your Higgsfield account any more."
    return ""


async def _send(made, video_id, who, epoch, token, quote, known) -> None:
    """One paid call. Written down, with whose account it is, directly before it is made, so that nothing can make it a second time."""
    from core import video_store
    beat, user = quote["beat"], who["user"]
    about = {"known": known, "job": None, "error": None, "answer": None, "looked": None, "plain": False, "kept": None, "user": user, "epoch": epoch,
             **{k: quote[k] for k in ("prompt", "model", "name", "seconds", "length", "aspect", "price", "unit", "call")}}

    def leaving():
        with _gate, video_store._lock("video:" + video_id):     # Cancel and a change of the shot come before this or after it, never in between
            if _sending.get(video_id):
                return False
            if _not_now(who):
                raise ValueError(_not_now(who))
            if not any(b["id"] == beat and pending(b) and b["drawn"]["filmed"]["prompt"].strip() == quote["prompt"] for b in video_store.get(video_id)["beats"]):
                raise ValueError(CHANGED)
            _note(video_id, beat, state="sending", went=time.time(), **about)
            return True

    def landed(job):        # before the guard lets go of the call: a stop in between leaves it unanswered, never unknown
        _note(video_id, beat, state="sent", job=job)
    if made.film_unclear(user, quote["call"]):
        _note(video_id, beat, state="failed", **{**about, "error": TWIN})
        return
    for wait in (*BUSY, None):
        try:
            job = await made.film_submit(token, quote["call"], leaving, landed)
            break
        except made.FilmUnanswered as error:
            _note(video_id, beat, state="uncertain", error=str(error))
            return
        except made.FilmStopped:
            raise asyncio.CancelledError from None
        except Exception as error:          # it did not get as far as the call, or the service said no
            if isinstance(error, made.FilmBusy) and wait is not None:
                await asyncio.sleep(wait)
                if _sending.get(video_id):
                    raise asyncio.CancelledError from None
                continue
            _note(video_id, beat, state="failed", **{**about, "error": _why(error)})
            return
    known.append(job)


async def _fetch(made, video_id, user, epoch, beat_id, retry) -> str | None:
    """Wait for a shot that was sent, and take its clip in. None when it is in the film; else why not. `retry`: it was sent by an earlier
    job. When a Retry has looked and did not find it, the person is asked themself (`answer`)."""
    known, saw = shots(video_id)[beat_id], False
    same = known.get("epoch") == epoch      # a new sign-in may be another Higgsfield account: what it does not show may still have been made
    if known["state"] in ("sending", "uncertain"):
        for wait in LOOKS if same else ():
            await asyncio.sleep(wait)
            here = False
            try:
                here = await _found(made, video_id, beat_id, user, epoch)
                saw = True
            except (ValueError, OSError, TimeoutError, RuntimeError):
                pass
            except Exception as error:      # the connection's own errors come in groups
                log.info("a filmed shot could not be looked up: %s", type(error).__name__)
            if here:
                known = shots(video_id)[beat_id]
                break
        else:
            if made.film_cleared(user, known["call"], known.get("went")):
                _note(video_id, beat_id, state="failed", error="not made")
                return f"This shot was cleared {made.where(user)}."
            _note(video_id, beat_id, state="uncertain", **({"looked": "none" if same else "cannot"} if retry and (saw or not same) else {}))
        if known["state"] != "sent":
            return _open_words(shots(video_id)[beat_id], same)
    until, trouble = time.monotonic() + PATIENCE, 0
    while True:
        try:
            now = await made.film_state(user, epoch, known["job"])
            trouble = 0
        except Exception as error:
            trouble += 1
            now = {"state": "running", "again": 10}
            log.info("a filmed shot could not be asked for: %s", type(error).__name__)
        if now["state"] == "failed" and not same:
            return EARLIER + " A new shot can be filmed in its place."
        if now["state"] == "failed":
            _note(video_id, beat_id, state="failed", error=now["error"])
            return "Higgsfield could not film it: " + now["error"].rstrip(".") + "."
        if now["state"] == "done":
            break
        if trouble >= 5 or time.monotonic() > until:
            return "It is paid for and still at Higgsfield. Retry brings it in and pays nothing again."
        await asyncio.sleep(now["again"])
    try:
        raw, ext = await download(now["url"])
        named = known["name"] if known["model"] != "auto" else now.get("model") or known["name"]       # the service chose: say what it took
        clip = await asyncio.to_thread(add, video_id, raw, ext, model=known["model"], name=named, prompt=known["prompt"], beat=beat_id, job=known["job"])
    except LookupError:
        raise
    except Exception as error:
        why = str(error).strip("'\"") if isinstance(error, ValueError) else "the clip could not be fetched."
        return "It is filmed and paid for, but " + why + " Retry fetches it and pays nothing again."
    used = await asyncio.to_thread(_put, video_id, beat_id, clip)
    _note(video_id, beat_id, state="done", clip=clip)
    return None if used else "Its clip came, but the shot had changed meanwhile, so the clip stays with the film unused."


WENT_ELSEWHERE = "You said that it went through. The clip is in the Higgsfield account it was sent with, not in this film."


def _open_words(known, same=True) -> str:
    """What a job says of a shot nobody knows the end of."""
    if known.get("answer") == "went" and not same:      # Kairos has no way to look into the account it was sent with
        return WENT_ELSEWHERE
    if known.get("answer") == "went":
        return "You said that it went through, and Higgsfield's list does not show it yet. Retry looks once more."
    if not same:
        return EARLIER + (" " + video_film_service.CLEAR if known.get("looked") else "")
    if known.get("looked"):
        return "Higgsfield did not answer, and its list does not show this shot either. It may be paid for, so Kairos does not send it again. " + video_film_service.CLEAR
    return "Higgsfield did not answer, and its list does not show this shot yet. It may be paid for, so Kairos does not send it again. Retry looks once more."


def _taken() -> set[str]:
    """The jobs that a shot or a clip of any film here has already, whoever's film it is: numbers to compare with, and nothing else of it."""
    from core import video_store
    taken = set()
    for name in ("shots.json", "clips.json"):
        for file in Path(video_store.videos_dir()).glob("*/filmed/" + name):
            stored = read_json(str(file), {})
            taken |= {one["job"] for one in (stored.values() if isinstance(stored, dict) else ()) if isinstance(one, dict) and isinstance(one.get("job"), str)}
    return taken


async def _found(made, video_id, beat_id, user, epoch, **said) -> bool:
    """Look for a shot that got no answer in the account's list, and note its job when it is there. The list knows only words, and
    another film may have the very same: what one has is its own (`_taken`), also when two look at once."""
    known = shots(video_id)[beat_id]
    for _ in range(MAX_SHOTS):
        job = await made.film_find(user, epoch, known["prompt"], [*(known.get("known") or []), *_taken()])
        if not job:
            break
        with _gate:
            here = job not in _taken()
            if here:
                _note(video_id, beat_id, state="sent", job=job, error=None, **said)
        if here:
            made.film_found(user, known["call"])
            return True
    return False


async def _there_after_all(made, video_id, user, epoch, beats) -> list[str]:
    """Shots that are said not to have gone through, looked for once more before anybody is asked to pay for them again: what one lost can
    come late into the list. Those that are there now are known by their job. An error when the list cannot be read."""
    known, here = shots(video_id), []
    for beat in beats:
        one, filmed = known.get(beat["id"]) or {}, beat["drawn"]["filmed"]
        if (one.get("state") != "failed" or one.get("error") != "not made" or one.get("user") != user or one.get("epoch") != epoch
                or one["prompt"].strip() != filmed["prompt"].strip() or (filmed.get("model") or one["model"]).casefold() not in (one["model"].casefold(), one["name"].casefold())):
            continue        # nothing was lost, another account made it, or something else is wanted now
        if await _found(made, video_id, beat["id"], user, epoch, answer=None):
            here.append(beat["id"])
    return here


async def _go(video_id, who, surface, beats, endpoint_id, job, said, background):
    from core import permissions, video_author, video_store
    made, user = service(), who["user"]

    def step(state, **more):
        return studio_jobs.settle(job["id"], state, holder=HOLDER, **more) if job else True

    bad, unpaid = {}, []
    project, epoch, shut = video_store.get(video_id), None, ""
    try:
        epoch = await made.film_open(user)
    except Exception as error:
        shut = _why(error)
    before = shots(video_id)
    sent = [i for i, s in before.items() if s.get("state") in SENT and (beats is None or i in beats)]
    held = {i: _held(before[i], user) for i in sent if _held(before[i], user)}      # somebody else's: left as they are
    paid, twins = [i for i in sent if i not in held], []
    new = [b for b in project["beats"] if pending(b) and b["id"] not in sent and (beats is None or b["id"] in beats)]
    blind = ""
    if new and not shut:
        try:
            await _there_after_all(made, video_id, user, epoch, new)
        except Exception as error:          # without the look nobody is asked
            blind = _why(error)
        here = [b["id"] for b in new if shots(video_id).get(b["id"], {}).get("state") == "sent"]
        paid, new = [*paid, *here], [b for b in new if b["id"] not in here]
    if new:
        try:
            if shut or blind:
                raise ValueError(shut or blind)
            if len(new) > MAX_SHOTS:
                raise ValueError(f"at most {MAX_SHOTS} shots are filmed at once.")
            room(video_id, len(new))
            quotes, known = await _quote(made, user, epoch, project, new), await made.film_known(user, epoch)
            twins = [q["beat"] for q in quotes if made.film_unclear(user, q["call"])]
            quotes, new = [q for q in quotes if q["beat"] not in twins], [b for b in new if b["id"] not in twins]
            if not quotes:
                raise ValueError(TWIN)
            calls = [q["call"] for q in quotes]
            other = made.film_changed(user, epoch, calls) or any(      # or one that did not go through was sent from another account
                (one := before.get(q["beat"]) or {}).get("state") == "failed" and one.get("error") == "not made" and one.get("epoch") not in (None, epoch) and one["prompt"] == q["prompt"] for q in quotes)
            words = question(quotes, made.film_changed_words(user) if other else "")
            step("asking")
            asked = time.monotonic()
            if background:
                permissions.begin_background(surface)
            try:
                token, why = await made.film_ask(user, epoch, calls, title=words["title"], description=words["description"], whole=words["whole"], hold=words["hold"], shown={**words["shown"], "film": video_id},
                                                 price=words["price"], surface=surface, is_admin=who.get("is_admin", False), agent_id=who.get("agent_id"), tainted=who.get("tainted", False))
            finally:
                if background:
                    permissions.end_background(surface)
            if token and time.monotonic() - asked > PRICE_GOOD:
                try:
                    now = await _quote(made, user, epoch, project, new)
                except BaseException:
                    made.film_done(token)
                    raise
                if _otherwise(quotes, now):
                    made.film_done(token)
                    token, why = None, _otherwise(quotes, now) + ". Film it again to be asked anew."
        except Exception as error:
            token, why = None, _why(error)
        if not token:
            unpaid = [b["id"] for b in new]
            bad.update({i: _no(why) for i in unpaid})
            said.tell("Not filmed, and nothing was paid for: " + (why or "it was not allowed."))
        elif _not_now(who):       # the chat's or bot's access was taken away while the question stood
            made.film_done(token)
            unpaid = [b["id"] for b in new]
            bad.update({i: _not_now(who) for i in unpaid})
            said.tell("Not filmed. " + _not_now(who).replace("your", "the"))        # read by a model
        else:
            said.tell(f"Filming {len(quotes)} shot{'' if len(quotes) == 1 else 's'} ({words['price']}). They come into the film by themselves, each as a new version; the job list under Render "
                      "shows them and stops what is not sent yet.")
            step("filming")
            try:
                _sending[video_id] = False
                for quote in quotes:
                    if _sending[video_id]:
                        raise asyncio.CancelledError
                    await _send(made, video_id, who, epoch, token, quote, known)
                if _sending[video_id]:
                    raise asyncio.CancelledError
            finally:
                _sending.pop(video_id, None)
                made.film_done(token)
            now = shots(video_id)
            for quote in quotes:
                state = now.get(quote["beat"], {})
                if state.get("state") == "failed":
                    bad[quote["beat"]], unpaid = state["error"], [*unpaid, quote["beat"]]
                elif state.get("state") not in SENT or state.get("prompt") != quote["prompt"]:
                    unpaid.append(quote["beat"])
                else:
                    paid.append(quote["beat"])
        bad.update({i: TWIN for i in twins})
        unpaid += twins
    else:
        said.tell("These shots are looked up at Higgsfield; nothing is sent or paid for again." if paid else theirs(video_id, user) or "No shot of this film waits to be filmed.")
        step("filming")
    for number, ident in enumerate(paid, 1):
        if job:
            studio_jobs.tell(job["id"], number, len(paid), holder=HOLDER)
        why = (shut + " It may be paid for, so Kairos does not send it again. Retry brings it in.") if shut else await _fetch(made, video_id, user, epoch, ident, ident in sent)
        if why:
            bad[ident] = why
    now = shots(video_id)
    lost = [b["id"] for b in video_store.get(video_id)["beats"] if b["id"] in bad and pending(b) and (b["id"] in unpaid or now.get(b["id"], {}).get("state") != "done")]
    # Still open after a Retry: an earlier job put something in its place already.
    kept = [b["id"] for b in video_store.get(video_id)["beats"] if b["id"] in bad and not pending(b) and now.get(b["id"], {}).get("state") == "uncertain" and b["id"] not in held]
    bad.update(held)
    if lost or kept:
        drawn = await asyncio.to_thread(_without, video_id, lost, endpoint_id) if lost else None
        for beat in video_store.get(video_id)["beats"]:
            if beat["id"] in lost or beat["id"] in kept:
                bad[beat["id"]] = bad[beat["id"]].rstrip(". ") + "." + INSTEAD[0 if clip_of(beat) else 1 if beat["kind"] != "drawn" else 2]
        if drawn and video_author.STOPPED not in (await video_author.finished(video_id)).values():
            video_author.start(video_id, endpoint_id)
    return bad


def going(video_id) -> bool:
    task = _running.get(video_id)
    return task is not None and not task.done()


def left(video_id, user) -> list[str]:
    """The shots there is something to do for with this person's account: waiting to be filmed, or sent with it and not here yet."""
    from core import video_store
    sent = {i: s for i, s in shots(video_id).items() if s.get("state") in SENT}
    return [b["id"] for b in video_store.get(video_id)["beats"] if pending(b) and b["id"] not in sent] + [i for i, s in sent.items() if not _held(s, user)]


def theirs(video_id, user) -> str:
    """The shots that this person cannot bring in, and why; "" when there are none."""
    from core import video_store
    project = video_store.get(video_id)
    return " ".join(f"{_number(project, i)}: {_held(s, user)}" for i, s in shots(video_id).items() if s.get("state") in SENT and _held(s, user))


def unanswered(video_id, user) -> list[dict]:
    """This person's shots that were sent, got no answer and were not found by Retry either, in the film's order, for them to look up and
    say what became of each (`answer`). One they answered stands here, for Undo, until it is asked for again or found."""
    from core import video_store
    if going(video_id):
        return []
    known, out = shots(video_id), []
    project = video_store.get(video_id)
    for beat in project["beats"]:
        one = known.get(beat["id"]) or {}
        said = one.get("answer")
        if one.get("user") != user or not one.get("looked") or (pending(beat) or one.get("state") != "failed" if said == "not" else one.get("state") != "uncertain"):
            continue
        out.append({"beat": beat["id"], "shot": _number(project, beat["id"]), "service": SERVICE, "url": video_film_service.site(), "words": one["prompt"], "model": one["name"],
                    "seconds": one["seconds"], "aspect": one.get("aspect") or "", "price": None if one.get("price") is None else {"amount": one["price"], "unit": one.get("unit") or ""},
                    "at": one.get("went") or one["at"], "looked": one["looked"], "answer": said})
    return out


ANEW = "This can't be undone any more: the same was asked for again since."


def answer(video_id, beat_id, user, went) -> None:
    """The person looked in their own account, and says whether this shot went through; None takes it back. Their own press only (routes),
    and only after Retry looked. One that did stays sent: it is looked up and never sent again. One that did not may be asked for again,
    with its price, and until then the answer can be taken back. Nothing is sent here."""
    from core import video_store
    if going(video_id):
        raise ValueError("Kairos is still at this film's shots. Wait until that has ended.")
    known = shots(video_id).get(beat_id) or {}
    said = known.get("answer")
    if known and known.get("user") != user:
        raise PermissionError("Somebody else sent this shot with their own account, so only they can look it up and say so.")
    if went is None:
        beat = next((b for b in video_store.get(video_id)["beats"] if b["id"] == beat_id), None)
        if not said or beat is None or said == "not" and (pending(beat) or known.get("state") != "failed"):
            raise ValueError(ANEW)
        if not video_film_service.film_answered(user, known["call"], None):
            raise ValueError(ANEW)
        _note(video_id, beat_id, answer=None, state="uncertain", error=None)
        _told(video_id, beat_id, _open_words(shots(video_id)[beat_id], known["looked"] != "cannot"))
        return
    if said or known.get("state") not in ("sending", "uncertain"):
        raise LookupError("This shot is not waiting for your answer.")
    if not known.get("looked"):
        raise ValueError("Press Retry first: Kairos looks at Higgsfield before it asks you.")
    video_film_service.film_answered(user, known["call"], went)
    _note(video_id, beat_id, answer="went" if went else "not", **({} if went else {"state": "failed", "error": "not made"}))
    _told(video_id, beat_id, "You said that it didn't go through." if not went else WENT_ELSEWHERE if known["looked"] == "cannot" else "You said that it went through.")


def _told(video_id, beat_id, words) -> None:
    """The film's last filming job says of this shot what is so now. What the film shows in its place stays said."""
    from core import video_store
    job = next((j for j in studio_jobs.drawer(video_id) if j["kind"] == "film"), None)
    if job and job["state"] == "failed":
        number, was = _number(video_store.get(video_id), beat_id), (job.get("error") or {}).get("detail") or ""
        studio_jobs.reword(job["id"], re.sub(rf"{re.escape(number)}: .*?(?= Shot \d+: |$)", lambda old: f"{number}: {words}" + next((one for one in INSTEAD if old[0].endswith(one)), ""), was, count=1, flags=re.S))


def _not_made(video_id, user) -> list[dict]:
    """The shots of which this person said that they did not go through, as `ask_for` takes them."""
    from core import video_store
    known = shots(video_id)
    return [{"beat_id": b["id"], "prompt": known[b["id"]]["prompt"], **({"model": known[b["id"]]["model"]} if known[b["id"]]["model"] != "auto" else {})}
            for b in video_store.get(video_id)["beats"] if (one := known.get(b["id"])) and (b["kind"] == "drawn" and not pending(b) or b["kind"] == "statement" and one.get("plain"))
            and one.get("state") == "failed" and one.get("answer") == "not" and one.get("user") == user]


def ask_for(video_id, wanted, user=None) -> None:
    """Mark these drawn shots of the film to be filmed: [{beat_id, prompt, model?}]. Nothing is sent."""
    from core import video_store
    with video_store._lock("video:" + video_id):
        draft, known = copy.deepcopy(video_store.get(video_id)), shots(video_id)
        for n, one in enumerate(wanted):
            beat = next((b for b in draft["beats"] if isinstance(one, dict) and b["id"] == one.get("beat_id")), None)
            was = known.get((beat or {}).get("id"), {})
            if beat and beat["kind"] == "statement" and was.get("plain") and was.get("answer") == "not":      # it showed its words meanwhile
                beat["kind"], beat["drawn"] = "drawn", {"seconds": was["length"]}
            if beat is None or beat["kind"] != "drawn":
                raise ValueError(f"shots[{n}].beat_id: name a drawn beat of the film; video_edit adds one or sets a beat's kind to drawn.")
            if known.get(beat["id"], {}).get("state") in SENT:
                if user is not None and _held(known[beat["id"]], user):
                    raise ValueError(f"shots[{n}]: " + _held(known[beat["id"]], user))
                raise ValueError(f"shots[{n}]: this shot was sent already and is not here yet. Leave shots out to look it up; nothing is paid for again.")
            was = clip_of(beat)
            beat["drawn"]["filmed"] = {"prompt": one.get("prompt"), **({"model": one["model"]} if one.get("model") else {}), **({"was": was} if was else {})}
        video_store.save(video_id, draft)


def surface_of(project, user) -> str:
    """Where a question about this film stands when nobody asked in a chat: the newest of its own chats that is this person's, which shows
    it there when open and in the Inbox when not."""
    from core.session_manager import session_manager
    for key in reversed(project.get("chat_ids") or []):
        if not key.startswith("agent:"):
            session = session_manager.get_session(key)
            if session and not session.get("agent_id") and session.get("owner_user") in (None, user):
                return "chat:" + key
    return "none"


def stop(video_id, user) -> str:
    """Cancel: nothing more is sent. In words, what is paid for already."""
    with _gate:
        if video_id in _sending:
            _sending[video_id] = True       # a call on its way ends first, so that its answer is known
        elif _running.get(video_id):
            _running[video_id].cancel()     # whatever was sent is written down: Retry looks it up
        return _stopped(video_id, user)


def _stopped(video_id, user) -> str:
    from core import video_store
    known = {i: s for i, s in shots(video_id).items() if s.get("state") in SENT and s.get("user") == user}
    project, lines = video_store.get(video_id), []
    for words, group in (("Already sent and paid for: ", [i for i, s in known.items() if s["state"] == "sent"]),
                         ("Already sent, so it may be paid for: ", [i for i, s in known.items() if s["state"] != "sent"])):
        if group:
            cost = _credits(*_sum([{"price": known[i].get("price"), "unit": known[i].get("unit", "credits")} for i in group]))
            lines.append(words + ", ".join(_number(project, i) for i in group) + f" ({cost}).")
    if not lines:
        return "Stopped. Nothing was sent, so nothing was paid for."
    return "Stopped: nothing more is sent. " + " ".join(lines) + " Retry brings in what was made."


def start(video_id, who, surface, *, beats=None, endpoint_id=None, job=None, background=True) -> dict | None:
    """Film this video's waiting shots (`beats`: these) in the background, after one question. `who`: {user, is_admin, agent_id,
    tainted, may: asked once more after the yes}. `background`: nobody waits in the chat, so the question may stand in the Inbox. None when there is nothing to do."""
    if not on() or service() is None or going(video_id) or not left(video_id, who["user"]):
        return None
    if job is None and studio_jobs.enabled():
        job = studio_jobs.start("film", video_id, holder=HOLDER, model=SERVICE, endpoint=endpoint_id)
    said = _Said()

    async def go():
        from core import video_store
        try:
            bad = await _go(video_id, who, surface, beats, endpoint_id, job, said, background)
        except asyncio.CancelledError:
            said.tell(_stopped(video_id, who["user"]))
            if job:                     # when it was not the job list that stopped it
                studio_jobs.settle(job["id"], "cancelled", holder=HOLDER, error=_stopped(video_id, who["user"]), error_class="cancelled")
            raise
        except Exception as error:
            log.warning("a film's shots were not filmed: %s", type(error).__name__)
            why = _why(error)
            said.tell("Not filmed: " + why)
            if job:
                studio_jobs.settle(job["id"], "failed", holder=HOLDER, error=why, error_class="provider")
            return
        if job:
            try:
                project = video_store.get(video_id)
                studio_jobs.register_canceller(job["id"], None)
                studio_jobs.settle(job["id"], "failed" if bad else "ready", holder=HOLDER,
                                   **({"error": " ".join(f"{_number(project, i)}: {why}" for i, why in bad.items()), "error_class": "provider"} if bad else {"verified": True}))
            except (LookupError, OSError) as error:
                log.warning("a film's filming job could not be ended: %s", type(error).__name__)
    task = _running[video_id] = asyncio.create_task(go())
    task.add_done_callback(lambda done: _running.pop(video_id, None) if _running.get(video_id) is done else None)
    if job:
        studio_jobs.register_canceller(job["id"], lambda: stop(video_id, who["user"]))
    return {"job": job, "answered": said.answered}


def again(old, who, surface) -> dict:
    """Retry: bring in what is paid for, and ask again for what was never sent. ValueError when there is nothing to do."""
    video_id = old["project_id"]
    if not on():
        raise ValueError("Filming shots is switched off in this Kairos.")
    if service() is None:
        raise ValueError("Connect Higgsfield first, in the Tool Store or in Settings > Connectors.")
    if going(video_id):
        raise ValueError("Kairos is already filming this film's shots.")
    anew = _not_made(video_id, who["user"])
    if not left(video_id, who["user"]) and not anew:
        raise ValueError(theirs(video_id, who["user"]) or "No shot of this film waits to be filmed.")
    job = studio_jobs.retry(old["id"])
    if anew:            # asked about once more, with the price; after a no only a new request films them
        ask_for(video_id, anew, who["user"])
        for one in anew:
            _note(video_id, one["beat_id"], answer=None)
    start(video_id, who, surface, endpoint_id=job.get("endpoint"), job=job)
    return job
