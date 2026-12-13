"""Bots C1c: where an incident goes (2026-11-17).

A bot with a team Chief reports to it; a bot with none reports to Kip while Kip exists and is on, else to the person; a
failure inside a chief's own incident thread goes to the person, so nothing bounces between a Chief and Kip; Kip, as the
fallback, can read and retry but is given nothing else. Escalations stay off until the person turns them on.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bots_team_escalation.py
"""
import asyncio
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
from test_bots_departments import TeamsCase, agent_service, teams
from core.session_manager import session_manager
from services import bot_attention, bot_chief, bot_incidents as incidents


class Case(TeamsCase):
    def setUp(self):
        super().setUp()
        incidents._path().unlink(missing_ok=True)
        for patcher in (patch.object(bot_attention, "owns", side_effect=lambda s, u: s.get("owner_user") == u),
                        patch.object(incidents, "_notify")):
            started = patcher.start()
            self.addCleanup(patcher.stop)
            if patcher.attribute == "_notify":
                self.notify = started
        self.addCleanup(bot_chief.register_fallback, None)
        bot_chief.register_fallback(bot_chief.front_desk_fallback)   # what incidents.start() does at boot

    def kip(self, enabled=True, owner="local"):
        kip = self.bot("Kip" if owner == "local" else f"Kip {owner}")
        agent_service.mutate_bot(kip["id"], lambda a: a.update(builtin="front_desk", enabled=enabled, owner_user=owner))
        return kip

    def conversation(self, bot, title="Failed job", **thread):
        s = session_manager.create_session(title, owner_user="local")
        agent_service.make_agent_chat(s["id"], bot)
        if thread:
            session_manager.set_thread(s["id"], **thread)
        session_manager.append_message(s["id"], "user", "Check totals")
        session_manager.append_message(s["id"], "assistant", "Provider failed", status="failed")
        return s["id"]

    def report(self, bot, sid, kind="failed", **kw):
        with patch.object(incidents, "_dispatch", new=AsyncMock(return_value={"accepted": True})) as dispatch:
            row = asyncio.run(incidents.report(bot["id"], sid, kind, "It failed", **kw))
        return row, dispatch


class WhereAnIncidentGoes(Case):
    def test_a_bot_with_no_chief_reports_to_kip(self):
        kip = self.kip()
        bot = self.bot("Loner")
        row, dispatch = self.report(bot, self.conversation(bot))
        self.assertEqual((row["chief_bot_id"], row["delivery"]), (kip["id"], "chief"))
        self.assertEqual(dispatch.await_args_list[-1].args[0], kip["id"])
        self.notify.assert_not_called()

    def test_a_bot_on_a_team_with_a_chief_reports_to_that_chief_even_when_kip_exists(self):
        kip = self.kip()
        chief, team = self.team()
        bot = self.bot("Worker", section="Research")
        teams.set_chief(team["id"], chief["id"])
        row, dispatch = self.report(bot, self.conversation(bot))
        self.assertEqual((row["chief_bot_id"], row["delivery"]), (chief["id"], "chief"))
        self.assertNotEqual(row["chief_bot_id"], kip["id"])

    def test_a_team_without_a_chief_falls_to_kip(self):
        kip = self.kip()
        bot, _ = self.team()
        row, _ = self.report(bot, self.conversation(bot))
        self.assertEqual(row["chief_bot_id"], kip["id"])

    def test_the_chief_itself_reports_to_kip(self):
        kip = self.kip()
        chief, team = self.team()
        teams.set_chief(team["id"], chief["id"])
        row, _ = self.report(chief, self.conversation(chief))
        self.assertEqual(row["chief_bot_id"], kip["id"])

    def test_a_disabled_or_missing_kip_leaves_it_with_the_person(self):
        bot = self.bot("Loner")
        row, dispatch = self.report(bot, self.conversation(bot), event_id="none")
        self.assertEqual((row["chief_bot_id"], row["delivery"]), (None, "person"), "no Kip at all")
        self.kip(enabled=False)
        other = self.conversation(bot)
        row, dispatch = self.report(bot, other, event_id="off")
        self.assertEqual((row["chief_bot_id"], row["delivery"]), (None, "person"), "Kip is off")
        self.assertEqual(self.notify.call_count, 2)

    def test_kip_is_not_the_fallback_until_it_is_registered(self):
        self.kip()
        bot_chief.register_fallback(None)
        bot = self.bot("Loner")
        row, _ = self.report(bot, self.conversation(bot))
        self.assertEqual(row["delivery"], "person")

    def test_start_registers_kip_as_the_fallback_chief(self):
        bot_chief.register_fallback(None)
        with patch.object(incidents, "_started", False), patch.object(incidents.events, "subscribe"):
            incidents.start()
        self.assertIs(bot_chief._fallback, bot_chief.front_desk_fallback)
        self.addCleanup(setattr, incidents, "_started", incidents._started)

    def test_a_routine_failure_event_reaches_the_team_chief_through_the_event_bus(self):
        chief, team = self.team()
        bot = self.bot("Worker", section="Research")
        teams.set_chief(team["id"], chief["id"])
        sid = self.conversation(bot)
        event = {"type": "routine.failed", "message": "Weekly digest failed after its retries.", "agent_id": bot["id"],
                 "session_id": sid, "run_id": "run-1"}

        async def go():
            with patch.object(incidents, "_dispatch", new=AsyncMock(return_value={"accepted": True})) as dispatch:
                incidents.ingest_event(event)
                await asyncio.gather(*incidents._tasks)
            return dispatch
        dispatch = asyncio.run(go())
        row = incidents.listing("local", bot["id"])[-1]
        self.assertEqual((row["kind"], row["chief_bot_id"], row["delivery"]), ("routine-failed", chief["id"], "chief"))
        self.assertEqual(dispatch.await_args_list[-1].args[0], chief["id"])


class NoPingPong(Case):
    def test_a_failure_in_kips_incident_thread_goes_to_the_person_not_back_to_a_chief(self):
        kip = self.kip()
        bot = self.bot("Loner")
        row, _ = self.report(bot, self.conversation(bot))
        notice = row["chief_thread_id"]
        self.assertEqual(session_manager.get_session(notice)["title"], "Team incidents")
        again, dispatch = self.report(kip, notice, event_id="in-notice")
        self.assertEqual((again["chief_bot_id"], again["delivery"]), (None, "person"))
        dispatch.assert_not_awaited()

    def test_a_failure_in_a_chiefs_incident_thread_goes_to_the_person_not_to_kip(self):
        self.kip()
        chief, team = self.team()
        bot = self.bot("Worker", section="Research")
        teams.set_chief(team["id"], chief["id"])
        row, _ = self.report(bot, self.conversation(bot))
        again, dispatch = self.report(chief, row["chief_thread_id"], event_id="in-notice")
        self.assertEqual((again["chief_bot_id"], again["delivery"]), (None, "person"))
        dispatch.assert_not_awaited()

    def test_renaming_the_incidents_thread_does_not_lift_the_guard(self):
        self.kip()
        chief, team = self.team()
        bot = self.bot("Worker", section="Research")
        teams.set_chief(team["id"], chief["id"])
        row, _ = self.report(bot, self.conversation(bot))
        session_manager.rename_session(row["chief_thread_id"], "Stuff")
        again, dispatch = self.report(chief, row["chief_thread_id"], event_id="renamed")
        self.assertEqual((again["chief_bot_id"], again["delivery"]), (None, "person"))

    def test_kip_failing_on_its_own_goes_to_the_person(self):
        kip = self.kip()
        row, _ = self.report(kip, self.conversation(kip))
        self.assertEqual((row["chief_bot_id"], row["delivery"]), (None, "person"))

    def test_a_flapping_bot_is_muted_after_five_reports_an_hour(self):
        self.kip()
        bot = self.bot("Loner")
        sid = self.conversation(bot)
        with patch.object(incidents, "_dispatch", new=AsyncMock(return_value={"accepted": True})) as dispatch:
            rows = [asyncio.run(incidents.report(bot["id"], sid, "failed", "again", event_id=str(n))) for n in range(9)]
        self.assertEqual([r["delivery"] for r in rows].count("muted"), 4)
        self.assertLessEqual(dispatch.await_count, 5 + 2, "five reports and at most two retries ever reach a chief")


class AcrossAccounts(Case):
    """The base case owns a bot by its own owner_user field (nothing is pinned to one person here)."""

    def test_kip_of_one_account_is_no_chief_for_another_accounts_bots(self):
        kip_a = self.kip(owner="alice")
        bot_b = self.bot("Loner")
        agent_service.mutate_bot(bot_b["id"], lambda a: a.update(owner_user="bob"))
        self.assertIsNone(bot_chief.chief_for(bot_b["id"]))
        for action in bot_chief.INCIDENT_ACTIONS:
            with self.assertRaises(HTTPException):
                bot_chief.authorize(kip_a["id"], action, bot_b["id"])

    def test_each_account_gets_its_own_kip(self):
        kip_a, kip_b = self.kip(owner="alice"), self.kip(owner="bob")
        mine, yours = self.bot("Mine"), self.bot("Yours")
        agent_service.mutate_bot(mine["id"], lambda a: a.update(owner_user="alice"))
        agent_service.mutate_bot(yours["id"], lambda a: a.update(owner_user="bob"))
        self.assertEqual(bot_chief.chief_for(mine["id"]), kip_a["id"])
        self.assertEqual(bot_chief.chief_for(yours["id"]), kip_b["id"])
        with self.assertRaises(HTTPException):
            bot_chief.authorize(kip_a["id"], "retry_thread", yours["id"])


class WhatKipMayDo(Case):
    def test_kip_can_read_and_retry_for_a_bot_without_a_chief_and_nothing_more(self):
        kip, bot = self.kip(), self.bot("Loner")
        for action in bot_chief.INCIDENT_ACTIONS:
            self.assertTrue(bot_chief.authorize(kip["id"], action, bot["id"]))
        for action in ("close_thread", "propose_team_setup", "create_room", "roster"):
            with self.assertRaises(HTTPException):
                bot_chief.authorize(kip["id"], action, bot["id"])

    def test_kip_has_no_say_over_a_bot_that_has_its_own_chief(self):
        kip = self.kip()
        chief, team = self.team()
        worker = self.bot("Worker", section="Research")
        teams.set_chief(team["id"], chief["id"])
        with self.assertRaises(HTTPException):
            bot_chief.authorize(kip["id"], "retry_thread", worker["id"])

    def test_an_ordinary_bot_is_no_fallback_chief(self):
        self.kip()
        other, bot = self.bot("Other"), self.bot("Loner")
        with self.assertRaises(HTTPException):
            bot_chief.authorize(other["id"], "retry_thread", bot["id"])
        self.assertEqual(bot_chief.prompt(other["id"]), "")

    def test_kip_is_told_what_the_incidents_thread_is_for(self):
        kip = self.kip()
        self.assertIn("read_incidents", bot_chief.prompt(kip["id"]))
        self.assertIn("never widen", bot_chief.prompt(kip["id"]))


class EscalationsStayOffByDefault(Case):
    def test_off_by_default_and_never_to_the_fallback(self):
        from services import bot_peers
        self.assertFalse(bot_peers.DEFAULTS["chief_escalations"])
        self.assertFalse(bot_peers.DEFAULTS["loop_guard"]["enabled"])
        self.kip()
        bot = self.bot("Loner")
        self.assertTrue(asyncio.run(incidents.report(bot["id"], self.conversation(bot), "needs-input"))["suppressed"])
        with patch("services.bot_peers.state_path", return_value=incidents._path().with_name("peers.json")):
            incidents._path().parent.mkdir(parents=True, exist_ok=True)
            incidents._path().with_name("peers.json").write_text('{"version": 1, "chief_escalations": true}', encoding="utf-8")
            sid = self.conversation(bot)
            self.assertTrue(asyncio.run(incidents.report(bot["id"], sid, "needs-input"))["suppressed"],
                            "on, but only a team's own Chief hears an escalation")


if __name__ == "__main__":
    unittest.main()
