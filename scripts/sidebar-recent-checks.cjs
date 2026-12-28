// The sidebar's Recent chats and their menu (2026-12-09; static/js/sidebarNav.js, sidebarRecent.js, chatRowActions.js).
// Run with `ui-smoke.cjs --sidebar-recent-only`; the full run includes it in part 1. Pictures go to SIDEBAR_RECENT_SHOTS
// (default data/ui-review/sidebar-recent).
//
// A stand-in backend answers /api/sessions (and one chat's routes) while demoState.sidebarRecent is set. The chats' times are
// worked out in the page, in the page's own time zone, so the window's edges are exact wherever the run happens.
// Checked, desktop, Night and Light:
//   window    today and the two days before, from local midnight: a chat 30 s after it is in, one 30 s before it is not;
//             newest first by family; a child under its parent with its fold; a Forge chat tagged; the same in two far
//             apart time zones (Kiritimati, UTC+14, and Pago Pago, UTC-11), against an answer worked out here from each
//             zone's own calendar dates (Intl), not by the app's rule
//   cap       seven rows, then "N more in Chats", which opens the Chats popout
//   empty     nothing in three days: the quiet line, the section kept
//   menu      right-click opens the house menu at the pointer with the chat actions; Escape and a click outside close it with
//             focus back on the row; Shift+F10 and the menu key open it once, under the row, focus on its first item, arrows move;
//             it is no-drag in the desktop app; Star, Rename (Enter saves, focus back; a nested field keeps its indent),
//             Move to Project, Open, Delete (asks first; focus to the next row, the one before, or the empty line)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function backend({ state, fixture }) {
  const send = (res, value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); return true; };
  // A write's answer, once its body is in. serve() itself answers at once whether the route is its own, as every stand-in does.
  const write = async (req, res, id, kind) => {
    let body = ''; for await (const chunk of req) body += chunk;
    const parsed = body ? JSON.parse(body) : {};
    const data = state.sidebarRecent, chat = data?.chats[id];
    if (!chat) return send(res, { detail: 'Not found' }, 404);
    data.log.push({ method: req.method, path: `/api/sessions/${id}${kind ? `/${kind}` : ''}`, body: parsed });
    if (kind === 'star') { chat.starred = !!parsed.starred; return send(res, { ok: true }); }
    if (kind === 'project') { chat.project_id = parsed.project_id; return send(res, { ok: true }); }
    if (req.method === 'PATCH') { if (parsed.title) chat.title = parsed.title; return send(res, chat); }
    delete data.chats[id];
    return send(res, { trashed: [id], removed: [] });
  };
  return {
    start(chats) { state.sidebarRecent = { chats: Object.fromEntries(chats.map(c => [c.id, { parent_id: null, root_id: null, model_endpoint_id: 'm1', ...c }])), log: [] }; },
    stop() { delete state.sidebarRecent; },
    log: () => state.sidebarRecent?.log || [],
    serve(url, req, res) {
      const data = state.sidebarRecent;
      if (!data) return false;
      if (url.pathname === '/api/sessions' && req.method === 'GET' && !url.searchParams.get('agent_id')) return send(res, Object.values(data.chats));
      if (url.pathname === '/api/projects' && req.method === 'GET') return send(res, [{ id: 'p1', name: 'Launch' }, { id: 'p2', name: 'Research' }]);
      const parts = url.pathname.split('/'), id = parts[3];
      if (parts[1] !== 'api' || parts[2] !== 'sessions' || !data.chats[id]) return false;
      if (parts.length === 4 && req.method === 'GET') return send(res, { ...data.chats[id], permission_mode: 'base', messages: [] });
      if ((parts.length === 4 && ['PATCH', 'DELETE'].includes(req.method)) || (parts.length === 5 && ['star', 'project'].includes(parts[4]) && req.method === 'POST')) {
        write(req, res, id, parts[4] || '').catch(error => send(res, { detail: String(error) }, 500));
        return true;
      }
      // A chat's other reads (its family, its rail): answered as the demo's first chat's.
      if (req.method === 'GET') return send(res, fixture(new URL(url.pathname.replace(`/api/sessions/${id}`, '/api/sessions/s1') + url.search, url)) ?? {});
      return false;
    },
  };
}

module.exports = async ({ js, win, waitFor, delay, navigate, recent, root }) => {
  const folder = process.env.SIDEBAR_RECENT_SHOTS || path.join(root, 'data', 'ui-review', 'sidebar-recent');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const shot = async name => { await delay(350); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const cdp = (method, params) => win.webContents.debugger.sendCommand(method, params);
  const key = async (name, code, vk, modifiers = 0) => {
    const base = { key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };
  const mouse = async (x, y, button = 'left') => { for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button, clickCount: 1 }); };
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const ROW = id => `#sidebar .rd-chats-recent .rd-chat-row[data-session-id="${id}"]`;
  const recentIds = () => js("[...document.querySelectorAll('#sidebar .rd-chats-recent .rd-chat-row')].filter(r => r.getClientRects().length).map(r => r.dataset.sessionId)");
  const center = selector => js(`(() => { const r = document.querySelector(${q(selector)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), b: r.bottom, l: r.left }; })()`);
  const menuLabels = () => js("[...document.querySelectorAll('.rd-conversation-menu .rd-conversation-menu-item')].map(b => b.lastElementChild.textContent.trim())");
  const pick = label => js(`(() => { const b = [...document.querySelectorAll('.rd-conversation-menu .rd-conversation-menu-item')].find(b => b.lastElementChild.textContent.trim() === ${q(label)}); b.click(); return true; })()`);
  const until = async (test, label) => { for (let i = 0; i < 40; i++) { if (test()) return; await delay(100); } assert.fail(label); };
  const reload = async () => { await js("document.dispatchEvent(new CustomEvent('kairos:chat-session')), true"); await delay(450); };
  // The chats, timed in the page's clock and zone: (days back, hour, minute, second) in local time, or seconds ago.
  const seed = async (spec, extra = []) => {
    const stamps = await js(`(() => { const d = new Date(), at = (back, h, m, s) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - back, h, m, s).getTime() / 1000;
      const now = Date.now() / 1000; return ${q(spec)}.map(([id, when]) => [id, Array.isArray(when) ? at(...when) : now - when]); })()`);
    const base = { r1: 'Quarterly plan', r2: 'Venue shortlist', r3: 'Budget draft', r4: 'Edge of the window', r5: 'Just too old', r6: 'Forge build' };
    recent.start([...stamps.map(([id, at]) => ({ id, title: base[id] || id, created_at: at - 60, updated_at: at,
      ...(id === 'r2' ? { parent_id: 'r1', root_id: 'r1' } : {}), ...(id === 'r6' ? { is_forge: true } : {}) })), ...extra]);
  };
  const SPEC = [['r1', 120], ['r2', [1, 12, 0, 0]], ['r3', [1, 9, 0, 0]], ['r4', [2, 0, 0, 30]], ['r5', [3, 23, 59, 30]], ['r6', 600]];

  try {
    win.setContentSize(1440, 900); await delay(400);
    await setTheme('night');
    await js("localStorage.setItem('kairos:chat-family-folded', '[]')");
    await seed(SPEC);
    await navigate('home');
    await reload();

    // -- the window -------------------------------------------------------------------------------------------------
    await waitFor(`!!document.querySelector(${q(ROW('r1'))})`);
    assert.equal(await js("document.querySelector('#sidebar .rd-chats-recent .nav-group-label').textContent"), 'Recent', 'the section is Recent');
    assert.ok(await js("!document.querySelector('#sidebar .rd-chats-today')"), 'no Today section any more');
    assert.deepEqual(await recentIds(), ['r1', 'r2', 'r6', 'r3', 'r4'], 'newest family first; 30 s after the midnight two days back is in, 30 s before it is out');
    assert.ok(await js(`document.querySelector(${q(ROW('r2'))}).classList.contains('is-nested-chat') && !!document.querySelector('#sidebar .rd-chats-recent [data-for="r1"]')`),
      'the child sits under its parent, with the fold on the parent');
    assert.ok(await js(`!!document.querySelector(${q(ROW('r6') + ' .rd-forge-tag')})`), 'a Forge chat carries its tag');
    assert.ok(await js("document.querySelector('#sidebar .rd-chats-more').hidden && document.querySelector('#sidebar .rd-chats-empty').hidden"), 'no link and no empty line');
    // Far-apart zones. Chats every 11 hours back from now (one set of instants for every zone); which ones are recent is
    // worked out here from each zone's calendar dates: the chat's local date is today's or one of the two before it.
    const instants = Array.from({ length: 8 }, (_, k) => [`z${k}`, Date.now() / 1000 - k * 11 * 3600 - 30]);
    const dayNumber = (seconds, zone) => { const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(new Date(seconds * 1000)).split('-').map(Number); return Date.UTC(y, m - 1, d) / 864e5; };
    const shownSets = [];
    for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      recent.start([]); await reload();
      await waitFor("!document.querySelector('#sidebar .rd-chats-empty').hidden");   // cleared, so the next list is a fresh draw
      await cdp('Emulation.setTimezoneOverride', { timezoneId: zone });
      try {
        assert.equal(await js('Intl.DateTimeFormat().resolvedOptions().timeZone'), zone, `${zone} is in force`);
        const today = dayNumber(Date.now() / 1000, zone);
        const expected = instants.filter(([, at]) => today - dayNumber(at, zone) <= 2).map(([id]) => id);
        recent.start(instants.map(([id, at]) => ({ id, title: id, created_at: at, updated_at: at }))); await reload();
        await waitFor(`JSON.stringify([...document.querySelectorAll('#sidebar .rd-chats-recent .rd-chat-row')].filter(r => r.getClientRects().length).map(r => r.dataset.sessionId)) === ${q(JSON.stringify(expected))}`)
          .catch(async error => { throw new Error(`${zone}: expected ${expected}, drawn ${await recentIds()}. ${error.message}`); });
        shownSets.push(expected.join());
      } finally { await cdp('Emulation.setTimezoneOverride', { timezoneId: '' }); }
    }
    console.log('sidebar Recent by zone (Kiritimati | Pago Pago): ' + shownSets.join(' | '));
    await seed(SPEC); await reload();
    await waitFor(`!!document.querySelector(${q(ROW('r4'))})`);

    // -- the menu, from the mouse ------------------------------------------------------------------------------------
    for (const [mode, look] of [['night', 'night'], ['default', 'light']]) {
      await setTheme(mode);
      const at = await center(ROW('r3'));
      await mouse(at.x, at.y, 'right');
      await waitFor("!!document.querySelector('.rd-conversation-menu')");
      const labels = await menuLabels();
      const newWindow = await js("typeof window.jarvis?.openChatWindow === 'function'");
      assert.deepEqual(labels.filter(l => l !== 'Open side by side'), ['Open', ...(newWindow ? ['Open in new window'] : []), 'Rename', 'Star', 'Move to Project', 'Archive', 'Delete'], `${look}: the chat actions: ${labels}`);
      const menuBox = await js("(() => { const m = document.querySelector('.rd-conversation-menu'); const r = m.getBoundingClientRect(); return { l: r.left, t: r.top, cls: m.className, role: m.getAttribute('role'), region: getComputedStyle(m).getPropertyValue('-webkit-app-region'), bg: getComputedStyle(m).backgroundColor }; })()");
      assert.ok(Math.abs(menuBox.l - at.x) <= 2 && Math.abs(menuBox.t - at.y) <= 2, `${look}: the menu opens at the pointer: ${JSON.stringify([menuBox, at])}`);
      assert.ok(menuBox.cls.includes('rd-menu') && menuBox.role === 'menu', `${look}: the house menu: ${menuBox.cls}`);
      assert.ok(menuBox.bg !== 'rgba(0, 0, 0, 0)', `${look}: the menu is styled (a surface, not a bare strip): ${menuBox.bg}`);
      if (await js("document.documentElement.classList.contains('electron-shell')")) assert.equal(menuBox.region, 'no-drag', `${look}: the menu is no-drag`);
      assert.ok(await js("document.activeElement?.classList.contains('rd-conversation-menu-item')"), `${look}: focus is on the menu's first item`);
      await shot(`sidebar-recent-menu-${look}`);
      await key('Escape', 'Escape', 27);
      await waitFor("!document.querySelector('.rd-conversation-menu')");
      assert.ok(await js(`document.activeElement === document.querySelector(${q(ROW('r3'))})`), `${look}: Escape closes it and focus is back on the row`);
    }
    // A click outside closes it.
    let at = await center(ROW('r4'));
    await mouse(at.x, at.y, 'right');
    await waitFor("!!document.querySelector('.rd-conversation-menu')");
    await mouse(900, 450);
    await waitFor("!document.querySelector('.rd-conversation-menu')");

    // -- the menu, from the keyboard ---------------------------------------------------------------------------------
    for (const [name, code, vk, modifiers] of [['F10', 'F10', 121, 8], ['ContextMenu', 'ContextMenu', 93, 0]]) {
      await js(`document.querySelector(${q(ROW('r3'))}).focus(), true`);
      await key(name, code, vk, modifiers);
      await waitFor("!!document.querySelector('.rd-conversation-menu')");
      await js("document.querySelector('.rd-conversation-menu').dataset.first = '1', true");
      await delay(250);   // a contextmenu event Chromium sends after the key must not open the menu again or move it
      assert.equal(await js("document.querySelector('.rd-conversation-menu')?.dataset.first"), '1', `${name}: the same menu, opened once`);
      const row = await center(ROW('r3'));
      const placed = await js("document.querySelector('.rd-conversation-menu').getBoundingClientRect().top");
      assert.ok(Math.abs(placed - (row.b + 4)) <= 2, `${name}: it opens under the row: ${placed} vs ${row.b}`);
      assert.equal(await js("document.activeElement?.lastElementChild?.textContent.trim()"), 'Open', `${name}: focus on the first item`);
      await key('ArrowDown', 'ArrowDown', 40);
      assert.notEqual(await js("document.activeElement?.lastElementChild?.textContent.trim()"), 'Open', `${name}: ArrowDown moves`);
      await key('Escape', 'Escape', 27);
      await waitFor("!document.querySelector('.rd-conversation-menu')");
      assert.ok(await js(`document.activeElement === document.querySelector(${q(ROW('r3'))})`), `${name}: Escape gives focus back to the row`);
    }

    // -- the actions -------------------------------------------------------------------------------------------------
    const openMenu = async id => {
      const p = await center(ROW(id));
      const hit = await js(`(() => { const n = document.elementFromPoint(${p.x}, ${p.y}); return n ? n.tagName + '.' + n.className + ' in ' + (n.closest('[id]')?.id || '') : 'nothing'; })()`);
      await mouse(p.x, p.y, 'right');
      await waitFor("!!document.querySelector('.rd-conversation-menu')").catch(error => { throw new Error(`No menu for ${id}; at its centre: ${hit}. ${error.message}`); });
    };
    // The menu key's own contextmenu does not always reach the row: when the menu has already taken focus it lands there.
    // A right-click straight after must still open the menu (it did not, now and then, in a full part 1 run: "No menu for
    // r3", 2026-12-09). Here the key comes as a page event, so no echo follows at all, and the click is well inside 500 ms.
    await js(`(() => { const row = document.querySelector(${q(ROW('r3'))}); row.focus(); row.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true })); return true; })()`);
    await waitFor("!!document.querySelector('.rd-conversation-menu')");
    await key('Escape', 'Escape', 27);
    await waitFor("!document.querySelector('.rd-conversation-menu')");
    await openMenu('r3');
    await key('Escape', 'Escape', 27);
    await waitFor("!document.querySelector('.rd-conversation-menu')");
    await openMenu('r3'); await pick('Star');
    await waitFor(`document.querySelector(${q(ROW('r3'))})?.textContent.includes('★')`);
    assert.ok(recent.log().some(w => w.path === '/api/sessions/r3/star' && w.body.starred === true), 'Star posts the star');
    await openMenu('r3');
    assert.ok((await menuLabels()).includes('Unstar'), 'a starred chat offers Unstar');
    await key('Escape', 'Escape', 27); await waitFor("!document.querySelector('.rd-conversation-menu')");

    await openMenu('r3'); await pick('Rename');
    await waitFor("document.activeElement?.classList.contains('session-rename-input') && !!document.activeElement.closest('#sidebar .rd-chats-recent')");
    await js("(() => { const i = document.activeElement; i.value = 'Budget, final'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()");
    await waitFor(`document.querySelector(${q(ROW('r3'))})?.textContent.includes('Budget, final') && !document.querySelector('#sidebar .session-rename-input')`);
    assert.ok(recent.log().some(w => w.method === 'PATCH' && w.path === '/api/sessions/r3' && w.body.title === 'Budget, final'), 'Rename saves the title');
    assert.ok(await js(`document.activeElement === document.querySelector(${q(ROW('r3'))})`), 'focus is back on the renamed row');

    await openMenu('r4'); await pick('Move to Project');
    await waitFor("[...document.querySelectorAll('.rd-conversation-menu-item')].some(b => b.textContent.includes('Research'))");
    assert.deepEqual(await menuLabels(), ['No Project', 'Launch', 'Research'], 'the projects to move it to');
    await pick('Research');
    await waitFor("!document.querySelector('.rd-conversation-menu')");
    await until(() => recent.log().some(w => w.path === '/api/sessions/r4/project' && w.body.project_id === 'p2'), 'Move to Project posts the project');

    await openMenu('r3'); await pick('Open');
    await waitFor("document.querySelector('#chat-messages')?.dataset.sessionId === 'r3'");
    await waitFor("!document.documentElement.classList.contains('tab-transition') && !document.documentElement.classList.contains('tab-fade')");   // the tab's fade
    // Open side by side is offered for another chat, never for the chat on screen.
    await openMenu('r3');
    assert.ok(!(await menuLabels()).includes('Open side by side'), 'no side by side for the chat on screen');
    await key('Escape', 'Escape', 27); await waitFor("!document.querySelector('.rd-conversation-menu')");
    await openMenu('r1');
    assert.ok((await menuLabels()).includes('Open side by side'), 'side by side for another chat');
    await key('Escape', 'Escape', 27); await waitFor("!document.querySelector('.rd-conversation-menu')");

    // Rename in a nested row: the field keeps the row's indent (and width), and Escape puts the row back.
    const childRow = await js(`(() => { const r = document.querySelector(${q(ROW('r2'))}).getBoundingClientRect(); return { l: r.left, w: r.width }; })()`);
    await openMenu('r2'); await pick('Rename');
    await waitFor("document.activeElement?.classList.contains('session-rename-input')");
    const field = await js("(() => { const r = document.activeElement.getBoundingClientRect(); return { l: r.left, w: r.width }; })()");
    assert.ok(Math.abs(field.l - childRow.l) <= 1 && Math.abs(field.w - childRow.w) <= 1, 'the rename field keeps the indent of the child row: ' + JSON.stringify([field, childRow]));
    await key('Escape', 'Escape', 27);
    await waitFor(`!document.querySelector('#sidebar .session-rename-input') && document.activeElement === document.querySelector(${q(ROW('r2'))})`);

    // Delete asks first; focus then goes to the next row, or the one before when it was the last.
    const deleteVia = async id => {
      await openMenu(id); await pick('Delete');
      await waitFor("!!document.querySelector('.confirm-panel')");
      const ask = await js("document.querySelector('.confirm-panel').textContent");
      assert.ok(ask.includes('Recently deleted'), 'Delete asks first and says where it goes: ' + ask);
      await js("[...document.querySelectorAll('.confirm-panel button')].find(b => b.textContent === 'Delete chat').click(), true");
      await waitFor(`!document.querySelector(${q(ROW(id))})`);
      assert.ok(recent.log().some(w => w.method === 'DELETE' && w.path === `/api/sessions/${id}`), `Delete deletes ${id}`);
      await js("document.querySelectorAll('.toast').forEach(n => n.remove()), true");
    };
    const focused = () => js("(() => { const a = document.activeElement; return a?.dataset?.sessionId || a?.className || a?.tagName; })()");
    assert.deepEqual(await recentIds(), ['r1', 'r2', 'r6', 'r3', 'r4']);
    await deleteVia('r4');   // the last row
    await waitFor(`document.activeElement === document.querySelector(${q(ROW('r3'))})`).catch(async () => assert.fail('after deleting the last row focus is on the one before: ' + await focused()));
    await deleteVia('r6');   // a middle row
    await waitFor(`document.activeElement === document.querySelector(${q(ROW('r3'))})`).catch(async () => assert.fail('after deleting a middle row focus is on the next: ' + await focused()));

    // -- the cap and the empty line ----------------------------------------------------------------------------------
    await navigate('home');
    const many = Array.from({ length: 12 }, (_, i) => [`m${i}`, 60 * (i + 1)]);
    await seed(many); await reload();
    await waitFor("!document.querySelector('#sidebar .rd-chats-more').hidden");
    assert.ok(await js("(() => { const r = document.querySelector('#sidebar .rd-chats-more').getBoundingClientRect(), nav = document.getElementById('nav').getBoundingClientRect(); return r.bottom <= nav.bottom + 1; })()"),
      'at 1440 x 900 the link shows without scrolling the sidebar');
    assert.equal((await recentIds()).length, 7, 'seven rows');
    assert.equal(await js("document.querySelector('#sidebar .rd-chats-more').textContent"), '5 more in Chats');
    await js("document.querySelector('#sidebar .rd-chats-more').click(), true");
    await waitFor("!!document.querySelector('#rd-history.is-on')");
    await shot('sidebar-recent-more-open');
    await delay(300);
    const more = await center('#sidebar .rd-chats-more');
    await mouse(more.x, more.y);
    await delay(500);
    assert.ok(await js("!!document.querySelector('#rd-history.is-on')"), 'the link leaves an open Chats popout open');
    await key('Escape', 'Escape', 27);
    await waitFor("!document.querySelector('#rd-history.is-on')");

    // The last recent chat deleted: focus goes to the empty line, not the page.
    await seed([['r1', 120], ['r5', [3, 23, 59, 30]]]); await reload();
    await waitFor(`!!document.querySelector(${q(ROW('r1'))})`);
    recent.start([{ id: 'r1', title: 'Quarterly plan', created_at: Date.now() / 1000 - 300, updated_at: Date.now() / 1000 - 120 }]); await reload();
    await waitFor(`!!document.querySelector(${q(ROW('r1'))})`);
    await openMenu('r1'); await pick('Delete');
    await waitFor("!!document.querySelector('.confirm-panel')");
    await js("[...document.querySelectorAll('.confirm-panel button')].find(b => b.textContent === 'Delete chat').click(), true");
    await waitFor("!document.querySelector('#sidebar .rd-chats-empty').hidden");
    await waitFor("document.activeElement === document.querySelector('#sidebar .rd-chats-empty')").catch(async () => assert.fail('with none left focus is on the empty line: ' + await focused()));
    await js("document.querySelectorAll('.toast').forEach(n => n.remove()), true");

    await seed([['r5', [3, 23, 59, 30]]]); await reload();
    await waitFor("!document.querySelector('#sidebar .rd-chats-empty').hidden");
    assert.equal(await js("document.querySelector('#sidebar .rd-chats-empty').textContent"), 'No chats in the past 3 days.');
    assert.deepEqual(await recentIds(), [], 'nothing older than the window');
    assert.ok(await js("!document.querySelector('#sidebar .rd-chats-recent').hidden"), 'the section stays, with its line');
    await shot('sidebar-recent-empty');
    const copy = await js("document.querySelector('#sidebar .rd-chats-recent').textContent + document.querySelector('#sidebar .rd-chats-more').textContent");
    assert.ok(!copy.includes('—'), 'no em dashes in its words');
  } finally {
    await cdp('Emulation.setTimezoneOverride', { timezoneId: '' }).catch(() => {});
    recent.stop();
    await js("document.querySelectorAll('.rd-conversation-menu, .confirm-panel').forEach(n => n.remove()), document.dispatchEvent(new CustomEvent('kairos:chat-session')), true").catch(() => {});
    await setTheme(startTheme);
  }
  console.log('PASS: sidebar Recent (the three-day window from local midnight in three zones, family nesting, the cap and its link, the empty line, the chat menu by mouse and keyboard in Night and Light, Star, Rename, Move to Project, Open, Delete).');
};

module.exports.backend = backend;
