import { chatDraftBox } from './chatDrafts.js';
import { keepReadingPosition } from './chatScrollAnchor.js';
import { mountTopBlur } from './topBlur.js';
import { mountJumpLatest } from './jumpLatest.js';
// Side-by-side chats (David's ask 2026-09-25, after Hermes Desktop's split
// panes): a second chat open next to the main one. Drag a chat from the list
// onto the right half of the chat area, or pick "Open side by side" from its
// menu. The pane has its own history, composer, stop button and permission
// prompts, and it streams through the same chatStream.js registry as the main
// chat, so both can be answering at once. It is deliberately lighter than the
// main chat: no attachments or workspace; "Make main" swaps the two when those
// are needed. It is drawn as the main chat's twin (David, 2026-12-22): the same
// header, title, messages, prompt bar, and permissions and model under it. Desktop widths only: under the breakpoint there
// is no room for two readable columns.
import { api, el, toast } from './api.js';
import { shouldSendOnEnter } from './composerKeyboard.js';
import * as chatStream from './chatStream.js';
import { renderMessageBody } from './chatContent.js';
import { dismissPermissionPrompt, showPermissionPrompt } from './permissionPrompt.js';
import { addAppChips, mountChatReferences, renderReferenceChips } from './chatReferences.js';
import { mountDesignModelPicker } from './designModelPicker.js';
import { BAR_ICONS } from './chatComposerBar.js';
import { ICON as KAIROS_MARK } from './brand.js';
import { ICONS } from './icons.js';
import { createMascot } from './mascot.js';
import { menuKeys, menuRow } from './popupKit.js';
import { renderAgentHandoff, watchAgentHandoffs } from './agentHandoff.js';

export const SESSION_MIME = 'application/x-jarvis-session';
const STORAGE_KEY = 'jarvis:side-chat';
const WIDTH_KEY = 'jarvis:side-chat-width';
const wide = matchMedia('(min-width: 1000px)');

let pane = null;          // the mounted pane element, or null
let layout = null;        // the .chat-layout it lives in
let hooks = {};           // { mainSessionId(), openInMain(id), onClosed() }
let sessionId = null;
let unsubscribe = () => {};
let shownPermission = null;
// The card of the chat that was here goes with it, also one that waits under another card: it could come back over any page.
function dropPermission() { if (shownPermission) dismissPermissionPrompt(shownPermission); shownPermission = null; }
let disposeHandoffs = () => {};
let disposeAnchor = () => {};
let sideDraft = null;   // its unsent words (chatDrafts.js)
const dropSideDraft = () => { sideDraft?.dispose(); sideDraft = null; };
let references = null;
let disposeUnder = () => {};   // the permissions menu and the model picker under its prompt

function remember(id) {
  try { id ? localStorage.setItem(STORAGE_KEY, id) : localStorage.removeItem(STORAGE_KEY); } catch { /* private mode */ }
}

export function sideChatSessionId() { return sessionId; }
export function canSplit() { return wide.matches; }

// The line over a reply, as the main chat has it: Kip (or the mark when the mascot is off) and the name.
function author() {
  const mark = el('span', { class: 'chat-author-mark', 'aria-hidden': 'true' });
  mark.innerHTML = KAIROS_MARK;
  const kip = el('span', { class: 'rd-chat-author-kip', 'aria-hidden': 'true' }, [createMascot({ state: 'idle', size: 34, decorative: true })]);
  return el('div', { class: 'chat-author' }, [mark, kip, el('span', { text: 'Kairos' })]);
}

function card(role, text, message = null) {
  const agent = message && renderAgentHandoff(message, sessionId);
  if (agent) return agent;
  const body = el('div', { class: 'msg-body' });
  renderMessageBody(body, text, sessionId, role === 'assistant');
  if (role === 'user') addAppChips(body, message?.references);
  return el('div', { class: `msg ${role}` }, [...(role === 'assistant' ? [author()] : []), body, ...(role === 'user' && message?.references?.length ? [renderReferenceChips(message.references)] : [])]);
}

// Mount into a freshly rendered chat layout (chat.js's render runs on every
// visit to the Chats tab). Reopens the side chat that was open last time.
export function mountSideChat(chatLayout, options) {
  disposeAnchor(); disposeHandoffs(); disposeUnder(); dropSideDraft(); references?.dispose(); references = null;
  layout = chatLayout; hooks = options; pane = null; sessionId = null;
  unsubscribe(); unsubscribe = () => {};
  dropPermission();
  wireDropZone(chatLayout.querySelector('#chat-main'));
  let saved = null;
  try { saved = localStorage.getItem(STORAGE_KEY); } catch { /* private mode */ }
  if (saved && wide.matches) openSideChat(saved, { quiet: true });
  return () => { unsubscribe(); dropPermission(); disposeAnchor(); disposeHandoffs(); disposeUnder(); dropSideDraft(); references?.dispose(); references = null; };
}

export async function openSideChat(id, { quiet = false } = {}) {
  if (!layout?.isConnected) return;
  if (!wide.matches) { if (!quiet) toast('Side by side needs a wider window', 'error'); return; }
  if (id === hooks.mainSessionId?.()) { if (!quiet) toast('That chat is already open', 'error'); return; }
  let session;
  try { session = await api(`/api/sessions/${id}`); }
  catch { remember(null); if (!quiet) toast('That chat could not be opened', 'error'); return; }
  unsubscribe(); unsubscribe = () => {};
  dropPermission();
  sessionId = id;
  remember(id);
  build(session);
}

export function closeSideChat() {
  disposeAnchor(); disposeHandoffs(); disposeUnder(); dropSideDraft(); references?.dispose(); references = null;
  unsubscribe(); unsubscribe = () => {};
  dropPermission();
  sessionId = null;
  remember(null);
  pane?.remove(); pane = null;
  layout?.classList.remove('has-side-chat');
  hooks.onClosed?.();
}

function build(session) {
  disposeAnchor(); disposeHandoffs(); disposeUnder(); dropSideDraft(); references?.dispose();
  pane?.remove();
  const messages = el('div', { class: 'side-messages', role: 'log', 'aria-label': `Messages in ${session.title}` });
  const input = el('textarea', { class: 'side-chat-input', rows: '1', placeholder: 'Message this chat', 'aria-label': `Message ${session.title}` });
  const inputTop = el('div', { class: 'side-chat-input-top' }, [input]);
  references = mountChatReferences(input, inputTop, () => sessionId);
  sideDraft = chatDraftBox(input, session.id); sideDraft.show();
  const send = el('button', { type: 'button', class: 'side-chat-send', title: 'Send', 'aria-label': 'Send message' });
  const title = el('div', { class: 'side-chat-title', text: session.title, title: session.title });
  const makeMain = el('button', { type: 'button', class: 'chat-pane-icon side-chat-promote', 'aria-label': 'Make main', title: 'Swap this chat with the main one' });
  makeMain.innerHTML = SWAP;
  const close = el('button', { type: 'button', class: 'chat-pane-icon side-chat-close', 'aria-label': 'Close side chat', title: 'Close' });
  close.innerHTML = ICONS.close;
  const permission = mountPermission(session);
  const modelHost = el('div', { class: 'side-chat-model' });
  const model = mountDesignModelPicker(modelHost, { getSession: () => ({ id: session.id }), subject: 'chat', chip: true });
  disposeUnder = () => { permission.dispose(); model.dispose(); disposeUnder = () => {}; };
  // The shared top blur (topBlur.js), as every chat has it: the messages dissolve at the top edge of their own pane, under this pane's header.
  const messagesWrap = el('div', { class: 'side-messages-wrap' }, [messages]);
  const divider = el('div', { class: 'side-chat-divider', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize side chat', tabindex: '0' });
  pane = el('section', { class: 'side-chat', 'aria-label': `Side chat: ${session.title}`, 'data-session-id': session.id }, [
    divider,
    el('div', { class: 'side-chat-inner' }, [
      el('header', { class: 'side-chat-header' }, [title, el('div', { class: 'side-chat-actions' }, [makeMain, close])]),
      messagesWrap,
      el('div', { class: 'side-chat-dock' }, [
        el('div', { class: 'side-chat-composer' }, [inputTop, send]),
        el('div', { class: 'chat-under', 'aria-label': 'This chat\'s permissions and model' }, [
          el('div', { class: 'chat-under-start' }, [permission.node]), el('div', { class: 'chat-under-end' }, [modelHost])]),
      ]),
    ]),
  ]);
  for (const msg of session.messages) messages.append(card(msg.role, msg.content, msg));
  const handoffs = watchAgentHandoffs(messages, () => sessionId);
  disposeHandoffs = () => handoffs.dispose();
  layout.append(pane);
  const anchor = keepReadingPosition(messages), blur = mountTopBlur({ scroller: messages, host: messagesWrap, layerHost: messagesWrap, edge: true });
  // Jump to latest (jumpLatest.js), as every chat has it: 12 px above this pane's prompt bar, which follows the messages.
  // End and Ctrl+End belong to this pane only while focus is in it; on the page itself they are the main chat's.
  const jump = mountJumpLatest({ scroller: messages, host: messagesWrap, keyScope: pane, focusTarget: () => input });
  disposeAnchor = () => { anchor(); blur.dispose(); jump.dispose(); };
  layout.classList.add('has-side-chat');
  applyWidth();
  messages.scrollTop = messages.scrollHeight;
  wireResize(divider);

  close.addEventListener('click', closeSideChat);
  makeMain.addEventListener('click', () => {
    // A swap: the main chat's conversation moves into this pane.
    const previousMain = hooks.mainSessionId?.();
    const id = sessionId;
    closeSideChat();
    hooks.openInMain?.(id);
    if (previousMain) setTimeout(() => openSideChat(previousMain, { quiet: true }), 0);
  });

  const busy = () => chatStream.getInFlight(sessionId)?.status === 'processing';
  const syncSend = () => {
    const mode = busy() ? 'stop' : 'send';
    send.classList.toggle('has-text', !!input.value.trim());
    if (send.dataset.mode === mode) return;
    send.dataset.mode = mode; send.innerHTML = BAR_ICONS[mode];
    send.title = mode === 'stop' ? 'Stop' : 'Send'; send.setAttribute('aria-label', mode === 'stop' ? 'Stop this reply' : 'Send message');
    model.update();   // the model cannot change under a running reply
  };
  const attach = (replyBody) => {
    unsubscribe();
    const id = sessionId;
    const bound = chatStream.getInFlight(id);
    const paint = (entry) => {
      // A newer turn must never paint into this reply.
      if (bound && entry !== bound) return;
      if (!pane?.isConnected || sessionId !== id) return;
      const follow = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 100;
      renderMessageBody(replyBody, entry.text || (entry.status === 'processing' ? '' : '(no reply)'), id, true,
        { live: entry.status === 'processing' });
      if (entry.permission && entry.permission.id !== shownPermission) {
        shownPermission = entry.permission.id;
        showPermissionPrompt(entry.permission, () => { entry.permission = null; }, { returns: true });
      } else if (!entry.permission) dropPermission();
      const replyCard = replyBody.closest('.msg');
      // The permission typed in words (services/chat_text_controls.py, 2026-11-30): this pane's mode follows it.
      if (entry.status === 'done' && entry.textControl?.kind === 'permission') {
        permission.show(entry.textControl.mode);
        replyCard?.classList.add('msg-text-control');
      }
      if (entry.status === 'done' && entry.handoffs) { replyCard?.remove(); handoffs.refresh(); }
      if (entry.status === 'failed' && replyCard && !replyCard.classList.contains('msg-failed')) {
        replyCard.classList.add('msg-failed');
        replyCard.append(el('div', { class: 'msg-interrupted', text: entry.error || 'Response interrupted. Try again.' }));
      }
      replyBody.closest('.msg')?.setAttribute('aria-busy', String(entry.status === 'processing'));
      syncSend();
      // Follow the reply only from the end; a reader who scrolled up stays put and sees it on Jump to latest.
      if (follow) messages.scrollTop = messages.scrollHeight;
      const running = entry.status === 'processing';
      jump.setStreaming(running && !!entry.text); jump.setWorking(running && !entry.text);
      if (entry.status === 'done' && !entry.handoffs && !entry.textControl && replyCard?.isConnected) jump.addNew(replyCard);
      jump.refresh();
    };
    unsubscribe = chatStream.subscribe(id, paint);
    if (bound) paint(bound);      // what stands already: a reply that waits for a yes sends nothing more by itself
  };
  // Reattach to a reply still being written, as the main chat does.
  if (busy()) {
    const reply = card('assistant', '');
    messages.append(reply);
    attach(reply.querySelector('.msg-body'));
  }
  syncSend();

  const submit = ({ fromKeyboard = false } = {}) => {
    if (busy()) {
      // Only the button stops a reply; Enter mid-reply must not end it.
      if (fromKeyboard) toast('A reply is still running. Wait for it, or press Stop.', 'error');
      else chatStream.stopTurn(sessionId);
      return;
    }
    const text = input.value.trim();
    if (!text) return;
    if (text.startsWith('/')) { toast('Slash commands work in the main chat', 'error'); return; }
    const selected = references.getSelected();
    references.clear();
    input.value = ''; input.style.height = 'auto'; sideDraft?.sent();
    messages.append(card('user', text, { references: selected }));
    const reply = card('assistant', '');
    messages.append(reply);
    // startTurn notifies synchronously, so detach the previous reply first.
    unsubscribe(); unsubscribe = () => {};
    try { chatStream.startTurn(sessionId, session.title, text, [], selected); }
    catch (error) { toast(error.message, 'error'); reply.remove(); return; }
    attach(reply.querySelector('.msg-body'));
    syncSend();
    messages.scrollTop = messages.scrollHeight;
  };
  send.addEventListener('click', () => submit());
  input.addEventListener('keydown', (event) => {
    if (shouldSendOnEnter(event)) { event.preventDefault(); submit({ fromKeyboard: true }); }
  });
  // CSS grows the box (field-sizing, chat.css); only a browser without it measures (Chat Speed 2.3.0).
  input.addEventListener('input', () => { syncSend(); if (!globalThis.CSS?.supports?.('field-sizing', 'content')) { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 160) + 'px'; } });
}

const SHIELD = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z"/></svg>';
const SWAP = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4"/></svg>';
const PERMISSIONS = { base: ['Supervised', 'Uses your current permissions and asks when a tool needs one.'],
  auto: ['Full access', 'Approves chat tool requests. Codex and Antigravity also leave their workspace sandbox. Admin only.'] };

// The chat's permissions as the main chat shows them: a quiet button under the prompt with a menu of the two.
function mountPermission(session) {
  let mode = 'base', saving = false;
  const name = el('span', { class: 'chat-permission-pill-name' });
  const button = el('button', { type: 'button', class: 'chat-permission-pill', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, [name]);
  button.insertAdjacentHTML('afterbegin', SHIELD);
  const menu = el('div', { class: 'overflow-menu rd-menu chat-permission-menu hidden', role: 'menu', 'aria-label': 'Permissions' });
  const node = el('div', { class: 'overflow-wrapper chat-permission-wrap' }, [button, menu]);
  const rows = {};
  const outside = event => { if (!node.contains(event.target)) close(); };
  function close() { menu.classList.add('hidden'); button.setAttribute('aria-expanded', 'false'); document.removeEventListener('pointerdown', outside, true); }
  function open() {
    menu.classList.remove('hidden'); button.setAttribute('aria-expanded', 'true'); document.addEventListener('pointerdown', outside, true);
    rows[mode].focus({ preventScroll: true });
  }
  function show(next) {
    mode = next === 'auto' ? 'auto' : 'base';
    button.dataset.mode = mode; name.textContent = PERMISSIONS[mode][0]; button.setAttribute('aria-label', `Permissions: ${PERMISSIONS[mode][0]}`);
    for (const key of Object.keys(rows)) rows[key].setAttribute('aria-checked', String(key === mode));
  }
  async function save(next) {
    close(); button.focus({ preventScroll: true });
    if (saving || next === mode) return;
    saving = true;
    try { show((await api(`/api/sessions/${session.id}/permission-mode`, { method: 'POST', body: JSON.stringify({ mode: next }) })).mode || next); }
    catch { /* api says why; the button still names the saved mode */ }
    finally { saving = false; }
  }
  for (const [key, [label, hint]] of Object.entries(PERMISSIONS)) {
    rows[key] = menuRow({ role: 'menuitemradio', className: 'chat-permission-choice', icon: SHIELD, label, hint, checked: false, disabled: key === 'auto', onclick: () => save(key) });
    rows[key].dataset.mode = key;
    menu.append(rows[key]);
  }
  api('/api/auth/status').then(status => { rows.auto.disabled = !status.is_admin; }).catch(() => {});
  const offKeys = menuKeys(menu, { close, opener: button });
  button.addEventListener('click', () => { if (menu.classList.contains('hidden')) open(); else close(); });
  show(session.permission_mode);
  return { node, show, dispose() { offKeys(); close(); } };
}

function applyWidth() {
  let width = 50;   // two equal chats until the person moves the line between them
  try { width = Number(localStorage.getItem(WIDTH_KEY)) || 50; } catch { /* private mode */ }
  layout?.style.setProperty('--side-chat-width', `${Math.max(28, Math.min(62, width))}%`);
}

function wireResize(divider) {
  const setWidth = (percent) => {
    const value = Math.max(28, Math.min(62, percent));
    layout.style.setProperty('--side-chat-width', `${value}%`);
    try { localStorage.setItem(WIDTH_KEY, String(Math.round(value))); } catch { /* private mode */ }
  };
  divider.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    divider.setPointerCapture(event.pointerId);
    const move = (e) => {
      const box = layout.getBoundingClientRect();
      setWidth(((box.right - e.clientX) / box.width) * 100);
    };
    const stop = () => { divider.removeEventListener('pointermove', move); divider.removeEventListener('pointerup', stop); };
    divider.addEventListener('pointermove', move);
    divider.addEventListener('pointerup', stop);
  });
  divider.addEventListener('keydown', (event) => {
    const current = parseFloat(layout.style.getPropertyValue('--side-chat-width')) || 50;
    if (event.key === 'ArrowLeft') { event.preventDefault(); setWidth(current + 3); }
    if (event.key === 'ArrowRight') { event.preventDefault(); setWidth(current - 3); }
  });
}

// Dropping a chat dragged from the list onto the right half of the chat
// area opens it here; the left half leaves it alone, so a drag that changes
// its mind has somewhere to go.
function wireDropZone(main) {
  if (!main) return;
  const hint = el('div', { class: 'side-chat-drop-hint', 'aria-hidden': 'true' }, [el('span', { text: 'Drop to open side by side' })]);
  main.append(hint);
  const carriesSession = (event) => [...(event.dataTransfer?.types || [])].includes(SESSION_MIME);
  const onRight = (event) => {
    const box = main.getBoundingClientRect();
    return event.clientX > box.left + box.width / 2;
  };
  main.addEventListener('dragover', (event) => {
    if (!carriesSession(event) || !wide.matches) return;
    const right = onRight(event);
    hint.classList.toggle('active', right);
    if (right) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; }
  });
  main.addEventListener('dragleave', (event) => { if (!main.contains(event.relatedTarget)) hint.classList.remove('active'); });
  main.addEventListener('drop', (event) => {
    hint.classList.remove('active');
    if (!carriesSession(event) || !onRight(event)) return;
    event.preventDefault();
    openSideChat(event.dataTransfer.getData(SESSION_MIME));
  });
}

// The main chat calls this when it opens a chat: one chat is never open in
// both panes at once.
export function mainOpened(id) {
  if (id && id === sessionId) closeSideChat();
}
