"""The mocked backend (demo/fixtures.js: every window check and the website's demo) has the same features on as a new
Kairos does (core/host_features.py), so a feature switched on is also tried in the windows.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_demo_features.py"""
import json
import subprocess
import sys
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO))
from core import host_features  # noqa: E402

ASK = """
const state = JSON.parse(process.argv[1]);
require('./demo/fixtures.js')({ state });
console.log(JSON.stringify(Object.fromEntries(JSON.parse(process.argv[2]).map(n => [n, state.hostOn(n)]))));
"""


def answers(state: dict, names: list) -> dict:
    out = subprocess.run(["node", "-e", ASK, json.dumps(state), json.dumps(names)], cwd=REPO, capture_output=True, text=True,
                         encoding="utf-8", timeout=60)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


class DemoFeatures(unittest.TestCase):
    def test_the_same_features_are_on(self):
        self.maxDiff = None
        demo = answers({"empty": False}, list(host_features.FEATURES))
        differ = {n: f"demo {demo[n]}, Kairos {on}" for n, on in host_features.FEATURES.items() if demo[n] is not on}
        self.assertEqual(differ, {}, "change HOST_ON in demo/fixtures.js with core/host_features.py")

    def test_the_list_names_only_features_that_exist(self):
        source = (REPO / "demo" / "fixtures.js").read_text(encoding="utf-8")
        listed = "".join(source.split("const HOST_ON = new Set((", 1)[1].split(").split(", 1)[0].split('"')[1::2]).split()
        self.assertEqual([n for n in listed if n not in host_features.FEATURES], [])
        self.assertEqual(len(listed), len(set(listed)), "named twice")

    def test_a_check_sets_one_itself(self):
        on = next(n for n, v in host_features.FEATURES.items() if v)
        self.assertEqual(answers({"hostFeatures": {on: False}}, [on]), {on: False})
        self.assertEqual(answers({"hostFeatures": {"kip_outreach_live": True}}, ["kip_outreach_live"]), {"kip_outreach_live": True})


if __name__ == "__main__":
    unittest.main()
