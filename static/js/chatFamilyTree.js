// Nested chats in every chat list (services/chat_family.py, 2026-12-02): a chat a chat started sits under it,
// indented a step per level (three at most), and a chat with children has a fold button beside it. Folding is
// one choice per chat for this device, shared by the sidebar, the history popout and the Conversations list.
// Pure helpers plus the fold button; each list keeps its own rows.
import { el } from './api.js';

const KEY = 'kairos:chat-family-folded';
const CHANGED = 'kairos:chat-family-fold';

export function foldedIds() {
  try { return new Set(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch { return new Set(); }
}

export function setFolded(id, folded) {
  const ids = foldedIds();
  if (folded) ids.add(id); else ids.delete(id);
  try { localStorage.setItem(KEY, JSON.stringify([...ids].slice(-500))); } catch { /* device storage is optional */ }
  document.dispatchEvent(new CustomEvent(CHANGED, { detail: { id, folded } }));
}

export function onFoldChange(callback) {
  document.addEventListener(CHANGED, callback);
  return () => document.removeEventListener(CHANGED, callback);
}

// Each chat once, children right after their parent (oldest child first), in the list's own order otherwise.
// A chat whose parent is not in this list stands at the top level. Returns
// [{ session, level (1-3), childCount, hidden (an ancestor is folded), descendants (all below it in the list),
// hasNextSibling (another chat started by the same parent follows it, so its elbow line carries on down) }].
export function familyOrder(sessions, folded = foldedIds()) {
  const byId = new Map(sessions.map(session => [session.id, session]));
  const children = new Map();
  const tops = [];
  for (const session of sessions) {
    if (session.parent_id && session.parent_id !== session.id && byId.has(session.parent_id)) {
      if (!children.has(session.parent_id)) children.set(session.parent_id, []);
      children.get(session.parent_id).push(session);
    } else tops.push(session);
  }
  for (const list of children.values()) list.sort((a, b) => (Number(a.created_at) || 0) - (Number(b.created_at) || 0));
  const out = [], seen = new Set();
  const walk = (session, level, hidden, hasNextSibling = false) => {
    if (seen.has(session.id)) return null;
    seen.add(session.id);
    const kids = children.get(session.id) || [];
    const entry = { session, level, childCount: kids.length, hidden, descendants: 0, hasNextSibling };
    out.push(entry);
    const before = out.length;
    kids.forEach((kid, index) => walk(kid, level + 1, hidden || folded.has(session.id), index < kids.length - 1));
    entry.descendants = out.length - before;
    return entry;
  };
  for (const session of tops) walk(session, 1, false);
  // A loop in bad data never hides a chat: anything not reached is listed at the top level.
  for (const session of sessions) if (!seen.has(session.id)) walk(session, 1, false);
  return out;
}

// The top-level chats, each with the entries below it, for lists that group their rows (by date, by state).
export function familyBlocks(sessions, folded = foldedIds()) {
  const blocks = new Map();
  let current = null;
  for (const entry of familyOrder(sessions, folded)) {
    if (entry.level === 1) { current = { top: entry, below: [] }; blocks.set(entry.session.id, current); }
    else current?.below.push(entry);
  }
  return blocks;
}

// Indent a row by its level and hide it when an ancestor is folded. `has-next-sibling` lets the CSS finish the elbow
// line that joins a child to its parent (a last child's line stops at its own row).
export function placeRow(row, entry) {
  row.classList.toggle('is-nested-chat', entry.level > 1);
  row.classList.toggle('has-next-sibling', entry.level > 1 && !!entry.hasNextSibling);
  row.style.setProperty('--family-level', String(entry.level - 1));
  if (entry.level > 1) row.dataset.parentId = entry.session.parent_id; else delete row.dataset.parentId;
  if (entry.hidden) row.hidden = true;
  return row;
}

// The fold button for a chat with children, placed beside its row. `inline`: inside a row that is itself a button
// (the Conversations list), as the row's own actions control is: a span that acts as a button.
export function foldButton(entry, { onToggle, inline = false } = {}) {
  const folded = foldedIds().has(entry.session.id);
  const count = entry.descendants;
  const title = entry.session.title || 'this chat';
  const button = el(inline ? 'span' : 'button', { ...(inline ? { role: 'button', tabindex: '0' } : { type: 'button' }),
    class: 'chat-family-fold', 'data-for': entry.session.id,
    'aria-expanded': String(!folded), 'aria-label': `${folded ? 'Show' : 'Hide'} ${count} chat${count === 1 ? '' : 's'} started from ${title}`,
    title: folded ? `Show the chats started here (${count})` : 'Hide the chats started here' });
  button.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  button.style.setProperty('--family-level', String(entry.level - 1));
  if (entry.hidden) button.hidden = true;
  const flip = event => {
    event.preventDefault(); event.stopPropagation();
    setFolded(entry.session.id, !folded);
    onToggle?.(entry.session.id, !folded);
  };
  button.addEventListener('click', flip);
  if (inline) button.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') flip(event); });
  return button;
}

// The caption on a message a family sent: a parent's brief in its child, a child's report in its parent. The chat
// it names opens with one click. Null for every other message.
export function familyCaption(message, open) {
  const report = message?.child_report, brief = message?.from_parent;
  if (!report && !brief) return null;
  const target = report || brief;
  const state = report ? ({ done: 'Done', failed: 'Failed', stopped: 'Stopped' }[report.status] || report.status) : '';
  const go = el('button', { type: 'button', class: 'chat-family-open', text: 'Open chat',
    'aria-label': `Open ${target.title || 'the chat'}`, onclick: () => open(target.id) });
  const caption = el('div', { class: `chat-family-caption${report ? ` is-report is-${report.status}` : ' is-brief'}` }, [
    el('span', { class: 'chat-family-caption-label', text: report ? `Report from "${target.title || 'a chat'}" · ${state}` : `Brief from "${target.title || 'a chat'}"` }),
    go]);
  if (report?.line) caption.append(el('span', { class: 'chat-family-caption-line', text: report.line }));
  return caption;
}
