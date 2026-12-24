// "Show calls in the notch" (2.4.0 Notch redesign, host feature notch_calls; Designs/Call setup/spec.md, "Call settings
// during a call"): the one row the Call settings card and Settings > Models and voice > Calls both show. On, a call in a
// chat shows in the notch instead of the floating call (electron/call-float.js keeps the choice in
// userData/call-notch.json). Windows only, as the notch is; with the notch off the row is dim and says where to turn it on.

// What the row shows: null when it has no place here (not the desktop app on Windows, or the host feature off). Pure.
export function notchRowModel({ desktop, windows, feature, notchOn, inNotch }) {
  if (!desktop || !windows || !feature) return null;
  return { on: !!inNotch && !!notchOn, enabled: !!notchOn, title: 'Show calls in the notch',
    sub: notchOn ? 'Instead of the floating call' : 'Turn the notch on in Settings › Appearance' };
}

// Whether this window may offer it: the desktop shell's call bridge, on Windows, with the host feature on.
export async function readNotchRow({ jarvis = globalThis.window?.jarvis, fetchJson } = {}) {
  const bridge = jarvis?.callFloat;
  if (!bridge?.notchSetting || !jarvis?.usageOverlay?.state) return null;
  const [features, overlay, setting] = await Promise.all([
    fetchJson('/api/notch/features').catch(() => null), jarvis.usageOverlay.state().catch(() => null), bridge.notchSetting().catch(() => null)]);
  return notchRowModel({ desktop: true, windows: overlay?.supported === true, feature: features?.calls === true,
    notchOn: overlay?.visible === true, inNotch: setting?.inNotch === true });
}

// Change the setting; the switch shows what main kept (electron/call-float.js call-notch:set).
async function save(jarvis, on) {
  const saved = await jarvis?.callFloat?.setNotchSetting?.(on).catch(() => null);
  if (!saved || typeof saved.inNotch !== 'boolean') throw new Error('not saved');
  return saved.inNotch;
}

// The Call settings card's row (the calls session's static/js/callSettings.js, 'card'): its own row markup.
export function cardRow(model, { jarvis = globalThis.window?.jarvis } = {}) {
  const row = document.createElement('div');
  row.className = 'chat-call-set-row';
  row.dataset.setting = 'call-in-notch';
  if (!model.enabled) row.dataset.dim = 'true';
  const text = document.createElement('span'); text.className = 'chat-call-set-text';
  const title = document.createElement('span'); title.textContent = model.title;
  const sub = document.createElement('span'); sub.className = 'chat-call-set-sub'; sub.textContent = model.sub;
  text.append(title, sub);
  const toggle = document.createElement('button');
  toggle.type = 'button'; toggle.className = 'chat-call-set-switch'; toggle.setAttribute('role', 'switch');
  toggle.setAttribute('aria-label', model.title); toggle.setAttribute('aria-checked', String(model.on));
  toggle.disabled = !model.enabled;
  // Acts at once; there is no Save.
  toggle.addEventListener('click', async () => {
    const want = toggle.getAttribute('aria-checked') !== 'true';
    toggle.disabled = true;
    try { toggle.setAttribute('aria-checked', String(await save(jarvis, want))); } catch { /* unchanged */ }
    toggle.disabled = !model.enabled;
  });
  row.append(text, toggle);
  return row;
}

// Settings > Models and voice > Calls: the settings kit's row and switch.
export function settingsRow(model, { kit, jarvis = globalThis.window?.jarvis }) {
  const control = kit.toggle({ checked: model.on, label: model.title, disabled: !model.enabled,
    onChange: async on => { const kept = await save(jarvis, on); if (kept !== on) throw new Error('not kept'); } });
  return kit.row({ title: model.title, description: model.sub, control, attrs: { 'data-setting': 'call-in-notch' } });
}

const fetchJson = url => fetch(url, { credentials: 'same-origin', cache: 'no-store' }).then(r => (r.ok ? r.json() : null));

// The rows the calls session's Call settings card and Settings "Calls" group ask for (static/js/callSettings.js
// addCallSettingRow: make({ where }) gives a node or null; first in both places).
export async function makeRowFor({ where }, { jarvis = globalThis.window?.jarvis } = {}) {
  const model = await readNotchRow({ jarvis, fetchJson });
  if (!model) return null;
  if (where === 'card') return cardRow(model, { jarvis });
  return settingsRow(model, { kit: await import('./settingsKit.js'), jarvis });
}
export const makeRow = ({ where }) => makeRowFor({ where });

// Loaded by the desktop shell's windows only (static/js/notchNavigate.js), so nothing changes elsewhere.
export async function register() { (await import('./callSettings.js')).addCallSettingRow(makeRow); }
