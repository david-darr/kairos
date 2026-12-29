// Tab switching speed and the Browse logo (2026-11-29, David: "the transition between tabs its a little slow" and
// "the logo of the Browser doesnt animate when in the browse tab"). Run by ui-smoke behind --shell-speed-only:
//   node scripts/run-electron-test.cjs ui-smoke --shell-speed-only [--speed-sidebar-only | --speed-logo-only] [--speed-stage=before]
// Three parts, each with its own name in the output:
//   shell-tab-switch-fast     every main tab, both looks: the fade's own length and shape (read from the running animations,
//                             so it does not depend on how fast the machine is), no read in front of the first frame, frames
//                             between the page drawing and it being half visible, and one loose wall-clock ceiling.
//   shell-sidebar-after-switch  the sidebar after every switch, quick repeated switches, and a slow server behind the sidebar:
//                             Browse's panel is never joined to the old rows, never vanishes and comes back.
//   browse-logo-animates      the Browse mark moves (header, the 64 px rail, the app menu, an All tabs tile), on its dotted
//                             orbit, and stops under reduced motion, also when that is switched on while it is showing.
// The page side (PROBE) times a tab switch frame by frame: the click, the first frame the new view holds real content, the
// frame its fade-in passes 50% opacity, the end of the transition, every animation on the view-transition pseudo-elements
// and every fetch started meanwhile.
const assert = require('node:assert/strict');
const path = require('node:path');
const { BrowserWindow } = require('electron');
require('./electron-out-of-sight.cjs');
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
  // start: a function that makes the switch, or null when a real click (sent from outside) will; its event time is then t0.
  window.__speed = {
    fetches, transitions,
    async measure(start, tab) {
      fetches.length = 0; transitions.length = 0;
      const before = document.getElementById('view-content');
      let t0 = performance.now(), clicked = !!start, doneAt = null;
      if (!start) document.addEventListener('click', e => { t0 = e.timeStamp; clicked = true; }, { capture: true, once: true });
      const done = start ? start() : null;
      const out = { tab, domReady: null, viewAt: null, first: null, half: null, full: null, ended: null, fades: {}, ticks: [], frameDom: null, frameHalf: null, fetches: [] };
      if (start) Promise.resolve(done).then(() => { doneAt = performance.now() - t0; });
      let n = 0;
      await new Promise(resolve => {
        const frame = () => {
          const t = performance.now() - t0;
          if (!clicked) return performance.now() - t0 > 3000 ? resolve() : requestAnimationFrame(frame);
          n++; out.ticks.push(Math.round(t));
          const v = document.getElementById('view-content');
          if (v !== before && out.viewAt === null) out.viewAt = t;
          const real = v && v !== before && v.dataset.view === tab && !v.querySelector(':scope > .empty-state[role=status]') && v.childElementCount > 0;
          if (real && out.domReady === null) { out.domReady = t; out.frameDom = n; }
          const op = newOpacity();
          if (real && (op === null || op >= 0.05) && out.first === null) out.first = t;
          if (real && (op === null || op >= 0.5) && out.half === null) { out.half = t; out.frameHalf = n; }
          if (real && (op === null || op >= 0.98) && out.full === null) out.full = t;
          for (const a of document.getAnimations()) {
            const pseudo = a.effect?.pseudoElement;
            if (pseudo && pseudo.startsWith('::view-transition')) out.fades[pseudo + ' ' + a.animationName] = Math.round(a.effect.getTiming().duration);
          }
          const fading = document.documentElement.classList.contains('tab-fade');
          if (out.full !== null && !fading && (!start || doneAt !== null)) { out.ended = t; return resolve(); }
          if (t > 4000) return resolve();
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      out.fetches = fetches.map(f => ({ url: f.url, start: Math.round(f.start - t0), end: f.end === undefined ? null : Math.round(f.end - t0) }));
      const tr = transitions[0];
      out.ready = tr && tr.ready ? Math.round(tr.ready - t0) : null;
      out.readyFrames = out.ready === null ? null : out.ticks.filter(t => t <= out.ready).length;
      out.halfLagFrames = out.frameHalf !== null && out.frameDom !== null ? out.frameHalf - out.frameDom : null;
      out.settled = doneAt;
      return out;
    },
  };
  // The sidebar as a person would see it, for the checks to compare with what the app mode says it should be.
  window.__sidebarState = () => {
    const q = s => [...document.querySelectorAll(s)];
    return {
      mode: document.documentElement.dataset.appMode, view: document.documentElement.dataset.view,
      brand: document.querySelector('#app-switcher .rd-brand-name')?.textContent || null, switchers: q('#app-switcher').length,
      primary: q('#rd-primary').length, allTabsButtons: q('#rd-all-tabs-btn').length, footerRows: q('#sidebar-footer .sidebar-footer-row').length,
      active: q('#sidebar .nav-item.active[data-tab]').map(n => n.dataset.tab), current: q('#sidebar [aria-current=page]').length,
      rows: q('#nav .nav-item[data-tab], #rd-primary .nav-item[data-tab]').map(n => n.dataset.tab),
      forgeSections: q('.forge-project-section').length, dockedSides: q('#nav > .browse-side.is-docked').length, sides: q('.browse-side').length,
      navChildren: [...document.getElementById('nav').children].map(n => String(n.className).split(' ')[0]),
      focusOk: !document.activeElement || document.activeElement === document.body || document.activeElement.isConnected,
    };
  };
  return true;
})()`;

// [tab id, label, mode]
const TABS = [
  ['home', 'Home', 'kairos'], ['chat', 'Chats', 'kairos'], ['notes', 'Notes', 'kairos'], ['library', 'Library', 'kairos'], ['calendar', 'Calendar', 'kairos'],
  ['email', 'Email', 'kairos'], ['tasks', 'Automations', 'kairos'], ['tool-store', 'Tool Store', 'kairos'], ['cookbook', 'Cookbook', 'kairos'],
  ['forgeHome', 'Forge', 'forge'], ['botsHome', 'Bots', 'bots'],
];
const r = n => n === null || n === undefined ? '-' : String(Math.round(n));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Structure first, wall clock last. These do not depend on how busy the machine is:
const FADE_MS = 120;            // every view-transition animation is --rd-dur-tap long, or shorter
const READY_FRAMES = 8;         // frames before the transition starts: FIRST_DRAW_WAIT (80 ms) plus two
const HALF_LAG_FRAMES = 5;      // frames from "the page has drawn" to "half visible": the fade's curve, not the machine
const CEILING = { half: 250, full: 400 };   // the one wall-clock gate, loose on purpose (before the fix: 150 to 270 and 240 to 355)

// What the sidebar must show once a switch has finished.
function sidebarProblems(s, expect) {
  const out = [];
  const bad = (cond, text) => { if (!cond) out.push(text); };
  bad(s.mode === expect.mode, `mode ${s.mode}, wanted ${expect.mode}`);
  bad(s.brand === expect.brand, `logo says ${s.brand}, wanted ${expect.brand}`);
  bad(s.switchers === 1, `${s.switchers} logos`);
  bad(s.footerRows === 1, `${s.footerRows} profile rows`);
  bad(s.current === s.active.length, `${s.current} aria-current marks for ${s.active.length} active rows`);
  bad(s.active.length <= 1, `rows active: ${s.active}`);
  if (expect.tab && s.rows.includes(expect.tab)) bad(s.active[0] === expect.tab, `row ${expect.tab} is not the active one (active: ${s.active})`);
  if (expect.mode === 'kairos' || expect.mode === 'bots') {
    bad(s.primary === 1 && s.allTabsButtons === 1, `Kairos sidebar has ${s.primary} main groups and ${s.allTabsButtons} All tabs buttons`);
    bad(s.forgeSections === 0 && s.dockedSides === 0 && s.sides === 0, `Forge or Browse parts left over (${s.forgeSections} Forge sections, ${s.sides} Browse panels)`);
  }
  if (expect.mode === 'forge') {
    bad(s.forgeSections === 1, `${s.forgeSections} Forge project sections`);
    bad(s.primary === 0 && s.allTabsButtons === 0 && s.dockedSides === 0, 'Kairos rows or a Browse panel beside Forge');
  }
  if (expect.mode === 'browse') {
    bad(s.dockedSides === 1 && s.sides === 1, `${s.dockedSides} docked and ${s.sides} Browse panels`);
    bad(s.rows.length === 0 && s.primary === 0 && s.allTabsButtons === 0 && s.forgeSections === 0, `Kairos rows beside Browse's panel: ${s.rows}`);
    bad(s.navChildren.every(c => c === 'browse-side'), `nav holds ${s.navChildren}`);
  }
  bad(s.focusOk, 'focus is on something that is no longer in the page');
  return out;
}

// Every main tab, in the order given; `pass` names it. Real clicks on the sidebar row where there is one.
async function sweep({ js, win, delay, tabs, passes, problems, look }) {
  const rows = [];
  await js(`import('/static/js/app.js').then(m => { window.__appModule = m; return true; })`);
  for (const pass of passes) {
    for (const [tab, label, mode] of tabs) {
      // Settle somewhere else first so each switch is a real change of tab.
      const away = mode === 'kairos' ? 'library' : tab === 'forgeHome' ? 'botsHome' : 'forgeHome';
      if (tab !== away) { await js(`window.__appModule.switchTab(${JSON.stringify(away)})`); await delay(900); }
      let out;
      const spot = pass.click && mode === 'kairos' ? await js(`(() => { const n = document.querySelector('#sidebar .nav-item[data-tab="${tab}"]'); if (!n || !n.getClientRects().length) return null; const b = n.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`) : null;
      if (spot) {
        const run = js(`window.__speed.measure(null, ${JSON.stringify(tab)})`);
        await delay(60);
        win.webContents.sendInputEvent({ type: 'mouseMove', x: spot.x, y: spot.y });
        win.webContents.sendInputEvent({ type: 'mouseDown', x: spot.x, y: spot.y, button: 'left', clickCount: 1 });
        win.webContents.sendInputEvent({ type: 'mouseUp', x: spot.x, y: spot.y, button: 'left', clickCount: 1 });
        out = await run; out.how = 'click';
      } else {
        const start = mode === 'forge' ? `() => window.__appModule.switchMode('forge')` : `() => window.__appModule.switchTab(${JSON.stringify(tab)})`;
        out = await js(`window.__speed.measure(${start}, ${JSON.stringify(tab)})`); out.how = 'call';
      }
      await delay(300);
      const state = await js('window.__sidebarState()');
      for (const text of sidebarProblems(state, { mode, brand: mode === 'forge' ? 'FORGE' : 'KAIROS', tab })) problems.push(`sidebar after ${label} (${pass.name}, ${look}): ${text}`);
      rows.push({ pass: pass.name, label, look, ...out });
      await delay(200);
    }
  }
  return rows;
}

// The structure and the one loose ceiling, for one measured switch.
function switchProblems(x, where) {
  const out = [];
  const name = `${x.label || x.tab} (${where})`;
  if (x.domReady === null || x.half === null || x.full === null || x.ended === null) return [`${name}: the switch never showed or never finished`];
  for (const [key, ms] of Object.entries(x.fades)) {
    if (ms > FADE_MS) out.push(`${name}: ${key} runs ${ms} ms, over the ${FADE_MS} ms fade`);
    if (key.startsWith('::view-transition-group(root)')) out.push(`${name}: the page-root group animation is running again (${key}, ${ms} ms)`);
  }
  if (x.readyFrames !== null && x.readyFrames > READY_FRAMES) out.push(`${name}: the transition started after ${x.readyFrames} frames, over ${READY_FRAMES}`);
  if (x.halfLagFrames !== null && x.halfLagFrames > HALF_LAG_FRAMES) out.push(`${name}: ${x.halfLagFrames} frames from drawn to half visible, over ${HALF_LAG_FRAMES}`);
  if (x.half > CEILING.half) out.push(`${name}: half visible after ${r(x.half)} ms, over the ${CEILING.half} ms ceiling`);
  if (x.full > CEILING.full) out.push(`${name}: fully shown after ${r(x.full)} ms, over the ${CEILING.full} ms ceiling`);
  return out;
}

function table(rows) {
  const lines = ['look | pass | tab | how | domReady | half | full | ended | frames ready/lag | fades (ms) | fetches (n)'];
  for (const x of rows) lines.push([x.look || '', x.pass, x.label, x.how || '', r(x.domReady), r(x.half), r(x.full), r(x.ended), `${x.readyFrames}/${x.halfLagFrames}`,
    [...new Set(Object.values(x.fades))].join(','), x.fetches.length].join(' | '));
  return lines.join(String.fromCharCode(10));
}

// The desktop app's window: the bridge stand-in preload (as browse-ui-checks.cjs does), so Browse can be a mode.
// Console errors in it fail the run.
function desktopWindow(base, partition) {
  const errors = [];
  const win = new BrowserWindow({ width: 1440, height: 900, show: false, useContentSize: true,
    webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, partition,
      preload: path.join(__dirname, 'fixtures', 'browse-bridge-stub.cjs') } });
  win.webContents.on('console-message', details => { if (details.level === 'error') errors.push(details.message); });
  // An exception in the page comes back as its own text (Electron's "Script failed to execute" says nothing).
  let last = '';
  const run = async code => {
    try { new Function(`return (async () => { ${code} })()`); } catch (e) { throw new Error(`script does not parse (${e.message}): ${code.slice(0, 300)}`); }
    last = code.replace(/\s+/g, ' ').slice(0, 200);
    const out = await win.webContents.executeJavaScript(`(async () => { try { return await (async () => { ${code} })(); } catch (e) { return { __pageError: String((e && e.stack) || e) }; } })()`);
    if (out && out.__pageError) throw new Error(out.__pageError + ' in: ' + code.slice(0, 300));
    return out;
  };
  const until = async (condition, timeout = 10000) => {
    for (const end = Date.now() + timeout; Date.now() < end; await sleep(50)) if (await run(`return !!(${condition});`)) return;
    throw new Error('Timed out waiting for ' + condition);
  };
  const look = mode => run(`return import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)}, solidChrome: false }));`);
  const reduced = async on => {
    if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: on ? [{ name: 'prefers-reduced-motion', value: 'reduce' }] : [] });
  };
  return { win, run, until, look, reduced, errors, last: () => last };
}

// Browse's own switch, in its window (a mode change, entered from the logo's menu), timed like the others.
async function browseSpeed({ base, look, problems, demoState }) {
  const w = desktopWindow(base, 'shell-speed-browse-time-' + look);
  try {
    await w.win.loadURL(base);
    await w.until("document.querySelector('#app-switcher')");
    await w.look(look); await sleep(500);
    await w.run(PROBE);
    await w.run("window.__appModule = await import('/static/js/app.js'); return true;");
    const rows = [];
    for (const pass of ['cold', 'warm']) {
      const out = await w.run("return window.__speed.measure(() => window.__appModule.switchMode('browse'), 'browse');");
      await sleep(700);
      Object.assign(out, { pass, label: 'Browse', look, how: 'call' });
      problems.push(...switchProblems(out, `${pass}, ${look}`));
      for (const text of sidebarProblems(await w.run('return window.__sidebarState();'), { mode: 'browse', brand: 'BROWSE' })) problems.push(`sidebar after Browse (${pass}, ${look}): ${text}`);
      rows.push(out);
      await w.run("await window.__appModule.switchMode('kairos'); return true;"); await sleep(900);
    }
    if (w.errors.length) problems.push(`Browse speed: console errors ${JSON.stringify(w.errors)}`);
    return rows;
  } finally { w.win.destroy(); }
}

// Sidebar scenarios with a slow server behind the sidebar (auth status and installed tabs take 300 ms): a mode change must
// not wait for it, nor show the old rows, a half-built sidebar or a vanished panel meanwhile. Main window: Forge and Bots.
async function slowServerModes({ js, delay, demoState, problems }) {
  const rows = [];
  await js(`import('/static/js/app.js').then(m => { window.__appModule = m; return true; })`);
  for (const [tab, label, mode] of TABS.filter(t => t[2] !== 'kairos')) {
    await js(`window.__appModule.switchTab('library')`); await delay(900);
    await js(`import('/static/js/api.js').then(m => m.clearSharedReads())`);
    demoState.sidebarDelay = 300;
    try {
      const start = mode === 'forge' ? `() => window.__appModule.switchMode('forge')` : `() => window.__appModule.switchTab(${JSON.stringify(tab)})`;
      const out = await js(`window.__speed.measure(${start}, ${JSON.stringify(tab)})`);
      Object.assign(out, { pass: 'slow server', label, look: '', how: 'call' });
      if (out.domReady !== null && out.domReady >= 250) problems.push(`${label} on a slow server: the page waited ${r(out.domReady)} ms, so it is waiting on the server`);
      problems.push(...switchProblems(out, 'slow server'));
      const state = await js('window.__sidebarState()');
      for (const text of sidebarProblems(state, { mode, brand: mode === 'forge' ? 'FORGE' : 'KAIROS', tab })) problems.push(`sidebar after ${label} on a slow server: ${text}`);
      rows.push(out);
    } finally { demoState.sidebarDelay = 0; }
    await delay(500);
  }
  return rows;
}

// Quick repeated switches, with the slow server: the last one wins, and one sidebar is left.
async function rapidSwitches({ js, delay, demoState, problems }) {
  await js(`import('/static/js/app.js').then(m => { window.__appModule = m; return true; })`);
  const cases = [
    ['Forge then Kairos', "const p = [m.switchMode('forge')]; await new Promise(r => setTimeout(r, 50)); p.push(m.switchMode('kairos')); await Promise.all(p);", { mode: 'kairos', brand: 'KAIROS', tab: 'home' }],
    ['Bots, Library, Forge, Home', "const p = [m.switchTab('botsHome')]; await new Promise(r => setTimeout(r, 40)); p.push(m.switchTab('library')); await new Promise(r => setTimeout(r, 40)); p.push(m.switchMode('forge')); await new Promise(r => setTimeout(r, 40)); p.push(m.switchMode('kairos')); await Promise.all(p);", { mode: 'kairos', brand: 'KAIROS', tab: 'home' }],
    ['Bots then Forge', "const p = [m.switchTab('botsHome')]; await new Promise(r => setTimeout(r, 30)); p.push(m.switchMode('forge')); await Promise.all(p);", { mode: 'forge', brand: 'FORGE', tab: 'forgeHome' }],
  ];
  for (const [name, body, expect] of cases) {
    await js(`window.__appModule.switchMode('kairos')`); await delay(1200);
    await js(`import('/static/js/api.js').then(m => m.clearSharedReads())`);
    demoState.sidebarDelay = 250;
    try {
      await js(`(async () => { const m = window.__appModule; ${body} return true; })()`);
      await delay(1500);
      const state = await js('window.__sidebarState()');
      for (const text of sidebarProblems(state, expect)) problems.push(`rapid switches (${name}): ${text}`);
      if (expect.mode === 'kairos' && !(await js(`document.documentElement.dataset.view === ${JSON.stringify(expect.tab)}`))) problems.push(`rapid switches (${name}): the page is not ${expect.tab}`);
    } finally { demoState.sidebarDelay = 0; }
  }
}

// Browse's panel while its sidebar is being drawn: watch every frame of the switch in and out with a slow server.
async function browsePanelNeverJumps({ base, problems, demoState }) {
  const w = desktopWindow(base, 'shell-speed-browse-panel');
  try {
    await w.win.loadURL(base);
    await w.until("document.querySelector('#app-switcher')");
    await w.run(PROBE);
    await w.run("window.__appModule = await import('/static/js/app.js'); return true;");
    const watch = (ms) => `const trace = []; const end = performance.now() + ${ms};
      await new Promise(done => { const frame = () => { trace.push({ mode: document.documentElement.dataset.appMode, docked: !!document.querySelector('#nav > .browse-side.is-docked'),
        rows: document.querySelectorAll('#nav .nav-item[data-tab], #rd-primary .nav-item[data-tab]').length }); performance.now() < end ? requestAnimationFrame(frame) : done(); }; requestAnimationFrame(frame); });
      return trace;`;
    const judge = (trace, entering, label) => {
      // One line per kind of fault: the first frame it shows in, and how many frames it lasts.
      const faults = new Map();
      const flag = (kind, i) => { const f = faults.get(kind) || { first: i, frames: 0 }; f.frames++; faults.set(kind, f); };
      let seen = false;
      trace.forEach((f, i) => {
        if (entering) {
          if (f.mode === 'browse' && f.rows > 0) flag(f.docked ? `Browse's panel joined to ${f.rows} old rows` : `Browse's mode with ${f.rows} old rows`, i);
          if (seen && !f.docked) flag("the Browse panel vanished", i);
          seen = seen || f.docked;
        } else if (f.mode === 'kairos' && f.rows === 0) flag('a blank sidebar', i);
      });
      for (const [kind, f] of faults) problems.push(`${label}: ${kind}, from frame ${f.first} for ${f.frames} frames`);
      if (entering && !seen) problems.push(`${label}: Browse's panel never showed`);
      const last = trace.at(-1);
      if (entering ? !last.docked : last.rows === 0) problems.push(`${label}: it did not end in the right state`);
    };
    for (const [from, label] of [['kairos', 'into Browse'], ['browse', 'back out of Browse']]) {
      if (label === 'back out of Browse') await w.run("await window.__appModule.switchMode('browse'); return true;");
      await sleep(900);
      await w.run("await import('/static/js/api.js').then(m => m.clearSharedReads()); return true;");
      demoState.sidebarDelay = 300;
      try {
        const entering = label === 'into Browse';
        const traced = w.run(watch(1200));
        await sleep(30);
        w.run(`await window.__appModule.switchMode(${entering ? "'browse'" : "'kairos'"}); return true;`);
        judge(await traced, entering, `slow server, ${label}`);
      } finally { demoState.sidebarDelay = 0; }
      await sleep(600);
    }
    if (w.errors.length) problems.push(`Browse panel: console errors ${JSON.stringify(w.errors)}`);
  } finally { w.win.destroy(); }
}

// Quick repeated switches into and out of Browse (its window).
async function browseRapid({ base, problems, demoState }) {
  const w = desktopWindow(base, 'shell-speed-browse-rapid');
  try {
    await w.win.loadURL(base);
    await w.until("document.querySelector('#app-switcher')");
    await w.run(PROBE);
    await w.run("window.__appModule = await import('/static/js/app.js'); return true;");
    for (const [name, last] of [['Browse, Kairos, Browse', 'browse'], ['Kairos, Browse, Kairos', 'kairos']]) {
      await w.run("await import('/static/js/api.js').then(m => m.clearSharedReads()); await window.__appModule.switchMode('kairos'); return true;"); await sleep(1000);
      demoState.sidebarDelay = 250;
      try {
        await w.run(`const m = window.__appModule; const p = [m.switchMode(${last === 'browse' ? "'browse'" : "'kairos'"})]; await new Promise(r => setTimeout(r, 50));
          p.push(m.switchMode(${last === 'browse' ? "'kairos'" : "'browse'"})); await new Promise(r => setTimeout(r, 50)); p.push(m.switchMode(${last === 'browse' ? "'browse'" : "'kairos'"})); await Promise.all(p); return true;`);
        await sleep(1500);
        for (const text of sidebarProblems(await w.run('return window.__sidebarState();'), { mode: last, brand: last === 'browse' ? 'BROWSE' : 'KAIROS', tab: last === 'kairos' ? 'home' : undefined })) problems.push(`rapid switches (${name}): ${text}`);
      } finally { demoState.sidebarDelay = 0; }
    }
    if (w.errors.length) problems.push(`Browse rapid: console errors ${JSON.stringify(w.errors)}`);
  } finally { w.win.destroy(); }
}

// Under reduced motion the switch is a plain, short fade: no scale, the same 120 ms.
async function reducedMotionSwitch({ base, problems }) {
  const w = desktopWindow(base, 'shell-speed-reduced-switch');
  try {
    await w.win.loadURL(base);
    await w.until("document.querySelector('#app-switcher')");
    await w.run(PROBE);
    await w.reduced(true);
    await w.run("window.__appModule = await import('/static/js/app.js'); await window.__appModule.switchTab('library'); return true;"); await sleep(800);
    const out = await w.run("return window.__speed.measure(() => window.__appModule.switchTab('notes'), 'notes');");
    out.label = 'Notes';
    problems.push(...switchProblems(out, 'reduced motion'));
    for (const key of Object.keys(out.fades)) if (!/rd-tab-fade-(in|out)|^::view-transition-group/.test(key)) problems.push(`reduced motion: ${key} is not a plain fade`);
    if (!Object.keys(out.fades).length) problems.push('reduced motion: no fade was seen at all');
  } finally { w.win.destroy(); }
}

// ---- the Browse logo ----

// The moon's place: its distance from the dotted orbit (in the mark's own units) and where it is on screen.
const MOON = (selector) => `(() => {
  const svg = document.querySelector(${JSON.stringify(selector)}); if (!svg) return null;
  const moon = svg.querySelector('.k-mark-moon'), orbit = svg.querySelector('path[stroke-dasharray]');
  const box = moon.getBoundingClientRect(), centre = new DOMPoint(box.left + box.width / 2, box.top + box.height / 2).matrixTransform(svg.getScreenCTM().inverse());
  let best = Infinity; const length = orbit.getTotalLength();
  for (let i = 0; i <= 400; i++) { const p = orbit.getPointAtLength(length * i / 400); best = Math.min(best, Math.hypot(p.x - centre.x, p.y - centre.y)); }
  return { at: [Math.round(box.left * 10) / 10, Math.round(box.top * 10) / 10], off: Math.round(best * 100) / 100, animation: getComputedStyle(moon).animationName,
    running: svg.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length };
})()`;
const MOON_MIN_MOVE = 2;       // px on screen between two samples 600 ms apart
const MOON_MAX_OFF = 2.5;      // mark units (a 108 box) from the dotted orbit

async function logoMotion({ base, output, fs, mode, reduce, look, collapsed, tag }) {
  const w = desktopWindow(base, `shell-speed-${mode}${reduce ? '-r' : ''}${collapsed ? '-c' : ''}-${look}`);
  const problems = [];
  try {
    await w.win.loadURL(base);
    await w.until("document.querySelector('#app-switcher')");
    if (reduce) await w.reduced(true);
    await w.look(look);
    await w.run(`return ${shell.pickApp(mode)};`);
    await w.until(`document.documentElement.dataset.appMode === '${mode}' && document.querySelector('#app-switcher .k-mark-${mode}')`);
    if (mode === 'browse') await w.until("document.querySelector('.browse-side')");
    if (collapsed) { await w.run("document.getElementById('sidebar-toggle').click(); return true;"); await w.until("document.documentElement.classList.contains('sidebar-collapsed')"); }
    await sleep(900);
    const key = `${mode}${collapsed ? ' rail' : ''}${reduce ? ' reduced' : ''} ${look}`;
    const state = await w.run(`const svg = document.querySelector('#app-switcher .k-mark-svg'); return { live: svg.classList.contains('is-live'), reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, running: svg.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length };`);
    const moon = mode === 'browse' ? await w.run(`return ${MOON('#app-switcher .k-mark-browse')};`) : null;
    let changed = null, moonLater = null;
    if (!reduce) {
      // Pictures: the mark's box five times, 350 ms apart; the pixels that changed between pictures are counted.
      const box = await w.run("const r = document.querySelector('#app-switcher .rd-brand-mk').getBoundingClientRect(); return { x: Math.floor(r.left), y: Math.floor(r.top), width: Math.ceil(r.width), height: Math.ceil(r.height) };");
      const frames = [];
      for (let i = 0; i < 5; i++) {
        const image = await w.win.webContents.capturePage(box);
        frames.push(image.toBitmap());
        if (tag) fs.writeFileSync(path.join(output, `${tag}-${key.replace(/ /g, '-')}-${i}.png`), image.toPNG());
        await sleep(350);
      }
      changed = frames.slice(1).map((f, i) => { let n = 0; for (let k = 0; k < f.length; k += 4) if (f[k] !== frames[i][k] || f[k + 1] !== frames[i][k + 1] || f[k + 2] !== frames[i][k + 2]) n++; return n; });
      if (mode === 'browse') moonLater = await w.run(`return ${MOON('#app-switcher .k-mark-browse')};`);
    }
    // Read from the page rather than from pictures (an offscreen window sends none when nothing repaints).
    if (reduce) {
      if (!state.reduced) problems.push(`${key}: reduced motion is not on`);
      if (state.running !== 0) problems.push(`${key}: ${state.running} animations run under reduced motion`);
      if (moon && moon.animation !== 'none') problems.push(`${key}: the moon's orbit runs under reduced motion (${moon.animation})`);
    } else {
      if (!state.live) problems.push(`${key}: the mark is not live`);
      if (state.running < 4) problems.push(`${key}: only ${state.running} loops run`);
      if (!changed.every(n => n > 100)) problems.push(`${key}: the picture does not change every 350 ms (${changed})`);
      if (moon) {
        if (Math.hypot(moonLater.at[0] - moon.at[0], moonLater.at[1] - moon.at[1]) <= MOON_MIN_MOVE) problems.push(`${key}: the moon did not move (${moon.at} then ${moonLater.at})`);
        for (const m of [moon, moonLater]) if (m.off > MOON_MAX_OFF) problems.push(`${key}: the moon is ${m.off} units off its orbit`);
      }
    }
    // The app menu's live row and an All tabs tile hold the same mark; both are measured while Browse is the mode (menu) and in Kairos (tile).
    if (mode === 'browse' && !reduce && !collapsed) {
      await w.run("document.querySelector('#app-switcher').click(); return true;");
      await w.until("document.querySelector('.rd-modepop.is-on .rd-mrow[data-mode=browse] .k-mark-browse.is-live')");
      const sel = '.rd-modepop.is-on .rd-mrow[data-mode=browse] .rd-mrow-mk .k-mark-browse';
      const a = await w.run(`return ${MOON(sel)};`); await sleep(600); const b = await w.run(`return ${MOON(sel)};`);
      if (Math.hypot(b.at[0] - a.at[0], b.at[1] - a.at[1]) <= MOON_MIN_MOVE) problems.push(`${key}: the moon in the app menu's row did not move`);
      if (a.off > MOON_MAX_OFF) problems.push(`${key}: the menu row's moon is ${a.off} units off its orbit`);
      await w.run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true;");
      await sleep(400);
      await w.run("const m = await import('/static/js/app.js'); await m.switchMode('kairos'); return true;"); await sleep(900);
      await w.run("document.getElementById('rd-all-tabs-btn').click(); return true;");
      await w.until("document.querySelector('#rd-all-tabs .k-mark-browse')");
      const tile = '#rd-all-tabs .k-mark-browse';
      const c = await w.run(`return ${MOON(tile)};`); await sleep(600); const d = await w.run(`return ${MOON(tile)};`);
      if (Math.hypot(d.at[0] - c.at[0], d.at[1] - c.at[1]) <= MOON_MIN_MOVE) problems.push(`${key}: the moon on the All tabs tile did not move`);
      if (c.off > MOON_MAX_OFF) problems.push(`${key}: the tile's moon is ${c.off} units off its orbit`);
    }
    // Reduced motion switched on while the mark is showing: the moon stops and rests, with no rebuild; off again, it orbits again.
    if (mode === 'browse' && !reduce && !collapsed && look === 'night') {
      await w.run("const m = await import('/static/js/app.js'); await m.switchMode('browse'); return true;"); await sleep(900);
      const sel = '#app-switcher .k-mark-browse';
      await w.run("window.__keep = document.querySelector('#app-switcher .k-mark-browse'); return true;");
      await w.reduced(true); await sleep(250);
      const calm = await w.run(`return { ...${MOON(sel)}, same: window.__keep === document.querySelector('#app-switcher .k-mark-browse') };`);
      if (calm.animation !== 'none' || calm.running !== 0) problems.push(`${key}: switching reduced motion on while showing did not stop the moon (${calm.animation}, ${calm.running} running)`);
      if (!calm.same) problems.push(`${key}: the mark was rebuilt when reduced motion changed`);
      await w.reduced(false); await sleep(250);
      const live = await w.run(`return ${MOON(sel)};`);
      if (live.animation !== 'k-mark-orbit') problems.push(`${key}: the moon does not orbit again when reduced motion goes off (${live.animation})`);
    }
    if (w.errors.length) problems.push(`${key}: console errors ${JSON.stringify(w.errors)}`);
    return { problems, summary: { changed, state, moon, moonLater } };
  } catch (error) {
    console.error(`logoMotion ${mode} ${look}${reduce ? ' reduced' : ''}${collapsed ? ' rail' : ''} failed; last script: ${w.last()}`);
    throw error;
  } finally { w.win.destroy(); }
}

module.exports = async ({ js, win, waitFor, delay, navigate, capture, demoState, output, base, fs }) => {
  const stage = (process.argv.find(arg => arg.startsWith('--speed-stage=')) || '--speed-stage=after').slice('--speed-stage='.length);
  const checking = stage !== 'before';
  const only = process.argv.includes('--speed-logo-only') ? 'logo' : process.argv.includes('--speed-sidebar-only') ? 'sidebar' : '';
  win.setContentSize(1440, 900); await delay(400);
  await waitFor("!!document.querySelector('#app-switcher')");
  await js(PROBE);
  // The checks change the look and the app mode; the full run's next check expects the page as it found it.
  const startLook = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const restore = async () => {
    demoState.sidebarDelay = 0;
    await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(startLook)}, solidChrome: false }))`);
    await js("try { localStorage.removeItem('kairos:app-mode'); } catch {} true");
  };
  const done = (name, problems) => {
    if (problems.length) throw new assert.AssertionError({ message: `${name}: ${problems.length} problems\n - ${problems.join('\n - ')}` });
    console.log(`PASS: ${name}.`);
  };
  const all = [];

  // 1. shell-tab-switch-fast: every main tab (real clicks where the sidebar has a row), both looks.
  if (!only) {
    const problems = [];
    for (const [i, look] of ['night', 'default'].entries()) {
      await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(look)}, solidChrome: false }))`); await delay(500);
      // The first look's first pass loads each view's code. The second look's first pass is the first draw of the backdrop in that look.
      const passes = i === 0 ? [{ name: 'cold' }, { name: 'warm', click: true }] : [{ name: 'first in look', click: true }, { name: 'warm' }];
      const rows = await sweep({ js, win, delay, tabs: TABS, passes, problems, look });
      for (const x of rows) problems.push(...switchProblems(x, `${x.pass}, ${look}`));
      all.push(...rows, ...await browseSpeed({ base, look, problems, demoState }));
    }
    await reducedMotionSwitch({ base, problems });
    console.log(table(all));
    fs.writeFileSync(path.join(output, `speed-${stage}.json`), JSON.stringify(all, null, 1));
    if (checking) done(`shell-tab-switch-fast (${all.length} switches, both looks, real clicks where a row exists)`, problems);
    await restore();
  }

  // 2. shell-sidebar-after-switch: the slow server, rapid switches and Browse's panel.
  if (!only || only === 'sidebar') {
    const problems = [];
    await js("localStorage.removeItem('kairos:app-mode'); true");
    await slowServerModes({ js, delay, demoState, problems });
    await rapidSwitches({ js, delay, demoState, problems });
    await browsePanelNeverJumps({ base, problems, demoState });
    await browseRapid({ base, problems, demoState });
    await restore();
    if (checking) done('shell-sidebar-after-switch (slow server, rapid switches, Browse panel)', problems);
    else console.log('sidebar problems (before-stage run, informational):\n - ' + problems.join('\n - '));
  }

  // 3. browse-logo-animates: header (full and rail), app menu row, All tabs tile, orbit, reduced motion, in both looks.
  if (only !== 'sidebar') {
    const problems = [], logos = {};
    for (const look of ['night', 'default']) {
      for (const [mode, reduce, collapsed] of [['browse', false, false], ['forge', false, false], ['browse', false, true], ['browse', true, false]]) {
        const key = `${mode}${collapsed ? '-rail' : ''}${reduce ? '-reduced' : ''}-${look}`;
        const result = await Promise.race([logoMotion({ base, output, fs, mode, reduce, look, collapsed, tag: `logo-${stage}` }),
          new Promise((_, no) => setTimeout(() => no(new Error(`browse-logo-animates: ${key} did not finish in 90 s`)), 90000))]);
        problems.push(...result.problems); logos[key] = result.summary;
      }
    }
    await restore();
    console.log('LOGOS ' + JSON.stringify(logos));
    if (checking) done('browse-logo-animates (header, rail, menu row, All tabs tile, orbit, reduced motion, both looks)', problems);
  }
};
module.exports.PROBE = PROBE; module.exports.TABS = TABS;
