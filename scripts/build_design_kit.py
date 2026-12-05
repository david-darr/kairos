"""Builds the Kairos brand kit the Design canvas grounds Kairos designs in (core/design_kits/kairos/).

    .venv/Scripts/python.exe scripts/build_design_kit.py --shots <folder of current app screenshots>

Kip is drawn here from the flat mascot's own geometry (static/js/mascot.js: a 140 box, body r44 at 70,76, the bite
r20 and the gold point r9 at 100,36, pill eyes) in the Night and Parchment colours of static/css/kairos-theme.css.
The app screenshots are real captures of the running app on sample data (never a person's own chats); pass the folder
that holds kip-desktop-night-chat.png, kip-desktop-light-chat.png, kip-phone-night-chat.png and
kip-phone-light-chat.png, and website.png (the current site, docs/index.html, at 1440 wide) when it changed.
Run it again whenever the app's look changes, and update kit.json's notes to match.
"""
import argparse
import shutil
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "core" / "design_kits" / "kairos"
THEMES = {"night": {"body": "#F2E8D8", "eye": "#1B1612", "point": "#E2B154", "tile": "#2A221C"},
          "parchment": {"body": "#3A2A20", "eye": "#FBF6EE", "point": "#B8893B", "tile": "#FBF6EE"}}
SHOTS = {"kip-desktop-night-chat.png": "app-desktop-night.webp", "kip-desktop-light-chat.png": "app-desktop-parchment.webp",
         "kip-phone-night-chat.png": "app-phone-night.webp", "kip-phone-light-chat.png": "app-phone-parchment.webp",
         "website.png": "website-current.webp"}


def kip(theme: str, size: int = 560, tile: bool = False) -> Image.Image:
    c, k = THEMES[theme], 4 * size / 140  # drawn at 4x, then reduced
    big = Image.new("RGBA", (size * 4, size * 4), (0, 0, 0, 0))
    draw = ImageDraw.Draw(big)
    if tile:
        draw.rounded_rectangle((0, 0, size * 4 - 1, size * 4 - 1), radius=int(size * 4 * .24), fill=c["tile"])
    body = Image.new("RGBA", big.size, (0, 0, 0, 0))
    paint = ImageDraw.Draw(body)
    paint.ellipse(((70 - 44) * k, (76 - 44) * k, (70 + 44) * k, (76 + 44) * k), fill=c["body"])
    paint.ellipse(((100 - 20) * k, (36 - 20) * k, (100 + 20) * k, (36 + 20) * k), fill=(0, 0, 0, 0))
    big.alpha_composite(body)
    draw = ImageDraw.Draw(big)
    for x in (49, 73):
        draw.rounded_rectangle((x * k, 62 * k, (x + 12) * k, 88 * k), radius=6 * k, fill=c["eye"])
    draw.ellipse(((100 - 9) * k, (36 - 9) * k, (100 + 9) * k, (36 + 9) * k), fill=c["point"])
    return big.resize((size, size), Image.LANCZOS)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--shots")
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    for theme in THEMES:
        kip(theme).save(OUT / f"kip-{theme}.png", optimize=True)
        kip(theme, 512, tile=True).save(OUT / f"app-icon-{theme}.png", optimize=True)
    shutil.copyfile(ROOT / "static" / "img" / "kairos-logo.png", OUT / "logo.png")
    shutil.copyfile(ROOT / "docs" / "img" / "hero-figure.webp", OUT / "figure-halftone.webp")
    if args.shots:
        for name, target in SHOTS.items():
            source = Path(args.shots) / name
            if source.is_file():
                Image.open(source).convert("RGB").save(OUT / target, "WEBP", quality=88, method=6)
    print("\n".join(f"{p.name} {p.stat().st_size}" for p in sorted(OUT.iterdir())))


if __name__ == "__main__":
    main()
