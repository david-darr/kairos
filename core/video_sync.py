"""What a second device needs to stay in step with one Studio project on its host (2.4.0, Studio change set G, host
feature studio_sync, off).

Studio state lives on the main host; a phone or a remote desktop reads it from there and never renders on its own.
`state` says which revision the project is at and when it last changed, whether the asking device is behind (it
sends the revision it last saw), which renders of it are running here and in which mode, and the host's name, so
the client can show "Rendering on <host>", "Updated on <host>" and its own last synced revision. The host name is
the install setting `host_name`, else this computer's own name; it goes only to the account's signed-in devices.
"""
from __future__ import annotations

import platform

from core import settings, video_store

def _active(status) -> bool:
    status = str(status or "")
    return status not in ("ready", "paused") and not status.startswith("failed:")


def host_name() -> str:
    name = settings.get_setting("host_name")
    name = name if isinstance(name, str) and name.strip() else platform.node()
    return " ".join(str(name or "").split())[:64] or "This computer"


def state(video_id, seen_version=None) -> dict:
    from core import video_render
    project = video_store.get(video_id)
    jobs = [{k: job.get(k) for k in ("id", "mode", "aspect", "version", "status")}
            for job in video_render.jobs_for(video_id)
            if _active(job.get("status"))]
    out = {"video_id": video_id, "version": project["version"], "updated": project.get("updated"),
           "host": {"name": host_name()}, "rendering": jobs}
    from core import host_features
    if host_features.enabled("studio_clock"):        # 2.4.0 Studio E-F: the device knows when the sound must be remade
        from core import video_clock
        out["mix_key"] = video_clock.mix_key(project)
    if host_features.enabled("studio_jobs"):         # the job drawer as the host has it, live and waiting first
        from core import studio_jobs
        out["jobs"] = [{k: job.get(k) for k in ("id", "kind", "state", "step", "mode", "aspect", "elapsed", "eta",
                                                "error", "repeats")} for job in studio_jobs.drawer(video_id)[:20]]
    if seen_version is not None:
        out["behind"] = seen_version != project["version"]
        out["seen_version"] = seen_version
    return out
