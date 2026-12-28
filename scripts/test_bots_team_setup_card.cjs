// What the "Team setup" card says of a proposal as the server writes it (services/bot_team_changes.py: `fields` and `before`):
// every new value and the whole of the new instructions. Run: node scripts/test_bots_team_setup_card.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const { setupDiff, setupActions, costLine } = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'botsTeamSetupCard.js')));
  const [update, create] = setupDiff([
    { op: 'update', bot_id: 'b1', fields: { role: 'Reads', soul: 'New words' }, before: { role: 'Helps', soul: 'Old words' } },
    { op: 'create', fields: { name: 'Quill', soul: 'Write short briefs.' } }]);
  assert.deepEqual(update.fields, [{ key: 'role', before: 'Helps', after: 'Reads' }]);
  assert.deepEqual(update.soul.map(line => [line.type, line.text]), [['del', 'Old words'], ['add', 'New words']]);
  assert.equal(create.title, 'Quill');
  assert.ok(create.soul.some(line => line.type === 'add' && line.text === 'Write short briefs.'));
  const [older] = setupDiff([{ op: 'update', name: 'Reader', before: { role: 'Helper' }, after: { role: 'Finds sources' } }]);
  assert.deepEqual(older.fields, [{ key: 'role', before: 'Helper', after: 'Finds sources' }], 'the other shape reads as before');
  assert.deepEqual(setupActions({ state: 'proposed' }), ['apply', 'cancel']);
  const costs = '“Work key” is an API key: it costs money each time.';
  assert.equal(costLine({ state: 'proposed', costs }), `${costs} Apply only if you want that.`);
  assert.equal(costLine({ state: 'applied', costs }), '', 'decided');
  assert.equal(costLine({ state: 'proposed' }), '');
  console.log('PASS: the team setup card.');
})().catch((error) => { console.error(error); process.exit(1); });
