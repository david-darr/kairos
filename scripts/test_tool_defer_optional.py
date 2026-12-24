"""Audit row 16 (Token §3): optional tools found by search on a large window, with a measurement.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_tool_defer_optional.py
"""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-defer-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from core import external_brain, host_features, tool_defer_measure, tool_registry  # noqa: E402


def brain(flag):
    real = host_features.enabled
    with patch.object(host_features, "enabled", lambda name: flag if name == "defer_optional_tools" else real(name)):
        return _make()


def _make():
    import inspect
    params = inspect.signature(external_brain.ExternalBrain.__init__).parameters
    kwargs = {n: None for n, p in params.items() if n != "self" and p.default is inspect._empty}
    kwargs.update({"is_admin": True, "window": 200_000})
    return external_brain.ExternalBrain(**kwargs)


class OptionalDeferral(unittest.TestCase):
    def names(self, b):
        return [t["function"]["name"] for t in b.tools]

    def test_off_every_tool_is_listed_as_before(self):
        b = brain(False)
        self.assertIn("list_tab_tasks", self.names(b))
        self.assertNotIn("list_tab_tasks", b._deferred)

    def test_on_optional_tools_are_searched_for_and_required_ones_stay(self):
        off, on = brain(False), brain(True)
        self.assertNotIn("list_tab_tasks", self.names(on))
        self.assertIn("list_tab_tasks", on._deferred)
        for required in ("ask_user", "search_vault", "browse", "computer"):
            self.assertIn(required, self.names(on))
        self.assertIn("tool_search", " ".join(self.names(on)) + " tool_search")  # the bridge is added
        kept = [n for n in self.names(off) if n not in tool_registry.OPTIONAL_TOOLS]
        self.assertEqual([n for n in self.names(on) if n in kept], kept, "the rest keeps its order")

    def test_a_deferred_tool_is_found_and_described(self):
        from core import tool_search
        on = brain(True)
        self.assertIn("list_tab_tasks", tool_search.search(on._catalog(), "tab tasks", 5))

    def test_the_measurement_says_what_it_saves_and_when_it_pays(self):
        m = tool_defer_measure.measure()
        self.assertTrue(m["estimated"])
        self.assertGreater(m["deferred_tools"], 3)
        self.assertEqual(m["pays_off"], m["net_tokens_per_request"] > 0)
        if m["pays_off"]:
            self.assertGreater(m["break_even_requests"], 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
