// Home's block, centred (David, 2026-12-11): ui-smoke.cjs --home-centre-only. On Home the block from the top of
// "What should we work on?" to the bottom of the At a glance cards sits in the middle of the page: the room above the
// heading (from the page's top edge, where the open tab joins it) equals the room below the last row of cards (to the
// page's bottom edge). Taller than the page, it starts at a plain top margin and the page scrolls, never clipping the
// heading. Done in CSS (redesign-newchat.css), so it follows the window, the sidebar and the tab style by itself.
// HOME_CENTRE_SHOTS=<folder> saves the review pictures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ js, win, waitFor, delay, navigate, base }) => {
  const folder = process.env.HOME_CENTRE_SHOTS || '';
  if (folder) fs.mkdirSync(folder, { recursive: true });
  const shot = async name => {
    if (!folder) return;
    await delay(400);
    fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG());
  };
  const settled = () => waitFor("!document.documentElement.classList.contains('tab-transition') && !document.documentElement.classList.contains('tab-fade')");
  // The page's frame: the top edge is the bar's bottom (where the open tab joins the page), the bottom edge the
  // scroller's bottom. The block: the heading's top to the last card's bottom.
  const measure = () => js(`(() => {
    const main = document.querySelector('#chat-main'), h = document.querySelector('.rd-chat-idle-layout.has-board .rd-chat-idle h2');
    const cards = [...document.querySelectorAll('.nc-host:not([hidden]) .nc-card, .nc-host:not([hidden]) .nc-bar-row')].filter(n => n.getClientRects().length);
    if (!main || !h || !cards.length) return null;
    // The page's top edge is where the open tab joins it: the open tab's bottom (T1), else the bar's bottom.
    const tab = document.querySelector('.wt-tab.is-active'), head = document.querySelector('#chat-main > .rd-chat-header');
    const barH = tab?.getClientRects().length ? tab.getBoundingClientRect().bottom : head?.getClientRects().length ? head.getBoundingClientRect().bottom : 0;
    const m = main.getBoundingClientRect(), top = h.getBoundingClientRect().top, bottom = Math.max(...cards.map(c => c.getBoundingClientRect().bottom));
    const frameTop = Math.max(m.top, barH), frameBottom = m.bottom;
    return { above: Math.round((top - frameTop) * 10) / 10, below: Math.round((frameBottom - bottom) * 10) / 10, frameTop: Math.round(frameTop), frameBottom: Math.round(frameBottom),
      top: Math.round(top), bottom: Math.round(bottom), scrolls: main.scrollHeight > main.clientHeight + 1, scrollTop: main.scrollTop,
      headingSeen: document.elementsFromPoint(m.left + m.width / 2, top + 6).includes(h) || h.contains(document.elementFromPoint(m.left + m.width / 2, top + 6)) };
  })()`);
  const atSize = async (w, hgt) => { win.setContentSize(w, hgt); await delay(700); await js("document.querySelector('#chat-main').scrollTop = 0, true"); await delay(200); };
  const homeNow = async () => { await navigate('home'); await settled(); await waitFor("!!document.querySelector('.nc-host:not([hidden]) .nc-card')", 8000); await delay(900); };

  // The desktop app as people see it: Kairos, Night, the window's tabs (T1) with Home and two more open. The test
  // window has no preload, so it is marked as the desktop app as top-bar-checks.cjs does (Windows, no chat rail).
  win.webContents.setZoomFactor(1); win.setContentSize(1600, 900);
  await win.loadURL(base + '/');
  await waitFor("!!document.querySelector('#sidebar') && !document.documentElement.classList.contains('tab-transition')", 15000);
  await js("Object.keys(localStorage).filter(k => k.startsWith('kairos:tabs:')).forEach(k => localStorage.removeItem(k)); localStorage.setItem('kairos:app-mode', 'kairos'); true");
  await win.loadURL(base + '/');
  await waitFor("!!document.querySelector('#sidebar')", 15000);
  await js("document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); localStorage.setItem('kairos:chat-rail', 'closed'); true");
  await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'night', solidChrome: false }))");
  await js("import('/static/js/layout.js').then(m => { m.setTabStyle('t1'); return true; })");
  for (const address of ['/calendar', '/notes']) await js(`import('/static/js/tabSwitcher.js').then(m => m.openTab(${JSON.stringify(address)}, { background: true })).then(() => true)`);
  await homeNow();
  const results = {};
  const centred = async label => {
    const m = await measure();
    results[label] = m;
    if (process.env.HOME_CENTRE_MEASURE) { console.log('HOME ' + label + ' ' + JSON.stringify(m)); return m; }
    assert.ok(m, `${label}: Home's heading and cards are drawn`);
    assert.ok(!m.scrolls, `${label}: the block fits, so the page does not scroll ` + JSON.stringify(m));
    assert.ok(Math.abs(m.above - m.below) <= 2, `${label}: as much room above the heading as below the cards (${m.above} vs ${m.below}) ` + JSON.stringify(m));
    return m;
  };
  for (const [w, h] of [[1440, 900], [1920, 1080]]) {
    await atSize(w, h);
    await centred(`${w}x${h}`);
    await shot(`home-${w}x${h}`);
  }
  // Too short for the block: a plain top margin, the heading whole, and the page scrolls to the rest.
  await atSize(1280, 720);
  {
    const m = await measure();
    results['1280x720'] = m;
    if (process.env.HOME_CENTRE_MEASURE) console.log('HOME 1280x720 ' + JSON.stringify(m));
    else {
      assert.ok(m.scrolls, '1280x720: the block is taller than the page, so it scrolls ' + JSON.stringify(m));
      assert.ok(m.above >= 12 && m.headingSeen, '1280x720: the heading is whole below the bar, not clipped ' + JSON.stringify(m));
      await js("document.querySelector('#chat-main').scrollTop = 1e6, true"); await delay(200);
      const end = await measure();
      assert.ok(end.below >= 12, '1280x720: scrolled to the end, the last cards clear the bottom ' + JSON.stringify(end));
      await js("document.querySelector('#chat-main').scrollTop = 0, true");
    }
    await shot('home-1280x720');
  }
  // It follows the sidebar collapsing and the tab style, with no script measuring.
  await atSize(1440, 900);
  {
    const flip = "(() => { const b = document.querySelector('button[aria-label=\"Collapse sidebar\"], button[aria-label=\"Expand sidebar\"]'); b.click(); return document.documentElement.classList.contains('sidebar-collapsed'); })()";
    assert.equal(await js(flip), true, 'the sidebar collapses');
    await delay(700);
    await centred('1440x900, sidebar collapsed');
    assert.equal(await js(flip), false, 'and opens again');
    await delay(700);
  }
  const tabStyle = v => js(`import('/static/js/layout.js').then(m => { m.setTabStyle(${JSON.stringify(v)}); return true; })`);
  await tabStyle('t3'); await delay(600);
  await centred('1440x900, T3');
  await tabStyle('t1'); await delay(600);
  await centred('1440x900, T1 again');
  // Opening a composer menu does not move the block.
  {
    const before = await measure();
    const opened = await js("(() => { const b = document.querySelector('.rd-chat-idle-layout .chat-composer-dock [aria-haspopup], .rd-chat-idle-layout .chat-composer-dock .model-select, .rd-chat-idle-layout .chat-composer-dock button[aria-expanded]'); if (!b) return false; b.click(); return true; })()");
    await delay(400);
    const after = await measure();
    if (opened && !process.env.HOME_CENTRE_MEASURE) assert.ok(Math.abs(after.top - before.top) <= 1, 'a composer menu opening does not move the block ' + JSON.stringify({ before, after }));
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true"); await delay(300);
  }
  if (process.env.HOME_CENTRE_JSON) fs.writeFileSync(process.env.HOME_CENTRE_JSON, JSON.stringify(results, null, 1));
  win.setContentSize(1600, 900); await delay(500);
  if (!process.env.HOME_CENTRE_MEASURE) console.log('PASS: Home: the heading and the cards sit in the middle of the page, equal room above and below; too tall, they scroll from a plain margin');
};
