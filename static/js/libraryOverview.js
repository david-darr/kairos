// Library > Overview (Library Redesign build spec 2.3, phase 2, 2026-12-10). A hero (the Vault ring, or a recent make),
// the mood line "Show me my ___" whose custom Select fades the sections below to the choice, "Make something new",
// "Jump back in", a collection mosaic (one large tile and four small; a small one swaps into the large spot), then one
// card per source. Everything opens as a Library tab or a section through `nav` (views/library.js).
//
// Every control is a Kairos part (libraryControls.js); scripts/library-controls-checks.cjs scans this file.
import { api, el } from './api.js';
import { iconButton, textButton, select, tooltip } from './libraryControls.js';
import { libraryIcon as icon, libraryIndex, libraryItems } from './libraryFrame.js';
import { makePicture } from './makesGallery.js';

const ago = t => {
  if (!t) return '';
  const date = new Date(t * 1000), now = new Date();
  if (date.toDateString() === now.toDateString()) return 'Today';
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
// The folder colours of the ring: theme tokens only, so Night and Light both hold.
const FOLDER_TONES = ['var(--rd-gold)', 'var(--k-powder)', 'var(--k-rose)', 'var(--k-success)', 'var(--k-bloom)', 'var(--rd-working)'];

// The Vault as a ring (spec 2.4's Map, small): notes on the circle by folder, each folder a coloured arc outside them,
// links as curves through the middle. Decorative here (the Vault's own Map is the real one); `focus` lights one note.
export function vaultRing(graph, { size = 320, focus = null } = {}) {
  const notes = (graph?.nodes || []).filter(n => n.type !== 'folder');
  const folderOf = n => (String(n.id).includes('/') ? String(n.id).split('/')[0] : '');
  const folders = [...new Set(notes.map(folderOf))].sort();
  const byFolder = folders.map(f => notes.filter(n => folderOf(n) === f));
  const c = size / 2, r = size * 0.38, arcR = size * 0.46;
  const pos = new Map();
  const total = Math.max(1, notes.length);
  const gap = folders.length > 1 ? 0.08 : 0;
  let start = -Math.PI / 2;
  const arcs = [];
  byFolder.forEach((group, i) => {
    const span = (Math.PI * 2) * (group.length / total) - gap;
    group.forEach((note, j) => {
      const a = start + span * ((j + 0.5) / group.length);
      // Notes with more links sit a little further in, so the ring reads as rings.
      const ring = r - ((j % 3) * size * 0.05);
      pos.set(note.id, [c + Math.cos(a) * ring, c + Math.sin(a) * ring]);
    });
    const a0 = start, a1 = start + Math.max(span, 0.02);
    const large = a1 - a0 > Math.PI ? 1 : 0;
    arcs.push(`<path class="lib-ring-arc" style="stroke:${FOLDER_TONES[i % FOLDER_TONES.length]}" d="M${c + Math.cos(a0) * arcR} ${c + Math.sin(a0) * arcR}A${arcR} ${arcR} 0 ${large} 1 ${c + Math.cos(a1) * arcR} ${c + Math.sin(a1) * arcR}"/>`);
    start += span + gap;
  });
  const links = (graph?.edges || []).filter(e => e.kind === 'link' && pos.has(e.source) && pos.has(e.target)).slice(0, 240);
  const lit = focus && pos.has(focus) ? new Set([focus, ...links.filter(e => e.source === focus || e.target === focus).flatMap(e => [e.source, e.target])]) : null;
  const curves = links.map(e => {
    const [x1, y1] = pos.get(e.source), [x2, y2] = pos.get(e.target);
    const on = lit && (e.source === focus || e.target === focus);
    return `<path class="lib-ring-link${on ? ' is-lit' : ''}" d="M${x1.toFixed(1)} ${y1.toFixed(1)}Q${c} ${c} ${x2.toFixed(1)} ${y2.toFixed(1)}"/>`;
  }).join('');
  const dots = notes.map(n => {
    const [x, y] = pos.get(n.id);
    const dim = lit && !lit.has(n.id);
    return `<circle class="lib-ring-dot${n.id === focus ? ' is-focus' : ''}${dim ? ' is-dim' : ''}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${n.id === focus ? 5 : 3}"/>`;
  }).join('');
  const wrap = el('span', { class: 'lib-ring', 'aria-hidden': 'true' });
  wrap.innerHTML = `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}"><circle class="lib-ring-base" cx="${c}" cy="${c}" r="${r}"/>${arcs.join('')}${curves}${dots}</svg>`;
  return wrap;
}

// "Make something new": the make types. A design starts on its canvas; the others start a chat with the ask written in.
const NEW_TYPES = [
  { id: 'design', text: 'Design', icon: 'design' },
  { id: 'document', text: 'Document', icon: 'file', draft: 'Write me a document about ' },
  { id: 'slides', text: 'Slides', icon: 'slides', draft: 'Make me a slide deck about ' },
  { id: 'site', text: 'Site', icon: 'site', draft: 'Build me a one-page site for ' },
  { id: 'video', text: 'Video', icon: 'video', draft: 'Make me a short video about ' },
  { id: 'app', text: 'App', icon: 'app', draft: 'Build me a small app that ' },
];
// The mood picker's choices, and which sections each keeps in full.
const MOODS = [
  { value: 'everything', text: 'everything', description: 'Notes, makes, files and sources' },
  { value: 'notes', text: 'notes', description: 'Your Vault' },
  { value: 'makes', text: 'makes', description: 'Designs, apps, documents and more' },
  { value: 'files', text: 'files', description: 'Files from chats, documents and accounts' },
];

function sectionHead(title, action) {
  return el('div', { class: 'lib-ov-head' }, [el('h3', { class: 'lib-ov-title', text: title }), action || null]);
}

// The hero: a few slides (the Vault ring, the newest make) with previous, next and dots.
function hero(data, nav) {
  const slides = [];
  if (data.notes.length) {
    const folders = new Set(data.notes.map(n => (String(n.id).includes('/') ? String(n.id).split('/')[0] : ''))).size;
    const recent = data.notes.slice().sort((a, b) => (b.mtime || 0) - (a.mtime || 0))[0];
    slides.push({ kind: 'vault', eyebrow: 'Vault Map', icon: 'ring', title: 'See what connects', line: 'Find related notes and follow the links between your projects.',
      action: 'Open the Vault', run: () => nav.section('vault'), stats: `${plural(data.notes.length, 'note')} · ${plural(folders, 'folder')}`,
      visual: () => vaultRing(data.graph, { size: 300, focus: recent?.id }) });
  }
  const latest = data.makes[0];
  if (latest) {
    slides.push({ kind: 'make', eyebrow: latest.kind === 'design' ? 'Latest design' : 'Latest make', icon: latest.kind === 'design' ? 'design' : 'make', title: latest.title,
      line: latest.chatTitle ? `From ${latest.chatTitle}` : 'Made in a chat', action: 'Open it',
      run: () => nav.open({ kind: latest.kind === 'design' ? 'design' : 'make', title: latest.title, ref: latest.kind === 'design' ? { designId: latest.id } : { makeId: latest.id } }),
      stats: `${plural(data.makes.length, 'make')} · edited ${ago(latest.updated).toLowerCase()}`,
      visual: () => el('span', { class: 'lib-hero-make' }, [makePicture(latest, data.render, [])]) });
  }
  if (!slides.length) {
    slides.push({ kind: 'empty', eyebrow: 'Library', icon: 'library', title: 'Your Library starts here', line: 'Notes from your Vault, everything your chats make, and the files from your accounts gather here.',
      action: 'Make something', run: () => nav.makeNew(NEW_TYPES[2]), stats: 'Nothing here yet', visual: () => vaultRing({ nodes: [] }, { size: 300 }) });
  }
  let at = 0;
  const copy = el('div', { class: 'lib-hero-copy' });
  const visual = el('div', { class: 'lib-hero-visual' });
  const stats = el('span', { class: 'lib-hero-stats' });
  const dots = el('div', { class: 'lib-hero-dots', 'aria-hidden': 'true' }, slides.map(() => el('span', { class: 'lib-hero-dot' })));
  const prev = iconButton({ iconName: 'chevronLeft', label: 'Previous', onClick: () => show(at - 1) });
  const next = iconButton({ iconName: 'chevronRight', label: 'Next', onClick: () => show(at + 1) });
  const live = el('span', { class: 'kc-visually-hidden', 'aria-live': 'polite' });
  const root = el('section', { class: 'lib-hero', 'aria-roledescription': 'carousel', 'aria-label': 'Highlights' }, [
    el('div', { class: 'lib-hero-stage' }, [copy, visual]),
    el('div', { class: 'lib-hero-foot' }, [stats, el('span', { class: 'lib-spacer' }), slides.length > 1 ? prev : null, slides.length > 1 ? dots : null, slides.length > 1 ? next : null, live]),
  ]);
  function show(index) {
    at = (index + slides.length) % slides.length;
    const slide = slides[at];
    root.dataset.slide = slide.kind;
    const go = textButton({ label: slide.action, kind: 'primary', iconName: 'arrowRight', onClick: slide.run });
    copy.replaceChildren(el('span', { class: 'lib-hero-eyebrow' }, [icon(slide.icon), el('span', { text: slide.eyebrow })]),
      el('h3', { class: 'lib-hero-title', text: slide.title }), el('p', { class: 'lib-hero-line', text: slide.line }), go);
    visual.replaceChildren(slide.visual());
    stats.replaceChildren(icon(slide.icon), el('span', { text: slide.stats }));
    [...dots.children].forEach((dot, i) => dot.classList.toggle('is-on', i === at));
    live.textContent = slides.length > 1 ? `${at + 1} of ${slides.length}: ${slide.eyebrow}` : '';
    copy.classList.remove('lib-fade-in'); void copy.offsetWidth; copy.classList.add('lib-fade-in');
  }
  show(0);
  return root;
}

// One row tile (Make something new, Jump back in).
const MOOD_OF = { note: 'notes', make: 'makes', design: 'makes', file: 'files', doc: 'files', drive: 'files' };
function tile({ iconName, title, meta, onClick, arrow = false, tone = '', mood = '' }) {
  const button = el('button', { type: 'button', class: `lib-tile${tone ? ` lib-tone-${tone}` : ''}`, ...(mood ? { 'data-mood': mood } : {}) }, [
    icon(iconName, 'lib-tile-icon'), el('span', { class: 'lib-tile-copy' }, [el('strong', { text: title }), meta ? el('small', { text: meta }) : null]),
    arrow ? icon('arrowRight', 'lib-tile-arrow') : null]);
  button.addEventListener('click', onClick);
  return button;
}

// The collection mosaic: the newest makes, one large and four small. A small tile swaps into the large spot; the large opens.
function mosaic(makes, render, nav) {
  const items = makes.slice(0, 5);
  const grid = el('div', { class: `lib-mosaic lib-mosaic-${items.length}` });
  const draw = () => {
    grid.replaceChildren(...items.map((item, index) => {
      const big = index === 0;
      const button = el('button', { type: 'button', class: `lib-mosaic-tile${big ? ' is-large' : ''}`, 'data-make-id': item.id,
        'aria-label': big ? `Open ${item.title}` : `Show ${item.title} large` }, [
        makePicture(item, render, []),
        el('span', { class: 'lib-mosaic-copy' }, [el('strong', { text: item.title }), el('small', { text: `${item.kind === 'design' ? 'Design' : 'Make'} · ${ago(item.updated)}` })])]);
      button.addEventListener('click', () => {
        if (big) nav.open({ kind: item.kind === 'design' ? 'design' : 'make', title: item.title, ref: item.kind === 'design' ? { designId: item.id } : { makeId: item.id } });
        else {
          [items[0], items[index]] = [items[index], items[0]];
          draw();
          grid.querySelector('.is-large')?.focus({ focusVisible: false });
        }
      });
      return button;
    }));
  };
  draw();
  return grid;
}

// One card per source, each with its count or its connected state.
function sources(data, microsoft, nav) {
  const google = data.google;
  const driveOn = !!(google?.configured && google?.connected);
  const msOn = !!(microsoft?.accounts || []).length;
  const files = data.groups.reduce((n, g) => n + (g.files || []).filter(f => f.exists !== false).length, 0);
  const card = ({ iconName, title, line, state, kind, onClick }) => {
    const button = el('button', { type: 'button', class: 'lib-source-card', 'data-mood': kind }, [
      icon(iconName, 'lib-tile-icon'), el('span', { class: 'lib-tile-copy' }, [el('strong', { text: title }), el('small', { text: line })]),
      state ? el('span', { class: `lib-state${state.on ? ' is-on' : ''}`, text: state.text }) : null]);
    button.addEventListener('click', onClick);
    return button;
  };
  return el('div', { class: 'lib-source-grid' }, [
    card({ iconName: 'ring', title: 'Vault', line: data.failed.graph ? 'Not connected' : `${plural(data.notes.length, 'note')}`, kind: 'notes', onClick: () => nav.section('vault') }),
    card({ iconName: 'make', title: 'Makes', line: plural(data.makes.length, 'make'), kind: 'makes', onClick: () => nav.section('makes') }),
    card({ iconName: 'file', title: 'Files from chats', line: plural(files, 'file'), kind: 'files', onClick: () => nav.section('sources') }),
    card({ iconName: 'notes', title: 'Documents', line: plural(data.docs.length, 'document'), kind: 'files', onClick: () => nav.section('documents') }),
    card({ iconName: 'drive', title: 'Google Drive', line: driveOn ? google.email || 'Connected' : 'Connect in Files & sources', kind: 'files',
      state: { on: driveOn, text: driveOn ? 'Connected' : 'Not connected' }, onClick: () => nav.section('google') }),
    card({ iconName: 'mail', title: 'Microsoft 365', line: 'Outlook attachments, OneDrive and SharePoint', kind: 'files',
      state: { on: msOn, text: msOn ? 'Connected' : 'Not connected' }, onClick: () => nav.section('microsoft') }),
  ]);
}

// Draws the Overview into `host`. Returns nothing; the page is redrawn on each visit.
export async function renderOverview(host, nav) {
  host.replaceChildren(el('div', { class: 'lib-ov-loading', role: 'status', text: 'Loading the Library' }));
  const [data, microsoft] = await Promise.all([libraryIndex({ fresh: true }), api('/api/microsoft/status', { toast: false }).catch(() => null)]);
  if (!host.isConnected) return;
  const page = el('div', { class: 'lib-overview', 'data-mood': nav.mood?.() || 'everything' });
  const setMood = value => { page.dataset.mood = value; nav.setMood?.(value); };
  const mood = select({ label: 'Show me my', options: MOODS, value: page.dataset.mood, onChange: setMood, className: 'lib-mood-select' });
  const moodLine = el('div', { class: 'lib-mood' }, [el('span', { class: 'lib-mood-lead', text: 'Show me my' }), mood]);
  const recent = libraryItems(data, 3);
  const jump = recent.length ? el('div', { class: 'lib-tile-row lib-jump' }, recent.map(item => tile({ iconName: item.icon, title: item.title,
    meta: [item.meta, ago(item.time)].filter(Boolean).join(' · '), arrow: true, onClick: () => nav.open(item), mood: MOOD_OF[item.kind] }))) : null;
  const block = (kind, title, body, action) => body ? el('section', { class: 'lib-ov-block', 'data-mood': kind }, [sectionHead(title, action), body]) : null;
  const allMakes = textButton({ label: 'All makes', kind: 'quiet', iconName: 'arrowRight', onClick: () => nav.section('makes') });
  page.append(...[
    hero(data, nav),
    moodLine,
    block('makes', 'Make something new', el('div', { class: 'lib-tile-row lib-new' }, NEW_TYPES.map(type => tile({ iconName: type.icon, title: type.text, tone: type.id,
      onClick: event => nav.makeNew(type, event.currentTarget) })))),
    block('everything', 'Jump back in', jump),
    data.makes.length ? block('makes', 'Recent makes', mosaic(data.makes, data.render, nav), allMakes) : null,
    block('everything', 'Sources', sources(data, microsoft, nav)),
  ].filter(Boolean));
  host.replaceChildren(page);
  tooltip(mood.querySelector('.custom-select-btn') || mood, 'Fade the Library to one kind of thing');
}
