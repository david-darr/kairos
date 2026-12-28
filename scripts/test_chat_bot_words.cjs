// The words and the pure rules of a bot that answers in a chat (static/js/chatBotModel.js). No browser.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const m = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'chatBotModel.js')).href);
  const pia = { id: 'pia', name: 'Pia', job: 'Designer' }, base = { session_id: 's', can_change: true, bot: pia, status: 'ready', pending: null, waiting: null, deleted: null, moved: null };
  const bar = (more, own) => m.answerBar({ ...base, ...more }, own), acts = b => b.acts.map(a => a[1]);
  assert.equal(m.answerBar(null), null); assert.equal(bar({}), null);
  assert.equal(m.promptText(base, 'Ask'), 'Message Pia'); assert.equal(m.promptText({ ...base, bot: null }, 'Ask'), 'Ask');
  let b = bar({ bot: null, status: 'kairos', pending: { bot: pia } }); assert.equal(b.text, 'Pia answers after this reply.'); assert.deepEqual(acts(b), ['Undo']); assert.ok(!b.block);
  assert.equal(bar({ pending: { bot: null } }).text, 'Kairos answers after this reply.');
  b = bar({ waiting: { index: 2, busy: 3 } }); assert.equal(b.text, 'Pia is busy in 3 other chats. Your message is next.'); assert.deepEqual(acts(b), ['Ask Kairos']); assert.ok(b.block);
  assert.equal(bar({ waiting: { index: 2, busy: 1 } }).text, 'Pia is busy in 1 other chat. Your message is next.');
  assert.equal(bar({ waiting: { index: 2, busy: 0 } }).text, 'Pia is busy. Your message is next.');
  b = bar({ status: 'off' }); assert.equal(b.text, 'Pia is off.'); assert.deepEqual(acts(b), ['Ask Kairos', 'Turn on']); assert.ok(b.block);
  assert.deepEqual(acts(bar({ status: 'archived' })), ['Ask Kairos', 'Restore Pia']);
  assert.match(bar({ status: 'no_model' }).text, /None of Pia.s models is connected\./);
  assert.deepEqual(acts(bar({ status: 'off', can_change: false })), ['Ask Kairos'], 'only the owner turns a bot on');
  b = bar({ status: 'off' }, { forKairos: true }); assert.equal(b.text, 'Kairos answers your next message.'); assert.ok(!b.block);
  b = bar({ bot: null, status: 'kairos', deleted: { name: 'Pia' } }); assert.equal(b.text, 'Pia was deleted. Kairos answers now.'); assert.deepEqual(acts(b), ['Choose a bot']);
  assert.match(bar({ moved: { to: { name: 'Bike shop' }, from: { name: 'Orbit launch' } } }).text, /^Now in Bike shop\. Pia can use its files, not Orbit launch.s\.$/);
  assert.equal(bar({ moved: { to: null, from: { name: 'Orbit launch' } } }).text, 'Out of Orbit launch. Pia cannot use its files now.');
  b = m.answerBar({ ...base, bot: null }, { failed: { name: 'Pia' } }); assert.equal(b.text, 'Could not add Pia. Kairos still answers.'); assert.equal(b.tone, 'failed');
  assert.equal(m.lineText({ bot: pia }), 'Pia answers from here'); assert.equal(m.lineText({ bot: null }), 'Kairos answers from here');
  assert.equal(m.lineUndo({ bot: pia, before: null, undo: true }, true), false, 'the first bot has no Undo on its line');
  assert.equal(m.lineUndo({ bot: null, before: pia, undo: true }, true), true); assert.equal(m.lineUndo({ bot: null, before: pia, undo: true }, false), false);
  assert.deepEqual(m.findBots([pia, { name: 'Max', job: 'Research' }], 'des').map(x => x.name), ['Pia']);
  const access = { brings: { approvals: 'Asks first', connections: ['Canva'], memory: 'Its own notes' }, gives: { project: { name: 'Orbit launch' }, folder: 'orbit-launch', messages: 'Everything said here' }, not_shared: ['GitHub'] };
  assert.deepEqual(m.accessRows('Pia', access).map(([h, rows]) => [h, rows.map(r => r[2])]), [['Pia brings', ['Asks first', 'Canva', 'Its own notes']], ['This chat gives', ['Orbit launch, files and instructions', 'orbit-launch, read and change', 'Everything said here']]]);
  assert.equal(m.notShared(access), 'Not shared: GitHub, connected for Kairos only.'); assert.equal(m.notShared({ not_shared: [] }), '');
  // A bot that picks its model for each message.
  const own = [{ key: 'a|1', endpoint_id: 'a', model: '1', name: 'Sonnet 5.6', mark: 'claude' }, { key: 'b|', endpoint_id: 'b', model: null, name: 'GPT mini', mark: 'openai' }], picks = { on: true, count: 2, usable: 2, models: own, pinned: null };
  assert.equal(m.choiceGroups(null), null); assert.equal(m.choiceGroups({ on: false }), null, 'it does not pick: the usual list');
  const lists = m.choiceGroups(picks); assert.equal(lists.only, true); assert.deepEqual(lists.map(g => [g.label, g.items.map(i => [i.name, !!i.current])]), [['It picks', [['A model for each job', true]]], ['Always this one', [['Sonnet 5.6', false], ['GPT mini', false]]]]);
  assert.deepEqual(m.choiceGroups({ ...picks, pinned: 'b|' }).flatMap(g => g.items).filter(i => i.current).map(i => i.name), ['GPT mini']);

  const sent = m.choiceGroups({ ...picks, models: [...own, { key: 'c|qwen3', endpoint_id: 'c', model: 'qwen3', kind: 'local', name: 'Qwen 3' }] })[1].items.map(i => [i.endpointId, i.model]);
  assert.deepEqual(sent, [['a', '1'], ['b', undefined], ['c', undefined]], 'a local model is sent without a version, which the server refuses');
  const mark = (more, model = { connected: true }) => m.whoMark({ ...base, model, model_choice: { ...picks, ...more } }, 'chat');
  assert.equal(mark({}), ''); assert.equal(mark({ pinned: 'b|' }), 'openai'); assert.equal(mark({ usable: 0 }), 'claude');
  assert.equal(m.whoMark({ ...base, model: { connected: true } }, 'chat'), 'chat'); assert.equal(m.whoMark({ ...base, model: { connected: false } }, 'chat'), 'chat', 'as drawn: its mark, then "Not connected"');
  assert.equal(bar({ status: 'no_model', model_hold: { id: 'h' } }), null, 'the waiting card says it, not the bar too');
  console.log('chat bot words: ok');
})().catch(error => { console.error(error); process.exit(1); });
