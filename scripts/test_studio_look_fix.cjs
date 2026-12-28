// The words and rules of Look and fix's question (static/js/studioLookFix.js). Run: node scripts/test_studio_look_fix.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'studioLookFix.js'), 'utf8').replace(/^import .*$/gm, '');
const M = new Function(source.replace(/^export /gm, '') + '\nreturn { looker, nextStep, lastLook };')();
const c = (kind, frame_review) => ({ id: 'x', name: 'N', kind, tasks: { frame_review } });

assert.deepEqual([M.looker(c('claude_cli', { status: 'supported', source: 'rule' })).ok, M.looker(c('claude_cli', { status: 'supported', source: 'rule' })).test], [true, false]);
const codex = M.looker(c('codex_cli', { status: 'unverified', source: 'rule', testable: true, reason: 'per-run bridge' }));
assert.ok(!codex.ok && codex.test && /Not tested/.test(codex.words) && !/bridge/.test(codex.words), 'untested: offers Test, in plain words');
const failed = M.looker(c('antigravity_cli', { status: 'unavailable', source: 'probe', testable: true, reason: 'It answered, but did not read the test pictures correctly.' }));
assert.ok(!failed.ok && failed.test && /did not read/.test(failed.words), 'a failed test says so and can be run again');
assert.equal(M.looker(c('antigravity_cli', { status: 'supported', source: 'probe', testable: true, reason: 'It read three.' })).test, false);
assert.match(M.looker(c('local', { status: 'unavailable', source: 'rule' })).words, /Settings, Models/);
assert.equal(M.looker({ id: 'x', name: 'Old', tasks: { frame_review: { supported: false } } }).ok, false, 'an older answer without a status');
assert.deepEqual(['refresh_estimate', 'reconnect_or_switch', 'none'].map(action => M.nextStep({ detail: { action } })), ['refresh', 'models', '']);
assert.equal(M.nextStep(new Error('x')), '');
assert.equal(M.lastLook([]), '');
assert.match(M.lastLook([{ current: true }, { current: false }]), /still stands/);
assert.match(M.lastLook([{ current: false }]), /no longer counts/);
console.log('ok');
