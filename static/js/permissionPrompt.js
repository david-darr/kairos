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
import { showQuestionPrompt, dismissQuestionPrompt } from './questionPrompt.js';
import { api, el } from "./api.js";

import { mobileOn } from './mobileShared.js';
import { mountSheetSurface } from './mobileSheet.js';
import { ICONS } from './icons.js';

let open = null;
document.addEventListener('kairos:permission-closed', event => {
  if (open?.dataset.requestId !== event.detail.id) return;
  open.dataset.resolved = 'true';
  dismissPermissionPrompt();
});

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
 *   typed?: (text: string) => Promise<{done: boolean, line?: string}>}} [options]  defaults to the document body,
 *   so a caller does not need a view root in scope to raise a modal.
 *   `modeless` (the main chat on a wide window, 2026-11-30): the same card, but the chat behind it stays usable, so
 *   "yes" or "no" can be typed in its composer (services/chat_text_controls.py). Focus stays where the person was
 *   typing: a card that pops up never takes the keyboard, so Enter or Space can never press Allow (review H3).
 *   Escape with focus in the card, its Reject button and closing it reject; Escape in the composer does not.
 *   `sessionId` and `context` (review M3): the chat the card belongs to, named on the card ("In: <chat>").
 *   `typed` (the phone layout, whose sheet covers the composer): a box in the card for "yes" or "no", sent the
 *   same way as the composer's, naming this card.
 * A card shown while another is open hides the other without answering it: one chat's approval never refuses
 * another's (review M3). The hidden one's own chat shows it again; left alone, the server refuses it on timeout.
 */
export function showPermissionPrompt(request, onAnswered, options = {}) {
  if (request?.kind === 'question') return showQuestionPrompt(request, onAnswered, { dock: options.dock || null, mount: options.mount || document.body });
  const { mount = document.body, inline = false } = options;
  const modeless = !inline && !!options.modeless && !mobileOn();
  if (open) open.dataset.resolved = 'true';  // hidden, not refused
  dismissPermissionPrompt();
  const previous = document.activeElement;
  const status = el("p", { role: "alert", class: "permission-error" });
  const buttons = el("div", { class: "permission-choices" });

  const dialog = el("dialog", { class: "permission-dialog", "aria-labelledby": "permission-title" }, [
    el("div", { class: "permission-head" }, [
      el("h2", { id: "permission-title", text: "Permission needed" }),
      el("span", { class: "permission-tool", text: request.tool }),
    ]),
    options.context ? el("p", { class: "permission-context", text: options.context }) : null,
    el("p", { class: "permission-title", text: request.title || request.tool }),
    request.description ? el("p", { class: "muted", text: request.description }) : null,
    request.target ? el("p", { class: "permission-target", text: request.target }) : null,
    el("details", { class: "permission-args" }, [
      el("summary", { text: "What it asked for" }),
      el("pre", { text: typeof request.arguments === "string" ? request.arguments : JSON.stringify(request.arguments, null, 2) }),
    ]),
    status, buttons,
    // Redesign only: shown by redesign-overlays.css, hidden (attribute) otherwise.
    inline ? null : el("p", { class: "permission-note", hidden: "", text: modeless
      ? "Choose here, or type yes or no in the chat's message box. Reject or Escape here rejects the request."
      : "Closing this window rejects the request." }),
  ]);
  dialog.dataset.sessionId = options.sessionId || '';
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
  // 2026-10-14: bot requests use the same choices and route in their stream.
  if (inline) {
    dialog.classList.add('agent-inline-permission');
    dialog.prepend(el('div', { class: 'agent-blocked-status', text: `${request.tool} · Blocked · Waiting for confirmation` }));
  }
  dialog.dataset.requestId = request.id;

  const disposeSurface = !inline && mobileOn() ? mountSheetSurface(dialog, () => dialog.close()) : () => {};
  if (!inline && mobileOn()) {
    const shield = el('span', { class: 'permission-phone-icon', 'aria-hidden': 'true' });
    shield.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z"/></svg>';
    // Icon, then the label over one quiet line (who asks, and how long the answer can wait), then close.
    const head = dialog.querySelector('.permission-head'), tool = head.querySelector('.permission-tool');
    const minutes = request.expires_at ? Math.max(1, Math.round((request.expires_at * 1000 - Date.now()) / 60000)) : 0;
    if (minutes) tool.textContent = `${request.tool} \u00b7 answer within ${minutes} min`;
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
    answered = true;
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
      dialog.close();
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
  const ordered = card ? [...(request.choices || [])].sort((a, b) => rank(a) - rank(b)) : request.choices || [];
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

  // The phone layout's sheet covers the composer, so the sheet takes the typed "yes" or "no" itself (2026-11-30).
  if (!inline && mobileOn() && typeof options.typed === 'function') {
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
  });
  let hadFocus = false;
  dialog.addEventListener('focusin', () => { hadFocus = true; });
  dialog.addEventListener('focusout', event => { if (!dialog.contains(event.relatedTarget)) hadFocus = false; });

  open = dialog;
  // Put on screen now; a window that is hidden or not in front restarts this when it comes back (R2-L1).
  dialog.dataset.shownAt = String(Date.now());
  mount.append(dialog);
  if (inline) dialog.show();
  else if (modeless) {
    // A dialog shown without a modal does not close on Escape by itself: the same key, in the card, still rejects.
    dialog.classList.add('is-modeless');
    if (mount !== document.body) dialog.classList.add('in-transcript');
    dialog.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); dialog.close(); } });
    // show() moves focus into the card; put it back where the person was typing (the composer), so a key meant
    // for the chat never presses Allow. With nothing focused before, the card itself takes focus, not a button.
    dialog.tabIndex = -1;
    dialog.show();
    const back = previous && previous !== document.body && previous.isConnected && !dialog.contains(previous) ? previous
      : options.focus?.isConnected ? options.focus : null;
    (back || dialog).focus({ preventScroll: true });
    if (dialog.classList.contains('in-transcript')) dialog.scrollIntoView({ block: 'nearest' });
  }
  else if (!inline && mobileOn() && typeof options.typed === 'function') {
    // The main chat's phone sheet takes typed words too: like the desktop card, it does not hand Allow the keyboard.
    dialog.tabIndex = -1;
    dialog.showModal(); dialog.focus({ preventScroll: true });
  }
  else { dialog.showModal(); buttons.querySelector("button")?.focus(); }
  return dialog;
}
