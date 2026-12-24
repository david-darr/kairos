// Pictures of Kairos for Mac's real window (mac-plan-v2 H1, 2026-12-09), to see the traffic lights against the top
// bar: Home, a chat and Settings, in Night and Light. Run on the macOS runner by .github/workflows/build-macos.yml
// after the launch checks:
//
//   node scripts/mac-ci/window-shots.cjs <Kairos.app> <out folder> <window-id tool>
//
// The window is whatever size the app opens at on that display: main.js fits it to the work area (the runner's display
// is 1024 by 768 points, so not the 1440 by 900 a larger Mac gets). Each picture is the whole window from macOS's own
// `screencapture -l`, so the native traffic lights are in it.
//
// The launch is its own: a fresh profile folder (--user-data-dir) and free ports for the backend and for DevTools, so
// a copy left from an earlier check cannot hold the single-instance lock or the port. DevTools is only used to steer
// the page (finish first-run setup, pick the look, open a screen). Readiness is the same chain electron-main-checks.cjs
// waits on: the backend's /api/health, then the main window's page, then a usable screen. A timeout says which link
// failed and prints what was seen (DevTools targets, the page's text, the app's log), and the script exits 1.
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// -- pure parts (scripts/test_mac_host.cjs) -------------------------------------------------------------------------
const LOOKS = [['night', 'night'], ['light', 'default']];   // [file name, appearance.js mode]: Light is the Parchment default
const SCREENS = ['home', 'chat', 'settings'];
const shotNames = () => LOOKS.flatMap(([look]) => SCREENS.map(screen => `${screen}-${look}`));

// The main window's page: the backend's own address, not the splash (a data: or file: page) and not a helper window.
function mainPage(targets, base) {
  return (targets || []).find(t => t && t.type === 'page' && typeof t.url === 'string'
    && (t.url === base || t.url.startsWith(`${base}/`) || t.url.startsWith(`${base}?`) || t.url.startsWith(`${base}#`)));
}

// window-id.swift prints "<id> <width> <height>" for the process's largest normal window.
function parseWindow(output) {
  const [id, width, height] = String(output || '').trim().split(/\s+/).map(Number);
  return Number.isInteger(id) && id > 0 ? { id, width, height } : null;
}

// Page-side checks, evaluated in the app's page. Each returns a truthy value once that screen is really up.
const USABLE = `(() => {
  if (document.querySelector('.onboarding-card')?.getClientRects().length) return 'onboarding';
  const view = document.querySelector('#view-content');
  return view?.children.length && !view.textContent.includes('Loading...')
    && document.querySelector('#sidebar .nav-item[data-tab=home]') ? 'home' : '';
})()`;
const SHOWN = {
  home: `document.documentElement.dataset.view === 'home' && !!document.querySelector('#view-content')?.children.length`,
  chat: `document.documentElement.dataset.view === 'chat' && !!document.querySelector('#view-content')?.children.length`,
  settings: `!!document.querySelector('.settings-window')?.getClientRects().length`,
};

// -- the run --------------------------------------------------------------------------------------------------------
// A probe that throws keeps waiting, except a Fatal (the app has exited): that ends the wait at once.
class Fatal extends Error {}
async function until(probe, timeoutMs, what) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try { const value = await probe(); if (value) return value; } catch (err) { if (err instanceof Fatal) throw err; }
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(500);
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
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
    if (result?.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result?.result?.value;
  }
  close() { try { this.ws.close(); } catch { /* gone */ } }
}

async function run(APP, OUT, WINDOW_ID) {
  fs.mkdirSync(OUT, { recursive: true });
  console.log(execFileSync(WINDOW_ID, ['--display'], { encoding: 'utf8' }).trim());
  const port = await freePort();
  const debugPort = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-pictures-'));
  const binary = `${APP}/Contents/MacOS/Kairos`;
  // KAIROS_FIRST_CHOICE=0: the pictures are of a Kairos set up here, so the fresh profile skips the first-launch question.
  const env = { ...process.env, JARVIS_PORT: String(port), ELECTRON_ENABLE_LOGGING: '1', KAIROS_FIRST_CHOICE: '0' };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'JARVIS_INSTANCE', 'JARVIS_DATA_DIR', 'JARVIS_UI_SECRET']) delete env[key];
  const app = spawn(binary, [`--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`],
    { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  let exited = null;
  app.stdout.on('data', d => { log += d; });
  app.stderr.on('data', d => { log += d; });
  app.on('exit', code => { exited = code; });
  const alive = () => { if (exited !== null) throw new Fatal(`the app exited (code ${exited}) before ${base} was ready`); };
  const targets = () => fetch(`http://127.0.0.1:${debugPort}/json/list`).then(r => r.json());
  let cdp = null;
  const failures = [];
  try {
    await until(async () => { alive(); return (await fetch(`${base}/api/health`)).ok; }, 240000, `the backend's /api/health on port ${port}`);
    console.log('backend healthy');
    const page = await until(async () => { alive(); return mainPage(await targets(), base); }, 120000, `the main window's page (${base})`);
    cdp = await Cdp.connect(page.webSocketDebuggerUrl);
    // A fresh profile opens on first-run setup; the pictures are of the app itself.
    let first = await until(() => cdp.evaluate(USABLE), 120000, 'a usable first screen');
    if (first === 'onboarding') {
      const status = await cdp.evaluate(`fetch('/api/settings/onboarding-complete', { method: 'POST' }).then(r => r.status)`);
      if (status !== 200) throw new Error(`finishing first-run setup answered ${status}`);
      await cdp.send('Page.reload', { ignoreCache: true });
      first = await until(async () => (await cdp.evaluate(USABLE)) === 'home' && 'home', 120000, 'Home after first-run setup');
    }
    console.log(`page usable (${first})`);
    for (const [look, mode] of LOOKS) {
      // The look is saved by appearance.js; a reload starts each look clean (no Settings window left open).
      await cdp.evaluate(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: '${mode}' }))`);
      await cdp.send('Page.reload', { ignoreCache: true });
      await sleep(1000);
      await until(async () => (await cdp.evaluate(USABLE)) === 'home', 120000, `Home in ${look}`);
      for (const screen of SCREENS) {
        const name = `${screen}-${look}`;
        try {
          await cdp.evaluate(`document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: '${screen}' } }))`);
          await until(() => cdp.evaluate(SHOWN[screen]), 30000, `${screen} to show`);
          await sleep(2500);   // pictures, fonts and the look's transition settle
          const window = parseWindow(execFileSync(WINDOW_ID, [String(app.pid)], { encoding: 'utf8' }));
          if (!window) throw new Error('no window found for the app');
          execFileSync('screencapture', ['-x', '-o', '-l', String(window.id), path.join(OUT, `${name}.png`)]);
          console.log(`saved ${name}.png (window ${window.width} x ${window.height} points)`);
        } catch (err) {
          failures.push(`${name}: ${err.message}`);
        }
      }
    }
  } catch (err) {
    failures.push(err.message);
    // What was there, so the next run is not a guess.
    console.log('--- DevTools targets ---');
    try { for (const t of await targets()) console.log(`${t.type} ${t.url.slice(0, 120)}`); } catch (e) { console.log(`(DevTools not answering on ${debugPort}: ${e.message})`); }
    if (cdp) {
      try { console.log(`--- the page showed ---\n${await cdp.evaluate('document.body?.innerText.slice(0, 600)')}`); } catch { /* unreadable */ }
    }
  } finally {
    cdp?.close();
    app.kill('SIGTERM');
    for (let i = 0; i < 20 && exited === null; i++) await sleep(500);
    if (exited === null) { try { app.kill('SIGKILL'); } catch { /* gone */ } }
    try { execFileSync('pkill', ['-f', `uvicorn app:app --host 127.0.0.1 --port ${port}`]); } catch { /* left with the app */ }
  }
  const saved = shotNames().filter(name => fs.existsSync(path.join(OUT, `${name}.png`)));
  console.log(`pictures: ${saved.length} of ${shotNames().length}`);
  if (failures.length) {
    console.log('--- the app\'s log (last 60 lines) ---');
    console.log(log.split('\n').slice(-60).join('\n'));
    for (const failure of failures) console.log(`::error title=Window pictures::${failure}`);
    return 1;
  }
  return 0;
}

module.exports = { mainPage, parseWindow, shotNames, LOOKS, SCREENS, USABLE, SHOWN };

if (require.main === module) {
  const [APP, OUT, WINDOW_ID] = process.argv.slice(2);
  run(APP, OUT, WINDOW_ID).then(code => process.exit(code), err => {
    console.log(`::error title=Window pictures::${err.message}`);
    process.exit(1);
  });
}
