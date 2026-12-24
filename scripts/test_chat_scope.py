"""2.4.0 Chats §4 (host feature chat_scoped_edits): a change request names the part it may touch (core/chat_scope.py).

What these prove: a document paragraph's scope lets lines inside it change and refuses a change before or after it,
saving nothing; a code version's scope turns a change into the next version and leaves the shown one; a design layer's
scope lets that layer and what is inside it change and refuses any other layer; a video scope is Studio's own
(core/video_scope.py) resolved from the person's selection; the scope comes from the request's reference and is held
only for that chat's turn; off, no scope is read and nothing is checked.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_chat_scope.py
"""
import asyncio
import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory  # noqa: E402
_fixture = TestDataDirectory(prefix="jarvis-chat-scope-")
os.environ["JARVIS_DATA_DIR"] = str(Path(_fixture.name))

from core import chat_makes, chat_scope, design_html, settings, tool_registry  # noqa: E402
from core.auth import SINGLE_USER  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402

DOC = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n"
CODE = "print('v1')\n"
BOARD = ('<div data-kd="root"><h1 data-kd="title">Garden</h1><p data-kd="body">Hello <b data-kd="bold">there</b></p>'
         '<img data-kd="logo" src="data:image/png;base64,AAAA"></div>')


class Scope(unittest.TestCase):
    def setUp(self):
        settings.update_settings(host_features={"chat_scoped_edits": True, "makes_revisions": True})
        self.addCleanup(settings.update_settings, host_features={})
        self.sid = session_manager.create_session("scope", owner_user=SINGLE_USER)["id"]
        self.addCleanup(chat_scope.release, self.sid)
        self.doc, _ = chat_makes.create(self.sid, SINGLE_USER, "document", "Plan", DOC, by="Model")

    def ask(self, make, scope, version=1):
        ref = chat_makes.validate_change({"make_id": make["id"], "version": version, "scope": scope})
        return chat_makes.resolve_change(self.sid, ref)

    def test_a_paragraph_scope_allows_its_lines_and_refuses_the_rest(self):
        prompt = self.ask(self.doc, {"kind": "paragraph", "start": 5, "end": 5})
        self.assertIn("Only lines 5 to 5", prompt)
        result = chat_makes.update(self.doc["id"], self.sid, edits=[{"find": "Second paragraph.", "replace": "Second, clearer."}], by="Model")
        self.assertEqual(result["version"], 2)
        self.assertIn("Third paragraph.", chat_makes.content(self.doc["id"]), "everything else is as it was")
        with self.assertRaises(chat_scope.ScopeError) as caught:
            chat_makes.update(self.doc["id"], self.sid, edits=[{"find": "First paragraph.", "replace": "Changed"}], by="Model")
        self.assertIn("nothing was saved", str(caught.exception))
        with self.assertRaises(chat_scope.ScopeError):
            chat_makes.update(self.doc["id"], self.sid, edits=[{"find": "Third paragraph.", "replace": "Changed"}], by="Model")
        self.assertEqual(chat_makes.get(self.doc["id"])["latest"], 2, "a refused change saved nothing")

    def test_a_paragraph_may_grow_or_shrink_inside_its_lines(self):
        self.ask(self.doc, {"kind": "paragraph", "start": 5, "end": 5})
        chat_makes.update(self.doc["id"], self.sid, edits=[{"find": "Second paragraph.", "replace": "Second.\n\nAnd another."}], by="Model")
        self.assertIn("And another.", chat_makes.content(self.doc["id"]))
        self.assertTrue(chat_scope.outside({"kind": "paragraph", "start": 5, "end": 5}, DOC, DOC.replace("Third", "3rd")))

    def test_no_scope_changes_nothing_as_before(self):
        chat_makes.update(self.doc["id"], self.sid, edits=[{"find": "First paragraph.", "replace": "Anything"}], by="Model")
        self.assertEqual(chat_makes.get(self.doc["id"])["latest"], 2)

    def test_the_next_request_replaces_the_scope(self):
        self.ask(self.doc, {"kind": "paragraph", "start": 5, "end": 5})
        chat_scope.release(self.sid)
        chat_makes.update(self.doc["id"], self.sid, edits=[{"find": "First paragraph.", "replace": "Anything"}], by="Model")
        self.assertEqual(chat_makes.get(self.doc["id"])["latest"], 2)

    def test_a_client_scope_must_be_exact(self):
        for bad in ({"kind": "paragraph", "start": 0, "end": 1}, {"kind": "paragraph", "start": 3, "end": 1},
                    {"kind": "paragraph", "start": True, "end": 2}, {"kind": "layer", "layer": "x", "board": "a"},
                    {"kind": "everything"}, "all"):
            with self.assertRaises(ValueError, msg=bad):
                chat_makes.validate_change({"make_id": self.doc["id"], "version": 1, "scope": bad})

    def test_off_the_scope_is_not_read(self):
        settings.update_settings(host_features={})
        ref = chat_makes.validate_change({"make_id": self.doc["id"], "version": 1, "scope": {"kind": "paragraph", "start": 5, "end": 5}})
        self.assertNotIn("scope", ref)
        chat_makes.update(self.doc["id"], self.sid, edits=[{"find": "First paragraph.", "replace": "Anything"}], by="Model")

    def test_a_code_scope_makes_the_next_version_and_the_shown_one_stays(self):
        code, _ = chat_makes.create(self.sid, SINGLE_USER, "code", "Script", CODE, by="Model", language="python")
        prompt = self.ask(code, {"kind": "version", "base": 1})
        self.assertIn("Version 1 stays as it is", prompt)
        self.assertIn("version 2", prompt)
        result = chat_makes.update(code["id"], self.sid, text="print('v2')\n", by="Model")
        self.assertEqual(result["version"], 2)
        self.assertEqual(chat_makes.content(code["id"], 1), CODE, "v1 stays")
        # Built on v1 after the make moved on to v2: kept as a branch, v2 untouched (makes_revisions).
        branch = chat_makes.update(code["id"], self.sid, text="print('mine')\n", by="You", base=1)
        self.assertTrue(branch["conflict"])
        self.assertEqual(chat_makes.content(code["id"]), "print('v2')\n")

    def test_a_layer_scope_allows_the_layer_and_what_is_inside_it(self):
        scope = {"kind": "layer", "layer": "body", "board": "home"}
        inside = BOARD.replace("Hello ", "Hi ").replace(">there<", ">you<")
        self.assertEqual(chat_scope.outside(scope, BOARD, inside), [])
        title = BOARD.replace("Garden", "Orchard")
        problems = chat_scope.outside(scope, BOARD, title)
        self.assertEqual(len(problems), 1)
        self.assertIn("title", problems[0])
        with self.assertRaises(chat_scope.ScopeError):
            chat_scope.check(scope, BOARD, BOARD.replace('src="data:image/png;base64,AAAA"', 'src="data:image/png;base64,BBBB"'))
        self.assertTrue(chat_scope.outside({"kind": "layer", "layer": "nope", "board": "home"}, BOARD, BOARD))

    def test_design_edit_refuses_another_layer_before_saving(self):
        from core import design_store, design_tools
        data, _ = design_store.create("Scope", owner=SINGLE_USER, chat_key_=self.sid, by="Model",
                                      boards=[{"title": "Home", "format": "app", "size": "phone", "orientation": "portrait",
                                               "html": BOARD}])
        slug = next(iter(data["boards"]))
        self.assertIn('data-kd="title"', design_store.board_html(data["id"], slug))
        chat_scope.hold(self.sid, data["id"], {"kind": "layer", "layer": "title", "board": slug})
        ctx = tool_registry.ToolContext(session_id=self.sid, is_admin=True, turn_taint=TurnTaint(), surface=tool_registry.OPENAI)
        refused = asyncio.run(tool_registry.call("design_edit", {"design_id": data["id"], "board": slug,
            "ops": [{"op": "set_text", "id": "body", "text": "Nope"}], "see": False}, ctx, tool_registry.OPENAI))
        text = refused.text if isinstance(refused, tool_registry.ToolResult) else refused
        self.assertIn("nothing was saved", text)
        self.assertIn("Garden", design_store.board_html(data["id"], slug))
        self.assertNotIn("Nope", design_store.board_html(data["id"], slug))

    def test_a_video_scope_is_studios_own(self):
        project = {"bpm": 120, "beats": [{"id": f"b{i}", "seconds": 2.0} for i in range(1, 6)]}
        scope = chat_scope.video_scope(project, "shot", {"beats": ["b4", "b5"]})
        self.assertEqual((scope["beats"], scope["start"], scope["end"]), (["b4", "b5"], 6.0, 10.0))
        changes = [{"type": "beat", "id": "b2", "change": "changed", "words": "Shot 2 changed"}]
        self.assertEqual(chat_scope.video_outside(scope, changes), ["Shot 2 changed"])
        with self.assertRaises(ValueError):
            chat_scope.video_scope(project, "shot", {})


if __name__ == "__main__":
    unittest.main(verbosity=2)
