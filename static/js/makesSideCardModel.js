// The Makes side card as drawn (2.4.0 Chats item 5B, host feature makes_side_card): the pure words and rules of
// makesSideCard.js. Tested by scripts/test_makes_side_card.cjs.
import { deliverableKind } from './chatDeliverableModel.js';

/** The header's first line: "DOCUMENT · Q3 plan". */
export const headerLine = (type, name) => `${deliverableKind(type).toUpperCase()} · ${String(name || '').trim() || 'Untitled'}`;
/** The step control's words: "r3 of 3" (the pane's own stepper says "v3 of 3"). */
export const stepWords = (n, latest) => `r${n} of ${latest}`;
/** What a change may touch, as the box under the header says it, and the scope the server checks (core/chat_scope.py). */
export function scopeFor(kind, pick = {}) {
  if (kind === 'document' && Number.isInteger(pick.start) && Number.isInteger(pick.end)) {
    return { scope: { kind: 'paragraph', start: pick.start, end: pick.end }, note: 'Only this paragraph changes', chip: 'Paragraph' };
  }
  if (kind === 'design' && pick.layer) {
    return { scope: { kind: 'layer', layer: String(pick.layer), board: String(pick.board || '') }, note: 'Only this layer changes', chip: 'Layer' };
  }
  if (kind === 'code' && Number.isInteger(pick.version)) {
    return { scope: { kind: 'version', base: pick.version }, note: `Builds on r${pick.version}; r${pick.version} stays`, chip: `Run v${pick.version}` };
  }
  if (kind === 'video' && pick.first && pick.last) {
    const range = pick.first === pick.last ? `Shot ${pick.first}` : `Shots ${pick.first}–${pick.last}`;
    return { scope: null, note: `${range} selected${pick.span ? ` · ${pick.span}` : ''}`, chip: range };   // a video's scope is Studio's own
  }
  return { scope: null, note: 'The whole thing can change', chip: '' };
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
