"""The real app on a throwaway data folder with two accounts (ana, an admin, and ben, a member), a browser session and a
paired phone for each: what the combined checks scripts/test_gate_09_launch.py and test_gate_12_switch.py start from.
Import this before anything of Kairos: it points the data and vault folders at a temporary folder. The host features are
the ones a new Kairos has. No model, provider or other network is used."""
import contextlib
import logging
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-gate-", dir=tempfile.gettempdir())
DATA = Path(_DATA.name) / "data"
os.environ.update(JARVIS_DATA_DIR=str(DATA), JARVIS_VAULT_DIR=str(Path(_DATA.name) / "vault"), AUTH_ENABLED="true")
for folder in (DATA, Path(_DATA.name) / "vault"):
    folder.mkdir(parents=True, exist_ok=True)

import anyio.from_thread  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import app as kairos  # noqa: E402
from core import phone_devices  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from routes import auth_routes  # noqa: E402

PASSWORDS = {"ana": "ana-password-1", "ben": "ben-password-2"}
BROWSERS, PHONES = {}, {}
_LOOP = contextlib.ExitStack()
_PORTAL = None


class Client(TestClient):
    """A window on the computer Kairos runs on (loopback). A paired phone is told apart by its token, not its address."""
    def __init__(self, *args, **kwargs):
        super().__init__(*args, base_url="http://127.0.0.1:8000", client=("127.0.0.1", 50000), **kwargs)
        self.portal = _PORTAL   # every client runs on one event loop, as the one server does


def browser(name) -> Client:
    client = Client(kairos.app)
    answer = client.post("/api/auth/login", json={"username": name, "password": PASSWORDS[name]})
    assert answer.status_code == 200, answer.text
    return client


def pair(name) -> Client:
    proof = BROWSERS[name].post("/api/auth/reauth", json={"password": PASSWORDS[name]}).json()["proof"]
    started = BROWSERS[name].post("/api/phone/pair/start", headers={"X-Kairos-Reauth": proof})
    assert started.status_code == 200, started.text
    claimed = Client(kairos.app).post("/api/phone/pair/claim", json={"code": started.json()["code"], "device_name": "iPhone"})
    assert claimed.status_code == 200, claimed.text
    return Client(kairos.app, headers={"Authorization": f"Bearer {claimed.json()['token']}"})


def start():
    global _PORTAL
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpx2").setLevel(logging.WARNING)
    _PORTAL = _LOOP.enter_context(anyio.from_thread.start_blocking_portal())
    auth_manager._users, auth_manager._sessions = {"users": {}}, {}
    setup = Client(kairos.app)
    assert setup.post("/api/auth/setup", json={"username": "ana", "password": PASSWORDS["ana"]}).status_code == 200
    assert setup.post("/api/auth/users", json={"username": "ben", "password": PASSWORDS["ben"]}).status_code == 200
    for name in PASSWORDS:
        BROWSERS[name] = browser(name)
    for limits in (phone_devices._codes, phone_devices._claim_tries, auth_routes._reauth_by_address,
                   auth_routes._reauth_by_username):
        limits.clear()
    for name in PASSWORDS:
        PHONES[name] = pair(name)


def finish():
    from core import bot_rooms_store, session_manager_store
    from services.forge_apps import forge_apps
    forge_apps.shutdown()
    _LOOP.close()
    bot_rooms_store.close()
    session_manager_store.close()
    for logger in [logging.getLogger()] + [logging.getLogger(n) for n in logging.root.manager.loggerDict]:
        for handler in list(getattr(logger, "handlers", [])):
            if isinstance(handler, logging.FileHandler):
                handler.close()
                logger.removeHandler(handler)
