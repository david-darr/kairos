"""Voice §3 natural sound, offline (audit row 12): the spoken projection and its verbatim bypass, the locale clause buffer,
prefetch and underrun handling, the join silence, the pace and pronunciation guide, Kip's calm default and one stable voice
per bot. No model, no audio. Whether it sounds better needs a live listening run (scripts/voice_listening.py).
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_voice_natural.py
"""
import math
import os
import sys
import tempfile
import unittest
from array import array
from pathlib import Path
from unittest.mock import patch

DATA = tempfile.TemporaryDirectory(prefix="kairos-voice-natural-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from core import host_features, voice_natural as vn  # noqa: E402


class Projection(unittest.TestCase):
    ANSWER = ("East Hall is open on Friday at 6 pm. I've updated the draft with the new room.\n"
              "| Room | Seats |\n|---|---|\n| East | 80 |\n"
              "The fee is not refundable after Dec. 19 [1]. See https://example.com/policy for the full terms. "
              "```\nprint(1)\n```\nWant me to send it to Maya?")

    def test_outcome_one_detail_and_the_question(self):
        said = vn.spoken_projection(self.ANSWER)
        self.assertTrue(said.startswith("East Hall is open on Friday at 6 pm."))
        self.assertIn("not refundable", said, "a negation is kept")
        self.assertTrue(said.endswith("Want me to send it to Maya?"))
        for left_on_screen in ("|", "http", "print(", "[1]", "Seats"):
            self.assertNotIn(left_on_screen, said)

    def test_every_option_of_a_list_is_said_or_none(self):
        said = vn.spoken_projection("There are two ways. The first is to move it to Monday. It is quiet then. The second is to open early.")
        self.assertEqual(said, "There are two ways. The first is to move it to Monday. The second is to open early.")

    def test_a_claim_of_finished_work_waits_for_the_work(self):
        text = "The draft is ready. I've saved it to your folder."
        self.assertNotIn("saved", vn.spoken_projection(text, verified=False))
        self.assertIn("I've saved it", vn.spoken_projection(text, verified=True))
        self.assertNotIn("saved", vn.spoken_projection("I've saved it. Done.", verified=False))

    def test_numbers_negations_and_names_are_never_changed(self):
        said = vn.spoken_projection("No, Maya cannot attend on 12 January. Bring 3 copies.")
        self.assertTrue(said.startswith("No, Maya cannot attend on 12 January."))
        self.assertIn("3 copies", said)

    def test_verbatim_reads_everything_and_the_written_answer_is_untouched(self):
        self.assertTrue(vn.wants_verbatim("Read that back to me word for word"))
        self.assertTrue(vn.wants_verbatim("please read it out exactly"))
        self.assertTrue(vn.wants_verbatim("say it verbatim"))
        self.assertFalse(vn.wants_verbatim("what is on my calendar"))
        text = "First sentence. Second sentence. Third sentence. Fourth sentence."
        self.assertEqual(vn.spoken_projection(text, verbatim=True), text)
        self.assertNotEqual(vn.spoken_projection(text), text)

    def test_no_stage_directions_are_ever_said(self):
        self.assertEqual(vn.strip_effects("That is funny [laughs] really. *sighs* (chuckles) Fine."), "That is funny really. Fine.")


class Clauses(unittest.TestCase):
    def run_stream(self, text, locale="en", step=3):
        buffer = vn.ClauseBuffer(locale)
        out = []
        for at in range(0, len(text), step):
            out += buffer.feed(text[at:at + step])
        return out + buffer.finish()

    def test_cuts_at_sentences_and_starts_with_a_short_whole_clause(self):
        out = self.run_stream("Sure, I can do that for you. It will take a minute. Is that fine?")
        self.assertEqual(out[0], "Sure, I can do that for you.", "the first clause is short and whole")
        self.assertEqual(out[-1], "Is that fine?")
        self.assertEqual(" ".join(out), "Sure, I can do that for you. It will take a minute. Is that fine?")

    def test_a_file_name_or_address_is_never_cut(self):
        """Heard in the live samples, 2026-12-21: "summary_v2." and then "docx"."""
        for size in (1, 7, 400):
            text, buffer = "I saved it as Q4_board_summary_v2.docx in Documents. It is also on example.com now.", vn.ClauseBuffer("en")
            said = [c for i in range(0, len(text), size) for c in buffer.feed(text[i:i + size])] + buffer.finish()
            self.assertTrue(any("summary_v2.docx" in c for c in said) and any("example.com" in c for c in said), said)

    def test_holds_amounts_abbreviations_and_dates(self):
        for text, expect in (
                ("The fee is $3.50 today. Pay at the desk.", ["The fee is $3.50 today.", "Pay at the desk."]),
                ("Dr. Lee will see you at 9 a.m. tomorrow. Bring the form.", ["Dr. Lee will see you at 9 a.m. tomorrow.", "Bring the form."]),
                ("We meet on Dec. 19 in the east hall. Bring coffee.", ["We meet on Dec. 19 in the east hall.", "Bring coffee."]),
                ("Version 2.1 is out and it costs 1,200 dollars. Good.", ["Version 2.1 is out and it costs 1,200 dollars.", "Good."]),
                ("Ask J. Smith about it. He knows.", ["Ask J. Smith about it.", "He knows."])):
            for step in (1, 2, 5, 100):
                with self.subTest(text=text, step=step):
                    self.assertEqual(self.run_stream(text, step=step), expect)

    def test_a_long_run_without_a_stop_is_cut_at_a_semantic_pause_not_a_token_count(self):
        out = self.run_stream("When you get to the station, turn left at the bakery, then walk past the old library until you see the river.")
        self.assertGreaterEqual(len(out), 2)
        self.assertTrue(all(c.endswith((",", ".")) for c in out), out)

    def test_other_locales(self):
        self.assertEqual(self.run_stream("今日は晴れです。明日は雨です。", "ja", 2), ["今日は晴れです。", "明日は雨です。"])
        self.assertEqual(self.run_stream("Sr. García llega hoy. Habla con él.", "es", 4), ["Sr. García llega hoy.", "Habla con él."])
        self.assertEqual(self.run_stream("Das ist z.B. ein Test. Gut.", "de", 3), ["Das ist z.B. ein Test.", "Gut."])
        self.assertEqual(self.run_stream("Bonjour Mme. Durand. Merci.", "fr-CA", 3), ["Bonjour Mme. Durand.", "Merci."])


class Prefetch(unittest.TestCase):
    def test_underruns_raise_the_depth_and_a_clean_run_lowers_it(self):
        planner = vn.PrefetchPlanner()
        self.assertEqual(planner.depth, 1)
        self.assertEqual(planner.played(False), 2)
        self.assertEqual(planner.played(False), 3)
        self.assertEqual(planner.played(False), 3, "capped")
        for _ in range(5): planner.played(True)
        self.assertEqual(planner.depth, 3)
        self.assertEqual(planner.played(True), 2)
        self.assertEqual(planner.underruns, 3)


def tone(ms, rate=24000, amp=0.4):
    return array("h", [int(amp * 32767 * math.sin(i / 7)) for i in range(rate * ms // 1000)])


def silence(ms, rate=24000):
    return array("h", [0] * (rate * ms // 1000))


class Joins(unittest.TestCase):
    RATE = 24000

    def test_double_silence_becomes_one_pause_and_the_sound_is_whole(self):
        a, b = tone(300) + silence(260), silence(240) + tone(300)
        joined = vn.join(a.tobytes(), b.tobytes(), self.RATE)
        data = array("h"); data.frombytes(joined)
        start, end = vn._edges(data, self.RATE)
        # The pause between the two sounds is what is left of both silences: about JOIN_GAP_MS, not 500 ms.
        gaps, run = [], 0
        for sample in data[start:end]:
            if abs(sample) < 400: run += 1
            elif run: gaps.append(run); run = 0
        self.assertLessEqual(max(gaps) * 1000 // self.RATE, vn.JOIN_GAP_MS + vn.KEEP_EDGE_MS * 2 + 10)
        sound = [s for s in data if abs(s) > 400]
        self.assertEqual(len(sound), len([s for s in a + b if abs(s) > 400]), "no sample of the sound is lost")

    def test_a_soft_consonant_just_outside_the_level_is_kept(self):
        soft = array("h", [int(0.006 * 32767)] * (self.RATE // 100))      # 10 ms under the silence level, before the vowel
        clip = silence(100) + soft + tone(200)
        out = array("h"); out.frombytes(vn.trim_silence(clip.tobytes(), self.RATE, lead_ms=0, tail_ms=0))
        self.assertGreaterEqual(len([s for s in out if s]), len([s for s in soft if s]) + len([s for s in tone(200) if s]) - 1)

    def test_all_silence_and_empty_input(self):
        self.assertEqual(vn.trim_silence(b"", self.RATE, lead_ms=10, tail_ms=10), b"")
        self.assertEqual(vn.trim_silence(silence(300).tobytes(), self.RATE, lead_ms=10, tail_ms=10), b"")


class GuideAndProfiles(unittest.TestCase):
    def test_pace_and_pronunciation_are_checked_and_applied_to_whole_words_only(self):
        guide = vn.clean_guide({"pace": 0.9, "words": {"Kairos": "KY-ross", "Kip": "kip"}})
        self.assertEqual(vn.apply_words("Kairos and Kipper met Kip.", guide), "KY-ross and Kipper met kip.")
        for bad in ({"pace": 2}, {"pace": "fast"}, {"words": {"": "x"}}, {"words": {"a": "x" * 90}}):
            with self.assertRaises(ValueError):
                vn.clean_guide(bad)

    def test_an_engine_that_cannot_do_it_is_refused_with_a_reason(self):
        with self.assertRaises(ValueError) as caught:
            vn.check_options("voicebox", {"pace": 1.1})
        self.assertIn("cannot change its pace", str(caught.exception))
        with self.assertRaises(ValueError):
            vn.check_options("elevenlabs", {"words": {"Kip": "kip"}})
        vn.check_options("kokoro", {"pace": 1.1, "words": {"Kip": "kip"}})
        with self.assertRaises(ValueError):
            vn.check_options("unknown-engine", {"pace": 1.0})

    def test_the_guide_is_kept_per_account_and_survives_a_bad_file(self):
        self.assertEqual(vn.save_guide({"pace": 1.1, "words": {"Kairos": "KY-ross"}}), {"pace": 1.1, "words": {"Kairos": "KY-ross"}})
        self.assertEqual(vn.load_guide()["pace"], 1.1)
        vn._guide_path().write_text("{not json", encoding="utf-8")
        self.assertEqual(vn.load_guide(), {})

    def test_kip_is_calm_chat_is_neutral_and_the_guide_wins(self):
        self.assertEqual(vn.profile("kip")["style"], "calm")
        self.assertLess(vn.profile("kip")["pace"], 1.0)
        self.assertEqual(vn.profile("chat")["pace"], 1.0)
        self.assertEqual(vn.profile("kip", {"pace": 1.2})["pace"], 1.2)

    def test_a_bot_keeps_its_voice(self):
        voices = ["af_heart", "am_adam", "bf_emma", "bm_george"]
        first = vn.stable_voice("bot-1", voices)
        self.assertEqual(first, vn.stable_voice("bot-1", list(reversed(voices))), "same bot, same voice, whatever order they arrive in")
        self.assertEqual(vn.stable_voice("bot-1", voices, chosen="bm_george"), "bm_george", "a chosen voice wins")
        self.assertEqual(vn.stable_voice("bot-1", voices, chosen="gone"), first, "a voice that is no longer there falls back to the stable one")
        self.assertIsNone(vn.stable_voice("bot-1", []))
        self.assertGreater(len({vn.stable_voice(f"bot-{i}", voices) for i in range(30)}), 1, "bots do not all share one voice")

    def test_the_flag_decides(self):
        with patch.object(host_features, "enabled", return_value=False):
            self.assertFalse(vn.enabled())
        with patch.object(host_features, "enabled", lambda name: name == "voice_natural"):
            self.assertTrue(vn.enabled())


class Wiring(unittest.IsolatedAsyncioTestCase):
    """The guide reaches what a voice engine is given, and its route is off until the flag is on."""

    async def test_pronunciations_and_no_stage_directions_reach_the_engine_only_when_on(self):
        from core import call_voices
        sent = []

        async def engine(config, text, model, voice):
            sent.append(text)
            yield {"audio": b"\0\0"}
        vn.save_guide({"words": {"Kairos": "KY-ross"}})
        for on in (False, True):
            sent.clear()
            with patch.object(host_features, "enabled", lambda name, on=on: on and name == "voice_natural"), \
                    patch.object(call_voices, "configuration", lambda: {"protocol": "kokoro"}), patch.object(call_voices, "_engine", engine):
                [item async for item in call_voices.pcm("Kairos is ready [laughs].", "m", "v")]
            self.assertEqual(sent, ["KY-ross is ready." if on else "Kairos is ready [laughs]."])

    async def test_the_route_is_404_while_off_and_refuses_what_the_voice_cannot_do(self):
        import httpx
        from fastapi import FastAPI
        from core.middleware import require_user
        from core import call_voices
        from routes.call_routes import router
        app = FastAPI(); app.include_router(router); app.dependency_overrides[require_user] = lambda: "david"
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as client:
            with patch.dict(host_features.FEATURES, {"voice_natural": False}):
                self.assertEqual((await client.get("/api/agent-calls/voice-guide")).status_code, 404)
            with patch.object(host_features, "enabled", lambda name: name == "voice_natural"), \
                    patch.object(call_voices, "configuration", lambda: {"protocol": "voicebox"}):
                self.assertEqual((await client.put("/api/agent-calls/voice-guide", json={"pace": 1.1})).status_code, 422)
                ok = await client.put("/api/agent-calls/voice-guide", json={"words": {"Kip": "kip"}})
                self.assertEqual(ok.json(), {"guide": {"words": {"Kip": "kip"}}})
                body = (await client.get("/api/agent-calls/voice-guide")).json()
                self.assertEqual(body["kip"]["style"], "calm")


if __name__ == "__main__":
    unittest.main(verbosity=1)
