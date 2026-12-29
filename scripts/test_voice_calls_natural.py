"""The natural voice in real calls (core/voice_natural.py SpeechPlan; host feature voice_natural): the call turn's and the
phone bridge's own paths, a fake model that streams word by word and a fake voice that records every chunk and when.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_voice_calls_natural.py"""
import asyncio
import json
import os
import sys
import tempfile
import time
import unittest
from array import array
from pathlib import Path
from unittest.mock import patch

DATA = tempfile.TemporaryDirectory(prefix="kairos-natural-calls-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import httpx  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from core import call_voices, host_features, voice_natural as natural  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes.call_routes import router  # noqa: E402
from services import agent_calls as calls, chat_live, phone_bridge  # noqa: E402

app = FastAPI(); app.include_router(router); app.dependency_overrides[require_user] = lambda: "david"

LONG = ("The garden plan is ready for you to look at. It keeps the old path where it was. The beds sit along the sunny wall. "
        "Herbs take the corner by the kitchen door. Climbing roses soften the fence at the back. The gravel keeps the weeds down "
        "around the seating. A small bench faces the pond from under the tree. Everything there drains towards the lawn.")
WITH_FACTS = LONG + " The quote is $1,450 and they can start on Tuesday."
WORD_SECONDS = 0.004
REPLY = [LONG]
SEEN = []


def words(text):
    parts = text.split(" ")
    return [w + (" " if i < len(parts) - 1 else "") for i, w in enumerate(parts)]


class Model:
    def __init__(self, *args): pass
    async def close(self): pass

    async def stream(self, messages, max_tokens=320):
        SEEN.append(messages)
        for word in words(REPLY[0]):
            await asyncio.sleep(WORD_SECONDS)
            yield word


def on(*names): return patch.object(host_features, "enabled", side_effect=lambda n: n in names)


def today(reply):
    """What a call says today: the plain sentence rule, fed the same pieces."""
    chunker, out, first_at = phone_bridge.SentenceChunker(), [], None
    for n, word in enumerate(words(reply)):
        found = chunker.feed(word)
        if found and first_at is None: first_at = n
        out += found
    return out + chunker.finish(), first_at


class Turns(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        calls._calls.clear(); calls._locks.clear(); calls._turns.clear(); calls._conversations.clear(); SEEN.clear()
        REPLY[0] = LONG
        temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        for p in (patch.object(calls, "ROOT", Path(temp.name)), patch.object(calls, "Conversation", Model),
                  patch.object(calls, "schedule_summary", lambda call: None), patch.object(chat_live, "broadcast_owner", lambda packet: None),
                  patch.object(call_voices, "configuration", lambda: {"choice": "kairos", "url": "local", "protocol": "kokoro"})):
            p.start(); self.addCleanup(p.stop)
        chat = session_manager.create_session(owner_user="david")["id"]
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t"); self.addAsyncCleanup(self.client.aclose)
        with on("chat_calls"):
            made = calls.start(chat, "", "fast", "small", "david")
        self.call = calls.require(made["id"], "david")

    async def turn(self, text="tell me about it", request="r1", planned=True, features=("voice_natural",)):
        with on(*features):
            response = await self.client.post(f"/api/agent-calls/{self.call['id']}/turn",
                                              json={"text": text, "request_id": request, **({"speech_plan": True} if planned else {})})
            return [json.loads(line) for line in response.text.splitlines() if line.strip()]

    async def test_the_written_reply_is_whole_and_first_words_are_where_they_were(self):
        events = await self.turn()
        written = "".join(e["delta"] for e in events if e["type"] == "text")
        self.assertEqual(written, LONG, "captions and transcript are the model's words")
        self.assertTrue(all(e["planned"] for e in events if e["type"] == "text"))
        self.assertEqual(self.call["messages"][-1]["content"], LONG, "the record keeps the whole reply")
        kinds = [e["type"] for e in events]
        _, first_today = today(LONG)
        before = sum(1 for e in events[:kinds.index("speech")] if e["type"] == "text")
        self.assertLessEqual(before - 1, first_today, "the first piece is out on the same word as today, or earlier")
        self.assertEqual(next(e for e in events if e["type"] == "speech")["text"], today(LONG)[0][0])

    async def test_a_long_plain_reply_says_the_point_and_offers_the_rest_and_the_model_knows(self):
        events = await self.turn()
        said = [e["text"] for e in events if e["type"] == "speech"]
        self.assertEqual(said[-1], natural.OFFER); self.assertEqual([e.get("offer") for e in events if e["type"] == "speech"][-1], True)
        spoken = " ".join(said[:-1])
        self.assertTrue(LONG.startswith(spoken), "what is said is the start of the reply, in order, unchanged")
        self.assertLess(len(spoken), len(LONG) * 0.8)
        REPLY[0] = "Sure."
        await self.turn("yes please", "r2")
        notes = [m["content"] for m in SEEN[1] if m["role"] == "system" and m["content"].startswith(calls.REST_NOTE)]
        self.assertEqual(spoken + " " + notes[0][len(calls.REST_NOTE):], LONG, "the model is told exactly what was not said")
        await self.turn("thanks", "r3")
        self.assertFalse([m for m in SEEN[2] if m["content"].startswith(calls.REST_NOTE)], "once, after the offer only")

    async def test_a_number_a_day_or_a_commitment_is_never_left_out(self):
        for reply in (WITH_FACTS, LONG + " I will send it to Priya.", LONG + " You can pick oak or pine.", LONG + " Do not water it yet."):
            REPLY[0] = reply
            events = await self.turn(request=str(len(SEEN)))
            said = " ".join(e["text"] for e in events if e["type"] == "speech")
            self.assertEqual(said.replace(",", ""), reply.replace(",", ""), reply[-40:])
            self.assertFalse(any(e.get("offer") for e in events if e["type"] == "speech"))

    async def test_word_for_word_means_every_word(self):
        events = await self.turn("read it to me word for word")
        self.assertNotIn(natural.OFFER, [e.get("text") for e in events])

    async def test_off_or_not_asked_is_as_today(self):
        for n, (planned, features) in enumerate(((True, ()), (False, ("voice_natural",)))):
            events = await self.turn(request=f"q{n}", planned=planned, features=features)
            self.assertEqual({e["type"] for e in events}, {"text", "done"})
            self.assertFalse(any("planned" in e for e in events))

    async def test_an_interrupted_reply_keeps_only_what_was_heard(self):
        with on("voice_natural"):
            said, task = [], None

            async def run():
                async for event in calls.turn(self.call, "tell me", "r9", planned=True):
                    if event["type"] == "speech":
                        said.append(event["text"])
            task = asyncio.ensure_future(run())
            while len(said) < 2: await asyncio.sleep(0.005)
            calls.interrupt(self.call, spoken=True, heard=said[:1])
            with self.assertRaises(asyncio.CancelledError): await task
        self.assertEqual(self.call["messages"][-1]["content"], calls.interrupted_content(said[:1]))

    async def test_the_next_replies_know_the_rest_and_then_forget_it(self):
        self.call["messages"] = [{"role": "user", "content": "tell me"}, {"role": "assistant", "content": GoingOn.FULL}]
        calls.interrupt(self.call, spoken=True, heard=["The hall is free from six."])
        self.assertEqual(self.call["messages"][-1]["content"], "The hall is free from six. [interrupted]")
        for turn in range(calls.CUT_TURNS + 1):
            await self.turn(request=f"cut{turn}", planned=False)
            notes = [m["content"] for m in SEEN[-1] if m["role"] == "system" and calls.CUT_NOTE in m["content"]]
            self.assertEqual(notes, [calls.CUT_NOTE + GoingOn.FULL] if turn < calls.CUT_TURNS else [])
        self.assertNotIn("unheard", self.call)


class GoingOn(unittest.TestCase):
    """What "continue" goes on with after a cut: the text from the sentence the voice was in."""
    FULL = "The hall is free from six. Eleven people signed up, and three are thinking. Somebody brings the coffee. The hall is warm."

    def rest(self, heard, full=None):
        call = {"unheard": {"text": "older", "left": 1}}
        calls._keep_unheard(call, full or self.FULL, calls.interrupted_content(heard))
        return (call.get("unheard") or {}).get("text")

    def test_it_starts_at_the_sentence_that_was_cut(self):
        self.assertEqual(self.rest(["The hall is free from six.", "Eleven people signed up, and three are thinking."]),
                         "Eleven people signed up, and three are thinking. Somebody brings the coffee. The hall is warm.")
        self.assertEqual(self.rest([]), self.FULL, "nothing was heard: all of it")
        self.assertIsNone(self.rest(["Something else entirely."]), "and what cannot be found is not guessed")

    def test_the_words_are_found_however_they_were_written(self):
        self.assertEqual(self.rest(["Bring the coffee"], "First this. **Bring** the coffee! Then sit."), "Bring** the coffee! Then sit.")


class Pipeline(phone_bridge.Pipeline):
    def __init__(self, reply):
        self.reply, self.spoken, self.offered, self.started = reply, [], False, None

    async def converse(self, text, request_id):
        self.started = time.perf_counter()
        for word in words(self.reply):
            await asyncio.sleep(WORD_SECONDS)
            yield word

    async def speak(self, text):
        self.spoken.append((text, time.perf_counter() - self.started))
        yield 24000, array("h", [3000, -3000] * 800).tobytes()

    def note_offered(self, unsaid): self.offered = unsaid
    def record_latency(self, **kwargs): pass


class Phone(unittest.IsolatedAsyncioTestCase):
    async def say(self, reply, feature, pipeline=None, phase="thinking"):
        pipeline = pipeline or Pipeline(reply)
        bridge = phone_bridge.TurnBridge.__new__(phone_bridge.TurnBridge)
        bridge.pipeline, bridge.clock, bridge.generation, bridge.pace, bridge.phase = pipeline, time.perf_counter, 0, False, phase
        bridge.play_end, bridge.sleep, bridge.heard = 0.0, asyncio.sleep, ["tell me"]
        bridge._new_converter = lambda rate: type("C", (), {"frames": lambda self, pcm, final=False: [pcm] if pcm else []})()
        bridge._converter_rate = lambda converter: 24000

        async def send(frames, generation=None): pass
        bridge._send_frames = send
        with on(*feature), patch.object(call_voices, "configuration", lambda: {"protocol": "kokoro"}):
            await bridge._say(pipeline.converse("x", "r"))
        return pipeline, bridge

    async def test_first_sound_is_no_later_and_the_phone_shortens_like_a_call(self):
        before = [await self.say(LONG, ()) for _ in range(3)]
        after = [await self.say(LONG, ("voice_natural",)) for _ in range(3)]
        first = lambda runs: sorted(p.spoken[0][1] for p, _ in runs)[1]
        self.assertEqual(after[0][0].spoken[0][0], before[0][0].spoken[0][0], "the same first piece")
        self.assertLess(first(after), first(before) + 0.03)
        pipeline, bridge = after[0]
        self.assertEqual(pipeline.spoken[-1][0], natural.OFFER); self.assertTrue(pipeline.offered)
        self.assertNotIn(natural.OFFER, [s for s, _ in bridge.played], "the offer is no part of what was heard")
        self.assertFalse(before[0][0].offered)

    def test_another_person_is_never_offered_the_chat(self):
        from services import outbound_calls
        self.assertIsNone(outbound_calls.OtherPipeline.note_offered)

    async def test_an_opening_line_is_said_in_full(self):
        pipeline, _ = await self.say(LONG, ("voice_natural",), phase="speaking")
        self.assertFalse(pipeline.offered)
        self.assertEqual(" ".join(s for s, _ in pipeline.spoken), LONG)

    async def test_without_a_way_to_say_the_rest_later_nothing_is_left_out(self):
        class Plain(Pipeline):
            note_offered = None
        pipeline, _ = await self.say(LONG, ("voice_natural",), Plain(LONG))
        self.assertEqual(" ".join(s for s, _ in pipeline.spoken).replace(",", ""), LONG.replace(",", ""))


def pcm_tone(lead_ms, tail_ms):
    return bytes(2 * 24 * lead_ms) + array("h", [9000, -9000] * 1200).tobytes() + bytes(2 * 24 * tail_ms)


class Voice(unittest.IsolatedAsyncioTestCase):
    async def render(self, text, protocol="kokoro", feature=("voice_natural",), pace=None):
        got = {}

        def synthesize(words_, voice, speed=1.0):
            got.update(text=words_, speed=speed)
            return pcm_tone(400, 600)
        from core import kokoro_voice

        async def compatible(config, words_, model, voice):
            got.update(text=words_, speed=None)
            yield {"sample_rate": 24000}
        engine = call_voices._engine
        with on(*feature), patch.object(kokoro_voice, "synthesize", synthesize), \
                patch.object(call_voices, "configuration", lambda: {"protocol": protocol, "url": "x"}), \
                patch.object(call_voices, "_engine", engine if protocol == "kokoro" else compatible):
            audio = b"".join([i["audio"] async for i in call_voices.pcm(text, "m", "v", **({"pace": pace} if pace else {})) if "audio" in i])
        return got, len(audio) / 48

    async def test_the_local_voice_gets_one_pause_readable_times_and_the_pace(self):
        got, plain_ms = await self.render("Meet at 3:00 pm, room 4–6", feature=())
        self.assertEqual((got["text"], got["speed"], plain_ms), ("Meet at 3:00 pm, room 4–6", 1.0, 1100))
        got, ms = await self.render("Meet at 3:00 pm, room 4–6", pace=0.95)
        self.assertEqual((got["text"], got["speed"]), ("Meet at 3 PM, room 4 to 6.", 0.95))
        self.assertAlmostEqual(ms, 100 + 20 + 240, delta=30)
        _, comma = await self.render("Well,")
        _, question = await self.render("Ready?")
        self.assertLess(comma, ms); self.assertLess(ms, question)

    async def test_a_voice_with_its_own_prosody_is_left_alone(self):
        for protocol in ("elevenlabs", "hd"):
            got, _ = await self.render("*laughs* Meet at 3:00 pm", protocol=protocol)
            self.assertEqual(got["text"], "Meet at 3:00 pm", "only the stage direction goes")

    def test_readable_keeps_every_number(self):
        for written, spoken in (("at 09:05", "at 9 oh 5."), ("at 17:30.", "at 17:30.".replace(":", " ")), ("on 2026-12-21", "on December 21, 2026."),
                                ("call 555-0142", "call 555-0142."), ("about ~5 & more", "about about 5 and more."), ("ratio 3:2", "ratio 3:2.")):
            self.assertEqual(natural.readable(written), spoken)

    def test_names_are_protected_at_the_start_of_a_sentence_too(self):
        for sentence in ("Priya agreed.", "Sam takes the corner.", "Then ask Lee about it.", "Alex, the gate is open.", "Jo's shed stays."):
            self.assertTrue(natural.keeps_every_word(sentence), sentence)
        for sentence in ("Herbs take the corner by the door.", "The gravel keeps the weeds down.", "Climbing roses soften the fence."):
            self.assertFalse(natural.keeps_every_word(sentence), sentence)

    def test_a_time_an_amount_or_a_range_is_never_cut(self):
        text = "Priya moved the visit all the way to 3:30 pm. It costs about $1,200 for all of the 4–5 days of work, and more later: say 9:00 am."
        for size in (1, 3, len(text)):
            plan = natural.SpeechPlan(phone_bridge.SentenceChunker(), shorten=False)
            pieces = [t for n in range(0, len(text), size) for t, _ in plan.feed(text[n:n + size])] + [t for t, _ in plan.finish()]
            self.assertEqual(" ".join(pieces), text)
            for whole in ("3:30 pm", "$1,200", "4–5 days", "9:00 am"):
                self.assertTrue(any(whole in p for p in pieces), (whole, pieces))

    def test_providers_keep_whole_sentences_and_a_no_goes_at_once(self):
        first = phone_bridge.SentenceChunker
        plan = natural.SpeechPlan(first(), clauses=False, shorten=False)
        long = "Sure. " + "We walked round the whole garden slowly this morning, and then we sat down for a while. "
        self.assertEqual([t for t, _ in plan.feed(long) + plan.finish()], today(long)[0])
        cut = natural.SpeechPlan(first(), clauses=True, shorten=False)
        self.assertGreater(len(cut.feed(long) + cut.finish()), len(today(long)[0]))
        self.assertEqual(natural.ClauseBuffer("en").feed("No. Not yet. Then"), ["No.", "Not yet."])
        self.assertEqual(natural.ClauseBuffer("en").feed("See No. 4 today. "), ["See No. 4 today."])


if __name__ == "__main__":
    unittest.main(verbosity=1)
