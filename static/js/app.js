import { setDraftPerson, readChatDraft } from './chatDrafts.js';
import { shouldSendOnEnter } from './composerKeyboard.js';
import { setPanePerson } from './makesPaneStore.js';
import { ICONS } from "./icons.js";
import { noticeDuringCall } from './callPrivacy.js';
import { WORDMARK } from "./brand.js";
import { api, toast, useAppMenusForSelects, warmReads, warmValue, traceReads } from "./api.js";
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
import { createWatcher as watchBotInbox, noticePose, prefs as botNotifyPrefs } from './botNotifications.js';
import './cliPair.js'; // terminal pairing prompts (Kairos CLI)
import { mascotPng } from './mascot.js';
import { avatarSpec } from './agentAvatar.js';
import { notchNavigation, whenReady } from './notchNavigate.js';
import { mountAccountSwitcher, refreshSwitcher, followOtherWindows, paintAccountColor, addAccount, signOutAll, logOut } from './accountSwitcher.js';
import { BUILT_IN, parseRoute } from './routes.js';
import { initRouter, noteRoute, pageLeaving, startRoute, setAddressAccount, openedOnAnotherAccountsPage } from './router.js';
import { initTabs, installTabKeys, tabsEnabled } from './tabSwitcher.js';
import { installTabStrip, markFadeParts, keepTabs, startStrip, expectWork, stripMoves, tabWaiting } from './windowTabStrip.js';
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
// A page asked for while the app is still starting waits for it: drawn earlier it would show before the person's own layout
// is loaded, and start-up would then open the address over it. The latest one asked for is the one that opens.
let appReady = false, early = null;
function openOnceReady(tabId, options) {
  if (!early) { early = {}; early.opened = new Promise(resolve => { early.done = resolve; }); }
  Object.assign(early, { tabId, options });
  return early.opened;
}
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
  if (!appReady) return openOnceReady(tabId, options);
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
  ahead = null;   // letters caught on the way to a chat are for that way alone
  releasePage(); pageLeaving(false);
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

// A window tab switch (the tab strip, Ctrl+Tab, Go to; 2026-12-24, David: "still super buggy and unsmooth"): the tab itself
// answers in the press's own frame (windowTabStrip.js), and the page follows as one change, never through an empty one:
//   hold  the old page stays as it is while what the next one reads is asked for (warmPage; the press on the tab already
//         asked, aimAtTab). Most often that is over before the button is up. HOLD_MAX at most, then the page opens anyway.
//   out   the old page fades to a part of its strength (TAB_OUT_MS), never to nothing. The browser runs that by itself, so it
//         goes on while the next page is put together, and what is left of it is over when that is done (buildTook);
//   swap  the next page is put in and drawn, from answers it already has, in the frame the tabs set off in (startStrip).
//         Tabs already on their way (a page that was not there in time) come to their place first: nothing is built meanwhile;
//   in    it comes up from that same strength (--rd-dur-tap).
// Between two chats, or a chat and the New chat screen, the page is not built again at all: views/chat.js opens the other
// conversation in the page that is there, so the bar, its buttons, the backdrop and the prompt never leave the screen and
// only the messages change. Under reduced motion there is no fade: the page changes when the next one is ready.
// No view transition: its picture of the page cost a dropped frame (33 to 83 ms) on every switch (2026-12-11).
// The root keeps .tab-fade while it runs, as with fadeSwitch, so what waits for a tab's fade (chatBackdrop.js, the checks)
// waits for this one too.
const TAB_OUT_MS = 60, HOLD_MAX = 1000, FADE_FLOOR = .4;   // FADE_FLOOR is also redesign-shell.css rd-page-out / rd-page-in
const CHAT_PAGES = new Set(["home", "chat"]);
const calmMotion = matchMedia("(prefers-reduced-motion: reduce)");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
const frameSoon = () => Promise.race([nextFrame(), wait(60)]);   // a hidden window draws no frames: what waits here goes on all the same
// A chat's page (and Home's) holds the tabs in its own header and fades everything beside the way down to them
// (redesign-shell.css). Those parts carry .wt-fade-part (windowTabStrip.js markFadeParts), so the rules end in a class:
// ending in :not(), every change of a fade class on the root made the browser work out the whole page again, 10 to 13 ms,
// twice in one frame opening Notes (2026-12-11). While such a fade runs, a page put in is marked before it is drawn.
const fadeParts = new MutationObserver(markFadeParts);
// The page on screen while the next one is awaited: it can be looked at, not used. A click or a key pressed now was meant
// for the page the person chose, so nothing in this one takes it; the tabs, which may stand in its header, still do. Held back here
// and not with `inert`: that is a style every element inherits, and put on and taken off it cost 16 to 20 ms each time.
// Let go when the page is in, when it failed, when any other navigation starts, and after HOLD_LATEST whatever happened.
const HOLD_LATEST = 2500;
let held = [], holdTimer = 0;
function holdPage() {
  releasePage();
  if (!view) return;
  holdTimer = setTimeout(releasePage, HOLD_LATEST);
  const strip = view.querySelector(".wt-tab")?.closest(".rd-bar-lead");
  if (!strip) held = [view];
  else for (let node = strip; node !== view; node = node.parentElement) held.push(...[...node.parentElement.children].filter(other => other !== node));
  if (inPage(document.activeElement)) document.activeElement.blur();
}
function releasePage() { clearTimeout(holdTimer); held = []; }
const inPage = node => held.some(part => part.contains(node));
// A call that is on can be muted and ended at any moment.
const inHeld = node => inPage(node) && !node.closest?.(".chat-call-bar");
// Only what begins something: letting go (pointerup, mouseup, pointercancel, a finger lifted) is always heard, or a tab dragged over
// the page would go on following the pointer. A press begun before still does nothing here: its click is held back.
for (const type of ["pointerdown", "mousedown", "click", "dblclick", "auxclick", "contextmenu", "beforeinput", "paste", "drop", "dragover"])
  addEventListener(type, event => { if (held.length && inHeld(event.target)) { event.preventDefault(); event.stopImmediatePropagation(); } }, true);
// The last press the window took (none that was held back comes this far): a person who pressed into the page that has just come, on its
// words say, is there now and no longer writing. Its words take no focus, so the press alone tells.
let pressedAt = 0;
addEventListener("pointerdown", () => { pressedAt = performance.now(); }, true);
addEventListener("focusin", event => {
  if (held.length && inHeld(event.target)) event.target.blur();
  // The prompt of the chat that came: from here on the keys reach it by themselves, so the letters caught before go in first. Any other prompt: they are dropped.
  else if (event.target.id === "chat-input") { if (ahead?.words) handOver(event.target); }
  else if (!inStrip(event.target)) focusTaken = true;
}, true);
// Into a frame or the side browser's own page, the focus goes without a word in this one: only the window loses it.
addEventListener("blur", event => { if (event.target === window) focusTaken = true; }, true);
// The person went on to something else since the press on the tab: a field, a dialog, a frame. The chat that comes leaves the focus there (AR480).
let focusTaken = false;
const inStrip = node => !!node?.closest?.(".wt-tab, .wt-gone, .wt-add, .wt-more");
const focusIsFree = () => { const on = document.activeElement; return !focusTaken && (!on || on === document.body || inStrip(on)); };
// Letters typed from the press on a tab until its chat is there (and in the first second, AHEAD_MS) were meant for that chat: they are put in its prompt, where
// the person goes on typing. Never sent. They belong to one chat (`to`, its id; "" is a new chat) and to one change of page (`request`), and go
// into that chat's own prompt or nowhere: whatever else happens, a prompt that is not it, another page, too long a wait, they are dropped (AR463).
// `begun`: a letter came, so the person writes: the keys that change a text are for it too and not for the tab, which Backspace and Delete close and the
// arrows leave (AR482). That holds until the chat is there, also when its letters are dropped by then (`over`).
const AHEAD_MS = 1000, AHEAD_LATEST_MS = 5000;
let ahead = null;   // { words, to, request, from, there, begun, over }
const aheadFor = (tabId, options, request) => CHAT_PAGES.has(tabId) ? { words: "", to: tabId === "chat" && options.sessionId || "", request, from: performance.now(), there: false } : null;
const aheadHolds = () => !!ahead && ahead.request === navigationRequests && performance.now() - ahead.from <= (ahead.there ? AHEAD_MS : AHEAD_LATEST_MS);
// A chat's page and Home have their messages beside the prompt, with the chat's id on them, also while it opens; a bot's page has none.
function isPromptOf(input, sessionId) {
  const messages = input?.closest("#chat-main")?.querySelector("#chat-messages");
  return !!messages && (messages.dataset.sessionId || "") === sessionId;
}
const TEXT_KEYS = /^(Enter|Backspace|Delete|Home|End|Arrow\w+)$/;
function typedAhead(event) {
  if (!aheadHolds()) ahead = ahead?.begun && !ahead.there && ahead.request === navigationRequests ? { ...ahead, words: "", over: true } : null;
  if (ahead === null || event.ctrlKey && !event.altKey || event.metaKey || event.isComposing) return false;
  // In the strip: the pressed tab, "+", or the tab that was closed, which keeps the focus while it shrinks away.
  const onTab = event.target.closest?.(".wt-tab, .wt-gone, .wt-add");
  if (event.target !== document.body && !onTab) return false;
  const letter = event.key.length === 1;
  if (ahead.over || focusTaken) return !!ahead.begun && (letter || TEXT_KEYS.test(event.key));
  // On the tab itself Space opens it and Backspace closes it, until the first letter says the person is writing.
  if (letter && (event.key !== " " || ahead.begun)) { ahead.words += event.key; ahead.begun = true; }
  else if (event.key === "Backspace" && ahead.words) ahead.words = ahead.words.slice(0, -1);
  else return !!ahead.begun && TEXT_KEYS.test(event.key);
  if (ahead.there) handOver();
  return true;
}
function handOver(input = document.getElementById("chat-input")) {
  const free = focusIsFree();
  // Who began to write is no longer on the tab, also with no letter left: the next Backspace would close it.
  if (ahead?.begun && free && inStrip(document.activeElement)) document.activeElement.blur();
  if (!aheadHolds() || !isPromptOf(input, ahead.to)) { ahead = null; return; }
  const { words } = ahead;
  ahead.there = true;
  if (!words) return;
  ahead = null;
  // Somebody else has the focus: the letters go to their chat all the same, and nothing else moves. Not with setRangeText, which takes the caret out of the other field.
  if (!free && document.activeElement !== input) input.value += words;
  else {
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
    input.setRangeText(words, input.value.length, input.value.length, "end");
  }
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
// What waited in the chat that comes, a draft or files: an Enter in the first moment, typed before a person can have seen it, does not send it, and
// neither does that same Enter held down (AR481). Everything stays in the prompt. `at`: since when the chat is there.
const SEEN_MS = 1000;
let unseen = null;   // { request, to, draft, at, held }
function sendsUnseen(event) {
  if (!unseen || event.target.id !== "chat-input" || !shouldSendOnEnter(event)) return false;
  if (unseen.request !== navigationRequests) { unseen = null; return false; }
  if (!isPromptOf(event.target, unseen.to)) return false;
  if (!unseen.at && !document.querySelector("#chat-messages > .chat-opening")) unseen.at = performance.now();
  const early = !unseen.at || performance.now() - unseen.at < SEEN_MS;
  if (!early && !(event.repeat && unseen.held)) { unseen = null; return false; }
  return unseen.held = unseen.draft || !!document.getElementById("attach-strip")?.childElementCount;
}
addEventListener("keydown", event => {
  if (typedAhead(event) || sendsUnseen(event)) { event.preventDefault(); event.stopImmediatePropagation(); return; }
  if (!held.length || (event.target !== document.body && !view?.contains(event.target)) || event.target.closest?.(".rd-bar-lead, .chat-call-bar")) return;
  // Keys that write, send, answer or search. The window's own (Ctrl+Tab, Ctrl+L, Ctrl+T, Ctrl+W) go on, and so does Escape:
  // nothing in the page has the focus any more, so it reaches only what listens for the whole window.
  if (event.key === "Escape" && !inHeld(event.target)) return;
  const own = event.ctrlKey || event.metaKey ? /^[favxz]$/i.test(event.key) || event.key === "Enter" : event.key.length === 1 || /^(Enter|Escape|Backspace|Delete|Tab|Arrow\w+)$/.test(event.key);
  if (own) { event.preventDefault(); event.stopImmediatePropagation(); }
}, true);
const TAB_SIGN_MS = 300;   // a page not there by now: its tab says it is on its way
let signTimer = 0;
function tabSign(on) { clearTimeout(signTimer); signTimer = 0; if (on) signTimer = setTimeout(() => tabWaiting(true), TAB_SIGN_MS); else tabWaiting(false); }
function cancelWindowTabFade(root, ...also) {
  fadeParts.disconnect();
  releasePage();
  // One write, of the classes that are there: the root's class changes are watched, and removing an absent class still rewrites the attribute.
  const present = ["wt-fade-in", "wt-fade-out", "wt-fade-wait", ...also].filter(name => root.classList.contains(name));
  if (present.length) root.classList.remove(...present);
}
// What each page read the last time it opened, with the ids of its address left open ("/api/sessions/{sessionId}").
const pageReads = new Map();
// Ids only (sessionId, agentId): a section's name can be a word in a path (/library/makes and /api/makes/gallery).
const idsOf = (options = {}) => Object.entries(options).filter(([key, value]) => /Id$/.test(key) && typeof value === "string" && /^[\w-]{2,}$/.test(value));
function notePageReads(tabId, options, seen) {
  const ids = idsOf(options);
  const reads = [...seen].slice(0, 40).map(path => ids.reduce((text, [key, value]) => text.replace(new RegExp(`(?<=[/=])${value}(?=$|[/?&])`, "g"), `{${key}}`), path));
  if (reads.length) pageReads.set(tabId, reads);
}
function warmPage(tabId, options = {}) {
  const ids = Object.fromEntries(idsOf(options));
  const paths = new Set((pageReads.get(tabId) || []).map(path => path.replace(/\{(\w+)\}/g, (all, key) => ids[key] || all)).filter(path => !path.includes("{")));
  const code = Promise.all([loadModule(tabId).catch(() => {}), CHAT_PAGES.has(tabId) ? loadModule("chat").catch(() => {}) : null]);
  if (!CHAT_PAGES.has(tabId)) return Promise.all([code, warmReads(paths)]);
  // Home's cards have dates in what they read: they say it themselves.
  const cards = tabId === "home" ? import("./homeCards.js").then(m => warmReads(m.homeReads())).catch(() => {}) : null;
  return ownFirst(Promise.all([code, warmChat(options)]), Promise.all([cards, warmReads(paths)]), tabId === "home" ? CARDS_MS : BESIDE_MS);
}
// A page waits for its own answer. What only goes beside it gets this much longer, and then comes when it comes: one shared read that
// hung (the model list) held every chat pressed after it for a whole second, with the right tab marked and the old chat in the page.
const BESIDE_MS = 120, CARDS_MS = 300;   // Home's board keeps its cards' height (homeCards.js), so they can come later
async function ownFirst(own, beside, ms) { await own; await Promise.race([beside, wait(ms)]); }
// A chat: its conversation, and what the Session Rail reads of it, which also says whether it has a workspace. Told before
// the chat shows, so the buttons at the right have their places from its first frame (they came as four, then five or six).
async function warmChat(options) {
  if (!options?.sessionId) return;
  const base = `/api/sessions/${options.sessionId}`, rail = `${base}/${document.querySelector(".chat-family-toggle[aria-expanded=true]") ? "rail" : "family"}`;
  const side = warmReads([rail]).then(() => {
    const said = warmValue(rail);
    if (said && "workspace" in said) document.dispatchEvent(new CustomEvent("kairos:workspace-reason", { detail: { sessionId: options.sessionId, reason: said.workspace || null } }));
  });
  await ownFirst(warmReads([base]), Promise.all([side, warmReads(["/api/models/choices"])]), BESIDE_MS);
}
const sameChatPage = tabId => CHAT_PAGES.has(tabId) && CHAT_PAGES.has(activeTab);
// A press on a tab (before it is let go): its page is asked for already.
function aimAtTab(address) {
  const route = parseRoute(address, location.origin);
  if (route.kind !== "page" || !pageAllowed(route.tab)) return;
  (sameChatPage(route.tab) ? warmChat(route.options) : warmPage(route.tab, route.options)).catch(() => {});
}
// How long each kind of page took to put together the last time: so much earlier than the end of the fade it is begun.
const buildTook = new Map();
const drawnFrame = () => Promise.race([nextFrame().then(() => wait(0)), wait(60)]);
async function fadeOutRuns(kind) {
  const early = Math.min(TAB_OUT_MS, buildTook.get(kind) ?? TAB_OUT_MS / 2);
  await drawnFrame(); await drawnFrame();   // handed over with the first of these frames, on its way with the second
  const left = TAB_OUT_MS - early - 34;
  if (left > 17) { await wait(left); await drawnFrame(); }   // less than a frame would cost a whole one, and the tabs wait for it too
}
function timeBuild(kind) { const from = performance.now(); return () => drawnFrame().then(() => buildTook.set(kind, performance.now() - from)); }
async function tabsRest(ours) { while (ours() && stripMoves()) await wait(stripMoves()); }
let workspacePane = null;   // chatWorkspacePane.js, once a tab change has asked for it
let dimmed = [];   // the parts of a chat page standing at FADE_FLOOR, while its messages change
async function tabFade(tabId, options, request) {
  const run = fadeRun + 1, state = { built: false };
  try { return await runTabFade(tabId, options, request, state); }
  catch (error) {
    // Something in the change itself failed. The page is never left held or half faded: it opens without the movement.
    if (run === fadeRun && !state.built) {
      dimmed.forEach(a => a.cancel()); dimmed = []; pageLeaving(false);
      cancelWindowTabFade(document.documentElement, "tab-fade"); tabSign(false); ahead = null; startStrip();
      document.dispatchEvent(new Event("kairos:tab-fade-end"));
      if (request === navigationRequests) { console.error("Tab change failed", error); return performSwitch(tabId, options); }
    }
    throw error;
  }
}
async function runTabFade(tabId, options, request, state) {
  const root = document.documentElement;
  const run = ++fadeRun, calm = calmMotion.matches;
  const ours = () => request === navigationRequests && run === fadeRun;
  dimmed = dimmed.filter(animation => animation.effect.target.isConnected);
  // A page still being built when another tab is chosen shows what it has; one that was fading out stays as it stands.
  if (root.classList.contains("wt-fade-wait")) root.classList.replace("wt-fade-wait", "wt-fade-in");
  root.classList.remove("tab-fade-go");
  root.classList.add("tab-fade");
  markNavRow(tabId);
  const typing = document.activeElement?.id === "chat-input", began = performance.now();
  // Whether the page that comes shows the Workspace button: the tabs have that much less room there. Told at once for tabs that set off
  // before the page is there; a chat nobody knows it of counts as one that has it.
  // Read at once when the module is there: a second import() let a whole frame go by before the old page began to dim, and the tabs set
  // off that much later (7 to 16 ms at each press on a chat, 2026-12-27).
  const offers = () => tabId === "home" ? false : tabId === "chat" && options.sessionId ? workspacePane?.offersWorkspace(options.sessionId) ?? null : null;
  const known = tabId === "chat" && !workspacePane ? import("./chatWorkspacePane.js").then(m => { workspacePane = m; }, () => {}) : null;
  Promise.resolve(known).then(offers).then(work => { if (ours()) expectWork(work ?? (tabId === "chat" && options.sessionId ? true : null)); });
  holdPage(); pageLeaving(true);
  document.dispatchEvent(new Event("kairos:tab-change"));   // a chat still on its way into the page that is left: it stops (views/chat.js)
  tabSign(false); tabSign(true);
  ahead = aheadFor(tabId, options, request); focusTaken = false;
  unseen = ahead && { request, to: ahead.to, draft: !!readChatDraft(ahead.to || null).trim(), at: 0, held: false };
  // Read now, while the page's styles are worked out: read after the new page is in, it made the browser work them all
  // out again in the middle of the switch (11 ms, round 5).
  const fadeInMs = parseFloat(getComputedStyle(root).getPropertyValue("--rd-dur-tap")) || 120;
  const ease = getComputedStyle(root).getPropertyValue("--rd-ease").trim() || "ease-out";
  const end = () => {
    if (run !== fadeRun) return;
    cancelWindowTabFade(root, "tab-fade");
    if (!ours()) { tabSign(false); ahead = null; }
    document.dispatchEvent(new Event("kairos:tab-fade-end"));
  };
  const chat = sameChatPage(tabId) ? await loadModule("chat") : null;
  const here = !!chat?.canShowHere(options);
  const turning = here && chat.turns(options);
  const ready = await Promise.race([(here && options.sessionId ? warmChat(options) : warmPage(tabId, options)).then(() => true), wait(HOLD_MAX)]);
  // A newer navigation took over while this page was awaited: it is where the person is going.
  await tabsRest(ours);
  if (!ours()) { end(); return; }
  if (tabId === "chat" && options.sessionId) try { (await loadModule("chat")).prepare(options.sessionId); } catch (error) { console.warn("Messages not made ahead", error); }
  if (known) await known;
  const work = offers();
  const kind = `${activeTab} ${tabId}${here ? " here" : ""}`;
  if (here) {
    if (ready && !calm && !dimmed.length) dimmed = chat.pageParts(turning).map(node => node.animate([{ opacity: FADE_FLOOR }], { duration: TAB_OUT_MS, easing: "ease-in", fill: "forwards" }));
    if (dimmed.length) await fadeOutRuns(kind);
    if (!ours() || !chat.canShowHere(options)) { if (ours()) { dimmed.forEach(a => a.cancel()); dimmed = []; pageLeaving(false); end(); return performSwitch(tabId, options); } end(); return; }
    releasePage(); pageLeaving(false);
    state.built = true;
    const built = timeBuild(kind);
    startStrip(work);
    // A page of another kind was chosen in between and had begun to dim this one.
    if (root.classList.contains("wt-fade-out")) root.classList.remove("wt-fade-out");
    showPage(tabId, options);
    let settled = false;
    const readsSeen = tabId === "home" ? traceReads() : null;
    if (readsSeen) setTimeout(() => notePageReads(tabId, options, readsSeen()), 600);
    const done = Promise.resolve(chat.showHere(options, { late: !!options.sessionId && !warmValue(`/api/sessions/${options.sessionId}`) })).finally(() => { settled = true; });
    keepTabs();
    signUntil(() => !ours() || settled || (chat.isShownHere(options) && !chat.isOpening()));
    done.catch(error => console.error("Chat failed to open", error));
    do await frameSoon(); while (!settled && ours() && !chat.isShownHere(options));
    if (typing && ours() && pressedAt < began && !focusTaken && document.activeElement === document.body) document.getElementById("chat-input")?.focus({ preventScroll: true });
    if (run === fadeRun) {
      if (!calm) for (const node of chat.pageParts(turning)) node.animate([{ opacity: FADE_FLOOR }, { opacity: 1 }], { duration: fadeInMs, easing: ease });
      dimmed.forEach(a => a.cancel()); dimmed = [];
      built();
      setTimeout(end, Math.max(fadeInMs + 20, stripMoves()));   // when all of it stands still
    }
    return done;
  }
  // Leaving or entering a page that holds the tabs (windowTabStrip.js leadPage).
  if (root.classList.contains("wt-in-chat") || ["chat", "home", "kip"].includes(tabId)) {
    markFadeParts(); fadeParts.disconnect(); fadeParts.observe(document.getElementById("content") || document.body, { childList: true, subtree: true });
  }
  if (!calm && !root.classList.contains("wt-fade-out")) {
    root.classList.remove("wt-fade-in"); root.classList.add("wt-fade-out");
    await fadeOutRuns(kind);
  } else await drawnFrame();   // changed right after a frame was drawn: the page has all the time until the next one
  if (!ours()) { end(); return; }
  state.built = true; pageLeaving(false);
  dimmed.forEach(a => a.cancel()); dimmed = [];   // known until now: another press may still have kept this page
  const before = view, ctx = {}, built = timeBuild(kind);
  startStrip(work);   // before the page's own classes: it still stands in the old one
  root.classList.remove("wt-fade-out", "wt-fade-in"); root.classList.add("wt-fade-wait");
  let settled = false;
  const drawn = performSwitchNow(tabId, options, ctx).finally(() => { settled = true; });
  // With its answers here the page is drawn in a moment, a chat with its messages; without them it shows how far it is.
  const latest = performance.now() + (ready ? 400 : FIRST_DRAW_WAIT);
  const shows = () => newPageShows(before) && (tabId !== "chat" || !options.sessionId || document.getElementById("chat-messages")?.dataset.sessionId === options.sessionId);
  signUntil(() => !ours() || settled || (shows() && !document.querySelector("#chat-messages > .chat-opening")));
  while (run === fadeRun && !settled && !shows() && performance.now() < latest) await frameSoon();
  if (run === fadeRun) {
    built();
    releasePage();
    if (calm) root.classList.remove("wt-fade-wait"); else root.classList.replace("wt-fade-wait", "wt-fade-in");
    setTimeout(end, Math.max(fadeInMs + 20, stripMoves()));   // when all of it stands still
  }
  await drawn;
  await ctx.rebuild;
}

// The tab's sign goes once its page is there, or once another tab was chosen (that one has its own).
function signUntil(there) {
  const request = navigationRequests;
  const run = fadeRun;
  const look = () => { if (run !== fadeRun) return; if (there()) { tabSign(false); if (request === navigationRequests) { if (unseen) unseen.at ||= performance.now(); handOver(); } else ahead = null; } else setTimeout(look, 60); };
  look();
}

// A switch is done when the page is drawn and any sidebar rebuild it started has finished.
function performSwitch(tabId, options) {
  const ctx = {};
  return performSwitchNow(tabId, options, ctx).then(() => ctx.rebuild);
}

// The sidebar's row of the page: lit when its tab is chosen, not when the page has come.
function markNavRow(tabId) {
  document.querySelectorAll(".nav-item").forEach((item) => {
    // The Bots rail marks its own rows: they all share one tab id (botsRail.js).
    if (item.dataset.agentId !== undefined) return;
    const selected = item.dataset.tab === navTabFor(tabId);
    if (item.classList.contains("active") !== selected) item.classList.toggle("active", selected);
    if (selected) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
}
// Which page this is, for everything that asks: the open tab, the root's own marks and the sidebar's row.
// Home keeps its own view id (`home`) while it shows the New chat start screen; the chat styles list it beside `chat`.
// On a phone Home is the Chats launch page (`mobileLaunch`), so `data-home` says it was reached from the Home row.
function showPage(tabId, options = {}) {
  const root = document.documentElement;
  activeTab = tabId;
  activeAgentId = tabId === 'botsShell' ? (options.agentId || null) : tabId === 'kip' ? (kipBotId() || null) : null;
  if (root.dataset.view !== tabId) root.dataset.view = tabId;
  if (view?.isConnected && CHAT_PAGES.has(tabId) && CHAT_PAGES.has(view.dataset.view)) view.dataset.view = tabId;
  root.toggleAttribute('data-home', !!options.home || tabId === 'home');
  markNavRow(tabId);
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

  showPage(tabId, options);
  const viewId = tabId;
  const nextView = document.createElement("div");
  nextView.id = "view-content";
  nextView.className = "view active";
  // Brought in by a tab's own fade (tabFade): the page's entrance from nothing does not run as well.
  if (document.documentElement.classList.contains("wt-fade-wait")) nextView.classList.add("by-tab");
  nextView.dataset.view = viewId;
  // Installed views share a host-level design contract regardless of their ID.
  if (customViewUrls[tabId]) {
    nextView.dataset.customTab = 'true';
    if (customStyleModes[tabId]) nextView.dataset.tabStyle = customStyleModes[tabId];
  }
  view.replaceWith(nextView);
  view = nextView;
  keepTabs();
  nextView.innerHTML = `<div class="empty-state" role="status">Loading...</div>`;
  const readsSeen = traceReads();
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
      // What it read to open, with what it asked for in its first moments after (warmPage).
      setTimeout(() => notePageReads(tabId, options, readsSeen()), 250);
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
// The icon is the bot's own face in the pose of the notice (Kairos Mascot build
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
    const icon = await mascotPng(avatarSpec(agent || { id: agentId }), noticePose(kind), 64).catch(() => null);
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
  const logoutItem = item("Log Out", () => logOut(tabsAccount || null));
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
  setDraftPerson(identity.username);
  setPanePerson(identity.username);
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
    await onboarding.run(overlay, identity, async (next) => {
      overlay.classList.add("hidden");
      overlay.innerHTML = "";
      app.style.display = "";
      await startApp(identity);
      if (next?.settings) openSettings({ section: next.settings });   // what the person chose to set up next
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
  import('./appReach.js').then(module => module.mountAppReach({ open: route => openRoute(route), single: !!chatWindow })).catch(() => {});   // "show me my calendar" in a chat or a call
  import('./callKeepAlive.js').then(module => module.mountCallKeepAlive()).catch(() => {});   // closing the page asks first while a call is on (call_keep_alive)
  document.addEventListener("jarvis:navigate", async (event) => {
    const { tab, ...options } = event.detail;
    if (tab === "settings") {
      await openSettings(options);
      if (options.channel) (await import("./views/settingsChannels.js")).openChannel(options.channel);
      return;
    }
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
    installTabStrip({ goTo: openGoTo, aim: aimAtTab });
  }
  // The 2.4.0 Bots pages' frame (host feature bots_redesign): the Bots list beside every Bots page.
  import('./botsFrame.js').then(m => m.installBotsFrame()).catch(() => {});
  // A popped-out chat window shows its one chat as before (no lookup, no redirect); its address is the chat's own.
  appReady = true;
  if (chatWindow) await switchTab('chat', { ...chatWindow, navHistory: 'replace' });
  // Someone who chose a page while the app was still starting gets that one.
  else if (early) {
    setAddressAccount(tabsAccount);
    await switchTab(early.tabId, early.options);
  } else {
    // Another account's last page (a restart after that account's session ended) is not reopened for this one.
    setAddressAccount(tabsAccount);
    const start = startRoute();
    await openRoute(openedOnAnotherAccountsPage(start) ? parseRoute('/', location.origin) : start, { history: 'replace', restored });
  }
  early?.done();
}

useAppMenusForSelects();
followOtherWindows();
boot();
