"""Home scenes (2.4.0 beta, host feature home_scenes).

- It is ON by default (David asked for it in the beta); the on-by-default features are connector_space_names
  (scripts/test_field_runs_connectors.py) and home_scenes (this file). The default scene stays the current figure.
- GET /api/field/features lists it, and a stored override turns it off.
- The five pictures exist and the packaged app's backend filter ships static/img/home/.
Run: python scripts/test_home_scenes.py
"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

_DATA = tempfile.TemporaryDirectory(prefix="kairos-home-scenes-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from core import host_features, settings  # noqa: E402
from routes import field_report_routes  # noqa: E402


class HomeScenes(unittest.TestCase):
    def tearDown(self):
        settings.update_settings(host_features={})

    def test_on_by_default(self):
        self.assertIs(host_features.FEATURES["home_scenes"], True)
        self.assertTrue(host_features.enabled("home_scenes"))
        self.assertTrue(host_features.advertised()["home_scenes"])

    def test_listed_for_the_web_ui_and_can_be_turned_off(self):
        self.assertIn("home_scenes", field_report_routes.SCREENS)
        settings.update_settings(host_features={"home_scenes": False})
        self.assertFalse(host_features.enabled("home_scenes"))

    def test_pictures_are_there_and_ship(self):
        for name in ("meridian", "threshold", "vigil", "first-wind"):
            self.assertGreater((ROOT / "static" / "img" / "home" / f"{name}.webp").stat().st_size, 50_000, name)
        self.assertTrue((ROOT / "static" / "img" / "home-figure.webp").exists())
        build = json.loads((ROOT / "electron" / "package.json").read_text(encoding="utf-8"))["build"]
        backend = next(r for r in build["extraResources"] if r["to"] == "backend")["filter"]
        self.assertIn("**/*", backend)
        for excluded in ("!data/**", "!electron/**"):
            self.assertIn(excluded, backend)
        self.assertFalse([f for f in backend if "static" in f or "img" in f], "nothing filters static/img out")


if __name__ == "__main__":
    unittest.main()
