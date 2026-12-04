// Kip's sidebar row and chat header line, as data (Kip K2 and K3, 2026-12-04): plain-Node checks of static/js/kipRowModel.js,
// which has no DOM, storage or network.
// Run: node scripts/test_kip_row_model.cjs
//   - a new Kip is "Your Kip" with no second line; a named one shows its name with "Your Kip" under it
//   - the small line: Paused, then Needs you, then Left you a note
//   - the count wins over the dot; neither shows when nothing waits; counts cap at 99+
//   - what a screen reader hears (name, then the state); the face's pose follows the state
//   - no record, or one with no bot, is no row
//   - the header's status line and the "ago" wording
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const file = path.join(__dirname, '..', 'static', 'js', 'kipRowModel.js');
const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };
const base = { bot_id: 'k1', name: 'Kip', named: false, display_name: 'Your Kip', status: 'idle', needs_count: 0, unread: 0, avatar: { version: 4, character: 'ajar', shape: 'round', color: 'ink' } };

(async () => {
  const M = await import(pathToFileURL(file).href);

  check('a new Kip is "Your Kip" with no second line; a named one has "Your Kip" under its name', () => {
    const fresh = M.rowModel(base);
    assert.equal(fresh.name, 'Your Kip'); assert.equal(fresh.sub, ''); assert.equal(fresh.aria, 'Your Kip');
    const named = M.rowModel({ ...base, named: true, name: 'Juniper', display_name: 'Juniper' });
    assert.equal(named.name, 'Juniper'); assert.equal(named.sub, 'Your Kip');
    assert.equal(M.rowModel({ ...base, display_name: undefined, named: true, name: 'Ada' }).name, 'Ada', 'falls back to the name once named');
    assert.equal(M.rowModel({ ...base, display_name: undefined }).name, 'Your Kip', 'and to "Your Kip" before');
  });

  check('the small line is Paused, then Needs you, then Left you a note', () => {
    const named = { ...base, named: true, name: 'Juniper', display_name: 'Juniper' };
    assert.equal(M.rowSub({ ...named, status: 'paused', needs_count: 3, unread: 2 }), 'Paused');
    assert.equal(M.rowSub({ ...named, status: 'needs', needs_count: 1, unread: 2 }), 'Needs you');
    assert.equal(M.rowSub({ ...named, status: 'idle', needs_count: 2 }), 'Needs you');
    assert.equal(M.rowSub({ ...named, unread: 1 }), 'Left you a note');
    assert.equal(M.rowSub(named), 'Your Kip');
    assert.equal(M.rowSub(base), '');
    assert.equal(M.rowSub(null), '');
  });

  check('the count wins over the dot; neither shows when nothing waits; counts cap at 99+', () => {
    assert.deepEqual(M.rowModel({ ...base, needs_count: 2, unread: 1 }).tail, { kind: 'count', text: '2' });
    assert.deepEqual(M.rowModel({ ...base, unread: 3 }).tail, { kind: 'dot', text: '' });
    assert.deepEqual(M.rowModel(base).tail, { kind: '', text: '' });
    assert.equal(M.rowModel({ ...base, needs_count: 250 }).tail.text, '99+');
    assert.equal(M.countText(0), ''); assert.equal(M.countText(-4), ''); assert.equal(M.countText('x'), ''); assert.equal(M.countText(7.9), '7');
    assert.equal(M.rowModel({ ...base, needs_count: 'lots', unread: -2 }).tail.kind, '', 'hostile numbers show nothing');
  });

  check('a screen reader hears the name, then the state', () => {
    assert.equal(M.rowModel({ ...base, needs_count: 1 }).aria, 'Your Kip, 1 thing needs you');
    assert.equal(M.rowModel({ ...base, needs_count: 2 }).aria, 'Your Kip, 2 things need you');
    assert.equal(M.rowModel({ ...base, unread: 1 }).aria, 'Your Kip, left you a note');
    assert.equal(M.rowModel({ ...base, status: 'paused' }).aria, 'Your Kip, paused');
  });

  check('the face is asleep when paused, alert when it needs the person, else idle; and it is Kip\'s own saved look', () => {
    assert.equal(M.rowModel({ ...base, status: 'paused' }).pose, 'sleeping');
    assert.equal(M.rowModel({ ...base, needs_count: 1 }).pose, 'needs');
    assert.equal(M.rowModel(base).pose, 'idle');
    const model = M.rowModel({ ...base, avatar: { version: 4, shape: 'tall', color: 'ink' }, picture: { asset_id: 'a'.repeat(32) } });
    assert.equal(model.agent.builtin, 'front_desk'); assert.equal(model.agent.id, 'k1');
    assert.equal(model.agent.avatar.shape, 'tall'); assert.equal(model.agent.avatar_image.asset_id, 'a'.repeat(32));
  });

  check('the row redraws only when what it shows changed', () => {
    assert.equal(M.rowModel(base).key, M.rowModel({ ...base, last_check_at: 5, main_thread_id: 't' }).key, 'a field the row does not show does not change the key');
    assert.notEqual(M.rowModel(base).key, M.rowModel({ ...base, unread: 1 }).key);
    assert.notEqual(M.rowModel(base).key, M.rowModel({ ...base, avatar: { ...base.avatar, shape: 'tall' } }).key);
  });

  check('no Kip is no row', () => {
    assert.equal(M.rowModel(null), null); assert.equal(M.rowModel(undefined), null); assert.equal(M.rowModel({}), null);
    assert.equal(M.rowModel({ ...base, bot_id: '' }), null); assert.equal(M.rowModel('Kip'), null);
  });

  check('the header status line, and "ago"', () => {
    const NOW = new Date(2026, 11, 4, 15, 0, 0).getTime();  // 3 pm, this machine's time: "today" is the local day
    const at = seconds => NOW / 1000 - seconds;
    assert.equal(M.statusLine({ ...base, last_check_at: at(720) }, NOW), 'Checked your day 12 minutes ago');
    assert.equal(M.statusLine({ ...base, last_check_at: at(30) }, NOW), 'Checked your day just now');
    assert.equal(M.statusLine({ ...base, last_check_at: at(3 * 3600) }, NOW), 'Checked your day 3 hours ago');
    assert.equal(M.statusLine({ ...base, last_check_at: at(3600) }, NOW), 'Checked your day an hour ago');
    // Never stale: a check from an earlier day is not counted in days, and a Kip that never checked says nothing.
    assert.equal(M.statusLine({ ...base, last_check_at: at(16 * 3600) }, NOW), 'Not checked today', 'last night is not today');
    assert.equal(M.statusLine({ ...base, last_check_at: at(86400 + 600) }, NOW), 'Not checked today');
    assert.equal(M.statusLine({ ...base, last_check_at: at(29 * 86400) }, NOW), 'Not checked today', 'never "29 days ago"');
    assert.equal(M.statusLine(base, NOW), '');
    assert.equal(M.statusLine({ ...base, status: 'paused' }, NOW), 'Paused');
    assert.equal(M.statusLine({ ...base, status: 'working' }, NOW), 'Working on something for you');
    assert.equal(M.statusLine({ ...base, status: 'needs', needs_count: 1 }, NOW), 'One thing needs you');
    assert.equal(M.statusLine({ ...base, status: 'needs', needs_count: 3 }, NOW), '3 things need you');
    assert.equal(M.statusLine(null, NOW), '');
    assert.equal(M.ago(at(-500), NOW), 'just now', 'a time a little in the future is just now');
  });

  console.log(`PASS: ${passed.length} Kip row model checks.`);
})().catch(error => { console.error(error); process.exit(1); });
