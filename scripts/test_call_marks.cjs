// 2.4.0 Voice §1 and §2 from the call screen: a turn's request id goes with its timing marks, the device is named,
// a typed line is marked typed, and an interrupt names the generation being heard. No backend, no audio.
// Run: node scripts/test_call_marks.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'callTransport.js'), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

(async () => {
  const calls = [];
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.navigator = { sendBeacon() {} };
  globalThis.__api = async (url, options = {}) => {
    calls.push({ url, body: options.body ? JSON.parse(options.body) : null });
    return { id: 'c'.repeat(32), jobs: [], ended: false, voice: { generation: 4 } };
  };
  const bodies = [];
  globalThis.fetch = async (url, options) => {
    bodies.push({ url, body: JSON.parse(options.body) });
    return new Response('{"type":"done","text":"ok"}\n', { headers: { 'Content-Type': 'application/x-ndjson' } });
  };
  const mod = await import('data:text/javascript;base64,' + Buffer.from(source.replace(/^import .*$/m, 'const api=(...args)=>globalThis.__api(...args);')).toString('base64'));

  assert.equal(mod.callDevice({ jarvis: {} }), 'desktop');
  assert.equal(mod.callDevice({ matchMedia: () => ({ matches: true }), screen: { width: 390, height: 844 } }), 'phone');
  assert.equal(mod.callDevice({ matchMedia: () => ({ matches: true }), screen: { width: 820, height: 1180 } }), 'tablet');
  assert.equal(mod.callDevice({ matchMedia: () => ({ matches: false }) }), 'browser');
  assert.equal(mod.callDevice(null), 'unknown');

  const transport = mod.callTransport({ ensureSession: async () => 's1', agentId: () => '' }, () => {}, null);
  await transport.start({ id: '' }, 'e1', 'm1'); await tick();
  assert.equal(calls[0].body.agent_id, '', 'a Chats call starts with no bot');
  assert.equal(transport.lastRequestId, null);

  await transport.turn('Is East Hall open?', () => {});
  const spoken = bodies.at(-1);
  assert.equal(spoken.body.request_id, transport.lastRequestId, 'the timing marks can name the turn they belong to');
  assert.equal(spoken.body.typed, undefined, 'a spoken line is not marked typed');

  await transport.turn('Look at the draft', () => {}, { typed: true });
  assert.equal(bodies.at(-1).body.typed, true, 'a typed line is marked typed');
  assert.notEqual(bodies.at(-1).body.request_id, spoken.body.request_id, 'each turn has its own request id');

  await tick(); await tick();
  transport.interrupt(true, ['East Hall is open.']);
  await tick();
  const interrupt = calls.find(call => call.url.endsWith('/interrupt'));
  // The record says generation 4, but it was read before these turns: the server has moved on at each new reply since,
  // so the interrupt names no generation rather than an old one the server would ignore (2026-12-18).
  assert.deepEqual(interrupt.body, { spoken: true, heard: ['East Hall is open.'] }, 'a generation read before this turn is not named');

  // A record that names this turn (voice.turn_id), or a turn event that carries the generation, is the one named.
  calls.length = 0;
  globalThis.__api = async (url, options = {}) => {
    calls.push({ url, body: options.body ? JSON.parse(options.body) : null });
    return { id: 'c'.repeat(32), jobs: [], ended: false, voice: { generation: 7, turn_id: transport.lastRequestId, capture: 'open', playback: 'playing' } };
  };
  await transport.refresh();
  transport.interrupt(true, null);
  await tick();
  assert.equal(calls.find(call => call.url.endsWith('/interrupt')).body.generation, 7, 'the record of this turn names its generation');
  globalThis.fetch = async () => new Response('{"type":"speaker","id":"kairos","name":"Kairos","generation":9}\n{"type":"done"}\n', { headers: { 'Content-Type': 'application/x-ndjson' } });
  await transport.turn('And the library?', () => {});
  calls.length = 0; transport.interrupt(false, null); await tick();
  assert.equal(calls.find(call => call.url.endsWith('/interrupt')).body.generation, 9, 'a generation in the turn stream is the one named');

  // Mute and the audio route are told to the server when it records them (its voice block says capture).
  calls.length = 0;
  await transport.refresh();
  assert.ok(await transport.capture('muted')); assert.ok(await transport.route('lost')); assert.ok(await transport.route('resume'));
  assert.equal(await transport.capture('loud'), null, 'only open or muted');
  assert.deepEqual(calls.filter(c => !c.url.endsWith(transport.record.id)).map(c => [c.url.split('/').pop(), c.body]),
    [['capture', { state: 'muted' }], ['route', { event: 'lost' }], ['route', { event: 'resume' }]]);
  // A server without them (no capture in its voice block): nothing is sent.
  globalThis.__api = async (url, options = {}) => { calls.push({ url }); return { id: 'c'.repeat(32), jobs: [], ended: false, voice: { generation: 9 } }; };
  await transport.refresh(); calls.length = 0;
  assert.equal(await transport.capture('muted'), null); assert.equal(await transport.route('lost'), null); assert.equal(calls.length, 0, 'nothing sent where the server does not record them');
  transport.dispose();
  console.log('Call marks (request id, device, typed, generation): passed');
})().catch(error => { console.error(error); process.exit(1); });
