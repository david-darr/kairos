"""The Cinematic film pack's acceptance film (Studio Film and Video Upgrade plan, step S3): the seven-scene, 30 second
brief as a project, so the film renders through the normal path and the checks draw the same shots.

Seven scenes and a wordmark: a hand reaching in mist (0 to 4 s), a flight through snowy mountains (4 to 8), slow rain
clouds (8 to 12), a turning spiral galaxy (12 to 17), a macro eye with rings of light (17 to 21), a pink ruler crossing a
purple galaxy (21 to 25), a twilight river (25 to 28) that fades to black under a white wordmark (28 to 30). The joins
are particle dissolves, match cuts, a dissolve, a zoom blur and a fade to black. 1920 x 1080 at 30 frames a second, with
the built-in music as a placeholder soundtrack (sound designed to picture is step S4).

Every environment, the hand and the ruler are made in code (static/motion/filmworlds.js); nothing is downloaded.
"""
from __future__ import annotations

TITLE = "Seven scenes"
LOOK = "kairos"
WORDMARK = "KAIROS"


def beats(wordmark: str = WORDMARK) -> list[dict]:
    return [
        {"id": "hand", "kind": "shot", "shot": {
            "seconds": 4, "environment": "mist", "subject": {"kind": "hand"}, "seed": 3,
            "camera": [{"at": 0, "pos": [.09, -.04, .98], "look": [-.01, -.03, 0], "lens": 65, "fstop": 2.8},
                       {"at": 1, "pos": [.15, .03, .7], "look": [.03, .04, 0], "lens": 70, "fstop": 2.8, "ease": "out"}],
            "atmosphere": {"mist": .7, "fog": .45, "dust": .5}, "into_next": "particles", "into_seconds": 1.2}},
        {"id": "peaks", "kind": "shot", "shot": {
            "seconds": 4, "environment": "mountains", "seed": 11,
            "camera": [{"at": 0, "pos": [-60, 345, 1250], "look": [0, 260, -1200], "lens": 24, "fstop": 8},
                       {"at": .5, "pos": [10, 300, 420], "look": [20, 300, -2400], "lens": 25, "fstop": 8},
                       {"at": 1, "pos": [50, 290, -420], "look": [0, 360, -3800], "lens": 26, "fstop": 8}],
            "atmosphere": {"mist": .4, "fog": .25, "snow": .55}, "into_next": "dissolve", "into_seconds": 1.0}},
        {"id": "rain", "kind": "shot", "shot": {
            "seconds": 4, "environment": "clouds", "seed": 5,
            "camera": [{"at": 0, "pos": [0, 1480, 0], "look": [260, 1650, -3000], "lens": 30, "fstop": 4},
                       {"at": 1, "pos": [50, 1505, -190], "look": [300, 1690, -3000], "lens": 33, "fstop": 4}],
            "atmosphere": {"rain": .9, "fog": .2}, "grade": {"exposure": .4}, "into_next": "particles", "into_seconds": 1.2}},
        {"id": "galaxy", "kind": "shot", "shot": {
            "seconds": 5, "environment": "galaxy", "seed": 7,
            "camera": [{"at": 0, "pos": [-.8, 1.7, 8.8], "look": [0, 0, 0], "lens": 38, "fstop": 8},
                       {"at": 1, "pos": [.5, 1.0, 6.2], "look": [0, .05, 0], "lens": 42, "fstop": 8, "ease": "inout"}],
            "into_next": "match", "into_seconds": .8}},
        {"id": "eye", "kind": "shot", "shot": {
            "seconds": 4, "environment": "eye", "seed": 2, "tint": "#2f6fb5",
            "camera": [{"at": 0, "pos": [.007, .003, .150], "look": [0, 0, .0105], "lens": 100, "fstop": 16},
                       {"at": 1, "pos": [.002, .001, .080], "look": [0, 0, .0105], "lens": 100, "fstop": 16}],
            "into_next": "zoomblur", "into_seconds": .7}},
        {"id": "ruler", "kind": "shot", "shot": {
            "seconds": 4, "environment": "galaxy", "seed": 21, "tint": "#8a3df0",
            "subject": {"kind": "ruler", "color": "#ff4f9e", "scale": 3.4},
            "camera": [{"at": 0, "pos": [-.15, 1.02, 7.7], "look": [0, .5, 0], "lens": 45, "fstop": 2.8},
                       {"at": 1, "pos": [.25, .94, 7.3], "look": [0, .5, 0], "lens": 45, "fstop": 2.8}],
            "into_next": "match", "into_seconds": .8}},
        {"id": "river", "kind": "shot", "shot": {
            "seconds": 3, "environment": "river", "seed": 4,
            "camera": [{"at": 0, "pos": [0, 1.7, 74], "look": [0, 5, -300], "lens": 28, "fstop": 5.6},
                       {"at": 1, "pos": [1.5, 2.2, 30], "look": [0, 6.5, -300], "lens": 28, "fstop": 5.6}],
            "atmosphere": {"mist": .5, "fog": .2}, "into_next": "fade-black", "into_seconds": 1.4}},
        {"id": "mark", "kind": "shot", "text": wordmark, "shot": {"seconds": 2, "environment": "void", "text_at": 0}},
    ]


def options() -> dict:
    return {"look": LOOK, "fps": 30, "aspects": ["16:9"], "music": {"mood": "calm", "volume": .6}}


def project(video_id: str = "f115a3b7e000") -> dict:
    """The film as a whole project (not stored), for the player checks."""
    return {"id": video_id, "title": TITLE, "bpm": 120, "beats": beats(), **options()}
