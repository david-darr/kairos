"""A tool that would put a bot, a chat or a task on an API key nobody chose asks the person first, with one card that names the
key (services/key_asks.py): each time, at Full too. Real registry, gate and stores; no model runs.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_key_asks.py"""
import unittest
from unittest.mock import patch

import test_chat_settings as harness
from bots_approvals_harness import make_thread
from core import default_model, model_endpoints
from core import tool_registry as registry
from core.session_manager import session_manager
from services import bot_departments as teams, bot_manage, bot_team_changes, chat_card_inbox, chat_family
from services import front_desk, front_desk_tasks, key_asks, key_consent, parked_steps
from services.agent_service import agent_service

LIST = model_endpoints.list_endpoints      # the shared fixture says that nothing is connected


class Case(harness.Case):
    def setUp(self):
        super().setUp()
        self.kip = front_desk.ensure()
        self.kips = front_desk.main_thread_id()
        self.started = []
        for p in (patch.object(model_endpoints, "list_endpoints", LIST),
                  patch.object(default_model, "claude_here", return_value=False),
                  patch.object(chat_family, "_start_turn", lambda *a, **k: self.started.append(a)),
                  patch.object(front_desk_tasks, "send_internal", lambda *a, **k: self.started.append(a)),
                  patch.object(bot_manage, "cap_per_hour", return_value=50),
                  patch.object(parked_steps, "_carry_on", lambda row: None)):
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(self.connect)
        self.connect(sign_in="claude_cli", key="api", other="api", local="local")
        for path in (key_consent._file(), parked_steps._file()):
            self.addCleanup(harness.Path(path).unlink, missing_ok=True)
            harness.Path(path).unlink(missing_ok=True)
        self.bot = agent_service.create("Pia", role="Writer")["id"]
        self.its = make_thread(self.bot)

    def connect(self, **kinds):
        for row in LIST():
            model_endpoints.delete_endpoint(row["id"])
        self.ids = {name: model_endpoints.create_endpoint(f"My {name}", "" if kind.endswith("_cli") else "http://127.0.0.1:9/v1", "made-up",
                                                          "made-up-key" if kind == "api" else None, kind)["id"] for name, kind in kinds.items()}

    def rename(self, name, new):
        rows = model_endpoints._load()
        rows[self.ids[name]]["name"] = new
        model_endpoints.write_json_atomic(model_endpoints.endpoints_file(), rows)

    def runs_on(self, bot=None):
        return agent_service.get(bot or self.bot).get("endpoint_id")

    def own(self, **more):
        return self.ctx(self.its, agent_id=self.bot, **more)

    def kips_ctx(self, **more):
        return self.ctx(self.kips, agent_id=self.kip["id"], **more)

    def level(self, mode, *bots):
        for bot in bots or (self.bot, self.kip["id"]):
            agent_service.mutate_bot(bot, lambda a: a.update(approval_mode=mode))

    def one_card(self, *words):
        self.assertEqual(len(self.asked), 1, "one card, never none and never two")
        card = self.asked[0]
        self.assertEqual([c["id"] for c in card["choices"]], ["once", "reject"], "never an always")
        for word in ("My key", "API key", "costs money", *words):
            self.assertIn(word, card["title"] + " " + card["description"])

    def propose(self, name, ctx=None, answer=None, **more):
        return self.call({"changes": {"endpoint_id": self.ids[name], **more}, "reason": "You asked."}, ctx or self.own(), answer, "agent_propose_model")

    def change(self, name, answer=None, ctx=None, **more):
        return self.call({"bot": "Pia", "changes": {"endpoint_id": self.ids[name], **more}}, ctx or self.kips_ctx(), answer, "kip_change_bot")


class ALateYes(Case):
    """The card ran out in the chat, and the person said yes in the Inbox: that step runs once, in the turn the yes starts."""

    def setUp(self):
        super().setUp()
        self.on["chat_card_inbox"] = True
        self.addCleanup(harness.Path(chat_card_inbox._file()).unlink, missing_ok=True)
        harness.Path(chat_card_inbox._file()).unlink(missing_ok=True)
        session_manager.append_message(self.chat, "user", "Make me a bot")

    def bots(self):
        return [b for b in agent_service.list_agents() if b["name"].startswith("Nora")]

    def test_a_new_bot(self):
        args = {"name": "Nora", "role": "Reads", "model": "My key"}
        row = self.left(args, tool="create_bot")
        self.assertIn("My key", row["title"])
        self.assertEqual(self.bots(), [])
        self.say_yes(row)
        with self.assertRaises(ValueError):
            self.say_yes(row)
        self.assertIn("Not", self.after_the_yes({**args, "model": "My other"}, "create_bot"))
        self.assertEqual(self.bots(), [], "the yes was for the other key")
        self.assertIn("Made the bot", self.after_the_yes(args, "create_bot"))
        self.assertEqual([b["endpoint_id"] for b in self.bots()], [self.ids["key"]])
        self.assertIn("Not", self.after_the_yes(args, "create_bot"))
        self.assertEqual(len(self.bots()), 1, "once")

    def test_a_bot_this_chat_made(self):
        self.call({"name": "Nora", "role": "Reads"}, tool="create_bot")
        bot = self.bots()[0]["id"]
        args = {"bot_id": bot, "model": "My key"}
        self.say_yes(self.left(args, tool="update_bot"))
        self.assertIsNone(self.runs_on(bot))
        self.assertIn("Changed", self.after_the_yes(args, "update_bot"))
        self.assertEqual(self.runs_on(bot), self.ids["key"])
        agent_service.update(bot, endpoint_id=None)
        self.assertIn("Not", self.after_the_yes(args, "update_bot"))
        self.assertIsNone(self.runs_on(bot), "once")

    def test_a_chat(self):
        args = {"brief": "Write it", "model": "My key"}
        self.say_yes(self.left(args, tool="start_chat"))
        self.assertIn("Started the chat", self.after_the_yes(args, "start_chat"))
        self.assertEqual(len(self.started), 1)
        self.assertIn("Not", self.after_the_yes(args, "start_chat"))
        self.assertEqual(len(self.started), 1, "once")

    def test_a_refusal_does_not_use_it_up(self):
        made = {"name": "Nora", "role": "Reads", "model": "My key"}
        self.say_yes(self.left(made, tool="create_bot"))
        with patch.object(bot_manage, "cap_per_hour", return_value=0):
            self.assertIn("Not made", self.after_the_yes(made, "create_bot"))
        self.assertIn("Made the bot", self.after_the_yes(made, "create_bot"))
        chat = {"brief": "Write it", "model": "My key"}
        self.say_yes(self.left(chat, tool="start_chat"))
        with patch.object(chat_family, "MAX_AUTO_TURNS", 0):
            self.assertIn("Not started", self.after_the_yes(chat, "start_chat"))
        self.assertIn("Started the chat", self.after_the_yes(chat, "start_chat"))


class AYesIsForThatOneOnly(Case):
    """AR269: the step names the bot or the key by name, and after the question another one has that name."""

    def setUp(self):
        super().setUp()
        self.nora = agent_service.create("Nora", role="Reader")["id"]
        self.on["chat_card_inbox"] = True
        self.addCleanup(harness.Path(chat_card_inbox._file()).unlink, missing_ok=True)
        harness.Path(chat_card_inbox._file()).unlink(missing_ok=True)

    def swap_bots(self):
        agent_service.update(self.bot, name="Pia the first")
        agent_service.update(self.nora, name="Pia")

    def swap_keys(self):
        self.rename("key", "My old key")
        self.rename("other", "My key")

    def models(self):
        return self.runs_on(), self.runs_on(self.nora)

    def test_another_bot_of_that_name_while_the_card_is_open(self):
        self.on["full_autonomy"] = False
        for given in (False, True):
            with self.subTest(it_runs_on_that_key_already=given):
                agent_service.update(self.nora, name="Nora", endpoint_id=self.ids["key"] if given else None)
                agent_service.update(self.bot, name="Pia")
                self.meanwhile = (self.swap_bots,)
                self.assertIn("Not run", self.change("key", answer="once", role="Reads all"))
                self.assertEqual(self.models(), (None, self.ids["key"] if given else None))
                self.assertEqual(agent_service.get(self.nora)["role"], "Reader")

    def test_another_bot_of_that_name_after_the_step_was_parked(self):
        self.on["full_autonomy"] = True
        self.level("full")
        self.change("key")
        row = parked_steps.waiting_for("david")[0]
        parked_steps.answer(row["id"], True, row["owner"])
        self.swap_bots()
        self.assertIn("Not run", self.change("key"))
        self.assertEqual(self.models(), (None, None))
        self.assertEqual(len(parked_steps.waiting_for("david")), 1, "a question of its own")
        agent_service.update(self.nora, name="Nora")
        agent_service.update(self.bot, name="Pia")

    def test_another_bot_of_that_name_before_the_yes(self):
        self.on["full_autonomy"] = True
        self.level("full")
        self.change("key")
        row = parked_steps.waiting_for("david")[0]
        self.swap_bots()
        parked_steps.answer(row["id"], True, row["owner"])
        self.assertIn("Not run", self.change("key"))
        self.assertEqual(self.models(), (None, None))

    def test_another_key_of_that_name(self):
        session_manager.append_message(self.chat, "user", "Make me a bot")
        args = {"name": "Ola", "role": "Reads", "model": "My key"}
        made = lambda: [b["endpoint_id"] for b in agent_service.list_agents() if b["name"].startswith("Ola")]    # noqa: E731
        self.meanwhile = (self.swap_keys,)
        self.assertIn("Not run", self.call(args, answer="once", tool="create_bot"))
        self.assertEqual(made(), [])
        self.meanwhile = ()
        self.say_yes(self.left(args, tool="create_bot"))        # for the key of that name now
        self.rename("other", "My other")
        self.rename("key", "My key")
        self.assertIn("Not", self.after_the_yes(args, "create_bot"))
        self.assertEqual(made(), [])


class ABotsModel(Case):
    def test_both_tools_ask_each_time_at_every_level(self):
        self.on["full_autonomy"] = False
        for mode in ("ask", "edits", "full"):
            self.level(mode)
            for tool in (self.propose, self.change):
                with self.subTest(level=mode, tool=tool.__name__):
                    agent_service.update(self.bot, endpoint_id=None)
                    said = tool("key", answer="reject")
                    self.one_card("Pia")
                    self.assertIn("Not run", said)
                    self.assertIsNone(self.runs_on(), "a no changes nothing")
                    for _ in range(2):
                        agent_service.update(self.bot, endpoint_id=None)
                        tool("key", answer="once")
                        self.one_card("Pia")
                        self.assertEqual(self.runs_on(), self.ids["key"])

    def test_at_full_it_waits_in_the_inbox_and_one_yes_lets_exactly_that_through(self):
        self.on["full_autonomy"] = True
        self.level("full")
        for tool in (self.propose, self.change):
            with self.subTest(tool.__name__):
                agent_service.update(self.bot, endpoint_id=None)
                self.assertIn("Not run", tool("key"))
                self.assertIsNone(self.runs_on())
                waiting = parked_steps.waiting_for(harness.ME) or parked_steps.waiting_for("david")
                self.assertEqual(len(waiting), 1)
                self.assertIn("My key", waiting[0]["title"] + waiting[0]["description"])
                parked_steps.answer(waiting[0]["id"], True, waiting[0]["owner"])
                self.assertIn("Not run", tool("other"), "the yes was for the other key")
                self.assertIsNone(self.runs_on())
                tool("key")
                self.assertEqual(self.runs_on(), self.ids["key"])
                agent_service.update(self.bot, endpoint_id=None)
                self.assertIn("Not run", tool("key"), "once")
                for row in parked_steps.waiting_for(waiting[0]["owner"]):
                    parked_steps.answer(row["id"], False, row["owner"])

    def test_no_card_for_a_sign_in_a_local_model_its_own_key_or_an_allowed_one(self):
        self.level("full")
        for tool in (self.propose, self.change):
            for name in ("sign_in", "local"):
                with self.subTest(tool=tool.__name__, to=name):
                    tool(name)
                    self.assertEqual((self.asked, self.runs_on()), ([], self.ids[name]))
            agent_service.update(self.bot, endpoint_id=self.ids["key"])
            tool("key", model_override="another")
            self.assertEqual((self.asked, agent_service.get(self.bot)["model_override"]), ([], "another"), "it runs on that key already")
            agent_service.update(self.bot, endpoint_id=None)
            key_consent.allow(self.ids["key"])
            tool("key")
            self.assertEqual((self.asked, self.runs_on()), ([], self.ids["key"]), "allowed for work that runs by itself")
            harness.Path(key_consent._file()).unlink()

    def test_a_bot_on_the_key_only_by_default_is_asked_about(self):
        """Its own pick would end the question its scheduled work asks before it uses that key."""
        self.connect(key="api")
        self.level("full")
        self.on["full_autonomy"] = False
        self.propose("key", answer="reject")
        self.one_card()
        self.assertIsNone(self.runs_on())

    def test_the_card_says_what_else_the_step_changes_and_that_the_turn_read_outside_content(self):
        self.on["full_autonomy"] = False
        self.change("key", answer="reject", ctx=self.kips_ctx(tainted=True), soul="New words", role="Reader")
        self.one_card("role", "outside content")
        self.assertIn("instructions", self.asked[0]["description"])

    def test_undo_that_brings_the_key_back_asks_and_other_undos_do_not(self):
        self.on["full_autonomy"] = False
        self.level("full")
        agent_service.update(self.bot, endpoint_id=self.ids["key"])
        self.propose("local")
        receipt = agent_service.get(self.bot)["profile_proposals"][-1]["id"]
        self.call({"receipt_id": receipt}, self.own(), "reject", "agent_profile_undo")
        self.one_card()
        self.assertEqual(self.runs_on(), self.ids["local"])
        self.call({"receipt_id": receipt}, self.own(), "once", "agent_profile_undo")
        self.one_card()
        self.assertEqual(self.runs_on(), self.ids["key"])
        self.propose("sign_in")
        self.propose("local")
        self.call({"receipt_id": agent_service.get(self.bot)["profile_proposals"][-1]["id"]}, self.own(), tool="agent_profile_undo")
        self.assertEqual((self.asked, self.runs_on()), ([], self.ids["sign_in"]))

    def test_a_run_nobody_is_in_is_refused_without_a_card(self):
        session_manager.set_agent(self.its, self.bot, "", unattended=True)
        self.assertIn("own chat", self.propose("key", answer="once"))
        self.assertEqual((self.asked, self.runs_on()), ([], None))


class AChatsTools(Case):
    def test_a_new_bot(self):
        for auto in (False, True):
            session_manager.set_permission_mode(self.chat, "auto" if auto else "base")
            for answer in ("reject", "once"):
                with self.subTest(auto=auto, answer=answer):
                    session_manager.append_message(self.chat, "user", f"Make me a bot on My key {auto} {answer}")
                    before = {a["id"] for a in agent_service.list_agents()}
                    self.call({"name": "Nora", "role": "Reads", "model": "My key"}, answer=answer, tool="create_bot")
                    self.one_card("Nora")
                    made = [a for a in agent_service.list_agents() if a["id"] not in before]
                    self.assertEqual([a["endpoint_id"] for a in made], [self.ids["key"]] if answer == "once" else [])
        session_manager.append_message(self.chat, "user", "Make me a bot on My local")
        for more in ({"model": "My local"}, {"model": "My sign_in"}, {}):
            self.assertIn("Made the bot", self.call({"name": "Ola", "role": "Reads", **more}, tool="create_bot"))
            self.assertEqual(self.asked, [])

    def test_a_yes_given_later_in_the_inbox_lets_that_step_through_once(self):
        session_manager.append_message(self.chat, "user", "Make me a bot on My key")
        args = {"name": "Nora", "role": "Reads", "model": "My key"}
        chat_card_inbox.keep(session_id=self.chat, tool="create_bot", arguments=args, title="x", hold=key_asks.costs(["My key"]),
                             about=key_asks._step(self.ctx(), "create_bot", args).about)
        rows = chat_card_inbox._load()
        rows[-1].update(status="approved", answered_at=harness.time.time())
        chat_card_inbox._save(rows)
        self.assertIn("Made the bot", self.call(args, tool="create_bot"))
        self.assertEqual(self.asked, [])
        self.assertIn("Not run", self.call(args, answer="reject", tool="create_bot"))
        self.one_card()

    def test_a_bot_made_here(self):
        session_manager.append_message(self.chat, "user", "Make me a bot")
        self.call({"name": "Nora", "role": "Reads"}, tool="create_bot")
        nora = next(a["id"] for a in agent_service.list_agents() if a["name"] == "Nora")
        session_manager.append_message(self.chat, "user", "Change the bot Nora to My key")
        for bot in (nora, "nora"):
            agent_service.update(nora, endpoint_id=None)
            self.call({"bot_id": bot, "model": "My key"}, answer="reject", tool="update_bot")
            self.one_card("Nora")
            self.assertIsNone(self.runs_on(nora))
            self.call({"bot_id": bot, "model": "My key"}, answer="once", tool="update_bot")
            self.one_card("Nora")
            self.assertEqual(self.runs_on(nora), self.ids["key"])
        self.call({"bot_id": nora, "model": "My key", "model_version": "x"}, tool="update_bot")
        self.assertEqual(self.asked, [])

    def test_a_chat_under_this_one(self):
        session_manager.set_model_endpoint(self.chat, self.ids["sign_in"])
        self.call({"brief": "Write it", "title": "Draft", "model": "My key"}, answer="reject", tool="start_chat")
        self.one_card("Draft")
        self.assertEqual(self.started, [])
        self.call({"brief": "Write it", "title": "Draft", "model": "My key"}, answer="once", tool="start_chat")
        self.one_card("Draft")
        self.assertEqual(len(self.started), 1)
        for name in ("My local", None):
            self.call({"brief": "Write it", **({"model": name} if name else {})}, tool="start_chat")
            self.assertEqual(self.asked, [])
        self.assertIn("no model connection called 'Nope'", self.call({"brief": "Write it", "model": "Nope"}, tool="start_chat"))
        self.assertEqual(self.asked, [], "refused there, without a card")
        session_manager.set_model_endpoint(self.chat, self.ids["key"])
        for name in ("My key", None):
            self.call({"brief": "Write it", **({"model": name} if name else {})}, tool="start_chat")
            self.assertEqual(self.asked, [], "the person works in this chat on that key")
        self.assertEqual(len(self.started), 5)


    def test_a_message_given_to_kairos_where_a_bot_answers(self):
        """AR268: he runs on the chat's own model from before the bot came, not on the bot's."""
        from core import chat_bot
        from core import session_manager_store as store

        def chat(before, bots):
            store.update_document(self.chat, lambda doc: doc.update(
                attached_agent_id=self.bot, model_endpoint_id=self.ids[bots], attached_prior_model={"model_endpoint_id": self.ids[before]}))
            agent_service.update(self.bot, endpoint_id=self.ids[bots])
        self.on["chat_bot"] = True
        chat_bot.kairos_turn(self.chat, True)
        self.addCleanup(chat_bot.kairos_turn, self.chat, False)
        args = {"brief": "Write it", "title": "Draft", "model": "My key"}
        chat("sign_in", "key")
        self.call(args, answer="reject", tool="start_chat")
        self.one_card("Draft")
        self.assertEqual(self.started, [])
        chat("key", "sign_in")
        self.call(args, tool="start_chat")
        self.assertEqual((self.asked, len(self.started)), ([], 1), "the person works with Kairos here on that key")


class RefusedAnyway(Case):
    """AR270: no card for a step that its own tool then refuses."""

    def refused(self, said, word):
        self.assertIn(word, said)
        self.assertEqual(self.asked, [])

    def test_an_undo_after_a_later_change(self):
        self.on["full_autonomy"] = False
        self.level("full")
        agent_service.update(self.bot, endpoint_id=self.ids["key"])
        self.propose("local")
        receipt = agent_service.get(self.bot)["profile_proposals"][-1]["id"]
        agent_service.update(self.bot, role="Another role")
        self.refused(self.call({"receipt_id": receipt}, self.own(), "once", "agent_profile_undo"), "Not undone")
        self.assertEqual(self.runs_on(), self.ids["local"])

    def test_a_key_that_is_not_on_the_bots_list(self):
        self.on.update(full_autonomy=False, bot_model_choice=True)
        self.level("full")
        agent_service.update(self.bot, endpoint_id=self.ids["local"])
        agent_service.mutate_bot(self.bot, lambda a: a.update(model_choice="on", allowed_models=[{"endpoint_id": self.ids["local"], "model": None}]))
        from services import bot_model_choice
        self.assertTrue(bot_model_choice.on(agent_service.get(self.bot)))
        self.refused(self.change("key", "once"), "not on Pia's list")
        self.refused(self.propose("key", answer="once"), "not on Pia's list")
        self.assertEqual(self.runs_on(), self.ids["local"])

    def test_kips_task_that_only_becomes_a_suggestion(self):
        self.connect(key="api")
        self.on["full_autonomy"] = False
        for tool, args in (("fd_start_task", {"ask": "Compare the plans"}), ("fd_make", {"brief": "Draw a plan", "kind": "document"})):
            self.call(args, self.kips_ctx(tainted=True), "once", tool)
            self.assertEqual((self.asked, self.started), ([], []), tool)
        self.call({"ask": "Compare the plans"}, self.kips_ctx(), "reject", "fd_start_task")
        self.one_card()


class KipsTasks(Case):
    def start(self, answer=None, ask="Compare the plans"):
        return self.call({"ask": ask}, self.kips_ctx(), answer, "fd_start_task")

    def test_a_task_on_a_key_nobody_chose(self):
        self.on["full_autonomy"] = False
        self.connect(key="api", other="api")
        session_manager.set_model_endpoint(self.kips, self.ids["other"])
        self.start("reject")
        self.one_card()
        self.assertEqual(self.started, [])
        self.start("once")
        self.one_card()
        self.assertEqual(len(self.started), 1)
        session_manager.set_model_endpoint(self.kips, self.ids["key"])
        self.start(ask="On the key they talk to him on")
        self.assertEqual((self.asked, len(self.started)), ([], 2))
        session_manager.set_model_endpoint(self.kips, self.ids["other"])
        agent_service.update(self.kip["id"], endpoint_id=self.ids["key"])
        self.start(ask="Picked for him")
        self.assertEqual((self.asked, len(self.started)), ([], 3))

    def test_with_a_sign_in_nothing_is_asked(self):
        said = self.start(ask="Compare the two offers")
        self.assertEqual((self.asked, len(self.started)), ([], 1), said)


class TeamSetup(Case):
    def test_at_full_a_key_leaves_it_to_the_person(self):
        teams.registry_path().unlink(missing_ok=True)
        bot_team_changes._path().unlink(missing_ok=True)
        chief = agent_service.create("Lead", role="Leads")["id"]
        for bot in (chief, self.bot):
            agent_service.update(bot, section="Research")
        self.level("full", chief)
        teams.set_chief(teams.team_of(chief)["id"], chief)
        sid = make_thread(chief)

        def ask(name, role):
            self.call({"ops": [{"op": "update", "bot_id": self.bot, "fields": {"endpoint_id": self.ids[name], "role": role}}], "reason": "Clearer"},
                      self.ctx(sid, agent_id=chief), tool="propose_team_setup")
            self.assertEqual(self.asked, [])
            card = [m for m in session_manager.get_session(sid)["messages"] if m.get("card_type") == "team_setup"][-1]["card"]
            return card, card["id"]
        for autonomy in (False, True):
            self.on["full_autonomy"] = autonomy
            agent_service.update(self.bot, endpoint_id=None)
            card, ident = ask("key", f"One {autonomy}")
            self.assertEqual((card["state"], self.runs_on()), ("proposed", None))
            self.assertRegex(card["costs"], "My key.*API key.*costs money")
            owner = bot_team_changes._read()["receipts"][-1]["owner_user"]
            self.assertEqual(bot_team_changes.apply(ident, owner)["state"], "applied")
            self.assertEqual(self.runs_on(), self.ids["key"])
            self.assertEqual(ask("key", f"Two {autonomy}")[0]["state"], "applied", "it runs on that key already")
            self.assertEqual(ask("local", f"Three {autonomy}")[0]["state"], "applied")
            self.assertFalse(ask("local", f"Four {autonomy}")[0].get("costs"))


class EveryTool(unittest.TestCase):
    HERE = {"agent_propose_model", "agent_profile_undo", "kip_change_bot", "create_bot", "update_bot", "start_chat", "propose_team_setup"}
    OWN_CARD = {"change_setting": "a spending or safety setting", "manage_bots": "Apply on its card", "draft_bot_team": "Install on its card",
                "kip_change_setting": "refuses one that costs",
                "video_film_shot": "the film service's own model, and its card names the price each time"}

    def test_a_new_tool_that_takes_a_model_is_noticed(self):
        """A tool that names a connection for a bot, a chat or a task belongs in services/key_asks.py."""
        def names(schema):
            for key, value in (schema.get("properties") or {}).items() if isinstance(schema, dict) else ():
                yield key
                yield from names(value)
                yield from names((value or {}).get("items") or {})
        found = {name for name, spec in registry._REGISTRY.items() if {"endpoint_id", "model", "model_override"} & set(names(spec.schema))}
        self.assertEqual(sorted(found - self.HERE - set(self.OWN_CARD) - NOT_WORK), [])


NOT_WORK = {"schedule_routine", "manage_routine"}      # the connection whose limit reset a routine waits for, not one it runs on


if __name__ == "__main__":
    unittest.main()
