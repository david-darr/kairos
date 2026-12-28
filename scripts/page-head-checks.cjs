// Every page's title line, alike (David, 2026-12-11: "i mean the actual tab the header"): ui-smoke.cjs --page-head-only.
// On each desktop page with a title line, the gap from the page container's top edge (the bar's bottom, where the open tab
// joins the page) to the top of the title is kairos-theme.css --rd-page-head-top, and the serif title is
// --rd-page-title-size, the same on every page. Everything on that line (buttons, search, segmented controls) moves with
// the title. PAGE_HEAD_SHOTS=<folder> saves a picture of each page with its gap written on it; PAGE_HEAD_MEASURE=1 only
// prints what it finds (for a before picture).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The desktop pages with a title line, by tab. Browse is the Tool Store and Agents the bot list, so they are not listed
// twice; Settings is a window of its own and Chats the chat list beside the sidebar, neither a page in the container; Home,
// a chat and Projects' centred hero have no title line. The Library's title line is its own (library.css) and is held to
// the same tokens on each of its sections, and again in the narrow layout (a window 1000 px wide).
const PAGES = [
  ['Calendar', 'calendar'], ['Notes', 'notes'], ['Email', 'email'], ['Automations', 'tasks'], ['Bots', 'botsHome'],
  ['Cookbook', 'cookbook'], ['Tool store', 'tool-store'],
  ['Library Overview', 'library', { section: 'overview' }], ['Library Vault', 'library', { section: 'vault' }],
  ['Library Makes', 'library', { section: 'makes' }], ['Library Files', 'library', { section: 'sources' }],
  ['Library narrow Overview', 'library', { section: 'overview' }, null, 1000], ['Library narrow Vault', 'library', { section: 'vault' }, null, 1000],
  ['Library narrow Makes', 'library', { section: 'makes' }, null, 1000], ['Library narrow Files', 'library', { section: 'sources' }, null, 1000],
];

// Bots home is drawn on a board of its own (Designs/Bots/spec.md, "Bots home: the briefing": "Top: the date, then one headline that counts
// what is waiting"), whose numbers it has instead: 20 px of room, the date in one 12.5 px line, 2 px, then the headline at 26 px.
const BOARD = { Bots: { room: 20, date: 12.5, between: 2, size: '26px' } };

module.exports = async ({ js, win, waitFor, delay, base }) => {
  const folder = process.env.PAGE_HEAD_SHOTS || '';
  const measureOnly = !!process.env.PAGE_HEAD_MEASURE;
  if (folder) fs.mkdirSync(folder, { recursive: true });
  const settled = () => waitFor("!document.documentElement.classList.contains('tab-transition') && !document.documentElement.classList.contains('tab-fade')");

  win.webContents.setZoomFactor(1); win.setContentSize(1440, 900);
  await win.loadURL(base + '/');
  await waitFor("!!document.querySelector('#sidebar')", 15000);
  await js("Object.keys(localStorage).filter(k => k.startsWith('kairos:tabs:')).forEach(k => localStorage.removeItem(k)); localStorage.setItem('kairos:app-mode', 'kairos'); true");
  await win.loadURL(base + '/');
  await waitFor("!!document.querySelector('#sidebar')", 15000);
  // The desktop app as people see it (no preload in the test window): Windows, the window's tabs (T1), Night.
  await js("document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); localStorage.setItem('kairos:chat-rail', 'closed'); true");
  await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'night', solidChrome: false }))");
  await js("import('/static/js/layout.js').then(m => { m.setTabStyle('t1'); return true; })");

  // The title: the topmost visible text in the page set in the serif title face at 20 px or more, outside the sidebar and
  // the tab strip. The container's top: the bar's height (style.css --top-bar-h, measured: a max() is not resolved).
  const measure = () => js(`(() => {
    const probe = document.body.appendChild(Object.assign(document.createElement('i'), { style: 'position:fixed;top:0;left:0;width:0;visibility:hidden;height:var(--top-bar-h)' }));
    const top = probe.getBoundingClientRect().height; probe.remove();
    const serif = (getComputedStyle(document.documentElement).getPropertyValue('--rd-font-title').split(',')[0] || '').replace(/["']/g, '').trim().toLowerCase();
    const root = document.querySelector('#view-content') || document.body;
    let best = null;
    for (const n of root.querySelectorAll('h1, h2')) {
      if (n.closest('#sidebar, .wt-bar, .wt-strip, .wt-wash, [hidden]') || !n.getClientRects().length) continue;
      const cs = getComputedStyle(n), r = n.getBoundingClientRect();
      if (parseFloat(cs.fontSize) < 24 || !n.textContent.trim() || r.top > 320 || r.width < 8) continue;
      if (cs.visibility === 'hidden' || +cs.opacity === 0) continue;
      if (!best || r.top < best.r.top - 1) best = { n, r, cs };
    }
    const view = document.documentElement.dataset.view;
    if (!best) {
      const big = [...root.querySelectorAll('h1, h2, h3')].filter(n => n.getClientRects().length && !n.closest('[hidden]')).sort((x, y) => x.getBoundingClientRect().top - y.getBoundingClientRect().top)[0];
      return { top, view, found: false, first: big && { text: big.textContent.trim().slice(0, 30), top: Math.round(big.getBoundingClientRect().top), size: getComputedStyle(big).fontSize, font: getComputedStyle(big).fontFamily.slice(0, 40), cls: big.parentElement.className.toString().slice(0, 60) } };
    }
    // The text's own top (the line box less its half leading), so a title's line height does not count as room.
    const range = document.createRange(); range.selectNodeContents(best.n);
    const rects = [...range.getClientRects()].filter(x => x.height > 0);
    const textTop = rects.length ? Math.min(...rects.map(x => x.top)) : best.r.top;
    const pathOf = n => { const out = []; for (let p = n; p && p !== root && out.length < 4; p = p.parentElement) out.unshift(p.tagName.toLowerCase() + (p.id ? '#' + p.id : '') + (p.classList.length ? '.' + [...p.classList].slice(0, 2).join('.') : '')); return out.join(' > '); };
    return { top, view, found: true, text: best.n.textContent.trim().slice(0, 30), gap: Math.round((best.r.top - top) * 10) / 10, textGap: Math.round((textTop - top) * 10) / 10,
      size: best.cs.fontSize, serif: best.cs.fontFamily.toLowerCase().includes(serif), line: best.cs.lineHeight, weight: best.cs.fontWeight, path: pathOf(best.n) };
  })()`);

  const results = {};
  for (const [name, tab, options = {}, only, width = 1440] of PAGES) {
    const [w] = win.getContentSize(); if (w !== width) { win.setContentSize(width, 900); await delay(400); }
    await js(`import('/static/js/app.js').then(m => m.switchTab(${JSON.stringify(tab)}, ${JSON.stringify(options)})).then(() => true)`);
    await settled(); await delay(1200);
    const m = await measure();
    if (BOARD[name]) m.date = await js("(() => { const d = document.querySelector('#view-content .bb-head .bb-date'), r = d.getBoundingClientRect(); return { top: r.top, height: r.height, size: parseFloat(getComputedStyle(d).fontSize), text: d.textContent.trim() }; })()");
    results[name] = { ...m, only };
    console.log('PAGEHEAD ' + name + ' ' + JSON.stringify(m));
    if (folder) {
      // The gap written on the picture, beside a gold rule from the container's top to the title's top.
      await js(`(() => { const m = ${JSON.stringify(m)}; if (!m.found) return true;
        const mark = document.createElement('div'); mark.id = 'page-head-mark';
        mark.style.cssText = 'position:fixed;z-index:99999;pointer-events:none;left:' + (document.querySelector('#sidebar').getBoundingClientRect().right + 36) + 'px;top:' + m.top + 'px;height:' + m.gap + 'px;border-left:2px solid #e0b24a;';
        mark.innerHTML = '<span style="position:absolute;left:6px;top:50%;transform:translateY(-50%);font:600 12px/1 system-ui;color:#e0b24a;background:rgba(0,0,0,.65);padding:3px 6px;border-radius:4px;white-space:nowrap">' + m.gap + ' px · title ' + m.size + '</span>';
        document.body.append(mark); return true; })()`);
      await delay(200);
      fs.writeFileSync(path.join(folder, `page-head-${name.toLowerCase().replace(/\s+/g, '-')}.png`), (await win.webContents.capturePage()).toPNG());
      await js("document.querySelector('#page-head-mark')?.remove(), true");
    }
  }
  if (process.env.PAGE_HEAD_JSON) fs.writeFileSync(process.env.PAGE_HEAD_JSON, JSON.stringify(results, null, 1));
  if (measureOnly) return;
  const want = await js(`(() => { const p = document.body.appendChild(Object.assign(document.createElement('i'), { style: 'position:fixed;visibility:hidden;height:var(--rd-page-head-top);font-size:var(--rd-page-title-size)' }));
    const v = { gap: p.getBoundingClientRect().height, size: getComputedStyle(p).fontSize }; p.remove(); return v; })()`);
  assert.ok(want.gap >= 40 && want.gap <= 48, 'kairos-theme.css --rd-page-head-top is 40 to 48 px: ' + JSON.stringify(want));
  for (const [name, m] of Object.entries(results)) {
    if (m.only === 'reported') continue;
    assert.ok(m.found, `${name}: its title line is found`);
    const board = BOARD[name];
    if (board) {
      assert.ok(m.date.text && Math.abs(m.date.top - m.top - board.room) <= 1, `${name}: the date starts ${board.room} px below the page's top edge ` + JSON.stringify(m));
      assert.ok(m.date.size === board.date && m.date.height < 2 * board.date, `${name}: the date is one ${board.date} px line ` + JSON.stringify(m));
      assert.ok(Math.abs(m.gap - (board.room + m.date.height + board.between)) <= 1, `${name}: the headline is ${board.between} px under the date ` + JSON.stringify(m));
      assert.equal(m.size, board.size, `${name}: the headline is ${board.size} ` + JSON.stringify(m));
      continue;
    }
    assert.ok(Math.abs(m.gap - want.gap) <= 1, `${name}: the title's top is --rd-page-head-top (${want.gap} px) below the page's top edge (${m.gap}) ` + JSON.stringify(m));
    assert.equal(m.size, want.size, `${name}: the title is --rd-page-title-size ` + JSON.stringify(m));
  }
  console.log(`PASS: page heads: every page's title line starts ${want.gap} px below the page's top edge, every title ${want.size}; Bots home as on its board`);
};
