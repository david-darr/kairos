"""Delivery checks (S1) and workprint then master (S2), on small real files FFmpeg makes here. No Electron, no network.

Needs FFmpeg and FFprobe on the machine (Kairos never installs them); the suite skips without them.
"""
import asyncio
import base64
import io
import json
import os
import subprocess
import sys
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
fixture = TestDataDirectory(prefix="video-delivery-test-")
os.environ["JARVIS_DATA_DIR"] = fixture.name
from PIL import Image, ImageDraw
from fastapi import FastAPI
from fastapi.testclient import TestClient
from core import (design_render_bridge as bridge, ffmpeg_tools, tab_api, tool_registry, video_audio, video_checks, video_delivery, video_export, video_render,
                  video_store, video_tools)
from core.middleware import require_user
from routes import video_routes

FFMPEG = ffmpeg_tools.find()
READY = bool(FFMPEG and ffmpeg_tools.ffprobe())
WORK = Path(fixture.name) / "clips"


def clip(name, seconds=4.0, fps=30, audio=None, loud=True, size="320x180", extra=()):
    """A small real MP4: a moving test picture and a tone, encoded as a render is. audio=None is the same length as the picture."""
    WORK.mkdir(parents=True, exist_ok=True)
    out = WORK / name
    sound = seconds if audio is None else audio
    argv = [FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", f"testsrc2=size={size}:rate={fps}:duration={seconds}"]
    if sound:
        argv += ["-f", "lavfi", "-i", f"sine=frequency=440:sample_rate=48000:duration={sound}"]
    argv += ffmpeg_tools.VIDEO_ARGS
    if sound:
        argv += (ffmpeg_tools.AUDIO_ARGS if loud else ["-c:a", "aac", "-b:a", "192k", "-af", "volume=-30dB", "-ar", "48000"])
    argv += [*extra, "-movflags", "+faststart", str(out)]
    subprocess.run(argv, check=True, capture_output=True)
    return out


def by_id(report):
    return {c["id"]: c for c in report["checks"]}


def jpeg(size=(960, 540)):
    im = Image.new("RGB", size, "#172536")
    ImageDraw.Draw(im).rectangle((size[0] // 4, size[1] // 4, size[0] * 3 // 4, size[1] * 3 // 4), fill="white")
    out = io.BytesIO()
    im.save(out, "JPEG")
    return out.getvalue()


def make(**changes):
    p = {"title": "A short story", "look": "sport", "bpm": 120, "fps": 30, "aspects": ["16:9"],
         "beats": [{"id": "hook", "kind": "title", "bars": .5, "text": "Start here"},
                   {"id": "end", "kind": "end", "bars": .5, "text": "Try it now"}],
         "music": {"mood": "energetic", "volume": .7}, **changes}
    return video_store.create(**p, owner="alice", chat_key_="chat-alice")


@unittest.skipUnless(READY, "FFmpeg and FFprobe are needed for the delivery checks")
class DeliveryChecks(unittest.TestCase):
    def test_a_good_file_passes_every_check_and_writes_its_report(self):
        good = clip("good.mp4", 4.0)
        joins = [{"frame": 30, "before": "a", "after": "b"}, {"frame": 90, "before": "b", "after": "c"}]
        report = video_delivery.deliver(good, seconds=4.0, frames=120, fps=30, joins=joins)
        self.assertTrue(report["ok"], report["failures"])
        self.assertEqual(report["status"], "delivered")
        self.assertEqual([c["id"] for c in report["checks"]],
                         ["decode", "duration", "frames", "av_length", "loudness", "true_peak", "sheets", "stills"])
        self.assertEqual(report["failures"], [])
        self.assertEqual(len(report["passes"]), 8)
        # Always the line that the audio was measured, not listened to.
        self.assertEqual(report["audio_note"], "The audio was measured, not listened to.")
        self.assertIn(video_delivery.NOT_HEARD, report["not_checked"])
        # The report is next to the render, with the paths of its sheets and stills.
        stored = json.loads(video_delivery.report_path(good).read_text(encoding="utf-8"))
        self.assertEqual(stored["file"], "good.mp4")
        self.assertEqual([s["name"] for s in stored["sheets"]], ["sheet-001.png"])
        self.assertEqual([s["name"] for s in stored["stills"]],
                         ["first.jpg", "join-001-before.jpg", "join-001-after.jpg", "join-002-before.jpg", "join-002-after.jpg", "last.jpg"])
        self.assertEqual([s["frame"] for s in stored["stills"]], [0, 29, 30, 89, 90, 119])
        for item in stored["sheets"] + stored["stills"]:
            self.assertTrue(Path(item["path"]).is_file(), item)
        with Image.open(stored["stills"][0]["path"]) as first, Image.open(stored["stills"][-1]["path"]) as last:
            self.assertEqual(first.size, (320, 180))
            self.assertNotEqual(first.tobytes(), last.tobytes(), "the first and last frames are different frames")
        self.assertEqual(video_delivery.load(good)["status"], "delivered")

    def test_a_truncated_file_fails_the_decode_check(self):
        whole = clip("whole.mp4", 4.0)
        cut = WORK / "cut.mp4"
        cut.write_bytes(whole.read_bytes()[:int(whole.stat().st_size * .6)])
        report = video_delivery.deliver(cut, seconds=4.0, frames=120, fps=30)
        self.assertFalse(report["ok"])
        self.assertEqual(report["status"], "delivered with problems")
        self.assertFalse(by_id(report)["decode"]["ok"])
        self.assertIn("does not play through cleanly", by_id(report)["decode"]["message"])
        self.assertIn(by_id(report)["decode"]["message"], report["failures"])

    def test_shorter_audio_fails_the_sound_and_picture_length_check(self):
        short = clip("short-audio.mp4", 4.0, audio=3.0)
        report = video_delivery.deliver(short, seconds=4.0, frames=120, fps=30)
        checks = by_id(report)
        self.assertTrue(checks["decode"]["ok"] and checks["duration"]["ok"] and checks["frames"]["ok"])
        self.assertFalse(checks["av_length"]["ok"])
        self.assertIn("The sound runs 3.", checks["av_length"]["message"])
        self.assertEqual(report["status"], "delivered with problems")

    def test_a_file_without_sound_fails(self):
        silent = clip("no-audio.mp4", 2.0, audio=0)
        checks = by_id(video_delivery.deliver(silent, seconds=2.0, frames=60, fps=30))
        self.assertEqual(checks["av_length"]["message"], "The file has no sound.")
        self.assertFalse(checks["loudness"]["ok"])

    def test_a_film_with_nothing_to_hear_is_not_a_sound_problem(self):
        quiet = clip("quiet.mp4", 2.0, extra=["-af", "volume=0"])
        meant = by_id(video_delivery.deliver(quiet, seconds=2.0, frames=60, fps=30, silent=True))
        self.assertTrue(meant["loudness"]["ok"] and meant["true_peak"]["ok"] and meant["av_length"]["ok"], meant)
        self.assertIn("no music, voice or sounds", meant["loudness"]["message"])
        lost = by_id(video_delivery.deliver(quiet, seconds=2.0, frames=60, fps=30))
        self.assertFalse(lost["loudness"]["ok"], "a film that should be heard and is not stays a problem")
        heard = by_id(video_delivery.deliver(clip("heard.mp4", 12.0, loud=False), seconds=12.0, frames=360, fps=30, silent=True))
        self.assertFalse(heard["loudness"]["ok"], "sound that is there is measured")

    def test_a_short_silent_film_can_be_encoded(self):
        frame = io.BytesIO()
        Image.new("RGB", (320, 180), "#123456").save(frame, "JPEG")
        for value, name in ((b"\0\0", "still"), (b"\0\x20", "heard")):
            sound = WORK / f"{name}.wav"
            with wave.open(str(sound), "wb") as w:
                w.setnchannels(2), w.setsampwidth(2), w.setframerate(48000)
                w.writeframes(value * 96000)
            encoder = ffmpeg_tools.Encoder(WORK / f"{name}.mp4", sound)
            for _ in range(30):
                encoder.write(frame.getvalue())
            self.assertAlmostEqual(ffmpeg_tools.probe(encoder.finish())["audio"]["seconds"], 1, delta=.05)

    def test_which_films_have_nothing_to_hear(self):
        base = {"bpm": 120, "music": {"mood": "calm", "volume": 0}, "beats": [{"id": "a", "kind": "title", "text": "x", "bars": 1}]}
        clips = lambda **more: [{"kind": "audio", "hidden": False, "clips": [{"audio": "assets/x.wav"}], **more}]
        self.assertTrue(video_audio.silent(base))
        self.assertTrue(video_audio.silent({**base, "tracks": clips(hidden=True)}))
        for more in ({"music": {"mood": "calm", "volume": .3}}, {"tracks": clips()}, {"beats": [{**base["beats"][0], "say": "Hello."}]},
                     {"beats": [{**base["beats"][0], "sound": {}}]}, {"beats": [{"id": "a", "kind": "world"}]}, {"beats": [{"id": "a", "kind": "story"}]}, {"music": {}}):
            self.assertFalse(video_audio.silent({**base, **more}), more)
        off = {"input_i": float("-inf"), "input_tp": float("-inf")}
        self.assertEqual(video_checks.check(base, "16:9", [], [], off), [])
        self.assertEqual(len(video_checks.check({**base, "music": {"mood": "calm", "volume": .3}}, "16:9", [], [], off)), 2)

    def test_a_wrong_duration_fails_length_and_frame_count(self):
        wrong = clip("wrong-length.mp4", 3.0)
        report = video_delivery.deliver(wrong, seconds=4.0, frames=120, fps=30)
        checks = by_id(report)
        self.assertFalse(checks["duration"]["ok"])
        self.assertIn("runs 3.00 s but the timeline runs 4.00 s", checks["duration"]["message"])
        self.assertFalse(checks["frames"]["ok"])
        self.assertIn("has 90 frames; the timeline needs 120", checks["frames"]["message"])
        self.assertTrue(checks["decode"]["ok"], "it is a sound file, only the wrong length")

    def test_one_frame_out_is_inside_the_limit_two_are_not(self):
        probed = {"seconds": 4.0, "video": {"seconds": 4.0, "frames": 120}, "audio": {"seconds": 4.0}}
        self.assertTrue(all(c["ok"] for c in video_delivery.length_checks(probed, 4.0 + 1 / 30, 120, 30)))
        self.assertFalse(video_delivery.length_checks(probed, 4.0 + 2 / 30, 120, 30)[0]["ok"])
        late = {**probed, "audio": {"seconds": 4.0 - 2 / 30}}
        self.assertFalse(video_delivery.length_checks(late, 4.0, 120, 30)[2]["ok"])

    def test_sheets_paginate_across_the_whole_film(self):
        long = clip("long.mp4", 16.4)
        report = video_delivery.deliver(long, seconds=16.4, frames=492, fps=30)
        self.assertTrue(report["ok"], report["failures"])
        self.assertEqual([s["name"] for s in report["sheets"]], ["sheet-001.png", "sheet-002.png"])
        self.assertEqual([(s["from"], s["to"]) for s in report["sheets"]], [(0.0, 15.0), (15.0, 16.4)])
        with Image.open(report["sheets"][0]["path"]) as sheet:
            self.assertEqual(sheet.size, (480 * 6, 270 * 5), "thirty 480-wide frames to a sheet, six across")
        self.assertEqual(by_id(report)["sheets"]["count"], 2)

    def test_quiet_sound_fails_loudness_and_a_hot_peak_fails_the_peak_check(self):
        quiet = clip("quiet.mp4", 12.0, loud=False)
        report = video_delivery.deliver(quiet, seconds=12.0, frames=360, fps=30)
        checks = by_id(report)
        self.assertFalse(checks["loudness"]["ok"])
        self.assertIn("quieter", checks["loudness"]["message"])
        self.assertEqual(report["status"], "delivered with problems")

    def test_a_loudness_miss_on_a_clip_under_ten_seconds_is_a_note(self):
        quiet = clip("quiet-short.mp4", 4.0, loud=False)
        report = video_delivery.deliver(quiet, seconds=4.0, frames=120, fps=30)
        loud = by_id(report)["loudness"]
        self.assertTrue(loud["ok"] and loud["note"])
        self.assertIn("a note, not a failure", loud["message"])
        self.assertEqual(report["status"], "delivered", report["failures"])
        self.assertEqual(report["notes"], [loud["message"]])
        self.assertNotIn(loud["message"], report["passes"])
        self.assertIn("Note: " + loud["message"], video_delivery.summary_lines(report))
        # Ten seconds and over it is a failure again; the peak, the length and the sound's length fail at any length.
        self.assertFalse(video_delivery.loudness_checks({"input_i": -20.0, "input_tp": -3.0}, -16, 10.0)[0]["ok"])
        short = video_delivery.loudness_checks({"input_i": -20.0, "input_tp": -0.2}, -16, 4.0)
        self.assertTrue(short[0]["note"])
        self.assertFalse(short[1]["ok"])
        self.assertNotIn("note", video_delivery.loudness_checks({"input_i": -16.2, "input_tp": -2.0}, -16, 4.0)[0])
        cut = clip("short-and-wrong.mp4", 4.0, audio=3.0, loud=False)
        checks = by_id(video_delivery.deliver(cut, seconds=5.0, frames=150, fps=30))
        self.assertFalse(checks["duration"]["ok"] or checks["frames"]["ok"] or checks["av_length"]["ok"])
        ok = video_delivery.loudness_checks({"input_i": -17.4, "input_tp": -1.0})
        self.assertTrue(ok[0]["ok"] and ok[1]["ok"], "1.5 LU and -1.0 dBTP are inside the limits")
        self.assertFalse(video_delivery.loudness_checks({"input_i": -17.6, "input_tp": -1.5})[0]["ok"])
        hot = video_delivery.loudness_checks({"input_i": -16.0, "input_tp": -0.4})[1]
        self.assertFalse(hot["ok"])
        self.assertIn("over the -1 dBTP limit", hot["message"])
        self.assertEqual(video_delivery.loudness_checks({"input_i": -14.2, "input_tp": -2.0}, -14)[0]["ok"], True)

    def test_joins_come_from_the_beats(self):
        project = {"bpm": 120, "fps": 30, "beats": [{"id": "a", "kind": "title", "bars": .5}, {"id": "b", "kind": "statement", "seconds": 2.01},
                                                     {"id": "c", "kind": "end", "bars": 1}]}
        self.assertEqual(video_delivery.joins_of(project),
                         [{"frame": 30, "before": "a", "after": "b"}, {"frame": 91, "before": "b", "after": "c"}])

    def test_the_public_report_has_links_and_no_disk_paths(self):
        good = clip("public.mp4", 2.0)
        report = video_delivery.deliver(good, seconds=2.0, frames=60, fps=30, made_with={"encoder": "libx264", "encoder_label": "x"})
        shown = video_delivery.public(report, "012345abcdef")
        self.assertNotIn(str(WORK), json.dumps(shown))
        self.assertEqual(shown["sheets"][0]["url"], "/api/videos/012345abcdef/renders/public.mp4/delivery/sheet-001.png")
        self.assertEqual(shown["made_with"]["encoder"], "libx264")
        self.assertTrue(video_delivery.picture(good, "first.jpg").is_file())
        for name in ("../public.mp4", "sheet-1.png", "first.jpg/..", "report.json"):
            with self.assertRaises(LookupError):
                video_delivery.picture(good, name)
        self.assertTrue(video_delivery.frame_at(good, 1.0).startswith(b"\xff\xd8"))
        lines = video_delivery.summary_lines(shown)
        self.assertEqual(lines[0], "Delivery checks: all passed.")
        self.assertEqual(lines[-1], "The audio was measured, not listened to.")

    def test_exports_are_checked_against_their_master(self):
        master = clip("16-9-v1.mp4", 3.0)
        mov = video_export.mov(master, WORK / "16-9-v1.mov")
        report = video_delivery.deliver_export(mov, master, "mov")
        self.assertTrue(report["ok"], report["failures"])
        self.assertEqual([c["id"] for c in report["checks"]], ["decode", "duration", "frames", "av_length"])
        made = video_export.gif(master, WORK / "16-9-v1.gif", 0., 2.0)
        gif = video_delivery.deliver_export(WORK / "16-9-v1.gif", master, "gif", seconds=made["seconds"])
        self.assertTrue(gif["ok"], gif["failures"])
        self.assertIn("Sound: a GIF has none.", gif["not_checked"])
        # An export cut short is caught against its master.
        short = clip("short.mp4", 2.0)
        bad = video_delivery.deliver_export(video_export.mov(short, WORK / "short.mov"), master, "mov")
        self.assertFalse(bad["ok"])
        self.assertIn("the MP4 it was made from", bad["failures"][0])


@unittest.skipUnless(READY, "FFmpeg and FFprobe are needed for the delivery checks")
class PublishGate(unittest.TestCase):
    """What publishing reads (Content Studio refuses a file that publish_block names a reason for), and Check this file."""
    def test_a_passed_file_may_go_a_failed_one_is_named_and_an_unchecked_one_waits(self):
        good = clip("gate-good.mp4", 2.0)
        self.assertEqual(video_delivery.publish_block(good), video_delivery.UNCHECKED, "no report yet: unchecked")
        self.assertIn("Check this file", video_delivery.UNCHECKED)
        video_delivery.deliver(good, seconds=2.0, frames=60, fps=30)
        self.assertIsNone(video_delivery.publish_block(good))
        cut = clip("gate-cut.mp4", 4.0, audio=3.0)
        video_delivery.deliver(cut, seconds=4.0, frames=120, fps=30)
        why = video_delivery.publish_block(cut)
        self.assertIn("delivered with problems, so it cannot be posted", why)
        self.assertIn("The sound runs 3.00 s and the picture 4.00 s", why, "the failed check is named")
        self.assertIn("render it again", why)

    def test_a_note_never_blocks_a_workprint_does_and_a_changed_file_is_unchecked_again(self):
        quiet = clip("gate-quiet.mp4", 4.0, loud=False)
        report = video_delivery.deliver(quiet, seconds=4.0, frames=120, fps=30)
        self.assertTrue(report["notes"])
        self.assertIsNone(video_delivery.publish_block(quiet), "a short clip's loudness note does not block")
        draft = clip("16-9-w1.mp4", 2.0)
        video_delivery.deliver(draft, seconds=2.0, frames=60, fps=30, kind="workprint")
        self.assertIn("workprint", video_delivery.publish_block(draft))
        good = clip("gate-changed.mp4", 2.0)
        video_delivery.deliver(good, seconds=2.0, frames=60, fps=30)
        later = video_delivery.load(good)["checked_at"] + 60
        os.utime(good, (later, later))
        self.assertEqual(video_delivery.publish_block(good), video_delivery.UNCHECKED, "the file changed after its checks")

    def test_bound_reports_certify_the_bytes_and_older_reports_are_bound_on_first_use(self):
        """2.4.0 Studio F (host feature delivery_digest)."""
        from core import host_features
        with patch.object(host_features, "enabled", side_effect=lambda name: name == "delivery_digest"):
            good = clip("gate-bytes.mp4", 2.0)
            report = video_delivery.deliver(good, seconds=2.0, frames=60, fps=30)
            self.assertEqual(report["bytes"], good.stat().st_size)
            self.assertIsNone(video_delivery.publish_block(good))
            stamp = good.stat().st_mtime
            with open(good, "r+b") as handle:          # same size, same time, different bytes
                handle.seek(good.stat().st_size // 2); byte = handle.read(1); handle.seek(-1, 1)
                handle.write(bytes([byte[0] ^ 0xFF]))
            os.utime(good, (stamp, stamp))
            self.assertEqual(video_delivery.publish_block(good, fresh=True), video_delivery.UNCHECKED, "changed bytes, old time")
        old = clip("gate-legacy.mp4", 2.0)
        with patch.object(host_features, "_overrides", return_value={"delivery_digest": False}):
            video_delivery.deliver(old, seconds=2.0, frames=60, fps=30)             # written while the feature was off
        self.assertNotIn("sha256", video_delivery.load(old))
        with patch.object(host_features, "enabled", side_effect=lambda name: name == "delivery_digest"):
            self.assertIsNone(video_delivery.publish_block(old))
            self.assertTrue(video_delivery.load(old)["sha256"], "bound on its first use")
            self.assertTrue(video_delivery.load(old)["bound_later"])

    def test_check_this_file_checks_an_old_render_against_its_timeline(self):
        project = make()                                   # two half-bar beats at 120 bpm: 2 s, 60 frames, one join
        renders = video_store._folder(project["id"]) / "renders"
        renders.mkdir(parents=True, exist_ok=True)
        old = clip("old-master.mp4", 2.0)
        os.replace(old, renders / "16-9-v1.mp4")
        app = FastAPI()
        app.include_router(video_routes.router)
        app.dependency_overrides[require_user] = lambda: "alice"
        client = TestClient(app)
        base = f"/api/videos/{project['id']}/renders"
        self.assertEqual(client.get(f"{base}/16-9-v1.mp4/delivery").status_code, 404, "made before the checks: no report")
        self.assertIsNone(tab_api.video_resources(project["id"], "alice")["delivery"].get("16-9-v1.mp4"))
        checked = client.post(f"{base}/16-9-v1.mp4/check")
        self.assertEqual(checked.status_code, 200, checked.text)
        report = checked.json()
        self.assertTrue(report["ok"], report["failures"])
        self.assertEqual(report["expected"]["frames"], 60)
        self.assertEqual(len([s for s in report["stills"] if "join" in s]), 2, "both sides of the one join")
        self.assertNotIn(str(renders), checked.text)
        self.assertIsNone(video_delivery.publish_block(renders / "16-9-v1.mp4"))
        self.assertEqual(client.post(f"{base}/16-9-v9.mp4/check").status_code, 404)
        self.assertEqual(client.post(f"{base}/thumb-16-9.png/check").status_code, 404)
        # A render of an earlier edit: the timeline is a different length now, so the file is checked on its own and says so.
        os.replace(clip("older.mp4", 3.0), renders / "16-9-v2.mp4")
        own = video_delivery.check_existing(renders / "16-9-v2.mp4", project)
        self.assertTrue(own["ok"], own["failures"])
        self.assertEqual(own["expected"]["frames"], 90)
        self.assertTrue(any("edited after this file was rendered" in line for line in own["not_checked"]))
        # A broken old file is found by the same button, and stays blocked.
        os.replace(clip("old-cut.mp4", 2.0, audio=1.0), renders / "16-9-v3.mp4")
        bad = client.post(f"{base}/16-9-v3.mp4/check").json()
        self.assertFalse(bad["ok"])
        self.assertIn("cannot be posted", video_delivery.publish_block(renders / "16-9-v3.mp4"))
        # Any other file a post names (no Studio timeline) and another format beside its MP4.
        loose = video_delivery.check_existing(clip("loose.mp4", 2.0))
        self.assertTrue(loose["ok"], loose["failures"])
        self.assertTrue(any("no Studio timeline" in line for line in loose["not_checked"]))
        mov = video_export.mov(renders / "16-9-v1.mp4", renders / "16-9-v1.mov")
        self.assertTrue(video_delivery.check_existing(mov, project)["ok"])


@unittest.skipUnless(READY, "FFmpeg is needed for the encoder checks")
class EncoderChoice(unittest.TestCase):
    """The workprint encoder is picked by what this computer's FFmpeg can really do; nothing needs a GPU."""
    def setUp(self):
        ffmpeg_tools._encoders.clear()
        self.addCleanup(ffmpeg_tools._encoders.clear)
        self.addCleanup(os.environ.pop, "KAIROS_VIDEO_ENCODER", None)
        os.environ.pop("KAIROS_VIDEO_ENCODER", None)

    def test_without_nvenc_the_workprint_encodes_on_the_processor(self):
        with patch.object(ffmpeg_tools, "_nvenc_works", return_value=False) as probe:
            picked = ffmpeg_tools.workprint_encoder()
            self.assertEqual(picked["codec"], "libx264")
            self.assertEqual(picked["args"], ffmpeg_tools.WORKPRINT_VIDEO_ARGS)
            self.assertIn("ultrafast", picked["args"])
            self.assertNotIn("h264_nvenc", picked["args"])
            self.assertIn("processor", picked["label"])
            ffmpeg_tools.workprint_encoder()
            self.assertEqual(probe.call_count, 1, "found once and remembered")
        # The processor route really encodes a half-size workprint with sound, and the file passes its checks.
        wav = WORK / "tone.wav"
        WORK.mkdir(parents=True, exist_ok=True)
        subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=2", "-ac", "2", str(wav)],
                       check=True, capture_output=True)
        out = WORK / "cpu-workprint.mp4"
        encoder = ffmpeg_tools.Encoder(out, wav, fps=30, video_args=picked["args"])
        frame = jpeg()
        for _ in range(60):
            encoder.write(frame)
        encoder.finish()
        probed = ffmpeg_tools.probe(out)
        self.assertEqual((probed["video"]["width"], probed["video"]["height"], probed["video"]["frames"]), (960, 540, 60))
        report = video_delivery.deliver(out, seconds=2.0, frames=60, fps=30, kind="workprint")
        self.assertTrue(report["ok"], report["failures"])

    def test_nvenc_listed_but_not_working_falls_back(self):
        real = subprocess.run

        def run(argv, *args, **kwargs):
            if "-encoders" in argv:
                return subprocess.CompletedProcess(argv, 0, b" V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)\n", b"")
            if "h264_nvenc" in argv:     # the test encode: no NVIDIA card, or a driver too old
                return subprocess.CompletedProcess(argv, 1, b"", b"Cannot load nvcuda.dll")
            return real(argv, *args, **kwargs)
        with patch.object(ffmpeg_tools.subprocess, "run", side_effect=run):
            self.assertFalse(ffmpeg_tools._nvenc_works(FFMPEG))
            self.assertEqual(ffmpeg_tools.workprint_encoder()["codec"], "libx264")

    def test_nvenc_is_used_only_when_listed_and_its_test_encode_works(self):
        def run(argv, *args, **kwargs):
            if "-encoders" in argv:
                return subprocess.CompletedProcess(argv, 0, b" V....D libx264              H.264\n V....D h264_nvenc           NVIDIA\n", b"")
            return subprocess.CompletedProcess(argv, 0, b"", b"")
        with patch.object(ffmpeg_tools.subprocess, "run", side_effect=run):
            self.assertEqual(ffmpeg_tools.workprint_encoder()["codec"], "h264_nvenc")
        ffmpeg_tools._encoders.clear()

        def absent(argv, *args, **kwargs):
            return subprocess.CompletedProcess(argv, 0, b" V....D libx264              H.264\n", b"")
        with patch.object(ffmpeg_tools.subprocess, "run", side_effect=absent) as calls:
            self.assertEqual(ffmpeg_tools.workprint_encoder()["codec"], "libx264")
            self.assertEqual(calls.call_count, 1, "no test encode when FFmpeg does not list it")

    def test_the_setting_keeps_it_on_the_processor(self):
        os.environ["KAIROS_VIDEO_ENCODER"] = "libx264"
        with patch.object(ffmpeg_tools, "_nvenc_works", return_value=True) as probe:
            self.assertEqual(ffmpeg_tools.workprint_encoder()["codec"], "libx264")
            probe.assert_not_called()

    def test_the_master_never_depends_on_a_graphics_card(self):
        self.assertEqual(ffmpeg_tools.MASTER_ENCODER["codec"], "libx264")
        self.assertIn("libx264", ffmpeg_tools.VIDEO_ARGS)


@unittest.skipUnless(READY, "FFmpeg and FFprobe are needed for the render checks")
class WorkprintThenMaster(unittest.IsolatedAsyncioTestCase):
    """The render path with a stand-in worker and the real encoder: a workprint, then a master, each with its report."""
    async def asyncSetUp(self):
        bridge._queue = None
        bridge._pending.clear()
        bridge._video_parts.clear()
        ffmpeg_tools._encoders.clear()
        self.stream = bridge.worker_stream()
        await anext(self.stream)

    async def asyncTearDown(self):
        await self.stream.aclose()
        bridge._queue = None
        ffmpeg_tools._encoders.clear()

    async def worker(self, seen, strict=True):
        packet = {}
        while packet.get("kind") != "video":     # the stream also carries keep-alives and cancels
            line = await anext(self.stream)
            packet = json.loads(line.split("data: ")[1]) if "data: " in line else {}
        seen.append(packet)
        total = packet["frames"]
        size = (packet["w"] // 2, packet["h"] // 2) if packet.get("scale") == .5 else (packet["w"], packet["h"])
        frame = base64.b64encode(jpeg(size)).decode()
        for part, offset in enumerate(range(0, total, 15)):
            raw = json.dumps({"frames": [frame] * min(15, total - offset), "layouts": []}).encode()
            taken = await bridge.complete_video(packet["id"], raw, part)
            if not taken and not strict:
                return False     # the render gave this job up (its encoder failed)
            self.assertTrue(taken)
        self.assertTrue(await bridge.complete_video(packet["id"], json.dumps({"frames": total}).encode()))

    async def test_pictures_that_cannot_be_written_are_a_note(self):
        """The film is there and checked by then, so the render is ready and says what is missing."""
        p = make()
        with patch.object(bridge, "available", return_value=True), patch.object(video_render, "save_pictures", side_effect=OSError(28, "No space left on device")):
            work = asyncio.create_task(self.worker([]))
            state = await video_render.render(p["id"], "16:9")
            await work
        self.assertEqual(state["status"], "ready", state)
        self.assertTrue(any("thumbnail" in n for n in state["notes"]), state["notes"])
        self.assertTrue(state["delivery"], "and it was checked")

    async def test_a_master_that_cannot_take_its_place_leaves_the_last_ones_pictures(self):
        """The thumbnail and the sheet belong to a format, not to a file: they change only once the new film is there."""
        p = make()
        folder = video_store._folder(p["id"]) / "renders"
        folder.mkdir(parents=True, exist_ok=True)
        for name in ("thumb-16-9.png", "sheet-16-9.png"):
            (folder / name).write_bytes(b"of the film before")
        real = Path.replace

        def refuse(path, target):
            if str(target).endswith("16-9-v1.mp4"):
                raise PermissionError("the film is open in another program")
            return real(path, target)
        with patch.object(bridge, "available", return_value=True), patch.object(Path, "replace", refuse):
            work = asyncio.create_task(self.worker([]))
            state = await video_render.render(p["id"], "16:9")
            await work
        self.assertTrue(state["status"].startswith("failed: "), state["status"])
        for name in ("thumb-16-9.png", "sheet-16-9.png"):
            self.assertEqual((folder / name).read_bytes(), b"of the film before", name)
        with patch.object(bridge, "available", return_value=True):
            work = asyncio.create_task(self.worker([]))
            state = await video_render.render(p["id"], "16:9")
            await work
        self.assertEqual(state["status"], "ready", state)
        for name in ("thumb-16-9.png", "sheet-16-9.png"):
            self.assertGreaterEqual((folder / name).stat().st_mtime_ns, (folder / state["file"]).stat().st_mtime_ns, name)
            self.assertEqual((folder / name).read_bytes()[:4], b"\x89PNG", name)

    async def test_workprint_then_master(self):
        p = make()
        folder = video_store._folder(p["id"]) / "renders"
        with self.assertRaises(ValueError):
            video_render.start(p["id"], "16:9", mode="draft")
        seen = []
        with patch.object(bridge, "available", return_value=True), patch.object(ffmpeg_tools, "_nvenc_works", return_value=False):
            work = asyncio.create_task(self.worker(seen))
            first = await video_render.render(p["id"], "16:9", mode="workprint")
            await work
        self.assertEqual(first["status"], "ready", first)
        self.assertEqual((first["mode"], first["file"]), ("workprint", "16-9-w1.mp4"))
        # The worker was asked for half-size frames and no supersampling; the file is half size, fast settings, real sound.
        self.assertEqual(seen[0]["scale"], .5)
        self.assertTrue(seen[0]["path"].endswith("&ss=1"))
        self.assertEqual((seen[0]["w"], seen[0]["h"]), (1920, 1080), "the page still lays out at the master's size")
        self.assertEqual((first["width"], first["height"]), (960, 540))
        self.assertEqual(first["encoder"], "libx264")
        probed = ffmpeg_tools.probe(folder / "16-9-w1.mp4")
        self.assertEqual((probed["video"]["width"], probed["video"]["height"]), (960, 540))
        self.assertIsNotNone(probed["audio"])
        self.assertEqual(first["delivered"], "delivered", first["problems"])
        self.assertEqual(first["delivery"]["kind"], "workprint")
        self.assertEqual(first["delivery"]["made_with"]["encoder_label"], "this computer's processor (libx264)")
        self.assertEqual(len([s for s in first["delivery"]["stills"] if s.get("join")]), 2, "both sides of the one join")
        self.assertTrue((folder / "16-9-w1.mp4.delivery.json").is_file())
        self.assertTrue((folder / "16-9-w1.mp4.delivery" / "sheet-001.png").is_file())
        # A workprint is the baseline, not the finished render: no thumbnail, and exports still need a master.
        self.assertFalse((folder / "thumb-16-9.png").exists())
        self.assertFalse((folder / "rendered.json").exists())
        self.assertEqual(video_export._ready_master(p["id"], "16:9", first["version"]), (None, None))

        with patch.object(bridge, "available", return_value=True):
            work = asyncio.create_task(self.worker(seen))
            master = await video_render.render(p["id"], "16:9")
            await work
        self.assertEqual(master["status"], "ready", master)
        self.assertEqual((master["mode"], master["file"]), ("master", "16-9-v1.mp4"))
        self.assertNotIn("scale", seen[1])
        self.assertNotIn("ss=1", seen[1]["path"])
        self.assertEqual((master["width"], master["height"]), (1920, 1080))
        self.assertEqual(master["delivered"], "delivered", master["problems"])
        self.assertTrue((folder / "16-9-w1.mp4").is_file(), "the workprint is kept beside the master")
        self.assertTrue((folder / "thumb-16-9.png").is_file())
        self.assertEqual(video_export._ready_master(p["id"], "16:9", master["version"])[0], folder / "16-9-v1.mp4")

        # Studio lists both, with each file's report, and the routes serve the report, its pictures and a frame at a time.
        listed = tab_api.video_resources(p["id"], "alice")
        self.assertIn("16-9-w1.mp4", listed["renders"])
        self.assertIn("16-9-v1.mp4", listed["renders"])
        self.assertEqual({k: v["status"] for k, v in listed["delivery"].items()}, {"16-9-w1.mp4": "delivered", "16-9-v1.mp4": "delivered"})
        self.assertNotIn(str(folder), json.dumps(listed["delivery"]))
        app = FastAPI()
        app.include_router(video_routes.router)
        app.dependency_overrides[require_user] = lambda: "alice"
        client = TestClient(app)
        base = f"/api/videos/{p['id']}/renders"
        self.assertEqual(client.get(f"{base}/16-9-w1.mp4").status_code, 200)
        report = client.get(f"{base}/16-9-w1.mp4/delivery")
        self.assertEqual(report.status_code, 200)
        self.assertEqual(report.json()["audio_note"], "The audio was measured, not listened to.")
        self.assertEqual(client.get(report.json()["sheets"][0]["url"]).headers["content-type"], "image/png")
        self.assertEqual(client.get(f"{base}/16-9-w1.mp4/delivery/first.jpg").status_code, 200)
        self.assertEqual(client.get(f"{base}/16-9-w1.mp4/delivery/..%2F16-9-w1.mp4").status_code, 404)
        self.assertEqual(client.get(f"{base}/16-9-w9.mp4/delivery").status_code, 404)
        for name in ("16-9-w1.mp4", "16-9-v1.mp4"):
            shot = client.get(f"{base}/{name}/frame?t=0.5")
            self.assertEqual((shot.status_code, shot.headers["content-type"]), (200, "image/jpeg"))
        self.assertEqual(client.get(f"{base}/16-9-w1.mp4/frame?t=99").status_code, 404)
        job = client.get(f"/api/video-jobs/{first['id']}").json()
        self.assertEqual((job["delivered"], job["mode"]), ("delivered", "workprint"))
        self.assertNotIn("path", job)
        self.assertEqual(client.post(f"/api/videos/{p['id']}/render", json={"aspect": "16:9", "mode": "rough"}).status_code, 422)
        self.assertEqual(client.post(f"/api/videos/{p['id']}/render", json={"aspect": "16:9", "mode": "workprint", "format": "gif"}).status_code, 422)

    async def test_nvenc_failing_mid_workprint_retries_once_on_the_processor(self):
        p = make()
        real, made = ffmpeg_tools.Encoder, []

        class Encoder:     # the NVIDIA encoder dies on its 20th frame; any other encoder is the real one
            def __new__(cls, path, wav, **options):
                made.append(options.get("video_args"))
                if "h264_nvenc" not in (options.get("video_args") or []):
                    return real(path, wav, **options)
                return super().__new__(cls)

            def __init__(self, path, wav, **options):
                self.path, self.count = Path(path), 0
                self.path.write_bytes(b"partial")

            def write(self, raw):
                self.count += 1
                if self.count == 20:
                    raise RuntimeError("FFmpeg could not encode the frame: [h264_nvenc] OpenEncodeSessionEx failed: out of memory (10)")

            def finish(self):
                raise AssertionError("the failed encoder is never finished")

            def abort(self):
                self.path.unlink(missing_ok=True)

        async def both(seen):
            self.assertFalse(await self.worker(seen, strict=False))
            await self.worker(seen)
        seen = []
        with patch.object(bridge, "available", return_value=True), patch.object(ffmpeg_tools, "_nvenc_works", return_value=True) as probe, \
                patch.object(ffmpeg_tools, "Encoder", Encoder):
            self.assertEqual(ffmpeg_tools.workprint_encoder()["codec"], "h264_nvenc")
            work = asyncio.create_task(both(seen))
            job = await video_render.render(p["id"], "16:9", mode="workprint")
            await work
            # The session stays on the processor: no second try on the card, no new test encode.
            again = ffmpeg_tools.workprint_encoder()
            self.assertEqual((again["codec"], again["failed"]["codec"]), ("libx264", "h264_nvenc"))
            self.assertEqual(probe.call_count, 1)
        self.assertEqual(job["status"], "ready", job)
        self.assertEqual(len(seen), 2, "the frames were captured again for the retry")
        self.assertNotEqual(seen[0]["id"], seen[1]["id"])
        self.assertIn("h264_nvenc", made[0])
        self.assertEqual(made[1], ffmpeg_tools.WORKPRINT_VIDEO_ARGS)
        self.assertEqual(len(made), 2, "one retry, not a loop")
        self.assertEqual(job["encoder"], "libx264")
        self.assertEqual(job["encoder_retry"], ffmpeg_tools.FAILED_NOTE)
        self.assertEqual(job["delivery"]["made_with"]["encoder_note"], ffmpeg_tools.FAILED_NOTE)
        self.assertIn(ffmpeg_tools.FAILED_NOTE, video_tools._delivery_lines(job))
        self.assertEqual(job["delivered"], "delivered", job["problems"])
        self.assertEqual(job["frames"], 60)
        probed = ffmpeg_tools.probe(video_store._folder(p["id"]) / "renders" / job["file"])
        self.assertEqual(probed["video"]["frames"], 60)
        self.assertEqual(list((video_store._folder(p["id"]) / "renders").glob("*.partial.mp4")), [])

    async def test_a_processor_encode_that_fails_is_not_retried(self):
        p = make()
        made = []

        class Encoder:
            def __init__(self, path, wav, **options):
                made.append(1)
                self.path = Path(path)

            def write(self, raw):
                raise RuntimeError("FFmpeg could not encode the frame: no space left on device")

            def abort(self):
                self.path.unlink(missing_ok=True)
        seen = []
        with patch.object(bridge, "available", return_value=True), patch.object(ffmpeg_tools, "_nvenc_works", return_value=False), \
                patch.object(ffmpeg_tools, "Encoder", Encoder):
            work = asyncio.create_task(self.worker(seen, strict=False))
            job = await video_render.render(p["id"], "16:9", mode="workprint")
            await work
        self.assertTrue(job["status"].startswith("failed: FFmpeg could not encode"), job["status"])
        self.assertEqual(len(made), 1)

    async def test_a_bad_file_finishes_delivered_with_problems(self):
        p = make()

        class Encoder:     # an encoder that drops the last second: the file is real, and too short
            def __init__(self, path, wav, fps=30, **_):
                self.real = ffmpeg_tools_Encoder(path, wav, fps=fps)
                self.count = 0

            def write(self, raw):
                self.count += 1
                if self.count <= 30:
                    self.real.write(raw)

            def finish(self):
                return self.real.finish()

            def abort(self):
                self.real.abort()
        ffmpeg_tools_Encoder = ffmpeg_tools.Encoder
        seen = []
        with patch.object(bridge, "available", return_value=True), patch.object(ffmpeg_tools, "Encoder", Encoder):
            work = asyncio.create_task(self.worker(seen))
            job = await video_render.render(p["id"], "16:9")
            await work
        self.assertEqual(job["status"], "ready", "the job finishes and the file is kept")
        self.assertEqual(job["delivered"], "delivered with problems")
        self.assertTrue(any("frames; the timeline needs 60" in text for text in job["problems"]), job["problems"])
        self.assertFalse(job["delivery"]["ok"])
        lines = video_tools._delivery_lines(job)
        self.assertTrue(lines[0].startswith("Delivery checks: DELIVERED WITH PROBLEMS"))
        self.assertIn("The audio was measured, not listened to.", lines)


class ToolText(unittest.TestCase):
    def test_the_model_is_told_to_make_a_workprint_first(self):
        tool = tool_registry._REGISTRY["video_render"]
        self.assertIn("video_render(mode=workprint)", video_tools.FLOW)
        self.assertLess(video_tools.FLOW.index("mode=workprint"), video_tools.FLOW.index("mode=master"))
        self.assertIn("mode=workprint", tool.description)
        schema = json.dumps(tool.schema if hasattr(tool, "schema") else tool.parameters)
        self.assertIn('"workprint"', schema)
        self.assertIn('"master"', schema)
        self.assertEqual(video_render._mode("master"), "master")
        self.assertNotIn("—", video_tools.FLOW)


if __name__ == "__main__":
    try:
        unittest.main()
    finally:
        fixture.cleanup()
