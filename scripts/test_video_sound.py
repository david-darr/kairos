"""Sound designed to picture (core/video_sound.py): the plan, the beds, the sounds on the cuts, the score and the mix.

Nothing here is listened to. Every claim is a measurement: times, levels, spectra, and the encoder's loudness."""
import hashlib
import math
import os
from pathlib import Path
import subprocess
import sys
import time
import types
import unittest
import wave

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
fixture = TestDataDirectory(prefix="video-sound-test-")
os.environ["JARVIS_DATA_DIR"] = fixture.name
import numpy as np
from core import ffmpeg_tools, video_audio, video_narration, video_sound, video_store

SR = 48000
BASE = "8cbac835"          # the commit this work started from: the soundtrack "before"


def project(beats=None, **changes):
    return {"id": "012345abcdef", "title": "A short film", "look": "sport", "bpm": 120, "fps": 30, "aspects": ["16:9"],
            "beats": beats or [{"id": "hook", "kind": "title", "bars": 1, "text": "Start here"},
                               {"id": "end", "kind": "end", "bars": 1, "text": "Try it now"}],
            "music": {"mood": "energetic", "volume": .7}, **changes}


def shot(name, bars=2.5, **sound):
    beat = {"id": name, "kind": "statement", "bars": bars, "text": name}
    if sound:
        beat["sound"] = sound
    return beat


def film(**changes):
    """Seven shots, 36 s: every sound class of a cut, five beds, an event and a marked shot."""
    beats = [shot("mist", 2.5, ambience="wind", level=.6, transition="dissolve"),
             shot("peaks", 3, ambience="wind", level=.9, transition="match"),
             shot("clouds", 2.5, ambience="rain", level=.7, transition="particles", events=[{"t": 2.0, "kind": "boom", "level": .5}]),
             shot("galaxy", 3, ambience="space", level=.7, mark=True, transition="zoom"),
             shot("eye", 2, ambience="room", level=.4, transition="whip"),
             shot("river", 3, ambience="river", level=.7, transition="fade"),
             shot("wordmark", 2)]
    return project(beats, **{"music": {"mood": "cinematic", "volume": .7}, **changes})


def rms(x):
    return float(np.sqrt(np.mean(np.asarray(x, dtype=np.float64) ** 2))) if len(x) else 0.


def db(x):
    return 20 * math.log10(max(float(x), 1e-12))


def loudest(mono, window=.02):
    """The time (seconds) of the loudest `window` of a mono signal: measured apart from video_sound.peak (10 ms)."""
    w = int(window * SR)
    power = np.cumsum(np.concatenate(([0.], mono.astype(np.float64) ** 2)))
    return (int(np.argmax(power[w:] - power[:-w])) + w / 2) / SR


def fake_voice(text, voice, speed=1.):
    """Kokoro's synthesize -> 24 kHz PCM16: a tone a quarter second a word."""
    t = np.arange(int(.25 * len(text.split()) * 24000)) / 24000
    return (np.sin(2 * np.pi * 220 * t) * .3 * 32767).astype("<i2").tobytes()


def narrated_film(mood="cinematic", sound=True):
    lines = ["Rain begins as dust and cold air high above the hills.", "It falls for a long time before anyone hears it.",
             "Then the river takes it, and carries it down to the sea.", "And the sky starts again."]
    beds = [{"ambience": "wind"}, {"ambience": "rain", "level": .7}, {"ambience": "river", "mark": True}, {"ambience": "none"}]
    beats = [{"id": f"s{i}", "kind": "statement", "text": "Rain", "say": line, **({"sound": beds[i]} if sound else {})}
             for i, line in enumerate(lines)]
    made = video_store.create("Rain", look="sport", beats=beats, owner="alice", chat_key_="chat-alice",
                              music={"mood": mood, "volume": .7}, narration={"voice": "af_heart", "captions": True})
    return video_narration.prepare(made["id"], fake_voice)


def before():
    """core/video_audio.py as it was at BASE, loaded from git beside the current one; None when git cannot give it."""
    try:
        source = subprocess.run(["git", "show", f"{BASE}:core/video_audio.py"], cwd=str(ROOT), capture_output=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if source.returncode:
        return None
    module = types.ModuleType("video_audio_before")
    exec(compile(source.stdout.decode("utf-8"), "video_audio_before.py", "exec"), module.__dict__)
    return module


class PlanTests(unittest.TestCase):
    def test_cue_points_come_from_the_timeline(self):
        p = video_store.validate(film())
        plan = video_sound.plan(p)
        self.assertEqual(plan["seconds"], 36.0)
        self.assertEqual([(c["t"], c["frame"], c["beat"], c["sound"]) for c in plan["cues"]], [
            (0.0, 0, "mist", "start"), (5.0, 150, "peaks", "dissolve"), (11.0, 330, "clouds", "match"),
            (16.0, 480, "galaxy", "particles"), (22.0, 660, "eye", "zoom"), (26.0, 780, "river", "whip"),
            (32.0, 960, "wordmark", "fade")])
        self.assertEqual([(b["beat"], b["ambience"], b["level"]) for b in plan["beds"]], [
            ("mist", "wind", .6), ("peaks", "wind", .9), ("clouds", "rain", .7), ("galaxy", "space", .7), ("eye", "room", .4),
            ("river", "river", .7), ("wordmark", "none", .5)])
        self.assertEqual(plan["events"], [{"t": 13.0, "kind": "boom", "level": .5, "beat": "clouds"}])
        self.assertEqual(plan["marks"], [16.0])
        self.assertEqual([(f["t"], f["seconds"]) for f in plan["crossfades"]],
                         [(5.0, 1.4), (11.0, .12), (16.0, 1.0), (22.0, .35), (26.0, .25), (32.0, 1.2)])

    def test_the_cut_frame_follows_the_frame_rate_and_the_narration(self):
        p = video_store.validate(film(fps=60, bpm=96))
        plan = video_sound.plan(p)
        for cue in plan["cues"]:
            self.assertEqual(cue["frame"], math.ceil(cue["t"] * 60 - 1e-7))
            self.assertLess(abs(cue["frame"] / 60 - cue["t"]), 1 / 60)
        saved = narrated_film()
        starts, at = [], 0.
        for b in saved["beats"]:
            starts.append(at)
            at += b["seconds"]
        self.assertEqual([c["t"] for c in video_sound.plan(saved)["cues"]], starts, "a narrated cut is where the measured line ends")

    def test_a_picture_transition_has_its_sound_and_sound_can_override_it(self):
        self.assertEqual([video_sound.sound_of(n) for n in ("cut", "whip", "zoom", "flip", "wipe", "dither", "mosaic")],
                         ["cut", "whip", "zoom", "whip", "whip", "particles", "particles"])
        # The film pack's names, by the word they carry.
        self.assertEqual([video_sound.sound_of(n) for n in ("match-cut", "particle-dissolve", "zoom-blur", "cross-dissolve", "fade-to-black", "new")],
                         ["match", "particles", "zoom", "dissolve", "fade", "cut"])
        beats = [dict(shot("a", 1, ambience="none"), transition="whip"), dict(shot("b", 1), transition="zoom"),
                 dict(shot("c", 1, transition="none"), transition="wipe"), shot("d", 1, transition="fade")]
        plan = video_sound.plan(video_store.validate(project(beats)))
        self.assertEqual([c["sound"] for c in plan["cues"]], ["start", "whip", "zoom", "none", "fade"])
        self.assertTrue(plan["cues"][-1]["end"], "a last shot that fades to black gets its sub hit where the fade begins")
        self.assertEqual(plan["cues"][-1]["t"], 6.5)

    def test_sound_fields_are_checked_and_old_projects_are_left_alone(self):
        old = video_store.validate(project())
        self.assertTrue(all("sound" not in b for b in old["beats"]))
        self.assertFalse(video_sound.designed(old))
        self.assertTrue(video_sound.designed(video_store.validate(project(music={"mood": "cinematic", "volume": .5}))))
        made = video_store.validate(project([shot("a", 1, ambience="rain"), shot("b", 1, mark=False)]))
        self.assertEqual(made["beats"][0]["sound"], {"ambience": "rain", "level": .5, "events": []})
        self.assertEqual(made["beats"][1]["sound"], {"ambience": "none", "level": .5, "events": []})
        self.assertTrue(video_sound.designed(made))
        for sound, path in (({"ambience": "ocean"}, "sound.ambience"), ({"level": 2}, "sound.level"), ({"volume": 1}, "sound.volume"),
                            ({"events": [{"t": 1, "kind": "bang"}]}, "events[0].kind"), ({"events": [{"t": -1, "kind": "pop"}]}, "events[0].t"),
                            ({"events": [{"kind": "pop"}] * 9}, "sound.events"), ({"mark": "yes"}, "sound.mark"),
                            ({"transition": "wipe"}, "sound.transition"), ("rain", "beats[0].sound")):
            with self.assertRaises(ValueError) as caught:
                video_store.validate(project([dict(shot("a", 1), sound=sound)]))
            self.assertIn(path, str(caught.exception))


class BedTests(unittest.TestCase):
    def test_every_bed_is_made_at_its_level_and_is_its_own_sound(self):
        centre = {}
        for kind in video_sound.AMBIENCES[1:]:
            x = video_sound.bed(kind, 22, seed=4)
            self.assertEqual(x.shape, (22 * SR, 2))
            self.assertTrue(np.isfinite(x).all())
            self.assertLess(abs(db(rms(x))), 1.5, f"{kind}: the level table sets it to an RMS of 1")
            self.assertFalse(np.array_equal(x[:, 0], x[:, 1]), f"{kind} is stereo")
            self.assertGreater(float(np.corrcoef(x[:, 0], x[:, 1])[0, 1]), .3, f"{kind} still holds together in mono")
            power = np.abs(np.fft.rfft(x.mean(axis=1).astype(np.float64))) ** 2
            centre[kind] = float((power * np.fft.rfftfreq(len(x), 1 / SR)).sum() / power.sum())
            np.testing.assert_array_equal(x, video_sound.bed(kind, 22, seed=4), f"{kind} is the same for the same seed")
            self.assertFalse(np.array_equal(x, video_sound.bed(kind, 22, seed=5)))
        self.assertLess(centre["space"], 300, "the space hum is a low drone")
        self.assertGreater(centre["rain"], 3000, "rain is mostly hiss and droplets")
        self.assertLess(centre["room"], centre["water"])
        self.assertEqual(len({round(c) for c in centre.values()}), len(centre))

    def test_a_bed_moves_slowly_and_has_no_seam_between_its_pieces(self):
        x = video_sound.bed("wind", 30, seed=2).mean(axis=1)
        level = np.array([db(rms(piece)) for piece in x[:len(x) // 4800 * 4800].reshape(-1, 4800)])
        self.assertGreater(level.max() - level.min(), 6, "wind gusts")
        rain = video_sound.bed("rain", 12, seed=2).mean(axis=1)
        seam = 2 * video_sound.HOP          # where the first two pieces overlap
        around = db(rms(rain[seam:seam + 2 * video_sound.OVERLAP]))
        self.assertLess(abs(around - db(rms(rain[seam - SR:seam]))), 1.5, "the overlap keeps the level")

    def test_crossfade_length_across_a_cut_and_a_dissolve(self):
        def two(transition):
            beats = [shot("a", 2, ambience="wind", level=.5, transition=transition), shot("b", 2, ambience="rain", level=.5)]
            return video_store.validate(project(beats))
        for transition, seconds in (("cut", .12), ("dissolve", 1.4)):
            p = two(transition)
            plan = video_sound.plan(p)
            self.assertEqual(plan["crossfades"], [{"t": 4.0, "seconds": seconds, "from": "wind", "to": "rain"}])
            gains = video_sound.bed_gains(plan)
            times = np.arange(len(gains["wind"])) / video_sound.CONTROL
            full = 10 ** (-9 / 20)                                     # level .5 is 9 dB under the reference
            moving = np.flatnonzero((gains["wind"] < full * (1 - 1e-9)) & (times > 1) & (times < 4 + seconds / 2 + .011))
            self.assertAlmostEqual(times[moving[-1]] - times[moving[0]], seconds, delta=.02, msg="the outgoing bed's fall")
            self.assertAlmostEqual((times[moving[0]] + times[moving[-1]]) / 2, 4.0, delta=.01, msg="centred on the cut")
            rising = np.flatnonzero((gains["rain"] < full * (1 - 1e-9)) & (times > 4 - seconds / 2 - .011) & (times < 6))
            self.assertAlmostEqual(times[rising[-1]] - times[rising[0]], seconds, delta=.02)
            inside = (times > 4 - seconds / 2) & (times < 4 + seconds / 2)
            np.testing.assert_allclose(gains["wind"][inside] ** 2 + gains["rain"][inside] ** 2, full ** 2, rtol=1e-6,
                                       err_msg="equal power: the two beds together keep their level")
            # And in the sound itself: all wind before the window, all rain after it, both in the middle.
            ambience = video_sound.stems(p)["ambience"].mean(axis=1)
            high = lambda a, z: rms(np.diff(ambience[int(a * SR):int(z * SR)], n=2))      # noqa: E731  (rain is far brighter than wind)
            self.assertGreater(high(4 + seconds / 2 + .05, 5.5), 2.5 * high(2, 4 - seconds / 2 - .05))
            self.assertLess(abs(db(rms(ambience[int(2 * SR):int(3.2 * SR)])) + 9), 5)
            self.assertLess(abs(db(rms(ambience[int(5 * SR):int(6.5 * SR)])) + 9), 3)

    def test_a_bed_carries_on_over_a_cut_and_ends_with_its_shot(self):
        beats = [shot("a", 1, ambience="water"), shot("b", 1, ambience="water"), shot("c", 1.5, ambience="none"), shot("d", 1)]
        p = video_store.validate(project(beats, music={"mood": "calm", "volume": 0}))
        plan = video_sound.plan(p)
        self.assertEqual([f["t"] for f in plan["crossfades"]], [4.0], "the same bed at the same level does not crossfade with itself")
        gains = video_sound.bed_gains(plan)["water"]
        self.assertTrue(np.all(gains[int(.5 * 200):int(3.9 * 200)] == gains[200]))
        mix = video_audio.synthesize(p)
        self.assertGreater(rms(mix[int(1 * SR):int(3.5 * SR)]), 0)
        self.assertEqual(float(np.abs(mix[int(4.2 * SR):]).max()), 0., "nothing after the bed's shot ends: no music, no bed")
        self.assertLess(float(np.abs(mix[0]).max()), 1e-3, "and it fades in from nothing")


class HitTests(unittest.TestCase):
    def test_transition_sounds_peak_within_one_frame_of_the_cut(self):
        kinds = ("whip", "zoom", "match", "particles", "dissolve", "fade")
        for fps, bpm in ((30, 120), (60, 96), (30, 100)):
            beats = [shot(f"s{i}", 1.5, transition=kind) for i, kind in enumerate(kinds)] + [shot("last", 1.5)]
            p = video_store.validate(project(beats, fps=fps, bpm=bpm, music={"mood": "cinematic", "volume": 0}))
            report = {}
            mix = video_audio.synthesize(p, report)                    # no music, no beds: only the sounds on the cuts
            self.assertEqual(report["sound"]["transitions"], list(kinds))
            mono = mix.mean(axis=1)
            for cue in video_sound.plan(p)["cues"][1:]:
                a = int((cue["t"] - .25) * SR)
                found = a / SR + loudest(mono[a:int((cue["t"] + .25) * SR)])
                self.assertLessEqual(abs(found - cue["t"]), 1 / fps, f"{cue['sound']} at {fps} fps: {found:.4f} against the cut at {cue['t']:.4f}")
                self.assertLessEqual(abs(found - cue["frame"] / fps), 1 / fps, "and of the cut frame itself")

    def test_every_one_shot_is_levelled_on_its_peak(self):
        for seed in range(4):
            for kind in video_sound.EVENT_KINDS + ("whip", "zoom", "match", "particles", "dissolve", "fade"):
                sound, at = video_sound.one_shot(kind, np.random.default_rng(seed))
                self.assertEqual(sound.shape[1], 2)
                self.assertTrue(np.isfinite(sound).all())
                found, level = video_sound.peak(sound)
                self.assertEqual(found, at)
                self.assertAlmostEqual(level, 1., places=3)
                if kind in ("whip", "zoom", "match", "particles", "dissolve", "fade"):
                    self.assertLess(abs(loudest(sound.mean(axis=1)) - at / SR), .012, f"{kind}: a 20 ms measure agrees with the 10 ms one")

    def test_a_fade_to_black_is_a_sub_hit(self):
        sound, at = video_sound.one_shot("fade", np.random.default_rng(1))
        mono = sound.mean(axis=1).astype(np.float64)
        power = np.abs(np.fft.rfft(mono)) ** 2
        f = np.fft.rfftfreq(len(mono), 1 / SR)
        self.assertGreater(power[f < 120].sum() / power.sum(), .85, "its energy is under 120 Hz")
        self.assertGreater(power[(f >= 60) & (f < 400)].sum() / power.sum(), .03, "with something a small speaker can show")
        self.assertLess(at / SR, .03, "it hits at once")

    def test_events_hit_at_their_time(self):
        beats = [shot("a", 2, events=[{"t": 1.0, "kind": "impact"}, {"t": 2.5, "kind": "riser", "level": 1}, {"t": 3.5, "kind": "pop", "level": 0}]), shot("b", 1)]
        p = video_store.validate(project(beats, music={"mood": "calm", "volume": 0}))
        mono = video_audio.synthesize(p).mean(axis=1)
        self.assertLess(abs(loudest(mono[:int(1.6 * SR)]) - 1.0), 1 / 30)
        self.assertLess(abs(1.6 + loudest(mono[int(1.6 * SR):int(3.2 * SR)]) - 2.5), 1 / 30, "a riser ends on its time")
        self.assertEqual(float(np.abs(mono[int(3.3 * SR):int(3.9 * SR)]).max()), 0., "level 0 is silent")


class ScoreTests(unittest.TestCase):
    def test_bar_lines_land_on_the_cuts_and_the_tempo_barely_moves(self):
        p = video_store.validate(film())
        plan = video_sound.plan(p)
        g = video_sound.grid(plan)
        cuts = [c["t"] for c in plan["cues"][1:]]
        lines = [b["t"] for b in g["bars"]]
        for cut in cuts:
            self.assertLess(min(abs(cut - line) for line in lines), 1e-9, f"a bar line on the cut at {cut}")
        self.assertEqual(g["anchors"], cuts)
        self.assertAlmostEqual(sum(b["seconds"] for b in g["bars"]), plan["seconds"])
        # Uneven shots, as narration gives them: still a bar line on each, and the beat within 15% of the chosen tempo.
        lengths = [4.2, 5.0, 7.0, 3.1, 6.3, 4.7, 2.9, 5.6]
        times = np.cumsum(lengths)
        uneven = {"seconds": float(times[-1]), "fps": 30, "marks": [], "cues": [{"t": 0., "sound": "start"}] + [{"t": float(t), "sound": "cut"} for t in times[:-1]]}
        g = video_sound.grid(uneven)
        for cut in times[:-1]:
            self.assertLess(min(abs(cut - b["t"]) for b in g["bars"]), 1e-9)
        self.assertGreaterEqual(g["local_bpm"][0], g["bpm"] * .85)
        self.assertLessEqual(g["local_bpm"][1], g["bpm"] * 1.15)
        self.assertTrue(all(3 <= b["beats"] <= 5 or len(g["bars"]) == 1 for b in g["bars"] if b["seconds"] > 2.5))
        # Cuts closer than MIN_GAP to a bar line get an accent, not a bar line.
        quick = {"seconds": 12., "fps": 30, "marks": [], "cues": [{"t": t, "sound": "cut"} for t in (0., 4., 4.6, 8.)]}
        g = video_sound.grid(quick)
        self.assertEqual((g["anchors"], g["minor"]), ([4., 8.], [4.6]))

    def test_harmony_builds_to_the_mark_and_comes_home(self):
        p = video_store.validate(film())
        g = video_sound.grid(video_sound.plan(p))
        self.assertEqual(g["marks"], [16.0])
        bars = g["bars"]
        at_mark = next(i for i, b in enumerate(bars) if b["mark"])
        self.assertEqual(bars[at_mark]["t"], 16.0)
        self.assertEqual(bars[at_mark - 1]["chord"], "V", "the dominant in the bar before the marked moment")
        self.assertEqual(bars[at_mark]["chord"], "VI", "a lift on it")
        self.assertEqual(bars[at_mark - 1]["rise"][1], 1., "and the swell is at its top there")
        self.assertLess(bars[0]["rise"][0], .4)
        self.assertTrue(all(a["rise"][1] >= a["rise"][0] for a in bars[max(0, at_mark - 2):at_mark]), "it climbs into the mark")
        self.assertEqual(g["final"], 32.0)
        self.assertEqual((bars[-1]["chord"], bars[0]["chord"]), ("i", "i"), "it ends on the tonic it began on")
        home = [b for b in bars if b["last"]]
        self.assertEqual(home[0]["t"], 32.0, "the tonic arrives on the last cut")
        self.assertEqual(bars[bars.index(home[0]) - 1]["chord"], "V")
        # Nothing marked: the cut nearest two thirds through is taken.
        plain = film()
        del plain["beats"][3]["sound"]["mark"]
        self.assertEqual(video_sound.grid(video_sound.plan(video_store.validate(plain)))["marks"], [22.0])

    def test_the_score_swells_into_the_mark_and_resolves(self):
        p = video_store.validate(film())
        info = {}
        music = video_sound.score(p, info=info)
        self.assertEqual(music.shape, (36 * SR, 2))
        self.assertTrue(np.isfinite(music).all())
        self.assertAlmostEqual(float(np.abs(music).max()), 10 ** (-1.5 / 20) * .7, places=4)
        second = lambda t: rms(music[int(t * SR):int((t + 1) * SR)])      # noqa: E731
        self.assertGreater(db(second(16) / second(3)), 4, "louder on the marked moment than in the opening")
        self.assertGreater(second(15), second(11), "and it climbs into it")
        self.assertLess(float(np.abs(music[:48]).max()), .01)
        self.assertLess(float(np.abs(music[-48:]).max()), .001, "it fades out at the end")
        self.assertGreater(second(33), 0)
        # The last bar is the tonic chord: its strongest partials are notes of the minor triad on the tonic.
        tonic = 440 * 2 ** ((dict((name, note) for note, name in video_sound.KEYS)[info["key"][0]] - 69) / 12)
        tail = music[int(33 * SR):int(35.5 * SR)].mean(axis=1).astype(np.float64)
        power = np.abs(np.fft.rfft(tail * np.hanning(len(tail)))) ** 2
        f = np.fft.rfftfreq(len(tail), 1 / SR)
        band = (f > 50) & (f < 700)
        triad = 0.
        for step in range(-12, 37):
            if step % 12 in (0, 3, 7):
                note = tonic * 2 ** (step / 12)
                triad += power[band & (np.abs(f - note) < note * .02)].sum()
        self.assertGreater(triad / power[band].sum(), .9, "nearly all of it is the tonic, its minor third and its fifth")
        lowest = f[band][np.argmax(power[band] * (f[band] < 130))]
        octaves = math.log2(lowest / tonic)
        self.assertLess(abs(octaves - round(octaves)) * 12, .3, f"the bass is the tonic ({lowest:.1f} Hz against {tonic:.1f})")
        self.assertEqual((info["chords"][-1], info["cuts_on_bar_lines"], info["cuts_between"]), ("i", 6, 0))
        self.assertEqual(float(np.abs(video_sound.score(video_store.validate(film(music={"mood": "cinematic", "volume": 0})))).max()), 0.)

    def test_sustained_strings_and_a_hall(self):
        p = video_store.validate(film())
        music = video_sound.score(p)
        # Sustained: between the cuts the level never drops out (a loop of plucked notes would).
        mono = music[int(6 * SR):int(10 * SR)].mean(axis=1)
        frames = np.array([rms(piece) for piece in mono.reshape(-1, 2400)])
        self.assertGreater(frames.min() / frames.max(), .25)
        self.assertGreater(float(np.corrcoef(music[:, 0], music[:, 1])[0, 1]), .2)
        self.assertLess(float(np.corrcoef(music[:, 0], music[:, 1])[0, 1]), .95, "the detuned voices and the hall differ between the ears")
        hall = video_sound._hall()
        self.assertAlmostEqual(float(np.sum(hall[:, 0].astype(np.float64) ** 2)), 1., places=3)
        early, late = rms(hall[:video_sound.RATE // 2, 0]), rms(hall[-video_sound.RATE // 2:, 0])
        self.assertGreater(db(early / late), 30, "the tail dies away")


class MixTests(unittest.TestCase):
    def test_the_soundtrack_is_the_same_every_time(self):
        p = film()
        a, b = Path(fixture.name) / "a.wav", Path(fixture.name) / "b.wav"
        video_audio.write_wav(a, p)
        video_audio.write_wav(b, p)
        self.assertEqual(a.read_bytes(), b.read_bytes())
        with wave.open(str(a)) as wav:
            self.assertEqual((wav.getframerate(), wav.getnchannels(), wav.getsampwidth(), wav.getnframes()), (48000, 2, 2, 36 * SR))
        other = hashlib.sha256(video_audio.synthesize(dict(p, id="abcdef012345")).tobytes()).hexdigest()
        self.assertNotEqual(other, hashlib.sha256(video_audio.synthesize(p).tobytes()).hexdigest(), "seeded from the video's id")

    def test_beds_sit_under_the_music_and_the_mix_keeps_headroom(self):
        p = video_store.validate(film())
        stems = video_sound.stems(p)
        reference = rms(stems["music"])
        for bed in stems["plan"]["beds"][:-1]:
            a, z = int((bed["start"] + .8) * SR), int((bed["end"] - .8) * SR)
            under = db(rms(stems["ambience"][a:z]))                   # against a reference of 1
            self.assertLess(under, -3, f"{bed['ambience']} sits under the music")
            self.assertLess(abs(under - (-15 + 12 * bed["level"])), 4.5, f"{bed['ambience']} at level {bed['level']}")
        report = {}
        mix = video_audio.synthesize(p, report)
        self.assertEqual(mix.dtype, np.float32)
        self.assertLessEqual(float(np.abs(mix).max()), video_audio.MIX_PEAK + 1e-6)
        self.assertAlmostEqual(report["sound"]["reference_dbfs"], db(reference), delta=.1)
        self.assertEqual((report["sound"]["cues"], report["sound"]["events"], report["sound"]["ambience"]),
                         (7, 1, ["rain", "river", "room", "space", "wind"]))
        import json
        json.dumps(report)                                             # the render job stores it

    def test_narration_ducks_everything(self):
        saved = narrated_film()
        report = {}
        mix = video_audio.synthesize(saved, report)
        p = video_store.validate(saved)
        self.assertEqual(mix.shape, (round(video_store.duration(p) * SR), 2))
        self.assertLessEqual(float(np.abs(mix).max()), video_audio.MIX_PEAK + 1e-6)
        self.assertEqual((report["lines"], report["voice_clipped_samples"]), (4, 0))
        self.assertGreaterEqual(report["voice_over_music_db"], 15, "the voice is clear of the music, beds and effects together")
        np.testing.assert_array_equal(mix, video_audio.synthesize(saved))
        voice, _ = video_narration.track(p, SR)
        # What is left when the voice is taken out: quieter while a line is spoken than in the gap after it.
        a = int((video_store.LEAD + .3) * SR)
        v, m = voice[a:a + 9600].astype(np.float64), mix[a:a + 9600, 0].astype(np.float64)
        rest = mix[:, 0].astype(np.float64) - voice[:len(mix)] * float(np.dot(v, m) / np.dot(v, v))
        first = p["beats"][0]
        speaking = rest[int((video_store.LEAD + .4) * SR):int((video_store.LEAD + 1.4) * SR)]
        gap = rest[int((first["seconds"] - .3) * SR):int((first["seconds"] + .15) * SR)]
        self.assertLess(db(rms(speaking) / rms(gap)), -3)
        self.assertAlmostEqual(report["sound"]["reference_dbfs"], video_audio.VOICE_RMS_DB + video_audio.BED_DB, delta=.5)

    def test_beds_under_an_older_mood_and_its_transition_moves_to_the_cut(self):
        beats = [dict(shot("a", 2, ambience="forest"), transition="zoom"), shot("b", 2, ambience="fire")]
        p = video_store.validate(project(beats, music={"mood": "calm", "volume": .7}))
        report = {}
        mix = video_audio.synthesize(p, report)
        self.assertEqual(report["sound"]["transitions"], ["zoom"])
        self.assertNotIn("score", report["sound"])
        plain = video_audio._music(p, transitions=False)
        self.assertFalse(np.array_equal(mix, plain))
        self.assertEqual(mix.shape, plain.shape)

    def test_old_projects_sound_exactly_as_before(self):
        old = before()
        if old is None:
            self.skipTest(f"git cannot show core/video_audio.py at {BASE}")
        made = []
        for mood in ("energetic", "calm", "warm", "dark", "playful"):
            p = project(music={"mood": mood, "volume": .7})
            p["beats"] = [dict(shot("a", 1), transition="whip"), dict(shot("b", 1.5), transition="zoom"), shot("c", 1)]
            made.append(p)
        made.append(project(bpm=96))
        for p in made:
            np.testing.assert_array_equal(video_audio.synthesize(p), old.synthesize(p), f"{p['music']['mood']}: every sample as it was")
        saved = narrated_film(mood="calm", sound=False)
        now, then = {}, {}
        np.testing.assert_array_equal(video_audio.synthesize(saved, now), old.synthesize(saved, then), "a narrated video too")
        self.assertEqual(now, then)
        a, b = Path(fixture.name) / "now.wav", Path(fixture.name) / "then.wav"
        video_audio.write_wav(a, made[0])
        old.write_wav(b, made[0])
        self.assertEqual(a.read_bytes(), b.read_bytes(), "byte for byte in the file")

    def test_loudness_is_on_target_after_the_encoders_pass(self):
        exe = ffmpeg_tools.find()
        if not exe:
            self.skipTest("FFmpeg is not installed")
        for name, p in (("film", film()), ("narrated", narrated_film()), ("beds only", film(music={"mood": "cinematic", "volume": 0}))):
            wav, out = Path(fixture.name) / "loud.wav", Path(fixture.name) / "loud.m4a"
            video_audio.write_wav(wav, p)
            done = subprocess.run([exe, "-y", "-v", "error", "-i", str(wav)] + ffmpeg_tools.audio_args() + [str(out)], capture_output=True, timeout=120)
            self.assertEqual(done.returncode, 0, done.stderr.decode("utf-8", "replace")[-400:])
            measured = ffmpeg_tools.loudness(out)
            self.assertLess(abs(measured["input_i"] + 16), 1., f"{name}: {measured['input_i']} LUFS against -16")
            self.assertLessEqual(measured["input_tp"], -1., f"{name}: true peak {measured['input_tp']} dBTP")

    def test_thirty_seconds_is_made_in_a_few_seconds(self):
        beats = [shot(f"s{i}", 2.5, ambience=("wind", "rain", "water")[i % 3]) for i in range(6)]
        p = project(beats, music={"mood": "cinematic", "volume": .7})
        video_audio.synthesize(p)                                    # tables and the hall are made once
        start = time.perf_counter()
        mix = video_audio.synthesize(p)
        took = time.perf_counter() - start
        self.assertEqual(len(mix), 30 * SR)
        self.assertLess(took, 8., f"30 s of score and beds took {took:.1f} s")


if __name__ == "__main__":
    try:
        unittest.main()
    finally:
        fixture.cleanup()
