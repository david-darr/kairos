"""Studio look through the tab contract, with made-up projects and jobs."""
import json
import unittest
from unittest.mock import patch

from test_tabs import REPO, settings, tab_api, tab_hooks, tabs
from core import video_render, video_store

settings.update_settings(enabled_tab_templates=["studio"])
tabs.discover()


class StudioLook(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.projects = [{"id": "other", "title": "Private film", "owner": "bea", "beats": []}]
        for change in (patch.object(video_store, "_list", return_value=self.projects),
                       patch.object(tab_api, "is_admin", return_value=False),
                       patch.object(video_render, "jobs_for", side_effect=lambda vid: [
                           {"status": "rendering" if vid in ("24", "other") else "ready"}])):
            change.start(); self.addCleanup(change.stop)

    def test_declared_read_only(self):
        manifest = json.loads((REPO / "tabs/studio/tab.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["hooks"], ["home_cards", "look"])

    async def test_empty_for_another_owner(self):
        self.assertEqual(await tab_hooks.look("nia", "studio", ""), {"total": 0, "videos": []})
        self.projects.clear()
        self.assertEqual(await tab_hooks.look("nia", "studio", "which videos do I have"), {"total": 0, "videos": []})

    async def test_list_and_named_render_beyond_limit(self):
        self.projects.extend({"id": str(i), "title": f"Clip {i}", "owner": "nia", "beats": [{}, {}]} for i in range(25))
        found = await tab_hooks.look("nia", "studio", "Which videos do I have?")
        self.assertEqual(found["total"], 25)
        self.assertEqual([v["id"] for v in found["videos"]], [str(i) for i in range(20)])
        self.assertFalse(found["videos"][0]["rendering"])
        self.assertNotIn("Private film", json.dumps(found))
        named = await tab_hooks.look("nia", "studio", "Is my Clip 24 video finished rendering?")
        self.assertEqual(named, {"total": 1, "videos": [{"id": "24", "title": "Clip 24", "beats": 2, "rendering": True}]})
        for query in ("clip 24", "Is clip 24 done yet?", "Is the Clip 24 film still rendering"):
            self.assertEqual(await tab_hooks.look("nia", "studio", query), named, query)
        self.assertEqual(await tab_hooks.look("nia", "studio", "private film"), {"total": 0, "videos": []})


if __name__ == "__main__":
    unittest.main()
