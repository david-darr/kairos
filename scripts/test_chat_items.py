"""2.4.0, Chat §1: live chat packets name their items (services/chat_live.py _itemize). What these prove:

- with chat_item_ids off packets are exactly as before: no kind, itemId or parentId;
- with it on, a turn's own packets name the turn; text segments, steps and events name themselves under it, and a
  text segment's id moves on at each interim;
- ids are positions in the turn's lists, so they match what a reconnecting viewer reads in the snapshot;
- a packet for a turn that is not the session's current one, or with no session, is left alone;
- with chat_item_kinds on too, each item says what it is (text, progress, check, file, proposal, error) and points at
  its evidence by ids only, never a tool's output; off, no packet carries either field.
"""
import asyncio
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_data_support import TestDataDirectory
environment = TestDataDirectory("jarvis-chat-items-")
os.environ["JARVIS_DATA_DIR"] = environment.name

from services import chat_live  # noqa: E402
from feature_isolation import start_off  # noqa: E402

start_off("chat_item_ids", "chat_item_kinds", "chat_gap_fill", "chat_gap_fill_history")   # each test switches on what it is about


def new_run(items):
    return {"turnId": "t1", "text": "", "toolSteps": [], "toolEvents": [], "revision": 1, "status": "processing",
            "_items": items}


class Items(unittest.TestCase):
    def setUp(self):
        self.queue = asyncio.Queue(maxsize=256)
        chat_live._subscribers.add(self.queue)
        self.addCleanup(chat_live._subscribers.discard, self.queue)
        self.addCleanup(chat_live._runs.pop, "s1", None)
        patcher = patch.object(chat_live, "_mobile_packet", lambda packet: None)
        patcher.start()
        self.addCleanup(patcher.stop)

    def sent(self):
        out = []
        while not self.queue.empty():
            out.append(self.queue.get_nowait())
        return out

    def turn(self, run):
        chat_live._runs["s1"] = run
        b = chat_live._broadcast
        b({"type": "started", "sessionId": "s1", "run": chat_live._visible(run)})
        b({"type": "chunk", "sessionId": "s1", "turnId": "t1", "revision": 2, "chunk": "Looking"})
        run["toolSteps"].append({"phase": "started", "id": "a"})
        b({"type": "tool_step", "sessionId": "s1", "turnId": "t1", "revision": 3, "value": run["toolSteps"][-1]})
        b({"type": "interim", "sessionId": "s1", "turnId": "t1", "revision": 4})
        b({"type": "chunk", "sessionId": "s1", "turnId": "t1", "revision": 5, "chunk": "Answer"})
        run["toolEvents"].append({"x": 1})
        b({"type": "tool_event", "sessionId": "s1", "turnId": "t1", "revision": 6, "value": run["toolEvents"][-1]})
        b({"type": "update", "sessionId": "s1", "turnId": "t1", "revision": 7, "changes": {"status": "done"}})
        return self.sent()

    def test_off_packets_are_unchanged(self):
        self.assertFalse(chat_live._items_on())
        for packet in self.turn(new_run(chat_live._items_on())):
            self.assertFalse({"kind", "itemId", "parentId"} & set(packet), packet)

    def test_on_every_packet_names_its_item(self):
        got = [(p["type"], p.get("kind"), p.get("itemId"), p.get("parentId")) for p in self.turn(new_run(True))]
        self.assertEqual(got, [
            ("started", "turn", "t1", None),
            ("chunk", "text", "t1:text:0", "t1"),
            ("tool_step", "tool_step", "t1:step:0", "t1"),
            ("interim", "text_end", "t1:text:0", "t1"),
            ("chunk", "text", "t1:text:1", "t1"),
            ("tool_event", "tool_event", "t1:event:0", "t1"),
            ("update", "turn", "t1", None),
        ])

    def test_turn_id_and_revision_are_kept(self):
        packets = self.turn(new_run(True))
        self.assertEqual([p.get("revision") for p in packets[1:]], [2, 3, 4, 5, 6, 7])
        self.assertTrue(all(p.get("turnId") == "t1" for p in packets[1:]))

    def test_other_turns_and_no_session_are_left_alone(self):
        chat_live._runs["s1"] = new_run(True)
        chat_live._broadcast({"type": "chunk", "sessionId": "s1", "turnId": "old", "revision": 9, "chunk": "x"})
        chat_live._broadcast({"type": "heartbeat"})
        for packet in self.sent():
            self.assertNotIn("itemId", packet)

    def test_the_setting_turns_it_on(self):
        from core import settings
        settings.update_settings(host_features={"chat_item_ids": True})
        try:
            self.assertTrue(chat_live._items_on())
        finally:
            settings.update_settings(host_features={})


def kinds_run():
    run = new_run(True)
    run.update(_kinds=True, runId="r9")
    return run


class Kinds(Items):
    def kinded(self):
        run = kinds_run()
        chat_live._runs["s1"] = run
        b = chat_live._broadcast
        steps = [
            {"phase": "started", "id": "c1", "name": "Bash", "kind": "terminal", "summary": "npm test", "output": ""},
            {"phase": "started", "id": "c2", "name": "Edit", "kind": "edit", "summary": "hero.jsx", "output": ""},
            {"phase": "finished", "id": "c3", "name": "Bash", "kind": "terminal", "summary": "ls", "ok": False,
             "output": "secret output text"},
            {"phase": "started", "id": "c4", "name": "Read", "kind": "read", "summary": "a.py", "output": ""},
        ]
        b({"type": "chunk", "sessionId": "s1", "turnId": "t1", "revision": 2, "chunk": "Hi"})
        for step in steps:
            run["toolSteps"].append(step)
            b({"type": "tool_step", "sessionId": "s1", "turnId": "t1", "revision": 3, "value": step})
        b({"type": "update", "sessionId": "s1", "turnId": "t1", "revision": 8,
           "changes": {"permission": {"id": "req-1", "tool": "Bash"}}})
        b({"type": "update", "sessionId": "s1", "turnId": "t1", "revision": 9, "changes": {"status": "failed",
                                                                                          "error": "x"}})
        b({"type": "update", "sessionId": "s1", "turnId": "t1", "revision": 10, "changes": {"stopping": True}})
        return self.sent()

    def test_each_item_names_its_category(self):
        got = [p.get("category") for p in self.kinded()]
        self.assertEqual(got, ["text", "check", "file", "error", "progress", "proposal", "error", None])

    def test_evidence_is_ids_only(self):
        packets = self.kinded()
        self.assertNotIn("evidence", packets[0], "text has no evidence pointer")
        self.assertEqual(packets[1]["evidence"], {"runId": "r9", "callId": "c1"})
        self.assertEqual(packets[5]["evidence"], {"runId": "r9", "requestId": "req-1"})
        for packet in packets:
            self.assertNotIn("secret output", str(packet.get("evidence")), "never a tool's output")

    def test_off_no_category(self):
        run = new_run(True)
        chat_live._runs["s1"] = run
        run["toolSteps"].append({"phase": "started", "id": "a", "kind": "edit"})
        chat_live._broadcast({"type": "tool_step", "sessionId": "s1", "turnId": "t1", "revision": 2,
                              "value": run["toolSteps"][-1]})
        packet = self.sent()[0]
        self.assertEqual(packet["kind"], "tool_step")
        self.assertFalse({"category", "evidence"} & set(packet))

    def test_gap_fill_items_carry_the_same_category(self):
        self.kinded()
        listed = chat_live.items("s1", "t1")["items"]
        self.assertEqual([entry["category"] for entry in listed], ["check", "file", "error", "progress"])
        self.assertEqual(listed[0]["evidence"], {"runId": "r9", "callId": "c1"})

    def test_kinds_need_item_ids(self):
        from core import settings
        try:
            settings.update_settings(host_features={"chat_item_kinds": True})
            self.assertFalse(chat_live._kinds_on())
            settings.update_settings(host_features={"chat_item_kinds": True, "chat_item_ids": True})
            self.assertTrue(chat_live._kinds_on())
        finally:
            settings.update_settings(host_features={})


if __name__ == "__main__":
    unittest.main(verbosity=2)
