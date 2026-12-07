// Deleting a chat that started other chats (nested chats, 2026-12-02): ask what happens to them first.
// Resolves to undefined (no children: the usual confirmation follows), 'keep' (they become chats of their own),
// 'delete' (they go to Recently deleted with it, together) or null (Cancel). Only the owner may.
import { api, el, openPanelDialog } from './api.js';

const count = node => (node?.children || []).reduce((sum, child) => sum + 1 + count(child), 0);

export async function deleteFamilyChoice(session) {
  const family = await api(`/api/sessions/${encodeURIComponent(session.id)}/family`, { toast: false }).catch(() => null);
  const below = count(family?.self);
  if (!below) return undefined;
  const direct = family.self.children.length;
  return new Promise(resolve => {
    let settled = false;
    const finish = value => { if (settled) return; settled = true; dialog.close(); resolve(value); };
    const cancel = el('button', { type: 'button', class: 'btn', text: 'Cancel', onclick: () => finish(null) });
    const keep = el('button', { type: 'button', class: 'btn', text: `Delete, keep ${below === 1 ? 'its chat' : 'its chats'}`, onclick: () => finish('keep') });
    const all = el('button', { type: 'button', class: 'btn danger', text: `Delete all ${below + 1}`, onclick: () => finish('delete') });
    const names = family.self.children.slice(0, 4).map(child => `"${child.title}"`).join(', ') + (direct > 4 ? ', ...' : '');
    const body = el('div', { class: 'chat-family-delete' }, [
      el('p', { class: 'muted', text: `"${session.title}" started ${below} other chat${below === 1 ? '' : 's'} (${names}).` }),
      el('p', { class: 'muted', text: `Keep them, and ${direct === 1 ? 'it becomes a chat' : 'they become chats'} of ${direct === 1 ? 'its' : 'their'} own. Or delete them with it. Either way the deleted chats stay in Recently deleted for 30 days, and you can restore them there.` }),
    ]);
    const dialog = openPanelDialog({ title: 'Delete this chat and the chats it started?', body,
      footer: el('div', {}, [cancel, keep, all]), className: 'confirm-panel chat-family-delete-panel', initialFocus: keep,
      onClose: () => { if (!settled) { settled = true; resolve(null); } } });
  });
}
