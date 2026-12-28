"""2.4.0, Token §2 (shadow): the per-section plan of a bot turn's resources (services/bot_context_plan.py).

The plan is computed next to bot_turn_context.prepare and compared with it; these tests check the plan itself and
that real chat turns (scripts/bots_chat_harness.py, no model call) send exactly what they sent before.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bot_context_plan.py
"""
import os
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-bot-context-plan-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import scripts.no_real_models  # noqa: E402,F401  (a real model's program is refused)
sys.path.insert(0, str(Path(__file__).resolve().parent))

from bots_chat_harness import OWNER, Harness  # noqa: E402
from bots_memory_support import FakeNotebook  # noqa: E402
from core import host_features  # noqa: E402
from services import bot_context_plan as plan, bot_profile, bot_turn_context as ctx, chat_service  # noqa: E402

NOTES = "Your notebook index (what you have kept about the person and your work):\n"
TEAM = "Your team, Ops:\n"


def line(text):
    return ctx.format_entry(date(2026, 10, 1), "chat", text)


class PlanTests(unittest.TestCase):
    def acked(self, sections, thread="cli:claude"):
        return {"thread": thread, "sections": {k: r for k, (r, _) in plan.keyed(sections).items()}}

    def test_off_and_advertised(self):
        self.assertIn(plan.FEATURE, host_features.advertised())
        self.enterContext(patch.dict(host_features.FEATURES, {plan.FEATURE: False, plan.DELTA_FEATURE: False}))
        self.assertIsNone(plan.observe("s", ["x"], thread="t", stateless=False, just_created=False, sent=True))

    def test_full_when_the_thread_is_not_a_proven_resume(self):
        a = [NOTES + "tea"]
        cases = [(dict(stateless=True, just_created=False), self.acked(a), "stateless brain"),
                 (dict(stateless=False, just_created=True), self.acked(a), "new or reset brain"),
                 (dict(stateless=False, just_created=False), None, "nothing acknowledged"),
                 (dict(stateless=False, just_created=False), self.acked(a, "api:other"), "another endpoint")]
        for flags, acked, reason in cases:
            with self.subTest(reason):
                p = plan.plan(a, acked, thread="cli:claude", **flags)
                self.assertEqual((p["mode"], p["reason"]), ("full", reason))
                self.assertEqual(p["planned_bytes"], p["full_bytes"])

    def test_delta_sends_changed_and_new_whole_and_tombstones_the_removed(self):
        before = [NOTES + "tea", "About the person (their own words):\nLisbon", TEAM + "a"]
        after = [NOTES + "tea and jazz", TEAM + "a", "Saved logins available to you:\n- site"]
        p = plan.plan(after, self.acked(before), thread="cli:claude", stateless=False, just_created=False)
        self.assertEqual(p["mode"], "delta")
        self.assertEqual(p["changed"], ["Your notebook index (what you have kept about the person and your work)"])
        self.assertEqual(p["added"], ["Saved logins available to you"])
        self.assertEqual(p["removed"], ["About the person (their own words)"])
        self.assertEqual(p["unchanged"], ["Your team, Ops"])
        self.assertTrue(p["consistent"], "snapshot + replacements - tombstones equals the full build")
        self.assertLess(p["planned_bytes"], p["full_bytes"] + 200)

    def test_none_when_nothing_changed_and_the_fence_nonce_is_ignored(self):
        before = [NOTES + "[UNTRUSTED-aaaa1111]tea[/UNTRUSTED-aaaa1111]"]
        after = [NOTES + "[UNTRUSTED-bbbb2222]tea[/UNTRUSTED-bbbb2222]"]
        p = plan.plan(after, self.acked(before), thread="cli:claude", stateless=False, just_created=False)
        self.assertEqual((p["mode"], p["planned_bytes"]), ("none", 0))

    def test_repeated_headings_get_their_own_keys(self):
        keys = list(plan.keyed([TEAM + "one", TEAM + "two"]))
        self.assertEqual(keys, ["Your team, Ops", "Your team, Ops #2"])


class TurnTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        # Each saver on its own here; test_beta_defaults.py runs them together, as a new Kairos has them.
        self.enterContext(patch.dict(host_features.FEATURES, {n: False for n in ("bot_context_shadow", "bot_context_delta", "bot_context_insert_delta", "bot_context_rebuild", "bot_thread_reset_on_narrow")}))
        self.h = Harness(self)
        self.nb = FakeNotebook()
        ctx.set_notebook(self.nb)
        self.addCleanup(ctx.set_notebook, None)
        ctx.forget_seen()
        plan.forget()
        plan.reset_counts()
        bot_profile.remove_owner(OWNER)
        self.addCleanup(bot_profile.remove_owner, OWNER)
        self.bot = self.h.bot("Scout")
        self.bid = self.bot["id"]
        self.sid = self.h.thread(self.bot)
        self.nb.put(self.bid, ctx.INDEX, "# Notes\n" + line("Prefers tea over coffee") + "\n")
        on = patch.object(plan, "enabled", return_value=True)
        on.start()
        self.addCleanup(on.stop)

    async def turn(self, text):
        await self.h.send(self.sid, text)
        await self.h.idle()

    async def test_shadow_on_changes_nothing_sent_and_agrees_with_the_real_build(self):
        await self.turn("one [reply:a]")
        await self.turn("two [reply:b]")
        self.nb.put(self.bid, ctx.INDEX, self.nb.text(self.bid, ctx.INDEX) + line("Moved to Lisbon") + "\n")
        await self.turn("three [reply:c]")
        self.assertIn("Prefers tea", self.h.prompts[0])
        self.assertNotIn("Prefers tea", self.h.prompts[1], "unchanged resources are still not resent")
        self.assertIn("Moved to Lisbon", self.h.prompts[2])
        modes = [p["mode"] for p in plan.latest(self.sid)]
        self.assertEqual(modes, ["full", "none", "delta"])
        third = plan.latest(self.sid)[2]
        self.assertEqual(third["changed"], ["Your notebook index (what you have kept about the person and your work)"])
        counts = plan.stats()
        self.assertEqual((counts["mismatches"], counts["disagreements"], counts["acknowledged"]), (0, 0, 3))

    async def test_the_same_context_with_the_shadow_on_or_off(self):
        import re
        scope = {"bot_id": self.bid, "owner": OWNER, "session_id": self.sid}
        out = {}
        for on in (True, False):
            ctx.forget_seen()
            plan.forget()
            with patch.object(plan, "enabled", return_value=on):
                first = ctx.prepare(scope, "hello", just_created=True, stateless=False, thread="cli:claude")
                second = ctx.prepare(scope, "again", just_created=False, stateless=False, thread="cli:claude")
            out[on] = [(re.sub(r"UNTRUSTED-[0-9a-f]+", "N", p.context), p.resources_sent, p.taint) for p in (first, second)]
        self.assertEqual(out[True], out[False])
        self.assertEqual([sent for _, sent, _ in out[True]], [True, False])

    async def test_a_stopped_turn_drops_the_snapshot_so_the_next_is_full(self):
        await self.turn("one [reply:a]")
        plan.observe(self.sid, ["x"], thread="t", stateless=False, just_created=False, sent=True)
        plan.settle(self.sid, "stopped")
        await self.turn("two [reply:b]")
        last = plan.latest(self.sid)[-1]
        self.assertEqual((last["mode"], last["reason"]), ("full", "nothing acknowledged"))

    async def test_a_stateless_brain_is_planned_full_every_turn(self):
        api = {"id": "claude", "name": "Api", "kind": "api"}
        with patch.object(chat_service, "_resolve_endpoint", return_value=api):
            await self.turn("one [reply:a]")
            await self.turn("two [reply:b]")
        self.assertEqual([(p["mode"], p["reason"]) for p in plan.latest(self.sid)], [("full", "stateless brain")] * 2)

    async def test_revoking_drops_the_snapshot(self):
        await self.turn("one [reply:a]")
        ctx.invalidate_bot(self.bid)
        await self.turn("two [reply:b]")
        self.assertEqual(plan.latest(self.sid)[-1]["mode"], "full")

    async def test_background_runs_never_touch_the_snapshot(self):
        await self.turn("one [reply:a]")
        ctx.prepare({"bot_id": self.bid, "owner": OWNER, "session_id": self.sid}, "work", kind="background")
        self.assertEqual(len(plan.latest(self.sid)), 1)
        await self.turn("two [reply:b]")
        self.assertEqual(plan.latest(self.sid)[-1]["mode"], "none")


class DeltaTests(unittest.IsolatedAsyncioTestCase):
    """Token §2, delta sending (host feature bot_context_delta): the plan decides what a chat turn sends."""

    async def asyncSetUp(self):
        # Each saver on its own here; test_beta_defaults.py runs them together, as a new Kairos has them.
        self.enterContext(patch.dict(host_features.FEATURES, {n: False for n in ("bot_context_shadow", "bot_context_delta", "bot_context_insert_delta", "bot_context_rebuild", "bot_thread_reset_on_narrow")}))
        self.h = Harness(self)
        self.nb = FakeNotebook()
        ctx.set_notebook(self.nb)
        self.addCleanup(ctx.set_notebook, None)
        ctx.forget_seen()
        plan.forget()
        plan.reset_counts()
        bot_profile.remove_owner(OWNER)
        self.addCleanup(bot_profile.remove_owner, OWNER)
        self.bot = self.h.bot("Scout")
        self.bid = self.bot["id"]
        self.sid = self.h.thread(self.bot)
        self.nb.put(self.bid, ctx.INDEX, "# Notes\n" + line("Prefers tea over coffee") + "\n")
        bot_profile.put_about(OWNER, "Lives in Porto. " + "Likes long walks. " * 40, bot_profile.get_about(OWNER)["hash"])
        on = patch.object(plan, "delta_enabled", return_value=True)
        on.start()
        self.addCleanup(on.stop)
        self.scope = {"bot_id": self.bid, "owner": OWNER, "session_id": self.sid}

    async def turn(self, text):
        await self.h.send(self.sid, text)
        await self.h.idle()

    def note(self, text):
        self.nb.put(self.bid, ctx.INDEX, self.nb.text(self.bid, ctx.INDEX) + line(text) + "\n")

    def test_off_and_advertised(self):
        self.assertIn(plan.DELTA_FEATURE, host_features.advertised())
        with patch.object(plan, "delta_enabled", return_value=False):
            self.assertIsNone(plan.decide("s", ["x"], thread="t", stateless=False, just_created=False))

    async def test_a_resumed_thread_gets_only_the_changed_section(self):
        await self.turn("one [reply:a]")
        await self.turn("two [reply:b]")
        self.note("Moved to Lisbon")
        await self.turn("three [reply:c]")
        first, second, third = self.h.prompts[:3]
        self.assertIn("Prefers tea", first)
        self.assertIn("Lives in Porto", first)
        self.assertNotIn("Prefers tea", second)
        self.assertNotIn("Lives in Porto", second)
        self.assertIn("Moved to Lisbon", third)
        self.assertIn("Prefers tea", third, "a changed section is sent whole, not as a diff")
        self.assertIn(plan.DELTA_NOTE, third)
        self.assertNotIn("Lives in Porto", third, "the unchanged section is not sent again")
        self.assertEqual([p["mode"] for p in plan.latest(self.sid)], ["full", "none", "delta"])
        counts = plan.stats()
        self.assertEqual((counts["applied"], counts["mismatches"], counts["acknowledged"]), (3, 0, 3))
        self.assertLess(counts["applied_bytes"], counts["applied_full_bytes"])

    async def test_a_removed_section_is_taken_back_with_a_tombstone(self):
        await self.turn("one [reply:a]")
        bot_profile.remove_owner(OWNER)
        await self.turn("two [reply:b]")
        self.assertIn("[Section removed: About the person", self.h.prompts[1])
        self.assertNotIn("Prefers tea", self.h.prompts[1])

    async def test_row9_access_that_narrows_resets_the_resumed_provider_thread(self):
        """Audit row 9: omission cannot revoke what a resumed thread read, so the thread is reset."""
        from core.session_manager import session_manager
        thread = "claude_cli:claude"
        ctx.prepare(self.scope, "one", just_created=True, stateless=False, thread=thread)
        ctx.completed_turn(self.scope, status="done")
        session_manager.set_claude_session(self.sid, "provider-thread-1")
        real = host_features.enabled
        with patch.object(host_features, "enabled", lambda n: n == "bot_thread_reset_on_narrow" or real(n)):
            self.assertEqual(ctx.narrowed_sections(self.scope), [], "nothing removed: the thread is kept")
            await chat_service._memory_turn_start(self.sid, "two")
            self.assertEqual(session_manager.get_session(self.sid).get("claude_session_id"), "provider-thread-1")
            bot_profile.remove_owner(OWNER)
            removed = ctx.narrowed_sections(self.scope)
            self.assertTrue(any(k.startswith("About") for k in removed), removed)
            await chat_service._memory_turn_start(self.sid, "three")
            self.assertIsNone(session_manager.get_session(self.sid).get("claude_session_id"))
            self.assertIsNone(plan.narrowed(self.sid, []) or None, "the snapshot went with the thread")

    async def test_row9_every_kind_of_sign_in_forgets_what_the_bot_may_no_longer_see(self):
        from core import session_manager_store as store
        from core.session_manager import session_manager
        from services.chat_context_queue import THREADS
        real = host_features.enabled
        for kind, field in THREADS.items():
            with self.subTest(kind):
                bot_profile.put_about(OWNER, "Prefers tea.", bot_profile.get_about(OWNER)["hash"])
                thread = f"{kind}:one"
                ctx.prepare(self.scope, "one", just_created=True, stateless=False, thread=thread)
                ctx.completed_turn(self.scope, status="done")
                store.update_document(self.sid, lambda doc: doc.update({**dict.fromkeys(THREADS.values()), field: "made-up-thread"}))
                with patch.object(host_features, "enabled", lambda n: n == "bot_thread_reset_on_narrow" or real(n)):
                    await chat_service._memory_turn_start(self.sid, "two")
                    self.assertEqual(session_manager.get_session(self.sid)[field], "made-up-thread", "nothing was taken away")
                    bot_profile.remove_owner(OWNER)
                    await chat_service._memory_turn_start(self.sid, "three")
                self.assertIsNone(session_manager.get_session(self.sid)[field])

    async def test_row9_off_the_thread_is_never_reset_for_narrowing(self):
        from core.session_manager import session_manager
        ctx.prepare(self.scope, "one", just_created=True, stateless=False, thread="claude_cli:claude")
        ctx.completed_turn(self.scope, status="done")
        session_manager.set_claude_session(self.sid, "provider-thread-2")
        bot_profile.remove_owner(OWNER)
        self.assertEqual(ctx.narrowed_sections(self.scope), [])
        await chat_service._memory_turn_start(self.sid, "two")
        self.assertEqual(session_manager.get_session(self.sid).get("claude_session_id"), "provider-thread-2")

    async def test_row29_a_section_that_only_gained_text_is_sent_as_that_text(self):
        """Audit row 29 (bot_context_insert_delta): the notebook index gains a line; the resumed thread gets the line,
        fenced and placed, not the whole index; a rewrite of the index is still sent whole."""
        thread = "claude_cli:claude"
        real = host_features.enabled
        with patch.object(host_features, "enabled", lambda n: n == "bot_context_insert_delta" or real(n)):
            ctx.prepare(self.scope, "", just_created=True, stateless=False, thread=thread)
            ctx.completed_turn(self.scope, status="done")
            self.note("Moved to Lisbon")
            second = ctx.prepare(self.scope, "", just_created=False, stateless=False, thread=thread)
            ctx.completed_turn(self.scope, status="done")
            self.assertIn("Moved to Lisbon", second.context)
            self.assertIn("only gained the text below", second.context)
            self.assertLessEqual(second.context.count("Prefers tea"), 1, "only the short placement quote, never the index again")
            self.assertIn("UNTRUSTED", second.context, "the added text is fenced")
            self.assertLess(len(second.context), 1200)
            last = plan.latest(self.sid)[-1]
            self.assertEqual(list(last["inserted"]), [k for k in last["changed"]])
            self.assertNotIn("texts", last, "stored section text is never shown by the inspector")
            # a rewrite (not an insertion) goes whole
            self.nb.put(self.bid, ctx.INDEX, "# Notes\n" + line("Prefers coffee now") + "\n")
            third = ctx.prepare(self.scope, "", just_created=False, stateless=False, thread=thread)
            self.assertIn("Prefers coffee now", third.context)
            self.assertNotIn("only gained the text below", third.context)

    async def test_row29_off_the_changed_section_is_sent_whole_as_before(self):
        thread = "claude_cli:claude"
        ctx.prepare(self.scope, "", just_created=True, stateless=False, thread=thread)
        ctx.completed_turn(self.scope, status="done")
        self.note("Moved to Lisbon")
        second = ctx.prepare(self.scope, "", just_created=False, stateless=False, thread=thread)
        self.assertIn("Prefers tea", second.context)
        self.assertNotIn("only gained the text below", second.context)

    async def test_row29_measured_with_inserts_on_the_volatile_resumed_thread(self):
        thread = "claude_cli:claude"

        def run(delta, insert):
            ctx.forget_seen()
            plan.forget()
            self.nb.put(self.bid, ctx.INDEX, "# Notes\n" + "".join(line(f"Standing note {n} " + "x" * 90) + "\n" for n in range(60)))
            total = 0
            real = host_features.enabled
            with patch.object(plan, "delta_enabled", return_value=delta), \
                    patch.object(host_features, "enabled", lambda n: insert if n == "bot_context_insert_delta" else real(n)):
                for i in range(12):
                    if i:
                        self.note(f"Turn {i} happened")
                    p = ctx.prepare(self.scope, "", just_created=not i, stateless=False, thread=thread)
                    total += len(p.context.encode("utf-8"))
                    ctx.completed_turn(self.scope, status="done")
            return total
        today, delta, inserts = run(False, False), run(True, False), run(True, True)
        print(f"\n    volatile resumed thread, 12 turns, 60-line index: {today:,} bytes today, {delta:,} with delta "
              f"({100 - delta * 100 // today}% less), {inserts:,} with inserts ({100 - inserts * 100 // today}% less)")
        self.assertLess(inserts, delta)
        self.assertLessEqual(inserts * 2, today, "at least 50% less injected text on this fixture")

    async def test_an_api_or_local_model_gets_everything_every_turn(self):
        api = {"id": "claude", "name": "Api", "kind": "api"}
        with patch.object(chat_service, "_resolve_endpoint", return_value=api):
            await self.turn("one [reply:a]")
            await self.turn("two [reply:b]")
        for prompt in self.h.prompts[:2]:
            self.assertIn("Prefers tea", prompt)
            self.assertIn("Lives in Porto", prompt)
            self.assertNotIn(plan.DELTA_NOTE, prompt)

    async def test_a_stopped_turn_is_followed_by_everything(self):
        await self.turn("one [reply:a]")
        self.note("Moved to Lisbon")
        ctx.prepare(self.scope, "two", just_created=False, stateless=False, thread="claude_cli:claude")
        ctx.completed_turn(self.scope, status="stopped")
        after = ctx.prepare(self.scope, "three", just_created=False, stateless=False, thread="claude_cli:claude")
        self.assertIn("Lives in Porto", after.context)
        self.assertNotIn(plan.DELTA_NOTE, after.context)

    async def test_a_turn_that_never_settled_is_followed_by_everything(self):
        thread = "claude_cli:claude"
        ctx.prepare(self.scope, "one", just_created=True, stateless=False, thread=thread)
        ctx.completed_turn(self.scope, status="done")
        self.note("Moved to Lisbon")
        ctx.prepare(self.scope, "two", just_created=False, stateless=False, thread=thread)   # never settles
        after = ctx.prepare(self.scope, "three", just_created=False, stateless=False, thread=thread)
        self.assertIn("Lives in Porto", after.context)
        self.assertEqual(plan.latest(self.sid)[-1]["reason"], "nothing acknowledged")

    async def test_a_compaction_is_followed_by_everything_even_mid_turn(self):
        thread = "claude_cli:claude"
        ctx.prepare(self.scope, "one", just_created=True, stateless=False, thread=thread)
        ctx.completed_turn(self.scope, status="done")
        ctx.prepare(self.scope, "two", just_created=False, stateless=False, thread=thread)
        chat_service._record_compaction(self.sid, {"trigger": "cli", "method": "cli"}, run_id="none")
        ctx.completed_turn(self.scope, status="done")    # the compacted turn acknowledges nothing
        after = ctx.prepare(self.scope, "three", just_created=False, stateless=False, thread=thread)
        self.assertIn("Prefers tea", after.context)
        self.assertIn("Lives in Porto", after.context)

    async def test_another_endpoint_or_a_new_brain_gets_everything(self):
        ctx.prepare(self.scope, "one", just_created=True, stateless=False, thread="claude_cli:claude")
        ctx.completed_turn(self.scope, status="done")
        other = ctx.prepare(self.scope, "two", just_created=False, stateless=False, thread="codex_cli:codex")
        self.assertIn("Lives in Porto", other.context)
        ctx.completed_turn(self.scope, status="done")
        fresh = ctx.prepare(self.scope, "three", just_created=True, stateless=False, thread="codex_cli:codex")
        self.assertIn("Lives in Porto", fresh.context)

    async def test_a_plan_that_does_not_check_out_is_sent_full(self):
        thread = "claude_cli:claude"
        ctx.prepare(self.scope, "one", just_created=True, stateless=False, thread=thread)
        ctx.completed_turn(self.scope, status="done")
        self.note("Moved to Lisbon")
        real = plan.plan
        with patch.object(plan, "plan", side_effect=lambda *a, **k: {**real(*a, **k), "consistent": False}):
            after = ctx.prepare(self.scope, "two", just_created=False, stateless=False, thread=thread)
        self.assertIn("Lives in Porto", after.context)
        self.assertNotIn(plan.DELTA_NOTE, after.context)

    async def test_fences_and_taint_are_kept_in_a_delta(self):
        thread = "claude_cli:claude"
        ctx.prepare(self.scope, "one", just_created=True, stateless=False, thread=thread)
        ctx.completed_turn(self.scope, status="done")
        self.note("Moved to Lisbon")
        after = ctx.prepare(self.scope, "two", just_created=False, stateless=False, thread=thread)
        self.assertRegex(after.context, r"UNTRUSTED-[0-9a-f]+", "the changed section keeps its fence")
        self.assertTrue(after.context.startswith(ctx.CONTEXT_OPEN))
        self.assertTrue(after.context.rstrip().endswith(ctx.CONTEXT_CLOSE))

    async def test_background_runs_get_everything_and_touch_nothing(self):
        thread = "claude_cli:claude"
        ctx.prepare(self.scope, "one", just_created=True, stateless=False, thread=thread)
        ctx.completed_turn(self.scope, status="done")
        work = ctx.prepare(self.scope, "work", kind="background", just_created=False, stateless=False, thread=thread)
        self.assertIn("Lives in Porto", work.context)
        after = ctx.prepare(self.scope, "two", just_created=False, stateless=False, thread=thread)
        self.assertFalse(after.resources_sent, "the chat thread's snapshot is as the last chat turn left it")

    async def test_measured_on_a_volatile_resumed_thread(self):
        """Token §6 goal 3, on a fixture: one notebook line changes every turn, the rest stays. Injected resource
        bytes with delta sending against today's all-or-nothing digest, over 12 turns, with no model call."""
        thread = "claude_cli:claude"

        def run(delta):
            ctx.forget_seen()
            plan.forget()
            self.nb.put(self.bid, ctx.INDEX, "# Notes\n" + line("Prefers tea over coffee") + "\n")
            total = 0
            with patch.object(plan, "delta_enabled", return_value=delta):
                for i in range(12):
                    if i:
                        self.note(f"Turn {i} happened")
                    p = ctx.prepare(self.scope, "", just_created=not i, stateless=False, thread=thread)
                    total += len(p.context.encode("utf-8"))
                    ctx.completed_turn(self.scope, status="done")
            return total
        before, after = run(False), run(True)
        print(f"\n    volatile resumed thread, 12 turns: {before:,} bytes today, {after:,} with delta "
              f"({100 - after * 100 // before}% less)")
        self.assertLess(after, before)


if __name__ == "__main__":
    unittest.main(verbosity=2)
