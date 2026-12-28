"""2.4.0, Chat §2: what happens to each file a turn writes, and the chat's Follow preference
(services/chat_file_status.py, host features chat_file_status, on by default, and workspace_follow, off).

- the tracker says writing, saved, unchanged, not_saved, checking, passed, failed or interrupted only from events
  it was given, and names the row to reveal only on a confirmed write;
- a live turn sends file_status packets outside its revisions, to the chat's owner only, and none while the feature
  is off; a viewer that reconnects reads the same rows from GET .../workspace/file-status;
- Follow is off until the person turns it on, is kept on the chat, and is the owner's alone.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_chat_file_status.py
"""
import asyncio
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_data_support import TestDataDirectory  # noqa: E402
environment = TestDataDirectory("jarvis-chat-file-status-")
os.environ["JARVIS_DATA_DIR"] = environment.name

import httpx  # noqa: E402

from app import app  # noqa: E402
from core import host_features, session_manager_store as store  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import chat_file_status as fs, chat_live, chat_service  # noqa: E402


def step(phase, call, kind="edit", summary="", ok=None, name=None):
    return {"phase": phase, "id": call, "kind": kind, "summary": summary, "ok": ok,
            "name": name or {"edit": "write_file", "terminal": "run_shell"}.get(kind, kind)}


def statuses(change):
    return [(row["name"], row["status"]) for row in change["files"]]


class TrackerTests(unittest.TestCase):
    def test_off_and_advertised(self):
        for name in ("chat_file_status", "workspace_follow"):
            self.assertIn(name, host_features.advertised())
        self.enterContext(patch.dict(host_features.FEATURES, {"chat_file_status": False}))
        self.assertIsNone(chat_live._file_tracker())

    def test_a_write_goes_writing_saved_checking_passed(self):
        t = fs.Tracker()
        a = t.step(step("started", "c1", summary="C:\\proj\\src\\app.py"))
        self.assertEqual((statuses(a), a["reveal"]), ([("app.py", "writing")], None))
        b = t.saved([{"root": "folder", "path": "src/app.py", "revision": "abc"}])
        self.assertEqual(statuses(b), [("app.py", "saved")])
        self.assertEqual(b["closed"], ["call:c1"], "the writing row is replaced by the file's own row")
        self.assertEqual(b["reveal"], {"root": "folder", "path": "src/app.py"})
        self.assertEqual((b["files"][0]["key"], b["files"][0]["call"], b["files"][0]["revision"]),
                         ("folder:src/app.py", "c1", "abc"))
        self.assertIsNone(t.step(step("finished", "c1", ok=True)), "nothing new once the workspace confirmed it")
        c = t.step(step("started", "k1", "terminal", "pytest -q tests/"))
        self.assertEqual((statuses(c), c["files"][0]["check"], c["reveal"]), ([("app.py", "checking")], "k1", None))
        d = t.step(step("finished", "k1", "terminal", "pytest -q tests/", ok=True))
        self.assertEqual(statuses(d), [("app.py", "passed")])
        self.assertEqual([x["seq"] for x in (a, b, c, d)], [1, 2, 3, 4])
        self.assertEqual(t.snapshot()["files"][0]["status"], "passed")

    def test_a_failed_check_and_a_new_save_after_it(self):
        t = fs.Tracker()
        t.saved([{"root": "folder", "path": "a.py"}, {"root": "folder", "path": "b.py"}])
        t.step(step("started", "k1", "terminal", "npm run test"))
        failed = t.step(step("finished", "k1", "terminal", "npm run test", ok=False))
        self.assertEqual(statuses(failed), [("a.py", "failed"), ("b.py", "failed")])
        again = t.saved([{"root": "folder", "path": "a.py"}])
        self.assertEqual((statuses(again), again["files"][0]["check"]), ([("a.py", "saved")], None))
        t.step(step("started", "k2", "terminal", "npm run test"))
        ok = t.step(step("finished", "k2", "terminal", "npm run test", ok=True))
        self.assertEqual(statuses(ok), [("a.py", "passed")], "b.py keeps the result of the check that saw it")
        self.assertEqual({r["name"]: r["status"] for r in t.snapshot()["files"]}, {"a.py": "passed", "b.py": "failed"})

    def test_a_file_saved_again_during_a_check_is_not_given_its_result(self):
        t = fs.Tracker()
        t.saved([{"root": "folder", "path": "a.py"}])
        t.step(step("started", "k1", "terminal", "pytest"))
        t.saved([{"root": "folder", "path": "a.py"}])
        self.assertIsNone(t.step(step("finished", "k1", "terminal", "pytest", ok=True)))
        self.assertEqual(t.snapshot()["files"][0]["status"], "saved")

    def test_only_a_check_command_is_a_check(self):
        for command, expected in (("pytest -q", True), ("python -m unittest", True), ("npm test", True),
                                  ("cargo clippy", True), ("npx tsc --noEmit", True), ("node --check a.js", True),
                                  (".venv\\Scripts\\python.exe -B scripts\\test_chat.py", True),
                                  ("ls -la", False), ("git status", False), ("cat test.txt", False),
                                  ("echo latest", False), ("", False)):
            with self.subTest(command):
                self.assertEqual(fs.is_check(step("started", "k", "terminal", command)), expected)
        self.assertFalse(fs.is_check(step("started", "k", "read", "pytest")), "a read that names a test is not a check")
        t = fs.Tracker()
        t.saved([{"root": "folder", "path": "a.py"}])
        self.assertIsNone(t.step(step("started", "k1", "terminal", "git status")))
        self.assertIsNone(t.step(step("finished", "k1", "terminal", "git status", ok=False)))
        self.assertIsNone(fs.Tracker().step(step("started", "k1", "terminal", "pytest")), "nothing saved, nothing to check")

    def test_a_failed_write_an_unchanged_write_and_a_stopped_turn(self):
        t = fs.Tracker()
        t.step(step("started", "c1", summary="/p/a.py"))
        self.assertEqual(statuses(t.step(step("finished", "c1", ok=False))), [("a.py", "not_saved")])
        t.step(step("started", "c2", summary="/p/b.py"))
        self.assertEqual(statuses(t.step(step("finished", "c2", ok=True))), [("b.py", "unchanged")])
        t.step(step("started", "c3", summary="/p/c.py"))
        t.saved([{"root": "folder", "path": "d.py"}])
        t.step(step("started", "k1", "terminal", "pytest"))
        ended = t.end()
        self.assertEqual(sorted(statuses(ended)), [("c.py", "interrupted"), ("d.py", "saved")])
        self.assertIsNone(t.end(), "nothing changes twice")
        self.assertIsNone(fs.Tracker().end())

    def test_a_mention_or_a_read_reveals_nothing(self):
        t = fs.Tracker()
        self.assertIsNone(t.step(step("started", "r1", "read", "/p/a.py")))
        self.assertIsNone(t.step(step("finished", "r1", "read", "/p/a.py", ok=True)))
        self.assertEqual(t.snapshot()["files"], [])
        self.assertIsNone(t.step(step("started", "c1", summary="/p/a.py"))["reveal"], "writing is not yet a write")

    def test_two_writes_in_flight_and_a_patch_with_no_single_target(self):
        t = fs.Tracker()
        t.step(step("started", "c1", summary="/p/one.py"))
        t.step(step("started", "c2", summary="/p/two.py"))
        done = t.saved([{"root": "folder", "path": "two.py"}])
        self.assertEqual(done["closed"], ["call:c2"])
        self.assertEqual({r["name"]: r["status"] for r in t.snapshot()["files"]}, {"one.py": "writing", "two.py": "saved"})
        p = fs.Tracker()
        self.assertEqual(statuses(p.step(step("started", "c9", summary='{"changes": [\n1]}'))), [("", "writing")])
        both = p.saved([{"root": "folder", "path": "x.py"}, {"root": "folder", "path": "y.py"}])
        self.assertEqual((both["closed"], statuses(both)), (["call:c9"], [("x.py", "saved"), ("y.py", "saved")]))

    def test_rows_are_bounded(self):
        t = fs.Tracker()
        for i in range(fs.MAX_ROWS + 50):
            t.step(step("started", f"c{i}", summary=f"/p/{i}.py"))
        self.assertEqual(len(t.snapshot()["files"]), fs.MAX_ROWS)


class LiveTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.session = session_manager.create_session("Files", owner_user="amy")
        self.sid = self.session["id"]
        self.addCleanup(store.delete_all_sessions)
        self.queue = asyncio.Queue(maxsize=256)
        chat_live._subscribers.add(self.queue)
        self.addCleanup(chat_live._subscribers.discard, self.queue)
        self.addCleanup(chat_live._runs.pop, self.sid, None)
        for target, name, value in ((chat_live, "_mobile_packet", lambda packet: None),
                                    (chat_service, "release_session", lambda sid: None),
                                    (chat_service, "prepare_native_compaction", lambda sid: None)):
            item = patch.object(target, name, value)
            item.start()
            self.addCleanup(item.stop)

    def run_dict(self, tracked):
        return {"turnId": "t1", "prompt": "go", "text": "", "toolSteps": [], "toolEvents": [], "revision": 1,
                "status": "processing", "permission": None, "runId": None, "_items": False,
                "_files": fs.Tracker() if tracked else None}

    async def play(self, tracked, items, note=None):
        run = chat_live._runs[self.sid] = self.run_dict(tracked)

        async def stream(*args, **kwargs):
            for item in items:
                yield item

        def note_write(session_id, turn_id, targets, **kwargs):
            return {"type": "workspace_changed", "sessionId": session_id, "turnId": turn_id, "outside": [],
                    "paths": [{"root": "folder", "path": Path(t).name} for t in targets]}
        with patch.object(chat_service, "stream_message", stream), \
                patch("services.chat_workspace.note_write", note or note_write):
            await chat_live._run_stream(self.sid, run, [], False, "", [])
        out = []
        while not self.queue.empty():
            out.append(self.queue.get_nowait())
        return run, out

    ITEMS = [
        {"tool_step": step("started", "c1", summary="/p/app.py")},
        {"workspace_write": ("cp1", ["/p/app.py"])},
        {"tool_step": step("finished", "c1", summary="/p/app.py", ok=True)},
        {"tool_step": step("started", "k1", "terminal", "pytest -q")},
        {"tool_step": step("finished", "k1", "terminal", "pytest -q", ok=False)},
        "Done.",
    ]

    async def test_off_no_packet_and_the_turn_is_as_before(self):
        run, off = await self.play(False, [dict(i) if isinstance(i, dict) else i for i in self.ITEMS])
        self.assertNotIn("file_status", [p["type"] for p in off])
        self.assertEqual(chat_live.file_status(self.sid)["files"], [])
        run2, on = await self.play(True, [dict(i) if isinstance(i, dict) else i for i in self.ITEMS])
        strip = lambda packets: [{k: v for k, v in p.items() if k != "value"} | {"n": 1}
                                 for p in packets if p["type"] != "file_status"]
        self.assertEqual(strip(on), strip(off), "every other packet, and its revision, is unchanged")
        self.assertEqual(run["revision"], run2["revision"])
        self.assertNotIn("fileStatus", chat_live._visible(run2))
        self.assertFalse([k for k in chat_live._visible(run2) if "file" in k.lower()], "nothing joins the snapshot")

    async def test_on_the_turn_sends_each_change_once_in_order(self):
        run, packets = await self.play(True, [dict(i) if isinstance(i, dict) else i for i in self.ITEMS])
        got = [p for p in packets if p["type"] == "file_status"]
        self.assertEqual([[(f["name"], f["status"]) for f in p["files"]] for p in got],
                         [[("app.py", "writing")], [("app.py", "saved")], [("app.py", "checking")], [("app.py", "failed")]])
        self.assertEqual([p["seq"] for p in got], [1, 2, 3, 4])
        self.assertEqual([p["reveal"] for p in got], [None, {"root": "folder", "path": "app.py"}, None, None])
        self.assertTrue(all(p["turnId"] == "t1" and "revision" not in p for p in got))
        order = [p["type"] for p in packets]
        self.assertLess(order.index("workspace_changed"), order.index("file_status", order.index("workspace_changed")))
        read = chat_live.file_status(self.sid)
        self.assertEqual((read["turnId"], read["running"], read["seq"], [f["status"] for f in read["files"]]),
                         ("t1", False, 4, ["failed"]))

    async def test_a_write_the_workspace_did_not_confirm_is_never_called_saved(self):
        run, packets = await self.play(True, [dict(i) for i in self.ITEMS[:3]], note=lambda *a, **k: None)
        got = [[(f["name"], f["status"]) for f in p["files"]] for p in packets if p["type"] == "file_status"]
        self.assertEqual(got, [[("app.py", "writing")], [("app.py", "unchanged")]])
        self.assertTrue(all(p["reveal"] is None for p in packets if p["type"] == "file_status"))

    async def test_a_tracker_that_breaks_never_stops_the_turn(self):
        with patch.object(fs.Tracker, "step", side_effect=RuntimeError("boom")), self.assertLogs(chat_live.logger):
            run, packets = await self.play(True, [dict(i) if isinstance(i, dict) else i for i in self.ITEMS])
        self.assertEqual((run["status"], run["text"]), ("done", "Done."))

    async def test_packets_reach_only_the_owner(self):
        packet = {"type": "file_status", "sessionId": self.sid, "turnId": "t1", "seq": 1, "files": [], "closed": []}
        self.assertEqual(chat_live.visible_packet(packet, "amy"), packet)
        self.assertIsNone(chat_live.visible_packet(packet, "bea"))
        with patch("core.auth.auth_manager.is_admin", return_value=True):
            self.assertIsNone(chat_live.visible_packet(packet, "bea"), "an admin is not the owner")
        pinned = session_manager.create_session("Pinned", owner_user="amy")
        pinned["workspace_dir"] = "C:/somewhere"
        store.save_session(pinned)
        with patch("core.accounts.has_machine_access", return_value=False):
            self.assertIsNone(chat_live.visible_packet({**packet, "sessionId": pinned["id"]}, "amy"))


class RouteTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.sid = session_manager.create_session("Follow", owner_user="amy")["id"]
        self.addCleanup(store.delete_all_sessions)
        self.addCleanup(chat_live._runs.pop, self.sid, None)
        app.dependency_overrides[require_user] = lambda: "amy"
        self.addCleanup(app.dependency_overrides.clear)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)
        self.url = f"/api/sessions/{self.sid}/workspace"

    def features(self, **on):
        return patch.object(host_features, "enabled", side_effect=lambda name: on.get(name, False))

    async def test_follow_is_off_until_turned_on_and_kept_on_the_chat(self):
        self.assertEqual((await self.client.get(self.url + "/follow")).status_code, 404, "off by default")
        self.assertEqual((await self.client.put(self.url + "/follow", json={"follow": True})).status_code, 404)
        with self.features(workspace_follow=True):
            self.assertEqual((await self.client.get(self.url + "/follow")).json(), {"follow": False})
            before = session_manager.get_session(self.sid)["updated_at"]
            self.assertEqual((await self.client.put(self.url + "/follow", json={"follow": True})).json(), {"follow": True})
            self.assertEqual((await self.client.get(self.url + "/follow")).json(), {"follow": True})
            self.assertEqual(session_manager.get_session(self.sid)["updated_at"], before, "not an edit of the chat")
            self.assertEqual((await self.client.put(self.url + "/follow", json={"follow": "sometimes"})).status_code, 422)
            self.assertEqual((await self.client.put(self.url + "/follow", json={})).status_code, 422)
            await self.client.put(self.url + "/follow", json={"follow": False})
            self.assertEqual((await self.client.get(self.url + "/follow")).json(), {"follow": False})
            app.dependency_overrides[require_user] = lambda: "bea"
            self.assertEqual((await self.client.get(self.url + "/follow")).status_code, 404)
            self.assertEqual((await self.client.put(self.url + "/follow", json={"follow": True})).status_code, 404)
        self.assertFalse(session_manager.get_session(self.sid).get("workspace_follow"))

    async def test_file_status_read_for_a_viewer_that_reconnects(self):
        with self.features():
            self.assertEqual((await self.client.get(self.url + "/file-status")).status_code, 404, "off")
        with self.features(chat_file_status=True):
            idle = (await self.client.get(self.url + "/file-status")).json()
            self.assertEqual(idle, {"turnId": None, "running": False, "seq": 0, "files": []})
            tracker = fs.Tracker()
            tracker.saved([{"root": "folder", "path": "a.py"}])
            chat_live._runs[self.sid] = {"turnId": "t1", "status": "processing", "_files": tracker}
            live = (await self.client.get(self.url + "/file-status")).json()
            self.assertEqual((live["turnId"], live["running"], live["seq"]), ("t1", True, 1))
            self.assertEqual([(f["path"], f["status"]) for f in live["files"]], [("a.py", "saved")])
            session = session_manager.get_session(self.sid)
            session["workspace_dir"] = "C:/somewhere"
            store.save_session(session)
            with patch("core.accounts.has_machine_access", return_value=False):
                self.assertEqual((await self.client.get(self.url + "/file-status")).status_code, 404)
            app.dependency_overrides[require_user] = lambda: "bea"
            self.assertEqual((await self.client.get(self.url + "/file-status")).status_code, 404)


if __name__ == "__main__":
    unittest.main(verbosity=2)
