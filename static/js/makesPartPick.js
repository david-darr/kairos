// Picking one part of a document in the Makes side card (2.4.0 Chats item 5B, "Only this paragraph changes"; host feature
// chat_scoped_edits, checked by core/chat_scope.py). The document's own blocks carry their source lines
// (artifactViewer.js renderMarkdown, data-pick="md:lines=a-b"): a click on one, or Enter on the one the arrow keys reached,
// gives it the gold outline and a "Selected" tag; again, or Escape, lets it go. A new version is drawn anew, so it starts
// with nothing picked: line numbers never carry over.
import { el } from './api.js';
import { PIN, partWord } from './makesSideCardModel.js';

const BLOCK = '.artifact-document > [data-pick^="md:lines="]';
const MAX_LINES = 400;   // core/chat_scope.py MAX_LINES
const linesOf = node => node.dataset.pick.match(/=(\d+)-(\d+)$/).slice(1).map(Number);
/** A block the person can point at: it has words or a picture, and is not longer than the server takes. */
const usable = node => { const [a, b] = linesOf(node); return b - a < MAX_LINES && !!(node.textContent.trim() || node.querySelector('img')); };

/** `host`: the make's own content. `onChange` runs when the person picks or lets go. */
export function mountPartPick(host, onChange) {
  let on = false, picked = null;
  const tag = el('span', { class: 'msc-selected', 'aria-hidden': 'true' });
  tag.innerHTML = PIN; tag.append('Selected');
  const blocks = () => [...host.querySelectorAll(BLOCK)].filter(usable);
  const paint = () => {
    const all = blocks();
    const stop = all.includes(picked) ? picked : all.find(node => node.tabIndex === 0) || all[0];
    for (const node of all) {
      node.classList.toggle('msc-part', on); node.classList.toggle('msc-picked', on && node === picked);
      if (on) { node.tabIndex = node === stop ? 0 : -1; node.setAttribute('aria-current', String(node === picked)); }
      else { node.removeAttribute('tabindex'); node.removeAttribute('aria-current'); }
    }
    if (on && picked) picked.after(tag); else tag.remove();
  };
  const choose = node => { picked = node === picked ? null : node; paint(); onChange(); };
  const blockAt = event => { const node = event.target.closest?.(BLOCK); return on && node && host.contains(node) && usable(node) ? node : null; };
  const onClick = event => {
    const node = blockAt(event);
    // A link, a button in a code block and words being selected keep their own meaning.
    if (!node || event.target.closest('a, button, input, summary') || String(getSelection() || '').trim()) return;
    choose(node);
  };
  const onKey = event => {
    const node = blockAt(event);
    if (!node) return;
    if (event.key === 'Escape' && picked) { event.preventDefault(); event.stopPropagation(); choose(picked); return; }
    if (event.target !== node) return;
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(node); return; }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const all = blocks(), next = all[all.indexOf(node) + step];
    if (next) { node.tabIndex = -1; next.tabIndex = 0; next.focus(); }
  };
  host.addEventListener('click', onClick); host.addEventListener('keydown', onKey);
  return {
    /** What is picked now, after turning picking on or off for what the make shows. */
    read(enabled) {
      on = enabled;
      if (!on || !picked?.isConnected) picked = null;
      paint();
      if (!picked) return {};
      const [start, end] = linesOf(picked);
      return { start, end, word: partWord(picked.querySelector('h1, h2, h3, h4, h5, h6, ul, ol, table, pre, blockquote, p')?.tagName) };
    },
    clear() { if (picked) choose(picked); },
    dispose() { on = false; picked = null; paint(); host.removeEventListener('click', onClick); host.removeEventListener('keydown', onKey); },
  };
}
