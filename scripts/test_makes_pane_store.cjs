// The makes open in the side pane belong to the account that opened them (static/js/makesPaneStore.js).
// Run: node scripts/test_makes_pane_store.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
class Store {
  getItem(k) { return Object.hasOwn(this, k) ? this[k] : null; }
  setItem(k, v) { this[k] = String(v); }
  removeItem(k) { delete this[k]; }
}
(async () => {
  const js = path.join(__dirname, '..', 'static', 'js');
  const P = await import(pathToFileURL(path.join(js, 'makesPaneStore.js')).href);
  const pane = name => ({ v: 2, tabs: [{ sessionId: 's1', url: '/generated-files/012345abcdef_a.md', name, note: 'mine' }], active: 0, maximized: false, open: true });

  // The device's one old entry: the first account that opens takes it as it was, once; the next one finds nothing.
  const storage = new Store();
  storage.setItem('jarvis:artifact-pane', JSON.stringify(pane('old.md')));
  P.setPanePerson('ana', storage);
  assert.deepEqual(P.readPane(storage), pane('old.md'));
  assert.equal(storage.getItem('jarvis:artifact-pane'), null);
  P.setPanePerson('ben', storage);
  assert.equal(P.readPane(storage), null);

  // Each keeps its own over a switch and back.
  P.writePane(pane('ben.md'), storage);
  P.setPanePerson('ana', storage); assert.equal(P.readPane(storage).tabs[0].name, 'old.md');
  P.writePane(pane('ana.md'), storage);
  P.setPanePerson('ben', storage); assert.equal(P.readPane(storage).tabs[0].name, 'ben.md');
  // An old entry never writes over what an account already has.
  storage.setItem('jarvis:artifact-pane', JSON.stringify(pane('older.md')));
  P.setPanePerson('ben', storage); assert.equal(P.readPane(storage).tabs[0].name, 'ben.md');
  assert.equal(storage.getItem('jarvis:artifact-pane'), null);

  // Signing out leaves nothing of that account, also when the page saves once more on its way out.
  P.forgetPanes(null, storage); assert.equal(P.readPane(storage).tabs[0].name, 'ben.md', 'a switch keeps it');
  P.forgetPanes('ben', storage); P.writePane(pane('late.md'), storage); assert.equal(P.readPane(storage), null);
  P.setPanePerson('ana', storage); assert.equal(P.readPane(storage).tabs[0].name, 'ana.md');
  P.setPanePerson('ben:2', storage); P.writePane(pane('two.md'), storage);
  P.forgetPanes('*', storage); assert.deepEqual(Object.keys(storage), []);

  // Without accounts it is one person's, and blocked or broken storage is quiet.
  P.setPanePerson(undefined, storage); P.writePane(pane('local.md'), storage); assert.equal(P.readPane(storage).tabs[0].name, 'local.md');
  storage.setItem('jarvis:artifact-pane:local', '{'); assert.equal(P.readPane(storage), null);
  const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
  P.setPanePerson('ana', blocked); P.writePane(pane('x'), blocked); assert.equal(P.readPane(blocked), null);

  // The app says who it is before the pane is drawn, and both ways of signing out clear it.
  const read = name => fs.readFileSync(path.join(js, name), 'utf8');
  assert.match(read('app.js'), /setDraftPerson\(identity\.username\);\s+setPanePerson\(identity\.username\);/);
  assert.match(read('accountSwitcher.js'), /forgetChatDrafts\(forget\);\s+forgetPanes\(forget\);/);
  assert.ok(!read('chatContent.js').includes('jarvis:artifact-pane'), 'nothing else writes it');
  console.log('PASS makes pane store'); process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
