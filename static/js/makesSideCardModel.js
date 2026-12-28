// The Makes side card as drawn (2.4.0 Chats item 5B, host feature makes_side_card): the pure words and rules of
// makesSideCard.js. Tested by scripts/test_makes_side_card.cjs.
import { deliverableKind, revisionName } from './chatDeliverableModel.js';

/** The small gold line over the name: "DOCUMENT". */
export const kindLine = type => deliverableKind(type).toUpperCase();
/** The step control's words, as each kind names a revision: "r3 of 3", "v4 of 4", "Draft 5 of 5". */
export const stepWords = (n, latest, kind = 'document') => `${revisionName(kind, n)} of ${latest}`;
/** The foot line's left words: what is really known about this version (its size, and that it is saved). */
export function footWords(kind, text = '') {
  const body = String(text);
  if (kind === 'design') return 'Saved';   // a diagram
  const count = kind === 'document' ? (body.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) || []).length : body.replace(/\n$/, '').split('\n').length;
  const unit = kind === 'document' ? 'word' : 'line';
  return `${count.toLocaleString('en-US')} ${unit}${count === 1 ? '' : 's'} · Saved`;
}
/** The foot line's button: Export for a document, "Download v4" for code. */
export const exportWords = (kind, n) => kind === 'document' || kind === 'design' ? 'Export' : `Download ${revisionName(kind, n)}`;
/** What the person is told when an edit is saved. One built on a version the make has moved past (host feature
 *  makes_revisions) is kept beside it, and is not the latest until they restore it. */
export const savedWords = result => result?.conflict
  ? `This make changed while you were editing. Your edit is kept as version ${result.version}; version ${result.latest} is still the latest. To use yours, restore it in Versions.`
  : `Saved as version ${result.version}.`;
/** A version's tags in the Versions list, and the route its Restore button calls. */
export const versionTags = (v, latest, shown) => [v.n === latest ? 'Latest' : '', v.branch ? 'Kept edit, not in use' : '',
  v.n === shown ? 'Showing' : ''].filter(Boolean);
export const restorePath = (makeId, v) => `/api/makes/${makeId}/${v.branch ? `branches/${v.n}/adopt` : `versions/${v.n}/restore`}`;
/** The pin beside what is picked (the board's own drawing). */
export const PIN = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4h6l-1 6 3 3H7l3-3zM12 13v7"/></svg>';
/** What a picked block of a document is called. */
export const partWord = tag => (/^H[1-6]$/.test(tag || '') ? 'heading' : { UL: 'list', OL: 'list', TABLE: 'table', PRE: 'code', BLOCKQUOTE: 'quote' }[tag] || 'paragraph');
/** A layer's name in words: "headline" and "main-title" say what they are; an id Kairos gave ("h31") does not. */
export const layerWords = id => (/\d/.test(id) ? '' : String(id).replace(/-/g, ' '));
/** What a change may touch, as the box under the header says it, and the scope the server checks (core/chat_scope.py). */
export function scopeFor(kind, pick = {}) {
  if (kind === 'document' && Number.isInteger(pick.start) && Number.isInteger(pick.end)) {
    return { scope: { kind: 'paragraph', start: pick.start, end: pick.end }, note: `Only this ${pick.word || 'paragraph'} changes`, ask: 'Make this shorter…', pin: true };
  }
  if (kind === 'design' && pick.layer) {
    const words = layerWords(pick.layer);
    return { scope: { kind: 'layer', layer: String(pick.layer), board: String(pick.board || '') }, note: words ? `Only the ${words} layer changes` : 'Only this layer changes',
      ask: words ? `Change the ${words}…` : 'Change this layer…', pin: true };
  }
  if (kind === 'code' && Number.isInteger(pick.version)) {
    return { scope: { kind: 'version', base: pick.version }, note: `Asks for v${(pick.latest || pick.version) + 1}; v${pick.version} stays`, ask: 'Ask for a change…', pin: true };
  }
  if (kind === 'video' && pick.first && pick.last) {
    const range = pick.first === pick.last ? `Shot ${pick.first}` : `Shots ${pick.first}–${pick.last}`;
    return { scope: null, note: `${range} selected${pick.span ? ` · ${pick.span}` : ''}`, ask: 'Ask for a change…' };   // a video's scope is Studio's own
  }
  return { scope: null, note: 'The whole thing can change', ask: 'Ask for a change…' };
}
/** Whether the chat's prompt holds no chip but the one this change is about, so the change may be sent for the person.
 *  A make's own chips name the make. A design has no make: its chip is the picked layer itself, put there by picking it,
 *  so only that same layer with nothing said about it counts; another layer, a comment or a file is the person's. */
export function onlyOwnChip(chips, own) {
  const layer = ref => JSON.stringify([ref.design_id, ref.board, ref.element_ids || [], ref.comment || '', ref.comment_id || null]);
  return chips.every(ref => own.make_id ? ref.make_id === own.make_id : !!own.design_id && ref.kind === own.kind && layer(ref) === layer(own));
}
/** The paragraph around a line of Markdown: its first and last line numbers (1-based), blank lines separate paragraphs. */
export function paragraphAt(text, line) {
  const lines = String(text).split('\n');
  let at = Math.min(Math.max(1, line), lines.length);
  if (!lines[at - 1]?.trim()) return null;
  let start = at, end = at;
  while (start > 1 && lines[start - 2].trim()) start -= 1;
  while (end < lines.length && lines[end].trim()) end += 1;
  return { start, end };
}
