import { ICONS } from "./icons.js";
import { noticeDuringCall } from './callPrivacy.js';
import { WORDMARK } from "./brand.js";
import { api, toast, useAppMenusForSelects } from "./api.js";
import { desktopOnlyHere, hostName } from "./hostCheck.js";
import * as onboarding from "./onboarding.js";
import * as auth from "./auth.js";
import * as commandPalette from "./commandPalette.js";
import * as floatingProgress from "./floatingProgress.js";
import * as chatStream from "./chatStream.js";
import { setupSidebar, restoreSidebar } from "./sidebar.js";
import { parseChatWindow } from './chatWindowRoute.js';
import { setPaneUser } from './chatPaneStack.js';
import { closeBrowser, openBrowser, openInBrowse } from "./browserPane.js";
import { initAppearance, setAppearanceBrandDefaults } from "./appearance.js";
import { loadBusinessBrand, brandAppearanceDefaults, decorateBrandButton, businessBrand, businessHidesTab, businessHidesMode } from "./businessBrand.js";
import { initLayout, setKnownTabs, sidebarLayout, pinnedTabs, topTabs } from "./layout.js";
import { initNeedsSnooze } from "./needsSnooze.js";
import { renderDesktopNav, clearDesktopNav, mountSearchRow } from "./sidebarNav.js";
import { registration as notificationRegistration } from './mobileNotifications.js';
import { mountMobileChrome } from './mobileChrome.js';
import { mountPageSearch } from './mobilePageSearch.js';
import { phoneRoute, initMobileShell, isPhoneShell } from './mobileShell.js';
import { kipBotId, onCompanion } from './kipCompanion.js';
import { hasLeaveGuard, canLeaveView } from './leaveGuard.js';

import { mountForgeRail } from './forgeRail.js';
import { MODES, FORGE_NAV, BOTS_NAV, restoreMode, modeForTab, homeTabFor } from './appModes.js';
import { createSwitcher } from './appSwitcher.js';
import { normalizeBotsTarget, sessionTarget } from './botsNavigation.js';
import { createWatcher as watchBotInbox, prefs as botNotifyPrefs } from './botNotifications.js';
import './cliPair.js'; // terminal pairing prompts (Kairos CLI)
import { mascotPng } from './mascot.js';
import { avatarSpec } from './agentAvatar.js';
import { notchNavigation, whenReady } from './notchNavigate.js';
import { mountAccountSwitcher, refreshSwitcher, followOtherWindows, paintAccountColor, addAccount, signOutAll, leaveAccount } from './accountSwitcher.js';
import { BUILT_IN, parseRoute } from './routes.js';
import { initRouter, noteRoute, startRoute, setAddressAccount, openedOnAnotherAccountsPage } from './router.js';
import { initTabs, installTabKeys, tabsEnabled } from './tabSwitcher.js';
import { installTabStrip, markFadeParts } from './windowTabStrip.js';
import { installGoTo, openGoTo } from './goToBox.js';

let forgeRailCleanup = () => {};
let forgeSearchCleanup = null;
restoreSidebar();
if (window.jarvis?.browser) document.documentElement.classList.add("electron-shell");
if (/mac/i.test(navigator.userAgentData?.platform || navigator.platform || "")) document.documentElement.classList.add("platform-mac");

// Nav order matches David's Figma wireframe, minus "New Chat" and "Search"
// as separate items (David's call, 2026-08-31) — both live inside the Chats
// view itself (its own "+ New Chat" button, and chat-message search once
// that's built server-side), so dedicated top-level nav entries were just
// redundant with Chats. Settings moved out of this list entirely (David's
// ask, 2026-08-31) — it's now the sidebar-footer user card instead of a
// top-level nav item, matching the Odysseus screenshot's bottom-left
// avatar+username+gear pattern.
// The order and groups shown come from layout.js (Settings > Layout). The old
// Agents tab is retired: its links still work, but they open Bots (botsNavigation.js).
const NAV = [
  { id: "home", label: "Home", icon: "home" },
  { id: "chat", label: "Chats", icon: "chats" },
  { id: "notes", label: "Notes", icon: "notes" },
  { id: "library", label: "Library", icon: "library" },
  { id: "calendar", label: "Calendar", icon: "calendar" },
  { id: "email", label: "Email", icon: "email" },
  { id: "tasks", label: "Automations", icon: "tasks" },  // renamed from Tasks (2026-11-17); the id stays,
  { id: "tool-store", label: "Tool Store", icon: "store" },
  { id: "cookbook", label: "Cookbook", icon: "cookbook" },
];

// No tabs currently stubbed — Gallery was removed entirely (David's ask
// 2026-09-01, "we don't need it anymore"), Library shipped for real in
// Phase 7. Left as a real (if empty) mechanism rather than deleted outright:
// still the honest place a future genuinely-deferred tab would go, matching
// the project's "no fake UI" rule.
const STUB_TABS = new Set();
// The built-in tabs this install shows: all of them, less what a business install leaves out.
const shownNav = () => NAV.filter((item) => !businessHidesTab(item.id));
// Tabs either mode may open without switching mode (none since the Design tab
// moved into Library, David 2026-10-22).
const SHARED_TABS = new Set();
let forgeAccess = false; // this account may use this computer's shell and files (Forge needs it)
let appMode = 'kairos';
let navigationRequests = 0;  // every navigation that got past the leave guard (switchMode compares it)
// Browse is the desktop app's alone (Kairos Browser Phase 1): its tabs are
// native views, which the web and phone clients cannot have.
const browseDesktop = !!(window.jarvis && window.jarvis.browse);
// Whether this person has machine access is not known yet; buildSidebar() puts an account without it back out of Forge.
try { appMode = restoreMode(localStorage.getItem('kairos:app-mode'), true, true, browseDesktop); } catch { /* Device storage is optional. */ }
// The marker must match a mode restored at startup, not only one switched to.
document.documentElement.dataset.appMode = appMode;
// Bots is for every account; Forge needs machine access (it builds and runs apps on this computer).
// A business install has no Forge at all (businessBrand.js).
function modeAllowed(mode) { return mode === 'kairos' || mode === 'bots' || (mode === 'forge' && forgeAccess && !businessHidesMode('forge')) || (mode === 'browse' && browseDesktop); }
function allowedModes() { return MODES.filter(modeAllowed); }
function rememberMode(mode) {
  appMode = mode;
  document.documentElement.dataset.appMode = mode;
  try { localStorage.setItem('kairos:app-mode', mode); } catch { /* Device storage is optional. */ }
}
export async function switchMode(mode) {
  if (!modeAllowed(mode)) return;
  rememberMode(MODES.includes(mode) ? mode : 'kairos');
  // 2026-11-29 (David: tab changes feel slow): the sidebar redraws from what it last knew (buildSidebar), in the same
  // moment as the page is asked for, so the mode's home does not wait on the network. A navigation asked for later wins
  // by navigationVersion, as it does for every tab change.
  const built = rebuildSidebar();
  const shown = switchTab(homeTabFor(appMode));
  await built;
  return shown;
}

const modules = {};
// Folder views come from /tab-files; old split views use /custom-views.
// Their manifest supplies the module and optional stylesheet URLs.
const customViewUrls = {};
const customStyleUrls = {};
// A tab whose tab.json says "style": "own" opts out of the shared tab look (2026-11-17); its view root says so.
const customStyleModes = {};
const customStyles = new Map();

async function loadModule(tabId) {
  const style = customStyleUrls[tabId];
  if (style) {
    if (!customStyles.has(style)) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = style;
      // Rendering waits for the stylesheet; two simultaneous navigations
      // share the same link and promise instead of adding it twice.
      customStyles.set(style, new Promise((resolve, reject) => {
        link.onload = resolve;
        link.onerror = () => { customStyles.delete(style); link.remove(); reject(new Error(`Could not load ${style}`)); };
        document.head.appendChild(link);
      }));
    }
    await customStyles.get(style);
  }
  if (modules[tabId]) return modules[tabId];
  const custom = customViewUrls[tabId];
  const path = custom || (STUB_TABS.has(tabId) ? "./views/stub.js" : `./views/${tabId}.js`);
  modules[tabId] = await import(path);
  return modules[tabId];
}

let activeTab = null;
let activeAgentId = null;  // the bot page open now, if any (bot notifications skip it)
let activeUnmount = null; // set by a view's render() if it needs teardown (e.g. home.js's WebGL scene)

// Each navigation owns a fresh root. A late response from a previous view
// can only update its detached root, never overwrite the current screen.
// View modules must preserve this id and use classes for their layouts.
let view = document.getElementById("view-content");
let navigationVersion = 0;
// A reload or close cuts off the reads of the view still opening: that is not a failure to show or log. If the page
// stays (a leave guard said no), the mark clears a second later.
let unloading = false;
addEventListener('beforeunload', () => { unloading = true; setTimeout(() => { unloading = false; }, 1000); });

// Home is the New chat screen (2026-11-17): the route `home` renders the chat view's start screen, so
// the old Home-to-Chat halftone transition is gone and every tab change cross-fades (fadeSwitch).
export function switchTab(tabId, options = {}) {
  // A tab a business install leaves out (Cookbook) opens Home instead, from any old link or command.
  if (businessHidesTab(tabId)) tabId = 'home';
  // Unsaved edits (leaveGuard.js): the view on screen may ask first.
  if (hasLeaveGuard()) return canLeaveView().then(ok => ok ? switchTabNow(tabId, options) : undefined);
  return switchTabNow(tabId, options);
}

// Old Agents links, notifications and chips land on their Bots destination before
// the mode and the phone route are worked out (Phase 1 design, section 7). The
// normalizer keeps only the fields it knows; the panel page and card ride along.
function routeLegacy(tabId, options = {}) {
  // Kip is one place (2026-12-04): its row, its Bots card, a notification and a link all open the Kip page in Kairos, not
  // a bot page in Bots mode. A bot id that is not Kip, or an id not known yet, goes on as before (botsShell sends Kip on).
  if (tabId === 'botsShell' && options.agentId && options.agentId === kipBotId()) {
    const { agentId, ...rest } = options;
    return { tab: 'kip', options: rest };
  }
  if (tabId !== 'agents') return { tab: tabId, options };
  const { tab, ...rest } = normalizeBotsTarget('agents', options);
  for (const key of ['panelPage', 'panelCard']) if (tab === 'botsShell' && typeof options[key] === 'string') rest[key] = options[key];
  return { tab, options: rest };
}

function switchTabNow(tabId, options) {
  navigationRequests++;
  ({ tab: tabId, options } = routeLegacy(tabId, options));
  // Designs live in Library > Designs (David, 2026-10-22): the old Design tab and its links open there.
  if (tabId === 'design') { options = { ...options, section: 'designs' }; tabId = 'library'; }
  if (tabId === 'home') options = { ...options, home: true };
  // The address follows the page (router.js): pushed for a navigation, replaced for a redirect, left alone for Back and
  // Forward, which already moved it. Worked out before the phone route, which shows some pages differently, not elsewhere.
  const { navHistory = 'push', tabChange = false, ...shown } = options || {};
  options = shown;
  if (navHistory !== 'none' && modeAllowed(SHARED_TABS.has(tabId) ? appMode : modeForTab(tabId))) noteRoute(tabId, options, { replace: navHistory === 'replace' });
  ({ tab: tabId, options } = phoneRoute(tabId, options));
  if (tabId === 'forgeSession') tabId = 'forgeShell';
  if (tabId === 'forgeShell' && activeTab === 'forgeShell' && modules.forgeShell) {
    closeMobileMenu();
    return modules.forgeShell.open(options);
  }
  // A window tab change (the tab strip, Ctrl+Tab, Go to) always cross-fades: two chats are two tabs (2026-12-11).
  const fades = !isPhoneShell() && activeTab && document.startViewTransition;
  if (!isPhoneShell() && activeTab && tabChange) return tabFade(tabId, options, navigationRequests);
  // Home and Chats are one surface (the New chat start screen): moving between them does not fade; opening a conversation does.
  if (['home', 'chat'].includes(tabId) && ['home', 'chat'].includes(activeTab) && !options.sessionId) return performSwitch(tabId, options);
  // Every other tab change cross-fades (below); the phone shell changes tabs without it.
  if (fades && tabId !== activeTab) return fadeSwitch(tabId, options, navigationRequests);
  return performSwitch(tabId, options);
}

// Tab change (2026-11-17, the mock's "tab change" curve): the old tab fades out and settles to .985 while the new
// one fades in from .985, 120 ms on the quick ease-out since 2026-11-29 (redesign-shell.css :root.tab-fade; reduced
// motion: a plain fade). Only #view-content is captured, so the sidebar and the rest of the page stay put. The
// new tab is captured once it has drawn, or after FIRST_DRAW_WAIT at most, so a slow tab never freezes the screen: it
// fades in as "Loading" and fills as it arrives. Changing to the same tab (a chat opening another chat) is
// not a tab change and does not fade.
let fadeRun = 0;
// The fade waits for the new tab's first draw, but never longer than this (2026-11-29: was 220 ms; the new tab
// is on screen within about 100 ms of the click, and a slow one fades in as "Loading" and fills as it arrives).
const FIRST_DRAW_WAIT = 80;
// A sidebar rebuild that logs its failure (the console check of the UI tests sees it) instead of hiding it.
const rebuildSidebar = () => buildSidebar().catch(error => { console.error('Sidebar rebuild failed', error); });
// The new page shows something real: its own #view-content, with content that is not the "Loading" placeholder.
function newPageShows(before) {
  const view = document.getElementById("view-content");
  return !!view && view !== before && view.childElementCount > 0 && !view.querySelector(":scope > .empty-state[role=status]");
}
function fadeSwitch(tabId, options, request) {
  const root = document.documentElement;
  const before = document.getElementById("view-content");
  root.classList.remove("tab-fade-go");
  root.classList.add("tab-fade");
  const run = ++fadeRun;   // a quick second change skips the first transition; only the latest may end the fade
  // A window-tab fade this one cut short can no longer end itself (its end() sees a newer run and returns), so its
  // observer and wt-fade-* classes would stay, leaving the parts of a chat page transparent: this change clears them.
  cancelWindowTabFade(root);
  return new Promise((resolve) => {
    let transition;
    try {
      transition = document.startViewTransition(() => {
        // The transition calls back a frame later. A navigation asked for in the meantime has already run (Home from
        // Chats does not fade) or is queued after this one; either way it is where the person is going, so this one is
        // dropped. Without this a quick Forge then Kairos switched to Kairos Home and then back to Forge (2026-12-01).
        if (request !== navigationRequests) { root.classList.add("tab-fade-go"); resolve(); return; }
        const ctx = {};
        const drawn = performSwitchNow(tabId, options, ctx);
        drawn.then(() => ctx.rebuild).then(resolve, resolve);
        // 2026-12-11 (David: "isnt smooth at all"): the callback no longer waits for the new page. The browser stops
        // drawing until this callback settles, so waiting froze the screen, the tab strip's glide with it, for up to
        // FIRST_DRAW_WAIT plus a frame on every switch. Now it returns at once: the old page's picture holds still
        // (redesign-shell.css: the fade waits, paused, for .tab-fade-go) while the new page builds live underneath at
        // opacity 0, and the cross-fade starts on the frame after it has drawn (or FIRST_DRAW_WAIT at most).
        // 2026-12-11 (shell-speed: Home, Library and Tool Store took 6 to 8 frames from drawn to half visible): the fade
        // starts on the first frame the new page shows real content, not when its whole switch has settled (Home waits
        // for its data after it first draws). Added inside the frame's callback, the class takes effect in that same
        // frame. The settled switch and FIRST_DRAW_WAIT stay as the latest it can start.
        let going = false;
        const go = () => { if (!going && run === fadeRun) { going = true; root.classList.add("tab-fade-go"); } };
        const watch = () => { if (going || run !== fadeRun) return; if (newPageShows(before)) go(); else requestAnimationFrame(watch); };
        requestAnimationFrame(watch);
        Promise.race([drawn, new Promise((r) => setTimeout(r, FIRST_DRAW_WAIT))]).then(() => requestAnimationFrame(go));
      });
    } catch (_) { root.classList.remove("tab-fade", "tab-fade-go"); performSwitch(tabId, options).then(resolve, resolve); return; }
    transition.ready.catch(() => {});
    transition.finished.finally(() => { if (run === fadeRun) { root.classList.remove("tab-fade", "tab-fade-go"); document.dispatchEvent(new Event('kairos:tab-fade-end')); } });
  });
}

// A window tab switch (the tab strip, Ctrl+Tab, Go to) cross-fades without a view transition (2026-12-11, David: "the
// switching to different tab or adding new tab transition isnt smooth at all"). A view transition takes a picture of
// the page first, and that picture cost a dropped frame (33 to 83 ms) on every switch into or out of a chat. Here the
// page fades out on its own layer (opacity and transform only), the new page is built and drawn while hidden, and it
// fades in on the frame after it has drawn (FIRST_DRAW_WAIT at most). The root keeps .tab-fade while it runs, as with
// fadeSwitch, so what waits for a tab's fade (chatBackdrop.js, the checks) waits for this one too.
const TAB_OUT_MS = 60;
// A chat's page (and Home's) holds the tabs in its own header and fades everything beside the way down to them
// (redesign-shell.css). Those parts carry .wt-fade-part (windowTabStrip.js markFadeParts), so the rules end in a class:
// ending in :not(), every change of a fade class on the root made the browser work out the whole page again, 10 to 13 ms,
// twice in one frame opening Notes (2026-12-11). While such a fade runs, a page put in is marked before it is drawn.
const fadeParts = new MutationObserver(markFadeParts);
function cancelWindowTabFade(root, ...also) {
  fadeParts.disconnect();
  // One write, of the classes that are there: the root's class changes are watched, and removing an absent class still rewrites the attribute.
  const present = ["wt-fade-in", "wt-fade-out", "wt-fade-wait", ...also].filter(name => root.classList.contains(name));
  if (present.length) root.classList.remove(...present);
}
function tabFade(tabId, options, request) {
  const root = document.documentElement;
  const run = ++fadeRun;
  const midway = root.classList.contains("wt-fade-out") || root.classList.contains("wt-fade-wait");
  // Leaving or entering a page that holds the tabs (windowTabStrip.js leadPage).
  const lead = root.classList.contains("wt-in-chat") || ["chat", "home", "kip"].includes(tabId);
  fadeParts.disconnect();
  if (lead) { markFadeParts(); fadeParts.observe(document.getElementById("content") || document.body, { childList: true, subtree: true }); }
  // Read now, while the page's styles are worked out: read after the new page is in, it made the browser work them all
  // out again in the middle of the switch (11 ms, round 5).
  const fadeInMs = parseFloat(getComputedStyle(root).getPropertyValue("--rd-dur-tap")) || 120;
  root.classList.remove("tab-fade-go", "wt-fade-in", "wt-fade-out", "wt-fade-wait");
  root.classList.add("tab-fade", midway ? "wt-fade-wait" : "wt-fade-out");
  const end = () => {
    if (run !== fadeRun) return;
    cancelWindowTabFade(root, "tab-fade");
    document.dispatchEvent(new Event("kairos:tab-fade-end"));
  };
  return new Promise((resolve) => {
    setTimeout(() => {
      // A newer navigation took over while this page faded out: it is where the person is going.
      if (request !== navigationRequests || run !== fadeRun) { end(); resolve(); return; }
      root.classList.replace("wt-fade-out", "wt-fade-wait");
      const ctx = {};
      const drawn = performSwitchNow(tabId, options, ctx);
      drawn.then(() => ctx.rebuild).then(resolve, resolve);
      Promise.race([drawn, new Promise((r) => setTimeout(r, FIRST_DRAW_WAIT))]).then(() => requestAnimationFrame(() => {
        if (run !== fadeRun) return;
        root.classList.replace("wt-fade-wait", "wt-fade-in");
        setTimeout(end, fadeInMs + 20);
      }));
    }, midway ? 0 : TAB_OUT_MS);
  });
}

// A switch is done when the page is drawn and any sidebar rebuild it started has finished.
function performSwitch(tabId, options) {
  const ctx = {};
  return performSwitchNow(tabId, options, ctx).then(() => ctx.rebuild);
}

async function performSwitchNow(tabId, options = {}, ctx = {}) {
  const mode = SHARED_TABS.has(tabId) ? appMode : modeForTab(tabId);
  if (!modeAllowed(mode)) return;
  // 2026-11-29: the sidebar redraws at once from what it last knew (buildSidebar) instead of the page waiting for
  // the network; this switch is done when the page is drawn and that redraw has finished (ctx.rebuild).
  if (mode !== appMode) {
    rememberMode(mode);
    ctx.rebuild = rebuildSidebar();
  }
  const version = ++navigationVersion;
  // The side browser's chrome lives in the Chat view's DOM, but in the
  // desktop app the page itself is a NATIVE view owned by the main process.
  // Replacing the view container below removes the chrome and would leave
  // that native layer floating over the new tab, still loaded and still
  // running scripts. Closing it here is what actually disposes of it.
  closeBrowser();
  // Views that own real resources (currently just home.js's WebGL scene)
  // return a cleanup function from render(). Without calling it here before
  // wiping the DOM, a canvas's animation loop and GPU buffers would keep
  // running forever in the background every time you left that tab — the
  // canvas element is gone, but requestAnimationFrame doesn't know that.
  if (activeUnmount) { activeUnmount(); activeUnmount = null; }

  activeTab = tabId;
  activeAgentId = tabId === 'botsShell' ? (options.agentId || null) : tabId === 'kip' ? (kipBotId() || null) : null;
  // Home keeps its own view id (`home`) while it shows the New chat start screen; the chat styles list it beside `chat`.
  // On a phone Home is the Chats launch page (`mobileLaunch`), so `data-home` says it was reached from the Home row.
  const viewId = tabId;
  document.documentElement.dataset.view = viewId;
  document.documentElement.toggleAttribute('data-home', !!options.home || tabId === 'home');
  document.querySelectorAll(".nav-item").forEach((item) => {
    // The Bots rail marks its own rows: they all share one tab id (botsRail.js).
    if (item.dataset.agentId !== undefined) return;
    const selected = item.dataset.tab === navTabFor(tabId);
    item.classList.toggle("active", selected);
    if (selected) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
  const nextView = document.createElement("div");
  nextView.id = "view-content";
  nextView.className = "view active";
  nextView.dataset.view = viewId;
  // Installed views share a host-level design contract regardless of their ID.
  if (customViewUrls[tabId]) {
    nextView.dataset.customTab = 'true';
    if (customStyleModes[tabId]) nextView.dataset.tabStyle = customStyleModes[tabId];
  }
  view.replaceWith(nextView);
  view = nextView;
  nextView.innerHTML = `<div class="empty-state" role="status">Loading...</div>`;
  try {
    const mod = await loadModule(tabId);
    if (version !== navigationVersion) return;
    const result = await mod.render(nextView, tabId, { ...options, registerCleanup(cleanup) {
      if (version === navigationVersion) activeUnmount = cleanup;
      else cleanup();
    } });
    if (typeof result === "function") {
      if (version === navigationVersion) activeUnmount = result;
      else result();
    }
    if (version === navigationVersion) {
      const disposeSearch = mountPageSearch(nextView, tabId);
      const previousUnmount = activeUnmount;
      activeUnmount = () => { disposeSearch(); previousUnmount?.(); };
    }
  } catch (error) {
    if (version !== navigationVersion || unloading) return;
    if (activeUnmount) { activeUnmount(); activeUnmount = null; }
    nextView.replaceChildren();
    const message = document.createElement("div");
    message.className = "empty-state";
    message.textContent = "This view couldn't load. Try opening it again.";
    nextView.appendChild(message);
    console.error("View failed to load", tabId, error);
  }
  closeMobileMenu();
}

const mobileMenuMedia = matchMedia('(max-width: 768px)');
function syncMobileMenu() {
  const sidebar = document.getElementById('sidebar');
  const open = false;
  document.documentElement.classList.toggle('mobile-menu-open', open);
  sidebar.inert = mobileMenuMedia.matches && !open;
  if (mobileMenuMedia.matches) sidebar.setAttribute('aria-hidden', String(!open));
  else sidebar.removeAttribute('aria-hidden');
}
function closeMobileMenu() {
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('mobile-backdrop').classList.add('hidden');
  syncMobileMenu();
}
// Phone navigation is the sliding sidebar (mobileSidebar.js, 2026-11-02);
// this desktop sidebar stays hidden and inert at phone width.
function setupMobileMenu() {
  mountMobileChrome();
  mobileMenuMedia.addEventListener('change', () => closeMobileMenu(false));
  syncMobileMenu();
}

// How many bot inbox items and results wait on the person: a count on the
// Bots nav item, refreshed every 30 seconds while the page is visible.
let agentBadgeTimer = null;
// Native notifications for new bot items, one per bot per poll (botNotifications.js).
// Electron and browsers both support the Notification API; in Electron no
// permission prompt appears, and a click brings the app window forward.
// The icon is the bot's own face in its needs-you pose (Kairos Mascot build
// spec, 2026-10-22), rasterized once per look; phone push stays generic.
let notifiedAgents = [];
const botInboxWatcher = watchBotInbox({
  names: async () => { notifiedAgents = await api('/api/agents').catch(() => []); return Object.fromEntries(notifiedAgents.map(agent => [agent.id, agent.name])); },
  focusedAgentId: () => {
    if (!document.hasFocus()) return null;
    return activeAgentId;
  },
  show: async ({ agentId, kind, title, body }) => {
    if (!('Notification' in window) || Notification.permission === 'denied') return;
    const agent = notifiedAgents.find(a => a.id === agentId);
    const icon = await mascotPng(avatarSpec(agent || { id: agentId }), kind === 'needs_you' ? 'needs' : 'success', 64).catch(() => null);
    const shownText = await noticeDuringCall(title, body);   // "Call in progress" while a call is on (callPrivacy.js)
    const notify = () => {
      const note = new Notification(shownText.title, { body: shownText.body, tag: `kairos-bot-${agentId}`, silent: false, ...(icon ? { icon } : {}) });
      note.onclick = () => {
        window.jarvis?.showWindow?.(); window.focus();
        document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'botsShell', agentId } }));
        note.close();
      };
    };
    if (Notification.permission === 'granted') notify();
    else Notification.requestPermission().then(result => { if (result === 'granted') notify(); });
  },
});

// The Bots attention host (botsAttentionHost.js, unit U5) owns notifications once it is mounted:
// it is imported lazily, so a tree without it keeps the older inbox poll below.
let attentionHost = null;
async function mountAttention() {
  if (attentionHost) { await attentionHost; return; }
  attentionHost = import('./botsAttentionHost.js').then(module => { module.mountAttentionHost({ notify: true }); return true; }).catch(() => false);
  await attentionHost;
}
// Outside Bots mode (or for a non-admin) the host stops polling; the older inbox watcher covers notices.
function unmountAttention() {
  if (!attentionHost) return;
  const pending = attentionHost;
  attentionHost = null;
  pending.then(ok => ok && import('./botsAttentionHost.js').then(module => module.attentionHost()?.dispose())).catch(() => {});
}

async function refreshAgentBadge() {
  clearTimeout(agentBadgeTimer);
  agentBadgeTimer = setTimeout(refreshAgentBadge, 30000);
  // Bot notifications need this poll most when the window is hidden, so it
  // keeps running then unless they are turned off (2026-10-14).
  if (document.hidden && !botNotifyPrefs().enabled) return;
  const inbox = await api("/api/agents/inbox").catch(() => null);
  // Once the attention host is notifying, the older watcher stays quiet so nothing alerts twice.
  if (inbox && (!attentionHost || await attentionHost.catch(() => false) !== true)) botInboxWatcher(inbox).catch(() => {});
  if (!inbox) return;
  // The Bots button carries the count of what waits on the person: the Bots row in Kairos's top group (sidebarNav.js)
  // and, in Bots mode, the Bots home button.
  for (const item of document.querySelectorAll('#nav .nav-item[data-tab="botsHome"], #rd-primary .nav-item[data-tab="botsHome"]')) {
    const name = 'Bots';
    let badge = item.querySelector(".nav-badge");
    if (!inbox.count) { badge?.remove(); item.setAttribute("aria-label", name); continue; }
    if (!badge) item.append(badge = Object.assign(document.createElement("span"), { className: "nav-badge" }));
    badge.textContent = inbox.count > 99 ? "99+" : String(inbox.count);
    item.setAttribute("aria-label", `${name}, ${inbox.count} waiting on you`);
  }
}
document.addEventListener("jarvis:agents-changed", refreshAgentBadge);

const desktopSidebar = matchMedia("(min-width: 769px)");
desktopSidebar.addEventListener("change", () => { if (document.getElementById("nav")?.childElementCount) buildSidebar(); });

// A business install's own apps sit at the top of the sidebar, under Home and Chats (businessBrand.js).
function businessTop(top, items) {
  const brand = businessBrand();
  if (!brand) return top;
  const apps = Object.keys(brand.apps || {}).filter(id => items.has(id) && !top.includes(id));
  return [...apps, ...top];
}

// The sidebar row a tab lights: a phone's Chats launch page is Chats, and every Bots page is the Bots row.
function navTabFor(tabId) {
  if (tabId === 'mobileLaunch') return 'chat';
  return tabId && tabId !== 'botsHome' && modeForTab(tabId) === 'bots' ? 'botsHome' : tabId;
}

// The Bots row on a desktop (2026-11-20): opens Bots home with the Bots popup beside the sidebar; again, closes it.
async function openBotsPopup() {
  // The 2.4.0 Bots pages (botsRedesign.js): the Bots row opens and closes the Bots list as a dock over any tab, as the Chats
  // row does its list; the list's Home row opens Bots home (David, 2026-12-18).
  const popup = await import('./botsPopout.js');
  if ((await import('./botsRedesign.js').then(m => m.botsRedesignReady(), () => false))) {
    if (popup.isBotsPopoutOpen()) popup.closeBotsPopout(true); else popup.openBotsPopout({ opener: document.activeElement });
    return;
  }
  if (popup.isBotsPopoutOpen()) { popup.closeBotsPopout(true); return; }
  const opener = document.activeElement;
  if (appMode !== 'bots') await switchTab('botsHome');
  if (appMode === 'bots') popup.openBotsPopout({ opener });
}

// What the sidebar last knew from the server: who is signed in and which installed tabs there are. A rebuild draws
// from it in the same moment (no wait, so a mode change shows the new sidebar and the page together; Browse's panel
// docks into a finished sidebar), then asks again and redraws only if the answer changed (2026-11-29, review H1).
let sidebarData = null;
let buildGen = 0;     // the newest rebuild; an older one that is still waiting stops instead of drawing over it
async function sidebarFromServer() {
  const [identity, customTabs] = await Promise.all([api('/api/auth/status').catch(() => null), api("/api/system/custom-tabs").catch(() => [])]);
  return { identity, customTabs };
}
const installedTabs = tabs => tabs.filter((item) => !NAV.some((builtIn) => builtIn.id === item.id));
// `fresh`: the caller knows the answer changed (a tab added or removed in the Tool Store), so wait for the server.
async function buildSidebar({ fresh = false } = {}) {
  const gen = ++buildGen;
  let data = fresh ? null : sidebarData;
  if (!data) {
    data = await sidebarFromServer();
    if (gen !== buildGen) return installedTabs(data.customTabs);
    sidebarData = data;
  } else {
    sidebarFromServer().then(next => {
      if (gen !== buildGen) return;
      const changed = JSON.stringify(next) !== JSON.stringify(sidebarData);
      sidebarData = next;
      if (changed) rebuildSidebar();
    });
  }
  const { identity, customTabs } = data;
  forgeAccess = !!(identity?.machine_access || identity?.is_admin);
  if (!modeAllowed(appMode)) rememberMode('kairos');
  if (appMode === 'bots') mountAttention(); else unmountAttention();
  // The apps this person may use, on the root for the phone drawer (mobileSidebar.js), which has no logo menu.
  const modes = allowedModes();
  document.documentElement.dataset.appModes = modes.join(' ');
  const brand = document.getElementById("brand");
  brand.removeAttribute('role'); brand.removeAttribute('aria-label');
  brand.innerHTML = WORDMARK;
  brand.firstElementChild.classList.add("brand-wordmark");
  brand.firstElementChild.setAttribute("role", "img");
  brand.firstElementChild.setAttribute("aria-label", "Kairos");
  // The app switcher (2026-11-17, replacing the Kairos | Forge | Bots switch and the title bar's mode tabs):
  // the KAIROS logo is a button that opens Kairos, Forge and Browse, whichever this person may use. Bots is
  // a mode of Kairos, entered from its tile, so in Bots the logo still shows KAIROS (appSwitcher.js).
  const apps = modes.filter(mode => mode !== 'bots');
  const shownApp = appMode === 'bots' ? 'kairos' : appMode;
  // With one app (Kairos only) the logo is plain, except in Bots, where it is the way back to Kairos Home.
  // Bots keeps the Kairos sidebar on a desktop (2026-11-20), so Home is a row away there; a phone's Bots still needs the logo.
  const menu = apps.length > 1 || (appMode === 'bots' && !desktopSidebar.matches);
  const switcher = createSwitcher({ modes: apps, current: shownApp, pick: mode => switchMode(mode).then(() => { const back = () => { if (!document.activeElement || document.activeElement === document.body) document.querySelector('#app-switcher')?.focus({ preventScroll: true }); }; back(); setTimeout(back, 300); }), menu });
  brand.replaceChildren(switcher);
  decorateBrandButton(switcher);
  // A development copy (scripts/dev_instance.py) says so on every page, so it
  // is never mistaken for the real app: a small badge under the name in the sidebar's header.
  api("/api/auth/status").then((status) => {
    if (!status?.instance) return;
    const badge = () => Object.assign(document.createElement("span"), { className: "instance-badge", textContent: status.instance.toUpperCase(),
      title: `Development copy "${status.instance}": its own data, separate from your real Kairos` });
    (brand.querySelector('.rd-brand-name') || brand).append(badge());
    document.title = `Kairos (${status.instance})`;
  }).catch(() => {});

  forgeRailCleanup();
  const nav = document.getElementById("nav");
  nav.classList.toggle('rd-stagger', !matchMedia('(max-width: 768px)').matches);
  // Cleared before rebuilding — buildSidebar() now also runs whenever
  // Approved and enabled tabs supply their own sidebar manifests.
  for (const id of Object.keys(customViewUrls)) { delete customViewUrls[id]; delete customStyleUrls[id]; delete customStyleModes[id]; }
  // Bots is a mode of Kairos, entered from its own row under Home (2026-11-17) and from All tabs, so on a
  // desktop Kairos sidebar it is a tab like the rest. It is not in the logo's app menu. Phones have their own.
  // On a desktop, Bots shows this same Kairos sidebar, with its rail in a popup beside it (botsPopout.js, 2026-11-20).
  const kairosSidebar = (appMode === 'kairos' || appMode === 'bots') && desktopSidebar.matches;
  // The desktop Kairos sidebar replaces #nav's children itself (renderDesktopNav), after noting which tab has keyboard
  // focus so the rebuild can keep it there. Emptying #nav here first threw that focus away; the check only passed while
  // the rebuild waited on the network (before 2b2e2e7b), and has failed since (2026-12-01).
  if (!kairosSidebar) nav.innerHTML = "";
  const items = new Map(shownNav().map((item) => [item.id, { id: item.id, label: item.label, svg: ICONS[item.icon] || "" }]));
  for (const item of customTabs) {
    if (items.has(item.id)) continue;
    if (item.view_url) customViewUrls[item.id] = item.view_url;
    if (item.style_url) customStyleUrls[item.id] = item.style_url;
    if (item.style === 'own') customStyleModes[item.id] = 'own';
    items.set(item.id, { id: item.id, label: item.label, svg: item.icon_svg || ICONS.library });
  }
  if (kairosSidebar) items.set('botsHome', { id: 'botsHome', label: 'Bots', svg: ICONS.agents, mark: 'bots' });
  setKnownTabs([...items.values()]);
  // Groups, order and hidden tabs: Settings > Layout (layout.js).
  // Browse is a mode with the normal sidebar (2026-11-24): its own content (address, pins, tabs, tools) is put into #nav
  // by views/browse.js, so the nav items are none and the view re-adds its part when the sidebar is rebuilt (below).
  const modeNav = kairosSidebar ? null : appMode === 'forge' ? FORGE_NAV : appMode === 'bots' ? BOTS_NAV : appMode === 'browse' ? [] : null;
  const groups = modeNav ? [{ ids: modeNav.map(item => item.id) }] : sidebarLayout([...items.keys()]);
  if (modeNav) for (const item of modeNav) items.set(item.id, { ...item, svg: ICONS[item.icon] });
  // Desktop Kairos: the redesigned sidebar and rail (sidebarNav.js).
  let desktopNav = null;
  const openSearch = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
  forgeSearchCleanup?.(); forgeSearchCleanup = null;
  if (kairosSidebar) {
    desktopNav = renderDesktopNav({ nav, items, groups, pinned: pinnedTabs([...items.keys()]), top: businessTop(topTabs([...items.keys()]), items), switchTab, openSearch,
      // All tabs also lists the apps behind the logo, with their marks (Bots is a tab above, not an app here).
      apps: allowedModes().filter(mode => mode === 'forge' || mode === 'browse'), openApp: mode => switchMode(mode),
      openHistory: () => import('./chatHistoryPopout.js').then(module => module.openChatHistory({ switchTab })),
      openBots: openBotsPopup,
      editPins: () => openSettings({ section: 'layout' }) });
  } else clearDesktopNav();
  // Forge and Bots on a desktop keep their own nav but have Search and collapse where Kairos has them.
  if (!kairosSidebar && desktopSidebar.matches) forgeSearchCleanup = mountSearchRow(openSearch);
  for (const group of desktopNav ? [] : groups) {
    if (!group.ids.length) continue;
    if (group.label || group.id === 'main') {
      const label = document.createElement("div");
      label.className = "nav-group-label";
      label.textContent = group.label;
      if (!group.label) { label.textContent = 'Kairos'; label.classList.add('rd-nav-heading'); }
      nav.appendChild(label);
    }
    for (const id of group.ids) {
      const item = items.get(id);
      const navEl = document.createElement("button");
      navEl.type = "button";
      navEl.className = "nav-item";
      navEl.dataset.tab = item.id;
      navEl.setAttribute("aria-label", item.label);
      navEl.innerHTML = `${item.svg}<span></span>`;
      navEl.querySelector("span").textContent = item.label;
      navEl.addEventListener("click", () => switchTab(item.id));
      nav.appendChild(navEl);
    }
  }
  if (appMode === 'forge') forgeRailCleanup = mountForgeRail(nav);
  refreshAgentBadge();

  document.querySelectorAll("#sidebar .nav-item[data-tab], #rd-all-tabs .nav-item").forEach((item) => {
    if (item.dataset.agentId !== undefined) return;
    item.classList.toggle("active", item.dataset.tab === navTabFor(activeTab));
    if (item.dataset.tab === navTabFor(activeTab)) item.setAttribute("aria-current", "page");
  });
  await buildSidebarFooter(identity);
  if (gen !== buildGen) return installedTabs(customTabs);   // a newer rebuild has drawn since; it owns the footer and the event below
  if (desktopNav) document.getElementById("sidebar-footer").prepend(desktopNav.allButton);
  // The sidebar is whole again: a view that lives in it (Browse) puts its part back into #nav.
  document.dispatchEvent(new Event('kairos:sidebar-rebuilt'));
  return installedTabs(customTabs);
}

// Settings' old nav-item slot replaced with the sidebar footer (David's ask
// 2026-08-31, follow-up same day: split into two separate controls rather
// than one combined card). The username card opens a Switch User/Log Out
// menu; the gear button is its own separate click straight into the
// floating Settings window — they're related but distinct actions, not one
// thing.
async function buildSidebarFooter(known) {
  const footer = document.getElementById("sidebar-footer");

  const status = known !== undefined ? known : await api("/api/auth/status").catch(() => null);
  const displayName = !status ? "…" : status.username === "local" ? "Local User" : status.username || "Local User";

  const row = document.createElement("div");
  row.className = "sidebar-footer-row";

  const card = document.createElement("button");
  card.type = "button";
  card.className = "sidebar-user-card";
  card.setAttribute("aria-label", displayName + " · Account menu");
  const avatar = document.createElement("span");
  avatar.className = "sidebar-avatar";
  avatar.textContent = displayName.slice(0, 1).toUpperCase();
  const userName = document.createElement("span");
  userName.className = "sidebar-user-name";
  userName.textContent = displayName;
  card.append(avatar, userName);

  // Profile reuses these hidden account actions and their authorization gates.
  const menu = document.createElement("div");
  menu.className = "overflow-menu rd-menu-in hidden";
  menu.style.cssText = "position:absolute;bottom:calc(100% + 6px);left:0;min-width:170px;";

  // The account menu (the account switcher, 2026-11-11): add another account to this device, sign the open one out
  // of it (the others stay one click away on the switcher), or sign every account out of it. Profile shows these
  // same items (workspaceProfile.js). With accounts off there is nothing to sign in or out of.
  const authOff = status && !status.auth_enabled;
  const item = (text, onclick) => {
    const node = document.createElement("button");
    node.type = "button"; node.className = "overflow-menu-item"; node.textContent = text;
    if (authOff) { node.disabled = true; node.title = "Accounts are off (single local user): nothing to sign in or out of."; }
    // A remote account is signed in as a device of that computer: its accounts and signing out are that computer's (hostCheck.js).
    else if (desktopOnlyHere()) { node.disabled = true; node.title = `Change this on ${hostName()}.`; }
    else node.addEventListener("click", onclick);
    return node;
  };
  const addItem = item("Add another account", () => addAccount());
  const logoutItem = item("Log Out", async () => {
    await api("/api/auth/logout", { method: "POST" });
    await leaveAccount({ forget: tabsAccount || null });
  });
  const allItem = item("Sign out of all accounts", () => signOutAll());
  menu.append(addItem, logoutItem, allItem);

  const cardWrap = document.createElement("div");
  cardWrap.style.cssText = "position:relative;flex:1;min-width:0;";
  cardWrap.append(card, menu);
  card.addEventListener("click", (e) => {
    e.stopPropagation();
    import('./workspaceProfile.js').then(module => module.openWorkspaceProfile(card));
  });

  const settingsBtn = document.createElement("button");
  settingsBtn.type = "button";
  settingsBtn.className = "sidebar-settings-btn";
  settingsBtn.title = "Settings";
  settingsBtn.setAttribute("aria-label", "Settings");
  settingsBtn.innerHTML = ICONS.settings || "";
  settingsBtn.addEventListener("click", openSettings);

  row.append(cardWrap, settingsBtn);
  // Layout changes rebuild this asynchronously. Keep Settings and Account
  // available while auth is loading, then replace the footer in one step.
  footer.replaceChildren(row);
  refreshSwitcher();  // the browser's switcher sits above this row
  if (navigator.userAgent.includes('KairosMobile/')) {
    const nativeSettings = document.createElement('a');
    nativeSettings.className = 'nav-item native-mobile-settings';
    nativeSettings.href = 'kairos-mobile://controls';
    nativeSettings.innerHTML = `${ICONS.settings}<span>iPhone & widgets</span>`;
    footer.prepend(nativeSettings);
  }
}

// Shared by the sidebar gear button and the command palette (Ctrl+K).
let settingsModule = null;   // views/settings.js once Settings has opened (Back closes it: router.js)
async function openSettings(options = {}) {
  if (hasLeaveGuard() && !await canLeaveView()) return;
  const settings = settingsModule = await import("./views/settings.js");
  // Mobile gets a real full-screen page, not the floating popup window
  // (David's ask 2026-09-01) — same setup switchTab() does (stop any
  // running view's cleanup, clear nav highlighting, reset the shared
  // view container) since this bypasses switchTab() itself to avoid
  // settings.render()'s hardcoded desktop-modal behavior.
  if (window.matchMedia("(max-width: 768px)").matches) {
    // Back from the Settings list returns to the tab it was opened over
    // (David, 2026-10-05), not Home.
    const returnTo = activeTab || "home";
    ++navigationVersion;
    if (activeUnmount) { activeUnmount(); activeUnmount = null; }
    activeTab = null;
    document.documentElement.dataset.view = 'settings';
    document.querySelectorAll(".nav-item").forEach((item) => { item.classList.remove("active"); item.removeAttribute("aria-current"); });
    const settingsView = document.createElement("div");
    settingsView.id = "view-content";
    settingsView.className = "view active settings-mobile-page";
    settingsView.dataset.view = "settings";
    view.replaceWith(settingsView);
    view = settingsView;
    closeMobileMenu();
    await settings.renderMobilePage(view, options.section, () => switchTab(returnTo));
    return;
  }
  await settings.openSettingsWindow(options.section);
}

async function boot() {
  const overlay = document.getElementById("onboarding-overlay");

  // Must resolve (login/setup, or no-op if AUTH_ENABLED=false) before any
  // authenticated call below — /api/settings is admin-gated and used to
  // 401 silently here with nothing on screen to show for it.
  overlay.classList.remove("hidden");
  await auth.run(overlay);
  const identity = await api('/api/auth/status');
  paintAccountColor(identity.auth_enabled ? identity.color : null);  // whose account is open, from the first frame
  // A business's own install starts in its brand's look (Kairos Business, businessBrand.js).
  await loadBusinessBrand();
  setAppearanceBrandDefaults(brandAppearanceDefaults());
  await initAppearance(identity.username);
  setPaneUser(identity.username);
  initLayout(identity.username);
  initNeedsSnooze(identity.username);
  overlay.classList.add("hidden");

  // An account that cannot read the install's settings still gets its app: an admin's failure is real and surfaces.
  const settings = await api("/api/settings").catch((error) => {
    if (identity.is_admin) throw error;
    return { onboarding_complete: true };
  });
  const app = document.getElementById("app");

  if (!settings.onboarding_complete) {
    // The live feed also carries terminal pairing prompts (cliPair.js), which
    // must reach the person even before setup is finished.
    chatStream.connect().catch(() => {});
    app.style.display = "none";
    overlay.classList.remove("hidden");
    await onboarding.run(overlay, identity, () => {
      overlay.classList.add("hidden");
      overlay.innerHTML = "";
      app.style.display = "";
      startApp(identity);
    });
    return;
  }

  startApp(identity);
}

// --- Page addresses (routes plan, 2026-12-09) ------------------------------------------------------------------
// Whether this window may open a page: its mode (Forge needs machine access, Browse the desktop app) and, for an
// installed tab, that it is installed for this account.
function pageAllowed(tab) {
  if (!modeAllowed(SHARED_TABS.has(tab) ? appMode : modeForTab(tab))) return false;
  return BUILT_IN.has(tab) || !!sidebarData?.customTabs?.some(item => item.id === tab);
}
function pageRefusal(tab) {
  const mode = modeForTab(tab);
  if (mode === 'forge') return 'Forge needs access to this computer. Ask an admin for it.';
  if (mode === 'browse') return 'Browse is only in the Kairos desktop app.';
  return 'That tab is not installed for this account.';
}
const goneNote = 'That chat is gone or is not in this account.';
// The Tool Store opened on a search (/tool-store?q=<text>&category=<name>, or a link inside the app).
function fillToolStore(options = {}) {
  if (!options.query && !options.category) return;
  const search = document.querySelector('.tool-store-search');
  if (search && options.query) { search.value = options.query; search.dispatchEvent(new Event('input')); }
  [...document.querySelectorAll('.tool-store-filters button')].find(b => b.textContent === options.category)?.click();
}
// Opens what an address names (routes.js parseRoute), at start-up (history 'replace') or from a notification or a tab
// ('push'). Old links land on their new address. A chat link is looked up first, since a bot's or Forge's chat opens
// in its own place; one that is gone opens Chats with a note, never a blank screen.
async function openRoute(route, { history = 'push', restored = null, tabChange = false } = {}) {
  const open = (tab, options = {}) => switchTabNow(tab, { ...options, navHistory: history, ...(tabChange ? { tabChange } : {}) });
  if (route.kind === 'legacy' && route.ring) {
    if (await (await import('./ringHost.js')).answerRingFromLink(route.ring, undefined, { exp: route.exp })) return;
  }
  if (route.kind === 'legacy' && route.unknown) toast('That page does not exist.');
  if (route.kind === 'unknown') {
    if (!route.foreign && (location.pathname !== '/' || history === 'push')) toast('That page does not exist.');
    return open('home');
  }
  if (route.kind === 'settings') {
    const under = restored ? parseRoute(restored, location.origin) : null;
    await (under?.kind === 'page' && pageAllowed(under.tab) ? open(under.tab, under.options) : open(homeTabFor(appMode)));
    return openSettings({ section: route.settings || undefined });
  }
  let { tab, options } = route;
  // "/" is Home, and on a cold start the Home of this window's mode (Bots Home in Bots). A restart lands back on the
  // page it left through its address: Electron loads the last one (electron/lastAddress.js), a browser its own.
  if (history === 'replace' && route.kind === 'page' && tab === 'home') tab = homeTabFor(appMode);
  if (tab === 'chat' && options.sessionId && (route.lookup || history === 'replace')) {
    const session = await api(`/api/sessions/${options.sessionId}`).catch(() => null);
    if (!session) { toast(goneNote); return open('chat'); }
    // A chat that belongs to a bot or Forge opens inside it, wherever the link came from.
    const { tab: next, ...rest } = session.bots_target || (session.agent_id || session.forge ? sessionTarget(session, options.sessionId) : { tab: 'chat', sessionId: options.sessionId });
    // A message to land on only means something in a bot's conversation (its messages have ids; a plain chat's do not).
    return open(next, { ...rest, ...(next !== 'chat' && options.messageId && !rest.messageId ? { messageId: options.messageId } : {}) });
  }
  if (tab === 'studio' && !customViewUrls.studio) ({ tab, options } = { tab: 'tool-store', options: { category: 'Tabs', query: 'Studio' } });
  if (!pageAllowed(tab)) { toast(pageRefusal(tab)); return open('home'); }
  await open(tab, options);
  // Studio is an add-on: without it, its links open the Tool Store on it.
  if (tab === 'tool-store') fillToolStore(options);
}
// The tab strip's way to show an address in this window (tabSwitcher.js has already asked the page on screen).
async function openAddress(address) {
  // A window tab change: the page cross-fades even between two pages of one kind (two chats), as any tab change does.
  await openRoute(parseRoute(address, location.origin), { history: 'push', tabChange: true });
  return true;
}

let tabsAccount = '';   // whose window tabs this page keeps (tabSwitcher.js); forgotten when that account logs out
async function startApp(identity = null) {
  const chatWindow = parseChatWindow(location.search, location.pathname);
  if (chatWindow) document.documentElement.classList.add('single-chat-window');
  if (!chatWindow && window.jarvis?.browse) {
    window.jarvis.browse.onShowKairos?.(async ({ id, destination }) => {
      if (destination === "bot" && id) await switchTab("botsShell", { agentId: id });
      else {
        await switchMode("kairos");
        if (id) await switchTab("chat", { sessionId: id });
      }
    });
    window.jarvis.browse.restoreWindows?.().catch(console.error);
  }
  const customTabs = await buildSidebar();
  onCompanion(() => {});  // Kip's row and the phone drawer read Kip's name, face and count from one shared read (kipCompanion.js)
  setupSidebar();
  setupMobileMenu();
  mountAccountSwitcher(await api('/api/auth/status').catch(() => null)).catch(() => {});
  // A bot ringing you: an incoming-call sheet in any window but a single-chat popup (ringHost.js).
  if (!chatWindow) import('./ringHost.js').then(module => module.mountRingHost()).catch(() => {});
  // A bot phoning someone else for you: the live transcript, its questions and Hang up (outboundCallHost.js).
  if (!chatWindow) import('./outboundCallHost.js').then(module => module.mountOutboundCallHost()).catch(() => {});
  import('./callBrowserFloat.js').then(async module => { if (await import('./callFeatures.js').then(m => m.callFeature('call_browser_float')).catch(() => false)) module.startTabTitle(); }).catch(() => {});   // "● Call · 2:14" in the tab title (call_browser_float)
  import('./callKeepAlive.js').then(module => module.mountCallKeepAlive()).catch(() => {});   // closing the page asks first while a call is on (call_keep_alive)
  document.addEventListener("jarvis:navigate", async (event) => {
    const { tab, ...options } = event.detail;
    if (tab === "settings") { openSettings(options); return; }
    await switchTab(tab, options);
    // Review on Home or the sidebar comes from outside Bots mode, where the attention host is not mounted yet when this
    // event fires: mount it and open the named panel (and report), or the drawer would never appear.
    if (options.attention && tab === 'botsShell') {
      await mountAttention();
      const host = await import('./botsAttentionHost.js');
      host.openAttention(options.attention, { agentId: options.agentId, sessionId: options.sessionId, ...(options.sourceId ? { sourceId: options.sourceId } : {}) });
    }
    if (tab === 'tool-store') fillToolStore(options);
  });
  window.jarvis?.usageOverlay?.onNavigate?.((target, detail) => {
    const { tab, options, then } = notchNavigation(target, detail);
    document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab, ...options } }));
    if (then) whenReady(then);
  });
  // The notch's Open chat and its agent chips.
  window.jarvis?.usageOverlay?.onOpen?.(({ tab, id }) => {
    if (tab === 'chat') floatingProgress.openSession(id);
    else document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'botsShell', agentId: id } }));
  });
  // Adding/removing a tab in the Tool Store rebuilds the nav so it
  // appears immediately instead of after a reload.
  document.addEventListener("jarvis:tabs-changed", async () => {
    for (const id of Object.keys(customViewUrls)) delete modules[id];
    const tabs = await buildSidebar({ fresh: true });
    if (activeTab && activeTab !== 'forgeShell' && activeTab !== 'botsShell' && activeTab !== 'botsAutomations' && activeTab !== 'botsMake' && activeTab !== 'botsMakeDefaults' && activeTab !== 'botsArchived' && activeTab !== 'botsTemplates' && activeTab !== 'botsInbox' && activeTab !== 'botsSettings' && activeTab !== 'botsNewRoom' && activeTab !== 'mobileLaunch' && activeTab !== 'kip' && ![...NAV, ...FORGE_NAV, ...BOTS_NAV].some((item) => item.id === activeTab) && !tabs.some((item) => item.id === activeTab)) switchTab("home");
  });
  document.addEventListener("kairos:layout", () => { buildSidebar(); });
  commandPalette.init({ nav: shownNav(), customTabs: customTabs || [], switchTab, openSettings });
  floatingProgress.init({ switchTab });
  initMobileShell();
  import('./redesignShell.js').then(shell => shell.init()).catch(() => {}); // the redesign preview's sidebar row; inert with the switch off
  await chatStream.connect();
  notificationRegistration().catch(() => {});
  // A notification tapped while this window is open (static/sw.js): its old-form link opens like any address.
  const openNotificationChat = async url => {
    const route = parseRoute(url, location.origin);
    if (route.foreign) return false;
    if (hasLeaveGuard() && !await canLeaveView()) return false;
    await openRoute(route, { history: 'push' });
    return true;
  };
  navigator.serviceWorker?.addEventListener('message', event => {
    if (event.data?.type === 'kairos:open-chat') openNotificationChat(event.data.url);
  });
  // Activating an external link in a reply (David's ask 2026-09-15). Those
  // links carry target="_blank"; electron/main.js refuses to open a real
  // second window for them and routes the URL here instead, so a web page
  // always lands in the sandboxed pane with a visible address rather than a
  // chrome-less window. Registered globally because the click can happen
  // before the Chat view is mounted — the pane lives in Chat's layout, so
  // this switches there first.
  // Since Browse (David, 2026-11-03): only a link in a Kairos chat opens in
  // that pane; a link anywhere else in the desktop app opens a Browse tab.
  window.jarvis?.browser?.onOpenRequest(async (url) => {
    if (activeTab !== "chat" && window.jarvis?.browse) {
      const opened = await openInBrowse(url);
      if (opened && !opened.ok) toast(opened.reason || "That address can't be opened here.", "error");
      return;
    }
    if (activeTab !== "chat") await switchTab("chat", { mobileConversation: true });
    openBrowser(url);
  });
  window.jarvis?.screenGrab?.onModelsRequest(async (requestId) => {
    const models = await api("/api/models").catch(() => []);
    window.jarvis.screenGrab.replyModels(requestId, models.map(({ id, name, model, kind, supports_images }) =>
      ({ id, supportsImages: supports_images,
        label: `${name} (${kind === "claude_cli" || kind === "codex_cli" || kind === "antigravity_cli" ? model || "CLI default" : model})` })));
  });
  window.jarvis?.screenGrab?.onQuickDraft(async (draft) => {
    try {
      await switchTab("chat", { mobileConversation: true });
      const chat = await loadModule("chat");
      await chat.acceptQuickEntryDraft(draft);
      window.jarvis.screenGrab.replyQuickDraft(draft.requestId, { ok: true });
    } catch (error) {
      window.jarvis.screenGrab.replyQuickDraft(draft.requestId, { ok: false, error: error.message });
    }
  });
  // An old hash link followed inside the page (#/library/makes/<id>, #/library/designs/<id>, #/design/<id>, #/studio/<id>):
  // it opens like any address, which writes its new address in place of the hash.
  window.addEventListener('hashchange', () => {
    const route = parseRoute(location.href, location.origin);
    if (route.kind === 'legacy' && location.hash) openRoute(route, { history: 'replace' }).catch(error => console.error('Link failed', error));
  });
  // Back, Forward and Settings' address (router.js), then the page this window was opened on.
  initRouter({
    open: (tab, options = {}, { history = 'none' } = {}) => switchTabNow(tab, { ...options, navHistory: history }),
    openSettings: section => openSettings({ section: section || undefined }),
    closeSettings: () => {
      if (document.documentElement.dataset.view === 'settings') return 'rerender';   // the phone's Settings page
      settingsModule?.closeSettings?.();
      return null;
    },
    hasGuard: hasLeaveGuard, canLeave: canLeaveView, note: text => toast(text), allowed: pageAllowed, refusal: pageRefusal,
  }, { singleChatWindow: !!chatWindow });
  // This window's open tabs, per account (tabSwitcher.js). A popped-out chat window has none.
  tabsAccount = identity?.username || 'local';
  const restored = !chatWindow && tabsEnabled() ? initTabs({ account: tabsAccount, open: openAddress }) : null;
  if (!chatWindow && tabsEnabled()) {
    installTabKeys();
    // The tabs drawn (T1 strip or T3 count and shelf, windowTabStrip.js) and Ctrl+L's Go to box (goToBox.js).
    installGoTo({ openSettings: section => openSettings({ section }) });
    installTabStrip({ goTo: openGoTo });
  }
  // The 2.4.0 Bots pages' frame (host feature bots_redesign): the Bots list beside every Bots page.
  import('./botsFrame.js').then(m => m.installBotsFrame()).catch(() => {});
  // A popped-out chat window shows its one chat as before (no lookup, no redirect); its address is the chat's own.
  if (chatWindow) await switchTab('chat', { ...chatWindow, navHistory: 'replace' });
  else {
    // Another account's last page (a restart after that account's session ended) is not reopened for this one.
    setAddressAccount(tabsAccount);
    const start = startRoute();
    await openRoute(openedOnAnotherAccountsPage(start) ? parseRoute('/', location.origin) : start, { history: 'replace', restored });
  }
}

useAppMenusForSelects();
followOtherWindows();
boot();
