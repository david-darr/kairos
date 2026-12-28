"""Builds the Kairos brand kit the Design canvas grounds Kairos designs in (core/design_kits/kairos/).

    .venv/Scripts/python.exe scripts/build_design_kit.py --shots <folder of current app screenshots>
    .venv/Scripts/python.exe scripts/build_design_kit.py --confirm-unchanged     # the look did not really change
    .venv/Scripts/python.exe scripts/build_design_kit.py --check                 # exit 1 when the kit is out of date

Kip is drawn here from the flat mascot's own geometry (static/js/mascot.js: a 140 box, body r44 at 70,76, the bite
r20 and the gold point r9 at 100,36, pill eyes) in the Night and Parchment colours of static/css/kairos-theme.css.
The app screenshots are real captures of the running app on sample data (never a person's own chats): Kip's page as
people get it, taken by `node scripts/run-electron-test.cjs ui-smoke --bots-kippage-only`. Pass the folder it names
under "Screenshots", which holds kit-desktop-night.png, kit-desktop-parchment.png, kit-phone-night.png and
kit-phone-parchment.png; add website.png (the current site, docs/index.html, at 1440 wide) when the site changed.

Staleness: kit.json records `look_fingerprint`, a hash of the files that decide how the app and the website look
(core/design_grounding.py LOOK_FILES: the theme and shell CSS, the Kip mascot, the website, the logo).
scripts/test_design_references.py fails when they no longer match, naming this command. Retake the screenshots
(Night and Parchment, desktop and phone, plus the site at 1440 wide), run this with --shots, and update kit.json's notes
if the look changed. --shots (or --confirm-unchanged, for a change that does not alter the look: a comment, a rename)
records the new fingerprint (and, with --shots, the date the screenshots were taken).
"""
import argparse
import datetime
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from PIL import Image, ImageDraw  # noqa: E402

from core import design_grounding  # noqa: E402

OUT = ROOT / "core" / "design_kits" / "kairos"
THEMES = {"night": {"body": "#F2E8D8", "eye": "#1B1612", "point": "#E2B154", "tile": "#2A221C"},
          "parchment": {"body": "#3A2A20", "eye": "#FBF6EE", "point": "#B8893B", "tile": "#FBF6EE"}}
SHOTS = {"kit-desktop-night.png": "app-desktop-night.webp", "kit-desktop-parchment.png": "app-desktop-parchment.webp",
         "kit-phone-night.png": "app-phone-night.webp", "kit-phone-parchment.png": "app-phone-parchment.webp",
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


def stamp(retaken: bool) -> str:
    """Record the look files' fingerprint (and, when the screenshots were retaken, today's date) in kit.json: a text
    edit, so the file's layout stays."""
    path = OUT / "kit.json"
    text = path.read_text(encoding="utf-8")
    fingerprint = design_grounding.fingerprint("kairos")
    today = datetime.date.today().isoformat()
    if retaken:
        text = re.sub(r'"updated": "[^"]*",', f'"updated": "{today}",', text, count=1)
    if '"look_fingerprint"' in text:
        text = re.sub(r'"look_fingerprint": "[^"]*"', f'"look_fingerprint": "{fingerprint}"', text, count=1)
    else:
        text = re.sub(r'("updated": "[^"]*",)', rf'\1\n  "look_fingerprint": "{fingerprint}",', text, count=1)
    path.write_text(text, encoding="utf-8", newline="\n")
    design_grounding.kit.cache_clear()
    return fingerprint


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--shots", help="folder of fresh app captures (file names above)")
    parser.add_argument("--confirm-unchanged", action="store_true",
                        help="the look files changed but the look did not: record the fingerprint without new screenshots")
    parser.add_argument("--check", action="store_true", help="only report whether the kit is out of date (exit 1 if so)")
    args = parser.parse_args()
    if args.check:
        message = design_grounding.stale("kairos")
        print(message or "The Kairos kit matches the app's current look files.")
        sys.exit(1 if message else 0)
    if args.confirm_unchanged and args.shots:
        parser.error("use --shots (new screenshots) or --confirm-unchanged, not both")
    OUT.mkdir(parents=True, exist_ok=True)
    if not args.confirm_unchanged:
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
            else:
                print(f"missing {name}: {target} was not replaced")
    if args.shots or args.confirm_unchanged:
        print("look_fingerprint", stamp(retaken=bool(args.shots)))
    print("\n".join(f"{p.name} {p.stat().st_size}" for p in sorted(OUT.iterdir())))


if __name__ == "__main__":
    main()
