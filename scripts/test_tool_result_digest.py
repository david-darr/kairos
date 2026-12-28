"""2.4.0, Token §3: long command output reaches the model as a digest (core/context_results.py, host feature
tool_result_digest, off by default). Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_tool_result_digest.py
"""
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-digest-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from core import context_results as cr, host_features, tool_registry  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402


def test_log(failures_at=(1500,), lines=3000):
    rows = [f"exit_code=1", "stdout:"]
    for i in range(lines):
        if i in failures_at:
            rows += [f"FAIL: test_case_{i} (suite.Tests)", "Traceback (most recent call last):",
                     f'  File "app.py", line {i}, in handler', "AssertionError: 2 != 3"]
        else:
            rows.append(f"test_case_{i} ... ok " + "x" * 20)
    rows += ["stderr:", "Ran 3000 tests", "FAILED (failures=1)"]
    return "\n".join(rows)


def first_line(page):
    """The first line of a read_tool_result page, inside its fence."""
    return re.split(r"<<<UNTRUSTED-[0-9a-f]+>>>\n", page, maxsplit=1)[1].split("\n", 1)[0]


class DigestTests(unittest.TestCase):
    def setUp(self):
        self.sid = session_manager.create_session("digest")["id"]
        self.ctx = tool_registry.ToolContext(session_id=self.sid, turn_taint=TurnTaint())

    def on(self):
        return patch.object(cr, "digest_enabled", return_value=True)

    def test_off_keeps_the_plain_excerpt(self):
        self.enterContext(patch.dict(host_features.FEATURES, {"tool_result_digest": False}))
        text = test_log()
        out = cr.bounded(text, self.ctx, name="run_shell")
        self.assertNotIn("FAIL: test_case_1500", out, "the plain excerpt stops at 16,000 characters")
        self.assertIn("Use read_tool_result", out)

    def test_the_middle_failure_and_the_end_reach_the_model(self):
        text = test_log()
        with self.on():
            out = cr.bounded(text, self.ctx, name="run_shell")
        self.assertLessEqual(len(out), cr.TEXT_LIMIT + 2000)
        for wanted in ("FAIL: test_case_1500", "AssertionError: 2 != 3", "FAILED (failures=1)", "exit_code=1",
                       "Lines that look like failures", "lines are not shown"):
            self.assertIn(wanted, out)
        revision = re.search(r"revision ([0-9a-f]{12})", out)[1]
        import hashlib
        self.assertEqual(revision, hashlib.sha256(text.encode()).hexdigest()[:12])
        self.assertIn("UNTRUSTED", out, "the digest is fenced as outside data")
        self.assertTrue(self.ctx.turn_taint.tainted)

    def test_offsets_point_at_the_failure_in_the_saved_original(self):
        text = test_log()
        with self.on():
            out = cr.bounded(text, self.ctx, name="run_shell")
        offset = int(re.search(r"\(offset (\d+)\): FAIL: test_case_1500", out)[1])
        reference = re.search(r"/chat-files/[a-f0-9]+", out)[0]
        self.assertEqual(first_line(cr.read(self.ctx, reference, offset, None)), "FAIL: test_case_1500 (suite.Tests)")

    def test_offsets_hold_for_windows_line_endings(self):
        text = test_log().replace("\n", "\r\n")
        with self.on():
            out = cr.bounded(text, self.ctx, name="run_shell")
        offset = int(re.search(r"\(offset (\d+)\): FAIL: test_case_1500", out)[1])
        reference = re.search(r"/chat-files/[a-f0-9]+", out)[0]
        self.assertEqual(first_line(cr.read(self.ctx, reference, offset, None)), "FAIL: test_case_1500 (suite.Tests)")

    def test_only_command_tools_and_only_long_output(self):
        text = test_log()
        with self.on():
            self.assertNotIn("Lines that look like failures", cr.bounded(text, self.ctx, name="read_repo_file"))
            short = "exit_code=1\nFAIL: x"
            self.assertEqual(cr.bounded(short, self.ctx, name="run_shell"), short)

    def test_a_digest_too_big_falls_back_to_the_plain_excerpt(self):
        # Failures spaced apart, each with its context: too many lines to fit even the smallest digest shape.
        text = "\n".join(("FAIL " if i % 10 == 5 else "ok ") + "y" * 390 for i in range(400))
        with self.on():
            out = cr.bounded(text, self.ctx, name="run_shell")
        self.assertNotIn("Lines that look like failures", out)
        self.assertIn("Use read_tool_result", out)

    def test_a_save_failure_keeps_the_whole_original(self):
        text = test_log()
        with self.on(), patch.object(cr, "_save", side_effect=OSError("disk full")):
            self.assertEqual(cr.bounded(text, self.ctx, name="run_shell"), text)

    def test_the_end_shows_for_every_length_between_the_two_windows(self):
        for count in (41, 70, 100, 101):
            rows = [f"line {i} " + "q" * 420 for i in range(count - 1)] + ["FAILED (failures=1) at the very end"]
            text = "\n".join(rows)
            self.assertGreater(len(text), cr.TEXT_LIMIT)
            with self.subTest(count=count), self.on():
                out = cr.bounded(text, self.ctx, name="run_shell")
                self.assertIn("The end (lines", out)
                self.assertIn("FAILED (failures=1) at the very end", out)
                shown = int(re.search(r"\n([\d,]+) lines are not shown", out)[1].replace(",", ""))
                printed = len(re.findall(r"^line \d+ ", out, re.MULTILINE)) + len(re.findall(r"\(offset \d+\): line ", out))
                self.assertEqual(shown + printed + 1, count, "every line is either shown or counted as not shown")

    def test_long_lines_get_a_smaller_digest_and_say_what_was_cut(self):
        rows = [f"row {i} " + "w" * 600 for i in range(300)] + ["FAILED at the end"]
        with self.on():
            out = cr.bounded("\n".join(rows), self.ctx, name="run_shell")
        self.assertIn("FAILED at the end", out)
        self.assertIn("characters of long lines are cut", out)

    def test_passing_output_has_no_failure_section(self):
        text = "exit_code=0\nstdout:\n" + "\n".join(f"step {i} ok " + "z" * 30 for i in range(2000))
        with self.on():
            out = cr.bounded(text, self.ctx, name="run_shell")
        self.assertNotIn("Lines that look like failures", out)
        self.assertIn("step 1999 ok", out)


class RangeMergeTests(unittest.TestCase):
    """Token §3, range merging (host feature tool_result_range_merge): a page of a saved result that overlaps what
    this turn already returned carries only the new characters."""

    def setUp(self):
        self.sid = session_manager.create_session("ranges")["id"]
        self.taint = TurnTaint()
        self.ctx = tool_registry.ToolContext(session_id=self.sid, turn_taint=self.taint)
        self.text = "".join(f"{i:07d}\n" for i in range(6000))    # 48,000 characters, each line its own offset
        self.limit = cr.TEXT_LIMIT

    def on(self):
        return patch.object(cr, "merge_enabled", return_value=True)

    def saved(self, text=None):
        out = cr.bounded(text or self.text, self.ctx, name="web_fetch")
        return re.search(r"/chat-files/[^\s,]+?(?=[.,]?(\s|$))", out).group(0)

    def body(self, page):
        return "".join(re.findall(r"<<<UNTRUSTED-[0-9a-f]+>>>\n(.*?)\n<<<END", page, flags=re.S)) if "<<<END" in page \
            else page

    def test_off_an_overlapping_page_is_whole(self):
        self.enterContext(patch.dict(host_features.FEATURES, {"tool_result_range_merge": False}))
        self.assertIn("tool_result_range_merge", host_features.advertised())
        ref = self.saved()
        a = cr.read(self.ctx, ref, 8000, None)
        b = cr.read(self.ctx, ref, 8000, None)
        self.assertEqual(re.sub(r"UNTRUSTED-[0-9a-f]+", "N", a), re.sub(r"UNTRUSTED-[0-9a-f]+", "N", b))
        self.assertEqual(self.taint.read_ranges, {})

    def test_an_overlap_with_the_first_excerpt_returns_only_the_new_part(self):
        with self.on():
            ref = self.saved()      # characters 0 to 16,000 went out with the result itself
            page = cr.read(self.ctx, ref, 8000, None)
        self.assertIn(f"Characters {self.limit} to {8000 + self.limit}:", page)
        self.assertIn(self.text[self.limit:self.limit + 40], page)
        self.assertNotIn(self.text[8000:8040], page, "what the model already holds is not sent again")
        self.assertIn("Left out: 8000 characters", page)
        self.assertIn(f"Next offset: {8000 + self.limit}", page)
        self.assertIn("UNTRUSTED", page, "the new part keeps its fence")
        self.assertTrue(self.taint.tainted)

    def test_a_page_already_returned_is_not_sent_again_then_is_on_the_second_ask(self):
        with self.on():
            ref = self.saved()
            first = cr.read(self.ctx, ref, self.limit, None)
            again = cr.read(self.ctx, ref, self.limit, None)
            third = cr.read(self.ctx, ref, self.limit, None)
        self.assertIn(self.text[self.limit:self.limit + 40], first)
        self.assertTrue(again.startswith("Not sent again: characters 16000 to 32000"))
        self.assertIn("Next offset: 32000", again)
        self.assertNotIn("UNTRUSTED", again)
        self.assertIn(self.text[self.limit:self.limit + 40], third, "asking once more is the refresh")
        self.assertNotIn("Left out", third)

    def test_a_gap_between_two_pages_is_filled_without_repeating_them(self):
        with self.on():
            ref = self.saved()                       # 0 to 16,000
            cr.read(self.ctx, ref, 24000, None)      # 24,000 to 40,000
            page = cr.read(self.ctx, ref, 12000, None)   # 12,000 to 28,000: only 16,000 to 24,000 is new
        self.assertIn("Characters 16000 to 24000:", page)
        self.assertIn("Left out: 8000 characters", page)
        self.assertEqual(self.taint.read_ranges[ref.removeprefix("/chat-files/")], [(0, 40000)])

    def test_nothing_is_merged_across_turns_or_results(self):
        with self.on():
            ref = self.saved()
            other = self.saved(self.text + "another result\n")
            self.assertNotEqual(ref, other)
            cr.read(self.ctx, ref, self.limit, None)
            elsewhere = cr.read(self.ctx, other, self.limit, None)
            self.taint.reset()                       # the next turn
            later = cr.read(self.ctx, ref, self.limit, None)
        for page in (elsewhere, later):
            self.assertNotIn("Left out", page)
            self.assertNotIn("Not sent again", page)
            self.assertIn(self.text[self.limit:self.limit + 40], page)

    def test_a_digest_is_not_counted_as_returned_characters(self):
        with self.on(), patch.object(cr, "digest_enabled", return_value=True):
            out = cr.bounded(test_log(), self.ctx, name="run_shell")
            ref = re.search(r"/chat-files/[^\s,]+?(?=[.,]?(\s|$))", out).group(0)
            page = cr.read(self.ctx, ref, 0, None)
        self.assertNotIn("Left out", page)
        self.assertNotIn("Not sent again", page)

    def test_without_a_turn_record_every_page_is_whole(self):
        with self.on():
            ref = self.saved()
            ctx = tool_registry.ToolContext(session_id=self.sid, turn_taint=None)
            a, b = cr.read(ctx, ref, 0, None), cr.read(ctx, ref, 0, None)
        self.assertNotIn("Not sent again", a + b)


class DigestMoreTests(unittest.TestCase):
    """Audit row 12: the digest also covers file reads, test logs from any tool and connector (MCP) results."""

    def setUp(self):
        self.sid = session_manager.create_session("digest-more")["id"]
        self.ctx = tool_registry.ToolContext(session_id=self.sid, turn_taint=TurnTaint())

    def more(self):
        return patch.object(cr, "digest_more_enabled", return_value=True)

    def test_off_a_file_read_and_a_connector_result_stay_plain(self):
        self.enterContext(patch.dict(host_features.FEATURES, {"tool_result_digest_more": False}))
        text = test_log()
        for name in ("read_repo_file", "mcp__crm__search"):
            out = cr.bounded(text, self.ctx, name=name)
            self.assertNotIn("revision", out)
            self.assertIn("Use read_tool_result", out)

    def test_a_file_read_shows_start_and_end_without_failure_lines(self):
        text = "\n".join(f"line {i} FAIL not really" if i == 700 else f"line {i} " + "z" * 30 for i in range(2000))
        with self.more():
            out = cr.bounded(text, self.ctx, name="read_repo_file")
        self.assertIn("(revision ", out)
        self.assertIn("line 0 ", out)
        self.assertIn("line 1999 ", out)
        self.assertNotIn("Lines that look like failures", out)
        self.assertIn("Use read_tool_result", out)
        self.assertLess(len(out), len(text) // 4)

    def test_the_feature_itself_turns_it_on(self):
        for on in (True, False):
            with patch.dict(host_features.FEATURES, {"tool_result_digest_more": on}):
                self.assertEqual("(revision " in cr.bounded(test_log(), self.ctx, name="read_repo_file"), on)

    def test_a_connector_result_shows_the_failure_in_the_middle(self):
        with self.more():
            out = cr.bounded(test_log(), self.ctx, name="mcp__ci__run_tests")
        self.assertIn("test_case_1500", out)
        self.assertIn("FAILED (failures=1)", out)

    def test_a_few_very_long_lines_keep_the_plain_excerpt(self):
        """JSON on one line, or a document of long paragraphs: a digest would show a few hundred characters of it."""
        import json
        rows = json.dumps([{"id": i, "name": f"Contact {i}", "city": "Oslo"} for i in range(900)])
        prose = "\n\n".join(f"Paragraph {i}. " + "A sentence about the plan. " * 60 for i in range(80))
        with self.more(), patch.object(cr, "digest_enabled", return_value=True):
            for name, text in (("mcp__crm__search", rows), ("run_shell", rows), ("read_document", prose), ("mcp__docs__read", prose)):
                out = cr.bounded(text, self.ctx, name=name)
                self.assertNotIn("(revision ", out, name)
                self.assertIn(text[:cr.TEXT_LIMIT], out, name)

    def test_the_first_line_says_what_it_is(self):
        with self.more():
            self.assertIn("\nThe text, 3,005 lines", cr.bounded(test_log(lines=3000, failures_at=()), self.ctx, name="read_repo_file"))
            self.assertIn("\nThe result, 3,005 lines", cr.bounded(test_log(lines=3000, failures_at=()), self.ctx, name="mcp__ci__log"))

    def test_the_original_stays_readable_and_a_save_failure_keeps_it_whole(self):
        text = test_log()
        with self.more():
            out = cr.bounded(text, self.ctx, name="mcp__ci__run_tests")
            url = re.search(r"/chat-files/[a-f0-9]+", out)[0]
            self.assertIn("test_case_0 ", cr.read(self.ctx, url, 0, None))
            with patch.object(cr, "_save", side_effect=OSError("disk full")):
                self.assertEqual(cr.bounded(text, self.ctx, name="mcp__ci__run_tests"), text)


if __name__ == "__main__":
    unittest.main(verbosity=2)
