"""The REAL Makes routes for the Electron UI checks (Makes unit B fix pass, review M3, 2026-11-29).

scripts/ui-smoke.cjs starts this and forwards every /api/makes/* request to it, keeping the Host header, so the app
under test loads each app's page from the real routes/make_routes.py through the real core/middleware.py: the real
frame_document, CSP and sandbox header, X-Frame-Options and owner checks. Only the test helpers below are not the
app's own:

    POST /__test/makes                 {session_id, type, title, content, language?} -> the make (core/chat_makes.create)
    POST /__test/makes/{id}/versions   {session_id, content}                         -> the new version (chat_makes.update)
    POST /__test/makes/{id}/delete     a make removed outright (the checks' own scratch makes)
    POST /__test/reset                 every make and the trash removed (Makes unit D's gallery checks start clean)
    GET  /__test/sessions/{id}         a chat this server made (a remix's), with its messages
    POST /__test/api-drafts            {provider, output?, chunk?}                   -> an API model's make_draft packets, from
                                       the REAL streamed tool loop on a fixture stream (scripts/api_stream_fixture.py)
    POST /__test/drafts                {name, arguments, pieces, output, stop?}      -> the make_draft packets the REAL
                                       encoder (core/make_drafts.py) makes of those arguments written in that many pieces
                                       (Makes unit C: scripts/makes-stream-checks.cjs broadcasts them in order)

and the fake UI's chats (s1, s2, ...) are taken as the signed-in person's: they live only in demo/fixtures.js, so
services.chat_live.require_session is replaced for them in this process, and session_manager.get_session names them
"Chat s1" and so on (the gallery shows a make's chat). The data folder is a fresh temp folder.

Unit D (2026-11-30) also mounts the REAL routes/content_trash_routes.py, so Library > Makes deletes and restores through
the real ask, one-time code, describe and act. The desktop shell's secret is made here and printed with the port; the
checks' stand-in shell sends it, as electron/content-trash.js does.

Share build (2026-12-13) mounts the REAL routes/share_manage_routes.py (a make's People and Link) and
routes/shared_with_me_routes.py (Shared with you); this server has no Kairos address, so both say where to set it up.

Run: .venv\\Scripts\\python.exe -X utf8 scripts\\makes_frame_server.py --port 0   (prints {"port": N, "desktop": secret} when ready)
"""
import argparse
import json
import os
import secrets
import shutil
import socket
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory  # noqa: E402

_fixture = TestDataDirectory(prefix="jarvis-makes-ui-")
os.environ["JARVIS_DATA_DIR"] = str(Path(_fixture.name))
DESKTOP_SECRET = secrets.token_urlsafe(24)
os.environ["JARVIS_DESKTOP_SECRET"] = DESKTOP_SECRET   # read (and taken out) by routes/bot_approval_routes.py at import

import uvicorn  # noqa: E402
from fastapi import Body, FastAPI  # noqa: E402

from core import chat_makes, make_drafts  # noqa: E402
from core.auth import SINGLE_USER, auth_manager  # noqa: E402
from core.middleware import SecurityHeadersMiddleware  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import content_trash_routes, make_routes, share_manage_routes, shared_with_me_routes  # noqa: E402
from services import chat_live  # noqa: E402

_real_require_session = chat_live.require_session


def _fixture_session(session_id, user):
    """The fake UI's chats (demo/fixtures.js) belong to the single local person; any other id goes to the real check."""
    if session_id.startswith("s") and len(session_id) <= 4 and user == SINGLE_USER:
        return {"id": session_id, "owner_user": SINGLE_USER}
    return _real_require_session(session_id, user)


chat_live.require_session = _fixture_session
_real_get_session = session_manager.get_session


def _fixture_get_session(session_id):
    """The fake UI's chats by name (Library > Makes shows each make's chat); a chat made here (a remix) is the real one."""
    if isinstance(session_id, str) and session_id.startswith("s") and len(session_id) <= 4:
        return {"id": session_id, "owner_user": SINGLE_USER, "title": f"Chat {session_id}", "messages": []}
    return _real_get_session(session_id)


session_manager.get_session = _fixture_get_session

app = FastAPI()
app.add_middleware(SecurityHeadersMiddleware)
app.include_router(make_routes.router)
app.include_router(content_trash_routes.router)
# Share build (2026-12-13): the Share sheet's People and Link, and Library > Makes > Shared with you, on the real routes.
app.include_router(share_manage_routes.router)
app.include_router(shared_with_me_routes.router)


_share_real = {}


@app.post("/__test/share-demo")
def _share_demo(body: dict = Body(...)):
    """Share build (2026-12-13), for screenshots of the filled-in states: on, this server has a Kairos address and a mail
    account that can send (nothing is sent), and the other Kairos behind a shared link is a scripted stand-in that
    shares one document ("Trip planner", from Maya, editable) and takes code 123456. Off puts the real ones back."""
    import httpx
    from core import share_mail, share_service, shared_with_me
    if not _share_real:
        _share_real.update(address=share_service.address, status=share_mail.status, send=share_mail.send, transport=shared_with_me._transport)
    if not body.get("on"):
        share_service.address, share_mail.status, share_mail.send = _share_real["address"], _share_real["status"], _share_real["send"]
        shared_with_me._transport = _share_real["transport"]
        shared_with_me.CHECK_DNS = True
        return {"on": False}
    origin = "https://you-demo.kairos-agents.com"
    share_service.address = lambda scope=None: {"configured": True, "origin": origin, "live": True, "message": None, "where": "Settings > Remote access"}
    share_mail.status = lambda user: {"can_send": True, "from": "you@example.com", "accounts": ["gmail"]}

    async def _send(*args, **kwargs):
        return "you@example.com"
    share_mail.send = _send
    doc = {"version": 3, "title": "Trip planner", "type": "document", "role": "editor", "expires": None,
           "content": "# Trip planner\n\nThree days in Lisbon.\n\n- Flights booked\n- Hotel: two nights in Alfama\n- Day 2: Sintra\n"}

    def peer(request):
        path = request.url.path
        if path == "/s/a/request-code":
            return httpx.Response(200, json={"sent_to": "j***@example.com", "sharer": "Maya"})
        if path == "/s/a/verify-code":
            code = json.loads(request.content or b"{}").get("code")
            if code != "123456":
                return httpx.Response(403, json={"detail": "That code is not right. 4 tries left."})
            return httpx.Response(200, json={"key": "k" * 43, "kind": "make", "role": "editor", "title": "Trip planner", "sharer": "Maya", "expires": None})
        if path == "/s/a/item":
            return httpx.Response(200, json=doc)
        if path == "/s/a/edit":
            sent = json.loads(request.content or b"{}")
            doc.update(version=doc["version"] + 1, content=sent.get("content", doc["content"]))
            return httpx.Response(200, json=doc)
        return httpx.Response(200, json={"ok": True})
    shared_with_me._transport = httpx.MockTransport(peer)
    shared_with_me.CHECK_DNS = False   # the stand-in's made-up name resolves nowhere
    return {"on": True}


@app.post("/__test/makes")
def _create(body: dict = Body(...)):
    # owner: another account's make (a make made in another session, or before accounts were on), for the Select checks.
    data, _ = chat_makes.create(body["session_id"], body.get("owner") or SINGLE_USER, body["type"], body["title"], body["content"],
                                by="Scripted model", language=body.get("language"))
    return chat_makes.summary(data)


_real_is_admin = auth_manager.is_admin


@app.post("/__test/admin")
def _admin(body: dict = Body(...)):
    """Whether the signed-in local person is an admin (they are, on a real install with accounts off), for the checks of
    what a person who is not the owner and not an admin can do."""
    auth_manager.is_admin = _real_is_admin if body.get("admin", True) else (lambda username: False)
    return {"admin": bool(body.get("admin", True))}


@app.post("/__test/makes/{make_id}/versions")
def _version(make_id: str, body: dict = Body(...)):
    result = chat_makes.update(make_id, body["session_id"], text=body["content"], by="Scripted model")
    return {"version": result["version"]}


@app.post("/__test/makes/{make_id}/delete")
def _delete(make_id: str):
    chat_makes.delete(make_id)
    return {"ok": True}


@app.post("/__test/reset")
def _reset():
    root = Path(chat_makes.makes_dir())
    shutil.rmtree(root, ignore_errors=True)
    shutil.rmtree(root.parent / "trash" / "makes", ignore_errors=True)
    return {"ok": True}


@app.get("/__test/sessions/{session_id}")
def _session(session_id: str):
    return _real_get_session(session_id) or {}


@app.post("/__test/drafts")
def _drafts(body: dict = Body(...)):
    """The packets for one call: start, one text packet per piece (the clock moves past the throttle each time), then
    written and done; or, with stop, cut off after `stop` pieces and dropped, as a stopped turn ends."""
    clock = [0.0]

    def tick():
        clock[0] += 1.0
        return clock[0]
    drafts = make_drafts.Drafts(tick)
    name, raw = body["name"], json.dumps(body["arguments"])
    count = max(1, int(body.get("pieces") or 20))
    size = -(-len(raw) // count)
    parts = [raw[i:i + size] for i in range(0, len(raw), size)]
    packets = drafts.feed(body.get("call_id") or "call-1", name, "")
    stop = body.get("stop")
    for index, part in enumerate(parts):
        if stop is not None and index >= stop:
            return packets + drafts.drop_all()
        packets += drafts.feed(body.get("call_id") or "call-1", name, part)
    packets += drafts.written(body.get("call_id") or "call-1")
    return packets + drafts.finished(body.get("call_id") or "call-1", True, body.get("output") or "")


@app.post("/__test/api-drafts")
async def _api_drafts(body: dict = Body(...)):
    """The packets an API model's make gives (2026-12-02): the REAL tool loop (core/providers/openai_compatible.py)
    streams one `provider` fixture turn from scripts/fixtures/api_tool_streams.json off a fake server (no network),
    and its tool_input, tool started and finished events become packets as services/chat_service.py and chat_live do.
    Returns {packets, content}: the make_create call's packets, and what its content should read."""
    from core import runs
    from scripts.api_stream_fixture import FIXTURES, MAKE, REPLIES, FakeServer, run_turn
    clock = [0.0]

    def tick():
        clock[0] += 1.0
        return clock[0]
    drafts = make_drafts.Drafts(tick)
    replies = {**REPLIES, "make_create": body.get("output") or REPLIES["make_create"]}
    server = FakeServer(body["provider"], chunk=int(body.get("chunk") or 64))
    events, _, _ = await run_turn(server, {"ok": True}, replies=replies)
    packets, drafted = [], set()
    for event in events:
        call_id = event.data.get("id") if isinstance(event.data, dict) else None
        if event.kind is runs.EventKind.TOOL_INPUT:
            drafted.add(call_id)
            packets += drafts.feed(call_id, event.data["name"], event.data["fragment"])
        elif call_id in drafted and event.kind is runs.EventKind.TOOL_STARTED:
            packets += drafts.written(call_id)
        elif call_id in drafted and event.kind is runs.EventKind.TOOL_FINISHED:
            packets += drafts.finished(call_id, bool(event.data.get("ok")), event.data.get("output") or "")
    assert len(server.stream_requests()) == 2, "both rounds were streamed"
    return {"packets": packets, "content": MAKE["content"], "title": MAKE["title"], "model": FIXTURES[body["provider"]]["model"]}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=0)
    port = parser.parse_args().port
    sock = socket.socket()
    sock.bind(("127.0.0.1", port))
    sock.listen(128)   # connections wait in the queue until uvicorn takes the socket, so a caller may connect at once
    print(json.dumps({"port": sock.getsockname()[1], "desktop": DESKTOP_SECRET}), flush=True)
    uvicorn.Server(uvicorn.Config(app, log_level="warning")).run(sockets=[sock])


if __name__ == "__main__":
    main()
