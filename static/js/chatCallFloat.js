// The floating call (2.4.0 step D, Designs/Chats/spec.md "The floating call"): three separate pieces in a row, 40 px
// tall and 8 px apart: the light (a click goes back to the chat), the controls (Mute yourself and Mute the voice with
// their arrows, Type) and End. It can be dragged anywhere and stays where it is dropped, kept fully on screen; the
// place is remembered. Typing, the menus and the fading bubbles sit above it, or below when there is no room above.
// One for every call: a chat's, Kip's, a bot's and a room's (kipCall.js, with its face in the light), at one remembered place.
// The arrow keys on the light move it too, 16 px a press, with Shift 64.
// The same piece is drawn inside the app (another page of Kairos while a call is on) and in the desktop app's small
// always-on-top window (static/call-float.html), which hands in its own `adapter` and `mover`.
import { el } from './api.js';
import { CALL_ICONS } from './chatCallIcons.js';
import { deviceMenus } from './chatCallDevices.js';

const KEY_STEP = 16, KEY_LEAP = 64;
export const FLOAT_EDGE = 16;        // the first place: bottom right, this far from the edges
const ROOM_ABOVE = 250;              // the speaker menu's height and a little air
// A bubble stays while its line is still being said (Kairos speaking it, you still saying it), then this long after
// (David, 2026-12-17: 6 s from the moment it appeared took a reply away while Kairos was still speaking it).
const BUBBLE_MS = 8000, BUBBLE_MAX = 3;

// Where the row goes: the place the person chose, kept fully inside `area`; with none, bottom right, or right under `top` (in
// another chat, under its header, so it never covers the newest words or the prompt box; F87 row 14, David 2026-12-23). Pure.
export function floatPlace(saved, size, area, edge = FLOAT_EDGE, top = null) {
  const maxX = Math.max(0, area.width - size.width), maxY = Math.max(0, area.height - size.height);
  const fits = saved && Number.isFinite(saved.x) && Number.isFinite(saved.y);
  const x = fits ? saved.x : maxX - edge, y = fits ? saved.y : Number.isFinite(top) ? top : maxY - edge;
  return { x: Math.round(Math.min(maxX, Math.max(0, x))), y: Math.round(Math.min(maxY, Math.max(0, y))) };
}
// Which way the typing piece, the bubbles and the menus open from a row at `place`. Pure.
export const floatSides = (place, size, area) => ({ down: place.y < ROOM_ABOVE, left: place.x + size.width < 320 && place.x < area.width / 2 });

// A mute button's look and name, written only when it changes: a call says how it is many times a second.
export function paintMute(node, muted, off, on, mute, unmute) {
  const label = muted ? unmute : mute;
  if (node.getAttribute('aria-pressed') === String(muted) && node.title === label) return;
  node.setAttribute('aria-pressed', String(muted)); node.innerHTML = muted ? off : on; node.setAttribute('aria-label', label); node.title = label;
}
const iconButton = (cls, label, icon, onclick) => {
  const node = el('button', { type: 'button', class: cls, 'aria-label': label, title: label, onclick });
  node.innerHTML = icon;
  return node;
};

// `adapter`: snapshot() -> the call's state with its line ({ state }), subscribe(fn) -> off, toggleMic(), toggleVoice(),
// send(text), hangup(), back(), devices (chatCallDevices.js source), and optionally bubbles(fn) -> off.
// `mover` (the desktop window): { drag(dx, dy), drop(), sides() }; without it the row moves inside `host` and keeps its
// place under `placeKey` in this browser. `firstTop()`: where its top goes until the person moves it, or null for bottom right;
// `firstPlace(size)`: that whole place, { x, y }, or null. `names`: the call's own words for { root, back, mute, unmute }.
// A snapshot's `unread` (the words for it) puts a dot on Type, which then asks the adapter to openChat().
export function mountCallFloat({ adapter, host = document.body, mover = null, placeKey = 'kairos:call-float:inside', firstTop = () => null, firstPlace = () => null, names = {} }) {
  const backTo = names.back || 'Back to the chat';
  let snap = adapter.snapshot(), place = null, sides = { down: false, left: false };
  const light = el('button', { type: 'button', class: 'chat-call-float-light', 'aria-label': backTo, title: backTo, ...(mover ? {} : { 'aria-description': 'The arrow keys move the call.' }) });
  const mic = iconButton('chat-call-icon chat-call-mute', 'Mute yourself', CALL_ICONS.mic, () => adapter.toggleMic());
  const voice = iconButton('chat-call-icon chat-call-mute', 'Mute the voice', CALL_ICONS.voice, () => adapter.toggleVoice());
  const micGroup = el('span', { class: 'chat-call-device', 'data-device': 'mic' }, [mic]);
  const voiceGroup = el('span', { class: 'chat-call-device', 'data-device': 'voice' }, [voice]);
  const typeButton = iconButton('chat-call-icon chat-call-float-typebtn', 'Type a message', CALL_ICONS.type, () => { if (unread()) adapter.openChat?.(); else showType(typing.hidden); });
  typeButton.setAttribute('aria-expanded', 'false');
  const controls = el('span', { class: 'chat-call-float-controls' }, [micGroup, voiceGroup, typeButton]);
  const end = iconButton('chat-call-float-end', 'End call', CALL_ICONS.end, () => adapter.hangup());
  const input = el('input', { type: 'text', class: 'chat-call-float-input', 'aria-label': 'Type into the call', autocomplete: 'off', maxlength: '2000' });
  const send = iconButton('chat-call-float-send', 'Send message', CALL_ICONS.send, () => submit());
  const typing = el('div', { class: 'chat-call-float-type', hidden: true }, [input, send]);
  const talk = el('div', { class: 'chat-call-float-talk', 'aria-live': 'polite' });
  const row = el('div', { class: 'chat-call-float-row' }, [light, controls, end]);
  const root = el('div', { class: 'chat-call-float', role: 'group', 'aria-label': names.root || 'Call', 'data-where': mover ? 'outside' : 'inside' }, [talk, typing, row]);
  const menus = deviceMenus({ groups: { mic: micGroup, voice: voiceGroup }, source: adapter.devices, down: () => sides.down });

  const unread = () => (typeof snap.unread === 'string' ? snap.unread : '');
  function submit() {
    const text = input.value.trim();
    if (!text || adapter.send(text) === false) return;
    input.value = ''; input.focus();
  }
  function showType(on) {
    typing.hidden = !on; typeButton.setAttribute('aria-expanded', String(!!on));
    if (on) { menus.close(); input.focus(); } else input.value = '';
    mover?.resized?.();
  }
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); submit(); }
    else if (event.key === 'Escape') { event.stopPropagation(); showType(false); typeButton.focus(); }
  });

  function paint() {
    root.dataset.state = snap.line?.state || 'connecting';
    root.classList.toggle('is-sharing', !!snap.sharing);   // a gold dot on the light while the screen is shared
    paintMute(mic, !!snap.micMuted, CALL_ICONS.micOff, CALL_ICONS.mic, 'Mute yourself', 'Unmute yourself');
    paintMute(voice, !!snap.voiceMuted, CALL_ICONS.voiceOff, CALL_ICONS.voice, names.mute || 'Mute the voice', names.unmute || 'Unmute the voice');
    mic.disabled = voice.disabled = snap.active === false;
    const type = unread() || 'Type a message';
    typeButton.classList.toggle('has-unread', !!unread());
    if (typeButton.title !== type) { typeButton.title = type; typeButton.setAttribute('aria-label', type); }
  }
  function setSides(next) {
    sides = { down: !!next.down, left: !!next.left };
    root.classList.toggle('is-down', sides.down); root.classList.toggle('is-left', sides.left);
    menus.paint();
  }

  // -- the place ---------------------------------------------------------------------------------------------------
  const area = () => ({ width: window.innerWidth, height: window.innerHeight });
  const size = () => ({ width: row.offsetWidth || 226, height: row.offsetHeight || 40 });
  function put(next) {
    place = floatPlace(next || firstPlace(size()), size(), area(), FLOAT_EDGE, firstTop());
    root.style.left = `${place.x}px`; root.style.top = `${place.y}px`;
    setSides(floatSides(place, size(), area()));
  }
  const saved = () => { try { return JSON.parse(localStorage.getItem(placeKey) || 'null'); } catch { return null; } };
  let chosen = saved();   // where the person put it; null until they move it
  const keep = () => { chosen = place; try { localStorage.setItem(placeKey, JSON.stringify(place)); } catch { /* the place lasts this call */ } };
  const onResize = () => { if (!mover) put(drag ? place : chosen); };

  // -- moving it: by the light or any empty part of the controls piece; a plain click still does the button's job ---
  let drag = null, moved = false;
  const begin = event => {
    if (event.button !== 0) return;
    cancelDrag();
    if (event.currentTarget === controls && event.target.closest('button, input, .chat-call-menu')) return;
    drag = { id: event.pointerId, x: event.screenX, y: event.screenY, from: place, node: event.currentTarget }; moved = false;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* still tracked by the events below */ }
  };
  const move = event => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.screenX - drag.x, dy = event.screenY - drag.y;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    if (!moved) { moved = true; root.classList.add('is-moving'); menus.close(); }
    if (mover) { mover.drag(dx, dy); return; }
    put({ x: drag.from.x + dx, y: drag.from.y + dy });
  };
  const finish = event => {
    if (!drag || event.pointerId !== drag.id) return;
    try { drag.node.releasePointerCapture(drag.id); } catch { /* already released */ }
    drag = null; root.classList.remove('is-moving');
    if (!moved) return;
    if (mover) mover.drop(); else keep();
  };
  // A drag that cannot finish by itself (the window was hidden under the pointer, the capture was taken away): it
  // ends where it is, so the next press starts a new one.
  const cancelDrag = () => {
    if (!drag) return;
    const was = drag; drag = null; root.classList.remove('is-moving');
    try { was.node.releasePointerCapture(was.id); } catch { /* already released */ }
    if (moved) { moved = false; if (mover) mover.drop(); else keep(); }
  };
  for (const node of [light, controls]) {
    node.addEventListener('pointerdown', begin); node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', finish); node.addEventListener('pointercancel', finish);
    node.addEventListener('lostpointercapture', event => { if (drag && event.pointerId === drag.id) cancelDrag(); });
  }
  // The click that ends a drag is not a press of the light.
  light.addEventListener('click', event => { if (moved) { moved = false; event.preventDefault(); return; } adapter.back(); });

  // The keyboard moves it as well. (The desktop's own window never has the keyboard but for typing.)
  const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (!mover) light.addEventListener('keydown', event => {
    const way = ARROWS[event.key];
    if (!way || event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault(); event.stopPropagation(); menus.close();
    const step = event.shiftKey ? KEY_LEAP : KEY_STEP;
    put({ x: place.x + way[0] * step, y: place.y + way[1] * step }); keep();
  });
  /** The face of who is called, in the light's place. */
  const setFace = node => { light.classList.add('has-face'); light.replaceChildren(el('span', { class: 'chat-call-float-face', 'aria-hidden': 'true' }, [node])); };

  // -- the talk as small bubbles (window minimised): at most three, each fading a few seconds after it is said -------
  function bubble({ who, text, turn }) {
    const words = String(text || '').trim();
    if (!words) return;
    // A line grows as it is said: its bubble is rewritten, not repeated. A line with a turn key is found by it (the
    // saved line then replaces the words heard so far); without one, the newest open bubble of Kairos is the one.
    const last = talk.lastElementChild;
    const same = turn ? [...talk.children].find(node => node.dataset.turn === turn)
      : (last && last.dataset.who === who && who === 'kairos' && last.dataset.open === 'true' ? last : null);
    if (same && !same.classList.contains('is-leaving')) { same.firstChild.textContent = words; arm(same); return; }
    for (const old of talk.children) old.dataset.open = 'false';
    const node = el('div', { class: 'chat-call-float-bubble', 'data-who': who, 'data-open': 'true' }, [el('span', { class: 'chat-call-float-words', text: words })]);
    if (turn) node.dataset.turn = turn;
    talk.append(node);
    while (talk.children.length > BUBBLE_MAX) { clearTimeout(talk.firstElementChild._gone); talk.firstElementChild.remove(); }
    arm(node); mover?.resized?.();
  }
  // Still being said: the newest bubble of Kairos while the call says Kairos is speaking, the newest of yours while it
  // hears you. Such a bubble waits; it starts its time once the saying is over.
  const saying = node => {
    const now = snap.line?.state || snap.state, newest = [...talk.children].reverse().find(item => item.dataset.who === node.dataset.who);
    return newest === node && (node.dataset.who === 'kairos' ? now === 'speaking' : now === 'you');
  };
  function arm(node) {
    clearTimeout(node._gone); node.classList.remove('is-leaving'); node._held = false;
    node._gone = setTimeout(() => {
      if (saying(node)) { node._held = true; return; }
      node.classList.add('is-leaving'); node._gone = setTimeout(() => { node.remove(); mover?.resized?.(); }, 600);
    }, BUBBLE_MS);
  }
  // The saying is over: a held bubble gets its full time from now.
  const release = () => { for (const node of talk.children) if (node._held && !saying(node)) arm(node); };

  const offState = adapter.subscribe(next => { snap = next; paint(); release(); });
  const offTalk = adapter.bubbles?.(bubble);
  host.append(root);
  paint();
  if (mover) setSides(mover.sides?.() || sides); else { put(chosen); window.addEventListener('resize', onResize); }

  return {
    root, row, controls, light, menus, bubble, setSides, setFace, showType, cancelDrag,
    clearTalk() { for (const node of [...talk.children]) { clearTimeout(node._gone); node.remove(); } },
    place: () => ({ ...place }),
    // The row changed its width, or the page under it changed: it is placed again. Never while it is being moved.
    refit() { if (!mover && !drag) { chosen = saved() || chosen; put(chosen); } },
    remove() {
      cancelDrag(); offState?.(); offTalk?.(); menus.dispose(); window.removeEventListener('resize', onResize);
      for (const node of talk.children) clearTimeout(node._gone);
      root.remove();
    },
  };
}
