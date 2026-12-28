"""Combined check 12: an account switched while a call, the usage inspector, a bot's draft and a Studio preview are open.
The server's half, on one window that holds both accounts' sign-ins: what was open answers nothing to the other account,
and whoever comes back is the account it says, with the role it has now. The page's half is test_gate_12_switch.cjs; the
live connections and the sweep of every route are in test_account_switcher.py. No model, sound or other network is used.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_gate_12_switch.py
"""
import io
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import gate_support as gate

from PIL import Image

from core.auth import SESSION_COOKIE_NAME, auth_manager
from services import agent_calls

SWITCH = {"X-Kairos-Switch": "1"}
MARK = "ANA-ONLY-7319"


def setUpModule():
    gate.start()


def tearDownModule():
    gate.finish()


def picture():
    out = io.BytesIO()
    Image.new("RGB", (8, 8), (200, 120, 40)).save(out, "PNG")
    return out.getvalue()


class Switch(unittest.TestCase):
    own = None   # what ana has open; made once, read by every test

    def setUp(self):
        self.window = gate.browser("ben")
        self.sign_in("ana")   # both accounts are signed in here; ana is the one open

    def sign_in(self, name):
        answer = self.window.post("/api/auth/login", json={"username": name, "password": gate.PASSWORDS[name]})
        self.assertEqual(answer.status_code, 200, answer.text)

    def switch(self, name):
        return self.window.post("/api/auth/switch", json={"username": name}, headers=SWITCH)

    def who(self):
        return self.window.get("/api/auth/status").json()

    def made(self, path, body, **more):
        answer = self.window.post(path, json=body, **more)
        self.assertLess(answer.status_code, 300, f"{path}: {answer.text[:300]}")
        return answer.json()

    def open_everything(self):
        """Ana's call in a chat, her bot and budget, and a Studio video with a picture in it."""
        if Switch.own:
            return Switch.own
        chat = self.made("/api/sessions", {"title": f"{MARK} chat"})["id"]
        with patch.object(agent_calls, "_new_conversation", return_value=object()):
            call = self.made("/api/agent-calls", {"parent_id": chat, "agent_id": "", "endpoint_id": "claude-cli"})["id"]
        bot = self.made("/api/agents", {"name": f"{MARK} bot", "role": MARK, "instructions": MARK})
        bot = bot.get("agent", bot)["id"]
        self.assertEqual(self.window.put("/api/bot-usage/budget", json={"monthly_usd": 7319, "warn_percent": 61}).status_code, 200)
        video = self.made("/api/videos", {"title": f"{MARK} video", "look": "sport",
                                           "beats": [{"id": "one", "kind": "title", "bars": 1, "text": MARK}]})["id"]
        asset = self.window.post(f"/api/videos/{video}/assets", files={"file": ("a.png", picture(), "image/png")})
        self.assertEqual(asset.status_code, 200, asset.text)
        Switch.own = {"chat": chat, "call": call, "bot": bot, "video": video, "asset": asset.json()["asset"].rsplit("/", 1)[-1]}
        return Switch.own

    def reads(self, own):
        return {
            "call": f"/api/agent-calls/{own['call']}",
            "calls waiting": f"/api/agent-calls/pending/{own['chat']}",
            "chat": f"/api/sessions/{own['chat']}",
            "chat usage": f"/api/sessions/{own['chat']}/usage",
            "chat context": f"/api/sessions/{own['chat']}/context",
            "inspector": f"/api/sessions/{own['chat']}/context/inspect",
            "bot": f"/api/agents/{own['bot']}",
            "video": f"/api/videos/{own['video']}",
            "video player": f"/api/videos/{own['video']}/player",
            "video picture": f"/api/videos/{own['video']}/assets/{own['asset']}",
            "video sounds": f"/api/videos/{own['video']}/audio",
        }

    def test_what_was_open_answers_nothing_to_the_other_account(self):
        own = self.open_everything()
        before = {name: self.window.get(path) for name, path in self.reads(own).items()}
        for name in before:
            self.assertEqual(before[name].status_code, 200, f"{name} opens for ana: {before[name].text[:200]}")
        self.assertEqual(self.switch("ben").status_code, 200)
        self.assertEqual(self.who()["username"], "ben")
        for name, path in self.reads(own).items():
            with self.subTest(read=name):
                answer = self.window.get(path)
                self.assertIn(answer.status_code, (403, 404), answer.text[:200])
                self.assertNotIn(MARK, answer.text)
        for path in ("/api/sessions", "/api/agents", "/api/videos", "/api/models/quotas", "/api/bot-usage/summary",
                     "/api/bot-usage/budget", "/api/chat/live/snapshot", "/api/bot-attention/inbox"):
            with self.subTest(list=path):
                answer = self.window.get(path)
                self.assertEqual(answer.status_code, 200, answer.text[:200])
                self.assertNotIn(MARK, answer.text)
                self.assertNotIn("7319", answer.text)
        self.assertNotEqual(self.window.get("/api/bot-usage/budget").json().get("warn_percent"), 61)

    def test_the_call_left_behind_takes_nothing_from_the_other_account(self):
        own = self.open_everything()
        self.assertEqual(self.switch("ben").status_code, 200)
        call = f"/api/agent-calls/{own['call']}"
        for path, body in ((f"{call}/turn", {"request_id": "r" * 32, "text": "hello"}), (f"{call}/end", {}),
                           (f"{call}/interrupt", {}), (f"{call}/typed", {"text": "hello"})):
            with self.subTest(path=path):
                answer = self.window.post(path, json=body)
                self.assertEqual(answer.status_code, 404, answer.text[:200])
        self.assertEqual(self.switch("ana").status_code, 200)
        back = self.window.get(call).json()
        self.assertFalse(back.get("ended"), "ben could not end ana's call")
        self.assertEqual(back.get("messages") or [], [], "and nothing was said in it")

    def test_the_session_that_was_open_answers_nothing_after_the_switch(self):
        own = self.open_everything()
        old = self.window.cookies.get(SESSION_COOKIE_NAME)
        self.assertEqual(self.switch("ben").status_code, 200)
        late = gate.Client(gate.kairos.app)   # a request of the old page that arrives late
        late.cookies.set(SESSION_COOKIE_NAME, old)
        for name, path in self.reads(own).items():
            with self.subTest(read=name):
                answer = late.get(path)
                self.assertIn(answer.status_code, (401, 403, 404), answer.text[:200])
                self.assertNotIn(MARK, answer.text)

    def test_coming_back_opens_it_again_for_its_owner(self):
        own = self.open_everything()
        self.assertEqual(self.switch("ben").status_code, 200)
        self.assertEqual(self.switch("ana").status_code, 200)
        self.assertEqual((self.who()["username"], self.who()["is_admin"]), ("ana", True))
        for name in self.reads(own):
            self.assertEqual(self.window.get(self.reads(own)[name]).status_code, 200, name)
        self.assertEqual(self.window.get("/api/bot-usage/budget").json()["warn_percent"], 61)

    def test_the_role_is_read_again_on_the_way_back(self):
        self.assertEqual(self.window.get("/api/auth/users").status_code, 200, "ana manages accounts")
        self.assertEqual(self.switch("ben").status_code, 200)
        self.assertEqual(self.window.get("/api/auth/users").status_code, 403, "ben never got ana's role")
        auth_manager.set_admin("ben", True)
        self.addCleanup(auth_manager.set_admin, "ben", False)
        auth_manager.set_admin("ana", False)
        self.addCleanup(auth_manager.set_admin, "ana", True)
        self.assertEqual(self.switch("ana").status_code, 200)
        self.assertEqual((self.who()["username"], self.who()["is_admin"]), ("ana", False))
        self.assertEqual(self.window.get("/api/auth/users").status_code, 403, "no longer an admin, so no longer let in")

    def test_an_account_whose_password_changed_meanwhile_needs_it_on_the_way_back(self):
        self.assertEqual(self.switch("ben").status_code, 200)
        other = gate.browser("ana")
        proof = other.post("/api/auth/reauth", json={"password": gate.PASSWORDS["ana"]}).json()["proof"]
        changed = other.post("/api/auth/password", json={"new_password": "ana-password-new-9"},
                             headers={"X-Kairos-Reauth": proof})
        self.assertEqual(changed.status_code, 200, changed.text)
        self.addCleanup(auth_manager.change_password, "ana", gate.PASSWORDS["ana"])
        answer = self.switch("ana")
        self.assertIn(answer.status_code, (401, 403, 404), answer.text)
        self.assertEqual(self.who()["username"], "ben", "ben stays open")


if __name__ == "__main__":
    unittest.main(verbosity=2)
