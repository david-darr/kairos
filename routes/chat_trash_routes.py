"""Recently deleted chats (core/chat_trash.py, 2026-12-06): list, restore, and the ask for Delete forever.

Deleting a chat is the existing DELETE /api/sessions/{id} (routes/session_routes.py): it now moves the chat to the
trash for 30 days. This router holds the rest:

- GET  /api/chat-trash            the signed-in person's trashed chats, each with its days left.
- POST /api/chat-trash/restore    {id}: put one back, with the chats that went with it.
- POST /api/chat-trash/forever/ask {id}: `count` (the chats it removes, itself and those that went with it) and the code to delete one trashed chat forever, carried out exactly like a make's
  Delete forever: the desktop shell's own prompt names the chat and sends the code with its per-launch secret
  (/api/content-trash/internal/act), or the paired iPhone app sends it to /api/content-trash/act. A code alone does
  nothing; a terminal's CLI token never opens the ask (core/cli_access.COOKIE_ONLY); a model's tool token is refused.

Who: whoever may open the chat (core/chat_trash._may: its owner, an admin for any chat, the local user for an ownerless one). Anyone else, another account included, gets the
same 404 as for a chat that is not there. Restore needs no prompt (it undoes a delete), but it is JSON from the app,
never a model's tool.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from core import chat_trash
from core.middleware import require_user
from routes import content_trash_routes

router = APIRouter(prefix="/api/chat-trash", tags=["chat-trash"])


class ChatBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_.:-]+$")


@router.get("", dependencies=[Depends(content_trash_routes._from_the_app)])
def list_trash(user: str = Depends(require_user)):
    """This person's Recently deleted chats, newest first: id, title, deleted_at, days_left, purge_at, message_count,
    the group they went in, `group_head` (show only these at the top level), `restores_with` (the chats that come back
    with it), `restores_as_top_level` (its parent is gone or in the trash too), and can_restore / can_purge."""
    return {"items": chat_trash.list_trash(user), "retention_days": chat_trash.RETENTION_DAYS}


@router.post("/restore", dependencies=[Depends(content_trash_routes._from_the_app)])
def restore(body: ChatBody, user: str = Depends(require_user)):
    try:
        return chat_trash.restore(body.id, user)
    except LookupError:
        raise HTTPException(404, "No such chat in Recently deleted.") from None


@router.post("/forever/ask", dependencies=[Depends(content_trash_routes._from_the_app)])
def ask_forever(body: ChatBody, user: str = Depends(require_user)):
    """A code to delete one chat in Recently deleted forever, now (and the chats that went with it, below it). Anyone
    who may not act on it, and anything not in the trash, gets 404."""
    try:
        doc, _ = chat_trash._trashed(body.id, user)
        count = chat_trash.forever_count(body.id, user)
    except LookupError:
        raise HTTPException(404, "No such chat in Recently deleted.") from None
    name = doc.get("title") or "Chat"
    return {"action": "forever", "kind": "chat", "id": body.id, "name": name, "count": count,
            "nonce": content_trash_routes._issue(user, "forever", "chat", body.id, None, name, count=count)}
