// What of a connected app's results is near the view (chatAppResult.js, chatAppScreen.js): one watcher for all of them, so a
// long chat loads a sound, a video or an app's page only when the reader comes to it, and nothing moves where nobody sees it.
// Pure of Kairos: works on any node; without IntersectionObserver (plain Node) everything counts as near.
const watchers = new WeakMap();     // what scrolls (or WINDOW) -> margin -> { observer, told: WeakMap(node -> Set(fn)) }
const WINDOW = {};

function watch(node, fn, margin, root = null) {
  const at = root || WINDOW;
  if (!watchers.has(at)) watchers.set(at, new Map());
  const kept = watchers.get(at);
  if (!kept.has(margin)) {
    const told = new WeakMap();
    kept.set(margin, { told, observer: new IntersectionObserver(rows => {
      const last = new Map(rows.map(row => [row.target, row.isIntersecting]));
      for (const [one, near] of last) for (const tell of [...(told.get(one) || [])]) tell(near);
    }, { root, rootMargin: `${margin}px` }) });
  }
  const { observer, told } = kept.get(margin);
  if (!told.has(node)) told.set(node, new Set());
  told.get(node).add(fn);
  observer.observe(node);
  return () => { const fns = told.get(node); fns?.delete(fn); if (fns && !fns.size) { told.delete(node); observer.unobserve(node); } };
}

// The conversation the node stands in: what scrolls it up and down and is itself no taller than the window. A row of small pictures
// that scrolls sideways is none.
function conversationOf(node) {
  for (let at = scrollerOf(node); at; at = scrollerOf(at)) {
    if (at.clientHeight <= innerHeight && (at.scrollHeight > at.clientHeight || at.clientHeight >= innerHeight / 2)) return at;
  }
  return null;
}

/** Calls fn(true or false) as `node` comes within `margin` px of the view and leaves it. Returns what ends it. */
export function whileNear(node, fn, margin = 0) {
  if (typeof IntersectionObserver !== 'function') { fn(true); return () => {}; }
  if (!margin) return watch(node, fn, 0);
  // A margin around the window ends where a conversation cuts off what it scrolls (`scrollMargin` too, at any box around it that only
  // cuts off), so the conversation is watched as well. Which one that is shows once the node stands in the page.
  const near = [false, false]; let said = null, ended = false;
  const tell = (which, on) => { near[which] = on; const now = near[0] || near[1]; if (!ended && now !== said) { said = now; fn(now); } };
  const ends = [watch(node, on => tell(0, on), margin)];
  if (typeof ResizeObserver === 'function') {
    const placed = new ResizeObserver(() => {
      if (ended || !node.getClientRects().length) return;
      placed.disconnect();
      const root = conversationOf(node); if (root) ends.push(watch(node, on => tell(1, on), margin, root));
    });
    placed.observe(node); ends.push(() => placed.disconnect());
  }
  return () => { ended = true; for (const end of ends) end(); };
}

/** How long a question of an app's page may stand where nobody sees it (ms). */
export const UNSEEN = { after: 30_000 };
/** Calls `fn` once `card` has been out of view, taken away or covered by the next card for that long without a break. While the whole
 *  window is hidden nothing is out of view: the card is there when the person comes back. Returns what ends the watch. */
export function whileUnseen(card, fn) {
  let timer = 0;
  const late = () => { if (document.visibilityState === 'hidden') timer = setTimeout(late, UNSEEN.after); else { end(); fn(); } };
  const near = whileNear(card, on => { clearTimeout(timer); if (!on) timer = setTimeout(late, UNSEEN.after); });
  const end = () => { near(); clearTimeout(timer); };
  return end;
}

const scrollerOf = node => { let at = node.parentElement; while (at && !/auto|scroll/.test(getComputedStyle(at).overflowY)) at = at.parentElement; return at; };
/** Runs `change`, which makes `node` taller or shorter, without moving the line being read: what stands above the middle of the view
 *  grows upward, a conversation at its end stays there, and everything else grows downward. */
export function keepLine(node, change) {
  const scroller = node.isConnected ? scrollerOf(node) : null;
  if (!scroller?.clientHeight) { change(); return; }
  const view = scroller.getBoundingClientRect(), before = node.getBoundingClientRect(), atEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 2;
  // The browser's own anchoring would do some of it a second time. It rests for this one step only: older messages are laid out as
  // they come near the view (../css/chat.css), and only the browser can keep the place while they take their real height.
  scroller.style.overflowAnchor = 'none';
  change();
  const grown = node.getBoundingClientRect().bottom - before.bottom;
  if (grown && (atEnd || (before.top + before.bottom) / 2 <= view.top + view.height / 2)) scroller.scrollTop += grown;
  scroller.style.overflowAnchor = '';
}

/** Calls fn once, the first time `node` comes near the view. */
export function onceNear(node, fn, margin = 300) {
  let done = false, end = null;
  end = whileNear(node, near => { if (!near || done) return; done = true; end?.(); fn(); }, margin);
  if (done) end();
  return () => { done = true; end(); };
}
