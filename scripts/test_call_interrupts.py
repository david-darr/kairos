"""A late interrupt must leave the next work report alone."""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
os.environ['JARVIS_DATA_DIR'] = tempfile.mkdtemp(prefix='kairos-interrupts-')
import scripts.no_real_models  # noqa: E402,F401
from services import agent_calls as calls  # noqa: E402


class Work(unittest.IsolatedAsyncioTestCase):
    @patch.object(calls, '_save')
    async def test_reconnect(self, save):
        call = dict(id='link', ended=False, generation=1, revision=0, jobs=[], parent_id='p',
                    messages=[dict(role='assistant', content='All done.')])
        with patch.object(calls.chat_live, 'require_session'), patch.object(calls, 'view'), \
                patch.object(calls, 'voice_state'):
            calls.connection(call, 'lost')
            calls.connection(call, 'back')
            calls.reconnect(call, 'owner')
        self.assertFalse(calls.interrupt(call, heard=[], generation=1))
        self.assertEqual(call['messages'][-1]['content'], 'All done.')

    async def test_second_interrupt_while_draining(self):
        from claude_agent_sdk.types import StreamEvent
        gate = asyncio.Event()
        queries = []

        class Client:
            async def interrupt(self): pass
            async def disconnect(self): pass
            async def query(self, prompt): queries.append(prompt)

            async def receive_response(self):
                for text in ('first', 'tail') if not gate.is_set() else ('third',):
                    if text == 'tail': await gate.wait()
                    yield StreamEvent(uuid='u', session_id='s', event={'type': 'content_block_delta',
                                      'delta': {'type': 'text_delta', 'text': text}})

        talk = calls.cli_dialogue.ClaudeConversation({'id': 'c', 'kind': 'claude_cli'}, None)
        talk._client = Client()
        self.addAsyncCleanup(talk.close)
        def ask(text): return talk.stream([{'role': 'user', 'content': text}])
        first = ask('one')
        self.assertEqual(await anext(first), 'first')
        await first.aclose()
        second = asyncio.create_task(anext(ask('two')))
        await asyncio.sleep(0)
        second.cancel()
        with self.assertRaises(asyncio.CancelledError): await second
        self.assertEqual(len(queries), 1)
        gate.set()
        self.assertEqual([text async for text in ask('three')], ['third'])

    @patch.object(calls, '_save')
    async def test_late_interrupt(self, save):
        call = dict(id='c', ended=False, generation=1, revision=0, requests={},
                    messages=[dict(role='assistant', content='One. Two.')])
        events = [e async for e in calls.announce(call, 'The file is ready.', 'work:a')]
        self.assertEqual(events[0]['delta'], 'The file is ready.')
        calls.interrupt(call, spoken=True, heard=['One.'], generation=1)
        self.assertEqual(call['messages'][-1]['content'], 'The file is ready.')


if __name__ == '__main__':
    unittest.main()
