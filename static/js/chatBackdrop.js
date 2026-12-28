// The chat's background in the default appearance (David, 2026-10-07): the
// Kairos figure in halftone while a chat is empty, the sky once it has
// messages. Switching between them dissolves dot by dot: both scenes share
// one dot grid, and the old scene's cells disappear in the dither's own
// order, so the picture re-forms rather than crossfading. Each scene is
// drawn once per size and kept between visits to the tab (drawing the whole
// area takes 100-200 ms, so it is drawn a few milliseconds a frame, 2026-12-12).
import { ditherCell, dissolveCells, loadDitherImage } from "./dither.js";
import { mountBackgroundEffect, backgroundEffectKey, drawSceneDitherSliced } from "./backgroundEffects.js";
import { getAppearance, halftonePalette, halftoneSource, halftoneFocus, halftoneVersion, halftoneSharedChatPicture, halftoneIsCustom } from "./appearance.js";
import { ROTATE_ID, figureSource, setHomeChoice, homeChoice, homeScenesOn, loadHomeScenes, homeSceneFailed, rotateNow,
  homeComposerEmpty, subscribeHomeScenes, createRotateTimer, ROTATE_MS } from "./homeScenes.js";

// The built-in Home figure may be one of the Hours paintings (homeScenes.js). Only the chat view's own Home asks
// (`homeScenes` mount option); Kip, Forge and the appearance preview keep the plain figure. Custom pictures and
// every other effect keep their own source.
function sceneSource(name, scenes = false) {
  if (name !== "figure" || !scenes) return halftoneSource(name);
  const a = getAppearance();
  setHomeChoice(a.homeScene);
  return figureSource({ custom: halftoneIsCustom("figure"), dithered: a.backgroundEffect === "dithered" }).src;
}

// Each scene's cell size and its built-in anchor - used until a custom
// picture (appearance.js's halftone slots) brings its own, centred by default.
const SCENES = {
  figure: { cell: 4, defaultFocus: { x: 0.7, y: 0.4 } },
  sky: { cell: 4, defaultFocus: { x: 0.5, y: 0.5 } },
};
const DISSOLVE_MS = 700;
const cache = new Map();  // "scene WxH ..." -> canvas; the newest few only
const CACHE_LIMIT = 4;

function sceneFocus(name) { return halftoneFocus(name) || SCENES[name].defaultFocus; }
// The picture's source, version and focus as one string: changes whenever a
// halftone slot is replaced, reset or re-anchored (appearance.js), so both
// the canvas cache and the "is this still showing the same picture" check
// below redraw instead of serving something stale.
function sourceKey(name, scenes = false) { const focus = sceneFocus(name); return `${sceneSource(name, scenes)} ${halftoneVersion(name)} ${focus.x},${focus.y}`; }

// 2026-11-29 (David: tab changes feel slow): the first draw of a scene in a new palette (a first visit after a look
// change) takes 100-200 ms on the main thread. It used to run while the tab was changing, so the click showed
// nothing for that long. It now waits for the tab fade to end (app.js fires kairos:tab-fade-end) and then for an
// idle moment, so it does not land on the first keystroke; the page's own colour is there meanwhile and the dots
// fade in (a visit with the scene already drawn is unchanged: it comes from the cache). Resolves true when it waited.
async function afterTabFade() {
  const root = document.documentElement;
  if (!root.classList.contains("tab-fade")) return false;
  await new Promise((resolve) => {
    const done = () => { document.removeEventListener("kairos:tab-fade-end", done); clearTimeout(limit); resolve(); };
    const limit = setTimeout(done, 500);
    document.addEventListener("kairos:tab-fade-end", done);
  });
  await new Promise((resolve) => (window.requestIdleCallback ? window.requestIdleCallback(resolve, { timeout: 150 }) : setTimeout(resolve, 50)));
  return true;
}
// A scene that arrived after the page fades in instead of popping in.
function fadeIn(canvas) {
  canvas.style.transition = "none"; canvas.style.opacity = "0";
  requestAnimationFrame(() => requestAnimationFrame(() => {
    canvas.style.transition = matchMedia("(prefers-reduced-motion: reduce)").matches ? "none" : "opacity var(--rd-dur-fade) var(--rd-ease)";
    canvas.style.opacity = "";
  }));
}

// One draw per scene and size at a time (2026-12-03): opening a chat calls show() for the same scene up to three times
// before the first draw lands in the cache, and each drew it again (three 75-145 ms freezes after a long chat opened,
// chat-speed-checks). A call while that draw is under way now shares it.
const drawing = new Map();  // key -> the draw's promise
function sceneCanvas(name, W, H, scenes = false) {
  const palette = halftonePalette();
  const key = `${name} ${W}x${H} ${JSON.stringify(palette)} ${sourceKey(name, scenes)} ${backgroundEffectKey()}`;
  if (cache.has(key)) { const hit = cache.get(key); cache.delete(key); cache.set(key, hit); return Promise.resolve(hit); }
  if (!drawing.has(key)) drawing.set(key, drawScene(name, W, H, palette, key, scenes).finally(() => drawing.delete(key)));
  return drawing.get(key);
}
async function drawScene(name, W, H, palette, key, scenes = false) {
  const scene = SCENES[name];
  const focus = sceneFocus(name);
  const src = sceneSource(name, scenes);
  let img;
  try { img = await loadDitherImage(src, halftoneVersion(name)); }
  catch (error) {
    // A painting that will not decode: Home falls back to the figure and stays usable (homeScenes.js).
    if (name === "figure" && scenes && homeSceneFailed(src)) return sceneCanvas(name, W, H, scenes);
    throw error;
  }
  if (document.hidden) throw new Error('Backdrop paused');
  const late = await afterTabFade();
  if (document.hidden) throw new Error('Backdrop paused');
  const canvas = document.createElement("canvas");
  if (late) canvas.dataset.late = "1";
  // A few milliseconds a frame (dither.js); the canvas is not on show until it is whole and cached.
  const ms = await drawSceneDitherSliced(canvas, img, W, H, { cell: scene.cell, focusX: focus.x, focusY: focus.y, palette });
  canvas.dataset.drawMs = String(Math.round(ms));
  cache.set(key, canvas);
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  return canvas;
}

function copy(target, source) {
  target.width = source.width; target.height = source.height;
  target.getContext("2d").drawImage(source, 0, 0);
}

export function mountChatBackdrop(host, { homeScenes = false } = {}) {
  const scenes = homeScenes;
  if (scenes) loadHomeScenes();
  const el = document.createElement("div");
  el.className = "chat-backdrop";
  el.setAttribute("aria-hidden", "true");
  const under = document.createElement("canvas");  // the scene being revealed
  const over = document.createElement("canvas");   // the scene on show
  under.className = over.className = "dither-canvas";
  el.append(under, over);
  host.prepend(el);

  let disposeEffect = null;
  let scene = null, size = "", run = 0, disposed = false, resizeTimer = 0;
  let markReady;
  const ready = new Promise((resolve) => { markReady = resolve; });
  const measure = () => {
    const dpr = window.devicePixelRatio || 1;
    return [Math.max(1, Math.round(el.clientWidth * dpr)), Math.max(1, Math.round(el.clientHeight * dpr))];
  };
  const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Shows `name`; dissolves into it from the current scene when `animate`.
  // Figure and sky holding the same custom picture (appearance.js) skip the
  // dissolve too: there's nothing to reveal, it's the same picture underneath.
  let sized = false, unsized = false;
  async function show(name, { animate = false, force = false } = {}) {
    if (disposed || (name === scene && size && !force)) return;
    disposeEffect?.(); disposeEffect = null;
    const from = scene;
    scene = name;
    el.dataset.scene = name;
    el.dataset.halftoneSrc = sceneSource(name, scenes);  // read by scripts/ui-smoke.cjs
    shownKey = sourceKey(name, scenes);
    queueMicrotask(() => timer.sync());
    const token = ++run;
    size = '';
    // In a page a window tab is just bringing in (app.js tabFade): its size is known once the whole page is laid out, and it is
    // drawn then, still before that frame is painted (the observer below). Asked for now, the page was laid out twice; also when
    // the picture changes once more before that.
    if ((!from || unsized) && document.documentElement.classList.contains('wt-fade-wait') && !sized) { unsized = true; markReady(); return; }
    // Hidden (another appearance has its own background): nothing to draw
    // until it shows, when the resize observer below draws it.
    if (!el.clientWidth || document.hidden) { size = ""; markReady(); return; }
    const [W, H] = measure();
    const appearance = getAppearance();
    const isDither = appearance.backgroundEffect === 'dithered';
    under.hidden = over.hidden = !isDither;
    if (!isDither) {
      const focus = sceneFocus(name);
      disposeEffect = mountBackgroundEffect(el, sceneSource(name, scenes), { focusX: focus.x, focusY: focus.y,
        version: halftoneVersion(name), onReady: markReady });
      size = `${W}x${H}`;
      return;
    }
    let target;
    try { target = await sceneCanvas(name, W, H, scenes); } catch (_) { markReady(); return; }  // the parchment stays
    if (disposed || token !== run || document.hidden) return;
    size = `${W}x${H}`;
    el.dataset.drawMs = target.dataset.drawMs;  // read by scripts/ui-smoke.cjs
    const samePicture = from && from !== name && halftoneSharedChatPicture();
    if (!animate || !from || reduced() || !appearance.effectOptions.dithered.motion || samePicture) {
      if (target.dataset.late) { delete target.dataset.late; fadeIn(over); }
      copy(over, target); markReady(); prepareOther(name, W, H); return;
    }
    copy(under, target);
    el.classList.add("is-dissolving");
    await dissolveCells(over.getContext("2d"), ditherCell(appearance.effectOptions.dithered.density), DISSOLVE_MS, () => disposed || token !== run || document.hidden || !el.isConnected || !el.clientWidth);
    el.classList.remove("is-dissolving");
    if (!disposed && token === run) {
      if (!document.hidden && el.isConnected && el.clientWidth) copy(over, target);
      else size = '';
    }
  }

  // The other scene is drawn while the app is idle, so the first message's
  // dissolve starts at once instead of after a 100-200 ms draw.
  function prepareOther(name, W, H) {
    const other = name === "figure" ? "sky" : "figure";
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 200));
    idle(() => { if (!document.hidden && el.isConnected && el.clientWidth && !disposed && size === `${W}x${H}`) sceneCanvas(other, W, H, scenes).catch(() => {}); });
  }

  // A new size redraws the scene on show, without a dissolve. Until then the
  // canvas stretches, which is only seen while dragging the window edge.
  const observer = new ResizeObserver(() => {
    sized = true;
    if (unsized && scene && !disposed) { unsized = false; const name = scene; scene = null; show(name); return; }
    if (disposeEffect) return; // The engine owns resize and visibility for other effects.
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const [W, H] = measure();
      if (scene && `${W}x${H}` !== size) { const name = scene; scene = null; show(name); }
    }, 150);
  });
  observer.observe(el);
  // A new appearance redraws the scene on show in its colors (or the
  // painting's) or picture (a halftone slot replaced, reset or re-anchored),
  // without a dissolve.
  let paletteKey = JSON.stringify([halftonePalette(), backgroundEffectKey()]);
  let shownKey = scene ? sourceKey(scene, scenes) : "";
  const onAppearance = () => {
    const nextPalette = JSON.stringify([halftonePalette(), backgroundEffectKey()]);
    const nextShown = scene ? sourceKey(scene, scenes) : "";
    if (nextPalette === paletteKey && nextShown === shownKey) return;
    paletteKey = nextPalette; shownKey = nextShown;
    if (scene) { const name = scene; scene = null; size = ""; show(name); }
  };
  document.addEventListener("kairos:appearance", onAppearance);
  const onVisible = () => {
    if (!document.hidden && scene && !size) { const name = scene; scene = null; show(name); }
  };
  document.addEventListener('visibilitychange', onVisible);

  // Rotate (homeScenes.js): every five minutes while Home shows, the window is visible and focused, and the prompt
  // box is empty, the next painting dissolves in. The pick, the feature read and a swap all come through here.
  const rotating = () => !disposed && scenes && homeScenesOn() && getAppearance().homeScene === ROTATE_ID
    && !halftoneIsCustom("figure") && getAppearance().backgroundEffect === "dithered"
    && scene === "figure" && !document.hidden && document.hasFocus() && el.isConnected && !!el.clientWidth;
  const timer = createRotateTimer({ shouldRun: rotating, composerEmpty: homeComposerEmpty, onSwap: rotateNow, intervalMs: ROTATE_MS });
  const unsubscribe = scenes ? subscribeHomeScenes((kind) => {
    if (disposed || scene !== "figure") { timer.sync(); return; }
    if (kind === "rotate") show("figure", { animate: true, force: true });  // the existing dot dissolve (motion rules apply)
    else onAppearance();
    timer.sync();
  }) : () => {};
  const syncTimer = () => timer.sync();
  for (const type of ["focus", "blur"]) window.addEventListener(type, syncTimer);
  document.addEventListener("visibilitychange", syncTimer);
  document.addEventListener("kairos:appearance", syncTimer);

  return {
    show,
    ready,
    dispose() { disposed = true; timer.stop(); unsubscribe(); for (const type of ["focus", "blur"]) window.removeEventListener(type, syncTimer); document.removeEventListener("visibilitychange", syncTimer); document.removeEventListener("kairos:appearance", syncTimer); disposeEffect?.(); document.removeEventListener('visibilitychange', onVisible); clearTimeout(resizeTimer); observer.disconnect(); document.removeEventListener("kairos:appearance", onAppearance); el.remove(); },
  };
}
