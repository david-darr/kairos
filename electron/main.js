// electron/main.js — the actual downloadable desktop app shell.
//
// Wraps the local FastAPI backend (app.py) in a real window with no visible
// browser chrome. This is the "front door #1" from JARVIS Plan's UI-direction
// decision (2026-08-31): the same backend is also reachable directly over
// plain HTTP as "front door #2" (the web-access path, no Electron involved)
// — this file only owns the desktop-shell half.
//
// Phase 8 (Packaging & distribution, 2026-09-01): the backend is spawned
// automatically as a child process instead of requiring a separately-run dev
// server — the "download it, double-click it, it works" requirement.
//
// Completed 2026-09-03 (David: "download the app just like any other
// mainstream app and have it work out of the box"): a full Python runtime
// with every dependency preinstalled now ships inside the installer, built
// by scripts/build_runtime.py and bundled as an extraResource. The packaged
// app no longer depends on anything being installed on the user's machine.
// See resolveBackendPython() below for the lookup order, and that script's
// docstring for why an embedded interpreter rather than a PyInstaller
// freeze (custom tabs are imported at runtime, so a frozen module graph
// would break them).

const { app, BrowserWindow, ipcMain, dialog, Tray, Menu, shell, nativeImage, nativeTheme, screen, session, powerMonitor, safeStorage, webContents } = require("electron");
const { isAddressCheckUrl } = require("./addressCheck");
const { spawn, execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const { autoUpdater } = require("electron-updater");
const sideBrowser = require("./browser");
const browserEngine = require("./browser-engine");
const { createBrowse, kairosPorts, browseFolder, partitionFor } = require("./browser-browse");
const { installBrowseIpc } = require("./browser-ipc");
const { createBrowseProfiles } = require("./browser-profiles");
const { openBrowseWindow } = require("./browser-window");
const { importCsv: importBrowsePasswords } = require("./browser-passwords");
// The password keeper's desktop routes (routes/browse_routes.py): the window's
// sign-in cookie says whose passwords, and the secret this process gave the
// backend says it is the desktop app asking, not a page. Bodies hold
// passwords, so neither they nor the answers are ever logged.
async function browsePasswordBackend(route, body) {
  const response = await session.defaultSession.fetch(`${BACKEND_URL}/api/browse/passwords/desktop/${route}`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Kairos-Desktop": DESKTOP_SECRET },
    body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}
// Content Studio's Prepare post (studio-prepare.js): the person pressed Open upload page for an approved post.
// The fill plan (with the video's local path) comes from a desktop-only route; the page opens in a Browse tab on
// the person's own sign-in, and the fill runs there, stopping before the platform's final button.
const studioPrepare = require("./studio-prepare");
const studioPages = require("./studio-pages");
async function studioDesktop(path, body) {
  const response = await session.defaultSession.fetch(`${BACKEND_URL}/api/content-studio/desktop/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Kairos-Desktop": DESKTOP_SECRET },
    body: JSON.stringify(body || {}), redirect: "error", signal: AbortSignal.timeout(15000),
  });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof answer.detail === "string" ? answer.detail : `HTTP ${response.status}`);
  return answer;
}
async function preparePost(browse, prepId) {
  if (!DESKTOP_SECRET) return { ok: false, reason: "Open upload page needs the Kairos desktop app." };
  let plan;
  try { plan = await studioDesktop(`prepared/${prepId}`); } catch (err) { return { ok: false, reason: err.message }; }
  if (!studioPrepare.hostAllowed(plan.platform, plan.upload_url)) return { ok: false, reason: "That upload page is not on the platform's own site." };
  if (!browse.isOpen()) return { ok: false, reason: "The Kairos account changed." };
  browse.ensureRestored();
  const opened = browse.tabs.open(plan.upload_url);
  if (!opened || !opened.ok) return { ok: false, reason: (opened && opened.reason) || "Browse could not open the upload page." };
  const wc = browse.tabs.webContentsOf(opened.id);
  if (!wc) return { ok: false, reason: "Browse could not open the upload page." };
  studioPrepare.run({ wc, plan,
    report: (body) => studioDesktop(`prepared/${prepId}/report`, body),
    notify: (payload) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("browse:prepare-progress", payload); },
  }).catch((err) => console.error(`[prepare] ${err.message}`));
  return { ok: true, tabId: opened.id, platform: plan.platform };
}
let browseReservedPorts = null;
const browseProfiles = createBrowseProfiles({
  // The window's own sign-in cookie names the account; the page can't choose.
  fetchProfile: async () => {
    if (!backendReady) return null;
    const response = await session.defaultSession.fetch(`${BACKEND_URL}/api/browse/profile`, { redirect: "error", signal: AbortSignal.timeout(5000) });
    return response.ok ? (await response.json()).profile : null;
  },
  open: (profile) => {
    // Browse takes over that partition's handlers, so shareSession() comes
    // first; the side pane follows the same account's partition.
    const partition = partitionFor(profile);
    sideBrowser.shareSession(partition);
    sideBrowser.setPartition(partition);
    return createBrowse({
      host: () => mainWindow, partition, folder: browseFolder(app.getPath("userData"), profile),
      downloadsFolder: () => app.getPath("downloads"), backendOrigin: new URL(BACKEND_URL).origin,
      reservedPorts: browseReservedPorts || kairosPorts({ instancePort: INSTANCE.port }), shell,
      send: (channel, payload) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload); },
      passwordBackend: DESKTOP_SECRET ? browsePasswordBackend : null,
      createWindow: (saved) => openBrowseWindow(BACKEND_URL, saved, windowIcon()),
    });
  },
  // Another account's pane must not stay open on the old profile.
  onSwitch: () => sideBrowser.close(),
});
const forgePreview = require('./forgePreview');
const textMenu = require('./contextMenu');
const { installScreenGrab } = require("./screen-grab");
const { createDesktopLog } = require("./desktop-log");
const { createUiSecret, uiCookie, browserHandoffUrl } = require("./ui-access");
const { resolveInstance } = require("./instance");
const { wantsBackground, wantsQuit } = require("./launch-flags");
const backendWait = require("./backend-wait");
const { installChatWindows } = require('./chat-windows');
// macOS: the backend's PATH and bytecode folder, the menu bar, and the question before Quit (mac-host.js, H1).
const macHost = require("./mac-host");
// Linux: the same, the window's buttons, closing without a tray, the sandbox and the keyring (linux-host.js).
const linuxHost = require("./linux-host");
// Accounts on other computers' Kairos, beside this computer's own in the account switcher (remote-accounts.js, the
// store and rules; remote-windows.js, their windows). Made once the app is ready.
const remoteAccounts = require("./remote-accounts");
const { createRemoteWindows } = require("./remote-windows");
const { isCutOffLoad } = require("./load-errors");
let remote = null;

// Which copy this is (electron/instance.js): the real app, or a named
// development instance with its own data folder, lock and port. Decided
// before anything below reads the user-data folder.
let INSTANCE;
try {
  INSTANCE = resolveInstance({ argv: process.argv, env: process.env, appData: app.getPath("appData") });
} catch (err) {
  dialog.showErrorBox("Kairos couldn't start", err.message);
  app.exit(1);
}
if (INSTANCE && INSTANCE.userData) app.setPath("userData", INSTANCE.userData);
// --background: start to the tray with the window hidden (launch-flags.js).
const START_IN_BACKGROUND = wantsBackground(process.argv);

// desktop.log, beside the backend's logs in the per-user data folder, so the
// shell's own messages are no longer lost with its console (see
// desktop-log.js). The same folder the spawned backend is given below.
const desktopLog = createDesktopLog(path.join(app.getPath("userData"), "data", "logs"));
desktopLog.attachConsole();

// In a packaged build, main.js runs from inside the app's asar archive, and
// the backend source is bundled separately as an extraResource (see
// electron/package.json's "build.extraResources") rather than living at
// "..\" the way it does in this dev checkout.
const REPO_ROOT = app.isPackaged ? path.join(process.resourcesPath, "backend") : path.join(__dirname, "..");
const BACKEND_URL = process.env.JARVIS_BACKEND_URL || `http://127.0.0.1:${INSTANCE.port}`;
// If JARVIS_BACKEND_URL is set, a backend is already running elsewhere (e.g.
// scripts/run_remote.py, or a manually-started dev server) — every dev/test
// workflow used throughout this project's build relies on that, so spawning
// a second backend in that case would be wrong, not just redundant.
const SHOULD_SPAWN_BACKEND = !process.env.JARVIS_BACKEND_URL;
// Only for a backend this process starts: an already-running one (a dev
// server) was not given it and stays open to local requests. See ui-access.js.
const UI_SECRET = SHOULD_SPAWN_BACKEND ? createUiSecret() : null;
// The Design canvas's render worker (designRender.js): the backend this
// process starts gets the token, and only this process can take its jobs.
const designRender = require('./designRender');
const RENDER_TOKEN = SHOULD_SPAWN_BACKEND ? createUiSecret() : null;
// Raising a bot's approval level is confirmed here, never by the page (bot-approvals.js). Only a backend this
// process starts is given the secret.
const DESKTOP_SECRET = SHOULD_SPAWN_BACKEND ? createUiSecret() : null;

let backendProcess = null;

// Close-to-tray (David's ask 2026-09-03). Remote access is served by the
// backend, which is a child of this process — so closing the window used to
// kill the very thing you were trying to reach from your phone. Closing now
// hides the window and leaves everything running, the way Discord and Slack
// behave; the tray icon is how you get it back or genuinely quit.
let tray = null;
let mainWindow = null;
const chatWindows = installChatWindows({ ipcMain, BrowserWindow, app, screen, fs, path, backendUrl: BACKEND_URL,
  preload: path.join(__dirname, 'preload.js'), icon: windowIcon, createBrowser: sideBrowser.createBrowser,
  isMainSender: event => fromAppWindow(event) && event.senderFrame === mainWindow.webContents.mainFrame });
let isQuitting = false;
let usageOverlay = null;
let screenGrab = null;
let usageOverlayVisible = false;
// Whether the notch page shows calls (its host feature notch_calls; usage-overlay:calls). With "Show calls in the
// notch" on, a call then shows there instead of in the floating call (electron/call-float.js).
let overlayCalls = false;
let backendReady = false;
// The notch's own settings (Appearance): which monitor and screen edge it sits
// on, where along that edge (0 = top/left end, 1 = bottom/right end), and
// whether it folds to a sliver until hovered. displayId null = the main display.
const placement = require("./usage-overlay-placement");
const { trackOverlay } = require("./usage-overlay-tracking");
const { setOverlayFocus, validId } = require("./usage-overlay-focus");
let overlayTracking = null;
const OVERLAY_EDGES = placement.EDGES;
const { overlayPreferences } = require("./usage-overlay-preferences");
const { navigation } = require("./usage-overlay-navigation");
let overlayConfig = overlayPreferences();

// The chosen monitor, or the main one when it is unset or no longer plugged in.
function overlayDisplay() {
  return placement.chooseDisplay(screen.getAllDisplays(), overlayConfig.displayId, screen.getPrimaryDisplay().id);
}
function overlayDisplays() {
  const primaryId = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, i) => ({
    id: d.id,
    label: `Display ${i + 1}: ${Math.round(d.size.width * d.scaleFactor)}x${Math.round(d.size.height * d.scaleFactor)}${d.id === primaryId ? " (main)" : ""}`,
  }));
}

function overlayPreferenceFile() { return path.join(app.getPath("userData"), "usage-overlay.json"); }
function overlayState() {
  return { visible: usageOverlayVisible, supported: process.platform === "win32", ...overlayConfig,
    displays: overlayDisplays() };
}
function notifyOverlayState() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("usage-overlay:state", overlayState());
  if (usageOverlay && !usageOverlay.isDestroyed()) usageOverlay.webContents.send("usage-overlay:config", overlayConfig);
  if (tray) updateTrayMenu();
}
function saveOverlayPreference() {
  const file = overlayPreferenceFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ visible: usageOverlayVisible, ...overlayConfig }));
  fs.renameSync(temporary, file);
}
function loadOverlayPreference() {
  try {
    const saved = JSON.parse(fs.readFileSync(overlayPreferenceFile(), "utf8"));
    usageOverlayVisible = saved.visible === true;
    overlayConfig = overlayPreferences(saved);
  } catch { usageOverlayVisible = false; }
}
function overlayBounds() { return placement.boundsFor(overlayConfig, overlayDisplay()); }
async function setUsageOverlayVisible(visible) {
  if (process.platform !== "win32") return overlayState();
  usageOverlayVisible = !!visible;
  saveOverlayPreference();
  if (usageOverlayVisible && backendReady) {
    if (!usageOverlay || usageOverlay.isDestroyed()) {
      usageOverlay = new BrowserWindow({
        ...overlayBounds(), frame: false, transparent: true, hasShadow: false,
        alwaysOnTop: true, skipTaskbar: true, resizable: false, movable: false,
        focusable: false, show: false, backgroundColor: "#00000000",
        webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
          preload: path.join(__dirname, "usage-overlay-preload.js") },
      });
      // Click-through by default; the page asks for clicks only while the pointer
      // is over the pill or card. `forward` keeps mouse movement arriving, which is
      // how the page knows the pointer has reached it.
      usageOverlay.setIgnoreMouseEvents(true, { forward: true });
      usageOverlay.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      usageOverlay.webContents.on("will-navigate", (event, url) => {
        if (url !== `${BACKEND_URL}/usage-overlay`) event.preventDefault();
      });
      overlayTracking = trackOverlay(usageOverlay, screen, overlayBounds);
      usageOverlay.on("closed", () => { usageOverlay = null; overlayTracking = null; overlayCalls = false; try { callFloat.changed(); } catch { /* during start-up */ } });
      await usageOverlay.loadURL(`${BACKEND_URL}/usage-overlay`);
    }
    overlayTracking.place();
    usageOverlay.showInactive();
  } else if (usageOverlay && !usageOverlay.isDestroyed()) {
    setOverlayFocus(usageOverlay, false);
    usageOverlay.hide();
    overlayTracking.setDragging(false);
  }
  notifyOverlayState();
  try { callFloat.changed(); } catch { /* during start-up */ }   // the notch shown or hidden: a call in it moves to the floating call, or back
  return overlayState();
}
// Another account signed in, or this one out: the notch is a page of its own, so it starts again as whoever is here now,
// with the keyboard and the clicks given back as on its first start.
function restartOverlayPage() {
  if (!usageOverlay || usageOverlay.isDestroyed()) return;
  const page = usageOverlay.webContents;
  if (page.isLoadingMainFrame()) { page.once("did-finish-load", restartOverlayPage); return; }
  setOverlayFocus(usageOverlay, false);
  usageOverlay.setIgnoreMouseEvents(true, { forward: true });
  overlayTracking?.setDragging(false);
  page.reload();
}
function setOverlayConfig(changes) {
  if (changes && OVERLAY_EDGES.includes(changes.edge)) overlayConfig.edge = changes.edge;
  if (changes && typeof changes.foldOnHover === "boolean") overlayConfig.foldOnHover = changes.foldOnHover;
  if (changes && Number.isFinite(changes.offset)) overlayConfig.offset = Math.min(1, Math.max(0, changes.offset));
  if (changes && (changes.displayId === null || screen.getAllDisplays().some((d) => d.id === changes.displayId))) {
    overlayConfig.displayId = changes.displayId;
  }
  saveOverlayPreference();
  overlayTracking?.setDragging(false);
  notifyOverlayState();
  return overlayState();
}

// Lookup order, most-specific first:
//   1. The bundled runtime (scripts/build_runtime.py) — what every packaged
//      install uses. Present in dev too once the script has been run.
//   2. The project's own .venv — the normal dev path.
//   3. A bare python/python3 on PATH — last resort for a source checkout
//      where neither of the above has been set up.
function resolveBackendPython(root = REPO_ROOT) {
  const bundled = process.platform === "win32"
    ? path.join(root, "runtime", "python.exe")
    : path.join(root, "runtime", "bin", "python3");
  if (fs.existsSync(bundled)) return bundled;

  const venvPython = process.platform === "win32"
    ? path.join(REPO_ROOT, ".venv", "Scripts", "python.exe")
    : path.join(REPO_ROOT, ".venv", "bin", "python");
  if (fs.existsSync(venvPython)) return venvPython;

  return process.platform === "win32" ? "python" : "python3";
}

// The backend's extra environment (mac-host.js): on a Mac, the login shell's PATH (read once, at most 3 s) and a
// bytecode folder outside the signed app; nothing elsewhere. Started early in whenReady so the read overlaps the splash.
let backendExtraEnv = null;
function prepareBackendEnv() {
  if (!backendExtraEnv) {
    const loginPath = process.platform !== "win32"
      ? macHost.readLoginShellPath({ execFile, timeoutMs: 3000,
        shell: process.env.SHELL || (process.platform === "linux" ? "/bin/sh" : undefined) }) : Promise.resolve(null);
    backendExtraEnv = loginPath.then((login) => {
      const known = { platform: process.platform, env: process.env, userData: app.getPath("userData"), loginPath: login, home: app.getPath("home") };
      return { ...macHost.backendEnv(known), ...linuxHost.backendEnv(known) };
    });
  }
  return backendExtraEnv;
}

function startBackend(extraEnv = {}) {
  // The backend's folder under a name that is the same at every start (an AppImage's is not); REPO_ROOT everywhere else.
  const root = linuxHost.stableRoot({ platform: process.platform, env: process.env, fs, userData: app.getPath("userData"),
    root: REPO_ROOT, log: console.log });
  const pythonExe = resolveBackendPython(root);
  console.log(`[backend] using interpreter: ${pythonExe}`);
  backendProcess = spawn(
    pythonExe,
    // --no-proxy-headers: uvicorn otherwise believes X-Forwarded-For and X-Forwarded-Proto from 127.0.0.1, so any
    // local program could claim another address or https (Cloudflare plan 2.5). The window and every local caller
    // are on loopback; no proxy sits in front of this port.
    ["-m", "uvicorn", "app:app", "--host", "127.0.0.1", "--port", String(INSTANCE.port), "--no-proxy-headers",
      ...(root === REPO_ROOT ? [] : ["--app-dir", root])],
    {
      cwd: REPO_ROOT,
      stdio: "pipe",
      // User data must NOT live inside the install directory: an update or
      // uninstall would take the per-install encryption key, saved sessions,
      // and encrypted credentials with it. app.getPath("userData") is the
      // OS-correct per-user location (%APPDATA%\JARVIS on Windows,
      // ~/Library/Application Support/JARVIS on macOS). core/constants.py
      // reads JARVIS_DATA_DIR and falls back to the in-repo data/ for dev.
      // JARVIS_UI_SECRET: see ui-access.js. The backend removes it from its
      // own environment at startup, so nothing it starts inherits it.
      // JARVIS_INSTANCE tells the page which copy it is (the DEV badge).
      env: { ...process.env, ...extraEnv, JARVIS_DATA_DIR: path.join(app.getPath("userData"), "data"),
             JARVIS_BROWSE_DIR: path.join(app.getPath("userData"), "browser"), JARVIS_UI_SECRET: UI_SECRET,
             APP_PORT: String(INSTANCE.port), JARVIS_INSTANCE: INSTANCE.name, KAIROS_VERSION: app.getVersion(),
             KAIROS_RENDER_TOKEN: RENDER_TOKEN, JARVIS_DESKTOP_SECRET: DESKTOP_SECRET },
    },
  );
  const proc = backendProcess;
  proc.stdout.on("data", (d) => process.stdout.write(`[backend] ${d}`));
  proc.stderr.on("data", (d) => {
    process.stderr.write(`[backend] ${d}`);
    desktopLog.backendOutput(d);
  });
  proc.on("exit", (code) => {
    // stopBackend() clears backendProcess first, so an exit it did not ask for
    // is the one worth recording with the backend's last words.
    desktopLog.backendExited(code, backendProcess !== proc);
    process.stdout.write(`[backend] exited with code ${code}\n`);
  });
}

function stopBackend() {
  if (backendProcess) {
    backendProcess.kill();
    backendProcess = null;
  }
}

// 25s was too tight for a real first launch: the OS scans a ~240MB bundle,
// and the backend seeds skills and syncs the vault before it answers. Two
// minutes costs nothing when startup is fast and avoids declaring failure on
// a machine that was merely busy.
const BACKEND_TIMEOUT_MS = 120000;
// While the backend reports an update in progress (moving data on the first start of a new version, or a
// restore), it may take as long as it needs; only this long with no progress at all counts as stuck.
const UPDATE_STALL_MS = 5 * 60 * 1000;

function waitForBackend({ onWaiting, onUpdating, onBlocked } = {}) {
  return backendWait.waitForBackend({
    fetchImpl: (url) => fetch(url, { signal: AbortSignal.timeout(5000) }),
    baseUrl: BACKEND_URL, timeoutMs: BACKEND_TIMEOUT_MS, stallMs: UPDATE_STALL_MS, onWaiting, onUpdating, onBlocked,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now(),
  });
}

// createWindow() is async, so anything it throws becomes a rejected promise.
// Left unhandled that is *silent*: the app keeps running, the window stays on
// its background colour, and nothing anywhere says why. That is precisely how
// an unloadable tray icon turned into a black window on macOS. Every call goes
// through here so a failure is always reported — on the splash if it managed
// to load, in a native dialog if it didn't.
async function launch() {
  try {
    // Kairos is not set up on this computer (someone chose only to sign in to another): its account opens instead.
    if (remote && remote.localOff && !mainWindow) {
      if (await remote.openFront()) return;
      remote.setLocalOn();
    }
    await createWindow();
  } catch (err) {
    const detail = (err && (err.stack || err.message)) || String(err);
    // Any other load cut off by a closed window or the app quitting (the splash, a first-choice page): nothing failed.
    // (Only those: a load superseded mid-start-up with the window still open stays reported.)
    if ((!mainWindow || mainWindow.isDestroyed() || isQuitting) && isCutOffLoad(err, { windowGone: true })) {
      console.warn(`[startup] a load was cut off (${err.code}), not failed`);
      return;
    }
    console.error(`[startup] ${detail}`);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents
        .executeJavaScript(
          `window.setStatus("Kairos couldn't start", ${JSON.stringify(detail)}, true)`,
        )
        .catch(() => {
          // The splash itself never loaded, so there's nowhere on screen to
          // put this. A native dialog is the last channel left.
          dialog.showErrorBox("Kairos couldn't start", detail);
        });
    } else {
      dialog.showErrorBox("Kairos couldn't start", detail);
    }
  }
}

function showWindow() {
  // The window in front: this computer's own, or the remote account's that was chosen last (remote-windows.js).
  const front = remote ? remote.frontWindow() : mainWindow;
  if (!front) { launch(); return; }
  if (!front.isVisible()) front.show();
  if (front.isMinimized()) front.restore();
  front.focus();
}

// .ico is a Windows-only format: macOS and Linux can't decode it, and
// new Tray() with an unloadable image THROWS. That killed the whole macOS
// app — buildTray() runs before the window loads anything, so the throw
// unwound createWindow(), the backend never started, and all you saw was the
// window's black backgroundColor (David's Mac, 2026-09-04).
// The icon follows the system's light or dark mode, like the iPhone app's (David's ask 2026-12-10): the light and dark
// files are the iPhone icon's two versions. Windows and the Mac can't switch an installed app's own icon, so the
// installer and Start menu keep the light one; while Kairos runs, its windows and tray follow the mode. On macOS 26 and
// later the bundle's own icon (Kairos.icon, compiled to Assets.car) has both versions and the system switches it, in
// the Dock and Finder alike; on an older Mac the bundle has only the light one, so the Dock icon is switched here.
const MAC_SWITCHES_ICON = process.platform === "darwin" && Number.parseInt(require("os").release(), 10) >= 25;

function iconSuffix() {
  return nativeTheme.shouldUseDarkColors ? "-dark" : "";
}

function trayIcon() {
  if (process.platform === "win32") return path.join(__dirname, `icon${iconSuffix()}.ico`);

  // The menu bar wants ~18px, not the 1024px app icon. Resizing here rather
  // than letting the OS do it keeps the mark sharp, and the 2x representation
  // keeps it sharp on a Retina display too.
  const full = nativeImage.createFromPath(path.join(__dirname, `icon${iconSuffix()}.png`));
  const small = full.resize({ width: 18, height: 18, quality: "best" });
  small.addRepresentation({
    scaleFactor: 2,
    buffer: full.resize({ width: 36, height: 36, quality: "best" }).toPNG(),
  });
  return small;
}

// Windows' taskbar and window corner want the .ico (it carries 16–256px
// variants so each context picks its own size, rather than downscaling one
// big bitmap for all of them — David's ask 2026-09-03). macOS ignores this
// and shows the Dock icon (dockIcon below).
function windowIcon() {
  return path.join(__dirname, `icon${iconSuffix()}.${process.platform === "win32" ? "ico" : "png"}`);
}

// The Dock wants the Mac-shaped tile (Apple's icon grid, inset with a shadow), not the full-bleed square.
function dockIcon() {
  return path.join(__dirname, `icon-mac${iconSuffix()}.png`);
}

// Moves every open window, the tray and the Dock to the current mode's icon.
function applyThemeIcons() {
  if (process.platform === "darwin") {
    if (!MAC_SWITCHES_ICON) app.dock?.setIcon(dockIcon());
  } else {
    for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.setIcon(windowIcon());
  }
  tray?.setImage(trayIcon());
}

function buildTray() {
  if (tray) return;
  tray = new Tray(trayIcon());
  tray.setToolTip(`${INSTANCE.label} — running in the background`);
  updateTrayMenu();
  // Double-click is the convention people expect from a tray icon.
  tray.on("double-click", showWindow);
}

// The person's own browser has no access cookie, so it gets a one-time link
// that hands it over (ui-access.js). A dev backend needs none.
async function openInBrowser() {
  if (!UI_SECRET) return shell.openExternal(BACKEND_URL);
  try {
    await shell.openExternal(await browserHandoffUrl(fetch, BACKEND_URL, UI_SECRET));
  } catch (err) {
    console.error(`[ui-access] couldn't open Kairos in the browser: ${err.message}`);
    dialog.showErrorBox("Couldn't open Kairos in the browser", err.message);
  }
}

function updateTrayMenu() {
  if (!tray) return;
  // The accounts from other computers, for switching from here too (whatever version their own page is).
  const others = remote ? remote.accounts() : [];
  const accountItems = others.length ? [{ label: "Accounts", submenu: [
    ...(remote.localOff ? [] : [{ label: "This computer", type: "radio", checked: remote.front === "local",
      click: () => remote.switchTo("local").then(showWindow).catch(console.error) }]),
    ...others.map((a) => ({ label: `${a.username} on ${a.host}`, type: "radio", checked: remote.front === a.id,
      click: () => remote.switchTo(a.id).then(showWindow).catch(console.error) })),
  ] }, { type: "separator" }] : [];
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Open ${INSTANCE.label}`, click: showWindow },
    ...accountItems,
    { label: "Quick Entry", enabled: !!screenGrab && !(remote && remote.localOff), click: () => screenGrab?.showQuickEntry() },
    {
      label: "Open in browser",
      enabled: !(remote && remote.localOff),
      click: () => openInBrowser().catch(console.error),
    },
    { type: "separator" },
    { label: "Show usage overlay", type: "checkbox", checked: usageOverlayVisible,
      enabled: process.platform === "win32", click: (item) => setUsageOverlayVisible(item.checked).catch(console.error) },
    { type: "separator" },
    {
      // The only way to actually stop it. Spelled out because the whole
      // point of this feature is that closing the window does NOT do this.
      label: remote && remote.localOff ? `Quit ${INSTANCE.label}` : `Quit ${INSTANCE.label} (stops remote access)`,
      click: quitNow,
    },
  ]));
}

// The main window's frame and size, shared with remote accounts' windows (remote-windows.js) so a switch looks the same.
function windowChrome() {
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  return {
    width: Math.min(1440, workArea.width),
    height: Math.min(900, workArea.height),
    // Night's ground (the default look, 2026-11-16) until the page reports its own colors
    // (window:title-bar), so a Night start does not flash parchment.
    backgroundColor: "#1B1612",
    title: INSTANCE.label,
    titleBarStyle: "hidden",
    // There is no title bar (2026-11-24): the page starts at the top of the window and the Windows buttons are drawn over
    // it, clear, so they sit on whatever the page paints there. Only their symbols are coloured, in Night's ink until the
    // page reports its own (window:title-bar), so a Night start shows no old bar. They are 40 px tall: the page's top bar
    // (style.css --top-bar-h, 2026-12-09) is the same band. A Mac's traffic lights sit in that band too, above the sidebar
    // card, which starts below it (redesign-sidebar.css --mac-lights-band, the same 40 px).
    ...(linuxHost.drawsWindowButtons() ? { titleBarOverlay: {
      color: "#00000000", symbolColor: "#F2E8D8", height: 40,
    } } : {}),
    ...(process.platform === "darwin" ? { trafficLightPosition: { x: 26, y: 13 } } : {}),
    autoHideMenuBar: true,
    icon: windowIcon(),
  };
}

// Closing on Linux (linux-host.js closing): asked until the person ticks the box, because GNOME shows no tray icon.
let closeAsking = false;
async function closeOnLinux(win) {
  const file = path.join(app.getPath("userData"), "close-window.json");
  let kept = null;
  try { kept = JSON.parse(fs.readFileSync(file, "utf8")).close; } catch { /* never ticked */ }
  let { act, question } = linuxHost.closing({ platform: process.platform, kept });
  if (act === "ask") {
    if (closeAsking) return;
    closeAsking = true;
    try {
      const { response, checkboxChecked } = await dialog.showMessageBox(win, question);
      act = response === 1 ? "quit" : "hide";
      if (checkboxChecked) fs.writeFileSync(file, JSON.stringify({ close: act }));
    } finally { closeAsking = false; }
  }
  if (act === "quit") app.quit();
  else if (!win.isDestroyed()) win.hide();
}

async function createWindow() {
  // Apps a chat made run in <webview> guests of their own session, which reaches nothing and has no WebRTC (Makes unit B
  // fix pass 2, review N1): set up app-wide, once, before any window loads. The guest borrows only the sign-in cookies
  // for the backend, kept in step, because the frame route serves only the signed-in owner.
  const { sinkPort } = await require("./makesFrameGuard").installMakesHost({ app, session, origin: new URL(BACKEND_URL).origin, cookiesFrom: session.defaultSession });
  // 1440 by 900, or the display's work area when that is smaller (a 1024 by 768 display, a small laptop), so the
  // window never opens past the screen's edge.
  const win = new BrowserWindow({
    ...windowChrome(),
    // The Kairos CLI's --background start: created and loaded, not shown.
    show: !START_IN_BACKGROUND,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, "preload.js"),
      // Only for the Makes pane's app guests: every <webview> must attach in the make partition, showing a make's frame
      // route, with its preferences forced by the main process (makesFrameGuard.js attachCheck); any other is refused.
      webviewTag: true,
    },
  });

  mainWindow = win;
  // A named instance keeps its name in the taskbar whatever the page calls itself.
  if (INSTANCE.name) win.on("page-title-updated", (event) => event.preventDefault());
  sideBrowser.attach(win, { backendOrigin: new URL(BACKEND_URL).origin });
  // An app a chat made stays on its own frame route, and WebRTC cannot reach out (makesFrameGuard.js, Makes unit B).
  require("./makesFrameGuard").installMakesFrameGuard(win.webContents, { origin: new URL(BACKEND_URL).origin });
  textMenu.attach(win);
  // Browse (Kairos Browser Phase 1, browser-browse.js): the person's tabbed
  // browser, one profile per Kairos account (browser-profiles.js). It is
  // opened on first use for whoever is signed in to this window, and closed
  // when the window closes or its page reloads (signing out reloads it).
  win.on("closed", () => browseProfiles.close());
  win.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) browseProfiles.close();
  });
  forgePreview.attach(win, { backendOrigin: new URL(BACKEND_URL).origin, sinkPort,
    getAllowedPorts: async (_id, address) => {
      const response = await session.defaultSession.fetch(`${BACKEND_URL}${address}`, { redirect: 'error', signal: AbortSignal.timeout(10000) });
      if (!response.ok) return [];
      return (await response.json()).ports;
    } });

  // The app's own renderer must never spawn a real second window. Chat
  // replies carry target="_blank" on external links (see chatContent.js), and
  // with no handler here Electron happily opens a chrome-less BrowserWindow
  // for them — no address bar, app-level privileges, and no way to tell what
  // site you're on. Ordinary web links go to the in-app side browser, which
  // is sandboxed and shows its address; anything else is handed to the real
  // browser. Nothing opens a new Electron window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    let parsed = null;
    try { parsed = new URL(url); } catch { return { action: "deny" }; }
    if (isAddressCheckUrl(parsed.toString())) {
      // The Kairos address check: the person's own browser, so it never hides behind Settings (addressCheck.js).
      shell.openExternal(parsed.toString()).catch(() => {});
    } else if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      win.webContents.send("browser:open-request", parsed.toString());
    } else if (parsed.protocol === "mailto:") {
      shell.openExternal(url).catch(() => {});
    }
    return { action: "deny" };
  });

  // The renderer itself is the trusted app UI and must stay on the backend
  // origin. If anything ever tried to navigate the whole window elsewhere,
  // that page would inherit the preload bridge — so it goes to the sandboxed
  // pane instead.
  win.webContents.on("will-navigate", (event, url) => {
    try {
      if (new URL(url).origin === new URL(BACKEND_URL).origin) return;
    } catch { /* fall through to the block below */ }
    event.preventDefault();
  });

  win.on("resize", () => win.webContents.send("browser:host-resized"));
  // The page's address is kept as the person moves around; the next launch opens it (lastAddress.js, routes plan).
  require("./lastAddress").watch(win.webContents, BACKEND_URL, { fs, path, folder: app.getPath("userData"), repoRoot: REPO_ROOT });
  win.on("closed", () => sideBrowser.close());
  win.on('closed', () => forgePreview.close());

  // Load the splash BEFORE anything that can fail. It is the only channel for
  // telling you what went wrong, so it has to be on screen first — otherwise a
  // failure during setup leaves the bare backgroundColor and no explanation.
  //
  // A real file, not a data: URL. Newer Electron restricts top-level data:
  // navigation, so the old splash and error screens silently failed to render.
  await win.loadFile(path.join(__dirname, "splash.html"));

  const say = (msg, detail, isError) => {
    win.webContents
      .executeJavaScript(
        `window.setStatus(${JSON.stringify(msg)}, ${JSON.stringify(detail || "")}, ${!!isError})`,
      )
      .catch(() => {});
  };

  // A tray icon is a convenience; the app is not. Losing the tray must never
  // cost you the window, the backend, or the error screen that would explain
  // what went wrong — which is exactly what happened when this threw.
  try {
    buildTray();
  } catch (err) {
    console.error(`[tray] unavailable: ${err && err.message}`);
  }

  // Closing hides instead of quitting, so the backend — and therefore
  // remote access — keeps running. Quit deliberately, from the tray menu.
  win.on("close", (e) => {
    if (isQuitting) return;
    e.preventDefault();
    if (process.platform === "linux") { closeOnLinux(win).catch(console.error); return; }
    win.hide();
    // Said once, the first time, so it isn't a mystery where the app went.
    // displayBalloon is Windows-only — calling it on macOS throws, inside an
    // event handler, on the very first close. Same failure mode as the tray
    // icon above, one step further along.
    if (tray && process.platform === "win32" && !win.__toldAboutTray) {
      win.__toldAboutTray = true;
      tray.displayBalloon({
        title: "Kairos is still running",
        content: "Remote access stays available. Reopen or quit from the icon in the system tray.",
      });
    }
  });

  win.on("closed", () => { if (mainWindow === win) mainWindow = null; });
  // The one way to quit that no desktop can lack. Everywhere else the tray has it, and a Mac its menu.
  if (process.platform === "linux") win.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.control && !input.alt && !input.shift && !input.meta && input.key.toLowerCase() === "q") { event.preventDefault(); app.quit(); }
  });

  // A computer with no Kairos at all asks first: set one up here, or sign in to another computer's (remote-accounts.js
  // needsFirstChoice). A computer that already has one never sees this, in the foreground or at login.
  if (remote && remoteAccounts.needsFirstChoice({ hasData: remoteAccounts.hasLocalData(fs, app.getPath("userData")),
    store: { accounts: remote.accounts(), localOff: remote.localOff }, isPackaged: app.isPackaged, env: process.env })) {
    const choice = await remote.askFirstChoice(win);
    if (choice === "remote") {   // signed in to another Kairos; nothing starts here until someone sets it up
      if (mainWindow === win) mainWindow = null;
      win.destroy();
      return;
    }
    await win.loadFile(path.join(__dirname, "splash.html"));
  }

  if (SHOULD_SPAWN_BACKEND) {
    say("Starting the local engine…", "First launch takes longer while your system checks the app.");
    startBackend(await prepareBackendEnv());
  }

  const progress = (fraction) => {
    win.webContents.executeJavaScript(`window.setProgress && window.setProgress(${JSON.stringify(fraction)})`).catch(() => {});
  };
  const waited = await waitForBackend({
    onWaiting: (elapsed, updated) => {
      if (!updated && elapsed > 15000) {
        say("Still starting…", `Waiting for the local engine (${Math.round(elapsed / 1000)}s). ` +
            "First launch can take a minute or two.");
      }
    },
    // The backend is moving data for this version (or restoring a backup) before it can start: say so,
    // with how far it has come, instead of timing out.
    onUpdating: (state) => {
      if (state.phase === "starting") {
        say("Almost ready…", "Starting Kairos");
        progress(null);
      } else {
        say(backendWait.UPDATE_HEADLINE, backendWait.describe(state));
        progress(state.total > 0 ? Math.min(1, state.done / state.total) : null);
      }
    },
    // Another program holds one of Kairos's files. The backend names it and starts by itself once it is free.
    onBlocked: (state) => {
      say(backendWait.BLOCKED_HEADLINE, state.detail, true);
      progress(null);
    },
  });
  progress(null);

  if (!waited.ok && waited.stalled) {
    say(
      "Kairos stopped while updating your data",
      `Nothing has been lost: the update keeps a record of every step and picks up where it stopped.\n\n` +
      `Last step: ${backendWait.describe(waited.last) || "unknown"}.\n\n` +
      "Quit Kairos from the tray icon and open it again.\n\n" +
      `Details are logged to:\n${path.join(app.getPath("userData"), "data", "logs", "backend.log")}`,
      true,
    );
    return;
  }
  if (!waited.ok) {
    say(
      "Kairos couldn't start",
      "The local engine didn't come up in time.\n\n" +
      `Most often this is another program already using port ${INSTANCE.port}, or the app still being ` +
      "scanned by your system on first launch — try opening it again.\n\n" +
      `Details are logged to:\n${path.join(app.getPath("userData"), "data", "logs", "backend.log")}`,
      true,
    );
    return;
  }
  backendReady = true;
  if (process.platform === "darwin") watchQuitCheck();
  // Before the first page loads: with accounts off, the backend answers only
  // requests carrying this (ui-access.js). The usage overlay shares the session.
  if (UI_SECRET) await session.defaultSession.cookies.set(uiCookie(BACKEND_URL, UI_SECRET));
  // Remote access can listen on a port the person chose; Browse keeps it
  // closed along with the fixed Kairos ports. Best effort: the defaults
  // already include remote access's usual port.
  session.defaultSession.fetch(`${BACKEND_URL}/api/settings`, { signal: AbortSignal.timeout(10000) })
    .then((r) => (r.ok ? r.json() : {}))
    .then((s) => {
      browseReservedPorts = kairosPorts({ instancePort: INSTANCE.port, remotePort: Number(s.remote_access_port) || undefined });
      browseProfiles.get()?.setReservedPorts(browseReservedPorts);
    })
    .catch(() => {});
  if (RENDER_TOKEN) designRender.start({ backendUrl: BACKEND_URL, token: RENDER_TOKEN });
  // Content Studio's page-read analytics: the backend's jobs, read-only, in hidden windows on the account's Browse profile.
  if (RENDER_TOKEN) studioPages.start({ backendUrl: BACKEND_URL, token: RENDER_TOKEN });
  try {
    await win.loadURL(require("./lastAddress").launchUrl(BACKEND_URL, { fs, path, folder: app.getPath("userData"), repoRoot: REPO_ROOT }));
  } catch (err) {
    // Cut off (the window closed, the app quit, or another navigation took over) is not "Kairos couldn't start"
    // (load-errors.js); a real failure still goes to launch()'s report.
    if (!isCutOffLoad(err, { windowGone: win.isDestroyed(), quitting: isQuitting })) throw err;
    console.warn(`[startup] the first page load was cut off (${err.code}), not failed`);
    if (win.isDestroyed()) return;
  }
  if (process.platform === "win32" && !screenGrab) {
    screenGrab = installScreenGrab({
      getMainWindow: () => mainWindow,
      showMainWindow: showWindow,
      python: resolveBackendPython,
      repoRoot: REPO_ROOT,
      sideBrowser,
      // Only the real app claims the global Quick Entry shortcut.
      globalShortcut: INSTANCE.machineWide,
    });
    updateTrayMenu();
  }
  if (usageOverlayVisible) setUsageOverlayVisible(true).catch(console.error);
}

// Brain's skill import and Library's document import used to need this kind
// of native file-open dialog + IPC round trip, since the renderer has no
// direct filesystem access (contextIsolation/nodeIntegration both off, on
// purpose). Both switched to a plain HTML file input + FileReader instead
// (David's ask 2026-09-01) — works identically in this Electron shell and
// the plain-HTTP web-access path, so the dedicated IPC handlers that used to
// live here (pick-skill-file, pick-document-file) were removed as dead code.
// pick-vault-folder below still needs the real thing: picking a *directory*
// has no browser-native equivalent the way picking a file does.

// Settings tab's "select an existing vault on your device" (David's ask,
// 2026-08-31) — same pattern as the skill-file picker above, just an
// openDirectory dialog instead of openFile, and it returns a path rather
// than file contents (core/vault.py reads the directory itself).
require('./bot-approvals').install({ ipcMain, dialog, BrowserWindow, backendUrl: BACKEND_URL, secret: DESKTOP_SECRET, fromAppWindow });
// An exact match of a reference video: the Studio card asks, this shell prompts natively and sends it with its secret.
require('./exact-choice').install({ ipcMain, dialog, BrowserWindow, backendUrl: BACKEND_URL, secret: DESKTOP_SECRET,
  fromAppTopFrame: event => fromAppWindow(event) && event.senderFrame === mainWindow.webContents.mainFrame });
// The floating call (2.4.0 step D): a call in a chat stays in reach, in a small always-on-top window, while the person
// is out of the Kairos window.
const callFloat = require('./call-float').install({ app, BrowserWindow, ipcMain, screen, backendUrl: BACKEND_URL, mainWindow: () => mainWindow, showWindow,
  notch: { taking: () => overlayCalls && usageOverlayVisible && !!usageOverlay && !usageOverlay.isDestroyed(),
    send: (channel, value) => { if (usageOverlay && !usageOverlay.isDestroyed()) usageOverlay.webContents.send(channel, value); } },
  fromAppTopFrame: event => fromAppWindow(event) && event.senderFrame === mainWindow.webContents.mainFrame });
// The call setup card (2.4.0): the system's microphone page and the updater. Only an installed copy updates itself
// (setupAutoUpdate's own rule); anything else answers no and the page opens the download page.
require('./call-setup').install({ ipcMain, shell, fromAppTopFrame: event => fromAppWindow(event) && event.senderFrame === mainWindow.webContents.mainFrame,
  checkForUpdate: async () => { if (!app.isPackaged || !INSTANCE.machineWide) return false; autoUpdater.checkForUpdates().catch(() => {}); return true; } });
// The still picture of a connected app's screen in an old chat: this window's own page, of this window only.
require('./app-picture').install({ ipcMain, windowOf: event => (fromAppWindow(event) || chatWindows.owns(event) ? BrowserWindow.fromWebContents(event.sender) : null) });
// What the connected apps' pages in this window cost, so one that runs without end can be stopped.
require('./app-pages').install({ ipcMain, windowOf: event => (fromAppWindow(event) || chatWindows.owns(event) ? BrowserWindow.fromWebContents(event.sender) : null), all: () => webContents.getAllWebContents(), created: follow => app.on('web-contents-created', (_event, contents) => follow(contents)), metrics: () => app.getAppMetrics() });
// Deleting, restoring and purging characters and styles: the Studio card asks, this shell prompts natively and acts with its secret.
require('./content-trash').install({ ipcMain, dialog, BrowserWindow, backendUrl: BACKEND_URL, secret: DESKTOP_SECRET,
  fromAppTopFrame: event => fromAppWindow(event) && event.senderFrame === mainWindow.webContents.mainFrame });

ipcMain.handle("pick-vault-folder", async () => {
  const result = await dialog.showOpenDialog({
    title: "Select Vault Folder",
    properties: ["openDirectory"],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

// -- in-app side browser (David's ask 2026-09-15). See electron/browser.js
// for the isolation model; this block is only the IPC boundary.
//
// Every handler checks the sender first. Without that, ANY web contents in
// the process could drive the browser pane — including a page loaded inside
// the pane itself, which is by definition untrusted content. Only the real
// app window is allowed to ask.
function fromAppWindow(event) {
  return !!mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents;
}

ipcMain.handle('forge-preview:open', (event, id, url, rect, portsAddress) => fromAppWindow(event) ? forgePreview.open(id, url, rect, portsAddress) : { ok: false });
ipcMain.handle('forge-preview:navigate', (event, url) => fromAppWindow(event) ? forgePreview.navigate(url) : { ok: false });
ipcMain.handle('forge-preview:state', event => fromAppWindow(event) ? forgePreview.state() : { open: false });
ipcMain.handle('forge-preview:external', event => fromAppWindow(event) ? forgePreview.openExternal() : { ok: false });
// Library > Vault "Open in Obsidian" (2026-10-22). The backend builds the URL
// from a vault-checked path; this accepts only obsidian://open?path=...
ipcMain.handle('vault:obsidian', async (event, raw) => {
  if (!fromAppWindow(event) || typeof raw !== 'string' || raw.length > 4000) return { ok: false };
  try {
    const url = new URL(raw);
    if (url.protocol !== 'obsidian:' || url.hostname !== 'open' || [...url.searchParams.keys()].join() !== 'path') return { ok: false };
    await shell.openExternal(url.toString());
    return { ok: true };
  } catch { return { ok: false }; }
});
ipcMain.handle('forge-terminal:external', async (event, raw) => {
  if (!fromAppWindow(event) || typeof raw !== 'string' || raw.length > 4000) return { ok: false };
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return { ok: false };
    await shell.openExternal(url.toString());
    return { ok: true };
  } catch { return { ok: false }; }
});
for (const [channel, fn] of [['back', forgePreview.goBack], ['forward', forgePreview.goForward],
  ['reload', forgePreview.reload], ['close', forgePreview.close], ['bounds', forgePreview.setBounds],
  ['visible', forgePreview.setVisible], ['width', forgePreview.setWidth]]) {
  ipcMain.on(`forge-preview:${channel}`, (event, value) => { if (fromAppWindow(event)) Promise.resolve(fn(value)).catch(console.error); });
}

function fromOverlayWindow(event) {
  return !!usageOverlay && !usageOverlay.isDestroyed() && event.sender === usageOverlay.webContents && event.senderFrame === usageOverlay.webContents.mainFrame;
}
ipcMain.handle("usage-overlay:state", (event) => fromAppWindow(event) ? overlayState() : { visible: false, supported: false });
// A desktop notification was clicked: bring the app forward (2026-10-14).
ipcMain.on("app:show", (event) => { if (fromAppWindow(event)) showWindow(); });
ipcMain.handle("usage-overlay:set-visible", (event, visible) => {
  if (!fromAppWindow(event) || typeof visible !== "boolean") return { visible: false, supported: false };
  return setUsageOverlayVisible(visible);
});
ipcMain.handle("usage-overlay:set-config", (event, changes) => {
  if (!fromAppWindow(event) || !changes || typeof changes !== "object" || Array.isArray(changes)) return overlayState();
  return setOverlayConfig(changes);
});
ipcMain.handle("usage-overlay:config", (event) => fromOverlayWindow(event) ? overlayConfig : null);
ipcMain.on("usage-overlay:interactive", (event, on) => {
  if (!fromOverlayWindow(event) || typeof on !== "boolean") return;
  if (on) usageOverlay.setIgnoreMouseEvents(false);
  else usageOverlay.setIgnoreMouseEvents(true, { forward: true });
});
ipcMain.on("usage-overlay:hide", (event) => {
  if (fromOverlayWindow(event)) setUsageOverlayVisible(false).catch(console.error);
});
ipcMain.on("usage-overlay:open-app", (event, target = "home", detail) => {
  const request = fromOverlayWindow(event) && navigation(target, detail);
  if (!request) return;
  showWindow();
  mainWindow?.webContents.send("usage-overlay:navigate", request.target, request.detail);
});
for (const kind of ["chat", "agent"]) {
  ipcMain.on(`usage-overlay:open-${kind}`, (event, id) => {
    if (!fromOverlayWindow(event) || !validId(id)) return;
    showWindow();
    mainWindow?.webContents.send(`usage-overlay:open-${kind}`, id);
  });
}
// The call in the notch (2.4.0 Notch redesign, host feature notch_calls): whether the notch shows calls, what the
// call is now, and the notch's presses, each carried out by the app's window as the floating call's are.
ipcMain.on("usage-overlay:calls", (event, on) => {
  if (!fromOverlayWindow(event) || typeof on !== "boolean" || on === overlayCalls) return;
  overlayCalls = on; callFloat.changed();
});
ipcMain.handle("usage-overlay:call-state", (event) => (fromOverlayWindow(event) ? callFloat.notchState() : null));
ipcMain.handle("usage-overlay:call-ask", (event, name, value) => (fromOverlayWindow(event) && callFloat.inNotch() ? callFloat.ask(name, value) : null));
ipcMain.on("usage-overlay:focus", (event, on) => {
  if (fromOverlayWindow(event) && typeof on === "boolean") setOverlayFocus(usageOverlay, on);
});
// The redesigned composer's "Choose a folder" (2.4.0, host feature notch_redesign): the system's own folder dialog, so
// the page learns only the folder the person picked there. The server still vets it, admin only
// (POST /api/sessions/{id}/workspace).
ipcMain.handle("usage-overlay:pick-folder", async (event) => {
  if (!fromOverlayWindow(event)) return null;
  const result = await dialog.showOpenDialog(usageOverlay, { title: "Choose a folder for the new chat", properties: ["openDirectory"] });
  return result.canceled || !result.filePaths.length ? null : result.filePaths[0];
});

ipcMain.handle("google:open-sign-in", async (event, url) => {
  if (!fromAppWindow(event)) return false;
  let target;
  try { target = new URL(url); } catch { return false; }
  if (target.protocol !== "https:" || target.hostname !== "accounts.google.com"
      || target.pathname !== "/o/oauth2/v2/auth") return false;
  await shell.openExternal(target.toString());
  return true;
});

// Content Studio's TikTok and Instagram sign-in for the person's own app (services/content_studio/social_auth.py): only
// TikTok's authorize page or Facebook's OAuth dialog, opened in the system browser, which returns to Kairos on loopback.
ipcMain.handle("social:open-sign-in", async (event, url) => {
  if (!fromAppWindow(event)) return false;
  let target;
  try { target = new URL(url); } catch { return false; }
  const tiktok = target.hostname === "www.tiktok.com" && target.pathname === "/v2/auth/authorize/";
  const meta = target.hostname === "www.facebook.com" && /^\/v\d{1,2}\.\d\/dialog\/oauth$/.test(target.pathname);
  if (target.protocol !== "https:" || target.username || target.password || !(tiktok || meta)) return false;
  await shell.openExternal(target.toString());
  return true;
});

// Browse's channels (browser-ipc.js): app window only, arguments checked there.
installBrowseIpc({ ipcMain,
  fromAppWindow: (event) => fromAppWindow(event) && event.senderFrame === event.sender.mainFrame,
  getBrowse: () => browseProfiles.get(), resolveBrowse: () => browseProfiles.resolve(), preparePost,
  showKairos: (target) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    showWindow();
    mainWindow.webContents.send("browse:show-kairos", target);
  },
  // Import a password CSV into the signed-in account (cookie-only route).
  importPasswords: (browse) => importBrowsePasswords({ dialog, fs, shell, parent: browse.window(),
    post: async (csv) => {
      if (!browse.isOpen()) throw new Error("The Browse window or account changed.");
      const response = await session.defaultSession.fetch(`${BACKEND_URL}/api/browse/passwords/import`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ csv }), redirect: "error", signal: AbortSignal.timeout(30000) });
      const answer = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof answer.detail === "string" ? answer.detail : "Kairos couldn't import that file.");
      return answer;
    } }) });

const browserFor = event => fromAppWindow(event) ? sideBrowser : chatWindows.browserFor(event);
// The pane opens on the signed-in account's profile, so that is settled first.
ipcMain.handle("browser:open", async (event, url, bounds) => {
  const browser = browserFor(event);
  if (!browser) return { ok: false, reason: 'denied' };
  if (!(await browseProfiles.resolve())) return { ok: false, reason: 'Sign in to Kairos first.' };
  return browser.open(url, bounds) || { ok: false, reason: 'denied' };
});
ipcMain.handle("browser:navigate", (event, url) => browserFor(event)?.navigate(url) || { ok: false, reason: 'denied' });
ipcMain.handle("browser:external", async (event, rawUrl) => {
  const browser = browserFor(event);
  if (!browser) return { ok: false };
  if (rawUrl === undefined) return browser.openExternal();
  return browser.openExternalUrl(rawUrl);
});
ipcMain.handle("browser:state", event => browserFor(event)?.state() || { open: false });
// Fire-and-forget controls. Each is a no-op when the pane isn't open, so the
// renderer never has to track lifecycle to avoid an error.
for (const [channel, method] of [
  ["browser:back", 'goBack'],
  ["browser:forward", 'goForward'],
  ["browser:reload", 'reload'],
  ["browser:close", 'close'],
]) {
  ipcMain.on(channel, event => browserFor(event)?.[method]());
}
// The window controls drawn over the page (Windows) follow its Appearance:
// the page sends its background and text colors whenever they change.
const HEX = /^#[0-9a-f]{6}$/i;
// A see-through window keeps a clear background; its controls are clear too, in every look (2026-11-24).
const seeThroughWindows = new WeakSet();
// The controls sit on the page's own background, so the overlay is always clear and only the symbols take the look's
// colour. The window's own background (what shows before the page paints and behind a resize) is the page's ground.
ipcMain.on("window:title-bar", (event, color, symbolColor) => {
  if (!(fromAppWindow(event) || chatWindows.owns(event)) || !HEX.test(color) || !HEX.test(symbolColor)) return;
  const win = fromAppWindow(event) ? mainWindow : chatWindows.windowFor(event);
  if (!seeThroughWindows.has(win)) win.setBackgroundColor(color);
  if (linuxHost.drawsWindowButtons()) win.setTitleBarOverlay({ color: "#00000000", symbolColor });
});
// Liquid glass's see-through window (David, 2026-10-28): Windows 11's acrylic shows the desktop
// behind the app, blurred, wherever the page is transparent. Turning it off leaves the colours to
// the page's next window:title-bar, which it sends straight after.
ipcMain.on("window:see-through", (event, on) => {
  if (!(fromAppWindow(event) || chatWindows.owns(event)) || process.platform !== "win32") return;
  const win = fromAppWindow(event) ? mainWindow : chatWindows.windowFor(event);
  if (on === true) {
    seeThroughWindows.add(win);
    win.setBackgroundColor("#00000000");
    win.setBackgroundMaterial("acrylic");
    win.setTitleBarOverlay({ color: "#00000000" });
  } else if (on === false) {
    seeThroughWindows.delete(win);
    win.setBackgroundMaterial("none");
  }
});

ipcMain.on("browser:bounds", (event, rect) => {
  browserFor(event)?.setBounds(rect);
});
// The pane is a native layer above the HTML, so this is how Settings,
// modals, and menus get to appear over it — z-index cannot.
ipcMain.on("browser:visible", (event, visible) => {
  browserFor(event)?.setVisible(visible);
});

// -- auto-update (David's ask 2026-09-03: "work like any other mainstream
// app"). Without this, whoever installs a build is stranded on it forever —
// including for security fixes — and retrofitting updates later means
// exactly those users never receive the update that adds updating. So it
// ships in the first public build, not after.
//
// Downloads in the background and installs on quit, so an update never
// interrupts what someone's in the middle of. The only prompt is an
// optional "restart now" once a download has finished.
function setupAutoUpdate() {
  // In dev there's no published release to check against, and
  // electron-updater throws rather than no-oping. A named instance never
  // updates itself: it is a development copy, not an install.
  if (!app.isPackaged || !INSTANCE.machineWide) return;

  autoUpdater.autoDownload = true;
  const manners = require("./linux-host").mannersHere();
  autoUpdater.autoInstallOnAppQuit = manners.atQuit;
  // A beta install is offered newer betas and the finished version; every other
  // install only finished versions (update-channel.js says why).
  autoUpdater.allowPrerelease = require("./update-channel").followsBetas(app.getVersion());

  // What the updater cannot do by itself is said once per version (update-notice.js).
  const noticeFile = path.join(app.getPath("userData"), "update-notice.json");
  const notice = require("./update-notice").create({
    current: app.getVersion(), log: console.log,
    readFeed: async (address) => {
      const response = await session.defaultSession.fetch(address, { signal: AbortSignal.timeout(15000), credentials: "omit" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.text();
    },
    load: () => { try { return JSON.parse(fs.readFileSync(noticeFile, "utf8")); } catch { return null; } },
    save: (state) => { try { fs.writeFileSync(noticeFile, JSON.stringify(state)); } catch (error) { console.log(`[updater] ${error.message}`); } },
    ask: async (words) => (await dialog.showMessageBox({ type: "info", buttons: ["Open the page", "Close"], defaultId: 0, cancelId: 1, ...words })).response === 0,
    open: (address) => shell.openExternal(address),
    offer: async (info) => {
      if (manners.remote) remoteUpdate?.downloaded(info.version);
      await offerUpdate(info.version, () => autoUpdater.quitAndInstall());
    },
  });
  const quietly = (work) => Promise.resolve(work).catch((error) => console.log(`[updater] ${error.message}`));
  autoUpdater.on("checking-for-update", () => notice.checking());
  autoUpdater.on("error", (err) => {
    // A single failure is never surfaced: being offline, or GitHub being briefly
    // unreachable, is not something anybody needs a dialog about.
    console.log(`[updater] ${err == null ? "unknown error" : err.message}`);
    quietly(notice.failed(err));
  });
  autoUpdater.on("update-available", (info) => { console.log(`[updater] downloading ${info.version}`); notice.available(info); });
  autoUpdater.on("update-not-available", () => { console.log("[updater] up to date"); quietly(notice.upToDate()); });

  // The same restart, asked for by the owner from another device (remote-update.js). Silent: nobody is at this screen.
  const remoteUpdate = DESKTOP_SECRET && require("./remote-update").install({
    post: async (body) => {
      const response = await session.defaultSession.fetch(`${BACKEND_URL}/api/internal/desktop/update`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Kairos-Desktop": DESKTOP_SECRET },
        body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    },
    restart: () => restartForUpdate(() => autoUpdater.quitAndInstall(true, true), { confirmed: true }),
    log: console.log,
  });

  autoUpdater.on("update-downloaded", (info) => quietly(notice.downloaded(info)));
  // After electron-updater's own listener (made with autoUpdater above), which then knows the update can be installed.
  if (process.platform === "darwin") require("electron").autoUpdater.on("update-downloaded", () => quietly(notice.macTookIt()));

  autoUpdater.checkForUpdates().catch(() => {});
  // Long-running desktop app: check again periodically so someone who never
  // quits still gets updates. Six hours is quiet enough to be invisible.
  setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 6 * 60 * 60 * 1000);
}

// Single-instance lock — mandatory now that closing only hides the window.
// Without it, clicking the Start Menu shortcut while Kairos sits in the tray
// launches a SECOND copy, which then fails to bind its port and shows the
// "couldn't start" screen while the original is running fine. Instead, the
// second launch hands off to the first, which simply reveals itself. The
// lock belongs to the user-data folder, so a named instance has its own.
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  // A terminal starting Kairos in the background must not pop the window up.
  app.on("second-instance", (_event, argv) => { if (!wantsBackground(argv)) showWindow(); });
  if (process.platform === "linux") app.on("second-instance", (_event, argv) => { if (wantsQuit(argv)) app.quit(); });

  app.whenReady().then(() => {
    // --quit with nothing running: nothing to do. No sandbox: said, and closed again before any page opens.
    if (process.platform === "linux" && wantsQuit(process.argv)) { app.exit(0); return; }
    const unsafe = linuxHost.sandboxProblem({ platform: process.platform, isPackaged: app.isPackaged,
      noSandbox: app.commandLine.hasSwitch("no-sandbox"), kind: linuxHost.kindHere() });
    if (unsafe) {
      dialog.showMessageBoxSync({ type: "error", buttons: ["Close"], ...unsafe });
      app.exit(1);
      return;
    }
    nativeTheme.on("updated", applyThemeIcons);
    if (process.platform === "linux") prepareBackendEnv();
    if (process.platform === "darwin") {
      prepareBackendEnv();
      Menu.setApplicationMenu(Menu.buildFromTemplate(macHost.appMenuTemplate({
        appName: "Kairos", isPackaged: app.isPackaged,
        openSettings: () => { showWindow(); mainWindow?.webContents.send("usage-overlay:navigate", "settings", {}); },
      })));
      // Before macOS 26 the bundle's icon is the light one; a Mac already in dark mode gets the dark one from the start.
      if (!MAC_SWITCHES_ICON && nativeTheme.shouldUseDarkColors) app.dock?.setIcon(dockIcon());
      // Shutting down or restarting the Mac is not a question for Kairos to ask. If another app cancels the shutdown,
      // Cmd-Q asks again a minute later.
      powerMonitor.on("shutdown", () => {
        quitConfirmed = true; leaveSettled = true;
        setTimeout(() => { if (!isQuitting) quitConfirmed = leaveSettled = false; }, 60000).unref?.();
      });
    }
    // Detached windows must lose the old profile as soon as the signed-in
    // cookie changes, even before the primary app finishes reloading.
    const backendHost = new URL(BACKEND_URL).hostname;
    session.defaultSession.cookies.on("changed", (_event, cookie) => {
      if (cookie.name === "jarvis_session" && cookie.domain?.replace(/^\./, "") === backendHost) {
        browseProfiles.close();
        sideBrowser.close();
        restartOverlayPage();
      }
    });
    // Kairos Browser U0 (browser-engine.js): Widevine for DRM video, and the
    // one-time rewrite that encrypts cookies saved before the cookie fuse.
    // Only a packaged build has the fuse (afterPack.js), so only it rewrites.
    browserEngine.startWidevine(require("electron"));
    if (app.isPackaged) {
      browserEngine.resaveCookies(session.fromPartition(sideBrowser.PARTITION),
        path.join(app.getPath("userData"), "browser", "cookies-resaved.json")).catch(console.error);
    }
    // Remote accounts: their store, windows and IPC, before the first window (which may need them).
    const testCert = !app.isPackaged && process.env.KAIROS_REMOTE_TEST_CERT;
    remote = createRemoteWindows({ app, BrowserWindow, session, ipcMain, shell, fs, safeStorage: linuxHost.guardedStorage({ platform: process.platform, safeStorage }), textMenu,
      windowOptions: windowChrome, getMainWindow: () => mainWindow, startLocal: () => launch(), isQuitting: () => isQuitting,
      letGo: (contents) => leaving.free(contents),
      onChange: () => {
        for (const win of remote.broadcastTargets()) win.webContents.send("accounts:changed");
        updateTrayMenu();
      },
      // A development run's test host (scripts/fixtures/remote-host-backend.cjs) has a self-signed certificate: trusted by
      // its fingerprint on 127.0.0.1 only, and never in a packaged app. Every other certificate gets Chromium's own check.
      testCert: testCert ? (ses) => ses.setCertificateVerifyProc((request, callback) => {
        callback(request.hostname === "127.0.0.1" && request.certificate.fingerprint === testCert ? 0 : -3);
      }) : null });
    remote.install({ localAllowed: () => true });
    loadOverlayPreference();
    const replaceOverlay = () => {
      overlayTracking?.setDragging(false);
      notifyOverlayState();
    };
    screen.on("display-added", replaceOverlay);
    screen.on("display-removed", replaceOverlay);
    screen.on("display-metrics-changed", replaceOverlay);
    launch();
    setupAutoUpdate();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) launch();
      else showWindow();
    });
  });
}

// Deliberately does NOT quit when the window closes: the window is hidden,
// not destroyed, and the backend must keep serving remote access. Quitting
// happens only via the tray menu (which sets isQuitting first).
app.on("window-all-closed", () => {});

// Quit on a Mac (decision E8): closing the window only hides it, as on Windows; Cmd-Q, the menu's Quit and the Dock's
// Quit end everything, and first ask when phones are paired or work is running (mac-host.js quitQuestion). The tray's
// Quit (its label already says it stops remote access), an update's restart and a shutdown do not ask.
// before-quit must decide at once (a log out or restart asks every app to quit and treats a refusal as "cancel"), so
// it uses the last answer, refreshed every 10 s, and refuses only when that answer means there is something to lose.
let quitConfirmed = false;
let quitAsking = false;
let lastQuitCheck = null;
// A call that is on, or unsaved files in Forge, on any page of the app (leave-question.js): every way out asks once,
// before anything is stopped. leaveSettled: nothing is lost or the person said yes, so no page may hold a window now.
let leaveSettled = false;
const shownMainWindow = () => (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : null);
const appWindows = () => [...new Set([mainWindow, ...chatWindows.all(), ...(remote ? remote.broadcastTargets() : [])])].filter((win) => win && !win.isDestroyed());
const { create: createLeaving, lostLines } = require("./leave-question");
const leaving = createLeaving({ dialog, settled: () => leaveSettled, parent: shownMainWindow,
  beforeAsk: () => { if (process.platform === "darwin") app.focus({ steal: true }); },
  appPages: () => appWindows().map((win) => win.webContents) });
app.on("browser-window-created", (_event, win) => leaving.watch(win));
function quitNow() { quitConfirmed = true; app.quit(); }
// An update's restart. quitAndInstall starts the installer (Windows) or closes the windows (a Mac) before before-quit, so
// the question comes first; isQuitting because the main window's close otherwise only hides it. `confirmed`: asked for
// and confirmed on another device, so a call here ends without a question.
async function restartForUpdate(install, { confirmed = false, told } = {}) {
  if (confirmed) await leaving.letGo();
  else if (!await leaving.mayLeave("restart", { told })) return false;
  quitConfirmed = true; leaveSettled = true; isQuitting = true;
  install();
  return true;
}
// "Update ready": the one question of an update, so it says what a restart ends now.
async function offerUpdate(version, install) {
  const told = await leaving.holds();
  const { response } = await dialog.showMessageBox({
    type: "info",
    buttons: ["Restart now", "Later"],
    defaultId: 0,
    cancelId: 1,
    title: "Update ready",
    message: `Kairos ${version} is ready to install.`,
    detail: [require("./linux-host").mannersHere().detail, ...lostLines(told)].join("\n"),
  });
  if (response === 0) await restartForUpdate(install, { told });
}
function watchQuitCheck() {
  const refresh = async () => { lastQuitCheck = await quitCheck(); };
  refresh();
  setInterval(refresh, 10000).unref?.();
}
async function quitCheck() {
  try {
    const response = await session.defaultSession.fetch(`${BACKEND_URL}/api/internal/desktop/quit-check`, {
      headers: { "X-Kairos-Desktop": DESKTOP_SECRET }, redirect: "error", signal: AbortSignal.timeout(3000) });
    return response.ok ? await response.json() : null;
  } catch { return null; }
}
// `mac`: this Mac's own question comes with it, as one.
async function askBeforeQuit({ mac }) {
  const also = mac ? macHost.quitQuestion(await quitCheck()) : null;
  return leaving.mayLeave("quit", { also });
}

let previewShutdownComplete = false;
app.on("before-quit", (event) => {
  if (!leaveSettled && (backendReady || (remote && remote.localOff))) {
    event.preventDefault();
    if (!quitAsking) {
      quitAsking = true;
      const mac = process.platform === "darwin" && !quitConfirmed && !!DESKTOP_SECRET && !!macHost.quitQuestion(lastQuitCheck);
      askBeforeQuit({ mac }).catch(() => true).then((go) => {
        quitAsking = false;
        quitConfirmed = leaveSettled = go;
        if (go) app.quit();
      });
    }
    return;
  }
  if (!previewShutdownComplete && backendReady) {
    event.preventDefault();
    previewShutdownComplete = true;
    session.defaultSession.fetch(`${BACKEND_URL}/api/forge/apps/shutdown`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000) })
      .catch(console.error).finally(() => app.quit());
    return;
  }
  isQuitting = true; leaveSettled = true;   // from here on no page may hold its window
  browseProfiles.close();
  // Destroyed, not hidden — a hidden view keeps running scripts and audio.
  sideBrowser.close();
  forgePreview.close();
  designRender.stop();
  studioPages.stop();
  if (usageOverlay && !usageOverlay.isDestroyed()) usageOverlay.destroy();
  callFloat.close();
});
// Only when every window has closed: a window must never stay open on a stopped backend.
app.on("will-quit", stopBackend);
