// Kip's page as designed, as data (2.4.0, host feature kip_page): plain-Node checks of static/js/kipPageModel.js.
// Run: node scripts/test_kip_page_model.cjs
//   - which server cards are notices, and of which kind (the same mapping as services/kip_notices.py)
//   - the time on a notice's head; who has a piece of work and its state; "New replies"; how long it took
//   - a call's ended line and its two sentences
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const file = path.join(__dirname, '..', 'static', 'js', 'kipPageModel.js');
const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };
const card = (fd_kind, fd_data = {}) => ({ type: 'fd_card', fd_kind, fd_data });

(async () => {
  const M = await import(pathToFileURL(file).href);
  check('notice kinds', () => {
    assert.equal(M.noticeKind(card('reminder')), 'reminder');
    assert.equal(M.noticeKind(card('suggestion')), 'idea');
    assert.equal(M.noticeKind(card('checkin')), 'update');
    assert.equal(M.noticeKind(card('prep')), 'update');
    assert.equal(M.noticeKind(card('brief')), 'morning');
    assert.equal(M.noticeKind(card('proactive')), 'morning', 'a proactive note is a morning note unless it says otherwise');
    assert.equal(M.noticeKind(card('proactive', { note_kind: 'evening' })), 'idea');
    assert.equal(M.noticeKind(card('checkin', { notice: 'needs' })), 'needs', 'the server\'s own kind wins');
    assert.equal(M.noticeKind(card('checkin', { notice: 'nonsense' })), 'update');
    assert.equal(M.noticeKind(card('task_link')), null, 'work is a line, not a notice');
    assert.equal(M.noticeKind(card('chips')), null);
    assert.equal(M.noticeKind({ role: 'assistant', content: 'hi' }), null);
    assert.equal(M.noticeKind(null), null);
    for (const kind of M.NOTICE_KINDS) assert.ok(M.NOTICE_LABELS[kind], kind + ' has a label');
    assert.ok(M.WORK_CARDS.has('task_link') && M.WORK_CARDS.has('make'));
  });
  check('notice time', () => {
    const now = new Date(2026, 11, 18, 15, 0).getTime() / 1000;
    const today = new Date(2026, 11, 18, 9, 41).getTime() / 1000;
    assert.match(M.noticeTime(today, now), /^9:41$/, 'today: the clock, no AM or PM');
    assert.match(M.noticeTime(today - 86400, now), /^Yesterday 9:41/);
    assert.match(M.noticeTime(today - 3 * 86400, now), /^Tuesday 9:41/);
    assert.doesNotMatch(M.noticeTime(today - 30 * 86400, now), /Yesterday|day 9/);
    assert.equal(M.noticeTime(0, now), '');
    assert.equal(M.noticeTime('x', now), '');
  });
  check('work line', () => {
    assert.equal(M.workWho({ state: 'ready_for_review' }, 'Juniper'), 'Juniper · done');
    assert.equal(M.workWho({ state: 'needs_input' }), 'Kip · needs you');
    assert.equal(M.workWho({ state: 'working', bot_name: 'Scout' }, 'Juniper'), 'Scout · working', 'a handed-off task names the bot');
    assert.equal(M.workWho({ state: 'odd' }), 'Kip · working');
    assert.equal(M.hasNewReplies({ state: 'ready_for_review', created_at: 10, updated_at: 50 }, 0), true);
    assert.equal(M.hasNewReplies({ state: 'ready_for_review', created_at: 10, updated_at: 50 }, 60), false, 'seen after the reply');
    assert.equal(M.hasNewReplies({ state: 'working', created_at: 10, updated_at: 50 }, 0), false, 'still working: no new replies yet');
    assert.equal(M.hasNewReplies(null), false);
    assert.equal(M.workDuration({ state: 'ready_for_review', created_at: 0 }), '');
    assert.equal(M.workDuration({ state: 'ready_for_review', created_at: 1000, updated_at: 1120 }), 'finished in 2 min');
    assert.equal(M.workDuration({ state: 'working', created_at: 1000 }, 1000 + 3900), 'working for 1 h 5 min');
    assert.equal(M.workDuration({ state: 'resolved', created_at: 1000, updated_at: 1000 + 7200 }), 'finished in 2 h');
  });
  check('call ended', () => {
    assert.equal(M.callClock(71), '1:11');
    assert.equal(M.callClock(5), '0:05');
    assert.equal(M.callEndedLine(71), '1:11 · Call ended');
    assert.equal(M.callEndedLine(undefined), 'Call ended');
    assert.equal(M.callEndedLine(0), 'Call ended');
    assert.equal(M.twoSentences('One. Two! Three? Four.'), 'One. Two!');
    assert.equal(M.twoSentences('**Bold** words without a stop'), 'Bold words without a stop');
    assert.equal(M.twoSentences(''), '');
  });
  check('new line', () => {
    assert.equal(M.newLineKey({ new_from: 'checkin:c1' }), 'checkin:c1');
    assert.equal(M.newLineKey({ new_from: '' }), null);
    assert.equal(M.newLineKey(null), null);
  });
  check('dock', () => {
    const work = { groups: { working: [{ id: 'a', title: 'Sweep', bot_name: 'Scout', created_at: 1, updated_at: 50 }], needs_input: [{ id: 'b', title: 'Page', updated_at: 90 }],
      ready_for_review: [{ id: 'c', title: 'Draft', updated_at: 10 }], failed: [{ id: 'd', title: 'Clip', state: 'failed', updated_at: 5 }], resolved: [{ id: 'e', updated_at: 99 }] } };
    const { items, running } = M.dockItems(work, 'Juniper', 360);
    assert.deepEqual(items.map(i => [i.id, i.who, i.status, i.tail, i.bot]), [['b', 'Juniper', 'needs', 'Needs you', false], ['a', 'Scout', 'working', '6 min', true],
      ['c', 'Juniper', 'done', 'Done', false], ['d', 'Juniper', 'done', 'Failed', false]], 'newest first; put-away work is left out');
    assert.equal(running, 2, 'the count is what is working or waiting on you');
    assert.equal(M.dockItems(null).items.length, 0);
    assert.equal(M.dockItems({ groups: { working: Array.from({ length: 9 }, (_, i) => ({ id: 'w' + i })) } }).items.length, 6, 'at most six marks');
  });
  check('under more', () => {
    const now = new Date(2026, 11, 18, 12, 0).getTime() / 1000;
    const rows = M.taskRows({ groups: { ready_for_review: [{ id: 'a', title: 'Orbit', bot_name: 'Builder', created_at: now - 2400 }], working: [{ id: 'b', title: 'Sweep', created_at: now - 360 }],
      resolved: [{ id: 'c', title: 'Draft', updated_at: now - 600 }, { id: 'd', title: 'Old', updated_at: now - 86400 * 2 }] } }, 'Kip', now);
    assert.deepEqual(rows.open.map(r => [r.title, r.detail, r.state]), [['Orbit', 'Builder · 40 min', 'Ready for review'], ['Sweep', 'Kip · 6 min', 'Working']]);
    assert.deepEqual(rows.done.map(r => r.detail), ['Kip · 11:50']);
    assert.equal(rows.older.length, 1);
    const made = M.makeRows({ items: [{ id: 'x', kind: 'document', title: 'Weekly', updated_at: now - 600 }, { id: 'y', kind: 'table', title: 'Venues', updated_at: now - 86400 }] }, now);
    assert.deepEqual(made.map(r => r.detail), ['Document · today 11:50', 'Table · yesterday']);
    assert.deepEqual(M.NOTICE_FILTERS.map(f => f[1]), ['All', 'Needs you', 'Reminders', 'Ideas']);
  });
  const G = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'kipSettingsGroupsModel.js')).href);
  check('settings groups', () => {
    assert.equal(G.RULE_KINDS.length, 8, 'eight kinds of action');
    assert.deepEqual(G.RULE_CHOICES.map(c => c[1]), ['Ask', 'Auto', 'Never']);
    assert.deepEqual(G.WATCH_SOURCES.map(c => c[1]), ['Mail', 'Calendar', 'Files'], 'only what it really watches');
    assert.deepEqual(G.WATCH_CADENCES.map(c => c[1]), ['As things happen', 'Every hour', 'Morning note only']);
    assert.deepEqual(['live', 'hourly', 'morning', undefined].map(G.watchWords), ['Checks your day every 15 minutes', 'Checks your day every hour', 'Checks your day before the morning note', 'Checks your day every 15 minutes']);
    assert.equal(G.DAYS.length, 7); assert.equal(G.DAYS[0][0], 0, 'Monday is 0, as core/reach_me.py keeps it');
    assert.deepEqual(G.thinkingLevels({ supported_efforts: [{ effort: 'high' }, { effort: 'low' }, { effort: 'max' }] }).map(l => l.label), ['Low', 'High']);
    assert.deepEqual(G.thinkingLevels(null), []);
    const values = G.settingValues({ rec: { endpoint_id: 'c1', model_override: 'opus', approval_mode: 'ask', memory_enabled: true }, record: {}, lookWords: 'Classic',
      models: [{ id: 'c1', name: 'Claude · Personal' }], daily: { morning_time: '08:00' } });
    assert.deepEqual(values, { look: 'Classic', model: 'Claude · Personal : opus', voice: 'Default voice', behaviour: 'Ask first', notify: 'Morning note 8:00', data: 'Remembering' });
    assert.equal(G.settingValues({ rec: { memory_enabled: false }, daily: { morning_on: false } }).data, 'Not remembering');
    assert.equal(G.settingValues({ daily: { morning_on: false } }).notify, 'Morning note off');
    assert.equal(G.settingValues({ record: { picture: { url: 'x' } } }).look, 'Your own picture');
  });
  console.log(`PASS: kip page model (${passed.join(', ')}).`);
})().catch(problem => { console.error(problem); process.exit(1); });
