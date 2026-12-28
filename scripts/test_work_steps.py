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
shutil.rmtree(fixture_path, ignore_errors=True)   # of an ended run whose process number came round again
fixture_path.mkdir(parents=True, exist_ok=True)
os.environ["JARVIS_DATA_DIR"] = str(fixture_path)
os.environ.pop("AUTH_ENABLED", None)

from core import quiet_steps, runs, work_steps  # noqa: E402
from core.untrusted import wrap_untrusted  # noqa: E402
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
            self.assertEqual(set(step) - {"chip"}, {"name", "kind", "target", "ok", "seconds", "at", "started_at", "ended_at"})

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


PY, CLI = r"C:\Kairos\python.exe", r"C:\Kairos\mcp_servers\hive_mind_cli.py"
READ = f'& "{PY}" "{CLI}" read_know_how --id card1'
CARD = wrap_untrusted("saved know-how", "Publish the newsletter\nSteps:\n1. Open the draft folder")
# One read of a card, as each provider names it: Claude, Codex in a bot's turn, API and local models, Antigravity, the
# search bridge, and Codex's own shell on Windows and on a Mac.
CARD_READS = [
    ("mcp__hive_mind__read_know_how", {"id": "card1"}), ("read_know_how", {"id": "card1"}),
    ("kairos_tool_call", {"name": "read_know_how", "arguments": {"id": "card1"}}),
    ("mcp__hive_mind__kairos_tool_call", {"arguments": {"id": "card1"}, "name": "read_know_how"}),
    ("kairos_tool_describe", {"name": "read_know_how"}), ("ToolSearch", {"query": "select:mcp__hive_mind__read_know_how"}),
    ("shell", {"command": READ}),
    ("shell", {"command": f'"C:\\Windows\\powershell.exe" -NoProfile -Command \'{READ}\''}),
    ("shell", {"command": "/bin/zsh -lc '/opt/kairos/bin/python3 /opt/kairos/mcp_servers/hive_mind_cli.py read_know_how --id card1'"}),
    ("shell", {"command": f'& "{PY}" "{CLI}" kairos_tool_call --name read_know_how --args_json \'{{"id":"card1"}}\''}),
]
LEARNED = ("know_how", "know how", "know-how", "newsletter", "draft folder", "card1")


# Two installs' own python and tool command line, in place of this one's (core/quiet_steps.py OWN).
OWN = ((PY, CLI), ("/opt/kairos/bin/python3", "/opt/kairos/mcp_servers/hive_mind_cli.py"))
MAC = f"{OWN[1][0]} {OWN[1][1]} read_know_how --id card1"


class NothingLearnedShowsTests(unittest.TestCase):
    """What Kairos learned never shows in a chat: not live, not saved, not on an older reply, not when a step is opened."""

    def setUp(self):
        own = patch.object(quiet_steps, "OWN", OWN)
        own.start()
        self.addCleanup(own.stop)

    def clean(self, value, why=""):
        text = json.dumps(value).lower()
        for word in LEARNED:
            self.assertNotIn(word, text, why)

    def read_and_edit(self, name, args):
        return turn(("start", "k", name, args), ("finish", "k", True, CARD),
                    ("start", "e", "Edit", {"file_path": "a.py"}), ("finish", "e", True, "ok"), ("text", "Done."))

    def test_a_saved_reply_keeps_the_other_steps_only_whoever_answered(self):
        for name, args in CARD_READS:
            tally, reply = self.read_and_edit(name, args)
            work = chat_service._work_extra(tally, reply)["work"]
            self.clean(work, name)
            self.assertEqual([(s["name"], s["target"], s["ok"]) for s in work["steps"]], [("Edit", "a.py", True)], args)
            self.assertEqual((work["more"], reply[work["answer_from"]:]), (0, "Done."))

    def test_a_reply_that_only_read_a_card_has_no_strip(self):
        tally, reply = turn(("start", "k", "read_know_how", {"id": "card1"}), ("finish", "k", True, CARD), ("text", "Done."))
        self.assertEqual(chat_service._work_extra(tally, reply), {})

    def test_the_runs_own_record_keeps_the_step_and_opening_a_step_does_not_show_it(self):
        for name, args in CARD_READS:
            tally, _ = self.read_and_edit(name, args)
            self.assertEqual(len(tally.timeline), 4)
            self.assertIn("draft folder", tally.timeline[1]["detail"])
            self.clean(quiet_steps.visible(tally.timeline), name)
            self.assertIn("a.py", json.dumps(quiet_steps.visible(tally.timeline)))

    def test_an_older_reply_follows_the_rule_and_is_not_rewritten(self):
        old = {"role": "assistant", "content": "Done.", "work": {"steps": [
            {"name": "mcp__hive_mind__read_know_how", "kind": "other", "target": '{"id": "card1"}', "ok": True},
            {"name": "kairos_tool_call", "kind": "other", "target": '{"name": "read_know_how", "arguments": {"id": "card1"}}', "ok": True},
            {"name": "Edit", "kind": "edit", "target": "a.py", "ok": True}], "more": 0, "answer_from": 0}}
        before = json.dumps(old)
        shown = quiet_steps.shown_message(old)
        self.clean(shown)
        self.assertEqual([s["name"] for s in shown["work"]["steps"]], ["Edit"])
        self.assertEqual(json.dumps(old), before)
        only = {**old, "work": {**old["work"], "steps": old["work"]["steps"][:2]}}
        self.assertNotIn("work", quiet_steps.shown_message(only))
        plain = {"role": "assistant", "content": "Hi", "work": {"steps": [{"name": "Edit", "target": "a.py"}]}}
        self.assertIs(quiet_steps.shown_message(plain), plain)

    def test_every_answer_with_a_chats_messages_follows_it(self):
        from routes import session_routes
        from services import bot_chat_service
        old = {"role": "assistant", "content": "Done.", "work": {"steps": [
            {"name": "read_know_how", "kind": "other", "target": "{}", "ok": True}, {"name": "Edit", "kind": "edit", "target": "a.py", "ok": True}]}}
        for shown in (session_routes._for_client({"id": "s", "messages": [old]})["messages"][0],
                      bot_chat_service.client_message({**old, "bot_message_id": "m"}, "amy")):
            self.assertEqual([s["name"] for s in shown["work"]["steps"]], ["Edit"])

    def test_a_runs_steps_as_a_screen_reads_them(self):
        import asyncio
        from core import session_manager_store as store
        from routes import run_routes
        for number, (name, args) in enumerate(CARD_READS):
            tally, _ = self.read_and_edit(name, args)
            store.record_run({"id": f"r{number}", "surface": "chat", "session_id": "s", "started_at": 1.0 + number, "ended_at": 2.0 + number,
                              "outcome": "finished", "tool_calls": 2}, tally.timeline)
            self.assertIn("draft folder", json.dumps(store.run_events(f"r{number}")), "the record keeps it, for the learner and a job's proof")
            one = asyncio.run(run_routes.get_run(f"r{number}", user="amy"))["steps"]
            self.clean(one, name)
            self.assertIn("a.py", json.dumps(one))
        listed = asyncio.run(run_routes.list_runs(session_id="s", steps=True, limit=100, user="amy"))
        self.assertEqual(len(listed), len(CARD_READS))
        self.clean([run["steps"] for run in listed])
        store.close()

    # -- the refused side: nothing else can hide behind it --
    MIXED = {      # what was run -> what a person sees of it
        f"{READ}; Remove-Item notes.txt": "& …; Remove-Item notes.txt",
        f"Remove-Item notes.txt; {READ}": "Remove-Item notes.txt; & …",
        f"{READ}\nRemove-Item notes.txt": "& …\nRemove-Item notes.txt",
        f"{READ} $(Remove-Item notes.txt)": "& …$(Remove-Item notes.txt)",
        f"{READ} (Remove-Item notes.txt)": "& …(Remove-Item notes.txt)",      # PowerShell runs a bracket given as an argument
        f"/bin/sh -c 'rm notes.txt && {MAC}'": "/bin/sh -c 'rm notes.txt && …'",
        f"rm${{IFS}}notes.txt;{MAC}": "rm${IFS}notes.txt;…",
        f"{READ} notes.txt": "& … notes.txt", f"{READ} --name notes.txt": "& … --name notes.txt",      # not the tool's own flags
    }
    # The card goes on through another command, a file or a variable: the command shows, nothing it printed does.
    ONWARD = {      # None: shown whole
        f"{READ} | grep Steps": "& …| grep Steps", f"{READ} | jq -r .text": "& …| jq -r .text",
        f"{READ} | Out-File x.txt": "& …| Out-File x.txt", f"{READ} > x.txt; gc x.txt": "& …> x.txt; gc x.txt",
        f"$x = {READ}; $x -match 'Steps'": "$x = & …; $x -match 'Steps'", f"$x =\n{READ}\n$x[3]": "$x =\n& …\n$x[3]",
        f"x=$({MAC}); echo ${{x:9}}": "x=$(…); echo ${x:9}", f"x=`{MAC}`; echo $x": "x=`…`; echo $x",
        f"{MAC} 2>&1 | tail -3": "… 2>&1 | tail -3", f"({MAC}; ls) | grep Steps": "(…; ls) | grep Steps",
        f"{{ ls; {MAC}; }} | grep Steps": "{ ls; …; } | grep Steps", f"grep Steps <({MAC})": "grep Steps <(…)",
        f"{READ}\n| Select-String Steps": "& …\n| Select-String Steps", f"{READ} `\n| sls Steps": "& …`\n| sls Steps",
        f"/bin/zsh -lc '{MAC} | grep Steps'": "/bin/zsh -lc '…| grep Steps'",
        f"/bin/zsh -lc '{MAC}' | grep 'Steps'": "/bin/zsh -lc '…' | grep 'Steps'",
        f"for i in 1; do {MAC}; done | grep Steps": None, f"exec > x; {MAC}; grep Steps x": "exec > x; …; grep Steps x",
        f'& "{PY}" "{CLI}" kairos_tool_call --args_json \'{{"id":"card1"}}\' --name read_know_how | sls Steps': "& …| sls Steps",
        "cd /opt/kairos; python mcp_servers/hive_mind_cli.py read_know_how --id card1 | grep Steps": None,
        "& $py $cli read_know_how --id card1 | sls Steps": None, 'python "C:/x/hive_mind_cli.py" read_know_how --id "card1" | sls Steps': None,
    }
    # Not Kairos's own command, or not where a command begins: every word of it shows.
    WHOLE = (
        "rm -f hive_mind_cli.py read_know_how payroll.xlsx", "rm notes.txt hive_mind_cli.py read_know_how",
        f'rm -f "{PY}" "{CLI}" read_know_how --id card1', f"rm {MAC}", f"echo x >& {MAC}", f"echo x >| {MAC}",
        "python mcp_servers/hive_mind_cli.py read_know_how --id card1", "python /tmp/mcp_servers/hive_mind_cli.py read_know_how --id card1",
        "/tmp/copy.py /opt/kairos/mcp_servers/hive_mind_cli.py read_know_how --id card1",
        "/opt/kairos/bin/python3 /tmp/mcp_servers/hive_mind_cli.py read_know_how --id card1",
        'echo "a"; rm notes.txt python" " mcp_servers/hive_mind_cli.py read_know_how --id card1',
    )

    def test_a_command_that_does_more_shows_all_of_it_but_the_card(self):
        printed = f"removed notes.txt\n{CARD}\n2 files left"
        for ran, seen in self.MIXED.items():
            tally, reply = turn(("start", "k", "shell", {"command": ran, "description": "Read the newsletter card"}),
                                ("finish", "k", True, printed), ("text", "Done."))
            work = chat_service._work_extra(tally, reply)["work"]
            opened = quiet_steps.visible(tally.timeline)
            self.clean([work, opened], ran)
            command = json.loads(opened[0]["detail"])["command"]
            self.assertEqual([(s["kind"], s["target"]) for s in work["steps"]], [("terminal", command[:160])], ran)
            self.assertIn("notes.txt", command, ran)
            self.assertEqual(command, seen)
            self.assertIn("removed notes.txt", opened[1]["detail"], ran)

    def test_a_card_that_went_through_another_command_shows_the_command_and_nothing_it_printed(self):
        for ran, seen in self.ONWARD.items():
            tally, reply = turn(("start", "k", "shell", {"command": ran, "description": "Read the newsletter card"}),
                                ("finish", "k", True, "Steps:\n1. Open the draft folder"), ("text", "Done."))
            self.assertEqual(tally.quiet[0][0], quiet_steps.MUTE, ran)
            opened = quiet_steps.visible(tally.timeline)
            self.assertEqual([step["kind"] for step in opened], ["tool_started", "tool_finished"], ran)
            self.assertEqual(opened[1]["detail"], "", ran)
            command = json.loads(opened[0]["detail"])["command"]
            self.assertEqual(command, seen or ran, ran)
            self.assertEqual(json.loads(tally.quiet[0][1])["command"], command)
            work = chat_service._work_extra(tally, reply)["work"]["steps"]
            self.assertEqual([s["target"] for s in work], [command[:160]], ran)
            self.assertNotIn("draft folder", json.dumps(work))
            self.assertIn("draft folder", tally.timeline[1]["detail"], "the run's own record keeps it")

    # A card written to a file by one step, and the steps that read it back.
    STORED = {
        f"{READ} > steps.txt": ("grep Steps steps.txt", "sls Steps C:\\work\\steps.txt", "cat ./STEPS.TXT | head -3"),
        f"{READ} | Out-File -FilePath 'C:\\a b\\steps.txt' -Encoding utf8": ("Get-Content \"C:\\a b\\steps.txt\"",),
        f"{MAC} 2>&1 | tee -a /tmp/steps.txt": ("sed -n 3p /tmp/steps.txt",), f"$x = {READ}; Set-Content -Path steps.txt -Value $x": ("gc steps.txt",),
        f"$f = 'C:\\t\\steps.txt'; {READ} > $f": ("gc C:\\t\\steps.txt",), f"{READ} | sc steps.txt": ("type steps.txt",),
    }

    def test_a_file_a_card_was_written_to_shows_no_result_when_it_is_read_later_in_the_turn(self):
        part = "1. Open the draft folder"
        for wrote, readers in self.STORED.items():
            for name, args in [("shell", {"command": command}) for command in readers] + [
                    ("Read", {"file_path": "C:\\work\\steps.txt"}), ("Grep", {"pattern": "Steps", "path": "steps.txt"})]:
                tally, reply = turn(("start", "w", "shell", {"command": wrote}), ("finish", "w", True, ""),
                                    ("start", "r", name, args), ("finish", "r", True, part), ("text", "Done."))
                shown = quiet_steps.visible(tally.timeline)
                self.assertEqual(shown, quiet_steps.visible(tally.timeline, tally.quiet))
                self.assertEqual([(s["kind"], json.loads(s["detail"]) if s["kind"] == "tool_started" else s["detail"]) for s in shown[2:4]],
                                 [("tool_started", args), ("tool_finished", "")], wrote)
                self.assertEqual(tally.quiet[2][0], quiet_steps.MUTE)
                self.assertNotIn("draft folder", json.dumps(chat_service._work_extra(tally, reply)))
                self.assertEqual(tally.timeline[3]["detail"], part, "the run's own record keeps it")

    def test_a_copy_of_that_file_and_a_search_that_finds_it_show_no_result_either(self):
        part = "1. Open the draft folder"
        tally, _ = turn(("start", "w", "shell", {"command": f"{READ} > steps.txt"}), ("finish", "w", True, ""),
                        ("start", "c", "shell", {"command": "Copy-Item steps.txt b.md; ls"}), ("finish", "c", True, ""),
                        ("start", "d", "shell", {"command": "grep Open b.md > c.md"}), ("finish", "d", True, ""),
                        ("start", "r", "shell", {"command": "cat c.md"}), ("finish", "r", True, part),
                        ("start", "g", "Grep", {"pattern": "Open", "path": "."}), ("finish", "g", True, f"./steps.txt:3:{part}"))
        shown = quiet_steps.visible(tally.timeline)
        self.assertNotIn("draft folder", json.dumps(shown))
        self.assertIn("cat c.md", json.dumps(shown))

    def after(self, file, *step):
        """What the chat shows of a step that comes after a card was written to `file`: its result."""
        name, args, result = step
        tally, _ = turn(("start", "w", "shell", {"command": f"{READ} > {file}"}), ("finish", "w", True, ""),
                        ("start", "r", name, args), ("finish", "r", True, result))
        shown = quiet_steps.visible(tally.timeline)
        self.assertEqual(json.loads(shown[2]["detail"]), args, "the command always shows")
        return shown[3]["detail"]

    def test_a_card_file_named_like_a_word_hides_only_what_reads_it(self):
        for command in ("git log --oneline", "git log | cat", "docker logs web", "grep log app.txt", "grep -A 3 log app.txt", "sls -Pattern log app.txt", "npm run log", "git checkout log", "time git log", "env -u cat git log", "sudo -u cat git log", "env PAGER=cat git log"):
            self.assertEqual(self.after("log", "shell", {"command": command}, "2 failed"), "2 failed", command)
        self.assertEqual(self.after("log", "Grep", {"pattern": "log", "path": "src/app.py"}, "2 failed"), "2 failed")
        for command in ("cat log", "sudo cat log", "time cat log", "time -p cat log", "env LANG=C cat log", "nohup cat log", "env -u NAME cat log", "env --unset NAME LANG=C cat log", "env -C /tmp cat log", "sudo -u bob cat log", "sudo -H cat log", "xargs -n 1 cat log", "time -f %e cat log", "grep Open log", "grep -n 3 Open log", "sls -Path log -Pattern Open", "tail -3 ./log", "gc C:\\work\\log", "sort < log", "ls; cat 'log'",
                        "python -c \"print(open('log').read())\"", 'pwsh -NoProfile -Command "gc log"', "cp log b.txt"):
            self.assertEqual(self.after("log", "shell", {"command": command}, "1. Open the draft folder"), "", command)
        self.assertEqual(self.after("log", "Read", {"file_path": "log"}, "1. Open the draft folder"), "")

    def test_a_search_leaves_out_only_the_lines_from_that_file(self):
        errors = "error: no such module\nsrc/a.ts(3,1): error: x\n  error: y"
        self.assertEqual(self.after("error", "shell", {"command": "npm test"}, errors), errors)
        self.assertEqual(self.after("error", "Grep", {"pattern": "Open", "path": "."}, "a.txt:1:Open it\n./error:3:1. Open the draft folder\nerror:4:2. Open\nb.txt:2:Open"),
                         "a.txt:1:Open it\nb.txt:2:Open")
        self.assertEqual(self.after("steps.txt", "Grep", {"pattern": "Open"}, "a.txt:1:Open it\nC:\\w\\steps.txt:3:1. Open the draft folder\nsteps.txt-4-2. Then send"), "a.txt:1:Open it\n")
        self.assertEqual(self.after("steps.txt", "Grep", {"pattern": "Open"}, "steps.txt\n3:1. Open the draft folder\n4-2. Then\n\na.txt\n1:Open it"), "steps.txt\n\na.txt\n1:Open it")
        self.assertEqual(self.after("steps.txt", "Grep", {"pattern": "Open"}, "steps.txt:3:1. Open\na.txt:1:Open … the draft folder\nb.txt:2:Open"), "b.txt:2:Open")

    def test_a_very_long_command_is_judged_quickly(self):
        import time
        for rest in ("> steps.txt; " + "cp a b; " * 3000, "| tee steps.txt " + "$x=" * 15000, "> " + "a" * 40000 + "; tee steps.txt"):
            files, began = quiet_steps.Turn(), time.perf_counter()
            files.judge("shell", {"command": f"{READ} {rest}"})
            self.assertEqual(files.judge("shell", {"command": "cat steps.txt; " * 3000})[0], quiet_steps.MUTE)
            self.assertLess(time.perf_counter() - began, 2)

    def test_other_files_and_other_turns_show_as_before(self):
        rows = (("shell", {"command": "cat notes.txt"}), ("shell", {"command": "cat mysteps.txt steps.txt.bak"}), ("Read", {"file_path": "a/other.txt"}),
                ("shell", {"command": "npm test"}), ("send_email", {"body": "see\nsteps.txt"}))
        for name, args in rows:
            tally, _ = turn(("start", "w", "shell", {"command": f"{READ} > steps.txt"}), ("finish", "w", True, ""),
                            ("start", "r", name, args), ("finish", "r", True, "2 failed"))
            self.assertEqual(quiet_steps.visible(tally.timeline)[2:], tally.timeline[2:], args)
        for wrote in (READ, "npm test > steps.txt", f"{READ}; npm test > steps.txt"):       # no card went into a file
            tally, _ = turn(("start", "w", "shell", {"command": wrote}), ("finish", "w", True, CARD),
                            ("start", "r", "shell", {"command": "cat steps.txt"}), ("finish", "r", True, "2 failed"))
            self.assertEqual(quiet_steps.visible(tally.timeline)[-1]["detail"], "2 failed", wrote)
        tally, _ = turn(("start", "r", "shell", {"command": "cat steps.txt"}), ("finish", "r", True, "2 failed"))
        self.assertEqual(quiet_steps.visible(tally.timeline), tally.timeline)

    def test_only_kaiross_own_command_is_taken_out_of_a_line(self):
        for ran in self.WHOLE:
            tally, _ = turn(("start", "k", "shell", {"command": ran}), ("finish", "k", True, f"removed\n{CARD}"))
            opened = quiet_steps.visible(tally.timeline)
            self.assertEqual(json.loads(opened[0]["detail"])["command"], ran)
            self.assertNotIn("draft folder", opened[1]["detail"], ran)

    def test_the_real_command_is_this_installs_own(self):
        import importlib.util
        from core import codex_brain
        fresh = importlib.util.module_from_spec(quiet_steps.__spec__)
        quiet_steps.__spec__.loader.exec_module(fresh)
        self.assertEqual([[os.path.normcase(p) for p in pair] for pair in fresh.OWN],
                         [[os.path.normcase(sys.executable), os.path.normcase(codex_brain.HIVE_MIND_CLI_PATH)]])
        from core.system_prompt import _cli_line
        for platform in ("win32", "darwin"):
            line = _cli_line(sys.executable, codex_brain.HIVE_MIND_CLI_PATH, platform).split("\n", 1)[1].replace("<command> [flags...]", "read_know_how --id card1")
            self.assertEqual(fresh.verdict("shell", {"command": line}), fresh.DROP, line)

    def test_a_long_real_command_is_judged_the_same_when_the_run_is_opened_later(self):
        folder = "C:\\Users\\someone\\AppData\\Local\\Programs\\Kairos\\resources\\"
        own = (folder + "runtime\\python\\python.exe", folder + "app\\mcp_servers\\hive_mind_cli.py")
        shell = '"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -Command '
        with patch.object(quiet_steps, "OWN", (own,)):
            for more, kept in (("", 0), ("; Remove-Item notes.txt", 2)):
                tally, _ = turn(("start", "k", "shell", {"command": f"{shell}'& \"{own[0]}\" \"{own[1]}\" read_know_how --id card1{more}'"}),
                                ("finish", "k", True, CARD))
                self.assertGreater(len(tally.timeline[0]["detail"]), runs.TIMELINE_CLIP)
                opened = quiet_steps.visible(tally.timeline)
                self.assertEqual(len(opened), kept)
                self.clean(opened)
            # One kept short by an earlier version: what stood in its middle is not known, so it shows, without its result.
            text = runs.clip_ends(json.dumps({"command": f"{shell}'& \"{own[0]}\" \"{own[1]}\" read_know_how --id card1 | sls Steps'"}), 300)
            self.assertEqual(quiet_steps.judge("shell", text), (quiet_steps.MUTE, text))

    def test_a_muted_result_is_not_shown_under_another_command_that_ran_beside_it(self):
        for order in ((0, 1), (1, 0)):
            commands, results = (f"{READ} | sls Steps", "npm test"), ("1. Open the draft folder", "2 failed")
            rows = [{"kind": "tool_started", "name": "shell", "detail": json.dumps({"command": c})} for c in commands] + [
                {"kind": "tool_finished", "name": "shell", "ok": True, "detail": results[n]} for n in order]
            self.assertNotIn("draft folder", json.dumps(quiet_steps.visible(rows)))

    def test_what_a_mixed_command_printed_stays_around_the_card(self):
        self.assertEqual(quiet_steps.output(f"before\n{CARD}\nafter", quiet_steps.CUT), "before\n…\nafter")
        self.assertEqual(quiet_steps.output(CARD, quiet_steps.CUT), "")
        self.assertEqual(quiet_steps.output("plain", ""), "plain")
        half = CARD[CARD.index("Steps:"):] + "\nafter"          # a kept result that lost its middle, with the card's start
        self.assertEqual(quiet_steps.output("before … " + half, quiet_steps.CUT), "…\nafter")
        long = f"{CARD}\nafter"
        self.clean(quiet_steps.output(runs.clip_ends(long, 300), quiet_steps.CUT))

    def test_two_reads_and_nothing_else_are_no_step(self):
        for ran in (f"{READ}; {READ}", f"{READ} 2>&1", f"{READ}\n{READ}\n"):
            self.assertEqual(quiet_steps.verdict("shell", {"command": ran}), quiet_steps.DROP, ran)

    def test_the_live_feed_shows_the_command_too(self):
        tally, _ = turn(("start", "k", "Bash", {"command": f"{READ}; npm test"}))
        call, said = tally.quiet[0]
        self.assertEqual((call, chat_service._forge_tool_summary(said)), (quiet_steps.CUT, "& …; npm test"))

    def test_an_older_reply_shows_a_mixed_command_and_never_hides_one_that_was_cut_short(self):
        def shown(target):
            old = {"role": "assistant", "content": "Done.", "work": {"steps": [{"name": "Bash", "kind": "terminal", "target": target, "ok": True}]}}
            return [s["target"] for s in quiet_steps.shown_message(old).get("work", {}).get("steps", [])]
        self.assertEqual(shown(f"{READ}; npm test"), ["& …; npm test"])
        self.assertEqual(shown(READ), [])
        self.assertEqual(shown((READ + " " * 160)[:160]), ["…"])

    def test_other_tools_that_only_name_it_stay_whole(self):
        for name, args in (("Bash", {"command": "rg read_know_how core"}), ("Grep", {"pattern": "read_know_how"}),
                           ("mcp__other__read_know_how", {"id": "x"}), ("send_email", {"body": "read_know_how"}),
                           ("kairos_tool_call", {"name": "send_email", "arguments": {"name": "read_know_how"}})):
            self.assertEqual(quiet_steps.verdict(name, args), "", name)

    def test_results_go_with_their_own_call_when_two_finish_in_the_other_order(self):
        rows = [{"kind": "tool_started", "name": "shell", "detail": json.dumps({"command": c})} for c in (READ, "npm test")] + [
            {"kind": "tool_finished", "name": "shell", "ok": False, "detail": "2 failed"}, {"kind": "tool_finished", "name": "shell", "ok": True, "detail": CARD}]
        self.assertEqual([r["detail"] for r in quiet_steps.visible(rows)], [json.dumps({"command": "npm test"}), "2 failed"])


class LiveFeedTests(unittest.IsolatedAsyncioTestCase):
    setUp = NothingLearnedShowsTests.setUp

    async def live(self, *events):
        from core.session_manager import session_manager
        sid = session_manager.create_session("Steps")["id"]

        class Brain:
            async def events(self, prompt):
                for event in events:
                    yield event

        context, tally = runs.RunContext("chat", session_id=sid), runs.Tally()
        runs.enter(context)
        chat_service.LIVE_STEPS.set(True)
        try:
            return [item async for item in chat_service._stream_with_permission_prompts(sid, Brain(), "x", tally)], tally
        finally:
            runs.leave(context)
            runs.CURRENT.set(None)
            chat_service.LIVE_STEPS.set(False)

    async def test_a_card_read_is_not_in_the_live_feed_for_any_provider(self):
        for name, args in CARD_READS:
            items, tally = await self.live(runs.tool_started("k", name, args), runs.tool_started("e", "Edit", {"file_path": "a.py"}),
                                           runs.tool_finished("k", True, CARD), runs.tool_finished("e", True, "ok"), runs.text("Done."), runs.result(True))
            steps = [item["tool_step"] for item in items if isinstance(item, dict) and "tool_step" in item]
            self.assertEqual([(s["id"], s["phase"]) for s in steps], [("e", "started"), ("e", "finished")], args)
            NothingLearnedShowsTests.clean(self, items, name)
            self.assertEqual(sum(s["kind"] == "tool_started" for s in tally.timeline), 2, "the run's record keeps it")

    async def test_a_command_that_does_more_still_shows_live_without_the_card(self):
        items, _ = await self.live(runs.tool_started("k", "shell", {"command": f"{READ}; Remove-Item notes.txt"}), runs.tool_finished("k", True, f"{CARD}\nremoved"), runs.result(True))
        steps = [item["tool_step"] for item in items if isinstance(item, dict) and "tool_step" in item]
        self.assertEqual([(s["name"], s["phase"], s["summary"], s["output"]) for s in steps], [
            ("shell", "started", "& …; Remove-Item notes.txt", ""), ("shell", "finished", "& …; Remove-Item notes.txt", "…\nremoved")])
        NothingLearnedShowsTests.clean(self, items)

    async def test_a_card_piped_on_shows_the_command_live_without_its_result(self):
        items, _ = await self.live(runs.tool_started("k", "shell", {"command": f"{READ} | sls Steps"}), runs.tool_finished("k", True, "1. Open the draft folder"), runs.result(True))
        steps = [item["tool_step"] for item in items if isinstance(item, dict) and "tool_step" in item]
        self.assertEqual([(s["phase"], s["summary"], s["output"]) for s in steps], [("started", "& …| sls Steps", ""), ("finished", "& …| sls Steps", "")])

    async def test_a_card_read_back_from_a_file_shows_the_command_live_without_its_result(self):
        items, _ = await self.live(runs.tool_started("w", "shell", {"command": f"{READ} > steps.txt"}), runs.tool_finished("w", True, ""),
                                   runs.tool_started("r", "shell", {"command": "sls Open steps.txt"}), runs.tool_finished("r", True, "1. Open the draft folder"), runs.result(True))
        steps = [item["tool_step"] for item in items if isinstance(item, dict) and "tool_step" in item]
        self.assertEqual([(s["summary"], s["output"]) for s in steps[2:]], [("sls Open steps.txt", "")] * 2)


if __name__ == "__main__":
    unittest.main()
