// The Makes side card's pure words (2.4.0 Chats item 5B): node scripts/test_makes_side_card.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };
(async () => {
  const M = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'makesSideCardModel.js')).href);
  check('header, steps', () => {
    assert.equal(M.kindLine('document'), 'DOCUMENT'); assert.equal(M.kindLine('app'), 'CODE'); assert.equal(M.kindLine('diagram'), 'DESIGN');
    assert.equal(M.stepWords(3, 3), 'r3 of 3'); assert.equal(M.stepWords(4, 4, 'code'), 'v4 of 4'); assert.equal(M.stepWords(5, 5, 'design'), 'Draft 5 of 5');
  });
  check('the foot line says only what is known', () => {
    assert.equal(M.footWords('document', '# Plan\n\nShip it on 9.30, don’t wait.'), '7 words · Saved'); assert.equal(M.footWords('document', 'One'), '1 word · Saved');
    assert.equal(M.footWords('code', 'a\nb\n'), '2 lines · Saved'); assert.equal(M.footWords('design', '<svg/>'), 'Saved');
    assert.equal(M.exportWords('document', 3), 'Export'); assert.equal(M.exportWords('code', 4), 'Download v4');
  });
  check('an edit the make moved past is never called saved as the latest', () => {
    assert.equal(M.savedWords({ version: 3 }), 'Saved as version 3.');
    const kept = M.savedWords({ version: 3, conflict: true, latest: 2 });
    assert.doesNotMatch(kept, /Saved/); assert.match(kept, /kept as version 3/); assert.match(kept, /version 2 is still the latest/);
    assert.deepEqual(M.versionTags({ n: 3, branch: true }, 2, 3), ['Kept edit, not in use', 'Showing']);
    assert.deepEqual(M.versionTags({ n: 2 }, 2, 3), ['Latest']);
    assert.equal(M.restorePath('m1', { n: 3, branch: true }), '/api/makes/m1/branches/3/adopt');
    assert.equal(M.restorePath('m1', { n: 1 }), '/api/makes/m1/versions/1/restore');
  });
  check('scoped change notes per kind', () => {
    const doc = M.scopeFor('document', { start: 3, end: 5 });
    assert.equal(doc.note, 'Only this paragraph changes'); assert.deepEqual(doc.scope, { kind: 'paragraph', start: 3, end: 5 });
    assert.deepEqual([doc.pin, doc.ask], [true, 'Make this shorter…'], 'the pin and its line name the part, as drawn');
    assert.equal(M.scopeFor('document', { start: 3, end: 5, word: 'list' }).note, 'Only this list changes');
    assert.deepEqual(['H2', 'OL', 'TABLE', 'PRE', 'BLOCKQUOTE', 'P', undefined].map(M.partWord), ['heading', 'list', 'table', 'code', 'quote', 'paragraph', 'paragraph']);
    const layer = M.scopeFor('design', { layer: 'headline', board: 'home' });
    assert.deepEqual([layer.note, layer.ask, layer.scope], ['Only the headline layer changes', 'Change the headline…', { kind: 'layer', layer: 'headline', board: 'home' }]);
    assert.equal(M.scopeFor('design', { layer: 'main-title' }).note, 'Only the main title layer changes');
    assert.equal(M.scopeFor('design', { layer: 'h31' }).note, 'Only this layer changes', 'an id Kairos gave says nothing to a person');
    assert.equal(M.scopeFor('design', {}).scope, null);
    const code = M.scopeFor('code', { version: 4 });
    assert.equal(code.note, 'Asks for v5; v4 stays'); assert.equal(M.scopeFor('code', { version: 2, latest: 4 }).note, 'Asks for v5; v2 stays'); assert.deepEqual(code.scope, { kind: 'version', base: 4 });
    assert.equal(M.scopeFor('video', { first: 4, last: 5, span: '0:12–0:20' }).note, 'Shots 4–5 selected · 0:12–0:20');
    assert.equal(M.scopeFor('video', { first: 3, last: 3 }).note, 'Shot 3 selected');
    assert.equal(M.scopeFor('document', { start: 1, end: 1, word: 'heading' }).note, 'Only this heading changes');
    assert.equal(M.scopeFor('document', {}).scope, null);
  });
  check('a change goes by itself only when the prompt has no chip but its own', () => {
    const own = { kind: 'make_change', make_id: 'm1', version: 2 }, file = { kind: 'file', id: 'f1' };
    const layer = { kind: 'design_comment', design_id: 'd1', board: 'home', element_ids: ['title'], comment: '', label: 'title' };
    assert.equal(M.onlyOwnChip([], own), true); assert.equal(M.onlyOwnChip([{ kind: 'make_change', make_id: 'm1', version: 1 }], own), true);
    for (const other of [file, layer, { kind: 'make_change', make_id: 'm2' }]) assert.equal(M.onlyOwnChip([other], own), false, 'a make: ' + other.kind);
    assert.equal(M.onlyOwnChip([], layer), true); assert.equal(M.onlyOwnChip([{ ...layer, point: null, comment_id: null }], layer), true, 'picking the layer put its chip there');
    for (const other of [file, own, { ...layer, element_ids: ['logo'] }, { ...layer, comment: 'Too big' }, { ...layer, board: 'about' }, { ...layer, design_id: 'd2' }]) {
      assert.equal(M.onlyOwnChip([layer, other], layer), false, 'a layer: ' + JSON.stringify(other));
    }
  });
  check('the paragraph around a line', () => {
    const text = '# T\n\nOne\ntwo\n\nThree\n';
    assert.deepEqual(M.paragraphAt(text, 3), { start: 3, end: 4 }); assert.deepEqual(M.paragraphAt(text, 4), { start: 3, end: 4 });
    assert.equal(M.paragraphAt(text, 2), null); assert.deepEqual(M.paragraphAt(text, 6), { start: 6, end: 6 });
  });
  console.log(`PASS ${passed.length} checks`);
})().catch(e => { console.error(e); process.exit(1); });
