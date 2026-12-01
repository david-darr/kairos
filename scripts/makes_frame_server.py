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

and the fake UI's chats (s1, s2, ...) are taken as the signed-in person's: they live only in demo/fixtures.js, so
services.chat_live.require_session is replaced for them in this process, and session_manager.get_session names them
"Chat s1" and so on (the gallery shows a make's chat). The data folder is a fresh temp folder.

Unit D (2026-11-30) also mounts the REAL routes/content_trash_routes.py, so Library > Makes deletes and restores through
the real ask, one-time code, describe and act. The desktop shell's secret is made here and printed with the port; the
checks' stand-in shell sends it, as electron/content-trash.js does.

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

from core import chat_makes  # noqa: E402
from core.auth import SINGLE_USER  # noqa: E402
from core.middleware import SecurityHeadersMiddleware  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import content_trash_routes, make_routes  # noqa: E402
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


@app.post("/__test/makes")
def _create(body: dict = Body(...)):
    data, _ = chat_makes.create(body["session_id"], SINGLE_USER, body["type"], body["title"], body["content"],
                                by="Scripted model", language=body.get("language"))
    return chat_makes.summary(data)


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
