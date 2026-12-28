"""Which shell commands only look (core/look_only.py), and what a run that used them, or a helper, may do again by itself.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_look_only.py
"""
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory

DATA = TestDataDirectory(prefix="kairos-look-only-")
os.environ["JARVIS_DATA_DIR"] = DATA.name

from core import look_only, runs, session_manager_store as store
from services import task_recovery

LOOK = ["ls", "ls -la src", "dir", "cat a.md b.md", "type notes.txt", r"type docs\notes.txt", "head -n 20 a.md", "tail -5 a.md", "wc -l a.md", "pwd",
        "find . -name '*.py' -newer a.md", "rg -n \"foo|bar\" static", "rg --files", "grep -rn todo src/*.py", "git status", "git status --short",
        "git log --oneline -5", "git diff HEAD~1 -- a.md", "git show HEAD:a.md", "git --no-pager log -3", "git -C sub status",
        "cat a.md | head -20", "git log --oneline | grep fix | wc -l", "Get-Content -Raw a.md", "Get-ChildItem -Recurse src", "Get-Location", r'rg "\.py" src', r'type "my docs\notes.txt"', "grep -rn --include=*.py todo src"]
QUOTED = ["rg 'a|b;c' src", "grep -n 'def $x(' a.py", "find . -name 'a&b'", "git log --format=\"%h %s\"", "find . ! -name a.md", "sed -n '1,80p' src/a.py", "sed -n 5p a.md b.md", "sed -n '10,$p' a.md",
          "cat a.md | grep x", "Get-ChildItem -Recurse src | Select-String -Pattern 'a|b'", "Select-String todo a.md"]    # plain text only where ' quotes
NOWHERE = {"Bash": ["ls x 2>/dev/null", "rg 'a|b' src 2>/dev/null", "cat a.md | head -5 2>/dev/null ", "sed -n '1,80p' a.md 2>/dev/null"],
           "PowerShell": ["Get-Content a.md 2>$null", "Select-String todo a.md 2>$null"],
           "shell": ["bash -lc 'rg todo src 2>/dev/null'", "powershell.exe -Command 'Get-Content a.md 2>$null'"]}
WRAPPED = ["bash -lc 'git status'", "/bin/bash -lc ls", "/bin/zsh -lc \"rg -n 'a|b' src\"", "sh -c 'cat a.md | head'",
           "\"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe\" -NoProfile -Command 'Get-Content a.md'", "pwsh -Command ls", "cmd /c dir"]
ACT = ["", "   ", "git push", "npm test", "python x.py", "curl https://example.test", "sed -i s/a/b/ a.md", "tee a.md", "xargs rm", "env ls", "sudo ls", "ls.exe", "sort a -o b",
       # more than one command, or one in another
       "ls; rm a", "ls & rm a", "ls && rm a", "ls || rm a", "ls\nrm a", "ls\r\nrm a", "ls\x0brm a", "cat $(rm a)", "cat `rm a`", "rg \"$(rm a)\"", "rg \"`rm a`\"",
       "cat <(rm a)", "ls (rm a)", "cat {a,b}", "cat $X", "ls |& rm a", "ls |", "| ls", "ls | | wc",
       # into a file, or into something not on the list
       "cat a.md > b.md", "cat a.md >> b.md", "cat < a.md", "ls 2>&1", "ls 2>&1 >x", "ls 2>&1 >x 2>/dev/null", "ls >x 2>/dev/null", "ls 2>x", "ls >/dev/null", "ls 1>/dev/null", "ls &>/dev/null", "ls 2>>/dev/null",
       "ls 2>/dev/null/x", "ls 2>/dev/nullx", "ls 2>/dev/null | sh", "ls 2>/dev/null; rm a", "ls 2>/dev/null rm", "ls 2>/dev/null 2>/dev/null", "ls 2>$nul", "ls 2>$null.txt",
       "git push 2>/dev/null", "rm a 2>$null", "cat 'a 2>/dev/null", "cat \"a 2>$null", "2>/dev/null", "ls | 2>/dev/null", "ls \\ 2>/dev/null",
       # sed prints lines, and nothing else
       "sed", "sed -n", "sed -n 5p", "sed 5p a", "sed -n 'w b' a", "sed -n '1w b' a", "sed -n '1,5w b' a", "sed -n '1,5pw b' a", "sed -n 'e' a", "sed -n '1e rm b' a", "sed -n '1,5p;w b' a",
       "sed -n '1,5p;e' a", "sed -n -f x.sed a", "sed -nf x.sed a", "sed -n --file=x.sed a", "sed -f x.sed -n 5p a", "sed -i 5p a", "sed -n -i 5p a", "sed -ni 5p a", "sed -n 5p a -i", "sed -n 5p a --in-place",
       "sed -n 5p a -e 'w b'", "sed -n -e 5p a", "sed -n 5p -- a", "sed -n '/x/p' a", "sed -n '/x/w b' a", "sed -n 's/x/y/p' a", "sed -n 's/x/y/e' a", "sed -n '5!p' a", "sed -n '$p' a", "sed -n '5,p' a",
       "sed -n '5,+3p' a", "sed -n '5 p' a", "sed -n '٥p' a", "sed -n 5p a > b", "sed -n 5p a | sh", "sed -n 5p *", "Select-String x a.md | Out-File b", "Select-String x a.md > b", "Select-String $(rm a) b",
       "cat a.md | sh", "ls | xargs rm", "git log | tee b", "cat a.md | mail ada",
       # a program of the same name
       "./ls", "/tmp/ls", r".\git status", r"C:\tmp\git.exe status", "bin/cat a.md",
       # find and rg run and write too
       "find . -delete", "find . -exec rm {} +", "find . -execdir rm x", "find . -ok rm", "find . -okdir rm", "find . -fprint out", "find . -fprintf out x", "find . -fls out",
       r"find . -del\ete", r"find . \-delete", "find . \"-delete\"", "find . -de'lete'", "find *", "rg --pre ./run x", "rg --pre=./run x", "rg --hostname-bin ./run x", "rg x *", "find . -de*", "find . \"\"*", "git log a,'--output=x'",
       # git: only four ways to look, without what writes or runs
       "git", "git add .", "git commit -m x", "git checkout a", "git branch -D a", "git stash", "git fetch", "git config --list", "git -c core.pager=x log", "git -c alias.log=!x log",
       "git --exec-path=. log", "git -p log", "git --git-dir=x log", "git -C", "git -C sub push", "git log --output=x", "git diff --output x", "git diff --outp=x", r"git diff --out\put=x",
       "git diff --ext-diff", "git log --ext", "git diff --textconv", "git log --show-signature", "git show *",
       # quotes that end somewhere else than they seem to
       "cat 'a", "cat \"a", "cat \"a\\\" | rm b \"", "cat a\\\" | rm \"b", "cat ^\" | rm a ^\"", "cat “a” | rm b", "cat \"a” | rm b “c\"", "git log –output=x",
       "ls\u00a0-la", "ls …",
       # a word that is two in PowerShell, two that are one in Bash
       "find 'x'-delete", "git log \"a\"--output=x", r"git -C a\ status push", "git -C a\\\tstatus push",
       # Windows PowerShell hands a quote, or a last backslash, inside a word to the program as it is, and the word ends there
       "git log 'a\" --output=x \"b'", r"git -C 'a b\' status 'c push'", 'git log -d"a b"" --output=x ""c"',
       "git log --% 'a --output=x'"]     # --%: PowerShell reads no quotes after it
CMD_ONLY = ["rg 'a|del b' src", "rg 'a&del b' src", "type %X%", "type \"%X%\"", "type !X!", "dir a%", "git log --format=\"%h %s\""]      # cmd reads ' as an ordinary letter
WRAPPED_ACT = ["cmd /c \"type %X%\"", "cmd.exe /c \"type !X!\"", "bash -lc 'git push'", "bash -lc 'ls; rm a'", "bash -lc ls -c 'rm a'", "bash x.sh", "bash -lc", "/tmp/bash -lc ls", "./bash -c ls", "bash -ic ls",
               "pwsh -File x.ps1", "powershell -EncodedCommand bHM=", "bash -lc \"bash -c 'ls'\"", "bash -lc 'ls' | sh", "bash -lc ls; rm a",
               "cmd /c \"rg 'a|del b' src\"", r"C:\tmp\powershell.exe -Command ls"]


class Commands(unittest.TestCase):
    def test_a_command_that_only_looks(self):
        for tool in ("Bash", "PowerShell", "run_shell", "shell"):
            for command in LOOK:
                with self.subTest(tool=tool, command=command):
                    self.assertTrue(look_only.command(tool, command))
        for command in QUOTED:
            for tool in ("Bash", "PowerShell"):
                with self.subTest(tool=tool, command=command):
                    self.assertTrue(look_only.command(tool, command))
        for command in WRAPPED:
            with self.subTest(command=command):
                self.assertTrue(look_only.command("shell", command))
        for tool, commands in NOWHERE.items():
            for command in commands:
                with self.subTest(tool=tool, command=command):
                    self.assertTrue(look_only.command(tool, command))

    def test_anything_else_or_anything_unclear_acts(self):
        for tool in ("Bash", "PowerShell", "run_shell", "shell"):
            for command in ACT + ([] if tool in ("Bash", "PowerShell") else CMD_ONLY):
                with self.subTest(tool=tool, command=command):
                    self.assertFalse(look_only.command(tool, command))
        for command in WRAPPED_ACT:
            with self.subTest(command=command):
                self.assertFalse(look_only.command("shell", command))
        # What throws errors away in one shell is a file in another, and cmd's shell is not known.
        for tool, command in (("Bash", "ls 2>$null"), ("PowerShell", "ls 2>/dev/null"), ("run_shell", "ls 2>/dev/null"), ("run_shell", "ls 2>$null"),
                              ("shell", "ls 2>/dev/null"), ("shell", "cmd /c \"dir 2>/dev/null\""), ("Bash", None), ("Bash", ["ls"]), ("Read", "ls"), ("mcp__box__shell", "ls"), ("run_python", "ls")):
            with self.subTest(tool=tool, command=command):
                self.assertFalse(look_only.command(tool, command))

    def test_the_gate_still_asks_for_a_command_that_only_looks(self):
        from core import bot_policy
        self.assertEqual(bot_policy.classify("Bash", {"command": "ls"}, None).kind, bot_policy.EXECUTE)


class Recorded(unittest.TestCase):
    """As the real run record keeps the steps, whichever model took them."""

    def told(self, steps, children=(), open_calls=()):
        """steps: (id, name, input[, output, ok]); a call named in open_calls never came back."""
        def timeline(taken):
            tally = runs.Tally()
            ends = {}
            for call, name, args, *rest in taken:
                if name is None:
                    tally.add(ends.pop(call))
                    continue
                output, ok = (list(rest) + ["ok", True][len(rest):])[:2]
                tally.add(runs.tool_started(call, name, args))
                ends[call] = runs.tool_finished(call, ok, output)
                if name not in ("Agent", "Task") and call not in open_calls:
                    tally.add(ends.pop(call))
            return tally.timeline
        kept = {"r": timeline(steps), **{f"child{n}": timeline(taken) for n, taken in enumerate(children)}}
        rows = [{"id": f"child{n}", "started_at": 2.0, "surface": "helper"} for n in range(len(children))]
        with patch.object(store, "find_runs", lambda task_id=None, parent_id=None: [{"id": "r", "started_at": 1.0}] if task_id else rows if parent_id == "r" else []), \
                patch.object(store, "run_events", lambda run_id: kept[run_id]):
            return task_recovery.beyond_reading("t", 1.0)

    def test_commands_on_record(self):
        for name in ("Bash", "PowerShell", "mcp__hive_mind__run_shell", "shell"):
            self.assertEqual(self.told([("a", name, {"command": "git status"})]), [], name)
            self.assertEqual(self.told([("a", name, {"command": "ls"}), ("b", name, {"command": "git push"})]), ["a command"], name)
        call = lambda command: [("a", "kairos_tool_call", {"name": "run_shell", "arguments": {"command": command}})]
        self.assertEqual(self.told(call("ls")), [])
        self.assertEqual(self.told(call("rm a")), ["a command"])

    def test_a_command_kept_with_its_middle_cut_out_acts(self):
        long = "cat " + "a" * 300 + ".md && git push && cat " + "b" * 300 + ".md"
        self.assertEqual(self.told([("a", "Bash", {"command": long})]), ["a command"])
        whole = "cat " + " ".join(f"notes/file{n}.md" for n in range(40))
        self.assertEqual(self.told([("a", "Bash", {"command": whole})]), ["a command"], "what is not on record is not known")

    def helper(self, *inner, name="Agent", output="It says so.", ok=True, closed=True, args=None):
        return [("h", name, args or {"prompt": "Look it up"}, output, ok), *inner] + ([("h", None, None)] if closed else [])

    def test_a_helper_that_only_read(self):
        for name in ("Agent", "Task"):
            self.assertEqual(self.told(self.helper(("a", "Read", {"file_path": "a.md"}), ("b", "Bash", {"command": "ls"}), name=name)), [], name)

    def test_a_helper_that_acted_or_may_have(self):
        read = ("a", "Read", {"file_path": "a.md"})
        self.assertEqual(self.told(self.helper(read, ("b", "Bash", {"command": "git push"}))), ["a command"])
        self.assertEqual(self.told(self.helper(read, ("b", "mcp__hive_mind__send_email", {"to": "ada@example.test"}))), ["send email"])
        for why, steps in {"still at work when the run stopped": self.helper(read, closed=False), "failed": self.helper(read, ok=False),
                           "nothing of it on record": self.helper(),
                           "in the background": self.helper(read, output=[{"type": "text", "text": "Async agent launched successfully. (Internal)"}]),
                           "asked to go to the background": self.helper(read, args={"prompt": "x", "run_in_background": True}),
                           "one of two still at work": [*self.helper(read), ("i", "Agent", {"prompt": "x"})]}.items():
            with self.subTest(why=why):
                self.assertEqual(self.told(steps), ["a helper"])

    def test_kairos_own_helpers(self):
        from core import helpers
        jobs, read = [("d", "delegate", {"jobs": [{"goal": "Look"}, {"goal": "Look again"}]})], [("a", "search_notes", {"query": "q"})]
        def told(states, children):
            with patch.object(helpers, "_rows", lambda where, params: [{"status": state} for state in states]):
                return self.told(jobs, children)
        self.assertEqual(told(["done", "done"], [read, read]), [])
        self.assertEqual(told(["done", "done"], [read, [("a", "browse", {"url": "https://example.test"})]]), ["browse"])
        for why, states, children in (("one at work", ["done", "running"], [read, read]), ("one lost", ["done", "lost"], [read, read]),
                                      ("one without a record", ["done", "done"], [read]), ("none known", [], [])):
            with self.subTest(why=why):
                self.assertEqual(told(states, children), ["a helper"])
        with patch.object(helpers, "_rows", side_effect=OSError("locked")), self.assertLogs(level="ERROR"):
            self.assertEqual(self.told(jobs, [read, read]), ["a helper"])


if __name__ == "__main__":
    unittest.main()
