"""A chat's workspace (services/chat_workspace.py): roots, one folder of the tree, one file, and the changes.
Read only. Every route is the chat owner's alone; a path is confined to the chat's root."""
import asyncio

from fastapi import APIRouter, Depends, HTTPException, Query

from core.middleware import require_user
from services import chat_workspace

router = APIRouter(prefix="/api/sessions", tags=["chat workspace"])


async def _call(session_id: str, user: str, fn, *args):
    """Run a blocking read off the loop for the chat's owner; 404 for anyone else, 400 for a refused path."""
    try:
        session = chat_workspace.owned(session_id, user)
        return await asyncio.to_thread(fn, session, *args)
    except KeyError as error:
        raise HTTPException(status_code=404, detail=str(error).strip("'\"")) from error
    except FileNotFoundError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except (ValueError, OSError) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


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


@router.get("/{session_id}/workspace/changes")
async def workspace_changes(session_id: str, user: str = Depends(require_user)) -> dict:
    return await _call(session_id, user, chat_workspace.changes)
