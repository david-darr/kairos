"""Local picture edits for the chat's viewer (Designs/Chats "The viewer", approved with its tools 2026-12-18).

Remove background, Erase and Resize each make a new picture from the bytes they are given and never touch the
original (services/chat_media_edits.py saves the result as a new file). Everything here runs on this computer with
Pillow alone: no model, no download, no paid service. That is also its limit, and each function says so plainly:

- remove_background: takes away a plain background, one colour touching the edges (a product shot, a logo, a
  drawing on white). A photo's busy background is refused with a reason rather than cut badly. A real cut-out of
  any photo needs a matting model (for example an ONNX one run on onnxruntime, which the runtime already has).
- erase: fills a marked box from the colours around it, which hides a small thing on an even background. It does
  not invent texture or detail; that needs an inpainting model.
- resize: any size up to MAX_SIDE, keeping the format, with high-quality resampling.

Every function takes and returns bytes, so the callers stay free of Pillow and the tests can run them directly.
"""
from __future__ import annotations

import io
import statistics

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps

MAX_SIDE = 8000
MAX_PIXELS = 40_000_000
FORMATS = {"PNG": "png", "JPEG": "jpg", "WEBP": "webp", "GIF": "png"}


class EditRefused(ValueError):
    """The edit cannot be done to this picture; the message says why, in words for the person."""


def open_picture(data: bytes) -> Image.Image:
    try:
        image = Image.open(io.BytesIO(data))
        image.load()
    except Exception as error:  # Pillow raises many kinds for a bad file
        raise EditRefused("This file is not a picture these tools can read.") from error
    if image.width * image.height > MAX_PIXELS:
        raise EditRefused("This picture is too large to edit here.")
    return ImageOps.exif_transpose(image)


def _encode(image: Image.Image, fmt: str) -> tuple[bytes, str]:
    fmt = fmt if fmt in FORMATS else "PNG"
    if fmt == "GIF":
        fmt = "PNG"
    if fmt == "JPEG" and image.mode not in ("RGB", "L"):
        image = image.convert("RGB")
    out = io.BytesIO()
    image.save(out, format=fmt, **({"quality": 92} if fmt in ("JPEG", "WEBP") else {}))
    return out.getvalue(), FORMATS[fmt]


def resize(data: bytes, width: int, height: int) -> tuple[bytes, str]:
    """The picture at width x height (both at least 1, at most MAX_SIDE). Returns (bytes, extension)."""
    image = open_picture(data)
    if not (1 <= int(width) <= MAX_SIDE and 1 <= int(height) <= MAX_SIDE):
        raise EditRefused(f"Choose a size between 1 and {MAX_SIDE} pixels on each side.")
    fmt = image.format or "PNG"
    if image.mode == "P":
        image = image.convert("RGBA")
    return _encode(image.resize((int(width), int(height)), Image.Resampling.LANCZOS), fmt)


def _border(image: Image.Image) -> list[tuple[int, int, int]]:
    w, h = image.size
    step = max(1, (w + h) // 400)
    pixels = image.load()
    points = [(x, 0) for x in range(0, w, step)] + [(x, h - 1) for x in range(0, w, step)]
    points += [(0, y) for y in range(0, h, step)] + [(w - 1, y) for y in range(0, h, step)]
    return [pixels[p] for p in points]


def remove_background(data: bytes, tolerance: int = 32) -> tuple[bytes, str]:
    """A PNG with the plain background made clear. Refused when the edges are not mostly one colour."""
    image = open_picture(data).convert("RGBA")
    rgb = image.convert("RGB")
    border = _border(rgb)
    colour = tuple(int(statistics.median(channel)) for channel in zip(*border))
    near = sum(1 for p in border if max(abs(a - b) for a, b in zip(p, colour)) <= tolerance)
    if near < len(border) * 0.6:
        raise EditRefused("The background is not one plain colour, so it was left as it is. "
                          "This tool removes plain backgrounds only.")
    # 255 where a pixel is close to the background colour, then only the part of that which touches an edge.
    difference = ImageChops.difference(rgb, Image.new("RGB", rgb.size, colour)).convert("L")
    close = difference.point(lambda v: 255 if v <= tolerance else 0)
    w, h = close.size
    pixels = close.load()
    step = max(1, (w + h) // 400)
    seeds = [(x, 0) for x in range(0, w, step)] + [(x, h - 1) for x in range(0, w, step)]
    seeds += [(0, y) for y in range(0, h, step)] + [(w - 1, y) for y in range(0, h, step)]
    for seed in seeds:
        if pixels[seed] == 255:
            ImageDraw.floodfill(close, seed, 128)
    background = close.point(lambda v: 255 if v == 128 else 0)
    if not background.getbbox():
        raise EditRefused("No plain background was found around the picture's edges.")
    # A slightly soft edge, so the cut does not look jagged.
    alpha = ImageChops.subtract(image.getchannel("A"), background.filter(ImageFilter.GaussianBlur(0.8)))
    image.putalpha(alpha)
    return _encode(image, "PNG")


def erase(data: bytes, box: tuple[float, float, float, float]) -> tuple[bytes, str]:
    """The picture with the box (left, top, right, bottom in pixels) filled from the colours around it."""
    image = open_picture(data)
    fmt = image.format or "PNG"
    image = image.convert("RGBA")
    w, h = image.size
    left, top, right, bottom = (int(round(v)) for v in box)
    left, right = sorted((max(0, min(w, left)), max(0, min(w, right))))
    top, bottom = sorted((max(0, min(h, top)), max(0, min(h, bottom))))
    if right - left < 2 or bottom - top < 2:
        raise EditRefused("Mark the area to erase first.")
    if (right - left) * (bottom - top) > w * h * 0.6:
        raise EditRefused("The marked area is most of the picture. Mark a smaller area to erase.")
    margin = max(8, (right - left + bottom - top) // 4)
    area = (max(0, left - margin), max(0, top - margin), min(w, right + margin), min(h, bottom + margin))
    region = image.crop(area)
    hole = Image.new("L", region.size, 0)
    ImageDraw.Draw(hole).rectangle((left - area[0], top - area[1], right - area[0] - 1, bottom - area[1] - 1), fill=255)
    ring = ImageChops.subtract(hole.filter(ImageFilter.MaxFilter(9)), hole)
    # Start from the average colour of the ring around the box, then let the edges flow in: each pass blurs the
    # region and puts the blur back inside the box only, with the blur getting finer as it goes.
    pixels = list(Image.composite(region, Image.new("RGBA", region.size), ring).getdata())
    weights = list(ring.getdata())
    total = sum(weights) or 1
    mean = tuple(int(sum(p[c] * wgt for p, wgt in zip(pixels, weights)) / total) for c in range(4))
    region.paste(Image.new("RGBA", region.size, mean), mask=hole)
    radius = max(right - left, bottom - top) / 2
    while radius >= 1:
        for _ in range(3):
            region.paste(region.filter(ImageFilter.GaussianBlur(radius)), mask=hole)
        radius /= 1.6
    image.paste(region, area[:2])
    if fmt == "JPEG":
        image = image.convert("RGB")
    return _encode(image, fmt)
