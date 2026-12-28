"""The Antigravity frame-review sender (core/antigravity_frames.py) and the person's Test (core/studio_look_test.py), with a
stand-in for Antigravity: no model, no network. Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_antigravity_frames.py"""
import asyncio
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="agy-frames-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import scripts.no_real_models  # noqa: E402,F401  (a real model's program is refused)

from core import antigravity_cli, antigravity_frames, frame_bridge, host_features, model_capabilities, model_endpoints  # noqa: E402
from core import studio_look_test, video_lookfix  # noqa: E402

FAKE = r'''
import json, os, re, sys, time
from pathlib import Path
ask = json.loads(sys.stdin.readline())["message"]["content"]
def say(**event): print(json.dumps(event), flush=True)
def tool(name, path, state="DONE"):
    say(event="step_update", step_update={"step_type": "tool", "state": state, "tool_name": name, "tool_info": {"name": name, "parameters": {"Path": path}}})
print()
pictures = re.findall(r"^Picture \d+: .*?: (.+)$", ask, re.M)
if "SLEEP" in ask: Path(os.environ["FAKE_PID"]).write_text(str(os.getpid())); time.sleep(60)
if "STRAY" in ask:
    tool("read_file", os.environ["FAKE_OUTSIDE"], "ACTIVE"); time.sleep(3); Path(os.environ["FAKE_PID"]).write_text("went on")
if "COMMAND" in ask: tool("run_command", "", "ACTIVE"); time.sleep(3)
for path in pictures[:1] if "LAZY" in ask else pictures: tool("read_file", path)
kept = Path.home() / ".gemini" / "antigravity-cli" / "conversations"       # as agy does: every turn is saved in the home folder
kept.mkdir(parents=True, exist_ok=True)
(kept / "one.db").write_text(ask)
seen = {"home": str(Path.home()), "cwd": os.getcwd(), "temp": os.environ["TEMP"], "agent": Path(".agents/agents/kairos-frames.md").read_text(), "prompt": ask, "pictures": pictures,
        "keys": sorted(k for k in os.environ if k.endswith("_API_KEY") or k.startswith("JARVIS_"))}
say(event="result", result={"status": "ERROR" if "FAIL" in ask else "SUCCESS", "response": os.environ.get("FAKE_REPLY") or json.dumps(seen), "usage": {"input_tokens": 9, "output_tokens": 2}})
'''


class Base(unittest.TestCase):
    def setUp(self):
        folder = Path(_DATA.name)
        fake = folder / "fake_agy.py"
        fake.write_text(FAKE, encoding="utf-8")
        self.note, self.pid = folder / "outside.txt", folder / "pid"
        self.person = Path(tempfile.mkdtemp(prefix="person-", dir=folder))      # stands in for the person's own home
        self.note.write_text("made up", encoding="utf-8")
        self.pid.unlink(missing_ok=True)
        real, self.lines = antigravity_frames.command, []

        def command(agy, model, root):
            self.lines.append(real(agy, model, root))
            return [sys.executable, "-X", "utf8", str(fake)]
        for p in (patch.object(antigravity_cli, "find_antigravity", return_value="agy"), patch.object(antigravity_frames, "command", command),
                  patch.dict(os.environ, {"GEMINI_API_KEY": "made-up", "JARVIS_TOOL_TOKEN": "made-up", "FAKE_PID": str(self.pid), "FAKE_OUTSIDE": str(self.note),
                                           "USERPROFILE": str(self.person), "HOME": str(self.person)})):
            p.start()
            self.addCleanup(p.stop)


class Sender(Base):
    def look(self, text, timeout=20):
        async def go():
            with frame_bridge.FrameBridge("run1") as bridge:
                bridge.add("Frame at 2 s", b"\xff\xd8one"), bridge.add("Frame at 4 s", b"\xff\xd8three")
                self.root = Path(bridge.grant()["root"])
                return await asyncio.wait_for(antigravity_frames.look({"id": "x", "kind": "antigravity_cli", "model": "some-model"}, "Rules.",
                                                                      text, bridge.grant(), bridge), timeout)
        return asyncio.run(go())

    def test_it_gets_one_tool_its_own_folders_and_no_key(self):
        seen = json.loads(self.look("What is wrong?"))
        self.assertEqual([Path(p).name for p in seen["pictures"]], ["frame-001.jpg", "frame-002.jpg"])
        self.assertEqual({Path(p).parent for p in seen["pictures"]}, {self.root})
        self.assertEqual(seen["keys"], [])
        self.assertIn("tools:\n  - read_file\nexcludeDefaultComponents: true", seen["agent"])
        self.assertEqual(Path(seen["temp"]).parent.resolve(), Path(seen["cwd"]).resolve(), "the shared temp folder counts as inside, so it gets its own")
        self.assertFalse(Path(seen["cwd"]).exists() or self.root.exists(), "both folders are gone when the look ends")
        if sys.platform == "win32":
            self.assertEqual(list(self.person.rglob("*")), [], "nor is the look saved in the person's own folder")
        line = self.lines[0]
        self.assertEqual((line[line.index("--mode") + 1], line[line.index("--agent") + 1], line[line.index("--add-dir") + 1], line[-1]),
                         ("accept-edits", "kairos-frames", str(self.root), "some-model"))
        self.assertIn("--sandbox", line)
        rules = json.loads(line[line.index("--settings") + 1])
        self.assertEqual((rules["permissions"]["allow"], rules["allowNonWorkspaceAccess"]), ([], False))
        for rule in ("command(*)", "mcp(*)", "write_file(*)", "read_url(*)"):
            self.assertIn(rule, rules["permissions"]["deny"])
        self.assertNotIn("--dangerously-skip-permissions", line)

    def test_opening_another_file_or_running_a_command_ends_it_and_its_answer_is_not_used(self):
        for text in ("STRAY", "COMMAND"):
            with self.subTest(text), self.assertRaises(antigravity_frames.Strayed):
                self.look(text)
        self.assertFalse(self.pid.exists(), "it was ended before it could go on")

    def test_an_answer_without_opening_every_picture_is_refused(self):
        with self.assertRaisesRegex(RuntimeError, "every picture"):
            self.look("LAZY")

    def test_a_failed_turn_is_an_error(self):
        with self.assertRaises(RuntimeError):
            self.look("FAIL")

    def test_a_timeout_ends_the_process(self):
        import psutil
        with self.assertRaises(asyncio.TimeoutError):
            self.look("SLEEP", timeout=4)
        pid = int(self.pid.read_text())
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
            asyncio.run(antigravity_frames.look({"id": "x", "kind": "antigravity_cli"}, "s", "t", grant, bridge))


class Text(Base):
    """One answer in text (antigravity_frames.answer): a brief or a draft holds other people's words, so no tool at all."""
    def ask(self, prompt, effort=None, timeout=20):
        return asyncio.run(asyncio.wait_for(antigravity_frames.answer("some-model", prompt, effort), timeout))

    def test_it_gets_an_empty_folder_the_denied_tools_and_no_key(self):
        reply, usage = self.ask("Write the brief.")
        seen = json.loads(reply)
        self.assertEqual((seen["prompt"], seen["keys"], usage), ("Write the brief.", [], {"input_tokens": 9, "output_tokens": 2}))
        self.assertIn("Open no file and use no tool", seen["agent"])
        line = self.lines[0]
        self.assertEqual(json.loads(line[line.index("--settings") + 1]), antigravity_frames.SETTINGS)
        self.assertEqual(Path(line[line.index("--add-dir") + 1]).parent.resolve(), Path(seen["cwd"]).resolve())
        self.assertIn("read_url(*)", antigravity_frames.SETTINGS["permissions"]["deny"])

    @unittest.skipUnless(sys.platform == "win32", "elsewhere its sign-in may be lost with the home folder")
    def test_what_it_saves_of_the_turn_goes_with_the_turn(self):
        seen = json.loads(self.ask("A client's private mail.")[0])
        self.assertNotEqual(Path(seen["home"]).resolve(), self.person.resolve())
        self.assertFalse(Path(seen["home"]).exists())
        self.assertEqual(list(self.person.rglob("*")), [], "nothing is left in the person's own folder")

    @unittest.skipUnless(sys.platform == "win32", "")
    def test_a_folder_left_by_a_crash_is_removed_later_and_only_kairos_own(self):
        old = {name: Path(tempfile.mkdtemp(prefix=name)) for name in ("kairos-agy-", "someone-else-")}
        young = Path(tempfile.mkdtemp(prefix="kairos-agy-"))
        for folder in old.values():
            os.utime(folder, (time.time() - 7200,) * 2)
        try:
            self.ask("Hello.")
            self.assertEqual((old["kairos-agy-"].exists(), old["someone-else-"].exists(), young.exists()), (False, True, True))
        finally:
            for folder in (*old.values(), young):
                if folder.exists():
                    folder.rmdir()

    def test_a_file_held_open_at_the_end_keeps_the_message_only_some_seconds(self):
        with antigravity_frames._folder() as home:
            held = open(Path(home, "message.db"), "w")
        try:
            time.sleep(.3)
        finally:
            held.close()
        until = time.time() + 8
        while os.path.exists(home) and time.time() < until:
            time.sleep(.1)
        self.assertFalse(os.path.exists(home))

    def test_kairos_clears_what_an_ended_one_left_and_nothing_of_a_running_one(self):
        import subprocess
        ended = subprocess.Popen([sys.executable, "-c", ""])
        ended.wait()
        folders = {name: Path(tempfile.mkdtemp(prefix=f"kairos-agy-{pid}-")) for name, pid in
                   (("ended", ended.pid), ("running", os.getppid()), ("unnamed", "abc"))}
        for folder in folders.values():
            self.addCleanup(antigravity_frames._gone, folder)
            (folder / "message.db").write_text("made up")
        del ended
        antigravity_frames.clear_left()
        self.assertEqual([name for name, folder in folders.items() if folder.exists()], ["running", "unnamed"])
        app = (Path(__file__).resolve().parents[1] / "app.py").read_text(encoding="utf-8")
        self.assertIn("antigravity_frames.clear_left()", app, "also when Kairos starts, not only before the next answer")

    def test_where_it_cannot_keep_to_itself_the_home_is_left_alone(self):
        with patch.object(antigravity_frames, "keeps_to_itself", return_value=False):
            seen = json.loads(self.ask("Hello.")[0])
        self.assertEqual(Path(seen["home"]).resolve(), self.person.resolve())

    def test_any_tool_ends_it_and_nothing_of_it_is_used(self):
        for words in ("STRAY", "COMMAND"):
            with self.subTest(words), self.assertRaisesRegex(antigravity_frames.Strayed, "only text"):
                self.ask(words)
        time.sleep(3.2)
        self.assertFalse(self.pid.exists(), "it was ended, not left running")

    def test_a_failed_turn_is_an_error(self):
        with self.assertRaisesRegex(RuntimeError, "did not answer"):
            self.ask("FAIL")


class PersonsTest(Base):
    def setUp(self):
        super().setUp()
        model_endpoints.ENDPOINTS_FILE = str(Path(_DATA.name) / f"endpoints-{self._testMethodName}.json")
        self.addCleanup(setattr, model_endpoints, "ENDPOINTS_FILE", None)
        p = patch.object(host_features, "enabled", side_effect=lambda name: name == "studio_model_probes")
        p.start()
        self.addCleanup(p.stop)
        self.endpoint = model_endpoints.create_endpoint("Antigravity", kind="antigravity_cli")

    def run_test(self, words=None):
        class Fixed:
            def sample(self, _all, _count):
                return ["ANCHOR", "KETTLE", "ISLAND"]
        with patch.object(studio_look_test.secrets, "SystemRandom", Fixed), patch.dict(os.environ, {"FAKE_REPLY": json.dumps({"words": words}) if words else ""}):
            return asyncio.run(studio_look_test.run(self.endpoint["id"]))

    def test_reading_the_words_proves_it_and_then_it_can_look(self):
        self.assertFalse(video_lookfix.route(self.endpoint["id"])["ok"])
        self.assertFalse(video_lookfix.route()["ok"], "nothing can look yet")
        self.assertEqual(self.run_test(["Anchor", "kettle", "ISLAND"])["status"], "supported")
        found = video_lookfix.route(self.endpoint["id"])
        self.assertTrue(found["ok"] and found["transport"] == "file_bridge")
        self.assertEqual(video_lookfix.route()["id"], self.endpoint["id"], "with no other connection that can see, this one is used")
        self.assertFalse(video_lookfix.route(self.endpoint["id"], "another-model")["ok"], "proven per model")

    def test_wrong_words_say_it_cannot_and_a_failure_proves_nothing(self):
        self.assertEqual(self.run_test(["ANCHOR", "ISLAND", "KETTLE"])["status"], "unavailable")
        with patch.object(antigravity_cli, "find_antigravity", return_value=None):
            found = self.run_test(["ANCHOR", "KETTLE", "ISLAND"])
        self.assertEqual(found["status"], "unverified")
        self.assertIn("not installed", found["reason"])
        self.assertFalse(video_lookfix.route(self.endpoint["id"])["ok"])

    def test_only_a_connection_that_opens_pictures_as_files_is_tested(self):
        claude = model_endpoints.create_endpoint("Claude Code", kind="claude_cli")
        with self.assertRaises(ValueError):
            asyncio.run(studio_look_test.run(claude["id"]))
        self.assertFalse(model_capabilities.tasks_for(claude)["frame_review"]["testable"])
        self.assertTrue(model_capabilities.tasks_for(self.endpoint)["frame_review"]["testable"])

    def test_the_picked_model_is_the_one_asked(self):
        model_capabilities.record_probe(self.endpoint["id"], "picked-model", "frame_review", "supported", "Fixture proof.")
        asyncio.run(video_lookfix.ask(self.endpoint["id"], "s", "t", [{"label": "One", "jpeg": b"\xff\xd8one"}], model_id="picked-model"))
        self.assertEqual(self.lines[-1][-2:], ["--model", "picked-model"])


if __name__ == "__main__":
    unittest.main()
