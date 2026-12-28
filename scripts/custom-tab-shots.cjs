// Custom-tab style layer pictures (round 2, settings unit). Renders every installed tab (CRM, School, Studio and, when the add-on
// folder is there, Roblox) plus two sample tabs, at desktop and phone width in Night and Parchment, saves a PNG of each, and
// writes the computed look of the shared parts (cards, buttons, headings, inputs, tables) to look.json so two runs can be compared
// property by property. Run once before a style change and once after:
//   TAB_SHOTS_LABEL=before node scripts/run-electron-test.cjs scripts/custom-tab-shots.cjs
// Output: data/ui-review/tab-shots-<label>/<tab>-<look>-<desktop|phone>.png and look.json. Synthetic API; no user data.
const { scriptSrc } = require('./app-page-policy.cjs');
const { app, BrowserWindow, session } = require('electron');
const { exitAfterFlush } = require('./electron-exit.cjs');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const root = path.resolve(__dirname, '..');
const label = process.env.TAB_SHOTS_LABEL || 'run';
const output = path.join(root, 'data', 'ui-review', 'tab-shots-' + label);
const fixture = require('../demo/fixtures.js')({ state: { empty: false } }).fixture;
const errors = [], outside = [];
const now = Date.now() / 1000;
const day = new Date().toISOString().slice(0, 10);
const samples = path.join(__dirname, 'fixtures', 'custom-tab-samples');

// Tab folders by slug. Roblox lives in an add-on package; it is skipped when that folder is missing.
const FOLDERS = {
  crm: path.join(root, 'tabs', 'crm'), school: path.join(root, 'tabs', 'school'), studio: path.join(root, 'tabs', 'studio'),
  roblox: path.join(root, 'addon_packages', 'roblox', 'tabs', 'roblox'),
  sample_plain: path.join(samples, 'sample_plain'), sample_own: path.join(samples, 'sample_own'), sample_styled: path.join(samples, 'sample_styled'),
};
const OWN_STYLE = new Set(['sample_own']);
const slugs = Object.keys(FOLDERS).filter((slug) => fs.existsSync(path.join(FOLDERS[slug], 'view.js')));
const svg = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>';
const tabList = slugs.map((slug) => ({ id: slug, label: slug, icon_svg: svg, user_tab: false, format: 'folder',
  view_url: `/tab-files/${slug}/view.js`, style_url: fs.existsSync(path.join(FOLDERS[slug], 'view.css')) ? `/tab-files/${slug}/view.css` : null,
  ...(OWN_STYLE.has(slug) ? { style: 'own' } : {}) }));

const task = (id, title, extra) => ({ id, owner: 'local', title, contact: 'customer@example.com', project: 'Proposal', priority: 'high',
  priority_reason: 'Requested deadline.', status: 'active', due_date: day, deadline_text: 'Friday', deadline_kind: 'explicit', notes: '',
  source_id: 'source1', evidence: [{ message_id: 'm1', quote: 'Please send it by Friday.', label: 'Work inbox', sent_at: new Date().toISOString() }],
  overrides: [], snoozed_until: null, proposal: null, ...extra });
const crm = { tasks: [task('t1', 'Send revised proposal'), task('t2', 'Book the venue', { priority: 'medium', due_date: null, project: 'Offsite' }),
  task('t3', 'Pay the invoice', { status: 'done', priority: 'low' })], sources: [{ id: 'source1', label: 'Work inbox', kind: 'email', enabled: true, last_scan_at: now }],
  settings: { endpoint_id: 'model1', timezone: 'America/New_York', review_all: false, auto_scan: false, lookback_days: 14, interval_minutes: 30 },
  runs: [], failed_messages: 0, can_connect: true, scanning: false };
const studioProject = { id: 'aaaaaaaaaaaa', owner: 'local', title: 'Launch teaser', look: 'sport', bpm: 120, fps: 30, aspects: ['16:9'], cast: [],
  beats: [{ id: 'b1', kind: 'title', text: 'Hello', bars: 2 }], music: { mood: 'calm', volume: .5 }, version: 1, updated: now, created: now };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost'), p = url.pathname;
  if (p.startsWith('/api/')) {
    res.setHeader('Content-Type', 'application/json');
    let value;
    if (p === '/api/system/custom-tabs') value = tabList;
    else if (p === '/api/chat/live/snapshot') value = { type: 'snapshot', runs: {} };
    else if (p === '/api/chat/live/events') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('data: {"type":"snapshot","runs":{}}\n\n'); return; }
    else if (p === '/api/tab-crm') value = crm;
    else if (p === '/api/tab-crm/connections') value = { connections: [{ kind: 'email', id: 'email1', label: 'Work inbox' }], models: [{ id: 'model1', name: 'Claude', kind: 'claude_cli' }] };
    else if (p === '/api/tab-studio/looks') value = { default: 'sport', looks: [{ id: 'sport', name: 'Sport' }] };
    else if (p === '/api/videos/ffmpeg') value = { found: false, message: 'Windows: `winget install ffmpeg`. macOS: `brew install ffmpeg`. Debian: `sudo apt install ffmpeg`.' };
    else if (p === '/api/videos') value = [studioProject];
    else if (/^\/api\/tab-studio\/videos\/[^/]+\/resources$/.test(p)) value = { assets: [], renders: [], jobs: [], thumbnail: null };
    else if (p === '/api/designs') value = [];
    else if (p === '/api/tab-studio/features') value = { studio_drafts: false, studio_storyboard: false, studio_compare: false, delivery_digest: false };
    else if (p === '/api/style-packs') value = { packs: [], built_in: [] };
    else if (p.startsWith('/api/tab-studio/tokens/')) value = { variables: {}, font_css: '' };
    else if (p.startsWith('/api/addons/roblox/files/')) {
      const file = path.join(root, 'addon_packages', 'roblox', p.slice('/api/addons/roblox/files/'.length));
      res.setHeader('Content-Type', 'text/javascript'); res.end(fs.readFileSync(file)); return;
    }
    else {
      try { value = fixture(url); } catch (error) { errors.push(p + ': ' + error.message); res.writeHead(404); value = { detail: 'Missing fixture' }; }
    }
    res.end(JSON.stringify(value)); return;
  }
  const tabFile = p.match(/^\/tab-files\/([a-z][a-z0-9_]*)\/(view\.js|view\.css)$/);
  const file = tabFile && FOLDERS[tabFile[1]] ? path.join(FOLDERS[tabFile[1]], tabFile[2])
    : path.resolve(root, p === '/' ? 'static/index.html' : '.' + decodeURIComponent(p));
  if (!tabFile && !file.startsWith(path.join(root, 'static') + path.sep)) { res.writeHead(404); res.end(); return; }
  try {
    res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.jpg': 'image/jpeg', '.png': 'image/png' })[path.extname(file)] || 'application/octet-stream');
    res.setHeader('Content-Security-Policy', `default-src 'self'; script-src ${scriptSrc(p)}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:`);
    res.setHeader('Cache-Control', 'no-store');
    res.end(fs.readFileSync(file));
  } catch { res.writeHead(404); res.end(); }
});
app.setPath('userData', require('./run-isolation.cjs').perRunDir(path.join(root, 'data', 'tab-shots-profile'), { removeAtExit: true }));  // per run (2026-12-10)
app.commandLine.appendSwitch('force-device-scale-factor', '1');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// The shared parts a tab can use, read as computed style. First match of each selector inside the tab's root.
const PARTS = ['h1', '.view-header h2', 'h3', '.card', '[class$="-card"]', '.panel', '.empty-state', 'button', '.btn', '.btn.primary', '.primary',
  'input:not([type=checkbox]):not([type=radio])', 'select', 'textarea', 'table', 'th', 'td', '.meta', 'li'];
const PROPS = ['backgroundColor', 'backgroundImage', 'color', 'borderRadius', 'borderTopColor', 'borderTopWidth', 'boxShadow', 'fontFamily', 'fontStyle',
  'fontSize', 'fontWeight', 'paddingTop', 'paddingLeft', 'minHeight', 'height', 'width'];
const readLook = `(() => { const root = document.querySelector('#view-content[data-custom-tab]'); const out = {};
  for (const sel of ${JSON.stringify(PARTS)}) { const n = root && root.querySelector(sel); if (!n) continue;
    const cs = getComputedStyle(n); out[sel] = Object.fromEntries(${JSON.stringify(PROPS)}.map(p => [p, cs[p]])); }
  const rs = root ? getComputedStyle(root) : null; out['@root'] = rs ? { color: rs.color, fontFamily: rs.fontFamily, gap: rs.gap, backgroundColor: rs.backgroundColor } : null;
  out['@attr'] = root ? { customTab: root.dataset.customTab, tabStyle: root.dataset.tabStyle || null } : null; return out; })()`;

app.whenReady().then(async () => {
  fs.mkdirSync(output, { recursive: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
    if (details.url.startsWith(base + '/')) return cb({});
    outside.push(details.url); cb({ cancel: true });
  });
  const win = new BrowserWindow({ width: 1440, height: 900, show: false, useContentSize: true,
    webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false } });
  win.webContents.on('console-message', (details) => { if (details.level === 'error') errors.push(details.message); });
  const js = (code) => win.webContents.executeJavaScript(code);
  const looks = {};
  try {
    await win.loadURL(base);
    await js("document.getElementById('onboarding-overlay')?.classList.add('hidden')");
    await delay(1500);
    for (const lookName of ['night', 'parchment']) {
      await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(lookName === 'night' ? 'night' : 'default')} }))`);
      for (const [size, w, h] of [['desktop', 1440, 900], ['phone', 390, 844]]) {
        win.setContentSize(w, h); await delay(500);
        for (const slug of slugs) {
          await js(`import('/static/js/app.js').then(m => m.switchTab(${JSON.stringify(slug)}))`);
          await delay(2200);
          const name = `${slug}-${lookName}-${size}`;
          looks[name] = await js(readLook);
          // TAB_SHOTS_PROBE='slug-look-size=<javascript>' prints what that expression returns for that picture (debugging a difference).
          const probe = process.env.TAB_SHOTS_PROBE;
          if (probe && probe.startsWith(name + '=')) console.log(name + ' probe: ' + JSON.stringify(await js(probe.slice(name.length + 1))));
          fs.writeFileSync(path.join(output, name + '.png'), (await win.webContents.capturePage()).toPNG());
        }
      }
    }
    fs.writeFileSync(path.join(output, 'look.json'), JSON.stringify(looks, null, 1));
    fs.writeFileSync(path.join(output, 'errors.json'), JSON.stringify({ errors, outside }, null, 1));
    console.log(`PASS: ${slugs.length} tabs x 2 looks x 2 sizes saved to ${output}`);
    console.log('Tabs: ' + slugs.join(', ') + (errors.length ? `\nConsole or fixture errors: ${errors.length} (see errors.json)` : ''));
  } catch (error) {
    console.error(error); process.exitCode = 1;
  } finally { win.destroy(); server.close(); exitAfterFlush(process.exitCode || 0); }
});
