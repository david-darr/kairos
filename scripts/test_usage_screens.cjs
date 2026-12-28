// The Token and Context screens' rules (static/js/usageScreensModel.js), without Electron: unknown is n/a never 0, no ring
// without a capacity, one "Whole prompt" row when nothing is split, Partial where figures are missing, and the overrun
// decision's states (duplicate actions frozen, handled elsewhere, a failure keeps the card, dismissal is never approval).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ctx = { Number, Math, console };
vm.createContext(ctx);
const code = fs.readFileSync('static/js/usageScreensModel.js', 'utf8').replace(/^export /gm, '');
vm.runInContext(code + '\nthis.m = { NA, short, ringModel, partRows, segments, resultsModel, projection, receiptModel, requestText, lastTurn, teamModel, allowanceModel, decisionNext };', ctx);
const m = ctx.m;

assert.equal(m.short(37400), '37.4k'); assert.equal(m.short(200000), '200k'); assert.equal(m.short(null), 'n/a'); assert.equal(m.short(950), '950');
// 01 ring
let ring = m.ringModel({ available: true, used_tokens: 37400, capacity_tokens: 200000, percent: 18.7 });
assert.equal(ring.headline, '37.4k of 200k'); assert.equal(ring.percentText, '19%'); assert.ok(Math.abs(ring.fraction - 0.187) < 1e-9);
ring = m.ringModel({ available: true, used_tokens: 5000 });
assert.equal(ring.fraction, null, 'no capacity, no ring'); assert.equal(ring.headline, '5k in context');
assert.equal(m.ringModel({ available: false }).known, false);
assert.equal(m.ringModel({ available: true, used_tokens: 10, capacity_tokens: 100, estimated_occupancy: true }).sub, 'In context now · estimated');
// parts: whole prompt when attribution is missing
const none = m.partRows({ parts: [{ part: 'conversation', measured: false, size: null, reason: 'x' }] }, { used_tokens: 9000 });
assert.equal(none.length, 1); assert.equal(none[0].label, 'Whole prompt'); assert.equal(none[0].tokens, 9000);
const inspect = { parts: [
  { part: 'system prompt and tools', measured: true, size: { tokens: 5000 } },
  { part: 'conversation', measured: true, size: { tokens: 11000 }, replay_budget: { tokens: 4000 } },
  { part: 'saved tool results', count: 3, groups: [{ label: 'bash', count: 2 }, { label: 'read', count: 1 }] }] };
const rows = m.partRows(inspect, { used_tokens: 20000 });
assert.deepEqual(Array.from(rows, r => r.key), ['tools', 'conversation', 'results']);
assert.equal(rows[2].tokens, null, 'an unmeasured size is unknown, not 0');
const strip = m.segments(rows, 20000);
assert.equal(strip.length, 2, 'no segment for an unknown part');
// 02
const res = m.resultsModel(inspect); assert.equal(res.count, 3); assert.equal(res.groups.length, 2);
// 03
const proj = m.projection(inspect, { used_tokens: 20000 });
assert.equal(proj.projected, 13000); assert.equal(proj.approximate, true);
assert.equal(m.projection({ parts: [] }, { used_tokens: 1 }), null, 'not guessed');
// 04
let r = m.receiptModel({ attempts_known: true, usage_complete: 1, attempts: [{ input_tokens: 100, output_tokens: 5, status: 'finished' }, { input_tokens: 90, output_tokens: 0, status: 'failed' }] });
assert.equal(r.requests.length, 2); assert.equal(r.partial, false); assert.equal(r.requests[1].failed, true);
r = m.receiptModel({ attempts_known: true, usage_complete: 1, attempts: [{ input_tokens: null, output_tokens: 5 }] });
assert.equal(r.partial, true, 'a missing figure shows Partial');
assert.equal(m.receiptModel({ attempts_known: false, attempts: [] }).partial, true);
assert.equal(m.receiptModel(null).known, false);
// The last turn is the person's own: a summary written after it, a call's or a helper's run is not one.
const chatRuns = [{ id: 'sum', surface: 'side', purpose: 'compact' }, { id: 'odd', surface: 'chat', purpose: 'chat_summary' }, { id: 'turn', surface: 'chat', purpose: null }, { id: 'old', surface: 'chat' }];
assert.equal(m.lastTurn(chatRuns).id, 'turn'); assert.equal(m.lastTurn([chatRuns[0]]), null); assert.equal(m.lastTurn(null), null);
assert.equal(m.requestText({ purpose: 'tool_round', seconds: 3.14, failed: false }), 'After a tool · 3.1\u00a0s', 'no code name on screen, and the seconds keep their unit');
assert.equal(m.requestText({ purpose: 'chat_summary', seconds: null }), 'chat summary');
// 05 and 07
const t = m.teamModel({ rows: [{ id: 'a', depth: 0, state: 'done', attempts: 2 }], usage: { input_tokens: 32000, provider_calls: 4, unknown_token_runs: 1 } }, { ceiling: 50000, observed_input: 32000, reserved: 8000, left: 10000 });
assert.equal(t.partial, true); assert.match(t.note, /Partial/); assert.equal(t.allowance.on, true); assert.equal(t.allowance.left, 10000);
assert.equal(m.allowanceModel({ ceiling: null }).on, false, 'off by default');
// 08
const d = m.decisionNext;
assert.equal(d('ask', 'approve'), 'sending'); assert.equal(d('sending', 'approve'), 'sending', 'duplicate action frozen');
assert.equal(d('sending', 'conflict'), 'handled'); assert.equal(d('sending', 'fail'), 'failed'); assert.equal(d('failed', 'retry'), 'sending');
assert.equal(d('ask', 'close'), 'ask', 'dismissal is never approval'); assert.equal(d('approved', 'approve'), 'approved');
console.log('usage screens: ok');
