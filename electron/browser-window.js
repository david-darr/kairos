// The detached Browse shell. Web pages live in separate native views with
// their own partition and no preload. The shell can only load its app page.
const path = require("node:path");
const { BrowserWindow, screen } = require("electron");
const textMenu = require("./contextMenu");

function windowBounds(saved) {
  const rect = saved?.bounds;
  if (!rect || !["x", "y", "width", "height"].every((key) => Number.isSafeInteger(rect[key]))) {
    return { width: 1100, height: 750 };
  }
  const { workArea: area } = screen.getDisplayMatching(rect);
  const width = Math.min(area.width, Math.max(500, rect.width));
  const height = Math.min(area.height, Math.max(360, rect.height));
  return {
    width, height,
    x: Math.max(area.x, Math.min(rect.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(rect.y, area.y + area.height - height)),
  };
}

function openBrowseWindow(backendOrigin, saved, icon) {
  const url = new URL("/static/browse-window.html", backendOrigin).href;
  const win = new BrowserWindow({
    ...windowBounds(saved), minWidth: 500, minHeight: 360, show: false,
    title: "Kairos Browse", autoHideMenuBar: true, backgroundColor: "#F3EADB", icon,
    titleBarStyle: "hidden",
    ...(process.platform === "win32" ? { titleBarOverlay: { color: "#EFE4D2", symbolColor: "#6B5646", height: 35 } } : {}),
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
      preload: path.join(__dirname, "preload.js"),
      additionalArguments: ["--kairos-browse-window"],
    },
  });
  if (process.platform !== "darwin") win.removeMenu();
  textMenu.attach(win);
  win.on("page-title-updated", (event) => event.preventDefault());
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("will-navigate", (event, target) => { if (target !== url) event.preventDefault(); });
  wc.on("will-redirect", (event, target) => { if (target !== url) event.preventDefault(); });
  wc.once("render-process-gone", () => { if (!win.isDestroyed()) win.destroy(); });
  const ready = win.loadURL(url).then(() => { if (saved?.maximized === true && !win.isDestroyed()) win.maximize(); });
  return { win, ready, url };
}

module.exports = { openBrowseWindow };
