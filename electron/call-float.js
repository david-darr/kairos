// The floating call outside the app (2.4.0 step D, Designs/Chats/spec.md "The floating call"): while a call in a chat
// is on and the person has left the Kairos window (another app in front, the window minimised or hidden), a small
// always-on-top window shows the call's three pieces. It has no call of its own: the app's window publishes the
// call's state here, and every press in the floating window is an ask the app's window carries out.
//   app window  -> main: call-float:state, call-float:bubble, call-float:answer
//   float window -> main: call-float:hello, :pieces, :focus, :drag, :drop, :ask
//   main -> app window: call-float:outside (whether this window is showing, so the app draws no second floating call)
// The row can be dragged anywhere on any screen and stays where it is dropped (userData/call-float.json), separately
// from its place inside the app. Placement is electron/call-float-placement.js.
const fs = require("fs");
const path = require("path");
const placement = require("./call-float-placement");
const { setOverlayFocus } = require("./usage-overlay-focus");

const STATES = ["connecting", "listening", "you", "speaking", "working", "muted"];
const ASKS = ["toggleMic", "toggleVoice", "send", "hangup", "back", "mics", "chooseMic", "speakers", "chooseSpeaker", "volume", "setVolume"];
const ANSWER_MS = 5000;

// What the app's window may say about its call: only these fields, only these shapes. Pure.
function cleanState(value) {
  const from = value && typeof value === "object" ? value : {};
  return { active: from.active === true, state: STATES.includes(from.state) ? from.state : "connecting",
    micMuted: from.micMuted === true, voiceMuted: from.voiceMuted === true,
    appearance: typeof from.appearance === "string" && /^[a-z0-9-]{0,40}$/.test(from.appearance) ? from.appearance : "" };
}
// One line of talk for the bubbles. Pure; null when it is not one.
function cleanBubble(value) {
  if (!value || typeof value !== "object" || !["you", "kairos"].includes(value.who) || typeof value.text !== "string") return null;
  const text = value.text.trim().slice(0, 600);
  // Which turn it belongs to ("y3", "k4"), so a growing line is rewritten in place. Optional.
  const turn = typeof value.turn === "string" && /^[yk]\d{1,9}$/.test(value.turn) ? value.turn : null;
  return text ? { who: value.who, text, ...(turn ? { turn } : {}) } : null;
}
// The one value an ask may carry: a device id, typed words or a volume. Pure.
function cleanAsk(name, value) {
  if (!ASKS.includes(name)) return null;
  if (name === "send") return typeof value === "string" && value.trim() ? { name, value: value.trim().slice(0, 2000) } : null;
  if (name === "chooseMic" || name === "chooseSpeaker") return typeof value === "string" && value.length <= 300 ? { name, value } : null;
  if (name === "setVolume") return typeof value === "number" && Number.isFinite(value) ? { name, value: Math.min(1, Math.max(0, value)) } : null;
  return { name, value: null };
}
// Whether the floating window shows: a call is on, the person is not looking at the app's window, and the notch is
// not showing the call instead ("Show calls in the notch", 2.4.0 Notch redesign). Pure.
const wanted = (state, main, inNotch = false) => !inNotch && !!state.active && !!main && (!main.visible || main.minimized || !main.focused);

// "Show calls in the notch" (Designs/Call setup/spec.md, "Call settings during a call"): kept in userData/call-notch.json,
// off until the person turns it on. Read and changed only by the app's window (call-notch:get, call-notch:set).
function readSetting(file) {
  try { const kept = JSON.parse(fs.readFileSync(file, "utf8")); return { inNotch: kept?.inNotch === true }; } catch { return { inNotch: false }; }
}

// notch: the notch window's side ({ taking(): whether it shows calls now, send(channel, value) }), from main.js.
function install({ app, BrowserWindow, ipcMain, screen, backendUrl, mainWindow, fromAppTopFrame, showWindow, notch = null }) {
  let win = null, loading = null, state = cleanState(null), place = null, sides = { down: false, left: false }, size = null, dragFrom = null;
  let watched = null, timer = null, nextAsk = 0, chosen = false;   // chosen: the person has put it somewhere
  let turn = 0, outside = false;   // turn: the newest decision to show or hide; outside: what the app's window was told
  // Whether the person can see it. During a call the window is never hidden natively once it has been shown: after a
  // native hide and show, Windows no longer delivers a mouse press to its page (the release still arrives), so the
  // floating call could not be dragged or pressed any more. Out of sight it is fully see-through and click-through
  // instead, and it keeps drawing, so it never comes back with an old picture. It is destroyed when the call ends.
  let seen = false;
  // Which clicks the window takes. It is click-through except over a piece. Main decides that itself, from where
  // the cursor is and where the page says its pieces are: Electron's own "forward movement through a click-through
  // window" stops arriving after the window has been hidden and shown (Windows), which left it undraggable.
  let pieces = [], taking = false, pointerTimer = null;
  function take(on) { if (!alive()) return; taking = on; if (on) win.setIgnoreMouseEvents(false); else win.setIgnoreMouseEvents(true); }
  function pointer() {
    if (!alive() || !seen) return;
    let hit = !!dragFrom;
    if (!hit) {
      try { const at = screen.getCursorScreenPoint(), box = win.getBounds(), x = at.x - box.x, y = at.y - box.y;
        hit = pieces.some(piece => x >= piece.x && x < piece.x + piece.width && y >= piece.y && y < piece.y + piece.height); }
      catch { hit = false; }
    }
    if (hit !== taking) take(hit);
  }
  function watchPointer(on) {
    clearInterval(pointerTimer); pointerTimer = null;
    if (on) { pointerTimer = setInterval(pointer, 40); pointerTimer.unref?.(); }
  }
  const waiting = new Map();
  const file = () => path.join(app.getPath("userData"), "call-float.json");
  const settingFile = () => path.join(app.getPath("userData"), "call-notch.json");
  let setting = null;
  const settings = () => (setting ||= readSetting(settingFile()));
  // The notch takes the call only while the setting is on and the notch says it shows calls (its window is up and
  // its host feature notch_calls is on); otherwise the floating call shows as before.
  const inNotch = () => settings().inNotch && !!notch?.taking?.();
  const toNotch = (channel, value) => { try { notch?.send?.(channel, value); } catch { /* the notch is going */ } };
  const alive = () => !!win && !win.isDestroyed();
  const main = () => { const found = mainWindow(); return found && !found.isDestroyed() ? found : null; };
  const displays = () => screen.getAllDisplays();
  const primary = () => screen.getPrimaryDisplay().id;
  const fromFloat = event => alive() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame;
  const tell = (channel, value) => { if (alive()) win.webContents.send(channel, value); };
  const minimised = () => { const found = main(); return !found || found.isMinimized() || !found.isVisible(); };

  function saved() { try { const kept = JSON.parse(fs.readFileSync(file(), "utf8")); return { x: kept.x, y: kept.y }; } catch { return null; } }
  function keep() {
    try { fs.mkdirSync(path.dirname(file()), { recursive: true }); const temporary = `${file()}.tmp`; fs.writeFileSync(temporary, JSON.stringify(place)); fs.renameSync(temporary, file()); }
    catch { /* the place lasts this run */ }
  }
  function put(next) {
    place = placement.rowPlace(next, displays(), primary(), size);
    const now = placement.sidesFor(place, displays(), primary(), size);
    const changed = now.down !== sides.down || now.left !== sides.left; sides = now;
    if (alive()) win.setBounds(placement.windowBounds(place, sides, size));
    if (changed) tell("call-float:sides", sides);
  }

  async function open() {
    if (alive()) return win;
    if (loading) return loading;
    if (!place) { const kept = saved(); chosen = !!kept; put(kept); }
    const made = new BrowserWindow({
      ...placement.windowBounds(place, sides, size), frame: false, transparent: true, hasShadow: false, alwaysOnTop: true,
      skipTaskbar: true, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      focusable: false, show: false, backgroundColor: "#00000000",
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false,
        preload: path.join(__dirname, "call-float-preload.js") },
    });
    win = made;
    // Above other apps' windows, full screen ones included, and on every desktop (a Mac's Spaces).
    made.setAlwaysOnTop(true, "screen-saver");
    try { made.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch { /* not on this system */ }
    // Click-through until the cursor is over a piece (pointer(), above).
    made.setIgnoreMouseEvents(true);
    made.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    made.webContents.on("will-navigate", (event, url) => { if (url !== `${backendUrl}/static/call-float.html`) event.preventDefault(); });
    made.on("closed", () => { if (win === made) win = null; });
    loading = made.loadURL(`${backendUrl}/static/call-float.html`).then(() => made, () => { if (!made.isDestroyed()) made.destroy(); return null; }).finally(() => { loading = null; });
    return loading;
  }
  // The app's window draws its own floating call on its other pages: it is told when this one shows, so there is
  // never a second one.
  function tellApp(on) {
    if (outside === on) return;
    outside = on;
    try { main()?.webContents.send("call-float:outside", on); } catch { /* the app's window is going */ }
  }
  function hide() {
    turn++;                // a show still waiting for the window to load is no longer wanted
    dragFrom = null;       // a drag cut short by hiding does not carry into the next one
    if (alive()) {
      setOverlayFocus(win, false); watchPointer(false); take(false);
      // The page puts its menus and typing piece away and ends a drag.
      tell("call-float:config", { shown: false, minimised: false });
      win.setOpacity(0);
    }
    seen = false;
    tellApp(false);
  }
  // The call is over: the window goes for good; the next call makes a new one.
  function drop() {
    hide();
    if (alive()) win.destroy();
    win = null;
  }
  const want = () => { const found = main(); return wanted(state, found && { visible: found.isVisible(), minimized: found.isMinimized(), focused: found.isFocused() }, inNotch()); };
  async function sync() {
    if (!want()) { hide(); return; }
    const mine = ++turn;
    const made = await open();
    // The window can take a moment to load the first time: the person may be back in Kairos by then, or the call over.
    if (mine !== turn || !made || made.isDestroyed()) return;
    if (!want()) { hide(); return; }
    put(place);
    if (!made.isVisible()) made.showInactive();   // once per call
    made.setOpacity(1); seen = true;
    // Click-through until the cursor is over a piece, started again for every showing.
    if (!pointerTimer) { take(false); watchPointer(true); }
    tell("call-float:config", { shown: true, minimised: minimised() });
    tellApp(true);
  }
  // Leaving a window fires blur before the next window has the focus; a short wait reads the settled state.
  const soon = () => { clearTimeout(timer); timer = setTimeout(() => sync().catch(() => {}), 150); };
  function watch() {
    const found = main();
    if (!found || found === watched) return;
    watched = found;
    for (const name of ["blur", "focus", "minimize", "restore", "show", "hide"]) found.on(name, soon);
    found.on("closed", () => { if (watched === found) watched = null; state = cleanState(null); outside = false; close(); });
    // A reloaded page has forgotten what it was told.
    found.webContents.on("did-finish-load", () => { const now = outside; outside = false; if (now) tellApp(true); });
  }
  function close() {
    clearTimeout(timer); watchPointer(false); seen = false; turn++; dragFrom = null; taking = false;
    for (const pending of waiting.values()) pending(null);
    waiting.clear();
    if (alive()) win.destroy();
    win = null;
  }

  ipcMain.on("call-float:state", (event, value) => {
    if (!fromAppTopFrame(event)) return;
    const was = state.active; state = cleanState(value);
    watch();
    // A call must keep hearing and speaking while the app's window is hidden or minimised.
    if (was !== state.active) { try { main()?.webContents.setBackgroundThrottling(!state.active); } catch { /* an older shell */ } }
    tell("call-float:state", state);
    toNotch("call-notch:state", { ...state, inNotch: inNotch() });
    if (state.active) soon(); else { clearTimeout(timer); drop(); }
  });
  ipcMain.on("call-float:bubble", (event, value) => {
    const bubble = fromAppTopFrame(event) && cleanBubble(value);
    // Whenever the floating window is shown, the app minimised or only behind another window (David, 2026-12-17).
    if (bubble && alive() && seen) tell("call-float:bubble", bubble);
    // The notch, while it shows the call, has the talk too: its open card shows the newest line.
    if (bubble && inNotch()) toNotch("call-notch:bubble", bubble);
  });
  ipcMain.on("call-float:answer", (event, id, value) => {
    if (!fromAppTopFrame(event) || !waiting.has(id)) return;
    waiting.get(id)(value); waiting.delete(id);
  });

  ipcMain.handle("call-float:hello", (event, measured) => {
    if (!fromFloat(event)) return null;
    size = placement.rowSize(measured); put(chosen ? place : null);   // the first place follows the row's real size
    return { state, sides, minimised: minimised(), shown: seen };
  });
  // Where the page's pieces are, in the window (the row's pieces, an open menu, the typing piece).
  ipcMain.on("call-float:pieces", (event, value) => {
    if (!fromFloat(event) || !Array.isArray(value)) return;
    pieces = value.slice(0, 24).filter(piece => piece && ["x", "y", "width", "height"].every(key => Number.isFinite(piece[key]) && Math.abs(piece[key]) < 30000))
      .map(piece => ({ x: piece.x, y: piece.y, width: piece.width, height: piece.height }));
    pointer();
  });
  ipcMain.on("call-float:focus", (event, value) => { if (fromFloat(event) && typeof value === "boolean") setOverlayFocus(win, value); });
  ipcMain.on("call-float:drag", (event, dx, dy) => {
    if (!fromFloat(event) || !Number.isFinite(dx) || !Number.isFinite(dy) || Math.abs(dx) > 30000 || Math.abs(dy) > 30000 || !place) return;
    dragFrom ||= { ...place }; chosen = true;
    put({ x: dragFrom.x + Math.round(dx), y: dragFrom.y + Math.round(dy) });
  });
  ipcMain.on("call-float:drop", (event) => { if (fromFloat(event) && dragFrom) { dragFrom = null; keep(); } });
  // The setting, from the app's window only (the Call settings card and Settings > Models and voice).
  ipcMain.handle("call-notch:get", (event) => (fromAppTopFrame(event) ? { ...settings() } : null));
  ipcMain.handle("call-notch:set", (event, value) => {
    if (!fromAppTopFrame(event) || typeof value?.inNotch !== "boolean") return null;
    setting = { inNotch: value.inNotch };
    try { fs.mkdirSync(path.dirname(settingFile()), { recursive: true }); const temporary = `${settingFile()}.tmp`; fs.writeFileSync(temporary, JSON.stringify(setting)); fs.renameSync(temporary, settingFile()); }
    catch { /* it lasts this run */ }
    changed();
    return { ...setting };
  });
  // The notch's showing of calls, or the setting, changed: the call goes to one place or the other at once.
  function changed() {
    toNotch("call-notch:state", { ...state, inNotch: inNotch() });
    if (state.active) sync().catch(() => {});
  }
  // An ask, from the floating window or the notch: the app's window carries it out. Null when there is no call.
  function ask(name, value) {
    const checked = cleanAsk(name, value), found = main();
    if (!checked || !found || !state.active) return Promise.resolve(null);
    if (checked.name === "back") showWindow();
    const id = ++nextAsk;
    return new Promise(resolve => {
      const done = answer => { clearTimeout(limit); resolve(answer === undefined ? null : answer); };
      const limit = setTimeout(() => { waiting.delete(id); resolve(null); }, ANSWER_MS);
      waiting.set(id, done);
      found.webContents.send("call-float:ask", id, checked.name, checked.value);
    });
  }
  ipcMain.handle("call-float:ask", (event, name, value) => {
    const ask = fromFloat(event) && cleanAsk(name, value), found = main();
    if (!ask || !found || !state.active) return null;
    // The light: back to the chat, with the app's window in front.
    if (ask.name === "back") showWindow();
    const id = ++nextAsk;
    return new Promise(resolve => {
      const done = answer => { clearTimeout(limit); resolve(answer === undefined ? null : answer); };
      const limit = setTimeout(() => { waiting.delete(id); resolve(null); }, ANSWER_MS);
      waiting.set(id, done);
      found.webContents.send("call-float:ask", id, ask.name, ask.value);
    });
  });

  return { close, sync, hide, ask, changed, inNotch, notchState: () => ({ ...state, inNotch: inNotch() }), outside: () => outside, state: () => ({ ...state }), window: () => (alive() ? win : null), place: () => (place ? { ...place } : null) };
}

module.exports = { install, cleanState, cleanBubble, cleanAsk, wanted, readSetting, STATES, ASKS };
