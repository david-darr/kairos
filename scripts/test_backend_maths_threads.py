"""The backend loads numpy with one maths thread, for itself alone (the first lines of app.py; F154: about 740 MB less
reserved memory). Each case starts a fresh Python that imports the real app.py on a throwaway data folder.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_backend_maths_threads.py
"""
import ctypes
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NAMES = ("OPENBLAS_NUM_THREADS", "GOTO_NUM_THREADS", "OMP_NUM_THREADS")
CHILD = "import json, os; print(json.dumps({n: os.environ.get(n) for n in %r}))" % (NAMES,)


def backend():
    """In the fresh process: import app.py and say what numpy found when it was first asked for."""
    sys.path.insert(0, str(ROOT))
    first = []

    class Watch:                    # asked before every import, so it sees who comes first
        def find_spec(self, name, path=None, target=None):
            if name == "numpy" and not first:
                first.append({n: os.environ.get(n) for n in NAMES})
            return None
    sys.meta_path.insert(0, Watch())
    assert "numpy" not in sys.modules
    import app  # noqa: F401
    import numpy
    child = subprocess.run([sys.executable, "-c", CHILD], capture_output=True, text=True, check=True).stdout
    print("RESULT" + json.dumps({"first": first[0], "after": {n: os.environ.get(n) for n in NAMES},
                                 "child": json.loads(child), "threads": threads(Path(numpy.__file__).parent)}))


def threads(numpy_folder):
    """How many threads the loaded maths library uses, or None where numpy brings no OpenBLAS (macOS may not)."""
    for folder in (numpy_folder.parent / "numpy.libs", numpy_folder / ".dylibs"):
        for library in folder.glob("*openblas*") if folder.is_dir() else ():
            loaded = ctypes.CDLL(str(library))
            for name in ("scipy_openblas_get_num_threads64_", "scipy_openblas_get_num_threads"):
                if hasattr(loaded, name):
                    return getattr(loaded, name)()
    return None


def start(**extra):
    from scripts.tab_test_support import TemporaryDirectory
    with TemporaryDirectory(prefix="kairos-maths-") as folder:
        env = {k: v for k, v in os.environ.items() if k not in NAMES}
        env.update(JARVIS_DATA_DIR=folder, **extra)
        done = subprocess.run([sys.executable, "-B", "-X", "utf8", __file__, "--backend"], cwd=ROOT, env=env,
                              capture_output=True, text=True, encoding="utf-8", timeout=180)
    lines = [line for line in done.stdout.splitlines() if line.startswith("RESULT")]
    assert lines, done.stderr[-3000:]
    return json.loads(lines[0][6:])


class Backend(unittest.TestCase):
    def test_numpy_loads_with_one_thread_and_nothing_else_inherits_it(self):
        found = start()
        self.assertEqual(found["first"]["OPENBLAS_NUM_THREADS"], "1", "something loads numpy before app.py's line")
        self.assertEqual(found["after"], dict.fromkeys(NAMES), "the setting is gone again")
        self.assertEqual(found["child"], dict.fromkeys(NAMES), "a process the backend starts has its usual threads")
        if found["threads"] is None:
            self.skipTest("numpy brings no OpenBLAS here")
        self.assertEqual(found["threads"], 1)

    def test_a_persons_own_setting_stays(self):
        found = start(OPENBLAS_NUM_THREADS="3")
        for when in ("first", "after", "child"):
            self.assertEqual(found[when]["OPENBLAS_NUM_THREADS"], "3", when)
        if found["threads"] is not None:
            self.assertEqual(found["threads"], min(3, os.cpu_count()))
        found = start(OMP_NUM_THREADS="2")
        for when in ("first", "after", "child"):
            self.assertEqual(found[when], {**dict.fromkeys(NAMES), "OMP_NUM_THREADS": "2"}, when)


if __name__ == "__main__":
    if sys.argv[1:] == ["--backend"]:
        backend()
    else:
        sys.path.insert(0, str(ROOT))
        unittest.main(verbosity=1)
