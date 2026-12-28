"""The look-and-fix loop: every board a model writes comes back as pictures it must look at, with what a
measured layout already shows is wrong (David, 2026-12-04: a model shipped a design it said it had never seen).

- views(): the board rendered by the desktop app's render worker and cut into pieces a model can read. A fixed
  board (poster, slide, phone screen) is one picture. A tall page is cut into screens, top to bottom, because one
  3,000 pixel strip scaled to fit is unreadable; narrow pages (a phone site) are set three screens to a picture.
- measured(): notes from the real layout, which no reading of the HTML can give: text that runs off the board or is
  cut off at its bottom, text drawn over other text, a picture stretched past its own pixels, a tall empty band.
- CHECK: the written checklist the model answers from the pictures before it replies.
- zoom(): one element, close up, at twice the size.

Nothing here blocks a change; a board that cannot be rendered (no desktop app connected) gets a line saying so.
"""
from __future__ import annotations

import asyncio
import io
from typing import Optional

from core import design_formats

MAX_IMAGES = 3          # Pictures per tool result: what core/context_results.py lets any result carry.
FIT = (1280, 960)       # A picture's largest size as a model receives it (context_results.PREVIEW_SIZE).
CHECK = (
    "LOOK at the picture(s) above before anything else, as the person will see them. Then answer each of these, "
    "and fix every \"no\" with design_edit now (the result shows the board again):\n"
    "1. First glance: is there one clear focal point, and does the eye go title, then the main thing, then the detail?\n"
    "2. Type: a real scale (the largest size at least 3 times the body), no orphans or ugly breaks, nothing tiny, "
    "nothing touching an edge or another element?\n"
    "3. Space: is every part of the board used on purpose, with even margins and gaps on one rhythm, no dead bands, "
    "no cramped corners?\n"
    "4. Pictures: is there real imagery or a crafted illustration where the eye wants one, sharp, well cropped, "
    "with no empty boxes or placeholder blocks?\n"
    "5. Contrast and colour: does all text read easily, and is the accent kept for the one thing that matters?\n"
    "6. True to the brief and the references: the real names, numbers, logo and look the person gave or you gathered?\n"
    "7. Would a senior designer sign it, or does it look like a template? Name the weakest part and improve it.\n"
    "Make at least one round of fixes from what you see before you reply. Do not describe the checklist, and do not narrate 'looks good' or 'fixing X' between tool calls: say nothing until the final link and one line.")
AGAIN = ("LOOK at the picture: did that fix it, and what is the weakest part of the board now? Fix it with design_edit, "
         "or move on when a senior designer would sign it. Write no text between tool calls; your only reply is the link and one line.")
UNSEEN = ("No picture: {why} You have not seen this board, so read design_outline closely for overlaps and "
          "overflow, and say in your reply that you could not check it as an image.")

BLIND = UNSEEN.format(why="this model does not read images.")
BLIND_AGAIN = ("No picture: this model does not read images, so go by what was measured and design_outline, and do not judge "
               "how it looks. Write no text between tool calls; your only reply is the link and one line.")


def _png(image) -> bytes:
    out = io.BytesIO()
    image.save(out, "PNG")  # the same pixels as optimize=True, 8% larger and four times faster: a model waits for it
    return out.getvalue()


def _fit(image, box: tuple = FIT):
    from PIL import Image
    scale = min(box[0] / image.width, box[1] / image.height)
    if scale >= 1:
        return image
    return image.resize((max(1, round(image.width * scale)), max(1, round(image.height * scale))), Image.LANCZOS)


def cut(png: bytes, info: dict) -> tuple[list[bytes], str]:
    """The board's PNG as pictures a model can read, in order, and one line saying what they are. Every part of the
    board is in some picture; the caller sends MAX_IMAGES at a time."""
    from PIL import Image
    image = Image.open(io.BytesIO(png)).convert("RGB")
    w, h = image.size
    if not design_formats.grows(info) or h <= w * (2.4 if w < 700 else 0.9):
        whole = png if w <= FIT[0] and h <= FIT[1] else _png(_fit(image))
        if min(FIT[0] / w, FIT[1] / h) >= 0.6:
            return [whole], "the whole board"
        # A tall poster or a story would be read at half size: the whole of it, then each half close up.
        halves = ((0, 0, w, h // 2), (0, h // 2, w, h)) if h >= w else ((0, 0, w // 2, h), (w // 2, 0, w, h))
        names = "top half, bottom half" if h >= w else "left half, right half"
        return [whole] + [_png(_fit(image.crop(box))) for box in halves], f"the whole board, then its {names}"
    narrow = w < 700
    screen = round(w * (2.16 if narrow else 0.75))  # A phone screen, or a laptop window, of this width.
    pieces = [image.crop((0, top, w, min(h, top + screen))) for top in range(0, h, screen)]
    pieces = [p for p in pieces if p.height >= 8]
    if not narrow:
        return [_png(_fit(p)) for p in pieces], f"{len(pieces)} screens, top to bottom"
    sheets = []
    for start in range(0, len(pieces), 3):       # Narrow screens sit three to a picture.
        group = pieces[start:start + 3]
        sheet = Image.new("RGB", (len(group) * w + (len(group) - 1) * 24, max(p.height for p in group)), "#808080")
        for n, piece in enumerate(group):
            sheet.paste(piece, (n * (w + 24), 0))
        sheets.append(_png(_fit(sheet)))
    return sheets, f"{len(pieces)} screens, top to bottom, left to right, 3 to a picture"


def _text(entry: dict) -> str:
    words = "".join(run.get("text", "") for run in entry.get("runs") or []).strip()
    words = " ".join(words.split())
    return f"\"{words[:40]}\"" + (f" ({entry['id']})" if entry.get("id") else "")


def _px(value) -> float:
    try:
        return float(str(value).replace("px", ""))
    except ValueError:
        return 0.0


def measured(layout: dict, info: dict) -> list[str]:
    """What the real layout shows is wrong. Each note names the element so one design_edit fixes it."""
    notes: list[str] = []
    w, h = int(info.get("w") or 0), int(info.get("h") or 0)
    fixed = not design_formats.grows(info)
    seen = [e for e in layout.get("elements") or [] if e.get("w", 0) > 1 and e.get("h", 0) > 1
            and (e.get("style") or {}).get("visibility") != "hidden" and (e.get("style") or {}).get("display") != "none"
            and _px((e.get("style") or {}).get("opacity") or 1) > 0.05]
    texts = [e for e in seen if e.get("runs") and any((r.get("text") or "").strip() for r in e["runs"])]
    for e in texts:
        if e["x"] + e["w"] > w + 3 or e["x"] < -3:
            notes.append(f"{_text(e)} runs off the {'right' if e['x'] >= -3 else 'left'} edge of the board "
                         f"({round(max(e['x'] + e['w'] - w, -e['x']))}px): make it smaller, let it wrap or narrow its box.")
        elif fixed and e["y"] + e["h"] > h + 3:
            notes.append(f"{_text(e)} is cut off at the bottom of the board ({round(e['y'] + e['h'] - h)}px past it): "
                         "shorten the content or tighten the layout so everything fits.")
    if fixed and int(layout.get("h") or 0) > h + 8 and not any("cut off at the bottom" in n for n in notes):
        notes.append(f"The content is {int(layout['h']) - h}px taller than the board, so its bottom is cut off: "
                     "make it fit the board's height.")
    by_id = {e["id"]: e for e in seen if e.get("id")}

    def inside(a: dict, b: dict) -> bool:
        parent = a.get("parent")
        for _ in range(40):
            if not parent:
                return False
            if parent == b.get("id"):
                return True
            parent = (by_id.get(parent) or {}).get("parent")
        return False
    clashes = 0
    for i, a in enumerate(texts):
        for b in texts[i + 1:]:
            if clashes >= 4 or (a.get("id") and b.get("id") and (inside(a, b) or inside(b, a))):
                continue
            ox = min(a["x"] + a["w"], b["x"] + b["w"]) - max(a["x"], b["x"])
            oy = min(a["y"] + a["h"], b["y"] + b["h"]) - max(a["y"], b["y"])
            if ox > 4 and oy > 4 and ox * oy > 0.25 * min(a["w"] * a["h"], b["w"] * b["h"]):
                notes.append(f"{_text(a)} and {_text(b)} are drawn over each other: move one or give them room.")
                clashes += 1
    for e in seen:
        natural = e.get("natural") or [0, 0]
        if e.get("tag") == "img" and natural[0] and (e["w"] > natural[0] * 1.6 or e["h"] > natural[1] * 1.6) \
                and (e.get("style") or {}).get("imageRendering") != "pixelated":
            notes.append(f"The picture {e.get('id') or e.get('src', '')[-20:]} is {natural[0]}x{natural[1]} but drawn "
                         f"{round(e['w'])}x{round(e['h'])}, so it is blurry: show it smaller or use a larger picture.")
    if not fixed and h > 1400 and texts:
        # A tall empty band on a page: nothing with text or a picture across more than a screen's height.
        marks = sorted((e["y"], e["y"] + e["h"]) for e in seen
                       if (e.get("runs") or e.get("tag") in ("img", "svg", "figure", "video", "canvas")) and e["h"] < 900)
        edge, worst = 0.0, (0.0, 0.0)
        for top, bottom in marks:
            if top - edge > worst[1] - worst[0]:
                worst = (edge, top)
            edge = max(edge, bottom)
        if worst[1] - worst[0] > max(520, w * 0.45):
            notes.append(f"There is an empty band about {round(worst[1] - worst[0])}px tall starting {round(worst[0])}px "
                         "down the page: fill it on purpose or close it up.")
    return notes[:10]


async def see(design_id: str, slug: str, info: dict) -> tuple[list[bytes], str, list[str]]:
    """(pictures, what they are, measured notes) for one board; ([], why not, []) when it cannot be rendered."""
    from core import design_render_bridge as bridge
    try:
        png, layout = await bridge.look(design_id, slug)
    except bridge.Unavailable as error:
        return [], UNSEEN.format(why=str(error)), []
    except Exception as error:
        return [], UNSEEN.format(why=f"the board could not be rendered ({error})."), []
    try:
        notes = measured(layout, info) if layout else []
    except Exception:
        notes = []
    images, what = await asyncio.to_thread(cut, png, info)  # up to a second for a tall page: every chat waited for it
    return images, what, notes


async def zoom(design_id: str, slug: str, element_id: str) -> Optional[bytes]:
    """One element and a little of what surrounds it, at twice the size."""
    from core import design_render_bridge as bridge
    layout = await bridge.layout(design_id, slug)
    entry = next((e for e in layout.get("elements") or [] if e.get("id") == element_id), None)
    if not entry or entry.get("w", 0) < 1 or entry.get("h", 0) < 1:
        return None
    raw = await bridge.render(design_id, slug, "png", scale=2)
    return await asyncio.to_thread(_close, raw, entry)


def _close(raw: bytes, entry: dict) -> Optional[bytes]:
    from PIL import Image
    image = Image.open(io.BytesIO(raw)).convert("RGB")
    pad = 48
    box = (max(0, int((entry["x"] - pad) * 2)), max(0, int((entry["y"] - pad) * 2)),
           min(image.width, int((entry["x"] + entry["w"] + pad) * 2)),
           min(image.height, int((entry["y"] + entry["h"] + pad) * 2)))
    if box[2] - box[0] < 4 or box[3] - box[1] < 4:
        return None
    return _png(_fit(image.crop(box)))
