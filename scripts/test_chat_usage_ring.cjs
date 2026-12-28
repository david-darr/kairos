// The usage ring under the prompt, without Electron: node scripts/test_chat_usage_ring.cjs
//   - which model group a chat's endpoint belongs to (a subscription's endpoints share one group; any other model is its own)
//   - the label beside the ring: "5h 34% · Week 61%", one window alone, the recorded-tokens line for a model with no quota,
//     the sign-in note, and never a percent that was not measured
//   - the popover lists every group (Home's card stops at five), the chat's own flagged
//   - in a chat on an API or a local model the button is the context meter: a ring where the window is known, else a word
//   - two sign-ins of one provider (Personal and Work) are two labelled groups, the default first; the ring is the chat's own
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

(async () => {
  global.localStorage = { getItem: () => null, setItem() {} };
  global.document = new EventTarget();
  global.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const R = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'chatUsageRing.js')).href);

  const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
  const quota = (hour, week) => ({ status: 'ok', windows: [
    ...(hour === null ? [] : [{ name: '5-hour', used_percent: hour, resets_at: NOW / 1000 + 3600 }]),
    ...(week === null ? [] : [{ name: 'Weekly', used_percent: week, resets_at: NOW / 1000 + 86400 * 3 }])], updated_at: NOW / 1000 });
  const models = [
    { id: 'c1', name: 'Claude Code', provider: 'claude', kind: 'claude_cli', status: 'ok', quota: quota(34, 61), recorded: { today_tokens: 10, week_tokens: 20, total_tokens: 30 } },
    { id: 'c2', name: 'Claude Code (second)', provider: 'claude', kind: 'claude_cli', status: 'ok', quota: quota(34, 61), recorded: { today_tokens: 1, week_tokens: 2, total_tokens: 3 } },
    { id: 'x1', name: 'Codex', provider: 'codex', kind: 'codex_cli', status: 'ok', quota: quota(8, null), recorded: {} },
    { id: 'l1', name: 'Local Llama', kind: 'local', model: 'llama3', status: 'ok', quota: null, recorded: { today_tokens: 4000, week_tokens: 12000, total_tokens: 90000 } },
    { id: 'a1', name: 'Some API', kind: 'api', model: 'gpt', status: 'ok', quota: null, recorded: { today_tokens: 0, week_tokens: 0, total_tokens: 0 } },
    { id: 'g1', name: 'Antigravity', provider: 'antigravity', status: 'needs_sign_in', quota: null, recorded: {} },
    { id: 'a2', name: 'Another API', kind: 'api', model: 'x', status: 'ok', quota: null, recorded: {} },
  ];

  check('endpoints on one subscription share its group; other models are their own', () => {
    assert.equal(R.groupIdFor(models, 'c1'), 'claude');
    assert.equal(R.groupIdFor(models, 'c2'), 'claude');
    assert.equal(R.groupIdFor(models, 'l1'), 'model:l1');
    assert.equal(R.groupIdFor(models, 'nope'), null);
    assert.equal(R.groupIdFor(models, null), null);
  });
  check('the label gives both windows, or the one it has', () => {
    assert.equal(R.ringLabel(R.rowsFor(models, 'c1', NOW).here), '5h 34% \u00b7 Week 61%');
    assert.equal(R.ringLabel(R.rowsFor(models, 'x1', NOW).here), '5h 8%');
    assert.equal(R.ringLabel(null), '');
  });
  check('a model with no quota shows its recorded tokens, never a percent', () => {
    const local = R.rowsFor(models, 'l1', NOW).here;
    assert.equal(R.hasQuota(local), false);
    assert.match(R.ringLabel(local), /12K tokens this week/);
    assert.ok(!/%/.test(R.ringLabel(local)));
    const empty = R.rowsFor(models, 'a1', NOW).here;
    assert.equal(R.ringLabel(empty), 'No usage yet');
    assert.equal(R.hasQuota(empty), false);
  });
  check('a chat on an API or a local model keeps its way to usage and Chat details: how full it is', () => {
    const half = R.contextReading({ available: true, used_tokens: 45000, capacity_tokens: 90000, percent: 50 });
    const open = R.contextReading({ available: true, used_tokens: 4200, capacity_tokens: null, percent: null });
    for (const [id, name] of [['a1', 'Some API'], ['l1', 'Local Llama']]) {
      const row = R.rowsFor(models, id, NOW).here, ring = R.meterFor(row, half), word = R.meterFor(row, open);
      assert.deepEqual([ring.kind, ring.fill], ['context', 0.5], `${name}: half full is half a ring`);
      assert.ok(ring.name.startsWith(`Model usage. Context 50% used. ${name}`), ring.name);
      assert.match(ring.title, /^Context: 45,000 of 90,000 tokens/);
      assert.deepEqual([word.kind, word.name.includes('Context 4.2k tokens')], ['word', true], 'no window known: no ring that reads as empty');
      assert.deepEqual([R.meterFor(row, R.contextReading(null, true)).kind, R.meterFor(row, R.contextReading(null, true)).name.includes('not reported')], ['word', true]);
      assert.equal(R.meterFor(row, null).kind, 'none', 'a new chat has nothing to show');
      assert.equal(R.meterFor(row, half, false).kind, 'none', 'Studio and the bots have no Chat details');
    }
    assert.equal(R.meterFor(R.rowsFor(models, 'c1', NOW).here, half).kind, 'limits', 'a plan keeps its two rings');
  });
  check('a model that needs sign-in says so', () => {
    assert.match(R.ringLabel(R.rowsFor(models, 'g1', NOW).here), /Sign in to Antigravity/);
  });
  check('the popover lists every group, past Home\'s five, and flags the chat\'s own', () => {
    const { rows, here } = R.rowsFor(models, 'a2', NOW);
    assert.equal(rows.length, 6);
    assert.deepEqual(rows.map(r => r.id), ['claude', 'codex', 'model:l1', 'model:a1', 'antigravity', 'model:a2']);
    assert.equal(here.id, 'model:a2');
    assert.equal(rows.filter(r => r === here).length, 1);
  });
  check('a chat whose model is not listed has no row', () => {
    assert.equal(R.rowsFor(models, 'ghost', NOW).here, null);
    assert.equal(R.rowsFor([], 'c1', NOW).rows.length, 0);
  });

  // Two Claude accounts (core/quota_usage.py): every model entry carries `account`; the default one leads.
  const acct = (sign_in, name, isDefault) => ({ sign_in, name, email: null, default: isDefault });
  const two = [
    { id: 'f1', name: 'Claude Code (Work)', provider: 'claude', kind: 'claude_cli', status: 'ok', quota: quota(72, 90), account: acct('fed', 'Work', false), recorded: {} },
    { id: 'p1', name: 'Claude Code', provider: 'claude', kind: 'claude_cli', status: 'ok', quota: quota(34, 61), account: acct('first', 'Personal', true), recorded: {} },
    { id: 'x1', name: 'Codex', provider: 'codex', kind: 'codex_cli', status: 'ok', quota: quota(8, null), account: acct('first', 'First sign-in', true), recorded: {} },
  ];
  check('two accounts of one provider are two labelled groups, the default first', () => {
    const { rows } = R.rowsFor(two, 'p1', NOW);
    assert.deepEqual(rows.map(r => r.id), ['claude', 'claude:fed', 'codex']);
    assert.deepEqual(rows.map(r => r.name), ['Claude · Personal', 'Claude · Work', 'Codex']);
  });
  check('the ring shows the account the chat uses, with its own figures and name', () => {
    const fed = R.rowsFor(two, 'f1', NOW).here, own = R.rowsFor(two, 'p1', NOW).here;
    assert.equal(R.groupIdFor(two, 'f1'), 'claude:fed');
    assert.equal(fed.name, 'Claude · Work');
    assert.equal(R.ringLabel(fed), '5h 72% · Week 90%');
    assert.equal(R.ringLabel(own), '5h 34% · Week 61%');
    assert.match(fed.aria, /^Claude · Work: weekly 90 percent/);
  });
  check('an account whose default has no model entry still labels itself', () => {
    const { here } = R.rowsFor(two.slice(0, 1), 'f1', NOW);
    assert.equal(here.name, 'Claude', 'a lone account needs no label');
  });
  check('the context line (the old Context pill, now in the popover) states only what was measured', () => {
    assert.equal(R.contextReading(null, false), null, 'no reading and no runs: nothing');
    assert.equal(R.contextReading({ available: false }, false), null);
    assert.equal(R.contextReading({ available: false }, true).value, 'n/a', 'runs but no reading: n/a');
    const known = R.contextReading({ available: true, used_tokens: 45000, capacity_tokens: 90000, percent: 50 });
    assert.deepEqual([known.value, known.detail, known.percent, known.level], ['50%', '45,000 of 90,000 tokens', 50, 'ok']);
    assert.match(known.title, /reported by the provider/);
    const high = R.contextReading({ available: true, used_tokens: 87000, capacity_tokens: 90000, percent: 96.7, estimated_capacity: true, estimated_occupancy: true });
    assert.deepEqual([high.value, high.level], ['96.7%', 'high']);
    assert.match(high.title, /estimated capacity.*estimated by the provider after compaction/);
    assert.equal(R.contextReading({ available: true, used_tokens: 75, capacity_tokens: 100, percent: 75 }).level, 'warn');
    const open = R.contextReading({ available: true, used_tokens: 4200, capacity_tokens: null, percent: null });
    assert.deepEqual([open.value, open.percent, open.level], ['4.2k', null, null], 'no window, no percentage');
    assert.equal(R.tokensText(2_500_000), '2.5M');
  });
  console.log(`PASS: ${passed.length} checks\n - ${passed.join('\n - ')}`);
})().catch(error => { console.error(error); process.exit(1); });
