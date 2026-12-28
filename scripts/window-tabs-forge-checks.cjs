// An open Forge session under the window's tabs (window-tabs-checks.cjs calls it): the bar keeps to itself, and Forge's own
// session and file tabs, its project header, Split and the Preview's address row take real clicks. With one, five and many
// tabs in both rows, at a full window and at the narrowest one that shows the bar.
const assert = require('node:assert/strict');

module.exports = async ({ js, win, waitFor, delay, navigate, demoState, shot, settled, style }) => {
  const T = "import('/static/js/tabSwitcher.js')";
  const more = Array.from({ length: 13 }, (_, i) => `fsm${i}`);
  // What lies on top at the middle of a control, and a real press there.
  const at = selector => js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) return null; n.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = n.getBoundingClientRect(), x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2), top = document.elementFromPoint(x, y);
    return { x, y, own: n === top || n.contains(top), on: top && (top.className?.baseVal ?? top.className) + ' ' + top.textContent.slice(0, 20) }; })()`);
  const press = async (selector, label) => {
    const p = await at(selector); assert.ok(p, `${label}: ${selector} is there`);
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) { win.webContents.sendInputEvent({ type, x: p.x, y: p.y, button: 'left', clickCount: 1 }); await delay(40); }
    await delay(120);
    return p;
  };
  const tab = n => `.forge-surface-tab-group:nth-child(${n}) .forge-surface-tab`;
  const open = selector => js(`document.querySelector(${JSON.stringify(selector)}).getAttribute('aria-selected')`);
  const look = async label => {
    const found = await js(`(() => { const bar = document.querySelector('.wt-bar').getBoundingClientRect(), strip = document.querySelector('.wt-strip'), shell = document.querySelector('.forge-shell').getBoundingClientRect(), end = document.querySelector('.forge-panes').getBoundingClientRect().bottom;
      const showing = n => {   // the part that shows: what a scrolling list or conversation cuts off is not drawn anywhere
        const r = n.getBoundingClientRect(), seen = { top: r.top, bottom: r.bottom, wide: r.width };
        for (let up = n.parentElement; up; up = up.parentElement) if (getComputedStyle(up).overflowY !== 'visible') { const c = up.getBoundingClientRect(); seen.top = Math.max(seen.top, c.top); seen.bottom = Math.min(seen.bottom, c.bottom); }
        return seen; };
      const under = [...document.querySelectorAll('.forge-shell :is(button, input, a[href], summary, strong, [role=tab])')].filter(n => { const r = showing(n); return n.checkVisibility({ visibilityProperty: true }) && r.wide && r.bottom > r.top && r.bottom > bar.top && r.top < bar.bottom; });
      const covered = [...strip.querySelectorAll('.wt-tab, .wt-add')].filter(n => n.getClientRects().length).filter(n => { const r = n.getBoundingClientRect(); return !n.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); });
      return { bar: bar.height, under: under.map(n => n.className + ' ' + n.textContent.slice(0, 20)), covered: covered.length, bottom: Math.round(Math.max(shell.bottom, end) - innerHeight) }; })()`);
    assert.deepEqual(found, { bar: 40, under: [], covered: 0, bottom: 0 }, `${label}: nothing of Forge under the bar, the window's tabs on top, Forge to the window's end`);
  };
  const forgeTabs = () => js("document.querySelectorAll('.forge-surface-tab-group').length");
  const eachTab = async label => {
    const count = await forgeTabs();
    for (const n of [...new Set([1, Math.ceil(count / 2), count])]) {   // from another tab, so that a press which does nothing is seen
      if (count > 1) await js(`document.querySelector(${JSON.stringify(tab(n === 1 ? 2 : 1))}).click()`);
      const p = await press(tab(n), label);
      assert.ok(p.own, `${label}: Forge's tab ${n} of ${count} is on top (there: ${p.on})`);
      assert.equal(await open(tab(n)), 'true', `${label}: a press opens Forge's tab ${n} of ${count}`);
    }
  };
  const windowTabs = async count => {
    await js(`${T}.then(async m => { const own = m.activeTab().id; for (const t of m.tabs()) if (t.id !== own) await m.closeTab(t.id);
      for (const r of ['/notes', '/calendar', '/tasks', '/library', '/email', '/cookbook', '/tool-store', '/library/makes', '/library/vault', '/automations', '/swarm', '/bots', '/chats'].slice(0, ${count - 1})) await m.openTab(r, { background: true }); return m.tabs().length; })`)
      .then(n => assert.equal(n, count, `${count} window tabs`));
    await delay(400);
  };
  demoState.forgeApps.fs1 = { session_id: 'fs1', project_id: 'fp1', command: 'npm run dev', running: true, ready: true, port: 5173, ports: [5173], url: 'http://127.0.0.1:9/' };
  for (const [i, id] of more.entries()) demoState.forgeSessions[id] = { ...structuredClone(demoState.forgeSessions.fs1), id, title: `Water bed ${i + 1}` };
  await js(`${T}.then(m => m.openTab('/forge')).then(() => true)`); await settled();
  try {
    for (const [width, height] of [[1440, 900], [769, 420]]) {
      win.setContentSize(width, height); await delay(300);
      await navigate('home'); await navigate('forgeShell', { projectId: 'fp1', sessionId: 'fs1' });
      await waitFor("!!document.querySelector('.forge-pane .forge-transcript-layout') && !!document.querySelector('.forge-surface-tab')"); await settled(); await delay(900);
      const size = `${width} x ${height}`;
      // Forge's own row: its session alone, then with others beside it, as many as the window has tabs.
      while (await forgeTabs() > 1) { await js("document.querySelector('.forge-surface-tab-group:last-child .forge-tab-close').click()"); await delay(60); }
      for (const count of [1, 5, 14]) {
        await windowTabs(count);
        for (const id of more.slice(0, count - 1)) if (await forgeTabs() < count) { await js(`document.querySelector('.forge-session-card[data-session-id="${id}"]').click()`); await delay(150); }
        assert.equal(await forgeTabs(), count, `${size}: ${count} Forge tabs`);
        for (const t of ['t1', 't3']) {
          if (t === 't3' && count !== 5) continue;
          await style(t); await delay(300);
          const label = `Forge at ${size}, ${count} window tabs (${t})`;
          await look(label); await eachTab(label);
        }
        await style('t1'); await delay(200);
        if (count === 14) await shot(`forge-${width}-${count}`);
      }
      // The Preview with its web address row, beside the session; then closed again by its own x.
      await js("document.dispatchEvent(new Event('kairos:forge-apps'))"); await waitFor("!!document.querySelector('.forge-running-strip:not([hidden]) button')");
      await js("document.querySelector('.forge-running-strip button').click()");
      await waitFor("!!document.querySelector('.forge-preview-path')?.getClientRects().length"); await delay(300);
      await look(size + ', the web address row on'); await eachTab(size + ', the web address row on');
      await js("document.querySelector('.forge-surface-tab-group[data-surface-type=app-preview] .forge-surface-tab').click()"); await delay(200);
      const row = await press('.forge-preview-path', size);
      assert.ok(row.own && await js("document.activeElement === document.querySelector('.forge-preview-path')"), `${size}: a press lands in the web address row (there: ${row.on})`);
      await shot(`forge-${width}-address`);
      const close = '.forge-surface-tab-group[data-surface-type=app-preview] .forge-tab-close';
      await press(close, size); assert.equal(await js(`!!document.querySelector(${JSON.stringify(close)})`), false, `${size}: its x closes the Preview`);
      await look(size + ', the web address row off'); await eachTab(size + ', the web address row off');
    }
  } finally {
    delete demoState.forgeApps.fs1; for (const id of more) delete demoState.forgeSessions[id];
    win.setContentSize(1600, 900); await style('t1');
  }
  console.log('PASS: window tabs: an open Forge session starts below the bar, and its own tabs and address row take clicks');
};
