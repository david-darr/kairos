// Native menus belong to the trusted Browse chrome. They stay above a
// WebContentsView without interrupting the site shown beneath them.
const { Menu } = require("electron");

function entries(browse, kind, id) {
  if (kind === "tab") {
    const tab = browse.tabs.list().tabs.find((item) => item.id === id);
    if (!tab) return [];
    return [
      ["pin", tab.pinned ? "Unpin Tab" : "Pin Tab"],
      ...(tab.url ? [["mute", tab.muted ? "Unmute Tab" : "Mute Tab"], ["duplicate", "Duplicate Tab"], ["site", "Site Info"]] : []),
      ["move", "Move Tab to New Window"],
      null, ["close", "Close Tab"],
    ];
  }

  if (kind === "pin" && browse.store.pinned().some((pin) => pin.id === id)) {
    return [["open", "Open"], ["open-tab", "Open in New Tab"], ["organize", "Move to Folder"], null, ["unpin", "Unpin Site"]];
  }

  if (kind === "folder" && browse.store.folders().some((folder) => folder.id === id)) {
    return [["toggle", "Expand or Collapse Folder"], ["edit", "Edit Folder"]];
  }

  if (kind === "sidebar") {
    return [["new-tab", "New Tab"], ["new-window", "New Window"], ["reopen", "Reopen Closed Tab"],
      null, ["folder", "New Pinned Folder"], ["history", "History"], ["downloads", "Downloads"], ["settings", "Browser Settings"]];
  }
  return [];
}

function popupBrowseMenu(browse, kind, id) {
  const win = browse.window();
  const options = entries(browse, kind, id);
  if (!options.length || !win || win.isDestroyed()) return null;

  return new Promise((resolve, reject) => {
    const finish = (action) => {
      win.removeListener("closed", closed);
      resolve(action);
    };
    const closed = () => finish(null);
    const menu = Menu.buildFromTemplate(options.map((item) => item
      ? { label: item[1], click: () => finish(item[0]) }
      : { type: "separator" }));
    win.once("closed", closed);
    try {
      menu.popup({ window: win, callback: () => setImmediate(closed) });
    } catch (error) {
      win.removeListener("closed", closed);
      reject(error);
    }
  });
}

module.exports = { popupBrowseMenu };
