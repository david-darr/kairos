"""Gmail filters and the delivery check (2.4.0 field runs, field report item 44; host feature gmail_filters_tool).

- Off: the tools answer "Unknown tool." and are not listed.
- A filter's match and action are checked: no forward, no trash or spam, only existing labels, one line of text.
- Creating or deleting always asks the person (force_prompt); a denial changes nothing.
- An account without the filter permission is told which Library switch to turn on and nothing is called.
- The delivery check lists where a sender's mail went, by header lists only, and says the verdict.

Fakes only (no Google call). Run: python scripts/test_field_runs_email_filters.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-filters-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import email_filters, google_workspace as google, permissions, settings, tool_registry  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()

ACCOUNT = {"id": "g1", "email": "me@x.test", "granted_scopes": [google.GMAIL_SETTINGS_SCOPE, google.GMAIL_MODIFY_SCOPE]}


class Filters(unittest.TestCase):
    def setUp(self):
        settings.update_settings(host_features={"gmail_filters_tool": True})
        self.calls = []

        async def request(api, method, path, **kwargs):
            self.calls.append((method, path, kwargs.get("body")))
            if path == "/users/me/labels":
                return {"labels": [{"id": "Label_1", "name": "Bills", "type": "user"}]}
            if path == "/users/me/settings/filters" and method == "GET":
                return {"filter": [{"id": "f1", "criteria": {"from": "a@b.test"}, "action": {"addLabelIds": ["Label_1"], "forward": "x@y.test"}}]}
            return {"id": "f2"}
        self.account = dict(ACCOUNT)
        self.patches = [patch.object(google, "request", request), patch.object(google, "resolve_account", lambda user, account=None: "g1"),
                        patch.object(google, "_state", lambda: {"accounts": {"g1": self.account}}),
                        patch.object(google, "can_write_email", lambda record: True),
                        patch.object(tool_registry, "_tab_task_owner", lambda ctx: "ana")]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        settings.update_settings(host_features={})

    def ctx(self):
        return tool_registry.ToolContext(session_id="s1", is_admin=True)

    def call(self, name, args):
        return asyncio.run(tool_registry.call(name, args, self.ctx(), tool_registry.OPENAI))

    def test_off(self):
        settings.update_settings(host_features={})
        self.assertEqual(self.call("list_email_filters", {}), "Unknown tool.")
        self.assertEqual(self.call("manage_email_filter", {"action": "create", "from": "a@b.test", "star": True}), "Unknown tool.")
        self.assertEqual(self.calls, [])

    def test_a_filter_is_checked(self):
        for bad in ({"forward": "x@y.test", "from": "a@b.test", "star": True}, {"from": "a@b.test"}, {"star": True},
                    {"from": "a@b.test\nbcc: x", "star": True}, {"from": "a@b.test", "add_labels": ["TRASH"]},
                    {"from": "a@b.test", "add_labels": ["SPAM"]}, {"from": "a@b.test", "trash": True}):
            with self.assertRaises(email_filters.Refused, msg=bad):
                email_filters.check_filter(bad)
        plan = email_filters.check_filter({"from": "a@b.test", "add_labels": ["Bills"], "skip_inbox": True})
        self.assertIn("skip the inbox", email_filters.describe(plan))

    def test_create_always_asks_and_denial_changes_nothing(self):
        args = {"action": "create", "from": "a@b.test", "add_labels": ["Bills"], "mark_read": True}
        with patch.object(permissions, "decide", new=AsyncMock(return_value=permissions.Decision("deny", "Declined"))) as ask:
            self.assertEqual(self.call("manage_email_filter", args), "Not done: Declined")
        self.assertTrue(ask.await_args.kwargs["force_prompt"])
        self.assertIn("Mail matching from a@b.test", ask.await_args.kwargs["description"])
        self.assertEqual(self.calls, [])
        with patch.object(permissions, "decide", new=AsyncMock(return_value=permissions.Decision("allow"))):
            self.assertIn("created", self.call("manage_email_filter", args))
        method, path, body = self.calls[-1]
        self.assertEqual((method, path), ("POST", "/users/me/settings/filters"))
        self.assertEqual(body["action"], {"addLabelIds": ["Label_1"], "removeLabelIds": ["UNREAD"]})
        self.assertNotIn("forward", str(body))
        self.assertIn("manage_email_filter", permissions.EXPLICIT_REVIEW_TOOLS)

    def test_an_unknown_label_is_refused(self):
        with patch.object(permissions, "decide", new=AsyncMock(return_value=permissions.Decision("allow"))):
            self.assertIn("No label called", self.call("manage_email_filter", {"action": "create", "from": "a@b.test", "add_labels": ["Nope"]}))
        self.assertFalse([c for c in self.calls if c[0] == "POST"])

    def test_delete_and_list(self):
        with patch.object(permissions, "decide", new=AsyncMock(return_value=permissions.Decision("allow"))):
            self.assertIn("deleted", self.call("manage_email_filter", {"action": "delete", "filter_id": "f1"}))
            self.assertIn("Not done", self.call("manage_email_filter", {"action": "delete", "filter_id": "../x"}))
        self.assertEqual(self.calls[-1][:2], ("DELETE", "/users/me/settings/filters/f1"))
        listed = self.call("list_email_filters", {})
        self.assertIn('"forwards": true', listed)

    def test_an_account_without_the_permission(self):
        library = (Path(__file__).resolve().parents[1] / "static/js/googleWorkspace.js").read_text(encoding="utf-8")
        for name in (email_filters.SWITCH, email_filters.WRITE_SWITCH):
            self.assertIn(f"['{name}'", library, "the refusal names a switch Library really has")
        self.account["granted_scopes"] = [google.GMAIL_MODIFY_SCOPE]
        with patch.object(permissions, "decide", new=AsyncMock(return_value=permissions.Decision("allow"))):
            self.assertIn(email_filters.SWITCH, self.call("manage_email_filter", {"action": "delete", "filter_id": "f1"}))
        listed = self.call("list_email_filters", {})
        self.assertIn(email_filters.SWITCH, listed)
        self.assertNotIn(email_filters.WRITE_SWITCH, listed, "only the switch that is off is named")
        # Granted, then switched off in Library: off is off.
        self.account.update(granted_scopes=list(ACCOUNT["granted_scopes"]), email_filter_off=True)
        self.assertIn(email_filters.SWITCH, self.call("list_email_filters", {}))
        self.account.pop("email_filter_off")
        with patch.object(google, "can_write_email", lambda record: False):
            self.assertIn(email_filters.WRITE_SWITCH, self.call("list_email_filters", {}))
        self.assertEqual(self.calls, [])

    def test_the_delivery_check(self):
        seen = []

        async def fake_list(account, **kwargs):
            seen.append(kwargs["query"])
            return [{"id": "m1", "subject": "Hi", "date": "d"}] if kwargs["query"].endswith(" in:spam") else []
        with patch.object(google, "gmail_list", fake_list):
            out = self.call("email_delivery_check", {"sender": "news.example.test", "days": 3})
        self.assertIn("arrived but is in Spam", out)
        self.assertTrue(all(q.startswith("from:news.example.test newer_than:3d") for q in seen))
        self.assertIn("untrusted", out.lower())
        self.assertIn("not_done", self.call("email_delivery_check", {"sender": "bad sender; drop"}))


if __name__ == "__main__":
    unittest.main()
