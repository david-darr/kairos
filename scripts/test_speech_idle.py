"""Speech engines give their memory back after ten minutes unused and load again on the next use (host feature
speech_idle_release; services/speech_idle.py, core/engine_idle.py). Stand-ins for the engines: no model, no sound.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_speech_idle.py
"""
import asyncio
import io
import os
import sys
import threading
import time
import types
import unittest
import wave
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory  # noqa: E402

fixture = TestDataDirectory(prefix="kairos-speech-idle-")
os.environ["JARVIS_DATA_DIR"] = fixture.name
os.environ.pop("AUTH_ENABLED", None)

import numpy as np  # noqa: E402
from core import (account_migration, accounts, engine_idle, host_features, kokoro_voice, pocket_voice, route_access,  # noqa: E402
                  speech, speech_acceleration, speech_optional, task_scheduler, video_align, video_narration, video_store)
from core.session_manager import session_manager  # noqa: E402
from services import agent_calls, chat_service, discord_voice, outbound_calls, speech_idle  # noqa: E402

account_migration.run(fixture.name, account=accounts.LOCAL_ID, safety=lambda *args, **kwargs: None)

for name in ("kokoro", "pocket"):
    for spec in speech_optional.entry(name)["files"]:
        path = Path(speech_optional.OPTIONAL_DIR, spec["file"])
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x")
Path(speech.model_path("base.en")).write_bytes(b"x")


def recording(seconds=1.0):
    out = io.BytesIO()
    with wave.open(out, "wb") as handle:
        handle.setnchannels(1); handle.setsampwidth(2); handle.setframerate(16000)
        handle.writeframes(b"\1\0" * int(16000 * seconds))
    return out.getvalue()


class Engine:
    """Stands in for all three: counts how often each is loaded, and can wait in the middle of its work."""
    loads = []
    gate = None            # an Event the work waits for
    begun = threading.Event()

    def work(self):
        Engine.begun.set()
        if Engine.gate is not None:
            assert Engine.gate.wait(10)


class Kokoro(Engine):
    def __init__(self, *_):
        Engine.loads.append("kokoro")

    def get_voices(self):
        return ["af_heart"]

    def create(self, text, voice, speed, lang):
        self.work()
        return np.full(2400, .25, dtype=np.float32), 24000


class Pocket(Engine):
    def __init__(self, *_):
        Engine.loads.append("pocket")

    def stream(self, text, voice, stopped=None):
        self.work()
        yield np.full(4800, .25, dtype=np.float32)


class Whisper(Engine):
    def __init__(self, path, **_):
        Engine.loads.append("whisper")

    def transcribe(self, samples, **_):
        self.work()
        return [types.SimpleNamespace(text="hello", t0=0, t1=50)]


class Child:
    """The graphics card helper's process."""
    stdout = None
    _handle = 0

    def __init__(self):
        self.ended = False

    def poll(self):
        return 0 if self.ended else None

    def terminate(self):
        self.ended = True

    def wait(self, timeout=None):
        return 0


USES = {
    "kokoro": (kokoro_voice, lambda: kokoro_voice.synthesize("Hi.", "af_heart")),
    "pocket": (pocket_voice, lambda: pocket_voice.say("Hi.", "eve")),
    "whisper": (speech, lambda: speech.transcribe(recording())),
    "captions": (video_align, lambda: video_align.heard(np.zeros(16000, dtype=np.float32), 16000)),
}


def loaded(name):
    return {"kokoro": lambda: kokoro_voice._engine, "pocket": lambda: pocket_voice._engine,
            "whisper": lambda: speech._model, "captions": lambda: video_align._models or None}[name]() is not None


class Base(unittest.TestCase):
    on = True

    def setUp(self):
        real = host_features.enabled
        self.flags = {"speech_idle_release": self.on, "pocket_voice": True}
        model = types.ModuleType("pywhispercpp.model")
        model.Model = Whisper
        for p in (patch.object(host_features, "enabled", lambda name: self.flags[name] if name in self.flags else real(name)),
                  patch.dict(sys.modules, {"pywhispercpp.model": model}),
                  patch.object(kokoro_voice, "ENGINE_FACTORY", Kokoro), patch.object(pocket_voice, "ENGINE_FACTORY", Pocket),
                  patch.object(kokoro_voice.kokoro_g2p, "warm", lambda **_: None)):
            p.start()
            self.addCleanup(p.stop)
        Engine.loads, Engine.gate = [], None
        Engine.begun = threading.Event()
        self.addCleanup(self.clean)
        self.clean()

    def clean(self):
        kokoro_voice.reset(forget_failures=True)
        pocket_voice.reset()
        speech._model = speech._model_name = None
        speech_acceleration._process = None
        video_align._models.clear()
        engine_idle._open_mics.clear()
        agent_calls._calls.clear()
        discord_voice._sessions.clear()
        outbound_calls._live.clear()

    def later(self, seconds):
        """Time goes by for every engine."""
        for module, _ in USES.values():
            module.USE._last -= seconds

    def tick(self):
        asyncio.run(speech_idle.tick())

    def use_all(self):
        for _, use in USES.values():
            use()

    def state(self):
        return [name for name in USES if loaded(name)]


class Released(Base):
    def test_every_engine_goes_after_ten_minutes_and_loads_again_on_the_next_use(self):
        self.use_all()
        self.assertEqual(self.state(), list(USES))
        self.later(601)
        self.tick()
        self.assertEqual(self.state(), [])
        Engine.loads = []
        self.use_all()
        self.assertEqual(Engine.loads, ["kokoro", "pocket", "whisper", "whisper"])
        self.assertEqual(self.state(), list(USES))

    def test_nine_minutes_is_not_ten(self):
        self.use_all()
        self.later(540)
        self.tick()
        self.assertEqual(self.state(), list(USES))

    def test_a_use_starts_the_ten_minutes_again(self):
        self.use_all()
        self.later(540)
        self.use_all()
        self.later(540)
        self.tick()
        self.assertEqual(self.state(), list(USES))

    def test_one_that_is_used_stays_while_another_goes(self):
        self.use_all()
        self.later(601)
        USES["kokoro"][1]()
        self.tick()
        self.assertEqual(self.state(), ["kokoro"])

    def test_loading_alone_counts_as_a_use(self):
        """The voices list and a call's preparation load an engine without a sentence."""
        for module, _ in USES.values():
            module.USE._last = 0.0
        self.assertTrue(kokoro_voice.voices())
        speech.prepare("base.en")
        self.tick()
        self.assertEqual(self.state(), ["kokoro", "whisper"])

    def test_what_was_learned_about_this_computer_stays(self):
        self.use_all()
        kokoro_voice._failed["card"] = "it could not"
        pocket_voice._speed = {"work": 0.2, "at": time.time()}
        self.later(601)
        self.tick()
        self.assertEqual(kokoro_voice._failed, {"card": "it could not"})
        self.assertEqual(pocket_voice._speed["work"], 0.2)

    def test_the_graphics_card_helper_ends_too(self):
        child = speech_acceleration._process = Child()
        speech.USE.touch()
        self.tick()
        self.assertFalse(child.ended)
        self.later(601)
        self.tick()
        self.assertTrue(child.ended)
        self.assertFalse(speech_acceleration.loaded())

    def test_the_scheduler_tick_asks(self):
        self.use_all()
        self.later(601)
        with patch.object(task_scheduler, "_tick_account", new=AsyncMock()), patch("services.bot_keep_warm.tick", new=AsyncMock()), \
                patch.multiple(task_scheduler, _youtube_daily=lambda loop: None, _social_daily=lambda loop: None,
                               _hands_off_due=lambda loop: None, _page_reads_due=lambda loop: None, _check_mcp_servers=lambda loop: None):
            asyncio.run(task_scheduler._tick())
        self.assertEqual(self.state(), [])


class Off(Base):
    on = False

    def test_off_nothing_goes(self):
        self.assertIs(host_features.FEATURES["speech_idle_release"], True)
        self.use_all()
        self.later(9000)
        self.tick()
        self.assertEqual(self.state(), list(USES))
        self.assertNotIn("idle_release", speech.status())


class Kept(Base):
    def kept(self):
        self.use_all()
        self.later(9000)
        self.tick()
        self.assertEqual(self.state(), list(USES))

    def gone(self):
        self.tick()
        self.assertEqual(self.state(), [])

    def test_a_call(self):
        agent_calls._calls["c"] = {"id": "c", "ended": False}
        self.kept()
        agent_calls._calls["c"]["ended"] = True
        self.gone()

    def test_a_discord_call(self):
        discord_voice._sessions["bot"] = object()
        self.kept()
        discord_voice._sessions.clear()
        self.gone()

    def test_a_call_to_someone_else(self):
        outbound_calls._live["c"] = object()
        self.kept()
        outbound_calls._live.clear()
        self.gone()

    def test_a_call_that_is_ringing(self):
        call = {"id": "c", "status": outbound_calls.DIALING, "created_at": time.time()}
        with patch.object(outbound_calls, "_load", lambda account: {"calls": [call]}):
            self.kept()
            call["created_at"] -= outbound_calls.RING_TIMEOUT_SECONDS + 1
            self.gone()

    def test_open_mic(self):
        chat = session_manager.create_session("Talk")["id"]
        session_manager.set_open_mic(chat, True)
        self.kept()
        session_manager.set_open_mic(chat, False)
        self.gone()

    def test_open_mic_that_goes_on_after_a_restart(self):
        chat = session_manager.create_session("Talk")["id"]
        session_manager.set_open_mic(chat, True)
        engine_idle._open_mics.clear()          # Kairos started again; the window still listens
        chat_service._apply_open_mic_discipline(chat, "and then?")
        self.kept()

    def test_a_window_closed_with_open_mic_on_long_ago_keeps_nothing(self):
        chat = session_manager.create_session("Talk")["id"]
        session_manager.set_open_mic(chat, True)
        engine_idle._open_mics.clear()
        self.use_all()
        self.later(9000)
        self.gone()

    def test_a_deleted_chat_keeps_nothing(self):
        chat = session_manager.create_session("Talk")["id"]
        session_manager.set_open_mic(chat, True)
        self.kept()
        session_manager.delete_session(chat)
        self.gone()

    def test_a_narration_from_its_first_line_to_its_last(self):
        seen = []

        def during(video_id):
            self.use_all()
            self.later(9000)
            self.tick()
            seen.append(self.state())
            raise LookupError("no such video")
        with patch.object(video_store, "get", during), self.assertRaises(LookupError):
            video_narration.prepare("v")
        self.assertEqual(seen, [list(USES)])
        self.gone()

    def test_work_that_takes_longer_than_ten_minutes(self):
        for name, (module, use) in USES.items():
            with self.subTest(name):
                self.clean()
                Engine.gate, Engine.begun = threading.Event(), threading.Event()
                worker = threading.Thread(target=use)
                worker.start()
                try:
                    self.assertTrue(Engine.begun.wait(10))
                    self.later(9000)
                    self.assertFalse(module.idle())
                    module.release_idle()
                    self.assertTrue(loaded(name))
                finally:
                    Engine.gate.set()
                    worker.join(10)
                self.assertFalse(module.idle(), "its end counts, not its start")

    def test_a_spoken_sentence_that_is_streamed(self):
        async def say():
            Engine.gate, Engine.begun = threading.Event(), threading.Event()
            heard = []

            async def listen():
                async for item in pocket_voice.stream("Hi there.", "eve"):
                    heard.append(item)
            task = asyncio.create_task(listen())
            try:
                self.assertTrue(await asyncio.to_thread(Engine.begun.wait, 10))
                self.later(9000)
                await speech_idle.tick()
                self.assertTrue(loaded("pocket"))
            finally:
                Engine.gate.set()
            await task
            self.assertTrue(heard)
        asyncio.run(say())

    def test_a_request_the_graphics_card_helper_is_answering(self):
        child = speech_acceleration._process = Child()
        begun, gate = threading.Event(), threading.Event()

        def answer(audio, path, timed=True):
            begun.set()
            gate.wait(10)
            return "hello", []
        with patch.object(speech_acceleration, "is_ready", lambda path: True), patch.object(speech_acceleration, "transcribe_segments", answer):
            worker = threading.Thread(target=speech.transcribe_call, args=(recording(), "base.en"))
            worker.start()
            self.assertTrue(begun.wait(10))
            self.later(9000)
            self.tick()
            self.assertFalse(child.ended)
            gate.set()
            worker.join(10)

    def test_a_recording_that_has_just_started(self):
        """Its words are asked for when it ends, up to two minutes later."""
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from routes import speech_routes
        app = FastAPI()
        app.include_router(speech_routes.router)
        app.dependency_overrides[speech_routes.require_user] = lambda: "local"
        self.use_all()
        self.later(599)
        Engine.loads = []
        self.assertEqual(TestClient(app).post("/api/speech/listening").status_code, 200)
        self.later(120)
        self.tick()
        self.assertEqual(self.state(), ["whisper"])
        self.assertEqual(Engine.loads, [])
        self.assertIs(speech.status()["idle_release"], True)

    def test_a_phone_may_say_a_recording_started(self):
        source = Path(route_access.__file__).read_text(encoding="utf-8")
        self.assertRegex(source, r"POST /api/speech/\([a-z|]*\blistening\b")


class Together(Base):
    def test_an_engine_that_is_loading_is_left_alone(self):
        for name, guard in (("kokoro", kokoro_voice._lock), ("pocket", pocket_voice._lock), ("whisper", speech.ENGINE_LOCK), ("captions", speech.ENGINE_LOCK)):
            with self.subTest(name):
                USES[name][1]()
                self.later(9000)
                with guard:
                    self.assertFalse(USES[name][0].release_idle())
                self.assertTrue(loaded(name))

    def test_a_use_that_begins_after_the_tick_looked(self):
        self.use_all()
        self.later(601)
        real = speech_idle.in_use

        def in_use():                       # a call rings right after the last look
            answer = real()
            self.use_all()
            return answer
        with patch.object(speech_idle, "in_use", in_use):
            self.tick()
        self.assertEqual(self.state(), list(USES))

    def test_a_use_that_begins_during_the_drop_waits_and_loads_a_new_engine(self):
        USES["whisper"][1]()
        self.later(601)
        dropping, go, said = threading.Event(), threading.Event(), []

        def stop():
            dropping.set()
            go.wait(10)
        with patch.object(speech_acceleration, "stop", stop):
            release = threading.Thread(target=speech.release_idle)
            release.start()
            self.assertTrue(dropping.wait(10))
            use = threading.Thread(target=lambda: said.append(speech.transcribe(recording())))
            use.start()
            time.sleep(.1)
            self.assertEqual(said, [])
            go.set()
            release.join(10)
            use.join(10)
        self.assertEqual(said, ["hello"])
        self.assertEqual(Engine.loads, ["whisper", "whisper"])

    def test_many_uses_and_releases_at_once_never_fail_or_lock_up(self):
        stop, wrong = time.monotonic() + 1.5, []

        def using(use):
            while time.monotonic() < stop:
                try:
                    use()
                except Exception as error:  # noqa: BLE001 - reported below
                    wrong.append(repr(error))

        def releasing():
            while time.monotonic() < stop:
                for module, _ in USES.values():
                    module.release_idle()
        with patch.object(engine_idle, "IDLE_SECONDS", 0):
            threads = [threading.Thread(target=using, args=(use,), daemon=True) for _, use in USES.values() for _ in range(2)]
            threads += [threading.Thread(target=releasing, daemon=True) for _ in range(2)]
            for t in threads:
                t.start()
            for t in threads:
                t.join(20)
        self.assertFalse([t for t in threads if t.is_alive()], "locked up")
        self.assertEqual(wrong[:3], [])
        self.assertGreater(len(Engine.loads), 8, "engines were released and loaded meanwhile")


if __name__ == "__main__":
    unittest.main(verbosity=1)
