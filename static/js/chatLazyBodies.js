// Opening a long chat drew every old reply's Markdown (parse, sanitize, highlight) before showing the newest messages. Old
// replies are now built with their text in place and drawn as Markdown a little later: the ones near the screen at once,
// the rest a few milliseconds a frame, newest first. The page ends up the same as when each reply was drawn on the spot.
const MARGIN = '1500px 0px';
const BUDGET_MS = 6;

// Worth deferring: short replies draw faster than they can be scheduled.
export const worthDeferring = text => typeof text === 'string' && (text.length > 800 || text.includes('```'));

export function deferBody(body, draw) {
  body.dataset.deferred = '1';
  body._drawLater = draw;
}
export function drawNow(body) {
  const draw = body._drawLater;
  if (!draw) return;
  body._drawLater = null; delete body.dataset.deferred;
  draw();
}
// Draws what is deferred under `scroller`: replies' bodies, and in a bot's conversation its small Kips. Returns stop(), to call when the chat is left or rebuilt.
export function drawDeferredBodies(scroller) {
  const pending = [...scroller.querySelectorAll('[data-deferred]')];
  if (!pending.length) return () => {};
  let frame = 0, stopped = false;
  // Replies near the screen go first, but still within each frame's budget: a window tall enough to be near many at once
  // would otherwise draw them all in one go.
  const urgent = [];
  const near = new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) { near.unobserve(entry.target); urgent.push(entry.target); }
    if (urgent.length && !frame && !stopped) frame = requestAnimationFrame(step);
  }, { root: scroller, rootMargin: MARGIN });
  for (const body of pending) near.observe(body);
  function step() {
    frame = 0;
    if (stopped) return;
    // Not while the tabs and the page are still on their way (app.js tabFade).
    if (document.documentElement.classList.contains('tab-fade')) { frame = requestAnimationFrame(step); return; }
    const started = performance.now();
    while ((urgent.length || pending.length) && performance.now() - started < BUDGET_MS) {
      const body = urgent.length ? urgent.shift() : pending.pop();
      if (body.isConnected) { near.unobserve(body); drawNow(body); }
    }
    if (urgent.length || pending.length) frame = requestAnimationFrame(step); else near.disconnect();
  }
  frame = requestAnimationFrame(step);
  return () => { stopped = true; cancelAnimationFrame(frame); near.disconnect(); };
}
