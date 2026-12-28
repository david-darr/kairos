"""Combined check 02, the posting half ("No stale export"): Prepare post takes another format only when the render record
lists it under the project version the person approved, and an entry prepared earlier with another cut's file is held on every way out.

The number in a file's name counts the renders of its own format, not the cuts, so equal numbers prove nothing. Real
projects, routes and records; stand-in files and stand-in platforms, and nothing is sent.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_gate_02_post.py
"""
import asyncio
import os
import shutil
import subprocess
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import test_content_studio_publishing as pub  # noqa: E402  (its app, accounts and temp data)
from scripts.tab_test_support import mark_delivered  # noqa: E402
from core import accounts, ffmpeg_tools, video_delivery, video_store  # noqa: E402
from services.content_studio import handsoff, instagram_api, prepare, publishing, social_auth, tiktok_api, youtube_publish  # noqa: E402
from services.content_studio.store import StudioError  # noqa: E402

studio, P = pub.studio, pub.P
NOT_CAPPED = lambda: {"capped": False, "near_cap": False}  # noqa: E731


class Cuts(pub.Base):
    def setUp(self):
        super().setUp()
        self.p = self.video()

    def video(self):
        return video_store.create(title="Sky", look="sport", bpm=120, fps=30, aspects=["16:9", "9:16"], owner="david", chat_key_="c",
                                  beats=[{"id": "a", "kind": "title", "bars": 1, "text": "old words"}], music={"mood": "calm", "volume": .5})

    def edit(self, words="new words"):
        self.p["beats"][0]["text"] = words
        self.p = video_store.save(self.p["id"], self.p)

    def made(self, *names, record=True):
        folder = video_store._folder(self.p["id"]) / "renders"
        folder.mkdir(parents=True, exist_ok=True)
        for name in names:
            (folder / name).write_bytes(f"{name} of version {self.p['version']}".encode())
            mark_delivered(folder / name)
            if record:
                video_store.mark_rendered(self.p["id"], self.p["version"], name)
        return folder

    def post(self, channel, name="16-9-v2.mp4", title="Why the sky is blue"):
        return self.approved(channel, title=title, ref=f"/api/videos/{self.p['id']}/renders/{name}")

    def four_steps(self):
        """16:9 once and 9:16 twice; the words change; only 16:9 again. 16-9-v2 and 9-16-v2 show different cuts."""
        self.made("16-9-v1.mp4", "9-16-v1.mp4", "9-16-v2.mp4")
        self.edit()
        self.made("16-9-v2.mp4")

    def earlier(self, channel, at=None, title="Why the sky is blue"):
        """An entry prepared before this rule, when equal numbers were enough."""
        post = self.post(channel, title=title)
        with patch.object(prepare, "_same_cut", lambda *a: True):
            prep = prepare.prepare(studio, post["id"], "david", scheduled_at=at)
        self.assertEqual((prep["package"]["file"]["name"], prep["package"]["problems"]), ("9-16-v2.mp4", []))
        return post, prep


class Preparing(Cuts):
    def test_the_older_cut_is_never_taken_and_the_way_on_works(self):
        self.four_steps()
        post = self.post(self.tt)
        prep = self.d.post(f"{P}/posts/{post['id']}/prepare", json={}).json()
        problem = prep["package"]["problems"][0]
        self.assertIn("9-16-v2.mp4 shows another cut than 16-9-v2.mp4, the file you approved", problem)
        self.assertIn("Render the 9:16 version in Studio, then prepare the post again.", problem)
        self.assertEqual(prep["package"]["file"]["name"], "16-9-v2.mp4")
        with self.assertRaisesRegex(StudioError, "problem to fix"):
            prepare.fill_plan(studio, prep["id"])
        self.assertIn("Render the 9:16 version", publishing.dashboard(studio)["items"][0]["next"]["what"])
        # Rendered as it says: the new file has its own number, and pairs because it shows the approved version.
        self.made("9-16-v3.mp4")
        good = prepare.prepare(studio, post["id"], "david")
        self.assertEqual((good["package"]["file"]["name"], good["package"]["problems"]), ("9-16-v3.mp4", []))
        self.assertEqual(Path(prepare.fill_plan(studio, good["id"])["fields"][0]["path"]).name, "9-16-v3.mp4")
        # Rendered once more: the newest is taken, and an entry prepared with the one before still goes.
        self.made("9-16-v4.mp4")
        self.assertEqual(Path(prepare.fill_plan(studio, good["id"])["fields"][0]["path"]).name, "9-16-v3.mp4")
        self.assertEqual(prepare.prepare(studio, post["id"], "david")["package"]["file"]["name"], "9-16-v4.mp4")

    def test_a_video_changed_since_needs_both_formats_and_a_new_approval(self):
        self.four_steps()
        post = self.post(self.tt)
        self.edit("newer words")
        both = "Render both formats, 16:9 and 9:16, from one version in Studio, put the new file on the post and approve it again."
        self.assertIn("The video was changed since. " + both, prepare.prepare(studio, post["id"], "david")["package"]["problems"][0])
        # One format more, as Studio renders it now, is another version and does not pair.
        self.made("9-16-v3.mp4")
        again = prepare.prepare(studio, post["id"], "david")["package"]
        self.assertIn("9-16-v3.mp4 shows another cut than 16-9-v2.mp4", again["problems"][0])
        self.assertIn(both, again["problems"][0])
        self.made("16-9-v3.mp4")
        studio.reject(post["id"], "an older cut")
        studio.redraft(post["id"])
        studio.edit_post(post["id"], render_ref=f"/api/videos/{self.p['id']}/renders/16-9-v3.mp4", render_status="ok")
        studio._update("posts", post["id"], state="awaiting_approval")
        studio.approve(post["id"], "david")
        good = prepare.prepare(studio, post["id"], "david")["package"]
        self.assertEqual((good["file"]["name"], good["problems"]), ("9-16-v3.mp4", []))

    def test_a_format_rendered_twice_still_pairs_within_its_cut(self):
        folder = self.made("16-9-v1.mp4", "9-16-v1.mp4", "9-16-v2.mp4")
        first = prepare.prepare(studio, self.post(self.tt, "16-9-v1.mp4")["id"], "david")["package"]
        self.assertEqual((first["file"]["name"], first["problems"]), ("9-16-v2.mp4", []), "the newest of this cut")
        self.edit()
        self.made("16-9-v2.mp4")
        self.assertEqual(self.found("16-9-v2.mp4"), ["16-9-v2.mp4"], "the same number, another cut")
        # A number used again after its file was removed: nothing says which cut it shows now.
        os.remove(folder / "9-16-v1.mp4")
        self.made("9-16-v1.mp4")
        self.assertEqual(self.found("16-9-v1.mp4"), ["16-9-v1.mp4", "9-16-v2.mp4"])
        self.assertEqual(self.found("16-9-v2.mp4"), ["16-9-v2.mp4"])

    def found(self, approved):
        return [f["name"] for f in prepare.candidates(f"/api/videos/{self.p['id']}/renders/{approved}")[0]]

    def test_an_export_goes_with_the_very_mp4_it_was_made_from(self):
        folder = self.made("16-9-v1.mp4", "9-16-v1.mp4")
        self.made("16-9-v1.webm", "9-16-v1.mov", record=False)          # exports have no line of their own in the record
        every = ["16-9-v1.mp4", "16-9-v1.webm", "9-16-v1.mp4", "9-16-v1.mov"]
        self.assertEqual(self.found("16-9-v1.mp4"), every)
        # The MP4 was removed by hand and its number used again, here from the same version: the MOV is of the film before.
        os.remove(folder / "9-16-v1.mp4")
        self.assertEqual(self.found("16-9-v1.mp4"), every[:2], "its MP4 is gone: nothing shows what it was made from")
        self.made("9-16-v1.mp4")
        later = os.stat(folder / "9-16-v1.mov").st_mtime + 60
        os.utime(folder / "9-16-v1.mp4", (later, later))
        self.assertEqual(self.found("16-9-v1.mp4"), every[:3])
        os.utime(folder / "9-16-v1.mov", (later + 1, later + 1))        # exported again
        self.assertEqual(self.found("16-9-v1.mp4"), every)
        # The approved MP4's own export needs no record, and the same care.
        os.remove(folder / "rendered.json")
        self.assertEqual(self.found("16-9-v1.mp4"), every[:2])
        os.utime(folder / "16-9-v1.webm", (1, 1))
        self.assertEqual(self.found("16-9-v1.mp4"), every[:1])

    def test_without_a_record_nothing_is_guessed(self):
        folder = self.made("16-9-v2.mp4", "9-16-v2.mp4", record=False)
        post = self.post(self.tt)
        for record in (None, "not json", "[]", '{"versions": []}', '{"versions": {"1": ["9-16-v2.mp4"]}}', '{"versions": {"1": "9-16-v2.mp4 16-9-v2.mp4"}}'):
            if record is not None:
                (folder / "rendered.json").write_text(record, encoding="utf-8")
            package = prepare.prepare(studio, post["id"], "david")["package"]
            self.assertEqual(package["file"]["name"], "16-9-v2.mp4", record)
            self.assertIn("no record that 9-16-v2.mp4 shows the same cut as 16-9-v2.mp4", package["problems"][0], record)
            self.assertIn("Render both formats, 16:9 and 9:16, from one version in Studio", package["problems"][0], record)
        # The approved file itself needs no record: it is what the person looked at.
        own = prepare.prepare(studio, self.post(self.ig, "9-16-v2.mp4", "Its own format")["id"], "david")["package"]
        self.assertEqual((own["file"]["name"], own["problems"]), ("9-16-v2.mp4", []))


class PreparedEarlier(Cuts):
    HELD = "9-16-v2.mp4 shows another cut than 16-9-v2.mp4, the file you approved, so it is not posted. Render the 9:16 version"

    def test_the_upload_page_and_the_dashboard(self):
        self.four_steps()
        post, prep = self.earlier(self.tt)
        with self.assertRaisesRegex(StudioError, self.HELD):
            prepare.fill_plan(studio, prep["id"])
        item = lambda: next(i for i in self.d.get(f"{P}/publishing").json()["items"] if i["post_id"] == post["id"])
        self.assertEqual((item()["render_check"]["state"], item()["next"]["who"]), ("problems", "you"))
        self.assertRegex(item()["next"]["what"], self.HELD)
        self.assertRegex(self.d.post(f"{P}/posts/{post['id']}/check-render").json()["blocker"], self.HELD)
        # The page was already filled with it and waits for the person's press: the dashboard says not to.
        prepare.report_fill(studio, prep["id"], "done", ["file"], [])
        self.assertEqual(item()["state"], "waiting_for_you")
        self.assertRegex(item()["next"]["what"], self.HELD)
        # Already with the platform: the line about its link stays.
        studio.update_preparation(prep["id"], fill={"stage": "api_pending", "note": "TikTok is still processing it."})
        self.assertIn("still processing", item()["next"]["what"])

    def test_no_platform_route_sends_it(self):
        self.four_steps()
        never = AsyncMock(side_effect=AssertionError("nothing may be sent"))
        with patch.object(social_auth, "connected", lambda *a, **k: True), patch.object(tiktok_api, "_api", never), \
                patch.object(tiktok_api, "creator_info", never), patch.object(instagram_api, "_call", never), \
                patch.object(youtube_publish.google, "request", never):
            tt = self.earlier(self.tt)[0]["id"]
            with self.assertRaisesRegex(StudioError, self.HELD):
                asyncio.run(tiktok_api.post_form(studio, tt))
            with self.assertRaisesRegex(StudioError, self.HELD):
                asyncio.run(tiktok_api.publish(studio, tt, "david", privacy_level="SELF_ONLY", consent=True))
            with self.assertRaisesRegex(StudioError, self.HELD):
                asyncio.run(instagram_api.publish(studio, self.earlier(self.ig)[0]["id"], "david"))
            yt = self.earlier(self.yt)[0]
            ready = (yt, self.yt, "ident", "unused.mp4")
            with patch.object(youtube_publish, "_ready", lambda store, post_id: ready), self.assertRaisesRegex(StudioError, self.HELD):
                asyncio.run(youtube_publish.publish(studio, yt["id"], "david"))
            never.assert_not_called()
            # An upload YouTube already took is still recorded: that asks YouTube, and sends nothing.
            youtube_publish._set_pending(yt["id"], {"at": 1.0, "title": yt["title"], "channel_id": self.yt["id"]})
            with patch.object(youtube_publish, "_ready", lambda store, post_id: ready), \
                    patch.object(youtube_publish, "reconcile", AsyncMock(return_value=("published", "abc12345678"))):
                asyncio.run(youtube_publish.publish(studio, yt["id"], "david"))
        self.assertEqual(studio.get_post(yt["id"])["state"], "posted")
        never.assert_not_called()

    def test_a_scheduled_entry_is_held_when_its_time_comes_and_says_so_once(self):
        self.four_steps()
        now = time.time()
        post, _ = self.earlier(self.ig, at=now + 3600)
        sent, told = [], []

        async def publisher(store, post_id, by, guard=None):
            sent.append(post_id)
            return {}
        before = studio.settings()["hands_off"]
        studio.update_settings(hands_off=True)
        self.addCleanup(lambda: studio.update_settings(hands_off=before))
        tick = lambda: asyncio.run(handsoff.tick(studio, now=now + 7200, publishers={"instagram": publisher, "youtube": publisher}, spend=NOT_CAPPED,
                                                 deliver=lambda bot, title, body, urgent=False: told.append(body) or True))
        with patch("services.content_studio.team.producer_id", lambda store: "bot-producer"):
            tick()
            tick()
        self.assertEqual(sent, [])
        self.assertRegex(handsoff.gate(studio, post["id"], now + 7200, NOT_CAPPED), self.HELD)
        self.assertEqual(sum("is held. 9-16-v2.mp4 shows another cut" in body for body in told), 1, told)
        self.assertEqual(studio.get_post(post["id"])["state"], "approved")
        # Scheduling it again looks at the file again.
        self.assertIn("another cut", prepare.schedule(studio, post["id"], now + 9000)["package"]["problems"][0])

    def test_a_scheduled_entry_of_the_same_cut_still_goes(self):
        self.made("16-9-v1.mp4", "9-16-v1.mp4")
        now = time.time()
        post = self.post(self.ig, "16-9-v1.mp4")
        prepare.prepare(studio, post["id"], "david", scheduled_at=now + 3600)
        before = studio.settings()["hands_off"]
        studio.update_settings(hands_off=True)
        self.addCleanup(lambda: studio.update_settings(hands_off=before))
        self.assertIn("has not come yet", handsoff.gate(studio, post["id"], now, NOT_CAPPED))
        self.assertIsNone(handsoff.gate(studio, post["id"], now + 7200, NOT_CAPPED))


class Covers(Cuts):
    """The cover shows the approved cut. Small real films, one colour per cut (white after 1.5 s); a render's own
    thumbnail frame is the same colour, darker, so a test can tell it from a still taken from the film."""
    RED, BLUE = (220, 30, 30), (30, 30, 220)

    def setUp(self):
        super().setUp()
        real = patch.object(prepare, "probe", lambda path: {**pub.probe_short(path), "seconds": 4.0})      # these films' own length
        real.start()
        self.addCleanup(real.stop)

    def film(self, name, colour, thumb=True, record=True, seconds=4):
        """What a master render leaves: the film, its delivery report, the format's one thumbnail frame, the record."""
        folder = video_store._folder(self.p["id"]) / "renders"
        folder.mkdir(parents=True, exist_ok=True)
        size = "320x180" if name.startswith("16-9") else "180x320"
        codec = ["-c:v", "libx264", "-pix_fmt", "yuv420p"]
        subprocess.run([ffmpeg_tools.find(), "-v", "error", "-y", "-f", "lavfi", "-i", f"color=0x{'%02x%02x%02x' % colour}:s={size}:r=30:d=1.5",
                        "-f", "lavfi", "-i", f"color=white:s={size}:r=30:d={seconds - 1.5}", "-filter_complex", "[0][1]concat=n=2:v=1", *codec,
                        str(folder / name)], check=True, timeout=60, stdin=subprocess.DEVNULL)
        mark_delivered(folder / name)
        if thumb:
            from PIL import Image
            Image.new("RGB", (480, 270), tuple(c // 2 for c in colour)).save(folder / f"thumb-{name.split('-v')[0]}.png")
        if record:
            video_store.mark_rendered(self.p["id"], self.p["version"], name)
        return folder / name

    def shows(self, path):
        from PIL import Image
        with Image.open(path) as image:
            r, g, b = image.convert("RGB").getpixel((image.width // 2, image.height // 2))
        if min(r, g, b) > 150:
            return "white"
        return ("red" if r > b else "blue") + (" still" if max(r, b) > 160 else " thumb")

    def cover(self, package):
        name = package["cover"]["file"]
        return self.shows(Path(prepare._cover_dir()) / name) if name else None

    def long_post(self, name="16-9-v1.mp4"):
        return self.approved(self.yt, ref=f"/api/videos/{self.p['id']}/renders/{name}", long_form=True)

    def sent(self, prep):
        field = next((f for f in prepare.fill_plan(studio, prep["id"])["fields"] if f["key"] == "thumbnail"), None)
        return self.shows(field["path"]) if field else None

    def approved_then_changed(self):
        self.film("16-9-v1.mp4", self.RED)
        post = self.long_post()
        self.edit()
        return post

    def test_a_later_render_never_gives_its_picture_to_the_approved_cut(self):
        post = self.approved_then_changed()
        first = prepare.prepare(studio, post["id"], "david")
        self.assertEqual((self.cover(first["package"]), self.sent(first)), ("red thumb", "red thumb"), "the newest render's own frame, as before")
        self.film("16-9-v2.mp4", self.BLUE)
        prep = prepare.prepare(studio, post["id"], "david")
        self.assertEqual(prep["package"]["problems"], [])
        self.assertEqual((self.cover(prep["package"]), self.sent(prep)), ("red still", "red still"))
        self.assertIn("thumbnail", [c["key"] for c in prep["package"]["checklist"]])

    def test_an_entry_prepared_earlier_gets_the_right_picture_when_it_is_posted(self):
        from PIL import Image
        post = self.approved_then_changed()
        prep = prepare.prepare(studio, post["id"], "david")
        self.film("16-9-v2.mp4", self.BLUE)
        wrong = Path(prepare._cover_dir()) / prep["package"]["cover"]["file"]
        Image.new("RGB", (480, 270), (15, 15, 110)).save(wrong)          # what preparing used to leave here
        self.assertEqual(self.shows(wrong), "blue thumb")
        self.assertEqual(self.sent(prep), "red still")
        # No still can be taken: no picture goes out, the old one is gone, and the checklist says it in its usual words.
        Image.new("RGB", (480, 270), (15, 15, 110)).save(wrong)
        with patch.object(video_delivery, "frame_at", side_effect=LookupError("no frame")):
            self.assertIsNone(self.sent(prep))
        self.assertFalse(wrong.exists())
        package = studio.get_preparation(prep["id"])["package"]
        self.assertIsNone(package["cover"]["file"])
        self.assertNotIn("thumbnail", [c["key"] for c in package["checklist"]])
        self.assertIn("The render has no cover frame; pick one on the page.", next(c["text"] for c in package["checklist"] if c["key"] == "cover"))

    def test_every_way_the_thumbnail_frame_can_belong_to_another_render(self):
        post = self.approved_then_changed()
        cover = lambda: self.cover(prepare.prepare(studio, post["id"], "david")["package"])
        # A later render is under way: its thumbnail frame can be there while its film has no name yet.
        half = self.film("16-9-v2.partial.mp4", self.BLUE, record=False)
        self.assertEqual(cover(), "red still")
        os.remove(half)
        # The later render was deleted by hand; its thumbnail frame stayed.
        later = self.film("16-9-v2.mp4", self.BLUE)
        os.remove(later)
        self.assertEqual(cover(), "red still")
        # No record says which render came last.
        os.remove(later.parent / "rendered.json")
        self.assertEqual(cover(), "red still")
        # A render that kept no thumbnail frame leaves the one before it in place.
        self.film("16-9-v3.mp4", self.RED, thumb=False)
        os.utime(later.parent / "thumb-16-9.png", (1, 1))
        self.assertEqual(self.shows(prepare.make_cover(str(later.parent), "16-9-v3.mp4", "16:9", 4.0, post["id"])), "red still")
        # There is none at all.
        os.remove(later.parent / "thumb-16-9.png")
        self.assertEqual(cover(), "red still")

    def test_the_other_format_and_an_export_show_their_own_cut(self):
        self.film("16-9-v1.mp4", self.RED)
        vertical = self.film("9-16-v1.mp4", self.RED)
        post = self.post(self.tt, "16-9-v1.mp4")
        self.assertEqual(self.cover(prepare.prepare(studio, post["id"], "david")["package"]), "red thumb")
        self.edit()
        self.film("9-16-v2.mp4", self.BLUE)
        prep = prepare.prepare(studio, post["id"], "david")
        self.assertEqual((prep["package"]["file"]["name"], self.cover(prep["package"])), ("9-16-v1.mp4", "red still"))
        self.assertIsNone(self.sent(prep), "TikTok's cover is the person's own choice on the page")
        shutil.copyfile(vertical, vertical.with_suffix(".mov"))
        mark_delivered(vertical.with_suffix(".mov"))
        self.assertEqual(self.shows(prepare.make_cover(str(vertical.parent), "9-16-v1.mov", "9:16", 4.0, post["id"])), "red still")


class TwoAccounts(Cuts):
    def test_one_accounts_record_never_vouches_for_anothers_file(self):
        folder = self.made("16-9-v2.mp4", "9-16-v2.mp4", record=False)
        post = self.post(self.tt)
        with accounts.as_account(self.bea_id):          # the same video id in the other account, with a full record
            theirs = video_store._folder(self.p["id"]) / "renders"
            self.assertNotEqual(theirs.resolve(), folder.resolve())
            theirs.mkdir(parents=True, exist_ok=True)
            for name in ("16-9-v2.mp4", "9-16-v2.mp4"):
                (theirs / name).write_bytes(b"theirs")
                video_store.mark_rendered(self.p["id"], 1, name)
        prep = prepare.prepare(studio, post["id"], "david")
        self.assertIn("no record that 9-16-v2.mp4", prep["package"]["problems"][0])
        for path, body in (("prepare", {}), ("schedule", {"at": None}), ("check-render", {})):
            self.assertEqual(self.b.post(f"{P}/posts/{post['id']}/{path}", json=body).status_code, 404, path)
        self.assertEqual(self.b.get(f"{P}/publishing").json()["items"], [])


tearDownModule = pub.tearDownModule       # closes the log file in the shared temp folder


if __name__ == "__main__":
    unittest.main(verbosity=2)
