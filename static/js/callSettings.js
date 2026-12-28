// Call settings (2.4.0, Designs\Call setup\spec.md "Call settings during a call" and the design chat's answers,
// 2026-12-18): the card on a Chats call's bar and the "Calls" group in Settings › Speech and voice show the same rows,
// and both read and write here. The card is a shortcut to these settings, not a copy.
//
//   bubbles     "Fading bubbles when minimised": the talk shown as bubbles over the floating call. Off: just the call.
//   onTop       "Keep the call on top" (F87, 2026-12-23): in a browser that can, the small call window opens by itself when
//               you switch tab (callBrowserFloat.js). Only a browser has the row, and there it takes the bubbles' place:
//               nothing draws bubbles outside the desktop app's own floating call.
//   transcript  "Save the transcript": off, the call record's own transcript is deleted when the call ends (the server
//               does it after the summary, host feature voice_transcript_control); the chat's spoken lines stay.
//
//   captions    "Private captions" (Four call screens, 2026-12-18): the line being said, as one card over a floating call
//               (or over the call bar when the live reply is out of view). On this screen only; never stored, and
//               never moved by the transcript switch, nor it by this one.
//
// All start on (today's behaviour) and are kept on this device. Two choices go with them: the captions' Text size
// (small, medium, large; medium) and how long a saved transcript is kept (Keep it: until deleted, 30 or 7 days).
// Other parts add rows of their own first (addCallSettingRow: the Notch's "Show calls in the notch").
const KEYS = { onTop: 'kairos:call-on-top', bubbles: 'kairos:call-bubbles', transcript: 'kairos:call-save-transcript', captions: 'kairos:call-captions' };
export const CALL_SETTINGS = [
  { name: 'onTop', title: 'Keep the call on top', sub: 'Opens when you leave this tab' },
  { name: 'bubbles', title: 'Fading bubbles when minimised', sub: '' },
  { name: 'captions', title: 'Private captions', sub: 'On this screen only. Never saved.' },
  { name: 'transcript', title: 'Save the transcript', sub: 'Only you can see it' },
];
// The card's three groups, split by thin lines: other parts' rows and the bubbles; captions; the transcript. A
// group's choice belongs to its switch and is dimmed while that switch is off.
export const CALL_CHOICES = {
  captionSize: { key: 'kairos:call-caption-size', title: 'Text size', fallback: 'medium', options: [
    { value: 'small', label: 'A', name: 'Small text' }, { value: 'medium', label: 'A', name: 'Medium text' }, { value: 'large', label: 'A', name: 'Large text' }] },
  keepDays: { key: 'kairos:call-keep-days', title: 'Keep it', fallback: '', options: [
    { value: '', label: 'Until I delete it' }, { value: '30', label: '30 days' }, { value: '7', label: '7 days' }] },
};
export const CALL_GROUPS = [
  { settings: ['bubbles'], extra: true },
  { settings: ['captions'], choice: 'captionSize' },
  { settings: ['transcript'], choice: 'keepDays' },
];
// The groups where they are drawn: in a browser the first one is Keep the call on top (`top`: topCall().setting()).
export const callGroups = top => (top ? [{ settings: ['onTop'], extra: true }, ...CALL_GROUPS.slice(1)] : CALL_GROUPS);
const listeners = new Set();

export function callSetting(name) {
  if (!KEYS[name]) return false;
  try { return localStorage.getItem(KEYS[name]) !== 'off'; } catch { return true; }
}
export function setCallSetting(name, on) {
  if (!KEYS[name]) return;
  try { if (on) localStorage.removeItem(KEYS[name]); else localStorage.setItem(KEYS[name], 'off'); } catch { /* this page only */ }
  for (const fn of [...listeners]) { try { fn(name, !!on); } catch { /* one listener's trouble is its own */ } }
}
// A choice's value: one of its options, else its fallback.
export function callChoice(name) {
  const spec = CALL_CHOICES[name];
  if (!spec) return '';
  let value = null;
  try { value = localStorage.getItem(spec.key); } catch { /* the fallback */ }
  return spec.options.some(option => option.value === value) ? value : spec.fallback;
}
export function setCallChoice(name, value) {
  const spec = CALL_CHOICES[name];
  if (!spec || !spec.options.some(option => option.value === value)) return;
  try { if (value === spec.fallback) localStorage.removeItem(spec.key); else localStorage.setItem(spec.key, value); } catch { /* this page only */ }
  for (const fn of [...listeners]) { try { fn(name, value); } catch { /* one listener's trouble is its own */ } }
}
// Told of every change, from the card or from Settings: (name, value), a switch's value true or false, a choice's
// its option value. Returns the way to stop.
export function onCallSetting(fn) { listeners.add(fn); return () => listeners.delete(fn); }

// Rows other parts put first in both places. `make({ where })`, where is 'card' or 'settings', returns a node, null
// (not shown here) or a Promise of either; it is asked again each time the card or the group is drawn.
const extra = [];
export function addCallSettingRow(make) { if (typeof make === 'function' && !extra.includes(make)) extra.push(make); }
export async function extraCallSettingRows(where) {
  const made = await Promise.all(extra.map(make => Promise.resolve().then(() => make({ where })).catch(() => null)));
  return made.filter(node => node && typeof node === 'object');
}
