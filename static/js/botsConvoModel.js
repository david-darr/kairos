// A bot's conversations on the 2.4.0 pages, the rules with no DOM (F102; tested by scripts/test_bots_convo_model.cjs): which rows
// its Conversations menu shows and in what groups, and what a person can do to one conversation or folder. The calls behind the
// verbs are botsThreadMenu.js botsThreadApi, the same routes the 2.3 sidebar used; botsConvoActions.js draws the menus.
import { SNOOZE_CHOICES } from './botsThreadMenu.js';
import { threadAttention } from './botsSidebarModel.js';

const list = value => (Array.isArray(value) ? value : []);
const number = value => (Number.isFinite(Number(value)) ? Number(value) : 0);
export const isSnoozed = (row, now = Date.now() / 1000) => row?.thread?.snoozed_until === 0 || number(row?.thread?.snoozed_until) > now;

// GET /api/agents/{id}/threads?include_archived=1 answers { main_id, threads }; an archived one has thread.archived_at. A snoozed
// conversation leaves the list, as in the 2.3 sidebar, unless it is open, pinned, or has something waiting.
export function splitConversations(body, { currentId = '', now = Date.now() / 1000 } = {}) {
  const rows = list(body?.threads), out = { mainId: String(body?.main_id || ''), live: [], snoozed: [], archived: [] };
  for (const row of rows) {
    if (row.thread?.archived_at) out.archived.push(row);
    else if (isSnoozed(row, now) && row.id !== currentId && !row.thread?.pinned && threadAttention(row) >= 4) out.snoozed.push(row);
    else out.live.push(row);
  }
  out.live.sort((a, b) => Number(!!b.thread?.pinned) - Number(!!a.thread?.pinned));   // pinned first; else the server's order
  return out;
}

export const orderedFolders = folders => list(folders).slice().sort((a, b) => number(a.order) - number(b.order) || String(a.id).localeCompare(String(b.id)));
export const folderName = folder => `${folder.emoji ? `${folder.emoji} ` : ''}${folder.name}`;
// The rows outside any folder, then each folder that holds one, in the person's order.
export function groupConversations(rows, folders) {
  const known = orderedFolders(folders), ids = new Set(known.map(folder => folder.id));
  return { loose: list(rows).filter(row => !ids.has(row.thread?.folder_id)),
    folders: known.map(folder => ({ folder, rows: list(rows).filter(row => row.thread?.folder_id === folder.id) })).filter(group => group.rows.length) };
}

// What a person can do to one conversation. Snooze and Move to folder open a menu of their own (`handlers.openSnooze`, `openMove`).
export function conversationItems({ row, main = false, now, handlers = {} }) {
  const thread = row.thread || {}, call = name => () => handlers[name]?.(row);
  return [
    { heading: row.title || 'Untitled' },
    { label: 'Rename', iconName: 'pencil', onSelect: call('rename') },
    { label: thread.pinned ? 'Unpin' : 'Pin', iconName: 'pin', onSelect: call('pin') },
    { label: thread.unread ? 'Mark as read' : 'Mark as unread', iconName: 'check', onSelect: call('unread') },
    isSnoozed(row, now) ? { label: 'Stop snoozing', iconName: 'clock', onSelect: () => handlers.snooze?.(row, 'stop') }
      : { label: 'Snooze', iconName: 'clock', endIcon: 'chevron-right', onSelect: call('openSnooze') },
    { label: 'Move to folder', iconName: 'folder', endIcon: 'chevron-right', onSelect: call('openMove') },
    { label: 'Copy link', iconName: 'copy', onSelect: call('copyLink') },
    ...(main ? [] : [{ label: 'Make main conversation', iconName: 'zap', onSelect: call('makeMain') }]),
    { separator: true },
    ...(main ? [{ note: 'The main conversation cannot be archived or deleted. Make another one main first.' }]
      : [{ label: 'Archive', iconName: 'archive', onSelect: call('archive') }, { label: 'Delete', iconName: 'trash-2', danger: true, onSelect: call('remove') }]),
  ];
}
export const snoozeItems = (row, handlers = {}) => [{ heading: 'Snooze' },
  ...SNOOZE_CHOICES.map(([kind, label]) => ({ label, iconName: 'clock', onSelect: () => handlers.snooze?.(row, kind) }))];
export const moveItems = (row, folders, handlers = {}) => {
  const known = orderedFolders(folders), here = known.some(folder => folder.id === row.thread?.folder_id) ? row.thread.folder_id : null;
  return [{ heading: 'Move to folder' }, { label: 'No folder', checked: here === null, onSelect: () => handlers.move?.(row, null) },
    ...known.map(folder => ({ label: folderName(folder), checked: here === folder.id, onSelect: () => handlers.move?.(row, folder.id) })),
    { separator: true }, { label: 'New folder', iconName: 'folder-plus', onSelect: () => handlers.moveToNew?.(row) }];
};
// The bot's folders: New folder, and each one to its own actions (botsThreadMenu.js folderMenuItems).
export const foldersItems = (folders, handlers = {}) => {
  const known = orderedFolders(folders);
  return [{ heading: 'Folders' }, ...known.map((folder, index) => ({ label: folderName(folder), iconName: 'folder', endIcon: 'chevron-right', onSelect: () => handlers.openFolder?.(folder, index, known.length) })),
    ...(known.length ? [{ separator: true }] : []), { label: 'New folder', iconName: 'folder-plus', onSelect: () => handlers.newFolder?.() }];
};
