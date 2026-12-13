"""Owner-scoped workspace reads and admin-only preview of the chat's pinned folder."""
import asyncio

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import BaseModel, Field

from core.auth import auth_manager
from core.middleware import require_user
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
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except OSError as error:
        raise HTTPException(status_code=400, detail="This workspace path could not be opened.") from error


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


@router.get("/{session_id}/workspace/preview-image")
async def workspace_preview_image(session_id: str, path: str = Query(..., min_length=1, max_length=1024),
                                  root: str | None = Query(None, max_length=16),
                                  user: str = Depends(require_user)) -> Response:
    body, media_type = await _call(session_id, user, chat_workspace.preview_image, root, path)
    return Response(body, media_type=media_type, headers={"Cross-Origin-Resource-Policy": "same-origin"})


@router.get("/{session_id}/workspace/changes")
async def workspace_changes(session_id: str, root: str | None = Query(None, max_length=16),
                            user: str = Depends(require_user)) -> dict:
    return await _call(session_id, user, chat_workspace.changes, root)


@router.get("/{session_id}/workspace/locate")
async def workspace_locate(session_id: str, path: str = Query(..., min_length=1, max_length=1024),
                           user: str = Depends(require_user)) -> dict:
    """A file as a reply names it, to the root and path it opens at (only inside this chat's own roots)."""
    return await _call(session_id, user, chat_workspace.locate, path)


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
        raise HTTPException(status_code=400, detail=str(error)) from error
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
    return await _app_call(forge_apps.status, session_id, user=user)


@router.get("/{session_id}/workspace/app/logs")
async def app_logs(session_id: str, limit: int = Query(200, ge=1, le=2000), user: str = Depends(preview_admin)) -> dict:
    return await _app_call(forge_apps.logs, session_id, limit, user=user)


@router.get("/{session_id}/workspace/app/allowed-ports")
async def app_allowed_ports(session_id: str, user: str = Depends(preview_admin)) -> dict:
    status = await app_status(session_id, user)
    return {"ports": status["ports"]}
