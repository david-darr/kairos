"""What look_in_app shows on each page. Made-up data, no model."""
import asyncio
import json
import unittest
from unittest.mock import patch

from test_app_reach import ReachCase
from scripts.test_data_support import TestDataDirectory

from core import tool_registry as registry
from core.session_manager import session_manager
from core.turn_taint import TurnTaint
from services import app_reach as reach

TITLE = 'Orchard "north"\nPicking day'
PRIVATE = {"key": "hidden-key", "api_key": "hidden-api-key", "token": "hidden-token",
           "access_token": "hidden-access", "password": "hidden-password"}

# Area, source, list in the answer, name on each row.
LISTS = (
    ("home", "core.tab_hooks.home_cards", "cards_from_tabs", "title"),
    ("inbox", "services.bot_attention.needs_you", "rows", "title"),
    ("projects", "core.projects.list_projects", "newest", "name"),
    ("videos", "core.video_store._list", "newest", "title"),
    ("designs", "core.design_store.list_designs", "newest", "title"),
    ("makes", "core.chat_makes.list_all", "newest", "title"),
    ("models", "core.model_endpoints.list_endpoints", None, "name"),
    ("connectors", "core.connector_use.overview", "apps", "product"),
    ("forge", "services.forge_projects.forge_projects.list", "newest", "project"),
)


class LookTests(ReachCase):
    def setUp(self):
        # Use the shared test folder helper for the inherited Windows fixture too.
        with patch("test_kip_full_access.tempfile") as folders:
            folders.TemporaryDirectory.side_effect = TestDataDirectory
            super().setUp()
        self.waiting = self.enterContext(patch("services.bot_attention.needs_you", return_value={"rows": []}))
        self.google = self.enterContext(patch("core.google_workspace.status",
                                              side_effect=lambda user=None: {"calendar_connected": user == self.mine["owner_user"]}))
        self.enterContext(patch("core.default_model.standing", return_value={"id": "row0"}))

    def look(self, area, query="", *, admin=True):
        args = {"area": area, "query": query}
        if admin:
            answer = self.call("look_in_app", args)
        else:
            self.taint = TurnTaint()
            ctx = registry.ToolContext(session_id=self.sid, agent_id=self.kip["id"], is_admin=False, turn_taint=self.taint)
            answer = asyncio.run(registry.call("look_in_app", args, ctx, registry.OPENAI))
        for secret in PRIVATE.values():
            self.assertNotIn(secret, answer)
        self.assertNotIn("made-up-key", answer)
        self.assertNotIn(self.theirs["id"], answer)
        self.assertNotIn("Budget secrets", answer)
        self.assertNotIn("Mallory's private words", answer)
        if self.taint.tainted:
            self.assertRegex(answer, r"(?s)\n<<<UNTRUSTED-(\w+)>>>\n.*\n<<<END-UNTRUSTED-\1>>>$")
            return answer.split("\n", 2)[2].rsplit("\n", 1)[0]
        return answer

    def rows(self, area, source, key, titles, *, other=False, admin=True):
        rows = []
        for i, title in enumerate(titles):
            row = dict(PRIVATE, id=f"row{i}", title=title, name=title, owner=self.mine["owner_user"])
            if area == "makes":
                row.update(type="diagram", created=1, updated=2, latest=1, versions=[])
            if area == "connectors":
                row.update(product=title, accounts=[dict(PRIVATE, name="Pear", status="ready")])
            rows.append(row)
        if other:
            rows.insert(0, dict(rows[0], id="private-row", title="Hidden plum", owner=self.theirs["owner_user"]))
        with patch(source, return_value={"rows": rows} if area == "inbox" else rows) as read:
            answer = self.look(area, admin=admin)
            if area in ("home", "inbox"):
                read.assert_called_once_with(self.mine["owner_user"])
        self.assertNotIn("Hidden plum", answer)
        self.assertNotIn("private-row", answer)
        if not titles and area not in ("home", "models", "connectors"):
            self.assertEqual(answer, "Nothing waits in the Inbox." if area == "inbox" else f"There are no {area} yet.")
            return
        self.assertEqual(self.taint.tainted, area not in ("models", "projects"))
        data = json.loads(answer.split("\n", 1)[0] if area == "models" else answer)
        shown = data[key] if key else (data["models"] if isinstance(data, dict) else data)
        if len(titles) <= 30:
            self.assertEqual(len(shown), len(titles))
        return data, shown

    def test_empty(self):
        self.assertEqual({area for area, *_ in LISTS} | {"chat", "chats", "usage"}, set(reach.AREAS))
        for area, source, key, _ in LISTS:
            with self.subTest(area=area):
                self.rows(area, source, key, [])
        self.assertEqual(self.look("chats", "absent"), "No chat of theirs fits those words.")
        self.assertIn("there is no chat", self.look("chat", "absent"))
        empty = session_manager.create_session("Bare trees", owner_user=self.mine["owner_user"])
        self.assertTrue(self.look("chat", empty["id"]).endswith("its newest messages:\n"))

    def test_one_entry(self):
        self.waiting.return_value = {"rows": [{"title": "Pear"}, {"title": "Plum"}]}
        for area, source, key, name in LISTS:
            with self.subTest(area=area):
                data, shown = self.rows(area, source, key, [TITLE])
                self.assertEqual([row[name] for row in shown], [TITLE])
                if key == "newest":
                    self.assertEqual(data["count"], 1)
                elif area == "home":
                    self.assertEqual(data["waits_for_the_person"], 2)
                    self.waiting.assert_called_once_with(self.mine["owner_user"])
                elif area == "inbox":
                    self.assertEqual(data["waiting"], 1)
                elif area == "models":
                    self.assertTrue(shown[0]["default"])
                elif area == "connectors":
                    self.assertEqual(shown[0]["accounts"], [{"name": "Pear", "status": "ready"}])
                    self.google.assert_any_call(self.mine["owner_user"])
                    self.assertIs(data["google_calendar"], True)

    def test_without_admin(self):
        for area, reason in (("connectors", "connectors are an admin's page"), ("forge", "Forge is an admin's page")):
            with self.subTest(area=area):
                self.assertIn("Not run: " + reason, self.look(area, admin=False))
        for area, source, key, name in LISTS:
            if area in ("videos", "designs", "makes"):
                with self.subTest(area=area):
                    data, shown = self.rows(area, source, key, [TITLE], other=True, admin=False)
                    self.assertEqual(data["count"], 1)
                    self.assertEqual([r[name] for r in shown], [TITLE])

    def test_chats_and_chat(self):
        sid = self.mine["id"]
        session_manager.rename_session(sid, TITLE)
        data = json.loads(self.look("chats"))
        self.assertEqual(data["count"], 1)
        self.assertEqual([(r["id"], r["title"]) for r in data["chats"]], [(sid, TITLE)])
        answer = self.look("chat", sid)
        self.assertIn(TITLE, answer)
        self.assertIn("The person: Plan the budget\nAnswer: Here is the plan", answer)
        for query in (self.theirs["id"], "Budget secrets"):
            self.assertIn("there is no chat", self.look("chat", query))
        self.assertEqual(self.look("chats", "private words"), "No chat of theirs fits those words.")

    def test_forge_sessions(self):
        for chat in (self.mine, self.theirs):
            session_manager.set_forge(chat["id"], {"mode": "build"})
        with patch("services.forge_projects.forge_projects.list", return_value=[]):
            data = json.loads(self.look("forge"))
        self.assertEqual(data, {"count": 1, "newest": [{"session": "Budget plan", "id": self.mine["id"]}]})

    def test_usage(self):
        with patch("core.quota_usage.get_usage_overlay_async", return_value={"providers": []}) as overlay, \
                patch("core.token_usage.get_usage_summary", return_value={}) as tokens:
            self.assertEqual(json.loads(self.look("usage")), {"plans": [], "tokens": {}})
            overlay.return_value = {"providers": [dict(PRIVATE, provider="pear", account=dict(PRIVATE, name=name),
                                                       windows=[{"used_percent": 42}]) for name in (TITLE, "Plum")]}
            tokens.return_value = {"pear": {"total_tokens": 123}}
            data = json.loads(self.look("usage"))
            self.assertEqual(data["tokens"], tokens.return_value)
            self.assertEqual([(p["account_name"], p["percent"]) for p in data["plans"]], [(TITLE, 42), ("Plum", 42)])

    def test_a_list_that_is_cut_says_how_many_there_are(self):
        titles = [f"Tree {i}" for i in range(34)]
        most = {"inbox": 15, "models": 34, "connectors": 34}      # the last two are never cut
        for area, source, key, name in LISTS:
            with self.subTest(area=area):
                data, shown = self.rows(area, source, key, titles)
                self.assertEqual([r[name] for r in shown], titles[:most.get(area, 30)])
                if len(shown) < len(titles):
                    self.assertEqual(data["waiting" if area == "inbox" else "count"], len(titles))
        with self.subTest(area="usage"):
            providers = [{"provider": "pear", "account": {"name": title}, "windows": [{"used_percent": 42}]} for title in titles]
            with patch("core.quota_usage.get_usage_overlay_async", return_value={"providers": providers}), \
                    patch("core.token_usage.get_usage_summary", return_value={}):
                data = json.loads(self.look("usage"))
            self.assertEqual([p["account_name"] for p in data["plans"]], titles)
        with self.subTest(area="chats"):
            for title in titles:
                session_manager.create_session(title, owner_user=self.mine["owner_user"])
            data = json.loads(self.look("chats", "Tree"))
            self.assertEqual((data["count"], len(data["chats"])), (len(titles), 20))


if __name__ == "__main__":
    unittest.main()
