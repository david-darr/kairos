// "While you read": a peek at the turn's progress from the jump control (2.4.0 Chats, desktop states, peek A,
// approved by David 2026-12-18; Designs/Chats spec "6. Desktop states"; host feature chat_peek, off by default).
// While Kairos works and the reader has scrolled up, hovering the jump control (holding it on touch, or Shift+Enter
// when it has focus) opens a card just above it, centred on the messages: the three newest steps of this turn, newest
// last (a round mark, the step, a short detail, the time in gold), then "See the failure" (only when a step failed)
// and "Jump to latest". A press on the control still jumps. The reading place never moves: Escape, Close or moving
// away closes the card. jumpLatest.js is untouched; this hangs on its button. Styles: ../css/chat-peek.css.
import { el } from './api.js';
import * as chatStream from './chatStream.js';
import { stepsFromLive } from './chatWorkModel.js';
import { peekRows } from './chatPeekModel.js';
import { fileMark } from './chatFileMarks.js';

/**
 * Hang the peek on a chat's jump control. `jump` is mountJumpLatest's handle, `sessionId()` the chat on screen,
 * `column()` the element the card is centred on (the messages), `host` a positioned ancestor (the chat column),
 * `enabled()` whether host feature chat_peek is on (as far as is known), `ready()` a promise once that is read,
 * `seeFailure(step)` opens the failed check.
 */
export function mountPeek({ jump, host, column, sessionId, enabled = () => false, ready = () => null, seeFailure = () => {} }) {
  const button = jump?.button;
  if (!button || !host) return { close() {}, dispose() {} };
  const close = el('button', { type: 'button', class: 'cp-close', 'aria-label': 'Close', title: 'Close' });
  close.innerHTML = '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const list = el('ol', { class: 'cp-list' });
  const failure = el('button', { type: 'button', class: 'cp-failure', text: 'See the failure' });
  const latest = el('button', { type: 'button', class: 'cp-latest', text: 'Jump to latest' });
  const card = el('div', { class: 'cp-card', role: 'dialog', 'aria-label': 'While you read', hidden: true }, [
    el('div', { class: 'cp-head' }, [el('span', { class: 'cp-title', text: 'While you read' }), close]),
    list, el('div', { class: 'cp-foot' }, [failure, el('span', { class: 'cp-gap' }), latest])]);
  host.append(card);
  let open = false, failedStep = null, hoverTimer = 0, leaveTimer = 0, holdTimer = 0, held = false, opener = null;

  const steps = () => stepsFromLive(chatStream.getInFlight(sessionId())?.toolSteps || []);
  const working = () => chatStream.getInFlight(sessionId())?.status === 'processing';
  const allowed = () => enabled() && working() && button.dataset.shown === 'true';
  function paint() {
    const all = steps(), rows = peekRows(all);
    failedStep = [...all].reverse().find(step => step.ok === false) || null;
    list.replaceChildren(...(rows.length ? rows.map(row => el('li', { class: 'cp-row' }, [
      el('span', { class: `cp-mark is-${row.status}` }, [fileMark(row.status, { size: 14 })]),
      el('span', { class: 'cp-words' }, [el('span', { class: 'cp-step', text: row.title }), row.detail ? el('span', { class: 'cp-detail', text: row.detail }) : null].filter(Boolean)),
      el('span', { class: 'cp-time', text: row.time })])) : [el('li', { class: 'cp-empty', text: 'Kairos is thinking. Nothing has run yet.' })]));
    failure.hidden = !failedStep;
  }
  function place() {
    const area = host.getBoundingClientRect(), at = (column?.() || host).getBoundingClientRect(), face = button.getBoundingClientRect();
    card.style.left = `${at.left - area.left + at.width / 2}px`;
    card.style.bottom = `${area.bottom - face.top + 12}px`;
  }
  function show(how) {
    if (open || !allowed()) return;
    open = true; opener = how;
    paint(); place();
    card.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    if (how === 'key') requestAnimationFrame(() => latest.focus());
  }
  function hide({ back = false } = {}) {
    if (!open) return;
    open = false;
    card.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (back) button.focus({ preventScroll: true });
  }
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');
  const enter = () => {
    clearTimeout(leaveTimer);
    if (open) return;
    clearTimeout(hoverTimer);
    const ticket = hoverTimer = setTimeout(() => {
      Promise.resolve(ready()).then(() => { if (hoverTimer === ticket) show('hover'); });
    }, 250);
  };
  const leave = () => { clearTimeout(hoverTimer); hoverTimer = 0; if (open && opener === 'hover') { clearTimeout(leaveTimer); leaveTimer = setTimeout(() => hide(), 220); } };
  const onPointerEnter = event => { if (event.pointerType !== 'touch') enter(); };
  const onPointerLeave = event => { if (event.pointerType !== 'touch') leave(); };
  // Holding on touch opens it; the press that follows a hold is not a jump.
  const onPointerDown = event => {
    if (event.pointerType !== 'touch') return;
    held = false; clearTimeout(holdTimer);
    holdTimer = setTimeout(() => { held = true; Promise.resolve(ready()).then(() => show('hold')); }, 450);
  };
  const onPointerUp = () => clearTimeout(holdTimer);
  const onClick = event => { if (held) { held = false; event.preventDefault(); event.stopImmediatePropagation(); } else hide(); };
  const onKey = event => {
    if (event.key === 'Enter' && event.shiftKey) { event.preventDefault(); event.stopImmediatePropagation(); if (open) hide({ back: true }); else Promise.resolve(ready()).then(() => show('key')); }
    else if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); hide({ back: true }); }
  };
  button.addEventListener('pointerenter', onPointerEnter);
  button.addEventListener('pointerleave', onPointerLeave);
  button.addEventListener('pointerdown', onPointerDown);
  button.addEventListener('pointerup', onPointerUp);
  button.addEventListener('pointercancel', onPointerUp);
  button.addEventListener('click', onClick, true);
  button.addEventListener('keydown', onKey, true);
  card.addEventListener('pointerenter', () => clearTimeout(leaveTimer));
  card.addEventListener('pointerleave', event => { if (event.pointerType !== 'touch') leave(); });
  card.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); hide({ back: true }); } });
  close.onclick = () => hide({ back: true });
  latest.onclick = () => { hide(); button.click(); };
  failure.onclick = () => { const step = failedStep; hide(); if (step) seeFailure(step); };
  // The live turn moves on: the card follows it; the turn ends or the control leaves: it closes.
  const stop = chatStream.subscribeAll((id) => { if (!open || id !== sessionId()) return; if (!allowed()) hide(); else paint(); });
  const shownWatch = new MutationObserver(() => { if (open && button.dataset.shown !== 'true') hide(); });
  shownWatch.observe(button, { attributes: true, attributeFilter: ['data-shown'] });
  return {
    card,
    get open() { return open; },
    close: () => hide(),
    dispose() {
      clearTimeout(hoverTimer); clearTimeout(leaveTimer); clearTimeout(holdTimer);
      stop(); shownWatch.disconnect(); card.remove();
      button.removeEventListener('pointerenter', onPointerEnter); button.removeEventListener('pointerleave', onPointerLeave);
      button.removeEventListener('pointerdown', onPointerDown); button.removeEventListener('pointerup', onPointerUp);
      button.removeEventListener('pointercancel', onPointerUp); button.removeEventListener('click', onClick, true);
      button.removeEventListener('keydown', onKey, true);
      button.removeAttribute('aria-haspopup'); button.removeAttribute('aria-expanded');
    },
  };
}
