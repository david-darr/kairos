// The desktop shell's guard on an app's frame (electron/makesFrameGuard.js, Makes unit B fix pass, review H1).
// Run: node scripts/test_makes_frame_guard.cjs   (scripts/test_chat_makes.py runs it too)
const assert = require('node:assert/strict');
const { makeFrameId, enclosingMake, allowed, installMakesFrameGuard } = require('../electron/makesFrameGuard.js');

const origin = 'http://127.0.0.1:8420';
const id = 'a1b2c3d4e5f6', other = 'f6e5d4c3b2a1';
const route = (make, rest = '?v=1&channel=abcd1234') => `${origin}/api/makes/${make}/frame${rest}`;

assert.equal(makeFrameId(route(id), origin), id);
assert.equal(makeFrameId(`http://127.0.0.1:9999/api/makes/${id}/frame`, origin), null, 'another origin is not the frame route');
assert.equal(makeFrameId(`${origin}/api/makes/${id}/frame/x`, origin), null);
assert.equal(makeFrameId('not a url', origin), null);

// An app's frame goes only to its own route; any other frame is not the guard's business.
assert.equal(allowed(id, route(id, '?v=2&channel=zzzz9999'), origin), true, 'a reload or another version of the same make');
for (const target of ['https://example.com/?d=secret', 'http://127.0.0.1:1/', `${origin}/static/index.html`, `${origin}/api/sessions`,
  route(other), 'about:blank', 'data:text/html,hi', 'javascript:alert(1)', `http://localhost:8420/api/makes/${id}/frame`]) {
  assert.equal(allowed(id, target, origin), false, `refused: ${target}`);
}
assert.equal(allowed(null, 'https://example.com/', origin), true, 'the side browser fallback and previews are untouched');

// A frame inside an app's frame belongs to that app too.
const appFrame = { url: route(id), parent: { url: `${origin}/`, parent: null } };
const child = { url: 'about:blank', parent: appFrame };
assert.equal(enclosingMake(child, origin), id);
assert.equal(enclosingMake({ url: '', parent: { url: `${origin}/`, parent: null } }, origin), null, 'a new frame in the page is not an app yet');

// Installed: will-frame-navigate and will-redirect are refused for an app's frame; WebRTC gets no plain UDP.
const handlers = {}; let policy = null;
installMakesFrameGuard({ on: (name, fn) => { handlers[name] = fn; }, setWebRTCIPHandlingPolicy: value => { policy = value; } }, { origin });
assert.equal(policy, 'disable_non_proxied_udp');
for (const name of ['will-frame-navigate', 'will-redirect']) {
  let prevented = false;
  handlers[name]({ frame: appFrame, isMainFrame: false, url: 'https://example.com/', preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true, `${name} refuses an app leaving its route`);
  prevented = false;
  handlers[name]({ frame: { url: '', parent: { url: `${origin}/`, parent: null } }, isMainFrame: false, url: route(id), preventDefault: () => { prevented = true; } });
  assert.equal(prevented, false, `${name} lets the pane open an app's frame`);
  handlers[name]({ frame: { url: `${origin}/`, parent: null }, isMainFrame: true, url: 'https://example.com/', preventDefault: () => { prevented = true; } });
  assert.equal(prevented, false, `${name} leaves the main frame to main.js's own rule`);
}
console.log('PASS: makes frame guard');
