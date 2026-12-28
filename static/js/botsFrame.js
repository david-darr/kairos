// The frame of every 2.4.0 Bots page (host feature bots_redesign; Designs/Bots/spec.md, first set and "The desktop app's top bar").
//
//  - The Bots list (botsList.js) is a permanent 248 px card at the left of the Bots area, under the top bar, mounted once while
//    a Bots page is open and kept across Bots pages (a phone too: there it is always folded). Under 860 px of Bots area it folds away; each page then shows a list button
//    (`.bl-listbtn`, made by listButton()) that opens the list over the page with a scrim.
//  - The page's top-right buttons (hostTools) sit in the desktop app's top bar (#wt-bar, windowTabStrip.js) between the drag
//    room and the hairline before the window's buttons. Where the app has no bar (a browser tab, Remote, a window under 769 px)
//    they sit at the top right of the page, in the slot the page gives.
//  - The Bots area's width is published as classes on #content (bw-1100, bw-1040, bw-1000, bw-860, bw-800, bw-760, bw-620,
//    bw-560, bw-520, bw-420: "narrower than"), since the spec's queries are on the Bots area, not the window.
import { h, loadBotsCss } from './botsUi.js';
import { icon } from './botsIcons.js';
import { botsRedesignReady, botsRedesignOn } from './botsRedesign.js';

const BOTS_VIEWS = new Set(['botsHome', 'botsShell', 'botsRoom', 'botsTeamMap', 'botsAutomations',
  // 2.4.0 pages (sets 5-7): the list sits beside each, as drawn.
  'botsMake', 'botsMakeDefaults', 'botsArchived', 'botsTemplates', 'botsInbox', 'botsNewRoom', 'botsSettings']);
const STEPS = [1100, 1040, 1000, 860, 800, 760, 620, 560, 520, 420];
const html = document.documentElement;
let list = null, holder = null, scrim = null, sizes = null, content = null, overlayOpen = false;

const desktop = () => matchMedia('(min-width: 769px)').matches;
const wanted = () => botsRedesignOn() && html.dataset.appMode === 'bots' && BOTS_VIEWS.has(html.dataset.view || '');

function publishWidth(width) {
  if (!content) return;
  for (const step of STEPS) content.classList.toggle(`bw-${step}`, width < step);
  if (width >= 860 && overlayOpen) closeList();
}

async function mount() {
  content = document.getElementById('content');
  const page = document.getElementById('view-content');
  if (!content || !page) return;
  const [{ mountBotsList }] = await Promise.all([import('./botsList.js'), loadBotsCss('/static/css/bots-v24.css')]);
  if (sizes || !wanted()) return;
  html.classList.add('bots-v24-frame');
  sizes = new ResizeObserver(entries => publishWidth(Math.round(entries[0].contentRect.width)));
  sizes.observe(content);
  publishWidth(content.clientWidth);
  // On a desktop the list is a dock the Bots row opens and closes over any tab, as Chats' list (botsPopout.js, David
  // 2026-12-18); only a phone keeps it here, folded.
  if (desktop()) return;
  holder = h('aside', { id: 'bots-list', class: 'bl-card' });
  scrim = h('div', { class: 'bl-scrim', hidden: true, onclick: () => closeList() });
  content.insertBefore(holder, page);
  content.insertBefore(scrim, page);
  list = mountBotsList(holder, { onNavigate: () => { if (overlayOpen) closeList(false); } });
}

function unmount() {
  if (!sizes) return;
  closeList(false);
  list?.dispose(); list = null;
  holder?.remove(); scrim?.remove(); holder = scrim = null;
  sizes?.disconnect(); sizes = null;
  for (const step of STEPS) content?.classList.remove(`bw-${step}`);
  html.classList.remove('bots-v24-frame');
}

let wasDesktop = desktop();
function sync() {
  // Crossing the phone width swaps where the list lives.
  if (sizes && desktop() !== wasDesktop) unmount();
  wasDesktop = desktop();
  if (wanted()) { if (!sizes) mount(); } else unmount();
}

// -- The list over the page (Bots area under 860 px) ---------------------------------------------------------------------------
let opener = null;
const onKey = event => { if (event.key === 'Escape' && overlayOpen && !event.defaultPrevented) { event.preventDefault(); closeList(); } };
export function openList(from = document.activeElement) {
  if (!holder) { import('./botsPopout.js').then(popup => popup.openBotsPopout({ opener: from })).catch(() => {}); return; }
  opener = from; overlayOpen = true;
  holder.classList.add('is-over'); scrim.hidden = false;
  document.addEventListener('keydown', onKey);
  list?.focusFind();
}
export function closeList(restore = true) {
  if (!overlayOpen) return;
  overlayOpen = false;
  holder?.classList.remove('is-over'); if (scrim) scrim.hidden = true;
  document.removeEventListener('keydown', onKey);
  if (restore && opener?.isConnected) opener.focus({ preventScroll: true });
}
// The list button a page puts first in its top line; shown only while the list is folded (CSS: #content.bw-860).
export function listButton() {
  const button = h('button', { type: 'button', class: 'bl-listbtn rd-press', 'aria-label': 'Bots list', title: 'Bots list' }, [icon('list', { size: 16 })]);
  button.addEventListener('click', () => (overlayOpen ? closeList() : openList(button)));
  return button;
}

// -- The page's top-right buttons --------------------------------------------------------------------------------------------
// `tools` is one element holding the buttons; `slot` is where the page shows them when there is no bar. Returns a dispose.
export function hostTools(tools, slot) {
  tools.classList.add('bl-tools');
  let gone = false;
  const place = () => {
    if (gone) return;   // a page left within its first frame: the look below would put its buttons back, beside the next page's
    const bar = document.getElementById('wt-bar');
    const inBar = !!bar && !bar.hidden && html.classList.contains('wt-on') && !html.classList.contains('wt-in-chat') && desktop();
    const target = inBar ? bar : slot;
    if (tools.parentElement !== target) target.append(tools);
    tools.classList.toggle('is-in-bar', inBar);
    slot.hidden = inBar;
  };
  const watch = new MutationObserver(place);
  watch.observe(html, { attributes: true, attributeFilter: ['class'] });
  const bar = document.getElementById('wt-bar');
  const barWatch = bar ? new MutationObserver(place) : null;
  barWatch?.observe(bar, { attributes: true, attributeFilter: ['hidden'] });
  place();
  // The bar paints after the page; look again once it has.
  requestAnimationFrame(place);
  return () => { gone = true; watch.disconnect(); barWatch?.disconnect(); tools.remove(); };
}

// -- Install -------------------------------------------------------------------------------------------------------------------
let installed = false;
export function installBotsFrame() {
  if (installed) return;
  installed = true;
  botsRedesignReady().then(sync);
  new MutationObserver(sync).observe(html, { attributes: true, attributeFilter: ['data-app-mode', 'data-view'] });
  matchMedia('(min-width: 769px)').addEventListener('change', sync);
}
