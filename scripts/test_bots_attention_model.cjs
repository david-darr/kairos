// Bots attention model (Agents 3.0 Phase 1, unit U5): the plain functions in
// static/js/botsAttentionHost.js that need no DOM. Run: node scripts/test_bots_attention_model.cjs
//   - buckets, counts, the search and the bot filter, unread rows first
//   - the notification filters and the unread count
//   - ages and day labels
//   - navigation targets are rebuilt from known keys only
//   - question answers are complete or refused
//   - activity lines are labelled with their honest source
// The drawer, the panels and their clicks are drawn in scripts/bots-attention-checks.cjs.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// The model's imports reach phone-only helpers that read matchMedia at load; there is no window here.
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
const load = file => import(pathToFileURL(path.join(__dirname, '..', 'static', file)).href);
const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

(async () => {
  const M = await load('js/botsAttentionHost.js');
  const row = (id, bucket, extra = {}) => ({ id, bucket, subject: `Subject ${id}`, snippet: '', sender: { id: 'a1', name: 'Scout' }, read: false, actions: [], ...extra });

  {
    const N = await load('js/botNotifications.js');
    const items = N.feedItemsOf({ rows: [{ id: 'n1', agent_id: 'a1', kind: 'done', title: 'Hourly', inbox_id: 'item:r1', at: 1 }, { id: 'n2', agent_id: 'a1', kind: 'done', title: 'Reply ready', at: 1 }] });
    assert.equal(items[0].inboxId, 'item:r1'); assert.equal(items[1].inboxId, undefined, 'a finished reply has no report to open');
    const [plan] = N.plan([items[0]], { prefs: { enabled: true, completions: true }, names: { a1: 'Scout' } });
    assert.equal(plan.inboxId, 'item:r1', 'the planned notification keeps the report it is about');
    assert.deepEqual(M.clickNavigation(plan), { tab: 'botsShell', agentId: 'a1', attention: 'inbox', sourceId: 'item:r1' });
    assert.equal(M.clickNavigation({ agentId: 'a1', target: { tab: 'botsShell', agentId: 'a1', sessionId: 's' } }), null, 'anything else keeps its own target');
    passed.push('a report notification click opens the report through jarvis:navigate');
  }

  check('rows are counted by bucket and filtered by bucket', () => {
    const rows = [row('1', 'needs-you'), row('2', 'news'), row('3', 'needs-you'), row('4', 'done')];
    assert.deepEqual(M.bucketCounts(rows), { 'needs-you': 2, news: 1, done: 1 });
    assert.deepEqual(M.rowsFor(rows, { bucket: 'needs-you' }).map(r => r.id), ['1', '3']);
    assert.deepEqual(M.rowsFor(rows, { bucket: 'done' }).map(r => r.id), ['4']);
  });

  check('unread rows lead, in server order within each group', () => {
    const rows = [row('1', 'news', { read: true }), row('2', 'news'), row('3', 'news', { read: true }), row('4', 'news')];
    assert.deepEqual(M.rowsFor(rows, { bucket: 'news' }).map(r => r.id), ['2', '4', '1', '3']);
  });

  check('search matches subject, snippet and sender, case-blind; a bot filter keeps one sender', () => {
    const rows = [row('1', 'news', { subject: 'Weekly roundup' }), row('2', 'news', { snippet: 'Rent is due' }),
      row('3', 'news', { sender: { id: 'a2', name: 'Archivist' } })];
    assert.deepEqual(M.rowsFor(rows, { bucket: 'news', query: 'ROUNDUP' }).map(r => r.id), ['1']);
    assert.deepEqual(M.rowsFor(rows, { bucket: 'news', query: 'rent' }).map(r => r.id), ['2']);
    assert.deepEqual(M.rowsFor(rows, { bucket: 'news', query: 'archiv' }).map(r => r.id), ['3']);
    assert.deepEqual(M.rowsFor(rows, { bucket: 'news', botId: 'a2' }).map(r => r.id), ['3']);
  });

  check('the Inbox scopes: All keeps every bucket; a kind filter keeps one kind; the scope and kind marks are plain', () => {
    const rows = [row('1', 'needs-you', { kind: 'question' }), row('2', 'news', { kind: 'report' }), row('3', 'done', { kind: 'review' }), row('4', 'needs-you', { kind: 'approval', read: true })];
    assert.deepEqual(M.INBOX_SCOPES.map(scope => scope.label), ['Needs you', 'All', 'Done']);
    assert.deepEqual(M.rowsFor(rows, { bucket: 'all' }).map(r => r.id), ['1', '2', '3', '4']);
    assert.deepEqual(M.rowsFor(rows, { bucket: 'all', kind: 'report' }).map(r => r.id), ['2']);
    assert.deepEqual(M.rowsFor(rows, { bucket: 'needs-you', kind: 'report' }).map(r => r.id), []);
    for (const kind of ['question', 'approval', 'review', 'report', 'brief']) assert.ok(M.kindIcon(kind) !== 'info', `${kind} has its own icon`);
    assert.equal(M.kindIcon('unheard-of'), 'info');
  });

  check('the Inbox groups rows into Today, Yesterday and Earlier, keeping their order', () => {
    const now = new Date(2026, 10, 24, 15, 0, 0).getTime() / 1000;
    assert.equal(M.dayGroup(now - 60, now), 'Today');
    assert.equal(M.dayGroup(now + 600, now), 'Today', 'a clock a little ahead is still today');
    assert.equal(M.dayGroup(now - 86400, now), 'Yesterday');
    assert.equal(M.dayGroup(now - 3 * 86400, now), 'Earlier');
    const groups = M.groupRows([{ id: 'a', at: now - 5 }, { id: 'b', at: now - 3 * 86400 }, { id: 'c', at: now - 10 }, { id: 'd', at: now - 86400 }], now);
    assert.deepEqual(groups.map(g => [g.label, g.rows.map(r => r.id)]), [['Today', ['a', 'c']], ['Yesterday', ['d']], ['Earlier', ['b']]]);
    assert.deepEqual(M.groupRows([], now), []);
  });

  check('the notification filters', () => {
    const rows = [
      { id: 'a', kind: 'question', agent_id: 'a1', read: false }, { id: 'b', kind: 'approval', agent_id: 'a1', read: true },
      { id: 'c', kind: 'turn-failed', agent_id: 'a2', read: false }, { id: 'd', kind: 'done', agent_id: 'a2', read: true },
      { id: 'e', kind: 'incident', agent_id: 'a1', read: false },
    ];
    const ids = (filter, bot) => M.filterNotifications(rows, filter, bot).map(r => r.id);
    assert.deepEqual(ids('all'), ['a', 'b', 'c', 'd', 'e']);
    assert.deepEqual(ids('unread'), ['a', 'c', 'e']);
    assert.deepEqual(ids('asks'), ['a', 'b']);
    assert.deepEqual(ids('problems'), ['c', 'e']);
    assert.deepEqual(ids('all', 'a2'), ['c', 'd']);
    assert.equal(M.unreadCount(rows), 3);
  });

  check('ages and day labels', () => {
    const now = new Date(2026, 9, 29, 15, 0, 0).getTime() / 1000;
    assert.equal(M.formatAge(now - 10, now), 'now');
    assert.equal(M.formatAge(now - 300, now), '5m');
    assert.equal(M.formatAge(now - 7200, now), '2h');
    assert.equal(M.formatAge(now - 90000, now), 'Yesterday');
    assert.equal(M.formatAge(0, now), '');
    assert.equal(M.dayLabel(now - 60, now), 'Today');
    assert.equal(M.dayLabel(now - 86400, now), 'Yesterday');
    const groups = M.groupByDay([{ id: 1, at: now - 10 }, { id: 2, at: now - 20 }, { id: 3, at: now - 86400 }, { id: 4, at: now - 86500 }], now);
    assert.deepEqual(groups.map(g => [g.label, g.entries.length]), [['Today', 2], ['Yesterday', 2]]);
  });

  check('a target becomes canonical navigation from known string keys only', () => {
    assert.deepEqual(M.navigationFor({ tab: 'botsShell', agentId: 'a1', sessionId: 's1', messageId: 'm9', extra: 'x', __proto__: { y: 1 } }),
      { tab: 'botsShell', agentId: 'a1', sessionId: 's1', messageId: 'm9' }, 'exact chat and message preserved, nothing else');
    assert.deepEqual(M.navigationFor({ agentId: 'a1' }), { tab: 'botsShell', agentId: 'a1' });
    assert.deepEqual(M.navigationFor({ agentId: 'a1' }, 'inbox'), { tab: 'botsShell', agentId: 'a1', attention: 'inbox' });
    assert.equal(M.navigationFor({ tab: 'botsShell' }), null, 'no bot and no conversation is nowhere to go');
    assert.equal(M.navigationFor({ agentId: 5, sessionId: {} }), null);
    assert.equal(M.navigationFor(null), null);
    assert.equal(M.navigationFor('s1'), null);
  });

  check('question answers are complete or refused', () => {
    const questions = [{ question: 'Which slot?', options: [{ label: 'Tue' }] }, { question: 'Which days?', multiSelect: true, options: [] }];
    assert.deepEqual(M.buildAnswers(questions, { 'Which slot?': 'Tue' }), { error: 'Answer every question first.' });
    assert.deepEqual(M.buildAnswers(questions, { 'Which slot?': '  ', 'Which days?': ['Mon'] }), { error: 'Answer every question first.' });
    assert.deepEqual(M.buildAnswers(questions, { 'Which slot?': ' Tue ', 'Which days?': ['Mon', ' Wed ', ''] }),
      { answers: { 'Which slot?': 'Tue', 'Which days?': ['Mon', 'Wed'] } });
    assert.deepEqual(M.buildAnswers(questions, { 'Which slot?': 'Tue', 'Which days?': [] }), { error: 'Answer every question first.' });
  });

  check('actions come from the row, and nothing else', () => {
    assert.equal(M.hasAction({ actions: ['reply', 'close'] }, 'close'), true);
    assert.equal(M.hasAction({ actions: ['reply'] }, 'approve'), false);
    assert.equal(M.hasAction({}, 'reply'), false);
    assert.equal(M.hasAction(null, 'reply'), false);
  });

  check('activity lines say where they came from, and flag failures', () => {
    const run = M.entryLine({ source: 'kairos-run-timeline', data: { kind: 'tool', name: 'run_command', ok: false, detail: 'exit 1' } });
    assert.deepEqual(run, { title: 'run_command', detail: 'exit 1', tone: 'bad', source: 'Run timeline' });
    const runtime = M.entryLine({ source: 'kairos-runtime', data: { type: 'turn.completed', status: 'done' } });
    assert.deepEqual([runtime.title, runtime.tone, runtime.source], ['turn.completed', 'ok', 'Runtime event']);
    assert.equal(M.entryLine({ source: 'kairos-runtime', data: { type: 'runtime.error' } }).tone, 'bad');
    assert.equal(M.entryLine({}).title, 'Event');
    assert.ok(!Object.values(M.SOURCE_LABELS).some(label => /provider|native|trace/i.test(label)), 'no row is labelled as a provider trace');
  });

  check("a report's lines stay apart when the Inbox gives them one line", () => {
    const body = '6 images made\n- Saved to Story tiles\n\n* 1 skipped: no source photo';
    assert.deepEqual(M.reportLines(body), ['6 images made', 'Saved to Story tiles', '1 skipped: no source photo']);
    assert.equal(M.reportOneLine({ body, snippet: '6 images made - Saved' }), '6 images made · Saved to Story tiles · 1 skipped: no source photo');
    assert.equal(M.reportOneLine({ body: 'All done.\nNothing failed' }), 'All done. Nothing failed', 'a finished sentence needs no mark');
    assert.equal(M.reportOneLine({ snippet: 'Only the short words' }), 'Only the short words');
    assert.equal(M.reportOneLine({}), '');
    const long = M.reportOneLine({ body: 'word '.repeat(200) }); assert.ok(long.length <= 240 && long.endsWith('…'));
  });

  check('every kind has a plain label and none uses an em-dash', () => {
    for (const kind of ['question', 'approval', 'review', 'report', 'done', 'turn-failed', 'routine-failed', 'routine-deferred', 'incident', 'sign-in', 'delegation-settled', 'mention', 'spend', 'brief']) {
      assert.ok(M.KIND_LABELS[kind], kind);
    }
    assert.equal(M.kindLabel('unheard-of'), 'Update');
    for (const label of [...Object.values(M.KIND_LABELS), ...Object.values(M.ACTION_LABELS)]) assert.ok(!/[–—]/.test(label), label);
  });

  console.log(`Bots attention model: ${passed.length} checks passed.`);
})().catch(error => { console.error(error); process.exit(1); });
