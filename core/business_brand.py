"""A business's own brand and apps for its Kairos install (Kairos Business, 2026-11-19).

Each business gets its own Kairos (one install or one private server per
business). That install can carry a brand file, `<data>/business/brand.json`,
written by us at setup or by its admin in the app:

    {
      "name": "Northwind Studio", "tagline": "...",
      "colors": {"base": "#14212B", "panel": "#1D2F3D", "accent": "#2E8B8B",
                 "accentHi": "#4FB3B3", "signal": "#E0A030", "text": "#EEF1F6"},
      "mode": "dark",
      "logo": "lockup.png", "mark": "mark.png",
      "apps": {"orders": {"label": "Orders", "url": "https://..."}},
      "tabs": ["orders", "reports"]
    }

With no file the install is plain Kairos and nothing here changes anything.
The colours become the install's default look and its accent; the logo and
name sit in the sidebar with "powered by Kairos"; each app becomes a
tab, if a tab with the app's key is installed (static/js/businessAppTab.js
frames it with the same theme). Logos are files in the same folder; only png,
webp and jpeg are served.

A build can also ship a default brand (see `seed_shipped_default`). "tabs" lists
the built-in tabs we made for that business: the first start of such a build
turns them on, once, so the business never has to (David, 2026-12-12).
"""
from __future__ import annotations

import json
import os
import re
import shutil
from typing import Optional
from urllib.parse import urlparse

from core import atomic_io
from core.constants import BASE_DIR, DATA_DIR

BRAND_DIR = os.path.join(DATA_DIR, "business")
BRAND_FILE = os.path.join(BRAND_DIR, "brand.json")
COLOR_KEYS = ("base", "panel", "accent", "accentHi", "signal", "text")
APP_KEY = re.compile(r"^[a-z][a-z0-9-]{0,30}$")  # an app's key is the slug of the tab that frames it
MAX_APPS = 8
MAX_TABS = 16
SHIPPED_DEFAULT_DIR = os.path.join(BASE_DIR, "business-defaults")  # a build may place brand.json (and its logos) here
ASSET_KINDS = ("logo", "mark")
_HEX = re.compile(r"^#[0-9a-fA-F]{6}$")
_ASSET_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(png|webp|jpe?g)$")


def _clean_text(value, limit: int) -> str:
    return " ".join(str(value or "").split())[:limit] if isinstance(value, (str, int, float)) else ""


def _clean_url(value) -> str:
    if not isinstance(value, str):
        return ""
    url = value.strip()
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc or len(url) > 500:
        return ""
    return url


def normalize(raw) -> Optional[dict]:
    """A safe copy of a brand file, or None when it has no usable name."""
    if not isinstance(raw, dict):
        return None
    name = _clean_text(raw.get("name"), 60)
    if not name:
        return None
    colors_in = raw.get("colors") if isinstance(raw.get("colors"), dict) else {}
    colors = {key: colors_in[key].upper() for key in COLOR_KEYS
              if isinstance(colors_in.get(key), str) and _HEX.fullmatch(colors_in[key])}
    apps_in = raw.get("apps") if isinstance(raw.get("apps"), dict) else {}
    apps = {}
    for key, entry in apps_in.items():
        if len(apps) >= MAX_APPS:
            break
        if isinstance(key, str) and APP_KEY.fullmatch(key) and isinstance(entry, dict) and (url := _clean_url(entry.get("url"))):
            apps[key] = {"label": _clean_text(entry.get("label"), 30) or key.capitalize(), "url": url}
    tabs = []
    for slug in raw.get("tabs") if isinstance(raw.get("tabs"), list) else []:
        if isinstance(slug, str) and APP_KEY.fullmatch(slug) and slug not in tabs and len(tabs) < MAX_TABS:
            tabs.append(slug)
    assets = {}
    for kind in ASSET_KINDS:
        file = raw.get(kind)
        if isinstance(file, str) and _ASSET_NAME.fullmatch(file):
            assets[kind] = file
    return {
        "name": name,
        "tagline": _clean_text(raw.get("tagline"), 120),
        "colors": colors,
        "mode": raw.get("mode") if raw.get("mode") in ("dark", "light") else "dark",
        "apps": apps,
        "tabs": tabs,
        **assets,
    }


_seed_tried = False


def seed_shipped_default() -> bool:
    """First start of a build that ships a default brand: copy `business-defaults/brand.json` (and the logo files
    it names) into `<data>/business/`, but only when the install has no brand.json of its own. Once copied the
    install's file is the only one read, so an admin's later edits are never overwritten. True when it seeded."""
    if os.path.exists(BRAND_FILE):
        return False
    try:
        with open(os.path.join(SHIPPED_DEFAULT_DIR, "brand.json"), encoding="utf-8") as handle:
            brand = normalize(json.load(handle))
    except (OSError, ValueError):
        return False
    if brand is None:
        return False
    os.makedirs(BRAND_DIR, exist_ok=True)
    for kind in ASSET_KINDS:
        name = brand.get(kind)
        shipped = os.path.join(SHIPPED_DEFAULT_DIR, name) if name else ""
        if shipped and os.path.isfile(shipped):
            shutil.copyfile(shipped, os.path.join(BRAND_DIR, name))
    atomic_io.write_json_atomic(BRAND_FILE, brand)
    _turn_on_tabs(brand["tabs"])
    return True


def _turn_on_tabs(slugs: list) -> list:
    """Turn on the built-in tabs a shipped brand lists. Runs only when seeding, so a tab the business later turns
    off stays off. A slug with no installed tab is skipped. Returns the slugs turned on."""
    from core import custom_tabs
    installed, on, turned = custom_tabs.template_slugs(), custom_tabs.enabled_templates(), []
    for slug in slugs:
        if slug in installed and slug not in on:
            custom_tabs.set_template_enabled(slug, True)
            turned.append(slug)
    return turned


def load() -> Optional[dict]:
    global _seed_tried
    if not _seed_tried and not os.path.exists(BRAND_FILE):
        _seed_tried = True  # looked once per run; a plain install pays one failed file lookup, ever
        seed_shipped_default()
    try:
        with open(BRAND_FILE, encoding="utf-8") as handle:
            return normalize(json.load(handle))
    except (OSError, ValueError):
        return None


def save(raw) -> dict:
    brand = normalize(raw)
    if brand is None:
        raise ValueError("a brand needs a name")
    os.makedirs(BRAND_DIR, exist_ok=True)
    atomic_io.write_json_atomic(BRAND_FILE, brand)
    return brand


def asset_path(kind: str) -> Optional[str]:
    """The logo or mark file, only when the brand names one that exists inside the brand folder."""
    brand = load()
    if not brand or kind not in ASSET_KINDS or not brand.get(kind):
        return None
    path = os.path.realpath(os.path.join(BRAND_DIR, brand[kind]))
    if os.path.dirname(path) != os.path.realpath(BRAND_DIR) or not os.path.isfile(path):
        return None
    return path


def public(brand: Optional[dict] = None) -> Optional[dict]:
    """What the app's pages get: the brand with its logo files as URLs."""
    brand = brand if brand is not None else load()
    if not brand:
        return None
    out = {key: value for key, value in brand.items() if key not in ASSET_KINDS}
    for kind in ASSET_KINDS:
        if asset_path(kind):
            out[f"{kind}_url"] = f"/api/business/asset/{kind}"
    return out
