"""Audit row 10 (Token §2): task-scoped bot context for an API or local turn (services/bot_context_scope.py).
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bot_context_scope.py
"""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-bot-scope-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from bots_chat_harness import OWNER, Harness  # noqa: E402
from bots_memory_support import FakeNotebook  # noqa: E402
from core import host_features  # noqa: E402
from services import bot_context_scope as scope_mod, bot_profile, bot_turn_context as ctx  # noqa: E402

RECENT = "\n".join(["- Taxes (s1): I filed the quarterly tax estimate on Friday and kept the receipt",
                    "- Garden (s2): The tomato beds need watering twice a week in summer",
                    "- Travel (s3): Flight to Lisbon is booked for the 14th with a window seat"])


class Pure(unittest.TestCase):
    def test_recent_keeps_only_lines_the_message_touches(self):
        kept = scope_mod.scoped_recent(RECENT, "Can you check the tax estimate again?")
        self.assertIn("Taxes", kept)
        self.assertNotIn("Garden", kept)
        self.assertEqual(scope_mod.scoped_recent(RECENT, "hello there"), "")

    def test_inactive_topics_become_pointers_and_active_ones_keep_their_description(self):
        topics = [{"name": "taxes", "description": "Quarterly estimates and receipts"},
                  {"name": "garden", "description": "Beds and watering"}, {"name": "travel", "description": "Trips"}]
        lines = scope_mod.topic_lines(topics, "What is the status of my tax estimates?")
        self.assertEqual(lines[0], "- taxes: Quarterly estimates and receipts")
        self.assertIn("- garden", lines)
        self.assertNotIn("- garden: Beds and watering", lines)
        self.assertTrue(lines[-1].startswith("(2 other topic(s)"))
        self.assertIn("agent_read_topic", lines[-1])

    def test_ties_are_deterministic(self):
        topics = [{"name": f"t{i}", "description": "shared word"} for i in range(5)]
        a = scope_mod.topic_lines(topics, "shared word question")
        self.assertEqual(a, scope_mod.topic_lines(list(topics), "shared word question"))
        self.assertEqual(a[:5], [f"- t{i}: shared word" for i in range(5)])

    def test_recall_drops_what_the_request_already_carries_and_repeats(self):
        body = "The quarterly tax estimate was filed on Friday and the receipt was kept"
        recall = "\n".join([f"- [your notes on \"Taxes\"] {body}",
                            "- [assistant in \"Garden\", 2026-12-01, message m1] The tomato beds need watering twice a week",
                            "- [assistant in \"Garden 2\", 2026-12-02, message m2] The tomato beds need watering twice a week"])
        request = [{"role": "assistant", "content": "Earlier: " + body + "."}]
        out, dropped = scope_mod.dedupe_recall(recall, request, ["Your notebook index:\nsomething else entirely"])
        self.assertEqual(dropped, 2)
        self.assertEqual(out.count("tomato"), 1)
        self.assertIn("message m1", out)
        self.assertNotIn("quarterly tax", out)


class Turn(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.h = Harness(self)
        self.nb = FakeNotebook()
        ctx.set_notebook(self.nb)
        self.addCleanup(ctx.set_notebook, None)
        ctx.forget_seen()
        bot_profile.remove_owner(OWNER)
        self.bot = self.h.bot("Scout")
        self.sid = self.h.thread(self.bot)
        self.scope = {"bot_id": self.bot["id"], "owner": OWNER, "session_id": self.sid}
        self.nb.put(self.bot["id"], ctx.INDEX, "# Notes\n")
        self.nb.topic_rows = [{"name": "taxes", "description": "Quarterly estimates", "bytes": 10},
                              {"name": "garden", "description": "Beds and watering", "bytes": 10}]

    def sections(self, flag, message):
        real = host_features.enabled
        with patch.object(host_features, "enabled", lambda n: flag if n == "bot_task_scoped_context" else real(n)), \
                patch.object(self.nb, "topics", lambda bot_id: self.nb.topic_rows):
            return ctx.prepare(self.scope, message, kind="chat", just_created=True, stateless=True).context

    def test_off_the_topic_list_is_whole(self):
        out = self.sections(False, "How are my tax estimates?")
        self.assertIn("garden: Beds and watering", out)

    def test_on_a_stateless_turn_lists_inactive_topics_as_pointers(self):
        out = self.sections(True, "How are my tax estimates?")
        self.assertIn("taxes: Quarterly estimates", out)
        self.assertNotIn("garden: Beds and watering", out)
        self.assertIn("- garden", out)
        self.assertIn("agent_read_topic", out)


if __name__ == "__main__":
    unittest.main(verbosity=2)
