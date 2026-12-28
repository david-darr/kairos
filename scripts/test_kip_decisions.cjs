// Kip's decision cards (static/js/kipDecisions.js): the pure rules, plain Node. Run: node scripts/test_kip_decisions.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
  // The module imports the DOM helper; the pure functions need none of it.
  const source = fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'kipDecisions.js'), 'utf8').replace(/^import .*$/gm, '');
  const M = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const items = [{ id: 'a', state: 'open', expires_at: 200 }, { id: 'b', state: 'open', expires_at: 50 }, { id: 'c', state: 'approved', expires_at: 200 }, { id: 'd', state: 'stale' }];
  assert.deepEqual(M.openDecisions(items, 100).map(i => i.id), ['a'], 'only open cards still in time');
  assert.deepEqual(M.openDecisions(null, 0), []);
  assert.equal(M.decisionResult({ ok: true, state: 'approved' }), 'Approved.');
  assert.equal(M.decisionResult({ ok: true, state: 'declined' }), 'Declined. Nothing was sent.');
  for (const reason of ['changed', 'recipients_changed', 'stale']) assert.match(M.decisionResult({ ok: false, reason }), /fresh look. Nothing was sent/);
  assert.match(M.decisionResult({ ok: false, reason: 'expired' }), /ran out of time. Nothing was sent/);
  assert.match(M.decisionResult({ ok: false, reason: 'unknown' }), /Nothing was sent/);
  assert.equal(M.recipientLine(['+1 555 0100']), 'To +1\u00a0555\u00a00100', 'no match: the number alone');
  assert.equal(M.recipientLine(['+1 555 0100', '+1 555 0101'], { '+1 555 0100': 'Sam Ortiz' }), 'To Sam Ortiz \u00b7\u00a0+1\u00a0555\u00a00100, +1\u00a0555\u00a00101');
  assert.equal(M.recipientLine(['you']), 'To you');
  assert.equal(M.recipientLine([]), '');
  const noon = new Date(2026, 11, 21, 12, 0).getTime() / 1000;
  assert.match(M.untilLine(noon + 3600, noon), /^Until 1:00\s?(PM)?$|^Until 13:00$/);
  assert.match(M.untilLine(noon + 86400, noon), / tomorrow$/);
  assert.equal(M.untilLine(undefined, noon), '');
  assert.equal(M.decisionMark({ ok: true, state: 'approved' }), 'check');
  assert.equal(M.decisionMark({ ok: true, state: 'declined' }), 'cross');
  assert.equal(M.decisionMark({ ok: false, reason: 'expired' }), 'clock');
  assert.equal(M.decisionMark({ ok: false, reason: 'changed' }), 'again');
  assert.equal(M.decisionMark({ ok: false, reason: 'used' }), 'alert');
  console.log('Kip decision card rules passed (19).');
})().catch(error => { console.error(error); process.exit(1); });
