// The window's open tabs, drawn (2026-12-10): ui-smoke.cjs --window-tabs-only. The T1 strip in the desktop app's top bar
// (windowTabStrip.js), the T3 count and shelf, the Ctrl+Tab switcher (tabSwitcher.js), the Go to box (goToBox.js) and the
// Settings > Layout choice between T1 and T3. WINDOW_TABS_SHOTS=<folder> also saves the review pictures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ js, win, waitFor, delay, navigate, base, demoState = {} }) => {
  const folder = process.env.WINDOW_TABS_SHOTS || '';
  if (folder) fs.mkdirSync(folder, { recursive: true });
  const shot = async name => {
    if (!folder) return;
    await delay(450);
    const image = await win.webContents.capturePage();
    fs.writeFileSync(path.join(folder, name + '.png'), image.toPNG());
  };
  const T = "import('/static/js/tabSwitcher.js')";
  const S = "import('/static/js/windowTabStrip.js')";
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)}, solidChrome: false }))`);
  const style = value => js(`import('/static/js/layout.js').then(m => { m.setTabStyle(${JSON.stringify(value)}); return true; })`);
  const routes = () => js(`${T}.then(m => m.tabs().map(t => t.route))`);
  const active = () => js(`${T}.then(m => m.activeTab()?.route || '')`);
  const settled = () => waitFor("!document.documentElement.classList.contains('tab-transition') && !document.documentElement.classList.contains('tab-fade')");
  const state = () => js(`${S}.then(m => m.stripState())`);
  const key = async (keyCode, modifiers = [], type = 'keyDown') => { win.webContents.sendInputEvent({ type, keyCode, modifiers }); await delay(60); };
  const center = selector => js(`(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r ? [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)] : null; })()`);
  const mouse = async (type, x, y, button = 'left', clickCount = 1) => { win.webContents.sendInputEvent({ type, x, y, button, clickCount }); await delay(40); };
  // Every shown tab, hovered and with the pointer on its x: the x is whole, on top and inside its tab (and inside the hover
  // pill or the open tab's outline), never cut by the strip's edge or covered by a neighbour, "N more" or "+".
  const xStaysInside = async label => {
    const ids = await js("[...document.querySelectorAll('.wt-tab:not(.is-ghost)')].filter(n => n.getClientRects().length && !n.hidden).map(n => n.dataset.tabId)");
    assert.ok(ids.length > 1, `${label}: tabs to hover`);
    for (const id of ids) {
      for (const on of ['tab', 'x']) {
        const sel = `.wt-tab[data-tab-id="${id}"]` + (on === 'x' ? ' .wt-x' : '');
        const at = await center(sel); if (on === 'tab') at[0] -= 20;
        await mouse('mouseMove', ...at); await delay(120);
        const m = await js(`(() => {
          const tab = document.querySelector('.wt-tab[data-tab-id="${id}"]'), x = tab.querySelector('.wt-x'), strip = tab.closest('.wt-tabs');
          // The tab's row starts below the room at its top (its padding-top, round 4): the x is centred in that row.
          const box = tab.getBoundingClientRect(), room = parseFloat(getComputedStyle(tab).paddingTop) || 0;
          const t = { left: box.left, right: box.right, top: box.top + room, bottom: box.bottom }, r = x.getBoundingClientRect(), s = strip.getBoundingClientRect();
          const corners = [[r.left + 3, r.top + 3], [r.right - 3, r.top + 3], [r.left + 3, r.bottom - 3], [r.right - 3, r.bottom - 3]];  // inside its rounded corners
          const covered = corners.filter(([cx, cy]) => !document.elementFromPoint(cx, cy)?.closest('.wt-x')?.isSameNode(x)).length;
          const over = corners.map(([cx, cy]) => { const n = document.elementFromPoint(cx, cy); return n ? (n.className?.baseVal ?? n.className) + '#' + n.id : 'none'; });
          return { name: tab.querySelector('.wt-name').textContent, shown: +getComputedStyle(x).opacity === 1 && r.width >= 16,
            inTab: r.left >= t.left + 4 && r.right <= t.right - 4 && r.top >= t.top + 4 && r.bottom <= t.bottom - 4,
            inStrip: r.left >= s.left && r.right <= s.right, covered, over,
            centred: Math.abs((r.top - t.top) - (t.bottom - r.bottom)) <= 1,
            // On a hovered tab, the pill drawn behind it (::before) keeps the same room (3 px or more, within 1 px) above,
            // below and to the right of the x, so the x sits in it rather than against its edge.
            inPill: (() => { const p = getComputedStyle(tab, '::before'); if (tab.classList.contains('is-active') || p.content === 'none') return true;
              const gaps = [r.top - (box.top + parseFloat(p.top)), (t.bottom - parseFloat(p.bottom)) - r.bottom, (t.right - parseFloat(p.right)) - r.right];
              return Math.min(...gaps) >= 3 && Math.max(...gaps) - Math.min(...gaps) <= 1; })() };
        })()`);
        assert.deepEqual({ shown: m.shown, inTab: m.inTab, inStrip: m.inStrip, covered: m.covered, centred: m.centred, inPill: m.inPill }, { shown: true, inTab: true, inStrip: true, covered: 0, centred: true, inPill: true },
          `${label}: the x of "${m.name}" stays whole inside its tab (pointer on the ${on}; at its corners: ${m.over.join(', ')})`);
        if (process.env.WINDOW_TABS_XSHOTS) await shot(`x-${label}-${ids.indexOf(id)}-${on}`);
      }
    }
    await mouse('mouseMove', 800, 400); await waitFor("!document.querySelector('.wt-card')", 3000);
  };
  const click = async (selector, button = 'left') => {
    const at = await center(selector);
    assert.ok(at, `${selector} is on screen`);
    await mouse('mouseMove', ...at); await mouse('mouseDown', at[0], at[1], button); await mouse('mouseUp', at[0], at[1], button);
    await delay(150);
  };

  // A clean slate: Kairos, Night, the sidebar open, 1600 x 900, seven tabs open (the mock's set, from our fixtures).
  win.webContents.setZoomFactor(1); win.setContentSize(1600, 900);
  await win.loadURL(base + '/');
  await waitFor("!!document.querySelector('#sidebar') && !document.documentElement.classList.contains('tab-transition')", 15000);
  await js("Object.keys(localStorage).filter(k => k.startsWith('kairos:tabs:')).forEach(k => localStorage.removeItem(k)); localStorage.setItem('kairos:app-mode', 'kairos'); true");
  await win.loadURL(base + '/chats/abcdef123456');
  await waitFor("!!document.querySelector('#chat-messages[data-session-id=\"abcdef123456\"]')", 15000);
  // The test window has no preload: it is marked as the desktop app, as top-bar-checks.cjs does (Windows, no chat rail).
  await js("document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); localStorage.setItem('kairos:chat-rail', 'closed'); true");
  await look('night'); await style('t1');
  for (const address of ['/chats', '/calendar', '/library/makes', '/automations', '/notes', '/email']) {
    await js(`${T}.then(m => m.openTab(${JSON.stringify(address)}, { background: true })).then(() => true)`);
  }
  await js(`${T}.then(m => m.switchToTab(m.tabs()[0].id)).then(() => true)`);
  await settled(); await delay(500);
  assert.equal((await routes()).length, 7, 'seven tabs open');

  // -- T1: one tab per open page, the open one first-class -------------------------------------------------------------
  let s = await state();
  if (!s.wanted) throw new Error('strip not wanted: ' + JSON.stringify(await js(`(async () => { const t = await ${T}; const h = document.documentElement; return { cls: h.className, view: h.dataset.view, mode: h.dataset.appMode, w: innerWidth, enabled: t.tabsEnabled(), active: t.activeTab(), loc: location.href }; })()`)));
  assert.equal(s.style, 't1');
  assert.equal(s.shown.length, 7, 'all seven fit at 1600');
  assert.equal(await js("!!document.querySelector('#chat-main > .rd-chat-header > .rd-bar-lead > .wt-strip')"), true, 'on a chat the strip is in the chat bar');
  assert.equal(await js("getComputedStyle(document.querySelector('.rd-bar-lead > .rd-chat-title')).display"), 'none', 'T1 hides the chat name (the tab shows it)');
  const geometry = await js(`(() => { const tabs = [...document.querySelectorAll('.wt-tab')].map(n => n.getBoundingClientRect()); const a = document.querySelector('.wt-tab.is-active');
    const r = a.getBoundingClientRect(); return { top: Math.min(...tabs.map(t => t.top)), bottom: Math.max(...tabs.map(t => t.bottom)), activeW: r.width, label: a.getAttribute('aria-label'),
      selected: a.getAttribute('aria-selected'), role: a.parentElement.getAttribute('role'), barH: ((d => { d.style.cssText = 'position:fixed;visibility:hidden;height:var(--top-bar-h)'; document.body.append(d); const v = d.getBoundingClientRect().height; d.remove(); return v; })(document.createElement('i'))),
      noDrag: getComputedStyle(a).webkitAppRegion, gap: document.querySelector('#chat-main > .rd-chat-header .chat-pane-toolbar')?.getBoundingClientRect().left - document.querySelector('.wt-add').getBoundingClientRect().right }; })()`);
  assert.equal(geometry.role, 'tablist'); assert.equal(geometry.selected, 'true');
  assert.ok(geometry.activeW >= 176, 'the open tab keeps at least 176 px');
  assert.ok(Math.abs(geometry.bottom - geometry.barH) <= 1, `tabs sit on the bar's bottom edge (${geometry.bottom} of ${geometry.barH})`);
  // The sizes (round 5: rounds 3 and 4's taller bar and tabs undone, David: "yes undo those"): the bar is 40 px, the tabs
  // 34 px on its bottom edge (6 px down), every title on the bar's line (23 px down). They come from the shared tab tokens
  // (window-tabs.css :root --wt-tab-*), which the Library's tabs read too.
  assert.equal(geometry.barH, 40, 'the bar is 40 px');
  const tokens = await js(`(() => { const cs = getComputedStyle(document.documentElement);
    return Object.fromEntries(['h', 'pad-x', 'radius', 'title-size', 'title-weight', 'title-weight-active', 'icon', 'close', 'gap', 'sep', 'hover-bg', 'active-bg', 'active-line'].map(k => [k, cs.getPropertyValue('--wt-tab-' + k).trim()])); })()`);
  assert.ok(Object.values(tokens).every(Boolean), 'every shared tab token is defined on :root ' + JSON.stringify(tokens));
  assert.deepEqual([tokens.h, tokens['title-size'], tokens['title-weight'], tokens['title-weight-active']], ['34px', '13px', '400', '500'], 'the tab tokens ' + JSON.stringify(tokens));
  const inside = await js(`(() => { const html = document.documentElement;
    const tabs = [...document.querySelectorAll('.wt-tab')].map(t => { const r = t.getBoundingClientRect(), n = t.querySelector('.wt-name').getBoundingClientRect(), cs = getComputedStyle(t.querySelector('.wt-name'));
      return { top: Math.round(r.top), h: Math.round(r.height), w: Math.round(r.width), room: Math.round(n.top - r.top), middle: Math.round(n.top + n.height / 2), size: cs.fontSize, line: cs.lineHeight, name: t.querySelector('.wt-name').textContent, open: t.classList.contains('is-active') }; });
    const mid = n => { const r = n?.getBoundingClientRect(); return r && r.width ? Math.round(r.top + r.height / 2) : null; };
    return { tabs, add: mid(document.querySelector('.wt-add')), history: mid(document.querySelector('#chat-history-toggle')) }; })()`);
  for (const t of inside.tabs) {
    assert.deepEqual([t.top, t.h], [6, 34], `${t.name}: the tab is 34 px tall from 6 px down`);
    assert.ok(Math.abs(t.middle - 23) <= 1, `${t.name}: the title sits on the bar's line (${t.middle})`);
    assert.deepEqual([t.size, t.line], ['13px', '18px'], `${t.name}: the title is 13 px on an 18 px line, as every tab's`);
  }
  // Every tab is as wide while they all fit at 200 px; crowded, the others share one width and the open one keeps 176 px.
  const others = inside.tabs.filter(t => !t.open), open = inside.tabs.find(t => t.open);
  assert.ok(Math.max(...others.map(t => t.w)) - Math.min(...others.map(t => t.w)) <= 1 && (others[0].w === 200 ? open.w === 200 : open.w >= 176), 'tab widths: ' + JSON.stringify(inside.tabs.map(t => [t.name, t.w])));
  assert.ok(Math.abs(inside.add - 23) <= 1 && Math.abs(inside.history - 23) <= 1, '"+" and the history button sit on the titles\' line ' + JSON.stringify(inside));
  assert.equal(geometry.noDrag, 'no-drag', 'a tab is not a window handle');
  assert.ok(geometry.gap >= 48, `at least 48 px of the bar stays empty to drag the window (${geometry.gap})`);
  // The frame runs the whole window, behind the sidebar card: the page's container has its rounded corner (the full
  // --k-r-frame when the open tab is clear of it) and the open tab is a notch in its top edge.
  const washed = await js(`(() => { const w = document.querySelector('.wt-wash'); const r = w.getBoundingClientRect();
    const a = document.querySelector('.wt-tab.is-active').getBoundingClientRect(); const notch = (w.dataset.notch || '').split(',').map(Number);
    const d = w.querySelector('.wt-frame-line').getAttribute('d') || '';
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: innerWidth, height: innerHeight, nL: notch[0], nR: notch[1], aL: a.left, aR: a.right,
      radius: +w.dataset.radius, frame: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--k-r-frame')), arcs: (d.match(/A/g) || []).length }; })()`);
  assert.deepEqual([washed.left, washed.top, washed.right, washed.bottom], [0, 0, washed.width, washed.height], 'the frame covers the window');
  assert.ok(Math.abs(washed.nL - Math.round(washed.aL)) <= 1 && Math.abs(washed.nR - Math.round(washed.aR)) <= 1, `the open tab is the notch (${JSON.stringify(washed)})`);
  assert.equal(washed.arcs, 6, 'one outline: the container\'s bottom and top corners, two tab corners and two feet');
  assert.equal(washed.radius, washed.frame, 'the container corner is the full --k-r-frame');
  // The outline's maths, alone: corners and feet share one radius and the tab's sides land on whole pixels.
  const g = await js(`${S}.then(m => m.frameGeometry({ width: 1000, height: 600, bar: 40, left: 260, radius: 24, tabRadius: 10, tab: { left: 300, right: 500, top: 6 } }))`);
  assert.equal(g.line, 'M284.5,599.5 A24,24 0 0 1 260.5,575.5 L260.5,63.5 A24,24 0 0 1 284.5,39.5 L290.5,39.5 A10,10 0 0 0 300.5,29.5 L300.5,16.5 A10,10 0 0 1 310.5,6.5 L489.5,6.5 A10,10 0 0 1 499.5,16.5 L499.5,29.5 A10,10 0 0 0 509.5,39.5 L1002,39.5',
    'the frame outline: the container\'s bottom corner (David 2026-12-17), its top corner, foot, tab corners, foot');
  assert.ok(g.fill.includes(' M284.5,602 L284.5,599.5 A24,24 0 0 1 260.5,575.5 '), 'the tint fills the bottom corner down to the window\'s last row: ' + g.fill);
  const short = await js(`${S}.then(m => m.frameGeometry({ width: 1000, height: 70, bar: 40, left: 260, radius: 24, tabRadius: 10 }))`);
  assert.ok(short.line === 'M275.5,69.5 A15,15 0 0 1 260.5,54.5 L260.5,54.5 A15,15 0 0 1 275.5,39.5 L1002,39.5', 'in a very short window the two corners share the side: ' + short.line);
  assert.equal(g.radius, 24);
  const tight = await js(`${S}.then(m => m.frameGeometry({ width: 1000, height: 600, bar: 40, left: 260, radius: 24, tabRadius: 10, tab: { left: 280, right: 480, top: 6 } }))`);
  assert.equal(tight.radius, 10, 'a tab close to the corner takes room from the corner: the curves meet, never a step');
  // Pixels: inside the open tab the band reads as the page below it; beside it the band carries the wash.
  const pixels = async () => {
    const image = await win.webContents.capturePage();
    const scale = image.getSize().width / await js('innerWidth');
    const bitmap = image.toBitmap(); const width = image.getSize().width;
    return (x, y) => { const i = (Math.round(y * scale) * width + Math.round(x * scale)) * 4; return [bitmap[i + 2], bitmap[i + 1], bitmap[i]]; };
  };
  {
    await js("document.querySelector('#chat-messages').scrollTop = 0; true"); await delay(300);
    const px = await pixels();
    const a = await js("(() => { const r = document.querySelector('.wt-tab.is-active').getBoundingClientRect(); return [Math.round(r.right - 30), Math.round(r.top + 4)]; })()");
    const tabTone = px(a[0], a[1]), page = px(a[0], 60);
    const diff = Math.max(...tabTone.map((v, i) => Math.abs(v - page[i])));
    assert.ok(diff <= 8, `the open tab blends into the page (${tabTone} vs ${page})`);
    // The sidebar card sits over the band: at the card's middle the wash is not the top layer, and the band's line does
    // not cross the card (its pixel on the line matches the card just below it).
    const side = await js(`(() => { const sb = document.getElementById('sidebar'); const s = sb.getBoundingClientRect(); const w = document.querySelector('.wt-wash');
      const h = ((d => { d.style.cssText = 'position:fixed;visibility:hidden;height:var(--top-bar-h)'; document.body.append(d); const v = d.getBoundingClientRect().height; d.remove(); return v; })(document.createElement('i')));
      return { x: Math.round(s.left + 40), h, top: s.top, sameLayer: w.parentElement === sb.parentElement,
        under: (+getComputedStyle(w).zIndex) < (+getComputedStyle(sb).zIndex) }; })()`);
    assert.ok(side.sameLayer && side.under, `the sidebar card covers the bar's wash (${JSON.stringify(side)})`);
    if (side.top < side.h - 4) {
      const onLine = px(side.x + 40, side.h - 1), below = px(side.x + 40, side.h + 3);
      const lineDiff = Math.max(...onLine.map((v, i) => Math.abs(v - below[i])));
      assert.ok(lineDiff <= 6, `the bar's line does not cross the sidebar card (${onLine} vs ${below})`);
    }
  }
  console.log('PASS: window tabs: T1 strip in the chat bar, open tab blends, wash full width, drag room kept');
  await shot('T1-night');
  await xStaysInside('wide');

  // Hover card: name and address, drawn by the app (no native tooltip anywhere in the strip).
  const second = await js("[...document.querySelectorAll('.wt-tab')].find(n => n.querySelector('.wt-name').textContent.startsWith('Calen')).dataset.tabId");
  const hoverAt = await center(`.wt-tab[data-tab-id="${second}"]`);
  await mouse('mouseMove', ...hoverAt);
  await waitFor("!!document.querySelector('.wt-card')", 3000);
  assert.match(await js("document.querySelector('.wt-card .wt-addr').textContent"), /^\/calendar$/);
  await mouse('mouseMove', 800, 400);
  await waitFor("!document.querySelector('.wt-card')", 3000);
  assert.equal(await js("document.querySelectorAll('.wt-strip [title], .wt-strip select, .wt-strip details').length"), 0, 'no native tooltips or controls');

  // Click switches; middle-click and the x close.
  await click(`.wt-tab[data-tab-id="${second}"]`);
  await waitFor("location.pathname === '/calendar'", 8000); await settled(); await delay(300);
  assert.equal(await js("document.querySelector('#wt-bar:not([hidden]) .wt-strip') !== null"), true, 'on other pages the strip has its own bar');
  await shot('T1-night-calendar');
  const before = (await routes()).length;
  await click(`.wt-tab[data-tab-id="${await js("[...document.querySelectorAll('.wt-tab')].find(n => n.querySelector('.wt-name').textContent === 'Email').dataset.tabId")}"]`, 'middle');
  await waitFor(`${before - 1} === document.querySelectorAll('.wt-tab').length`, 3000);
  assert.equal((await routes()).includes('/email'), false, 'middle-click closed Email');
  const notes = await js("[...document.querySelectorAll('.wt-tab')].find(n => n.querySelector('.wt-name').textContent === 'Notes').dataset.tabId");
  await mouse('mouseMove', ...await center(`.wt-tab[data-tab-id="${notes}"]`)); await delay(100);
  await click(`.wt-tab[data-tab-id="${notes}"] .wt-x`);
  await waitFor(`!document.querySelector('.wt-tab[data-tab-id="${notes}"]')`, 3000);
  assert.equal((await routes()).includes('/notes'), false, 'the x closed Notes');
  assert.equal(await active(), '/calendar', 'closing other tabs leaves the open one');
  console.log('PASS: window tabs: hover card, click switches, middle-click and x close');

  // Drag to reorder: the fourth tab goes first.
  {
    const order = await routes();
    // By the tab itself: the one closed just before may still be on its way out in the row, and is a child of it too.
    const fourth = await js("document.querySelectorAll('.wt-tab')[3].dataset.tabId");
    const from = await center(`.wt-tab[data-tab-id="${fourth}"]`), to = await center('.wt-tab');
    await mouse('mouseMove', ...from); await mouse('mouseDown', ...from);
    for (let x = from[0]; x > to[0] - 40; x -= 30) await mouse('mouseMove', x, from[1]);
    assert.equal(await js("!!document.querySelector('.wt-lift') && !!document.querySelector('.wt-caret')"), true, 'the tab lifts and the caret shows');
    await shot('T1-night-drag');
    await mouse('mouseUp', to[0] - 40, from[1]);
    await delay(300);
    const after = await routes();
    assert.equal(after[0], order[3], 'dragged tab is first');
    assert.equal(after.length, order.length);
    console.log('PASS: window tabs: drag to reorder');
  }

  // Light, Calendar the open tab.
  await look('default'); await delay(500);
  await shot('T1-light');
  await look('night'); await delay(300);

  // -- Narrow: the tabs that no longer fit fold into "N more" -------------------------------------------------------
  for (const address of ['/notes', '/email', '/tool-store', '/cookbook']) await js(`${T}.then(m => m.openTab(${JSON.stringify(address)}, { background: true })).then(() => true)`);
  await js(`${T}.then(m => m.switchToTab(m.tabs().find(t => t.route.startsWith('/chats/')).id)).then(() => true)`);
  await settled();
  win.setContentSize(1200, 900); await delay(800);
  s = await state();
  assert.ok(s.hidden.length > 0, 'at 1200 some tabs fold away');
  assert.ok(s.shown.includes(await js(`${T}.then(m => m.activeTab().id)`)), 'the open tab is always shown');
  assert.equal(await js("document.querySelector('.wt-more').hidden"), false);
  await xStaysInside('narrow');
  await click('.wt-more');
  await waitFor("!!document.querySelector('.wt-pop .wt-row')", 3000);
  assert.equal(await js("document.querySelectorAll('.wt-pop .wt-row').length"), s.hidden.length, 'the list has every folded tab');
  assert.equal(await js("[...document.querySelectorAll('.wt-pop .wt-addr')].every(n => n.textContent.startsWith('/'))"), true, 'with its address');
  await shot('T1-narrow-night');
  await key('Escape');
  await waitFor("!document.querySelector('.wt-pop')", 3000);
  win.setContentSize(1600, 900); await delay(700);
  console.log('PASS: window tabs: narrow window folds tabs into "N more"');

  // -- The "+": beside the last tab (or "N more") the same way at every count, never on the open tab's notch, inside the
  //    bar and above the container's line. Home (the strip in the chat's bar) and Calendar (its own bar); 1, 2 and many
  //    tabs, and folded at a narrow window. (David, 2026-12-11: with one tab it sat on the open tab's corner.)
  {
    const savedRoutes = await routes(), savedActive = await active();
    const keepOnly = route => js(`${T}.then(async m => { await m.goToRoute(${JSON.stringify(route)}); const keep = m.activeTab().id;
      for (const t of m.tabs()) if (t.id !== keep) await m.closeTab(t.id); return m.tabs().length; })`);
    const plus = () => js(`(() => {
      const r = n => n && n.getClientRects().length ? n.getBoundingClientRect() : null;
      const tabs = [...document.querySelectorAll('.wt-tab:not(.is-ghost)')].map(r).filter(Boolean);
      const open = r(document.querySelector('.wt-tab.is-active')), add = r(document.querySelector('.wt-add')), more = r(document.querySelector('.wt-more:not([hidden])'));
      const h = ((d => { d.style.cssText = 'position:fixed;visibility:hidden;height:var(--top-bar-h)'; document.body.append(d); const v = d.getBoundingClientRect().height; d.remove(); return v; })(document.createElement('i')));
      const before = more || tabs.at(-1);
      return { count: tabs.length, folded: !!more, gap: Math.round(add.left - before.right), clearOfTab: add.left >= open.right + 4,
        inBar: add.top >= 2 && add.bottom <= h - 2, middle: Math.round(add.top + add.height / 2), tabMiddle: Math.round((r => r.top + r.height / 2)(document.querySelector('.wt-tab.is-active .wt-name').getBoundingClientRect())),
        at: { open: [Math.round(open.left), Math.round(open.right)], add: [Math.round(add.left), Math.round(add.right)], list: (l => [Math.round(l.left), Math.round(l.right)])(document.querySelector('.wt-tabs').getBoundingClientRect()),
          strip: (l => [Math.round(l.left), Math.round(l.right)])(document.querySelector('.wt-strip').getBoundingClientRect()), host: document.querySelector('.wt-strip').parentElement.className } };
    })()`);
    const gaps = [];
    for (const [where, route] of [['Home', '/'], ['Calendar', '/calendar']]) {
      assert.equal(await keepOnly(route), 1, `${where}: one tab left`);
      await settled(); await delay(500);
      for (const extra of [0, 1, 7]) {
        for (let i = 0; i < extra; i++) await js(`${T}.then(m => m.openTab(${JSON.stringify(['/notes', '/email', '/tasks', '/cookbook', '/tool-store', '/library', '/swarm'][i])}, { background: true })).then(() => true)`);
        await delay(500);
        const p = await plus();
        if (extra === 0) await shot(`plus-${where}-1-tab`);
        const label = `${where}, ${p.count} tab(s)`;
        assert.ok(p.clearOfTab, `${label}: "+" is clear of the open tab's outline ` + JSON.stringify(p.at));
        assert.ok(p.inBar, `${label}: "+" sits inside the bar, above the container's line`);
        assert.ok(Math.abs(p.middle - p.tabMiddle) <= 2, `${label}: "+" is level with the tabs (${p.middle} vs ${p.tabMiddle})`);
        gaps.push([label, p.gap]);
        await keepOnly(route); await delay(300);
      }
      // Folded: a narrow window with many tabs puts "N more" between the tabs and the "+".
      for (const r of ['/notes', '/email', '/tasks', '/cookbook', '/tool-store', '/library', '/swarm', '/forge']) await js(`${T}.then(m => m.openTab(${JSON.stringify(r)}, { background: true })).then(() => true)`);
      win.setContentSize(1100, 900); await delay(800);
      const folded = await plus();
      assert.ok(folded.folded && folded.clearOfTab && folded.inBar, `${where}, folded: "+" after "N more", inside the bar ` + JSON.stringify(folded));
      gaps.push([`${where}, folded`, folded.gap]);
      win.setContentSize(1600, 900); await delay(700);
      await keepOnly(route); await delay(300);
    }
    const sizes = gaps.map(([, gap]) => gap);
    assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1 && Math.min(...sizes) >= 4, '"+" keeps the same gap after the last tab at every count: ' + JSON.stringify(gaps));
    // Back to the tabs the next sections expect: the same set, the same one open.
    for (const r of savedRoutes) if (!(await routes()).includes(r)) await js(`${T}.then(m => m.openTab(${JSON.stringify(r)}, { background: true })).then(() => true)`);
    await js(`${T}.then(m => m.goToRoute(${JSON.stringify(savedActive)})).then(() => true)`); await settled(); await delay(400);
    for (const id of await js(`${T}.then(m => m.tabs().filter(t => !${JSON.stringify(savedRoutes)}.includes(t.route)).map(t => t.id))`)) await js(`${T}.then(m => m.closeTab(${JSON.stringify(id)})).then(() => true)`);
    console.log('PASS: window tabs: "+" beside the last tab at every count, clear of the open tab');
  }

  // -- Switching: the notch glides from the old tab to the new one and the page cross-fades (David, 2026-12-11), short,
  //    and a quick run of switches leaves nothing queued. Reduced motion: the notch moves at once.
  {
    const savedRoutes = await routes(), savedActive = await active();
    for (const r of ['/chats/s2', '/calendar']) await js(`${T}.then(m => m.openTab(${JSON.stringify(r)}, { background: true })).then(() => true)`);
    await js(`${T}.then(m => m.goToRoute(${JSON.stringify(savedActive)})).then(() => true)`); await settled(); await delay(600);
    // The drawn notch's left side: the end of the line's second command group's foot arc (frameGeometry's 6th command).
    const NOTCH_X = `(() => { const c = (getComputedStyle(document.querySelector('.wt-frame-line')).d || '').match(/[MLA][^MLA]*/g) || [];
      const a = c[5]; return a ? Math.round(+a.trim().split(/[ ,]+/).filter(Boolean).at(-2)) : null; })`;
    // Samples every frame for `ms` after starting a switch: where the notch is, and whether the page is fading.
    const sampleSwitch = (route, ms = 520) => js(`new Promise(done => {
      const left = ${NOTCH_X}, out = [], t0 = performance.now(), from = left();
      import('/static/js/tabSwitcher.js').then(m => m.switchToTab(m.tabs().find(t => t.route === ${JSON.stringify(route)}).id));
      const step = () => { const t = performance.now() - t0; out.push({ t: Math.round(t), x: left(), fade: document.documentElement.classList.contains('tab-fade'),
          host: document.querySelector('.wt-strip')?.parentElement?.className || '', sliding: [...document.querySelectorAll('.wt-tab')].filter(n => n.getAnimations().length).length });
        if (t < ${ms}) requestAnimationFrame(step); else done({ from, out, to: Math.round(document.querySelector('.wt-tab.is-active').getBoundingClientRect().left) }); };
      requestAnimationFrame(step); })`);
    for (const [label, route] of [['a chat to Calendar', '/calendar'], ['Calendar to another chat', '/chats/s2'], ['a chat to another chat', savedActive]]) {
      if (folder && label === 'a chat to Calendar') {
        // Stills for review: the switch at about 0, 60, 120, 180 and 300 ms.
        js(`${T}.then(m => m.switchToTab(m.tabs().find(t => t.route === ${JSON.stringify(route)}).id)).then(() => true)`);
        const t0 = Date.now();
        for (const at of [0, 60, 120, 180, 300]) {
          while (Date.now() - t0 < at) await delay(4);
          const image = await win.webContents.capturePage();
          fs.writeFileSync(path.join(folder, `switch-${String(at).padStart(3, '0')}ms.png`), image.toPNG());
        }
        await settled(); await delay(500);
        await js(`${T}.then(m => m.goToRoute(${JSON.stringify(savedActive)})).then(() => true)`); await settled(); await delay(600);
      }
      const s = await sampleSwitch(route);
      const lo = Math.min(s.from, s.to), hi = Math.max(s.from, s.to);
      const between = s.out.filter(o => o.x !== null && o.x > lo + 3 && o.x < hi - 3);
      const lastOff = s.out.reduce((t, o) => (o.x !== null && Math.abs(o.x - s.to) > 1 ? o.t : t), 0);
      assert.ok(hi - lo < 8 || between.length >= 1, `${label}: the notch glides (frames between ${s.from} and ${s.to}: ${between.length}) ` + JSON.stringify(s.out.slice(0, 30)));
      // Round 4 (no view transition, app.js tabFade): between a chat and another page the strip moves house, so the notch
      // sets off once the new page has drawn, in one sweep; within the same place it sets off on the first frames.
      const moves = label !== 'a chat to another chat';
      const firstOff = s.out.find(o => o.x !== null && Math.abs(o.x - s.from) > 1)?.t ?? 0;
      assert.ok(lastOff <= (moves ? 460 : 360), `${label}: the notch lands on the new tab in time (still moving at ${lastOff} ms) ` + JSON.stringify(s));
      // David 2026-12-17 ("isnt switching smooth ... especially ones where there isnt the chat history button to tab
      // where there is that button"): a switch that moves the strip sets off at once too, and lands sooner.
      assert.ok(firstOff <= 90, `${label}: the notch sets off at once (${firstOff} ms)`);
      if (moves) {
        assert.ok(lastOff <= 360, `${label}: the notch lands within 360 ms (${lastOff} ms)`);
        // Moving house, the tabs slide over (they used to snap 14 px in one frame): a frame after the move has them sliding.
        const first = s.out.find(o => o.host)?.host, moved = s.out.findIndex(o => o.host && o.host !== first);
        assert.ok(moved > 0, `${label}: the strip moved bars during the switch ` + JSON.stringify(s.out.map(o => o.host)));
        assert.ok(s.out.slice(moved, moved + 3).some(o => o.sliding > 0), `${label}: the tabs slide when the strip moves bars ` + JSON.stringify(s.out.slice(moved - 1, moved + 4)));
      }
      const xs = s.out.map(o => o.x).filter(x => x !== null), dir = Math.sign(s.to - s.from);
      assert.ok(xs.every((x, i) => i === 0 || (x - xs[i - 1]) * dir >= -2), `${label}: the notch moves one way only, no swing back ` + JSON.stringify(xs));
      assert.ok(s.out.some(o => o.fade), `${label}: the page cross-fades`);
      const fadeEnd = s.out.filter(o => o.fade).at(-1)?.t ?? 0;
      console.log(`GLIDE ${label}: sets off ${firstOff} ms, lands ${lastOff} ms, fade ends ${fadeEnd} ms`);
      assert.ok(fadeEnd <= 420, `${label}: the cross-fade is short (${fadeEnd} ms)`);
      await settled(); await delay(300);
    }
    // A quick run: eight switches as fast as they come, then everything settles on the last one at once.
    const last = await js(`${T}.then(async m => { const ids = m.tabs().slice(0, 4).map(t => t.id); const run = [];
      for (let i = 0; i < 8; i++) run.push(m.switchToTab(ids[i % ids.length])); await Promise.allSettled(run); return ids[7 % ids.length]; })`);
    await delay(450);
    const after = await js(`(() => { const w = document.querySelector('.wt-wash'), a = document.querySelector('.wt-tab.is-active').getBoundingClientRect();
      return { fading: document.documentElement.classList.contains('tab-fade'), gliding: w.classList.contains('is-gliding'), drawn: (${NOTCH_X})(), tab: Math.round(a.left) }; })()`);
    assert.equal(await js(`${T}.then(m => m.activeTab().id)`), last, 'a quick run ends on the last tab asked for');
    assert.deepEqual([after.fading, after.gliding], [false, false], 'nothing is still fading or gliding 450 ms after a quick run');
    assert.ok(Math.abs(after.drawn - after.tab) <= 1, 'the drawn notch is on the open tab ' + JSON.stringify(after));
    // A sidebar page change that cuts a window-tab switch short (2026-12-12): the cut-short fade cannot end itself, so the
    // sidebar's change clears its observer and its wt-fade-* classes. Nothing may stay behind to hide the new page.
    {
      const leftover = () => js(`[...document.documentElement.classList].filter(c => c.startsWith('wt-fade-') && c !== 'wt-fade-part')`);
      await js(`${T}.then(m => { const other = m.tabs().find(t => t.id !== m.activeTab().id); m.switchToTab(other.id);
        setTimeout(() => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'email' } })), 90); return true; })`);
      await delay(1200); await settled(); await delay(300);
      assert.deepEqual(await leftover(), [], 'a window-tab fade cut short by a sidebar change leaves no wt-fade class on the root');
      await js(`${T}.then(m => m.goToRoute(${JSON.stringify(savedActive)})).then(() => true)`); await settled(); await delay(600);
    }
    // Reduced motion: no glide; the notch is never drawn between the two tabs.
    if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await js(`${T}.then(m => m.goToRoute(${JSON.stringify(savedActive)})).then(() => true)`); await settled(); await delay(400);
    const still = await sampleSwitch('/calendar', 300);
    assert.equal(still.out.filter(o => o.x !== null && Math.abs(o.x - still.from) > 8 && Math.abs(o.x - still.to) > 8).length, 0, 'reduced motion: the notch does not travel ' + JSON.stringify(still));
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
    await settled(); await delay(300);
    await js(`${T}.then(m => m.goToRoute(${JSON.stringify(savedActive)})).then(() => true)`); await settled(); await delay(400);
    for (const id of await js(`${T}.then(m => m.tabs().filter(t => !${JSON.stringify(savedRoutes)}.includes(t.route)).map(t => t.id))`)) await js(`${T}.then(m => m.closeTab(${JSON.stringify(id)})).then(() => true)`);
    await delay(300);
    console.log('PASS: window tabs: switching glides the notch and cross-fades the page, quick runs settle at once, reduced motion holds still');
  }

  // -- Frame timing (David, 2026-12-11: "the switching to different tab or adding new tab transition isnt smooth at all"):
  //    every frame's delta and every long task while a real click switches tabs or "+" opens one. WINDOW_TABS_FRAMES=<file>
  //    writes the numbers.
  {
    const savedRoutes = await routes(), savedActive = await active();
    for (const r of ['/calendar', '/notes', '/email']) await js(`${T}.then(m => m.openTab(${JSON.stringify(r)}, { background: true })).then(() => true)`);
    await js(`${T}.then(m => m.goToRoute(${JSON.stringify(savedActive)})).then(() => true)`); await settled(); await delay(800);
    const startRecording = () => js(`(() => { const rec = window.__frames = { deltas: [], long: [], t0: performance.now() };
      let last = performance.now();
      const step = now => { rec.deltas.push(Math.round((now - last) * 10) / 10); last = now; if (now - rec.t0 < 900) requestAnimationFrame(step); else rec.done = true; };
      requestAnimationFrame(step);
      try { rec.obs = new PerformanceObserver(list => { for (const e of list.getEntries()) rec.long.push(Math.round(e.duration)); }); rec.obs.observe({ type: 'longtask' }); } catch {}
      return true; })()`);
    const stopRecording = async () => { await waitFor('window.__frames?.done', 4000);
      return js(`(() => { const r = window.__frames; r.obs?.disconnect(); const d = r.deltas.slice(1); const sorted = [...d].sort((a, b) => a - b);
        return { frames: d.length, max: Math.max(...d), over20: d.filter(x => x > 20).length, over34: d.filter(x => x > 34).length,
          p95: sorted[Math.floor(sorted.length * .95)], long: r.long, deltas: d }; })()`); };
    const tabNode = name => `[...document.querySelectorAll('.wt-tab')].find(n => n.querySelector('.wt-name')?.textContent === ${JSON.stringify(name)})`;
    const clickAt = async (expr, button = 'left') => { const at = await js(`(() => { const r = (${expr}).getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`);
      await mouse('mouseMove', ...at); await delay(250); await startRecording(); await mouse('mouseDown', at[0], at[1], button); await mouse('mouseUp', at[0], at[1], button); };
    // WINDOW_TABS_PROFILE=1 prints where the main thread spent its time in each action (a CPU profile, self time).
    const profiled = async (label, act) => {
      if (process.env.WINDOW_TABS_TRACE) {
        // WINDOW_TABS_TRACE=<folder>: a Chrome trace of each action, for chrome://tracing or Perfetto.
        const { contentTracing } = require('electron');
        await contentTracing.startRecording({ included_categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'toplevel', 'blink', 'v8.execute', 'cc', 'viz'] });
        await act(); await delay(900);
        fs.mkdirSync(process.env.WINDOW_TABS_TRACE, { recursive: true });
        await contentTracing.stopRecording(path.join(process.env.WINDOW_TABS_TRACE, label.replace(/[^a-z0-9]+/gi, '-') + '.json'));
        return;
      }
      if (!process.env.WINDOW_TABS_PROFILE) { await act(); return; }
      if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3');
      const dbg = win.webContents.debugger;
      await dbg.sendCommand('Profiler.enable'); await dbg.sendCommand('Profiler.setSamplingInterval', { interval: 200 }); await dbg.sendCommand('Profiler.start');
      await act();
      await delay(900);
      const { profile } = await dbg.sendCommand('Profiler.stop');
      const byId = new Map(profile.nodes.map(n => [n.id, n])), parent = new Map(), self = new Map();
      profile.nodes.forEach(n => (n.children || []).forEach(c => parent.set(c, n.id)));
      const name = n => (n.callFrame.functionName || '(anon)') + ' ' + (n.callFrame.url || '').split('/').pop() + ':' + n.callFrame.lineNumber;
      profile.samples.forEach((id, i) => { const n = byId.get(id); let key = name(n);
        if (!n.callFrame.url) { const chain = []; let p = parent.get(n.id); while (p && chain.length < 3) { const pn = byId.get(p); if (pn.callFrame.url) chain.push(name(pn)); p = parent.get(p); } if (chain.length) key += ' <- ' + chain.join(' <- '); }
        self.set(key, (self.get(key) || 0) + (profile.timeDeltas[i] || 0)); });
      console.log('PROFILE ' + label + ' :: ' + [...self].filter(([k]) => !/^\((idle|program)\)/.test(k)).sort((x, y) => y[1] - x[1]).slice(0, 16).map(([k, v]) => k + '=' + (v / 1000).toFixed(1)).join(' | '));
    };
    const results = {};
    const chatTabId = await js(`${T}.then(m => m.tabs().find(t => t.route === ${JSON.stringify(savedActive)}).id)`);
    for (const [label, expr] of [['switch to Calendar', tabNode('Calendar')], ['switch to Notes', tabNode('Notes')], ['switch to Email', tabNode('Email')],
      ['switch back to the chat', `document.querySelector('.wt-tab[data-tab-id="${chatTabId}"]')`],
      ['new tab with +', "document.querySelector('.wt-add')"]]) {
      await profiled(label, () => clickAt(expr));
      if (label === 'new tab with +' && !process.env.WINDOW_TABS_PROFILE && !process.env.WINDOW_TABS_TRACE) {
        // The new tab grows in from its left edge while it fades in (the tabs after it, and the "+", slide along when
        // they move; with the strip full they stay put and the last tab folds into "N more"). It starts when the strip is
        // drawn in the new page's header, 70 to 110 ms after the click: wait for that, then look at it.
        await waitFor("(document.querySelector('.wt-tab.is-active')?.getAnimations() || []).some(a => a.playState === 'running')", 400).catch(() => {});
        const grow = await js(`(() => { const t = document.querySelector('.wt-tab.is-active'), a = t?.getAnimations() || [];
          const k = a.map(x => x.effect?.getKeyframes?.() || []).flat();
          return { running: a.filter(x => x.playState === 'running').length, scales: k.some(f => /scaleX/.test(f.transform || '')), fades: k.some(f => f.opacity !== undefined),
          }; })()`);
        assert.ok(grow.running && grow.scales && grow.fades, 'a new tab grows in and fades in ' + JSON.stringify(grow));
      }
      results[label] = await stopRecording();
      await settled(); await delay(700);
      if (label === 'new tab with +') { const id = await js(`${T}.then(m => m.activeTab().id)`); await js(`${T}.then(m => m.closeTab(${JSON.stringify(id)})).then(() => true)`); await settled(); await delay(500); }
    }
    // A chat opened in a new tab (round 5, David: adding a tab "isnt smooth"): middle-click on its sidebar row, and
    // "Open in new tab" from its right-click menu. Each opens the chat in a new tab and switches to it.
    {
      const sid = '0f1e2d3c4b5a', row = `#sidebar .rd-chat-row[data-session-id="${sid}"]`, route = `/chats/${sid}`;
      demoState.extraSessions = [{ id: sid, title: 'Frame test chat', updated_at: Math.floor(Date.now() / 1000) - 30 }];
      await js("document.dispatchEvent(new Event('kairos:chat-trash')), true");
      await waitFor(`!!document.querySelector(${JSON.stringify(row)})`, 5000);
      const closeIt = async () => { for (const tid of await js(`${T}.then(m => m.tabs().filter(t => t.route === ${JSON.stringify(route)}).map(t => t.id))`)) await js(`${T}.then(m => m.closeTab(${JSON.stringify(tid)})).then(() => true)`);
        await js(`${T}.then(m => m.goToRoute(${JSON.stringify(savedActive)})).then(() => true)`); await settled(); await delay(600); };
      await closeIt();
      await profiled('chat in a new tab, middle-click', () => clickAt(`document.querySelector(${JSON.stringify(row)})`, 'middle'));
      results['chat in a new tab, middle-click'] = await stopRecording();
      assert.equal(await active(), route, 'middle-click opened the chat in a tab');
      await settled(); await delay(500); await closeIt();
      const at = await center(row);
      await mouse('mouseMove', ...at); await mouse('mouseDown', at[0], at[1], 'right'); await mouse('mouseUp', at[0], at[1], 'right');
      await waitFor("[...document.querySelectorAll('.rd-conversation-menu .rd-menu-row')].some(b => b.lastElementChild?.textContent === 'Open in new tab')", 3000);
      await delay(300);
      await profiled('chat in a new tab, from its menu', () => clickAt("[...document.querySelectorAll('.rd-conversation-menu .rd-menu-row')].find(b => b.lastElementChild?.textContent === 'Open in new tab')"));
      results['chat in a new tab, from its menu'] = await stopRecording();
      assert.equal(await active(), route, '"Open in new tab" opened the chat in a tab');
      await settled(); await delay(500); await closeIt();
      demoState.extraSessions = [];
      await js("document.dispatchEvent(new Event('kairos:chat-trash')), true"); await delay(300);
    }
    const summary = Object.fromEntries(Object.entries(results).map(([k, v]) => [k, { frames: v.frames, max: v.max, p95: v.p95, over20: v.over20, over34: v.over34, long: v.long }]));
    console.log('FRAMES ' + JSON.stringify(summary));
    if (process.env.WINDOW_TABS_FRAMES) fs.writeFileSync(process.env.WINDOW_TABS_FRAMES, JSON.stringify(results, null, 1));
    if (process.env.WINDOW_TABS_FRAMES_STRICT !== '0') {
      for (const [label, v] of Object.entries(results)) {
        // A frame is 16.7 ms at 60 Hz. Before round 4 a switch held one frame for up to 83 ms (the view transition's
        // picture of the page); round 4 left one 33 ms frame on opening a tab. Round 5: no frame over 20 ms, ever.
        assert.ok(v.max <= 20, `${label}: smooth (longest frame ${v.max} ms, ${v.over20} frames over 20 ms, long tasks ${JSON.stringify(v.long)})`);
      }
    }
    await js(`${T}.then(m => m.goToRoute(${JSON.stringify(savedActive)})).then(() => true)`); await settled(); await delay(400);
    for (const id of await js(`${T}.then(m => m.tabs().filter(t => !${JSON.stringify(savedRoutes)}.includes(t.route)).map(t => t.id))`)) await js(`${T}.then(m => m.closeTab(${JSON.stringify(id)})).then(() => true)`);
    await delay(300);
    console.log('PASS: window tabs: switching and a new tab keep every frame short');
  }

  // -- Home never flashes the old sleeping Kip above "What should we work on?" (David, 2026-12-11): it showed until the
  //    At a glance board drew. Switch to Home from other tabs again and again, with the fade and with reduced motion,
  //    watching every frame. (A board that draws empty still shows Kip resting; the demo's board has cards.)
  {
    const savedRoutes = await routes(), savedActive = await active();
    for (const r of ['/', '/calendar', '/notes']) await js(`${T}.then(m => m.openTab(${JSON.stringify(r)}, { background: true })).then(() => true)`);
    const kipFrames = from => js(`new Promise(done => {
      const seen = [], t0 = performance.now();
      import('/static/js/tabSwitcher.js').then(m => m.switchToTab(m.tabs().find(t => t.route === '/').id));
      const step = () => {
        const kip = [...document.querySelectorAll('.rd-chat-idle kairos-mascot, .rd-chat-idle .rd-empty-mascot')].find(n => {
          const r = n.getBoundingClientRect(); if (!r.width || !r.height) return false;
          for (let e = n; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) return false; }
          return true; });
        if (kip) seen.push(Math.round(performance.now() - t0));
        if (performance.now() - t0 < 900) requestAnimationFrame(step); else done(seen);
      };
      requestAnimationFrame(step); })`);
    // As a real server: the board's reads (the usage meters above all) answer late, so Home draws before its board does.
    demoState.slow = Object.fromEntries(['/api/models/quotas', '/api/calendar/events', '/api/home/overview', '/api/home/tab-cards', '/api/vault/graph'].map(p => [p, 600]));
    for (const reduce of [false, true]) {
      if (reduce) await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      for (const from of ['/calendar', '/notes', savedActive, '/calendar']) {
        await js(`${T}.then(m => m.goToRoute(${JSON.stringify(from)})).then(() => true)`); await settled(); await delay(250);
        const seen = await kipFrames(from);
        assert.deepEqual(seen, [], `Home from ${from}${reduce ? ' (reduced motion)' : ''}: no Kip above the Home title (frames at ms: ${seen.slice(0, 8)})`);
        await settled();
      }
      if (reduce) await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
    }
    delete demoState.slow;
    assert.ok(await js("!!document.querySelector('.rd-chat-idle h2') && document.querySelector('.rd-chat-idle h2').getClientRects().length > 0"), 'Home shows its title');
    await js(`${T}.then(m => m.goToRoute(${JSON.stringify(savedActive)})).then(() => true)`); await settled(); await delay(300);
    for (const id of await js(`${T}.then(m => m.tabs().filter(t => !${JSON.stringify(savedRoutes)}.includes(t.route)).map(t => t.id))`)) await js(`${T}.then(m => m.closeTab(${JSON.stringify(id)})).then(() => true)`);
    await delay(300);
    console.log('PASS: window tabs: Home never flashes the sleeping Kip, with the fade and with reduced motion');
  }

  // -- A chat in its own tab (David, 2026-12-11): "Open in new tab" in a chat's right-click menu opens it in a tab and
  //    switches to it, or switches to the tab it is already in. Middle-click does the same; Ctrl+click opens it behind.
  //    In T3 it joins the shelf.
  {
    const savedRoutes = await routes(), savedActive = await active();
    const id = '0a1b2c3d4e5f', route = `/chats/${id}`, row = `#sidebar .rd-chat-row[data-session-id="${id}"]`;
    demoState.extraSessions = [{ id, title: 'Tab test chat', updated_at: Math.floor(Date.now() / 1000) - 60 }];
    await js("document.dispatchEvent(new Event('kairos:chat-trash')), true");
    await waitFor(`!!document.querySelector(${JSON.stringify(row)})`, 5000);
    const count = async () => (await routes()).length;
    const closeIt = async () => { for (const tid of await js(`${T}.then(m => m.tabs().filter(t => t.route === ${JSON.stringify(route)}).map(t => t.id))`)) await js(`${T}.then(m => m.closeTab(${JSON.stringify(tid)})).then(() => true)`);
      await js(`${T}.then(m => m.goToRoute(${JSON.stringify(savedActive)})).then(() => true)`); await settled(); await delay(300); };
    const fromMenu = async picture => {
      await click(row, 'right');
      await waitFor("[...document.querySelectorAll('.rd-conversation-menu .rd-menu-row')].some(b => b.lastElementChild?.textContent === 'Open in new tab')", 3000);
      if (picture && folder) await shot('open-in-new-tab-menu');
      await js("[...document.querySelectorAll('.rd-conversation-menu .rd-menu-row')].find(b => b.lastElementChild?.textContent === 'Open in new tab').click(), true");
      await delay(200); await settled(); await delay(300);
    };
    await closeIt();
    const before = await count();
    await fromMenu(true);
    assert.equal(await active(), route, '"Open in new tab": the chat opens in a tab, and that tab is the open one');
    assert.equal(await count(), before + 1, '"Open in new tab": one new tab');
    await js(`${T}.then(m => m.goToRoute(${JSON.stringify(savedActive)})).then(() => true)`); await settled(); await delay(300);
    await fromMenu(false);
    assert.equal(await active(), route, 'again: switches to the chat\'s tab');
    assert.equal(await count(), before + 1, 'again: the tab is reused, not doubled');
    // Middle-click opens and switches; Ctrl+click opens behind.
    await closeIt();
    await click(row, 'middle'); await settled(); await delay(300);
    assert.deepEqual([await active(), await count()], [route, before + 1], 'middle-click opens the chat in a tab and switches to it');
    await closeIt();
    const at = await center(row);
    win.webContents.sendInputEvent({ type: 'mouseMove', x: at[0], y: at[1] });
    win.webContents.sendInputEvent({ type: 'mouseDown', x: at[0], y: at[1], button: 'left', clickCount: 1, modifiers: ['control'] });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: at[0], y: at[1], button: 'left', clickCount: 1, modifiers: ['control'] });
    await delay(400);
    assert.ok((await routes()).includes(route), 'Ctrl+click opens the chat in a tab');
    assert.equal(await active(), savedActive, 'Ctrl+click leaves the open tab where it is');
    // T3: the chat joins the shelf.
    await closeIt();
    await style('t3'); await delay(400);
    await fromMenu(false);
    assert.equal(await active(), route, 'T3: the chat opens in a tab');
    await click('.wt-count'); await waitFor("!!document.querySelector('.wt-shelf')", 3000);
    assert.ok(await js(`[...document.querySelectorAll('.wt-shelf .wt-addr')].some(n => n.textContent === ${JSON.stringify(route)})`), 'T3: the chat is on the shelf');
    await key('Escape'); await waitFor("!document.querySelector('.wt-pop')", 3000);
    await style('t1'); await delay(300);
    await closeIt();
    delete demoState.extraSessions;
    await js("document.dispatchEvent(new Event('kairos:chat-trash')), true"); await delay(400);
    for (const tid of await js(`${T}.then(m => m.tabs().filter(t => !${JSON.stringify(savedRoutes)}.includes(t.route)).map(t => t.id))`)) await js(`${T}.then(m => m.closeTab(${JSON.stringify(tid)})).then(() => true)`);
    console.log('PASS: window tabs: a chat opens in a new tab from its menu, middle-click and Ctrl+click, reused when open, on the T3 shelf');
  }

  // -- Every kind of page: nothing of the page's own sits in the band under the tabs, the tabs fit, and what scrolls under
  //    the bar blurs. A bot's page and Kip's read from the Bots backends (demoState.botsLive), as the Bots checks do.
  // Make a bot pressed in a window like the app's (no title bar, Windows' own buttons over the page): Windows itself says what is under
  // the pointer (WM_NCHITTEST: 1 the page, 2 a drag handle) and brings the click. The window stands off the screen and takes no focus.
  const clickInAppWindow = async () => {
    const { BrowserWindow } = require('electron'), { execFile } = require('node:child_process');
    require('./electron-out-of-sight.cjs');
    const app = new BrowserWindow({ x: -4000, y: 0, width: 1440, height: 900, show: false, focusable: false, skipTaskbar: true, titleBarStyle: 'hidden', titleBarOverlay: { height: 40 },
      webPreferences: { contextIsolation: true, nodeIntegration: false, partition: 'window-tabs-app', backgroundThrottling: false } });
    const run = code => app.webContents.executeJavaScript(code);
    const until = async code => { for (const end = Date.now() + 15000; Date.now() < end; await delay(50)) if (await run(`!!(${code})`)) return; throw new Error('Timed out in the app window: ' + code); };
    try {
      app.showInactive(); await app.loadURL(base + '/'); await until("document.querySelector('.nc-cards')");
      await run("document.documentElement.classList.add('electron-shell'); import('/static/js/layout.js').then(m => { m.setTabStyle('t1'); return import('/static/js/app.js'); }).then(m => m.switchTab('botsHome')).then(() => true)");
      await until("document.querySelector('#wt-bar > .bl-tools.is-in-bar .is-gold') && document.querySelector('.bb-page .bb-head')"); await delay(900);
      const at = await run("(() => { const b = document.querySelector('#wt-bar > .bl-tools .is-gold').getBoundingClientRect(), add = document.querySelector('.wt-add').getBoundingClientRect(); return { button: [b.left + b.width / 2, b.top + b.height / 2], edge: [b.left + 3, b.top + 3], drag: [(add.right + b.left) / 2, 20] }; })()");
      // Windows' own measure of the window (its pixels, whatever the screen's scale), then the three points, then the press.
      const ask = script => new Promise((resolve, reject) => execFile('powershell', ['-NoProfile', '-Command', `Add-Type -Namespace K -Name H -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l); [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr c); [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, int[] r); [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, int[] p);'; [K.H]::SetProcessDpiAwarenessContext([IntPtr]-4) | Out-Null; $h = [IntPtr]${app.getNativeWindowHandle().readBigUInt64LE()}; ` + script],
        { encoding: 'utf8' }, (error, out) => (error ? reject(error) : resolve(out.trim().split(/\s+/).map(Number)))));
      const [left, top, width, height] = await ask('$r = New-Object int[] 4; $p = New-Object int[] 2; [K.H]::GetClientRect($h, $r) | Out-Null; [K.H]::ClientToScreen($h, $p) | Out-Null; $p[0]; $p[1]; $r[2]; $r[3]');
      const size = await run('[innerWidth, innerHeight]'), scale = width / size[0];
      const pack = (x, y) => (Math.round(y) & 0xffff) * 65536 + (Math.round(x) & 0xffff);
      const under = await ask([at.button, at.edge, at.drag].map(([x, y]) => `[K.H]::SendMessage($h, 0x84, [IntPtr]0, [IntPtr]${pack(left + x * scale, top + y * scale)}).ToInt64()`).join('; '));
      assert.deepEqual(under, [1, 1, 2], 'Windows: Make a bot is the page to its edge, the room before it moves the window ' + JSON.stringify({ at, left, top, width, height, size }));
      const inside = pack(at.button[0] * scale, at.button[1] * scale);
      demoState.botsLive = true;   // the New bot page reads the Bots backends, as the bot's page and Kip's do below
      await ask([[0x200, 0], [0x201, 1], [0x202, 0]].map(([message, held]) => `[K.H]::PostMessage($h, ${message}, [IntPtr]${held}, [IntPtr]${inside}) | Out-Null`).join('; ') + '; 0');
      await until("document.documentElement.dataset.view === 'botsMake'"); await delay(800);
      console.log('PASS: window tabs: Make a bot in the top bar takes a click from Windows and opens New bot; the room before it drags the window');
    } finally { app.destroy(); delete demoState.botsLive; }
  };
  const pages = [['calendar', {}], ['notes', {}], ['library', {}], ['library', { section: 'makes' }], ['library', { section: 'vault' }], ['tasks', {}],
    ['botsHome', {}], ['botsShell', { agentId: 'a1' }], ['kip', {}], ['botsAutomations', {}], ['botsTeamMap', {}], ['swarm', {}], ['forgeHome', {}],
    ['cookbook', {}], ['tool-store', {}], ['email', {}]];
  for (const [tab, options] of pages) {
    const name = tab + (options.section ? '-' + options.section : '') + (options.agentId ? '-bot' : '');
    await mouse('mouseMove', 900, 500);
    if (['botsShell', 'kip'].includes(tab)) demoState.botsLive = true; else delete demoState.botsLive;
    await js(`import('/static/js/routes.js').then(r => ${T}.then(m => m.goToRoute(r.formatRoute(${JSON.stringify(tab)}, ${JSON.stringify(options)})))).then(() => true)`);
    await settled(); await delay(1100);
    const fit = await js(`(() => { const t = [...document.querySelectorAll('.wt-tab')].map(n => n.getBoundingClientRect()); const add = document.querySelector('.wt-add').getBoundingClientRect();
      return { overlap: t.some(r => r.right > add.left + 1), narrow: t.filter(r => r.width < 95).length }; })()`);
    assert.deepEqual(fit, { overlap: false, narrow: 0 }, `${name}: the tabs fit before "+" and none is under 96 px`);
    const clash = await js(`(() => {
      const html = document.documentElement; const h = ((d => { d.style.cssText = 'position:fixed;visibility:hidden;height:var(--top-bar-h)'; document.body.append(d); const v = d.getBoundingClientRect().height; d.remove(); return v; })(document.createElement('i')));
      const left = parseFloat(getComputedStyle(html).getPropertyValue('--top-bar-left')) || 0; const strip = document.querySelector('.wt-strip');
      if (!strip) return 'no strip';
      const hits = [...document.querySelectorAll('button, a[href], input, [role=button], [role=tab], [role=alert], h1, h2, h3')]
        .filter(n => !strip.contains(n) && !n.closest('#sidebar, .wt-pop, .wt-card, #window-drag, #wt-bar > .bl-tools.is-in-bar'))   // a Bots page's buttons in the bar: held to their board just below
        .filter(n => { const r = n.getBoundingClientRect(); if (!r.width || !r.height) return false; const st = getComputedStyle(n); if (st.visibility === 'hidden' || +st.opacity === 0) return false;
          return r.top < h - 2 && r.bottom > 2 && r.right > left; })
        .map(n => (typeof n.className === 'string' ? n.className : n.tagName) + ' ' + (n.textContent || '').trim().slice(0, 30));
      return hits.join(' | ');
    })()`);
    assert.equal(clash, '', `${name}: nothing of the page's own sits in the band under the tabs`);
    // A Bots page's top-right buttons are the bar's own (Designs/Bots/spec.md, "The desktop app's top bar and window tabs": the tabs, "+",
    // "at least 48 px of drag room, this page's top-right buttons, a hairline, the window buttons (148 px on Windows)"; "What moves
    // into the bar: Bots home: gold Make a bot"; its boards, Dark-clear and the rest of set 1, draw it 30 px tall there).
    const tools = await js(`(() => { const host = document.querySelector('#wt-bar > .bl-tools'); if (!host) return null; const add = document.querySelector('.wt-add').getBoundingClientRect(), box = host.getBoundingClientRect();
      const buttons = [...host.querySelectorAll('button')].filter(b => b.getClientRects().length);
      return { labels: buttons.map(b => b.getAttribute('aria-label') || b.textContent.trim()), room: Math.round(box.left - add.right), end: innerWidth - box.right, hosts: document.querySelectorAll('#wt-bar > .bl-tools').length,
        wrong: buttons.filter(b => { const r = b.getBoundingClientRect(), top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return r.top < 0 || r.bottom > 40 || getComputedStyle(b).webkitAppRegion !== 'no-drag' || !b.contains(top); }).map(b => b.outerHTML.slice(0, 120)),
        gold: (g => g && { height: g.getBoundingClientRect().height, text: g.textContent.trim() })(host.querySelector('.is-gold')) }; })()`);
    assert.equal(!!tools, ['botsHome', 'botsShell-bot', 'botsAutomations', 'botsTeamMap'].includes(name), `${name}: only the Bots pages put buttons in the bar ` + JSON.stringify(tools));
    if (tools) {
      assert.ok(tools.labels.length && tools.hosts === 1 && tools.room >= 48 && tools.end >= 148, `${name}: 48 px of drag room before its buttons, the window buttons' 148 px after them ` + JSON.stringify(tools));
      assert.deepEqual(tools.wrong, [], `${name}: each button is whole in the bar, on top and not a drag handle`);
      if (name === 'botsHome') { assert.deepEqual([tools.labels, tools.gold], [['Make a bot'], { height: 30, text: 'Make a bot' }], 'Bots home: gold Make a bot, 30 px tall as on its board'); if (process.platform === 'win32') await clickInAppWindow(); }
    }
    if (['botsHome', 'library', 'botsShell-bot', 'kip'].includes(name)) await shot(`T1-night-${name}`);
    // Scrolled: the blur comes up under the bar; back at the top it is gone.
    const scrolled = await js(`(() => { const all = [...document.querySelectorAll('#content *')].filter(n => n.scrollHeight > n.clientHeight + 200 && /auto|scroll/.test(getComputedStyle(n).overflowY) && n.clientHeight > 300 && n.getBoundingClientRect().top <= 40);
      all.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight); if (!all[0]) return false; all[0].scrollTop = 300; window.__wtScroller = all[0]; return true; })()`);
    if (scrolled) {
      await delay(300);
      assert.ok(await js("+getComputedStyle(document.querySelector('.wt-blur')).opacity") > 0.9, `${name}: what scrolls under the bar blurs`);
      if (['calendar', 'forgeHome'].includes(name)) await shot(`T1-night-${name}-scrolled`);
      await js("window.__wtScroller.scrollTop = 0; true"); await delay(300);
      assert.equal(await js("+getComputedStyle(document.querySelector('.wt-blur')).opacity"), 0, `${name}: at its top the page is sharp`);
    }
  }
  delete demoState.botsLive;
  // Kip's page holds the strip in its own header, as a chat does (2026-12-12): one bar for the tabs and Kip's four buttons, Kip under it.
  {
    const { isolateBotsCheck } = require('./bots-check-support.cjs');
    const restoreKip = await isolateBotsCheck({ js, demoState }, { botsFdBot: undefined, botsFdWork: { tasks: [], up_next: [], coming_up: [], watch: { state: 'idle', last_check_at: null, last_result: '' }, log: [] } });
    demoState.botsLive = true;
    await js("fetch('/api/front-desk/ensure', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.json()).then(() => import('/static/js/kipCompanion.js')).then(m => m.refreshCompanion()).then(() => true)");
    const kipMeasure = () => js(`(() => {
      const html = document.documentElement, head = document.querySelector('.kc-head'), lead = head?.querySelector(':scope > .rd-bar-lead'), strip = document.querySelector('.wt-strip');
      if (!head || !strip) return { missing: [!head && 'header', !strip && 'strip'].filter(Boolean).join() };
      const probe = document.createElement('i'); probe.style.cssText = 'position:fixed;visibility:hidden;width:var(--window-controls-w);height:var(--top-bar-h)'; document.body.append(probe);
      const zone = probe.getBoundingClientRect(); probe.remove();
      const box = head.getBoundingClientRect(), tabs = [...strip.querySelectorAll('.wt-tab')].map(n => n.getBoundingClientRect()), add = strip.querySelector('.wt-add')?.getBoundingClientRect();
      const buttons = [...head.querySelectorAll(':scope > button')].filter(b => b.getClientRects().length).map(b => ({ label: b.getAttribute('aria-label'), r: b.getBoundingClientRect() }));
      const who = document.querySelector('.kc-who').getBoundingClientRect(), face = document.querySelector('.kc-who .bots-hero-face').getBoundingClientRect();
      return { inLead: strip.parentElement === lead, onClass: html.classList.contains('wt-in-chat'), ownBar: !!document.querySelector('#wt-bar:not([hidden])'), fixed: getComputedStyle(head).position === 'fixed', top: Math.round(box.top), height: Math.round(box.height), zone: [Math.round(zone.left), Math.round(zone.width)],
        labels: buttons.map(b => b.label), buttonsIn: buttons.every(b => b.r.top >= box.top && b.r.bottom <= box.bottom && b.r.left >= left(strip) - 1), clearOfControls: buttons.every(b => b.r.right <= innerWidth - zone.width + 1),
        tabsClearOfButtons: !!add && (add.right <= buttons[0].r.left + 1) && tabs.every(r => r.right <= buttons[0].r.left + 1), tabsInBar: tabs.every(r => r.top >= box.top - 1 && r.bottom <= box.bottom + 1), identityBelow: who.top >= box.bottom - 1 && face.top >= box.bottom };
      function left(n) { return n.getBoundingClientRect().left; }
    })()`);
    await mouse('mouseMove', 900, 500);
    // Its own tab, closed at the end, so the other checks find the window as they left it.
    const keepId = await js(`${T}.then(m => m.activeTab().id)`);
    await js(`${T}.then(m => m.openTab('/kip')).then(() => true)`);
    await settled(); await waitFor("!!document.querySelector('.bots-shell.is-companion #chat-input')", 12000); await delay(1100);
    const kipTab = await js(`${T}.then(m => m.activeTab().id)`);
    const kipBar = await kipMeasure();
    assert.deepEqual(kipBar, { ...kipBar, inLead: true, onClass: true, ownBar: false, fixed: true, top: 0, labels: ['More', 'Call Kip', 'Kip settings', 'Details'], buttonsIn: true, clearOfControls: true, tabsClearOfButtons: true, tabsInBar: true, identityBelow: true },
      `Kip: the tabs and its four buttons share one top bar, nothing under the window buttons, Kip under the bar (${JSON.stringify(kipBar)})`);
    assert.ok(kipBar.height >= 40, 'the bar is the window top bar');
    await shot('T1-night-kip');
    // Details opens below the bar, over its own column, and the bar keeps all four buttons on top.
    await js("document.querySelector('.kc-details').click()"); await waitFor("!!document.querySelector('#kc-panel:not([hidden]) .sp-body')", 8000); await delay(500);
    const panel = await js(`(() => { const p = document.querySelector('#kc-panel').getBoundingClientRect(), head = document.querySelector('.kc-head').getBoundingClientRect(), b = document.querySelector('.kc-details').getBoundingClientRect(), at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return { panelBelowBar: p.top >= head.bottom - 1, detailsOnTop: !!at && (at === document.querySelector('.kc-details') || document.querySelector('.kc-details').contains(at)) }; })()`);
    assert.deepEqual(panel, { panelBelowBar: true, detailsOnTop: true }, 'Details: the panel starts below the bar and the bar\'s buttons stay usable');
    await shot('T1-night-kip-details');
    await js("document.querySelector('.kc-details').click()"); await waitFor("document.querySelector('#kc-panel').hidden", 8000);
    // Away to another page and back: the strip leaves Kip's header for its own bar, then returns.
    await js(`${T}.then(m => m.switchToTab(${JSON.stringify(keepId)})).then(() => true)`);
    await settled(); await delay(900);
    assert.equal(await js("!!document.querySelector('#wt-bar .wt-strip') && !document.documentElement.classList.contains('wt-in-chat')"), true, 'on the other tab\'s page the strip has its own bar again');
    await js(`${T}.then(m => m.switchToTab(${JSON.stringify(kipTab)})).then(() => true)`);
    await settled(); await waitFor("!!document.querySelector('.bots-shell.is-companion #chat-input')", 12000); await delay(900);
    assert.equal(await js("!!document.querySelector('.kc-head > .rd-bar-lead > .wt-strip') && document.documentElement.classList.contains('wt-in-chat')"), true, 'back on Kip the strip is in its header');
    await js(`${T}.then(async m => { await m.closeTab(${JSON.stringify(kipTab)}); await m.switchToTab(${JSON.stringify(keepId)}); }).then(() => true)`);
    await settled(); await delay(600);
    delete demoState.botsLive;
    await restoreKip();
    console.log('PASS: window tabs: Kip holds the tabs in its top bar with its four buttons, the identity below, Details under the bar');
  }
  // Library's sections read as themselves, not three tabs called "Library".
  const libraryNames = await js(`import('/static/js/windowTabIcons.js').then(i => ${T}.then(m => m.tabs().filter(t => t.route.startsWith('/library')).map(i.tabName)))`);
  assert.ok(libraryNames.includes('Vault') && new Set(libraryNames).size === libraryNames.length, `Library sections have their own names (${libraryNames}) ` + JSON.stringify(await routes()));
  console.log('PASS: window tabs: no page puts its controls under the strip');

  // A survey of every page for review (WINDOW_TABS_SURVEY=1): where the strip sits, what reaches into the band, a picture
  // at the top and one scrolled. Reports only.
  if (process.env.WINDOW_TABS_SURVEY) {
    const targets = await js(`import('/static/js/routes.js').then(r => [
      ['home', {}], ['chat', {}], ['notes', {}], ['library', {}], ['library', { section: 'makes' }], ['library', { section: 'designs' }], ['library', { section: 'vault' }],
      ['calendar', {}], ['email', {}], ['tasks', {}], ['tool-store', {}], ['cookbook', {}], ['kip', {}], ['botsHome', {}], ['botsShell', { agentId: 'a1' }],
      ['botsAutomations', {}], ['botsTeamMap', {}], ['swarm', {}], ['forgeHome', {}], ['settings', {}], ['crm', {}], ['school', {}], ['studio', {}],
    ].map(([t, o]) => { let route = null; try { route = r.formatRoute(t, o); } catch {} return [t + (o.section ? '-' + o.section : '') + (o.agentId ? '-bot' : ''), route]; }))`);
    const report = [];
    for (const [name, route] of targets) {
      if (!route) { report.push({ name, route, skipped: 'no route' }); continue; }
      try {
        await mouse('mouseMove', 900, 500);
        await js(`${T}.then(m => m.goToRoute(${JSON.stringify(route)})).then(() => true)`); await settled(); await delay(1400);
        const info = await js(`(() => {
          const html = document.documentElement; const h = ((d => { d.style.cssText = 'position:fixed;visibility:hidden;height:var(--top-bar-h)'; document.body.append(d); const v = d.getBoundingClientRect().height; d.remove(); return v; })(document.createElement('i')));
          const strip = document.querySelector('.wt-strip'); const s = strip?.getBoundingClientRect();
          const inBand = [...document.querySelectorAll('button, a[href], input, [role=button], [role=tab], h1, h2, h3, .view-title')]
            .filter(n => !(strip && strip.contains(n)) && !n.closest('#sidebar, .wt-pop, .wt-card, #window-drag, .rd-bar-lead, .rd-chat-header'))
            .filter(n => { const r = n.getBoundingClientRect(); if (!r.width || !r.height) return false; const st = getComputedStyle(n); if (st.visibility === 'hidden' || +st.opacity === 0) return false;
              return r.top < h - 2 && r.bottom > 2 && r.right > (parseFloat(getComputedStyle(html).getPropertyValue('--top-bar-left')) || 0); })
            .map(n => (typeof n.className === 'string' ? n.className.split(' ')[0] : n.tagName) + ':' + (n.textContent || '').trim().slice(0, 20) + '@' + Math.round(n.getBoundingClientRect().top));
          const t = [...document.querySelectorAll('.wt-tab')].map(n => n.getBoundingClientRect()); const add = document.querySelector('.wt-add')?.getBoundingClientRect();
          return { view: html.dataset.view, on: html.classList.contains('wt-on'), inChat: html.classList.contains('wt-in-chat'), path: location.pathname,
            stripTop: s ? Math.round(s.top) : null, overlap: !!add && t.some(r => r.right > add.left + 1), inBand };
        })()`);
        report.push({ name, route, ...info });
        await shot(`survey-${name}`);
        // Scrolled: the biggest scroller in the page, 400 px down, to see what passes under the band.
        await js(`(() => { const all = [...document.querySelectorAll('#content *')].filter(n => n.scrollHeight > n.clientHeight + 200 && /auto|scroll/.test(getComputedStyle(n).overflowY) && n.clientHeight > 300);
          all.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight); if (all[0]) all[0].scrollTop = 400; return !!all[0]; })()`);
        await delay(400);
        await shot(`survey-${name}-scrolled`);
      } catch (error) { report.push({ name, route, error: String(error.message || error).slice(0, 200) }); }
    }
    if (folder) fs.writeFileSync(path.join(folder, 'survey.json'), JSON.stringify(report, null, 2));
    console.log('SURVEY: ' + JSON.stringify(report));
  }

  // -- The Ctrl+Tab switcher: cards, most recent first; W closes the chosen one; letting go opens it ------------------
  win.webContents.focus();
  await key('Tab', ['control']);
  await waitFor("!!document.querySelector('#tab-switcher .wt-scard')", 3000);
  const cards = await js("[...document.querySelectorAll('#tab-switcher .wt-scard')].map(n => ({ sel: n.classList.contains('is-selected'), id: n.dataset.tabId }))");
  assert.equal(cards.length, (await routes()).length, 'a card per tab');
  assert.equal(cards.findIndex(c => c.sel), 1, 'the tab used before this one is chosen');
  await key('Tab', ['control']);
  assert.equal(await js("[...document.querySelectorAll('#tab-switcher .wt-scard')].findIndex(n => n.classList.contains('is-selected'))"), 2);
  await shot('T3-night-switcher');
  const count = (await routes()).length;
  await key('W', ['control']);
  await waitFor(`${count - 1} === document.querySelectorAll('#tab-switcher .wt-scard').length`, 3000);
  const chosen = await js("document.querySelector('#tab-switcher .wt-scard.is-selected').dataset.tabId");
  await key('Control', [], 'keyUp');
  await waitFor("!document.getElementById('tab-switcher')", 3000);
  await waitFor(`${T}.then(m => m.activeTab().id === ${JSON.stringify(chosen)})`, 5000);
  // Browse keeps its own Ctrl+Tab. The switch to the chosen tab finishes first: finishing, it writes the app mode back.
  await settled();
  await js("document.documentElement.dataset.appMode = 'browse'; true");
  await key('Tab', ['control']);
  assert.equal(await js("!!document.getElementById('tab-switcher')"), false, 'Browse owns Ctrl+Tab');
  await key('Control', [], 'keyUp');
  await js("document.documentElement.dataset.appMode = 'kairos'; true");
  await settled();
  console.log('PASS: window tabs: Ctrl+Tab switcher, W closes, letting go opens, Browse keeps its own');

  // -- Go to (Ctrl+L) -------------------------------------------------------------------------------------------------
  await js(`${T}.then(m => m.switchToTab(m.tabs().find(t => t.route.startsWith('/chats/')).id)).then(() => true)`);
  await settled(); await delay(300);
  await key('L', ['control']);
  await waitFor("!!document.querySelector('.wt-go') && document.activeElement === document.querySelector('.wt-go-input')", 3000);
  assert.equal(await js("document.querySelector('.wt-go-here-path').textContent"), '/chats/abcdef123456', 'the open tab\'s address shows');
  await win.webContents.insertText('/cal'); await delay(100);
  await waitFor("document.querySelector('.wt-go-row.is-selected .wt-go-path')?.textContent === '/calendar'", 3000);
  assert.equal(await js("document.querySelector('.wt-go-rest').textContent"), 'endar', 'the rest of the address shows faintly: ' + await js("JSON.stringify({ v: document.querySelector('.wt-go-input').value, ghost: document.querySelector('.wt-go-ghost').outerHTML, sel: document.querySelector('.wt-go-row.is-selected')?.textContent })"));
  assert.equal(await js("document.querySelector('.wt-go-row.is-selected .wt-go-act')?.textContent || ''"), 'Switch to tab');
  await shot('goto-night');
  await key('Return');
  await waitFor("!document.querySelector('.wt-go') && location.pathname === '/calendar'", 5000);
  assert.equal((await routes()).filter(r => r === '/calendar').length, 1, 'an open page switches, never a second copy');
  // Words find names (a chat by its title).
  await key('L', ['control']);
  await waitFor("!!document.querySelector('.wt-go')", 3000);
  await win.webContents.insertText('week'); await delay(100);
  await waitFor("[...document.querySelectorAll('.wt-go-row .wt-go-name')].some(n => /week/i.test(n.textContent))", 5000);
  await key('Escape');
  await waitFor("!document.querySelector('.wt-go')", 3000);
  await look('default'); await delay(300);
  await js(`${T}.then(m => m.switchToTab(m.tabs().find(t => t.route.startsWith('/chats/')).id)).then(() => true)`);
  await settled();
  await key('L', ['control']);
  await waitFor("!!document.querySelector('.wt-go')", 3000);
  await win.webContents.insertText('/cal'); await delay(100);
  await shot('goto-light');
  await key('Escape');
  console.log('PASS: window tabs: Go to by address and by name, switches to an open tab');

  // -- T3: the count and the shelf -----------------------------------------------------------------------------------
  await style('t3'); await delay(400);
  s = await state();
  assert.equal(s.style, 't3');
  const n = (await routes()).length;
  assert.equal(await js("document.querySelector('.wt-count').textContent.trim()"), String(n), 'the count is the number of open tabs');
  assert.equal(await js("getComputedStyle(document.querySelector('.rd-bar-lead > .rd-chat-title')).display !== 'none'"), true, 'T3 keeps the chat name');
  await click('.wt-count');
  await waitFor("!!document.querySelector('.wt-shelf .wt-row[data-tab-id]')", 3000);
  assert.equal(await js("document.querySelectorAll('.wt-shelf .wt-row[data-tab-id]').length"), n, 'the shelf lists every tab');
  await shot('T3-light-shelf');
  await key('Escape');
  await look('night'); await delay(300);
  await navigate('calendar'); await delay(300);
  assert.equal(await js("document.querySelector('#wt-bar .wt-title')?.textContent"), 'Calendar', 'on other pages T3 shows the page name');
  await shot('T3-night-calendar');
  await style('t1'); await delay(300);
  console.log('PASS: window tabs: T3 count and shelf');

  // -- Settings > Layout: T1 or T3, the app's own segmented control ---------------------------------------------------
  await js("import('/static/js/app.js').then(m => m.openSettings ? m.openSettings({ section: 'layout' }) : null).then(() => true)").catch(() => null);
  await js("history.pushState(null, '', '/settings/layout'); dispatchEvent(new PopStateEvent('popstate')); true");
  await waitFor("!!document.querySelector('.layout-tab-style [role=radio]')", 8000);
  assert.equal(await js("document.querySelectorAll('.layout-tab-style').length && !document.querySelector('.layout-tab-style select')"), true);
  await click('.layout-tab-style [role=radio]:nth-of-type(2)');
  assert.equal(await js("import('/static/js/layout.js').then(m => m.tabStyle())"), 't3', 'the segmented control sets T3');
  await click('.layout-tab-style [role=radio]:nth-of-type(1)');
  assert.equal(await js("import('/static/js/layout.js').then(m => m.tabStyle())"), 't1');
  await delay(600);
  await shot('T1-night-settings');
  // Settings is a page like the others: the tabs show, and nothing of its own sits under them.
  const settingsBand = await js(`(() => {
    const html = document.documentElement; const h = ((d => { d.style.cssText = 'position:fixed;visibility:hidden;height:var(--top-bar-h)'; document.body.append(d); const v = d.getBoundingClientRect().height; d.remove(); return v; })(document.createElement('i')));
    const left = parseFloat(getComputedStyle(html).getPropertyValue('--top-bar-left')) || 0; const strip = document.querySelector('.wt-strip');
    const hits = [...document.querySelectorAll('button, a[href], input, [role=button], [role=tab], [role=alert], h1, h2, h3')]
      .filter(n => !(strip && strip.contains(n)) && !n.closest('#sidebar, .wt-pop, .wt-card, #window-drag'))
      .filter(n => { const r = n.getBoundingClientRect(); if (!r.width || !r.height) return false; const st = getComputedStyle(n); if (st.visibility === 'hidden' || +st.opacity === 0) return false;
        return r.top < h - 2 && r.bottom > 2 && r.right > left; })
      .map(n => (typeof n.className === 'string' ? n.className : n.tagName) + ' ' + (n.textContent || '').trim().slice(0, 30));
    return { strip: !!strip && html.classList.contains('wt-on'), hits: hits.join(' | ') };
  })()`);
  assert.deepEqual(settingsBand, { strip: true, hits: '' }, 'Settings: the tabs show and nothing sits under them');
  await key('Escape'); await delay(400);
  console.log('PASS: window tabs: Settings > Layout chooses T1 or T3');
  await require('./window-tabs-forge-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, shot, settled, style });

  await js("Object.keys(localStorage).filter(k => k.startsWith('kairos:tabs:')).forEach(k => localStorage.removeItem(k)); localStorage.removeItem('kairos:chat-rail'); document.documentElement.classList.remove('electron-shell'); true");
  // With the strip off (no desktop shell), an idle page leaves <html> alone: a no-op class write there once repainted the
  // strip every frame, and Forge's terminal (which re-fits on any change to <html>) never posted its size.
  await delay(400);
  const idleWrites = await js(`new Promise(done => { let n = 0; const o = new MutationObserver(r => { n += r.length; });
    o.observe(document.documentElement, { attributes: true }); setTimeout(() => { o.disconnect(); done(n); }, 800); })`);
  assert.equal(idleWrites, 0, 'with the strip off, nothing rewrites <html> while the page is idle');
  console.log('PASS: window tabs: off, the strip leaves the page alone');
  // The Design kit's app pictures (WINDOW_TABS_KIT=<folder>): the sample chat in Night and Parchment, desktop with the
  // session panel open and phone, under the names scripts/build_design_kit.py --shots reads. Pictures only.
  if (process.env.WINDOW_TABS_KIT) {
    const kit = process.env.WINDOW_TABS_KIT; fs.mkdirSync(kit, { recursive: true });
    for (const [mode, name] of [['night', 'night'], ['default', 'light']]) {
      for (const [device, w, h] of [['desktop', 1440, 900], ['phone', 390, 844]]) {
        win.setContentSize(w, h); await look(mode);
        await js("localStorage.setItem('kairos:chat-rail', 'open'); true");
        await win.loadURL(base + '/chats/abcdef123456');
        await waitFor("!!document.querySelector('#chat-messages .msg, #chat-messages [data-role]')", 15000).catch(() => {});
        await settled(); await delay(1600);
        await mouse('mouseMove', 2, h - 2);
        const image = await win.webContents.capturePage();
        fs.writeFileSync(path.join(kit, `kip-${device}-${name}-chat.png`), image.toPNG());
      }
    }
    await js("localStorage.removeItem('kairos:chat-rail'); true"); await look('night'); win.setContentSize(1600, 900);
  }
  win.setContentSize(1600, 900);
};
