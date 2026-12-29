// A signed Mac host (mac-plan-v2 unit H1, 2026-12-09): what the shell does differently on macOS, kept here as plain
// functions so scripts/test_mac_host.cjs checks them on Windows with a mocked platform.
//
// - backendEnv(): the backend's extra environment. A Mac app opened from Finder gets the bare PATH
//   /usr/bin:/bin:/usr/sbin:/sbin, so Codex, node, docker and ffmpeg were not found; and Python writing .pyc files
//   into Kairos.app breaks its signature, so they go to a cache folder outside the app.
// - readLoginShellPath(): the person's own login shell PATH, read once, with a time limit.
// - appMenuTemplate(): the Mac menu bar (Kairos, Edit, View, Window). Electron's default menu has Reload and
//   Toggle Developer Tools; a packaged build must not.
// - quitQuestion(): Cmd-Q quits fully, and first asks when phones are paired or work is running (decision E8).
const path = require("path");

// Where Homebrew (Apple silicon, then Intel) and per-user installers (pipx, uv, Claude Code) put commands.
function fixedDirs(home) {
  return ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", ...(home ? [path.posix.join(home, ".local", "bin")] : [])];
}

// Only absolute folders, no control characters, no duplicates, first one wins. A relative entry ("." or "bin")
// would make every command look in whatever folder a process happens to run in, so it is dropped.
function cleanEntries(entries) {
  const seen = new Set();
  const out = [];
  for (const raw of entries) {
    if (typeof raw !== "string") continue;
    const entry = raw.trim();
    if (!entry.startsWith("/") || entry.length > 1024 || /[\u0000-\u001f\u007f]/.test(entry) || seen.has(entry)) continue;
    seen.add(entry);
    out.push(entry);
  }
  return out;
}

// The PATH the backend gets on a Mac: the login shell's own order first (what the person's Terminal finds), then the
// usual install folders, then what the app was started with. Other systems keep their PATH unchanged.
function augmentedPath({ platform, currentPath, loginPath, home }) {
  if (platform !== "darwin") return currentPath;
  const split = (value) => (typeof value === "string" && value ? value.split(":") : []);
  return cleanEntries([...split(loginPath), ...fixedDirs(home), ...split(currentPath)]).join(":") || currentPath;
}

const MARK = "__KAIROS_PATH__";

// The login shell's PATH: `$SHELL -ilc` prints it between two marks, so whatever the person's profile prints
// around it is ignored. At most `timeoutMs`; any failure answers null and the fixed folders still apply. Only an
// absolute shell path is run, and with no input, so a profile that waits for a key cannot hold the start.
function readLoginShellPath({ execFile, shell, timeoutMs = 3000 }) {
  const program = typeof shell === "string" && shell.startsWith("/") ? shell : "/bin/zsh";
  return new Promise((resolve) => {
    try {
      // fish keeps PATH as a list ("$PATH" joins it with spaces): it is joined with colons there.
      const value = path.basename(program) === "fish" ? "(string join : $PATH)" : '"$PATH"';
      const child = execFile(program, ["-ilc", `printf '%s%s%s' '${MARK}' ${value} '${MARK}'`],
        { timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 1024 * 1024, encoding: "utf8",
          env: { ...process.env, DISABLE_AUTO_UPDATE: "true", ZSH_DISABLE_COMPFIX: "true" } },
        (err, stdout) => resolve(err ? null : parseLoginPath(stdout)));
      if (child && child.stdin) child.stdin.end();
    } catch { resolve(null); }
  });
}

function parseLoginPath(output) {
  if (typeof output !== "string") return null;
  const start = output.indexOf(MARK);
  const end = start < 0 ? -1 : output.indexOf(MARK, start + MARK.length);
  if (end < 0) return null;
  const value = output.slice(start + MARK.length, end);
  return value && value.length <= 32768 ? value : null;
}

// Extra environment for the backend Electron starts. On a Mac: the fuller PATH, and PYTHONPYCACHEPREFIX so Python
// never writes a .pyc inside Kairos.app (that breaks the app's seal: an update can then be refused, or macOS calls
// the app damaged). Windows keeps writing .pyc beside the source as before: a mirrored cache path there can pass
// Windows' 260-character limit, and Python then silently recompiles on every start.
function backendEnv({ platform, env, userData, loginPath, home }) {
  if (platform !== "darwin") return {};
  return {
    PATH: augmentedPath({ platform, currentPath: env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin", loginPath, home }),
    PYTHONPYCACHEPREFIX: path.join(userData, "pycache"),
  };
}

// The Mac menu bar. View has no Reload or developer tools in a packaged build: Reload would drop the page's state and
// the tools would open the app's own page, which holds the bridge. A development run keeps both.
function appMenuTemplate({ appName, isPackaged, openSettings }) {
  const view = [
    ...(isPackaged ? [] : [{ role: "reload" }, { role: "forceReload" }, { role: "toggleDevTools" }, { type: "separator" }]),
    { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" },
  ];
  return [
    { label: appName, submenu: [
      { role: "about", label: `About ${appName}` },
      { type: "separator" },
      { label: "Settings…", accelerator: "Cmd+,", click: openSettings },
      { type: "separator" },
      { role: "services" },
      { type: "separator" },
      { role: "hide", label: `Hide ${appName}` }, { role: "hideOthers" }, { role: "unhide" },
      { type: "separator" },
      // role quit goes through app.quit(), so before-quit asks first when that matters (quitQuestion).
      { role: "quit", label: `Quit ${appName}` },
    ] },
    { label: "Edit", submenu: [
      { role: "undo" }, { role: "redo" }, { type: "separator" },
      { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "pasteAndMatchStyle" }, { role: "delete" }, { role: "selectAll" },
    ] },
    { label: "View", submenu: view },
    { role: "windowMenu" },
  ];
}

const QUIT_DETAIL = "Remote access and running work stop.";

// What Cmd-Q asks, or null to quit at once. `check` is the backend's answer (counts only), or null when it could not
// be asked: then it asks anyway, since stopping remote access by surprise is the costlier mistake.
function quitQuestion(check) {
  const known = check && Number.isInteger(check.paired_devices) && Number.isInteger(check.running);
  if (known && check.paired_devices <= 0 && check.running <= 0) return null;
  return { type: "question", buttons: ["Quit", "Cancel"], defaultId: 0, cancelId: 1,
    message: "Quit Kairos?", detail: QUIT_DETAIL };
}

module.exports = { cleanEntries, augmentedPath, readLoginShellPath, parseLoginPath, backendEnv, appMenuTemplate, quitQuestion, QUIT_DETAIL };
