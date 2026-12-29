// A05 (Part 2): the native side-browser view hides and restores around Settings and overlays, driven by the REAL
// renderer. electron-main-checks.cjs launches the real desktop app the same way; this one also attaches the main
// process inspector, so it can read the real WebContentsView's visible flag and bounds and count the IPC the
// renderer sends (electron/preload.js -> ipcMain "browser:visible" / "browser:bounds" -> electron/browser.js).
//
//   node scripts/side-browser-native-checks.cjs        (cwd = worktree; hold the shared Electron lock)
//   SIDE_BROWSER_ONLY=typing                           part 9 alone: words typed in the page while another chat arrives (AR480)
//
// Isolated named instance, temp profile, free ports. Never the installed app or the dev copy. No network: the page
// is a loopback fixture reached as site.test through a host-resolver rule.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const ELECTRON = require(path.join(ROOT, 'electron', 'node_modules', 'electron'));
const NAME = 'part2a05';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-a05-browser-'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(probe, timeoutMs, what) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try { const value = await probe(); if (value) return value; } catch { /* not yet */ }
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(100);
  }
}
class Cdp {
  static async connect(url) {
    const cdp = new Cdp(); cdp.ws = new WebSocket(url); cdp.id = 0; cdp.waiting = new Map();
    cdp.ws.onmessage = ({ data }) => { const msg = JSON.parse(data); cdp.waiting.get(msg.id)?.(msg); cdp.waiting.delete(msg.id); };
    await new Promise((resolve, reject) => { cdp.ws.onopen = resolve; cdp.ws.onerror = reject; });
    return cdp;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`CDP ${method} timed out`)), 20000);
      this.waiting.set(id, msg => { clearTimeout(timer); resolve(msg); }); this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const { result } = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result?.result?.value;
  }
  close() { try { this.ws.close(); } catch { /* gone */ } }
}

let SITE_PORT;  // a free port, picked before the fixture listens (2026-12-10: two runs side by side never share it)
let typedThere = {};   // what stands in the fields of the sign-in page, told by the page itself at every letter: Kairos closes it when the chat arrives
const SIGN_IN = `<!doctype html><title>Sign in</title><input name=user style="position:absolute;left:10px;top:10px;width:200px;height:30px"><input name=pass type=password style="position:absolute;left:10px;top:60px;width:200px;height:30px">
  <script>addEventListener('input', e => navigator.sendBeacon('/typed', JSON.stringify([e.target.name, e.target.value])))</script>`;
const site = http.createServer((_req, res) => {
  if (_req.url === '/typed') { let body = ''; _req.on('data', d => { body += d; }); _req.on('end', () => { const [name, value] = JSON.parse(body); if (value.length > (typedThere[name] || '').length) typedThere[name] = value; res.end(); }); return; }
  if (_req.url === '/sign-in') { res.setHeader('Content-Type', 'text/html'); res.end(SIGN_IN); return; }
  res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Fixture page</title><h1>fixture</h1>'); });

// Main-process side: wrap the real side browser's setVisible/setBounds (ipcMain calls them by property, so the
// wrapper sees every renderer request), and read the native view's real state.
const INSTALL = `(() => {
  const m = process.mainModule; const { BrowserWindow } = m.require('electron');
  const sb = m.require(${JSON.stringify(path.join(ROOT, 'electron', 'browser.js'))});
  if (globalThis.__a05) return 'already';
  const log = globalThis.__a05 = { calls: [] };
  for (const name of ['setVisible', 'setBounds']) {
    const real = sb[name];
    sb[name] = (...args) => { log.calls.push({ name, arg: args[0], at: Date.now() }); return real(...args); };
  }
  return 'installed';
})()`;
const VIEW = `(() => {
  const { BrowserWindow } = process.mainModule.require('electron');
  const win = BrowserWindow.getAllWindows().find(w => w.contentView.children.length);
  if (!win) return null;
  const view = win.contentView.children.find(c => c.webContents);
  if (!view) return null;
  return { visible: view.getVisible(), bounds: view.getBounds(), url: view.webContents.getURL(), children: win.contentView.children.length };
})()`;
const CALLS = `JSON.stringify(globalThis.__a05.calls)`;
const RESET = `(globalThis.__a05.calls.length = 0, true)`;

(async () => {
  let app; let page; let main; let failed = false;
  const results = {}; const bugs = [];
  try {
    // None next to another: the app reserves its own port + 1 (electron/browser-browse.js kairosPorts).
    const [sitePort, port, debugPort, inspectPort] = require('./run-isolation.cjs').freePortsSync(4);
    SITE_PORT = sitePort;
    await new Promise(resolve => site.listen(SITE_PORT, '127.0.0.1', resolve));
    const env = { ...process.env, JARVIS_PORT: String(port) };
    for (const key of ['ELECTRON_RUN_AS_NODE', 'JARVIS_INSTANCE', 'JARVIS_DATA_DIR', 'JARVIS_UI_SECRET']) delete env[key];
    app = spawn(ELECTRON, ['-r', path.join(ROOT, 'scripts', 'electron-no-boxes.cjs'), path.join(ROOT, 'electron'), `--instance=${NAME}`, `--user-data-dir=${profile}`, '--background',
      `--remote-debugging-port=${debugPort}`, `--inspect=${inspectPort}`, '--host-resolver-rules=MAP site.test 127.0.0.1'],
    { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    app.log = ''; app.stdout.on('data', d => { app.log += d; }); app.stderr.on('data', d => { app.log += d; });
    await until(() => fetch(`http://127.0.0.1:${port}/api/health`).then(r => r.ok), 120000, 'backend health');
    const target = await until(async () => (await fetch(`http://127.0.0.1:${debugPort}/json`).then(r => r.json()))
      .find(t => t.type === 'page' && t.url.startsWith(`http://127.0.0.1:${port}`)), 60000, 'the main window page');
    page = await Cdp.connect(target.webSocketDebuggerUrl);
    main = await Cdp.connect((await until(async () => (await fetch(`http://127.0.0.1:${inspectPort}/json/list`).then(r => r.json()))[0], 30000, 'the main inspector')).webSocketDebuggerUrl);

    // Skip first-run setup through the app's own API, then load the real app shell. Wait for the app's own page first
    // (2026-12-02): on a loaded machine the window was still showing "Starting Kairos" and moving on to the app, and
    // the request died with that page ("Failed to fetch").
    await until(() => page.evaluate("document.readyState === 'complete' && !!document.getElementById('app')").catch(() => false), 60000, 'the app page');
    await page.evaluate("fetch('/api/settings/onboarding-complete', { method: 'POST' }).then(r => r.status)");
    await page.evaluate('location.reload()').catch(() => {}); await sleep(1500);
    const shellReady = () => page.evaluate("!!document.querySelector('.sidebar-settings-btn') && !!document.querySelector('.nav-item[data-tab=chat]')");
    await until(shellReady, 60000, 'the app shell').catch(async () => { await page.evaluate('location.reload()').catch(() => {}); await until(shellReady, 60000, 'the app shell after a second reload'); });
    // A fresh install with no model asks "Set up a model" (2026-12-12). That dialog is an overlay, so it would already hold the
    // side browser hidden and Settings opening over it would change nothing; answer it Not now, as a person would first.
    await page.evaluate("sessionStorage.setItem('kairos:model-setup-asked', '1'); document.querySelectorAll('.panel-dialog.model-setup-prompt .btn:not(.primary)').forEach(b => b.click()); true");
    await until(() => page.evaluate("!document.querySelector('.modal-backdrop:not(.hidden) .model-setup-prompt')"), 5000, 'the model prompt closed');
    assert.equal(await page.evaluate('typeof window.jarvis?.browser?.setVisible'), 'function', 'the real preload bridge is present');
    assert.equal(await main.evaluate(INSTALL), 'installed');

    const click = selector => page.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) throw new Error('missing ${selector}'); e.click(); return true; })()`);
    const view = async () => JSON.parse(await main.evaluate(`JSON.stringify(${VIEW})`));
    const calls = async () => JSON.parse(await main.evaluate(CALLS));
    const visibleNow = async () => (await view())?.visible ?? null;
    const settled = async (want, what) => { await until(async () => (await visibleNow()) === want, 5000, what); };
    const key = (type, k) => page.send('Input.dispatchKeyEvent', { type, key: k, code: k === 'Escape' ? 'Escape' : undefined });

    // -- open the side browser through the UI: chat tab, overflow menu, Browse the web.
    await click('.nav-item[data-tab=chat]');
    await until(() => page.evaluate("!!document.querySelector('#overflow-plus-btn')"), 20000, 'the chat composer');
    await click('#overflow-plus-btn');
    await page.evaluate("[...document.querySelectorAll('.overflow-menu-item')].find(b => b.textContent.includes('Browse the web')).click()");
    await until(() => page.evaluate("!!document.querySelector('.browser-panel .browser-viewport')"), 10000, 'the browser panel');
    // BUG probe: the menu opens the pane with an empty address. Typing an address must then load it.
    const submit = url => page.evaluate(`(() => { const f = document.querySelector('.browser-address-form'); f.querySelector('input').value = ${JSON.stringify(url)}; f.requestSubmit(); return true; })()`);
    // Submitted in the same moment the panel appears, before the pane's own open() reaches the main process: the pane
    // queues it behind that open (browserPane.js, 2026-12-02); it used to be refused ("not open") and lost.
    await submit(`http://site.test:${SITE_PORT}/`);
    const loadedFromBlank = await until(async () => (await view())?.url?.startsWith(`http://site.test:${SITE_PORT}`), 4000, 'blank pane navigation').catch(() => false);
    if (!loadedFromBlank) {
      const status = await page.evaluate("document.querySelector('.browser-status')?.textContent");
      bugs.push(`Browse the web (blank pane) then typing an address does not load it: native view ${JSON.stringify(await view())}, pane status ${JSON.stringify(status)}`);
      console.log('BUG: ' + bugs.at(-1));
      // Continue with the same entry the app uses for links in replies: an explicit URL.
      await page.evaluate(`import('/static/js/browserPane.js').then(m => m.openBrowser('http://site.test:${SITE_PORT}/'))`);
    }
    await until(async () => (await view())?.bounds?.width > 50 && (await view()).url.startsWith(`http://site.test:${SITE_PORT}`), 15000, 'the fixture page in the native view');
    // The pane slides in, so compare once the layout has settled (the page must end up on the viewport).
    const viewportRect = async () => JSON.parse(await page.evaluate("JSON.stringify((() => { const r = document.querySelector('.browser-viewport').getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; })())"));
    const onViewport = async () => { const b = (await view()).bounds, r = await viewportRect(); return Math.abs(b.x - Math.round(r.x)) <= 1 && Math.abs(b.y - Math.round(r.y)) <= 1 && Math.abs(b.width - Math.round(r.width)) <= 1; };
    // The view can match the viewport mid-slide (both at 462 px, then both at 438 px once the pane stopped), so the
    // viewport must also hold still for 300 ms before the view is read.
    const stillViewport = async () => { const a = JSON.stringify(await viewportRect()); await sleep(300); return a === JSON.stringify(await viewportRect()) && onViewport(); };
    await until(stillViewport, 5000, 'the native view settled on a still pane viewport').catch(() => {});
    const base = await view();
    assert.equal(base.visible, true, 'the native view is visible once the pane is open');
    const panelRect = await viewportRect();
    assert.ok(Math.abs(base.bounds.x - Math.round(panelRect.x)) <= 1 && Math.abs(base.bounds.width - Math.round(panelRect.width)) <= 1, `native bounds ${JSON.stringify(base.bounds)} follow the pane's viewport ${JSON.stringify(panelRect)}`);
    console.log('PASS: Browse the web opens a live native view at the pane viewport', JSON.stringify(base.bounds));

    if (process.env.SIDE_BROWSER_ONLY !== 'typing') {   // parts 1 to 8
    // One open/close cycle with round-trip measurement. `act` runs in the renderer; the main log gives the
    // number of IPC requests and when the hide / restore actually reached the native view.
    const cycle = async (label, open, close, { dismissKey } = {}) => {
      await main.evaluate(RESET);
      const t0 = Date.now(); await open(); const tOpen = Date.now();
      await settled(false, `${label}: native view hidden`);
      const hiddenAfter = Date.now() - t0;
      const during = await view();
      const callsOpen = await calls();
      await main.evaluate(RESET);
      const t1 = Date.now(); await close(); await settled(true, `${label}: native view restored`);
      const restoredAfter = Date.now() - t1;
      const after = await view();
      const callsClose = await calls();
      assert.equal(during.visible, false, `${label}: hidden while open`);
      assert.equal(after.visible, true, `${label}: visible again after close`);
      assert.deepEqual(after.bounds, base.bounds, `${label}: same bounds after restore`);
      assert.equal(after.url, base.url, `${label}: same page after restore`);
      const hides = callsOpen.filter(c => c.name === 'setVisible');
      const shows = callsClose.filter(c => c.name === 'setVisible');
      assert.deepEqual(hides.map(c => c.arg), [false], `${label}: exactly one hide request on open (got ${JSON.stringify(callsOpen)})`);
      assert.deepEqual(shows.map(c => c.arg), [true], `${label}: exactly one restore request on close (got ${JSON.stringify(callsClose)})`);
      results[label] = { openMs: hiddenAfter, closeMs: restoredAfter, ipcOpen: callsOpen.length, ipcClose: callsClose.length,
        hideIpcLatencyMs: hides[0].at - t0, showIpcLatencyMs: shows[0].at - t1, uiOpenMs: tOpen - t0 };
      console.log(`PASS: ${label}: hidden then restored with identical bounds`, JSON.stringify(results[label]));
    };

    // 1. Settings via the real gear button; close via its own Close control.
    await cycle('settings-window',
      async () => { await click('.sidebar-settings-btn'); await until(() => page.evaluate("!!document.querySelector('.settings-window') && !document.querySelector('.settings-window').closest('.hidden')"), 10000, 'Settings'); },
      async () => { await page.evaluate("(() => { const w = document.querySelector('.settings-window'); const b = [...w.querySelectorAll('button')].find(x => /close/i.test(x.getAttribute('aria-label') || x.title || x.textContent)); if (!b) throw new Error('no close button'); b.click(); return true; })()"); });

    // 2. Settings minimized: the page behind is meant to be visible again; the pill restores Settings (hidden again).
    await click('.sidebar-settings-btn');
    await until(() => page.evaluate("!!document.querySelector('.settings-window') && !document.querySelector('.settings-window').closest('.hidden')"), 10000, 'Settings');
    await settled(false, 'minimize: hidden under Settings');
    await page.evaluate("(() => { const w = document.querySelector('.settings-window'); [...w.querySelectorAll('button')].find(x => /minimi[sz]e/i.test(x.getAttribute('aria-label') || x.title || x.textContent)).click(); return true; })()");
    await settled(true, 'minimize: native view returns while Settings is a pill');
    assert.deepEqual((await view()).bounds, base.bounds, 'minimize: same bounds');
    await click('.settings-minimized-pill');
    await settled(false, 'minimize: pill reopens Settings and hides the view again');
    await page.evaluate("(() => { const w = document.querySelector('.settings-window'); [...w.querySelectorAll('button')].find(x => /close/i.test(x.getAttribute('aria-label') || x.title || x.textContent)).click(); return true; })()");
    await settled(true, 'minimize: closing restores');
    assert.deepEqual((await view()).bounds, base.bounds, 'minimize: same bounds after the whole sequence');
    console.log('PASS: Settings minimize / pill / close keep the native view in step with what is on screen');

    // 3. Image preview overlay over the pane (a staged chat image), closed with Escape.
    await page.evaluate(`(() => { const input = [...document.querySelectorAll('input[type=file]')].find(i => !i.id);
      const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
      const dt = new DataTransfer(); dt.items.add(new File([png], 'a05.png', { type: 'image/png' })); input.files = dt.files;
      input.dispatchEvent(new Event('change')); return true; })()`);
    await until(() => page.evaluate("!!document.querySelector('.attach-chip-preview-button')"), 15000, 'the staged image chip');
    await cycle('image-preview',
      async () => { await click('.attach-chip-preview-button'); await until(() => page.evaluate("!!document.querySelector('.media-viewer')"), 5000, 'image preview'); },
      async () => { await key('keyDown', 'Escape'); await key('keyUp', 'Escape'); await until(() => page.evaluate("!document.querySelector('.media-viewer')"), 5000, 'preview closed'); });

    // 4. Nested: Settings over an image preview. Depth counting: closing one must not reveal the page under the other.
    await click('.attach-chip-preview-button');
    await settled(false, 'nested: hidden by the preview');
    await click('.sidebar-settings-btn');
    await until(() => page.evaluate("!!document.querySelector('.settings-window') && !document.querySelector('.settings-window').closest('.hidden')"), 10000, 'Settings over preview');
    await page.evaluate("(() => { const b = document.querySelector('.media-viewer .media-viewer-close'); b.click(); return true; })()");
    await sleep(400);
    assert.equal(await visibleNow(), false, 'nested: closing the preview while Settings is open keeps the native view hidden');
    await page.evaluate("(() => { const w = document.querySelector('.settings-window'); [...w.querySelectorAll('button')].find(x => /close/i.test(x.getAttribute('aria-label') || x.title || x.textContent)).click(); return true; })()");
    await settled(true, 'nested: both closed, restored');
    // The pane itself can move between the first measure and here (the 2.3.0 release gate saw the view 24 px narrower,
    // 2026-12-13), so the restored view must sit on the pane as it is NOW, not where it began.
    const nestedPane = await viewportRect(), nestedView = (await view()).bounds;
    assert.ok(Math.abs(nestedView.x - Math.round(nestedPane.x)) <= 1 && Math.abs(nestedView.width - Math.round(nestedPane.width)) <= 1
      && Math.abs(nestedView.y - Math.round(nestedPane.y)) <= 1 && Math.abs(nestedView.height - Math.round(nestedPane.height)) <= 1,
      `nested: restored on the pane's viewport (view ${JSON.stringify(nestedView)}, pane ${JSON.stringify(nestedPane)})`);
    console.log('PASS: nested Settings + preview use a depth count (no early reveal), restored on the pane viewport');

    // 5. Pane resize drag (real mouse events on the real divider): hidden while dragging, restored at the NEW bounds.
    const handle = JSON.parse(await page.evaluate("JSON.stringify((() => { const r = document.querySelector('.chat-pane-resizer').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 150 }; })())"));
    const mouse = params => page.send('Input.dispatchMouseEvent', params);
    await main.evaluate(RESET);
    await mouse({ type: 'mousePressed', ...handle, button: 'left', clickCount: 1 });
    await mouse({ type: 'mouseMoved', x: handle.x - 60, y: handle.y, button: 'left', buttons: 1 });
    await settled(false, 'drag: native view hidden during the divider drag');
    await mouse({ type: 'mouseMoved', x: handle.x - 120, y: handle.y, button: 'left', buttons: 1 });
    await mouse({ type: 'mouseReleased', x: handle.x - 120, y: handle.y, button: 'left', clickCount: 1 });
    await settled(true, 'drag: native view restored after the drag');
    await sleep(400);
    const dragged = await view();
    const newRect = JSON.parse(await page.evaluate("JSON.stringify((() => { const r = document.querySelector('.browser-viewport').getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; })())"));
    assert.notEqual(dragged.bounds.width, base.bounds.width, 'drag: the pane really resized');
    assert.ok(Math.abs(dragged.bounds.x - Math.round(newRect.x)) <= 1 && Math.abs(dragged.bounds.width - Math.round(newRect.width)) <= 1, `drag: restored view ${JSON.stringify(dragged.bounds)} matches the new viewport ${JSON.stringify(newRect)}`);
    const dragVis = (await calls()).filter(c => c.name === 'setVisible').map(c => c.arg);
    assert.deepEqual(dragVis, [false, true], 'drag: one hide and one restore request for the whole drag');
    results.dragResize = { ipc: await calls().then(c => c.length), visibleRequests: dragVis, from: base.bounds.width, to: dragged.bounds.width };
    console.log('PASS: divider drag hides the native view and restores it at the new bounds', JSON.stringify(results.dragResize));
    base.bounds = dragged.bounds;

    // 6. Overlays over the pane area. Each must hide the native view (it paints above HTML); probes report which do not.
    const probes = {};
    const overlapsNative = selector => page.evaluate(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find(x => x.getClientRects().length); if (!e) return null; const r = e.getBoundingClientRect(); const n = ${JSON.stringify(base.bounds)};
      return r.width > 0 && r.left < n.x + n.width && r.right > n.x && r.top < n.y + n.height && r.bottom > n.y; })()`);
    const probe = async (label, selector, open, close) => {
      await main.evaluate(RESET);
      await open(); await sleep(600);
      const shown = await overlapsNative(selector);
      probes[label] = { overlayShown: shown !== null, overlapsNativeArea: shown, nativeVisibleWhileOverlayOpen: await visibleNow(), paneStillOpen: await page.evaluate("!!document.querySelector('.browser-panel')"), hideRequests: (await calls()).filter(c => c.name === 'setVisible' && c.arg === false).length };
      await close(); await sleep(300);
      if (!(await page.evaluate("!!document.querySelector('.browser-panel')"))) await page.evaluate(`import('/static/js/browserPane.js').then(m => m.openBrowser('http://site.test:${SITE_PORT}/'))`).then(() => sleep(800));
    };
    const ctrlK = type => page.send('Input.dispatchKeyEvent', { type, key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, modifiers: 2 });
    await probe('command palette (Ctrl+K)', '.palette-backdrop:not(.hidden) .palette-panel',
      async () => { await page.evaluate('document.activeElement && document.activeElement.blur()'); await ctrlK('rawKeyDown'); await ctrlK('keyUp'); },
      async () => { await key('keyDown', 'Escape'); await key('keyUp', 'Escape'); });
    await probe('Connectors popup (composer menu)', '.connectors-popover:not(.hidden)',
      async () => { await click('#overflow-plus-btn'); await page.evaluate("[...document.querySelectorAll('.overflow-menu-item')].find(b => /connectors/i.test(b.textContent)).click()"); },
      async () => { await key('keyDown', 'Escape'); await key('keyUp', 'Escape'); });
    results.probes = probes;
    console.log('PROBES ' + JSON.stringify(probes));
    for (const [label, p] of Object.entries(probes)) {
      if (p.overlayShown && p.overlapsNativeArea && p.nativeVisibleWhileOverlayOpen) bugs.push(`${label} covers the native pane area but the native view stays visible (hide requests: ${p.hideRequests}); it paints over the overlay`);
    }

    // 7. Beside a second chat the pane floats over the two chats as a card (chatSidePanel.js): the native view stays on the pane's viewport, inside
    // the card and clear of its header, and goes away with Close; the two chats are whole again. Closed again with the second chat still open.
    if (!(await page.evaluate("!!document.querySelector('.browser-panel')"))) await page.evaluate(`import('/static/js/browserPane.js').then(m => { m.openBrowser('http://site.test:${SITE_PORT}/'); return true; })`);
    await page.evaluate(`(async () => { const made = await fetch('/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.json());
      await (await import('/static/js/sideChat.js')).openSideChat(made.id); return true; })()`);
    await until(() => page.evaluate("!!document.querySelector('.side-chat')"), 10000, 'the second chat').catch(async error => {   // say what the page did instead
      throw new Error(`${error.message}: ${await page.evaluate("JSON.stringify({ view: document.querySelector('#view-content')?.dataset.view, width: innerWidth, wide: matchMedia('(min-width: 1000px)').matches, layouts: document.querySelectorAll('.chat-layout').length, address: location.href, notices: [...document.querySelectorAll('.toast, [role=alert], [role=status]')].map(n => n.textContent.trim()).filter(Boolean).slice(0, 8) })")}`);
    });
    await until(stillViewport, 8000, 'the native view on the floating pane');
    const two = JSON.parse(await page.evaluate(`JSON.stringify((() => { const box = q => { const n = document.querySelector(q), r = n.getBoundingClientRect(); return { x: r.left, y: r.top, right: r.right, bottom: r.bottom, w: r.width }; };
      return { card: box('.chat-side-panel'), head: box('.browser-panel .rd-panel-head'), close: box('.browser-panel [aria-label="Close browser"]'), main: box('#chat-main'), second: box('.side-chat'), at: getComputedStyle(document.querySelector('.chat-side-panel')).position, wide: innerWidth, handle: document.querySelectorAll('.chat-layout > .chat-pane-resizer').length && getComputedStyle(document.querySelector('.chat-layout > .chat-pane-resizer')).display }; })())`));
    const nativeAt = (await view()), n = nativeAt.bounds;
    assert.ok(two.at === 'absolute' && two.main.w >= 380 && two.second.w >= 380 && two.handle === 'none', 'two chats: the pane floats without its divider and both chats keep their width ' + JSON.stringify(two));
    assert.ok(nativeAt.visible && n.width > 200 && n.height > 200 && n.x >= Math.floor(two.card.x) && n.y >= Math.floor(two.head.bottom) - 1 && n.x + n.width <= Math.ceil(two.card.right) && n.y + n.height <= Math.ceil(two.card.bottom),
      'two chats: the native view is inside the card, under its header and Close ' + JSON.stringify({ n, two }));
    // The page as it is now, without the native view: a hidden window cannot be photographed whole, its bounds above say where the view is.
    if (process.env.SIDE_BROWSER_SHOTS) fs.writeFileSync(path.join(process.env.SIDE_BROWSER_SHOTS, 'browser-beside-two-chats.png'), Buffer.from((await page.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
    console.log('PASS: beside a second chat the native view sits inside the floating card', JSON.stringify({ native: n, card: two.card, second: two.second, window: two.wide }));

    // 8. Close the browser pane through its own control: view destroyed.
    await click('.browser-panel [aria-label="Close browser"]');
    await until(async () => (await view()) === null || !(await view()).url.startsWith('http://site.test'), 10000, 'the view to go away');
    console.log('PASS: closing the pane removes the native view');
    const left = JSON.parse(await page.evaluate("JSON.stringify({ card: !!document.querySelector('.chat-layout > .chat-side-panel:not([hidden])'), main: document.querySelector('#chat-main').getBoundingClientRect().width, second: document.querySelector('.side-chat').getBoundingClientRect().width })"));
    assert.ok(!left.card && left.main >= 380 && left.second >= 380, 'two chats: with the browser closed the two chats stand alone ' + JSON.stringify(left));
    }

    // 9. AR480. A tab whose chat is slow, two letters, then a sign-in page in the native side browser: the person writes there while the chat arrives.
    // Every key goes where the focus is, asked before each one (the page's own document.hasFocus(): a hidden window hands the focus over like any
    // other). Kairos closes the side browser when another chat opens, so the page is gone in the middle of the word; from then on the keys go to
    // Kairos's window, which is given the focus: the worst that can happen on a screen. None of them may stand in the chat's prompt or be sent.
    await page.evaluate(`(async () => {
      const make = () => fetch('/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.json()).then(s => s.id);
      const t = window.__typing = { a: await make(), b: await make(), sent: [], slow: 0 }, real = window.fetch;
      window.fetch = async (url, o = {}) => { const path = new URL(url, location.href).pathname;
        if (path === '/api/chat/live' && o.method === 'POST') { t.sent.push(JSON.parse(o.body).message); return new Response('{"detail":"Not now"}', { status: 400, headers: { 'Content-Type': 'application/json' } }); }
        if (path === '/api/sessions/' + t.b && t.slow) await new Promise(done => setTimeout(done, t.slow));
        return real(url, o); };
      const m = await import('/static/js/tabSwitcher.js'); t.tabA = (await m.openTab('/chats/' + t.a)).id; t.tabB = (await m.openTab('/chats/' + t.b, { background: true })).id; return true; })()`);
    const inApp = body => main.evaluate(`(async () => { const { BrowserWindow } = process.mainModule.require('electron'); const win = BrowserWindow.getAllWindows().find(w => /\\/\\/127\\.0\\.0\\.1:${port}|\\/\\/localhost:${port}/.test(w.webContents.getURL())); const kairos = win.webContents, there = win.contentView.children.find(c => c.webContents && !c.webContents.isDestroyed() && /site\\.test/.test(c.webContents.getURL()))?.webContents; ${body} })()`);
    const letter = c => inApp(`const code = ${JSON.stringify(c === '\n' ? 'Enter' : c)}; let to = kairos, name = 'kairos';
      if (there && await there.executeJavaScript('document.hasFocus()').catch(() => false)) { to = there; name = 'page'; } else if (!await kairos.executeJavaScript('document.hasFocus()')) kairos.focus();
      to.sendInputEvent({ type: 'keyDown', keyCode: code }); to.sendInputEvent({ type: 'char', keyCode: code }); to.sendInputEvent({ type: 'keyUp', keyCode: code }); return name;`);
    const DRAFT = 'Kept words. ', SECRET = 'made-up-pass-words-made-up-pass-words';
    for (const [field, y] of [['user', 25], ['pass', 75]]) for (const first of ['he', '']) {
      typedThere = {};
      await page.evaluate(`(async () => { const t = window.__typing, m = await import('/static/js/tabSwitcher.js'); t.slow = 0; await m.switchToTab(t.tabA); return true; })()`);
      await until(() => page.evaluate("document.querySelector('#chat-messages')?.dataset.sessionId === window.__typing.a && !document.documentElement.classList.contains('tab-fade')"), 10000, 'chat A');
      await page.evaluate(`Promise.all([import('/static/js/chatDrafts.js'), import('/static/js/browserPane.js')]).then(([d, b]) => { d.writeChatDraft(window.__typing.b, ${JSON.stringify(DRAFT)}); b.openBrowser('http://site.test:${SITE_PORT}/sign-in'); return true; })`);
      await until(async () => { const v = await view(); return v?.visible && v.url.endsWith('/sign-in') && v.bounds.width > 220; }, 15000, 'the sign-in page');
      await sleep(900);
      await inApp('there.setBackgroundThrottling(false); kairos.focus(); return true;');   // or the page of a hidden window takes no press
      const tab = JSON.parse(await page.evaluate(`JSON.stringify((r => ({ x: r.left + 30, y: r.top + r.height / 2 }))(document.querySelector('.wt-tab[data-tab-id="' + window.__typing.tabB + '"]').getBoundingClientRect()))`));
      await page.evaluate("window.__typing.slow = 1700, window.__typing.sent.length = 0, import('/static/js/api.js').then(m => m.clearSharedReads()).then(() => true)");
      for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, ...tab, button: 'left', clickCount: 1 });
      const went = []; for (const c of first) went.push(await letter(c));
      const signIn = await Cdp.connect((await until(async () => (await fetch(`http://127.0.0.1:${debugPort}/json`).then(r => r.json())).find(t => t.url.endsWith('/sign-in')), 5000, 'the page\'s own debugger')).webSocketDebuggerUrl);
      await inApp('there.focus(); return true;');   // what a press on the page does on a screen, before the page hears of it
      for (const type of ['mousePressed', 'mouseReleased']) await signIn.send('Input.dispatchMouseEvent', { type, x: 60, y: y, button: 'left', clickCount: 1 });
      signIn.close();
      await until(() => inApp(`return there.executeJavaScript('document.hasFocus() && document.activeElement?.name')`).then(name => name === field), 1000, `the page's ${field} field with the focus`);
      for (const c of SECRET + '\n') { went.push(await letter(c)); await sleep(70); }
      await sleep(900);
      const is = JSON.parse(await page.evaluate("JSON.stringify({ chat: document.querySelector('#chat-messages')?.dataset.sessionId === window.__typing.b, opening: !!document.querySelector('.chat-opening'), prompt: document.querySelector('#chat-input')?.value, focus: document.activeElement?.id || document.activeElement?.className || document.activeElement?.tagName, sent: window.__typing.sent, tabs: document.querySelectorAll('.wt-tab').length, drafts: Object.entries(localStorage).filter(([k]) => /^kairos:chat-draft/.test(k)).map(([, v]) => JSON.parse(v).text) })"));
      const inPage = went.slice(first.length).filter(x => x === 'page').length, after = went.length - first.length - inPage, got = typedThere[field] || '';
      const what = `${field}, ${first ? `"${first}" before` : 'nothing before'}`; results[`typing ${what}`] = { inPage, after, got, ...is };
      console.log('TYPING ' + JSON.stringify({ what, inPage, after, got, ...is }));
      assert.ok(first.length === went.slice(0, first.length).filter(x => x === 'kairos').length && inPage > 5 && after > 5, `${what}: letters in the page, and more after Kairos closed it (${inPage}, ${after})`);
      assert.equal(got, SECRET.slice(0, inPage), `${what}: every letter typed while the page was there is in its field`);
      assert.ok(is.chat && !is.opening, `${what}: the chat has arrived`);
      assert.equal(is.prompt, DRAFT + first, `${what}: nothing of it stands in the chat's prompt`);
      assert.ok(is.focus !== 'chat-input', `${what}: the chat did not take the focus`);
      assert.deepEqual(is.sent, [], `${what}: nothing was sent`);
      assert.ok(is.drafts.every(text => !/made|pass/.test(text)), `${what}: it is no draft either`);
    }
    console.log('PASS: what is typed in a sign-in page while another chat arrives stays out of that chat');
    console.log('RESULTS ' + JSON.stringify(results));
    if (bugs.length) throw new Error('BUGS FOUND: ' + bugs.join(' | '));
    if (process.env.SIDE_BROWSER_ONLY !== 'typing') console.log('PASS: native side-browser view hides/restores around Settings and overlays, driven by the real renderer.');
  } catch (error) {
    failed = true; console.error(error.stack);
    try { console.error('VIEWDBG ' + await main.evaluate(`JSON.stringify(${VIEW})`)); } catch (e) { console.error('VIEWDBG err ' + e.message); }
    try { console.error('RAW ' + await main.evaluate(`JSON.stringify(process.mainModule.require('electron').BrowserWindow.getAllWindows().map(w => ({t: w.getTitle(), kids: w.contentView.children.map(c => ({keys: Object.keys(c).concat(Object.getOwnPropertyNames(Object.getPrototypeOf(c))).join(','), wc: !!c.webContents}))})))`)); } catch (e) { console.error('RAW err ' + e.message); }
    try { console.error('PAGE ' + await page.evaluate("JSON.stringify({text: document.body.innerText.slice(0, 300), nav: [...document.querySelectorAll('[data-tab]')].map(e => e.tagName + '.' + e.className + ':' + e.dataset.tab).slice(0, 30), settings: !!document.querySelector('.sidebar-settings-btn')})")); } catch { /* page gone */ }
    if (app?.log) console.error('--- app output (last 2000 chars) ---\n' + app.log.slice(-2000));
    console.error('RESULTS ' + JSON.stringify(results));
  } finally {
    page?.close(); main?.close(); site.close();
    if (app && app.exitCode === null) { spawn('taskkill', ['/T', '/F', '/PID', String(app.pid)], { stdio: 'ignore' }); await sleep(2000); }
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); } catch (e) { console.error('Left profile: ' + e.message); }
    process.exit(failed ? 1 : 0);
  }
})();
