"""A bot at Full still asks before a send once its turn read outside content, and its daily send allowance counts at
Full too (host feature full_tainted_sends, field report 2026-12-18 item 1). Reaching the owner is unchanged.

Drives core/permissions.py decide() with real bots and sessions; only the AI and the person's window are stand-ins.
Run: python scripts/test_full_tainted_sends.py
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bots_approvals_harness import (ApprovalCase, bot_policy, make_bot, make_thread, patch)  # noqa: E402

from core import host_features  # noqa: E402
from feature_isolation import without  # noqa: E402

without("send_daily_limits", "text_quiet_hours")


def flag(on):
    real = host_features.enabled
    return patch.object(host_features, "enabled", lambda name: on if name == "full_tainted_sends" else real(name))


class FullTaintedSends(ApprovalCase):
    """This rule on its own. full_autonomy, on by default, has its own table for the same sends and leaves them in the Inbox
    (test_full_autonomy_gate.py); the last test here holds that neither rule lets one through."""
    def setUp(self):
        super().setUp()
        self.enterContext(patch.dict(host_features.FEATURES, {"full_autonomy": False}))

    async def decide_full(self, tool, tainted, args=None, **kw):
        bot = kw.pop("bot", None) or make_bot("Full sender")
        sid = make_thread(bot)
        self.assertEqual(bot_policy.effective_policy(bot, sid).mode, "full")
        return await self.decide(bot, sid, tool, args or {"to": "+15550100", "body": "Practice moved"},
                                 bot_context={"tainted": tainted}, timeout=1)

    async def test_off_full_sends_after_outside_content_as_before(self):
        with flag(False):
            self.assertEqual((await self.decide_full("send_text", True)).behavior, "allow")

    async def test_on_a_send_after_outside_content_asks_even_at_full(self):
        with flag(True):
            asked = await self.decide_full("send_text", True)
            self.assertEqual(asked.behavior, "deny")          # it asked, and nobody was there to answer
            self.assertIn("cannot ask", asked.reason)
            self.assertEqual((await self.decide_full("send_text", False)).behavior, "allow", "a clean turn goes ahead")

    async def test_on_an_unnamed_action_after_outside_content_asks_too(self):
        with flag(True):
            op = bot_policy.classify("mcp__messages__text_message", {})
            self.assertEqual(op.kind, bot_policy.OPAQUE)
            self.assertEqual((await self.decide_full("mcp__messages__text_message", True)).behavior, "deny")

    async def test_on_reaching_the_owner_still_goes_ahead(self):
        with flag(True):
            self.assertEqual((await self.decide_full("message_me", True, {"text": "Done"})).behavior, "allow")

    async def test_on_the_daily_allowance_counts_at_full(self):
        bot = make_bot("Full counted", outbound={"daily_cap": 2})
        with flag(True):
            outcomes = [(await self.decide_full("send_text", False, {"to": f"+1555010{i}", "body": "Hi"}, bot=bot,
                                                )).behavior for i in range(3)]
        self.assertEqual(outcomes[:2], ["allow", "allow"])
        self.assertEqual(outcomes[2], "deny", "past the allowance it asks, even at Full")

    async def test_with_full_autonomy_the_same_send_waits_whether_this_is_on_or_off(self):
        with patch.dict(host_features.FEATURES, {"full_autonomy": True}):
            for on in (False, True):
                with flag(on):
                    held = await self.decide_full("send_text", True)
                    self.assertTrue(held.behavior == "deny" and held.parked, held.reason)
                    self.assertEqual((await self.decide_full("send_text", False)).behavior, "allow", "a clean turn goes ahead")


if __name__ == "__main__":
    unittest.main()
