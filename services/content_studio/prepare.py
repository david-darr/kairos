"""Prepare post: everything an approved post needs on its platform, assembled in one place (Content Studio Team build
spec, section 6, locked "Prepare post first"; D1 "both posting routes").

For an approved post Kairos assembles, for the post's platform (each channel is one platform):
- the file: the render the person approved, or the editor's export of the same version in the platform's aspect
  (9:16 for Shorts, Reels and TikTok; 16:9 for a long YouTube video) and an accepted file type, checked for length;
- the text: YouTube's title, description with the chapter list and the tag box; TikTok's and Instagram's caption;
  the post's tags as hashtags within each platform's count;
- the platform's AI-content disclosure, always on (spec section 2);
- the thumbnail or cover image, the schedule time, and a checklist that says what Kairos fills and what the person
  does by hand.

Then one of two routes:
- The platform's official API, when the channel is connected through the person's own app: YouTube (youtube_publish.py,
  the schedule becomes YouTube's scheduled publish), TikTok (tiktok_api.py, Direct Post; private-only until TikTok
  audits the app) and Instagram (instagram_api.py, Reels). The API is first in `routes` when ready (social.py).
- The person's own upload page in the Kairos Browser. The person presses "Open upload page" in Studio; the desktop app
  opens the platform's page in a Browse tab on their own sign-in and fills what it can (electron/studio-prepare.js).
  It never presses Post, Publish, Share, Next or Schedule, never solves a CAPTCHA and never types a password: if the
  page asks for a sign-in, the person signs in (Browse's own saved-password offer applies, as on any page).

Nothing here posts anything. Bots (the Publisher and the Producer) can prepare a post; only the person opens the page
and presses Post, because bots never work in the person's own tabs (Kairos Browser D1).
"""
import io
import os
import re
import time

from core import accounts

from . import platforms, policy
from .store import StudioError, conflict

# A Studio render's file name: aspect, version, type (core/video_render.py, core/video_export.py).
RENDER_NAME = re.compile(r"^(16-9|9-16|1-1)-v([1-9][0-9]{0,5})\.(mp4|mov|webm)$")
SLUGS = {"16:9": "16-9", "9:16": "9-16", "1:1": "1-1"}
ASPECT_OF = {v: k for k, v in SLUGS.items()}
TYPE_ORDER = ("mp4", "mov", "webm")
COVER_MAX_BYTES = 2 * 1024 * 1024      # YouTube's thumbnail limit; the cover Kairos makes stays under it
FILL_KEYS = ("file", "title", "description", "caption", "tags", "ai_label", "made_for_kids", "thumbnail")


class PrepareError(StudioError):
    pass


# -- the file ----------------------------------------------------------------------------------------------------

def _render_folder(render_ref):
    """The folder and file name a post's render link names, or raises: a Studio render or a generated-files link."""
    from . import youtube_publish
    ref = (render_ref or "").strip()
    match = youtube_publish._STUDIO.match(ref)
    if match:
        from core import video_store
        return str(video_store._folder(match.group(1)) / "renders"), match.group(2), True
    match = youtube_publish._GENERATED.match(ref)
    if match:
        from urllib.parse import unquote
        from core import image_gen
        return image_gen.generated_files_dir(), unquote(match.group(1)), False
    raise PrepareError("The post has no rendered video to post. The Editor records the render link "
                       "(/api/videos/<id>/renders/<file>.mp4) when the video is rendered.", 409)


def _inside(folder, name):
    if not name or os.path.basename(name) != name or name.startswith("."):
        return None
    path = os.path.realpath(os.path.join(folder, name))
    return path if os.path.dirname(path) == os.path.realpath(folder) and os.path.isfile(path) else None


def _shown(folder, name):
    """The project version a file shows, or None when nothing says so. The number in its name counts the renders of its own
    format, so only the render record can say it (video_store.rendered_versions). A MOV or WebM is made from the MP4 of its
    name and never listed itself: it shows what that MP4 shows, while the MP4 is there and is not newer than it."""
    from core import video_store
    mp4 = name.rsplit(".", 1)[0] + ".mp4"
    return video_store.rendered_versions(folder).get(mp4) if name == mp4 or _made_from(folder, mp4, name) else None


def _made_from(folder, mp4, export):
    """An MP4 rendered after its export is another film: its number was free again and was used a second time."""
    master, made = _inside(folder, mp4), _inside(folder, export)
    return bool(master and made) and os.stat(made).st_mtime_ns >= os.stat(master).st_mtime_ns


def _same_cut(folder, approved, other):
    """Whether another file shows the cut the person approved."""
    if approved.rsplit(".", 1)[0] == other.rsplit(".", 1)[0]:
        return other == approved or _made_from(folder, approved, other)      # the approved MP4's own export: no record needed
    version = _shown(folder, approved)
    return version is not None and version == _shown(folder, other)


def candidates(render_ref):
    """The approved render, its own exports, and the other formats rendered from the same project version, whatever their
    number, the newest first: each {name, path, aspect, type, version, approved}. The approved one first."""
    folder, name, studio = _render_folder(render_ref)
    approved = _inside(folder, name)
    if approved is None:
        raise PrepareError("The rendered video file is missing. Render it again in Studio, then prepare the post.", 409)
    match = RENDER_NAME.match(name)
    ext = name.rsplit(".", 1)[-1].lower()
    first = {"name": name, "path": approved, "aspect": ASPECT_OF.get(match.group(1)) if match else None, "type": ext,
             "version": int(match.group(2)) if match else None, "approved": True}
    out = [first]
    if studio and match:
        from core import video_store
        stems = [name[:-len(".mp4")]] + [n[:-len(".mp4")] for n in reversed(list(video_store.rendered_versions(folder)))
                                         if RENDER_NAME.match(n) and n.endswith(".mp4") and not n.startswith(match.group(1))]
        for stem in stems:
            for kind in TYPE_ORDER:
                other = f"{stem}.{kind}"
                path = other != name and _inside(folder, other)
                if path and _same_cut(folder, name, other):
                    slug, number = RENDER_NAME.match(other).group(1, 2)
                    out.append({"name": other, "path": path, "aspect": ASPECT_OF[slug], "type": kind, "version": int(number),
                                "approved": False})
    return out, folder


def _get_format(folder, approved, aspect):
    """How the person gets the approved cut in this aspect. Studio renders the video as it is now, so one more render only
    pairs while the video is still the version that was approved."""
    from core import video_store
    match, version = RENDER_NAME.match(approved), _shown(folder, approved)
    if not match:
        return f"Render the {aspect} version in Studio, put that file on the post and approve it."
    try:
        now = video_store.get(os.path.basename(os.path.dirname(folder)))["version"]
    except Exception:  # noqa: BLE001 - the video is gone or cannot be read
        now = None
    if version is not None and version == now:
        return f"Render the {aspect} version in Studio, then prepare the post again."
    return (("" if version is None or now is None else "The video was changed since. ")
            + f"Render both formats, {ASPECT_OF[match.group(1)]} and {aspect}, from one version in Studio, put the new file on the post and approve it again.")


def _apart(folder, approved, other):
    """Why a file is not taken as the approved cut, or None when it is."""
    if _same_cut(folder, approved, other):
        return None
    if None in (_shown(folder, approved), _shown(folder, other)):
        return f"Kairos has no record that {other} shows the same cut as {approved}, the file you approved, so it is not posted."
    return f"{other} shows another cut than {approved}, the file you approved, so it is not posted."


def other_cut(post, package):
    """Why an already prepared post may not go out: the file its package names is not shown to be the approved cut (it was
    prepared when files were paired by their number). None when it is, or when there is no such file."""
    name = ((package or {}).get("file") or {}).get("name")
    try:
        folder, approved, studio = _render_folder(post["render_ref"])
    except StudioError:
        return None
    match = RENDER_NAME.match(name) if studio and isinstance(name, str) else None
    if not match or name == approved or _inside(folder, name) is None:
        return None
    why = _apart(folder, approved, name)
    return why and f"{why} {_get_format(folder, approved, ASPECT_OF.get(match.group(1)))}"


def refuse_other_cut(post, package, error=None):
    """Read again at the moment of posting, for every route."""
    why = other_cut(post, package)
    if why:
        raise (error or PrepareError)(why, 409)


def delivered(path, error=None):
    """Refuses a file that may not be posted (core/video_delivery.publish_block): delivered with problems, never
    checked, or a workprint. The message names the failed checks."""
    from core import video_delivery
    blocker = video_delivery.publish_block(path, fresh=True)   # posting reads the bytes again
    if blocker:
        raise (error or PrepareError)(blocker, 409)


def render_check(post, package=None):
    """For the publishing dashboard: whether a post's video file may be posted. {state: ok | problems | unchecked, text}
    (text is why not), or None when there is no file to judge. The prepared file when there is one, else the render."""
    from core import video_delivery
    try:
        found, _ = candidates(post["render_ref"])
    except StudioError:
        return None
    name = ((package or {}).get("file") or {}).get("name")
    apart = other_cut(post, package)
    if apart:
        return {"state": "problems", "text": apart, "file": name, "other_cut": True}
    chosen = next((f for f in found if f["name"] == name), found[0])
    blocker = video_delivery.publish_block(chosen["path"])
    state = "ok" if blocker is None else "unchecked" if blocker == video_delivery.UNCHECKED else "problems"
    return {"state": state, "text": blocker or "", "file": chosen["name"]}


def check_render(store, post_id):
    """Check this file: runs the delivery checks on a post's video files that have none yet (renders made before Kairos
    checked finished files, or changed since), and says whether the post's video may be posted now."""
    from core import video_delivery
    post = store.get_post(post_id)
    found, _ = candidates(post["render_ref"])
    from . import youtube_publish
    match = youtube_publish._STUDIO.match((post["render_ref"] or "").strip())
    project = None
    if match:
        from core import video_store
        try:
            project = video_store.get(match.group(1))
        except Exception:  # noqa: BLE001 - the video is gone: the file is checked on its own
            project = None
    files = []
    for item in sorted(found, key=lambda f: f["type"] != "mp4"):       # an MP4 first: other formats are checked against it
        if video_delivery.publish_block(item["path"]) == video_delivery.UNCHECKED:
            try:
                video_delivery.check_existing(item["path"], project)
            except Exception as exc:  # noqa: BLE001 - no FFmpeg, or the file cannot be read: it stays unchecked, and says why
                files.append({"name": item["name"], "checked": False, "blocker": f"The checks could not run on this file ({video_delivery.why(exc, item['path'])})."})
                continue
        report = video_delivery.load(item["path"]) or {}
        files.append({"name": item["name"], "checked": bool(report), "status": report.get("status"), "failures": report.get("failures") or [],
                      "notes": report.get("notes") or [], "blocker": video_delivery.publish_block(item["path"])})
    first = next(f for f in files if f["name"] == found[0]["name"])
    blocker = first["blocker"] or other_cut(post, (store.preparation_for(post_id) or {}).get("package"))
    return {"post_id": post["id"], "files": files, "blocker": blocker, "audio_note": video_delivery.NOT_HEARD}


def probe(path):
    """{seconds, width, height} of a video through the FFmpeg Kairos already found, or None when it cannot tell."""
    try:
        from core import video_export
        text = video_export._probe(path)
    except Exception:  # noqa: BLE001 - no FFmpeg, or it could not read the file: the length stays unknown
        return None
    out = {}
    found = re.search(r"Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)", text)
    if found:
        out["seconds"] = round(int(found[1]) * 3600 + int(found[2]) * 60 + float(found[3]), 2)
    size = re.search(r"Video: [^\n]*?, (\d{2,5})x(\d{2,5})", text)
    if size:
        out["width"], out["height"] = int(size[1]), int(size[2])
    return out or None


def _aspect_of_size(width, height):
    if not width or not height:
        return None
    ratio = width / height
    shapes = {"16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1.0}
    return min(shapes, key=lambda a: abs(ratio - shapes[a]))


def wanted(platform, channel, post):
    """The aspect and rules the post needs on its platform: a long YouTube video is 16:9, everything else follows the
    channel's aspect where the platform takes it, else 9:16."""
    rules = platforms.rules(platform)
    if platform == "youtube" and (post.get("long_form") or (channel.get("aspect") == "16:9")):
        return "16:9", rules["long"], "video"
    short = rules["short"]
    aspect = channel.get("aspect") if channel.get("aspect") in short["aspects"] else short["aspects"][0]
    return aspect, short, "short" if platform == "youtube" else ("reel" if platform == "instagram" else "video")


def choose_file(found, aspect, kind_rules):
    """The best file for the platform: the wanted aspect first, then the type the platform likes best."""
    usable = [f for f in found if f["aspect"] == aspect and f["type"] in kind_rules["types"]]
    if not usable:
        return None
    return sorted(usable, key=lambda f: (TYPE_ORDER.index(f["type"]), not f["approved"]))[0]


# -- the cover ----------------------------------------------------------------------------------------------------

def _cover_dir():
    return os.path.join(accounts.account_dir(), "content_studio", "covers")


def _own_thumbnail(folder, name, aspect):
    """The thumbnail frame a render saved (thumb-<aspect>.png), when it is this very file's. Every final render of a
    format writes over the last one's, so it is only while this file is the last render of its format in the record, no
    other file of the format is newer (one still being rendered counts), and the frame is not older than the file."""
    from core import video_store
    slug, mp4 = SLUGS.get(aspect), name.rsplit(".", 1)[0] + ".mp4"
    source, film = _inside(folder, f"thumb-{slug}.png") if slug else None, _inside(folder, mp4)
    ours = [n for n in video_store.rendered_versions(folder) if n.startswith(f"{slug}-v")]
    if not source or not film or not ours or ours[-1] != mp4 or (name != mp4 and not _made_from(folder, mp4, name)):
        return None
    made = os.stat(film).st_mtime_ns
    others = [n for n in os.listdir(folder) if n.startswith(f"{slug}-v") and n.endswith(".mp4") and n != mp4]
    newer = any(os.stat(os.path.join(folder, n)).st_mtime_ns > made for n in others)
    return None if newer or os.stat(source).st_mtime_ns < made else source


def _still(folder, name, seconds):
    """A frame of the file itself, at the moment its render would pick for the thumbnail, or a quarter of the way in when
    its version is not in the video's history any more. None when no frame can be read."""
    from core import video_delivery, video_render, video_store
    times = [seconds / 4 if seconds else 0]
    version = _shown(folder, name)
    try:
        project = version and video_store.revision(os.path.basename(os.path.dirname(folder)), version)
        if project:
            fps = video_store.fps(project)
            times.insert(0, video_render.thumb_frame(project, fps) / fps)
    except Exception:  # noqa: BLE001 - an old revision this Kairos cannot read: the quarter-way frame
        pass
    for at in times:
        try:
            return video_delivery.frame_at(os.path.join(folder, name), at)
        except Exception:  # noqa: BLE001 - no FFmpeg, or no frame at that time
            continue
    return None


def make_cover(folder, name, aspect, seconds, post_id):
    """A JPEG cover that shows the file being posted: its render's own thumbnail frame, else a frame of the file itself,
    under YouTube's 2 MB, kept in the account's Content Studio folder. None when there is neither; a picture made for this
    post before is then removed, since it may show another cut."""
    os.makedirs(_cover_dir(), exist_ok=True)
    out = os.path.join(_cover_dir(), f"post-{int(post_id)}.jpg")
    try:
        from PIL import Image
        source = _own_thumbnail(folder, name, aspect)
        still = None if source else _still(folder, name, seconds)
        if source or still:
            with Image.open(source or io.BytesIO(still)) as image:
                image = image.convert("RGB")
                if image.width > 1280 or image.height > 1280:
                    image.thumbnail((1280, 1280))
                for quality in (90, 80, 70, 60):
                    image.save(out, "JPEG", quality=quality, optimize=True)
                    if os.path.getsize(out) <= COVER_MAX_BYTES:
                        break
            return out
    except Exception:  # noqa: BLE001 - no Pillow or an unreadable frame: no cover, the checklist says so
        pass
    if os.path.exists(out):
        os.remove(out)
    return None


def _cover_line(rules, platform, kind, cover):
    """The checklist's line about the thumbnail or cover: (key, text, whose it is)."""
    if platform == "youtube" and kind == "video" and cover["file"]:
        return "thumbnail", f"Thumbnail: {cover['file']}" + (f" ({cover['what']})" if cover["what"] else ""), "kairos"
    return "cover", (f"{rules['cover']['name']}: {rules['cover']['how']}"
                     + (f" Kairos made {cover['file']} from the video." if cover["file"] else " The render has no cover frame; pick one on the page.")), "you"


def _cover_again(package, chosen, folder, platform, post_id):
    """The package with its cover made again from the file that goes out: one prepared earlier may hold another cut's."""
    path = make_cover(folder, chosen["name"], chosen["aspect"], package["file"].get("seconds"), post_id)
    cover = {**package["cover"], "file": os.path.basename(path) if path else None}
    key, text, by = _cover_line(platforms.rules(platform), platform, package["kind"], cover)
    checklist = [{**c, "key": key, "text": text, "by": by} if c["key"] in ("thumbnail", "cover") else c for c in package["checklist"]]
    return {**package, "cover": cover, "checklist": checklist}, path


# -- assembly -----------------------------------------------------------------------------------------------------

def _clock(seconds):
    seconds = int(round(seconds or 0))
    return f"{seconds // 60}:{seconds % 60:02d}" if seconds < 3600 else f"{seconds // 3600}:{seconds // 60 % 60:02d}:{seconds % 60:02d}"


def _when(at):
    return time.strftime("%a %d %b %Y, %H:%M", time.localtime(at)) if at else ""


def assemble(store, post_id, scheduled_at=None, probe_fn=None, api_ready=None):
    """The prepared post for its platform: {platform, kind, file, text, hashtags, ai_label, cover, schedule, checklist,
    problems, routes, upload_url, rules_note}. `problems` lists what stops it from being posted as it is."""
    post = store.get_post(post_id)
    channel = store.get_channel(post["channel_id"])
    platform = channel["platform"]
    rules = platforms.rules(platform)
    problems, checklist = [], []

    def item(key, text, by, status="todo"):
        checklist.append({"key": key, "text": text, "by": by, "status": status})

    # The file.
    found, folder = candidates(post["render_ref"])
    aspect, kind_rules, kind = wanted(platform, channel, post)
    chosen = choose_file(found, aspect, kind_rules)
    if chosen is None:
        have = sorted({f"{f['aspect'] or 'unknown aspect'} {f['type'].upper()}" for f in found})
        approved = found[0]["name"]
        left_out = sorted((n for n in os.listdir(folder) if n.startswith(SLUGS[aspect] + "-v") and n.endswith(".mp4") and RENDER_NAME.match(n)),
                          key=lambda n: int(RENDER_NAME.match(n).group(2))) if RENDER_NAME.match(approved) else []
        why = _apart(folder, approved, left_out[-1]) if left_out else None
        problems.append(f"{rules['name']} needs a {aspect} video ({', '.join(t.upper() for t in kind_rules['types'])}); "
                        f"this cut has {', '.join(have)}. " + (why + " " if why else "") + _get_format(folder, approved, aspect))
        chosen = found[0]
    delivered(chosen["path"])      # a render delivered with problems, or never checked, is not prepared for posting
    measured = (probe_fn or probe)(chosen["path"]) or {}
    if chosen["aspect"] is None and measured.get("width"):
        chosen["aspect"] = _aspect_of_size(measured["width"], measured["height"])
        if chosen["aspect"] != aspect:
            problems.append(f"{rules['name']} needs a {aspect} video; this file is {chosen['aspect']}.")
    seconds = measured.get("seconds")
    if seconds is None:
        item("length", "Kairos could not measure the video's length (FFmpeg not found). Check it is within "
             f"{_clock(kind_rules['max_s'])} for {rules['name']}.", "you")
    elif seconds > kind_rules["max_s"] + 0.5:
        problems.append(f"The video is {_clock(seconds)}; {rules['name']} takes at most {_clock(kind_rules['max_s'])} "
                        f"for this kind of post. Make a shorter cut in Studio.")
    if platform == "youtube" and kind == "video" and seconds and seconds > rules["verified_over_s"]:
        item("verified", f"Videos over {_clock(rules['verified_over_s'])} need a verified YouTube account (a phone check in "
             "YouTube's settings).", "you")
    file_info = {"name": chosen["name"], "aspect": chosen["aspect"], "type": chosen["type"],
                 "bytes": os.path.getsize(chosen["path"]), "seconds": seconds, "approved_file": chosen["approved"],
                 "width": measured.get("width"), "height": measured.get("height")}
    item("file", f"Attach {chosen['name']} ({chosen['aspect'] or 'aspect unknown'}"
         + (f", {_clock(seconds)}" if seconds else "") + ")"
         + ("" if chosen["approved"] else ", the editor's export of the version you approved"), "kairos")

    # The text.
    caption = post.get("caption") or ""
    added, dropped = platforms.hashtags(post.get("tags"), caption, rules["hashtags_max"])
    tail = (" ".join(added)) if added else ""
    text = {}
    if platform == "youtube":
        from . import youtube_publish
        title = (post["title"] or "").replace("<", "").replace(">", "")
        description = youtube_publish.description(post).replace("<", "").replace(">", "")
        if tail:
            description = (description.rstrip() + "\n\n" + tail).strip()
        tags = platforms.youtube_tags(post.get("tags"), rules["tags_max_chars"])
        text = {"title": title, "description": description, "tags": ", ".join(tags)}
        if len(title) > rules["title_max"]:
            problems.append(f"The title is {len(title)} characters; YouTube takes {rules['title_max']}. Redraft it shorter.")
        if len(description) > rules["text_max"]:
            problems.append(f"The description is {len(description)} characters; YouTube takes {rules['text_max']}.")
        item("title", "Title", "kairos")
        item("description", "Description" + (" with the chapter list" if post.get("long_form") else "")
             + (f" and {len(added)} hashtag{'s' if len(added) != 1 else ''}" if added else ""), "kairos")
        if tags:
            item("tags", f"Tags ({len(tags)}), under Show more", "kairos")
        audience = store.audience(post)
        if audience["made_for_kids"] is None:
            problems.append("Say whether this video is made for kids before it goes up: this blocky world look draws children, "
                            "and YouTube asks every upload. Set it on the channel (Content > Channels > Look) or on the post.")
        else:
            item("made_for_kids", f"Audience: {rules['made_for_kids_yes' if audience['made_for_kids'] else 'made_for_kids']}"
                 + {"post": " (this post's setting)", "channel": " (the channel's setting)", "default": ""}[audience["source"]], "kairos")
    else:
        body = caption.strip() or (post["title"] or "")
        if tail:
            body = (body.rstrip() + "\n\n" + tail).strip()
        text = {"caption": body}
        if len(body) > rules["text_max"]:
            problems.append(f"The caption is {len(body)} characters; {rules['name']} takes {rules['text_max']}. Redraft it shorter.")
        item("caption", "Caption" + (f" with {len(added)} hashtag{'s' if len(added) != 1 else ''}" if added else ""), "kairos")
    if dropped:
        item("hashtags", f"{len(dropped)} tag{'s' if len(dropped) != 1 else ''} left out: {rules['name']} counts at most "
             f"{rules['hashtags_max']} hashtags ({' '.join(dropped)}).", "you", "note")

    # The AI label, always on.
    label = rules["ai_label"]
    item("ai_label", f"{label['name']}: on. {label['how']}", "kairos")

    # Thumbnail or cover.
    cover_path = make_cover(folder, chosen["name"], chosen["aspect"], seconds, post["id"])
    cover = {"name": rules["cover"]["name"], "how": rules["cover"]["how"], "file": os.path.basename(cover_path) if cover_path else None,
             "what": post.get("thumbnail") or ""}
    item(*_cover_line(rules, platform, kind, cover))

    # Schedule.
    prep = store.preparation_for(post_id)
    at = scheduled_at if scheduled_at is not None else (prep or {}).get("scheduled_at")
    schedule = {"at": at, "supported": rules["schedule"]["supported"], "how": rules["schedule"]["how"]}
    if at:
        item("schedule", f"Schedule for {_when(at)}. {rules['schedule']['how']}", "you")

    # Routes and the last steps, always the person's.
    routes = ["browser"]
    if api_ready if api_ready is not None else _api_ready(store, post_id):
        routes.insert(0, "api")   # the official API first when the channel is connected; the upload page stays the fallback
    item("check", "Read the page once: every field as approved, nothing added by the platform you do not want.", "you")
    item("post", f"Press {rules['post_button']} yourself. Kairos never presses it.", "you")
    item("link", "Paste the live link in Kairos (Mark posted), or the Publisher records it, so the numbers can be tracked.", "you")
    return {"platform": platform, "platform_name": rules["name"], "kind": kind, "aspect": aspect, "channel": channel["handle"],
            "file": file_info, "text": text, "hashtags": added, "hashtags_left_out": dropped,
            "ai_label": {"on": True, "name": label["name"], "how": label["how"]}, "cover": cover, "schedule": schedule,
            "checklist": checklist, "problems": problems, "routes": routes, "upload_url": rules["upload_url"],
            "post_button": rules["post_button"], "rules_note": platforms.RULES_NOTE, "rules_checked": platforms.RULES_CHECKED,
            "api_note": _api_note(platform) if "api" in routes else "",
            "approved_by": post.get("approved_by"), "approved_at": post.get("approved_at")}


def _api_ready(store, post_id):
    from . import social, youtube_publish
    platform = store.get_channel(store.get_post(post_id)["channel_id"])["platform"]
    if platform == "youtube":
        return youtube_publish.check(store, post_id) is None
    return social.api_ready(store, post_id)


def _api_note(platform):
    from . import social
    return social.api_note(platform)


def _gate(store, post_id):
    post = store.get_post(post_id)
    if post["state"] != "approved":
        raise PrepareError("Only a post you approved can be prepared." if post["state"] != "posted" else "That post is already posted.", 409)
    channel = store.get_channel(post["channel_id"])
    if channel["status"] != "live" or channel["paused"]:
        raise PrepareError("That channel is archived or paused.", 409)
    # The checks that matter at posting time: never the same video on two of the team's own channels, the AI label on.
    findings = policy.crosspost_findings(store, post)
    if not post.get("ai_label", 1):
        findings.append({"check": "ai_label", "result": "reject", "reason": "The AI label is off; every post carries it."})
    result = {"ok": not any(f["result"] == "reject" for f in findings), "findings": findings}
    if not result["ok"]:
        store.add_evidence(post_id, "policy_check", {"step": "prepare", **result})
        raise PrepareError("The policy checks stopped this post: " + policy.reasons(result), 409)
    return post, channel


def prepare(store, post_id, by, scheduled_at=None, probe_fn=None, now=None, notifier=None):
    """Assembles an approved post and records it as prepared. Returns the preparation row (with its package)."""
    now = time.time() if now is None else now
    post, channel = _gate(store, post_id)
    if scheduled_at is not None:
        if isinstance(scheduled_at, bool) or not isinstance(scheduled_at, (int, float)) or scheduled_at < now - 60:
            raise PrepareError("the schedule time must be a time from now on")
    package = assemble(store, post_id, scheduled_at, probe_fn)
    route = package["routes"][0]
    prep = store.save_preparation(post_id, channel["platform"], package, route, by, scheduled_at, now=now)
    if not package["problems"]:
        _tell(store, prep, post, channel, notifier, now)
    return prep


def _tell(store, prep, post, channel, notifier, now):
    """One Inbox line from the Producer when a post is ready for the person to post (never repeated for the same post)."""
    from . import delivery
    key = f"prepared:{post['id']}"
    with store.lock:
        seen = dict(store.settings()["notified"])
        if key in seen:
            return False
        name = platforms.rules(channel["platform"])["name"]
        body = (f"\"{post['title']}\" is ready to post on {name} ({channel['handle']}). In Studio > Content > Publishing, "
                + (f"press Post to {name}, or " if prep["route"] == "api" else "")
                + f"press Open upload page: Kairos fills the page and stops before {platforms.rules(channel['platform'])['post_button']}, "
                "which you press yourself.")
        if delivery._send(store, "Ready for you to post", body, False, notifier):
            seen[key] = now
            store.update_settings(notified=seen)
            return True
    return False


def schedule(store, post_id, at, now=None):
    """Sets or clears the schedule and refreshes the package's checklist to match."""
    prep = store.set_schedule(post_id, at, now=now)
    try:
        package = assemble(store, post_id, at if at is not None else 0)
        if at is None:
            package["schedule"]["at"] = None
            package["checklist"] = [c for c in package["checklist"] if c["key"] != "schedule"]
        store.update_preparation(prep["id"], package=package, now=now)
    except StudioError:
        pass  # the file moved since: the schedule is still kept, and preparing again shows the problem
    return store.get_preparation(prep["id"])


# -- the desktop app's fill (electron/studio-prepare.js) --------------------------------------------------------

def fill_plan(store, prep_id, now=None):
    """What the desktop app fills on the upload page: the file's local path (re-checked here), the text and the
    switches. Refused for a post that is not approved, already posted, or has a problem that stops it."""
    now = time.time() if now is None else now
    prep = store.get_preparation(prep_id)
    post, channel = _gate(store, prep["post_id"])
    package = prep["package"]
    refuse_other_cut(post, package)
    if package.get("problems"):
        raise PrepareError("This post has a problem to fix before it can go on the page: " + package["problems"][0], 409)
    from . import social_auth
    if social_auth.published(post["id"]):
        raise PrepareError("This post was already sent through the platform's API. Check the platform before posting it again.", 409)
    found, folder = candidates(post["render_ref"])
    chosen = next((f for f in found if f["name"] == package["file"]["name"]), None)
    if chosen is None:
        raise PrepareError("The prepared video file is missing now. Prepare the post again.", 409)
    delivered(chosen["path"])
    package, cover = _cover_again(package, chosen, folder, channel["platform"], post["id"])
    rules = platforms.rules(channel["platform"])
    fields = [{"key": "file", "kind": "file", "path": chosen["path"], "name": chosen["name"]}]
    for key, value in package["text"].items():
        if value:
            # YouTube's tag box turns each comma into a tag, so the last tag ends with one too.
            fields.append({"key": key, "kind": "text", "value": value + "," if key == "tags" else value})
    toggles = [{"key": "ai_label", "name": rules["ai_label"]["name"]}]
    if channel["platform"] == "youtube":
        kids = bool(store.audience(post)["made_for_kids"])
        toggles.append({"key": "made_for_kids", "name": rules["made_for_kids_yes" if kids else "made_for_kids"], "value": kids})
        if package["kind"] == "video" and cover:
            fields.append({"key": "thumbnail", "kind": "file", "path": cover, "name": os.path.basename(cover)})
    store.update_preparation(prep_id, package=package, opened_at=now, now=now)
    return {"prep_id": prep["id"], "post_id": post["id"], "platform": channel["platform"], "upload_url": rules["upload_url"],
            "post_button": rules["post_button"], "fields": fields, "toggles": toggles, "title": post["title"]}


def report_fill(store, prep_id, stage, filled=(), missing=(), note="", now=None):
    """The desktop app says how the fill went. The post now waits for the person to press Post (or failed)."""
    now = time.time() if now is None else now
    prep = store.get_preparation(prep_id)
    if prep["state"] == "posted":
        return prep
    if stage not in ("filling", "done", "stopped", "failed"):
        raise StudioError("stage is filling, done, stopped or failed")
    clean = lambda keys: sorted({k for k in keys if k in FILL_KEYS})
    fill = {"stage": stage, "filled": clean(filled), "missing": clean(missing), "note": (note or "")[:300], "at": now}
    if stage == "failed":
        return store.update_preparation(prep_id, state="failed", fill=fill, error=note or "The upload page could not be filled.", now=now)
    return store.update_preparation(prep_id, state="waiting_for_you", fill=fill, error="", now=now)


def record_failure(store, post_id, error, now=None):
    """A route failed (YouTube refused the upload, the page could not be filled): the dashboard shows it with the reason."""
    prep = store.preparation_for(post_id)
    if prep and prep["state"] != "posted":
        store.update_preparation(prep["id"], state="failed", error=str(error)[:500], now=now)
