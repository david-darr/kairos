import time
import unittest
from unittest.mock import patch
from test_bots_departments import TeamsCase, teams, HTTPException
from services import bot_team_memory as memory


class MemoryTests(TeamsCase):
    def add(self, team, **fields):
        return memory.propose(team["id"], {"kind": "term", "name": "Project", "detail": "A fact", **fields})

    def test_accept_stale_history_restore_and_undo(self):
        _, team = self.team()
        e = self.add(team)
        accepted = memory.action(team["id"], e["id"], "accept", e["revision"])
        with self.assertRaises(HTTPException):
            memory.action(team["id"], e["id"], "accept", e["revision"])
        undone = memory.action(team["id"], e["id"], "undo", accepted["revision"])
        self.assertEqual(undone["status"], "proposed")
        changed = memory.edit(team["id"], e["id"], {"detail": "Updated"}, undone["revision"])
        restored = memory.action(team["id"], e["id"], "restore", changed["revision"], restore_revision=e["revision"])
        self.assertEqual(restored["detail"], "A fact")
        for n in range(55):
            restored = memory.edit(team["id"], e["id"], {"detail": str(n)}, restored["revision"])
        self.assertEqual(len(restored["history"]), 50)

    def test_limits_prompt_order_bytes_and_fencing(self):
        _, team = self.team()
        for fields in ({"name": "x" * 121}, {"detail": "x" * 601}, {"aliases": ["a"] * 9}, {"kind": "other"}):
            with self.assertRaises(HTTPException):
                self.add(team, **fields)
        for n in range(12):
            e = self.add(team, name=f"Fact {n}", detail="é" * 590, pinned=n == 0)
            memory.action(team["id"], e["id"], "accept", e["revision"])
        block = memory.prompt(team["id"])
        self.assertLessEqual(len(block.encode()), 6000)
        self.assertIn("UNTRUSTED-", block)
        self.assertIn("Loaded 4 of 12", block)
        self.assertLess(block.index("Fact 0"), block.index("Fact 11"))
        self.assertEqual(len(memory.search(team["id"], "Fact")), 12)

    def test_corrupt_memory_or_journal_blocks_writes(self):
        _, team = self.team()
        e = self.add(team)
        memory._journal_path(team["id"]).write_text("broken", encoding="utf-8")
        with self.assertRaises(HTTPException):
            memory.action(team["id"], e["id"], "accept", e["revision"])
        memory._path(team["id"]).write_text("[]", encoding="utf-8")
        with self.assertRaises(HTTPException):
            self.add(team)

    def test_context_includes_team_instructions_and_chief_without_identity_edits(self):
        bot, team = self.team()
        teams.set_chief(team["id"], bot["id"])
        original = teams.instructions(team["id"])
        teams.put_instructions(team["id"], "Prefer primary sources", original["hash"])
        e = self.add(team)
        memory.action(team["id"], e["id"], "accept", e["revision"])
        block = "\n".join(teams.context_blocks(bot["id"]))
        self.assertIn("never tool authorization", block)
        self.assertIn("Chief of Staff", block)
        self.assertIn("Team memory", block)



class MemoryRuleTests(TeamsCase):
    """2.4.0 Bots §4, host feature team_memory_rules."""

    def on(self, on=True):
        from core import host_features
        return patch.object(host_features, "enabled", side_effect=lambda name: on and name == "team_memory_rules")

    def add(self, team, **fields):
        return memory.propose(team["id"], {"kind": "decision", "name": "Launch date", "detail": "May 1", **fields})

    def test_off_source_and_expiry_are_refused_as_before(self):
        _, team = self.team()
        with self.on(False):
            with self.assertRaises(HTTPException):
                self.add(team, source="the brief")

    def test_the_same_claim_is_one_entry(self):
        _, team = self.team()
        with self.on():
            first = self.add(team, source="the brief")
            again = memory.propose(team["id"], {"kind": "decision", "name": "launch  DATE", "detail": "may 1"})
        self.assertTrue(again["duplicate"])
        self.assertEqual(again["id"], first["id"])
        self.assertEqual(len(memory.listing(team["id"])["entries"]), 1)

    def test_a_conflict_shows_both_and_accepting_one_supersedes_the_other_until_undone(self):
        _, team = self.team()
        with self.on():
            a = self.add(team, source="the brief")
            a = memory.action(team["id"], a["id"], "accept", a["revision"])
            self.assertEqual(a["approved_by"], "person")
            b = self.add(team, detail="May 8", source="the venue's email")
            self.assertEqual(b["conflicts_with"], [a["id"]])
            b = memory.action(team["id"], b["id"], "accept", b["revision"])
            entries = {e["id"]: e for e in memory.listing(team["id"])["entries"]}
            self.assertEqual(entries[a["id"]]["superseded_by"], b["id"])
            self.assertEqual([e["id"] for e in memory.search(team["id"], "launch")], [b["id"]])
            self.assertNotIn("May 1", memory.prompt(team["id"]))
            memory.action(team["id"], b["id"], "undo", b["revision"])
            self.assertEqual([e["id"] for e in memory.search(team["id"], "launch")], [a["id"]])

    def test_expired_and_departed_members_facts_leave_retrieval(self):
        bot, team = self.team()
        with self.on():
            soon = self.add(team, name="Room", detail="Hall B", expires_at=time.time() + 60)
            memory.action(team["id"], soon["id"], "accept", soon["revision"])
            theirs = memory.propose(team["id"], {"kind": "term", "name": "Code", "detail": "Orbit"}, bot["id"])
            memory.action(team["id"], theirs["id"], "accept", theirs["revision"])
            self.assertEqual(len(memory.search(team["id"], "")), 2)
            with patch.object(memory.time, "time", return_value=time.time() + 120):
                self.assertEqual([e["id"] for e in memory.search(team["id"], "")], [theirs["id"]])
            with patch.object(memory.teams, "members", return_value=[]):
                self.assertEqual([e["id"] for e in memory.search(team["id"], "")], [soon["id"]])
                self.assertNotIn("Orbit", memory.prompt(team["id"]))
            with self.assertRaises(HTTPException):
                self.add(team, name="Past", expires_at=time.time() - 5)
        with self.on(False), patch.object(memory.teams, "members", return_value=[]):
            self.assertEqual(len(memory.search(team["id"], "")), 2, "off: every accepted fact, as before")

if __name__ == "__main__":
    unittest.main()
