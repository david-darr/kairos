// Base app adapter: provider UI is loaded only from an enabled Store add-on.
import { api, el, toast } from './api.js';
const ui = () => import('/api/addons/_creative/files/static/creativeConnections.js');

// Every button shown, held weakly (2026-12-18): a listener made beside a button shared its closure with scope and owner,
// so each chat ever opened stayed in memory until the next add-on change. A button out of the page stops listening, as before.
const buttons = new Set();
document.addEventListener('kairos:addons-changed', () => {
  for (const ref of buttons) { const button = ref.deref(); if (button?.isConnected) button._refreshCreative(); else buttons.delete(ref); }
});

export function creativeSelectionButton(scope, owner) {
  const button = el('button', { type: 'button', class: 'btn', text: 'Creative tools', hidden: true, 'aria-haspopup': 'dialog' });
  const refresh = () => api('/api/addons').then(rows => {
    button.hidden = !rows.some(row => ['blender', 'higgsfield'].includes(row.id) && row.enabled && !row.connector);
  }).catch(() => { button.hidden = true; });
  button._refreshCreative = refresh;
  buttons.add(new WeakRef(button));
  refresh();
  button.onclick = async () => {
    try {
      const implementation = (await ui()).creativeSelectionButton(scope, owner, button);
      implementation.click();
    } catch (error) { toast(error.message, 'error'); }
  };
  return button;
}

export async function openCreativeConnection(...args) {
  try { return (await ui()).openCreativeConnection(...args); }
  catch (error) { toast(error.message, 'error'); }
}
