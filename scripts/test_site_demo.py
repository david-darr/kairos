"""The website's live demo (docs/demo) is built from the current app.

What this proves: every file the demo serves matches the app's front end
(static/) and the demo's own files (demo/) as they are now, so the site never
shows an older interface than the app ships, and the sample data the demo
answers with is the same module ui-smoke tests against.

Run: python scripts/test_site_demo.py (rebuild with scripts/build_site_demo.py)
"""
import importlib.util
import re
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

REPO = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("build_site_demo", REPO / "scripts" / "build_site_demo.py")
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)


class SiteDemoTests(unittest.TestCase):
    def test_current_chat_module_receives_the_demos_live_reply(self):
        subprocess.run(["node", "scripts/test_site_demo_live.cjs"], cwd=REPO, check=True, timeout=35)

    def test_the_demo_is_built_from_the_current_app(self):
        self.assertEqual(build.check(), [], "docs/demo is stale; run python scripts/build_site_demo.py")

    def test_the_check_notices_a_changed_app_file(self):
        # A changed copy stands in for the file: the app's own file is never written, so a test that is stopped,
        # or a suite that reads it at the same moment, cannot leave it changed.
        name = "static/css/kairos-theme.css"
        files = build.sources()
        with tempfile.TemporaryDirectory() as folder:
            copy = Path(folder) / "kairos-theme.css"
            copy.write_bytes(files[name].read_bytes())
            with patch.object(build, "sources", return_value={**files, name: copy}):
                self.assertNotIn(name, build.check(), "an unchanged copy is not stale")
                copy.write_bytes(copy.read_bytes() + b"\n/* probe */\n")
                self.assertIn(name, build.check())

    def test_the_demo_shares_ui_smokes_sample_data(self):
        smoke = (REPO / "scripts" / "ui-smoke.cjs").read_text(encoding="utf-8")
        self.assertIn('require("../demo/fixtures.js")', smoke)
        self.assertTrue((REPO / "docs" / "demo" / "fixtures.js").exists())

    def test_the_demo_runs_without_a_server(self):
        # Opened from disk there is no service worker and no module loading,
        # so the page loads plain scripts by relative paths only.
        page = (REPO / "docs" / "demo" / "index.html").read_text(encoding="utf-8")
        self.assertNotIn('type="module"', page)
        self.assertNotIn('"/static/', page)
        self.assertFalse((REPO / "docs" / "demo" / "sw.js").exists())
        # The Orbit home page links to the demo (it no longer embeds it in a frame).
        self.assertIn('href="demo/"', (REPO / "docs" / "index.html").read_text(encoding="utf-8"))

    def test_the_way_back_wears_the_sites_own_colours(self):
        # The pill was navy from the look before; the site is Night brown, cream and gold (docs/style.css).
        site = (REPO / "docs" / "style.css").read_text(encoding="utf-8").upper()
        page = (REPO / "docs" / "demo" / "index.html").read_text(encoding="utf-8")
        rules = [line for line in re.findall(r"\.demo-back[^{@]*\{[^}]*\}", page) if "#" in line]
        self.assertEqual(len(rules), 2, "the pill and its hover")
        for colour in re.findall(r"#[0-9A-Fa-f]{6}", " ".join(rules)):
            self.assertIn(colour.upper(), site)
        for name in ("night", "gold-hi"):
            self.assertIn(re.search(rf"--{name}:\s*(#[0-9A-F]{{6}})", site, re.I)[1], rules[0].upper())

    def test_every_late_import_can_be_bundled(self):
        # The demo is one bundle: esbuild can include a late import(...) only when it names its file in the code.
        # A path held in a variable is left out, and the page shows "... could not load" (Bots' Notices, 2026-11-25).
        # The tab loader in app.js is the one exception; build_site_demo.py rewrites it.
        import re
        found = []
        for path in sorted((REPO / "static" / "js").rglob("*.js")):
            if "vendor" in path.parts:
                continue
            for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
                for match in re.finditer(r"(?<![\w.$])import\(\s*([^\s)])", line):
                    if match.group(1) in "'\"`" or build.TAB_IMPORT in line:
                        continue
                    found.append(f"{path.relative_to(REPO).as_posix()}:{number}")
        self.assertEqual(found, [], "name the file in import(...) so the demo bundle includes it")

    def test_the_demo_ships_the_same_local_pdf_viewer_and_worker(self):
        for name in ("pdf.mjs", "pdf.worker.mjs"):
            self.assertTrue((REPO / "docs" / "demo" / "static" / "js" / "vendor" / name).exists())
        self.assertIn('./static/js/vendor/pdf.mjs', (REPO / "docs" / "demo" / "app.js").read_text(encoding="utf-8"))


    def test_forge_vendor_notices_and_terminal_styles_ship(self):
        folder = REPO / 'docs' / 'demo' / 'static' / 'js' / 'vendor'
        self.assertEqual((folder / 'forge-vendor.LICENSE.txt').read_bytes(),
                         (REPO / 'static/js/vendor/forge-vendor.LICENSE.txt').read_bytes())
        self.assertTrue((folder / 'xterm.css').exists())
        self.assertIn('CodeMirror', (REPO / 'docs/demo/app.js').read_text(encoding='utf-8'))


if __name__ == "__main__":
    unittest.main()
