// The audio route during a call (2.4.0 Voice §4, static/js/callOutput.js): "On route loss, stop private playback. Wait
// for a deliberate choice before using a public speaker." Which device is being heard, when it counts as gone, and the
// watcher that tells the call once per loss. No audio, no Electron.
//   node scripts/test_call_route.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'callOutput.js'), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const out = (deviceId, groupId, label = deviceId) => ({ kind: 'audiooutput', deviceId, groupId, label });
const mic = { kind: 'audioinput', deviceId: 'm1', groupId: 'g-head' };

(async () => {
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const m = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const speakers = out('spk', 'g-spk', 'Speakers (Realtek(R) Audio)'), headset = out('head', 'g-head', 'Headphones (WH-1000XM4)');
  const withHeadset = [out('default', 'g-head'), out('communications', 'g-head'), headset, speakers, mic];
  const without = [out('default', 'g-spk'), out('communications', 'g-spk'), speakers, mic];

  // What is heard: the default's device, by group; or the chosen one.
  assert.deepEqual(m.outputInUse(withHeadset), { group: 'g-head', id: 'head', label: 'Headphones (WH-1000XM4)' });
  assert.deepEqual(m.outputInUse(withHeadset, 'spk'), { id: 'spk', label: 'Speakers (Realtek(R) Audio)' });
  assert.equal(m.outputInUse(withHeadset, 'gone'), null);
  assert.equal(m.outputInUse([out('default', '')]), null, 'no groups yet (no permission): cannot tell');

  // Lost: the headset is unplugged (the default falls back to the speakers), or the chosen device goes.
  assert.equal(m.routeLost(m.outputInUse(withHeadset), without), true, 'headphones unplugged');
  assert.equal(m.routeLost(m.outputInUse(without), withHeadset), false, 'plugging headphones in is not a loss');
  assert.equal(m.routeLost(m.outputInUse(withHeadset, 'head'), without), true, 'the chosen device went away');
  assert.equal(m.routeLost(m.outputInUse(withHeadset, 'spk'), without), false, 'the chosen speakers are still there');
  assert.equal(m.routeLost(null, without), false, 'unknown before: never a loss');

  // The watcher: once per loss, quiet for other changes, and nothing after stop().
  assert.equal(m.outputKind('Headphones (Galaxy Buds2)'), 'headphones'); assert.equal(m.outputKind('Headset Earphone (Jabra)'), 'headphones');
  assert.equal(m.outputKind('Speakers (Realtek(R) Audio)'), 'speaker'); assert.equal(m.outputKind(''), 'speaker', 'nothing known: speaker');
  let devices = withHeadset, listener = null, lost = 0, kinds = [];
  const media = { enumerateDevices: async () => devices, addEventListener: (name, fn) => { if (name === 'devicechange') listener = fn; }, removeEventListener: (name, fn) => { if (listener === fn) listener = null; } };
  const stop = m.watchRoute({ onLost: kind => { lost++; kinds.push(kind); }, media, chosen: () => '' });
  await tick();
  devices = without; listener(); await tick(); await tick();
  assert.equal(lost, 1, 'headphones unplugged: told once');
  listener(); await tick(); await tick();
  assert.equal(lost, 1, 'the same list again: no second loss');
  devices = withHeadset; listener(); await tick(); await tick();
  assert.equal(lost, 1, 'plugged back in: not a loss');
  devices = without; listener(); await tick(); await tick();
  assert.equal(lost, 2, 'unplugged again: told again');
  assert.deepEqual(kinds, ['headphones', 'headphones'], 'the kind comes from the lost device\'s name');
  stop();
  assert.equal(listener, null, 'stop() stops listening');
  assert.equal(typeof m.watchRoute({ media: {} }), 'function', 'no device list: a stop that does nothing');
  console.log('test_call_route.cjs passed');
})().catch(error => { console.error(error); process.exit(1); });
