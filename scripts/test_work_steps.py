"""A reply's work strip data (core/work_steps.py, services/chat_service._work_extra, core/runs.Tally.chars_at, 2026-12-04).

Names, kinds, targets and outcomes only; where the final answer starts; no model, no network.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_work_steps.py
"""
import json
import os
import shutil
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
fixture_path = ROOT / "data" / f"test-work-steps-{os.getpid()}"
fixture_path.mkdir(parents=True, exist_ok=True)
os.environ["JARVIS_DATA_DIR"] = str(fixture_path)
os.environ.pop("AUTH_ENABLED", None)

from core import runs, work_steps  # noqa: E402
from services import chat_service  # noqa: E402


def tearDownModule():
    shutil.rmtree(fixture_path, ignore_errors=True)


def turn(*script):
    """A Tally fed a script: ("text", s) | ("start", id, name, input) | ("finish", id, ok, output)."""
    tally = runs.Tally()
    for item in script:
        if item[0] == "text":
            tally.add(runs.text(item[1]))
        elif item[0] == "start":
            tally.add(runs.tool_started(item[1], item[2], item[3]))
        else:
            tally.add(runs.tool_finished(item[1], item[2], item[3]))
    return tally, "".join(p for p in tally.parts)


class KindTests(unittest.TestCase):
    def test_tools_are_sorted_by_name(self):
        for name, kind in [("Bash", "terminal"), ("PowerShell", "terminal"), ("shell", "terminal"), ("Edit", "edit"), ("Write", "edit"),
                           ("apply_patch", "edit"), ("Read", "read"), ("Grep", "read"), ("Glob", "read"), ("WebSearch", "search"),
                           ("web_search", "search"), ("WebFetch", "web"), ("Skill", "skills"), ("browser_open", "browser"),
                           ("mcp__hive_mind__computer", "computer"), ("mcp__hive_mind__create_note", "memory"),
                           ("mcp__hive_mind__read_note", "memory"), ("Task", "agent"), ("TodoWrite", "other"), (None, "other")]:
            self.assertEqual(work_steps.kind_of(name), kind, name)


class AnswerTests(unittest.TestCase):
    def test_the_answer_is_the_text_after_the_last_tool_call(self):
        first, second = "Let me look.", " Checking the schema."
        text = first + second + " Done: it has 3 tables."
        self.assertEqual(text[work_steps.answer_start(text, [len(first), len(first + second)]):], " Done: it has 3 tables.")

    def test_no_tool_call_means_no_notes(self):
        self.assertEqual(work_steps.answer_start("Just an answer.", []), 0)

    def test_a_reply_that_ended_on_a_tool_call_answers_with_its_last_text(self):
        text = "First note. Last words before the tool."
        self.assertEqual(text[work_steps.answer_start(text, [11, len(text)]):], " Last words before the tool.")
        self.assertEqual(work_steps.answer_start("  \n", [2, 3]), 3, "nothing to show at all: no answer text, no notes shown twice")

    def test_marks_past_the_end_are_clamped(self):
        self.assertEqual(work_steps.answer_start("abc", [99]), 0, "a mark past the end ends on the text, which is then all the answer")


class SavedShapeTests(unittest.TestCase):
    def work(self, tally, reply, **kw):
        return chat_service._work_extra(tally, reply, None, False)

    def test_a_turn_with_no_tool_call_keeps_no_work(self):
        tally, reply = turn(("text", "Hello."))
        self.assertEqual(self.work(tally, reply), {})

    def test_steps_keep_names_kinds_targets_and_outcomes_never_results(self):
        tally, _ = turn(("text", "Let me check. "), ("start", "a", "Read", json.dumps({"file_path": "db/schema.sql"})),
                        ("finish", "a", True, "SECRET FILE CONTENT"), ("text", "Now editing. "),
                        ("start", "b", "Bash", json.dumps({"command": "npm test -- schema"})), ("finish", "b", False, "12 failed, token=abc"),
                        ("text", "Two tests fail."))
        reply = "".join(tally.parts)
        extra = self.work(tally, reply)
        work = extra["work"]
        self.assertEqual([(s["kind"], s["name"], s["target"], s["ok"]) for s in work["steps"]],
                         [("read", "Read", "db/schema.sql", True), ("terminal", "Bash", "npm test -- schema", False)])
        self.assertEqual(reply[work["answer_from"]:], "Two tests fail.")
        self.assertEqual(work["more"], 0)
        text = json.dumps(extra)
        for word in ("SECRET", "token=abc", "12 failed"):
            self.assertNotIn(word, text, "a result is never kept on the reply")
        for step in work["steps"]:
            self.assertEqual(set(step) - {"chip"}, {"name", "kind", "target", "ok", "seconds", "at"})

    def test_a_connector_call_carries_its_chip_and_a_stopped_call_has_no_outcome(self):
        tally, _ = turn(("start", "c", "mcp__claude_ai_Atlassian__getJiraIssue", json.dumps({"issueIdOrKey": "FS-1"})),)
        step = self.work(tally, "")["work"]["steps"][0]
        self.assertEqual(step["kind"], "connector")
        self.assertEqual(step["chip"]["name"], "Atlassian")
        self.assertIsNone(step["ok"])

    def test_a_long_run_is_capped_and_says_how_many_were_left_out(self):
        script = [("text", "x")]
        for i in range(8):
            script += [("start", f"t{i}", "Read", json.dumps({"file_path": f"f{i}"})), ("finish", f"t{i}", True, "")]
        tally, reply = turn(*script)
        with patch.object(work_steps, "MAX_STEPS", 3):
            work = self.work(tally, reply)["work"]
        self.assertEqual((len(work["steps"]), work["more"]), (3, 5))

    def test_the_stored_timeline_is_unchanged(self):
        tally, _ = turn(("start", "a", "Read", "{}"), ("finish", "a", True, "x"))
        self.assertEqual({"at", "kind", "name", "ok", "detail", "seconds"}, set(tally.timeline[0]))


if __name__ == "__main__":
    unittest.main()
