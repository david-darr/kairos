// The floating call outside the app (2.4.0 step D; electron/call-float.js, static/call-float.html): the actual
// electron/main.js and backend as an isolated named instance with its own temp profile and port (never the installed
// app or the dev copy), driven over the DevTools protocol like routes-electron-checks.cjs. No call is made: the app's
// window publishes a call's state through its bridge, exactly as static/js/chatCall.js does, and a stand-in answers
// what the floating window asks.
//   - with a call on and the app's window minimised, a small always-on-top window shows the three pieces, bottom
//     right of the screen, 16 px in, in the app's look; with no call on there is no such window
//   - a press in it is an ask the app's window receives: mute, the device menus (lists and Volume come from the
//     app's window), typed words, End
//   - the talk shows as bubbles while the floating window is up, at most three; a line is one bubble as it grows, and
//     stays while it is said and about 8 s after
//   - dragging the row moves the window by exactly that much and the place is kept in the profile; at the top left
//     corner the row stays fully on screen and things open downward
//   - the light brings the app's window back; when the call ends the floating window is hidden
//   - with "Show calls in the notch" on, the real notch window has the call instead, and its presses reach the app
//
//   node scripts/run-electron-test.cjs call-float-electron-checks [--shots=<folder>]
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
// The app started here is this checkout's own: without its modules, or its Python, it cannot come up.
const missing = [path.join('electron', 'node_modules', 'electron-updater'), ...(fs.existsSync(path.join(ROOT, 'runtime')) ? [] : ['.venv'])].find(part => !fs.existsSync(path.join(ROOT, part)));
if (missing) { console.error(`NOT RUN: ${missing} is missing in ${ROOT}; run this check from a full copy.`); process.exit(1); }
const ELECTRON = process.env.JARVIS_ELECTRON_BINARY || require(path.join(ROOT, 'electron', 'node_modules', 'electron'));
const NAME = 'callfloatcheck';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-call-float-check-'));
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

const FLOAT = '.chat-call-float';
(async () => {
  let current = null;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  try {
    const port = await freePort();
    current = await start({ port, debugPort: await freePort() });
    const page = current.page;
    await until(() => page.evaluate("document.readyState === 'complete'"), 60000, 'the page');
    await until(() => page.evaluate("fetch('/api/settings/onboarding-complete', { method: 'POST' }).then(r => r.ok)").catch(() => false), 30000, 'first-run setup marked done');
    await page.evaluate('location.reload(), true').catch(() => {});
    await sleep(500);
    await until(() => page.evaluate(READY), 60000, 'the app shell');
    const browser = await Cdp.connect((await fetch(`http://127.0.0.1:${current.debugPort}/json/version`).then(r => r.json())).webSocketDebuggerUrl);
    const floatTarget = async () => (await targets(current.debugPort)).find(t => t.type === 'page' && new URL(t.url).pathname === '/static/call-float.html');
    // The app's own window, by this run's process id (Electron's DevTools port has no window commands): minimise,
    // restore and "is it minimised" through user32, on this one window only. Windows only.
    assert.equal(process.platform, 'win32', 'this check minimises the window through user32 (Windows)');
    const user32 = (hwnd, code) => execFileSync('powershell', ['-NoProfile', '-Command',
      `Add-Type -Namespace K -Name W -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);'; ` +
      (hwnd ? (code === null ? `[K.W]::IsIconic([IntPtr]${hwnd})` : `[K.W]::ShowWindow([IntPtr]${hwnd}, ${code}) | Out-Null; 'ok'`) : `(Get-Process -Id ${current.app.pid}).MainWindowHandle`)], { encoding: 'utf8' }).trim();
    const hwnd = user32();
    assert.match(hwnd, /^[1-9]\d*$/, 'the app window\'s handle');
    const minimise = () => user32(hwnd, 6), restore = () => user32(hwnd, 9), isMinimised = () => user32(hwnd, null) === 'True';
    // The program whose window has the keyboard, when it is not this run's app: Windows leaves the focus with a person at work.
    const otherInFront = () => { const [pid, name] = execFileSync('powershell', ['-NoProfile', '-Command',
      `Add-Type -Namespace K -Name F -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);'; $p = 0; [K.F]::GetWindowThreadProcessId([K.F]::GetForegroundWindow(), [ref]$p) | Out-Null; "$p $((Get-Process -Id $p -ErrorAction SilentlyContinue).ProcessName)"`],
      { encoding: 'utf8' }).trim().split(' '); return Number(pid) && Number(pid) !== current.app.pid ? name || pid : ''; };

    // The app's window: what chatCall.js does with the bridge, by hand, and a stand-in that answers the asks.
    assert.equal(await page.evaluate("typeof window.jarvis?.callFloat?.publish"), 'function', 'the page has the bridge');
    await page.evaluate(`(() => { window.__asks = [];
      window.jarvis.callFloat.onAsk((name, value) => { window.__asks.push([name, value]);
        if (name === 'mics') return [{ id: 'm1', label: 'Headset microphone', chosen: true }, { id: 'm2', label: 'Laptop microphone', chosen: false }];
        if (name === 'speakers') return [{ id: 's1', label: 'Headphones', chosen: true }, { id: 's2', label: 'Laptop speakers', chosen: false }, { id: 's3', label: 'Monitor', chosen: false }];
        if (name === 'volume') return 0.7;
        return true; });
      window.__call = patch => window.jarvis.callFloat.publish({ active: true, state: 'speaking', micMuted: false, voiceMuted: false, appearance: 'night', ...patch });
      return true; })()`);
    const asks = () => page.evaluate('window.__asks');
    const asked = (name, value) => until(async () => (await asks()).some(a => a[0] === name && (value === undefined || a[1] === value)), 8000, `the ask ${name}`);

    // No call: leaving the window shows nothing.
    minimise();
    await sleep(1200);
    assert.equal(await floatTarget(), undefined, 'no call on: no floating window');
    restore();
    await sleep(600);

    // A call is on and the app's window is minimised: the floating call.
    await page.evaluate('window.__call({}), true');
    minimise();
    const target = await until(floatTarget, 30000, 'the floating call window');
    const float = await Cdp.connect(target.webSocketDebuggerUrl);
    try {
      await until(() => float.evaluate(`!!document.querySelector(${JSON.stringify(FLOAT)}) && document.documentElement.dataset.shown === 'true'`), 20000, 'the floating call drawn');
      const read = () => float.evaluate(`(() => { const f = document.querySelector(${JSON.stringify(FLOAT)}), row = f.querySelector('.chat-call-float-row'), r = row.getBoundingClientRect();
        const parts = [...row.children].map(n => { const b = n.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height), x: Math.round(b.left), r: Math.round(b.right) }; });
        return { where: f.dataset.where, state: f.dataset.state, look: document.documentElement.dataset.appearance, parts, down: f.classList.contains('is-down'), left: f.classList.contains('is-left'),
          labels: [...f.querySelectorAll('.chat-call-float-row button')].map(n => n.getAttribute('aria-label')),
          row: { x: Math.round(window.screenX + r.left), y: Math.round(window.screenY + r.top), r: Math.round(window.screenX + r.right), b: Math.round(window.screenY + r.bottom) },
          screen: { x: screen.availLeft, y: screen.availTop, r: screen.availLeft + screen.availWidth, b: screen.availTop + screen.availHeight },
          size: [window.innerWidth, window.innerHeight], ground: getComputedStyle(document.body).backgroundColor, root: getComputedStyle(document.documentElement).backgroundColor,
          bubbles: [...f.querySelectorAll('.chat-call-float-bubble')].map(n => n.dataset.who + ': ' + n.textContent) }; })()`);
      let at = await read();
      assert.equal(at.where, 'outside'); assert.equal(at.state, 'speaking'); assert.equal(at.look, 'night', 'the app\'s look');
      assert.deepEqual(at.size, [480, 440]); assert.equal(at.ground, 'rgba(0, 0, 0, 0)', 'nothing but the pieces is drawn'); assert.equal(at.root, 'rgba(0, 0, 0, 0)', 'the page itself is see-through too (html.call-float-window)');
      assert.deepEqual(at.parts.map(p => p.h), [40, 40, 40], 'three pieces 40 px tall'); assert.deepEqual([at.parts[1].x - at.parts[0].r, at.parts[2].x - at.parts[1].r], [8, 8], '8 px apart');
      assert.deepEqual(at.labels, ['Back to the chat', 'Mute yourself', 'Choose a microphone', 'Mute the voice', 'Choose a speaker and volume', 'Type a message', 'End call']);
      assert.deepEqual([at.screen.r - at.row.r, at.screen.b - at.row.b], [16, 16], `first bottom right of the screen, 16 px in: ${JSON.stringify(at)}`);
      assert.deepEqual([at.down, at.left], [false, false]);
      await sleep(400); await float.shot('call-float-speak-night');
      console.log('PASS: with a call on and the app minimised, the floating call shows bottom right: ' + JSON.stringify(at.row));

      // A press is an ask the app's window receives; the state it publishes back is what the window shows.
      const click = selector => float.evaluate(`document.querySelector(${JSON.stringify(selector)}).click(), true`);
      await click(`${FLOAT} [aria-label="Mute yourself"]`); await asked('toggleMic');
      await page.evaluate("window.__call({ state: 'muted', micMuted: true }), true");
      await until(() => float.evaluate(`document.querySelector(${JSON.stringify(FLOAT)}).dataset.state === 'muted' && !!document.querySelector('${FLOAT} [aria-label="Unmute yourself"][aria-pressed="true"]')`), 8000, 'muted shown');
      await sleep(400); await float.shot('call-float-muted-night');
      await click(`${FLOAT} [aria-label="Mute the voice"]`); await asked('toggleVoice');
      await page.evaluate("window.__call({ state: 'listening', appearance: '' }), true");
      await until(() => float.evaluate("document.documentElement.dataset.appearance === ''"), 8000, 'Parchment');
      await sleep(400); await float.shot('call-float-listen-parchment');
      await page.evaluate("window.__call({}), true");
      // The menus: the lists and the volume come from the app's window.
      await click(`${FLOAT} [aria-label="Choose a speaker and volume"]`);
      await until(() => float.evaluate(`document.querySelectorAll('${FLOAT} .chat-call-menu [role=menuitemradio]').length === 3`), 8000, 'the speaker menu');
      const menu = await float.evaluate(`(() => { const m = document.querySelector('${FLOAT} .chat-call-menu'), r = m.getBoundingClientRect(), row = document.querySelector('.chat-call-float-row').getBoundingClientRect();
        return { w: Math.round(r.width), above: r.bottom <= row.top, inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0, rows: [...m.querySelectorAll('[role=menuitemradio]')].map(n => n.textContent.trim() + (n.getAttribute('aria-checked') === 'true' ? ' *' : '')), percent: m.querySelector('.chat-call-volume-percent').textContent }; })()`);
      assert.deepEqual(menu, { w: 230, above: true, inside: true, rows: ['Headphones *', 'Laptop speakers', 'Monitor'], percent: '70%' });
      await sleep(300); await float.shot('call-float-menu-spk-night');
      await float.evaluate(`(() => { const v = document.querySelector('${FLOAT} .chat-call-volume'); v.value = '40'; v.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await asked('setVolume', 0.4);
      await float.evaluate(`[...document.querySelectorAll('${FLOAT} .chat-call-menu [role=menuitemradio]')][1].click(), true`); await asked('chooseSpeaker', 's2');
      await click(`${FLOAT} [aria-label="Choose a microphone"]`);
      await until(() => float.evaluate(`document.querySelectorAll('${FLOAT} .chat-call-menu [role=menuitemradio]').length === 2`), 8000, 'the microphone menu');
      await float.evaluate(`[...document.querySelectorAll('${FLOAT} .chat-call-menu [role=menuitemradio]')][1].click(), true`); await asked('chooseMic', 'm2');
      // Type: a piece above the row; Enter sends the words to the app's window.
      await click(`${FLOAT} [aria-label="Type a message"]`);
      await until(() => float.evaluate(`!document.querySelector('${FLOAT} .chat-call-float-type').hidden`), 5000, 'the typing piece');
      await float.evaluate(`(() => { const l = document.querySelector('${FLOAT} .chat-call-float-input'); l.value = 'Also keep the star rating visible'; l.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
      await asked('send', 'Also keep the star rating visible');
      await float.evaluate(`document.querySelector('${FLOAT} .chat-call-float-input').value = 'Also keep the star', true`);
      await sleep(300); await float.shot('call-float-type-night');
      await float.evaluate(`document.querySelector('${FLOAT} .chat-call-float-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true`);
      console.log('PASS: mute, the two menus, Volume and typed words reach the app\'s window: ' + JSON.stringify((await asks()).map(a => a[0])));

      // The talk as bubbles while the app is minimised: at most three, a reply rewritten as it grows.
      for (const [who, text] of [['kairos', 'Sure, let me take a look.'], ['kairos', 'Found it. The page waits'], ['kairos', 'Found it. The page waits for every review before it shows anything.'], ['you', 'Yes, that would be great.'], ['kairos', 'Okay, on it.'], ['you', 'x'.repeat(900)]]) {
        await page.evaluate(`window.jarvis.callFloat.bubble(${JSON.stringify({ who, text })}), true`); await sleep(120);
      }
      await until(async () => (await read()).bubbles.length === 3, 8000, 'three bubbles');
      at = await read();
      assert.deepEqual(at.bubbles.slice(0, 2), ['you: Yes, that would be great.', 'kairos: Okay, on it.'], 'the last three, the growing reply only once');
      assert.equal(at.bubbles[2].length, 'you: '.length + 600, 'a long line is cut');
      await page.evaluate(`window.jarvis.callFloat.bubble({ who: 'you', text: 'Thanks.' }), true`);
      await until(async () => (await read()).bubbles.at(-1) === 'you: Thanks.', 8000, 'the newest bubble');
      await sleep(300); await float.shot('call-float-bubbles-night');
      console.log('PASS: the talk shows as at most three bubbles while the app is minimised.');

      // David, 2026-12-17: your words show as you say them, one bubble per turn rewritten as it grows (the saved line
      // replaces it), and a bubble stays while its line is still being said, then about 8 s more.
      const say = line => page.evaluate(`window.jarvis.callFloat.bubble(${JSON.stringify(line)}), true`);
      for (const text of ['The product', 'The product page', 'The product page, please.']) { await say({ who: 'you', text, turn: 'y9' }); await sleep(120); }
      await say({ who: 'kairos', text: 'Let me check.', turn: 'k9' });
      await until(async () => (await read()).bubbles.at(-1) === 'kairos: Let me check.', 8000, 'the reply bubble');
      at = await read();
      assert.deepEqual(at.bubbles, ['you: Thanks.', 'you: The product page, please.', 'kairos: Let me check.'], 'a turn is one bubble, rewritten as it grows');
      await sleep(9200);
      assert.deepEqual((await read()).bubbles, ['kairos: Let me check.'], 'Kairos is still speaking its line: that bubble stays, the others have gone');
      await page.evaluate("window.__call({ state: 'listening' }), true");
      await sleep(4000);
      assert.deepEqual((await read()).bubbles, ['kairos: Let me check.'], 'once the speaking ends the line is left up to read');
      await until(async () => (await read()).bubbles.length === 0, 12000, 'the line fading some seconds after the speaking ended');
      await page.evaluate('window.__call({}), true');
      console.log('PASS: a line is one bubble as it grows, and stays while it is said and some seconds after.');

      // Moving it: the window moves by exactly the drag, and the place is kept in the profile.
      const drag = (dx, dy) => float.evaluate(`(() => { const n = document.querySelector('${FLOAT} .chat-call-float-light'), r = n.getBoundingClientRect(), x = window.screenX + r.left + 20, y = window.screenY + r.top + 20;
        const fire = (type, sx, sy) => n.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, button: 0, buttons: type === 'pointerup' ? 0 : 1, screenX: sx, screenY: sy }));
        fire('pointerdown', x, y); fire('pointermove', x + ${dx} / 2, y + ${dy} / 2); fire('pointermove', x + ${dx}, y + ${dy}); fire('pointerup', x + ${dx}, y + ${dy});
        n.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); return true; })()`);
      const before = (await read()).row, backs = (await asks()).filter(a => a[0] === 'back').length;
      await drag(-300, -200);
      await until(async () => { const r = (await read()).row; return r.x === before.x - 300 && r.y === before.y - 200; }, 8000, 'the row where it was dropped');
      await until(() => { try { const kept = JSON.parse(fs.readFileSync(path.join(profile, 'call-float.json'), 'utf8')); return kept.x === before.x - 300 && kept.y === before.y - 200; } catch { return false; } }, 8000, 'the place kept in the profile');
      assert.equal((await asks()).filter(a => a[0] === 'back').length, backs, 'a drag is not a press of the light');
      await drag(-9000, -9000);
      await until(async () => { const r = await read(); return r.row.x === r.screen.x && r.row.y === r.screen.y && r.down && r.left; }, 8000, 'kept fully on screen at the top left, opening downward');
      await click(`${FLOAT} [aria-label="Choose a microphone"]`);
      await until(() => float.evaluate(`!!document.querySelector('${FLOAT} .chat-call-menu.is-down')`), 8000, 'the menu opening downward');
      assert.equal(await float.evaluate(`(() => { const r = document.querySelector('${FLOAT} .chat-call-menu').getBoundingClientRect(), row = document.querySelector('.chat-call-float-row').getBoundingClientRect(); return r.top >= row.bottom && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`), true, 'below the row, inside the window');
      await sleep(300); await float.shot('call-float-top-night');
      console.log('PASS: the row stays where it is dropped, its place is kept, and it is held on screen.');

      // The light: back to Kairos. The app's window comes back; in front, it hides the floating call.
      await click(`${FLOAT} .chat-call-float-light`); await asked('back');
      await until(() => !isMinimised(), 10000, 'the app\'s window restored');
      if (await page.evaluate('document.hasFocus()')) await until(() => float.evaluate("document.documentElement.dataset.shown === 'false'"), 8000, 'the floating call hidden with the app in front');
      else console.log('NOTE: this run could not take the keyboard focus, so "hidden while the app is in front" was not seen.');
      // The real mouse: over the light, press, move, release; the cursor is put back where it was. The row is moved
      // onto the main screen first: there a point of the page is a point of the real cursor times the screen's scale.
      const realDrag = async when => {
        const now = (await read()).row; await drag(600 - now.x, 500 - now.y);
        await until(async () => { const r = (await read()).row; return r.x === 600 && r.y === 500; }, 8000, 'the row on the main screen'); await sleep(500);
        await float.evaluate(`(() => { const seen = window.__seen = { move: 0, over: 0, down: 0, up: 0 };
          if (!window.__seenOn) { window.__seenOn = true; const hit = e => !!e.target?.closest?.('.chat-call-float-row > *');
            addEventListener('mousemove', e => { window.__seen.move++; if (hit(e)) window.__seen.over++; }, true); addEventListener('pointerdown', () => window.__seen.down++, true); addEventListener('pointerup', () => window.__seen.up++, true); }
          return true; })()`);
        const spot = await float.evaluate(`(() => { const r = document.querySelector('${FLOAT} .chat-call-float-light').getBoundingClientRect(); return { x: window.screenX + r.left + 20, y: window.screenY + r.top + 20, scale: window.devicePixelRatio }; })()`);
        const start = (await read()).row, px = v => Math.round(v * spot.scale);
        const mouse = `Add-Type -Namespace K -Name M -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e); [DllImport("user32.dll")] public static extern bool GetCursorPos(out System.Drawing.Point p); [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(System.Drawing.Point p); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);' -ReferencedAssemblies System.Drawing; ` +
          `[K.M]::SetProcessDPIAware() | Out-Null; $was = New-Object System.Drawing.Point; [K.M]::GetCursorPos([ref]$was) | Out-Null; ` +
          `[K.M]::SetCursorPos(${px(spot.x) - 90}, ${px(spot.y)}) | Out-Null; Start-Sleep -Milliseconds 200; foreach ($i in 1..6) { [K.M]::SetCursorPos(${px(spot.x)} - 90 + $i * 15, ${px(spot.y)}) | Out-Null; Start-Sleep -Milliseconds 40 }; Start-Sleep -Milliseconds 250; ` +
          // The button is pressed only if the window under the cursor is the app's own (never on whatever else is there).
          `$at = New-Object System.Drawing.Point; [K.M]::GetCursorPos([ref]$at) | Out-Null; $under = [K.M]::WindowFromPoint($at); $owner = 0; [K.M]::GetWindowThreadProcessId($under, [ref]$owner) | Out-Null; $mine = 0; [K.M]::GetWindowThreadProcessId([IntPtr]${hwnd}, [ref]$mine) | Out-Null; ` +
          `if ($owner -ne $mine -or [Math]::Abs($at.X - ${px(spot.x)}) -gt 3 -or [Math]::Abs($at.Y - ${px(spot.y)}) -gt 3) { [K.M]::SetCursorPos($was.X, $was.Y) | Out-Null; "not pressed: the window under the cursor ($($at.X),$($at.Y)) belongs to process $owner, the app is $mine"; exit } ` +
          `[K.M]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 150; ` +
          `foreach ($i in 1..10) { [K.M]::SetCursorPos(${px(spot.x)} - $i * ${px(12)}, ${px(spot.y)} - $i * ${px(8)}) | Out-Null; Start-Sleep -Milliseconds 40 }; Start-Sleep -Milliseconds 200; ` +
          `[K.M]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 200; [K.M]::SetCursorPos($was.X, $was.Y) | Out-Null; "pressed at $($at.X),$($at.Y) on a window of process $owner"`;
        // Someone using the mouse at that moment moves the cursor away: nothing is pressed then, and it is tried again.
        let pressed = '';
        for (let attempt = 0; attempt < 5 && !/^pressed/.test(pressed); attempt++) { if (attempt) await sleep(2500); pressed = execFileSync('powershell', ['-NoProfile', '-Command', mouse], { encoding: 'utf8' }).trim(); }
        assert.match(pressed, /^pressed/, `${when}: ${pressed}; the page saw ${JSON.stringify(await float.evaluate('window.__seen'))}`);
        // The press and the release reached the page and the row went with the cursor. (Where exactly is not asked:
        // a person moving the mouse during the drag takes the row somewhere else, which is the drag working.)
        const end = await until(async () => { const r = (await read()).row, seen = await float.evaluate('window.__seen'); return seen.down >= 1 && seen.up >= 1 && Math.abs(r.x - start.x) + Math.abs(r.y - start.y) >= 40 ? r : null; }, 8000,
          `${when}: the row moved by the real mouse`).catch(async error => { throw new Error(`${error.message}: from ${JSON.stringify(start)}, now ${JSON.stringify((await read()).row)}; the page saw ${JSON.stringify(await float.evaluate('window.__seen'))}; the cursor went to ${JSON.stringify(spot)}; ${pressed}`); });
        assert.equal(await float.evaluate(`document.querySelector('${FLOAT}').classList.contains('is-moving')`), false, `${when}: the real drag ended`);
        return { from: { x: start.x, y: start.y }, to: { x: end.x, y: end.y } };
      };
      // In and out, many times (David, 2026-12-17): back in Kairos it is gone, away it is there, there is only ever
      // the one window, the app is told each time (so it draws no second floating call), and it can be dragged every
      // time: by events in its page each round, and at the end by the real mouse, which is what proves the window
      // still takes the pointer after being hidden and shown.
      await page.evaluate("(window.__outside = [], window.jarvis.callFloat.onOutside(v => window.__outside.push(v)), true)");
      const floats = async () => (await targets(current.debugPort)).filter(t => t.type === 'page' && new URL(t.url).pathname === '/static/call-float.html').length;
      const focusable = await page.evaluate('document.hasFocus()');
      if (!focusable) console.log('NOTE: this run could not take the keyboard focus, so the in-and-out rounds were not run.');
      else {
        let kept = '';   // the program that kept the keyboard, so the app could not come to the front
        for (let round = 1; round <= 8 && !kept; round++) {
          minimise();
          await until(() => float.evaluate("document.documentElement.dataset.shown === 'true'"), 10000, `round ${round}: shown when the app is minimised`);
          assert.equal(await floats(), 1, `round ${round}: one floating window`);
          const from = (await read()).row, by = round % 2 ? 60 : -60;
          await drag(by, by / 2);
          await until(async () => { const r = (await read()).row; return r.x === from.x + by && r.y === from.y + by / 2; }, 8000, `round ${round}: dragged by ${by}, ${by / 2}`);
          assert.equal(await float.evaluate(`document.querySelector('${FLOAT}').classList.contains('is-moving')`), false, `round ${round}: the drag ended`);
          // Half the rounds come back by the light, half by the window itself.
          if (round % 2) { await click(`${FLOAT} .chat-call-float-light`); } else restore();
          await until(() => !isMinimised(), 10000, `round ${round}: the app's window restored`);
          try { await until(() => page.evaluate('document.hasFocus()'), 10000, `round ${round}: the app in front`); }
          catch (error) { kept = otherInFront(); if (!kept) throw error; console.log(`NOT RUN: in and out from round ${round} on, and the real mouse; another window (${kept}) kept the keyboard. Run it when nobody uses the computer.`); break; }
          await until(() => float.evaluate("document.documentElement.dataset.shown === 'false'"), 8000, `round ${round}: hidden with the app in front`);
        }
        if (!kept) {
          const told = await page.evaluate('window.__outside');
          assert.ok(told.length >= 16 && told.every((value, index) => index === 0 || value !== told[index - 1]) && told.at(-1) === false, `the app was told each time, in turn: ${JSON.stringify(told)}`);
          console.log('PASS: in and out eight times: one floating window, gone with the app in front, dragged every time.');

          // The window was hidden and shown many times by now: the real mouse still drags it.
          minimise();
          await until(() => float.evaluate("document.documentElement.dataset.shown === 'true'"), 10000, 'shown for the real drag');
          // It takes the person's own mouse and needs a window that can be seen: only when asked for, with nobody at the computer.
          if (process.env.KAIROS_SHOW_TEST_WINDOWS !== '1') console.log('NOT RUN: the drag by the real mouse. Run this check with KAIROS_SHOW_TEST_WINDOWS=1 when nobody uses the computer.');
          else console.log('PASS: after all that, the real mouse still drags it: ' + JSON.stringify(await realDrag('after eight rounds')));
          await click(`${FLOAT} .chat-call-float-light`);
          await until(() => float.evaluate("document.documentElement.dataset.shown === 'false'"), 8000, 'hidden with the app in front again');
        }
      }
      // The call in the notch (2.4.0 Notch, notch_calls): with "Show calls in the notch" on and the notch up, the real
      // notch window takes the call and the floating call goes; a real press there reaches the app's window; with the
      // setting off, or the notch gone, the floating call is back.
      minimise();
      await until(() => float.evaluate("document.documentElement.dataset.shown === 'true'"), 10000, 'the floating call before the notch takes it');
      assert.equal(await page.evaluate('window.jarvis.callFloat.notchSetting().then(s => s.inNotch)'), false, 'off until the person turns it on');
      await page.evaluate('window.jarvis.usageOverlay.setVisible(true).then(() => true)');
      const notchTarget = await until(async () => (await targets(current.debugPort)).find(t => t.type === 'page' && new URL(t.url).pathname === '/usage-overlay'), 20000, 'the notch window');
      const notch = await Cdp.connect(notchTarget.webSocketDebuggerUrl);
      try {
        await until(() => notch.evaluate("document.body.classList.contains('n2')"), 20000, 'the new notch, with nothing switched on by hand');
        const bar = () => notch.evaluate("(document.querySelector('#notch-shell').hasAttribute('data-call') && document.querySelector('.n-callbar')?.innerText) || ''");
        await sleep(600);
        assert.equal(await bar(), '', 'the notch leaves the call alone while the setting is off');
        assert.equal(await float.evaluate('document.documentElement.dataset.shown'), 'true');
        assert.deepEqual(await page.evaluate('window.jarvis.callFloat.setNotchSetting(true)'), { inNotch: true });
        await until(async () => /Kip is speaking/.test(await bar()), 8000, 'the call in the notch');
        await until(() => float.evaluate("document.documentElement.dataset.shown === 'false'"), 8000, 'the floating call gone while the notch has it');
        await sleep(400); await notch.shot('call-notch-speak');
        const press = async selector => {
          const [x, y] = await notch.evaluate(`(r => [r.left + r.width / 2, r.top + r.height / 2])(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect())`);
          for (const type of ['mousePressed', 'mouseReleased']) await notch.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
        };
        const count = async name => (await asks()).filter(a => a[0] === name).length;
        const mutes = await count('toggleMic');
        await notch.evaluate(`document.querySelector('.n-callbar [aria-label="Mute yourself"]').click(), true`); await sleep(500);
        assert.equal(await count('toggleMic'), mutes, 'a click made by a script asks nothing');
        await press('.n-callbar [aria-label="Mute yourself"]');
        await until(async () => await count('toggleMic') === mutes + 1, 8000, 'Mute pressed in the notch reaching the app');
        await page.evaluate("window.__call({ state: 'muted', micMuted: true }), true");
        await until(async () => /You are muted/.test(await bar()), 8000, 'the notch saying so');
        await page.evaluate('window.__call({}), true');
        const ends = await count('hangup');
        await press('.n-callbar [aria-label="End call"]');
        await until(async () => await count('hangup') === ends + 1, 8000, 'End pressed in the notch reaching the app');
        // The notch goes, and comes back; then the setting goes off.
        await page.evaluate('window.jarvis.usageOverlay.setVisible(false).then(() => true)');
        await until(() => float.evaluate("document.documentElement.dataset.shown === 'true'"), 8000, 'the floating call back when the notch is hidden');
        await page.evaluate('window.jarvis.usageOverlay.setVisible(true).then(() => true)');
        await until(() => float.evaluate("document.documentElement.dataset.shown === 'false'"), 8000, 'and gone again with the notch');
        await page.evaluate('window.jarvis.callFloat.setNotchSetting(false).then(() => true)');
        await until(() => float.evaluate("document.documentElement.dataset.shown === 'true'"), 8000, 'the floating call back with the setting off');
        await until(async () => (await bar()) === '', 8000, 'the notch without the call');
      } finally { notch.close(); await page.evaluate('window.jarvis.usageOverlay.setVisible(false).then(() => true)').catch(() => {}); }
      console.log('PASS: with "Show calls in the notch" on the real notch has the call and the floating call goes; Mute and End there reach the app; both come back as they should.');

      // The call ends: the floating call is hidden wherever the app is.
      minimise();
      await until(() => float.evaluate("document.documentElement.dataset.shown === 'true'"), 10000, 'shown again when the app is minimised');
      assert.equal((await read()).bubbles.length, 0, 'the earlier talk is not shown again');
      await page.evaluate("window.jarvis.callFloat.publish({ active: false }), true");
      // The window goes for good with the call (the next call makes a new one).
      await until(async () => (await floats()) === 0, 8000, 'the floating window gone when the call ends');
      console.log('PASS: the light brings the app back; the floating window is gone when the call ends.');
    } finally { float.close(); browser.close(); }

    await quit(current); current = null;
    console.log('PASS: real desktop app: the floating call window (state, asks, menus, typing, bubbles, moving, hiding).');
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
