// "Kairos working on files" (2.4.0 Chats, approved by David 2026-12-17; Designs/Chats spec, items 1-4): the rules, with
// no page in them. chatTurnCard.js (1A, the card under a reply), chatWorkingFiles.js (the Workspace parts: This turn,
// Following, the marks, line notes) and chatFileMarks.js draw them; scripts/test_chat_working_files.cjs checks them.
import { activity } from './chatWorkModel.js';

// -- 3A: a file's state, a mark at the end of its row -------------------------------------------------------------------
// The live feed's file_status rows (services/chat_file_status.py) say one of eight things; the design draws five marks.
// A file not saved is a failure the person must look at; an interrupted write says no more than "saved" would.
const STATES = {
  writing: { mark: 'pen', word: 'writing' },
  saved: { mark: 'dot', word: 'saved' },
  unchanged: { mark: 'dot', word: 'saved' },
  interrupted: { mark: 'dot', word: 'interrupted' },
  checking: { mark: 'ring', word: 'checking' },
  passed: { mark: 'tick', word: 'passed' },
  failed: { mark: 'fail', word: 'failed' },
  not_saved: { mark: 'fail', word: 'not saved' },
};
/** The mark and its word for a file_status status, or null for none. */
export const markFor = status => STATES[status] || null;
/** What a screen reader hears for a row: "Hero.jsx, failed". */
export const markLabel = (name, status) => (markFor(status) ? `${name}, ${markFor(status).word}` : name);

const base = path => String(path || '').split(/[\\/]/).filter(Boolean).pop() || '';

/**
 * The files of a chat's newest turn as the feed tells it: `apply(packet)` takes a file_status packet ({seq, files,
 * closed}), `reset(snapshot)` the read of GET .../workspace/file-status. A packet older than what is held is dropped.
 */
export function statusBook() {
  let rows = new Map(), seq = 0, turnId = null, running = false;
  const book = {
    get turnId() { return turnId; },
    get running() { return running; },
    get seq() { return seq; },
    reset(snapshot = {}) {
      rows = new Map(); seq = Number(snapshot.seq) || 0; turnId = snapshot.turnId ?? null; running = !!snapshot.running;
      for (const row of snapshot.files || []) rows.set(row.key, { ...row });
    },
    apply(packet = {}) {
      if (packet.turnId && packet.turnId !== turnId) { rows = new Map(); seq = 0; turnId = packet.turnId; running = true; }
      if (Number(packet.seq) && Number(packet.seq) <= seq) return false;
      seq = Number(packet.seq) || seq;
      for (const key of packet.closed || []) rows.delete(key);
      for (const row of packet.files || []) rows.set(row.key, { ...row });
      return true;
    },
    ended() { running = false; },
    rows: () => [...rows.values()],
    /** The row for a file in a root (by its path), or for a bare name while the write is still unconfirmed. */
    of(root, path) {
      let found = null;
      for (const row of rows.values()) {
        if (row.path && row.path === path && (!root || !row.root || row.root === root)) return row;
        if (!row.path && row.name && row.name === base(path)) found = row;
      }
      return found;
    },
    /** "Now editing": the file being written, else the newest one saved while the turn runs. */
    nowEditing() {
      const list = [...rows.values()];
      return list.filter(row => row.status === 'writing').pop() || (running ? list.filter(row => row.path).pop() : null) || null;
    },
  };
  return book;
}

// -- 1A: one card per turn ------------------------------------------------------------------------------------------
// Area colours in order (the board's gold, sage and blue, then the reference's rose and lilac); a sixth is "other".
export const AREA_TONES = ['gold', 'sage', 'blue', 'rose', 'lilac', 'faint'];
/** An area's name as a person reads it: the folder's own name with a capital, "Top level" for the root's own files. */
export function areaLabel(area) {
  if (area === '.') return 'Top level';
  if (area === 'other') return 'Other';
  const name = String(area || '');
  return name.charAt(0).toUpperCase() + name.slice(1);
}
/**
 * The areas in a stable order: the ones already shown keep their place (and colour), new ones follow in the server's
 * order. Counts update in place during a burst of writes and nothing re-sorts under the pointer.
 */
export function stableAreas(previous = [], next = []) {
  const byName = new Map(next.map(area => [area.area, area]));
  const kept = previous.filter(area => byName.has(area.area)).map(area => byName.get(area.area));
  const added = next.filter(area => !previous.some(old => old.area === area.area));
  return [...kept, ...added].map((area, index) => ({ ...area, tone: AREA_TONES[Math.min(index, AREA_TONES.length - 1)] }));
}
/** Each area's share of the bar, by file count: fractions that add up to 1 (an empty turn has none). */
export function barShares(areas = []) {
  const total = areas.reduce((sum, area) => sum + (area.files || 0), 0);
  return total ? areas.map(area => (area.files || 0) / total) : [];
}
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "+57 −6" */
export const lineCounts = (added, removed) => `+${added || 0} −${removed || 0}`;
/** "1m 48s", "12s". */
export function elapsedLabel(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}
/**
 * The card's first line: what Kairos is doing while it works ("Editing Ring.jsx"), what it did once over ("Edited
 * 12 files"). The turn has no title of its own, so these are the work line's own words.
 */
export function cardTitle(steps = [], { running = false, files = 0 } = {}) {
  if (running) return activity(steps);
  const edits = steps.filter(step => step.kind === 'edit' && step.ok !== false);
  if (files > 1 || edits.length !== 1) return `Changed ${plural(files || edits.length, 'file')}`;
  return `Edited ${base(edits[0].target) || 'a file'}`;
}

// A file to look at again: its check failed, it was not saved or the write was cut short, or the workspace could only
// guess that this turn changed it (a shell command, or two turns at once). Review and Failed may overlap.
const REVIEW_STATES = new Set(['failed', 'not_saved', 'interrupted']);
export const needsReview = (file, status) => REVIEW_STATES.has(status) || !!file?.uncertain || !!file?.via_shell;
export const hasFailed = status => status === 'failed' || status === 'not_saved';
/** The three filters' counts ("All 12 / Review 2 / Failed 1"); `statusOf(file)` gives its file_status status. */
export function filterCounts(files = [], statusOf = () => null) {
  let review = 0, failed = 0;
  for (const file of files) {
    const status = statusOf(file);
    if (needsReview(file, status)) review++;
    if (hasFailed(status)) failed++;
  }
  return { all: files.length, review, failed };
}
export function filtered(files = [], filter = 'all', statusOf = () => null) {
  if (filter === 'review') return files.filter(file => needsReview(file, statusOf(file)));
  if (filter === 'failed') return files.filter(file => hasFailed(statusOf(file)));
  return files;
}
/** An open area's files: the first `limit` and how many fold into "4 more". */
export function foldFiles(files = [], limit = 3, open = false) {
  return open || files.length <= limit + 1 ? { shown: files, more: 0 } : { shown: files.slice(0, limit), more: files.length - limit };
}

/** The checks a turn ran (check steps: a test, lint or build command) and how they ended, from its file rows. */
export function checkTally(rows = [], steps = []) {
  const calls = new Map();
  for (const row of rows) if (row.check) calls.set(row.check, row.status);
  const byStep = new Map(steps.map(step => [step.id, step]));
  let failed = 0, passed = 0, running = null;
  for (const [call, status] of calls) {
    if (status === 'checking') running = byStep.get(call) || { id: call, target: '' };
    else if (status === 'failed') failed++;
    else if (status === 'passed') passed++;
  }
  return { failed, passed, running, ran: calls.size > 0 };
}
/** "1 failed check · 41 passed", "3 checks passed". */
export function checkLine({ failed = 0, passed = 0 } = {}) {
  if (failed) return [`${plural(failed, 'failed check')}`, passed ? `${passed} passed` : ''].filter(Boolean).join(' · ');
  return passed ? `${plural(passed, 'check')} passed` : '';
}

// -- 2: Following -----------------------------------------------------------------------------------------------------
/**
 * Following: on while a turn runs, off when nothing runs; it pauses by itself when the person takes the editor (picks
 * another file or tab, scrolls, selects lines, starts a note) and the chip offers "Follow again". The person's own
 * Paused holds for the rest of the turn; a new turn follows again.
 */
export function followState() {
  let on = false, paused = false, byItself = false, turn = null;
  return {
    get following() { return on && !paused; },
    get paused() { return on && paused; },
    get chip() { return on && paused && byItself; },
    get on() { return on; },
    turnStarted(id) { if (id !== turn) { turn = id; paused = false; byItself = false; } on = true; },
    turnEnded() { on = false; paused = false; byItself = false; },
    pause({ auto = false } = {}) { if (!on || paused) return false; paused = true; byItself = auto; return true; },
    resume() { if (!on) return false; paused = false; byItself = false; return true; },
    toggle() { return paused ? this.resume() : this.pause(); },
  };
}

/**
 * The line being written: the first line that differs between the text before and after a write, and the last, or
 * null when nothing differs. Following keeps it in view.
 */
export function changedLines(before, after) {
  if (before == null || before === after) return null;
  const a = String(before).split('\n'), b = String(after).split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  if (start === a.length && start === b.length) return null;
  let endA = a.length - 1, endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB--; }
  return { from: start + 1, to: Math.max(start + 1, endB + 1) };
}

// -- 4A: line notes --------------------------------------------------------------------------------------------------
/** A revision as the screens name it: the first seven characters of the file's blob id (as git shortens a commit). */
export const revision = blob => String(blob || '').slice(0, 7);
/** "lines 5–6", "line 18". */
export const linesLabel = (start, end) => (start === end ? `line ${start}` : `lines ${start}–${end}`);
/** "5–6", "18": the queue's short form. */
export const linesShort = (start, end) => (start === end ? String(start) : `${start}–${end}`);
/** The key that adds a note: N when the editor is read only (it types nothing there), Alt+N where it is editable
 * (Cmd+Option+N on a Mac, by the key's place, since Option+N is a dead key there). */
export function isNoteKey(event, { editable = false, mac = false } = {}) {
  if (!event || event.repeat || event.shiftKey) return false;
  const n = event.code === 'KeyN' || String(event.key).toLowerCase() === 'n';
  if (!n) return false;
  if (!editable) return !event.ctrlKey && !event.metaKey && !event.altKey;
  return mac ? event.metaKey && event.altKey && !event.ctrlKey && event.code === 'KeyN'
    : event.altKey && !event.ctrlKey && !event.metaKey;
}
export const noteKeyHint = ({ editable = false, mac = false } = {}) => (editable ? (mac ? 'Select lines, then ⌘⌥N' : 'Select lines, then Alt+N') : 'Select lines, then N');

/**
 * What "Move to 7–8" may offer once the file changed under a note: the server's check says "same" (nothing to ask),
 * "moved" (the lines are found once elsewhere: Compare, Keep, Move) or "changed" (gone, changed or found twice: only
 * Compare and Keep). Never a guess.
 */
export function conflictChoices(result) {
  if (!result || result.status === 'same') return null;
  if (result.status === 'moved') return { compare: true, keep: true, move: { start: result.start, end: result.end } };
  return { compare: true, keep: true, move: null, reason: result.reason || '' };
}

/** Every waiting note as one message for the chat, in the order they were written. */
export function notesMessage(notes = []) {
  const parts = notes.map((note, index) => {
    const quote = (note.anchor?.selected || []).map(line => `    ${line}`).join('\n');
    return `${index + 1}. ${note.anchor.path}, ${linesLabel(note.anchor.start, note.anchor.end)} (revision ${revision(note.anchor.base)})`
      + (quote ? `\n${quote}` : '') + `\n   ${note.text.trim().split('\n').join('\n   ')}`;
  });
  return `${notes.length === 1 ? 'A note' : `${notes.length} notes`} on the code:\n\n${parts.join('\n\n')}`;
}
