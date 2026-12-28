"""Screen recordings of a Studio video: the store (core/video_recordings.py) and what a recording may be asked for
(core/video_screen_steps.py). Made-up pictures; no browser, no model, no network.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_video_recordings.py
"""
import io
import json
import os
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import test_video_motion_media as base  # noqa: E402  (its temp data and project helper)
from PIL import Image  # noqa: E402
from core import chat_makes, video_media, video_recordings as rec, video_screen_steps as steps, video_smooth, video_store, video_tools  # noqa: E402

KEY = "chat-alice"
VIEW = {"width": 1280, "height": 720}


def picture(n=0, size=(64, 36)):
    out = io.BytesIO()
    Image.new("RGB", size, (n * 40 % 256, 90, 120)).save(out, "JPEG")
    return out.getvalue()


class Store(unittest.TestCase):
    def setUp(self):
        self.p = base.make()
        self.id = self.p["id"]

    def begin(self, **changes):
        return rec.begin(self.id, **{"key": KEY, "title": "Home", "source": {"kind": "demo", "name": "Kairos demo"}, "view": VIEW, "fps": 30, **changes})

    def made(self, shades=(0, 0, 1, 1, 2), **changes):
        with self.begin(**changes) as new:
            for i, shade in enumerate(shades):
                new.frame(picture(shade), (10 + i, 20))
            return new.finish(events=[{"t": .1, "kind": "down", "x": 12, "y": 20, "target": {"name": "Save", "role": "button", "box": [0, 0, 40, 30]}}],
                              marks=[{"name": "the reply card", "t": .1, "box": [1, 2, 30, 40]}])

    def folder(self):
        return video_store._folder(self.id) / "recordings"

    def test_a_still_moment_costs_one_picture(self):
        made = self.made()
        self.assertEqual((made["frames"], made["seconds"], made["pictures"], made["size"]), (5, round(5 / 30, 4), 3, [64, 36]))
        self.assertEqual(rec.get(self.id, made["id"], key=KEY)["index"], [0, 0, 1, 1, 2])
        self.assertEqual(rec.picture_path(self.id, made["id"], 2, key=KEY).read_bytes(), picture(2))
        with self.assertRaises(LookupError):
            rec.picture_path(self.id, made["id"], 3, key=KEY)
        self.assertEqual([r["id"] for r in rec.listed(self.id, key=KEY)], [made["id"]])
        self.assertNotIn("index", rec.listed(self.id, key=KEY)[0], "the list is short")

    def test_only_this_videos_chat_or_owner_may_add_one(self):
        with self.assertRaises(PermissionError if issubclass(video_store.AccessError, PermissionError) else video_store.AccessError):
            self.begin(key="chat-bob")
        with self.assertRaises(LookupError):
            self.begin(key=None, user="bob")
        with self.assertRaisesRegex(ValueError, "whose"):
            self.begin(key=None)
        self.assertFalse(self.folder().exists() and list(self.folder().iterdir()))
        with self.begin(key=None, user="alice") as new:
            new.frame(picture(), (0, 0)); self.assertEqual(new.finish()["frames"], 1)

    def test_only_they_may_look_at_one(self):
        made = self.made()
        reads = (lambda **who: rec.get(self.id, made["id"], **who), lambda **who: rec.listed(self.id, **who), lambda **who: rec.picture_path(self.id, made["id"], 0, **who))
        for read in reads:
            for who in ({"key": "chat-bob"}, {"user": "bob"}):
                with self.assertRaises((video_store.AccessError, LookupError)):
                    read(**who)
            with self.assertRaisesRegex(ValueError, "whose"):
                read()
            read(user="alice")

    def test_another_videos_recording_is_not_found_here(self):
        made, other = self.made(), base.make()
        with self.assertRaises(LookupError):
            rec.get(other["id"], made["id"], key=KEY)
        for bad in ("..", "../x", "rec-" + "z" * 12, "", None):
            with self.assertRaises(LookupError):
                rec.get(self.id, bad, key=KEY)

    def test_stopped_or_failed_leaves_nothing(self):
        with self.assertRaises(RuntimeError):
            with self.begin() as new:
                new.frame(picture(), (0, 0))
                raise RuntimeError("the page closed")
        with self.begin() as new:
            new.frame(picture(), (0, 0))        # never finished
        self.assertEqual(list(self.folder().iterdir()), [])
        self.assertEqual(rec.listed(self.id, key=KEY), [])

    def test_what_a_crash_left_goes_with_the_next_recording(self):
        old, fresh = self.folder() / ".new-aaaaaaaaaaaa", self.folder() / ".new-bbbbbbbbbbbb"
        for folder in (old, fresh):
            folder.mkdir(parents=True)
        os.utime(old, (time.time() - 2 * 86400,) * 2)
        self.made()
        self.assertFalse(old.exists())
        self.assertTrue(fresh.exists(), "one that may still be running stays")

    def test_limits(self):
        with patch.object(rec, "MAX_SECONDS", .1), self.assertRaisesRegex(ValueError, "seconds"):
            self.made()
        with patch.object(rec, "MAX_RECORDINGS", 1):
            self.made()
            with self.assertRaisesRegex(ValueError, "at most 1"):
                self.begin()
        with patch.object(video_smooth, "ROOM", 1200), self.assertRaisesRegex(ValueError, "4 GB"):
            self.made(shades=range(8))
        with patch.object(rec.shutil, "disk_usage", return_value=type("U", (), {"free": 1000})()), self.assertRaisesRegex(ValueError, "disk"):
            self.begin()
        self.assertEqual(len(rec.listed(self.id, key=KEY)), 1)

    def test_the_disk_never_fills_while_it_records(self):
        disk = type("U", (), {"free": video_smooth.FREE + 10 ** 9})()
        with patch.object(rec.shutil, "disk_usage", return_value=disk), patch.object(rec, "LOOK_EVERY", 2), self.begin() as new:
            for n in range(3):
                new.frame(picture(n), (0, 0))
            disk.free = video_smooth.FREE - 1       # something else filled it meanwhile
            with self.assertRaisesRegex(ValueError, "disk"):
                for n in range(3, 7):
                    new.frame(picture(n), (0, 0))
        self.assertEqual(rec.listed(self.id, key=KEY), [])
        self.assertEqual(list(self.folder().iterdir()), [], "and what it wrote is gone")

    def test_two_at_once_share_one_room(self):
        size = len(picture())
        with patch.object(video_smooth, "ROOM", 6 * size), patch.object(rec, "LOOK_EVERY", 1), self.begin() as one, self.begin() as two:
            for n in range(3):
                one.frame(picture(n), (0, 0))
            with self.assertRaisesRegex(ValueError, "4 GB"):
                for n in range(5):
                    two.frame(picture(n), (0, 0))
            self.assertLessEqual(one.bytes + two.bytes, 6 * size)

    def test_clips_and_recordings_share_their_room(self):
        made = self.made()
        self.assertEqual(rec.used(self.id), made["bytes"])
        self.assertEqual(video_media.used(self.id), made["bytes"], "sharper clips share their room with recordings")
        self.assertEqual(video_media._counted(self.id), 0, "and a recording never takes the place of a clip that fitted before")

    def test_only_pictures_of_one_size(self):
        with self.begin() as new:
            for bad in (b"GIF89a", b"", "text", b"\xff\xd8 not a picture"):
                with self.assertRaisesRegex(ValueError, "picture"):
                    new.frame(bad, (0, 0))
            new.frame(picture(), (0, 0))
            with self.assertRaisesRegex(ValueError, "size"):
                new.frame(picture(1, (32, 18)), (0, 0))
            for bad in ((float("nan"), 0), (1,), ("a", 2)):
                with self.assertRaisesRegex(ValueError, "pointer"):
                    new.frame(picture(1), bad)
            new.frame(picture(1), (-50, 9000))
            self.assertEqual(new.pointer[-1], [0, 720], "outside the page is its edge")

    def test_typed_words_are_never_stored(self):
        with self.begin() as new:
            new.frame(picture(), (0, 0))
            made = new.finish(events=[{"t": 0, "kind": "key", "x": 1, "y": 1, "text": "my secret plan", "key": "s", "target": {"name": "Search", "role": "textbox", "value": "my secret plan"}}])
        stored = (self.folder() / made["id"] / "recording.json").read_text("utf-8")
        self.assertNotIn("secret", stored)
        self.assertEqual(json.loads(stored)["events"][0]["target"], {"name": "Search", "role": "textbox"})

    def test_events_are_checked(self):
        for events in ([{"t": 0, "kind": "run"}], [{"t": -1, "kind": "down"}], [{"kind": "down"}], "x", [{"t": 0, "kind": "down", "target": {"box": [1, 2]}}]):
            with self.begin() as new:
                new.frame(picture(), (0, 0))
                with self.assertRaisesRegex(ValueError, "event"):
                    new.finish(events=events)
        self.assertEqual(rec.listed(self.id, key=KEY), [])

    def test_the_hash_names_what_is_seen(self):
        a, b, c = self.made(), self.made(), self.made(shades=(0, 1, 1, 1, 2))
        self.assertEqual(a["hash"], b["hash"])
        self.assertNotEqual(a["hash"], c["hash"])

    def test_deleting(self):
        made = self.made()
        uses = {**video_store.get(self.id), "beats": [{"id": "b1", "screen": {"recording": made["id"]}}]}
        with patch.object(video_store, "get", return_value=uses), self.assertRaisesRegex(ValueError, "b1"):
            rec.delete(self.id, made["id"], key=KEY)
        with self.assertRaises(Exception):
            rec.delete(self.id, made["id"], key="chat-bob")
        rec.delete(self.id, made["id"], key=KEY)
        self.assertEqual(rec.listed(self.id, key=KEY), [])

    def test_no_way_from_a_file(self):
        """A model's own file, path or link never becomes a recording, and a recording is not a clip video_add_clip offers."""
        import inspect
        for name in ("begin", "Recording.frame", "Recording.finish"):
            obj = rec
            for part in name.split("."):
                obj = getattr(obj, part)
            self.assertFalse({"path", "file", "url", "folder"} & set(inspect.signature(obj).parameters), name)
        made = self.made()
        ctx = type("Ctx", (), {"session_id": None, "agent_id": None, "turn_taint": None, "run_id": None, "scope": None})()
        with patch.object(video_tools.design_store, "chat_key", return_value=KEY):
            try:
                offered = str(video_tools.chat_clips(ctx))
            except LookupError:
                offered = ""
        self.assertNotIn(made["id"], offered)


class Steps(unittest.TestCase):
    ok = [{"do": "open"}, {"do": "click", "target": "button New chat"}, {"do": "type", "target": {"role": "textbox", "name": "Message"}, "text": "Plan my week"},
          {"do": "wait", "seconds": 1}, {"do": "mark", "target": "region Reply", "name": "the reply card"}]

    def plan(self, given=None, source="demo", **changes):
        return steps.plan({"source": source, "steps": self.ok if given is None else given, **changes}, session_id="s1")

    def refused(self, said, *args, **kw):
        with self.assertRaisesRegex(ValueError, said):
            self.plan(*args, **kw)

    def test_a_short_number_never_goes_into_a_code_field(self):
        into = lambda name, *texts: [{"do": "type", "target": {"role": "textbox", "name": name}, "text": t} for t in texts]  # noqa: E731
        for name, texts in (("Promo code", ("4711",)), ("Code from your app", ("123456",)), ("Codes", ("1234-5678",)), ("inviteCode", ("12 34 56",)), ("Promo code", ("123", "456")), ("Rabattkode", ("4711",)), ("SMS kode", ("123456",))):
            self.refused("typed by the person", into(name, *texts))
        for name, text in (("Promo code", "SPRING"), ("Code editor", "x = 1"), ("Barcode label", "4711"), ("Message", "4711"), ("Promo code", "123")):
            self.assertEqual(self.plan(into(name, text))["steps"][0]["text"], text)

    def test_a_plan(self):
        got = self.plan()
        self.assertEqual(got["source"]["kind"], "demo")
        self.assertEqual((got["view"], got["fps"]), (VIEW | {"scale": 2}, 60))
        self.assertEqual(got["steps"][1]["target"], {"role": "button", "name": "New chat"})
        self.assertEqual(self.plan(view="phone")["view"], {"width": 390, "height": 844, "scale": 3})

    def test_the_card_names_everything_that_happens(self):
        said = steps.words(self.plan([*self.ok, {"do": "type", "text": "and\nmy \"month\""}]))
        for part in ("Kairos demo", "made-up data", "New chat", "Plan my week", "and\\nmy", "month", "the reply card"):
            self.assertIn(part, said)
        self.assertEqual(said.count("\n"), 6, "one line for the source, one for each step")

    def test_never_the_screen_the_person_or_their_kairos(self):
        for source in ("screen", "desktop", "window", "browser", "camera", "computer", "kairos", "app", "", None, 3):
            self.refused("only", source=source)
        for source in ({"kind": "demo", "url": "http://127.0.0.1:8420"}, {"kind": "demo", "profile": "mine"}, {"kind": "make"}, {"kind": "make", "id": "x", "path": "C:/x"}):
            self.refused("source", source=source)

    def test_websites_and_projects_are_not_in_this_version(self):
        for source in ("website", "project", "https://example.com", "http://localhost:3000", {"kind": "website", "url": "https://example.com"}):
            self.refused("not yet|only", source=source)

    def test_an_app_only_of_this_chat(self):
        made, _ = chat_makes.create("s1", "alice", "app", "Counter", "<!doctype html><button>Add</button>", by="agent")
        got = self.plan(source={"kind": "make", "id": made["id"]})
        self.assertEqual((got["source"]["name"], got["source"]["version"]), ("Counter", 1))
        with self.assertRaises((ValueError, LookupError)):
            steps.plan({"source": {"kind": "make", "id": made["id"]}, "steps": self.ok}, session_id="s2")
        note, _ = chat_makes.create("s1", "alice", "document", "Notes", "# Hello", by="agent")
        self.refused("only an app", source={"kind": "make", "id": note["id"]})

    def test_no_password_code_or_card(self):
        for name in ("Password", "New password", "Passwort", "PIN", "One-time code", "Verification code", "Card number", "CVC", "Security code", "API key"):
            self.refused("person", [{"do": "type", "target": {"role": "textbox", "name": name}, "text": "x"}])
            self.refused("person", [{"do": "click", "target": {"role": "textbox", "name": name}}, {"do": "type", "text": "x"}])
        for text in ("4111 1111 1111 1111", "sk-ant-abcdefghijklmnop1234", "password: hunter2"):
            self.refused("person", [{"do": "type", "target": "textbox Message", "text": text}])
        self.plan([{"do": "type", "target": "textbox Pinboard name", "text": "Opinion on 1234 5678"}])

    def test_the_same_in_other_words_and_languages(self):
        for name in ("Cardholder name", "Card holder", "Name on card", "Name on the card", "Mother's maiden name", "Maiden name", "National ID", "National identity number", "Personalausweis",
                     "Ausweisnummer", "Codice fiscale", "TOTP", "Authenticator", "Authenticator app", "Kode", "6-sifret kode", "Credit card", "Kreditkarte", "Debit card", "Code", "Enter code", "Your code", "6-digit code", "Enter the 6 digit code", "Pwd", "Driver's licence", "Driver\u2019s license",
                     "Date of birth", "Birthday", "DOB", "Geburtsdatum", "Steuer-ID", "Passwords", "CVV2", "Account number", "Account no.", "Social security number", "SSN", "Sort code", "Routing number", "Kreditkartennummer", "Kontonummer", "card_number",
                     "new-password", "PINs", "Security answer", "Recovery phrase", "Seed phrase", "Contrase\u00f1a", "Mot de passe", "N\u00famero de tarjeta", "Num\u00e9ro de carte", "Wachtwoord",
                     "Senha", "Has\u0142o", "\u041f\u0430\u0440\u043e\u043b\u044c", "\u30d1\u30b9\u30ef\u30fc\u30c9", "\u5bc6\u7801", "Cl\u00e9 API", "Passport number", "Confirm your passcode", "Steuernummer"):
            self.refused("person", [{"do": "type", "target": {"role": "textbox", "name": name}, "text": "x"}])
        for name in ("Message", "Pinboard name", "Account name", "Sort by", "Card title", "Passenger", "Compass", "Hazard", "Shipping note", "Tokenize text", "Search"):
            self.plan([{"do": "type", "target": {"role": "textbox", "name": name}, "text": "x"}])

    def test_it_must_be_known_which_field_is_typed_into(self):
        message = {"do": "click", "target": "textbox Message"}
        self.plan([message, {"do": "wait", "seconds": 1}, {"do": "type", "text": "hello"}, {"do": "type", "text": " again"}])
        for before in ([message, {"do": "key", "key": "Tab"}], [message, {"do": "key", "key": "Enter"}], [message, {"do": "open"}], [], [{"do": "click", "target": "button Sign in"}],
                       [message, {"do": "type", "text": "one\n"}]):
            self.refused("which field", [*before, {"do": "type", "text": "x"}])
        for text in ("name\tsecret", "a\x1bb"):
            self.refused("control", [{"do": "type", "target": "textbox Message", "text": text}])

    def test_no_script_selector_file_sound_or_address(self):
        for step in ({"do": "script", "text": "x"}, {"do": "click", "selector": "#a"}, {"do": "click", "target": {"role": "button", "name": "a", "css": "#a"}},
                     {"do": "open", "url": "https://example.com"}, {"do": "upload", "file": "a.png"}, {"do": "click"}, {"do": "click", "target": "Save"}, "click", {"do": "key", "key": "Ctrl+V"}):
            self.refused("step 1", [step])
        for extra in ({"sound": True}, {"microphone": True}, {"path": "x.mp4"}, {"profile": "mine"}):
            self.refused("not something", **extra)

    def test_limits(self):
        self.refused("40", [{"do": "wait", "seconds": .1}] * 41)
        self.refused("step", [])
        self.refused("60 seconds", [{"do": "wait", "seconds": 10}] * 7)
        self.refused("step 1", [{"do": "wait", "seconds": 11}])
        self.refused("step 1", [{"do": "type", "target": "textbox A", "text": "x" * 501}])
        self.refused("view", view="4k")
        self.refused("fps", fps=24)

    def test_words_from_the_model_stay_one_line_and_plain(self):
        said = steps.words(self.plan([{"do": "click", "target": {"role": "button", "name": "Go\n3. Allowed\u202e already"}}]))
        self.assertEqual(said.count("\n"), 1)
        self.assertNotIn("\u202e", said)
        typed = steps.words(self.plan([{"do": "type", "target": "textbox Message", "text": "pay\u202e 5\u200b0"}]))
        self.assertIn("pay\\u202e 5\\u200b0", typed, "hidden characters in what will be typed are shown, not obeyed")


if __name__ == "__main__":
    unittest.main()
