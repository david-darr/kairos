"""The guard that keeps every suite away from real model programs (scripts/no_real_models.py), and that the suites have it.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_no_real_models.py"""
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts import no_real_models  # noqa: E402

COVERED = """account_stores accounts agents antigravity antigravity_frames any_model api_tool_stream bot_activity_report
bot_context_plan bots_assignments bots_delegation_review bots_fdbrief bots_fdproactive bots_message_tree bots_routine_recovery
call_dialogue chat codex_frames compaction_prune computer context_queue crm g12_compaction kip_gaps know_how_learner
long_history model_accounts picture_parts recall_live_shaped restore_settle route_access runs side_runs swarm_workers
tabs""".split()

# Started through every way the app uses; the program does not exist, so nothing real runs even without the guard.
CHILD = """import asyncio, subprocess, sys
sys.path.insert(0, {root!r})
import scripts.{module}
command = [{program!r}, "-p", "hello"]
async def later():
    await asyncio.create_subprocess_exec(*command)
for start in (lambda: subprocess.run(command), lambda: asyncio.run(later())):
    try: start()
    except Exception as error: print(type(error).__name__)
"""


class Guard(unittest.TestCase):
    def child(self, program, module="no_real_models"):
        return subprocess.run([sys.executable, "-B", "-c", CHILD.format(root=str(ROOT), module=module, program=program)],
                              capture_output=True, text=True, timeout=60)

    def test_a_real_program_is_refused_and_the_suite_fails_though_the_error_was_swallowed(self):
        for name in ("claude.exe", "codex", "agy.exe"):
            with self.subTest(name):
                run = self.child(os.path.join(str(ROOT), "nowhere", name), "test_data_support")
                self.assertEqual((run.returncode, run.stdout.split()), (3, ["RealModelProgram"] * 2), run.stderr)
                self.assertIn("(2 times)", run.stderr)

    def test_other_programs_are_left_alone(self):
        run = self.child(os.path.join(str(ROOT), "nowhere", "git"))
        self.assertEqual((run.returncode, run.stdout.split()), (0, ["FileNotFoundError"] * 2), run.stderr)

    def test_what_counts_as_one(self):
        real, fake = os.path.join(str(ROOT), "x", "claude.exe"), os.path.join(tempfile.gettempdir(), "x", "claude.exe")
        for args, found in (([real, "-p"], True), ([fake, "-p"], False), ([real, "--version"], False), ([real, "--version", "-p"], True),
                            (["cmd", "/d", "/c", os.path.join(str(ROOT), "codex.cmd"), "exec"], True), (f'"{real}" --print hello', True),
                            (["node", "/usr/lib/codex.js", "exec"], True), (["git", "log", "claude/some-branch"], False),
                            ([sys.executable, "test_codex.py"], False), ([real], True), (["codex", "app-server"], True),
                            ('cmd /c "claude -p hello"', True), (["bash", "-lc", "cd here && claude -p hello"], True),
                            (["cmd", "/c", "claude --version"], False), (["bash", "-lc", "git log claude/some-branch"], False),
                            (["node", "/lib/node_modules/@anthropic-ai/claude-code/cli.js", "-p", "hello"], True),
                            (["npx", "@openai/codex", "exec"], True), (["npx", "-y", "@anthropic-ai/claude-code@2", "-p"], True),
                            (["npm", "view", "@openai/codex"], False), ([os.path.join(str(ROOT), "codex-x86_64-pc-windows-msvc.exe"), "exec"], True),
                            (["codex-app-notes", "x"], False), (["node", os.path.join(tempfile.gettempdir(), "x", "codex.js")], False)):
            with self.subTest(args=args):
                self.assertEqual(bool(no_real_models.model_program(None, args)), found)

    def test_every_suite_that_can_reach_a_model_has_it(self):
        """A suite takes it from test_data_support, or imports it. COVERED: the ones whose work asks a model; add a new one here."""
        missing = [name for name in COVERED if not any(word in (ROOT / "scripts" / f"test_{name}.py").read_text(encoding="utf-8")
                                                       for word in ("no_real_models", "test_data_support"))]
        self.assertEqual(missing, [])


if __name__ == "__main__":
    unittest.main()
