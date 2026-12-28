"""2.4.0 Token §3: an unchanged whole-document re-read in the same API or local chat answers with a pointer
(core/result_reuse.py, host feature result_reuse). read_spec over a stand-in store; no model, no network."""
import asyncio
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory

DATA = TestDataDirectory(prefix="result-reuse-test-")
os.environ["JARVIS_DATA_DIR"] = DATA.name
from core import memory_tools, result_reuse, tool_registry  # noqa: E402

SPECS = {"a.md": "A" * 2000, "short.md": "tiny"}
READS = []


def _read_spec(name):
    READS.append(name)
    return SPECS.get(name, "Error: no such spec")


def call(name, args, session="chat-1", surface=tool_registry.OPENAI):
    ctx = tool_registry.ToolContext(session_id=session)
    result = asyncio.run(tool_registry.call(name, args, ctx, surface))
    return getattr(result, "text", result)


class ResultReuseTests(unittest.TestCase):
    def setUp(self):
        result_reuse.reset()
        READS.clear()
        SPECS["a.md"] = "A" * 2000
        self.flag = {"result_reuse": True}
        for p in (patch("core.host_features.enabled", side_effect=lambda n: self.flag.get(n, False)),
                  patch.object(memory_tools, "read_spec", _read_spec)):
            p.start()
            self.addCleanup(p.stop)

    def test_same_text_again_is_a_pointer_and_the_next_ask_is_the_refresh(self):
        self.assertEqual(call("read_spec", {"filename": "a.md"}), SPECS["a.md"])
        again = call("read_spec", {"filename": "a.md"})
        self.assertTrue(again.startswith("Unchanged: read_spec"), again)
        self.assertIn("2,000 characters", again)
        self.assertEqual(call("read_spec", {"filename": "a.md"}), SPECS["a.md"], "asked again right after: full text")
        self.assertEqual(len(READS), 3, "the source is read every time; only the answer is shortened")

    def test_changed_text_other_chat_cli_surface_short_text_and_flag_off_return_in_full(self):
        call("read_spec", {"filename": "a.md"})
        SPECS["a.md"] = "B" * 2000
        self.assertEqual(call("read_spec", {"filename": "a.md"}), SPECS["a.md"], "changed text")
        self.assertEqual(call("read_spec", {"filename": "a.md"}, session="chat-2"), SPECS["a.md"], "another chat")
        result_reuse.reset()
        call("read_spec", {"filename": "a.md"}, surface=tool_registry.CLAUDE)
        self.assertEqual(call("read_spec", {"filename": "a.md"}, surface=tool_registry.CLAUDE), SPECS["a.md"],
                         "a CLI's history is opaque")
        call("read_spec", {"filename": "short.md"})
        self.assertEqual(call("read_spec", {"filename": "short.md"}), "tiny")
        self.flag["result_reuse"] = False
        result_reuse.reset()
        call("read_spec", {"filename": "a.md"})
        self.assertEqual(call("read_spec", {"filename": "a.md"}), SPECS["a.md"], "off: always in full")

    def test_compaction_and_a_write_forget_the_chat(self):
        call("read_spec", {"filename": "a.md"})
        result_reuse.forget("chat-1")
        self.assertEqual(call("read_spec", {"filename": "a.md"}), SPECS["a.md"])
        result_reuse.note_change(tool_registry.ToolContext(session_id="chat-1"))
        self.assertEqual(call("read_spec", {"filename": "a.md"}), SPECS["a.md"])

    def test_an_edited_or_remade_message_gets_the_full_text(self):
        from core.external_brain import ExternalBrain
        from core.session_manager import session_manager
        sid = session_manager.create_session("reuse")["id"]
        for role in ("user", "assistant", "user", "assistant"):
            session_manager.append_message(sid, role, "a")
        call("read_spec", {"filename": "a.md"}, session=sid)
        session_manager.rewind(sid, 2)
        self.assertEqual(call("read_spec", {"filename": "a.md"}, session=sid), SPECS["a.md"], "cut back: the result above is gone")
        ExternalBrain("http://fake", "m", None, session_id=sid)     # another branch or model: the request is built anew
        self.assertEqual(call("read_spec", {"filename": "a.md"}, session=sid), SPECS["a.md"])
        self.assertTrue(call("read_spec", {"filename": "a.md"}, session=sid).startswith("Unchanged"), "and then it is reused as before")

    def test_errors_are_never_pointed_at(self):
        for _ in range(2):
            self.assertTrue(call("read_spec", {"filename": "nope.md"}).startswith("Error"))

    def test_compaction_record_forgets(self):
        call("read_spec", {"filename": "a.md"})
        from services import chat_service
        with patch("core.runs.record"):
            chat_service._record_compaction("chat-1", {"trigger": "auto"})
        self.assertEqual(call("read_spec", {"filename": "a.md"}), SPECS["a.md"])


if __name__ == "__main__":
    unittest.main()
