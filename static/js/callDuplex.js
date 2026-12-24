// When the voice cannot be talked over (2.4.0 Voice §3): Escape interrupts it, and a call that cannot listen while it speaks
// turns to hold to talk and says why. Pure rules; static/js/agentCall.js applies them (host feature voice_duplex_fallback).
export const FALSE_BARGES_BEFORE_FALLBACK = 3;

// Is listening over the voice working? `echoCancellation` is the browser's supported-constraint answer (false: none),
// `captureFailed` a recorder that could not open the second listening path, `falseBarges` how many times the voice heard
// itself (noise or its own sound taken for the person), `bargeIns` how many real interruptions worked.
export function duplexAssessment({ echoCancellation = true, captureFailed = false, falseBarges = 0, bargeIns = 0 } = {}) {
  if (captureFailed) return { fallback: true, why: 'capture', line: 'Kairos cannot listen while it speaks on this device, so this call is hold to talk. Hold F9 or the button.' };
  if (echoCancellation === false) return { fallback: true, why: 'echo', line: 'This browser cannot cancel echo, so this call is hold to talk. Hold F9 or the button.' };
  if (falseBarges >= FALSE_BARGES_BEFORE_FALLBACK && bargeIns === 0) return { fallback: true, why: 'leak',
    line: 'Kairos keeps hearing itself, so this call is hold to talk. Hold F9 or the button, or use headphones.' };
  return { fallback: false, why: '', line: '' };
}

// Escape interrupts the voice while it is speaking or a reply is coming, unless the person is typing somewhere.
export function interruptKey(event, { speaking = false, busy = false } = {}) {
  if (!event || event.code !== 'Escape' || event.defaultPrevented || event.repeat) return false;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
  const target = event.target, tag = String(target?.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return false;
  return !!(speaking || busy);
}

export function supportsEchoCancellation(media = globalThis.navigator?.mediaDevices) {
  try { return media?.getSupportedConstraints?.().echoCancellation !== false; } catch { return true; }
}
