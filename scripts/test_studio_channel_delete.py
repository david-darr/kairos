"""Studio > Content: deleting a channel, and posts a week (host features studio_channel_delete and studio_posts_per_week).
Through the store, the hands-off gate and the real routes with a one-time code, on a throwaway data folder.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_studio_channel_delete.py
"""
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_content_trash as base  # noqa: E402  (its throwaway data folder, app and accounts)

from core import content_trash as trash, settings  # noqa: E402
from services.content_studio import handsoff, social_auth, studio, youtube  # noqa: E402
from services.content_studio.store import StudioError  # noqa: E402

DAY = 86400.0
NOW = time.time()


class Case(unittest.TestCase):
    flags = {"studio_channel_delete": True, "studio_posts_per_week": True}

    def setUp(self):
        settings.update_settings(host_features=dict(self.flags))
        self.addCleanup(settings.update_settings, host_features={k: False for k in self.flags})
        name = base.unique("chan").replace(" ", "")
        self.niche = studio.create_niche(name)
        self.addCleanup(lambda: studio.get_niche(self.niche["id"])["status"] == "live" and studio.retire_niche(self.niche["id"], "test over"))
        self.ch = studio.create_channel(self.niche["id"], "youtube", f"@{name}")
        self.cid, self.key = self.ch["id"], str(self.ch["id"])

    def posted(self, title="Out", days_ago=1.0, **more):
        post = studio.create_post(self.cid, title, now=NOW - days_ago * DAY, **more)
        studio._update("posts", post["id"], state="posted", posted_at=NOW - days_ago * DAY, posted_url=f"https://example.com/{post['id']}")
        return studio.get_post(post["id"])


class Delete(Case):
    def test_it_goes_with_its_posts_and_comes_back_with_them(self):
        post = self.posted()
        gone = trash.delete("channel", self.key, "local", "desktop", now=NOW)
        self.assertEqual((gone["kind"], gone["id"], gone["days_left"]), ("channel", self.key, 30))
        self.assertNotIn(self.cid, [c["id"] for c in studio.list_channels()])
        self.assertNotIn(post["id"], [p["id"] for p in studio.list_posts()])
        for call in (lambda: studio.get_channel(self.cid), lambda: studio.get_post(post["id"]), lambda: studio.create_post(self.cid, "New"),
                     lambda: studio.edit_channel(self.cid, notes="x"), lambda: studio.archive_channel(self.cid)):
            with self.assertRaises(StudioError) as refused:
                call()
            self.assertEqual(refused.exception.status, 404)
        self.assertEqual([i["name"] for i in trash.list_trash(NOW, ("channel",)) if i["id"] == self.key], [f"{self.ch['handle']} on Youtube"])
        back = trash.restore("channel", self.key, "local", "desktop", now=NOW)
        self.assertEqual(back["message"], f"Restored the channel {self.ch['handle']} on Youtube.")
        self.assertEqual((studio.get_channel(self.cid)["status"], studio.get_post(post["id"])["state"]), ("live", "posted"))

    def test_a_post_on_its_way_holds_it_and_says_which(self):
        post = studio.create_post(self.cid, "Nearly there")
        for state in ("drafted", "awaiting_approval", "approved"):
            studio._update("posts", post["id"], state=state)
            with self.assertRaises(trash.InUse) as held:
                trash.delete("channel", self.key, "local", "desktop")
            self.assertIn('the post "Nearly there"', str(held.exception))
            self.assertIn("Post or reject those first.", str(held.exception))
            self.assertEqual(studio.get_channel(self.cid)["status"], "live")
        studio._update("posts", post["id"], state="rejected")
        trash.delete("channel", self.key, "local", "desktop")

    def test_an_archived_one_returns_archived_and_a_taken_handle_or_retired_niche_archives_it(self):
        studio.archive_channel(self.cid, "resting")
        trash.delete("channel", self.key, "local", "desktop")
        trash.restore("channel", self.key, "local", "desktop")
        self.assertEqual((studio.get_channel(self.cid)["status"], studio.get_channel(self.cid)["archive_reason"]), ("archived", "resting"))
        studio.restore_channel(self.cid)
        trash.delete("channel", self.key, "local", "desktop")
        again = studio.create_channel(self.niche["id"], "youtube", self.ch["handle"])
        self.assertNotEqual(again["id"], self.cid)
        self.assertIn("It is archived, because that channel was added again meanwhile.", trash.restore("channel", self.key, "local", "desktop")["message"])
        trash.delete("channel", str(again["id"]), "local", "desktop")
        studio.retire_niche(self.niche["id"], "done")
        self.assertIn("because its niche is retired", trash.restore("channel", str(again["id"]), "local", "desktop")["message"])

    def test_after_30_days_it_is_gone_and_its_number_and_sign_ins_are_never_handed_on(self):
        post = self.posted()
        studio._insert("snapshots", post_id=post["id"], taken_at=NOW, views=1, avg_view_duration_s=1.0, video_length_s=2.0, likes=0, comments=0,
                       shares=0, follows_gained=0)
        with social_auth._lock:
            data = social_auth._load()
            data["connections"][self.key] = {"platform": "tiktok", "access_token": "sealed"}
            social_auth._save(data)
        youtube._save({"channels": {self.key: {"google_account": "g1"}}}, "posting")
        trash.delete("channel", self.key, "local", "desktop", now=NOW)
        self.assertNotIn(self.key, [i["id"] for i in trash.purge_expired(NOW + 29.9 * DAY)])
        self.assertTrue(social_auth._load()["connections"].get(self.key), "kept while it can be restored")
        self.assertIn(self.key, [i["id"] for i in trash.purge_expired(NOW + 30 * DAY)])
        self.assertIsNone(social_auth._load()["connections"].get(self.key))
        self.assertEqual(youtube._load("posting")["channels"], {})
        self.assertEqual([studio._rows(f"SELECT * FROM {t} WHERE {c} = ?", (v,)) for t, c, v in
                          (("posts", "channel_id", self.cid), ("snapshots", "post_id", post["id"]))], [[], []])
        self.assertGreater(studio.create_channel(self.niche["id"], "tiktok", self.ch["handle"])["id"], self.cid)
        with self.assertRaises(LookupError):
            trash.restore("channel", self.key, "local", "desktop")

    def test_an_open_proposal_about_it_is_closed(self):
        row = studio.add_decision("retire", "channel", self.cid, self.ch["handle"], "proposed", "executor")
        trash.delete("channel", self.key, "local", "desktop")
        self.assertEqual(studio.get_decision(row["id"])["status"], "rejected")

    def test_a_deleted_channel_does_not_hold_a_style_and_returns_without_it(self):
        studio._update("channels", self.cid, style_pack="aaaaaaaaaaaa")
        trash.delete("channel", self.key, "local", "desktop")
        self.assertEqual(studio.style_pack_uses("aaaaaaaaaaaa")["channels"], [])
        self.assertIn("Its style was deleted", trash.restore("channel", self.key, "local", "desktop")["message"])
        self.assertIsNone(studio.get_channel(self.cid)["style_pack"])

    def test_only_the_app_deletes_and_wrong_ids_find_nothing(self):
        with self.assertRaises(PermissionError):
            trash.delete("channel", self.key, "local", "chat")
        for bad in ("0", "-1", "abc", "999999999"):
            with self.assertRaises(LookupError):
                trash.delete("channel", bad, "local", "desktop")

    def test_it_is_off_until_switched_on(self):
        settings.update_settings(host_features={"studio_channel_delete": False})
        with self.assertRaises(ValueError):
            trash.delete("channel", self.key, "local", "desktop")
        self.assertEqual(studio.get_channel(self.cid)["status"], "live")


class ThroughTheApp(base.Accounts):
    """The page asks for a code, the desktop shell reads it and acts; the other account never sees the channel."""

    def test_ask_refuse_delete_list_and_restore(self):
        settings.update_settings(host_features={"studio_channel_delete": True})
        self.addCleanup(settings.update_settings, host_features={"studio_channel_delete": False})
        name = base.unique("route").replace(" ", "")
        niche = studio.create_niche(name)
        self.addCleanup(studio.retire_niche, niche["id"], "test over")
        key = str(studio.create_channel(niche["id"], "youtube", f"@{name}")["id"])
        post = studio.create_post(int(key), "On its way")
        held = self.ask("delete", "channel", key).json()
        self.assertEqual((held["uses"][0]["label"], held.get("nonce")), ('the post "On its way" (drafted)', None))
        studio._update("posts", post["id"], state="rejected")
        nonce = self.ask("delete", "channel", key).json()["nonce"]
        self.assertEqual(self.clients["bea"].post("/api/content-trash/ask", json={"action": "delete", "kind": "channel", "id": "987654"}).status_code, 404)
        self.assertEqual(self.shell("act", nonce, headers={}).status_code, 404, "only the desktop shell acts; to anyone else the route is not there")
        self.assertEqual(self.shell("describe", nonce).json()["name"], f"@{name} on Youtube")
        self.assertEqual(self.shell("act", nonce).status_code, 200)
        listed = lambda who: [i["id"] for i in self.clients[who].get("/api/content-trash").json()["items"] if i["kind"] == "channel"]
        self.assertEqual((key in listed("david"), listed("bea")), (True, []))
        self.assertNotIn(int(key), [c["id"] for c in self.clients["david"].get("/api/content-studio/channels").json()["channels"]])
        self.assertEqual(self.shell("act", self.ask("restore", "channel", key).json()["nonce"]).status_code, 200)
        self.assertEqual(studio.get_channel(int(key))["status"], "live")
        settings.update_settings(host_features={"studio_channel_delete": False})
        self.assertEqual(self.ask("delete", "channel", key).status_code, 422)


class PostsAWeek(Case):
    def test_the_team_plans_within_it_and_long_videos_are_apart(self):
        self.assertIsNone(studio.post_cap(self.ch))
        self.assertEqual(studio.edit_channel(self.cid, posts_per_week=2)["posts_per_week"], 2)
        for n in (1, 2):
            studio.create_post(self.cid, f"Post {n}", now=NOW)
        with self.assertRaises(StudioError) as full:
            studio.create_post(self.cid, "Post 3", now=NOW)
        self.assertIn("takes 2 posts a week and 2 are already planned", full.exception.detail)
        studio.create_post(self.cid, "A long one", long_form=True, now=NOW)
        self.assertEqual(studio.posts_this_week(self.cid, NOW), 2)
        studio.create_post(self.cid, "Next week", now=NOW + 8 * DAY)
        for bad in (-1, 22, True, 1.5):
            with self.assertRaises(StudioError):
                studio.edit_channel(self.cid, posts_per_week=bad)

    def gate(self, week, ages):
        studio.edit_channel(self.cid, posts_per_week=week)
        for age in ages:
            studio._update("posts", self.posted(days_ago=age)["id"], created_at=NOW - 30 * DAY)
        post = studio.create_post(self.cid, "Ready", now=NOW - 20 * DAY)
        studio._update("posts", post["id"], state="approved")
        with patch.object(handsoff, "spend_problem", lambda spend: None):
            return handsoff.gate(studio, post["id"], NOW, require_hands_off=False)

    def test_hands_off_posting_stops_at_the_weeks_number(self):
        self.assertIn("takes 2 posts a week, and that many already went out", self.gate(2, (2, 3)))

    def test_an_older_week_does_not_count(self):
        self.assertIsNone(self.gate(2, (3, 9)))

    def test_two_a_day_need_more_than_one_slot_a_day(self):
        self.assertIsNone(self.gate(14, (0.2,)), "14 a week: a second one today")
        self.assertIn("already posted its 2 for today", self.gate(14, (0.3,)))

    def test_off_nothing_changes(self):
        studio.edit_channel(self.cid, posts_per_week=0)
        settings.update_settings(host_features={"studio_posts_per_week": False})
        studio.create_post(self.cid, "As before", now=NOW)
        with self.assertRaises(StudioError):
            studio.edit_channel(self.cid, posts_per_week=3)


if __name__ == "__main__":
    unittest.main()
