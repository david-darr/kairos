// A bot's conversations on the 2.4.0 pages (F102), the rules in plain Node: static/js/botsConvoModel.js and the readings beside it.
// Run: node scripts/test_bots_convo_model.cjs. The menus are opened and pressed in scripts/bots-kept24-checks.cjs.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
// The model's imports reach phone-only helpers that read matchMedia at load; there is no window here.
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
const load = file => import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', file)).href);
const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };
const NOW = 1000000;
const row = (id, thread = {}, extra = {}) => ({ id, title: id, agent_id: 'b', message_count: 2, thread: { main: false, pinned: false, unread: false, ...thread }, ...extra });

(async () => {
  const M = await load('botsConvoModel.js');
  const { botContextReading } = await load('botsChatModel.js');

  check('the archived ones are read from { main_id, threads } and by archived_at', () => {
    const split = M.splitConversations({ main_id: 'a', threads: [row('a', { main: true }), row('old', { archived_at: 5 }), row('b')] }, { now: NOW });
    assert.equal(split.mainId, 'a');
    assert.deepEqual(split.archived.map(r => r.id), ['old']);
    assert.deepEqual(split.live.map(r => r.id), ['a', 'b'], 'an archived one is not in the open list');
    assert.deepEqual(M.splitConversations(null), { mainId: '', live: [], snoozed: [], archived: [] });
  });
  check('a snoozed one leaves the list, unless it is open or pinned; one whose time came is back', () => {
    const threads = [row('x', { snoozed_until: NOW + 60 }), row('y', { snoozed_until: 0 }), row('z', { snoozed_until: NOW - 60 }), row('p', { snoozed_until: NOW + 60, pinned: true })];
    const split = M.splitConversations({ threads }, { now: NOW });
    assert.deepEqual(split.snoozed.map(r => r.id), ['x', 'y']);
    assert.deepEqual(split.live.map(r => r.id), ['p', 'z'], 'pinned first');
    assert.deepEqual(M.splitConversations({ threads }, { now: NOW, currentId: 'x' }).snoozed.map(r => r.id), ['y']);
  });
  check('rows stand under their folder, in the person\'s order; an unknown folder is no folder', () => {
    const folders = [{ id: 'f2', name: 'Later', order: 1 }, { id: 'f1', name: 'Launch', emoji: '🚀', order: 0 }, { id: 'f3', name: 'Empty', order: 2 }];
    const groups = M.groupConversations([row('a', { folder_id: 'f2' }), row('b', { folder_id: 'gone' }), row('c', { folder_id: 'f1' })], folders);
    assert.deepEqual(groups.loose.map(r => r.id), ['b']);
    assert.deepEqual(groups.folders.map(g => [M.folderName(g.folder), g.rows.map(r => r.id)]), [['🚀 Launch', ['c']], ['Later', ['a']]]);
  });
  check('every 2.3 verb is on a conversation, and each calls its own handler', () => {
    const calls = [], handlers = new Proxy({}, { get: (_, name) => (...args) => calls.push([name, ...args.slice(1)]) });
    const items = M.conversationItems({ row: row('a'), now: NOW, handlers });
    assert.deepEqual(items.filter(i => i.label).map(i => i.label), ['Rename', 'Pin', 'Mark as unread', 'Snooze', 'Move to folder', 'Copy link', 'Make main conversation', 'Archive', 'Delete']);
    items.forEach(i => i.onSelect?.());
    assert.deepEqual(calls.map(c => c[0]), ['rename', 'pin', 'unread', 'openSnooze', 'openMove', 'copyLink', 'makeMain', 'archive', 'remove']);
    const other = M.conversationItems({ row: row('a', { pinned: true, unread: true, snoozed_until: NOW + 9 }), now: NOW, handlers });
    assert.deepEqual(other.filter(i => i.label).map(i => i.label).slice(1, 4), ['Unpin', 'Mark as read', 'Stop snoozing']);
  });
  check('the main conversation offers no Archive, Delete or Make main, and says why', () => {
    const items = M.conversationItems({ row: row('a'), main: true, now: NOW });
    assert.ok(!items.some(i => ['Archive', 'Delete', 'Make main conversation'].includes(i.label)));
    assert.match(items.at(-1).note, /cannot be archived or deleted/);
  });
  check('snooze, move and folders name every choice', () => {
    const calls = [], handlers = { snooze: (r, kind) => calls.push(kind), move: (r, id) => calls.push(id), moveToNew: () => calls.push('new'), newFolder: () => calls.push('folder'), openFolder: (f, i, n) => calls.push([f.id, i, n]) };
    const folders = [{ id: 'f1', name: 'Launch', order: 0 }];
    for (const items of [M.snoozeItems(row('a'), handlers), M.moveItems(row('a', { folder_id: 'f1' }), folders, handlers), M.foldersItems(folders, handlers)]) items.forEach(i => i.onSelect?.());
    assert.deepEqual(calls, ['activity', 'tonight', 'tomorrow', null, 'f1', 'new', ['f1', 0, 1], 'folder']);
    assert.deepEqual(M.moveItems(row('a', { folder_id: 'f1' }), folders).filter(i => i.checked).map(i => i.label), ['Launch']);
  });
  check('how full a conversation is reads as in Chats: amber from 70%, red from 90%', () => {
    assert.equal(botContextReading(null), null);
    assert.deepEqual([50, 70, 90].map(n => botContextReading(n).level), ['ok', 'warn', 'high']);
    assert.equal(botContextReading(83.6).value, '84%');
  });
  console.log(`PASS: ${passed.length} checks of a bot's conversations.`);
})().catch(error => { console.error(error); process.exit(1); });
