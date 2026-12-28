// A call in the notch (2.4.0 Notch redesign, host feature notch_calls; boards Dark-call and Dark-call-open).
// With "Show calls in the notch" on (Call settings, Settings > Models and voice), a call in a chat shows here instead
// of in the floating call. Like the floating call it holds no call of its own: the app's window publishes the call's
// state and talk through main (electron/call-float.js), and every press here is an ask that window carries out
// (window.usageOverlay.callAsk; main checks each one again with cleanAsk).
import { CALL_ICONS } from './chatCallIcons.js';
import { createMascot, KAIROS_SPEC } from './mascot.js';
import { menu } from './notchComposerBar.js';

const build = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

// What the call is doing, in the boards' words. Pure.
export function callWords(state) {
  if (!state?.active) return 'Connecting';
  if (state.micMuted) return 'You are muted';
  return { speaking: 'Kip is speaking', working: 'Working', connecting: 'Connecting' }[state.state] || 'Listening';
}
// How long the call has been on, as m:ss. Pure.
export function callClock(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
// The Kip face's state for the call's state. Pure.
export const callKip = state => (state?.micMuted ? 'sleeping' : state?.state === 'speaking' ? 'speaking' : state?.state === 'working' ? 'thinking' : 'listening');

// onChange: the shell redraws (the call started, ended or changed). setFocus: the keyboard, only while typing.
export function createNotchCall({ bridge, onChange, setFocus }) {
  let state = null, since = 0, line = '', unseen = 0, typed = '', typing = false, open = null, ticker = null, expanded = false;
  const shown = () => !!state?.active && state.inNotch === true;
  const ask = (name, value = null) => bridge.callAsk?.(name, value) ?? Promise.resolve(null);

  // Collapsed (board Dark-call): Kip, what the call is doing and its clock, the microphone and voice, End, and how
  // many lines came while it was closed.
  const bar = build('span', 'n-callbar');
  const smallKip = createMascot({ state: 'listening', size: 22, spec: KAIROS_SPEC });
  const words = build('span', 'n-call-words');
  const iconButton = (label, icon, onClick, className = 'n-ic n-call-ic') => {
    const node = build('button', className); node.type = 'button'; node.setAttribute('aria-label', label); node.title = label; node.innerHTML = icon;
    node.addEventListener('click', event => { event.stopPropagation(); if (event.isTrusted && event.detail !== 0) onClick(event); });
    return node;
  };
  // What a mute button does now: its name, its hover text and its icon.
  const dress = (node, label, icon) => { if (node.title !== label) { node.setAttribute('aria-label', label); node.title = label; node.innerHTML = icon; } };
  function dressMutes(micButton, voiceButton) {
    if (state?.micMuted) dress(micButton, 'Unmute yourself', CALL_ICONS.micOff); else dress(micButton, 'Mute yourself', CALL_ICONS.mic);
    if (state?.voiceMuted) dress(voiceButton, 'Unmute Kip', CALL_ICONS.voiceOff); else dress(voiceButton, 'Mute Kip', CALL_ICONS.voice);
  }
  const mic = iconButton('Mute yourself', CALL_ICONS.mic, () => ask('toggleMic'));
  const voice = iconButton('Mute Kip', CALL_ICONS.voice, () => ask('toggleVoice'));
  const end = iconButton('End call', CALL_ICONS.end, () => ask('hangup'), 'n-ic n-call-end');
  const count = build('span', 'n-count n-call-count');
  bar.append(smallKip, words, mic, voice, end, count);

  function paint() {
    const label = `${callWords(state)} · ${callClock(Date.now() - since)}`;
    words.textContent = label;
    bar.dataset.state = state?.micMuted ? 'muted' : state?.state || 'connecting';
    const kip = callKip(state);
    if (smallKip.getAttribute('state') !== kip) smallKip.setAttribute('state', kip);
    dressMutes(mic, voice);
    count.textContent = String(unseen); count.hidden = !unseen;
    if (current) current.update(label);
  }
  function apply(next) {
    const was = shown();
    state = next && typeof next === 'object' ? next : null;
    if (shown() && !was) { since = Date.now(); line = ''; unseen = 0; }
    if (!shown()) { typing = false; typed = ''; open = null; if (was) setFocus(false); }
    clearInterval(ticker); ticker = shown() ? setInterval(paint, 1000) : null;
    paint(); onChange();
  }

  // Open (board Dark-call-open): the call as a tile with the newest line, the device menus and typing.
  let current = null;
  function panel() {
    const node = build('section', 'n-panel n-call');
    node.dataset.kind = 'call';
    node.setAttribute('role', 'region');
    const back = build('button', 'n-call-kip'); back.type = 'button'; back.setAttribute('aria-label', 'Back to the call');
    const face = createMascot({ state: callKip(state), size: 44, spec: KAIROS_SPEC });
    back.append(face);
    back.addEventListener('click', event => { event.stopPropagation(); if (event.isTrusted && event.detail !== 0) ask('back'); });
    const copy = build('span', 'n-call-copy');
    const eyebrow = build('span', 'n-eyebrow'), said = build('span', 'n-call-line');
    copy.append(eyebrow, said);
    const tools = build('span', 'n-call-tools');
    const chevron = (label, which) => {
      const node = iconButton(label, CALL_ICONS.up, async () => {
        if (open === which) { open = null; onChange(); return; }
        const list = await ask(which === 'mic' ? 'mics' : 'speakers');
        open = which; devices = Array.isArray(list) ? list : []; onChange();
      }, 'n-ic n-call-more');
      node.setAttribute('aria-haspopup', 'menu'); return node;
    };
    const bigMic = iconButton('Mute yourself', CALL_ICONS.mic, () => ask('toggleMic'));
    const bigVoice = iconButton('Mute Kip', CALL_ICONS.voice, () => ask('toggleVoice'));
    const type = iconButton('Type a message', CALL_ICONS.type, () => { typing = !typing; onChange(); });
    tools.append(bigMic, chevron('Choose a microphone', 'mic'), bigVoice, chevron('Choose a speaker and volume', 'speaker'), type);
    const hang = iconButton('End call', CALL_ICONS.end, () => ask('hangup'), 'n-ic n-call-end n-call-end-big');
    const tile = build('div', 'n-call-tile');
    tile.append(back, copy, tools, hang);
    node.append(tile);
    // A device menu, under the tile: the app's window lists them and switches (chatCallDevices.js).
    if (open) {
      // The rows chatCallDevices.js deviceRows makes: { id ('' is the system's own), label, chosen }.
      const list = devices.filter(device => device && typeof device.id === 'string').map(device => ({ id: device.id, label: String(device.label || 'Device') }));
      const chosen = devices.find(device => device?.chosen);
      node.append(menu({ label: open === 'mic' ? 'Microphones' : 'Speakers', current: chosen ? chosen.id : null, items: list,
        onPick: id => { ask(open === 'mic' ? 'chooseMic' : 'chooseSpeaker', id); open = null; onChange(); } }));
    }
    // Typing a line into the call: Enter sends it, Escape puts it away. The keyboard only while the field is open.
    let field = null;
    if (typing) {
      const row = build('div', 'n2-bar n-call-type');
      field = build('input', 'n2-field'); field.type = 'text'; field.placeholder = 'Type to Kip'; field.setAttribute('aria-label', 'Type to Kip');
      field.value = typed; field.addEventListener('input', () => { typed = field.value; });
      field.addEventListener('keydown', event => {
        if (event.key === 'Escape') { event.preventDefault(); typing = false; setFocus(false); onChange(); }
        else if (event.key === 'Enter' && !event.isComposing && field.value.trim()) { event.preventDefault(); ask('send', field.value.trim()); field.value = typed = ''; }
      });
      row.append(field); node.append(row);
    }
    const view = {
      key: `call:${open || ''}:${typing}`, kind: 'call', kip: callKip(state), glow: '', node, sticky: () => typing || !!open,
      update(label) { eyebrow.textContent = label; said.textContent = line ? `“${line}”` : ''; node.setAttribute('aria-label', `Call · ${label}`); face.setAttribute('state', callKip(state)); dressMutes(bigMic, bigVoice); },
      focus() { if (field) { setFocus(true); field.focus(); } },
      dispose() { if (current === view) current = null; if (field) setFocus(false); },
    };
    current = view; paint();
    return view;
  }
  let devices = [];

  bridge.onCallState?.(apply);
  bridge.onCallBubble?.(bubble => {
    if (!shown() || bubble?.who !== 'kairos' || typeof bubble.text !== 'string') return;
    const fresh = bubble.text !== line && !(line && bubble.text.startsWith(line));
    line = bubble.text;
    if (!expanded && fresh) unseen += 1;
    paint();
  });

  return {
    bar,
    get shown() { return shown(); },
    // The notch shows calls only with its host feature on; main then sends the call here instead of the floating call.
    async enable(on) {
      bridge.setCalls?.(on);
      if (on) apply(await bridge.callState?.());
      else apply(null);
    },
    setExpanded(on) { expanded = on; if (on && unseen) { unseen = 0; paint(); } if (!on && (typing || open)) { typing = false; open = null; setFocus(false); onChange(); } },
    want() { return shown() ? { key: `call:${open || ''}:${typing}`, make: () => { const view = panel(); requestAnimationFrame(() => view.focus()); return view; } } : null; },
  };
}
