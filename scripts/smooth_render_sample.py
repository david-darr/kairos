"""The --smooth part of the video render smoke: a film with a fast 1080p60 clip and a film with a moving 3D camera, each drawn
and encoded for real, first as before (30 frames, 1280 px) and then with host feature studio_smooth_film (core/video_smooth.py).

The clip is a made-up week planner that scrolls under a pointer. A white block in the strip along its bottom moves 5 pixels a
frame, so every frame of the finished film says which frame of the clip it shows. Time and memory (this Electron, its worker
page, the backend and FFmpeg together) are measured beside it, and how close the film's picture is to the clip it was given.
With --keep the four films and a few of their frames side by side are left in that folder.
"""
import asyncio
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from unittest.mock import patch

SECONDS, STEP, STRIP = 6, 5, 24
W, H = 1920, 1080
CLIP_AT = 2                 # seconds of title before the clip: one bar at 120
QUIET = {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)}


def _font(size, bold=False):
    from PIL import ImageFont
    for name in (("segoeuib.ttf", "DejaVuSans-Bold.ttf") if bold else ("segoeui.ttf", "DejaVuSans.ttf")):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default(size)


def planner_clip() -> bytes:
    """Six seconds of an app that was never real: small text, thin lines, a scroll that eases, a pointer over it."""
    from core import ffmpeg_tools
    from PIL import Image, ImageDraw
    tall, days = 5200, ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday")
    jobs = ("Water the tomatoes", "Order seeds for spring", "Call the greenhouse about glass", "Turn the compost", "Sketch the herb bed", "Prune the pear tree", "Mend the gate")
    page = Image.new("RGB", (W, tall), "#f6efe3")
    draw = ImageDraw.Draw(page)
    for d in range(24):
        top = 60 + d * 215
        draw.rounded_rectangle((260, top, 1660, top + 190), 12, fill="#fffaf0", outline="#dccdb4", width=2)
        draw.text((290, top + 18), f"{days[d % 6]}, week {1 + d // 6}", font=_font(30, True), fill="#3a2c1c")
        for j in range(3):
            y = top + 68 + j * 38
            draw.rectangle((294, y + 6, 312, y + 24), outline="#b98a3a", width=2)
            draw.text((330, y), jobs[(d * 3 + j) % 7], font=_font(22), fill="#4d3f2e")
            draw.text((1500, y), f"{8 + j * 2}:{(d * 5 + j * 15) % 60:02d}", font=_font(20), fill="#8a7a63")
            draw.line((294, y + 33, 1630, y + 33), fill="#ece0cb", width=1)
    out = Path(tempfile.mkdtemp(prefix="smooth-clip-")) / "planner.mp4"
    encoder = subprocess.Popen([ffmpeg_tools.find(), "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", "60", "-i", "-",
                                "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p", str(out)], stdin=subprocess.PIPE, **QUIET)
    total = SECONDS * 60
    for n in range(total):
        k = n / (total - 1)
        y = round((tall - H) * k * k * (3 - 2 * k))
        frame = page.crop((0, y, W, y + H))
        draw = ImageDraw.Draw(frame)
        x, at = 700 + round(500 * k), 520 + round(120 * (k - .5) ** 2 * 4)
        draw.polygon([(x, at), (x, at + 44), (x + 11, at + 34), (x + 19, at + 52), (x + 27, at + 48), (x + 19, at + 31), (x + 33, at + 31)], fill="#201810", outline="white")
        draw.rectangle((0, H - STRIP, W, H), fill="black")
        draw.rectangle((n * STEP, H - STRIP, n * STEP + 39, H), fill="white")
        encoder.stdin.write(frame.tobytes())
    encoder.stdin.close()
    if encoder.wait():
        raise RuntimeError("the made-up clip could not be encoded")
    return out.read_bytes()


def shown(path) -> list:
    """For each frame the clip's frame it shows, read from where the block stands in the bottom strip; None without one."""
    from core import ffmpeg_tools
    raw = subprocess.run([ffmpeg_tools.find(), "-v", "error", "-i", str(path), "-vf", f"scale={W}:{H},crop={W}:{STRIP - 8}:0:{H - STRIP + 4},scale={W}:1:flags=area,format=gray", "-f", "rawvideo", "-"],
                         check=True, capture_output=True, **QUIET).stdout
    out = []
    for i in range(0, len(raw), W):
        lit = [x for x, v in enumerate(raw[i:i + W]) if v > 128]
        out.append(round((sum(lit) / len(lit) - 19.5) / STEP) if 30 <= len(lit) <= 50 and lit[-1] - lit[0] < 60 else None)
    return out


def likeness(film, source, fps) -> dict:
    """How close the film's picture is to the clip it was given, frame for frame (1 is the same)."""
    from core import ffmpeg_tools
    first, count = CLIP_AT * fps, SECONDS * fps
    said = subprocess.run([ffmpeg_tools.find(), "-hide_banner", "-i", str(film), "-i", str(source), "-filter_complex",
                           f"[0]trim=start_frame={first}:end_frame={first + count},setpts=N/60/TB,scale={W}:{H}[a];"
                           f"[1]select='not(mod(n,{60 // fps}))',setpts=N/60/TB[b];[a][b]ssim", "-f", "null", "-"], check=True, capture_output=True, text=True, **QUIET).stderr
    return {"like_the_clip": float(re.search(r"SSIM.*?Y:([\d.]+)", said)[1])}


def still(path, seconds):
    from core import ffmpeg_tools
    import io
    from PIL import Image
    raw = subprocess.run([ffmpeg_tools.find(), "-v", "error", "-ss", f"{seconds:.4f}", "-i", str(path), "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-"],
                         check=True, capture_output=True, **QUIET).stdout
    return Image.open(io.BytesIO(raw)).convert("RGB")


def edges(path, times) -> float:
    """How much fine detail the picture has at these moments: the mean strength of its edges."""
    from PIL import ImageFilter, ImageStat
    return round(sum(ImageStat.Stat(still(path, t).convert("L").filter(ImageFilter.FIND_EDGES)).mean[0] for t in times) / len(times), 2)


def beside(folder, name, times, box):
    """The same moments, before left and after right, at the film's own size."""
    from PIL import Image
    both = [folder / f"{name}-{w}.mp4" for w in ("before", "after")]
    wide, high = box[2] - box[0], box[3] - box[1]
    sheet = Image.new("RGB", (2 * wide + 16, len(times) * (high + 16) - 16), "white")
    for row, t in enumerate(times):
        for col, film in enumerate(both):
            sheet.paste(still(film, t).crop(box), (col * (wide + 16), row * (high + 16)))
    sheet.save(folder / f"{name}-before-left-after-right.png")


def moving(path) -> int:
    """How many of the film's frames differ from the one before, looked at small and in grey."""
    from core import ffmpeg_tools
    size = 480 * 270
    raw = subprocess.run([ffmpeg_tools.find(), "-v", "error", "-i", str(path), "-vf", "scale=480:270:flags=area,format=gray", "-f", "rawvideo", "-"],
                         check=True, capture_output=True, **QUIET).stdout
    pictures = [raw[i:i + size] for i in range(0, len(raw), size)]
    return sum(sum(1 for x, y in zip(a[::7], b[::7]) if abs(x - y) > 2) > 40 for a, b in zip(pictures, pictures[1:]))


class Memory:
    """The most memory this Electron and everything it started held at once, in MB."""
    def __enter__(self):
        import psutil
        self.most, self.over, root = 0, threading.Event(), psutil.Process(os.getppid())

        def watch():
            while not self.over.wait(.1):
                total = 0
                for p in [root, *root.children(recursive=True)]:
                    try:
                        total += p.memory_info().rss
                    except psutil.Error:
                        pass
                self.most = max(self.most, total / 1e6)
        self.thread = threading.Thread(target=watch, daemon=True)
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.over.set()
        self.thread.join()


async def one(name, on, raw=None, source=None, keep=None):
    from core import film_sample, host_features, video_media, video_render, video_store
    real = host_features.enabled
    with patch.object(host_features, "enabled", side_effect=lambda f: on if f == "studio_smooth_film" else real(f)):
        beats = ([{"id": "a", "kind": "statement", "text": "Your week, already planned", "bars": 1}, {"id": "b", "kind": "statement", "text": "The planner", "bars": 3},
                  {"id": "c", "kind": "statement", "text": "Go and dig", "bars": 1}] if raw
                 else [b for b in film_sample.beats() if b["id"] in ("peaks", "galaxy", "river")])
        project = video_store.create("Smooth", owner="smoke", look="sport" if raw else "kairos", beats=beats, bpm=120, fps=60 if on else 30, aspects=["16:9"])
        row = {"film": name, "smooth": on}
        if raw:
            began = time.time()
            made = await asyncio.to_thread(video_media.add_video, project["id"], raw, "mp4", "Planner")
            row.update(added_in=round(time.time() - began, 1), kept=f"{made['width']}x{made['height']} at {made.get('fps', 30)}", disk_mb=round(made["bytes"] / 1e6, 1))
            clip = {"id": "planner", "kind": "video", "video": made["media"], "start": CLIP_AT, "in": 0, "out": min(made["seconds"], SECONDS),
                    "box": {"x": 0, "y": 0, "w": 1, "h": 1}, "fit": "cover"}
            project = video_store.save(project["id"], {**project, "tracks": [{"id": "t", "kind": "overlay", "name": "Clip", "clips": [clip]}]})
        began = time.time()
        with Memory() as memory:
            job = await video_render.render(project["id"], "16:9")
        if job["status"] != "ready":
            raise RuntimeError(f"{name}: {job['status']}")
        film = Path(job["path"])
        row.update(render_seconds=round(time.time() - began, 1), seconds=job["seconds"], frames=job["frames"], fps=job["fps"], most_memory_mb=round(memory.most),
                   file_mb=round(film.stat().st_size / 1e6, 1), delivered=job.get("delivered"), problems=job.get("problems"))
        if raw:
            fps = job["fps"]
            seen = shown(film)[CLIP_AT * fps:(CLIP_AT + SECONDS) * fps]
            want = [n if on else 2 * n for n in range(SECONDS * fps)]
            row.update(wrong=sum(1 for a, b in zip(seen, want) if a != b) + abs(len(seen) - len(want)), first=seen[:4], last=seen[-3:],
                       **likeness(film, source, fps), edges=edges(film, (2.5, 5, 7.5)))
        else:
            row.update(moving=moving(film), edges=edges(film, (1, 2.5, 5, 9)))
        if keep:
            shutil.copy2(film, keep / f"{name}-{'after' if on else 'before'}.mp4")
        return row


async def run(keep=None) -> dict:
    raw, rows = planner_clip(), []
    source = Path(tempfile.mkdtemp(prefix="smooth-source-")) / "planner.mp4"
    source.write_bytes(raw)
    if shown(source) != list(range(SECONDS * 60)):      # the ruler first: the clip itself must count up by one
        raise RuntimeError("the made-up clip cannot be read as a ruler")
    keep = Path(keep) if keep else None
    if keep:
        keep.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, keep / "clip-as-given.mp4")
    for name, clip in (("clip", raw), ("camera", None)):
        for on in (False, True):
            rows.append(await one(name, on, clip, source, keep))
            print(rows[-1], flush=True)
    if keep:
        beside(keep, "clip", (3, 5, 7.5), (260, 300, 1220, 840))
        beside(keep, "camera", (1, 2.5, 5, 9), (0, 0, W, H))
        (keep / "numbers.json").write_text(json.dumps(rows, indent=1), encoding="utf-8")
    wrong = [r for r in rows if r.get("wrong") or r["fps"] != (60 if r["smooth"] else 30) or r.get("moving", r["frames"]) < .95 * (r["frames"] - 1)]
    return {"smooth": rows, "ok": not wrong, **({"error": f"wrong pictures or rate: {wrong}"} if wrong else {})}
