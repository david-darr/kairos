"""A bot's own skill, shared by the bot's level (host feature skill_sharing_by_level; services/bot_skill_shares.py).

Full shares at once, lower levels ask in the Inbox, outside text waits even at Full, undo sticks for that version, a bot
whose Learning is Private or Off (or whose sharing is off) is never offered, and with the feature off nothing changes.
Offline: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_skill_shares.py
"""
import asyncio
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="skill-shares-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import bot_attention_store as store, bot_policy, host_features, permissions, tool_registry  # noqa: E402
from core.middleware import require_admin, require_user  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from routes import bot_attention_routes, bot_skills_routes, know_how_routes  # noqa: E402
from services import bot_attention, bot_skill_learning as learning, bot_skill_library as library  # noqa: E402
from services import bot_skill_origin as origin, bot_skill_review as review, bot_skill_shares as shares  # noqa: E402
from services import bot_skill_sharing as sharing, bot_skills, know_how  # noqa: E402
from services.agent_service import agent_service  # noqa: E402
from services.bot_skills import SkillError  # noqa: E402
from feature_isolation import start_off  # noqa: E402

start_off(*"know_how know_how_lookup know_how_profile know_how_calls know_how_learner "
           "learning_offer skill_sharing_by_level side_jobs_any_model".split())   # each is switched on where it is tested

ON = {"know_how": True, "know_how_learner": True, "skill_sharing_by_level": True, "learning_offer": True, "bots_briefing": True}
USER = {"name": "alex"}
app = FastAPI()
for part in (bot_attention_routes, bot_skills_routes, know_how_routes):
    app.include_router(part.router)
app.dependency_overrides[require_admin] = app.dependency_overrides[require_user] = lambda: USER["name"]
web = TestClient(app)
tool_registry.register_skill_tools()


def md(name, body="Do it."):
    return f"---\nname: {name}\ndescription: Does {name}\n---\n\n# When to use\n\nFor posts.\n\n# Procedure\n\n1. {body}\n2. Check it\n\n# Pitfalls\n\nLong lines.\n"


class Case(unittest.TestCase):
    flags = ON

    def setUp(self):
        USER["name"] = "alex"
        for folder in ("bot-skills-library", "bot-skill-state", "bot-workspaces"):
            for found in Path(_DATA.name).rglob(folder):
                shutil.rmtree(found, ignore_errors=True)
        for patcher in (patch.dict(agent_service._agents, {}, clear=True), patch.object(agent_service, "_inbox", []),
                        patch.object(host_features, "_overrides", side_effect=lambda: dict(self.flags)),
                        patch("services.bot_attention.legacy_owner", return_value="alex")):
            patcher.start()
            self.addCleanup(patcher.stop)
        with store.database() as db:
            for table in ("receipts", "notifications", "inbox_state", "observations", "inbox_outcomes", "inbox_later"):
                db.execute(f"DELETE FROM {table}")
        self.pia, self.nora, self.rex = (agent_service.create(n)["id"] for n in ("Pia", "Nora", "Rex"))

    def level(self, mode, bot=None):
        policy = bot_policy.effective_policy(bot or self.pia)
        patcher = patch.object(bot_policy, "effective_policy", side_effect=lambda b, t=None, p=None: type(policy)(
            **{**policy.__dict__, "bot_id": b, "mode": mode}))
        patcher.start()
        self.addCleanup(patcher.stop)

    def skill(self, name="caption-writer", body="Do it.", outside=origin.CLEAN, bot=None):
        bot = bot or self.pia
        old = bot_skills.manifest(bot)["skills"].get(name)
        return bot_skills.install(bot, name, md(name, body), expected_revision=old["storage_revision"] if old else "absent",
                                  reviewed=True, source="learned:learned", outside=outside)

    def offer(self, name="caption-writer", **kw):
        return shares.offer(self.pia, name, actor=kw.pop("actor", "model"), **kw)

    def has(self, bot, name="caption-writer"):
        return any(s["name"] == name for s in bot_skills.resolve(bot))

    def rows(self, bucket=None):
        found = [r for r in web.get("/api/bot-attention/inbox").json()["rows"] if r["kind"] == "skill"]
        return [r for r in found if bucket in (None, r["bucket"])]

    def respond(self, row, action):
        return web.post(f"/api/bot-attention/inbox/{row['id']}/respond", json={"action": action, "expected_revision": row["revision"]})

    def lines(self, bot=None):
        return [e for e in web.get(f"/api/bot-attention/bots/{bot or self.pia}/activity").json()["entries"] if e.get("kind") == "skill-share"]


class Full(Case):
    def setUp(self):
        super().setUp()
        self.level("full")

    def test_it_just_happens_with_one_activity_line_and_no_question(self):
        self.skill()
        self.assertEqual(self.offer()["status"], "published")
        self.assertTrue(self.has(self.nora) and self.has(self.rex))
        self.assertTrue(self.has(agent_service.create("Later bot")["id"]), "every new bot has it too")
        self.assertEqual(self.rows(), [])
        self.assertEqual(web.get("/api/bot-attention/notifications").json()["rows"], [])
        line, = self.lines()
        self.assertEqual((line["data"]["label"], line["data"]["detail"]), ("Shared /caption-writer with every bot", "Skill · Pia’s own idea"))
        self.assertEqual((line["share"]["state"], line["share"]["undo"]), ("shared", True))
        self.assertEqual(self.lines(self.nora), [], "the line is the sharing bot's")

    def test_sharing_the_same_version_twice_is_one_line(self):
        self.skill()
        self.offer()
        self.assertEqual(self.offer()["status"], "already")
        self.assertEqual(len(self.lines()), 1)

    def test_undo_takes_it_back_and_that_version_is_not_shared_again(self):
        self.skill()
        self.offer()
        out = web.post(f"/api/bots/{self.pia}/skill-shares/caption-writer/stop").json()
        self.assertEqual((out["state"], out["who"], out["wont_share_again"]), ("stopped", [], True))
        self.assertFalse(self.has(self.nora))
        self.assertTrue(self.has(self.pia))
        self.assertEqual(self.lines()[0]["share"]["state"], "undone")
        with self.assertRaises(SkillError):
            self.offer()
        self.assertEqual(self.rows(), [], "nor is the person asked about it")
        self.assertEqual(web.post(f"/api/bots/{self.pia}/skill-shares/caption-writer/stop").status_code, 200, "twice is harmless")
        self.skill(body="A better way.")
        self.assertEqual(self.offer()["status"], "published", "a new version is a new decision")

    def test_every_version_that_was_shared_stays_stopped(self):
        self.skill(body="One.")
        self.offer()
        self.skill(body="Two.")
        self.offer()
        shares.stop(self.pia, "caption-writer")
        self.skill(body="One.")
        with self.assertRaises(SkillError):
            self.offer()

    def test_the_person_can_share_a_stopped_version_again(self):
        self.skill()
        self.offer()
        shares.stop(self.pia, "caption-writer")
        out = web.post(f"/api/bots/{self.pia}/skill-shares/caption-writer/share", json={"sha256": "0" * 64})
        self.assertEqual(out.status_code, 409, "only the text they were shown")
        out = web.post(f"/api/bots/{self.pia}/skill-shares/caption-writer/share").json()
        self.assertEqual((out["state"], out["shared_by"], out["wont_share_again"]), ("shared", "person", False))
        self.assertTrue(self.has(self.nora))
        self.assertEqual(self.lines()[0]["share"]["state"], "shared")

    def test_undo_works_after_the_line_has_gone(self):
        self.skill()
        self.offer()
        data = shares._read()
        data["events"][0]["at"] -= 31 * 86400
        shares._save(data)
        self.assertEqual(self.lines(), [])
        self.assertEqual(shares.stop(self.pia, "caption-writer")["state"], "stopped")

    def test_a_bots_own_skill_of_the_same_name_is_kept(self):
        self.skill(bot=self.rex, body="Rex's way.")
        self.skill()
        self.offer()
        mine = next(s for s in bot_skills.resolve(self.rex) if s["name"] == "caption-writer")
        self.assertIn("Rex's way.", mine["skill_md"])
        card = shares.card(self.pia, "caption-writer")
        self.assertEqual(([b["name"] for b in card["who"]], [b["name"] for b in card["own"]]), (["Nora"], ["Rex"]))

    def test_a_new_version_reaches_every_bot_and_the_old_one_can_come_back(self):
        self.skill(body="First way.")
        self.offer()
        self.assertFalse(shares.card(self.pia, "caption-writer")["can_use_old"])
        self.skill(body="Second way.")
        self.offer()
        self.assertEqual(self.lines()[0]["data"]["label"], "Shared a new version of /caption-writer with every bot")
        self.assertEqual([e["share"]["undo"] for e in self.lines()], [True, False], "only the newest line can be undone")
        card = shares.card(self.pia, "caption-writer")
        self.assertTrue(card["can_use_old"] and card["updated_at"])
        out = web.post(f"/api/bots/{self.pia}/skill-shares/caption-writer/old").json()
        self.assertIn("First way.", out["skill_md"])
        self.assertFalse(out["can_use_old"])
        self.assertIn("First way.", next(s for s in bot_skills.resolve(self.nora))["skill_md"])
        self.assertIn("Second way.", next(s for s in bot_skills.resolve(self.pia))["skill_md"], "its writer keeps the newer one")
        with self.assertRaises(SkillError):
            self.offer()

    def test_no_old_version_is_offered_when_its_text_is_gone(self):
        self.skill(body="First way.")
        self.offer()
        first = shares._read()["skills"]["caption-writer"]["versions"][0]["revision"]
        self.skill(body="Second way.")
        self.offer()
        library._archive_path("caption-writer", first).unlink()
        self.assertFalse(shares.card(self.pia, "caption-writer")["can_use_old"])
        self.assertEqual(web.post(f"/api/bots/{self.pia}/skill-shares/caption-writer/old").status_code, 409)

    def test_outside_text_waits_even_at_full_and_says_why(self):
        self.skill(outside={"known": True, "sources": ["web content"]})
        self.assertEqual(self.offer()["status"], "pending")
        self.assertFalse(self.has(self.nora))
        row, = self.rows("needs-you")
        self.assertEqual(row["snippet"], "Pia read a web page while writing this skill.")
        self.assertTrue(row["skill"]["outside"])
        self.assertEqual(self.lines(), [])

    def test_not_knowing_counts_as_outside(self):
        for number, fact in enumerate((None, {"known": False, "sources": []}, {}, "clean", {"known": "yes", "sources": []})):
            with self.subTest(fact=fact):
                name = f"skill-{number}"
                self.skill(name, outside=fact)
                self.assertEqual(self.offer(name)["status"], "pending")
                self.assertIn("can’t tell", next(r for r in self.rows() if r["skill"]["name"] == name)["snippet"])

    def test_the_persons_own_setting_still_asks(self):
        sharing.set_mode(self.pia, "ask")
        self.skill()
        self.assertEqual(self.offer()["status"], "pending")

    def test_another_skill_of_that_name_in_the_library_is_never_replaced(self):
        library.publish("caption-writer", md("caption-writer", "The person's."), reviewed=True)
        self.skill()
        with self.assertRaises(SkillError):
            self.offer()
        self.assertIn("The person's.", library.get("caption-writer")["skill_md"])

    def test_turning_it_off_in_the_library_counts_as_stop(self):
        self.skill()
        self.offer()
        library.update("caption-writer", expected_revision=library.get("caption-writer")["storage_revision"], every_bot=False)
        with self.assertRaises(SkillError):
            self.offer()
        self.assertEqual(self.lines()[0]["share"]["state"], "undone")

    def test_a_copy_given_by_hand_goes_back_to_what_it_was(self):
        self.skill(body="First way.")
        sharing.share(self.pia, "caption-writer", audience="library", actor="person")
        library.assign_to([self.nora], "caption-writer")
        self.skill(body="Second way.")
        self.offer()
        out = shares.stop(self.pia, "caption-writer")
        self.assertEqual([b["name"] for b in out["who"]], ["Nora"])
        self.assertIn("First way.", next(s for s in bot_skills.resolve(self.nora))["skill_md"])
        self.assertFalse(self.has(self.rex))

    def test_a_failed_record_never_leaves_it_shared(self):
        self.skill()
        with patch.object(shares, "_save", side_effect=OSError("disk full")), self.assertRaises(OSError):
            self.offer()
        self.assertFalse(self.has(self.nora))


class Lower(Case):
    def test_every_lower_level_leaves_one_quiet_inbox_line(self):
        for mode in ("ask", "edits", "auto", "custom"):
            with self.subTest(mode=mode):
                self.level(mode)
                name = f"skill-{mode}"
                self.skill(name)
                self.assertEqual(self.offer(name)["status"], "pending")
                self.offer(name)
                row, = [r for r in self.rows("needs-you") if r["skill"]["name"] == name]
                self.assertEqual((row["subject"], row["snippet"], row["actions"]),
                                 (f"Share /{name} with every bot?", f"Does {name}", ["read", "deny", "share"]))
                self.assertNotIn("sessionId", row["target"])
                self.assertFalse(self.has(self.nora, name))
        self.assertEqual(web.get("/api/bot-attention/notifications").json()["rows"], [], "no push and no notification")
        self.assertEqual(web.get("/api/bot-attention/inbox").json()["count"], 4, "it counts in the Inbox number")

    def test_an_old_auto_setting_does_not_widen_a_lower_level(self):
        self.level("ask")
        sharing.set_mode(self.pia, "auto")
        self.skill()
        self.assertEqual(self.offer()["status"], "pending")

    def test_never_offered_when_private_off_or_sharing_is_off(self):
        self.skill()
        for mode in ("ask", "full"):
            self.level(mode)
            for learning_mode in ("private", "off"):
                know_how.set_bot_mode("alex", self.pia, learning_mode)
                with self.assertRaises(SkillError):
                    self.offer()
            know_how.set_bot_mode("alex", self.pia, "shared")
            sharing.set_mode(self.pia, "off")
            with self.assertRaises(SkillError):
                self.offer()
            bot_skills.state_path(self.pia, "sharing.json").unlink()
        self.assertEqual(self.rows(), [])
        self.assertFalse(self.has(self.nora))

    def test_a_waiting_line_goes_when_the_bot_is_made_private(self):
        self.level("ask")
        self.skill()
        self.offer()
        know_how.set_bot_mode("alex", self.pia, "private")
        self.assertEqual(self.rows(), [])
        self.assertEqual(web.get(f"/api/bots/{self.pia}/skills").json()["pending_shares"], [])
        know_how.set_bot_mode("alex", self.pia, "shared")
        self.assertEqual(len(self.rows()), 1)


class Answers(Case):
    def setUp(self):
        super().setUp()
        self.level("ask")
        self.skill()
        self.offer()
        self.row, = self.rows()

    def test_share_then_undo(self):
        done = self.respond(self.row, "share").json()
        self.assertEqual((done["row"]["bucket"], done["row"]["skill"]["state"], done["row"]["outcome_label"]), ("done", "shared", "Shared"))
        self.assertEqual(done["row"]["snippet"], "Nora, Rex and every new bot have it")
        self.assertTrue(self.has(self.nora))
        self.assertEqual(self.lines(), [], "the person did this, not the bot")
        back = self.respond(done["row"], "undo").json()
        self.assertEqual(back["row"]["skill"]["state"], "not-shared")
        self.assertFalse(self.has(self.nora))

    def test_dont_share_is_final_for_this_version_and_can_be_undone(self):
        done = self.respond(self.row, "deny").json()["row"]
        self.assertEqual((done["skill"]["state"], done["snippet"]), ("not-shared", "Pia won’t ask again about this version"))
        with self.assertRaises(SkillError):
            self.offer()
        again = self.respond(done, "undo").json()["row"]
        self.assertEqual((again["bucket"], again["actions"]), ("needs-you", ["read", "deny", "share"]))
        self.respond(again, "deny")
        self.skill(body="Better.")
        self.assertEqual(self.offer()["status"], "pending", "a new version may be asked about")

    def test_changed_since_must_be_read_again(self):
        self.skill(body="Better.")
        self.assertEqual(self.respond(self.row, "share").status_code, 409)
        self.offer()
        row, = self.rows("needs-you")
        self.assertEqual((row["skill"]["state"], row["actions"]), ("changed", ["read", "deny"]))
        self.assertTrue(row["skill"]["changed_at"])
        read = self.respond(row, "read").json()
        self.assertIn("Better.", read["card"]["skill_md"])
        self.assertEqual(read["row"]["actions"], ["read", "deny", "share"])
        self.assertEqual(self.respond(read["row"], "share").json()["row"]["skill"]["state"], "shared")
        self.assertIn("Better.", library.get("caption-writer")["skill_md"])

    def test_a_skill_that_is_gone_can_only_be_dismissed(self):
        bot_skills.retire(self.pia, "caption-writer", expected_revision=bot_skills.inspect(self.pia, "caption-writer")["storage_revision"])
        row, = self.rows()
        self.assertEqual((row["snippet"], row["actions"]), ("Pia no longer has this skill", ["dismiss"]))
        self.assertEqual(self.respond(row, "dismiss").json()["row"]["bucket"], "done")

    def test_a_failed_share_changes_nothing_and_can_be_tried_again(self):
        with patch.object(sharing, "_publish", side_effect=SkillError("no", 409)):
            self.assertEqual(self.respond(self.row, "share").status_code, 409)
        row, = self.rows("needs-you")
        self.assertEqual(row["revision"], self.row["revision"])
        self.assertFalse(self.has(self.nora))
        self.assertEqual(self.respond(row, "share").status_code, 200)

    def test_an_answer_on_the_phone_says_so_and_cannot_be_given_twice(self):
        with patch("core.middleware.phone_device", return_value={"kind": "phone", "id": "x"}):
            done = self.respond(self.row, "share").json()["row"]
        self.assertEqual(done["skill"]["answered_on"], "phone")
        self.assertTrue(done["skill"]["answered_at"])
        self.assertEqual(self.respond(self.row, "deny").status_code, 409)

    def test_sharing_it_from_its_skills_page_settles_the_line(self):
        out = web.post(f"/api/bots/{self.pia}/skills/caption-writer/share", json={"audience": "every"}).json()
        self.assertEqual(out["reaches"], "every_bot")
        self.assertEqual([r["bucket"] for r in self.rows()], ["done"])

    def test_someone_elses_inbox_never_shows_it(self):
        agent_service._agents[self.pia]["owner_user"] = "alex"
        USER["name"] = "sam"
        self.assertEqual(self.rows(), [])
        self.assertEqual(self.respond(self.row, "share").status_code, 404)
        self.assertEqual(web.get(f"/api/bots/{self.pia}/skill-shares/caption-writer").status_code, 404)

    def test_the_card_holds_the_whole_skill(self):
        card = web.get(f"/api/bots/{self.pia}/skill-shares/caption-writer").json()
        self.assertEqual([p["title"] for p in card["sections"]], ["When to use it", "Steps", "Watch out for"])
        self.assertEqual(card["sections"][1]["steps"], ["Do it.", "Check it"])


class Sections(unittest.TestCase):
    def test_no_line_is_ever_left_out(self):
        text = "---\nname: x\ndescription: d\n---\nHello first\n# Steps\n1. a\n   more of a\n2. b\n\n```\n# not a heading\n```\n## Odd ##\n- x\n# Empty\n"
        parts = shares.sections(text, {"references/more.md": "Extra."})
        seen = json.dumps(parts, ensure_ascii=False)
        for words in ("Hello first", "more of a", "# not a heading", "- x", "Empty", "Extra.", "Odd"):
            self.assertIn(words, seen)
        self.assertNotIn("description: d", seen)


class Facts(Case):
    """The outside-text fact comes from the turn, never from the model."""

    def stage(self, taint, name="learned-one", **extra):
        ctx = tool_registry.ToolContext(agent_id=self.pia, turn_taint=taint)
        handler = tool_registry._REGISTRY["skill_stage"].handler
        asyncio.run(handler({"skill_name": name, "skill_md": md(name), **extra}, ctx))
        return next(c for c in learning.list_cards(self.pia) if c["name"] == name)

    def test_the_tool_keeps_the_turns_own_record(self):
        dirty = TurnTaint()
        dirty.mark("email content")
        for name, taint, want in (("one", TurnTaint(), origin.CLEAN), ("two", dirty, {"known": True, "sources": ["email content"]}),
                                  ("three", None, origin.UNKNOWN), ("four", TurnTaint(partial=True), origin.UNKNOWN)):
            with self.subTest(name=name):
                self.assertEqual(self.stage(taint, name)["outside"], want)

    def test_a_models_argument_is_ignored(self):
        dirty = TurnTaint()
        dirty.mark("web content")
        card = self.stage(dirty, outside={"known": True, "sources": []}, tainted=False)
        self.assertFalse(origin.clean(card["outside"]))

    def test_the_same_text_from_a_clean_turn_does_not_wash_it(self):
        dirty = TurnTaint()
        dirty.mark("web content")
        self.stage(dirty)
        self.assertFalse(origin.clean(self.stage(TurnTaint())["outside"]))

    def test_it_stays_with_the_installed_version_and_the_request(self):
        self.level("full")
        dirty = TurnTaint()
        dirty.mark("web content")
        card = self.stage(dirty)
        out = web.post(f"/api/bots/{self.pia}/skill-requests/{card['id']}/apply", json={"reviewed_sha256": card["bundle_sha256"]})
        self.assertEqual(out.status_code, 200)
        self.assertEqual(bot_skills.inspect(self.pia, "learned-one")["outside"]["sources"], ["web content"])
        self.assertEqual(sharing.pending_shares(self.pia)[0]["outside"]["sources"], ["web content"])
        self.assertFalse(self.has(self.nora, "learned-one"))

    def test_reading_its_own_reviewed_skills_is_not_outside_but_a_washed_one_is(self):
        self.skill("first")
        self.assertTrue(origin.clean(origin.of_sources(self.pia, ["bot skills", "bot skill first"])))
        card = learning.stage(self.pia, "second", md("second"), actor="reviewer", outside={"known": True, "sources": ["web content"]})
        learning.apply(self.pia, card["id"], reviewed_sha256=card["bundle_sha256"], auto=True)
        self.assertTrue(origin.clean(origin.of_sources(self.pia, ["bot skill first"])))
        self.assertFalse(origin.clean(origin.of_sources(self.pia, ["bot skill second"])))
        self.assertFalse(origin.clean(origin.of_sources(self.pia, ["bot skills"])))

    def review(self, messages):
        name = "reviewed-one"
        answer = json.dumps({"proposals": [{"name": name, "gist": "g", "skill_md": md(name)}]})
        review.observe_tool_step(self.pia, "thread-1", 12)
        return review.run_review(self.pia, "thread-1", runner=lambda _p: answer, transcript="t", outside=origin.of_messages(self.pia, messages))

    def test_the_reviewer_answers_for_every_turn_it_was_shown(self):
        self.level("full")
        session = {"agent_id": self.pia}
        origin.note_turn(session, "r1", SimpleNamespace(turn_taint=TurnTaint()))
        dirty = TurnTaint()
        dirty.mark("web content")
        origin.note_turn(session, "r2", SimpleNamespace(turn_taint=dirty))
        origin.note_turn(session, "r3", SimpleNamespace())
        said = lambda *runs: [{"role": "assistant", "run_id": r} for r in runs]  # noqa: E731
        self.assertTrue(origin.clean(origin.of_messages(self.pia, said("r1"))))
        for runs in (("r1", "r2"), ("r1", "r3"), ("r1", "unknown"), ()):
            self.assertFalse(origin.clean(origin.of_messages(self.pia, said(*runs))), runs)
        self.review(said("r1", "r2"))
        self.assertFalse(self.has(self.nora, "reviewed-one"))
        self.assertEqual(len(self.rows("needs-you")), 1)

    def test_a_clean_review_at_full_shares_by_itself(self):
        self.level("full")
        origin.note_turn({"agent_id": self.pia}, "r1", SimpleNamespace(turn_taint=TurnTaint()))
        self.assertEqual(len(self.review([{"role": "user"}, {"role": "assistant", "run_id": "r1"}])["applied"]), 1)
        self.assertTrue(self.has(self.nora, "reviewed-one"))


class Gate(Case):
    def gate(self, tainted=False):
        taint = TurnTaint()
        if tainted:
            taint.mark("web content")
        return asyncio.run(asyncio.wait_for(permissions.gate_bot_call(
            tool_registry.ToolContext(agent_id=self.pia, turn_taint=taint), "skill_share", {"name": "caption-writer"}), 20))

    def test_the_tool_passes_the_gate_without_a_card_at_every_level(self):
        for mode in ("ask", "edits", "auto", "custom", "full"):
            self.level(mode)
            for tainted in (False, True):
                self.assertEqual(self.gate(tainted).behavior, "allow", (mode, tainted))

    def test_what_the_gate_refuses_is_not_shared(self):
        self.level("full")
        self.skill()
        with patch.object(permissions, "ceiling_denial", return_value=permissions.Decision("deny", "no")), self.assertRaises(SkillError):
            self.offer(actor="reviewer")
        with patch.object(bot_policy, "team_of", return_value={"name": "A", "paused": True}):
            self.assertEqual(self.gate().behavior, "deny")
            with self.assertRaises(SkillError):
                self.offer(actor="reviewer")
        self.assertFalse(self.has(self.nora))

    def test_the_tool_itself(self):
        self.level("full")
        self.skill()
        handler = tool_registry._REGISTRY["skill_share"].handler
        ctx = tool_registry.ToolContext(agent_id=self.pia, turn_taint=TurnTaint())
        self.assertIn("Shared with every bot", asyncio.run(handler({"name": "caption-writer"}, ctx)))
        self.assertTrue(self.has(self.nora))


class Off(Case):
    flags = {"know_how": True, "know_how_learner": True, "bots_briefing": True}

    def test_a_bots_request_waits_as_before(self):
        self.level("full")
        self.skill(outside=None)
        handler = tool_registry._REGISTRY["skill_share"].handler
        said = asyncio.run(handler({"name": "caption-writer"}, tool_registry.ToolContext(agent_id=self.pia, turn_taint=TurnTaint())))
        self.assertEqual(said, "Sent to the person to approve before it is shared.")
        self.assertEqual((self.rows(), self.lines()), ([], []))
        self.assertEqual(bot_policy.classify("skill_share", {"name": "x"}).kind, bot_policy.OUTBOUND)
        listed = web.get(f"/api/bots/{self.pia}/skills").json()
        self.assertNotIn("shares", listed)
        self.assertEqual((len(listed["pending_shares"]), listed["settings"]["sharing"]), (1, "ask"))

    def test_nothing_new_is_stored_or_served(self):
        self.level("full")
        ctx = tool_registry.ToolContext(agent_id=self.pia, turn_taint=TurnTaint())
        asyncio.run(tool_registry._REGISTRY["skill_stage"].handler({"skill_name": "one", "skill_md": md("one")}, ctx))
        card, = learning.list_cards(self.pia)
        self.assertNotIn("outside", card)
        web.post(f"/api/bots/{self.pia}/skill-requests/{card['id']}/apply", json={"reviewed_sha256": card["bundle_sha256"]})
        self.assertNotIn("outside", bot_skills.inspect(self.pia, "one"))
        self.assertFalse(self.has(self.nora, "one"))
        origin.note_turn({"agent_id": self.pia}, "r1", SimpleNamespace(turn_taint=TurnTaint()))
        self.assertFalse(bot_skills.state_path(self.pia, "turn-origins.json").exists())
        self.assertFalse(shares._path().exists())
        for path in ("skill-shares", "skill-shares/one"):
            self.assertEqual(web.get(f"/api/bots/{self.pia}/{path}").status_code, 404)
        self.assertEqual(web.get("/api/know-how/offer").status_code, 404)
        self.assertEqual(web.post("/api/know-how/offer", json={"answer": "yes"}).status_code, 404)


class Offer(Case):
    def setUp(self):
        super().setUp()
        with know_how._db() as conn:
            conn.execute("DELETE FROM meta WHERE key != 'version'")

    def get(self):
        return web.get("/api/know-how/offer").json()

    def test_either_answer_ends_it_for_this_account_only(self):
        for user, said, on in (("alex", "yes", True), ("sam", "no", False)):
            USER["name"] = user
            self.assertEqual((self.get()["answered"], self.get()["on"]), (False, False), "learning stays off until they say yes")
            out = web.post("/api/know-how/offer", json={"answer": said}).json()
            self.assertEqual((out["answered"], out["answer"], out["on"], out["first"]), (True, said, on, True))
            self.assertEqual(know_how.learns(user), on)

    def test_the_first_answer_stands(self):
        web.post("/api/know-how/offer", json={"answer": "no"})
        out = web.post("/api/know-how/offer", json={"answer": "yes"}).json()
        self.assertEqual((out["first"], out["answer"], out["on"]), (False, "no", False))
        self.assertEqual(web.post("/api/know-how/offer", json={"answer": "what"}).status_code, 400)

    def test_someone_who_used_the_settings_switch_has_answered(self):
        web.put("/api/know-how/status", json={"on": True})
        web.put("/api/know-how/status", json={"on": False})
        self.assertTrue(self.get()["answered"])
        web.post("/api/know-how/offer", json={"answer": "yes"})
        self.assertFalse(know_how.on("alex"))

    def test_it_says_when_work_has_finished_and_whether_a_model_can_do_it(self):
        with patch("core.session_manager_store.find_runs", return_value=[]):
            self.assertFalse(self.get()["worked"])
        with patch("core.session_manager_store.find_runs", return_value=[{"id": "r"}]), \
                patch("services.know_how_learner.readiness", return_value="connect"):
            self.assertEqual((self.get()["worked"], self.get()["learner"]), (True, "connect"))

    def test_the_offer_and_the_page_say_when_learning_costs_money(self):
        for kinds, choice, paid in ((["api"], None, True), (["claude_cli", "api"], None, False), (["claude_cli", "api"], "e1", True), (["local"], None, False)):
            every = {f"e{n}": {"id": f"e{n}", "kind": kind, "model": "m"} for n, kind in enumerate(kinds)}
            self.flags = {**ON, "side_jobs_any_model": True}
            with patch("core.model_endpoints.list_endpoints", return_value=list(every.values())), patch("core.model_endpoints.get_endpoint", side_effect=every.get), \
                    patch("core.settings.get_setting", side_effect=lambda name, *a: choice if name == "helper_endpoint_id" else None):
                status = web.get("/api/know-how/status").json()
                self.assertEqual((self.get()["paid_key"], status["paid_key"], status["learner"]), (paid, paid, "ready"), kinds)
                self.assertEqual(status["daily_limit"], 20)
                self.assertEqual(status["ask_key"], paid and not choice, kinds)

    def test_a_yes_covers_the_key_only_when_its_price_was_shown(self):
        every = {"e0": {"id": "e0", "kind": "api", "model": "m"}}
        self.flags = {**ON, "side_jobs_any_model": True}
        with patch("core.model_endpoints.list_endpoints", return_value=list(every.values())), patch("core.model_endpoints.get_endpoint", side_effect=every.get), \
                patch("core.settings.get_setting", return_value=None):
            web.post("/api/know-how/offer", json={"answer": "yes"})
            asks = lambda: web.get("/api/know-how/status").json()["ask_key"]
            self.assertTrue(asks())
            self.assertFalse(web.put("/api/know-how/status", json={"use_key": True}).json()["ask_key"])
            web.put("/api/know-how/status", json={"on": True})
            self.assertTrue(asks())
            web.put("/api/know-how/status", json={"on": True, "use_key": True})
            self.assertFalse(asks())

    def test_nothing_is_offered_that_cannot_happen(self):
        self.flags = {**ON, "know_how_learner": False}
        self.assertEqual(web.get("/api/know-how/offer").status_code, 404)


if __name__ == "__main__":
    unittest.main()
