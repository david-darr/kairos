// A bot's face arrives from where you pressed it (round 2, 2026-11-17): the mock's "zoomToBot". The card, rail row or face you press
// leaves a copy of its face here (rememberFace); the bot's page, once it has drawn its large face, calls playFaceZoom, which flies a copy
// from the old place to the new one on the sheet spring. Under reduced motion the large face fades in instead. A copy older than
// three seconds is ignored, so a face pressed long ago never flies in from nowhere.
import { motionMs, motionCurve } from './motionTokens.js';
const hasDom = typeof document !== 'undefined';
const FRESH_MS = 3000;
let pending = null;

const reduced = () => hasDom && typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// `from` is the pressed element (a card, a row); its face is the first avatar, picture or mascot inside it.
export function rememberFace(agentId, from) {
  if (!hasDom || !from || !agentId) return;
  const face = from.matches?.('.agent-avatar, kairos-mascot, .bots-kip') ? from : from.querySelector?.('.agent-avatar, kairos-mascot, .bots-kip');
  if (!face) { pending = null; return; }
  const rect = face.getBoundingClientRect();
  if (!rect.width || !rect.height) { pending = null; return; }
  pending = { agentId, rect, node: face.cloneNode(true), at: Date.now() };
}

export const pendingFace = agentId => (pending && pending.agentId === agentId && Date.now() - pending.at < FRESH_MS ? pending : null);

// `target` is the large face's element. Resolves when the motion ends (at once with nothing to play).
export function playFaceZoom(agentId, target) {
  const from = pendingFace(agentId);
  pending = null;
  if (!hasDom || !target?.isConnected) return Promise.resolve(false);
  if (reduced()) {
    target.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: motionMs('--rd-dur-tap', 120), easing: motionCurve('--rd-ease', 'cubic-bezier(.2,.8,.2,1)') });
    return Promise.resolve(false);
  }
  if (!from) return Promise.resolve(false);
  const to = target.getBoundingClientRect();
  if (!to.width || !from.rect.width) return Promise.resolve(false);
  const scale = to.width / from.rect.width;
  const clone = from.node;
  Object.assign(clone.style, { position: 'fixed', left: `${from.rect.left}px`, top: `${from.rect.top}px`, width: `${from.rect.width}px`, height: `${from.rect.height}px`,
    margin: '0', zIndex: '1500', pointerEvents: 'none', transformOrigin: '0 0' });
  clone.setAttribute('aria-hidden', 'true');
  clone.dataset.faceZoom = '';
  document.body.append(clone);
  target.style.visibility = 'hidden';
  const easing = motionCurve('--rd-spring-sheet', 'cubic-bezier(.2,.8,.2,1)');
  const duration = motionMs('--rd-dur-spring-sheet', 640);
  const finish = () => { clone.remove(); target.style.visibility = ''; };
  try {
    const run = clone.animate([{ transform: 'translate(0, 0) scale(1)' },
      { transform: `translate(${to.left - from.rect.left}px, ${to.top - from.rect.top}px) scale(${scale})` }], { duration, easing, fill: 'forwards' });
    return run.finished.then(() => { finish(); return true; }, () => { finish(); return false; });
  } catch { finish(); return Promise.resolve(false); }
}
