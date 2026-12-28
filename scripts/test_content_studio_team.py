"""Content Studio Team package template (services/studio_team_package.py) against real stores and isolated data."""
import asyncio
import json
import os
from pathlib import Path
import shutil
import sys
import unittest
from unittest.mock import patch

from test_data_support import TestDataDirectory
ENV = TestDataDirectory("kairos-studio-team-")
os.environ["JARVIS_DATA_DIR"] = ENV.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(ENV.name) / "vault")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core import accounts, bot_rooms_store
from core import tool_registry
from core.tool_registry import ToolContext
from services.content_studio import StudioError, delivery, pipeline, policy, report, review, studio, team as studio_roles, close_all
from services import bot_package as pkg, bot_departments, bot_rooms, bot_usage, studio_team_package as team
from services.agent_service import agent_service
from services.task_service import task_service
import atexit

# Registered after the data folder's own cleanup, so it runs first: open SQLite files block deleting it on Windows.
atexit.register(lambda: (close_all(), bot_rooms_store.close()))

ROOT = Path(__file__).resolve().parents[1]
NAMES = ["Producer", "Researcher", "Evaluator", "Script Writer", "Editor", "Publisher", "Executor"]
RULE_PHRASES = ("Never create an account", "archived from the rotation with its history kept", "Never delete",
                "waits for the person's OK", "AI-generated where the platform requires it (YouTube, TikTok)",
                "never like, comment on, follow", "keeps its source and its date", "pause that channel at once")


def clean():
    owner = None
    for bot in agent_service.list_agents():
        owner = bot_departments.owner(bot)
        break
    for room in bot_rooms.list_rooms(owner, include_archived=True) if owner is not None else []:
        bot_rooms.delete(owner, room["id"])
    for t in bot_departments.list(owner) if owner is not None else []:
        bot_departments.delete(t["id"], owner)
    for task in list(task_service.list_tasks()):
        task_service.delete_task(task["id"])
    for ident in list(agent_service._agents):
        agent_service.delete(ident)


class StudioTeamTests(unittest.TestCase):
    def setUp(self):
        clean()
        self.value = team.build()

    def tearDown(self):
        clean()
        bot_usage.update_settings(budget={"monthly_usd": None, "warn_percent": 80})

    def install(self):
        # A chief needs a model with tools; a fresh account has none, so give the lead one for the check.
        with patch.object(agent_service, "chat_endpoint", return_value={"id": "x"}, create=True):
            token = pkg.inspect(pkg.canonical(self.value))["token"]
            return pkg.import_(token)

    def bots(self):
        return {a["name"]: a for a in agent_service.list_agents()}

    def test_template_parses_and_is_shipped_in_the_templates_file(self):
        pkg.normalize(self.value)
        self.assertEqual([b["name"] for b in self.value["bots"]], NAMES)
        for path in ("static/data/bots-teams.json", "docs/demo/static/data/bots-teams.json"):
            rows = json.loads((ROOT / path).read_text(encoding="utf-8"))
            row = next(r for r in rows if r["id"] == team.TEAM_ID)
            self.assertEqual(row, team.template_entry(), f"{path} is stale: regenerate it from services/studio_team_package.py")
            pkg.normalize(row["package"])

    def test_the_editor_casts_role_figures_never_flat_people(self):
        # Locked 2026-12-08: people and robots are role figures; flat people are retired, so no bot is offered the form.
        self.assertIn("Form role draws people and robots as role figures", team.CHARACTERS_EDITOR)
        self.assertIn("Flat people (form flat) are retired", team.CHARACTERS_EDITOR)
        self.assertNotIn("Form flat draws", json.dumps(self.value))
        self.assertNotIn("Form flat draws", (ROOT / "static/data/bots-teams.json").read_text(encoding="utf-8"))

    def test_import_makes_seven_bots_team_room_routines_cap_and_ask(self):
        result = self.install()
        self.assertEqual(sorted(r["name"] for r in result["created"]), sorted(NAMES))
        bots = self.bots()
        self.assertEqual(set(bots), set(NAMES))
        for name, bot in bots.items():
            self.assertEqual(bot["approval_mode"], "ask", name)
        owner = bot_departments.owner(bots["Producer"])
        teams = bot_departments.list(owner)
        self.assertEqual([t["name"] for t in teams], ["Content Studio"])
        self.assertEqual(len(bot_departments.members(teams[0]["id"])), 7)
        self.assertEqual(teams[0]["chief_bot_id"], bots["Producer"]["id"], "the Producer leads, not Kip")
        rooms = bot_rooms.list_rooms(owner, include_archived=True)
        self.assertEqual([r["name"] for r in rooms], ["Content Studio"])
        self.assertEqual(len(bot_rooms_store.members(rooms[0]["id"])), 7)
        tasks = task_service.list_tasks()
        self.assertEqual(sorted(t["name"] for t in tasks), ["Daily content cycle", "Daily metrics snapshot", "Weekly review and report"])
        self.assertTrue(all(not t.get("enabled") for t in tasks), "routines start paused")
        by_name = {t["name"]: t for t in tasks}
        self.assertEqual(by_name["Daily content cycle"]["agent_id"], bots["Producer"]["id"])
        self.assertEqual(by_name["Daily metrics snapshot"]["agent_id"], bots["Executor"]["id"])
        for t in tasks:
            self.assertTrue("content_studio_" in t["prompt"] or "/api/content-studio/" in t["prompt"], t["name"])
        budget = bot_usage.settings()["budget"]
        self.assertEqual((budget["monthly_usd"], budget["warn_percent"]), (50, 80))

    def test_importing_twice_does_not_duplicate_or_overwrite(self):
        self.install()
        self.install()
        names = [a["name"] for a in agent_service.list_agents()]
        self.assertEqual(len(names), 14)
        self.assertEqual(len({n.casefold() for n in names}), 14, "the second set gets free names")
        self.assertEqual(bot_usage.settings()["budget"]["monthly_usd"], 50, "the cap is set once, not stacked")

    def test_an_existing_lower_cap_stays_and_a_higher_one_comes_down(self):
        bot_usage.update_settings(budget={"monthly_usd": 20, "warn_percent": 80})
        self.install()
        self.assertEqual(bot_usage.settings()["budget"]["monthly_usd"], 20)
        clean()
        bot_usage.update_settings(budget={"monthly_usd": 500, "warn_percent": 80})
        self.install()
        self.assertEqual(bot_usage.settings()["budget"]["monthly_usd"], 50)

    def test_a_failed_import_leaves_no_bots_routines_or_cap(self):
        original = pkg._sections["rooms"]

        def boom(data, mapping):
            raise ValueError("boom")
        pkg._sections["rooms"] = (original[0], boom)
        try:
            with self.assertRaises(ValueError):
                self.install()
        finally:
            pkg._sections["rooms"] = original
        self.assertEqual(agent_service.list_agents(), [])
        self.assertEqual(task_service.list_tasks(), [])

    def test_policy_never_raises_a_level_or_accepts_bad_data(self):
        from services import bot_package_policy as policy
        bot = agent_service.create("Solo", endpoint_id=None, approval_mode="ask")
        policy.import_policy({"approval": {"bot-1": "edits"}}, {"bot-1": bot["id"]})
        self.assertEqual(agent_service.get(bot["id"])["approval_mode"], "ask")
        for bad in ({"approval": {"bot-1": "full"}}, {"approval": {"x": "ask"}}, {"monthly_cap_usd": -1},
                    {"warn_percent": 0}, {"other": 1}, []):
            with self.assertRaises(ValueError):
                policy.import_policy(bad, {})

    def test_instructions_carry_the_roles_strategies_and_safety_rules(self):
        souls = {b["name"]: b["soul"] for b in self.value["bots"]}
        for name, soul in souls.items():
            for phrase in RULE_PHRASES:
                self.assertIn(phrase, soul, f"{name} is missing: {phrase}")
        self.assertIn("hook-first", souls["Script Writer"])
        self.assertIn("story-first", souls["Script Writer"])
        self.assertIn("trend-weighted", souls["Evaluator"])
        self.assertIn("track-record-weighted", souls["Evaluator"])
        self.assertIn("web search", souls["Researcher"])
        self.assertIn("motion video", souls["Editor"])
        self.assertIn("content_studio_confirm_decision", souls["Producer"])
        self.assertIn("content_studio_add_topic", souls["Researcher"])
        self.assertIn("content_studio_submit_post", souls["Editor"])
        self.assertIn("content_studio_run_review", souls["Executor"])
        self.assertIn("content_studio_record_metrics", souls["Executor"])
        self.assertIn("$50", souls["Producer"])
        self.assertIn("Inbox", souls["Producer"])
        self.assertIn("Never post anything that is not approved (by the person, or by the Producer while hands-off posting is on)", souls["Publisher"])
        self.assertIn("never retire anything yourself", souls["Executor"])
        self.assertIn("3 weeks and 10 posts", souls["Executor"])


DAY = 86400.0


def wipe_studio():
    close_all()
    shutil.rmtree(Path(accounts.account_dir(create=False)) / "content_studio", ignore_errors=True)


def call(tool, bot_id, /, **args):
    spec = tool_registry._REGISTRY[tool]
    return asyncio.run(spec.handler(args, ToolContext(agent_id=bot_id)))


class GuidanceTests(unittest.TestCase):
    def test_only_the_researcher_is_told_to_use_the_research_tool(self):
        # Security review, 2026-11-17: the Producer was told to call a tool only the Researcher holds.
        for role, told in (("researcher", True), ("producer", False), ("script_writer", False), ("publisher", False)):
            with self.subTest(role=role), patch.object(studio_roles, "role_of", return_value=role),                     patch("services.content_studio.db_path", return_value=__file__):
                text = studio_roles.authoring_guidance("bot")
                self.assertEqual("content_studio_research_topics" in text, told)
                self.assertEqual(studio_roles.PRODUCER_HANDOFF in text, role == "producer")


class Fake:
    """A notifier that records what would reach the Inbox."""
    def __init__(self, result=True):
        self.sent, self.result = [], result

    def __call__(self, bot_id, title, body, urgent=False):
        self.sent.append({"bot": bot_id, "title": title, "body": body, "urgent": urgent})
        return self.result


class StudioToolTests(unittest.TestCase):
    """The team's Kairos tools, gated by the role the import records, in the calling bot's own account."""

    def setUp(self):
        clean()
        wipe_studio()
        with patch.object(agent_service, "chat_endpoint", return_value={"id": "x"}, create=True):
            pkg.import_(pkg.inspect(pkg.canonical(team.build()))["token"])
        self.bots = {a["name"]: a["id"] for a in agent_service.list_agents()}
        self.fake = Fake()
        self.patch = patch.object(delivery, "inbox_notifier", self.fake)
        self.patch.start()
        self.niche = studio.create_niche("Space")
        self.channel = studio.create_channel(self.niche["id"], "youtube", "@space")

    def tearDown(self):
        self.patch.stop()
        clean()
        wipe_studio()
        bot_usage.update_settings(budget={"monthly_usd": None, "warn_percent": 80})

    def rendered_post(self, title="Black holes"):
        post = studio.create_post(self.channel["id"], title, script_ref="beats")
        studio.edit_post(post["id"], render_ref="r.mp4", render_status="ok")
        return post

    def test_import_records_roles_and_team_bot_ids(self):
        settings = studio.settings()
        self.assertEqual(settings["team_roles"], {self.bots["Producer"]: "producer", self.bots["Researcher"]: "researcher",
                                                  self.bots["Evaluator"]: "evaluator", self.bots["Script Writer"]: "script_writer",
                                                  self.bots["Editor"]: "editor", self.bots["Publisher"]: "publisher",
                                                  self.bots["Executor"]: "executor"})
        self.assertEqual(sorted(settings["team_bot_ids"]), sorted(self.bots.values()))
        self.assertEqual(studio_roles.KEYS, team.ROLES_BY_KEY)
        for bad in ({"roles": {"bot-1": "boss"}}, {"roles": {"x": "producer"}}, {"other": 1}, {"roles": []}):
            with self.assertRaises(ValueError):
                studio_roles.import_roles(studio, bad, {})

    def test_tools_are_registered_agent_only_and_none_approves_or_posts(self):
        names = sorted(n for n in tool_registry._REGISTRY if n.startswith("content_studio_"))
        self.assertEqual(names, ["content_studio_add_topic", "content_studio_approve_plan", "content_studio_approve_post", "content_studio_check_port", "content_studio_check_post",
                                 "content_studio_confirm_decision", "content_studio_decide_port", "content_studio_formats",
                                 "content_studio_mark_posted", "content_studio_pick_topic", "content_studio_pipeline",
                                 "content_studio_post_evidence", "content_studio_prepare_post", "content_studio_propose_niche", "content_studio_propose_port",
                                 "content_studio_propose_style_pack", "content_studio_publish_instagram", "content_studio_publish_youtube",
                                 "content_studio_publishing",
                                 "content_studio_read_analytics", "content_studio_record_metrics", "content_studio_record_render",
                                 "content_studio_record_warning", "content_studio_reject_decision", "content_studio_research_topics", "content_studio_run_review",
                                 "content_studio_save_format", "content_studio_save_script", "content_studio_save_shot_plan",
                                 "content_studio_send_report", "content_studio_style_pack_sample", "content_studio_style_packs",
                                 "content_studio_submit_plan", "content_studio_submit_post", "content_studio_watch", "content_studio_youtube_trending"])
        for name in names:
            self.assertTrue(tool_registry._REGISTRY[name].agent_only)
        self.assertEqual([n for n in names if "approve" in n], ["content_studio_approve_plan", "content_studio_approve_post"])

    def test_import_seeds_the_starting_strategies_once(self):
        active = {(s["owner_role"], s["name"]): bool(s["is_default"]) for s in studio.list_strategies()}
        self.assertEqual(active, {("script_writer", "hook-first"): True, ("script_writer", "story-first"): False,
                                  ("evaluator", "trend-weighted"): True, ("evaluator", "track-record-weighted"): False,
                                  ("evaluator", "port-proven-format"): False})
        self.assertEqual(studio_roles.seed_strategies(studio), [], "a second import adds none")
        studio.drop_strategy(next(s["id"] for s in studio.list_strategies() if s["name"] == "story-first"))
        self.assertEqual(studio_roles.seed_strategies(studio), [], "a dropped strategy is never brought back")

    def test_the_daily_cycle_runs_step_by_step_through_the_tools(self):
        bots = self.bots
        studio.edit_channel(self.channel["id"], look="neon-grid", aspect="9:16", notes="Calm, curious, no hype.")
        board = call("content_studio_pipeline", bots["Editor"])
        for text in ('"look": "neon-grid"', '"aspect": "9:16"', "Calm, curious", '"hook-first"', '"you_are": "editor"'):
            self.assertIn(text, board)
        topic = studio.add_topic(self.niche["id"], "Black holes", "https://t.example.test")
        pick = dict(channel_id=self.channel["id"], topic_id=topic["id"], reason="Rising this week.", strategy="track-record-weighted")
        self.assertIn("Only the Evaluator", call("content_studio_pick_topic", bots["Researcher"], **pick))
        self.assertIn("no active evaluator strategy", call("content_studio_pick_topic", bots["Evaluator"], **{**pick, "strategy": "vibes"}))
        self.assertIn("Script Writer writes it next", call("content_studio_pick_topic", bots["Evaluator"], **pick))
        self.assertIn("already picked", call("content_studio_pick_topic", bots["Evaluator"], **pick))
        post = studio.list_posts()[0]
        strategy = {s["name"]: s["id"] for s in studio.list_strategies()}
        self.assertEqual((post["title"], post["pick_reason"], post["evaluator_strategy_id"]),
                         ("Black holes", "Rising this week.", strategy["track-record-weighted"]))
        self.assertIn("has no script yet", call("content_studio_record_render", bots["Editor"], post_id=post["id"], status="ok", render_ref="/x.mp4"))
        long_script = "Beat 1: open on the event horizon.\n" * 400
        self.assertIn("Only the Script Writer", call("content_studio_save_script", bots["Editor"], post_id=post["id"], script="x"))
        self.assertIn("Editor renders it next", call("content_studio_save_script", bots["Script Writer"], post_id=post["id"], script=long_script,
                                                     caption="Light cannot escape.", title="What a black hole hides"))
        post = studio.get_post(post["id"])
        self.assertEqual((post["script_ref"], post["script_strategy_id"], post["title"]), (long_script.strip(), strategy["hook-first"], "What a black hole hides"),
                         "no strategy named: the default is recorded")
        self.assertIn("needs its render_ref", call("content_studio_record_render", bots["Editor"], post_id=post["id"], status="ok"))
        self.assertIn("watch sees the failure", call("content_studio_record_render", bots["Editor"], post_id=post["id"], status="failed"))
        self.assertEqual(pipeline.pipeline(studio)[0]["status"], "failed")
        self.assertIn("record the shot plan first", call("content_studio_record_render", bots["Editor"], post_id=post["id"], status="ok",
                                                          render_ref="/generated-files/a_b.mp4"))
        self.assertIn("Only the Script Writer or Editor", call("content_studio_save_shot_plan", bots["Researcher"], post_id=post["id"], plan="x"))
        self.assertIn("Shot plan recorded", call("content_studio_save_shot_plan", bots["Editor"], post_id=post["id"],
                                                 plan="00:00.0-00:03.2 hook title: \"What a black hole hides\""))
        out = call("content_studio_record_render", bots["Editor"], post_id=post["id"], status="ok", render_ref="/generated-files/a_b.mp4", tags="space, physics")
        self.assertIn("content_studio_submit_post", out)
        call("content_studio_submit_post", bots["Editor"], post_id=post["id"])
        self.assertIn("not drafted", call("content_studio_save_script", bots["Script Writer"], post_id=post["id"], script="late"))
        self.assertIn("cannot become posted", call("content_studio_mark_posted", bots["Publisher"], post_id=post["id"], url="https://www.youtube.com/watch?v=dQw4w9WgXcQ"))
        studio.approve(post["id"], "david")
        for bad in ("http://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://www.tiktok.com/@space/video/1", "https://youtube.com.evil.test/x"):
            self.assertIn("https link of the live post", call("content_studio_mark_posted", bots["Publisher"], post_id=post["id"], url=bad), bad)
        self.assertIn("Only the Publisher", call("content_studio_mark_posted", bots["Producer"], post_id=post["id"], url="https://youtu.be/dQw4w9WgXcQ"))
        self.assertIn("can be recorded now", call("content_studio_mark_posted", bots["Publisher"], post_id=post["id"], url="https://youtu.be/dQw4w9WgXcQ"))
        post = studio.get_post(post["id"])
        self.assertEqual((post["state"], post["tags"], post["render_ref"]), ("posted", "space, physics", "/generated-files/a_b.mp4"))

    def test_publisher_uploads_only_through_the_posting_connection(self):
        bots = self.bots
        post = self.rendered_post()
        studio.submit_for_approval(post["id"])
        self.assertIn("Only the Publisher", call("content_studio_publish_youtube", bots["Editor"], post_id=post["id"]))
        # Every bot-made post passes the one gate first (services/content_studio/handsoff.py gate, 2026-11-11). Called
        # straight, the handler knows of no approval, so with hands-off off it refuses; as if the person allowed it:
        self.assertIn("hands-off posting is off", call("content_studio_publish_youtube", bots["Publisher"], post_id=post["id"]))
        from core import bot_policy
        person = patch.object(bot_policy, "admission", return_value="person")
        person.start()
        self.addCleanup(person.stop)
        self.assertIn("only an approved post goes out", call("content_studio_publish_youtube", bots["Publisher"], post_id=post["id"]))
        studio.approve(post["id"], "david")
        self.assertIn("Connect YouTube posting for @space first", call("content_studio_publish_youtube", bots["Publisher"], post_id=post["id"]))
        from services.content_studio import youtube_publish

        async def fake_publish(store, post_id, by, now=None, guard=None):
            self.assertIsNone(guard())   # the gate is handed to the publisher, read again before the upload
            return {"video_id": "NEWvideo_01", "url": "https://www.youtube.com/watch?v=NEWvideo_01", "privacy": "private",
                    "asked_privacy": "public", "note": "YouTube kept it private."}
        with patch.object(youtube_publish, "publish", fake_publish):
            out = call("content_studio_publish_youtube", bots["Publisher"], post_id=post["id"])
        self.assertIn("NEWvideo_01", out)
        self.assertIn("kept it private", out)
        self.assertIn("Only the Researcher", call("content_studio_youtube_trending", bots["Publisher"]))
        self.assertIn("Connect YouTube analytics for a channel first", call("content_studio_youtube_trending", bots["Researcher"]))

    def test_publisher_prepares_never_posts_and_reads_analytics_only_when_the_person_allowed_it(self):
        bots = self.bots
        post = self.rendered_post()
        studio.submit_for_approval(post["id"])
        self.assertIn("Only the Publisher or Producer", call("content_studio_prepare_post", bots["Editor"], post_id=post["id"]))
        self.assertIn("Only a post you approved", call("content_studio_prepare_post", bots["Publisher"], post_id=post["id"]))
        studio.approve(post["id"], "david")
        self.assertIn("no rendered video to post", call("content_studio_prepare_post", bots["Producer"], post_id=post["id"]))
        from services.content_studio import prepare as prepare_mod

        def fake_prepare(store, post_id, by, scheduled_at=None):
            package = {"platform_name": "YouTube", "routes": ["browser"], "file": {"name": "9-16-v1.mp4"}, "text": {"title": "Black holes"},
                       "hashtags": [], "ai_label": {"name": "Altered or synthetic content"}, "cover": {"file": None}, "problems": [],
                       "post_button": "Publish", "checklist": [{"by": "you", "text": "Press Publish yourself. Kairos never presses it."}]}
            return {"post_id": post_id, "state": "prepared", "scheduled_at": scheduled_at, "package": package, "by": by}
        with patch.object(prepare_mod, "prepare", fake_prepare):
            out = call("content_studio_prepare_post", bots["Publisher"], post_id=post["id"], schedule_at=2_000_000_000)
        self.assertIn("Only the person opens the upload page", out)
        self.assertIn("Kairos never presses it", out)
        self.assertIn("2000000000", out)
        board = call("content_studio_publishing", bots["Executor"])
        self.assertIn('"approved": 1', board)
        self.assertIn("Only the Producer or Publisher or Executor", call("content_studio_read_analytics", bots["Editor"], platform="tiktok"))
        self.assertIn("has not turned on page reads", call("content_studio_read_analytics", bots["Publisher"], platform="tiktok"))
        studio.update_settings(page_reads={"tiktok": True})
        from services.content_studio import page_reads

        async def fake_read(store, platform, limit=None, **kw):
            return {"platform": platform, "read": 1, "stored": 1, "statuses": {"ok": 1}, "stopped": "", "limit": limit}
        with patch.object(page_reads, "read_due", fake_read):
            out = call("content_studio_read_analytics", bots["Executor"], platform="tiktok")
        self.assertIn('"stored": 1', out)
        self.assertIn('"limit": 3', out, "at most three pages a call")
        studio.update_settings(page_reads={"tiktok": False})

    def test_a_new_niche_is_proposed_confirmed_then_the_persons_call(self):
        bots = self.bots
        ask = dict(name="Deep sea", source="https://trends.example.test/deep-sea", signal="up 40% in 30 days")
        self.assertIn("Only the Researcher", call("content_studio_propose_niche", bots["Producer"], **ask))
        self.assertIn("already has that name", call("content_studio_propose_niche", bots["Researcher"], **{**ask, "name": "space"}))
        self.assertIn("The Producer confirms it", call("content_studio_propose_niche", bots["Researcher"], **ask))
        self.assertIn("already proposed", call("content_studio_propose_niche", bots["Researcher"], **ask))
        decision = studio.list_decisions(kind="add")[0]
        self.assertEqual((decision["status"], decision["payload"]["source"]), ("proposed", ask["source"]))
        self.assertIn("waits for the person's OK", call("content_studio_confirm_decision", bots["Producer"], decision_id=decision["id"]))
        self.assertEqual([n["name"] for n in studio.list_niches()], ["Space"], "nothing created by a bot")
        done = review.confirm(studio, decision["id"], "user", "david")
        self.assertEqual(done["status"], "confirmed")
        created = studio.get_niche(done["payload"]["created_niche"])
        self.assertEqual((created["name"], done["subject_id"]), ("Deep sea", created["id"]))

    def test_role_gating(self):
        bots = self.bots
        topic = dict(niche_id=self.niche["id"], title="Black holes", source="https://t.example.test")
        self.assertIn("Only the Researcher", call("content_studio_add_topic", bots["Producer"], **topic))
        self.assertEqual(studio.list_topics(), [])
        self.assertIn("Black holes", call("content_studio_add_topic", bots["Researcher"], **topic))
        self.assertEqual(len(studio.list_topics()), 1)
        self.assertIn("Only the Executor", call("content_studio_run_review", bots["Producer"]))
        self.assertIn("Only the Producer", call("content_studio_confirm_decision", bots["Executor"], decision_id=1))
        self.assertIn("Only the Producer", call("content_studio_send_report", bots["Editor"]))
        self.assertIn("Only the Producer", call("content_studio_watch", bots["Researcher"]))
        post = self.rendered_post()
        self.assertIn("Only the Editor or Producer", call("content_studio_submit_post", bots["Researcher"], post_id=post["id"]))
        self.assertEqual(studio.get_post(post["id"])["state"], "drafted")
        self.assertIn("waits for the person's approval", call("content_studio_submit_post", bots["Editor"], post_id=post["id"]))
        self.assertEqual(studio.get_post(post["id"])["state"], "awaiting_approval", "submitted, never approved by a bot")
        self.assertIn("approvals_waiting", call("content_studio_pipeline", bots["Publisher"]))
        stranger = agent_service.create("Stranger", endpoint_id=None, approval_mode="ask")
        self.assertIn("not on the Content Studio team", call("content_studio_pipeline", stranger["id"]))
        self.assertIn("must call", call("content_studio_pipeline", "no-such-bot"))

    def test_producer_confirm_of_a_channel_retirement_waits_for_the_person(self):
        bots = self.bots
        decision = studio.add_decision("retire", "channel", self.channel["id"], "@space", "proposed", "executor", reason="behind")["id"]
        out = call("content_studio_confirm_decision", bots["Producer"], decision_id=decision)
        self.assertIn("waits for the person's OK", out)
        self.assertEqual(studio.get_decision(decision)["status"], "awaiting_user")
        self.assertEqual(studio.get_channel(self.channel["id"])["status"], "live", "nothing was retired by the bot")
        again = call("content_studio_confirm_decision", bots["Producer"], decision_id=decision)
        self.assertIn("waits for the user's OK", again)
        self.assertEqual(studio.get_channel(self.channel["id"])["status"], "live")
        review.confirm(studio, decision, "user", "david")
        self.assertEqual(studio.get_channel(self.channel["id"])["status"], "archived")
        self.assertIn("Not run", call("content_studio_reject_decision", bots["Producer"], decision_id=decision))
        other = studio.add_decision("retire", "channel", self.channel["id"], "x", "proposed", "executor")["id"]
        call("content_studio_reject_decision", bots["Producer"], decision_id=other, reason="not yet")
        self.assertEqual(studio.get_decision(other)["status"], "rejected")

    def posted_post(self):
        post = self.rendered_post("Posted one")
        studio.submit_for_approval(post["id"])
        studio.approve(post["id"], "david")
        return studio.mark_posted(post["id"], "https://example.test/p")

    def test_executor_records_metrics_all_or_nothing(self):
        bots = self.bots
        post = self.posted_post()
        good = dict(post_id=post["id"], views=100, avg_view_duration_s=6, video_length_s=10, likes=3)
        self.assertIn("Only the Executor", call("content_studio_record_metrics", bots["Producer"], rows=[good]))
        self.assertEqual(studio.snapshots(), [])
        self.assertIn("Stored 2", call("content_studio_record_metrics", bots["Executor"], rows=[good, {**good, "views": 120}]))
        self.assertEqual([s["views"] for s in studio.snapshots(post["id"])], [100, 120])
        unposted = self.rendered_post("Not posted")
        for bad in ({**good, "views": -1}, {**good, "post_id": unposted["id"]}, {**good, "post_id": 999},
                    {**good, "taken_at": 1.0}, {**good, "bogus": 1}, {"post_id": post["id"]}):
            out = call("content_studio_record_metrics", bots["Executor"], rows=[good, bad])
            self.assertIn("Not run", out, bad)
            self.assertEqual(len(studio.snapshots()), 2, f"a bad row stored nothing: {bad}")
        self.assertIn("Not run", call("content_studio_record_metrics", bots["Executor"], rows=[]))

    def test_executor_review_dry_run_then_record(self):
        out = call("content_studio_run_review", self.bots["Executor"])
        self.assertIn('"dry_run": true', out)
        self.assertEqual(studio.list_decisions(), [])
        self.assertIn('"dry_run": false', call("content_studio_run_review", self.bots["Executor"], dry_run=False))

    def test_watch_sends_urgent_findings_to_the_inbox_once(self):
        bots = self.bots
        out = call("content_studio_record_warning", bots["Executor"], channel_id=self.channel["id"], text="Community strike")
        self.assertIn("paused", out)
        self.assertTrue(studio.get_channel(self.channel["id"])["paused"])
        self.assertEqual(len(self.fake.sent), 1, "a platform warning is sent at once")
        first = self.fake.sent[0]
        self.assertEqual((first["bot"], first["urgent"]), (bots["Producer"], True))
        self.assertIn("@space", first["body"])
        out = call("content_studio_watch", bots["Producer"])
        self.assertEqual(len(self.fake.sent), 1, "already told: the watch does not repeat it")
        self.assertIn("platform_warning", out)
        studio.resume_channel(self.channel["id"])
        call("content_studio_record_warning", bots["Producer"], channel_id=self.channel["id"], text="Second strike")
        self.assertEqual(len(self.fake.sent), 2, "a new warning is a new message")
        self.assertIn("Not run", call("content_studio_record_warning", bots["Producer"], channel_id=999, text="x"))

    def test_spend_near_cap_is_urgent_and_sent_once_a_month(self):
        state = {"near_cap": True, "capped": False, "spent_usd": 41, "monthly_usd": 50}
        findings = pipeline.watch(studio, 1_700_000_000.0, spend=lambda: state)
        self.assertEqual([f["severity"] for f in findings if f["kind"] == "spend_near_cap"], ["urgent"])
        self.assertEqual(len(delivery.deliver_findings(studio, findings, self.fake, 1_700_000_000.0)), 1)
        self.assertEqual(delivery.deliver_findings(studio, findings, self.fake, 1_700_000_100.0), [])
        self.assertEqual(len(delivery.deliver_findings(studio, findings, self.fake, 1_700_000_000.0 + 40 * DAY)), 1, "next month")
        warn_only = [{"kind": "render_failed", "notify_user": False, "message": "x"}]
        self.assertEqual(delivery.deliver_findings(studio, warn_only, self.fake), [])

    def test_report_lands_in_the_inbox_as_the_producer(self):
        from core.turn_taint import TurnTaint
        ctx = ToolContext(agent_id=self.bots["Producer"], turn_taint=TurnTaint())
        out = asyncio.run(tool_registry._REGISTRY["content_studio_send_report"].handler({}, ctx))
        self.assertTrue(ctx.turn_taint.tainted, "its words are topics and titles read elsewhere, as in the other reads")
        self.assertIn("in the person's Inbox", out)
        [sent] = self.fake.sent
        self.assertEqual((sent["bot"], sent["urgent"], sent["title"]), (self.bots["Producer"], False, "Content Studio weekly report"))
        self.assertIn("Content Studio weekly report", sent["body"])
        self.fake.result = False
        self.assertFalse(delivery.deliver_report(studio, self.fake)["delivered"])

    def test_nothing_is_sent_when_no_producer_is_recorded(self):
        studio.update_settings(team_roles={})
        self.assertFalse(delivery.deliver_report(studio, self.fake)["delivered"])
        self.assertEqual(self.fake.sent, [])

    def test_real_inbox_item_is_a_report_for_the_producer(self):
        self.patch.stop()
        try:
            with patch.object(agent_service, "notify") as notify:
                self.assertTrue(delivery.deliver_report(studio)["delivered"])
            item = [i for i in agent_service._inbox if i["agent_id"] == self.bots["Producer"]][-1]
            self.assertEqual((item["kind"], item["title"]), ("report", "Content Studio weekly report"))
            self.assertEqual(notify.call_count, 1)
            self.assertFalse(delivery.inbox_notifier("no-such-bot", "t", "b"))
        finally:
            self.patch.start()

    def test_team_spend_sums_only_the_teams_bots(self):
        team_ids = list(studio.settings()["team_bot_ids"])
        rows = [{"bot_id": team_ids[0], "cost_usd": 1.25}, {"bot_id": team_ids[1], "cost_usd": 2.5},
                {"bot_id": team_ids[1], "cost_usd": None}, {"bot_id": "some-other-bot", "cost_usd": 40.0}]

        def fake_rows(start=None, end=None, bot_id=None, user=None):
            return [r for r in rows if bot_id is None or r["bot_id"] == bot_id]
        budget = {"month": "2026-11", "monthly_usd": 50, "capped": False, "near_cap": False, "spent_usd": 43.75, "cost_note": "List-price"}
        from services import bot_spend
        with patch.object(bot_usage, "rows", fake_rows), patch.object(bot_spend, "budget", return_value=budget):
            spend = report.team_spend(studio, 1_700_000_000.0)
            self.assertEqual((spend["available"], spend["team_spent_usd"], spend["all_bots_spent_usd"]), (True, 3.75, 43.75))
            self.assertIn("$3.75", report.render_text(report.build_report(studio, 1_700_000_000.0)))
            studio.update_settings(team_bot_ids=[])
            self.assertIsNone(report.team_spend(studio, 1_700_000_000.0)["team_spent_usd"])

    def test_accounts_stay_apart(self):
        bots = self.bots
        topic = dict(niche_id=self.niche["id"], title="Black holes", source="https://t.example.test")
        self.assertIn("Black holes", call("content_studio_add_topic", bots["Researcher"], **topic))
        try:
            with accounts.as_account("otheraccount"):
                # Another account has its own store: this bot holds no role there and its tools refuse.
                self.assertEqual(studio.settings()["team_roles"], {})
                self.assertIn("Not run", call("content_studio_add_topic", bots["Researcher"], **topic))
                self.assertIn("Not run", call("content_studio_confirm_decision", bots["Producer"], decision_id=1))
                self.assertEqual(studio.list_topics(), [])
                self.assertFalse(delivery.deliver_report(studio, self.fake)["delivered"])
            self.assertEqual(len(studio.list_topics()), 1)
        finally:
            close_all()


SCRIPT = ("Hook: clouds weigh tons. Say: That fluffy cloud above you weighs about as much as a hundred elephants. "
          "Beat two: droplets are tiny. Say: The water is split into countless droplets that fall very slowly. "
          "End: look up. Say: Rising warm air holds them up until they merge into rain.")


class PolicyTests(unittest.TestCase):
    """The Evaluator's policy checks (Video Styles build spec section 7) and the appeal evidence kept per post."""

    def setUp(self):
        clean()
        wipe_studio()
        with patch.object(agent_service, "chat_endpoint", return_value={"id": "x"}, create=True):
            pkg.import_(pkg.inspect(pkg.canonical(team.build()))["token"])
        self.bots = {a["name"]: a["id"] for a in agent_service.list_agents()}
        self.patch = patch.object(delivery, "inbox_notifier", Fake())
        self.patch.start()
        self.niche = studio.create_niche("Weather")
        self.channel = studio.create_channel(self.niche["id"], "youtube", "@weather")

    def tearDown(self):
        self.patch.stop()
        clean()
        wipe_studio()
        bot_usage.update_settings(budget={"monthly_usd": None, "warn_percent": 80})

    def post(self, title, script, channel=None, render="", fmt=None):
        post = studio.create_post((channel or self.channel)["id"], title, script_ref=script, format=fmt)
        if render:
            studio.edit_post(post["id"], render_ref=render, render_status="ok")
        return studio.get_post(post["id"])

    def test_sameness_against_the_channels_last_30_posts(self):
        first = self.post("Why clouds float", SCRIPT)
        near = self.post("How clouds stay up", SCRIPT.replace("tons", "tonnes"))
        result = policy.check(studio, near["id"])
        self.assertFalse(result["ok"])
        self.assertIn(f"near-copy of post {first['id']}", policy.reasons(result))
        same_title = self.post("Why Clouds Float", "A completely different script about frost on windows and how ice ferns grow.")
        self.assertIn("title is the same", policy.reasons(policy.check(studio, same_title["id"])))
        opening = self.post("Frost ferns", "Hook: clouds weigh tons. Say: That fluffy cloud, though, is not today's subject; "
                                           "today we talk about frost ferns on cold windows and how they branch.")
        self.assertIn("opens with the same line", policy.reasons(policy.check(studio, opening["id"])))
        fresh = self.post("Ice ferns on windows", "Frost on a window grows like a fern because water vapour freezes onto tiny scratches first.")
        self.assertTrue(policy.check(studio, fresh["id"])["ok"], policy.check(studio, fresh["id"]))
        # Only the last 30 posts count: a post 31 back no longer blocks a near-copy.
        for n in range(30):
            self.post(f"Filler {n}", f"Unrelated filler script number {n} about topic {n * 7} and nothing else at all {n}.")
        late = self.post("Clouds again", SCRIPT)
        self.assertNotIn(f"post {first['id']}", policy.reasons(policy.check(studio, late["id"])))

    def test_one_format_filling_the_channel_is_a_warning(self):
        for n in range(10):
            self.post(f"List {n}", f"Distinct list script {n} with its own words {n * 3}.", fmt="list")
        draft = self.post("Another list", "A fresh list about sea fog and coastal mornings.", fmt="list")
        result = policy.check(studio, draft["id"])
        self.assertTrue(result["ok"])
        self.assertTrue(any(f["result"] == "warn" and "format" in f["reason"] for f in result["findings"]))

    def test_ai_persona_and_distress_hooks_are_rejected(self):
        for script in ("As a licensed financial advisor, I can tell you where to put your savings.",
                       "I'm a doctor, and this is what you should take for a cold.",
                       "Dr. Reyes here with today's health tip.", "Meet your new legal expert, here to fix your case.",
                       "This is financial advice: buy now."):
            draft = self.post("Tips", script)
            result = policy.check(studio, draft["id"])
            self.assertFalse(result["ok"], script)
            self.assertEqual(result["findings"][0]["check"], "ai_persona", script)
        for title, script in (("Abandoned puppy rescued from a storm drain", "Watch what happens next."),
                              ("Watch this", "This kitten was trapped in the rain for hours before anyone came."),
                              ("Brave hiker", "We saved a dog from the frozen lake this morning.")):
            draft = self.post(title, script)
            result = policy.check(studio, draft["id"])
            self.assertFalse(result["ok"], title)
            self.assertTrue(any(f["check"] == "distress_hook" for f in result["findings"]), title)
        for title, script in (("Money basics", "This is general information, not financial advice. Ask your doctor or adviser."),
                              ("Apollo 13", "The rescue of the Apollo 13 crew took four days."),
                              ("Clouds", "Experts such as doctors and meteorologists study air.")):
            self.assertTrue(policy.check(studio, self.post(title, script)["id"])["ok"], title)

    def test_save_script_and_pick_refuse_with_the_reason(self):
        topic = studio.add_topic(self.niche["id"], "Rescued kitten stuck in a drain", "https://t.example.test")
        out = call("content_studio_pick_topic", self.bots["Evaluator"], channel_id=self.channel["id"], topic_id=topic["id"], reason="Hot.")
        self.assertIn("distress or rescue hook", out)
        self.assertEqual(studio.list_posts(), [])
        topic = studio.add_topic(self.niche["id"], "Why fog forms", "https://t.example.test")
        call("content_studio_pick_topic", self.bots["Evaluator"], channel_id=self.channel["id"], topic_id=topic["id"], reason="Seasonal.")
        post = studio.list_posts()[0]
        out = call("content_studio_save_script", self.bots["Script Writer"], post_id=post["id"],
                   script="I'm a certified financial planner and fog is a great investment.")
        self.assertIn("policy checks stopped this", out)
        self.assertIsNone(studio.get_post(post["id"])["script_ref"], "a refused script is not saved")
        self.assertEqual(studio.evidence(post["id"], "policy_check")[-1]["body"]["ok"], False, "the refusal is on record")
        out = call("content_studio_save_script", self.bots["Script Writer"], post_id=post["id"], script=SCRIPT,
                   shot_plan="00:00.0-00:04.2 hook title: Clouds weigh tons | says: ...",
                   sources=[{"url": "https://www.usgs.gov/water-science-school", "supports": "cloud weight", "date": "2026-11-10"}])
        self.assertIn("Editor renders it next", out)
        kinds = [e["kind"] for e in studio.evidence(post["id"])]
        self.assertEqual(kinds, ["policy_check", "policy_check", "shot_plan", "sources"])
        self.assertIn("Not run", call("content_studio_save_script", self.bots["Script Writer"], post_id=post["id"], script=SCRIPT,
                                      sources=[{"url": "not a link"}]))
        checked = call("content_studio_check_post", self.bots["Evaluator"], post_id=post["id"])
        self.assertIn('"ok": true', checked)
        self.assertIn("Only the Evaluator or Producer", call("content_studio_check_post", self.bots["Editor"], post_id=post["id"]))
        self.assertIn("usgs.gov", call("content_studio_post_evidence", self.bots["Producer"], post_id=post["id"]))

    def test_no_cross_posting_between_our_own_channels(self):
        other_niche = studio.create_niche("Space")
        other = studio.create_channel(other_niche["id"], "youtube", "@space")
        tiktok = studio.create_channel(self.niche["id"], "tiktok", "@weather")
        first = self.post("Why clouds float", SCRIPT, render="/generated-files/clouds.mp4")
        studio.submit_for_approval(first["id"])
        same_niche_tiktok = self.post("Why clouds float", SCRIPT, channel=tiktok, render="/generated-files/clouds.mp4")
        studio.submit_for_approval(same_niche_tiktok["id"])     # one niche's platforms share the video by design
        copied = self.post("Clouds explained", "A brand new script about something else.", channel=other,
                           render="/generated-files/clouds.mp4")
        with self.assertRaises(StudioError) as caught:
            studio.submit_for_approval(copied["id"])
        self.assertIn("never posts one video on two of its own channels", caught.exception.detail)
        self.assertEqual(studio.get_post(copied["id"])["state"], "drafted")
        studio.approve(first["id"], "david")
        studio.mark_posted(first["id"], "https://youtu.be/abcdefghijk")
        fresh = self.post("Comets", "Comets are dirty snowballs that grow tails near the Sun.", channel=other, render="/generated-files/comets.mp4")
        studio.submit_for_approval(fresh["id"])
        studio.approve(fresh["id"], "david")
        with self.assertRaises(StudioError):
            studio.mark_posted(fresh["id"], "https://youtu.be/abcdefghijk")

    def test_ai_label_stays_on_and_approval_is_kept_as_evidence(self):
        post = self.post("Why clouds float", SCRIPT, render="/generated-files/clouds.mp4")
        self.assertEqual(post["ai_label"], 1)
        with self.assertRaises(StudioError):
            studio.edit_post(post["id"], ai_label=False)
        studio.edit_post(post["id"], ai_label=True)
        studio.submit_for_approval(post["id"])
        studio.approve(post["id"], "david")
        approval = studio.evidence(post["id"], "approval")[0]["body"]
        self.assertEqual((approval["by"], approval["title"], approval["render_ref"], approval["ai_label"]),
                         ("david", "Why clouds float", "/generated-files/clouds.mp4", True))
        self.assertEqual(len(approval["script_sha256"]), 64)
        self.assertEqual(studio.evidence(post["id"], "policy_check")[0]["body"]["step"], "submit")
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from core.middleware import require_user
        from routes import content_studio_routes
        app = FastAPI()
        app.include_router(content_studio_routes.router)
        app.dependency_overrides[require_user] = lambda: "david"
        client = TestClient(app)
        kinds = [e["kind"] for e in client.get(f"/api/content-studio/posts/{post['id']}/evidence").json()["evidence"]]
        self.assertEqual(kinds, ["policy_check", "approval"])
        self.assertEqual(len(client.get(f"/api/content-studio/posts/{post['id']}").json()["evidence"]), 2)
        changed = client.post(f"/api/content-studio/channels/{self.channel['id']}/edit", json={"voice": "bm_george"})
        self.assertEqual(changed.json()["voice"], "bm_george")
        self.assertEqual(client.post(f"/api/content-studio/channels/{self.channel['id']}/edit", json={"voice": "Bad Voice"}).status_code, 400)

    def test_a_channel_keeps_one_narrator_voice(self):
        from core import video_store
        def narrated(voice):
            p = video_store.create("Clouds", look="sport", owner="david", narration={"voice": voice, "captions": True},
                                   beats=[{"id": "a", "kind": "title", "text": "Clouds", "say": "Clouds float."}])
            return f"/api/videos/{p['id']}/renders/9-16-v1.mp4"
        first = self.post("Why clouds float", SCRIPT)
        studio.add_evidence(first["id"], "shot_plan", {"plan": "00:00-00:02 a"})
        out = call("content_studio_record_render", self.bots["Editor"], post_id=first["id"], status="ok", render_ref=narrated("af_heart"))
        self.assertIn("narrator voice is now af_heart", out)
        self.assertEqual(studio.get_channel(self.channel["id"])["voice"], "af_heart")
        second = self.post("Ice ferns", "Frost grows like ferns on windows.")
        studio.add_evidence(second["id"], "shot_plan", {"plan": "00:00-00:02 a"})
        out = call("content_studio_record_render", self.bots["Editor"], post_id=second["id"], status="ok", render_ref=narrated("bm_george"))
        self.assertIn("this channel's narrator is af_heart", out)
        self.assertEqual(studio.get_post(second["id"])["render_status"], "pending")
        self.assertIn("content_studio_submit_post", call("content_studio_record_render", self.bots["Editor"], post_id=second["id"],
                                                         status="ok", render_ref=narrated("af_heart")))

    def test_flat_2d_renders_accept_project_cast_and_check_shared_cast(self):
        from core import character_store, video_store
        pip = character_store.create(character_store.starter("round", name="Team Pip"))
        cid = pip["id"]
        pipeline_ = call("content_studio_pipeline", self.bots["Editor"])
        self.assertIn('"name": "Team Pip"', pipeline_)
        self.assertIn('"castable_version": null', pipeline_)
        post = studio.create_post(self.channel["id"], "Why the sky is blue", script_ref="Pip explains the sky.", style_pack="flat-2d")
        studio.add_evidence(post["id"], "shot_plan", {"plan": "00:00-00:03 hello"})

        def video(scene=True):
            beats = ([{"id": "a", "kind": "scene", "bars": 1, "scene": {"cast": [{"character": cid}]}}] if scene
                     else [{"id": "a", "kind": "title", "text": "Sky", "bars": 1}])
            p = video_store.create("Sky", look="sport", owner="david", beats=beats, cast=[{"character": cid, "version": 1}])
            return f"/api/videos/{p['id']}/renders/16-9-v1.mp4"
        self.assertIn("needs scene beats", call("content_studio_record_render", self.bots["Editor"], post_id=post["id"], status="ok", render_ref=video(False)))
        self.assertIn("render_ref is its Studio render link", call("content_studio_record_render", self.bots["Editor"], post_id=post["id"],
                                                                     status="ok", render_ref="/generated-files/sky.mp4"))
        self.assertIn("is draft; a video may only use an approved version",
                      call("content_studio_record_render", self.bots["Editor"], post_id=post["id"], status="ok", render_ref=video()))

        episode = video_store.create("Sky", look="sport", owner="david",
            cast=[{"character": "guide", "design": {"name": "Sky Guide"}}],
            beats=[{"id": "a", "kind": "scene", "bars": 1, "scene": {"cast": [{"character": "guide", "action": "point"}]}}])
        self.assertIn("content_studio_submit_post", call("content_studio_record_render", self.bots["Editor"], post_id=post["id"],
                            status="ok", render_ref=f"/api/videos/{episode['id']}/renders/16-9-v1.mp4"))
        self.assertFalse(character_store.pending())
        character_store.set_sheet(cid, 1, b"\x89PNG", {"ok": True})
        character_store.decide(cid, 1, True, "david")
        self.assertIn("content_studio_submit_post", call("content_studio_record_render", self.bots["Editor"], post_id=post["id"],
                                                         status="ok", render_ref=video()))
        self.assertIn('"castable_version": 1', call("content_studio_pipeline", self.bots["Editor"]))
        souls = {b["name"]: b["soul"] for b in team.build()["bots"]}
        self.assertIn("design a fresh cast inside each video_create call", souls["Editor"])
        self.assertIn("without character_sheet or manual approval", souls["Editor"])
        old_editor = {**agent_service.get(self.bots["Editor"]), "soul": "Always ask the person to approve character sheets."}
        self.assertIn("supersedes older default-cast instructions", agent_service.run_prompt(old_editor, "Build a video"))
        self.assertIn("speaking true", souls["Editor"])
        self.assertIn("multiple distinct actions", souls["Script Writer"])
        self.assertIn("empty character library", souls["Evaluator"])
        for soul in souls.values():
            self.assertNotIn("—", soul)

    def test_illustrated_post_builds_with_its_captured_style_and_automatic_cast(self):
        from core import character_store, design_store, style_packs, video_store
        from core.bot_content_studio_tools import _pack_matches

        studio.edit_channel(self.channel["id"], style_pack=style_packs.ILLUSTRATED, aspect="16:9", voice="af_heart")
        post = studio.create_post(self.channel["id"], "Why do puddles disappear?")
        studio.edit_channel(self.channel["id"], style_pack="motion-type")
        editor = self.bots["Editor"]
        args = {"content_post_id": post["id"], "title": post["title"], "style_pack": "motion-type", "beats": [
            {"kind": "scene", "id": "hook", "say": "Look at the puddle.", "scene": {
                "setting": "city", "cast": [{"character": "lead", "action": "point"},
                                           {"character": "support", "action": "nod"}]}},
            {"kind": "scene", "id": "next", "bars": 1, "scene": {"setting": "lab"}},
        ]}
        self.assertIn("only the Content Studio Editor", call("video_create", self.bots["Evaluator"], **args))
        self.assertIn("[Video:", call("video_create", editor, **args))
        project, = video_store.videos_for_chat(design_store.chat_key(None, editor))
        self.assertEqual(project["style_preset"], style_packs.ILLUSTRATED)
        self.assertEqual(project["narration"]["voice"], "af_heart")
        self.assertEqual(project["aspects"], ["16:9"])
        self.assertEqual(len(project["cast"]), 2)
        lead = project["beats"][0]["scene"]["cast"][0]["character"]
        self.assertEqual(project["beats"][1]["scene"]["cast"][0]["character"], lead)
        self.assertFalse(character_store.pending())
        self.assertTrue(all("design" in entry for entry in project["cast"]))
        link = f"/api/videos/{project['id']}/renders/16-9-v1.mp4"
        _pack_matches(post, link)
        plain = video_store.create("Draft", look="nordic", owner="david", beats=[{"id": "a", "kind": "title", "bars": 1}])
        with self.assertRaisesRegex(StudioError, "Illustrated Stories needs"):
            _pack_matches(post, f"/api/videos/{plain['id']}/renders/16-9-v1.mp4")

        mascot = character_store.create(character_store.starter("round", name="Channel Mascot"))["id"]
        with self.assertRaisesRegex(StudioError, "approved 2D mascot"):
            studio.edit_channel(self.channel["id"], illustrated_mascot=f"{mascot}:1")
        character_store.set_sheet(mascot, 1, b"\x89PNG", {"ok": True})
        character_store.decide(mascot, 1, True, "david")
        studio.edit_channel(self.channel["id"], illustrated_mascot=f"{mascot}:1")
        self.assertIn("[Video:", call("video_create", editor, **args))
        second = next(p for p in video_store.videos_for_chat(design_store.chat_key(None, editor)) if p["id"] != project["id"])
        self.assertEqual(second["beats"][0]["scene"]["cast"][0]["character"], mascot)
        self.assertNotEqual(second["beats"][0]["scene"]["cast"][1]["character"], project["beats"][0]["scene"]["cast"][1]["character"])

    def test_niche_research_uses_dated_evergreen_sources_when_youtube_has_no_matches(self):
        from services.content_studio import topic_research, youtube
        evidence = {"title": "Cold weather field kitchens", "source": "https://en.wikipedia.org/wiki/Field_kitchen",
                    "kind": "evergreen_reference", "evidence_date": 1700000000, "excerpt": "Documented background."}
        with patch.object(youtube, "topic_search", return_value=[]) as recent, patch.object(topic_research, "references", return_value=[evidence]):
            reply = call("content_studio_research_topics", self.bots["Researcher"], channel_id=self.channel["id"], query="field kitchens")
        recent.assert_awaited_once()
        self.assertIn("evergreen_reference", reply)
        self.assertIn(evidence["source"], reply)
        self.assertIn("1700000000", reply)
        self.assertIn("Only the Researcher", call("content_studio_research_topics", self.bots["Editor"], channel_id=self.channel["id"], query="field kitchens"))

    def test_hands_off_draft_permits_its_editor_and_producer_to_finish_a_measured_plan(self):
        from core import bot_policy, video_narration, video_plan, video_store
        from services.content_studio import handsoff

        post = studio.create_post(self.channel["id"], "How rain forms", script_ref="Water condenses into drops.", long_form=True)
        editor, producer = self.bots["Editor"], self.bots["Producer"]
        self.assertIn("hands-off posting is off", call("content_studio_approve_plan", producer, post_id=post["id"], reason="Ready"))
        studio.update_settings(hands_off=True)
        self.assertTrue(bot_policy.team_internal(editor, "video_create", None, args={"content_post_id": post["id"]}))
        self.assertIsNone(bot_policy.team_internal(producer, "video_create", None, args={"content_post_id": post["id"]}))
        beats = [{"id": f"b{i}", "kind": "statement", "say": f"Clouds form from water vapor, example {i}.", "bars": 8}
                 for i in range(6)]
        chapters = [{"id": "part-a", "title": "In the cloud", "start": "b0"},
                    {"id": "part-b", "title": "Falling to earth", "start": "b3"}]
        project = video_store.create(post["title"], look="nordic", owner="david", beats=beats, chapters=chapters,
                                     narration={"voice": "af_heart"})
        studio.link_video(post["id"], project["id"])
        self.assertTrue(bot_policy.team_internal(editor, "video_render", None, args={"video_id": project["id"]}))
        self.assertIsNone(bot_policy.team_internal(editor, "video_render", None, args={"video_id": "0" * 12}))
        with patch.object(video_narration, "prepare", return_value=project), patch.object(video_plan, "notify") as notify:
            self.assertIn("Hand its post ID to the Producer", call("content_studio_submit_plan", editor, post_id=post["id"], video_id=project["id"]))
            notify.assert_not_called()
        with patch.object(handsoff, "spend_problem", return_value="Publishing is on hold: some previous runs have an unknown cost."):
            self.assertIn("measured narration", call("content_studio_approve_plan", producer, post_id=post["id"], reason="Ready"))
            with patch.object(video_narration, "missing", return_value=[]):
                self.assertIn("approved by the Producer", call("content_studio_approve_plan", producer, post_id=post["id"], reason="Narration and sequence match the script."))
        self.assertEqual(video_plan.state(project)["status"], "approved")

    def own_film(self, title, **more):
        """A post of the test's channel and what the Editor's video_create says about it."""
        from core import design_store, video_store
        post = studio.create_post(self.channel["id"], title, **more)
        beats = [{"kind": "statement", "text": title, "bars": 1}]
        said = call("video_create", self.bots["Editor"], content_post_id=post["id"], title=title, beats=beats)
        if "[Video:" not in said:
            idea = {"way": "own", "idea": f"{title}: slow water, one blue line.", "colours": {"bg": "#001122", "text": "#FFFFFF"}}
            made = call("video_create", self.bots["Editor"], content_post_id=post["id"], title=title, beats=beats, direction=idea)
            self.assertIn("[Video:", made)
        film, = [p for p in video_store.videos_for_chat(design_store.chat_key(None, self.bots["Editor"])) if p["title"] == title]
        return studio.get_post(post["id"]), said, film

    def free_direction(self, on=True):
        from core import settings
        was = settings.get_setting("host_features") or {}
        settings.update_settings(host_features={**was, "studio_free_direction": on})
        self.addCleanup(settings.update_settings, host_features=was)

    def test_without_a_picked_style_a_channels_film_has_its_own_direction(self):
        self.free_direction(False)
        self.assertIsNone(studio.get_channel(self.channel["id"])["style_pack"])
        post, _, film = self.own_film("Before the switch")
        self.assertEqual((post["style_pack"], film["look"], film.get("direction")), ("motion-type", "nordic", None))
        self.free_direction()
        studio.edit_channel(self.channel["id"], voice="af_heart", aspect="16:9")
        topic = studio.add_topic(self.niche["id"], "Why rivers bend", "https://example.org/r", 1700000000, "steady")
        said = call("content_studio_pick_topic", self.bots["Evaluator"], channel_id=self.channel["id"], topic_id=topic["id"], reason="Steady interest")
        self.assertIn("its own direction", said)
        self.assertNotIn("motion-type", said)
        post, said, film = self.own_film("Tides")
        self.assertIn("Nobody picked a look", said)
        self.assertEqual((post["style_pack"], film["look"], film["direction"]["way"], film.get("style_preset")), (None, "own", "own", None))
        self.assertEqual((film["narration"]["voice"], film["aspects"]), ("af_heart", ["16:9"]), "the channel's own settings hold")
        from core.bot_content_studio_tools import _pack_matches
        _pack_matches(post, f"/api/videos/{film['id']}/renders/16-9-v1.mp4")
        for args in ({"compact": True}, {}, {"post_id": post["id"]}):
            said = call("content_studio_pipeline", self.bots["Editor"], **args)
            self.assertIn("each film has its own direction", said)

    def test_a_look_the_editor_chose_by_itself_is_no_picked_style(self):
        self.free_direction()
        post = studio.create_post(self.channel["id"], "Rivers")
        said = call("video_create", self.bots["Editor"], content_post_id=post["id"], title="Rivers", look="nordic", beats=[{"kind": "statement", "text": "Rivers", "bars": 1}])
        self.assertIn("Nobody picked a look", said)
        self.assertNotIn("[Video:", said)

    def test_the_last_films_direction_is_outside_text_in_the_not_made_yet_answer(self):
        self.free_direction()
        self.own_film("Tides")
        _, said, _ = self.own_film("Glaciers")
        before = said.split("Tides: slow water")[0]
        self.assertIn("video content", before, "marked as text from outside, as in the post's brief")

    def test_the_channels_last_own_direction_is_told_and_may_be_left(self):
        self.free_direction()
        _, said, _ = self.own_film("Tides")
        self.assertNotIn("last film", said, "there is none yet")
        post, said, _ = self.own_film("Glaciers")
        brief = call("content_studio_pipeline", self.bots["Editor"], post_id=post["id"])
        for told in (said, brief):
            self.assertIn("Tides: slow water, one blue line.", told)
            self.assertIn("or leave it", told)
        self.assertIn("#001122", brief)
        self.assertNotIn("Glaciers: slow water", brief, "a film is not told its own direction as the last one")
        studio._update("posts", post["id"], state="rejected")
        third = studio.create_post(self.channel["id"], "Deserts")
        brief = call("content_studio_pipeline", self.bots["Editor"], post_id=third["id"])
        self.assertIn("Tides: slow water", brief)
        self.assertNotIn("Glaciers: slow water", brief, "the person turned that film down")

    def older_store(self):
        """This test's store as a version without the switch would have written it."""
        self.free_direction(False)
        wipe_studio()
        self.niche = studio.create_niche("Weather")
        self.channel = studio.create_channel(self.niche["id"], "youtube", "@weather")

    def test_a_channel_with_films_from_before_keeps_motion_type_once(self):
        """Its films do not change their look by themselves when the switch goes on; a channel without a finished film has its own direction.
        An update, where the switch is on from the first start: test_content_studio.py."""
        self.older_store()
        from services.content_studio.store import Store
        add = lambda handle: studio.create_channel(self.niche["id"], "youtube", handle)["id"]  # noqa: E731
        styles = lambda store=studio: {c["handle"]: c["style_pack"] for c in store.list_channels()}  # noqa: E731
        made, turned_down, drafted, looked = add("@made"), add("@down"), add("@draft"), add("@look")
        studio.edit_channel(looked, look="sport")
        for channel, state in ((made, "posted"), (turned_down, "rejected"), (looked, "posted")):
            post = studio.create_post(channel, "Before")
            studio._update("posts", post["id"], state=state, render_ref="/api/videos/000000000000/renders/9-16-v1.mp4", render_status="ok")
        studio.create_post(drafted, "Not finished")
        self.assertIsNone(styles()["@made"], "nothing is stored while the switch is off")
        self.free_direction()
        self.assertEqual(studio.get_channel(made)["style_pack"], "motion-type", "stored, so the channel's page shows it")
        got = styles()
        self.assertEqual([got[h] for h in ("@made", "@down", "@draft", "@look")], ["motion-type", None, None, None])
        self.assertEqual(self.formats_style(made), "motion-type")
        studio.edit_channel(made, style_pack="")
        late = add("@late")
        studio._update("posts", studio.create_post(late, "After")["id"], state="posted", render_ref="/api/videos/000000000000/renders/9-16-v1.mp4", render_status="ok")
        again = Store(studio.path)
        self.addCleanup(again.close)
        for store in (studio, again):
            got = styles(store)
            self.assertEqual((got["@made"], got["@late"]), (None, None), "once only: the person's None holds, also in a second start")

    def test_a_busy_store_leaves_the_old_look_for_the_next_read(self):
        import sqlite3
        self.older_store()
        made = studio.create_channel(self.niche["id"], "youtube", "@busy")["id"]
        studio._update("posts", studio.create_post(made, "Before")["id"], state="posted", render_ref="/api/videos/000000000000/renders/9-16-v1.mp4", render_status="ok")
        studio.db.execute("PRAGMA busy_timeout = 50")
        self.free_direction()
        other = sqlite3.connect(studio.path)
        self.addCleanup(other.close)
        other.execute("BEGIN IMMEDIATE")
        self.assertEqual(studio.get_channel(made)["handle"], "@busy", "reading a channel works while something else writes")
        self.assertIn("@busy", [c["handle"] for c in studio.list_channels()])
        other.rollback()
        self.assertEqual(studio.get_channel(made)["style_pack"], "motion-type", "and the rule runs with the next read")

    def test_two_starts_at_once_keep_the_old_look_once(self):
        import threading
        from services.content_studio.store import Store
        self.older_store()
        made = studio.create_channel(self.niche["id"], "youtube", "@twice")["id"]
        studio._update("posts", studio.create_post(made, "Before")["id"], state="posted", render_ref="/api/videos/000000000000/renders/9-16-v1.mp4", render_status="ok")
        stores, seen, failed = [Store(studio.path) for _ in range(4)], [], []
        for store in stores:
            self.addCleanup(store.close)
        self.free_direction()

        def read(store):
            try:
                seen.append(store.get_channel(made)["style_pack"])
            except Exception as error:
                failed.append(error)
        threads = [threading.Thread(target=read, args=(s,)) for s in stores]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertEqual((seen, failed), (["motion-type"] * 4, []))

    def formats_style(self, channel_id):
        from services.content_studio import formats
        return formats.style_of(studio.get_channel(channel_id))

    def test_a_picked_style_or_look_stays_picked(self):
        self.free_direction()
        for picked, style, look in (({"style_pack": "crayon-explainers"}, "crayon-explainers", None), ({"style_pack": "motion-type"}, "motion-type", "nordic"),
                                    ({"style_pack": "", "look": "sport"}, "motion-type", "sport")):
            with self.subTest(picked):
                studio.edit_channel(self.channel["id"], **picked)
                post, said, film = self.own_film("Picked " + "".join(picked.values()))
                self.assertIn("[Video:", said)
                self.assertNotIn("own direction", call("content_studio_pipeline", self.bots["Editor"], post_id=post["id"]))
                self.assertEqual((post["style_pack"], film.get("direction")), (style, None))
                if look:
                    self.assertEqual(film["look"], look)
        studio.edit_channel(self.channel["id"], look="")
        post, said, film = self.own_film("Picked for this post", style_pack="motion-type")
        self.assertEqual((post["style_pack"], film["look"]), ("motion-type", "nordic"), "a post's own style holds on a channel without one")

    def test_the_team_is_told_not_to_pick_a_style_for_the_person(self):
        described = lambda: next(json.dumps(video_tools.told(tool_registry._REGISTRY["content_studio_pick_topic"]).schema) for _ in "x")  # noqa: E731
        from core import video_tools
        for on in (False, True):
            self.free_direction(on)
            self.assertEqual("only when the person named" in described(), on)
            for role in ("Evaluator", "Editor", "Script Writer"):
                self.assertEqual("Nobody picks a style for the person" in studio_roles.authoring_guidance(self.bots[role]), on, role)

    def test_crayon_post_uses_its_preset_with_project_cast_and_paper_inserts(self):
        from core import character_store, design_store, style_packs, video_store
        from core.bot_content_studio_tools import _pack_matches
        from routes.video_routes import player_page

        editor = self.bots["Editor"]
        studio.edit_channel(self.channel["id"], style_pack=style_packs.CRAYON, aspect="9:16", fps=60)
        post = studio.create_post(self.channel["id"], "Where do library books come from?")
        studio.edit_channel(self.channel["id"], style_pack="motion-type")
        brief = call("content_studio_pipeline", editor, post_id=post["id"])
        self.assertIn("clean paper inserts", brief)
        beats = [
            {"kind": "scene", "say": "Look at this book.", "camera": "push",
             "scene": {"setting": "room", "cast": [{"character": "lead", "action": "point"}]}},
            {"kind": "scene", "bars": 1, "transition": "whip",
             "scene": {"setting": "paper", "props": [{"icon": "document"}, {"icon": "chart"}]}},
        ]
        for _ in range(2):
            self.assertIn("[Video:", call("video_create", editor, title=post["title"], content_post_id=post["id"], beats=beats))
        first, second = video_store.videos_for_chat(design_store.chat_key(None, editor))
        self.assertNotEqual(first["cast"][0]["character"], second["cast"][0]["character"])
        self.assertFalse(character_store.pending())
        self.assertEqual(first["style_preset"], style_packs.CRAYON)
        self.assertEqual(first["fps"], 60)
        self.assertEqual(first["aspects"], ["9:16"])
        self.assertEqual(first["beats"][0]["camera"], "still")
        self.assertEqual(first["beats"][1]["transition"], "cut")
        self.assertEqual(first["beats"][1]["scene"]["cast"], [])
        self.assertIn("#f7f3e8", player_page(first))
        _pack_matches(post, f"/api/videos/{first['id']}/renders/9-16-v1.mp4")
        wrong = video_store.create("Wrong style", look="nordic", owner="david", beats=[{"id": "a", "kind": "title", "bars": 1}])
        with self.assertRaisesRegex(StudioError, "Crayon Explainers needs"):
            _pack_matches(post, f"/api/videos/{wrong['id']}/renders/9-16-v1.mp4")

    def test_post_handoff_reads_latest_evidence_and_saves_timing_by_video_id(self):
        from core import design_store, video_narration, video_store

        channel_id = self.channel["id"]
        topic = studio.add_topic(self.niche["id"], "Why do leaves change colour?", "https://example.test/leaves")
        post = studio.create_post(channel_id, topic["title"], topic_id=topic["id"], script_ref="Leaves have different pigments.")
        editor = self.bots["Editor"]
        studio.add_evidence(post["id"], "shot_plan", {"plan": "SUPERSEDED SHOT"})
        studio.add_evidence(post["id"], "sources", {"sources": [{"url": "https://example.test/pigments"}]})
        project = video_store.create("Leaves", look="nordic", owner="david", chat_key_=design_store.chat_key(None, editor),
            beats=[{"id": "opening", "kind": "statement", "bars": 1, "text": "The colour changes"}])
        with patch.object(video_narration, "prepare", return_value=project) as measure:
            result = call("content_studio_save_shot_plan", editor, post_id=post["id"], video_id=project["id"])
        self.assertIn("Shot plan recorded", result)
        measure.assert_called_once_with(project["id"])
        brief = call("content_studio_pipeline", editor, post_id=post["id"])
        self.assertIn("The colour changes", brief)
        self.assertIn("https://example.test/pigments", brief)
        self.assertIn("Leaves have different pigments.", brief)
        self.assertNotIn("SUPERSEDED SHOT", brief)
        producer_brief = call("content_studio_pipeline", self.bots["Producer"], post_id=post["id"])
        self.assertNotIn("Leaves have different pigments.", producer_brief)
        self.assertNotIn('"characters"', call("content_studio_pipeline", editor, compact=True))

    def test_instructions_carry_the_narration_and_policy_rules(self):
        souls = {b["name"]: b["soul"] for b in team.build()["bots"]}
        for soul in souls.values():
            for phrase in ("doctor, lawyer, financial adviser or political expert", "No distress or rescue hooks",
                           "never post it on two of the team's own channels", "the label stays on every post"):
                self.assertIn(phrase, soul)
        self.assertIn("content_studio_check_post", souls["Evaluator"])
        self.assertIn("last 30 posts", souls["Evaluator"])
        self.assertIn("video_narrate", souls["Editor"])
        self.assertIn("content_studio_save_shot_plan", souls["Editor"])
        self.assertIn("narration.voice", souls["Editor"])
        self.assertIn("narration line", souls["Script Writer"])
        self.assertIn("shot plan", souls["Script Writer"])
        self.assertIn("content_studio_post_evidence", souls["Producer"])


def example_card(**extra):
    """An example format card for tests only (example.test links, made-up numbers): never shipped as data."""
    from datetime import date
    return {"name": "Impossible ability, one person at a time",
            "premise": "An impossible ability applied to everyone, revealed one person at a time.",
            "beats": ["hook", "rules of the premise", "repeating segment", "escalation", "twist", "payoff"],
            "length_min_s": 60, "length_max_s": 300, "source_niche": "Pop psychology",
            "audience": {"age_band": "16-30", "interests": "psychology, what-if questions", "platform": "youtube", "why": "Curiosity"},
            "do_not_use": ["Mister Glimpse", "see you on the other side"],
            "evidence": [{"url": "https://www.example.test/watch?v=abc", "channel": "Glimpse Lab", "views": 1200000, "age_days": 12,
                          "title": "What if you could see everyone's future wealth", "checked": date.today().isoformat()}], **extra}


def example_port(format_id, niche_id, **extra):
    from datetime import date
    return {"format_id": format_id, "niche_id": niche_id,
            "audience_match": "Both audiences are curious 16 to 30 year olds who watch what-if science videos on YouTube.",
            "audience_evidence": [{"url": "https://www.example.test/audience", "supports": "Viewer overlap", "checked": date.today().isoformat()}],
            "premise": "A hidden number floats above every animal and we read them one by one.", "subject": "Animal senses",
            "mascot": "Pip the owl", "style_pack": "motion-type", "thumbnail": "An owl with a glowing number above a crowd of animals",
            "example_title": "Every animal has a secret number", **extra}


class FormatToolTests(unittest.TestCase):
    """Format cards and the port strategy through the team's tools (Video Styles build spec section 2, build unit 2)."""

    def setUp(self):
        clean()
        wipe_studio()
        with patch.object(agent_service, "chat_endpoint", return_value={"id": "x"}, create=True):
            pkg.import_(pkg.inspect(pkg.canonical(team.build()))["token"])
        self.bots = {a["name"]: a["id"] for a in agent_service.list_agents()}
        self.patch = patch.object(delivery, "inbox_notifier", Fake())
        self.patch.start()
        self.niche = studio.create_niche("Animals")
        self.channel = studio.create_channel(self.niche["id"], "youtube", "@animals")

    def tearDown(self):
        self.patch.stop()
        clean()
        wipe_studio()
        bot_usage.update_settings(budget={"monthly_usd": None, "warn_percent": 80})

    def accepted_port(self):
        b = self.bots
        call("content_studio_save_format", b["Researcher"], **example_card())
        card = studio.list_formats()[0]
        call("content_studio_propose_port", b["Researcher"], **example_port(card["id"], self.niche["id"]))
        port = studio.list_ports()[0]
        call("content_studio_decide_port", b["Evaluator"], port_id=port["id"], verdict="accepted", reason="Same audience, cheap to make.")
        return card, studio.get_port(port["id"])

    def test_the_researcher_writes_cards_and_ports_and_the_evaluator_decides(self):
        b = self.bots
        self.assertIn("Only the Researcher", call("content_studio_save_format", b["Evaluator"], **example_card()))
        bad = example_card(evidence=[{"url": "https://www.example.test/x", "channel": "Glimpse Lab", "views": 900000, "checked": "last week"}])
        self.assertIn("is a date like", call("content_studio_save_format", b["Researcher"], **bad))
        self.assertEqual(studio.list_formats(), [], "a number without its date is not stored")
        out = call("content_studio_save_format", b["Researcher"], **example_card())
        self.assertIn("Propose a port", out)
        card = studio.list_formats()[0]
        self.assertEqual(card["created_by"], "Researcher")
        # Every built-in pack is built since Pack C (unit 6); a pack that cannot be used yet is played here by turning Pack C off.
        from core import style_packs
        unbuilt = patch.dict(style_packs.BUILT_IN["voxel-3d"], {"available": False, "note": "Not built yet."})
        unbuilt.start()
        self.addCleanup(unbuilt.stop)
        listing = call("content_studio_formats", b["Producer"])
        for text in ("Impossible ability", "Glimpse Lab", '"motion-type"', '"available": false'):
            self.assertIn(text, listing)
        # A port into a pack that is not built yet is proposed, but the checks say so and the Evaluator cannot accept it.
        out = call("content_studio_propose_port", b["Researcher"], **example_port(card["id"], self.niche["id"], style_pack="voxel-3d"))
        self.assertIn("cannot be made yet", out)
        heavy = studio.list_ports()[0]
        self.assertEqual(heavy["checks"]["ok"], False)
        self.assertIn("Only the Evaluator", call("content_studio_decide_port", b["Researcher"], port_id=heavy["id"], verdict="accepted", reason="x"))
        self.assertIn("the port checks refuse it", call("content_studio_decide_port", b["Evaluator"], port_id=heavy["id"], verdict="accepted", reason="x"))
        self.assertEqual(studio.get_port(heavy["id"])["status"], "proposed")
        call("content_studio_decide_port", b["Evaluator"], port_id=heavy["id"], verdict="rejected", reason="Pack B is not built.")
        self.assertEqual(studio.get_port(heavy["id"])["verdict_reason"], "Pack B is not built.")
        out = call("content_studio_propose_port", b["Researcher"], **example_port(card["id"], self.niche["id"]))
        self.assertIn("The Evaluator checks it and decides", out)
        port = studio.list_ports(status="proposed")[0]
        self.assertIn('"ok": true', call("content_studio_check_port", b["Producer"], port_id=port["id"]))
        self.assertIn("Only the Evaluator or Producer", call("content_studio_check_port", b["Editor"], port_id=port["id"]))
        self.assertIn("Pick its episodes", call("content_studio_decide_port", b["Evaluator"], port_id=port["id"], verdict="accepted", reason="Fits."))
        self.assertIn('"ports_accepted": [{"id": %d' % port["id"], call("content_studio_pipeline", b["Evaluator"]))

    def test_a_pick_keeps_a_ports_style_and_has_none_without_one(self):
        """As a person has it who set nothing: the port was accepted in a style; a plain pick has its own direction."""
        _, port = self.accepted_port()
        for title, more in (("Owls hunting at night", {"port_id": port["id"]}), ("Why cats purr", {})):
            topic = studio.add_topic(self.niche["id"], title, "https://t.example.test")
            call("content_studio_pick_topic", self.bots["Evaluator"], channel_id=self.channel["id"], topic_id=topic["id"], reason="x", **more)
        self.assertEqual({p["port_id"]: p["style_pack"] for p in studio.list_posts()}, {port["id"]: "motion-type", None: None})

    def test_a_ported_episode_is_picked_with_the_port_strategy_and_checked(self):
        from core import settings
        was = settings.get_setting("host_features") or {}
        settings.update_settings(host_features={**was, "studio_free_direction": False})     # a plain pick is made in Motion type
        self.addCleanup(settings.update_settings, host_features=was)
        b = self.bots
        card, port = self.accepted_port()
        strategies = {st["name"]: st["id"] for st in studio.list_strategies()}
        owls = studio.add_topic(self.niche["id"], "Owls hunting at night", "https://t.example.test")
        pick = dict(channel_id=self.channel["id"], topic_id=owls["id"], reason="Owls rise every autumn.", port_id=port["id"])
        self.assertIn("a pick from a port records a port-proven-format strategy",
                      call("content_studio_pick_topic", b["Evaluator"], **pick, strategy="trend-weighted"))
        self.assertIn("picks ported formats: pass port_id",
                      call("content_studio_pick_topic", b["Evaluator"], **{k: v for k, v in pick.items() if k != "port_id"}, strategy="port-proven-format"))
        self.assertIn("uses \"Mister Glimpse\"", call("content_studio_pick_topic", b["Evaluator"], **pick, title="Mister Glimpse reads owls"))
        self.assertIn("could be mistaken for the source video",
                      call("content_studio_pick_topic", b["Evaluator"], **pick, title="What if you could see everyone's future owls"))
        out = call("content_studio_pick_topic", b["Evaluator"], **pick, title="The number above every owl")
        self.assertIn("own concept, script and opening", out)
        post = studio.list_posts()[0]
        self.assertEqual((post["format_id"], post["port_id"], post["style_pack"], post["evaluator_strategy_id"], post["format"]),
                         (card["id"], port["id"], "motion-type", strategies["port-proven-format"], card["name"]))
        [kept] = studio.evidence(post["id"], "port")
        self.assertEqual((kept["body"]["format"]["evidence"][0]["views"], kept["body"]["port"]["mascot"]), (1200000, "Pip the owl"))
        # Series rule: the next episode needs its own concept.
        again = studio.add_topic(self.niche["id"], "How owls hunt at night", "https://t.example.test")
        self.assertIn("had the same concept", call("content_studio_pick_topic", b["Evaluator"], channel_id=self.channel["id"],
                                                   topic_id=again["id"], reason="x", port_id=port["id"], title="Owl numbers at night"))
        sharks = studio.add_topic(self.niche["id"], "Sharks sensing electricity", "https://t.example.test")
        self.assertIn("Script Writer writes it next", call("content_studio_pick_topic", b["Evaluator"], channel_id=self.channel["id"],
                                                           topic_id=sharks["id"], reason="x", port_id=port["id"]))
        # A plain pick still uses a plain strategy.
        plain = studio.add_topic(self.niche["id"], "Why cats purr", "https://t.example.test")
        call("content_studio_pick_topic", b["Evaluator"], channel_id=self.channel["id"], topic_id=plain["id"], reason="x")
        last = studio.list_posts()[-1]
        self.assertEqual((last["format_id"], last["style_pack"], last["evaluator_strategy_id"]), (None, "motion-type", strategies["trend-weighted"]))
        # The script and thumbnail keep the source's lines and names out.
        out = call("content_studio_save_script", b["Script Writer"], post_id=post["id"],
                   script="Owls hear mice under the snow. Owls track sound with uneven ears. See you on the other side!")
        self.assertIn('uses "see you on the other side"', out)
        call("content_studio_save_script", b["Script Writer"], post_id=post["id"],
             script="Owls hear mice under the snow. Their ears sit at different heights, so they can pinpoint a sound.",
             shot_plan="00:00-00:04 owl over snow")
        out = call("content_studio_record_render", b["Editor"], post_id=post["id"], status="ok", render_ref="/generated-files/owl.mp4",
                   thumbnail="Mister Glimpse next to an owl")
        self.assertEqual(studio.get_post(post["id"])["thumbnail"], "Mister Glimpse next to an owl")
        self.assertIn("policy checks stopped this post", call("content_studio_submit_post", b["Editor"], post_id=post["id"]))
        call("content_studio_record_render", b["Editor"], post_id=post["id"], status="ok", render_ref="/generated-files/owl.mp4",
             thumbnail="A snowy owl with a glowing number")
        self.assertIn("waits for the person's approval", call("content_studio_submit_post", b["Editor"], post_id=post["id"]))

    def test_a_dropped_port_strategy_stops_port_picks_and_an_old_team_gains_it_once(self):
        b = self.bots
        card, port = self.accepted_port()
        port_strategy = next(st for st in studio.list_strategies() if st["name"] == "port-proven-format")
        studio.drop_strategy(port_strategy["id"])
        topic = studio.add_topic(self.niche["id"], "Owls hunting at night", "https://t.example.test")
        out = call("content_studio_pick_topic", b["Evaluator"], channel_id=self.channel["id"], topic_id=topic["id"], reason="x", port_id=port["id"])
        self.assertIn("ports are not picked now", out)
        call("content_studio_pipeline", b["Evaluator"])
        self.assertEqual([st["status"] for st in studio.list_strategies() if st["name"] == "port-proven-format"], ["dropped"],
                         "a dropped strategy never comes back")
        studio._write("DELETE FROM strategies WHERE name = 'port-proven-format'")  # a team imported before unit 2
        call("content_studio_pipeline", b["Evaluator"])
        self.assertEqual([st["status"] for st in studio.list_strategies() if st["name"] == "port-proven-format"], ["active"])

    def test_formats_stay_in_their_account(self):
        b = self.bots
        self.accepted_port()
        try:
            with accounts.as_account("otheraccount"):
                self.assertEqual(studio.list_formats(), [])
                self.assertIn("Not run", call("content_studio_save_format", b["Researcher"], **example_card()))
                self.assertIn("Not run", call("content_studio_formats", b["Producer"]))
                self.assertEqual(studio.list_formats(), [])
            self.assertEqual(len(studio.list_formats()), 1)
        finally:
            close_all()

    def test_instructions_carry_formats_ports_and_the_series_rule(self):
        souls = {bot["name"]: bot["soul"] for bot in team.build()["bots"]}
        for phrase in ("content_studio_save_format", "content_studio_propose_port", "Every number keeps its source and date",
                       "do_not_use", "our own mascot", "unverified"):
            self.assertIn(phrase, souls["Researcher"])
        for phrase in ("content_studio_check_port", "content_studio_decide_port", "port-proven-format", "could be mistaken for the source",
                       "cost to make", "own concept, research and script"):
            self.assertIn(phrase, souls["Evaluator"])
        for phrase in ("port-proven-format", "content_studio_post_evidence", "ranks formats and style packs"):
            self.assertIn(phrase, souls["Producer"])
        self.assertIn("what the thumbnail shows", souls["Editor"])
        self.assertNotIn("\u2014", "".join(souls.values()), "no em-dashes in copy")


if __name__ == "__main__":
    unittest.main()
