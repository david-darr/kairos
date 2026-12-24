"""Which addresses are pages of the app (routes plan, 2026-12-09).

Every page and item has its own address (/calendar, /chats/<id>, /library/makes/<id>; static/js/routes.js owns the
table), so a reload or a remote browser stays where it was. The server does not know the table: any GET that is not
under a reserved prefix and does not look like a file is the app page, and the page itself sends an unknown address
to Home with a note. The reserved prefixes keep their real answers, so /api/nope is still a JSON 404 and
/static/nope.js a plain 404. scripts/app-page-policy.cjs mirrors this for the test servers.
"""
from __future__ import annotations

import json
from pathlib import Path

# Server paths that are never the app page. A path equal to one of these, or under it, keeps its own routes and 404s.
# One list for the server, the desktop app, the service worker and the test servers: static/reserved-paths.json.
RESERVED_PREFIXES = tuple(json.loads((Path(__file__).resolve().parents[1] / "static" / "reserved-paths.json")
                                     .read_text(encoding="utf-8"))["prefixes"])
MAX_PATH = 600


def is_app_page_path(path: str) -> bool:
    """True for "/" and every address the app page answers: not reserved, not file-like (a dot in the last
    segment: favicon.ico, robots.txt, a .map), no backslash or control character, not protocol-relative."""
    if path == "/":
        return True
    if not isinstance(path, str) or not path.startswith("/") or path.startswith("//") or len(path) > MAX_PATH:
        return False
    if any(c == "\\" or ord(c) < 32 or ord(c) == 127 for c in path):
        return False
    for prefix in RESERVED_PREFIXES:
        if path == prefix or path.startswith(prefix + "/"):
            return False
    last = path.rstrip("/").rsplit("/", 1)[-1]
    return "." not in last
