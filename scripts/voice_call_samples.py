"""A made-up call, spoken by Kairos's own local voice through the call's real path (services/agent_calls.py turn, then
core/call_voices.py pcm), once with voice_natural off and once on. Only the model is scripted (no cloud, no network).

Writes, per reply, one file holding both ways in a blind order with a gap (sample-N.wav), key.json (which was which;
keep it from the listener) and timing.json (request to first audio, several runs of each).

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\voice_call_samples.py --out <folder> [--onnx-dir <folder with Kokoro>]
"""
import argparse
import asyncio
import json
import os
import random
import statistics
import sys
import tempfile
import time
import wave
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(Path(__file__).resolve().parent)]
os.environ["JARVIS_DATA_DIR"] = tempfile.mkdtemp(prefix="kairos-voice-calls-")

RATE = 24000
WORD_SECONDS = 0.03        # the scripted model writes one word every 30 ms
CALL = [   # what the person says, and what the scripted model writes back
    ("Morning. Are we still on for the garden visit?",
     "Yes, you're still on. Priya moved it from 2:00 pm to 3:30 pm, so you have a little longer after lunch."),
    ("What did the plan end up looking like?",
     "The garden plan is ready for you to look at. It keeps the old path where it was. The beds sit along the sunny wall. "
     "Herbs take the corner by the kitchen door. Climbing roses soften the fence at the back. The gravel keeps the weeds "
     "down around the seating. A small bench faces the pond from under the tree. Everything there drains towards the lawn."),
    ("And the cost?",
     "The quote is $1,450, which is $200 less than the first one. It does not include the bench, and they need your answer "
     "by 2026-12-30."),
    ("What are my choices for the path?",
     "There are three. Keep the old brick, which costs nothing extra. Lay gravel, which is quick but wanders. Or put in "
     "stepping stones, which look best and take 4–5 days."),
    ("Can you tell her yes to the stones?",
     "I can, but I haven't sent anything yet. Do you want me to draft it first, so you can read it?"),
    ("No, just give me the short version of tomorrow.",
     "Sure. Tomorrow is quiet: one call at 9:00 am, then nothing until the visit, so you could walk the garden in the morning."),
]


def on(*names):
    from core import host_features
    return patch.object(host_features, "enabled", side_effect=lambda name: name in names)


async def render(text, voice, pace):
    from core import call_voices
    audio, first = bytearray(), None
    async for item in call_voices.pcm(text, "kokoro", voice, **({"pace": pace} if pace else {})):
        if "audio" in item:
            first = first or time.perf_counter()
            audio += item["audio"]
    return bytes(audio), first


async def reply(call, said, written, request, voice):
    """One turn as the page runs it: pieces are cut as the text streams and rendered in order."""
    from services import agent_calls as calls, phone_bridge
    from core import host_features

    class Model:
        async def close(self): pass

        async def stream(self, messages, max_tokens=320):
            for word in written.split(" "):
                await asyncio.sleep(WORD_SECONDS)
                yield word + " "

    natural = host_features.enabled("voice_natural")
    queue: asyncio.Queue = asyncio.Queue()
    pieces, audio, first = [], bytearray(), []
    started = time.perf_counter()

    async def speaker():
        while (item := await queue.get()) is not None:
            data, at = await render(item[0], voice, item[1])
            if at and not first:
                from core import voice_natural
                quiet = voice_natural._edges(voice_natural._samples(data), RATE)[0] / RATE     # silence before the first sound
                first.append((at - started, at - started + quiet))
            audio.extend(data)

    def say(text, pace=None):
        pieces.append(text)
        queue.put_nowait((text, pace))

    player = asyncio.ensure_future(speaker())
    chunker = phone_bridge.SentenceChunker()          # the page's own rule (static/js/voiceOutput.js createChunker)
    with patch.object(calls, "_conversation", lambda call: Model()):
        async for event in calls.turn(call, said, request, planned=natural):
            if event["type"] == "speech":
                say(event["text"], event.get("pace"))
            elif event["type"] == "text" and not event.get("planned"):
                for text in chunker.feed(event["delta"]):
                    say(text)
    for text in chunker.finish():
        say(text)
    queue.put_nowait(None)
    await player
    return bytes(audio), pieces, [round(t * 1000) for t in first[0]]


async def run(args):
    from core import call_voices, kokoro_voice, speech_optional
    from core.session_manager import session_manager
    from services import agent_calls as calls, chat_live
    speech_optional.OPTIONAL_DIR = args.onnx_dir          # read only
    ok, why = kokoro_voice.ready()
    if not ok:
        sys.exit(f"The local voice is not available: {why}")
    voice = args.voice or kokoro_voice.voices()[0]["id"]
    kokoro_voice.warm()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    made, timing = {}, {"today": [], "natural": []}
    class Silent:
        def __init__(self, *args): pass
        async def close(self): pass

    with patch.object(call_voices, "configuration", lambda: {"protocol": "kokoro", "url": "local"}), patch.object(calls, "Conversation", Silent), \
            patch.object(calls, "schedule_summary", lambda call: None), patch.object(chat_live, "broadcast_owner", lambda packet: None):
        for repeat in range(args.repeats):
            for condition in (("today", "natural") if repeat % 2 == 0 else ("natural", "today")):
                chat = session_manager.create_session(owner_user="sample")["id"]
                with on("chat_calls"):
                    call = calls.require(calls.start(chat, "", "fast", "small", "sample")["id"], "sample")
                with on("chat_calls", *(("voice_natural",) if condition == "natural" else ())):
                    for number, (said, written) in enumerate(CALL, 1):
                        audio, pieces, (bytes_ms, sound_ms) = await reply(call, said, written, f"r{number}", voice)
                        timing[condition].append({"reply": number, "first_audio_ms": bytes_ms, "first_sound_ms": sound_ms})
                        made[number, condition] = (audio, pieces)
                    assert call["messages"][-1]["content"].strip() == CALL[-1][1], "the written record is the model's words"
                    calls.end(call)
    rng, key = random.Random(args.seed), []
    for number, (said, written) in enumerate(CALL, 1):
        order = ["today", "natural"]
        rng.shuffle(order)
        with wave.open(str(out / f"sample-{number}.wav"), "wb") as f:
            f.setnchannels(1), f.setsampwidth(2), f.setframerate(RATE)
            f.writeframes(made[number, order[0]][0] + bytes(2 * RATE * 2) + made[number, order[1]][0])
        key.append({"sample": number, "the person says": said, "written reply": written, "first": order[0], "second": order[1],
                    **{f"{c} pieces": made[number, c][1] for c in order}})
    (out / "key.json").write_text(json.dumps(key, indent=1, ensure_ascii=False), encoding="utf-8")
    def median(condition, key, number=None):
        return statistics.median(r[key] for r in timing[condition] if number in (None, r["reply"]))

    report = {key: {c: {"all": median(c, key), **{str(n): median(c, key, n) for n in range(1, len(CALL) + 1)}} for c in timing}
              for key in ("first_audio_ms", "first_sound_ms")}
    (out / "timing.json").write_text(json.dumps({"voice": voice, "device": kokoro_voice.device(), "repeats": args.repeats, "medians": report}, indent=1), encoding="utf-8")
    print(json.dumps(report, indent=1))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True)
    parser.add_argument("--onnx-dir")
    parser.add_argument("--voice")
    parser.add_argument("--repeats", type=int, default=5)
    parser.add_argument("--seed", type=int, default=21)
    args = parser.parse_args()
    if not args.onnx_dir:
        import bench_voice_turn
        args.onnx_dir = bench_voice_turn.detect_onnx_dir()
    if not args.onnx_dir:
        sys.exit("Pass --onnx-dir: the folder with the local voice.")
    asyncio.run(run(args))


if __name__ == "__main__":
    main()
