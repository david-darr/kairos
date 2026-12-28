// A bot picks its model for each job (Designs/Chats and bots additions, section 3; host feature bot_model_choice): Access in every
// drawn state, the line under a reply with its card and Run again with…, the waiting job in its chat and in the Inbox, a routine's
// model and Last runs, the prompt bar's words; Night and Parchment, 1440 and 900. Off shows none of it.
//   node scripts/run-electron-test.cjs ui-smoke --bots-models-only        (MODELS_PART=access, chat or rest runs one part)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

module.exports = async ({ js, waitFor, delay, navigate, win, demoState, base, overflow, liveRuns, liveBroadcast, liveFinish, root = path.join(__dirname, '..') }) => {
  const q = JSON.stringify;
  const folder = process.env.MODELS_SHOTS || path.join(root, 'data', 'ui-review', 'bot-models');
  fs.mkdirSync(folder, { recursive: true });
  const part = name => !process.env.MODELS_PART || process.env.MODELS_PART === name;
  const backend = require('./fixtures/bots-chat-backend.cjs');
  const chat = () => backend.latest;
  backend.hooks.live = {
    start(sid, turnId, prompt) {
      liveRuns[sid] = { turnId, sessionTitle: 'Chat', prompt, text: '', startedAt: Date.now() / 1000, status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
      liveBroadcast({ type: 'started', sessionId: sid, run: structuredClone(liveRuns[sid]) });
    },
    finish(sid, status) { liveFinish(sid, status); },
    text: sid => liveRuns[sid]?.text || '',
  };
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('missing ' + ${q(selector)}); n.click(); return true; })()`);
  const press = (scope, label) => js(`(() => { const n = [...document.querySelectorAll(${q(scope)} + ' button')].find(b => b.textContent.trim() === ${q(label)}); if (!n) throw new Error('no button ' + ${q(label)}); n.click(); return true; })()`);
  const text = selector => js(`document.querySelector(${q(selector)})?.innerText.replace(/\\s+/g, ' ').trim() || ''`);
  const labels = selector => js(`[...document.querySelectorAll(${q(selector)} + ' button')].map(b => b.textContent.trim())`);
  const exists = selector => js(`!!document.querySelector(${q(selector)})`);
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${mode === 'night' ? "{ mode: 'night' }" : "{ mode: 'default' }"})).then(() => true)`);
  const size = async (w, h = 900) => { win.setContentSize(w, h); await delay(450); };
  const shot = async (name, selector = '') => {
    await js("(document.querySelectorAll('#toast-host > .toast').forEach(t => t.remove()), true)");
    await delay(120);
    const box = selector ? await js(`(() => { const n = document.querySelector(${q(selector)}); n.scrollIntoView({ block: 'nearest' }); const r = n.getBoundingClientRect(); return { x: Math.max(0, Math.floor(r.x) - 20), y: Math.max(0, Math.floor(r.y) - 20), width: Math.ceil(r.width) + 40, height: Math.ceil(r.height) + 40 }; })()`) : undefined;
    fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage(box)).toPNG());
  };
  const both = async (name, selector) => { for (const mode of ['night', 'parchment']) { await look(mode); await delay(180); await shot(`${name}-${mode}`, selector); } await look('night'); await delay(80); };
  const clean = async where => assert.equal(await js("[...document.querySelectorAll('.bmc, .bmc *')].some(n => [...n.childNodes].some(c => c.nodeType === 3 && /^(null|undefined|NaN)$/.test(c.textContent.trim())))"), false, `${where}: no stray words`);

  const model = (key, name, mark, account, provider, kind, good_for, extra = {}) => { const [endpoint_id, id] = key.split('|'); return { key, endpoint_id, model: id, effort: null, good_for, name, account, provider, kind, mark, ...extra }; };
  const sonnet = model('claude|sonnet', 'Sonnet 5.6', 'claude', 'Claude · Work', 'Claude', 'claude_cli', 'everyday', { effort: 'medium' });
  const opus = model('claude|opus', 'Opus 5.6', 'claude', 'Claude · Work', 'Claude', 'claude_cli', 'hard');
  const haiku = model('claude|haiku', 'Haiku 5.5', 'claude', 'Claude · Work', 'Claude', 'claude_cli', 'quick');
  const mini = model('gpt|mini', 'GPT mini', 'openai', 'ChatGPT · Personal', 'ChatGPT', 'codex_cli', 'quick');
  const flash = model('gem|flash', 'Gemini Flash', 'gemini', 'Gemini', 'Gemini', 'api', 'everyday');
  const qwen = model('home|qwen3', 'Qwen 3', null, 'On this computer', 'Qwen 3', 'local', 'quick');
  const accounts = [{ account: 'Claude · Work', kind: 'claude_cli', models: [opus, sonnet, haiku] }, { account: 'ChatGPT · Personal', kind: 'codex_cli', models: [mini] },
    { account: 'Gemini', kind: 'api', models: [flash] }, { account: 'On this computer', kind: 'local', models: [qwen] }];
  const four = () => [{ ...sonnet }, { ...opus }, { ...mini }, { ...qwen }];
  const pick = (from, reason, extra = {}) => ({ key: from.key, endpoint_id: from.endpoint_id, model: from.model, effort: null, name: from.name, account: from.account, kind: from.kind, mark: from.mark, by: 'bot', reason, detail: '', work: null,
    not_used: [], at: Date.now() / 1000, ...extra });
  const seed = (extra = {}) => { demoState.botsModels = { bots: { 'b-pia': { on: true, models: four() } }, accounts, holds: {}, chats: {}, runs: {}, log: [], failNext: false,
    signIns: [{ id: 'first', kind: 'claude', name: 'Work', first: true, signed_in: false, endpoint_ids: ['claude'] }], ...extra }; return demoState.botsModels; };
  const lost = (m, why) => ({ ...m, ok: false, why });
  const section = '.bmc-section';
  const access = async () => {
    await js("(document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'botsHome' } })), true)");
    await waitFor("document.getElementById('view-content')?.dataset.view === 'botsHome'");
    await navigate('botsShell', { agentId: 'b-pia', section: 'access' });
    await waitFor("!!document.querySelector('.bv-ac [data-row=\"spend\"]') && !!document.querySelector('.bv-ac-links')"); await delay(500);
  };

  // Access as a page: one centred column under the face and name, everything Access has today, and the ways back to the chat.
  const tab = async name => { await js(`(() => { const n = [...document.querySelectorAll('.bots-sections-switch button, .bots-sections-switch [role=tab]')].find(b => b.textContent.includes(${q(name)})); n.focus(); n.click(); return true; })()`); await delay(700); };
  const where = () => js("(() => { const s = document.querySelector('.bots-shell'), c = document.querySelector('.bv-card.side-panel:not([hidden])'); return [s.dataset.section, c?.dataset.view || '', document.querySelector('.bots-sections-switch [aria-selected=\"true\"]').textContent.trim()]; })()");
  const accessPage = async () => {
    const at = await js(`(() => { const r = s => document.querySelector(s).getBoundingClientRect(), page = r('.bots-page'), col = r('.bv-ac'), face = r('.bv-who');
      const lines = [...document.querySelectorAll('${section} [data-key]')].map(n => { const t = n.querySelector('.bmc-text').getBoundingClientRect(), g = n.querySelector('.bmc-seg').getBoundingClientRect(); return Math.abs(t.y + t.height / 2 - g.y - g.height / 2); });
      return { width: col.width, off: Math.abs(col.x + col.width / 2 - page.x - page.width / 2), face: Math.abs(face.x + face.width / 2 - col.x - col.width / 2), below: r('.bv-ac h3').top - face.bottom, line: Math.max(...lines) }; })()`);
    assert.ok(at.width > 640 && at.width <= 720, `one 720 px column (${at.width})`);
    assert.ok(at.off < 12 && at.face < 12 && at.below > 8 && at.below < 60, `centred under the face: ${JSON.stringify(at)}`);
    assert.ok(at.line < 4, 'Quick, Everyday and Hard are on the line of the model');
    assert.deepEqual(await js("[...document.querySelectorAll('.bv-ac h3')].map(n => n.textContent)"), ['How Pia acts', 'Outward actions', 'Connections', 'Everything else']);
    assert.deepEqual(await js("[...document.querySelectorAll('.bv-ac [data-row]')].map(n => n.dataset.row)"), ['approvals', 'spend', 'channels', 'model-choice', 'outward', 'post', 'spend-money', 'delete-for-good']);
    assert.equal(await js("document.querySelectorAll('.bv-ac-links [data-section]').length"), 13, 'every other setting has its link');
    assert.deepEqual(await where(), ['access', '', 'Access'], 'a page, with no side card');
    // A setting opened from it sits beside it, and closing it leaves the page.
    await click('.bv-ac-links [data-section="memory"]'); await delay(800);
    assert.deepEqual(await where(), ['access', 'settings', 'Access']);
    assert.ok(await js("document.querySelector('.bv-ac').getBoundingClientRect().right <= document.querySelector('.bv-card.side-panel').getBoundingClientRect().left"), 'the card covers none of the column at 1440');
    await both('setting');
    await click('.bv-card.side-panel .sp-close'); await delay(400);
    assert.deepEqual(await where(), ['access', '', 'Access']);
    // Unsent words wait in the chat through every way out.
    await js("fetch('/api/agents/b-pia/threads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Posters' }) }).then(() => true)");
    await access();
    const box = '#chat-input';
    const words = () => js(`document.querySelector('${box}').value`);
    await tab('Chat');
    assert.deepEqual(await where(), ['chat', '', 'Chat']);
    await js(`(() => { const n = document.querySelector('${box}'); n.value = 'Half a thought'; n.dispatchEvent(new Event('input', { bubbles: true })); window.__box = n; return true; })()`);
    await tab('Access');
    assert.deepEqual(await where(), ['access', '', 'Access']);
    assert.equal(await js("document.querySelector('.bots-sec-chat').inert"), true, 'the chat underneath takes no keys');
    await click('.bv-left [aria-label="Back to chat"]'); await delay(700);
    assert.deepEqual(await where(), ['chat', '', 'Chat'], 'the arrow goes back to the chat');
    assert.equal(await words(), 'Half a thought');
    assert.ok(await exists('.bv-left [aria-label="All bots"]'), 'and is All bots again');
    for (const [name, view] of [['Inbox', 'inbox'], ['Routines', 'routines']]) {
      await tab('Access'); await tab(name);
      assert.deepEqual(await where(), ['chat', view, name], `${name} opens beside the chat`);
      assert.equal(await words(), 'Half a thought');
      await tab('Access');
      assert.deepEqual(await where(), ['access', '', 'Access'], `the ${name} card closes for Access`);
      assert.equal(await js("document.activeElement.textContent.trim()"), 'Access', 'focus stays on Access');
    }
    await tab('Chat');
    assert.ok(await js(`document.querySelector('${box}') === window.__box`), 'the same prompt bar, never drawn again');
    await js(`(() => { const n = document.querySelector('${box}'); n.value = ''; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await tab('Access');
  };

  // Post publicly, Spend money and Delete for good: held to allow, on Access and nowhere else.
  const hold = (selector, ms) => js(`(async () => { const n = document.querySelector(${q(selector)}); n.focus(); n.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); await new Promise(done => setTimeout(done, ${ms}));
    n.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 })); return true; })()`);
  const postPublicly = async () => {
    const row = '.bv-ac [data-row="post"]', kept = () => demoState.botsCore.agents.find(a => a.id === 'b-pia').outward_switches?.post ?? null;
    const sent = () => demoState.botsModels.outward || [];
    const level = async (name, shows) => { await click(`.bv-ac [data-level="${name}"]`); await waitFor(`document.querySelector('${row}').innerText.includes('${shows}')`); await delay(400); };
    // Nobody has set it: on at Full, off below, following the level.
    assert.equal(await text(row), 'Post publicly Allowed Turn off');
    assert.equal(await js(`document.querySelector('${row}').closest('.bv-ac-tile').previousElementSibling.innerText.replace(/\\s+/g, ' ').trim()`), 'Outward actions On at Full, off below, until you choose');
    await level('edits', 'Hold to allow');
    assert.equal(await text(row), 'Post publicly Off Hold to allow'); assert.equal(kept(), null, 'the level stores no choice');
    assert.ok(await js(`document.querySelector('.bv-ac [data-row="outward"]').nextElementSibling === document.querySelector('${row}')`), 'under Send messages, in the same card');
    await js(`(document.querySelector('${row}').scrollIntoView({ block: 'center' }), true)`);
    await both('post-off');
    await click(`${row} .bv-ac-hold`); await hold(`${row} .bv-ac-hold`, 300); await delay(900);
    assert.deepEqual(sent(), [], 'a click or a short press changes nothing');
    demoState.botsModels.failNext = true;
    await hold(`${row} .bv-ac-hold`, 1000); await waitFor(`!!document.querySelector('${row} .bv-ac-hold')`); await delay(400);
    assert.equal(kept(), null); assert.match(await text(row), /Off Hold to allow$/, 'a save that fails leaves it off');
    await hold(`${row} .bv-ac-hold`, 1000);
    await waitFor(`document.querySelector('${row}').innerText.includes('Turn off')`); await delay(300);
    assert.equal(await text(row), 'Post publicly Allowed Turn off');
    assert.deepEqual(sent().at(-1), ['b-pia', { post: true }]); assert.equal(kept(), true);
    assert.ok(await js(`document.activeElement === document.querySelector('${row} .bv-ac-state')`), 'focus is on the state, not on Turn off');
    await both('post-on');
    // The Work card beside the page no longer has them.
    await js("([...document.querySelectorAll('.bv-panel-btn')].filter(n => n.offsetParent).at(-1).click(), true)");
    await waitFor("/this month/.test(document.querySelector('.bv-card.side-panel')?.textContent || '')"); await delay(400);
    assert.deepEqual(await where(), ['access', 'work', 'Access']);
    assert.doesNotMatch(await text('.bv-card.side-panel'), /Post publicly|Spend money|Delete for good|Allowed to/, 'the Work card has no second place for them');
    await both('post-both');
    await click('.bv-card.side-panel .sp-close'); await delay(400);
    await click(`${row} [data-action="stop"]`);
    await waitFor(`document.querySelector('${row}').innerText.includes('Hold to allow')`);
    assert.equal(kept(), false);
    // The other two are the same kind of row, each its own choice.
    for (const [name, key, label] of [['spend-money', 'spend', 'Spend money'], ['delete-for-good', 'delete', 'Delete for good']]) {
      const line = `.bv-ac [data-row="${name}"]`, stored = () => demoState.botsCore.agents.find(a => a.id === 'b-pia').outward_switches?.[key] ?? null;
      assert.equal(await text(line), `${label} Off Hold to allow`); assert.equal(stored(), null);
      await click(`${line} .bv-ac-hold`); await delay(400); assert.equal(stored(), null, `${label}: a click changes nothing`);
      await hold(`${line} .bv-ac-hold`, 1000); await waitFor(`document.querySelector('${line}').innerText.includes('Turn off')`);
      assert.equal(stored(), true); assert.deepEqual(sent().at(-1), ['b-pia', { [key]: true }], 'only this one is sent');
      await click(`${line} [data-action="stop"]`); await waitFor(`document.querySelector('${line}').innerText.includes('Hold to allow')`);
      assert.equal(stored(), false);
    }
    assert.equal(kept(), false, 'Post publicly was left alone');
    demoState.botsApprovals.bots['b-pia'].mode = 'full'; await js("document.dispatchEvent(new CustomEvent('jarvis:agents-changed')); true"); await delay(900);
    assert.equal(await text(row), 'Post publicly Off Hold to allow', 'the person\'s choice stays when the level goes back to Full');
  };

  // A call from Access goes back to the chat first: from the head's Call button, and when the call itself takes the page.
  const callFromAccess = async () => {
    const surface = snap => js(`import('/static/js/kipCall.js').then(m => { m._slot('b-pia').live.target.surface.update(${q(snap)}); return true; })`);
    await tab('Access'); assert.deepEqual(await where(), ['access', '', 'Access']);
    await surface({ active: true, state: 'listening', startedAt: Date.now() - 5000 }); await delay(700);
    assert.deepEqual(await where(), ['chat', '', 'Chat'], 'the call has the chat\'s page');
    assert.ok(await js("!!document.querySelector('.bv-chat .kcl:not([hidden])')?.offsetParent || !!document.querySelector('.bv-chat .kcl:not([hidden]) .kcl-end')"), 'and is on screen');
    await both('call-from-access');
    await surface({ active: false, state: 'idle' }); await delay(400);
    assert.deepEqual(await where(), ['chat', '', 'Chat'], 'after it the chat is there');
    await tab('Access');
    const button = '#wt-bar .bv-tools [aria-label="Call Pia"]';
    await waitFor(`!!document.querySelector('${button}') && !document.querySelector('${button}').disabled`);
    // The page at the moment the conversation's own call button is pressed.
    await js("(() => { window.__calls = []; const real = HTMLElement.prototype.click; window.__unclick = () => { HTMLElement.prototype.click = real; }; HTMLElement.prototype.click = function () { if (this.closest('.bots-sec-chat')) { window.__calls.push(document.querySelector('.bots-shell').dataset.section); return; } return real.call(this); }; return true; })()");
    await js(`(document.querySelector('${button}').dispatchEvent(new MouseEvent('click', { bubbles: true })), true)`); await delay(500);
    assert.deepEqual(await js('(window.__unclick(), window.__calls)'), ['chat'], 'Call starts once, from the chat');
    assert.deepEqual(await where(), ['chat', '', 'Chat']);
    await tab('Access');
  };

  const saved = { botsModels: demoState.botsModels };
  const restore = await isolateBotsCheck({ js, demoState }, { botsRoutines: undefined, botsChat: undefined });
  const startMode = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  try {
    demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bots_redesign: true, bot_model_choice: !part('access'), bot_outward_switches: true, bot_profile_v2: true };
    await size(1440);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await js("fetch('/api/agents').then(r => r.json()).then(() => true)");
    const agents = demoState.botsCore.agents;
    for (const [id, name, role, color] of [['b-nora', 'Nora', 'Team lead', '#9fb4d8'], ['b-pia', 'Pia', 'Designer', '#e7a3a0'], ['b-rex', 'Rex', 'Stock and receipts', '#a8c49a'], ['b-scout', 'Scout', 'Research', '#d9b260']]) {
      const fields = { ...agents[0], id, name, role, color, avatar: { ...agents[0].avatar, color }, enabled: true, hidden: false, status: 'idle', needs_you: 0, approval_mode: 'ask' };
      const found = agents.find(a => a.id === id); if (found) Object.assign(found, fields); else agents.push(fields);
    }
    for (const bot of agents) if (!['b-nora', 'b-pia', 'b-rex', 'b-scout'].includes(bot.id)) bot.hidden = true;
    const botsMode = async () => {
      await js("document.documentElement.classList.add('electron-shell'); import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");
      await waitFor("document.documentElement.dataset.appMode === 'bots'");
      await look('night');
    };
    await botsMode();

    if (part('access')) {
    // -- not offered, and off ----------------------------------------------------------------------------------------------
    seed({ bots: {} });
    await access();
    assert.equal(await exists('.bmc-section:not([hidden])'), false, 'not offered: no new section');
    assert.ok(await exists('.bv-ac [data-row="model"]'), 'not offered: the Model row as it was');
    assert.ok(await exists('.bv-card[data-view="access"] .bv-ac'), 'not offered: Access stays in the side card');
    assert.deepEqual(await js("[...document.querySelectorAll('.bv-ac [data-row]')].map(n => n.dataset.row)"), ['approvals', 'model', 'spend', 'channels', 'outward', 'post', 'spend-money', 'delete-for-good'], 'not offered: the four outward actions are in the card too');
    demoState.hostFeatures.bot_model_choice = true;   // from here on Access is a page of its own
    await win.loadURL(base);
    await waitFor("!!document.documentElement.dataset.appMode && !!document.querySelector('#view-content > *')"); await delay(600);
    await botsMode();
    const off = seed(); off.bots['b-pia'] = { on: false, models: [{ ...sonnet }] };
    await access();
    assert.equal(await text(section), 'Model Sonnet 5.6 Medium Pick a model for each job Off. Pia always uses the model above.');
    assert.equal(await exists(`${section} [data-key]`), false, 'off: no list');
    await both('off');

    // -- turning it on: saving, failed, one model ---------------------------------------------------------------------------
    off.failNext = true;
    await click(`${section} [data-action="toggle"]`);
    await waitFor(`document.querySelector('${section}').innerText.includes('Could not save')`);
    assert.equal(await text(`${section} [data-part="switch"] .bmc-detail`), 'Could not save. Nothing changed. Try again.');
    assert.equal(await js(`document.querySelector('${section} .bmc-switch').getAttribute('aria-checked')`), 'false');
    await both('set-failed', section);
    await js("(() => { const real = window.fetch; window.fetch = function (url, options) { if (/\\/models$/.test(String(url)) && options?.method === 'POST') { window.fetch = real; return new Promise(done => { window.__release = () => done(real.call(window, url, options)); }); } return real.apply(window, arguments); }; return true; })()");
    await click(`${section} [data-action="toggle"]`);
    await waitFor(`document.querySelector('${section}').innerText.includes('Saving')`);
    assert.equal(await js(`document.querySelector('${section} .bmc-switch').getAttribute('aria-checked')`), 'true');
    await both('set-saving', section);
    await js('(window.__release(), true)');
    await waitFor(`document.querySelectorAll('${section} [data-key]').length === 1`);
    assert.match(await text(section), /Default model Sonnet 5\.6 Medium .* Pia only uses the models below\. Sonnet 5\.6 ?Default Claude · Work Quick Everyday Hard Add a model Add one more and Pia can choose\.$/);
    await both('set-one', section);

    // -- the list: add, good for, default, remove, undo -----------------------------------------------------------------------
    const store = seed(); store.bots['b-pia'].models = four().slice(0, 3);
    await access();
    await click(`${section} [data-action="add"]`);
    await waitFor("!!document.querySelector('.bmc-menu [data-key]')"); await delay(300);
    assert.deepEqual(await js("[...document.querySelectorAll('.bmc-menu > *')].map(n => n.innerText.replace(/\\s+/g, ' ').trim()).filter(Boolean)"),
      ['Claude · Work', 'Opus 5.6 On the list', 'Sonnet 5.6 On the list', 'Haiku 5.5', 'ChatGPT · Personal', 'GPT mini On the list', 'Gemini', 'Gemini Flash', 'On this computer', 'Q Qwen 3', 'Connect another']);
    await both('add');
    await click('.bmc-menu [data-key="home|qwen3"]');
    await waitFor(`document.querySelectorAll('${section} [data-key]').length === 4`); await delay(300);
    await both('on'); await clean('on');
    await accessPage();
    await postPublicly();
    await callFromAccess();
    assert.deepEqual(await overflow(), [], 'Access overflows nothing at 1440');
    await js(`(document.querySelector('${section} [data-key="home|qwen3"] [data-good="hard"]').focus(), true)`);
    await click(`${section} [data-key="home|qwen3"] [data-good="hard"]`);
    await waitFor(`document.querySelector('${section} [data-key="home|qwen3"] [data-good="hard"]').getAttribute('aria-checked') === 'true'`);
    assert.ok(await js(`document.activeElement === document.querySelector('${section} [data-key="home|qwen3"] [data-good="hard"]')`), 'focus stays on the choice');
    await click(`${section} [data-key="claude|sonnet"] .bmc-more`);
    await waitFor("!!document.querySelector('.bots-menu')");
    assert.deepEqual(await js("[...document.querySelectorAll('.bots-menu .bots-menu-row')].map(n => n.disabled)"), [true, true], 'the default cannot be removed');
    await js("(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)"); await delay(300);
    await click(`${section} [data-key="home|qwen3"] .bmc-more`);
    await waitFor("!!document.querySelector('.bots-menu:not([data-closing])')");
    await press('.bots-menu:not([data-closing])', 'Remove');
    await waitFor(`document.querySelector('${section}').innerText.includes('Qwen 3 removed')`);
    await both('set-removed', section);
    await click(`${section} [data-action="undo"]`);
    await waitFor(`document.querySelectorAll('${section} [data-key]').length === 4`);
    assert.deepEqual(store.bots['b-pia'].models.map(m => [m.key, m.good_for]).at(-1), ['home|qwen3', 'hard'], 'Undo puts it back as it was');

    // -- signed out ----------------------------------------------------------------------------------------------------------
    seed({ bots: { 'b-pia': { on: true, models: [{ ...sonnet }, { ...opus }, lost(mini, 'signed_out'), { ...qwen }] } } });
    await access();
    assert.match(await text(`${section} [data-key="gpt|mini"]`), /^GPT mini Signed out\. Pia skips it\. Reconnect/);
    await both('set-lost', section);
    const down = seed({ bots: { 'b-pia': { on: true, models: [lost(sonnet, 'signed_out'), lost(opus, 'signed_out'), lost(qwen, 'not_running')] } } });
    await access();
    assert.equal(await text(`${section} [data-part="switch"] .bmc-detail`), 'None of these is connected. Pia’s jobs wait.');
    assert.equal(await text(`${section} [data-key="home|qwen3"] [data-action="fix"]`), 'Start');
    await both('set-all-lost', section);
    await click(`${section} [data-key="home|qwen3"] [data-action="fix"]`);
    await waitFor(`document.querySelector('${section} [data-key="home|qwen3"]').innerText.includes('On this computer')`);
    assert.ok(down.log.some(row => row[0] === 'start'), 'Start starts the engine');
    seed({ bots: { 'b-pia': { on: true, connected: false, models: [] } } });
    await access();
    assert.equal(await text(section), 'Model Pia needs one to work. Any one will do. Connect a model');
    await both('set-nomodel', section);

    }
    // -- the line under a reply ------------------------------------------------------------------------------------------------
    const thread = async title => (await js(`fetch('/api/agents/b-pia/threads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${q(JSON.stringify({ title }))} }).then(r => r.json())`)).id;
    let sid = await thread('Shop research');
    const cases = seed({ chats: { [sid]: { model_hold: null, model_choice: { on: true, count: 4, usable: 4, pinned: null, pinned_key: null, models: four().map(m => ({ ...m, ok: true })) } } } });
    cases.runs['run-9'] = { id: 'run-9', started_at: 1000, ended_at: 1250, cost_usd: 0.38, steps: [] };
    chat().root();
    const openChat = async () => { await js("(document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'botsHome' } })), true)"); await waitFor("document.getElementById('view-content')?.dataset.view === 'botsHome'");
      await navigate('botsShell', { agentId: 'b-pia', sessionId: sid }); await waitFor("document.querySelectorAll('.bots-log .bots-msg').length >= 1"); await delay(900); };
    const hold = (extra = {}) => ({ id: 'h1', kind: 'chat', bot_id: 'b-pia', bot_name: 'Pia', session_id: sid, task_id: null, state: 'waiting', reason: 'lost', until: null, missed: 0, job: 'Write up', created_at: 1,
      title: "None of Pia's models is connected", body: 'This job is waiting. Claude · Work needs you to sign in again.', fix: [{ endpoint_id: 'claude', account: 'Claude · Work', provider: 'Claude', kind: 'claude_cli', name: 'Sonnet 5.6', why: 'signed_out' }], ...extra });
    const waiting = async (extra = {}, more = {}) => {
      sid = await thread('Write up'); const card = hold(extra);
      const s = seed({ holds: { h1: card }, chats: { [sid]: { model_hold: card, model_choice: { on: true, count: 4, usable: 0, pinned: null, pinned_key: null, models: four().map(m => ({ ...m, ok: false, why: 'signed_out' })) } } }, ...more });
      chat().seed(sid, [{ role: 'user', content: 'Write up what the three shops did this month.' }]);
      await openChat(); await waitFor("!!document.querySelector('.bmc-hold')"); await delay(200);
      return s;
    };
    const card = '.bots-inline-cards .bmc-hold';
    if (part('chat')) {
    chat().seed(sid, [{ role: 'user', content: 'What is the tune-up price at the second shop?' }, { role: 'assistant', content: '$64 at Spoke & Co.', model_pick: pick(mini, '<b>quick</b> check') },
      { role: 'user', content: 'Write up what the three shops did this month.' },
      { role: 'assistant', content: 'It is in your Library: “Three shops, December”. Ride Lab cut its tune-up to $58, Spoke & Co now does same day, and Corner Cycles kept its prices.', run_id: 'run-9',
        model_pick: pick(opus, 'long write-up', { detail: 'A long write-up from nine pages.', not_used: [sonnet, mini, qwen].map(m => ({ name: m.name, account: m.account, why: null, until: null })) }) }]);
    await openChat();
    assert.deepEqual(await js("[...document.querySelectorAll('.bmc-line-btn')].map(n => n.innerText.replace(/\\s+/g, ' ').trim())"), ['GPT mini · <b>quick</b> check', 'Opus 5.6 · long write-up'], 'a reason is text, never markup');
    assert.equal(await exists('.bmc-line-btn b'), false);
    assert.equal(await text('#bots-model-btn'), '4 models');
    await click('.bots-msg:last-of-type .bmc-line-btn, .bots-msg.bv-latest .bmc-line-btn');
    await waitFor("document.querySelector('.bmc-why')?.innerText.includes('$0.38')"); await delay(200);
    assert.equal(await text('.bmc-why'), 'Opus 5.6 A long write-up from nine pages. Time 4 min 10 s Cost $0.38 Not used Sonnet 5.6, GPT mini, Qwen 3 Edit list Run again with…');
    await both('run'); await clean('run');
    await click('.bmc-why [data-action="again"]');
    await waitFor("document.querySelectorAll('.bmc-menu [data-key]').length === 4"); await delay(250);
    await shot('run-again-night');
    await click('.bmc-menu [data-key="claude|sonnet"]');
    await waitFor("!document.querySelector('.bmc-why')"); await delay(500);
    assert.deepEqual(chat().root().log.filter(r => r[0] === 'run-again'), [['run-again', sid, 'claude|sonnet']], 'Run again sends the model picked');
    chat().complete(sid, 'done', 'Shorter this time: Ride Lab cut its price, the others held.');
    await waitFor("!document.querySelector('.bots-live')"); await delay(400);
    await click('#bots-model-btn'); await waitFor("!!document.querySelector('.mep-pop:not([hidden]) .mep-opt')"); await delay(300);
    assert.equal(await js("document.querySelector('.mep-pop:not([hidden])').innerText.includes('Gemini')"), false, 'the prompt bar offers only the list');
    await shot('bar-menu-night');
    await js("(document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })), true)");

    // off again: the same replies show no line for a bot that does not pick
    sid = await thread('Hello'); cases.chats = {};
    chat().seed(sid, [{ role: 'user', content: 'Hello' }, { role: 'assistant', content: 'Hello.' }]);
    await openChat();
    assert.equal(await exists('.bmc-line, .bmc-line-btn, .bmc-hold'), false, 'off: no model line, no card');

    // -- the job waits --------------------------------------------------------------------------------------------------------------
    const held = await waiting({}, { signsIn: false });
    assert.equal(await text(`${card} .bmc-hold-title`), "None of Pia's models is connected");
    assert.deepEqual(await labels(card), ['Sign in to Claude', 'Use another model']);
    assert.equal(await text('#bots-model-btn'), 'Not connected');
    await both('hold'); await clean('hold');
    assert.deepEqual(await overflow(), [], 'the waiting chat overflows nothing');
    await press(card, 'Use another model');
    await waitFor(`document.querySelectorAll('${card} .bmc-other').length === 2`);
    assert.deepEqual(await labels(card), ['Haiku 5.5', 'Gemini Flash', 'Back'], 'only models that are not on the list');
    await both('hold-other', card);
    await press(card, 'Back');
    await press(card, 'Sign in to Claude');
    await waitFor(`document.querySelector('${card}')?.innerText.includes('Still not connected')`);
    assert.deepEqual(await labels(card), ['Try again', 'Use another model']);
    await both('hold-fail', card);
    held.signsIn = true;
    await press(card, 'Try again');
    await waitFor(`document.querySelector('${card}')?.innerText.includes('Starting with Sonnet 5.6')`);
    assert.deepEqual(await labels(card), []);
    await both('hold-going', card);
    await waitFor(`!document.querySelector('${card}')`, 9000);
    const added = await waiting();
    await press(card, 'Use another model'); await waitFor(`!!document.querySelector('${card} .bmc-other')`);
    await click(`${card} .bmc-other[data-key="gem|flash"]`);
    await waitFor(`document.querySelector('${card}')?.innerText.includes('Starting with Gemini Flash')`);
    assert.deepEqual(added.log.at(-1), ['use', 'h1', { endpoint_id: 'gem', model: 'flash' }]);
    await waiting({ reason: 'none', title: 'Connect a model', body: 'Pia needs one to work. Claude, ChatGPT, Gemini, an API key or one on this computer. The job starts after.', fix: [] });
    assert.deepEqual(await labels(card), ['Connect a model']);
    await both('hold-connect', card);
    await waiting({ reason: 'limit', until: 1, title: "Pia's models are used up until 6:56 PM", body: 'This job starts then by itself.', fix: [] });
    assert.deepEqual(await labels(card), ['Use another model', 'Cancel the job']);
    await both('hold-limit', card);
    await press(card, 'Cancel the job');
    await waitFor(`!document.querySelector('${card}')`);

    // a hold that arrives while the chat is open
    sid = await thread('Later'); chat().seed(sid, [{ role: 'user', content: 'Write it up.' }]);
    const live = seed({ chats: { [sid]: {} } });
    await openChat();
    live.holds.h1 = hold(); live.chats[sid] = { model_hold: live.holds.h1 };
    await js(`(document.dispatchEvent(new CustomEvent('kairos:bot-runtime', { detail: ${q({ type: 'bot_model_hold', sessionId: sid, hold: hold() })} })), true)`);
    await waitFor(`!!document.querySelector('${card}')`);

    }
    if (part('rest')) {
    // -- the Inbox: one item -------------------------------------------------------------------------------------------------------
    const routineHold = hold({ id: 'h2', kind: 'routine', session_id: null, title: 'Morning prices is waiting', body: "None of Pia's models is connected. It has missed 2 runs and tells you once.", missed: 2 });
    seed({ holds: { h2: routineHold } });
    demoState.botsAttention.items = [{ id: 'item:h2', kind: 'model-hold', bot: 'b-pia', subject: routineHold.title, body: routineHold.body, at: Date.now() / 1000 - 60, status: 'open', actions: [], model_hold: routineHold }];
    await navigate('botsShell', { agentId: 'b-pia', section: 'inbox' });
    await waitFor("!!document.querySelector('.bv-ib .bmc-hold')"); await delay(400);
    assert.equal(await text('.bv-ib [data-group="needs"] .bmc-hold'), "Morning prices is waiting None of Pia's models is connected. It has missed 2 runs and tells you once. Sign in to Claude Use another model");
    await both('hold-routine');
    // a chat's waiting job nobody typed: it says which chat, and opens it
    const chatHold = hold({ id: 'h3', kind: 'chat', session_id: 's1', reason: 'spend', title: '“Three shops” is waiting', body: "This month's bot spend cap is reached. An admin can raise it under Settings, Usage and spend.", fix: [] });
    demoState.botsModels.holds = { h3: chatHold };
    demoState.botsAttention.items = [{ id: 'item:h3', kind: 'model-hold', bot: 'b-pia', subject: chatHold.title, body: chatHold.body, at: Date.now() / 1000 - 60, status: 'open', actions: [], model_hold: chatHold, target: { tab: 'chat', sessionId: 's1' } }];
    await navigate('botsHome'); await navigate('botsShell', { agentId: 'b-pia', section: 'inbox' });
    await waitFor("document.querySelector('.bv-ib .bmc-hold')?.innerText.includes('Three shops')"); await delay(400);
    assert.deepEqual(await labels('.bv-ib .bmc-hold'), ['Open chat', 'Cancel the job']);
    await both('hold-chat-inbox');
    await press('.bv-ib .bmc-hold', 'Open chat'); await waitFor("document.querySelector('#chat-messages')?.dataset.sessionId === 's1'");

    // -- a routine: Pia picks, and Last runs ------------------------------------------------------------------------------------------
    demoState.botsAttention.items = [];
    seed();
    const at = (day, h = 8) => { const d = new Date(); d.setDate(d.getDate() - day); d.setHours(h, 0, 0, 0); return d.toISOString(); };
    demoState.botsRoutines = { counter: 1, routines: [{ id: 'rt1', bot_id: 'b-pia', name: 'Morning prices', instructions: 'Read the three shops and note any price that moved.', enabled: true, report: 'notable', schedule: { kind: 'daily', time: '08:00', weekdays: [0, 1, 2, 3, 4], time_zone: 'UTC' },
      next_run_at: at(-1), overlap: 'skip', access: 'normal', deliver: 'normal', duration_minutes: 30, timeout_minutes: null, continuity: false, multi_step: true, call: false, run_on_startup: false, attachments: [], checks: [], source_thread_id: null,
      results_thread_id: null, legacy: false, status: { skipped: {}, check_trouble: [], failure_streak: 0, weekly: {}, wake_at: null, queued: false }, rev: 1, model: null, models: four(), model_hold: null }],
    runs: [['r1', 0, mini, 'quick check'], ['r2', 1, sonnet, 'prices moved'], ['r3', 2, qwen, 'others at their limit'], ['r4', 5, mini, 'quick check']].map(([id, day, from, why]) => ({ id, routine_id: 'rt1', status: 'completed', scheduled_for: at(day), started_at: at(day), finished_at: at(day),
      trigger_type: 'schedule', retry_count: 0, execution_thread_id: null, destination: null, attention: false, seen: true, report_state: null, output: '', error: null, model_pick: pick(from, why) })) };
    await navigate('botsShell', { agentId: 'b-pia', section: 'routines' });
    await waitFor("!!document.querySelector('[data-routine-id=\"rt1\"] .km-link')"); await click('[data-routine-id="rt1"] .km-link');
    const sheet = '.bots-ed-dialog';
    await waitFor(`!!document.querySelector('${sheet} [name="model"]')`); await delay(500);
    assert.equal(await js(`document.querySelector('${sheet} [name="prompt"]').value`), 'Read the three shops and note any price that moved.', 'the instructions are there');
    const chosen = () => js(`document.querySelector('${sheet} [name="model"]').selectedOptions[0].textContent`);
    assert.equal(await chosen(), 'Pia picks');
    await both('routine-model');
    const lines = scope => js(`[...document.querySelectorAll('${scope} .bmc-line')].map(n => n.innerText.replace(/\\s+/g, ' ').replace(/^Q /, '').trim())`);
    const said = ['GPT mini · quick check', 'Sonnet 5.6 · prices moved', 'Qwen 3 · others at their limit', 'GPT mini · quick check'];
    assert.deepEqual(await lines(sheet), said);
    await js(`(document.querySelector('${sheet} .bmc-runs').scrollIntoView({ block: 'end' }), true)`);
    await both('routine'); await clean('routine');
    await js(`(() => { const n = document.querySelector('${sheet} [name="model"]'); n.value = 'gpt|mini'; n.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    assert.equal(await chosen(), 'GPT mini (ChatGPT · Personal)');
    assert.equal(demoState.botsRoutines.routines[0].model, null, 'nothing is saved before Save');
    await press(sheet, 'Save');
    await waitFor(`!document.querySelector('${sheet}')`);
    assert.equal(demoState.botsRoutines.routines[0].model, 'gpt|mini', 'Save keeps the one model');
    // Automations: the same row and lines in a routine's details, saved at once; and a run that waits
    demoState.botsRoutines.routines[0].model_hold = hold({ id: 'h2', kind: 'routine', session_id: null, title: 'Morning prices is waiting', body: "None of Pia's models is connected. It has missed 2 runs and tells you once.", missed: 2 });
    await navigate('botsAutomations', { botId: 'b-pia', select: 'routine:rt1' });
    await waitFor("!!document.querySelector('.bots-auto-details-body .bmc-routine')"); await delay(500);
    assert.equal(await text('.bots-auto-details-body .bmc-routine .bmc-value'), 'GPT mini');
    assert.deepEqual((await lines('.bots-auto-details-body')).slice(0, 2), said.slice(0, 2));
    assert.ok(await exists('.bots-auto-details-body .bmc-hold'), 'the waiting run shows its card');
    // The open automation's card stands beside its row, never over its switch (the width here is the page's beside the Bots list).
    const beside = await js("(() => { const card = document.querySelector('.bv-auto-side').getBoundingClientRect(); return [...document.querySelectorAll('.bv-auto .bv-rest-col, .bv-auto .bv-rt, .bv-auto .bv-rt [role=switch]')].filter(n => n.getClientRects().length).map(n => Math.round(card.left - n.getBoundingClientRect().right)); })()");
    assert.ok(beside.length >= 3 && beside.every(gap => gap >= 0), `the list ends where the open card starts: ${beside}`);
    await both('automations'); await clean('automations');
    await click('.bots-auto-details-body .bmc-routine .bmc-value'); await waitFor("!!document.querySelector('.bmc-menu')");
    await press('.bmc-menu', 'Pia picks');
    await waitFor("document.querySelector('.bots-auto-details-body .bmc-routine .bmc-value')?.innerText.trim() === 'Pia picks'");
    assert.equal(demoState.botsRoutines.routines[0].model, null);

    // -- narrow --------------------------------------------------------------------------------------------------------------------------
    await size(900);
    seed({ bots: { 'b-pia': { on: true, models: [{ ...sonnet }, { ...opus }, lost(mini, 'signed_out'), { ...qwen }] } } });
    await access();
    await both('narrow');
    assert.deepEqual(await overflow(), [], 'Access overflows nothing at 900');
    assert.deepEqual(await where(), ['access', '', 'Access'], 'a page at 900 too');
    await js("(document.querySelector('#rd-bots-popout [aria-label=\"Close bots\"]')?.click(), true)"); await delay(500);
    await both('narrow-page');
    await js("(() => { const n = document.querySelector('.bv-access-scroll'); n.scrollTop = n.scrollHeight; return true; })()"); await delay(300);
    assert.ok(await js("(() => { const r = [...document.querySelectorAll('.bv-ac-link')].at(-1).getBoundingClientRect(); return r.bottom <= innerHeight && r.right <= innerWidth; })()"), 'the page scrolls to its last link at 900');
    await both('narrow-end');
    assert.equal(await js(`[...document.querySelectorAll('${section} .bmc-row')].every(n => n.scrollWidth <= n.clientWidth + 1)`), true, 'no row is cut at 900');
    await waiting();
    await js("(document.querySelector('#rd-bots-popout [aria-label=\"Close bots\"]')?.click(), document.querySelector('#rd-bots-popout .bl-pop-close, #rd-bots-popout [title=\"Close\"]')?.click(), true)"); await delay(400);
    const inView = await js(`(() => { const r = document.querySelector('${card}').getBoundingClientRect(); return r.width > 0 && r.right <= innerWidth && ['Sign in to Claude', 'Use another model'].every(label => { const b = [...document.querySelectorAll('${card} button')].find(n => n.textContent.trim() === label).getBoundingClientRect(); const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2); return !!top?.closest('${card}'); }); })()`);
    await both('narrow-hold');
    assert.equal(inView, true, 'the waiting card and its buttons can be reached at 900');
    assert.deepEqual(await overflow(), [], 'the waiting chat overflows nothing at 900');
    }
    console.log(`bot model pictures: ${folder}`);
  } catch (error) {
    await shot(`failed-${process.env.MODELS_PART || 'all'}`).catch(() => {});
    console.log(await js("JSON.stringify({ lines: [...document.querySelectorAll('.bmc-line, .bmc-line-btn, .bmc-hold')].map(n => n.outerHTML.slice(0, 300)), view: document.querySelector('.bv-ib')?.innerText })").catch(() => ''));
    console.log('the routines, as asked for now: ' + await js("fetch('/api/bot-routines?bot_id=b-pia', { cache: 'no-store' }).then(async r => r.status + ' ' + (await r.text()).slice(0, 200))").catch(String) + '; the card: ' + await js("document.querySelector('.bv-rt-card')?.innerText").catch(String));
    throw error;
  } finally {
    await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(startMode)} })).then(() => true)`).catch(() => {});
    if (saved.botsModels === undefined) delete demoState.botsModels; else demoState.botsModels = saved.botsModels;
    await size(1440).catch(() => {});
    await restore();
  }
};
