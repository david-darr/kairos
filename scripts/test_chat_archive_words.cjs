// The words and the pure rules of archived chats (static/js/chatArchiveModel.js). No browser.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = name => import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', name)).href);

(async () => {
  const w = await load('chatArchiveModel.js'), c = w;
  const one = (title, extra = {}) => ({ id: title, title, with: 0, schedule: null, ...extra });
  assert.equal(w.archivedLine({ archived: [one('Trip')], waiting: [], skipped: [] }), 'Archived “Trip”');
  assert.equal(w.archivedLine({ archived: [one('Stock check', { schedule: 'weekdays at 8:00' })] }), 'Archived “Stock check”. It still runs weekdays at 8:00.');
  assert.equal(w.archivedLine({ archived: [one('A', { with: 1 }), one('B')], waiting: [{ id: 'c', title: 'C', why: 'working' }] }), 'Archived 3 chats. 1 goes when its reply ends.');
  assert.equal(w.archivedLine({ archived: [], waiting: [{ id: 'c', title: 'C', why: 'needs_you' }] }), '“C” needs you first, then it archives.');
  assert.equal(w.archivedLine({ archived: [one('A')], skipped: [{ id: 'f', why: 'not_a_chat' }] }), 'Archived “A”. 1 was left alone.');
  assert.equal(w.archivedLine({ archived: [], waiting: [], skipped: [{ id: 'f', why: 'gone' }] }), 'Nothing was archived');
  assert.equal(w.restoredLine({ restored: [one('Header', { with: 1, project: 'Orbit launch' })] }), '“Header” and 1 chat are back in Orbit launch.');
  assert.equal(w.restoredLine({ restored: [one('Trip')] }), '“Trip” is back in Chats.');
  assert.equal(w.archivedDetail(one('x', { project: 'Bike shop', schedule: 'weekdays at 8:00' })), 'Bike shop · still runs weekdays 8:00');
  assert.equal(w.archivedDetail(one('x', { with: 2 })), 'No project · with 2 chats');
  assert.equal(w.archivedDetail(one('x', { project: 'Orbit launch', bot: { name: 'Pia' } })), 'Orbit launch · Pia');
  const now = new Date(2026, 11, 22), at = (y, m, d) => new Date(y, m, d, 12) / 1000;
  assert.deepEqual(w.archiveMonths([{ archived_at: at(2026, 11, 2) }, { archived_at: at(2026, 11, 1) }, { archived_at: at(2026, 10, 21) }, { archived_at: at(2025, 10, 3) }], now).map(m => [m.label, m.items.length]), [['December', 2], ['November', 1], ['November 2025', 1]]);
  assert.equal(w.longDate(at(2026, 11, 2), now), '2 December'); assert.equal(w.shortDate(at(2026, 10, 21), now), '21 Nov');

  const items = [one('1', { project_id: 'p', project: 'Orbit' }), one('2'), one('3', { project_id: 'p', project: 'Orbit', schedule: 'every day at 9:00', working: true })];
  assert.deepEqual(c.archiveGroups(items).map(g => [g.name, g.items.length]), [['Orbit', 2], ['No project', 1]]);
  const view = { state: 'preview', reason: 'Quiet', items, left: 0 };
  let m = c.archiveCardModel(view); assert.equal(m.title, 'Archive 3 chats?'); assert.equal(m.sub, 'Quiet'); assert.equal(m.notes.length, 2);
  m = c.archiveCardModel(view, new Set(['3'])); assert.equal(m.title, 'Archive 2 chats?'); assert.equal(m.sub, '1 of 3 left out'); assert.equal(m.notes.length, 0, 'the notes speak of the ticked chats');
  assert.equal(c.archiveCardModel(view, new Set(['1', '2', '3'])).chosen, 0);
  m = c.archiveCardModel({ state: 'applied', items, asked: 3, done: 2, problems: [{ title: 'B', why: 'it was deleted.' }] }); assert.equal(m.title, 'Archived 2 of 3'); assert.equal(m.sub, '1 was left alone'); assert.equal(m.notes[0].text, 'B: it was deleted.');
  m = c.archiveCardModel({ state: 'applied', items, asked: 3, done: 3, waiting: 1, at_full: true, by: 'Kip', reason: 'Quiet' }); assert.equal(m.title, 'Kip archived 3 chats'); assert.equal(m.sub, '1 goes when its reply ends');
  m = c.archiveCardModel({ state: 'undone', items, back: 2, missing: [{ title: 'B' }] }); assert.equal(m.title, '2 of 3 are back'); assert.equal(m.sub, 'B was deleted since');
  assert.equal(c.archiveCardModel({ state: 'undone', items, back: 3 }).title, 'All 3 are back');
  assert.equal(c.archiveCardModel(null).title, 'This list is no longer open'); assert.equal(c.archiveCardModel({ state: 'cancelled', items }).title, 'Not archived');
  console.log('archived chats: words and rules OK');
})().catch(error => { console.error(error); process.exit(1); });
