// The words and rules of "Prepared for you" in Kip's Today (static/js/kipPrepared.js). Run: node scripts/test_kip_prepared.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const load = (file, names, setup = '') => new Function(setup + fs.readFileSync(path.join(__dirname, '..', 'static', 'js', file), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '')
  + `\nreturn { ${names} };`)();

const P = load('kipPrepared.js', 'openPrepared, preparedNote, preparedBody, dryRunLine');
const NOW = new Date(2026, 11, 23, 9, 0).getTime() / 1000;
const rows = [{ id: 'late', state: 'ready', due_at: NOW - 5 }, { id: 'none', state: 'ready' }, { id: 'soon', state: 'reminder', due_at: NOW + 60 }, { id: 'shut', state: 'closed' }];
assert.deepEqual(P.openPrepared(rows, NOW).map(r => r.id), ['soon', 'none'], 'soonest first; passed and closed ones are gone');
assert.deepEqual(P.openPrepared(undefined, NOW), []);
assert.match(P.preparedNote({ kind: 'slots', state: 'ready', due_at: NOW + 3600 }, NOW), /^Two open times · by 10/);
assert.equal(P.preparedNote({ kind: 'reply', state: 'ready' }, NOW), 'A reply, drafted');
assert.match(P.preparedNote({ kind: 'reply', state: 'reminder' }, NOW), /nothing could be prepared/);
assert.deepEqual(P.preparedBody({ kind: 'reply', summary: 'S', draft: 'D', lines: ['x'] }), { lines: [{ text: 'S', unsure: false }], draft: 'D' });
assert.deepEqual(P.preparedBody({ kind: 'slots', state: 'ready', slots: [{ label: 'Thu' }], lines: ['intro', 'Thu'] }).lines, [{ text: 'Thu', unsure: false }]);
assert.deepEqual(P.preparedBody({ kind: 'brief', state: 'ready', lines: [{ text: 'a', uncertain: true }] }).lines, [{ text: 'a', unsure: true }]);
assert.equal(P.dryRunLine(null), '');
assert.match(P.dryRunLine({ held: 'Quiet hours: it would wait until they end.' }), /would not have written: quiet hours/);
assert.match(P.dryRunLine({ held: 'STOP is on.' }, 'Juniper'), /^Juniper would not have written: sTOP is on\./i);
assert.equal(P.dryRunLine({ channel: 'app' }), '', '"Nothing was sent." is enough');
console.log('ok');
