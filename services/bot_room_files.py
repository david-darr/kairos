"""Files on a room's messages (2.4.0, host feature bot_room_files, off by default).

A person's message carries the same staged uploads a bot chat does (core/attachments.py). The row keeps only each one's id, name
and size; the room serves the file itself, to the room's owner, and only when one of the room's own messages carries it. A bot
that answers gets the files of the messages its turn shows it, through its own seat, exactly as in its own chat.
"""
import os
from pathlib import Path

from fastapi import HTTPException

from core import attachments, chat_artifacts, host_features

FEATURE = "bot_room_files"
MAX_FILES, MAX_PICTURES, MAX_PICTURE_BYTES = 10, 4, 15 * 1024 * 1024


def enabled() -> bool:
    return host_features.enabled(FEATURE)


def accept(ids: list[str]) -> list[dict]:
    """The staged files a message names, as its row keeps them; a plain refusal when one cannot go."""
    if not ids:
        return []
    if not enabled():
        raise HTTPException(422, "This Kairos cannot take files in a room.")
    ids = list(dict.fromkeys(ids))
    if len(ids) > MAX_FILES:
        raise HTTPException(422, f"Attach at most {MAX_FILES} files to one message.")
    found, lost = [], []
    for item in ids:
        info = attachments.staged_file_info(item) if isinstance(item, str) and item.isalnum() else None
        if info:
            found.append({"id": item, "filename": info[1], "size": os.path.getsize(info[0])})
        else:
            lost.append(item)
    if lost:   # by id: the file is gone, and its name went with it; the app that sent the ids has the names
        raise HTTPException(422, {"message": "An attachment is no longer available; attach it again." if len(lost) == 1 else
                                  f"{len(lost)} attachments are no longer available; attach them again.", "lost": lost})
    pictures = set(attachments.image_ids(ids))
    if len(pictures) > MAX_PICTURES:
        raise HTTPException(422, "Attach at most four images in one message.")
    if sum(f["size"] for f in found if f["id"] in pictures) > MAX_PICTURE_BYTES:
        raise HTTPException(422, "Images in one message must total 15 MB or less.")
    return found


def shown(message: dict) -> list[dict]:
    """A row's files as a page draws them: a bot chat's own shape, with the room's address for each."""
    out = []
    for item in (message.get("meta") or {}).get("attachments") or []:
        mime = chat_artifacts.MEDIA_MIMES.get(Path(item["filename"]).suffix.lower())
        out.append({**item, "name": item["filename"], **({"mime": mime} if mime else {}),
                    "url": f"/api/bot-rooms/{message['room_id']}/files/{item['id']}"})
    return out


def words(message: dict) -> str:
    """What a bot reads beside the message: its files by name."""
    names = [item["filename"] for item in (message.get("meta") or {}).get("attachments") or []]
    return f" [attached: {', '.join(names)}]" if names else ""


def for_turn(rows: list[dict], seat: str) -> tuple[list[str], str]:
    """(the uploads this turn's seat gets, a note on any it does not). The newest messages' files first, inside one message's
    limits; a picture only for a model that takes pictures."""
    from services import chat_service
    wanted = [item for message in reversed(rows) if message["role"] == "person"
              for item in (message.get("meta") or {}).get("attachments") or []]
    if not wanted:
        return [], ""
    sees = chat_service.takes_pictures(seat, now=True)
    given, left, pictures, weight = [], [], 0, 0
    for item in {f["id"]: f for f in wanted}.values():
        info = attachments.staged_file_info(item["id"])
        picture = bool(info and attachments.image_mime(item["id"]))
        fits = not picture or (sees and pictures < MAX_PICTURES and weight + item["size"] <= MAX_PICTURE_BYTES)
        if not info or len(given) >= MAX_FILES or not fits:
            left.append(item["filename"] + (" (this model does not take pictures)" if info and picture and not sees else ""))
            continue
        if picture:
            pictures, weight = pictures + 1, weight + item["size"]
        given.append(item["id"])
    return given, "(Not given to you: " + ", ".join(left) + ". Say so if you need it.)" if left else ""


def path_of(room_id: str, attachment_id: str) -> tuple[str, str]:
    """(file, name) of an upload one of this room's messages carries; 404 for anything else, a file sent elsewhere included."""
    from core import bot_rooms_store as store
    if attachment_id.isalnum() and store.carries_attachment(room_id, attachment_id):
        info = attachments.staged_file_info(attachment_id)
        if info:
            return info
    raise HTTPException(404, "This file is no longer available.")
