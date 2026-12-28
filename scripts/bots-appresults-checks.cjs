// What a connected app made, and its price, in a bot's chat, in a room and in Kip's (Designs/Chats/Connected apps, boards Bot and
// Kip; host feature chat_app_results). Run: node scripts/run-electron-test.cjs ui-smoke --bots-appresults-only
//   chat      a saved clip and three pictures under a bot's words, the same views as in Chats; a live one, its Stop, and
//             "Make another" sent as the person's own message in this chat.
//   price     the approval of a paid call: its price, Deny and Allow only, never a remembered yes; the whole request in a fold.
//   screen    an app's own screen: the very same page while its reply is written, once it is saved, and when another message comes.
//   Kip       the same card on Kip's page.
// The rules and Chats' own screens: scripts/test_chat_app_result.cjs, scripts/app-results-checks.cjs. Everything is made up.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');
const chatBackend = require('./fixtures/bots-chat-backend.cjs');

const APP = { product: 'higgsfield', name: 'Higgsfield', mark: 'H', color: '#26262B', account: 'Studio North', kind: 'connector' };
const AGAIN = 'The same request was sent on December 3 at 4:05:06 PM and got no answer, so it may already have been made and paid for.';
const PAID = { app: { name: 'Higgsfield', mark: 'H', color: '#26262B' }, makes: { what: '1 video, 8 seconds, 16:9', words: 'Snow falls on the ridge, the lamp in the hut flickers.' }, price: { amount: 18, unit: 'credits', left: 214 }, files: ['Ridge 1.png'],
  says: [{ about: 'price', text: 'Higgsfield says this costs 18 credits.' }, { about: 'again', text: AGAIN }, { about: 'files', text: 'This sends Ridge 1.png from this chat to Higgsfield.' }] };

module.exports = async ({ js, waitFor, delay, navigate, win, capture, demoState, base, liveRuns, liveBroadcast, liveFinish }) => {
  const q = JSON.stringify, NOW = Math.floor(Date.now() / 1000);
  const call = (path, method, body) => js(`fetch(${q(path)}, { method: ${q(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body === undefined ? 'undefined' : q(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  const both = async name => {
    for (const mode of ['default', 'night']) { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(450); await capture(`bots-appresults-${name}-${mode === 'night' ? 'night' : 'parchment'}`); }
  };
  const record = (n, extra) => ({ v: 1, id: `ar_bot_${n}`, tool: 'mcp__higgsfield__generate', at: NOW - 100 + n, app: APP, action: 'Generated', state: 'done', progress: null, text: '', media: [], links: [], data: null, view: null, job: null, makes: true, ...extra });
  const picture = (key, url) => ({ key, id: `f${key}`, kind: 'image', name: `Ridge ${key}.png`, mime: 'image/png', size: 2000, state: 'ready', url: `/chat-files/${url.repeat(24)}` });
  const restore = await isolateBotsCheck({ js, demoState }, { botsChat: undefined, botsFdBot: undefined, botsFdWork: { tasks: [], up_next: [], coming_up: [], log: [], watch: { state: 'idle', enabled: true }, reports: {} }, hostFeatures: { ...(demoState.hostFeatures || {}), bots_redesign: true, chat_app_results: true } });
  const hook = chatBackend.hooks.live;
  chatBackend.hooks.live = {
    start(sid, turnId, prompt) {
      liveRuns[sid] = { turnId, sessionTitle: 'Chat', prompt, text: '', startedAt: Date.now() / 1000, status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], appResults: [], handoffs: null, runId: null, error: null, revision: 1 };
      liveBroadcast({ type: 'started', sessionId: sid, run: structuredClone(liveRuns[sid]) });
    },
    finish(sid, status) { liveFinish(sid, status); }, text: sid => liveRuns[sid]?.text || '',
  };
  try {
    demoState.botsLive = true;
    win.setContentSize(1440, 900);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await js("fetch('/api/agents').then(r => r.json()).then(() => true)");
    Object.assign(demoState.botsCore.agents[0], { name: 'Pia', role: 'Designer', enabled: true, hidden: false });
    const bot = demoState.botsCore.agents[0].id;
    await js("document.documentElement.classList.add('electron-shell'); import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");
    await waitFor("document.documentElement.dataset.appMode === 'bots'");
    const sid = (await call(`/api/agents/${bot}/threads`, 'POST', { title: 'Ridge clip' })).body.id;
    chatBackend.latest.root();
    chatBackend.latest.seed(sid, [
      { role: 'user', content: 'Two pictures for the ridge walk.' },
      { role: 'assistant', content: 'The harbour first, then the skyline.', app_results: [record(1, { media: [picture('1', 'a'), picture('2', 'b')], cost: { amount: 4, unit: 'credits' } })] },
      { role: 'user', content: 'Make the clip from the first one.' },
      { role: 'assistant', content: 'Here it is. The snow is slow, so the words stay readable.', app_results: [record(2, { cost: { amount: 18, unit: 'credits' },
        media: [{ key: 'v', id: 'fv', kind: 'video', name: 'Ridge clip.webm', mime: 'video/webm', size: 9000, state: 'ready', url: `/chat-files/${'d'.repeat(24)}` }] })] }]);
    await navigate('botsShell', { agentId: bot, sessionId: sid });
    await waitFor("document.querySelectorAll('.bots-log .ar').length === 2 && !!document.querySelector('.bots-log .ar .mr-video') && document.querySelector('.bots-log .ar-large img')?.naturalWidth > 0");
    await delay(600);
    const shown = await js(`[...document.querySelectorAll('.bots-log .ar')].map(r => ({ label: r.getAttribute('aria-label'), buttons: [...r.querySelectorAll('.ar-btn')].map(b => b.textContent), under: r.closest('.bots-msg').textContent.includes('Higgsfield'), fits: r.getBoundingClientRect().right <= document.querySelector('.bots-log').getBoundingClientRect().right }))`);
    assert.deepEqual(shown, [{ label: 'Higgsfield, Studio North, 2 pictures, 4 credits', buttons: ['Use in Studio', 'Make another'], under: true, fits: true },
      { label: 'Higgsfield, Studio North, 1 video, 18 credits', buttons: ['Use in Studio', 'Make another'], under: true, fits: true }]);
    await both('chat');
    await js("document.querySelector('.bots-log .ar').scrollIntoView({ block: 'center' }), true"); await delay(300);
    await capture('bots-appresults-pictures-night');

    // Make another: the person's own message, here; the live one works in the reply, with its Stop.
    await js("[...document.querySelectorAll('.bots-log .ar .ar-btn')].find(b => b.textContent === 'Make another').click(), true");
    await waitFor("[...document.querySelectorAll('.bots-log .bots-msg')].some(m => m.textContent.includes('Make another one like the attached one with the same app.')) && !!document.querySelector('.bots-live')");
    const run = liveRuns[sid], value = record(3, { state: 'running', at: Date.now() / 1000 - 20, expects: { count: 2, kind: 'picture', ratio: '4:5' }, progress: { value: 1, total: 2 }, media: [picture('1', 'a')], job: { id: 'j', state: 'pending' } });
    run.appResults = [value]; run.revision++;
    liveBroadcast({ type: 'app_result', sessionId: sid, turnId: run.turnId, revision: run.revision, value });
    await waitFor("!!document.querySelector('.bots-live .ar[data-state=working]')"); await delay(500);
    assert.match(await js("document.querySelector('.bots-live .ar .ar-state').textContent"), /^1 of 2 · 2\d sStop$/);
    await both('working');
    await js("document.querySelector('.bots-live .ar-stop').click(), true");
    for (let i = 0; i < 40 && !liveRuns[sid]?.stopping && liveRuns[sid]?.status === 'processing'; i++) await delay(50);
    assert.ok(liveRuns[sid]?.stopping || liveRuns[sid]?.status !== 'processing', 'Stop in the line stops the turn');
    if (liveRuns[sid]?.status === 'processing') liveFinish(sid, 'stopped');
    await delay(500);

    // An app's own screen. The conversation is drawn anew when the reply is saved and for every message; the page is not loaded again.
    const walk = { ...record(4, { tool: 'mcp__fernway__plan_walk', at: Date.now() / 1000, action: 'Planned a walk', text: 'Lake loop: 14.2 km.', view: { state: 'ready', border: null, domains: [], can_call: true } }), id: `ar_${'7'.padStart(32, '0')}`,
      app: { product: 'fernway', name: 'Fernway', mark: 'F', color: '#0E7A63', account: 'Personal', kind: 'connector' } };
    const inside = code => win.webContents.mainFrame.framesInSubtree.find(frame => /\/api\/app-results\/.*\/frame$/.test(frame.url)).executeJavaScript(code, true);
    Object.assign(demoState, { appScreens: true, asOn: true, asAlso: { [sid]: walk } });
    await js("import('/static/js/chatAppResult.js').then(m => { m.forgetAppResultFeatures(); return true; })");
    const turnId = 'walk-turn';
    chatBackend.hooks.live.start(sid, turnId, 'A walk for Saturday?');
    Object.assign(liveRuns[sid], { appResults: [walk], text: 'The Lake loop fits.', revision: 2 });
    liveBroadcast({ type: 'app_result', sessionId: sid, turnId, revision: 2, value: walk });
    await waitFor("!!document.querySelector('.bots-live .as-app iframe') && !document.querySelector('.bots-live .as-app.is-loading')", 15000);
    await inside('window.kept = 1');
    chatBackend.latest.seed(sid, [{ role: 'user', content: 'A walk for Saturday?' }, { role: 'assistant', content: 'The Lake loop fits.', app_results: [walk] }]);
    liveFinish(sid);
    await waitFor("!document.querySelector('.bots-live') && !!document.querySelector('.bots-log .as-app iframe')"); await delay(700);
    assert.deepEqual([await inside('window.kept'), await js("document.querySelectorAll('.as-app iframe').length")], [1, 1], 'the same page once the reply is saved');
    await both('screen');
    chatBackend.latest.seed(sid, [{ role: 'user', content: 'Thank you.' }, { role: 'assistant', content: 'Have a good walk.' }]);
    chatBackend.hooks.live.start(sid, 'after-turn', 'Thank you.'); await waitFor("!!document.querySelector('.bots-live')"); liveFinish(sid);
    await waitFor("document.querySelector('.bots-log').textContent.includes('Have a good walk.')"); await delay(700);
    assert.equal(await inside('window.kept'), 1, 'and when another message comes');
    Object.assign(demoState, { appScreens: false, asOn: false, asAlso: null });
    await js("import('/static/js/chatAppResult.js').then(m => { m.forgetAppResultFeatures(); return true; })");

    // The price, on the bot's own approval card.
    const ask = async (thread, details, more = {}) => (await call('/api/bot-cards/__fixture/open', 'POST', { kind: 'approval', thread_id: thread, bot_id: bot, title: 'Generate video', details: { target: '', tool: 'mcp__higgsfield__generate', lines: [{ label: 'prompt', value: PAID.makes.words }], ...details }, ...more })).body;
    const card = await ask(sid, { summary: `Higgsfield says this costs 18 credits.\n${AGAIN}\nThis sends Ridge 1.png from this chat to Higgsfield.`, paid: PAID });
    await js("document.dispatchEvent(new CustomEvent('kairos:bot-card')); true");
    await waitFor("!!document.querySelector('.bv-paid .permission-price')"); await delay(700);
    const read = () => js(`(() => { const c = document.querySelector('.bv-paid'); return { head: c.querySelector('.bv-paid-head').textContent, well: [...c.querySelector('.bv-paid-well').children].map(n => n.textContent), notes: [...c.querySelectorAll('.permission-more')].map(n => n.textContent),
      price: [...c.querySelector('.permission-price').children].map(n => n.textContent), buttons: [...c.querySelectorAll('.bots-cards-actions button')].map(b => b.textContent), fold: c.querySelector('details').open }; })()`);
    assert.deepEqual(await read(), { head: 'Permission neededHHiggsfield', well: ['1 video, 8 seconds, 16:9', '“Snow falls on the ridge, the lamp in the hut flickers.”'], notes: ['Sends Ridge 1.png from this chat to Higgsfield.', AGAIN],
      price: ['18 credits', '196 left after this'], buttons: ['Deny', 'Allow'], fold: false }, 'the card offers no always, though the fixture gave the choice');
    assert.equal(await js("document.querySelectorAll('.bots-card-composer .kn-card').length + [...document.querySelectorAll('.bots-card-row.is-in-card')].filter(n => n.getClientRects().length).length"), 0, 'one card, with one head');
    await both('price');
    await js("document.querySelector('.bv-paid [data-action=allow-once]').click(), true");
    await waitFor("!document.querySelector('.bv-paid')");
    assert.deepEqual(demoState.botsCards.cards.filter(one => one.id === card.id).map(one => one.status), ['allowed']);

    // Set aside with less left than it costs (services/parked_steps.py `only_no`): it says so, and offers no yes.
    const less = await ask(sid, { summary: 'Higgsfield says this costs 1,000 credits, and only 214 are left.' }, { parked: true, only_no: true });
    await js("document.dispatchEvent(new CustomEvent('kairos:bot-card')); true");
    await waitFor("document.querySelector('.bots-card-composer')?.textContent.includes('only 214 are left')"); await delay(400);
    assert.deepEqual(await js("(() => { const c = document.querySelector('.bots-card-composer .kn-card'); return [c.querySelector('.kn-kind').textContent, [...c.querySelectorAll('.bots-cards-actions button')].map(b => b.textContent)]; })()"), ['Not enough credits', ['Deny']]);
    await both('less');
    await js("document.querySelector('.bots-card-composer [data-action=deny]').click(), true");
    await waitFor("!document.querySelector('.bots-card-composer')?.textContent.includes('only 214 are left')");
    assert.deepEqual(demoState.botsCards.cards.filter(one => one.id === less.id).map(one => one.status), ['denied']);

    // Kip's page.
    await call('/api/front-desk/ensure', 'POST', {});
    demoState.botsFdBot.page = { designed: true, notices: true, reminders: true, contact_rules: true, prep_status: true };
    await call('/api/front-desk/onboarding', 'POST', { action: 'skip_all' });
    const main = (await call('/api/front-desk/companion', 'GET')).body.main_thread_id;
    chatBackend.latest.seed(main, [{ role: 'user', content: 'The market needs a short clip for the shop window.' }, { role: 'assistant', content: 'I can turn the first poster into 8 seconds of falling snow.' }]);
    await ask(main, { summary: 'Higgsfield says this costs 18 credits.', paid: { ...PAID, files: [] } });
    await js("import('/static/js/app.js').then(m => m.switchMode('kairos')).then(() => true)");
    await js("document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'kip' } })), true");
    await waitFor("!!document.querySelector('.is-companion .bv-paid .permission-price')"); await delay(900);
    assert.deepEqual((await read()).buttons, ['Deny', 'Allow']);
    await both('kip');
  } finally { chatBackend.hooks.live = hook; Object.assign(demoState, { appScreens: false, asOn: false, asAlso: null }); await js("import('/static/js/chatAppResult.js').then(m => { m.forgetAppResultFeatures(); return true; })").catch(() => {}); await restore(); }
};
