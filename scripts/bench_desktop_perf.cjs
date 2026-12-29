// Desktop performance bench (2026-12-18): the real desktop app (electron/, its own backend) on a copied data folder,
// driven over the DevTools protocol from outside, so every process is measured: Electron's main process, each window's
// renderer, the GPU process and the Python backend. Not a test; it measures and prints.
//
//   python scripts/dev_instance.py copy --name perf --source <a data folder>     (a copy; never a running app's own)
//   node scripts/bench_desktop_perf.cjs --instance perf --port 8496 [--out folder]
//                                       [--session-file F] [--only idle,timers,chats,scroll,layers,cpu,memory,leak,shots] [--memory-minutes 10]
//
// It takes one Electron test slot (electron-slots.cjs) while it runs. Scenarios:
//   idle    60 s on Home: CPU per process, /api requests per minute (every window), long tasks, frames
//   timers  60 s on Home with setInterval/setTimeout/requestAnimationFrame counted by call site
//   chats   the sidebar's chats; opening the longest chats one after another and switching back between them
//   scroll  wheel scrolling in the longest chat, with a trace of renderer, compositor, viz and GPU time per frame
//   layers  the same scroll with one look part removed at a time (test only: the dither, backdrop blurs, masks)
//   memory  N minutes of switching between chats and tabs, heap and process memory each minute
const path = require('node:path');
const fs = require('node:fs');
const { spawn, execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : fallback; };
const INSTANCE = arg('instance', 'perf'), PORT = Number(arg('port', 8496)), DEBUG = Number(arg('debug-port', 9333));
const SESSION = arg('session-file') ? fs.readFileSync(arg('session-file'), 'utf8').trim() : '';
const ONLY = new Set((arg('only', 'idle,timers,chats,scroll,layers,memory')).split(','));
const output = path.resolve(arg('out', path.join(root, 'data', 'desktop-perf', 'run-' + Date.now())));
if ([8420, 8430, 8440, 8473, 8477].includes(PORT) || !/^[a-z0-9-]+$/.test(INSTANCE) || ['dev', 'preview'].includes(INSTANCE)) throw new Error('Use your own instance and port');
fs.mkdirSync(output, { recursive: true });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const log = (...a) => { console.log(...a); fs.appendFileSync(path.join(output, 'log.txt'), a.join(' ') + '\n'); };

// -- DevTools protocol over the browser endpoint, flattened sessions --------------------------------------------
let ws, seq = 0;
const waiting = new Map(), listeners = new Set();
async function connect() {
  for (let i = 0; i < 200; i++) {
    try { const v = await (await fetch(`http://127.0.0.1:${DEBUG}/json/version`)).json(); ws = new WebSocket(v.webSocketDebuggerUrl); break; }
    catch { await delay(300); }
  }
  if (!ws) throw new Error('No DevTools endpoint');
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id && waiting.has(msg.id)) { const { resolve, reject } = waiting.get(msg.id); waiting.delete(msg.id); msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result); }
    else for (const fn of listeners) fn(msg);
  };
}
function send(method, params = {}, sessionId) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  return new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
}
const pages = new Map();  // targetId -> { sessionId, url }
async function attachPages() {
  const { targetInfos } = await send('Target.getTargets');
  for (const t of targetInfos.filter(t => t.type === 'page' && !pages.has(t.targetId))) {
    const { sessionId } = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
    pages.set(t.targetId, { sessionId, url: t.url });
    await send('Runtime.enable', {}, sessionId).catch(() => {});
  }
  return [...pages.values()];
}
let main;  // the main window's session
async function js(code, sessionId = main) {
  const r = await send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true }, sessionId);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
async function waitFor(code, timeout = 60000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) { if (await js(code).catch(() => false)) return; await delay(150); }
  throw new Error('Timed out: ' + code);
}
const nav = (tab, extra = {}) => js(`document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: ${JSON.stringify({ tab, ...extra })} })), true`);

// -- processes ------------------------------------------------------------------------------------------------------
let backendPid = 0;
function backendPidOnPort() {
  const out = execFileSync('powershell', ['-NoProfile', '-Command', `(Get-NetTCPConnection -LocalPort ${PORT} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`], { encoding: 'utf8' }).trim();
  return Number(out) || 0;
}
function cpuSeconds(pid) {
  if (!pid) return 0;
  const out = execFileSync('powershell', ['-NoProfile', '-Command', `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { '{0} {1}' -f $p.TotalProcessorTime.TotalSeconds, $p.WorkingSet64 }`], { encoding: 'utf8' }).trim();
  const [cpu, ws] = out.split(' ').map(Number);
  return { cpu: cpu || 0, mb: Math.round((ws || 0) / 1048576) };
}
async function processCpu() {
  const { processInfo } = await send('SystemInfo.getProcessInfo');
  const by = {};
  for (const p of processInfo) by[p.type] = (by[p.type] || 0) + p.cpuTime;
  by.backend = cpuSeconds(backendPid).cpu;
  return by;
}
const cpuDelta = (a, b, seconds) => Object.fromEntries(Object.keys(b).map(k => [k, Math.round(((b[k] - (a[k] || 0)) / seconds) * 1000) / 10 + '%']));

// -- tracing (all processes) ----------------------------------------------------------------------------------------
const CATEGORIES = ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'toplevel', 'cc', 'gpu', 'viz', 'benchmark'];
async function trace(name, run) {
  const chunks = [];
  const done = new Promise(resolve => { const fn = msg => { if (msg.method === 'Tracing.dataCollected') chunks.push(...msg.params.value); if (msg.method === 'Tracing.tracingComplete') { listeners.delete(fn); resolve(); } }; listeners.add(fn); });
  await send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: CATEGORIES } });
  await run();
  await send('Tracing.end');
  await done;
  fs.writeFileSync(path.join(output, name + '.trace.json'), JSON.stringify(chunks));
  return summarise(chunks);
}
function summarise(events) {
  const thread = {}, proc = {};
  for (const e of events) if (e.ph === 'M') { if (e.name === 'thread_name') thread[e.pid + ':' + e.tid] = e.args.name; if (e.name === 'process_name') proc[e.pid] = e.args.name; }
  const busy = {}; let frames = 0, gpuFrames = 0;
  const xs = events.filter(e => e.ph === 'X' && e.dur);
  let t0 = Infinity, t1 = 0; for (const e of xs) { if (e.ts < t0) t0 = e.ts; if (e.ts + e.dur > t1) t1 = e.ts + e.dur; }
  for (const e of xs) {
    const t = thread[e.pid + ':' + e.tid] || '?';
    if (e.name === 'ThreadControllerImpl::RunTask' || e.name === 'RunTask' || e.name === 'TaskGraphRunner::RunTask') {
      const key = `${(proc[e.pid] || 'pid' + e.pid).replace(/ \(.*$/, '')}/${t}`;
      busy[key] = (busy[key] || 0) + e.dur / 1000;
    }
    if (e.name === 'Display::DrawAndSwap') frames++;
    if (e.name === 'SkiaOutputSurfaceImplOnGpu::SwapBuffers') gpuFrames++;
  }
  const seconds = (t1 - t0) / 1e6;
  const top = Object.entries(busy).filter(([, v]) => v > 20).sort((a, b) => b[1] - a[1]).slice(0, 10)
    .map(([k, v]) => `${k} ${Math.round(v)}ms (${Math.round(v / seconds / 10)}%)`);
  return { seconds: Math.round(seconds * 10) / 10, framesDrawn: frames, swaps: gpuFrames, busy: top };
}

// In-page probes for the main window: rAF gaps, long tasks, /api requests.
const PROBE = `(() => {
  if (window.__perf) return true;
  performance.setResourceTimingBufferSize(100000);
  const p = window.__perf = { frames: [], long: [], on: false, last: 0 };
  new PerformanceObserver(l => { if (p.on) for (const e of l.getEntries()) p.long.push(e.duration); }).observe({ type: 'longtask' });
  const tick = t => { if (p.on) { if (p.last) p.frames.push(t - p.last); p.last = t; } requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  p.start = () => { p.frames = []; p.long = []; p.last = 0; p.on = true; p.t = performance.now(); };
  p.stop = () => { p.on = false; const f = p.frames.slice().sort((a, b) => a - b); const q = x => Math.round((f[Math.min(f.length - 1, Math.floor(f.length * x))] || 0) * 10) / 10;
    return { frames: f.length, p50: q(.5), p95: q(.95), max: Math.round(f.at(-1) || 0), janky: f.filter(x => x > 25).length,
      longTasks: p.long.length, longTotal: Math.round(p.long.reduce((a, b) => a + b, 0)), longMax: Math.round(Math.max(0, ...p.long)) }; };
  return true;
})()`;
const REQUESTS = since => `performance.getEntriesByType('resource').filter(e => e.startTime >= ${since} && /\\/api\\//.test(e.name)).map(e => e.name.replace(location.origin, '').replace(/[0-9a-f]{12,}/g, ':id').split('?')[0])`;
// Counts timers and animation-frame callbacks by call site; installed before the page's own scripts.
const TIMERS = `(() => {
  const counts = window.__timerCounts = new Map();
  const site = () => { const s = new Error().stack.split('\\n').slice(4, 5).join('').trim().replace(location.origin, '').replace(/^at /, ''); return s; };
  const wrap = (kind, fn) => { const where = kind + ' ' + site(); return function (...a) { counts.set(where, (counts.get(where) || 0) + 1); return fn.apply(this, a); }; };
  const si = window.setInterval, st = window.setTimeout, raf = window.requestAnimationFrame;
  window.setInterval = (fn, ms, ...a) => si(typeof fn === 'function' ? wrap('interval(' + ms + ')', fn) : fn, ms, ...a);
  window.setTimeout = (fn, ms, ...a) => st(typeof fn === 'function' ? wrap('timeout', fn) : fn, ms, ...a);
  window.requestAnimationFrame = fn => raf(wrap('raf', fn));
})()`;

async function scenario(name, seconds, run) {
  await js(PROBE);
  const t = await js('performance.now()');
  const before = await processCpu(); const started = Date.now();
  await js('window.__perf.start(), true');
  const extra = await run();
  const frames = await js('window.__perf.stop()');
  const elapsed = (Date.now() - started) / 1000;
  const after = await processCpu();
  const requests = await js(REQUESTS(t));
  const counts = {}; for (const r of requests) counts[r] = (counts[r] || 0) + 1;
  const topApi = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${v} ${k}`);
  const row = { seconds: Math.round(elapsed), ...frames, cpu: cpuDelta(before, after, elapsed), apiPerMin: Math.round(requests.length / elapsed * 60), topApi, ...(extra || {}) };
  log(name.padEnd(16), JSON.stringify(row));
  return row;
}

async function main0() {
  const slots = require('./electron-slots.cjs');
  slots.takeSlots({ suite: 'bench_desktop_perf' });
  const electron = require('../electron/node_modules/electron');
  const env = { ...process.env, JARVIS_INSTANCE: INSTANCE, JARVIS_PORT: String(PORT) };
  delete env.JARVIS_BACKEND_URL; delete env.ELECTRON_RUN_AS_NODE;
  const app = spawn(electron, ['-r', path.join(root, 'scripts', 'electron-no-boxes.cjs'), path.join(root, 'electron'), `--instance=${INSTANCE}`, `--remote-debugging-port=${DEBUG}`,
    // Drawn even when other windows cover it, as when it is in front: Chromium stops painting an occluded window.
    '--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    ...(arg('dpr', '') ? [`--force-device-scale-factor=${arg('dpr', '')}`] : [])],
    { cwd: path.join(root, 'electron'), env, stdio: ['ignore', fs.openSync(path.join(output, 'electron.log'), 'w'), fs.openSync(path.join(output, 'electron.err.log'), 'w')], windowsHide: false });
  let code = 0;
  try {
    await connect();
    // Every window is caught before its first load: the timer counter goes in first, then it runs. (A reload would land
    // on the sign-in page: the desktop shell signs its window in on the first load only.)
    listeners.add(msg => {
      if (msg.method !== 'Target.attachedToTarget') return;
      const { sessionId, targetInfo, waitingForDebugger } = msg.params;
      (async () => {
        if (targetInfo.type === 'page') {
          pages.set(targetInfo.targetId, { sessionId, url: targetInfo.url });
          // A copy whose accounts sign in: a session made in the copy (auth_manager.create_session) is set as the cookie.
          if (SESSION) await send('Network.setCookie', { name: 'jarvis_session', value: SESSION, url: `http://127.0.0.1:${PORT}/` }, sessionId).catch(() => {});
          await send('Runtime.enable', {}, sessionId).catch(() => {});
          if (ONLY.has('timers')) { await send('Page.enable', {}, sessionId).catch(() => {}); await send('Page.addScriptToEvaluateOnNewDocument', { source: TIMERS }, sessionId).catch(() => {}); }
        }
        if (waitingForDebugger) await send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
      })();
    });
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    // The main window: the page on the backend's origin whose document has the app shell.
    for (let i = 0; i < 300 && !main; i++) {
      for (const p of await attachPages()) {
        if (await js("!!document.querySelector('#view-content')", p.sessionId).catch(() => false)) { main = p.sessionId; break; }
      }
      if (!main) await delay(500);
    }
    if (!main) throw new Error('No main window');
    backendPid = backendPidOnPort();
    const { targetInfos } = await send('Target.getTargets');
    // Electron has no Browser.setWindowBounds: the window opens at the app's own default, 1440 by 900 (or the work area).
    await waitFor("document.querySelector('#view-content')?.children.length > 0").catch(async error => {
      log('page now:', JSON.stringify(await js("({ url: location.href, title: document.title, text: document.body?.innerText.slice(0, 300), shell: !!document.querySelector('#view-content') })").catch(e => String(e))));
      throw error;
    });
    await send('Performance.enable', {}, main);
    log('targets', JSON.stringify(targetInfos.map(t => t.type + ' ' + t.url.replace(/\?.*/, '').slice(0, 80))));
    log('window', JSON.stringify(await js('({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })')), 'backend pid', backendPid);
    await delay(8000);  // the app settles: first reads, the background drawn
    const results = {};

    await nav('home'); await delay(3000);
    if (ONLY.has('idle')) {
      results.homeIdle = await scenario('home-idle-60s', 60, async () => {
        const traced = await trace('home-idle', () => delay(10000));
        await delay(50000);
        const requests = await js(REQUESTS(0));
        return { trace10s: traced };
      });
      const all = await js(REQUESTS(0));
      const counts = {}; for (const r of all) counts[r] = (counts[r] || 0) + 1;
      log('requests since load (main window):', JSON.stringify(Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 15)));
      for (const p of await attachPages()) if (p.sessionId !== main) {
        const other = await js(REQUESTS(0), p.sessionId).catch(() => null);
        if (other?.length) log('requests in', p.url.slice(0, 60), other.length, JSON.stringify([...new Set(other)].slice(0, 6)));
      }
    }
    if (ONLY.has('timers')) {
      await js('window.__timerCounts.clear(), true');
      await delay(60000);
      const top = await js('[...window.__timerCounts].sort((a, b) => b[1] - a[1]).slice(0, 20)');
      log('timers on idle Home, 60 s (calls by site):'); for (const [k, v] of top) log('  ', String(v).padStart(6), k);
    }

    // The sidebar and the chats.
    const sessions = await (await fetch(`http://127.0.0.1:${PORT}/api/sessions`).catch(() => null))?.json?.().catch(() => null);
    const chats = await js(`(async () => { const r = await fetch('/api/sessions'); const list = await r.json(); return (Array.isArray(list) ? list : list.sessions || []).map(s => ({ id: s.id, n: s.message_count ?? s.messages ?? 0, title: (s.title || '').slice(0, 30) })); })()`);
    chats.sort((a, b) => b.n - a.n);
    const longest = chats.slice(0, 4);
    log('chats', chats.length, 'longest', JSON.stringify(longest.map(c => c.n)));
    log('sidebar rows', await js("document.querySelectorAll('nav *[data-session-id], .sidebar [data-session-id], [data-chat-id]').length"));
    if (ONLY.has('chats')) {
      for (const [i, c] of longest.entries()) {
        results['open' + i] = await scenario(`open-chat-${c.n}`, 4, async () => {
          await nav('chat', { sessionId: c.id });
          await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${JSON.stringify(c.id)} && document.querySelectorAll('#chat-messages .msg').length > 0`, 30000).catch(() => {});
          await delay(3000);
          return { nodes: await js('document.getElementsByTagName("*").length') };
        });
      }
      results.switching = await scenario('switch-chats', 20, async () => {
        for (let round = 0; round < 3; round++) for (const c of longest) { await nav('chat', { sessionId: c.id }); await delay(1200); }
      });
      results.tabs = await scenario('switch-tabs', 20, async () => {
        for (const tab of ['home', 'botsShell', 'kip', 'chat', 'home']) { await nav(tab, tab === 'chat' ? { sessionId: longest[0].id } : {}); await delay(1500); }
      });
    }
    // Scrolling the longest chat; then the same with one look part removed at a time.
    if (ONLY.has('scroll') || ONLY.has('layers')) {
      await nav('chat', { sessionId: longest[0].id }); await delay(4000);
      const box = await js("(() => { const r = document.querySelector('#chat-messages').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()");
      const wheel = async () => {
        for (const dir of [-1, 1]) for (let i = 0; i < 40; i++) {
          await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: dir * 120 }, main);
          await delay(20);
        }
        await delay(400);
      };
      const variants = [['as-is', '']];
      if (ONLY.has('layers')) variants.push(
        ['no-dither', '.dither-canvas, .background-effect-canvas { display: none !important; }'],
        ['no-backdrop-blur', '* { -webkit-backdrop-filter: none !important; backdrop-filter: none !important; }'],
        ['no-masks', '.top-blur-scroll, .jl-fading, [style*="--jl-fade-end"] { -webkit-mask-image: none !important; mask-image: none !important; } .top-blur-layer { display: none !important; }'],
        ['none-of-them', '.dither-canvas, .background-effect-canvas, .top-blur-layer { display: none !important; } * { -webkit-backdrop-filter: none !important; backdrop-filter: none !important; -webkit-mask-image: none !important; mask-image: none !important; }']);
      for (const [label, css] of variants) {
        await js(`(() => { document.getElementById('bench-try')?.remove(); const s = document.createElement('style'); s.id = 'bench-try'; s.textContent = ${JSON.stringify(css)}; document.head.append(s); return true; })()`);
        await delay(800);
        let traced;
        results['scroll-' + label] = await scenario('scroll-' + label, 4, async () => { traced = await trace('scroll-' + label, wheel); return { trace: traced }; });
        results['idleChat-' + label] = await scenario('chat-idle-' + label, 5, async () => ({ trace: await trace('chat-idle-' + label, () => delay(5000)) }));
      }
      await js("document.getElementById('bench-try')?.remove(), true");
    }
    // Clean CPU: no probe, no trace. Each screen left alone for 20 s, then the same with animations paused (test only),
    // then with backdrop blurs off (test only). Process CPU per type, in % of one core.
    if (ONLY.has('cpu')) {
      const quiet = async label => { const a = await processCpu(); const t = Date.now(); await delay(20000); log(('cpu ' + label).padEnd(34), JSON.stringify(cpuDelta(a, await processCpu(), (Date.now() - t) / 1000))); };
      for (const [tab, extra] of [['home', {}], ['chat', { sessionId: longest[0].id }], ['botsShell', {}], ['kip', {}]]) {
        await nav(tab, extra); await delay(5000);
        await quiet(tab + ' as-is');
        // --try-css: a test-only style measured beside as-is (never written to the app).
        if (arg('try-css', '')) {
          await js(`(() => { const s = document.createElement('style'); s.id = 'bench-css'; s.textContent = ${JSON.stringify(arg('try-css', ''))}; document.head.append(s); return true; })()`);
          await delay(2000); await quiet(tab + ' with --try-css'); await js("document.getElementById('bench-css')?.remove(), true");
        }
        if (arg('cpu-quick', '')) continue;
        log('  running:', JSON.stringify(await js(`(() => { const c = {}; for (const a of document.getAnimations()) { if (a.playState !== 'running') continue; const t = a.effect?.target; const owner = t?.closest?.('kairos-mascot') ? 'kip' : (t?.closest?.('[class]')?.className?.baseVal ?? t?.closest?.('[class]')?.className ?? '?').toString().split(' ')[0];
          const k = (a.animationName || a.transitionProperty || 'script') + ' @ ' + owner + (t?.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ? '' : ' (not visible)'); c[k] = (c[k] || 0) + 1; } return c; })()`)));
        const pause = which => `document.getAnimations().forEach(a => { const kip = !!a.effect?.target?.closest?.('kairos-mascot'); if (${which}) a.pause(); }), true`;
        await js(pause('kip')); await quiet(tab + ' Kip paused');
        await js("document.getAnimations().forEach(a => a.playState === 'paused' && a.play()), true");
        await js(pause('!kip')); await quiet(tab + ' all but Kip paused');
        await js("document.getAnimations().forEach(a => a.playState === 'paused' && a.play()), true");
        await js(`(() => { const s = document.createElement('style'); s.id = 'bench-try'; s.textContent = '* { -webkit-backdrop-filter: none !important; backdrop-filter: none !important; }'; document.head.append(s); return true; })()`);
        await quiet(tab + ' no backdrop blur'); await js("document.getElementById('bench-try')?.remove(), true");
      }
    }
    if (ONLY.has('memory')) {
      const minutes = Number(arg('memory-minutes', 10));
      const sample = async () => { await send('HeapProfiler.collectGarbage', {}, main).catch(() => {}); const h = await send('Runtime.getHeapUsage', {}, main); const m = await send('Memory.getDOMCounters', {}, main).catch(() => ({}));
        const { processInfo } = await send('SystemInfo.getProcessInfo'); return { heapMB: Math.round(h.usedSize / 1048576), nodes: m.nodes, listeners: m.jsEventListeners, backendMB: cpuSeconds(backendPid).mb }; };
      log('memory start', JSON.stringify(await sample()));
      const tabs = ['home', 'botsShell', 'kip'];
      for (let minute = 1; minute <= minutes; minute++) {
        const until = Date.now() + 60000;
        let k = 0;
        while (Date.now() < until) { const c = longest[k % longest.length]; await nav('chat', { sessionId: c.id }); await delay(1500); await nav(tabs[k % tabs.length]); await delay(1500); k++; }
        log(`memory minute ${minute}`, JSON.stringify(await sample()));
      }
    }
    if (ONLY.has('shots')) {
      // Kip at rest and mid-move, the same instants every run: each of his animations paused at one time. --tag names
      // the run (before, after); --compare-with DIR puts each pair side by side with a difference image.
      const tag = arg('tag', 'shot'), against = arg('compare-with', '');
      const poses = { rest: 0, 'mid-breathe-glance': 5600, 'mid-blink-bob': 4416 };
      const dpr = await js('devicePixelRatio');
      // The blink's centre in layers is a table (mascot.js EYE_MIDDLE): check it against each eye style's real fill-box.
      log('shots eye middles:', JSON.stringify(await js(`(async () => { const M = await import('/static/js/mascot.js'); const { EYES } = await import('/static/js/kipParts.js'); const out = {};
        for (const eyes of EYES) { const n = M.createMascot({ spec: { ...M.KAIROS_SPEC, eyes }, size: 140 }); document.body.append(n);
          const eye = n.querySelector('.kip-layers [data-layer=eyes] .aj-eye') || n.querySelector('.aj-eye'), b = eye.getBBox(), layer = n.querySelector('.kip-layers'); out[eyes] = [+(b.y + b.height / 2).toFixed(2), layer ? +layer.style.getPropertyValue('--kip-eye-mid') + 70 : null]; n.remove(); }
        return out; })()`)));
      for (const [screen, extra] of [['kip', {}], ['home', {}], ['botsShell', {}]]) {
        await nav(screen, extra); await delay(6000);
        for (const [pose, at] of Object.entries(poses)) {
          const box = await js(`(() => {
            const visible = m => { const r = m.getBoundingClientRect(); return r.width >= 24 && r.bottom > 0 && r.top < innerHeight && getComputedStyle(m).visibility !== 'hidden' && m.checkVisibility(); };
            const kip = [...document.querySelectorAll('kairos-mascot')].filter(visible).sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0];
            if (!kip) return null;
            for (const a of document.getAnimations()) if (a.effect?.target?.closest?.('kairos-mascot') === kip) { a.pause(); a.currentTime = ${at}; }
            const r = kip.getBoundingClientRect(), pad = Math.round(r.width * .15);
            return { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: r.width + 2 * pad, height: r.height + 2 * pad, size: Math.round(r.width) };
          })()`);
          if (!box) { log(`shots ${screen}: no Kip shown`); break; }
          await js('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))'); await delay(400);
          const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { x: box.x, y: box.y, width: box.width, height: box.height, scale: 1 } }, main);
          const name = `${screen}-${pose}-dpr${dpr}`;
          fs.writeFileSync(path.join(output, `${name}-${tag}.png`), Buffer.from(data, 'base64'));
          log(`shots ${name} (${box.size} px Kip) saved`);
          const other = against && path.join(against, `${name}-before.png`);
          if (other && fs.existsSync(other)) {
            const result = await js(`(async () => {
              const load = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
              const [a, b] = await Promise.all([load('data:image/png;base64,${fs.readFileSync(other).toString('base64')}'), load('data:image/png;base64,${data}')]);
              const w = Math.min(a.width, b.width), h = Math.min(a.height, b.height);
              const c = document.createElement('canvas'); c.width = w * 3 + 16; c.height = h; const g = c.getContext('2d');
              g.fillStyle = '#808080'; g.fillRect(0, 0, c.width, c.height); g.drawImage(a, 0, 0); g.drawImage(b, w + 8, 0);
              const pa = (() => { const t = document.createElement('canvas'); t.width = w; t.height = h; const x = t.getContext('2d'); x.drawImage(a, 0, 0); return x.getImageData(0, 0, w, h).data; })();
              const pb = (() => { const t = document.createElement('canvas'); t.width = w; t.height = h; const x = t.getContext('2d'); x.drawImage(b, 0, 0); return x.getImageData(0, 0, w, h).data; })();
              const diff = g.createImageData(w, h); let max = 0, sum = 0, over4 = 0, over16 = 0;
              for (let i = 0; i < pa.length; i += 4) { const d = Math.max(Math.abs(pa[i] - pb[i]), Math.abs(pa[i + 1] - pb[i + 1]), Math.abs(pa[i + 2] - pb[i + 2]));
                max = Math.max(max, d); sum += d; if (d > 4) over4++; if (d > 16) over16++; const v = Math.min(255, d * 8); diff.data[i] = v; diff.data[i + 1] = v; diff.data[i + 2] = v; diff.data[i + 3] = 255; }
              g.putImageData(diff, (w + 8) * 2, 0);
              return { max, mean: +(sum / (w * h)).toFixed(3), over4, over16, pixels: w * h, png: c.toDataURL('image/png').split(',')[1] };
            })()`);
            fs.writeFileSync(path.join(output, `${name}-pair.png`), Buffer.from(result.png, 'base64'));
            log(`  compare ${name}: max ${result.max}, mean ${result.mean}, ${result.over4} px over 4, ${result.over16} px over 16 of ${result.pixels}`);
          }
        }
        await js("document.getAnimations().forEach(a => a.playState === 'paused' && a.play()), true");
      }
    }
    if (ONLY.has('leak')) {
      // Which views stay in memory after they leave the page: switch a few times, then group the elements no longer
      // in the document by the class of their detached top, and save a heap snapshot for the retainer paths.
      const counters = async () => { await send('HeapProfiler.collectGarbage', {}, main); return (await send('Memory.getDOMCounters', {}, main)).nodes; };
      log('leak start nodes', await counters());
      for (let k = 0; k < 9; k++) { await nav('chat', { sessionId: longest[k % longest.length].id }); await delay(2000); await nav(['home', 'botsShell', 'kip'][k % 3]); await delay(2000); log(`leak cycle ${k + 1} nodes`, await counters()); }
      const proto = await send('Runtime.evaluate', { expression: 'Element.prototype' }, main);
      const found = await send('Runtime.queryObjects', { prototypeObjectId: proto.result.objectId }, main);
      const grouped = await send('Runtime.callFunctionOn', { objectId: found.objects.objectId, returnByValue: true, functionDeclaration: `function () {
        const tops = new Map();
        for (const node of this) { try { if (!(node instanceof Element) || node.isConnected) continue; } catch { continue; } let top = node; while (top.parentNode) top = top.parentNode; if (!tops.has(top)) tops.set(top, 0); tops.set(top, tops.get(top) + 1); }
        const byClass = {};
        for (const [top, count] of tops) { const k = (top.nodeName || '?') + '.' + String(top.className?.baseVal ?? top.className ?? '').split(' ').slice(0, 2).join('.') + (top.id ? '#' + top.id : ''); byClass[k] = byClass[k] || { tops: 0, elements: 0 }; byClass[k].tops++; byClass[k].elements += count; }
        return Object.entries(byClass).sort((a, b) => b[1].elements - a[1].elements).slice(0, 25);
      }` }, main);
      if (grouped.exceptionDetails) throw new Error(JSON.stringify(grouped.exceptionDetails).slice(0, 600));
      log('leak detached by top:'); for (const [k, v] of grouped.result.value) log(`  ${String(v.elements).padStart(8)} elements in ${v.tops} trees  ${k}`);
      const chunks = []; const onChunk = msg => { if (msg.method === 'HeapProfiler.addHeapSnapshotChunk' && msg.sessionId === main) chunks.push(msg.params.chunk); };
      listeners.add(onChunk); await send('HeapProfiler.enable', {}, main);
      await send('HeapProfiler.takeHeapSnapshot', { reportProgress: false }, main); listeners.delete(onChunk);
      fs.writeFileSync(path.join(output, 'leak.heapsnapshot'), chunks.join('')); log('leak snapshot saved');
    }
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(results, null, 2));
    log('DONE ' + output);
  } catch (error) {
    code = 1; log('ERROR ' + (error.stack || error));
  } finally {
    try { ws?.close(); } catch { /* closed */ }
    // Only this run's own app: the Electron process tree it started (its backend is a child of it).
    if (app.pid) spawn('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' }).on('exit', () => { slots.releaseSlots(); process.exit(code); });
    else { slots.releaseSlots(); process.exit(code); }
  }
}
main0();
