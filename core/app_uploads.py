"""A file of the chat to an address that a connected app gave for it (F227; host feature `connector_paid_calls`).

Many apps take a file in three steps: a tool of theirs gives a one-time address, somebody puts the bytes there, a second tool
says it is done. A model with a shell can do the middle step; an API or local model cannot. The tool `send_file_to_app` does
it for every model, and only this: the file is one of this chat's, the address is one that an app itself returned in this
chat within the last hour, on the public internet over https, and the person says yes to that file and that app each time,
at Full too. The model can name no other address, so a page or a message cannot have a file sent elsewhere."""
import json
import re
import time
from typing import Optional
from urllib.parse import urlsplit

import httpx2

from core import app_media, app_spend, chat_files, permissions

GOOD_FOR_SECONDS = 3600
MAX_BYTES = 400 * 1024 * 1024
MAX_OFFERS = 60
SEND_SECONDS = 600
_KEY = re.compile(r"(?i)upload|presign|put_?url")
_ADDRESS = re.compile(r"https://[^\s\"'<>\\]{8,4000}")
_offers: dict[str, dict[str, dict]] = {}      # chat -> address -> {"app", "icon", "at"}; one-time addresses, so only in memory


def enabled() -> bool:
    from core import app_results
    return app_spend.enabled() and app_results.enabled()


def noted(session_id: Optional[str], tool: str, app: dict, raw: dict) -> None:
    """The addresses for an upload in what an app returned. Called for every connector result (core/app_results.py)."""
    if not session_id or not enabled() or raw.get("isError"):
        return
    named = bool(_KEY.search(tool))
    found = _offers.setdefault(session_id, {})
    offer = lambda address: found.update({address: {"app": app.get("name") or "the app", "card": app, "at": time.time()}})
    left, looked = [("", raw.get("structuredContent"))], 0
    for block in raw.get("content") or []:
        text = str(block.get("text") or "").strip() if isinstance(block, dict) and block.get("type") == "text" else ""
        if text[:1] in ("{", "["):
            try:
                left.append(("", json.loads(text)))     # a whole block that is data; words inside a field never are
                continue
            except ValueError:
                pass
        for address in _ADDRESS.findall(text) if named else ():
            offer(address.rstrip(").,;"))
    while left and looked < 3000:
        (key, value), looked = left.pop(0), looked + 1
        if isinstance(value, dict):
            left += [(str(name) if _KEY.search(str(name)) else key, inner) for name, inner in list(value.items())[:300]]
        elif isinstance(value, list):
            left += [(key, inner) for inner in value[:300]]
        elif isinstance(value, str) and (named or key) and _ADDRESS.fullmatch(value.strip()):
            offer(value.strip())
    for address in sorted(found, key=lambda one: found[one]["at"])[:-MAX_OFFERS]:
        del found[address]
    if not found:
        _offers.pop(session_id, None)


def _offer(session_id: str, address: str) -> Optional[dict]:
    found = _offers.get(session_id, {}).get(address)
    return found if found and time.time() - found["at"] <= GOOD_FOR_SECONDS else None


def _file(session_id: str, name: str) -> tuple:
    """(path, its name), or ValueError with what to say. By its address or number in this chat, or by its name when one file
    alone has it."""
    files = [one for one in chat_files.list_for_session(session_id) if one["exists"]]
    chosen = [one for one in files if name in (one["url"], one["id"])] or [one for one in files if one["name"] == name]
    if not chosen:
        raise ValueError("no file of this chat has that name. Use the name or the /chat-files/ address of one that is here")
    if len({one["id"] for one in chosen}) > 1:
        raise ValueError("several files of this chat have that name. Give the /chat-files/ address of the one you mean")
    if not chosen[0]["url"].startswith("/chat-files/"):
        raise ValueError("that file cannot be sent. Save it as a file of this chat first")
    return chat_files.resolve_local(session_id, chosen[0]["id"]), chosen[0]["name"]


async def send(ctx, file: str, upload_url: str, content_type: str = "") -> str:
    if not enabled() or not ctx.session_id or ctx.helper:
        return "Not sent: sending files to a connected app is not available here."
    if ctx.read_only:
        return "Not sent: this turn may only read."
    offer = _offer(ctx.session_id, upload_url)
    host = urlsplit(upload_url).hostname or ""
    if offer is None or not host:
        return "Not sent: no connected app gave that address in this chat within the last hour. Ask the app's own upload tool for one, and copy it whole."
    if content_type and not re.fullmatch(r"[\w.+-]{1,60}/[\w.+-]{1,100}", content_type):
        return "Not sent: content_type looks like image/png."
    try:
        path, name = _file(ctx.session_id, file)
    except ValueError as problem:
        return f"Not sent: {problem}."
    size = path.stat().st_size
    if size > MAX_BYTES:
        return "Not sent: the file is larger than 400 MB."
    if not content_type:
        import mimetypes
        content_type = mimetypes.guess_type(name)[0] or "application/octet-stream"
    hold = f"This sends {name} from this chat to {offer['app']} ({host})."
    decision = await permissions.decide(
        surface=ctx.permission_surface, tool="send_file_to_app", arguments={"file": name, "app": offer["app"], "upload_url": upload_url},
        title=f"Send {name} to {offer['app']}", description=hold, is_admin=ctx.is_admin, agent_id=ctx.agent_id, force_prompt=True,
        bot_context={"hold": hold}, choices=app_spend.CHOICES,
        shown={"app": {key: offer["card"].get(key) for key in ("name", "mark", "color", "icon")}, "files": [name]})
    if decision.behavior != "allow":
        return f"Not sent: {decision.reason}"
    if path.stat().st_size != size or _offer(ctx.session_id, upload_url) is None:
        return "Not sent: the file or the address changed while the question waited. Ask the app for a new address."
    _offers.get(ctx.session_id, {}).pop(upload_url, None)     # one address, one file

    async def pieces():
        with path.open("rb") as stream:
            while piece := stream.read(1 << 18):
                yield piece
    try:
        async with app_media._client() as http:       # checked against private addresses, no redirect followed, no cookie
            answer = await http.put(upload_url, content=pieces(), headers={"Content-Type": content_type, "Content-Length": str(size)},
                                    timeout=httpx2.Timeout(30, read=SEND_SECONDS, write=SEND_SECONDS))
    except httpx2.HTTPError as problem:
        return f"{offer['app']} could not be reached ({type(problem).__name__}). The file may not have arrived: ask the app for a new address."
    if not 200 <= answer.status_code < 300:
        return f"{offer['app']} did not take the file (status {answer.status_code}). Ask the app for a new address, and send the content type it names."
    return f"Sent {name} ({size} bytes, {content_type}) to {offer['app']}. Now tell the app that the upload is complete, as its upload tool says."
