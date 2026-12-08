"""Sound designed to picture (Studio Film and Video Upgrade, S4): a sound plan read from the timeline, ambience beds,
transition sounds that peak on the cut, and a score that follows the shot list. Every sound is synthesized here with
numpy alone: nothing is downloaded and there are no samples.

What turns it on (a video that uses none of this keeps the soundtrack it always had, sample for sample):
- `music.mood` "cinematic": the score in `score()` instead of the bar-grid loop.
- a beat's `sound`: {ambience, level, events: [{t, kind, level}], mark, transition}.

The plan (`plan()`): one cue per beat start (the cut), with the sound class of the picture transition that leads into it
(whip, zoom, match, particles, dissolve, fade; a hard cut has none), the ambience bed of each beat, the hits, and the
marked moments the score builds towards. A beat's `transition` is the one to the next beat, as the player draws it
(static/motion/layout.js: the window is centred on the beat's end).

The mix (`mix()`): the narration ducks everything (the music by DUCK_DB as before, beds and effects by half that, as
they already sit lower), the beds sit under the music, and the headroom and the encoder's loudness target are unchanged.
The same project always gives the same samples: every random stream is seeded from the video's id.
"""
from __future__ import annotations

from functools import lru_cache
import math
import zlib

import numpy as np

from core.video_store import beat_seconds, narrated

SR = 48000
AMBIENCES = ("none", "wind", "rain", "water", "river", "room", "space", "city", "forest", "fire")
TRANSITION_SOUNDS = ("cut", "whip", "zoom", "match", "particles", "dissolve", "fade", "none")
EVENT_KINDS = ("boom", "splat", "sting", "riser", "pop", "whoosh", "impact", "steps", "gasp", "sub", "shimmer", "swell")
MAX_EVENTS = 8
CINEMATIC = "cinematic"

# The sound class of each picture transition. The built-in ones first; the film pack's names (match cut, particle
# dissolve, zoom blur, fade to black, cross dissolve) are matched by the word they carry, so a new name still sounds.
PICTURE = {"cut": "cut", "whip": "whip", "zoom": "zoom", "flip": "whip", "wipe": "whip", "dither": "particles",
           "mosaic": "particles", "match": "match", "particles": "particles", "dissolve": "dissolve", "fade": "fade"}
# How long the bed of one shot takes to give way to the next, by the sound class of the cut between them (seconds).
CROSSFADE = {"cut": .12, "none": .12, "match": .12, "whip": .25, "zoom": .35, "particles": 1.0, "fade": 1.2, "dissolve": 1.4}
BED_IN = .4               # a bed at the very start of the video fades in over this
# Levels, in dB against the reference: the music's level between lines at the default music volume.
AMBIENCE_DB = (-15., 12.)  # a bed at level 0 and what a full level adds: level .5 sits 9 dB under the music
HIT_DB = {"whip": 7., "zoom": 9., "match": 3., "particles": 3., "dissolve": 0., "fade": 10.}   # the hit's loudest 10 ms
EVENT_DB = 8.             # an event at level 1
REF_ALONE = .07           # the reference when there is no music to measure and no voice (about -23 dBFS)
PEAK_WINDOW = .01         # a sound "peaks" at the centre of its loudest 10 ms


def designed(project) -> bool:
    """Whether this video uses the sound design (otherwise its soundtrack is made exactly as before)."""
    return (project.get("music") or {}).get("mood") == CINEMATIC or any("sound" in b for b in project["beats"])


def sound_of(picture) -> str:
    """The sound class of a picture transition's name."""
    name = str(picture or "cut").lower()
    if name in PICTURE:
        return PICTURE[name]
    for word, kind in (("partic", "particles"), ("match", "match"), ("whip", "whip"), ("zoom", "zoom"),
                       ("dissol", "dissolve"), ("fade", "fade"), ("wipe", "whip")):
        if word in name:
            return kind
    return "cut"


def seed_of(project) -> int:
    return zlib.crc32(str(project.get("id", "")).encode("utf-8"))


# -- the plan -----------------------------------------------------------------------------------------------------------

def plan(project) -> dict:
    """The sound plan of a validated project: {seconds, fps, cues, beds, events, marks, crossfades}.

    cues: one per beat start, {t, frame, beat, index, picture, sound}: `frame` is the first frame that shows the beat
    (the cut frame), `sound` the class of the transition into it ("start" for the first beat). A last beat whose own
    sound transition is fade adds an "end" cue where the fade to black begins.
    beds: one per beat, {beat, ambience, level, start, end}. crossfades: {t, seconds, from, to} wherever the bed changes.
    events: {t, kind, level, beat} on the timeline. marks: the times the score builds towards."""
    fps, bpm, beats = project.get("fps", 30), project.get("bpm", 120), project["beats"]
    starts, at = [], 0.
    for b in beats:
        starts.append(at)
        at += beat_seconds(b, bpm)
    total = at
    cues, beds, events, marks, fades = [], [], [], [], []
    for i, b in enumerate(beats):
        sound = b.get("sound") or {}
        picture, kind = None, "start"
        if i:
            before = beats[i - 1]
            picture = before.get("transition", "cut")
            kind = (before.get("sound") or {}).get("transition") or sound_of(picture)
        cues.append({"t": starts[i], "frame": math.ceil(starts[i] * fps - 1e-7), "beat": b["id"], "index": i,
                     "picture": picture, "sound": kind})
        end = starts[i + 1] if i + 1 < len(beats) else total
        beds.append({"beat": b["id"], "ambience": sound.get("ambience", "none"), "level": float(sound.get("level", .5)),
                     "start": starts[i], "end": end})
        if beds[-1]["level"] <= 0:
            beds[-1]["ambience"] = "none"
        for e in sound.get("events") or []:
            when = starts[i] + float(e.get("t", 0))
            if when < total:
                events.append({"t": when, "kind": e["kind"], "level": float(e.get("level", .7)), "beat": b["id"]})
        if sound.get("mark") and i:
            marks.append(starts[i])
    if (beats[-1].get("sound") or {}).get("transition") == "fade" and total > 2:
        cues.append({"t": max(0., total - 1.5), "frame": math.ceil(max(0., total - 1.5) * fps - 1e-7), "beat": beats[-1]["id"],
                     "index": len(beats), "picture": None, "sound": "fade", "end": True})
    for i in range(1, len(beds)):
        a, b = beds[i - 1], beds[i]
        if (a["ambience"], a["level"]) != (b["ambience"], b["level"]):
            want = CROSSFADE.get(cues[i]["sound"], CROSSFADE["cut"])
            # A crossfade never reaches past the middle of the shots on either side of it.
            fades.append({"t": b["start"], "seconds": round(min(want, a["end"] - a["start"], b["end"] - b["start"]), 4),
                          "from": a["ambience"], "to": b["ambience"]})
    return {"seconds": total, "fps": fps, "cues": cues, "beds": beds, "events": sorted(events, key=lambda e: e["t"]),
            "marks": marks, "crossfades": fades}


CONTROL = 200             # the beds' gains are worked out this many times a second


def bed_gains(sound_plan) -> dict:
    """{ambience: gain against the reference, CONTROL points a second}: each bed at its level inside its shots, and across a cut
    an equal-power crossfade (the outgoing bed falls as a cosine while the incoming one rises as a sine, so the two
    together keep their power) centred on the cut and as long as the plan's crossfade says."""
    beds, total = sound_plan["beds"], sound_plan["seconds"]
    count = int(math.ceil(total * CONTROL)) + 1
    times = np.arange(count) / CONTROL
    fades = {f["t"]: f["seconds"] for f in sound_plan["crossfades"]}
    out = {}
    for kind in sorted({b["ambience"] for b in beds} - {"none"}):
        amount, level = np.zeros(count), np.zeros(count)
        for b in beds:
            a, z = int(round(b["start"] * CONTROL)), int(round(b["end"] * CONTROL))
            if b["ambience"] == kind:
                amount[a:z + 1], level[a:z + 1] = 1., b["level"]
        for i in range(1, len(beds)):
            before, after = beds[i - 1], beds[i]
            cut, length = after["start"], fades.get(after["start"], 0)
            on = (before["ambience"] == kind, after["ambience"] == kind)
            if not length or not any(on):
                continue
            window = (times >= cut - length / 2) & (times <= cut + length / 2)
            x = (times[window] - (cut - length / 2)) / length
            amount[window] = on[0] * (1 - x) + on[1] * x
            level[window] = (before["level"] * (1 - x) + after["level"] * x if all(on)
                             else before["level"] if on[0] else after["level"])
        # Level 0 to 1 is AMBIENCE_DB[0] to AMBIENCE_DB[0] + AMBIENCE_DB[1] dB against the reference.
        gain = np.where(level > 0, 10 ** ((AMBIENCE_DB[0] + AMBIENCE_DB[1] * level) / 20), 0) * np.sin(np.pi / 2 * np.clip(amount, 0, 1))
        if beds[0]["ambience"] == kind:
            gain *= np.clip(times / BED_IN, 0, 1)
        out[kind] = gain
    return out


# -- helpers ------------------------------------------------------------------------------------------------------------

BR = 24000                          # the beds are made at half the rate and doubled; AIR puts back what lies above
CHUNK, OVERLAP = 1 << 17, 2400      # a bed is made 5.5 s at a time; the pieces overlap by 100 ms
HOP = CHUNK - OVERLAP
# The band above 10 kHz that a bed made at 24 kHz cannot hold, added at the full rate (its size against the bed's RMS).
AIR = {"rain": .16, "river": .06, "water": .05, "fire": .06, "forest": .06, "wind": .025}


@lru_cache(maxsize=None)
def _band(lo, hi, order=2, n=CHUNK, sr=BR):
    """A smooth band's gain per FFT bin (Butterworth-shaped edges at lo and hi hertz; 0 for no edge)."""
    f = np.fft.rfftfreq(n, 1 / sr)
    f[0] = 1e-3
    gain = np.ones(len(f))
    if lo:
        gain /= np.sqrt(1 + (lo / f) ** (2 * order))
    if hi:
        gain /= np.sqrt(1 + (f / hi) ** (2 * order))
    gain[0] = 0
    return gain.astype(np.float32)


@lru_cache(maxsize=None)
def _ping(fc, decay):
    """The spectrum of one decaying ping (a droplet, a crackle): exp(-decay t) sin(2 pi fc t)."""
    t = np.arange(min(CHUNK, int(BR * 9 / decay))) / BR
    h = np.zeros(CHUNK, dtype=np.float32)
    h[:len(t)] = np.exp(-t * decay) * np.sin(2 * np.pi * fc * t)
    return np.fft.rfft(h)


def _noise(rng, n=CHUNK):
    return np.fft.rfft(rng.standard_normal(n, dtype=np.float32))


def _back(spectrum, n=CHUNK):
    return np.fft.irfft(spectrum, n).astype(np.float32, copy=False)


def _unit(x):
    """A steady layer at an RMS of 1."""
    return x / (float(np.sqrt(np.mean(x.astype(np.float64) ** 2))) + 1e-12)


def _wander(t, phases, periods):
    """A slow smooth curve in about -1..1: a few sines whose periods (seconds) share no beat."""
    coarse = t[::120]
    v = sum(np.sin(2 * np.pi * coarse / period + phase) for period, phase in zip(periods, phases)) / len(periods)
    return np.interp(t, coarse, v).astype(np.float32)


def _stereo(left, right, cross=.45):
    """Two independent takes as a stereo pair that still holds together in the middle."""
    return np.stack([left + cross * right, right + cross * left], axis=1).astype(np.float32, copy=False)


def _shaped(rng, n, lo, hi, order=2):
    """n samples of noise inside a band, at an RMS of 1."""
    return _unit(np.fft.irfft(np.fft.rfft(rng.standard_normal(n)) * _band(lo, hi, order, n, SR), n))


def _smooth_level(x, seconds):
    """The running RMS of x over a window, the same length as x."""
    w = max(2, int(seconds * SR))
    power = np.cumsum(np.concatenate(([0.], np.asarray(x, dtype=np.float64) ** 2)))
    padded = np.concatenate((np.full(w // 2, power[0]), power, np.full(w - w // 2, power[-1])))
    return np.sqrt(np.maximum(padded[w:w + len(x)] - padded[:len(x)], 0) / w)


def _levelled(x, seconds=.03):
    """Noise with its own random swells taken out, so an envelope laid on it peaks where the envelope does."""
    level = _smooth_level(x, seconds)
    return x / (level + 1e-3 * (float(level.max()) or 1.))


def peak(x):
    """(sample index, RMS) of the loudest PEAK_WINDOW of a mono or stereo sound: where it "peaks"."""
    mono = x.mean(axis=1) if x.ndim == 2 else x
    w = int(PEAK_WINDOW * SR)
    if len(mono) <= w:
        return len(mono) // 2, float(np.sqrt(np.mean(mono.astype(np.float64) ** 2))) if len(mono) else 0.
    power = np.cumsum(np.concatenate(([0.], mono.astype(np.float64) ** 2)))
    energy = power[w:] - power[:-w]
    i = int(np.argmax(energy))
    return i + w // 2, float(np.sqrt(energy[i] / w))


# -- ambience beds ------------------------------------------------------------------------------------------------------
# Each bed is made in pieces of CHUNK samples from the time `t` (seconds since the bed began) and the bed's own phases,
# so its slow movement runs on across the pieces. Steady layers are set to an RMS of 1 and then balanced; sparse ones
# (drips, birds, crackles) keep fixed sizes against that.

def _wind(rng, t, ph):
    """Filtered noise whose colour and strength move with the gusts: a rumble, a howl band that slides, a little air."""
    gust = np.clip(.5 + 1.15 * _wander(t, ph[0:4], (5.3, 8.9, 14.1, 23.7)), 0, 1)
    pitch = math.log2(240) + 1.8 * gust + .45 * _wander(t, ph[4:8], (2.3, 3.7, 6.1, 9.7))     # the howl's centre, log2 Hz
    centres = (220, 440, 880, 1760)
    weights = [np.exp(-((pitch - math.log2(fc)) ** 2) / .5) for fc in centres]
    sides = []
    for ch in range(2):
        n = _noise(rng)
        flutter = 1 + .12 * _wander(t, ph[8 + 4 * ch:12 + 4 * ch], (.83, 1.37, 2.11, 3.3))
        x = _unit(_back(n * _band(25, 150))) * (.9 * (.55 + .45 * gust)) + _unit(_back(n * _band(2600, 8000))) * (.07 * gust)
        for fc, w in zip(centres, weights):
            x += _unit(_back(n * _band(fc / 1.5, fc * 1.5))) * w
        sides.append(x * (.2 + .8 * gust ** 1.4) * flutter)
    return _stereo(*sides)


def _rain(rng, t, ph):
    """Rain: a hiss of far drops, a dense patter of near ones (thousands of tiny pings a second, each its own size and
    pitch), a low wash, and the odd heavy drip."""
    swell = 1 + .2 * _wander(t, ph[0:4], (3.1, 6.7, 11.3, 19.9))
    seconds = CHUNK / BR
    sides = []
    for ch in range(2):
        n = _noise(rng)
        hiss = _unit(_back(n * (_band(1400, 11000, 1) * _band(3500, 0, 1) + .35 * _band(70, 420))))
        patter, drips = 0, 0
        for fc, decay, rate in ((1150, 480, 200), (1900, 700, 260), (3300, 1100, 380), (5600, 1800, 320), (8200, 2600, 220)):
            count = int(rng.poisson(rate * seconds))
            train = np.zeros(CHUNK, dtype=np.float32)
            train[rng.integers(0, CHUNK, count)] = np.minimum(rng.lognormal(0, .8, count), 5)
            patter = patter + np.fft.rfft(train) * _ping(fc, decay)
        for fc, decay, rate in ((620, 260, 2.2), (980, 420, 3.2), (1500, 600, 3.)):
            count = int(rng.poisson(rate * seconds))
            train = np.zeros(CHUNK, dtype=np.float32)
            train[rng.integers(0, CHUNK, count)] = np.minimum(rng.lognormal(0, .5, count), 3)
            drips = drips + np.fft.rfft(train) * _ping(fc, decay)
        sides.append((hiss * .8 + _unit(_back(patter)) * .75) * swell + _back(drips) * .4)
    return _stereo(*sides, cross=.3)


def _bubbles(rng, out, rate, low, high, size):
    """Bubbles in water: short sine chirps that rise in pitch as they die, each at its own place between the speakers."""
    length = int(.08 * BR)
    count = int(rng.poisson(rate * CHUNK / BR))
    if not count:
        return
    t = np.arange(length) / BR
    f = np.exp(rng.uniform(math.log(low), math.log(high), count))[:, None]
    life = rng.uniform(.018, .07, count)[:, None]
    rise = rng.uniform(1.15, 1.8, count)[:, None]
    phase = 2 * np.pi * f * (t + (rise - 1) * t ** 2 / (2 * life))
    shape = np.minimum(1, t / .0015) * np.exp(-t * (4.5 / life))
    notes = (np.sin(phase) * shape * (rng.lognormal(0, .6, count)[:, None] * size)).astype(np.float32)
    pan = rng.uniform(-.8, .8, count)
    at = rng.integers(0, CHUNK - length, count)
    for i in range(count):
        out[at[i]:at[i] + length, 0] += notes[i] * (1 - pan[i]) * .7
        out[at[i]:at[i] + length, 1] += notes[i] * (1 + pan[i]) * .7


def _water(rng, t, ph, bands=((250, 600, 1.), (600, 1300, .9), (1300, 2600, .7), (2600, 5200, .42), (5200, 10000, .2)),
           rate=30, size=.5):
    """Water over stones: noise in five bands that each swell and sink on their own several times a second, and bubbles."""
    sides = []
    for ch in range(2):
        n = _noise(rng)
        x = 0
        for i, (lo, hi, gain) in enumerate(bands):
            k = 4 * (i + 6 * ch)
            churn = 1 + .6 * _wander(t, ph[k:k + 4], (.71, .43, .29, .17)) + .25 * _wander(t, ph[k + 2:k + 6], (2.9, 4.7, 7.3, 11.9))
            x = x + _unit(_back(n * _band(lo, hi))) * (gain * churn)
        sides.append(x)
    out = _stereo(*sides, cross=.35)
    _bubbles(rng, out, rate, 450, 3200, size)
    return out


def _river(rng, t, ph):
    """A wider, faster stream: more low rush under it and more bubbles."""
    return _water(rng, t, ph, ((90, 250, .9), (250, 700, 1.), (700, 1800, .9), (1800, 4500, .55), (4500, 10000, .28)), 55, .45)


def _room(rng, t, ph):
    """Room tone: the low air of a quiet room, a duct's soft resonance and a trace of mains hum."""
    f = np.fft.rfftfreq(CHUNK, 1 / BR)
    tilt = (_band(28, 2200, 1) * np.sqrt(120 / np.maximum(f, 120)) + .5 * _band(170, 250, 3)).astype(np.float32)
    hum = (.05 * np.sin(2 * np.pi * 60 * t + ph[8]) + .028 * np.sin(2 * np.pi * 120 * t + ph[9])
           + .01 * np.sin(2 * np.pi * 180 * t + ph[10])).astype(np.float32)
    sides = [_unit(_back(_noise(rng) * tilt)) * (1 + .08 * _wander(t, ph[4 * ch:4 * ch + 4], (4.1, 7.7, 12.3, 20.9))) + hum
             for ch in range(2)]
    return _stereo(*sides, cross=.6)


def _space(rng, t, ph):
    """A low drone: a stack of deep partials, each a hair apart between the speakers so they beat slowly, a rumble
    under them and a thin shimmer far above."""
    out = np.zeros((CHUNK, 2), dtype=np.float32)
    for i, (f, gain) in enumerate(((36.7, .7), (55., .8), (73.6, .6), (110.3, .5), (165.1, .38), (220.4, .26), (330.7, .15), (441.3, .08))):
        swell = gain * (.62 + .38 * _wander(t, ph[4 * i:4 * i + 4], (7.3, 11.9, 17.3, 29.1)))
        out[:, 0] += np.sin(2 * np.pi * f * t + ph[20 + i]).astype(np.float32) * swell
        out[:, 1] += np.sin(2 * np.pi * f * (1 + .0016 * (i + 1)) * t + ph[29 + i]).astype(np.float32) * swell
    out *= .7
    air = np.clip(.5 + _wander(t, ph[40:44], (9.1, 14.3, 23.9, 37.7)), 0, 1)
    for ch in range(2):
        n = _noise(rng)
        out[:, ch] += _unit(_back(n * _band(24, 130))) * .45 + _unit(_back(n * _band(2800, 7000))) * (.035 * air)
    return _stereo(out[:, 0], out[:, 1], cross=.5)


def _city(rng, t, ph):
    """A city from a distance: traffic rumble that swells as it passes, a mid wash, air, and a far horn now and then."""
    sides = []
    shared = _wander(t, ph[0:4], (6.1, 9.7, 15.3, 27.1))
    for ch in range(2):
        flow = np.clip(.5 + .7 * shared + .6 * _wander(t, ph[4 + 4 * ch:8 + 4 * ch], (4.3, 7.1, 11.7, 18.9)), 0, 1)
        n = _noise(rng)
        sides.append(_unit(_back(n * _band(35, 420, 1))) * (.45 + .9 * flow) + _unit(_back(n * _band(420, 2600))) * (.2 * (.4 + .8 * flow))
                     + _unit(_back(n * _band(2600, 8000))) * .045)
    out = _stereo(*sides, cross=.4)
    if rng.random() < .4:
        length = int(rng.uniform(.25, .7) * BR)
        at = int(rng.integers(0, CHUNK - length))
        x = np.arange(length) / BR
        low, high = (392., 494.) if rng.random() < .5 else (440., 523.)
        tone = sum(np.sin(2 * np.pi * f * k * x) / k ** 1.6 for f in (low, high) for k in (1, 2, 3))
        tone = tone * np.clip(np.minimum(x, x[-1] - x) / .03, 0, 1) * .09
        pan = rng.uniform(-.7, .7)
        out[at:at + length, 0] += (tone * (1 - pan)).astype(np.float32)
        out[at:at + length, 1] += (tone * (1 + pan)).astype(np.float32)
    return out


def _forest(rng, t, ph):
    """A wood: leaves that hiss as the air moves, low air under them, and birds that sing in short phrases."""
    rustle = np.clip(.5 + 1.1 * _wander(t, ph[0:4], (4.1, 7.3, 12.7, 21.1)), 0, 1)
    sides = []
    for ch in range(2):
        n = _noise(rng)
        own = 1 + .25 * _wander(t, ph[4 + 4 * ch:8 + 4 * ch], (1.3, 2.1, 3.7, 5.9))
        sides.append(_unit(_back(n * _band(2200, 9000, 1))) * (.8 * (.25 + .75 * rustle) * own) + _unit(_back(n * _band(90, 600))) * (.5 * (.5 + .5 * rustle)))
    out = _stereo(*sides, cross=.35)
    for _ in range(int(rng.poisson(1.5))):
        at = int(rng.integers(0, CHUNK - BR))
        base, far, pan = rng.uniform(2300, 5200), rng.lognormal(0, .5) * .55, rng.uniform(-.8, .8)
        trill = rng.random() < .35
        for _ in range(int(rng.integers(2, 7))):
            length = int(rng.uniform(.05, .15) * BR)
            if at + length >= CHUNK:
                break
            x = np.arange(length) / length
            a, b = base * rng.uniform(.8, 1.25), base * rng.uniform(.8, 1.25)
            phase = 2 * np.pi * np.cumsum(a + (b - a) * x ** rng.uniform(.6, 1.6)) / BR
            note = (np.sin(phase) + .15 * np.sin(2 * phase)) * np.sin(np.pi * x) ** 2 * far
            if trill:
                note *= .6 + .4 * np.sin(2 * np.pi * rng.uniform(24, 38) * x * length / BR)
            out[at:at + length, 0] += (note * (1 - pan)).astype(np.float32)
            out[at:at + length, 1] += (note * (1 + pan)).astype(np.float32)
            at += length + int(rng.uniform(.03, .13) * BR)
    return out


def _fire(rng, t, ph):
    """A fire: a low roar that flutters, a little hiss, and crackles and pops of every size."""
    slow = .75 + .3 * _wander(t, ph[0:4], (3.3, 5.9, 9.1, 14.7))
    seconds = CHUNK / BR
    sides = []
    for ch in range(2):
        n = _noise(rng)
        flutter = 1 + .45 * _wander(t, ph[4 + 4 * ch:8 + 4 * ch], (.31, .19, .123, .083))
        f = np.fft.rfftfreq(CHUNK, 1 / BR)
        roar = _unit(_back(n * (_band(45, 700, 1) * np.sqrt(150 / np.maximum(f, 150))).astype(np.float32))) * flutter * slow
        crackle = 0
        for fc, decay, rate, size in ((2700, 3600, 24, 1.), (5200, 5200, 16, .7), (760, 900, 3.5, 1.5)):
            count = int(rng.poisson(rate * seconds))
            train = np.zeros(CHUNK, dtype=np.float32)
            train[rng.integers(0, CHUNK, count)] = np.minimum(rng.pareto(2.2, count) + .2, 8) * size
            crackle = crackle + np.fft.rfft(train) * _ping(fc, decay)
        sides.append(roar + _unit(_back(n * _band(2800, 9000))) * (.1 * slow) + _back(crackle) * .5)
    return _stereo(*sides, cross=.3)


_BEDS = {"wind": _wind, "rain": _rain, "water": _water, "river": _river, "room": _room, "space": _space, "city": _city,
         "forest": _forest, "fire": _fire}


def _phases(seed, kind, run=0):
    return np.random.default_rng([seed, 10 + AMBIENCES.index(kind), run]).uniform(0, 2 * np.pi, 64)


# The RMS of each bed as its maker gives it (measured over 60 s; scripts/test_video_sound.py checks them), so a bed can
# be set to an RMS of 1 without being made twice.
BED_RMS = {"wind": 1.011, "rain": 1.146, "water": 2.76, "river": 2.886, "room": 1.167, "space": 0.707, "city": 1.167, "forest": 0.718, "fire": 0.812}


def _bed_level(kind) -> float:
    return BED_RMS.get(kind, 1.)


def _air(rng, n):
    """Noise above 10 kHz at the full rate, an RMS of 1."""
    return _unit(np.fft.irfft(_noise(rng, n) * _band(10000, 17000, 2, n, SR), n).astype(np.float32, copy=False))


def _bed_into(target, first, last, kind, gain, seed, run=0):
    """Add the bed to target[first:last] (stereo, at SR), at an RMS of 1 times `gain` (one value a sample, or None)."""
    ph, scale = _phases(seed, kind, run), 1 / _bed_level(kind)
    rise = np.sin(np.pi / 2 * np.arange(2 * OVERLAP) / (2 * OVERLAP)).astype(np.float32)
    n, c = last - first, 0
    while 2 * c * HOP < n:
        rng = np.random.default_rng([seed, 10 + AMBIENCES.index(kind), run, c])
        half = _BEDS[kind](rng, (c * HOP + np.arange(CHUNK)) / BR, ph)
        piece = np.stack([_double(half[:, 0]), _double(half[:, 1])], axis=1)
        if kind in AIR:
            for ch in range(2):
                piece[:, ch] += _air(rng, 2 * CHUNK) * np.float32(AIR[kind] / scale)
        if c:
            piece[:2 * OVERLAP] *= rise[:, None]
        piece[-2 * OVERLAP:] *= rise[::-1, None]
        a = 2 * c * HOP
        z = min(n, a + 2 * CHUNK)
        piece = piece[:z - a] * np.float32(scale)
        if gain is not None:
            piece *= gain[a:z, None]
        target[first + a:first + z] += piece
        c += 1


def bed(kind, seconds, seed=0):
    """One ambience bed on its own (stereo float32 at SR, an RMS of about 1), for tests and for listening."""
    out = np.zeros((round(seconds * SR), 2), dtype=np.float32)
    _bed_into(out, 0, len(out), kind, None, seed)
    return out


def _ambience_into(target, sound_plan, seed):
    """Every bed of the plan, at its level and with its crossfades, added to `target` against a reference of 1."""
    count = len(target)
    for kind, control in bed_gains(sound_plan).items():
        live = control > 0
        edges = np.flatnonzero(np.diff(np.concatenate(([False], live, [False])).astype(np.int8)))
        for run, (a, z) in enumerate(zip(edges[::2], edges[1::2])):
            first, last = max(0, int((a - 1) * SR / CONTROL)), min(count, int(z * SR / CONTROL))
            if last <= first:
                continue
            gain = np.interp((first + np.arange(last - first)) / SR, np.arange(len(control)) / CONTROL, control)
            _bed_into(target, first, last, kind, gain.astype(np.float32), seed, run)


# -- one-shots: transition sounds and events ----------------------------------------------------------------------------

def _sweep(start, end, seconds, curve=1.):
    """The phase of a tone that moves from `start` to `end` hertz."""
    x = np.arange(int(seconds * SR)) / (seconds * SR)
    return 2 * np.pi * np.cumsum(start + (end - start) * x ** curve) / SR


def _whip(rng, flip=False):
    """A fast pass: air that brightens to the middle and falls away, crossing from one speaker to the other."""
    n = int(.42 * SR)
    x = np.arange(n) / n
    bright = np.sin(np.pi * x)
    air = _levelled(_shaped(rng, n, 250, 1400) * (1 - .7 * bright) + _shaped(rng, n, 1400, 7000) * bright * 1.2, .012)
    mono = air * np.sin(np.pi * x) ** 4
    pan = x[::-1] if flip else x
    return np.stack([mono * np.cos(np.pi / 2 * pan), mono * np.sin(np.pi / 2 * pan)], axis=1) * 1.4


def _zoom(rng, flip=False):
    """A rise into a hit: air and a tone that climb for a second, then a low thump with a burst on top."""
    rise, tail = int(1.0 * SR), int(.8 * SR)
    x = np.arange(rise) / rise
    climb = (_shaped(rng, rise, 300, 1500) * (1 - x) + _shaped(rng, rise, 1500, 6000) * x + _shaped(rng, rise, 5000, 11000) * x ** 3 * .6) * x ** 2.4 * .28
    climb += np.sin(_sweep(110, 520, 1.0, 2.)) * x ** 3 * .1
    t = np.arange(tail) / SR
    hit = np.sin(2 * np.pi * np.cumsum(46 + 60 * np.exp(-t * 26)) / SR) * np.exp(-t * 6.5) * np.minimum(1, t / .002)
    hit += _shaped(rng, tail, 180, 5200) * np.exp(-t * 28) * .55 + np.sin(2 * np.pi * 92 * t) * np.exp(-t * 9) * .3
    mono = np.concatenate((climb, hit))
    return np.stack([mono, mono], axis=1)


def _match(rng, flip=False):
    """A soft thud with a breath in front of it: two shots that meet on a shape."""
    lead, tail = int(.22 * SR), int(.4 * SR)
    x = np.arange(lead) / lead
    breath = _shaped(rng, lead, 700, 4200) * x ** 3 * .1
    t = np.arange(tail) / SR
    thud = np.sin(2 * np.pi * np.cumsum(72 + 60 * np.exp(-t * 40)) / SR) * np.exp(-t * 15) * np.minimum(1, t / .002)
    thud += _shaped(rng, tail, 1300, 5200) * np.exp(-t * 85) * .22 + np.sin(2 * np.pi * 196 * t) * np.exp(-t * 20) * .2
    mono = np.concatenate((breath, thud))
    return np.stack([mono, mono], axis=1)


def _particles(rng, flip=False):
    """A shimmer: hundreds of tiny high grains that gather to the cut and scatter after it."""
    n = int(1.4 * SR)
    out = np.zeros((n, 2))
    count = 420
    length = int(.045 * SR)
    at = np.clip(rng.normal(.5, .19, count), .02, .95)
    f = np.exp(rng.uniform(math.log(2400), math.log(9500), count))
    t = np.arange(length) / SR
    window = np.hanning(length)
    for i in range(count):
        a = min(n - length, int(at[i] * n))
        grain = np.sin(2 * np.pi * f[i] * t) * window * rng.uniform(.3, 1.)
        pan = rng.uniform(-.9, .9)
        out[a:a + length, 0] += grain * (1 - pan)
        out[a:a + length, 1] += grain * (1 + pan)
    out += (_shaped(rng, n, 4000, 11000) * .5)[:, None]
    x = np.arange(n) / n
    level = _smooth_level(out.mean(axis=1), .012)
    return out / (level + 1e-3 * level.max())[:, None] * (np.exp(-((x - .5) / .2) ** 2) * np.exp(-np.abs(x - .5) / .25))[:, None]


def _dissolve(rng, flip=False):
    """A slow breath of air under a dissolve: it swells to the middle of the mix and sinks again."""
    n = int(1.8 * SR)
    x = np.arange(n) / n
    shape = np.exp(-np.abs(x - .5) / .1) * np.sin(np.pi * x)          # a soft point at the middle, so the peak is the cut
    left, right = (_shaped(rng, n, 380, 2600) + .4 * _shaped(rng, n, 2600, 7000) for _ in range(2))
    out = np.stack([left + .5 * right, right + .5 * left], axis=1)
    level = _smooth_level(out.mean(axis=1), .012)
    return out / (level + 1e-3 * level.max())[:, None] * shape[:, None]


def _sub(rng, flip=False):
    """A sub hit for a fade to black: a deep note that drops as it rings, with enough above it to carry on small speakers."""
    n = int(2.4 * SR)
    t = np.arange(n) / SR
    phase = 2 * np.pi * np.cumsum(37 + 24 * np.exp(-t * 5)) / SR
    body = (np.sin(phase) + .3 * np.sin(2 * phase) + .14 * np.sin(3 * phase)) * np.exp(-t * 2.1) * (1 + .9 * np.exp(-t * 28))
    body += _levelled(_shaped(rng, n, 70, 320), .012) * np.exp(-t * 13) * .35
    mono = body * np.minimum(1, t / .008) * np.clip((t[-1] - t) / .3, 0, 1)
    return np.stack([mono, mono], axis=1)


_SHOTS = {"whip": _whip, "zoom": _zoom, "match": _match, "particles": _particles, "dissolve": _dissolve, "fade": _sub,
          "sub": _sub, "shimmer": _particles, "swell": _dissolve}


def one_shot(kind, rng, flip=False):
    """(stereo float32 whose loudest 10 ms has an RMS of 1, the sample index of that peak) for a transition sound or an
    event. The older effects (boom, splat, sting, riser, pop, whoosh, impact, steps, gasp) come from core/video_audio."""
    if kind in _SHOTS:
        sound = _SHOTS[kind](rng, flip)
    else:
        from core import video_audio
        mono = video_audio.sfx(kind, rng)
        sound = np.stack([mono, mono], axis=1)
    at, level = peak(sound)
    return (sound / (level or 1.)).astype(np.float32), at


def _place(target, sound, at, when, gain):
    """Add a one-shot so that its peak (sample `at` of it) falls on the time `when`."""
    start = round(when * SR) - at
    a, z = max(0, start), min(len(target), start + len(sound))
    if z > a:
        target[a:z] += sound[a - start:z - start] * np.float32(gain)


def _hits_into(target, sound_plan, seed, transitions=True):
    """The transition sounds on their cuts and the events at their times, against a reference of 1."""
    rng = np.random.default_rng([seed, 2])
    placed = []
    for cue in sound_plan["cues"] if transitions else []:
        if cue["sound"] in HIT_DB:
            sound, at = one_shot(cue["sound"], rng, flip=bool(cue["index"] % 2))
            _place(target, sound, at, cue["t"], 10 ** (HIT_DB[cue["sound"]] / 20))
            placed.append(cue["sound"])
    rng = np.random.default_rng([seed, 3])
    for n, e in enumerate(sound_plan["events"]):
        sound, at = one_shot(e["kind"], rng, flip=bool(n % 2))
        if e["level"] > 0:
            _place(target, sound, at, e["t"], e["level"] * 10 ** (EVENT_DB / 20))
    return placed


# -- the cinematic score ------------------------------------------------------------------------------------------------
# A score that follows the shot list. Its beat is fitted to the cuts: every cut far enough from its neighbours gets a
# bar line exactly on it, and the beats between two such cuts share the gap evenly, so the tempo breathes by a few
# percent instead of the cuts drifting off the grid. The harmony walks a slow minor cycle, turns to the dominant in the
# bar before a marked moment and lifts on it, and comes home to the tonic on the last shot. Sustained strings (two
# detuned wavetable voices a note, a filter that opens with the swell), a low pulse and a string figure as it builds,
# a soft bell line, and a hall made by convolving with a decaying noise tail.

RATE = 24000              # the score is made at half the rate (nothing in it reaches past 11 kHz) and doubled
TABLE = 4096
MIN_GAP = 1.5             # cuts closer than this to a bar line that is already there get an accent, not a bar line
BPM_RANGE = (60., 92.)
CYCLE = ("i", "VI", "III", "VII", "i", "VI", "iv", "V")
CHORDS = {"i": (0, 3, 7), "VI": (8, 0, 3), "III": (3, 7, 10), "VII": (10, 2, 5), "iv": (5, 8, 0), "V": (7, 11, 2)}
# The bell line over each chord: two notes a bar, in semitones above the tonic.
LINE = {"i": ((7, 3), (3, 7)), "VI": ((3, 0), (8, 7)), "III": ((7, 10), (10, 7)), "VII": ((5, 2), (2, 5)),
        "iv": ((5, 8), (8, 5)), "V": ((7, 11), (2, 11))}
KEYS = ((45, "A"), (48, "C"), (50, "D"), (52, "E"), (43, "G"))      # the tonic (MIDI) and its name; always minor


def _group(beats):
    """Beats between two cuts as bars of three to five."""
    if beats <= 5:
        return [beats]
    bars, rest = divmod(beats, 4)
    return {0: [4] * bars, 1: [4] * (bars - 1) + [5], 2: [4] * (bars - 1) + [3, 3], 3: [4] * bars + [3]}[rest]


def grid(sound_plan) -> dict:
    """The score's bars for a plan: {bpm, bars: [{t, seconds, beats, beat, cut, chord, rise: [from, to]}], anchors (the
    cuts on bar lines), minor (the cuts that are not), marks, final (where the last section starts), local_bpm}."""
    total = sound_plan["seconds"]
    cuts = [c["t"] for c in sound_plan["cues"] if 0 < c["t"] < total and not c.get("end")]
    anchors = [0.]
    for m in sorted(sound_plan["marks"]):
        if all(abs(m - a) >= MIN_GAP for a in anchors) and total - m >= MIN_GAP:
            anchors.append(m)
    for c in cuts:
        if all(abs(c - a) >= MIN_GAP for a in anchors) and total - c >= MIN_GAP:
            anchors.append(c)
    anchors = sorted(anchors) + [total]
    gaps = np.diff(anchors)
    best = None
    for bpm in np.arange(BPM_RANGE[0], BPM_RANGE[1] + .25, .5):
        beat = 60 / bpm
        counts = np.maximum(2, np.round(gaps / beat))
        cost = float(np.sum(gaps * (gaps / counts / beat - 1) ** 2) / np.sum(gaps)) + 2e-5 * ((bpm - 72) / 72) ** 2
        if best is None or cost < best[0] - 1e-12:
            best = (cost, float(bpm), counts.astype(int))
    _, bpm, counts = best
    bars = []
    for start, gap, count in zip(anchors, gaps, counts):
        beat, at = gap / count, start
        for n, size in enumerate(_group(int(count))):
            bars.append({"t": at, "seconds": size * beat, "beats": size, "beat": beat, "cut": n == 0 and start > 0})
            at += size * beat
    inner = anchors[1:-1]
    final = None
    if inner:
        final = inner[-1] if total - inner[-1] >= 2.2 or len(inner) < 2 else inner[-2]
    elif len(bars) > 2:
        final = bars[-1]["t"]
    marks = [m for m in sound_plan["marks"] if m in anchors and (final is None or m < final - 1e-6)]
    if not marks and total >= 12:
        open_cuts = [a for a in inner if a >= 4 and (final is None or a < final - 1e-6)]
        if open_cuts:
            marks = [min(open_cuts, key=lambda a: abs(a - .62 * total))]     # nothing marked: the cut nearest two thirds through
    # How hard the score plays over time: a base that rises a little with each mark, a climb into each mark, a slow
    # release after it, a last lift into the final section and a long fall to the end.
    points, before, base = [(0., .28)], 0., .3
    for m in marks:
        climb = min(10., .7 * (m - before))
        points += [(m - climb, base), (m, 1.), (m + 2., .8), (m + 5., min(.55, base + .15))]
        before, base = m, min(.5, base + .08)
    if final is not None:
        points += [(final - min(6., .6 * (final - before)), base), (final, .72)]
    points.append((total, .3))
    kept = [points[0]]
    for t, v in points[1:]:
        if t > kept[-1][0] + 1e-3 and t <= total:
            kept.append((t, v))
    level = lambda t: float(np.interp(t, [k[0] for k in kept], [k[1] for k in kept]))      # noqa: E731
    step = 0
    for n, bar in enumerate(bars):
        bar["rise"] = [round(level(bar["t"]), 4), round(level(bar["t"] + bar["seconds"]), 4)]
        ends = bars[n + 1]["t"] if n + 1 < len(bars) else total
        bar["mark"] = any(abs(bar["t"] - m) < 1e-6 for m in marks)
        bar["last"] = final is not None and bar["t"] >= final - 1e-6
        if bar["mark"]:
            bar["chord"], step = "VI", 2
        else:
            bar["chord"] = CYCLE[step % len(CYCLE)]
            step += 1
        bar["leads"] = any(abs(ends - m) < 1e-6 for m in marks) or (final is not None and abs(ends - final) < 1e-6)
    for n, bar in enumerate(bars):
        if bar["leads"] and n and not bar["last"]:
            bar["chord"] = "V"                       # the dominant in the bar before a marked moment or the homecoming
            if n > 1 and not bars[n - 1]["mark"] and not bars[n - 1]["leads"]:
                bars[n - 1]["chord"] = "iv"
    home = [b for b in bars if b["last"]]
    for n, bar in enumerate(home):
        bar["chord"] = "i" if n in (0, len(home) - 1) else ("VI", "iv")[(n - 1) % 2]
    if final is None:
        bars[-1]["chord"] = "i"
    local = [60 / b["beat"] for b in bars]
    return {"bpm": bpm, "bars": bars, "anchors": anchors[1:-1], "minor": [c for c in cuts if c not in anchors], "marks": marks,
            "final": final, "local_bpm": [round(float(min(local)), 2), round(float(max(local)), 2)], "level": kept}


@lru_cache(maxsize=None)
def _table(harmonics, rolloff, bump=0.):
    """One period of a string-like wave: `harmonics` partials falling off by `rolloff`, with a soft formant bump."""
    x = np.arange(TABLE) / TABLE
    wave = sum(np.sin(2 * np.pi * k * x) / k ** rolloff * (1 + bump * math.exp(-((k - 4) / 2) ** 2)) for k in range(1, harmonics + 1))
    return (wave / np.sqrt(np.mean(wave ** 2)) * .7071).astype(np.float32)


def _bright(frequency):
    """The bright table with as many partials as fit under the score's rate for this note."""
    for harmonics in (18, 12, 8, 5, 3):
        if harmonics * frequency < 11000:
            return _table(harmonics, 1.05, .5)
    return _table(1, 1., 0.)


@lru_cache(maxsize=None)
def _hall():
    """The hall: 2.6 s of noise that dies away, its top faster than its body, different in each ear, after a short
    gap. Each side has an energy of 1, so a steady sound comes back from it as loud as it went in."""
    rng = np.random.default_rng(0x4A11)
    n = int(2.6 * RATE)
    t = np.arange(n) / RATE
    dull = 1 / np.sqrt(1 + (np.fft.rfftfreq(n, 1 / RATE) / 2200) ** 4)
    out = np.zeros((n, 2), dtype=np.float32)
    gap = int(.018 * RATE)
    for ch in range(2):
        body = np.fft.irfft(np.fft.rfft(rng.standard_normal(n)) * dull, n)
        tail = (rng.standard_normal(n) * np.exp(-t * 6.) * .45 + body / np.sqrt(np.mean(body ** 2)) * np.exp(-t * 2.7)) * np.minimum(1, t / .01)
        tail = np.concatenate((np.zeros(gap), tail[:n - gap]))
        out[:, ch] = tail / np.sqrt(np.sum(tail ** 2))
    return out


def _convolve(x, tail):
    """x through the hall's tail (one channel each), in blocks by FFT."""
    block, size = 1 << 17, 1 << 18
    spectrum = np.fft.rfft(tail, size)
    out = np.zeros(len(x) + size, dtype=np.float32)
    for a in range(0, len(x), block):
        piece = x[a:a + block]
        out[a:a + size] += np.fft.irfft(np.fft.rfft(piece, size) * spectrum, size).astype(np.float32, copy=False)
    return out[:len(x)]


def _double(x):
    """24 kHz to 48 kHz: the even samples are the input, the odd ones a windowed-sinc half-sample interpolation."""
    taps = np.arange(-16, 16) + .5
    h = (np.sinc(taps) * np.blackman(len(taps))).astype(np.float32)
    h /= h.sum()
    out = np.empty(len(x) * 2, dtype=np.float32)
    out[0::2] = x
    out[1::2] = np.convolve(x, h, mode="full")[16:16 + len(x)]
    return out


def _mtof(note):
    return 440. * 2 ** ((note - 69) / 12)


def score(project, sound_plan=None, info=None):
    """The cinematic score for a validated project: stereo float32 at SR, as long as the video, its peak at -1.5 dBFS
    times the music volume (as the other moods give it). `info`, when given, is filled with the tempo and the bars."""
    sp = sound_plan or plan(project)
    total, volume = sp["seconds"], project["music"]["volume"]
    count = round(total * SR)
    if volume <= 0 or not count:
        return np.zeros((count, 2), dtype=np.float32)
    g = grid(sp)
    seed = seed_of(project)
    rng = np.random.default_rng([seed, 1])
    tonic, key = KEYS[seed % len(KEYS)]
    n = (count + 1) // 2
    dry, send = np.zeros((n, 2), dtype=np.float32), np.zeros((n, 2), dtype=np.float32)
    dark = _table(6, 1.7)
    ramp = np.arange(int(8 * RATE), dtype=np.uint32)          # phase steps; a note's index is ramp * step, wrapping
    sine = np.sin(2 * np.pi * np.arange(TABLE) / TABLE).astype(np.float32)
    shift = np.uint32(32 - int(math.log2(TABLE)))

    def lookup(m, frequency, start=0.):
        """Table indexes for m samples of a tone: 32-bit phase that wraps on its own."""
        nonlocal ramp
        if m > len(ramp):
            ramp = np.arange(m, dtype=np.uint32)
        step = np.uint32(int(round(frequency * 2 ** 32 / RATE)) & 0xFFFFFFFF)
        return (ramp[:m] * step + np.uint32(int(start * 2 ** 32) & 0xFFFFFFFF)) >> shift
    level = lambda t: float(np.interp(t, [k[0] for k in g["level"]], [k[1] for k in g["level"]]))      # noqa: E731

    def put(at, left, right, wet):
        a = int(round(at * RATE))
        if a < 0:
            left, right, a = left[-a:], right[-a:], 0
        m = min(len(left), n - a)
        if m > 0:
            dry[a:a + m, 0] += left[:m]
            dry[a:a + m, 1] += right[:m]
            if wet:
                send[a:a + m, 0] += left[:m] * np.float32(wet)
                send[a:a + m, 1] += right[:m] * np.float32(wet)

    def string(at, length, note, gain, rise, pan=0., attack=.8, release=1.2, glow=1., wet=.5):
        """A sustained note: two voices a few cents apart, one to each side; the filter opens as it swells."""
        m = min(int((length + release) * RATE), n - int(round(at * RATE)))
        if m <= 0:
            return
        hold, up, down = min(m, int(length * RATE)), int(attack * RATE), int(release * RATE)
        shape = np.ones(m, dtype=np.float32)
        k = min(up, m)
        shape[:k] = (.5 - .5 * np.cos(np.pi * np.arange(k) / up)).astype(np.float32)
        k = min(down, m - hold)
        shape[hold:hold + k] *= (.5 + .5 * np.cos(np.pi * np.arange(k) / down)).astype(np.float32)
        shape[hold + k:] = 0
        swell = np.full(m, rise[1], dtype=np.float32)
        swell[:hold] = np.linspace(rise[0], rise[1], hold, dtype=np.float32)
        loud = shape * (np.float32(gain) * (np.float32(.4) + np.float32(.6) * swell))
        open_ = np.clip(np.float32(.2 * glow) + np.float32(.8 * glow) * swell, 0, 1) * shape
        f = _mtof(note)
        bright = _bright(f * 1.01)
        sides = []
        for ch, cents in ((0, -7.), (1, 7.)):
            index = lookup(m, f * 2 ** (cents / 1200), rng.uniform(0, 1))
            x = dark[index]
            x += open_ * (bright[index] - x)
            sides.append(x * (loud * np.float32(1 + (pan if ch else -pan) * .5)))
        put(at, sides[0] + np.float32(.35) * sides[1], sides[1] + np.float32(.35) * sides[0], wet)

    def pluck(at, note, gain, pan=0., decay=3., seconds=1.6, wet=.4, bright=.35):
        """A plucked string: the same wave with a fast start and a falling tail that darkens as it dies."""
        m = int(seconds * RATE)
        t = np.arange(m) / RATE
        f = _mtof(note)
        index = lookup(m, f)
        x = dark[index] + (bright * np.exp(-t * decay * 3)).astype(np.float32) * (_bright(f)[index] - dark[index])
        x = x * (np.minimum(1, t / .006) * np.exp(-t * decay) * np.clip((seconds - t) / .05, 0, 1) * gain).astype(np.float32)
        put(at, x * np.float32(1 - pan * .5), x * np.float32(1 + pan * .5), wet)

    def bell(at, note, gain, pan=0.):
        """A soft bell or felt piano note: a few partials that each die at their own speed."""
        m = int(3.2 * RATE)
        t = (np.arange(m) / RATE).astype(np.float32)
        f = _mtof(note)
        x = sum(sine[lookup(m, f * k)] * (amount * np.exp(-t * np.float32(decay)))
                for k, amount, decay in ((1, 1., 1.3), (2, .32, 2.3), (3, .11, 3.6), (4.1, .04, 6.)) if f * k < 11000)
        x = x * (np.minimum(1, t / .012) * np.clip((3.2 - t) / .1, 0, 1) * np.float32(gain))
        put(at, x * np.float32(1 - pan * .5), x * np.float32(1 + pan * .5), .6)

    def thump(at, gain):
        """The low pulse under a build."""
        t = np.arange(int(.45 * RATE)) / RATE
        x = (np.sin(2 * np.pi * np.cumsum(47 + 34 * np.exp(-t * 30)) / RATE) * np.exp(-t * 8.5) * np.minimum(1, t / .003) * gain).astype(np.float32)
        put(at, x, x, .12)

    def noise(seconds, lo, hi):
        m = int(seconds * RATE)
        f = np.fft.rfftfreq(m, 1 / RATE)
        f[0] = 1e-3
        x = np.fft.irfft(np.fft.rfft(rng.standard_normal(m)) / np.sqrt(1 + (lo / f) ** 4) / np.sqrt(1 + (f / hi) ** 4), m)
        return x / np.sqrt(np.mean(x ** 2))

    def arrival(at, gain):
        """A marked moment: a deep hit, a wash of air that hangs after it, and a rise that leads into it."""
        t = np.arange(int(2.4 * RATE)) / RATE
        boom = np.sin(2 * np.pi * np.cumsum(38 + 40 * np.exp(-t * 9)) / RATE)
        boom = ((boom + .25 * np.sin(2 * np.pi * 76 * t)) * np.exp(-t * 2.4) * np.minimum(1, t / .004) * gain * .6).astype(np.float32)
        put(at, boom, boom, .25)
        wash = [(noise(2.4, 3000, 10000) * np.exp(-t * 2.2) * np.minimum(1, t / .01) * gain * .1).astype(np.float32) for _ in range(2)]
        put(at, wash[0], wash[1], .5)
        lead = min(3., at - .1)
        if lead > .6:
            x = np.arange(int(lead * RATE)) / (lead * RATE)
            rise_ = ((noise(lead, 500, 2500) * (1 - x) + noise(lead, 2500, 9000) * x) * x ** 2.6 * gain * .16).astype(np.float32)
            put(at - lead, rise_, rise_, .4)

    bars = g["bars"]
    home = [b for b in bars if b["last"]]
    for j, bar in enumerate(bars):
        tones = [(tonic + o) % 12 for o in CHORDS[bar["chord"]]]
        voiced = sorted(pc + 12 * round((61 - pc) / 12) for pc in tones)
        root = 33 + (tones[0] - 33) % 12
        rise, length = bar["rise"], bar["seconds"]
        ending = bool(home) and bar is home[-1]
        attack = .3 if bar["mark"] else min(1.1, .42 * length) if not bar["cut"] else min(.7, .3 * length)
        string(bar["t"], length, root, .2, rise, 0., attack=attack, glow=.4, wet=.3)
        string(bar["t"], length, root + 12, .13, rise, 0., attack=attack, glow=.5, wet=.4)
        for note, pan in zip(voiced, (-.6, 0., .6)):
            string(bar["t"], length, note, .2, rise, pan, attack=attack)
        top = max(rise)
        for note, pan in zip(voiced[1:], (.5, -.5)):          # the octave above: faint at rest, full at the top of a build
            string(bar["t"], length, note + 12, .05 + .12 * min(1., max(0., (top - .5) / .4)), rise, pan, attack=attack, glow=.9)
        if ending:
            string(bar["t"], length, tonic + 36, .07, rise, 0., attack=min(1.5, .5 * length), glow=.4, wet=.7)
        # The bell line: on the bar and half way through it, from the first cut on; the tonic at the very end.
        if j and (bar["t"] >= (g["anchors"][0] if g["anchors"] else 0) - 1e-6):
            first, second = LINE[bar["chord"]][j % 2]
            soft = .1 * (.55 + .45 * top)
            if ending:
                bell(bar["t"], tonic + 36, soft * 1.2, 0.)
            else:
                bell(bar["t"], tonic + 24 + first, soft, -.25)
                if bar["beats"] >= 3 and not bar["leads"]:
                    bell(bar["t"] + bar["beat"] * ((bar["beats"] + 1) // 2), tonic + 24 + second, soft * .8, .25)
        for k in range(bar["beats"]):
            at = bar["t"] + k * bar["beat"]
            push = min(1., max(0., (level(at) - .36) / .5))
            if push > 0 and not bar["last"]:
                thump(at, .36 * push * (1. if k == 0 else .55))
            drive = min(1., max(0., (level(at) - .5) / .4))
            if drive > 0 and not bar["last"]:
                for half in range(2):
                    step = 2 * k + half
                    pluck(at + half * bar["beat"] / 2, voiced[(0, 1, 2, 1)[step % 4]] + 12, .1 * drive * (1. if half == 0 else .7),
                          pan=(.5, -.5)[step % 2], decay=9., seconds=.5, wet=.3, bright=.8)
        if bar["mark"]:
            arrival(bar["t"], 1.)
        elif bar["last"] and bar is home[0]:
            arrival(bar["t"], .55)
        elif bar["cut"]:
            pluck(bar["t"], root + 12, .24, 0., decay=2.2, seconds=1.8)
            pluck(bar["t"], root + 19, .14, .3, decay=2.6, seconds=1.6)
    for cut in g["minor"]:                 # a cut between bar lines still gets its note
        bar = max((b for b in bars if b["t"] <= cut), key=lambda b: b["t"])
        pluck(cut, 33 + ((tonic + CHORDS[bar["chord"]][0]) % 12 - 33) % 12 + 24, .16, -.3, decay=3., seconds=1.2)
    hall = _hall()
    out = np.empty((n * 2, 2), dtype=np.float32)
    for ch in range(2):
        out[:, ch] = _double(dry[:, ch] + .55 * _convolve(send[:, ch], hall[:, ch]))
    out = out[:count]
    _fade_ends(out, 2.)
    top = float(np.max(np.abs(out)))
    if top:
        out *= (10 ** (-1.5 / 20) / top) * volume
    if info is not None:
        info.update({"bpm": g["bpm"], "local_bpm": g["local_bpm"], "key": key + " minor", "bars": len(bars),
                     "cuts_on_bar_lines": len(g["anchors"]), "cuts_between": len(g["minor"]),
                     "marks": [round(m, 3) for m in g["marks"]], "final": None if g["final"] is None else round(g["final"], 3),
                     "chords": [b["chord"] for b in bars]})
    return out


# -- the mix ------------------------------------------------------------------------------------------------------------

def _fade_ends(x, tail, head=.03):
    """A 30 ms fade in and a fade out over the last `tail` seconds; only the ends are touched."""
    count = len(x)
    a = min(count, int(head * SR) + 1)
    x[:a] *= (np.arange(a) / SR / head).clip(0, 1).astype(np.float32)[:, None]
    z = min(count, int(tail * SR) + 1)
    x[count - z:] *= (.5 - .5 * np.cos(np.pi * np.clip(np.arange(z)[::-1] / (tail * SR), 0, 1))).astype(np.float32)[:, None]


def _rms(x):
    """The RMS of a long float32 array, in pieces so it is never copied whole as float64."""
    total, step = 0., 1 << 20
    for a in range(0, len(x), step):
        total += float(np.sum(x[a:a + step].astype(np.float64) ** 2))
    return math.sqrt(total / x.size) if x.size else 0.


def _music_for(p, sound_plan, info):
    if p["music"]["mood"] == CINEMATIC:
        return score(p, sound_plan, info)
    from core import video_audio
    return video_audio._music(p, transitions=False)      # this module places the transition sounds, on the cut


def stems(project) -> dict:
    """The parts of a designed soundtrack on their own, for tests and measurements: {plan, music, ambience, hits, score}.
    The ambience and the hits are against a reference of 1 (the music's level between lines)."""
    sp, seed, info = plan(project), seed_of(project), {}
    count = round(sp["seconds"] * SR)
    ambience, hits = np.zeros((count, 2), dtype=np.float32), np.zeros((count, 2), dtype=np.float32)
    _ambience_into(ambience, sp, seed)
    _hits_into(hits, sp, seed)
    return {"plan": sp, "music": _music_for(project, sp, info), "ambience": ambience, "hits": hits, "score": info}


def mix(project, report=None):
    """The designed soundtrack of a validated project (not a Story Short): stereo float32 at SR.

    Music (the cinematic score, or the project's mood without its old transition sound), the ambience beds under it,
    the transition sounds and events, and the narration over all of it when the video is narrated."""
    from core import video_audio as legacy
    p = project
    sp, seed, info = plan(p), seed_of(p), {}
    count = round(sp["seconds"] * SR)
    volume = p["music"]["volume"]
    cinematic = p["music"]["mood"] == CINEMATIC
    music = _music_for(p, sp, info)
    fx = np.zeros((count, 2), dtype=np.float32)
    _ambience_into(fx, sp, seed)
    placed = _hits_into(fx, sp, seed)
    _fade_ends(fx, 2. if cinematic else 1.5)
    m_level = _rms(music)
    note = {"cues": len(sp["cues"]), "transitions": placed, "events": len(sp["events"]),
            "ambience": sorted({b["ambience"] for b in sp["beds"]} - {"none"}),
            "crossfades": [[round(f["t"], 3), f["seconds"]] for f in sp["crossfades"]], **({"score": info} if cinematic else {})}
    if not narrated(p):
        # No voice: the reference is the music itself, as loud as it would be at the default volume.
        ref = m_level * (.7 / volume) if volume > 0 and m_level > 0 else REF_ALONE
        fx *= np.float32(ref)
        music += fx
        knee = 10 ** (-3 / 20)
        over = np.abs(music) > knee
        music[over] = np.sign(music[over]) * (knee + (1 - knee) * np.tanh((np.abs(music[over]) - knee) / (1 - knee)))
        top = float(np.max(np.abs(music))) if count else 0.
        if top > legacy.MIX_PEAK:
            music *= legacy.MIX_PEAK / top
        if report is not None:
            report["sound"] = {**note, "reference_dbfs": round(20 * math.log10(max(ref, 1e-9)), 1)}
        return music
    from core import video_narration
    voice, stats = video_narration.track(p, SR)
    frame = SR // 100
    voice = np.pad(voice[:count], (0, max(0, count - len(voice))))
    frames = len(voice) // frame
    loud = np.sqrt((voice[:frames * frame].reshape(frames, frame) ** 2).mean(axis=1) + 1e-12)
    active = loud > (loud.max() * 10 ** (-40 / 20) if frames else 1)
    speaking = float(np.sqrt(np.mean(loud[active] ** 2))) if active.any() else 0.
    if speaking > 0:
        gain = 10 ** (legacy.VOICE_RMS_DB / 20) / speaking
        if stats["peak"] * gain > 10 ** (-3 / 20):
            gain = 10 ** (-3 / 20) / stats["peak"]
        voice = voice * gain
        speaking *= gain
    # The reference: where the music sits between lines at the default volume (BED_DB under the speaking voice).
    ref = speaking * 10 ** (legacy.BED_DB / 20) if speaking > 0 else REF_ALONE
    bed = ref * (volume / .7) / m_level if m_level > 0 else 0.
    duck = legacy._envelope(active, frame)
    duck = np.pad(duck[:count], (0, max(0, count - len(duck))), constant_values=1.0)
    # The voice ducks the music by DUCK_DB as before, and the beds and effects (already lower) by half of it.
    music *= (np.float32(bed) * duck)[:, None]
    fx *= (np.float32(ref) * np.sqrt(duck))[:, None]
    music += fx
    energy = np.zeros(frames)
    if report is not None:
        for i in range(0, frames, 6000):
            piece = music[i * frame:min(frames, i + 6000) * frame].astype(np.float64)
            energy[i:i + 6000] = (piece.reshape(-1, frame, 2) ** 2).mean(axis=(1, 2))
    music += voice[:, None]
    top = float(np.max(np.abs(music))) if count else 0.
    scale = legacy.MIX_PEAK / top if top > legacy.MIX_PEAK else 1.
    if scale != 1.:
        music *= scale
    if report is not None:
        under = float(np.sqrt(np.mean(energy[active]))) if active.any() else 0.
        report.update({"lines": stats["lines"], "voice_clipped_samples": stats["clipped_samples"],
                       "voice_peak_dbfs": round(float(20 * np.log10(max(stats["peak"], 1e-9))), 1),
                       "mix_peak_dbfs": round(float(20 * np.log10(max(top * scale, 1e-9))), 1),
                       # Everything under the voice while it speaks: the music, the beds and the effects together.
                       "voice_over_music_db": round(float(20 * np.log10(speaking / under)), 1) if under > 0 and speaking > 0 else None,
                       "sound": {**note, "reference_dbfs": round(20 * math.log10(max(ref, 1e-9)), 1)}})
    return music.astype(np.float32, copy=False)
