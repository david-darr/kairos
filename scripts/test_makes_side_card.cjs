// The Makes side card's pure words (2.4.0 Chats item 5B): node scripts/test_makes_side_card.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };
(async () => {
  const M = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'makesSideCardModel.js')).href);
  check('header, steps', () => {
    assert.equal(M.headerLine('document', 'Q3 plan'), 'DOCUMENT · Q3 plan');
    assert.equal(M.headerLine('diagram', ''), 'DESIGN · Untitled');
    assert.equal(M.stepWords(3, 3), 'r3 of 3');
  });
  check('scoped change notes per kind', () => {
    const doc = M.scopeFor('document', { start: 3, end: 5 });
    assert.equal(doc.note, 'Only this paragraph changes'); assert.deepEqual(doc.scope, { kind: 'paragraph', start: 3, end: 5 });
    assert.equal(M.scopeFor('design', { layer: 'headline', board: 'home' }).note, 'Only this layer changes');
    const code = M.scopeFor('code', { version: 4 });
    assert.equal(code.chip, 'Run v4'); assert.deepEqual(code.scope, { kind: 'version', base: 4 });
    assert.equal(M.scopeFor('video', { first: 4, last: 5, span: '0:12–0:20' }).note, 'Shots 4–5 selected · 0:12–0:20');
    assert.equal(M.scopeFor('video', { first: 3, last: 3 }).chip, 'Shot 3');
    assert.equal(M.scopeFor('document', {}).scope, null);
  });
  check('the paragraph around a line', () => {
    const text = '# T\n\nOne\ntwo\n\nThree\n';
    assert.deepEqual(M.paragraphAt(text, 3), { start: 3, end: 4 }); assert.deepEqual(M.paragraphAt(text, 4), { start: 3, end: 4 });
    assert.equal(M.paragraphAt(text, 2), null); assert.deepEqual(M.paragraphAt(text, 6), { start: 6, end: 6 });
  });
  console.log(`PASS ${passed.length} checks`);
})().catch(e => { console.error(e); process.exit(1); });
