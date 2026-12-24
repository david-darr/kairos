"""Voice §2: generations and stale chunks on every transport (2.4.0 audit row 5): the phone and Discord turn bridge (which an
outbound call also uses), the realtime session, and the realtime phone bridge. After an interruption, audio rendered for the
reply that was talked over is never sent. No model, no network.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_voice_generations.py
"""
import asyncio
import base64
import sys
import unittest
import unittest.mock
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import test_phone_calls as phone  # noqa: E402
import test_realtime_voice as realtime  # noqa: E402
from core import phone_providers as providers  # noqa: E402
from services import outbound_calls, phone_bridge, realtime_phone  # noqa: E402
from services.discord_voice import VoiceBridge  # noqa: E402


class TurnBridgeGenerations(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.pipeline, self.socket = phone.FakePipeline(), phone.FakeSocket()
        self.provider = providers.Twilio({}, {})
        self.inbound = asyncio.Queue()

    def bridge(self, cls=phone_bridge.PhoneBridge, **options):
        return cls(self.provider, self.socket.send, self.pipeline, stream_id="MZ1", pace=False, **options)

    async def test_frames_rendered_for_a_cancelled_reply_are_never_sent(self):
        bridge = self.bridge()
        frames = phone.frames_of(phone.tone(200))
        old = bridge.generation
        await bridge._send_frames(frames, old)
        sent = len(self.socket.media_sent())
        self.assertEqual(sent, len(frames))
        await bridge._cancel_turn(spoken=True)
        self.assertGreater(bridge.generation, old, "an interruption starts a new generation")
        await bridge._send_frames(frames, old)
        self.assertEqual(len(self.socket.media_sent()), sent, "a late chunk of the old reply is dropped")
        self.assertEqual(bridge.stale_frames, len(frames))
        await bridge._send_frames(frames, bridge.generation)
        self.assertEqual(len(self.socket.media_sent()), sent + len(frames), "the new reply plays")

    async def test_an_interruption_in_the_middle_of_a_batch_stops_the_batch(self):
        bridge = self.bridge()
        frames = phone.frames_of(phone.tone(400))
        emitted = []
        real = bridge._emit

        async def emit(frame):
            await real(frame)
            emitted.append(frame)
            if len(emitted) == 3:
                await bridge._cancel_turn(spoken=True)
        bridge._emit = emit
        await bridge._send_frames(frames)
        self.assertEqual(len(emitted), 3)
        self.assertEqual(bridge.stale_frames, len(frames) - 3)

    async def test_the_outbound_call_bridge_has_the_same_guard(self):
        self.assertTrue(issubclass(outbound_calls.OtherPartyBridge, phone_bridge.TurnBridge))
        bridge = outbound_calls.OtherPartyBridge(self.provider, self.socket.send, self.pipeline, stream_id="MZ1", pace=False)
        old = bridge.generation
        await bridge._cancel_turn(spoken=True)
        await bridge._send_frames(phone.frames_of(phone.tone(100)), old)
        self.assertEqual(self.socket.media_sent(), []); self.assertGreater(bridge.stale_frames, 0)

    async def test_a_real_barge_in_over_a_reply_sends_nothing_of_the_old_reply_afterwards(self):
        self.pipeline.gate = asyncio.Event()
        bridge = self.bridge()
        task = asyncio.create_task(bridge.run(self.inbound.get))
        feed = lambda frames: asyncio.gather(*[self.inbound.put(phone.twilio_media(f)) for f in frames])
        await feed(phone.silence(300) + phone.frames_of(phone.tone(600)) + phone.silence(900))
        self.assertTrue(await phone.Settled.until(lambda: bridge.phase == "speaking" and self.socket.media_sent()))
        generation = bridge.generation
        await feed(phone.frames_of(phone.tone(700)))
        self.assertTrue(await phone.Settled.until(lambda: any(m["event"] == "clear" for m in self.socket.sent)))
        self.assertGreater(bridge.generation, generation)
        clear_at = next(i for i, m in enumerate(self.socket.sent) if m["event"] == "clear")
        self.pipeline.gate.set()                       # the voice finishes the sentence it was rendering
        await asyncio.sleep(0.1)
        old_media = [m for m in self.socket.sent[clear_at + 1:] if m["event"] == "media"]
        self.assertEqual(old_media, [], "nothing of the interrupted reply follows the clear")
        await self.inbound.put(None)
        await asyncio.wait_for(task, 5)


class RealtimeGenerations(realtime.RealtimeCase):
    async def test_late_audio_of_an_interrupted_reply_is_dropped_and_the_next_reply_plays(self):
        mock, sink, session = await self.session("openai")
        pcm = bytes(4800)
        await session._handle({"type": "audio", "pcm": pcm, "item_id": "A"})
        self.assertEqual(sink.of("audio")[0]["generation"], 0)
        await session._handle({"type": "speech_started"})
        self.assertEqual(sink.of("speech_started")[0]["generation"], 1)
        before = len(sink.of("audio"))
        await session._handle({"type": "audio", "pcm": pcm, "item_id": "A"})         # the provider had not seen the cut yet
        self.assertEqual(len(sink.of("audio")), before, "a stale chunk is not forwarded")
        self.assertEqual(session.stale_dropped, 1)
        await session._handle({"type": "audio", "pcm": pcm, "item_id": "B"})
        self.assertEqual(sink.of("audio")[-1]["generation"], 1)
        self.assertEqual(sink.of("audio")[-1]["item_id"], "B")
        await session.close()


class RealtimePhoneGenerations(unittest.IsolatedAsyncioTestCase):
    async def test_a_batch_queued_before_the_barge_in_is_not_sent_after_it(self):
        sent = []

        async def send(text): sent.append(text)
        with unittest.mock.patch.object(realtime_phone, "RealtimeSession", lambda *a, **k: None):   # only the bridge's queue is under test
            bridge = realtime_phone.RealtimePhoneBridge(providers.Twilio({}, {}), send, {"id": "a" * 32}, "e", "", stream_id="MZ1", pace=False)
        frames = [bytes(160)] * 4
        bridge.queue.put_nowait(("A", frames, bridge.generation))
        bridge.generation += 1                          # the caller talked over it before the sender got there
        sender = asyncio.create_task(bridge._send_loop())
        await asyncio.sleep(0.05)
        sender.cancel()
        self.assertEqual(sent, []); self.assertEqual(bridge.stale_frames, 4)


if __name__ == "__main__":
    unittest.main(verbosity=1)
