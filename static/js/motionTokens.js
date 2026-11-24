// The motion tokens (static/css/redesign-motion.css) for scripts that time a move themselves, so the
// script and the stylesheet never drift apart (2026-11-23: one motion language). Each value is read once
// from the page's root and kept; where the page has no such token (a window that did not load the
// stylesheet, a test without a DOM) the token's own value is used, passed by the caller.
const hasDom = () => typeof document !== 'undefined' && typeof getComputedStyle === 'function';
const seen = new Map();

function read(name) {
  if (!hasDom()) return '';
  try { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); } catch { return ''; }
}

// A duration token in milliseconds, e.g. motionMs('--rd-dur-fade', 200).
export function motionMs(name, fallback) {
  if (seen.has(name)) return seen.get(name);
  const raw = read(name), n = parseFloat(raw);
  if (!(n >= 0) || !raw) return fallback; // not there yet: try again next time, do not keep the fallback
  const ms = raw.endsWith('ms') ? n : raw.endsWith('s') ? n * 1000 : n;
  seen.set(name, ms);
  return ms;
}

// A curve token as the string the Web Animations API takes, e.g. motionCurve('--rd-ease', 'cubic-bezier(.2,.8,.2,1)').
export function motionCurve(name, fallback) {
  if (seen.has(name)) return seen.get(name);
  const raw = read(name);
  if (!raw) return fallback;
  seen.set(name, raw);
  return raw;
}
