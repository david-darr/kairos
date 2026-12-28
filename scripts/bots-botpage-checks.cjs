// A bot's page, round 2 (2026-11-17): the hero, the glass switch with its four sections (Chat, Inbox, Routines, Access) and the face
// that arrives from the card. The mock's boards are "Bots list" and "Bot . Chat / Inbox / Routines / Access"
// (kairos-desktop-redesign/index.html). The chat itself and the panel host are bots-shell-checks.cjs and bots-chat-checks.cjs; this
// one covers what is new on the page, against the in-memory Bots backends:
//   - the switch slides sections 40px from the side moved toward, and the keyboard moves it
//   - Inbox: a needs card whose refusing button is first in the DOM and Tab order, nothing focused or approved on its own, and the
//     answers it sends; the Working and Done cards; "Made by" links
//   - Routines: a card per routine with its schedule sentence and ticks, the gold toggle (PATCH), a side sheet with When, What it does,
//     Asks first for, Last runs and a gold Run now (POST), Escape and focus return, and the month
//   - Access: the Approvals switch (lowering saves at once; raising goes through the desktop's own confirm, and a refusal changes
//     nothing), Model, Spend, Channels, the press-and-hold that allows outside messages (a click and a short hold do nothing), the
//     connections with their status pills, and a row for every other settings page that opens the panel on it
//   - the face flies in from the card that was pressed
// Run: node scripts/run-electron-test.cjs scripts/ui-smoke.cjs --bots-botpage-only
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');
// A held step's own words, too long for the line its card has for them.
const LONG = ['import bpy', ...Array.from({ length: 40 }, (_, i) => `bpy.data.objects['Part ${i}'].hide_render = True`), "print('done')"].join('\n');

module.exports = async ({ js, waitFor, delay, navigate, win, capture, writes, demoState, base }) => {
  const q = JSON.stringify;
  const call = (path, method, body) => js(`fetch(${q(path)}, { method: ${q(method)}, headers: { 'Content-Type': 'application/json' },
    body: ${body === undefined ? 'undefined' : q(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('missing ' + ${q(selector)}); n.click(); return true; })()`);
  const text = selector => js(`document.querySelector(${q(selector)})?.textContent || ''`);
  const errorToasts = "[...document.querySelectorAll('#toast-host .toast.error')].map(n => n.textContent)";
  const stubs = () => js(`import('/static/js/botsPanelHost.js').then(host => {
    window.__botsCalls = []; window.__botsHost = host;
    host.stubBotsModule('panel', { mountBotPanel: (el, o) => { el.innerHTML = '<div class="stub-panel"></div>'; window.__botsCalls.push(['panel', o.agentId, o.section || '', o.mode]); return () => {}; } });
    host.stubBotsModule('create', { openNewBot: () => window.__botsCalls.push(['new']) });
    return true; })`);
  const wrote = (method, re) => writes.filter(w => w.method === method && re.test(w.path));
  const section = id => `.bots-sec-${id}`;
  const goTo = async id => { await click(`.bots-sections-switch [data-value=${id}]`); await waitFor(`document.querySelector('.bots-sections-switch [aria-selected=true]').dataset.value === ${q(id)} && document.querySelector('${section(id)}').classList.contains('is-on')`); };
  const parchment = () => js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'default' }))");
  const night = () => js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'night' }))");
  const now = Math.floor(Date.now() / 1000);

  const restore = await isolateBotsCheck({ js, demoState }, { oldPages: true });
  try {
    demoState.botsLive = true;
    delete demoState.botsApprovals;
    demoState.botsAutomations = { owning: true, seed: { a: 'a1', b: 'a2' } };
    demoState.botsAttention = { items: [
      { id: 'item:approve', kind: 'approval', bot: 'a1', subject: 'Run git status in the project?', body: 'It wants to check what changed before it commits.', at: now - 120, status: 'open', actions: ['allow', 'deny'],
        parked: true, whole: [{ label: 'Command', value: LONG }] },
      { id: 'item:ask', kind: 'question', bot: 'a1', subject: 'Which account should it use?', body: 'Two accounts are connected.', at: now - 300, status: 'open', actions: ['respond'],
        questions: [{ question: 'Which account?', options: [{ label: 'Work' }, { label: 'Home' }] }] },
      { id: 'item:done', kind: 'done', bot: 'a1', subject: 'Morning brief sent at 8:00', body: 'Sent.', at: now - 7200, status: 'resolved', actions: [] },
      { id: 'item:rep1', kind: 'report', bot: 'a1', subject: 'Hourly check', body: 'Latest numbers are in.', at: now - 600, status: 'open', actions: ['reply', 'open'], runs: 4 },
      { id: 'item:rep2', kind: 'report', bot: 'a1', subject: 'Weekly roundup', body: 'A quiet week.', at: now - 90000, status: 'resolved', actions: [] },
      { id: 'item:other', kind: 'approval', bot: 'a2', subject: 'Not this bot', body: '', at: now - 60, status: 'open', actions: ['allow', 'deny'] },
    ], feed: [], events: {}, runs: {}, prefs: { 'item:rep2': { read: true, done: true } }, failNext: null, responses: [] };
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await js("localStorage.removeItem('kairos:bots-convos-open'); localStorage.removeItem('kairos:bots-last-bot'); true");
    await js("fetch('/api/agents').then(r => r.json()).then(() => true)");
    assert.equal((await call('/api/agents/a1', 'PATCH', { name: 'Scout', role: 'Watches job postings', hidden: false, enabled: true })).status, 200);
    Object.assign(demoState.botsCore.agents.find(a => a.id === 'a1'), { status: 'needs_you', needs_you: 2, status_detail: '' });
    await js("import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");  // the sidebar mode switch is gone (round-2 shell); Bots is a mode of its own
    await waitFor("document.documentElement.dataset.appMode === 'bots' && !!document.querySelector('.bots-home .bots-grid')");
    await stubs();

    // -- A face arrives from the card that was pressed ------------------------------------------------------------------------
    await js("window.__zoom = { seen: false }; new MutationObserver(list => { for (const m of list) for (const n of m.addedNodes) if (n.dataset && 'faceZoom' in n.dataset) window.__zoom.seen = true; }).observe(document.body, { childList: true }); true");
    await click('.bots-bot-card[data-agent-id=a1]');
    await waitFor("!!document.querySelector('.bots-shell[data-agent-id=a1] #chat-input')");
    // The flight starts on the next animation frame after the threads load; in a long hidden-window run that frame can come after the
    // composer is in place (2026-11-17: it failed only inside --bots-only), so wait for it rather than expect it at once.
    await waitFor("window.__zoom.seen", 2500).catch(() => {});
    assert.equal(await js("window.__zoom.seen"), true, 'a copy of the card face flew to the hero');
    await waitFor("!document.querySelector('[data-face-zoom]')", 3000);
    assert.equal(await js("getComputedStyle(document.querySelector('.bots-hero-face')).visibility"), 'visible', 'the real face is back when the flight ends');
    await waitFor("!document.querySelector('.bots-sec-chat').matches('[inert]')");

    // -- With the conversations list collapsed, the chat still has its width (2026-11-17: a collapsed, hidden list let the
    // card fall into the 0px first column, so every bot's chat was blank in David's app). -----------------------------------
    await js("localStorage.setItem('kairos:bots-convos-open', '0'); document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'botsHome' } })); true");
    await waitFor("!!document.querySelector('.bots-home .bots-bot-card[data-agent-id=a1]')");
    await click('.bots-bot-card[data-agent-id=a1]');
    await waitFor("!!document.querySelector('.bots-shell[data-agent-id=a1] .bots-chat') && document.querySelector('.bots-chatgrid').classList.contains('is-collapsed')");
    await delay(600);   // past the collapse, when the list is hidden
    assert.ok(await js("document.querySelector('.bots-convos').hidden && document.querySelector('.bots-chat').getBoundingClientRect().width > 400"),
      'a collapsed conversations list leaves the chat its width');
    await js("localStorage.removeItem('kairos:bots-convos-open'); true");

    // -- An empty main conversation is not what opens (2026-11-17, David: bot chats came up blank) --------------------------
    // The bot's main "Chat with ..." is empty while its other thread has messages: the page opens the one with messages, and
    // an empty conversation says so rather than drawing nothing.
    const mainThread = demoState.botsCore.threads.find(t => t.id === 'bots-t1'), mainCount = mainThread.message_count;
    mainThread.message_count = 0;
    try {
      await js("document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'botsHome' } })); true");
      await waitFor("!!document.querySelector('.bots-home .bots-bot-card[data-agent-id=a1]')");
      await click('.bots-bot-card[data-agent-id=a1]');
      await waitFor("document.querySelector('.bots-shell[data-agent-id=a1] .bots-chat')?.dataset.sessionId === 'bots-t2'", 6000);
    } finally {
      mainThread.message_count = mainCount;
      await js("localStorage.removeItem('jarvis:agent-chat:a1'); true");
    }
    await js("document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'botsHome' } })); true");
    await waitFor("!!document.querySelector('.bots-home .bots-bot-card[data-agent-id=a1]')");
    await click('.bots-bot-card[data-agent-id=a1]');
    await waitFor("document.querySelector('.bots-shell[data-agent-id=a1] .bots-chat')?.dataset.sessionId === 'bots-t1'", 6000);
    await waitFor("!document.querySelector('.bots-sec-chat').matches('[inert]')");

    // -- The switch -----------------------------------------------------------------------------------------------------------
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-secwrap > section')].map(n => [n.dataset.sec, n.classList.contains('is-on'), n.inert])"),
      [['chat', true, false], ['inbox', false, true], ['routines', false, true], ['access', false, true]], 'only Chat is open, the others are inert');
    await click('.bots-sections-switch [data-value=routines]');
    assert.equal(await js("document.querySelector('.bots-sec-routines').style.getPropertyValue('--from')"), '40px', 'moving right slides the new section in from 40px on the right');
    assert.equal(await js("document.querySelector('.bots-sec-chat').style.getPropertyValue('--from')"), '-40px', 'and the old one out to the left');
    await waitFor("document.querySelector('.bots-sec-routines').classList.contains('is-on') && !document.querySelector('.bots-sec-routines').inert");
    await click('.bots-sections-switch [data-value=inbox]');
    assert.equal(await js("document.querySelector('.bots-sec-inbox').style.getPropertyValue('--from')"), '-40px', 'moving left slides in from the left');
    assert.equal(await js("document.querySelector('.bots-sections-switch').style.getPropertyValue('--rd-selected')"), '1', 'the thumb is on Inbox');
    // The arrow keys move the selection and the focus.
    await js("document.querySelector('.bots-sections-switch [data-value=inbox]').focus(); true");
    await js("document.querySelector('.bots-sections-switch').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))");
    await waitFor("document.querySelector('.bots-sections-switch [aria-selected=true]').dataset.value === 'routines' && document.activeElement.dataset.value === 'routines'");
    await goTo('inbox');

    // -- Inbox ------------------------------------------------------------------------------------------------------------------
    await waitFor("document.querySelectorAll('.bots-inbox .bots-need-card').length === 2");
    assert.equal(await js("document.querySelectorAll('.bots-inbox .bots-need-card').length"), 2, 'only this bot\'s items, as needs cards');
    assert.equal(await js("document.querySelector('.bots-need-card').classList.contains('rd-needs-card')"), true, 'the shared needs card');
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-need-card[data-id=\"item:approve\"] .rd-needs-actions button')].map(n => n.dataset.action)"), ['deny', 'allow'], 'Deny is first in the DOM and in Tab order, gold Allow last');
    assert.equal(await js("document.querySelector('.bots-need-card[data-id=\"item:approve\"] [data-action=allow]').textContent"), 'Allow once');
    assert.equal(await js("document.querySelector('.bots-inbox').contains(document.activeElement)"), false, 'nothing in the inbox takes focus on its own');
    assert.deepEqual(demoState.botsAttention.responses, [], 'nothing was approved on arrival');
    assert.equal(await js("[...document.querySelectorAll('.bots-need-card[data-id=\"item:ask\"] button')].map(n => n.dataset.action).join()"), 'open', 'a question that needs typing opens in its chat; it has no quick answer');
    assert.equal(await text('.bots-icard-done .bots-icard-x'), 'Morning brief sent at 8:00', 'what it finished sits below');
    // Reports are their own group: newest first, unread marked, never in "finished" and never labelled Done.
    assert.equal(await js("document.querySelectorAll('.bots-icard-done').length"), 1, 'only the finished brief is a finished card; reports are not');
    assert.equal(await text('.bots-inbox [data-reports] .bots-gcaps'), 'Reports · 1 new');
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-inbox [data-reports] .bots-grow')].map(n => [n.dataset.id, n.dataset.unread])"), [['item:rep1', 'true'], ['item:rep2', 'false']], 'all of this bots reports, newest first');
    assert.equal(await js("document.querySelector('.bots-inbox [data-reports] [data-id=\"item:rep1\"] .bots-spill').textContent"), 'New', 'an unread report says so');
    assert.equal(await js("document.querySelector('.bots-inbox [data-reports] [data-id=\"item:rep2\"] .bots-spill')"), null, 'a read one does not');
    assert.match(await text('.bots-inbox [data-reports] [data-id="item:rep1"] .bots-grow-hint'), /ran 4 times/, 'a repeated routine says how often it ran');
    assert.ok(!(await text('.bots-inbox [data-reports]')).includes('Done'), 'nothing in Reports says Done');
    assert.equal(await js("document.querySelector('.bots-inbox [data-reports] [data-id=\"item:rep1\"]').getAttribute('aria-label')"), 'Unread report. Hourly check');
    assert.equal(await js("document.querySelector('.bots-inbox-side .bots-gcaps').textContent"), 'Made by Scout');
    assert.equal(await js("document.querySelectorAll('.bots-inbox-side .bots-grow').length"), 4, 'report, notifications, activity, the full inbox');
    // A held step whose command is too long for its line can be read to the end before anyone says yes.
    const all = '.bots-need-card[data-id="item:approve"] .bots-whole';
    assert.equal(await js(`document.querySelector('${all} > summary').textContent`), 'Show all');
    assert.equal(await js(`document.querySelector('${all}').open`), false, 'closed at first');
    await js(`document.querySelector('${all} > summary').click()`);
    await waitFor(`document.querySelector('${all} > summary').textContent === 'Show less'`);
    assert.equal(await js(`document.querySelector('${all} .bots-whole-text').textContent`), LONG, 'every line, as written');
    assert.ok(await js(`(() => { const t = document.querySelector('${all} .bots-whole-text'), c = t.closest('.bots-need-card'); return t.getBoundingClientRect().right <= c.getBoundingClientRect().right && t.scrollWidth <= t.clientWidth + 1; })()`), 'the long command stays inside its card');
    await capture('desktop-bots-page-inbox-show-all');
    await parchment(); await delay(500); await capture('desktop-bots-page-inbox-show-all-parchment'); await night(); await delay(300);
    await js(`document.querySelector('${all} > summary').click()`);
    await waitFor(`document.querySelector('${all} > summary').textContent === 'Show all'`);
    await capture('desktop-bots-page-inbox');
    await parchment(); await delay(500); await capture('desktop-bots-page-inbox-parchment'); await night(); await delay(300);
    await js("document.querySelector('.bots-need-card[data-id=\"item:approve\"] [data-action=allow]').click()");
    await waitFor("document.querySelectorAll('.bots-need-card').length === 1", 4000);
    assert.deepEqual(demoState.botsAttention.responses.map(r => [r.id, r.action]), [['item:approve', 'allow']], 'Allow once sent exactly the allow');

    // A report card opens that report's reading view (never a chat), reads it and files it done.
    await js("window.__nav2 = []; document.addEventListener('jarvis:navigate', e => window.__nav2.push(e.detail)); true");
    await click('.bots-inbox [data-reports] [data-id="item:rep1"]');
    await waitFor("document.querySelector('.bots-attn:not([hidden]) .bots-attn-read')?.dataset.id === 'item:rep1'");
    assert.match(await text('.bots-attn .bots-attn-read'), /Latest numbers are in\./, 'the report itself is open');
    assert.deepEqual(await js('window.__nav2'), [], 'no conversation was opened');
    for (let i = 0; i < 40 && demoState.botsAttention.items.find(x => x.id === 'item:rep1').status !== 'resolved'; i++) await delay(50);
    assert.deepEqual([demoState.botsAttention.items.find(x => x.id === 'item:rep1').status, demoState.botsAttention.prefs['item:rep1']?.done], ['resolved', true], 'opening it filed it done and closed its source');
    await js("import('/static/js/botsAttentionHost.js').then(m => m.closeAttention())");
    await waitFor("!document.querySelector('.bots-attn:not([hidden])')");
    await waitFor("document.querySelector('.bots-inbox [data-reports] .bots-gcaps')?.textContent === 'Reports'", 4000);
    assert.equal(await js("document.querySelectorAll('.bots-inbox [data-reports] .bots-spill').length"), 0, 'no report is unread now');

    // -- Routines ---------------------------------------------------------------------------------------------------------------
    await goTo('routines');
    try { await waitFor("document.querySelectorAll('.bots-rcard').length === 6"); }
    catch (error) { throw new Error(error.message + ' :: ' + await js("document.querySelectorAll('.bots-rcard').length + ' | ' + (document.querySelector('.bots-routines-page')?.textContent || 'no page').slice(0, 300) + ' | ' + document.querySelector('.bots-sec-routines')?.className") + ' | import: ' + await js("import('/static/js/botsPageRoutines.js').then(() => 'ok', e => String(e && e.stack || e))")); }
    assert.equal(await text('.bots-rcard[data-routine-id=r1] .bots-grow-title'), 'Morning summary');
    assert.match(await text('.bots-rcard[data-routine-id=r1] .bots-grow-hint'), /^Every day at 9:00 AM/, 'the schedule sentence');
    assert.match(await text('.bots-rcard[data-routine-id=r1] .bots-grow-hint'), /Next /, 'and the next run');
    assert.equal(await js("document.querySelectorAll('.bots-rcard[data-routine-id=r1] .bots-runs i.is-ok').length"), 1, 'a green tick for the run that finished');
    assert.equal(await js("document.querySelectorAll('.bots-rcard[data-routine-id=r2] .bots-runs i.is-quiet').length"), 1, 'a run still waiting is quiet');
    assert.equal(await js("document.querySelector('.bots-rcard[data-routine-id=r5] .bots-tog').getAttribute('aria-checked')"), 'false', 'a paused routine is off');
    assert.match(await text('.bots-rcard[data-routine-id=r5] .bots-grow-hint'), /Paused/);
    assert.equal(await js("document.querySelectorAll('.bots-cal-day').length >= 28 && document.querySelectorAll('.bots-cal-day > b').length > 0"), true, 'the month marks the days routines run');
    assert.equal(await text('.bots-cal-count'), '6 routines');
    await capture('desktop-bots-page-routines');
    await parchment(); await delay(500); await capture('desktop-bots-page-routines-parchment'); await night(); await delay(300);
    // The gold toggle writes the same PATCH the Automations page does.
    const patches = wrote('PATCH', /\/api\/bot-routines\/r5$/).length;
    await js("document.querySelector('.bots-rcard[data-routine-id=r5] .bots-tog').focus(); true");
    await click('.bots-rcard[data-routine-id=r5] .bots-tog');
    for (let i = 0; i < 40 && wrote('PATCH', /\/api\/bot-routines\/r5$/).length === patches; i++) await delay(50);
    assert.equal(wrote('PATCH', /\/api\/bot-routines\/r5$/).length, patches + 1, 'the toggle sends one PATCH');
    assert.match(String(wrote('PATCH', /\/api\/bot-routines\/r5$/).at(-1).body), /"enabled":true/);
    await waitFor("!!document.activeElement.matches('.bots-tog')");
    // A card opens a side sheet with the run history and a gold Run now.
    await js("document.querySelector('.bots-rcard[data-routine-id=r1] .bots-rcard-open').focus(); true");
    await click('.bots-rcard[data-routine-id=r1] .bots-rcard-open');
    await waitFor("!!document.querySelector('.rd-side-sheet.bots-side-sheet')");
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-side-sheet .bots-grow-title')].slice(0, 3).map(n => n.textContent)"), ['When', 'What it does', 'Asks first for']);
    assert.equal(await text('.bots-side-sheet .bots-sheet-title'), 'Morning summary');
    assert.match(await text('.bots-side-sheet'), /Summarize my inbox and calendar/, 'what it does comes from its instructions');
    assert.equal(await js("document.querySelectorAll('.bots-side-sheet [data-run-id]').length"), 1, 'its last runs');
    assert.equal(await js("document.querySelector('.bots-side-sheet [data-run-id=run1]').tagName"), 'BUTTON', 'a run with a conversation opens it: the path to run history');
    assert.equal(await js("getComputedStyle(document.querySelector('.bots-run-now')).backgroundImage.includes('gradient')"), true, 'Run now is the gold fill');
    assert.equal(await js("document.querySelector('.bots-side-sheet').contains(document.activeElement)"), true, 'focus moves into the sheet');
    await capture('desktop-bots-page-routine-sheet');
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
    await waitFor("!document.querySelector('.bots-side-sheet')", 3000);
    assert.equal(await js("document.activeElement === document.querySelector('.bots-rcard[data-routine-id=r1] .bots-rcard-open')"), true, 'Escape closes the sheet and focus goes back to the card');
    await click('.bots-rcard[data-routine-id=r1] .bots-rcard-open');
    await waitFor("!!document.querySelector('.bots-side-sheet')");
    const runs = wrote('POST', /\/api\/bot-routines\/r1\/run$/).length;
    await click('.bots-side-sheet .bots-run-now');
    for (let i = 0; i < 40 && wrote('POST', /\/api\/bot-routines\/r1\/run$/).length === runs; i++) await delay(50);
    assert.equal(wrote('POST', /\/api\/bot-routines\/r1\/run$/).length, runs + 1, 'Run now posts the run');
    await waitFor("!document.querySelector('.bots-side-sheet')", 4000);

    // -- Access --------------------------------------------------------------------------------------------------------------------
    await js(`(() => {
      window.__accept = true; window.__desktopCalls = [];
      const post = (step, body) => fetch('/api/internal/bots-approvals/' + step, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        .then(async r => { if (!r.ok) throw new Error((await r.json()).detail); return r.json(); });
      window.jarvis = { ...(window.jarvis || {}), botApprovals: { elevate: async request => {
        window.__desktopCalls.push(request.request_id);
        const body = { request_id: request.request_id, bot_id: request.bot_id, thread_id: request.thread_id ?? null, mode: request.mode, revision: request.revision };
        if (!window.__accept) { await post('revoke', { request_id: request.request_id }); return { ok: false, message: 'Nothing was changed.' }; }
        try { for (const step of ['confirm', 'activate', 'commit']) await post(step, body); return { ok: true }; }
        catch (error) { await post('revoke', { request_id: request.request_id }); return { ok: false, message: error.message }; }
      } } };
      return true; })()`);
    await goTo('access');
    await waitFor("document.querySelectorAll('.bots-approvals-switch [role=radio]').length === 4");
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-approvals-switch [role=radio]')].map(n => n.textContent)"), ['Ask', 'Edits', 'Auto', 'Full'], 'Approvals is a switch of the four levels');
    assert.equal(await js("document.querySelector('.bots-approvals-switch').classList.contains('is-gold')"), true, 'a gold switch');
    assert.equal(await js("document.querySelector('.bots-approvals-switch [aria-checked=true]').dataset.value"), 'full', 'it shows the stored level');
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-access .bots-gcaps')].map(n => n.textContent).slice(0, 3)"), ['How Scout acts', 'Outward actions', 'Connections Scout can use']);
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-access-col:first-child .bots-grow-title')].map(n => n.textContent)"), ['Approvals', 'Model', 'Spend limit', 'Channels']);
    await capture('desktop-bots-page-access');
    await parchment(); await delay(500); await capture('desktop-bots-page-access-parchment'); await night(); await delay(300);
    // Lowering saves at once.
    const modes = wrote('POST', /\/api\/bots-approvals\/a1\/mode$/).length;
    await js("document.querySelector('.bots-approvals-switch [data-value=ask]').focus(); true");
    await click('.bots-approvals-switch [data-value=ask]');
    for (let i = 0; i < 40 && wrote('POST', /\/api\/bots-approvals\/a1\/mode$/).length === modes; i++) await delay(25);
    assert.equal(wrote('POST', /\/api\/bots-approvals\/a1\/mode$/).length, modes + 1, 'lowering is a plain request, sent at once');
    await waitFor("document.querySelector('.bots-approvals-switch [aria-checked=true]').dataset.value === 'ask'");
    await waitFor("document.querySelector('.bots-hero-meta').textContent.includes('Ask first')");
    assert.equal(await js("!!document.activeElement.closest('.bots-approvals-switch')"), true, 'focus stays on the Approvals switch after a change');
    // Raising asks the desktop; a refusal there changes nothing.
    await js("window.__accept = false; true");
    await click('.bots-approvals-switch [data-value=auto]');
    await waitFor("window.__desktopCalls.length === 1");
    await waitFor(`${errorToasts}.some(t => /Nothing was changed/.test(t))`);
    await waitFor("document.querySelector('.bots-approvals-switch [aria-checked=true]').dataset.value === 'ask'");
    assert.equal((await call('/api/bots-approvals/a1', 'GET')).body.bot_mode, 'ask', 'a refused raise changes nothing');
    await js("document.querySelectorAll('#toast-host .toast').forEach(n => n.remove()); window.__accept = true; true");
    await click('.bots-approvals-switch [data-value=auto]');
    await waitFor("window.__desktopCalls.length === 2");
    await waitFor("document.querySelector('.bots-approvals-switch [aria-checked=true]').dataset.value === 'auto'");
    assert.equal((await call('/api/bots-approvals/a1', 'GET')).body.bot_mode, 'auto', 'a confirmed raise lands');
    assert.equal(wrote('POST', /\/api\/bots-approvals\/a1\/mode$/).length, modes + 1, 'raising never used the plain request');
    // Outward actions: press and hold.
    assert.equal(await text('.bots-hold .bots-hold-label'), 'Press and hold to allow');
    const patchesBefore = wrote('PATCH', /\/api\/agents\/a1$/).length;
    await click('.bots-hold');
    await js("document.querySelector('.bots-hold').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))");
    await delay(300);
    assert.equal(await js("document.querySelector('.bots-hold').classList.contains('is-holding')"), true, 'the bar fills while it is held');
    await js("document.querySelector('.bots-hold').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }))");
    await delay(900);
    assert.equal(wrote('PATCH', /\/api\/agents\/a1$/).length, patchesBefore, 'a click and a short hold change nothing');
    await js("document.querySelector('.bots-hold').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))");
    await js("document.querySelector('.bots-hold').dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))");
    await delay(200);
    assert.equal(wrote('PATCH', /\/api\/agents\/a1$/).length, patchesBefore, 'a single Enter does nothing');
    await js("document.querySelector('.bots-hold').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))");
    for (let i = 0; i < 40 && wrote('PATCH', /\/api\/agents\/a1$/).length === patchesBefore; i++) await delay(50);
    await js("document.querySelector('.bots-hold')?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }))");
    assert.equal(wrote('PATCH', /\/api\/agents\/a1$/).length, patchesBefore + 1, 'a full hold sends the one setting it stands for');
    assert.match(String(wrote('PATCH', /\/api\/agents\/a1$/).at(-1).body), /"outbound":\{"policy":"allow"/, 'Messages outside the app: Allow');
    await waitFor("!!document.querySelector('[data-action=ask-again]')");
    await js("document.querySelectorAll('#toast-host .toast').forEach(n => n.remove()); true");
    // Rows that open the existing pages.
    await js("window.__botsCalls.length = 0; true");
    await click('.bots-access-col:first-child .bots-grow:nth-child(2)');
    await waitFor("window.__botsCalls.length === 1");
    assert.deepEqual(await js("window.__botsCalls.splice(0)"), [['panel', 'a1', 'model', 'simple']], 'Model opens the panel on its Model section');
    await js("window.__botsHost.closeBotSettings(); true");
    const more = await js("[...document.querySelectorAll('.bots-access-more .bots-grow')].map(n => n.querySelector('.bots-grow-title').textContent)");
    assert.deepEqual(more, ['Its computer', 'Overview and setup', 'Name, job and look', 'Instructions', 'Skills', 'Memory', 'Library', 'Computer', 'Permissions and limits', 'Voice and alerts', 'Who can see it', 'History', 'Usage'],
      'every other settings page has a row');
    await click('.bots-more-memory');
    await waitFor("window.__botsCalls.some(c => c[2] === 'memory')");
    await js("window.__botsHost.closeBotSettings(); true");

    // -- The reread keeps what the page shows --------------------------------------------------------------------------------
    assert.deepEqual(await js(errorToasts), [], 'no error toast');
  } finally {
    await night().catch(() => {});
    await js("(() => { window.__botsHost?.clearBotsStubs?.(); window.__botsHost?.closeBotSettings?.(); delete window.__botsHost; delete window.__botsCalls; delete window.jarvis?.botApprovals; return true; })()").catch(() => {});
    delete demoState.botsAutomations; delete demoState.botsApprovals;
    await restore();
  }
};
