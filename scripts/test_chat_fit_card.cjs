// The words and rules of the "This message is too big" card (static/js/chatFitCard.js). Run: node scripts/test_chat_fit_card.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const load = (file, names, setup = '') => new Function(setup + fs.readFileSync(path.join(__dirname, '..', 'static', 'js', file), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '')
  + `\nreturn { ${names} };`)();

const F = load('chatFitCard.js', 'fitModel, sizeLine, worthAsking, askFit, partText, count, resetFit, ASK_FROM', 'let calls = 0, fail = null; const el = null, drawnIcon = null; const api = () => { calls++; return fail ? Promise.reject(new Error(fail)) : Promise.resolve({ fits: true }); }; const probe = { set fail(v) { fail = v; }, get calls() { return calls; } };\n'.replace('const probe', 'globalThis.fitProbe'));
assert.equal(F.worthAsking('short', []), false, 'a short message is never held up');
assert.equal(F.worthAsking('short', [{ id: 'a' }]), true); assert.equal(F.worthAsking('x'.repeat(F.ASK_FROM), []), true);
assert.equal(F.fitModel({ fits: true }), null); assert.equal(F.fitModel({ fits: null }), null); assert.equal(F.fitModel(null), null);
const base = { fits: false, capacity_tokens: 100000, needs_tokens: 30000, room_tokens: 4000, choices: [{ kind: 'split', parts: 2, texts: ['a', 'b'] }, { kind: 'pick_references', keep: ['s'], leave_out: ['b'], fits_then: true }] };
const room = F.fitModel(base);
assert.equal(room.whole.first, true, 'room can be made: sending it whole leads'); assert.deepEqual(room.parts, ['a', 'b']); assert.deepEqual([[...room.references.keep], room.references.all], [['s'], ['s', 'b']]);
assert.equal(room.line, 'It needs about 30,000 tokens; about 4,000 are left.', 'both numbers are written the same way');
assert.equal(F.sizeLine(11200, 4000), 'It needs about 11,000 tokens; about 4,000 are left.'); assert.equal(F.sizeLine(4040, 3960), 'It needs about 4,040 tokens; about 3,960 are left.', 'never the same number twice');
const never = F.fitModel({ ...base, needs_tokens: 200000 });
assert.equal(never.whole.first, false); assert.match(never.whole.note, /may be refused/);
assert.equal(F.fitModel({ ...base, choices: [{ kind: 'split', parts: null }] }).parts, null, 'no split is offered when the attachments leave no room');
assert.match(F.partText('W', 1, 2), /^Part 1 of 2\. .*wait for the last part\.\n\nW$/); assert.match(F.partText('W', 2, 2), /answer now\.\n\nW$/);
(async () => {
  const long = 'x'.repeat(F.ASK_FROM);
  assert.equal(await F.askFit('s', long, [], 0), null); assert.equal(fitProbe.calls, 1);
  fitProbe.fail = '500: no'; assert.equal(await F.askFit('s', long, [], 0), null, 'a failed ask never blocks a message'); assert.equal(F.worthAsking(long, []), true);
  fitProbe.fail = '404: Not available'; await F.askFit('s', long, [], 0); await F.askFit('s', long, [], 0);
  assert.equal(fitProbe.calls, 3, 'off: asked once, then never again'); console.log('ok'); process.exit(0);
})();
