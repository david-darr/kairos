// Kip's sidebar row, as data (Kip K2, 2026-12-04). Pure: no DOM, no network, so Node can test it
// (scripts/test_kip_row_model.cjs). kipCompanion.js reads GET /api/front-desk/companion; kipRow.js draws this.
//
// The row is Kip's face (a static image) and its name, on one line; `sub` is the row's tooltip (2026-12-04, it was a second line). At the right: a gold dot when Kip left a
// note that is unread, a count when things need the person. Both never show at once; the count wins, because it asks for
// more than a note does.

const UNNAMED = 'Your Kip';

// The count as the sidebar shows it: nothing for none, 99+ for a lot.
export const countText = value => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? (n > 99 ? '99+' : String(n)) : '';
};

// The row's tooltip. A paused Kip says so first, then what needs the person, then a note.
export function rowSub(companion) {
  const c = companion || {};
  if (c.status === 'paused') return 'Paused';
  if (Number(c.needs_count) > 0 || c.status === 'needs') return 'Needs you';
  if (Number(c.unread) > 0) return 'Left you a note';
  return c.named ? 'Your Kip' : '';
}

// Everything the row draws, from one companion record. A missing record gives null: no row.
export function rowModel(companion) {
  if (!companion || typeof companion !== 'object' || !companion.bot_id) return null;
  const name = String(companion.display_name || (companion.named ? companion.name : UNNAMED) || UNNAMED);
  const needs = Math.max(0, Math.floor(Number(companion.needs_count) || 0));
  const unread = Math.max(0, Math.floor(Number(companion.unread) || 0));
  const sub = rowSub(companion);
  const tail = needs ? { kind: 'count', text: countText(needs) } : unread ? { kind: 'dot', text: '' } : { kind: '', text: '' };
  // What a screen reader hears: the name, then the state, then the number.
  const spoken = needs ? `${needs} ${needs === 1 ? 'thing needs' : 'things need'} you` : unread ? 'left you a note' : companion.status === 'paused' ? 'paused' : '';
  return {
    name, sub, tail, needs, unread, status: companion.status || 'idle',
    // Kip's face in the row: asleep when paused, alert when it needs the person, otherwise idle.
    pose: companion.status === 'paused' ? 'sleeping' : needs ? 'needs' : 'idle',
    aria: spoken ? `${name}, ${spoken}` : name,
    // The same stored look and picture the chat header draws.
    agent: { id: companion.bot_id, builtin: 'front_desk', name, avatar: companion.avatar || companion.look || null, avatar_image: companion.picture || null },
    key: JSON.stringify([name, sub, tail, companion.avatar || companion.look, companion.picture?.asset_id, companion.status]),
  };
}

// The one status line in the chat header and at the top of Details: what Kip is doing now, or when it last looked. It is never stale
// (2026-12-04; it read "Checked your day 29 days ago"): a check from an earlier day says "Not checked today", and a Kip that has never
// checked says nothing at all.
export function statusLine(companion, now = Date.now()) {
  const c = companion || {};
  if (c.status === 'paused') return 'Paused';
  if (c.status === 'working') return 'Working on something for you';
  if (c.status === 'needs') return Number(c.needs_count) === 1 ? 'One thing needs you' : `${Number(c.needs_count) || 'Some'} things need you`;
  const at = Number(c.last_check_at);
  if (!Number.isFinite(at) || at <= 0) return '';
  const then = new Date(at * 1000), today = new Date(now);
  const sameDay = then.getFullYear() === today.getFullYear() && then.getMonth() === today.getMonth() && then.getDate() === today.getDate();
  return sameDay ? `Checked your day ${ago(at, now)}` : 'Not checked today';
}

// "just now", "12 minutes ago", "3 hours ago", "2 days ago". `at` is in seconds, `now` in milliseconds.
export function ago(at, now = Date.now()) {
  const seconds = Math.max(0, Math.floor(now / 1000 - Number(at)));
  if (seconds < 90) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? 'an hour ago' : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}
