"""Reference Video Styles (build spec units 1 to 5): reading a reference video (core/style_reference.py) on a fixture clip
made here with FFmpeg (known cuts, known colours, a pan, a bottom caption, a voice), mapping the report to pack fields,
the match levels (inspired by default, exact only when the person asked), the guardrails (nothing of the reference's own
carried over, the rights notice once for exact, origin "reference" with what was matched), account isolation of
attachments, paths and reports, the scorecard of a sample against its reference, and the flat kit's new shape fields
with backward compatibility.

Two real accounts on a throwaway data folder. Speech: the speech engine hears the fixture's voice when a whisper model is
on this machine (KAIROS_TEST_SPEECH_MODELS, else the checkout's data/speech_models, read only); otherwise those checks skip.
"""
import asyncio
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-style-reference-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
os.environ["AUTH_ENABLED"] = "true"
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

import app as kairos  # noqa: E402,F401
from core import (accounts, attachments, bot_policy, character_checks, character_store as cs, ffmpeg_tools,  # noqa: E402
                  style_pack_brief, style_pack_sample, style_pack_store as store, style_reference as sr, tool_registry, video_align)
from core.auth import auth_manager  # noqa: E402
from core.tool_registry import ToolContext  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from scripts import style_reference_fixture as fixture  # noqa: E402
import atexit  # noqa: E402


def _let_go():
    import logging
    from core import bot_rooms_store
    from services.content_studio import close_all
    close_all()
    bot_rooms_store.close()
    for logger in [logging.getLogger()] + [logging.getLogger(n) for n in logging.root.manager.loggerDict]:
        for handler in list(getattr(logger, "handlers", [])):
            if isinstance(handler, logging.FileHandler):
                handler.close()
                logger.removeHandler(handler)


atexit.register(_let_go)
NODE = shutil.which("node")
FFMPEG = ffmpeg_tools.find()


def _speech_models():
    for folder in [os.environ.get("KAIROS_TEST_SPEECH_MODELS"), ROOT / "data" / "speech_models"]:
        if folder and any(Path(folder).glob("ggml-*.bin")):
            return str(folder)
    try:
        common = subprocess.run(["git", "rev-parse", "--git-common-dir"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
        folder = (ROOT / common).resolve().parent / "data" / "speech_models"
        return str(folder) if any(folder.glob("ggml-*.bin")) else None
    except OSError:
        return None


SPEECH = _speech_models()
if SPEECH:
    video_align.MODEL_DIR = SPEECH        # read only
CLIPS = Path(tempfile.mkdtemp(prefix="ref-clips-", dir=_DATA.name))
ANALYSED = {}


def analysed(name="voice"):
    """The fixture clip and its report, made once per kind."""
    if name not in ANALYSED:
        path = CLIPS / f"{name}.mp4"
        info = fixture.make(path, voice=name == "voice", captions=name != "plain")
        ANALYSED[name] = (path, info, *sr.analyse(path, transcribe=bool(SPEECH)))
    return ANALYSED[name]


def run(coro):
    return asyncio.run(coro)


def text_of(out):
    return out.text if hasattr(out, "text") else str(out)


@unittest.skipUnless(FFMPEG, "FFmpeg is not installed")
class Report(unittest.TestCase):
    def test_cuts_and_shot_lengths(self):
        _, info, report, images, sheet = analysed()
        self.assertEqual(len(report["shots"]["cuts"]), 3)
        for found, want in zip(report["shots"]["cuts"], info["cuts"]):
            self.assertAlmostEqual(found, want, delta=.1)
        self.assertEqual(report["shots"]["count"], 4)
        self.assertAlmostEqual(report["shots"]["seconds"]["mean"], 2.0, delta=.1)
        self.assertEqual(report["source"]["analysed_seconds"], 8.0)
        self.assertFalse(report["source"]["truncated"])
        self.assertTrue(4 <= len(images) <= sr.MAX_KEYFRAMES and all(i.startswith(b"\xff\xd8") for i in images))
        self.assertTrue(sheet.startswith(b"\x89PNG"))

    def test_palette_and_flat_art(self):
        _, _, report, _, _ = analysed()
        colours = report["palette"]["colours"]
        self.assertEqual(len(colours), 6)
        self.assertAlmostEqual(sum(c["share"] for c in colours), 1, delta=.01)
        lab = lambda rgb: sr._lab([rgb])[0]       # noqa: E731
        import numpy as np
        nearest = lambda rgb: min(float(np.linalg.norm(lab(rgb) - lab([int(c["hex"][i:i + 2], 16) for i in (1, 3, 5)]))) for c in colours)  # noqa: E731
        for rgb in [(91, 179, 106), (27, 42, 74), (242, 230, 200)]:       # the meadow, the night and the pale ground
            self.assertLess(nearest(rgb), 12, rgb)
        self.assertTrue(report["look"]["drawn"], "flat fills read as drawn art")
        self.assertGreater(report["look"]["flat_share"], .8)
        self.assertEqual(sr.palette_distance(colours, colours), 0)
        shifted = [{**c, "hex": "#ff00ff"} for c in colours]
        self.assertGreater(sr.palette_distance(colours, shifted), 40)

    def test_camera_transitions_and_captions(self):
        _, _, report, _, _ = analysed()
        self.assertEqual(report["camera"]["per_shot"], ["still", "pan", "still", "still"])
        self.assertEqual(report["transitions"]["counts"], {"cut": 3})
        self.assertEqual(report["captions"]["placement"], "bottom")
        self.assertGreater(report["captions"]["band"], .8)
        _, _, plain, _, _ = analysed("plain")
        self.assertEqual(plain["captions"]["placement"], "none", "no text, no captions")
        self.assertTrue(plain["audio"]["present"])
        self.assertIsNot(plain["audio"]["music"], False, "a tone that runs with no words between is not a quiet voice track")

    @unittest.skipUnless(SPEECH, "no whisper model on this machine")
    def test_speech_and_pace(self):
        _, info, report, _, _ = analysed()
        if not info["voice"]:
            self.skipTest("Windows' speech synthesizer is not available")
        speech = report["audio"]["speech"]
        self.assertTrue(speech["available"])
        self.assertGreaterEqual(speech["words"], 14)
        self.assertTrue(1.8 <= speech["words_per_second"] <= 4.6, speech["words_per_second"])
        self.assertIn("cloud", speech["transcript"].lower())
        self.assertIs(report["audio"]["music"], False, "nothing sounds between the words")

    def test_work_is_capped(self):
        path, _, _, _, _ = analysed("plain")
        with patch.object(sr, "MAX_SECONDS", 3.0), patch.object(sr, "MAX_KEYFRAMES", 3):
            report, images, _ = sr.analyse(path, transcribe=False)
        self.assertTrue(report["source"]["truncated"])
        self.assertEqual(report["source"]["analysed_seconds"], 3.0)
        self.assertEqual([round(c) for c in report["shots"]["cuts"]], [2])
        self.assertLessEqual(len(images), 3)
        self.assertEqual(sr.keyframe_times([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], 4), [0.5, 5.5, 9.5, 14.5])
        with patch.object(sr, "TIMEOUT", 0.001), self.assertRaisesRegex(RuntimeError, "too long"):
            sr.frames(path, 8.0)
        self.assertFalse(sr._ONE_AT_A_TIME.locked())

    def test_a_slow_wipe_between_flat_colours_is_a_cut(self):
        path = CLIPS / "wipe.mp4"
        info = fixture.make_wipe(path)
        report, _, _ = sr.analyse(path, transcribe=False)
        self.assertEqual(len(report["shots"]["cuts"]), 1, report["shots"]["cuts"])
        self.assertAlmostEqual(report["shots"]["cuts"][0], info["cuts"][0], delta=.35)
        self.assertEqual(report["transitions"]["counts"], {"wipe": 1})
        self.assertEqual(report["camera"]["per_shot"], ["still", "still"], "a wipe is not a camera move")
        fields, _, limits = sr.map_fields(report)
        self.assertEqual(fields["scenes"]["transitions"], ["cut", "wipe"])
        self.assertEqual(limits, [], "the renderer has wipes")
        # The colour detector adds only what the scene score missed: a hard cut is never counted twice.
        self.assertEqual(sr.merge_cuts([2.0, 4.5], [1.7, 4.4, 7.0], 9.0), [2.0, 4.5, 7.0])

    def test_not_a_video(self):
        bad = CLIPS / "note.mp4"
        bad.write_text("not a video", encoding="utf-8")
        with self.assertRaises((sr.ReferenceError, RuntimeError)):
            sr.analyse(bad)

    def test_mapping_to_pack_fields(self):
        _, _, report, _, _ = analysed()
        fields, matched, limits = sr.map_fields(report)
        data = store.validate({"name": "Mapped", "base": "flat-2d", **fields, "look": {**fields["look"], "outline": 0}})
        self.assertEqual(data["look"]["lighting"], "flat")
        self.assertIsInstance(data["look"]["palette"], dict)
        low, high = data["pacing"]["shot_seconds"]
        self.assertTrue(1.4 <= low <= high <= 2.6, (low, high))
        self.assertTrue(data["captions"]["on"])
        self.assertIn("pan", data["scenes"]["cameras"])
        self.assertEqual(data["scenes"]["transitions"], ["cut"])
        self.assertIn("palette", matched)
        self.assertIn("shot lengths", matched)
        self.assertEqual(limits, [], "a flat drawn clip with bottom captions and cuts fits the kits")
        if report["audio"]["speech"].get("words_per_second"):
            self.assertIn("words per second", matched)
            self.assertEqual(data["pacing"]["words_per_second"], round(max(1.5, min(4, report["audio"]["speech"]["words_per_second"])), 2))
        # Footage, top captions and dissolves are named, not approximated.
        odd = json.loads(json.dumps(report))
        odd["look"]["drawn"] = False
        odd["captions"]["placement"] = "top"
        odd["transitions"]["counts"] = {"cut": 1, "dissolve": 2}
        _, _, limits = sr.map_fields(odd)
        self.assertEqual(len(limits), 3)
        self.assertNotIn("Transcript", sr.measured_text(report))
        self.assertNotIn("cloud", sr.measured_text(report).lower(), "the measurements carry no words of the reference")

    def test_the_reference_names_are_found(self):
        report = {"audio": {"speech": {"transcript": "Hey guys, welcome back to Glimmerverse. I'm Zorblat and today we build. Subscribe."}},
                  "source": {"name": "Pixelworks episode 12.mp4"}}
        names = sr.names_in(report, ["(c) Brightmark Studios"])
        self.assertTrue({"glimmerverse", "zorblat", "pixelworks", "brightmark", "studios"} <= names, names)
        self.assertNotIn("subscribe", names)
        self.assertNotIn("today", names)
        self.assertEqual(sr.names_in({"source": {"name": "reference final clip v2.mp4"}}), set(), "a file name's plain words name nobody")
        self.assertEqual(sr.carried_over(["Zorblat's Lab", "Our own"], names), ["zorblat"])
        # Security review (2026-11-14): a short on-screen mark is protected too, as a word and as the whole mark.
        marks = sr.names_in({}, ["HP", "Q TV"])
        self.assertTrue({"=HP", "=Q", "=TV", "q tv"} <= marks, marks)
        self.assertEqual(sr.carried_over(["HP explains clouds"], marks), ["HP"])
        self.assertIn("q tv", sr.carried_over(["The Q TV way"], marks))
        self.assertEqual(sr.carried_over(["Our own clouds"], marks), [])
        self.assertEqual(sr.carried_over(["a calm style by us"], sr.names_in({}, ["A Channel by Q"])), [], "lower-case words stay usable")
        # Third review (2026-11-14): short capitals inside a longer mark are protected too, common words included.
        made = sr.names_in({}, ["Made by IT", "US Weekly"])
        self.assertTrue({"=IT", "=US", "made by it", "us weekly", "weekly"} <= made, made)
        self.assertEqual(sr.carried_over(["IT explains", "The US way", "it and us"], made), ["IT", "US"])
        # Second review (2026-11-14): a mark that is also a common word is protected as given: IT and US as written
        # (case-sensitive whole words), so "it" and "us" stay usable; a single-word mark like Today in any case.
        marks = sr.names_in({}, ["IT", "US", "Today", "The Verge"])
        self.assertTrue({"=IT", "=US", "today", "the verge", "verge"} <= marks, marks)
        self.assertEqual(sr.carried_over(["IT clouds", "US weather", "Today in clouds", "the verge of rain"], marks),
                         ["IT", "US", "today", "the verge", "verge"])
        self.assertEqual(sr.carried_over(["it is calm for us"], marks), [])
        self.assertNotIn("IT", style_pack_brief._scrub("Like IT, and it.", marks).replace("[a name from the reference]", ""))
        self.assertIn("and it.", style_pack_brief._scrub("Like IT, and it.", marks))

    def test_scorecard(self):
        _, _, report, _, _ = analysed()
        card = sr.scorecard(report, report)
        self.assertEqual([r["measure"] for r in card], ["palette distance", "mean shot length", "words per second", "caption placement"])
        self.assertTrue(card[0]["close"] and card[1]["close"] and card[3]["close"])
        other = json.loads(json.dumps(report))
        other["shots"]["seconds"]["mean"] = 6.0
        other["captions"]["placement"] = "none"
        other["palette"]["colours"] = [{"hex": "#ff00ff", "share": 1.0}]
        other["audio"]["speech"] = {"available": False}
        card = sr.scorecard(report, other, sample_words_per_second=2.6)
        self.assertEqual([r["close"] for r in card][:2] + [card[3]["close"]], [False, False, False])
        self.assertIn("not close", sr.scorecard_text(card))


@unittest.skipUnless(FFMPEG, "FFmpeg is not installed")
class Accounts(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        auth_manager._users = {"users": {}}
        auth_manager._sessions = {}
        auth_manager.create_user("david", "first-password-1", is_admin=True)
        auth_manager.create_user("bea", "second-password-2")
        cls.david, cls.bea = auth_manager.account_id("david"), auth_manager.account_id("bea")

    def setUp(self):
        self._scope = accounts.as_account(self.david)
        self._scope.__enter__()

    def tearDown(self):
        self._scope.__exit__(None, None, None)

    def call(self, name, args, session_id=None, agent_id=None):
        ctx = ToolContext(session_id=session_id or "ref-" + self._testMethodName, agent_id=agent_id, turn_taint=TurnTaint())
        return run(tool_registry._REGISTRY[name].handler(args, ctx))

    def attach(self, name="clip.mp4"):
        """The fixture clip as a chat attachment of the current account, copied into the vault as a chat send does."""
        path, *_ = analysed()
        from core.vault import resolve_vault_dir
        session = "ref-" + self._testMethodName
        folder = Path(resolve_vault_dir()) / ".attachments" / session
        folder.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, folder / name)
        return f".attachments/{session}/{name}", session

    def reference(self):
        relative, session = self.attach()
        out = self.call("style_reference", {"path": relative, "transcribe": bool(SPEECH)}, session_id=session)
        text = text_of(out)
        self.assertIn("Reference report id:", text, text)
        return text.split("Reference report id: ")[1].split(".")[0], out

class Isolation(Accounts):
    def test_an_attachment_is_read_only_in_its_own_account(self):
        path, *_ = analysed()
        staged = attachments.stage_file("clip.mp4", path.read_bytes())
        self.assertEqual(sr.resolve_source(attachment=staged["id"]).name, f"{staged['id']}_clip.mp4")
        with accounts.as_account(self.bea), self.assertRaisesRegex(sr.ReferenceError, "not in this account"):
            sr.resolve_source(attachment=staged["id"])
        with self.assertRaisesRegex(sr.ReferenceError, "give the id of a file attached"):
            sr.resolve_source(attachment="../../etc")

    def test_paths_stay_in_the_persons_own_folders(self):
        relative, session = self.attach()
        self.assertTrue(sr.resolve_source(path=relative, session_id=session).is_file())
        with self.assertRaisesRegex(sr.ReferenceError, "Links are not fetched"):
            sr.resolve_source(path="https://www.youtube.com/watch?v=abc")
        with self.assertRaisesRegex(sr.ReferenceError, "not a video"):
            note = Path(sr.allowed_roots()[0]) / "notes.txt"
            note.write_text("hi", encoding="utf-8")
            sr.resolve_source(path="notes.txt")
        with self.assertRaisesRegex(sr.ReferenceError, "No video file"):
            sr.resolve_source(path="missing.mp4")
        # Outside the person's folders: refused without machine access; Kairos's own data is never read, even with it.
        outside = Path(tempfile.mkdtemp(prefix="ref-outside-")) / "clip.mp4"
        shutil.copyfile(analysed()[0], outside)
        with accounts.as_account(self.bea), self.assertRaisesRegex(sr.ReferenceError, "outside your own folders"):
            sr.resolve_source(path=str(outside))
        self.assertEqual(sr.resolve_source(path=str(outside)), outside.resolve(), "an admin with machine access may read their own file")
        with accounts.as_account(self.bea):
            from core.vault import resolve_vault_dir
            theirs = Path(resolve_vault_dir()) / "theirs.mp4"
            shutil.copyfile(analysed()[0], theirs)
        with self.assertRaisesRegex(sr.ReferenceError, "another account|Kairos's own data"):
            sr.resolve_source(path=str(theirs))
        with self.assertRaisesRegex(sr.ReferenceError, "path"):
            sr.resolve_source(path="clip\x00.mp4")
        # Second review (2026-11-14): one normaliser for the tool and the policy; surrounding spaces, quotes, ~ and
        # drive-relative paths are refused, not quietly cleaned into another file.
        for bad in (" " + str(outside), str(outside) + " ", '"' + str(outside) + '"', "~/clip.mp4", "C:clip.mp4", "file:clip.mp4"):
            self.assertIsNone(sr.clean_path(bad), bad)
            with self.assertRaisesRegex(sr.ReferenceError, "exactly"):
                sr.resolve_source(path=bad)
        self.assertEqual(sr.real_target(str(outside), "C:/elsewhere"), os.path.realpath(str(outside)))

    def test_a_manifest_named_like_a_video_pulls_in_nothing(self):
        # Security review (2026-11-14): a "clip.mp4" that is a DASH manifest (or an HLS playlist or a concat list) naming
        # another account's video must not be opened through it; only plain containers are read, one local file each.
        with accounts.as_account(self.bea):
            theirs = attachments.stage_file("private.mp4", analysed()[0].read_bytes())
            from core.attachments import staged_file_info
            target = Path(staged_file_info(theirs["id"])[0]).as_posix()
        from core.vault import resolve_vault_dir
        manifests = {
            "dash.mp4": f'<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT8S">'
                        f'<Period><AdaptationSet mimeType="video/mp4"><Representation id="1" bandwidth="1000"><BaseURL>file:{target}</BaseURL>'
                        f'</Representation></AdaptationSet></Period></MPD>',
            "hls.mp4": f"#EXTM3U\n#EXT-X-TARGETDURATION:8\n#EXTINF:8,\nfile:{target}\n#EXT-X-ENDLIST\n",
            "concat.mp4": f"ffconcat version 1.0\nfile '{target}'\n"}
        for name, body in manifests.items():
            (Path(resolve_vault_dir()) / name).write_text(body, encoding="utf-8")
            source = sr.resolve_source(path=name)
            with self.subTest(name), self.assertRaisesRegex(sr.ReferenceError, "not a plain video"):
                sr.analyse(source, transcribe=False)
        self.assertEqual(sr.container(analysed()[0]), "mov")

    def test_a_workspace_holding_kairos_data_reaches_no_other_account(self):
        # Security review (2026-11-14): the account-data exclusion holds inside the person's folders too.
        from core.constants import DATA_DIR
        with accounts.as_account(self.bea):
            theirs = attachments.stage_file("private.mp4", analysed()[0].read_bytes())
            from core.attachments import staged_file_info
            target = staged_file_info(theirs["id"])[0]
        relative = os.path.relpath(target, DATA_DIR)
        with patch("core.session_manager.session_manager.get_session", return_value={"workspace_dir": DATA_DIR}):
            with self.assertRaisesRegex(sr.ReferenceError, "another account|Kairos's own data"):
                sr.resolve_source(path=relative, session_id="any")
            with accounts.as_account(self.bea), self.assertRaisesRegex(sr.ReferenceError, "another account|Kairos's own data|outside your own folders"):
                sr.resolve_source(path=os.path.relpath(Path(DATA_DIR) / "vault" / "x.mp4", DATA_DIR), session_id="any")
        # Second review (2026-11-14): the exclusions win over every allowed root. An account whose vault is the data folder
        # itself, or one above it, or another account's vault, still reads nothing of another account's.
        shutil.copyfile(analysed()[0], Path(target).with_name("plain.mp4"))
        for vault in (DATA_DIR, str(Path(DATA_DIR).parent), os.path.dirname(target)):
            with self.subTest(vault=vault), patch("core.vault.chosen_vault_dir", lambda account_id=None, v=vault: v), \
                    patch("core.vault.resolve_vault_dir", lambda v=vault: v):
                with self.assertRaisesRegex(sr.ReferenceError, "another account"):
                    sr.resolve_source(path=target)
                with self.assertRaisesRegex(sr.ReferenceError, "another account"):
                    sr.resolve_source(path=str(Path(target).with_name("plain.mp4")))

    def test_a_picture_too_large_or_too_thin_is_refused(self):
        # Security review (2026-11-14): a 16x4096 video would make 320x81920 analysis frames; both sides are bounded.
        thin = CLIPS / "thin.mp4"
        subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=16x1024:d=1:r=5", "-c:v", "libx264",
                        "-pix_fmt", "yuv420p", str(thin)], check=True, capture_output=True)
        with self.assertRaisesRegex(sr.ReferenceError, "too large or too thin"):
            sr.analyse(thin, transcribe=False)
        # Second review (2026-11-14): the size comes from FFprobe's JSON for the one stream that is decoded, never from log
        # text a file's own metadata can imitate, and every decode maps that same stream.
        spoofed = CLIPS / "spoofed.mp4"
        subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=16x1024:d=1:r=5", "-metadata",
                        "comment=Stream #0:0: Video: h264, 640x360, 30 fps", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(spoofed)],
                       check=True, capture_output=True)
        with self.assertRaisesRegex(sr.ReferenceError, "too large or too thin"):
            sr.analyse(spoofed, transcribe=False)
        two = CLIPS / "two-streams.mp4"
        subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=blue:s=64x64:d=1:r=5", "-f", "lavfi", "-i",
                        "color=c=red:s=16x1024:d=1:r=5", "-map", "0:v", "-map", "1:v", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(two)],
                       check=True, capture_output=True)
        info = sr.probe(two)
        self.assertEqual((info["video"], info["width"], info["height"]), (0, 64, 64))
        self.assertEqual(sr._map(two)[-2:], ["-map", "0:0"], "the decode maps the checked stream")
        self.assertEqual(sr.frames(two, 1.0).shape[1:], (90, 160, 3))
        thin_first = CLIPS / "thin-first.mp4"
        subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=16x1024:d=1:r=5", "-f", "lavfi", "-i",
                        "color=c=blue:s=64x64:d=1:r=5", "-map", "0:v", "-map", "1:v", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(thin_first)],
                       check=True, capture_output=True)
        with self.assertRaisesRegex(sr.ReferenceError, "too large or too thin"):
            sr.analyse(thin_first, transcribe=False)
        # Third review (2026-11-14): a stream that probes small and changes to a thin picture part way through is caught
        # on the decoded frames themselves, and every decode carries the decoder's own pixel limit.
        parts = []
        for name, size in (("small.ts", "64x64"), ("grown.ts", "4096x16")):
            subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=blue:s={size}:d=1:r=10", "-c:v", "libx264",
                            "-pix_fmt", "yuv420p", "-f", "mpegts", str(CLIPS / name)], check=True, capture_output=True)
            parts.append(str(CLIPS / name))
        changing = CLIPS / "changing.mp4"
        subprocess.run([FFMPEG, "-v", "error", "-y", "-i", "concat:" + "|".join(parts), "-c", "copy", str(changing)], check=True, capture_output=True)
        self.assertEqual((sr.probe(changing)["width"], sr.probe(changing)["height"]), (64, 64), "it probes small")
        with self.assertRaisesRegex(sr.ReferenceError, "too large or too thin"):
            sr.analyse(changing, transcribe=False)
        self.assertIn("-max_pixels", sr._input(changing))
        # Fifth review (2026-11-14): FFprobe's own stream discovery carries the same limits.
        seen = []
        real_run = subprocess.run
        def recording(argv, *a, **k):
            seen.append(list(argv))
            return real_run(argv, *a, **k)
        with patch.object(sr.subprocess, "run", recording):
            sr.probe(changing)
        probe_argv = next(a for a in seen if "ffprobe" in Path(a[0]).name.lower())
        for flag in ("-max_pixels", "-protocol_whitelist", "-f"):
            self.assertIn(flag, probe_argv)
        with patch.object(sr, "MAX_PIXELS", 1000), self.assertRaisesRegex(sr.ReferenceError, "too large"):
            sr.probe(changing)

    def test_a_report_belongs_to_its_account(self):
        ref, out = self.reference()
        self.assertEqual(sr.get(ref)["id"], ref)
        self.assertGreaterEqual(len(out.images), 2, "the contact sheet and keyframes come back to look at")
        with accounts.as_account(self.bea):
            with self.assertRaises(LookupError):
                sr.get(ref)
            refused = self.call("style_propose", {"brief": "Like that.", "reference": ref})
            self.assertTrue(text_of(refused).startswith("Not run"), refused)
        with self.assertRaises(LookupError):
            sr.get("../../x")


class Proposing(Accounts):
    CAST = [{"name": "Nell", "kind": "person", "build": "slim",
             "outfit": {"skin": "#f2cfb1", "hair": "#2b1d16", "hair_style": "bob", "top": "#ef8a3c", "top_style": "tee", "detail": "#ffffff",
                        "pants": "#34406b", "shoes": "#4a9fd8", "eyes": "#1d1d1d"},
             "shape": {"head_shape": "round", "head_size": 1.2, "eye_style": "oval", "nose_style": "none", "bottom_style": "skirt"}},
            {"name": "Cog", "kind": "robot", "outfit": {"shell": "#e9edf2", "belly": "#7fc4e8", "screen": "#1f2a3d", "glow": "#7ff0d2",
                                                       "joints": "#5d6b80", "feet": "#f2a03d"},
             "shape": {"head_shape": "dome", "eye_style": "bar", "mouth_style": "grille", "antenna": "twin", "hand_style": "claw"}}]

    def test_marks_are_never_trimmed_and_a_full_list_is_refused(self):
        # Sixth review (2026-11-14): seen_marks was cut to 200, so a later mark was protected once and then lost.
        ref, _ = self.reference()
        sr.remember_marks(ref, [f"Mark {i:04d}" for i in range(250)])
        sr.remember_marks(ref, ["Zorblat"])
        self.assertIn("Zorblat", sr.get(ref)["seen_marks"], "a mark after the 200th is kept")
        with self.assertRaises(ValueError):
            sr.remember_marks(ref, [f"Extra {i:04d}" for i in range(sr.MAX_SEEN_MARKS)])
        self.assertNotIn("Extra 0000", sr.get(ref)["seen_marks"], "a refused batch saves nothing")

    def test_inspired_is_the_default_and_records_what_was_matched(self):
        ref, _ = self.reference()
        out = self.call("style_propose", {"brief": "Make me a style like this video.", "reference": ref, "name": "Cloud facts",
                                          "cast": self.CAST})
        self.assertIn("is a draft", out)
        self.assertIn(f"Made from reference {ref} (inspired)", out)
        self.assertNotIn(sr.EXACT_NOTICE, out, "the rights notice is for an exact match")
        meta = next(m for m in store.list_all() if m["name"] == "Cloud facts")
        record = meta["origin"]["reference"]
        self.assertEqual((meta["origin"]["kind"], record["id"], record["match"], record["notice"]), ("reference", ref, "inspired", False))
        self.assertIn("palette", record["matched"])
        self.assertIn("characters: original designs in the reference's treatment", record["matched"])
        spec = store.spec(meta["id"], 1)
        self.assertIn("From the reference video", spec["director_brief"])
        self.assertNotIn("cloud is made", spec["director_brief"].lower(), "no transcript in the pack")
        self.assertEqual((spec["base"], spec["look"]["outline"]), ("flat-2d", 0))
        self.assertIsInstance(spec["look"]["palette"], dict, "the reference's palette")
        shapes = [cs.spec(e["character"], e["version"]).get("shape") for e in spec["characters"]]
        self.assertEqual(shapes[0]["bottom_style"], "skirt")
        self.assertEqual(shapes[1]["antenna"], "twin")
        # The model's own fields win over the measured ones.
        out = self.call("style_propose", {"brief": "Again, warmer.", "reference": ref, "name": "Cloud facts warm",
                                          "look": {"palette": "paper"}, "pacing": {"words_per_second": 2}})
        spec = store.spec(next(m for m in store.list_all() if m["name"] == "Cloud facts warm")["id"], 1)
        self.assertEqual((spec["look"]["palette"], spec["pacing"]["words_per_second"]), ("paper", 2))
        # A new version of a pack from a reference records it on the version.
        meta = next(m for m in store.list_all() if m["name"] == "Cloud facts")
        out = self.call("style_propose", {"pack_id": meta["id"], "reference": ref, "summary": "Closer to the reference.", "note": "ref"})
        self.assertIn("Version 2 is a draft", out)
        self.assertEqual(store.get(meta["id"])["versions"][1]["reference"]["id"], ref)

    def test_exact_is_requested_and_the_style_stays_inspired_until_the_person_chooses(self):
        # Third review (2026-11-14): no text, quote or chat message makes an exact match. Asking for one makes the version
        # inspired, with Kairos's own characters, and leaves the cast drawn close to the reference waiting for the person.
        ref, _ = self.reference()
        out = self.call("style_propose", {"brief": "Match it exactly.", "reference": ref, "match": "exact", "name": "Exact clouds",
                                          "cast": self.CAST})
        self.assertIn("is a draft", out)
        self.assertIn("waits for the person's own choice", out)
        self.assertNotIn(sr.EXACT_NOTICE, out, "the notice is on the person's card, with the buttons")
        meta = next(m for m in store.list_all() if m["name"] == "Exact clouds")
        self.assertEqual(meta["origin"]["reference"]["match"], "inspired")
        names = sorted(cs.get(e["character"])["name"] for e in store.spec(meta["id"], 1)["characters"])
        self.assertNotIn("Nell", names, "the cast drawn close to the reference is not made yet")
        pending = store.pending_exact(meta)
        self.assertEqual([(p["version"], p["status"], p["notice"]) for p in pending], [(1, "pending", sr.EXACT_NOTICE)])
        self.assertEqual([d["name"] for d in store.version_of(meta, 1)["exact_request"]["designs"]], ["Nell", "Cog"])
        # No tool can choose: no registered tool reaches decide_exact, and a second request only asks again.
        self.assertFalse([n for n in tool_registry._REGISTRY if "exact" in n])
        self.assertTrue(self.call("style_propose", {"brief": "x", "match": "exact"}).startswith("Not run: match: exact needs a reference"))
        self.assertTrue(self.call("style_propose", {"brief": "x", "reference": ref, "match": "copy"}).startswith("Not run: match:"))
    def test_nothing_of_the_references_own_carries_over(self):
        ref, _ = self.reference()
        report = sr.get(ref)
        report["audio"]["speech"]["transcript"] = "Welcome to Glimmerverse, I'm Zorblat and this is how clouds float."
        from core.atomic_io import write_json_atomic
        write_json_atomic(str(sr.folder(ref) / "report.json"), report)
        for args in ({"name": "Glimmerverse clouds"}, {"name": "Our clouds", "summary": "Zorblat explains."},
                     {"name": "Our clouds", "cast": [{**self.CAST[0], "name": "Zorblat"}]},
                     {"name": "Brightmark clouds", "seen_text": ["Brightmark TV"]}, {"name": "HP clouds", "seen_text": ["HP"]}):
            out = self.call("style_propose", {"brief": "Like this.", "reference": ref, **args})
            self.assertTrue(out.startswith("Not run: names:"), out)
        # A name the person wrote in their brief is taken out of the director brief, not kept.
        out = self.call("style_propose", {"brief": "Make it like the Glimmerverse videos.", "reference": ref, "name": "Our clouds"})
        self.assertIn("is a draft", out)
        spec = store.spec(next(m for m in store.list_all() if m["name"] == "Our clouds")["id"], 1)
        self.assertNotIn("Glimmerverse", spec["director_brief"])
        self.assertIn("[a name from the reference]", spec["director_brief"])
        # Second review (2026-11-14): the pack is checked as it will be saved. An existing character given in characters,
        # and a pack update that leaves out the name, cannot keep a name from the reference.
        zorblat = cs.create(cs.starter_flat("round", name="Zorblat"))
        out = self.call("style_propose", {"brief": "Like this.", "reference": ref, "name": "Our clouds again",
                                          "characters": [{"character": zorblat["id"], "version": 1}], "base": "flat-2d"})
        self.assertTrue(out.startswith("Not run: names: the style's a character's name carries zorblat"), out)
        old = store.create(store.default_cast(store.validate({"name": "Glimmerverse facts", "base": "flat-2d", "look": {"outline": 0},
                                                              "director_brief": "Facts."}), by="test"))
        for args in ({"pack_id": old["id"], "summary": "Calmer."}, {"duplicate_of": old["id"], "summary": "Calmer."}):
            before = len(store.list_all())
            out = self.call("style_propose", {"reference": ref, **args})
            self.assertTrue(out.startswith("Not run: names: the style's name carries glimmerverse"), out)
            self.assertEqual(len(store.list_all()), before, "nothing is made")
        self.assertEqual(len(store.get(old["id"])["versions"]), 1)
        out = self.call("style_propose", {"reference": ref, "pack_id": old["id"], "name": "Our facts", "summary": "Calmer.",
                                          "seen_text": ["Kappa Studio"]})
        self.assertIn("Version 2 is a draft", out)
        # Third review (2026-11-14): a later change without `reference` is still held to the reference's names and to the
        # marks named for it before (kept with the report), for updates and duplicates alike.
        self.assertIn("Kappa Studio", sr.get(ref)["seen_marks"])
        for args in ({"pack_id": old["id"], "name": "Glimmerverse again"}, {"pack_id": old["id"], "summary": "Kappa explains."},
                     {"duplicate_of": old["id"], "name": "Kappa facts"}):
            out = self.call("style_propose", args)
            self.assertTrue(out.startswith("Not run: names:"), out)
        out = self.call("style_propose", {"pack_id": old["id"], "summary": "Calmer still.", "brief": "Like Glimmerverse, calmer."})
        self.assertIn("Version 3 is a draft", out)
        self.assertNotIn("Glimmerverse", store.spec(old["id"], 3)["director_brief"])

    def test_the_tools_ask_like_the_other_style_tools(self):
        spec = tool_registry._REGISTRY["style_reference"]
        self.assertEqual((spec.effect, spec.agent_only, spec.admin_only, spec.surfaces), ("write", False, False, tool_registry.ALL))
        self.assertEqual(bot_policy.classify("style_reference", {}).kind, bot_policy.classify("character_make", {}).kind)
        self.assertIsNotNone(bot_policy.internal_tool_problem("style_reference"), "a team cannot make the file-reading tool internal")
        self.assertIsNotNone(bot_policy.internal_tool_problem("style_sample"))
        self.assertNotIn("style_reference", bot_policy.CONTENT_STUDIO_INTERNAL_TOOLS)
        for name in ("style_propose", "content_studio_propose_style_pack"):
            props = tool_registry._REGISTRY[name].schema["properties"]
            self.assertTrue({"reference", "match", "seen_text"} <= set(props), name)
            self.assertNotIn("asked", props, "no quote of the person's words decides anything")
            self.assertIn("exact", tool_registry._REGISTRY[name].description)
        self.assertIn("Links are not fetched", spec.description)
        # Review of the full run: importing core.video_tools first must not loop through the Content Studio tools.
        fresh = subprocess.run([sys.executable, "-B", "-c", "import core.video_tools"], cwd=ROOT, capture_output=True, text=True,
                               env={**os.environ, "PYTHONPATH": str(ROOT)})
        self.assertEqual(fresh.returncode, 0, fresh.stderr[-600:])

    def test_the_producer_proposes_from_a_reference(self):
        ref, _ = self.reference()
        from services.agent_service import agent_service
        bot = {"id": "bot-producer", "name": "Producer"}
        with patch.object(agent_service, "get", return_value=bot), \
                patch("core.bot_content_studio_tools.team.role_of", return_value="producer"):
            out = self.call("content_studio_propose_style_pack", {"brief": "Like the video.", "reference": ref, "name": "Team clouds"},
                            agent_id="bot-producer")
        self.assertIn("is a draft", out)
        self.assertIn(f"Made from reference {ref} (inspired)", out)
        meta = next(m for m in store.list_all() if m["name"] == "Team clouds")
        self.assertEqual(meta["origin"]["kind"], "reference")


class ExactChoice(Accounts):
    """The person's choice on an exact match, only through the app's route (third review, 2026-11-14)."""
    def client(self, name="david", password="first-password-1"):
        from fastapi.testclient import TestClient
        client = TestClient(kairos.app)
        self.assertEqual(client.post("/api/auth/login", json={"username": name, "password": password}).status_code, 200)
        return client

    def requested(self, name):
        ref, _ = self.reference()
        self.call("style_propose", {"brief": "Match it exactly.", "reference": ref, "match": "exact", "name": name,
                                    "cast": Proposing.CAST})
        return next(m for m in store.list_all() if m["name"] == name), ref

    APP = {"Origin": "http://testserver", "X-Kairos-Exact": "1"}
    SECRET = "desktop-secret-for-exact"

    def setUp(self):
        super().setUp()
        from routes import bot_approval_routes
        patcher = patch.object(bot_approval_routes, "DESKTOP_SECRET", self.SECRET)
        patcher.start()
        self.addCleanup(patcher.stop)

    def nonce(self, client, pack_id, version=1):
        listed = client.get(f"/api/style-packs/{pack_id}").json()
        return next(v for v in listed["versions"] if v["version"] == version)["exact_request"]["nonce"]

    def shell(self, pack_id, choice, version, nonce, headers=None, host="127.0.0.1"):
        """What the desktop shell's main process sends after its own prompt (electron/exact-choice.js)."""
        from fastapi.testclient import TestClient
        return TestClient(kairos.app, client=(host, 5)).post(
            "/api/style-packs/internal/exact-choice", json={"pack_id": pack_id, "version": version, "choice": choice, "nonce": nonce},
            headers={"X-Kairos-Desktop": self.SECRET} if headers is None else headers)

    def choose(self, client, pack_id, choice, version=1, headers=None, nonce=None):
        """The desktop card's click: the person's app reads the card's one-time code, the shell sends the choice."""
        return self.shell(pack_id, choice, version, nonce or self.nonce(client, pack_id, version), headers)

    def test_match_exactly_makes_the_exact_version_and_records_the_grant(self):
        meta, ref = self.requested("Chosen clouds")
        client = self.client()
        listed = client.get(f"/api/style-packs/{meta['id']}").json()
        self.assertNotIn("designs", listed["versions"][0]["exact_request"], "the held designs stay on the desktop's side")
        r = self.choose(client, meta["id"], "exact")
        self.assertEqual(r.status_code, 200, r.text)
        meta = store.get(meta["id"])
        self.assertEqual(len(meta["versions"]), 2)
        record = meta["versions"][1]["reference"]
        self.assertEqual((record["id"], record["match"], record["notice"]), (ref, "exact", True))
        self.assertIn("characters, as close as the kits draw", record["matched"])
        grant = meta["origin"]["exact_grants"][0]
        self.assertEqual((grant["version"], grant["from_version"], grant["by"], grant["surface"]), (2, 1, "david", "desktop"))
        self.assertEqual(meta["versions"][1]["exact_grant"], grant)
        self.assertEqual(meta["versions"][0]["exact_request"]["status"], "granted")
        cast = store.spec(meta["id"], 2)["characters"]
        specs = [cs.spec(e["character"], e["version"]) for e in cast]
        self.assertEqual(sorted(x["name"] for x in specs), ["Cog", "Nell"])
        self.assertEqual(next(x for x in specs if x["name"] == "Nell")["shape"]["bottom_style"], "skirt")
        self.assertEqual(self.choose(client, meta["id"], "exact", nonce="x" * 32).status_code, 409, "a choice is made once")
        self.assertIn("matched as closely as the kits draw", store.spec(meta["id"], 2)["director_brief"])

    def test_keep_it_original_declines_and_changes_nothing(self):
        meta, _ = self.requested("Original clouds")
        r = self.choose(self.client(), meta["id"], "original")
        self.assertEqual(r.status_code, 200, r.text)
        meta = store.get(meta["id"])
        self.assertEqual((len(meta["versions"]), meta["versions"][0]["exact_request"]["status"]), (1, "declined"))
        self.assertNotIn("exact_grants", meta["origin"])

    def test_only_the_person_in_the_app_can_choose(self):
        meta, _ = self.requested("Guarded clouds")
        path = f"/api/style-packs/{meta['id']}/versions/1/exact-choice"
        from fastapi.testclient import TestClient
        self.assertEqual(TestClient(kairos.app).post(path, json={"choice": "exact", "nonce": "x" * 32}).status_code, 401, "nobody signed in")
        client = self.client()
        with self.assertRaises(ValueError):
            store.decide_exact(meta["id"], 1, "exact", "a bot", "routine")
        # Fifth review (2026-11-14): headers are not a person. A client holding the session (the app's own page, the
        # accounts-enabled terminal, anything with the cookie) cannot grant over HTTP, whatever headers or origin it sends.
        from core import cli_access
        self.assertFalse(cli_access.token_route_allowed(path), "a terminal token never reaches the choice")
        for headers in (self.APP, {**self.APP, "Origin": "http://localhost:9999"}, {}, {cli_access.HEADER: "x"}):
            r = client.post(path, json={"choice": "exact", "nonce": self.nonce(client, meta["id"])}, headers=headers)
            self.assertEqual(r.status_code, 403, headers)
        # The desktop's way in is the shell's own secret: without it, with a wrong one, with a model's tool token, or from
        # another computer, nothing happens.
        nonce = self.nonce(client, meta["id"])
        self.assertEqual(self.shell(meta["id"], "exact", 1, nonce, headers={}).status_code, 404)
        self.assertEqual(self.shell(meta["id"], "exact", 1, nonce, headers={"X-Kairos-Desktop": "wrong"}).status_code, 404)
        self.assertEqual(self.shell(meta["id"], "exact", 1, nonce, headers={"X-Kairos-Desktop": self.SECRET, "X-JARVIS-Tool-Token": "t"}).status_code, 403)
        self.assertEqual(self.shell(meta["id"], "exact", 1, nonce, host="10.1.1.1").status_code, 403)
        # Codes: another pack's, an expired one, a reused one.
        from routes import style_pack_routes
        other, _ = self.requested("Other guarded clouds")
        self.assertEqual(self.choose(client, meta["id"], "exact", nonce=self.nonce(client, other["id"])).status_code, 409, "another pack's code")
        old = self.nonce(client, meta["id"])
        import time as _time
        later = _time.time() + style_pack_routes.NONCE_SECONDS + 5
        with patch.object(_time, "time", return_value=later):
            self.assertEqual(self.choose(client, meta["id"], "exact", nonce=old).status_code, 409, "an expired code")
        self.assertEqual(store.pending_exact(store.get(meta["id"]))[0]["status"], "pending", "still waiting for the person")
        # A code issued to one account's person cannot be used in another's (the shell acts as whoever the code was for).
        bea = self.client("bea", "second-password-2")
        self.assertEqual(bea.get(f"/api/style-packs/{meta['id']}").status_code, 404, "another account cannot see it")
        # The paired iPhone app signs in with its own token (no page, terminal or tool holds it): JSON and the card's code,
        # recorded as the phone; the code is used once.
        nonce = self.nonce(client, meta["id"])
        with patch.object(style_pack_routes, "phone_device", return_value={"id": "phone-1"}):
            r = client.post(path, json={"choice": "exact", "nonce": nonce})
            self.assertEqual(r.status_code, 200, r.text)
            self.assertEqual(client.post(path, json={"choice": "exact", "nonce": nonce}).status_code, 409, "used once")
        self.assertEqual(store.get(meta["id"])["origin"]["exact_grants"][0]["surface"], "phone")

    def test_the_exact_version_is_made_from_the_chosen_version_itself(self):
        # Fourth review (2026-11-14): a bot's later version does not leak into the exact one, and only the newest request
        # can be chosen; from_version says which version it came from.
        meta, _ = self.requested("Snapshot clouds")
        store.new_version(meta["id"], {"summary": "A bot changed this later."}, by="bot")
        client = self.client()
        r = self.choose(client, meta["id"], "exact")
        self.assertEqual(r.status_code, 200, r.text)
        meta = store.get(meta["id"])
        self.assertEqual(store.spec(meta["id"], 3)["summary"], store.spec(meta["id"], 1)["summary"], "a snapshot of version 1")
        self.assertEqual(meta["origin"]["exact_grants"][0]["from_version"], 1)
        two, _ = self.requested("Two requests")
        ref = store.reference_of(two, 1)["id"]
        self.call("style_propose", {"pack_id": two["id"], "reference": ref, "match": "exact", "summary": "Again.", "cast": Proposing.CAST})
        self.assertEqual([p["version"] for p in store.pending_exact(store.get(two["id"]))], [1, 2])
        self.assertEqual(self.choose(client, two["id"], "exact", version=1).status_code, 409, "only the newest request")
        self.assertEqual(self.choose(client, two["id"], "exact", version=2).status_code, 200)
        self.assertEqual(store.get(two["id"])["origin"]["exact_grants"][0]["from_version"], 2)

    def test_held_designs_are_checked_when_asked_and_when_made(self):
        ref, _ = self.reference()
        from core.atomic_io import write_json_atomic
        report = sr.get(ref)
        report["audio"]["speech"]["transcript"] = "Welcome to Glimmerverse, I'm Zorblat."
        write_json_atomic(str(sr.folder(ref) / "report.json"), report)
        held = [dict(Proposing.CAST[0], name="Zorblat")]
        out = self.call("style_propose", {"brief": "Exact.", "reference": ref, "match": "exact", "name": "Held one", "cast": held})
        self.assertTrue(out.startswith("Not run: names:"), out)
        self.call("style_propose", {"brief": "Exact.", "reference": ref, "match": "exact", "name": "Held two",
                                    "cast": [dict(Proposing.CAST[0], name="Pella")]})
        meta = next(m for m in store.list_all() if m["name"] == "Held two")
        sr.remember_marks(ref, ["Pella TV"])           # a mark named after the request
        r = self.choose(self.client(), meta["id"], "exact")
        self.assertEqual(r.status_code, 422, r.text)
        self.assertEqual(store.pending_exact(store.get(meta["id"]))[0]["status"], "pending", "nothing made")

    def test_every_write_path_holds_the_protection(self):
        meta, ref = self.requested("Protected clouds")
        from core.atomic_io import write_json_atomic
        report = sr.get(ref)
        report["audio"]["speech"]["transcript"] = "Welcome to Glimmerverse, I'm Zorblat."
        write_json_atomic(str(sr.folder(ref) / "report.json"), report)
        client = self.client()
        r = client.post(f"/api/style-packs/{meta['id']}/versions", json={"changes": {"name": "Glimmerverse clouds"}})
        self.assertEqual(r.status_code, 422, r.text)
        with self.assertRaisesRegex(ValueError, "names:"):
            store.new_version(meta["id"], {"summary": "Zorblat explains."})
        with self.assertRaisesRegex(ValueError, "names:"):
            store.duplicate(meta["id"], name="Glimmerverse copy")
        copy_meta = store.duplicate(meta["id"], name="Our copy")
        self.assertIn(ref, copy_meta["origin"]["references"], "a duplicate carries the reference")
        with self.assertRaisesRegex(ValueError, "names:"):
            store.new_version(copy_meta["id"], {"name": "Zorblat copy"})

    def test_no_reference_protection_is_dropped(self):
        # Fifth review (2026-11-14): a pack carrying more than 20 references keeps every one's protection, through a
        # duplicate and its later versions.
        ref, _ = self.reference()
        base = sr.get(ref)
        ids = []
        for n in range(25):
            report = json.loads(json.dumps(base))
            report["audio"]["speech"]["transcript"] = f"Welcome to Brandname{chr(97 + n)}x and friends."
            ids.append(sr.save(report, [], b"")["id"])
        made = store.create(store.default_cast(store.validate({"name": "Many references", "base": "flat-2d", "look": {"outline": 0}}), by="t"),
                            origin={"kind": "duplicate", "references": ids})
        self.assertEqual(made["origin"]["references"], ids)
        copy_meta = store.duplicate(made["id"], name="Many copy")
        self.assertEqual(set(ids) <= set(copy_meta["origin"]["references"]), True)
        with self.assertRaisesRegex(ValueError, "names:"):
            store.new_version(copy_meta["id"], {"name": "Brandnameyx clouds"})          # the 25th reference's name

    def test_a_bot_run_only_requests(self):
        ref, _ = self.reference()
        from services.agent_service import agent_service
        with patch.object(agent_service, "get", return_value={"id": "bot-producer", "name": "Producer"}), \
                patch("core.bot_content_studio_tools.team.role_of", return_value="producer"):
            out = self.call("content_studio_propose_style_pack", {"brief": "Like the video.", "reference": ref, "match": "exact",
                                                                  "name": "Team exact"}, agent_id="bot-producer")
        self.assertIn("waits for the person's own choice", out)
        meta = next(m for m in store.list_all() if m["name"] == "Team exact")
        self.assertEqual((meta["origin"]["reference"]["match"], store.pending_exact(meta)[0]["status"]), ("inspired", "pending"))


class Scorecard(Accounts):
    def test_a_sample_is_compared_with_its_reference(self):
        ref, _ = self.reference()
        path, *_ = analysed()
        project = {"beats": [{"say": "one two three four five six", "spoken": {"seconds": 2.0}}]}
        card = style_pack_sample.compare_with_reference({"id": ref, "match": "exact"}, path, project)
        self.assertEqual((card["reference"], card["match"], card["of"]), (ref, "exact", 4))
        self.assertGreaterEqual(card["close"], 3, card)
        line = style_pack_sample.scorecard_line({"scorecard": card})
        self.assertIn("measures came close to the reference (exact)", line)
        self.assertIn("palette distance", line)
        broken = style_pack_sample.compare_with_reference({"id": "abcdefabcdef"}, path, project)
        self.assertIn("error", broken)
        self.assertIn("could not be compared", style_pack_sample.scorecard_line({"scorecard": broken}))
        self.assertEqual(style_pack_sample._script_pace(project), 3.0)
        self.assertEqual(style_pack_sample.scorecard_line({}), "")

    def test_the_sample_reply_carries_the_scorecard(self):
        ref, _ = self.reference()
        self.call("style_propose", {"brief": "Like this.", "reference": ref, "name": "Scored"})
        meta = next(m for m in store.list_all() if m["name"] == "Scored")
        self.assertEqual(store.reference_of(meta, 1)["id"], ref)
        card = {"reference": ref, "match": "inspired", "close": 2, "of": 4, "rows": sr.scorecard(sr.get(ref), sr.get(ref))}

        async def made(pack_id, version, owner, by=""):
            return {**store.submit(pack_id, version, {"seconds": 24, "notes": [], "scorecard": card}), "step": "sample"}
        with patch.object(style_pack_sample, "make", made):
            out = self.call("style_sample", {"pack_id": meta["id"], "version": 1})
        self.assertIn("2 of 4 measures came close", text_of(out))
        self.assertEqual(store.get(meta["id"])["versions"][0]["sample"]["scorecard"]["of"], 4, "the scorecard is kept on the pack")


class Pacing(unittest.TestCase):
    """The sample follows its pack's pacing: shot lengths cut the script, words a second set the narrator's speed."""
    @classmethod
    def setUpClass(cls):
        cls.cast = [{"character": cs.create(cs.starter_flat(f, name=f"Pace {f}"))["id"], "version": 1} for f in ("round", "square")]

    def pack(self, **changes):
        return store.validate({**store.STARTER, "characters": self.cast, **changes})

    def test_a_pack_that_fits_keeps_its_script(self):
        data = self.pack()
        beats = style_pack_sample.beats(data)
        self.assertEqual([b["id"] for b in beats], ["hook", "closer", "tilt", "toward", "days", "winter", "end"], "the starter's sample is unchanged")
        self.assertEqual(style_pack_sample.narrator_speed(data), 1)
        self.assertNotIn("speed", style_pack_sample.project_options(data, "c" * 12, 1)["narration"])

    def test_short_shots_cut_the_script_and_speed_the_narrator(self):
        data = self.pack(pacing={"words_per_second": 3.45, "shot_seconds": [1.6, 2.4], "hook_seconds": 2.5}, voice={"speed": 1.33})
        speed = style_pack_sample.narrator_speed(data)
        self.assertEqual(speed, 1.33)
        beats = style_pack_sample.beats(data)
        spoken = [b for b in beats if b.get("say")]
        self.assertGreater(len(spoken), 9)
        # Shots are cut only between sentences or clauses: every caption is whole, and a shot past the pack's length is
        # one clause too long to cut.
        from core import video_store
        low, high = data["pacing"]["shot_seconds"]
        for b in spoken:
            self.assertRegex(b["say"], r"[.,?!;:]$", "a caption ends a sentence or a clause")
            if not low - .5 <= style_pack_sample._shot(len(b["say"].split()), speed) <= high + .5:
                self.assertEqual(len(re.split(r"(?<=[,;:.?!])\s+", b["say"])), 1, b["say"])
        self.assertEqual(" ".join(b["say"] for b in spoken).split(),
                         " ".join(b["say"] for b in style_pack_sample.beats(self.pack()) if b.get("say")).split(), "the same words")
        self.assertEqual(beats[-1]["kind"], "end")
        self.assertEqual(len({b["id"] for b in beats}), len(beats))
        settings = [b["scene"]["setting"] for b in spoken]
        self.assertTrue(all(x != y for x, y in zip(settings, settings[1:])), "each shot its own place: " + str(settings))
        options = style_pack_sample.project_options(data, "c" * 12, 1)
        self.assertEqual(options["narration"]["speed"], 1.33)
        from core import video_store
        project = video_store.create("Paced", owner="test", beats=beats, **{k: v for k, v in options.items() if k != "style_pack"})
        self.assertEqual(video_store.beat_voice(project, project["beats"][0])["speed"], 1.33)
        self.assertLessEqual(len(style_pack_store_rule_strays(project, data)), 2, "only the one-clause shots run long")
        # Without a voice speed the narrator keeps Kokoro's own pace; a speed is kept inside Kokoro's range.
        self.assertEqual(style_pack_sample.narrator_speed(self.pack(pacing={"words_per_second": 4})), 1)
        from core import video_narration
        self.assertEqual(sr.voice_speed({"audio": {"speech": {"words_per_second": video_narration.KOKORO_PACE}}}), 1)
        self.assertEqual(sr.voice_speed({"audio": {"speech": {"words_per_second": 9}}}), cs.VOICE_SPEED[1])
        with self.assertRaisesRegex(ValueError, "narration.speed"):
            video_store.create("Too fast", look="nordic", owner="test", beats=[{"id": "a", "kind": "title", "text": "Hi", "say": "Hello there."}], narration={"voice": "af_heart", "speed": 2})
        with self.assertRaisesRegex(ValueError, "voice.speed"):
            self.pack(voice={"speed": 3})
        self.assertNotIn("speed", self.pack(voice={"speed": 1})["voice"], "speed 1 is the default and is not stored")

    @unittest.skipUnless(FFMPEG, "FFmpeg is not installed")
    def test_the_reference_sets_the_voice_speed(self):
        _, _, report, _, _ = analysed()
        fields, matched, _ = sr.map_fields(report)
        if report["audio"]["speech"].get("words_per_second"):
            self.assertEqual(fields["voice"]["speed"], sr.voice_speed(report))
            self.assertIn("voice speed", matched)


def style_pack_store_rule_strays(project, data):
    """The render notes' pacing complaints about a sample before it is spoken (its lengths estimated)."""
    return [n for n in store.rule_notes(project, data) if "keeps shots" in n or "hook" in n]


class Shapes(unittest.TestCase):
    def test_old_specs_are_unchanged(self):
        for family in cs.FAMILIES:
            spec = cs.starter_flat(family)
            self.assertNotIn("shape", spec)
            self.assertEqual(cs.validate(spec), spec)
            explicit = cs.validate({**spec, "shape": cs.shape_defaults(spec["kind"])})
            self.assertEqual(explicit, spec, "a shape at its defaults is the original kit")

    def test_shape_fields_are_checked_and_scale_the_proportions(self):
        spec = cs.starter_flat("round", shape={"head_size": 1.25, "limb_thickness": .7, "head_shape": "square"})
        self.assertEqual(spec["shape"], {"head_shape": "square", "head_size": 1.25, "limb_thickness": .7})
        base = cs.FLAT_PROPORTIONS["person"]["average"]
        self.assertAlmostEqual(spec["proportions"]["head"], base["head"] * 1.25, 4)
        self.assertAlmostEqual(spec["proportions"]["limb_width"], base["limb_width"] * .7, 4)
        for change, field in (({"eye_style": "star"}, "shape.eye_style"), ({"antenna": "twin"}, "shape.antenna"),
                              ({"head_size": 3}, "shape.head_size"), ({"head_size": True}, "shape.head_size")):
            with self.subTest(change), self.assertRaisesRegex(ValueError, "^" + field.replace(".", r"\.")):
                cs.starter_flat("round", shape=change)
        with self.assertRaisesRegex(ValueError, "^shape:"):
            cs.starter("round", shape={})
        robot = cs.starter_flat("square", shape={"eye_style": "bar", "mouth_style": "grille", "body_shape": "barrel"})
        self.assertEqual(robot["shape"]["body_shape"], "barrel")
        for hair in ("afro", "ponytail", "spiky", "bob"):
            self.assertEqual(cs.starter_flat("round", outfit={"hair_style": hair})["outfit"]["hair_style"], hair)
        # A change merges into the shape; the version check sees no change when nothing moved.
        merged = cs.merged(spec, {"shape": {"eye_style": "none"}})
        self.assertEqual(merged["shape"]["eye_style"], "none")
        self.assertEqual(merged["shape"]["head_size"], 1.25)

    def test_the_checks_follow_the_shape(self):
        for spec in (cs.starter_flat("round", shape={"head_size": 1.3}), cs.starter_flat("square", shape={"head_size": .8})):
            centre, body = character_checks.flat_body(spec, 1000)
            plain = character_checks.flat_body(cs.starter_flat(spec["family"]), 1000)
            self.assertNotEqual(round(centre, 3), round(plain[0], 3), "a bigger or smaller head moves the body")

    @unittest.skipUnless(NODE, "node is not installed")
    def test_the_javascript_geometry_matches_the_checks(self):
        specs = [cs.starter_flat("round", shape={"head_size": s, "limb_thickness": t, "head_shape": h})
                 for s, t, h in ((1.3, .7, "round"), (.85, 1.5, "oval"), (1.1, 1, "square"))]
        specs.append(cs.starter_flat("square", shape={"head_size": 1.2, "head_shape": "dome", "limb_thickness": 1.4}))
        code = ("import { flatGeometry } from './static/motion/flatpeople.js';"
                f"const specs = {json.dumps(specs)};"
                "console.log(JSON.stringify(specs.map(s => { const g = flatGeometry(s, 1000); return [g.bodyCY, g.bodyH]; })));")
        out = subprocess.run([NODE, "--input-type=module", "-e", code], capture_output=True, text=True, check=True, cwd=ROOT).stdout
        for spec, (cy, h) in zip(specs, json.loads(out)):
            centre, body_h = character_checks.flat_body(spec, 1000)
            self.assertAlmostEqual(cy, centre, 6)
            self.assertAlmostEqual(h, body_h, 6)


class StudioShapes(Accounts):
    def test_studio_changes_a_flat_characters_shape(self):
        from fastapi.testclient import TestClient
        client = TestClient(kairos.app)
        self.assertEqual(client.post("/api/auth/login", json={"username": "david", "password": "first-password-1"}).status_code, 200)
        r = client.post("/api/characters", json={"form": "flat", "family": "round", "name": "Shape Mara"})
        self.assertEqual(r.status_code, 200, r.text)
        cid = r.json()["id"]
        r = client.post(f"/api/characters/{cid}/versions", json={"changes": {"shape": {"head_shape": "round", "head_size": 1.2},
                                                                              "outfit": {"hair_style": "afro"}}, "note": "rounder"})
        self.assertEqual(r.status_code, 200, r.text)
        spec = client.get(f"/api/characters/{cid}").json()["spec"]
        self.assertEqual((spec["shape"], spec["outfit"]["hair_style"]), ({"head_shape": "round", "head_size": 1.2}, "afro"))
        r = client.post(f"/api/characters/{cid}/versions", json={"changes": {"shape": {"eye_style": "star"}}})
        self.assertEqual(r.status_code, 422, r.text)


if __name__ == "__main__":
    unittest.main()
