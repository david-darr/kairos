// Sharing your screen in a Kip or bot call (2.4.0 audit row 28, client half). Plain node with fakes for the browser.
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const m = await import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync('static/js/callScreenShare.js', 'utf8')).toString('base64'));
  assert.deepEqual(m.frameSize(2560, 1440), { width: 1280, height: 720 }, 'never wider than 1280');
  assert.deepEqual(m.frameSize(800, 600), { width: 800, height: 600 }); assert.deepEqual(m.frameSize(0, 0), { width: 1, height: 1 });
  assert.equal(m.supported({ mediaDevices: { getDisplayMedia() {} } }), true); assert.equal(m.supported({}), false);
  assert.equal(await m.stillFrame({}, { draw: async () => 'data:image/jpeg;base64,AAAA' }), 'data:image/jpeg;base64,AAAA');
  assert.equal(await m.stillFrame({}, { draw: async () => 'javascript:x' }), null); assert.equal(await m.stillFrame({}, { draw: async () => { throw new Error('x'); } }), null);
  const calls = [], request = async (path, init) => { calls.push([init?.method || 'GET', path, init?.body && JSON.parse(init.body)]); return {}; };
  const track = { stopped: false, stop() { this.stopped = true; }, addEventListener(n, f) { this.ended = f; } };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  const share = m.createScreenShare({ request, callId: () => 'c1', display: async () => stream, draw: async () => 'data:image/jpeg;base64,FRAME' });
  const seen = []; share.onChange(on => seen.push(on));
  assert.equal(share.isOn(), false);
  assert.equal(await share.start(), true); assert.equal(share.isOn(), true); assert.deepEqual(seen, [true]);
  assert.deepEqual(calls[0], ['POST', '/api/agent-calls/c1/screen', { frame: 'data:image/jpeg;base64,FRAME' }]);
  await share.beforeTurn(); assert.equal(calls.length, 2, 'a fresh frame goes before each turn');
  await share.stop(); assert.equal(track.stopped, true); assert.equal(share.isOn(), false); assert.deepEqual(calls.at(-1), ['DELETE', '/api/agent-calls/c1/screen', undefined]); assert.deepEqual(seen, [true, false]);
  const before = calls.length; assert.equal(await share.beforeTurn(), false); assert.equal(calls.length, before, 'nothing is sent when not sharing');
  // The browser's own Stop sharing bar ends it here too.
  const track2 = { stop() {}, addEventListener(n, f) { this.ended = f; } }; const two = m.createScreenShare({ request, callId: () => 'c1', display: async () => ({ getTracks: () => [track2], getVideoTracks: () => [track2] }), draw: async () => 'data:image/png;base64,B' });
  await two.start(); assert.equal(two.isOn(), true); track2.ended(); await new Promise(r => setImmediate(r)); assert.equal(two.isOn(), false);
  // A cancelled picker is not an error.
  const none = m.createScreenShare({ request, callId: () => 'c1', display: async () => { throw new Error('NotAllowedError'); } }); assert.equal(await none.start(), false); assert.equal(none.isOn(), false);
  // No frame is sent after the call is gone.
  const gone = m.createScreenShare({ request, callId: () => '', display: async () => stream, draw: async () => 'data:image/png;base64,B' }); const n = calls.length; await gone.start(); assert.equal(calls.length, n);
  const screen = fs.readFileSync('static/js/agentCall.js', 'utf8');
  for (const p of [/createScreenShare\(\{ request: api/, /screenShare\.beforeTurn\(\)/, /screenShare\?\.stop\(\{ tell: false \}\)/, /call_screen_share/, /!room && !isCloud\(\)/, /screen: screenControls/, /sharing: screenShare\?\.isOn\(\)/]) assert.match(screen, p);
  const kip = fs.readFileSync('static/js/kipCall.js', 'utf8');
  for (const p of [/Sharing your screen/, /Stop sharing/, /is-sharing/, /controls\(\)\?\.screen/]) assert.match(kip, p);
  // A Chats call: the share key, the Sharing pill with Stop sharing, and a gold dot on the floating light; no second core.
  const chat = fs.readFileSync('static/js/chatCall.js', 'utf8');
  for (const p of [/Share your screen/, /Sharing your screen/, /Stop sharing/, /controls\.screen/, /is-sharing/]) assert.match(chat, p);
  assert.doesNotMatch(chat, /createScreenShare|getDisplayMedia/, 'the Chats call uses the one shared core through controls.screen');
  assert.match(fs.readFileSync('static/js/chatCallFloat.js', 'utf8'), /is-sharing/);
  assert.match(fs.readFileSync('static/css/chat-call.css', 'utf8'), /\.chat-call-float\.is-sharing/);
  console.log('call screen share: ok');
})().catch(e => { console.error(e); process.exit(1); });
