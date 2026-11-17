// Kip (the front desk) on its real page, round 2 fix pass (2026-11-17): ONE hero and ONE glass switch. Kip's own Chat, Tasks and Make are
// sections of that switch, beside Inbox, Routines and Access. Never two faces, two names or two Chat switches.
// Run: node scripts/run-electron-test.cjs scripts/ui-smoke.cjs --bots-fdpage-only
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

module.exports = async ({ js, waitFor, delay, navigate, win, capture, demoState, base }) => {
  const call = (route, method = 'GET', body) => js(`fetch(${JSON.stringify(route)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' },
    body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  const restore = await isolateBotsCheck({ js, demoState }, { botsFdBot: undefined, botsFdWork: { tasks: [], up_next: [], coming_up: [], watch: { state: 'idle', last_check_at: null, last_result: '' }, log: [] } });
  const visible = selector => js(`[...document.querySelectorAll(${JSON.stringify(selector)})].filter(n => n.getClientRects().length && getComputedStyle(n).visibility !== 'hidden').length`);
  const go = async id => {
    await js(`document.querySelector('.bots-sections-switch [data-value=${id}]').click()`);
    await waitFor(`document.querySelector('.bots-sections-switch [aria-selected=true]').dataset.value === ${JSON.stringify(id)}`);
  };
  try {
    demoState.botsLive = true;
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.dashboard-core')");
    const ensured = await call('/api/front-desk/ensure', 'POST', {});
    assert.equal(ensured.status, 200);
    const bot = ensured.body.agent;
    await js("import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");  // the sidebar mode switch is gone (round-2 shell); Bots is a mode of its own
    await waitFor("document.documentElement.dataset.appMode === 'bots'");
    // The Today panel's read has no fixture lane; answer it here so the page runs clean.
    await js(`(() => { const real = window.fetch.bind(window); window.fetch = (input, init) => String(input?.url || input).includes('/api/front-desk/today')
      ? Promise.resolve(new Response(JSON.stringify({ date_label: 'Monday', sections: [], tabs: [] }), { headers: { 'Content-Type': 'application/json' } })) : real(input, init); return true; })()`);
    await navigate('botsShell', { agentId: bot.id });
    await waitFor(`!!document.querySelector('.bots-shell.is-frontdesk[data-agent-id="${bot.id}"] .bots-composer-input')`, 8000);

    // One hero, one switch, one face, one name.
    assert.equal(await visible('.bots-hero'), 1, 'one hero');
    assert.equal(await visible('.bots-hero-name'), 1, 'one name');
    assert.equal(await visible('.bots-sections-switch'), 1, 'one glass switch');
    assert.equal(await js("document.querySelectorAll('.fd-tabs, .fd-header, .fd-identity').length"), 0, 'the front desk draws no header or tab bar of its own on this page');
    assert.equal(await js("document.querySelectorAll('.bots-shell kairos-mascot').length"), 1, 'one live face on the page (the hero)');
    assert.equal(await visible('.bots-convos'), 0, 'no thread column for the front desk');
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-sections-switch [role=tab]')].map(n => n.querySelector('.bots-glass-label').textContent)"),
      ['Chat', 'Tasks', 'Make', 'Inbox', 'Routines', 'Access'], 'Chat, Tasks and Make are sections of the one switch');
    await capture('desktop-bots-page-kip');

    // Each section works.
    assert.equal(await visible('.fd-page-chat .bots-composer-input'), 1, 'Chat: the front desk conversation');
    await go('tasks');
    await waitFor("document.querySelector('.fd-page-tasks') && !document.querySelector('.fd-page-tasks').hidden && document.querySelector('.fd-page-chat').hidden");
    assert.equal(await js("document.querySelector('.bots-sections-switch [data-value=tasks]').getAttribute('aria-controls')"), 'bots-sec-tasks');
    assert.equal(await js("document.querySelector('.fd-page-tasks').id"), 'bots-sec-tasks', 'the switch points at the front desk panel');
    await go('make');
    await waitFor("!document.querySelector('.fd-page-make').hidden && document.querySelector('.fd-page-tasks').hidden");
    assert.equal(await visible('.bots-hero'), 1, 'still one hero');
    await go('inbox');
    await waitFor("!!document.querySelector('.bots-inbox')");
    await go('routines');
    await waitFor("!!document.querySelector('.bots-routines-page')");
    await go('access');
    await waitFor("!!document.querySelector('.bots-access .bots-approvals-switch, .bots-access .bots-grow')");
    await go('chat');
    await waitFor("!document.querySelector('.fd-page-chat').hidden && document.querySelector('.fd-page-make').hidden");
    assert.equal(await visible('.fd-page-chat .bots-composer-input'), 1, 'back on Chat the composer is there');
    // Settings and the menu are still reachable, and Call is disabled with its reason when the front desk's chat cannot start one.
    assert.equal(await visible('.bots-hero-more'), 1);
    await waitFor("document.querySelector('.bots-hero-call').disabled === false");
    assert.equal(await js("document.querySelector('.bots-hero-call').disabled"), false, 'Kip can be called, so Call is enabled once its chat is up');
    assert.ok(await js("document.querySelector('.fd-page-chat .bots-composer').getBoundingClientRect().bottom > innerHeight - 140"), 'the composer sits at the bottom of the section');

    // A phone: the page's own layout, no floating-header offsets, the composer on screen and the six-segment switch inside the window.
    await win.setContentSize(390, 844); await delay(500);
    assert.deepEqual(await js("(() => { const s = document.querySelector('.bots-sections-switch').getBoundingClientRect(); return [s.left >= 0, s.right <= innerWidth + 1]; })()"), [true, true], 'the switch fits at 390px');
    assert.equal(await js("getComputedStyle(document.querySelector('.fd-body'), '::before').content"), 'none', 'no blur band over the section');
    assert.ok(await js("parseFloat(getComputedStyle(document.querySelector('.fd-page-chat .bots-log')).paddingTop) < 40"), 'no 148px offset under the hero');
    assert.ok(await js("(() => { const c = document.querySelector('.fd-page-chat .bots-composer').getBoundingClientRect(); return c.bottom <= innerHeight && c.top > 0; })()"), 'the composer is on screen');
    assert.ok(await js("document.documentElement.scrollWidth <= innerWidth + 1"), 'no sideways scroll');
    await capture('mobile-bots-page-kip');
    await win.setContentSize(1440, 900); await delay(400);
  } finally {
    // Leave the page before the fixtures go: Kip's chat would otherwise keep polling a conversation that no longer exists.
    await win.loadURL(base).catch(() => {});
    await waitFor("!!document.querySelector('.dashboard-core')").catch(() => {});
    await restore();
  }
};
