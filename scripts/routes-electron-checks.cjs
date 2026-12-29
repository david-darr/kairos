// Page addresses in the real desktop app (routes plan, 2026-12-09): the actual electron/main.js and backend as an
// isolated named instance with its own temp profile and port (never the installed app or the dev copy), driven over
// the DevTools protocol like electron-main-checks.cjs.
//   - a deep address and the window's open tabs survive quitting and relaunching (electron/lastAddress.js keeps the
//     address in the profile; the tabs are the page's own storage, which keeps the same origin and port)
//   - a popped-out chat window opens at /chats/<id>?window=chat and shows that one chat
//
//   node scripts/run-electron-test.cjs routes-electron-checks [--shots=<folder>]
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const ELECTRON = require(path.join(ROOT, 'electron', 'node_modules', 'electron'));
const NAME = 'routescheck';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-routes-check-'));
const shotsArg = process.argv.find(arg => arg.startsWith('--shots='));
const shots = shotsArg ? shotsArg.slice('--shots='.length) : null;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const freePort = () => new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

async function until(probe, timeoutMs, what) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try { const value = await probe(); if (value) return value; } catch { /* not yet */ }
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(200);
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
    return new Promise(resolve => { this.waiting.set(id, resolve); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async evaluate(expression) {
    const { result } = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result?.result?.value;
  }
  async shot(name) {
    if (!shots) return;
    const { result } = await this.send('Page.captureScreenshot', { format: 'png' });
    if (result?.data) fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from(result.data, 'base64'));
  }
  close() { try { this.ws.close(); } catch { /* gone */ } }
}

function launch({ port, debugPort }) {
  const args = ['-r', path.join(ROOT, 'scripts', 'electron-no-boxes.cjs'), path.join(ROOT, 'electron'), `--instance=${NAME}`, `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`];
  const env = { ...process.env, JARVIS_PORT: String(port) };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'JARVIS_INSTANCE', 'JARVIS_DATA_DIR', 'JARVIS_UI_SECRET']) delete env[key];
  const child = spawn(ELECTRON, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.log = '';
  child.stdout.on('data', d => { child.log += d; });
  child.stderr.on('data', d => { child.log += d; });
  child.exited = new Promise(resolve => child.on('exit', code => resolve(code)));
  return child;
}
const health = port => fetch(`http://127.0.0.1:${port}/api/health`).then(r => r.ok).catch(() => false);
const targets = debugPort => fetch(`http://127.0.0.1:${debugPort}/json`).then(r => r.json());
const pageAt = (debugPort, test, what) => until(async () => (await targets(debugPort)).find(t => t.type === 'page' && test(new URL(t.url))), 120000, what);
const READY = "!!document.querySelector('#sidebar .nav-item[data-tab=home]') && !document.querySelector('.onboarding-card')";

async function start(ctx) {
  ctx.app = launch(ctx);
  await until(() => health(ctx.port), 120000, 'backend health');
  const target = await pageAt(ctx.debugPort, url => url.port === String(ctx.port) && url.searchParams.get('window') !== 'chat', 'the main window');
  ctx.page = await Cdp.connect(target.webSocketDebuggerUrl);
  return ctx;
}
async function quit({ app, port, debugPort, page }) {
  page?.close();
  const browser = await Cdp.connect((await fetch(`http://127.0.0.1:${debugPort}/json/version`).then(r => r.json())).webSocketDebuggerUrl);
  browser.send('Browser.close');
  const code = await Promise.race([app.exited, sleep(30000).then(() => 'still running')]);
  browser.close();
  await until(async () => !(await health(port)), 20000, 'the backend to stop').catch(() => {});
  return code;
}

(async () => {
  let current = null;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  try {
    const port = await freePort();
    current = await start({ port, debugPort: await freePort() });
    const page = () => current.page;
    // A fresh profile shows the first-run setup; this check is about addresses, so it is marked done.
    await until(() => page().evaluate("document.readyState === 'complete'"), 60000, 'the page');
    // The first page can still be settling (a start-up navigation cuts the request off): ask until the server says yes.
    await until(() => page().evaluate("fetch('/api/settings/onboarding-complete', { method: 'POST' }).then(r => r.ok)").catch(() => false), 30000, 'first-run setup marked done');
    await page().evaluate('location.reload(), true').catch(() => {});
    await sleep(500);
    await until(() => page().evaluate(READY), 60000, 'the app shell');

    // Move around: three tabs, the open one on a deep address.
    const chat = await page().evaluate("fetch('/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Routes check chat' }) }).then(r => r.json()).then(s => s.id)");
    assert.match(chat, /^[a-f0-9]{12}$/, 'a chat to open');
    await page().evaluate("import('/static/js/app.js').then(m => m.switchTab('calendar', { day: '2026-12-09' })).then(() => true)");
    await until(() => page().evaluate("location.pathname === '/calendar/2026-12-09' && document.getElementById('view-content').dataset.view === 'calendar'"), 20000, 'Calendar on its day');
    await page().evaluate("import('/static/js/tabSwitcher.js').then(m => m.openTab('/notes')).then(() => true)");
    await until(() => page().evaluate("location.pathname === '/notes'"), 20000, 'Notes in a new tab');
    await page().evaluate(`import('/static/js/tabSwitcher.js').then(m => m.openTab('/chats/${chat}')).then(() => true)`);
    await until(() => page().evaluate(`!!document.querySelector('#chat-messages[data-session-id="${chat}"]') && location.pathname === '/chats/${chat}'`), 20000, 'the chat in a third tab');
    await page().evaluate("import('/static/js/tabSwitcher.js').then(m => m.switchToTab(m.tabs().find(t => t.route === '/calendar/2026-12-09').id)).then(() => true)");
    await until(() => page().evaluate("location.pathname === '/calendar/2026-12-09' && document.getElementById('view-content').dataset.view === 'calendar'"), 20000, 'back on the Calendar tab');
    const tabsBefore = await page().evaluate("import('/static/js/tabSwitcher.js').then(m => ({ routes: m.tabs().map(t => t.route), active: m.activeTab().route }))");
    assert.deepEqual(tabsBefore, { routes: ['/calendar/2026-12-09', '/notes', `/chats/${chat}`], active: '/calendar/2026-12-09' }, 'three tabs, Calendar open');
    await sleep(1200);   // the address file and the tabs are saved after a short pause
    await page().shot('electron-1-before-quit-calendar-day');
    const saved = JSON.parse(fs.readFileSync(path.join(profile, 'last-address.json'), 'utf8'));
    assert.deepEqual(saved, { address: '/calendar/2026-12-09' }, 'the profile keeps the window\'s address');
    console.log('PASS: the desktop app keeps the window\'s address in its profile: ' + saved.address + '; tabs ' + JSON.stringify(tabsBefore));

    // Quit and relaunch on the same profile and port.
    assert.equal(await quit(current), 0, 'quits cleanly'); current = null;
    current = await start({ port, debugPort: await freePort() });
    await until(() => page().evaluate(READY + " && document.getElementById('view-content').dataset.view === 'calendar'"), 60000, 'the relaunched window on Calendar');
    assert.equal(await page().evaluate('location.pathname + location.search'), '/calendar/2026-12-09', 'the relaunch opens the address it left');
    const tabsAfter = await page().evaluate("import('/static/js/tabSwitcher.js').then(m => ({ routes: m.tabs().map(t => t.route), active: m.activeTab().route }))");
    assert.deepEqual(tabsAfter, tabsBefore, 'and the same open tabs, the same one open');
    await page().shot('electron-2-after-relaunch-calendar-day');
    console.log('PASS: relaunch restores the address and the open tabs: ' + JSON.stringify(tabsAfter));

    // A popped-out chat window at the chat's own address.
    assert.deepEqual(await page().evaluate(`window.jarvis.openChatWindow(${JSON.stringify(chat)})`), { ok: true });
    const popTarget = await pageAt(current.debugPort, url => url.pathname === `/chats/${chat}` && url.searchParams.get('window') === 'chat', 'the chat window');
    const pop = await Cdp.connect(popTarget.webSocketDebuggerUrl);
    try {
      await until(() => pop.evaluate(`document.documentElement.classList.contains('single-chat-window') && !!document.querySelector('#chat-messages[data-session-id="${chat}"]')`), 30000, 'the chat window showing its chat');
      assert.equal(await pop.evaluate('location.pathname + location.search'), `/chats/${chat}?window=chat`);
      await sleep(800);
      await pop.shot('electron-3-popout-chat-window');
    } finally { pop.close(); }
    // The main window's address is still its own (a chat window's address is never kept for the next launch).
    await sleep(1000);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(profile, 'last-address.json'), 'utf8')), { address: '/calendar/2026-12-09' });
    console.log(`PASS: a popped-out chat window opens at /chats/${chat}?window=chat on its one chat`);

    await quit(current); current = null;
    console.log('PASS: real desktop app: address and tabs survive a relaunch; pop-out chat at its own address.');
  } catch (error) {
    console.error(error.stack);
    if (current?.app?.log) console.error('--- app output (last 3000 chars) ---\n' + current.app.log.slice(-3000));
    process.exitCode = 1;
  } finally {
    if (current?.app && current.app.exitCode === null) {
      spawn('taskkill', ['/T', '/F', '/PID', String(current.app.pid)], { stdio: 'ignore' });   // ours alone, by PID
      await sleep(2000);
    }
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); }
    catch (error) { console.error('Left the temp profile behind: ' + error.message); }
  }
})();
