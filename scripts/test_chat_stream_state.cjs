// subscribeState wakes a list only for a change in what it shows about a turn (running, permission, first text,
// connection, title, error), never for each chunk of reply text, and at most once a frame per chat.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
  const code = fs.readFileSync(path.join(__dirname, '../static/js/chatStream.js'), 'utf8');
  const stream = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  const viewers = [];
  global.EventSource = class { constructor() { viewers.push(this); } };
  global.fetch = async url => {
    if (url === '/api/chat/live/snapshot') return { ok: true, json: async () => ({ type: 'snapshot', runs: {} }) };
    throw new Error(`Unexpected request: ${url}`);
  };
  // Who is asked is said the same way by the check before sending and by the turn (static/js/views/chat.js).
  assert.deepEqual(stream.answerFields({ answerBy: 'kairos', modelKey: 'm1|x' }), { answer_by: 'kairos', model_key: 'm1|x' });
  assert.deepEqual(stream.answerFields({ answerBy: undefined, modelKey: null }), {});
  await stream.connect();
  const send = packet => viewers[0].onmessage({ data: JSON.stringify(packet) });
  const frame = () => new Promise(resolve => setTimeout(resolve, 150));  // past the timer backstop (no frames in bare Node)

  const all = [], states = [];
  stream.subscribeAll((id, entry) => all.push([id, entry?.text]));
  const off = stream.subscribeState((id, entry) => states.push([id, entry?.status, !!entry?.text, !!entry?.permission]));
  const run = { turnId: 't1', sessionTitle: 'Chat', prompt: 'hi', text: '', startedAt: 1, status: 'processing', stopping: false,
    permission: null, toolEvents: [], toolSteps: [], error: null, revision: 1 };

  send({ type: 'started', sessionId: 's1', run });
  await frame();
  assert.deepEqual(states, [['s1', 'processing', false, false]], 'a turn starting wakes state listeners once');

  states.length = 0; all.length = 0;
  for (let i = 0; i < 50; i++) send({ type: 'chunk', sessionId: 's1', turnId: 't1', revision: 2 + i, chunk: 'x' });
  await frame();
  assert.equal(all.length, 50, 'subscribeAll still hears every chunk');
  assert.equal(states.length, 1, '50 chunks wake a state listener only for the first text arriving');
  assert.deepEqual(states[0], ['s1', 'processing', true, false]);

  states.length = 0;
  send({ type: 'chunk', sessionId: 's1', turnId: 't1', revision: 100, chunk: 'more' });
  await frame();
  assert.equal(states.length, 0, 'more text changes nothing a list shows');

  send({ type: 'update', sessionId: 's1', turnId: 't1', revision: 101, changes: { permission: { id: 'p1', tool: 'x' } } });
  send({ type: 'update', sessionId: 's1', turnId: 't1', revision: 102, changes: { stopping: true } });
  await frame();
  assert.equal(states.length, 1, 'changes in one frame arrive once, with the latest entry');
  assert.equal(states[0][3], true);

  // A chat renamed while it works: what shows the turn says the new name at once, and lists are woken for it.
  states.length = 0;
  send({ type: 'update', sessionId: 's1', turnId: 't1', revision: 103, changes: { sessionTitle: 'Launch plan' } });
  await frame();
  assert.equal(stream.getInFlight('s1').sessionTitle, 'Launch plan');
  assert.equal(states.length, 1, 'a rename wakes state listeners');

  states.length = 0;
  send({ type: 'update', sessionId: 's1', turnId: 't1', revision: 104, changes: { status: 'done' } });
  await frame();
  assert.deepEqual(states.map(s => s[1]), ['done'], 'a finished turn wakes state listeners');

  // And while its finished turn still shows; nothing else reaches a turn that is over.
  let named = null;
  const offAll = stream.subscribeAll((id, entry) => { named = entry && [entry.sessionTitle, entry.status, entry.text.length]; });
  const length = stream.getInFlight('s1')?.text.length;
  send({ type: 'update', sessionId: 's1', turnId: 't1', revision: 105, changes: { sessionTitle: 'Launch, final', text: 'no' } });
  assert.ok(length > 0, 'the finished turn is still held');
  assert.deepEqual(named, ['Launch, final', 'done', length]);
  offAll();

  off();
  states.length = 0;
  send({ type: 'started', sessionId: 's2', run: { ...run, turnId: 't2' } });
  await frame();
  assert.equal(states.length, 0, 'an unsubscribed listener hears nothing');
  console.log('PASS: chat stream state subscribers wake for state changes, not reply text, once a frame.');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
