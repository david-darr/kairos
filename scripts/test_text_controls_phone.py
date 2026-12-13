"""A header change typed on the iPhone reaches the iPhone the way it already listens (specs/phone-api.md,
kairos-ios docs/PHONE-API.md): the live stream's `started` and `update` packets for the chat, then the chat read
again with GET /api/sessions/{id}, whose permission_mode and model fields the phone's header shows.

Runs the real app with accounts on, against a throwaway data folder, signed in with a paired phone's token.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_text_controls_phone.py
"""
import logging
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory  # noqa: E402

_DATA = TemporaryDirectory(prefix="kairos-text-controls-phone-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
os.environ["AUTH_ENABLED"] = "true"
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

from fastapi.testclient import TestClient  # noqa: E402

import app as kairos  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import chat_live, chat_service  # noqa: E402

PASSWORDS = {"ana": "ana-password-1", "ben": "ben-password-2"}
BROWSERS = {}
QWEN = {"id": "qwen", "name": "Ollama", "kind": "local", "model": "qwen3:8b"}


def browser(name):
    client = TestClient(kairos.app, client=("testclient", 50000))
    r = client.post("/api/auth/login", json={"username": name, "password": PASSWORDS[name]})
    assert r.status_code == 200, r.text
    return client


def pair(name):
    proof = BROWSERS[name].post("/api/auth/reauth", json={"password": PASSWORDS[name]})
    assert proof.status_code == 200, proof.text
    started = BROWSERS[name].post("/api/phone/pair/start", headers={"X-Kairos-Reauth": proof.json()["proof"]})
    assert started.status_code == 200, started.text
    claimed = TestClient(kairos.app).post("/api/phone/pair/claim", json={
        "code": started.json()["code"], "device_name": "iPhone", "device_model": "iPhone17,1", "app_version": "0.1.0"})
    assert claimed.status_code == 200, claimed.text
    return TestClient(kairos.app, headers={"Authorization": f"Bearer {claimed.json()['token']}"}, client=("testclient", 50000))


def setUpModule():
    auth_manager._users = {"users": {}}
    auth_manager._sessions = {}
    setup = TestClient(kairos.app)
    assert setup.post("/api/auth/setup", json={"username": "ana", "password": PASSWORDS["ana"]}).status_code == 200
    assert setup.post("/api/auth/users", json={"username": "ben", "password": PASSWORDS["ben"]}).status_code == 200
    BROWSERS["ana"], BROWSERS["ben"] = browser("ana"), browser("ben")


def tearDownModule():
    from services.content_studio import close_all
    close_all()
    from core import bot_rooms_store
    bot_rooms_store.close()
    for logger in [logging.getLogger()] + [logging.getLogger(n) for n in logging.root.manager.loggerDict]:
        for handler in list(getattr(logger, "handlers", [])):
            if isinstance(handler, logging.FileHandler):
                handler.close()
                logger.removeHandler(handler)


class PhoneSeesTheChange(unittest.TestCase):
    def setUp(self):
        from core import phone_devices
        from routes import auth_routes
        phone_devices._codes.clear()
        phone_devices._claim_tries.clear()
        auth_routes._login_by_address.clear()
        auth_routes._login_by_username.clear()
        self.phone = pair("ana")
        self.session_id = BROWSERS["ana"].post("/api/sessions", json={"title": "New Chat"}).json()["id"]
        # New admin chats start on Full access (2026-12-12); this suite types the raise from Supervised.
        session_manager.set_permission_mode(self.session_id, "base")
        self.viewer, _ = chat_live.subscribe()
        self.addCleanup(chat_live.unsubscribe, self.viewer)
        self.addCleanup(chat_live._runs.clear)
        self.addCleanup(chat_service._busy.clear)

    def seen_by(self, user):
        """What `user`'s live stream carries for this chat (GET /api/chat/live/events filters the same way)."""
        packets = []
        while not self.viewer.empty():
            packet = chat_live.visible_packet(self.viewer.get_nowait(), user)
            if packet and packet.get("sessionId") == self.session_id:
                packets.append(packet)
        return packets

    def test_a_permission_change_typed_on_the_phone_reaches_the_phones_stream_and_its_chat_read(self):
        sent = self.phone.post("/api/chat/live", json={"session_id": self.session_id, "message": "change chat permission to auto",
                                                       "request_id": "phone-1"})
        self.assertEqual(sent.status_code, 200, sent.text)
        self.assertIn("turn_id", sent.json(), "the phone's send answer has the shape it decodes (ChatStartDTO)")
        packets = self.seen_by("ana")
        self.assertEqual([(p["type"], p.get("changes", {}).get("status")) for p in packets],
                         [("started", None), ("chunk", None), ("update", None), ("update", "done")])
        self.assertTrue(all((p.get("turnId") or p["run"]["turnId"]) == sent.json()["turn_id"] for p in packets))
        # Words alone never raise (security review H4): the line asks for the confirm, which on the phone is the
        # header's own route (specs/phone-api.md). The phone reads the chat again when a turn ends.
        chat = self.phone.get(f"/api/sessions/{self.session_id}").json()
        self.assertEqual(chat["permission_mode"], "base")
        self.assertEqual(sent.json()["text_control"]["confirm"], "auto")
        line = chat["messages"][-1]
        self.assertEqual((line["role"], line["display_only"], line["kind"]), ("assistant", True, "text_control"))
        self.assertEqual(line["text_control"]["confirm"], "auto", "the saved line carries the confirm for the phone to draw")
        self.assertIn("Switch to Full access", line["content"])
        # A retried send (the phone lost the answer) changes nothing twice.
        again = self.phone.post("/api/chat/live", json={"session_id": self.session_id, "message": "change chat permission to auto",
                                                        "request_id": "phone-1"})
        self.assertEqual(again.json()["turn_id"], sent.json()["turn_id"])
        self.assertEqual(len(self.phone.get(f"/api/sessions/{self.session_id}").json()["messages"]), 2)
        # The confirm: the same route as the header's permission control.
        confirmed = self.phone.post(f"/api/sessions/{self.session_id}/permission-mode", json={"mode": "auto"})
        self.assertEqual(confirmed.status_code, 200, confirmed.text)
        # The desktop's browser session sees the same saved state.
        self.assertEqual(BROWSERS["ana"].get(f"/api/sessions/{self.session_id}").json()["permission_mode"], "auto")
        lowered = self.phone.post("/api/chat/live", json={"session_id": self.session_id, "message": "switch to supervised"})
        self.assertEqual(lowered.json()["text_control"]["line"], "Permission set to Supervised.")
        self.assertEqual(self.phone.get(f"/api/sessions/{self.session_id}").json()["permission_mode"], "base")

    def test_a_phone_that_names_no_card_cannot_approve_in_words(self):
        """The iPhone app today sends no approval_id: a "yes" while an approval waits answers nothing (review H2)."""
        from core import permissions
        with patch.object(chat_live, "is_processing", return_value=True), \
                patch.object(permissions, "pending_for", return_value=[{"id": "p-1", "kind": "permission", "title": "Run ls",
                                                                         "choices": [{"id": "once", "behavior": "allow", "scope": "once"}]}]), \
                patch.object(permissions, "answer", return_value=True) as answered:
            unnamed = self.phone.post("/api/chat/live", json={"session_id": self.session_id, "message": "yes"})
            self.assertEqual(unnamed.status_code, 409, unnamed.text)
            answered.assert_not_called()
            named = self.phone.post("/api/chat/live", json={"session_id": self.session_id, "message": "yes", "approval_id": "p-1"})
            self.assertEqual(named.status_code, 200, named.text)
            self.assertEqual(named.json()["text_control"]["outcome"], "allow")
            answered.assert_called_once_with("p-1", "once", "ana", via="text")

    def test_a_model_change_typed_on_the_phone_is_what_the_phone_reads_back(self):
        with patch("core.model_endpoints.list_endpoints", return_value=[QWEN]), \
                patch("core.model_endpoints.get_endpoint", side_effect=lambda i: QWEN if i == "qwen" else None), \
                patch.object(chat_service, "close_session_brain", AsyncMock()):
            sent = self.phone.post("/api/chat/live", json={"session_id": self.session_id, "message": "change model to qwen"})
        self.assertEqual(sent.status_code, 200, sent.text)
        self.assertEqual(sent.json()["text_control"]["line"], "Model changed to qwen3:8b on Ollama.")
        self.assertEqual(self.phone.get(f"/api/sessions/{self.session_id}").json()["model_endpoint_id"], "qwen")
        self.assertEqual([p["type"] for p in self.seen_by("ana")], ["started", "chunk", "update", "update"])

    def test_another_accounts_phone_neither_changes_nor_sees_the_chat(self):
        ben = pair("ben")
        refused = ben.post("/api/chat/live", json={"session_id": self.session_id, "message": "change chat permission to auto"})
        self.assertEqual(refused.status_code, 404)
        self.assertEqual(self.phone.get(f"/api/sessions/{self.session_id}").json()["permission_mode"], "base")
        self.phone.post("/api/chat/live", json={"session_id": self.session_id, "message": "change chat permission to auto"})
        self.assertEqual(self.seen_by("ben"), [], "ben's stream carries nothing of ana's chat")


if __name__ == "__main__":
    unittest.main(verbosity=2)
