import { api } from './api.js';
import { capRow, readBotCap } from './botsChatCap.js';
import { h, Card, SwitchRow, Button, NavRow, loadBotsCss } from './botsUi.js';
import { applyBotsPrefs, getPref, setPref, sidebarDensity, setSidebarDensity } from './botsPrefs.js';

export async function mount(host, ctx = {}) {
  loadBotsCss('/static/css/bots-prefs.css'); applyBotsPrefs();
  const abort = new AbortController(); let dead = false;
  const root = h('section', { 'data-bots-settings': '', 'data-section': 'bots', 'aria-label': 'Bots preferences' });
  const status = h('p', { role: 'status' });
  const choose = (name, title, options) => {
    const select = h('select', { 'aria-label': title }, options.map(([value, text]) => h('option', { value, text })));
    select.value = getPref(name); select.onchange = () => { setPref(name, select.value); status.textContent = 'Saved on this device.'; };
    return h('label', { class: 'bots-row' }, [h('span', { class: 'bots-row-title', text: title }), select]);
  };
  // The sidebar keeps its layout per person, so the row waits for the signed-in name before it shows a value.
  let person = 'local';
  const density = h('select', { 'aria-label': 'Sidebar density', disabled: true },
    [['comfortable', 'Comfortable'], ['compact', 'Compact']].map(([value, text]) => h('option', { value, text })));
  density.onchange = () => { setSidebarDensity(person, density.value); status.textContent = 'Saved on this device.'; };
  const densityReady = () => { if (!dead) { density.value = sidebarDensity(person) === 'compact' ? 'compact' : 'comfortable'; density.disabled = false; } };
  api('/api/auth/status', { signal: abort.signal, toast: false }).then(found => { person = found?.username || 'local'; densityReady(); }).catch(densityReady);
  // Density only changes a phone's Bots list (a desktop's popup keeps full-size rows), so the row hides at desktop widths (2026-11-24).
  const densityRow = h('label', { class: 'bots-row' }, [h('span', { class: 'bots-row-title', text: 'Sidebar density' }), density]);
  const desktopWidth = matchMedia('(min-width: 769px)');
  const showDensity = () => { densityRow.style.display = desktopWidth.matches ? 'none' : ''; };
  showDensity(); desktopWidth.addEventListener('change', showDensity);
  abort.signal.addEventListener('abort', () => desktopWidth.removeEventListener('change', showDensity));
  const toggle = (name, title, hint = '') => SwitchRow({ title, hint, checked: getPref(name) === 'true', onChange: value => { setPref(name, String(value)); status.textContent = 'Saved on this device.'; } });
  // Literal imports at the call sites, so the website demo's bundle includes them.
  const replay = async (load, name) => {
    try {
      const module = await load();
      if (dead) return;
      if (name === 'welcome') await module.openWelcome({ force: true, signal: abort.signal });
      else {
        // Close Settings before looking for anchors in the conversation behind it.
        ctx.close?.();
        await module.openTour();
      }
    } catch { if (!dead) status.textContent = `${name === 'welcome' ? 'Welcome' : 'Tour'} could not load. Try again.`; }
  };
  const defaults = NavRow({ title: 'New bot defaults', onClick: async () => {
    try { const { openBotDefaults } = await import('./botsCreate.js'); if (!dead) await openBotDefaults(); }
    catch { if (!dead) status.textContent = 'New bot defaults could not load. Try again.'; }
  } });
  const concurrency = h('select', { 'aria-label': 'Thread concurrency', disabled: true }, Array.from({ length: 16 }, (_, i) => h('option', { value: i + 1, text: String(i + 1) })));
  // PUT replaces every saved default, so the change goes in on top of what was loaded.
  let saved = {};
  concurrency.onchange = async () => {
    concurrency.disabled = true;
    try { await api('/api/agents/defaults', { method: 'PUT', signal: abort.signal, toast: false, body: JSON.stringify({ defaults: { ...saved, thread_limit: Number(concurrency.value) } }) }).then(data => { saved = data.defaults || saved; }); if (!dead) status.textContent = 'New bot default saved.'; }
    catch { if (!dead) status.textContent = 'Thread limit could not save. Try again.'; } finally { if (!dead) concurrency.disabled = false; }
  };
  // Shown only while bots can be managed from chat (the read is 404 otherwise).
  const capHost = h('div');
  readBotCap(abort.signal).then(cap => {
    if (dead || !cap) return;
    capHost.replaceWith(Card({ label: 'Made from chats', children: [capRow(cap, abort.signal)] }));
  });
  root.append(h('h2', { text: 'Bots' }), h('p', { text: 'Preferences for this device.' }), Card({ label: 'Interface', children: [
    choose('interface', 'Interface', [['simple', 'Simple'], ['advanced', 'Advanced']]),
    choose('sendKey', 'Send key', [['enter', 'Enter'], ['shift-enter', 'Shift + Enter'], ['mod-enter', 'Ctrl or Cmd + Enter']]),
    choose('width', 'Chat width', [['default', 'Default'], ['wide', 'Wide'], ['full', 'Full']]),
    choose('font', 'Chat font', [['inter', 'Inter'], ['system', 'System'], ['serif', 'Serif']]),
    toggle('bubbles', 'Colour user bubbles'), toggle('threads', 'Show threads'), toggle('pins', 'Pinned circles'), densityRow, toggle('runCard', 'Run card'), toggle('universalPins', 'Universal pins', 'In Advanced, pinned bots from every team stay at the top of the sidebar while the rest scrolls.'), toggle('tools', 'Show tool calls'),
  ] }), Card({ label: 'New bots', children: [defaults, h('label', { class: 'bots-row' }, [h('span', { text: 'Thread concurrency' }), concurrency])] }), capHost,
  Card({ label: 'Get started', children: [Button({ label: 'Replay tour', onClick: () => replay(() => import('./botsTour.js'), 'tour') }),
    Button({ label: 'Replay welcome', onClick: () => replay(() => import('./botsWelcome.js'), 'welcome') }),
    Button({ label: 'Check setup', onClick: async () => {
      try { const module = await import('./botsSetupChecklist.js'); if (!dead) { setupHandle?.destroy(); setupHandle = await module.mount(setupHost, { signal: abort.signal }); } }
      catch { if (!dead) status.textContent = 'Setup checklist could not load. Try again.'; }
    } })] }), status);
  const setupHost = h('div'); let setupHandle = null; root.append(setupHost); host.replaceChildren(root);
  api('/api/agents/defaults', { signal: abort.signal, toast: false }).then(data => { if (!dead) { saved = data.defaults || {}; concurrency.value = String(saved.thread_limit || 3); concurrency.disabled = false; } })
    .catch(() => { if (!dead) status.textContent = 'New bot defaults could not load. Reopen this page to try again.'; });
  const destroy = () => { dead = true; abort.abort(); setupHandle?.destroy(); root.remove(); };
  ctx.signal?.addEventListener('abort', destroy, { once: true });
  return { destroy, refresh: applyBotsPrefs, flush: async () => ({ ok: true }) };
}
