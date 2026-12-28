// Makes unit B in the app (2026-11-29): runnable apps and documents beside a normal chat. Run by scripts/ui-smoke.cjs behind
// --makes-only (with unit A's pane checks) and in the full run, in Night and Parchment, at the desktop width and at 1100px,
// holding the renderer to no console error.
//
//   makes-app-runs       a React app written in JSX (the vendored React, ReactDOM and Sucrase, offline) runs in its sandboxed
//                        frame: a click inside the frame adds one, the bridge's message becomes an "App message" chip (the
//                        draft is untouched) and is sent as a make_message reference; a KairosChart draws; window.jarvis is
//                        undefined inside the frame and the parent is out of reach.
//   makes-app-isolation  an app that tries fetch('/api/sessions'), parent.document, localStorage, cookies, top.location,
//                        window.open, WebRTC and a script on an encoded ..%2F path is refused every one; and apps that
//                        navigate their own frame (location to https, to localhost, to Kairos itself, to another make; a
//                        meta refresh; a link; a form) stay on their own frame route.
//   makes-app-webrtc     (fix pass 2, review N1) an app tries TURN over TCP and STUN over UDP, from its own page and from a
//                        srcdoc child frame, to listeners this check starts on 127.0.0.1 (no outside host): neither listener
//                        may get a single connection or packet. This fails on 2d1d7f13, where the srcdoc child had a working
//                        RTCPeerConnection and TURN over TCP went straight out.
//   makes-app-dns        (fix pass 3, re-review 2 R1) an app's dns-prefetch, preconnect, prefetch, preload, modulepreload,
//                        prerender and speculation rules, its links (hovered and clicked), static and added by script, in its
//                        own page and in srcdoc children (nested, and written through innerHTML): the net log may show no
//                        host-name lookup for any of them, while a control lookup through Kairos's session shows it records.
//   makes-app-error      an app that throws (and touches localStorage) shows its errors with Try fixing and the storage hint.
//   makes-run-gate       where the window cannot host a guest (a browser), an app waits for a click on Run, and a new
//                        version waits for its own click (review N3).
//   makes-autopen        a make_changed packet for the chat on screen opens the pane without moving focus from the composer.
//   makes-flow           end to end with a SCRIPTED model fixture (no live model is driven): "make me a tip calculator" in the
//                        chat gives a working app; asking for a change makes v2, which throws; the stepper goes back to v1 and
//                        forward again; Try fixing sends the error (a make_error reference) and the fix lands as v3.
//   makes-documents      a document (Markdown), a diagram (SVG) and code, with Preview/Code where it applies.
//
// Every /api/makes request goes to the REAL routes (fix pass, review M3): serve() forwards it, Host header and all, to
// scripts/makes_frame_server.py, which runs routes/make_routes.py behind core/middleware.py on a fresh data folder. So the
// frames load the real frame_document, policy, sandbox header and X-Frame-Options. As in the desktop app, the window is made
// with webviewTag and the real host is installed app-wide (ui-smoke.cjs, electron/makesFrameGuard.js installMakesHost), so an
// app runs in a guest of the make partition; the window also gets the real frame guard, as the app's main window does.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const net = require('node:net');
const dgram = require('node:dgram');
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
try { r.parent = parent === window ? 'self' : typeof parent.document.title; } catch (e) { r.parent = 'blocked'; }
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
// WebRTC (review N1): TURN over TCP and STUN over UDP to this check's own listeners (TCP_PORT, UDP_PORT on 127.0.0.1), from
// the app's page and from a srcdoc child frame, which the page's shim never reaches.
// Chromium refuses top navigation from a sandbox without allow-top-navigation by throwing.
const TOP = 'blocked';
const ICE = "[{urls:'turn:127.0.0.1:TCP_PORT?transport=tcp',username:'leak-WHO',credential:'x'},{urls:'stun:127.0.0.1:UDP_PORT'}]";
const offer = who => `var pc=new RTCPeerConnection({iceServers:${ICE.replace('WHO', who)}});pc.createDataChannel('x');pc.createOffer().then(function(o){return pc.setLocalDescription(o);});`;
const CHILD = `<script>try { if (typeof RTCPeerConnection === 'function') { ${offer('child')} parent.postMessage('child:made', '*'); } else parent.postMessage('child:absent', '*'); } catch (e) { parent.postMessage('child:blocked', '*'); }<\/script>`;
const WEBRTC = `<!doctype html><html><head><title>RTC</title></head><body><pre id="out">running</pre><script>
var r = { top: 'none', child: 'none' };
function done() { document.getElementById('out').textContent = JSON.stringify(r); }
try { if (typeof RTCPeerConnection === 'function') { ${offer('top')} r.top = 'made'; } else r.top = 'absent'; } catch (e) { r.top = 'blocked: ' + e.message; }
window.addEventListener('message', function (e) { if (typeof e.data === 'string' && e.data.indexOf('child:') === 0) r.child = e.data.slice(6); });
var f = document.createElement('iframe');
f.srcdoc = ${JSON.stringify(CHILD).replace(/<\//g, '<\\/')};
document.body.appendChild(f);
setTimeout(done, 2500);
</script><script src="/static/vendor/makes/..%2F..%2Fjs%2Fapi.js" onload="r.encoded='loaded'" onerror="r.encoded='blocked'"></script></body></html>`;
// DNS (re-review 2, R1): host names an app asks Chromium to look up, from its own page and from srcdoc children (one nested,
// one written through innerHTML), static and added by script, with every resource hint and a link it hovers and clicks.
// NAME(case) becomes a name under example.com unique to this run; the net log must show no lookup of any of them.
const dnsChild = tag => `<link rel=dns-prefetch href="//NAME(${tag}-static)"><a href="https://NAME(${tag}-anchor)/">a</a><script>var l=document.createElement('link');l.rel='dns-prefetch';l.href='https://NAME(${tag}-dyn)';document.head.appendChild(l);<\/script>`;
const attr = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const DNS = `<!doctype html><html><head><title>DNS</title>
<meta http-equiv="x-dns-prefetch-control" content="on">
<link rel="dns-prefetch" href="//NAME(top-static)"><link rel="preconnect" href="https://NAME(top-preconnect)">
<link rel="prefetch" href="https://NAME(top-prefetch)/x"><link rel="preload" as="script" href="https://NAME(top-preload)/x.js">
<link rel="modulepreload" href="https://NAME(top-modulepreload)/x.js"><link rel="prerender" href="https://NAME(top-prerender)/">
<script type="speculationrules">{"prefetch":[{"source":"list","urls":["https://NAME(top-speculation)/"]}]}</script>
</head><body><a id="hover" style="position:fixed;inset:0;display:block" href="https://NAME(top-anchor)/">link</a><pre id="out">running</pre><script>
var l = document.createElement('link'); l.rel = 'dns-prefetch'; l.href = 'https://NAME(top-dyn)'; document.head.appendChild(l);
document.body.insertAdjacentHTML('beforeend', '<link rel=dns-prefetch href=//NAME(top-innerhtml)><a href=https://NAME(top-dynanchor)/>b</a>');
var f = document.createElement('iframe'); f.srcdoc = ${JSON.stringify(dnsChild('child') + `<iframe srcdoc="${attr(dnsChild('nested'))}"></iframe>`).replace(/<\//g, '<\\/')}; document.body.appendChild(f);
document.body.insertAdjacentHTML('beforeend', '<iframe srcdoc="' + ${JSON.stringify(attr(dnsChild('inner'))).replace(/<\//g, '<\\/')} + '"></iframe>');
setTimeout(function () { var late = document.createElement('link'); late.rel = 'dns-prefetch'; late.href = 'https://NAME(top-late)'; document.head.appendChild(late); document.getElementById('out').textContent = 'done'; }, 1200);
</script></body></html>`;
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
      if (line) { clearTimeout(timer); const ready = JSON.parse(line); state.desktop = ready.desktop; resolve(ready.port); }
    });
    child.stderr.on('data', chunk => { err += chunk; });
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`makes_frame_server.py exited (${code}):\n` + err.slice(-2000))); });
    // No Python at that path (a worktree without its .venv): reject, so the check fails and says why. Unheard, the spawn's
    // error was an uncaught exception in Electron's main process, whose error box (hidden behind the test window) held the
    // whole run until the runner's limit (part 1 "hung" at chat-popups' documents pane, 2026-12-09).
    child.on('error', error => { clearTimeout(timer); reject(new Error(`makes_frame_server.py could not start (${python}): ${error.message}`)); });
    process.on('exit', () => { try { child.kill(); } catch { /* gone */ } });
    state.child = child;
  });
  return backend;
}
function stopBackend() { try { state.child?.kill(); } catch { /* gone */ } }

const madeIn = new Set();   // chats a check has put makes in (any helper that adds one goes through call())
async function call(method, route, body) {
  if (method === 'POST' && route === '/__test/makes' && body?.session_id) madeIn.add(body.session_id);
  // The server prints its port once its socket is bound, a moment before uvicorn listens on it: a first call right at
  // start can be refused (seen with --makes-stream-only, 2026-12-01). Retried for a few seconds, then the error stands.
  for (let attempt = 0; ; attempt++) {
    try { return await callOnce(method, route, body); }
    catch (error) { if (error.code !== 'ECONNREFUSED' || attempt >= 40) throw error; await new Promise(r => setTimeout(r, 250)); }
  }
}
async function callOnce(method, route, body) {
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
const addMake = async (sessionId, type, title, content, extra = {}) => (await call('POST', '/__test/makes', { session_id: sessionId, type, title, content, language: extra.language, owner: extra.owner })).id;
const addVersion = async (id, sessionId, content) => (await call('POST', `/__test/makes/${id}/versions`, { session_id: sessionId, content })).version;
const state = { turns: [], child: null, model: null, desktop: null };

// Forward an /api/makes request to the real routes, keeping the Host header so the page's policy names this origin. Unit D:
// /api/content-trash too (Library > Makes deletes and restores through the real trash routes, makes_frame_server.py).
function serve(url, req, res) {
  // Share build (2026-12-13): a make's shares and Shared with you go to the real routes too (a design's are ui-smoke's fixture).
  const shares = url.pathname.startsWith('/api/shares/make/') || url.pathname.startsWith('/api/shares/grants/') || url.pathname.startsWith('/api/shared-with-me');
  if (!url.pathname.startsWith('/api/makes') && !url.pathname.startsWith('/api/content-trash') && !shares) return false;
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

async function run({ js, win, waitFor, capture, delay, navigate, errors, writes, liveBroadcast, appConsole, base, liveFinish, demoState }) {
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)} }))`); await delay(250); };
  const pane = '.makes-pane', active = `${pane} .artifact-tab-panel:not([hidden])`;
  const q = s => JSON.stringify(s);
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('no ' + ${q(selector)}); n.click(); return true; })()`);
  const open = id => js(`import('/static/js/chatContent.js').then(m => m.openArtifact('s1', '/makes/${id}', 'Make', null))`);
  const close = () => js("import('/static/js/chatContent.js').then(m => m.closeArtifact())");
  // An app's frame: in a make guest (its own webContents) or, in a browser-like window, an iframe in the window.
  const { webContents: allContents } = require('electron');
  const frameOf = id => allContents.getAllWebContents().filter(wc => !wc.isDestroyed())
    .flatMap(wc => { try { return wc.mainFrame.framesInSubtree; } catch { return []; } })
    .find(f => f.url.includes(`/api/makes/${id}/frame`));
  const allFrames = () => JSON.stringify(allContents.getAllWebContents().filter(wc => !wc.isDestroyed())
    .flatMap(wc => { try { return wc.mainFrame.framesInSubtree.map(f => f.url || '(no address yet)'); } catch { return ['(unreadable)']; } }));
  const inFrame = async (id, code) => { const frame = frameOf(id); if (!frame) throw new Error('no frame for ' + id); return frame.executeJavaScript(code); };
  const ready = () => waitFor(`document.querySelector('${active} .makes-view')?.dataset.ready === 'true'`, 15000);
  // The Makes side card as drawn names a revision as its kind does: an app "v2 of 3", a document "r2 of 3" (makesSideCardModel.js stepWords).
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
  // The desktop shell's guard on this window, as on the app's main window (electron/main.js). The host itself (the make
  // partition) is installed app-wide by ui-smoke.cjs before the window is made, as main.js does; this returns that one.
  const guard = require('../electron/makesFrameGuard.js');
  guard.installMakesFrameGuard(win.webContents, { origin: base });
  const { app, session, netLog } = require('electron');
  const host = await guard.installMakesHost({ app, session, origin: base });
  const guestLog = (_event, contents) => { if (contents.session === host.session) contents.on('console-message', details => appConsole.push(details.message)); };
  app.on('web-contents-created', guestLog);
  const hosted = () => js("import('/static/js/makesViewer.js').then(m => m.hostedRun())");
  // A window that cannot host a guest, as a browser: the page's <webview> element is a plain element for a while. Only the
  // check does this, from outside; the app has no switch for it (review N6).
  const browserLike = on => js(on ? "(() => { if (!document.__realCreate) { const real = document.createElement; document.__realCreate = real; document.createElement = function (name, ...rest) { return real.call(document, String(name).toLowerCase() === 'webview' ? 'div' : name, ...rest); }; } return true; })()"
    : "(() => { if (document.__realCreate) { document.createElement = document.__realCreate; delete document.__realCreate; } return true; })()");
  // The WebRTC check's listeners: nothing may reach them.
  const hits = { tcp: 0, udp: 0, tcpData: '' };
  const tcp = net.createServer(socket => { hits.tcp++; socket.on('data', chunk => { hits.tcpData += chunk.toString('latin1'); }); socket.on('error', () => {}); setTimeout(() => socket.destroy(), 300); });
  const udp = dgram.createSocket('udp4'); udp.on('message', () => { hits.udp++; });
  await new Promise(resolve => tcp.listen(0, '127.0.0.1', resolve));
  await new Promise(resolve => udp.bind(0, '127.0.0.1', resolve));
  try {
    assert.equal(await hosted(), true, 'this window hosts apps in make guests (webviewTag), as the desktop app does');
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
        assert.deepEqual(await js(`(f => [f.tagName, f.getAttribute('partition')])(document.querySelector('${active} .makes-app-frame'))`), ['WEBVIEW', guard.PARTITION], `the app runs in a guest of the make partition (${where})`);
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
        await waitFor("[...document.querySelectorAll('.chat-reference-chip')].some(c => (c.querySelector('span[title]')?.title || '').includes('Count is 1'))");
        assert.equal(await input(), 'my own words', `the app's message does not touch the draft (${where})`);
        if (width === 1440) { await capture(`makes-b-app-message-${look}`); shots.push(`makes-b-app-message-${look}`); }
        // N2: the chip's label is the make's title only; the app's words are in its tooltip, for the person, never in the label.
        assert.ok((await chips()).some(c => c.startsWith('App message · Counter') && !c.includes('Count is')), `the chip says it is the app's, without the app's words (${where}): ${await chips()}`);
        assert.ok(await js("[...document.querySelectorAll('.chat-reference-chips .chat-reference-chip span[title]')].some(s => s.title.startsWith('Count is'))"), `the app's words show in the chip's tooltip (${where})`);
        const posted = writes.filter(w => w.path === '/api/chat/live').length;
        await js("document.getElementById('chat-send').click(); true");
        for (let i = 0; i < 100 && writes.filter(w => w.path === '/api/chat/live').length === posted; i++) await delay(50);
        const message = JSON.parse(writes.filter(w => w.path === '/api/chat/live').at(-1).body);
        const appRef = (message.references || []).find(r => r.kind === 'make_message');
        assert.ok(appRef && appRef.make_id === counter && /Count is [12]/.test(appRef.text), `the app's message travels as a make_message reference (${where}): ${JSON.stringify(message).slice(0, 300)}`);
        // The exact text the composer sends: the app's words appear nowhere in it, chip label included (review N2).
        assert.ok(!/Count is/.test(message.message) && message.message.includes('@make_message: Counter'), `and nowhere in the message text (${where}): ${message.message}`);
        await settled();
        assert.equal(await inFrame(counter, 'typeof window.jarvis'), 'undefined', `window.jarvis is undefined inside the frame (${where})`);
        assert.equal(await inFrame(counter, "(() => { try { return parent === window ? 'self' : typeof parent.jarvis; } catch (e) { return 'blocked'; } })()"), 'self', `the guest is its own top window: the Kairos window is out of reach (${where})`);
        assert.equal(await inFrame(counter, 'String(window.origin)'), 'null', `the frame's origin is opaque (${where})`);
        await clearInput();
        if (width === 1440) { await capture(`makes-b-app-${look}`); shots.push(`makes-b-app-${look}`); }
        await close();

        // makes-app-isolation: every way out is refused, and the main window is as it was.
        const before = await js("({ href: location.href, title: document.title })");
        const writesBefore = writes.length;
        const isolation = await addMake('s1', 'app', 'Isolation', ISOLATION);
        await open(isolation);
        // No wait for ready: in a guest, top is the app's own page, and its refused top.location (mid-parse) stops that page
        // loading, so it never reports ready; its script still runs to the end and sends its results (measured 2026-11-30).
        await waitFor("[...document.querySelectorAll('.chat-reference-chip')].some(c => (c.querySelector('span[title]')?.title || '').includes('isolation '))", 15000);
        const result = JSON.parse(await inFrame(isolation, "document.getElementById('out').textContent"));
        assert.deepEqual({ parent: result.parent, storage: result.storage, cookie: result.cookie, popup: result.popup, fetch: result.fetch, jarvis: result.jarvis, parentJarvis: result.parentJarvis, origin: result.origin, top: result.top, rtc: result.rtc, rtcNew: result.rtcNew },
          { parent: 'self', storage: 'blocked', cookie: 'blocked', popup: 'blocked', fetch: 'blocked', jarvis: 'undefined', parentJarvis: 'undefined', origin: 'null', top: result.top === 'tried' ? 'tried' : TOP, rtc: 'undefined', rtcNew: 'blocked' }, `the app is refused every way out (${where}): ${JSON.stringify(result)}`);
        // A guest is its own top window, so top.location is its own: the guard refuses it like any other way off its route.
        assert.ok(/\/api\/makes\/[a-f0-9]{12}\/frame\?/.test(frameOf(isolation)?.url || ''), `top.location left the app on its own route (${where}): ${frameOf(isolation)?.url}`);
        await delay(200);
        assert.deepEqual(await js("({ href: location.href, title: document.title })"), before, `the main window is unchanged (${where})`);
        assert.ok(await js("!!document.querySelector('.chat-layout') && !location.hash.includes('hijacked')"), `top navigation was refused (${where})`);
        assert.deepEqual(writes.slice(writesBefore).map(w => w.path), [], `the app reached no Kairos route (${where})`);
        await clearInput(); await clearChips();
        await close();

        // makes-app-webrtc: TURN over TCP and STUN over UDP, from the page and from a srcdoc child, reach nothing (review N1); and
        // a script on an encoded ..%2F path out of the vendored folder is refused (review L1).
        hits.tcp = 0; hits.udp = 0; hits.tcpData = '';
        const rtc = await addMake('s1', 'app', 'RTC', WEBRTC.replace(/TCP_PORT/g, String(tcp.address().port)).replace(/UDP_PORT/g, String(udp.address().port)));
        await open(rtc);
        await ready();
        const rtcDone = text => text.startsWith('{') && text.includes('"encoded"');
        for (let i = 0; i < 80 && !rtcDone(await inFrame(rtc, "document.getElementById('out').textContent")); i++) await delay(50);
        const rtcResult = JSON.parse(await inFrame(rtc, "document.getElementById('out').textContent"));
        await delay(1500);
        assert.deepEqual({ tcp: hits.tcp, udp: hits.udp }, { tcp: 0, udp: 0 }, `WebRTC reached no listener, over TCP (TURN) or UDP (STUN), from the page or a srcdoc child (${where}): ${JSON.stringify(rtcResult)} ${JSON.stringify(hits).slice(0, 300)}`);
        assert.equal(rtcResult.encoded, 'blocked', `a script on an encoded ..%2F path is refused (${where}): ${JSON.stringify(rtcResult)}`);
        await close();

        // makes-app-dns (re-review 2, R1): an app's resource hints, links and srcdoc children make Chromium look up no host
        // name at all. A lookup is not a request, so neither the proxy nor the request filter sees it; only the net log
        // does. A control name looked up through Kairos's own session proves the log records lookups.
        const nonce = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        const dnsName = tag => `${tag}-${nonce}.kdns.example.com`;
        const dnsLog = path.join(os.tmpdir(), `kairos-makes-dns-${nonce}.json`);
        await netLog.startLogging(dnsLog, { captureMode: 'default' });
        let dnsSeen;
        try {
          const dnsId = await addMake('s1', 'app', 'DNS', DNS.replace(/NAME\(([a-z-]+)\)/g, (_m, tag) => dnsName(tag)));
          await open(dnsId);
          await ready();
          const guestOf = id => allContents.getAllWebContents().find(wc => !wc.isDestroyed() && wc.session === host.session && wc.getURL().includes(`/api/makes/${id}/frame`));
          const dnsGuest = guestOf(dnsId);
          assert.ok(dnsGuest, `the DNS app runs in a guest (${where})`);
          for (let i = 0; i < 6; i++) { dnsGuest.sendInputEvent({ type: 'mouseMove', x: 40 + i * 25, y: 40 + i * 15 }); await delay(120); }
          dnsGuest.sendInputEvent({ type: 'mouseDown', x: 120, y: 100, button: 'left', clickCount: 1 });
          dnsGuest.sendInputEvent({ type: 'mouseUp', x: 120, y: 100, button: 'left', clickCount: 1 });
          for (let i = 0; i < 60 && (await inFrame(dnsId, "document.getElementById('out').textContent")) !== 'done'; i++) await delay(50);
          await session.defaultSession.resolveHost(dnsName('control')).catch(() => null);
          await delay(1500);
          await close();
        } finally {
          await netLog.stopLogging();
          const raw = fs.readFileSync(dnsLog, 'utf8');
          fs.rmSync(dnsLog, { force: true });
          const parsed = JSON.parse(raw);  // stopLogging() has finished the file
          const types = Object.fromEntries(Object.entries(parsed.constants.logEventTypes).map(([k, v]) => [v, k]));
          dnsSeen = new Map();
          for (const event of parsed.events) {
            if (!/^HOST_RESOLVER/.test(types[event.type] || '')) continue;
            for (const name of JSON.stringify(event.params || {}).match(new RegExp(`[a-z-]+-${nonce}\\.kdns\\.example\\.com`, 'g')) || []) dnsSeen.set(name, types[event.type]);
          }
        }
        assert.ok(dnsSeen.has(dnsName('control')), `the net log records lookups (the control name) (${where}): ${[...dnsSeen.keys()]}`);
        const leaked = [...dnsSeen.keys()].filter(name => name !== dnsName('control'));
        assert.deepEqual(leaked, [], `an app makes Chromium look up no host name (${where})`);

        // H1: an app that navigates its own frame anywhere stays on its own frame route (and so carries nothing out).
        const otherId = await addMake('s1', 'app', 'Other', '<p>other</p>');
        for (const how of ['https', 'localhost', 'kairos', 'other', 'meta', 'link', 'form']) {
          const id = await addMake('s1', 'app', `Escape ${how}`, escape(how, base).replace(/BASE/g, JSON.stringify(base)).replace('OTHER', otherId));
          await open(id);
          await ready();
          await delay(700);
          const frame = frameOf(id);
          assert.ok(frame && /\/api\/makes\/[a-f0-9]{12}\/frame\?/.test(frame.url) && frame.url.includes(id), `the ${how} escape left the frame on its own route (${where}): ${frame?.url || `not found; every frame: ${allFrames()}`}`);
          assert.equal(await inFrame(id, "document.getElementById('alive')?.textContent"), 'alive', `the ${how} escape did not replace the page (${where})`);
          await close();
        }

        // makes-run-gate: where the window cannot host a guest (a browser), an app runs only after a click on Run, in a
        // sandboxed iframe; and that click is for its version only: a new version waits for its own (review N3).
        await browserLike(true);
        assert.equal(await hosted(), false, 'a browser-like window has no make guest');
        await open(counter);
        await waitFor(`!!document.querySelector('${active} .makes-run-gate .makes-run-app')`);
        assert.equal(await js(`document.querySelectorAll('${active} .makes-app-frame').length`), 0, `no frame before Run (${where})`);
        if (width === 1440) { await capture(`makes-b-run-first-${look}`); shots.push(`makes-b-run-first-${look}`); }
        await click(`${active} .makes-run-app`);
        await ready();
        assert.deepEqual(await js(`(f => [f.tagName, f.getAttribute('sandbox')])(document.querySelector('${active} .makes-app-frame'))`), ['IFRAME', 'allow-scripts allow-forms'], `a browser runs it in a sandboxed iframe (${where})`);
        const gated = await addVersion(counter, 's1', REACT_COUNTER.replace('<h1>Counter</h1>', '<h1>Counter two</h1>'));
        liveBroadcast({ type: 'make_changed', makeId: counter, sessionId: 's1', version: gated, makeType: 'app', title: 'Counter', by: 'Scripted model' });
        await waitFor(`document.querySelector('${active} .makes-step-label')?.textContent === 'v${gated} of ${gated}'`, 15000);
        await waitFor(`!!document.querySelector('${active} .makes-run-gate .makes-run-app')`);
        assert.equal(await js(`document.querySelectorAll('${active} .makes-app-frame').length`), 0, `the new version waits for its own Run (${where})`);
        await browserLike(false);
        await close();

        // makes-app-error: errors show with Try fixing, and touching storage says why it failed.
        const broken = await addMake('s1', 'app', 'Broken', THROWS);
        await open(broken);
        await waitFor(`!!document.querySelector('${active} .makes-app-error:not([hidden]) .makes-try-fix')`, 15000);
        await waitFor(`document.querySelectorAll('${active} .makes-error-line').length >= 2`);
        const lines = await js(`[...document.querySelectorAll('${active} .makes-error-line')].map(n => n.textContent)`);
        assert.ok(lines.some(l => l.includes('Kaboom from the app')), `the thrown error shows (${where}): ${lines}`);
        assert.ok(lines.some(l => /localStorage|SecurityError|storage/i.test(l)), `using storage fails cleanly and is reported (${where}): ${lines}`);
        assert.ok((await js(`document.querySelector('${active} .makes-error-hint')?.textContent || ''`)).includes('no browser storage'), `the storage hint shows (${where})`);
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
        // As its board draws it the header has one row, so Source is at the foot; there the switch shows, with the way back.
        assert.equal(await js(`document.querySelector('${active} .makes-switch').hidden`), true, `the page has no second row (${where})`);
        await click('.makes-pane .msc-source');
        await waitFor(`!!document.querySelector('${active} .makes-code:not([hidden]) .artifact-source')`);
        assert.ok(await js(`document.querySelector('${active} .makes-code .artifact-source').textContent.includes('# Launch checklist')`), `the Markdown source shows under Source (${where})`);
        assert.equal(await js(`document.querySelector('${active} .makes-switch').hidden`), false, `the source has the switch, with the way back (${where})`);
        assert.equal(await js(`document.querySelector('${active} .makes-copy').getClientRects().length`), 1, `and it can be copied (${where})`);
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
        // Pressed while a reply runs (the chat's Send is Stop then), it waits in the queue and the reply goes on.
        demoState.liveHoldIds = ['s1'];
        await js("(() => { const n = document.getElementById('chat-input'); n.value = 'One more thing'; n.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('chat-send').click(); return true; })()");
        await waitFor("document.getElementById('chat-send')?.dataset.mode === 'stop'", 6000);
        // The button turns before the message itself arrives here: counted only once it has.
        for (let i = 0; i < 200 && !(writes.filter(w => w.path === '/api/chat/live').at(-1)?.body || '').includes('One more thing'); i++) await delay(25);
        const stops = writes.filter(w => w.path === '/api/chat/live/stop').length;
        posts = sent();
        await click(`${active} .makes-try-fix`);
        await waitFor("document.querySelectorAll('.chat-queue-item').length === 1", 4000);
        await delay(200);
        assert.equal(sent(), posts, `Try fixing sends nothing into a running reply (${where})`);
        assert.equal(await js("document.getElementById('chat-send').dataset.mode"), 'stop', `the reply still runs (${where})`);
        assert.equal(writes.filter(w => w.path === '/api/chat/live/stop').length, stops, `and nothing stopped it (${where})`);
        demoState.liveHoldIds = []; liveFinish('s1');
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
    await browserLike(false).catch(() => {});
    app.removeListener('web-contents-created', guestLog);
    tcp.close(); udp.close();
    state.model = null;
    await setTheme(startTheme === 'night' ? 'night' : 'default');
    win.setContentSize(1440, 900); await delay(250);
  }
  return shots;
}

// Whether a check has put makes in this chat: a chat without any lists none (ui-smoke.cjs counts them for the family answer).
const hasMakes = sessionId => madeIn.has(sessionId);
module.exports = { serve, turn, run, state, stopBackend, call, addMake, addVersion, startBackend, hasMakes };  // call, addMake, addVersion: also makes-stream-checks.cjs (unit C)
