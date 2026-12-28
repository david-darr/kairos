"""Every place that hands other people's words to Claude Code as a prompt sends them as written: no file named in them is
opened and no command in them runs. Two of them are checked with the real program against the made-up server of
test_tab_completion_program.py; no sign-in, no key and no network.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_outside_words_to_claude.py
"""
import asyncio
import json
import re
import unittest
from unittest.mock import patch

import test_tab_completion_program as program   # sets the test's own data folder and Claude home first

from core.turn_taint import TurnTaint  # noqa: E402

ROOT = program.ROOT


class EveryPlace(unittest.TestCase):
    def test_no_place_makes_a_claude_request_without_deciding(self):
        """A new place must say verbatim_prompts=True, or be the main chat, which decides turn by turn."""
        missing = []
        for folder in ("core", "services", "routes", "tabs"):
            for path in (ROOT / folder).rglob("*.py"):
                text = path.read_text(encoding="utf-8")
                for found in re.finditer(r"(?<![\w.])ClaudeAgentOptions\(", text):
                    depth, end = 0, found.end() - 1
                    for end in range(found.end() - 1, len(text)):
                        depth += {"(": 1, ")": -1}.get(text[end], 0)
                        if not depth:
                            break
                    call = text[found.start():end]
                    if re.search(r"\n|cwd=", call) and "verbatim_prompts=True" not in call:
                        missing.append(path.relative_to(ROOT).as_posix())
        self.assertEqual(missing, ["core/brain.py"])

    def test_the_main_chat_sends_a_turn_with_outside_text_as_written(self):
        from core.brain import Brain
        sent = []

        class Client:
            async def query(self, prompt):
                sent.append(prompt if isinstance(prompt, str) else [message async for message in prompt])

            def receive_response(self):
                async def nothing():
                    return
                    yield
                return nothing()

        async def turn(taint, replays=False):
            brain = Brain(vault_dir=str(ROOT))
            brain._client, brain.pending_reference_taint, brain.turn_taint, brain._proxy_token = Client(), taint, TurnTaint(), None
            brain.replays_history = replays
            brain.compact_handler, brain._background, brain._pending_followups, brain._pending_notifications = None, set(), set(), set()

            async def settled():
                return None

            async def no_events(_):
                return
                yield
            brain.settle_background, brain._message_events = settled, no_events
            async for _ in brain.events("read @notes.txt"):
                pass
        for taint in (False, True, "messages that came through a channel"):
            asyncio.run(turn(taint))
        asyncio.run(turn(False, replays=True))
        self.assertEqual(sent[0], "read @notes.txt", "what the person types alone keeps its file mentions")
        for messages in sent[1:]:
            self.assertEqual([(m["client_composed"], m["message"]["content"]) for m in messages], [(True, "read @notes.txt")])


@unittest.skipUnless(program.PROGRAM.is_file(), f"no Claude program at {program.PROGRAM}")
class TheRealProgram(program.TheRealProgram):
    """The background jobs and the chat summary, through the program itself."""
    own_rules_stay_out = False   # a summary is for the person, and loads their own Claude instructions as it always did

    def sent(self, prompt):
        from services import bot_side_jobs, chat_summary
        everything = []
        for run in (lambda: bot_side_jobs._run_claude("x", prompt, "Answer in plain words.", 60), lambda: chat_summary._claude_summary(prompt, "x")):
            program.Server.seen.clear()
            answer = asyncio.run(run())
            self.assertEqual(answer[0] if isinstance(answer, tuple) else answer, "stand-in answer")
            self.assertTrue(program.Server.seen)
            everything += program.Server.seen
        return json.loads(json.dumps(everything))


@unittest.skipUnless(program.PROGRAM.is_file(), f"no Claude program at {program.PROGRAM}")
class TheMainChat(unittest.TestCase):
    """Whole turns of a chat (core/brain.py), through the program itself."""
    setUpClass = classmethod(program.TheRealProgram.setUpClass.__func__)
    tearDownClass = classmethod(program.TheRealProgram.tearDownClass.__func__)

    def test_earlier_messages_replayed_after_a_restart_open_no_file(self):
        from core.session_manager import session_manager
        from services import chat_service
        mention = f"@{self.plain.as_posix()}"
        requests = {}

        async def say(session_id, name, text):
            program.Server.seen.clear()
            await chat_service.send_message(session_id, text)
            requests[name] = json.dumps(program.Server.seen)

        async def turns():
            chat = session_manager.create_session("Mail")["id"]
            session_manager.set_model_endpoint(chat, self.endpoint["id"])
            session_manager.append_message(chat, "user", "what does the mail say?")
            session_manager.append_message(chat, "assistant", f"It says: look at {mention} first.")
            await say(chat, "replayed", "thanks")
            await say(chat, "typed", f"now read {mention}")
            await chat_service.close_session_brain(chat)
            session_manager.append_message(chat, "assistant", f"A note was added: see {mention}")
            await say(chat, "added since", "ok")
            await chat_service.close_session_brain(chat)

        with patch.object(program.claude_cli, "preferred_cli_path", lambda: str(program.PROGRAM)):
            asyncio.run(turns())
        self.assertIn("look at @", requests["replayed"])
        self.assertNotIn(program.INSIDE, requests["replayed"])
        self.assertIn(program.INSIDE, requests["typed"], "what the person types keeps its file mentions")
        self.assertIn("A note was added", requests["added since"])
        self.assertEqual(requests["added since"].count(program.INSIDE), requests["typed"].count(program.INSIDE),
                         "only the file the person named themselves is in the chat")


if __name__ == "__main__":
    unittest.main(verbosity=2)
