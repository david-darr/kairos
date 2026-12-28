// Kip audit gaps, the pure parts of the UI (2.4.0): K1's "Last checked" and pause reason, and the Reach me rules.
// Run: node scripts/test_kip_gaps_model.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

(async () => {
  const M = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'kipSettingsGroupsModel.js')).href);
  const now = Date.UTC(2026, 11, 19, 12, 0, 0);
  const at = minutes => now / 1000 - minutes * 60;
  check('no status: nothing is shown', () => {
    assert.equal(M.prepStatus(undefined, now), null);
    assert.equal(M.prepStatus(null, now), null);
  });
  check('never checked', () => {
    const s = M.prepStatus({ checked_at: null, paused: null }, now);
    assert.equal(s.checked, 'Not checked yet');
    assert.equal(s.paused, '');
  });
  check('last checked in plain words', () => {
    assert.equal(M.prepStatus({ checked_at: at(0.2), paused: null }, now).checked, 'Last checked just now');
    assert.equal(M.prepStatus({ checked_at: at(1), paused: null }, now).checked, 'Last checked 1 minute ago');
    assert.equal(M.prepStatus({ checked_at: at(12), paused: null }, now).checked, 'Last checked 12 minutes ago');
    assert.equal(M.prepStatus({ checked_at: at(180), paused: null }, now).checked, 'Last checked 3 hours ago');
    assert.equal(M.prepStatus({ checked_at: at(60 * 24 * 4), paused: null }, now).checked, 'Last checked 4 days ago');
  });
  check('the pause reason comes first and is kept whole', () => {
    const reason = 'Quiet hours: notes wait until they end.';
    const s = M.prepStatus({ checked_at: at(5), paused: reason }, now);
    assert.equal(s.paused, reason);
    assert.equal(s.text, `${reason} Last checked 5 minutes ago`);
  });
  check('Reach me rules: the two owner switches and what each says', () => {
    assert.deepEqual(M.contactRules().map(r => r[0]), ['sms', 'urgent_call']);
    assert.match(M.contactRules()[0][2], /sign in/);
    assert.match(M.contactRules()[1][2], /remain, Kip calls once/);
    assert.match(M.contactRules('Juniper')[1][2], /remain, Juniper calls once/, 'by the name the person gave him');
  });
  console.log(`test_kip_gaps_model.cjs: ${passed.length} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
