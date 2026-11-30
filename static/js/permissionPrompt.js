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

export function dismissPermissionPrompt(requestId = null) {
  dismissQuestionPrompt(requestId);
  if (requestId && open?.dataset.requestId !== requestId) return;
  if (requestId && open) open.dataset.resolved = 'true';
  open?.close();
  open = null;
}

/**
 * Show one request and answer it.
 * @param {object} request  the payload from the server
 * @param {(answer: object) => void} [onAnswered]
 * @param {{mount?: HTMLElement, modeless?: boolean}} [options]  defaults to the document body, so
 *   a caller does not need a view root in scope to raise a modal. `modeless` (the main chat on a wide
 *   window, 2026-11-30): the same card, but the chat behind it stays usable, so "yes" or "no" can be
 *   typed in its composer (services/chat_text_controls.py). Escape and closing still reject.
 */
export function showPermissionPrompt(request, onAnswered, options = {}) {
  if (request?.kind === 'question') return showQuestionPrompt(request, onAnswered, { dock: options.dock || null, mount: options.mount || document.body });
  const { mount = document.body, inline = false } = options;
  const modeless = !inline && !!options.modeless && !mobileOn();
  dismissPermissionPrompt();
  const previous = document.activeElement;
  const status = el("p", { role: "alert", class: "permission-error" });
  const buttons = el("div", { class: "permission-choices" });

  const dialog = el("dialog", { class: "permission-dialog", "aria-labelledby": "permission-title" }, [
    el("div", { class: "permission-head" }, [
      el("h2", { id: "permission-title", text: "Permission needed" }),
      el("span", { class: "permission-tool", text: request.tool }),
    ]),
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
      ? "Choose here, or type yes or no in the chat. Closing this window rejects the request."
      : "Closing this window rejects the request." }),
  ]);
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
    status.textContent = 'This request has expired.';
    for (const node of buttons.children) node.disabled = true;
  }, Math.max(0, request.expires_at * 1000 - Date.now())) : null;
  if (request.expires_at) status.textContent = `Answer before ${new Date(request.expires_at * 1000).toLocaleTimeString()}.`;
  async function answer(choice) {
    if (answered) return;
    answered = true;
    delete status.dataset.kind;
    for (const node of buttons.children) node.disabled = true;
    try {
      await api(`/api/permissions/${encodeURIComponent(request.id)}/answer`,
                { method: "POST", body: JSON.stringify({ choice: choice.id }) });
      onAnswered?.(choice);
      dialog.close();
    } catch (problem) {
      answered = false;
      for (const node of buttons.children) node.disabled = false;
      status.dataset.kind = 'error';
      status.textContent = problem.message;
    }
  }

  for (const choice of request.choices || []) {
    const isReject = choice.behavior === "deny";
    buttons.append(el("button", {
      type: "button",
      class: `btn${choice.id === "once" ? " primary" : ""}${isReject ? " danger" : ""}`,
      text: choice.label,
      "data-choice": choice.id,
      onclick: () => answer(choice),
    }));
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
    if (!inline && previous?.isConnected) previous.focus();
  });

  open = dialog;
  mount.append(dialog);
  if (inline) dialog.show();
  else if (modeless) {
    // A dialog shown without a modal does not close on Escape by itself: the same key still rejects.
    dialog.classList.add('is-modeless');
    dialog.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); dialog.close(); } });
    dialog.show(); buttons.querySelector("button")?.focus();
  }
  else { dialog.showModal(); buttons.querySelector("button")?.focus(); }
  return dialog;
}
