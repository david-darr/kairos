// Three things a person decides on the 2.4.0 Bots pages (host feature bots_redesign, on by default), on a bot's own chat page:
//   1. a question card in the bot's chat: a choice, several choices and typed words, an early Submit, and Skip
//   2. a change of access level: lowering saves at once; raising waits for the desktop app's own prompt, and a no changes nothing
//   3. a per-app grant: read only, off, a refused save put back, and what Access then says about the app
// Run by ui-smoke behind --bots-access24-only:
//   node scripts/run-electron-test.cjs ui-smoke --bots-access24-only
//
// bots-cards, bots-approvals and bots-grants hold the same rules part by part (each mounts one module by itself); this one
// goes the way a person does, through the pages. Every answer is read back from the backend stand-in, never from the page alone.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');
const chatBackend = require('./fixtures/bots-chat-backend.cjs');

module.exports = async ({ js, waitFor, delay, navigate, win, capture, writes, demoState, base, overflow }) => {
  const q = JSON.stringify;
  const call = (path, method = 'GET', body) => js(`fetch(${q(path)}, { method: ${q(method)}, headers: { 'Content-Type': 'application/json' },
    body: ${body === undefined ? 'undefined' : q(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  const exists = selector => js(`!!document.querySelector(${q(selector)})`);
  const text = selector => js(`document.querySelector(${q(selector)})?.textContent.trim() || ''`);
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('missing ' + ${q(selector)}); n.click(); return true; })()`);
  const until = async (test, what) => {
    for (let i = 0; i < 100; i++) { if (await test()) return; await delay(50); }
    throw new Error('Timed out: ' + what);
  };
  const toasts = () => js("[...document.querySelectorAll('#toast-host .toast.error')].map(n => n.textContent)");
  const clearToasts = () => js("document.querySelectorAll('#toast-host .toast').forEach(n => n.remove()); true");
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${mode === 'parchment' ? "{ mode: 'default' }" : "{ mode: 'night' }"}))`);
  const both = async name => {
    for (const mode of ['night', 'parchment']) { await look(mode); await delay(350); await capture(`bots-access24-${name}-${mode}`); }
    await look('night'); await delay(200);
  };
  const openPage = async name => { await js(`(() => { const n = [...document.querySelectorAll('.bots-sections-switch button, .bots-sections-switch [role=tab]')].find(b => b.textContent.includes(${q(name)})); if (!n) throw new Error('no ' + ${q(name)}); n.click(); return true; })()`); };

  const restore = await isolateBotsCheck({ js, demoState }, { botsChat: undefined, botsCards: undefined, botsApprovals: undefined, botsGrants: undefined, botsRoutines: undefined, botsSectionModules: undefined });
  const expected = [];   // error toasts this check causes on purpose
  try {
    demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bots_redesign: true };
    demoState.botsSectionModules = ['Grants'];   // as the server lists them: without it Access draws only its basics, no apps
    win.setContentSize(1440, 940); await delay(450);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await js("fetch('/api/agents').then(r => r.json()).then(() => true)");   // seeds the in-memory backend
    const agents = demoState.botsCore.agents;
    const pia = { ...agents[0], id: 'b-pia', name: 'Pia', role: 'Designer', status: 'idle', needs_you: 0, enabled: true, hidden: false, order: 0 };
    const at = agents.findIndex(a => a.id === 'b-pia');
    if (at < 0) agents.push(pia); else agents[at] = pia;
    // Stands in for electron/bot-approvals.js: its own prompt (window.__accept is the person's answer), then its three steps.
    await js(`(() => {
      document.documentElement.classList.add('electron-shell');
      window.__errs = []; window.addEventListener('error', e => window.__errs.push(String(e.message)));
      window.addEventListener('unhandledrejection', e => window.__errs.push('rejection: ' + String(e.reason && e.reason.stack || e.reason)));
      window.__accept = true; window.__asked = [];
      const post = (step, body) => fetch('/api/internal/bots-approvals/' + step, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        .then(async r => { if (!r.ok) throw new Error((await r.json()).detail); return r.json(); });
      window.jarvis = { ...(window.jarvis || {}), botApprovals: { elevate: async request => {
        window.__asked.push(request.mode);
        if (!window.__accept) { await post('revoke', { request_id: request.request_id }); return { ok: false, message: 'Nothing was changed.' }; }
        const body = { request_id: request.request_id, bot_id: request.bot_id, thread_id: request.thread_id ?? null, mode: request.mode, revision: request.revision };
        for (const step of ['confirm', 'activate', 'commit']) await post(step, body);
        return { ok: true };
      } } };
      return true;
    })()`);
    await js("import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");
    await waitFor("document.documentElement.dataset.appMode === 'bots'");
    const sid = (await call('/api/agents/b-pia/threads', 'POST', { title: 'Launch cover' })).body.id;
    chatBackend.latest.root();
    chatBackend.latest.seed(sid, [{ role: 'user', content: 'Can you make a launch cover for Kairos?' }, { role: 'assistant', content: 'Yes. Two things to settle first.' }]);
    await navigate('botsShell', { agentId: 'b-pia', sessionId: sid });
    await waitFor("document.querySelectorAll('.bv-chat .bots-log .bots-msg').length >= 2");

    // ================= 1. A question card in the bot's chat =====================================================================
    const CARD = '.bv-chat .bots-card-composer';
    const cardNow = async id => (await call(`/api/bot-cards?thread_id=${sid}`)).body.cards.find(c => c.id === id);
    const ask = async (title, questions) => {
      const made = (await call('/api/bot-cards/__fixture/open', 'POST', { kind: 'question', thread_id: sid, bot_id: 'b-pia', title, questions })).body;
      assert.ok(made.id, JSON.stringify(made));
      await js("document.dispatchEvent(new CustomEvent('kairos:bot-card')); true");
      await waitFor(`!!document.querySelector(${q(`${CARD} [data-card-id="${made.id}"]`)})`);
      return made.id;
    };
    const pick = label => js(`(() => { const n = [...document.querySelectorAll(${q(`${CARD} .bots-cards-option input`)})].find(i => i.value === ${q(label)}); if (!n) throw new Error('no choice ' + ${q(label)}); n.click(); return true; })()`);
    const answers = id => writes.filter(w => w.path === `/api/bot-cards/${id}/respond`).length;
    const first = await ask('Before I draw the cover', [
      { question: 'Which size?', header: 'Size', allow_custom: false, options: [{ label: 'Wide', description: 'For the site' }, { label: 'Square' }] },
      { question: 'Which colours?', header: 'Colours', multi_select: true, options: [{ label: 'Gold' }, { label: 'Ink' }, { label: 'Paper' }] },
      { question: 'What should the title say?', header: 'Title', options: [] }]);
    assert.match(await text(CARD), /Needs your answer/);
    assert.equal(await text(`${CARD} .bots-cards-prompt`), 'Which size?');
    assert.equal(await text(`${CARD} .bots-cards-option-hint`), 'For the site');
    assert.deepEqual(await overflow(), [], 'the question card overflows nothing');
    const cardWhole = () => js(`(() => { const c = document.querySelector(${q(CARD)}), box = c.closest('.bots-log') || c.parentElement.parentElement, r = c.getBoundingClientRect(), b = box.getBoundingClientRect(); return r.bottom <= b.bottom + 1; })()`);
    await until(cardWhole, 'the whole card is in sight, over the line that says the bot waits');
    await both('question');
    await pick('Wide');
    await click(`${CARD} [data-action="next"]`);
    await waitFor(`document.querySelector(${q(`${CARD} .bots-cards-prompt`)}).textContent === 'Which colours?'`);
    await pick('Gold'); await pick('Paper');
    await click(`${CARD} [data-action="next"]`);
    await waitFor(`document.querySelector(${q(`${CARD} .bots-cards-prompt`)}).textContent === 'What should the title say?'`);
    // The last question is still open: Submit says so and sends nothing.
    await click(`${CARD} [data-action="submit"]`);
    await waitFor(`document.querySelector(${q(`${CARD} .bots-cards-error`)})?.textContent === 'Answer every question first.'`);
    assert.equal(answers(first), 0, 'an unfinished answer is not sent');
    assert.equal((await cardNow(first)).status, 'pending');
    await js(`(() => { const n = document.querySelector(${q(`${CARD} .bots-cards-custom`)}); n.focus(); n.value = 'Kairos, ready'; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await click(`${CARD} [data-action="submit"]`);
    await until(async () => (await cardNow(first)).status === 'answered', 'the answers reach the bot');
    assert.deepEqual((await cardNow(first)).outcome.answers, { q1: 'Wide', q2: ['Gold', 'Paper'], q3: 'Kairos, ready' }, 'exactly what was chosen and typed');
    assert.equal(answers(first), 1, 'sent once');
    await waitFor(`!document.querySelector(${q(`${CARD} [data-card-id="${first}"]`)})`);
    const ROW = `.bv-chat .bots-card-row[data-card-id="${first}"]`;
    await waitFor(`document.querySelector(${q(ROW)})?.dataset.status === 'answered'`);
    assert.equal(await text(`${ROW} .bots-card-row-answers summary`), '3 answers', 'the chat keeps what was answered');
    // No browser triangle before words that open to more, and no caret on a skipped question.
    const opens = await js("[...document.querySelectorAll('#content details > summary')].filter(n => n.getClientRects().length).map(n => getComputedStyle(n).listStyleType)");
    assert.ok(opens.length && opens.every(kind => kind === 'none'), 'words that open to more have no triangle: ' + JSON.stringify(opens));
    await both('answered');
    const second = await ask('One more thing', [{ question: 'Add the date?', options: [{ label: 'Yes' }, { label: 'No' }] }]);
    await click(`${CARD} [data-action="skip"]`);
    await until(async () => (await cardNow(second)).status === 'skipped', 'Skip settles the card');
    await waitFor(`!document.querySelector(${q(`${CARD} [data-card-id="${second}"]`)})`);
    // A new conversation's first card while the bot's cards are answered slowly: what is drawn over it afterwards pushed its
    // lower edge under the line that says the bot waits.
    const late = (await call('/api/agents/b-pia/threads', 'POST', { title: 'Slow cards' })).body.id;
    chatBackend.latest.seed(late, [{ role: 'user', content: 'Can you make a launch cover for Kairos?' }, { role: 'assistant', content: 'Yes. Two things to settle first.' }]);
    demoState.slow = { '/api/bot-cards': 400 };   // from before it opens: the two reads of its cards then end one after the other
    try {
      await navigate('botsShell', { agentId: 'b-pia', sessionId: late });
      await waitFor("document.querySelectorAll('.bv-chat .bots-log .bots-msg').length >= 2");
      const slow = (await call('/api/bot-cards/__fixture/open', 'POST', { kind: 'question', thread_id: late, bot_id: 'b-pia', title: 'Before I draw the cover', questions: [
        { question: 'Which size?', header: 'Size', options: [{ label: 'Wide', description: 'For the site' }, { label: 'Square' }] }, { question: 'Which colours?', header: 'Colours', options: [{ label: 'Gold' }] }] })).body;
      await js("document.dispatchEvent(new CustomEvent('kairos:bot-card')); true");
      await waitFor(`!!document.querySelector(${q(`${CARD} [data-card-id="${slow.id}"]`)})`);
      await delay(1500);
      assert.ok(await cardWhole(), 'with slow answers too, the whole card stays over the line that says the bot waits');
      await call(`/api/bot-cards/${slow.id}/respond`, 'POST', { action: 'skip' });
    } finally { delete demoState.slow; }
    await navigate('botsShell', { agentId: 'b-pia', sessionId: sid });
    await waitFor(`!!document.querySelector(${q(ROW)})`);

    // ================= 2. A change of access level ============================================================================
    const level = async () => (await call('/api/bots-approvals/b-pia')).body.bot_mode;
    const SEG = '.bv-ac [data-row="approvals"] .bv-seg';
    const shown = () => js(`document.querySelector(${q(`${SEG} [aria-checked="true"]`)})?.dataset.level || ''`);
    await openPage('Access');
    await waitFor(`!!document.querySelector(${q(SEG)})`);
    assert.equal(await level(), 'full'); assert.equal(await shown(), 'full', 'Access shows the level the bot has');
    await click(`${SEG} [data-level="ask"]`);
    await until(async () => await level() === 'ask', 'lowering saves');
    await until(async () => await shown() === 'ask', 'and shows');
    assert.deepEqual(await js('window.__asked'), [], 'lowering needs no prompt');
    // Raising: the desktop app asks. No leaves everything as it was, and the page says so.
    await js('window.__accept = false; true'); await clearToasts();
    expected.push('Nothing was changed.');
    await click(`${SEG} [data-level="full"]`);
    await until(async () => (await toasts()).some(t => /Nothing was changed/.test(t)), 'the page says nothing changed');
    assert.deepEqual(await js('window.__asked'), ['full'], 'the desktop app was asked');
    assert.equal(await level(), 'ask', 'a no changes nothing');
    await until(async () => await shown() === 'ask', 'the page goes back to the saved level');
    await both('level');
    await js('window.__accept = true; true');
    await click(`${SEG} [data-level="full"]`);
    await until(async () => await level() === 'full', 'a yes raises it');
    await until(async () => await shown() === 'full', 'and shows');
    // The page has no way past the prompt: without the desktop app a raise is refused, and nothing is sent that could raise it.
    await click(`${SEG} [data-level="ask"]`);
    await until(async () => await level() === 'ask' && await shown() === 'ask', 'back to Ask');
    await js('window.__shell = window.jarvis.botApprovals; delete window.jarvis.botApprovals; true'); await clearToasts();
    expected.push('Raising approval needs the Kairos desktop app. Open it there.');
    await click(`${SEG} [data-level="full"]`);
    await until(async () => (await toasts()).some(t => /desktop app/.test(t)), 'the page says where it can be raised');
    assert.equal(await level(), 'ask', 'no desktop app, no raise');
    await js('window.jarvis.botApprovals = window.__shell; true');

    // ================= 3. A per-app grant =====================================================================================
    const access = async () => (await call('/api/bots/b-pia/access')).body;
    const states = async id => Object.fromEntries((await access()).apps.find(a => a.id === id).tools.map(t => [t.name, t.state]));
    const PAGE = '.bv-ac .bv-ac-conn[data-app="gh1"]';
    const SET = '.bv-card[data-view="settings"]';
    const openApps = async () => { await waitFor(`!!document.querySelector(${q(PAGE)})`); await click(PAGE); await waitFor(`!!document.querySelector(${q(`${SET} [data-app="gh1"] .bots-switch`)})`); };
    assert.equal(await text(`${PAGE} .bv-row-detail`), '3 of 3 tools allowed', 'Access says what the app may do');
    await openApps();
    assert.equal(await js("document.querySelectorAll('.bv-card.side-panel:not([hidden])').length"), 1, 'the apps open in the one side card');
    await click(`${SET} [data-scope="gh1"] [data-value="read"]`);
    await until(async () => (await access()).grants?.connector_scopes?.gh1 === 'read', 'read only is saved');
    assert.deepEqual(await states('gh1'), { list_issues: 'on', create_issue: 'off', frobnicate: 'off' }, 'it may look, not change, and a tool of unknown effect is refused');
    assert.deepEqual(await states('google'), { google_calendar: 'on' }, 'the other app is as it was');
    assert.equal(await js(`document.querySelector(${q(`${SET} [data-app="down1"] .bots-switch`)}).disabled`), true, 'an app that is not available cannot be switched on');
    await both('grant');
    // Closing goes back to Access, which reads what was saved.
    const close = async () => { await click(`${SET} .sp-close`); await waitFor(`!!document.querySelector(${q(PAGE)})`); };
    await close();
    await waitFor(`document.querySelector(${q(`${PAGE} .bv-row-detail`)})?.textContent === '1 of 3 tools allowed'`);
    await openApps();
    await click(`${SET} [data-app="gh1"] .bots-switch`);
    await until(async () => (await access()).grants.connector_scopes.gh1 === 'off', 'off is saved');
    assert.deepEqual(await states('gh1'), { list_issues: 'off', create_issue: 'off', frobnicate: 'off' });
    // A refused save: the reason shows, and the switch goes back to what is saved.
    demoState.botsGrants.failNext = 'refuse'; await clearToasts();
    expected.push('github is not available, so it cannot be switched on.');
    await click(`${SET} [data-app="gh1"] .bots-switch`);
    await until(async () => (await toasts()).length > 0, 'the refusal is shown');
    await until(() => js(`document.querySelector(${q(`${SET} [data-app="gh1"] .bots-switch`)})?.getAttribute('aria-checked') === 'false'`), 'the switch went back');
    assert.equal((await access()).grants.connector_scopes.gh1, 'off', 'still off where it counts');
    await close();
    await waitFor(`document.querySelector(${q(`${PAGE} .bv-row-detail`)})?.textContent === 'Off'`);
    assert.equal(await level(), 'ask', 'a grant does not touch the level');
    assert.deepEqual(await overflow(), [], 'Access overflows nothing');
    // The outward switches: what is on and the button beside each other, on one line.
    const outward = await js("[...document.querySelectorAll('.bv-ac [data-row=\"post\"], .bv-ac [data-row=\"spend-money\"], .bv-ac [data-row=\"delete-for-good\"]')].map(n => { const s = n.querySelector('.bv-ac-state').getBoundingClientRect(), b = n.querySelector('.bv-ac-hold, .bv-btn').getBoundingClientRect(); return s.right <= b.left && Math.abs(s.top + s.height / 2 - b.top - b.height / 2) <= 2; })");
    assert.deepEqual(outward, [true, true, true], 'Off and Hold to allow share a line');
    await both('access');

    assert.deepEqual((await toasts()).filter(t => !expected.some(e => t.includes(e))), [], 'no unexpected error toast');
    assert.deepEqual(await js('window.__errs'), [], 'no script errors in the page');
  } finally {
    await js("document.documentElement.classList.remove('electron-shell'); if (window.jarvis) delete window.jarvis.botApprovals; true").catch(() => {});
    await restore();
  }
};
