// Kip's sidebar row, companion page and Details panel (Kip K2, K3, K4, 2026-12-04).
// Run: node scripts/run-electron-test.cjs scripts/ui-smoke.cjs --kip-only   (the same as --bots-kip-only; part 3 of the full run does it too)
//   K2: a row between Chats and Bots with Kip's face, name and state; the dot, the count, Paused; it opens Kip inside Kairos mode.
//   K3: Kip's one conversation as a companion; the prompt bar is the ordinary one; Tasks, Make, Today and the rest live behind More.
//   K4: the Details panel: what Kip can see, daily help, devices, recent activity; saves at once; Escape returns focus.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

module.exports = async ({ js, waitFor, delay, navigate, win, capture, demoState, base }) => {
  const NOW = Math.floor(Date.now() / 1000);
  const watch = () => ({ state: 'working', enabled: true, routine_id: 'kw1', revision: 3, available: true, last_check_at: NOW - 720, last_result: 'NOTHING NEW',
    morning: { on: true, time: '08:00', zone: 'UTC' }, connected: { mail: true, calendar: true } });
  const restore = await isolateBotsCheck({ js, demoState }, { botsFdBot: undefined,
    botsFdWork: { tasks: [], up_next: [], coming_up: [], watch: watch(), log: [] } });
  const call = (route, method = 'GET', body) => js(`fetch(${JSON.stringify(route)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' },
    body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  const visible = selector => js(`[...document.querySelectorAll(${JSON.stringify(selector)})].filter(n => n.getClientRects().length && getComputedStyle(n).visibility !== 'hidden').length`);
  const reread = () => js("import('/static/js/kipCompanion.js').then(m => m.refreshCompanion()).then(() => true)");
  const lane = () => demoState.botsFdBot;
  try {
    demoState.botsLive = true;
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    // The Today panel's read has no fixture lane; answer it here so the page runs clean.
    await js(`(() => { const real = window.fetch.bind(window); window.fetch = (input, init) => String(input?.url || input).includes('/api/front-desk/today')
      ? Promise.resolve(new Response(JSON.stringify({ date_label: 'Friday', sections: [{ id: 'needs', label: 'Needs you', rows: [], more: 0, empty: 'Nothing needs you right now.' }], tabs: [] }), { headers: { 'Content-Type': 'application/json' } })) : real(input, init); return true; })()`);

    // -- K2: no Kip yet, no row -------------------------------------------------------------------------------------------------
    await reread();
    assert.equal(await visible('#rd-primary .rd-kip-row'), 0, 'no row while this account has no Kip');
    const ensured = await call('/api/front-desk/ensure', 'POST', {});
    assert.equal(ensured.status, 200);
    const bot = ensured.body.agent;
    lane().last_check_at = NOW - 720;  // Kip last looked at the day 12 minutes ago
    await reread();
    await waitFor("!!document.querySelector('#rd-primary .rd-kip-row:not([hidden])')");

    // Between Chats and Bots, in keyboard order, with the name and the face as a static image (no live SVG in a list row).
    assert.deepEqual(await js("[...document.querySelectorAll('#rd-primary > .nav-item')].map(n => n.dataset.tab || n.classList.contains('rd-history-trigger') && 'chats')"),
      ['home', 'chats', 'kip', 'botsHome'], 'Home, Chats, Kip, Bots');
    assert.equal(await js("document.querySelector('.rd-kip-row .rd-kip-name').textContent"), 'Your Kip', 'a new Kip is "Your Kip" until it is named');
    assert.equal(await visible('.rd-kip-row .rd-kip-sub'), 0, 'no second line while unnamed and quiet');
    assert.equal(await js("document.querySelectorAll('.rd-kip-row kairos-mascot, .rd-kip-row svg').length"), 0, 'the face is a static image, never a live mascot');
    assert.match(await js("document.querySelector('.rd-kip-row .rd-kip-face img').getAttribute('src')"), /^data:image\/svg\+xml/);
    assert.equal(await js("Math.round(document.querySelector('.rd-kip-row .rd-kip-face .agent-avatar').getBoundingClientRect().width)"), 26, 'the face is 26 px');
    assert.equal(await js("document.querySelector('.rd-kip-row').getAttribute('aria-label')"), 'Your Kip');

    // It shows the saved name and look within one refresh of a change, with "Your Kip" as the small line once named.
    assert.equal((await call('/api/front-desk/companion', 'POST', { name: 'Juniper', look: { shape: 'squircle', color: 'ink' } })).status, 200);
    await reread();
    await waitFor("document.querySelector('.rd-kip-row .rd-kip-name').textContent === 'Juniper'");
    assert.equal(await js("document.querySelector('.rd-kip-row .rd-kip-sub').textContent"), 'Your Kip');
    assert.match(await js("document.querySelector('.rd-kip-row .agent-avatar').dataset.avatarSpec"), /"shape":"squircle"/, 'the new look is drawn');

    // A note: the gold dot and "Left you a note"; read it and both go.
    lane().unread = 1; await reread();
    await waitFor("!!document.querySelector('.rd-kip-row .rd-kip-dot')");
    assert.equal(await js("document.querySelector('.rd-kip-row .rd-kip-sub').textContent"), 'Left you a note');
    assert.equal(await js("document.querySelector('.rd-kip-row').getAttribute('aria-label')"), 'Juniper, left you a note');
    lane().unread = 0; await reread();
    await waitFor("!document.querySelector('.rd-kip-row .rd-kip-dot')");
    // What needs the person: a count, which wins over the dot.
    lane().unread = 1; lane().needs = 2; lane().status = 'needs'; await reread();
    await waitFor("document.querySelector('.rd-kip-row .rd-kip-count')?.textContent === '2'");
    assert.equal(await visible('.rd-kip-row .rd-kip-dot'), 0, 'the count replaces the dot');
    assert.equal(await js("document.querySelector('.rd-kip-row').getAttribute('aria-label')"), 'Juniper, 2 things need you', 'a screen reader hears the name and the state');
    assert.equal(await js("document.querySelector('.rd-kip-row .rd-kip-sub').textContent"), 'Needs you');
    lane().unread = 0; lane().needs = 0; lane().status = 'paused'; await reread();
    await waitFor("document.querySelector('.rd-kip-row .rd-kip-sub').textContent === 'Paused'");
    lane().status = 'idle'; await reread();
    await waitFor("document.querySelector('.rd-kip-row .rd-kip-sub').textContent === 'Your Kip'");

    // It is fixed: no tab menu, and it is not a tab to add to the top or hide.
    await js("document.querySelector('.rd-kip-row').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 160 }))");
    await delay(200);
    assert.equal(await visible('.rd-conv-menu, .rd-ctx, [role=menu]'), 0, 'no tab menu on Kip\'s row');
    assert.ok(await js("import('/static/js/layout.js').then(m => m.FIXED_TOP.includes('kip'))"), 'kip is a fixed top row');
    await capture('desktop-kip-row');

    // The rail keeps the face, with the dot on its corner.
    lane().unread = 1; await reread();
    await js("document.getElementById('sidebar-toggle').click()");
    await waitFor("document.documentElement.classList.contains('sidebar-collapsed')");
    await delay(400);
    assert.equal(await visible('.rd-kip-row .rd-kip-face'), 1, 'the rail shows Kip\'s face');
    assert.equal(await visible('.rd-kip-row .rd-kip-text'), 0, 'and no label');
    assert.equal(await visible('.rd-kip-row .rd-kip-dot'), 1, 'and the dot');
    await capture('desktop-kip-rail');
    await js("document.getElementById('sidebar-toggle').click()");
    await waitFor("!document.documentElement.classList.contains('sidebar-collapsed')");
    lane().unread = 0; await reread();

    // -- K3: the row opens Kip in Kairos mode ------------------------------------------------------------------------------------
    await js("document.querySelector('.rd-kip-row').click()");
    await waitFor(`!!document.querySelector('.bots-shell.is-companion[data-agent-id="${bot.id}"] .bots-composer-input')`, 8000);
    assert.equal(await js("document.documentElement.dataset.appMode"), 'kairos', 'Kip opens inside Kairos mode, not Bots mode');
    assert.equal(await js("document.documentElement.dataset.view"), 'kip');
    assert.ok(await js("document.querySelector('.rd-kip-row').classList.contains('active')"), 'the selection sits on Kip\'s row');
    assert.equal(await js("document.querySelector('.rd-bots-row')?.classList.contains('active')"), false, 'and not on Bots');
    // One face, one name (a pill that opens the look), one status line; no hero switch and no per-message faces.
    assert.equal(await visible('.kc-hero'), 1, 'one hero');
    assert.equal(await js("document.querySelectorAll('.kc-hero kairos-mascot, .kc-hero .agent-avatar').length"), 1, 'one live face');
    assert.equal(await js("document.querySelector('.kc-name').textContent"), 'Juniper');
    assert.match(await js("document.querySelector('.kc-status').textContent"), /^Checked your day 12 minutes ago$/);
    assert.equal(await js("document.querySelectorAll('.bots-sections-switch, .bots-hero-switch, .fd-tabs, .fd-header').length"), 0, 'no hero switch, tab bar or header of the old page');
    assert.equal(await js("document.querySelectorAll('.bots-msg-face').length > 0 ? [...document.querySelectorAll('.bots-msg-face')].filter(n => n.getClientRects().length).length : 0"), 0, 'no face on each message');
    // The header icons, in order: More, Call, Details.
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-topbar > button')].filter(b => b.getClientRects().length).map(b => b.getAttribute('aria-label'))"),
      ['More', 'Call Juniper', 'Show details'], 'the header icons');
    // The prompt bar is the ordinary one: the same composer the bot pages use, not a companion composer.
    assert.equal(await visible('.fd-page-chat .bots-composer .bots-composer-input'), 1);
    assert.equal(await js("document.querySelectorAll('.kc-composer, .composer-companion').length"), 0, 'no second composer');
    assert.ok(await js("document.querySelector('.fd-page-chat .bots-composer').getBoundingClientRect().bottom > innerHeight - 140"), 'the composer sits at the bottom');
    await capture('desktop-kip-chat');

    // The same thread as before: Kip's main thread.
    assert.equal(await js("document.querySelector('.bots-shell').dataset.agentId"), bot.id);
    const main = (await call('/api/front-desk/companion')).body.main_thread_id;
    assert.ok(main, 'Kip has one main thread');
    assert.equal(await js("localStorage.getItem('jarvis:agent-chat:' + document.querySelector('.bots-shell').dataset.agentId)"), main, 'the page opened that thread');

    // Bots still lists Kip, and its card opens the same page.
    await navigate('botsShell', { agentId: bot.id });
    await waitFor("document.documentElement.dataset.view === 'kip' && !!document.querySelector('.bots-shell.is-companion .bots-composer-input')", 8000);
    assert.equal(await js("document.documentElement.dataset.appMode"), 'kairos', 'a link to the bot page lands on the same Kip page');

    // More: Tasks, Make, Today, Inbox, Routines, Access, then the settings.
    const more = async () => { await js("document.querySelector('.bots-hero-more').click()"); await waitFor("!!document.querySelector('.bots-menu [role=menuitem]')"); };
    await more();
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-menu [role=menuitem]')].slice(0, 6).map(n => n.textContent.trim())"),
      ['Tasks', 'Make', 'Today', 'Inbox', 'Routines', 'Access']);
    await js("[...document.querySelectorAll('.bots-menu [role=menuitem]')].find(n => n.textContent.trim() === 'Tasks').click()");
    await waitFor("!!document.querySelector('.fd-page-tasks') && !document.querySelector('.fd-page-tasks').hidden && document.querySelector('.fd-page-chat').hidden");
    assert.equal(await visible('.kc-sectionbar'), 1, 'a way back to the chat');
    assert.equal(await js("document.querySelector('.kc-section-title').textContent"), 'Tasks');
    await js("document.querySelector('.kc-back').click()");
    await waitFor("!document.querySelector('.fd-page-chat').hidden && document.querySelector('.kc-sectionbar').hidden");
    await more();
    await js("[...document.querySelectorAll('.bots-menu [role=menuitem]')].find(n => n.textContent.trim() === 'Today').click()");
    await waitFor("document.querySelector('#kc-panel[data-mode=today]') && !document.querySelector('#kc-panel').hidden && !!document.querySelector('#kc-panel .fd-today-section')");
    assert.match(await js("document.querySelector('#kc-panel').textContent"), /Needs you[\s\S]*Nothing needs you right now/, 'the brief is reachable from More');
    await js("document.querySelector('#kc-panel .kc-panel-close').click()");
    await waitFor("document.querySelector('#kc-panel').hidden");

    // Clicking the face opens its look (the identity page of its settings).
    await js("document.querySelector('.kc-face').click()");
    await waitFor("!!document.querySelector('#bots-panel') && !document.querySelector('#bots-panel').hidden", 6000);
    await js("document.querySelector('#bots-panel [aria-label=\"Close panel\"]').click()");
    await waitFor("!document.querySelector('#bots-panel') || document.querySelector('#bots-panel').hidden || !document.querySelector('.bots-shell').classList.contains('has-panel')", 4000);

    // -- K4: the Details panel ---------------------------------------------------------------------------------------------------
    lane().panel = {
      active_at: NOW - 720,
      accounts: [{ provider: 'google', id: 'g1', address: 'ada@example.com', error: null, read: { mail: true, calendar: true, files: true } },
        { provider: 'microsoft', id: 'm1', address: 'ada@school.example', error: null, read: { mail: true, calendar: false, files: false } }],
      quiet: { enabled: true, start: '22:00', end: '07:00' },
      devices: [{ id: 'this-computer', kind: 'computer', name: 'Ada\'s PC', current: true, access: false }, { id: 'p1', kind: 'phone', name: 'Ada\'s iPhone', current: false, last_seen_at: NOW - 3 * 3600 }],
      activity: [{ at: NOW - 600, text: 'Sorted 14 emails' }, { at: NOW - 86400 - 600, text: 'Drafted 1 reply. Saved in Kairos, not sent.' }],
    };
    await js("document.querySelector('.kc-details').click()");
    await waitFor("!!document.querySelector('#kc-panel .kc-phead') && !!document.querySelector('#kc-panel .kc-account')");
    assert.equal(await js("document.querySelector('.kc-details').getAttribute('aria-pressed')"), 'true');
    assert.equal(await js("document.querySelector('#kc-panel .kc-phead h2').textContent"), 'Juniper');
    assert.equal(await js("document.querySelector('#kc-panel .kc-phead p').textContent"), 'Active 12 minutes ago');
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .kc-two button')].map(n => n.textContent.trim())"), ['Call', 'Reach me']);
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .kc-sec-title')].map(n => n.textContent)"), ['What I can see', 'Daily help', 'Devices', 'Recent activity']);
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .kc-account')].map(a => a.querySelector('.kc-row-title').textContent + ' ' + [...a.querySelectorAll('.kc-scope.is-on')].map(c => c.textContent).join('+'))"),
      ['Google Mail+Calendar+Files', 'Microsoft 365 Mail'], 'each account and what Kip may read there');
    assert.match(await js("document.querySelector('#kc-panel').textContent"), /ada@example\.com · read only/);
    assert.match(await js("document.querySelector('#kc-panel').textContent"), /22:00 to 07:00 \(from Reach me\)/);
    assert.match(await js("document.querySelector('#kc-panel').textContent"), /Ada's iPhone[\s\S]*Paired · seen 3 hours ago/);
    assert.match(await js("document.querySelector('#kc-panel').textContent"), /Sorted 14 emails[\s\S]*Yesterday[\s\S]*Drafted 1 reply/);
    assert.equal(await js("/token|secret|refresh/i.test(document.querySelector('#kc-panel').innerHTML)"), false, 'nothing in the panel shows a token');
    assert.equal(await js("document.querySelector('#kc-panel').textContent.includes('ada@example.com') && !document.querySelector('#kc-panel').textContent.includes('another')"), true);
    await capture('desktop-kip-panel');

    // Every switch saves at once and survives a reload of the panel.
    const switchOf = label => `document.querySelector('#kc-panel [role=switch][aria-label="${label}"]')`;
    assert.equal(await js(`${switchOf('Look for ways to help')}.getAttribute('aria-checked')`), 'true');
    await js(`${switchOf('Look for ways to help')}.click()`);
    await waitFor(`${switchOf('Look for ways to help')}.getAttribute('aria-checked') === 'false'`);
    assert.equal(demoState.botsFdWork.watch.enabled, false, 'pausing saved to the routine');
    await js(`${switchOf('Look for ways to help')}.click()`);
    await waitFor(`${switchOf('Look for ways to help')}.getAttribute('aria-checked') === 'true'`);
    await js(`${switchOf('Morning note')}.click()`);
    await waitFor(`${switchOf('Morning note')}.getAttribute('aria-checked') === 'false'`);
    assert.equal(demoState.botsFdWork.watch.morning.on, false, 'the morning note is off');
    await js("(() => { const i = document.querySelector('#kc-panel .kc-time-input'); i.value = '07:30'; i.dispatchEvent(new Event('change', { bubbles: true })); })()");
    await waitFor("document.querySelector('#kc-panel .kc-time-input').value === '07:30'");
    await delay(300);
    assert.equal(demoState.botsFdWork.watch.morning.time, '07:30', 'the time was saved');
    assert.ok(lane().writes.some(w => w.body.morning_time === '07:30'));
    // Closing and reopening reads it again from the server side.
    await js("document.querySelector('#kc-panel .kc-panel-close').click()");
    await waitFor("document.querySelector('#kc-panel').hidden");
    await js("document.querySelector('.kc-details').click()");
    await waitFor("!!document.querySelector('#kc-panel .kc-time-input') && document.querySelector('#kc-panel .kc-time-input').value === '07:30'");
    assert.equal(await js(`${switchOf('Morning note')}.getAttribute('aria-checked')`), 'false', 'the switch survived');
    // Escape closes it and focus returns to the button that opened it.
    await js("document.querySelector('#kc-panel .kc-panel-close').focus()");
    win.webContents.focus();
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });  // a real key press
    await waitFor("document.querySelector('#kc-panel').hidden");
    assert.equal(await js("document.activeElement === document.querySelector('.kc-details')"), true, 'focus is back on Details');

    // -- A phone: the drawer row, the page at full width, the panel as a full sheet ---------------------------------------------------
    await win.setContentSize(390, 844); await delay(600);
    assert.equal(await js("document.querySelector('.kc-menu').getClientRects().length > 0"), true, 'the menu button is there on a phone');
    assert.ok(await js("document.documentElement.scrollWidth <= innerWidth + 1"), 'no sideways scroll');
    assert.ok(await js("[...document.querySelectorAll('.bots-topbar > button')].every(b => b.getBoundingClientRect().width >= 44 && b.getBoundingClientRect().height >= 44)"), '44 px touch targets');
    assert.ok(await js("(() => { const c = document.querySelector('.fd-page-chat .bots-composer').getBoundingClientRect(); return c.bottom <= innerHeight && c.top > 0; })()"), 'the composer is on screen');
    await capture('mobile-kip-chat');
    await js("document.querySelector('.kc-details').click()");
    await waitFor("!!document.querySelector('#kc-panel .kc-phead')");
    assert.deepEqual(await js("(() => { const r = document.querySelector('#kc-panel').getBoundingClientRect(); return [r.left, r.top, r.width >= innerWidth - 1]; })()"), [0, 0, true], 'the panel is a full sheet');
    await capture('mobile-kip-panel');
    await js("document.querySelector('#kc-panel .kc-panel-close').click()");
    await waitFor("document.querySelector('#kc-panel').hidden");
    await js("document.querySelector('.kc-menu').click()");
    await waitFor("document.documentElement.classList.contains('ms-drawer-open')");
    assert.equal(await js("document.querySelector('.ms-drawer-row[data-drawer=kip] .ms-drawer-label').textContent"), 'Juniper');
    assert.equal(await js("document.querySelector('.ms-drawer-row[data-drawer=kip]').getAttribute('aria-current')"), 'page');
    await capture('mobile-kip-drawer');
    await win.setContentSize(1440, 900); await delay(400);
  } finally {
    await win.loadURL(base).catch(() => {});
    await waitFor("!!document.querySelector('.nc-cards')").catch(() => {});
    await restore();
  }
};
