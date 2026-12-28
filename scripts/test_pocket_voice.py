"""The Kairos voices (host feature pocket_voice, core/pocket_voice.py and core/pocket_engine.py). No real model, no network.

With KAIROS_POCKET_FILES pointing at a folder that holds the six pocket-* files, the last class also speaks with the real
model, through the route a call uses.
"""
import asyncio
import base64
import io
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

DATA = tempfile.TemporaryDirectory(prefix='kairos-pocket-')
os.environ['JARVIS_DATA_DIR'] = DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import numpy as np
from fastapi import FastAPI
from fastapi.testclient import TestClient
from core import call_voices, host_features, kokoro_voice, pocket_engine, pocket_voice, speech_optional
from core.middleware import require_admin, require_user

REAL = os.environ.get('KAIROS_POCKET_FILES')


class Fake:
    """Two sounds, then one more; remembers what it was asked and how far it got."""
    said: list = []
    pause = 0.0
    fail = None

    def __init__(self, *paths):
        self.paths = paths

    def stream(self, text, voice, stopped=lambda: False):
        if Fake.fail:
            raise Fake.fail
        made = 0
        try:
            while made < 3 and not stopped():
                time.sleep(Fake.pause)
                made += 1
                yield np.full(2400, .25, dtype=np.float32)
        finally:
            Fake.said.append((text, voice) if made == 3 else ('stopped', made))


class FakeKokoro:
    said: list = []

    def __init__(self, model, voices):
        pass

    def get_voices(self):
        return ['bm_george', 'af_heart']

    def create(self, text, voice, speed, lang):
        if voice not in self.get_voices():
            raise ValueError(f'Voice {voice} not found')      # as core/kokoro_engine.py does
        FakeKokoro.said.append((text, voice))
        return np.full(2400, .25, dtype=np.float32), 24000


class Base(unittest.TestCase):
    on = True

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        real = host_features.enabled
        self.flags = {'pocket_voice': self.on, 'voice_natural': False}
        for p in (patch.object(speech_optional, 'OPTIONAL_DIR', self.dir.name),
                  patch.object(call_voices, 'SETTINGS', os.path.join(self.dir.name, 'voice.json')),
                  patch.object(kokoro_voice, 'ENGINE_FACTORY', None), patch.object(pocket_voice, 'ENGINE_FACTORY', Fake),
                  patch.object(host_features, 'enabled', lambda name: self.flags[name] if name in self.flags else real(name))):
            p.start()
            self.addCleanup(p.stop)
        Fake.said, Fake.pause, Fake.fail, FakeKokoro.said = [], 0.0, None, []
        pocket_voice.reset()
        kokoro_voice.reset()
        self.addCleanup(pocket_voice.reset)

    def install(self, *names):
        for name in names:
            for spec in speech_optional.entry(name)['files']:
                Path(self.dir.name, spec['file']).write_bytes(b'x')
            if name == 'kokoro':
                kokoro_voice.ENGINE_FACTORY = FakeKokoro

    def client(self):
        from routes import call_routes, speech_routes, voice_engine_routes
        app = FastAPI()
        for module in (speech_routes, voice_engine_routes, call_routes):
            app.include_router(module.router)
        app.dependency_overrides[require_user] = app.dependency_overrides[require_admin] = lambda: 'david'
        return TestClient(app)

    @staticmethod
    def speak(text='One sentence.', model='pocket', voice='eve'):
        async def go():
            return [item async for item in call_voices.pcm(text, model, voice)]
        return asyncio.run(go())


class Off(Base):
    on = False

    def test_nothing_changes_while_it_is_off(self):
        self.install('pocket', 'kokoro')
        self.assertEqual(call_voices.configuration()['protocol'], 'kokoro')
        self.assertEqual([v['id'] for v in asyncio.run(call_voices.catalog())['voices']], ['af_heart', 'bm_george'])
        client = self.client()
        self.assertNotIn('pocket', [o['name'] for o in client.get('/api/speech/status').json()['optional']])
        self.assertNotIn('pocket', client.get('/api/voice-engines').json()['kairos'])
        self.assertEqual(client.put('/api/voice-engines/pocket/voice', json={'voice': 'anna'}).status_code, 404)
        self.assertEqual(client.post('/api/voice-engines/pocket/preview', json={'voice': 'anna'}).status_code, 404)
        self.assertFalse(pocket_voice.warm())
        self.assertEqual(Fake.said, [])


class Choosing(Base):
    def test_not_downloaded_leaves_kokoro_and_every_file_is_pinned_to_our_own_release(self):
        self.install('kokoro')
        self.assertEqual(call_voices.configuration()['protocol'], 'kokoro')
        item = speech_optional.entry('pocket')
        self.assertTrue(speech_optional.is_pinned(item))
        self.assertEqual([f['url'] for f in item['files']],
                         ['https://github.com/david-darr/kairos/releases/download/kairos-voices-1/' + f['file'] for f in item['files']])

    def test_eve_leads_and_kokoros_voices_stay(self):
        self.install('pocket')
        data = asyncio.run(call_voices.catalog())
        self.assertEqual([v['id'] for v in data['voices']], ['eve', 'azelma', 'anna', 'jane', 'george', 'michael', 'stuart', 'javert'])
        self.assertEqual((data['protocol'], data['models']), ('pocket', ['pocket']))
        self.install('kokoro')
        data = asyncio.run(call_voices.catalog())
        self.assertEqual([v['id'] for v in data['voices']][8:], ['af_heart', 'bm_george'])
        self.assertEqual(data['models'], ['pocket', 'kokoro'])

    def test_the_accounts_choice_leads(self):
        self.install('pocket')
        client = self.client()
        self.assertEqual(client.get('/api/voice-engines').json()['kairos']['pocket']['voice'], 'eve')
        self.assertEqual(client.put('/api/voice-engines/pocket/voice', json={'voice': 'george'}).json()['kairos']['pocket']['voice'], 'george')
        self.assertEqual(asyncio.run(call_voices.catalog())['voices'][0]['id'], 'george')
        self.speak(voice='default')
        self.assertEqual(Fake.said[-1][1], 'george')
        self.assertEqual(client.put('/api/voice-engines/pocket/voice', json={'voice': 'hal'}).status_code, 422)

    def test_a_kokoro_voice_someone_chose_still_speaks(self):
        self.install('pocket', 'kokoro')
        self.speak(voice='bm_george')
        self.assertEqual((FakeKokoro.said, Fake.said), ([('One sentence.', 'bm_george')], []))

    def test_a_kokoro_voice_without_kokoro_becomes_the_standard_voice(self):
        self.install('pocket')
        self.speak(voice='bm_george')
        self.assertEqual(Fake.said, [('One sentence.', 'eve')])

    def test_a_bots_voice_note_uses_it(self):
        from services import bot_voice
        self.install('pocket')
        self.assertEqual(asyncio.run(bot_voice.selection('jane')), ('pocket', 'jane'))
        self.assertEqual(asyncio.run(bot_voice.selection('marin')), ('pocket', 'eve'))


class Speaking(Base):
    def test_sound_arrives_while_it_is_made(self):
        self.install('pocket')
        Fake.pause = .15

        async def go():
            began, first = time.perf_counter(), None
            async for item in call_voices.pcm('One sentence.', 'pocket', 'eve'):
                if 'audio' in item and first is None:
                    first = time.perf_counter() - began
            return first, time.perf_counter() - began
        first, whole = asyncio.run(go())
        self.assertLess(first, whole - .2)

    def test_format_and_length(self):
        self.install('pocket')
        events = self.speak()
        self.assertEqual(events[0], {'sample_rate': 24000})
        audio = b''.join(e['audio'] for e in events[1:])
        self.assertEqual(len(audio), 7200 * 2)
        self.assertEqual(int(np.frombuffer(audio[:2], '<i2')[0]), int(.25 * 32767))

    def test_stopping_the_listener_stops_the_work(self):
        self.install('pocket')
        Fake.pause = .1

        async def go():
            stream = call_voices.pcm('One sentence.', 'pocket', 'eve')
            async for item in stream:
                if 'audio' in item:
                    break
            await stream.aclose()
            await asyncio.sleep(.4)
        asyncio.run(go())
        # Stopped before the third and last sound: during the second, or already before it.
        self.assertIn(Fake.said, ([('stopped', 1)], [('stopped', 2)]))

    def test_a_failure_before_any_sound_is_spoken_by_kokoro(self):
        self.install('pocket', 'kokoro')
        Fake.fail = RuntimeError('onnx exploded')
        with self.assertLogs('core.pocket_voice', 'ERROR'):
            events = self.speak()
        self.assertTrue(any('audio' in e for e in events))
        self.assertEqual(FakeKokoro.said, [('One sentence.', 'af_heart')])

    def test_a_failure_with_no_backup_is_an_error_not_silence(self):
        self.install('pocket')
        Fake.fail = RuntimeError('onnx exploded')
        with self.assertLogs('core.pocket_voice', 'ERROR'), self.assertRaises(ValueError):
            self.speak()

    def test_it_backs_up_another_engine(self):
        self.install('pocket')

        async def broken(*a, **k):
            raise RuntimeError('down')
            yield
        from core import voicebox_voice
        call_voices.set_choice('voicebox')
        with patch.object(voicebox_voice, 'stream', broken):
            events = self.speak(model='qwen', voice='x')
        self.assertTrue(any('audio' in e for e in events))
        self.assertEqual(Fake.said[-1][1], 'eve')

    def test_times_are_said_as_words_and_respellings_apply(self):
        self.install('pocket')
        from core import pronunciations
        with patch.object(pronunciations, 'items', return_value=[{'word': 'Siobhan', 'say': 'shi-VAWN'}]):
            self.speak('Siobhan is free at 9:00')
        self.assertEqual(Fake.said[-1][0], "Shivawn is free at 9 o'clock.")

    def test_two_sentences_at_once(self):
        self.install('pocket')
        Fake.pause = .02

        async def one(voice):
            return sum([len(i.get('audio', b'')) async for i in call_voices.pcm('Hi there.', 'pocket', voice)])

        async def go():
            return await asyncio.gather(one('eve'), one('george'))
        self.assertEqual(asyncio.run(go()), [14400, 14400])

    def test_preview_is_a_wav(self):
        self.install('pocket')
        response = self.client().post('/api/voice-engines/pocket/preview', json={'voice': 'javert'})
        with wave.open(io.BytesIO(response.content)) as clip:
            self.assertEqual((clip.getframerate(), clip.getnframes()), (24000, 7200))
        self.assertEqual(Fake.said[-1][1], 'javert')

    def test_pace_is_refused_not_ignored(self):
        from core import voice_natural
        with self.assertRaises(ValueError):
            voice_natural.check_options('pocket', {'pace': 1.1})


class KeepingUp(Base):
    def test_a_slow_computer_uses_the_other_voice_and_is_asked_again_later(self):
        self.install('pocket', 'kokoro')
        Fake.pause = .15                                     # .45 s of work for .3 s of speech
        pocket_voice.check_speed()
        self.assertFalse(pocket_voice.warm())
        self.assertEqual(pocket_voice.ready(), (False, 'This computer is too slow for the Kairos voices'))
        self.assertEqual(call_voices.configuration()['protocol'], 'kokoro')
        pocket_voice.reset()                                 # a restart: the answer was kept
        self.assertFalse(pocket_voice.ready()[0])
        Fake.pause = 0
        pocket_voice.check_speed()
        self.assertFalse(pocket_voice.warm(), 'not timed again on every call')
        with patch.object(pocket_voice.time, 'time', return_value=time.time() + 8 * 86400):
            pocket_voice.check_speed()
        self.assertTrue(pocket_voice.warm())
        self.assertEqual(call_voices.configuration()['protocol'], 'pocket')

    def test_a_call_start_warms_pocket_and_not_kokoro(self):
        from routes import speech_routes
        self.install('pocket', 'kokoro')
        speech_routes._warm_optional()
        self.assertTrue(Fake.said)
        self.assertEqual(FakeKokoro.said, [])

    def test_a_failing_warm_up_never_raises(self):
        self.install('pocket')
        Fake.fail = RuntimeError('onnx exploded')
        with self.assertLogs('core.pocket_voice', 'ERROR'):
            self.assertFalse(pocket_voice.warm())
            pocket_voice.check_speed()


class TurnsSlowDuringACall(Base):
    """Field fault: the week-old speed answer is timed again as a call starts, beside the speech model's load, and says
    "too slow". The page of that call goes on asking for Eve."""

    def start_a_call(self):
        """An app call: the page reads the voices, the call begins, POST /api/speech/prepare. Returns what happened, in order."""
        from routes import speech_routes
        from services import agent_calls
        write = {'work': .2, 'at': time.time() - 8 * 86400}      # fast enough, and due again
        Path(self.dir.name, pocket_voice.SPEED_FILE).write_text(json.dumps(write))
        pocket_voice.reset()
        client, happened = self.client(), []
        self.assertEqual(client.get('/api/agent-calls/voices').json()['voices'][0]['id'], 'eve')
        self.call = {'id': 'c' * 12, 'ended': False}
        calls = patch.dict(agent_calls._calls, {self.call['id']: self.call}, clear=True)
        calls.start()
        self.addCleanup(calls.stop)
        Fake.pause = .15                                          # and now it is slow
        measure = pocket_voice.measure

        def timed(*args, **kwargs):
            happened.append('timing')
            try:
                return measure(*args, **kwargs)
            finally:
                happened.append('timed')

        def load(model, backend):
            time.sleep(.3)
            happened.append('speech model loaded')
            return {'engine': 'cpu'}
        with patch.object(pocket_voice, 'measure', timed), patch.object(speech_routes.speech, 'prepare_call', load), client:
            self.assertEqual(client.post('/api/speech/prepare', json={'model': 'small.en', 'backend': 'auto'}).status_code, 200)
            until = time.monotonic() + 10
            while 'timed' not in happened and time.monotonic() < until:
                time.sleep(.02)
        self.assertGreater(json.loads(Path(self.dir.name, pocket_voice.SPEED_FILE).read_text())['work'], pocket_voice.TOO_SLOW)
        Fake.said.clear()
        return client, happened

    def said_in_the_call(self, client):
        lines = client.post('/api/agent-calls/speak', json={'text': 'Still here.', 'model': 'pocket', 'voice': 'eve'}).text
        self.assertNotIn('error', lines)
        self.assertIn('audio', lines)

    def test_the_call_goes_on_in_its_own_voice_and_the_next_one_uses_kokoro(self):
        self.install('pocket', 'kokoro')
        client, happened = self.start_a_call()
        self.said_in_the_call(client)
        self.assertEqual([voice for _, voice in Fake.said], ['eve'], 'the engine did not change under the call')
        self.assertEqual(happened, ['speech model loaded', 'timing', 'timed'], 'timed after the load, never beside it')
        self.call['ended'] = True
        catalog = client.get('/api/agent-calls/voices').json()
        self.assertEqual((catalog['protocol'], catalog['voices'][0]['id']), ('kokoro', 'af_heart'))
        # A page still holding the old answer hears Kokoro's standard voice, not an error.
        self.said_in_the_call(client)
        self.assertEqual(FakeKokoro.said[-1], ('Still here.', kokoro_voice.DEFAULT_VOICE))

    def test_without_kokoro_it_goes_on_too(self):
        self.install('pocket')
        client, _ = self.start_a_call()
        self.said_in_the_call(client)
        self.call['ended'] = True
        catalog = client.get('/api/agent-calls/voices').json()
        self.assertEqual(catalog['voices'], [], 'the next call uses the device voice')
        self.said_in_the_call(client)                             # the old page: slow, but not silent

    def test_a_check_beside_speech_is_thrown_away(self):
        self.install('pocket', 'kokoro')
        Fake.pause = .1
        checking = threading.Thread(target=pocket_voice.check_speed)
        checking.start()
        time.sleep(.05)
        self.speak()                                              # the call's opening line
        checking.join()
        self.assertEqual(pocket_voice.speed(), {})
        self.assertFalse(Path(self.dir.name, pocket_voice.SPEED_FILE).exists(), 'so the next call times it')


class Words(unittest.TestCase):
    def test_prepare(self):
        for given, wanted in {'hello there': 'Hello there.', 'Wait,': 'Wait.', 'Is it?': 'Is it?', 'He said "yes"': 'He said "yes".',
                              ' two\n lines ': 'Two lines.', '\u201cHi?\u201d, she said': '\u201cHi?\u201d, she said.', '...': '', '': ''}.items():
            self.assertEqual(pocket_engine.prepare(given), wanted)

    def test_long_text_is_cut_at_sentences_then_clauses_then_words_and_loses_nothing(self):
        def count(text):
            return len(text.split())
        text = ' '.join(['One two three four five six seven eight nine ten.'] * 9 + ['word, ' * 60, 'long ' * 70 + 'end.'])
        parts = pocket_engine.pieces(text, count)
        self.assertTrue(all(count(p) <= pocket_engine.MAX_TOKENS for p in parts))
        self.assertEqual(' '.join(parts).split(), text.split())
        self.assertTrue(parts[0].endswith('.'))

    def test_best_scoring_split_and_unknown_letters(self):
        t = pocket_engine.Tokenizer(['<unk>', '\u2581a', 'b', '\u2581ab', 'c'], [0, -1, -1, -1.5, -3], [2, 1, 1, 1, 1], 0)
        self.assertEqual(t.encode('ab c'), [3, 0, 4])
        self.assertEqual(t.encode('a\u00e9b'), [1, 0, 2])


@unittest.skipUnless(REAL, 'set KAIROS_POCKET_FILES to speak with the real model')
class RealModel(Base):
    def setUp(self):
        super().setUp()
        pocket_voice.ENGINE_FACTORY = None
        for spec in speech_optional.entry('pocket')['files']:
            shutil.copy(os.path.join(REAL, spec['file']), self.dir.name)

    def test_every_voice_speaks_through_the_call_route(self):
        pocket_voice.check_speed()
        self.assertTrue(pocket_voice.warm(), pocket_voice.speed())
        client = self.client()
        catalog = client.get('/api/agent-calls/voices').json()
        self.assertEqual(catalog['voices'][0]['id'], 'eve')
        text = "Morning! Yes, you're still on. Priya moved it to 3:30, so you've got a little longer after lunch."
        for voice in catalog['voices']:
            began = time.perf_counter()
            response = client.post('/api/agent-calls/speak', json={'text': text, 'model': 'pocket', 'voice': voice['id']})
            took = time.perf_counter() - began
            lines = [json.loads(x) for x in response.text.splitlines() if x.startswith('{')]
            self.assertFalse([x for x in lines if 'error' in x], voice)
            audio = np.frombuffer(b''.join(base64.b64decode(x['audio']) for x in lines if 'audio' in x), '<i2')
            seconds = len(audio) / 24000
            self.assertTrue(3.5 < seconds < 10, (voice, seconds))
            self.assertGreater(np.abs(audio).max(), 3000)
            print(f"{voice['id']}: {seconds:.1f} s of speech in {took:.1f} s")
            if os.environ.get('KAIROS_POCKET_OUT'):
                with wave.open(os.path.join(os.environ['KAIROS_POCKET_OUT'], voice['id'] + '.wav'), 'wb') as clip:
                    clip.setparams((1, 2, 24000, 0, 'NONE', ''))
                    clip.writeframes(audio.tobytes())
        self.assertLess(threading.active_count(), 60)


if __name__ == '__main__':
    unittest.main()
