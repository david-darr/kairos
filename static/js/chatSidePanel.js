// The ONE right-side panel of a chat (2026-12-04). David: "theres two versions of the rightside popup depending on what you
// click". The Session Rail was a flat column and the workspace a rounded card with another header, another close button and
// another top edge. Both now live in this one panel, on the shared shell (sidePanel.js, the same one Kip's Details uses):
// one box, one header, one close button in one place. A trigger in the chat header switches what is inside; it never
// opens a second panel.
//
//   const side = mountChatSidePanel({ host, main });      // views/chat.js, once per chat view
//   const view = side.register('session', { title, label, node, priority, wide, sheet, wanted, dismiss, onShow, onHide });
//   side.request('session');     // the person asked for this view: other side panes close, focus goes into the panel
//   side.sync();                 // a view's own `wanted()` changed (a chat opened, a file was written): show what is due
//   (a view above it is dismissed with { aside: true }: it was not closed, and may come back as it was)
//   view.update({ title, actions });   view.remove();
//
// Which view shows: the wanted view with the highest priority. The chat's other side panes (Makes, Browser, Computer, Files,
// Background tasks: chatPaneLayout.js mountChatPane) are a view here too, 'pane', over the workspace and the session (2026-12-05,
// cw-fix open item 6): they are put inside this panel with `hostPane`, so the chat has one right-side box at every desktop
// width, never a second one. The pane brings its own header (the same 56 px row and close button), so the shell's is hidden
// for it, and it handles its own Escape. When it closes, what is still wanted comes back by itself, without focus. On a phone
// a pane keeps its own full screen (one surface at a time there too: the session sheet steps aside while it is open).
//
// Width: a `wide` view (the workspace: a tree and a code viewer) shares the row with the chat, at the width the other
// side panes use and remember (the divider drags it); any other view is the shell's 360 px. The top, right and bottom
// edges, the header and the close button never move. Beside a second chat (sideChat.js) nothing here may squeeze the two:
// without room for it a view that opens by itself (`yields`: Session) steps aside until the second chat closes, and one the
// person asks for floats over the chats. Under 1101 px the panel floats over the chat; on a phone a wide view
// is a full sheet and a `sheet` view rises from the bottom.
import { el } from './api.js';
import { createSidePanel } from './sidePanel.js';
import { disposeChatPanes, paneStorageKey } from './chatPaneStack.js';
import { maximumChatWidth } from './chatPaneState.js';
import { holdReadingPositions } from './chatScrollAnchor.js';

const phone = () => matchMedia('(max-width: 768px)').matches;
const WIDTH_KEY = 'kairos:chat-pane-width';   // the other side panes' key: one remembered width for every wide panel
const MIN_CHAT = 380, DEFAULT_SHARE = 0.46;   // the concept: the workspace a little wider than the chat

let current = null;
/** The chat's side panel, or null outside a chat view. */
export const chatSidePanel = () => current;

export function mountChatSidePanel({ host, main }) {
  const views = new Map();
  let shown = null, opener = null, disposed = false, preferred = null, pointer = null, startX = 0, startWidth = 0;
  const panel = createSidePanel({ id: 'chat-side-panel', onClose: () => dismiss() });
  panel.root.classList.add('chat-side-panel');
  const backdrop = el('div', { class: 'chat-side-backdrop', hidden: true, onclick: () => dismiss() });
  const handle = el('div', { class: 'chat-side-resizer', tabindex: '0', role: 'separator', hidden: true,
    'aria-label': 'Resize chat column', 'aria-orientation': 'vertical', 'aria-controls': 'chat-main' });
  try {
    const saved = Number(localStorage.getItem(paneStorageKey(WIDTH_KEY)));
    if (Number.isFinite(saved) && saved >= MIN_CHAT) preferred = saved;
  } catch { /* storage can be off */ }

  // -- the wide split: the chat keeps a remembered width, the panel takes the rest ------------------------------------------------
  const clamp = width => Math.max(MIN_CHAT, Math.min(maximumChatWidth(host.clientWidth), width));
  // A view may name its own width at first (the Workspace card: 720 px, Chats spec); the chat takes the rest, less the 12 px handle.
  const width = () => clamp(preferred ?? (shown?.panelWidth ? host.clientWidth - shown.panelWidth - 12 : Math.round(host.clientWidth * DEFAULT_SHARE)));
  function size() {
    const value = Math.round(width());
    host.style.setProperty('--chat-side-main', `${value}px`);
    handle.setAttribute('aria-valuemin', String(MIN_CHAT)); handle.setAttribute('aria-valuemax', String(maximumChatWidth(host.clientWidth)));
    handle.setAttribute('aria-valuenow', String(value)); handle.setAttribute('aria-valuetext', `${value} pixels`);
  }
  const save = () => { try { if (preferred === null) localStorage.removeItem(paneStorageKey(WIDTH_KEY)); else localStorage.setItem(paneStorageKey(WIDTH_KEY), String(preferred)); } catch { /* best effort */ } };
  const stopDrag = () => {
    if (pointer === null) return;
    const id = pointer; pointer = null;
    if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    host.classList.remove('side-dragging'); save();
  };
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault(); handle.focus({ preventScroll: true });
    pointer = event.pointerId; startX = event.clientX; startWidth = main.getBoundingClientRect().width;
    handle.setPointerCapture(pointer); host.classList.add('side-dragging');
  });
  handle.addEventListener('pointermove', event => { if (event.pointerId === pointer) { preferred = clamp(startWidth + event.clientX - startX); size(); } });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(type, stopDrag);
  handle.addEventListener('dblclick', () => { preferred = null; size(); save(); });
  handle.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault(); preferred = clamp(width() + (event.key === 'ArrowRight' ? 24 : -24)); size(); save();
  });

  // -- where it sits ---------------------------------------------------------------------------------------------------------
  function place() {
    if (phone()) { if (panel.root.parentNode !== document.body) document.body.append(backdrop, panel.root); }
    else {
      // Beside the chat the backdrop waits in the chat's own box: a wide view that floats over a narrower window dims the chat (below).
      if (backdrop.parentNode !== host) host.append(backdrop);
      // Always to the right of the chat: a panel shown before the chat column was put in the page (a new chat opens
      // with the Session view) would otherwise end up on its left.
      const before = main.parentNode === host && !(main.compareDocumentPosition(panel.root) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (panel.root.parentNode !== host || before) host.append(handle, panel.root);
    }
  }
  const paneOpen = () => host.classList.contains('has-pane');
  let hosted = null;   // the side pane shown inside this panel: { node, close, size }
  const paneHolder = el('div', { class: 'csp-pane-holder' });
  // Two chats side by side: `tight` when this view between them would leave the chat under MIN_CHAT (372: the 360 px card and its gap; a
  // wide view or a pane shares the row by halves, so it never fits). `asked`: what the person asked for meanwhile. `aside`: a view waits.
  let asked = null, aside = false;
  const twoChats = () => host.classList.contains('has-side-chat') && !phone();
  const tight = view => {
    const second = twoChats() ? host.querySelector(':scope > .side-chat')?.offsetWidth : 0;
    return !!second && (view.wide || view.id === 'pane' || host.clientWidth - second - 372 < MIN_CHAT);
  };
  const waits = view => view.yields && asked !== view.id && tight(view);
  const float = () => { const on = !!shown && tight(shown); if (host.classList.contains('side-panel-floats') !== on) host.classList.toggle('side-panel-floats', on); };
  const due = () => {
    if (disposed) return null;
    if (hosted) return views.get('pane') || null;
    if (paneOpen()) return null;
    return [...views.values()].filter(view => view.wanted() && !waits(view)).sort((a, b) => b.priority - a.priority)[0] || null;
  };

  // The box: which view, how wide, and how it sits at this window width. Nothing in the header is touched here.
  function layout(view) {
    const narrow = phone();
    const sheet = narrow && !!view?.sheet;
    panel.root.dataset.view = view?.id || '';
    panel.root.classList.toggle('is-wide', !!view?.wide);
    panel.root.classList.toggle('is-sheet', sheet);
    // A side pane: its own header and Escape, and the width it asks for when the panel floats (md or lg).
    const pane = view?.id === 'pane';
    panel.root.classList.toggle('is-pane', pane);
    if (pane) { panel.root.dataset.ownEscape = 'true'; panel.root.dataset.paneSize = hosted?.size || 'lg'; }
    else { delete panel.root.dataset.ownEscape; delete panel.root.dataset.paneSize; }
    if (narrow && view) { panel.root.setAttribute('role', 'dialog'); panel.root.setAttribute('aria-modal', 'true'); }
    else { panel.root.setAttribute('role', 'complementary'); panel.root.removeAttribute('aria-modal'); }
    // A wide view (the Workspace card) under 1100 px of window slides over the chat with a dimmed backdrop (Chats spec, The card);
    // the style sheet shows the backdrop only at those widths (chat-workspace.css). A click on it closes the card, as on a phone.
    // A `dim` view (the call transcript) is a small card that dims the page wherever it slides over it (under 1101 px).
    backdrop.hidden = !(sheet || (!narrow && !!view?.wide) || !!view?.dim);
    host.classList.toggle('has-side-panel', !!view);
    host.classList.toggle('side-panel-wide', !!view?.wide);
    host.classList.toggle('side-panel-dim', !!view?.dim);
    handle.hidden = !view?.wide || narrow;
    for (const item of views.values()) item.node.hidden = item !== view;
    if (view) size();
  }
  const head = view => { panel.setTitle(view.title); panel.setLabel(view.label || view.title); panel.setActions(view.actions || []); panel.setBack(view.back); };

  /** Show what is due. `focus` moves focus into the panel (only when the person asked for it). */
  function sync({ focus = false } = {}) {
    if (disposed) return;
    if (!twoChats()) asked = null;
    if (!asked) aside = [...views.values()].some(view => view.wanted() && waits(view));
    const next = due();
    if (next === shown) { float(); if (focus && next) enter(next); return; }
    holdReadingPositions();
    const before = shown;
    shown = next; float();
    if (next) { place(); layout(next); head(next); panel.open(); } else { layout(null); panel.close(); }
    before?.onHide?.();
    next?.onShow?.({ focus });
    if (focus && next) enter(next);
    document.dispatchEvent(new CustomEvent('kairos:chat-side-panel', { detail: { view: next?.id || null } }));
  }
  const enter = view => { if (!view.focus?.()) panel.closeButton.focus({ preventScroll: true }); };

  /** The person asked for this view: the other side panes close, views above it step down, and focus goes in. */
  function request(id) {
    const view = views.get(id);
    if (!view) return;
    const active = document.activeElement;
    if (active && active !== document.body && !panel.root.contains(active)) opener = active;
    asked = twoChats() ? id : null;
    hosted?.close();
    if (paneOpen()) disposeChatPanes(host);
    for (const other of views.values()) if (other !== view && other.priority > view.priority && other.wanted()) other.dismiss({ aside: true });
    sync({ focus: true });
  }

  /** Close what is showing (the Close button, Escape, the backdrop, the view's own trigger). Focus returns to what opened it. */
  function dismiss(id = shown?.id) {
    const view = views.get(id);
    if (!view) return;
    const inside = panel.root.contains(document.activeElement);
    asked = null;
    if (!(view.yields && aside && tight(view))) view.dismiss();   // floating over two chats, it only steps aside again: what is remembered stays
    sync();
    if (inside || !document.activeElement || document.activeElement === document.body) {
      // The view's own trigger when it is on screen (a header button can be folded into a menu), else what had focus when it was asked for.
      [view.opener?.(), opener].find(node => node?.isConnected && node.getClientRects().length)?.focus({ preventScroll: true });
    }
  }

  function register(id, options) {
    const view = { id, priority: 0, wide: false, sheet: false, dim: false, yields: false, title: '', label: '', actions: [], back: null, wanted: () => false, dismiss() {}, ...options };
    view.node.hidden = true;
    views.set(id, view);
    panel.body.append(view.node);
    return {
      update(patch) {
        Object.assign(view, patch);
        if (shown !== view) return;
        layout(view);
        // Only what changed is set again: putting the same header actions back would drop the focus one of them holds.
        if ('title' in patch) panel.setTitle(view.title);
        if ('title' in patch || 'label' in patch) panel.setLabel(view.label || view.title);
        if ('actions' in patch) panel.setActions(view.actions || []);
        if ('back' in patch) panel.setBack(view.back);   // a second level inside the view: what Back and Escape do, or null
      },
      remove() { if (views.get(id) !== view) return; views.delete(id); sync(); view.node.remove(); },
    };
  }

  // -- the chat's other side panes, inside this panel ---------------------------------------------------------------
  register('pane', { title: '', label: 'Side pane', node: paneHolder, priority: 3,
    wanted: () => !!hosted, dismiss() { hosted?.close(); } });
  /** Show a side pane inside the panel (chatPaneLayout.js). `divider` is its resize handle, kept just before the panel; `close` closes
   *  the pane (another view asked for the place). Returns { release() } for when the pane goes. */
  function hostPane(node, { close, divider = null, size = '' } = {}) {
    hosted = { node, close, size };
    sync();
    if (divider && panel.root.parentNode === host) host.insertBefore(divider, resizerBefore());
    // Moved without reloading what is in it where the browser can (an app or document frame).
    for (const old of [...paneHolder.children]) if (old !== node) old.remove();
    if (node.parentNode !== paneHolder) { if (paneHolder.moveBefore && node.isConnected) paneHolder.moveBefore(node, null); else paneHolder.append(node); }
    return {
      release() {
        if (hosted?.node !== node) return;
        hosted = null;
        // A pane replacing this one is put in before this runs: nothing else flashes in between.
        queueMicrotask(() => sync());
      },
    };
  }
  const resizerBefore = () => (handle.parentNode === host ? handle : panel.root);

  // Tab stays inside a phone sheet, like the app's other sheets.
  const onKey = event => {
    if (event.key !== 'Tab' || !shown || !phone() || !panel.root.contains(document.activeElement)) return;
    // An editor's text (contenteditable) is a stop too: the Workspace's code is the last one in its sheet.
    const stops = [...panel.root.querySelectorAll('button:not([disabled]), [href], input, select, textarea, [contenteditable="true"], [tabindex]:not([tabindex="-1"])')].filter(node => node.getClientRects().length);
    if (!stops.length) return;
    const first = stops[0], last = stops[stops.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };
  document.addEventListener('keydown', onKey, true);
  // A side pane opening or closing, and the window changing width, decide what is due and where it sits.
  const classes = new MutationObserver(() => sync());
  classes.observe(host, { attributes: true, attributeFilter: ['class', 'style'] });   // style: the line between two chats was moved
  const onResize = () => { if (shown) { place(); layout(shown); } sync(); };
  window.addEventListener('resize', onResize);
  // Sized in the next frame, never inside the observer's own delivery: the width it writes resizes the panes other
  // observers watch (a "ResizeObserver loop" when the Makes pane opened a PDF, chat-smoke 2026-12-07).
  let sizeFrame = 0;
  const observer = new ResizeObserver(() => {
    if (sizeFrame) return;
    sizeFrame = requestAnimationFrame(() => { sizeFrame = 0; if (shown?.wide) size(); sync(); });
  });
  observer.observe(host);

  const api = current = {
    panel, register, request, dismiss, sync, hostPane, host,
    /** The id of the view on screen, or null. */
    view: () => shown?.id || null,
    isShowing: id => shown?.id === id,
    /** Whether another side pane has the panel's place right now. */
    steppedAside: () => paneOpen(),
    dispose() {
      if (disposed) return;
      disposed = true; classes.disconnect(); observer.disconnect(); cancelAnimationFrame(sizeFrame);
      window.removeEventListener('resize', onResize); document.removeEventListener('keydown', onKey, true);
      host.classList.remove('has-side-panel', 'side-panel-floats', 'side-panel-wide', 'side-panel-dim', 'side-dragging'); host.style.removeProperty('--chat-side-main');
      handle.remove(); backdrop.remove(); panel.dispose();
      if (current === api) current = null;
    },
  };
  return api;
}
