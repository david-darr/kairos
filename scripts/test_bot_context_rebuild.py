"""2.4.0, Token §2: a bot chat's resources on an API or local model, rebuilt from the request itself
(services/bot_context_rebuild.py, host feature bot_context_rebuild).

Kairos holds the message list such a model is sent. These tests drive the real bot_turn_context.prepare over a list
kept the way core/external_brain.py keeps it, and one real ExternalBrain through chat_service with a captured
provider call. No model is called.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bot_context_rebuild.py
"""
import copy
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-bot-context-rebuild-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from bots_chat_harness import OWNER, Harness  # noqa: E402
from core import host_features, runs  # noqa: E402
from core.external_brain import ExternalBrain  # noqa: E402
from core.providers import openai_compatible  # noqa: E402
from services import bot_context_plan as plan, bot_context_rebuild as rebuild, bot_turn_context as ctx, chat_service  # noqa: E402

THREAD = "api:fake"
INDEX = "Your notebook index (what you have kept about the person and your work):\n"
ABOUT = "About the person (their own words, then what bots have learned):\n"
RECENT = "Your recent statements in other threads, newest first:\n"
LOGINS = "Saved logins available to you:\n- example.test"


def plain(text):
    return re.sub(r"UNTRUSTED-[0-9a-f]+", "UNTRUSTED-x", text)


def fixture(turn):
    """The pack's fixture: 12,000 characters that stay and 1,000 that change every turn, fenced like the real ones."""
    return [INDEX + ctx._wrap("your own notebook", "n" * 8000),
            ABOUT + ctx._wrap("about the person", "p" * 4000),
            RECENT + ctx._wrap("your recent work", "r" * 990 + f" turn {turn:04d}")]


class Chat:
    """A message list kept as ExternalBrain keeps it, and the turns that fill it through the real prepare."""

    def __init__(self, test, sid, scope):
        self.test, self.sid, self.scope = test, sid, scope
        self.messages = [{"role": "system", "content": "You are Scout."}]
        self.sections = []
        self.recall = ""
        self.memory = False

    def prepare(self, text, *, on=True, request="list", **extra):
        build = (list(self.sections), {}, [], self.memory)
        found = {"text": self.recall, "found": [{"ref": "m1"}] if self.recall else []}
        with patch.object(ctx, "build_resources", return_value=build), \
             patch.object(ctx, "_recall_for_turn", return_value=found), \
             patch.object(rebuild, "enabled", return_value=on):
            return ctx.prepare(self.scope, text, kind="chat", just_created=False, stateless=True, thread=THREAD,
                               request=self.messages if request == "list" else request, **extra)

    def turn(self, text, *, on=True, reply="ok", pictures=False):
        prepared = self.prepare(text, on=on)
        sent = ctx.apply(prepared, text)
        content = [{"type": "text", "text": sent}, {"type": "image_url", "image_url": {"url": "data:,"}}] if pictures else sent
        self.messages.append({"role": "user", "content": content})
        if reply is not None:
            self.messages.append({"role": "assistant", "content": reply})
        return prepared

    def request_text(self):
        return "\n".join(rebuild._text(m) or str(m.get("content")) for m in self.messages)


class Base(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        # Each saver on its own here; test_beta_defaults.py runs them together, as a new Kairos has them.
        self.enterContext(patch.dict(host_features.FEATURES, {n: False for n in ("bot_context_shadow", "bot_context_delta", "bot_context_insert_delta", "bot_context_rebuild", "bot_thread_reset_on_narrow")}))
        self.h = Harness(self)
        ctx.forget_seen()
        plan.forget()
        plan.reset_counts()
        rebuild.forget()
        self.bot = self.h.bot("Scout")
        self.sid = self.h.thread(self.bot)
        self.scope = {"bot_id": self.bot["id"], "owner": OWNER, "session_id": self.sid}
        self.chat = Chat(self, self.sid, self.scope)


class RebuildTests(Base):
    def test_off_and_advertised(self):
        self.assertIn(rebuild.FEATURE, host_features.advertised())
        self.enterContext(patch.dict(host_features.FEATURES, {rebuild.FEATURE: False}))
        self.assertIsNone(rebuild.decide("s", ["x"], [], thread=THREAD))

    def test_off_sends_everything_in_front_of_every_message_as_before(self):
        self.chat.sections = fixture(0)
        with_list = [self.chat.turn(f"message {i}", on=False) for i in range(3)]
        for prepared in with_list:
            self.assertTrue(prepared.resources_sent)
            for section in self.chat.sections:
                self.assertIn(plain(section), plain(prepared.context))
        no_list = self.chat.prepare("message 3", on=False, request=None)
        self.assertEqual(plain(no_list.context), plain(with_list[-1].context), "the list itself changes nothing")
        self.assertEqual(rebuild.held(self.sid, self.chat.messages), {}, "nothing is remembered while it is off")

    def test_the_request_holds_the_full_build_after_every_revision(self):
        """The pack's acceptance fixture: 12,000 static characters plus 1,000 volatile, a revision every turn."""
        sent = full = 0
        for i in range(20):
            self.chat.sections = fixture(i)
            prepared = self.chat.turn(f"message {i}")
            current = plan.keyed(self.chat.sections)
            self.assertEqual(rebuild.held(self.sid, self.chat.messages), {k: r for k, (r, _) in current.items()},
                             f"turn {i}: what the request holds is the full build")
            # The same, read from the request's text and nothing else: the last copy of each section is today's.
            request = plain(self.chat.request_text())
            for key, (_, text) in current.items():
                last = request.rfind(key + ":")
                self.assertTrue(request.startswith(plain(text), last), f"turn {i}: the newest {key} is the current one")
            self.assertEqual(request.count("n" * 8000), 1, "the part that stays is in the request once")
            sent += len(prepared.context)
            full += len(ctx.CONTEXT_OPEN) + len(ctx.CONTEXT_CLOSE) + 4 + sum(len(s) + 2 for s in self.chat.sections)
        modes = [p["mode"] for p in plan.latest(self.sid)]
        self.assertEqual(modes, ["delta"] * 5, "the inspector's last five plans")
        self.assertLess(sent * 4, full, "under a quarter of today's injected characters on this fixture")
        print(f"\n    volatile API or local chat, 20 turns: {full:,} characters today, {sent:,} rebuilt "
              f"({100 - sent * 100 // full}% less)")

    def test_nothing_is_sent_when_the_request_holds_it_all(self):
        self.chat.sections = fixture(0)
        first = self.chat.turn("one")
        second = self.chat.turn("two")
        self.assertTrue(first.resources_sent)
        self.assertEqual((second.context, second.resources_sent), ("", False))
        self.assertEqual(self.chat.messages[-2]["content"], "two")

    def test_a_changed_section_goes_whole_with_its_fence_and_the_rest_stays_out(self):
        self.chat.sections = fixture(0)
        self.chat.turn("one")
        self.chat.sections = fixture(1)
        second = self.chat.turn("two")
        self.assertIn(plan.DELTA_NOTE, second.context)
        self.assertIn("turn 0001", second.context)
        self.assertRegex(second.context, r"<<<UNTRUSTED-[0-9a-f]+>>>", "the changed section keeps its fence")
        self.assertNotIn("n" * 100, second.context)
        self.assertTrue(second.context.startswith(ctx.CONTEXT_OPEN) and second.context.endswith(ctx.CONTEXT_CLOSE))

    def test_a_turn_stays_tainted_while_the_request_carries_outside_text(self):
        self.chat.sections = fixture(0)
        build = (list(self.chat.sections), {}, ["skill: imported"], False)
        with patch.object(ctx, "build_resources", return_value=build), patch.object(rebuild, "enabled", return_value=True):
            first = ctx.prepare(self.scope, "one", just_created=False, stateless=True, thread=THREAD, request=self.chat.messages)
            self.chat.messages.append({"role": "user", "content": ctx.apply(first, "one")})
            second = ctx.prepare(self.scope, "two", just_created=False, stateless=True, thread=THREAD, request=self.chat.messages)
        self.assertEqual(first.taint, "skill: imported")
        self.assertEqual(second.context, "", "nothing is sent again")
        self.assertEqual((second.taint, second.taint_sources), ("skill: imported", ["skill: imported"]),
                         "the request still carries the imported text, so the turn is marked as before")

    def test_a_removed_section_is_cut_out_and_the_request_equals_the_full_one(self):
        """After a removal the rebuilt request is the one a fresh connection would send: each earlier message as it
        was saved, and the current message behind the full build."""
        self.chat.sections = fixture(0) + [LOGINS]
        self.chat.turn("one")
        self.chat.sections = fixture(1) + [LOGINS]
        self.chat.turn("two")
        self.chat.sections = fixture(2)            # the saved login is gone
        third = self.chat.turn("three")
        self.assertNotIn("Section removed", third.context, "no tombstone: the text itself is taken out")
        self.assertNotIn("example.test", self.chat.request_text())
        fresh = Chat(self, self.sid, self.scope)
        fresh.messages += [{"role": "user", "content": "one"}, {"role": "assistant", "content": "ok"},
                           {"role": "user", "content": "two"}, {"role": "assistant", "content": "ok"}]
        fresh.sections = fixture(2)
        fresh.turn("three", on=False)              # today's build on a list a reconnect seeded
        self.assertEqual(plain(str(self.chat.messages)), plain(str(fresh.messages)))
        self.assertEqual(plan.latest(self.sid)[-1]["reason"], "a section was removed")
        self.chat.sections = fixture(2)
        self.assertFalse(self.chat.turn("four").resources_sent, "and the full build it carried is held again")

    def test_a_scrub_leaves_recalled_passages_with_their_message(self):
        self.chat.sections, self.chat.memory = fixture(0) + [LOGINS], True
        self.chat.recall = ctx._wrap("recalled from your own history", "the marmalade recipe from Seville")
        first = self.chat.turn("what was that recipe")
        self.assertIn("Seville", first.context)
        self.chat.recall, self.chat.sections = "", fixture(0)
        self.chat.turn("two")
        earlier = self.chat.messages[1]["content"]
        self.assertIn("Seville", earlier)
        self.assertTrue(earlier.endswith(ctx.CONTEXT_CLOSE + "\n\nwhat was that recipe"))
        self.assertTrue(earlier.startswith(ctx.CONTEXT_OPEN + "\n\nPassages from your earlier conversations"))
        self.assertNotIn("n" * 100, earlier)
        self.assertNotIn("example.test", earlier)

    def test_a_reconnect_or_a_compaction_is_followed_by_everything(self):
        self.chat.sections = fixture(0)
        self.chat.turn("one")
        self.chat.messages[:] = [{"role": "system", "content": "You are Scout."}, {"role": "user", "content": "one"},
                                 {"role": "assistant", "content": "ok"}]     # the list as _seed rebuilds it
        second = self.chat.turn("two")
        for section in self.chat.sections:
            self.assertIn(plain(section), plain(second.context))
        self.assertEqual(plan.latest(self.sid)[-1]["reason"], "the request holds no resources")

    def test_a_message_that_was_rewritten_no_longer_counts(self):
        self.chat.sections = fixture(0)
        self.chat.turn("one")
        self.chat.sections = fixture(1)
        self.chat.turn("two")
        self.chat.messages[1]["content"] = "[summarised]"       # the full copy is gone, the later delta is not
        third = self.chat.turn("three")
        self.assertIn("n" * 8000, third.context)
        self.assertIn("p" * 4000, third.context)
        self.assertNotIn("turn 0001", third.context, "the section still in the request is not sent again")
        self.assertEqual(rebuild.held(self.sid, self.chat.messages),
                         {k: r for k, (r, _) in plan.keyed(self.chat.sections).items()})

    def test_a_turn_whose_message_never_reached_the_list_proves_nothing(self):
        self.chat.sections = fixture(0)
        self.chat.prepare("one")                                # prepared, never sent
        second = self.chat.turn("two")
        self.assertTrue(second.resources_sent)
        self.assertIn("n" * 8000, second.context)

    def test_a_stopped_turn_still_counts_when_its_message_is_in_the_list(self):
        self.chat.sections = fixture(0)
        self.chat.turn("one", reply=None)                       # stopped before a reply
        self.assertFalse(self.chat.turn("two").resources_sent)

    def test_a_message_with_pictures_counts_and_is_scrubbed(self):
        self.chat.sections = fixture(0) + [LOGINS]
        self.chat.turn("look", pictures=True)
        self.assertFalse(self.chat.turn("two").resources_sent)
        self.chat.sections = fixture(0)
        self.chat.turn("three")
        self.assertEqual(self.chat.messages[1]["content"][0], {"type": "text", "text": "look"})
        self.assertEqual(len(self.chat.messages[1]["content"]), 2, "the picture stays")

    def test_text_typed_by_the_person_is_never_taken_for_resources(self):
        self.chat.sections = fixture(0)
        first = self.chat.prepare("one")
        self.chat.messages.append({"role": "user", "content": "x " + first.context + "\n\none"})   # not at the start
        self.chat.messages.append({"role": "assistant", "content": first.context + "\n\none"})    # not the person's
        self.assertEqual(rebuild.held(self.sid, self.chat.messages), {})
        self.assertTrue(self.chat.turn("two").resources_sent)

    def test_a_plan_that_does_not_check_out_is_sent_full(self):
        self.chat.sections = fixture(0)
        self.chat.turn("one")
        self.chat.sections = fixture(1)
        real = plan.plan
        with patch.object(plan, "plan", side_effect=lambda *a, **k: {**real(*a, **k), "consistent": a[1] is None}):
            second = self.chat.turn("two")
        self.assertIn("n" * 8000, second.context)
        self.assertNotIn(plan.DELTA_NOTE, second.context)
        self.assertEqual(self.chat.messages[1]["content"], "one", "and the older copy is cut, not left beside it")

    def test_a_failure_in_the_rebuild_sends_everything(self):
        self.chat.sections = fixture(0)
        self.chat.turn("one")
        with patch.object(rebuild, "held", side_effect=RuntimeError("boom")):
            second = self.chat.turn("two")
        self.assertIn("n" * 8000, second.context)

    def test_another_conversation_and_a_background_run_are_left_alone(self):
        self.chat.sections = fixture(0)
        self.chat.turn("one")
        other = Chat(self, self.h.thread(self.bot, "Other"), {**self.scope})
        other.scope["session_id"] = other.sid
        other.sections = fixture(0)
        other.messages = self.chat.messages                     # even over the very same list
        self.assertTrue(other.prepare("one").resources_sent, "another conversation proves nothing from this one's sends")
        build = (list(self.chat.sections), {}, [], False)
        with patch.object(ctx, "build_resources", return_value=build), patch.object(rebuild, "enabled", return_value=True):
            work = ctx.prepare(self.scope, "work", kind="background", stateless=True, thread=THREAD,
                               request=self.chat.messages)
        self.assertIn("n" * 8000, work.context)
        self.assertEqual(self.chat.messages[1]["content"][:len(ctx.CONTEXT_OPEN)], ctx.CONTEXT_OPEN)

    def test_revoking_forgets_what_was_sent(self):
        self.chat.sections = fixture(0)
        self.chat.turn("one")
        ctx.invalidate_bot(self.bot["id"])
        ctx.take_reset(self.sid)
        self.assertEqual(rebuild.held(self.sid, self.chat.messages), {})

    def test_a_stateful_thread_is_never_decided_here(self):
        self.chat.sections = fixture(0)
        build = (list(self.chat.sections), {}, [], False)
        with patch.object(ctx, "build_resources", return_value=build), patch.object(rebuild, "enabled", return_value=True), \
             patch.object(rebuild, "decide", side_effect=AssertionError("not for a provider thread")):
            ctx.prepare(self.scope, "one", just_created=True, stateless=False, thread="claude_cli:claude",
                        request=self.chat.messages)
            ctx.prepare(self.scope, "two", just_created=False, stateless=True, thread=THREAD, request=None)


class RealBrainTests(Base):
    """One real ExternalBrain through chat_service; the provider call is captured, never made."""

    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.requests = []
        test = self

        async def fake_events(base_url, model, api_key, messages, **kwargs):
            test.requests.append(copy.deepcopy(messages))
            yield runs.text("fine")
            yield runs.result(True)

        api = {"id": "fake", "name": "Api", "kind": "api", "model": "m"}
        self.brain = ExternalBrain("http://fake", "m", None, session_id=self.sid, agent_id=self.bot["id"])
        for patcher in (patch.object(openai_compatible, "turn_events", fake_events),
                        patch.object(chat_service, "_resolve_endpoint", return_value=api),
                        patch.object(chat_service, "_get_brain", AsyncMock(return_value=(self.brain, False)))):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.sections = fixture(0)
        build = patch.object(ctx, "build_resources", side_effect=lambda *a, **k: (list(self.sections), {}, [], False))
        build.start()
        self.addCleanup(build.stop)

    async def say(self, text):
        await self.h.send(self.sid, text)
        await self.h.idle()
        return self.requests[-1]

    def users(self, request):
        return [m["content"] for m in request if m["role"] == "user"]

    async def test_off_every_message_carries_the_bundle_and_they_pile_up(self):
        await self.say("one")
        await self.say("two")
        third = await self.say("three")
        self.assertEqual(len(self.requests), 3, "one provider call a turn")
        self.assertEqual(str(third).count("n" * 8000), 3, "today: a copy in front of every message")

    async def test_on_the_request_carries_each_section_once_and_only_changes_follow(self):
        with patch.object(rebuild, "enabled", return_value=True):
            await self.say("one")
            second = await self.say("two")
            self.sections = fixture(2)
            third = await self.say("three")
        self.assertEqual(self.users(second)[1], "two")
        self.assertEqual(str(third).count("n" * 8000), 1)
        self.assertIn("turn 0002", self.users(third)[2])
        self.assertNotIn("p" * 100, self.users(third)[2])
        self.assertEqual(third[:len(second)], second, "earlier messages are sent as they were: the cached prefix holds")
        self.assertEqual(rebuild.held(self.sid, self.brain._messages),
                         {k: r for k, (r, _) in plan.keyed(self.sections).items()})

    async def test_on_a_removal_leaves_the_request_a_fresh_connection_would_send(self):
        self.sections = fixture(0) + [LOGINS]
        with patch.object(rebuild, "enabled", return_value=True):
            await self.say("one")
            self.sections = fixture(0)
            second = await self.say("two")
        self.assertNotIn("example.test", str(second))
        self.assertEqual(self.users(second)[0], "one")
        seeded = ExternalBrain._seed(self.h.session(self.sid)["messages"][:2], "fake")
        self.assertEqual([m for m in second if m["role"] != "system"][:2], seeded,
                         "the earlier turn is exactly what a reconnect replays")
        self.assertTrue(self.users(second)[1].endswith(ctx.CONTEXT_CLOSE + "\n\ntwo"))
        for section in self.sections:
            self.assertIn(plain(section), plain(self.users(second)[1]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
