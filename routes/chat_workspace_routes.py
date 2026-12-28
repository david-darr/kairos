"""Owner-scoped workspace reads and admin-only preview of the chat's pinned folder."""
import asyncio
import json

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from typing import Annotated

from pydantic import BaseModel, Field, model_validator

from core.auth import auth_manager
from core.middleware import require_admin, require_user
from routes.forge_routes import approval_stream
from services import chat_workspace
from services.forge_apps import forge_apps

class PrivateWorkspaceRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def private(request):
            try:
                response = await handler(request)
            except HTTPException as error:
                error.headers = {**(error.headers or {}), "Cache-Control": "no-store"}
                raise
            except RequestValidationError as error:
                response = await request_validation_exception_handler(request, error)
            response.headers["Cache-Control"] = "no-store"
            return response

        return private


router = APIRouter(prefix="/api/sessions", tags=["chat workspace"], route_class=PrivateWorkspaceRoute)


async def _call(session_id: str, user: str, fn, *args):
    """Run a blocking read off the loop for the chat's owner; 404 for anyone else, 400 for a refused path."""
    try:
        session = chat_workspace.owned(session_id, user)
        return await asyncio.to_thread(fn, session, *args)
    except KeyError as error:
        raise HTTPException(status_code=404, detail=str(error).strip("'\"")) from error
    except FileNotFoundError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except chat_workspace.OtherFolder as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except OSError as error:
        raise HTTPException(status_code=400, detail="This workspace path could not be opened.") from error


# The real path of the folder the card last read, on every request that acts in a root: only compared with the folder
# that root is now, never opened (chat_workspace.same_folder; another one is a 409).
Folder = Annotated[str | None, Field(max_length=32768)]


@router.get("/{session_id}/workspace/roots")
async def workspace_roots(session_id: str, user: str = Depends(require_user)) -> dict:
    return await _call(session_id, user, chat_workspace.describe)


@router.get("/{session_id}/workspace/tree")
async def workspace_tree(session_id: str, path: str = Query("", max_length=1024),
                         root: str | None = Query(None, max_length=16), user: str = Depends(require_user)) -> dict:
    return await _call(session_id, user, chat_workspace.tree, root, path)


@router.get("/{session_id}/workspace/file")
async def workspace_file(session_id: str, path: str = Query(..., min_length=1, max_length=1024),
                         root: str | None = Query(None, max_length=16), user: str = Depends(require_user)) -> dict:
    return await _call(session_id, user, chat_workspace.read_file, root, path)


@router.get("/{session_id}/workspace/file/lines")
async def workspace_file_lines(session_id: str, path: str = Query(..., min_length=1, max_length=1024),
                               start: int = Query(1, ge=1, le=1_000_000_000),
                               root: str | None = Query(None, max_length=16), user: str = Depends(require_user)) -> dict:
    """A range of lines of a file too large to read whole (host feature workspace_line_ranges). Read only."""
    from core import host_features
    if not host_features.enabled("workspace_line_ranges"):
        raise HTTPException(status_code=404, detail="Not available.")
    return await _call(session_id, user, chat_workspace.read_range, root, path, start)


@router.get("/{session_id}/workspace/preview-image")
async def workspace_preview_image(session_id: str, path: str = Query(..., min_length=1, max_length=1024),
                                  root: str | None = Query(None, max_length=16),
                                  user: str = Depends(require_user)) -> Response:
    body, media_type = await _call(session_id, user, chat_workspace.preview_image, root, path)
    return Response(body, media_type=media_type, headers={"Cross-Origin-Resource-Policy": "same-origin"})


@router.get("/{session_id}/workspace/changes")
async def workspace_changes(session_id: str, root: str | None = Query(None, max_length=16),
                            turn: str | None = Query(None, max_length=128),
                            since: str | None = Query(None, max_length=128),
                            user: str = Depends(require_user)) -> dict:
    if since is not None:
        from core import host_features
        if not host_features.enabled("workspace_changes_cursor"):
            raise HTTPException(status_code=404, detail="Changes since a cursor are not available on this Kairos.")
        if turn is not None:
            raise HTTPException(status_code=422, detail="Ask for one turn or for changes since a cursor, not both.")
        return await _call(session_id, user, chat_workspace.changes_since, root, since)
    if turn is not None:
        from core import host_features
        if not host_features.enabled("workspace_turn_changes"):
            raise HTTPException(status_code=404, detail="One turn's changes are not available on this Kairos.")
        return await _call(session_id, user, chat_workspace.turn_changes, root, turn)
    return await _call(session_id, user, chat_workspace.changes, root)


# Follow and file status (2.4.0, Chat §2). Follow is the chat's own preference, off until the person turns it on
# (host feature workspace_follow). The file status read is what the live feed's file_status packets add up to, for a
# viewer that opens or reconnects mid-turn (host feature chat_file_status); it names files, so it is refused to an
# account that may not see this machine's folders, as workspace_changed packets are.
class FollowRequest(BaseModel):
    follow: bool


def _feature(name: str, what: str):
    from core import host_features
    if not host_features.enabled(name):
        raise HTTPException(status_code=404, detail=f"{what} not available on this Kairos.")


@router.get("/{session_id}/workspace/follow")
async def workspace_follow(session_id: str, user: str = Depends(require_user)) -> dict:
    _feature("workspace_follow", "Follow is")
    return await _call(session_id, user, lambda session: {"follow": bool(session.get("workspace_follow"))})


@router.put("/{session_id}/workspace/follow")
async def workspace_follow_set(session_id: str, body: FollowRequest, user: str = Depends(require_user)) -> dict:
    _feature("workspace_follow", "Follow is")
    from core.session_manager import session_manager
    return await _call(session_id, user,
                       lambda session: {"follow": session_manager.set_workspace_follow(session["id"], body.follow)})


# "Kairos working on files" (2.4.0 Chats, approved 2026-12-17): which of its four screens this Kairos shows. Each is
# on only while its own flag and the backend it reads are both on; a screen that is off keeps today's look.
WORKING_FILES = {
    "turn_card": ("chat_turn_card", ("workspace_turn_changes",)),
    "following": ("workspace_following", ("chat_file_status",)),
    "file_marks": ("workspace_file_marks", ("chat_file_status",)),
    "line_notes": ("workspace_line_notes", ("line_comment_anchors",)),
}


def working_files_features() -> dict:
    from core import host_features
    return {name: host_features.enabled(flag) and all(host_features.enabled(need) for need in needs)
            for name, (flag, needs) in WORKING_FILES.items()}


@router.get("/{session_id}/workspace/working-files")
async def workspace_working_files(session_id: str, user: str = Depends(require_user)) -> dict:
    found = working_files_features()
    return await _call(session_id, user, lambda session: found)


# A chat whose folder was deleted offers Reconnect (2.4.0 Workspace §2, host feature workspace_reconnect). The read
# names the folder by its last name only; Reconnect re-pins a folder the person names
# (an admin with machine access, as pinning a folder always is). It closes the chat's live brain like pinning does.
def computer_only(request: Request) -> None:
    """Refuse what 2.4.0 lets the Workspace do to this computer unless the request was made on it, as the terminal does:
    core/route_access.py closes these to the public address and paired devices, this to a browser over Tailscale too.
    Reading a chat's files and starting its app over Tailscale stay as they were in 2.3."""
    from core import remote_tunnel, route_access
    from services.forge_terminal_access import local_terminal_request
    if remote_tunnel.is_tunnel(request.scope) or not local_terminal_request(request.scope):
        raise HTTPException(status_code=403, detail=route_access.DESKTOP_ONLY_MESSAGE)


class ReconnectRequest(BaseModel):
    path: str | None = Field(None, min_length=1, max_length=1024)


@router.get("/{session_id}/workspace/root-state")
async def workspace_root_state(session_id: str, user: str = Depends(require_user)) -> dict:
    _feature("workspace_reconnect", "Reconnect is")
    return await _call(session_id, user, chat_workspace.root_state)


@router.post("/{session_id}/workspace/reconnect")
async def workspace_reconnect(session_id: str, body: ReconnectRequest, request: Request,
                              user: str = Depends(require_admin)) -> dict:
    _feature("workspace_reconnect", "Reconnect is")
    computer_only(request)
    result = await _call(session_id, user, chat_workspace.reconnect, body.path)
    from services import chat_service
    await chat_service.close_session_brain(session_id)
    return result


# Chats item 6 (2.4.0, desktop states): the peek at progress from the jump control, and the Workspace filling the window.
DESKTOP_STATES = {"peek": "chat_peek", "fill_window": "workspace_fill_window"}


@router.get("/{session_id}/workspace/desktop-states")
async def workspace_desktop_states(session_id: str, user: str = Depends(require_user)) -> dict:
    from core import host_features
    found = {name: host_features.enabled(flag) for name, flag in DESKTOP_STATES.items()}
    if host_features.enabled("workspace_large_repos"):
        found["large_repos"] = True   # named only when on: the default answer is unchanged
    if host_features.enabled("workspace_reconnect"):
        found["reconnect"] = True
    return await _call(session_id, user, lambda session: found)


def _file_status(session):
    from core import accounts
    from services import chat_live
    if (session.get("workspace_dir") or session.get("forge")) and not accounts.has_machine_access():
        raise KeyError("session not found")
    return chat_live.file_status(session["id"])


@router.get("/{session_id}/workspace/file-status")
async def workspace_file_status(session_id: str, user: str = Depends(require_user)) -> dict:
    _feature("chat_file_status", "File status is")
    return await _call(session_id, user, _file_status)


# Line comments (2.4.0, Chat §2, host feature line_comment_anchors): the server makes each anchor from the file as it
# is, and checks anchors against the file before a request uses them. Owner only, through read_file's confinement.
class LineAnchor(BaseModel):
    path: str = Field(..., min_length=1, max_length=1024)
    base: str = Field(..., min_length=1, max_length=64)
    start: int = Field(..., ge=1)
    end: int = Field(..., ge=1)
    selected: list[Annotated[str, Field(max_length=4000)]] = Field(..., min_length=1, max_length=400)
    before: list[Annotated[str, Field(max_length=4000)]] = Field(default_factory=list, max_length=3)
    after: list[Annotated[str, Field(max_length=4000)]] = Field(default_factory=list, max_length=3)

    @model_validator(mode="after")
    def _lines_match(self):
        if self.end - self.start + 1 != len(self.selected):
            raise ValueError("end - start + 1 must equal the number of selected lines")
        return self


class AnchorRequest(BaseModel):
    root: str | None = Field(None, max_length=16)
    folder: Folder = None
    path: str = Field(..., min_length=1, max_length=1024)
    start: int = Field(..., ge=1)
    end: int = Field(..., ge=1)


class AnchorCheck(BaseModel):
    root: str | None = Field(None, max_length=16)
    folder: Folder = None
    anchors: list[LineAnchor] = Field(..., min_length=1, max_length=20)


def _anchors_on():
    from core import host_features
    if not host_features.enabled("line_comment_anchors"):
        raise HTTPException(status_code=404, detail="Line comments are not available on this Kairos.")


@router.post("/{session_id}/workspace/comments/anchor")
async def workspace_comment_anchor(session_id: str, body: AnchorRequest, user: str = Depends(require_user)) -> dict:
    _anchors_on()
    from services import chat_line_anchors
    return await _call(session_id, user, chat_line_anchors.for_file, body.root, body.path, body.start, body.end, body.folder)


@router.post("/{session_id}/workspace/comments/check")
async def workspace_comment_check(session_id: str, body: AnchorCheck, user: str = Depends(require_user)) -> dict:
    _anchors_on()
    from services import chat_line_anchors
    results = await _call(session_id, user, chat_line_anchors.check_files, body.root,
                          [anchor.model_dump() for anchor in body.anchors], body.folder)
    return {"results": results}


@router.get("/{session_id}/workspace/locate")
async def workspace_locate(session_id: str, path: str = Query(..., min_length=1, max_length=1024),
                           user: str = Depends(require_user)) -> dict:
    """A file as a reply names it, to the root and path it opens at (only inside this chat's own roots)."""
    return await _call(session_id, user, chat_workspace.locate, path)


# Repository actions (2.4.0, host feature workspace_repo_actions, services/workspace_repo.py): the git repository the
# chosen root sits in, limited to that root folder. Owner only; the flag is checked before the body is.
def _repo_flag(request: Request, user: str = Depends(require_user)):
    """Signed in first (an anonymous caller gets 401, never a 404 that says the feature is off); FastAPI runs
    require_user once per request, so the route's own `user` is the same call. Then only at this computer: away from it
    the card gets no repository, and so shows its files to read, with nothing to save or commit."""
    _feature("workspace_repo_actions", "Repository actions are")
    computer_only(request)


class SaveFileRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=1024)
    text: str = Field(..., max_length=1024 * 1024)
    base: str = Field(..., min_length=1, max_length=64)
    folder: Folder = None


class NewFileRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=1024)
    text: str = Field("", max_length=1024 * 1024)
    folder: Folder = None


class CommitRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=4000)
    folder: Folder = None


class DiscardRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=1024)
    folder: Folder = None


class DiscardAllRequest(BaseModel):
    confirm: bool
    folder: Folder = None


async def _repo_write(session_id, user, fn, *args):
    from services import workspace_repo
    try:
        session = chat_workspace.owned(session_id, user)
        return await asyncio.to_thread(getattr(workspace_repo, fn), session, *args)
    except (workspace_repo.Conflict, chat_workspace.OtherFolder) as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except KeyError as error:
        raise HTTPException(status_code=404, detail=str(error).strip("'\"")) from error
    except FileNotFoundError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except OSError as error:
        raise HTTPException(status_code=400, detail="This workspace path could not be written.") from error


# What Kairos ran in this chat (2.4.0, host feature workspace_kairos_terminal): the Terminal section's read-only tab.
def _kairos_ran(session):
    from core import accounts
    from services import chat_kairos_ran
    accounts.require_machine_access("Workspace")
    return chat_kairos_ran.ran(session)


@router.get("/{session_id}/workspace/kairos-ran")
async def workspace_kairos_ran(session_id: str, user: str = Depends(require_user)) -> dict:
    _feature("workspace_kairos_terminal", "What Kairos ran is")
    return await _call(session_id, user, _kairos_ran)


# The person's own terminals in this chat (2.4.0, host feature workspace_terminal, services/chat_terminals.py over the
# Forge terminal engine). A shell is this computer: the chat's owner, an admin, and only a request made on the
# computer Kairos runs on. Never over Remote Access, whatever the Forge terminal's own setting says (David
# 2026-12-16: not before two-factor sign-in exists there). The flag is checked first, so off answers 404 to everyone.
# 2.4.0 (host feature workspace_terminal_remote, off): over Remote Access (Tailscale) too, once two-step sign-in is on
# (two_step_signin) and this admin has it turned on, signed in in a browser (a paired phone's token never opens one).
# The public Kairos address stays refused: its own gate keeps these routes desktop-only (core/route_access.py).
def terminal_user(request: Request, user: str = Depends(require_user)) -> str:
    _feature("workspace_terminal", "The Workspace terminal is")
    from core import remote_tunnel
    from services.forge_terminal_access import local_terminal_request
    if not auth_manager.is_admin(user):
        raise HTTPException(status_code=403, detail="Only admins can use the terminal.")
    if remote_tunnel.is_tunnel(request.scope) or (not local_terminal_request(request.scope)
                                                  and not _remote_terminal_allowed(request, user)):
        raise HTTPException(status_code=403, detail="The terminal works only on the computer Kairos runs on.")
    return user


def _remote_terminal_allowed(request: Request, user: str) -> bool:
    from core import host_features, phone_devices
    return (host_features.enabled("workspace_terminal_remote") and host_features.enabled("two_step_signin")
            and auth_manager.totp_enabled(user) and phone_devices.presented_token(request) is None)


class TerminalStartRequest(BaseModel):
    root: str | None = Field(None, max_length=16)
    folder: Folder = None
    rows: int = Field(default=24, ge=2, le=300, strict=True)
    cols: int = Field(default=80, ge=2, le=500, strict=True)


class TerminalSizeRequest(BaseModel):
    rows: int = Field(ge=2, le=300, strict=True)
    cols: int = Field(ge=2, le=500, strict=True)


class TerminalInputRequest(BaseModel):
    data: str = Field(max_length=65536)


class TerminalNameRequest(BaseModel):
    name: str = Field(max_length=200)


def _terminals():
    from services.chat_terminals import chat_terminals
    return chat_terminals


@router.get("/{session_id}/workspace/terminals")
async def workspace_terminals(session_id: str, user: str = Depends(terminal_user)) -> dict:
    return await _call(session_id, user, _terminals().list)


@router.post("/{session_id}/workspace/terminals")
async def workspace_terminal_start(session_id: str, body: TerminalStartRequest,
                                   user: str = Depends(terminal_user)) -> dict:
    return await _call(session_id, user, _terminals().open, body.root, body.rows, body.cols, body.folder)


@router.get("/{session_id}/workspace/terminals/{terminal_id}/output")
async def workspace_terminal_output(session_id: str, terminal_id: str, request: Request, after: int = Query(0, ge=0),
                                    user: str = Depends(terminal_user)):
    try:
        cursor = max(0, int(request.headers.get("last-event-id") or after))
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid terminal output cursor.")
    await _call(session_id, user, lambda session: _terminals().output(session["id"], terminal_id, cursor))

    async def stream():
        nonlocal cursor
        turns = 0
        while not await request.is_disconnected():
            try:
                turns += 1
                if turns % 20 == 0:   # a long-lived stream: the chat is still this person's, looked at every two seconds
                    chat_workspace.owned(session_id, user)
                packet = _terminals().output(session_id, terminal_id, cursor)
            except (KeyError, ValueError):
                yield "event: closed\ndata: {}\n\n"
                break
            if packet["reset"]:
                yield "event: reset\ndata: {}\n\n"
            for event in packet["events"]:
                cursor = event["id"]
                yield f"id: {cursor}\ndata: " + json.dumps({"output": event["data"]}) + "\n\n"
            if packet["ended"]:
                yield "event: closed\ndata: {}\n\n"
                break
            if not packet["events"]:
                yield ": keepalive\n\n"
            await asyncio.sleep(.1)
    return StreamingResponse(stream(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@router.post("/{session_id}/workspace/terminals/{terminal_id}/input")
async def workspace_terminal_input(session_id: str, terminal_id: str, body: TerminalInputRequest,
                                   user: str = Depends(terminal_user)) -> dict:
    return await _call(session_id, user, lambda session: _terminals().write(session["id"], terminal_id, body.data))


@router.post("/{session_id}/workspace/terminals/{terminal_id}/resize")
async def workspace_terminal_resize(session_id: str, terminal_id: str, body: TerminalSizeRequest,
                                    user: str = Depends(terminal_user)) -> dict:
    return await _call(session_id, user,
                       lambda session: _terminals().resize(session["id"], terminal_id, body.rows, body.cols))


@router.patch("/{session_id}/workspace/terminals/{terminal_id}")
async def workspace_terminal_rename(session_id: str, terminal_id: str, body: TerminalNameRequest,
                                    user: str = Depends(terminal_user)) -> dict:
    return await _call(session_id, user, lambda session: _terminals().rename(session["id"], terminal_id, body.name))


@router.delete("/{session_id}/workspace/terminals/{terminal_id}")
async def workspace_terminal_close(session_id: str, terminal_id: str, user: str = Depends(terminal_user)) -> dict:
    return await _call(session_id, user, lambda session: _terminals().close(session["id"], terminal_id))


class OpenFolderRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=1024)


# Open a folder in the Workspace card (David 2026-12-16: the card's view only; the chat's own tools keep their folder).
@router.post("/{session_id}/workspace/open", dependencies=[Depends(_repo_flag)])
async def workspace_open_folder(session_id: str, body: OpenFolderRequest, user: str = Depends(require_user)) -> dict:
    return await _call(session_id, user, chat_workspace.open_folder, body.path)


@router.delete("/{session_id}/workspace/open", dependencies=[Depends(_repo_flag)])
async def workspace_close_folder(session_id: str, root: str = Query(..., min_length=1, max_length=16),
                                 user: str = Depends(require_user)) -> dict:
    return await _call(session_id, user, chat_workspace.close_folder, root)


@router.get("/{session_id}/workspace/repo", dependencies=[Depends(_repo_flag)])
async def workspace_repo_status(session_id: str, root: str | None = Query(None, max_length=16),
                                user: str = Depends(require_user)) -> dict:
    return await _repo_write(session_id, user, "status", root)


@router.get("/{session_id}/workspace/repo/diff", dependencies=[Depends(_repo_flag)])
async def workspace_repo_diff(session_id: str, path: str = Query(..., min_length=1, max_length=1024),
                              root: str | None = Query(None, max_length=16),
                              user: str = Depends(require_user)) -> dict:
    return await _repo_write(session_id, user, "diff", root, path)


@router.put("/{session_id}/workspace/file", dependencies=[Depends(_repo_flag)])
async def workspace_file_save(session_id: str, body: SaveFileRequest, root: str | None = Query(None, max_length=16),
                              user: str = Depends(require_user)) -> dict:
    return await _repo_write(session_id, user, "save_file", root, body.path, body.text, body.base, body.folder)


@router.post("/{session_id}/workspace/file", dependencies=[Depends(_repo_flag)])
async def workspace_file_create(session_id: str, body: NewFileRequest, root: str | None = Query(None, max_length=16),
                                user: str = Depends(require_user)) -> dict:
    return await _repo_write(session_id, user, "create_file", root, body.path, body.text, body.folder)


@router.post("/{session_id}/workspace/repo/commit", dependencies=[Depends(_repo_flag)])
async def workspace_repo_commit(session_id: str, body: CommitRequest, root: str | None = Query(None, max_length=16),
                                user: str = Depends(require_user)) -> dict:
    return await _repo_write(session_id, user, "commit", root, body.message, body.folder)


@router.post("/{session_id}/workspace/repo/discard", dependencies=[Depends(_repo_flag)])
async def workspace_repo_discard(session_id: str, body: DiscardRequest, root: str | None = Query(None, max_length=16),
                                 user: str = Depends(require_user)) -> dict:
    return await _repo_write(session_id, user, "discard", root, body.path, body.folder)


@router.post("/{session_id}/workspace/repo/discard-all", dependencies=[Depends(_repo_flag)])
async def workspace_repo_discard_all(session_id: str, body: DiscardAllRequest,
                                     root: str | None = Query(None, max_length=16),
                                     user: str = Depends(require_user)) -> dict:
    if body.confirm is not True:
        raise HTTPException(status_code=422, detail="Discarding every change needs confirm: true.")
    return await _repo_write(session_id, user, "discard_all", root, body.folder)


def preview_admin(user: str = Depends(require_user)) -> str:
    if not auth_manager.is_admin(user):
        raise HTTPException(status_code=403, detail="Only admins can preview a running app.")
    return user


async def _app_call(fn, *args, **kwargs):
    try:
        return await asyncio.to_thread(fn, *args, **kwargs)
    except (KeyError, FileNotFoundError) as error:
        raise HTTPException(status_code=404, detail=str(error).strip("'\"")) from error
    except ValueError as error:
        # A launch that failed names how (port_clash, network, timeout, exited) and what to do, in headers, so the
        # detail stays the sentence it always was (host feature workspace_launch_recovery).
        kind = getattr(error, "kind", None)
        headers = {"X-Launch-Failure": kind, "X-Launch-Recovery": error.recovery} if kind else None
        raise HTTPException(status_code=400, detail=str(error), headers=headers) from error
    except OSError as error:
        raise HTTPException(status_code=400, detail="The pinned folder could not be opened.") from error


class StartPreviewRequest(BaseModel):
    command: str = Field(min_length=1, max_length=4000)


@router.get("/{session_id}/workspace/app/suggest")
async def app_suggest(session_id: str, path: str | None = Query(None, min_length=1, max_length=1024),
                      user: str = Depends(preview_admin)) -> dict:
    return await _app_call(forge_apps.chat_suggest, session_id, user, path)


async def _app_start(session_id, user, command=None, *, restart=False):
    await _app_call(forge_apps.status, session_id, user=user)
    return approval_stream(f"chat-app:{session_id}",
                           lambda surface: forge_apps.chat_start(session_id, user, command, surface, restart=restart))


@router.post("/{session_id}/workspace/app/start")
async def app_start(session_id: str, body: StartPreviewRequest, user: str = Depends(preview_admin)):
    return await _app_start(session_id, user, body.command)


@router.post("/{session_id}/workspace/app/restart")
async def app_restart(session_id: str, user: str = Depends(preview_admin)):
    return await _app_start(session_id, user, restart=True)


@router.post("/{session_id}/workspace/app/stop")
async def app_stop(session_id: str, user: str = Depends(preview_admin)) -> dict:
    return await _app_call(forge_apps.stop, session_id, user=user)


@router.get("/{session_id}/workspace/app/status")
async def app_status(session_id: str, user: str = Depends(preview_admin)) -> dict:
    from core import host_features
    status = await _app_call(forge_apps.status, session_id, user=user)
    if host_features.enabled("workspace_website"):
        status["website_card"] = True   # the Website section as drawn (2.4.0 Workspace card); off: the view as before
    if host_features.enabled("workspace_open_browser"):
        status["open_browser"] = True   # Open in the browser opens the system browser on this chat site's own address
    if host_features.enabled("workspace_launch_app"):
        status["launch_app"] = True     # Code and Changes offer Start app (the same start and approval as the Website section)
    return status


@router.post("/{session_id}/workspace/app/show-window")
async def app_show_window(session_id: str, request: Request, user: str = Depends(preview_admin)) -> dict:
    """A desktop app's "Show window" (host feature workspace_desktop_app): its own window comes forward."""
    from core import host_features
    if not host_features.enabled("workspace_desktop_app"):
        raise HTTPException(status_code=404, detail="Not found")
    computer_only(request)
    return await _app_call(forge_apps.show_window, session_id, user=user)


@router.get("/{session_id}/workspace/app/logs")
async def app_logs(session_id: str, limit: int = Query(200, ge=1, le=2000), user: str = Depends(preview_admin)) -> dict:
    return await _app_call(forge_apps.logs, session_id, limit, user=user)


@router.get("/{session_id}/workspace/app/allowed-ports")
async def app_allowed_ports(session_id: str, user: str = Depends(preview_admin)) -> dict:
    status = await app_status(session_id, user)
    return {"ports": status["ports"]}
