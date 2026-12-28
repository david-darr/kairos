// A read that failed is told as that, never as "nothing" or as a figure, and a press always ends: Kip's page, a bot's Access, Bots
// home, the connect guide and the model cards. The real modules over small-page.cjs; the server faked.
// Run: node scripts/test_window_unread_facts.cjs      ONLY="part of a name" runs those cases
const assert = require('node:assert/strict');
const page = require('./small-page.cjs');
const { load, host, serve, sent, settle, gone, press, button, labelled, alerts, test } = page;

const refused = () => new Error('500: Internal Server Error');
const FAILS = [['no connection', gone], ['a server fault', refused]];
const waitFor = async (what, ready) => { for (let i = 0; i < 400; i += 1) { const found = ready(); if (found) return found; await settle(2); } throw new Error(`never came: ${what}`); };

// -- Kip's page (views/kip.js, kipCompanion.js) ---------------------------------------------------------------------------------
const NO_KIP = 'Kip is not set up on this account yet.';
for (const [why, fail] of FAILS) test(`Kip: with ${why}, the page does not say that there is no Kip, and Try again asks again`, async () => {
  let answer = fail;
  serve(path => (path === '/api/front-desk/companion' ? answer() : new Error('404: Not Found')));
  (await load('kipCompanion.js')).resetCompanionForTest();
  const root = host();
  await (await load('views/kip.js')).render(root, 'kip', {});
  await settle();
  assert.deepEqual(alerts(root), ['Kip could not load. Try again in a moment.'], root.textContent);
  assert.ok(!root.textContent.includes(NO_KIP));
  answer = () => new Error('404: Front desk not found');
  await press(button(root, 'Try again')); await settle();
  assert.equal(root.textContent, NO_KIP);
});
test('Kip: a server that is not ready yet is a page that could not load, and a Kip that is gone is let go of', async () => {
  let answer = () => ({ bot_id: 'kip', main_thread_id: 't1' });
  serve(() => answer());
  const kip = await load('kipCompanion.js'); kip.resetCompanionForTest();
  await kip.refreshCompanion();
  answer = () => new Error('503: The front desk is not ready yet');
  assert.equal((await kip.refreshCompanion()).bot_id, 'kip', 'the last known answer stays');
  assert.equal(kip.kipUnread(), true);
  answer = () => new Error('404: Front desk not found');
  assert.equal(await kip.refreshCompanion(), null);
  assert.equal(kip.kipUnread(), false);
});
test('Kip: an account that has none is still told so', async () => {
  serve(() => new Error('404: Front desk not found'));
  (await load('kipCompanion.js')).resetCompanionForTest();
  const root = host();
  await (await load('views/kip.js')).render(root, 'kip', {});
  assert.equal(root.textContent, NO_KIP);
});

// -- A bot's Access: the spend tile (botsPageAccess.js) --------------------------------------------------------------------------
async function access(budget) {
  await page.freshly();
  serve(path => (path === '/api/bot-usage/budget' ? budget() : path === '/api/models' || path === '/api/channels' ? [] : new Error('404: Not Found')));
  document.documentElement.classList.add('bots-v24');
  const root = host(), agent = { id: 'mara', name: 'Mara' };
  try {
    const made = (await load('botsPageAccess.js')).mountAccess(root, { agent: () => agent, threadId: () => 't1', onChanged() {} });
    await settle(30);
    const words = root.querySelector('[data-row="spend"]').textContent;
    made?.dispose?.();
    return words;
  } finally { document.documentElement.classList.remove('bots-v24'); }
}
for (const [why, fail] of FAILS) test(`Access: with ${why}, the spend limit is not "No limit" and not $0`, async () => {
  const words = await access(fail);
  assert.ok(words.includes('Could not load'), words);
  assert.ok(!/No limit|so far/.test(words), words);
});
test('Access: the spend limit and what is spent show when they are read', async () => {
  assert.ok((await access(() => ({ spent_usd: 3, monthly_usd: 20 }))).includes('$20 a month$3 so far'));
  assert.ok((await access(() => ({ spent_usd: 0, monthly_usd: null }))).includes('No limit$0 so far'));
});

// -- Bots home (botsBriefing.js) -------------------------------------------------------------------------------------------------
async function home(inbox) {
  serve(path => (path.startsWith('/api/agents') ? [{ id: 'mara', name: 'Mara', enabled: true, status: 'idle' }] : path.startsWith('/api/bot-attention/inbox') || /inbox/.test(path) ? inbox() : new Error('404: Not Found')));
  const root = host();
  const made = await (await load('botsBriefing.js')).renderBriefing(root);
  await waitFor('the briefing', () => root.querySelector('.bb-left') || root.querySelector('.bb-message'));
  await settle();
  const seen = { words: root.textContent, alerts: alerts(root) };
  if (typeof made === 'function') made(); else made?.dispose?.();
  return seen;
}
for (const [why, fail] of FAILS) test(`Bots home: with ${why} for the inbox, it does not say that nothing needs you`, async () => {
  const seen = await home(fail);
  assert.deepEqual(seen.alerts, ['Your inbox could not load. Try again in a moment.'], seen.words);
  assert.ok(!/Nothing needs you|All caught up/.test(seen.words), seen.words);
});
test('Bots home: an empty inbox that was read says that nothing needs you', async () => {
  const seen = await home(() => ({ rows: [] }));
  assert.ok(seen.words.includes('Nothing needs you'), seen.words);
  assert.deepEqual(seen.alerts, []);
});

// -- The connect guide and a job that waits (botsModelChoice.js, modelSetup.js) --------------------------------------------------
const HOLD = { id: 'h1', bot_name: 'Mara', state: 'waiting', reason: 'none', title: 'Mara has no model', body: 'The job waits.', kind: 'chat', fix: [] };
test('A waiting job: closing the connect guide with nothing connected frees its buttons', async () => {
  serve(path => (path.startsWith('/api/model-setup') ? {} : new Error('404: Not Found')));
  const root = host();
  const made = (await load('botsModelChoice.js')).mountHold(root, { cancel: true });
  made.update(HOLD);
  press(button(root, 'Connect a model'));
  const guide = await waitFor('the guide', () => document.body.querySelector('.model-setup-panel'));
  assert.ok(button(root, 'Connect a model')?.disabled ?? true, 'busy while the guide is open');
  await press(guide.all().concat(guide.parentElement?.all() || []).find(n => n.tagName === 'BUTTON' && /^Close/.test(n.attrs['aria-label'] || ''))); await settle();
  const again = button(root, 'Connect a model');
  assert.ok(again && !again.disabled, root.innerHTML || root.textContent);
  assert.ok(!sent.some(w => w.path.endsWith('/retry')), 'nothing connected, nothing tried again');
  made.dispose();
});
test('A waiting job that is gone (404) is let go of', async () => {
  serve(() => new Error('404: This job is no longer waiting.'));
  const root = host(), told = [];
  const made = (await load('botsModelChoice.js')).mountHold(root, { cancel: true, onChanged: next => told.push(next) });
  made.update(HOLD);
  await press(button(root, 'Cancel the job')); await settle();
  assert.deepEqual(told, [null]);
  made.dispose();
});
for (const [why, answer, words] of [['a refusal says why', () => new Error('409: This bot is shared with you. Its owner picks the models.'), 'This bot is shared with you. Its owner picks the models.'],
  ['a server fault says that nothing changed', refused, 'Could not save. Nothing changed. Try again.'], ['no connection says that nothing changed', gone, 'Could not save. Nothing changed. Try again.']]) {
  test(`A bot’s models: ${why}`, async () => {
    const model = { key: 'a', name: 'Alpha', account: 'Claude', ok: true, default: true, good_for: 'everyday' };
    serve((path, method) => (method === 'POST' ? answer() : { offered: true, connected: true, on: false, default: model, models: [model], usable: 1, max: 8 }));
    const root = host();
    const made = (await load('botsModelChoice.js')).mountModelSection({ agent: () => ({ id: 'mara', name: 'Mara' }), openModel() {}, onChanged() {} });
    root.append(made.node); await made.load();
    await press(labelled(root, 'Pick a model for each job')); await settle();
    assert.deepEqual(alerts(root), [words]);
    made.dispose();
  });
}

page.run('window unread facts');
