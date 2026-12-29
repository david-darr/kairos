// UI performance bench for the 2.4.0 screens (2026-12-18). Not a test: it measures and prints, it never fails on a
// number. A real backend (the scripted-model fixture) on a free port with temp data and every host feature on, a long
// seeded chat (code, tool cards, files, pictures), and one Electron window driven through the DevTools protocol.
//   node scripts/bench_ui_perf.cjs [--turns 200] [--out folder] [--trace] [--profile] [--diag] [--still]
// Run with plain Node: it takes one Electron test slot (electron-slots.cjs) and starts Electron on itself.
// For each scenario it reports frame times (requestAnimationFrame gaps), long tasks, layout and style
// recalculation counts and times (Performance.getMetrics); with --trace, paints, raster and GPU time from a Chrome
// trace (saved beside the result); with --profile, the JS functions with the most self time. --diag lists the running
// animations on Home, the chat and Kip; --still measures the idle chat again with every animation paused.
const path = require('node:path');
const fs = require('node:fs');
const root = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : fallback; };

if (!process.versions.electron) {
  const slots = require('./electron-slots.cjs');
  slots.takeSlots({ suite: 'bench_ui_perf' });
  const result = require('node:child_process').spawnSync(require('../electron/node_modules/electron'), [__filename, ...argv],
    { stdio: 'inherit', windowsHide: true, timeout: 1800000 });
  slots.releaseSlots();
  process.exit(result.status || (result.error ? 1 : 0));
}

const { app, BrowserWindow, contentTracing } = require('electron');
require('./electron-out-of-sight.cjs');
const os = require('node:os');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const TURNS = Number(arg('turns', 200));
const TRACE = argv.includes('--trace');
const PROFILE = argv.includes('--profile');
const output = path.resolve(arg('out', path.join(root, 'data', 'ui-perf', 'run-' + Date.now())));
fs.mkdirSync(path.join(output, 'userData'), { recursive: true });
app.setPath('userData', path.join(output, 'userData'));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let win, backend, data, log, base, cdp;
const js = code => win.webContents.executeJavaScript(code, true);
async function waitFor(code, timeout = 30000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) { if (await js(code)) return; await delay(50); }
  throw new Error('Timed out: ' + code);
}
async function api(route, body) {
  const response = await fetch(base + route, body === undefined ? {} : body instanceof FormData ? { method: 'POST', body } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(route + ': ' + response.status + ' ' + await response.text());
  return response.json();
}
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  if ([8420, 8430, 8440, 8473, 8477].includes(port)) return freePort();
  return port;
}
async function turn(id, message, attachments = []) {
  await api('/api/chat/live', { session_id: id, message, attachment_ids: attachments, references: [], request_id: crypto.randomUUID() });
  const until = Date.now() + 30000;
  while (Date.now() < until) {
    const run = (await api('/api/chat/live/snapshot')).runs?.[id];
    if (run && run.status !== 'processing') return;
    await delay(25);
  }
  throw new Error('Turn timed out: ' + message);
}

// In-page probes: rAF gaps and long tasks between start() and stop().
const PROBE = `(() => {
  if (window.__perf) return true;
  const p = window.__perf = { frames: [], long: [], on: false, last: 0 };
  new PerformanceObserver(l => { if (p.on) for (const e of l.getEntries()) p.long.push(e.duration); }).observe({ type: 'longtask' });
  const tick = t => { if (p.on) { if (p.last) p.frames.push(t - p.last); p.last = t; } requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  p.start = () => { p.frames = []; p.long = []; p.last = 0; p.on = true; };
  p.stop = () => { p.on = false; const f = p.frames.slice().sort((a, b) => a - b); const q = x => Math.round((f[Math.min(f.length - 1, Math.floor(f.length * x))] || 0) * 10) / 10;
    return { frames: f.length, p50: q(.5), p95: q(.95), max: Math.round(f.at(-1) || 0), janky: f.filter(x => x > 25).length,
      longTasks: p.long.length, longTotal: Math.round(p.long.reduce((a, b) => a + b, 0)), longMax: Math.round(Math.max(0, ...p.long)) }; };
  return true;
})()`;

async function metrics() {
  const { metrics: list } = await cdp.sendCommand('Performance.getMetrics');
  return Object.fromEntries(list.map(m => [m.name, m.value]));
}
const TRACE_CATEGORIES = ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'cc', 'gpu', 'viz', 'blink'];
function summariseTrace(file) {
  const events = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = Array.isArray(events) ? events : events.traceEvents;
  const rendererPid = list.find(e => e.name === 'TracingStartedInBrowser')?.args?.data?.frames?.[0]?.processId;
  let paints = 0, raster = 0, gpu = 0, layouts = 0, styles = 0, compositeLayers = 0, mainBusy = 0;
  for (const e of list) {
    const dur = (e.dur || 0) / 1000;
    if (e.name === 'Paint' && e.ph === 'X') {
      paints++;
    } else if (e.name === 'RasterTask' || e.name === 'TileManager::RunRasterTask') raster += dur;
    else if (e.name === 'GPUTask' || e.name === 'GpuChannel::ExecuteDeferredRequest') gpu += dur;
    else if (e.name === 'Layout' && e.ph === 'X') layouts++;
    else if (e.name === 'UpdateLayoutTree' && e.ph === 'X') styles++;
    else if (e.name === 'Layerize' || e.name === 'CompositeLayers') compositeLayers += dur;
    else if (e.name === 'RunTask' && (!rendererPid || e.pid === rendererPid) && e.cat?.includes('toplevel')) mainBusy += dur;
  }
  return { paints, rasterMs: Math.round(raster), gpuMs: Math.round(gpu), layouts, styles, layerizeMs: Math.round(compositeLayers) };
}

const results = {};
async function scenario(name, run) {
  await js(PROBE);
  if (TRACE) await contentTracing.startRecording({ included_categories: TRACE_CATEGORIES });
  if (PROFILE) { await cdp.sendCommand('Profiler.enable'); await cdp.sendCommand('Profiler.setSamplingInterval', { interval: 200 }); await cdp.sendCommand('Profiler.start'); }
  const before = await metrics();
  await js('window.__perf.start(), true');
  const t0 = Date.now();
  const extra = await run();
  const frames = await js('window.__perf.stop()');
  const after = await metrics();
  const d = k => after[k] - before[k];
  const row = { wallMs: Date.now() - t0, ...frames, layouts: d('LayoutCount'), styleRecalcs: d('RecalcStyleCount'),
    layoutMs: Math.round(d('LayoutDuration') * 1000), styleMs: Math.round(d('RecalcStyleDuration') * 1000),
    scriptMs: Math.round(d('ScriptDuration') * 1000), taskMs: Math.round(d('TaskDuration') * 1000),
    nodes: after.Nodes, listeners: after.JSEventListeners, ...(extra || {}) };
  if (PROFILE) {
    const { profile } = await cdp.sendCommand('Profiler.stop');
    fs.writeFileSync(path.join(output, name + '.cpuprofile'), JSON.stringify(profile));
    const self = new Map(), dt = {};
    profile.samples.forEach((id, i) => { dt[id] = (dt[id] || 0) + (profile.timeDeltas[i] || 0); });
    for (const node of profile.nodes) {
      const f = node.callFrame, key = `${f.functionName || '(anon)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}`;
      self.set(key, (self.get(key) || 0) + (dt[node.id] || 0) / 1000);
    }
    row.topSelf = [...self].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `${Math.round(v)} ${k}`);
  }
  if (TRACE) {
    const file = await contentTracing.stopRecording(path.join(output, name + '.trace.json'));
    Object.assign(row, summariseTrace(file));
  }
  results[name] = row;
  console.log(name.padEnd(18), JSON.stringify(row));
}

async function typeInto(selector, text) {
  await js(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); i.focus(); return !!i; })()`);
  for (const ch of text) {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: ch });
    win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: ch });
    await delay(70);
  }
  await delay(300);
}
const nav = (tab, extra = {}) => js(`document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: ${JSON.stringify({ tab, ...extra })} })), true`);

app.whenReady().then(async () => {
  let code = 0;
  try {
    const port = await freePort(); base = 'http://127.0.0.1:' + port;
    data = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-ui-perf-'));
    fs.mkdirSync(path.join(data, 'vault'));
    // Every host feature on, as the 2.4.0 preview runs.
    const names = require('node:child_process').execFileSync(path.join(root, '.venv', 'Scripts', 'python.exe'),
      ['-B', '-c', 'import json,sys; sys.path.insert(0, "."); from core.host_features import FEATURES; print(json.dumps(sorted(FEATURES)))'],
      { cwd: root, env: { ...process.env, JARVIS_DATA_DIR: data }, encoding: 'utf8' });
    fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ host_features: Object.fromEntries(JSON.parse(names).map(n => [n, true])) }));
    log = fs.openSync(path.join(output, 'backend.log'), 'w');
    const env = { ...process.env, JARVIS_DATA_DIR: data, JARVIS_VAULT_DIR: path.join(data, 'vault'), APP_PORT: String(port), JARVIS_INSTANCE: 'uiperf' };
    delete env.JARVIS_UI_SECRET;
    backend = spawn(path.join(root, '.venv', 'Scripts', 'python.exe'), ['-m', 'uvicorn', 'cli_backend_fixture:app', '--app-dir', 'scripts', '--host', '127.0.0.1', '--port', String(port)],
      { cwd: root, env, windowsHide: true, stdio: ['ignore', log, log] });
    let healthy = false;
    for (const until = Date.now() + 90000; Date.now() < until;) {
      if (backend.exitCode !== null) throw new Error('Backend exited; see backend.log');
      try { healthy = (await fetch(base + '/api/health')).status === 200; } catch { /* Starting. */ }
      if (healthy) break;
      await delay(200);
    }
    if (!healthy) throw new Error('Backend health timeout');
    await api('/api/settings/onboarding-complete', {});
    const endpoint = (await api('/api/models/choices')).find(e => e.name === 'Scripted model');
    await fetch(base + '/api/models/' + endpoint.id + '/image-support', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
    const chat = await api('/api/sessions', {});
    await api('/api/sessions/' + chat.id + '/model', { model_endpoint_id: endpoint.id, model_override: null });
    const png = fs.readFileSync(path.join(root, 'static', 'img', 'app-512.png'));
    const seedStart = Date.now();
    for (let i = 0; i < TURNS; i++) {
      let attachments = [];
      if (i % 10 === 5) {
        const form = new FormData(); form.append('file', new Blob([png], { type: 'image/png' }), `shot-${i}.png`);
        attachments = [(await api('/api/chat/attachments', form)).id];
      }
      const kind = i % 6;
      await turn(chat.id, attachments.length ? `Here is a picture ${i}` : kind === 1 ? 'tool' : kind === 3 ? `file note-${i}.md A note body for turn ${i}` : `lines ${[30, 12, 45, 8, 25][i % 5]}`, attachments);
    }
    console.log(`seeded ${TURNS} turns in ${Math.round((Date.now() - seedStart) / 1000)} s`);

    win = new BrowserWindow({ width: 1440, height: 900, x: -3000, y: 0, show: true, opacity: 0, skipTaskbar: true,
      webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false } });
    await win.loadURL(base + '/');
    cdp = win.webContents.debugger; cdp.attach('1.3');
    await cdp.sendCommand('Performance.enable');
    await waitFor("document.querySelector('#view-content')?.children.length > 0 && document.querySelector('#onboarding-overlay')?.classList.contains('hidden')");
    await js(PROBE);
    await delay(3000);

    // Home: idle, then typing in its prompt bar.
    await nav('home'); await delay(2500);
    if (argv.includes('--diag')) {
      const ANIMS = `document.getAnimations().filter(a => a.playState === 'running').map(a => { const t = a.effect?.target; const host = t?.closest('svg')?.parentElement; const r = t?.getBoundingClientRect(); const path = []; for (let n = host; n && path.length < 4; n = n.parentElement) path.push(n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + (typeof n.className === 'string' && n.className ? '.' + n.className.split(' ').slice(0, 2).join('.') : ''));
        return (a.animationName || a.transitionProperty) + ' ' + path.join(' < ') + ' rect ' + (r ? [r.x, r.y, r.width, r.height].map(Math.round).join(',') : '') + ' vis ' + t?.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }); })`;
      console.log('home animations', JSON.stringify(await js(ANIMS), null, 1));
      await nav('chat', { sessionId: chat.id }); await delay(3000);
      console.log('chat animations', JSON.stringify(await js(ANIMS), null, 1));
      await nav('kip'); await delay(3000);
      console.log('kip animations', JSON.stringify(await js(ANIMS), null, 1));
      await nav('home'); await delay(2500);
    }
    await scenario('home-idle', () => delay(4000));
    await scenario('home-typing', () => typeInto('#chat-input', 'what is on my plate today and tomorrow'));
    await js("(() => { const i = document.querySelector('#chat-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");

    // Opening the long chat (with the /api calls it makes).
    await scenario('chat-open', async () => {
      await js('performance.clearResourceTimings(), true');
      await nav('chat', { sessionId: chat.id });
      await waitFor(`document.querySelectorAll('#chat-messages .msg').length >= ${TURNS * 2 - 2}`, 60000);
      await delay(1500);
      const apis = await js(`performance.getEntriesByType('resource').filter(e => e.name.includes('/api/')).map(e => ({ url: e.name.replace(location.origin, '').slice(0, 70), ms: Math.round(e.duration), kb: Math.round(e.transferSize / 1024) }))`);
      fs.writeFileSync(path.join(output, 'chat-open-api.json'), JSON.stringify(apis, null, 2));
      const slow = apis.slice().sort((a, b) => b.ms - a.ms)[0];
      return { messages: await js("document.querySelectorAll('#chat-messages .msg').length"), apiCalls: apis.length,
        apiKb: apis.reduce((a, b) => a + b.kb, 0), slowestApi: slow ? `${slow.url} ${slow.ms}ms ${slow.kb}kB` : '' };
    });
    await waitFor("document.querySelectorAll('#chat-messages [data-deferred]').length === 0", 60000);
    await delay(1000);
    await scenario('chat-idle', () => delay(4000));
    if (argv.includes('--still')) {
      // Experiment: the same idle chat with every running animation paused, to see what the moving parts cost.
      await js("document.getAnimations().forEach(a => a.pause()), true"); await delay(500);
      await scenario('chat-idle-still', () => delay(4000));
      await js("document.getAnimations().forEach(a => a.playState === 'paused' && a.play()), true");
    }

    // Scrolling the long chat with the wheel, up and back down.
    const box = await js("(() => { const r = document.querySelector('#chat-messages').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()");
    await scenario('chat-scroll', async () => {
      for (const dir of [1, -1]) for (let i = 0; i < 60; i++) {
        win.webContents.sendInputEvent({ type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: dir * 120, canScroll: true });
        await delay(16);
      }
      await delay(500);
    });
    await js("(() => { const n = document.querySelector('#chat-messages'); n.scrollTop = n.scrollHeight; return true; })()");
    await delay(800);
    await scenario('chat-typing', () => typeInto('#chat-input', 'typing in a long chat should stay quick'));
    await js("(() => { const i = document.querySelector('#chat-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");

    // Switching tabs: Home, Bots, Kip, the chat, Home again.
    await scenario('tab-switch', async () => {
      for (const [tab, extra] of [['home', {}], ['botsShell', {}], ['kip', {}], ['chat', { sessionId: chat.id }], ['home', {}]]) {
        await nav(tab, extra); await delay(1200);
      }
    });
    // A hidden tab must not keep working: Home's and the chat's timers while Kip shows.
    await nav('kip'); await delay(2000);
    await scenario('kip-idle', () => delay(4000));

    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ turns: TURNS, results }, null, 2));
    fs.writeFileSync(path.join(output, 'screen.png'), (await win.webContents.capturePage()).toPNG());
    console.log('DONE ' + output);
  } catch (error) {
    code = 1;
    console.error(error);
  } finally {
    try { cdp?.detach(); } catch { /* Closed. */ }
    win?.destroy();
    if (backend?.pid) require('node:child_process').spawnSync('taskkill', ['/PID', String(backend.pid), '/T', '/F'], { stdio: 'ignore' });
    if (log) fs.closeSync(log);
    if (data) fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    app.exit(code);
  }
});
