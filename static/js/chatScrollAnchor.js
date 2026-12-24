// Keep the reader's place when document panes reflow the chat column.
const live = new Set();
export function holdReadingPositions() {
  for (const helper of live) helper.hold();
}

// A block that changes height after its paint (a Mermaid diagram drawn late, chatMermaid.js): a transcript that was
// at its end, or following its reply, is still there after `change` has changed the block. Other readers are left
// where they are. "At its end" is the reach views/chat.js follows a streaming reply within.
const END_REACH = 100;
export function keepEndAcross(node, change) {
  const ends = [...live].filter(helper => helper.atEnd(node));
  change();
  for (const helper of ends) helper.toEnd();
}

export function keepReadingPosition(scroller, { pinned } = {}) {
  let lastWidth = null, atBottom = true, anchor = null, frame = 0;
  let held = false, heldUntil = 0, releaseTimer = 0;
  const candidates = '.msg, .forge-prompt, .forge-turn, .msg-body > *, .chat-prose > *, .forge-prose > *, .artifact-card, li, tr, pre';
  function lineTop(node, offset) {
    const range = document.createRange();
    range.setStart(node, offset); range.setEnd(node, Math.min(offset + 1, node.length));
    const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
    return rect && (rect.width || rect.height) ? rect.top : null;
  }
  function capture() {
    // Keep the pre-resize anchor until the observer has restored it.
    if (!scroller.clientHeight || scroller.clientWidth !== lastWidth) return;
    atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 24;
    const rect = scroller.getBoundingClientRect(), top = rect.top;
    const x = rect.left + scroller.clientWidth / 2, y = top + scroller.clientHeight / 2;
    for (const fraction of [0.5, 0.25, 0.75]) {
      const hitX = rect.left + scroller.clientWidth * fraction;
      const caret = document.caretRangeFromPoint?.(hitX, y) ?? document.caretPositionFromPoint?.(hitX, y);
      const node = caret?.startContainer ?? caret?.offsetNode, offset = caret?.startOffset ?? caret?.offset;
      if (node?.nodeType !== Node.TEXT_NODE || !scroller.contains(node)) continue;
      const line = lineTop(node, offset);
      if (line !== null) { anchor = { node, offset, top: line - top }; return; }
    }
    const hit = document.elementFromPoint(x, y);
    if (hit && hit !== scroller && scroller.contains(hit)) {
      const el = hit.closest(candidates) || hit;
      if (scroller.contains(el)) { anchor = { el, top: el.getBoundingClientRect().top - top }; return; }
    }
    // Empty space can still use the innermost block crossing the top edge.
    // Only the scroller's blocks from the first one reaching the top edge are looked at (2026-12-18): each block holds its
    // own content (a message; chat.css lays old ones out only near the screen), so nothing in a block that ends above the
    // edge can cross it. Measuring every candidate from the top laid out each message above the reader again, up to
    // 466 ms on a scroll in a 400-message chat, and still about 2 ms a scrolled frame once those were skipped.
    let crossing = null, below = null;
    const blocks = scroller.children;
    const bottomOf = index => {
      // A block with no box (hidden) takes the place of the next one that has one, so the search stays in order.
      for (let i = index; i < blocks.length; i++) { const rect = blocks[i].getBoundingClientRect(); if (rect.width || rect.height) return rect.bottom; }
      return Infinity;
    };
    let low = 0, high = blocks.length;
    while (low < high) { const mid = (low + high) >> 1; if (bottomOf(mid) <= top + 1) low = mid + 1; else high = mid; }
    scan: for (let i = low; i < blocks.length; i++) {
      const block = blocks[i];
      for (const node of [...(block.matches(candidates) ? [block] : []), ...block.querySelectorAll(candidates)]) {
        const rect = node.getBoundingClientRect();
        if (rect.top > top + scroller.clientHeight) break scan;
        if (rect.bottom <= top + 1) continue;
        const candidate = { el: node, top: rect.top - top };
        if (rect.top <= top + 1) crossing = candidate;
        else if (!below) below = candidate;
      }
    }
    anchor = crossing || below;
  }
  const release = () => { clearTimeout(releaseTimer); held = false; capture(); };
  const helper = {
    atEnd: node => scroller.contains(node) && scroller.clientHeight > 0
      && (pinned?.() ?? scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < END_REACH),
    toEnd() { scroller.scrollTop = scroller.scrollHeight; },
    hold() {
    if (!scroller.clientHeight || !scroller.isConnected) return;
    // One pane change can hold several times (mount, then setMaximized after
    // the split's first layout); keep the first, pre-change position.
    if (held && performance.now() <= heldUntil) return;
    // Native anchoring in the split's first layout can move scrollTop before
    // any observable width change, so capture synchronously before mounting.
    cancelAnimationFrame(frame); frame = 0;
    clearTimeout(releaseTimer);
    lastWidth = scroller.clientWidth;
    capture();
    held = true; heldUntil = performance.now() + 1000;
  } };
  live.add(helper);
  const scheduleCapture = () => {
    if (held && performance.now() > heldUntil) release();
    // Read in the task after the frame is drawn, when the page's places are already worked out (round 5): read in the
    // frame itself, it made the browser lay a chat out twice as it opened (5 to 18 ms).
    if (!held && !frame) frame = requestAnimationFrame(() => setTimeout(() => { frame = 0; if (!held) capture(); }, 0));
  };
  scroller.addEventListener('scroll', scheduleCapture, { passive: true });
  scheduleCapture();
  const observer = new ResizeObserver(() => {
    const width = scroller.clientWidth;
    if (lastWidth === null) { lastWidth = width; return; }
    if (width === lastWidth) return;
    if (held) {
      clearTimeout(releaseTimer);
      releaseTimer = setTimeout(release, 400); // Release after the latest width change settles.
    }
    if (width > 0) {
      if (held ? atBottom : (pinned?.() ?? atBottom)) scroller.scrollTop = scroller.scrollHeight;
      else if (anchor && (anchor.node || anchor.el).isConnected && scroller.contains(anchor.node || anchor.el)) {
        const top = anchor.node ? lineTop(anchor.node, anchor.offset) : anchor.el.getBoundingClientRect().top;
        if (top !== null) scroller.scrollTop += top - scroller.getBoundingClientRect().top - anchor.top;
      }
    }
    lastWidth = width;
    if (width > 0 && !held) capture();
  });
  observer.observe(scroller);
  return () => {
    live.delete(helper);
    clearTimeout(releaseTimer);
    cancelAnimationFrame(frame);
    observer.disconnect();
    scroller.removeEventListener('scroll', scheduleCapture);
  };
}
