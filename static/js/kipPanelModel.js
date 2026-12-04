// Kip's Details panel, as data (Kip K4, 2026-12-04). Pure: no DOM, no network; tested by scripts/test_kip_panel_model.cjs.
// kipPanel.js reads GET /api/front-desk/panel (services/front_desk_panel.py) and /api/front-desk/watch and draws these.

const PROVIDERS = { google: { letter: 'G', title: 'Google' }, microsoft: { letter: 'M', title: 'Microsoft 365' } };

// "Active 12 minutes ago" under the name; paused and not-yet-checking say so.
export function activeLine(companion, panel, now = Date.now(), ago = () => '') {
  if (companion?.status === 'paused') return 'Paused';
  const at = Number(panel?.active_at ?? companion?.last_check_at);
  return Number.isFinite(at) && at > 0 ? `Active ${ago(at, now)}` : 'Not active yet';
}

// One row per connected account: the provider's name, the address and "read only", and the chips for what Kip may read there.
export function accountRows(accounts) {
  return (Array.isArray(accounts) ? accounts : []).map(item => {
    const known = PROVIDERS[item?.provider] || { letter: '?', title: 'Account' };
    const read = item?.read || {};
    return { id: String(item?.id || ''), provider: item?.provider, letter: known.letter, title: known.title,
      detail: [item?.address, item?.error ? 'Needs attention' : 'read only'].filter(Boolean).join(' · '),
      chips: [['mail', 'Mail'], ['calendar', 'Calendar'], ['files', 'Files']].map(([key, label]) => ({ key, label, on: !!read[key] })) };
  });
}

// "Files and screen: no access" for this computer; "Paired · seen 3 hours ago" for a phone.
export function deviceLine(device, now = Date.now(), ago = () => '') {
  if (device?.kind === 'phone') return device.last_seen_at ? `Paired · seen ${ago(device.last_seen_at, now)}` : 'Paired';
  return device?.access ? 'This computer · files and screen: access on' : 'This computer · files and screen: no access';
}

export function quietLine(quiet) {
  if (!quiet || !quiet.enabled) return 'Off. Set in Reach me.';
  return `${quiet.start} to ${quiet.end} (from Reach me)`;
}

// The switch is on only while the watch is running.
export const dailyOn = watch => !!(watch && watch.enabled && watch.state === 'working');

// A time next to an activity line: the clock time today, "Yesterday", else the date.
export function activityLabel(at, now = new Date()) {
  const when = new Date(Number(at) * 1000);
  if (Number.isNaN(when.getTime())) return '';
  const day = date => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const gap = Math.round((day(now) - day(when)) / 86400000);
  if (gap === 0) return `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
  if (gap === 1) return 'Yesterday';
  return when.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
