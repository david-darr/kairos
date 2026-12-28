// Headless Chrome, never Electron. Reuse ui-smoke's isolated fixture server
// and mobile-tabs-checks' actual header assertions at both iPhone sizes.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const Module = require('node:module');
const root = path.resolve(__dirname, '..');
const delay = ms => new Promise(r => setTimeout(r, ms));
const output = path.join(root, 'data', 'ui-review', 'phone-headers-' + Date.now());
require('./run-isolation.cjs').sweepOldRuns(output);
fs.mkdirSync(output, { recursive: true });

async function main() {
  let source = fs.readFileSync(path.join(__dirname, 'ui-smoke.cjs'), 'utf8');
  source = source.slice(0, source.indexOf('app.commandLine.appendSwitch'))
    // Whatever ui-smoke takes from electron (it gained nativeTheme, 9bb5d5c6): this runs under plain Node, so drop the line.
    .replace(/^const \{[^}]*\} = require\(["']electron["']\);.*$/m, '')
    // electron-exit.cjs needs electron too, whatever ui-smoke names it (2026-12-16: it became exitAfterFlush: exitNow).
    .replace(/^const \{[^}]*\} = require\(["']\.\/electron-exit\.cjs["']\);.*$/m, '');
  const harness = new Module(path.join(__dirname, 'phone-header-fixtures.cjs'), module);
  harness.filename = path.join(__dirname, 'phone-header-fixtures.cjs');
  harness.paths = Module._nodeModulePaths(__dirname);
  harness._compile(source + '\nmodule.exports = { server, errors, makesApps };', harness.filename);
  const { server, errors, makesApps } = harness.exports;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const chromePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const profile = path.join(output, 'profile');
  let socket, chrome;
  try {
    chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    chrome.stderr.on('data', data => process.stderr.write(data));
    await new Promise((resolve, reject) => { chrome.once('spawn', resolve); chrome.once('error', reject); });
    const active = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 100 && !fs.existsSync(active); i++) await delay(100);
    const port = fs.readFileSync(active, 'utf8').split('\n')[0];
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    let sequence = 0;
    const pending = new Map();
    socket.onmessage = event => {
      const m = JSON.parse(event.data);
      if (m.id) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
    };
    const cdp = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++sequence; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params }));
    });
    const js = async expression => {
      const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
      return r.result.value;
    };
    const waitFor = async expression => {
      for (let i = 0; i < 150; i++) { if (await js(expression)) return; await delay(100); }
      throw new Error('Timed out: ' + expression);
    };
    await cdp('Network.enable');
    await cdp('Network.setBlockedURLs', { urls: ['https://*', 'http://localhost:*'] });
    await cdp('Page.navigate', { url: base });
    await waitFor("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton')");
    await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'color', color: '#f3eadb' }))");
    const checks = fs.readFileSync(path.join(__dirname, 'mobile-tabs-checks.cjs'), 'utf8');
    const start = checks.indexOf('  const titleRow =');
    const end = checks.indexOf('  for (const [name, w, layout', start);
    let assertions = 0;
    const titleRow = new Function('js', 'ok', checks.slice(start, end) + '\nreturn titleRow;')(js, (value, message) => { assertions++; assert.ok(value, message); });
    const navigate = async (tab, options = {}) => {
      await js(`import('/static/js/app.js').then(m => m.switchTab(${JSON.stringify(tab)}, ${JSON.stringify(options)}))`);
      await delay(550);
    };
    for (const [width, height, safeTop] of [[393, 852, 59], [390, 844, 47]]) {
      await cdp('Emulation.setDeviceMetricsOverride', { width, height: height - safeTop, deviceScaleFactor: 1, mobile: false });
      await js(`document.documentElement.style.cssText += ';--ms-page-height:${height}px;--native-safe-top:${safeTop}px;--native-safe-bottom:34px;--ms-ios-nudge:12px'`);
      // The same tabs as mobile-tabs-checks.cjs (2026-12-02): Home is the launch page on a phone, with no page title
      // (chat-header-checks.cjs checks its header), and Bots is its own mode with its own header checks.
      for (const tab of ['notes', 'calendar', 'email', 'tasks', 'cookbook', 'school', 'tool-store', 'forgeHome']) {
        await navigate(tab);
        await titleRow(`${width}×${height}: ${tab}`, safeTop + 12 + 18);
      }
      for (const section of ['all', 'vault', 'documents', 'google', 'designs']) {
        await navigate('library', { section });
        await titleRow(`${width}×${height}: Library ${section}`, safeTop + 30);
      }
      await js("document.querySelector('.design-card').click()");
      // 2026-12-07: a design covers a phone's screen under floating pills (makesPane.js createMakesPhoneBar) instead of a title row.
      await waitFor("!!document.querySelector('.design-page .makes-phone-bar .makes-phone-close')?.getClientRects().length"); await delay(550);
      const pills = await js(`(() => { const bar = document.querySelector('.design-page .makes-phone-bar'); const close = bar?.querySelector('.makes-phone-close')?.getBoundingClientRect(); const menu = document.querySelector('.ms-menu-btn'); return close ? { top: Math.round(close.top), w: Math.round(close.width), h: Math.round(close.height), fits: [...bar.querySelectorAll('button')].every(b => b.getBoundingClientRect().right <= innerWidth + 1), menu: !menu || menu.hidden || !menu.getClientRects().length } : null; })()`);
      assertions++;
      assert.ok(pills && pills.w >= 44 && pills.h >= 44 && pills.fits && pills.menu && pills.top >= safeTop, `${width}×${height}: Library design view: Close leads its pills below the status bar, with no menu button: ${JSON.stringify(pills)}`);
      for (const [name, section] of [['design', null], ['designs', 'designs']]) {
        if (section) await navigate('library', { section });
        const shot = await cdp('Page.captureScreenshot');
        fs.writeFileSync(path.join(output, `${width}-${name}.png`), Buffer.from(shot.data, 'base64'));
      }
    }
    assert.deepEqual(errors, [], 'Fixture errors');
    console.log(`PASS: ${assertions} header assertions at 393×852 and 390×844. Screenshots: ${output}`);
  } finally {
    socket?.close();
    chrome?.kill(); // Only the child process owned by this test, by PID.
    server.closeAllConnections(); server.close();
    // The fixture server starts makes_frame_server.py the first time a page asks for a chat's makes. ui-smoke's Electron
    // exit ends it; this plain Node process waited on it forever (2026-12-02: the run passed, then timed out at 7 min).
    makesApps.stopBackend();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
