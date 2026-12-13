"""Kairos Business brand file and routes (core/business_brand.py, routes/business_routes.py).
No external server and no real data: a temporary data folder.
Run: python scripts/test_business_brand.py
"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

_DATA = tempfile.TemporaryDirectory(prefix=".brand-test-")
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import FastAPI
from fastapi.testclient import TestClient

from core import business_brand
from core.middleware import require_admin, require_user
from routes import business_routes

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16
NORTHWIND = {"name": "Northwind Studio", "tagline": "Made to order.", "mode": "dark",
             "colors": {"base": "#14212b", "accent": "#2E8B8B", "accentHi": "#4FB3B3", "text": "nope"},
             "logo": "lockup.png", "mark": "../../secret.png",
             "apps": {"orders": {"label": "Orders", "url": "http://127.0.0.1:5281/?preview=1"},
                      "bad": {"url": "javascript:alert(1)"}, "Not A Slug!": {"url": "https://example.com"},
                      "extra": {"url": "https://example.com"}}}


class BrandTests(unittest.TestCase):
    def setUp(self):
        os.makedirs(business_brand.BRAND_DIR, exist_ok=True)
        for name in os.listdir(business_brand.BRAND_DIR):
            os.remove(os.path.join(business_brand.BRAND_DIR, name))

    def write(self, data):
        with open(business_brand.BRAND_FILE, "w", encoding="utf-8") as handle:
            json.dump(data, handle)

    def test_no_file_is_plain_kairos(self):
        self.assertIsNone(business_brand.load())
        self.assertIsNone(business_brand.public())

    def test_normalize_keeps_only_safe_values(self):
        brand = business_brand.normalize(NORTHWIND)
        self.assertEqual(brand["colors"], {"base": "#14212B", "accent": "#2E8B8B", "accentHi": "#4FB3B3"})
        self.assertEqual(list(brand["apps"]), ["orders", "extra"])  # a bad scheme and a bad key are dropped
        self.assertEqual(brand["logo"], "lockup.png")
        self.assertNotIn("mark", brand)  # a path outside the folder is never named
        self.assertIsNone(business_brand.normalize({"name": "   "}))

    def test_assets_served_only_when_present_inside_folder(self):
        self.write(NORTHWIND)
        self.assertIsNone(business_brand.asset_path("logo"))  # named but missing
        Path(business_brand.BRAND_DIR, "lockup.png").write_bytes(PNG)
        self.assertTrue(business_brand.asset_path("logo"))
        self.assertIsNone(business_brand.asset_path("mark"))
        self.assertEqual(business_brand.public()["logo_url"], "/api/business/asset/logo")

    def test_apps_are_capped(self):
        many = {f"app{i}": {"url": "https://example.com"} for i in range(20)}
        self.assertEqual(len(business_brand.normalize({"name": "X", "apps": many})["apps"]), business_brand.MAX_APPS)


class ShippedDefaultTests(unittest.TestCase):
    """A build can place business-defaults/brand.json; the first start copies it into the data folder."""

    def setUp(self):
        BrandTests.setUp(self)
        self.shipped = tempfile.TemporaryDirectory(prefix=".brand-shipped-")
        self.addCleanup(self.shipped.cleanup)
        self.addCleanup(setattr, business_brand, "SHIPPED_DEFAULT_DIR", business_brand.SHIPPED_DEFAULT_DIR)
        self.addCleanup(setattr, business_brand, "_seed_tried", False)
        business_brand.SHIPPED_DEFAULT_DIR = self.shipped.name
        business_brand._seed_tried = False

    def ship(self, data, **files):
        Path(self.shipped.name, "brand.json").write_text(json.dumps(data), encoding="utf-8")
        for name, content in files.items():
            Path(self.shipped.name, name.replace("_", ".")).write_bytes(content)

    def test_no_shipped_default_changes_nothing(self):
        self.assertFalse(business_brand.seed_shipped_default())
        self.assertIsNone(business_brand.load())
        self.assertFalse(os.path.exists(business_brand.BRAND_FILE))

    def test_first_load_copies_the_default_and_its_logo(self):
        self.ship(NORTHWIND, lockup_png=PNG)
        self.assertEqual(business_brand.load()["name"], "Northwind Studio")
        self.assertTrue(os.path.isfile(business_brand.BRAND_FILE))
        self.assertTrue(business_brand.asset_path("logo"))  # copied beside the brand file

    def test_an_existing_brand_file_is_never_replaced(self):
        BrandTests.write(self, {"name": "Own Brand"})
        self.ship(NORTHWIND)
        self.assertFalse(business_brand.seed_shipped_default())
        self.assertEqual(business_brand.load()["name"], "Own Brand")

    def test_unusable_default_is_ignored(self):
        self.ship({"name": "  "})
        self.assertFalse(business_brand.seed_shipped_default())
        Path(self.shipped.name, "brand.json").write_text("not json", encoding="utf-8")
        self.assertFalse(business_brand.seed_shipped_default())
        self.assertIsNone(business_brand.load())

    def test_tabs_list_is_cleaned(self):
        brand = business_brand.normalize({"name": "N", "tabs": ["orders", "orders", "Bad Slug", 7, "reports"]})
        self.assertEqual(brand["tabs"], ["orders", "reports"])
        self.assertEqual(business_brand.normalize({"name": "N"})["tabs"], [])

    def test_first_start_turns_on_the_listed_tabs_once(self):
        """David, 2026-12-12: the tabs we build for a business are on when it first opens Kairos; one it later
        turns off stays off. A listed tab that is not installed is skipped."""
        from unittest import mock
        from core import custom_tabs
        enabled = set()
        with mock.patch.object(custom_tabs, "template_slugs", return_value={"orders", "reports", "crm"}), \
             mock.patch.object(custom_tabs, "enabled_templates", side_effect=lambda: set(enabled)), \
             mock.patch.object(custom_tabs, "set_template_enabled", side_effect=lambda slug, on: enabled.add(slug) if on else enabled.discard(slug)):
            self.ship({**NORTHWIND, "tabs": ["orders", "reports", "missing"]})
            self.assertTrue(business_brand.seed_shipped_default())
            self.assertEqual(enabled, {"orders", "reports"})
            enabled.discard("reports")  # the business turns one off
            self.assertFalse(business_brand.seed_shipped_default())  # already seeded: nothing turned back on
            business_brand.load()
            self.assertEqual(enabled, {"orders"})

    def test_no_shipped_brand_turns_nothing_on(self):
        from unittest import mock
        from core import custom_tabs
        with mock.patch.object(custom_tabs, "set_template_enabled") as turn_on:
            self.assertIsNone(business_brand.load())
            turn_on.assert_not_called()


class RouteTests(unittest.TestCase):
    def setUp(self):
        BrandTests.setUp(self)
        self.app = FastAPI()
        self.app.include_router(business_routes.router)
        self.app.dependency_overrides[require_user] = lambda: "admin"
        self.client = TestClient(self.app)

    def test_get_and_asset(self):
        self.assertEqual(self.client.get("/api/business/brand").json(), {"brand": None})
        BrandTests.write(self, NORTHWIND)
        Path(business_brand.BRAND_DIR, "lockup.png").write_bytes(PNG)
        self.assertEqual(self.client.get("/api/business/brand").json()["brand"]["name"], "Northwind Studio")
        self.assertEqual(self.client.get("/api/business/asset/logo").content, PNG)
        self.assertEqual(self.client.get("/api/business/asset/mark").status_code, 404)

    def test_put_needs_admin_and_keeps_logo_files(self):
        def refuse():
            from fastapi import HTTPException
            raise HTTPException(status_code=403)
        self.app.dependency_overrides[require_admin] = refuse
        self.assertEqual(self.client.put("/api/business/brand", json={"name": "X"}).status_code, 403)
        self.app.dependency_overrides[require_admin] = lambda: "admin"
        BrandTests.write(self, NORTHWIND)
        saved = self.client.put("/api/business/brand", json={"name": "Northwind Studio", "logo": "other.png", "colors": {"base": "#112233"}})
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(business_brand.load()["logo"], "lockup.png")  # a request never names a logo file
        self.assertEqual(self.client.put("/api/business/brand", json={"name": ""}).status_code, 400)


if __name__ == "__main__":
    unittest.main()
