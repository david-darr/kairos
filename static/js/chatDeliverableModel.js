// One card for each thing Kairos makes (2.4.0 Chats item 5A): the pure rules of chatDeliverableCard.js, no DOM.
// Tested by scripts/test_chat_deliverable_card.cjs.
const KIND = { app: 'code', code: 'code', document: 'document', diagram: 'design', design: 'design', video: 'video' };
const ACTION = { document: 'Export', design: 'Compare', video: 'Studio', code: 'Run' };

/** The card's kind from a make's type, a design or a video. */
export const deliverableKind = type => KIND[type] || 'document';
export const kindAction = kind => ACTION[kind] || '';
/** A revision as each kind names it (the boards): a document "r3", code "v4", a design "Draft 5", a video "Cut 3". */
export const revisionName = (kind, n) => ({ document: 'r', code: 'v', design: 'Draft ', video: 'Cut ' }[kind] || 'r') + n;
/** Line 1's left words: "DOCUMENT · R3", "CODE · V4", "DESIGN · FINAL · R6" once the newest revision is named (kept), "CODE · STARTING". */
export function revisionLine({ kind, latest = 0, named = false, starting = false } = {}) {
  const word = kind.toUpperCase();
  if (starting || !latest) return `${word} · STARTING`;
  return named ? `${word} · FINAL · R${latest}` : `${word} · ${revisionName(kind, latest).toUpperCase()}`;
}
/** The line under a revision that failed to render (Designs/Chats 5A): the last good one stays and says so. */
export const failedNote = n => `Draft ${n} couldn't render. Showing draft ${Math.max(1, n - 1)}.`;
/**
 * What the card shows in the three states of item 5A that are not "Saved" (pure; the card draws it):
 *   starting  grey placeholder, "KIND · STARTING", the writing mark with progress, Stop
 *   draft     the picture with a small "Draft" label, "KIND · DRAFT n", Open only
 *   failed    the last good picture, the failed mark with failedNote(n), Retry and Open
 * Anything else (or no state) is the saved card, which the card builds itself.
 */
export function stateView({ state, kind, latest = 0, draft = 0, progress = '' } = {}) {
  const word = String(kind || 'document').toUpperCase();
  if (state === 'starting') return { line: `${word} · STARTING`, mark: 'writing', status: progress || 'Writing…', label: '', note: '', actions: ['Stop'] };
  if (state === 'draft') { const n = draft || latest + 1; return { line: `${word} · DRAFT ${n}`, mark: 'checking', status: progress || 'Checking', label: 'Draft', note: '', actions: ['Open'] }; }
  if (state === 'failed') { const n = draft || latest + 1; return { line: `${word} · ${revisionName(kind || 'document', Math.max(1, n - 1)).toUpperCase()}`, mark: 'failed', status: 'Draft failed', label: '', note: failedNote(n), actions: ['Retry', 'Open'] }; }
  return null;
}
/** A video's length from its beats ("0:30"). */
export function videoLength(project) {
  const seconds = Math.round((project?.beats || []).reduce((sum, beat) => sum + (beat.bars || 0), 0) * 240 / (project?.bpm || 120));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
/** A document's first page: its title (the first heading, else the make's title) and its first lines of text. */
export function firstPage(text = '', title = '') {
  const lines = String(text).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const head = lines.findIndex(line => /^#\s+/.test(line));
  const heading = head >= 0 ? lines[head].replace(/^#+\s*/, '') : title;
  const rest = lines.filter((line, index) => index !== head).slice(0, 8).map(line => ({
    heading: /^#{2,}\s+/.test(line), text: line.replace(/^#+\s*/, '').replace(/^[-*]\s+/, '').replace(/[*_`]/g, '') }));
  return { title: heading || title, lines: rest };
}
