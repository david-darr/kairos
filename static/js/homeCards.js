// The New chat cards (2026-11-17): "At a glance" and a board of cards under the composer, with Customize
// (a drawer to switch cards on, reorder them and drag them in) and the leave animation that clears the
// board when the first message is sent. The logic (packing, data shaping, a tab card's contract) is
// homeCardsModel.js; this file draws it. Cards are built with textContent only: nothing a tab or a mail
// supplies is ever parsed as markup.
import { api, el } from './api.js';
import { loadQuotas } from './kairosParts.js';
import { modelLogo } from './notchModelMarks.js';
import { mountSafetyBanner } from './safetyBanner.js';
import { settingsOpen } from './settingsOpen.js';
import { getLayout, saveLayout, homeLayout, setHomeCards, knownHomeCards } from './layout.js';
import { packBoard, boardCards, customizeGroups, moveCard, placeCard, usageRows, calendarModel, vaultModel,
  overviewCards, customCardView, ringDash, RING, CARD_DEFS } from './homeCardsModel.js';

const NS = 'http://www.w3.org/2000/svg';
const MIME = 'text/x-kairos-card';
const REFRESH_MS = 60000;
const navigate = (tab, options = {}) => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab, ...options } }));
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function svg(tag, attrs = {}, kids = []) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  for (const kid of kids) node.append(kid);
  return node;
}

// A card's frame: the title row (title and a link into its tab) and a body.
function frame(id, title, { link, to, toOptions, label, display = false, extra } = {}) {
  const head = el('div', { class: 'nc-card-head' }, [el('h2', { class: display ? 'nc-title nc-title-display' : 'nc-title', text: title })]);
  if (extra) head.append(el('span', { class: 'nc-badge', text: extra }));
  if (link) head.append(el('button', { type: 'button', class: 'nc-link', text: link, 'aria-label': label || `Open ${link}`, onclick: () => navigate(to, toOptions) }));
  const card = el('section', { class: 'nc-card', 'data-card': id, 'aria-label': title }, [head]);
  return card;
}
const dot = kind => el('i', { class: `nc-dot nc-dot-${kind}`, 'aria-hidden': 'true' });
const skeleton = () => [el('div', { class: 'skeleton skeleton-line' }), el('div', { class: 'skeleton skeleton-line' })];
const note = text => el('p', { class: 'nc-note', role: 'status', text });

// ---- The built-in cards ------------------------------------------------------
function usageCard(data) {
  const card = frame('usage', 'Model usage', { link: 'Models', to: 'settings', label: 'Open model settings' });
  if (data.quotas === undefined) { card.append(...skeleton()); return card; }
  if (data.quotas === null) { card.append(note('Could not load model usage.')); return card; }
  const rows = usageRows(data.quotas.models || []);
  if (!rows.length) { card.append(note('No models connected yet.')); return card; }
  const list = el('div', { class: 'nc-usage' });
  for (const row of rows) {
    const ring = svg('svg', { class: 'nc-ring', width: 76, height: 76, viewBox: '0 0 76 76', role: 'img', 'aria-label': row.aria }, [
      svg('circle', { class: 'nc-ring-track', cx: 38, cy: 38, r: RING.outer }),
      svg('circle', { class: 'nc-ring-week', cx: 38, cy: 38, r: RING.outer, 'stroke-dasharray': ringDash(RING.outer, row.week ?? 0), transform: 'rotate(-90 38 38)' }),
      svg('circle', { class: 'nc-ring-track', cx: 38, cy: 38, r: RING.inner }),
      svg('circle', { class: 'nc-ring-hour', cx: 38, cy: 38, r: RING.inner, 'stroke-dasharray': ringDash(RING.inner, row.hour ?? 0), transform: 'rotate(-90 38 38)' }),
    ]);
    const ringBox = el('span', { class: 'nc-ring-box' }, [ring, el('span', { class: 'nc-ring-logo' }, [modelLogo(row.mark, 22)])]);
    list.append(el('div', { class: 'nc-usage-row', 'data-model': row.id }, [ringBox, el('div', { class: 'nc-usage-text' }, [
      el('span', { class: 'nc-usage-name', text: row.name }),
      ...row.lines.map(line => el('span', { class: `nc-line nc-line-${line.kind}` }, [line.kind === 'note' ? null : dot(line.kind === 'hour' ? 'hour' : 'week'), line.text])),
    ])]));
  }
  card.append(list);
  return card;
}

function calendarCard(data) {
  const now = new Date();
  const model = calendarModel({ now, events: Array.isArray(data.events) ? data.events : [] });
  const card = frame('calendar', model.month, { link: 'Calendar', to: 'calendar', display: true, label: 'Open Calendar' });
  card.querySelector('h2').setAttribute('aria-label', `${model.month} ${model.year}`);
  const letters = el('div', { class: 'nc-weekdays', 'aria-hidden': 'true' }, model.letters.map(l => el('span', { text: l })));
  const grid = el('div', { class: 'nc-month', role: 'grid', 'aria-label': `${model.month} ${model.year}` });
  for (const cell of model.cells) {
    if (cell.day === null) { grid.append(el('span', { class: 'nc-day nc-day-blank', 'aria-hidden': 'true' })); continue; }
    const dots = el('span', { class: 'nc-dots' }, cell.dots.map(kind => el('i', { class: `nc-dot nc-dot-${kind}` })));
    if (cell.more) dots.append(el('b', { class: 'nc-more', text: `+${cell.more}` }));
    grid.append(el('button', { type: 'button', class: 'nc-day' + (cell.today ? ' is-today' : ''), 'data-day': cell.key,
      'aria-label': `${new Date(cell.key + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}${cell.count ? `, ${cell.count} event${cell.count === 1 ? '' : 's'}` : ''}`,
      ...(cell.today ? { 'aria-current': 'date' } : {}), onclick: () => navigate('calendar', { day: cell.key }) },
    [el('span', { class: 'nc-day-num', text: String(cell.day) }), dots]));
  }
  card.append(letters, grid);
  if (data.events === undefined) card.classList.add('is-loading');
  const next = el('div', { class: 'nc-next' }, model.next.map(e => el('button', { type: 'button', class: 'nc-next-row', onclick: () => navigate('calendar', { day: e.key }) },
    [el('span', { class: 'nc-when', text: e.when }), el('span', { class: 'nc-what', text: e.title })])));
  if (model.next.length) card.append(next);
  return card;
}

function vaultCard(data) {
  const model = vaultModel(data.graph);
  const card = frame('vault', 'Vault', { display: true });
  card.classList.add('nc-card-raised');
  card.querySelector('.nc-card-head').remove();
  if (data.graph === undefined) { card.append(...skeleton()); return card; }
  const count = el('span', { class: 'nc-vault-count', text: `${model.notes} notes · ${model.folders} folder${model.folders === 1 ? '' : 's'}` });
  const title = el('h2', { class: 'nc-title nc-title-display nc-title-large', text: 'Vault' });
  const map = svg('svg', { class: 'nc-map', width: 112, height: 72, viewBox: '0 0 112 72', 'aria-hidden': 'true' }, [
    svg('g', { class: 'nc-map-lines' }, model.lines.map(([a, b]) => svg('path', { d: `M${a[0]} ${a[1]}L${b[0]} ${b[1]}` }))),
    ...model.points.map(p => svg('circle', { class: `nc-map-dot nc-map-dot-${p.tone}`, cx: p.x, cy: p.y, r: p.r })),
  ]);
  const top = el('button', { type: 'button', class: 'nc-vault-top', 'aria-label': `Vault, ${model.notes} notes. Explore your notes`, onclick: () => navigate('library', { section: 'vault' }) },
    [el('span', { class: 'nc-vault-copy' }, [title, count]), map]);
  const pill = (text, kind, options) => el('button', { type: 'button', class: `nc-pill nc-pill-${kind}`, text, onclick: () => navigate('library', { section: 'vault', ...options }) });
  card.append(top, el('div', { class: 'nc-pills' }, [pill('Browse', 'primary', {}), pill('Map', 'soft', { vaultMode: 'map' }), pill('Today', 'soft', { vaultMode: 'today' })]));
  if (model.recent.length) card.append(el('div', { class: 'nc-recent' }, [el('span', { class: 'nc-eyebrow', text: 'Recent' }),
    ...model.recent.map(n => el('button', { type: 'button', class: 'nc-recent-row', text: n.name, onclick: () => navigate('library', { section: 'vault', vaultPath: n.id }) }))]));
  return card;
}

// ---- Kairos tab cards ----------------------------------------------------------
function rowsCard(id, title, tab, view, rows) {
  const card = frame(id, title, { link: 'Open', to: tab, label: `Open ${title}`, extra: view.badge });
  if (view.figure) card.append(el('div', { class: 'nc-figure-line' }, [el('span', { class: 'nc-figure', text: view.figure }), el('span', { class: 'nc-caption', text: view.caption })]));
  card.append(el('div', { class: 'nc-rows' }, rows));
  return card;
}
const notesCard = view => rowsCard('notes', 'Notes', 'notes', view, view.items.map(i => el('button', { type: 'button', class: 'nc-row', onclick: () => navigate('notes') },
  [el('i', { class: `nc-box nc-box-${i.tone}`, 'aria-hidden': 'true' }), el('span', { class: 'nc-row-text', text: i.text })])));
const mailCard = view => rowsCard('mail', 'Mail', 'email', view, view.items.map(i => el('button', { type: 'button', class: 'nc-row nc-row-split', onclick: () => navigate('email') },
  [el('span', { class: 'nc-row-text', text: i.text }), el('span', { class: 'nc-row-meta', text: i.age })])));
const automationsCard = view => rowsCard('tasks', 'Automations', 'tasks', view, view.items.map(i => el('button', { type: 'button', class: 'nc-row', onclick: () => navigate('tasks') },
  [el('i', { class: `nc-dot nc-dot-state-${i.state}`, 'aria-hidden': 'true' }), el('span', { class: 'nc-row-text', text: i.text }), el('span', { class: `nc-row-meta nc-state-${i.state}`, text: i.meta })])));
function libraryCard(view) {
  const card = frame('library', 'Library', { link: 'Open', to: 'library', extra: view.badge, label: 'Open Library' });
  card.append(el('div', { class: 'nc-file-tiles' }, view.tiles.map(kind => el('span', { class: 'nc-file-tile', text: kind }))), el('span', { class: 'nc-caption nc-clamp', text: view.caption }));
  return card;
}

// ---- A tab's card, drawn from its data ----------------------------------------
function customCard(raw) {
  const view = customCardView(raw);
  if (!view) return null;
  const card = frame(view.id, view.title, { link: 'Open', to: view.slug, label: `Open ${view.tab || view.title}` });
  card.classList.add('nc-card-tab', `nc-kind-${view.kind}`);
  if (view.kind === 'stat') card.append(el('div', { class: 'nc-figure-line' }, [el('span', { class: 'nc-figure', text: view.value }), el('span', { class: 'nc-caption', text: view.label })]));
  if (view.kind === 'progress') {
    card.append(el('div', { class: 'nc-figure-line' }, [el('span', { class: 'nc-figure', text: `${view.value} / ${view.total}` }), el('span', { class: 'nc-caption', text: view.label })]),
      el('div', { class: 'nc-bar', role: 'progressbar', 'aria-label': view.label, 'aria-valuemin': '0', 'aria-valuemax': String(view.total), 'aria-valuenow': String(Math.min(view.value, view.total)) },
        [el('span', { style: `width:${(view.fraction * 100).toFixed(1)}%` })]));
  }
  if (view.kind === 'list') {
    if (!view.rows.length) card.append(note(view.empty));
    card.append(el('div', { class: 'nc-rows' }, view.rows.map(r => el('button', { type: 'button', class: 'nc-row nc-row-split', onclick: () => navigate(view.slug) }, [
      el('span', { class: 'nc-row-text' }, [r.title, r.meta ? el('small', { text: r.meta }) : null]),
      r.badge ? el('span', { class: `nc-chip nc-tone-${r.tone}`, text: r.badge }) : null]))));
  }
  if (view.kind === 'figures') card.append(el('div', { class: 'nc-figures' }, view.figures.map(f => el('div', { class: `nc-fig nc-tone-${f.tone}` }, [el('span', { class: 'nc-fig-value', text: f.value }), el('span', { class: 'nc-fig-label', text: f.label })]))));
  if (view.kind === 'tiles') {
    if (!view.tiles.length) card.append(note(view.empty));
    card.append(el('div', { class: 'nc-tiles' }, view.tiles.map((t, i) => el('button', { type: 'button', class: `nc-tile nc-tile-${i % 3}`, onclick: () => navigate(view.slug) }, [
      el('span', { class: 'nc-tile-title', text: t.title }), t.badge ? el('span', { class: `nc-tile-badge nc-tone-${t.tone}`, text: t.badge }) : null]))));
  }
  if (view.detail) card.append(el('span', { class: 'nc-caption', text: view.detail }));
  return card;
}

// What the cards on the board read: asked for before a tab shows Home (app.js warmPage), so they come with their data.
const wanted = () => {
  const { order, hidden } = homeLayout();
  return new Set(order.filter(id => !hidden.includes(id)));
};
function eventsPath() {
  const now = new Date(), start = new Date(now.getFullYear(), now.getMonth(), 1), end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 45);
  return `/api/calendar/events?start=${encodeURIComponent(start.toISOString())}&end=${encodeURIComponent(end.toISOString())}`;
}
export function homeReads() {
  const on = wanted();
  return ['/api/home/tab-cards', on.has('usage') && '/api/models/quotas', on.has('calendar') && eventsPath(), on.has('vault') && '/api/vault/graph',
    ['notes', 'library', 'mail', 'tasks'].some(id => on.has(id)) && '/api/home/overview'].filter(Boolean);
}
// The board's height the last time it was complete: kept free while its cards wait for their data (the app's start), so the
// greeting and the prompt stand where they will stay.
const ROOM = 'kairos.homeBoard';
const boardRoom = () => { try { const [wide, high] = JSON.parse(localStorage.getItem(ROOM)) || []; return wide === innerWidth ? high : 0; } catch { return 0; } };

// ---- The board and its drawer --------------------------------------------------
// mountHomeCards({ host }) fills `host` with the "At a glance" row and the board. Returns
// { leave(), refresh(), dispose() }. `leave()` plays the leave animation (a copy of the board drops away
// while the real one hides), so sending a message never waits for it.
export function mountHomeCards({ host }) {
  host.classList.add('nc-cards');
  const mountedAt = performance.now();
  let disposed = false, editing = false, slotAt = null, drawer = null, timer = null, shown = false;
  const data = {};
  const loading = new Map();

  const customize = el('button', { type: 'button', class: 'nc-customize', text: 'Customize', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => (drawer ? closeDrawer() : openDrawer()) });
  const eyebrow = el('span', { class: 'nc-eyebrow', text: 'At a glance' });
  const done = el('button', { type: 'button', class: 'nc-done', text: 'Done', hidden: true, onclick: () => closeDrawer() });
  const bar = el('div', { class: 'nc-bar-row' }, [eyebrow, el('span', { class: 'nc-bar-actions' }, [done, customize])]);
  const board = el('div', { class: 'nc-board' });
  const grid = el('div', { class: 'nc-grid' });
  board.append(grid);
  const room = boardRoom();
  if (room) board.style.minHeight = `${room}px`;
  // The kill switch, when it is on (safetyBanner.js): above everything, with one button to turn it off.
  const safety = mountSafetyBanner();
  host.append(safety.node, bar, board);

  // ---- data
  const load = (key, read) => {
    if (loading.has(key) || disposed) return loading.get(key);
    // Off the list before drawing, so the draw after the last read reports the board as settled (nc:drawn detail.pending).
    const run = Promise.resolve().then(read).catch(() => null).then(value => { if (loading.get(key) === run) loading.delete(key); if (!disposed) { data[key] = value; draw(); } })
      .finally(() => { if (loading.get(key) === run) loading.delete(key); });
    loading.set(key, run); return run;
  };
  function fetchAll() {
    const on = wanted();
    safety.refresh();
    if (on.has('usage') || drawer) load('quotas', () => loadQuotas());
    if (on.has('calendar')) load('events', () => api(eventsPath(), { toast: false }));
    if (on.has('vault')) load('graph', () => api('/api/vault/graph', { toast: false }));
    if (['notes', 'library', 'mail', 'tasks'].some(id => on.has(id)) || drawer) load('overview', () => api('/api/home/overview', { toast: false }));
    load('tabCards', async () => {
      const result = await api('/api/home/tab-cards', { toast: false });
      if (Array.isArray(result?.cards)) { setHomeCards(result.cards); return result.cards; }
      return null;
    });
  }

  const availability = () => {
    const overview = data.overview ? overviewCards(data.overview) : null;
    const tabCards = Array.isArray(data.tabCards) ? data.tabCards : [];
    const customs = new Map(tabCards.map(c => [c.id, c]));
    return {
      overview, customs,
      has: id => {
        if (id === 'usage' || id === 'calendar') return true;
        if (id === 'vault') return data.graph !== null;
        if (id.startsWith('tab:')) return customs.has(id) && !!customCardView(customs.get(id));
        return !!overview?.[id];
      },
    };
  };

  // ---- drawing
  function build(id, avail) {
    switch (id) {
      case 'usage': return usageCard(data);
      case 'calendar': return calendarCard(data);
      case 'vault': return vaultCard(data);
      case 'notes': return notesCard(avail.overview.notes);
      case 'library': return libraryCard(avail.overview.library);
      case 'mail': return mailCard(avail.overview.mail);
      case 'tasks': return automationsCard(avail.overview.tasks);
      default: return customCard(avail.customs.get(id));
    }
  }
  const sizeOf = (id, avail) => (id.startsWith('tab:') ? (avail.customs.get(id)?.size === 'm' ? 'm' : 's') : 's');
  // The cards already built, by id. A request finishing used to rebuild every card, and each rebuilt card replayed its
  // entrance; now a card is built again only when what it shows changed (the objects it is drawn from, by identity: each
  // load stores a new one), or the minute turned (cards that read the clock), or editing began or ended.
  const built = new Map();
  const inputsOf = (id, avail) => {
    const minute = Math.floor(Date.now() / 60000);
    if (id === 'usage') return [data.quotas];
    if (id === 'vault') return [data.graph];
    if (id === 'calendar') return [data.events, minute];
    return [id.startsWith('tab:') ? avail.customs.get(id) : data.overview, minute];
  };
  const sameInputs = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);

  function draw(withDrawer = true) {
    if (disposed) return;
    const avail = availability();
    const { order, hidden } = homeLayout();
    const ids = boardCards({ order, hidden, available: id => avail.has(id) });
    const items = ids.map(id => ({ id, size: sizeOf(id, avail) }));
    if (slotAt !== null) items.splice(Math.min(slotAt, items.length), 0, { id: '__slot__', size: 's' });
    const spans = packBoard(items);
    const nodes = [];
    for (const item of items) {
      let node, entry = null;
      if (item.id === '__slot__') node = el('div', { class: 'nc-card nc-slot', 'aria-hidden': 'true' }, [el('span', { text: `Drop ${CARD_DEFS.find(d => d.id === dragId)?.name || avail.customs.get(dragId)?.title || 'card'} here` })]);
      else {
        const inputs = inputsOf(item.id, avail);
        entry = built.get(item.id);
        if (entry && entry.editing === editing && sameInputs(entry.inputs, inputs)) node = entry.node;
        else {
          entry = null;
          try { node = build(item.id, avail); } catch (error) { console.error('Card failed', item.id, error); built.delete(item.id); continue; }
          if (!node) { built.delete(item.id); continue; }
          if (editing) decorate(node, item.id);
          node.dataset.card = item.id;
          built.set(item.id, entry = { node, inputs, editing, style: '' });
        }
      }
      if (!entry) node.dataset.card = item.id;
      // Written only when it changes: a style write on an unchanged card still costs the browser a look at it.
      const style = `${spans[item.id][1]}|${spans[item.id][2]}|${spans[item.id][3]}|${nodes.length}`;
      if (!entry || entry.style !== style) {
        node.style.setProperty('--s1', spans[item.id][1]); node.style.setProperty('--s2', spans[item.id][2]); node.style.setProperty('--s3', spans[item.id][3]);
        node.style.setProperty('--i', nodes.length);
        if (entry) entry.style = style;
      }
      nodes.push(node);
    }
    for (const id of [...built.keys()]) if (!items.some(item => item.id === id)) built.delete(id);
    // Put the cards in order without lifting the ones already in place (taking a card out and back in replays its entrance).
    const wanted = new Set(nodes);
    nodes.forEach((node, i) => { const at = grid.children[i]; if (at !== node) grid.insertBefore(node, at || null); });
    for (const child of [...grid.children]) if (!wanted.has(child)) child.remove();
    grid.classList.toggle('is-editing', editing);
    host.dataset.count = String(nodes.filter(n => !n.classList.contains('nc-slot')).length);
    host.classList.toggle('is-empty', !nodes.length);
    if (drawer && withDrawer) drawer.draw();
    if ('tabCards' in data && !loading.size && !editing && !drawer) settle();
    host.dispatchEvent(new CustomEvent('nc:drawn', { bubbles: true, detail: { count: nodes.length, pending: loading.size } }));
  }

  // Every card has its data: the board is as high as they are, and that is noted for the next time (once it was laid out).
  let settling = 0;
  function settle() {
    board.style.minHeight = '';
    cancelAnimationFrame(settling);
    settling = requestAnimationFrame(() => { const high = Math.round(board.getBoundingClientRect().height); if (!disposed && high) try { localStorage.setItem(ROOM, JSON.stringify([innerWidth, high])); } catch { /* no storage: the room is not kept */ } });
  }

  // Edit mode: a remove button on each card, and cards can be dragged to a new place.
  let dragId = null;
  function decorate(node, id) {
    node.classList.add('is-editing');
    const title = node.querySelector('h2')?.textContent || id;
    node.append(el('button', { type: 'button', class: 'nc-remove', 'aria-label': `Remove ${title}`, text: '−', onclick: () => setOn(id, false) }));
    node.draggable = true;
    node.addEventListener('dragstart', event => { dragId = id; event.dataTransfer.setData(MIME, id); event.dataTransfer.effectAllowed = 'copyMove'; requestAnimationFrame(() => node.classList.add('is-dragging')); });
    node.addEventListener('dragend', () => { node.classList.remove('is-dragging'); dragId = null; slotAt = null; draw(); });
  }

  // ---- the layout (per account, on this device: layout.js)
  function setOn(id, on) {
    const layout = getLayout();
    layout.hiddenHome = layout.hiddenHome.filter(x => x !== id);
    if (!on) layout.hiddenHome.push(id);
    saveLayout(layout);
  }
  function applyOrder(order, show) {
    const layout = getLayout();
    layout.home = order;
    if (show) layout.hiddenHome = layout.hiddenHome.filter(x => x !== show);
    saveLayout(layout);
  }
  const onLayout = () => { if (!disposed) { fetchAll(); draw(); } };
  document.addEventListener('kairos:layout', onLayout);

  // Pointer over the board while a card is dragged: where would it land?
  function indexAt(event, skipId = null) {
    const cards = [...grid.children].filter(n => !n.classList.contains('nc-slot') && n.dataset.card !== skipId);
    for (let i = 0; i < cards.length; i++) {
      const r = cards[i].getBoundingClientRect();
      if (event.clientY < r.top) return i;
      if (event.clientY <= r.bottom && event.clientX < r.left + r.width / 2) return i;
    }
    return cards.length;
  }
  const dragging = event => [...(event.dataTransfer?.types || [])].includes(MIME);
  board.addEventListener('dragover', event => {
    if (!dragging(event)) return;
    event.preventDefault(); event.dataTransfer.dropEffect = 'move';
    // A card dragged within the board is not redrawn mid-drag (its element must stay put); it just drops.
    if (grid.querySelector('.is-dragging')) return;
    const at = indexAt(event);
    if (at !== slotAt) { slotAt = at; draw(false); }
  });
  board.addEventListener('dragleave', event => { if (!board.contains(event.relatedTarget) && slotAt !== null) { slotAt = null; draw(false); } });
  board.addEventListener('drop', event => {
    const id = event.dataTransfer.getData(MIME);
    if (!id) return;
    event.preventDefault();
    const at = slotAt ?? indexAt(event, id);
    slotAt = null; dragId = null;
    const { order, hidden } = homeLayout();
    applyOrder(placeCard(order, hidden, id, at), id);
  });

  // ---- Customize
  function openDrawer() {
    if (drawer) return;
    editing = true; done.hidden = false; eyebrow.textContent = 'Editing · drag to reorder'; host.classList.add('is-editing');
    customize.setAttribute('aria-expanded', 'true');
    drawer = buildDrawer();
    document.body.append(drawer.node);
    document.documentElement.classList.add('nc-customizing');  // the page makes room beside the drawer
    fetchAll();
    draw();
    drawer.node.querySelector('.nc-drawer-close').focus();
  }
  function closeDrawer({ restore = true } = {}) {
    if (!drawer) return;
    drawer.node.remove(); drawer = null; editing = false; slotAt = null; dragId = null;
    document.documentElement.classList.remove('nc-customizing');
    done.hidden = true; eyebrow.textContent = 'At a glance'; host.classList.remove('is-editing');
    customize.setAttribute('aria-expanded', 'false');
    draw();
    if (restore) customize.focus();
  }
  const onKey = event => { if (event.key === 'Escape' && drawer) { event.stopPropagation(); closeDrawer(); } };
  document.addEventListener('keydown', onKey, true);

  function buildDrawer() {
    const node = el('aside', { class: 'nc-drawer', role: 'dialog', 'aria-label': 'Customize cards' });
    const list = el('div', { class: 'nc-drawer-body' });
    const close = el('button', { type: 'button', class: 'nc-drawer-close', 'aria-label': 'Close', text: '×', onclick: () => closeDrawer() });
    node.append(el('div', { class: 'nc-drawer-head' }, [el('h2', { text: 'Cards' }), close]),
      el('p', { class: 'nc-drawer-hint', text: 'Switch a card on, or drag it onto the page.' }), list);
    let focusAfter = null;
    function drawList() {
      // A redraw (data arriving, a layout change) keeps keyboard focus on the same control.
      const held = list.contains(document.activeElement) ? document.activeElement : null;
      const heldRow = held?.closest('.nc-drawer-item')?.dataset.card;
      if (held && heldRow && !focusAfter) focusAfter = `[data-card="${CSS.escape(heldRow)}"] ${held.matches('.nc-switch') ? '.nc-switch' : `[data-move="${held.dataset.move}"]`}`;
      const { order, hidden } = homeLayout();
      const avail = availability();
      const groups = customizeGroups({ order, hidden, tabCards: knownHomeCards().filter(c => Array.isArray(data.tabCards) ? data.tabCards.some(t => t.id === c.id) : true) });
      list.replaceChildren(...groups.map(group => {
        const section = el('section', { class: 'nc-drawer-group', 'aria-label': group.title }, [el('h3', { text: group.title })]);
        const shownIds = order.filter(x => !hidden.includes(x));
        for (const item of group.items) {
          const index = shownIds.indexOf(item.id);
          const waiting = item.on && !avail.has(item.id) && (data.overview !== undefined || item.id.startsWith('tab:'));
          const row = el('div', { class: 'nc-drawer-item', 'data-card': item.id, draggable: 'true' });
          const sw = el('input', { type: 'checkbox', role: 'switch', class: 'nc-switch', 'aria-label': `Show ${item.name}`, checked: item.on,
            onchange: () => { focusAfter = `[data-card="${CSS.escape(item.id)}"] .nc-switch`; setOn(item.id, sw.checked); } });
          const move = (delta, label) => el('button', { type: 'button', class: 'nc-move', 'data-move': delta < 0 ? 'up' : 'down', 'aria-label': `Move ${item.name} ${label}`, text: delta < 0 ? '↑' : '↓',
            disabled: !item.on || index < 0 || index + delta < 0 || index + delta >= shownIds.length,
            onclick: () => { focusAfter = `[data-card="${CSS.escape(item.id)}"] [data-move="${delta < 0 ? 'up' : 'down'}"]`; applyOrder(moveCard(order, hidden, item.id, delta)); } });
          row.append(el('span', { class: 'nc-grip', 'aria-hidden': 'true', text: '⋮⋮' }),
            el('span', { class: 'nc-drawer-name' }, [el('span', { text: item.name }), el('small', { text: waiting ? 'Nothing to show yet' : item.hint })]),
            move(-1, 'up'), move(1, 'down'), sw);
          row.addEventListener('dragstart', event => { dragId = item.id; event.dataTransfer.setData(MIME, item.id); event.dataTransfer.effectAllowed = 'copyMove'; row.classList.add('is-dragging'); });
          row.addEventListener('dragend', () => { dragId = null; slotAt = null; row.classList.remove('is-dragging'); draw(); });
          // Dropping a drawer row on another row (same group) puts it before that row.
          row.addEventListener('dragover', event => { if (dragging(event)) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; row.classList.add('is-over'); } });
          row.addEventListener('dragleave', () => row.classList.remove('is-over'));
          row.addEventListener('drop', event => {
            const id = event.dataTransfer.getData(MIME);
            row.classList.remove('is-over');
            if (!id || id === item.id) return;
            event.preventDefault(); event.stopPropagation();
            const rest = order.filter(x => x !== id);
            rest.splice(rest.indexOf(item.id), 0, id);
            applyOrder(rest);
          });
          section.append(row);
        }
        return section;
      }));
      if (focusAfter) { list.querySelector(focusAfter)?.focus(); focusAfter = null; }
    }
    drawList();
    return { node, draw: drawList };
  }

  // ---- leaving
  // The first message was sent (or another chat opened): a copy of the board and of the greeting drops
  // away on the app's sheet spring, 45 ms apart, while the real ones hide and the chat takes the page.
  function leave({ greeting, signal } = {}) {
    // A chat opened straight from the start (before the board was ever seen) just hides it.
    if (disposed || host.hidden || !host.isConnected || performance.now() - mountedAt < 600) { host.hidden = true; return Promise.resolve(); }
    const overlay = el('div', { class: 'nc-leaving', 'aria-hidden': 'true' });
    const copy = (source, cls) => {
      const box = source.getBoundingClientRect();
      if (!box.width || !box.height) return null;
      const clone = source.cloneNode(true);
      clone.hidden = false; clone.removeAttribute('id');
      clone.classList.add(cls);
      clone.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
      clone.style.cssText += `;position:fixed;left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;margin:0;pointer-events:none;`;
      return clone;
    };
    const pieces = [];
    if (greeting && greeting.isConnected && !greeting.hidden) {
      // Wrapped so the greeting's board-screen styles (redesign-newchat.css) apply to the copy as they did to the original.
      const wrap = el('div', { class: 'rd-chat-idle-layout has-board' });
      overlay.append(wrap);
      const g = copy(greeting, 'nc-leave-greeting');
      if (g) { wrap.append(g); pieces.push(g); } else wrap.remove();
    }
    const boardCopy = copy(host, 'nc-leave-board');
    if (boardCopy) overlay.append(boardCopy);
    host.hidden = true;
    if (boardCopy) {
      boardCopy.querySelectorAll('.nc-card').forEach((card, i) => card.style.setProperty('--i', i));
      boardCopy.querySelector('.nc-bar-row')?.style.setProperty('--i', 0);
    }
    if (!overlay.childElementCount) return Promise.resolve();
    document.body.append(overlay);
    if (signal) signal.animated = true;
    // Remove the copy once its last animation ends (a fallback timer in case none runs).
    return new Promise(resolve => {
      const finish = () => { overlay.remove(); resolve(); };
      const last = [...overlay.querySelectorAll('.nc-card')].pop() || overlay.firstElementChild;
      last?.addEventListener('animationend', finish, { once: true });
      setTimeout(finish, reduced() ? 400 : 1600);
    });
  }

  fetchAll(); draw();
  // The minute's refresh pauses while Settings covers the app and catches up with one read when it closes, as
  // settingsOpen.js promises (2026-12-02: it kept polling behind Settings, the g7 idle check's 4 requests now and then).
  let missed = false;
  timer = setInterval(() => {
    if (document.hidden || disposed || host.hidden) return;
    if (settingsOpen()) { missed = true; return; }
    fetchAll();
  }, REFRESH_MS);
  const onSettings = event => { if (!event.detail?.open && missed && !disposed) { missed = false; if (!host.hidden && !document.hidden) fetchAll(); } };
  document.addEventListener('kairos:settings-visibility', onSettings);
  return {
    leave,
    show() { host.hidden = false; shown = true; grid.classList.remove('rd-stagger'); void grid.offsetWidth; grid.classList.add('rd-stagger'); fetchAll(); },
    refresh() { fetchAll(); },
    get editing() { return editing; },
    dispose() {
      disposed = true; built.clear(); safety.dispose(); clearInterval(timer); document.removeEventListener('kairos:settings-visibility', onSettings); document.removeEventListener('kairos:layout', onLayout); document.removeEventListener('keydown', onKey, true);
      drawer?.node.remove(); drawer = null; document.documentElement.classList.remove('nc-customizing'); host.replaceChildren(); host.classList.remove('nc-cards');
    },
  };
}
