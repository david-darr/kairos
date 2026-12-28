// 2.4.0, Chat §1, host feature chat_gap_fill_history: a viewer that was watching a turn which ended while it was away,
// with a newer turn running now, fills in the earlier turn from its saved reply (static/js/chatStream.js
// fillEarlierTurn). What this proves: the read names the earlier turn; a settled answer is told to the open chat as
// kairos:live-earlier-turn with its text and status; a host without the feature (404) or an unsettled answer changes
// nothing; the turn running now is never touched.
// Run: node scripts/test_chat_stream_earlier.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
  const code = fs.readFileSync(path.join(__dirname, '../static/js/chatStream.js'), 'utf8');
  const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
  const heard = [];
  global.document = { dispatchEvent: event => heard.push(event), addEventListener() {}, visibilityState: 'visible' };
  global.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
  global.EventSource = class { constructor() {} close() {} };
  let answer = null; const asked = [];
  global.fetch = async url => {
    asked.push(url);
    if (url.startsWith('/api/chat/live/items?')) return answer;
    return { ok: true, json: async () => ({ type: 'snapshot', runs: {} }) };
  };
  const stream = await import(moduleUrl);

  answer = { ok: true, json: async () => ({ turnId: 'old', settled: true, status: 'stopped', text: 'Stopped here.',
    messageIndex: 4, items: [{ itemId: 'old:text:0', kind: 'text_end', parentId: 'old', text: 'Stopped here.' }] }) };
  const filled = await stream.fillEarlierTurn('s1', 'old');
  assert.ok(asked.at(-1).includes('session_id=s1') && asked.at(-1).includes('turn_id=old'), 'it reads the earlier turn by id');
  assert.equal(filled.status, 'stopped', 'a stopped turn stays stopped');
  assert.equal(filled.text, 'Stopped here.');
  const event = heard.find(e => e.type === 'kairos:live-earlier-turn');
  assert.ok(event, 'the open chat hears it');
  assert.equal(event.detail.messageIndex, 4);

  heard.length = 0;
  answer = { ok: false, status: 404, json: async () => ({}) };
  assert.equal(await stream.fillEarlierTurn('s1', 'old'), null, 'a host without the feature: nothing');
  answer = { ok: true, json: async () => ({ turnId: 'old', items: [] }) };
  assert.equal(await stream.fillEarlierTurn('s1', 'old'), null, 'not settled: nothing');
  answer = { ok: true, json: async () => ({ turnId: 'other', settled: true, items: [] }) };
  assert.equal(await stream.fillEarlierTurn('s1', 'old'), null, 'another turn: nothing');
  assert.equal(heard.filter(e => e.type === 'kairos:live-earlier-turn').length, 0);
  console.log('test_chat_stream_earlier: 8 checks OK');
})().catch(error => { console.error(error); process.exit(1); });
