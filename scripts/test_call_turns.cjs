// Who may speak when, in the call page: the real handlers of agentCall.js with a delayed voice and an in-memory transport.
// Run: node scripts/test_call_turns.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = name => fs.readFileSync('static/js/' + name + '.js', 'utf8');
const source = read('agentCall');
function part(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, start);
  return source.slice(a, b);
}
const noop = () => {};
const moduleText = name => read(name).replace(/^import .*$/gm, '').replace(/^export /gm, '');
function delayedVoice(c) {
  const requests = [];
  const neuralSpeaker = vm.runInNewContext(moduleText('voiceOutput') + '\n' + moduleText('callVoice') + '\nneuralSpeaker', {
    AbortController, setTimeout, clearTimeout,
    readEvents: (_, body, signal) => new Promise(() => requests.push({ text: body.text, signal })),
  });
  c.speaker = neuralSpeaker({}, () => ({}));
  return () => requests.filter(r => !r.signal.aborted).map(r => r.text);
}
function call() {
  const c = {
    active: true, disposed: false, state: 'listening', epoch: 1, revision: 0, texts: ['Question'],
    AbortController, recognitionTiming: {}, backchannels: 0, recognize: async () => 'yeah',
    speechActive: false, transcribing: false, audioQueue: [], dispatching: false, voiceBusy: false,
    assistantMuted: false, microphoneMuted: false, typedTurn: false, workUpdates: [], deferredReply: null,
    agent: { name: 'Robin' }, room: null, screenShare: null, surface: null, heard: {}, error: {}, dialog: { dataset: {} },
    voiceTrace: { begin: noop, mark: noop }, turnTrace: null, performance, plans: () => true,
    who: () => 'Robin', setState: state => { c.state = state; }, listen: () => { c.state = 'listening'; },
    scheduleFlush: noop, inputMode: { value: 'automatic' }, spokenAt: 0, openTimer: null, overVoice: false, reading: null, replyTurn: 0, levelTimer: null, utterance: {}, callMode: { value: 'local' }, bargeIns: 0, falseBarges: 0, checkDuplex: noop, applyMicrophone: noop, drawTiming: noop, isCloud: () => false, paintKeys: noop, emitState: noop,
    cancelHold: noop, partials: { cancel: noop }, voiceLevel: noop, recorder: { close: noop },
    traceInterruption: () => null, clearTimeout, setTimeout, wordTimer: null, readingTyped: false, bargePending: null,
    key: (_, label, click) => click, routePaused: '', queue: [], pending: null, played: [], paused: false,
    speaker: {
      reset() { c.queue = []; }, cancel() { c.queue = []; }, finish: noop,
      heard: () => c.played.slice(), waiting: () => c.queue.length > 0 && c.state !== 'speaking',
      pause() { c.paused = true; }, resume() { c.paused = false; },
      say(text) { c.queue.push(text); }, feed(text) { c.queue.push(text); },
    },
    play() { c.state = 'speaking'; c.played.push(...c.queue.splice(0)); },
    transport: { capture: noop, update: async (_, emit) => emit({ type: 'text', delta: 'Report.' }),
      turn: async (_, emit) => emit({ type: 'text', delta: 'Answer.' }) },
  };
  vm.runInNewContext([
    moduleText('backchannel'), moduleText('bargeConfirm').replace(/^const words = /m, 'const bargeWords = ').replace(/\bwords\(/g, 'bargeWords(').replace(/flatMap\(words\)/g, 'flatMap(bargeWords)'),
    moduleText('turnEndpoint'), part('async function processAudio()', 'async function flushText()'),
    part('function stopPlayback()', 'function routeWentAway'),
    part('async function setMicrophoneMuted', 'async function openMicrophone'),
    part('async function flushText()', 'setup.addEventListener'),
    part('const assistant = key(', 'const microphone = key('),
    part('function bargeHeld()', 'function listen()'),
    'this.muteVoice = assistant;',
    'this.duck = (' + part('onBargeDuck:', 'onBargeClear:').split('onBargeDuck:')[1].trim().slice(0, -1) + ');',
  ].join('\n'), Object.assign(c, { token: c.epoch }));
  const flush = c.flushText;
  c.flushText = async () => { await flush(); assert.equal(c.error.textContent, undefined); };
  return c;
}

test('work before first audio', async () => {
  const c = call();
  const queued = delayedVoice(c);
  await c.flushText();
  assert.deepEqual(queued(), ['Answer.']);
  c.workUpdates.push('job');
  await c.flushText();
  assert.equal(queued()[0], 'Answer.');
});

test('mute before first audio', async () => {
  const c = call();
  const queued = delayedVoice(c);
  await c.flushText();
  assert.deepEqual(queued(), ['Answer.']);
  c.muteVoice();
  assert.ok(c.assistantMuted);
  assert.deepEqual(queued(), []);
});

test('mute during duck', async () => {
  const c = call();
  c.play(); c.duck();
  assert.ok(c.paused);
  await c.setMicrophoneMuted(true);
  assert.equal(c.recorder, null);
  assert.equal(c.paused, false);
});

test('speech during plan', async () => {
  const c = call();
  c.transport.turn = async (_, emit) => {
    emit({ type: 'text', delta: 'Answer.', planned: true });
    c.speechActive = true;
    emit({ type: 'speech', text: 'Answer.' });
  };
  await c.flushText();
  assert.deepEqual(c.queue, []);
});

test('nod during stream', async () => {
  const c = call();
  c.transport.turn = async (_, emit) => {
    emit({ type: 'text', delta: 'First. ' });
    c.speechActive = true;
    c.play();
    emit({ type: 'text', delta: 'Second.' });
  };
  await c.flushText();
  c.speechActive = false;
  c.audioQueue.push({ revision: 0, during: true, asked: false, ended: performance.now(), barge: c.bargePending });
  await c.processAudio();
  assert.equal(c.backchannels, 1);
  await c.flushText();
  c.play();
  assert.equal(c.played.join(''), 'First. Second.');
});

test('hang up during frame', async () => {
  const c = call(), sent = [];
  const { createScreenShare } = vm.runInNewContext(read('callScreenShare').replace(/^export /gm, '') + '\n({createScreenShare})');
  let id = 'old', finish;
  c.screenShare = createScreenShare({ callId: () => id, request: async path => sent.push(path),
    display: async () => ({}), draw: () => new Promise(resolve => { finish = resolve; }) });
  const start = c.screenShare.start();
  await new Promise(resolve => setImmediate(resolve));
  finish('data:image/jpeg;base64,AA==');
  await start;
  sent.length = 0;
  c.transport.turn = async text => sent.push([id, text]);
  const turn = c.flushText();
  c.active = false; c.epoch++; c.revision++;
  await c.screenShare.stop({ tell: false });
  id = 'new'; c.active = true;
  finish('data:image/jpeg;base64,AQ==');
  await turn;
  assert.deepEqual(sent, []);
});
