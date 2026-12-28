"""Connector brand icons (feat/connector-logos, 2026-12-03): static/js/connectorIcons.js and static/vendor/simple-icons/.

What these prove: every connector product Kairos knows (the catalog, the built-in products, the claude.ai connectors, the
messaging channels, and the products the brief names) either has a Simple Icons file that exists, is a plain path
drawing (nothing that could run or load something) and has an official brand colour, or is declared a fallback; no
product is in both lists; the licence and the trademark disclaimer travel with the icons and THIRD_PARTY_NOTICES.md names them;
and nothing loads icons from another site.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_connector_logos.py
"""
import json
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from core import connector_products, integrations  # noqa: E402

VENDOR = ROOT / "static" / "vendor" / "simple-icons"
SOURCE = (ROOT / "static" / "js" / "connectorIcons.js").read_text(encoding="utf-8")


def _export(name):
    return json.loads(re.search(rf"export const {name} = (.+);\n", SOURCE).group(1))


ICONS, FALLBACKS = _export("ICONS"), _export("FALLBACKS")
key = lambda value: re.sub(r"[^a-z0-9]", "", str(value).lower())  # noqa: E731  (connectorIconKey)
# Products the brief names, by their display names (claude.ai connectors, Microsoft, and so on).
NAMED = ["Gmail", "Google Drive", "Google Calendar", "Google Docs", "Google Sheets", "Google Slides", "Slack", "Notion",
         "Linear", "Atlassian", "Jira", "Confluence", "GitHub", "Canva", "Figma", "HubSpot", "Asana", "Box", "monday.com",
         "Intercom", "Datadog", "Netlify", "Square", "Klaviyo", "Semgrep", "Microsoft", "Outlook", "OneDrive", "Teams",
         "Telegram", "Discord", "Signal", "Matrix", "Mattermost", "Slack"]


def known_products():
    ids = {s["id"] for s in connector_products.catalog()} | set(connector_products.COLORS) | set(connector_products.CLAUDE_AI.values())
    ids |= set(connector_products._PRODUCTS) | set(NAMED) | {integrations.HIGGSFIELD["id"]}      # in the catalog only while its switch is on
    ids |= {p.stem for p in (ROOT / "core" / "connectors" / "platforms").glob("*.py") if not p.stem.startswith("_")}
    return sorted(ids)


class ConnectorLogoTests(unittest.TestCase):
    def test_every_known_product_has_an_icon_or_a_declared_fallback(self):
        self.assertGreater(len(known_products()), 60)
        for product in known_products():
            with self.subTest(product=product):
                # A registered product is drawn by its mark (the Microsoft tools all use "microsoft"), not by its own id.
                shown = key((connector_products._PRODUCTS.get(product) or {}).get("mark") or product)
                self.assertTrue(shown in ICONS or shown in FALLBACKS, f"{product}: no icon and no declared fallback")

    def test_no_product_is_both_an_icon_and_a_fallback(self):
        self.assertEqual(set(ICONS) & set(FALLBACKS), set())
        self.assertEqual(len(FALLBACKS), len(set(FALLBACKS)))

    def test_keys_are_normalised(self):
        for k in [*ICONS, *FALLBACKS]:
            self.assertEqual(k, key(k))

    def test_each_icon_file_exists_and_is_a_plain_drawing(self):
        for k, (slug, hexcolor) in ICONS.items():
            with self.subTest(product=k):
                svg = (VENDOR / f"{slug}.svg").read_text(encoding="utf-8")
                self.assertTrue(svg.startswith("<svg"), slug)
                self.assertRegex(hexcolor, r"^[0-9A-F]{6}$")
                low = svg.lower()
                for bad in ("<script", "href", "<image", "<foreignobject", "onload", "javascript:", "<style", "url("):
                    self.assertNotIn(bad, low, f"{slug}: {bad}")
                self.assertLess(len(svg), 8000)

    def test_only_listed_files_are_bundled(self):
        used = {slug for slug, _ in ICONS.values()}
        files = {p.stem for p in VENDOR.glob("*.svg")}
        self.assertEqual(files, used, "an icon file nothing uses, or a listed icon without its file")
        self.assertEqual({p.name for p in VENDOR.iterdir() if p.suffix != ".svg"}, {"LICENSE.md", "DISCLAIMER.md"})

    def test_licence_and_disclaimer_travel_with_the_icons_and_are_noticed(self):
        self.assertIn("CC0 1.0 Universal", (VENDOR / "LICENSE.md").read_text(encoding="utf-8"))
        self.assertIn("Simple Icons cannot be held responsible", (VENDOR / "DISCLAIMER.md").read_text(encoding="utf-8"))
        notices = (ROOT / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
        self.assertIn("## Simple Icons", notices)
        self.assertIn("16.38.0", notices)
        self.assertIn("trademark", notices.lower())
        self.assertIn("CC0", notices)

    def test_icons_come_from_the_app_never_from_another_site(self):
        self.assertNotIn("http://", SOURCE.replace("https://", "").split("export const ICONS")[1])
        marks = (ROOT / "static" / "js" / "connectorMarks.js").read_text(encoding="utf-8")
        self.assertNotRegex(marks, r"https?://(?!www\.w3\.org)")
        self.assertIn("/static/vendor/simple-icons/", SOURCE)

    def test_notion_and_sentry_resolve_to_their_icon_for_every_record_the_app_makes(self):
        from core import connector_accounts
        for name, url in (("Notion", "https://mcp.notion.com/mcp"), ("Sentry", "https://mcp.sentry.dev/mcp")):
            for mcp_type, extra in (("http", {"url": url}), ("stdio", {"command": "npx"})):   # a catalog add, and one added by hand
                item = {"id": "x", "name": name, "mcp_type": mcp_type, **extra}
                mark = connector_accounts.describe(item, [item])["mark"]
                self.assertIn(key(mark), ICONS, f"{name} ({mcp_type}) has mark {mark!r} with no Simple Icons file")
                self.assertTrue((VENDOR / f"{ICONS[key(mark)][0]}.svg").exists())

    def test_local_files_has_a_builtin_folder_glyph_not_the_plug(self):
        from core import connector_accounts
        item = {"id": "x", "name": "Local files", "mcp_type": "stdio", "command": "npx"}
        mark = connector_accounts.describe(item, [item])["mark"]
        marks = (ROOT / "static" / "js" / "connectorMarks.js").read_text(encoding="utf-8")
        self.assertIn(f"{key(mark)}: FOLDER", marks)
        self.assertNotIn(key(mark), ICONS)

    def test_microsoft_products_keep_their_bundled_mark(self):
        for k in ("microsoft", "outlook", "onedrive", "teams"):
            self.assertIn(k, FALLBACKS)
        self.assertTrue((ROOT / "static" / "img" / "model-marks" / "microsoft.svg").exists())


if __name__ == "__main__":
    unittest.main()
