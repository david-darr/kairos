// A picture of a part of Kairos's own window, for one use: the still of a connected app's screen that an old chat shows
// (static/js/chatAppScreen.js, window.jarvis.appPicture). It answers the window's own page only, about that window only, never
// a frame inside it, and gives a PNG at the page's own size, at most 2 MB. scripts/test_app_picture.cjs.
const MOST = 2 * 1024 * 1024, EVERY = 400;

/** The rectangle as whole pixels inside the window, or null. */
function clip(rect, [width, height]) {
  const values = [rect?.x, rect?.y, rect?.width, rect?.height];
  if (!values.every(Number.isFinite)) return null;
  const x = Math.max(0, Math.round(values[0])), y = Math.max(0, Math.round(values[1]));
  const w = Math.min(width - x, Math.round(values[2])), h = Math.min(height - y, Math.round(values[3]));
  return w >= 40 && h >= 40 ? { x, y, width: w, height: h } : null;
}

function install({ ipcMain, windowOf, now = Date.now }) {
  const last = new WeakMap();
  ipcMain.handle('app:picture', async (event, rect) => {
    const win = windowOf(event);
    if (!win || win.isDestroyed() || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) return null;
    const zoom = event.sender.getZoomFactor?.() || 1;
    const area = clip({ x: rect?.x * zoom, y: rect?.y * zoom, width: rect?.width * zoom, height: rect?.height * zoom }, win.getContentSize());
    if (!area || now() - (last.get(win) || 0) < EVERY || !win.isVisible() || win.isMinimized()) return null;
    last.set(win, now());
    const image = await event.sender.capturePage(area);
    if (image.isEmpty()) return null;
    const png = image.resize({ width: Math.round(area.width / zoom), quality: 'best' }).toPNG();
    return png.length <= MOST ? png : null;
  });
}
module.exports = { install, clip };
