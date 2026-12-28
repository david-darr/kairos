// A bot that answers in an ordinary chat (host feature chat_bot; static/js/chatBot.js). Run with `ui-smoke.cjs --chat-bot-only`;
// the full run includes it. Pictures go to CHAT_BOT_SHOTS (default data/ui-review/chat-bot). A stand-in backend answers the
// routes of routes/chat_bot_routes.py (tested for real in test_chat_bot.py) while demoState.chatBot is set.
// CHAT_BOT_LOOK=night or parchment runs one look, so the two can run side by side.
// Checked, Night and Parchment, at 1440, 900 and 420:
//   off      nothing of it shows while the feature is off
//   in       the + card's row, the pick card (loading, error, empty, Find), the card to read before a bot joins, Add
//   chat     the line, the reply's head, the prompt's words, the row under it, a send, one message for Kairos
//   card     what the bot has here, Switch, Remove with Undo
//   bars     later, busy, off, archived, no model, deleted, moved, failed
//   lists    the face and the project in the Chats card
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const face = (id, name, job, color) => ({ id, name, job, color, avatar: { v: 4, shape: 'round', color, eyes: 'round', glasses: 'none', extra: 'none', texture: 'none' }, avatar_image: null, mascot: true, mascot_expression: null, revision: 1 });
const BOTS = [face('cb-pia', 'Pia', 'Designer', '#e7a3a0'), face('cb-max', 'Max', 'Research', '#9fb4d8'), face('cb-ola', 'Ola', 'Writer', '#a8c49a'), face('cb-rex', 'Rex', 'Support', '#d8b26a')];
const MORE = ['Tess', 'Gus', 'Ines', 'Bo', 'Finn'].map((name, i) => face(`cb-x${i}`, name, ['Planner', 'Bookkeeper', 'Recruiter', 'Editor', 'Tester'][i], '#b9a6d3'));

// Pia's own list, while a check says she picks a model for each message (services/bot_model_choice.py).
const listed = (key, name, mark, account, extra = {}) => ({ key, endpoint_id: key.split('|')[0], model: key.split('|')[1], name, mark, account, provider: account.split(' ')[0], kind: 'claude_cli', ok: true, why: null, ...extra });
const PICKS = [listed('m1|claude-sonnet-5-6', 'Sonnet 5.6', 'claude', 'Claude · Work'), listed('m1|claude-opus-5-6', 'Opus 5.6', 'claude', 'Claude · Work'), listed('gpt|mini', 'GPT mini', 'openai', 'ChatGPT · Personal', { kind: 'codex_cli' })];
const FLASH = listed('gem|flash', 'Gemini Flash', 'gemini', 'Gemini', { kind: 'api' });

function backend({ state, liveRuns, liveBroadcast, liveChunk, liveFinish, now }) {
  const log = [], projects = [{ id: 'po', name: 'Orbit launch' }, { id: 'pb', name: 'Bike shop' }];
  const ask = (content, ts) => ({ role: 'user', content, ts }), said = (content, ts, by) => ({ role: 'assistant', content, ts, ...(by ? { answered_by: { id: by.id, name: by.name, job: by.job } } : {}) });
  let turns = 0;   // never used twice: the page rightly ignores a turn it saw end
  const seed = () => ({ bots: BOTS, status: {}, bot: null, project: 'po', pending: null, waiting: null, deleted: null, moved: null, turn: 0, choice: null, pinned: null, hold: null,
    messages: [ask('What is left before the launch page goes live?', now - 900), said('Three things: the cover picture, the first line, and the sign-up button. The cover is the biggest.', now - 880)] });
  const d = () => (state.chatBotData ||= seed());
  const named = id => projects.find(p => p.id === id) || null;
  const bot = id => d().bots.find(b => b.id === id) || null;
  const words = () => { const usable = d().choice.filter(m => m.ok).length, pin = d().choice.find(m => m.key === d().pinned); return !usable ? 'Not connected' : pin?.name || `${d().choice.length} models`; };
  const choosing = b => b && d().choice ? { model_choice: { on: true, count: d().choice.length, usable: d().choice.filter(m => m.ok).length, models: d().choice, pinned: d().pinned }, model_hold: d().hold } : d().hold ? { model_hold: d().hold } : {};
  const holdPacket = hold => liveBroadcast({ type: 'bot_model_hold', sessionId: 'cb1', hold });
  const start = by => { const run = liveRuns.cb1 = { turnId: `cb-${++turns}`, sessionTitle: 'Orbit launch page', prompt: d().messages.findLast(m => m.role === 'user').content, text: '', startedAt: Date.now() / 1000, status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1, answeredBy: by ? { id: by.id, name: by.name, job: by.job } : { id: null, name: 'Kairos' } }; liveBroadcast({ type: 'started', sessionId: 'cb1', run: structuredClone(run) }); };
  const view = () => { const b = d().bot && bot(d().bot); const status = !b ? 'kairos' : d().status[b.id] || 'ready';
    return { session_id: 'cb1', can_change: true, bot: b, status, pending: d().pending, waiting: d().waiting, deleted: d().deleted, moved: d().moved, model: b ? { endpoint_id: 'm1', model: 'claude-sonnet-5-6', connected: status !== 'no_model', name: status === 'no_model' ? 'Not connected' : d().choice ? words() : 'Sonnet 5.6' } : null, ...choosing(b), approvals: b ? 'Asks first' : null, approval_mode: b ? 'ask' : null }; };
  const line = (b, before) => { const l = { role: 'assistant', kind: 'answerer', display_only: true, ts: Date.now() / 1000, content: b ? `${b.name} answers from here` : 'Kairos answers from here', answerer: { id: `l${++d().turn}`, bot: b, before, undo: true } }; d().messages.push(l); };
  const change = id => { const before = d().bot ? bot(d().bot) : null; d().bot = id; d().deleted = null; line(id ? bot(id) : null, before); };
  const packet = () => liveBroadcast({ type: 'chat_bot', sessionId: 'cb1' });
  const row = () => ({ id: 'cb1', title: 'Orbit launch page', created_at: now - 7200, updated_at: now - 60, starred: false, message_count: 4, model_endpoint_id: 'm1', project_id: d().project, attached_agent_id: d().bot, parent_id: null, root_id: null });
  const access = b => ({ bot: b, status: 'ready', model: { name: 'Sonnet 5.6' }, brings: { approvals: 'Asks first', approval_mode: 'ask', connections: ['Canva', 'Google Drive'], memory: 'Its own notes' },
    gives: { project: named(d().project), folder: 'orbit-launch', messages: 'Everything said here' }, not_shared: ['GitHub'] });
  return {
    log, data: d, packet, change, running: () => liveRuns.cb1?.status === 'processing',
    /** Work nobody typed waits, for a reason that is not a model (services/bot_model_holds.py NOT_MODELS). */
    hold(reason, title, body, status = {}) { d().hold = { id: 'h1', bot_id: 'cb-pia', bot_name: 'Pia', kind: 'chat', state: 'waiting', reason, index: d().messages.length - 1, title, body, fix: [] }; d().status = status; holdPacket(d().hold); packet(); },
    ask(permission) { const run = liveRuns.cb1; run.permission = permission; run.revision++; liveBroadcast({ type: 'update', sessionId: 'cb1', turnId: run.turnId, revision: run.revision, changes: { permission } }); },
    start() { state.chatBot = true; state.chatBotData = seed(); state.fieldReports = [...(state.fieldReports || []), 'chat_bot']; log.length = 0; },
    stop() { for (const key of Object.keys(state)) if (key.startsWith('chatBot')) delete state[key]; state.fieldReports = (state.fieldReports || []).filter(n => n !== 'chat_bot'); delete liveRuns.cb1; },
    reply(text, by, more = {}) { liveChunk('cb1', text); d().messages.push({ ...said(text, Date.now() / 1000, by), ...more }); liveFinish('cb1'); },
    /** The turn that runs finds none of her models: it ends without a word and its message waits (services/chat_live.py). */
    wait(more = {}) {
      const index = d().messages.findLastIndex(m => m.role === 'user');
      d().hold = { id: 'h1', bot_id: 'cb-pia', bot_name: 'Pia', kind: 'chat', state: 'waiting', reason: 'signed_out', index, title: "None of Pia's models is connected", body: 'This job is waiting. Claude · Work needs you to sign in again.', fix: [{ endpoint_id: 'm1', account: 'Claude · Work', provider: 'Claude', kind: 'claude_cli', name: 'Sonnet 5.6', why: 'signed_out' }], ...more };
      d().status = { 'cb-pia': 'no_model' }; d().choice = d().choice.map(m => ({ ...m, ok: false, why: 'signed_out' }));
      holdPacket(d().hold); liveFinish('cb1', 'stopped'); packet();
    },
    serve(url, req, res) {
      if (!state.chatBot) return false;
      const json = (value, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); return true; };
      const body = then => { let text = ''; req.on('data', c => { text += c; }); req.on('end', () => then(JSON.parse(text || '{}'))); return true; };
      const p = url.pathname, get = req.method === 'GET';
      if (/^\/api\/chat-bot\/bots\/[^/]+\/chats$/.test(p)) return json({ chats: [{ id: 'cb1', title: 'Orbit launch page', updated_at: now, project: 'Orbit launch' }, { id: 'cb2', title: 'Spring window poster', updated_at: now, project: 'Bike shop' }] });
      if (state.chatBot === 'bots') return false;   // the Bots page's own check: only the route above
      if (p === '/api/projects' && get) return json(projects);
      if (p === '/api/sessions' && get && !url.searchParams.get('agent_id')) return json([row(), { ...row(), id: 'cb2', title: 'Compare tyre prices', project_id: 'pb', attached_agent_id: null, updated_at: now - 4000 }]);
      if (p === '/api/agents' && get) return json(d().bots.map(b => ({ ...b, role: b.job, status: 'idle', enabled: d().status[b.id] !== 'off', hidden: false })));
      const agent = /^\/api\/agents\/(cb-\w+)$/.exec(p);
      if (agent && req.method === 'PATCH') return body(b => { log.push({ path: p, body: b }); delete d().status[agent[1]]; json(bot(agent[1])); });
      if (p === '/api/sessions/cb1' && get) return json({ ...row(), permission_mode: 'base', messages: d().messages, answerer: view(), answer_faces: Object.fromEntries(d().bots.map(b => [b.id, b])) });
      if (p === '/api/sessions/cb1/model' && !get && d().choice) return body(b => { log.push({ path: p, body: b }); d().pinned = b.model_endpoint_id ? `${b.model_endpoint_id}|${b.model_override}` : null; json({ ok: true, model_override: b.model_override ?? null }); });
      if (/^\/api\/sessions\/cb1\/(family|rail)$/.test(p) && get && d().child) {   // a chat it started that waits for its bot (services/chat_family.py)
        const self = { id: 'cb1', title: 'Orbit launch page', parent_id: null, level: 1, status: 'done', line: '', updated_at: now, children: [{ id: 'cb3', title: 'Compare three printers', parent_id: 'cb1', level: 2, status: 'waiting', held: true, line: d().child, updated_at: now, children: [] }] };
        const tree = { id: 'cb1', root_id: 'cb1', level: 1, max_depth: 3, parent: null, self };
        return json(p.endsWith('family') ? tree : { id: 'cb1', family: tree, where: 'This computer', folder: { kind: 'vault', name: 'Vault', path: 'C:\\vault' }, branch: null, project: null, model: { name: 'Sonnet 5.6', model: '' }, permission: 'Base', connectors: { on: 0, reconnect: 0, items: [] } });
      }
      if (p === '/api/sessions/cb1/rewind') return body(b => { log.push({ path: p, body: b }); d().messages = d().messages.slice(0, b.keep); json({ ok: true }); });
      if (p === '/api/runs/run-pia') return json({ id: 'run-pia', started_at: now - 250, ended_at: now, cost_usd: .38 });
      if (p === '/api/bots/cb-pia/models' && d().choice) return json({ bot_id: 'cb-pia', offered: true, on: true, default: d().choice[0], models: d().choice, usable: 3, connected: true, max: 12 });
      if (p === '/api/bots/cb-pia/models/addable') return json({ accounts: [{ account: 'Gemini', kind: 'api', models: [{ ...FLASH, listed: false }] }] });
      if (/^\/api\/bot-model-holds\/h1\/(use|retry|cancel)$/.test(p)) return body(b => {
        log.push({ path: p, body: b }); d().hold = null;
        if (p.endsWith('/cancel')) { d().messages.push({ role: 'assistant', kind: 'stopped', display_only: true, content: 'You cancelled this.', ts: Date.now() / 1000 }); json({ cancelled: true }); packet(); return; }
        d().status = {}; if (d().choice) d().choice = [...d().choice, FLASH];
        json({ hold: { id: 'h1', bot_id: 'cb-pia', bot_name: 'Pia', state: 'going', ...(d().choice ? { title: 'Starting with Gemini Flash', body: 'Gemini is connected.' } : { title: 'Starting with Sonnet 5.6', body: '' }) } }); start(bot('cb-pia'));
      });
      if (p === '/api/sessions/cb1/project') return body(b => { log.push({ path: p, body: b }); d().project = b.project_id; d().moved = null; json({ ok: true }); });
      if (p === '/api/chat/attachments' && !get) { req.resume(); return json({ id: 'cb-file', filename: 'board.txt' }); }
      if (p === '/api/chat/validate-attachments') return body(b => { log.push({ path: p, body: b }); json({ ok: true }); });
      if (p === '/api/chat/live' && !get) return body(b => {
        log.push({ path: p, body: b });
        if (b.replace_from != null) { if (state.chatBotRefuse) return void json({ detail: state.chatBotRefuse }, 409); d().messages = d().messages.slice(0, b.replace_from); }
        d().messages.push(ask(b.message, Date.now() / 1000));
        if (state.chatBotBusy && b.answer_by !== 'kairos') { d().waiting = { index: d().messages.length - 1, busy: 3 }; json({ turn_id: null, queued: true, reason: 'capacity', message_index: d().waiting.index }); return; }
        const run = liveRuns.cb1 = { turnId: `cb-${++turns}`, sessionTitle: 'Orbit launch page', prompt: b.message, text: '', startedAt: Date.now() / 1000, status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1, answeredBy: b.answer_by === 'kairos' || !d().bot ? { id: null, name: 'Kairos' } : { id: d().bot, name: bot(d().bot).name, job: bot(d().bot).job } };
        liveBroadcast({ type: 'started', sessionId: 'cb1', run: structuredClone(run) }); json({ turn_id: run.turnId });
      });
      if (!p.startsWith('/api/chat-bot')) return false;
      if (p === '/api/chat-bot/bots') { const answer = () => state.chatBotFail ? json({ detail: 'no' }, 503) : json({ bots: d().bots.map(b => ({ ...b, status: b.id === 'cb-rex' ? 'off' : d().status[b.id] || 'ready', model: 'Sonnet 5.6' })) });
        if (state.chatBotDelay) { setTimeout(answer, state.chatBotDelay); return true; } return answer(); }
      if (p === '/api/chat-bot/chats/cb1/access') { const answer = () => json(access(bot(url.searchParams.get('bot_id')))); if (state.chatBotSlowAccess) { setTimeout(answer, state.chatBotSlowAccess); return true; } return answer(); }
      if (get) return json(view());
      return body(b => {
        log.push({ path: p, body: b });
        if (state.chatBotFail) { json({ detail: 'no' }, 500); return; }
        if (p.endsWith('/undo')) { if (d().pending) d().pending = null; else { const last = d().messages.findLast(m => m.kind === 'answerer'); d().messages = d().messages.filter(m => m !== last); d().bot = last.answerer.before?.id || null; } json(view()); return; }
        if (p.endsWith('/ask-kairos')) { d().waiting = null; d().hold = null; const run = liveRuns.cb1 = { turnId: `cb-${++turns}`, sessionTitle: 'Orbit launch page', prompt: d().messages.findLast(m => m.role === 'user').content, text: '', startedAt: Date.now() / 1000, status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1, answeredBy: { id: null, name: 'Kairos' } };
          liveBroadcast({ type: 'started', sessionId: 'cb1', run: structuredClone(run) }); json(view()); return; }
        if (liveRuns.cb1?.status === 'processing') d().pending = { bot: b.bot_id ? bot(b.bot_id) : null }; else change(b.bot_id);
        json(view());
      });
    },
  };
}

module.exports = async ({ js, win, waitFor, delay, navigate, bot, demoState, root }) => {
  const folder = process.env.CHAT_BOT_SHOTS || path.join(root, 'data', 'ui-review', 'chat-bot');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const shot = async name => { await delay(400); fs.writeFileSync(path.join(folder, `${name}.png`), (await win.webContents.capturePage()).toPNG()); };
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw Error('Nothing at ' + ${q(selector)}); n.focus(); n.click(); return true; })()`);
  const text = selector => js(`(document.querySelector(${q(selector)})?.innerText || '').replace(/\\s+/g, ' ').trim()`);
  const has = (selector, words) => waitFor(`!!document.querySelector(${q(selector)})?.getClientRects().length && (document.querySelector(${q(selector)})?.innerText || '').replace(/\\s+/g, ' ').includes(${q(words)})`);
  const shown = selector => js(`!!document.querySelector(${q(selector)})?.getClientRects().length`);
  const press = (scope, label) => js(`(() => { const b = [...document.querySelectorAll(${q(scope + ' button')})].find(n => n.innerText.trim() === ${q(label)}); if (!b) throw Error('No button ' + ${q(label)}); b.click(); return true; })()`);
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const refreshFeatures = () => js("Promise.all([import('/static/js/fieldFeatures.js'), import('/static/js/chatBot.js')]).then(async ([f, a]) => { await f.fieldFeatures({ fresh: true }); return a.chatBotOn(); })");
  const placeholder = () => js("document.querySelector('#chat-input').placeholder");
  const open = async () => { await navigate('chat', { sessionId: 's1' }); await navigate('chat', { sessionId: 'cb1' }); await waitFor("document.querySelector('#chat-messages')?.dataset.sessionId === 'cb1' && !!document.querySelector('#chat-messages .msg.assistant')"); await delay(150); };
  const reset = async (more = {}, bar = null) => { bot.stop(); bot.start(); const d = bot.data(); if (more.bot) { d.bot = more.bot; bot.change(more.bot); d.messages.at(-1).answerer.before = null; } Object.assign(d, more); await open(); if (bar) await has('.cb-bar', bar); };
  const send = words => js(`(() => { const n = document.querySelector('#chat-input'); n.value = ${q(words)}; n.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#chat-send').click(); return true; })()`);
  // The reply is drawn a moment before its request arrives, so what was asked is waited for.
  // The page draws the running turn before its message has reached the server: an answer sooner than that would go nowhere.
  const reply = async (...said) => { for (let i = 0; i < 100 && !bot.running(); i++) await delay(50); assert.ok(bot.running(), 'a turn runs that can be answered'); bot.reply(...said); };
  const asked = async (from = 0) => { for (let i = 0; i < 100; i++) { const found = bot.log.slice(from).findLast(l => l.path === '/api/chat/live'); if (found) return found.body; await delay(50); } throw Error('no message was sent'); };
  const plus = async () => { await click('#overflow-plus-btn'); await waitFor("!!document.querySelector('.chat-plus-bot')?.getClientRects().length"); };
  const fits = async where => assert.deepEqual(await js(`(() => { const out = []; if (document.documentElement.scrollWidth > innerWidth + 1) out.push('page');
    for (const n of document.querySelectorAll('.cb-card, .cb-bar, .chat-under')) { const r = n.getBoundingClientRect(); if (r.width && (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1 || n.scrollWidth > n.clientWidth + 1)) out.push(n.className); } return out; })()`), [], `${where}: nothing runs off`);
  const pia = BOTS[0], startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");

  try {
    win.setContentSize(1440, 900); await delay(300);
    await js("localStorage.setItem('kairos:chat-rail', 'closed')");
    await navigate('chat', { sessionId: 's1' }); await click('#overflow-plus-btn'); await delay(200);
    assert.equal(await shown('.chat-plus-bot'), false, 'off: no Bot row'); assert.equal(await shown('.cb-who'), false);
    await click('#overflow-plus-btn');

    for (const [mode, look] of [['night', 'night'], ['default', 'parchment']].filter(([, look]) => !process.env.CHAT_BOT_LOOK || process.env.CHAT_BOT_LOOK === look)) {
      win.setContentSize(1440, 900); await setTheme(mode); bot.stop(); bot.start(); await refreshFeatures(); await open();
      const usual = await placeholder();
      // The way in and the pick card.
      await plus(); assert.match(await text('.chat-plus-bot'), /Bot Choose who answers here Kairos/); await shot(`Bot-plus-${look}`);
      demoState.chatBotDelay = 900; await click('.chat-plus-bot'); await waitFor("!!document.querySelector('.cb-skeleton')"); await shot(`Bot-pick-loading-${look}`); delete demoState.chatBotDelay;
      await has('.cb-card', 'Pia Designer'); assert.equal(await js("document.querySelector('.cb-row.is-on').dataset.bot"), '', 'Kairos is ticked'); await has('.cb-card', 'Rex Support Off');
      assert.equal(await shown('.cb-find'), false, 'no Find under eight bots');
      const ring = await js("(() => { const row = document.querySelector('.cb-list .cb-row'); row.focus({ focusVisible: true }); const s = getComputedStyle(row), out = s.outlineStyle === 'none' ? 0 : parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset); return { drawn: s.outlineStyle !== 'none', cut: row.getBoundingClientRect().top - out < document.querySelector('.cb-list').getBoundingClientRect().top - .5 }; })()");
      assert.deepEqual(ring, { drawn: true, cut: false }, `${look}: the first row's ring is whole`); await shot(`Bot-pick-${look}`); await fits(`${look} pick`);
      await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))"); assert.equal(await shown('.cb-card'), false, 'Escape closes it');
      demoState.chatBotFail = true; await plus(); await click('.chat-plus-bot'); await has('.cb-card', 'Could not read your bots.'); await shot(`Bot-pick-error-${look}`); delete demoState.chatBotFail;
      await press('.cb-card', 'Try again'); await has('.cb-card', 'Pia Designer'); await js("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
      bot.data().bots = []; await plus(); await click('.chat-plus-bot'); await has('.cb-card', 'No bots yet.'); await shot(`Bot-pick-empty-${look}`); await js("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
      bot.data().bots = [...BOTS, ...MORE]; await plus(); await click('.chat-plus-bot'); await waitFor("!!document.querySelector('.cb-find')?.getClientRects().length");
      await js("(() => { const n = document.querySelector('.cb-find input'); n.value = 'des'; n.dispatchEvent(new Event('input', { bubbles: true })); })()"); await waitFor("document.querySelectorAll('.cb-row').length === 1");
      assert.deepEqual(await js("(() => { const n = document.querySelector('.cb-find input'); n.focus({ focusVisible: true }); const s = getComputedStyle(n); return [s.outlineStyle, s.boxShadow, s.backgroundColor]; })()"), ['none', 'none', 'rgba(0, 0, 0, 0)'], `${look}: Find has the field's ring alone`); await shot(`Bot-pick-search-${look}`);
      // What it brings, what this chat gives, then Add.
      await click('.cb-row[data-bot="cb-pia"]'); await has('.cb-card', 'Add Pia to this chat?'); await has('.cb-card', 'Pia brings'); await has('.cb-card', 'Orbit launch, files and instructions'); await has('.cb-card', 'Not shared: GitHub, connected for Kairos only.');
      await shot(`Bot-add-${look}`); await fits(`${look} add`);
      demoState.chatBotFail = true; await press('.cb-card', 'Add Pia'); await has('.cb-bar.is-failed', 'Could not add Pia. Kairos still answers.'); assert.equal(await placeholder(), usual); await shot(`Bot-bar-failed-${look}`); delete demoState.chatBotFail;
      await press('.cb-bar', 'Try again'); await has('#chat-messages .cb-line', 'Pia answers from here'); await has('.cb-who', 'Pia Sonnet 5.6');
      assert.equal(await placeholder(), 'Message Pia'); assert.equal(await shown('.cb-line .ca-link'), false, 'the first bot has no Undo on its line'); assert.equal(await shown('#chat-permission-pill'), false); await has('.cb-level', 'Asks first');
      assert.equal(await js("document.querySelectorAll('#chat-messages .cb-line').length"), 1);
      // A turn of its own.
      await send('Give me two covers for the launch page.'); await waitFor("!!document.querySelector('[data-live-turn] .cb-author')"); assert.match(await text('[data-live-turn] .cb-author'), /^Pia Designer/);
      assert.equal((await asked()).answer_by, undefined);
      await has('.cb-who', 'Pia'); await reply('Two covers. The first keeps the planet large; the second leaves room for the first line.', pia); await waitFor("!document.querySelector('[data-live-turn]')"); await delay(200);
      await open(); assert.match(await text('#chat-messages .msg.assistant:last-of-type .cb-author, #chat-messages .cb-author'), /^Pia Designer/); await shot(`Bot-chat-${look}`); await fits(`${look} chat`);
      // Its card, Switch, Remove, Undo.
      await click('.cb-who'); await has('.cb-card', 'Pia answers here'); await has('.cb-card', 'This chat gives'); await shot(`Bot-card-${look}`); await fits(`${look} card`);
      await press('.cb-card', 'Switch bot'); await has('.cb-card', 'Who answers here'); await waitFor("document.querySelector('.cb-row.is-on')?.dataset.bot === 'cb-pia'"); await shot(`Bot-pick-switch-${look}`);
      await click('.cb-row[data-bot="cb-max"]'); await has('.cb-card', 'Add Max to this chat?'); await waitFor("[...document.querySelectorAll('.cb-card button')].some(b => b.innerText === 'Add Max' && !b.disabled)"); await press('.cb-card', 'Add Max');
      await waitFor("[...document.querySelectorAll('.cb-line')].at(-1)?.innerText.replace(/\\s+/g, ' ').includes('Max answers from here Undo')"); await shot(`Bot-bar-switched-${look}`);
      await click('.cb-line .ca-link'); await waitFor("document.querySelectorAll('.cb-line').length === 1"); await has('.cb-who', 'Pia');
      await click('.cb-who'); await has('.cb-card', 'Remove Pia'); await press('.cb-card', 'Remove Pia'); await waitFor("[...document.querySelectorAll('.cb-line')].at(-1)?.innerText.includes('Kairos answers from here')");
      assert.equal(await placeholder(), usual); assert.equal(await shown('.cb-who'), false); assert.ok(await shown('.chat-model-mep .mep-btn'), 'the model button is back'); await shot(`Bot-bar-removed-${look}`);
      await click('.cb-line .ca-link'); await has('.cb-who', 'Pia');

      // Model opens the model list over the row, at its right end.
      await click('.cb-who'); await waitFor("[...document.querySelectorAll('.cb-card button')].some(b => b.innerText.trim() === 'Model')"); await press('.cb-card', 'Model'); await waitFor("!!document.querySelector('.chat-model-mep .mep-pop:not([hidden]) button')"); await delay(300);
      const gap = await js("(() => { const p = document.querySelector('.chat-model-mep .mep-pop').getBoundingClientRect(), c = document.querySelector('.cb-who').getBoundingClientRect(); return [c.top - p.bottom, Math.abs(c.right - p.right)]; })()");
      assert.ok(gap[0] >= 0 && gap[0] < 90 && gap[1] < 24, `the model list sits over the row: ${gap}`); await js("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");

      // The bars.
      await reset(); await send('Check the sign-up button.'); await waitFor("!!document.querySelector('[data-live-turn]')"); await plus(); await click('.chat-plus-bot'); await waitFor("!!document.querySelector('.cb-row[data-bot=\"cb-pia\"]')"); await click('.cb-row[data-bot="cb-pia"]');
      await waitFor("[...document.querySelectorAll('.cb-card button')].some(b => b.innerText === 'Add Pia' && !b.disabled)"); await press('.cb-card', 'Add Pia'); await has('.cb-bar', 'Pia answers after this reply.'); assert.equal(await shown('.cb-who'), false, 'Kairos still answers'); await shot(`Bot-bar-later-${look}`);
      await press('.cb-bar', 'Undo'); await waitFor("document.querySelector('.cb-bar').hidden"); await reply('It works on both sizes.');
      await reset({ bot: 'cb-pia' }); demoState.chatBotBusy = true; await send('Try a warmer sky.'); await has('.cb-bar', 'Pia is busy in 3 other chats. Your message is next.'); assert.equal(await shown('[data-live-turn]'), false, 'no reply is drawn while it waits');
      assert.equal(await js("document.querySelectorAll('#chat-messages .msg.user').length"), 2); assert.equal(await js("document.querySelector('#chat-input').readOnly || !!document.querySelector('.cb-blocked')"), false, 'the next message can be written');
      await shot(`Bot-bar-busy-${look}`);
      await press('.cb-bar', 'Ask Kairos'); await waitFor("!!document.querySelector('[data-live-turn]')"); assert.equal(await js("document.querySelectorAll('#chat-messages .msg.user').length"), 2, 'the waiting message is not drawn twice');
      assert.equal(await js("!!document.querySelector('[data-live-turn] .cb-author')"), false, 'Kairos answers it'); await reply('Warmer now.'); delete demoState.chatBotBusy;
      await reset({ bot: 'cb-pia', status: { 'cb-pia': 'off' } }, 'Pia is off.'); await shot(`Bot-bar-off-${look}`); await fits(`${look} off`);
      const sends = () => bot.log.filter(l => l.path === '/api/chat/live').length;
      await send('Are you there?'); await delay(200); assert.equal(sends(), 0, 'nothing is sent to a bot that is off');
      await press('.cb-bar', 'Ask Kairos'); await delay(300); assert.equal(bot.log.findLast(l => l.path === '/api/chat/live').body.answer_by, 'kairos'); assert.equal(await js("!!document.querySelector('[data-live-turn] .cb-author')"), false); await reply('Kairos here.');
      // With a file: the check before sending asks about the one who will answer, and the choice still goes with the message.
      const attach = async () => { await js("(() => { const n = [...document.querySelectorAll('.overflow-wrapper input[type=file]')].find(i => !i.capture), dt = new DataTransfer(); dt.items.add(new File(['x'], 'board.txt', { type: 'text/plain' })); n.files = dt.files; n.dispatchEvent(new Event('change', { bubbles: true })); return true; })()"); await waitFor("!!document.querySelector('.attach-chip')"); };
      const judged = () => ['/api/chat/validate-attachments', '/api/chat/live'].map(at => { const b = bot.log.findLast(l => l.path === at)?.body; return b && [b.attachment_ids, b.answer_by]; });
      await reset({ bot: 'cb-pia', status: { 'cb-pia': 'off' } }, 'Pia is off.'); await attach(); await send('What is in this?'); await press('.cb-bar', 'Ask Kairos'); await asked();
      assert.deepEqual(judged(), [[['cb-file'], 'kairos'], [['cb-file'], 'kairos']]); await reply('A board.');
      await reset({ bot: 'cb-pia' }); await attach(); await send('And in this?'); await asked(); assert.deepEqual(judged(), [[['cb-file'], undefined], [['cb-file'], undefined]]); await reply('A board.', pia);
      await reset({ bot: 'cb-pia', status: { 'cb-pia': 'off' } }, 'Pia is off.'); await press('.cb-bar', 'Turn on'); await waitFor("document.querySelector('.cb-bar').hidden"); assert.deepEqual(bot.log.find(l => l.path === '/api/agents/cb-pia').body, { enabled: true });
      await reset({ bot: 'cb-pia', status: { 'cb-pia': 'archived' } }, 'Pia is archived.'); await shot(`Bot-bar-archived-${look}`); await press('.cb-bar', 'Restore Pia'); await waitFor("document.querySelector('.cb-bar').hidden"); assert.deepEqual(bot.log.find(l => l.path === '/api/agents/cb-pia').body, { hidden: false });
      await reset({ bot: 'cb-pia', status: { 'cb-pia': 'no_model' } }, 'models is connected.'); await has('.cb-who', 'Not connected'); await shot(`Bot-bar-model-${look}`);
      assert.equal(await js("getComputedStyle(document.querySelector('.cb-bar')).display !== 'none' && !document.querySelector('.cb-hold .bmc-hold')"), true, 'refused at once: nothing waits, so no card');
      assert.equal(await js("!!document.querySelector('.cb-who .model-mark')"), true, 'her model\'s mark stays beside Not connected');
      await js("window.addEventListener('jarvis:navigate', e => { e.stopImmediatePropagation(); window.__wentTo = e.detail; }, { capture: true, once: true })"); await press('.cb-bar', 'Fix');
      assert.deepEqual(await js("window.__wentTo"), { tab: 'botsShell', agentId: 'cb-pia', section: 'access' }, 'Fix opens her models, in Access');

      // Pia picks her model for each message, from her own list (host feature bot_model_choice).
      const quiet = { model_pick: { key: 'm1|claude-opus-5-6', name: 'Opus 5.6', mark: 'claude', by: 'bot', reason: 'long write-up', detail: 'A long write-up from nine pages.', not_used: [{ name: 'Sonnet 5.6' }, { name: 'GPT mini' }] }, run_id: 'run-pia' };
      await reset({ bot: 'cb-pia' }); await send('Write up what the three shops did.'); await waitFor("!!document.querySelector('[data-live-turn]')"); await reply('It is in your Library.', pia); await waitFor("!document.querySelector('[data-live-turn]')"); await delay(300);
      assert.equal(await shown('.bmc-line-btn'), false, 'she does not pick: no model line');
      await reset({ bot: 'cb-pia', choice: PICKS.map(m => ({ ...m })) }); await has('.cb-who', 'Pia 3 models'); assert.equal(await js("!!document.querySelector('.cb-who .model-mark')"), false, 'no one mark for several models');
      await send('Write up what the three shops did.'); await waitFor("!!document.querySelector('[data-live-turn]')"); await reply('It is in your Library: “Three shops, December”. Ride Lab cut its tune-up to $58, Spoke & Co now does same day, and Corner Cycles kept its prices.', pia, quiet);
      await has('#chat-messages .bmc-line-btn', 'Opus 5.6 · long write-up'); await shot(`Model-line-${look}`);
      const line = await js("(() => { const b = document.querySelector('#chat-messages .bmc-line-btn').getBoundingClientRect(), t = document.querySelector('#chat-messages .msg.assistant:has(.bmc-line-btn) .msg-body').getBoundingClientRect(); return [b.top - t.bottom, b.width, t.width]; })()");
      assert.ok(line[0] >= 0 && line[0] < 24 && line[1] < line[2] / 2, `the line sits under the reply: ${line}`);
      await click('#chat-messages .bmc-line-btn'); await has('.bmc-why', 'A long write-up from nine pages.'); await has('.bmc-why', '4 min 10 s'); await has('.bmc-why', '$0.38'); await has('.bmc-why', 'Sonnet 5.6, GPT mini'); await shot(`Model-run-${look}`);
      const ran = bot.log.length; await press('.bmc-why', 'Run again with…'); await waitFor("[...document.querySelectorAll('.bots-menu:not([data-closing]) button')].some(b => b.innerText.includes('GPT mini'))"); 
      // Its menu is a card of its own here too, where the Bots mode's styles do not reach: one row under the other, whole, on screen.
      await delay(250); const drawn = await js("(() => { const m = document.querySelector('.bots-menu:not([data-closing])'), s = getComputedStyle(m), r = m.getBoundingClientRect(), rows = [...m.querySelectorAll('button')].map(b => ({ t: b.getBoundingClientRect(), border: getComputedStyle(b).borderTopWidth })); return { place: s.position, ground: s.backgroundColor, inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, plain: rows.every(x => x.border === '0px'), stacked: rows.every((x, i) => !i || x.t.top >= rows[i - 1].t.bottom - .5), wide: rows.every(x => x.t.width > r.width - 20) }; })()");
      assert.ok(drawn.place === 'fixed' && drawn.inside && drawn.plain && drawn.stacked && drawn.wide && !/, 0\)$/.test(drawn.ground), `${look}: Run again with, as a menu: ${JSON.stringify(drawn)}`); await shot(`Model-again-${look}`);
      await js("[...document.querySelectorAll('.bots-menu:not([data-closing]) button')].find(b => b.innerText.includes('GPT mini')).click()");
      await waitFor("!!document.querySelector('[data-live-turn]')"); const again = await asked(ran); assert.equal(again.model_key, 'gpt|mini'); assert.equal(again.replace_from, 3); assert.equal(bot.log.slice(ran).some(l => l.path.endsWith('/rewind')), false, 'one request does both');
      assert.equal(await js("[...document.querySelectorAll('#chat-messages .msg.user')].filter(n => n.innerText.includes('Write up what the three shops did.')).length"), 1, 'the question stands there once');
      await reply('Again, shorter.', pia, { model_pick: { ...quiet.model_pick, key: 'gpt|mini', name: 'GPT mini', mark: 'openai', by: 'you', reason: 'you chose it' } }); await has('#chat-messages .bmc-line-btn', 'GPT mini · you chose it');
      // It cannot start: the old reply is still there, and so is what was being written.
      await js("(() => { const n = document.querySelector('#chat-input'); n.value = 'Half a thought'; n.dispatchEvent(new Event('input', { bubbles: true })); })()");
      demoState.chatBotRefuse = 'That model is not connected now.'; await click('#chat-messages .bmc-line-btn'); await press('.bmc-why', 'Run again with…'); await waitFor("[...document.querySelectorAll('.bots-menu:not([data-closing]) button')].some(b => b.innerText.includes('GPT mini'))"); await js("[...document.querySelectorAll('.bots-menu:not([data-closing]) button')].find(b => b.innerText.includes('GPT mini')).click()");
      await waitFor("document.body.innerText.includes('That model is not connected now.')"); await waitFor("!document.querySelector('[data-live-turn]') && document.querySelector('#chat-messages .bmc-line-btn')?.innerText.includes('you chose it')");
      assert.ok((await text('#chat-messages')).includes('Again, shorter.'), 'the old reply stays'); assert.equal(await js("document.querySelector('#chat-input').value"), 'Half a thought'); delete demoState.chatBotRefuse;
      await js("(() => { const n = document.querySelector('#chat-input'); n.value = ''; n.dispatchEvent(new Event('input', { bubbles: true })); })()");
      // The model button: her own list and nothing else, one of them for good, and back to her pick.
      const list0 = async () => { await click('.cb-who'); await waitFor("[...document.querySelectorAll('.cb-card button')].some(b => b.innerText.trim() === 'Model')"); await press('.cb-card', 'Model'); };
      const list = async () => { await click('.cb-who'); await waitFor("[...document.querySelectorAll('.cb-card button')].some(b => b.innerText.trim() === 'Model')"); await press('.cb-card', 'Model'); await waitFor("document.querySelectorAll('.chat-model-mep .mep-opt').length > 0"); };
      await list(); assert.deepEqual(await js("[...document.querySelectorAll('.chat-model-mep .mep-opt')].map(n => n.innerText.trim())"), ['A model for each job', 'Sonnet 5.6', 'Opus 5.6', 'GPT mini']); assert.equal(await shown('.chat-model-mep .mep-more'), false, 'no way to a model off her list'); await shot(`Model-list-${look}`);
      await js("[...document.querySelectorAll('.chat-model-mep .mep-opt')].find(n => n.innerText.includes('Opus 5.6')).click()"); await has('.cb-who', 'Pia Opus 5.6'); assert.deepEqual(bot.log.findLast(l => l.path.endsWith('/model')).body, { model_endpoint_id: 'm1', model_override: 'claude-opus-5-6', effort: null });
      await js("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))"); await list(); await js("document.querySelector('.chat-model-mep .mep-opt').click()"); await has('.cb-who', 'Pia 3 models'); assert.deepEqual(bot.log.findLast(l => l.path.endsWith('/model')).body, { model_endpoint_id: null });
      await js("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
      // None of them can be used by the time the turn starts: the message waits, and its card is over the prompt.
      const lose = async words => { await send(words); await waitFor("!!document.querySelector('[data-live-turn]')"); for (let i = 0; i < 100 && !bot.running(); i++) await delay(50); await delay(200); bot.wait(); await has('.cb-hold', 'None of Pia'); await waitFor("!document.querySelector('[data-live-turn]')"); };
      const said = () => js("[...document.querySelectorAll('#chat-messages .msg.user')].map(n => n.querySelector('.msg-body')?.innerText.trim())");
      await reset({ bot: 'cb-pia', choice: PICKS.map(m => ({ ...m })) }); await lose('Now the same for January.');
      await has('.cb-hold', 'Sign in to Claude'); await has('.cb-who', 'Not connected'); assert.equal(await shown('.cb-bar'), false, 'one thing over the prompt'); assert.equal(await js("document.querySelector('#chat-messages .msg:last-of-type').classList.contains('user')"), true, 'no empty reply under it');
      await fits(`${look} waiting`); await shot(`Model-hold-${look}`); const before = sends(); await send('And February.'); await delay(200); assert.equal(sends(), before, 'the next one waits its turn'); await js("(() => { const n = document.querySelector('#chat-input'); n.value = ''; n.dispatchEvent(new Event('input', { bubbles: true })); })()");
      await open(); await has('.cb-hold', 'None of Pia');   // read again, as after a restart
      await press('.cb-hold', 'Use another model'); await has('.cb-hold', 'Use a model that is not on Pia'); await shot(`Model-hold-other-${look}`); await press('.cb-hold', 'Gemini Flash'); await waitFor("!!document.querySelector('[data-live-turn] .cb-author')"); assert.equal(bot.log.findLast(l => l.path.endsWith('/use')).body.endpoint_id, 'gem');
      assert.deepEqual((await said()).filter(t => t === 'Now the same for January.').length, 1, 'the waiting message is not said again'); await reply('January is in.', pia); await waitFor("!document.querySelector('[data-live-turn]')");
      await reset({ bot: 'cb-pia', choice: PICKS.map(m => ({ ...m })) }); await lose('And March.'); await press('.cb-hold', 'Cancel the job'); await has('#chat-messages .cb-line[data-stopped]', 'You cancelled this.'); await waitFor("!document.querySelector('.cb-hold .bmc-hold')"); await has('.cb-bar', 'models is connected.');
      await reset({ bot: 'cb-pia', choice: PICKS.map(m => ({ ...m })) }); await lose('And April.'); await press('.cb-hold', 'Ask Kairos'); await waitFor("!!document.querySelector('[data-live-turn]')"); assert.equal(await js("!!document.querySelector('[data-live-turn] .cb-author')"), false, 'Kairos answers it'); assert.equal((await said()).filter(t => t === 'And April.').length, 1); await reply('April is in.'); await waitFor("!document.querySelector('[data-live-turn]')");
      // Work nobody typed (a report from a chat this one started) waits for the spend cap or a busy bot; the person's own message for a bot turned off since.
      for (const [reason, title, body, status] of [['spend', "This month's bot spend cap is reached", 'An admin can raise it under Settings, Usage and spend.', {}],
        ['busy', 'Pia is busy in other chats', 'This job starts by itself when one of them ends.', {}], ['off', 'Pia is off', 'This job starts when Pia can answer again.', { 'cb-pia': 'off' }]]) {
        await reset({ bot: 'cb-pia' }); bot.data().messages.push({ role: 'user', ts: Date.now() / 1000, ...(reason === 'off' ? { content: 'Which printer is the cheapest?' }
          : { content: 'Report from "Compare three printers": done', child_report: { id: 'cb3', title: 'Compare three printers', status: 'done', line: 'Northside is the cheapest, at $212 for 500 posters.', at: Date.now() / 1000 } }) }); await open(); bot.hold(reason, title, body, status);
        await has('.cb-hold', title); await has('.cb-hold', body); if (reason === 'off') await has('.cb-hold', 'Turn on'); assert.deepEqual(await js("[...document.querySelectorAll('.cb-hold button')].map(n => n.innerText.trim())"), [...(reason === 'off' ? ['Turn on'] : []), 'Ask Kairos', 'Cancel the job'], `${reason}: no other model is offered`);
        assert.equal(await js("!!document.querySelector('#chat-messages .msg.user:last-of-type .msg-body')?.innerText.includes('Northside')"), false, 'a report is not drawn as the person\'s own words');
        assert.deepEqual(await js("(() => { const probe = document.createElement('i'); probe.style.background = 'var(--rd-raised)'; document.querySelector('.cb-hold').append(probe); const want = getComputedStyle(probe).backgroundColor; probe.remove(); return [getComputedStyle(document.querySelector('.cb-hold .bmc-hold')).backgroundColor === want, getComputedStyle(document.querySelector('.cb-bar')).backgroundColor === want]; })()"), [true, true], `${reason}: the card is on the bar's surface`);
        assert.equal(await shown('.cb-bar'), false, `${reason}: one thing over the prompt`); await fits(`${look} ${reason}`); await shot(`Work-waits-${reason}-${look}`);
      }
      await press('.cb-hold', 'Ask Kairos'); await waitFor("!!document.querySelector('[data-live-turn]')"); assert.equal(await js("!!document.querySelector('[data-live-turn] .cb-author')"), false, 'Kairos answers what waited'); await reply('Northside it is.'); await waitFor("!document.querySelector('[data-live-turn]')");
      // Turn on, or Restore for an archived bot, is the gold button; what waited starts then. Someone who may not change the chat has no card.
      for (const [status, label, change] of [['off', 'Turn on', { enabled: true }], ['archived', 'Restore Pia', { hidden: false }]]) {
        await reset({ bot: 'cb-pia' }); bot.data().messages.push({ role: 'user', content: 'Which printer is the cheapest?', ts: Date.now() / 1000 }); await open(); bot.hold('off', `Pia is ${status}`, 'This job starts when Pia can answer again.', { 'cb-pia': status });
        await has('.cb-hold', label); assert.equal(await js("document.querySelector('.cb-hold .is-gold').innerText.trim()"), label); await fits(`${look} wake ${status}`); await shot(`Work-waits-${status}-${look}`); const from = bot.log.length;
        await press('.cb-hold', label); await waitFor("!!document.querySelector('[data-live-turn] .cb-author')"); assert.deepEqual(bot.log.slice(from).filter(l => /agents|holds/.test(l.path)).map(l => [l.path, l.body]), [['/api/agents/cb-pia', change], ['/api/bot-model-holds/h1/retry', {}]]);
        await waitFor("!document.querySelector('.cb-hold .is-gold')"); await reply('Northside.', pia); await waitFor("!document.querySelector('[data-live-turn]')");
      }
      // The chat it started says Waiting in the Session Rail, and why.
      await js("localStorage.removeItem('kairos:chat-rail')"); await reset({ bot: 'cb-pia', child: "This month's bot spend cap is reached" });
      await has('#chat-session-rail .csr-row[data-session-id="cb3"]', 'Waiting'); await has('#chat-session-rail .csr-row[data-session-id="cb3"]', 'spend cap is reached'); const line1 = await js("(() => { const row = document.querySelector('#chat-session-rail .csr-row[data-session-id=\"cb3\"]'), box = q => row.querySelector(q).getBoundingClientRect(), s = box('.csr-state'), t = box('.csr-title'), stop = box('.csr-stop'); return [Math.abs((s.top + s.bottom) - (stop.top + stop.bottom)) / 2, Math.abs((s.top + s.bottom) - (t.top + t.bottom)) / 2, stop.left - s.right]; })()");
      assert.ok(line1[0] <= 2 && line1[1] <= 2 && line1[2] >= 10, `Waiting, Stop and the name are on one line, apart: ${line1}`); await shot(`Rail-waits-${look}`);
      await js("localStorage.setItem('kairos:chat-rail', 'closed')");
      // Asked in a chat to change the models Pia may use: the owner's own card first, every time (services/settings_catalog.py bot_model_list).
      await reset(); await send('Let Pia use Opus as well.'); await waitFor("!!document.querySelector('[data-live-turn]')");
      bot.ask({ kind: 'permission', id: 'models-1', tool: 'change_setting', target: 'Models Pia may use', arguments: { setting: 'bot_model_list', bot: 'cb-pia', value: ['Sonnet 5.6 (Claude · Work)', 'Opus 5.6 (Claude · Work)'] }, title: 'Let Pia also use Opus 5.6 (Claude · Work)?', description: 'The list after: Sonnet 5.6 (Claude · Work), Opus 5.6 (Claude · Work). The first is the default. A model on an API key is paid by use.',
        choices: [{ id: 'once', label: 'Allow once', behavior: 'allow', scope: 'once' }, { id: 'reject', label: 'Deny', behavior: 'deny', scope: 'once' }], expires_at: Date.now() / 1000 + 300 });
      await has('.permission-card', 'Let Pia also use Opus 5.6 (Claude · Work)?');
      assert.doesNotMatch(await js("document.querySelector('.permission-card').innerText"), /[a-z]_[a-z]/, 'no code name on the card; the full request, closed, has them'); assert.match(await js("document.querySelector('.permission-card .permission-args pre').textContent"), /bot_model_list/);
      assert.doesNotMatch(await js("getComputedStyle(document.querySelector('.permission-card .permission-target')).fontFamily + getComputedStyle(document.querySelector('.permission-card .permission-tool')).fontFamily"), /mono|Consolas/i, 'plain words are in the design font'); assert.deepEqual((await js("[...document.querySelectorAll('.permission-choices button')].map(n => n.innerText.trim())")).sort(), ['Allow once', 'Deny'], 'once only: never always'); await shot(`Models-asked-${look}`);
      bot.ask(null); await waitFor("!document.querySelector('.permission-card')"); await reply('Pia can use Opus now.'); await waitFor("!document.querySelector('[data-live-turn]')");
      await reset({ deleted: { name: 'Pia' } }, 'Pia was deleted. Kairos answers now.'); await shot(`Bot-bar-deleted-${look}`); await press('.cb-bar', 'Choose a bot'); await has('.cb-card', 'Who answers here'); await js("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
      await reset({ bot: 'cb-pia', project: 'pb', moved: { to: { id: 'pb', name: 'Bike shop' }, from: { id: 'po', name: 'Orbit launch' } } }, 'Now in Bike shop. Pia can use its files, not Orbit launch’s.'); await shot(`Bot-bar-moved-${look}`);
      await press('.cb-bar', 'Undo'); await waitFor("document.querySelector('.chat-prompt-project-name')?.textContent === 'Orbit launch'"); assert.deepEqual(bot.log.find(l => l.path.endsWith('/project')).body, { project_id: 'po' });
      // A change made in another window arrives by itself.
      bot.data().moved = null; bot.change('cb-max'); bot.packet(); await has('.cb-who', 'Max'); await waitFor("document.querySelectorAll('.cb-line').length === 2");

      // The Chats card.
      await reset({ bot: 'cb-pia' }); if (!(await js("!!document.querySelector('#rd-history')"))) await click('#chat-history-toggle');
      await has('#rd-history .rd-history-row:has([data-session-id="cb1"])', 'Orbit launch · Pia'); assert.ok(await shown('#rd-history .rd-history-row:has([data-session-id="cb1"]) .agent-avatar')); await shot(`Bot-list-${look}`); await click('#rd-history [aria-label="Close chat history"]');

      // Narrower windows.
      for (const [width, name] of [[900, 'Bot-narrow'], [420, 'Bot-slim']]) {
        win.setContentSize(width, 860); await delay(400); await open(); assert.ok(await shown('.cb-who'), `the face stays at ${width}`); await fits(`${look} ${width}`); await shot(`${name}-${look}`); assert.equal(await placeholder(), 'Message Pia', `the prompt's words at ${width}`);
        if (width === 420) {
          assert.equal(await shown('.cb-who .cb-model'), false, 'the model name goes');
          const under = () => js("document.querySelector('.ms-chat-heading small').textContent");
          assert.match(await under(), /^Pia · /, 'the heading names who answers, not the model Kairos would use');
          const was = bot.data().bot; bot.data().bot = null; bot.packet(); await waitFor("!/^Pia/.test(document.querySelector('.ms-chat-heading small').textContent)");
          assert.match(await under(), /Sonnet/, 'Kairos answers again: its model'); bot.data().bot = was; bot.packet(); await waitFor("/^Pia · /.test(document.querySelector('.ms-chat-heading small').textContent)");
        }
        await click('.cb-who'); await has('.cb-card', 'This chat gives'); await fits(`${look} ${width} card`); await shot(`${name}-card-${look}`); await js("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
        bot.data().status = { 'cb-pia': 'off' }; bot.packet(); await has('.cb-bar', 'Pia is off.'); await fits(`${look} ${width} bar`); await shot(`${name}-off-${look}`); bot.data().status = {}; bot.packet(); await waitFor("document.querySelector('.cb-bar').hidden");
      }
      // On a phone the list is a card of its own; the waiting card fits over the prompt.
      await reset({ bot: 'cb-pia', choice: PICKS.map(m => ({ ...m })) }); demoState.chatBotSlowAccess = 500; await list0(); await has('.cb-card', 'Pia’s models'); await delay(800); delete demoState.chatBotSlowAccess; await has('.cb-card', 'Pia’s models');   // what she brings, read late, does not take the card back
       assert.deepEqual(await js("[...document.querySelectorAll('.cb-card .cb-row .cb-copy span')].map(n => n.innerText.trim())"), ['It picks', 'Sonnet 5.6', 'Opus 5.6', 'GPT mini']); await fits(`${look} phone models`); await shot(`Model-list-slim-${look}`);
      await js("[...document.querySelectorAll('.cb-card .cb-row')].find(n => n.innerText.includes('GPT mini')).click()"); await waitFor("!document.querySelector('.cb-card')"); await delay(200); assert.equal(bot.data().pinned, 'gpt|mini');
      // The menu's Model and reasoning opens the same list, never every connection.
      await js("[...document.querySelectorAll('.overflow-menu-item')].find(b => b.textContent.trim() === 'Model and reasoning').click()"); await has('.cb-card', 'Pia’s models'); await js("document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))"); await waitFor("!document.querySelector('.cb-card')");
      await lose('And May.'); await fits(`${look} phone waiting`); assert.ok(await js("(() => { const r = document.querySelector('.cb-hold').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= document.querySelector('.chat-input-bar').getBoundingClientRect().top + 1; })()"), 'the waiting card sits over the prompt'); await shot(`Model-hold-slim-${look}`);
    }
  } finally {
    bot.stop(); win.setContentSize(1440, 900); await setTheme(startTheme); await refreshFeatures(); await navigate('chat', { sessionId: 's1' });
  }
};
module.exports.backend = backend;
