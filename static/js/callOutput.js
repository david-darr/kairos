// Where a call's voice plays (call screen redesign, 2026-11-10). Only an AudioContext with setSinkId can choose a
// device: the Kairos Voice and realtime voice play through one; a device voice (speechSynthesis) always plays on the
// system default. The choice is kept on this device and applied to every call voice that starts after it.
const KEY = 'kairos:call-output';
const live = new Set();

export const outputSupported = () => typeof AudioContext !== 'undefined' && typeof AudioContext.prototype.setSinkId === 'function'
  && !!navigator.mediaDevices?.enumerateDevices;

export function chosenOutput() { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } }

// Speakers and headphones this device offers (labels appear once the microphone was allowed).
export async function listOutputs() {
  if (!outputSupported()) return [];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(d => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
      .map((d, at) => ({ id: d.deviceId, label: d.label || `Speaker ${at + 1}` }));
  } catch { return []; }
}

// A call voice's AudioContext: play on the chosen device now and after any later choice. Never throws.
export function routeContext(context) {
  if (!context || typeof context.setSinkId !== 'function') return;
  live.add(context);
  const id = chosenOutput();
  if (id) context.setSinkId(id).catch(() => {});
}

// How loud a call's voice plays (2.4.0 step D, the speaker menu's Volume): kept on this device, 0 to 1. Until the
// person sets it, half (David, 2026-12-17: full was far too loud; a call's voice plays at the level the speaker gives
// it, with none of the headroom a media player leaves). A voice that plays through an AudioContext goes through
// volumeNode(); a device voice reads callVolume() per sentence.
const VOLUME_KEY = 'kairos:call-volume';
export const DEFAULT_CALL_VOLUME = 0.5;
const gains = new Set();
export function callVolume() {
  try {
    const kept = localStorage.getItem(VOLUME_KEY), value = Number(kept);
    return kept === null || kept === '' || !Number.isFinite(value) ? DEFAULT_CALL_VOLUME : Math.min(1, Math.max(0, value));
  } catch { return DEFAULT_CALL_VOLUME; }
}
// The node a call voice connects to instead of the context's destination. Never throws: a context that cannot make a
// gain plays straight through.
export function volumeNode(context) {
  if (!context || typeof context.createGain !== 'function') return context?.destination;
  try {
    const gain = context.createGain(); gain.gain.value = callVolume(); gain.connect(context.destination); gains.add(gain);
    return gain;
  } catch { return context.destination; }
}
export function setCallVolume(value) {
  const next = Math.min(1, Math.max(0, Number(value) || 0));
  try { localStorage.setItem(VOLUME_KEY, String(next)); } catch { /* the choice lasts this call */ }
  for (const gain of gains) {
    if (gain.context?.state === 'closed') { gains.delete(gain); continue; }
    gain.gain.value = next;
  }
  return next;
}

export function chooseOutput(id) {
  try { if (id) localStorage.setItem(KEY, id); else localStorage.removeItem(KEY); } catch { /* the choice lasts this call */ }
  for (const context of live) {
    if (context.state === 'closed') { live.delete(context); continue; }
    context.setSinkId(id || '').catch(() => {});
  }
  // A choice of output is a deliberate one: a call whose voice stopped when its device went away plays again (Voice §4).
  try { globalThis.document?.dispatchEvent?.(new CustomEvent('kairos:call-output-chosen', { detail: { id: id || '' } })); } catch { /* no page */ }
}

// -- The audio route (2.4.0 Voice §4: "On route loss, stop private playback. Wait for a deliberate choice before using a
// public speaker.") ---------------------------------------------------------------------------------------------------
// What a call is heard on: the chosen device, or the device the system default points at (matched by its group, as
// the default entry itself never goes away). Null when it cannot be told (no labels or groups before permission).
export function outputInUse(devices, chosen = '') {
  const outs = (devices || []).filter(d => d?.kind === 'audiooutput');
  if (chosen) { const found = outs.find(d => d.deviceId === chosen); return found ? { id: chosen, label: found.label || '' } : null; }
  const fallback = outs.find(d => d.deviceId === 'default');
  if (!fallback?.groupId) return null;
  const real = outs.find(d => d.deviceId !== 'default' && d.deviceId !== 'communications' && d.groupId === fallback.groupId);
  return { group: fallback.groupId, id: real?.deviceId || 'default', label: real?.label || fallback.label || '' };
}
// What kind of device it was, from its name: headphones (a headset, earbuds, AirPods, a Bluetooth hands-free), or
// "speaker" when the name says nothing more. Pure.
export function outputKind(label) {
  return /head(phone|set)|ear(bud|phone|piece)|airpods|buds|hands-?free|bluetooth/i.test(String(label || '')) ? 'headphones' : 'speaker';
}
// Where the sound goes, in the words the voice timing keeps (services/voice_trace.py ROUTES): bluetooth, wired (headset,
// earbuds), earpiece, speaker, or unknown when no device name is known. Pure.
export function routeKind(label) {
  const text = String(label || '');
  if (!text) return 'unknown';
  if (/bluetooth|airpods|buds|hands-?free/i.test(text)) return 'bluetooth';
  if (/earpiece|receiver/i.test(text)) return 'earpiece';
  if (/head(phone|set)|ear(bud|phone)/i.test(text)) return 'wired';
  return 'speaker';
}
// Lost: the device heard before is no longer there at all. Plugging something new in is not a loss (it only moves the
// default), and a device chosen in the speaker menu is a deliberate change. Pure.
export function routeLost(before, devices) {
  if (!before) return false;
  const outs = (devices || []).filter(d => d?.kind === 'audiooutput');
  if (before.group) return !outs.some(d => d.deviceId !== 'default' && d.deviceId !== 'communications' && d.groupId === before.group);
  return !outs.some(d => d.deviceId === before.id);
}
// Watches the outputs while a call is on: onLost() once each time the device being heard goes away. Returns stop().
export function watchRoute({ onLost, media = globalThis.navigator?.mediaDevices, chosen = chosenOutput } = {}) {
  if (!media?.enumerateDevices || !media.addEventListener) return () => {};
  let before = null, stopped = false, reading = Promise.resolve();
  const read = () => media.enumerateDevices().then(list => list || [], () => []);
  reading = read().then(list => { if (!stopped) before = outputInUse(list, chosen()); });
  const changed = () => { reading = reading.then(read).then(list => {
    if (stopped) return;
    const lost = routeLost(before, list), gone = before;
    before = outputInUse(list, chosen()) || (lost ? null : before);
    if (lost) onLost?.(outputKind(gone?.label));
  }); };
  media.addEventListener('devicechange', changed);
  return () => { stopped = true; media.removeEventListener('devicechange', changed); };
}
