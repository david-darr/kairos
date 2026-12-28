// Editable recap client (2.4.0 audit row 21). Plain node; the form's DOM is exercised in the UI smoke run.
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const src = 'const api=null,el=()=>null,toast=()=>{};\n' + fs.readFileSync('static/js/callRecapEditor.js', 'utf8').replace(/^import .*;\r?\n/gm, '');
  const { recapDraft, recapPatch, summaryText } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
  const message = { call_summary_id: 'c1', content: '**Call summary.** We picked Friday for the review.', call_details: { recap: {
    decided: ['Friday'], open: ['Who books the room'], saved: [{ title: 'Agenda', path: 'notes/agenda.md' }], links: [{ title: 'Calendar', url: 'https://example.com/c' }] } } };
  const before = recapDraft(message);
  assert.equal(before.summary, 'We picked Friday for the review.'); assert.equal(summaryText('plain'), 'plain');
  assert.equal(before.saved, 'Agenda | notes/agenda.md'); assert.equal(before.links, 'Calendar | https://example.com/c');
  assert.equal(recapPatch(before, { ...before }), null, 'no change, no request');
  assert.deepEqual(recapPatch(before, { ...before, summary: '  We picked   Monday. ' }), { summary: 'We picked Monday.' }, 'spaces are folded');
  assert.deepEqual(recapPatch(before, { ...before, open: 'Who books the room\nWho tells Maya' }), { open: ['Who books the room', 'Who tells Maya'] });
  assert.deepEqual(recapPatch(before, { ...before, decided: '' }), { decided: [] }, 'clearing a list sends an empty list');
  assert.deepEqual(recapPatch(before, { ...before, links: 'https://a.example\nSite | https://b.example' }), { links: [{ title: '', url: 'https://a.example' }, { title: 'Site', url: 'https://b.example' }] });
  assert.deepEqual(recapPatch(before, { ...before, saved: 'Agenda | notes/agenda.md\nPlain note' }), { saved: [{ title: 'Agenda', path: 'notes/agenda.md' }, { title: 'Plain note' }] });
  assert.throws(() => recapPatch(before, { ...before, links: 'javascript:alert(1)' }), /not a link/);
  assert.throws(() => recapPatch(before, { ...before, links: 'Site | ftp://x' }), /not a link/);
  assert.throws(() => recapPatch(before, { ...before, summary: '   ' }), /Write the summary/);
  assert.equal(recapPatch(before, { ...before, decided: Array.from({ length: 20 }, (_, i) => `item ${i}`).join('\n') }).decided.length, 12, 'the server takes at most 12');
  assert.match(fs.readFileSync('static/js/chatCall.js', 'utf8'), /mountRecapEditor\(/);
  console.log('call recap editor: ok');
})().catch(e => { console.error(e); process.exit(1); });
