"""What ships names nobody real: no example, placeholder, help text or model instruction holds the maker's own name.
The name is read from electron/package.json (its author, where it belongs), so it is not repeated here.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_shipped_examples.py
"""
import json
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ.setdefault("JARVIS_DATA_DIR", tempfile.mkdtemp(prefix="kairos-shipped-examples-"))

AUTHOR = json.loads((ROOT / "electron" / "package.json").read_text(encoding="utf-8"))["author"]
NAME = re.compile(r"(?<![A-Za-z])(?:%s)(?![A-Za-z])" % "|".join(map(re.escape, AUTHOR.split())), re.I)
# Where the page's code quotes something; a comment is no quote.
QUOTED = re.compile(r"'(?:[^'\\\n]|\\.)*'|\"(?:[^\"\\\n]|\\.)*\"|`(?:[^`\\]|\\.)*`")


def without_comments(source: str) -> str:
    source = re.sub(r"/\*.*?\*/", " ", source, flags=re.S)
    return re.sub(r"(?m)(^|\s)//.*$", r"\1", source)


class ShippedExamples(unittest.TestCase):
    def test_the_pages_words(self):
        found, seen = [], 0
        for path in (ROOT / "static" / "js").rglob("*.js"):
            if "vendor" in path.parts:
                continue
            seen += 1
            source = path.read_text(encoding="utf-8")
            if NAME.search(source):
                found += [f"{path.name}: {q[:80]}" for q in QUOTED.findall(without_comments(source)) if NAME.search(q)]
        self.assertGreater(seen, 100)
        self.assertEqual(found, [])

    def test_the_connectors_fields(self):
        import importlib
        import pkgutil
        from core.connectors import platforms
        from core.connectors.base import Connector
        for module in pkgutil.iter_modules(platforms.__path__):
            importlib.import_module(f"{platforms.__name__}.{module.name}")
        kinds = Connector.__subclasses__()
        self.assertGreater(len(kinds), 3)
        for kind in kinds:
            words = [kind.label, kind.description, getattr(kind, "sender_help", "")]
            words += [str(value) for field in kind.fields for value in vars(field).values()]
            self.assertFalse([w for w in words if NAME.search(w or "")], kind.__name__)

    def test_what_every_model_is_told(self):
        from core import system_prompt
        texts = [value for value in vars(system_prompt).values() if isinstance(value, str) and value is not system_prompt.__doc__]
        texts += [system_prompt.for_claude(is_admin=True), system_prompt.for_claude(is_admin=False)]
        texts = [re.sub(r"\S*[\\/]\S*", "", text) for text in texts]     # this computer's own folders may hold the name
        self.assertFalse([t[max(0, NAME.search(t).start() - 40):][:90] for t in texts if NAME.search(t)])


if __name__ == "__main__":
    unittest.main()
