// "Kairos working on files" in the Workspace card (2.4.0 Chats, approved by David 2026-12-17; Designs/Chats spec and
// "Working on files" boards, items 1-4). Nothing here adds a panel or a header part: it lives in the existing card.
//   1A  Changes scoped to "This turn" (host feature chat_turn_card): a This turn / Not committed switch, the filters
//       All / Review / Failed, the turn's line with its area bar, the areas (a dot, the name, the count; an open one
//       lists its files with their marks, the rest folded into "4 more"), and a card while a check runs or failed.
//       "Not committed" is today's Changes view, unchanged, under the same switch. The turn card under a reply is
//       chatTurnCard.js; it asks for this view through requestTurnView().
//   2   Following (workspace_following): while a turn runs, Code opens the file Kairos is writing and keeps the line
//       being written in view. A Following / Paused switch at the right end of the tab row; it pauses by itself when
//       the person picks another file or tab, scrolls, selects lines or starts a note, and a chip offers "Follow
//       again". "Following paused" is said once; file changes are never announced.
//   3A  Marks (workspace_file_marks): the file's state at the end of its tree row, after its name on its tab, and in
//       words in the file's foot line (chatFileMarks.js).
//   4A  Line notes (workspace_line_notes): select lines, "Add a line note" (or the key, chatWorkingFilesModel.isNoteKey)
//       opens a card under them; notes wait here ("2 notes") and go together as one chat message. Each is pinned to
//       the version it was written on (the server's anchor, services/chat_line_anchors.py); when the file changes the
//       note does not move: a "<file> changed" card offers Compare, "Keep on <rev>" and, only when the same text is
//       found once, "Move to 7–8". Nothing is guessed and nothing is sent by itself; closing the card keeps them.
// The live states come from the feed's file_status packets (chatStream.js 'kairos:file-status'), read again on open
// (GET .../workspace/file-status). The rules are chatWorkingFilesModel.js; the styles ../css/chat-working-files.css.
import { api, el, toast } from './api.js';
import * as chatStream from './chatStream.js';
import { fileMark, PEN } from './chatFileMarks.js';
import * as M from './chatWorkingFilesModel.js';
import { createBatcher, merge } from './changeBatch.js';
import { desktopStateNow } from './chatWorkspaceFill.js';

// -- the hub: one per chat, kept while this window is open -------------------------------------------------------------
const OFF = { turn_card: false, following: false, file_marks: false, line_notes: false };
const featureReads = new Map();
const enc = encodeURIComponent;
/** Which of the four screens this Kairos shows for a chat (all off when the route is missing or refuses). */
export function workingFeatures(sessionId) {
  if (!sessionId) return Promise.resolve(OFF);
  if (!featureReads.has(sessionId)) {
    featureReads.set(sessionId, api(`/api/sessions/${enc(sessionId)}/workspace/working-files`, { cache: 'no-store' })
      .then(found => ({ ...OFF, ...(found || {}) }), error => { if (!/^404\b/.test(error?.message || '')) featureReads.delete(sessionId); return OFF; }));   // a failed read is asked again
  }
  return featureReads.get(sessionId);
}
/** Read the screens again (a host feature was switched; the UI checks use it). */
export function forgetWorkingFeatures() { featureReads.clear(); }

const hubs = new Map();
function hubFor(sessionId) {
  let hub = hubs.get(sessionId);
  if (!hub) {
    hub = { book: M.statusBook(), listeners: new Set(), notes: [], checkpoints: new Map(), pending: null, read: null };
    hubs.set(sessionId, hub);
  }
  return hub;
}
const notify = (sessionId, change) => { for (const listener of [...(hubs.get(sessionId)?.listeners || [])]) listener(change); };
/** Listen to one chat's file states, notes and turn requests: fn({ kind, packet }). Returns the way to stop. */
export function watchFiles(sessionId, fn) {
  const hub = hubFor(sessionId);
  hub.listeners.add(fn);
  return () => hub.listeners.delete(fn);
}
/** The chat's file states (the newest turn's). `read` asks the server for them once (a screen that shows them is on). */
export function fileBook(sessionId, { read = false } = {}) {
  const hub = hubFor(sessionId);
  if (read && !hub.read) {
    hub.read = api(`/api/sessions/${enc(sessionId)}/workspace/file-status`, { cache: 'no-store' }).then(snapshot => {
      // A packet that came while this was read is newer than it: keep what the packets said.
      if (!hub.book.turnId || (snapshot.turnId === hub.book.turnId && (snapshot.seq || 0) > hub.book.seq)) hub.book.reset(snapshot);
      notify(sessionId, { kind: 'status' });
    }, () => { hub.read = null; });
  }
  return hub.book;
}
/** The checkpoint a live turn's writes were made under (the workspace_changed packets name it), or null. */
export const turnCheckpoint = (sessionId, turnId) => hubs.get(sessionId)?.checkpoints.get(turnId) || null;
/** The notes waiting in a chat's Workspace (kept while this window is open, whether or not the card is). */
export const waitingNotes = sessionId => hubFor(sessionId).notes;
/** Ask the chat's Workspace for one turn's Changes (the turn card): { turn: checkpoint id or 'running', filter }. */
export function requestTurnView(sessionId, scope) {
  hubFor(sessionId).pending = { filter: 'all', ...scope };
  notify(sessionId, { kind: 'turn' });
}

if (typeof document !== 'undefined') {
  document.addEventListener('kairos:file-status', event => {
    const packet = event.detail || {};
    if (!packet.sessionId) return;
    const hub = hubFor(packet.sessionId);
    if (hub.book.apply(packet)) notify(packet.sessionId, { kind: 'status', packet });
  });
  document.addEventListener('kairos:workspace-changed', event => {
    const packet = event.detail || {};
    if (!packet.sessionId) return;
    const hub = hubFor(packet.sessionId);
    if (packet.checkpoint && packet.turnId) hub.checkpoints.set(packet.turnId, packet.checkpoint);
    // A burst of writes repaints once every 100 to 200 ms (workspace_large_repos; changeBatch.js), not once per file.
    if (desktopStateNow(packet.sessionId).large_repos) {
      (hub.batcher ||= createBatcher(batch => notify(packet.sessionId, { kind: 'written', packet: merge(batch) }))).push(packet);
      return;
    }
    notify(packet.sessionId, { kind: 'written', packet });
  });
}

const svg = (size, body, width = 1.7) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const NOTE_ICON = svg(14, '<path d="M5 5h14v10H9l-4 4z"/>');
const PLUS_ICON = svg(14, '<path d="M12 5v14M5 12h14"/>');
const CLOSE_ICON = svg(14, '<path d="M6 6l12 12M18 6L6 18"/>');
const glyph = (html, cls) => { const node = el('span', { class: cls, 'aria-hidden': 'true' }); node.innerHTML = html; return node; };
const baseName = path => String(path || '').split('/').pop();
const folderOf = path => String(path || '').split('/').slice(0, -1).join(' / ');
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');

/** Open the reply step of a failed check in the chat's work strip ("Open the failed check"). */
export function openFailedStep(call) {
  for (const fold of document.querySelectorAll('#chat-messages details.work-earlier')) fold.draw();   // the steps folded away in a long turn
  const step = [...document.querySelectorAll('#chat-messages details.work-step')].reverse().find(node => node.dataset.key === `s${call}`);
  if (!step) { toast('The check is in the reply\'s work above.', 'info'); return; }
  step.closest('details.work-strip')?.setAttribute('open', '');
  for (let fold = step.closest('details.work-group'); fold; fold = fold.parentElement.closest('details.work-group')) fold.open = true;
  step.open = true;
  step.scrollIntoView({ block: 'center' });
  step.querySelector('summary')?.focus({ preventScroll: true });
}

/**
 * The Workspace's working-files parts, for chatWorkspacePane.js. `p` hands over the pane's own parts:
 * { sessionId, base, read, state, root, fileBar, viewBox, editor, status, tree, changesView, view(), openIn(root, path, view),
 *   paintTabs(), paintChanges(), render(), shownTab() }.
 * Every hook is a no-op while its screen is off, so the pane looks as it did.
 */
export function attachWorkingFiles(p) {
  const { sessionId } = p;
  const hub = hubFor(sessionId);
  let on = { ...OFF }, disposed = false;
  const book = fileBook(sessionId);
  const statusOf = (rootId, path) => book.of(rootId, path)?.status || null;
  const live = el('span', { class: 'wf-sr', role: 'status', 'aria-live': 'polite' });
  const say = text => { live.textContent = ''; requestAnimationFrame(() => { live.textContent = text; }); };
  p.root.append(live);

  // -- 2: Following ---------------------------------------------------------------------------------------------------
  const follow = M.followState();
  let followed = null;   // { root, path } Kairos is on
  const followDot = el('span', { class: 'wf-follow-dot', 'aria-hidden': 'true' });
  const followWord = el('span', { class: 'wf-follow-word', text: 'Following' });
  const followButton = el('button', { type: 'button', class: 'wf-follow', 'aria-pressed': 'true', hidden: true }, [followDot, followWord]);
  const notesButton = el('button', { type: 'button', class: 'wf-notes-btn', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', hidden: true },
    [glyph(NOTE_ICON, 'wf-notes-icon'), el('span', { class: 'wf-notes-count' })]);
  const tools = el('div', { class: 'wf-bar-tools' }, [notesButton, followButton]);
  p.fileBar.append(tools);
  const chipName = el('span', { class: 'wf-chip-text' });
  const chipButton = el('button', { type: 'button', class: 'wf-chip-btn', text: 'Follow again' });
  const chip = el('div', { class: 'wf-chip', hidden: true }, [glyph(PEN(13), 'wf-chip-pen'), chipName, chipButton]);
  p.viewBox.append(chip);

  function paintFollow() {
    const shown = on.following && follow.on;
    followButton.hidden = !shown;
    followButton.setAttribute('aria-pressed', String(follow.following));
    followButton.classList.toggle('is-paused', follow.paused);
    followWord.textContent = follow.paused ? 'Paused' : 'Following';
    followButton.title = follow.paused ? 'Paused. Follow Kairos again' : 'Following Kairos. Press to pause';
    followButton.setAttribute('aria-label', follow.paused ? 'Paused: follow Kairos again' : 'Following Kairos');
    chip.hidden = !(shown && follow.chip && followed);
    if (followed) chipName.textContent = `Kairos is on ${baseName(followed.path)}`;
  }
  function pause(auto = true) {
    if (!on.following || !follow.pause({ auto })) return;
    say('Following paused');
    paintFollow();
  }
  function resume() {
    if (!follow.resume()) return;
    paintFollow();
    goFollow();
  }
  followButton.onclick = () => { if (follow.paused) resume(); else pause(false); };
  chipButton.onclick = () => { resume(); };
  // Open the file Kairos is on in Code; the line is put in view once it is read (shown()).
  function goFollow() {
    if (!on.following || !follow.following || !followed || p.state.mode !== 'code') return;
    const tab = p.shownTab();
    if (tab && tab.root === followed.root && tab.path === followed.path) { scrollToWriting(tab); return; }
    p.openIn(followed.root, followed.path, 'code');
  }
  // The person taking the editor pauses following by itself.
  const takes = event => {
    if (!follow.following) return;
    const row = event.target.closest?.('.cw-tab, .cw-row:not(.is-folder)');
    if (!row) return;
    const path = row.classList.contains('cw-tab') ? p.state.tabs.find(tab => tab.key === row.dataset.key)?.path : row.dataset.path;
    if (!followed || path !== followed.path) pause(true);
  };
  p.fileBar.addEventListener('pointerdown', takes, true);
  p.tree.element.addEventListener('pointerdown', takes, true);
  p.tree.element.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') takes(event); }, true);
  p.viewBox.addEventListener('wheel', event => { if (!chip.contains(event.target)) pause(true); }, { passive: true });
  p.viewBox.addEventListener('keydown', event => { if (['PageUp', 'PageDown', 'Home', 'End'].includes(event.key) && (event.ctrlKey || !event.target.closest?.('.cm-content'))) pause(true); });
  const lastText = new Map();   // the text each file had when it was last shown: the line being written is what changed
  const writing = new Map();    // tab key -> { from, to }
  function scrollToWriting(tab) {
    const view = p.view(), range = writing.get(tab.key);
    if (!view || !range || !follow.following) return;
    const cm = p.cmod?.();
    const line = Math.min(range.to, view.state.doc.lines);
    if (!cm || line < 1) return;
    view.dispatch({ effects: cm.EditorView.scrollIntoView(view.state.doc.line(line).from, { y: 'center' }) });
  }

  // -- 3A: marks -----------------------------------------------------------------------------------------------------
  let decorating = false;
  function markTree() {
    if (decorating) return;
    decorating = true;
    for (const row of p.tree.element.querySelectorAll('.cw-row')) {
      row.querySelector(':scope > .wf-mark')?.remove();
      row.classList.remove('has-wf-mark');
      if (!on.file_marks || row.classList.contains('is-folder')) continue;
      const status = statusOf(p.state.rootId, row.dataset.path);
      const mark = fileMark(status, { size: 13, label: baseName(row.dataset.path) });
      if (mark) { row.append(mark); row.classList.add('has-wf-mark'); row.setAttribute('aria-label', M.markLabel(baseName(row.dataset.path), status)); }
    }
    watcher.takeRecords();
    decorating = false;
  }
  const watcher = new MutationObserver(() => { if (on.file_marks) markTree(); });
  watcher.observe(p.tree.element, { childList: true, subtree: true });

  // -- 1A: This turn in Changes ----------------------------------------------------------------------------------------
  // scope: which turn, what is shown (turn or committed), the filter, which areas are open, the areas' stable order.
  let scope = null, turnData = null, turnTicket = 0, areaOrder = [];
  function takePending() {
    if (!hub.pending || !on.turn_card) return;
    const wanted = hub.pending; hub.pending = null;
    const same = scope && scope.turn === wanted.turn;
    scope = { turn: wanted.turn, title: wanted.title || '', filter: wanted.filter || 'all', show: 'turn', open: same ? scope.open : null, more: same ? scope.more : new Set() };
    if (!same) { turnData = null; areaOrder = []; }
    loadTurn();
  }
  // The filled card opens on "This turn" (the board's Scope column): the running turn, else the chat's newest finished
  // one. A scope the person already picked (Review on a turn card) stays.
  async function scopeNewest() {
    if (!on.turn_card || scope || hub.pending) return;
    let turn = chatStream.getInFlight(sessionId)?.status === 'processing' ? 'running' : null;
    if (!turn) {
      const found = await p.read('/changes').catch(() => null);
      const done = (found?.index || found?.turns || []).filter(item => !item.running && item.id);
      turn = done.sort((a, b) => (b.finished || b.created || 0) - (a.finished || a.created || 0))[0]?.id || null;
    }
    if (disposed || !turn || scope || hub.pending) return;
    hub.pending = { turn, filter: 'all', title: '' };
    takePending();
    p.paintChanges();
  }
  async function loadTurn() {
    if (!scope) return;
    const ticket = ++turnTicket;
    const found = await p.read(`/changes?${new URLSearchParams({ root: p.state.rootId || '', turn: scope.turn })}`).catch(error => (/^404\b/.test(error?.message || '') ? null : { failed: true }));
    if (disposed || ticket !== turnTicket || (found?.failed && turnData?.found)) return;   // the files on show stay
    turnData = found || { found: false };
    if (turnData.found) areaOrder = M.stableAreas(areaOrder, turnData.areas || []);
    if (scope.open == null && areaOrder.length) scope.open = new Set([areaOrder[0].area]);
    if (p.state.mode === 'changes' || p.full?.()) p.paintChanges();
  }
  const seg = (items, label, current, pick) => el('span', { class: 'wf-seg', role: 'tablist', 'aria-label': label }, items.map(([id, text]) =>
    el('button', { type: 'button', role: 'tab', class: 'wf-seg-btn', 'data-id': id, 'aria-selected': String(id === current), tabindex: id === current ? '0' : '-1',
      onclick: () => pick(id), onkeydown: event => {
        if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        event.preventDefault();
        const at = items.findIndex(([key]) => key === id), next = items[(at + (event.key === 'ArrowRight' ? 1 : items.length - 1)) % items.length][0];
        pick(next);
        requestAnimationFrame(() => p.changesView.querySelector(`.wf-seg [data-id="${next}"]`)?.focus());
      } }, [text])));
  const showSwitch = () => seg([['turn', 'This turn'], ['committed', 'Not committed']], 'Which changes', scope.show, id => { scope.show = id; p.paintChanges(); });
  const bar = (areas, cls) => el('span', { class: `wf-bar ${cls}`, 'aria-hidden': 'true' }, areas.map(area => el('span', { class: `wf-bar-part tone-${area.tone}`, style: `flex:${area.files} 1 0` })));
  function fileRow(file) {
    const status = statusOf(p.state.rootId, file.path);
    const mark = on.file_marks ? fileMark(status, { size: 14 }) : null;
    const dir = folderOf(file.path);
    return el('button', { type: 'button', class: 'wf-file', 'data-path': file.path, title: file.path,
      'aria-label': `${M.markLabel(baseName(file.path), on.file_marks ? status : null)}${dir ? `, in ${dir}` : ''}, ${M.lineCounts(file.added, file.removed)}`,
      onclick: () => { pause(true); p.openIn(p.state.rootId, file.path, 'code'); } },
    [el('span', { class: 'wf-file-mark' }, mark ? [mark] : []), el('span', { class: 'wf-file-name', text: baseName(file.path) }),
      dir ? el('span', { class: 'wf-file-dir', text: dir }) : null, el('span', { class: 'wf-gap' }),
      el('span', { class: 'wf-file-lines', text: file.added == null ? 'new' : `+${file.added}${file.removed ? ` −${file.removed}` : ''}` })].filter(Boolean));
  }
  function checkCard(steps) {
    const tally = M.checkTally(book.rows(), steps);
    if (!tally.running && !tally.failed) return null;
    const failedCall = book.rows().find(row => row.status === 'failed' && row.check)?.check;
    const name = tally.running ? (tally.running.target || 'a check') : (steps.find(step => step.id === failedCall)?.target || 'a check');
    const done = tally.failed + tally.passed;
    return el('div', { class: `wf-check${tally.running ? ' is-running' : ''}` }, [
      el('span', { class: 'wf-check-head' }, [tally.running ? fileMark('checking', { size: 12 }) : fileMark('failed', { size: 13 }),
        el('span', { class: 'wf-check-name', text: tally.running ? `Checking: ${name}` : `A check failed: ${name}` }), el('span', { class: 'wf-gap' }),
        el('span', { class: 'wf-check-count', text: tally.running ? (done ? `${done} of ${done + 1}` : 'Running') : M.checkLine(tally) })]),
      el('span', { class: 'wf-check-track', 'aria-hidden': 'true' }, [el('span', { class: 'wf-check-fill', style: tally.running ? '' : 'width:100%' })]),
      failedCall ? el('span', {}, [el('button', { type: 'button', class: 'wf-check-open', text: 'Open the failed check', onclick: () => openFailedStep(failedCall) })]) : null].filter(Boolean));
  }
  function paintTurn() {
    const files = turnData?.turn?.files || [];
    const status = file => statusOf(p.state.rootId, file.path);
    const counts = M.filterCounts(files, status);
    const filters = seg([['all', `All ${counts.all}`], ['review', `Review ${counts.review}`], ['failed', `Failed ${counts.failed}`]], 'Show', scope.filter, id => { scope.filter = id; p.paintChanges(); });
    const head = el('div', { class: 'wf-turn-head' }, [showSwitch(), el('span', { class: 'wf-gap' }), filters]);
    if (!turnData) { p.changesView.replaceChildren(el('div', { class: 'wf-turn' }, [head, el('p', { class: 'cw-message', text: 'Loading…' })])); return; }
    if (!turnData.found || !files.length) {
      p.changesView.replaceChildren(el('div', { class: 'wf-turn' }, [head, el('p', { class: 'cw-message', text: turnData.failed ? 'The changes could not be read. They are read again after the next reply.' : 'This turn changed no file in this folder.' })]));
      return;
    }
    const entry = chatStream.getInFlight(sessionId);
    const steps = entry?.toolSteps ? stepsOf(entry.toolSteps) : [];
    const totals = turnData.totals || {};
    const title = turnTitle();
    const summary = el('div', { class: 'wf-turn-sum' }, [el('span', { class: 'wf-turn-line', text: [title, M.plural(totals.files || files.length, 'file'), M.lineCounts(totals.added, totals.removed)].filter(Boolean).join(' · ') }),
      el('span', { class: 'wf-gap' }), bar(areaOrder, 'wf-turn-bar-mini')]);
    const shownFiles = new Set(M.filtered(files, scope.filter, status).map(file => file.path));
    const list = el('div', { class: 'wf-areas', role: 'list' });
    for (const area of areaOrder) {
      const inArea = files.filter(file => file.area === area.area && shownFiles.has(file.path));
      if (scope.filter !== 'all' && !inArea.length) continue;
      const open = scope.open?.has(area.area) || scope.filter !== 'all';
      const head = el('button', { type: 'button', class: `wf-area${open ? ' is-open' : ''}`, 'aria-expanded': String(open), 'data-area': area.area,
        onclick: () => { if (scope.open.has(area.area)) scope.open.delete(area.area); else scope.open.add(area.area); p.paintChanges(); } },
      [el('span', { class: `wf-dot tone-${area.tone}`, 'aria-hidden': 'true' }), el('span', { class: 'wf-area-name', text: M.areaLabel(area.area) }),
        el('span', { class: 'wf-area-count', text: M.plural(scope.filter === 'all' ? area.files : inArea.length, 'file') })]);
      list.append(el('div', { role: 'listitem', class: 'wf-area-group' }, [head, ...(open ? (() => {
        const fold = M.foldFiles(inArea, 3, scope.more.has(area.area));
        return [...fold.shown.map(fileRow), ...(fold.more ? [el('button', { type: 'button', class: 'wf-more', text: `${fold.more} more`, onclick: () => { scope.more.add(area.area); p.paintChanges(); } })] : [])];
      })() : [])]));
    }
    const check = on.file_marks ? checkCard(steps) : null;
    const where = p.state.roots.find(item => item.id === p.state.rootId);
    const foot = el('div', { class: 'cw-status-bar wf-turn-foot' }, [el('span', { class: 'wf-turn-where', text: [where?.kind === 'vault' ? 'Vault' : where?.label, where?.branch].filter(Boolean).join(' · ') }),
      el('span', { class: 'cw-status-end', text: turnData.turn?.running ? 'This turn, so far' : 'This turn' })]);
    const held = p.changesView.contains(document.activeElement) ? document.activeElement : null;
    const keep = held?.dataset.path ? `.wf-file[data-path="${CSS.escape(held.dataset.path)}"]` : held?.dataset.area ? `.wf-area[data-area="${CSS.escape(held.dataset.area)}"]` : null;
    const scroll = p.changesView.querySelector('.wf-turn-body')?.scrollTop || 0;
    const body = el('div', { class: 'wf-turn-body' }, [summary, list, check].filter(Boolean));
    p.changesView.replaceChildren(el('div', { class: 'wf-turn' }, [head, body]), foot);
    body.scrollTop = scroll;
    if (keep) p.changesView.querySelector(keep)?.focus({ preventScroll: true });
  }
  const stepsOf = packets => {
    const byId = new Map();
    for (const packet of packets) {
      const step = byId.get(packet.id) || { id: packet.id, kind: packet.kind, target: '' };
      if (packet.summary) step.target = packet.summary;
      if (packet.kind) step.kind = packet.kind;
      if (packet.output) step.output = String(packet.output);
      byId.set(packet.id, step);
    }
    return [...byId.values()];
  };
  const turnTitle = () => scope?.title || '';

  // -- 4A: line notes ------------------------------------------------------------------------------------------------
  const notes = hub.notes;
  const addNote = el('button', { type: 'button', class: 'wf-add-note' }, [glyph(PLUS_ICON, 'wf-add-icon'), el('span', { text: 'Add a line note' })]);
  const noteHint = el('span', { class: 'wf-note-hint' });
  const noteBar = el('div', { class: 'wf-notebar', hidden: true }, [addNote, el('span', { class: 'wf-gap' }), noteHint]);
  p.status.before(noteBar);
  let draft = null;     // { key, root, path, name, start, end, anchor, card, text }
  let popup = null;     // the notes card or a "changed" card, under the notes button
  let kitFor = null, kit = null;
  function noteKit(cm) {
    if (kitFor === cm) return kit;
    const setDraft = cm.StateEffect.define();
    const grew = cm.StateEffect.define();
    // The space around the card is the slot's (the editor does not count a margin). In a short file the editor does not see
    // that the card grew, so the card is then given anew with its height, in the same place on the page: every line keeps
    // its number beside it, and the note keeps its focus.
    class Card extends cm.WidgetType {
      constructor(node, id, tall = 0) { super(); this.node = node; this.id = id; this.tall = tall; }
      eq(other) { return other.id === this.id && other.tall === this.tall; }
      toDOM(view) {
        const slot = el('div', { class: 'wf-note-slot' }, [this.node]);
        let tall = 0;
        slot.sized = new ResizeObserver(() => {
          const now = slot.offsetHeight, before = tall;
          if (!now || now === before) return;
          tall = now;
          if (before) view.dispatch({ effects: grew.of(now) });
        });
        slot.sized.observe(slot);
        return slot;
      }
      updateDOM(slot) { return slot.contains(this.node); }
      destroy(slot) { slot.sized?.disconnect(); }
      ignoreEvent() { return true; }
    }
    const resized = (value, tall) => {
      for (const at = value.iter(); at.value; at.next()) {
        const card = at.value.spec.widget;
        if (card) return value.update({ filter: (from, to, mark) => !mark.spec.widget, add: [cm.Decoration.widget({ widget: new Card(card.node, card.id, tall), block: true, side: 1 }).range(at.from)] });
      }
      return value;
    };
    const field = cm.StateField.define({
      create: () => cm.Decoration.none,
      update(value, transaction) {
        for (const effect of transaction.effects) if (effect.is(setDraft)) return effect.value;
        value = value.map(transaction.changes);
        for (const effect of transaction.effects) if (effect.is(grew)) value = resized(value, effect.value);
        return value;
      },
      provide: f => cm.EditorView.decorations.from(f),
    });
    kitFor = cm; kit = { setDraft, Card, field };
    return kit;
  }
  const editable = () => !!p.state.repoActions;
  const paintHint = () => { noteHint.textContent = M.noteKeyHint({ editable: editable(), mac: isMac() }); };
  function paintNotesButton() {
    paintSide();
    notesButton.hidden = !on.line_notes || !notes.length;
    notesButton.querySelector('.wf-notes-count').textContent = M.plural(notes.length, 'note');
    notesButton.setAttribute('aria-label', `${M.plural(notes.length, 'note')} for Kairos, not sent`);
  }
  function selectedLines(view) {
    const { from, to } = view.state.selection.main, doc = view.state.doc;
    const start = doc.lineAt(from).number;
    let end = doc.lineAt(to).number;
    if (to > from && to === doc.line(end).from && end > start) end--;
    return { start, end };
  }
  // A note belongs to the folder its file was read from. A root's id stays when the chat gets another folder, so the note
  // keeps the real path: while its folder is not the one shown under that id it waits here, to read, and is not sent.
  // The same folder under another id (the vault made the chat's folder) takes its waiting notes along.
  const belongs = note => {
    const roots = p.state.roots, here = roots.find(item => item.id === note.root);
    if (!note.folder || !roots.length || (here && (!here.path || here.path === note.folder))) return true;
    const home = note.key ? null : roots.find(item => item.path === note.folder);
    if (home) note.root = home.id;
    return !!home;
  };
  const sendable = () => notes.filter(belongs);
  const otherFolder = error => { if (/^409:/.test(error?.message || '')) p.refresh?.(); };
  function sendButton() {
    const count = sendable().length;
    const send = el('button', { type: 'button', class: 'wf-btn is-gold wf-send', text: count ? `Send ${M.plural(count, 'note')}` : 'Send', disabled: !count });
    send.onclick = () => sendNotes(send);
    return send;
  }
  // A note being written whose folder is not shown any more waits with the others, as when Kairos writes to its file.
  const setAside = ({ id, root, folder, path, name, anchor }, text) => { if (text) { notes.push({ id, root, folder, path, name, anchor, text }); notify(sessionId, { kind: 'notes' }); } };
  async function startNote() {
    const view = p.view(), tab = p.shownTab(), cm = p.cmod?.();
    if (!on.line_notes || !view || !tab || !cm || tab.away || p.state.mode !== 'code') return;
    if (tab.dirty) { toast('Save the file first: a note is pinned to the saved version.', 'info'); return; }
    pause(true);
    closeDraft({ quiet: true });
    const { start, end } = selectedLines(view);
    let anchor;
    try {
      anchor = await api(`${p.base}/comments/anchor`, { method: 'POST', body: JSON.stringify({ root: tab.root, folder: tab.folder || undefined, path: tab.path, start, end }) });
    } catch (error) { otherFolder(error); return; }
    if (disposed || p.shownTab() !== tab) return;
    makeDraft({ key: tab.key, root: tab.root, folder: tab.folder, path: tab.path, name: tab.name, start, end, anchor, id: `n${Date.now()}` });
    placeDraft(view, cm);
    requestAnimationFrame(() => draft?.card.querySelector('textarea').focus());
  }
  // The card of the note being written; `words` is what it already said when the Workspace went and came back.
  function makeDraft({ key, root, folder, path, name, start, end, anchor, id }, words = '') {
    const text = el('textarea', { class: 'wf-note-text', rows: '2', 'aria-label': `Note on ${name}, ${M.linesLabel(start, end)}`, placeholder: 'What should Kairos change here?' });
    const cancel = el('button', { type: 'button', class: 'wf-btn', text: 'Cancel' });
    const add = el('button', { type: 'button', class: 'wf-btn is-gold', text: 'Add to notes', disabled: !words.trim() });
    text.value = words;
    const card = el('div', { class: 'wf-note-card', role: 'group', 'aria-label': `New note on ${name}` }, [
      el('div', { class: 'wf-note-top' }, [el('span', { class: 'wf-note-where', text: `${name} · ${M.linesLabel(start, end)}` }), el('span', { class: 'wf-gap' }),
        el('span', { class: 'wf-note-pin', text: `Pinned to ${M.revision(anchor.base)}`, title: `The version of the file this note is on (${anchor.base})` })]),
      text,
      el('div', { class: 'wf-note-foot' }, [el('span', { class: 'wf-note-esc', text: 'Esc to close' }), el('span', { class: 'wf-gap' }), cancel, add])]);
    draft = { key, root, folder, path, name, start, end, anchor, card, id };
    text.addEventListener('input', () => { add.disabled = !text.value.trim(); });
    text.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeDraft(); }
      else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !add.disabled) { event.preventDefault(); add.click(); }
    });
    cancel.onclick = () => closeDraft();
    add.onclick = () => {
      const words = text.value.trim();
      if (!words || !draft) return;
      notes.push({ id: draft.id, root: draft.root, folder: draft.folder, path: draft.path, name: draft.name, anchor: draft.anchor, text: words });
      closeDraft();
      paintNotesButton();
      say(`Added to notes. ${M.plural(notes.length, 'note')} waiting.`);
      notify(sessionId, { kind: 'notes' });
    };
  }
  function placeDraft(view, cm) {
    if (!draft || !view) return;
    const { setDraft, Card } = noteKit(cm), doc = view.state.doc;
    const end = Math.min(draft.end, doc.lines), start = Math.min(draft.start, end);
    const ranges = [];
    for (let line = start; line <= end; line++) ranges.push(cm.Decoration.line({ class: 'wf-note-line' }).range(doc.line(line).from));
    ranges.push(cm.Decoration.widget({ widget: new Card(draft.card, draft.id), block: true, side: 1 }).range(doc.line(end).to));
    view.dispatch({ effects: setDraft.of(cm.Decoration.set(ranges, true)) });
  }
  function closeDraft({ quiet = false } = {}) {
    if (!draft) return;
    const view = p.view(), cm = p.cmod?.();
    const was = draft; draft = null;
    if (view && cm && kitFor === cm) view.dispatch({ effects: kit.setDraft.of(cm.Decoration.none) });
    was.card.remove();
    if (!quiet) view?.focus();
  }
  addNote.onclick = () => startNote();

  function closePopup({ back = true } = {}) {
    if (!popup) return;
    popup.remove(); popup = null;
    notesButton.setAttribute('aria-expanded', 'false');
    if (back) notesButton.focus();
  }
  function noteBox(note, index, total) {
    const remove = el('button', { type: 'button', class: 'wf-note-remove', 'aria-label': `Remove the note on ${note.name}`, title: 'Remove this note',
      onclick: () => { notes.splice(notes.indexOf(note), 1); paintNotesButton(); notify(sessionId, { kind: 'notes' }); if (notes.length) openQueue(); else closePopup(); } });
    remove.innerHTML = CLOSE_ICON;
    return el('div', { class: 'wf-note-box', role: 'listitem' }, [
      el('div', { class: 'wf-note-box-top' }, [el('span', { class: 'wf-note-box-file', text: note.name }), el('span', { class: 'wf-note-box-lines', text: `· ${M.linesShort(note.anchor.start, note.anchor.end)}${belongs(note) ? '' : ' · from another folder'}`, ...(belongs(note) ? {} : { title: note.folder }) }),
        el('span', { class: 'wf-gap' }), total ? el('span', { class: 'wf-note-box-of', text: `${index + 1} of ${total}` }) : null, total ? remove : null].filter(Boolean)),
      el('div', { class: 'wf-note-box-text', text: note.text })]);
  }
  function popupCard(title, children, label) {
    closePopup({ back: false });
    const close = el('button', { type: 'button', class: 'wf-pop-close', 'aria-label': 'Close', title: 'Close', onclick: () => closePopup() });
    close.innerHTML = CLOSE_ICON;
    popup = el('div', { class: 'wf-pop', role: 'dialog', 'aria-label': label || title }, [el('div', { class: 'wf-pop-head' }, [el('h3', { class: 'wf-pop-title', text: title }), close]), ...children]);
    popup.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePopup(); } });
    p.editor.append(popup);
    notesButton.setAttribute('aria-expanded', 'true');
    return popup;
  }
  function openQueue() {
    const send = sendButton(), waits = notes.length - sendable().length;
    const card = popupCard('Notes for Kairos', [el('div', { class: 'wf-note-list', role: 'list' }, notes.map((note, i) => noteBox(note, i, notes.length))),
      el('div', { class: 'wf-pop-foot' }, [el('span', { class: 'wf-pop-quiet', text: waits ? `${M.plural(waits, 'note')} from another folder ${waits === 1 ? 'stays' : 'stay'} here` : 'Nothing goes until you send' }), el('span', { class: 'wf-gap' }), send])]);
    requestAnimationFrame(() => send.focus());
    return card;
  }
  notesButton.onclick = () => { if (popup) closePopup(); else openQueue(); };

  // Before anything goes, each note is checked against its file as it is now. One that is not "same" opens its card
  // and nothing is sent.
  async function checkNotes(list) {
    const byRoot = new Map();
    for (const note of list) { const at = `${note.root}:${note.folder || ''}`; if (!byRoot.has(at)) byRoot.set(at, []); byRoot.get(at).push(note); }
    const out = new Map();
    for (const group of byRoot.values()) {
      const answer = await api(`${p.base}/comments/check`, { method: 'POST', toast: false,
        body: JSON.stringify({ root: group[0].root, folder: group[0].folder || undefined, anchors: group.map(note => ({ path: note.anchor.path, base: note.anchor.base, start: note.anchor.start, end: note.anchor.end,
          selected: note.anchor.selected, before: note.anchor.before, after: note.anchor.after })) }) }).catch(error => { otherFolder(error); return null; });
      group.forEach((note, i) => out.set(note.id, answer?.results?.[i] || null));
    }
    return out;
  }
  async function sendNotes(button) {
    const going = sendable();
    if (!going.length) return;
    button.disabled = true;
    const results = await checkNotes(going);
    if (disposed) return;
    // Not checked (another folder now, the folder is gone, no answer): nothing goes, so no note lands on another file.
    if (going.some(note => !results.get(note.id))) { button.disabled = false; toast('Your notes could not be checked against their files. Nothing was sent.', 'info'); return; }
    const moved = going.find(note => results.get(note.id) && results.get(note.id).status !== 'same' && note.kept !== note.anchor.base + results.get(note.id).status);
    if (moved) { button.disabled = false; openChanged(moved, results.get(moved.id)); return; }
    const detail = { sessionId, text: M.notesMessage(going), sent: null };
    document.dispatchEvent(new CustomEvent('kairos:send-workspace-notes', { detail }));
    if (!detail.sent) { button.disabled = false; toast('Open this chat to send its notes.', 'info'); return; }
    if (!(await detail.sent)) { button.disabled = false; return; }
    notes.splice(0, notes.length, ...notes.filter(note => !going.includes(note)));
    paintNotesButton(); closePopup({ back: false });
    say('Notes sent.');
    notify(sessionId, { kind: 'notes' });
  }
  // "Hero.jsx changed": the note stays where it was put until the person moves it. Move is offered only when the same
  // text is found once (the server's "moved"); otherwise Compare and Keep alone.
  async function openChanged(note, result) {
    const choice = M.conflictChoices(result);
    if (!choice) return;
    const now = await p.read(`/file?${new URLSearchParams({ path: note.path, root: note.root })}`).catch(() => null);
    if (disposed || (note.folder && now?.folder && now.folder !== note.folder)) return;
    const nowLines = String(now?.content || '').split('\n');
    const yours = el('div', { class: 'wf-rev is-yours' }, [el('span', { class: 'wf-rev-title', text: 'Your lines' }),
      el('span', { class: 'wf-rev-sub', text: `Revision ${M.revision(note.anchor.base)} · ${M.linesLabel(note.anchor.start, note.anchor.end)}` })]);
    const theirs = el('div', { class: 'wf-rev' }, [el('span', { class: 'wf-rev-title', text: choice.move ? 'The same text now' : 'The same text is not there now' }),
      el('span', { class: 'wf-rev-sub', text: choice.move ? `Revision ${M.revision(now?.base)} · ${M.linesLabel(choice.move.start, choice.move.end)}`
        : `Revision ${M.revision(now?.base)} · ${result.reason || 'the lines changed'}` })]);
    const compareBox = el('div', { class: 'wf-compare', hidden: true }, [
      el('pre', { class: 'wf-compare-old', text: (note.anchor.selected || []).join('\n') }),
      el('pre', { class: 'wf-compare-new', text: choice.move ? nowLines.slice(choice.move.start - 1, choice.move.end).join('\n') : nowLines.slice(note.anchor.start - 1, note.anchor.end).join('\n') || ' ' })]);
    const compare = el('button', { type: 'button', class: 'wf-btn', text: 'Compare', 'aria-expanded': 'false', onclick: () => {
      compareBox.hidden = !compareBox.hidden; compare.setAttribute('aria-expanded', String(!compareBox.hidden)); } });
    const keep = el('button', { type: 'button', class: 'wf-btn', text: `Keep on ${M.revision(note.anchor.base)}`, onclick: () => {
      note.kept = note.anchor.base + result.status; closePopup(); say('The note stays on its lines.'); } });
    const move = choice.move ? el('button', { type: 'button', class: 'wf-btn is-gold', text: `Move to ${M.linesShort(choice.move.start, choice.move.end)}`, onclick: async () => {
      move.disabled = true;
      try {
        note.anchor = await api(`${p.base}/comments/anchor`, { method: 'POST', body: JSON.stringify({ root: note.root, folder: note.folder || undefined, path: note.path, start: choice.move.start, end: choice.move.end }) });
        note.kept = null;
      } catch (error) { otherFolder(error); move.disabled = false; return; }
      closePopup(); say(`The note is on ${M.linesLabel(choice.move.start, choice.move.end)} now.`); notify(sessionId, { kind: 'notes' });
    } }) : null;
    const total = notes.length, index = notes.indexOf(note);
    const card = popupCard(`${note.name} changed`, [
      el('p', { class: 'wf-pop-text', text: 'Kairos wrote to it while your note was open. The note stays where you put it until you move it.' }),
      noteBox(note, index, total > 0 ? total : 0), yours, theirs, compareBox,
      el('div', { class: 'wf-pop-actions' }, [compare, el('span', { class: 'wf-gap' }), keep, move].filter(Boolean)),
      el('p', { class: 'wf-pop-quiet', text: 'Your note is safe. Nothing has been sent.' })], `${note.name} changed under your note`);
    card.classList.add('is-changed');
    requestAnimationFrame(() => (move || keep).focus());
  }
  // Kairos wrote to a file that has a note waiting (or the one being written): check it, and ask when it is not "same".
  // A "changed" card already open is answered first; the notes card gives way to one.
  const asking = () => !!popup?.classList.contains('is-changed');
  let checking = false, missed = [];   // written while a check ran: checked after it
  async function afterWrite(paths) {
    if (!on.line_notes) return;
    if (checking) { missed.push(...paths); return; }
    const touched = sendable().filter(note => paths.some(item => item.path === note.path && (!item.root || item.root === note.root)));
    const open = draft && paths.some(item => item.path === draft.path) ? draft : null;
    if (!touched.length && !open) return;
    checking = true;
    try {
      if (open) {
        const results = await checkNotes([{ id: open.id, root: open.root, folder: open.folder, path: open.path, anchor: open.anchor }]);
        const result = results.get(open.id);
        if (result && result.status !== 'same' && !asking()) {
          // The note being written is kept as written, on its lines, and asked about like a waiting one once added.
          const text = open.card.querySelector('textarea')?.value.trim();
          if (text) {
            const note = { id: open.id, root: open.root, folder: open.folder, path: open.path, name: open.name, anchor: open.anchor, text };
            notes.push(note); closeDraft({ quiet: true }); paintNotesButton(); notify(sessionId, { kind: 'notes' });
            openChanged(note, result);
          }
        }
      }
      const results = await checkNotes(touched);
      const first = touched.find(note => results.get(note.id) && results.get(note.id).status !== 'same' && note.kept !== note.anchor.base + results.get(note.id).status);
      if (first && !asking() && !disposed) openChanged(first, results.get(first.id));
    } finally { checking = false; }
    if (missed.length && !disposed) afterWrite(missed.splice(0));
  }

  // -- keys ------------------------------------------------------------------------------------------------------------
  const onKey = event => {
    if (disposed || !on.line_notes || p.state.mode !== 'code' || event.defaultPrevented) return;
    if (!event.target.closest?.('.cm-editor') || !p.viewBox.contains(event.target) || event.target.closest('.wf-note-card')) return;
    if (!M.isNoteKey(event, { editable: editable(), mac: isMac() })) return;
    event.preventDefault(); event.stopPropagation();
    startNote();
  };
  p.viewBox.addEventListener('keydown', onKey, true);

  // -- live ------------------------------------------------------------------------------------------------------------
  let frame = 0;
  const repaint = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (disposed) return;
      markTree(); p.paintTabs(); paintFollow(); paintFoot(); paintSide();
      if (scope && (p.state.mode === 'changes' || p.full?.()) && scope.show === 'turn') p.paintChanges();
    });
  };
  const stop = watchFiles(sessionId, change => {
    if (disposed) return;
    if (change.kind === 'turn') { takePending(); return; }
    if (change.kind === 'notes') { paintNotesButton(); return; }
    if (change.kind === 'written') {
      afterWrite(change.packet?.paths || []);
      if (scope?.turn === 'running' || (scope && change.packet?.finished)) loadTurn();
      return;
    }
    const reveal = change.packet?.reveal;
    if (reveal?.path) {
      followed = { root: reveal.root || p.state.rootId, path: reveal.path };
      if (on.following && follow.following) goFollow();
    } else {
      const writingNow = book.nowEditing();
      if (writingNow?.path && !followed) followed = { root: writingNow.root || p.state.rootId, path: writingNow.path };
    }
    repaint();
  });
  let lastTurn = chatStream.getInFlight(sessionId)?.turnId || null;
  const stopTurns = chatStream.subscribeState((id, entry) => {
    if (id !== sessionId || disposed) return;
    if (entry?.status === 'processing') { lastTurn = entry.turnId; follow.turnStarted(entry.turnId); if (scope && !scope.turn) scope.turn = 'running'; }
    else {
      follow.turnEnded(); book.ended(); followed = null;
      // The view stays on the turn that was running, by its own id now.
      if (scope?.turn === 'running') { scope.turn = turnCheckpoint(sessionId, entry?.turnId || lastTurn) || 'running'; loadTurn(); }
      else if (scope && turnData?.failed) loadTurn();
      // The jump control says how the turn ended (jumpLatest.js setNotice): files that want a look, or a result to view.
      const rows = book.rows(), review = rows.filter(row => M.needsReview(row, row.status)).length;
      document.dispatchEvent(new CustomEvent('kairos:turn-outcome', { detail: { sessionId, review, done: rows.length > 0 } }));
    }
    paintFollow(); repaint();
  });
  const entryNow = chatStream.getInFlight(sessionId);
  if (entryNow?.status === 'processing') follow.turnStarted(entryNow.turnId);

  // -- the foot line: the file's state in words, and its revision while notes are on ------------------------------------
  const foot = el('span', { class: 'wf-foot', hidden: true });
  function paintFoot() {
    const tab = p.shownTab();
    foot.replaceChildren();
    if (!tab || p.state.mode !== 'code') { foot.hidden = true; p.status.classList.remove('has-wf-foot'); return; }
    const row = on.file_marks ? book.of(tab.root, tab.path) : null;
    const status = row?.status;
    const parts = [];
    if (status) {
      const word = M.markFor(status)?.word || '';
      const step = row.check ? stepsOf(chatStream.getInFlight(sessionId)?.toolSteps || []).find(item => item.id === row.check) : null;
      parts.push(fileMark(status, { size: 13 }), el('span', { class: 'wf-foot-word', text: status === 'failed' && step?.target ? `Failed: ${step.target}` : word.charAt(0).toUpperCase() + word.slice(1) }));
    }
    const data = p.fileData(tab);
    if (on.line_notes && data?.base) parts.push(el('span', { class: 'wf-foot-rev', text: M.revision(data.base), title: `The version on screen (${data.base})` }));
    foot.append(...parts);
    foot.hidden = !parts.length;
    p.status.classList.toggle('has-wf-foot', !foot.hidden);
    if (!foot.isConnected || foot.parentNode !== p.status) p.status.append(foot);
  }

  // -- the filled card's right column (2.4.0 Chats item 6; chatWorkspaceFill.js): the notes waiting, Send, the checks -----
  let side = null;
  function paintSide() {
    if (!side?.isConnected) return;
    const send = sendButton();
    const noteList = notes.length
      ? [el('div', { class: 'wf-note-list', role: 'list' }, notes.map((note, i) => noteBox(note, i, notes.length))), el('div', { class: 'cw-full-send' }, [send])]
      : [el('p', { class: 'cw-full-quiet', text: on.line_notes ? 'Select lines, then N, to leave Kairos a note. Nothing goes until you send.' : 'Line notes are off on this Kairos.' })];
    const entry = chatStream.getInFlight(sessionId);
    const steps = entry?.toolSteps ? stepsOf(entry.toolSteps) : [];
    const tally = M.checkTally(book.rows(), steps);
    const failedRow = book.rows().find(row => row.status === 'failed' && row.check);
    const failedStep = failedRow ? steps.find(step => step.id === failedRow.check) : null;
    const done = tally.failed + tally.passed, total = done + (tally.running ? 1 : 0);
    const checks = total ? [
      el('div', { class: 'cw-full-track', 'aria-hidden': 'true' }, [el('span', { class: 'cw-full-fill', style: `width:${Math.round((tally.passed / total) * 100)}%` })]),
      failedRow ? el('div', { class: 'cw-full-check' }, [el('span', { class: 'cw-full-check-mark' }, [fileMark('failed', { size: 13 })]),
        el('span', { class: 'cw-full-check-words' }, [el('span', { class: 'cw-full-check-name', text: failedRow.name || 'A check' }),
          el('span', { class: 'cw-full-check-detail', text: String(failedStep?.output || '').split('\n').map(line => line.trim()).find(Boolean) || failedStep?.target || 'Failed' })])]) : null,
      failedRow ? el('button', { type: 'button', class: 'cw-full-open', text: 'Open the failed check', onclick: () => openFailedStep(failedRow.check) }) : null].filter(Boolean)
      : [el('p', { class: 'cw-full-quiet', text: 'No checks have run in this turn.' })];
    side.replaceChildren(
      el('section', { class: 'cw-full-notes', 'aria-label': 'Notes for Kairos' }, [el('div', { class: 'cw-full-title' }, [el('span', { text: 'Notes for Kairos' }), el('span', { class: 'wf-gap' }),
        el('span', { class: 'cw-full-count', text: String(notes.length) })]), ...noteList]),
      el('section', { class: 'cw-full-checks', 'aria-label': 'Checks' }, [el('div', { class: 'cw-full-title' }, [el('span', { text: 'Checks' }), el('span', { class: 'wf-gap' }),
        total ? el('span', { class: 'cw-full-count', text: `${tally.passed} of ${total}` }) : null].filter(Boolean)), ...checks]));
  }

  // -- start: which screens are on ----------------------------------------------------------------------------------------
  workingFeatures(sessionId).then(found => {
    if (disposed) return;
    on = { ...OFF, ...found };
    if (on.turn_card || on.following || on.file_marks) fileBook(sessionId, { read: true });
    p.root.classList.toggle('has-wf-notes', on.line_notes);
    paintHint(); paintNotesButton(); paintFollow();
    takePending();
    if (scope && !turnData) loadTurn();   // a scope kept from before the card went
    p.render();
    markTree();
  });

  return {
    /** Changes: true when it drew "This turn" (the pane then draws nothing). */
    paintChanges() {
      if (!on.turn_card || !scope) return false;
      if (scope.show === 'committed') return false;
      paintTurn();
      return true;
    },
    /** After the pane drew today's Changes under a turn scope: the same switch over it. */
    afterChanges() {
      if (!on.turn_card || !scope || scope.show !== 'committed') return;
      p.changesView.prepend(el('div', { class: 'wf-turn-head is-committed' }, [showSwitch()]));
    },
    /** The mark after a tab's name, or null. */
    tabMark(tab) {
      if (!on.file_marks) return null;
      const status = statusOf(tab.root, tab.path);
      return fileMark(status, { size: 13, label: tab.name });
    },
    /** CodeMirror parts every file's editor state carries: the note card's place, and the person selecting lines. */
    extensions(cm) {
      const { field } = noteKit(cm);
      return [field, cm.EditorView.updateListener.of(update => {
        if (update.selectionSet && update.transactions.some(tr => tr.isUserEvent('select'))) pause(true);
      })];
    },
    /** A file is on screen (opened, or read again after a write). */
    shown(tab, data) {
      if (disposed || !tab || !data || data.binary || data.too_large) { paintFoot(); return; }
      const before = lastText.get(tab.key);
      lastText.set(tab.key, data.content);
      const range = M.changedLines(before, data.content);
      if (range) writing.set(tab.key, range);
      noteBar.hidden = !on.line_notes || !!p.shownTab()?.away;   // text of another folder is only there to copy: it cannot be saved, so no note can be pinned to it
      paintHint();
      if (draft && draft.key === tab.key && belongs(draft) && !p.view()?.dom.contains(draft.card)) placeDraft(p.view(), p.cmod());
      if (followed && tab.path === followed.path) scrollToWriting(tab);
      paintFoot();
    },
    /** The filled card's right column (chatWorkspaceFill.js), drawn and kept current here. */
    sidePanel() {
      side ||= el('aside', { class: 'cw-full-side' });
      requestAnimationFrame(paintSide);
      scopeNewest();
      return side;
    },
    /** "Review" on the notes-kept card: the notes, opened over the editor. */
    openNotes() { if (notes.length) openQueue(); },
    /** The foot line was drawn again: the state and revision go back at its end. */
    foot() { if (!disposed) paintFoot(); },
    /** What comes back with the card (chatWorkspacePane.js): the note being written, and the turn Changes was on. */
    keep() {
      const words = draft?.card.querySelector('textarea')?.value || '';
      return { draft: draft && words.trim() ? { ...draft, card: null, words } : null, scope, turn: lastTurn, areaOrder };
    },
    restore(kept) {
      if (kept.draft && !belongs(kept.draft)) { setAside(kept.draft, kept.draft.words.trim()); paintNotesButton(); }
      else if (kept.draft && !draft) makeDraft(kept.draft, kept.draft.words);
      if (!kept.scope || scope || hub.pending) return;
      scope = kept.scope; areaOrder = kept.areaOrder;
      const now = chatStream.getInFlight(sessionId);   // the turn that was running may be over by now
      if (scope.turn === 'running' && (now?.status !== 'processing' || now.turnId !== kept.turn)) scope.turn = turnCheckpoint(sessionId, kept.turn) || 'running';
      if (on.turn_card) loadTurn();
    },
    /** The chat shows another folder under an id it had: a note of the folder before is not on this one's files. */
    foldersChanged() {
      if (draft && !belongs(draft)) { const was = draft, words = draft.card.querySelector('textarea').value.trim(); closeDraft({ quiet: true }); setAside(was, words); }
      closePopup({ back: false });
      paintNotesButton();
    },
    /** Before the editor's text is replaced under a note being written: gives the note its focus and caret back after. */
    holdFocus() {
      const text = document.activeElement;
      if (!draft?.card.contains(text) || text.tagName !== 'TEXTAREA') return () => {};
      const { selectionStart, selectionEnd } = text;
      return () => { if (text.isConnected && document.activeElement !== text) { text.focus({ preventScroll: true }); text.setSelectionRange(selectionStart, selectionEnd); } };
    },
    /** The view is no longer Code, or no file is shown. */
    hidden() { noteBar.hidden = true; foot.hidden = true; p.status.classList.remove('has-wf-foot'); },
    dispose() {
      disposed = true;
      stop(); stopTurns(); watcher.disconnect();
      if (frame) cancelAnimationFrame(frame);
      p.viewBox.removeEventListener('keydown', onKey, true);
      draft = null; popup?.remove(); tools.remove(); chip.remove(); live.remove();
    },
  };
}
