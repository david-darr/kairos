// "Kairos working on files" rules, without Electron: node scripts/test_chat_working_files.cjs
// (static/js/chatWorkingFilesModel.js; the screens are checked by scripts/working-files-checks.cjs)
//   - five marks for eight file states, and what a screen reader hears
//   - the status book: newer packets only, closed rows leave, a new turn starts clean, "now editing"
//   - areas keep their place and colour as counts change; the bar's shares; "4 more"
//   - the card's title, the three filters, the checks line
//   - Following: on while a turn runs, pauses by itself (chip) or by hand (no chip), a new turn follows again
//   - the written lines; the note key N / Alt+N / Cmd+Option+N; the never-guess choices; the one message sent
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

(async () => {
  const M = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'chatWorkingFilesModel.js')).href);

  check('five marks for the eight file states', () => {
    const marks = ['writing', 'saved', 'unchanged', 'interrupted', 'checking', 'passed', 'failed', 'not_saved'].map(s => M.markFor(s).mark);
    assert.deepEqual(marks, ['pen', 'dot', 'dot', 'dot', 'ring', 'tick', 'fail', 'fail']);
    assert.equal(M.markFor('weird'), null);
    assert.equal(M.markLabel('Hero.jsx', 'failed'), 'Hero.jsx, failed');
    assert.equal(M.markLabel('Hero.jsx', 'not_saved'), 'Hero.jsx, not saved');
    assert.equal(M.markLabel('Hero.jsx', null), 'Hero.jsx');
  });

  check('the status book takes newer packets only and starts clean on a new turn', () => {
    const book = M.statusBook();
    assert.equal(book.apply({ turnId: 't1', seq: 2, files: [{ key: 'a', path: 'src/A.jsx', status: 'writing' }] }), true);
    assert.equal(book.running, true);
    assert.equal(book.apply({ turnId: 't1', seq: 1, files: [{ key: 'a', path: 'src/A.jsx', status: 'saved' }] }), false, 'an older packet is dropped');
    assert.equal(book.of('', 'src/A.jsx').status, 'writing');
    assert.equal(book.nowEditing().path, 'src/A.jsx');
    book.apply({ turnId: 't1', seq: 3, files: [{ key: 'a', path: 'src/A.jsx', status: 'saved' }, { key: 'b', name: 'B.css', status: 'writing' }] });
    assert.equal(book.of('', 'styles/B.css').status, 'writing', 'a bare name matches while the write is unconfirmed');
    book.apply({ turnId: 't1', seq: 4, closed: ['b'] });
    assert.equal(book.rows().length, 1);
    assert.equal(book.nowEditing().path, 'src/A.jsx', 'while running, the newest saved file');
    book.ended();
    assert.equal(book.nowEditing(), null);
    book.apply({ turnId: 't2', seq: 1, files: [] });
    assert.deepEqual([book.turnId, book.rows().length, book.running], ['t2', 0, true]);
    book.reset({ seq: 9, turnId: 't3', files: [{ key: 'x', path: 'x.js', status: 'passed' }] });
    assert.deepEqual([book.seq, book.turnId, book.running, book.rows().length], [9, 't3', false, 1]);
  });

  check('areas keep their place and colour; the bar and the fold', () => {
    const first = M.stableAreas([], [{ area: 'src', files: 2 }, { area: 'styles', files: 1 }]);
    assert.deepEqual(first.map(a => [a.area, a.tone]), [['src', 'gold'], ['styles', 'sage']]);
    const next = M.stableAreas(first, [{ area: 'tests', files: 5 }, { area: 'styles', files: 1 }, { area: 'src', files: 3 }]);
    assert.deepEqual(next.map(a => [a.area, a.files, a.tone]), [['src', 3, 'gold'], ['styles', 1, 'sage'], ['tests', 5, 'blue']]);
    const many = M.stableAreas([], ['a', 'b', 'c', 'd', 'e', 'other'].map(area => ({ area, files: 1 })));
    assert.equal(many[5].tone, 'faint');
    assert.deepEqual(M.barShares([{ files: 3 }, { files: 1 }]), [0.75, 0.25]);
    assert.deepEqual(M.barShares([]), []);
    assert.deepEqual([M.areaLabel('.'), M.areaLabel('other'), M.areaLabel('src')], ['Top level', 'Other', 'Src']);
    assert.deepEqual(M.foldFiles([1, 2, 3, 4, 5, 6, 7], 3), { shown: [1, 2, 3], more: 4 });
    assert.deepEqual(M.foldFiles([1, 2, 3, 4], 3), { shown: [1, 2, 3, 4], more: 0 }, '"1 more" never shows: the row itself fits');
    assert.equal(M.foldFiles([1, 2, 3, 4, 5, 6], 3, true).more, 0);
  });

  check('the card title, words and times', () => {
    const steps = [{ id: 's1', kind: 'edit', target: 'src/Ring.jsx', ok: true, running: true }];
    assert.match(M.cardTitle(steps, { running: true }), /Ring\.jsx/);
    assert.equal(M.cardTitle([{ kind: 'edit', target: 'src/Ring.jsx', ok: true }], { files: 1 }), 'Edited Ring.jsx');
    assert.equal(M.cardTitle([], { files: 12 }), 'Changed 12 files');
    assert.equal(M.lineCounts(57, 6), '+57 −6');
    assert.deepEqual([M.elapsedLabel(12), M.elapsedLabel(108), M.elapsedLabel(-1)], ['12s', '1m 48s', '0s']);
    assert.deepEqual([M.plural(1, 'file'), M.plural(2, 'file')], ['1 file', '2 files']);
  });

  check('Review and Failed', () => {
    const files = [{ path: 'a' }, { path: 'b', via_shell: true }, { path: 'c' }, { path: 'd' }];
    const status = { a: 'failed', b: 'saved', c: 'passed', d: 'not_saved' };
    const of = file => status[file.path];
    assert.deepEqual(M.filterCounts(files, of), { all: 4, review: 3, failed: 2 });
    assert.deepEqual(M.filtered(files, 'review', of).map(f => f.path), ['a', 'b', 'd']);
    assert.deepEqual(M.filtered(files, 'failed', of).map(f => f.path), ['a', 'd']);
    assert.equal(M.filtered(files, 'all', of).length, 4);
  });

  check('the checks line counts each check command once, by its last state', () => {
    const rows = [{ check: 's4', status: 'failed' }, { check: 's4', status: 'failed' }, { check: 's5', status: 'passed' }, { check: 's6', status: 'checking' }, { status: 'saved' }];
    const tally = M.checkTally(rows, [{ id: 's6', target: 'npm test' }]);
    assert.deepEqual([tally.failed, tally.passed, tally.running.target, tally.ran], [1, 1, 'npm test', true]);
    assert.equal(M.checkLine({ failed: 1, passed: 41 }), '1 failed check · 41 passed');
    assert.equal(M.checkLine({ passed: 3 }), '3 checks passed');
    assert.equal(M.checkLine({}), '');
    assert.equal(M.checkTally([{ status: 'saved' }]).ran, false);
  });

  check('Following: on while a turn runs; paused by itself shows the chip, by hand does not', () => {
    const follow = M.followState();
    assert.deepEqual([follow.following, follow.on], [false, false], 'off while nothing runs');
    assert.equal(follow.pause(), false);
    follow.turnStarted('t1');
    assert.equal(follow.following, true);
    assert.equal(follow.pause({ auto: true }), true);
    assert.deepEqual([follow.following, follow.paused, follow.chip], [false, true, true]);
    follow.resume();
    assert.deepEqual([follow.following, follow.chip], [true, false]);
    follow.toggle();
    assert.deepEqual([follow.paused, follow.chip], [true, false], 'the switch pauses without the chip');
    follow.turnStarted('t1');
    assert.equal(follow.paused, true, 'the same turn keeps the person\'s pause');
    follow.turnStarted('t2');
    assert.equal(follow.following, true, 'a new turn follows again');
    follow.turnEnded();
    assert.deepEqual([follow.on, follow.following, follow.paused], [false, false, false]);
  });

  check('the written lines', () => {
    assert.equal(M.changedLines('a\nb', 'a\nb'), null);
    assert.equal(M.changedLines(null, 'a'), null);
    assert.deepEqual(M.changedLines('a\nb\nc', 'a\nX\nY\nc'), { from: 2, to: 3 });
    assert.deepEqual(M.changedLines('a\nb\nc', 'a\nc'), { from: 2, to: 2 });
    assert.deepEqual(M.changedLines('a', 'a\nb'), { from: 2, to: 2 });
  });

  check('the note key: N read only, Alt+N editable, Cmd+Option+N on a Mac', () => {
    const key = (extra = {}) => ({ key: 'n', code: 'KeyN', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, ...extra });
    assert.equal(M.isNoteKey(key()), true);
    assert.equal(M.isNoteKey(key({ ctrlKey: true })), false, 'Ctrl+N is a new chat elsewhere');
    assert.equal(M.isNoteKey(key({ shiftKey: true })), false);
    assert.equal(M.isNoteKey(key({ repeat: true })), false);
    assert.equal(M.isNoteKey(key(), { editable: true }), false, 'plain N types in an editable file');
    assert.equal(M.isNoteKey(key({ altKey: true }), { editable: true }), true);
    assert.equal(M.isNoteKey(key({ altKey: true, metaKey: true, key: '˜' }), { editable: true, mac: true }), true, 'by the key\'s place');
    assert.equal(M.isNoteKey(key({ altKey: true, key: '˜' }), { editable: true, mac: true }), false);
    assert.equal(M.isNoteKey(key({ key: 'm', code: 'KeyM' })), false);
    assert.deepEqual([M.noteKeyHint(), M.noteKeyHint({ editable: true }), M.noteKeyHint({ editable: true, mac: true })],
      ['Select lines, then N', 'Select lines, then Alt+N', 'Select lines, then ⌘⌥N']);
  });

  check('never a guess: Move only when the lines were found once', () => {
    assert.equal(M.conflictChoices({ status: 'same' }), null);
    assert.equal(M.conflictChoices(null), null);
    assert.deepEqual(M.conflictChoices({ status: 'moved', start: 7, end: 8 }).move, { start: 7, end: 8 });
    const gone = M.conflictChoices({ status: 'changed', reason: 'ambiguous' });
    assert.deepEqual([gone.compare, gone.keep, gone.move, gone.reason], [true, true, null, 'ambiguous']);
    assert.deepEqual([M.revision('3f2a1c9d0e'), M.linesLabel(5, 6), M.linesLabel(18, 18), M.linesShort(5, 6)], ['3f2a1c9', 'lines 5–6', 'line 18', '5–6']);
  });

  check('the notes go as one message, in order, quoting their lines', () => {
    const note = (p, start, end, text, selected) => ({ text, anchor: { path: p, start, end, base: 'abcdef1234', selected } });
    const message = M.notesMessage([note('src/Hero.jsx', 5, 6, 'Wraps at 375 px', ['<h1>', '</h1>']), note('src/Ring.jsx', 18, 18, 'Too slow\nhalve it', [])]);
    assert.equal(message, '2 notes on the code:\n\n1. src/Hero.jsx, lines 5–6 (revision abcdef1)\n    <h1>\n    </h1>\n   Wraps at 375 px'
      + '\n\n2. src/Ring.jsx, line 18 (revision abcdef1)\n   Too slow\n   halve it');
    assert.match(M.notesMessage([note('a.js', 1, 1, 'x', [])]), /^A note on the code:/);
  });

  console.log(`chat working files: ${passed.length} passed`);
  for (const name of passed) console.log(`  ok  ${name}`);
})().catch(error => { console.error(error); process.exit(1); });
