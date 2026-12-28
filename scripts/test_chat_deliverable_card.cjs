// One card for each thing Kairos makes (2.4.0 Chats item 5A), without Electron: node scripts/test_chat_deliverable_card.cjs
// (static/js/chatDeliverableModel.js; the cards are checked by scripts/deliverables-checks.cjs)
//   - a make's type to its kind, and each kind's second button
//   - line 1: "KIND · R3", "KIND · FINAL · R6", "KIND · STARTING"
//   - a video's length; a document's first page
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

(async () => {
  const M = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'chatDeliverableModel.js')).href);

  check('four kinds, each with its own second button', () => {
    assert.deepEqual(['app', 'code', 'document', 'diagram', 'design', 'video', 'other'].map(M.deliverableKind),
      ['code', 'code', 'document', 'design', 'design', 'video', 'document']);
    assert.deepEqual(['document', 'design', 'video', 'code'].map(M.kindAction), ['Export', 'Compare', 'Studio', 'Run']);
  });

  check('line 1 names the kind and the revision', () => {
    assert.equal(M.revisionLine({ kind: 'document', latest: 3 }), 'DOCUMENT · R3'); assert.equal(M.revisionLine({ kind: 'code', latest: 4 }), 'CODE · V4'); assert.equal(M.revisionLine({ kind: 'design', latest: 5 }), 'DESIGN · DRAFT 5'); assert.equal(M.revisionLine({ kind: 'video', latest: 3 }), 'VIDEO · CUT 3');
    assert.equal(M.revisionLine({ kind: 'design', latest: 6, named: true }), 'DESIGN · FINAL · R6');
    assert.equal(M.revisionLine({ kind: 'code', latest: 0 }), 'CODE · STARTING');
    assert.equal(M.revisionLine({ kind: 'video', latest: 2, starting: true }), 'VIDEO · STARTING');
  });

  check('starting, draft and failed states of 5A', () => {
    assert.deepEqual(M.stateView({ state: 'starting', kind: 'code' }), { line: 'CODE · STARTING', mark: 'writing', status: 'Writing…', label: '', note: '', actions: ['Stop'] });
    const draft = M.stateView({ state: 'draft', kind: 'design', latest: 4 });
    assert.equal(draft.line, 'DESIGN · DRAFT 5'); assert.equal(draft.label, 'Draft'); assert.deepEqual(draft.actions, ['Open']);
    const failed = M.stateView({ state: 'failed', kind: 'design', latest: 5, draft: 6 });
    assert.equal(failed.note, "Draft 6 couldn't render. Showing draft 5."); assert.deepEqual(failed.actions, ['Retry', 'Open']); assert.equal(failed.mark, 'failed');
    assert.equal(M.failedNote(2), "Draft 2 couldn't render. Showing draft 1."); assert.equal(M.stateView({ state: 'saved' }), null);
  });

  check('a video\'s length from its beats', () => {
    assert.equal(M.videoLength({ bpm: 120, beats: [{ bars: 8 }, { bars: 7 }] }), '0:30');
    assert.equal(M.videoLength({ bpm: 60, beats: [{ bars: 20 }] }), '1:20');
    assert.equal(M.videoLength(null), '0:00');
  });

  check('a document\'s first page: its heading and its first lines', () => {
    const page = M.firstPage('# Launch plan\n\nOrbit goes live on **Thursday**.\n\n## 1. The week before\n- Freeze the page\n', 'Plan');
    assert.equal(page.title, 'Launch plan');
    assert.deepEqual(page.lines, [{ heading: false, text: 'Orbit goes live on Thursday.' }, { heading: true, text: '1. The week before' }, { heading: false, text: 'Freeze the page' }]);
    assert.equal(M.firstPage('Just text', 'Notes').title, 'Notes');
    assert.equal(M.firstPage('', 'Empty').lines.length, 0);
  });

  console.log(`PASS ${passed.length} checks`);
})().catch(error => { console.error(error); process.exit(1); });
