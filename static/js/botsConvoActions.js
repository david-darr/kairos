// What a person can do to a bot's conversations and folders on the 2.4.0 pages (F102): the menus over botsConvoModel.js, opened from
// the page's Conversations menu ("This conversation", a right-click on any row, "Folders", "Snoozed", "Archived"). The 2.3 sidebar
// had the same verbs; the routes and their checks are the same (botsThreadMenu.js botsThreadApi). `askName` is the one name field,
// also a room's conversation and a new folder from the Bots list.
import { openMenu } from './botsUi.js';
import { botsThreadApi, folderMenuItems, movedFolderIds, copyableLink } from './botsThreadMenu.js';
import { conversationItems, snoozeItems, moveItems, foldersItems, orderedFolders } from './botsConvoModel.js';

const LOOK = { className: 'bl-menu bv-menu' };
const appApi = async (path, init = {}) => (await import('./api.js')).api(path, { ...init, toast: false });
const say = async (text, kind = 'error') => (await import('./api.js')).toast(text, kind);
export const threadApi = botsThreadApi(appApi);
// A menu closes after its row was pressed, so what a row opens comes one turn later.
const next = run => setTimeout(run, 0);

// One name in a small dialog (the rooms' own). `save(text)` may refuse: the reason shows and the field stays.
export async function askName({ title, label, value = '', action = 'Save', opener, save }) {
  const [{ roomDialog }, { h, Button }] = await Promise.all([import('./botsRoomPanel.js'), import('./botsUi.js')]);
  const dialog = roomDialog(title, opener);
  const field = h('input', { type: 'text', maxlength: '100', 'aria-label': label, autocomplete: 'off' }); field.value = value;
  const error = h('p', { role: 'alert', hidden: true });
  let busy = false;
  const commit = async () => {
    const text = field.value.trim();
    if (busy || !text) return;
    if (text === value) { dialog.close(); return; }
    busy = true;
    try { await save(text); dialog.close(); }
    catch (problem) { error.hidden = false; error.textContent = problem?.message || 'That did not work.'; busy = false; }
  };
  dialog.content.append(h('form', { class: 'bots-name-form', onsubmit: event => { event.preventDefault(); commit(); } }, [
    h('label', {}, [label, field]), error, Button({ label: action, variant: 'primary', onClick: commit })]));
  field.focus(); field.select();
  return dialog;
}
export const askFolderName = ({ agentId, opener, done }) => askName({ title: 'New folder', label: 'Folder name', action: 'Create', opener,
  save: async text => { const folder = await threadApi.addFolder(agentId, text); await done?.(folder); } });

// ctx: { agent(), anchor, folders(), mainId(), changed() -> read again, gone(id) -> the open one went away }
export function convoActions(ctx) {
  const id = () => ctx.agent().id;
  const menu = (items, at = null) => { if (ctx.anchor.isConnected) openMenu(ctx.anchor, items, { ...LOOK, at }); };
  async function run(action, after) {
    try { await action(); } catch (problem) { await say(problem?.message || 'That did not work.'); }
    await (after || ctx.changed)();
    document.dispatchEvent(new CustomEvent('kairos:bots-threads-changed', { detail: { agentId: id() } }));   // a phone's list reads again
  }
  const confirm = async options => (await import('./api.js')).confirmDialog(options);
  const newFolder = done => next(() => askFolderName({ agentId: id(), opener: ctx.anchor, done: folder => run(async () => { await done?.(folder); }) }));
  const row = {
    rename: item => next(() => askName({ title: 'Rename conversation', label: 'Conversation name', value: item.title || '', opener: ctx.anchor,
      save: async text => { await threadApi.rename(id(), item.id, text); await run(async () => {}); } })),
    pin: item => run(() => threadApi.pin(id(), item)),
    unread: item => run(() => threadApi.unread(id(), item)),
    snooze: (item, kind) => run(() => threadApi.snooze(id(), item.id, kind)),
    move: (item, folderId) => run(() => threadApi.move(id(), item.id, folderId)),
    moveToNew: item => newFolder(folder => folder?.id && threadApi.move(id(), item.id, folder.id)),
    openSnooze: item => next(() => menu(snoozeItems(item, row))),
    openMove: item => next(() => menu(moveItems(item, ctx.folders(), row))),
    copyLink: async item => {
      try { await navigator.clipboard.writeText(copyableLink(location.origin, id(), item.id)); await say('Link copied', 'success'); }
      catch { await say('The link could not be copied.'); }
    },
    makeMain: item => run(() => threadApi.makeMain(id(), item.id)),
    archive: item => run(() => threadApi.archive(id(), item.id), () => ctx.gone(item.id)),
    remove: async item => {
      if (!await confirm({ title: `Delete "${item.title || 'this conversation'}"?`, message: 'It goes to Recently deleted for 30 days. A conversation that is working stays.', confirmLabel: 'Delete' })) return;
      await run(async () => { const result = await threadApi.remove(id(), [item.id]); if (result?.busy?.length) await say('A conversation that is working was kept.', 'info'); }, () => ctx.gone(item.id));
    },
  };
  const folder = {
    rename: item => next(() => askName({ title: 'Rename folder', label: 'Folder name', value: item.name, opener: ctx.anchor,
      save: async text => { await threadApi.renameFolder(id(), item.id, text); await run(async () => {}); } })),
    move: (item, offset) => run(() => threadApi.orderFolders(id(), movedFolderIds(orderedFolders(ctx.folders()), item.id, offset))),
    remove: async item => {
      if (await confirm({ title: `Delete ${item.name}?`, message: 'Its conversations stay, outside any folder.', confirmLabel: 'Delete folder' })) await run(() => threadApi.removeFolder(id(), item.id));
    },
  };
  return {
    openRow: (item, at = null) => menu(conversationItems({ row: item, main: item.id === ctx.mainId() || !!item.thread?.main, handlers: row }), at),
    openFolders: () => menu(foldersItems(ctx.folders(), { newFolder: () => newFolder(),
      openFolder: (item, index, count) => next(() => menu([{ heading: item.name }, ...folderMenuItems({ folder: item, index, count, handlers: folder })])) })),
  };
}
