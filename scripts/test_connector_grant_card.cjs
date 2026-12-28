// What the connector card says for bots and tasks (static/js/connectorGrantCard.js). Run: node scripts/test_connector_grant_card.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  globalThis.document ??= { addEventListener() {}, documentElement: { dataset: {} } };
  globalThis.window ??= globalThis;
  globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {} });
  const { connectorGrantModel } = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'connectorGrantCard.js')));
  const bot = { kind: 'bot', name: 'Scout', added: ['Google'], level: 'read', notes: ['Google becomes read only'] };
  const task = { kind: 'task', name: 'Morning mail', added: ['Gmail', 'Calendar'], result: 'done' };
  const both = connectorGrantModel({ state: 'preview', items: [bot, { ...bot, level: 'write', notes: [] }, task] });
  assert.equal(both.title, 'Connectors for your bots and tasks');
  assert.deepEqual(both.rows.map(r => r.line), ['Google: read only', 'Google: read and make changes', 'Gmail, Calendar']);
  assert.deepEqual(both.rows[0].notes, ['Google becomes read only']);
  assert.ok(both.canApply && !both.canUndo);
  assert.equal(connectorGrantModel({ state: 'applied', items: [task] }).title, 'Connectors for your tasks');
  assert.equal(connectorGrantModel(null).rows.length, 0);
  // Which device answered, when the server says so (host feature connector_grants_on_phone); else the words as before.
  const status = (state, more) => connectorGrantModel({ state, items: [task], ...more }).status;
  assert.deepEqual(['preview', 'applied', 'cancelled', 'undone'].map(state => status(state)), ['Waiting for you', 'Applied', 'Cancelled', 'Undone']);
  const where = { answered_on: "on Ana's phone", undone_on: 'on the computer' };
  assert.deepEqual(['applied', 'cancelled', 'undone'].map(state => status(state, where)),
    ["Applied on Ana's phone", "Cancelled on Ana's phone", 'Undone on the computer']);
  console.log('PASS connector grant card');
})().catch(error => { console.error(error); process.exit(1); });
