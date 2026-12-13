// The New chat cards, as pure logic (no DOM): how a board of cards is packed into full rows, how each
// source's data becomes what a card draws, and what a tab's card may carry. Tested by
// scripts/test_home_cards.cjs; the drawing is homeCards.js.
import { modelGroups, SIGN_IN, tokensCopy, pctText } from './quotaReadings.js';
import { monthGrid, WEEKDAY_LETTERS } from './calendarWeek.js';
import { HOME_SECTIONS } from './layout.js';

// ---- The board's packer ----------------------------------------------------
// A card is one column wide (size 's') or two ('m'). The board is 3 columns wide, 2 on a medium board
// and 1 on a phone. Spans are counted in sixths so any row can be split evenly: at 3 columns a short
// row of two cards gives each 3 sixths, a lone card 6; at 2 columns a lone card takes both. So every row
// is filled edge to edge, whatever the cards, and the cards of a row share one height (a grid row).
export const SIXTHS = 6;
export const BOARD_COLUMNS = [1, 2, 3];

const widthOf = (card, columns) => {
  const unit = SIXTHS / columns;
  return card && card.size === 'm' ? Math.min(SIXTHS, unit * 2) : unit;
};

// cards: [{id, size?}] in board order. Returns rows of [{id, span}] (span in sixths), order kept.
export function packRows(cards, columns) {
  if (!BOARD_COLUMNS.includes(columns)) throw new RangeError('columns must be 1, 2 or 3');
  const rows = [];
  let row = [], used = 0;
  const close = () => {
    if (!row.length) return;
    // The row has a gap (the next card did not fit, or the board ran out): share it between the cards.
    let gap = SIXTHS - used;
    const each = Math.floor(gap / row.length);
    row.forEach(item => { item.span += each; });
    gap -= each * row.length;
    for (let i = 0; gap > 0; i++, gap--) row[i % row.length].span += 1;
    rows.push(row); row = []; used = 0;
  };
  for (const card of cards) {
    const width = widthOf(card, columns);
    if (used + width > SIXTHS) close();
    row.push({ id: card.id, span: width }); used += width;
    if (used === SIXTHS) close();
  }
  close();
  return rows;
}

// {id: {1: span, 2: span, 3: span}}: what the board's CSS needs for every column count.
export function packBoard(cards) {
  const spans = {};
  for (const columns of BOARD_COLUMNS) for (const row of packRows(cards, columns)) for (const item of row) (spans[item.id] ||= {})[columns] = item.span;
  return spans;
}

// How many columns a board this wide (px) has. Matches the container queries in redesign-newchat.css.
export const columnsFor = width => width >= 760 ? 3 : width >= 500 ? 2 : 1;

// ---- Which cards exist -----------------------------------------------------
// The cards the app itself draws: layout.js owns the list (ids, order, which start on).
export const CARD_DEFS = HOME_SECTIONS.map(d => ({ id: d.id, name: d.label, hint: d.hint, group: d.group, on: !!d.on }));
export const CARD_GROUPS = [{ id: 'builtin', title: 'Built in' }, { id: 'kairos', title: 'Kairos tabs' }, { id: 'yours', title: 'Your tabs' }];

// Customize's list: every card in its group, with its switch. `tabCards` are the cards approved tabs
// offer now (from /api/home/tab-cards); a saved tab card whose tab is off is not listed.
export function customizeGroups({ order, hidden, tabCards = [] }) {
  const rows = [...CARD_DEFS.map(d => ({ id: d.id, name: d.name, hint: d.hint, group: d.group })),
    ...tabCards.map(c => ({ id: c.id, name: c.title, hint: c.tab_name ? `From ${c.tab_name}` : 'From a tab', group: c.shipped ? 'kairos' : 'yours' }))];
  const rank = id => { const at = order.indexOf(id); return at < 0 ? Infinity : at; };
  return CARD_GROUPS.map(g => ({ ...g, items: rows.filter(r => r.group === g.id).sort((a, b) => rank(a.id) - rank(b.id)).map(r => ({ ...r, on: !hidden.includes(r.id) })) }))
    .filter(g => g.items.length);
}

// The cards on the board, in order: on, and with data (a card whose source has nothing is left out).
export function boardCards({ order, hidden, available }) {
  return order.filter(id => !hidden.includes(id) && available(id));
}

// Move a card one place among the cards that are shown (Move up and Move down).
export function moveCard(order, hidden, id, delta) {
  const shown = order.filter(x => !hidden.includes(x));
  const from = shown.indexOf(id), to = from + delta;
  if (from < 0 || to < 0 || to >= shown.length) return order.slice();
  const neighbour = shown[to];
  const next = order.filter(x => x !== id);
  next.splice(next.indexOf(neighbour) + (delta > 0 ? 1 : 0), 0, id);
  return next;
}

// Put a card at a place in the shown cards (a drag onto the board, or a drop slot).
export function placeCard(order, hidden, id, index) {
  const shown = order.filter(x => x !== id && !hidden.includes(x));
  const next = order.filter(x => x !== id);
  if (index >= shown.length) {  // after the last shown card
    next.splice(shown.length ? next.indexOf(shown.at(-1)) + 1 : next.length, 0, id);
    return next;
  }
  next.splice(next.indexOf(shown[Math.max(0, index)]), 0, id);
  return next;
}

// ---- Model usage -----------------------------------------------------------
export const RING = { outer: 33, inner: 23, size: 76 };
export function ringDash(radius, fraction) {
  const circumference = 2 * Math.PI * radius, f = Math.max(0, Math.min(1, Number(fraction) || 0));
  return `${(circumference * f).toFixed(1)} ${circumference.toFixed(1)}`;
}

// When a window resets, short: a clock time within a day, a weekday within the week, else the date.
export function resetShort(ms, now = Date.now(), locale) {
  if (!ms) return '';
  const diff = ms - now;
  if (diff <= 0) return 'now';
  const d = new Date(ms);
  if (diff < 24 * 3600e3) return d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  if (diff < 7 * 86400e3) return d.toLocaleDateString(locale, { weekday: 'short' });
  return d.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
}

// One row per model group (Home's card shows five; the chat's usage popover passes Infinity for all). A model without
// a 5-hour or weekly figure shows what it has.
export function usageRows(models = [], now = Date.now(), locale, limit = 5) {
  return modelGroups(models).slice(0, limit).map(group => {
    const windows = group.snap?.windows || [];
    const hour = windows.find(w => w.id === 'session') || null;
    const week = windows.find(w => w.id === 'weekly') || null;
    const others = windows.filter(w => w !== hour && w !== week);
    const lines = [];
    const line = (kind, label, w) => lines.push({ kind, text: `${label} ${pctText(w.used)}%${w.resets_at ? ` · resets ${resetShort(w.resets_at, now, locale)}` : ''}` });
    if (hour) line('hour', '5-hour', hour);
    if (week) line('week', 'Weekly', week);
    for (const w of others) line('other', w.label, w);
    if (!lines.length) {
      if (group.status === 'needs_sign_in') lines.push({ kind: 'note', text: SIGN_IN[group.provider] || 'Sign in to see usage.' });
      else lines.push({ kind: 'note', text: tokensCopy(group.recorded) });
    }
    return { id: group.id, name: group.name, mark: { provider: group.provider, mark: group.mark, id: group.id, name: group.name },
      week: week ? week.used : null, hour: hour ? hour.used : null, lines,
      aria: `${group.name}: ${[week && `weekly ${pctText(week.used)} percent`, hour && `5-hour ${pctText(hour.used)} percent`].filter(Boolean).join(', ') || lines[0].text}` };
  });
}

// ---- Calendar --------------------------------------------------------------
const pad = n => String(n).padStart(2, '0');
export const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
// A date-only value is a local day, not a UTC instant.
export const eventStart = e => new Date(/^\d{4}-\d{2}-\d{2}$/.test(e.start) ? `${e.start}T00:00:00` : e.start);
const dotOf = e => e.source === 'google' ? 'blue' : e.source === 'note' ? 'gold' : 'green';

// The month like the iPhone's CalMonthGrid, Sunday first: letters, day cells with up to 2 dots and "+n",
// today marked, and the next 2 events below.
export function calendarModel({ now = new Date(), events = [] } = {}) {
  const grid = monthGrid(now.getFullYear(), now.getMonth());
  const byDay = new Map();
  for (const e of events) {
    const at = eventStart(e);
    if (Number.isNaN(+at) || at.getFullYear() !== now.getFullYear() || at.getMonth() !== now.getMonth()) continue;
    if (!byDay.has(at.getDate())) byDay.set(at.getDate(), []);
    byDay.get(at.getDate()).push(e);
  }
  const todayKey = dayKey(now);
  const cells = grid.cells.map(day => {
    if (day === null) return { day: null };
    const list = byDay.get(day) || [];
    const key = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(day)}`;
    return { day, key, today: key === todayKey, dots: list.slice(0, 2).map(dotOf), more: Math.max(0, list.length - 2), count: list.length };
  });
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const next = events.filter(e => !e.completed).map(e => ({ e, at: eventStart(e) }))
    .filter(({ e, at }) => !Number.isNaN(+at) && (e.all_day ? at >= startOfToday : at >= now))
    .sort((a, b) => a.at - b.at).slice(0, 2).map(({ e, at }) => {
      const same = dayKey(at) === todayKey;
      const clock = at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
      const weekday = at.toLocaleDateString(undefined, { weekday: 'short' });
      return { title: String(e.title || 'Untitled'), when: e.all_day ? (same ? 'All day' : weekday) : (same ? clock : `${weekday} ${clock}`), key: dayKey(at) };
    });
  return { month: now.toLocaleDateString(undefined, { month: 'long' }), year: now.getFullYear(), letters: WEEKDAY_LETTERS, cells, next,
    todayCount: (byDay.get(now.getDate()) || []).length };
}

// ---- Vault -----------------------------------------------------------------
// Fixed spots for the little map; only links the vault really has are drawn between them.
const MAP_SPOTS = [[70, 30, 6], [44, 18, 5], [20, 40, 4], [92, 14, 3.5], [52, 52, 4], [96, 50, 4], [80, 62, 3]];
export function vaultModel(graph) {
  if (!graph) return null;
  const nodes = graph.nodes || [];
  const notes = nodes.filter(n => n.type === 'note'), folders = nodes.filter(n => n.type === 'folder');
  const degree = new Map();
  const links = (graph.edges || []).filter(e => e.kind === 'link');
  for (const e of links) for (const id of [e.source, e.target]) degree.set(id, (degree.get(id) || 0) + 1);
  const hubs = [...degree].sort((a, b) => b[1] - a[1]).slice(0, MAP_SPOTS.length).map(([id]) => id);
  const spot = new Map(hubs.map((id, i) => [id, MAP_SPOTS[i]]));
  const lines = links.filter(e => spot.has(e.source) && spot.has(e.target) && e.source !== e.target)
    .map(e => [spot.get(e.source), spot.get(e.target)]);
  const recent = notes.slice().sort((a, b) => (b.mtime || 0) - (a.mtime || 0)).slice(0, 3)
    .map(n => ({ id: n.id, name: String(n.name || n.id).replace(/\.md$/i, '') }));
  return { notes: notes.length, folders: folders.length, recent,
    points: hubs.map((id, i) => ({ x: MAP_SPOTS[i][0], y: MAP_SPOTS[i][1], r: MAP_SPOTS[i][2], tone: i % 3 })), lines };
}

// ---- Kairos tab cards (Notes, Library, Mail, Automations) ---------------------
const age = (value, now) => {
  const t = Date.parse(value);
  if (Number.isNaN(t)) return '';
  const m = Math.max(0, Math.floor((now - t) / 60000));
  return m < 60 ? `${Math.max(1, m)}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
};
const fromName = value => {
  const text = String(value || '').trim();
  const quoted = /^"?([^"<]+?)"?\s*(<[^>]*>)?$/.exec(text);
  return (quoted ? quoted[1] : text).trim() || 'Unknown sender';
};
const clockOf = (iso, now) => {
  const d = new Date(iso);
  if (Number.isNaN(+d)) return '';
  return d.toDateString() === new Date(now).toDateString() ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { weekday: 'short' });
};

// view models keyed by card id; a missing key means the source has nothing and the card is not shown.
export function overviewCards(overview = {}, now = Date.now()) {
  const out = {};
  const n = overview.notes;
  if (n) out.notes = { badge: `${n.overdue + n.due_today} due`, figure: String(n.open), caption: `open${n.overdue ? ` · ${n.overdue} overdue` : ''}`,
    items: n.items.map(i => ({ text: i.title, tone: i.tone })) };
  const l = overview.library;
  if (l) out.library = { badge: l.new_week ? `${l.new_week} new this week` : 'Nothing new this week', tiles: l.items.slice(0, 3).map(i => i.kind || 'DOC'),
    caption: l.items.map(i => i.title).join(' · ') };
  const m = overview.mail;
  if (m) out.mail = { badge: `${m.accounts} account${m.accounts === 1 ? '' : 's'}`, figure: String(m.flagged), caption: 'need a reply',
    items: m.items.map(i => ({ text: fromName(i.from), age: age(i.date, now) })) };
  const a = overview.automations;
  if (a) out.tasks = { badge: `${a.runs_today} run${a.runs_today === 1 ? '' : 's'} today`,
    items: a.items.map(i => ({ text: i.name, state: i.state, meta: i.state === 'running' ? 'running' : i.state === 'failed' ? 'failed' : clockOf(i.when, now) })) };
  return out;
}

// ---- A tab's card ----------------------------------------------------------
// What a tab may give the board (core/home_cards.py validates it again): plain text and numbers in one
// of five kinds. Nothing here is markup; the host draws it with textContent. Null for a shape it does not know.
const TONES = new Set(['default', 'warn', 'danger', 'ok']);
const str = (v, n) => String(v ?? '').slice(0, n);
const tone = v => TONES.has(v) ? v : 'default';
export function customCardView(card) {
  if (!card || typeof card !== 'object') return null;
  const base = { id: str(card.id, 120), title: str(card.title, 40), size: card.size === 'm' ? 'm' : 's', slug: str(card.slug, 64), tab: str(card.tab_name, 40),
    detail: card.detail ? str(card.detail, 80) : '' };
  switch (card.kind) {
    case 'stat': return { ...base, kind: 'stat', value: str(card.value, 12), label: str(card.label, 40) };
    case 'progress': {
      const total = Number(card.total) > 0 ? Number(card.total) : 1, value = Math.max(0, Number(card.value) || 0);
      return { ...base, kind: 'progress', value, total, label: str(card.label, 40), fraction: Math.min(1, value / total) };
    }
    case 'list': return { ...base, kind: 'list', empty: str(card.empty_text || 'Nothing here yet.', 80),
      rows: (Array.isArray(card.rows) ? card.rows : []).slice(0, 5).map(r => ({ title: str(r.title, 80), meta: str(r.meta, 80), badge: str(r.badge, 20), tone: tone(r.tone) })) };
    case 'figures': return { ...base, kind: 'figures',
      figures: (Array.isArray(card.figures) ? card.figures : []).slice(0, 4).map(f => ({ value: str(f.value, 12), label: str(f.label, 24), tone: tone(f.tone) })) };
    case 'tiles': return { ...base, kind: 'tiles', empty: str(card.empty_text || 'Nothing here yet.', 80),
      tiles: (Array.isArray(card.tiles) ? card.tiles : []).slice(0, 4).map(t => ({ title: str(t.title, 24), badge: str(t.badge, 16), tone: tone(t.tone) })) };
    default: return null;
  }
}
