"""Studio's card for the New chat screen: the latest videos and what is rendering now."""
from core import tab_api

api = tab_api.for_tab(__package__)


def home_cards(user):
    videos = tab_api.video_projects(user)
    if not videos:
        return []
    rendering = {job["video_id"] for job in tab_api.video_render_jobs(user)}
    tiles = [{"title": v["title"][:24] or "Untitled", "badge": "Rendering" if v["id"] in rendering else f"{v['beats']} beats",
              "tone": "ok" if v["id"] in rendering else "default"} for v in videos[:4]]
    return [{"id": "videos", "title": "Studio", "kind": "tiles", "size": "m", "tiles": tiles,
             "detail": f"{len(videos)} videos" + (f" · {len(rendering)} rendering" if rendering else "")}]
