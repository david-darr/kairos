"""The 2.5D World pack's acceptance sample (video-render-smoke --world): an original 9:16 narrated short told by four of
Kairos's own flat characters in three code-built sets (countryside, market, street), with the camera always moving, word
timed actions and sound effects, and punch captions.

The story is a simplified, general history of trade (people bartered surplus goods, markets grew where routes met, coins
made trade easier); it makes no specific dated claim. Characters: three of Kairos's flat starters (Mara, Theo, Rivet) and
one more original flat person made here (Odo). No channel's characters, no look-alikes.
"""
from core import character_store

TITLE = "How a crossroads became a town"


def characters():
    """The four flat specs, in cast order: 0 Mara, 1 Theo, 2 Rivet (a robot trader), 3 Odo."""
    odo = character_store.starter_flat("round", name="Odo", build="broad",
                                       outfit={"skin": "#8d5a3b", "hair": "#1d1d24", "hair_style": "buzz", "top": "#8d6bd1",
                                               "top_style": "sweater", "detail": "#f4f1e6", "pants": "#3d3d45", "shoes": "#e2574c",
                                               "shoe_style": "boots", "eyes": "#1d1310"})
    return [character_store.starter_flat("round"), character_store.starter_flat("triangle"), character_store.starter_flat("square"), odo]


def _act(word, on=None, action=None, expression=None, sfx=None, seconds=None):
    out = {"at": {"word": word}}
    for key, value in (("on", on), ("action", action), ("expression", expression), ("sfx", sfx), ("seconds", seconds)):
        if value is not None:
            out[key] = value
    return out


def _cam(word, shot, move, on="all", side=0):
    key = {"shot": shot, "move": move, "on": on, "side": side}
    if word is not None:
        key["at"] = {"word": word}
    return key


def _who(i, x, y, facing="camera", action="idle", expression="neutral", **more):
    return {"character": i, "x": x, "y": y, "facing": facing, "action": action, "expression": expression, **more}


FIELD = {"set": "countryside", "time": "day", "seed": 7, "extras": 3,
         "props": [{"kind": "box", "x": -.2, "y": .95, "size": 1}, {"kind": "tree", "x": -.95, "y": .6, "size": 1.1}]}
MARKET = {"set": "market", "time": "day", "seed": 3, "extras": 6,
          "props": [{"kind": "coins", "x": .55, "y": .12, "size": 1}, {"kind": "barrel", "x": -.85, "y": .3, "size": 1}]}
STREET = {"set": "street", "time": "day", "seed": 11, "extras": 6,
          "props": [{"kind": "lamp", "x": .95, "y": .1, "size": 1}, {"kind": "bench", "x": -.8, "y": .35, "size": 1}]}


def beats():
    """The seven world beats (cast numbers are this sample's character order; the smoke swaps in real ids)."""
    return [
        {"id": "field", "kind": "world", "transition": "cut",
         "say": "Long ago, three farmers grew far more grain than they could ever eat.",
         "world": {**FIELD, "cast": [_who(0, -.5, .25), _who(1, .1, .45, facing=0), _who(3, .55, .2, facing="left")],
                   "camera": [_cam(None, "wide", "dolly"), _cam(3, "medium", "orbit"), _cam(8, "close", "push", on=2, side=-.4)],
                   "actions": [_act(2, 0, "wave", "happy", "pop"), _act(3, 1, "nod"), _act(5, 2, "jump", sfx="impact"),
                               _act(7, 2, expression="surprised", sfx="sting"), _act(10, 0, "point", sfx="whoosh"),
                               _act(12, 1, "shrug", "happy", "pop")]}},
        {"id": "haul", "kind": "world", "transition": "whip",
         "say": "So they hauled the extra to a busy crossroads, and started to trade.",
         "world": {**FIELD, "cast": [_who(0, -.5, .25, move={"x": -.2, "y": .08, "at": {"word": 2}, "seconds": 2.4}),
                                     _who(1, .1, .45, facing=2), _who(3, .55, .2, facing=0)],
                   "camera": [_cam(None, "medium", "dolly", side=.4), _cam(5, "wide", "crane"), _cam(9, "medium", "orbit", on=1)],
                   "actions": [_act(2, sfx="steps"), _act(4, 2, "point", sfx="whoosh"), _act(8, 1, "jump", "surprised", "impact"),
                               _act(10, 2, "nod", "happy"), _act(12, 0, "wave", "happy", "sting")]}},
        {"id": "traders", "kind": "world", "transition": "cut",
         "say": "Traders came from every valley, and the crossroads became a market.",
         "world": {**MARKET, "cast": [_who(2, .35, .3, action="wave", expression="happy"), _who(0, -.45, .2, facing=0),
                                      _who(1, -.05, .55, facing=0)],
                   "camera": [_cam(None, "wide", "crane"), _cam(4, "medium", "dolly", on=0), _cam(8, "wide", "orbit", side=-.3)],
                   "actions": [_act(0, 0, "wave", sfx="pop"), _act(2, sfx="steps"), _act(4, 1, expression="surprised", sfx="gasp"),
                               _act(6, 2, "point", sfx="whoosh"), _act(8, 2, "jump", "happy", "boom"),
                               _act(10, 0, "nod")]}},
        {"id": "idea", "kind": "world", "transition": "zoom",
         "say": "Then someone had a bright idea: swap heavy sacks for little coins.",
         "world": {**MARKET, "cast": [_who(2, .35, .3, facing=1), _who(0, -.45, .2, facing=0), _who(1, -.05, .55, facing=0)],
                   "camera": [_cam(None, "close", "push", on=0, side=.3), _cam(5, "medium", "orbit"), _cam(9, "close", "push", on=0, side=-.3)],
                   "actions": [_act(1, 0, "think", "thinking", "riser"), _act(4, 0, "jump", "happy", "impact"),
                               _act(6, 1, "shrug", "worried", "whoosh"), _act(8, 2, "nod"),
                               _act(11, 0, "point", "happy", "sting")]}},
        {"id": "faster", "kind": "world", "transition": "cut",
         "say": "Coins were light, so trade grew faster than ever before.",
         "world": {**STREET, "cast": [_who(3, -.4, .3), _who(1, .2, .2, facing=0), _who(0, .65, .45, facing=1)],
                   "camera": [_cam(None, "low", "dolly"), _cam(3, "wide", "crane"), _cam(6, "medium", "orbit", on=1)],
                   "actions": [_act(0, 0, "jump", "happy", "pop"), _act(2, 2, "wave", sfx="whoosh"),
                               _act(4, 1, "walk", sfx="steps", seconds=1.6), _act(6, 1, "point", "surprised", "impact"),
                               _act(9, 2, "nod", "happy", "sting")]}},
        {"id": "town", "kind": "world", "transition": "cut",
         "say": "Shops opened, streets filled, and the little market grew into a town.",
         "world": {**STREET, "cast": [_who(3, -.4, .3, move={"x": -.15, "y": .65, "at": {"word": 2}, "seconds": 2.2}),
                                      _who(1, .2, .2, facing=0), _who(0, .65, .45, facing=1)],
                   "camera": [_cam(None, "medium", "dolly", side=-.3), _cam(2, "high", "orbit"), _cam(8, "wide", "crane", side=.3)],
                   "actions": [_act(0, 1, "point", sfx="pop"), _act(2, sfx="steps"), _act(5, 2, "wave", "happy", "whoosh"),
                               _act(8, 0, "jump", "happy", "boom"), _act(11, 1, "nod", "happy", "sting")]}},
        {"id": "today", "kind": "world", "transition": "cut",
         "say": "Today, that same small idea still moves money around the whole world.",
         "world": {**STREET, "cast": [_who(3, -.15, .65), _who(1, .2, .2), _who(0, .65, .45, facing=1)],
                   "camera": [_cam(None, "wide", "pull"), _cam(4, "medium", "orbit", on=0), _cam(8, "close", "push", on=1, side=.3)],
                   "actions": [_act(0, 0, "wave", sfx="whoosh"), _act(4, 2, "think", "thinking", "pop"),
                               _act(7, 1, "point", sfx="impact"), _act(9, 0, "nod", "happy"),
                               _act(11, 1, "jump", "happy", "sting")]}},
        {"id": "began", "kind": "world", "transition": "cut",
         "say": "And it all began with three friends and a pile of extra grain.",
         "world": {**STREET, "cast": [_who(3, -.3, .3, facing=1), _who(1, .2, .2, facing=0), _who(0, .65, .45, facing=1)],
                   "camera": [_cam(None, "medium", "orbit", side=.2), _cam(5, "wide", "pull"), _cam(9, "medium", "push", on=2, side=-.2)],
                   "actions": [_act(1, 0, "wave", "happy", "whoosh"), _act(4, 2, "nod", "happy", "pop"),
                               _act(6, 1, "shrug", sfx="steps"), _act(9, 2, "jump", "happy", "impact"),
                               _act(12, 0, "wave", "happy", "sting")]}},
    ]


def project_options():
    return {"look": "nordic", "aspects": ["9:16"], "fps": 30, "music": {"mood": "playful", "volume": .5},
            "narration": {"voice": "af_heart", "captions": True, "caption_style": "punch"}}


def with_ids(beats_, ids):
    """The beats with cast numbers swapped for the characters' ids."""
    for beat in beats_:
        for member in beat["world"]["cast"]:
            member["character"] = ids[member["character"]]
    return beats_


async def preview(project, keep, times=None):
    """Still frames of the sample through the render worker (a look pass before the render), kept as JPEGs and a sheet."""
    import asyncio
    from pathlib import Path
    from core import ffmpeg_tools, video_narration, video_render
    project = await asyncio.to_thread(video_narration.prepare, project["id"])
    if times is None:
        outline = video_render.outline(project)
        times = [b["start"] + (b["end"] - b["start"]) * f for b in outline for f in (.15, .7)][:12]
    frames = await video_render.preview(project["id"], project["aspects"][0], times)
    keep = Path(keep)
    keep.mkdir(parents=True, exist_ok=True)
    for t, raw in zip(times, frames):
        (keep / f"preview-{t:06.2f}.jpg").write_bytes(raw)
    (keep / "preview-contact.png").write_bytes(ffmpeg_tools.contact_sheet(frames, 4))
    return {"times": times, "notes": video_render._last_preview.get(project["id"], {}).get("notes", [])}


async def deterministic(project, times=(1.0, 9.5, 21.0)):
    """The same frames drawn by two separate mounts of the player (two preview jobs): byte for byte the same?"""
    from core import video_render, video_store
    seconds = video_store.duration(project)
    times = [t for t in times if t < seconds]
    first = await video_render.preview(project["id"], project["aspects"][0], times)
    second = await video_render.preview(project["id"], project["aspects"][0], times)
    return {"times": times, "same": [a == b for a, b in zip(first, second)]}
