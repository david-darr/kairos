// Kip's Details panel, as data (Kip K4, 2026-12-04). Pure: no DOM, no network; tested by scripts/test_kip_panel_model.cjs.
// kipPanel.js reads GET /api/front-desk/panel (services/front_desk_panel.py) and /api/front-desk/watch and draws these.

const PROVIDERS = { google: { letter: 'G', title: 'Google' }, microsoft: { letter: 'M', title: 'Microsoft 365' } };

// One row per connected account: the provider's name, the address and "read only", and a switch for each of Mail, Calendar, Files and
// Contacts (K7). A switch is on only when the provider allows the read AND Kip's own switch is on; `can` is false when the provider has
// not allowed it (add the account again with that box ticked) or cannot offer it (`unavailable`, with the provider's own words in `why`).
export function accountRows(accounts) {
  return (Array.isArray(accounts) ? accounts : []).map(item => {
    const known = PROVIDERS[item?.provider] || { letter: '?', title: 'Account' };
    const read = item?.read || {}, switches = item?.switches || null, unavailable = item?.unavailable || {};
    return { id: String(item?.id || ''), provider: item?.provider, letter: known.letter, title: known.title,
      detail: [item?.address, item?.error ? 'Needs attention' : 'read only'].filter(Boolean).join(' · '),
      chips: [['mail', 'Mail'], ['calendar', 'Calendar'], ['files', 'Files'], ['contacts', 'Contacts']].map(([key, label]) => {
        const can = !!read[key] && !unavailable[key];
        return { key, label, on: !!read[key] && (switches ? !!switches[key] : true) && !unavailable[key], can,
          why: unavailable[key] ? String(unavailable[key]) : read[key] ? '' : 'Not allowed on this account yet. Add the account again with this box ticked.' };
      }) };
  });
}

// The cost line and the choices of the daily note's model (GET /api/front-desk/daily): "Fast model (automatic)" until one is picked.
export function dailyModels(daily) {
  const list = Array.isArray(daily?.models) ? daily.models : [];
  return { choices: list.map(item => ({ id: String(item.id), name: String(item.name || item.model || item.id) })), picked: daily?.model_endpoint_id || '',
    cost: String(daily?.cost_line || '') };
}

// What writes the note until one is picked; an API key costs money each time, so then it is named.
export function dailyAuto(daily) {
  return daily?.model?.kind === 'api' ? `${daily.model.name || 'Your API key'} (automatic, API key: costs money each time)` : 'Fast model (automatic)';
}

// "Files and screen: no access" for this computer; "Paired · seen 3 hours ago" for a phone.
export function deviceLine(device, now = Date.now(), ago = () => '') {
  if (device?.kind === 'phone') return device.last_seen_at ? `Paired · seen ${ago(device.last_seen_at, now)}` : 'Paired';
  return device?.access ? 'This computer · files and screen on' : 'This computer · no file or screen access';
}

export function quietLine(quiet) {
  if (!quiet || !quiet.enabled) return 'Off';
  return `${quiet.start} to ${quiet.end}`;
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

// Recent activity, de-duplicated (2026-12-04): the same line said many times ("Daily content cycle: Finished", again and again) is one
// row with a count and the time of the newest. `routines` are the day's routine runs from the brief ({text, note}); they have no time of
// their own, so they follow the timed rows. Newest first; `limit` rows show until the person asks for all of them.
export function groupActivity(activity, routines = [], limit = 5) {
  const groups = new Map();
  const changes = [];
  const add = (text, at) => {
    const key = String(text || '').replace(/\s+/g, ' ').trim();
    if (!key) return;
    const found = groups.get(key);
    const when = Number.isFinite(Number(at)) && Number(at) > 0 ? Number(at) : 0;
    if (found) { found.count += 1; found.at = Math.max(found.at, when); }
    else groups.set(key, { text: key, at: when, count: 1 });
  };
  for (const item of Array.isArray(activity) ? activity : []) {
    // A change that can be undone, or was, keeps its own line (host feature kip_activity_undo): two of the same words are two changes.
    if (item?.undo && item.undo_state) changes.push({ text: String(item.text || '').replace(/\s+/g, ' ').trim(), at: Number(item.at) || 0, count: 1, undo: String(item.undo), undoState: item.undo_state });
    else add(item?.text, item?.at);
  }
  for (const run of Array.isArray(routines) ? routines : []) add([run?.text, run?.note].filter(Boolean).join(': '), 0);
  const rows = [...groups.values(), ...changes].sort((a, b) => (b.at || 0) - (a.at || 0));
  return { rows, shown: rows.slice(0, limit), more: Math.max(0, rows.length - limit) };
}

// The look in words, for the row that opens the editor: "Round, ink, pill eyes".
export function lookWords(look, names = {}) {
  if (!look || typeof look !== 'object') return '';
  const colour = look.color === 'ink' ? 'ink' : String(names.colors?.[String(look.color || '').replace('#', '').toLowerCase()] || '').toLowerCase();
  const parts = [names.shapes?.[look.shape] || '', colour, look.eyes ? `${String(names.eyes?.[look.eyes] || look.eyes).toLowerCase()} eyes` : ''].filter(Boolean);
  const line = parts.join(', ');
  return line ? line[0].toUpperCase() + line.slice(1) : '';
}

// Is the morning note on: true, false, or null when nothing says so. The daily record is the setting; the watch record carries the
// same value, so a failed daily read still shows what is saved instead of an On that is not true.
export function morningNoteOn(daily, watch) {
  if (daily) return daily.morning_on !== false;
  const saved = watch?.morning?.on;
  return typeof saved === 'boolean' ? saved : null;
}
