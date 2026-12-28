// The card for connectors proposed for bots and scheduled tasks from a conversation (2.4.0 field runs, core/tool_registry.py
// request_connector_grant, services/connector_grants.py; host feature connector_grants_from_chat). The tool saves an
// assistant message {type: 'connector_grant', connector_grant: {batch_id, count}}. The card reads the batch and shows,
// per bot or task, the connectors it would gain, whether a bot may only read there, and anything it would lose. Nothing changes until the signed-in owner presses Allow on the computer; the
// routes are desktop-only, so in a browser elsewhere the card says where to answer. With host feature connector_grants_on_phone
// the owner's paired iPhone may answer too (its own app and address), and the card says which device did. Same card pattern as botChangesCard.js.
import { el, toast } from './api.js';

function grantTitle(items) {
  const bots = items.some(item => item.kind === 'bot'), tasks = items.some(item => item.kind !== 'bot');
  return `Connectors for your ${bots && tasks ? 'bots and tasks' : bots ? 'bots' : 'tasks'}`;
}

// What the card says for a batch. Pure, for the Node tests.
export function connectorGrantModel(view, failure = '') {
  if (!view) return { state: 'gone', status: failure || 'Open Kairos on your computer to answer this', canApply: false, canCancel: false, canUndo: false, rows: [] };
  const state = view.state;
  const where = state === 'undone' ? view.undone_on : view.answered_on;
  return {
    state,
    status: [{ preview: 'Waiting for you', applied: 'Applied', undone: 'Undone', cancelled: 'Cancelled' }[state] || state, where].filter(Boolean).join(' '),
    title: grantTitle(view.items || []),
    canApply: state === 'preview', canCancel: state === 'preview', canUndo: state === 'applied',
    rows: (view.items || []).map(item => ({ name: item.name, line: `${(item.added || []).join(', ')}${item.kind === 'bot' ? (item.level === 'write' ? ': read and make changes' : ': read only') : ''}`,
      notes: item.notes || [], result: item.result && item.result !== 'done' ? item.result : '' })),
  };
}

export function renderConnectorGrantCard(message) {
  const card = message?.connector_grant;
  if (!card || !card.batch_id) return null;
  const node = el('div', { class: 'msg assistant bot-made-card connector-grant-card', 'data-batch-id': card.batch_id,
    'data-handoff-key': message.id || `connector-grant:${card.batch_id}`, 'data-handoff-signature': JSON.stringify(message), role: 'group',
    'aria-label': 'Connectors proposed' });
  const status = el('span', { class: 'bot-made-detail' });
  const title = el('span', { class: 'bot-made-label', text: 'Connectors' });
  const list = el('ul', { class: 'bot-changes-list' });
  const apply = el('button', { type: 'button', class: 'btn primary', text: 'Allow', 'data-connector-grant': 'apply' });
  const cancel = el('button', { type: 'button', class: 'btn quiet', text: 'Cancel', 'data-connector-grant': 'cancel' });
  const undo = el('button', { type: 'button', class: 'btn quiet', text: 'Undo', 'data-connector-grant': 'undo' });
  const actions = el('div', { class: 'bot-made-actions' }, [apply, cancel, undo]);
  node.append(el('div', { class: 'bot-made-top' }, [el('div', { class: 'bot-made-text' }, [title, status])]), list, actions);
  let model = connectorGrantModel(null, 'Loading');
  const paint = () => {
    status.textContent = model.status;
    if (model.title) title.textContent = model.title;
    list.replaceChildren(...model.rows.map(row => el('li', {}, [el('strong', { text: row.name }), el('div', { class: 'bot-made-role', text: row.line }), ...row.notes.map(note => el('div', { class: 'bot-made-detail', text: note })), row.result ? el('div', { class: 'bot-made-detail', text: row.result }) : null].filter(Boolean))));
    apply.hidden = !model.canApply; cancel.hidden = !model.canCancel; undo.hidden = !model.canUndo;
    node.dataset.state = model.state;
  };
  const read = () => fetch(`/api/connector-grants/${encodeURIComponent(card.batch_id)}`, { cache: 'no-store' }).then(async res => {
    model = connectorGrantModel(res.ok ? await res.json() : null); paint();
  }).catch(() => { model = connectorGrantModel(null); paint(); });
  const call = async (action) => {
    try {
      const res = await fetch(`/api/connector-grants/${encodeURIComponent(card.batch_id)}/${action}`, { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (res.status === 409) read();   // answered on another device meanwhile: show what it says now
      if (!res.ok) throw new Error(body.detail || 'That did not go through.');
      model = connectorGrantModel(body); paint();
    } catch (error) { toast(error.message, 'error'); }
  };
  apply.addEventListener('click', () => call('apply'));
  cancel.addEventListener('click', () => call('cancel'));
  undo.addEventListener('click', () => call('undo'));
  paint();
  read();
  return node;
}
