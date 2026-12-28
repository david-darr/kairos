// The window's address (routes plan, 2026-12-09): keeps location in step with the page on screen, and the page in
// step with Back and Forward. routes.js says what each address means; app.js opens pages (initRouter's `open`).
//
// - A navigation that changes the page pushes its address; redirects, old-link rewrites and small refinements replace it.
// - Back and Forward run the address without pushing; a page that asks before leaving (leaveGuard.js) can refuse, and
//   the address it was on comes back.
// - Settings is an overlay: opening it pushes /settings/<section>, closing it goes back to the page underneath.
// - Only when the app is served from its own root (the backend, or a test server like it): the website's demo runs the
//   same code from a folder or from disk, where a page address would mean nothing, so there it writes no address.
import { formatRoute, parseRoute, settingsRoute, foreignRestore } from './routes.js';

export const routingOn = (() => {
  try {
    return /^https?:$/.test(location.protocol) && new URL(import.meta.url).pathname === '/static/js/router.js';
  } catch { return false; }
})();

let hooks = null;          // from app.js: open, openSettings, closeSettings, hasGuard, canLeave, note, allowed
let pageKey = null;        // the address of the page on screen (never a Settings address)
let chatWindow = false;    // a popped-out chat window keeps ?window=chat on its one chat
const listeners = new Set();
// Closing Settings steps Back off its address; a page opened in the same moment (a link inside Settings) waits for
// that step, or its address would be written first and then stepped back over.
let steppingBack = null;   // { done: Promise, resolve }
const here = () => location.pathname + location.search;
// Whose page the address is (app.js sets it once signed in): kept with the last address of a full window, so a
// restore never opens one account's page under another (foreignRestore).
const LAST = 'kairos:last-address';
let account = null;
function remember(key) {
  if (!routingOn || chatWindow || !account || isSettings(key)) return;
  try { localStorage.setItem(LAST, JSON.stringify({ address: key, account })); } catch { /* storage is optional */ }
}
export function setAddressAccount(name) { account = typeof name === 'string' && name ? name : null; }
// True when this window opened on the address a different account left (read before this account writes its own).
export function openedOnAnotherAccountsPage(route) {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(LAST) || 'null'); } catch { /* none */ }
  return route?.kind === 'page' && foreignRestore(saved, route.canonical, account);
}
const isSettings = key => key === '/settings' || key.startsWith('/settings/');

// Something else in this window wants to know the address changed (tabSwitcher.js: the open tab follows it).
export function onRoute(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function tell(key, extra) { for (const fn of [...listeners]) { try { fn(key, extra); } catch (error) { console.error(error); } } }

function write(key, { replace = false, state = null } = {}) {
  if (!routingOn) return;
  if (steppingBack) { steppingBack.done.then(() => write(key, { replace, state })); return; }
  try {
    if (replace) history.replaceState(state, '', key);
    else history.pushState(state, '', key);
  } catch { /* An address that cannot be written leaves the page as it is. */ }
}

// A window tab was pressed and its page is awaited (app.js tabFade): what the page still standing there writes now would take the
// address, and the open tab with it, back from the page the person chose last.
let leaving = false;
export function pageLeaving(on) { leaving = on; }
// The page on screen moved to (tab, options). `replace` for a redirect or refinement; `title` names its window tab.
export function noteRoute(tab, options = {}, { replace = false, title = '' } = {}) {
  if (leaving) return null;
  let key = formatRoute(tab, options);
  if (!key) return null;
  if (chatWindow) {
    // A popped-out chat window shows one chat; its address is that chat's (electron/chat-windows.js accepts only that).
    const chat = parseRoute(key, location.origin);
    if (chat.tab !== 'chat' || !chat.options.sessionId) return null;
    key = `${key.split('?')[0]}?window=chat`;
    replace = true;
  }
  pageKey = key;
  if (routingOn && here() !== key) write(key, { replace: replace || isSettings(here()) && !history.state?.kairosOverlay });
  remember(key);
  tell(key, { title, replace });
  return key;
}

// The page has a better name now (a chat's title once it loaded): its window tab shows it.
export function noteTitle(title) { if (pageKey && title) tell(pageKey, { title, titleOnly: true }); }

// Settings opened on (or moved to) a section, or closed (section null). Its address sits over the page's.
export function noteSettings(section) {
  if (!routingOn || chatWindow) return;
  const current = here();
  if (section === null || section === undefined) {
    if (!isSettings(current)) return;
    if (history.state?.kairosOverlay && !steppingBack) {
      let resolve;
      const done = new Promise(r => { resolve = r; });
      steppingBack = { done, resolve };
      setTimeout(() => finishStepBack(), 1000);   // a Back that never arrives must not hold addresses forever
      history.back();
    } else write(pageKey || '/', { replace: true });
    return;
  }
  const key = settingsRoute(section);
  if (current === key) return;
  if (isSettings(current)) write(key, { replace: true, state: history.state });
  else write(key, { state: { kairosOverlay: true } });
}

function finishStepBack() {
  if (!steppingBack) return false;
  const { resolve } = steppingBack;
  steppingBack = null;
  resolve();
  return true;
}

// Back and Forward: open what the address names, without writing a new one.
async function onPopState() {
  if (finishStepBack()) return;   // Settings closing stepped off its own address
  if (!hooks) return;
  const key = here();
  const route = parseRoute(location.href, location.origin);
  if (route.kind === 'settings') { await hooks.openSettings(route.settings, { fromHistory: true }); return; }
  // The phone's Settings is a page of its own, so leaving it draws the page again even when the address is the same.
  const redraw = hooks.closeSettings?.() === 'rerender';
  if (key === pageKey && !redraw) return;
  if (hooks.hasGuard() && !await hooks.canLeave()) {
    // The page asked to stay: its address comes back (Forward history past it is lost, as in a browser that asks).
    write(pageKey || '/');
    return;
  }
  if (route.kind !== 'page' && route.kind !== 'legacy') {
    hooks.note?.('That page does not exist.');
    pageKey = '/';
    write('/', { replace: true });
    await hooks.open('home', {}, { history: 'none' });
    return;
  }
  if (!hooks.allowed(route.tab)) {
    hooks.note?.(hooks.refusal?.(route.tab) || 'That page is not available here.');
    pageKey = '/';
    write('/', { replace: true });
    await hooks.open('home', {}, { history: 'none' });
    return;
  }
  pageKey = route.canonical || key;
  if (route.canonical && route.canonical !== key) write(route.canonical, { replace: true });
  remember(pageKey);
  tell(pageKey, { replace: true, fromHistory: true });
  await hooks.open(route.tab, route.options, { history: 'none' });
}

// Desktop app: the mouse's back and forward buttons and Alt+Left/Right step through this window's history. A browser
// does this itself. Browse keeps its own (its tabs have their own history).
function inBrowse() { return document.documentElement.dataset.appMode === 'browse'; }
function installDesktopKeys() {
  if (!window.jarvis) return;
  window.addEventListener('mouseup', event => {
    if ((event.button !== 3 && event.button !== 4) || inBrowse()) return;
    event.preventDefault();
    if (event.button === 3) history.back(); else history.forward();
  });
  window.addEventListener('keydown', event => {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || inBrowse()) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
    event.preventDefault();
    if (event.key === 'ArrowLeft') history.back(); else history.forward();
  });
}

let installed = false;
export function initRouter(appHooks, { singleChatWindow = false } = {}) {
  hooks = appHooks;
  chatWindow = singleChatWindow;
  if (installed) return;
  installed = true;
  window.addEventListener('popstate', () => { onPopState().catch(error => console.error('Back/Forward failed', error)); });
  // Settings says where it is (views/settings.js): its address follows.
  document.addEventListener('kairos:settings-route', event => noteSettings(event.detail?.section ?? null));
  // An installed tab moved inside itself (Studio opening a video): /tab/<slug>/<path>.
  document.addEventListener('kairos:tab-route', event => {
    const { slug, path = '', replace = false } = event.detail || {};
    if (typeof slug === 'string') noteRoute(slug, path ? { tabPath: path } : {}, { replace });
  });
  installDesktopKeys();
}

// The address this window was opened on, read once at start-up. Served from a folder (the website's demo, at /demo/), the
// folder names no page: only what follows it counts, so the demo opens on Home without "That page does not exist".
export function startRoute() {
  if (!routingOn) return parseRoute('http://kairos/' + location.search + location.hash, 'http://kairos');
  return parseRoute(location.href, location.origin);
}
export const currentPageRoute = () => pageKey;
