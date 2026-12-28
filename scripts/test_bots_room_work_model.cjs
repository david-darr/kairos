// The room Work card's data helpers (static/js/botsRoomWorkModel.js): states, who must act, cost and due lines, the
// compare pair, receipts and catch-up rows. Run: node scripts/test_bots_room_work_model.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const m = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'botsRoomWorkModel.js')).href);
  const names = { 'b-nora': 'Nora', 'b-pia': 'Pia' };
  const nameOf = id => names[id] || id;
  let n = 0;
  const ok = (name, fn) => { fn(); n += 1; console.log('ok', name); };

  ok('states have plain words', () => {
    assert.deepEqual(['proposed', 'ready', 'working', 'review', 'accepted'].map(s => m.STATE_WORD[s]),
      ['Proposed', 'Ready', 'Working', 'Review', 'Accepted']);
  });
  ok('a blocked card says who must act and why', () => {
    assert.equal(m.blockedLine({ blocked: { party: { kind: 'person' }, reason: 'Which venue?' } }, nameOf), 'You · Which venue?');
    assert.equal(m.blockedLine({ blocked: { party: { kind: 'bot', bot_id: 'b-nora' }, reason: 'Waiting on the date' } }, nameOf), 'Nora · Waiting on the date');
    assert.equal(m.blockedLine({ state: 'working' }, nameOf), '');
  });
  ok('cost reads as a floor when a run had no price', () => {
    assert.equal(m.costLine({ ceiling_usd: 5, spent_usd: 1.5 }), '$1.50 of $5.00');
    assert.equal(m.costLine({ ceiling_usd: 5, spent_usd: 1.5, floor: true }), '$1.50 of $5.00 or more');
    assert.equal(m.costLine({ ceiling_usd: null }), '');
    assert.equal(m.costLine(null), '');
  });
  ok('due time reads as due or was due', () => {
    assert.match(m.dueLine(2000000000, 1900000000), /^Due /);
    assert.match(m.dueLine(1000000000, 1900000000), /^Was due /);
    assert.equal(m.dueLine(null), '');
  });
  ok('actions follow the state', () => {
    assert.deepEqual(m.actions({ state: 'review', options: { reassign: true } }), ['approve', 'notes', 'decline', 'reassign']);
    assert.deepEqual(m.actions({ state: 'blocked', options: { reassign: true, finish_partial: true } }), ['reassign', 'finish_partial']);
    assert.deepEqual(m.actions({ state: 'accepted', options: { reassign: true } }), []);
  });
  ok('compare needs two revisions and takes the newest two', () => {
    assert.equal(m.comparePair({ revisions: [{ n: 1 }] }), null);
    assert.deepEqual(m.comparePair({ revisions: [{ n: 1 }, { n: 2 }, { n: 3 }] }).map(r => r.n), [2, 3]);
  });
  ok('a receipt line counts sent back and kept', () => {
    assert.equal(m.receiptLine({ changed: ['date', 'venue'], invalidated: ['a', 'b'], kept: [{}, {}, {}] }), 'Brief changed: date, venue · 2 sent back · 3 kept');
  });
  ok('catch-up rows come from the threads', () => {
    const rows = m.catchUpRows({ threads: [{ thread_id: 't1', title: '', goal: 'Launch cover', count: 4,
      announcements: [{ bot_id: 'b-pia', title: 'Cover ready', outcome: 'done' }], latest: { preview: 'All set' } }] }, nameOf);
    assert.equal(rows[0].title, 'Launch cover');
    assert.deepEqual(rows[0].lines, ['Pia · Cover ready · done']);
    assert.equal(rows[0].latest, 'All set');
  });
  ok('profile lines: spend, verified and archived counts', () => {
    assert.equal(m.spendLine({ cost_usd: 2.5, floor: true }), '$2.50 this month or more');
    assert.equal(m.spendLine(null), 'No spend recorded this month');
    assert.equal(m.verifiedLine(null), 'Nothing verified yet');
    assert.equal(m.verifiedLine({ title: 'Cover', verified_by: 'reviewer', at: 1000 }, 1000 + 2 * 86400), 'Cover · checked by a teammate · 2 days ago');
    assert.equal(m.archivedLine('Archived Dec 3', { conversations: 4, routines: 1, rooms: 0 }), 'Archived Dec 3 · 4 chats · 1 routine');
    assert.equal(m.archivedLine('Archived Dec 3', undefined), 'Archived Dec 3');
  });
  ok('what a change reaches and a routine\'s slots', () => {
    assert.equal(m.reachLine({ jobs: [{}, {}], routines: [{}], rooms: [] }), '2 jobs · 1 routine');
    assert.equal(m.reachLine({}), 'Nothing running');
    assert.deepEqual(m.slotsOf('Summarise {topic} for {audience}, then {topic} again'), ['topic', 'audience']);
    assert.deepEqual(m.slotsOf('No slots'), []);
  });
  ok('who can take a job over, and why another cannot', () => {
    assert.deepEqual(m.takers([{ bot_id: 'a', name: 'Milo', state: 'available' }, { bot_id: 'b', name: 'Kai', state: 'working' }, { bot_id: 'c', name: 'Nora', state: 'restricted', reason: 'Turned off' }]),
      [{ id: 'a', name: 'Milo', word: 'Available' }, { id: 'b', name: 'Kai', word: 'Working' }, { id: null, name: 'Nora', word: 'Turned off' }]);
    assert.deepEqual(m.takers([]), [{ id: null, name: 'No other bot', word: '' }]);
  });
  console.log(`${n} passed`);
})().catch(error => { console.error(error); process.exit(1); });
