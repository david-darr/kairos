// How long a person waits (2.4.0 performance, 2026-12-22): opening and switching chats, bots, Kip and Studio, typing, and
// Send to first text. Not a test: it measures and prints. The real app on a free port with made-up data
// (fixtures/felt_speed_seed.py), a local stand-in for the model that answers at once, and one Electron window whose
// processor is slowed down (--throttle, default 4) so that a fast desktop reads like an ordinary laptop.
//   node scripts/bench_felt_speed.cjs [--runs 5] [--throttle 4] [--only chats,bots,studio,send,send-chat,send-bots,type,idle] [--out folder]
//                                     [--profile] [--trace] [--root <another checkout>] [--reply 0] [--features on|off] [--css 'rules']
// Every number is the median of --runs. "shown" is from the click to the frame after the content is on screen; "block" is
// the main thread's time in tasks over 50 ms in the 1.2 s after the click. `server` in Send is from the click to the model
// being asked, which is Kairos's own work before a turn.
const path = require('node:path');
const fs = require('node:fs');
const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : fallback; };
const here = path.resolve(__dirname, '..');
const root = path.resolve(arg('root', here));   // measure another checkout with this same bench

if (!process.versions.electron) {
  const slots = require('./electron-slots.cjs');
  slots.takeSlots({ suite: 'bench_felt_speed' });
  const result = require('node:child_process').spawnSync(require('../electron/node_modules/electron'), [__filename, ...argv],
    { stdio: 'inherit', windowsHide: true, timeout: 900000 });
  slots.releaseSlots();
  process.exit(result.status || (result.error ? 1 : 0));
}

const { app, BrowserWindow, contentTracing } = require('electron');
require('./electron-out-of-sight.cjs');
const os = require('node:os');
const net = require('node:net');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');
const RUNS = Number(arg('runs', 5)), THROTTLE = Number(arg('throttle', 4)), REPLY_MS = Number(arg('reply', 0));
const ONLY = new Set(arg('only', 'chats,bots,studio,send,type,idle').split(','));
const PROFILE = argv.includes('--profile'), TRACE = argv.includes('--trace');
const output = path.resolve(arg('out', path.join(here, 'data', 'perf', 'felt-' + Date.now())));
fs.mkdirSync(output, { recursive: true });
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-felt-user-'));
app.setPath('userData', profileDir);
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const median = list => { const s = list.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? Math.round(s[Math.floor(s.length / 2)]) : null; };
const python = path.join(here, '.venv', 'Scripts', 'python.exe');
let win, backend, data, log, base, cdp, seed;
const js = code => win.webContents.executeJavaScript(code, true);

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return [8420, 8430, 8440, 8473, 8477, 8496].includes(port) ? freePort() : port;
}

// The stand-in model: an OpenAI-shaped stream. It notes when it was asked and how much it was sent.
const asked = [];
const model = http.createServer((req, res) => {
  let body = ''; req.on('data', c => { body += c; });
  req.on('end', async () => {
    if (!req.url.endsWith('/chat/completions')) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"object":"list","data":[{"id":"bench-1","object":"model"}]}'); return; }
    const parsed = JSON.parse(body || '{}');
    const text = JSON.stringify(parsed.messages || []);
    asked.push({ at: Date.now(), bytes: body.length, marker: text.match(/PING-\d+/g)?.at(-1) || '', stream: !!parsed.stream });
    if (REPLY_MS) await delay(REPLY_MS);
    const say = 'PONG here is the answer you asked for, in one short line.';
    if (!parsed.stream) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: 'bench-1', choices: [{ index: 0, message: { role: 'assistant', content: say }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'bench-1', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: 'assistant', content: '' });
    for (const word of say.split(' ')) { chunk({ content: word + ' ' }); await delay(5); }
    chunk({}, 'stop'); res.end('data: [DONE]\n\n');
  });
});

const PROBE = `(() => {
  if (window.__felt) return true;
  const p = window.__felt = { long: [] };
  new PerformanceObserver(l => { for (const e of l.getEntries()) p.long.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true });
  // From a click (act) to the frame after ready() is true, then what the main thread did in the 1.2 s from the click.
  p.run = (act, ready, tail = 1200) => new Promise((resolve) => {
    performance.clearResourceTimings(); performance.setResourceTimingBufferSize(2000);
    const t0 = performance.now(); let shown = 0;
    const check = () => {
      if (!shown && (() => { try { return ready(); } catch { return false; } })()) requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => { shown = performance.now(); finish(); }; c.port2.postMessage(0); });
      else if (performance.now() - t0 > 6000) { shown = Infinity; finish(); }
      else requestAnimationFrame(check);
    };
    const finish = () => setTimeout(() => {
      const long = p.long.filter(([at, d]) => at + d > t0 && at < t0 + tail);
      const apis = performance.getEntriesByType('resource').filter(e => e.startTime >= t0 && e.name.includes('/api/')).map(e => ({ url: e.name.replace(location.origin, '').slice(0, 90), at: Math.round(e.startTime - t0), ms: Math.round(e.duration) }));
      resolve({ shown: Number.isFinite(shown) ? shown - t0 : null, click: performance.timeOrigin + t0, shownAt: performance.timeOrigin + shown, block: long.reduce((a, [, d]) => a + d, 0), worst: Math.max(0, ...long.map(x => x[1])), apis });
    }, Math.max(60, tail - (shown - t0)) || 60);
    requestAnimationFrame(check);
    act();
  });
  return true;
})()`;
const NAV = detail => `() => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: ${JSON.stringify(detail)} }))`;
const TEXT = (selector, text) => `() => [...document.querySelectorAll(${JSON.stringify(selector)})].slice(-12).some(n => n.textContent.includes(${JSON.stringify(text)}) && n.getClientRects().length)`;
async function felt(act, ready, tail) { await js(PROBE); return js(`window.__felt.run(${act}, ${ready}, ${tail || 1200})`); }

const results = {}, waterfalls = {};
function note(name, rows) {
  const row = { shown: median(rows.map(r => r.shown)), block: median(rows.map(r => r.block)), worst: median(rows.map(r => r.worst)), api: median(rows.map(r => r.apis?.length)),
    ...(rows[0].server !== undefined ? { server: median(rows.map(r => r.server)), sentKb: median(rows.map(r => r.sentKb)) } : {}),
    all: rows.map(r => r.shown === null ? null : Math.round(r.shown)) };
  results[name] = row; waterfalls[name] = rows.at(-1).apis;
  console.log(name.padEnd(26), JSON.stringify(row));
}
// Goes to `steps` in a circle RUNS times; each step is measured under its own name. The first lap (modules loading) is its own row.
async function circle(steps, { first = true } = {}) {
  const rows = Object.fromEntries(steps.map(s => [s.name, []])), firsts = {};
  for (let lap = 0; lap <= RUNS; lap++) for (const step of steps) {
    const r = await felt(step.act, step.ready, step.tail);
    if (r.shown === null) { console.log('NOT SHOWN', step.name); fs.writeFileSync(path.join(output, 'missing-' + step.name.replace(/\W+/g, '-') + '.png'), (await win.webContents.capturePage()).toPNG()); }
    if (lap === 0) firsts[step.name] = r; else rows[step.name].push(r);
    await delay(250);
  }
  for (const step of steps) if (step.name) { if (first) note(step.name + ' (first)', [firsts[step.name]]); note(step.name, rows[step.name]); }
}
let ping = 0;
async function send(name, open, ready, input, reply, sendKey) {
  const rows = [];
  await felt(open, ready); await delay(1200);
  for (let i = 0; i <= RUNS; i++) {
    const marker = 'PING-' + (1000 + ++ping);
    const before = await js(`document.querySelectorAll(${JSON.stringify(reply)}).length`);
    await js(`(() => { const i = document.querySelector(${JSON.stringify(input)}); i.focus(); i.value = ${JSON.stringify(marker + ' please answer')}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await delay(250);
    const answered = `() => { const user = [...document.querySelectorAll(${JSON.stringify(reply)})].findLastIndex(n => n.textContent.includes(${JSON.stringify(marker)})); return user >= 0 && [...document.querySelectorAll(${JSON.stringify(reply)})].slice(user + 1).some(n => n.textContent.includes('PONG')); }`;
    const r = await felt(`() => document.querySelector(${JSON.stringify(input)}).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))`,
      answered, 2000);
    const ask = asked.find(a => a.marker === marker && a.at >= r.click - 5);
    r.server = ask ? ask.at - r.click : NaN; r.sentKb = ask ? ask.bytes / 1024 : NaN;
    if (i) rows.push(r);
    // The first turn also reads the watched folders: the next is sent only once this one has answered.
    for (let wait = 0; r.shown === null && wait < 240 && !await js(`(${answered})()`); wait++) await delay(250);
    await delay(700);
  }
  note(name, rows);
}

// Where the browser worked out styles and places, and which line of code made it do so in the middle of a script
// (forced), added up over one lap. The biggest first.
function forced(file) {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')), events = Array.isArray(parsed) ? parsed : parsed.traceEvents, by = new Map();
  for (const e of events) {
    if (e.ph !== 'X' && e.ph !== 'B') continue;
    if (e.name !== 'UpdateLayoutTree' && e.name !== 'Layout') continue;
    const stack = e.args?.beginData?.stackTrace || e.args?.stackTrace || [];
    const at = stack.slice(0, 3).map(f => `${f.functionName || '(anon)'} ${(f.url || '').split('/').pop()}:${f.lineNumber}`).join(' < ') || '(the frame itself)';
    const key = e.name + ' ' + at, row = by.get(key) || { ms: 0, n: 0, elements: 0 };
    row.ms += (e.dur || 0) / 1000; row.n++; row.elements += e.args?.elementCount || 0; by.set(key, row);
  }
  return [...by].sort((a, b) => b[1].ms - a[1].ms).slice(0, 28).map(([k, v]) => `${Math.round(v.ms)} ms x${v.n}${v.elements ? ' ' + v.elements + ' elements' : ''}  ${k}`);
}
async function profiled(name, run) {
  if (TRACE) {
    await run();   // everything loaded first
    await contentTracing.startRecording({ included_categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', ...(process.env.INVALID ? ['disabled-by-default-devtools.timeline.invalidationTracking'] : []), 'disabled-by-default-devtools.timeline.stack'] });
    await run();
    const file = await contentTracing.stopRecording(path.join(output, name + '.trace.json'));
    console.log('  style and layout ' + name + ':\n    ' + forced(file).join('\n    '));
    return;
  }
  if (!PROFILE) return run();
  await cdp.sendCommand('Profiler.enable'); await cdp.sendCommand('Profiler.setSamplingInterval', { interval: 500 }); await cdp.sendCommand('Profiler.start');
  await run();
  const { profile } = await cdp.sendCommand('Profiler.stop');
  fs.writeFileSync(path.join(output, name + '.cpuprofile'), JSON.stringify(profile));
  const self = new Map(), dt = {};
  profile.samples.forEach((id, i) => { dt[id] = (dt[id] || 0) + (profile.timeDeltas[i] || 0); });
  for (const node of profile.nodes) { const f = node.callFrame, key = `${f.functionName || '(anon)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}`; self.set(key, (self.get(key) || 0) + (dt[node.id] || 0) / 1000); }
  console.log('  self time ' + name + ':\n    ' + [...self].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `${Math.round(v)} ${k}`).join('\n    '));
}

app.whenReady().then(async () => {
  let code = 0;
  // A run that hangs ends itself, with its backend, instead of holding the Electron slot.
  setTimeout(() => { console.error('Gave up: over the time limit'); if (backend?.pid) spawnSync('taskkill', ['/PID', String(backend.pid), '/T', '/F'], { stdio: 'ignore' }); app.exit(1); }, Number(arg('limit', 110)) * 1000);
  try {
    const modelPort = await freePort(); await new Promise(resolve => model.listen(modelPort, '127.0.0.1', resolve));
    const port = await freePort(); base = 'http://127.0.0.1:' + port;
    data = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-felt-'));
    fs.mkdirSync(path.join(data, 'vault'));
    const env = { ...process.env, JARVIS_DATA_DIR: data, JARVIS_VAULT_DIR: path.join(data, 'vault'), APP_PORT: String(port), JARVIS_INSTANCE: 'felt', AUTH_ENABLED: 'false' };
    delete env.JARVIS_UI_SECRET; delete env.NO_COLOR; delete env.ELECTRON_RUN_AS_NODE;
    const seeded = spawnSync(python, ['-B', '-X', 'utf8', path.join(here, 'scripts', 'fixtures', 'felt_speed_seed.py'), String(modelPort), arg('features', 'on')], { cwd: root, env: { ...env, FELT_ROOT: root }, encoding: 'utf8', windowsHide: true });
    const line = seeded.stdout?.split('\n').find(l => l.startsWith('SEED '));
    if (!line) throw new Error('Seeding failed: ' + (seeded.stderr || seeded.stdout || '').slice(-1500));
    seed = JSON.parse(line.slice(5));
    log = fs.openSync(path.join(output, 'backend.log'), 'w');
    backend = spawn(python, ['-B', '-m', 'uvicorn', 'app:app', '--host', '127.0.0.1', '--port', String(port)], { cwd: root, env, windowsHide: true, stdio: ['ignore', log, log] });
    for (const until = Date.now() + 90000; ;) {
      if (backend.exitCode !== null) throw new Error('Backend exited; see backend.log');
      try { if ((await fetch(base + '/api/health')).status === 200) break; } catch { /* Starting. */ }
      if (Date.now() > until) throw new Error('Backend health timeout');
      await delay(100);
    }
    win = new BrowserWindow({ width: 1440, height: 900, x: -3000, y: 0, show: true, opacity: 0, skipTaskbar: true, webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false } });
    win.webContents.on('console-message', event => { if (event.level === 'error') fs.appendFileSync(path.join(output, 'console.txt'), event.message + '\n'); });
    await win.loadURL('about:blank');   // DevTools commands wait for a page
    cdp = win.webContents.debugger; cdp.attach('1.3');
    await cdp.sendCommand('Performance.enable');
    await cdp.sendCommand('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
    const boot = Date.now();
    await win.loadURL(base + '/');
    for (const until = Date.now() + 60000; Date.now() < until && !await js("!!document.querySelector('#chat-input') && document.querySelector('#onboarding-overlay')?.classList.contains('hidden')");) await delay(30);
    results['app open to Home'] = { shown: Date.now() - boot };
    console.log('app open to Home'.padEnd(26), Date.now() - boot);
    await js(PROBE); await delay(3500);
    if (arg('css')) await win.webContents.insertCSS(arg('css'));   // what one thing costs: take it away and measure again

    const [A, B] = seed.chats, [ada, bram] = seed.bots;
    const chat = (name, id, text) => ({ name, act: NAV({ tab: 'chat', sessionId: id }), ready: TEXT('#chat-messages .msg', text) });
    const home = name => ({ name, act: NAV({ tab: 'home' }), ready: "() => !document.querySelector('#chat-messages .msg') && !!document.querySelector('.rd-home-card, .home-card, [data-home-card], #chat-input')?.getClientRects().length && document.documentElement.dataset.view === 'home'" });
    const bot = (name, b, text) => ({ name, act: NAV({ tab: 'botsShell', agentId: b.id }), ready: TEXT('.bots-msg', text) });
    const kip = name => ({ name, act: NAV({ tab: 'kip' }), ready: TEXT('.kip-view .bots-msg', 'Kip question 29') });
    if (argv.includes('--explore')) {
      for (const [name, detail] of [['home', { tab: 'home' }], ['chat', { tab: 'chat', sessionId: A }], ['bot', { tab: 'botsShell', agentId: ada.id }], ['kip', { tab: 'kip' }], ['inbox', { tab: 'botsInbox' }], ['botsHome', { tab: 'botsHome' }], ['studio', { tab: 'studio' }], ['video', { tab: 'studio', videoId: seed.videos[0] }], ['makes', { tab: 'library', section: 'makes' }], ['make', { tab: 'library', section: 'makes', makeId: seed.makes[0] }], ['designs', { tab: 'library', section: 'designs' }], ['design', { tab: 'library', section: 'designs', designId: seed.designs[0] }]]) {
        await js(`(${NAV(detail)})(), true`); await delay(2600);
        fs.writeFileSync(path.join(output, 'explore-' + name + '.png'), (await win.webContents.capturePage()).toPNG());
        console.log(name, await js(`(() => { const seen = new Map(); for (const n of document.querySelectorAll('#view-content *')) { const c = typeof n.className === 'string' ? n.className.split(' ')[0] : ''; if (c) seen.set(c, (seen.get(c) || 0) + 1); } return location.pathname + ' view=' + document.documentElement.dataset.view + ' ' + [...seen].slice(0, 45).map(([a, b]) => a + ':' + b).join(' '); })()`));
      }
    }
    if (ONLY.has('chats')) await profiled('chats', () => circle([home('chat to Home'), chat('Home to chat', A, 'Alpha plan question 59'), chat('chat to chat', B, 'Beta plan question 59')]));
    if (ONLY.has('bots')) await profiled('bots', () => circle([bot('Kip to bot', ada, 'Ada question 39'), bot('bot to bot', bram, 'Bram question 39'),
      { name: 'Bots home', act: NAV({ tab: 'botsHome' }), ready: "() => document.documentElement.dataset.view === 'botsHome' && document.querySelector('#view-content').textContent.includes('Ada')" },
      { name: 'Inbox', act: NAV({ tab: 'botsInbox' }), ready: "() => document.documentElement.dataset.view === 'botsInbox' && document.querySelector('#view-content').textContent.includes('Question from')" },
      kip('Inbox to Kip')]));
    if (ONLY.has('studio')) await profiled('studio', () => circle([home('to Home'),
      { name: 'Studio', act: NAV({ tab: 'studio' }), ready: "() => document.querySelector('#view-content').textContent.includes('Bench video 5')" },
      { name: 'open a video', act: NAV({ tab: 'studio', videoId: seed.videos[0] }), ready: "() => !!document.querySelector('#view-content canvas') && document.querySelector('#view-content').textContent.includes('Bench video 0')" },
      { name: 'Makes', act: NAV({ tab: 'library', section: 'makes' }), ready: "() => document.querySelector('#view-content').textContent.includes('Bench app 11')" },
      { name: 'open a make', act: NAV({ tab: 'library', section: 'makes', makeId: seed.makes[0] }), ready: "() => [...document.querySelectorAll('#view-content button')].some(n => n.textContent === 'Run app')" },
      { name: 'Designs', act: NAV({ tab: 'library', section: 'designs' }), ready: "() => document.querySelector('#view-content').textContent.includes('Bench design 5')" },
      { name: 'open a design', act: NAV({ tab: 'library', section: 'designs', designId: seed.designs[0] }), ready: "() => document.querySelectorAll('#view-content iframe').length > 0" }]));
    if (ONLY.has('type')) {
      await felt(chat('', A).act, TEXT('#chat-messages .msg', 'Alpha plan question 59')); await delay(1500);
      const times = [];
      for (const ch of 'typing in a long chat should stay quick') {
        await js("window.__key = new Promise(r => document.querySelector('#chat-input').addEventListener('input', () => { const t = performance.now(); requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => r(performance.now() - t); c.port2.postMessage(0); }); }, { once: true })); document.querySelector('#chat-input').focus(); true");
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: ch }); win.webContents.sendInputEvent({ type: 'char', keyCode: ch }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: ch });
        times.push(await js('Promise.race([window.__key, new Promise(r => setTimeout(() => r(NaN), 3000))])'));
      }
      const s = times.filter(Number.isFinite).sort((a, b) => a - b);
      results['type in a long chat'] = { p50: Math.round(s[s.length >> 1] * 10) / 10, p95: Math.round(s[Math.floor(s.length * .95)] * 10) / 10 };
      console.log('type in a long chat'.padEnd(26), JSON.stringify(results['type in a long chat']));
      await js("(() => { const i = document.querySelector('#chat-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    }
    if (ONLY.has('send') || ONLY.has('send-chat')) await profiled('send-chat', async () => {
      await send('Send, chat', NAV({ tab: 'chat', sessionId: A }), TEXT('#chat-messages .msg', 'Alpha plan question 59'), '#chat-input', '#chat-messages .msg');
    });
    if (ONLY.has('send') || ONLY.has('send-bots')) await profiled('send-bots', async () => {
      await send('Send, bot', NAV({ tab: 'botsShell', agentId: ada.id }), TEXT('.bots-msg', 'Ada question 39'), arg('bot-input', '#bots-composer-input, .bots-composer textarea, #chat-input'), '.bots-msg');
      await send('Send, Kip', NAV({ tab: 'kip' }), TEXT('.kip-view .bots-msg', 'Kip question 29'), arg('bot-input', '#bots-composer-input, .bots-composer textarea, #chat-input'), '.bots-msg');
    });
    if (ONLY.has('idle')) for (const [name, detail] of [['idle, Home', { tab: 'home' }], ['idle, long chat', { tab: 'chat', sessionId: A }], ['idle, Kip', { tab: 'kip' }]]) {
      await cdp.sendCommand('Emulation.setCPUThrottlingRate', { rate: 1 });
      await js(`(${NAV(detail)})(), true`); await delay(2500);
      const cpu = () => Object.fromEntries(app.getAppMetrics().filter(m => ['Tab', 'GPU'].includes(m.type)).map(m => [m.type, m.cpu.cumulativeCPUUsage]));
      const before = cpu(); await delay(5000); const after = cpu();
      results[name] = { rendererPct: Math.round((after.Tab - before.Tab) / 5 * 1000) / 10, gpuPct: Math.round((after.GPU - before.GPU) / 5 * 1000) / 10 };
      console.log(name.padEnd(26), JSON.stringify(results[name]));
      await cdp.sendCommand('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
    }
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ root, runs: RUNS, throttle: THROTTLE, results, waterfalls }, null, 1));
    console.log('DONE ' + output);
  } catch (error) { code = 1; console.error(error); if (win) try { fs.writeFileSync(path.join(output, 'failed.png'), (await win.webContents.capturePage()).toPNG()); } catch { /* Closed. */ } }
  finally {
    try { cdp?.detach(); } catch { /* Closed. */ }
    win?.destroy(); model.close();
    if (backend?.pid) spawnSync('taskkill', ['/PID', String(backend.pid), '/T', '/F'], { stdio: 'ignore' });
    if (log) fs.closeSync(log);
    if (data) try { fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Left in temp. */ }
    app.exit(code);
  }
});
