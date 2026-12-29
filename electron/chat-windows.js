// Only app-owned session routes, never a renderer-supplied URL.
const { drawsWindowButtons } = require('./linux-host');
const validSessionId = id => typeof id === 'string' && /^[a-f0-9]{12}$/.test(id);
// Where a chat window may go: this chat's own address, or the app's start page (switching accounts goes there), on the
// backend's origin only.
function chatWindowAddress(destination, origin, id) {
  try {
    const parsed = new URL(destination);
    return parsed.origin === origin && !parsed.username && !parsed.password && (parsed.pathname === '/' || parsed.pathname === `/chats/${id}`);
  } catch { return false; }
}
function installChatWindows({ ipcMain, BrowserWindow, app, screen, fs, path, backendUrl, preload, icon, isMainSender, createBrowser }) {
  const windows = new Map();
  const browsers = new Map();
  const target = () => path.join(app.getPath('userData'), 'chat-window-bounds.json');
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(target(), 'utf8')); } catch { /* First use. */ }
  const owns = event => [...windows.values()].some(win => !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame);
  ipcMain.handle('chat:open-window', async (event, id) => {
    if (!validSessionId(id) || !(isMainSender(event) || owns(event))) return { ok: false, reason: 'Invalid session or sender' };
    const existing = windows.get(id);
    if (existing && !existing.isDestroyed()) { existing.show(); existing.focus(); return { ok: true }; }
    const bounds = saved?.[id];
    const area = screen.getPrimaryDisplay().workArea;
    const width = Math.max(760, Math.min(area.width, Number(bounds?.width) || 1280));
    const height = Math.max(540, Math.min(area.height, Number(bounds?.height) || 900));
    const position = Number.isFinite(bounds?.x) && Number.isFinite(bounds?.y) ? {
      x: Math.max(area.x, Math.min(area.x + area.width - width, bounds.x)),
      y: Math.max(area.y, Math.min(area.y + area.height - height, bounds.y)),
    } : {};
    const win = new BrowserWindow({ width, height, ...position, minWidth: 760, minHeight: 540,
      // Night's ground and a clear overlay until the page reports its own look (window:title-bar): no top bar (2026-11-24).
      backgroundColor: '#1B1612', title: 'Kairos · Chat', titleBarStyle: 'hidden', autoHideMenuBar: true, icon: icon(),
      // The window buttons share the page's 40 px top bar (style.css --top-bar-h, 2026-12-09); a Mac's lights sit at its left end.
      ...(drawsWindowButtons() ? { titleBarOverlay: { color: '#00000000', symbolColor: '#F2E8D8', height: 40 } } : {}),
      ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 16, y: 13 } } : {}),
      // webviewTag: the Makes pane's app guests (makesFrameGuard.js forces their partition and preferences, app-wide).
      webPreferences: { contextIsolation: true, nodeIntegration: false, preload, webviewTag: true },
    });
    windows.set(id, win);
    const browser = createBrowser?.();
    if (browser) { browser.attach(win, { backendOrigin: new URL(backendUrl).origin }); browsers.set(win, browser); }
    win.webContents.setWindowOpenHandler(({ url }) => {
      try { if (/^https?:$/.test(new URL(url).protocol)) win.webContents.send('browser:open-request', url); } catch { /* Deny malformed URLs. */ }
      return { action: 'deny' };
    });
    win.on('resize', () => win.webContents.send('browser:host-resized'));
    // The chat's own address (static/js/routes.js chatWindowRoute): /chats/<id>?window=chat.
    const url = new URL(backendUrl); url.pathname = `/chats/${id}`; url.search = ''; url.hash = '';
    url.searchParams.set('window', 'chat');
    const guard = (event, destination) => { if (!chatWindowAddress(destination, url.origin, id)) event.preventDefault(); };
    win.webContents.on('will-navigate', guard); win.webContents.on('will-redirect', guard);
    // A popped-out chat shows the Makes pane too: its apps stay on their frame routes (makesFrameGuard.js).
    require('./makesFrameGuard').installMakesFrameGuard(win.webContents, { origin: url.origin });
    win.on('close', () => {
      saved = { ...saved, [id]: win.getNormalBounds() };
      try { fs.writeFileSync(target(), JSON.stringify(saved)); } catch { /* Best effort. */ }
    });
    win.on('closed', () => { browser?.close(); browsers.delete(win); windows.delete(id); });
    await win.loadURL(url.toString());
    return { ok: true };
  });
  const windowFor = event => [...windows.values()].find(win => !win.isDestroyed() && event.sender === win.webContents);
  return { owns, windowFor, all: () => [...windows.values()], browserFor: event => owns(event) ? browsers.get(windowFor(event)) : null };
}
module.exports = { validSessionId, chatWindowAddress, installChatWindows };
