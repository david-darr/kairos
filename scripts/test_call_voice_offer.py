"""Who speaks in a call when the Kairos voices are not on this computer: Kokoro without loading it, the one-time offer of the
download, and the device voice only when nothing else is here. The download is a stand-in; nothing is fetched."""
import asyncio, os, sys, tempfile, unittest
from pathlib import Path
from unittest.mock import patch

os.environ["JARVIS_DATA_DIR"] = tempfile.mkdtemp(prefix="kairos-voice-offer-")
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import numpy as np  # noqa: E402
from fastapi import FastAPI, HTTPException  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from core import call_voices, kokoro_voice, pocket_voice, speech_optional  # noqa: E402
from core.middleware import require_user  # noqa: E402
from routes import call_routes  # noqa: E402


class Voices(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="kairos-voice-files-")
        for p in (patch.object(speech_optional, "OPTIONAL_DIR", self.folder), patch.object(speech_optional, "missing_runtime", return_value=[]),
                  patch.object(kokoro_voice, "_get_engine", side_effect=RuntimeError("the model could not load just now")), patch.object(pocket_voice, "_speed", {})):
            p.start(); self.addCleanup(p.stop)
        app = FastAPI(); app.include_router(call_routes.router); app.dependency_overrides[require_user] = lambda: "me"
        self.http = TestClient(app); self.admin(True)

    def admin(self, may):
        def check(_request):
            if not may:
                raise HTTPException(403, "admin privileges required")
        p = patch.object(call_routes, "require_admin", check); p.start(); self.addCleanup(p.stop)

    def kokoro(self):
        for spec in speech_optional.entry("kokoro")["files"]:
            Path(self.folder, spec["file"]).write_bytes(b"x")
        with open(speech_optional.path_of("kokoro", 1), "wb") as handle:
            np.savez(handle, **{name: np.zeros(2) for name in ("bm_george", "af_alloy", kokoro_voice.DEFAULT_VOICE)})

    def test_a_kokoro_that_cannot_load_just_now_still_names_its_voices(self):
        self.kokoro(); found = self.http.get("/api/agent-calls/voices").json()
        self.assertEqual([v["id"] for v in found["voices"]], [kokoro_voice.DEFAULT_VOICE, "af_alloy", "bm_george"]); self.assertNotIn("error", found)

    def test_the_missing_voices_are_offered_with_their_size_to_who_may_download(self):
        self.kokoro()
        with patch.object(speech_optional, "start_download") as download:
            self.assertEqual(self.http.get("/api/agent-calls/voices").json()["offer"], {"name": "pocket", "size_mb": 147})
            self.admin(False); self.assertNotIn("offer", self.http.get("/api/agent-calls/voices").json())
        download.assert_not_called()

    def test_no_offer_when_they_are_here_too_slow_or_another_voice_was_chosen(self):
        self.kokoro()
        with patch.object(pocket_voice, "too_slow", return_value=True):
            self.assertNotIn("offer", self.http.get("/api/agent-calls/voices").json())
        with patch.object(call_voices, "configuration", return_value={"choice": "elevenlabs", "url": "x", "protocol": "elevenlabs"}):
            self.assertNotIn("offer", self.http.get("/api/agent-calls/voices").json())
        for spec in speech_optional.entry("pocket")["files"]:
            Path(self.folder, spec["file"]).write_bytes(b"x")
        found = self.http.get("/api/agent-calls/voices").json()
        self.assertEqual((found["protocol"], found.get("offer")), ("pocket", None)); self.assertEqual(len([v for v in found["voices"] if v["id"] in pocket_voice.VOICE_IDS]), 8)

    def test_a_chosen_voice_that_does_not_answer_leaves_the_built_in_ones(self):
        self.kokoro()
        with patch.object(call_voices, "configuration", return_value={"choice": "elevenlabs", "url": "x", "protocol": "elevenlabs"}):
            found = self.http.get("/api/agent-calls/voices?own=true").json()
            self.assertEqual((found["protocol"], found["models"]), ("kokoro", [kokoro_voice.NAME]))
            used = []

            async def engine(config, *_):
                used.append(config["protocol"]); yield {"sample_rate": 24000}

            async def say(model, voice):
                return [x async for x in call_voices.pcm("Hello there.", model, voice)]
            with patch.object(call_voices, "_engine", engine):
                asyncio.run(say(kokoro_voice.NAME, kokoro_voice.DEFAULT_VOICE)); asyncio.run(say("eleven_flash_v2_5", "r"))
            self.assertEqual(used, ["kokoro", "elevenlabs"], "the built-in voice does not wait for the one that is gone")


if __name__ == "__main__":
    unittest.main()
