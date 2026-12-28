"""A file that Windows refuses for a moment (a scanner, a backup or a sync program holds it) is saved, read or left alone,
never lost and never taken for empty.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_held_files.py
"""
import base64
import builtins
import contextlib
import hashlib
import io
import json
import logging
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from scripts.test_data_support import TestDataDirectory  # noqa: E402

_DATA = TestDataDirectory(prefix="kairos-held-files-")
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = os.path.join(_DATA.name, "vault")
os.makedirs(os.environ["JARVIS_VAULT_DIR"], exist_ok=True)

from core import accounts, bot_policy, design_store, sandbox_changes, secret_storage, voice_approval, voice_natural  # noqa: E402
from services import (agent_memory_upkeep, bot_context_plan, bot_departments, bot_logins, bot_memory, bot_memory_journal, bot_memory_store,  # noqa: E402
                      bot_onepassword, bot_profile, bot_profile_history, bot_skills, bot_turn_context, browse_passwords, voice_trace)
from services.agent_service import agent_service  # noqa: E402


def held(times, only=lambda target: True):
    """os.replace refused so many times, as Windows does while another program has the target open."""
    real, left = os.replace, [times]

    def replace(source, target, **kwargs):
        if left[0] and only(Path(target)):
            left[0] -= 1
            raise PermissionError(13, "Access is denied", str(target))
        return real(source, target, **kwargs)
    return patch.object(os, "replace", replace)


class Case(unittest.TestCase):
    def setUp(self):
        logging.disable(logging.CRITICAL)
        self.addCleanup(logging.disable, logging.NOTSET)


class Saves(Case):
    """One row for each place that puts a finished file over the old one."""
    def saved(self, save, read):
        with held(3):
            save()
        read()

    def test_the_bots_saved_logins_and_their_key(self):
        self.saved(lambda: bot_logins._save({"version": 1, "logins": {"a": {}}}),
                   lambda: self.assertEqual(bot_logins._load()["logins"], {"a": {}}))
        self.saved(lambda: bot_logins._save({"version": 1, "logins": {"b": {}}}),
                   lambda: self.assertEqual(bot_logins._load()["logins"], {"b": {}}))

    def test_the_browser_passwords(self):
        me = accounts.effective_account()
        self.saved(lambda: browse_passwords._save(me, {"version": 1, "logins": {"a": {}}}),
                   lambda: self.assertEqual(browse_passwords._load(me)["logins"], {"a": {}}))

    def test_the_1password_connection(self):
        self.saved(lambda: bot_onepassword._write_state({"on": 1}), lambda: self.assertEqual(bot_onepassword._read_state(), {"on": 1}))

    def test_a_bots_notebook_and_its_journal(self):
        bot = agent_service.create("Nora", role="Producer")
        self.addCleanup(agent_service.delete, bot["id"])
        self.saved(lambda: bot_memory_store.write_bytes(bot["id"], "MEMORY.md", b"Kept"),
                   lambda: self.assertEqual(bot_memory_store.read_bytes(bot["id"], "MEMORY.md"), b"Kept"))
        self.saved(lambda: bot_memory_journal.write_manifest(bot["id"], {"id": "t"}),
                   lambda: self.assertEqual(bot_memory_journal.read_manifest(bot["id"]), {"id": "t"}))

    def test_a_bots_soul_and_its_history(self):
        bot = agent_service.create("Remy", role="Producer")
        self.addCleanup(agent_service.delete, bot["id"])
        self.saved(lambda: agent_service._write_soul_file(bot["id"], "Calm."),
                   lambda: self.assertEqual(agent_service._file_soul(bot["id"]), "Calm."))
        with patch.object(bot_profile_history, "MAX_ROWS", 2):
            for n in range(2):
                bot_profile_history.append(agent_service, bot["id"], {"role": n}, {"role": n + 1}, n)
            self.saved(lambda: bot_profile_history.append(agent_service, bot["id"], {"role": 8}, {"role": 9}, 9),
                       lambda: self.assertEqual(bot_profile_history.rows(agent_service, bot["id"], 1)[0]["after"], 9))

    def test_a_teams_instructions(self):
        path = Path(_DATA.name) / "a-team"
        with patch.object(bot_departments, "directory", return_value=path), patch.object(bot_departments, "save"), \
                patch.object(bot_departments, "_sync", return_value={"departments": [{"id": "d"}]}):
            now = bot_departments.instructions("d")["hash"]
            self.saved(lambda: bot_departments.put_instructions("d", "Be kind.", now),
                       lambda: self.assertEqual(bot_departments.instructions("d")["text"], "Be kind."))

    def test_the_persons_profile_text_and_a_bots_skill(self):
        for write, path in ((lambda p: bot_profile._write_text(str(p), "Me"), Path(_DATA.name) / "profile.md"),
                            (lambda p: bot_skills.atomic(p, b"Me"), Path(_DATA.name) / "skill" / "SKILL.md")):
            self.saved(lambda: write(path), lambda: self.assertEqual(path.read_text(encoding="utf-8"), "Me"))

    def test_a_designs_board(self):
        data, _ = design_store.create("Held", owner="local", chat_key_=None, by="test", boards=[{"title": "One", "frame": "phone"}])
        slug = next(iter(data["boards"]))
        html = design_store.board_html(data["id"], slug)
        self.assertIn("</", html)
        cut = html.rindex("</")
        self.saved(lambda: design_store.change(data["id"], lambda draft, files: (files.update({slug: html[:cut] + "<p>new</p>" + html[cut:]}), "x"),
                                               by="test", tool="t"),
                   lambda: self.assertIn("<p>new</p>", design_store.board_html(data["id"], slug)))

    def test_a_key_file(self):
        path = os.path.join(_DATA.name, "keys", "one.key")
        self.saved(lambda: secret_storage._read_or_create(path, secret_storage.Fernet.generate_key),
                   lambda: self.assertTrue(os.path.exists(path)))


class ChangeSet(Case):
    """Applying a sandbox's edits is all or nothing, also when Windows refuses one of the files."""
    def setUp(self):
        super().setUp()
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        (self.root / ".git").mkdir()
        self.old = {"a.py": b"old a", "b.py": b"old b", "gone.py": b"old c", "gone2.py": b"old d"}
        for name, data in self.old.items():
            (self.root / name).write_bytes(data)
        os.makedirs(sandbox_changes.CHANGES_DIR, exist_ok=True)
        self.id = "held" + os.urandom(4).hex()
        changes = [("a.py", "modified"), ("new/n.py", "added"), ("b.py", "modified"), ("gone.py", "deleted"), ("gone2.py", "deleted")]
        Path(sandbox_changes._path(self.id)).write_text(json.dumps({
            "id": self.id, "root": str(self.root), "session_id": None, "created": 9e12, "diff": "", "applicable": True,
            "changes": [{"path": p, "status": s} for p, s in changes],
            "base_hashes": {name: hashlib.sha256(data).hexdigest() for name, data in self.old.items()},
            "contents": {p: base64.b64encode(b"new " + p.encode()).decode() for p, s in changes if s != "deleted"}}), encoding="utf-8")

    def apply(self):
        return sandbox_changes.apply(self.id, allowed_root=str(self.root))

    def files(self):
        return {p.relative_to(self.root).as_posix(): p.read_bytes() for p in self.root.rglob("*") if p.is_file()}

    def test_a_file_held_for_a_moment_does_not_stop_it(self):
        with held(3, lambda target: target.name == "b.py"):
            self.apply()
        self.assertEqual(self.files(), {"a.py": b"new a.py", "b.py": b"new b.py", "new/n.py": b"new new/n.py"})

    def nothing_happened(self):
        self.assertEqual(self.files(), self.old, "no file is changed, added, gone or left lying about")
        self.assertIn(self.id, [c["id"] for c in sandbox_changes.list_pending()], "and it can be applied again")
        self.apply()
        self.assertEqual(sorted(self.files()), ["a.py", "b.py", "new/n.py"])

    def test_a_file_that_stays_held_leaves_every_file_as_it_was(self):
        with held(10 ** 6, lambda target: target.name == "b.py"), self.assertRaises(OSError):
            self.apply()
        self.nothing_happened()

    def test_a_file_that_cannot_be_deleted_does_so_too(self):
        real = Path.unlink

        def unlink(path, *args, **kwargs):
            if path.name == "gone2.py":
                raise PermissionError(13, "Access is denied", str(path))
            return real(path, *args, **kwargs)
        with patch.object(Path, "unlink", unlink), self.assertRaises(OSError):
            self.apply()
        self.nothing_happened()

    def test_a_folder_it_made_goes_again_too(self):
        with held(10 ** 6, lambda target: target.name == "b.py"), self.assertRaises(OSError):
            self.apply()
        self.assertFalse((self.root / "new").exists())
        self.assertFalse(os.path.exists(sandbox_changes._before(self.id)), "the kept old texts are cleared")

    def test_an_old_text_that_cannot_be_read_leaves_nothing(self):
        real = Path.read_bytes
        looks = []

        def read(path):
            if path.name == "b.py":
                looks.append(1)
                if len(looks) > 1:      # the first look compares it, the second keeps its old text
                    raise PermissionError(13, "Permission denied", str(path))
            return real(path)
        with patch.object(Path, "read_bytes", read), self.assertRaises(OSError):
            self.apply()
        self.nothing_happened()

    def half_done(self):
        """b.py is held and so is a.py, but only once it has its new text."""
        def only(target):
            return target.name == "b.py" or (target.name == "a.py" and target.read_bytes() == b"new a.py")
        with held(10 ** 6, only), self.assertRaises(sandbox_changes.HalfApplied) as said:
            self.apply()
        return str(said.exception)

    def test_a_refused_put_back_goes_on_and_is_named_and_its_old_text_is_kept(self):
        said = self.half_done()
        for part in ("a.py", "b.py", "could not be put back"):
            self.assertIn(part, said)
        self.assertNotIn("gone.py", said)
        self.assertEqual(self.files(), {**self.old, "a.py": b"new a.py"}, "every other file went back")
        kept = [p.read_bytes() for p in Path(sandbox_changes._before(self.id)).rglob("*") if p.is_file()]
        self.assertIn(b"old a", kept, "on disk, not only in memory")

    def test_the_next_press_finishes_it(self):
        self.half_done()
        self.apply()
        self.assertEqual(self.files(), {"a.py": b"new a.py", "b.py": b"new b.py", "new/n.py": b"new new/n.py"})
        self.assertFalse(os.path.exists(sandbox_changes._before(self.id)))

    def test_discarding_it_puts_the_old_text_back_first(self):
        self.half_done()
        sandbox_changes.discard(self.id)
        self.assertEqual(self.files(), self.old)
        self.assertFalse(os.path.exists(sandbox_changes._before(self.id)))
        self.assertNotIn(self.id, [c["id"] for c in sandbox_changes.list_pending()])

    def test_what_the_person_wrote_meanwhile_is_not_put_back_over(self):
        self.half_done()
        (self.root / "a.py").write_bytes(b"by hand")
        with self.assertRaises(sandbox_changes.Conflict):
            self.apply()
        self.assertEqual((self.root / "a.py").read_bytes(), b"by hand")


class Leftovers(Case):
    """A save that is refused for good leaves no temp file lying about, least of all one with a key in it."""
    def test_nothing_is_left(self):
        bot = agent_service.create("Left", role="Leaves nothing")["id"]
        self.addCleanup(agent_service.delete, bot)
        data, _ = design_store.create("Left", owner="local", chat_key_=None, by="test", boards=[{"title": "One", "frame": "phone"}])
        slug = next(iter(data["boards"]))
        html = design_store.board_html(data["id"], slug)
        me = accounts.effective_account()
        bot_logins._save({"version": 1, "logins": {}}), browse_passwords._save(me, {"version": 1, "logins": {}})
        fresh = Path(_DATA.name) / "fresh"
        saves = [
            lambda: secret_storage._read_or_create(str(fresh / "a.key"), secret_storage.Fernet.generate_key),
            lambda: bot_logins._save({"version": 1, "logins": {}}),
            lambda: browse_passwords._save(me, {"version": 1, "logins": {}}),
            lambda: bot_onepassword._write_state({"on": 1}),
            lambda: bot_profile._write_text(str(fresh / "about.md"), "Me"),
            lambda: agent_service._write_soul_file(bot, "Calm."),
            lambda: design_store.change(data["id"], lambda draft, files: (files.update({slug: html.replace("</", "<i>x</i></", 1)}), "x"), by="t", tool="t"),
        ]

        def files():
            return {str(p) for p in Path(_DATA.name).rglob("*") if p.is_file() and ".tmp" in p.name}
        with patch.object(bot_logins, "_folder", lambda: str(fresh)):
            saves.append(lambda: bot_logins._fernet(True))
            fresh.mkdir(exist_ok=True)
            for n, save in enumerate(saves):
                with self.subTest(n):
                    with held(10 ** 6), self.assertRaises(OSError):
                        save()
                    self.assertEqual(files(), set())


def refused(path, times=10 ** 6):
    """Reading this file is refused so many times, as while another program replaces or scans it."""
    real, left, name = io.open, [times], os.path.normcase(str(path))

    def opened(file, mode="r", *args, **kwargs):
        if left[0] and "r" in mode and isinstance(file, (str, os.PathLike)) and os.path.normcase(os.fspath(file)) == name:
            left[0] -= 1
            raise PermissionError(13, "Permission denied", str(file))
        return real(file, mode, *args, **kwargs)
    stack = contextlib.ExitStack()
    stack.enter_context(patch.object(io, "open", opened))
    stack.enter_context(patch.object(builtins, "open", opened))
    return stack


WINDOWS = unittest.skipUnless(os.name == "nt", "Windows only: elsewhere a refusal is no passing state")


class Notebook(Case):
    """A bot's notebook keeps its own state in small files: refused is not missing (AR191, AR192)."""
    def setUp(self):
        super().setUp()
        self.bot = agent_service.create("Scout", role="Watches", soul="Be brief.")["id"]
        self.addCleanup(lambda: agent_service.get(self.bot) and agent_service.delete(self.bot))
        self.state = bot_memory_store.state_dir(self.bot)

    def moved(self):
        """An old notebook, moved over, and a note the person deleted since."""
        bot_memory.remove_bot(self.bot)
        old = Path(_DATA.name) / "agents" / self.bot / "memory"
        old.mkdir(parents=True, exist_ok=True)
        (old / "travel.md").write_text("Old trip", encoding="utf-8")
        bot_memory.ensure_notebook(self.bot)
        self.assertEqual(bot_memory_store.read_bytes(self.bot, "memory/travel.md"), b"Old trip")
        bot_memory_store.remove_file(self.bot, "memory/travel.md")
        bot_memory._migrated.clear()   # the next start

    def test_a_deleted_note_does_not_come_back_from_the_old_folder(self):
        self.moved()
        with refused(self.state / "migration.json"), self.assertRaises(bot_memory_store.NotebookError) as said:
            bot_memory.ensure_notebook(self.bot)
        self.assertEqual(said.exception.status, 503)
        self.assertIsNone(bot_memory_store.read_bytes(self.bot, "memory/travel.md"))
        bot_memory.ensure_notebook(self.bot)
        self.assertIsNone(bot_memory_store.read_bytes(self.bot, "memory/travel.md"), "and the move is not done again later")

    @WINDOWS
    def test_a_moments_refusal_is_not_noticed(self):
        self.moved()
        with refused(self.state / "migration.json", 3):
            bot_memory.ensure_notebook(self.bot)
        self.assertIsNone(bot_memory_store.read_bytes(self.bot, "memory/travel.md"))

    def test_one_switch_never_puts_the_other_back(self):
        path = bot_memory_journal._dir(self.bot) / "settings.json"
        path.write_text(json.dumps({"room_capture": True, "memory_enabled": False}), encoding="utf-8")
        before = path.read_bytes()
        with refused(path), self.assertRaises(bot_memory_store.NotebookError):
            bot_memory.set_settings(self.bot, room_capture=False)
        self.assertEqual(path.read_bytes(), before)

    def test_a_change_cut_off_half_way_is_still_finished(self):
        bot_memory.ensure_notebook(self.bot)
        bot_memory_store.write_bytes(self.bot, "MEMORY.md", b"before")
        bot_memory._baseline(self.bot)
        half = {"id": "t", "files": [{"path": "MEMORY.md", "before_hash": bot_memory_store.sha256(b"before"),
                                      "after_hash": bot_memory_store.sha256(b"after"), "after_b64": base64.b64encode(b"after").decode()}]}
        bot_memory_journal.write_manifest(self.bot, half)
        with refused(self.state / "txn.json"), self.assertRaises(bot_memory_store.NotebookError):
            bot_memory.ensure_notebook(self.bot)
        self.assertEqual(bot_memory_journal.read_manifest(self.bot), half)
        bot_memory.ensure_notebook(self.bot)
        self.assertEqual(bot_memory_store.read_bytes(self.bot, "MEMORY.md"), b"after")
        self.assertIsNone(bot_memory_journal.read_manifest(self.bot))

    def test_an_edit_from_outside_keeps_its_row_and_its_undo(self):
        bot_memory_store.write_bytes(self.bot, "MEMORY.md", b"before")
        bot_memory._baseline(self.bot)
        bot_memory_store.write_bytes(self.bot, "MEMORY.md", b"edited outside")
        with refused(self.state / "state.json"), self.assertRaises(bot_memory_store.NotebookError):
            bot_memory.begin_turn(self.bot, "t1")
        bot_memory.begin_turn(self.bot, "t1")
        text = (self.state / "journal.ndjson").read_text(encoding="utf-8")
        change = json.loads(text.splitlines()[-1])
        self.assertEqual((change["operation"], change["revertible"]), ("external-edit", True))
        bot_memory.revert(self.bot, change["id"])
        self.assertEqual(bot_memory_store.read_bytes(self.bot, "MEMORY.md"), b"before")

    def test_a_missing_and_a_broken_one_are_as_before(self):
        path = bot_memory_journal._dir(self.bot) / "txn.json"
        self.assertIsNone(bot_memory_journal.read_manifest(self.bot))
        for text in ("{broken", ""):
            path.write_text(text, encoding="utf-8")
            self.assertTrue(bot_memory_journal.read_manifest(self.bot)["broken"])
        path.unlink()
        (self.state / "state.json").write_text("[]", encoding="utf-8")
        self.assertIsNone(bot_memory_journal.read_seen(self.bot))
        self.assertIsNone(bot_memory._read_json(self.state / "none.json"))


    def turn(self, session="s1"):
        return bot_turn_context.prepare({"bot_id": self.bot, "owner": "local", "session_id": session}, "What do you know?",
                                        kind="background").context

    def test_a_held_notebook_is_told_to_the_bot_and_is_not_an_empty_one(self):
        agent_service.remember(self.bot, "Notes", "The person likes tea")
        bot_memory.apply_transaction(self.bot, [{"path": "memory/travel.md", "text": "Trips", "expected_hash": None}],
                                     actor="person", source="test")
        fine = self.turn()
        self.assertIn("likes tea", fine)
        notebook = bot_memory_store.workspace(self.bot)
        for path in (self.state / "txn.json", self.state / "state.json", notebook / "MEMORY.md"):
            if not path.exists():
                path.write_text("{broken", encoding="utf-8")
            with self.subTest(path.name):
                with refused(path):
                    said = self.turn()
                self.assertIn("could not be read just now", said)
                self.assertIn("It is not empty", said)
                self.assertIn("- travel", said, "the topics it can open are still named")
                self.assertNotIn("likes tea", said)
        with refused(notebook / "memory" / "travel.md"):
            said = self.turn()
        self.assertIn("likes tea", said, "one held topic does not cost the rest")
        self.assertIn("- travel", said)
        self.assertEqual(self.turn().count("likes tea"), fine.count("likes tea"))

    def test_a_held_notebook_does_not_start_the_bots_thread_afresh(self):
        agent_service.remember(self.bot, "Notes", "The person likes tea")
        def keys():
            sections = bot_turn_context.build_resources({"bot_id": self.bot, "owner": "local", "session_id": "s1"})[0]
            return set(bot_context_plan.keyed(sections))
        before = keys()
        with refused(bot_memory_store.workspace(self.bot) / "MEMORY.md"):
            self.assertEqual(before - keys(), set(), "a section that is gone would reset the thread")

    def test_a_held_file_is_never_taken_for_a_deleted_one(self):
        agent_service.remember(self.bot, "Notes", "The person likes tea")
        bot_memory.begin_turn(self.bot, "t1")
        rows = len(bot_memory_journal.rows(self.bot, 50))
        with refused(bot_memory_store.workspace(self.bot) / "MEMORY.md"), self.assertRaises(bot_memory_store.NotebookBusy):
            bot_memory.begin_turn(self.bot, "t1")
        bot_memory.begin_turn(self.bot, "t1")
        self.assertEqual(len(bot_memory_journal.rows(self.bot, 50)), rows)

    def test_a_held_topic_is_not_said_to_be_missing(self):
        bot_memory.apply_transaction(self.bot, [{"path": "memory/travel.md", "text": "Trips", "expected_hash": None}],
                                     actor="person", source="test")
        with refused(bot_memory_store.workspace(self.bot) / "memory" / "travel.md"):
            self.assertIn("in use by another program", agent_service.read_topic(self.bot, "travel"))
            self.assertEqual([name for name, _ in agent_service.topic_index(self.bot)], ["travel"])


class SmallLogs(Case):
    """Logs and marks that are read whole and written whole (AR193)."""
    def test_a_refused_log_keeps_its_rows(self):
        call = {"id": "c1"}
        for name, path, write, count in (
                ("voice approvals", voice_approval._log_path(), lambda n: voice_approval.log(call, f"r{n}", "Bash", "offered"),
                 lambda: len(voice_approval.history())),
                ("voice trace", voice_trace._path("local"), lambda n: voice_trace._update("local", "c1", f"r{n}", lambda row: None),
                 lambda: len(voice_trace._load("local")))):
            with self.subTest(name):
                for n in range(6):
                    write(n)
                kept = count()
                self.assertGreaterEqual(kept, 6)
                with refused(path):
                    try:
                        write(7)
                    except OSError:
                        pass
                self.assertGreaterEqual(count(), kept, "one refused read must not cost the others")
        voice_approval.log(call, "r8", "Bash", "approved")
        self.assertEqual([row["request"] for row in voice_approval.history()][-2:], ["r7", "r8"], "the line that waited comes along")

    def test_the_voice_guide_is_not_shown_empty(self):
        voice_natural.save_guide({"words": {"Kairos": "KY-ross"}})
        with refused(voice_natural._guide_path()), self.assertRaises(OSError):
            voice_natural.load_guide(strict=True)
        self.assertEqual(voice_natural.load_guide()["words"], {"Kairos": "KY-ross"})

    def test_the_memory_tidy_does_not_forget_what_it_checked(self):
        bot = agent_service.create("Tidy", role="Tidies")["id"]
        self.addCleanup(agent_service.delete, bot)
        agent_memory_upkeep._save_checked(bot, {"t1": 5})
        with refused(agent_memory_upkeep._checked_path(bot)), self.assertRaises(bot_memory_store.NotebookError):
            agent_memory_upkeep._read_checked(bot)
        self.assertEqual(agent_memory_upkeep._read_checked(bot), {"t1": 5})


class Approvals(Case):
    """Remembered approvals (AR149)."""
    def test_a_refusal_ends_when_the_file_is_free_again(self):
        path = bot_policy.state_file()
        bot_policy._write_state(bot_policy._empty_state())
        bot_policy._state_cache.update(path=None, mtime=None, data=None, corrupt=False)
        with refused(path):
            self.assertTrue(bot_policy.state_corrupt(), "off and nothing is saved while it cannot be read")
            with self.assertRaisesRegex(bot_policy.StateCorrupt, "in use by another program"):
                bot_policy.person_chose("b1", "ask")
        self.assertFalse(bot_policy.state_corrupt(), "without a restart")

    def test_a_broken_file_still_is(self):
        path = Path(bot_policy.state_file())
        bot_policy._write_state(bot_policy._empty_state())
        good = path.read_bytes()
        path.write_text("{broken", encoding="utf-8")
        self.assertTrue(bot_policy.state_corrupt())
        with refused(path, 0):
            self.assertTrue(bot_policy.state_corrupt())
        path.write_bytes(good)
        os.utime(path, ns=(1, 1))
        self.assertFalse(bot_policy.state_corrupt())


if __name__ == "__main__":
    unittest.main(verbosity=1)
