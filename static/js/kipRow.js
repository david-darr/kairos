// Kip's row in the desktop sidebar, between Chats and Bots (Kip K2, 2026-12-04). Built by sidebarNav.js.
// The face is the static cached image (agentAvatar, 26 px): a live face in a row that repaints would be the roster
// of live SVGs agentAvatar.js warns about. The row is hidden until the server has answered that this account has a Kip.
// It is a `.nav-item[data-tab="kip"]`, so app.js marks it open like any tab and the one selection capsule sits on it.
import { agentAvatar } from './agentAvatar.js';
import { companion, onCompanion } from './kipCompanion.js';
import { rowModel } from './kipRowModel.js';

const make = (tag, attrs = {}) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
};

// Draw one record into a row. Redraws only when what is shown changed. Returns whether there is a Kip to show.
export function paintKipRow(row, record) {
  const model = rowModel(record);
  if (!model) { delete row.dataset.key; return false; }
  if (row.dataset.key === model.key) return true;
  row.dataset.key = model.key;
  row.dataset.state = model.status;
  row.setAttribute('aria-label', model.aria);
  row.querySelector('.rd-kip-face').replaceChildren(agentAvatar(model.agent, 26, model.pose));
  row.querySelector('.rd-kip-name').textContent = model.name;
  const sub = row.querySelector('.rd-kip-sub');
  sub.textContent = model.sub; sub.hidden = !model.sub;
  row.classList.toggle('has-sub', !!model.sub);
  row.querySelector('.rd-kip-tail')?.remove();
  if (model.tail.kind === 'count') row.append(Object.assign(make('span', { class: 'nav-badge rd-kip-tail rd-kip-count', 'aria-hidden': 'true' }), { textContent: model.tail.text }));
  else if (model.tail.kind === 'dot') row.append(make('span', { class: 'rd-kip-tail rd-kip-dot', 'aria-hidden': 'true' }));
  return true;
}

// The row and its undo. `slot` is a node the row goes after (a comment where Kip belongs): the row is in the sidebar only while this account has
// a Kip, so an account without one has no hidden row for a screen reader or a Tab key to find. `open` runs on a click.
export function kipRow(open, slot) {
  const row = make('button', { type: 'button', class: 'nav-item rd-press rd-kip-row', 'data-tab': 'kip' });
  const face = make('span', { class: 'rd-kip-face', 'aria-hidden': 'true' });
  const text = make('span', { class: 'rd-kip-text' });
  text.append(make('span', { class: 'rd-kip-name' }), make('span', { class: 'rd-kip-sub' }));
  row.append(face, text);
  row.addEventListener('click', open);
  const show = record => {
    const shown = paintKipRow(row, record);
    if (shown && !row.isConnected && slot.parentNode) slot.after(row);
    else if (!shown) row.remove();
  };
  show(companion());
  const stop = onCompanion(show);
  return { row, dispose() { stop(); row.remove(); } };
}
