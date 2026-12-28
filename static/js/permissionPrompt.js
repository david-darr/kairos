// The approval prompt, shared by every feature that can ask.
//
// David's ask 2026-09-18: when something needs a permission it does not have,
// ask properly - one time, always, or reject - inside the feature that is
// asking, rather than reporting that permission is missing.
//
// Everything shown here is text. The tool name, the target and the arguments
// come from a model's request, so they are rendered as content and never as
// markup: a request cannot dress itself up as a different question, and
// nothing in it is ever executed to build this dialog.
//
// Dismissing rejects. That is deliberate - closing a question must never be
// read as agreement, and the backend denies on silence anyway.
import { showQuestionPrompt, dismissQuestionPrompt, coverQuestionPrompt } from './questionPrompt.js';
import { api, el } from "./api.js";

import { mobileOn } from './mobileShared.js';
import { mountSheetSurface } from './mobileSheet.js';
import { ICONS } from './icons.js';
import { addPrice, openMoney } from './permissionPrice.js';

// A tool a person knows by another name; its request is written in plain words too (services/settings_catalog.py in_words).
// Every other tool shows its own name, and the full request always holds the call as it was made.
const PLAIN = { change_setting: 'Setting' };
let open = null;
// Cards another card has taken the place of, the last one at the end: { id, back(), drop() }. Only those whose owner asked for it
// (`returns`): when the card in front is over, the one behind it comes back, so no question goes on waiting unseen.
const covered = [], waiting = new WeakMap();      // `waiting`: an open card -> its entry
const dropCovered = id => { for (let i = covered.length - 1; i >= 0; i--) if (covered[i].id === id) covered.splice(i, 1)[0].drop(); };
// A question stands beside a card, so it does not keep the next one behind it; and one that is over (`back` says no) is passed by.
function uncover() { while (!open && covered.length) covered.pop().back(); }
document.addEventListener('kairos:permission-closed', event => dismissPermissionPrompt(event.detail.id));

// The one-second rule (re-review R-H1) counts from when the person can actually see the card (re-review 2 R2-L1): a
// card that arrived while the window was hidden, minimised or behind another app starts its clock again when the
// window is shown or focused, so a key pressed on coming back is never read as an answer to it.
// (Restarting it on hiding too is harmless: showing again restarts it once more.)
function restartShownClock() {
  if (open?.isConnected) open.dataset.shownAt = String(Date.now());
}
document.addEventListener('visibilitychange', restartShownClock);
window.addEventListener('focus', event => { if (event.target === window) restartShownClock(); });

export function dismissPermissionPrompt(requestId = null) {
  if (requestId) dropCovered(requestId);
  dismissQuestionPrompt(requestId);
  if (requestId && open?.dataset.requestId !== requestId) return;
  if (requestId && open) open.dataset.resolved = 'true';
  open?.close();
  open = null;
}

/** The approval card on screen right now, as {id, sessionId, shownAt}, or null. A typed "yes" names this card and
 *  no other (services/chat_text_controls.py, security review H2, 2026-11-30). `shownAt` (ms) is when this card was
 *  last put on screen, or when its window was last shown or focused: a draft only binds to a card that was there
 *  before the draft began (re-review R-H1, R2-L1). */
export function visiblePermission() {
  if (!open?.isConnected || !open.open || open.dataset.answered === 'true') return null;
  return { id: open.dataset.requestId, sessionId: open.dataset.sessionId || null, shownAt: Number(open.dataset.shownAt) || 0 };
}

/**
 * Show one request and answer it.
 * @param {object} request  the payload from the server
 * @param {(answer: object) => void} [onAnswered]
 * @param {{mount?: HTMLElement, modeless?: boolean, sessionId?: string, context?: string,
 *   returns?: boolean, typed?: (text: string) => Promise<{done: boolean, line?: string}>}} [options]  defaults to the document body,
 *   so a caller does not need a view root in scope to raise a modal.
 *   `modeless` (the main chat on a wide window, 2026-11-30): the same card, but the chat behind it stays usable, so
 *   "yes" or "no" can be typed in its composer (services/chat_text_controls.py). Focus stays where the person was
 *   typing: a card that pops up never takes the keyboard, so Enter or Space can never press Allow (review H3).
 *   Escape with focus in the card, its Reject button and closing it reject; Escape in the composer does not.
 *   `sessionId` and `context` (review M3): the chat the card belongs to, named on the card ("In: <chat>").
 *   `typed` (the phone layout, whose sheet covers the composer): a box in the card for "yes" or "no", sent the
 *   same way as the composer's, naming this card.
 * A card shown while another is open hides the other without answering it: one chat's approval never refuses
 * another's (review M3). With `returns` it comes back by itself when the card in front is over and it is still
 * unanswered: only for a caller that takes its card away (dismissPermissionPrompt with its id) when it is answered elsewhere.
 */
export function showPermissionPrompt(request, onAnswered, options = {}) {
  dropCovered(request?.id);
  if (request?.kind === 'question') return showQuestionPrompt(request, onAnswered, { dock: options.dock || null, mount: options.mount || document.body, returns: options.returns });
  const { mount = document.body, inline = false } = options;
  const modeless = !inline && !!options.modeless && !mobileOn();
  const plain = PLAIN[request.tool], toolName = plain || request.tool;
  const under = open && waiting.get(open);
  if (under) { open = null; covered.push(under.hide()); }      // it comes back
  if (open) open.dataset.resolved = 'true';  // hidden, not refused
  const question = coverQuestionPrompt(); if (question) covered.push(question);
  dismissPermissionPrompt();
  let previous = null, hidden = false, expired = false;
  const status = el("p", { role: "alert", class: "permission-error" });
  const buttons = el("div", { class: "permission-choices" });

  const dialog = el("dialog", { class: "permission-dialog", "aria-labelledby": "permission-title" }, [
    el("div", { class: "permission-head" }, [
      el("h2", { id: "permission-title", text: "Permission needed" }),
      el("span", { class: "permission-tool", text: toolName }),
    ]),
    options.context ? el("p", { class: "permission-context", text: options.context }) : null,
    el("p", { class: "permission-title", text: request.title || request.tool }),
    request.description ? el("p", { class: "muted", text: request.description }) : null,
    request.target ? el("p", { class: "permission-target", text: request.target }) : null,
    el("details", { class: "permission-args" }, [
      el("summary", { text: "What it asked for" }),
      el("pre", { text: typeof request.arguments === "string" ? request.arguments : JSON.stringify(request.arguments, null, 2) }),
    ]),
    // What the card had to shorten, in full (a mailing's every text): the same fold as the request itself.
    request.whole?.length ? el("details", { class: "permission-args", "data-whole": "" }, [
      el("summary", { text: "Show all" }),
      ...request.whole.flatMap((entry) => [entry.label ? el("p", { class: "muted", text: entry.label }) : null, el("pre", { text: entry.value, tabindex: "0" })]),
    ]) : null,
    status, buttons,
    // Redesign only: shown by redesign-overlays.css, hidden (attribute) otherwise.
    inline ? null : el("p", { class: "permission-note", hidden: "", text: modeless
      ? "Choose here, or type yes or no in the chat's message box. Reject or Escape here rejects the request."
      : "Closing this window rejects the request." }),
  ]);
  dialog.dataset.sessionId = options.sessionId || '';
  dialog.classList.toggle('is-plain', !!plain);
  // Chats spec 2026-12-16, desktop: a gold-outlined card. A shield and "Permission needed", what it asked for in a
  // mono well, then one line: "Or type yes or no" (where words work), Deny, the always choices, and Allow in gold.
  // The server's labels and every choice are kept; only their order and look change. The phone sheet keeps its own.
  if (!inline && !mobileOn()) {
    dialog.classList.add('permission-card');
    const shield = el('span', { class: 'permission-shield', 'aria-hidden': 'true' });
    shield.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z"/></svg>';
    dialog.querySelector('.permission-head').prepend(shield);
    const title = dialog.querySelector('.permission-title');
    const well = dialog.querySelector('.permission-target') || el('p', { class: 'permission-target', text: request.title || request.tool });
    title.before(el('span', { class: 'permission-asked', text: 'What it asked for' }), well);
    if (well.textContent === title.textContent) title.remove();
    dialog.querySelector('.permission-args summary').textContent = 'Full request';
    const note = dialog.querySelector('.permission-note');
    if (note && modeless) { note.hidden = false; note.textContent = 'Or type yes or no'; note.title = 'Type yes or no in the message box. Deny or Escape here denies the request.'; }
    else note?.remove();
    buttons.prepend(...(note && modeless ? [note] : []));
  }
  // A connected app that charges: what it makes and its price (permissionPrice.js), on every form of this card.
  const priced = addPrice(dialog, request);
  if (priced?.short) dialog.querySelector('.permission-note')?.remove();
  // 2026-10-14: bot requests use the same choices and route in their stream.
  if (inline) {
    dialog.classList.add('agent-inline-permission');
    dialog.prepend(el('div', { class: 'agent-blocked-status', text: `${toolName} · Blocked · Waiting for confirmation` }));
  }
  dialog.dataset.requestId = request.id;

  const disposeSurface = !inline && mobileOn() ? mountSheetSurface(dialog, () => dialog.close()) : () => {};
  if (!inline && mobileOn()) {
    const shield = el('span', { class: 'permission-phone-icon', 'aria-hidden': 'true' });
    shield.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z"/></svg>';
    // Icon, then the label over one quiet line (who asks, and how long the answer can wait), then close.
    const head = dialog.querySelector('.permission-head'), tool = head.querySelector('.permission-tool, .permission-app');
    const minutes = request.expires_at ? Math.max(1, Math.round((request.expires_at * 1000 - Date.now()) / 60000)) : 0;
    if (minutes && priced) tool.append(el('span', { text: `\u00b7 answer within ${minutes} min` }));
    else if (minutes) tool.textContent = `${toolName} \u00b7 answer within ${minutes} min`;
    const copy = el('div', { class: 'permission-head-copy' }); head.querySelector('h2').before(copy);
    copy.append(head.querySelector('h2'), tool);
    head.prepend(shield);
    dialog.querySelector('.permission-args').open = true;
    const close = el('button', { type: 'button', class: 'ms-sheet-close', 'aria-label': 'Close', onclick: () => dialog.close() }); close.innerHTML = ICONS.close;
    dialog.querySelector('.permission-head').append(close);
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      if (event.clientY < r.top || event.clientX < r.left || event.clientX > r.right || event.clientY > r.bottom) dialog.close();
    });
  }
  let answered = false;
  const expiry = request.expires_at ? setTimeout(() => {
    answered = expired = true;
    dialog.dataset.answered = 'true';
    status.textContent = 'This request has expired.';
    for (const node of buttons.children) node.disabled = true;
  }, Math.max(0, request.expires_at * 1000 - Date.now())) : null;
  if (request.expires_at) status.textContent = `Answer before ${new Date(request.expires_at * 1000).toLocaleTimeString()}.`;
  async function answer(choice) {
    if (answered) return;
    answered = true;
    dialog.dataset.answered = 'true';
    delete status.dataset.kind;
    for (const node of buttons.children) node.disabled = true;
    try {
      await api(`/api/permissions/${encodeURIComponent(request.id)}/answer`,
                { method: "POST", body: JSON.stringify({ choice: choice.id }) });
      onAnswered?.(choice);
      if (hidden) dropCovered(request.id); else dialog.close();
    } catch (problem) {
      answered = false;
      delete dialog.dataset.answered;
      for (const node of buttons.children) node.disabled = false;
      status.dataset.kind = 'error';
      status.textContent = problem.message;
    }
  }

  const card = dialog.classList.contains('permission-card');
  // On the card: Deny first, then the always choices, then Allow (once) last, in gold.
  const rank = choice => (choice.behavior === 'deny' ? 0 : choice.id === 'once' ? 2 : 1);
  const offered = priced?.choices || request.choices || [];
  const ordered = card ? [...offered].sort((a, b) => rank(a) - rank(b)) : offered;
  for (const choice of ordered) {
    const isReject = choice.behavior === "deny";
    buttons.append(el("button", {
      type: "button",
      class: `btn${choice.id === "once" ? " primary" : ""}${isReject ? " danger" : ""}`,
      text: choice.label,
      "data-choice": choice.id,
      onclick: () => answer(choice),
    }));
  }

  // Not enough for it: the app's own page, and the request ends (it could only be refused there).
  if (priced?.open) buttons.append(el('button', { type: 'button', class: 'btn primary', text: `Open ${priced.name}`,
    onclick: () => { openMoney(priced.open); dialog.close(); } }));

  // The phone layout's sheet covers the composer, so the sheet takes the typed "yes" or "no" itself (2026-11-30).
  if (!inline && mobileOn() && typeof options.typed === 'function' && !priced?.short) {
    const field = el('input', { type: 'text', class: 'permission-typed-input', autocomplete: 'off', enterkeyhint: 'send',
      maxlength: '80', 'aria-label': 'Answer in words: yes or no', placeholder: 'Or type yes or no' });
    const send = el('button', { type: 'submit', class: 'btn permission-typed-send', text: 'Send' });
    const form = el('form', { class: 'permission-typed' }, [field, send]);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const words = field.value.trim();
      if (!words || answered || send.disabled) return;
      send.disabled = true;
      delete status.dataset.kind;
      try {
        const result = await options.typed(words);
        if (result?.done) { field.value = ''; return; }
        status.dataset.kind = 'error';
        status.textContent = result?.line || 'Nothing was run.';
      } finally { send.disabled = false; }
    });
    buttons.after(form);
  }

  dialog.addEventListener("close", () => {
    if (hidden || dialog.open) return;      // behind another card, or back already
    clearTimeout(expiry);
    disposeSurface();
    if (open === dialog) open = null;
    dialog.remove();
    if (!answered && dialog.dataset.resolved !== 'true') {
      // Closing is a rejection, not a shrug. Tell the server so the model is
      // refused immediately rather than waiting out the timeout.
      const reject = (request.choices || []).find(choice => choice.behavior === "deny");
      if (reject) api(`/api/permissions/${encodeURIComponent(request.id)}/answer`,
                      { method: "POST", body: JSON.stringify({ choice: reject.id }) }).catch(() => {});
    }
    // A modeless card gives focus back only if it had it: the person may be typing elsewhere by now.
    if (!inline && previous?.isConnected && (!modeless || hadFocus)) previous.focus();
    uncover();
  });
  let hadFocus = false;
  dialog.addEventListener('focusin', () => { hadFocus = true; });
  dialog.addEventListener('focusout', event => { if (!dialog.contains(event.relatedTarget)) hadFocus = false; });

  if (options.returns) waiting.set(dialog, {
    id: request.id,
    hide() { hidden = true; dialog.close(); return this; },
    drop() { clearTimeout(expiry); disposeSurface(); dialog.remove(); },
    back() {
      if (expired || !dialog.isConnected) { this.drop(); return; }
      hidden = false;
      // It comes up where the last press may still be under way: for a second no button takes one.
      if (!answered) {
        for (const node of buttons.children) node.disabled = true;
        setTimeout(() => { if (!answered) for (const node of buttons.children) node.disabled = false; }, 1000);
      }
      present();
    },
  });
  mount.append(dialog);
  if (!inline && modeless) {
    // A dialog shown without a modal does not close on Escape by itself: the same key, in the card, still rejects.
    dialog.classList.add('is-modeless');
    if (mount !== document.body) dialog.classList.add('in-transcript');
    dialog.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); dialog.close(); } });
  }
  present();
  return dialog;

  function present() {
    open = dialog;
    const at = document.activeElement; if (!previous || at !== document.body) previous = at;
    // Put on screen now; a window that is hidden or not in front restarts this when it comes back (R2-L1).
    dialog.dataset.shownAt = String(Date.now());
    if (inline) dialog.show();
    else if (!inline && mobileOn() && (typeof options.typed === 'function' || priced)) {
      // The main chat's phone sheet takes typed words too: like the desktop card, it does not hand Allow the keyboard. A sheet
      // with a price opens at its head, with the app's name, however long the rest is.
      dialog.tabIndex = -1;
      dialog.showModal(); dialog.focus({ preventScroll: true });
    }
    else if (!modeless) { dialog.showModal(); buttons.querySelector("button")?.focus(); }
    else if (modeless) {
      // show() moves focus into the card; put it back where the person was typing (the composer), so a key meant
      // for the chat never presses Allow. With nothing focused before, the card itself takes focus, not a button.
      dialog.tabIndex = -1;
      dialog.show();
      const back = previous && previous !== document.body && previous.isConnected && !dialog.contains(previous) ? previous
        : options.focus?.isConnected ? options.focus : null;
      (back || dialog).focus({ preventScroll: true });
      if (dialog.classList.contains('in-transcript')) dialog.scrollIntoView({ block: 'nearest' });
    }
  }
}
