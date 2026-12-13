// The Library's own tabs (Library Redesign phase 2, static/js/libraryTabs.js): one item one tab, open after the open
// one, close picks a neighbour, reorder, prune of gone items, and the per-account memory across a restart.
//
//   node scripts/test_library_tabs.cjs
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const A = 'a1b2c3d4e5f6', B = 'b1b2c3d4e5f6', C = 'c1c2c3d4e5f6';
const checks = [];
const check = (name, fn) => checks.push([name, fn]);

function memoryStorage() {
  const data = new Map();
  return { getItem: k => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), data };
}

(async () => {
  const T = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'libraryTabs.js')).href);

  check('a tab needs a known kind and clean ids', () => {
    assert.equal(T.makeTab({ kind: 'nope', ref: { makeId: A } }), null);
    assert.equal(T.makeTab({ kind: 'make', ref: { makeId: '../x' } }), null);
    assert.equal(T.makeTab({ kind: 'note', ref: { vaultPath: 'a\\b' } }), null);
    assert.equal(T.makeTab({ kind: 'file', ref: { chatId: A, fileName: 'a/b.pdf' } }), null);
    assert.deepEqual(T.makeTab({ kind: 'note', title: 'Kairos', ref: { vaultPath: 'Projects/Kairos.md', extra: 1 } }),
      { key: 'note:Projects/Kairos.md', kind: 'note', title: 'Kairos', ref: { vaultPath: 'Projects/Kairos.md' } });
    assert.equal(T.makeTab({ kind: 'drive', ref: { driveId: 'drive-doc' } }).title, 'Untitled');
  });

  check('three notes opened one after another are three tabs; reopening the first switches to it', () => {
    // David, 2026-12-11: "opening new vault notes doesnt create a new tab". A note never replaces another note's tab.
    const m = T.createLibraryTabs();
    for (const n of [1, 2, 3]) m.open({ kind: 'note', title: `Note ${n}`, ref: { vaultPath: `Projects/Note ${n}.md` } });
    assert.deepEqual(m.list().map(t => t.key), ['note:Projects/Note 1.md', 'note:Projects/Note 2.md', 'note:Projects/Note 3.md']);
    assert.equal(m.activeKey(), 'note:Projects/Note 3.md');
    const again = m.open({ kind: 'note', title: 'Note 1', ref: { vaultPath: 'Projects/Note 1.md' } });
    assert.equal(again.key, 'note:Projects/Note 1.md');
    assert.equal(m.list().length, 3);
    assert.equal(m.activeKey(), 'note:Projects/Note 1.md');
  });

  check('a tab may carry a known finer icon, kept across a restart', () => {
    assert.equal(T.makeTab({ kind: 'make', ref: { makeId: A }, icon: 'app' }).icon, 'app');
    assert.equal(T.makeTab({ kind: 'make', ref: { makeId: A }, icon: '<svg>' }).icon, undefined);
    const m = T.createLibraryTabs();
    m.open({ kind: 'make', title: 'One', ref: { makeId: A } });
    m.setIcon(`make:${A}`, 'diagram');
    m.setIcon(`make:${A}`, 'nope');
    assert.equal(m.active().icon, 'diagram');
    const back = T.createLibraryTabs();
    back.restore(JSON.parse(JSON.stringify(m.serialize())));
    assert.equal(back.active().icon, 'diagram');
  });

  check('one item, one tab; a new tab opens after the open one', () => {
    const m = T.createLibraryTabs();
    m.open({ kind: 'make', title: 'One', ref: { makeId: A } });
    m.open({ kind: 'make', title: 'Two', ref: { makeId: B } });
    m.activate(`make:${A}`);
    m.open({ kind: 'design', title: 'Three', ref: { designId: C } });
    assert.deepEqual(m.list().map(t => t.title), ['One', 'Three', 'Two']);
    m.open({ kind: 'make', title: 'One again', ref: { makeId: A } });
    assert.equal(m.list().length, 3);
    assert.equal(m.active().title, 'One again', 'reopening an item retitles and opens its tab');
  });

  check('background open keeps the open tab; deactivate keeps the tabs', () => {
    const m = T.createLibraryTabs();
    m.open({ kind: 'make', ref: { makeId: A } });
    m.open({ kind: 'make', ref: { makeId: B } }, { activate: false });
    assert.equal(m.activeKey(), `make:${A}`);
    m.deactivate();
    assert.equal(m.activeKey(), null);
    assert.equal(m.list().length, 2);
  });

  check('closing the open tab opens its right neighbour, else its left', () => {
    const m = T.createLibraryTabs();
    for (const id of [A, B, C]) m.open({ kind: 'make', ref: { makeId: id } });
    m.activate(`make:${B}`);
    assert.equal(m.close(`make:${B}`).key, `make:${C}`);
    assert.equal(m.close(`make:${C}`).key, `make:${A}`);
    assert.equal(m.close(`make:${A}`), null);
    assert.equal(m.list().length, 0);
  });

  check('reorder follows the strip; unknown keys are ignored', () => {
    const m = T.createLibraryTabs();
    for (const id of [A, B, C]) m.open({ kind: 'make', ref: { makeId: id } });
    m.reorder([`make:${C}`, 'make:zzz', `make:${A}`]);
    assert.deepEqual(m.list().map(t => t.ref.makeId), [C, A, B]);
  });

  check('prune drops gone items and clears a gone open tab', () => {
    const m = T.createLibraryTabs();
    m.open({ kind: 'make', ref: { makeId: A } });
    m.open({ kind: 'note', ref: { vaultPath: 'Gone.md' } });
    assert.equal(m.prune(tab => tab.kind !== 'note'), 1);
    assert.equal(m.activeKey(), null);
    assert.deepEqual(m.list().map(t => t.kind), ['make']);
  });

  check('the limit makes room by dropping the oldest tab that is not open', () => {
    const m = T.createLibraryTabs();
    for (let i = 0; i < T.MAX_TABS + 2; i++) m.open({ kind: 'drive', title: `F${i}`, ref: { driveId: `f${i}` } });
    assert.equal(m.list().length, T.MAX_TABS);
    assert.equal(m.active().title, `F${T.MAX_TABS + 1}`);
  });

  check('routeOptions gives each kind its address', () => {
    const route = item => T.routeOptions(T.makeTab(item));
    assert.deepEqual(route({ kind: 'note', ref: { vaultPath: 'A.md' } }), { section: 'vault', vaultPath: 'A.md' });
    assert.deepEqual(route({ kind: 'make', ref: { makeId: A } }), { section: 'makes', makeId: A });
    assert.deepEqual(route({ kind: 'design', ref: { designId: A } }), { section: 'designs', designId: A });
    assert.deepEqual(route({ kind: 'drive', ref: { driveId: 'x' } }), { section: 'sources', driveId: 'x' });
    assert.deepEqual(route({ kind: 'file', ref: { chatId: A, fileName: 'a.pdf' } }), { section: 'sources', chatId: A, fileName: 'a.pdf' });
    assert.deepEqual(route({ kind: 'doc', ref: { docId: A } }), { section: 'documents', docId: A });
  });

  check('remembered per account across a restart; another account starts empty', () => {
    const storage = memoryStorage();
    const first = T.persistedLibraryTabs('alex', storage, { delay: 0 });
    first.open({ kind: 'make', title: 'One', ref: { makeId: A } });
    first.open({ kind: 'note', title: 'Two', ref: { vaultPath: 'Two.md' } });
    first.reorder([`note:Two.md`, `make:${A}`]);
    first.activate(`make:${A}`);
    const again = T.persistedLibraryTabs('alex', storage, { delay: 0 });
    assert.deepEqual(again.list().map(t => t.title), ['Two', 'One']);
    assert.equal(again.activeKey(), `make:${A}`);
    assert.equal(T.persistedLibraryTabs('sam', storage, { delay: 0 }).list().length, 0);
    assert.ok(storage.data.has('kairos:library-tabs:alex'));
    assert.ok(![...storage.data.keys()].some(k => k.startsWith('kairos:tabs:')), 'never the window tabs\' keys');
  });

  check('a malformed or other-version save starts empty', () => {
    const storage = memoryStorage();
    storage.setItem('kairos:library-tabs:alex', '{nope');
    assert.equal(T.persistedLibraryTabs('alex', storage).list().length, 0);
    storage.setItem('kairos:library-tabs:alex', JSON.stringify({ v: 9, tabs: [{ kind: 'make', ref: { makeId: A } }] }));
    assert.equal(T.persistedLibraryTabs('alex', storage).list().length, 0);
    storage.setItem('kairos:library-tabs:alex', JSON.stringify({ v: 1, tabs: [{ kind: 'make', ref: { makeId: A } }, { kind: 'x' }, 5], active: 'make:zzz' }));
    const m = T.persistedLibraryTabs('alex', storage);
    assert.equal(m.list().length, 1);
    assert.equal(m.activeKey(), null);
  });

  let failed = 0;
  for (const [name, fn] of checks) {
    try { fn(); } catch (error) { failed += 1; console.log(`FAIL ${name}\n  ${error.message}`); }
  }
  if (failed) { console.log(`FAIL: ${failed} of ${checks.length} checks`); process.exitCode = 1; }
  else { console.log(`PASS: ${checks.length} checks`); for (const [name] of checks) console.log(` - ${name}`); }
})();
