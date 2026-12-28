// Library > Makes (Makes unit D, 2026-11-30): one gallery of everything the chats made, from every chat: designs
// (core/design_store.py, /api/designs) and apps, documents, diagrams and code (core/chat_makes.py, /api/makes/gallery).
// Filter by type, search by title or chat, sort by when each was last changed. Each card opens the make (a design on its
// canvas page, any other make on its own page here, at the version the card shows), opens its chat with the make beside
// it, duplicates it (an independent copy), remixes it in a new chat (the source untouched), exports it (one offline HTML
// file, decision D3) or deletes it. Delete and restore go through the account's trash (routes/content_trash_routes.py):
// the page only asks for a one-time code; the desktop shell shows its own prompt naming the make and acts
// (electron/content-trash.js). Recently deleted lists the person's own, with Restore and (2026-12-02) Delete forever for
// the owner: the shell's own prompt says it cannot be undone, and the make goes now instead of after its 30 days.
//
// Card pictures: a design's first board and an app come from the desktop app's render worker (an app is drawn only in
// its guarded make session, electron/designRender.js); without it, as in a browser, they show a placeholder. A diagram is
// its own SVG through <img> (its scripts never run); a document or code shows the start of its text.
import { api, el, toast, openPanelDialog, clearSharedReads } from './api.js';
import { workspaceEmpty as emptyState } from './workspaceParts.js';
import { segmented, select, textField, textButton, tooltip, avatarStack } from './libraryControls.js';
import { ICONS } from './icons.js';
import { mountMake } from './makesViewer.js';
import { deliverableKind, revisionName } from './chatDeliverableModel.js';
import { drawSharedWithMe } from './sharedWithMe.js';
import { fadeIn, createMakesPhoneBar, openMakesSheet, makesPhoneOn } from './makesPane.js';

const go = (tab, options = {}) => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab, ...options } }));
export const MAKE_TYPES = [{ value: 'all', text: 'All' }, { value: 'design', text: 'Designs' }, { value: 'app', text: 'Apps' },
  { value: 'document', text: 'Documents' }, { value: 'diagram', text: 'Diagrams' }, { value: 'code', text: 'Code' }];
const TYPE_NAME = { design: 'Design', app: 'App', document: 'Document', diagram: 'Diagram', code: 'Code' };
const TRASH = '/api/content-trash';
const ago = t => {
  if (!t) return '';
  const s = Date.now() / 1000 - t;
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(t * 1000).toLocaleDateString();
};
const safeName = title => (String(title || '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'make');

// -- the data ---------------------------------------------------------------------------------------------------------

// Designs and makes as one list of cards. Either source may fail on its own; the other still shows.
export async function loadMakes() {
  const [designs, makes, status] = await Promise.allSettled([api('/api/designs'), api('/api/makes/gallery'), api('/api/designs/render-status')]);
  const ok = result => result.status === 'fulfilled' && Array.isArray(result.value) ? result.value : null;
  if (!ok(designs) && !ok(makes)) throw new Error('Makes could not load.');
  const items = [
    ...(ok(designs) || []).map(d => ({ kind: 'design', id: d.id, title: d.title || 'Untitled design', updated: d.updated || d.created || 0,
      version: d.version || 0, sessionId: (d.chat_ids || []).at(-1) || null, chatTitle: d.chat_title || null, boards: d.boards || 0,
      firstBoard: d.first_board || null, boardTitles: d.board_titles || [] })),
    ...(ok(makes) || []).map(m => ({ kind: m.type, id: m.id, title: m.title || 'Untitled', updated: m.updated || m.created || 0, version: m.latest,
      versions: (m.versions || []).length, sessionId: m.session_id || null, chatTitle: m.chat_title || null, language: m.language || null,
      excerpt: typeof m.excerpt === 'string' ? m.excerpt : '' })),
  ];
  // Which source answered: a caller that drops missing items (libraryFrame.js pruneGone) trusts only those.
  return { items, render: status.status === 'fulfilled' && !!status.value?.available, designsOk: !!ok(designs), makesOk: !!ok(makes) };
}

// Each source comes sorted by its server (designs and makes, most recently changed first), so the two are merged by
// that time and neither is re-sorted: the server's own order stands where times tie.
export function filterMakes(items, { type = 'all', query = '', order = 'newest' } = {}) {
  const wanted = query.trim().toLocaleLowerCase();
  const out = items.filter(item => (type === 'all' || item.kind === type)
    && (!wanted || `${item.title} ${item.chatTitle || ''} ${(item.boardTitles || []).join(' ')}`.toLocaleLowerCase().includes(wanted)));
  const oldest = order === 'oldest';
  const lists = [out.filter(item => item.kind === 'design'), out.filter(item => item.kind !== 'design')].map(list => oldest ? list.reverse() : list);
  const [a, b] = lists, merged = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) merged.push((oldest ? b[j].updated < a[i].updated : b[j].updated > a[i].updated) ? b[j++] : a[i++]);
  return merged.concat(a.slice(i), b.slice(j));
}

// -- deleting and restoring (core/content_trash.py) ------------------------------------------------------------------

// The page asks for a one-time code; the desktop shell prompts, naming the make, and acts with its own secret. A plain
// browser has no shell, so it says where to do it and asks for nothing. Delete forever asks its own route
// (`{ action: 'forever', kind, id }` goes to /forever/ask). Null when nothing was done: refused, failed or cancelled.
export async function trashAct(body) {
  const shell = window.jarvis?.contentTrash;
  if (!shell) { toast('Delete and restore makes in the Kairos desktop app or the iPhone app.'); return null; }
  const forever = body.action === 'forever';
  let asked;
  try {
    asked = await api(forever ? `${TRASH}/forever/ask` : `${TRASH}/ask`, { method: 'POST',
      body: JSON.stringify(forever ? { kind: body.kind, id: body.id } : body) });
  } catch { return null; }
  if (!asked?.nonce) return null;
  const done = await shell.act({ nonce: asked.nonce });
  clearSharedReads();   // the shell changed things outside api(), so the next read must not reuse a cached one
  if (!done?.ok) { if (!done?.cancelled) toast(done?.message || 'That did not work.', 'error'); return null; }
  return done.result || {};
}

// -- what a card or the make's page can do -------------------------------------------------------------------------

function download(href, filename) {
  const link = el('a', { href, download: filename, hidden: true, tabindex: '-1' });
  document.body.append(link);
  link.click();
  link.remove();
}

// `done(what, result)` follows a duplicate ('duplicate', the copy) or a delete ('delete').
function actionsFor(item, { done, version } = {}) {
  const design = item.kind === 'design';
  const n = version ?? item.version;
  const chatGone = !item.sessionId || item.chatTitle === null;   // null: the chat was deleted; undefined: not known yet
  return [
    { id: 'open', text: 'Open', run: () => openItem(item, n) },
    { id: 'chat', text: chatGone ? 'Its chat is gone' : `Open its chat`, disabled: chatGone, run: () => openChat(item) },
    { id: 'duplicate', text: 'Duplicate', run: async () => {
      const copy = design ? await api(`/api/designs/${item.id}/duplicate`, { method: 'POST', body: '{}' }).catch(() => null)
        : await api(`/api/makes/${item.id}/duplicate`, { method: 'POST', body: JSON.stringify({ version: n || null }) }).catch(() => null);
      if (!copy) return;
      toast(`Made a copy: ${copy.title}.`, 'success');
      await done?.('duplicate', copy);
    } },
    { id: 'remix', text: 'Remix in a new chat', run: () => remix(item, n) },
    ...(design ? [] : [{ id: 'export', text: 'Export as HTML', run: () => download(`/api/makes/${item.id}/export?v=${n}`, `${safeName(item.title)}-v${n}.html`) }]),
    { id: 'delete', text: 'Delete', danger: true, run: async () => {
      const trashed = await trashAct({ action: 'delete', kind: design ? 'design' : 'make', id: item.id });
      if (!trashed) return;
      toast(`${item.title} moved to Recently deleted. You can restore it there for 30 days.`);
      await done?.('delete');
    } },
  ];
}

function openItem(item, version) {
  if (item.kind === 'design') go('library', { section: 'designs', designId: item.id });
  else go('library', { section: 'makes', makeId: item.id, version: version || item.version });
}

function openChat(item) {
  if (!item.sessionId) return;
  if (item.kind === 'design') go('chat', { sessionId: item.sessionId, openDesign: item.id, mobileConversation: true });
  else go('chat', { sessionId: item.sessionId, openMake: item.id, mobileConversation: true });
}

// A new chat seeded with a copy; the source and its chat are only read.
async function remix(item, version) {
  try {
    if (item.kind === 'design') {
      const copy = await api(`/api/designs/${item.id}/duplicate`, { method: 'POST', body: '{}' });
      const chat = await api('/api/designs/chat', { method: 'POST', body: JSON.stringify({ design_id: copy.id, title: `Remix of ${item.title}`.slice(0, 120) }) });
      go('chat', { sessionId: chat.session_id, openDesign: copy.id, mobileConversation: true });
      return;
    }
    const out = await api(`/api/makes/${item.id}/remix`, { method: 'POST', body: JSON.stringify({ version: version || null }) });
    go('chat', { sessionId: out.session_id, openMake: out.make.id, mobileConversation: true });
  } catch { /* api() said why */ }
}

// A small menu under its button: Escape or a click elsewhere closes it, focus goes back to the button.
function openMenu(anchor, host, actions, label) {
  host.querySelectorAll('.makes-card-menu').forEach(menu => menu.remove());
  const close = () => { menu.remove(); document.removeEventListener('pointerdown', outside, true); anchor.setAttribute('aria-expanded', 'false'); };
  const outside = event => { if (!menu.contains(event.target) && event.target !== anchor) close(); };
  const menu = el('div', { class: 'design-menu makes-card-menu rd-menu-in', role: 'menu', 'aria-label': label,
    onkeydown: event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); anchor.focus(); }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const items = [...menu.querySelectorAll('button:not(:disabled)')];
        const at = items.indexOf(document.activeElement);
        items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      }
    } }, actions.map(action => el('button', { type: 'button', role: 'menuitem', class: `design-menu-item${action.danger ? ' danger' : ''}`,
    'data-action': action.id, text: action.text, disabled: !!action.disabled,
    onclick: async event => { event.stopPropagation(); close(); await action.run(); } })));
  host.append(menu);
  anchor.setAttribute('aria-expanded', 'true');
  document.addEventListener('pointerdown', outside, true);
  menu.querySelector('button:not(:disabled)')?.focus();
}

// -- card pictures ---------------------------------------------------------------------------------------------------

function placeholder(item, note) {
  return el('span', { class: 'makes-card-placeholder' }, [el('span', { class: 'makes-card-glyph', text: TYPE_NAME[item.kind] || 'Make' }),
    note ? el('small', { text: note }) : null].filter(Boolean));
}

export function makePicture(item, render, blobs) { return picture(item, render, blobs); }

// A diagram's SVG text by make and version: drawing the grid again (a filter, a sort, a type chip) shows the picture without asking the
// server for it again. Bounded, oldest out.
const diagramText = new Map();
const DIAGRAM_CACHE = 40;
function diagramSource(item) {
  const key = `${item.id}:${item.version}`;
  if (diagramText.has(key)) return Promise.resolve(diagramText.get(key));
  return api(`/api/makes/${item.id}/versions/${item.version}`).then(data => {
    diagramText.set(key, data.content);
    while (diagramText.size > DIAGRAM_CACHE) diagramText.delete(diagramText.keys().next().value);
    return data.content;
  });
}

function picture(item, render, blobs) {
  const preview = el('div', { class: 'design-card-preview makes-card-preview', 'aria-hidden': 'true', 'data-picture': 'placeholder', 'data-kind': item.kind });
  // `owned`: the picture's own object address, let go of as soon as the picture has loaded (it has what it needs by then) or failed.
  const image = (src, fallback, owned = false) => {
    const img = el('img', { alt: '', loading: 'lazy', src });
    const release = () => { if (owned) URL.revokeObjectURL(src); };
    img.addEventListener('load', () => { preview.dataset.picture = 'image'; release(); }, { once: true });
    img.addEventListener('error', () => { preview.dataset.picture = 'placeholder'; release(); img.replaceWith(fallback()); }, { once: true });
    preview.append(img);
  };
  if (item.kind === 'design') {
    const boards = () => el('span', { class: 'design-card-boards', text: item.boardTitles.join(' · ') || 'No boards yet' });
    if (render && item.firstBoard) image(`/api/designs/${item.id}/boards/${item.firstBoard}/thumb?k=${item.version}`, boards);
    else preview.append(boards());
  } else if (item.kind === 'app') {
    if (render) image(`/api/makes/${item.id}/thumb?k=${item.version}`, () => placeholder(item, 'No picture yet'));
    else preview.append(placeholder(item, 'Pictures of apps come from the desktop app'));
  } else if (item.kind === 'diagram') {
    preview.append(placeholder(item));
    // Its own SVG through <img>: scripts in it never run, and it loads nothing.
    diagramSource(item).then(content => {
      // The card may have been drawn over (a filter, leaving Library) while the picture was on its way: nothing is made for it then.
      if (!preview.isConnected) return;
      const url = URL.createObjectURL(new Blob([content], { type: 'image/svg+xml' }));
      blobs.push(url);
      preview.replaceChildren();
      image(url, () => placeholder(item), true);
      preview.classList.add('is-diagram');
    }).catch(() => {});
  } else if (item.excerpt) {
    preview.classList.add('is-text');
    preview.append(el('pre', { class: 'makes-card-excerpt', text: item.excerpt }));
    preview.dataset.picture = 'text';
  } else preview.append(placeholder(item));
  return preview;
}

function card(item, render, blobs, refresh) {
  const kind = TYPE_NAME[item.kind] || 'Make';
  const detail = item.kind === 'design' ? `${item.boards} board${item.boards === 1 ? '' : 's'}` : `${revisionName(deliverableKind(item.kind), item.version)}${item.language ? ` · ${item.language}` : ''}`;
  const more = el('button', { type: 'button', class: 'rd-icon-btn makes-card-more', 'aria-label': `More for ${item.title}`, 'aria-haspopup': 'menu', 'aria-expanded': 'false', text: '⋯' });
  const open = el('button', { type: 'button', class: 'makes-card-open', 'aria-label': `Open ${item.title}` }, [
    picture(item, render, blobs),
    el('span', { class: 'design-card-copy' }, [
      el('span', { class: 'makes-card-title' }, [el('span', { class: 'makes-badge', text: kind }), el('strong', { text: item.title })]),
      el('span', { class: 'meta', text: `${kind} · ${detail} · edited ${ago(item.updated)}` }),
      el('span', { class: 'meta makes-card-chat', text: item.chatTitle ? `From ${item.chatTitle}` : item.sessionId ? 'Its chat is gone' : '' })]),
    // The owner (spec 2.5). Every make in the gallery is the person's own until sharing makes ships (coming soon).
    el('span', { class: 'makes-card-owner' }, [avatarStack({ people: [{ name: 'You', initials: owner().slice(0, 1).toUpperCase() || 'Y' }], max: 1, size: 'sm' }), el('span', { text: 'You' })]),
  ]);
  const node = el('article', { class: 'design-card makes-card', role: 'listitem', 'data-make-kind': item.kind, 'data-make-id': item.id }, [open, more]);
  // One click handler for the whole card (the tests click the card itself), so the open button and the card never both fire.
  node.addEventListener('click', event => { if (!event.target.closest('.makes-card-more, .makes-card-menu')) openItem(item); });
  more.addEventListener('click', event => {
    event.stopPropagation();
    if (more.getAttribute('aria-expanded') === 'true') { node.querySelector('.makes-card-menu')?.remove(); more.setAttribute('aria-expanded', 'false'); return; }
    openMenu(more, node, actionsFor(item, { done: () => refresh() }), `${item.title}: actions`);
  });
  return node;
}

// -- the gallery -------------------------------------------------------------------------------------------------------

let galleryCleanup = () => {};

// The signed-in person's name, for the owner avatar on each card ("You" when it is not known yet).
let ownerName = '';
const owner = () => ownerName || 'You';
api('/api/auth/status', { toast: false }).then(s => { ownerName = s?.username || ''; }).catch(() => {});

// The type chips (spec 2.5): the six kinds of make, then Diagram and Code when there are some. Slides, Site and Video
// are kinds a chat may make; until one exists their chip shows an empty state.
const CHIP_TYPES = [{ value: 'all', text: 'All types' }, { value: 'design', text: 'Design' }, { value: 'document', text: 'Document' },
  { value: 'slides', text: 'Slides' }, { value: 'site', text: 'Site' }, { value: 'video', text: 'Video' }, { value: 'app', text: 'App' },
  { value: 'diagram', text: 'Diagram', ifAny: true }, { value: 'code', text: 'Code', ifAny: true }];
const OWNERS = [{ value: 'all', text: 'All' }, { value: 'yours', text: 'Yours' }, { value: 'shared', text: 'Shared with you' }];
const ORDERS = [{ value: 'newest', text: 'Newest', description: 'Most recently changed first' }, { value: 'oldest', text: 'Oldest', description: 'Least recently changed first' }];
const VIEW_KEY = 'kairos:library-makes-view';

// Library > Makes (spec 2.5): All, Yours and Shared with you; the type chips; search, the sort Select and grid or list.
// `type` starts the filter (Library > Designs opens it on designs). Returns a cleanup.
export async function renderMakesGallery(host, { type = 'all', onNewDesign, onDesignChat } = {}) {
  galleryCleanup();
  let view = 'grid';
  try { view = localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid'; } catch { /* storage is optional */ }
  const state = { type: CHIP_TYPES.some(t => t.value === type) ? type : 'all', owner: 'all', query: '', order: 'newest', items: [], render: false, trash: false };
  const blobs = [];
  const searchField = textField({ label: 'Find a make', placeholder: 'Find a make', search: true, onInput: value => { state.query = value; draw(); } });
  searchField.classList.add('makes-search-field');
  const search = searchField.input;
  search.classList.add('makes-search');
  search.dataset.pageSearch = 'true';
  let filter = el('div');
  const drawChips = () => {
    const kinds = new Set(state.items.map(item => item.kind));
    const options = CHIP_TYPES.filter(t => !t.ifAny || kinds.has(t.value) || state.type === t.value);
    const next = segmented({ label: 'Type of make', value: state.type, options, onChange: value => { state.type = value; draw(); } });
    next.classList.add('makes-filter', 'lib-chips');
    [...next.querySelectorAll('button')].forEach((button, i) => { button.dataset.makeType = options[i].value; });
    next.hidden = filter.hidden;
    filter.replaceWith(next);
    filter = next;
  };
  const ownerFilter = segmented({ label: 'Whose makes', value: state.owner, options: OWNERS, onChange: value => { state.owner = value; draw(); } });
  ownerFilter.classList.add('makes-owner');
  const order = select({ label: 'Sort makes', options: ORDERS, value: state.order, className: 'makes-order', onChange: value => { state.order = value; draw(); } });
  const layout = segmented({ label: 'Show as', value: view, options: [{ value: 'grid', icon: ICONS.grid, label: 'Grid' }, { value: 'list', icon: ICONS.list, label: 'List' }],
    onChange: value => { view = value; grid.classList.toggle('is-list', view === 'list'); try { localStorage.setItem(VIEW_KEY, view); } catch { /* optional */ } } });
  layout.classList.add('makes-layout');
  [...layout.querySelectorAll('button')].forEach(button => tooltip(button, button.getAttribute('aria-label')));
  const trashButton = textButton({ label: 'Recently deleted', kind: 'quiet', iconName: 'trash' });
  trashButton.classList.add('makes-trash-toggle');
  trashButton.setAttribute('aria-pressed', 'false');
  trashButton.addEventListener('click', () => {
    state.trash = !state.trash;
    trashButton.setAttribute('aria-pressed', String(state.trash));
    trashButton.querySelector('span:last-child').textContent = state.trash ? 'Back to makes' : 'Recently deleted';
    draw();
  });
  const create = textButton({ label: 'New design', kind: 'primary', iconName: 'plus', onClick: event => onNewDesign?.(event.currentTarget) });
  create.classList.add('makes-new-design');
  const withAi = textButton({ label: 'Design with a model', kind: 'secondary', onClick: () => onDesignChat?.() });
  tooltip(withAi, 'A chat in Design mode: describe what you want and the model builds the boards');
  const grid = el('div', { class: `design-grid makes-grid rd-stagger${view === 'list' ? ' is-list' : ''}`, role: 'list', 'aria-label': 'Makes' });
  const status = el('p', { class: 'meta makes-gallery-status', role: 'status' });
  const count = el('p', { class: 'lib-page-sub makes-count' });
  const head = el('div', { class: 'lib-page-head makes-head' }, [
    el('div', {}, [el('h2', { class: 'lib-page-title', text: 'Designs and makes' }), count]),
    el('div', { class: 'design-home-actions makes-toolbar' }, [create, withAi])]);
  const controls = el('div', { class: 'makes-controls' }, [ownerFilter, el('span', { class: 'lib-spacer' }), searchField, order, layout, trashButton]);
  const filters = el('div', { class: 'makes-filters' }, [filter]);
  host.replaceChildren(el('div', { class: 'makes-gallery' }, [head, controls, filters, status, grid]));

  const revoke = () => { blobs.splice(0).forEach(url => URL.revokeObjectURL(url)); };
  async function refresh() {
    try { Object.assign(state, await loadMakes()); } catch { status.textContent = 'Makes could not load. Open Library again to retry.'; grid.replaceChildren(); return; }
    status.textContent = '';
    drawChips();
    await draw();
  }
  async function draw() {
    if (!host.isConnected && host.parentNode === null) return;
    revoke();
    filter.hidden = order.hidden = ownerFilter.hidden = layout.hidden = state.trash;
    grid.setAttribute('aria-label', state.trash ? 'Recently deleted makes' : 'Makes');
    count.textContent = state.trash ? 'Recently deleted' : `${state.items.length} make${state.items.length === 1 ? '' : 's'}`;
    if (state.trash) { await drawTrash(); return; }
    // Shared with you: makes and designs other people shared from their own Kairos (sharedWithMe.js, Share build 2026-12-13).
    if (state.owner === 'shared') { filter.hidden = order.hidden = true; await drawSharedWithMe(grid, { onChanged: () => draw() }); return; }
    const shown = filterMakes(state.items, state);
    grid.dataset.count = String(shown.length);
    if (!shown.length) {
      const query = state.query.trim();
      grid.replaceChildren(query || state.type !== 'all'
        ? emptyState({ title: 'No makes match', hint: query ? 'Try another title or chat.' : 'Nothing of this type yet.', actionLabel: 'Show everything',
          onAction: () => { searchField.value = ''; state.query = ''; state.type = 'all'; filter.querySelector('[data-make-type="all"]')?.click(); draw(); } })
        : emptyState({ title: 'No makes yet', hint: 'Apps, documents, diagrams, code and designs that a chat makes appear here.', actionLabel: 'New design',
          onAction: () => onNewDesign?.(create) }));
      return;
    }
    grid.replaceChildren(...shown.map(item => card(item, state.render, blobs, refresh)));
  }
  async function drawTrash() {
    let listed;
    try { listed = await api(`${TRASH}?area=makes`); } catch { grid.replaceChildren(el('p', { class: 'meta', text: 'Recently deleted could not load.' })); return; }
    if (!state.trash) return;
    const items = listed.items || [];
    grid.dataset.count = String(items.length);
    if (!items.length) {
      grid.replaceChildren(emptyState({ title: 'Nothing deleted', hint: `Makes you delete stay here for ${listed.retention_days || 30} days, then go for good.` }));
      return;
    }
    grid.replaceChildren(...items.map((item, index) => el('article', { class: 'design-card makes-card makes-trash-card', role: 'listitem', 'data-make-kind': item.kind, 'data-make-id': item.id }, [
      el('span', { class: 'design-card-copy' }, [
        el('span', { class: 'makes-card-title' }, [el('span', { class: 'makes-badge', text: item.kind === 'design' ? 'Design' : 'Make' }), el('strong', { text: item.name })]),
        el('span', { class: 'meta', text: `Deleted ${ago(item.deleted_at)} · ${item.days_left} day${item.days_left === 1 ? '' : 's'} left` })]),
      el('div', { class: 'makes-trash-actions' }, [
        el('button', { type: 'button', class: 'kc-btn kc-btn-secondary makes-restore', 'aria-label': `Restore ${item.name}`, text: 'Restore', onclick: async () => {
          const done = await trashAct({ action: 'restore', kind: item.kind, id: item.id });
          if (!done) return;
          toast(done.message || `Restored ${item.name}.`, 'success');
          await refresh();
          focusRow(index);
        } }),
        // Only the owner's own rows (an admin sees others' too, but cannot remove them early).
        item.can_purge ? el('button', { type: 'button', class: 'kc-btn kc-btn-quiet danger makes-purge', 'aria-label': `Delete ${item.name} forever`, text: 'Delete forever',
          onclick: async event => {
            const button = event.currentTarget;
            const done = await trashAct({ action: 'forever', kind: item.kind, id: item.id });
            if (!done) { if (button.isConnected) button.focus(); return; }    // cancelled or refused: back where it was
            toast(done.message || `Deleted ${item.name} forever.`, 'success');
            await refresh();
            focusRow(index);
          } }) : null,
      ].filter(Boolean)),
    ])));
  }
  // After a row goes: the row now in its place (or the one before it), else the Recently deleted toggle.
  function focusRow(index) {
    const rows = [...grid.querySelectorAll('.makes-trash-card')];
    const row = rows[Math.min(index, rows.length - 1)];
    (row?.querySelector('.makes-restore') || trashButton).focus();
  }
  galleryCleanup = () => { revoke(); galleryCleanup = () => {}; };
  await refresh();
  return { refresh, state, dispose: () => galleryCleanup() };
}

// A phone's + (2026-12-07): one sheet to start a design or a make. False on anything wider, where the buttons are on the page.
export function openNewMakeSheet(opener, { onNewDesign, onDesignChat } = {}) {
  if (!makesPhoneOn()) return false;
  return !!openMakesSheet({ title: 'New', kind: 'new', opener, rows: [
    { id: 'design', badge: 'Design', text: 'New design', hint: 'An empty canvas to add boards to', run: () => onNewDesign?.(opener) },
    { id: 'design-chat', badge: 'Design', text: 'Design with a model', hint: 'Describe it in a chat and the model builds the boards', run: () => onDesignChat?.() },
    { id: 'make', badge: 'Make', text: 'Make something in a chat', hint: 'Ask for an app, a document, a diagram or code', run: () => go('chat', { mobileConversation: true }) },
  ] });
}

// -- one make, full page in Library -----------------------------------------------------------------------------

let pageCleanup = () => {};
export function closeMakePage() { pageCleanup(); }

// A make on its own page: its body as in the Makes pane (makesViewer.js), at `version` (the card's) or the latest, with
// Preview/Code, the version stepper, and the card's actions. Try fixing sends the error to the make's own chat.
export async function openMakePage(container, makeId, { version = null } = {}) {
  pageCleanup();
  const controller = new AbortController();
  const back = el('button', { type: 'button', class: 'btn quiet design-back', text: 'All makes', 'aria-label': 'All makes, in Library', onclick: () => go('library', { section: 'makes' }) });
  const title = el('h2', { text: 'Make' });
  const badge = el('span', { class: 'makes-badge', text: 'Make' });
  const detail = el('span', { class: 'artifact-detail' });
  const views = segmented({ label: 'View', value: 'preview', options: [{ value: 'preview', text: 'Preview' }, { value: 'code', text: 'Code' }],
    onChange: mode => { content.views?.set(mode); fadeIn(content); } });
  views.classList.add('makes-switch');
  [...views.querySelectorAll('button')].forEach(button => button.setAttribute('aria-label', button.textContent));
  const prev = el('button', { type: 'button', class: 'rd-icon-btn makes-step makes-step-prev', 'aria-label': 'Older version', text: '‹', onclick: () => step(-1) });
  const next = el('button', { type: 'button', class: 'rd-icon-btn makes-step makes-step-next', 'aria-label': 'Newer version', text: '›', onclick: () => step(1) });
  const label = el('span', { class: 'makes-step-label', 'aria-live': 'polite' });
  const stepper = el('div', { class: 'makes-stepper', role: 'group', 'aria-label': 'Versions' }, [prev, label, next]);
  const actionsHost = el('div', { class: 'makes-page-actions' });
  // On a phone the actions go into a sheet, as a design's options do.
  const options = el('button', { type: 'button', class: 'btn workspace-phone-only workspace-round makes-page-options', text: '…', 'aria-label': 'Make options',
    onclick: () => { openPanelDialog({ title: 'Make options', body: actionsHost, owner: container, opener: options, onClose: () => header.append(actionsHost) }).panel.dataset.view = 'library'; } });
  const header = el('div', { class: 'design-page-header makes-page-header' }, [back,
    el('div', { class: 'makes-page-identity' }, [el('div', { class: 'makes-title-line' }, [title, badge]), detail]),
    el('span', { class: 'design-spacer' }), views, stepper, options, actionsHost]);
  const content = el('div', { class: 'artifact-preview makes-page-content' });
  const body = el('div', { class: 'artifact-tab-panel makes-page-body' }, [content]);
  // A phone (600px and under) shows the make full screen under floating pills, as the chat's Makes pane does (makesPane.js).
  const copyShown = async () => {
    try { await navigator.clipboard.writeText(String(await content.copyText?.() ?? '')); toast('Copied.', 'success'); } catch { toast('Could not copy this make.', 'error'); }
  };
  const phone = createMakesPhoneBar({ picker: false,
    onClose: () => go('library', { section: 'makes' }),
    onView: mode => { content.views?.set(mode); fadeIn(content); sync(); },
    onVersions: anchor => versionsSheet(anchor),
    onShare: anchor => openMakesSheet({ title: 'Share and export', kind: 'share', opener: anchor, note: title.textContent, empty: 'Nothing to export yet.', rows: [
      tab.download?.href ? { id: 'download', text: tab.make?.meta?.type === 'app' ? 'Download as one HTML file' : 'Download', hint: tab.download.filename || '', href: tab.download.href, filename: tab.download.filename || '' } : null,
      content.copyText ? { id: 'copy', text: 'Copy', hint: 'The version on show', run: copyShown } : null].filter(Boolean) }),
    onMore: anchor => openMakesSheet({ title: 'More', kind: 'more', opener: anchor, rows: [
      { id: 'versions', text: 'Version history', run: () => versionsSheet(anchor) },
      ...(tab.make?.meta && item ? actionsFor(item, { version: tab.make.shown, done: (what, copy) => what === 'duplicate' && copy?.id
        ? go('library', { section: 'makes', makeId: copy.id }) : go('library', { section: 'makes' }) })
        .filter(action => action.id !== 'open' && action.id !== 'export')
        .map(action => ({ id: action.id, text: action.text, disabled: !!action.disabled, danger: !!action.danger, run: () => action.run() })) : [])] }),
  });
  function versionsSheet(anchor) {
    const versions = tab.make?.meta?.versions || [];
    const at = versions.findIndex(v => v.n === tab.make?.shown);
    openMakesSheet({ title: 'Versions', kind: 'versions', opener: anchor, note: title.textContent, empty: 'Only one version so far.',
      rows: versions.map((v, index) => ({ text: `Version ${v.n}`, hint: [v.n === tab.make.meta.latest ? 'Latest' : '', v.by ? `by ${v.by}` : ''].filter(Boolean).join(' · '),
        active: index === at, run: async () => { await tab.make?.step(index - at); sync(); } })).reverse() });
  }
  const page = el('div', { class: 'makes-page rd-push-in', 'data-make-id': makeId }, [phone.root, header, body]);
  container.replaceChildren(page);
  container.classList.add('library-make-open');

  const tab = { url: `/makes/${makeId}`, name: 'Make', controller, container: body, content, title, badge, detail, startVersion: Number(version) || null };
  let item = null;
  const sync = () => {
    const make = tab.make;
    const v = make?.version();
    stepper.hidden = !v;
    if (v) { label.textContent = v.label; prev.disabled = !v.canPrev; next.disabled = !v.canNext; }
    views.hidden = !content.views;
    if (content.views) {
      const index = content.views.mode === 'code' ? 1 : 0;
      views.style.setProperty('--rd-selected', index);
      [...views.querySelectorAll('button')].forEach((button, i) => { button.setAttribute('aria-checked', String(i === index)); button.tabIndex = i === index ? 0 : -1; });
    }
    if (make?.meta) paintActions(make.meta, make.shown);
    phone.set({ name: title.textContent, badge: badge.textContent, version: v?.label || null, view: content.views?.mode || null, comments: null,
      share: !!(tab.download?.href || content.copyText) });
  };
  async function step(delta) { await tab.make?.step(delta); sync(); }
  function paintActions(meta, shown) {
    item = { kind: meta.type, id: meta.id, title: meta.title, version: meta.latest, sessionId: meta.session_id, chatTitle: item?.chatTitle };
    const list = actionsFor(item, { version: shown, done: (what, copy) => what === 'duplicate' && copy?.id
      ? go('library', { section: 'makes', makeId: copy.id }) : go('library', { section: 'makes' }) })
      .filter(action => action.id !== 'open');
    actionsHost.replaceChildren(...list.map(action => el('button', { type: 'button', class: `btn quiet makes-page-action${action.danger ? ' danger' : ''}`, 'data-action': action.id,
      text: action.id === 'chat' && action.disabled ? 'Chat gone' : action.text.replace('Remix in a new chat', 'Remix'), disabled: !!action.disabled, onclick: () => action.run() })));
  }
  body.addEventListener('artifact-views', sync);
  const make = mountMake(tab, {
    onChange: sync,
    onGone: () => { toast('That make is no longer available.'); go('library', { section: 'makes' }); },
    fixError: report => fixFromPage(report),
    draft: () => { toast('This app sent a message. Open its chat to add it to yours.'); return false; },
  });
  pageCleanup = () => {
    controller.abort();
    container.classList.remove('library-make-open');
    pageCleanup = () => {};
  };
  // The chat's title, for "Open its chat" (and to know whether the chat is still there).
  api(`/api/makes/${makeId}`).then(async meta => {
    const chat = meta.session_id ? await api(`/api/sessions/${meta.session_id}`).catch(() => null) : null;
    if (item) { item.chatTitle = chat?.title || null; sync(); }
    else item = { chatTitle: chat?.title || null };
  }).catch(() => {});
  await make.ready;
  sync();
  return () => pageCleanup();

  // Try fixing from Library: the error goes to the make's own chat as a make_error reference (fenced by the server).
  async function fixFromPage({ make: meta, version: n, error }) {
    if (!meta.session_id) { toast('This make has no chat to fix it in.'); return false; }
    const { startTurn, getInFlight } = await import('./chatStream.js');
    if (getInFlight(meta.session_id)?.status === 'processing') { toast('That chat is still replying. Try again when it is done.'); return false; }
    try {
      startTurn(meta.session_id, item?.chatTitle || 'Chat', 'This app hit an error. Please fix it.', [],
        [{ kind: 'make_error', make_id: meta.id, version: n, error: error.slice(0, 4000), label: `${meta.title} v${n}` }]);
    } catch (problem) { toast(problem.message, 'error'); return false; }
    toast(`Sent to ${item?.chatTitle || 'its chat'}.`, 'success');
    return true;
  }
}

