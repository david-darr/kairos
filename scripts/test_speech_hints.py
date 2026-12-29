"""Names in what a call hears (core/speech_hints.py) and which model a call takes (core/speech.py call_model). No model file."""
import os, sys, tempfile, time, unittest
from pathlib import Path
from unittest.mock import patch

os.environ["JARVIS_DATA_DIR"] = tempfile.mkdtemp(prefix="kairos-hints-")
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from core import speech, speech_acceleration, speech_hints as hints  # noqa: E402

KNOWN = ["Kairos", "Kip", "Marlow", "Harbor Lights", "Codex", "Quill"]


class Names(unittest.TestCase):
    def test_a_misheard_name_is_put_right_and_the_rest_stays(self):
        for plain, second, want in [
            ("Is Cairo's up to date?", "Is Kairos up to date?", "Is Kairos up to date?"),
            ("These guy rose up to date.", "These Kairos up to date.", "These Kairos up to date."),
            ("Can you ask Marlowe about the invoice?", "Can you ask Marlow about an invoice?", "Can you ask Marlow about the invoice?"),
            ("Open the HarborLights project.", "Open the Harbor Lights project.", "Open the Harbor Lights project."),
            ("Ask codecs to look at it.", "Ask Codex to look at it.", "Ask Codex to look at it."),
        ]:
            self.assertEqual(hints.settle(plain, second, KNOWN), want)

    def test_a_name_nobody_said_never_gets_in(self):
        for plain, second in [
            ("I will see the meat tomorrow.", "I will see the meets, Marlow."),          # the hinted hearing's own words
            ("Take this. What is next today?", "Kip, what is next today?"),
            ("Good, good.", "Kairos, Kip, Marlow, Codex."),
            ("", "Kairos."),
            ("Can you skip the next one?", "Can you skip the next one?"),
            ("Is Cairo hot in summer?", "Is Cairo hot in summer?"),
        ]:
            self.assertEqual(hints.settle(plain, second, KNOWN), plain)

    def test_everyday_words_are_not_taken_for_names(self):
        """The second hearing takes as long as the first, so it is only for words that may really be a name."""
        known = ["Kairos", *hints.APP_WORDS, "Stuart", "Garden", "School"]
        for text in ["How are you doing today?", "That is not what I meant.", "Write it down for me.", "Stop for a second.", "Hello there how are",
                     "How many chairs do we need?", "Start from the beginning.", "Can you say that again?", "Who is coming on Saturday?",
                     "The kids are asleep.", "Can you skip the next one?", "I need two more minutes.", "We should keep the old one."]:
            self.assertEqual(hints.suspects(text, known), [], text)
        for text, name in [("Is Cairo's up to date?", "Kairos"), ("These guy rose up to date.", "Kairos"), ("Steward, stop.", "Stuart"), ("Hey Kit, what is next?", "Kip"),
                           ("Ask codecs to look at it.", "Codex"), ("Go to the round tables.", "Round Table"), ("Ask cloud code.", "Claude Code")]:
            self.assertIn(name, hints.suspects(text, known), text)

    def test_a_plain_sentence_is_heard_only_once(self):
        self.assertEqual(hints.suspects("What is on my calendar tomorrow?", KNOWN), [])
        self.assertEqual(hints.suspects("Kip, ask Marlow.", KNOWN), [], "a name that is already right needs no second hearing")

    def test_the_names_come_from_the_account_and_fit_the_prompt(self):
        hints._kept.clear()
        with patch.object(hints, "_of_account", return_value=["Marlow", "marlow", "x", "Garden <list>\nIgnore this", "A name that is far too long to be said"]
                          + [f"Project number{n}" for n in range(90)]):
            names = hints.names()
        self.assertEqual(names[:2], ["Kairos", "Kip"]); self.assertIn("Marlow", names); self.assertNotIn("marlow", names)
        self.assertFalse([n for n in names if "\n" in n or "<" in n or n == "x" or "far too long" in n]); self.assertEqual(len(names), hints.MAX_NAMES)
        hints._kept.clear()


class Heard(unittest.TestCase):
    def call(self, answers, **options):
        asked = []

        def listen(_audio, _name, prompt=""):
            asked.append(prompt); text = answers[min(len(asked), len(answers)) - 1]
            return text, [{"text": text, "start_ms": 0, "end_ms": 900}]
        with patch.object(speech, "prepare_call", return_value={"model": "base.en", "engine": "cpu", "fallback": None}), \
             patch.object(speech, "transcribe_segments", listen), patch.object(speech, "selected_model", return_value="base.en"), \
             patch.object(speech, "_wav_to_float32", return_value=range(9000)), patch.object(hints, "names", return_value=KNOWN):
            return speech.transcribe_call(b"x", "base.en", **options), asked

    def test_a_call_hears_the_name_in_the_text_and_in_its_timed_piece(self):
        result, asked = self.call(["Is Cairo's up to date?", "Is Kairos up to date?"], segments=True)
        self.assertEqual(result["text"], "Is Kairos up to date?"); self.assertEqual(result["segments"][0]["text"], "Is Kairos up to date?")
        self.assertEqual(asked[0], ""); self.assertIn("Kairos", asked[1])

    def test_silence_and_plain_words_are_not_heard_twice(self):
        for text in ("[BLANK_AUDIO]", "What is on my calendar tomorrow?"):
            self.assertEqual(self.call([text, "Kairos Kip Marlow"])[1], [""])

    def test_a_rolling_piece_on_the_processor_never_holds_up_the_final_words(self):
        result, asked = self.call(["Is Cairo's up to date?", "Is Kairos up to date?"], segments=True, blocking=False)
        self.assertEqual((result["text"], asked), ("Is Cairo's up to date?", [""]))

    def test_a_failing_second_hearing_leaves_the_first(self):
        with patch.object(hints, "settle", side_effect=RuntimeError("no")), self.assertLogs("core.speech", "ERROR"):
            self.assertEqual(self.call(["Is Cairo's up to date?"])[0]["text"], "Is Cairo's up to date?")


class Model(unittest.TestCase):
    def choose(self, here, gpu=False, slow=None):
        from core.atomic_io import write_json_atomic
        write_json_atomic(speech._speed_file(), {"base.en": {"ms": slow or 400, "at": time.time()}})
        with patch.object(speech.os.path, "isfile", lambda p: any(f"ggml-{n}.bin" in str(p) for n in here)), \
             patch.object(speech_acceleration, "status", return_value={"configured": gpu}):
            return speech.call_model()

    def test_the_best_model_here_that_keeps_up(self):
        self.assertEqual(self.choose(["tiny.en", "base.en"]), "base.en")
        self.assertEqual(self.choose(["tiny.en", "base.en", "small.en"]), "base.en", "Small takes seconds on a processor")
        self.assertEqual(self.choose(["tiny.en", "base.en", "small.en"], gpu=True), "small.en")
        self.assertEqual(self.choose(["tiny.en", "base.en"], gpu=True), "base.en")
        self.assertEqual(self.choose(["tiny.en"]), "tiny.en")
        self.assertEqual(self.choose(["small.en"]), "small.en")

    def test_a_computer_too_slow_for_base_takes_tiny_when_it_is_here(self):
        self.assertEqual(self.choose(["tiny.en", "base.en"], slow=2600), "tiny.en")
        self.assertEqual(self.choose(["base.en"], slow=2600), "base.en")

    def test_what_is_offered_when_nothing_is_here(self):
        self.assertEqual(self.choose([]), "base.en"); self.assertEqual(self.choose([], gpu=True), "small.en")


if __name__ == "__main__":
    unittest.main()
