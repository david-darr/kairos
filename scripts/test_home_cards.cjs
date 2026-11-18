// The New chat cards, without Electron: node scripts/test_home_cards.cjs
//   - the packer: 1 to 9 cards at 1, 2 and 3 columns, all one-column cards and mixed with two-column ones; every
//     row is full (six sixths), order is kept, nothing is dropped, and a short last row's cards are equal
//   - card data shaping: model usage rings, the Sunday-first calendar (1 Nov 2026 in the first column, the 30th in
//     the second), the vault, the Kairos tab cards, and what a tab's card may carry (plain data, clamped)
//   - Customize: order helpers (move, place) and the groups
//   - the layout: defaults, the migration from Home's old panels, per-card switches
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = file => import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', file)).href);
const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

(async () => {
  const saved = new Map();
  global.localStorage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
  global.document = new EventTarget();
  global.CustomEvent = class extends Event { constructor(name) { super(name); } };
  const M = await load('homeCardsModel.js');
  const W = await load('calendarWeek.js');
  const L = await load('layout.js');

  const make = (n, sizes = []) => Array.from({ length: n }, (_, i) => ({ id: 'c' + i, size: sizes[i % Math.max(1, sizes.length)] || 's' }));
  const patterns = [['s'], ['m'], ['s', 'm'], ['m', 's', 's'], ['s', 's', 'm'], ['m', 'm', 's'], ['s', 'm', 'm', 's']];
  check('the packer fills every row edge to edge, for 1 to 9 cards at 1, 2 and 3 columns, mixed sizes included', () => {
    for (const columns of [1, 2, 3]) for (const pattern of patterns) for (let n = 1; n <= 9; n++) {
      const cards = make(n, pattern);
      const rows = M.packRows(cards, columns);
      const label = `${n} cards ${pattern} at ${columns} columns`;
      assert.deepEqual(rows.flat().map(item => item.id), cards.map(c => c.id), label + ': order kept, nothing lost');
      for (const row of rows) {
        assert.equal(row.reduce((sum, item) => sum + item.span, 0), M.SIXTHS, label + ': a row is full: ' + JSON.stringify(row));
        assert.ok(row.every(item => Number.isInteger(item.span) && item.span >= 1), label + ': whole spans');
      }
      // A card never shrinks below its own size, and a row of one-column cards that is short shares the gap evenly.
      const unit = M.SIXTHS / columns;
      for (const row of rows) {
        for (const item of row) assert.ok(item.span >= (cards.find(c => c.id === item.id).size === 'm' ? Math.min(M.SIXTHS, unit * 2) : unit), label + ': a card is never narrower than its size');
        const spans = row.map(item => item.span);
        if (row.every(item => cards.find(c => c.id === item.id).size === 's')) assert.ok(Math.max(...spans) - Math.min(...spans) <= (M.SIXTHS % row.length ? 1 : 0), label + ': equal cards share a row evenly: ' + spans);
      }
    }
  });
  check('the board is rows of 3, 2 or 1 equal cards, and short rows stretch', () => {
    const spans = ids => M.packRows(make(ids), 3).map(row => row.map(i => i.span));
    assert.deepEqual(spans(3), [[2, 2, 2]]);
    assert.deepEqual(spans(4), [[2, 2, 2], [6]], 'a lone last card takes the row');
    assert.deepEqual(spans(5), [[2, 2, 2], [3, 3]], 'two last cards halve it');
    assert.deepEqual(M.packRows(make(3, ['m', 's', 's']), 3).map(row => row.map(i => i.span)), [[4, 2], [6]], 'a two-column card beside one, then the last card takes its row');
    assert.deepEqual(M.packRows(make(2, ['m', 'm']), 3).map(row => row.map(i => i.span)), [[6], [6]], 'two wide cards cannot share three columns: each takes a row');
    assert.deepEqual(M.packRows(make(3), 2).map(row => row.map(i => i.span)), [[3, 3], [6]]);
    assert.deepEqual(M.packRows(make(3), 1).map(row => row.map(i => i.span)), [[6], [6], [6]]);
    assert.deepEqual(M.packRows([], 3), []);
    assert.throws(() => M.packRows(make(2), 4), RangeError);
    const board = M.packBoard(make(5));
    assert.deepEqual(board.c4, { 1: 6, 2: 6, 3: 3 }, 'the fifth card: alone on a 2-column board, half of the last row on a 3-column one');
    assert.equal(M.columnsFor(1000), 3); assert.equal(M.columnsFor(620), 2); assert.equal(M.columnsFor(320), 1);
  });

  check('the calendar week starts on Sunday: 1 November 2026 is in the first column, the 30th in the second', () => {
    const november = W.monthGrid(2026, 10);
    assert.equal(W.WEEK_STARTS_ON, 0);
    assert.equal(W.weekColumn(new Date(2026, 10, 1)), 0, '1 Nov 2026 is a Sunday');
    assert.equal(november.lead, 0);
    assert.equal(november.columnOf(1), 0);
    assert.equal(november.columnOf(30), 1, '30 Nov 2026 is a Monday');
    assert.equal(november.weeks, 5);
    assert.equal(november.cells[0], 1); assert.equal(november.cells[29], 30); assert.equal(november.cells[30], null);
    assert.deepEqual(W.WEEKDAY_LETTERS, ['S', 'M', 'T', 'W', 'T', 'F', 'S']);
    assert.equal(W.monthGrid(2026, 9).lead, 4, 'October 2026 starts on a Thursday: four blanks');
    assert.deepEqual([W.weekStart(new Date(2026, 10, 17)).getDate(), W.weekStart(new Date(2026, 10, 15)).getDate(), W.weekStart(new Date(2026, 10, 14)).getDate()], [15, 15, 8], 'weeks begin on Sunday');
    // The card uses the same grid.
    const card = M.calendarModel({ now: new Date(2026, 10, 17, 9, 0), events: [
      { start: '2026-11-01', all_day: true, title: 'First' }, { start: '2026-11-30T10:00:00', title: 'Last' },
      { start: '2026-11-17T18:00:00', title: 'Evening' }, { start: '2026-11-17T20:00:00', title: 'Late', source: 'google' }, { start: '2026-11-17T21:00:00', title: 'Later', source: 'note' }, { start: '2026-11-18', all_day: true, title: 'Tomorrow' }] });
    assert.deepEqual(card.letters, W.WEEKDAY_LETTERS);
    assert.equal(card.cells.findIndex(c => c.day === 1), 0, 'the card puts the 1st in the first column');
    assert.equal(card.cells.findIndex(c => c.day === 30) % 7, 1, 'and the 30th in the second');
    assert.equal(card.cells.findIndex(c => c.day === 30), 29);
    const today = card.cells.find(c => c.today);
    assert.equal(today.day, 17); assert.deepEqual(today.dots, ['green', 'blue']); assert.equal(today.more, 1, 'two dots, then +1'); assert.equal(card.cells[0].dots.length, 1);
    assert.equal(card.month, 'November');
    assert.deepEqual(card.next.map(e => e.title), ['Evening', 'Late'], 'the next two events');
  });

  check('model usage: outer weekly, inner 5-hour, and a model without them shows what it has', () => {
    const now = Date.UTC(2026, 10, 17, 12);
    const models = [
      { id: 'a', provider: 'claude', name: 'Claude', mark: 'claude', kind: 'claude_cli', status: 'ok', quota: { provider: 'claude', status: 'ok', windows: [{ name: '5-hour', used_percent: 34, resets_at: (now + 2 * 3600e3) / 1000 }, { name: 'Weekly', used_percent: 61, resets_at: (now + 4 * 86400e3) / 1000 }] }, recorded: {} },
      { id: 'b', provider: 'codex', name: 'Codex', mark: 'openai', kind: 'codex_cli', status: 'ok', quota: { provider: 'codex', status: 'ok', windows: [{ name: 'Weekly', used_percent: 9 }] }, recorded: {} },
      { id: 'c', provider: null, name: 'Local', mark: 'ollama', kind: 'local', status: 'connected', quota: null, recorded: { week_tokens: 1200000, today_tokens: 3000 } },
      { id: 'd', provider: 'antigravity', name: 'Antigravity', mark: 'gemini', kind: 'x', status: 'needs_sign_in', quota: { provider: 'antigravity', status: 'needs_sign_in', windows: [] }, recorded: {} },
    ];
    const rows = M.usageRows(models, now, 'en-US');
    assert.equal(rows.length, 4);
    assert.deepEqual([rows[0].week, rows[0].hour], [0.61, 0.34]);
    assert.match(rows[0].lines[0].text, /^5-hour 34% · resets /); assert.match(rows[0].lines[1].text, /^Weekly 61% · resets Sat$|^Weekly 61% · resets /);
    assert.equal(rows[0].aria, 'Claude: weekly 61 percent, 5-hour 34 percent');
    assert.deepEqual([rows[1].week, rows[1].hour], [0.09, null], 'a model with only a weekly figure');
    assert.deepEqual(rows[1].lines.map(l => l.text), ['Weekly 9%']);
    assert.match(rows[2].lines[0].text, /1\.2M tokens this week/, 'no windows: what Kairos counted');
    assert.equal(rows[3].lines[0].text, 'Sign in to Antigravity to see usage.');
    assert.equal(M.ringDash(33, 0.5), `${(Math.PI * 33).toFixed(1)} ${(2 * Math.PI * 33).toFixed(1)}`);
    assert.equal(M.ringDash(23, 5), M.ringDash(23, 1), 'a ring never overfills');
    assert.equal(M.resetShort(now + 4 * 86400e3, now, 'en-US'), 'Sat');
    assert.equal(M.resetShort(now + 30 * 86400e3, now, 'en-US'), 'Dec 17');
    assert.equal(M.resetShort(now - 1, now), 'now');
  });

  check('the vault card counts notes and folders, draws only real links, and lists three recent notes', () => {
    const nodes = [{ id: '', type: 'folder' }, { id: 'A', type: 'folder' }, ...['a', 'b', 'c', 'd'].map((n, i) => ({ id: n + '.md', name: n + '.md', type: 'note', mtime: i }))];
    const edges = [{ source: 'a.md', target: 'b.md', kind: 'link' }, { source: 'b.md', target: 'c.md', kind: 'link' }, { source: '', target: 'a.md', kind: 'contains' }];
    const v = M.vaultModel({ nodes, edges });
    assert.deepEqual([v.notes, v.folders], [4, 2]);
    assert.deepEqual(v.recent.map(n => n.name), ['d', 'c', 'b']);
    assert.equal(v.lines.length, 2, 'two links, two lines'); assert.equal(v.points.length, 3);
    assert.equal(M.vaultModel(null), null);
    assert.equal(M.vaultModel({ nodes: [], edges: [] }).lines.length, 0);
  });

  check('the Kairos tab cards shape their data and are left out when the source is empty', () => {
    const now = Date.parse('2026-11-17T12:00:00Z');
    const view = M.overviewCards({
      notes: { open: 46, overdue: 1, due_today: 2, items: [{ title: 'Send it', tone: 'danger' }] },
      library: { total: 9, new_week: 2, items: [{ title: 'Q4 plan', kind: 'PDF' }, { title: 'Budget', kind: 'DOC' }] },
      mail: { flagged: 5, accounts: 2, items: [{ from: '"Pete Barnes" <pete@example.test>', date: '2026-11-17T09:00:00Z' }, { from: 'Google Payments', date: 'x' }] },
      automations: { runs_today: 1, items: [{ name: 'Brief', state: 'next', when: '2026-11-17T13:00:00Z' }, { name: 'Mail', state: 'failed', when: null }] },
    }, now);
    assert.deepEqual([view.notes.badge, view.notes.figure, view.notes.caption], ['3 due', '46', 'open · 1 overdue']);
    assert.equal(view.library.badge, '2 new this week'); assert.deepEqual(view.library.tiles, ['PDF', 'DOC']);
    assert.deepEqual(view.mail.items.map(i => i.text), ['Pete Barnes', 'Google Payments']); assert.equal(view.mail.items[0].age, '3h'); assert.equal(view.mail.badge, '2 accounts');
    assert.equal(view.tasks.badge, '1 run today'); assert.equal(view.tasks.items[1].meta, 'failed');
    assert.deepEqual(Object.keys(M.overviewCards({})), [], 'no data, no cards');
    assert.deepEqual(Object.keys(M.overviewCards({ mail: { flagged: 0, accounts: 1, items: [] } })), ['mail']);
  });

  check('a tab\'s card is plain data: five kinds, clamped, nothing else gets through', () => {
    const base = { id: 'tab:x:y', title: 'T', slug: 'x', tab_name: 'X' };
    assert.equal(M.customCardView(null), null); assert.equal(M.customCardView({ ...base, kind: 'html', html: '<b>' }), null);
    assert.deepEqual(M.customCardView({ ...base, kind: 'stat', value: 3, label: 'open', detail: 'd', onclick: 'x()' }), { id: 'tab:x:y', title: 'T', size: 's', slug: 'x', tab: 'X', detail: 'd', kind: 'stat', value: '3', label: 'open' });
    assert.equal(M.customCardView({ ...base, kind: 'progress', value: 5, total: 2, label: 'l' }).fraction, 1);
    assert.equal(M.customCardView({ ...base, kind: 'progress', value: 1, total: 0, label: 'l' }).total, 1);
    const list = M.customCardView({ ...base, kind: 'list', rows: Array.from({ length: 9 }, (_, i) => ({ title: 'r' + i, tone: i ? 'weird' : 'danger' })) });
    assert.equal(list.rows.length, 5); assert.deepEqual([list.rows[0].tone, list.rows[1].tone], ['danger', 'default']);
    const figures = M.customCardView({ ...base, kind: 'figures', figures: [{ value: 14, label: 'applied' }, { value: 1, label: 'offer', tone: 'ok' }, ...Array(5).fill({ value: 0, label: 'x' })] });
    assert.equal(figures.figures.length, 4); assert.equal(figures.figures[1].tone, 'ok');
    assert.equal(M.customCardView({ ...base, kind: 'tiles', size: 'm', tiles: [{ title: 'a'.repeat(99), badge: 'Rendering', tone: 'ok' }] }).size, 'm');
    assert.equal(M.customCardView({ ...base, kind: 'tiles', tiles: [{ title: 'a'.repeat(99) }] }).tiles[0].title.length, 24);
    // Text stays text: the view carries strings, never nodes, and the drawer of markup is closed.
    const hostile = M.customCardView({ ...base, title: '<img src=x onerror=1>', kind: 'stat', value: '<b>1</b>', label: '<script>' });
    assert.equal(hostile.title, '<img src=x onerror=1>'); assert.equal(typeof hostile.value, 'string');
  });

  check('Customize: groups, move and place', () => {
    const order = ['usage', 'calendar', 'vault', 'notes', 'library', 'mail', 'tasks', 'tab:crm:a', 'tab:me:b'];
    const hidden = ['notes', 'library', 'mail', 'tasks', 'tab:crm:a', 'tab:me:b'];
    const groups = M.customizeGroups({ order, hidden, tabCards: [{ id: 'tab:crm:a', title: 'Follow-ups', tab_name: 'CRM', shipped: true }, { id: 'tab:me:b', title: 'Job Tracker', tab_name: 'Job Tracker', shipped: false }] });
    assert.deepEqual(groups.map(g => g.title), ['Built in', 'Kairos tabs', 'Your tabs']);
    assert.deepEqual(groups[1].items.map(i => i.name), ['Notes', 'Library', 'Mail', 'Automations', 'Follow-ups']);
    assert.deepEqual(groups[0].items.map(i => i.on), [true, true, true]); assert.equal(groups[2].items[0].on, false);
    assert.deepEqual(M.customizeGroups({ order, hidden, tabCards: [] }).map(g => g.title), ['Built in', 'Kairos tabs'], 'no tab cards, no Your tabs group');
    assert.deepEqual(M.moveCard(order, hidden, 'calendar', -1).slice(0, 3), ['calendar', 'usage', 'vault']);
    assert.deepEqual(M.moveCard(order, hidden, 'vault', 1), order, 'the last shown card cannot go down');
    assert.deepEqual(M.moveCard(order, hidden, 'usage', -1), order);
    assert.deepEqual(M.moveCard(order, hidden, 'notes', -1), order, 'a card that is off does not move');
    assert.deepEqual(M.placeCard(order, hidden, 'tab:me:b', 1).slice(0, 4), ['usage', 'tab:me:b', 'calendar', 'vault']);
    assert.deepEqual(M.placeCard(order, hidden, 'usage', 9).slice(0, 3), ['calendar', 'vault', 'usage'], 'past the end puts it last among the shown');
    assert.equal(new Set(M.placeCard(order, hidden, 'vault', 0)).size, order.length, 'a card is never duplicated');
    assert.deepEqual(M.boardCards({ order, hidden, available: id => id !== 'calendar' }), ['usage', 'vault'], 'off cards and cards without data stay off the board');
  });

  check('the layout: the first three cards start on, the rest off; Home\'s old panels migrate', () => {
    L.initLayout('alice');
    assert.deepEqual(L.homeLayout(), { order: ['usage', 'calendar', 'vault', 'notes', 'library', 'mail', 'tasks'], hidden: ['notes', 'library', 'mail', 'tasks'] });
    assert.equal(L.HOME_SECTIONS.find(s => s.id === 'tasks').label, 'Automations', 'the Automations card keeps the tab id');
    assert.deepEqual(M.CARD_DEFS.map(d => d.id), L.HOME_SECTIONS.map(s => s.id));
    saved.set('kairos:layout:v1:old', JSON.stringify({ home: ['stats', 'chats', 'models', 'agents', 'schedule', 'tab:crm:follow-ups'], hiddenHome: ['models', 'needs', 'working', 'tab:crm:follow-ups'] }));
    L.initLayout('old');
    const migrated = L.homeLayout();
    assert.deepEqual(migrated.order, ['usage', 'calendar', 'tab:crm:follow-ups', 'vault', 'notes', 'library', 'mail', 'tasks'], 'Models and Upcoming become Model usage and Calendar, their place kept; old panels go');
    assert.deepEqual(migrated.hidden, ['usage', 'tab:crm:follow-ups', 'notes', 'library', 'mail', 'tasks'], 'a hidden Models stays hidden; new cards take their defaults; Vault shows');
    L.initLayout('alice');
    const next = L.getLayout(); next.hiddenHome = ['library', 'mail', 'tasks']; next.home = ['notes', ...next.home.filter(id => id !== 'notes')];
    L.saveLayout(next);
    L.initLayout('alice');
    assert.deepEqual(L.homeLayout().hidden, ['library', 'mail', 'tasks'], 'switching Notes on persists per account');
    assert.equal(L.homeLayout().order[0], 'notes');
    L.initLayout('bob');
    assert.deepEqual(L.homeLayout().hidden, ['notes', 'library', 'mail', 'tasks'], 'another account has its own cards');
    L.setHomeCards([{ id: 'tab:me:b', title: 'Job Tracker', tab_name: 'Job Tracker', slug: 'me', shipped: false, tab_icon: '<svg onload=1>' }]);
    assert.ok(L.homeLayout().hidden.includes('tab:me:b'), 'a new tab card starts off');
    assert.equal(L.knownHomeCards()[0].tab_icon, undefined, 'a tab\'s icon markup is never kept');
    L.resetHomeLayout();
    assert.deepEqual(L.homeLayout().hidden, ['notes', 'library', 'mail', 'tasks', 'tab:me:b']);
  });

  console.log(`PASS: ${passed.length} checks: ${passed.join('; ')}`);
})().catch(error => { console.error(error); process.exit(1); });
