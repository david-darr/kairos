// The floating call outside the app (electron/call-float-placement.js, electron/call-float.js, static/js/
// callFloatWindow.js, chatCall.js connectCallShell): where its window goes on one screen and on two, what the app's
// window may tell it, what it may ask, and when it shows. No Electron, no screen.
// Run: node scripts/test_call_float_placement.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const p = require('../electron/call-float-placement.js');

// call-float.js without its Electron-only requires: its pure parts.
const shell = (() => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'electron', 'call-float.js'), 'utf8');
  const module_ = { exports: {} };
  new Function('module', 'require', '__dirname', source)(module_, name => (name.startsWith('./') ? require('../electron/' + name.slice(2)) : require(name)), path.join(__dirname, '..', 'electron'));
  return module_.exports;
})();
const load = (name, head = '', edit = source => source) => import('data:text/javascript;base64,' + Buffer.from(head + edit(fs.readFileSync(path.join(__dirname, '..', 'static', 'js', name), 'utf8').replace(/^import .*$/gm, ''))).toString('base64'));

(async () => {
  const one = [{ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
  const two = [...one, { id: 2, workArea: { x: 1920, y: -200, width: 1280, height: 984 } }];
  // First place: bottom right of the main screen, 16 px from the edges of its work area (never under the taskbar).
  assert.deepEqual(p.rowPlace(null, one, 1), { x: 1920 - 230 - 16, y: 1040 - 40 - 16 });
  assert.deepEqual(p.rowPlace({ x: NaN, y: 3 }, two, 2), { x: 1920 + 1280 - 230 - 16, y: -200 + 984 - 40 - 16 }, 'no usable saved place: the main screen');
  // It stays exactly where it is dropped, on any screen.
  assert.deepEqual(p.rowPlace({ x: 400, y: 300 }, one, 1), { x: 400, y: 300 });
  assert.deepEqual(p.rowPlace({ x: 2500, y: 100 }, two, 1), { x: 2500, y: 100 });
  // Only kept fully on the screen it is on: past an edge, and on a screen that is no longer there.
  assert.deepEqual(p.rowPlace({ x: -80, y: -80 }, one, 1), { x: 0, y: 0 });
  assert.deepEqual(p.rowPlace({ x: 1900, y: 1035 }, one, 1), { x: 1690, y: 1000 });
  assert.deepEqual(p.rowPlace({ x: 2500, y: 100 }, one, 1), { x: 1690, y: 100 }, 'its screen was unplugged');
  assert.deepEqual(p.rowPlace({ x: 2000, y: -500 }, two, 1), { x: 2000, y: -200 }, 'above the second screen');
  // The row's own measured size is used when it is sane.
  assert.deepEqual(p.rowSize({ width: 226.4, height: 40 }), { width: 226, height: 40 }); assert.deepEqual(p.rowSize({ width: 9000 }), p.ROW); assert.deepEqual(p.rowSize(null), p.ROW);
  assert.deepEqual(p.rowPlace(null, one, 1, { width: 200, height: 40 }), { x: 1704, y: 984 });
  // Things open above the row and from its right edge; below near the top of its screen; from the left at its far left.
  assert.deepEqual(p.sidesFor({ x: 1674, y: 984 }, one, 1), { down: false, left: false });
  assert.deepEqual(p.sidesFor({ x: 1674, y: 100 }, one, 1), { down: true, left: false });
  assert.deepEqual(p.sidesFor({ x: 100, y: 500 }, one, 1), { down: false, left: true });
  assert.deepEqual(p.sidesFor({ x: 1930, y: -190 }, two, 1), { down: true, left: true }, 'measured from its own screen, not the main one');
  assert.deepEqual(p.sidesFor({ x: 2400, y: 300 }, two, 1), { down: false, left: false });
  // The window around the row: the row is in the corner on the side things do not open toward, 20 px in for its shadow.
  for (const [place, sides] of [[{ x: 1674, y: 984 }, { down: false, left: false }], [{ x: 0, y: 0 }, { down: true, left: true }], [{ x: 900, y: 10 }, { down: true, left: false }], [{ x: 10, y: 900 }, { down: false, left: true }]]) {
    const b = p.windowBounds(place, sides);
    assert.deepEqual([b.width, b.height], [480, 440]);
    assert.equal(sides.left ? place.x - b.x : b.x + b.width - (place.x + 230), 20, 'the row is 20 px from the window\'s side');
    assert.equal(sides.down ? place.y - b.y : b.y + b.height - (place.y + 40), 20, 'and 20 px from its top or bottom');
  }

  // What the app's window may say: only these fields and shapes.
  assert.deepEqual(shell.cleanState(null), { active: false, state: 'connecting', micMuted: false, voiceMuted: false, appearance: '' });
  assert.deepEqual(shell.cleanState({ active: true, state: 'speaking', micMuted: 1, voiceMuted: true, appearance: 'night', extra: '<script>' }),
    { active: true, state: 'speaking', micMuted: false, voiceMuted: true, appearance: 'night' });
  assert.equal(shell.cleanState({ active: 'yes', state: 'dancing', appearance: 'x" onload="' }).active, false);
  assert.equal(shell.cleanState({ state: 'dancing' }).state, 'connecting'); assert.equal(shell.cleanState({ appearance: 'x" onload="' }).appearance, '');
  assert.deepEqual(shell.cleanBubble({ who: 'kairos', text: '  Found it.  ' }), { who: 'kairos', text: 'Found it.' });
  assert.equal(shell.cleanBubble({ who: 'kairos', text: 'x'.repeat(5000) }).text.length, 600);
  for (const bad of [null, 'hi', { who: 'system', text: 'x' }, { who: 'you', text: '   ' }, { who: 'you', text: 5 }]) assert.equal(shell.cleanBubble(bad), null);
  // A turn key rides along when it is one; anything else is dropped, the line kept.
  assert.deepEqual(shell.cleanBubble({ who: 'you', text: 'Yes', turn: 'y12' }), { who: 'you', text: 'Yes', turn: 'y12' });
  for (const turn of ['x1', 'y', 'k1<script>', 7, 'y1234567890']) assert.deepEqual(shell.cleanBubble({ who: 'you', text: 'Yes', turn }), { who: 'you', text: 'Yes' });
  // What the floating window may ask: a fixed list, with one checked value.
  assert.deepEqual(shell.cleanAsk('toggleMic', { anything: 1 }), { name: 'toggleMic', value: null });
  assert.deepEqual(shell.cleanAsk('send', '  hello  '), { name: 'send', value: 'hello' }); assert.equal(shell.cleanAsk('send', '   '), null); assert.equal(shell.cleanAsk('send', 5), null);
  assert.equal(shell.cleanAsk('send', 'y'.repeat(9000)).value.length, 2000);
  assert.deepEqual(shell.cleanAsk('chooseMic', 'abc'), { name: 'chooseMic', value: 'abc' }); assert.equal(shell.cleanAsk('chooseSpeaker', { id: 1 }), null);
  assert.deepEqual(shell.cleanAsk('setVolume', 7), { name: 'setVolume', value: 1 }); assert.equal(shell.cleanAsk('setVolume', '0.5'), null); assert.equal(shell.cleanAsk('setVolume', NaN), null);
  for (const name of ['eval', 'openExternal', '', undefined, '__proto__']) assert.equal(shell.cleanAsk(name, 'x'), null);
  // When it shows: a call is on and the person is not looking at the app's window.
  const front = { visible: true, minimized: false, focused: true };
  assert.equal(shell.wanted({ active: true }, front), false, 'the app is in front: the call bar or the in-app floating call has it');
  assert.equal(shell.wanted({ active: true }, { ...front, focused: false }), true, 'another app in front');
  assert.equal(shell.wanted({ active: true }, { ...front, minimized: true }), true); assert.equal(shell.wanted({ active: true }, { ...front, visible: false }), true);
  assert.equal(shell.wanted({ active: false }, { ...front, minimized: true }), false, 'no call: never'); assert.equal(shell.wanted({ active: true }, null), false);
  // "Show calls in the notch" (2.4.0 Notch redesign): the notch has the call, so the floating call never shows.
  assert.equal(shell.wanted({ active: true }, { ...front, minimized: true }, true), false, 'in the notch: no floating call');
  assert.equal(shell.wanted({ active: true }, { ...front, minimized: true }, false), true);
  const fs = require('fs'), os = require('os'), path = require('path'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'call-notch-'));
  assert.deepEqual(shell.readSetting(path.join(dir, 'none.json')), { inNotch: false }, 'off until turned on');
  fs.writeFileSync(path.join(dir, 'a.json'), '{"inNotch":"yes"}'); assert.deepEqual(shell.readSetting(path.join(dir, 'a.json')), { inNotch: false }, 'only true turns it on');
  fs.writeFileSync(path.join(dir, 'b.json'), '{"inNotch":true}'); assert.deepEqual(shell.readSetting(path.join(dir, 'b.json')), { inNotch: true });
  fs.rmSync(dir, { recursive: true, force: true });

  // The floating window's page over its bridge: state in, asks out, bubbles whenever the window is shown (minimised or not).
  const win = await load('callFloatWindow.js', 'const mountCallFloat = () => ({});\n');
  const asks = [], handlers = {};
  const bridge = { ask: (name, value) => { asks.push([name, value]); return Promise.resolve(name === 'volume' ? 0.7 : name === 'mics' ? null : true); },
    onState: fn => { handlers.state = fn; }, onConfig: fn => { handlers.config = fn; }, onBubble: fn => { handlers.bubble = fn; }, onSides: fn => { handlers.sides = fn; },
    drag: (dx, dy) => asks.push(['drag', dx, dy]), drop: () => asks.push(['drop']) };
  const { adapter, mover, onShown } = win.windowAdapter(bridge, { state: { active: true, state: 'listening', micMuted: false, voiceMuted: false, appearance: 'night' }, sides: { down: false, left: false }, minimised: false });
  assert.equal(adapter.snapshot().line.state, 'listening');
  const seen = [], said = [], shown = [];
  adapter.subscribe(s => seen.push(s.line.state)); adapter.bubbles(b => said.push(b.text)); onShown(on => shown.push(on));
  handlers.state({ active: true, state: 'speaking', micMuted: false, voiceMuted: false, appearance: 'night' });
  assert.deepEqual(seen, ['speaking']); assert.equal(adapter.snapshot().line.state, 'speaking');
  handlers.bubble({ who: 'kairos', text: 'not shown: the window is not up yet' });
  handlers.config({ shown: true, minimised: false }); handlers.bubble({ who: 'kairos', text: 'Found it.' });
  handlers.config({ shown: true, minimised: true }); handlers.bubble({ who: 'you', text: 'Thanks.' });
  handlers.config({ shown: false, minimised: false }); handlers.bubble({ who: 'kairos', text: 'not shown: back in the app' });
  assert.deepEqual(said, ['Found it.', 'Thanks.'], 'the app only behind another window shows the talk too'); assert.deepEqual(shown, [true, true, false]);
  adapter.toggleMic(); adapter.toggleVoice(); adapter.hangup(); adapter.back(); assert.equal(adapter.send('hello'), true);
  assert.equal(await adapter.devices.volume(), 0.7); assert.deepEqual(await adapter.devices.mics(), [], 'no answer: an empty list');
  adapter.devices.chooseSpeaker('s2'); adapter.devices.setVolume(0.4); mover.drag(-30, 12); mover.drop();
  assert.deepEqual(asks, [['toggleMic', undefined], ['toggleVoice', undefined], ['hangup', undefined], ['back', undefined], ['send', 'hello'], ['volume', undefined], ['mics', undefined],
    ['chooseSpeaker', 's2'], ['setVolume', 0.4], ['drag', -30, 12], ['drop']]);
  let flipped = null; mover.onSides(next => { flipped = next; }); handlers.sides({ down: true, left: false });
  assert.deepEqual(flipped, { down: true, left: false }); assert.deepEqual(mover.sides(), { down: true, left: false });

  // The app's page: it publishes its call's state, and with no call on it leaves every ask alone (undefined).
  const listeners = {}, published = [], bubbles = [];
  const doc = { documentElement: { dataset: { appearance: 'night' } }, addEventListener: (name, fn) => { listeners[name] = fn; }, dispatchEvent() {} };
  globalThis.document = doc;
  const page = await load('chatCall.js', 'const spokenLines = () => ({}), paintMute = () => {}, workingWords = () => "", workStep = () => "", getInFlight = () => null, subscribe = () => () => {}, api = async () => ({}), el = () => ({}), toast = () => {}, agentCall = () => ({}), CALL_ICONS = {}, deviceMenus = () => ({}), localDevices = () => ({}), mountCallFloat = () => ({}), callSettingsCard = () => ({}), callSetting = name => globalThis.__setting?.[name] ?? true, callChoice = name => globalThis.__choice?.[name] ?? "", onCallSetting = () => {};\n',
    source => source.replace('let live = null;', 'let live = null; globalThis.__setLive = value => { live = value; };'));
  // The first place inside the page: under the header while another chat is on screen, else bottom right (null).
  const header = { getBoundingClientRect: () => ({ bottom: 48 }) };
  assert.equal(page.floatTop({ shown: 'b', own: 'a', header }), 56); assert.equal(page.floatTop({ shown: '', own: 'a', header }), null, 'Home, Settings, Studio: bottom right');
  assert.equal(page.floatTop({ shown: 'a', own: 'a', header }), null); assert.equal(page.floatTop({ shown: 'b', own: 'a', header: null }), 56);
  assert.doesNotMatch(fs.readFileSync('static/js/callFloatWindow.js', 'utf8'), /firstTop/, "the desktop app's own window keeps its place");
  let answer = null;
  page.connectCallShell({ publish: s => published.push(s), bubble: b => bubbles.push(b), onAsk: fn => { answer = fn; } }, doc);
  listeners['kairos:chat-call-state']({ detail: { active: true, state: 'speaking', micMuted: false, voiceMuted: true, hearing: 'private words', callId: 'k1' } });
  assert.deepEqual(published, [{ active: true, state: 'speaking', micMuted: false, voiceMuted: true, appearance: 'night' }], 'only the state: no words, no ids');
  listeners['kairos:chat-call-state']({ detail: { active: true, state: 'listening', micMuted: true } });
  assert.equal(published[1].state, 'muted');
  listeners['kairos:chat-call-reply']({ detail: { sessionId: 's', text: 'Found it.' } }); listeners['kairos:chat-call-reply']({ detail: { sessionId: 's', text: '' } });
  listeners['kairos:call-line']({ detail: { sessionId: 'another chat', message: { role: 'user', content: 'not this call' } } });
  assert.deepEqual(bubbles, [{ who: 'kairos', text: 'Found it.', turn: 'k1' }], 'a line of another chat is not this call\'s talk');
  // Your words while you say them (David, 2026-12-17): one turn, rewritten as it grows; muted or Kairos speaking says nothing.
  bubbles.length = 0;
  const hear = (hearing, extra = {}) => listeners['kairos:chat-call-state']({ detail: { active: true, state: 'listening', micMuted: false, hearing, ...extra } });
  hear('The product'); hear('The product page'); hear('The product page'); hear('secret', { micMuted: true }); hear('', {}); hear('still', { state: 'speaking' });
  assert.deepEqual(bubbles, [{ who: 'you', text: 'The product', turn: 'y1' }, { who: 'you', text: 'The product page', turn: 'y1' }], 'your words as they come, once each, in one turn');
  // The saved line replaces the words heard in the same turn; the words still showing after it are not a new turn.
  globalThis.__setLive({ sessionId: 's' });
  listeners['kairos:call-line']({ detail: { sessionId: 's', message: { role: 'user', content: 'The product page, please.' } } });
  hear('The product page');
  hear('Next one');
  assert.deepEqual(bubbles.slice(2).map(b => [b.text, b.turn]), [['The product page, please.', 'y1'], ['Next one', 'y2']], 'saved in place, then a new turn');
  globalThis.__setLive(null);
  // Kairos's reply grows in its own turn; a reply that does not continue the last one is a new turn.
  bubbles.length = 0;
  listeners['kairos:chat-call-reply']({ detail: { text: 'Found it. The page' } }); listeners['kairos:chat-call-reply']({ detail: { text: 'Found it. The page waits.' } });
  listeners['kairos:chat-call-reply']({ detail: { text: 'Okay, on it.' } });
  assert.deepEqual(bubbles.map(b => b.turn), ['k1', 'k1', 'k2'], 'a growing reply keeps its turn; the next reply gets its own');
  // "Fading bubbles when minimised" off: no bubbles at all, just the floating call (design chat, 2026-12-18).
  globalThis.__setting = { bubbles: false }; bubbles.length = 0;
  listeners['kairos:chat-call-reply']({ detail: { text: 'Not shown.' } }); hear('Not shown either');
  assert.deepEqual(bubbles, [], 'bubbles off: none sent'); globalThis.__setting = undefined;
  for (const name of ['toggleMic', 'hangup', 'send', 'mics', 'nonsense']) assert.equal(answer(name, 'x'), undefined, 'no call on in this page: the ask is left alone');
  console.log('test_call_float_placement.cjs passed');
})().catch(error => { console.error(error); process.exit(1); });
