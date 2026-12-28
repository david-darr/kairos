// Bots Phase 3, unit U1: approval levels in the renderer.
// Run: python run_electron_target.py <worktree> --bots-approvals-only <log> 600
//   (or node scripts/run-electron-test.cjs ui-smoke --bots-approvals-only)
// Mounts the real botsSectionPermissions.js in a scratch host, against the in-memory Bots backend
// (fixtures/bots-core-backend.cjs and fixtures/bots-approvals-backend.cjs). It makes two bots with two conversations each, never
// assumes which other bots exist, stands in for the desktop shell's prompt, and removes everything it made in `finally`.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');
const { hooks } = require('./fixtures/bots-attention-backend.cjs');

module.exports = async context => { await levels(context); await decisions(context); };

async function levels({ js, waitFor, delay, win, capture, writes, demoState, base }) {
  const q = JSON.stringify;
  const exists = selector => js(`!!document.querySelector(${q(selector)})`);
  const text = selector => js(`document.querySelector(${q(selector)})?.textContent || ''`);
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('missing ' + ${q(selector)}); n.click(); return true; })()`);
  const call = (path, method = 'GET', body) => js(`fetch(${q(path)}, { method: ${q(method)}, headers: { 'Content-Type': 'application/json' },
    body: ${body === undefined ? 'undefined' : q(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  const errorToasts = () => js("[...document.querySelectorAll('#toast-host .toast.error')].map(n => n.textContent)");
  const clearToasts = () => js("document.querySelectorAll('#toast-host .toast').forEach(n => n.remove())");
  const waitFor2 = async (test, what) => {
    for (let i = 0; i < 80; i++) { if (await test()) return; await delay(50); }
    throw new Error('Timed out: ' + what);
  };
  const HOST = '#bots-ap-host';
  const view = (bot, thread) => call(`/api/bots-approvals/${bot}${thread ? `?thread_id=${thread}` : ''}`).then(r => r.body);
  const modeWrites = () => writes.filter(w => w.method === 'POST' && /\/api\/bots-approvals\/[^/]+\/mode$/.test(w.path));
  const mount = async (bot, thread, advanced) => {
    await js(`(async () => {
      const M = await import('/static/js/botsSectionPermissions.js');
      window.__perm?.destroy();
      document.getElementById('bots-ap-host')?.remove();
      const host = document.createElement('div');
      host.id = 'bots-ap-host';
      host.style.cssText = 'position:fixed;right:0;top:0;bottom:0;width:380px;overflow:auto;z-index:30;background:var(--bots-panel);padding:12px';
      document.body.append(host);
      window.__adv = ${advanced ? 'true' : 'false'};
      window.__perm = await M.mount(host, { agentId: ${q(bot)}, threadId: ${thread ? q(thread) : 'null'}, state: { agent: { outbound: { policy: 'allow', daily_cap: 3 } } },
        advanced: () => window.__adv, update: async () => {}, go: () => {} });
      return true;
    })()`);
    await waitFor(`!!document.querySelector('${HOST} .bots-permissions-level')`);
  };
  const expected = [];

  const savedInterface = await js("localStorage.getItem('kairos:bots-interface') || ''");
  const restore = await isolateBotsCheck({ js, demoState });
  const botIds = [];
  let phone = false;
  try {
    demoState.botsLive = true;
    delete demoState.botsApprovals;
    demoState.botsSectionModules = ['Permissions'];
    demoState.botsAttention = { items: [], feed: [], events: {}, runs: {}, prefs: {}, failNext: null, responses: [] };
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await js(`(() => { window.__prior = document.documentElement.dataset.appMode || ''; document.documentElement.dataset.appMode = 'bots';
      window.__errs = []; window.addEventListener('error', e => window.__errs.push(String(e.message))); window.addEventListener('unhandledrejection', e => window.__errs.push('rejection: ' + String(e.reason && e.reason.stack || e.reason)));
      return true; })()`);
    await js("fetch('/api/agents').then(r => r.json()).then(() => true)");   // seeds the in-memory backend
    const stamp = Date.now() % 100000;
    for (const name of [`Approvals A ${stamp}`, `Approvals B ${stamp}`]) {
      const made = await call('/api/agents', 'POST', { name, role: 'Checks approvals' });
      assert.equal(made.status, 200, 'the check makes its own bots');
      botIds.push(made.body.id);
    }
    const [A, B] = botIds;
    const threadsA = (await call(`/api/bots-approvals-fixture/${A}/threads`, 'POST', { count: 2 })).body.ids;
    const threadsB = (await call(`/api/bots-approvals-fixture/${B}/threads`, 'POST', { count: 2 })).body.ids;
    // Stands in for electron/bot-approvals.js: the same three steps after the person says yes (window.__accept).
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
      return true;
    })()`);

    // ================= Full is the default, and each conversation reads its own level =================================
    await js("import('/static/js/botsUi.js').then(m => m.setAdvanced(false))");
    assert.equal((await view(A)).mode, 'full');
    assert.equal((await view(B, threadsB[0])).mode, 'full');
    await mount(A, threadsA[0], false);
    assert.match(await text(`${HOST} [data-chip=level]`), /This conversation follows the bot \(Full\)/);
    assert.equal(await js(`document.querySelector('${HOST} [aria-label=Approval] [role=radio][aria-checked=true]')?.dataset.value`), 'full', 'Just do it is selected');
    assert.match(await text(`${HOST} .bots-permissions-outbound`), /At Full it sends on its own\. 0 of \d+ outside messages used today; after that it asks you\./);
    assert.doesNotMatch(await text(`${HOST} .bots-permissions-outbound`), /does not apply|Below Full/, 'the allowance counts at Full too');
    await capture('desktop-bots-approvals-simple');

    // ================= An override on one conversation leaves the others alone, and lowering is immediate =================
    const before = modeWrites().length;
    await click(`${HOST} .bots-permissions-level [data-value=ask]`);
    const started = Date.now();
    while (modeWrites().length === before && Date.now() - started < 300) await delay(10);
    assert.equal(modeWrites().length, before + 1, 'the change was sent at once, not behind the 400 ms profile debounce');
    await waitFor2(async () => (await view(A, threadsA[0])).mode === 'ask', 'the conversation drops to Ask');
    assert.equal((await view(A, threadsA[1])).mode, 'full', 'the bot own other conversation is untouched');
    assert.equal((await view(A)).mode, 'full', 'so is the bot');
    assert.equal((await view(B, threadsB[0])).mode, 'full', 'and the other bot');
    await waitFor(`/This conversation: Ask/.test(document.querySelector('${HOST} [data-chip=level]')?.textContent || '')`);
    assert.equal(await exists(`${HOST} .bots-permissions-level .bots-btn`), true, 'a way back to following the bot');
    await js(`(() => { [...document.querySelectorAll('${HOST} .bots-btn')].find(n => /Follow the bot/.test(n.textContent)).click(); return true; })()`);
    await waitFor2(async () => (await view(A, threadsA[0])).inherited === true, 'the conversation follows its bot again');

    // ================= A bot-wide change: the whole bot, then raising goes through the desktop =========================
    await click(`${HOST} [data-chip=level]`);   // no-op click: the chip is text
    await mount(A, null, false);
    await click(`${HOST} .bots-permissions-level [data-value=ask]`);
    await waitFor2(async () => (await view(A)).mode === 'ask', 'the bot drops to Ask');
    assert.equal((await view(B)).mode, 'full');
    assert.equal(await js(`document.querySelector('${HOST} [aria-label=Approval] [role=radio][aria-checked=true]')?.dataset.value`), 'ask');
    // declined at the desktop prompt: nothing changes and the person is told
    await js('window.__accept = false; true');
    await clearToasts();
    expected.push('Nothing was changed.');
    await click(`${HOST} .bots-permissions-level [data-value=full]`);
    await waitFor2(async () => (await errorToasts()).some(t => /Nothing was changed/.test(t)), 'the decline is shown');
    assert.equal((await view(A)).mode, 'ask', 'a declined raise changes nothing');
    assert.equal(await js('window.__desktopCalls.length'), 1);
    assert.equal(await js(`document.querySelector('${HOST} [aria-label=Approval] [role=radio][aria-checked=true]')?.dataset.value`), 'ask', 'the screen went back');
    // accepted
    await js('window.__accept = true; true');
    await click(`${HOST} .bots-permissions-level [data-value=full]`);
    await waitFor2(async () => (await view(A)).mode === 'full', 'the confirmed raise commits');
    assert.equal(await js('window.__desktopCalls.length'), 2);
    // a plain request to raise is refused by the server itself
    await call(`/api/bots-approvals/${A}/mode`, 'POST', { mode: 'ask', scope: 'bot' });
    const refused = await call(`/api/bots-approvals/${A}/mode`, 'POST', { mode: 'full', scope: 'bot' });
    assert.equal(refused.status, 409);
    assert.match(refused.body.detail, /desktop/);
    // without the desktop shell the page cannot raise anything
    await js('window.__saved = window.jarvis.botApprovals; delete window.jarvis.botApprovals; true');
    await mount(A, null, false);
    await clearToasts();
    expected.push('Raising approval needs the Kairos desktop app. Open it there.');
    await click(`${HOST} .bots-permissions-level [data-value=full]`);
    await waitFor2(async () => (await errorToasts()).some(t => /desktop app/.test(t)), 'no desktop, no raise');
    assert.equal((await view(A)).mode, 'ask');
    await js('window.jarvis.botApprovals = window.__saved; true');

    // ================= Advanced: all five levels, the unavailable one says why, keyboard works =========================
    await js("window.__adv = true; import('/static/js/botsUi.js').then(m => { m.setAdvanced(true); return true; })");
    await mount(A, threadsA[1], true);
    const radios = await js(`[...document.querySelectorAll('${HOST} [aria-label=Approval] [role=radio]')].map(n => n.dataset.value)`);
    assert.deepEqual(radios, ['ask', 'edits', 'auto', 'full', 'custom']);
    assert.equal(await js(`document.querySelector('${HOST} [data-value=custom]').disabled`), true, 'Custom is unavailable here');
    assert.match(await text(`${HOST} .bots-permissions-level`), /Custom: Custom is for Codex/);
    assert.match(await text(`${HOST} [data-value=full]`), /desktop app/, 'a raise says it will ask in the desktop');
    // arrow keys move the choice; focus reaches the group by keyboard
    await js(`(() => { document.querySelector('${HOST} [aria-label=Approval] [role=radio][aria-checked=true]').focus(); return true; })()`);
    assert.equal(await js(`document.activeElement.getAttribute('role')`), 'radio');
    assert.equal(await js(`document.querySelectorAll('${HOST} [role=radio][tabindex="0"]').length > 0`), true, 'one stop in the tab order');
    // ArrowUp from Ask wraps round to Full: that is a raise, so the desktop is asked (declined here) and nothing changes
    await js('window.__accept = false; true');
    const asks = await js('window.__desktopCalls.length');
    await js(`(() => { const g = document.querySelector('${HOST} [aria-label=Approval]'); g.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); return true; })()`);
    await waitFor2(async () => (await js('window.__desktopCalls.length')) === asks + 1, 'the arrow key chose a level');
    assert.equal((await view(A, threadsA[1])).mode, 'ask', 'a declined raise leaves the conversation at Ask');
    await js('window.__accept = true; true');
    await capture('desktop-bots-approvals-advanced');
    // a conversation set wider than its bot without the handshake does not take effect (server rule, mirrored)
    await call(`/api/bots-approvals/${A}/mode`, 'POST', { mode: 'ask', scope: 'bot' });
    const widen = await call(`/api/bots-approvals/${A}/mode`, 'POST', { mode: 'edits', scope: 'thread', thread_id: threadsA[1] });
    assert.equal(widen.status, 409, 'a conversation cannot be widened with a plain request');

    // ================= The allowance: used up, then it asks ==============================================================
    await call(`/api/bots-approvals/${A}/mode`, 'POST', { mode: 'ask', scope: 'all_threads' });
    await mount(A, null, false);
    for (let i = 1; i <= 3; i++) {
      const sent = (await call(`/api/bots-approvals-fixture/${A}/send`, 'POST', {})).body;
      assert.deepEqual([sent.decision, sent.source], ['allow', 'allowance'], `send ${i} draws on the allowance`);
    }
    const fourth = (await call(`/api/bots-approvals-fixture/${A}/send`, 'POST', {})).body;
    assert.deepEqual([fourth.decision, fourth.source], ['ask', 'allowance-exhausted'], 'the next send asks');
    await js('window.__perm.refresh()');
    await waitFor(`/3 of 3 outside messages used today/.test(document.querySelector('${HOST} .bots-permissions-outbound')?.textContent || '')`);
    assert.match(await text(`${HOST} .bots-permissions-outbound`), /0 left/);
    // Full does not draw on it
    const other = (await call(`/api/bots-approvals-fixture/${B}/send`, 'POST', {})).body;
    assert.deepEqual([other.decision, other.source], ['allow', 'full']);
    assert.equal((await call(`/api/bots-approvals/${B}/outbound`)).body.used, 0);

    // ================= Remembered commands ===============================================================================
    await call(`/api/bots-approvals-fixture/${A}/rule`, 'POST', { command: 'make test', cwd: 'C:/work' });
    await js("window.__adv = true; true");
    await mount(A, null, true);
    await waitFor(`!!document.querySelector('${HOST} .bots-permissions-commands [data-rule]')`);
    assert.match(await text(`${HOST} .bots-permissions-commands`), /make test/);
    await js(`(() => { [...document.querySelectorAll('${HOST} .bots-permissions-commands .bots-btn')].find(n => /Remove/.test(n.textContent)).click(); return true; })()`);
    await waitFor(`!document.querySelector('${HOST} .bots-permissions-commands [data-rule]')`);
    assert.equal((await call(`/api/bots-approvals/${A}/commands`)).body.rules.length, 0);

    // ================= Phone ============================================================================================
    phone = true;
    win.setContentSize(390, 800); await delay(500);
    await mount(A, threadsA[0], true);
    assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true, 'no sideways scroll at phone width');
    assert.ok(await js(`[...document.querySelectorAll('${HOST} .bots-radio-row')].every(n => n.getBoundingClientRect().height >= 40)`), 'rows are easy to hit');
    await capture('phone-bots-approvals');
    win.setContentSize(1440, 900); await delay(400); phone = false;

    assert.deepEqual((await errorToasts()).filter(t => !expected.includes(t)), [], 'no unexpected error toast');
    assert.deepEqual(await js('window.__errs'), [], 'no script errors in the page');
  } finally {
    try {
      await js("window.__perm?.destroy(); document.getElementById('bots-ap-host')?.remove(); if (window.jarvis) delete window.jarvis.botApprovals; document.documentElement.dataset.appMode = window.__prior || ''; true");
      for (const id of botIds) await call(`/api/agents/${id}`, 'DELETE').catch(() => {});
      await js(`localStorage.setItem('kairos:bots-interface', ${q(savedInterface)}); if (!${q(savedInterface)}) localStorage.removeItem('kairos:bots-interface'); true`);
      if (phone) win.setContentSize(1440, 900);
      await delay(600);
    } finally {
      delete demoState.botsApprovals; delete demoState.botsSectionModules; delete demoState.botsAttention;
      await restore();
    }
  }
}

// Two bots' results in a room, decided on from the Bots Inbox with real presses: one approved, one sent back with what should
// change and approved when it comes again. The stand-in settles the room's step as services/bot_room_review.py move_card does
// (the real routes: scripts/test_person_review_doors.py); here the buttons, what they send and what the person then sees.
async function decisions({ js, waitFor, delay, navigate, win, capture, demoState, base }) {
  const q = JSON.stringify, original = win.getContentSize();
  const all = (selector, read = 'n.textContent.trim()') => js(`[...document.querySelectorAll(${q(selector)})].filter(n => n.getClientRects().length).map(n => ${read})`);
  const call = (path, body) => js(`fetch(${q(path)}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${q(JSON.stringify(body))} }).then(r => r.json())`);
  // A press where the person would put it: the control must be on top at its own middle.
  const press = async (selector, label = '') => {
    const at = await js(`(() => { const n = [...document.querySelectorAll(${q(selector)})].find(n => n.getClientRects().length && (!${q(label)} || n.textContent.trim() === ${q(label)})); if (!n) throw new Error('missing ' + ${q(`${selector} ${label}`)});
      n.scrollIntoView({ block: 'nearest' }); const r = n.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, top = document.elementFromPoint(x, y);
      if (!(n === top || n.contains(top))) throw new Error('covered: ' + ${q(`${selector} ${label}`)} + ' by ' + (top?.className || top?.tagName)); return { x: Math.round(x), y: Math.round(y) }; })()`);
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, ...at, button: 'left', clickCount: 1 });
    await delay(250);
  };
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${mode === 'parchment' ? "{ mode: 'default' }" : "{ mode: 'night' }"}))`);
  const both = async name => { for (const mode of ['parchment', 'night']) { await look(mode); await delay(600); await capture(`bots-approvals-${name}-${mode}`); } };
  const restore = await isolateBotsCheck({ js, demoState }, { botsRooms: {}, botsRoomWork: undefined, botsChat: undefined });
  try {
    demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bots_redesign: true };
    win.setContentSize(1440, 900);
    await win.loadURL(base); await waitFor("!!document.querySelector('.nc-cards')");
    const ids = [];
    for (const name of ['Pia', 'Milo']) ids.push((await call('/api/agents', { name })).id);
    const room = (await call('/api/bot-rooms', { name: 'Newsletter', bot_ids: ids, setup_done: true })).id;
    const sessions = await js(`Promise.all(${q(ids)}.map(id => fetch('/api/agents/' + id + '/threads').then(r => r.json()).then(r => r.main_id || r.threads?.[0]?.id || '')))`);
    const at = Math.floor(Date.now() / 1000), steps = [['as-1', 'Cover for the winter issue', 'The title moved up 18 px.'], ['as-2', 'Text for the first page', 'A lantern in the dark, for every road and every night that is still to come.']];
    const none = { reassign: false, finish_partial: false };
    demoState.botsRoomWork = { calls: [], view: { room_id: room, unread: 0, quiet: null, takeover: { active: false, held_by_takeover: [], since: null }, jobs: [{ root_id: 'as-1', cost: { ceiling_usd: null, spent_usd: 0, floor: false }, brief_receipts: [],
      assignments: steps.map(([id, title], i) => ({ id, title, assignee_bot_id: ids[i], state: 'review', generation: 0, blocked: null, due_at: null, status: 'needs_input', review_state: 'awaiting_person', files: [], notes: 0, declined: 0, partial: false, options: none })) }] } };
    const result = (i, body) => ({ id: `review:${steps[i][0]}`, kind: 'review', bot: ids[i], subject: steps[i][1], body, at: at - 60 * (i + 1), status: 'open', actions: ['approve', 'reply', 'open'], ...(sessions[i] ? { session: sessions[i] } : {}) });
    demoState.botsAttention.items = steps.map((step, i) => result(i, step[2]));
    const step = id => demoState.botsRoomWork.view.jobs[0].assignments.find(a => `review:${a.id}` === id), sent = [];
    hooks.answered = (item, body) => { sent.push({ id: item.id, ...body }); const a = step(item.id);
      if (body.action === 'approve') Object.assign(a, { state: 'accepted', status: 'completed', review_state: 'approved' });
      else Object.assign(a, { state: 'working', status: 'working', review_state: null, generation: a.generation + 1, declined: a.declined + 1 }); };
    const line = i => `.bv-ib-group[data-group="needs"] .bv-ib-line[data-id="review:${steps[i][0]}"]`, reading = i => `.bots-attn .bots-attn-read[data-id="review:${steps[i][0]}"]`;
    const waiting = () => all('.bv-ib-group[data-group="needs"] .bv-ib-title');
    const inbox = async () => { await navigate('botsHome'); await navigate('botsInbox'); await waitFor(`!!document.querySelector('.bv-ib')`); await delay(500); };
    const roomWork = async () => { await navigate('botsHome'); await navigate('botsRoom', { roomId: room }); await waitFor("!!document.querySelector('.bots-room .bots-composer')"); await delay(500);
      if (!(await all('.bv-side .bv-seg [data-view="work"]')).length) await press('.bv-panel-btn'); await waitFor("(n => n && !n.hidden)(document.querySelector('.bv-side .bv-seg [data-view=\"work\"]'))");
      await press('.bv-side .bv-seg [data-view="work"]'); await waitFor("document.querySelectorAll('.bv-work-card').length === 2"); await delay(300);
      return js("[...document.querySelectorAll('.bv-work-card')].map(n => [n.querySelector('.bv-work-state').textContent, [...n.querySelectorAll('.bv-actions button')].map(b => b.textContent)])"); };
    const decide = ['Send back', 'Send notes', 'Approve'];

    // Both wait: in the Inbox, and as steps of the room.
    assert.deepEqual(await roomWork(), [['Review', decide], ['Review', decide]]);
    await inbox(); assert.deepEqual(await waiting(), [steps[0][1], steps[1][1]]); await both('inbox-decisions');
    // Review opens the result where it can be decided on, with its chat one press further.
    await press(`${line(0)} [data-action="open"]`, 'Review'); await waitFor(`!!document.querySelector(${q(reading(0))})`); await delay(500);
    assert.deepEqual(await all(`${reading(0)} button`), ['Inbox', 'Approve', 'Request changes', 'Open in chat', 'Mark done']);
    const card = await js(`(() => { const d = document.querySelector('.bots-attn'), r = d.getBoundingClientRect(), b = d.querySelector('.bots-back').getBoundingClientRect(); return { radius: getComputedStyle(d).borderRadius, right: Math.round(innerWidth - r.right), bottom: Math.round(innerHeight - r.bottom), back: b.width < r.width / 2 && b.height >= 32 }; })()`);
    assert.deepEqual(card, { radius: '12px', right: 8, bottom: 8, back: true }, 'the panel is a rounded card, and Back is a button of its own size');
    await both('inbox-result');
    // Yes.
    await press(`${reading(0)} button`, 'Approve'); await waitFor(`!document.querySelector(${q(reading(0))})`);
    assert.deepEqual(sent.map(({ id, action, text }) => [id, action, text]), [['review:as-1', 'approve', undefined]]);
    await press('.bots-attn [aria-label="Close"]'); await inbox(); assert.deepEqual(await waiting(), [steps[1][1]], 'the approved result waits no more');
    // Send back: not without what should change, then with it.
    await press(`${line(1)} [data-action="open"]`, 'Review'); await waitFor(`!!document.querySelector(${q(reading(1))})`); await delay(400);
    await press(`${reading(1)} button`, 'Request changes'); assert.equal(sent.length, 1, 'nothing is sent without a word on what should change');
    await press(`${reading(1)} textarea`); await win.webContents.insertText('Shorter, please.'); await delay(200); await both('inbox-send-back');
    await press(`${reading(1)} button`, 'Request changes'); await waitFor(`!document.querySelector(${q(reading(1))})`);
    assert.deepEqual(sent.slice(1).map(({ id, action, text }) => [id, action, text]), [['review:as-2', 'reply', 'Shorter, please.']]);
    await press('.bots-attn [aria-label="Close"]'); await inbox(); assert.deepEqual(await waiting(), [], 'nothing waits while the bot works on it');
    assert.deepEqual(await roomWork(), [['Accepted', []], ['Working', []]], 'the room asks for neither again'); await both('room-after');

    // It comes again, on a phone this time, and is approved there.
    Object.assign(step('review:as-2'), { state: 'review', status: 'needs_input', review_state: 'awaiting_person' });
    Object.assign(demoState.botsAttention.items[1], result(1, 'A lantern for every road.'), { answer: undefined });
    win.setContentSize(390, 844); await delay(500);
    await inbox(); assert.deepEqual(await waiting(), [steps[1][1]]);
    assert.ok(await js("document.querySelector('.bv-attn-search').getBoundingClientRect().width > innerWidth - 40"), 'the search has a line of its own, so its words are not cut');
    await both('phone-inbox-decisions');
    await press(`${line(1)} [data-action="open"]`, 'Review'); await waitFor(`!!document.querySelector(${q(reading(1))})`); await delay(500);
    assert.ok(await js("document.documentElement.scrollWidth <= innerWidth"), 'nothing runs off the phone');
    assert.deepEqual(await js(`[...document.querySelectorAll(${q(`${reading(1)} button`)})].filter(n => n.getClientRects().length && n.getBoundingClientRect().height < 43.5).map(n => n.textContent.trim() + ' ' + Math.round(n.getBoundingClientRect().height))`), [], 'every button is easy to hit');
    await both('phone-inbox-result');
    await press(`${reading(1)} button`, 'Approve'); await waitFor(`!document.querySelector(${q(reading(1))})`);
    assert.deepEqual([sent.length, sent[2].id, sent[2].action], [3, 'review:as-2', 'approve']); assert.notEqual(sent[2].expected_revision, sent[1].expected_revision, 'the answer is for the second result');
    await press('.bots-attn [aria-label="Close"]'); await delay(400);
    assert.deepEqual(await roomWork(), [['Accepted', []], ['Accepted', []]]);
  } finally {
    hooks.answered = null;
    win.setContentSize(...original); await look('night').catch(() => {});
    await restore();
  }
}
