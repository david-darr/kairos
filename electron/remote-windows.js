// Remote accounts' windows (2026-12-10): the main process side of electron/remote-accounts.js.
//
// Each remote account gets its own window, in its own session partition, showing that computer's own Kairos. Switching
// accounts puts the chosen window exactly where the current one is and hides the other, so to the person it is the same
// window; this computer's Kairos (the main window and its backend) keeps running underneath.
//
// A remote window is a plain web page as far as this computer goes: a small bridge (preload-remote.js) with the
// account switcher and nothing else, sandboxed, no webview, no Node. It stays on its host's origin (will-navigate,
// will-redirect), opens other sites in the system browser, grants a short list of permissions to its host only, and
// its token is added by the main process to its own requests only (remote-accounts.js requestIsOwn).
//
// Screens of this computer's own (shell-accounts.html, a local file): the first launch's choice, the sign-in form,
// "Can't reach <host>", "<host> signed this computer out", "the keychain would not open the sign-in", and the accounts
// list a remote window's "+" opens.
//
// An account keeps a list of the addresses that reach its host (remote-accounts.js, unit U8: the Cloudflare address, then
// Tailscale). A window opens on the first address, in list order, that proves the saved identity, and the host's
// announced list is merged in each time it is reached. The header rule covers every saved address, the token goes to the
// one in use only.
//
// A saved account is bound to the identity of the Kairos install it was paired with (remote-accounts.js identify). Before any
// credential goes to its address (the token on a page's requests, a reach check, a sign-out) the host proves that identity;
// if it does not (the address now belongs to something else), nothing is sent and this computer's own "pair again" screen
// replaces the page. Never a native dialog.
//
// The page in a remote window is served by the other computer, so it is trusted with its own account only: it sees
// itself and whether this computer has a Kairos, can switch back to this computer or sign itself out, and opens this
// computer's own accounts screen for anything else. It never sees the other accounts here, and a password for another
// computer is never typed into it.
const path = require("path");
const os = require("os");
const accounts = require("./remote-accounts");

const SHELL_PAGE = path.join(__dirname, "shell-accounts.html");
const ALLOWED_PERMISSIONS = new Set(["notifications", "clipboard-sanitized-write", "fullscreen", "media"]);

function createRemoteWindows(deps) {
  const { app, BrowserWindow, session, ipcMain, shell, fs, safeStorage, windowOptions, textMenu,
    getMainWindow, startLocal, isQuitting, onChange, testCert, letGo = () => {} } = deps;
  const userData = app.getPath("userData");
  const io = { fs, safeStorage, userData };
  let store = accounts.readStore(fs, userData);
  let front = store.localOff ? store.active : "local";
  const windows = new Map();      // account id -> { win, account }
  const ruled = new Map();        // partition -> the saved addresses its rule was installed for
  const shellScreens = new Map(); // webContents id -> what its shell page shows
  const checks = new Map();       // account id -> pending signed-out check timer
  let signingIn = false;
  let firstChoice = null;         // resolves the first launch's question

  // A saved list that could not be read at the start is read again before anything uses it or saves; what was added
  // meanwhile joins it. While it stays refused, nothing is written over it.
  const readAgain = () => {
    if (!store.unread) return;
    const kept = accounts.readStore(fs, userData);
    if (kept.unread) return;
    store = { accounts: [...kept.accounts, ...store.accounts.filter((a) => !kept.accounts.some((k) => k.id === a.id))],
      active: store.active === "local" ? kept.active : store.active, localOff: store.localOff || kept.localOff };
  };
  const save = () => { readAgain(); if (!store.unread) store = accounts.writeStore(fs, userData, store); };
  const account = (id) => store.accounts.find((a) => a.id === id) || null;
  const originOf = (url) => { try { return new URL(url).origin; } catch { return null; } };
  const isShellPage = (url) => { try { const u = new URL(url); return u.protocol === "file:" && path.normalize(decodeURIComponent(u.pathname.replace(/^\/(?=[A-Za-z]:)/, ""))) === path.normalize(SHELL_PAGE); } catch { return false; } };
  // Each account's token, read from the keychain once and kept in memory (the header rule runs on every request).
  const tokens = new Map();
  const tokenOf = (id) => {
    if (tokens.has(id)) return { token: tokens.get(id) };
    const kept = accounts.loadToken(io, id);
    if (kept.token) tokens.set(id, kept.token);
    return kept;
  };

  // A session for this process's own calls to hosts (sign-in, the reach check, revoking): in memory, with no header rule,
  // so the Authorization it sets itself is never touched.
  const signInSession = session.fromPartition("kairos-remote-sign-in");
  if (testCert) testCert(signInSession);
  const signInFetch = (url, options = {}) => signInSession.fetch(url, { ...options, signal: AbortSignal.timeout(20000) });

  // Whether each account's host has proved the saved identity lately: account id -> { state, at, pending }. The proof is
  // asked again after ten minutes (and every time a window opens or the host's page is checked), and a refusal is retried
  // after a few seconds, so a host that was only restarting recovers on its own.
  const VERIFY_FRESH_MS = 10 * 60 * 1000;
  const VERIFY_RETRY_MS = 15 * 1000;
  const verified = new Map();
  function verifyAccount(acct, { force = false } = {}) {
    const kept = verified.get(acct.id);
    if (!force && kept) {
      if (kept.pending) return kept.pending;
      if (Date.now() - kept.at < (kept.state === "ok" ? VERIFY_FRESH_MS : VERIFY_RETRY_MS)) return Promise.resolve(kept.state);
    }
    const entry = { state: "unreachable", at: Date.now(), pending: null };
    entry.pending = accounts.verifyHost(signInFetch, acct.origin, acct.identity)
      .then((result) => result.state, () => "unreachable")
      .then((state) => { entry.state = state; entry.at = Date.now(); entry.pending = null; return state; });
    verified.set(acct.id, entry);
    return entry.pending;
  }
  const identityLost = (state) => state === "changed" || state === "unbound";
  // The host is not the install this account was paired with: its page goes, and this computer's own screen asks to pair again.
  function flagIdentity(acct, state) {
    const entry = windows.get(acct.id);
    if (!entry || entry.win.isDestroyed()) return;
    const shown = shellScreens.get(entry.win.webContents.id);
    if (shown && shown.screen === "identity" && shown.identityState === state) return;
    showShell(entry.win, { screen: "identity", identityState: state, account: publicAccount(acct) });
  }
  // A token a month old is swapped for a new one on the host (it keeps the old one for a week), after the host proved who it
  // is. Any failure leaves the old token in place for the next try.
  async function maybeRotate(acct, token) {
    if (!accounts.needsRotation(acct, Date.now())) return;
    const made = await accounts.rotateToken(signInFetch, acct.origin, token, acct.deviceId);
    if (!made.ok) return;
    try { accounts.saveToken(io, acct.id, made.token); } catch { return; }
    tokens.set(acct.id, made.token);
    store.accounts = store.accounts.map((a) => (a.id === acct.id ? { ...a, tokenAt: Date.now() } : a));
    save();
    const entry = windows.get(acct.id);
    if (entry) entry.account = account(acct.id);
  }

  // The account's address in use and the addresses saved for it, read fresh (they change while a window is open).
  const originNow = (acct) => (account(acct.id) || acct).origin;

  function partitionSession(acct) {
    const partition = accounts.partitionFor(acct.id);
    const ses = session.fromPartition(partition);
    const saved = (account(acct.id) || acct).addresses || [acct.origin];
    const signature = saved.join(" ");
    if (ruled.get(partition) === signature) return ses;
    const first = !ruled.has(partition);
    ruled.set(partition, signature);
    if (first && testCert) testCert(ses);
    // The token, on this account's own requests to its host's address in use only (remote-accounts.js). Every Authorization
    // a page tries to send itself is dropped. The rule is installed again (it replaces the old one) when the saved list changes.
    ses.webRequest.onBeforeSendHeaders(accounts.headerFilter(saved), async (details, callback) => {
      const entry = windows.get(acct.id);
      const ownIds = new Set(entry && !entry.win.isDestroyed() ? [entry.win.webContents.id] : []);
      const own = accounts.requestIsOwn(originNow(acct), ownIds, accounts.describeRequest(details));
      let token = null;
      const current = own ? account(acct.id) : null;
      if (current) {
        // Only an address that proved the saved identity ever gets the token.
        const state = await verifyAccount(current);
        if (state === "ok") token = tokenOf(acct.id).token;
        else if (identityLost(state)) flagIdentity(current, state);
      }
      callback({ requestHeaders: accounts.withToken(originNow(acct), token, details, own) });
    });
    // The host answering 401 to this window's page or API calls: the device may have been removed there. Checked once,
    // calmly, by asking the host directly (reach).
    ses.webRequest.onCompleted(accounts.headerFilter(saved), (details) => {
      if (details.statusCode !== 401) return;
      let pathname = "";
      try { pathname = new URL(details.url).pathname; } catch { return; }
      if (pathname.startsWith("/api/") || details.resourceType === "mainFrame") scheduleCheck(acct.id);
    });
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      callback(ALLOWED_PERMISSIONS.has(permission) && originOf(details.requestingUrl || wc.getURL()) === originNow(acct));
    });
    ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => ALLOWED_PERMISSIONS.has(permission) && requestingOrigin === originNow(acct));
    return ses;
  }

  function frontWindow() {
    if (front !== "local") {
      const entry = windows.get(front);
      if (entry && !entry.win.isDestroyed()) return entry.win;
    }
    const main = getMainWindow();
    return main && !main.isDestroyed() ? main : null;
  }

  function showShell(win, screen) {
    shellScreens.set(win.webContents.id, screen);
    letGo(win.webContents);   // signed out or out of reach: no call or unsaved file keeps that account's page here
    return win.loadFile(SHELL_PAGE).catch(() => {});
  }

  function windowFor(acct) {
    const existing = windows.get(acct.id);
    if (existing && !existing.win.isDestroyed()) return { entry: existing, fresh: false };
    const ses = partitionSession(acct);
    const win = new BrowserWindow({ ...windowOptions(), show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, session: ses,
        preload: path.join(__dirname, "preload-remote.js"), webviewTag: false, spellcheck: true } });
    const entry = { win, account: acct };
    windows.set(acct.id, entry);
    const wcId = win.webContents.id;
    textMenu?.attach(win);
    // Other sites go to the system browser; nothing opens a window of this app.
    win.webContents.setWindowOpenHandler(({ url }) => {
      try {
        const target = new URL(url);
        if ((target.protocol === "https:" || target.protocol === "http:") && !target.username && !target.password) shell.openExternal(target.toString()).catch(() => {});
      } catch { /* not a URL */ }
      return { action: "deny" };
    });
    // The window stays on its host's origin (and this computer's own shell page), redirects included.
    const stays = (url) => originOf(url) === originNow(acct) || isShellPage(url);
    win.webContents.on("will-navigate", (event, url) => { if (!stays(url)) event.preventDefault(); });
    win.webContents.on("will-redirect", (event) => { if (event.isMainFrame && !stays(event.url)) event.preventDefault(); });
    win.webContents.on("did-fail-load", (_e, code, _desc, url, isMainFrame) => {
      if (isMainFrame && code !== -3 && originOf(url) === originNow(acct)) showShell(win, { screen: "unreachable", account: publicAccount(acct) });
    });
    win.on("close", (event) => { if (isQuitting()) return; event.preventDefault(); win.hide(); });
    win.on("closed", () => { windows.delete(acct.id); shellScreens.delete(wcId); });
    return { entry, fresh: true };
  }

  const publicAccount = (acct) => ({ id: acct.id, host: acct.host, username: acct.username, color: acct.color, address: acct.origin });

  // Opens the account's page, or says why not: the keychain would not open its sign-in, the host signed it out, or the
  // host does not answer.
  async function load(entry) {
    const acct = entry.account;
    const kept = tokenOf(acct.id);
    if (kept.locked) return showShell(entry.win, { screen: "keychain", account: publicAccount(acct) });
    if (!kept.token) return showShell(entry.win, { screen: "signed-out", account: publicAccount(acct) });
    // The first saved address, in order, that proves the saved identity (the Cloudflare address before Tailscale).
    const who = await pickAddress(acct);
    if (identityLost(who)) return showShell(entry.win, { screen: "identity", identityState: who, account: publicAccount(acct) });
    if (who !== "ok") return showShell(entry.win, { screen: "unreachable", account: publicAccount(acct) });
    const now = account(acct.id) || acct;
    const info = await accounts.sessionInfo(signInFetch, now.origin, kept.token);
    if (info.state !== "ok") return showShell(entry.win, { screen: info.state, account: publicAccount(now) });
    learnAddresses(now, info.addresses);
    await maybeRotate(account(acct.id) || now, kept.token);
    shellScreens.delete(entry.win.webContents.id);
    letGo(entry.win.webContents);
    return entry.win.loadURL((account(acct.id) || now).origin).catch(() => {});   // did-fail-load shows "Can't reach"
  }

  // Chooses the address in use: the first saved one that proves the identity. Returns "ok" or why none did ("changed",
  // "unbound", "unreachable"). A different address than before becomes the one in use and is remembered.
  async function pickAddress(acct) {
    const result = await accounts.chooseAddress(signInFetch, acct.addresses || [acct.origin], acct.identity);
    if (result.state !== "ok") { verified.set(acct.id, { state: result.state === "unreachable" ? "unreachable" : "changed", at: Date.now(), pending: null }); return result.state; }
    if (result.origin !== acct.origin) {
      store.accounts = store.accounts.map((a) => (a.id === acct.id ? { ...a, origin: result.origin } : a));
      save();
      const entry = windows.get(acct.id);
      if (entry) entry.account = account(acct.id);
      partitionSession(account(acct.id));
    }
    verified.set(acct.id, { state: "ok", at: Date.now(), pending: null });
    return "ok";
  }

  // The host's announced addresses, merged in (remote-accounts.js acceptAddresses): only a Kairos-run name or an address
  // already saved. Called only after the host proved its identity and answered this account's token.
  function learnAddresses(acct, announced) {
    const current = account(acct.id);
    if (!current) return;
    const merged = accounts.mergeAddresses(accounts.acceptAddresses(announced, current.addresses), current.addresses);
    if (merged.join(" ") === current.addresses.join(" ")) return;
    const list = merged.includes(current.origin) ? merged : [...merged.slice(0, accounts.MAX_ADDRESSES - 1), current.origin];
    store.accounts = store.accounts.map((a) => (a.id === current.id ? { ...a, addresses: list } : a));
    save();
    const entry = windows.get(current.id);
    if (entry) entry.account = account(current.id);
    if (entry) partitionSession(account(current.id));
  }

  function scheduleCheck(id) {
    if (checks.has(id)) return;
    checks.set(id, setTimeout(async () => {
      checks.delete(id);
      const acct = account(id);
      const entry = windows.get(id);
      if (!acct || !entry || entry.win.isDestroyed()) return;
      const kept = tokenOf(id);
      if (kept.locked) { showShell(entry.win, { screen: "keychain", account: publicAccount(acct) }); return; }
      if (!kept.token) { showShell(entry.win, { screen: "signed-out", account: publicAccount(acct) }); return; }
      const who = await verifyAccount(acct, { force: true });
      if (identityLost(who)) { flagIdentity(acct, who); return; }
      if (who !== "ok") return;   // the host is not answering: nothing to tell, and nothing to send
      if (await accounts.reach(signInFetch, acct.origin, kept.token) === "signed-out") {
        showShell(entry.win, { screen: "signed-out", account: publicAccount(acct) });
      }
    }, 1500));
  }

  // Puts `target` where `from` is (same bounds, maximised or not), shows it and hides `from`.
  function swap(from, target) {
    if (from && target !== from && !from.isDestroyed()) {
      if (from.isMaximized()) target.maximize();
      else target.setBounds(from.getBounds());
    }
    const visible = !from || from.isDestroyed() || from.isVisible();
    if (visible) { target.show(); target.focus(); }
    if (from && from !== target && !from.isDestroyed()) from.hide();
  }

  async function switchTo(id) {
    const from = frontWindow();
    if (id === "local") {
      if (store.localOff) return { ok: false, reason: "Kairos isn't set up on this computer yet." };
      let main = getMainWindow();
      if (!main || main.isDestroyed()) {
        startLocal();
        for (let i = 0; i < 100 && !(main = getMainWindow()); i += 1) await new Promise((r) => setTimeout(r, 50));
        if (!main) return { ok: false, reason: "This computer's Kairos did not open." };
      }
      front = "local";
      store.active = "local"; save();
      swap(from, main);
      onChange();
      return { ok: true };
    }
    const acct = account(id);
    if (!acct) return { ok: false, reason: "That account is not on this computer any more." };
    const { entry, fresh } = windowFor(acct);
    front = id;
    store.active = id; save();
    swap(from, entry.win);
    if (fresh) await load(entry);
    onChange();
    return { ok: true };
  }

  function deviceName() {
    return String(os.hostname() || "Kairos desktop").replace(/\.local$/i, "").slice(0, 60);
  }

  async function signIn(form) {
    if (signingIn) return { ok: false, code: "busy", reason: "Already signing in." };
    if (!form || typeof form !== "object") return { ok: false, code: "missing", reason: "Fill in the address, username and password.", fields: ["address", "username", "password"] };
    signingIn = true;
    try {
      const candidates = accounts.hostCandidates(form.address);
      const result = await accounts.signIn(signInFetch, candidates, { username: form.username, password: form.password,
        totpCode: form.totpCode, deviceName: deviceName(), appVersion: app.getVersion() },
      { identify: (origin) => accounts.identify(signInFetch, origin) });
      if (!result.ok) return { ok: false, code: result.code, reason: result.reason, fields: accounts.errorFields(result.code) };
      // The same person on the same Kairos: the same address, one of its saved addresses, or the same install key (the Cloudflare
      // address of a Kairos already saved under its Tailscale one is the same account, not a second one).
      const same = store.accounts.find((a) => a.username === result.account.username
        && (a.origin === result.origin || (a.addresses || []).includes(result.origin) || (result.identity && a.identity === result.identity)));
      if (!same && store.accounts.length >= accounts.MAX_REMOTE_ACCOUNTS) {
        await accounts.revokeOnHost(signInFetch, result.origin, result.token, result.deviceId);
        return { ok: false, code: "full", reason: `This computer already has ${accounts.MAX_REMOTE_ACCOUNTS} accounts from other computers. Sign out of one first.` };
      }
      const id = same ? same.id : accounts.newAccountId();
      if (same) {   // signing in again (after being signed out there): the old device goes
        const old = tokenOf(same.id).token;
        // The old device is removed only if this address is still the install that holds it: the old token goes nowhere else.
        if (old && await pickAddress(same) === "ok") await accounts.revokeOnHost(signInFetch, (account(same.id) || same).origin, old, same.deviceId);
      }
      try { accounts.saveToken(io, id, result.token); tokens.set(id, result.token); }
      catch (err) {
        await accounts.revokeOnHost(signInFetch, result.origin, result.token, result.deviceId);
        return { ok: false, code: "keychain", reason: err.message };
      }
      const row = { id, origin: result.origin, addresses: accounts.mergeAddresses([result.origin], same && same.addresses), host: same ? same.host : accounts.hostName(result.origin), username: result.account.username,
        deviceId: result.deviceId, color: result.account.color, addedAt: Date.now(), identity: result.identity, tokenAt: Date.now() };
      store.accounts = [...store.accounts.filter((a) => a.id !== id), row];
      save();
      verified.delete(id);
      try {   // the addresses the host announces now (it just proved its identity and accepted this sign-in)
        const info = await accounts.sessionInfo(signInFetch, result.origin, result.token);
        if (info.state === "ok") learnAddresses(account(id), info.addresses);
      } catch { /* the list is learned on the next open */ }
      const entry = windows.get(id);
      if (entry && !entry.win.isDestroyed()) { entry.account = account(id); await load(entry); }
      onChange();
      return { ok: true, id, host: row.host, username: row.username };
    } finally { signingIn = false; }
  }

  async function signOut(id) {
    const acct = account(id);
    if (!acct) return { ok: false, reason: "That account is not on this computer." };
    const kept = tokenOf(id);
    // The device is removed on the host only if the host is still the install that holds it: the token goes nowhere else.
    const revoked = kept.token && await verifyAccount(acct, { force: true }) === "ok"
      ? await accounts.revokeOnHost(signInFetch, acct.origin, kept.token, acct.deviceId) : false;
    verified.delete(id);
    accounts.forgetToken(io, id);
    tokens.delete(id);
    store.accounts = store.accounts.filter((a) => a.id !== id);
    if (store.active === id) store.active = "local";
    save();
    const ses = session.fromPartition(accounts.partitionFor(id));
    await ses.clearStorageData().catch(() => {});
    await ses.clearCache().catch(() => {});
    const entry = windows.get(id);
    if (entry && !entry.win.isDestroyed()) {
      if (front === id) {
        const next = !store.localOff ? "local" : store.accounts[0]?.id;
        if (next) await switchTo(next);
        else { front = "local"; await startFirstChoiceAgain(entry.win); }
      }
      entry.win.destroy();
    }
    onChange();
    return { ok: true, revoked, host: acct.host };
  }

  // The last account from other computers signed out on a computer with no Kairos of its own: the first question again.
  async function startFirstChoiceAgain(from) {
    store.localOff = false; save();
    startLocal();
    for (let i = 0; i < 100 && !getMainWindow(); i += 1) await new Promise((r) => setTimeout(r, 50));
    const main = getMainWindow();
    if (main) swap(from, main);
  }

  // What a window may see. This computer's own pages (its window, the shell page) see every account; a host's page sees
  // only its own account, without its address.
  function list(who, trusted) {
    readAgain();
    if (trusted) return { localOn: !store.localOff, active: who === "local" ? "local" : who, max: accounts.MAX_REMOTE_ACCOUNTS, full: true,
      accounts: store.accounts.map(publicAccount) };
    const own = account(who);
    return { localOn: !store.localOff, active: who, max: accounts.MAX_REMOTE_ACCOUNTS, full: false,
      accounts: own ? [{ id: own.id, host: own.host, username: own.username, color: own.color }] : [] };
  }

  // Which of this app's windows is asking, from its top frame only: "local" (the main window, on its own backend or the
  // shell page), an account id (a remote window, on its host's origin or the shell page), or null for anything else.
  function caller(event) {
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return null;
    const main = getMainWindow();
    if (main && !main.isDestroyed() && event.sender === main.webContents) return "local";
    for (const [id, entry] of windows) {
      if (!entry.win.isDestroyed() && event.sender === entry.win.webContents) {
        const url = event.senderFrame.url;
        return originOf(url) === entry.account.origin || isShellPage(url) ? id : null;
      }
    }
    return null;
  }

  function install({ localAllowed }) {
    // This computer's own pages: its main window (its own backend's page or the shell page), or the shell page in a
    // remote window. A host's page in a remote window is not.
    const trusted = (event, who) => who === "local" || (who && isShellPage(event.senderFrame.url));
    ipcMain.handle("accounts:list", (event) => { const who = caller(event); return who ? list(who, trusted(event, who)) : null; });
    ipcMain.handle("accounts:switch", (event, id) => {
      const who = caller(event);
      if (!who || typeof id !== "string") return { ok: false };
      if (!trusted(event, who) && id !== "local" && id !== who) return { ok: false, reason: "Switch from This Computer." };
      return switchTo(id);
    });
    ipcMain.handle("accounts:sign-in", (event, form) => {
      const who = caller(event);
      if (!trusted(event, who)) return { ok: false, reason: "denied" };
      return signIn(form);
    });
    ipcMain.handle("accounts:sign-out", (event, id) => {
      const who = caller(event);
      if (!who || typeof id !== "string" || (!trusted(event, who) && id !== who)) return { ok: false };
      return signOut(id);
    });
    ipcMain.handle("accounts:setup-local", async (event) => {
      if (!trusted(event, caller(event)) || !localAllowed()) return { ok: false };
      store.localOff = false; save();
      return switchTo("local");
    });
    // A host's page asks for this computer's own accounts screen (sign in to another Kairos, set Kairos up here, the
    // other accounts): shown in that same window, by this computer, from a local file.
    ipcMain.handle("accounts:manage", (event) => {
      const who = caller(event);
      const entry = who && who !== "local" ? windows.get(who) : null;
      if (!entry) return { ok: false };
      showShell(entry.win, { screen: "accounts", account: publicAccount(entry.account) });
      return { ok: true };
    });
    // The shell page's own channels (only a shell page in one of this app's windows).
    const fromShell = (event) => caller(event) && isShellPage(event.senderFrame.url);
    ipcMain.handle("shell:state", (event) => {
      if (!fromShell(event)) return null;
      const shown = shellScreens.get(event.sender.id) || { screen: "choose" };
      return { ...shown, localOn: !store.localOff, accounts: store.accounts.map(publicAccount), max: accounts.MAX_REMOTE_ACCOUNTS };
    });
    ipcMain.handle("shell:retry", async (event) => {
      const who = fromShell(event) ? caller(event) : null;
      const entry = who && who !== "local" ? windows.get(who) : null;
      if (entry) await load(entry);
      return { ok: !!entry };
    });
    ipcMain.handle("shell:first-choice", (event, choice) => {
      if (!fromShell(event) || caller(event) !== "local" || !firstChoice) return { ok: false };
      if (choice === "local") { firstChoice("local"); firstChoice = null; return { ok: true }; }
      return { ok: false };
    });
    // The first launch's sign-in: kept as "nothing set up here" as soon as it succeeds, so quitting before the next step
    // never starts a backend on the next launch.
    ipcMain.handle("shell:first-sign-in", async (event, form) => {
      if (!fromShell(event) || caller(event) !== "local" || !firstChoice) return { ok: false, reason: "denied" };
      const answer = await signIn(form);
      if (answer.ok) { store.localOff = true; save(); }
      return answer;
    });
    // After a sign-in from the first launch's question: no Kairos is set up here, and the main window goes.
    ipcMain.handle("shell:remote-only", async (event, id) => {
      if (!fromShell(event) || caller(event) !== "local" || !account(id)) return { ok: false };
      store.localOff = true; save();
      await switchTo(id);
      if (firstChoice) { firstChoice("remote"); firstChoice = null; }
      return { ok: true };
    });
    // The remote page's bridge: which account this window is, read once at load (preload-remote.js).
    ipcMain.on("remote:info", (event) => {
      const entry = [...windows.values()].find((e) => !e.win.isDestroyed() && e.win.webContents === event.sender);
      event.returnValue = entry ? { id: entry.account.id, host: entry.account.host, username: entry.account.username,
        shellVersion: app.getVersion() } : null;
    });
  }

  // The first launch's question, in the main window. Resolves "local" (set up Kairos here) or "remote" (signed in to
  // another Kairos, nothing set up here).
  function askFirstChoice(win) {
    return new Promise((resolve) => {
      firstChoice = resolve;
      showShell(win, { screen: "choose" });
    });
  }

  // Shown when there is no Kairos of this computer's own to open: the active account, else the first one.
  async function openFront() {
    const id = account(store.active) ? store.active : store.accounts[0]?.id;
    if (!id) return false;
    await switchTo(id);
    return true;
  }

  const broadcastTargets = () => [getMainWindow(), ...[...windows.values()].map((e) => e.win)].filter((w) => w && !w.isDestroyed());

  return {
    install, switchTo, signIn, signOut, list, openFront, askFirstChoice, frontWindow, broadcastTargets,
    get localOff() { return store.localOff; },
    setLocalOn() { store.localOff = false; save(); },
    get front() { return front; },
    accounts: () => { readAgain(); return store.accounts.map(publicAccount); },
    reload() { store = accounts.readStore(fs, userData); },
    showShell,
    windowOf: (id) => windows.get(id)?.win || null,
  };
}

module.exports = { createRemoteWindows, SHELL_PAGE };
