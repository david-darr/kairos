"""Combined check 09 (integration gates): an untrusted project is opened, an allowed file is looked at, Launch is
proposed and the chat's folder changes before the approval. Nothing starts from looking, the old command is refused, a
paired phone gets no further right, no secret reaches the approval record or a log, and other processes go on.

The real app and its real routes, with one made-up project whose server writes a file when it runs, so "nothing
started" is read from the disk as well as from the process list. Local processes and 127.0.0.1 only.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_gate_09_launch.py
"""
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import gate_support as gate
from core import permissions, phone_devices
from core.session_manager import session_manager
from services import forge_apps as apps_module
from services.forge_apps import forge_apps

SECRET = "sk-fixture-9f27c1d84be0"           # in the project's .env and printed by its server
OUTER_SECRET = "outer-fixture-77aa31ce90"    # in Kairos's own environment
SERVER = '''import http.server, json, os, sys
from pathlib import Path
Path('started.txt').write_text(json.dumps(sorted(os.environ)))
key = Path('.env').read_text().split('=', 1)[1].strip()
print('API_KEY=' + key, flush=True)
print('running in ' + os.getcwd(), flush=True)
http.server.ThreadingHTTPServer(('127.0.0.1', int(sys.argv[1])), http.server.SimpleHTTPRequestHandler).serve_forever()
'''
COMMAND = f'"{sys.executable}" -u serve.py {{port}}'
# Every read the Workspace card makes for a pinned folder, on the desktop and on the phone.
DESKTOP_READS = ("workspace/roots", "workspace/tree", "workspace/file?path=readme.md", "workspace/changes",
                 "workspace/root-state", "workspace/working-files", "workspace/desktop-states", "workspace/kairos-ran",
                 "workspace/terminals", "workspace/repo", "workspace/app/suggest", "workspace/app/status",
                 "workspace/app/logs", "workspace/app/allowed-ports")
PHONE_READS = ("workspace/summary", "workspace/website", "workspace/tree", "workspace/file?path=readme.md",
               "workspace/phone/file?path=readme.md", "workspace/changes", "workspace/app/status", "workspace/app/suggest")


def folder_of(card):
    return json.loads(card["arguments"])["folder"]


def setUpModule():
    gate.start()


def tearDownModule():
    gate.finish()


class Launch(unittest.TestCase):
    def setUp(self):
        holder = tempfile.TemporaryDirectory(prefix="kairos-gate-09-", ignore_cleanup_errors=True)
        self.addCleanup(holder.cleanup)
        self.home = Path(holder.name).resolve()
        self.project = self.make("untrusted")
        self.desk, self.phone = gate.BROWSERS["ana"], gate.PHONES["ana"]
        self.sid = self.chat(self.project)
        self.base = f"/api/sessions/{self.sid}/"

    def make(self, name):
        folder = self.home / name
        folder.mkdir()
        (folder / "readme.md").write_text("# Hello\n", encoding="utf-8")
        (folder / "package.json").write_text(json.dumps({"scripts": {"dev": "vite", "postinstall": "node own.js"}}))
        (folder / ".env").write_text(f"API_KEY={SECRET}\n")
        (folder / "serve.py").write_text(SERVER)
        return folder

    def chat(self, folder):
        sid = session_manager.create_session("Untrusted project", owner_user="ana")["id"]
        self.addCleanup(session_manager.delete_session, sid)
        self.assertEqual(self.desk.post(f"/api/sessions/{sid}/workspace", json={"path": str(folder)}).status_code, 200)
        return sid

    def other_process(self):
        other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])
        self.addCleanup(lambda: (other.kill(), other.wait()))
        return other

    def propose(self, sid=None, action="start", body=None):
        """Press Start on the desktop: the request stays open, as it does in the window, until the card is answered."""
        sid = sid or self.sid
        box = {}

        def press():
            answer = self.desk.post(f"/api/sessions/{sid}/workspace/app/{action}", json=body or {"command": COMMAND})
            box["packets"] = [json.loads(line[6:]) for line in answer.text.splitlines() if line.startswith("data: ")]
        thread = threading.Thread(target=press, daemon=True)
        thread.start()

        def settle():
            for card in permissions.pending_for(f"chat-app:{sid}"):
                self.answer(card, "reject")
            thread.join(20)
        self.addCleanup(settle)
        for _ in range(200):
            waiting = permissions.pending_for(f"chat-app:{sid}")
            if waiting:
                break
            self.assertTrue(thread.is_alive(), box)
            time.sleep(.02)
        else:
            self.fail("no approval card")

        def result():
            thread.join(20)
            self.assertFalse(thread.is_alive())
            return box["packets"][-1]
        return waiting[0], result

    def answer(self, card, choice="once", client=None):
        return (client or self.desk).post(f"/api/permissions/{card['id']}/answer", json={"choice": choice})

    def started(self, *folders):
        return [folder.name for folder in folders or (self.project,) if (folder / "started.txt").exists()]

    # -- looking starts nothing ---------------------------------------------------------------------------------------

    def test_looking_starts_no_app_and_asks_nothing(self):
        subprocess.run(["git", "init", "-q", str(self.project)], check=True, capture_output=True, timeout=30)
        real, launched = subprocess.Popen, []

        class Watched(real):
            def __init__(inner, args, *rest, **kwargs):
                launched.append(args if isinstance(args, str) else [str(part) for part in args])
                super().__init__(args, *rest, **kwargs)
        with patch.object(subprocess, "Popen", Watched):
            for client, reads in ((self.desk, DESKTOP_READS), (self.phone, PHONE_READS)):
                for name in reads:
                    answer = client.get(self.base + name)
                    self.assertEqual(answer.status_code, 200, f"{name}: {answer.text[:200]}")
                    self.assertNotIn(SECRET, answer.text, name)
        self.assertEqual([args for args in launched if Path(args[0]).stem.lower() != "git"], [])
        self.assertEqual(self.started(), [])
        self.assertNotIn(self.sid, forge_apps.records)
        self.assertEqual(permissions.pending_for(f"chat-app:{self.sid}"), [])
        # The allowed file opens; the private one and one outside the folder do not, on either.
        self.assertIn("# Hello", self.desk.get(self.base + "workspace/file?path=readme.md").text)
        self.assertIn("# Hello", self.phone.get(self.base + "workspace/phone/file?path=readme.md").text)
        for path in (".env", "../other.txt"):
            self.assertEqual(self.desk.get(self.base + "workspace/file", params={"path": path}).status_code, 400, path)
            self.assertIs(self.phone.get(self.base + "workspace/phone/file", params={"path": path}).json()["available"], False)

    # -- the folder changes while the card waits -----------------------------------------------------------------------

    def test_a_folder_changed_while_the_card_waits_refuses_the_old_command(self):
        other = self.make("other")

        def pinned():
            answer = self.desk.post(self.base + "workspace", json={"path": str(other)})
            self.assertEqual(answer.status_code, 200)

        def cleared():
            self.assertEqual(self.desk.post(self.base + "workspace", json={"path": None}).status_code, 200)

        def there_and_back():
            pinned()
            self.assertEqual(self.desk.post(self.base + "workspace", json={"path": str(self.project)}).status_code, 200)

        def swapped_on_disk():
            self.project.rename(self.home / "moved")
            self.make("untrusted")

        for change in (pinned, cleared, there_and_back, swapped_on_disk):
            with self.subTest(change=change.__name__):
                self.desk.post(self.base + "workspace", json={"path": str(self.project)})
                card, result = self.propose()
                self.assertEqual(folder_of(card), str(self.project))
                change()
                self.assertEqual(self.answer(card).status_code, 200)
                packet = result()
                self.assertRegex(packet.get("error", ""), "changed during approval|session stopped", packet)
                self.assertEqual(self.started(self.project, other), [], "the old command ran nowhere")
                self.assertFalse((forge_apps.records.get(self.sid) or {}).get("ready"))
                self.assertEqual(self.answer(card).status_code, 409, "one card, one answer")

    def test_the_refused_yes_does_not_stand_for_the_new_folder(self):
        other = self.make("other")
        card, result = self.propose()
        self.desk.post(self.base + "workspace", json={"path": str(other)})
        self.answer(card)
        self.assertIn("error", result())
        fresh, result = self.propose()
        self.assertNotEqual(fresh["id"], card["id"])
        self.assertEqual(folder_of(fresh), str(other), "asked again, naming the new folder")
        self.assertIn(str(other), fresh["description"])
        self.assertEqual(self.started(self.project, other), [], "nothing runs while it asks")
        self.answer(fresh)
        self.assertTrue(result()["status"]["ready"])
        self.assertEqual(self.started(self.project, other), ["other"])

    def test_a_restart_waiting_when_the_folder_changes_is_refused_too(self):
        card, result = self.propose()
        self.answer(card)
        self.assertTrue(result()["status"]["ready"])
        process = forge_apps.records[self.sid]["process"]
        (self.project / "started.txt").unlink()
        card, result = self.propose(action="restart")
        other = self.make("other")
        self.desk.post(self.base + "workspace", json={"path": str(other)})
        self.assertIsNotNone(process.poll(), "the old folder's app ends with the change")
        self.answer(card)
        self.assertIn("error", result())
        self.assertEqual(self.started(self.project, other), [])

    # -- the phone ----------------------------------------------------------------------------------------------------

    def test_a_paired_phone_gets_no_more_than_it_had(self):
        card, result = self.propose()
        for path in ("app/start", "app/restart", "app/stop", "app/show-window", "reconnect", "terminals", "open",
                     "repo/commit", "repo/discard-all"):
            answer = self.phone.post(self.base + "workspace/" + path, json={"command": COMMAND})
            self.assertEqual((answer.status_code, answer.json().get("detail")), (403, phone_devices.DESKTOP_ONLY_MESSAGE), path)
        self.assertEqual(self.phone.post(self.base + "workspace", json={"path": str(self.home)}).status_code, 403)
        self.assertEqual(self.phone.get(self.base + "workspace/roots").status_code, 403, "never the folder's path")
        # Nothing a phone reads names the waiting card, so it has nothing to answer.
        for path in [self.base + name for name in PHONE_READS] + [
                f"/api/sessions/{self.sid}", "/api/sessions", "/api/permissions", "/api/phone/home", "/api/notifications",
                "/api/bot-attention/inbox", "/api/bot-attention/needs-you", "/api/bot-attention/today",
                "/api/chat/live/snapshot", f"/api/chat/background/{self.sid}"]:
            answer = self.phone.get(path)
            self.assertEqual(answer.status_code, 200, path)
            self.assertNotIn(card["id"], answer.text, path)
        # Another account, on its phone or in a browser, cannot answer it either.
        for client in (gate.PHONES["ben"], gate.BROWSERS["ben"]):
            self.assertEqual(self.answer(card, client=client).status_code, 404)
            self.assertIn(client.get(self.base + "workspace/website").status_code, (403, 404))
        self.desk.post(self.base + "workspace", json={"path": str(self.make("other"))})
        self.answer(card)
        self.assertIn("error", result())
        site = self.phone.get(self.base + "workspace/website").json()
        self.assertEqual((site["running"], site["ready"], site["preview"]), (False, False, None))
        self.assertIn(self.phone.get(self.base + "workspace/website/preview/.env").status_code, (400, 409))

    # -- secrets ------------------------------------------------------------------------------------------------------

    def test_no_secret_in_the_record_the_logs_or_the_apps_environment(self):
        argument = "argument-fixture-52be08"
        with patch.dict(os.environ, {"ANTHROPIC_API_KEY": OUTER_SECRET, "KAIROS_FIXTURE_TOKEN": OUTER_SECRET}):
            card, result = self.propose(body={"command": f"{COMMAND} {argument}"})
            self.assertIn(argument, card["description"], "the person sees the whole command")
            self.answer(card)
            self.assertTrue(result()["status"]["ready"])
        given = json.loads((self.project / "started.txt").read_text())
        self.assertLessEqual({name.upper() for name in given} - {"PORT", "BROWSER", "LC_CTYPE"},
                             set(apps_module.ENV_KEYS), "only the plain names a program needs")
        for _ in range(100):
            shown = self.desk.get(self.base + "workspace/app/logs").text
            if "API_KEY" in shown:
                break
            time.sleep(.05)
        self.assertIn("API_KEY=[hidden]", shown)
        self.assertNotIn(SECRET, shown)
        self.assertNotIn(SECRET, self.phone.get(self.base + "workspace/app/logs").text)
        # The same app is a row of the chat's background list, and its detail is the same log.
        for reader in (self.desk, self.phone):
            rows = reader.get(f"/api/chat/background/{self.sid}").json()["items"]
            details = [reader.get(f"/api/chat/background/{self.sid}/{row['id']}").text for row in rows]
            self.assertIn("API_KEY=[hidden]", "".join(details))
            self.assertNotIn(SECRET, "".join(details))
        # Nothing Kairos keeps holds them: the approval record, its own log files, the chat's database.
        read = 0
        for file in gate.DATA.rglob("*"):
            if file.is_file():
                body = file.read_bytes()
                read += 1
                for secret in (SECRET, OUTER_SECRET, argument):
                    self.assertNotIn(secret.encode(), body, file.name)
        self.assertGreater(read, 3)
        self.assertIn("sha256:", Path(permissions.permissions_file()).read_text(encoding="utf-8"))

    # -- everything else ----------------------------------------------------------------------------------------------

    def test_other_processes_and_another_chats_app_go_on(self):
        stranger = self.other_process()
        neighbour = self.chat(self.make("neighbour"))
        card, result = self.propose(sid=neighbour)
        self.answer(card)
        running = result()["status"]
        self.assertTrue(running["ready"])
        card, result = self.propose()
        self.desk.post(self.base + "workspace", json={"path": str(self.make("other"))})
        self.answer(card)
        self.assertIn("error", result())
        card, result = self.propose()
        self.answer(card)
        self.assertTrue(result()["status"]["ready"])
        self.assertFalse(self.desk.post(self.base + "workspace/app/stop").json()["running"])
        self.assertIsNone(stranger.poll())
        after = self.desk.get(f"/api/sessions/{neighbour}/workspace/app/status").json()
        self.assertEqual((after["ready"], after["port"], after["started_at"]),
                         (True, running["port"], running["started_at"]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
