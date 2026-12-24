"""A chat too long for the model it moves to (found live 2026-12-06). No model or network.

A chat that ran ~260 messages on Codex (which keeps its own context) stored ~1,000,000 characters and never
compacted. Switched to Claude Code with no CLI session, every message replayed all of it, Claude Code answered
"Prompt is too long", the failed turn recorded no session, so it failed again forever; Compact sent the same
whole transcript to one summary call and failed too. What these prove:
- a fresh Claude Code session replays only the newest messages that fit a third of the window, whole, with a
  note saying how many were left out, and keeps a compaction summary when there is one;
- a short chat replays exactly as before; a lone oversized latest message is clipped, never dropped;
- a transcript too big for one summary request is summarised in order with a rolling summary, each call
  within budget; a small one makes exactly one call;
- a prompt-too-long Claude Code failure reads as "too long, press Compact", and no other error changes.
"""
import asyncio
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))
from test_data_support import TestDataDirectory  # noqa: E402

_DATA = TestDataDirectory("kairos-long-history-")
os.environ["JARVIS_DATA_DIR"] = _DATA.name

import app as kairos  # noqa: E402,F401  (first, so the account layout settles before any store opens)
from core.session_manager import session_manager  # noqa: E402
from services import chat_service  # noqa: E402

CLAUDE = {"id": "claude-1", "name": "Claude Code", "kind": "claude_cli", "model": "claude-sonnet-5-5"}
LOCAL = {"id": "local", "name": "Local", "kind": "local", "model": "m", "num_ctx": 8192}
HEADER = "[This chat has history from before this connection"


class Replay(unittest.TestCase):
    def setUp(self):
        self.sid = session_manager.create_session("long")["id"]

    def fill(self, count, size):
        for n in range(count):
            session_manager.append_message(self.sid, "user" if n % 2 == 0 else "assistant", f"m{n:04d} " + "x" * size)
        session_manager.append_message(self.sid, "user", "the current message")  # excluded, as in a real turn

    def prime(self):
        return chat_service._prime_with_history(self.sid, True, CLAUDE, "NOW")

    def test_a_million_character_history_replays_under_budget_newest_kept(self):
        self.fill(260, 3840)  # about 1,000,000 characters
        budget = chat_service._replay_budget_chars(CLAUDE, self.sid)
        sent = self.prime()
        self.assertLess(len(sent), budget + 1000)
        self.assertIn("m0259 ", sent)
        self.assertNotIn("m0000 ", sent)
        kept = sent.count(" xxxx")
        omitted = 260 - kept
        self.assertIn(f"[{omitted} earlier messages of this chat are not included here", sent)
        self.assertIn("search_sessions", sent)
        self.assertTrue(sent.endswith("[End of prior context. Current message:]\nNOW"))

    def test_a_compaction_summary_is_always_kept(self):
        self.fill(260, 3840)
        session_manager.compact_session(self.sid, 100, "SUMMARY OF THE FIRST HUNDRED")
        sent = self.prime()
        self.assertIn("SUMMARY OF THE FIRST HUNDRED", sent)
        self.assertLess(sent.index("SUMMARY OF"), sent.index("m0259 "))
        self.assertIn("are not included here", sent)

    def test_a_short_history_replays_exactly_as_before(self):
        self.fill(6, 40)
        prior = session_manager.effective_messages(self.sid, exclude_last=True)
        old = "\n\n".join(f'{m["role"]}: {m["content"]}' for m in prior)
        self.assertEqual(self.prime(),
                         f"{HEADER} — context from earlier in this same conversation, for your reference:]\n\n{old}"
                         "\n\n[End of prior context. Current message:]\nNOW")

    def test_a_lone_oversized_latest_message_is_clipped_not_dropped(self):
        session_manager.append_message(self.sid, "user", "START " + "y" * 2_000_000 + " END")
        session_manager.append_message(self.sid, "user", "the current message")
        sent = self.prime()
        self.assertLess(len(sent), chat_service._replay_budget_chars(CLAUDE, self.sid) + 1000)
        self.assertIn("START", sent)
        self.assertIn("END", sent)
        self.assertIn("clipped", sent)
        self.assertNotIn("are not included here", sent)  # nothing was left out, only shortened


class Scripted:
    def __init__(self):
        self.prompts, self.disconnects = [], 0

    async def connect(self): pass

    async def disconnect(self):
        self.disconnects += 1

    async def run_turn(self, prompt):
        self.prompts.append(prompt)
        return f"SUMMARY {len(self.prompts)}"


class ChunkedCompaction(unittest.TestCase):
    def setUp(self):
        self.sid = session_manager.create_session("compact")["id"]
        self.brain = Scripted()
        patcher = patch.object(chat_service, "_build_brain", side_effect=lambda *a, **k: self.brain)
        patcher.start()
        self.addCleanup(patcher.stop)

    def write(self, messages, compactions=()):
        fold = {"compactions": list(compactions), "to_fold_in": messages}
        return asyncio.run(chat_service._write_text_summary(self.sid, LOCAL, fold))

    def test_a_huge_transcript_is_summarised_in_chunks_with_a_rolling_summary(self):
        budget = chat_service._replay_budget_chars(LOCAL, self.sid)
        messages = [{"role": "user" if n % 2 == 0 else "assistant", "content": f"line{n:03d} " + "z" * 500}
                    for n in range(budget // 100)]  # about five times the budget
        summary, _ = self.write(messages)
        calls = self.brain.prompts
        self.assertGreater(len(calls), 3)
        self.assertTrue(all(len(p) <= budget for p in calls), [len(p) for p in calls])
        self.assertNotIn("[Summary of everything before this point:]", calls[0])
        for n in range(1, len(calls)):
            self.assertIn(f"[Summary of everything before this point:]\nSUMMARY {n}\n", calls[n])
        self.assertEqual(summary, f"SUMMARY {len(calls)}")
        text = "\n".join(calls)
        self.assertTrue(all(f"line{n:03d} " in text for n in range(len(messages))), "no line was lost")
        self.assertEqual(self.brain.disconnects, 1)

    def test_a_small_transcript_makes_exactly_one_call(self):
        summary, _ = self.write([{"role": "user", "content": "hello"}, {"role": "assistant", "content": "hi"}])
        self.assertEqual(len(self.brain.prompts), 1)
        self.assertTrue(self.brain.prompts[0].startswith(chat_service.COMPACTION_PROMPT))
        self.assertTrue(self.brain.prompts[0].endswith("user: hello\n\nassistant: hi"))
        self.assertEqual(summary, "SUMMARY 1")

    def test_a_chunk_starts_from_the_previous_checkpoints_summary(self):
        budget = chat_service._replay_budget_chars(LOCAL, self.sid)
        messages = [{"role": "user", "content": "q" * (budget // 3)} for _ in range(4)]
        self.write(messages, compactions=[{"summary": "EARLIER", "through_index": 0}])
        self.assertIn("[Summary of everything before this point:]\nEARLIER\n", self.brain.prompts[0])
        self.assertGreater(len(self.brain.prompts), 1)


class OverflowMessage(unittest.TestCase):
    def test_a_prompt_too_long_turn_says_to_compact(self):
        error = RuntimeError("Claude Code reported an unsuccessful turn: Prompt is too long")
        self.assertEqual(chat_service.user_error_message(error), chat_service.CONTEXT_TOO_LONG_MESSAGE)
        self.assertIn("Compact", chat_service.CONTEXT_TOO_LONG_MESSAGE)

    def test_other_errors_keep_their_message(self):
        for error in (RuntimeError("Claude Code reported an unsuccessful turn"),
                      RuntimeError("Claude Code reported an unsuccessful turn: rate limit"),
                      ValueError("Prompt is too long"), RuntimeError("503 overloaded")):
            self.assertIsNone(chat_service.user_error_message(error))

    def test_the_overflow_text_claude_code_returns_is_classed_as_overflow(self):
        from core import runs
        self.assertEqual(runs.error_class("Prompt is too long"), "overflow")


if __name__ == "__main__":
    unittest.main()
