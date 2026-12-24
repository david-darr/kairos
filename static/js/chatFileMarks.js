// A file's state as one small mark (2.4.0 Chats, "Kairos working on files" 3A, approved by David 2026-12-17): a gold pen
// while it is written, a small faint dot once saved, a turning ring (grey with a gold arc) while a check runs, a sage
// tick when it passed, a round red mark with "!" when it failed. The same mark sits at the end of the file's row in the
// tree, before the name in Changes, after the name on its editor tab and beside "Now editing" on the turn card. The
// word is its tooltip and what a screen reader hears; only the ring moves, and not under reduced motion
// (../css/chat-working-files.css). The rules: chatWorkingFilesModel.js.
import { el } from './api.js';
import { markFor } from './chatWorkingFilesModel.js';

const svg = (size, body) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
export const PEN = size => svg(size, '<path d="M4 20l1-4L16 5l3 3L8 19z"/>');
const TICK = size => svg(size, '<path d="M5 12.5l4.5 4.5L19 7.5"/>');

/**
 * The mark for a file_status status, or null when the file has none. `size` is the board's: 13 px in the tree, on
 * tabs and the card, 14 px in Changes. `label` (the file's name) makes the mark speak for itself ("Hero.jsx, failed").
 */
export function fileMark(status, { size = 13, label = '' } = {}) {
  const found = markFor(status);
  if (!found) return null;
  const word = found.word.charAt(0).toUpperCase() + found.word.slice(1);
  const node = el('span', { class: `wf-mark is-${found.mark}`, 'data-status': status, title: word, role: 'img',
    'aria-label': label ? `${label}, ${found.word}` : word, style: `--wf-mark:${size}px` });
  if (found.mark === 'pen') node.innerHTML = PEN(size);
  else if (found.mark === 'tick') node.innerHTML = TICK(size);
  else if (found.mark === 'fail') node.textContent = '!';
  return node;
}
