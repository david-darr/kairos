// electron/browser-browse.js — puts Browse together (vault: "Kairos Browser -
// Phase 1 (Build Spec)", U2): one gate, store, ad blocker, permission
// broker, downloads list and tab manager on the person's profile, plus the
// small surface main.js exposes over IPC.
//
// The person's profile is the side pane's partition, persist:jarvis-browser,
// so sign-ins made in the pane carry over. Browse owns that session's
// handlers (permissions, downloads, the request filter); browser.js stands
// back once shareSession() is called.

const fs = require("fs");
const path = require("path");
const { session, desktopCapturer, systemPreferences, webContents: webContentsModule } = require("electron");
const { createGate, SEARCH } = require("./browser-gate");
const { openStore } = require("./browser-store");
const { createAdblock, createListUpdater } = require("./browser-adblock");
const { createPermissions } = require("./browser-permissions");
const { createDownloads } = require("./browser-downloads");
const { createTabs } = require("./browser-tabs");
const { createFavicons } = require("./browser-favicons");
const { createPasswords } = require("./browser-passwords");
const { createAudio } = require("./browser-audio");
const { createMedia } = require("./browser-media");

const PERMISSION_TIMEOUT_MS = 60000;
const LIST_CHECK_MS = 6 * 60 * 60 * 1000;
// Settings a page's site panel may change. Anything else is refused.
const SITE_KEYS = /^(adblock|popups|permission:(camera|microphone|location|notifications|clipboard|screen))$/;
// Screen sharing is never allowed ahead of time (each share is picked), so it can only be blocked.
const SITE_VALUES = { adblock: ["off"], popups: ["allow"], permission: ["allow", "block"], "permission:screen": ["block"] };

// The home screen's settings (Speed Dial, David 2026-11-03), kept in the
// store's meta table. Anything unknown or malformed falls back to these.
const HOME_DEFAULTS = { background: "kairos", color: "#1b1f24", image: null, dim: 0.35, tileSize: "medium", search: true, suggestions: true };
const IMAGE_MAX = 6 * 1024 * 1024;
function cleanHome(value) {
  const v = value && typeof value === "object" ? value : {};
  const out = { ...HOME_DEFAULTS };
  if (["kairos", "color", "image"].includes(v.background)) out.background = v.background;
  if (typeof v.color === "string" && /^#[0-9a-f]{6}$/i.test(v.color)) out.color = v.color;
  if (typeof v.image === "string" && v.image.length <= IMAGE_MAX && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v.image)) out.image = v.image;
  if (typeof v.dim === "number" && v.dim >= 0 && v.dim <= 0.9) out.dim = Math.round(v.dim * 100) / 100;
  if (["small", "medium", "large"].includes(v.tileSize)) out.tileSize = v.tileSize;
  if (typeof v.search === "boolean") out.search = v.search;
  if (typeof v.suggestions === "boolean") out.suggestions = v.suggestions;
  if (out.background === "image" && !out.image) out.background = "kairos";
  return out;
}

// The user agent sites see: Chrome's, without the "Electron/43.8.3" (and any
// app name) token Electron adds. Some sites refuse or break sign-in for an
// "embedded" Electron browser (David, 2026-11-06: X/Twitter); the engine is
// the same Chromium, so this is what Chrome of that version sends.
function cleanUserAgent(ua) {
  return String(ua || "").replace(/\s(?:Electron|Kairos|jarvis-app|JARVIS)\/\S+/gi, "").replace(/\s{2,}/g, " ").trim();
}

// `passwordBackend(route, body)` reaches the backend's desktop password
// routes for the signed-in account (main.js); without it the password
// keeper is off and pages behave as before.
function createBrowse({ host, partition, folder, downloadsFolder, reservedPorts, backendOrigin, send, shell, log = console, passwordBackend = null, createWindow = null }) {
  const partitionSession = session.fromPartition(partition);
  partitionSession.setUserAgent(cleanUserAgent(partitionSession.getUserAgent()));
  const store = openStore(path.join(folder, "browser.db"));
  const gate = createGate({ backendOrigin, reservedPorts, searchEngine: store.getMeta("searchEngine") || undefined });
  const adblock = createAdblock();
  // Lists are fetched on a session of their own, so the person's cookies
  // never go to the list hosts.
  const listSession = session.fromPartition("kairos-filter-lists");
  const lists = createListUpdater({
    adblock, dir: path.join(folder, "..", "filters"), log,
    fetchText: async (url) => { const r = await listSession.fetch(url); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); },
  });
  try { lists.loadSaved(); } catch (err) { log.error(`[browser] saved filter lists unreadable: ${err.message}`); }
  const listTimer = setInterval(() => lists.refresh().catch(() => {}), LIST_CHECK_MS);
  const firstRefresh = setTimeout(() => lists.refresh().catch(() => {}), 30000);
  listTimer.unref?.(); firstRefresh.unref?.();

  let primary;
  let restored = false;
  let windowsRestored = false;
  let closed = false;
  let saveTimer;
  let nextTabId = 1;
  const windows = new Map();
  const savedSession = readMeta("browse-session-v2");
  const contexts = () => [primary, ...windows.values()];
  const ownerOf = (id) => contexts().find((context) => context.tabs.has(id));
  function broadcast(channel, payload) {
    for (const context of contexts()) context.send(channel, payload);
  }
  function sendToTab(channel, payload) {
    ownerOf(payload.tabId)?.send(channel, payload);
  }
  const pending = new Map();
  let nextRequest = 1;

  // The Browse tab showing these contents, or null (the side pane, a sign-in pop-up).
  function tabFor(webContents) {
    if (!webContents) return null;
    for (const context of contexts()) {
      const id = context.tabs.idForContents(webContents.id);
      if (id) return { id };
    }
    return null;
  }

  // The permission prompt is drawn by the app (U3). Only a Browse tab may
  // ask; the side pane and anything else is refused without a prompt. A
  // prompt left unanswered is withdrawn after a minute and counts as Block
  // for that one request (nothing is remembered).
  function ask({ webContents, origin, setting, embedded = null, canRemember = true }) {
    const tab = tabFor(webContents);
    if (closed || !tab) return { answer: "block", remember: false };
    const requestId = nextRequest++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (!pending.has(requestId)) return;
        pending.delete(requestId);
        sendToTab("browse:event", { event: "permission-closed", requestId, tabId: tab.id });
        resolve({ answer: "block", remember: false });
      }, PERMISSION_TIMEOUT_MS);
      pending.set(requestId, { tabId: tab.id, resolve: (reply) => {
        clearTimeout(timer); pending.delete(requestId);
        resolve(canRemember ? reply : { answer: reply.answer, remember: false });
      } });
      sendToTab("browse:permission", { requestId, tabId: tab.id, origin, setting, embedded, canRemember });
    });
  }

  // The audio output chosen in Browse settings (browser-audio.js).
  const audio = createAudio({ store });
  // Cameras, microphones and screen sharing (browser-media.js).
  const media = createMedia({
    store, tabFor, send: sendToTab, log, desktopCapturer, systemPreferences,
    fromFrame: (frame) => webContentsModule.fromFrame(frame),
    touch: () => { if (!closed) for (const context of contexts()) context.tabs.touch(); },
    reloadTab: (tabId) => { const wc = ownerOf(tabId)?.tabs.webContentsOf(tabId); if (!wc) return false; wc.reload(); return true; },
  });
  media.attach(partitionSession);
  const permissions = createPermissions({ store, ask, isTab: (wc) => !!tabFor(wc), beforeGrant: media.beforeGrant, pickScreen: media.pickScreen,
    speakerSelection: () => audio.allowSpeakerSelection() });
  permissions.attach(partitionSession);
  // A page's answers, open prompts, picker and in-use mark end when a new
  // page commits in the tab (did-navigate: a navigation that never commits,
  // such as a 204, leaves the page and what it holds in place) or the tab
  // closes. Prompts still open for the old page are withdrawn, so an answer
  // can never reach the page that replaced it.
  function withdrawPrompts(tabId) {
    for (const [id, p] of [...pending]) if (p.tabId === tabId) { sendToTab("browse:event", { event: "permission-closed", requestId: id, tabId }); p.resolve({ answer: "block", remember: false }); }
  }
  function watchMedia(tab, wc) {
    const id = wc.id;
    const ended = () => { media.forgetPick(id); media.reset(tab.id); withdrawPrompts(tab.id); };
    wc.on("did-navigate", () => { permissions.navigated(id); ended(); });
    wc.once("destroyed", () => { permissions.forget(id); ended(); });
  }
  const downloads = createDownloads({ store, folder: downloadsFolder, shell, notify: (d) => broadcast("browse:download", d) });
  downloads.attach(partitionSession);
  adblock.attach(partitionSession, {
    enabledFor: (url) => !closed && store.getSite(url, "adblock") !== "off",
    onBlocked: (id) => { if (!closed) contexts().some((context) => context.tabs.countBlocked(id)); },
  });
  const passwords = createPasswords({
    backend: passwordBackend || (async () => { throw new Error("unavailable"); }),
    send: sendToTab, log,
  });

  const favicons = createFavicons({ store, session: partitionSession, gate, changed: (origin) => {
    for (const context of contexts()) context.tabs.touch();
    if (store.pinnedFor(origin)) broadcast("browse:event", { event: "pins-changed" });
  } });
  function pinnedSites() {
    return store.pinned().map((pin) => {
      const favicon = favicons.cached(pin.url);
      if (!favicon) favicons.enqueue(pin.url);
      return { ...pin, favicon };
    });
  }

  function makeContext(windowHost, sendToWindow) {
    const context = { send: sendToWindow };
    context.tabs = createTabs({
      host: windowHost, session: partitionSession, gate, store, adblock, favicons,
      allocateId: () => nextTabId++, onChange: scheduleSave,
      notify: (payload) => {
        if (payload.event === "pins-changed" || payload.event === "home-changed") broadcast("browse:event", payload);
        else sendToWindow(payload.event ? "browse:event" : "browse:state", payload);
      },
      onShortcut: (name, tabId) => sendToWindow("browse:shortcut", { name, tabId }),
      onTabContents: (tab, wc) => { audio.attach(wc); watchMedia(tab, wc); if (passwordBackend) passwords.attach(tab, wc); },
      capturing: (tabId) => media.capturing(tabId),
    });
    return context;
  }
  primary = makeContext(host, send);

  function saveWindows() {
    if (closed || (!restored && !windowsRestored)) return;
    try {
      const main = restored ? primary.tabs.snapshot() : savedSession?.main || null;
      const detached = windowsRestored
        ? [...windows.values()].filter(({ win, persist }) => persist && !win.isDestroyed())
          .map(({ tabs, win }) => ({ ...tabs.snapshot(), bounds: win.getNormalBounds(), maximized: win.isMaximized() }))
        : savedSession?.detached || [];
      // A tab move updates both windows in the same SQLite write.
      store.setMeta("browse-session-v2", JSON.stringify({ main, detached }));
      if (restored) store.saveSession(main.tabs.filter((tab) => tab.url));
    } catch (err) { log.error(`[browser] could not save the session: ${err.message}`); }
  }

  function scheduleSave() {
    if (closed || saveTimer) return;   // at most 500 ms after a change, however many follow it
    saveTimer = setTimeout(() => { saveTimer = null; saveWindows(); }, 500);
    saveTimer.unref?.();
  }

  function readMeta(key) {
    try { return JSON.parse(store.getMeta(key) || "null"); } catch { return null; }
  }

  function createContext(saved = null) {
    if (!createWindow || closed || windows.size >= 16) return null;
    const { win, ready, url } = createWindow(saved);
    // The renderer subscribes before requesting its initial list. Until
    // then, queue prompts that may arrive from a restored or moved page.
    let listening = false;
    const queued = [];
    const context = makeContext(() => win, (channel, payload) => {
      if (win.isDestroyed() || win.webContents.isDestroyed()) return;
      if (listening) win.webContents.send(channel, payload);
      else if (channel !== "browse:state" && queued.length < 100) queued.push([channel, payload]);
    });
    context.win = win;
    context.persist = !!saved;
    context.url = url;
    context.start = () => {
      if (listening) return;
      listening = true;
      for (const [channel, payload] of queued) context.send(channel, payload);
      queued.length = 0;
    };
    const senderId = win.webContents.id;
    windows.set(senderId, context);
    for (const event of ["move", "resize", "maximize", "unmaximize"]) win.on(event, scheduleSave);
    win.on("close", () => { context.persist = false; });
    win.on("closed", () => {
      context.tabs.closeAll();
      windows.delete(senderId);
      scheduleSave();
    });
    context.ready = ready.then(() => !closed && !win.isDestroyed(), (err) => {
      if (!win.isDestroyed()) {
        log.error(`[browser] could not open a window: ${err.message}`);
        win.destroy();
      }
      return false;
    });
    if (saved) {
      context.tabs.restore(saved);
      context.ready.then((ok) => { if (ok) win.showInactive(); });
    }
    return context;
  }

  function restoreWindows() {
    if (windowsRestored || closed || !createWindow) return;
    windowsRestored = true;
    const saved = savedSession?.detached;
    if (Array.isArray(saved)) for (const state of saved.slice(0, 16)) if (state && Array.isArray(state.tabs)) createContext(state);
  }

  function ensureRestored() {
    if (restored || closed) return;
    restored = true;
    try {
      primary.tabs.restore(savedSession?.main || undefined);
      restoreWindows();
    } catch (err) { log.error(`[browser] could not restore tabs: ${err.message}`); }
  }

  async function newWindow(source, id) {
    if (id !== undefined && !source.tabs.has(id)) return { ok: false, reason: "That tab is closed." };
    const target = createContext();
    if (!target) return { ok: false, reason: "Close a Browse window before opening another." };
    if (!(await target.ready)) return { ok: false, reason: "The Browse window could not open." };
    if (id === undefined) target.tabs.open(null);
    else {
      const awaitingPermission = [...pending.values()].some((request) => request.tabId === id);
      const tab = !awaitingPermission && !media.hasPicker(id) && source.tabs.take(id);
      if (!tab) {
        target.win.destroy();
        return { ok: false, reason: "Finish any site prompt, sign-in or full-screen view before moving this tab." };
      }
      source.send("browse:event", { event: "tab-moved", tabId: id });
      target.tabs.receive(tab);
      passwords.resend(id);
    }
    target.persist = true;
    target.win.showInactive();
    target.win.focus();
    scheduleSave();
    return { ok: true };
  }

  function setSite(url, key, value) {
    if (typeof key !== "string" || !SITE_KEYS.test(key)) return { ok: false };
    const kind = SITE_VALUES[key] ? key : key.startsWith("permission:") ? "permission" : key;
    if (value !== null && !SITE_VALUES[kind].includes(value)) return { ok: false };
    const ok = store.setSite(url, key, value);
    const ended = ok && key.startsWith("permission:") && value !== "allow" ? endGrants(url, key.slice("permission:".length)) : 0;
    return ended ? { ok, reloaded: ended } : { ok };
  }

  // A site's answer was removed or turned to Block: whatever its open pages
  // were given ends now. Allow once answers for it are dropped, and a page
  // that holds it (a call's microphone, a shared screen, a location watch)
  // is reloaded, the one way to be sure it lets go. Returns how many reloaded.
  function endGrants(url, setting) {
    let origin = null;
    try { origin = new URL(url).origin; } catch { return 0; }
    let reloaded = 0;
    for (const { tabs } of contexts()) for (const t of tabs.list().tabs) {
      const wc = tabs.webContentsOf(t.id);
      if (!wc) continue;
      let here = null;
      try { here = new URL(wc.getURL()).origin; } catch { here = null; }
      if (here !== origin) continue;
      const held = permissions.wasGranted(wc.id, setting) || media.capturing(t.id).includes(setting);
      permissions.revoke(wc.id, setting);
      if (held) { wc.reload(); reloaded += 1; }
    }
    return reloaded;
  }

  // Every site's remembered permission answers, for Browser settings.
  function permissionList() {
    return store.allSiteSettings().filter((r) => SITE_KEYS.test(r.key) && r.key.startsWith("permission:"))
      .map((r) => ({ origin: r.origin, setting: r.key.slice("permission:".length), value: r.value }));
  }

  const shared = {
    store, gate, restoreWindows, pinnedSites,
    setSite, permissionList, media,
    home() {
      const saved = readMeta("home");
      return { settings: cleanHome(saved), pinned: pinnedSites(), suggestions: store.topSites(12) };
    },
    setHome(value) { const clean = cleanHome(value); store.setMeta("home", JSON.stringify(clean)); broadcast("browse:event", { event: "home-changed" }); return clean; },
    pinnedChanged() { broadcast("browse:event", { event: "pins-changed" }); },
    setSearchEngine(id) { if (!SEARCH[id]) return { ok: false }; gate.setSearchEngine(id); store.setMeta("searchEngine", id); return { ok: true }; },
    searchEngines: () => ({ current: gate.searchEngine(), options: Object.keys(SEARCH) }),
    adblockStats: () => adblock.stats(),
    refreshLists: () => lists.refresh({ force: true }),
    downloads, audio,
  };

  function scope(context) {
    const { tabs } = context;
    return {
      ...shared,
      tabs,
      window: () => context.win || host(),
      isOpen: () => !closed && (!context.win || !context.win.isDestroyed()),
      ensureRestored: () => { if (context === primary) ensureRestored(); },
      list() { if (context === primary) ensureRestored(); context.start?.(); return tabs.list(); },
      newWindow: (id) => newWindow(context, id),
      answerPermission(requestId, answer, remember) {
        const p = pending.get(requestId);
        if (!p || !tabs.has(p.tabId)) return { ok: false };
        p.resolve({ answer: answer === "allow" ? "allow" : "block", remember: !!remember });
        return { ok: true };
      },
      answerScreen: (requestId, sourceId, audioOn) => tabs.has(media.tabOfRequest(requestId))
        ? media.answerScreen(requestId, sourceId, audioOn) : { ok: false },
      stopCapture: (tabId) => tabs.has(tabId) ? media.stop(tabId) : { ok: false },
      site: (url) => ({ settings: store.siteSettings(url), blocked: (tabs.list().tabs.find((t) => t.url === url) || {}).blocked || 0 }),
      passwords: {
        ...passwords,
        answer: (id, action) => tabs.has(passwords.tabOfOffer(id)) ? passwords.answer(id, action) : { ok: false },
        fill: (id, login) => tabs.has(id) ? passwords.fill(id, login) : { ok: false },
        useGenerated: (id) => tabs.has(id) ? passwords.useGenerated(id) : { ok: false },
      },
    };
  }

  return {
    ...scope(primary),
    forSender(event) {
      const context = windows.get(event.sender.id);
      if (!context || context.win.isDestroyed() || !event.senderFrame || event.senderFrame !== event.sender.mainFrame
        || event.senderFrame.url !== context.url) return null;
      return scope(context);
    },
    setReservedPorts: (ports) => gate.setReservedPorts(ports),
    close() {
      if (closed) return;
      saveWindows();
      closed = true;
      clearTimeout(saveTimer);
      clearInterval(listTimer); clearTimeout(firstRefresh);
      favicons.close();
      passwords.close();
      media.close();
      for (const p of [...pending.values()]) p.resolve({ answer: "block", remember: false });
      primary.tabs.closeAll();
      for (const context of windows.values()) {
        context.tabs.closeAll();   // before the store closes, whenever its window's own "closed" arrives
        if (!context.win.isDestroyed()) context.win.destroy();
      }
      downloads.close();
      try { store.close(); } catch { /* already closed */ }
    },
  };
}

// The ports Browse never opens on localhost: every Kairos instance's backend
// (the ordinary app, named instances and their neighbours), remote access,
// and the sandbox egress proxy and its control port. The same list
// core/computer.py keeps for bots' computers.
function kairosPorts({ instancePort, remotePort }) {
  return [...new Set([8420, 8421, 8422, 8430, 8431, 8888, 8889, instancePort, instancePort + 1, remotePort || 8422].filter(Boolean))];
}

// Multi-account: one Browse profile per Kairos account. The backend names
// it (GET /api/browse/profile): "default" for the first admin, who keeps the
// profile Browse had before accounts (persist:jarvis-browser and
// browser/default), else the account's folder id. Each profile has its own
// partition (cookies, site storage, cache) and its own browser.db (history,
// pinned sites, site settings, downloads, session), so one account's
// browsing never shows in another's. Cookie values are encrypted by
// Chromium's own key (the cookie fuse), shared by the install; saved
// passwords are the backend's, under the account's own key.
const PROFILE = /^(default|[a-z0-9]{1,32})$/;
function validProfile(profile) { return typeof profile === "string" && PROFILE.test(profile) ? profile : null; }
function partitionFor(profile) {
  const p = validProfile(profile);
  if (!p) throw new Error("not a Browse profile");
  return p === "default" ? "persist:jarvis-browser" : `persist:jarvis-browser-${p}`;
}
function browseFolder(userData, profile = "default") {
  const p = validProfile(profile);
  if (!p) throw new Error("not a Browse profile");
  const dir = path.join(userData, "browser", p === "default" ? "default" : `account-${p}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

module.exports = { createBrowse, kairosPorts, browseFolder, partitionFor, validProfile, cleanUserAgent, _SITE_KEYS: SITE_KEYS, _cleanHome: cleanHome };
