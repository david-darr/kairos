// Kip (the front desk) on its one page (redesigned 2026-12-04; before that, round 2 fix pass 2026-11-17): the companion layout. ONE header with ONE face,
// ONE name (the face and name centred under the header, the header is the window's top bar), no hero switch; Kip's own Chat is the page and Tasks, Make, Inbox, Routines and Access are sections that open from More and
// come back with "Back to chat". Never two faces, two names or two Chat surfaces. The row, the panel and the phone are in bots-kip-checks.cjs.
// Run: node scripts/run-electron-test.cjs scripts/ui-smoke.cjs --bots-fdpage-only
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

module.exports = async ({ js, waitFor, delay, navigate, win, capture, demoState, base }) => {
  const call = (route, method = 'GET', body) => js(`fetch(${JSON.stringify(route)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' },
    body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  // The page before the 2.4.0 design (host feature kip_page off); the designed page is bots-kippage-checks.cjs.
  const restore = await isolateBotsCheck({ js, demoState }, { oldPages: true, botsFdBot: undefined, hostFeatures: { ...(demoState.hostFeatures || {}), kip_page: false }, botsFdWork: { tasks: [], up_next: [], coming_up: [], watch: { state: 'idle', last_check_at: null, last_result: '' }, log: [] } });
  const visible = selector => js(`[...document.querySelectorAll(${JSON.stringify(selector)})].filter(n => n.getClientRects().length && getComputedStyle(n).visibility !== 'hidden').length`);
  // A section opens from More (Chat comes back with "Back to chat").
  const go = async id => {
    if (id === 'chat') { await js("document.querySelector('.kc-back').click()"); return; }
    await js("document.querySelector('.bots-hero-more').click()");
    await waitFor("!!document.querySelector('[role=menu] [role=menuitem]')");
    await js(`[...document.querySelectorAll('[role=menu] [role=menuitem]')].find(n => n.textContent.trim().startsWith(${JSON.stringify(id[0].toUpperCase() + id.slice(1))})).click()`);
  };
  try {
    demoState.botsLive = true;
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    const ensured = await call('/api/front-desk/ensure', 'POST', {});
    assert.equal(ensured.status, 200);
    const bot = ensured.body.agent;
    // The Today panel's read has no fixture lane; answer it here so the page runs clean.
    await js(`(() => { const real = window.fetch.bind(window); window.fetch = (input, init) => String(input?.url || input).includes('/api/front-desk/today')
      ? Promise.resolve(new Response(JSON.stringify({ date_label: 'Monday', sections: [], tabs: [] }), { headers: { 'Content-Type': 'application/json' } })) : real(input, init); return true; })()`);
    await js("import('/static/js/kipCompanion.js').then(m => m.refreshCompanion()).then(() => true)");
    await navigate('botsShell', { agentId: bot.id });
    await waitFor(`!!document.querySelector('.bots-shell.is-frontdesk.is-companion[data-agent-id="${bot.id}"] #chat-input')`, 8000);

    // One header, no switch, one face, one name.
    assert.equal(await visible('.kc-head'), 1, 'one header');
    assert.equal(await visible('.kc-hero, .bots-topbar, .bots-hero'), 0, 'and no second one');
    assert.equal(await visible('.kc-name'), 1, 'one name');
    assert.equal(await js("document.querySelectorAll('.bots-sections-switch, .fd-tabs, .fd-header, .fd-identity').length"), 0, 'the front desk draws no switch, header or tab bar of its own on this page');
    assert.equal(await js("document.querySelectorAll('.bots-shell kairos-mascot').length"), 1, 'one live face on the page (the header)');
    assert.equal(await visible('.bots-convos'), 0, 'no thread column for the front desk');
    await capture('desktop-bots-page-kip');

    // Each page opens from More, and Back to chat returns.
    assert.equal(await visible('.fd-page-chat #chat-input'), 1, 'Chat: the front desk conversation');
    await go('tasks');
    await waitFor("document.querySelector('.fd-page-tasks') && !document.querySelector('.fd-page-tasks').hidden && document.querySelector('.fd-page-chat').hidden");
    assert.equal(await js("document.querySelector('.fd-page-tasks').id"), 'bots-sec-tasks');
    await go('make');
    await waitFor("!document.querySelector('.fd-page-make').hidden && document.querySelector('.fd-page-tasks').hidden");
    assert.ok(await js("document.querySelector('.kc-sectionbar').getBoundingClientRect().top >= document.querySelector('.kc-head').getBoundingClientRect().bottom - 1"), 'away from the chat the header takes its own row, above the section bar');
    await go('inbox');
    await waitFor("!!document.querySelector('.bots-inbox')");
    await go('routines');
    await waitFor("!!document.querySelector('.bots-routines-page')");
    await go('access');
    await waitFor("!!document.querySelector('.bots-access .bots-approvals-switch, .bots-access .bots-grow')");
    await go('chat');
    await waitFor("!document.querySelector('.fd-page-chat').hidden && document.querySelector('.fd-page-make').hidden");
    assert.equal(await visible('.kc-head'), 1, 'back on the chat the header is there');
    assert.equal(await visible('.fd-page-chat #chat-input'), 1, 'back on Chat the prompt bar is there');
    // The menu is still reachable, and Call is enabled once Kip's chat is up.
    assert.equal(await visible('.bots-hero-more'), 1);
    await waitFor("document.querySelector('.bots-hero-call').disabled === false");
    assert.equal(await js("document.querySelector('.bots-hero-call').disabled"), false, 'Kip can be called, so Call is enabled once its chat is up');
    assert.ok(await js("document.querySelector('.fd-page-chat .bots-composer').getBoundingClientRect().bottom > innerHeight - 140"), 'the composer sits at the bottom of the section');

    // A phone: the page's own layout, the header inside the window, the first message clear of it, the prompt bar on screen.
    await win.setContentSize(390, 844); await delay(500);
    assert.deepEqual(await js("(() => { const s = document.querySelector('.kc-head').getBoundingClientRect(); return [s.left >= 0, s.right <= innerWidth + 1, [...document.querySelectorAll('.kc-head > button')].filter(b => b.getClientRects().length).every(b => b.getBoundingClientRect().right <= innerWidth)]; })()"), [true, true, true], 'the header fits at 390px');
    assert.ok(await js("(() => { const who = document.querySelector('.kc-who').getBoundingClientRect(), head = document.querySelector('.kc-head').getBoundingClientRect(), log = document.querySelector('.fd-page-chat .bots-log').getBoundingClientRect(); return who.top >= head.bottom - 1 && log.top >= who.bottom - 1; })()"), 'on a phone the identity sits under the header row and the conversation starts under it');
    assert.ok(await js("(() => { const c = document.querySelector('.fd-page-chat .bots-composer').getBoundingClientRect(); return c.bottom <= innerHeight && c.top > 0; })()"), 'the composer is on screen');
    assert.ok(await js("document.documentElement.scrollWidth <= innerWidth + 1"), 'no sideways scroll');
    await capture('mobile-bots-page-kip');
    await win.setContentSize(1440, 900); await delay(400);
  } finally {
    // Leave the page before the fixtures go: Kip's chat would otherwise keep polling a conversation that no longer exists.
    await win.loadURL(base).catch(() => {});
    await waitFor("!!document.querySelector('.nc-cards')").catch(() => {});
    await restore();
  }
};
