// Go to (Ctrl+L, 2026-12-10; the tabs mock's goto pictures): one box to open any page, chat, bot or Settings section by
// its address or its name. The window's bar never shows a raw address; this box does: the open tab's address with Copy
// link, and every match's address beside its name. Type "/" and an address (the rest of the first match shows faintly;
// Tab takes it), or just words. A match already open in a tab switches to that tab. Enter opens it here, Ctrl+Enter in a
// new tab. Browse keeps its own Ctrl+L. Drawn with the app's own parts: no native list, tooltip or focus ring.
import { api, el, toast } from './api.js';
import { archiveOn, searchArchive } from './chatArchive.js';
import { activeTab, tabs, goToRoute, openTab, switcherOpen } from './tabSwitcher.js';
import { formatRoute, settingsRoute } from './routes.js';
import { suppressBrowser, releaseBrowser } from './browserPane.js';
import { tabIcon, ICON_GO, ICON_COPY, tabName } from './windowTabIcons.js';
import { stripWanted } from './windowTabStrip.js';

// The pages anyone can open, in the order the box lists them (Settings sections and items come after).
const PAGES = [
  ['home', 'Home', 'home'], ['chat', 'Chats', 'chats'], ['notes', 'Notes', 'notes'], ['library', 'Library', 'library'],
  ['calendar', 'Calendar', 'calendar'], ['email', 'Email', 'email'], ['tasks', 'Automations', 'tasks'], ['tool-store', 'Tool Store', 'tool-store'],
  ['cookbook', 'Cookbook', 'cookbook'], ['kip', 'Kip', 'kip'], ['botsHome', 'Bots', 'botsHome'], ['forgeHome', 'Forge', 'forge'],
];
const MAX_PER_GROUP = 6;
let deps = { openSettings: () => {} };
let scrim = null, box = null, input = null, ghost = null, list = null, here = null;
let items = [], results = [], selected = 0, previousFocus = null;

const isOpen = () => !!box?.isConnected;
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// Everything the box can find: pages, chats, bots and Settings sections. Chats and bots are read fresh each time it opens.
async function gather() {
  const pages = PAGES.map(([tab, name, icon]) => ({ group: 'Pages', name, route: formatRoute(tab, {}), icon })).filter(item => item.route);
  const day = formatRoute('calendar', { day: today() });
  if (day) pages.splice(pages.findIndex(item => item.name === 'Calendar') + 1, 0, { group: 'Pages', name: 'Calendar, today', route: day, icon: 'calendar' });
  const [sessions, bots, sections, archived] = await Promise.all([
    api('/api/sessions').catch(() => []),
    api('/api/agents').catch(() => []),
    import('./views/settings.js').then(m => m.settingsSections?.() || []).catch(() => []),
    archiveOn().then(on => on ? searchArchive('') : null).catch(() => null),
  ]);
  const chats = (Array.isArray(sessions) ? sessions : sessions?.sessions || [])
    .map(s => ({ group: 'Chats', name: String(s.title || 'Untitled chat'), route: formatRoute('chat', { sessionId: s.id }), icon: 'chat' }))
    .filter(item => item.route);
  const botList = (Array.isArray(bots) ? bots : bots?.agents || [])
    .map(b => ({ group: 'Bots', name: String(b.name || b.display_name || 'Bot'), route: formatRoute('botsShell', { agentId: b.id }), icon: 'bot' }))
    .filter(item => item.route);
  const settings = sections.map(s => ({ group: 'Settings', name: s.label, route: settingsRoute(s.id), icon: 'settings', section: s.id, words: s.keywords || [] }))
    .filter(item => item.route);
  // Open tabs that are none of the above (a Make, a design, an installed tab) can be found too.
  const known = new Set([...pages, ...chats, ...botList].map(item => item.route));
  const open = tabs().filter(tab => !known.has(tab.route)).map(tab => ({ group: 'Open tabs', name: tabName(tab), route: tab.route, icon: tab.icon }));
  // Archived chats are still found, in a group of their own at the end (chatArchive.js).
  const put = (archived?.items || []).map(s => ({ group: 'Archived', name: s.title, route: formatRoute('chat', { sessionId: s.id }), icon: 'chat' })).filter(item => item.route);
  return [...pages, ...open, ...chats, ...botList, ...settings, ...put];
}

// What matches: an address typed from "/" matches addresses that hold it; words match names (and a Settings section's
// own key words), every word somewhere in the name.
export function matchItems(all, query) {
  const text = query.trim().toLowerCase();
  if (!text) return all.filter(item => item.group === 'Pages' || item.group === 'Open tabs');
  if (text.startsWith('/')) {
    return all.filter(item => item.route.toLowerCase().includes(text))
      .sort((a, b) => Number(!b.route.toLowerCase().startsWith(text)) - Number(!a.route.toLowerCase().startsWith(text)) || a.route.length - b.route.length);
  }
  const words = text.split(/\s+/);
  return all.filter(item => {
    const name = item.name.toLowerCase();
    return words.every(word => name.includes(word) || (item.words || []).some(k => k.includes(word)));
  });
}
// A name or address with the typed part marked (text nodes and <mark>, never markup from the data).
function marked(text, query) {
  const q = query.trim().toLowerCase().replace(/^\//, '');
  const words = q ? (query.trim().startsWith('/') ? [q] : q.split(/\s+/)) : [];
  const lower = text.toLowerCase();
  const spans = [];
  for (const word of words) { let at = lower.indexOf(word); while (word && at >= 0) { spans.push([at, at + word.length]); at = lower.indexOf(word, at + word.length); } }
  spans.sort((a, b) => a[0] - b[0]);
  const out = [];
  let pos = 0;
  for (const [start, end] of spans) {
    if (start < pos) continue;
    if (start > pos) out.push(text.slice(pos, start));
    out.push(el('mark', { text: text.slice(start, end) }));
    pos = end;
  }
  if (pos < text.length) out.push(text.slice(pos));
  return out;
}

function draw() {
  const query = input.value;
  results = [];
  const groups = new Map();
  for (const item of matchItems(items, query)) {
    const group = groups.get(item.group) || [];
    if (group.length < MAX_PER_GROUP) { group.push(item); groups.set(item.group, group); }
  }
  const nodes = [];
  for (const [name, group] of groups) {
    nodes.push(el('div', { class: 'wt-go-head', text: name, role: 'presentation' }));
    for (const item of group) {
      const index = results.length;
      results.push(item);
      const open = tabs().find(tab => tab.route === item.route);
      const icon = el('span', { class: 'wt-ico', 'aria-hidden': 'true' });
      icon.innerHTML = tabIcon(item.icon);
      const row = el('div', { class: 'wt-go-row', role: 'option', id: `wt-go-${index}`, 'aria-selected': 'false' }, [
        icon,
        el('span', { class: 'wt-go-name' }, marked(item.name, query.startsWith('/') ? '' : query)),
        el('span', { class: 'wt-go-path' }, marked(item.route, query.startsWith('/') ? query : '')),
        open && open.id !== activeTab()?.id ? el('span', { class: 'wt-go-act', text: 'Switch to tab' }) : null,
      ]);
      row.addEventListener('pointermove', () => select(index));
      row.addEventListener('click', event => run(index, { newTab: event.ctrlKey || event.metaKey }));
      nodes.push(row);
    }
  }
  if (!results.length) nodes.push(el('div', { class: 'wt-go-empty', text: query.trim() ? 'Nothing matches. Try other words, or an address that starts with /.' : 'Type a name or an address.' }));
  list.replaceChildren(...nodes);
  select(0);
}
function select(index) {
  selected = Math.max(0, Math.min(results.length - 1, index));
  list.querySelectorAll('.wt-go-row').forEach((row, i) => { row.classList.toggle('is-selected', i === selected); row.setAttribute('aria-selected', String(i === selected)); });
  const row = list.querySelector(`#wt-go-${selected}`);
  if (row) { input.setAttribute('aria-activedescendant', row.id); row.scrollIntoView({ block: 'nearest' }); } else input.removeAttribute('aria-activedescendant');
  // The rest of the first match's address, faint, after what is typed.
  const typed = input.value;
  const first = results[selected];
  const rest = typed.startsWith('/') && first?.route.toLowerCase().startsWith(typed.toLowerCase()) ? first.route.slice(typed.length) : '';
  ghost.replaceChildren(el('span', { class: 'wt-go-typed', text: typed }), el('span', { class: 'wt-go-rest', text: rest }));
  ghost.dataset.rest = rest;
}
async function run(index, { newTab = false } = {}) {
  const item = results[index];
  if (!item) {
    // A typed address that is not in the list still opens, when it is one.
    const typed = input.value.trim();
    if (typed.startsWith('/')) { close(); (newTab ? openTab(typed) : goToRoute(typed)).then(done => { if (!done) toast('That page does not exist.'); }); }
    return;
  }
  close();
  if (item.section) { deps.openSettings(item.section); return; }
  if (newTab) await openTab(item.route); else await goToRoute(item.route);
}
async function copyLink() {
  const route = activeTab()?.route;
  if (!route) return;
  try { await navigator.clipboard.writeText(location.origin + route); toast('Link copied'); } catch { toast('Could not copy the link'); }
}

function build() {
  input = el('input', { class: 'wt-go-input', type: 'text', spellcheck: 'false', autocomplete: 'off', role: 'combobox', 'aria-expanded': 'true',
    'aria-controls': 'wt-go-list', 'aria-autocomplete': 'list', 'aria-label': 'Go to a page, chat or address' });
  ghost = el('div', { class: 'wt-go-ghost', 'aria-hidden': 'true' });
  input.addEventListener('input', draw);
  input.addEventListener('scroll', () => { ghost.scrollLeft = input.scrollLeft; });
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') { event.preventDefault(); select(selected + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); select(selected - 1); }
    else if (event.key === 'Tab' && !event.shiftKey && ghost.dataset.rest) { event.preventDefault(); input.value += ghost.dataset.rest; draw(); }
    else if (event.key === 'Enter') { event.preventDefault(); run(selected, { newTab: event.ctrlKey || event.metaKey }); }
  });
  const goIcon = el('span', { class: 'wt-go-icon', 'aria-hidden': 'true' });
  goIcon.innerHTML = ICON_GO;
  const copy = el('button', { type: 'button', class: 'wt-go-copy', onclick: copyLink });
  copy.innerHTML = ICON_COPY;
  copy.append(' Copy link');
  here = el('span', { class: 'wt-go-here-path' });
  list = el('div', { class: 'wt-go-list', id: 'wt-go-list', role: 'listbox', 'aria-label': 'Matches' });
  const kbd = text => el('kbd', { text });
  scrim = el('div', { class: 'wt-scrim wt-go-scrim', onclick: () => close() });
  box = el('div', { class: 'wt-go', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Go to' }, [
    el('div', { class: 'wt-go-in' }, [goIcon, el('div', { class: 'wt-go-field' }, [ghost, input]), kbd('Ctrl L')]),
    el('div', { class: 'wt-go-here' }, [el('span', { text: 'This tab' }), here, copy]),
    list,
    el('div', { class: 'wt-go-foot' }, [
      el('span', {}, [kbd('Enter'), ' open']), el('span', {}, [kbd('Ctrl Enter'), ' new tab']), el('span', {}, [kbd('Tab'), ' finish the address']),
      el('span', { class: 'wt-go-foot-end', text: 'Words find names too' }),
    ]),
  ]);
  box.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    else if (event.key === 'Tab' && !(document.activeElement === input && !event.shiftKey && ghost.dataset.rest)) {
      // Focus stays in the box: the field and Copy link.
      event.preventDefault();
      (document.activeElement === input ? copy : input).focus();
    }
  });
}

export async function openGoTo() {
  if (isOpen()) { input.focus(); input.select(); return; }
  if (!box) build();
  previousFocus = document.activeElement;
  here.textContent = activeTab()?.route || '/';
  input.value = '';
  items = [];
  document.body.append(scrim, box);
  suppressBrowser();
  input.focus();
  draw();
  items = await gather();
  if (isOpen()) draw();
}
export function closeGoTo() { close(); }
function close() {
  if (!isOpen()) return;
  scrim.remove(); box.remove();
  releaseBrowser();
  if (previousFocus?.isConnected) previousFocus.focus();
  previousFocus = null;
}

export function installGoTo({ openSettings } = {}) {
  if (openSettings) deps.openSettings = openSettings;
  addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'l') return;
    // The desktop app only, where the tabs are: in a web browser Ctrl+L stays the browser's own address bar.
    if (!stripWanted() || switcherOpen()) return;
    event.preventDefault();
    openGoTo();
  });
}
export const goToState = () => ({ open: isOpen(), results: results.map(item => item.route), selected });
