import { api } from './api.js';
import { h, Button, loadBotsCss } from './botsUi.js';
import { meterTone } from './botsUsageModel.js';
import { PROVIDERS, accountLabel } from './quotaReadings.js';

// "Claude · Personal" when a provider has several accounts here, else just "Claude" (never two bare "Claude" rows).
export function planLabels(providers = []) {
  const count = {};
  for (const p of providers) count[p.provider] = (count[p.provider] || 0) + 1;
  return providers.map(p => accountLabel(PROVIDERS.find(x => x.id === String(p.provider).toLowerCase())?.name || p.provider, p.account, count[p.provider] > 1));
}

export async function mount(host, ctx = {}) {
  loadBotsCss('/static/css/bots-usage.css');
  const root = h('section', { class: 'bots-usage bots-plan', 'aria-label': 'Plan usage' });
  host.replaceChildren(root);
  let dead = false, generation = 0;
  const abort = new AbortController();
  async function refresh(force = false) {
    const ticket = ++generation;
    root.replaceChildren(h('p', { text: 'Loading plan usage...' }));
    try {
      const data = await api(`/api/bot-usage/plan${force === true ? '?refresh=1' : ''}`, { toast: false, signal: abort.signal });
      if (dead || ticket !== generation) return;
      root.replaceChildren(h('h3', { text: 'Plan usage' }), Button({ label: 'Refresh plan', onClick: () => refresh(true) }));
      if (!data.providers?.length) root.append(h('p', { text: 'No plan windows reported.' }));
      const labels = planLabels(data.providers);
      for (const [index, provider] of (data.providers || []).entries()) {
        const name = labels[index];
        root.append(h('h4', { text: name }));
        if (provider.stale || provider.note) root.append(h('p', { text: provider.note || 'This reading is stale.' }));
        for (const window of provider.windows || []) {
          const value = window.used_percent;
          const meter = h('progress', { max: 100, value, 'aria-label': `${name} ${window.name}`, class: `bots-plan-meter ${meterTone(value)}` });
          root.append(h('div', { class: 'bots-plan-window' }, [h('span', { text: `${window.name}: ${value}%` }), meter,
            h('small', { text: window.resets_at ? `Resets ${new Date(window.resets_at * 1000).toLocaleString()}` : 'Reset time unknown' })]));
        }
      }
    } catch {
      if (!dead && ticket === generation) root.replaceChildren(h('p', { text: 'Plan usage could not load.' }), Button({ label: 'Retry', onClick: () => refresh() }));
    }
  }
  function destroy() { dead = true; abort.abort(); root.remove(); }
  ctx.signal?.addEventListener('abort', destroy, { once: true });
  refresh();
  return { destroy, refresh, flush: async () => ({ ok: true }) };
}
