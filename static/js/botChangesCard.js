// The card for changes to the person's bots proposed from a conversation (2.4.0 field runs, core/bot_maker_tools.py
// manage_bots, services/bot_manage.py; host feature bot_manage_from_chat). The tool saves an assistant message
// {type: 'bot_changes', bot_changes: {batch_id, count}}. The card reads the batch (GET /api/bot-manage/{id}) and shows
// each change with its before and after. Nothing has changed until the person presses Apply; after that it offers Undo.
// Warm card, one 12 px corner, sentence-case words (the same pattern as the bot-made card in chat.css).
import { el, toast } from './api.js';

const LABEL = { archive: 'Archive', unarchive: 'Unarchive', edit: 'Edit', model: 'Change model' };

// What the card says for a batch, from the server's view. Pure, for the Node tests.
export function botChangesModel(view) {
  if (!view) return { state: 'gone', status: 'Not found', canApply: false, canUndo: false, rows: [], costs: '' };
  const state = view.state;
  return {
    state,
    status: { preview: 'Waiting for you', applied: 'Applied', undone: 'Undone', cancelled: 'Cancelled' }[state] || state,
    // An API key a bot would be put on (services/key_asks.py), named while the person still decides.
    costs: state === 'preview' && view.costs ? `${view.costs} Apply only if you want that.` : '',
    canApply: state === 'preview', canCancel: state === 'preview', canUndo: state === 'applied',
    rows: (view.items || []).map(item => ({ name: item.name, action: LABEL[item.action] || item.action, result: item.result || '',
      lines: (item.changes || []).map(c => item.action === 'edit' ? `${c.field}: ${c.before || 'empty'} -> ${c.after || 'empty'}` : c.after) })),
  };
}

export function renderBotChangesCard(message) {
  const card = message?.bot_changes;
  if (!card || !card.batch_id) return null;
  const node = el('div', { class: 'msg assistant bot-made-card bot-changes-card', 'data-batch-id': card.batch_id,
    'data-handoff-key': message.id || `bot-changes:${card.batch_id}`, 'data-handoff-signature': JSON.stringify(message), role: 'group',
    'aria-label': 'Proposed changes to your bots' });
  const label = el('span', { class: 'bot-made-label', text: 'Changes to your bots' });
  const status = el('span', { class: 'bot-made-detail' });
  const list = el('ul', { class: 'bot-changes-list' });
  const costs = el('p', { class: 'bot-made-detail', 'data-costs': '' });
  const apply = el('button', { type: 'button', class: 'btn primary', text: 'Apply', 'data-bot-changes': 'apply' });
  const cancel = el('button', { type: 'button', class: 'btn quiet', text: 'Cancel', 'data-bot-changes': 'cancel' });
  const undo = el('button', { type: 'button', class: 'btn quiet', text: 'Undo', 'data-bot-changes': 'undo' });
  const actions = el('div', { class: 'bot-made-actions' }, [apply, cancel, undo]);
  node.append(el('div', { class: 'bot-made-top' }, [el('div', { class: 'bot-made-text' }, [label, status])]), list, costs, actions);
  let model = botChangesModel(null);
  const paint = () => {
    status.textContent = model.status;
    list.replaceChildren(...model.rows.map(row => el('li', {}, [el('strong', { text: `${row.action} ${row.name}` }),
      ...row.lines.map(line => el('div', { class: 'bot-made-role', text: line })), row.result && row.result !== 'done' ? el('div', { class: 'bot-made-detail', text: row.result }) : null].filter(Boolean))));
    costs.textContent = model.costs; costs.hidden = !model.costs;
    apply.hidden = !model.canApply; cancel.hidden = !model.canCancel; undo.hidden = !model.canUndo;
    node.dataset.state = model.state;
  };
  const call = async (action) => {
    try {
      const res = await fetch(`/api/bot-manage/${encodeURIComponent(card.batch_id)}/${action}`, { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.detail || 'That did not go through.');
      model = botChangesModel(body); paint();
      document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: {} }));
    } catch (error) { toast(error.message, 'error'); }
  };
  apply.addEventListener('click', () => call('apply'));
  cancel.addEventListener('click', () => call('cancel'));
  undo.addEventListener('click', () => call('undo'));
  paint();
  fetch(`/api/bot-manage/${encodeURIComponent(card.batch_id)}`, { cache: 'no-store' }).then(async res => {
    model = botChangesModel(res.ok ? await res.json() : null); paint();
  }).catch(() => paint());
  return node;
}
