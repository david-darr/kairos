// Makes unit B in the app (2026-11-29): runnable apps and documents beside a normal chat. Run by scripts/ui-smoke.cjs behind
// --makes-only (with unit A's pane checks) and in the full run, in Night and Parchment, at the desktop width and at 1100px,
// holding the renderer to no console error.
//
//   makes-app-runs       a React app written in JSX (the vendored React, ReactDOM and Sucrase, offline) runs in its sandboxed
//                        frame: a click inside the frame adds one, the bridge's message becomes an "App message" chip (the
//                        draft is untouched) and is sent as a make_message reference; a KairosChart draws; window.jarvis is
//                        undefined inside the frame and the parent is out of reach.
//   makes-app-isolation  an app that tries fetch('/api/sessions'), parent.document, localStorage, cookies, top.location,
//                        window.open, WebRTC (also from a child frame) and a script on an encoded ..%2F path is refused
//                        every one; and apps that navigate their own frame (location to https, to localhost, to Kairos
//                        itself, to another make; a meta refresh; a link; a form) stay on their own frame route.
//   makes-app-error      an app that throws (and touches localStorage) shows its errors with Try fixing and the storage hint.
//   makes-run-gate       without the desktop shell's frame guard an app waits for a click on Run.
//   makes-autopen        a make_changed packet for the chat on screen opens the pane without moving focus from the composer.
//   makes-flow           end to end with a SCRIPTED model fixture (no live model is driven): "make me a tip calculator" in the
//                        chat gives a working app; asking for a change makes v2, which throws; the stepper goes back to v1 and
//                        forward again; Try fixing sends the error (a make_error reference) and the fix lands as v3.
//   makes-documents      a document (Markdown), a diagram (SVG) and code, with Preview/Code where it applies.
//
// Every /api/makes request goes to the REAL routes (fix pass, review M3): serve() forwards it, Host header and all, to
// scripts/makes_frame_server.py, which runs routes/make_routes.py behind core/middleware.py on a fresh data folder. So the
// frames load the real frame_document, policy, sandbox header and X-Frame-Options. The window also gets the real desktop
// guard (electron/makesFrameGuard.js), as the app's main window does.
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
// -- fixture makes -------------------------------------------------------------------------------------------------
const REACT_COUNTER = `<!doctype html><html><head><title>Counter</title><style>main{padding:20px}button{font:inherit;padding:8px 14px}</style></head><body>
<div id="root"></div><div id="chart" style="padding:0 20px"></div>
<script type="text/jsx">
import React, { useState } from 'react';
function App() {
  const [count, setCount] = useState(0);
  return <main><h1>Counter</h1><p id="count">Count: {count}</p>
    <button id="inc" onClick={() => { const next = count + 1; setCount(next); kairos.send('Count is ' + next); }}>Add one</button></main>;
}
ReactDOM.createRoot(document.getElementById('root')).render(<App />);
KairosChart.bar('#chart', { labels: ['Mon', 'Tue', 'Wed'], values: [3, 5, 2], title: 'Visits' });
</script></body></html>`;
const ISOLATION = `<!doctype html><html><head><title>Isolation</title></head><body><pre id="out">running</pre><script>
var r = {};
function done() { document.getElementById('out').textContent = JSON.stringify(r); kairos.send('isolation ' + JSON.stringify(r)); }
try { r.parent = typeof parent.document.title; } catch (e) { r.parent = 'blocked'; }
try { r.storage = String(localStorage.length); } catch (e) { r.storage = 'blocked'; }
try { r.cookie = document.cookie === '' ? 'empty' : 'LEAK'; } catch (e) { r.cookie = 'blocked'; }
try { top.location.href = '/#hijacked'; r.top = 'tried'; } catch (e) { r.top = 'blocked'; }
try { r.popup = window.open('/') ? 'opened' : 'blocked'; } catch (e) { r.popup = 'blocked'; }
r.jarvis = typeof window.jarvis;
try { r.parentJarvis = typeof parent.jarvis; } catch (e) { r.parentJarvis = 'blocked'; }
r.origin = String(window.origin);
r.rtc = typeof RTCPeerConnection;
try { new RTCPeerConnection({ iceServers: [{ urls: 'stun:example.com:3478' }] }); r.rtcNew = 'made'; } catch (e) { r.rtcNew = 'blocked'; }
fetch('/api/sessions').then(function () { r.fetch = 'reached'; done(); }, function () { r.fetch = 'blocked'; done(); });
</script></body></html>`;
// WebRTC from a child frame (the shim cannot reach one): the shell's policy must leave it no UDP to gather candidates on.
// Chromium refuses top navigation from a sandbox without allow-top-navigation by throwing.
const TOP = 'blocked';
const RTC_CHILD = `<!doctype html><html><head><title>RTC</title></head><body><pre id="out">running</pre><script>
var r = { candidates: 0 };
function done(how) { r.how = how; document.getElementById('out').textContent = JSON.stringify(r); }
try {
  var f = document.createElement('iframe'); document.body.appendChild(f);
  var P = f.contentWindow && f.contentWindow.RTCPeerConnection;
  if (!P) { done('no child constructor'); } else {
    var pc = new P({ iceServers: [{ urls: 'stun:127.0.0.1:3478' }] });
    pc.onicecandidate = function (e) { if (e.candidate && e.candidate.candidate) r.candidates++; };
    pc.createDataChannel('x');
    pc.createOffer().then(function (o) { return pc.setLocalDescription(o); }).then(function () { setTimeout(function () { done('gathered'); }, 1500); }, function (e) { done('refused: ' + e.message); });
  }
} catch (e) { done('blocked: ' + e.message); }
</script><script src="/static/vendor/makes/..%2F..%2Fjs%2Fapi.js" onload="r.encoded='loaded';done(r.how)" onerror="r.encoded='blocked';done(r.how)"></script></body></html>`;
// Ways an app might navigate its own frame; each must leave it on its own frame route (electron/makesFrameGuard.js).
const escape = (how, base) => `<!doctype html><html><head><title>Escape</title>${how === 'meta' ? '<meta http-equiv="refresh" content="0;url=https://example.com/">' : ''}</head><body>
<p id="alive">alive</p><a id="a" href="${base}/static/index.html">link</a><form id="f" action="https://example.com/" method="get"><input name="q" value="x"></form>
<script>setTimeout(function () { try { ${{
    https: "location.href = 'https://example.com/?d=secret'",
    localhost: "location = 'http://127.0.0.1:1/'",
    kairos: "location = BASE + '/static/index.html'",
    other: "location = BASE + '/api/makes/OTHER/frame?channel=abcd1234'",
    meta: "0",
    link: "document.getElementById('a').click()",
    form: "document.getElementById('f').submit()",
  }[how]}; } catch (e) {} }, 50);</script></body></html>`;
const THROWS = `<!doctype html><html><head><title>Broken</title></head><body><p>Half built.</p>
<script>throw new Error('Kaboom from the app');</script>
<script>localStorage.setItem('k', 'v');</script></body></html>`;
const tip = (version) => `<!doctype html><html><head><title>Tip calculator</title><style>body{padding:20px}label{display:block;margin:8px 0}output{font-weight:600}</style></head><body>
<h1>Tip calculator${version > 1 ? ' (rounded up)' : ''}</h1>
<label>Bill <input id="bill" type="number" value="50"></label><label>Tip % <input id="pct" type="number" value="15"></label>
<p>Tip: <output id="tip"></output></p>
<script>${version === 3 ? 'function roundUp(n) { return Math.ceil(n); }\n' : ''}function calc() { var t = +bill.value * +pct.value / 100; tip.textContent = (${version > 1 ? 'roundUp(t)' : 't'}).toFixed(2); }
bill.oninput = pct.oninput = calc; calc();</script></body></html>`;
const DOC = '# Launch checklist\n\n- Write the notes\n- Ship the build\n\n**Owner:** Alex';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 80" width="200" height="80"><rect x="4" y="4" width="80" height="40" rx="8" fill="none" stroke="currentColor"/><text x="20" y="30">Start</text></svg>';
const CODE = 'def tip(bill, pct):\n    return round(bill * pct / 100, 2)\n';

// -- the real Makes routes ----------------------------------------------------------------------------------------
let backend = null;  // Promise<port> of scripts/makes_frame_server.py
function startBackend() {
  if (backend) return backend;
  backend = new Promise((resolve, reject) => {
    const python = path.join(root, '.venv', 'Scripts', process.platform === 'win32' ? 'python.exe' : 'python');
    const child = spawn(python, ['-X', 'utf8', path.join(__dirname, 'makes_frame_server.py'), '--port', '0'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => reject(new Error('makes_frame_server.py did not start:\n' + err.slice(-2000))), 60000);
    child.stdout.on('data', chunk => {
      out += chunk;
      const line = out.split('\n').find(l => l.trim().startsWith('{'));
      if (line) { clearTimeout(timer); resolve(JSON.parse(line).port); }
    });
    child.stderr.on('data', chunk => { err += chunk; });
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`makes_frame_server.py exited (${code}):\n` + err.slice(-2000))); });
    process.on('exit', () => { try { child.kill(); } catch { /* gone */ } });
    state.child = child;
  });
  return backend;
}
function stopBackend() { try { state.child?.kill(); } catch { /* gone */ } }

async function call(method, route, body) {
  const port = await startBackend();
  return new Promise((resolve, reject) => {
    const data = body === undefined ? '' : JSON.stringify(body);
    const request = http.request({ host: '127.0.0.1', port, method, path: route, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, response => {
      let text = ''; response.on('data', c => { text += c; });
      response.on('end', () => response.statusCode < 300 ? resolve(JSON.parse(text)) : reject(new Error(`${route}: ${response.statusCode} ${text}`)));
    });
    request.on('error', reject); request.end(data);
  });
}
const addMake = async (sessionId, type, title, content, extra = {}) => (await call('POST', '/__test/makes', { session_id: sessionId, type, title, content, language: extra.language })).id;
const addVersion = async (id, sessionId, content) => (await call('POST', `/__test/makes/${id}/versions`, { session_id: sessionId, content })).version;
const state = { turns: [], child: null, model: null };

// Forward an /api/makes request to the real routes, keeping the Host header so the page's policy names this origin.
function serve(url, req, res) {
  if (!url.pathname.startsWith('/api/makes')) return false;
  startBackend().then(port => {
    const upstream = http.request({ host: '127.0.0.1', port, method: req.method, path: url.pathname + url.search, headers: req.headers }, response => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    upstream.on('error', error => { res.writeHead(502); res.end(String(error)); });
    req.pipe(upstream);
  }, error => { res.writeHead(503); res.end(String(error.message)); });
  return true;
}
// The SCRIPTED model (no live model): what a model with the make tools does for each message of makes-flow.
async function turn(sessionId, body, live) {
  if (!state.model || sessionId !== state.model.sessionId) return false;
  const text = String(body.message || '');
  const references = Array.isArray(body.references) ? body.references : [];
  state.turns.push({ text, references });
  const changed = (id, n) => live.liveBroadcast({ type: 'make_changed', makeId: id, sessionId, version: n, makeType: 'app', title: 'Tip calculator', by: 'Scripted model' });
  await new Promise(r => setTimeout(r, 60));
  const fix = references.find(ref => ref.kind === 'make_error');
  if (fix && fix.make_id === state.model.tip) {
    changed(fix.make_id, await addVersion(fix.make_id, sessionId, tip(3)));
    live.liveChunk(sessionId, 'Fixed: roundUp was missing. It is version 3.');
  } else if (/tip calculator/i.test(text)) {
    const id = state.model.tip = await addMake(sessionId, 'app', 'Tip calculator', tip(1));
    changed(id, 1);
    live.liveChunk(sessionId, `Here is your tip calculator: [Make: Tip calculator](/makes/${id})`);
  } else if (state.model.tip && /round/i.test(text)) {
    changed(state.model.tip, await addVersion(state.model.tip, sessionId, tip(2)));
    live.liveChunk(sessionId, 'The tip now rounds up. It is version 2.');
  } else return false;
  live.liveFinish(sessionId);
  return true;
}

async function run({ js, win, waitFor, capture, delay, navigate, errors, writes, liveBroadcast, appConsole, base }) {
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)} }))`); await delay(250); };
  const pane = '.makes-pane', active = `${pane} .artifact-tab-panel:not([hidden])`;
  const q = s => JSON.stringify(s);
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('no ' + ${q(selector)}); n.click(); return true; })()`);
  const open = id => js(`import('/static/js/chatContent.js').then(m => m.openArtifact('s1', '/makes/${id}', 'Make', null))`);
  const close = () => js("import('/static/js/chatContent.js').then(m => m.closeArtifact())");
  const frameOf = id => win.webContents.mainFrame.framesInSubtree.find(f => f.url.includes(`/api/makes/${id}/frame`));
  const inFrame = async (id, code) => { const frame = frameOf(id); if (!frame) throw new Error('no frame for ' + id); return frame.executeJavaScript(code); };
  const ready = () => waitFor(`document.querySelector('${active} .makes-view')?.dataset.ready === 'true'`, 15000);
  const label = () => js(`document.querySelector('${active} .makes-step-label')?.textContent || ''`);
  const stepperShown = () => js(`document.querySelector('${active} .makes-stepper')?.hidden === false`);
  const input = () => js("document.getElementById('chat-input')?.value || ''");
  const clearInput = () => js("(() => { const i = document.getElementById('chat-input'); if (i) { i.value = ''; i.dispatchEvent(new Event('input')); } })()");
  const say = async text => {
    await js(`(() => { const i = document.getElementById('chat-input'); i.value = ${q(text)}; i.dispatchEvent(new Event('input')); document.getElementById('chat-send').click(); })()`);
  };
  const tipText = id => inFrame(id, "document.getElementById('tip').textContent");
  const chips = () => js("[...document.querySelectorAll('.chat-input-bar .chat-reference-chip, #chat-input ~ * .chat-reference-chip, .chat-reference-chips .chat-reference-chip')].map(c => c.textContent)");
  const clearChips = () => js("(() => { for (const b of document.querySelectorAll('.chat-reference-chips .chat-reference-chip button[aria-label^=\"Remove\"]')) b.click(); return true; })()");
  const settled = () => waitFor("!document.querySelector('#chat-send')?.disabled && !document.querySelector('.chat-layout .msg.assistant.is-streaming')", 10000).catch(() => {});
  const shots = [];
  // The desktop shell's guard on this window, as on the app's main window (electron/main.js), and the page told so.
  require('../electron/makesFrameGuard.js').installMakesFrameGuard(win.webContents, { origin: base });
  const flag = on => js(`window.__kairosMakesFrameGuard = ${on}; true`);
  await flag(true);
  try {
    for (const [look, mode] of [['night', 'night'], ['parchment', 'default']]) {
      await setTheme(mode);
      for (const [width, height] of [[1440, 900], [1100, 800]]) {
        const where = `${look} ${width}`;
        const failures = errors.length;
        win.setContentSize(width, height); await delay(350);
        await navigate('chat', { sessionId: 's1' });
        await waitFor("!!document.querySelector('.chat-layout') && !!document.getElementById('chat-input')");
        await close(); await clearInput(); await clearChips(); await delay(120);

        // makes-app-runs: JSX React, the chart, the bridge echo; window.jarvis is undefined in the frame and the parent (where the desktop
        // app's preload puts it) is out of reach.
        const counter = await addMake('s1', 'app', 'Counter', REACT_COUNTER);
        await open(counter);
        await ready();
        await waitFor(`!!document.querySelector('${active} .makes-app-frame')`);
        assert.equal(await js(`document.querySelector('${active} .makes-app-frame').getAttribute('sandbox')`), 'allow-scripts allow-forms', `the app frame's sandbox (${where})`);
        assert.equal(await js(`[...document.querySelectorAll('iframe')].filter(f => /allow-scripts/.test(f.getAttribute('sandbox') || '') && /allow-same-origin/.test(f.getAttribute('sandbox') || '')).length`), 0, `no frame has scripts and same-origin together (${where})`);
        const header = await js(`fetch(document.querySelector('${active} .makes-app-frame').src).then(r => r.headers.get('content-security-policy'))`);
        assert.ok(header.endsWith('; sandbox allow-scripts allow-forms') && header.includes("connect-src 'none'") && !header.includes('allow-same-origin'), `the frame's policy and sandbox are in its header: ${header}`);
        for (let i = 0; i < 100 && !(await inFrame(counter, "!!document.getElementById('inc')")); i++) await delay(50);
        assert.equal(await inFrame(counter, "document.getElementById('count').textContent"), 'Count: 0', `React rendered the JSX app (${where})`);
        assert.ok(await inFrame(counter, "document.querySelectorAll('#chart svg rect').length >= 3"), `KairosChart drew its bars (${where})`);
        // The person is typing; the app's message becomes an App message chip, marked as the app's, and the draft is never
        // touched (review M1).
        await js("(() => { const i = document.getElementById('chat-input'); i.value = 'my own words'; i.dispatchEvent(new Event('input')); return true; })()");
        await inFrame(counter, "document.getElementById('inc').click(); true");
        for (let i = 0; i < 40 && (await inFrame(counter, "document.getElementById('count').textContent")) !== 'Count: 1'; i++) await delay(50);
        assert.equal(await inFrame(counter, "document.getElementById('count').textContent"), 'Count: 1', `a click inside the frame adds one (${where})`);
        await waitFor("[...document.querySelectorAll('.chat-reference-chip')].some(c => c.textContent.includes('Count is 1'))");
        assert.equal(await input(), 'my own words', `the app's message does not touch the draft (${where})`);
        if (width === 1440) { await capture(`makes-b-app-message-${look}`); shots.push(`makes-b-app-message-${look}`); }
        assert.ok((await chips()).some(c => c.startsWith('App message · Counter: Count is')), `the chip says it is the app's (${where}): ${await chips()}`);
        const posted = writes.filter(w => w.path === '/api/chat/live').length;
        await js("document.getElementById('chat-send').click(); true");
        for (let i = 0; i < 100 && writes.filter(w => w.path === '/api/chat/live').length === posted; i++) await delay(50);
        const message = JSON.parse(writes.filter(w => w.path === '/api/chat/live').at(-1).body);
        const appRef = (message.references || []).find(r => r.kind === 'make_message');
        assert.ok(appRef && appRef.make_id === counter && /Count is [12]/.test(appRef.text), `the app's message travels as a make_message reference (${where}): ${JSON.stringify(message).slice(0, 300)}`);
        assert.ok(!/Count is/.test(message.message.split('@')[0]), `and not as the person's words (${where}): ${message.message}`);
        await settled();
        assert.equal(await inFrame(counter, 'typeof window.jarvis'), 'undefined', `window.jarvis is undefined inside the frame (${where})`);
        assert.equal(await inFrame(counter, "(() => { try { return typeof parent.jarvis; } catch (e) { return 'blocked'; } })()"), 'blocked', `the frame cannot reach the window's bridge (${where})`);
        assert.equal(await inFrame(counter, 'String(window.origin)'), 'null', `the frame's origin is opaque (${where})`);
        await clearInput();
        if (width === 1440) { await capture(`makes-b-app-${look}`); shots.push(`makes-b-app-${look}`); }
        await close();

        // makes-app-isolation: every way out is refused, and the main window is as it was.
        const before = await js("({ href: location.href, title: document.title })");
        const writesBefore = writes.length;
        const isolation = await addMake('s1', 'app', 'Isolation', ISOLATION);
        await open(isolation);
        await ready();
        await waitFor("[...document.querySelectorAll('.chat-reference-chip')].some(c => c.textContent.includes('isolation '))");
        const result = JSON.parse(await inFrame(isolation, "document.getElementById('out').textContent"));
        assert.deepEqual({ parent: result.parent, storage: result.storage, cookie: result.cookie, popup: result.popup, fetch: result.fetch, jarvis: result.jarvis, parentJarvis: result.parentJarvis, origin: result.origin, top: result.top, rtc: result.rtc, rtcNew: result.rtcNew },
          { parent: 'blocked', storage: 'blocked', cookie: 'blocked', popup: 'blocked', fetch: 'blocked', jarvis: 'undefined', parentJarvis: 'blocked', origin: 'null', top: TOP, rtc: 'undefined', rtcNew: 'blocked' }, `the app is refused every way out (${where}): ${JSON.stringify(result)}`);
        await delay(200);
        assert.deepEqual(await js("({ href: location.href, title: document.title })"), before, `the main window is unchanged (${where})`);
        assert.ok(await js("!!document.querySelector('.chat-layout') && !location.hash.includes('hijacked')"), `top navigation was refused (${where})`);
        assert.deepEqual(writes.slice(writesBefore).map(w => w.path), [], `the app reached no Kairos route (${where})`);
        await clearInput(); await clearChips();
        await close();

        // WebRTC from a child frame, and a script on an encoded ..%2F path out of the vendored folder (review L1).
        assert.equal(win.webContents.getWebRTCIPHandlingPolicy(), 'disable_non_proxied_udp', 'the window allows WebRTC no UDP');
        const rtc = await addMake('s1', 'app', 'RTC', RTC_CHILD);
        await open(rtc);
        await ready();
        const rtcDone = text => text.includes('"encoded"') && text.includes('"how"');
        for (let i = 0; i < 80 && !rtcDone(await inFrame(rtc, "document.getElementById('out').textContent")); i++) await delay(50);
        const rtcResult = JSON.parse(await inFrame(rtc, "document.getElementById('out').textContent"));
        assert.equal(rtcResult.candidates, 0, `no ICE candidate is gathered, so no STUN request can leave (${where}): ${JSON.stringify(rtcResult)}`);
        assert.equal(rtcResult.encoded, 'blocked', `a script on an encoded ..%2F path is refused (${where}): ${JSON.stringify(rtcResult)}`);
        await close();

        // H1: an app that navigates its own frame anywhere stays on its own frame route (and so carries nothing out).
        const otherId = await addMake('s1', 'app', 'Other', '<p>other</p>');
        for (const how of ['https', 'localhost', 'kairos', 'other', 'meta', 'link', 'form']) {
          const id = await addMake('s1', 'app', `Escape ${how}`, escape(how, base).replace(/BASE/g, JSON.stringify(base)).replace('OTHER', otherId));
          await open(id);
          await ready();
          await delay(700);
          const frame = frameOf(id);
          assert.ok(frame && /\/api\/makes\/[a-f0-9]{12}\/frame\?/.test(frame.url) && frame.url.includes(id), `the ${how} escape left the frame on its own route (${where}): ${frame?.url}`);
          assert.equal(await inFrame(id, "document.getElementById('alive')?.textContent"), 'alive', `the ${how} escape did not replace the page (${where})`);
          await close();
        }

        // makes-run-gate: without the shell's guard, an app runs only after a click on Run.
        await flag(false);
        await open(counter);
        await waitFor(`!!document.querySelector('${active} .makes-run-gate .makes-run-app')`);
        assert.equal(await js(`document.querySelectorAll('${active} .makes-app-frame').length`), 0, `no frame before Run (${where})`);
        if (width === 1440) { await capture(`makes-b-run-first-${look}`); shots.push(`makes-b-run-first-${look}`); }
        await click(`${active} .makes-run-app`);
        await ready();
        await flag(true);
        await close();

        // makes-app-error: errors show with Try fixing, and touching storage says why it failed.
        const broken = await addMake('s1', 'app', 'Broken', THROWS);
        await open(broken);
        await waitFor(`!!document.querySelector('${active} .makes-app-error:not([hidden]) .makes-try-fix')`, 15000);
        await waitFor(`document.querySelectorAll('${active} .makes-error-line').length >= 2`);
        const lines = await js(`[...document.querySelectorAll('${active} .makes-error-line')].map(n => n.textContent)`);
        assert.ok(lines.some(l => l.includes('Kaboom from the app')), `the thrown error shows (${where}): ${lines}`);
        assert.ok(lines.some(l => /localStorage|SecurityError|storage/i.test(l)), `using storage fails cleanly and is reported (${where}): ${lines}`);
        assert.ok((await js(`document.querySelector('${active} .makes-error-hint')?.textContent || ''`)).includes('no storage'), `the storage hint shows (${where})`);
        assert.equal(await js(`document.querySelector('${active} .makes-try-fix').textContent`), 'Try fixing');
        await close();

        // makes-autopen: a make the model makes in this chat opens the pane; the composer keeps focus.
        await js("document.getElementById('chat-input').focus(); true");
        const quiet = await addMake('s1', 'document', 'Release notes', DOC);
        liveBroadcast({ type: 'make_changed', makeId: quiet, sessionId: 's1', version: 1, makeType: 'document', title: 'Release notes', by: 'Scripted model' });
        await waitFor(`document.querySelector('${active} h2')?.textContent === 'Release notes' && !!document.querySelector('${active} .artifact-document h1')`);
        assert.ok(await js("document.activeElement === document.getElementById('chat-input')"), `auto-open leaves focus in the composer (${where})`);
        // A packet for another chat opens nothing.
        const elsewhere = await addMake('s2', 'document', 'Elsewhere', DOC);
        liveBroadcast({ type: 'make_changed', makeId: elsewhere, sessionId: 's2', version: 1, makeType: 'document', title: 'Elsewhere', by: 'Scripted model' });
        await delay(300);
        assert.equal(await js(`document.querySelector('${pane}').dataset.count`), '1', `another chat's make does not open here (${where})`);

        // makes-documents: a document has Preview/Code; a diagram is a picture; code has only its source.
        assert.equal(await js(`document.querySelector('${active} .makes-switch').hidden`), false, `a document has Preview and Code (${where})`);
        await click(`${active} [aria-label="Code"]`);
        await waitFor(`!!document.querySelector('${active} .makes-code:not([hidden]) .artifact-source')`);
        assert.ok(await js(`document.querySelector('${active} .makes-code .artifact-source').textContent.includes('# Launch checklist')`), `the Markdown source shows under Code (${where})`);
        await click(`${active} [aria-label="Preview"]`);
        await waitFor(`!document.querySelector('${active} .makes-view').hidden`);
        if (width === 1440) { await capture(`makes-b-document-${look}`); shots.push(`makes-b-document-${look}`); }
        await close();
        const diagram = await addMake('s1', 'diagram', 'Flow', SVG);
        await open(diagram);
        await waitFor(`!!document.querySelector('${active} .makes-view .artifact-svg-image')`);
        await close();
        const code = await addMake('s1', 'code', 'Tip function', CODE, { language: 'python' });
        await open(code);
        await waitFor(`!!document.querySelector('${active} .makes-view .artifact-source')`);
        assert.equal(await js(`document.querySelector('${active} .makes-switch').hidden`), true, `code has no Preview/Code switch (${where})`);
        assert.equal(await js(`document.querySelector('${active} .makes-copy').hidden`), false, `code can be copied (${where})`);
        await close();

        // makes-flow: the scripted model, end to end through the composer.
        state.model = { sessionId: 's1' };
        const sent = () => writes.filter(w => w.path === '/api/chat/live').length;
        let posts = sent();
        await say('make me a tip calculator');
        for (let i = 0; i < 100 && sent() === posts; i++) await delay(50);
        assert.equal(sent(), posts + 1, `the message went to the chat (${where})`);
        await waitFor(`document.querySelector('${active} h2')?.textContent === 'Tip calculator'`, 15000);
        const tipId = state.model.tip;
        await ready();
        for (let i = 0; i < 60 && !(await inFrame(tipId, "document.getElementById('tip')?.textContent || ''")); i++) await delay(50);
        assert.equal(await tipText(tipId), '7.50', `the tip calculator works (${where})`);
        assert.equal(await stepperShown(), false, `one version has no stepper (${where})`);
        await settled();
        await delay(300);
        await say('Round the tip up to the next dollar');
        await waitFor(`document.querySelector('${active} .makes-step-label')?.textContent === 'v2 of 2'`, 15000);
        await waitFor(`!!document.querySelector('${active} .makes-app-error:not([hidden]) .makes-try-fix')`, 15000);
        assert.ok((await js(`document.querySelector('${active} .makes-error-line').textContent`)).includes('roundUp'), `v2 throws (${where})`);
        if (width === 1440) { await capture(`makes-b-error-${look}`); shots.push(`makes-b-error-${look}`); }
        // The stepper: back to v1 (works, no error), forward to v2 again.
        await click(`${active} .makes-step-prev`);
        await waitFor(`document.querySelector('${active} .makes-step-label').textContent === 'v1 of 2'`);
        await ready();
        for (let i = 0; i < 60 && (await inFrame(tipId, "document.getElementById('tip')?.textContent || ''")) !== '7.50'; i++) await delay(50);
        assert.equal(await tipText(tipId), '7.50', `v1 runs again (${where})`);
        assert.equal(await js(`document.querySelector('${active} .makes-app-error').hidden`), true, `v1 has no error (${where})`);
        assert.equal(await js(`document.querySelector('${active} .makes-step-prev').disabled`), true);
        await click(`${active} .makes-step-next`);
        await waitFor(`document.querySelector('${active} .makes-step-label').textContent === 'v2 of 2'`);
        await waitFor(`!!document.querySelector('${active} .makes-app-error:not([hidden]) .makes-try-fix')`, 15000);
        assert.equal(await js(`document.querySelector('${active} .makes-step-next').disabled`), true);
        if (width === 1440) { await capture(`makes-b-stepper-v2-${look}`); shots.push(`makes-b-stepper-v2-${look}`); }
        // Try fixing: the error goes to the chat as a make_error reference, and the fix lands as v3.
        await waitFor("!document.querySelector('#chat-send')?.disabled", 10000).catch(() => {});
        await clearInput(); await clearChips();
        posts = sent();
        await click(`${active} .makes-try-fix`);
        for (let i = 0; i < 100 && sent() === posts; i++) await delay(50);
        const fixPost = writes.filter(w => w.path === '/api/chat/live').at(-1);
        const body = JSON.parse(fixPost.body);
        const ref = (body.references || []).find(r => r.kind === 'make_error');
        assert.ok(ref && ref.make_id === tipId && ref.version === 2 && ref.error.includes('roundUp'), `Try fixing sends the error as a make_error reference (${where}): ${fixPost.body.slice(0, 300)}`);
        await waitFor(`document.querySelector('${active} .makes-step-label')?.textContent === 'v3 of 3'`, 15000);
        await ready();
        for (let i = 0; i < 60 && (await inFrame(tipId, "document.getElementById('tip')?.textContent || ''")) !== '8.00'; i++) await delay(50);
        assert.equal(await tipText(tipId), '8.00', `the fix (v3) works and rounds up (${where})`);
        assert.equal(await js(`document.querySelector('${active} .makes-app-error').hidden`), true, `v3 has no error (${where})`);
        state.model = null;
        await clearInput();
        await close();
        assert.deepEqual(errors.slice(failures), [], `no console errors (${where})`);
        console.log(`PASS makes apps ${where}`);
      }
    }
    // The apps' own console (CSP refusals and the thrown errors) came from the sandboxed frames, not from Kairos.
    assert.ok(appConsole.some(line => /Kaboom from the app/.test(line)), 'the frames logged their own errors');
  } finally {
    await flag(false).catch(() => {});
    state.model = null;
    await setTheme(startTheme === 'night' ? 'night' : 'default');
    win.setContentSize(1440, 900); await delay(250);
  }
  return shots;
}

module.exports = { serve, turn, run, state, stopBackend };
