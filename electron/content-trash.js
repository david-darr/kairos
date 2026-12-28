"use strict";
// Deleting, restoring and purging characters and styles in Studio > Content (Delete Characters and Styles, 2026-11-15).
// The Studio card only asks the backend for a one-time code (POST /api/content-trash/ask). This module, in the desktop
// shell's main process, reads what the code is for from the backend (never from the page), shows its own native prompt
// naming the item, and sends the code with the per-launch desktop secret the page never sees, like electron/exact-choice.js.
// Only the app window's own top frame may ask: never a webview, the side browser, Browse or a frame inside the app.

const ACTIONS = new Set(["delete", "restore", "purge", "switch", "forever"]);

function valid(request) {
  return !!request && typeof request === "object" && typeof request.nonce === "string"
    && request.nonce.length >= 20 && request.nonce.length <= 80 && /^[A-Za-z0-9_-]+$/.test(request.nonce);
}

// The shell's own words, filled only with what the backend says the code is for.
function promptFor(described) {
  const name = String(described.name || "").slice(0, 80);
  // A chat in Recently deleted (2026-12-06): only Delete forever is asked here; moving a chat to the trash and
  // restoring it need no prompt.
  if (described.kind === "chat") {
    const more = Number.isInteger(described.count) && described.count > 1 ? described.count - 1 : 0;
    return { type: "warning", buttons: ["Cancel", "Delete forever"], defaultId: 0, cancelId: 0, noLink: true, title: "Delete chat forever",
      message: `Delete the chat "${name}" forever?`,
      detail: (more ? `Its messages and everything it kept are removed now, and ${more === 1 ? "1 other chat that was" : `${more} other chats that were`} deleted along with it. `
        : "Its messages and everything it kept are removed now. ") + "This cannot be undone." };
  }
  // A make or a design from Library > Makes (Makes unit D, 2026-11-30): deleted, restored, or (2026-12-02) deleted
  // forever from Recently deleted by its owner. The batch "Remove expired now" stays Studio's.
  if (described.kind === "make" || described.kind === "design") {
    const thing = described.kind === "make" ? "make" : "design";
    if (described.action === "forever") {
      return { type: "warning", buttons: ["Cancel", "Delete forever"], defaultId: 0, cancelId: 0, noLink: true, title: `Delete ${thing} forever`,
        message: `Delete the ${thing} "${name}" forever?`,
        detail: thing === "make"
          ? "Every version, its saved data and its pictures are removed now. This cannot be undone."
          : "Every board, version and picture is removed now. This cannot be undone." };
    }
    return { type: "warning", buttons: ["Cancel", "Delete"], defaultId: 0, cancelId: 0, noLink: true, title: `Delete ${thing}`,
      message: `Delete the ${thing} "${name}"?`,
      detail: "It moves to Recently deleted in Library > Makes. You can restore it there for 30 days; after that it is removed for good." };
  }
  // A Studio channel (host feature studio_channel_delete): Kairos forgets it; the channel on the platform stays.
  if (described.kind === "channel") {
    const forever = described.action === "forever";
    return { type: "warning", buttons: ["Cancel", forever ? "Delete forever" : "Delete"], defaultId: 0, cancelId: 0, noLink: true,
      title: forever ? "Delete channel forever" : "Delete channel", message: `Delete the channel "${name}"${forever ? " forever" : ""}?`,
      detail: forever ? "Its posts, their numbers and its sign-in in Kairos are removed now. The channel itself and your video files stay. This cannot be undone."
        : "The team stops working on it, and its posts and numbers go with it. The channel itself stays on its platform. "
          + "It moves to Recently deleted in Studio > Content. You can restore it there for 30 days; after that it is removed for good." };
  }
  const what = described.kind === "character" ? "character" : "style";
  // Delete forever in Studio's Recently deleted (host feature studio_delete_forever).
  if (described.action === "forever") {
    return { type: "warning", buttons: ["Cancel", "Delete forever"], defaultId: 0, cancelId: 0, noLink: true, title: `Delete ${what} forever`,
      message: `Delete the ${what} "${name}" forever?`,
      detail: "Every version and its pictures are removed now. Posted posts and rendered videos keep their files. This cannot be undone." };
  }
  if (described.action === "purge") {
    return { type: "warning", buttons: ["Cancel", "Remove for good"], defaultId: 0, cancelId: 0, noLink: true, title: "Recently deleted",
      message: "Remove the expired items for good?",
      detail: "Only characters, styles and channels that have been in Recently deleted for 30 days or more go. This cannot be undone." };
  }
  const later = "It moves to Recently deleted in Studio > Content. You can restore it there for 30 days; after that it is removed for good.";
  if (described.action === "switch") {
    const to = String(described.to_name || "").slice(0, 80);
    return { type: "warning", buttons: ["Cancel", "Switch and delete"], defaultId: 0, cancelId: 0, noLink: true, title: "Delete style",
      message: `Switch everything that uses the style "${name}" to "${to}", then delete "${name}"?`,
      detail: `Channels, posts not posted yet, planned ports and unrendered videos change to "${to}". Posted posts and rendered videos keep theirs. ${later}` };
  }
  return { type: "warning", buttons: ["Cancel", "Delete"], defaultId: 0, cancelId: 0, noLink: true, title: `Delete ${what}`,
    message: `Delete the ${what} "${name}"?`, detail: later };
}

async function post(fetch, url, secret, body) {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Kairos-Desktop": secret }, body: JSON.stringify(body) });
  let data = null;
  try { data = await response.json(); } catch { /* no body */ }
  return { ok: response.ok, data };
}

function messageOf(data) {
  const detail = data && data.detail;
  if (typeof detail === "string" && detail) return detail;
  if (detail && typeof detail.message === "string") return detail.message;
  return "That did not work.";
}

function createAct({ dialog, fetch, backendUrl, secret, parent }) {
  return async function act(request) {
    if (!secret) return { ok: false, message: "This copy of Kairos cannot do that. Use the Kairos desktop app." };
    if (!valid(request)) return { ok: false, message: "That request is not valid." };
    const nonce = request.nonce;
    try {
      const described = await post(fetch, `${backendUrl}/api/content-trash/internal/describe`, secret, { nonce });
      if (!described.ok || !described.data || !ACTIONS.has(described.data.action)) return { ok: false, message: messageOf(described.data) };
      if (described.data.action !== "restore") {
        const answer = await dialog.showMessageBox(parent?.() || undefined, promptFor(described.data));
        if (!answer || answer.response !== 1) return { ok: false, cancelled: true, message: "Nothing was changed." };
      }
      const done = await post(fetch, `${backendUrl}/api/content-trash/internal/act`, secret, { nonce });
      if (!done.ok) return { ok: false, message: messageOf(done.data), uses: done.data?.detail?.uses || null };
      return { ok: true, result: done.data };
    } catch (error) {
      return { ok: false, message: error?.message || "That did not work." };
    }
  };
}

function install({ ipcMain, dialog, BrowserWindow, backendUrl, secret, fromAppTopFrame, fetch: fetcher = globalThis.fetch }) {
  const act = createAct({ dialog, fetch: fetcher, backendUrl, secret, parent: () => BrowserWindow?.getFocusedWindow?.() });
  ipcMain.handle("content-trash:act", (event, request) => (fromAppTopFrame(event) ? act(request) : { ok: false, message: "Not allowed." }));
  return { act };
}

module.exports = { createAct, install, valid, promptFor };
