// Run with Node 22+: node scripts/phone-tab-theme-tests.cjs
// Uses the real phone page renderer and tab modules with fixture data.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const root = path.resolve(__dirname, '..');
const output = path.join(root, '.kairos-notes', 'shots');
const looks = { night: '#1b1612', light: '#f3eadb' };
const tabs = { crm: '.crm-task', school: '.school-course-row' };
const tabSlugs = Object.keys(tabs);
const python = process.env.KAIROS_TEST_PYTHON || path.join(root, '.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const chromePath = process.env.CHROME_PATH || (process.platform === 'win32'
  ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : 'chromium');
const mime = { '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };

const today = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const crm = {
  tasks: [
    { id: 'proposal', title: 'Send revised proposal', contact: 'customer@example.com', project: 'Proposal', priority: 'high', status: 'active', due_date: today, evidence: [] },
    { id: 'venue', title: 'Book the venue', contact: 'events@example.com', project: 'Offsite', priority: 'medium', status: 'active', evidence: [] },
  ],
  sources: [],
  settings: { timezone: 'America/New_York' },
  runs: [],
  can_connect: true,
};
const fixture = require('../demo/fixtures.js')({ state: { empty: false } }).fixture;
const pythonSource = [
  'import json',
  'from pathlib import Path',
  'from routes.phone_tab_routes import _page',
  'pages = {}',
  'for slug, label in (("crm", "CRM"), ("school", "School")):',
  '    tabs_url = f"/tab-files/{slug}"',
  '    manifest = dict(id=slug, label=label, view_url=f"{tabs_url}/view.js", style="shared",',
  '                    style_url=f"{tabs_url}/view.css" if Path(f"tabs/{slug}/view.css").exists() else None)',
  '    for look in ("night", "light"):',
  '        pages[f"{slug}/{look}"] = _page(manifest, look)',
  'import sys',
  'Path(sys.argv[1]).write_text(json.dumps(pages), encoding="utf-8")',
].join('\n');

async function until(read, label) {
  for (let i = 0; i < 100; i++) {
    const result = await read();
    if (result) return result;
    await delay(100);
  }
  throw new Error('Timed out waiting for ' + label);
}

function readLayout(doc = document, viewport = window) {
  const { documentElement, body } = doc;
  const style = node => viewport.getComputedStyle(node);
  const view = doc.querySelector('#view-content');
  const title = style(view.querySelector('.crm-title, .school-title, .view-header h2'));
  const narrowButtons = [...view.querySelectorAll('button, .btn, [role="button"], [role="tab"], summary')].flatMap(node => {
    const rect = node.getBoundingClientRect();
    return !rect.width || !rect.height || style(node).visibility === 'hidden' ||
      (rect.width >= 44 && rect.height >= 44) ? [] : [node.className + ': ' + rect.width + 'x' + rect.height];
  });
  const overflowing = [documentElement, body, view, ...view.querySelectorAll('*')]
    .filter(node => {
      if (node === documentElement || node === view) return node.scrollWidth > node.clientWidth;
      return node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 1 && style(node).overflowX !== 'visible';
    })
    .map(node => (node.id || node.className?.baseVal || node.className || node.tagName) + ': ' + node.clientWidth + '/' + node.scrollWidth);
  return {
    overflowing, narrowButtons,
    viewport: viewport.innerWidth,
    ground: style(documentElement).getPropertyValue('--phone-ground').trim(),
    titleFont: title.fontFamily,
    titleSize: title.fontSize,
  };
}

async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-phone-tab-'));
  const pageFile = path.join(profile, 'pages.json');
  let pages;
  const apiErrors = [];
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    try {
      const page = url.pathname.match(/^\/api\/phone\/tabs\/(crm|school)\/page$/);
      if (page) {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:");
        response.end(pages[page[1] + '/' + url.searchParams.get('look')]);
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        const value = url.pathname === '/api/tab-school/courses'
          ? fixture(url).map(course => ({ ...course, course_code: 'SD' }))
          : url.pathname === '/api/tab-crm' ? crm
          : url.pathname === '/api/tab-crm/connections' ? { connections: [], models: [] }
          : fixture(url);
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify(value));
        return;
      }
      const tabFile = url.pathname.match(/^\/tab-files\/(crm|school)\/(view\.js|view\.css)$/);
      const file = tabFile ? path.join(root, 'tabs', tabFile[1], tabFile[2]) : path.resolve(root, '.' + url.pathname);
      if (!tabFile && !file.startsWith(path.join(root, 'static') + path.sep)) throw new Error('Outside fixtures');
      const content = fs.readFileSync(file);
      response.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
      response.end(content);
    } catch (error) {
      if (url.pathname.startsWith('/api/')) apiErrors.push(url.pathname + ': ' + error.message);
      response.statusCode = 404;
      response.end();
    }
  });
  let chrome, socket;
  try {
    execFileSync(python, ['-B', '-X', 'utf8', '-c', pythonSource, pageFile], {
      cwd: root, stdio: 'inherit', env: { ...process.env, JARVIS_DATA_DIR: profile, JARVIS_VAULT_DIR: path.join(profile, 'vault') },
    });
    pages = JSON.parse(fs.readFileSync(pageFile, 'utf8'));
    fs.mkdirSync(output, { recursive: true });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const chromeProfile = path.join(profile, 'chrome');
    const chromeLog = path.join(profile, 'chrome.log');
    const shellFlags = /^chrome-headless-shell(?:\.exe)?$/i.test(path.basename(chromePath))
      ? ['--single-process', '--disable-gpu', '--in-process-gpu'] : [];
    chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', '--no-first-run',
      '--no-default-browser-check', '--disable-background-networking', '--enable-logging', '--log-file=' + chromeLog,
      ...shellFlags, '--user-data-dir=' + chromeProfile, 'about:blank'],
    { windowsHide: true, stdio: 'ignore' });
    await once(chrome, 'spawn');
    const active = path.join(chromeProfile, 'DevToolsActivePort');
    const port = await until(() => {
      if (chrome.exitCode !== null) {
        const log = fs.existsSync(chromeLog) ? fs.readFileSync(chromeLog, 'utf8') : '';
        throw new Error(`Chrome exited with ${chrome.exitCode}\n${log}`);
      }
      return fs.existsSync(active) && fs.readFileSync(active, 'utf8').split('\n')[0];
    }, 'Chrome');
    const targets = await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json());
    socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    let sequence = 0;
    const pending = new Map();
    const pageErrors = [];
    socket.onmessage = event => {
      const message = JSON.parse(event.data);
      if (message.method === 'Runtime.exceptionThrown') pageErrors.push(message.params.exceptionDetails.text);
      if (!message.id) return;
      const { resolve, reject, timer } = pending.get(message.id);
      clearTimeout(timer);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    };
    const cdp = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => reject(new Error('Chrome command timed out: ' + method)), 10000);
      pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expression => {
      const { result, exceptionDetails } = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
      return result.value;
    };
    await cdp('Runtime.enable');
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });

    for (const width of [320, 390, 430]) {
      await cdp('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: true });
      for (const slug of tabSlugs) {
        for (const [look, ground] of Object.entries(looks)) {
          const label = slug + '-' + look + '-' + width;
          const url = base + '/api/phone/tabs/' + slug + '/page?look=' + look;
          await cdp('Page.navigate', { url });
          await until(() => evaluate(`location.href === ${JSON.stringify(url)} && !!document.querySelector(${JSON.stringify(tabs[slug])})`), label);
          await evaluate('document.fonts.ready.then(() => true)');
          const state = await evaluate(`(${readLayout})()`);
          assert.equal(state.viewport, width, label);
          assert.equal(state.ground, ground, label + ' palette');
          assert.match(state.titleFont, /Jost/, label + ' title font');
          assert.equal(state.titleSize, '32px', label + ' title size');
          assert.deepEqual(state.overflowing, [], label + ' horizontal overflow');
          assert.deepEqual(state.narrowButtons, [], label + ' 44 px controls');
          if (width === 390) {
            const shot = await cdp('Page.captureScreenshot');
            fs.writeFileSync(path.join(output, label + '.png'), Buffer.from(shot.data, 'base64'));
            const disclosure = slug === 'crm' ? '.crm-more-filters' : '.school-settings';
            await evaluate(`document.querySelector(${JSON.stringify(disclosure + ' > summary')}).click()`);
            const expanded = await evaluate(`(${readLayout})()`);
            assert.deepEqual(expanded.overflowing, [], label + ' expanded disclosure overflow');
            assert.deepEqual(expanded.narrowButtons, [], label + ' expanded disclosure controls');
          }
          console.log('PASS ' + label);
        }
      }
    }
    assert.deepEqual(apiErrors, [], 'Fixture requests');
    assert.deepEqual(pageErrors, [], 'Browser exceptions');
  } finally {
    socket?.close();
    if (chrome?.pid && chrome.exitCode === null) {
      chrome.kill();
      await once(chrome, 'exit');
    }
    server.closeAllConnections();
    server.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
