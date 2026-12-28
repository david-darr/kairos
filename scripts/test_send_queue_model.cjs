// What a row of the morning send queue says (static/js/sendQueueModel.js): everyone it goes to, whether the turn that wrote it
// read outside content, and that a long email goes on. Run: node scripts/test_send_queue_model.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const { rowTitle, rowLines, OUTSIDE, RESTORED, SHOWN } = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'sendQueueModel.js')));
  const email = (message, more = {}) => ({ status: 'queued', message: { to: ['pat@example.com'], cc: [], subject: 'Plan', body: 'Hello.', ...message }, ...more });

  assert.equal(rowTitle(email({})), 'pat@example.com: Plan');
  assert.deepEqual(rowLines(email({})), ['Hello.']);
  assert.deepEqual(rowLines(email({ cc: ['lee@example.com', 'sam@example.com'] })), ['Cc: lee@example.com, sam@example.com', 'Hello.']);
  assert.deepEqual(rowLines(email({ cc: ['lee@example.com'] }, { outside: true })), ['Cc: lee@example.com', OUTSIDE, 'Hello.']);

  const long = 'a'.repeat(SHOWN + 1);
  assert.deepEqual(rowLines(email({ body: long })), [`${'a'.repeat(SHOWN)}… Open Edit to read all of it.`]);
  assert.deepEqual(rowLines(email({ body: 'a'.repeat(SHOWN) })), ['a'.repeat(SHOWN)]);

  const text = { kind: 'text', status: 'queued', message: { to: ['Sam (+1 555 010 0100)'], body: long } };
  assert.equal(rowTitle(text), 'Text to Sam (+1 555 010 0100)');
  assert.deepEqual(rowLines(text), [long], 'a text is shown whole');
  assert.deepEqual(rowLines({ ...text, outside: true }), [OUTSIDE, long]);

  assert.deepEqual(rowLines(email({ cc: ['lee@example.com'] }, { status: 'held', result: 'Over the limit.', outside: true })),
    ['Cc: lee@example.com', 'held: Over the limit.'], 'once decided: who it went to and what happened');
  assert.deepEqual(rowLines(email({}, { status: 'sent' })), ['sent']);
  assert.deepEqual(rowLines({ ...text, restored: true }), [RESTORED, long], 'after a restore: it may have gone out already');
  assert.deepEqual(rowLines(email({}, { status: 'sent', restored: true })), ['sent']);
  console.log('PASS: the send queue rows.');
})().catch((error) => { console.error(error); process.exit(1); });
