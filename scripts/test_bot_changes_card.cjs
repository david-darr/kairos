// The card for changes to the person's bots (static/js/botChangesCard.js): what it says while the person decides.
// Run: node scripts/test_bot_changes_card.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// The module's helpers look at the page once when they load; nothing here draws.
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {} });

(async () => {
  const { botChangesModel } = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'botChangesCard.js')));
  const costs = '“My key” is an API key: it costs money each time.';
  const items = [{ name: 'Pia', action: 'model', changes: [{ field: 'model', before: 'My sign-in', after: 'My key' }] }];
  assert.equal(botChangesModel({ state: 'preview', items, costs }).costs, `${costs} Apply only if you want that.`);
  assert.equal(botChangesModel({ state: 'applied', items, costs }).costs, '', 'decided');
  assert.equal(botChangesModel({ state: 'preview', items }).costs, '');
  assert.equal(botChangesModel(null).costs, '');
  assert.deepEqual(botChangesModel({ state: 'preview', items, costs }).rows[0].lines, ['My key']);
  console.log('bot changes card: ok');
})().catch(error => { console.error(error); process.exit(1); });
