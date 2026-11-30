// Tab switching speed and the Browse logo (2026-11-29, David: "the transition between tabs its a little slow" and
// "the logo of the Browser doesnt animate when in the browse tab"). Run by ui-smoke behind --shell-speed-only:
//   node scripts/run-electron-test.cjs ui-smoke --shell-speed-only
// The page side (PROBE) times a tab switch frame by frame: the click, the first frame the new view holds real content,
// the frame its fade-in passes 50% opacity, the frame the transition ends, and every fetch started meanwhile.
const assert = require('node:assert/strict');
const path = require('node:path');
const { BrowserWindow } = require('electron');
const shell = require('./shell-support.cjs');

const PROBE = `(() => {
  if (window.__speed) return true;
  const fetches = [];
  const realFetch = window.fetch.bind(window);
  window.fetch = (...args) => {
    const rec = { url: String(args[0]?.url || args[0]).replace(location.origin, '').split('?')[0], start: performance.now() };
    fetches.push(rec);
    return realFetch(...args).then(r => { rec.end = performance.now(); return r; }, e => { rec.end = performance.now(); throw e; });
  };
  const longTasks = [];
  try { new PerformanceObserver(list => { for (const e of list.getEntries()) longTasks.push({ start: e.startTime, duration: e.duration }); }).observe({ type: 'longtask', buffered: false }); } catch {}
  const transitions = [];
  const realStart = document.startViewTransition?.bind(document);
  if (realStart) document.startViewTransition = (...args) => {
    const rec = { start: performance.now() }; transitions.push(rec);
    const t = realStart(...args);
    t.ready.then(() => { rec.ready = performance.now(); }, () => {});
    t.finished.then(() => { rec.finished = performance.now(); }, () => {});
    return t;
  };
  const newOpacity = () => {
    const css = getComputedStyle(document.documentElement, '::view-transition-new(kairos-tab)');
    return css && css.opacity !== '' && document.documentElement.classList.contains('tab-fade') ? Number(css.opacity) : null;
  };
  // Runs start() (a click or a switchTab call), then watches every frame until the switch has finished.
  window.__speed = {
    fetches, transitions,
    async measure(start, tab) {
      fetches.length = 0; transitions.length = 0; longTasks.length = 0;
      const before = document.getElementById('view-content');
      const t0 = performance.now();
      const done = start();
      const out = { tab, domReady: null, first: null, half: null, full: null, ended: null, fetches: [] };
      let doneAt = null; Promise.resolve(done).then(() => { doneAt = performance.now() - t0; });
      await new Promise(resolve => {
        const frame = () => {
          const t = performance.now() - t0;
          const v = document.getElementById('view-content');
          const real = v && v !== before && v.dataset.view === tab && !v.querySelector(':scope > .empty-state[role=status]') && v.childElementCount > 0;
          if (real && out.domReady === null) out.domReady = t;
          const op = newOpacity();
          const shown = real && (op === null || op >= 0.05);
          if (shown && out.first === null) out.first = t;
          if (real && (op === null || op >= 0.5) && out.half === null) out.half = t;
          if (real && (op === null || op >= 0.98) && out.full === null) out.full = t;
          const fading = document.documentElement.classList.contains('tab-fade');
          if (out.full !== null && !fading && doneAt !== null) { out.ended = t; return resolve(); }
          if (t > 4000) return resolve();
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      out.fetches = fetches.map(f => ({ url: f.url, start: Math.round(f.start - t0), end: f.end === undefined ? null : Math.round(f.end - t0) }));
      out.transition = transitions[0] ? { ready: transitions[0].ready && Math.round(transitions[0].ready - t0), finished: transitions[0].finished && Math.round(transitions[0].finished - t0) } : null;
      out.settled = doneAt;
      out.longTasks = longTasks.map(t => ({ start: Math.round(t.start - t0), duration: Math.round(t.duration) }));
      out.drawMs = document.querySelector('.chat-backdrop')?.dataset.drawMs ?? null;
      return out;
    },
  };
  return true;
})()`;

const TABS = [
  ['home', 'Home'], ['chat', 'Chats'], ['notes', 'Notes'], ['library', 'Library'], ['calendar', 'Calendar'], ['email', 'Email'],
  ['tasks', 'Automations'], ['tool-store', 'Tool Store'], ['cookbook', 'Cookbook'], ['forgeHome', 'Forge'], ['botsHome', 'Bots'],
];
const r = n => n === null || n === undefined ? '-' : String(Math.round(n));

// Switch to every tab in turn, twice (the first visit loads the view's module; the second is the warm case).
async function sweep({ js, delay, tabs, modeOf }) {
  const rows = [];
  for (const pass of ['cold', 'warm']) {
    for (const [tab, label] of tabs) {
      // Settle somewhere else first so each switch is a real change of tab.
      const away = modeOf(tab) === 'kairos' ? 'library' : tab === 'forgeHome' ? 'botsHome' : 'forgeHome';
      if (tab !== away) { await js(`import('/static/js/app.js').then(m => m.switchTab(${JSON.stringify(away)}))`); await delay(900); }
      const start = modeOf(tab) === 'forge' ? `() => import('/static/js/app.js').then(m => m.switchMode('forge'))`
        : `() => import('/static/js/app.js').then(m => m.switchTab(${JSON.stringify(tab)}))`;
      // import() is async, so the module is resolved before timing starts.
      await js(`import('/static/js/app.js').then(m => { window.__appModule = m; return true; })`);
      const run = modeOf(tab) === 'forge' ? `() => window.__appModule.switchMode('forge')` : `() => window.__appModule.switchTab(${JSON.stringify(tab)})`;
      const out = await js(`window.__speed.measure(${run}, ${JSON.stringify(tab)})`);
      await delay(500);
      rows.push({ pass, label, ...out });
    }
  }
  return rows;
}

function table(rows) {
  const lines = ['look | pass | tab | domReady | first | half | full | ended | fetches before domReady (n, last end)'];
  for (const x of rows) {
    const blocking = x.fetches.filter(f => f.end !== null && f.end <= (x.domReady ?? 1e9));
    lines.push([x.look || '', x.pass, x.label, r(x.domReady), r(x.first), r(x.half), r(x.full), r(x.ended), `${x.fetches.length} total, ${blocking.length} before content, last end ${r(Math.max(0, ...blocking.map(f => f.end)))}`].join(' | '));
  }
  return lines.join(String.fromCharCode(10));
}

// The Browse window: the desktop bridge's stand-in preload (as browse-ui-checks.cjs does), so the app is in the desktop
// shell and Browse can be its mode. Console errors in it fail the run.
function browseWindow(base, partition) {
  const errors = [];
  const win = new BrowserWindow({ width: 1440, height: 900, show: false, useContentSize: true,
    webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, partition,
      preload: path.join(__dirname, 'fixtures', 'browse-bridge-stub.cjs') } });
  win.webContents.on('console-message', details => { if (details.level === 'error') errors.push(details.message); });
  const run = code => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
  const until = async (condition, timeout = 10000) => {
    for (const end = Date.now() + timeout; Date.now() < end; await new Promise(r => setTimeout(r, 50))) if (await run(`return !!(${condition});`)) return;
    throw new Error('Timed out waiting for ' + condition);
  };
  const look = mode => run(`return import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)}, solidChrome: false }));`);
  return { win, run, until, look, errors };
}

// Browse's own tab switch, timed like the others (it is entered from the logo's menu, a mode change).
async function browseSpeed({ base, look }) {
  const { win, run, until, look: setLook, errors } = browseWindow(base, 'shell-speed-browse-time-' + look);
  try {
    await win.loadURL(base);
    await until("document.querySelector('#app-switcher')");
    await setLook(look); await new Promise(r => setTimeout(r, 500));
    await run(PROBE);
    await run("window.__appModule = await import('/static/js/app.js'); return true;");
    const rows = [];
    for (const pass of ['cold', 'warm']) {
      const out = await run("return window.__speed.measure(() => window.__appModule.switchMode('browse'), 'browse');");
      await new Promise(r => setTimeout(r, 700));
      rows.push({ pass, label: 'Browse', look, ...out });
      await run("await window.__appModule.switchMode('kairos'); return true;"); await new Promise(r => setTimeout(r, 900));
    }
    assert.deepEqual(errors, [], 'Browse speed: console errors');
    return rows;
  } finally { win.destroy(); }
}

// A logo's movement, measured the way a person sees it: the mark's box is captured five times, 350 ms apart, and the
// pixels that changed between pictures are counted. Under reduced motion the page has nothing to repaint, and an
// offscreen window does not deliver a picture then, so that case is read from the page: no running animation, no moon.
async function logoMotion({ base, output, fs, mode, reduce, look, collapsed, tag }) {
  const { win, run, until, look: setLook, errors } = browseWindow(base, `shell-speed-${mode}${reduce ? '-r' : ''}${collapsed ? '-c' : ''}-${look}`);
  try {
    await win.loadURL(base);
    await until("document.querySelector('#app-switcher')");
    // Reduced motion is emulated after the page has loaded; the page's own checks read the media query when a mark is built.
    if (reduce) { win.webContents.debugger.attach('1.3'); await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }); }
    await setLook(look);
    await run(`return ${shell.pickApp(mode)};`);
    await until(`document.documentElement.dataset.appMode === '${mode}' && document.querySelector('#app-switcher .k-mark-${mode}')`);
    if (mode === 'browse') await until("document.querySelector('.browse-side')");
    if (collapsed) { await run("document.getElementById('sidebar-toggle').click(); return true;"); await until("document.documentElement.classList.contains('sidebar-collapsed')"); }
    await new Promise(r => setTimeout(r, 900));
    const state = await run(`const svg = document.querySelector('#app-switcher .k-mark-svg'); return { live: svg.classList.contains('is-live'), reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, moon: (() => { const q = svg.querySelector('.k-mark-moon')?.getBoundingClientRect(); return q ? [Math.round(q.left * 10) / 10, Math.round(q.top * 10) / 10] : null; })(), moonAnimation: svg.querySelector('.k-mark-moon') ? getComputedStyle(svg.querySelector('.k-mark-moon')).animationName : null, running: svg.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length };`);
    let changed = null;
    if (!reduce) {
      const box = await run("const r = document.querySelector('#app-switcher .rd-brand-mk').getBoundingClientRect(); return { x: Math.floor(r.left), y: Math.floor(r.top), width: Math.ceil(r.width), height: Math.ceil(r.height) };");
      const frames = [];
      for (let i = 0; i < 5; i++) {
        const image = await win.webContents.capturePage(box);
        frames.push(image.toBitmap());
        if (tag) fs.writeFileSync(path.join(output, `${tag}-${i}.png`), image.toPNG());
        await new Promise(r => setTimeout(r, 350));
      }
      changed = frames.slice(1).map((f, i) => { let n = 0; for (let k = 0; k < f.length; k += 4) if (f[k] !== frames[i][k] || f[k + 1] !== frames[i][k + 1] || f[k + 2] !== frames[i][k + 2]) n++; return n; });
    }
    const moonLater = await run("const q = document.querySelector('#app-switcher .k-mark-moon')?.getBoundingClientRect(); return q ? [Math.round(q.left * 10) / 10, Math.round(q.top * 10) / 10] : null;");
    assert.deepEqual(errors, [], `${mode} logo: console errors`);
    return { changed, state, moonLater };
  } finally { win.destroy(); }
}

const BUDGET = { half: 120, coldHalf: 160, full: 200, coldFull: 300 };   // ms from the click (the aim is 100; measured medians are 40 to 70, and 20 ms of slack covers the other builders' runs sharing this CPU): 50% visible (warm / first visit), fully shown. A first visit also loads the view's code and Home draws a lot at once.

module.exports = async ({ js, win, waitFor, delay, navigate, capture, demoState, output, base, fs }) => {
  const stage = (process.argv.find(arg => arg.startsWith('--speed-stage=')) || '--speed-stage=after').slice('--speed-stage='.length);
  const checking = stage !== 'before';
  win.setContentSize(1440, 900); await delay(400);
  await waitFor("!!document.querySelector('#app-switcher')");
  await js(PROBE);
  const modeOf = tab => tab === 'forgeHome' ? 'forge' : tab === 'botsHome' ? 'bots' : 'kairos';
  const all = [];
  const logoOnly = process.argv.includes('--speed-logo-only');
  // The sweep changes the look and the app mode; the full run's next check expects the page as it found it.
  const startLook = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const restore = async () => {
    await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(startLook)}, solidChrome: false }))`);
    await js("try { localStorage.removeItem('kairos:app-mode'); } catch {} true");
  };
  // 1. shell-tab-switch-fast: every main tab, in both looks.
  for (const look of logoOnly ? [] : ['night', 'default']) {
    await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(look)}, solidChrome: false }))`); await delay(500);
    const rows = (await sweep({ js, delay, tabs: TABS, modeOf })).map(x => ({ ...x, look }));
    rows.push(...await browseSpeed({ base, look }));
    all.push(...rows);
  }
  if (all.length) console.log(table(all));
  fs.writeFileSync(path.join(output, `speed-${stage}.json`), JSON.stringify(all, null, 1));
  if (checking && all.length) {
    for (const x of all) {
      const limit = x.pass === 'cold' ? BUDGET.coldHalf : BUDGET.half;
      assert.ok(x.half !== null && x.half <= limit, `shell-tab-switch-fast: ${x.label} (${x.pass}, ${x.look}) is half visible after ${r(x.half)} ms, budget ${limit}: ${JSON.stringify(x.fetches.slice(0, 4))}`);
      assert.ok(x.full !== null && x.full <= (x.pass === 'cold' ? BUDGET.coldFull : BUDGET.full), `shell-tab-switch-fast: ${x.label} (${x.pass}, ${x.look}) is fully shown after ${r(x.full)} ms, budget ${BUDGET.full}`);
      assert.ok(x.ended !== null && x.ended < 4000, `shell-tab-switch-fast: ${x.label} switch never finished`);
    }
    console.log('PASS: shell-tab-switch-fast (' + all.length + ' switches, both looks).');
  }
  // 2. browse-logo-animates: the Browse mark moves while Browse is the mode (full sidebar and the 64px rail), in both
  // looks; under reduced motion nothing runs and the moon rests. Forge is measured beside it as the known-good mark.
  const logos = {};
  for (const look of ['night', 'default']) {
    for (const [mode, reduce, collapsed] of [['browse', false, false], ['forge', false, false], ['browse', false, true], ['browse', true, false]]) {
      const key = `${mode}${collapsed ? '-rail' : ''}${reduce ? '-reduced' : ''}-${look}`;
      logos[key] = await Promise.race([logoMotion({ base, output, fs, mode, reduce, look, collapsed, tag: `logo-${stage}-${key}` }),
        new Promise((_, no) => setTimeout(() => no(new Error(`browse-logo-animates: ${key} did not finish in 60 s`)), 60000))]);
    }
  }
  await restore();
  console.log('LOGOS ' + JSON.stringify(logos));
  if (checking) {
    for (const [key, v] of Object.entries(logos)) {
      if (key.includes('reduced')) {
        assert.equal(v.state.reduced, true, `${key}: reduced motion is on`);
        assert.equal(v.state.running, 0, `browse-logo-animates: ${key}: no animation runs under reduced motion`);
        assert.equal(v.state.moonAnimation, 'none', `browse-logo-animates: ${key}: the moon's orbit stops under reduced motion`);
      } else {
        assert.equal(v.state.live, true, `browse-logo-animates: ${key}: the mark is live`);
        assert.ok(v.state.running >= 4, `browse-logo-animates: ${key}: its loops run (${v.state.running})`);
        if (key.startsWith('browse')) assert.ok(Math.hypot(v.moonLater[0] - v.state.moon[0], v.moonLater[1] - v.state.moon[1]) > 2, `browse-logo-animates: ${key}: the moon moved along its orbit (${v.state.moon} then ${v.moonLater})`);
        assert.ok(v.changed.every(n => n > 100), `browse-logo-animates: ${key}: the picture changes every 350 ms (${v.changed})`);
      }
    }
    console.log('PASS: browse-logo-animates.');
  }
};
module.exports.PROBE = PROBE; module.exports.TABS = TABS;
