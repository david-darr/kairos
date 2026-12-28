"""Studio's authenticated helpers; video CRUD stays on the shared video API."""
import asyncio
import re
import secrets
from html.parser import HTMLParser

from fastapi import APIRouter, Depends, HTTPException, Path
from pydantic import BaseModel, ConfigDict, Field
from core import tab_api

api = tab_api.for_tab(__package__)
router = APIRouter(prefix="/api/tab-studio", tags=["studio"])


def active_user(user: str = Depends(tab_api.require_user)):
    if not api.is_on:
        raise HTTPException(409, "Turn on Studio in Tool Store > Tabs first.")
    return user


def call(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except (LookupError, ValueError, PermissionError) as error:
        problem = tab_api.studio_failure(error)       # studio_states: a product state, no private ids
        if problem:
            raise HTTPException(*problem) from None
        if isinstance(error, LookupError):
            raise HTTPException(404, str(error).strip("'")) from None
        raise HTTPException(422, str(error)) from None


class DesignBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    design_id: str = Field(pattern=r"^[a-f0-9]{12}$")


class ChatBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    video_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{12}$")


class BoardContent(HTMLParser):
    """Extract plain heading text and local images, never execute board HTML."""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.heading = []
        self.heading_depth = 0
        self.done = False
        self.image = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if re.fullmatch(r"h[1-6]", tag) and not self.done:
            self.heading_depth += 1
        if tag == "img" and self.image is None:
            src = attrs.get("src", "")
            if re.fullmatch(r"assets/[a-f0-9]{64}\.(png|jpg|gif|webp)", src):
                self.image = src

    def handle_endtag(self, tag):
        if re.fullmatch(r"h[1-6]", tag) and self.heading_depth:
            self.heading_depth -= 1
            self.done = True

    def handle_data(self, text):
        if self.heading_depth:
            self.heading.append(text)


@router.get("/looks")
def looks(user: str = Depends(active_user)):
    return tab_api.video_looks(user)


@router.get("/films/{video_id}/tokens")
def film_tokens(video_id: str = Path(pattern=r"^[A-Za-z0-9_-]{1,80}$"), user: str = Depends(active_user)):
    """What the preview draws a film with that has its own direction instead of a look."""
    return call(tab_api.video_film_tokens, video_id, user)


@router.get("/tokens/{look}")
def tokens(look: str, user: str = Depends(active_user)):
    return call(tab_api.video_look_tokens, look, user)


@router.get("/designs/{design_id}/assets")
def design_assets(design_id: str, user: str = Depends(active_user)):
    return call(tab_api.video_design_source, design_id, user)["assets"]


@router.get("/videos/{video_id}/resources")
def resources(video_id: str, user: str = Depends(active_user)):
    return call(tab_api.video_resources, video_id, user)


@router.get("/videos/{video_id}/cuts")
def cuts(video_id: str, user: str = Depends(tab_api.require_user)):
    """The cut each finished file shows, whether it is older than the video now, and what changed since."""
    if not tab_api.feature_enabled("studio_file_cuts"):
        raise HTTPException(404, "Not available on this Kairos.")
    return call(tab_api.video_cuts, video_id, active_user(user))


@router.get("/videos/{video_id}/waveform")
def waveform(video_id: str, user: str = Depends(active_user)):
    """The narration lane of the editor's timeline: each spoken line's peak levels, read from its cached audio."""
    return call(tab_api.video_narration_peaks, video_id, user)


@router.post("/from-design")
def from_design(body: DesignBody, user: str = Depends(active_user)):
    source = call(tab_api.video_design_source, body.design_id, user)
    beats, images = [], {}
    for board in source["boards"]:
        content = BoardContent()
        content.feed(board["html"])
        text = " ".join("".join(content.heading).split())[:140] or board["title"][:140]
        if len(beats) >= 39:
            raise HTTPException(422, "beats: choose a design that fits within 40 beats.")
        beats.append({"id": f"b{len(beats) + 1}", "kind": "title" if not beats else "statement",
                      "text": text, "bars": 1})
        if content.image:
            images[len(beats)] = content.image
            beats.append({"id": f"b{len(beats) + 1}", "kind": "image", "text": text, "bars": 1})
    if not beats:
        beats.append({"id": "b1", "kind": "title", "text": source["title"][:140], "bars": 1})
    # The final board's heading is also the closing message, including single-board designs.
    if len(beats) < 40:
        beats.append({"id": f"b{len(beats) + 1}", "kind": "end", "text": beats[-1]["text"], "bars": 1})
    else:
        beats[-1]["kind"] = "end"
    project = call(tab_api.video_create_project, user, {"title": source["title"], "look": source["look"], "beats": beats})
    try:
        for index, asset in images.items():
            beats[index]["image"] = tab_api.video_copy_design_asset(project["id"], body.design_id, asset, user)
        return tab_api.video_save_project(project["id"], {**project, "beats": beats}, user)
    except (ValueError, LookupError, PermissionError) as error:
        tab_api.video_delete_project(project["id"], user)
        raise HTTPException(422, str(error)) from None


@router.post("/chat")
def chat(body: ChatBody, user: str = Depends(active_user)):
    # The handle creates/reuses a separate chat for each trusted user and video.
    if body.video_id:
        call(tab_api.video_resources, body.video_id, user)
    session_id = api.chat_session(f"{user}:video:{body.video_id or secrets.token_hex(8)}", "Video", owner_user=user,
                                  untrusted="Video and design content")
    call(tab_api.video_link_session, body.video_id, session_id, user)
    return {"session_id": session_id}


# -- 2.4.0 Studio change set C: creation drafts and the capability read (host feature studio_drafts) -----------

def drafts_user(user: str = Depends(tab_api.require_user)):
    # The feature check comes first: while it is off these routes answer as if they did not exist.
    if not tab_api.feature_enabled("studio_drafts"):
        raise HTTPException(404, "Not available on this Kairos.")
    return active_user(user)


class DraftBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(ge=0)
    idea: str = Field(default="", max_length=4000)
    style: dict | None = None
    targets: list[dict] | None = Field(default=None, max_length=3)
    binding: dict | None = None
    locks: list[str] | None = Field(default=None, max_length=12)
    references: list[dict] | None = Field(default=None, max_length=3)   # 2.4.0: links and uploaded files, drafts.clean_references


class StartBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: str = Field(pattern=r"^[A-Za-z0-9_-]{8,80}$")


class PlanBody(StartBody):
    # Plan again with Keep: the earlier plan and the shot ids of it that come back unchanged.
    keep_from: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{8,80}$")
    keep: list[str] = Field(default_factory=list, max_length=40)


DRAFT_ID = r"^[A-Za-z0-9_-]{8,64}$"


def _drafts():
    from . import drafts
    return drafts


def _conflict(error):
    if tab_api.feature_enabled("studio_states"):
        raise HTTPException(409, tab_api.studio_state_detail(str(error), "stale_revision", error.current)) from None
    raise HTTPException(409, {"message": str(error), "current": error.current}) from None


@router.get("/features")
def features(user: str = Depends(tab_api.require_user)):
    """Which of Studio's 2.4.0 parts this Kairos has turned on, so the page offers only what will answer."""
    names = ("studio_drafts", "studio_storyboard", "studio_compare", "delivery_digest", "studio_editor_v2", "studio_content_v2",
             # 2.4.0 audit gaps (editor UI): each editor part shows only when its own host feature is on.
             "studio_scoped_edits", "studio_clock", "studio_jobs", "studio_cancel", "studio_switch", "studio_sync",
             "studio_audio_edit", "studio_delivery_status", "studio_camera_checks", "studio_reviewer_packet",
             "studio_references", "studio_reference_start", "video_kairos_voices", "studio_style_traits", "studio_delete_forever", "studio_channel_delete", "studio_posts_per_week",
             # Look and fix says who can look, tests one that opens pictures as files, and quotes its estimate.
             "studio_model_probes", "studio_binding", "studio_evidence",
             # Finished videos from chats, beside the projects (GET /api/videos/finished).
             "studio_chat_videos",
             # Which cut a finished file shows (GET .../videos/{id}/cuts).
             "studio_file_cuts",
             # Clips at their own rate and size (the upload's words in the editor).
             "studio_smooth_film",
             # A recording of an app as a shot (core/video_screen.py).
             "studio_screen_recordings",
             # Without a picked style each film has its own direction (the channel's Style pack list).
             "studio_free_direction")
    return {name: tab_api.feature_enabled(name) for name in names}


@router.get("/capabilities")
def capabilities(user: str = Depends(drafts_user)):
    """Each model connection's Studio tasks (plan and edit, frame review, checks only) with the reason when not."""
    out = {"connections": tab_api.model_task_support()}
    if tab_api.feature_enabled("studio_model_probes"):
        out["features"] = {name: tab_api.feature_enabled(name) for name in ("studio_model_probes", "studio_binding", "studio_cancel",
                                                                          "studio_states", "studio_switch", "studio_evidence")}
    return out


@router.get("/drafts/{draft_id}")
def get_draft(draft_id: str = Path(pattern=DRAFT_ID), user: str = Depends(drafts_user)):
    got = call(_drafts().get, api, user, draft_id)
    return tab_api.studio_binding_mirror(got) if tab_api.feature_enabled("studio_binding") else got


@router.put("/drafts/{draft_id}")
def put_draft(body: DraftBody, draft_id: str = Path(pattern=DRAFT_ID), user: str = Depends(drafts_user)):
    drafts = _drafts()
    data = body.model_dump(exclude={"expected_revision"})
    if tab_api.feature_enabled("studio_binding") and data.get("binding") is not None:
        # The shared binding {endpoint_id, model_id?, effort?}: conflicting spellings and unknown connections refused here.
        data["binding"] = call(tab_api.studio_binding_clean, data["binding"])
    try:
        saved = call(drafts.save, api, user, draft_id, data, body.expected_revision)
        return tab_api.studio_binding_mirror(saved) if tab_api.feature_enabled("studio_binding") else saved
    except drafts.Conflict as error:
        _conflict(error)


@router.post("/drafts/{draft_id}/start")
def start_draft(body: StartBody, draft_id: str = Path(pattern=DRAFT_ID), user: str = Depends(drafts_user)):
    """Make the draft's one project and its Studio chat. A retried request id returns the same receipt."""
    drafts = _drafts()

    def create(draft, style_pack):
        title = draft["idea"][:60].rstrip() or "Untitled video"
        begin = draft.get("style_project") or {}
        if begin.get("direction") and not style_pack:       # its own direction: no look, no opening and no ending of ours, one shot that waits
            return tab_api.video_create_project(user, {"title": title, **begin, "aspects": [t["aspect"] for t in draft["targets"]], "beats": [
                {"id": "film", "kind": "drawn", "text": draft["idea"][:140], "drawn": {"seconds": 5}}]})["id"]
        project = tab_api.video_create_project(user, {"title": title, "look": tab_api.video_looks(user)["default"], **begin, "beats": [
            {"id": "title", "kind": "title", "text": draft["idea"][:140], "bars": 1},
            {"id": "end", "kind": "end", "text": "What comes next", "bars": 1}],
            **({"style_pack": style_pack} if style_pack else {})})   # pinned: the library changing later never moves it
        return project["id"]

    def link(video_id, binding, references=(), style_brief=""):
        # The chat runs on the connection the person picked (checked by resolve above), never the account default.
        session_id = api.chat_session(f"{user}:video:{video_id}", "Video", owner_user=user, untrusted="Video and design content",
                                      model_endpoint_id=(binding or {}).get("endpoint_id"))
        if (binding or {}).get("model") or (binding or {}).get("effort"):
            # 2.4.0: the model card's model within the connection, and the effort knob, a level that model publishes
            # (checked again here)
            tab_api.chat_set_effort(session_id, binding["endpoint_id"], binding.get("effort"), model=binding.get("model"))
        tab_api.video_link_session(video_id, session_id, user)
        if references or style_brief:   # the person's references and style, as their own first message in the Studio chat
            tab_api.chat_attach_files(session_id, [r["id"] for r in references if r["kind"] == "file"],
                                      "\n\n".join(x for x in (drafts.references_text(references), style_brief) if x))
        return session_id

    job = tab_api.studio_job_begin(draft_id)       # studio_jobs: acknowledged before any work, None while the feature is off
    made = {}

    def create_tracked(draft, style_pack):
        tab_api.studio_job_advance(job and job["id"], "preparing")
        made["id"] = create(draft, style_pack)
        tab_api.studio_job_created(job and job["id"], made["id"])
        tab_api.studio_job_advance(job and job["id"], "planning")      # the plan is the next step, asked for with /plan
        return made["id"]

    try:
        receipt = call(drafts.start, api, user, draft_id, body.request_id,
                       resolve=lambda endpoint_id: tab_api.model_resolve("text", endpoint_id), create=create_tracked if job else create, link=link,
                       pin=tab_api.style_pack_pin, efforts=tab_api.model_efforts,
                       style_start=lambda style, references: tab_api.studio_style_start(user, style, references),
                       style_named=lambda idea: tab_api.studio_style_named(user, idea),
                       style_over=lambda style, idea: tab_api.studio_style_over(user, style, idea))
        if tab_api.feature_enabled("studio_binding"):
            receipt = tab_api.studio_binding_mirror(receipt)
    except drafts.Conflict as error:
        tab_api.studio_job_fail(job and job["id"], str(error), "conflict")
        _conflict(error)
    except HTTPException as error:
        tab_api.studio_job_fail(job and job["id"], error.detail, "validation")
        raise
    if job and receipt.get("video_id"):                 # a replayed receipt: the project exists, so the job is at planning
        tab_api.studio_job_advance(job["id"], "preparing", "planning")
    return {**receipt, "studio_job_id": job["id"]} if job else receipt


# -- 2.4.0 Studio change set E: plan a started draft into shots, apply on the person's yes (studio_storyboard) --

def storyboard_user(user: str = Depends(drafts_user)):
    if not tab_api.feature_enabled("studio_storyboard"):
        raise HTTPException(404, "Not available on this Kairos.")
    return user


@router.post("/drafts/{draft_id}/plan")
async def plan_draft(body: PlanBody, draft_id: str = Path(pattern=DRAFT_ID), user: str = Depends(storyboard_user)):
    """One model plan of the draft's brief into shots. Saves nothing; the plan waits for Apply."""
    drafts = _drafts()
    job = tab_api.studio_job_for(draft_id)          # studio_jobs: planning again after a proposal moves the same job back
    tab_api.studio_job_advance(job and job["id"], "planning")
    try:
        record = await _run_plan(user, draft_id, body.request_id, job, keep_from=body.keep_from, keep=body.keep)
        return {**record, "studio_job_id": job["id"]} if job else record
    except drafts.Conflict as error:
        _conflict(error)
    except (LookupError, ValueError) as error:
        problem = tab_api.studio_failure(error)
        if problem:
            raise HTTPException(*problem) from None
        if isinstance(error, LookupError):
            raise HTTPException(404, str(error).strip("'")) from None
        raise HTTPException(422, str(error)) from None


async def _run_plan(user, draft_id, request_id, job, keep_from=None, keep=()):
    """The plan itself, moving its job as it goes. Cancelling the job stops the model call; the plan then reads as failed."""
    drafts = _drafts()

    async def make_plan(video_id, brief, seconds, aspect, endpoint_id, locks, kept, **style):
        return await tab_api.video_storyboard_plan(user, video_id, brief, seconds=seconds, aspect=aspect,
                                                   endpoint_id=endpoint_id, locks=locks, kept=kept, **style)

    job_id = job and job["id"]
    work = asyncio.ensure_future(drafts.plan(api, user, draft_id, request_id, make_plan=make_plan, keep_from=keep_from, keep=keep))
    tab_api.studio_job_on_cancel(job_id, work.cancel)
    try:
        record = await work
    except asyncio.CancelledError:
        if not tab_api.studio_job_cancelled(job_id):
            raise                                   # the request itself went away
        return drafts.plan_record(api, user, draft_id, request_id)
    finally:
        tab_api.studio_job_on_cancel(job_id, None)
    if job and record.get("status") == "proposed":
        tab_api.studio_job_advance(job_id, "proposed")
    elif job and record.get("status") == "failed":
        tab_api.studio_job_fail(job_id, record.get("error") or "Planning failed.", "provider")
    return record


_replanning = set()      # asyncio keeps only weak references to tasks


def _retry_create(user, draft_id):
    """The job drawer's Retry on a creation: the same draft planned once more, in the background. The answer names the plan,
    so the page can open it while it is being made."""
    if not (tab_api.feature_enabled("studio_drafts") and tab_api.feature_enabled("studio_storyboard")):
        raise ValueError("Planning shots is not on in this Kairos.")
    if not _drafts().get(api, active_user(user), draft_id).get("video_id"):
        raise ValueError("This video was never made. Send it from Create again.")

    async def run(job):
        request_id = f"retry-{job['id']}"
        tab_api.studio_job_advance(job["id"], "preparing", "planning")

        async def work():
            try:
                await _run_plan(user, draft_id, request_id, job)
            except Exception as error:              # nobody is waiting for this one: the job says what happened
                tab_api.studio_job_fail(job["id"], str(error).strip("'") or type(error).__name__, "provider")
        task = asyncio.create_task(work())
        _replanning.add(task)
        task.add_done_callback(_replanning.discard)
        while not task.done():                      # answer once the plan can be found, or the page would start another
            try:
                _drafts().plan_record(api, user, draft_id, request_id)
                break
            except LookupError:
                await asyncio.sleep(.01)
        return {"draft_id": draft_id, "plan_request_id": request_id}
    return run


tab_api.studio_create_retry(_retry_create)


@router.get("/drafts/{draft_id}/plans/{request_id}")
def get_draft_plan(draft_id: str = Path(pattern=DRAFT_ID), request_id: str = Path(pattern=r"^[A-Za-z0-9_-]{8,80}$"),
                   user: str = Depends(storyboard_user)):
    """A plan as it stands, so a reload while it is planning, or after, finds it again."""
    return call(_drafts().plan_record, api, user, draft_id, request_id)


@router.post("/drafts/{draft_id}/plans/{request_id}/apply")
async def apply_draft_plan(draft_id: str = Path(pattern=DRAFT_ID), request_id: str = Path(pattern=r"^[A-Za-z0-9_-]{8,80}$"),
                     user: str = Depends(storyboard_user)):
    """Save the proposed shots into the project, only if it is still at the version the plan was made for."""
    drafts = _drafts()
    job = tab_api.studio_job_for(draft_id)          # studio_jobs: moves only once the plan is really saved
    try:
        record = drafts.apply_plan(api, user, draft_id, request_id,
                                   save=lambda video_id, beats, base, **more: tab_api.video_storyboard_apply(user, video_id, beats, base, **more))
        if (record.get("idea") or any(x.get("kind") in ("drawn", "filmed") for x in record.get("shots") or [])) and not record.get("replayed"):       # its own shots are written and drawn while the person looks at the plan
            draft = drafts.get(api, user, draft_id)
            tab_api.video_write_shots(user, draft["video_id"], (draft.get("binding") or {}).get("endpoint_id"))
        if job and not record.get("replayed"):
            tab_api.studio_job_advance(job["id"], "applying", "ready", verified=True)
        return {**record, "studio_job_id": job["id"]} if job else record
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'")) from None
    except ValueError as error:
        if hasattr(error, "current") and hasattr(error, "expected"):   # the store's VersionConflict
            raise HTTPException(409, {"message": "The project changed since this plan was made. Plan again or compare.",
                                      "current_version": error.current}) from None
        raise HTTPException(422, str(error)) from None


# -- gaps-studio models --------------------------------------------------------------------------------------------------

class ProbeBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    endpoint_id: str = Field(min_length=1, max_length=120)
    model_id: str | None = Field(default=None, max_length=120, pattern=r"^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]*$")
    task: str = Field(pattern=r"^(plan_and_edit|frame_review|checks_only)$")


@router.post("/capabilities/probe")
def probe_capability(body: ProbeBody, user: str = Depends(drafts_user)):
    """Check one task of one connection and model on this computer (no model call, no network) and keep the result. A
    failed check disables that task only; the connection's capability_revision moves only when the result changed."""
    if not tab_api.feature_enabled("studio_model_probes"):
        raise HTTPException(404, "Not available on this Kairos.")
    return call(tab_api.model_capability_probe, body.endpoint_id, body.model_id, body.task)


class LookTestBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    endpoint_id: str = Field(min_length=1, max_length=120)
    model_id: str | None = Field(default=None, max_length=120, pattern=r"^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]*$")


@router.post("/capabilities/test")
async def test_capability(body: LookTestBody, user: str = Depends(drafts_user)):
    """The person's Test: one small real look at three made-up pictures through a connection that opens pictures as files
    (Codex, Antigravity), kept as that model's frame review answer. Runs only when they press it."""
    if not tab_api.feature_enabled("studio_model_probes"):
        raise HTTPException(404, "Not available on this Kairos.")
    try:
        return await tab_api.model_capability_test(body.endpoint_id, body.model_id)
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'")) from None
    except ValueError as error:
        raise HTTPException(422, str(error)) from None


# -- gaps-studio references --
# A reference the person uploaded, read as a job with progress and a cancel, and proposed as a style on their model binding
# (host feature studio_references). The input is an attachment id from /api/chat/attachments, never a link.

def references_user(user: str = Depends(drafts_user)):
    if not tab_api.feature_enabled("studio_references"):
        raise HTTPException(404, "Not available on this Kairos.")
    return user


REFERENCE_ID = r"^[a-f0-9]{12}$"


class ReferenceBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    attachment_id: str = Field(max_length=64)
    start_at: float = Field(default=0, ge=0, le=86400, allow_inf_nan=False)      # seconds into the video; 0 reads from the beginning


class ProposeBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    binding: dict


@router.post("/references")
def start_reference(body: ReferenceBody, user: str = Depends(references_user)):
    """Read an uploaded video: the job's ids and status. A link or another account's file is refused before any work."""
    if body.start_at and not tab_api.feature_enabled("studio_reference_start"):
        raise HTTPException(422, "This Kairos reads a reference from its beginning.")
    return call(tab_api.reference_start, user, body.attachment_id, body.start_at)


@router.get("/narrator-voices")
def narrator_voices(user: str = Depends(drafts_user)):
    """The voices a channel or style can narrate with (host feature video_kairos_voices): the Kairos ones and Kokoro's."""
    if not tab_api.feature_enabled("video_kairos_voices"):
        raise HTTPException(404, "Not available on this Kairos.")
    return tab_api.narrator_voices()


@router.get("/references/{reference_id}")
def get_reference(reference_id: str = Path(pattern=REFERENCE_ID), user: str = Depends(references_user)):
    return call(tab_api.reference_get, user, reference_id)


@router.post("/references/{reference_id}/cancel")
def cancel_reference(reference_id: str = Path(pattern=REFERENCE_ID), user: str = Depends(references_user)):
    """Stop the reading (FFmpeg is stopped, nothing is saved) and record it cancelled."""
    return call(tab_api.reference_cancel, user, reference_id)


@router.post("/references/{reference_id}/propose")
async def propose_reference(body: ProposeBody, reference_id: str = Path(pattern=REFERENCE_ID), user: str = Depends(references_user)):
    """A draft style from the finished report on the person's model binding. It stays a draft: its sample and its approval
    are the style pack's own steps (/api/style-packs/{id}/versions/{v}/sample and /approve), taken by the person."""
    try:
        return await tab_api.reference_propose(user, reference_id, body.binding)
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'\"")) from None
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
