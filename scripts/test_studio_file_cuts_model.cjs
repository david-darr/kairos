// The words and rules for "which cut a file shows" (static/js/studioFileCutsModel.js), against the approved board's own states.
// Run: node scripts/test_studio_file_cuts_model.cjs
const assert = require('node:assert/strict'), path = require('node:path'), { pathToFileURL } = require('node:url');
(async () => {
  const C = await import(pathToFileURL(path.join(__dirname, '../static/js/studioFileCutsModel.js')));
  const changed = extra => ({ shots: [], added: [], narration: [], removed: 0, order: false, parts: [], ...extra });
  const older = (cut, what = { shots: [4], parts: ['music'] }) => ({ cut, state: 'older', changed: what && changed(what) });
  const current = cut => ({ cut, state: 'current', changed: null }), unknown = { cut: null, state: 'unknown', changed: null };
  const M16 = '16-9-v1.mp4', M9 = '9-16-v1.mp4', W16 = '16-9-w1.mp4', cuts = (now, files) => ({ now, files });
  const ok = { label: 'Master checked', tone: 'ok' }, blocked = { label: 'Posting blocked', tone: 'problem' };

  // Board 1: everything matches. No line.
  const match = cuts(4, { [M16]: current(4), [M9]: current(4), [W16]: current(4) });
  assert.equal(C.renderLine(match, [M16, M9], []), null);
  assert.deepEqual(C.fileRow(match.files[M16], ok, 4), { button: 'Cut 4', spoken: ', cut 4', quiet: false, chips: [ok] });
  assert.equal(C.renderLine(null, [M16], []), null, 'nothing is said before the answer is there');
  assert.equal(C.fileRow(null, ok, 4), null);

  // Shots an AI camera filmed: beside the file, as it carries no mark itself.
  assert.deepEqual([[2], [2, 3], [1, 2, 4, 5], undefined].map(filmed => C.filmedLine({ ...current(4), filmed })), ['Shot 02 was filmed by AI. The file itself carries no mark.',
    'Shots 02, 03 were filmed by AI. The file itself carries no mark.', 'Shots 01, 02 and 2 more were filmed by AI. The file itself carries no mark.', '']);
  assert.equal(C.filmedLine(null), '');

  // Board 2: the video changed since.
  const since = cuts(4, { [M16]: older(3), [M9]: older(3), [W16]: older(3) });
  assert.deepEqual(C.renderLine(since, [M16, M9], []), { title: 'These files show cut 3', sub: 'Changed since: shot 04, music', action: 'Render cut 4', aspects: ['16:9', '9:16'] });
  assert.deepEqual(C.fileRow(since.files[M16], ok, 4), { button: 'Cut 3', spoken: ', cut 3, older', quiet: true, chips: [{ label: 'Older', tone: 'note' }] });

  // Board 3: only 9:16 is older.
  assert.deepEqual(C.renderLine(cuts(4, { [M16]: current(4), [M9]: older(3) }), [M16, M9], []),
    { title: '9:16 shows cut 3', sub: 'Changed since: shot 04, music', action: 'Render 9:16, cut 4', aspects: ['9:16'] });

  // The sheet of less common states.
  assert.equal(C.renderLine(cuts(6, { [M16]: older(2, { shots: [2, 4, 5, 6, 7, 8] }), [M9]: older(2, { shots: [2, 4, 5, 6, 7, 8] }) }), [M16, M9], []).sub, 'Changed since: shots 02, 04 and 4 more');
  assert.deepEqual(C.renderLine(cuts(4, { [M16]: older(3, { narration: [2] }) }), [M16], []),
    { title: '16:9 shows cut 3', sub: 'Changed since: narration in shot 02', action: 'Render cut 4', aspects: ['16:9'] });
  assert.deepEqual(C.fileRow(older(3), blocked, 4).chips.map(c => c.label), ['Older', 'Posting blocked'], 'a problem is never hidden by "Older"');
  const jobs = [{ aspect: '16:9', status: 'rendering 62/100', mode: 'master', version: 4 }, { aspect: '9:16', status: 'queued', mode: 'master', version: 4 }];
  assert.equal(C.renderLine(since, [M16, M9], jobs), null, 'both are being rendered again');
  assert.equal(C.renderLine(since, [M16, M9], jobs.slice(0, 1)).action, 'Render 9:16, cut 4', 'one is, the other still needs it');
  assert.notEqual(C.renderLine(since, [M16, M9], jobs.map(j => ({ ...j, version: 3 }))), null, 'a render of an earlier cut does not help');
  assert.notEqual(C.renderLine(since, [M16, M9], jobs.map(j => ({ ...j, mode: 'workprint' }))), null, 'nor does a workprint');
  assert.notEqual(C.renderLine(since, [M16, M9], jobs.map(j => ({ ...j, status: 'failed: cancelled' }))), null, 'nor one that stopped');
  for (const over of ['paused', 'interrupted', 'failed', 'ready']) {     // a stopped long render stays in the list with these
    const stopped = jobs.map(j => ({ ...j, kind: 'long', status: over }));
    assert.equal(C.liveJob(stopped[0]), false, over);
    assert.notEqual(C.renderLine(since, [M16, M9], stopped), null, over + ': the line comes back');
    assert.equal(C.deliveryLine(since, M16, stopped).action, 'Render cut 4', over + ': and so does the button');
  }
  assert.equal(C.renderLine(cuts(4, { [M16]: current(4), [M9]: current(4), [W16]: older(2) }), [M16, M9], []), null, 'only the workprint is older: its row says so');
  assert.deepEqual(C.fileRow({ cut: 3, state: 'same', changed: null }, ok, 5).chips, [{ label: 'Same as cut 5', tone: 'ok' }]);
  assert.deepEqual(C.fileRow({ cut: 3, state: 'same', changed: null }, blocked, 5).chips, [blocked]);
  assert.deepEqual(C.renderLine(cuts(4, { [M16]: unknown }), [M16], []), { title: '16:9 may be older', sub: 'Its cut was not kept.', action: 'Render cut 4', aspects: ['16:9'] });
  assert.deepEqual(C.fileRow(unknown, ok, 4), { button: 'Download', spoken: '', quiet: true, chips: [{ label: 'Cut unknown', tone: 'note' }] });

  // Not drawn, but possible: two older cuts, an older one beside an unknown one, a cut no longer in History.
  assert.equal(C.renderLine(cuts(5, { [M16]: older(4, { parts: ['music'] }), [M9]: older(3) }), [M16, M9], []).title, 'These files show cuts 3 and 4');
  assert.equal(C.renderLine(cuts(5, { [M16]: older(4, { parts: ['music'] }), [M9]: older(3) }), [M16, M9], []).sub, 'Changed since: shot 04, music', "the oldest cut's list");
  const mixed = C.renderLine(cuts(5, { [M16]: unknown, [M9]: older(3) }), [M16, M9], []);
  assert.deepEqual([mixed.title, mixed.action, mixed.aspects], ['9:16 shows cut 3', 'Render cut 5', ['16:9', '9:16']]);
  assert.equal(C.renderLine(cuts(40, { [M16]: older(3, null) }), [M16], []).sub, '');
  assert.equal(C.changedWords(changed({ added: [7], removed: 2, order: true, narration: [1, 2, 3], parts: ['look', 'overlays'] })),
    'new shot 07, 2 shots removed, order of the shots, narration in shots 01, 02 and 1 more and 2 more');

  // Boards 5 to 7 and the sheet for Delivery.
  assert.equal(C.deliveryLine(match, M16, []), null);
  assert.deepEqual(C.deliveryLine(since, M16, []), { title: 'This file shows cut 3', sub: 'Changed since: shot 04, music', action: 'Render cut 4', render: { aspect: '16:9', mode: 'master' } });
  assert.deepEqual(C.deliveryLine(since, M16, jobs), { title: 'This file shows cut 3', sub: 'Cut 4 is rendering · 62%' });
  assert.deepEqual(C.deliveryLine(since, M9, jobs), { title: 'This file shows cut 3', sub: 'Cut 4 is rendering' });
  const ready = cuts(4, { ...since.files, '16-9-v2.mp4': current(4) });
  assert.deepEqual(C.deliveryLine(ready, M16, []), { title: 'This file shows cut 3', sub: 'Changed since: shot 04, music', action: 'Open cut 4', open: '16-9-v2.mp4' });
  assert.equal(C.deliveryLine(cuts(5, { [M16]: older(3), '16-9-v2.mp4': older(4) }), M16, []).action, 'Render cut 5', 'a newer file that is older too is no answer');
  assert.deepEqual(C.deliveryLine(cuts(4, { [M16]: unknown }), M16, []), { title: 'This file may be older', sub: 'Its cut was not kept.', action: 'Render cut 4', render: { aspect: '16:9', mode: 'master' } });
  assert.equal(C.deliveryLine(since, W16, []).render.mode, 'workprint');
  const four = cuts(4, { [M9]: older(3), [M16]: older(3), '16-9-v2.mp4': current(4), [W16]: current(4) });
  assert.deepEqual(C.fileList(four, Object.keys(four.files), '16-9-v2.mp4').map(r => [r.name, r.note, r.on]),
    [['Cut 4 · Master · 16:9', '', true], ['Cut 4 · Workprint · 16:9', '', false], ['Cut 3 · Master · 16:9', 'Older', false], ['Cut 3 · Master · 9:16', 'Older', false]]);
  assert.deepEqual(C.fileList(cuts(1, { [M16]: current(1), '16-9-v2.mp4': current(1) }), [M16, '16-9-v2.mp4'], '').map(r => r.name),
    ['Cut 1 · Master · 16:9 · 16-9-v2.mp4', 'Cut 1 · Master · 16:9 · 16-9-v1.mp4'], 'two renders of one cut stay apart');
  assert.equal(C.fileWords(cuts(1, { '16-9-v1.mov': current(1) }), '16-9-v1.mov'), 'Cut 1 · Master · 16:9 · MOV');

  // Board 4: History.
  assert.equal(C.filesOfCut(four, 3), 'Master 16:9, 9:16');
  assert.equal(C.filesOfCut(four, 4), 'Master 16:9 · Workprint 16:9');
  assert.equal(C.filesOfCut(four, 1), '');

  assert.equal(C.checksWords({ checks: [...Array(6).fill({ ok: true }), { ok: true, note: true }] }), '6 passed');
  assert.equal(C.checksWords({ checks: [{ ok: true }, { ok: false }] }), '1 problem');
  assert.equal(C.checksWords(null), 'Not checked');
  assert.equal(C.checkWords(older(3), 'The file runs 28.00 s, the same as the timeline (28.00 s).'), 'The file runs 28.00 s, the same as cut 3 (28.00 s).');
  assert.equal(C.checkWords(current(4), 'the same as the timeline'), 'the same as the timeline');
  console.log('studio file cuts model: ok');
})().catch(error => { console.error(error); process.exit(1); });
