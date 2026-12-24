"""Grounding a design in real things (David, 2026-12-04: a Kairos website design never looked at the app).

Two sources, both the account's own data or files shipped with the app, so no tool here reaches anything new:

- a brand kit (core/design_kits/<id>/kit.json and its images): real screenshots of the current app, the logo and
  mascot files, the theme's colours and plain notes on how it looks. Today there is one, "kairos", built by
  scripts/build_design_kit.py; refresh it when the app's look changes.
- the person's own attachments in the chat (a logo, a screenshot, a photo), by file name.

add_kit / add_files copy the images into the design's assets (the only place a board may load a picture from) and
return what the model is shown: each asset path, what it is, and the pictures themselves to look at.
"""
from __future__ import annotations

import io
import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Optional

from core import design_store

KITS_DIR = Path(__file__).resolve().parent / "design_kits"
MAX_SHOWN = 3   # Pictures a tool result may carry (core/context_results.py).
_KAIROS = re.compile(r"\bkairos\b|\bkip\b", re.I)


@lru_cache(maxsize=8)
def kit(kit_id: str) -> Optional[dict]:
    if not re.fullmatch(r"[a-z0-9-]{1,40}", kit_id or ""):
        return None
    path = KITS_DIR / kit_id / "kit.json"
    if not path.is_file():
        return None
    data = json.loads(path.read_text(encoding="utf-8"))
    data["images"] = [i for i in data.get("images", []) if (KITS_DIR / kit_id / i["file"]).is_file()]
    return data


# The files that decide how the app and its website look. The kit's screenshots show them; when one changes, the
# screenshots may be out of date (scripts/test_design_references.py fails until they are retaken or confirmed).
# Other CSS (a tab's own layout) is left out on purpose: it changes weekly and rarely changes the look.
LOOK_FILES = {"kairos": ("static/css/kairos-theme.css", "static/css/redesign.css", "static/css/redesign-shell.css",
                         "static/css/redesign-sidebar.css", "static/css/mascot.css", "static/js/mascot.js",
                         "docs/index.html", "docs/style.css", "static/img/kairos-logo.png")}
REBUILD = (".venv\\Scripts\\python scripts\\build_design_kit.py --shots <folder of fresh app captures> (its --help names "
           "the files to capture); if the look did not really change, .venv\\Scripts\\python scripts\\build_design_kit.py "
           "--confirm-unchanged")


def fingerprint(kit_id: str) -> str:
    """A short hash of the look files' bytes (line endings ignored), in a fixed order."""
    import hashlib
    root = Path(__file__).resolve().parent.parent
    digest = hashlib.sha256()
    for name in LOOK_FILES.get(kit_id, ()):
        digest.update(name.encode() + b"\x00" + (root / name).read_bytes().replace(b"\r\n", b"\n") + b"\x00")
    return digest.hexdigest()[:16]


def stale(kit_id: str) -> Optional[str]:
    """None when the kit's screenshots were taken (or confirmed) against the app's current look files; otherwise
    a plain sentence that names the exact command to rebuild."""
    data = kit(kit_id)
    if not data or kit_id not in LOOK_FILES:
        return None
    if data.get("look_fingerprint") == fingerprint(kit_id):
        return None
    return (f"The {data['name']} kit's screenshots are out of date: the app's look files ({', '.join(LOOK_FILES[kit_id])}) "
            f"changed since they were taken (kit.json look_fingerprint {data.get('look_fingerprint') or 'missing'}, now "
            f"{fingerprint(kit_id)}). Rebuild: {REBUILD}")


def kit_ids() -> list[str]:
    return sorted(p.name for p in KITS_DIR.iterdir() if (p / "kit.json").is_file()) if KITS_DIR.is_dir() else []


def kit_for(brief: str) -> Optional[str]:
    """The kit a brief is about, if any: a design of Kairos itself starts from the Kairos kit."""
    return "kairos" if _KAIROS.search(brief or "") and kit("kairos") else None


def hint(brief: str) -> str:
    """The line creative_direction and design_create add when the brief names something there is a kit for."""
    found = kit_for(brief)
    if not found:
        return ""
    return (f"This brief is about {kit(found)['name']} itself: call design_reference kit=\"{found}\" before writing "
            "any board. It shows you the real current app and site and puts the real logo, mascot and screenshots in "
            "the design's assets. Do not design it from memory or from an old style document.")


def _sheet(raws: list[bytes], box: tuple = (1280, 960), gap: int = 24) -> bytes:
    """Pictures side by side at one height on a mid-grey ground (so a light and a dark mark both show), sized to
    what a tool result may carry. One picture is simply fitted."""
    from PIL import Image
    images = []
    for raw in raws:
        image = Image.open(io.BytesIO(raw))
        images.append(image.convert("RGBA"))
    room = box[0] - gap * (len(images) - 1)
    height = min(box[1], int(room / sum(i.width / i.height for i in images)), max(i.height for i in images))
    sized = [i.resize((max(1, round(i.width * height / i.height)), height), Image.LANCZOS) for i in images]
    sheet = Image.new("RGB", (sum(i.width for i in sized) + gap * (len(sized) - 1), height), "#808080")
    x = 0
    for image in sized:
        sheet.paste(image, (x, 0), image)
        x += image.width + gap
    out = io.BytesIO()
    sheet.save(out, "PNG", optimize=True)
    return out.getvalue()


def add_kit(design_id: str, kit_id: str) -> tuple[str, list[bytes]]:
    data = kit(kit_id)
    if not data:
        raise LookupError(f"No brand kit `{kit_id}`. Kits: {', '.join(kit_ids()) or 'none'}.")
    from PIL import Image
    folder, lines, raws = KITS_DIR / kit_id, [], {}
    sheets = [[f for f in sheet if (folder / f).is_file()] for sheet in data.get("sheets", [])][:MAX_SHOWN]
    where = {f: n for n, sheet in enumerate(sheets, 1) for f in sheet}
    for item in data["images"]:
        raw = raws[item["file"]] = (folder / item["file"]).read_bytes()
        asset = design_store.add_asset(design_id, raw, item["file"].rsplit(".", 1)[-1])
        w, h = Image.open(io.BytesIO(raw)).size
        lines.append(f"- {asset} ({w}x{h}): {item['name']}. alt=\"{item['alt']}\""
                     + (f" [in picture {where[item['file']]}]" if item["file"] in where else ""))
    images = []
    for sheet in sheets:
        crop = data.get("crop") or {}
        parts = []
        for name in sheet:
            raw = raws[name]
            if name in crop:  # A tall capture is shown from its top: [width, height] of the part worth reading.
                out = io.BytesIO()
                Image.open(io.BytesIO(raw)).convert("RGB").crop((0, 0, *crop[name])).save(out, "PNG")
                raw = out.getvalue()
            parts.append(raw)
        if parts:
            images.append(_sheet(parts))
    notes = "\n".join(f"- {n}" for n in data.get("notes", []))
    text = (f"{data['name']} brand kit (as of {data.get('updated', 'unknown')}): {data.get('summary', '')}\n"
            f"Real files, now in this design's assets. Use them in <img src=\"assets/...\"> exactly as written:\n"
            + "\n".join(lines) + f"\nHow it looks today:\n{notes}\n"
            "Look at the pictures before you write a board, and build from what they show: the same grounds, shapes, "
            "type and mascot. Show the real screenshots inside device frames instead of redrawing the app.")
    return text, images


REFERENCES = {"title": "References", "format": "graphic", "orientation": "landscape"}


def _board(heading: str, figures: list[str], columns: int = 3) -> str:
    rows = "auto repeat(2, minmax(0, 1fr))" if columns > 1 else "auto minmax(0, 1fr)"
    return (f'<main style="display: grid; grid-template-columns: repeat({columns}, 1fr); grid-template-rows: {rows}; '
            'gap: 24px; width: 1600px; height: 1000px; padding: 40px; box-sizing: border-box; background: var(--ds-surface-2); '
            'color: var(--ds-text); font-family: var(--ds-font-sans)">'
            f'<h1 style="grid-column: 1 / -1; margin: 0; font-size: 30px; font-weight: 500">{heading}</h1>'
            + "".join(figures) + '</main>')


def _figure(asset: str, name: str, alt: str) -> str:
    return ('<figure style="display: grid; grid-template-rows: minmax(0, 1fr) auto; gap: 8px; min-height: 0; margin: 0">'
            f'<img src="{asset}" alt="{alt}" style="width: 100%; height: 100%; min-height: 0; '
            'object-fit: contain; object-position: top; border-radius: 12px">'
            f'<figcaption style="color: var(--ds-text-dim); font-size: 16px">{name}</figcaption></figure>')


def references_board(design_id: str, kit_id: str) -> str:
    """The kit's pictures on one board, so the person sees what the design is built from. It is the design's
    starter board (a design keeps at least one) and goes away when the first real board is added."""
    data = kit(kit_id) or {}
    names = {i["file"]: i for i in data.get("images", [])}
    figures = []
    for name in [f for sheet in data.get("sheets", []) for f in sheet if f in names][:6]:
        raw = (KITS_DIR / kit_id / name).read_bytes()
        asset = design_store.add_asset(design_id, raw, name.rsplit(".", 1)[-1])
        figures.append(_figure(asset, names[name]["name"], names[name]["alt"]))
    return _board(f'References: {data.get("name", kit_id)} as it looks today', figures)


def web_board(asset: Optional[str], address: str) -> str:
    """The starter board of a design that begins from a web page: the page's screenshot (or, when it could not be
    captured, a plain note), for the person to see what the design is built from."""
    label = re.sub(r"[<>\"&]", "", address)[:120]
    figures = ([_figure(asset, label, f"A screenshot of {label}")] if asset else
               ['<p style="margin: 0; color: var(--ds-text-dim); font-size: 24px">The page could not be captured.</p>'])
    return _board(f"References: {label}", figures, columns=1)


def add_files(design_id: str, files: list[tuple[Path, str]]) -> tuple[str, list[bytes]]:
    """The person's own attached images, copied into the design's assets."""
    from PIL import Image
    lines, images = [], []
    for path, name in files[:8]:
        ext = path.suffix.lower().lstrip(".")
        label = re.sub(r"[\r\n\"<>]+", " ", name)[:80]
        if ext not in design_store.ASSET_TYPES:
            lines.append(f"- {label}: not added (assets are PNG, JPEG, GIF or WebP images).")
            continue
        raw = path.read_bytes()
        try:
            w, h = Image.open(io.BytesIO(raw)).size
        except Exception:
            lines.append(f"- {label}: not added (it does not open as an image).")
            continue
        asset = design_store.add_asset(design_id, raw, ext)
        if len(images) < MAX_SHOWN:
            images.append(_sheet([raw]))
        lines.append(f"- {asset} ({w}x{h}): the person's file {label}")
    text = ("The person's files, now in this design's assets. Use them in <img src=\"assets/...\"> exactly as written:\n"
            + "\n".join(lines))
    return text, images
