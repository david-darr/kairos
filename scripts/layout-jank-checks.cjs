// Actions that change the page's width stay smooth (2026-12-16, David: "any popup or action that adjusts the size of the main
// tab causes immense lag and jittering of buttons such as 'Collapse sidebar' opening and closing the Chats list and Bots list,
// opening and closing tabs. they all cause lag and the topbar to lag."). Run by ui-smoke behind --layout-jank-only:
//   node scripts/run-electron-test.cjs ui-smoke --layout-jank-only [--jank-stage=before]
// --jank-stage=before prints the numbers and fails nothing (for a before and after table).
// In a window of its own, marked as the desktop app, four window tabs open, on a long chat and on a page that is not a chat:
//   collapse and expand the sidebar, open and close the Chats list, open and close the Bots list, open and close a window tab.
// For each action, from the click to 1 s later:
//   layouts and style passes (Chromium's own counters and their time, CDP Performance.getMetrics), frames and their length
//   (requestAnimationFrame), long tasks (PerformanceObserver 'longtask'), ResizeObserver deliveries, how far the top bar and
//   the outline around the page are from the page's own edge, and where the top bar's controls are, frame by frame.
// Then the same with more tabs than fit, in a wide and in a narrow window (FOLDED_PRESSES): the "+" stays where it is.
// What must hold:
//   - the top bar and the page's outline stay on the page's left edge all the way (they used to run up to 100 and 340 px ahead);
//   - the open tab keeps to its way in the bar and no control goes back and forth (each repaint used to start a new glide
//     of every tab behind the moving bar);
//   - working out styles takes under STYLE_MS in all and layout under LAYOUT_MS, at most one long task, none over LONG_TASK_MS,
//     and few slow frames (loose: these four depend on the machine; before the fix they were 600 to 920 ms of styles, three
//     or four long tasks and 16 to 24 slow frames for the Chats list and the Bots list).
// And the cause of most of it, checked by itself ("a small change stays small"): once a list has docked and the reply
// pill exists, adding a node, hiding one, relabelling one or writing one inline style must not make the browser work out
// the whole page's styles again. A :has() on the root (or `[style]` inside any :has()) does that to every such change in
// the app, for good: 60 of them took 540 to 1,100 ms of style work instead of about 10.
const assert = require('node:assert/strict');
const path = require('node:path');
const { BrowserWindow } = require('electron');
require('./electron-out-of-sight.cjs');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const WINDOW_MS = 1000;      // watched after each action: longer than the longest spring (640 ms)
const EDGE_PX = 2;           // the bar and the outline from the page's edge
const TAB_PX = 5;            // the open tab off its way in the bar (a spring overshoots by about 1 %)
const BACK_PX = 5;           // a control stepping against its own direction by more than this, more than once, is a jitter
const STYLE_MS = 300;        // all style work in one action
const LAYOUT_MS = 150;       // all layout work in one action
const LONG_TASK_MS = 120;    // one long task
const SLOW_FRAMES = 8;       // frames over 25 ms in one action
const SMALL_CHANGE_MS = 120; // style work for 60 small changes, one a frame
// Counts ResizeObserver deliveries from the first script on: the app's observers are made at start-up.
const EARLY = `(() => {
  const Real = window.ResizeObserver; window.__ro = { calls: 0 };
  window.ResizeObserver = class extends Real { constructor(fn) { super((...a) => { window.__ro.calls++; return fn(...a); }); } };
})()`;

const PROBE = `(() => {
  if (window.__jank) return true;
  const longs = [];
  try { new PerformanceObserver(list => { for (const e of list.getEntries()) longs.push({ at: e.startTime, ms: e.duration }); }).observe({ entryTypes: ['longtask'] }); } catch {}
  const pos = sel => { const n = document.querySelector(sel); if (!n || !n.getClientRects().length) return null; return n.getBoundingClientRect().left; };
  // The top bar's controls a person watches while the page moves.
  const WATCH = ['#chat-history-toggle', '.wt-tab.is-active', '.wt-add', '.rd-chat-header .chat-phone-tools', '#sidebar-toggle'];
  // The page's left edge and what must move with it: the top bar, and the outline drawn around the page (its left edge, the first line after the bottom corner).
  const edges = () => {
    const d = document.querySelector('.wt-wash:not([hidden]) .wt-frame-line')?.getAttribute('d') || '';
    return { page: pos('#content'), bar: pos('#wt-bar:not([hidden])') ?? pos('#chat-main > .rd-chat-header'), outline: d ? parseFloat((d.match(/L\\s*([-\\d.]+)/) || [])[1]) : null, tab: pos('.wt-tab.is-active') };
  };
  // Read once the frame is laid out and every observer made before this one has run (the tab strip starts its slides in
  // one), so what is read is what is drawn: a read in requestAnimationFrame sees a tab's new place a frame before its slide.
  let sample = null, tick = 0;
  const mark = document.createElement('i'); mark.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;visibility:hidden;pointer-events:none;transition:none!important';   // under reduced motion everything has a transition of .01ms: read a frame late
  document.body.append(mark);
  new ResizeObserver(() => { if (sample) sample(); }).observe(mark);
  window.__jank = {
    async run(action, ms) {
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const frames = [], tracks = WATCH.map(() => []), edge = [];
      const ro0 = window.__ro ? window.__ro.calls : 0;
      let stop = false, last = performance.now();
      const t0 = last;
      sample = () => { WATCH.forEach((sel, i) => tracks[i].push(pos(sel))); edge.push(edges()); };
      const loop = () => {
        const now = performance.now(); frames.push(now - last); last = now;
        tick = tick % 50 + 1; mark.style.width = tick + 'px';
        if (!stop) requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
      action();
      await new Promise(r => setTimeout(r, ms));
      stop = true;
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      sample = null;
      // The bar and the outline against the page's edge: how far from where they sit at rest (the last frame), at worst.
      // The open tab against the bar: how far outside the way from its first place in the bar to its last (tabs squeeze
      // as the bar narrows, so its place in the bar may change, but one way and never past either end).
      const rest = edge[edge.length - 1] || {}, first = edge[0] || {}, apart = { bar: 0, outline: 0, tab: 0 };
      for (const e of edge) {
        for (const k of ['bar', 'outline']) if (e.page !== null && e[k] !== null && rest[k] != null) apart[k] = Math.max(apart[k], Math.abs((e[k] - e.page) - (rest[k] - rest.page)));
        if (e.tab !== null && e.bar !== null && first.tab != null && rest.tab != null) {
          const a = first.tab - first.bar, b = rest.tab - rest.bar, at = e.tab - e.bar;
          apart.tab = Math.max(apart.tab, Math.min(a, b) - at, at - Math.max(a, b));
        }
      }
      // An outline that is not there, or that this cannot read, is not one that keeps to the edge.
      const unread = edge.filter(e => !Number.isFinite(e.outline)).length;
      // Frames on which the outline was not on the page's edge.
      const late = edge.filter(e => e.page !== null && e.outline !== null && rest.outline != null && Math.abs((e.outline - e.page) - (rest.outline - rest.page)) > 2).length;
      // The last frame on which the page's edge was not yet in its place.
      let moved = 0; edge.forEach((e, i) => { if (e.page !== null && rest.page != null && Math.abs(e.page - rest.page) > .5) moved = i + 1; });
      const sorted = [...frames].sort((a, b) => a - b);
      // A control's way to its place: how far it ever stepped against the direction it ends up moving in.
      const back = {};
      WATCH.forEach((sel, i) => {
        const xs = tracks[i].filter(v => v !== null);
        if (xs.length < 3) return;
        const dir = Math.sign(xs[xs.length - 1] - xs[0]);
        let worst = 0, turns = 0, lastStep = 0;
        for (let k = 1; k < xs.length; k++) {
          const step = xs[k] - xs[k - 1];
          if (Math.abs(step) < .05) continue;
          if (dir === 0 || Math.sign(step) !== dir) worst = Math.max(worst, Math.abs(step));
          if (lastStep && Math.sign(step) !== Math.sign(lastStep)) turns++;
          lastStep = step;
        }
        back[sel] = { from: Math.round(xs[0]), to: Math.round(xs[xs.length - 1]), back: Math.round(worst * 10) / 10, turns };
      });
      return {
        frames: frames.length, p95: sorted[Math.floor(sorted.length * .95)] || 0, max: sorted[sorted.length - 1] || 0,
        jank: frames.filter(f => f > 25).length,
        longs: longs.filter(l => l.at >= t0 - 1).map(l => Math.round(l.ms)), ro: (window.__ro ? window.__ro.calls : 0) - ro0 - frames.length, back, moved, late, unread, apart: { bar: Math.round(apart.bar * 10) / 10, outline: Math.round(apart.outline * 10) / 10, tab: Math.round(apart.tab * 10) / 10 },
      };
    },
  };
  return true;
})()`;

// One small change a frame, 60 times, on a hidden probe in the page.
const SMALL = [
  ['nothing', ''],
  ['an inline style written', "probe.style.width = (i + 1) + 'px'"],
  ['a node hidden or shown', 'probe.hidden = i % 2 === 0'],
  ['a node added or removed', "if (i % 2) probe.firstChild?.remove(); else probe.append(document.createElement('b'))"],
  ['a label changed', "probe.setAttribute('aria-label', 'label ' + i)"],
  ['a row selected', "probe.setAttribute('aria-selected', String(i % 2 === 0))"],
];
// [name, the page's own way to do it]. Each is started, never awaited: the watch starts with it.
const T = "import('/static/js/tabSwitcher.js')";
const ACTIONS = [
  ['sidebar collapse', "document.getElementById('sidebar-toggle').click()"],
  ['sidebar expand', "document.getElementById('sidebar-toggle').click()"],
  ['Chats list open', "window.__m.history.openChatHistory({ switchTab: window.__m.app.switchTab, opener: null })"],
  ['Chats list close', "window.__m.history.closeChatHistory(false)"],
  ['Bots list open', "window.__m.bots.openBotsPopout({ opener: null })"],
  ['Bots list close', "window.__m.bots.closeBotsPopout(false)"],
  ['window tab open', "window.__m.tabs.openTab('/cookbook', { background: true })"],
  ['window tab close', "window.__m.tabs.closeTab(window.__m.tabs.tabs().find(t => t.route === '/cookbook').id)"],
];
// A press in the bar closes an open list and does its own thing at once (2026-12-25): the tabs were held at the width they had in the
// middle of the list's slide, jumped when they were let go, and the "+" went back by up to 156 px. [name, the press, afterwards]; only
// the "+" and the bar are looked at: the page itself changes too, so the limits on time are not for these.
const OPEN_LIST = ACTIONS.find(([name]) => name === 'Chats list open')[1];
const PRESSES = [
  ['Chats list close and a new tab', "window.__m.history.closeChatHistory(false); setTimeout(() => document.querySelector('.wt-add').click(), 70)",
    "const t = window.__m.tabs, made = t.activeTab().id; await t.switchToTab(t.tabs().find(x => x.route.startsWith('/chats/')).id); await t.closeTab(made); return true;"],
];
// With more tabs than fit ("N more" on the strip) the "+" stands at the end of the row, and there it stays, on every frame: a list that
// goes makes room for hidden tabs, one that docks hides some. They used to come or go only once the bar stood still: the "+" ran after
// too few tabs and jumped back (up to 255 px), or was thrown out to the right by tabs already cut off (up to 210 px). In a wide window
// and in a narrow one. [name, before it, the press, afterwards]
const CLOSE_LIST = "window.__m.history.closeChatHistory(false)", LAST_TAB = "window.__m.tabs.tabs().filter(t => !t.route.startsWith('/chats/')).at(-1)";
const FOLDS = [[1600, 8], [1150, 5]];
const FOLDED = ['/calendar', '/notes', '/email', '/library', '/tasks', '/tool-store', '/automations'];
const FOLDED_PRESSES = [
  ['Chats list open', '', OPEN_LIST, CLOSE_LIST],
  ['Chats list close', OPEN_LIST, CLOSE_LIST, ''],
  ['Chats list close and a new tab', OPEN_LIST, PRESSES[0][1], PRESSES[0][2]],
  ['Chats list close and a tab closed', OPEN_LIST, `${CLOSE_LIST}; setTimeout(() => window.__m.tabs.closeTab(${LAST_TAB}.id), 70)`, ''],
  ['sidebar collapse', '', ACTIONS[0][1], ''],
  ['sidebar expand', '', ACTIONS[1][1], ''],
];

module.exports = async ({ base, output, fs }) => {
  const stage = (process.argv.find(a => a.startsWith('--jank-stage=')) || '').split('=')[1] || 'after';
  const checking = stage !== 'before';
  const errors = [];
  const win = new BrowserWindow({ width: 1600, height: 900, show: false, useContentSize: true,
    webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, partition: 'layout-jank' } });
  win.webContents.on('console-message', details => { if (details.level === 'error') errors.push(details.message); });
  const run = async code => {
    const out = await win.webContents.executeJavaScript(`(async () => { try { return await (async () => { ${code} })(); } catch (e) { return { __pageError: String((e && e.stack) || e) }; } })()`);
    if (out && out.__pageError) throw new Error(out.__pageError + ' in: ' + code.slice(0, 300));
    return out;
  };
  const until = async (condition, timeout = 15000) => {
    for (const end = Date.now() + timeout; Date.now() < end; await sleep(50)) if (await run(`return !!(${condition});`)) return;
    throw new Error('Timed out waiting for ' + condition);
  };
  const dbg = win.webContents.debugger;
  const metrics = async () => Object.fromEntries((await dbg.sendCommand('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
  const rows = [], problems = [];
  try {
    win.webContents.setFrameRate(60);
    await win.loadURL('about:blank');
    dbg.attach('1.3');
    await dbg.sendCommand('Performance.enable');
    await dbg.sendCommand('Page.enable');
    await dbg.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: EARLY });
    await win.loadURL(base + '/');
    await until("document.querySelector('#sidebar') && !document.documentElement.classList.contains('tab-transition')");
    await run("Object.keys(localStorage).filter(k => k.startsWith('kairos:tabs:')).forEach(k => localStorage.removeItem(k)); localStorage.setItem('kairos:app-mode', 'kairos'); localStorage.setItem('kairos:chat-rail', 'closed'); localStorage.removeItem('jarvis:sidebar-collapsed'); return true;");
    await win.loadURL(base + '/chats/abcdef123456');
    await until("document.querySelector('#chat-messages[data-session-id=\"abcdef123456\"]')");
    // The test window has no preload: it is marked as the desktop app, as window-tabs-checks.cjs does (Windows).
    await run("document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); return true;");
    await run(`await import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'night', solidChrome: false })); await import('/static/js/layout.js').then(m => m.setTabStyle('t1'));
      window.__m = { app: await import('/static/js/app.js'), tabs: await ${T}, history: await import('/static/js/chatHistoryPopout.js'), bots: await import('/static/js/botsPopout.js') };
      for (const r of ['/calendar', '/notes', '/email']) await window.__m.tabs.openTab(r, { background: true });
      return true;`);
    await until("document.querySelectorAll('.wt-tab').length >= 4");
    await run(PROBE);

    for (const page of ['chat', 'calendar']) {
      if (page === 'calendar') {
        await run("await window.__m.tabs.switchToTab(window.__m.tabs.tabs().find(t => t.route === '/calendar').id); return true;");
        await until("document.documentElement.dataset.view === 'calendar' && !document.documentElement.classList.contains('tab-fade') && !document.documentElement.classList.contains('tab-transition')");
      } else {
        // A long chat: the fixture's messages, repeated, so laying the chat out costs what a real one does.
        await run(`const list = document.getElementById('chat-messages'); const own = [...list.children];
          for (let i = 0; i < 40; i++) for (const n of own) { const c = n.cloneNode(true); c.removeAttribute('id'); c.querySelectorAll('[id]').forEach(x => x.removeAttribute('id')); list.append(c); }
          return list.children.length;`);
      }
      await sleep(1200);
      for (const [name, code] of ACTIONS) {
        const before = await metrics();
        const out = await run(`return window.__jank.run(() => { ${code}; }, ${WINDOW_MS});`);
        const after = await metrics();
        await sleep(500);
        const row = { page, name, layouts: after.LayoutCount - before.LayoutCount, layoutMs: Math.round((after.LayoutDuration - before.LayoutDuration) * 1000),
          styles: after.RecalcStyleCount - before.RecalcStyleCount, styleMs: Math.round((after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000),
          scriptMs: Math.round((after.ScriptDuration - before.ScriptDuration) * 1000), ...out };
        rows.push(row);
        const at = `${name} (${page})`;
        if (row.apart.bar > EDGE_PX) problems.push(`${at}: the top bar was ${row.apart.bar} px from the page's edge on the way (at most ${EDGE_PX})`);
        if (row.unread) problems.push(`${at}: the page's outline could not be read on ${row.unread} frames`);
        if (row.apart.outline > EDGE_PX) problems.push(`${at}: the page's outline was ${row.apart.outline} px from the page's edge on the way (at most ${EDGE_PX})`);
        if (row.apart.tab > TAB_PX) problems.push(`${at}: the open tab was ${row.apart.tab} px off its way in the bar (at most ${TAB_PX})`);
        for (const [sel, b] of Object.entries(row.back)) {
          if (b.back > BACK_PX && b.turns > 1) problems.push(`${at}: ${sel} went back and forth on its way from ${b.from} to ${b.to} px (${b.back} px against its direction, ${b.turns} turns)`);
        }
        if (row.styleMs > STYLE_MS) problems.push(`${at}: ${row.styleMs} ms of style work (at most ${STYLE_MS})`);
        if (row.layoutMs > LAYOUT_MS) problems.push(`${at}: ${row.layoutMs} ms of layout (at most ${LAYOUT_MS})`);
        if (row.longs.length > 1 || row.longs.some(ms => ms > LONG_TASK_MS)) problems.push(`${at}: long tasks of ${row.longs.join(', ')} ms (at most one, none over ${LONG_TASK_MS})`);
        if (row.jank > SLOW_FRAMES) problems.push(`${at}: ${row.jank} frames over 25 ms (at most ${SLOW_FRAMES})`);
      }
      for (const [name, code, afterwards] of page === 'chat' ? PRESSES : []) {
        await run(`${OPEN_LIST}; return true;`);
        await sleep(1200);
        const out = await run(`return window.__jank.run(() => { ${code}; }, ${WINDOW_MS});`), add = out.back['.wt-add'];
        rows.push({ page, name, layouts: 0, layoutMs: 0, styles: 0, styleMs: 0, scriptMs: 0, ...out });
        if (out.apart.bar > EDGE_PX) problems.push(`${name} (${page}): the top bar was ${out.apart.bar} px from the page's edge on the way (at most ${EDGE_PX})`);
        if (add.back > BACK_PX) problems.push(`${name} (${page}): .wt-add stepped ${add.back} px against its way from ${add.from} to ${add.to} px in one frame (at most ${BACK_PX})`);
        await run(afterwards);
        await sleep(1200);
      }
    }
    // Under reduced motion nothing slides: the page, the bar, the outline and the tabs are in their new place together.
    await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await sleep(300);
    try {
      for (const [name, code] of ACTIONS.slice(0, 4)) {
        const out = await run(`return window.__jank.run(() => { ${code}; }, 500);`);
        await sleep(300);
        rows.push({ page: 'calendar, reduced motion', name, layouts: 0, layoutMs: 0, styles: 0, styleMs: 0, scriptMs: 0, ...out });
        if (out.apart.bar > EDGE_PX || out.apart.tab > TAB_PX) problems.push(`${name} (reduced motion): the bar or the open tab was apart from the page (${JSON.stringify(out.apart)})`);
        if (out.unread) problems.push(`${name} (reduced motion): the page's outline could not be read on ${out.unread} frames`);
        // The outline is drawn from where things are once laid out: with the page's own frame, or the next two.
        if (out.late > 2) problems.push(`${name} (reduced motion): the page's outline was away from the page for ${out.late} frames (at most 2)`);
        if (out.moved > 3) problems.push(`${name} (reduced motion): the page's edge was still moving after ${out.moved} frames`);
      }
    } finally { await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [] }); }
    await sleep(300);
    // A small change stays small. The Chats list and the Bots list have docked and gone by now; the reply pill's host is
    // what floatingProgress.js makes the first time a reply runs in another chat.
    await run("if (!document.getElementById('chat-progress-host')) { const h = document.createElement('div'); h.id = 'chat-progress-host'; document.body.append(h); } return true;");
    // In the long chat's messages (where a reply streams in) and in the shell beside the page.
    await run("await window.__m.tabs.switchToTab(window.__m.tabs.tabs().find(t => t.route.startsWith('/chats/')).id); return true;");
    await until("document.querySelector('#chat-messages') && !document.documentElement.classList.contains('tab-fade') && !document.documentElement.classList.contains('tab-transition')");
    await sleep(800);
    const small = {};
    for (const [where, host] of [['in the chat', "document.getElementById('chat-messages')"], ['in the shell', "document.getElementById('app')"]]) {
      for (const [name, code] of SMALL) {
        const before = await metrics();
        await run(`const probe = document.createElement('i'); probe.style.cssText = 'position:fixed;visibility:hidden'; ${host}.append(probe);
          for (let i = 0; i < 60; i++) { ${code}; await new Promise(r => requestAnimationFrame(r)); } probe.remove(); return true;`);
        const after = await metrics();
        const ms = small[`${name}, ${where}`] = Math.round((after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000);
        if (ms > SMALL_CHANGE_MS) problems.push(`a small change: 60 times "${name}" ${where} took ${ms} ms of style work (at most ${SMALL_CHANGE_MS}): something makes every such change work out the whole page's styles (a :has() on the root?)`);
      }
    }
    console.log('SMALL CHANGES (ms of style work for 60) ' + JSON.stringify(small));
    // Where everything ends up, for the before and after to be compared: the same places, to the pixel.
    const places = await run(`const q = s => { const n = document.querySelector(s); if (!n) return null; const r = n.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
      return { sidebar: q('#sidebar'), content: q('#content'), bar: q('#wt-bar'), active: q('.wt-tab.is-active'), add: q('.wt-add') };`);
    for (const [width, count] of FOLDS) {
      win.setContentSize(width, 900);
      const page = `${count} tabs at ${width} px`;
      for (const [name, before, code, afterwards] of FOLDED_PRESSES) {
        await run(`const m = window.__m.tabs; while (m.tabs().length > ${count}) await m.closeTab(${LAST_TAB}.id);
          for (const r of ${JSON.stringify(FOLDED)}) if (m.tabs().length < ${count} && !m.tabs().some(t => t.route === r)) await m.openTab(r, { background: true }); return true;`);
        if (before) { await sleep(800); await run(`${before}; return true;`); }
        await sleep(1200);
        const out = await run(`return window.__jank.run(() => { ${code}; }, ${WINDOW_MS});`), add = out.back['.wt-add'];
        rows.push({ page, name, layouts: 0, layoutMs: 0, styles: 0, styleMs: 0, scriptMs: 0, ...out });
        if (!await run("return !document.querySelector('.wt-more').hidden;") && /open|new/.test(name)) problems.push(`${name} (${page}): every tab fits, so this shows nothing`);
        if (add.back > BACK_PX) problems.push(`${name} (${page}): .wt-add stepped ${add.back} px against its way from ${add.from} to ${add.to} px in one frame (at most ${BACK_PX})`);
        if (afterwards) await run(/return/.test(afterwards) ? afterwards : `${afterwards}; return true;`);
      }
    }
    const line = x => [x.page, x.name, `${x.layouts} / ${x.layoutMs} ms`, `${x.styles} / ${x.styleMs} ms`, `${x.scriptMs} ms`, x.frames, `${x.p95.toFixed(1)} / ${x.max.toFixed(1)}`, x.jank,
      x.longs.join(',') || '-', x.ro, `${x.apart.bar} / ${x.apart.outline} / ${x.apart.tab}`, Object.entries(x.back).filter(([, b]) => b.turns).map(([s, b]) => `${s} ${b.back}px x${b.turns}`).join('; ') || '-'].join(' | ');
    console.log(['page | action | layouts | style passes | script | frames | frame p95 / max ms | frames > 25 ms | long tasks ms | RO deliveries | bar / outline / open tab off its way in the bar px | controls turning back',
      ...rows.map(line)].join('\n'));
    console.log('PLACES ' + JSON.stringify(places));
    fs.writeFileSync(path.join(output, `layout-jank-${stage}.json`), JSON.stringify({ rows, places, small }, null, 1));
    if (errors.length) problems.push(`console errors: ${JSON.stringify(errors)}`);
    if (!checking) { console.log('layout jank problems (before-stage run, informational):\n - ' + problems.join('\n - ')); return; }
    if (problems.length) throw new assert.AssertionError({ message: `layout-jank: ${problems.length} problems\n - ${problems.join('\n - ')}` });
    console.log(`PASS: layout-jank (${rows.length} actions: sidebar, Chats list, Bots list and window tabs, on a chat and on a page; ${SMALL.length - 1} kinds of small change).`);
  } finally { try { dbg.detach(); } catch {} win.destroy(); }
};
