// Kip's quiet clock (2026-12-22). While a Kip stands idle or sleeps, his breathing and bobbing drift about a pixel in
// three seconds, yet a running CSS animation makes the browser draw the whole window at every refresh of the screen (240
// times a second on a fast one), even while a blink only waits for its turn. The animations stay the ones in mascot.css,
// same curves, same timing: here they are held and set to the time they would have reached, 20 times a second for the slow
// ones (a step is a fraction of a pixel) and at most 60 for a blink and a glance, only while they move.
// Off screen or in a hidden window nothing ticks. If this never ran, mascot.css alone would play everything.
export const TICK_MS = 50, QUICK_MS = 16;
const CALM = new Set(['idle', 'sleeping']);
const SLOW = new Set(['aj-breathe', 'aj-breathe-slow', 'kip-bob', 'aj-z']);
// The parts of each loop in which something moves; between them the pose is held (mascot.css keyframes). The glance's way
// back, two units in nearly a second, is slow enough for the ordinary tick.
export const QUICK = { 'aj-blink': [[.93, 1]], 'kip-glance': [[.55, .6], [.75, .8]] };
const DRIFT = { 'kip-glance': [[.9, 1]] };

// Whether a loop of `duration` ms, `time` ms in, moves now.
export function moving(windows, time, duration) {
  const at = time % duration;
  return time >= 0 && windows.some(([from, to]) => at >= from * duration && at < to * duration);
}

// Milliseconds until the next of those moments begins (0 while one is on).
export function untilMoving(windows, time, duration) {
  if (time < 0) return -time;
  if (moving(windows, time, duration)) return 0;
  const at = time % duration;
  return Math.min(...windows.map(([from]) => (from * duration - at + duration) % duration));
}

const kips = new Map();   // <kairos-mascot> -> the parts being timed
let timer = 0, lastSlow = 0;
const hidden = () => document.hidden;

function capture(node) {
  const layers = node.querySelector(':scope > .kip-layers');
  const parts = [];
  for (const animation of layers?.getAnimations?.({ subtree: true }) || []) {
    const name = animation.animationName, target = animation.effect?.target;
    if (!target || target.dataset.kipHeld !== undefined || !(SLOW.has(name) || QUICK[name])) continue;
    const { duration, delay = 0 } = animation.effect.getTiming(), time = Number(animation.currentTime);
    if (!Number.isFinite(time) || !Number.isFinite(duration)) continue;
    parts.push({ animation, target, duration, delay, quick: QUICK[name] || null, drift: DRIFT[name] || null, origin: performance.now() - time, was: true });
    target.dataset.kipHeld = '';
  }
  return parts;
}
function release(node) { for (const part of kips.get(node) || []) delete part.target.dataset.kipHeld; kips.delete(node); }

function tick() {
  timer = 0;
  if (hidden()) return;
  const now = performance.now();
  const slow = now - lastSlow >= TICK_MS - 5;
  if (slow) lastSlow = now;
  let wait = TICK_MS;
  for (const [node, parts] of kips) {
    // Hidden and shown again, or drawn anew: those animations are over and new ones run.
    if (!node.isConnected || !parts || parts.some(p => p.animation.playState === 'idle' || !p.target.isConnected)) {
      release(node);
      if (node.isConnected) { const fresh = capture(node); if (fresh.length) kips.set(node, fresh); }
      continue;
    }
    for (const part of parts) {
      const time = now - part.origin;
      if (!part.quick) { if (slow) part.animation.currentTime = time; continue; }
      const at = time - part.delay, until = untilMoving(part.quick, at, part.duration), moves = until === 0;
      wait = Math.min(wait, Math.max(QUICK_MS, until));
      // `was`: once more after it stops, so it stands exactly where the loop holds it.
      if (moves || (slow && (part.was || (part.drift && moving(part.drift, at, part.duration))))) part.animation.currentTime = time;
      if (moves || slow) part.was = moves || !!(part.drift && moving(part.drift, at, part.duration));
    }
  }
  wake(wait);
}
function wake(wait = TICK_MS) {
  if (!timer && kips.size && !hidden()) timer = setTimeout(tick, wait);
}

// Called when a Kip's pose is set, and when he comes on screen or leaves it.
export function timeKip(node, { state, onScreen }) {
  release(node);
  if (onScreen && CALM.has(state) && node.isConnected) { kips.set(node, null); wake(); }
}
export function stopKip(node) { release(node); }
if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('visibilitychange', () => wake());
