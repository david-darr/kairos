import { mountSheetSurface, slideSheetAway } from './mobileSheet.js';
import { createMascot } from './mascot.js';
// Thin fetch wrapper — every view module goes through this rather than
// calling fetch() directly, matching Odysseus's own shared-request-helper
// pattern (see specs/frontend.md's appConfig.js).

// Identical GETs started within SHARE_MS of each other share one network request
// (each caller reads its own clone). Any write clears the share, before it is sent
// and after it settles, so a read that follows a write always reaches the server.
// Requests with a signal, a custom cache mode or custom headers are never shared.
const SHARE_MS = 1000;
const sharedReads = new Map();
const recentReads = new Map();
const RECENT_MS = 30000;
const warmed = new Map();
let warmMark = 0;   // moves with every write: an answer asked for before it is not kept

function sharedGet(path, options) {
  let entry = sharedReads.get(path);
  if (!entry) {
    entry = fetch(path, { headers: { "Content-Type": "application/json" }, ...options });
    sharedReads.set(path, entry);
    const forget = () => { if (sharedReads.get(path) === entry) sharedReads.delete(path); };
    entry.then(() => setTimeout(forget, SHARE_MS), forget);
  }
  return entry.then(res => (typeof res.clone === "function" ? res.clone() : res));
}

// A "something changed" event means the server's answer may differ, so the share is dropped
// (this listener is registered first, so it runs before the views' own refresh handlers).
for (const name of typeof document === "undefined" ? [] : ["jarvis:agents-changed", "jarvis:tabs-changed", "kairos:models-changed", "kairos:addons-changed", "kairos:design-changed", "kairos:forge-apps", "kairos:forge-projects", "kairos:turn-state", "kairos:chat-trash", "kairos:chat-archive"]) {
  document.addEventListener(name, () => clearSharedReads());
}

// A page about to open (app.js tabFade): what it reads is asked for while the old page still shows, and the page then has
// its answers at once instead of drawing empty first. An answer waits WARM_MS for its page and no longer, and every write
// or change event drops it, as with the share above. `traceReads` notes what a page asks for, for the next time.
const WARM_MS = 1500;
function warmHit(path) {
  const hit = warmed.get(path);
  if (!hit) return null;
  if (Date.now() - hit.at < WARM_MS) return hit;
  warmed.delete(path);
  return null;
}
// What no page came for is let go with the next answer kept: a read-ahead chat is a whole conversation.
function keepWarm(path, value) {
  const now = Date.now();
  for (const [key, { at }] of warmed) if (now - at >= WARM_MS) warmed.delete(key);
  warmed.set(path, { at: now, value });
}
export function warmReads(paths) {
  return Promise.all([...paths].map(path => {
    if (warmHit(path)) return null;
    const kept = recentReads.get(path);
    if (kept && Date.now() - kept.at < RECENT_MS - WARM_MS) return null;
    const mark = warmMark;
    return api(path, { toast: false }).then(value => { if (mark === warmMark && value && typeof value === "object" && !(value instanceof Response)) keepWarm(path, value); }, () => {});
  }));
}
// Whether a read is answered in this very moment, from what is kept here.
export const atHand = path => !!warmHit(path) || Date.now() - (recentReads.get(path)?.at ?? 0) < RECENT_MS;
export const warmValue = path => warmHit(path)?.value ?? null;
let tracing = null;
export function traceReads() {
  const seen = tracing = new Set();
  return () => { if (tracing === seen) tracing = null; return seen; };
}

// For writes that bypass api() (the live chat send) and for turn completion.
export function clearSharedReads() { sharedReads.clear(); recentReads.clear(); warmed.clear(); warmMark += 1; }

// A slow-changing JSON GET (the signed-in user, the connection and project lists) reused for 30 s,
// so reopening Chats or Home does not ask again. Any write, change event or finished turn drops it.
export async function apiRecent(path, options = {}) {
  tracing?.add(path);   // kept here now, asked for again when a page opens after that
  const hit = recentReads.get(path);
  if (hit && Date.now() - hit.at < RECENT_MS) return structuredClone(hit.value);
  const value = await api(path, options);
  if (value && typeof value === "object" && !(value instanceof Response)) recentReads.set(path, { at: Date.now(), value: structuredClone(value) });
  return value;
}

// Signed out mid-use (the session ended or the account was removed): say so once a minute at most.
// Never reload on its own, which would throw away what someone is typing; the next load signs in again.
let recovering = false, lastSignedOutNotice = 0;
// The sign-in card (auth.js) stands over the page, or the page is only starting and the card is on its way: one signs in there.
function signingIn() {
  const over = document.querySelector("#onboarding-overlay:not(.hidden)");
  return !!over && (!over.childElementCount || !!over.querySelector(".welcome-auth-card"));
}
async function recoverSignIn() {
  if (recovering || Date.now() - lastSignedOutNotice < 60000) return;
  recovering = true;
  try {
    const status = await fetch("/api/auth/status").then(r => r.json()).catch(() => null);
    if (!status || !status.auth_enabled || status.username || signingIn()) return;
    lastSignedOutNotice = Date.now();
    toast("You were signed out. Reload Kairos to sign in again.", "error");
    document.dispatchEvent(new CustomEvent("kairos:signed-out"));
  } finally { recovering = false; }
}

// One prompt for every Forge request that finds Forge locked at the same moment, only while Forge is open (a
// background call elsewhere never asks), and after a Cancel not again until the person's next click (so Forge's
// own polling never nags, while "Open Home again to retry" still asks).
let forgeUnlocking = null;
let forgeDeclined = false;
export function unlockForge() {
  if (forgeDeclined) return Promise.resolve(false);
  forgeUnlocking ||= (async () => {
    try {
      const { requestRecentAuth } = await import("./recentAuth.js");
      const proof = await requestRecentAuth("Confirm it's you to use Forge here");
      if (!proof) {
        forgeDeclined = true;
        const again = event => {
          if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
          forgeDeclined = false;
          document.removeEventListener("pointerdown", again, true);
          document.removeEventListener("keydown", again, true);
        };
        document.addEventListener("pointerdown", again, true);
        document.addEventListener("keydown", again, true);
        return false;
      }
      await api("/api/forge/remote-unlock", { method: "POST", headers: { "Content-Type": "application/json", ...proof } });
      // Anything that gave up while Forge was locked (the rail's "Projects could not load") reads again.
      document.dispatchEvent(new CustomEvent("kairos:forge-unlocked"));
      return true;
    } catch (_) {
      return false;
    } finally {
      setTimeout(() => { forgeUnlocking = null; }, 0);
    }
  })();
  return forgeUnlocking;
}

export async function api(path, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const shareable = method === "GET" && typeof path === "string" && !options.signal && !options.cache && !options.headers;
  if (method !== "GET") clearSharedReads();
  // A read that can be stopped (options.signal) is not shared, but its answer can be here already.
  if (shareable || (method === "GET" && typeof path === "string" && options.signal && !options.signal.aborted && !options.cache && !options.headers)) {
    tracing?.add(path);
    const warm = warmHit(path);
    if (warm) return structuredClone(warm.value);
  }
  let res;
  try {
    res = shareable ? await sharedGet(path, options) : await fetch(path, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
  } finally {
    if (method !== "GET") clearSharedReads();
  }
  // Only Forge's own calls carry the header (its routes, a Forge session's turn or approval): ask only on the Forge page.
  if (res.status === 403 && res.headers.get("x-kairos-locked") === "forge" && !options.forgeRetried
      && location.pathname.startsWith("/forge")) {
    // The Forge on the public address: confirm it is you, then the same request goes again once (core/remote_tunnel.py).
    if (await unlockForge()) return api(path, { ...options, forgeRetried: true });
  }
  if (!res.ok) {
    let detail = res.statusText, said = null;
    try {
      const body = await res.json();
      detail = body.detail || detail;
    } catch (_) {}
    // A failure sent as { message, state, action } (Studio's product states, core/studio_states.py) reads as its message;
    // the caller finds the rest in error.detail.
    if (detail && typeof detail.message === "string") { said = detail; detail = detail.message; }
    // Auto-toast failed mutations only (David's ask 2026-09-02: background/
    // action failures were invisible). GETs stay silent on purpose — views
    // handle their own empty/fallback states (Home alone fires 7 GETs with
    // intentional .catch(() => []) fallbacks; toasting those would spam 7
    // error toasts the moment the backend hiccups).
    // `toast: false` is for callers that show the failure themselves (e.g. the
    // Forge editor's save-conflict dialog), so it doesn't appear twice.
    // Signed-out (the session ended or the account was removed): sign in again, once, never in a loop.
    if (res.status === 401 && !String(path).startsWith("/api/auth/")) recoverSignIn();
    // A 403 on a read stays quiet (the view shows its own fallback); a refused write says why in plain words.
    if (res.status === 403 && (!detail || detail === "Forbidden")) detail = "Your account can't do that. Ask an admin of this Kairos.";
    if (method !== "GET" && options.toast !== false) toast(`${detail}`, "error");
    throw Object.assign(new Error(`${res.status}: ${detail}`), said ? { detail: said } : {});
  }
  if (res.status === 204) return null;
  const contentType = res.headers.get("content-type") || "";
  // `raw: true` is for a file to save: its bytes as they were sent, also when the file is JSON.
  if (contentType.includes("application/json") && !options.raw) return res.json();
  return res;
}

// -- toast notifications (David's ask 2026-09-02, proper-user-ready-app
// polish) — small glass slide-up cards, bottom-right, auto-dismissing.
// Views can call toast() directly for high-value confirmations; api()
// above fires the error variant automatically on any failed mutation.
const TOAST_MS = 4200;

export function toast(message, type = "info") {
  let host = document.getElementById("toast-host");
  if (!host) {
    host = el("div", { id: "toast-host" });
    document.body.appendChild(host);
  }
  const node = el("div", { class: `toast ${type}`, text: message });
  host.appendChild(node);
  // Force a layout so the transition actually animates from the initial state.
  node.getBoundingClientRect();
  node.classList.add("show");
  const dismiss = () => {
    node.classList.remove("show");
    node.addEventListener("transitionend", () => node.remove(), { once: true });
    // Fallback removal in case transitionend never fires (display:none tab).
    setTimeout(() => node.remove(), 600);
  };
  const timer = setTimeout(dismiss, TOAST_MS);
  node.addEventListener("click", () => { clearTimeout(timer); dismiss(); });
  return node;
}

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "text") node.textContent = value;
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
    else if (typeof value === "boolean") {
      // Found live 2026-09-10: boolean HTML attributes (disabled, checked,
      // required, ...) are governed by the attribute's PRESENCE, not its
      // string content -- setAttribute("disabled", false) still writes
      // disabled="false", which every browser treats as disabled. That
      // silently made `disabled: !allReady`-style props permanently true
      // regardless of the actual condition (Settings > Connections > Remote access'
      // "Turn on remote access" button, found stuck grayed-out on a fully
      // ready install; cookbook.js's "Use in Chat" button has the same
      // pattern and was very likely broken the same way, just unnoticed).
      // Assign the real IDL property when one exists on the node (the
      // normal case for every genuine boolean attribute -- correctly
      // coerces true/false), otherwise fall back to real presence/absence.
      if (key in node) node[key] = value;
      else if (value) node.setAttribute(key, "");
      else node.removeAttribute(key);
    }
    else node.setAttribute(key, value);
  }
  for (const child of [].concat(children)) {
    if (child) node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

// -- confirm dialog (David's ask 2026-09-03) ------------------------------
// Every destructive action in the app used to fire immediately on a single
// click with no undo — deleting a note, an email account, a document, a
// skill, a calendar event, or an entire chat conversation. This is the one
// shared gate for all of them. Returns a Promise<boolean>; resolves false
// on cancel, backdrop click, or Escape.
//
// Deliberately built on the same .modal-backdrop/.modal-panel primitives as
// the workspace picker and Calendar's archive rather than window.confirm() —
// a native confirm is unstyleable OS chrome that breaks the glass look, the
// same reason customSelect() exists (see its comment above).
const panelDialogs = [];
let dialogId = 0;
// Only phone Forge sheets that stay open under a nested approval host it; other sheets close on their action.
const FORGE_SHEET = 'dialog[open]:has(.mf-tool, .mf-commit, .mf-overview, .mf-projects, .mf-workspace-options, .mf-session-actions)';

// One lifecycle for panel dialogs, including nested destructive confirmations.
// A group replaces its previous panel; confirmations can sit above that panel.
// Library Redesign, phase 1 (2026-12-10): `describe: true` makes the body the dialog's description
// (aria-describedby), for a confirm or a short sheet whose body is one message.
export function openPanelDialog({ title, body, footer, wide = false, className = "", group = null,
  opener = document.activeElement, owner = null, onClose, initialFocus, describe = false }) {
  // A phone session menu restores its original action before invoking it.
  // Return to the visible menu trigger when that action lives in a parked pane.
  if (opener?.getClientRects && !opener.getClientRects().length) opener = document.querySelector('.mf-session-header [aria-label="Session actions"]') || opener;
  const previous = group && panelDialogs.find(dialog => dialog.group === group);
  if (previous) {
    previous.close();
    if (!opener?.isConnected) opener = previous.opener;
  }
  closeOptionMenu();
  const controller = new AbortController();
  const titleId = `panel-dialog-${++dialogId}`;
  const closeButton = el("button", { type: "button", class: "modal-close-btn", "aria-label": "Close", text: "×" });
  const panel = el("div", { class: `glass modal-panel panel-dialog${wide ? " panel-dialog-wide" : ""}${className ? ` ${className}` : ""}`,
    role: "dialog", "aria-modal": "true", "aria-labelledby": titleId, tabindex: "-1" }, [
    el("h4", { class: "modal-header" }, [el("span", { id: titleId, text: title }), closeButton]),
    el("div", { class: "modal-body", id: `${titleId}-body` }, [body]),
    footer ? el("div", { class: "modal-footer" }, [footer]) : null,
  ]);
  if (describe) panel.setAttribute("aria-describedby", `${titleId}-body`);
  const backdrop = el("div", { class: "modal-backdrop" }, [panel]);
  let closed = false;
  const controls = () => [...panel.querySelectorAll('button, input, textarea, select, a[href], summary, [tabindex]')]
    .filter(node => !node.disabled && !node.inert && node.tabIndex >= 0 && node.getClientRects().length);
  const focus = () => (initialFocus?.isConnected ? initialFocus : controls()[0] || panel).focus();
  const close = () => {
    if (closed) return;
    closed = true;
    if (top()) closeOptionMenu();
    controller.abort();
    observer?.disconnect();
    disposeSheet();
    document.removeEventListener("keydown", keydown);
    document.removeEventListener("focusin", focusin);
    backdrop.remove();
    panelDialogs.splice(panelDialogs.indexOf(dialog), 1);
    if (!panelDialogs.length) document.documentElement.classList.remove("panel-dialog-open");
    onClose?.();
    if (opener?.isConnected) opener.focus();
  };
  // On a phone the close button, Escape and a tap outside slide the sheet down first.
  const dismiss = () => slideSheetAway(panel) || close();
  const top = () => panelDialogs.at(-1) === dialog;
  const keydown = event => {
    if (!top()) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); dismiss(); }
    else if (event.key === "Tab") {
      const list = controls(), at = list.indexOf(document.activeElement);
      if (!list.length || (event.shiftKey ? at <= 0 : at === -1 || at === list.length - 1)) {
        event.preventDefault(); (event.shiftKey ? list.at(-1) : list[0] || panel)?.focus();
      }
    }
  };
  const focusin = event => { if (top() && !panel.contains(event.target) && !event.target.closest(".custom-select-menu")) focus(); };
  owner ||= opener?.closest?.(".panel-dialog") || opener?.closest?.(FORGE_SHEET) || null;
  const observer = owner ? new MutationObserver(() => { if (!owner.isConnected || !panel.isConnected) close(); }) : null;
  const dialog = { panel, backdrop, close, opener, group, signal: controller.signal };
  const disposeSheet = mountSheetSurface(panel, close);
  panelDialogs.push(dialog);
  opener?.setAttribute?.("aria-haspopup", "dialog");
  closeButton.addEventListener("click", dismiss, { signal: controller.signal });
  backdrop.addEventListener("click", event => { if (event.target === backdrop && top()) dismiss(); }, { signal: controller.signal });
  document.addEventListener("keydown", keydown);
  document.addEventListener("focusin", focusin);
  document.documentElement.classList.add("panel-dialog-open");
  // A permission or confirmation launched from a native phone sheet must
  // share its top layer, just like the option menus below.
  (opener?.closest?.(FORGE_SHEET) || owner?.closest?.(FORGE_SHEET) || document.body).append(backdrop);
  observer?.observe(document.body, { childList: true, subtree: true });
  focus();
  return dialog;
}

// `onConfirm` (optional, may be async): runs before the dialog closes. While it runs the confirm button
// shows busy and both buttons wait; if it throws, the dialog stays open so the person can try again or cancel.
export function confirmDialog({ title, message, confirmLabel = "Delete", cancelLabel = "Cancel", danger = true, onConfirm = null, className = "" }) {
  return new Promise((resolve) => {
    const drawn = className === "ds-confirm";   // the drawn question (css/drawn-states.css): outlined Cancel, gold yes
    const cancelBtn = el("button", { class: drawn ? "ds-btn" : "btn", type: "button", text: cancelLabel });
    const confirmBtn = el("button", { class: drawn ? "ds-btn is-gold" : danger ? "btn danger" : "btn", type: "button", text: confirmLabel });
    let settled = false, working = false;
    const finish = async (result) => {
      if (settled || working) return;
      if (result && onConfirm) {
        working = true;
        confirmBtn.setAttribute("aria-busy", "true");
        cancelBtn.disabled = true;
        try { await onConfirm(); }
        catch (error) {
          working = false;
          confirmBtn.removeAttribute("aria-busy");
          cancelBtn.disabled = false;
          toast(error?.message || "That did not work. Try again.", "error");
          return;
        }
        working = false;
      }
      settled = true;
      dialog.close();
      resolve(result);
    };
    const dialog = openPanelDialog({ title, body: el("div", { class: "muted", text: message }), describe: true,
      footer: el("div", {}, [cancelBtn, confirmBtn]), className: className ? `confirm-panel ${className}` : "confirm-panel", initialFocus: confirmBtn,
      onClose: () => { if (!settled) { settled = true; resolve(false); } } });
    // Enter confirms, except on another focused button: Enter on Cancel cancels.
    dialog.panel.addEventListener("keydown", event => {
      if (event.key !== "Enter" || (event.target instanceof HTMLButtonElement && event.target !== confirmBtn)) return;
      event.preventDefault(); finish(true);
    }, { signal: dialog.signal });
    cancelBtn.addEventListener("click", () => finish(false));
    confirmBtn.addEventListener("click", () => finish(true));
  });
}

// -- row action icon button ------------------------------------------------
// Replaces the repeated full-text "Delete"/"Remove" buttons that used to sit
// in every list row (David's ask 2026-09-03). Same hover-reveal idea chat.js
// already used for .msg-actions, generalized: the row gets .has-row-actions,
// the buttons fade in on hover/focus-within so a list reads as content
// first, controls second.
export function iconButton(iconSvg, title, onclick, { danger = false } = {}) {
  const btn = el("button", {
    type: "button",
    class: "row-action-btn" + (danger ? " danger" : ""),
    title,
    "aria-label": title,
    onclick,
  });
  btn.insertAdjacentHTML("beforeend", iconSvg);
  return btn;
}

// -- empty state -----------------------------------------------------------
// Bare "Nothing here yet." sentences replaced with a real icon + hint, and
// optionally a primary action so an empty list is a starting point rather
// than a dead end (David's ask 2026-09-03).
// A model provider's logo (static/img/model-marks/, LobeHub, MIT), or null when
// core/model_marks.py found none and the caller keeps its generic icon. Drawn as a
// mask in the current text colour, so it follows the theme; `mark` only ever comes
// from the server's fixed list, and is checked here anyway before it reaches a URL.
export function modelMark(mark, label = "") {
  if (!mark || !/^[a-z0-9-]+$/.test(mark)) return null;
  const node = el("span", { class: "model-mark", role: "img", "aria-label": label || mark });
  node.style.setProperty("--mark", `url('/static/img/model-marks/${mark}.svg')`);
  return node;
}

// `mascot`: Kairos above the title, idle or sleeping (Kairos Mascot build
// spec, 2026-10-22); the icon stays as the fallback when the mascot is off.
export function emptyState({ icon, title, hint, actionLabel, onAction, mascot = "idle" }) {
  const node = el("div", { class: "empty-state empty-state-rich" });
  if (mascot) node.appendChild(el("div", { class: "empty-state-mascot" }, [createMascot({ state: mascot, size: 84 })]));
  if (icon) {
    const iconHost = el("div", { class: "empty-state-icon" });
    iconHost.insertAdjacentHTML("beforeend", icon);
    node.appendChild(iconHost);
  }
  node.appendChild(el("div", { class: "empty-state-title", text: title }));
  if (hint) node.appendChild(el("div", { class: "empty-state-hint", text: hint }));
  if (actionLabel && onAction) {
    node.appendChild(el("button", { class: "btn", style: "margin-top:14px;", text: actionLabel, onclick: onAction }));
  }
  return node;
}

// One option menu for every dropdown in the app: customSelect()'s, and every
// native <select>'s (useAppMenusForSelects below). A native <select>'s open
// list is drawn by the operating system, which CSS can't restyle (David,
// 2026-09-01 and 2026-10-07: a plain white Windows list), so the list is a
// real styled node instead. It lives on <body> with `fixed` coordinates from
// the control's rect, so no ancestor's stacking context or overflow can clip
// it, and it exists only while open.
let openMenu = null;

export function closeOptionMenu() {
  if (!openMenu) return;
  const { menu, cleanup } = openMenu;
  openMenu = null;
  cleanup();
  menu.remove();
}

// items: [{ value, text, selected, disabled, icon, description } | { heading }]
// Library Redesign, phase 1 (2026-12-10): `icon` (an SVG string from icons.js, or a node) leads a row,
// `description` adds a quieter second line, and options.check draws a check mark beside the picked row.
// Typing letters moves to the next row that starts with them; Home and End go to the first and last.
// options.className adds a look to the list (the Library's "kc-select-menu").
let optionMenuId = 0;
export function openOptionMenu(anchor, items, onPick, { check = false, className = "" } = {}) {
  closeOptionMenu();
  const menuId = `option-menu-${++optionMenuId}`;
  const menu = el("div", { class: "custom-select-menu" + (check ? " has-check" : "") + (className ? ` ${className}` : ""), role: "listbox", id: menuId });
  const labelled = anchor.getAttribute?.("aria-label") || anchor.closest?.("[aria-label]")?.getAttribute("aria-label");
  if (labelled) menu.setAttribute("aria-label", labelled);
  let group = null;
  for (const item of items) {
    if (item.heading !== undefined) {
      const headingId = `${menuId}-h${menu.children.length}`;
      group = el("div", { role: "group", "aria-labelledby": headingId, class: "custom-select-group" }, [
        el("div", { class: "custom-select-heading", id: headingId, role: "presentation", text: item.heading })]);
      menu.append(group);
      continue;
    }
    const rich = item.icon || item.description || check;
    const row = el("button", {
      type: "button", role: "option", "aria-selected": String(!!item.selected),
      class: "custom-select-item" + (item.selected ? " active" : "") + (item.disabled ? " disabled" : "") + (rich ? " has-parts" : ""),
    });
    if (!rich) row.textContent = item.text;
    else {
      if (item.icon) {
        const icon = el("span", { class: "custom-select-icon", "aria-hidden": "true" });
        if (typeof item.icon === "string") icon.insertAdjacentHTML("beforeend", item.icon); else icon.append(item.icon);
        row.append(icon);
      }
      row.append(el("span", { class: "custom-select-text" }, [
        el("span", { class: "custom-select-name", text: item.text }),
        item.description ? el("span", { class: "custom-select-description", text: item.description }) : null,
      ]));
      if (check) row.append(el("span", { class: "custom-select-check", "aria-hidden": "true" }));
    }
    row.dataset.typeahead = String(item.text || "").trim().toLowerCase();
    if (item.disabled) { row.disabled = true; row.setAttribute("aria-disabled", "true"); }
    // Focus goes back to the control without a keyboard ring after a click.
    else row.addEventListener("click", (e) => { e.stopPropagation(); closeOptionMenu(); anchor.focus?.({ focusVisible: false }); onPick(item.value); });
    (group || menu).append(row);
  }
  anchor.setAttribute?.("aria-controls", menuId);
  anchor.setAttribute?.("aria-expanded", "true");
  // A modal <dialog> sits in the browser's top layer, above everything on
  // <body> whatever the z-index, so a menu for a control inside one lives in
  // that dialog (still `fixed`, so its overflow cannot clip it).
  (anchor.closest?.("dialog[open]") || document.body).append(menu);

  // Below the control, or above it when there is more room there, never
  // taller than the space on that side (2026-10-05: a long list near the
  // bottom of Settings ran off the window). From the chat composer it opens
  // above the whole composer, like its other menus. Forge Home's composer
  // sits near the top, so its pickers open below the whole box instead.
  const GAP = 6, MARGIN = 12, MAX = 260;
  // 2026-10-15: floating-menu selects use their own anchor so the list
  // cannot cover the control and swallow the opening mouseup.
  const composerNode = anchor.closest(".overflow-menu") ? null : anchor.closest(".chat-input-bar");
  // The phone Forge composer sits at the bottom of the screen, so its pickers open above it.
  const belowComposer = composerNode?.classList.contains("forge-composer") && !composerNode.closest(".mf-project");
  // A short window may leave no usable list below the Home composer.
  // Scroll the composer into view first, keeping the list below it.
  const scrolled = new Map();
  if (belowComposer && window.innerHeight - composerNode.getBoundingClientRect().bottom - GAP - MARGIN < 120) {
    composerNode.scrollIntoView({ block: 'start', behavior: 'instant' });
    for (let node = composerNode.parentElement; node; node = node.parentElement) scrolled.set(node, { top: node.scrollTop, left: node.scrollLeft });
  }
  const rect = anchor.getBoundingClientRect();
  const composer = composerNode?.getBoundingClientRect();
  const top = composer ? composer.top - 2 : rect.top;
  const bottom = belowComposer ? composer.bottom : rect.bottom;
  const below = window.innerHeight - bottom - GAP - MARGIN;
  const above = top - GAP - MARGIN;
  const up = belowComposer ? false : composer ? true : below < Math.min(MAX, menu.scrollHeight) && above > below;
  menu.style.maxHeight = `${Math.max(0, Math.min(MAX, up ? above : below))}px`;
  const width = Math.min(Math.max(rect.width, 160), Math.max(0, window.innerWidth - 2 * MARGIN));
  menu.style.width = `${width}px`;
  menu.style.left = `${Math.max(MARGIN, Math.min(rect.left, window.innerWidth - width - MARGIN))}px`;
  menu.style.top = up ? "" : `${Math.min(bottom + GAP, window.innerHeight - MARGIN)}px`;
  menu.style.bottom = up ? `${window.innerHeight - top + GAP}px` : "";
  (menu.querySelector(".custom-select-item.active") || menu.querySelector(".custom-select-item:not(.disabled)"))?.scrollIntoView({ block: "nearest" });

  const rows = () => [...menu.querySelectorAll(".custom-select-item:not(.disabled)")];
  let typed = "", typedAt = 0;
  const onKey = (e) => {
    // Capture phase, so Escape closes this menu and not also the Settings
    // window or dialog behind it.
    if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); closeOptionMenu(); anchor.focus?.(); return; }
    if (e.key === "Tab") { closeOptionMenu(); return; }
    const list = rows();
    if (!list.length) return;
    const at = list.indexOf(document.activeElement);
    const start = at < 0 ? list.findIndex((r) => r.classList.contains("active")) : at;
    let next;
    if (e.key === "ArrowDown") next = Math.min(list.length - 1, start + 1);
    else if (e.key === "ArrowUp") next = Math.max(0, start < 0 ? 0 : start - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = list.length - 1;
    else if (e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Type-ahead: letters typed within a second build a prefix; a single letter cycles through matches.
      const now = Date.now();
      typed = now - typedAt > 1000 ? e.key.toLowerCase() : typed + e.key.toLowerCase();
      typedAt = now;
      const from = typed.length === 1 ? start + 1 : Math.max(0, start);
      next = -1;
      for (let i = 0; i < list.length; i += 1) {
        const index = (from + i) % list.length;
        if (list[index].dataset.typeahead.startsWith(typed)) { next = index; break; }
      }
      if (next < 0) return;
    } else return;
    e.preventDefault(); e.stopImmediatePropagation();
    list[next].focus();
  };
  const onClick = (e) => { if (!menu.contains(e.target) && !anchor.contains(e.target)) closeOptionMenu(); };
  // Scrolling the page moves the control out from under a fixed menu, so it
  // closes, but not when the scroll is the menu's own list (2026-10-05: the
  // 18-platform list in Settings closed the moment it was scrolled).
  const onScroll = (e) => {
    if (menu.contains(e.target)) return;
    // Only a scroll that moves the control counts: a row beside it scrolling sideways (the Makes tabs) leaves it where it is.
    if (e.target !== document && typeof e.target?.contains === 'function' && !e.target.contains(anchor)) return;
    // The programmatic scroll's event arrives after the menu is mounted.
    const position = scrolled.get(e.target);
    if (position && position.top === e.target.scrollTop && position.left === e.target.scrollLeft) return;
    closeOptionMenu();
  };
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("click", onClick, true);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", closeOptionMenu);
  openMenu = { menu, anchor, cleanup: () => {
    anchor.setAttribute?.("aria-expanded", "false");
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("click", onClick, true);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", closeOptionMenu);
  } };
  return menu;
}

const isOpenFor = (anchor) => openMenu?.anchor === anchor;

// Every native <select> opens the app's menu instead of the system's list.
// The <select> stays the real control: its look, value, form name and
// "change" events are unchanged; only the list it opens is replaced, read
// fresh from its options each time, so lists filled in later just work.
// Phones keep their own picker, which suits touch better. Called once at
// startup; it covers selects added later too, custom tabs included.
export function useAppMenusForSelects() {
  if (window.matchMedia?.("(pointer: coarse)").matches) return;
  const usable = (t) => t instanceof HTMLSelectElement && !t.multiple && t.size <= 1 && !t.disabled;
  const option = (o) => ({ value: o.value, text: o.label || o.textContent, selected: o.selected, disabled: o.disabled, hidden: o.hidden });
  const open = (select) => {
    if (isOpenFor(select)) { closeOptionMenu(); return; }
    const items = [];
    for (const child of select.children) {
      if (child instanceof HTMLOptGroupElement) items.push({ heading: child.label }, ...[...child.children].map(option));
      else if (child instanceof HTMLOptionElement) items.push(option(child));
    }
    openOptionMenu(select, items.filter((i) => !i.hidden), (value) => {
      if (select.value === value) return;
      select.value = value;
      select.dispatchEvent(new Event("input", { bubbles: true }));
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  document.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || !usable(e.target)) return;
    e.preventDefault();  // stops the system list from opening
    e.target.focus({ focusVisible: false });
    open(e.target);
  }, true);
  // The keys that would open the system list open this one; plain arrow
  // keys still step through the options in place, as before.
  document.addEventListener("keydown", (e) => {
    if (!usable(e.target)) return;
    if (e.key === "Enter" || e.key === " " || e.key === "F4" || (e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp"))) {
      e.preventDefault();
      open(e.target);
    }
  }, true);
}

// Custom dropdown, drop-in replacement for el("select", attrs, optionEls):
// reads value/text/selected/disabled off the same <option> elements callers
// already build, and exposes a compatible-enough surface (.value getter/
// setter, .disabled, real "change" events) that no call site needs a
// different shape. Its list is the shared option menu above.
// Library Redesign, phase 1 (2026-12-10): an <optgroup> becomes a heading; an option's data-icon (SVG markup
// from icons.js) and data-description become its icon and second line. attrs.check draws the check mark,
// attrs.menuClass adds a look to the list, attrs["aria-label"] names the button, and .busy shows it working.
export function customSelect(attrs = {}, optionEls = []) {
  const opts = [];
  const read = (o, heading) => ({
    value: o.getAttribute("value") ?? "",
    text: o.textContent,
    disabled: o.hasAttribute("disabled"),
    initiallySelected: o.hasAttribute("selected"),
    icon: o.dataset?.icon || "",
    description: o.dataset?.description || "",
    heading,
  });
  for (const o of [].concat(optionEls).filter(Boolean)) {
    if (o.tagName === "OPTGROUP") for (const child of o.children) opts.push(read(child, o.getAttribute("label") || ""));
    else opts.push(read(o, null));
  }
  let current = (opts.find((o) => o.initiallySelected) || opts[0] || { value: "" }).value;

  const btn = el("button", { type: "button", class: "custom-select-btn", "aria-haspopup": "listbox", "aria-expanded": "false" });
  if (attrs["aria-label"]) btn.setAttribute("aria-label", attrs["aria-label"]);
  if (attrs["aria-labelledby"]) btn.setAttribute("aria-labelledby", attrs["aria-labelledby"]);
  const icon = el("span", { class: "custom-select-icon", "aria-hidden": "true", hidden: true });
  const label = el("span", { class: "custom-select-label" });
  btn.append(icon, label);  // 2.4.0: no small dropdown arrow; the button shows its current value
  const wrap = el("div", { class: "custom-select" });
  wrap.append(btn);

  if (attrs.style) wrap.setAttribute("style", attrs.style);
  if (attrs.class) wrap.classList.add(...attrs.class.split(/\s+/));
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "style" || key === "class" || key === "disabled") continue;
    if (key.startsWith("on") && typeof value === "function") wrap.addEventListener(key.slice(2), value);
  }

  function syncLabel() {
    const match = opts.find((o) => o.value === current);
    label.textContent = match ? match.text : "";
    icon.replaceChildren();
    icon.hidden = !match?.icon;
    if (match?.icon) icon.insertAdjacentHTML("beforeend", match.icon);
  }
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (wrap.disabled || wrap.busy) return;
    if (isOpenFor(btn)) { closeOptionMenu(); return; }
    const items = [];
    let heading = null;
    for (const o of opts) {
      if (o.heading !== null && o.heading !== heading) items.push({ heading: o.heading });
      heading = o.heading;
      items.push({ value: o.value, text: o.text, disabled: o.disabled, selected: o.value === current, icon: o.icon, description: o.description });
    }
    openOptionMenu(btn, items, (value) => {
      current = value;
      syncLabel();
      wrap.dispatchEvent(new Event("change"));
    }, { check: !!attrs.check, className: attrs.menuClass || "" });
  });
  // The keys that open a listbox button: Arrow Down and Up open the list too (WAI-ARIA select-only combobox).
  btn.addEventListener("keydown", (e) => {
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || isOpenFor(btn) || wrap.disabled || wrap.busy) return;
    e.preventDefault();
    btn.click();
    const menu = openMenu?.menu;
    (menu?.querySelector(".custom-select-item.active:not(.disabled)") || menu?.querySelector(".custom-select-item:not(.disabled)"))?.focus();
  });

  Object.defineProperty(wrap, "value", {
    get() { return current; },
    set(v) { current = v; syncLabel(); },
  });
  Object.defineProperty(wrap, "disabled", {
    get() { return btn.disabled; },
    set(v) { btn.disabled = !!v; wrap.classList.toggle("disabled", !!v); },
  });
  Object.defineProperty(wrap, "busy", {
    get() { return btn.getAttribute("aria-busy") === "true"; },
    set(v) { if (v) btn.setAttribute("aria-busy", "true"); else btn.removeAttribute("aria-busy"); wrap.classList.toggle("busy", !!v); },
  });
  if (attrs.disabled) wrap.disabled = true;

  syncLabel();
  return wrap;
}
