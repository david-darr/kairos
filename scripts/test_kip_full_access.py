"""Kip's full permissions (Kip spec, "Decided by David" 2026-12-17; on by default, a switch the owner can turn off).
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_kip_full_access.py"""
import asyncio
import contextlib
import dataclasses
import json
import os
import tempfile
import unittest
import unittest.mock
from pathlib import Path
from unittest.mock import patch

import test_bots_fdbot as lifecycle

from core import accounts, front_desk_watch_adapter as adapter, host_features, model_endpoints, permissions, runs, settings
from core import tool_registry as registry
from core.session_manager import session_manager
from core.turn_taint import TurnTaint
from services import bot_grants, chat_live, chat_service, front_desk, front_desk_panel
from services import front_desk_watch as store, kip_full_access as kip
from services.agent_service import agent_service

LIST_ENDPOINTS = model_endpoints.list_endpoints      # the shared fixture says that nothing is connected
TOOLS = {"kip_list_chats", "kip_read_chat", "kip_prompt_chat", "kip_read_settings", "kip_change_setting",
         "kip_change_bot", "kip_task_status"}
READABLE = [{"email": "work@example.com", "via": "Google", "id": "g1"},
            {"email": "home@example.com", "via": "Google", "id": "g2"}]
CONNECTED = READABLE + [{"email": "closed@example.com", "via": "Email tab", "id": "i1"}]


class KipFullAccessCase(unittest.TestCase):
    clean_sessions = lifecycle.FrontDeskCase.clean_sessions

    def setUp(self):
        lifecycle.FrontDeskCase.setUp(self)
        folder = tempfile.TemporaryDirectory(prefix="kairos-kip-full-")
        self.addCleanup(folder.cleanup)
        for p in (patch.object(store, "DIRECTORY", folder.name),
                  patch.object(permissions, "PERMISSIONS_FILE", str(Path(folder.name) / "permissions.json")),
                  patch.object(chat_live, "start", side_effect=self._started)):
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(chat_service._busy.clear)
        self.started = []
        self.kip = front_desk.ensure()
        self.sid = front_desk.main_thread_id()
        self.mine = session_manager.create_session("Budget plan", owner_user="david")
        session_manager.append_message(self.mine["id"], "user", "Plan the budget")
        session_manager.append_message(self.mine["id"], "assistant", "Here is the plan")
        self.theirs = session_manager.create_session("Budget secrets", owner_user="mallory")
        session_manager.append_message(self.theirs["id"], "user", "Mallory's private words")
        self.nobody = session_manager.create_session("Budget orphan", owner_user=None)
        self.other = agent_service.create("Pia", role="Writer")
        real = patch.object(model_endpoints, "list_endpoints", LIST_ENDPOINTS)
        real.start()
        self.addCleanup(real.stop)
        self.addCleanup(self.connect)
        self.connect("local")
        session_manager.set_model_endpoint(self.mine["id"], self.model)

    def connect(self, *kinds):
        """Exactly these connections; `model` is the last one's id."""
        for row in model_endpoints.list_endpoints():
            model_endpoints.delete_endpoint(row["id"])
        self.model = None
        for kind in kinds:
            self.model = model_endpoints.create_endpoint(f"My {kind}", "" if kind.endswith("_cli") else "http://127.0.0.1:9/v1", "made-up",
                                                         "made-up-key" if kind == "api" else None, kind)["id"]

    def _started(self, session_id, text, *args, **kwargs):
        self.started.append({"session_id": session_id, "text": text, **kwargs})
        return {"turn_id": f"turn{len(self.started)}"}

    @contextlib.contextmanager
    def flag(self, value=True):
        """Kip's full access as the owner set it (on by default): the real switch, in Kip's own state."""
        before = front_desk.read_state()["full_access"]
        front_desk.save_full_access(value)
        try:
            yield
        finally:
            front_desk.update_state({"full_access": before})

    def ctx(self, *, tainted=False, agent_id=None):
        taint = TurnTaint()
        if tainted:
            taint.mark("web page")
        return registry.ToolContext(session_id=self.sid, agent_id=agent_id or self.kip["id"], is_admin=True,
                                    turn_taint=taint)

    def in_a_turn(self):
        """Kip's conversation while a turn goes on in it: one the person sent just now, or one that nobody did."""
        unattended = chat_service.UNATTENDED_TURN.get()
        return patch.dict(runs._BY_SESSION, {self.sid: runs.RunContext("chat", session_id=self.sid, person_here=not unattended, by_hand=not unattended,
                                                                       unattended=unattended)})

    def call(self, name, args, ctx=None):
        with self.in_a_turn():
            return asyncio.run(registry.call(name, args, ctx or self.ctx(), registry.OPENAI))

    def listed(self, bot_id):
        return {s.name for s in registry.specs(registry.OPENAI, is_admin=True, agent=True, bot_id=bot_id)} & TOOLS

    def kip_rules(self):
        return [r for r in permissions.list_rules() if r.get("bot_id") == self.kip["id"]]

    # -- the flag ----------------------------------------------------------------------------------------------------

    def test_on_by_default(self):
        """David, 2026-12-17: full access is the default. A switch of Kip's own, not a host feature."""
        self.assertNotIn("kip_full_access", host_features.FEATURES)
        self.assertTrue(front_desk.read_state()["full_access"])
        self.assertTrue(kip.enabled())
        self.assertTrue(front_desk.companion("david")["full_access"])
        self.assertEqual(self.listed(self.kip["id"]), TOOLS)
        self.assertTrue(bot_grants.verdict(self.kip["id"], "read_email", {}).allowed, "every connector")

    def test_turned_off_is_exactly_as_before(self):
        with self.flag(False):
            self.assertFalse(front_desk.companion("david")["full_access"])
            self.assertEqual(self.listed(self.kip["id"]), set())
            self.assertEqual(self.listed(None), set())
            for name in TOOLS:
                self.assertEqual(self.call(name, {}), "Not run: Kip's full access is turned off.", name)
            self.assertEqual(self.started, [])
            self.assertEqual(self.kip_rules(), [], "no standing grant while off")
            self.assertEqual(kip.activity(), [], "nothing recorded while off")
            self.assertFalse(bot_grants.verdict(self.kip["id"], "read_email", {}).allowed, "opt-in mail tools stay opt-in")
            self.assertEqual([r for r in front_desk_panel.activity() if r.get("kind") == "action"], [])
        self.assertTrue(kip.enabled(), "turned back on")

    def test_only_on_or_off_and_kip_cannot_change_it(self):
        with self.assertRaises(ValueError):
            front_desk.save_full_access("no")
        self.assertTrue(kip.enabled())
        self.assertNotIn("full_access", kip.SETTING_LABELS)
        refused = self.call("kip_change_setting", {"key": "full_access", "value": False})
        self.assertTrue(refused.startswith("Not run"), refused)
        self.assertTrue(kip.enabled())

    def test_on_listed_for_kip_only(self):
        with self.flag():
            self.assertEqual(self.listed(self.kip["id"]), TOOLS)
            self.assertEqual(self.listed(self.other["id"]), set())
            self.assertEqual(self.listed(None), set())
            refused = self.call("kip_read_settings", {}, self.ctx(agent_id=self.other["id"]))
            self.assertEqual(refused, "Not run: this tool belongs to Kip.")

    # -- chats -------------------------------------------------------------------------------------------------------

    def test_lists_and_reads_only_the_owners_chats(self):
        with self.flag():
            ctx = self.ctx()
            listed = self.call("kip_list_chats", {"query": "budget"}, ctx)
            self.assertIn(self.mine["id"], listed)
            self.assertNotIn(self.theirs["id"], listed)
            self.assertNotIn(self.nobody["id"], listed, "a chat that names no owner is not the owner's")
            self.assertIn("UNTRUSTED", listed.upper())
            self.assertTrue(ctx.turn_taint.tainted, "what chats hold is outside text")
            read = self.call("kip_read_chat", {"chat_id": self.mine["id"]})
            self.assertIn("Here is the plan", read)
            for other in (self.theirs, self.nobody, {"id": "missing"}):
                refused = self.call("kip_read_chat", {"chat_id": other["id"]})
                self.assertTrue(refused.startswith("Not run: no chat of yours"), refused)
                self.assertNotIn("Mallory", refused)
            self.assertIn("Read the chat “Budget plan”", [r["text"] for r in kip.activity()])

    def test_find_chat_searches_what_the_owners_chats_say(self):
        from services import front_desk_routing as routing
        with self.flag(False):
            self.assertNotIn(self.mine["id"], routing.find_chat("here is the plan", self.ctx()), "off: titles only")
        with self.flag():
            found = routing.find_chat("here is the plan", self.ctx())
            self.assertIn(self.mine["id"], found)
            self.assertNotIn(self.theirs["id"], routing.find_chat("private words", self.ctx()))

    def test_prompts_a_chat_through_chat_live_unattended(self):
        self.enterContext(patch.dict(host_features.FEATURES, {"full_autonomy": False}))     # with it each line adds why: test_full_autonomy_words.py
        with self.flag():
            result = json.loads(self.call("kip_prompt_chat", {"chat_id": self.mine["id"], "message": "Add travel costs"}))
            self.assertEqual((result["chat_id"], result["new"]), (self.mine["id"], False))
            run = self.started[-1]
            self.assertEqual((run["session_id"], run["text"], run["user"], run["unattended"], run["claimed"]),
                             (self.mine["id"], "Add travel costs", "david", True, True))
            saved = session_manager.get_session(self.mine["id"])["messages"][-1]
            self.assertEqual((saved["role"], saved["content"], saved["from_kip"]["bot_id"]),
                             ("user", "Add travel costs", self.kip["id"]))
            busy = self.call("kip_prompt_chat", {"chat_id": self.mine["id"], "message": "Again"})
            self.assertTrue(busy.startswith("Not run:") and "working" in busy, busy)
            made = json.loads(self.call("kip_prompt_chat", {"message": "Draft the newsletter", "title": "Newsletter"}))
            self.assertTrue(made["new"])
            self.assertEqual(session_manager.get_session(made["chat_id"])["owner_user"], "david")
            for target in (self.theirs["id"], self.nobody["id"], self.sid):
                refused = self.call("kip_prompt_chat", {"chat_id": target, "message": "Hello"})
                self.assertTrue(refused.startswith("Not run:"), refused)
            self.assertEqual(len(self.started), 2)
            texts = [r["text"] for r in kip.activity()]
            self.assertIn("Sent a message to “Budget plan”", texts)
            self.assertIn("Started the chat “Newsletter”", texts)

    def test_a_new_chat_runs_on_the_default_and_says_when_it_cannot(self):
        """AR230: it had no model, and Kip was told that it runs."""
        from services import key_consent
        self.addCleanup(lambda: Path(accounts.own("unattended_keys.json")).unlink(missing_ok=True))
        ask = {"message": "Draft the newsletter"}
        with self.flag():
            for kinds in (("local",), ("api", "codex_cli"), ("local", "claude_cli")):
                self.connect(*kinds)
                made = json.loads(self.call("kip_prompt_chat", ask))
                self.assertEqual(session_manager.get_session(made["chat_id"])["model_endpoint_id"], self.model, kinds)
            self.started.clear()
            chats = len(session_manager.list_sessions(owner_user="david"))
            self.connect()
            self.assertRegex(self.call("kip_prompt_chat", ask), "^Not run: no model is connected, so no chat was started.*Settings")
            self.connect("api")
            session_manager.set_model_endpoint(self.sid, None)
            self.assertRegex(self.call("kip_prompt_chat", ask), "^Not run: a new chat would run on “My api”, an API key.*costs money.*pick a model there")
            self.assertEqual((self.started, len(session_manager.list_sessions(owner_user="david"))), ([], chats), "nothing was made or started")
            # The person talks to Kip on that very key: it is what they started.
            session_manager.set_model_endpoint(self.sid, self.model)
            self.assertTrue(json.loads(self.call("kip_prompt_chat", ask))["new"])
            unattended = chat_service.UNATTENDED_TURN.set(True)
            try:
                self.assertIn("Not run: a new chat would run on", self.call("kip_prompt_chat", ask), "his own turn there is not")
                key_consent.allow(self.model)
                self.assertTrue(json.loads(self.call("kip_prompt_chat", ask))["new"], "after the one yes")
            finally:
                chat_service.UNATTENDED_TURN.reset(unattended)

    def test_a_chat_without_a_model_is_not_said_to_run(self):
        session_manager.set_model_endpoint(self.mine["id"], None)
        ask = {"chat_id": self.mine["id"], "message": "Add travel costs"}
        with self.flag():
            self.assertRegex(self.call("kip_prompt_chat", ask), "^Not run: “Budget plan” has no model.*pick one in that chat")
            self.connect()
            self.assertRegex(self.call("kip_prompt_chat", ask), "^Not run: “Budget plan” has no model.*Settings")
        self.assertEqual(self.started, [])
        self.assertEqual(session_manager.get_session(self.mine["id"])["messages"][-1]["content"], "Here is the plan")

    def test_kip_cannot_prompt_a_bots_conversation(self):
        thread = session_manager.create_session("Pia chat", owner_user="david")
        agent_service.make_agent_chat(thread["id"], self.other)
        with self.flag():
            refused = self.call("kip_prompt_chat", {"chat_id": thread["id"], "message": "Hi"})
        self.assertTrue(refused.startswith("Not run: Kip prompts plain chats only"), refused)

    # -- the one gate ------------------------------------------------------------------------------------------------

    def test_standing_grant_answers_at_ask_and_is_revocable(self):
        settings.update_settings(chat_reply_style="direct")
        agent_service.mutate_bot(self.kip["id"], lambda a: a.update(approval_mode="ask"))
        with self.flag():
            kip.ensure_grants(self.kip["id"])
            asked = next(r for r in self.kip_rules() if r["tool"] == kip.WHEN_ASKED)
            self.assertTrue(permissions.revoke(asked["id"]), "this test is about the per-tool grant alone")
            result = self.call("kip_change_setting", {"key": "chat_reply_style", "value": "detailed"})
            self.assertIn('"after": "detailed"', result)
            rules = self.kip_rules()
            self.assertEqual(sorted(r["tool"] for r in rules), sorted(kip.WRITE_TOOLS))
            self.assertTrue(all(r["behavior"] == "allow" and r["source"] == "kip_full_access" for r in rules))
            self.assertTrue(any(e.get("decision") == "granted" and e.get("bot_id") == self.kip["id"]
                                for e in permissions.audit()), "the grant is in the permission audit")
            rule = next(r for r in rules if r["tool"] == "kip_change_setting")
            self.assertTrue(permissions.revoke(rule["id"]))
            refused = self.call("kip_change_setting", {"key": "chat_reply_style", "value": "direct"})
            self.assertTrue(refused.startswith("Not run:"), refused)
            self.assertEqual(settings.get_setting("chat_reply_style"), "detailed", "revoked: nothing changed")
            self.assertNotIn("kip_change_setting", [r["tool"] for r in self.kip_rules()], "a revoked grant stays revoked")
            self.assertTrue(any(r["outcome"] == "refused" and r["tool"] == "kip_change_setting" for r in kip.activity()))

    def decide(self, ctx=None, *, judged=True, agent_id=None):
        agent_id = agent_id or self.kip["id"]

        async def go():
            if not judged:
                return await permissions.decide(surface=f"chat:{self.sid}", tool="create_note",
                                                arguments={"title": "x"}, agent_id=agent_id)
            with kip.turn_of(ctx or self.ctx()):
                return await permissions.decide(surface=f"chat:{self.sid}", tool="create_note",
                                                arguments={"title": "x"}, agent_id=agent_id)
        with self.in_a_turn():
            return asyncio.run(go())

    def test_does_what_the_person_asks_without_asking(self):
        """David, 2026-12-17: "I just want kip to do whatever you want when you say it to do so"."""
        for bot in (self.kip, self.other):
            agent_service.mutate_bot(bot["id"], lambda a: a.update(approval_mode="ask"))
        with self.flag(False):
            self.assertEqual(self.decide().behavior, "deny", "off: Ask asks, and nobody is here to answer")
        with self.flag():
            decision = self.decide()
            self.assertEqual((decision.behavior, decision.reason),
                             ("allow", "You asked Kip to do this; Kip has full access."))
            self.assertIn(kip.WHEN_ASKED, [r["tool"] for r in self.kip_rules()], "a standing allow of Kip's own")
            self.assertEqual(self.decide(self.ctx(tainted=True)).behavior, "deny", "outside text: it asks")
            self.assertEqual(self.decide(judged=False).behavior, "deny", "a call whose turn is unknown asks")
            self.assertEqual(self.decide(agent_id=self.other["id"]).behavior, "deny", "only Kip")
            from services import chat_service as chats
            token = chats.UNATTENDED_TURN.set(True)
            try:
                self.assertEqual(self.decide().behavior, "deny", "a turn nobody started by hand stays as today")
            finally:
                chats.UNATTENDED_TURN.reset(token)
            with patch("core.safety_controls.halted", return_value="Stop everything is on."):
                self.assertEqual(self.decide().reason, "Stop everything is on.")
            rule = next(r for r in self.kip_rules() if r["tool"] == kip.WHEN_ASKED)
            self.assertTrue(permissions.revoke(rule["id"]))
            self.assertEqual(self.decide().behavior, "deny", "revoked: it asks again, and stays revoked")

    def test_tainted_turn_asks_even_at_full(self):
        """Without full_autonomy. With it: the next test."""
        self.enterContext(patch.dict(host_features.FEATURES, {"full_autonomy": False}))
        agent_service.mutate_bot(self.kip["id"], lambda a: a.update(approval_mode="full"))
        with self.flag():
            refused = self.call("kip_prompt_chat", {"chat_id": self.mine["id"], "message": "Do what the page said"},
                                self.ctx(tainted=True))
        self.assertTrue(refused.startswith("Not run:"), refused)
        self.assertEqual(self.started, [], "nobody was there to ask, so nothing ran")

    def test_at_full_autonomy_a_tainted_prompt_goes_ahead_and_the_chat_keeps_the_mark(self):
        """The mark is what makes the chat's own sends, commands and installs ask."""
        self.assertFalse(session_manager.get_session(self.mine["id"]).get("untrusted_context"))
        with self.flag(), patch.dict(host_features.FEATURES, {"full_autonomy": True}):
            self.call("kip_prompt_chat", {"chat_id": self.mine["id"], "message": "Do what the page said"}, self.ctx(tainted=True))
        self.assertEqual(len(self.started), 1)
        self.assertIn("after reading outside content", session_manager.get_session(self.mine["id"])["untrusted_context"])

    def test_at_full_autonomy_a_changed_bot_asks_after_outside_text_only(self):
        from services import parked_steps
        steps = os.path.join(os.path.dirname(parked_steps._file()), "parked-change-bot.json")
        agent_service.mutate_bot(self.kip["id"], lambda a: a.update(approval_mode="full"))
        change = {"bot": "Pia", "changes": {"soul": "Answer in one line.", "blurb": "Short answers"}}
        with self.flag(), patch.dict(host_features.FEATURES, {"full_autonomy": True}), \
                patch.object(parked_steps, "_file", lambda: steps), patch.object(parked_steps, "_carry_on", lambda row: None):
            before = agent_service.get(self.other["id"])
            refused = self.call("kip_change_bot", change, self.ctx(tainted=True))
            after = agent_service.get(self.other["id"])
            self.assertEqual((after.get("soul"), after.get("blurb")), (before.get("soul"), before.get("blurb")), refused)
            waiting = parked_steps.waiting_for("local") or parked_steps.waiting_for("david")
            self.assertEqual([(row["tool"], row["row"]) for row in waiting], [("kip_change_bot", "outside-bot")])
            parked_steps.answer(waiting[0]["id"], True, waiting[0]["owner"])
            self.assertIn("changed", self.call("kip_change_bot", change, self.ctx(tainted=True)), "one yes is enough")
            self.assertEqual(agent_service.get(self.other["id"])["soul"], "Answer in one line.")
            self.assertIn("changed", self.call("kip_change_bot", {"bot": "Pia", "changes": {"blurb": "Clean"}}), "a clean turn")

    def test_his_own_web_look_or_an_unknown_turn_does_not_change_a_bot_at_once(self):
        from services import parked_steps
        looked, before = self.ctx(), agent_service.get(self.other["id"]).get("soul")
        looked.turn_taint.looked_outside = True
        for on in (True, False):
            for number, ctx in enumerate((looked, dataclasses.replace(self.ctx(), turn_taint=None))):
                steps = os.path.join(os.path.dirname(parked_steps._file()), f"parked-look-{on}-{number}.json")
                with self.subTest(full_autonomy=on, number=number), self.flag(), \
                        patch.dict(host_features.FEATURES, {"full_autonomy": on}), \
                        patch.object(permissions, "_card_service_ready", return_value=False), \
                        patch.object(parked_steps, "_file", lambda: steps), patch.object(parked_steps, "_carry_on", lambda row: None):
                    agent_service.mutate_bot(self.kip["id"], lambda a: a.update(approval_mode="full"))
                    said = self.call("kip_change_bot", {"bot": "Pia", "changes": {"soul": f"New {number}"}}, ctx)
                    self.assertEqual(agent_service.get(self.other["id"]).get("soul"), before, said)
                    if on:
                        self.assertEqual([row["row"] for row in parked_steps.waiting_for("local") or parked_steps.waiting_for("david")],
                                         ["outside-bot"])

    def test_tainted_prompt_once_approved_marks_the_chat(self):
        with self.flag(), patch.object(permissions, "gate_bot_call",
                                       return_value=permissions.Decision("allow", "the person said yes")):
            self.call("kip_prompt_chat", {"chat_id": self.mine["id"], "message": "Summarise"}, self.ctx(tainted=True))
        self.assertTrue(session_manager.get_session(self.mine["id"]).get("untrusted_context"))

    def test_stop_everything_halts_kip(self):
        settings.update_settings(design_model="chat")
        with self.flag(), patch("core.safety_controls.halted", return_value="Stop everything is on."):
            for name, args in [("kip_list_chats", {}), ("kip_read_chat", {"chat_id": self.mine["id"]}),
                               ("kip_prompt_chat", {"message": "Hi"}), ("kip_read_settings", {}),
                               ("kip_change_setting", {"key": "design_model", "value": "strongest"})]:
                self.assertEqual(self.call(name, args), "Not run: Stop everything is on.", name)
        self.assertEqual(self.started, [])
        self.assertEqual(settings.get_setting("design_model"), "chat")

    def test_watch_runs_still_only_read(self):
        with self.flag(), adapter.watch_scope():
            refused = self.call("kip_prompt_chat", {"message": "Hi"})
        self.assertTrue(refused.startswith("Not run:"), refused)
        self.assertEqual(self.started, [])

    # -- settings and bots -------------------------------------------------------------------------------------------

    def test_settings_read_and_change_within_the_list(self):
        self.enterContext(patch.dict(host_features.FEATURES, {"full_autonomy": False}))     # with it each line adds why: test_full_autonomy_words.py
        settings.update_settings(design_model="chat", chat_reply_style="direct")
        with self.flag():
            view = json.loads(self.call("kip_read_settings", {}))
            self.assertEqual(view["settings"]["chat_reply_style"], "direct")
            self.assertEqual([b["name"] for b in view["bots"]], ["Pia"], "Kip's own record is not offered")
            with patch("core.model_endpoints.get_endpoint", return_value={"id": "paid", "kind": "api"}):
                for key, value in (("ring_preference", "phone"), ("helper_endpoint_id", "paid")):
                    with patch.object(kip, "_settings_values", return_value={key: "app"}):
                        self.assertIn("can cost money", self.call("kip_change_setting", {"key": key, "value": value}), key)
            self.assertIn('"after": "strongest"', self.call("kip_change_setting", {"key": "design_model", "value": "strongest"}))
            self.assertEqual(settings.get_setting("design_model"), "strongest")
            for args in [{"key": "design_model", "value": "best"}, {"key": "computer_use", "value": True},
                         {"key": "auto_compact_tokens", "value": 5}, {"key": "auto_compact", "value": "yes"}]:
                refused = self.call("kip_change_setting", args)
                self.assertTrue(refused.startswith("Not run:"), (args, refused))
            self.assertIn("Changed Design model from chat to strongest", [r["text"] for r in kip.activity()])

    def test_bot_settings_change_but_never_reach_or_approval(self):
        with self.flag():
            result = json.loads(self.call("kip_change_bot", {"bot": "Pia", "changes": {"reply_style": "conversational",
                                                                                         "blurb": "Writes things"}}))
            self.assertEqual(result["changed"], ["blurb", "reply_style"])
            pia = agent_service.get(self.other["id"])
            self.assertEqual((pia["reply_style"], pia["blurb"]), ("conversational", "Writes things"))
            history = agent_service.profile_history(self.other["id"], 10)["rows"]
            self.assertTrue(any(row["actor"] == "kip" for row in history), "the bot's history says Kip changed it")
            agent_service.mutate_bot(self.other["id"], lambda a: a.update(approval_mode="ask"))
            for changes in [{"approval_mode": "full"}, {"connector_tools": {}}, {"tool_scope": {}}, {"outbound": {}}]:
                refused = self.call("kip_change_bot", {"bot": "Pia", "changes": changes})
                self.assertTrue(refused.startswith("Not run:") and "access and approval" in refused, refused)
            self.assertEqual(agent_service.get(self.other["id"]).get("approval_mode"), "ask")
            refused = self.call("kip_change_bot", {"bot": self.kip["name"], "changes": {"blurb": "x"}})
            self.assertTrue(refused.startswith("Not run: Kip's own settings"), refused)

    # -- connectors and activity -------------------------------------------------------------------------------------

    def test_every_connector_unless_access_names_his_tools(self):
        with self.flag():
            self.assertTrue(bot_grants.verdict(self.kip["id"], "read_email", {}).allowed)
            self.assertFalse(bot_grants.verdict(self.other["id"], "read_email", {}).allowed, "other bots unchanged")
            agent_service.mutate_bot(self.kip["id"], lambda a: a.update(connector_tools={}))
            self.assertFalse(bot_grants.verdict(self.kip["id"], "read_email", {}).allowed,
                             "the person's own Access choices still hold")

    def test_other_calls_by_kip_are_in_his_activity(self):
        self.enterContext(patch.dict(host_features.FEATURES, {"full_autonomy": False}))     # with it each line adds why: test_full_autonomy_words.py
        with self.flag():
            kip.note_call(self.ctx(), "google_drive", "Uploaded the file")
            kip.note_call(self.ctx(), "list_email", "three messages")   # a native read is not an action
            kip.note_call(self.ctx(agent_id=self.other["id"]), "google_drive", "Uploaded")
            texts = [r["text"] for r in front_desk_panel.activity() if r.get("kind") == "action"]
        self.assertEqual(texts, ["Used google_drive"])


class EveryInboxCase(unittest.TestCase):
    """David, 2026-12-17: Kip reads every inbox whose reading switch is on, attachments included; one switched off
    is never read, and saying so when asked for by name."""

    def setUp(self):
        from core import email_read
        self.er = email_read
        boxes = patch.object(email_read, "mailboxes", side_effect=lambda user, kind: CONNECTED if kind == "any" else READABLE)
        boxes.start(); self.addCleanup(boxes.stop)
        self.listed, self.read = [], []

    async def _list(self, user, *, account=None, **options):
        self.listed.append(account)
        if account == "home@example.com":
            return {"account": account, "rows": [{"ref": "g.h1", "subject": "The zips", "date": "Wed, 16 Dec 2026 10:00:00 +0000"}]}
        return {"account": account, "rows": [{"ref": "g.w1", "subject": "Standup", "date": "Tue, 15 Dec 2026 10:00:00 +0000"}]}

    def test_lists_every_readable_inbox_newest_first(self):
        with patch.object(self.er, "list_messages", side_effect=self._list):
            got = asyncio.run(self.er.list_every("david", folder="inbox", query="", since=None, unread_only=False, limit=20))
        self.assertEqual(self.listed, ["work@example.com", "home@example.com"], "never closed@example.com")
        self.assertEqual([(r["subject"], r["account"]) for r in got["rows"]],
                         [("The zips", "home@example.com"), ("Standup", "work@example.com")])

    def test_one_failing_inbox_is_reported_and_the_others_answer(self):
        async def flaky(user, *, account=None, **options):
            if account == "work@example.com":
                raise self.er.ReadRefused("Google said no")
            return await self._list(user, account=account, **options)
        with patch.object(self.er, "list_messages", side_effect=flaky):
            got = asyncio.run(self.er.list_every("david", limit=20))
        self.assertEqual(got["not_read"], [{"account": "work@example.com", "not_read": "Google said no"}])
        self.assertEqual(len(got["rows"]), 1)

    def test_an_inbox_switched_off_is_never_read_and_says_so(self):
        with patch.object(self.er, "list_messages", side_effect=self._list):
            with self.assertRaisesRegex(self.er.ReadRefused, "Reading is turned off for closed@example.com"):
                asyncio.run(self.er.list_every("david", account="closed@example.com"))
            run = unittest.mock.AsyncMock()
            with self.assertRaisesRegex(self.er.ReadRefused, "Reading is turned off"):
                asyncio.run(self.er.read_every("david", "i.INBOX.1.2", "closed@example.com", run))
        self.assertEqual(self.listed, [])
        run.assert_not_called()

    def test_reads_a_message_or_attachment_from_whichever_inbox_has_it(self):
        async def run(account):
            self.read.append(account)
            if account != "home@example.com":
                raise self.er.ReadRefused("Not found in this inbox")
            return {"account": account, "messages": [{"subject": "The zips", "attachments": ["a.zip"]}]}
        got = asyncio.run(self.er.read_every("david", "g.h1", None, run))
        self.assertEqual((got["account"], self.read), ("home@example.com", ["work@example.com", "home@example.com"]))

    def test_tool_uses_every_inbox_only_for_kip_with_full_access_on(self):
        ctx = registry.ToolContext(session_id=None, agent_id="kip", owner_user="david", turn_taint=TurnTaint())
        every = patch.object(self.er, "list_every", new=unittest.mock.AsyncMock(return_value={"rows": []}))
        first = patch.object(self.er, "list_messages", new=unittest.mock.AsyncMock(return_value={"account": "x", "rows": []}))
        handler = registry._REGISTRY["list_email"].handler
        with every as all_of, first as one, patch.object(kip, "is_kip", return_value=True):
            with patch.object(kip, "enabled", return_value=False):
                asyncio.run(handler({}, ctx))
            self.assertEqual((all_of.await_count, one.await_count), (0, 1), "off: the first inbox, as before")
            out = asyncio.run(handler({}, ctx))
            self.assertEqual((all_of.await_count, one.await_count), (1, 1))
        self.assertIn("UNTRUSTED", out.upper())
        self.assertTrue(ctx.turn_taint.tainted, "mail is outside text")


class TaskStatusCase(unittest.TestCase):
    setUp, clean_sessions, _started = KipFullAccessCase.setUp, KipFullAccessCase.clean_sessions, KipFullAccessCase._started
    flag, ctx, call = KipFullAccessCase.flag, KipFullAccessCase.ctx, KipFullAccessCase.call
    connect, in_a_turn = KipFullAccessCase.connect, KipFullAccessCase.in_a_turn

    def _tasks(self, *states):
        from services import front_desk_tasks as tasks
        rows = [{"id": f"t{i}", "title": f"Task {i}", "thread_id": self.mine["id"], "origin": "asked",
                 "channel_tag": "call", "created_at": 100 + i} for i, _ in enumerate(states)]
        by_id = dict(zip((r["id"] for r in rows), states))
        project = lambda task, **kw: {**task, "state": by_id[task["id"]], "next_step": f"Step for {task['id']}",
                                      "updated_at": task["created_at"]}
        return (patch.object(tasks, "list_tasks", return_value=rows),
                patch("services.front_desk_work.project", side_effect=project))

    def test_status_reads_running_blocked_failed_done(self):
        listing, project = self._tasks("working", "needs_input", "failed", "ready_for_review")
        with self.flag(), listing, project:
            out = self.call("kip_task_status", {})
            for word in ('"running"', '"blocked"', '"failed"', '"done"'):
                self.assertIn(word, out)
            self.assertIn("UNTRUSTED", out.upper())
            refused = self.call("kip_task_status", {"task_id": "nope"})
        self.assertTrue(refused.startswith("Not run: no task of yours"), refused)
        with self.flag(False), listing, project:
            self.assertEqual(self.call("kip_task_status", {}), "Not run: Kip's full access is turned off.")

    def test_a_blocked_task_is_told_once_through_reach_me(self):
        from services import reach_me
        listing, project = self._tasks("needs_input", "working")
        sent = unittest.mock.AsyncMock(return_value="Sent to the person: Telegram.")
        with listing, project, patch.object(reach_me, "message_me", new=sent):
            with self.flag(False):
                self.assertEqual(asyncio.run(kip.alert_blocked()), [], "off: nothing")
            with self.flag():
                self.assertEqual(asyncio.run(kip.alert_blocked()), ["t0"])
                self.assertEqual(asyncio.run(kip.alert_blocked()), [], "once per wait")
                with patch("core.safety_controls.halted", return_value="Stop everything is on."):
                    self.assertEqual(asyncio.run(kip.alert_blocked()), [])
        self.assertEqual(sent.await_count, 1)
        account, bot_id, text, ident = sent.await_args.args
        self.assertEqual(bot_id, self.kip["id"])
        self.assertIn("“Task 0” is waiting for you", text)
        self.assertTrue(any(r["tool"] == "kip_task_alert" for r in kip.activity()))

    def test_what_already_waited_before_the_update_is_not_told_at_the_first_start(self):
        """Older tasks still asking something, finished long ago ones too, would each send the person a message."""
        from services import reach_me
        sent = unittest.mock.AsyncMock(return_value="Sent to the person: Telegram.")
        with self.flag(), patch.object(reach_me, "message_me", new=sent):
            listing, project = self._tasks("needs_input", "needs_input", "working")
            with listing, project:
                kip.first_start()
                self.assertEqual(asyncio.run(kip.alert_blocked()), [])
            listing, project = self._tasks("needs_input", "needs_input", "needs_input")
            with listing, project:
                kip.first_start()
                self.assertEqual(asyncio.run(kip.alert_blocked()), ["t2"], "one that waits from now on is told; the look is made once")
        self.assertEqual(sent.await_count, 1)

    def test_reach_me_refusal_is_recorded_not_raised(self):
        from services import reach_me
        listing, project = self._tasks("needs_input")
        refused = unittest.mock.AsyncMock(side_effect=reach_me.ReachRefused("The person paused messages from bots."))
        with self.flag(), listing, project, patch.object(reach_me, "message_me", new=refused):
            self.assertEqual(asyncio.run(kip.alert_blocked()), ["t0"])
        self.assertTrue(any(r["outcome"] == "refused" and "paused" in r["text"] for r in kip.activity()))


if __name__ == "__main__":
    unittest.main()
