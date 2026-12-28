"""Kairos's backend ended by force in the middle of a bot's step, as a quit, an update or the Task Manager does on Windows, and
started again: what may have posted is not started again and the person hears of it once, what only read goes on by itself.

A real backend process with made-up bots, model and tools (scripts/kill_in_a_step_backend.py) on a throwaway data folder and a free
port; only the process this test started is ended. Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_kill_in_a_step.py
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
KINDS = os.environ.get("KILL_KINDS", "routine,resumed,card,batch,question,review").split(",")
SECONDS = 120


class KillInAStep(unittest.TestCase):
    def setUp(self):
        self.data = Path(tempfile.mkdtemp(prefix="kairos-kill-step-"))
        (self.data / "vault").mkdir()
        self.process, self.log = None, open(self.data / "backend.log", "a", encoding="utf-8")

    def tearDown(self):
        self.end()
        self.log.close()
        shutil.rmtree(self.data, ignore_errors=True)

    def start(self, hold):
        with socket.socket() as free:
            free.bind(("127.0.0.1", 0))
            self.port = free.getsockname()[1]
        (self.data / "state.json").unlink(missing_ok=True)
        env = {**os.environ, "JARVIS_DATA_DIR": str(self.data), "JARVIS_VAULT_DIR": str(self.data / "vault"), "APP_PORT": str(self.port),
               "JARVIS_INSTANCE": "killstep", "JARVIS_UI_SECRET": os.urandom(8).hex(), "KILL_HOLD": "1" if hold else "0", "KILL_KINDS": ",".join(KINDS)}
        self.process = subprocess.Popen([sys.executable, "-B", "-X", "utf8", "scripts/kill_in_a_step_backend.py"], cwd=ROOT, env=env,
                                        stdout=self.log, stderr=subprocess.STDOUT)

    def end(self):
        """TerminateProcess on Windows: no clean-up of its own runs."""
        if self.process is None:
            return
        self.process.kill()
        self.process.wait(20)
        for _ in range(100):    # a virtual environment's python is a launcher: until the port is free, the backend behind it lives
            with socket.socket() as probe:
                if probe.connect_ex(("127.0.0.1", self.port)):
                    break
            time.sleep(0.1)
        else:
            self.fail("the backend is still there")
        self.process = None

    def acts(self):
        try:
            return Counter((self.data / "acts.txt").read_text(encoding="utf-8").split("\n")[:-1])
        except FileNotFoundError:
            return Counter()

    def state(self):
        for _ in range(50):
            try:
                return json.loads((self.data / "state.json").read_text(encoding="utf-8"))
            except (FileNotFoundError, PermissionError):
                time.sleep(0.1)
        self.fail("the backend wrote no state")

    def until(self, done, what):
        end = time.time() + SECONDS
        while not done():
            if self.process.poll() is not None or time.time() > end:
                self.log.flush()
                self.fail(f"{what}: {dict(self.acts())}\n{json.dumps(self.state()['cards'], indent=1)}\n" + (self.data / "backend.log").read_text(encoding="utf-8", errors="replace")[-4000:])
            time.sleep(0.05)

    def heard(self, state, kind):
        """What tells the person, by itself, that this one had already posted: their Inbox, an incident, or a blocked card. The
        activity feed is no notice."""
        bot = f"{kind} posts boss"
        return [text for text in [*(f"{i['title']}\n{i['body']}" for i in state["inbox"] if i["bot"] == bot),
                                  *(i["detail"] for i in state["incidents"] if i["bot"] == bot),
                                  *(c["blocker"] for c in state["cards"] if c["bot"] == bot)] if "create post" in text]

    def test_what_may_have_posted_stays_stopped_and_what_only_read_goes_on(self):
        self.start(hold=True)
        self.until(lambda: len(self.acts()) == 2 * len(KINDS), "not every turn reached its step")
        self.end()      # at once: some of the steps are a few milliseconds old
        self.assertEqual(set(self.acts().values()), {1})
        self.start(hold=False)
        self.until(lambda: all(self.acts()[f"{kind} reads"] == 2 for kind in KINDS), "what only read did not go on")
        time.sleep(8)       # several passes of every loop
        acts, state = self.acts(), self.state()
        self.assertGreater(state["at"], time.time() - 5, "the backend still runs")
        for kind in KINDS:
            with self.subTest(kind):
                self.assertEqual((acts[f"{kind} posts"], acts[f"{kind} reads"]), (1, 2), "posted once; read again")
                told = self.heard(state, kind)
                self.assertEqual(len(told), 1, told)


if __name__ == "__main__":
    unittest.main()
