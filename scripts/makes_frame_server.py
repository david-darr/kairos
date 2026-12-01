"""The REAL Makes routes for the Electron UI checks (Makes unit B fix pass, review M3, 2026-11-29).

scripts/ui-smoke.cjs starts this and forwards every /api/makes/* request to it, keeping the Host header, so the app
under test loads each app's page from the real routes/make_routes.py through the real core/middleware.py: the real
frame_document, CSP and sandbox header, X-Frame-Options and owner checks. Only the test helpers below are not the
app's own:

    POST /__test/makes                 {session_id, type, title, content, language?} -> the make (core/chat_makes.create)
    POST /__test/makes/{id}/versions   {session_id, content}                         -> the new version (chat_makes.update)
    POST /__test/drafts                {name, arguments, pieces, output, stop?}      -> the make_draft packets the REAL
                                       encoder (core/make_drafts.py) makes of those arguments written in that many pieces
                                       (Makes unit C: scripts/makes-stream-checks.cjs broadcasts them in order)

and the fake UI's chats (s1, s2, ...) are taken as the signed-in person's: they live only in demo/fixtures.js, so
services.chat_live.require_session is replaced for them in this process. The data folder is a fresh temp folder.

Run: .venv\\Scripts\\python.exe -X utf8 scripts\\makes_frame_server.py --port 0   (prints {"port": N} when ready)
"""
import argparse
import json
import os
import socket
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory  # noqa: E402

_fixture = TestDataDirectory(prefix="jarvis-makes-ui-")
os.environ["JARVIS_DATA_DIR"] = str(Path(_fixture.name))

import uvicorn  # noqa: E402
from fastapi import Body, FastAPI  # noqa: E402

from core import chat_makes, make_drafts  # noqa: E402
from core.auth import SINGLE_USER  # noqa: E402
from core.middleware import SecurityHeadersMiddleware  # noqa: E402
from routes import make_routes  # noqa: E402
from services import chat_live  # noqa: E402

_real_require_session = chat_live.require_session


def _fixture_session(session_id, user):
    """The fake UI's chats (demo/fixtures.js) belong to the single local person; any other id goes to the real check."""
    if session_id.startswith("s") and len(session_id) <= 4 and user == SINGLE_USER:
        return {"id": session_id, "owner_user": SINGLE_USER}
    return _real_require_session(session_id, user)


chat_live.require_session = _fixture_session

app = FastAPI()
app.add_middleware(SecurityHeadersMiddleware)
app.include_router(make_routes.router)


@app.post("/__test/makes")
def _create(body: dict = Body(...)):
    data, _ = chat_makes.create(body["session_id"], SINGLE_USER, body["type"], body["title"], body["content"],
                                by="Scripted model", language=body.get("language"))
    return chat_makes.summary(data)


@app.post("/__test/makes/{make_id}/versions")
def _version(make_id: str, body: dict = Body(...)):
    result = chat_makes.update(make_id, body["session_id"], text=body["content"], by="Scripted model")
    return {"version": result["version"]}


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


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=0)
    port = parser.parse_args().port
    sock = socket.socket()
    sock.bind(("127.0.0.1", port))
    print(json.dumps({"port": sock.getsockname()[1]}), flush=True)
    uvicorn.Server(uvicorn.Config(app, log_level="warning")).run(sockets=[sock])


if __name__ == "__main__":
    main()
