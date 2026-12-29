"""After a restore nothing that waited when the backup was made starts or goes out by itself (core/restore_settle.py).

The whole way: a made-up account in which one thing of every kind waits, its encrypted backup and its plain ZIP, each restored
into an empty folder, and the app started on it in a process of its own. Every sender and every model is a stand-in that only
writes down that it was called. The same folder without a restore is started too: there everything goes, so the check can fail.
And every store and every job that runs by itself is named below, so a new one cannot be missed."""
import ast
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import time
import unittest
import zipfile
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "scripts")]
from test_data_support import TestDataDirectory

CHILD = len(sys.argv) > 1 and sys.argv[1] == "--start"
if not CHILD:
    ENV = TestDataDirectory("kairos-restore-settle-")
    os.environ["JARVIS_DATA_DIR"] = ENV.name

KINDS = {"email", "email to the backup contact", "old incident", "channel message", "task", "card", "bot chat queue", "chat waiting for its bot", "room queue", "nested report",
         "held job", "results turn", "review turn", "question turn", "hands-off post", "swarm schedule", "approved step"}


def start() -> None:
    """In the child: the real app, started and ticking fast, with stand-ins for all that sends or thinks."""
    from fastapi.testclient import TestClient
    started = set()

    def note(kind, value=None):
        async def call(*args, **kwargs):
            started.add(kind(*args, **kwargs) if callable(kind) else kind)
            return value
        return call

    def seen(kind):
        return lambda *args, **kwargs: started.add(kind)

    import app
    from core import bot_routine_runner, email_send, task_scheduler
    from core.channels import registry
    from services import agent_handoff, bot_chat_service, bot_model_holds, bot_room_turns, chat_bot_service, chat_family
    from services import bot_incidents, parked_steps, task_park, watchdog
    from services.content_studio import handsoff
    from services.swarm_service import SwarmService

    def turn(req, prompt, *args, **kwargs):
        return "question turn" if "asks for a decision" in prompt else "results turn" if "assignments" in prompt else "review turn"
    with patch.object(task_scheduler, "POLL_INTERVAL_SECONDS", 1), patch.object(bot_routine_runner, "TICK_SECONDS", 1), \
            patch.object(email_send, "send", note("email", {"id": "m1"})), \
            patch.object(registry, "send_to_channel", note("channel message", True)), \
            patch.object(task_scheduler, "start_run", note(lambda task, *a, **k: "card" if task.get("schedule_kind") == "card" else "task", True)), \
            patch.object(bot_chat_service, "schedule_drain", seen("bot chat queue")), \
            patch.object(chat_bot_service, "release_wait", note("chat waiting for its bot")), \
            patch.object(bot_room_turns, "_ensure_worker", seen("room queue")), \
            patch.object(chat_family, "_schedule", seen("nested report")), \
            patch.object(bot_model_holds, "_ready", lambda *a, **k: {"id": "e"}), \
            patch.object(bot_model_holds, "release", note("held job", True)), \
            patch.object(agent_handoff, "_resume", note(turn, "ACCEPT")), \
            patch.object(handsoff, "publish_due", note("hands-off post", [])), \
            patch.object(watchdog, "SWEEP_SECONDS", 1), patch.object(watchdog, "_email_backup", note("email to the backup contact", False)), \
            patch.object(bot_incidents, "_deliver", note("old incident")), \
            patch.object(SwarmService, "tick_schedules", note("tick")):
        with TestClient(app.app) as client:
            client.portal.call(bot_incidents.drain)   # as after the next turn of any bot
            deadline = time.time() + 12
            while time.time() < deadline and len(started) < len(KINDS) + 1:
                time.sleep(0.25)
            from core import accounts
            from services import swarm_service
            with accounts.as_account(accounts.local_account()):
                if any(row.get("status") == "approved" and not row.get("used_at") for store in (parked_steps, task_park) for row in store._load()):
                    started.add("approved step")
            if any((s["configuration"].get("schedule") or {}).get("enabled") for s in swarm_service.current.store.scheduled_systems()):
                started.add("swarm schedule")
    print("STARTED " + json.dumps(sorted(started - {"tick"})), flush=True)


if CHILD:
    start()
    os._exit(0)

from core import backup, restore_settle


def fill() -> None:
    """One thing of every kind that waits, made by the services themselves where they can make it."""
    import asyncio
    from core import accounts, bot_assignments, bot_rooms_store, outbox, tool_registry
    from core import session_manager_store as sessions
    from core.atomic_io import write_json_atomic
    from core.auth import SINGLE_USER
    from core.session_manager import session_manager
    from core.swarm.store import BudgetLimit, SwarmStore
    from services import agent_handoff, bot_incidents, bot_model_holds, bot_rooms, email_batches, watchdog
    from services.agent_service import agent_service
    from services.content_studio import studio
    from services.task_service import task_service
    owner, now = SINGLE_USER, time.time()
    boss, peer = agent_service.create("Boss"), agent_service.create("Peer")
    agent_service.update(boss["id"], peers=[peer["id"]]), agent_service.update(peer["id"], peers=[boss["id"]])
    thread = session_manager.create_session()["id"]
    agent_service.make_agent_chat(thread, boss)

    messages = [{"from": "me@example.com", "to": [f"{name}@example.com"], "cc": [], "subject": "Hello", "body": "Hi",
                 "send_at": now - 60, "status": "pending"} for name in ("ana", "ben")]
    for message in messages:
        email_batches.save(owner, {"from": message["from"], "messages": [message], "hash": email_batches._digest([message]),
                                   "spacing": 60, "skip_if_replied": False}, approved_by=owner)
    batch = email_batches._load()[0]["id"]
    draft = {"owner": owner, "created_at": now, "source": "", "agent_id": None, "note": "", "outside": False}
    write_json_atomic(accounts.path("send_queue.json"), [
        {**draft, "id": "mail", "status": "approved", "approved_at": now, "approved_hash": "h", "batch_id": batch, "hash": "h", "message": messages[0]},
        {**draft, "id": "text", "status": "approved", "approved_at": now, "approved_hash": "t", "hash": "t", "kind": "text",
         "message": {"to": ["Sam"], "chat": "c1", "handle": "+15550100100", "body": "On my way"}}])
    outbox.enqueue("k1", "discord:1", "A report", "Report", send=False)

    task = task_service.create_task("Send the notes", "do it", "interval", interval_seconds=3600)
    task_service._tasks[task["id"]]["next_run_at"] = "2026-01-01T09:00:00+00:00"
    card = task_service.create_task("Sort the list", "sort it", "card", agent_id=peer["id"])
    task_service.set_card_status(card["id"], "ready")
    step = {"owner": owner, "tool": "send_email", "hash": "x", "title": "Send it", "description": "", "created_at": now,
            "status": "approved", "answered_at": now, "row": "r1", "card": "none"}
    write_json_atomic(accounts.path("parked_steps.json"), [{**step, "id": "p1", "bot_id": boss["id"]}, {**step, "id": "p2", "bot_id": boss["id"], "status": "waiting"}])
    write_json_atomic(accounts.path("task_parked.json"), [{**step, "id": "p3", "task_id": task["id"]}])

    bot_model_holds.open_hold(boss, "chat", {}, owner=owner, session_id=thread, title="A question", facts={"reason": "lost", "until": None}, payload={"text": "hi"})
    child = session_manager.create_session()["id"]
    write_json_atomic(accounts.path("chat_family.json"), {"budget": {}, "pending": [
        {"id": child, "key": "rep", "parent_id": thread, "title": "Side work", "status": "done", "line": "Done.", "at": now}]})
    with sessions.transaction() as conn:
        conn.execute("INSERT INTO bot_followups(id,owner,bot_id,session_id,send_id,payload,state,created_at) VALUES('f1',?,?,?,'s1','{}','pending',?)",
                     (owner, boss["id"], thread, now))
    sessions.update_document(child, lambda doc: doc.update(attached_wait={"user": owner, "text": "hi", "index": 0}))
    room = bot_rooms.create(owner, "Planning", bot_ids=[boss["id"], peer["id"]], setup_done=True)
    bot_rooms_store.queue_add(room["id"], room["threads"][0]["id"], {"text": "hi"})

    def delegate(run):
        before = {c["id"] for c in task_service.list_tasks()}
        ctx = tool_registry.ToolContext(session_id=thread, agent_id=boss["id"], assignment_run_id=run)
        asyncio.run(tool_registry.call("coordinate_bots", {"bot_ids": [peer["id"]], "message": f"Work of {run}", "done_when": "A list",
                                                           "reason": "Needed"}, ctx, tool_registry.CLAUDE))
        made = next(c for c in task_service.list_tasks() if c["id"] not in before)
        made["batch_closed_at"] = now
        made["comments"].append({"at": now, "kind": "result", "text": "Three topics.", "by": "agent"})
        return made
    back, reviewed, asking = delegate("one"), delegate("two"), delegate("three")
    back["status"] = "done"
    bot_assignments.update(back["assignment_id"], status="completed", outcome="done")
    reviewed["status"] = "review"
    bot_assignments.update(reviewed["assignment_id"], status="reviewing", result="Three topics.", review={"queued_at": now})
    asking["status"] = "blocked"
    with patch.object(agent_handoff, "schedule_question"):
        item = agent_service.add_item(peer["id"], "question", "Which list?", "The long or the short one?")
        item["card_id"] = asking["id"]
        agent_service._save_inbox()
    task_service._save_tasks()

    watchdog.set_backup_contact("mia@example.com", 60)
    write_json_atomic(accounts.own("watch_alerts.json"), [{"id": "al", "key": "stall:x", "text": "it looks stuck", "at": now - 7200,
                                                           "acked_at": None, "backup_sent_at": None}])
    bot_incidents.teams.save(bot_incidents._path(), {"version": 1, "buckets": {}, "incidents": [
        {"id": "inc", "bot_id": peer["id"], "thread_id": thread, "kind": "failed", "detail": "It failed.", "owner_user": owner,
         "chief_bot_id": boss["id"], "delivery": "pending", "created_at": now}]})
    studio.update_settings(hands_off=True)
    store = SwarmStore(Path(ENV.name) / "swarm" / "swarm.sqlite3")
    limit = BudgetLimit(10000)
    system, _lead = store.create_system(owner, "Company", "Mission", pool_id=store.create_pool("Pool", limit),
                                        system_limit=limit, lead_limit=limit)
    store.db.execute("UPDATE systems SET configuration=? WHERE id=?", (json.dumps(
        {"mode": "scheduled", "schedule": {"enabled": True, "auto_spend_confirmed": True}}), system))
    store.db.commit()
    store.close()


class WholeRestore(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from services import bot_backup
        fill()
        cls.work = Path(ENV.name + "-work")
        cls.work.mkdir()
        cls.addClassCleanup(shutil.rmtree, cls.work, True)
        cls.zip, cls.kbackup, cls.password = cls.work / "plain.zip", cls.work / "sealed.kbackup", "a-long-test-password"
        backup.make_backup(str(cls.zip))
        bot_backup.export(cls.password, cls.kbackup)

    @classmethod
    def tearDownClass(cls):
        from core import bot_rooms_store, session_manager_store
        from services import content_studio
        content_studio.close_all(), bot_rooms_store.close(), session_manager_store.close()

    def folder(self, name):
        folder = self.work / name
        folder.mkdir()
        return folder

    def started(self, data) -> set:
        """What the app does by itself in its first seconds on this folder."""
        env = {**os.environ, "JARVIS_DATA_DIR": str(data), "JARVIS_VAULT_DIR": str(data / "vault"), "PYTHONUTF8": "1"}
        run = subprocess.run([sys.executable, "-B", str(Path(__file__).resolve()), "--start"], cwd=ROOT, env=env, capture_output=True,
                             text=True, encoding="utf-8", errors="replace", timeout=110)
        line = next((row for row in run.stdout.splitlines() if row.startswith("STARTED ")), None)
        self.assertIsNotNone(line, (run.stdout + run.stderr)[-3000:])
        return set(json.loads(line[8:]))

    def test_without_a_restore_everything_that_waits_goes(self):
        data = self.folder("again")
        with zipfile.ZipFile(self.zip) as archive:
            archive.extractall(data)
        self.assertEqual(self.started(data), KINDS)

    def check(self, data):
        self.assertEqual(self.started(data), set())
        last = json.loads((data / ".restore" / "last.json").read_text(encoding="utf-8"))
        self.assertTrue(last["ok"], last)
        for words in ("Scheduled work is off", "2 approved emails and 1 approved text were not sent and need a new yes: check Sent first.",
                      "1 message to a channel was not sent: check whether it arrived.", "2 steps you had approved were dropped.", "1 job that waited for a model was dropped.",
                      "3 messages that waited for a bot were not started.", "1 report of a nested chat was not passed on.",
                      "2 decisions between bots wait for you in the Inbox.", "1 open alert was closed: your backup contact is not told of it.", "1 bot problem was not passed on to its team's chief.",
                      "Hands-off posting is off.", "Swarm schedules are off."):
            self.assertIn(words, last["note"])
        folder = next((data / "accounts").iterdir())

        def read(*name):   # some stores are still in the data folder itself
            place = folder.joinpath(*name)
            return json.loads((place if place.exists() else data.joinpath(*name)).read_text(encoding="utf-8"))
        for batch in read("email_batches.json"):
            self.assertEqual((batch["status"], batch["messages"][0]["status"]), ("held", "held"))
            self.assertIn("check Sent", batch["messages"][0]["note"])
        for row in read("send_queue.json"):
            self.assertEqual((row["status"], row["restored"], row.get("approved_at")), ("queued", True, None), "asks for a new yes")
        place = next(p for p in (folder / "sessions.db", data / "sessions.db") if p.exists())
        with closing(sqlite3.connect(place)) as db:
            [(status, why)] = db.execute("SELECT status, last_error FROM deliveries WHERE key='k1'").fetchall()
        self.assertEqual(status, "failed")
        self.assertIn("Check whether it arrived", why)
        self.assertEqual([row["status"] for row in read("parked_steps.json")], ["void", "waiting"], "an open question stays one")
        asked = [item for item in read("agents", "inbox.json") if item["status"] == "open" and not item.get("escalated_item_id")]
        self.assertEqual(sorted(item["kind"] for item in asked), ["question", "report"])
        self.assertTrue(any("restored from a backup" in c["text"] for t in read("tasks.json").values() for c in t.get("comments") or []))

    def test_after_the_plain_zip_nothing_starts(self):
        data = self.folder("from-zip")
        with patch("core.backup._data_dir", return_value=str(data)):
            backup.stage_restore(str(self.zip))
        self.check(data)

    def test_after_the_encrypted_backup_nothing_starts(self):
        from services import bot_backup
        data = self.folder("from-sealed")
        info = bot_backup.preview(self.kbackup, self.password, owner_user="owner")
        with patch("core.backup._data_dir", return_value=str(data)), patch.object(bot_backup, "server_busy", return_value=False):
            bot_backup.restore(info["upload_id"], self.password, "REPLACE", owner_user="owner")
        self.check(data)


class EachStore(unittest.TestCase):
    """What the whole restore does not reach: a send that was under way, another account, a store that is not there."""

    def settle(self, files: dict) -> tuple[dict, Path]:
        import tempfile
        data = Path(tempfile.mkdtemp(prefix="kairos-settle-one-"))
        self.addCleanup(shutil.rmtree, data, True)
        for name, value in files.items():
            (data / name).parent.mkdir(parents=True, exist_ok=True)
            (data / name).write_text(json.dumps(value), encoding="utf-8")
        found = backup.disable_restored_automations(str(data))
        return found, data

    def read(self, data, name):
        return json.loads((data / name).read_text(encoding="utf-8"))

    def test_an_email_that_was_being_sent_is_unsure_and_never_asked_for_again(self):
        row = {"id": "q", "owner": "o", "status": "approved", "batch_id": "b", "message": {"to": ["ana@example.com"]}}
        found, data = self.settle({"email_batches.json": [{"id": "b", "status": "approved", "messages": [{"status": "sending"}]}],
                                   "send_queue.json": [row]})
        self.assertEqual(self.read(data, "email_batches.json")[0]["messages"][0]["status"], "unsure")
        self.assertEqual(self.read(data, "send_queue.json"), [row], "its row shows what became of the email")
        self.assertEqual(found["emails"], 0)

    def test_each_account_is_settled_and_a_sent_email_stays_sent(self):
        batch = {"id": "b", "status": "approved", "messages": [{"status": "sent"}, {"status": "pending"}]}
        found, data = self.settle({f"accounts/{name}/email_batches.json": [batch] for name in ("one", "two")})
        self.assertEqual(found["emails"], 2)
        for name in ("one", "two"):
            messages = self.read(data, f"accounts/{name}/email_batches.json")[0]["messages"]
            self.assertEqual([m["status"] for m in messages], ["sent", "held"])

    def test_nothing_waiting_says_nothing_and_changes_nothing(self):
        kept = {"email_batches.json": [{"id": "b", "status": "cancelled", "messages": [{"status": "cancelled"}]}],
                "parked_steps.json": [{"id": "p", "status": "approved", "used_at": 5}, {"id": "w", "status": "waiting"}]}
        found, data = self.settle(kept)
        self.assertEqual(restore_settle.words(found), "")
        self.assertEqual({name: self.read(data, name) for name in kept}, kept)

    def test_an_alert_from_before_reaches_nobody_and_is_not_raised_again_while_it_lasts(self):
        import asyncio
        from services import watchdog
        now, sent = time.time(), []
        _found, data = self.settle({"watch_alerts.json": [
            {"id": "a", "key": "fail:t:1", "text": "it failed", "at": now - 7200, "acked_at": None, "backup_sent_at": None},
            {"id": "b", "key": "fail:u:1", "text": "it failed", "at": now - 7200, "acked_at": now - 7000, "over_at": now - 6000}],
            "watch_backup.json": {"email": "mia@example.com", "after_minutes": 60}})

        async def email(address, row, at):
            sent.append(row["key"])
            return True
        failing = [("fail:t:1", "it failed")]
        with patch.object(watchdog, "_alerts_file", lambda: str(data / "watch_alerts.json")), \
                patch.object(watchdog, "_backup_file", lambda: str(data / "watch_backup.json")), \
                patch.object(watchdog, "watch_enabled", lambda: True), patch.object(watchdog, "_email_backup", email), \
                patch.object(watchdog, "conditions", lambda at=None: failing), patch("services.field_alerts.tell_owner_soon"):
            for later in (0, 7200, 14400):
                asyncio.run(watchdog.sweep(now + later))
            self.assertEqual(sent, [])
            failing[0] = ("fail:t:2", "it failed again")      # after the restore: told as ever
            asyncio.run(watchdog.sweep(now + 14500))
            asyncio.run(watchdog.sweep(now + 14500 + 7200))
        self.assertEqual(sent, ["fail:t:2"])

    def test_a_card_the_person_starts_again_brings_the_asking_bots_turn(self):
        """Its batch was not over when the backup was made: the bot that asked hears of it when it is, and not by itself before."""
        import asyncio
        from services import agent_handoff
        from services.agent_service import agent_service
        asked = {"kind": "bot", "run_id": "r", "agent_id": "a", "session_id": "s", "created_at": 1}
        for status in ("ready", "running", "backlog", "blocked", "review"):
            card = {"id": "c", "name": "Sort", "schedule_kind": "card", "status": status, "comments": [], "requester": asked, "created_at": 1,
                    "batch_closed_at": 2, "last_run_at": 5}
            other = {**card, "id": "d", "status": "blocked"}
            _found, data = self.settle({"tasks.json": {"c": card, "d": other}})
            cards = list(self.read(data, "tasks.json").values())
            turns = []

            async def turn(req, prompt, *args, **kwargs):
                turns.append(prompt)

            def wake():
                with patch.object(agent_handoff, "_groups", lambda: {"r": cards}), patch.object(agent_handoff, "_resume", turn), \
                        patch.object(agent_service, "can_run", lambda *a: (True, "")), patch.object(agent_handoff.task_service, "_save_tasks"), \
                        patch("services.bot_model_turn.can_start", lambda *a: True), patch.object(agent_handoff, "_stuck_reviews"), \
                        patch.object(agent_handoff, "_assignment_tick"):
                    asyncio.run(agent_handoff.wake_batches())
                return len(turns)
            with self.subTest(status):
                self.assertEqual(wake(), 0, "nothing by itself")
                cards[0].update(status="running")
                self.assertEqual(wake(), 0, "the person started it: not over yet")
                cards[0].update(status="review", last_run_at=time.time() + 1)
                cards[0]["comments"].append({"kind": "result", "text": "Sorted.", "at": time.time(), "by": "jarvis"})
                self.assertEqual(wake(), 1)
                self.assertIn("Sorted.", turns[0])
                self.assertEqual(wake(), 1, "once")

    def test_a_turn_that_ran_when_the_backup_was_made_is_not_called_stopped_later(self):
        card = {"id": "c", "schedule_kind": "card", "status": "done", "comments": [], "batch_resumed_at": 3,
                "requester": {"kind": "bot", "run_id": "r", "agent_id": "a"}, "turn_tries": {"begun": 1, "turn_at": 4}}
        _found, data = self.settle({"tasks.json": {"c": card}})
        self.assertEqual(self.read(data, "tasks.json")["c"]["turn_tries"], {"begun": 1})

    def test_a_decision_of_the_person_after_the_restore_brings_the_asking_bots_turn(self):
        from services import agent_handoff, person_decisions
        _found, data = self.settle({"tasks.json": {"c": {"id": "c", "schedule_kind": "card", "status": "review", "comments": [],
                                                         "requester": {"kind": "bot", "run_id": "r", "agent_id": "a"}}}})
        cards = list(self.read(data, "tasks.json").values())
        self.assertTrue(agent_handoff._resting(cards, time.time()))
        self.assertFalse(agent_handoff._decided_since(cards), "nothing by itself")
        with patch.object(person_decisions, "count", return_value=1), patch.object(person_decisions, "late", return_value=False):
            self.assertTrue(agent_handoff._decided_since(cards))


# -- every store, and every job that runs by itself ---------------------------------------------------------------------
# Settled: by core/restore_settle.py, or by core/backup.py `disable_restored_automations` (tasks and cards, webhooks, app events).
SETTLED = {"email_batches.json", "send_queue.json", "parked_steps.json", "task_parked.json", "bot_model_holds.json", "chat_family.json",
           "sessions.db", "bot_rooms.sqlite3", "bot_assignments.sqlite3", "tasks.json", "studio.db", "swarm.sqlite3", "triggers.json",
           "bot_automation_events.sqlite3", "watch_alerts.json", "bot-teams"}
# Left as they are, each with the reason nothing starts or goes out from it.
LEFT = {
    "only read: what the person or a bot made, or what was done": """action_record.json agent_conversations.json agents.json attachments
        bot-activity bot-memory-state bot-profiles bot-recall bot-resource-settings bot-room-files bot-skill-state
        bot-tool-results bot-workspaces bot_cards.json bot_changes.json bot_data bot_decisions bot_departments.json bot_peer_state.json
        bot_presets.json bot_reports bot_routine_trash.json bot_usage bot_voice bot_workbench.json browser.db call_voice.json cards.sqlite
        chat_archive_batches.json chat_cards_expired.json computer contacts.json count.sqlite3 data.sqlite3 design_style_drafts
        design_systems designs documents documents_index.json email_attachments email_read_usage.json export.db forge generated_files
        generated_images image_usage.json key4.db makes memory notes.json projects.json recall.sqlite send_ledger.json sessions.sqlite3
        setting_changes.json skills store-installs.json tab-data token_usage.json token_usage_daily.json tool_results videos
        voice_fillers voice_guide.json contact_details.json routine_access_before.json
        bot_briefs.json capabilities.json pronunciations.json realtime_usage.json send_counts.json shared_library_added.json shared_with_me.json
        speech_speed.json topic_searches.json voice_trace.json whatsapp_windows.json""",
    "a setting, an account or a rule: used by work that something else starts": """bot-connections bot-grants-state.json bot-keys.json
        bot_approval_state.json bot_automation_changes.json bot_defaults.json bot_onboarding.json connector_grants.json
        creative-connections.json email_accounts.json google_accounts.json integrations.json model_endpoints.json permissions.json
        standing_rules.json unattended_keys.json cli_sign_ins.json mac_sources.json microsoft_accounts.json phone_connection.json
        reach_me.json realtime_settings.json safety_controls.json safety_global.json send_rules.json setup.json social.json
        voice_engine_keys.json""",
    "a call or a render that was cut off is over; none is begun by the app": "jobs.json outbound_calls.json rings.json",
    "runs only on a new event of this Kairos": "hooks.json events.json email_triage.json",
    "tells only the person themselves": """bot-attention.sqlite3 calendar_events.json field_alerts.json front_desk
        watch_roles.json watchdog_tokens.json""",
    "whom an alert goes to that nobody answered; the alerts are settled": "watch_backup.json",
    "the install's own: sign-ins, addresses, models, logs and pages": """accounts auth.json avatar_provider.json bin business certs
        channel_sessions.json connectors.json discord_bots.json gguf_models google_workspace.json logs microsoft_graph.json
        model_price_feeds.json model_shares.json password_resets.json phone_devices.json remote_address.json run sandbox_changes sessions
        sessions.json sessions.pre-sqlite-backup sessions_index.json settings.json shared_library speech_models tabs""",
    "what the person shared; a link ended since stays ended (core/restore_access.py), and nothing is sent": "shares.db",
    "a count of what bots sent, against the limits": "bot_outbound.sqlite3",
    "work that was cut off is marked as stopped at the start, never run again": "agent_calls chat_tasks",
    "a second try of a change asks the person again": "unconfirmed_changes.json connector_paid_calls.json",
    "which claude.ai connectors were seen to count credits: it only makes Kairos ask": "connector_counts.json",
    "a log of spoken approvals; an open one lives in memory only": "voice_approvals.json",
    "never in a backup": "mobile_activity.db",
}
# What the app starts at its start and on its ticks (app.py's lifespan, core/task_scheduler.py, core/front_desk_tick.py).
STARTERS_SETTLED = """agent_handoff bot_app_events bot_chat_service bot_rooms bot_rooms_store bot_routine_runner chat_bot_service chat_family
    content_studio email_batches routine_access send_queue_texts session_manager_store"""
STARTERS_LEFT = {
    "keeps the app, its files, windows and engines in order": """antigravity_frames accounts addons background_tasks bot_automation_changes bot_cards bot_data
        bot_skill_library bot_sweeps bot_turn_context call_voices chat_archive chat_idle_close creative_move chat_live chat_terminals chat_trash computer
        content_trash events file_checkpoints forge_apps forge_terminals image_gen mcp_client price_feeds remote_address remote_tunnel
        safety_controls speech_acceleration speech_idle startup_progress store_writer studio_job_bridge style_compare tool_access watchdog""",
    "learns or reads for later, sends nothing": "bot_keep_warm bot_memory_routes bot_memory_upkeep memory",
    "tells only the person themselves": """bot_incidents bot_push email_checks front_desk front_desk_brief front_desk_proactive
        front_desk_tick kip_flow kip_full_access kip_notices kip_reminders mobile_activity""",
    "its routine is a task, off after a restore": "front_desk_watch",
    "writes the summary of a call that was cut off": "agent_calls",
    "says in the chat that a paid request got no answer; sends nothing": "app_spend",
    "answers new messages; its sign-ins are not in a backup": "channels integrations",
}


def named(left: dict) -> set:
    return {name for names in left.values() for name in names.split()}


class NothingIsMissed(unittest.TestCase):
    """A new store or a new job at the start must say here what a restore does with it."""

    def test_every_store_is_settled_or_left_for_a_reason(self):
        found = set()
        for path in (*(ROOT / "core").rglob("*.py"), *(ROOT / "services").rglob("*.py")):
            source = path.read_text(encoding="utf-8")
            found |= set(re.findall(r"accounts\.(?:path|own)\(\s*[\"']([^\"']+)[\"']", source))
            found |= set(re.findall(r"os\.path\.join\((?:constants\.)?DATA_DIR,\s*[\"']([^\"']+)[\"']", source))
            found |= set(re.findall(r"[\"']([\w-]+\.(?:db|sqlite3?))[\"']", source))
            found |= set(re.findall(r"account_dir\([^\n]*?[\"']([\w-]+\.json)[\"']", source))
            if "account_dir(" in source or "DATA_DIR" in source:
                found |= set(re.findall(r"(?m)^_?(?:[A-Z]+_)?FILE = [\"']([\w-]+\.json)[\"']", source))
        self.assertGreater(len(found), 90, "the stores are still found in the source")
        self.assertEqual(found - SETTLED - named(LEFT), set(),
                         "A new store. Can something in it start or be sent by itself after a restore? Then settle it in "
                         "core/restore_settle.py and add it to fill() here; if not, name it in LEFT with the reason. Does it give "
                         "somebody or a bot access that can be taken back? Then it needs a rule in core/restore_access.py too.")
        self.assertEqual((SETTLED | named(LEFT)) - found, set(), "a name that no longer exists")
        self.assertEqual(SETTLED & named(LEFT), set())

    def test_every_store_that_gives_access_still_exists(self):
        from core import restore_access
        source = "\n".join(p.read_text(encoding="utf-8") for folder in ("core", "services") for p in (ROOT / folder).rglob("*.py")
                           if p.name != "restore_access.py")
        for name, *_rest in restore_access.RULES:
            self.assertIn(f'"{name.split("/")[-1]}"', source, "a name that no longer exists")

    def test_every_job_at_the_start_is_known(self):
        def imported(path, functions):
            for node in ast.walk(ast.parse((ROOT / path).read_text(encoding="utf-8"))):
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in functions:
                    for line in ast.walk(node):
                        if isinstance(line, ast.ImportFrom) and line.module:
                            whole = line.module in ("core", "services", "routes")
                            yield from ({a.name for a in line.names} if whole else {line.module.split(".")[-1]})
        found = {*imported("app.py", {"lifespan"}), *imported("core/front_desk_tick.py", {"_tick_one"}),
                 *imported("core/task_scheduler.py", {"start", "dispatch_cards", "_tick", "_tick_account", "_bots_loop", "_watch_loop",
                                                      "_memory_tick", "_run_due", "_youtube_daily", "_social_daily", "_hands_off_due",
                                                      "_page_reads_due", "_check_mcp_servers"})}
        known = set(STARTERS_SETTLED.split()) | named(STARTERS_LEFT)
        self.assertEqual(found - known, set(), "A new job that runs by itself: does it start or send what a restored backup holds?")
        self.assertEqual(known - found, set(), "a name that no longer exists")


if __name__ == "__main__":
    unittest.main()
