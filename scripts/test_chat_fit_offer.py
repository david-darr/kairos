"""Audit row 19 (Token §4): when the next message cannot fit, offer a split or a choice of references
(services/chat_fit_offer.py, POST /api/sessions/{id}/context/fit, host feature fit_offer).
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_chat_fit_offer.py
"""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-fit-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ.pop("AUTH_ENABLED", None)
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import httpx  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from core import host_features, model_endpoints  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import session_routes  # noqa: E402
from services import chat_fit_offer as fit  # noqa: E402

app = FastAPI()
app.include_router(session_routes.router)
API = {"id": "api-fit", "kind": "api", "name": "Api", "model": "gpt-test", "base_url": "http://x"}


class Pure(unittest.TestCase):
    def test_a_message_that_fits_offers_nothing(self):
        out = fit.offer(8000, 1000, "short question", [])
        self.assertEqual((out["fits"], out["choices"]), (True, []))

    def test_an_unknown_window_says_nothing_about_fit(self):
        self.assertIsNone(fit.offer(0, 0, "x" * 100)["fits"])

    def test_a_long_message_is_offered_a_split_at_paragraph_ends(self):
        text = "\n\n".join(f"Paragraph {i}. " + "word " * 200 for i in range(12))
        out = fit.offer(4000, 3000, text)
        self.assertFalse(out["fits"])
        split = next(c for c in out["choices"] if c["kind"] == "split")
        self.assertGreater(split["parts"], 1)
        self.assertTrue(all(n <= (4000 - 3000) * 4 for n in split["each_chars"]))
        pieces = fit._parts(text, 4000)
        self.assertEqual(" ".join(" ".join(pieces).split()), " ".join(text.split()), "no word is lost in a split")

    def test_references_are_offered_smallest_first_and_the_person_chooses(self):
        refs = [{"id": "big", "chars": 40000}, {"id": "small", "chars": 400}, {"id": "mid", "chars": 4000}]
        out = fit.offer(3000, 1000, "Please compare these.", refs)
        pick = next(c for c in out["choices"] if c["kind"] == "pick_references")
        self.assertEqual(pick["keep"], ["small", "mid"])
        self.assertEqual(pick["leave_out"], ["big"])
        self.assertTrue(pick["fits_then"])

    def test_references_that_leave_no_room_say_to_pick_first(self):
        out = fit.offer(3000, 2900, "hello", [{"id": "r", "chars": 100000}])
        split = next(c for c in out["choices"] if c["kind"] == "split")
        self.assertIsNone(split["parts"])


class Route(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

    async def post(self, flag):
        sid = session_manager.create_session("fit")["id"]
        session_manager.set_model_endpoint(sid, API["id"])
        state = {"capacity_tokens": 4000, "used_tokens": 3500, "percent": 87}
        with patch.object(host_features, "enabled", lambda n: flag and n == "fit_offer"), \
                patch.object(model_endpoints, "get_endpoint", return_value=API), \
                patch.object(session_routes, "_display_context", return_value=state):
            return await self.client.post(f"/api/sessions/{sid}/context/fit", json={"text": "word " * 3000, "references": []})

    async def test_off_the_route_is_not_there(self):
        self.assertEqual((await self.post(False)).status_code, 404)

    async def test_on_it_offers_a_split_and_changes_nothing(self):
        response = await self.post(True)
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertFalse(body["fits"])
        self.assertEqual(body["choices"][0]["kind"], "split")
        self.assertTrue(body["estimated"])
        self.assertNotIn("texts", body["choices"][0], "the pieces themselves only when asked for")

    async def ask(self, sid, state, **body):
        with patch.object(host_features, "enabled", lambda n: n == "fit_offer"), \
                patch.object(model_endpoints, "get_endpoint", return_value=API), \
                patch.object(session_routes, "_display_context", return_value=state):
            return (await self.client.post(f"/api/sessions/{sid}/context/fit", json=body)).json()

    async def test_the_pieces_come_whole_and_in_order_when_asked_for(self):
        sid = session_manager.create_session("fit")["id"]
        text = "\n\n".join(f"Paragraph {i} \U0001F3AC. " + "word " * 200 for i in range(12))
        body = await self.ask(sid, {"capacity_tokens": 4000, "used_tokens": 2000}, text=text, references=[], texts=True)
        split = next(c for c in body["choices"] if c["kind"] == "split")
        self.assertEqual(len(split["texts"]), split["parts"])
        self.assertEqual(" ".join(split["texts"]).split(), text.split())

    async def test_a_reference_is_measured_here_as_the_model_gets_it(self):
        sid = session_manager.create_session("fit")["id"]
        seen = []

        def resolve(session_id, refs, is_admin=False, user=None):
            seen.append([r["id"] for r in refs])
            return "m" * 10 + "x" * sum({"big": 40000, "small": 400}[r["id"]] for r in refs)
        with patch("core.chat_references.resolve", resolve):
            body = await self.ask(sid, {"capacity_tokens": 4000, "used_tokens": 1000}, text="Compare these.",
                                  references=[{"kind": "file", "id": "big"}, {"kind": "file", "id": "small"}])
        pick = next(c for c in body["choices"] if c["kind"] == "pick_references")
        self.assertEqual((pick["keep"], pick["leave_out"]), (["small"], ["big"]))
        self.assertIn(["big"], seen)

    async def test_a_new_chat_is_measured_against_its_models_own_window(self):
        sid = session_manager.create_session("fit")["id"]
        with patch("core.model_catalog.api_context_capacity", return_value={"effective": 4000}):
            self.assertFalse((await self.ask(sid, None, text="word " * 5000))["fits"])
        with patch("core.model_catalog.api_context_capacity", return_value=None):
            self.assertIsNone((await self.ask(sid, None, text="word " * 5000))["fits"], "an unknown window says nothing")


if __name__ == "__main__":
    unittest.main(verbosity=2)
