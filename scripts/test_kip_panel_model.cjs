// Kip's Details panel, as data (Kip K4, 2026-12-04): plain-Node checks of static/js/kipPanelModel.js, which has no DOM,
// storage or network.
// Run: node scripts/test_kip_panel_model.cjs
//   - recent activity, de-duplicated with counts; the look in words
//   - an account row: provider name, address and "read only", and a chip for each of Mail, Calendar and Files
//   - a device line: this computer's access, a phone's last seen
//   - quiet hours in words; the daily switch is on only while the watch runs; the activity time label
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const file = path.join(__dirname, '..', 'static', 'js', 'kipPanelModel.js');
const rowFile = path.join(__dirname, '..', 'static', 'js', 'kipRowModel.js');
const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

(async () => {
  const M = await import(pathToFileURL(file).href);
  const { ago } = await import(pathToFileURL(rowFile).href);
  const NOW = 1_800_000_000_000;
  const at = seconds => NOW / 1000 - seconds;

  check('an account row: the provider, the address, read only, and a switch for each of the four reads', () => {
    const rows = M.accountRows([
      { provider: 'google', id: 'g1', address: 'ada@example.com', error: null, read: { mail: true, calendar: true, files: true }, switches: { mail: true, calendar: false, files: true, contacts: false } },
      { provider: 'microsoft', id: 'm1', address: 'ada@school.example', error: 'Sign in again', read: { mail: true, files: true }, unavailable: { files: 'File activity is unavailable on personal OneDrive.' } },
      { provider: 'other', id: 'x' }]);
    assert.deepEqual(rows.map(r => [r.letter, r.title, r.detail]), [['G', 'Google', 'ada@example.com · read only'], ['M', 'Microsoft 365', 'ada@school.example · Needs attention'], ['?', 'Account', 'read only']]);
    assert.deepEqual(rows[0].chips.map(c => [c.key, c.label, c.on, c.can]), [['mail', 'Mail', true, true], ['calendar', 'Calendar', false, true], ['files', 'Files', true, true], ['contacts', 'Contacts', false, false]],
      'on needs the provider AND the Kip switch; a read the provider has not allowed cannot be switched on');
    assert.match(rows[0].chips[3].why, /Add the account again/);
    assert.deepEqual(rows[1].chips.map(c => [c.on, c.can]), [[true, true], [false, false], [false, false], [false, false]], 'without switches the provider decides; unavailable is off');
    assert.equal(rows[1].chips[2].why, 'File activity is unavailable on personal OneDrive.', "the provider's own words");
    assert.deepEqual(M.accountRows(undefined), []); assert.deepEqual(M.accountRows('nope'), []);
    assert.equal(JSON.stringify(rows).includes('token'), false);
  });

  check('the daily note model choices and its cost line', () => {
    assert.deepEqual(M.dailyModels({ model_endpoint_id: 'a', models: [{ id: 'a', name: 'Fast', model: 'f' }, { id: 'b', model: 'strong' }], cost_line: 'About $0.001 a note.' }),
      { choices: [{ id: 'a', name: 'Fast' }, { id: 'b', name: 'strong' }], picked: 'a', cost: 'About $0.001 a note.' });
    assert.deepEqual(M.dailyModels(null), { choices: [], picked: '', cost: '' });
  });

  check('a device line', () => {
    assert.equal(M.deviceLine({ kind: 'computer', access: false }, NOW, ago), 'This computer · no file or screen access');
    assert.equal(M.deviceLine({ kind: 'computer', access: true }, NOW, ago), 'This computer · files and screen on');
    assert.equal(M.deviceLine({ kind: 'phone', last_seen_at: at(3 * 3600) }, NOW, ago), 'Paired · seen 3 hours ago');
    assert.equal(M.deviceLine({ kind: 'phone' }, NOW, ago), 'Paired');
  });

  check('quiet hours and the daily switch', () => {
    assert.equal(M.quietLine({ enabled: true, start: '22:00', end: '07:00' }), '22:00 to 07:00');
    assert.equal(M.quietLine({ enabled: false, start: '22:00', end: '07:00' }), 'Off');
    assert.equal(M.quietLine(null), 'Off');
    assert.equal(M.dailyOn({ enabled: true, state: 'working' }), true);
    assert.equal(M.dailyOn({ enabled: false, state: 'paused' }), false);
    assert.equal(M.dailyOn({ enabled: true, state: 'off' }), false);
    assert.equal(M.dailyOn(null), false);
  });

  check('the activity time: the clock today, Yesterday, else the date', () => {
    const now = new Date(2026, 11, 4, 14, 30, 0);
    const sec = date => date.getTime() / 1000;
    assert.equal(M.activityLabel(sec(new Date(2026, 11, 4, 8, 2)), now), '08:02');
    assert.equal(M.activityLabel(sec(new Date(2026, 11, 3, 23, 59)), now), 'Yesterday');
    assert.match(M.activityLabel(sec(new Date(2026, 10, 20, 9, 0)), now), /Nov/);
    assert.equal(M.activityLabel('nonsense', now), '');
  });

  check('recent activity is de-duplicated, newest first, and collapsed', () => {
    const grouped = M.groupActivity([
      { at: 300, text: 'Checked your day. Nothing new.' }, { at: 200, text: 'Checked your day.  Nothing new.' }, { at: 250, text: 'Drafted 2 replies' },
      { at: 100, text: 'Checked your day. Nothing new.' }, { at: 90, text: '' }],
      [{ text: 'Daily content cycle', note: 'Finished' }, { text: 'Daily content cycle', note: 'Finished' }, { text: 'Daily content cycle', note: 'Finished' }, { text: 'Metrics snapshot', note: 'Finished' }], 2);
    assert.deepEqual(grouped.rows.map(r => [r.text, r.count, r.at]), [['Checked your day. Nothing new.', 3, 300], ['Drafted 2 replies', 1, 250], ['Daily content cycle: Finished', 3, 0], ['Metrics snapshot: Finished', 1, 0]]);
    assert.equal(grouped.shown.length, 2); assert.equal(grouped.more, 2);
    assert.deepEqual(M.groupActivity(null, undefined), { rows: [], shown: [], more: 0 });
    // A change with a receipt keeps its own line and its state (host feature kip_activity_undo): two of the same words are two changes.
    const same = { text: 'Added routine "Tidy".', undo_state: 'can' };
    const undo = M.groupActivity([{ ...same, at: 30, undo: 'r2' }, { ...same, at: 20, undo: 'r1' }, { text: 'Checked your day.', at: 25 }, { text: 'Checked your day.', at: 10 }]);
    assert.deepEqual(undo.rows.map(r => [r.text, r.count, r.undo, r.undoState]), [[same.text, 1, 'r2', 'can'], ['Checked your day.', 2, undefined, undefined], [same.text, 1, 'r1', 'can']]);
  });

  check('the look in words', () => {
    const names = { shapes: { round: 'Round', tall: 'Tall' }, colors: { b5c7a5: 'Sage' }, eyes: { pill: 'Pill', bright: 'Bright' } };
    assert.equal(M.lookWords({ shape: 'round', color: 'ink', eyes: 'pill' }, names), 'Round, ink, pill eyes');
    assert.equal(M.lookWords({ shape: 'tall', color: '#B5C7A5', eyes: 'bright' }, names), 'Tall, sage, bright eyes');
    assert.equal(M.lookWords(null, names), '');
  });

  check('the morning note: the daily record, then the watch record, and unknown is never shown as On', () => {
    assert.equal(M.morningNoteOn({ morning_on: false }, { morning: { on: true } }), false);
    assert.equal(M.morningNoteOn({}, null), true);
    assert.equal(M.morningNoteOn(null, { morning: { on: false } }), false, 'a failed daily read shows what the watch record says');
    assert.equal(M.morningNoteOn(null, { morning: { on: true } }), true);
    assert.equal(M.morningNoteOn(null, null), null);
    assert.equal(M.morningNoteOn(null, { morning: {} }), null);
  });

  console.log(`PASS: ${passed.length} Kip panel model checks.`);
})().catch(error => { console.error(error); process.exit(1); });
