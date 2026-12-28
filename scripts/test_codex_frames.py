"""The Codex frame-review sender (core/codex_frames.py), with a stand-in for Codex: no model, no network.
Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_codex_frames.py"""
import asyncio
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="codex-frames-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import scripts.no_real_models  # noqa: E402,F401  (a real model's program is refused)

from core import codex_cli, codex_frames, frame_bridge  # noqa: E402

FAKE = r'''
import json, os, sys, time
images = [sys.argv[i + 1] for i, a in enumerate(sys.argv) if a == "--image"]
prompt = sys.stdin.read()
if "SLEEP" in prompt:
    open(os.environ["FAKE_PID"], "w").write(str(os.getpid())); time.sleep(60)
if "FAIL" in prompt: print(json.dumps({"type": "turn.failed"})); sys.exit(1)
seen = {"images": [os.path.basename(i) for i in images], "bytes": [os.path.getsize(i) for i in images], "cwd": os.getcwd(), "prompt": prompt,
        "keys": [k for k in os.environ if k.endswith("_API_KEY")]}
print("not json"); print(json.dumps({"type": "item.completed", "item": {"type": "agent_message", "text": json.dumps(seen)}}))
print(json.dumps({"type": "turn.completed", "usage": {"input_tokens": 9, "cached_input_tokens": 4, "output_tokens": 2}}))
'''


class CodexFrames(unittest.TestCase):
    def setUp(self):
        self.fake = Path(_DATA.name) / "fake_codex.py"
        self.fake.write_text(FAKE, encoding="utf-8")
        real = codex_frames.command
        self.lines = []

        def command(codex, model, root, names):
            line = real(codex, model, root, names)
            self.lines.append(line)
            return [sys.executable, str(self.fake), *line[1:]]
        for p in (patch.object(codex_cli, "find_codex", return_value="codex"), patch.object(codex_frames, "command", command),
                  patch.dict(os.environ, {"OPENAI_API_KEY": "made-up", "FAKE_PID": str(Path(_DATA.name) / "pid")})):
            p.start()
            self.addCleanup(p.stop)

    def look(self, text, timeout=20):
        async def go():
            with frame_bridge.FrameBridge("run1") as bridge:
                bridge.add("Frame at 2 s", b"\xff\xd8one"), bridge.add("Frame at 4 s", b"\xff\xd8three")
                self.root = Path(bridge.grant()["root"])
                return await asyncio.wait_for(codex_frames.look({"id": "x", "kind": "codex_cli", "model": "some-model"}, "Rules.", text,
                                                                bridge.grant(), bridge), timeout)
        return asyncio.run(go())

    def test_only_this_runs_pictures_go_and_no_key_or_tool(self):
        seen = json.loads(self.look("What is wrong?"))
        self.assertEqual((seen["images"], seen["bytes"], seen["keys"]), (["frame-001.jpg", "frame-002.jpg"], [5, 7], []))
        self.assertEqual(Path(seen["cwd"]).name, self.root.name)
        self.assertIn("Picture 2: Frame at 4 s", seen["prompt"])
        line = self.lines[0]
        for wanted in ("--ephemeral", "--ignore-user-config", "read-only", "some-model", "features.shell_tool=false",
                       "features.unified_exec=false", "features.view_image=false", "features.apps=false"):
            self.assertIn(wanted, line)
        self.assertIn("skills.include_instructions=false", line, "the names and folders of the person's skills stay here")
        self.assertNotIn("--dangerously-bypass-approvals-and-sandbox", line)
        self.assertFalse(self.root.exists(), "the pictures are gone when the look ends")

    def test_a_failed_turn_is_an_error(self):
        with self.assertRaises(RuntimeError):
            self.look("FAIL")

    def test_a_timeout_ends_the_process(self):
        import psutil
        with self.assertRaises(asyncio.TimeoutError):
            self.look("SLEEP", timeout=4)
        pid = int((Path(_DATA.name) / "pid").read_text())
        for _ in range(50):
            if not psutil.pid_exists(pid):
                break
            time.sleep(.1)
        self.assertFalse(psutil.pid_exists(pid))

    def test_a_closed_grant_is_refused(self):
        bridge = frame_bridge.FrameBridge("run2")
        bridge.add("a", b"x")
        grant = bridge.grant()
        bridge.revoke()
        with self.assertRaises(frame_bridge.BridgeClosed):
            asyncio.run(codex_frames.look({"id": "x", "kind": "codex_cli"}, "s", "t", grant, bridge))


if __name__ == "__main__":
    unittest.main()
