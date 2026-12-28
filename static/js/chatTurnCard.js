// One card for a turn that changed files (2.4.0 Chats, "Kairos working on files" 1A, approved by David 2026-12-17; host
// feature chat_turn_card, on by default). Inside the reply, under its text, in place of the file cards:
//   row 1  a gold code icon, what Kairos is doing ("Editing Ring.jsx"; once over, "Changed 12 files"), the time taken
//   row 2  "12 files · 3 areas", "+57 −6"
//   row 3  one bar per area, its length by file count, in the area's colour (gold, sage, blue, rose, lilac)
//   row 4  while working "Now editing / Ring.jsx" with its mark; when done the areas with their dots and counts
// Under it, "Review 2 files" on the left (only when some need a look) and the turn's checks on the right (only when it
// ran checks). Pressing the card opens the Workspace on Changes scoped to this turn; "Review" opens it with the Review
// filter on. The areas are the server's (GET .../workspace/changes?turn=, at most six); counts change in place and
// never re-sort. The rules: chatWorkingFilesModel.js; styles ../css/chat-working-files.css.
import { api, el } from './api.js';
import { stepsFromLive, stepsFromWork } from './chatWorkModel.js';
import { fileMark } from './chatFileMarks.js';
import { fileBook, requestTurnView, turnCheckpoint, watchFiles, workingFeatures } from './chatWorkingFiles.js';
import { openChatWorkspace } from './chatWorkspacePane.js';
import * as M from './chatWorkingFilesModel.js';

const CODE = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 8l-4 4 4 4M15 8l4 4-4 4"/></svg>';
const NEXT = '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 6l6 6-6 6"/></svg>';
const glyph = (html, cls) => { const node = el('span', { class: cls, 'aria-hidden': 'true' }); node.innerHTML = html; return node; };
const base = path => String(path || '').split(/[\\/]/).filter(Boolean).pop() || '';

// A chat's turns (GET .../workspace/changes), read once per chat while saved replies look for theirs.
const history = new Map();
function turnsOf(sessionId) {
  if (!history.has(sessionId)) history.set(sessionId, api(`/api/sessions/${encodeURIComponent(sessionId)}/workspace/changes`, { cache: 'no-store' }).then(found => found?.index || found?.turns || [], () => []));
  return history.get(sessionId);
}
/** Forget the turns read for a chat (it ran another turn, or the checks switch a fixture). */
export const forgetTurnHistory = sessionId => { if (sessionId) history.delete(sessionId); else history.clear(); };
// The turn a saved reply ran: the finished turn whose end is nearest the reply's own time (within two minutes).
function turnFor(turns, ts) {
  const at = Number(ts) > 1e12 ? Number(ts) / 1000 : Number(ts);
  if (!at) return null;
  let best = null, gap = 120;
  for (const turn of turns) {
    if (turn.running) continue;
    const distance = Math.abs((turn.finished || turn.created || 0) - at);
    if (distance <= gap) { best = turn; gap = distance; }
  }
  return best;
}

/**
 * The card for one reply, mounted into `host` (the reply's file-card place): `update(entry)` while it runs (the feed's
 * entry), `saved(msg)` for a reply read from history. While the screen is off it draws nothing and the file cards stay.
 */
export function mountTurnCard({ sessionId, host, after = null }) {
  const node = el('div', { class: 'wf-turn-card-wrap', hidden: true });
  if (after) after.after(node); else host.prepend(node);
  const state = { running: false, steps: [], startedAt: 0, seconds: null, turn: null, data: null, areas: [], turnId: null, ticket: 0, on: false, saved: false };
  const book = fileBook(sessionId);
  let frame = 0, reading = 0, readTimer = 0;
  const paintSoon = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; paint(); }); };
  const stop = watchFiles(sessionId, change => {
    if (!node.isConnected && !state.running && state.painted) { stop(); return; }
    if (!state.on) return;
    if (change.kind === 'written' && state.running && change.packet?.turnId === state.turnId) readSoon();
    if (change.kind === 'status') paintSoon();
  });
  workingFeatures(sessionId).then(found => { state.on = !!found.turn_card; if (state.on) fileBook(sessionId, { read: true }); host.classList.toggle('has-turn-card', state.on && !node.hidden); paintSoon(); });

  function readSoon() {
    clearTimeout(readTimer);
    readTimer = setTimeout(read, 600);
  }
  async function read() {
    const turn = state.running ? 'running' : state.turn;
    if (!turn || !state.on) return;
    const ticket = ++reading;
    const found = await api(`/api/sessions/${encodeURIComponent(sessionId)}/workspace/changes?${new URLSearchParams({ turn })}`, { cache: 'no-store' }).catch(() => null);
    if (ticket !== reading || !found?.found) { if (found && !found.found && !state.running) { state.data = null; paintSoon(); } return; }
    state.data = found;
    state.areas = M.stableAreas(state.areas, found.areas || []);
    paintSoon();
  }

  function open(filter) {
    requestTurnView(sessionId, { turn: state.running ? 'running' : state.turn, filter, title: title() });
    openChatWorkspace(sessionId, { view: 'changes' });
  }
  const files = () => state.data?.turn?.files || [];
  const title = () => M.cardTitle(state.steps, { running: state.running, files: (state.data?.totals?.files) || files().length });
  const statusOf = file => (state.running || state.live ? book.of(null, file.path)?.status : null) || null;

  function paint() {
    state.painted = true;
    const list = files();
    const show = state.on && list.length > 0;
    node.hidden = !show;
    host.classList.toggle('has-turn-card', show);
    if (!show) { node.replaceChildren(); return; }
    const totals = state.data.totals || {};
    const seconds = state.running ? Math.max(0, Date.now() / 1000 - state.startedAt) : state.seconds;
    const now = state.running ? book.nowEditing() : null;
    const fourth = state.running
      ? el('span', { class: 'wf-tc-now' }, [el('span', { text: 'Now editing' }), el('span', { text: '/' }),
        el('span', { class: 'wf-tc-now-name', text: now ? (now.name || base(now.path)) : 'starting' }), now ? fileMark(now.status, { size: 13 }) : null].filter(Boolean))
      : el('span', { class: 'wf-tc-areas' }, state.areas.map(area => el('span', { class: 'wf-tc-area' }, [el('span', { class: `wf-dot tone-${area.tone}`, 'aria-hidden': 'true' }),
        el('span', { text: `${M.areaLabel(area.area)} ${area.files}` })])));
    const card = el('button', { type: 'button', class: `wf-turn-card${state.running ? ' is-running' : ''}`, 'aria-label': `${title()}. ${M.plural(totals.files || list.length, 'file')} in ${M.plural(state.areas.length, 'area')}, ${M.lineCounts(totals.added, totals.removed)}. Open this turn's changes`,
      onclick: () => open('all') }, [
      el('span', { class: 'wf-tc-row' }, [glyph(CODE, 'wf-tc-icon'), el('span', { class: 'wf-tc-title', text: title() }), el('span', { class: 'wf-gap' }),
        seconds != null ? el('span', { class: 'wf-tc-time', text: M.elapsedLabel(seconds) }) : null].filter(Boolean)),
      el('span', { class: 'wf-tc-row' }, [el('span', { class: 'wf-tc-strong', text: M.plural(totals.files || list.length, 'file') }), el('span', { class: 'wf-tc-faint', text: '·' }),
        el('span', { class: 'wf-tc-strong', text: M.plural(state.areas.length, 'area') }), el('span', { class: 'wf-gap' }), el('span', { class: 'wf-tc-faint', text: M.lineCounts(totals.added, totals.removed) })]),
      el('span', { class: 'wf-bar wf-tc-bar', 'aria-hidden': 'true' }, state.areas.map(area => el('span', { class: `wf-bar-part tone-${area.tone}`, style: `flex:${area.files} 1 0` }))),
      fourth]);
    const counts = M.filterCounts(list, statusOf);
    const tally = state.running || state.live ? M.checkTally(book.rows(), state.steps) : { ran: false };
    const under = el('div', { class: 'wf-tc-under' }, [
      counts.review ? el('button', { type: 'button', class: 'wf-tc-review', onclick: () => open('review') }, [el('span', { text: `Review ${M.plural(counts.review, 'file')}` }), glyph(NEXT, 'wf-tc-next')]) : null,
      el('span', { class: 'wf-gap' }),
      tally.ran && (tally.failed || tally.passed) ? el('span', { class: 'wf-tc-checks' }, [
        tally.failed ? fileMark('failed', { size: 13 }) : fileMark('passed', { size: 13 }),
        el('span', { class: 'wf-tc-check-word', text: tally.failed ? M.plural(tally.failed, 'failed check') : `${M.plural(tally.passed, 'check')} passed` }),
        tally.failed && tally.passed ? el('span', { class: 'wf-tc-faint', text: '·' }) : null,
        tally.failed && tally.passed ? el('span', { class: 'wf-tc-faint', text: `${tally.passed} passed` }) : null].filter(Boolean)) : null].filter(Boolean));
    const held = node.contains(document.activeElement) ? (document.activeElement.classList.contains('wf-tc-review') ? '.wf-tc-review' : '.wf-turn-card') : null;
    node.replaceChildren(card, ...(under.childElementCount > 1 ? [under] : []));
    if (held) node.querySelector(held)?.focus({ preventScroll: true });
  }
  let ticking = 0;
  return {
    node,
    /** The feed's entry of the live reply. */
    update(entry) {
      const running = entry.status === 'processing';
      state.steps = stepsFromLive(entry.toolSteps || []);
      state.turnId = entry.turnId;
      if (!state.startedAt) state.startedAt = entry.startedAt || Date.now() / 1000;
      if (running && !state.running) { state.running = true; state.live = true; readSoon(); if (!ticking) ticking = setInterval(() => { if (!node.isConnected) { clearInterval(ticking); ticking = 0; } else if (state.running) paintSoon(); }, 1000); }
      if (!running && state.running) {
        state.running = false;
        state.seconds = Math.max(0, Date.now() / 1000 - state.startedAt);
        clearInterval(ticking); ticking = 0;
        state.turn = turnCheckpoint(sessionId, entry.turnId);
        forgetTurnHistory(sessionId);
        if (state.turn) read(); else paintSoon();
      }
      paintSoon();
    },
    /** A saved reply: its turn is found among the chat's turns by its time. */
    async saved(msg) {
      state.steps = stepsFromWork(msg.work);
      if (!state.steps.some(step => step.kind === 'edit')) return;
      const found = await workingFeatures(sessionId);
      if (!found.turn_card) return;
      const turn = turnFor(await turnsOf(sessionId), msg.ts ?? msg.timestamp);
      if (!turn) return;
      state.turn = turn.id;
      state.seconds = turn.finished && turn.created ? Math.max(0, turn.finished - turn.created) : null;
      read();
    },
    dispose() { stop(); clearInterval(ticking); clearTimeout(readTimer); if (frame) cancelAnimationFrame(frame); },
  };
}
