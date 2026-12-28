// Archived chats (host feature chat_archive; design "Chats and bots additions", section 1, 2026-12-22;
// core/chat_archive.py, routes/chat_archive_routes.py). Archiving takes a chat, and the chats it started, out of the
// lists and deletes nothing. This module holds what every surface shares: the calls, the words, the one notice with
// Undo, the Archived list inside the Chats card (chatHistoryPopout.js) and the bar over the prompt of an archived chat
// that is open (views/chat.js). The card in a conversation is chatArchiveCard.js. Styles: ../css/chat-archive.css.
import { api, el, clearSharedReads } from './api.js';
import { fieldFeatureOn } from './fieldFeatures.js';
import { showConversationMenu } from './redesignConversations.js';
import { archivedDetail, archivedLine, archiveMonths, chats, longDate, restoredLine } from './chatArchiveModel.js';
export { shortDate } from './chatArchiveModel.js';

const BASE = '/api/chat-archive';
export const ARCHIVE_EVENT = 'kairos:chat-archive';

const svg = (path, size = 16, width = 1.7) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
export const ARCHIVE_ICONS = {
  archive: svg('M4 5h16v4H4zM5.5 9v10h13V9M10 13h4'), back: svg('M9 7L4.5 11.5 9 16M5 11.5h9a5 5 0 0 1 0 10h-2'),
  trash: svg('M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13'), clock: svg('M12 7v5l3.5 2M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z'),
  calendar: svg('M4 6h16v14H4zM4 10h16M8 3.5v4M16 3.5v4'), folder: svg('M3 7h7l2 2h9v10H3z'), tick: svg('M5 12.5l4.5 4.5L19 7.5', 12, 2.8),
  check: svg('M5 12.5l4.5 4.5L19 7.5', 18), part: svg('M6 12h12', 12, 2.8), alert: svg('M12 7.5v5.5M12 16.3v.2M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z'),
  search: svg('M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4'), close: svg('M6 6l12 12M18 6L6 18'), chat: svg('M4 5h16v11H9l-5 4z'),
  dots: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>',
  select: svg('M4 6h.01M4 12h.01M4 18h.01M9 6h11M9 12h11M9 18h11'), open: svg('M4 5h16v11H9l-5 4z'),
};
export const icon = (name, cls = '') => { const node = el('span', { class: `ca-icon ${cls}`.trim(), 'aria-hidden': 'true' }); node.innerHTML = ARCHIVE_ICONS[name]; return node; };

// Read once a load; menus built without waiting ask archiveIsOn().
let on = false;
export const archiveOn = async () => (on = await fieldFeatureOn('chat_archive'));
export const archiveIsOn = () => on;
if (typeof document !== 'undefined') archiveOn();

const post = (path, body) => api(BASE + path, { method: 'POST', body: JSON.stringify(body || {}), toast: false });
/** Every list, card and open chat reads itself again. */
export function archiveChanged() { clearSharedReads(); document.dispatchEvent(new CustomEvent(ARCHIVE_EVENT, { detail: { own: true } })); }
export const archiveCounts = () => api(`${BASE}/counts`, { toast: false });

// -- the notice --------------------------------------------------------------------------------------------------------
// One at a time, at the foot of the Chats card, or over the page when that card is closed. It stays 8 seconds, and as
// long as the pointer or the keyboard is on it.
const NOTICE_MS = 8000;
let notice = null, noticeTimer = null;
export function clearArchiveNotice() { clearTimeout(noticeTimer); notice?.remove(); notice = null; }
export function placeArchiveNotice() {
  if (!notice) return;
  const host = document.querySelector('#rd-history .rd-history-notice');
  notice.classList.toggle('ca-float', !host);
  (host || document.body).append(notice);
}
export function archiveNotice({ text, name = 'archive', label, run, failed = false }) {
  clearArchiveNotice();
  const node = notice = el('div', { class: `ca-notice${failed ? ' is-failed' : ''}`, role: failed ? 'alert' : 'status' }, [icon(failed ? 'alert' : name), el('span', { class: 'ca-notice-text', text })]);
  if (run) node.append(el('button', { type: 'button', class: 'ca-link', text: label, onclick: () => { clearArchiveNotice(); run(); } }));
  const wait = () => { clearTimeout(noticeTimer); noticeTimer = setTimeout(() => { if (notice === node) clearArchiveNotice(); }, NOTICE_MS); };
  const hold = () => clearTimeout(noticeTimer);
  node.addEventListener('pointerenter', hold); node.addEventListener('focusin', hold);
  node.addEventListener('pointerleave', () => { if (!node.contains(document.activeElement)) wait(); });
  node.addEventListener('focusout', () => { if (!node.matches(':hover')) wait(); });
  placeArchiveNotice(); wait();
  return node;
}

// -- the acts ----------------------------------------------------------------------------------------------------------
const named = list => list.length === 1 ? `“${list[0].title || 'New chat'}”` : chats(list.length);
/** Archive these chats ({id, title}). No question first; the notice has Undo. Resolves the answer, or null when it failed. */
export async function archiveChats(list) {
  let result;
  try { result = await post('', { ids: list.map(item => item.id) }); }
  catch { archiveNotice({ text: `Could not archive ${named(list)}.`, label: 'Try again', failed: true, run: () => archiveChats(list) }); return null; }
  archiveChanged();
  const undoable = result.archived.length || result.waiting.length;
  archiveNotice({ text: archivedLine(result), label: 'Undo', run: undoable ? () => undoArchive(result.group) : null });
  return result;
}
export async function undoArchive(group) {
  try { await post('/undo', { id: group }); archiveChanged(); }
  catch { archiveNotice({ text: 'Could not bring them back.', label: 'Try again', failed: true, run: () => undoArchive(group) }); }
}
export async function restoreChat(item) {
  let result;
  try { result = await post('/restore', { ids: [item.id] }); }
  catch { archiveNotice({ text: `Could not restore ${named([item])}.`, label: 'Try again', failed: true, run: () => restoreChat(item) }); return null; }
  archiveChanged();
  archiveNotice({ text: restoredLine(result), name: 'back', label: 'Undo', run: () => archiveChats([item]) });
  return result;
}
/** Take "archives when its reply ends" off one chat. */
export async function keepChat(id) {
  try { await post('/keep', { id }); archiveChanged(); } catch { archiveNotice({ text: 'Could not undo that.', label: 'Try again', failed: true, run: () => keepChat(id) }); }
}

// -- one archived row, in the Archived list and in the last group of a search -----------------------------------------
/** `mark(item)`: the row's model mark. `open(item)`: opens the chat. `detail`: the second line. */
export function archivedRow(item, { mark, open, detail = archivedDetail(item) }) {
  const star = item.starred ? el('span', { class: 'rd-history-star', 'aria-label': 'Starred' }) : null;
  if (star) star.innerHTML = svg('m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z', 13);
  const main = el('button', { type: 'button', class: 'rd-history-open rd-press rd-press-row', 'data-session-id': item.id, title: item.title, onclick: () => open(item) }, [
    el('span', { class: 'rd-history-dot is-idle', 'aria-hidden': 'true' }), mark(item),
    el('span', { class: 'rd-history-copy' }, [el('span', { class: 'rd-history-name-line' }, [star, el('span', { class: 'rd-history-name', text: item.title })]), el('span', { class: 'rd-history-detail', text: detail })])]);
  const back = el('button', { type: 'button', class: 'rd-history-more ca-restore', 'aria-label': `Restore ${item.title}`, title: 'Restore', onclick: () => restoreChat(item) });
  back.innerHTML = ARCHIVE_ICONS.back;
  const more = el('button', { type: 'button', class: 'rd-history-more', 'aria-label': `Actions for ${item.title}`, title: 'Chat menu' });
  more.innerHTML = ARCHIVE_ICONS.dots;
  const menu = (x, y) => showConversationMenu({ row: main, session: item, x, y, actions: [
    { label: 'Open', svg: ARCHIVE_ICONS.open, run: () => open(item) }, { label: 'Restore', svg: ARCHIVE_ICONS.back, run: () => restoreChat(item) },
    { label: 'Delete', svg: ARCHIVE_ICONS.trash, danger: true, run: async () => { if (await (await import('./views/chat.js')).deleteSession(item)) archiveChanged(); } }] });
  more.addEventListener('click', event => { event.stopPropagation(); const r = more.getBoundingClientRect(); menu(r.left, r.bottom); });
  main.addEventListener('contextmenu', event => { event.preventDefault(); menu(event.clientX, event.clientY); });
  return el('div', { class: 'rd-history-row ca-row', role: 'listitem', 'data-archived-id': item.id }, [main, back, more]);
}

export const searchArchive = (query, project = null) => api(`${BASE}?q=${encodeURIComponent(query)}${project ? `&project=${encodeURIComponent(project)}` : ''}`, { toast: false });

// -- the Archived list -------------------------------------------------------------------------------------------------
/** Fills `host`. `project`: start on one project. `onCount(total)`: the number beside the title. `searchAll(query)`:
 * the no-match state's way back to every chat. Returns { reload, dispose, focus }. */
export function archivedList({ host, project = null, mark, open, onCount = () => {}, searchAll }) {
  let query = '', data = null, failed = false, disposed = false, timer = null, turn = 0;
  const input = el('input', { type: 'search', class: 'rd-history-search', placeholder: 'Search archived', 'aria-label': 'Search archived' });
  const box = el('label', { class: 'rd-history-searchbox' }, [icon('search'), input]);
  const chip = el('button', { type: 'button', class: 'ca-chip', 'aria-haspopup': 'menu' });
  const chips = el('div', { class: 'ca-chips' }, [chip]);
  const body = el('div', { class: 'rd-history-body ca-body' });
  host.replaceChildren(box, chips, body);
  chip.addEventListener('click', () => {
    const r = chip.getBoundingClientRect();
    showConversationMenu({ row: chip, session: {}, x: r.left, y: r.bottom + 4, label: 'Project', actions: [{ id: null, name: 'Every project' }, ...(data?.projects || [])].map(p => ({
      label: p.count ? `${p.name} · ${p.count}` : p.name, icon: project === p.id ? '✓' : '', run: () => { project = p.id; load(); } })) });
  });
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { query = input.value.trim(); load(); }, 180); });
  const state = (name, title, line, label, run) => el('div', { class: 'ca-state', role: 'status' }, [el('span', { class: 'ca-state-icon' }, [icon(name)]), el('h3', { text: title }), el('p', { text: line }),
    label ? el('button', { type: 'button', class: 'ca-button', text: label, onclick: run }) : null]);
  function paint() {
    if (disposed) return;
    const empty = !failed && data && !data.total;
    box.hidden = failed || empty; chips.hidden = failed || !data || !data.projects.length || !!query;
    chip.textContent = data?.projects.find(p => p.id === project)?.name || 'Every project';
    onCount(failed ? null : data?.total ?? null);
    if (failed) { body.replaceChildren(state('alert', 'Could not read the archive', 'Your chats are safe.', 'Try again', () => { failed = false; data = null; paint(); load(); })); return; }
    if (!data) { body.replaceChildren(el('div', { class: 'ca-loading', role: 'status', 'aria-label': 'Loading archived chats' }, [0, 1, 2, 3, 4].map(() => el('div', { class: 'ca-skeleton' }, [el('i'), el('span', {}, [el('b'), el('b')])])))); return; }
    if (empty) { body.replaceChildren(state('archive', 'Nothing is archived', 'Archive a chat from its menu.')); return; }
    if (!data.items.length) {
      body.replaceChildren(query ? state('search', 'Nothing found', 'Not in your archived chats.', 'Search all chats', () => searchAll(query))
        : state('archive', 'Nothing is archived', 'Not in this project.', 'Every project', () => { project = null; load(); }));
      return;
    }
    const scroll = body.scrollTop;
    const list = el('div', { class: 'rd-history-list', role: 'list', 'aria-label': 'Archived chats' });
    for (const month of archiveMonths(data.items)) list.append(el('div', { class: 'rd-history-group', text: month.label }), ...month.items.map(item => archivedRow(item, { mark, open })));
    body.replaceChildren(list); body.scrollTop = scroll;
  }
  async function load() {
    const mine = ++turn;
    try { const answer = await searchArchive(query, project); if (mine !== turn || disposed) return; data = answer; failed = false; }
    catch { if (mine !== turn || disposed) return; failed = true; }
    paint();
  }
  paint(); load();
  return { reload: load, focus: () => input.focus({ preventScroll: true }), dispose() { disposed = true; clearTimeout(timer); host.replaceChildren(); } };
}

// -- the bar over the prompt of an archived chat ----------------------------------------------------------------------
export const ARCHIVED_PLACEHOLDER = 'Write here to bring it back';
/** `onPlaceholder(archived)` lets the prompt say what writing here does. */
export function archiveBar({ getSessionId, onPlaceholder }) {
  const text = el('span', { class: 'ca-notice-text' });
  const restore = el('button', { type: 'button', class: 'ca-button', text: 'Restore' });
  const bar = el('div', { class: 'ca-notice ca-open-bar', role: 'status', hidden: true }, [icon('archive'), text, restore]);
  let shown = null;
  restore.addEventListener('click', async () => { if (!shown) return; restore.disabled = true; await restoreChat(shown); restore.disabled = false; });
  const show = session => {
    shown = session?.archived_at ? { id: session.id || getSessionId(), title: session.title || 'Chat' } : null;
    bar.hidden = !shown;
    if (shown) text.textContent = `Archived ${longDate(session.archived_at)}`;
    onPlaceholder(!!shown);
  };
  const again = async () => {
    const id = getSessionId();
    if (!id) return;
    const session = await api(`/api/sessions/${encodeURIComponent(id)}`, { toast: false }).catch(() => null);
    if (session && id === getSessionId()) show({ ...session, id });
  };
  document.addEventListener(ARCHIVE_EVENT, again);
  return { bar, show, dispose: () => document.removeEventListener(ARCHIVE_EVENT, again) };
}
