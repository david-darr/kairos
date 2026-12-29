"""search_vault by passage (core/memory/vault_passages.py, core/vault_tools.py): what it finds, what it follows, how long it may
be, who has it, and that it leaves the vault and everybody else's alone. How well it finds: vault_exam.py. Made-up notes only."""
import asyncio
import os
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "scripts")]
from test_data_support import TestDataDirectory  # noqa: E402

DATA = TestDataDirectory("vault-passages-")
os.environ["JARVIS_DATA_DIR"] = DATA.name
VAULT = Path(DATA.name) / "vault"
os.environ["JARVIS_VAULT_DIR"] = str(VAULT)

from core import accounts, host_features, system_prompt, tool_registry as registry, vault_tools  # noqa: E402
from core.memory import vault_passages as passages  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from services import bot_grants  # noqa: E402
from services.agent_service import agent_service  # noqa: E402

LONG = "The usual sentence about nothing in particular. " * 60
NOTES = {
    "Projects/Kiln.md": "---\naliases: [Oven]\ntags: [studio]\n---\nAbove any heading.\n\n## Electrician\n[[Ada Moor]] connects it.\n\n## Cost\nIt is 6,450.\n",
    "People/Ada Moor.md": "## Reaching her\nOnly by text message, before eight.\n\n## Garden\nRoses.\n",
    "People/Ben Hale.md": "## Reaching him\nBy telephone in the evening.\n",
    "Daily/2026-04-02.md": "## Log\nThe mast is up.\n",
    "Long.md": "## Story\n" + LONG + "The parrot is called Biscuit. " + LONG,
    "Code.md": "## Example\n```\n# not a heading\n[[Ada Moor]]\n```\nA walrus.\n",
    ".hidden/Secret.md": "The walrus password.\n", ".trash/Old.md": "The walrus of old.\n",
}


passages.WAIT = 20.0   # a look waits for what a test has just written, however busy the computer is


def put(folder, notes):
    for path, text in notes.items():
        (Path(folder) / path).parent.mkdir(parents=True, exist_ok=True)
        (Path(folder) / path).write_text(text, encoding="utf-8")


def ask(query, taint=None, surface=registry.CLAUDE, bot=None, **more):
    ctx = registry.ToolContext(turn_taint=taint, agent_id=bot)
    return asyncio.run(registry.call("search_vault", {"query": query, **more}, ctx, surface))


def tick():
    """The scheduler's look, waited for."""
    passages.tick()
    passages._passes[accounts.effective_account()].join(20)


def listed(surface, bot=None):
    return {s.name: s for s in registry.specs(surface, is_admin=True, agent=bool(bot), bot_id=bot)}


class Finding(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        put(VAULT, NOTES)

    def test_the_passage_itself_with_its_note_and_heading(self):
        text = ask("kiln cost")
        self.assertIn(">>>\n[Projects/Kiln.md > Cost]\nIt is 6,450.", text)

    def test_stems_aliases_tags_and_a_date_as_people_say_it(self):
        self.assertIn("The mast is up.", ask("What did I write on the 2nd of April?"))
        self.assertIn("6,450", ask("oven costs"))
        self.assertIn("connects it", ask("connecting electricians"))

    def test_a_linked_note_brings_the_missing_half(self):
        text = ask("reach the electrician of the kiln")
        self.assertLess(text.index("connects it"), text.index("Only by text message"))
        self.assertNotIn("Roses", text)

    def test_linked_notes_are_named_both_ways(self):
        self.assertIn("Linked notes: Kiln", ask("roses in the garden"))
        self.assertIn("Linked notes: Ada Moor", ask("kiln cost"))

    def test_one_note_by_name_also_by_alias_and_a_wrong_name_says_so(self):
        text = ask("reaching", note="Ada Moor")
        self.assertIn("People/Ada Moor.md has: Reaching her; Garden", text)
        self.assertNotIn("Ben Hale", text)
        self.assertIn("Projects/Kiln.md", ask("cost", note="Oven"))
        self.assertIn("No note is called", ask("cost", note="Nobody"))
        self.assertIn("No note is called", ask("cost", note="../../outside"))

    def test_a_whole_note_is_read_from_the_top(self):
        put(VAULT, {"Daily/2026-07-09.md": "".join(f"## Part {n}\n{'Many words here. ' * (9 - n)}Thing {n}.\n" for n in range(1, 8))})
        self.addCleanup((VAULT / "Daily/2026-07-09.md").unlink)
        for text in (ask("What did I do on 9 July?"), ask("9 July", other_words="daily note", note="2026-07-09")):
            self.assertIn("Thing 1.", text)
            self.assertLess(text.index("Thing 1."), text.index("Thing 2."))

    def test_other_words_find_what_the_question_does_not_say(self):
        self.assertNotIn("6,450", ask("price"))
        self.assertIn("6,450", ask("price", other_words="cost"))

    def test_an_answer_never_goes_over_the_limit(self):
        for query, more in (("usual sentence", {}), ("parrot", {}), ("sentence", {"note": "Long"}), ("story particular mast kiln walrus", {"other_words": LONG})):
            self.assertLessEqual(len(ask(query, **more)), vault_tools.LIMIT, query)
        self.assertIn("Biscuit", ask("what is the parrot called"), "from the middle of a long section")

    def test_unsure_is_said_and_nothing_is_said_plainly(self):
        self.assertIn("No note clearly has this", ask("telephone wifi password router box"))
        self.assertEqual(ask("xylophone"), "No matches in the vault.")
        for odd in ("", "   ", '"" OR (', "NEAR(", "'"):
            self.assertIsInstance(ask(odd), str)

    def test_hidden_folders_stay_out_and_code_is_not_a_link_or_heading(self):
        text = ask("walrus")
        self.assertIn("[Code.md > Example]", text)
        self.assertNotIn("password", text)
        self.assertNotIn("of old", text)
        self.assertNotIn("Linked notes", text)

    def test_edits_and_deletions_are_seen_and_the_vault_is_never_written(self):
        before = {p: (p.read_bytes(), p.stat().st_mtime_ns) for p in VAULT.rglob("*.md")}
        ask("kiln")
        self.assertEqual(before, {p: (p.read_bytes(), p.stat().st_mtime_ns) for p in VAULT.rglob("*.md")})
        put(VAULT, {"New.md": "A zebra. [[Ada Moor]]"})
        self.assertIn("A zebra.", ask("zebra"))
        self.assertIn("New", ask("roses"))
        put(VAULT, {"New.md": "A heron, longer than before."})
        self.assertEqual(ask("zebra"), "No matches in the vault.")
        (VAULT / "New.md").unlink()
        self.assertEqual(ask("heron"), "No matches in the vault.")

    def test_a_missing_or_damaged_index_is_made_again(self):
        store = passages.vault_passages()
        ask("kiln")
        os.remove(store.db_path)
        self.assertIn("6,450", ask("kiln cost"))
        Path(store.db_path).write_bytes(b"not a database " * 400)
        with self.assertLogs(passages.logger, "WARNING"):
            self.assertIn("6,450", ask("kiln cost"))

    def test_a_look_does_not_wait_for_a_slow_folder_and_says_what_is_missing(self):
        store = passages.vault_passages()
        ask("kiln")
        held, behind = threading.Event(), store.behind
        self.addCleanup(setattr, store, "behind", behind)

        def slow(conn):
            store.behind = 7
            held.wait(20)
            store.behind = 0

        with patch.object(store, "refresh", slow):
            began = time.monotonic()
            store.answer("kiln cost", wait=0)
            text = store.answer("kiln cost", wait=0.05)
            self.assertLess(time.monotonic() - began, 5)
            self.assertIn("6,450", text)
            self.assertIn("7 notes are not read yet", text)
            self.assertLessEqual(len(text), passages.LIMIT)
            held.set()
            store._thread.join(20)

    def test_the_scheduler_keeps_it_current_and_never_makes_a_vault(self):
        store = passages.vault_passages()
        ask("kiln")
        put(VAULT, {"Later.md": "A pelican."})
        self.addCleanup((VAULT / "Later.md").unlink)
        with patch.object(store, "_start") as started:
            tick()
            started.assert_not_called()   # not again within the minute
        store.seen_at = float("-inf")
        tick()
        store._thread.join(20)
        with patch.object(store, "_start", return_value=threading.Thread()):
            self.assertIn("A pelican.", store.answer("pelican", wait=0))
        missing = Path(DATA.name) / "no vault here"
        with patch("core.vault.chosen_vault_dir", return_value=str(missing)):
            tick()
        self.assertFalse(missing.exists())
        with patch.object(vault_tools, "enabled", return_value=False), patch.object(passages.VaultPassages, "keep_up") as kept:
            tick()
            kept.assert_not_called()

    def test_a_folder_that_cannot_be_listed_for_a_moment_keeps_its_notes(self):
        from core.memory.vault import VaultMemory
        store, whole = passages.vault_passages(), VaultMemory(str(VAULT), str(Path(DATA.name) / "whole"))
        ask("kiln")
        self.assertTrue(whole.search("kiln"))
        real_list, real_open = os.scandir, open
        for away in ("Projects", "."):
            lost = os.path.realpath(VAULT / away)

            def listing(folder):
                if os.path.realpath(folder) == lost:
                    raise OSError("the share is away")
                return real_list(folder)

            with patch("core.memory.vault.os.scandir", listing):
                self.assertIn("6,450", ask("kiln cost"), away)
                self.assertTrue(whole.search("kiln"), away)
        put(VAULT, {"Busy.md": "A stoat."})
        self.addCleanup((VAULT / "Busy.md").unlink)
        ask("stoat")
        put(VAULT, {"Busy.md": "A stoat, and a longer line."})

        def opening(path, *args, **more):
            if str(path).endswith("Busy.md"):
                raise PermissionError("held by a sync tool")
            return real_open(path, *args, **more)

        with patch("builtins.open", opening):
            self.assertIn("A stoat.", ask("stoat"), "the text of before, until it can be read")
        self.assertIn("a longer line", ask("stoat"))
        (VAULT / "Projects" / "Gone.md").write_text("A lynx.", encoding="utf-8")
        self.assertIn("A lynx.", ask("lynx"))
        (VAULT / "Projects" / "Gone.md").unlink()
        self.assertEqual(ask("lynx"), "No matches in the vault.", "what is really gone is forgotten")

    def test_the_scheduler_never_waits_for_the_disk_and_asks_once_at_a_time(self):
        held, asked = threading.Event(), []
        self.addCleanup(held.set)

        def away():
            asked.append(accounts.effective_account())
            held.wait(20)
            return str(VAULT)

        passages._passes.clear()
        self.addCleanup(passages._passes.clear)
        with patch("core.vault.chosen_vault_dir", away):
            began = time.monotonic()
            for _ in range(3):
                passages.tick()
            self.assertLess(time.monotonic() - began, 5)
            deadline = time.monotonic() + 10
            while not asked and time.monotonic() < deadline:
                time.sleep(0.01)
            time.sleep(0.2)
            self.assertEqual(asked, [accounts.effective_account()], "one at a time, for the account of the tick")
            held.set()
            passages._passes[accounts.effective_account()].join(20)
        scheduler = (ROOT / "core" / "task_scheduler.py").read_text(encoding="utf-8")
        line = next(l for l in scheduler.splitlines() if "vault_passages.tick" in l)
        self.assertNotIn("await", line)

    def test_what_a_model_reads_is_fenced_and_never_longer(self):
        for text in (ask("kiln cost"), ask("biscuit"), ask("electrician", note="Kiln")):
            self.assertRegex(text, r"(?s)<<<UNTRUSTED-\w+>>>\n.*\n<<<END-UNTRUSTED-\w+>>>$")
            self.assertLessEqual(len(text), vault_tools.LIMIT)

    def test_each_account_has_its_own_index_and_only_its_own_vault(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as other:
            put(other, {"Theirs.md": "The other person's walrus."})
            mine, theirs = passages.vault_passages(), passages.VaultPassages(other, os.path.join(other, "index"))
            self.assertNotEqual(mine.db_path, theirs.db_path)
            self.assertNotIn("other person", mine.answer("walrus"))
            self.assertNotIn("Example", theirs.answer("walrus"))
        self.assertTrue(os.path.realpath(mine.db_path).startswith(os.path.realpath(accounts.path("memory"))))


class Marking(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        put(VAULT, NOTES)

    def test_vault_text_marks_the_turn_as_before_and_no_hit_does_not(self):
        for on in (True, False):
            with patch.object(vault_tools, "enabled", return_value=on):
                taint = TurnTaint()
                ask("kiln", taint, registry.OPENAI)
                self.assertEqual(taint.sources, ["vault content"])
                taint = TurnTaint()
                ask("xylophone", taint, registry.OPENAI)
                self.assertFalse(taint.tainted)


class WhoHasIt(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        put(VAULT, NOTES)

    def bot(self, name, **scope):
        made = agent_service.create(name, tool_scope={"allow": [], "deny": [], **scope})
        bot_grants.reset_cache()
        return made["id"]

    def test_every_model_while_it_is_on_and_as_before_while_it_is_off(self):
        for surface in (registry.CLAUDE, registry.CODEX, registry.OPENAI):
            self.assertIn("other_words", listed(surface)["search_vault"].schema["properties"])
        with patch.object(host_features, "_overrides", return_value={"vault_passages": False}):
            self.assertEqual(list(listed(registry.OPENAI)["search_vault"].schema["properties"]), ["query"])
            self.assertIn("[Projects/Kiln.md]: ", ask("kiln", surface=registry.OPENAI))
            for surface in (registry.CLAUDE, registry.CODEX):
                self.assertNotIn("search_vault", listed(surface))
                self.assertIn("Unknown tool", ask("kiln", surface=surface))
            self.assertNotIn("search_vault", system_prompt.for_claude())
            self.assertIn(vault_tools.CODEX_OLD, system_prompt.for_codex("py", "cli"))

    def test_claude_and_codex_are_told_to_look_there_first(self):
        self.assertIn(vault_tools.CLAUDE_LINE, system_prompt.for_claude())
        self.assertIn(vault_tools.CODEX_LINE, system_prompt.for_codex("py", "cli"))
        self.assertNotIn(vault_tools.CODEX_OLD, system_prompt.for_codex("py", "cli"))

    def test_a_bot_gets_no_way_in_that_it_did_not_have(self):
        whole = self.bot("Open")
        for surface in (registry.CLAUDE, registry.CODEX):
            self.assertIn("search_vault", listed(surface, whole), surface)
        for name, scope in (("No reading", {"deny": ["native:Read"]}), ("No searching", {"deny": ["native:Grep"]}),
                            ("One tool", {"allow": ["native:list_notes"]}), ("Not this one", {"deny": ["native:search_vault"]})):
            bot = self.bot(name, **scope)
            for surface in (registry.CLAUDE, registry.CODEX):
                self.assertNotIn("search_vault", listed(surface, bot), (name, surface))
                self.assertNotIn("6,450", ask("kiln cost", bot=bot, surface=surface), (name, surface))

    def test_a_bot_that_works_in_another_folder_stays_there_with_claude_and_codex(self):
        bot = self.bot("Elsewhere")
        for folder, reaches in (("C:/somewhere/else", False), (None, True), (str(VAULT), True), (str(VAULT.parent), True)):
            with patch("core.session_manager.session_manager.get_session", return_value={"id": "s", "agent_id": bot, "workspace_dir": folder}):
                for admin in (False, True):
                    for surface in (registry.CLAUDE, registry.CODEX):
                        self.assertEqual(vault_tools.hidden(surface, bot, "s", admin), not (reaches or admin), (folder, admin, surface))
                for surface in (registry.CLAUDE, registry.CODEX):
                    self.assertEqual(vault_tools.hidden(surface, None, "s"), not reaches, "listed by the chat alone")
                self.assertFalse(vault_tools.hidden(registry.OPENAI, bot, "s"), "as before")

    def test_it_only_reads(self):
        self.assertTrue(registry.read_tool("search_vault"))


if __name__ == "__main__":
    unittest.main()
