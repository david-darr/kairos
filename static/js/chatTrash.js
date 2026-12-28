// Recently deleted chats (Chat Trash UI, 2026-12-06; core/chat_trash.py, routes/chat_trash_routes.py). Deleting a chat moves it, and
// the chats that went with it, here for 30 days. This is the one list every chat surface shows: the desktop history popout
// (chatHistoryPopout.js), the chat drawer on a phone (views/chat.js) and the phone's History page (mobileHistory.js). It
// looks and behaves like the Makes list (makesGallery.js): a quiet "Recently deleted" button that appears only when there
// is something in it and swaps the chat list for the trash list, each chat with when it was deleted and its days left,
// Restore (no prompt: it undoes a delete) and Delete forever (the desktop shell's own prompt says it cannot be undone).
//
// Only the head of what went together is listed, with "with N other chats" for the rest. A bot's conversation says which bot.
// Delete forever asks /api/chat-trash/forever/ask for a one-time code and hands it to the desktop shell (window.jarvis
// .contentTrash, electron/content-trash.js), exactly as a make does; a plain browser has no shell, so it says where to do it.
import { api, apiRecent, el, toast, clearSharedReads } from './api.js';
import { workspaceEmpty as emptyState } from './workspaceParts.js';

const TRASH = '/api/chat-trash';
const DAYS = 30;
export const CHAT_TRASH_EVENT = 'kairos:chat-trash';

/** Tell every open chat list that chats went to, or came back from, Recently deleted. */
export const chatTrashChanged = () => document.dispatchEvent(new CustomEvent(CHAT_TRASH_EVENT));

const ago = t => {
  if (!t) return '';
  const s = Date.now() / 1000 - t;
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(t * 1000).toLocaleDateString();   // as Makes: a date after a day
};
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What a delete said and how to say it: one line for the toast after a delete. */
export const trashedLine = (title, count = 1) => count > 1
  ? `"${title}" and ${plural(count - 1, 'other chat')} moved to Recently deleted. You can restore them there for ${DAYS} days.`
  : `"${title}" moved to Recently deleted. You can restore it there for ${DAYS} days.`;

/** The line for what DELETE /api/sessions/{id} answered: a chat with no messages is removed for good, not kept (core/chat_trash.trash). */
export const deletedLine = (title, result) => result?.trashed?.length || !result?.removed?.length
  ? trashedLine(title, result?.trashed?.length || 1)
  : result.removed.length > 1 ? `"${title}" and ${plural(result.removed.length - 1, 'other chat')} deleted. They had no messages, so nothing was kept.` : `"${title}" deleted. It had no messages, so nothing was kept.`;

/** Recently deleted, top level only: the head of each group that went together. Throws when it cannot be read.
 * `recent` reuses a read from the last 30 s (api.js apiRecent; any write drops it): enough for whether to show the
 * button, so switching chats does not ask again (g2 counts the reads of a switch). The open list always reads fresh. */
export async function loadChatTrash(only = null, { recent = false } = {}) {
  const listed = recent ? await apiRecent(TRASH, { toast: false }) : await api(TRASH, { toast: false });
  return { items: (listed?.items || []).filter(item => item.group_head !== false && (!only || only(item))), days: listed?.retention_days || DAYS };
}

// Delete forever: the page asks for a one-time code; the desktop shell prompts, naming the chat and how many go with it, and acts
// with its own secret. A plain browser has no shell. Null when nothing was done: refused, failed or cancelled.
export async function foreverAct(item) {
  const shell = window.jarvis?.contentTrash;
  if (!shell) { toast('Delete forever works in the Kairos desktop app or the iPhone app.'); return null; }
  let asked;
  try { asked = await api(`${TRASH}/forever/ask`, { method: 'POST', body: JSON.stringify({ id: item.id }) }); } catch { return null; }
  if (!asked?.nonce) return null;
  const done = await shell.act({ nonce: asked.nonce });
  clearSharedReads();   // the shell changed things outside api(), so the next read must not reuse a cached one
  if (!done?.ok) { if (!done?.cancelled) toast(done?.message || 'That did not work.', 'error'); return null; }
  return done.result || {};
}

// Where a restored chat came back, in plain words.
async function whereBack(item, done, botName) {
  const title = done.title || item.title;
  const others = Math.max(0, (done.restored || []).length - 1);
  const also = others ? `, with ${plural(others, 'other chat')}` : '';
  if (item.agent_id) return `"${title}" is back with ${botName || 'its bot'}${also}.`;
  if (done.reason === 'parent_full') return `"${title}" is back in Chats${also}, on its own: the chat that started it already started all the chats it can.`;
  if (done.top_level) return `"${title}" is back in Chats${also}, on its own: the chat that started it is gone.`;
  if (item.parent_id && item.parent_live) {
    const parent = (await api('/api/sessions').catch(() => [])).find(chat => chat.id === item.parent_id);
    if (parent) return `"${title}" is back under "${parent.title}"${also}.`;
  }
  return `"${title}" is back in Chats${also}.`;
}

function row(item, { botName, onRestore, onForever }) {
  const left = `${item.days_left} day${item.days_left === 1 ? '' : 's'} left`;
  const others = (item.restores_with || []).length;
  const copy = [
    el('span', { class: 'chat-trash-title' }, [item.agent_id ? el('span', { class: 'chat-trash-badge', text: botName || 'Bot' }) : null,
      el('strong', { text: item.title || 'Chat' })].filter(Boolean)),
    el('span', { class: 'meta', text: `Deleted ${ago(item.deleted_at)} · ${left}` }),
    others ? el('span', { class: 'meta chat-trash-with', text: `with ${plural(others, 'other chat')}` }) : null,
  ].filter(Boolean);
  return el('article', { class: 'chat-trash-row', role: 'listitem', 'data-session-id': item.id }, [
    el('span', { class: 'chat-trash-copy' }, copy),
    el('div', { class: 'chat-trash-actions' }, [
      item.can_restore === false ? null : el('button', { type: 'button', class: 'btn chat-trash-restore', 'aria-label': `Restore ${item.title}`, text: 'Restore', onclick: event => onRestore(item, event.currentTarget) }),
      item.can_purge === false ? null : el('button', { type: 'button', class: 'btn quiet danger chat-trash-purge', 'aria-label': `Delete ${item.title} forever`, text: 'Delete forever',
        onclick: event => onForever(item, event.currentTarget) }),
    ].filter(Boolean)),
  ]);
}

/**
 * The Recently deleted view of one chat list. `host` shows the list while it is open; `covers` (a list, or a function that returns it) are the list's own parts, hidden
 * meanwhile. Returns { button, sync, close, isOpen }: the button belongs in the list's footer. It is hidden until something is
 * in Recently deleted, reads "Back to chats" while the list is open, and `sync()` re-reads whether there is anything.
 * `short()`: true says "Deleted 2" on the button, for a foot it shares. `onChanged()` runs after a restore or a Delete forever so the chat list refreshes; `onToggle(open)` after it swaps.
 */
export function chatTrashToggle({ host, covers = [], onChanged = () => {}, onToggle = () => {}, className = '', only = null, short = () => false } = {}) {
  let open = false, disposed = false, count = 0, bots = null, own = false, covered = [];
  const button = el('button', { type: 'button', class: `btn quiet chat-trash-toggle ${className}`.trim(), 'aria-pressed': 'false', text: 'Recently deleted', hidden: true });
  host.classList.add('chat-trash');
  host.hidden = true;
  const paintButton = () => {
    button.hidden = !open && !count;
    button.setAttribute('aria-pressed', String(open));
    if (!open && short()) button.replaceChildren('Deleted', el('small', { text: String(count) }));   // beside Archived (chatArchive.js)
    else button.textContent = open ? 'Back to chats' : 'Recently deleted';
  };
  const botName = async id => {
    if (!id) return '';
    bots ||= await apiRecent('/api/agents').catch(() => []);
    return (bots || []).find(bot => bot.id === id)?.name || '';
  };
  async function sync() {
    try { count = (await loadChatTrash(only, { recent: true })).items.length; } catch { count = 0; }
    if (disposed) return;
    paintButton();
    if (open && !host.querySelector('.chat-trash-row')) await draw();
  }
  async function draw(focusAt = null) {
    if (!open || disposed) return;
    if (!host.childElementCount) host.replaceChildren(el('p', { class: 'meta chat-trash-status', role: 'status', text: 'Loading Recently deleted...' }));
    let listed;
    try { listed = await loadChatTrash(only); } catch {
      if (open) host.replaceChildren(el('p', { class: 'meta chat-trash-status', role: 'status', text: 'Recently deleted could not load.' }),
        el('button', { type: 'button', class: 'btn quiet chat-trash-retry', text: 'Try again', onclick: () => draw() }));
      return;
    }
    if (!open || disposed) return;
    count = listed.items.length;
    host.dataset.count = String(count);
    if (!count) {
      host.replaceChildren(emptyState({ title: 'Nothing deleted', hint: `Chats you delete stay here for ${listed.days} days, then go for good.` }));
    } else {
      const names = new Map(await Promise.all([...new Set(listed.items.map(item => item.agent_id).filter(Boolean))].map(async id => [id, await botName(id)])));
      const list = el('div', { class: 'chat-trash-list', role: 'list', 'aria-label': 'Recently deleted chats' });
      list.append(...listed.items.map(item => row(item, { botName: names.get(item.agent_id), onRestore: restore, onForever: forever })));
      host.replaceChildren(list);
    }
    if (focusAt !== null) focusRow(focusAt);
  }
  // After a row goes: the row now in its place (or the one before it), else the toggle.
  function focusRow(index) {
    const rows = [...host.querySelectorAll('.chat-trash-row')];
    (rows[Math.min(index, rows.length - 1)]?.querySelector('.chat-trash-restore') || button).focus();
  }
  const indexOf = node => [...host.querySelectorAll('.chat-trash-row')].indexOf(node.closest('.chat-trash-row'));
  async function restore(item, node) {
    const at = indexOf(node);
    const done = await api(`${TRASH}/restore`, { method: 'POST', body: JSON.stringify({ id: item.id }) }).catch(() => null);
    if (done) toast(await whereBack(item, done, await botName(item.agent_id)), 'success');
    await changed(at);
  }
  async function forever(item, node) {
    const at = indexOf(node);
    const done = await foreverAct(item);
    if (!done) { if (node.isConnected) node.focus(); return; }   // cancelled or refused: back where it was
    toast(done.message || `Deleted "${item.title}" forever.`, 'success');
    await changed(at);
  }
  async function changed(at) {
    own = true; chatTrashChanged(); own = false;   // the other lists hear it; this one redraws below
    await onChanged();
    await draw(at);
  }
  function show(next) {
    open = next;
    if (open) covered = (typeof covers === 'function' ? covers() : covers).filter(Boolean);
    for (const node of covered) { node.hidden = open; node.classList.toggle('chat-trash-covered', open); }   // the class beats a list's own display rule
    host.hidden = !open;
    if (!open) host.replaceChildren();
    paintButton();
    onToggle(open);
    if (open) draw().then(() => { if (open && !disposed) (host.querySelector('.chat-trash-restore') || button).focus({ preventScroll: true }); });
    else { button.focus({ preventScroll: true }); sync(); }
  }
  button.addEventListener('click', () => show(!open));
  const onChange = () => { if (own) return; if (open) draw(); else sync(); };
  document.addEventListener(CHAT_TRASH_EVENT, onChange);
  sync();
  return { button, sync, isOpen: () => open, close: () => { if (open) show(false); },
    dispose() { disposed = true; document.removeEventListener(CHAT_TRASH_EVENT, onChange); } };
}
