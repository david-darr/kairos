"""A whole bot team from a chat (Kairos 2.3.1, 2026-12-14): draft_bot_team (core/bot_team_maker.py) and its install
and undo (services/bot_team_drafts.py, routes/bot_lifecycle_routes.py).

The draft makes nothing; the person's Install makes every bot, the team with its lead and instructions, the rooms and
the spend cap through the Bots tab's own package import. Held whatever the request says: every bot ends at Ask (even
where the account's default is Full), routines start paused, connections switch on only when the person's own
message asked for them, keys never pass, the same guard as create_bot, one owner. Undo removes what install made.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bot_team_maker.py
"""
import asyncio
import json
import unittest
from unittest.mock import patch

from bots_approvals_harness import DATA, ApprovalCase, make_bot, make_thread  # noqa: F401  (sets the data folder)

from core import account_migration, accounts, bot_team_maker as team_maker, tool_registry  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from services import bot_departments, bot_rooms, bot_team_drafts, bot_usage  # noqa: E402
from services.agent_service import agent_service  # noqa: E402
from services.task_service import task_service  # noqa: E402

account_migration.run(DATA.name, account="local")

CONNECTIONS = [{"id": "int-github", "name": "GitHub", "kind": "mcp_server"},
               {"id": "int-cf", "name": "Cloudflare", "kind": "mcp_server"}]


def chat(asked="Make me a research team with a lead, a writer and a checker."):
    sid = session_manager.create_session("A chat", owner_user="local")["id"]
    if asked is not None:
        session_manager.append_message(sid, "user", asked)
    return sid


def ctx(session, agent=None, **extra):
    return tool_registry.ToolContext(session_id=session, is_admin=True, turn_taint=TurnTaint(), agent_id=agent,
                                     owner_user="local", **extra)


async def call(args, context):
    return await tool_registry.call("draft_bot_team", args, context, tool_registry.OPENAI)


def team(**extra):
    args = {"team_name": "Field Desk", "description": "Researches and writes briefs.",
            "team_instructions": "Cite every source. Ask before sending anything.",
            "bots": [{"name": "Ada Lead", "role": "Leads the desk", "instructions": "Plan the work and review it.",
                      "lead": True, "color": "gold"},
                     {"name": "Ada Writer", "role": "Writes briefs", "instructions": "Plain sentences.",
                      "routines": [{"name": "Morning brief", "instructions": "Draft the morning brief.", "time": "07:30"}]},
                     {"name": "Ada Checker", "role": "Checks facts", "instructions": "Check each claim.",
                      "connections": ["GitHub"]}],
            "rooms": [{"name": "Drafts", "purpose": "Where briefs are drafted", "members": ["Ada Lead", "Ada Writer"],
                       "responder": "lead"}],
            "setup_notes": ["Sign in to GitHub in Settings first."]}
    args.update(extra)
    return args


def card_of(sid):
    rows = [m for m in session_manager.get_session(sid)["messages"] if m.get("type") == "bot_team_draft"]
    return rows[-1]["bot_team_draft"] if rows else None


def ours():
    return [a for a in agent_service.list_agents() if a["name"].startswith("Ada ")]


class Base(ApprovalCase):
    def setUp(self):
        super().setUp()
        import os
        for path in (bot_team_drafts.drafts_file(),):
            try:
                os.remove(path)
            except FileNotFoundError:
                pass
        for agent in ours():
            task_service.delete_agent_work(agent["id"])
            agent_service.delete(agent["id"])
        for room in bot_rooms.list_rooms("local", include_archived=True):
            if room["name"].startswith("Drafts"):
                bot_rooms.delete("local", room["id"])
        for t in bot_departments.list("local"):
            if t["name"].startswith("Field Desk"):
                bot_departments.delete(t["id"], "local")
        self.addCleanup(patch.stopall)
        patch("core.integrations.list_integrations", return_value=CONNECTIONS).start()
        # The account's default level is Full on a computer with machine access: install must still end at Ask.
        patch.object(accounts, "has_machine_access", return_value=True).start()


class Draft(Base):
    async def test_a_draft_makes_nothing_and_shows_a_card(self):
        sid = chat()
        text = await call(team(), ctx(sid))
        self.assertTrue(text.startswith("Drafted the team Field Desk with 3 bot(s) and 1 room(s)"), text)
        self.assertIn("stay off until the person turns them on", text)
        self.assertEqual(ours(), [], "nothing is made by drafting")
        card = card_of(sid)
        self.assertEqual([b["name"] for b in card["bots"]], ["Ada Lead", "Ada Writer", "Ada Checker"])
        self.assertTrue(card["bots"][0]["lead"])
        self.assertEqual(card["bots"][2]["connections"], ["GitHub"])
        self.assertEqual(card["rooms"], [{"name": "Drafts", "members": ["Ada Lead", "Ada Writer"]}])
        self.assertFalse(card["connections_on"])
        self.assertEqual(card["setup_notes"], ["Sign in to GitHub in Settings first."])

    async def test_bad_input_is_refused_plainly(self):
        sid = chat()
        cases = (({"bots": []}, "bots is a list of 1 to"),
                 ({"bots": [{"name": "Ada X", "role": "x"}] * 2}, "two bots are called"),
                 ({"bots": [{"name": "Ada X", "role": "x", "connections": ["Slack"]}]}, "no connection called 'Slack'"),
                 ({"bots": [{"name": "Ada X", "role": "x", "lead": True}, {"name": "Ada Y", "role": "y", "lead": True}]}, "only one bot leads"),
                 ({"bots": [{"name": "Ada X", "role": "x", "approval_mode": "full"}]}, "a bot has no approval_mode"),
                 ({"rooms": [{"name": "R", "members": ["Nobody"]}]}, "is not one of the drafted bots"),
                 ({"monthly_cap_usd": -5}, "monthly_cap_usd is a dollar amount"),
                 ({"endpoint_id": "x"}, "cannot be set here"),
                 ({"bots": [{"name": "Ada X", "role": "x", "model": "x", "model_tier": "strong"}]}, "give model or model_tier"))
        for extra, words in cases:
            text = await call(team(**extra), ctx(sid))
            self.assertTrue(text.startswith("Not drafted:") and words in text, (extra, text))
        self.assertIsNone(card_of(sid))

    async def test_a_key_in_the_draft_is_refused(self):
        sid = chat()
        args = team()
        args["bots"][0]["instructions"] = "Use api_key: sk-ant-abcdefghijklmnopqrstuvwxyz0123 for calls."
        text = await call(args, ctx(sid))
        self.assertTrue(text.startswith("Not drafted:") and "secret" in text, text)

    async def test_it_needs_the_persons_own_ask(self):
        sid = chat(asked="What is the weather like?")
        text = await call(team(), ctx(sid))
        self.assertTrue(text.startswith("Not drafted: the person's latest message does not ask"), text)
        sid = chat(asked="Set up a team for my launch.")
        self.assertTrue((await call(team(), ctx(sid))).startswith("Drafted"))

    async def test_not_on_a_turn_that_read_outside_content(self):
        sid = chat()
        context = ctx(sid)
        context.turn_taint.mark("web page")
        text = await call(team(), context)
        self.assertTrue(text.startswith("Not drafted: this turn read outside content"), text)

    async def test_another_bots_conversation_cannot_draft(self):
        bot = make_bot("Helper")
        sid = make_thread(bot)
        session_manager.append_message(sid, "user", "Make me a team of bots.")
        hidden = {s.name for s in tool_registry.specs(tool_registry.OPENAI, is_admin=True, agent=True, bot_id=bot)}
        self.assertNotIn("draft_bot_team", hidden)
        self.assertIn("draft_bot_team", {s.name for s in tool_registry.specs(tool_registry.OPENAI, is_admin=True)})
        text = await call(team(), ctx(sid, agent=bot))
        self.assertTrue(text.startswith("Not drafted: only Kairos and Kip make bots"), text)

    async def test_a_new_draft_replaces_the_last_in_the_same_chat(self):
        sid = chat()
        await call(team(), ctx(sid))
        first = card_of(sid)["draft_id"]
        session_manager.append_message(sid, "user", "Change the team: call it Field Desk Two.")
        await call(team(team_name="Field Desk Two"), ctx(sid))
        self.assertEqual(bot_team_drafts.public(bot_team_drafts.get(first, "local"))["status"], "replaced")
        with self.assertRaises(bot_team_drafts.DraftError):
            bot_team_drafts.install(first, "local")

    async def test_an_hourly_cap(self):
        sid = chat()
        for _ in range(team_maker.DRAFTS_PER_HOUR):
            self.assertTrue((await call(team(), ctx(sid))).startswith("Drafted"))
        text = await call(team(), ctx(sid))
        self.assertTrue(text.startswith("Not drafted:") and "last hour" in text, text)


class Install(Base):
    async def test_install_makes_the_whole_team_at_ask_with_paused_routines(self):
        sid = chat()
        await call(team(monthly_cap_usd=40), ctx(sid))
        draft = card_of(sid)["draft_id"]
        before = bot_usage.settings()["budget"]
        status = bot_team_drafts.install(draft, "local")
        self.assertEqual(status["status"], "installed")
        self.assertFalse([w for w in status["warnings"] if "Full approval" in w], "the card never says Full")
        made = {a["name"]: a for a in ours()}
        self.assertEqual(set(made), {"Ada Lead", "Ada Writer", "Ada Checker"})
        for agent in made.values():
            self.assertEqual(agent["approval_mode"], "ask", agent["name"])
            self.assertEqual(agent.get("integration_ids") or [], [], "connections stay off when not asked for")
        self.assertEqual(made["Ada Writer"]["soul"], "Plain sentences.")
        routines = [t for t in task_service.list_tasks() if t.get("agent_id") == made["Ada Writer"]["id"]]
        self.assertEqual([(t["name"], t.get("enabled")) for t in routines], [("Morning brief", False)])
        teams = [t for t in bot_departments.list("local") if t["name"] == "Field Desk"]
        self.assertEqual(len(teams), 1)
        self.assertEqual({b["id"] for b in bot_departments.members(teams[0]["id"], "local")}, {a["id"] for a in made.values()})
        self.assertIn("Cite every source", bot_departments.instructions(teams[0]["id"], "local")["text"])
        rooms = [r for r in bot_rooms.list_rooms("local") if r["id"] in status["room_ids"]]
        self.assertEqual([r["name"] for r in rooms], ["Drafts"])
        self.assertEqual(status["team_ids"], [teams[0]["id"]])
        cap = bot_usage.settings()["budget"]["monthly_usd"]
        self.assertEqual(cap, 40 if before["monthly_usd"] is None else min(before["monthly_usd"], 40))
        with self.assertRaises(bot_team_drafts.DraftError):
            bot_team_drafts.install(draft, "local")

    async def test_connections_switch_on_when_the_person_asked(self):
        sid = chat(asked="Make me a research team, and connect the checker to my GitHub.")
        text = await call(team(), ctx(sid))
        self.assertIn("switch on at install", text)
        self.assertTrue(card_of(sid)["connections_on"])
        bot_team_drafts.install(card_of(sid)["draft_id"], "local")
        made = {a["name"]: a for a in ours()}
        self.assertEqual(made["Ada Checker"]["integration_ids"], ["int-github"])
        self.assertEqual(made["Ada Lead"].get("integration_ids") or [], [])
        self.assertEqual(made["Ada Checker"]["approval_mode"], "ask")

    def test_consent_reads_the_persons_own_words(self):
        names = {"GitHub", "Cloudflare"}
        self.assertEqual(team_maker.consented("Make a team. No connections please.", names), set())
        self.assertEqual(team_maker.consented("Make a team, don't connect anything.", names), set())
        self.assertEqual(team_maker.consented("Make a team without any connectors.", names), set())
        self.assertEqual(team_maker.consented("Make a team and connect them to my tools.", names), names)
        self.assertEqual(team_maker.consented("Don't connect Cloudflare, but hook up GitHub.", names), {"GitHub"})
        self.assertEqual(team_maker.consented("Use GitHub for the checker.", names), {"GitHub"})
        self.assertEqual(team_maker.consented("Make me a research team.", names), set())

    async def test_only_the_named_connection_switches_on(self):
        sid = chat(asked="Make me a research team; the checker can use GitHub, and the lead Cloudflare is off limits: don't connect Cloudflare.")
        args = team()
        args["bots"][0]["connections"] = ["Cloudflare"]
        await call(args, ctx(sid))
        card = card_of(sid)
        self.assertEqual(card["bots"][0]["connections_on"], [])
        self.assertEqual(card["bots"][2]["connections_on"], ["GitHub"])
        bot_team_drafts.install(card["draft_id"], "local")
        made = {a["name"]: a for a in ours()}
        self.assertEqual(made["Ada Lead"].get("integration_ids") or [], [])
        self.assertEqual(made["Ada Checker"]["integration_ids"], ["int-github"])

    async def test_a_failed_install_removes_everything_and_puts_the_cap_back(self):
        sid = chat()
        await call(team(monthly_cap_usd=1), ctx(sid))
        draft = card_of(sid)["draft_id"]
        before = bot_usage.settings()["budget"]
        # Fail after the import made everything and its policy section lowered the cap.
        with patch.object(bot_team_drafts, "_lead_problem", side_effect=RuntimeError("store refused")):
            with self.assertRaises(RuntimeError):
                bot_team_drafts.install(draft, "local")
        self.assertNotEqual(before, {"monthly_usd": 1}, "the cap was not already 1")
        self.assertEqual(ours(), [])
        self.assertFalse([t for t in bot_departments.list("local") if t["name"] == "Field Desk"])
        self.assertEqual(bot_usage.settings()["budget"], before)
        self.assertEqual(bot_team_drafts.public(bot_team_drafts.get(draft, "local"))["status"], "draft")

    async def test_installed_rows_are_never_trimmed(self):
        sid = chat()
        await call(team(), ctx(sid))
        draft = card_of(sid)["draft_id"]
        bot_team_drafts.install(draft, "local")
        with patch.object(bot_team_drafts, "KEEP", 2):
            for n in range(5):
                bot_team_drafts.save(owner="other", session_id=f"s{n}", package={}, models={}, connections={},
                                     connections_on=False, summary={})
        self.assertEqual(bot_team_drafts.get(draft, "local")["status"], "installed")
        self.assertEqual(sum(1 for r in bot_team_drafts._all() if r.get("owner") == "other"), 2)

    async def test_a_chat_with_no_owner_drafts_for_the_local_person(self):
        sid = session_manager.create_session("A channel chat")["id"]
        session_manager.append_message(sid, "user", "Make me a team of bots.")
        context = tool_registry.ToolContext(session_id=sid, is_admin=True, turn_taint=TurnTaint(), owner_user=None)
        self.assertTrue((await call(team(), context)).startswith("Drafted"))
        self.assertEqual(bot_team_drafts.install(card_of(sid)["draft_id"], "local")["status"], "installed")

    async def test_the_chat_can_change_the_bots_its_team_installed(self):
        sid = chat()
        await call(team(), ctx(sid))
        draft = card_of(sid)["draft_id"]
        session_manager.append_message(sid, "user", "Rename Ada Writer to Ada Scribe and make her instructions shorter.")
        update = lambda args, sess: tool_registry.call("update_bot", args, ctx(sess), tool_registry.OPENAI)
        before = await update({"bot_id": "Ada Writer", "name": "Ada Scribe"}, sid)
        self.assertTrue(before.startswith("Not changed:"), "nothing to change before install")
        bot_team_drafts.install(draft, "local")
        text = await update({"bot_id": "Ada Writer", "name": "Ada Scribe", "instructions": "Short sentences."}, sid)
        self.assertTrue(text.startswith("Changed Ada Scribe"), text)
        scribe = next(a for a in ours() if a["name"] == "Ada Scribe")
        self.assertEqual((scribe["soul"], scribe["approval_mode"]), ("Short sentences.", "ask"))
        # Another conversation cannot change them, by name or id.
        other = chat(asked="Rename Ada Lead to Boss.")
        for ident in ("Ada Lead", next(a["id"] for a in ours() if a["name"] == "Ada Lead")):
            self.assertTrue((await update({"bot_id": ident, "name": "Boss"}, other)).startswith("Not changed:"))
        # Fields outside update_bot still cannot be set.
        self.assertTrue((await update({"bot_id": "Ada Scribe", "approval_mode": "full"}, sid)).startswith("Not changed:"))
        # After Undo the bots are gone and nothing can be changed.
        await bot_team_drafts.undo(draft, "local")
        self.assertTrue((await update({"bot_id": "Ada Scribe", "name": "X"}, sid)).startswith("Not changed:"))

    async def test_a_long_room_purpose_still_installs(self):
        from services import bot_rooms as rooms_svc
        self.assertEqual(rooms_svc.CONTEXT_MAX, team_maker.ROOM_CONTEXT_MAX)
        self.assertEqual(rooms_svc.DESCRIPTION_MAX, team_maker.ROOM_DESCRIPTION_MAX)
        patch.object(team_maker, "DRAFTS_PER_HOUR", 100).start()   # fifteen drafts in one test
        for length in (60, 61, 120, 121, 400):
            for letter in ("a", "\u00e9", "\u65e5"):
                for room in rooms_svc.list_rooms("local", include_archived=True):
                    if room["name"].startswith("Drafts"):
                        rooms_svc.delete("local", room["id"])
                for agent in ours():
                    task_service.delete_agent_work(agent["id"])
                    agent_service.delete(agent["id"])
                for t in bot_departments.list("local"):
                    if t["name"].startswith("Field Desk"):
                        bot_departments.delete(t["id"], "local")
                sid = chat()
                purpose = letter * length
                drafted = await call(team(rooms=[{"name": "Drafts", "purpose": purpose, "instructions": "Be brief."}]), ctx(sid))
                self.assertTrue(drafted.startswith("Drafted"), drafted)
                status = bot_team_drafts.install(card_of(sid)["draft_id"], "local")
                self.assertEqual(status["status"], "installed", (length, letter))
                room = next(r for r in rooms_svc.list_rooms("local") if r["id"] in status["room_ids"])
                full = rooms_svc.get(room["id"], "local")
                self.assertLessEqual(len(room.get("context") or ""), 60)
                if length > 60:
                    self.assertIn(purpose, full.get("bulletin") or "", (length, letter))
                    self.assertIn("Be brief.", full.get("bulletin") or "")

    async def test_a_lead_that_could_not_be_set_is_said_plainly(self):
        from fastapi import HTTPException
        sid = chat()
        await call(team(), ctx(sid))
        with patch.object(bot_departments, "set_chief", side_effect=HTTPException(409, "The chief needs an available model with tools")):
            status = bot_team_drafts.install(card_of(sid)["draft_id"], "local")
        self.assertEqual(status["status"], "installed")
        self.assertFalse(status["lead_ok"])
        self.assertTrue(any("could not be made the team's lead" in w for w in status["warnings"]), status["warnings"])
        team_row = next(t for t in bot_departments.list("local") if t["id"] in status["team_ids"])
        self.assertFalse(team_row.get("chief_bot_id"), "the card reads the real team, not the draft flag")

    async def test_another_account_cannot_see_or_install_it(self):
        sid = chat()
        await call(team(), ctx(sid))
        draft = card_of(sid)["draft_id"]
        with self.assertRaises(KeyError):
            bot_team_drafts.get(draft, "someone-else")
        with self.assertRaises(KeyError):
            bot_team_drafts.install(draft, "someone-else")
        self.assertEqual(ours(), [])

    async def test_undo_removes_what_install_made_and_puts_the_cap_back(self):
        sid = chat()
        await call(team(monthly_cap_usd=1), ctx(sid))
        draft = card_of(sid)["draft_id"]
        before = bot_usage.settings()["budget"]
        status = bot_team_drafts.install(draft, "local")
        self.assertTrue(ours())
        removed = await bot_team_drafts.undo(draft, "local")
        self.assertEqual(removed["status"], "removed")
        self.assertEqual(ours(), [])
        self.assertFalse([t for t in bot_departments.list("local") if t["id"] in status["team_ids"]])
        self.assertFalse([r for r in bot_rooms.list_rooms("local", include_archived=True) if r["id"] in status["room_ids"]])
        self.assertEqual(bot_usage.settings()["budget"], before)
        with self.assertRaises(bot_team_drafts.DraftError):
            await bot_team_drafts.undo(draft, "local")

    async def test_a_model_pick_and_a_tier(self):
        from core import model_endpoints
        if not any(e["name"] == "Claude Code" for e in model_endpoints.list_endpoints()):
            model_endpoints.create_endpoint("Claude Code", kind="claude_cli")
        cli = next(e for e in model_endpoints.list_endpoints() if e["name"] == "Claude Code")
        sid = chat()
        args = team()
        args["bots"][0].update(model="Claude Code", model_version="claude-opus-5-5")
        args["bots"][1]["model_tier"] = "light"
        await call(args, ctx(sid))
        bot_team_drafts.install(card_of(sid)["draft_id"], "local")
        lead = next(a for a in ours() if a["name"] == "Ada Lead")
        self.assertEqual((lead["endpoint_id"], lead.get("model_override")), (cli["id"], "claude-opus-5-5"))


class Routes(Base):
    async def test_the_routes_install_read_and_undo_for_the_owner(self):
        from fastapi import HTTPException
        from routes import bot_lifecycle_routes as routes
        sid = chat()
        await call(team(), ctx(sid))
        draft = card_of(sid)["draft_id"]
        self.assertEqual((await routes.team_draft(draft, user="local"))["status"], "draft")
        with self.assertRaises(HTTPException) as caught:
            await routes.team_draft(draft, user="someone-else")
        self.assertEqual(caught.exception.status_code, 404)
        self.assertEqual((await routes.team_draft_install(draft, user="local"))["status"], "installed")
        with self.assertRaises(HTTPException) as caught:
            await routes.team_draft_install(draft, user="local")
        self.assertEqual(caught.exception.status_code, 409)
        self.assertEqual((await routes.team_draft_undo(draft, user="local"))["status"], "removed")
        self.assertNotIn("package", json.dumps(await routes.team_draft(draft, user="local")).split('"summary"')[0])


if __name__ == "__main__":
    unittest.main()
