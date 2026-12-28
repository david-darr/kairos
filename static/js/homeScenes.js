// Home scenes (2.4.0, host feature `home_scenes`, on by default): the built-in Home figure can be any of five
// paintings, or "Rotate" through all five every few minutes. Applies only to the built-in figure drawn with the
// dithered effect; custom pictures, their focus points, the effect settings, existing chats, Kip and chat windows
// are untouched. The default stays the current figure, so nothing changes until a person picks.
// The rules here are pure (scripts/test_home_scenes.cjs); the one shared state and the browser glue sit below them.

export const FIGURE_ID = 'figure';
export const ROTATE_ID = 'rotate';
export const ROTATE_MS = 5 * 60 * 1000;
export const BUSY_RETRY_MS = 5000;
export const SCENES = Object.freeze([
  { id: 'figure', title: 'The Figure', src: '/static/img/home-figure.webp' },
  { id: 'meridian', title: 'Meridian', src: '/static/img/home/meridian.webp' },
  { id: 'threshold', title: 'The Threshold', src: '/static/img/home/threshold.webp' },
  { id: 'vigil', title: 'The Vigil', src: '/static/img/home/vigil.webp' },
  { id: 'first-wind', title: 'First Wind', src: '/static/img/home/first-wind.webp' },
]);
export const SCENE_IDS = SCENES.map((s) => s.id);
export const CHOICES = Object.freeze([...SCENE_IDS, ROTATE_ID]);
export const normalizeChoice = (value) => (CHOICES.includes(value) ? value : FIGURE_ID);
const FALLBACK_SRC = SCENES[0].src;

// A shuffled copy of `ids` whose first scene is never `last` (no back-to-back repeat at a cycle boundary).
export function shuffled(ids, last = null, rand = Math.random) {
  const list = [...ids];
  for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
  if (list.length > 1 && list[0] === last) { const k = 1 + Math.floor(rand() * (list.length - 1)); [list[0], list[k]] = [list[k], list[0]]; }
  return list;
}

// Draws every scene once per cycle, in shuffled order.
export function createRotation({ ids = SCENE_IDS, rand = Math.random } = {}) {
  let queue = [], last = null;
  return {
    next() {
      if (!queue.length) queue = shuffled(ids, last, rand);
      last = queue.shift();
      return last;
    },
    get last() { return last; },
  };
}

// The picture Home's figure shows. Pure: the caller passes what it read.
export function resolveFigure({ featureOn, choice, current, custom, dithered, failed = new Set() }) {
  const fallback = { id: FIGURE_ID, src: FALLBACK_SRC };
  if (!featureOn || custom || !dithered) return fallback;
  const id = choice === ROTATE_ID ? current : choice;
  const scene = SCENES.find((s) => s.id === id);
  if (!scene || failed.has(scene.src)) return fallback;
  return { id: scene.id, src: scene.src };
}

// The rotate timer, with its clock and conditions passed in. It runs only while `shouldRun()` (Rotate chosen, Home
// shown, window visible and focused), never swaps with text in the composer (it asks again shortly, and a swap that
// has to wait is dropped at the next tick), and `sync()` re-reads the conditions whenever one may have changed.
export function createRotateTimer({ shouldRun, composerEmpty, onSwap, intervalMs = ROTATE_MS, retryMs = BUSY_RETRY_MS,
  setTimer = setTimeout, clearTimer = clearTimeout }) {
  let handle = null;
  const stop = () => { if (handle !== null) { clearTimer(handle); handle = null; } };
  const tick = () => {
    handle = null;
    if (!shouldRun()) return;
    if (!composerEmpty()) { handle = setTimer(tick, retryMs); return; }
    onSwap();
    handle = setTimer(tick, intervalMs);
  };
  return {
    sync() {
      if (shouldRun()) { if (handle === null) handle = setTimer(tick, intervalMs); }
      else stop();
    },
    stop,
    get running() { return handle !== null; },
  };
}

// -- browser glue: one state for the window ---------------------------------------------------------------------
const state = { featureOn: false, choice: FIGURE_ID, current: FIGURE_ID, failed: new Set(), loaded: null };
const rotation = createRotation();
const listeners = new Set();
export const subscribeHomeScenes = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const notify = (kind) => { for (const fn of [...listeners]) { try { fn(kind); } catch { /* one listener never blocks another */ } } };

// The setting (appearance.js keeps it) and the host feature. Until the feature read answers, Home shows the figure.
export function loadHomeScenes() {
  if (!state.loaded) state.loaded = import('./fieldFeatures.js').then((m) => m.fieldFeatureOn('home_scenes')).then((on) => { state.featureOn = on; if (on) notify('feature'); else state.loaded = null; return on; }).catch(() => { state.loaded = null; return false; });   // off: fieldFeatures.js knows whether that was an answer or a failed read
  return state.loaded;
}
export const homeScenesOn = () => state.featureOn;
export function setHomeChoice(choice) {
  choice = normalizeChoice(choice);
  if (choice === state.choice) return;
  state.choice = choice;
  if (choice === ROTATE_ID) state.current = rotation.next();
  notify('pick');
}
export const homeChoice = () => state.choice;
export function figureSource({ custom, dithered }) {
  return resolveFigure({ featureOn: state.featureOn, choice: state.choice, current: state.current, custom, dithered, failed: state.failed });
}
// Called when a painting would not decode: Home falls back to the figure and stays usable. True when it was one of ours.
export function homeSceneFailed(src) {
  if (src === FALLBACK_SRC || !SCENES.some((s) => s.src === src) || state.failed.has(src)) return false;
  state.failed.add(src);
  return true;
}
export function rotateNow() { state.current = rotation.next(); notify('rotate'); }

// The composer's text decides whether a swap waits. The default reads the chat prompt box (#chat-input).
let composerReader = () => !(document.getElementById('chat-input')?.value || '').trim();
export function setHomeComposerReader(fn) { composerReader = typeof fn === 'function' ? fn : () => true; }
export const homeComposerEmpty = () => { try { return !!composerReader(); } catch { return true; } };
