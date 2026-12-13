// The sidebar's Recent list rules (static/js/sidebarRecent.js), without Electron:
//   node scripts/test_sidebar_recent.cjs
//   - the window is today and the two calendar days before it, from local midnight, in several time zones,
//     across a daylight-saving change, and at one second either side of midnight
//   - newest first by last activity; working chats are left to Active; a clock a little ahead still counts
//   - families stay whole and in their nesting order, ordered by their newest chat; only a first family past the cap is cut
//   - nothing recent gives an empty list; the window moves on at the next local midnight
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

(async () => {
  const saved = new Map();
  global.localStorage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
  global.document = new EventTarget();
  global.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  global.CustomEvent = class extends Event { constructor(name) { super(name); } };
  const R = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'sidebarRecent.js')).href);
  const T = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'chatFamilyTree.js')).href);

  const sec = date => date.getTime() / 1000;
  const chat = (id, at, extra = {}) => ({ id, title: id, updated_at: sec(at), created_at: sec(at), parent_id: null, ...extra });
  const ids = out => out.entries.map(e => e.session.id);

  // Each zone's offset in December, to prove the zone really changed (Lord Howe is on its half-hour summer time).
  const OFFSETS = { 'America/New_York': 300, 'Asia/Tokyo': -540, 'Australia/Lord_Howe': -660, UTC: 0, 'Pacific/Kiritimati': -840 };
  for (const [zone, offset] of Object.entries(OFFSETS)) {
    process.env.TZ = zone;   // Node reads the zone again when TZ changes
    assert.equal(new Date(2026, 11, 9).getTimezoneOffset(), offset, `${zone} is in force`);
    check(`${zone}: the window starts at local midnight two days back`, () => {
      const now = new Date(2026, 11, 9, 15, 30);
      assert.equal(R.recentSince(now), sec(new Date(2026, 11, 7, 0, 0, 0)));
      const sessions = [
        chat('today', new Date(2026, 11, 9, 0, 0, 0)),
        chat('yesterday', new Date(2026, 11, 8, 23, 59, 59)),
        chat('first-second', new Date(2026, 11, 7, 0, 0, 0)),
        chat('last-second-before', new Date(2026, 11, 6, 23, 59, 59)),
        chat('last-week', new Date(2026, 11, 1, 12)),
      ];
      assert.deepEqual(ids(R.recentChats(sessions, { now })), ['today', 'yesterday', 'first-second']);
    });
    check(`${zone}: one second either side of midnight`, () => {
      const sessions = [chat('three-days-back', new Date(2026, 11, 6, 9))];
      // 23:59:59 on the 8th: the 6th is still the third day.
      assert.deepEqual(ids(R.recentChats(sessions, { now: new Date(2026, 11, 8, 23, 59, 59) })), ['three-days-back']);
      // 00:00:00 on the 9th: it has dropped off.
      assert.deepEqual(ids(R.recentChats(sessions, { now: new Date(2026, 11, 9, 0, 0, 0) })), []);
      assert.equal(R.nextMidnight(new Date(2026, 11, 8, 23, 59, 59)).getTime(), new Date(2026, 11, 9).getTime());
    });
  }

  process.env.TZ = 'America/New_York';
  check('a daylight-saving change does not move the line (US clocks fall back on 2026-11-01)', () => {
    const now = new Date(2026, 10, 2, 0, 30);   // 00:30 on Nov 2; 72 hours back would be 23:30 on Oct 29
    assert.equal(R.recentSince(now), sec(new Date(2026, 9, 31, 0, 0, 0)));
    const sessions = [chat('oct-31-early', new Date(2026, 9, 31, 0, 10)), chat('oct-30-late', new Date(2026, 9, 30, 23, 50))];
    assert.deepEqual(ids(R.recentChats(sessions, { now })), ['oct-31-early']);
    // Spring forward (2026-03-08): 23 hours in the day, the line is still midnight.
    assert.equal(R.recentSince(new Date(2026, 2, 9, 12)), sec(new Date(2026, 2, 7, 0, 0, 0)));
  });

  process.env.TZ = 'UTC';
  const now = new Date(2026, 11, 9, 12);
  check('newest first; working chats left to Active; a stamp a little ahead still counts; no stamp is never recent', () => {
    const sessions = [chat('a', new Date(2026, 11, 7, 8)), chat('b', new Date(2026, 11, 9, 11)), chat('c', new Date(2026, 11, 8, 8)),
      chat('ahead', new Date(2026, 11, 9, 12, 5)), chat('busy', new Date(2026, 11, 9, 11, 30)), { id: 'nostamp', title: 'x' }];
    const out = R.recentChats(sessions, { now, running: new Set(['busy']) });
    assert.deepEqual(ids(out), ['ahead', 'b', 'c', 'a']);
    assert.equal(out.total, 4);
    assert.equal(out.more, 0);
  });
  check('nothing in the window is an empty list', () => {
    const out = R.recentChats([chat('old', new Date(2026, 10, 1))], { now });
    assert.deepEqual(out, { entries: [], total: 0, more: 0 });
    assert.deepEqual(R.recentChats(null, { now }), { entries: [], total: 0, more: 0 });
  });
  check('a family keeps its nesting, comes in at its newest chat; only a first family bigger than the cap is cut', () => {
    const sessions = [
      chat('solo-new', new Date(2026, 11, 9, 10)),
      chat('parent', new Date(2026, 11, 7, 9), { created_at: 1 }),
      chat('kid-b', new Date(2026, 11, 8, 9), { parent_id: 'parent', created_at: 3 }),
      chat('kid-a', new Date(2026, 11, 9, 11), { parent_id: 'parent', created_at: 2 }),   // the family's newest chat
      chat('grandkid', new Date(2026, 11, 8, 10), { parent_id: 'kid-a', created_at: 4 }),
      chat('orphan', new Date(2026, 11, 8, 12), { parent_id: 'gone' }),   // its parent is not recent: it stands on its own
    ];
    const out = R.recentChats(sessions, { now, folded: new Set() });
    assert.deepEqual(ids(out), ['parent', 'kid-a', 'grandkid', 'kid-b', 'solo-new', 'orphan']);
    assert.deepEqual(out.entries.map(e => e.level), [1, 2, 3, 2, 1, 1]);
    // Cap of 3 rows: a first family bigger than the cap (4 rows) is cut at it, and the rest are counted for Chats.
    const capped = R.recentChats(sessions, { now, rows: 3, folded: new Set() });
    assert.deepEqual(ids(capped), ['parent', 'kid-a', 'grandkid']);
    assert.equal(capped.more, 3);
    // Folded, the family takes one row, so the next chats fit.
    const folded = R.recentChats(sessions, { now, rows: 3, folded: new Set(['parent']) });
    assert.deepEqual(ids(folded), ['parent', 'kid-a', 'grandkid', 'kid-b', 'solo-new', 'orphan']);
    assert.deepEqual(folded.entries.filter(e => !e.hidden).map(e => e.session.id), ['parent', 'solo-new', 'orphan']);
    assert.equal(folded.more, 0);
  });
  check(`the cap is ${R.RECENT_ROWS} rows; the rest are counted for the link to Chats`, () => {
    const sessions = Array.from({ length: 12 }, (_, i) => chat(`c${i}`, new Date(2026, 11, 9, 11, 59 - i)));
    const out = R.recentChats(sessions, { now });
    assert.equal(out.entries.length, R.RECENT_ROWS);
    assert.equal(out.more, 12 - R.RECENT_ROWS);
    assert.equal(out.total, 12);
    assert.equal(R.RECENT_DAYS, 3);
  });
  check('a family that would run past the cap waits for Chats (order is never skipped)', () => {
    const sessions = [...Array.from({ length: 7 }, (_, i) => chat(`s${i}`, new Date(2026, 11, 9, 11, 50 - i))),
      chat('p', new Date(2026, 11, 9, 9), { created_at: 1 }), chat('k', new Date(2026, 11, 9, 9, 1), { parent_id: 'p', created_at: 2 }),
      chat('later', new Date(2026, 11, 9, 8))];
    const out = R.recentChats(sessions, { now, folded: new Set() });
    assert.deepEqual(ids(out), ['s0', 's1', 's2', 's3', 's4', 's5', 's6']);
    assert.equal(out.more, 3);
  });
  check('the same order the other chat lists use for a family', () => {
    const sessions = [chat('p', new Date(2026, 11, 9, 9), { created_at: 1 }), chat('k2', new Date(2026, 11, 9, 10), { parent_id: 'p', created_at: 3 }),
      chat('k1', new Date(2026, 11, 9, 8), { parent_id: 'p', created_at: 2 })];
    assert.deepEqual(ids(R.recentChats(sessions, { now, folded: new Set() })), T.familyOrder(sessions, new Set()).map(e => e.session.id));
  });

  console.log(`PASS: sidebar Recent (${passed.length} checks)`);
})().catch(error => { console.error(error); process.exit(1); });
