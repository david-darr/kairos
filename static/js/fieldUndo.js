import { el } from './api.js';

// One toast with an Undo button (2.4.0 field reports: a removed standing rule, a cancelled scheduled email).
// It sits in the shared #toast-host with the other toasts and goes after `ms` (6 s in the design) or on Undo.
let current = null;

export function undoToast(text, onUndo, { ms = 6000, label = 'Undo' } = {}) {
  current?.dismiss();
  let host = document.getElementById('toast-host');
  if (!host) { host = el('div', { id: 'toast-host' }); document.body.appendChild(host); }
  const node = el('div', { class: 'toast info field-undo-toast', role: 'status', 'aria-live': 'polite' }, [
    el('span', { class: 'field-undo-text', text }),
  ]);
  let timer = 0;
  const dismiss = () => {
    clearTimeout(timer);
    node.classList.remove('show');
    setTimeout(() => node.remove(), 300);
    if (current?.node === node) current = null;
  };
  node.append(el('button', { type: 'button', class: 'field-undo-action', text: label, onclick: async (event) => {
    event.stopPropagation();
    dismiss();
    try { await onUndo?.(); } catch { /* the caller shows why */ }
  } }));
  host.appendChild(node);
  node.getBoundingClientRect();
  node.classList.add('show');
  timer = setTimeout(dismiss, ms);
  current = { node, dismiss };
  return current;
}
