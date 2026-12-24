// The desktop shell's host for an app a chat made (electron/makesFrameGuard.js; Makes unit B fix passes, reviews H1, N1, N6).
// Run: node scripts/test_makes_frame_guard.cjs   (scripts/test_chat_makes.py runs it too)
// Pure parts and fakes only: scripts/makes-app-checks.cjs proves the same in a real Electron window (makes-app-webrtc).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const guard = require('../electron/makesFrameGuard.js');
const { makeFrameId, enclosingMake, allowed, installMakesFrameGuard, guestRequestAllowed, proxyConfig, guardGuest, guestPreferences, attachCheck, PARTITION, GUEST_PRELOAD } = guard;

const origin = 'http://127.0.0.1:8420';
const id = 'a1b2c3d4e5f6', other = 'f6e5d4c3b2a1';
const route = (make, rest = '?v=1&channel=abcd1234') => `${origin}/api/makes/${make}/frame${rest}`;

assert.equal(makeFrameId(route(id), origin), id);
assert.equal(makeFrameId(`http://127.0.0.1:9999/api/makes/${id}/frame`, origin), null, 'another origin is not the frame route');
assert.equal(makeFrameId(`${origin}/api/makes/${id}/frame/x`, origin), null);
assert.equal(makeFrameId(`http://user:pw@127.0.0.1:8420/api/makes/${id}/frame`, origin), null, 'no credentials in the address');
assert.equal(makeFrameId('not a url', origin), null);

// An app's frame goes only to its own route; any other frame is not the guard's business.
assert.equal(allowed(id, route(id, '?v=2&channel=zzzz9999'), origin), true, 'a reload or another version of the same make');
const away = ['https://example.com/?d=secret', 'http://127.0.0.1:1/', `${origin}/static/index.html`, `${origin}/api/sessions`,
  route(other), 'about:blank', 'about:srcdoc', 'data:text/html,hi', 'blob:http://127.0.0.1:8420/x', 'javascript:alert(1)', `http://localhost:8420/api/makes/${id}/frame`];
for (const target of away) assert.equal(allowed(id, target, origin), false, `refused: ${target}`);
assert.equal(allowed(null, 'https://example.com/', origin), true, 'the side browser fallback and previews are untouched');

// A frame inside an app's frame belongs to that app too.
const appFrame = { url: route(id), parent: { url: `${origin}/`, parent: null } };
const child = { url: 'about:srcdoc', parent: appFrame };
assert.equal(enclosingMake(child, origin), id);
assert.equal(enclosingMake({ url: '', parent: { url: `${origin}/`, parent: null } }, origin), null, 'a new frame in the page is not an app yet');

// On a Kairos window: will-frame-navigate and will-redirect are refused for an app's frame; WebRTC gets no plain UDP.
const fakeContents = () => { const handlers = {}; const out = { handlers, policy: null, openHandler: null, url: '' };
  Object.assign(out, { on: (name, fn) => { handlers[name] = fn; }, setWebRTCIPHandlingPolicy: value => { out.policy = value; },
    setWindowOpenHandler: fn => { out.openHandler = fn; }, getURL: () => out.url }); return out; };
const windowContents = fakeContents();
installMakesFrameGuard(windowContents, { origin });
assert.equal(windowContents.policy, 'disable_non_proxied_udp');
const fire = (contents, name, details) => { let prevented = false; contents.handlers[name]({ ...details, preventDefault: () => { prevented = true; } }); return prevented; };
for (const name of ['will-frame-navigate', 'will-redirect']) {
  assert.equal(fire(windowContents, name, { frame: appFrame, isMainFrame: false, url: 'https://example.com/' }), true, `${name} refuses an app leaving its route`);
  assert.equal(fire(windowContents, name, { frame: { url: '', parent: { url: `${origin}/`, parent: null } }, isMainFrame: false, url: route(id) }), false, `${name} lets the pane open an app's frame`);
  assert.equal(fire(windowContents, name, { frame: { url: `${origin}/`, parent: null }, isMainFrame: true, url: 'https://example.com/' }), false, `${name} leaves the main frame to main.js's own rule`);
}

// -- the make guests (review N1) ------------------------------------------------------------------------------------
// Requests: only the frame route (GET) and the vendored scripts, on Kairos's origin, nothing encoded.
assert.equal(guestRequestAllowed({ url: route(id), method: 'GET' }, origin), true);
assert.equal(guestRequestAllowed({ url: `${origin}/static/vendor/makes/react.production.min.js`, method: 'GET' }, origin), true);
for (const [url, method] of [[route(id), 'POST'], [`${origin}/api/sessions`, 'GET'], [`${origin}/static/vendor/makes/..%2F..%2Fjs%2Fapi.js`, 'GET'],
  [`${origin}/static/js/api.js`, 'GET'], ['https://example.com/', 'GET'], ['http://127.0.0.1:11434/api/tags', 'GET'], [`http://localhost:8420/api/makes/${id}/frame`, 'GET']]) {
  assert.equal(guestRequestAllowed({ url, method }, origin), false, `a guest may not request ${method} ${url}`);
}
// The proxy: everything into the dead end but plain http to Kairos itself; no implicit loopback bypass.
assert.deepEqual(proxyConfig(origin, 5555), { mode: 'fixed_servers', proxyRules: '127.0.0.1:5555', proxyBypassRules: '<-loopback>;http://127.0.0.1:8420' });

// A guest's frames, its main frame included, go only to the make they show; popups and nested webviews are refused.
const guest = fakeContents();
guardGuest(guest, origin);
assert.equal(guest.policy, 'disable_non_proxied_udp');
assert.deepEqual(guest.openHandler({ url: 'https://example.com/' }), { action: 'deny' });
assert.equal(fire(guest, 'will-attach-webview', {}), true, 'a guest cannot attach a webview of its own');
const top = { url: route(id), parent: null };
for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
  for (const target of away) assert.equal(fire(guest, name, { frame: top, isMainFrame: true, url: target }), true, `${name}: a guest refuses ${target}`);
  assert.equal(fire(guest, name, { frame: { url: 'about:srcdoc', parent: top }, isMainFrame: false, url: 'https://example.com/' }), true, `${name}: a guest's child frame stays too`);
  assert.equal(fire(guest, name, { frame: top, isMainFrame: true, url: route(id, '?v=2&channel=zzzz9999') }), false, `${name}: another version of its own make`);
}

// An app that leaves the moment it loads does so before Electron knows its frame's address (2026-12-22): refused all the same.
const early = { url: '', parent: null };
for (const target of [...away, route(other)]) assert.equal(fire(guest, 'will-navigate', { frame: early, isMainFrame: true, url: target }), true, `an early leave is refused: ${target}`);
{
  const page = fakeContents(); installMakesFrameGuard(page, { origin });
  const inPage = { url: '', frameTreeNodeId: 7, parent: { url: `${origin}/`, parent: null } };
  assert.equal(fire(page, 'will-frame-navigate', { frame: inPage, isMainFrame: false, url: route(id) }), false, 'the pane loads the app');
  for (const target of away) assert.equal(fire(page, 'will-frame-navigate', { frame: inPage, isMainFrame: false, url: target }), true, `an early leave in a window is refused: ${target}`);
  assert.equal(fire(page, 'will-frame-navigate', { frame: { ...inPage, frameTreeNodeId: 8 }, isMainFrame: false, url: 'https://example.com/' }), false, 'another frame is untouched');
}

// Attaching: only in the partition, only for a make's frame route; the preferences are forced, whatever was asked.
const attach = attachCheck(origin);
const prefs = { preload: 'C:/evil.js', nodeIntegration: true, contextIsolation: false, sandbox: false, webviewTag: true, partition: 'persist:x',
  additionalArguments: ['--blink-settings=dnsPrefetchingEnabled=true'] };
assert.equal(fire({ handlers: { a: (event) => attach(event, prefs, { partition: PARTITION, src: route(id) }) } }, 'a', {}), false);
assert.deepEqual(prefs, guestPreferences({}));
assert.equal(prefs.preload, GUEST_PRELOAD);
assert.ok(prefs.sandbox && prefs.contextIsolation && !prefs.nodeIntegration && !prefs.webviewTag && prefs.nodeIntegrationInSubFrames && prefs.partition === PARTITION);
// R1: the guest's renderers get no DNS prefetch, whatever arguments the page asked for (makes-app-dns proves it with the net log).
assert.deepEqual(prefs.additionalArguments, ['--blink-settings=dnsPrefetchingEnabled=false']);
assert.deepEqual(guard.GUEST_ARGUMENTS, ['--blink-settings=dnsPrefetchingEnabled=false']);
for (const params of [{ partition: 'persist:other', src: route(id) }, { partition: PARTITION, src: 'https://example.com/' }, { partition: PARTITION, src: `${origin}/` }, {}]) {
  assert.equal(fire({ handlers: { a: (event) => attach(event, {}, params) } }, 'a', {}), true, `refused: ${JSON.stringify(params)}`);
}

// The guest preload removes WebRTC in every frame (it runs in subframes), and exposes the bridge only in the make's page.
const preload = fs.readFileSync(GUEST_PRELOAD, 'utf8');
assert.ok(preload.includes("'RTCPeerConnection'") && preload.includes('executeInMainWorld') && /if \(process\.isMainFrame\)/.test(preload));
assert.ok(!/require\('(?!electron')/.test(preload), 'the guest preload requires nothing but electron');
assert.equal(path.dirname(GUEST_PRELOAD), path.resolve(__dirname, '..', 'electron'));
console.log('PASS: makes frame guard');
