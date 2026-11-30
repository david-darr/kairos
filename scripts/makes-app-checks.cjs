// Makes unit B in the app (2026-11-29): runnable apps and documents beside a normal chat. Run by scripts/ui-smoke.cjs behind
// --makes-only (with unit A's pane checks) and in the full run, in Night and Parchment, at the desktop width and at 1100px,
// holding the renderer to no console error.
//
//   makes-app-runs       a React app written in JSX (the vendored React, ReactDOM and Sucrase, offline) runs in its sandboxed
//                        frame: a click inside the frame adds one, the bridge echoes "Count is 1" into the composer, and a
//                        KairosChart draws; window.jarvis is undefined inside the frame and the parent is out of reach.
//   makes-app-isolation  an app that tries fetch('/api/sessions'), parent.document, localStorage, cookies, top.location and
//                        window.open is refused every one, reports so, and the main window is unchanged.
//   makes-app-error      an app that throws (and touches localStorage) shows its errors with Try fixing and the storage hint.
//   makes-autopen        a make_changed packet for the chat on screen opens the pane without moving focus from the composer.
//   makes-flow           end to end with a SCRIPTED model fixture (no live model is driven): "make me a tip calculator" in the
//                        chat gives a working app; asking for a change makes v2, which throws; the stepper goes back to v1 and
//                        forward again; Try fixing sends the error (a make_error reference) and the fix lands as v3.
//   makes-documents      a document (Markdown), a diagram (SVG) and code, with Preview/Code where it applies.
//
// serve() is the fake backend for /api/makes/*. Its frame route sends the same policy and sandbox header as
// core/chat_makes.py (scripts/test_chat_makes.py compares the CSP below with the real one) and builds the page the same way:
// the bridge script read from static/js/makesBridge.js, and the vendored libraries from static/vendor/makes.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const bridgeSource = fs.readFileSync(path.join(root, 'static', 'js', 'makesBridge.js'), 'utf8').replace(/\r\n/g, '\n');
const SHIM = bridgeSource.slice(bridgeSource.indexOf('/*SHIM-START*/') + '/*SHIM-START*/'.length, bridgeSource.indexOf('/*SHIM-END*/'));
const CSP = origin => `default-src 'none'; script-src 'unsafe-inline' ${origin}/static/vendor/makes/; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; manifest-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`;
const HEADER = origin => CSP(origin) + '; sandbox allow-scripts allow-forms';
const BASE_STYLE = ':root{color-scheme:light dark}html,body{min-height:100%}body{margin:0;background:var(--k-bg,Canvas);color:var(--k-text,CanvasText);font-family:var(--k-font-sans,system-ui,sans-serif)}';
const LIBS = { react: 'react.production.min.js', 'react-dom': 'react-dom.production.min.js', jsx: 'sucrase.min.js', runtime: 'makes-runtime.js', chart: 'kairos-chart.js' };
function libraries(html) {
  const wanted = [];
  const jsx = /<script\b[^>]*\btype\s*=\s*["']?text\/(?:jsx|babel|tsx)\b/i.test(html);
  if (jsx || /\bReact(DOM)?\./.test(html)) wanted.push('react', 'react-dom');
  if (jsx) wanted.push('jsx', 'runtime');
  if (html.includes('KairosChart')) wanted.push('chart');
  return wanted.map(name => LIBS[name]).filter(name => !html.includes(name));
}
function frameDocument(html, origin, channel) {
  const policy = CSP(origin).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const scripts = libraries(html).map(name => `<script src="${origin}/static/vendor/makes/${name}"></script>`).join('');
  const head = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${BASE_STYLE}</style><script>${SHIM.replace('__CHANNEL__', JSON.stringify(channel)).replace(/<\/script/g, '<\\/script')}</script>${scripts}`;
  const headTag = /<head(?=[\s>])[^>]*>/i.exec(html);
  if (headTag) return html.slice(0, headTag.index + headTag[0].length) + head + html.slice(headTag.index + headTag[0].length);
  return `<!doctype html><html><head>${head}</head><body>${html}</body></html>`;
}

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
fetch('/api/sessions').then(function () { r.fetch = 'reached'; done(); }, function () { r.fetch = 'blocked'; done(); });
</script></body></html>`;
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

const store = new Map();
let counter = 0;
const newId = () => (0xa0000000 + (++counter)).toString(16).padStart(12, '0');
function addMake(sessionId, type, title, text, extra = {}) {
  const id = newId(), at = Date.now() / 1000;
  store.set(id, { id, session_id: sessionId, type, title, language: extra.language || null, created: at, updated: at, latest: 1,
    versions: [{ n: 1, at, by: 'Scripted model', bytes: text.length, name: null, pinned: false }], texts: { 1: text } });
  return id;
}
function addVersion(id, text) {
  const make = store.get(id), n = make.latest + 1, at = Date.now() / 1000;
  make.versions.push({ n, at, by: 'Scripted model', bytes: text.length, name: null, pinned: false }); make.texts[n] = text; make.latest = n; make.updated = at;
  return n;
}
const summary = make => { const { texts, ...rest } = make; return { ...rest, url: `/makes/${make.id}` }; };
const state = { frames: [], turns: [] };

function serve(url, req, res) {
  if (!url.pathname.startsWith('/api/makes')) return false;
  const json = (value, status = 200) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); return true; };
  if (url.pathname === '/api/makes') return json([...store.values()].filter(m => m.session_id === url.searchParams.get('chat')).sort((a, b) => b.updated - a.updated).map(summary));
  const m = url.pathname.match(/^\/api\/makes\/([a-f0-9]{12})(\/.*)?$/);
  const make = m && store.get(m[1]);
  if (!make) return json({ detail: 'Make not found' }, 404);
  const rest = m[2] || '';
  if (rest === '') return json(summary(make));
  const version = rest.match(/^\/versions\/(\d+)$/);
  if (version) { const n = Number(version[1]); return make.texts[n] === undefined ? json({ detail: 'Not kept' }, 404) : json({ n, latest: make.latest, type: make.type, language: make.language, content: make.texts[n] }); }
  if (rest === '/download') { res.setHeader('Content-Type', 'application/octet-stream'); res.setHeader('Content-Disposition', 'attachment; filename="make.html"'); res.end(make.texts[Number(url.searchParams.get('v')) || make.latest]); return true; }
  if (rest === '/frame') {
    const channel = url.searchParams.get('channel') || '';
    if (!/^[A-Za-z0-9_-]{4,40}$/.test(channel) || make.type !== 'app') return json({ detail: 'Not found' }, 404);
    const n = Number(url.searchParams.get('v')) || make.latest;
    const origin = `http://${req.headers.host}`;
    state.frames.push({ id: make.id, n });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', HEADER(origin));
    res.setHeader('X-Frame-Options', 'SAMEORIGIN'); res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(frameDocument(make.texts[n], origin, channel));
    return true;
  }
  return json({ detail: 'Not found' }, 404);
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
  if (fix && store.has(fix.make_id)) {
    changed(fix.make_id, addVersion(fix.make_id, tip(3)));
    live.liveChunk(sessionId, 'Fixed: roundUp was missing. It is version 3.');
  } else if (/tip calculator/i.test(text)) {
    const id = state.model.tip = addMake(sessionId, 'app', 'Tip calculator', tip(1));
    changed(id, 1);
    live.liveChunk(sessionId, `Here is your tip calculator: [Make: Tip calculator](/makes/${id})`);
  } else if (state.model.tip && /round/i.test(text)) {
    changed(state.model.tip, addVersion(state.model.tip, tip(2)));
    live.liveChunk(sessionId, 'The tip now rounds up. It is version 2.');
  } else return false;
  live.liveFinish(sessionId);
  return true;
}

async function run({ js, win, waitFor, capture, delay, navigate, errors, writes, liveBroadcast, appConsole }) {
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
  const shots = [];
  try {
    for (const [look, mode] of [['night', 'night'], ['parchment', 'default']]) {
      await setTheme(mode);
      for (const [width, height] of [[1440, 900], [1100, 800]]) {
        const where = `${look} ${width}`;
        const failures = errors.length;
        win.setContentSize(width, height); await delay(350);
        await navigate('chat', { sessionId: 's1' });
        await waitFor("!!document.querySelector('.chat-layout') && !!document.getElementById('chat-input')");
        await close(); await clearInput(); await delay(120);

        // makes-app-runs: JSX React, the chart, the bridge echo; window.jarvis is undefined in the frame and the parent (where the desktop
        // app's preload puts it) is out of reach.
        const counter = addMake('s1', 'app', 'Counter', REACT_COUNTER);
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
        await inFrame(counter, "document.getElementById('inc').click(); true");
        for (let i = 0; i < 40 && (await inFrame(counter, "document.getElementById('count').textContent")) !== 'Count: 1'; i++) await delay(50);
        assert.equal(await inFrame(counter, "document.getElementById('count').textContent"), 'Count: 1', `a click inside the frame adds one (${where})`);
        await waitFor("(document.getElementById('chat-input')?.value || '').includes('Count is 1')");
        assert.equal(await input(), 'From the app "Counter": Count is 1', `the bridge echo lands in the composer, not sent (${where})`);
        assert.equal(await inFrame(counter, 'typeof window.jarvis'), 'undefined', `window.jarvis is undefined inside the frame (${where})`);
        assert.equal(await inFrame(counter, "(() => { try { return typeof parent.jarvis; } catch (e) { return 'blocked'; } })()"), 'blocked', `the frame cannot reach the window's bridge (${where})`);
        assert.equal(await inFrame(counter, 'String(window.origin)'), 'null', `the frame's origin is opaque (${where})`);
        await clearInput();
        if (width === 1440) { await capture(`makes-b-app-${look}`); shots.push(`makes-b-app-${look}`); }
        await close();

        // makes-app-isolation: every way out is refused, and the main window is as it was.
        const before = await js("({ href: location.href, title: document.title })");
        const writesBefore = writes.length;
        const isolation = addMake('s1', 'app', 'Isolation', ISOLATION);
        await open(isolation);
        await ready();
        await waitFor("(document.getElementById('chat-input')?.value || '').includes('isolation ')");
        const result = JSON.parse(await inFrame(isolation, "document.getElementById('out').textContent"));
        assert.deepEqual({ parent: result.parent, storage: result.storage, cookie: result.cookie, popup: result.popup, fetch: result.fetch, jarvis: result.jarvis, parentJarvis: result.parentJarvis, origin: result.origin },
          { parent: 'blocked', storage: 'blocked', cookie: 'blocked', popup: 'blocked', fetch: 'blocked', jarvis: 'undefined', parentJarvis: 'blocked', origin: 'null' }, `the app is refused every way out (${where}): ${JSON.stringify(result)}`);
        await delay(200);
        assert.deepEqual(await js("({ href: location.href, title: document.title })"), before, `the main window is unchanged (${where})`);
        assert.ok(await js("!!document.querySelector('.chat-layout') && !location.hash.includes('hijacked')"), `top navigation was refused (${where})`);
        assert.deepEqual(writes.slice(writesBefore).map(w => w.path), [], `the app reached no Kairos route (${where})`);
        await clearInput();
        await close();

        // makes-app-error: errors show with Try fixing, and touching storage says why it failed.
        const broken = addMake('s1', 'app', 'Broken', THROWS);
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
        const quiet = addMake('s1', 'document', 'Release notes', DOC);
        liveBroadcast({ type: 'make_changed', makeId: quiet, sessionId: 's1', version: 1, makeType: 'document', title: 'Release notes', by: 'Scripted model' });
        await waitFor(`document.querySelector('${active} h2')?.textContent === 'Release notes' && !!document.querySelector('${active} .artifact-document h1')`);
        assert.ok(await js("document.activeElement === document.getElementById('chat-input')"), `auto-open leaves focus in the composer (${where})`);
        // A packet for another chat opens nothing.
        const elsewhere = addMake('s2', 'document', 'Elsewhere', DOC);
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
        const diagram = addMake('s1', 'diagram', 'Flow', SVG);
        await open(diagram);
        await waitFor(`!!document.querySelector('${active} .makes-view .artifact-svg-image')`);
        await close();
        const code = addMake('s1', 'code', 'Tip function', CODE, { language: 'python' });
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
        await waitFor("!document.querySelector('#chat-send')?.disabled && !document.querySelector('.chat-layout .msg.assistant.is-streaming')", 10000).catch(() => {});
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
        await clearInput();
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
    state.model = null;
    await setTheme(startTheme === 'night' ? 'night' : 'default');
    win.setContentSize(1440, 900); await delay(250);
  }
  return shots;
}

module.exports = { serve, turn, run, CSP, HEADER, state };
