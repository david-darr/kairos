"""The drawn shot of a Studio film: a beat of kind `drawn`, for which a model wrote the picture itself, as a page of its own.

`drawn` is {page, seconds, made}. `page` names the page's text, kept with the video (videos/<id>/drawn/), `seconds` how long the shot
lasts (longer when its spoken line is), and `made` is filled in here: for each of the film's shapes, the name its pictures have or
will have. The page runs in one place only, the closed window of electron/screenRecorder.js: no network, no files, no copy, print or
speech, a clock that stands still between pictures, limits of size, memory and time. Studio, the player, an export and a phone only
ever get the pictures (core/video_recordings.py). `made` follows from everything the pictures depend on, so the same film has the
same pictures and nothing is drawn twice; `ensure` draws what is missing before a preview or a render. A beat without a page is a shot
that is planned and waits to be drawn.

The page is a model's text: whoever reads it back wraps it as outside text (core/video_tools.py). Host feature `studio_free_direction`.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import logging
import math
import re
import shutil
import urllib.parse

from core import design_looks, host_features, video_filmed, video_recordings

log = logging.getLogger(__name__)
FEATURE = "studio_free_direction"
PAGE = re.compile(r"page-[a-f0-9]{12}")
FIELDS = ("page", "seconds", "made", "filmed")       # `filmed`: an AI camera makes its pictures (core/video_filmed.py)
MAX_PAGE, MAX_WHOLE, MAX_PAGES = 200_000, 24_000_000, 400      # letters of a page, of a page with its pictures (electron/screenRecorder.js DRAWN_PAGE), pages of a video
MAX_SECONDS, EDGE = video_recordings.MAX_SECONDS, 1920
VIEWS = {"16:9": (960, 540), "9:16": (540, 960), "1:1": (540, 540)}        # the page's own size; pictured at twice that
CAPTIONS = {"16:9": .80, "9:16": .70, "1:1": .77}                          # where the film's captions begin (static/motion/layout.js captionBand)
SPARE = 24                      # pictures of shots as they were before, kept for a step back
WAITS = "It has not been drawn yet."
WAY = "drawn-1"                 # goes into every name: raised when the window or the head below draws differently
FLAT = 6                        # a picture whose colours differ by less than this shows nothing
_failed: dict[str, str] = {}
_locks: dict[str, asyncio.Lock] = {}


def _error(path, message):
    from core import video_store
    video_store._error(path, message)


def allowed(beat) -> bool:
    """May this beat be a drawn shot: with the feature on, or because it already is one."""
    drawn = beat.get("drawn")
    return host_features.enabled(FEATURE) or (isinstance(drawn, dict) and bool(drawn.get("page") or video_filmed.clip_of(beat)))


# -- the page ---------------------------------------------------------------------------------------------------------

def _folder(video_id):
    from core import video_store
    return video_store._folder(video_id) / "drawn"


def write(video_id, html) -> str:
    """Keep a page with the video and give its name. The caller has checked whose video it is."""
    if not isinstance(html, str) or not html.strip():
        raise ValueError("page: give the shot as one HTML document.")
    if len(html) > MAX_PAGE:
        raise ValueError(f"page: at most {MAX_PAGE:,} characters; draw with code instead of long data.")
    name = "page-" + hashlib.sha256(html.encode("utf-8", "surrogatepass")).hexdigest()[:12]
    folder = _folder(video_id)
    path = folder / (name + ".html")
    if not path.is_file():
        folder.mkdir(parents=True, exist_ok=True)
        if len(list(folder.glob("page-*.html"))) >= MAX_PAGES and not _drop_pages(video_id):
            raise ValueError(f"page: a video keeps at most {MAX_PAGES} pages.")
        path.write_text(html, encoding="utf-8", errors="replace", newline="")
    return name


def _drop_pages(video_id) -> int:
    """Pages no version of the film and no waiting change names go; how many went."""
    from core import video_store
    folder, named = video_store._folder(video_id), set()
    for path in [*folder.glob("*.json"), *(folder / "history").glob("*.json")]:
        named |= set(PAGE.findall(path.read_text(encoding="utf-8", errors="replace")))
    gone = [p for p in (folder / "drawn").glob("page-*.html") if p.stem not in named]
    for path in gone:
        path.unlink(missing_ok=True)
    return len(gone)


def read(video_id, name) -> str:
    path = _folder(video_id) / f"{name}.html"
    if not PAGE.fullmatch(str(name or "")) or not path.is_file():
        raise LookupError("this video has no such page.")
    return path.read_text(encoding="utf-8")


def _picture(video_id, asset) -> str:
    """A picture of this video as part of the page. A moving one stands still: its own clock is not the film's."""
    from PIL import Image
    from core import video_store
    with Image.open(video_store.asset_path(video_id, asset.removeprefix("assets/"))) as opened:
        opened.seek(0)
        whole = opened.convert("RGBA")
    whole.thumbnail((EDGE, EDGE))
    clear, out = whole.getextrema()[3][0] < 255, io.BytesIO()
    if clear:
        whole.save(out, "PNG")
    else:
        whole.convert("RGB").save(out, "JPEG", quality=92)
    return f"data:image/{'png' if clear else 'jpeg'};base64," + base64.b64encode(out.getvalue()).decode("ascii")


def _faces() -> str:
    """Every typeface Kairos ships, by its own name; one is loaded only when the page uses it."""
    from core.constants import STATIC_DIR
    out = []
    for key, (family, _) in design_looks.FAMILIES.items():
        for _, path, weight, style in design_looks._face_files(key):
            where = "/" + urllib.parse.quote(path.relative_to(STATIC_DIR).as_posix())
            out.append(f'@font-face{{font-family:"{family}";src:url("{where}");font-weight:{weight};font-style:{style};font-display:block}}')
    return "".join(out)


def families() -> list[str]:
    return sorted(family for family, _ in design_looks.FAMILIES.values())


# What a model that writes a page is told of how it runs.
HOW = ("How it runs: a closed window without internet, files, sound or input, pictured frame by frame from its first moment, on a clock that is the film's: "
       "requestAnimationFrame, performance.now, timers, CSS and SVG animation all follow it, and Math.random gives the same numbers each time. "
       "window.film tells it {seconds, fps, width, height, captionTop, words: [{text, start, end}]}: draw for that width and height (each shape of the film "
       "is drawn by itself), use the whole time, keep the picture alive to its last frame (words that must be read may hold still while something else in it goes on moving), move with the spoken words where that helps, and keep words above captionTop. import * as THREE from 'three' works in a module "
       "script. The video's own pictures are there as assets/<sha>.<ext>. "
       "These typefaces are there by name: " + ", ".join(families()) + ". ")


def document(video_id, name, film) -> str:
    """The whole page as the closed window opens it: Kairos's head (what the film says of the shot, the typefaces, three.js by its
    name) and then the model's text as it is, with the video's own pictures in it. No look, colour or size of ours is set."""
    from core import video_store
    text, given = read(video_id, name), {}
    for asset in dict.fromkeys(m[0] for m in video_store.ASSET.finditer(text)):
        try:
            given[asset] = _picture(video_id, asset)
        except (LookupError, ValueError, OSError):
            raise ValueError(f"the page shows {asset}, which this video does not have.") from None
    text = video_store.ASSET.sub(lambda m: given[m[0]], text)
    modules = json.dumps({"imports": {"three": "/vendor/three/three.module.js"}})
    head = ('<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
            "<style>" + _faces() + "html,body{margin:0;width:100%;height:100%;overflow:hidden}</style>"
            "<script>window.film=Object.freeze(" + json.dumps(film).replace("<", "\\u003c") + ")</script>"
            '<script type="importmap">' + modules + "</script>")
    whole = "<!doctype html><html><head>" + head + "</head>" + text
    if len(whole) > MAX_WHOLE:
        raise ValueError("the page's pictures are too large together; use fewer.")
    return whole


# -- the beat ---------------------------------------------------------------------------------------------------------

def validate(beat, path, video_id):
    drawn = beat.setdefault("drawn", {})
    if not isinstance(drawn, dict):
        _error(path, "give {page, seconds}; video_draw_shot writes the page.")
    for key in drawn.keys() - set(FIELDS):
        _error(f"{path}.{key}", "unknown field; use page and seconds.")
    if "page" in drawn and (not isinstance(drawn["page"], str) or not PAGE.fullmatch(drawn["page"]) or not (_folder(video_id) / (drawn["page"] + ".html")).is_file()):
        _error(path + ".page", "this video has no such page; draw the shot with video_draw_shot.")
    if "filmed" in drawn:
        video_filmed.validate(drawn, path + ".filmed", video_id)
    drawn.setdefault("seconds", 4)
    from core import video_store
    video_store._number(drawn["seconds"], path + ".seconds", .5, MAX_SECONDS)


def seconds(drawn) -> float:
    return math.ceil(drawn["seconds"] * 30 - 1e-6) / 30


def film_of(project, beat, aspect) -> dict:
    """What the page is told of its shot (window.film)."""
    from core import video_store
    spoken = beat.get("spoken") or {}
    words = []
    if spoken.get("words"):
        from core import video_align
        words = [{"text": w, "start": round(a, 3), "end": round(b, 3)} for w, (a, b) in zip(video_align.words_of(beat["say"]), spoken["words"])]
    elif spoken.get("parts"):
        words = [{"text": text, "start": round(a, 3), "end": round(b, 3)} for a, b, text in spoken["parts"]]
    width, height = VIEWS[aspect]
    captions = bool(spoken) and (project.get("narration") or {}).get("captions", True)
    return {"seconds": round(min(video_store.beat_seconds(beat, project.get("bpm", 120)), MAX_SECONDS), 4), "fps": video_store.fps(project),
            "width": width, "height": height, "captionTop": round(height * CAPTIONS[aspect]) if captions else height, "words": words}


def name_of(project, beat, aspect) -> str:
    """The name of this shot's pictures in one shape: the same as long as nothing they depend on changed."""
    clip, film = video_filmed.clip_of(beat), film_of(project, beat, aspect)
    told = json.dumps([video_filmed.WAY, clip, aspect, film["seconds"], film["fps"]] if clip else [WAY, beat["drawn"]["page"], aspect, film], sort_keys=True)
    return "rec-" + hashlib.sha256(told.encode()).hexdigest()[:12]


def pictured(beat) -> bool:
    """Is there something its pictures are made from: a page or a clip."""
    return bool(beat["drawn"].get("page") or video_filmed.clip_of(beat))


def settle(project):
    """Fill in `made`, once every length of the film is known (core/video_store.py validate)."""
    for beat in project["beats"]:
        if beat["kind"] == "drawn":
            beat["drawn"]["made"] = {aspect: name_of(project, beat, aspect) for aspect in project["aspects"]} if pictured(beat) else {}


# -- its pictures -----------------------------------------------------------------------------------------------------

def _has(video_id, name) -> bool:
    try:
        return bool(video_recordings._get(video_id, name))
    except LookupError:
        return False


def names(project, aspect=None) -> list[str]:
    return list(dict.fromkeys(name for b in project["beats"] if b["kind"] == "drawn" for shape, name in b["drawn"].get("made", {}).items() if aspect in (None, shape)))


def missing(project, aspect) -> list[dict]:
    return [b for b in project["beats"] if b["kind"] == "drawn" and not (pictured(b) and _has(project["id"], b["drawn"]["made"][aspect]))]


def player_recordings(project) -> dict:
    """What the player draws from, for the pictures that are there."""
    from core import video_screen
    return {name: video_screen.player_recording(project["id"], name) for name in names(project) if _has(project["id"], name)}


def why_not(project, beat, aspect) -> str | None:
    """Why this shot has no pictures, once drawing it was tried."""
    if not pictured(beat):
        return video_filmed.WAITS if video_filmed.pending(beat) else WAITS
    return _failed.get(f"{project['id']}/{beat['drawn']['made'][aspect]}")


class _Pictures:
    """Takes the window's parts in order: pictures, and at the end what the page complained of."""

    def __init__(self, new, frames):
        self.new, self.frames, self.last, self.said = new, frames, None, []

    def __call__(self, packet, final):
        if not isinstance(packet, dict):
            raise ValueError("the window sent something that is not a part.")
        if not final:
            rows = packet.get("frames")
            if not isinstance(rows, list) or not 1 <= len(rows) <= 8 or len(self.new.index) + len(rows) > self.frames:
                raise ValueError("the window sent a part of an unknown kind.")
            for row in rows:
                if not isinstance(row, list) or len(row) != 3:
                    raise ValueError("a picture could not be read.")
                if row[0] is not None:
                    try:
                        self.last = base64.b64decode(row[0], validate=True)
                    except (ValueError, TypeError):
                        raise ValueError("a picture could not be read.") from None
                self.new.frame(self.last, row[1:])
            return {}
        if packet.get("frames") != self.frames or len(self.new.index) != self.frames:
            raise ValueError("not every picture of the shot arrived.")
        self.said = [video_recordings._plain(s, 200) for s in packet.get("said") or [] if isinstance(s, str)][:5]
        if self.empty():
            raise ValueError("it shows nothing" + (f": the page said {self.said[0]}" if self.said else "; its pictures are one plain colour") + ".")
        return self.new.finish(notes=self.said)

    def empty(self) -> bool:
        from PIL import Image
        pictures = sorted((self.new.temp / "pictures").glob("*.jpg"))
        for path in pictures[::max(1, len(pictures) // 12)]:
            with Image.open(path) as opened:
                if any(high - low >= FLAT for low, high in opened.convert("RGB").getextrema()):
                    return False
        return True


async def _draw(project, beat, aspect):
    from core import design_render_bridge as bridge, video_store
    owner = video_store.get(project["id"])["owner"]
    name, film = beat["drawn"]["made"][aspect], film_of(project, beat, aspect)
    frames = max(1, min(math.ceil(film["seconds"] * film["fps"] - 1e-6), MAX_SECONDS * film["fps"]))
    page = await asyncio.to_thread(document, project["id"], beat["drawn"]["page"], film)
    view = {"width": film["width"], "height": film["height"], "scale": 2}
    title = beat.get("name") or beat.get("text") or "Drawn shot"
    with video_recordings.begin(project["id"], user=owner, title=title, source={"kind": "drawn", "id": beat["drawn"]["page"]},
                                view=view, fps=film["fps"], name=name) as new:
        await bridge.talk({"kind": "record", "source": {"kind": "drawn", "page": page}, "view": view, "fps": film["fps"], "frames": frames}, _Pictures(new, frames))


async def ensure(project, aspect, only=None) -> dict:
    """Draw every shot of the film that has no pictures yet in this shape (`only`: these beats). {beat id: why not} of those that
    could not be drawn; the others stay. Raises Unavailable without the desktop app."""
    from core import design_render_bridge as bridge
    waiting = [b for b in missing(project, aspect) if only is None or b["id"] in only]
    out = {b["id"]: why_not(project, b, aspect) for b in waiting if not pictured(b)}
    waiting = [b for b in waiting if b["id"] not in out]
    if not waiting:
        return out
    if not bridge.available() and not all(map(video_filmed.clip_of, waiting)):
        raise bridge.Unavailable("Drawing a shot needs the Kairos desktop app. Open the desktop app and try again.")
    for beat in waiting:
        name = beat["drawn"]["made"][aspect]
        key = f"{project['id']}/{name}"
        async with _locks.setdefault(key, asyncio.Lock()):
            if _has(project["id"], name):       # drawn by another preview meanwhile
                continue
            try:
                if video_filmed.clip_of(beat):
                    await asyncio.to_thread(video_filmed.cut, project, beat, aspect)
                else:
                    await _draw(project, beat, aspect)
                _failed.pop(key, None)
            except bridge.Unavailable:
                raise
            except (RuntimeError, ValueError, LookupError) as error:
                out[beat["id"]] = _failed[key] = plain_reason(str(error))
            except OSError as error:
                log.warning("a drawn shot's pictures could not be saved: %s", type(error).__name__)
                out[beat["id"]] = _failed[key] = "Its pictures could not be saved on this computer. Check that the disk has room, then try again."
        if not _locks[key].locked():
            _locks.pop(key, None)
    await asyncio.to_thread(sweep, project["id"])
    return out


def plain_reason(error) -> str:
    said = video_recordings._plain(re.sub(r"^(recording|page): ", "", error.strip("'\"")), 300)
    return (said[:1].upper() + said[1:] or "It could not be drawn") + ("" if said.endswith((".", "!", "?")) else ".")


async def ready(project, aspect):
    """Draw what is missing, or say which shot could not be drawn: a film with such a shot is not rendered."""
    bad = await ensure(project, aspect)
    if bad:
        numbers = {b["id"]: f"{i + 1:02d}" for i, b in enumerate(project["beats"])}
        raise ValueError("beats: " + " ".join(f"Shot {numbers[i]} could not be drawn: {why}" for i, why in bad.items()) + " Change that shot or choose another kind; the rest of the film stays.")


def notes(project, aspect) -> list[str]:
    """What is measured of the drawn shots, by craft alone: nothing frozen, and what the page itself complained of."""
    out = []
    for i, beat in enumerate(project["beats"]):
        if beat["kind"] != "drawn":
            continue
        why = why_not(project, beat, aspect)
        if why:
            out.append(f"Shot {i + 1:02d} could not be drawn: {why}")
        if not pictured(beat):
            continue
        try:
            rec = video_recordings._get(project["id"], beat["drawn"]["made"][aspect])
        except LookupError:
            continue
        index, fps = rec["index"], rec["fps"]
        still = still_from = run = 0
        for n in range(1, len(index)):
            run = run + 1 if index[n] == index[n - 1] else 0
            if run > still:
                still, still_from = run, n - run
        if still / fps >= max(2.5, .6 * rec["seconds"]):
            out.append(f"Shot {i + 1:02d} stands still for {still / fps:.1f} of its {rec['seconds']:.1f} seconds, from {still_from / fps:.1f}.")
        out += [f"Shot {i + 1:02d}: the page said {said}" for said in rec.get("notes") or []]
    return out


def stills(project, beat, aspect, count=6) -> tuple[list[bytes], list[float]]:
    """Pictures of a drawn shot from its first moment to its last, and when each is."""
    rec = video_recordings._get(project["id"], beat["drawn"]["made"][aspect])
    last, folder = len(rec["index"]) - 1, video_recordings._folder(project["id"]) / rec["id"] / "pictures"
    at = list(dict.fromkeys(round(last * n / (count - 1)) for n in range(count)))
    return [(folder / f"{rec['index'][n]:06d}.jpg").read_bytes() for n in at], [round(n / rec["fps"], 2) for n in at]


def change(html, edits) -> str:
    """The page with exact replacements made in it: each `find` is in it exactly once."""
    if not isinstance(edits, list) or not 1 <= len(edits) <= 40:
        raise ValueError("edits: give 1 to 40 of {find, replace}.")
    for n, one in enumerate(edits):
        if not isinstance(one, dict) or not isinstance(one.get("find"), str) or not one["find"] or not isinstance(one.get("replace"), str):
            raise ValueError(f"edits[{n}]: give find and replace as text.")
        if html.count(one["find"]) != 1:
            raise ValueError(f"edits[{n}].find: it is in the page {html.count(one['find'])} times; give a piece that is there exactly once (video_read_shot shows the page).")
        html = html.replace(one["find"], one["replace"])
    return html


def told(project, ids=()) -> str:
    """For a model that changes a film through operations: how it draws a shot, with the pages of the shots at hand. "" for a film that
    can have none."""
    from core.untrusted import wrap_untrusted
    drawn = [b for b in project["beats"] if b["kind"] == "drawn"]
    if not host_features.enabled(FEATURE) and not drawn:
        return ""
    text = ("A beat of kind drawn, {kind: drawn, text: its name in the plan, direction, drawn: {seconds}, say?}, is drawn by you, whole, as an HTML page (canvas, SVG, CSS, "
            "WebGL). One more operation gives it its page: draw {op: draw, id, html: the page's body} or, to change the page it has, {op: draw, id, edits: [{find, replace}]} "
            "with exact pieces that occur once; seconds too when its length changes. Insert a new one first, then draw it. " + HOW)
    filmed = [b["id"] for b in drawn if b["drawn"].get("filmed")]
    if filmed:
        text += f"\nFilmed by an AI camera, or waiting for it: {', '.join(filmed)}. These were not drawn and may be paid for: leave them, unless the person asks for a drawing there."
    drawn = [b for b in drawn if not b["drawn"].get("filmed")]
    held = [b for b in drawn if b["drawn"].get("page") and (b["id"] in ids or not ids and len(drawn) == 1)]
    pages = [wrap_untrusted(f"the page of beat {b['id']}", read(project["id"], b["drawn"]["page"])[:60_000]) for b in held[:4]]
    if len(held) < sum(1 for b in drawn if b["drawn"].get("page")):
        pages.append("The pages of the other drawn shots are not shown: give a whole new page for one of those, or leave it.")
    return "\n\n".join([text, *pages])


def draw_op(video_id, beat, given, path=""):
    """Give a drawn beat its page: `given` has html, or edits to the page it has, and perhaps seconds."""
    at = path + "." if path else ""
    if beat.get("kind") != "drawn":
        raise ValueError(at + "id: only a drawn beat has a page; set its kind to drawn first.")
    from core import video_store
    if not host_features.enabled(FEATURE) and not video_store.held(video_id, lambda film: any(b.get("id") == beat.get("id") and b.get("kind") == "drawn" for b in film.get("beats") or [])):
        raise ValueError(at + "id: drawing a shot is switched off in this Kairos.")
    why = video_filmed.under_way(video_id, beat)
    if why:
        raise ValueError((path + ": " if path else "") + why)
    if ("html" in given) == ("edits" in given):
        raise ValueError(at + "html: give the page as html, or edits to the page the shot has; not both.")
    drawn = beat.setdefault("drawn", {})
    if video_filmed.clip_of(beat) and "edits" in given:
        raise ValueError(at + "edits: this shot was filmed; give html to draw it instead.")
    if "edits" in given and not drawn.get("page"):
        raise ValueError(at + "edits: this shot has no page yet; give html.")
    drawn["page"] = write(video_id, given["html"] if "html" in given else change(read(video_id, drawn["page"]), given["edits"]))
    drawn.pop("filmed", None)           # drawn instead of filmed; a clip stays with the video
    if "seconds" in given:
        drawn["seconds"] = given["seconds"]


def sweep(video_id) -> None:
    """Pictures of shots as they were before go, but for the newest few."""
    from core import video_store
    with video_store._lock("video:" + video_id):
        wanted = set(names(video_store.get(video_id)))
        old = [r["id"] for r in video_recordings._listed(video_id, drawn=True) if r["id"] not in wanted]
        for name in old[SPARE:]:
            shutil.rmtree(video_recordings._folder(video_id) / name, ignore_errors=True)
            _failed.pop(f"{video_id}/{name}", None)
