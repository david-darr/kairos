// The call screen's trace marks (2.4.0 audit row 1): route, first_audible, interruption and drained are sent, so the server's
// speech_end_to_audible_ms and interruption_to_silence_ms fill. Plain node.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = file => fs.readFileSync(file, 'utf8').replace(/^import .*;\r?\n/gm, '');
const load = async file => import('data:text/javascript;base64,' + Buffer.from(source(file)).toString('base64'));

(async () => {
  const { createVoiceTrace } = await load('static/js/voiceTrace.js');
  const { routeKind } = await load('static/js/callOutput.js');
  let clock = 1000;
  const voice = createVoiceTrace({ now: () => clock, log: () => {}, label: 'call' });
  const t = voice.begin(1000);
  clock = 1900; voice.mark(t, 'endpoint');
  clock = 2100; voice.mark(t, 'transcript_back');
  clock = 2600; voice.sentenceStart(t);                      // the first sound
  let marks = voice.clientMarks(t);
  assert.deepEqual(marks, { speech_end: 0, endpoint: 900, transcript: 1100, first_audible: 1600 }, 'first_audible is ms from speech end');
  assert.equal('interruption' in marks, false, 'no interruption until there is one');
  assert.equal(voice.markDrained(t), false, 'drained without an interruption is nothing');
  clock = 5000; assert.equal(voice.markInterruption(t), true);
  clock = 5040; assert.equal(voice.markInterruption(t), false, 'first write wins');
  assert.equal(voice.markDrained(t), true);
  marks = voice.clientMarks(t);
  assert.equal(marks.drained - marks.interruption, 40, 'interruption to silence is the gap between them');
  assert.equal(voice.markDrained(t), false);
  assert.deepEqual(voice.clientMarks(null), {});
  // Every mark is one the server keeps.
  const server = ['speech_end', 'endpoint', 'transcript', 'audio_request', 'first_buffer', 'first_audible', 'interruption', 'drained'];
  for (const name of Object.keys(marks)) assert.ok(server.includes(name), name);
  // The route is one of the server's words.
  const routes = ['speaker', 'earpiece', 'wired', 'bluetooth', 'unknown'];
  const cases = { '': 'unknown', 'Speakers (Realtek)': 'speaker', 'AirPods Pro': 'bluetooth', 'Headset (USB)': 'wired', 'Earpiece': 'earpiece', 'Bluetooth Hands-Free': 'bluetooth' };
  for (const [label, want] of Object.entries(cases)) { assert.equal(routeKind(label), want, label); assert.ok(routes.includes(routeKind(label))); }
  // The call screen sends them.
  const screen = fs.readFileSync('static/js/agentCall.js', 'utf8');
  assert.match(screen, /voiceTrace\.clientMarks\(currentTrace\)/); assert.match(screen, /route:outputRoute/); assert.match(screen, /markDrained/);
  console.log('voice trace marks: ok');
})().catch(error => { console.error(error); process.exit(1); });
