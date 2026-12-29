// What a call makes of the sounds it hears: words of any script, very short words, the end of the last word, late captions.
// Run: node scripts/test_call_hearing.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = file => fs.readFileSync('static/js/' + file + '.js', 'utf8')
  .replace(/^import .*$/gm, '').replace(/^export /gm, '');
const load = (files, names) => vm.runInNewContext(files.map(read).join('\n') + '\n({' + names + '})', { AbortController, performance });
const { bargeVerdict } = vm.runInNewContext(read('bargeConfirm') + '\n({bargeVerdict})',
  load(['backchannel'], 'isBackchannel, TAKES_THE_FLOOR'));
const { createPartialTranscriber } = load(['partialTranscript'], 'createPartialTranscriber');

test('other scripts', () => {
  assert.equal(bargeVerdict('[coughing]'), 'noise');
  assert.equal(bargeVerdict('Подожди минуту'), 'turn');
});

test('a loud echo is not handed over as the first words of the person', () => {
  const { BargeIn, BARGE_CALL } = load(['speechSegments'], 'BargeIn, BARGE_CALL');
  const heard = leak => {
    let clip = 0; const ear = new BargeIn({ onBarge: ({ parts }) => { clip = parts.reduce((n, part) => n + part.length, 0) / 16; } }); ear.tune(BARGE_CALL);
    const play = (ms, level) => { for (let i = 0; i < ms / 8 && !clip; i++) ear.push(new Float32Array(128).fill(level)); };
    play(2000, leak); play(400, .1); return clip;
  };
  assert.ok(heard(.0005) >= 500, 'in a quiet room the 300 ms before the first sound go along');
  assert.ok(heard(.01) <= 320, 'next to the voice itself only a moment does');
});

test('full echo', () => {
  const spoken = ['Where should I put the blue folder?'];
  assert.equal(bargeVerdict('stop', { spoken }), 'turn');
  assert.equal(bargeVerdict(spoken[0], { spoken }), 'echo');
});

test('short stop reaches recognition', () => {
  const events = [];
  let processor;
  vm.runInNewContext(read('speechSegments') + '\n' + read('callAudioProcessor'), {
    sampleRate: 16000, registerProcessor: (_, Type) => { processor = new Type(); },
    AudioWorkletProcessor: class { port = { postMessage: e => events.push(e.type) }; },
  });
  const send = (type, value) => processor.port.onmessage({ data: { type, value } });
  function play(ms, level) {
    for (let i = 0; i < ms / 8; i++) processor.process([[Float32Array.from({ length: 128 }, (_, j) => level * Math.sin(j / 10))]]);
  }
  send('barge_voice', load(['speechSegments'], 'BARGE_CONFIRMED_VOICE_MS').BARGE_CONFIRMED_VOICE_MS);
  send('enabled', true); play(400, 0); send('barge', true); play(800, .002);
  play(184, .1); play(1000, 0);
  assert.ok(events.includes('barge_duck'));
  assert.ok(events.includes('segment') || events.includes('barge_short'), events.filter(e => e !== 'level').join(', '));
});

test('late caption', async () => {
  const requests = [], captions = [];
  const p = createPartialTranscriber({ encode: x => x, send: () => new Promise(resolve => requests.push(resolve)),
    onText: text => captions.push(text) });
  const pcm = new Float32Array(16000);
  p.begin(); p.push(pcm);
  const first = p.take().finalize(pcm);
  p.begin(); p.push(pcm);
  requests[1]({ text: 'second' });
  await Promise.resolve();
  requests[0]({ text: 'first' });
  assert.equal((await first).text, 'first');
  assert.equal(captions.at(-1), 'second');
});

test('finish while still speaking', async () => {
  const p = createPartialTranscriber({ encode: x => x, send: async () => ({ text: 'send it' }) });
  const { SpeechSegments } = load(['speechSegments'], 'SpeechSegments');
  let clip, measured;
  const mic = new SpeechSegments({ chunkMs: 1000, onStart: () => p.begin(),
    onChunk: pcm => p.push(pcm), onSegment: (pcm, info) => { clip = pcm; measured = info; } });
  for (let i = 0; i < 50; i++) mic.push(new Float32Array(128));
  for (let i = 0; i < 101; i++) mic.push(new Float32Array(128).fill(.1));
  await Promise.resolve();
  // Finish now, with another 144 ms of voice and no trailing silence.
  mic.finish();
  assert.equal(clip.length, 16000 + 2304);
  const final = await p.take().finalize(clip, undefined, measured.voice_end);
  assert.notEqual(final?.mode, 'reuse', 'the last voiced samples were never transcribed');
});
