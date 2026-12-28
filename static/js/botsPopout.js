// The Bots popup (David, 2026-11-20: "work like chats"). On a desktop, Bots keeps the normal Kairos sidebar; its
// row there opens Bots home and this popup beside the sidebar, which holds what the Bots sidebar showed (botsRail.js
// in popout mode): Your bots with New and More, the Inbox, search, Kip, channels and rooms, teams, every bot,
// Archived and Automations. It uses the chat history popout's frame, slide and Keep open (chatHistoryPopout.js).
// Opening a bot, a conversation or a Bots page closes it unless Keep open is on. Phones keep their own Bots menu.
import { el } from './api.js';
import { ICONS } from './icons.js';
import { mountBotsRail } from './botsRail.js';
import { mountBotsList } from './botsList.js';
import { icon } from './botsIcons.js';
import { closeChatHistory } from './chatHistoryPopout.js';
import { motionMs } from './motionTokens.js';
import { loadBotsCss } from './botsUi.js';

const KEEP_KEY = 'kairos:bots-popout-keep-open';
let current = null;

export function isBotsPopoutOpen() { return !!current; }
export function closeBotsPopout(restore = false) { current?.close(restore); }

const botsRow = () => document.querySelector('#rd-primary .rd-bots-row');

/** @param {{opener?: HTMLElement}} [options] */
export function openBotsPopout({ opener = document.activeElement } = {}) {
  if (current) return;
  if (!matchMedia('(min-width: 769px)').matches) return;
  // 2.4.0 Bots pages (host feature bots_redesign): the dock holds the Bots list (botsList.js) as drawn, with Keep open and
  // Close in its head, and opens over any tab like Chats' list: the Bots row opens it, not Bots home (David, 2026-12-18).
  const v24 = !!document.documentElement?.classList?.contains('bots-v24');
  // One popup beside the sidebar at a time.
  closeChatHistory(false);
  let keepOpen = false;
  try { keepOpen = localStorage.getItem(KEEP_KEY) === 'true'; } catch { /* optional */ }
  let disposed = false;

  const title = el('h2', { class: 'rd-history-title', id: 'rd-bots-popout-title', text: 'Bots' });
  const keep = el('button', { type: 'button', class: 'rd-history-keep rd-press', 'aria-pressed': String(keepOpen), text: 'Keep open',
    title: 'Keep this open while you open bots' });
  keep.addEventListener('click', () => {
    keepOpen = !keepOpen; keep.setAttribute('aria-pressed', String(keepOpen));
    try { localStorage.setItem(KEEP_KEY, String(keepOpen)); } catch { /* optional */ }
  });
  const closeBtn = el('button', { type: 'button', class: 'rd-history-icon rd-press rd-press-round', 'aria-label': 'Close bots', title: 'Close' });
  closeBtn.innerHTML = ICONS.close;
  closeBtn.addEventListener('click', () => close(true));
  const body = el('div', { class: 'rd-bots-popout-body' });
  const panel = v24
    ? el('aside', { id: 'rd-bots-popout', class: 'rd-history rd-bots-popout rd-bots-dock', role: 'dialog', 'aria-label': 'Bots' }, [body])
    : el('aside', { id: 'rd-bots-popout', class: 'rd-history rd-bots-popout', role: 'dialog', 'aria-labelledby': 'rd-bots-popout-title' }, [
      el('header', { class: 'rd-history-head' }, [title, keep, closeBtn]), body]);
  // The list's tokens, menus and dialogs are scoped to Bots (bots.css); on another tab <body> carries that scope while it
  // is open, as Kip's page does (views/kip.js).
  const scoped = v24 && !document.body.dataset.appMode;
  if (scoped) { document.body.dataset.appMode = 'bots'; document.body.classList.add('bl-dock-scope'); }
  if (v24) { keep.classList.add('bl-keep'); closeBtn.className = 'bl-icon rd-press'; closeBtn.innerHTML = ''; closeBtn.append(icon('x', { size: 16 })); }
  // Right after the sidebar in the page, so Tab goes from the sidebar into the popup, then on to the page (2026-11-24).
  const sidebar = document.getElementById('sidebar');
  if (sidebar) sidebar.after(panel); else document.body.append(panel);
  let unmountRail;
  if (v24) {
    Promise.all([loadBotsCss('/static/css/bots.css'), loadBotsCss('/static/css/bots-v24.css')]).catch(() => {});
    const list = mountBotsList(body, { onNavigate: () => onNavigate(), tools: [keep, closeBtn] });
    unmountRail = () => list.dispose();
  } else unmountRail = mountBotsRail(body, { popout: true });
  void panel.offsetWidth;
  panel.classList.add('is-on');
  // Focus moves into the popup, as Chats' does (its search field). The rail is hidden until its stylesheets load,
  // so try again for a few frames until the field can take focus.
  let tries = 0;
  const focusIn = () => {
    if (disposed) return;
    panel.querySelector('.bots-rail-search, .bl-find-input')?.focus({ preventScroll: true });
    if (panel.contains(document.activeElement) || ++tries > 30) return;
    requestAnimationFrame(focusIn);
  };
  focusIn();

  // Any navigation (a bot, a conversation, Automations, the team map) closes it unless Keep open is on.
  const onNavigate = () => { if (!keepOpen) close(false); };
  // Clicks on the page or the sidebar close it, as with Chats. Menus, panels and dialogs the rail opens sit on the
  // body outside both, so they leave it open; the Bots row toggles it with its own click.
  const outside = event => {
    if (keepOpen || panel.contains(event.target) || event.target.closest?.('.rd-bots-row')) return;
    if (event.target.closest?.('#sidebar, #content')) close(false);
  };
  const onKey = event => {
    if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('.bots-menu:not([data-closing]), dialog[open]')) return;
    // Escape belongs to whatever has focus: a bot panel, the workbench or a call closes first. Only focus in the popup,
    // on its Bots row or nowhere at all closes the popup.
    const at = document.activeElement;
    if (at && at !== document.body && !panel.contains(at) && !at.closest?.('.rd-bots-row')) return;
    event.preventDefault(); close(true);
  };
  // Chats opening closes this one; leaving Bots (Home, any Kairos tab) or reaching phone width does too.
  const onHistory = event => { if (event.detail?.open) close(false); };
  const desktop = matchMedia('(min-width: 769px)');
  const onWidth = () => { if (!desktop.matches) close(false); };
  const modeWatch = new MutationObserver(() => { if (document.documentElement.dataset.appMode !== 'bots') close(false); });
  if (!v24) modeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-app-mode'] });
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  document.addEventListener('keydown', onKey);
  document.addEventListener('jarvis:navigate', onNavigate);
  document.addEventListener('kairos:chat-history', onHistory);
  desktop.addEventListener('change', onWidth);
  document.documentElement.classList.add('rd-history-docked');
  if (v24) document.documentElement.classList.add('rd-history-bots');   // the dock's own width and its slide over a narrow page (bots-v24.css)
  const row = botsRow();
  row?.setAttribute('aria-expanded', 'true'); row?.classList.add('is-open');

  function close(restore) {
    if (disposed) return;
    disposed = true; current = null;
    panel.removeAttribute('id'); panel.inert = true; panel.classList.remove('is-on');
    // At phone width its fade rules (desktop only) no longer apply, so waiting for the fade would leave it in the page as
    // a plain block for 240 ms, pushing the whole page off screen (2026-12-01): it goes at once, as with reduced motion.
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || !desktop.matches) { unmountRail(); panel.remove(); }
    else setTimeout(() => { unmountRail(); panel.remove(); }, motionMs('--rd-dur-fade', 200) + 40); // gone once its fade (redesign-sidebar.css .rd-history) has ended, with slack
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('jarvis:navigate', onNavigate);
    document.removeEventListener('kairos:chat-history', onHistory);
    desktop.removeEventListener('change', onWidth); modeWatch.disconnect();
    if (scoped) document.body.classList.remove('bl-dock-scope');
    if (scoped && document.body.dataset.appMode === 'bots' && document.documentElement.dataset.view !== 'kip') delete document.body.dataset.appMode;
    // Chats may have taken the dock already.
    if (!document.getElementById('rd-history')) document.documentElement.classList.remove('rd-history-docked');
    document.documentElement.classList.remove('rd-history-bots');
    const bots = botsRow();
    bots?.setAttribute('aria-expanded', 'false'); bots?.classList.remove('is-open');
    // The sidebar is rebuilt when Bots opens, so the saved opener may be gone: fall back to the current Bots row.
    const back = opener?.isConnected ? opener : bots;
    if (restore) back?.focus({ preventScroll: true });
  }
  current = { close };
}
