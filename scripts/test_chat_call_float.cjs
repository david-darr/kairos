// The floating call and the device menus of a call in a chat (static/js/chatCallFloat.js, chatCallDevices.js,
// callOutput.js): where the row goes, which way its pieces open, the menu rows and the call volume. Pure, no page.
// Run: node scripts/test_chat_call_float.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const load = (name, head = '') => import('data:text/javascript;base64,' + Buffer.from(head + fs.readFileSync(path.join(__dirname, '..', 'static', 'js', name), 'utf8').replace(/^import .*$/gm, '')).toString('base64'));

(async () => {
  const float = await load('chatCallFloat.js', 'const el = () => ({}), CALL_ICONS = {}, deviceMenus = () => ({});\n');
  const size = { width: 226, height: 40 }, area = { width: 1440, height: 900 };
  // First place: bottom right, 16 px from the edges.
  assert.deepEqual(float.floatPlace(null, size, area), { x: 1440 - 226 - 16, y: 900 - 40 - 16 });
  assert.deepEqual(float.floatPlace({ x: 'a' }, size, area), { x: 1198, y: 844 }, 'a broken saved place is the first place');
  // In another chat: right, just under its header, menus downward; a place the person chose always wins (F87 row 14).
  assert.deepEqual(float.floatPlace(null, size, area, 16, 56), { x: 1198, y: 56 }); assert.deepEqual(float.floatSides({ x: 1198, y: 56 }, size, area), { down: true, left: false });
  assert.deepEqual(float.floatPlace({ x: 333, y: 444 }, size, area, 16, 56), { x: 333, y: 444 });
  // It stays exactly where it is dropped: no snapping.
  assert.deepEqual(float.floatPlace({ x: 333, y: 444 }, size, area), { x: 333, y: 444 });
  // It is only kept fully on screen, also after the window got smaller.
  assert.deepEqual(float.floatPlace({ x: -50, y: -9 }, size, area), { x: 0, y: 0 });
  assert.deepEqual(float.floatPlace({ x: 5000, y: 5000 }, size, area), { x: 1214, y: 860 });
  assert.deepEqual(float.floatPlace({ x: 1200, y: 800 }, size, { width: 800, height: 600 }), { x: 574, y: 560 });
  assert.deepEqual(float.floatPlace({ x: 10, y: 10 }, size, { width: 100, height: 30 }), { x: 0, y: 0 }, 'a window smaller than the row');
  // Above by default; below when there is no room above; from the left edge when the row is at the far left.
  assert.deepEqual(float.floatSides({ x: 1198, y: 844 }, size, area), { down: false, left: false });
  assert.deepEqual(float.floatSides({ x: 1198, y: 20 }, size, area), { down: true, left: false });
  assert.deepEqual(float.floatSides({ x: 0, y: 0 }, size, area), { down: true, left: true });
  assert.deepEqual(float.floatSides({ x: 600, y: 400 }, size, area), { down: false, left: false });

  let chosenMic = null;
  const devices = await load('chatCallDevices.js', `const el = () => ({}), CALL_ICONS = {}, getInputDevice = () => '', setInputDevice = id => { globalThis.__mic = id; },
    outputSupported = () => false, chooseOutput = () => {}, chosenOutput = () => '', callVolume = () => 1, setCallVolume = v => v;\n`);
  const d = (kind, deviceId, label, groupId) => ({ kind, deviceId, label, groupId });
  const all = [d('audioinput', 'default', 'Default - Headset microphone (0b0e:24c9)', 'g1'), d('audioinput', 'communications', 'Communications - Headset', 'g1'),
    d('audioinput', 'm1', 'Headset microphone (0b0e:24c9)', 'g1'), d('audioinput', 'm2', 'Laptop microphone', 'g2'),
    d('audiooutput', 'default', 'Default - Headphones', 'g1'), d('audiooutput', 's1', 'Headphones', 'g1'), d('audiooutput', 's2', '', 'g2'), d('videoinput', 'c1', 'Webcam', 'g3')];
  // With no saved choice the system's own device is the one in use; the "default" and "communications" doubles are not rows.
  assert.deepEqual(devices.deviceRows(all, 'audioinput', ''), [{ id: 'm1', label: 'Headset microphone', chosen: true }, { id: 'm2', label: 'Laptop microphone', chosen: false }]);
  assert.deepEqual(devices.deviceRows(all, 'audioinput', 'm2').map(r => r.chosen), [false, true]);
  // A saved device that is unplugged falls back to the system's.
  assert.deepEqual(devices.deviceRows(all, 'audioinput', 'gone').map(r => r.chosen), [true, false]);
  // A speaker with no name yet (the microphone was never allowed) still has a row.
  assert.deepEqual(devices.deviceRows(all, 'audiooutput', 's2'), [{ id: 's1', label: 'Headphones', chosen: false }, { id: 's2', label: 'Speaker 2', chosen: true }]);
  // Nothing listed at all: one row for the system's device, in use.
  assert.deepEqual(devices.deviceRows([], 'audioinput', ''), [{ id: '', label: 'System microphone', chosen: true }]);
  assert.deepEqual(devices.deviceRows(null, 'audiooutput', 'x'), [{ id: '', label: 'System speaker', chosen: true }]);
  // No "default" entry to learn the system's device from: a System row is the one in use.
  assert.deepEqual(devices.deviceRows([d('audioinput', 'm1', 'Headset', 'g1')], 'audioinput', '').map(r => [r.label, r.chosen]), [['System microphone', true], ['Headset', false]]);
  // A microphone chosen with no call on is still kept; a speaker cannot be chosen where the browser cannot route sound.
  const source = devices.localDevices(() => null);
  await source.chooseMic('m2'); assert.equal(globalThis.__mic, 'm2');
  assert.deepEqual(await source.speakers(), [{ id: '', label: 'System speaker', chosen: true }]);

  // The call volume: half until changed (David, 2026-12-17), kept on this device, held between 0 and 1, applied to every live voice.
  const store = new Map();
  globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
  const out = await load('callOutput.js');
  assert.equal(out.callVolume(), 0.5); assert.equal(out.DEFAULT_CALL_VOLUME, 0.5);
  const made = [];
  const context = { state: 'running', destination: { name: 'out' }, createGain() { const g = { context, gain: { value: 1 }, to: null, connect(n) { this.to = n; } }; made.push(g); return g; } };
  store.set('kairos:call-volume', '0.4');
  const node = out.volumeNode(context);
  assert.equal(node, made[0]); assert.equal(node.gain.value, 0.4); assert.equal(node.to, context.destination);
  assert.equal(out.setCallVolume(0.7), 0.7); assert.equal(node.gain.value, 0.7); assert.equal(out.callVolume(), 0.7);
  assert.equal(out.setCallVolume(5), 1); assert.equal(out.setCallVolume(-1), 0); assert.equal(out.setCallVolume('x'), 0); assert.equal(node.gain.value, 0);
  store.set('kairos:call-volume', 'loud'); assert.equal(out.callVolume(), 0.5, 'a broken saved value is the default (half)');
  // A closed voice is forgotten; a context that cannot make a gain plays straight through; nothing throws.
  context.state = 'closed'; out.setCallVolume(0.5); assert.equal(node.gain.value, 0);
  assert.deepEqual(out.volumeNode({ destination: 'plain' }), 'plain'); assert.equal(out.volumeNode(null), undefined);
  assert.equal(out.volumeNode({ destination: 'd', createGain() { throw new Error('no'); } }), 'd');
  console.log('test_chat_call_float.cjs passed');
})().catch(error => { console.error(error); process.exit(1); });
