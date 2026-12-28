"""The background learner: what counts as worth learning, one cheap call, no near duplicates, failure and correction
fix the card, taint waits, budget caps, usage labelled learning. Fake models only.
Offline: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_know_how_learner.py
"""
import asyncio
import json
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import scripts.no_real_models  # noqa: E402,F401  (a real model's program is refused)
_DATA = tempfile.TemporaryDirectory(prefix="know-how-learn-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ.pop("AUTH_ENABLED", None)

from core import chat_bot, host_features, model_endpoints, runs, session_manager_store
from core.auth import SINGLE_USER
from core.session_manager import session_manager
from services import bot_side_jobs, know_how, know_how_learner as learner, know_how_lookup
from feature_isolation import start_off  # noqa: E402

start_off(*"know_how know_how_lookup know_how_profile know_how_calls know_how_learner "
           "learning_offer skill_sharing_by_level side_jobs_any_model".split())   # each is switched on where it is tested

ON = {"know_how": True, "know_how_learner": True, "know_how_lookup": True}
ASK = "publish the monthly newsletter to subscribers"
DRAFT = {"cards": [{"item": 1, "title": "Publish the newsletter", "when_to_use": "Publishing the monthly newsletter to subscribers",
                    "steps": ["Open the draft folder", "Spell check", "Schedule it"], "tools": ["made_up"], "gotchas": []}]}


def flags(value=ON):
    return patch.object(host_features, "_overrides", return_value=dict(value))


def timeline(tools=("read_file", "write_repo_file", "schedule_email"), ok=True, body=""):
    rows = []
    for name in tools:
        data = {"path": "drafts/news.md"}
        if body:
            data["body"] = body
        rows.append({"kind": "tool_started", "name": name, "detail": json.dumps(data)})
        rows.append({"kind": "tool_finished", "name": name, "ok": ok, "detail": "SECRET OUTPUT never read"})
    return rows


def see(request=ASK, status="done", tainted=False, bot_id=None, session_id="s1", tl=None, reply="Done."):
    return learner.observe(SINGLE_USER, kind="bot" if bot_id else "chat", ref=session_id, name="Scout", request=request,
                           reply=reply, timeline=timeline() if tl is None else tl, status=status, tainted=tainted,
                           bot_id=bot_id, session_id=session_id)


class LearnerCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        know_how.DB_FILE = os.path.join(self.tmp.name, "cards.sqlite")
        know_how.set_settings(SINGLE_USER, turned_on=True)    # the person turned it on
        learner._PENDING.clear(), learner._TIMERS.clear(), learner._LAST.clear(), learner._HOLD.clear(), know_how_lookup._SHOWN.clear()
        self.calls = []
        self.answer = DRAFT
        def fake(prompt, system):
            self.calls.append((prompt, system))
            return json.dumps(self.answer)
        learner.set_generate(fake)

    def tearDown(self):
        learner.set_generate(None)
        know_how.DB_FILE = None
        self.tmp.cleanup()

    def learn(self, **kw):
        out = see(**kw)
        asyncio.run(learner.flush())
        return out


class GateTests(LearnerCase):
    def test_off_trivial_and_no_helper_make_no_call(self):
        with flags({"know_how": True}):
            self.assertEqual(see(), "off")
        with flags():
            self.assertEqual(see(tl=timeline(("read_file", "read_file"))), "trivial")
            self.assertEqual(see(request="hi"), "trivial")
            self.assertEqual(see(tl=timeline(ok=False)), "trivial")
            learner.set_generate(None)
            with patch.object(model_endpoints, "list_endpoints", return_value=[]):
                self.assertEqual(see(), "no-helper")
        self.assertEqual(self.calls, [])

    def test_learns_one_card_and_reuses_it_without_a_second_call(self):
        with flags():
            self.assertEqual(self.learn(), "queued")
            cards = know_how.list_cards(SINGLE_USER)
            self.assertEqual(len(cards), 1)
            self.assertEqual(cards[0]["tools"], ["read_file", "write_repo_file", "schedule_email"])   # really used
            self.assertEqual(cards[0]["last_result"], "worked")
            self.assertEqual(self.learn(session_id="s2"), "known")
        self.assertEqual(len(self.calls), 1)

    def test_outputs_and_bodies_never_reach_the_model_or_the_card(self):
        body = "Dear valued customer your account ending 4411 has been charged twice this month please call us"
        self.answer = {"cards": [{"item": 1, "title": "Publish newsletter", "when_to_use": "newsletter monthly subscribers",
                                  "steps": ["Send this: " + body, "Schedule it"], "gotchas": []}]}
        with flags():
            self.learn(tl=timeline(body=body))
        self.assertNotIn("SECRET OUTPUT", self.calls[0][0])
        self.assertNotIn("charged twice", self.calls[0][0])
        self.assertEqual(know_how.list_cards(SINGLE_USER)[0]["steps"], ["Schedule it"])

    def test_tainted_turn_waits_for_approval(self):
        with flags():
            self.learn(tainted=True)
            card = know_how.list_cards(SINGLE_USER)[0]
            self.assertEqual(card["status"], "waiting")
            self.assertEqual(know_how.search(SINGLE_USER, ASK), [])

    def test_bot_private_and_off(self):
        know_how.set_bot_mode(SINGLE_USER, "b1", "private")
        know_how.set_bot_mode(SINGLE_USER, "b2", "off")
        with flags():
            self.learn(bot_id="b1")
            self.assertEqual(see(bot_id="b2"), "bot-off")
        card = know_how.list_cards(SINGLE_USER)[0]
        self.assertEqual((card["status"], card["bot_id"]), ("private", "b1"))

    def test_learned_in_a_chat_is_found_by_a_bot_and_the_other_way(self):
        with flags():
            self.learn(session_id="chat-a")
            self.assertIn("Publish the newsletter", know_how_lookup.block(SINGLE_USER, ASK, bot_id="botB", session_id="b"))
            know_how.forget_all(SINGLE_USER)
        with know_how._db() as conn:
            conn.execute("DELETE FROM forgotten")
        with flags():
            self.learn(bot_id="botB", session_id="bot-s")
            self.assertIn("Publish the newsletter", know_how_lookup.block(SINGLE_USER, ASK, session_id="chat-c"))

    def test_daily_cap(self):
        with flags(), patch.object(learner, "DAILY_CAP", 1):
            self.learn()
            self.assertEqual(see(request="water the roof garden beds with the hose", session_id="s9"), "capped")
        self.assertEqual(len(self.calls), 1)


def ran_on(endpoint, **actual):
    return runs.RunContext("chat", endpoint_id=endpoint, model_kind="local" if endpoint == "home" else "claude_cli", actual_model=actual)


class WhereItRanTests(LearnerCase):
    """Work done on a local model is written up on this computer only, whatever else has changed by the time it ends."""
    def test_the_model_that_ran_decides(self):
        kinds = {"home": "local", "cloud": "claude_cli"}
        with patch.object(model_endpoints, "get_endpoint", side_effect=lambda i: {"id": i, "kind": kinds[i]} if i in kinds else None):
            for context, local in ((ran_on("home"), True), (ran_on("cloud"), False),
                                   (ran_on("cloud", endpoint_id="home", kind="local"), True), (ran_on("home", endpoint_id="cloud", kind="claude_cli"), False),
                                   (runs.RunContext("task", endpoint_id="home"), True), (runs.RunContext("task", endpoint_id="cloud"), False),
                                   (ran_on("cloud", endpoint_id="gone", kind="local"), True),
                                   (runs.RunContext("task", endpoint_id="gone"), True), (runs.RunContext("task"), False), (None, False)):
                self.assertEqual(learner.ran_locally(context), local, context)

    def test_a_bot_deleted_while_it_replied(self):
        """Its chat names no model of its own, and the bot that did is gone."""
        session = {"id": "c1", "attached_agent_id": "b1"}
        brain, tally = types.SimpleNamespace(turn_taint=types.SimpleNamespace(sources=[])), types.SimpleNamespace(timeline=timeline())
        with patch.object(session_manager, "get_session", return_value=session), patch.object(session_manager_store, "is_channel_session", return_value=False), \
                patch("services.agent_service.agent_service.get", return_value=None), flags({**ON, "chat_bot": True}), patch.object(learner, "observe") as seen:
            learner.observe_session("c1", brain, tally, ASK, "Done.", "done", ran_on("home"))
        self.assertTrue(seen.call_args.kwargs["local"])


class BotInAChatTests(LearnerCase):
    """A bot that answers in an ordinary chat (host feature chat_bot): what is learned there is the bot's to keep or not."""
    def turn(self, *, kairos=False, status="done", request=ASK, endpoint=None):
        session = {"id": "c1", "attached_agent_id": "b1", "attached_prior_model": {"model_endpoint_id": "home"},
                   "model_endpoint_id": endpoint or "cloud"}
        local = lambda ident: {"id": ident, "kind": "local" if ident == "home" else "claude_cli"} if ident else None
        brain, tally = types.SimpleNamespace(turn_taint=types.SimpleNamespace(sources=[])), types.SimpleNamespace(timeline=timeline())
        chat_bot.kairos_turn("c1", kairos)
        try:
            with patch.object(session_manager, "get_session", return_value=session), patch.object(model_endpoints, "get_endpoint", side_effect=local), \
                    patch.object(session_manager_store, "is_channel_session", return_value=False), flags({**ON, "chat_bot": True}):
                with patch.object(learner, "observe", side_effect=learner.observe) as seen:
                    out = learner.observe_session("c1", brain, tally, request, "Done.", status, ran_on("home" if kairos else "cloud"))
                self.told = seen.call_args.kwargs
                asyncio.run(learner.flush())
            return out
        finally:
            chat_bot.kairos_turn("c1", False)

    def test_a_bot_that_is_off_teaches_nothing_and_kairos_still_does(self):
        know_how.set_bot_mode(SINGLE_USER, "b1", "off")
        self.assertEqual((self.turn(), know_how.list_cards(SINGLE_USER)), ("bot-off", []))
        self.assertEqual(self.turn(kairos=True), "queued")

    def test_a_private_bots_card_stays_its_own(self):
        know_how.set_bot_mode(SINGLE_USER, "b1", "private")
        self.assertEqual(self.turn(), "queued")
        card = know_how.list_cards(SINGLE_USER)[0]
        self.assertEqual((card["status"], card["bot_id"]), ("private", "b1"))
        self.assertEqual(know_how.search(SINGLE_USER, ASK, {"bot_id": None}), [])

    def test_a_turn_given_to_kairos_is_judged_by_kaiross_model(self):
        self.turn(kairos=True)
        self.assertEqual((self.told["local"], self.told["bot_id"]), (True, None), "work done on a local model stays there")
        self.turn()
        self.assertEqual((self.told["local"], self.told["bot_id"]), (False, "b1"))

    def test_one_speakers_correction_leaves_the_others_card(self):
        know_how.set_bot_mode(SINGLE_USER, "b1", "private")
        self.turn()
        card = know_how.list_cards(SINGLE_USER)[0]["id"]
        self.turn(kairos=True, request="no, that's wrong")
        self.assertNotEqual(know_how.get(SINGLE_USER, card)["last_result"], "corrected")
        self.turn(request="no, that's wrong")
        self.assertEqual(know_how.get(SINGLE_USER, card)["last_result"], "corrected")


class FixTests(LearnerCase):
    def test_failed_run_marks_the_card_without_a_model_call(self):
        with flags():
            self.learn()
            tl = timeline()
            tl[-1]["ok"] = False
            self.assertEqual(see(status="failed", tl=tl, session_id="s3"), "failed")
        card = know_how.list_cards(SINGLE_USER)[0]
        self.assertEqual(card["last_result"], "failed")
        self.assertTrue(any("schedule_email" in g for g in card["gotchas"]))
        self.assertEqual(len(self.calls), 1)

    def test_correction_marks_the_card_from_the_previous_turn(self):
        with flags():
            self.learn()
            self.assertEqual(see(request="that's wrong, the footer link is old", tl=[], session_id="s1"), "corrected")
        card = know_how.list_cards(SINGLE_USER)[0]
        self.assertEqual(card["last_result"], "corrected")
        self.assertTrue(any("footer link" in g for g in card["gotchas"]))

    def test_ordinary_replies_are_not_corrections(self):
        for text in ("no problem, thanks", "actually, one more thing", "nothing else for now"):
            self.assertIsNone(learner._CORRECTION.match(text), text)
        for text in ("No, that is the old list", "that didn't work", "you did it wrong", "wrong folder"):
            self.assertIsNotNone(learner._CORRECTION.match(text), text)

    def test_existing_card_is_updated_not_duplicated(self):
        with flags():
            self.learn()
            self.answer = {"cards": [{"item": 1, "title": "A whole other title", "when_to_use": "",
                                      "steps": ["New first step", "Schedule it"]}]}
            self.learn(tl=timeline(("read_file", "web_fetch", "schedule_email")), session_id="s4")
        cards = know_how.list_cards(SINGLE_USER)
        self.assertEqual(len(cards), 1)
        self.assertEqual(cards[0]["steps"], ["New first step", "Schedule it"])
        self.assertIn("Existing card", self.calls[1][0])

    def test_a_helper_that_was_not_ready_gets_one_more_try(self):
        """A large local model can still be loading (live test, 2026-12-21): what was seen waits, once."""
        answers = [None, json.dumps(DRAFT)]
        learner.set_generate(lambda prompt, system: self.calls.append(prompt) or answers.pop(0))
        with flags():
            self.assertEqual(self.learn(), "queued")
            self.assertEqual((len(self.calls), know_how.list_cards(SINGLE_USER)), (1, []))
            self.assertEqual(asyncio.run(learner.flush()), 1)
            answers[:] = [None, None]
            self.learn(request="reconcile the petty cash sheet for the office", session_id="s2")
            self.assertEqual(asyncio.run(learner.flush()), 0)
            self.assertEqual(sum(len(rows) for rows in learner._PENDING.values()), 0)     # not a third time
            self.assertEqual(len(self.calls), 4)

    def test_the_exact_command_reaches_the_writer_without_its_folder(self):
        command = "python rota.py run --week 10 --region north-2 --channel till-and-web --note " + "x" * 60
        rows = [{"kind": k, "name": "Bash", "ok": True, "detail": json.dumps({"command": f'cd "C:/made up/folder" && {command}'})}
                for _ in range(3) for k in ("tool_started", "tool_finished")]
        with flags():
            self.learn(tl=rows)
        self.assertIn(command, self.calls[0][0])
        self.assertNotIn("made up/folder", self.calls[0][0])

    def test_batched_into_one_call(self):
        self.answer = {"cards": [DRAFT["cards"][0],
                                 {"item": 2, "title": "Water the garden", "when_to_use": "watering garden beds roof", "steps": ["Hose"]}]}
        with flags():
            see()
            see(request="water the roof garden beds with the hose", session_id="s7")
            asyncio.run(learner.flush())
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(len(know_how.list_cards(SINGLE_USER)), 2)


class UsageTests(LearnerCase):
    def test_learning_runs_are_labelled_learning_on_the_cheap_helper(self):
        learner.set_generate(None)
        endpoint = {"id": "e1", "kind": "local", "model": "tiny"}
        recorded = []
        async def runner(chosen, model, prompt, system, timeout):
            return json.dumps(DRAFT), {"prompt_tokens": 120, "completion_tokens": 40}
        bot_side_jobs.set_runner(runner)
        try:
            with flags(), patch.object(learner, "engine", return_value={"endpoint": endpoint, "model": "tiny", "helper": True}), \
                    patch.object(runs, "record", side_effect=lambda context, tally, outcome, **kw: recorded.append((context.purpose, context.endpoint_id))):
                self.learn()
        finally:
            bot_side_jobs.set_runner(None)
        self.assertEqual(recorded, [("learning", "e1")])
        self.assertEqual(len(know_how.list_cards(SINGLE_USER)), 1)


class AnyModelTests(LearnerCase):
    """Host feature side_jobs_any_model: learning works with whatever the person has connected."""
    KINDS = {"g": "antigravity_cli", "k": "api", "x": "codex_cli", "l": "local", "c": "claude_cli"}

    def connected(self, ids, choice=None):
        from core import settings
        every = {i: {"id": i, "kind": self.KINDS[i], "model": f"m-{i}", "name": i} for i in ids}
        return (flags({**ON, "side_jobs_any_model": True}),
                patch.object(model_endpoints, "list_endpoints", return_value=list(every.values())),
                patch.object(model_endpoints, "get_endpoint", side_effect=every.get),
                patch.object(settings, "get_setting", side_effect=lambda name, *a: choice if name == "helper_endpoint_id" else None))

    def used(self, ids, choice=None, local=False):
        a, b, c, d = self.connected(ids, choice)
        with a, b, c, d:
            return [(e["endpoint"]["id"], e["model"]) for e in learner.engines(local)], learner.readiness()

    def test_every_single_connection_is_enough(self):
        for each in self.KINDS:
            found, state = self.used([each])
            self.assertEqual((found[0][0], state), (each, "ready"))

    def test_best_first_and_claude_starts_on_haiku(self):
        found, _ = self.used("gkxlc")
        self.assertEqual(found, [("c", "haiku"), ("c", "m-c"), ("x", "m-x"), ("g", "m-g"), ("l", "m-l")], "never the paid key beside them")

    # -- an API key is billed by use (judge's call 21) --
    def paid(self, ids, choice=None):
        a, b, c, d = self.connected(ids, choice)
        with a, b, c, d:
            return [e["endpoint"]["id"] for e in learner.engines()], learner.paid_key()

    def test_a_key_is_used_only_when_chosen_or_when_there_is_nothing_else(self):
        self.assertEqual(self.paid("k"), (["k"], True))
        self.assertEqual(self.paid("ck", choice="k"), (["k"], True), "the person chose it as the helper")
        for other in "cxgl":
            found, paid = self.paid(other + "k")
            self.assertEqual((set(found), paid), ({other}, False))
        self.assertEqual(self.paid("c"), (["c", "c"], False))
        self.assertEqual(self.paid(""), ([], False))

    def out_of_usage(self, ids, choice=None):
        """Every sign-in answers that it is out of usage; a key would answer at once. Returns who was asked."""
        learner.set_generate(None)
        asked = []
        async def runner(chosen, model, prompt, system, timeout):
            asked.append(chosen["id"])
            if chosen["kind"] != "api" and not self.back:
                raise RuntimeError("out of usage")
            return json.dumps(DRAFT), None
        bot_side_jobs.set_runner(runner)
        self.addCleanup(bot_side_jobs.set_runner, None)
        self.back = False
        for part in self.connected(ids, choice):
            part.start()
            self.addCleanup(part.stop)
        return asked

    def test_out_of_usage_waits_for_the_sign_in_and_never_asks_the_key(self):
        asked = self.out_of_usage("cxk")
        self.assertEqual(self.learn(), "queued")
        self.assertEqual((asked, know_how.list_cards(SINGLE_USER)), (["c", "c", "x"], []))
        asyncio.run(learner.flush())
        self.assertEqual(len(asked), 3, "nothing is asked again until the wait is over")
        self.back = True
        learner._HOLD.update({account: 0 for account in learner._HOLD})
        self.assertEqual(asyncio.run(learner.flush()), 1, "what was seen was kept and is learned when the sign-in answers")
        self.assertNotIn("k", asked)

    def test_the_wait_ends_without_the_key_too(self):
        asked = self.out_of_usage("ck")
        self.learn()
        for rows in learner._PENDING.values():
            for row in rows:
                row["waiting"] -= learner.WAIT_AT_MOST
        learner._HOLD.update({account: 0 for account in learner._HOLD})
        asyncio.run(learner.flush())
        self.assertEqual((sum(len(r) for r in learner._PENDING.values()), set(asked), know_how.list_cards(SINGLE_USER)), (0, {"c"}, []))

    def test_a_key_the_person_chose_or_the_only_one_does_learn(self):
        for ids, choice in (("ck", "k"), ("k", None)):
            with self.subTest(ids=ids, choice=choice):
                asked = self.out_of_usage(ids, choice)
                learner._LAST.clear()
                know_how.DB_FILE = os.path.join(self.tmp.name, f"{ids}.sqlite")
                know_how._READY = None
                know_how.set_settings(SINGLE_USER, turned_on=True, use_key=choice is None)
                self.learn()
                self.assertEqual((asked, len(know_how.list_cards(SINGLE_USER))), (["k"], 1))
                self.doCleanups()

    def test_a_sign_in_removed_later_does_not_move_learning_to_the_key(self):
        asked = self.out_of_usage("k")          # it was turned on while a sign-in was there (setUp said nothing of a key)
        self.assertTrue(learner.asks_for_key(SINGLE_USER))
        self.assertEqual(self.learn(), "queued")
        self.assertEqual((asked, know_how.list_cards(SINGLE_USER), know_how.calls_today(SINGLE_USER)), ([], [], 0))
        learner._HOLD.update({account: 0 for account in learner._HOLD})
        self.assertEqual((asyncio.run(learner.flush()), asked), (0, []), "waiting is no yes")
        know_how.set_settings(SINGLE_USER, use_key=True)
        for account in list(learner._HOLD):
            learner.go_on(account)
        self.assertEqual((asyncio.run(learner.flush()), asked), (1, ["k"]), "what was seen was kept, and is learned on their yes")

    def test_a_yes_to_the_key_ends_when_learning_is_turned_on_again_without_the_price(self):
        self.out_of_usage("k")
        know_how.set_settings(SINGLE_USER, turned_on=True, use_key=True)
        self.assertFalse(learner.asks_for_key(SINGLE_USER))
        know_how.set_settings(SINGLE_USER, learn=False)
        self.assertFalse(learner.asks_for_key(SINGLE_USER))
        know_how.set_settings(SINGLE_USER, learn=True)
        self.assertTrue(learner.asks_for_key(SINGLE_USER))

    def test_the_key_chosen_as_the_helper_needs_no_second_yes(self):
        self.out_of_usage("k", choice="k")
        self.assertFalse(learner.asks_for_key(SINGLE_USER))

    def test_the_model_chosen_in_settings_is_the_only_one(self):
        self.assertEqual(self.used("clk", choice="l"), ([("l", "m-l")], "ready"))

    def test_nothing_connected_asks_to_connect_and_off_says_off(self):
        self.assertEqual(self.used(""), ([], "connect"))
        self.assertEqual(self.used("c", choice="off"), ([], "off"))

    def test_work_done_on_a_local_model_is_only_written_up_by_a_local_one(self):
        self.assertEqual(self.used("clk", local=True)[0], [("l", "m-l")])
        self.assertEqual(self.used("ck", local=True)[0], [])

    def test_a_local_chat_is_known_by_its_session_and_never_leaves(self):
        from core.session_manager import session_manager
        from services import standing_rules
        learner.set_generate(None)
        asked = []
        async def runner(chosen, model, prompt, system, timeout):
            asked.append(chosen["id"])
            return json.dumps(DRAFT), None
        a, b, c, d = self.connected("cl")
        brain = types.SimpleNamespace(turn_taint=types.SimpleNamespace(sources=[]))
        tally = types.SimpleNamespace(timeline=timeline())
        bot_side_jobs.set_runner(runner)
        try:
            for used, expected in (("l", ["l"]), ("c", ["c"])):
                asked.clear(), learner._LAST.clear()
                know_how.DB_FILE = os.path.join(self.tmp.name, f"{used}.sqlite")
                know_how._READY = None
                know_how.set_settings(SINGLE_USER, turned_on=True)
                with a, b, c, d, patch.object(session_manager, "get_session", return_value={"model_endpoint_id": used}), \
                        patch.object(standing_rules, "owner_for_session", return_value=SINGLE_USER):
                    self.assertEqual(learner.observe_session("s1", brain, tally, ASK, "Done.", "done", ran_on("home" if used == "l" else "cloud")), "queued")
                    asyncio.run(learner.flush())
                self.assertEqual(asked, expected)
        finally:
            bot_side_jobs.set_runner(None)

    def test_the_next_model_is_tried_when_one_fails(self):
        learner.set_generate(None)
        asked = []
        async def runner(chosen, model, prompt, system, timeout):
            asked.append(chosen["id"])
            if chosen["kind"] != "antigravity_cli":
                raise RuntimeError("out of usage")
            return json.dumps(DRAFT), None
        a, b, c, d = self.connected("cxg")
        bot_side_jobs.set_runner(runner)
        try:
            with a, b, c, d:
                self.learn()
        finally:
            bot_side_jobs.set_runner(None)
        self.assertEqual(asked, ["c", "c", "x", "g"])
        self.assertEqual(len(know_how.list_cards(SINGLE_USER)), 1)

    def test_codex_and_antigravity_are_asked_for_text_only(self):
        from core import antigravity_frames, codex_cli, codex_frames
        seen = {}
        async def ask(args, env, folder, prompt):
            seen.update(args=args, env=env, empty=not os.listdir(folder), prompt=prompt)
            return "{}", {"input_tokens": 3}
        os.environ["JARVIS_TOOL_TOKEN"] = "x"
        try:
            with patch.object(codex_cli, "find_codex", return_value="codex"), patch.object(codex_frames, "_ask", ask):
                self.assertEqual(asyncio.run(bot_side_jobs._run_codex({"id": "x", "kind": "codex_cli"}, "m", "WORK", "RULES", 5))[0], "{}")
        finally:
            os.environ.pop("JARVIS_TOOL_TOKEN")
        self.assertTrue(seen["empty"] and seen["prompt"].startswith("RULES") and seen["args"][-1] == "-")
        self.assertNotIn("JARVIS_TOOL_TOKEN", seen["env"])
        for off in ("features.shell_tool=false", "read-only", 'approval_policy="never"', 'web_search="disabled"'):
            self.assertIn(off, seen["args"])
        prompts = []
        async def answer(model, prompt, effort=None):        # its locks: scripts/test_antigravity_frames.py
            prompts.append(prompt)
            return "{}", {}
        with patch.object(antigravity_frames, "answer", answer):
            self.assertEqual(asyncio.run(bot_side_jobs._run_antigravity({"id": "g", "kind": "antigravity_cli"}, None, "WORK", "RULES", 5))[0], "{}")
        self.assertEqual(prompts, ["RULES\n\nWORK"])

    def test_off_keeps_todays_engines(self):
        self.assertEqual(bot_side_jobs.kinds(), bot_side_jobs.SUPPORTED_KINDS)
        with flags({"side_jobs_any_model": True}):
            self.assertEqual(bot_side_jobs.kinds(), bot_side_jobs.ANY_KINDS)


class SwitchAndNoteTests(LearnerCase):
    def test_off_for_the_person_or_learning_off_learns_nothing(self):
        with flags():
            know_how.set_settings(SINGLE_USER, turned_on=False)
            self.assertEqual(see(), "off")
            know_how.set_settings(SINGLE_USER, turned_on=True, learn=False)
            self.assertEqual(see(), "off")
            know_how.set_settings(SINGLE_USER, learn=True)
            self.assertEqual(see(), "queued")
            know_how.set_settings(SINGLE_USER, turned_on=False)      # switched off while it waited
            asyncio.run(learner.flush())
        self.assertEqual(self.calls, [])
        self.assertEqual(know_how.list_cards(SINGLE_USER), [])

    def test_learning_says_nothing_to_any_window(self):
        """A card written, held back or updated is kept quietly: chats hear nothing about it."""
        from services import chat_live
        packets = []
        with flags(), patch.object(chat_live, "broadcast_owner", packets.append):
            for tainted in (False, True):
                see(tainted=tainted)
                asyncio.run(learner.flush())
        self.assertTrue(know_how.list_cards(SINGLE_USER))
        self.assertEqual(packets, [])


class AccountTests(LearnerCase):
    def test_learning_runs_in_the_account_that_did_the_work(self):
        from core import accounts
        know_how.DB_FILE = None                          # the real per-account file
        other = "a" * 32
        with flags():
            token = accounts.set_current(other)
            try:
                know_how.set_settings(SINGLE_USER, turned_on=True)
                self.assertEqual(see(session_id="acct"), "queued")
            finally:
                accounts.reset_current(token)
            asyncio.run(learner.flush())                 # the timer runs outside that request
            self.assertEqual(know_how.list_cards(SINGLE_USER), [])
            token = accounts.set_current(other)
            try:
                self.assertEqual(len(know_how.list_cards(SINGLE_USER)), 1)
            finally:
                accounts.reset_current(token)


class HookTests(LearnerCase):
    def test_task_run_hands_its_timeline_to_the_learner(self):
        task = {"id": "t1", "name": "Newsletter", "prompt": ASK}
        tally = runs.Tally()
        tally.timeline = timeline()
        brain = types.SimpleNamespace(turn_taint=types.SimpleNamespace(sources=[]))
        with flags():
            out = learner.observe_task(task, ASK, brain, tally, None, "done", types.SimpleNamespace(text="ok"), False)
            self.assertEqual(out, "queued")
            asyncio.run(learner.flush())
        self.assertEqual(know_how.list_cards(SINGLE_USER)[0]["source"]["kind"], "routine")
        with flags():
            brain.turn_taint.sources = ["web page"]
            learner.observe_task({**task, "id": "t2", "prompt": "count the stock in the back room"}, "x", brain, tally, None,
                                 "done", types.SimpleNamespace(text="ok"), False)
            self.assertTrue(next(iter(learner._PENDING.values()))[0]["tainted"])


if __name__ == "__main__":
    unittest.main()
