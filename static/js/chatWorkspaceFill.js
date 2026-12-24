// The Workspace filling the window, and back in the chat (2.4.0 Chats item 6, desktop states, approved by David
// 2026-12-18; Designs/Chats spec "6. Desktop states"; host feature workspace_fill_window, off by default:
// GET .../workspace/desktop-states). Fill the window already makes the Workspace card take the chat's place
// (chatWorkspacePane.js setFill); with this on, the filled card is laid out as the board draws it:
//   header   the folder, "Workspace / repository · branch", the section switch centred, "Back to the chat" (Esc), Close
//   left     250 px, "SCOPE": This turn / Not committed and the areas with their files and marks (the Changes view)
//   middle   the editor, or the view chosen in the switch
//   right    330 px, "NOTES FOR KAIROS" with Send, then "CHECKS" (chatWorkingFiles.js sidePanel)
// It grows from the side card in 380 ms, ease-out, no overshoot; with reduced motion it appears in place. Escape or
// "Back to the chat" restores the split with the same file and place. Notes not sent leave a small card centred 12 px
// above the prompt bar: a tick, "2 notes kept, not sent", Review (opens the notes). Notes are never sent by themselves.
// Styles: ../css/chat-workspace-fill.css.
import { api, el } from './api.js';
import { watchFiles, waitingNotes } from './chatWorkingFiles.js';
import { fileMark } from './chatFileMarks.js';

const OFF = Object.freeze({ peek: false, fill_window: false, large_repos: false });
const reads = new Map(), known = new Map();
/** Which desktop states this Kairos has on for a chat: { peek, fill_window }, read once per chat. */
export function desktopStates(sessionId) {
  if (!sessionId) return Promise.resolve(OFF);
  if (!reads.has(sessionId)) reads.set(sessionId, api(`/api/sessions/${encodeURIComponent(sessionId)}/workspace/desktop-states`, { toast: false })
    .then(found => ({ peek: !!found?.peek, fill_window: !!found?.fill_window, large_repos: !!found?.large_repos }), () => OFF)
    .then(found => { known.set(sessionId, found); return found; }));
  return reads.get(sessionId);
}
/** The same, as far as it is known now (all off until the read lands; asking starts the read). */
export function desktopStateNow(sessionId) {
  if (sessionId && !reads.has(sessionId)) desktopStates(sessionId);
  return known.get(sessionId) || OFF;
}
export function forgetDesktopStates() { reads.clear(); known.clear(); }

const FOLDER = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg>';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * p: { sessionId, root (the Workspace card's .cw-root), changesView, working (attachWorkingFiles' handle),
 *      where() => "repository · branch", unfill() => the pane's setFill(false), render() => draw the view again }.
 * Returns { head (nodes for the header's actions), filled(on) (setFill calls it), full(), dispose() }.
 */
export function attachFillWindow(p) {
  let on = false, full = false, disposed = false, kept = null, growTimer = 0;
  const icon = el('span', { class: 'cw-full-folder', 'aria-hidden': 'true' }); icon.innerHTML = FOLDER;
  const where = el('span', { class: 'cw-full-where' });
  const crumb = el('span', { class: 'cw-full-crumb', hidden: true }, [icon, el('span', { class: 'cw-full-name', text: 'Workspace' }),
    el('span', { class: 'cw-full-slash', text: '/', 'aria-hidden': 'true' }), where]);
  const back = el('button', { type: 'button', class: 'cw-full-back', hidden: true, 'aria-keyshortcuts': 'Escape' },
    [el('span', { text: 'Back to the chat' }), el('kbd', { class: 'cw-full-key', text: 'Esc' })]);
  back.onclick = () => p.unfill();
  const scopeHead = el('div', { class: 'cw-full-scope-head', text: 'Scope' });
  let side = null;

  desktopStates(p.sessionId).then(found => { if (!disposed) on = found.fill_window; });

  const layout = () => p.root.closest('.chat-layout');
  function enter() {
    full = true;
    where.textContent = p.where() || '';
    crumb.hidden = false; back.hidden = false;
    p.root.classList.add('cw-full');
    layout()?.classList.add('cw-full-on');
    p.changesView.before(scopeHead);
    side ||= p.working.sidePanel();
    p.root.append(side);
    clearTimeout(growTimer);
    if (!reduced()) {
      const panel = p.root.closest('.chat-side-panel');
      panel?.classList.add('cw-growing');
      growTimer = setTimeout(() => panel?.classList.remove('cw-growing'), 420);
    }
    hideKept();
    p.render();
  }
  function leave() {
    if (!full) return;
    full = false;
    crumb.hidden = true; back.hidden = true;
    p.root.classList.remove('cw-full');
    layout()?.classList.remove('cw-full-on');
    p.root.closest('.chat-side-panel')?.classList.remove('cw-growing');
    scopeHead.remove(); side?.remove();
    p.render();
    showKept();
  }
  // Escape goes back to the chat, unless something inside the card uses it first (a note card, a menu, a popup).
  const onKey = event => {
    if (!full || event.key !== 'Escape' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (p.root.querySelector('.wf-pop, .wf-note-card, .cm-panels, .cm-tooltip') || document.querySelector('.cw-root-menu:not([hidden]), [role="menu"]:not([hidden]) :focus')) return;
    // Caught on the way down: the side panel would otherwise take the same Escape and close the Workspace altogether.
    event.preventDefault(); event.stopPropagation();
    p.unfill();
  };
  document.addEventListener('keydown', onKey, true);

  // -- back in the chat: notes kept, not sent ---------------------------------------------------------------------------
  function hideKept() { kept?.remove(); kept = null; }
  function showKept() {
    hideKept();
    const count = waitingNotes(p.sessionId).length;
    const dock = document.querySelector('.chat-composer-dock');
    if (!count || !dock) return;
    const review = el('button', { type: 'button', class: 'cw-kept-review', text: 'Review' });
    kept = el('div', { class: 'cw-kept', role: 'status' }, [fileMark('passed', { size: 13 }), el('span', { class: 'cw-kept-text', text: `${plural(count, 'note')} kept, not sent` }), review]);
    review.onclick = () => { hideKept(); p.working.openNotes(); };
    dock.prepend(kept);
  }
  const stop = watchFiles(p.sessionId, change => {
    if (change.kind !== 'notes' || !kept) return;
    const count = waitingNotes(p.sessionId).length;
    if (!count) hideKept(); else kept.querySelector('.cw-kept-text').textContent = `${plural(count, 'note')} kept, not sent`;
  });

  return {
    head: [crumb, back],
    /** setFill(on) was called. */
    filled(isOn) { if (isOn && on) enter(); else leave(); },
    full: () => full,
    dispose() {
      disposed = true; clearTimeout(growTimer);
      if (full) { full = false; p.root.classList.remove('cw-full'); layout()?.classList.remove('cw-full-on'); scopeHead.remove(); side?.remove(); }
      crumb.remove(); back.remove(); hideKept(); stop(); document.removeEventListener('keydown', onKey, true);
    },
  };
}
