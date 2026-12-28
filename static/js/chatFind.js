// Find in chat (Hermes Desktop's Cmd/Ctrl+F, 2026-09-25): a small bar over
// the chat that searches the rendered transcript. Matches are painted with
// the CSS Custom Highlight API, so the message HTML is never rewritten (no
// wrapper elements for a later render to clobber, nothing injected into
// Markdown). Enter / Shift+Enter step through matches; Esc closes.
import { el } from './api.js';

const supported = typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight === 'function';

export function mountChatFind(main, messages) {
  // Chats spec 2026-12-16: a small bar at the top right of the transcript: a search mark, the word, "2 of 5",
  // then previous, next and close as icons (their names and keys in the tooltips).
  const icon = (svg) => { const span = el('span', { class: 'chat-find-mark', 'aria-hidden': 'true' }); span.innerHTML = svg; return span; };
  const iconButton = (label, title, svg) => { const b = el('button', { type: 'button', class: 'chat-find-btn', 'aria-label': label, title }); b.innerHTML = svg; return b; };
  const SVG = (d) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const input = el('input', { type: 'search', class: 'chat-find-input', placeholder: 'Find in chat', 'aria-label': 'Find in chat' });
  const count = el('span', { class: 'chat-find-count', 'aria-live': 'polite' });
  const prev = iconButton('Previous match', 'Previous (Shift+Enter)', SVG('<path d="M6 15l6-6 6 6"/>'));
  const next = iconButton('Next match', 'Next (Enter)', SVG('<path d="M6 9l6 6 6-6"/>'));
  const close = iconButton('Close find', 'Close (Esc)', SVG('<path d="M6 6l12 12M18 6L6 18"/>'));
  const bar = el('div', { class: 'chat-find', role: 'search', hidden: true },
    [icon(SVG('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>')), input, count, prev, next, close]);
  main.append(bar);

  let ranges = [], current = -1, pending = null;
  let frame = 0, theirs = false;   // theirs: the person has scrolled since the last step, so the page is left where they put it

  function clear() {
    leave();
    if (supported) { CSS.highlights.delete('chat-find'); CSS.highlights.delete('chat-find-current'); }
    ranges = []; current = -1; count.textContent = '';
  }

  function collect(query) {
    const found = [];
    const walker = document.createTreeWalker(messages, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => node.parentElement?.closest('.msg-actions, .chat-activity, script, style, .katex-mathml')
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.nodeValue.toLowerCase();
      for (let at = text.indexOf(query); at !== -1; at = text.indexOf(query, at + query.length)) {
        const range = new Range();
        range.setStart(node, at); range.setEnd(node, at + query.length);
        found.push(range);
      }
    }
    return found;
  }

  function search() {
    clear();
    const query = input.value.trim().toLowerCase();
    if (!query) return;
    ranges = collect(query);
    if (!ranges.length) { count.textContent = 'No matches'; return; }
    if (supported) CSS.highlights.set('chat-find', new Highlight(...ranges));
    follow();
    // Start from the latest match: the end of a chat is where one usually is.
    go(ranges.length - 1);
  }

  function show() {
    count.textContent = `${current + 1} of ${ranges.length}`;
    if (supported) CSS.highlights.set('chat-find-current', new Highlight(ranges[current]));
  }

  // A conversation drawn again (a bot's draws every message anew when older ones come in) has the words in new places: the same hit
  // again, counted from the end, since what comes in is above it. False when there is nothing to stand on any more.
  const gone = range => range.collapsed || !range.startContainer.isConnected;   // the browser collapses a range whose words are taken out
  function again() {
    if (!ranges.some(gone)) return true;
    const fromEnd = ranges.length - current;
    ranges = collect(input.value.trim().toLowerCase());
    current = ranges.length - fromEnd;
    if (current < 0) { clear(); return false; }
    if (supported) CSS.highlights.set('chat-find', new Highlight(...ranges));
    show();
    return true;
  }

  function go(index) {
    const steps = index - current;
    if (!ranges.length || !again()) return;
    current = (current + steps + ranges.length) % ranges.length;
    show();
    bring();
  }

  // Older messages have a guessed height until they come near the screen (chat.css content-visibility), and the page grows and
  // shrinks as they are laid out. Whether one of them is at the hit, or on the way to it.
  function guessed(target, scroller) {
    const column = scroller.querySelector('.bots-log') || scroller, box = scroller.getBoundingClientRect();
    let block = target;
    while (block && block.parentElement !== column) block = block.parentElement;
    const up = block?.getBoundingClientRect().bottom <= box.top;
    for (; block; block = up ? block.nextElementSibling : block.previousElementSibling) {
      const inside = block.firstElementChild;
      if (inside?.checkVisibility && inside.checkVisibility() && !inside.checkVisibility({ contentVisibilityAuto: true })) return true;
      const rect = block.getBoundingClientRect();
      if (rect.height && rect.bottom > box.top && rect.top < box.bottom) return false;
    }
    return false;
  }

  // The current hit into the window. What is laid out is moved to; past a guessed height the page goes straight there, and puts the
  // hit right each frame until it stands still. Whoever scrolls meanwhile is left alone (scrolled).
  function bring() {
    cancelAnimationFrame(frame); theirs = false;
    const scroller = messages.querySelector('.bots-transcript') || messages;
    const parent = () => ranges[current].startContainer.parentElement;
    let straight = matchMedia('(prefers-reduced-motion: reduce)').matches || guessed(parent(), scroller);
    const outside = () => {
      const hit = ranges[current].getBoundingClientRect(), box = scroller.getBoundingClientRect();
      return hit.height && (hit.top < box.top || hit.bottom > box.bottom) ? (hit.top + hit.bottom - box.top - box.bottom) / 2 : 0;
    };
    const put = () => {
      parent().scrollIntoView({ block: 'center', behavior: 'instant' });
      scroller.scrollTop += outside();   // the words themselves, in a block taller than the window
    };
    if (straight) put();
    else if (parent().clientHeight > scroller.clientHeight) scroller.scrollBy({ top: outside(), behavior: 'smooth' });
    else parent().scrollIntoView({ block: 'center', behavior: 'smooth' });
    let last = null, still = 0;
    const until = performance.now() + 3000;
    const look = () => {
      if (!again()) return;
      if (straight) put();
      still = scroller.scrollTop === last ? still + 1 : 0; last = scroller.scrollTop;
      if (still >= 10) { if (straight || !outside()) return; straight = true; still = 0; }
      if (performance.now() < until) frame = requestAnimationFrame(look);
    };
    frame = requestAnimationFrame(look);
  }

  const SCROLLS = ['wheel', 'touchmove', 'pointerdown', 'keydown'];
  const scrolled = event => { if (!bar.contains(event.target)) { theirs = true; cancelAnimationFrame(frame); } };
  const redrawn = new MutationObserver(() => { if (ranges.length && gone(ranges[current]) && again() && !theirs) bring(); });
  function follow() {
    for (const type of SCROLLS) document.addEventListener(type, scrolled, { capture: true, passive: true });
    redrawn.observe(messages.querySelector('.bots-log') || messages, { childList: true });
  }
  function leave() {
    cancelAnimationFrame(frame); redrawn.disconnect();
    for (const type of SCROLLS) document.removeEventListener(type, scrolled, { capture: true });
  }

  function open() {
    bar.hidden = false;
    main.classList.add('is-finding');  // hides the Summary button (chat.css)
    input.focus(); input.select();
    if (input.value) search();
  }

  // `close`: the chat it searched is gone; nothing of the search stays and the focus is left where it is.
  function shut() {
    clearTimeout(pending);
    bar.hidden = true;
    main.classList.remove('is-finding');
    clear();
  }
  function hide() {
    shut();
    document.getElementById('chat-input')?.focus();
  }

  input.addEventListener('input', () => { clearTimeout(pending); pending = setTimeout(search, 120); });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); clearTimeout(pending); if (!ranges.length) search(); else go(current + (event.shiftKey ? -1 : 1)); }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); hide(); }
  });
  prev.addEventListener('click', () => go(current - 1));
  next.addEventListener('click', () => go(current + 1));
  close.addEventListener('click', hide);

  // Ctrl/Cmd+F while the chat is on screen and nothing modal is open.
  const onKey = (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'f' || event.shiftKey || event.altKey) return;
    if (!main.isConnected || document.querySelector('.modal-backdrop:not(.hidden)')) return;
    event.preventDefault();
    open();
  };
  document.addEventListener('keydown', onKey);

  return { open, close() { shut(); input.value = ''; }, dispose() { document.removeEventListener('keydown', onKey); clearTimeout(pending); clear(); bar.remove(); } };
}
