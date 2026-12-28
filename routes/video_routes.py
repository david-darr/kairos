"""Authenticated video CRUD and a narrowly signed, offline-only player page."""
from __future__ import annotations
import asyncio
import json
import re
from pathlib import Path
from typing import Any, Literal, Optional
from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from core import (accounts, design_render, design_render_bridge, design_systems, ffmpeg_tools, video_agent, video_delivery, video_export,
                  video_longform, video_lookfix, video_media, video_recordings, video_plan, video_render, video_shots, three_vendor, video_store)
from core.auth import auth_manager
from core.middleware import get_current_user, require_user
from core.constants import STATIC_DIR

router = APIRouter(tags=["videos"])
PLAYER_PATH = re.compile(r"/api/videos/[a-f0-9]{12}/player")


class VideoBody(BaseModel):
    """Bound client input; server-owned metadata is accepted only for round trips."""
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=120)
    look: str = Field(min_length=1, max_length=60)
    beats: list[dict[str, Any]] = Field(min_length=1, max_length=video_store.CHAPTERED_MAX_BEATS)
    bpm: float = 120
    fps: int = 30
    aspects: list[str] = Field(default=["16:9"], min_length=1, max_length=3)
    music: dict[str, Any] = Field(default={"mood": "energetic", "volume": .7})
    narration: Optional[dict[str, Any]] = None
    cast: Optional[list[dict[str, Any]]] = None      # Pack A: characters pinned to versions
    palette: Optional[str] = Field(None, max_length=24)
    style_pack: Optional[dict[str, Any]] = None       # a user-made style pack, {id, version}
    style_preset: Optional[str] = None
    direction: Optional[dict[str, Any]] = None        # own or free: a film without a style of ours (core/video_direction.py)
    chapters: Optional[list[dict[str, Any]]] = Field(None, max_length=video_store.MAX_CHAPTERS)   # a long video's chapters
    renderer: Optional[str] = Field(None, max_length=10)   # Pack B's 3D stage beats: threejs (built in) or blender (when installed)
    tracks: Optional[list[dict[str, Any]]] = Field(None, max_length=8)   # overlay and audio tracks over the beats (core/video_tracks.py)
    samples: Optional[list[str]] = None       # what shows made-up data: worked out by the store, never taken from here
    asked: Any = None                         # the person's own words for a drawn film: the store's own are kept, never taken from here
    id: Optional[str] = None
    owner: Optional[str] = None
    chat_ids: list[str] = []
    visible_to: list[str] = []
    version: Optional[int] = None
    created: Optional[float] = None
    updated: Optional[float] = None

    def project(self):
        return {k: v for k, v in self.model_dump().items() if k in video_store.FIELDS and k != "asked" and v is not None}


class RenderBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    aspect: str = "16:9"
    format: str = Field("mp4", pattern=r"^(mp4|webm|mov|gif)$")   # step 6: other formats are encoded from the MP4
    start: Optional[float] = Field(None, ge=0, le=1200)             # a GIF's stretch (the editor's work area)
    end: Optional[float] = Field(None, ge=0, le=1200)
    # Workprint then master: "workprint" is the fast half-size baseline, "master" (the default) the full render.
    mode: str = Field("master", pattern=r"^(master|workprint)$")


class CopyAsset(BaseModel):
    model_config = ConfigDict(extra="forbid")
    design_id: str = Field(pattern=r"^[a-f0-9]{12}$")
    asset: str = Field(max_length=100)


def _call(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'")) from None
    except video_plan.PlanChanged as error:
        raise HTTPException(409, str(error)) from None
    except video_agent.ProposalConflict as conflict:
        raise HTTPException(409, str(conflict)) from None
    except video_store.VersionConflict as conflict:
        # Made from an older version (2.4.0, Studio A): a conflict, not a bad request, so a client reloads.
        raise HTTPException(409, f"This video changed since you opened it (it is now version {conflict.current}). "
                                 "Your last change wasn't saved; the latest version is loaded, make the change again.") from None
    except (ValueError, PermissionError) as error:
        raise HTTPException(422, str(error)) from None
    except RuntimeError as error:
        raise HTTPException(503, str(error)) from None


def _problem(error):
    """The HTTPException for an error under host feature studio_states (core/studio_states.py), else None."""
    from core import studio_binding, studio_states
    if isinstance(error, studio_binding.Stale):
        return HTTPException(409, studio_states.failure(str(error), "stale_estimate"))
    if studio_states.enabled():
        found = studio_states.describe(error)
        if found:
            return HTTPException(found["status"], found["detail"])
    return None


def _reraise(error):
    raise error


def _call_states(fn, *args, **kwargs):
    """_call, but a failure that is one of Studio's product states answers {message, state, action} (studio_states on),
    and an estimate gone stale always answers 409 stale_estimate."""
    try:
        return fn(*args, **kwargs)
    except Exception as error:
        problem = _problem(error)
        if problem is not None:
            raise problem from None
        return _call(_reraise, error)


def _video(video_id, user):
    return _call(video_store.require_user_access, video_id, user, auth_manager.is_admin(user))


def _look(look, user, direction=None):
    from core import video_direction
    if look == video_direction.LOOK and direction:
        return None             # the film's own direction carries it
    system = design_systems.get(look)
    if not system or not design_systems.visible(system, user, auth_manager.is_admin(user)):
        raise HTTPException(422, "look: choose a visible look with creative_direction.")
    return system


@router.get("/api/videos/ffmpeg")
async def ffmpeg_status(user: str = Depends(require_user)):
    found = ffmpeg_tools.find()
    return {"found": bool(found), "version": ffmpeg_tools.version() if found else None,
            "message": "FFmpeg is ready." if found else ffmpeg_tools.MISSING}


@router.get("/api/videos")
async def list_videos(user: str = Depends(require_user)):
    return video_store.list_for_user(user, auth_manager.is_admin(user))


@router.get("/api/videos/finished")
async def finished_list(user: str = Depends(require_user)):
    """Finished videos the answers in this account's chats link, newest first (services/finished_videos.py; host feature
    studio_chat_videos). A route of its own: an older client would open an entry of /api/videos as a project."""
    from core import host_features
    from services import finished_videos
    if not host_features.enabled("studio_chat_videos"):
        raise HTTPException(404, "Not Found")
    return await asyncio.to_thread(finished_videos.listing, user, auth_manager.is_admin(user))


@router.get("/api/videos/finished/{finished_id}/picture")
async def finished_picture(finished_id: str, user: str = Depends(require_user)):
    from core import host_features
    from services import finished_videos
    path = await asyncio.to_thread(finished_videos.picture, user, auth_manager.is_admin(user), finished_id) \
        if host_features.enabled("studio_chat_videos") else None
    if not path:
        raise HTTPException(404, "Not Found")
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"})


@router.post("/api/videos")
async def create_video(body: VideoBody, user: str = Depends(require_user)):
    p = body.project()
    p.pop("id", None)
    _look(p["look"], user, p.get("direction"))
    return _call(video_store.create, owner=user, **p)


@router.get("/api/videos/{video_id}")
async def get_video(video_id: str, user: str = Depends(require_user)):
    return _video(video_id, user)


@router.put("/api/videos/{video_id}")
async def put_video(video_id: str, body: VideoBody, user: str = Depends(require_user)):
    current = _video(video_id, user)
    _look(body.look, user, body.direction)
    # The Studio and a model's video_edit can edit the same video; a save made from an older version is refused
    # instead of silently replacing the newer one.
    if body.version is not None and body.version != current.get("version"):
        raise HTTPException(409, f"This video changed since you opened it (it is now version {current.get('version')}). "
                                 "Your last change wasn't saved; the latest version is loaded, make the change again.")
    # The check above and the save are two steps: another writer can save between them. The store checks again under
    # the video's lock (2.4.0, S1), against the version this save was made from.
    asked = {"asked": current["asked"]} if "asked" in current else {}      # they lead every model that draws the film
    return _call(video_store.save, video_id, {"id": video_id, **body.project(), **asked},
                 expected_version=body.version if body.version is not None else current.get("version"))


@router.delete("/api/videos/{video_id}")
async def delete_video(video_id: str, user: str = Depends(require_user)):
    _video(video_id, user)
    for job in video_render.jobs_for(video_id):
        if job["status"] not in ("ready",) and not job["status"].startswith("failed:"):
            video_render.cancel(job["id"])
    _call(video_store.delete, video_id)
    return {"ok": True}


@router.get("/api/video-renderers")
async def renderers(user: str = Depends(require_user)):
    """Pack B's 3D renderers for Studio: three.js always; Blender only when this computer has it (core/blender_tools.py)."""
    from core import blender_tools
    return blender_tools.status()


def _blender_ready():
    from core import blender_tools
    return blender_tools.find() is not None


def player_page(project):
    """Inject data, never executable project text, into lane D's fixed template."""
    path = Path(STATIC_DIR) / "motion" / "player.html"
    if not path.is_file():
        raise HTTPException(503, "The motion player is not available in this build yet.")
    page = path.read_text(encoding="utf-8")
    if "<!--KD-PROJECT-->" not in page or "<!--KD-TOKENS-->" not in page:
        raise HTTPException(503, "The motion player needs its project and token markers.")
    from core import video_direction
    system = video_direction.system(project)
    if not system:
        raise HTTPException(422, "look: this video's look is no longer available.")
    data = {k: v for k, v in project.items() if k in video_store.FIELDS}
    from core.style_packs import SCENE_PRESETS
    preset = SCENE_PRESETS.get(project.get("style_preset"))
    if preset:
        data["pack"] = preset["render_look"]
    if project.get("cast"):
        # Each cast member's spec at its pinned version: the rig draws only from these numbers.
        from core import character_store
        try:
            data["characters"] = {cid: {"version": c["version"], "spec": c["spec"], "project_local": c.get("project_local", False)}
                                  for cid, c in character_store.resolve(project["cast"]).items()}
        except LookupError as error:
            raise HTTPException(422, "cast: " + str(error).strip("'")) from None
    if project.get("renderer") == "blender" and not _blender_ready():
        data["renderer"] = "threejs"     # the page draws what will render: without Blender, three.js
    if any(c.get("kind") == "video" for t in project.get("tracks") or [] for c in t["clips"]):
        data["media"] = video_media.player_media(project)     # frame counts of the video files the clips use
    if any(b["kind"] == "screen" for b in project["beats"]):
        from core import video_screen
        try:
            data["recordings"] = video_screen.player_recordings(project)      # where the pointer, clicks and parts are, by recording
        except LookupError as error:
            raise HTTPException(422, "screen: " + str(error)) from None
    if any(b["kind"] == "drawn" for b in project["beats"]):
        from core import video_drawn
        data["recordings"] = {**data.get("recordings", {}), **video_drawn.player_recordings(project)}     # the pictures alone: its page never comes here
    if project.get("style_pack"):
        # The pack's look as numbers and names (palette colours, lighting, caption case); nothing else of it reaches the page.
        from core import style_pack_store
        try:
            data["pack"] = style_pack_store.render_look(style_pack_store.spec(project["style_pack"]["id"], project["style_pack"]["version"]))
        except LookupError as error:
            raise HTTPException(422, "style_pack: " + str(error).strip("'")) from None
    data_json = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
    css = design_systems.tokens_css(system["tokens"]) + video_direction.faces(project, "/api/design-fonts")
    if any(b.get("kind") == "story" for b in project["beats"]):
        # The Story Short's word captions (Pack C classic): Archivo Black (SIL Open Font License, bundled in
        # static/fonts/looks/archivoblack), served by the design-font route through the Brutalist look that ships it.
        css += ('\n@font-face { font-family: "Kairos Story Caption"; src: url("/api/design-fonts/brutalist/archivoblack-0.ttf"); '
                'font-weight: 400; font-style: normal; font-display: block; }')
    page = page.replace("<!--KD-PROJECT-->", '<script type="application/json" id="kd-project">' + data_json + '</script>')
    page = page.replace("<!--KD-TOKENS-->", '<style>' + css.replace("</", "<\\/") + '</style>')
    # Image paths stay assets/<hash> as the shared schema requires. Module URLs
    # are absolute because this page is served from the project's own route.
    page = re.sub(r'(src=["\'])(?:\./)?((?:engine|kit|layout)\.js)(["\'])', r'\1/static/motion/\2\3', page)
    return page


@router.get("/api/videos/{video_id}/player")
async def player(video_id: str, request: Request, aspect: str = "16:9", rt: Optional[str] = None, v: Optional[int] = None,
                 d: Optional[str] = None):
    # Without the worker's signed token, a person must be signed in before the video is even looked up, so an
    # anonymous caller learns nothing about which ids exist.
    if rt is None:
        if d is not None:   # a lent draft is for the render worker's signed request only
            raise HTTPException(404, "Video not found")
        user = get_current_user(request)
        if user is None:
            raise HTTPException(401, "authentication required")
        _video(video_id, user)
        return _player_response(video_id, request, aspect, v)
    # The worker has no sign-in: the token names the account whose folder the video is read from. The version
    # is part of what the token signs, so an unversioned request is checked against the current one.
    account = None
    for version in ([v] if v is not None else _versions(video_id, rt)):
        account = design_render.token_account(video_id, f"video:{aspect}:{version}", rt)
        if account:
            break
    if account is None:
        raise HTTPException(404, "Video not found")
    with accounts.as_account(account):
        if d is not None:   # an unsaved proposal drawn for a before/after compare (core/video_compare.py)
            draft = video_render.draft_for(d, video_id)
            if draft is None or draft.get("version") != v:
                raise HTTPException(404, "Video not found")
            return _player_response(video_id, request, aspect, v, draft)
        return _player_response(video_id, request, aspect, v)


def _versions(video_id, rt):
    """The versions a token without an explicit one could have been made for: the account in the token's
    own claim decides whose store to ask for the current version."""
    account = design_render.asset_account(video_id, rt)
    if account is None:
        return []
    with accounts.as_account(account):
        try:
            return [video_store.get(video_id)["version"]]
        except LookupError:
            return []


def _player_response(video_id, request, aspect, v, draft=None):
    current = _call(video_store.get, video_id)
    version = v if v is not None else current["version"]
    project = draft or current
    if draft is None and version != current["version"]:
        project = next((p for p in video_store.history(video_id) if p["version"] == version), None)
        if project is None:
            raise HTTPException(404, "Video version not found")
    if aspect not in project["aspects"]:
        raise HTTPException(422, "aspect: choose an aspect listed in the project.")
    origin = f"{request.url.scheme}://{request.url.netloc}"
    # Pack B's 3D stage loads the vendored three.js through the page's import map (core/three_vendor.py).
    csp = (f"default-src 'none'; script-src {three_vendor.script_src(origin)}; style-src 'unsafe-inline'; "
           f"img-src {origin}/api/videos/{video_id}/assets/; font-src {origin}/api/design-fonts/; "
           f"connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")
    return HTMLResponse(player_page(project), headers={"Content-Security-Policy": csp, "Cache-Control": "no-store",
                                                       "X-Kairos-Design-Render": "1", "X-Frame-Options": "SAMEORIGIN"})


@router.get("/api/videos/{video_id}/assets/{name}")
async def get_asset(video_id: str, name: str, rt: Optional[str] = None):
    # Same immutable content-addressed capability as design assets: offscreen windows have no account
    # cookies, so the player page's token (the engine forwards it) names the account whose folder holds it.
    account = design_render.asset_account(video_id, rt) if rt else design_render.request_account()
    if account is None:
        raise HTTPException(404, "Video asset not found")
    with accounts.as_account(account):
        path = _call(video_store.asset_path, video_id, name)
    return FileResponse(path, headers={"Cache-Control": "public, max-age=31536000, immutable",
                                       "Access-Control-Allow-Origin": "*", "Content-Security-Policy": "default-src 'none'; sandbox"})


@router.get("/api/videos/{video_id}/assets/media/{sha}/{frame}")
async def get_media_frame(video_id: str, sha: str, frame: str, rt: Optional[str] = None):
    """One decoded frame of a video file the person uploaded (core/video_media.py), by number; same capability as assets."""
    account = design_render.asset_account(video_id, rt) if rt else design_render.request_account()
    match = re.fullmatch(r"(\d{1,6})\.jpg", frame)
    if account is None or not match:
        raise HTTPException(404, "Video frame not found")
    with accounts.as_account(account):
        path = _call(video_media.frame_path, video_id, sha, match[1])
    return FileResponse(path, headers={"Cache-Control": "public, max-age=31536000, immutable",
                                       "Access-Control-Allow-Origin": "*", "Content-Security-Policy": "default-src 'none'; sandbox"})


def _recording_account(video_id, rt):
    account = design_render.asset_account(video_id, rt) if rt else design_render.request_account()
    if account is None:
        raise HTTPException(404, "Recording not found")
    return account


@router.get("/api/videos/{video_id}/assets/recording/{rec_id}/{picture}")
async def get_recording_picture(video_id: str, rec_id: str, picture: str, rt: Optional[str] = None):
    """One picture of a screen recording of this video (core/video_recordings.py), by number; same capability as assets."""
    account, match = _recording_account(video_id, rt), re.fullmatch(r"(\d{1,6})\.jpg", picture)
    if not match:
        raise HTTPException(404, "Recording not found")
    with accounts.as_account(account):
        path = _call(video_recordings.stored_picture, video_id, rec_id, match[1])
    return FileResponse(path, headers={"Cache-Control": "public, max-age=31536000, immutable",
                                       "Access-Control-Allow-Origin": "*", "Content-Security-Policy": "default-src 'none'; sandbox"})


@router.get("/api/videos/{video_id}/assets/recording/{rec_id}")
async def get_recording(video_id: str, rec_id: str, rt: Optional[str] = None):
    """What the player draws a recording from: which picture each frame shows, the pointer, the clicks and the named parts."""
    from core import video_screen
    with accounts.as_account(_recording_account(video_id, rt)):
        body = _call(lambda: video_screen.player_recording(video_id, rec_id))
    return JSONResponse(body, headers={"Cache-Control": "private, max-age=31536000, immutable"})


class DrawShots(BaseModel):
    model_config = ConfigDict(extra="forbid")
    aspect: str = Field(max_length=8)


@router.post("/api/videos/{video_id}/drawn")
async def draw_shots(video_id: str, body: DrawShots, user: str = Depends(require_user)):
    """Draw the pictures of this film's drawn shots that are missing in one shape (core/video_drawn.py). No model is asked, and a
    shot's page is neither taken nor given here."""
    from core import design_render_bridge, video_author, video_drawn, video_filmed
    _video(video_id, user)
    unwritten = await video_author.finished(video_id)       # an approved plan's shots, while a model still writes them
    project = _video(video_id, user)
    if body.aspect not in project["aspects"]:
        raise HTTPException(422, "aspect: this video does not have this shape.")
    try:
        failed = {**await video_drawn.ensure(project, body.aspect), **unwritten}
        waits = [i for i, why in failed.items() if why in (video_drawn.WAITS, video_author.STOPPED, video_filmed.WAITS)]      # nobody has written them: not a failure
        return {"failed": {i: why for i, why in failed.items() if i not in waits}, "waits": waits, "version": project["version"]}
    except design_render_bridge.Unavailable as error:
        raise HTTPException(503, str(error)) from None


# -- recordings as they are made (core/video_screen_takes.py), for the editor and the chat's card ----------------------

class TakeStart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    beat_id: str = Field(max_length=80)


class TakesUse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    takes: list[str] = Field(min_length=1, max_length=40)


def _takes(video_id, user):
    from core import video_screen_takes
    _studio("studio_screen_recordings")
    _video(video_id, user)
    return video_screen_takes


@router.get("/api/videos/{video_id}/takes")
async def takes(video_id: str, user: str = Depends(require_user)):
    """What is being recorded for this video's shots, and what the person can choose to record."""
    made = _takes(video_id, user)
    return {"takes": made.listed(video_id), "sources": _call(made.sources, video_id, user), "plain": made.PLAIN}


@router.post("/api/videos/{video_id}/takes")
async def start_take(video_id: str, body: TakeStart, user: str = Depends(require_user)):
    """The person's own Record: films the shot's saved steps."""
    return _call(_takes(video_id, user).start, video_id, body.beat_id, user=user, is_admin=auth_manager.is_admin(user))


@router.post("/api/videos/{video_id}/takes/use")
async def use_takes(video_id: str, body: TakesUse, user: str = Depends(require_user)):
    return await asyncio.to_thread(_call, _takes(video_id, user).use, video_id, body.takes)


@router.post("/api/videos/{video_id}/takes/{take_id}/{action}")
async def act_on_take(video_id: str, take_id: str, action: str, user: str = Depends(require_user)):
    made = _takes(video_id, user)
    act = {"stop": made.stop, "dismiss": made.dismiss, "picture": made.use_picture}.get(action)
    if act is None:
        raise HTTPException(404, "Not found")
    return _call(act, video_id, take_id) or {"ok": True}


@router.get("/api/videos/{video_id}/takes/{take_id}/picture")
async def take_picture(video_id: str, take_id: str, user: str = Depends(require_user)):
    """The last picture filmed so far."""
    picture = _call(_takes(video_id, user).get, video_id, take_id)["picture"]
    if not picture:
        raise HTTPException(404, "No picture yet.")
    return Response(picture, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@router.get("/api/videos/{video_id}/media")
async def media(video_id: str, user: str = Depends(require_user)):
    """The video files uploaded to this video: length, frames, size, title and the sound made from each."""
    _video(video_id, user)
    return {"media": video_media.info(video_id)}


@router.post("/api/videos/{video_id}/assets")
async def add_asset(video_id: str, request: Request, user: str = Depends(require_user)):
    _video(video_id, user)
    if request.headers.get("content-type", "").startswith("application/json"):
        try:
            body = CopyAsset.model_validate(await request.json())
        except ValueError as error:
            raise HTTPException(422, str(error)) from None
        asset = _call(video_store.add_asset, video_id, design_id=body.design_id, asset=body.asset,
                      user=user, is_admin=auth_manager.is_admin(user))
    else:
        form = await request.form()
        upload = form.get("file")
        if not hasattr(upload, "read"):
            raise HTTPException(422, "asset: upload an image or a sound in the file field.")
        try:
            ext = Path(upload.filename or "").suffix
            if ext.lower().lstrip(".") in video_media.TYPES:
                # A video for a video clip (step 7): the person's own file, decoded by FFmpeg into frames and its sound.
                raw = await upload.read(video_media.UPLOAD_LIMIT + 1)
                made = await asyncio.to_thread(_call, video_media.add_video, video_id, raw, ext, Path(upload.filename or "").stem)
                return {"media": made, "audio": video_store.audio_info(video_id).get(made.get("audio")) if made.get("audio") else None}
            if ext.lower().lstrip(".") in video_store.AUDIO_TYPES:
                # A sound for an audio clip (Content Studio Editor step 3): the person's own file, decoded by FFmpeg.
                raw = await upload.read(video_store.AUDIO_UPLOAD_LIMIT + 1)
                asset = await asyncio.to_thread(_call, video_store.add_audio, video_id, raw, ext, Path(upload.filename or "").stem)
                return {"asset": asset, "audio": video_store.audio_info(video_id).get(asset)}
            raw = await upload.read(25 * 1024 * 1024 + 1)
            asset = _call(video_store.add_asset, video_id, raw, ext)
        finally:
            await form.close()
    return {"asset": asset}


@router.get("/api/videos/{video_id}/audio")
async def audio(video_id: str, user: str = Depends(require_user)):
    """The sounds uploaded to this video, with their lengths and peak levels for the timeline's audio lanes."""
    _video(video_id, user)
    return {"sounds": video_store.audio_info(video_id)}


# -- Ask Kairos in the editor (Content Studio Editor step 4): comments on the preview, runs, dry runs and undo ---------

class CommentBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    t: float
    x: float
    y: float
    text: str = Field(min_length=1, max_length=video_agent.COMMENT_LIMIT)
    under: str = Field("", max_length=200)


class CommentPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: Optional[str] = Field(None, max_length=video_agent.COMMENT_LIMIT)
    status: Optional[str] = Field(None, max_length=10)


class AskBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request: str = Field("", max_length=video_agent.REQUEST_LIMIT)
    selection: Optional[dict[str, Any]] = None
    comments: list[str] = Field(default=[], max_length=40)
    endpoint_id: Optional[str] = Field(None, max_length=80)
    scope: Optional[Literal["shot", "range", "film"]] = None
    effort: Optional[str] = Field(None, max_length=10)     # the prompt bar's thinking level, checked against the model
    # The prompt bar's model card: a model within the connection (absent: the connection's own model).
    model_id: Optional[str] = Field(None, max_length=120, pattern=r"^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]*$")
    # 2.4.0 audit gaps: the shared binding (studio_binding) and the id this run takes so Cancel can name it before it
    # answers (studio_cancel). Both are refused while their feature is off.
    binding: Optional[dict[str, Any]] = None
    run_id: Optional[str] = Field(None, max_length=12)


@router.get("/api/videos/{video_id}/review")
async def review(video_id: str, user: str = Depends(require_user)):
    _video(video_id, user)
    return _call(video_agent.review, video_id)


@router.post("/api/videos/{video_id}/comments")
async def add_comment(video_id: str, body: CommentBody, user: str = Depends(require_user)):
    _video(video_id, user)
    return _call(video_agent.add_comment, video_id, t=body.t, x=body.x, y=body.y, text=body.text, under=body.under)


@router.patch("/api/videos/{video_id}/comments/{comment_id}")
async def update_comment(video_id: str, comment_id: str, body: CommentPatch, user: str = Depends(require_user)):
    _video(video_id, user)
    return _call(video_agent.update_comment, video_id, comment_id, text=body.text, status=body.status)


@router.delete("/api/videos/{video_id}/comments/{comment_id}")
async def delete_comment(video_id: str, comment_id: str, user: str = Depends(require_user)):
    _video(video_id, user)
    _call(video_agent.delete_comment, video_id, comment_id)
    return {"ok": True}


@router.post("/api/videos/{video_id}/agent/ask")
async def ask_kairos(video_id: str, body: AskBody, user: str = Depends(require_user)):
    _video(video_id, user)
    endpoint_id, model_id, effort = body.endpoint_id, body.model_id, body.effort
    try:
        if body.binding is not None:
            endpoint_id, model_id, effort = _call_states(_binding, body.binding, body.endpoint_id, body.model_id, body.effort)
        return await video_agent.ask(video_id, body.request, body.selection, body.comments, endpoint_id, scope=body.scope,
                                     effort=effort, model_id=model_id, run_id=body.run_id)
    except HTTPException:
        raise
    except Exception as error:
        problem = _problem(error)
        if problem is not None:
            raise problem from None
        if isinstance(error, LookupError):
            raise HTTPException(404, str(error).strip("'")) from None
        if isinstance(error, ValueError):
            raise HTTPException(422, str(error)) from None
        raise


@router.post("/api/videos/{video_id}/agent/runs/{run_id}/{action}")
async def kairos_run(video_id: str, run_id: str, action: str, user: str = Depends(require_user)):
    _video(video_id, user)
    actions = {"apply": video_agent.apply, "discard": video_agent.discard, "undo": video_agent.undo}
    from core import host_features
    if host_features.enabled("studio_cancel"):
        actions["cancel"] = video_agent.cancel      # 2.4.0 audit gaps: stop a run that has not finished
    if action not in actions:
        raise HTTPException(404, "Choose apply, discard or undo.")
    return _call_states(actions[action], video_id, run_id)


# -- 2.4.0 Studio E: test frames of one shot, before/after of a pending change (core/video_compare.py, studio_compare) --

def _compare_on():
    from core import host_features
    if not host_features.enabled("studio_compare"):
        raise HTTPException(404, "Not available on this Kairos.")


def _pictures(frames):
    import base64
    return [base64.b64encode(f).decode() if f is not None else None for f in frames]


async def _acall(coro):
    try:
        return await coro
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'")) from None
    except (ValueError, PermissionError) as error:
        raise HTTPException(422, str(error)) from None
    except RuntimeError as error:   # no render worker: the desktop app is not running
        raise HTTPException(503, str(error)) from None


@router.get("/api/videos/{video_id}/shots/{beat_id}/frames")
async def shot_test_frames(video_id: str, beat_id: str, aspect: str = "16:9", user: str = Depends(require_user)):
    """Three frames of one shot of the saved version (start, middle, end), to look at before rendering anything."""
    from core import video_compare
    _compare_on()
    _video(video_id, user)
    result = await _acall(video_compare.shot_frames(video_id, aspect, beat_id))
    return {**result, "frames": _pictures(result["frames"])}


@router.get("/api/videos/{video_id}/agent/runs/{run_id}/compare")
async def compare_run(video_id: str, run_id: str, aspect: str = "16:9", user: str = Depends(require_user)):
    """The saved version beside a pending change, each changed shot at its own middle in both. Saves nothing."""
    from core import video_compare
    _compare_on()
    _video(video_id, user)
    result = await _acall(video_compare.compare(video_id, run_id, aspect))
    for pair in result["pairs"]:
        pair["before_frame"], pair["after_frame"] = _pictures([pair["before_frame"], pair["after_frame"]])
    return result


@router.get("/api/videos/{video_id}/sync")
async def sync_state(video_id: str, seen: Optional[int] = None, user: str = Depends(require_user)):
    """For a phone or a remote desktop: this project's revision on its host, whether `seen` is behind, the renders
    running here (with their mode) and the host's name (core/video_sync.py, studio_sync)."""
    from core import host_features, video_sync
    if not host_features.enabled("studio_sync"):
        raise HTTPException(404, "Not available on this Kairos.")
    _video(video_id, user)
    return _call(video_sync.state, video_id, seen)


def _studio(feature):
    from core import host_features
    if not host_features.enabled(feature):
        raise HTTPException(404, "Not available on this Kairos.")


@router.get("/api/videos/{video_id}/clock")
async def video_clock_state(video_id: str, user: str = Depends(require_user)):
    """One clock for the cursor, the shot list, the inspector and the render, and the sound mix's own key
    (core/video_clock.py, studio_clock)."""
    from core import video_clock
    _studio("studio_clock")
    project = _video(video_id, user)
    return {**_call(video_clock.clock, project), "mix_key": _call(video_clock.mix_key, project)}


@router.get("/api/studio/jobs")
async def studio_job_drawer(project_id: Optional[str] = None, user: str = Depends(require_user)):
    """The job drawer: this account's Studio jobs, live and waiting first (core/studio_jobs.py, studio_jobs)."""
    from core import studio_jobs
    _studio("studio_jobs")
    waits, asks = [], []
    if project_id:
        _video(project_id, user)
        from core import video_filmed
        if video_filmed.on():
            waits, asks = video_filmed.unanswered(project_id, user), video_filmed.asked(project_id, user)
    return {"jobs": studio_jobs.drawer(project_id), **({"unanswered": waits} if waits else {}), **({"asks": asks} if asks else {})}


class FilmAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")
    went: Optional[StrictBool]        # did it go through, as the person saw it in their own account; null takes the answer back


@router.post("/api/videos/{video_id}/filmed/{beat_id}/answer")
async def film_answer(video_id: str, beat_id: str, body: FilmAnswer, user: str = Depends(require_user)):
    """"It went through" or "It didn't go through", of a filmed shot that got no answer and that Retry did not find; null is Undo
    (core/video_filmed.py). Nothing is sent."""
    from core import video_filmed
    _studio("studio_filmed_shots")
    _video(video_id, user)
    try:
        video_filmed.answer(video_id, beat_id, user, body.went)
    except PermissionError as error:
        raise HTTPException(403, str(error)) from None
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'")) from None
    except ValueError as error:
        raise HTTPException(409, str(error)) from None
    return {"unanswered": video_filmed.unanswered(video_id, user)}


@router.get("/api/studio/jobs/{job_id}")
async def studio_job(job_id: str, user: str = Depends(require_user)):
    from core import studio_jobs
    _studio("studio_jobs")
    job = studio_jobs.get(job_id)
    if job is None:
        raise HTTPException(404, "No such job.")
    return job


@router.post("/api/studio/jobs/{job_id}/retry")
async def studio_job_retry(job_id: str, user: str = Depends(require_user)):
    """Do a failed, cancelled or interrupted job again: a render of the video as it is now, or a creation's plan. The new
    job is running when this answers; pressing twice answers with the same one."""
    from core import studio_job_bridge, studio_jobs
    _studio("studio_jobs")
    old = studio_jobs.get(job_id)
    if old is None:
        raise HTTPException(404, "No such job.")
    running = studio_job_bridge.again(job_id)
    if running:
        return running
    try:
        if old["kind"] == "create":
            return await studio_job_bridge.retry_create(user, old)
        if old["kind"] == "draw":
            from core import video_author
            _video(old["project_id"], user)
            return video_author.again(old)
        if old["kind"] == "film":           # what is paid for is brought in; anything new is asked again, with its price
            from core import video_filmed
            project = _video(old["project_id"], user)
            return video_filmed.again(old, {"user": user, "is_admin": auth_manager.is_admin(user)}, video_filmed.surface_of(project, user))
        project = _video(old["project_id"], user)
        job = studio_jobs.retry(job_id, expected_revision=project.get("version"))
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'\"")) from None
    except ValueError as error:
        raise HTTPException(409, str(error)) from None
    started = _run_render(job, project["id"], old["aspect"], old["mode"])
    return {**job, "render_job_id": started["id"]}


@router.get("/api/style-references/{reference_id}/traits")
async def style_reference_traits(reference_id: str, user: str = Depends(require_user)):
    """A reference's traits, each with what it is based on (core/style_traits.py, studio_style_traits)."""
    from core import style_reference, style_traits
    _studio("studio_style_traits")
    try:
        found = style_reference.get(reference_id)
    except LookupError:
        raise HTTPException(404, "No such reference report in this account.") from None
    return {"id": reference_id, "traits": style_traits.traits(found)}


class TraitChoice(BaseModel):
    on: dict[str, bool] = {}
    locks: dict[str, dict] = {}


@router.post("/api/style-references/{reference_id}/select")
async def style_reference_select(reference_id: str, body: TraitChoice, user: str = Depends(require_user)):
    """The pack fields for the traits switched on, the person's locks over them, and those traits' limits."""
    from core import style_reference, style_traits
    _studio("studio_style_traits")
    try:
        found = style_reference.get(reference_id)
    except LookupError:
        raise HTTPException(404, "No such reference report in this account.") from None
    return style_traits.select(found, body.on, body.locks)


@router.get("/api/style-references/{reference_id}/compare")
async def style_reference_compare(reference_id: str, pack_id: str, version: int, user: str = Depends(require_user)):
    """A style version's sample beside its reference at matched relative times, with what was measured on those frames and
    each uncertain score labelled (core/style_compare.py, studio_references). The frames are temporary."""
    from core import style_compare, style_reference, studio_references
    _studio("studio_references")
    try:
        source = studio_references.source_path_for_report(style_reference.get(reference_id)["id"])
        return await asyncio.to_thread(style_compare.compare, reference_id, pack_id, version, source)
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'\"")) from None
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    except RuntimeError as error:
        raise HTTPException(503, str(error)) from None


@router.get("/api/style-references/{reference_id}/compare/frames/{token}/{name}")
async def style_reference_compare_frame(reference_id: str, token: str, name: str, user: str = Depends(require_user)):
    from core import style_compare
    _studio("studio_references")
    try:
        path = style_compare.frame_path(token, name)
    except LookupError:
        raise HTTPException(404, "That frame has expired.") from None
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@router.post("/api/videos/{video_id}/narrate")
async def narrate(video_id: str, user: str = Depends(require_user)):
    """Speak the lines not spoken yet and, with a word caption style, find each line's word times (core/video_align.py)."""
    from core import video_narration
    _video(video_id, user)
    try:
        return await asyncio.to_thread(video_narration.prepare, video_id)
    except video_narration.NarrationUnavailable as error:
        raise HTTPException(503, str(error)) from None
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'")) from None


@router.post("/api/videos/{video_id}/render")
async def render_video(video_id: str, body: RenderBody, user: str = Depends(require_user)):
    project = _video(video_id, user)
    if body.format != "mp4":
        if body.mode != "master":
            raise HTTPException(422, "mode: other formats are made from the master; a workprint is an MP4.")
        return _call(video_export.start, video_id, body.aspect, body.format, body.start, body.end)
    from core import studio_job_bridge
    if not studio_job_bridge.on():
        return _call(video_render.start, video_id, body.aspect, None, body.mode)
    # studio_jobs: the job is acknowledged before the work starts, follows the render's states, and its id is in the answer.
    job = await asyncio.to_thread(studio_job_bridge.begin_render, project, body.mode, body.aspect)
    return {**_run_render(job, video_id, body.aspect, body.mode), "studio_job_id": job["id"]}


def _run_render(job, video_id, aspect, mode):
    """Start the render an acknowledged job stands for, and tie the two: the job follows it, and Cancel stops it."""
    from core import studio_job_bridge, studio_jobs
    if (studio_jobs.get(job["id"]) or {}).get("state") == "cancelled":
        raise HTTPException(409, "That render was cancelled before it started.")
    try:
        started = _call(video_render.start, video_id, aspect, None, mode)
    except HTTPException as error:
        studio_job_bridge._fail(job["id"], error.detail, "validation" if error.status_code in (400, 404, 409, 422) else "render")
        raise
    except Exception as error:      # no FFmpeg, no desktop renderer: the job ends failed, never left queued
        studio_job_bridge._fail(job["id"], error, "render")
        raise
    studio_job_bridge.follow_render(job["id"], started["id"], video_render.status, stop=video_render.cancel)
    return started


def _job(job_id, user):
    state = _call(video_render.status, job_id)
    _video(state["video_id"], user)
    return {k: v for k, v in state.items() if k != "path"}


@router.get("/api/video-jobs/{job_id}")
async def get_job(job_id: str, user: str = Depends(require_user)):
    return _job(job_id, user)


@router.post("/api/video-jobs/{job_id}/cancel")
async def cancel_job(job_id: str, user: str = Depends(require_user)):
    _job(job_id, user)
    _call(video_render.cancel, job_id)
    return _job(job_id, user)


@router.get("/api/videos/{video_id}/renders/{file}")
async def download(video_id: str, file: str, user: str = Depends(require_user)):
    _video(video_id, user)
    path = _render_file(video_id, file)
    from core import host_features
    if host_features.enabled("studio_file_cuts"):       # saved under the video's name and its cut, as the Delivery check says
        from core import video_cuts
        return FileResponse(path, filename=video_cuts.name_for(video_id, file))
    return FileResponse(path, filename=file)


RENDER_FILE = re.compile(r"(?:(?:16-9|9-16|1-1)-v[1-9][0-9]*\.(?:mp4|webm|mov|gif|chapters\.txt)|(?:16-9|9-16|1-1)-w[1-9][0-9]*\.mp4|(?:sheet|thumb)-(?:16-9|9-16|1-1)\.png|soundtrack\.wav)")


def _render_file(video_id, file):
    if not RENDER_FILE.fullmatch(file):
        raise HTTPException(404, "Render not found")
    path = video_store._folder(video_id) / "renders" / file
    if not path.is_file():
        raise HTTPException(404, "Render not found")
    return path


# -- delivery checks (core/video_delivery.py): a finished file's report, its sheets and stills, and a frame at a time ---

@router.get("/api/videos/{video_id}/renders/{file}/delivery")
async def delivery_report(video_id: str, file: str, user: str = Depends(require_user)):
    """What was checked on this finished file, what failed, and where its contact sheets and stills are."""
    _video(video_id, user)
    path = _render_file(video_id, file)
    report = video_delivery.public(video_delivery.load(path), video_id)
    if not report:
        raise HTTPException(404, "This render has no delivery report.")
    from core import host_features
    if host_features.enabled("studio_delivery_status"):      # one label a person reads first, and why
        status = await asyncio.to_thread(video_delivery.status_label, report, video_id, path)
        report = {**report, "status_label": status["label"], "status_reasons": status["reasons"]}
    return report


@router.post("/api/videos/{video_id}/renders/{file}/check")
async def check_render_file(video_id: str, file: str, user: str = Depends(require_user)):
    """Check this file: runs the delivery checks on a render that is already on disk (one made before Kairos checked
    finished files) and stores its report, so it can be posted or is shown with its problems."""
    project = _video(video_id, user)
    path = _render_file(video_id, file)
    if path.suffix not in (".mp4", ".webm", ".mov", ".gif"):
        raise HTTPException(404, "Render not found")
    if any(j.get("file") == file and j.get("status") not in ("ready", "paused") and not str(j.get("status", "")).startswith("failed")
           for j in video_render.jobs_for(video_id)):
        raise HTTPException(409, "This file is still being made. Check it when the render is done.")
    try:
        report = await asyncio.to_thread(video_delivery.check_existing, path, project)
    except Exception as error:
        raise HTTPException(409, f"The checks could not run on this file ({video_delivery.why(error, path)}).") from None
    return video_delivery.public(report, video_id)


@router.get("/api/videos/{video_id}/renders/{file}/delivery/{name}")
async def delivery_picture(video_id: str, file: str, name: str, user: str = Depends(require_user)):
    _video(video_id, user)
    return FileResponse(_call(video_delivery.picture, _render_file(video_id, file), name),
                        headers={"Cache-Control": "private, max-age=3600"})


@router.get("/api/videos/{video_id}/renders/{file}/frame")
async def render_frame(video_id: str, file: str, t: float = 0, user: str = Depends(require_user)):
    """The frame a finished MP4 shows at `t` seconds: Studio compares a workprint and a master at the same time."""
    _video(video_id, user)
    path = _render_file(video_id, file)
    if path.suffix != ".mp4" or not 0 <= t <= 1200:
        raise HTTPException(404, "Render not found")
    try:
        raw = await asyncio.to_thread(video_delivery.frame_at, path, t)
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'")) from None
    return Response(raw, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"})


# -- Studio's shot list (core/video_shots.py, S7): each shot's own video, the preview's sound, the render route --------

class ShotBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    aspect: str = "16:9"


@router.get("/api/videos/{video_id}/shots")
async def shot_videos(video_id: str, aspect: str = "16:9", user: str = Depends(require_user)):
    """Each shot's own short workprint for one aspect, and whether it still shows the saved version of that shot."""
    _video(video_id, user)
    return {"aspect": aspect, "shots": await asyncio.to_thread(_call, video_shots.segments, video_id, aspect)}


@router.post("/api/videos/{video_id}/shots/{beat_id}/render")
async def render_shot(video_id: str, beat_id: str, body: ShotBody, user: str = Depends(require_user)):
    """Draw one shot again as a short workprint with its stretch of the soundtrack (polled at /api/video-jobs/<id>)."""
    _video(video_id, user)
    return _call(video_shots.start_segment, video_id, body.aspect, beat_id)


@router.get("/api/videos/{video_id}/shots/{name}")
async def shot_video(video_id: str, name: str, user: str = Depends(require_user)):
    _video(video_id, user)
    return FileResponse(_call(video_shots.segment_file, video_id, name), media_type="video/mp4", headers={"Cache-Control": "private, no-cache"})


@router.get("/api/videos/{video_id}/preview-sound")
async def preview_sound(video_id: str, solo: bool = False, user: str = Depends(require_user)):
    """The saved version's real soundtrack for the editor's preview (lines not spoken yet are silent and listed).
    `solo`: with a sound clip soloed (studio_audio_edit), only the soloed clips are heard."""
    _video(video_id, user)
    return await asyncio.to_thread(_call, video_shots.preview_sound, video_id, solo)


@router.get("/api/videos/{video_id}/preview-sound/{name}")
async def preview_sound_file(video_id: str, name: str, user: str = Depends(require_user)):
    _video(video_id, user)
    path = _call(video_shots.preview_sound_file, video_id, name)
    return FileResponse(path, media_type="audio/mp4" if path.suffix == ".m4a" else "audio/wav", headers={"Cache-Control": "private, max-age=86400"})


@router.get("/api/videos/{video_id}/render-route")
async def render_route(video_id: str, aspect: Optional[str] = None, user: str = Depends(require_user)):
    """Which route a workprint and a master take on this computer: size, what draws the 3D shots, the encoder."""
    project = _video(video_id, user)
    return await asyncio.to_thread(video_shots.render_route, project, aspect)


@router.get("/api/videos/{video_id}/history")
async def history(video_id: str, user: str = Depends(require_user)):
    _video(video_id, user)
    notes = video_lookfix.version_notes(video_id)     # each look-and-fix pass's version says what it found and fixed
    return [{**p, "lookfix": notes[p["version"]]} if p.get("version") in notes else p for p in video_store.history(video_id)]


@router.get("/api/videos/{video_id}/agent/switch")
async def agent_switch(video_id: str, endpoint_id: Optional[str] = Query(None, max_length=120),
                       model_id: Optional[str] = Query(None, max_length=120, pattern=r"^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]*$"),
                       user: str = Depends(require_user)):
    """What a switch to this model sends and never sends, and that no other model's resume token is reused (core/studio_switch.py)."""
    from core import studio_switch
    _studio("studio_switch")
    _video(video_id, user)
    return _call_states(studio_switch.preview, video_id, endpoint_id, model_id)


@router.get("/api/videos/{video_id}/evidence")
async def video_evidence_list(video_id: str, user: str = Depends(require_user)):
    """One evidence record per Look and fix run, each saying whether it still certifies the file on disk (core/video_evidence.py)."""
    from core import video_evidence
    _studio("studio_evidence")
    _video(video_id, user)
    return _call_states(video_evidence.listing, video_id)


@router.post("/api/studio/jobs/{job_id}/cancel")
async def studio_job_cancel(job_id: str, user: str = Depends(require_user)):
    """Stop a job that has not ended; it records cancelled and a late result is never applied (core/studio_jobs.py)."""
    from core import studio_jobs
    _studio("studio_jobs")
    _studio("studio_cancel")
    job = studio_jobs.get(job_id)
    if job is None:
        raise HTTPException(404, "No such job.")
    try:
        video_store.get(job["project_id"])
        known = True
    except (LookupError, ValueError):
        known = False                                 # its video is gone: the account's own job can still be stopped
    if known:
        _video(job["project_id"], user)               # a job of a video this person cannot see is not theirs to stop
    return _call_states(studio_jobs.cancel, job_id)


# -- the look-and-fix loop (Studio Film and Video Upgrade, S6; core/video_lookfix.py) ---------------------------------------

class LookFixBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    aspect: str = "16:9"
    endpoint_id: Optional[str] = Field(None, max_length=80)
    # 2.4.0 audit gaps (studio_binding): the shared binding {endpoint_id, model_id, effort} and the estimate this start quotes.
    binding: Optional[dict[str, Any]] = None
    model_id: Optional[str] = Field(None, max_length=120)
    effort: Optional[str] = Field(None, max_length=16)
    estimate_id: Optional[str] = Field(None, max_length=40)


def _binding(binding=None, endpoint_id=None, model_id=None, effort=None, need="text"):
    """One binding for a Studio operation, the same way everywhere (core/studio_binding.py). With studio_binding off only
    the connection is read, as before. Returns (endpoint_id, model_id, effort); ValueError, LookupError as _call maps them."""
    from core import studio_binding
    if not studio_binding.enabled():
        if binding or model_id or effort:
            raise HTTPException(404, "Not available on this Kairos.")
        return endpoint_id, None, None
    chosen = studio_binding.normalize(binding, endpoint_id=endpoint_id, model_id=model_id, effort=effort)
    studio_binding.resolve(chosen, need)
    return ((chosen or {}).get("endpoint_id"), (chosen or {}).get("model_id"), (chosen or {}).get("effort"))


def _lookfix_public(run):
    return {k: run.get(k) for k in ("id", "aspect", "status", "started", "ended", "vision", "route", "stopped", "summary",
                                    "start_version", "end_version", "final_workprint")} | {"passes": [
        {k: p.get(k) for k in ("n", "closing", "reviewed_version", "version_after", "workprint", "rendered", "reused", "delivered",
                               "looked", "findings", "changes", "error")} for p in run.get("passes") or []]}


@router.get("/api/videos/{video_id}/lookfix")
async def lookfix_state(video_id: str, aspect: Optional[str] = None, endpoint_id: Optional[str] = None,
                        model_id: Optional[str] = Query(None, max_length=120), effort: Optional[str] = Query(None, max_length=16),
                        user: str = Depends(require_user)):
    """The estimate before a run (looks, pictures, tokens, price where known, render time) and the latest runs."""
    project = _video(video_id, user)
    aspect = aspect if aspect in project["aspects"] else project["aspects"][0]
    runs = video_lookfix.load(video_id)["runs"][-5:][::-1]
    endpoint_id, model_id, effort = _call_states(_binding, None, endpoint_id, model_id, effort)
    return {"estimate": _call_states(video_lookfix.estimate, video_id, aspect, endpoint_id, model_id, effort),
            "runs": [_lookfix_public(r) for r in runs]}


@router.post("/api/videos/{video_id}/lookfix")
async def lookfix_start(video_id: str, body: LookFixBody, user: str = Depends(require_user)):
    _video(video_id, user)
    endpoint_id, model_id, effort = _call_states(_binding, body.binding, body.endpoint_id, body.model_id, body.effort)
    from core import studio_binding
    if body.estimate_id is not None and not studio_binding.enabled():
        raise HTTPException(404, "Not available on this Kairos.")
    return _call_states(video_lookfix.start, video_id, body.aspect, endpoint_id, None, video_lookfix.MAX_PASSES, model_id, effort, body.estimate_id)


@router.get("/api/videos/{video_id}/lookfix/{run_id}.md")
async def lookfix_page(video_id: str, run_id: str, user: str = Depends(require_user)):
    project = _video(video_id, user)
    run = next((r for r in video_lookfix.load(video_id)["runs"] if r.get("id") == run_id), None)
    if run is None:
        raise HTTPException(404, "No such look-and-fix run.")
    return Response(video_lookfix.markdown(run, project.get("title")), media_type="text/markdown; charset=utf-8")


@router.post("/api/videos/{video_id}/restore/{version}")
async def restore(video_id: str, version: int, user: str = Depends(require_user)):
    _video(video_id, user)
    return _call(video_store.restore, video_id, version)


# -- long videos (Video Styles unit 4): the person's plan approval, stored renders, parts on disk ------------------------

class PlanDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: str = Field("", max_length=500)
    # The plan the person read: GET /plan's current_hash (2.4.0, R3).
    expected_hash: Optional[str] = Field(None, min_length=1, max_length=64)


REFRESH_NEEDED = "Read the current shot plan, then decide again: this decision did not say which plan it was for."


def _refresh(video_id, message):
    """A decision that did not name the current plan: a 409 whose `detail` is plain text (an older client shows it as it
    always showed one) and which also carries the plan's current hash and `action: "refresh_plan"`, so a newer client
    reads the plan again and asks the person once more. Nothing was recorded."""
    return JSONResponse(status_code=409, content={"detail": message, "action": "refresh_plan", "current_hash": _plan_hash_now(video_id)})


def _plan_hash_now(video_id):
    try:
        project = video_store.get(video_id)
        return video_plan.plan_hash(project) if video_store.chaptered(project) else None
    except LookupError:
        return None


def _decide_plan(video_id, approve, user, reason, body):
    """A person's plan decision on the plan they read. A client that sends no hash decides on the plan as it is now only
    while plan_approval_hash is off; on (the default) it is told to read the plan again. A plan changed since is refused
    the same way, and neither writes anything, so the last valid record stays."""
    from core import host_features
    seen = body.expected_hash if body else None
    if seen is None and host_features.enabled("plan_approval_hash"):
        return _refresh(video_id, REFRESH_NEEDED)

    def run():
        try:
            return video_plan.decide(video_id, approve, user, reason, seen_hash=seen)
        except video_plan.PlanChanged as error:
            return error
    result = _call(run)
    if isinstance(result, video_plan.PlanChanged):
        return _refresh(video_id, str(result))
    return _plan_evidence(result)


@router.get("/api/videos/{video_id}/plan")
async def get_plan(video_id: str, user: str = Depends(require_user)):
    project = _video(video_id, user)
    chaptered = video_store.chaptered(project)
    return {"chaptered": chaptered, **video_plan.state(project),
            "current": video_plan.plan_text(project) if chaptered else "",
            "current_hash": video_plan.plan_hash(project) if chaptered else None}


@router.post("/api/videos/{video_id}/plan/approve")
async def approve_plan(video_id: str, body: Optional[PlanDecision] = None, user: str = Depends(require_user)):
    """The person approves the long video's shot plan: the one they read when they name its hash, else as it is now.
    No model tool reaches this."""
    _video(video_id, user)
    return _decide_plan(video_id, True, user, "", body)


@router.post("/api/videos/{video_id}/plan/reject")
async def reject_plan(video_id: str, body: PlanDecision = PlanDecision(), user: str = Depends(require_user)):
    _video(video_id, user)
    return _decide_plan(video_id, False, user, body.reason, body)


def _plan_evidence(data):
    """A team post's plan decision is kept with the post's appeal evidence."""
    if data.get("post_id"):
        try:
            from services.content_studio import studio
            studio.add_evidence(data["post_id"], "plan_approval", {k: data.get(k) for k in (
                "status", "decided_by", "decided_at", "reason", "hash", "seconds", "chapters", "text")})
        except Exception:
            pass
    return data


@router.get("/api/videos/{video_id}/long-renders")
async def long_renders(video_id: str, user: str = Depends(require_user)):
    """Each aspect's long render as stored (a stopped one shows Resume after a restart) and the disk the renders take."""
    _video(video_id, user)
    return {"renders": video_longform.describe(video_id), "disk": video_longform.disk(video_id)}


@router.post("/api/videos/{video_id}/parts/clean")
async def clean_parts(video_id: str, user: str = Depends(require_user)):
    """Remove the saved chapter parts; a stopped long render then starts again from its first chapter."""
    _video(video_id, user)
    freed = _call(video_longform.clean, video_id)
    return {"freed": freed, "disk": video_longform.disk(video_id)}


# -- gaps-studio render builder ---------------------------------------------------------------------------------------

class ShortSoundAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip: str = Field(min_length=1, max_length=48)
    choice: Literal["replace", "shorten", "silence", "loop"]
    replacement: Optional[str] = Field(None, max_length=120)
    until: Optional[float] = Field(None, ge=0, le=1200)
    base_version: Optional[int] = None


def _sound_seconds(video_id, name):
    seconds = video_store._audio_lookup(video_id)(name)
    if seconds is None:
        raise HTTPException(404, "This video holds no such sound.")
    return seconds


@router.get("/api/videos/{video_id}/audio-edit")
async def audio_edit_state(video_id: str, snap: Optional[float] = None, clip: Optional[str] = None, until: Optional[float] = None,
                           user: str = Depends(require_user)):
    """The sound clips as the editor draws them (source samples, fades, links), repeats nobody chose, the nearest word or
    cut to `snap` seconds, and for `clip` whether its sound runs short of the film (studio_audio_edit)."""
    from core import studio_audio_edit, video_tracks
    _studio("studio_audio_edit")
    project = _video(video_id, user)
    out = {"clips": studio_audio_edit.view(project), "repeats": studio_audio_edit.repeats(project),
           "solo": studio_audio_edit.has_solo(project)}
    if snap is not None:
        out["snap"] = studio_audio_edit.snap(project, snap)
    if clip:
        found = _call(video_tracks.find_clip, project, clip)[1]
        out["short"] = studio_audio_edit.short_source(project, found, _sound_seconds(video_id, found["audio"]), until)
    return out


@router.post("/api/videos/{video_id}/audio-edit/short")
async def audio_edit_short(video_id: str, body: ShortSoundAnswer, user: str = Depends(require_user)):
    """The person's answer for a sound that runs short: replace, shorten, silence or loop. Nothing repeats unless the
    answer is loop. Saved as one new version."""
    from core import studio_audio_edit, video_tools, video_tracks
    _studio("studio_audio_edit")
    project = _video(video_id, user)
    if body.base_version is not None and body.base_version != project["version"]:
        raise HTTPException(409, f"This video changed since you opened it (it is now version {project['version']}). Look again, then answer.")
    clip = _call(video_tracks.find_clip, project, body.clip)[1]
    ops = _call(studio_audio_edit.resolve_short, project, body.clip, body.choice, source_seconds=_sound_seconds(video_id, clip["audio"]),
                replacement=body.replacement, replacement_seconds=_sound_seconds(video_id, body.replacement) if body.replacement else None,
                want_until=body.until)
    draft = _call(video_tools.edit, project, ops)
    saved = _call(video_store.save, video_id, draft)
    return {"version": saved["version"], "ops": ops}


@router.get("/api/videos/{video_id}/camera-checks")
async def camera_checks(video_id: str, aspect: Optional[str] = None, user: str = Depends(require_user)):
    """The camera's continuity at every join and a 9:16 composition per shot, from the numbers (and the layout samples the
    latest workprint measured, when there are some). Offline: nothing is rendered (core/studio_camera.py)."""
    from core import studio_camera
    _studio("studio_camera_checks")
    project = _video(video_id, user)
    use = aspect if aspect in video_store.ASPECTS else project["aspects"][0]
    layouts = await asyncio.to_thread(studio_camera.saved_layouts, video_id, use)
    return {"joins": _call(studio_camera.join_checks, project, use, layouts), "portrait": _call(studio_camera.portrait_plan, project, layouts, use)}


@router.get("/api/videos/{video_id}/render-plan")
async def render_plan(video_id: str, aspect: Optional[str] = None, user: str = Depends(require_user)):
    """Which shots and which soundtrack a workprint would reuse and which it would make again, and what a running job holds
    (core/video_shotcache.py cache_report, studio_cache_keys)."""
    _studio("studio_cache_keys")
    project = _video(video_id, user)
    use = aspect if aspect in project["aspects"] else project["aspects"][0]
    from core import video_shotcache
    return await asyncio.to_thread(_call, video_shotcache.cache_report, project, use)


def _reviewer_inputs(video_id, file, user):
    from core import studio_camera
    _studio("studio_reviewer_packet")
    project = _video(video_id, user)
    path = _render_file(video_id, file)
    report = video_delivery.load(path)
    if not report:
        raise HTTPException(404, "This render has no delivery report.")
    aspect = file.split("-v")[0].split("-w")[0].replace("-", ":") if re.match(r"^(16-9|9-16|1-1)-", file) else project["aspects"][0]
    return project, path, report, studio_camera.saved_layouts(video_id, aspect)


@router.get("/api/videos/{video_id}/renders/{file}/reviewer-packet")
async def reviewer_packet(video_id: str, file: str, page: int = 1, user: str = Depends(require_user)):
    """What a reviewing model would be shown of this finished file, one page at a time: the contact sheets (never more than
    eight a page), the motion loops planned, the seconds covered and left out, and that not every frame was inspected."""
    from core import studio_reviewer
    project, path, report, layouts = _reviewer_inputs(video_id, file, user)
    packet = await asyncio.to_thread(studio_reviewer.plan, project, report, layouts, page)
    made = studio_reviewer.loops_folder(path)
    for item in packet["loops"]:
        if (made / item["name"]).is_file():
            item["status"] = "made"
    return studio_reviewer.public(packet, video_id, file)


@router.post("/api/videos/{video_id}/renders/{file}/reviewer-packet/loops")
async def reviewer_packet_loops(video_id: str, file: str, page: int = 1, user: str = Depends(require_user)):
    """Cut this page's motion loops from the finished file (FFmpeg). A loop that cannot be cut stays planned, with the reason."""
    from core import studio_reviewer
    project, path, report, layouts = _reviewer_inputs(video_id, file, user)
    packet = await asyncio.to_thread(studio_reviewer.plan, project, report, layouts, page)
    return studio_reviewer.public(await asyncio.to_thread(studio_reviewer.make_loops, path, packet), video_id, file)


@router.get("/api/videos/{video_id}/renders/{file}/reviewer-packet/loops/{name}")
async def reviewer_packet_loop(video_id: str, file: str, name: str, user: str = Depends(require_user)):
    from core import studio_reviewer
    _studio("studio_reviewer_packet")
    _video(video_id, user)
    try:
        return FileResponse(studio_reviewer.loop_path(_render_file(video_id, file), name), media_type="video/mp4")
    except LookupError:
        raise HTTPException(404, "No such loop.") from None
