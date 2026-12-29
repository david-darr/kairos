// The usage screens at phone widths and at 200% text (Token audit row 31): the REAL usageScreens.js and its CSS, drawn against a
// faked fetch in a panel as wide as the window, both themes. Not the whole app: the screens' own layout is what is measured.
//
//   node_modules\electron\dist\electron.exe scripts/usage-screens-width-checks.cjs     (takes one Electron test slot)
//
// At 320, 390, 402 and 768 px, and at 200% zoom: nothing sticks out sideways, no text is cut off, and every button and input is
// at least 44 px high. Pictures go to USAGE_SHOTS (default data/ui-review/usage-widths). VoiceOver and the native iPad and iPhone
// screens are NOT covered here.
const { app, BrowserWindow } = require('electron');
require('./electron-exit.cjs');   // an uncaught error fails the run instead of opening an error box
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const slots = require('./electron-slots.cjs');

const root = path.resolve(__dirname, '..');
const shots = process.env.USAGE_SHOTS || path.join(root, 'data', 'ui-review', 'usage-widths');
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.json': 'application/json' };

const DATA = {
  '/api/sessions/s1/context': { available: true, used_tokens: 137400, capacity_tokens: 200000, percent: 68.7 },
  '/api/sessions/s1/context/inspect': { estimated: true, parts: [
    { part: 'system prompt and tools', measured: true, size: { tokens: 25000 } },
    { part: 'conversation', measured: true, size: { tokens: 111000 }, replay_budget: { tokens: 40000 } },
    { part: 'saved tool results', count: 34, groups: [{ label: 'run_shell_command', count: 21 }, { label: 'read_file_with_a_very_long_tool_name_that_has_no_spaces_in_it', count: 9 }] }] },
  '/api/usage-screens/features': { on: ['usage_screens', 'context_inspector', 'context_rebuild_queue'] },
  '/api/sessions/s1/context/rebuild': { available: true, queued: false, revision: 'r1', kind: 'trim', current: 137400, capacity: 200000, projected: 66400, results: 21,
    messages_kept: 12, request: 'Update the type scale across the site and check the phone layout, too. Keep the mobile title on two lines' },
  '/api/runs': [{ id: 'r1' }],
  '/api/runs/r1': { attempts_known: true, usage_complete: 0, attempts: [
    { input_tokens: 128000, output_tokens: 3400, cache_read_tokens: 96000, status: 'finished', seconds: 42, purpose: 'reply' },
    { input_tokens: 9000, output_tokens: null, status: 'failed', seconds: 3, purpose: 'summary' }] },
  '/api/bot-assignments/a1/work': { rows: [
    { id: 'a1', depth: 0, title: 'Put together the launch plan and the announcement for the spring release', state: 'running', attempts: 2, revision: 3 },
    { id: 'a2', depth: 1, title: 'Research competitor announcements', state: 'done', attempts: 1 },
    { id: 'a3', depth: 2, title: 'Summarise what they claimed', state: 'queued', attempts: 0 }],
    usage: { input_tokens: 3200000, output_tokens: 48000, cache_read_tokens: 910000, provider_calls: 41, unknown_token_runs: 2 } },
  '/api/bot-assignments/a1/budget': { ceiling: 3500000, observed_input: 3200000, reserved: 200000, left: 100000, paused: true },
};

const page = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/static/css/kairos-theme.css"><link rel="stylesheet" href="/static/css/redesign.css"><link rel="stylesheet" href="/static/css/usage-screens.css"><link rel="stylesheet" href="/static/css/drawn-states.css">
<style>html,body{margin:0;min-height:100%}body{padding:12px;background:var(--bg);color:var(--text);font-family:var(--rd-font,system-ui)}#panel{display:grid;gap:24px;min-width:0}</style>
<main id="panel"><div id="chat"></div><div id="team"></div></main>
<script type="module">
  const data = ${JSON.stringify(DATA)};
  const real = window.fetch;
  window.fetch = async (input, init) => { const url = new URL(String(input?.url || input), location.origin), found = data[url.pathname];
    if (url.pathname.endsWith('/context/rebuild') && (init?.method || 'GET') !== 'GET') found.queued = init.method === 'POST';
    return url.pathname.startsWith('/api/') ? new Response(JSON.stringify(found ?? { detail: 'Not found' }), { status: found ? 200 : 404, headers: { 'Content-Type': 'application/json' } }) : real(input, init); };
  const look = await import('/static/js/appearance.js');
  window.setLook = mode => look.updateAppearance({ mode });
  const M = await import('/static/js/usageScreens.js');
  const side = { register: (id, { node }) => { document.getElementById('chat').append(node); return { update() {}, remove: () => node.remove() }; }, request() {}, dismiss() {} };
  const chat = M.mountChatDetails(side, { sessionId: () => 's1', details: () => {} });
  chat.open();
  await M.mountTeamUsage(document.getElementById('team'), { assignmentId: 'a1' });
  window.ready = true;
</script>`;

const server = http.createServer((request, response) => {
  const route = decodeURIComponent(new URL(request.url, 'http://x').pathname);
  if (route === '/') return response.writeHead(200, { 'Content-Type': 'text/html' }).end(page);
  const file = path.join(root, path.normalize(route));
  if (!file.startsWith(path.join(root, 'static') + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return response.writeHead(404).end();
  response.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(fs.readFileSync(file));
});

// What is wrong with the page as it stands: sideways overflow, cut-off text, short targets.
const PROBE = `(() => {
  const out = [], width = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > width + 1) out.push('page scrolls sideways: ' + document.documentElement.scrollWidth + ' > ' + width);
  for (const n of document.querySelectorAll('#panel *')) {
    if (!n.getClientRects().length || n.closest('.us-sr, svg')) continue;
    const r = n.getBoundingClientRect(), name = (n.getAttribute('class') || n.tagName) + ' "' + (n.textContent || '').trim().slice(0, 30) + '"';
    if (r.right > width + 1 || r.left < -1) out.push('off screen: ' + name);
    else if (n.scrollWidth > n.clientWidth + 1 && n.clientWidth > 0) out.push('cut off or spilling: ' + name + ' ' + n.scrollWidth + ' > ' + n.clientWidth);
    if (n.matches('button, input') && r.height < 44) out.push('target under 44 px: ' + name + ' ' + Math.round(r.height));
  }
  return out.slice(0, 12);
})()`;

app.setPath('userData', fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'kairos-usage-widths-')));
app.commandLine.appendSwitch('no-proxy-server');
const delay = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  let failures = 0;
  slots.takeSlots({ suite: 'usage-screens-width-checks' });
  try {
    fs.mkdirSync(shots, { recursive: true });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    console.log('server up');
    const win = new BrowserWindow({ width: 900, height: 900, show: true, opacity: 0, x: 40, y: 40, focusable: false, webPreferences: { offscreen: false, backgroundThrottling: false } });
    win.webContents.debugger.attach('1.3');
    const view = (width, zoom) => win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: Math.round(width / zoom), height: Math.round(900 / zoom), deviceScaleFactor: zoom, mobile: false });
    console.log('loading');
    // A new profile's network service can restart under the first load: try again.
    for (let i = 0; ; i++) try { await win.loadURL(`http://127.0.0.1:${server.address().port}/`); break; } catch (error) { if (i === 2) throw error; await delay(1000); }
    for (let i = 0; i < 100 && !await win.webContents.executeJavaScript('!!window.ready && !!document.querySelector(".us-ring-head")'); i++) await delay(100);
    assert.ok(await win.webContents.executeJavaScript('!!document.querySelector(".us-ring-head") && !!document.querySelector(".us-allowance")'), 'both screens drew');
    console.log('drawn');
    for (const [theme, look] of [['default', 'parchment'], ['night', 'night']]) {
      await win.webContents.executeJavaScript(`window.setLook('${theme}'), true`);
      // 200% text: a 780 px window at 200% lays out as 390; 640 as 320, the narrowest.
      for (const [label, width, zoom] of [['320', 320, 1], ['390', 390, 1], ['402', 402, 1], ['768', 768, 1], ['200pct-390', 780, 2], ['200pct-320', 640, 2]]) {
        await view(width, zoom);
        for (const tab of ['context', 'next', 'queued', 'usage', 'controls']) {
          // Screen 03: its preview, then queued; Undo puts it back for the next size.
          const step = { next: 'preview', queued: 'apply' }[tab];
          if (step) await win.webContents.executeJavaScript(`document.querySelector('[data-rebuild="${step}"]').click(), true`);
          else await win.webContents.executeJavaScript(`document.querySelector('.us-tab[data-tab="${tab}"]').click(), true`);
          if (tab === 'context') await win.webContents.executeJavaScript(`(() => { document.querySelector('.us-row[data-key="results"]')?.click(); document.querySelector('.us-toggle')?.click(); return true; })()`);
          await delay(350);
          const wrong = await win.webContents.executeJavaScript(PROBE);
          if (wrong.length) { failures++; console.error(`${look} ${label} ${tab}:\n  ${wrong.join('\n  ')}`); }
          const shot = await win.webContents.debugger.sendCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
          fs.writeFileSync(path.join(shots, `${tab}-${label}-${look}.png`), Buffer.from(shot.data, 'base64'));
          if (tab === 'context') await win.webContents.executeJavaScript(`(() => { document.querySelector('.us-row[data-key="results"]')?.click(); return true; })()`);
          if (tab === 'queued') {
            assert.ok(await win.webContents.executeJavaScript(`/Queued/.test(document.querySelector('.us-queued')?.textContent)`), 'Queued and Undo stand in place of Apply');
            await win.webContents.executeJavaScript(`document.querySelector('[data-rebuild="undo"]').click(), true`); await delay(150);
            assert.ok(await win.webContents.executeJavaScript(`!!document.querySelector('[data-rebuild="apply"]')`), 'undone: it can be applied again');
            await win.webContents.executeJavaScript(`document.querySelector('[data-rebuild="cancel"]').click(), true`);
          }
        }
      }
    }
    console.log(failures ? `FAIL: usage screens widths (${failures} views with problems).` : 'PASS: usage screens at 320, 390, 402, 768 px and 200% zoom, both themes (60 views).');
  } finally { server.close(); slots.releaseSlots(); }
  app.exit(failures ? 1 : 0);
}).catch(error => { slots.releaseSlots(); console.error(error); app.exit(1); });
