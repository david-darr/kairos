// What a person has typed outlives a page that draws itself again, a save that failed and a slip of the hand: Settings > Safety, a
// room's side card, and a know-how card being written. The real modules over small-page.cjs; the server faked.
// Run: node scripts/test_window_typed_text.cjs      ONLY="part of a name" runs those cases
const assert = require('node:assert/strict');
const page = require('./small-page.cjs');
const { load, host, serve, sent, settle, type, press, key, button, labelled, field, alerts, test } = page;

const refused = () => new Error('500: Internal Server Error');
const writes = path => sent.filter(w => w.path === path);

// -- Settings, Safety: the send checks (views/settingsSendSafety.js) ------------------------------------------------------------
const RULES = { per_person: 3, per_bot: 40, quiet_start: '21:00', quiet_end: '08:00', preferred_name: 'Sam', other_names: ['Sammy'], ai_words: [], ai_check: false, recent_check: false,
  only_these: { mara: { on: false, people: ['ann@example.com'] } }, deferred: [{ id: 'd1', who: 'Lee', status: 'asked to wait' }] };
const ON = Object.fromEntries(['send_daily_limits', 'text_quiet_hours', 'send_guard_block', 'send_recipient_lists', 'deferred_by_request', 'morning_send_queue', 'contact_pronouns'].map(n => [n, true]));
async function safety(put = null, queuePut = null) {
  let rules = structuredClone(RULES);
  const state = () => ({ any: true, features: ON, rules, bots: [{ id: 'mara', name: 'Mara' }] });
  serve((path, method, body) => {
    if (path === '/api/safety/send-rules') { if (method === 'PUT') { const refusal = put?.(body); if (refusal) return refusal; rules = { ...rules, ...body }; } return state(); }
    if (path.startsWith('/api/safety/send-queue')) { if (method === 'PUT' && queuePut) return queuePut(body); return { items: [{ id: 'q1', kind: 'text', hash: 'h', status: 'queued', message: { to: ['+15550100199'], body: 'See you at nine' } }] }; }
    if (path === '/api/safety/people') return { people: [{ name: 'Ann', pronouns: '', role: '' }] };
    return new Error('404: Not Found');
  });
  const root = host();
  await (await load('views/settingsSendSafety.js')).renderSendSafety(root); await settle();
  return root;
}
test('Safety: turning a bot’s list on saves the names in the field, not the old ones', async () => {
  await safety();
  type(field('People Mara may reach'), 'ann@example.com, @example.org');
  await press(labelled(document.body, 'Only these people for Mara')); await settle();
  assert.deepEqual(writes('/api/safety/send-rules')[0].body, { only_these: { mara: { on: true, people: ['ann@example.com', '@example.org'] } } });
});
test('Safety: a switch or another Save keeps what is typed in every other field', async () => {
  await safety();
  const typed = { 'Your preferred name': 'Samuel', 'Names not to use': 'Sammy, Sam-o', 'Most emails and texts a day to one person': '9', "Ann's pronouns": 'she/her', "Ann's role": 'Printer', 'People Mara may reach': '@example.org' };
  for (const [label, text] of Object.entries(typed)) type(field(label), text);
  await press(labelled(document.body, 'Refuse AI wording')); await settle();
  assert.deepEqual(Object.fromEntries(Object.keys(typed).map(l => [l, field(l).value])), typed);
  await press(button(document.body, 'Clear')); await settle();
  assert.deepEqual(Object.fromEntries(Object.keys(typed).map(l => [l, field(l).value])), typed);
});
test('Safety: a field that was saved shows what the server kept', async () => {
  await safety();
  type(field('Names not to use'), ' Sammy ,, Sam-o ');
  await press(document.body.querySelector('[data-send-save="wording"]')); await settle();
  assert.equal(field('Names not to use').value, 'Sammy, Sam-o');
});
test('Safety: a switch the server refused goes back, and says why', async () => {
  const root = await safety(() => new Error('400: Not a list'));
  await press(labelled(root, 'Refuse AI wording')); await settle();
  assert.equal(labelled(root, 'Refuse AI wording').attrs['aria-checked'], 'false');
  assert.ok(root.textContent.includes('Not a list'));
});
test('Safety: an edited message that could not be saved stays open with its text', async () => {
  let broken = true;
  const root = await safety(null, () => (broken ? new Error('409: This message changed.') : { items: [] }));
  await press(button(root, 'Edit'));
  const box = field('Message');
  type(box, 'See you at ten instead');
  await press(document.body.querySelector('[data-queue-save="q1"]')); await settle();
  assert.ok(field('Message')?.isConnected, 'the dialog is still open');
  assert.equal(field('Message').value, 'See you at ten instead');
  assert.ok(document.body.querySelector('.panel-dialog').textContent.includes('This message changed.'), 'the reason is in the dialog');
  broken = false;
  await press(document.body.querySelector('[data-queue-save="q1"]')); await settle();
  assert.ok(!document.body.querySelector('.panel-dialog'), 'saved, it closes');
});

// -- A room's side card: Work and Usage (botsRoomWork.js, botsRoomPage.js, usageScreens.js) --------------------------------------------
const work = (more = {}) => ({ takeover: null, quiet: null, jobs: [{ cost: { ceiling_usd: 2, spent_usd: 1 }, brief_receipts: [], assignments: [{ id: 'job1', title: 'Write the page', assignee_bot_id: 'mara', state: 'review', files: [], notes: 0, revision: 2, ...more }] }] });
async function roomWork(answers) {
  serve((path, method, body) => { const own = answers(path, method, body); if (own !== undefined) return own; if (path.endsWith('/features')) return { bots_room_work: true, card_state_flow: true, handoff_partial_finish: true }; if (path.endsWith('/work')) return work(); if (path.endsWith('/catch-up')) return {}; return {}; });
  const { drawWork, forgetWorkFeatures } = await load('botsRoomWork.js');
  forgetWorkFeatures();
  const holder = host(), typed = (await load('typedKeep.js').catch(() => null))?.keepTyped();
  let last = null;
  const draw = () => (last = page.freshly().then(() => drawWork(holder, { roomId: 'r1', nameOf: () => 'Mara', refresh: draw, typed })));
  await draw(); await settle();
  return { holder, draw, last: () => last };
}
test('Room work: notes and a money ceiling being typed outlive the page’s own refresh, with the caret', async () => {
  const { draw } = await roomWork(() => undefined);
  type(field('Money ceiling in dollars'), '7.5');
  type(field('Notes for the bot'), 'Shorter, please');
  field('Notes for the bot').setSelectionRange(3, 3);
  await draw(); await settle();
  assert.equal(field('Notes for the bot').value, 'Shorter, please');
  assert.equal(field('Money ceiling in dollars').value, '7.5');
  assert.equal(document.activeElement, field('Notes for the bot'), 'still typing there');
  assert.equal(field('Notes for the bot').selectionStart, 3);
});
test('Room work: notes that could not be sent stay, and notes that were sent go', async () => {
  let broken = true;
  const { holder } = await roomWork((path, method) => (method === 'POST' && broken ? new Error('500: Not sent') : undefined));
  type(field('Notes for the bot'), 'Shorter, please');
  await press(button(holder, 'Send notes')).catch(() => {}); await settle();
  assert.equal(field('Notes for the bot').value, 'Shorter, please');
  broken = false;
  await press(button(holder, 'Send notes')); await settle();
  assert.equal(sent.at(-1).body.text, 'Shorter, please');
  assert.equal(field('Notes for the bot').value, '');
});
test('Room work: a failed read is said, keeps the jobs already shown, and loses nothing typed', async () => {
  let broken = false;
  const { holder, draw } = await roomWork(path => (path.endsWith('/work') && broken ? refused() : undefined));
  type(field('Notes for the bot'), 'Shorter, please');
  broken = true; await draw(); await settle();
  assert.deepEqual(alerts(holder), ['Work could not load. Try again in a moment.']);
  assert.equal(field('Notes for the bot')?.value, 'Shorter, please');
  await draw(); await settle();
  assert.equal(alerts(holder).length, 1, 'said once');
  broken = false; await draw(); await settle();
  assert.deepEqual(alerts(holder), []);
  assert.equal(field('Notes for the bot').value, 'Shorter, please');
});
test('Room work: a first read that fails is not "Work is not available here."', async () => {
  const { holder } = await roomWork(path => (path.endsWith('/work') ? refused() : undefined));
  assert.deepEqual(alerts(holder), ['Work could not load. Try again in a moment.']);
  const none = await roomWork(path => (path.endsWith('/work') ? new Error('404: Not Found') : undefined));
  assert.ok(none.holder.textContent.includes('Work is not available here.'));
});
test('Room usage: a task allowance being typed outlives a refresh', async () => {
  serve(path => (path.endsWith('/work') ? { rows: [{ id: 'job1', title: 'Write', state: 'working', attempts: 1, depth: 0, usage: { input_tokens: 10 }, revision: 1 }], total: { input_tokens: 10 } } : path.endsWith('/budget') ? { ceiling: null } : {}));
  const root = host();
  const made = await (await load('usageScreens.js')).mountTeamUsage(root, { assignmentId: 'job1' }); await settle();
  assert.ok(field('Input tokens for this task'), root.textContent);
  type(field('Input tokens for this task'), '90000');
  await page.freshly(); await made.refresh(); await settle();
  assert.equal(field('Input tokens for this task').value, '90000');
  made.dispose();
});

// The room's page round it (botsRoomPage.js): the repaint every 15 seconds, its tabs, and its team memory.
async function room(answers = () => undefined) {
  const every = [], real = globalThis.setInterval;
  serve((path, method, body) => {
    const own = answers(path, method, body);
    if (own !== undefined) return own;
    if (path === '/api/bot-pulse/features') return { bots_room_work: true, card_state_flow: true };
    if (path === '/api/usage-screens/features') return { on: ['usage_screens', 'team_work_view'] };
    if (path.startsWith('/api/bot-assignments?')) return { assignments: [{ id: 'job1', status: 'running', assignee_bot_id: 'mara', requester: { room_id: 'r1' } }] };
    if (path.startsWith('/api/bot-assignments/') && path.endsWith('/work')) return { rows: [{ id: 'job1', title: 'Write', state: 'working', attempts: 1, depth: 0, usage: { input_tokens: 10 }, revision: 1 }], total: { input_tokens: 10 } };
    if (path.endsWith('/work')) return work();
    if (path === '/api/bot-departments') return { departments: [{ id: 'd1', name: 'Editors' }] };
    if (path.endsWith('/memory')) return { entries: [{ id: 'e1', status: 'proposed', detail: 'Prices end in .99', revision: 4 }, { id: 'e2', status: 'accepted', detail: 'Short titles', revision: 1 }] };
    return {};
  });
  (await load('botsRoomWork.js')).forgetWorkFeatures();
  await (await load('usageScreens.js')).usageFeatures({ fresh: true });
  const outer = host(), root = new page.Node_('div'), header = new page.Node_('header'); outer.append(root); root.append(header);
  const mara = { id: 'mara', name: 'Mara', role: 'Lead', section: 'Editors' };
  const here = { members: [{ bot_id: 'mara', name: 'Mara' }], threads: [{ id: 't1', name: 'Plan' }], default_responder: { kind: 'member', bot_id: 'mara' } };
  const nothing = () => {};
  const { mountRoomPage } = await load('botsRoomPage.js');
  globalThis.setInterval = (fn, ms) => { every.push([ms, fn]); return 0; };
  let made;
  const open = async words => { const tab = button(outer, words); if (!tab) throw new Error(`no tab ${words}`); await press(tab); await settle(); };
  try {
    made = mountRoomPage(root, header, { roomId: 'r1', room: () => here, threadId: () => 't1', agentFor: () => mara, agents: () => [mara], messages: () => [], callSlot: null, redraw: nothing, scroller: () => root, back: nothing, openMembers: nothing, go: nothing });
    made.paint(); await settle();
    await press(outer.querySelector('.bv-panel-btn')); await settle();
  } finally { globalThis.setInterval = real; }
  const tick = async () => { await page.freshly(); for (const [ms, fn] of every) if (ms === 15000) fn(); await settle(); };
  return { outer, open, tick, side: outer.querySelector('.bv-side'), dispose: () => made.dispose() };
}
test('Room: 15 seconds later, notes and an allowance being typed are still there, and so they are after another tab', async () => {
  const { open, tick, dispose } = await room();
  await open('Work');
  type(field('Notes for the bot'), 'Shorter, please');
  await tick();
  assert.equal(field('Notes for the bot').value, 'Shorter, please');
  assert.equal(document.activeElement, field('Notes for the bot'));
  await open('Usage');
  type(field('Input tokens for this task'), '90000');
  await tick();
  assert.equal(field('Input tokens for this task').value, '90000');
  assert.equal(document.activeElement, field('Input tokens for this task'));
  await open('Work');
  assert.equal(field('Notes for the bot').value, 'Shorter, please');
  await open('Usage');
  assert.equal(field('Input tokens for this task').value, '90000');
  dispose();
});
test('Room: the side card closed while Usage is loading reads its figures again once it is open again', async () => {
  let slow = null, reads = 0;
  const { outer, open, tick, dispose } = await room(path => {
    if (!(path.startsWith('/api/bot-assignments/') && path.endsWith('/work'))) return undefined;
    reads += 1;
    const answer = { rows: [{ id: 'job1', title: 'Write', state: 'working', attempts: 1, depth: 0, usage: { input_tokens: 10 }, revision: 1 }], total: { input_tokens: 10 } };
    return slow ? slow.then(() => answer) : answer;
  });
  let let_go; slow = new Promise(done => { let_go = done; });
  await open('Usage');
  await press(outer.querySelector('.bv-panel-btn'));
  slow = null; let_go(); await settle();
  await press(outer.querySelector('.bv-panel-btn')); await settle();
  const before = reads;
  await tick();
  assert.ok(reads > before, `read ${before} times, then ${reads}`);
  dispose();
});
test('Room: Save fact and Dismiss send the fact’s revision as JSON', async () => {
  const { side, open, dispose } = await room();
  await open('Memory');
  await press(button(side, 'Save fact')); await settle();
  assert.deepEqual(sent.at(-1), { method: 'POST', path: '/api/bot-departments/d1/memory/e1/accept', body: { expected_revision: 4 } });
  await press(button(side, 'Dismiss')); await settle();
  assert.deepEqual(sent.at(-1), { method: 'POST', path: '/api/bot-departments/d1/memory/e1/skip', body: { expected_revision: 4 } });
  dispose();
});
test('Room: team memory that could not load is not "in no team" and not "Saved 0"', async () => {
  for (const broken of ['/api/bot-departments', '/api/bot-departments/d1/memory']) {
    const { side, open, dispose } = await room(path => (path === broken ? refused() : undefined));
    await open('Memory');
    assert.deepEqual(alerts(side), ['Team memory could not load. Try again in a moment.'], side.textContent);
    assert.ok(!/in no team|Saved0/.test(side.textContent), side.textContent);
    dispose(); side.remove();
  }
});

// -- Settings, Know-how: a card being written or edited (knowHowPage.js, knowHowCard.js) ----------------------------------------------
const CARDS = [{ id: 'k1', title: 'Water the plants', when_to_use: 'On Mondays', steps: ['Fill the can'], gotchas: [], status: 'active', source: { kind: 'person', date: '2026-12-01' }, revision: 1 },
  { id: 'k2', title: 'Sort the post', when_to_use: '', steps: ['Open it'], gotchas: [], status: 'active', source: { kind: 'person', date: '2026-12-01' }, revision: 1 }];
async function knowHow() {
  serve((path, method, body) => (path === '/api/know-how/status' ? { on: true, learn: true, helper: true, waiting: 0 } : path === '/api/agents' ? [] : path === '/api/know-how' && method === 'GET' ? { cards: CARDS } : method === 'PUT' ? { ...CARDS[0], ...body, revision: 2 } : {}));
  const root = host(), hooks = { asks: null, leaves: [] };
  await (await load('knowHowPage.js')).renderKnowHow(root, { onStatus() {}, openSection() {}, openChat() {}, openBot() {}, onLeave: fn => hooks.leaves.push(fn), askFirst: fn => { hooks.asks = fn; }, current: () => true });
  await settle();
  const row = id => root.querySelector(`button[data-card="${id}"]`) || root.querySelector(`[data-card="${id}"]`).querySelector('button') || root.querySelector(`[data-card="${id}"]`);
  return { root, hooks, row, asked: () => document.body.querySelector('.confirm-panel'), answer: async words => { await press(button(document.body.querySelector('.confirm-panel'), words)); await settle(); }, end: () => hooks.leaves.forEach(fn => fn()) };
}
const WAYS = { Escape: () => key('Escape'), 'a press outside': ({ root }) => press(root.querySelector('.kh-dim')), 'the ×': ({ root }) => press(root.querySelector('.kh-x')), Cancel: ({ root }) => press(button(root, 'Cancel')),
  'another card': ({ row }) => press(row('k2')), 'Write a card': ({ root }) => press(button(root, 'Write a card')) };
for (const [way, leave] of Object.entries(WAYS)) test(`Know-how: ${way} asks once before a card being written goes, and Keep editing keeps it`, async () => {
  const at = await knowHow();
  await press(button(at.root, 'Write a card')); await settle();
  type(field('Title'), 'Feed the cat');
  leave(at); await settle();
  assert.ok(at.asked(), 'it asks');
  assert.equal(document.body.querySelectorAll('.confirm-panel').length, 1);
  assert.ok(at.asked().textContent.includes('Discard this draft?'));
  await at.answer('Keep editing');
  assert.equal(field('Title')?.value, 'Feed the cat', 'kept');
  leave(at); await settle();
  await at.answer('Discard draft');
  assert.notEqual(field('Title')?.value, 'Feed the cat', 'thrown away on a yes');
  at.end();
});
test('Know-how: an edited card asks too, and one with nothing typed closes at once', async () => {
  const at = await knowHow();
  await press(at.row('k1')); await settle();
  await press(button(at.root, 'Edit')); await settle();
  key('Escape'); await settle();
  assert.ok(!at.asked() && !at.root.querySelector('.kh-card'), 'nothing typed, nothing asked');
  await press(at.row('k1')); await settle();
  await press(button(at.root, 'Edit')); await settle();
  type(field('Step 1'), 'Fill the big can');
  press(button(at.root, 'Cancel')); await settle();   // not awaited: it waits for the answer
  await at.answer('Keep editing');
  assert.equal(field('Step 1').value, 'Fill the big can');
  await press(button(at.root, 'Save')); await settle();
  key('Escape'); await settle();
  assert.ok(!at.asked() && !at.root.querySelector('.kh-card'), 'saved, nothing asked');
  at.end();
});
test('Know-how: another Settings page, closing Settings and the app’s own pages ask through the same question', async () => {
  const at = await knowHow(), { canLeaveView, hasLeaveGuard } = await load('leaveGuard.js');
  assert.equal(await at.hooks.asks(), true, 'nothing open');
  await press(button(at.root, 'Write a card')); await settle();
  type(field('Title'), 'Feed the cat');
  for (const ask of [at.hooks.asks, canLeaveView]) {
    let said; ask().then(ok => { said = ok; }); await settle();
    assert.equal(said, undefined, 'it waits');
    await at.answer('Keep editing');
    assert.equal(said, false);
  }
  // A yes throws the card away there and then: Settings only hides itself, and the next press must not ask about it again.
  let gone; at.hooks.asks().then(ok => { gone = ok; }); await settle();
  await at.answer('Discard draft');
  assert.equal(gone, true);
  assert.ok(!at.root.querySelector('.kh-card'));
  assert.equal(await canLeaveView(), true);
  assert.ok(!at.asked(), 'asked once');
  await press(button(at.root, 'Write a card')); await settle();
  type(field('Title'), 'Feed the cat');
  at.root.remove();
  assert.equal(await canLeaveView(), true, 'a page out of sight does not ask');
  at.end();
  assert.equal(hasLeaveGuard(), false, 'the page left takes its question with it');
});

page.run('window typed text');
