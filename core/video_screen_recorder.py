"""One screen recording for a Studio film, from the person's yes to the stored recording.

`record` checks and asks (core/video_screen_gate.py), sends the approved plan to the desktop app's recorder
(electron/screenRecorder.js, over core/design_render_bridge.py) and writes what comes back into the video
(core/video_recordings.py). Before a text is typed the recorder sends what the page says of the field, and this side, not the
page and not the recorder, says whether it may. A recording that fails, is refused or is stopped leaves nothing.

Host feature `studio_screen_recordings`. Followed as it goes by core/video_screen_takes.py.
"""
from __future__ import annotations

import base64
import binascii

from core import design_render_bridge, host_features, video_recordings, video_screen_gate

FEATURE = "studio_screen_recordings"
IN_PART = 8             # pictures in one part (electron/screenRecorder.js IN_PART)


def _source(source) -> dict:
    """What the recorder opens: the demo, or the app at the version the person said yes to."""
    if source["kind"] == "demo":
        return {"kind": "demo"}
    return {"kind": "make", "path": f"/api/makes/{source['id']}/frame?v={source['version']}&channel=kscreen{source['id'][:6]}"}


class _Listener:
    """Takes the recorder's parts in order: pictures into the recording, a field to judge, and the end."""

    def __init__(self, plan, new, heard=None):
        self.steps, self.new, self.last, self.typed, self.heard = plan["steps"], new, None, {}, heard

    def __call__(self, packet, final):
        if not isinstance(packet, dict):
            raise ValueError("the recorder sent something that is not a part.")
        if final:
            if not self.new.index or packet.get("frames") != len(self.new.index):
                raise ValueError("not every picture of the recording arrived.")
            return self.new.finish(events=packet.get("events") or (), marks=packet.get("marks") or (), hidden=packet.get("hidden") or 0)
        if "frames" in packet:
            self._frames(packet["frames"])
            if self.heard:
                step = packet.get("step")
                self.heard(len(self.new.index) / self.new.fps, step if type(step) is int and 0 <= step < len(self.steps) else None, self.last)
            return {}
        if "field" in packet:
            return {"problem": self._field(packet["field"], packet.get("step"))}
        raise ValueError("the recorder sent a part of an unknown kind.")

    def _frames(self, frames):
        if not isinstance(frames, list) or not 1 <= len(frames) <= IN_PART:
            raise ValueError(f"a part holds 1 to {IN_PART} pictures.")
        for row in frames:
            if not isinstance(row, list) or len(row) != 3:
                raise ValueError("a picture comes with where the pointer was.")
            if row[0] is not None:      # None: the same picture as the one before
                try:
                    self.last = base64.b64decode(row[0], validate=True)
                except (binascii.Error, TypeError, ValueError):
                    raise ValueError("a picture could not be read.") from None
            self.new.frame(self.last, row[1:])

    def _field(self, facts, number):
        step = self.steps[number] if type(number) is int and 0 <= number < len(self.steps) else {}
        if step.get("do") != "type":
            raise ValueError("only a typing step of the approved plan types.")
        # What went into a field before counts too: a code typed in pieces is still a code.
        names = facts.get("names") if isinstance(facts, dict) else None
        field = tuple(map(str, names)) if isinstance(names, list) else ()
        text = self.typed[field] = self.typed.get(field, "") + step["text"]
        return video_screen_gate.field_problem(facts, text)


async def record(args, ctx) -> dict:
    """The new recording of this chat's video; ValueError says why there is none."""
    from core import design_store, video_tools
    if not host_features.enabled(FEATURE):
        raise design_render_bridge.Unavailable("Screen recordings are not available in this version.")
    if not design_render_bridge.available():
        raise design_render_bridge.Unavailable("Recording a screen needs the Kairos desktop app. Open the desktop app and try again.")
    video = video_tools._video(args, ctx)       # this chat's own, before the person is asked
    plan = await video_screen_gate.approved({k: v for k, v in args.items() if k != "video_id"}, ctx)
    return await film(video["id"], plan, key=design_store.chat_key(ctx.session_id, ctx.agent_id), made_by=ctx.agent_id or "kairos")


async def film(video_id, plan, *, key=None, user=None, is_admin=False, made_by, heard=None) -> dict:
    """Record a plan somebody said yes to: the gate for Kairos (`record`), the person's own press for Studio's editor
    (core/video_screen_takes.py). `heard(seconds, step, picture)` follows it as it is filmed."""
    source = plan["source"]
    with video_recordings.begin(video_id, key=key, user=user, is_admin=is_admin, title=source["name"], source=source,
                                view=plan["view"], fps=plan["fps"], made_by=made_by) as new:
        try:
            return await design_render_bridge.talk({"kind": "record", "source": _source(source), "view": plan["view"], "fps": plan["fps"],
                                                    "steps": plan["steps"]}, _Listener(plan, new, heard))
        except design_render_bridge.Unavailable:
            raise
        except RuntimeError as error:
            raise ValueError(f"recording: {error}") from None
