"use strict";
// The person's choice on an exact match of a reference video (Reference Video Styles, fifth review, 2026-11-14). The
// Studio card only asks; this module, in the desktop shell's main process, shows its own native prompt (the page cannot
// draw or click it) and then sends the choice to the backend with the per-launch desktop secret the page never sees,
// like electron/bot-approvals.js. Only the app window's own top frame may ask: never a webview, the side browser, Browse
// or a frame inside the app. The backend's HTTP route refuses a desktop choice without this secret.

// Our own fixed copy, never text from the page.
const NOTICE = "Matching another creator's characters this closely can infringe their rights (copyright, and often trademark), " +
  "and takedowns, lost monetisation or claims fall on whoever publishes it. Kairos carries over no names, logos, watermarks, " +
  "channel marks or on-screen text. Whether to publish is your call.";

function valid(request) {
  return !!request && typeof request === "object" && typeof request.pack_id === "string" && /^[a-f0-9]{12}$/.test(request.pack_id)
    && Number.isInteger(request.version) && request.version >= 1 && request.version <= 10000
    && (request.choice === "exact" || request.choice === "original")
    && typeof request.nonce === "string" && request.nonce.length >= 20 && request.nonce.length <= 80;
}

function promptFor(request) {
  return {
    type: "warning", buttons: ["Cancel", "Match exactly"], defaultId: 0, cancelId: 0, noLink: true,
    title: "Exact match", message: `Make version ${request.version + 1} an exact match of the reference video?`, detail: NOTICE,
  };
}

function createChoice({ dialog, fetch, backendUrl, secret, parent }) {
  return async function choose(request) {
    if (!secret) return { ok: false, message: "This copy of Kairos cannot make that choice. Use the Kairos desktop app." };
    if (!valid(request)) return { ok: false, message: "That request is not valid." };
    try {
      if (request.choice === "exact") {
        const answer = await dialog.showMessageBox(parent?.() || undefined, promptFor(request));
        if (!answer || answer.response !== 1) return { ok: false, cancelled: true, message: "Nothing was changed." };
      }
      const response = await fetch(`${backendUrl}/api/style-packs/internal/exact-choice`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Kairos-Desktop": secret },
        body: JSON.stringify({ pack_id: request.pack_id, version: request.version, choice: request.choice, nonce: request.nonce }),
      });
      if (!response.ok) {
        let detail = "";
        try { detail = (await response.json()).detail || ""; } catch { /* no body */ }
        return { ok: false, message: typeof detail === "string" && detail ? detail : "That did not work." };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, message: error?.message || "That did not work." };
    }
  };
}

function install({ ipcMain, dialog, BrowserWindow, backendUrl, secret, fromAppTopFrame, fetch: fetcher = globalThis.fetch }) {
  const choose = createChoice({ dialog, fetch: fetcher, backendUrl, secret, parent: () => BrowserWindow?.getFocusedWindow?.() });
  ipcMain.handle("style-packs:exact-choice", (event, request) => (fromAppTopFrame(event) ? choose(request) : { ok: false, message: "Not allowed." }));
  return { choose };
}

module.exports = { createChoice, install, valid, promptFor, NOTICE };
