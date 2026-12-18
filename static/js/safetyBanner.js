// The kill switch on Home (field-report list, item 41, 2026-12-02; core/safety_controls.py): while it is on, a plain line
// over the cards says so, with one button that turns it off. Hidden whenever nothing is held. Text only, no markup.
import { api, el, toast } from './api.js';

export const SAFETY_CHANGED = 'kairos:safety-changed';

export function mountSafetyBanner() {
  let disposed = false, state = null, busy = false;
  const text = el('span', { class: 'nc-safety-text' });
  const button = el('button', { type: 'button', class: 'btn nc-safety-off', text: 'Turn off', 'data-safety-off': '' });
  const node = el('div', { class: 'nc-safety', role: 'status', hidden: true, 'data-safety-banner': '' },
    [el('span', { class: 'nc-safety-dot', 'aria-hidden': 'true' }), text, button]);

  // Which switch the button turns off: the person's own, else (an admin's) the one for every account.
  const target = () => (state?.kill_switch?.on ? 'account' : state?.all_accounts?.on && state?.is_admin ? 'all' : null);
  function draw() {
    if (disposed) return;
    const on = !!(state?.kill_switch?.on || state?.all_accounts?.on);
    node.hidden = !on;
    if (!on) return;
    text.textContent = state.kill_switch?.on
      ? 'Kill switch on. Your bots, tasks and sends are held.'
      : 'An admin turned on the kill switch for every account. Bots, tasks and sends are held.';
    button.hidden = !target();
    button.disabled = busy;
  }
  async function refresh() {
    try { state = await api('/api/safety', { toast: false }); } catch { state = null; }
    draw();
  }
  button.addEventListener('click', async () => {
    const scope = target();
    if (!scope || busy) return;
    busy = true; draw();
    try {
      state = await api('/api/safety/kill-switch', { method: 'POST', toast: false, body: JSON.stringify({ on: false, scope }) });
      toast('Kill switch off. Bots, tasks and sends may go again.', 'success');
      document.dispatchEvent(new CustomEvent(SAFETY_CHANGED, { detail: state }));
    } catch (error) {
      toast(String(error?.message || 'The kill switch could not be turned off.').replace(/^\d+: /, ''), 'error');
    } finally { busy = false; draw(); }
  });
  const onChanged = (event) => { state = event.detail || state; draw(); };
  document.addEventListener(SAFETY_CHANGED, onChanged);
  refresh();
  return {
    node, refresh,
    dispose() { disposed = true; document.removeEventListener(SAFETY_CHANGED, onChanged); node.remove(); },
  };
}
