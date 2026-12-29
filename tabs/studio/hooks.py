"""Studio's card for the New chat screen: the latest videos and what is rendering now."""
from core import tab_api

api = tab_api.for_tab(__package__)


# Words of a question that name no video. Leaving one out only finds more, never less.
ASKING = frozenset("a about all an any are did do does done film films finished for have how i in is it list many me my of on or ready render "
                   "rendered rendering s show still studio tell that the there video videos we what which yet".split())


def look(user, query):
    """The person's videos, and whether each is being rendered now (not whether an earlier render worked)."""
    import re
    words = [w for w in re.findall(r"\w+", str(query or "").casefold()) if w not in ASKING]
    videos = [v for v in tab_api.video_projects(user)
              if all(w in v["title"].casefold() for w in words)]
    rendering = {job["video_id"] for job in tab_api.video_render_jobs(user)} if videos else set()
    return {"total": len(videos), "videos": [
        {"id": v["id"], "title": v["title"], "beats": v["beats"], "rendering": v["id"] in rendering}
        for v in videos[:20]]}


def home_cards(user):
    videos = tab_api.video_projects(user)
    if not videos:
        return []
    rendering = {job["video_id"] for job in tab_api.video_render_jobs(user)}
    tiles = [{"title": v["title"][:24] or "Untitled", "badge": "Rendering" if v["id"] in rendering else f"{v['beats']} beats",
              "tone": "ok" if v["id"] in rendering else "default"} for v in videos[:4]]
    return [{"id": "videos", "title": "Studio", "kind": "tiles", "size": "m", "tiles": tiles,
             "detail": f"{len(videos)} videos" + (f" · {len(rendering)} rendering" if rendering else "")}]
