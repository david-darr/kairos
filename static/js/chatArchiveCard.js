// The card for archiving many chats from a conversation (host feature chat_archive_from_chat; core/chat_archive_tools.py
// saves {type: 'chat_archive', chat_archive: {batch_id, count}}, services/chat_archive_batches.py keeps the list).
// Below Full access nothing has changed until the person presses Apply; at Full the card starts finished, with Undo.
import { api, el } from './api.js';
import { ARCHIVE_EVENT, archiveChanged, icon } from './chatArchive.js';
import { archiveCardModel, archiveGroups, chats, scheduleShort, shortDate } from './chatArchiveModel.js';

const openArchived = async () => {
  const [{ openChatHistory }, app] = await Promise.all([import('./chatHistoryPopout.js'), import('./app.js')]);
  openChatHistory({ switchTab: app.switchTab, archived: true });
};

export function renderChatArchiveCard(message) {
  const saved = message?.chat_archive;
  if (!saved?.batch_id) return null;
  const path = `/api/chat-archive/batches/${encodeURIComponent(saved.batch_id)}`;
  const node = el('div', { class: 'msg assistant ca-card-row', 'data-batch-id': saved.batch_id, 'data-handoff-key': message.id || `chat-archive:${saved.batch_id}`, 'data-handoff-signature': JSON.stringify(message) });
  const card = el('section', { class: 'ca-card', 'aria-label': 'Archive chats' });
  node.append(card);
  let view = null, open = false, going = 0, failed = null;
  const left = new Set();

  const tick = (state, label, run) => {
    const box = el('button', { type: 'button', class: 'ca-tick', role: 'checkbox', 'aria-checked': state, 'aria-label': label, onclick: run });
    if (state !== 'false') box.append(icon(state === 'mixed' ? 'part' : 'tick'));
    return box;
  };
  const head = (name, title, sub, kind = '') => el('header', { class: 'ca-card-head' }, [el('span', { class: `ca-square ${kind}`.trim() }, [name === 'spin' ? el('i', { class: 'ca-spin' }) : icon(name)]),
    el('span', { class: 'ca-card-copy', role: 'status' }, [el('strong', { text: title }), sub ? el('span', { text: sub }) : null])]);
  const button = (text, run, kind = '', name = null) => el('button', { type: 'button', class: `ca-button ${kind}`.trim(), onclick: run }, [name ? icon(name) : null, el('span', { text })]);

  function rows() {
    const out = [];
    for (const group of archiveGroups(view.items)) {
      const inside = group.items.filter(item => !left.has(item.id)).length;
      const all = () => { for (const item of group.items) if (inside === group.items.length) left.add(item.id); else left.delete(item.id); paint(`[data-group="${group.id}"] .ca-tick`); };
      const row = el('div', { class: `ca-card-line${open ? ' is-group' : ''}`, 'data-group': group.id }, [tick(!inside ? 'false' : inside < group.items.length ? 'mixed' : 'true', group.name, all),
        el('span', { class: 'ca-line-name', text: open ? `${group.name} · ${inside < group.items.length ? `${inside} of ` : ''}${group.items.length}` : group.name }),
        open ? null : el('span', { class: 'ca-line-end', text: inside < group.items.length ? `${inside} of ${group.items.length}` : chats(group.items.length) })]);
      out.push(row);
      if (!open) continue;
      for (const item of group.items) {
        const one = () => { if (left.has(item.id)) left.delete(item.id); else left.add(item.id); paint(`[data-chat="${CSS.escape(item.id)}"] .ca-tick`); };
        const more = item.schedule ? `Runs ${scheduleShort(item.schedule)}` : item.with ? `with ${chats(item.with)}` : '';
        out.push(el('div', { class: 'ca-card-line is-chat', 'data-chat': item.id }, [tick(String(!left.has(item.id)), item.title, one),
          el('span', { class: 'ca-line-name' }, [el('span', { text: item.title }), more ? el('small', { text: more }) : null]), el('span', { class: 'ca-line-end', text: item.updated_at ? shortDate(item.updated_at) : '' })]));
      }
    }
    return el('div', { class: `ca-card-lines${open ? ' is-open' : ''}` }, out);
  }
  function paint(focus = null) {
    const top = card.querySelector('.ca-card-lines')?.scrollTop || 0;
    if (going) { card.dataset.state = 'going'; card.replaceChildren(head('spin', `Archiving ${chats(going)}`, ''), el('div', { class: 'ca-progress', role: 'progressbar', 'aria-label': 'Archiving' }, [el('i')])); return; }
    if (failed) {
      card.dataset.state = 'failed';
      card.replaceChildren(head('alert', failed.title, 'Nothing changed', 'is-bad'), el('footer', { class: 'ca-card-foot' }, [el('span', { class: 'ca-gap' }), button('Cancel', () => { failed = null; paint(); }), button('Try again', failed.again, 'is-primary')]));
      return;
    }
    if (!view) { card.dataset.state = 'loading'; card.replaceChildren(head('archive', `Archive ${chats(saved.count || 0)}`, '')); return; }
    const model = archiveCardModel(view, left);
    card.dataset.state = model.state;
    const parts = [head(model.icon, model.title, model.sub, model.icon === 'archive' ? 'is-gold' : model.icon === 'check' ? 'is-good' : '')];
    if (model.state === 'preview') parts.push(rows());
    if (model.notes.length && !(model.state === 'preview' && open)) parts.push(el('div', { class: 'ca-card-notes' }, model.notes.map(n => el('p', {}, [icon(n.icon), el('span', { text: n.text })]))));
    if (model.state === 'preview') {
      const go = button('Apply', apply, 'is-primary'); go.disabled = !model.chosen;
      parts.push(el('footer', { class: 'ca-card-foot' }, [el('button', { type: 'button', class: 'ca-link', text: open ? 'Show less' : `Show all ${view.items.length}`, onclick: () => { open = !open; paint('.ca-card-foot .ca-link'); } }),
        el('span', { class: 'ca-gap' }), button('Cancel', () => press('cancel', 'Could not cancel')), go]));
    } else if (model.state === 'applied') {
      parts.push(el('footer', { class: 'ca-card-foot' }, [el('button', { type: 'button', class: 'ca-link', text: 'Open Archived', onclick: openArchived }), el('span', { class: 'ca-gap' }),
        model.undo ? button('Undo', () => press('undo', 'Could not bring them back'), '', 'back') : null]));
    }
    card.replaceChildren(...parts);
    const lines = card.querySelector('.ca-card-lines'); if (lines) lines.scrollTop = top;
    if (focus) card.querySelector(focus)?.focus({ preventScroll: true });
  }
  const send = (action, body = {}) => api(`${path}/${action}`, { method: 'POST', body: JSON.stringify(body), toast: false });
  async function press(action, title, body) {
    failed = null;
    try { view = await send(action, body); }
    catch (error) {
      going = 0;
      // The list closed meanwhile (another window, a day gone by): show what it is now. Anything else can be tried again.
      if (/^(404|409):/.test(error?.message)) { await read(); return; }
      failed = { title, again: () => action === 'apply' ? apply() : press(action, title, body) }; paint(); return;
    }
    going = 0; paint();
    if (action !== 'cancel') archiveChanged();
  }
  function apply() { failed = null; going = view.items.filter(item => !left.has(item.id)).length; paint(); return press('apply', 'Could not archive', { leave: [...left] }); }
  async function read() {
    try { view = await api(path, { toast: false }); } catch (error) { if (/^404:/.test(error?.message)) view = { state: 'gone' }; }
    if (!going && !failed) paint();
  }
  const onChange = event => { if (!node.isConnected) { document.removeEventListener(ARCHIVE_EVENT, onChange); return; } if (!event.detail?.own && view?.state === 'applied') read(); };
  document.addEventListener(ARCHIVE_EVENT, onChange);
  paint(); read();
  return node;
}
