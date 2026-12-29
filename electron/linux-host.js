// Kairos on Linux: what the shell does differently there, kept as plain functions so scripts/test_linux_host.cjs checks
// them on Windows with the platform passed in. Every function answers "nothing to do" on Windows and a Mac.
//
// - packageKind(): AppImage, deb, rpm, or null (a development run, or an unpacked folder).
// - backendEnv(): the backend's extra environment. An app started from the menu lacks the person's own PATH, as on a Mac;
//   and an AppImage puts its own folders into PATH, LD_LIBRARY_PATH and others, which git, FFmpeg or a terminal started by
//   Kairos must not inherit (they would load the AppImage's libraries).
// - stableRoot(): an AppImage is mounted under a new /tmp/.mount_... name at every start. The backend runs through a link in
//   the data folder that always has the same name, so Python's compiled files are reused and a stored path stays true.
// - sandboxProblem(): why a packaged Kairos may not start. Kairos opens foreign web pages, so it never runs without
//   Chromium's sandbox; the AppImage's starter turns it off by itself where the system forbids user namespaces.
// - guardedStorage(): without a keyring Electron "encrypts" with a password that is in its source; that is no storage.
// - updateManners(): a .deb or .rpm installs with the system's password window.
// - closing(): what closing the window means where a desktop may show no tray icon.
const fs = require("fs");
const path = require("path");
const { cleanEntries } = require("./mac-host");

const isLinux = (platform) => platform === "linux";
// The variables an AppImage's starter (AppRun) sets for the app itself.
const APPIMAGE_LISTS = ["PATH", "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "GSETTINGS_SCHEMA_DIR"];
const APPIMAGE_OWN = ["APPIMAGE", "APPDIR", "ARGV0", "OWD"];

function packageKind({ platform, env, readFile, resourcesPath }) {
  if (!isLinux(platform)) return null;
  if (env.APPIMAGE) return "appimage";
  try {   // electron-builder writes this file into its .deb and .rpm; electron-updater reads the same one
    const kind = String(readFile(path.posix.join(resourcesPath, "package-type"))).trim();
    return kind === "deb" || kind === "rpm" ? kind : null;
  } catch { return null; }
}

// `value` (a colon list) without what lies in `folder`, or undefined when nothing else was in it: spawn() leaves an
// undefined variable out.
function withoutFolder(value, folder) {
  if (typeof value !== "string" || !folder) return value;
  const root = folder.replace(/\/+$/, "");
  const kept = value.split(":").filter((entry) => entry && entry !== root && !entry.startsWith(root + "/"));
  return kept.length ? kept.join(":") : undefined;
}

// Everything of the AppImage's own taken back, for a program Kairos starts. Empty for any other install.
function withoutAppImage({ platform, env }) {
  if (!isLinux(platform) || !env.APPIMAGE || !env.APPDIR) return {};
  const clean = {};
  for (const name of APPIMAGE_LISTS) if (env[name] !== undefined) clean[name] = withoutFolder(env[name], env.APPDIR);
  for (const name of APPIMAGE_OWN) clean[name] = undefined;
  return clean;
}

function backendEnv({ platform, env, userData, loginPath, home }) {
  if (!isLinux(platform)) return {};
  const clean = withoutAppImage({ platform, env });
  const current = ("PATH" in clean ? clean.PATH : env.PATH) || "/usr/local/bin:/usr/bin:/bin";
  const split = (value) => (typeof value === "string" && value ? value.split(":") : []);
  // The login shell was started by the AppImage too, so its answer can hold the same folders.
  const login = env.APPIMAGE ? withoutFolder(loginPath, env.APPDIR) : loginPath;
  const own = home ? [path.posix.join(home, ".local", "bin")] : [];
  return { ...clean,
    PATH: cleanEntries([...split(login), ...own, ...split(current), "/usr/local/bin"]).join(":"),
    // The app's folder is read-only (an AppImage) or root's (/opt).
    PYTHONPYCACHEPREFIX: path.posix.join(userData, "pycache") };
}

// The backend's folder through a link that keeps its name, or `root` itself where the app stays in one place or no link
// can be made (then only the first seconds of each start are slower).
function stableRoot({ platform, env, fs, userData, root, log = () => {} }) {
  if (!isLinux(platform) || !env.APPIMAGE || !env.APPDIR || !(root + "/").startsWith(env.APPDIR.replace(/\/+$/, "") + "/")) return root;
  const link = path.posix.join(userData, "app"), fresh = `${link}.new`;
  try {
    fs.mkdirSync(userData, { recursive: true });
    fs.rmSync(fresh, { force: true });
    fs.symlinkSync(env.APPDIR, fresh);
    fs.renameSync(fresh, link);   // over the last start's link in one step; refused if someone put a folder there
    return path.posix.join(link, path.posix.relative(env.APPDIR, root));
  } catch (error) {
    log(`[linux] no fixed name for the app's folder: ${error.message}`);
    return root;
  }
}

// null, or the words for a window before Kairos closes again. `noSandbox`: the --no-sandbox switch is on.
function sandboxProblem({ platform, isPackaged, noSandbox, kind }) {
  if (!isLinux(platform) || !isPackaged || !noSandbox) return null;
  return {
    title: "Kairos can't start safely",
    message: "Your system does not let Kairos protect itself from web pages.",
    detail: kind === "appimage"
      ? "Kairos opens web pages in a sandbox, and this system does not allow an AppImage to make one (Ubuntu 24.04 and "
        + "newer do not). Install the .deb or .rpm of Kairos instead: it brings the permission it needs. Your chats and settings stay."
      : "Kairos was started with --no-sandbox. Start it without that option.",
  };
}

const KEYRINGS = new Set(["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"]);
// Electron's safeStorage, except that it says "not available" where no real keyring holds the key.
function guardedStorage({ platform, safeStorage }) {
  if (!isLinux(platform)) return safeStorage;
  const held = () => { try { return KEYRINGS.has(safeStorage.getSelectedStorageBackend()); } catch { return false; } };
  return {
    isEncryptionAvailable: () => held() && safeStorage.isEncryptionAvailable(),
    encryptString: (text) => safeStorage.encryptString(text),
    decryptString: (sealed) => safeStorage.decryptString(sealed),
    unavailable: "This computer has no unlocked keyring, so the sign-in can't be kept safely. Install or unlock GNOME Keyring or KWallet, then start Kairos again.",
  };
}

// atQuit: whether a downloaded update may install itself when Kairos quits; remote: whether another device may ask for the
// restart. Both only where nobody has to type a password.
function updateManners(kind) {
  const asks = kind === "deb" || kind === "rpm";
  return { atQuit: !asks, remote: !asks,
    detail: asks ? "Restart now to install it: your system will ask for your password."
      : "It will be applied automatically the next time you quit, or you can restart now." };
}

// The same two for the copy that is running.
const kindHere = () => packageKind({ platform: process.platform, env: process.env, resourcesPath: process.resourcesPath,
  readFile: (file) => fs.readFileSync(file, "utf8") });
const mannersHere = () => updateManners(kindHere());

// The question when the main window is closed, until the person ticks the box. `kept` is what they ticked: "hide", "quit"
// or null. Elsewhere closing always hides.
function closing({ platform, kept }) {
  if (!isLinux(platform) || kept === "hide") return { act: "hide" };
  if (kept === "quit") return { act: "quit" };
  return { act: "ask", question: { type: "question", buttons: ["Keep running", "Quit Kairos"], defaultId: 0, cancelId: 0,
    title: "Kairos", message: "Keep Kairos running?",
    detail: "Remote access, bots and running work go on without the window. Open Kairos again to see it, and press Ctrl+Q in it to quit.",
    checkboxLabel: "Do this every time", checkboxChecked: false } };
}

// Whether the shell draws the window's buttons over the page (a Mac has its own).
const drawsWindowButtons = (platform = process.platform) => platform === "win32" || isLinux(platform);

module.exports = { packageKind, withoutFolder, withoutAppImage, backendEnv, stableRoot, sandboxProblem, guardedStorage,
  updateManners, kindHere, mannersHere, closing, drawsWindowButtons };
