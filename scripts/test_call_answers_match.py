"""In a call every answer belongs to its own question, whatever model talks: after talking over a reply, after Stop, and
after hanging up in the middle of one. Made-up models only: nothing is started or called."""
import asyncio
import json
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

os.environ['JARVIS_DATA_DIR'] = tempfile.mkdtemp(prefix='kairos-answers-')
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import scripts.no_real_models  # noqa: E402,F401
import httpx  # noqa: E402
from claude_agent_sdk import ResultMessage  # noqa: E402
from claude_agent_sdk.types import StreamEvent  # noqa: E402
from core import antigravity_cli, cli_dialogue, codex_cli, host_features, model_endpoints  # noqa: E402
from core.voice_dialogue import Conversation  # noqa: E402
from services import agent_calls as calls  # noqa: E402

STEP = 0.02


def asked(text):
    return re.findall(r'Question ([A-Z])', text)[-1]


def pieces(name):
    return [f'Answer {name} number {n}. ' for n in (1, 2, 3)]


class ClaudeProgram:
    """One process for the whole call, writing into one pipe."""
    def __init__(self, options): self.pipe = asyncio.Queue(); self.writing = None
    async def connect(self): pass
    async def disconnect(self): pass
    async def interrupt(self): self.writing.cancel()

    async def query(self, text):
        async def write():
            try:
                for piece in pieces(asked(text)):
                    self.pipe.put_nowait(StreamEvent(uuid='u', session_id='s', event={
                        'type': 'content_block_delta', 'delta': {'type': 'text_delta', 'text': piece}}))
                    await asyncio.sleep(STEP)
            finally:
                self.pipe.put_nowait(ResultMessage(subtype='success', duration_ms=1, duration_api_ms=1, is_error=False, num_turns=1, session_id='s'))
        self.writing = asyncio.ensure_future(write())

    async def receive_response(self):
        while True:
            message = await self.pipe.get()
            yield message
            if isinstance(message, ResultMessage): return


class Program:
    """Codex or Antigravity: one process for each turn."""
    started = []

    def __init__(self, kind):
        self.kind, self.returncode, self.lines, self.written = kind, None, None, b''
        self.stdin = self.stdout = self
        Program.started.append(self)

    def write(self, data): self.written += data
    async def drain(self): pass
    def close(self): pass
    def kill(self): self.returncode = -9

    async def readline(self):
        if self.lines is None:
            name = asked(self.written.decode())
            if self.kind == 'codex_cli':
                self.lines = [{'type': 'item.completed', 'item': {'type': 'agent_message', 'text': piece}} for piece in pieces(name)]
            else:
                self.lines = [{'event': 'step_update', 'step_update': {'step_type': 'agent_response', 'text_delta': piece}} for piece in pieces(name)]
                self.lines.append({'event': 'result', 'result': {'status': 'SUCCESS'}})
        await asyncio.sleep(STEP)
        return json.dumps(self.lines.pop(0)).encode() + b'\n' if self.lines else b''

    async def wait(self):
        self.returncode = 0 if self.returncode is None else self.returncode
        return self.returncode


def service(kind):
    """An API or local model: one request for each turn."""
    def line(piece):
        if kind == 'ollama': return json.dumps({'message': {'content': piece}}) + '\n'
        if kind == 'openai': return 'data: ' + json.dumps({'type': 'response.output_text.delta', 'delta': piece}) + '\n\n'
        if kind == 'anthropic': return 'data: ' + json.dumps({'type': 'content_block_delta', 'delta': {'text': piece}}) + '\n\n'
        return 'data: ' + json.dumps({'choices': [{'delta': {'content': piece}}]}) + '\n\n'

    class Body(httpx.AsyncByteStream):
        def __init__(self, name): self.name = name

        async def __aiter__(self):
            for piece in pieces(self.name):
                yield line(piece).encode()
                await asyncio.sleep(STEP)
    return httpx.MockTransport(lambda request: httpx.Response(200, stream=Body(asked(request.content.decode()))))


ADDRESS = {'ollama': ('http://localhost:11434/v1', 'local'), 'openai': ('https://api.openai.com/v1', 'api'),
           'anthropic': ('https://api.anthropic.com/v1', 'api'), 'other API': ('https://models.example/v1', 'api')}


class Answers(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.trouble = []
        asyncio.get_running_loop().set_exception_handler(lambda _loop, info: self.trouble.append(info.get('exception') or info['message']))
        Program.started.clear()

        async def spawn(*args, **_kwargs): return Program('codex_cli' if args[0] == 'codex' else 'antigravity_cli')
        for patched in (patch('claude_agent_sdk.ClaudeSDKClient', ClaudeProgram), patch('asyncio.create_subprocess_exec', spawn),
                        patch.object(codex_cli, 'find_codex', return_value='codex'), patch.object(antigravity_cli, 'find_antigravity', return_value='agy'),
                        patch.object(calls, '_save'), patch.object(calls, 'schedule_summary'),
                        patch.object(calls, '_context', lambda call, *_a, **_k: [{'role': 'system', 'content': 'R'}] + [
                            {'role': m['role'], 'content': m['content']} for m in call['messages']]),
                        patch.object(host_features, 'enabled', return_value=True)):
            patched.start(); self.addCleanup(patched.stop)

    async def talker(self, kind):
        if kind == 'claude_cli': return cli_dialogue.ClaudeConversation({'id': 'm', 'kind': kind}, None)
        if kind in ('codex_cli', 'antigravity_cli'): return cli_dialogue.ProcessConversation({'id': 'm', 'kind': kind, 'model': ''}, None)
        address, sort = ADDRESS[kind]
        with patch.object(model_endpoints, 'get_endpoint', return_value={'kind': sort}), \
                patch.object(model_endpoints, 'resolve_runtime', return_value=(address, 'made-up', 'made-up', 4096)):
            talker = Conversation('m')
        await talker.client.aclose()
        talker.client = httpx.AsyncClient(transport=service(kind))
        return talker

    async def one(self, kind, planned):
        """What was said to each question, and every other event that should not be there."""
        said, errors = {}, []

        async def call(ident):
            record = dict(id=ident, ended=False, generation=0, revision=0, requests={}, messages=[], jobs=[], parent_id='p',
                          agent_id='a', owner='', capture='open')
            calls._conversations[ident] = await self.talker(kind)
            return record

        async def ask(record, name, stop=None):
            got = said[name] = []

            async def listen():
                async for event in calls.turn(record, f'Question {name}', f'{record["id"]}-{name}', planned=planned):
                    if event['type'] == 'text': got.append(event['delta'])
                    if event['type'] == 'error': errors.append((name, event['message']))
            turn = asyncio.create_task(listen())
            if stop:
                while not got and not turn.done(): await asyncio.sleep(STEP / 10)
                stop(record)
            for problem in await asyncio.gather(turn, return_exceptions=True):
                if isinstance(problem, Exception): errors.append((name, repr(problem)))
        first = await call(f'one-{kind}-{planned}')
        await ask(first, 'A', lambda c: calls.interrupt(c, spoken=True, heard=['Answer A number 1.']))
        await ask(first, 'B')
        await ask(first, 'C', calls.interrupt)          # the Stop button
        await ask(first, 'D')
        await ask(first, 'E', calls.end)                # hung up in the middle of a reply
        second = await call(f'two-{kind}-{planned}')
        await ask(second, 'F')
        for record in (first, second): await calls._conversations.pop(record['id']).close()
        return {name: ''.join(got) for name, got in said.items()}, errors

    async def test_every_answer_is_to_its_own_question(self):
        for kind in ('claude_cli', 'codex_cli', 'antigravity_cli', *ADDRESS):
            for planned in (False, True):
                with self.subTest(model=kind, planned=planned):
                    said, errors = await self.one(kind, planned)
                    for name, text in said.items():
                        self.assertEqual(set(re.findall(r'Answer ([A-Z])', text)), {name}, (name, said))
                    for name in 'BDF': self.assertEqual(said[name].strip(), ''.join(pieces(name)).strip())
                    self.assertEqual(errors, [])
                    self.assertTrue(all(program.returncode is not None for program in Program.started), 'no program is left running')
        await asyncio.sleep(0)
        self.assertEqual(self.trouble, [])

    async def test_a_reply_heard_to_its_end_was_not_cut_off(self):
        """Also when it handed work on, whose tag nobody hears. A reply that really was cut still says so."""
        told, handed = [], []
        words = {'A': ['I will write it. ', '<kairos-work>{"title": "Report", "request": "Write the report"}</kairos-work>']}

        class Told(ClaudeProgram):
            async def query(self, text): told.append(text); await super().query(text)

        def delegate(_call, title, _request, _key): handed.append(title); return {'task_id': 't', 'title': title}
        plain = pieces
        for planned in (False, True):
            told.clear(); handed.clear()
            with self.subTest(planned=planned), patch('claude_agent_sdk.ClaudeSDKClient', Told), patch.object(calls, 'delegate', delegate), \
                    patch.dict(globals(), pieces=lambda name: words.get(name) or plain(name)):
                record = dict(id=f'end-{planned}', ended=False, generation=0, revision=0, requests={}, messages=[], jobs=[], parent_id='p',
                              agent_id='a', owner='', capture='open')
                calls._conversations[record['id']] = await self.talker('claude_cli')
                for name, cut in (('A', False), ('B', True), ('C', False)):
                    async for event in calls.turn(record, f'Question {name}', name, planned=planned):
                        if cut and event['type'] == 'text': calls.interrupt(record, spoken=True, heard=['Answer B number 1.']); cut = False
                await calls._conversations.pop(record['id']).close()
                self.assertEqual(handed, ['Report'])
                self.assertEqual(['cut off' in text for text in told], [False, False, True], told)


if __name__ == '__main__':
    unittest.main()
