// The + card of a bot's and Kip's prompt bar (David, 2026-12-18: "the same + actions" as Chats). It is drawn with Chats' own
// + card look (prompt-bar.css, `.bv-plus.chat-plus-card`): as wide as the prompt bar and 6 px above it, 36 px rows of icon,
// name, a few faint words and at the right a key, "On" in gold or a value, under section headings. The first row is lit on
// open and typing filters the rows, as in Chats. The rows are the ones a bot can use: Chats' Add rows, This chat's Work until
// done and Teach a task, and Connectors (a bot's own are set on its Access page, Kip's in its Details).
//
// rows: [{ heading } | { iconName, name, words, key, end, on, onSelect }]. Returns { close }.
import { h } from './botsUi.js';
import { icon } from './botsIcons.js';

let open = null;
export function closePlusCard() { open?.close(false); }

export function openPlusCard({ anchor, bar, host, rows, onClose }) {
  if (open) { const same = open.anchor === anchor; open.close(false); if (same) return null; }
  const card = h('div', { class: 'overflow-menu rd-menu bv-plus chat-plus-card', role: 'menu', 'aria-label': 'Add' });
  const none = h('div', { class: 'rd-menu-empty chat-plus-none', text: 'Nothing matches.', hidden: true });
  let closed = false, typed = '';
  for (const row of rows) {
    if (row.heading) { card.append(h('div', { class: 'overflow-menu-heading rd-menu-label', role: 'presentation', text: row.heading })); continue; }
    const button = h('button', { type: 'button', class: 'overflow-menu-item rd-menu-row chat-plus-row', role: 'menuitem', tabindex: '-1',
      onclick: () => { close(false); row.onSelect?.(); } }, [
      row.mark || icon(row.iconName || 'plus', { size: 16 }), h('span', { text: row.name }), h('span', { class: 'chat-plus-words', text: row.words || '' }),
      h('span', { class: `chat-plus-end${row.key ? ' is-key' : ''}${row.on ? ' is-on' : ''}`, text: row.key || row.end || '' })]);
    card.append(button);
  }
  card.append(none);
  host.append(card);

  // As wide as the prompt bar and lined up with it; above it while that fits, never taller than its room.
  const place = () => {
    const b = bar.getBoundingClientRect(), from = (card.offsetParent || host).getBoundingClientRect();
    card.style.setProperty('--chat-plus-width', `${b.width}px`);
    card.style.setProperty('--chat-plus-left', `${b.left - from.left}px`);
    card.style.setProperty('--chat-plus-bottom', `${from.bottom - b.top + 6}px`);
    card.style.setProperty('--chat-plus-max', `${Math.max(160, Math.min(372, b.top - 16))}px`);
  };
  place();

  const items = () => [...card.querySelectorAll('.chat-plus-row:not(.chat-plus-filtered)')];
  function filter() {
    const words = typed.trim().toLowerCase();
    let heading = null, headingShown = false, shown = 0;
    for (const node of card.children) {
      if (node.classList.contains('overflow-menu-heading')) { if (heading) heading.hidden = !headingShown; heading = node; headingShown = false; continue; }
      if (!node.classList.contains('chat-plus-row')) continue;
      const match = !words || node.textContent.toLowerCase().includes(words);
      node.classList.toggle('chat-plus-filtered', !match);
      if (match) { shown++; headingShown = true; }
    }
    if (heading) heading.hidden = !headingShown;
    none.hidden = !words || shown > 0;
    card.querySelectorAll('.is-first').forEach(n => n.classList.remove('is-first'));
    items()[0]?.classList.add('is-first');
  }
  filter();
  items()[0]?.focus({ preventScroll: true });

  const onKey = event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); return; }
    if (event.key === 'Tab') { close(false); return; }
    const list = items(), at = list.indexOf(document.activeElement);
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step && list.length) {
      event.preventDefault();
      card.querySelectorAll('.is-first').forEach(n => n.classList.remove('is-first'));
      list[(at + step + list.length) % list.length].focus({ preventScroll: true });
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Backspace' && typed) typed = typed.slice(0, -1);
    else if (event.key.length === 1 && event.key !== ' ') typed += event.key;
    else return;
    event.preventDefault(); filter();
    card.querySelector('.chat-plus-row.is-first')?.focus({ preventScroll: true });
  };
  const outside = event => { if (!card.contains(event.target) && !anchor.contains(event.target)) close(false); };
  card.addEventListener('keydown', onKey);
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  addEventListener('resize', place);
  anchor.setAttribute('aria-expanded', 'true');

  function close(restore) {
    if (closed) return;
    closed = true; open = null;
    document.removeEventListener('pointerdown', outside, true);
    removeEventListener('resize', place);
    anchor.setAttribute('aria-expanded', 'false');
    card.remove();
    if (restore) anchor.focus({ preventScroll: true });
    onClose?.();
  }
  open = { anchor, close };
  return open;
}
