// The two device menus of a call in a chat (2.4.0 step D, Designs/Chats/spec.md "Device menus"): a small arrow beside
// Mute yourself opens the microphones, one beside Mute the voice opens the speakers and Volume. The same menus are in
// the call bar and in the floating call. They open upward, and downward when there is no room above.
import { el } from './api.js';
import { CALL_ICONS } from './chatCallIcons.js';
import { getInputDevice, setInputDevice } from './voiceInput.js';
import { outputSupported, chooseOutput, chosenOutput, callVolume, setCallVolume } from './callOutput.js';

const tidy = label => String(label || '').replace(/^Default\s*-\s*/i, '').replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '').trim();

// One kind's devices as menu rows, the one in use ticked. Pure: `all` is what enumerateDevices() gave. With no saved
// choice the system's default is in use: the real device that shares the "default" entry's group.
export function deviceRows(all, kind, chosen) {
  const word = kind === 'audioinput' ? 'Microphone' : 'Speaker';
  const mine = (all || []).filter(d => d.kind === kind && d.deviceId);
  const real = mine.filter(d => d.deviceId !== 'default' && d.deviceId !== 'communications');
  const usual = mine.find(d => d.deviceId === 'default');
  const inUse = real.find(d => d.deviceId === chosen) || (usual && real.find(d => d.groupId && d.groupId === usual.groupId)) || null;
  const rows = real.map((d, at) => ({ id: d.deviceId, label: tidy(d.label) || `${word} ${at + 1}`, chosen: d === inUse }));
  if (!inUse) rows.unshift({ id: '', label: `System ${word.toLowerCase()}`, chosen: true });
  return rows;
}

async function devices() {
  try { return await navigator.mediaDevices.enumerateDevices(); } catch { return []; }
}

// The devices of this page. `controls` gives the live call's controls (agentCall.js), so a microphone chosen during a
// call is used at once.
export function localDevices(controls) {
  return {
    mics: async () => deviceRows(await devices(), 'audioinput', getInputDevice()),
    chooseMic: id => { setInputDevice(id || ''); return controls()?.setMic?.(id); },
    // Only a voice that plays through an AudioContext can be sent to a chosen speaker (callOutput.js).
    speakers: async () => (outputSupported() ? deviceRows(await devices(), 'audiooutput', chosenOutput()) : [{ id: '', label: 'System speaker', chosen: true }]),
    chooseSpeaker: id => chooseOutput(id),
    volume: () => callVolume(),
    setVolume: value => setCallVolume(value),
  };
}

const KINDS = {
  mic: { title: 'Microphone', arrow: 'Choose a microphone', rows: 'mics', choose: 'chooseMic' },
  voice: { title: 'Speaker', arrow: 'Choose a speaker and volume', rows: 'speakers', choose: 'chooseSpeaker' },
};

// Adds the arrows to the two groups ({ mic, voice }: the spans that hold the mute buttons) and opens the menus.
// `source` is localDevices() or the floating window's stand-in. `down()` says whether there is no room above. The browser's
// small window (callTopWindow.js) holds the menu itself: `place()` is the node it goes in, `onToggle(kind or '')` says that one
// opens or closes. The listeners are the ones of the page the groups are in, which may be another window's.
export function deviceMenus({ groups, source, down = () => false, place = null, onToggle = () => {} }) {
  let page = document;
  let open = null, asked = 0;   // { kind, menu, arrow }; which press of an arrow is the newest
  const arrows = {};
  for (const kind of Object.keys(KINDS)) {
    const arrow = el('button', { type: 'button', class: 'chat-call-arrow', 'aria-label': KINDS[kind].arrow, title: KINDS[kind].arrow,
      'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: event => { event.stopPropagation(); if (open?.kind === kind) close(); else show(kind); } });
    arrows[kind] = arrow; groups[kind].append(arrow);
  }
  function paint() {
    const icon = down() ? CALL_ICONS.down : CALL_ICONS.up;
    for (const kind of Object.keys(arrows)) { arrows[kind].innerHTML = icon; arrows[kind].setAttribute('aria-expanded', String(open?.kind === kind)); }
  }
  function close({ focus = false } = {}) {
    if (!open) return;
    const was = open; open = null; was.menu.remove(); paint(); onToggle('');
    page.removeEventListener('pointerdown', outside, true); page.removeEventListener('keydown', keys, true);
    if (focus) was.arrow.focus();
  }
  const outside = event => { if (open && !open.menu.contains(event.target) && !open.arrow.contains(event.target)) close(); };
  const keys = event => { if (event.key === 'Escape' && open) { event.stopPropagation(); close({ focus: true }); } };

  async function show(kind) {
    close();
    const spec = KINDS[kind], arrow = arrows[kind], mine = ++asked;
    onToggle(kind);
    const menu = el('div', { class: 'chat-call-menu', role: 'menu', 'aria-label': spec.title, 'data-kind': kind });
    const list = el('div', { class: 'chat-call-menu-list' });
    const fill = rows => list.replaceChildren(...rows.map(row => {
      const item = el('button', { type: 'button', class: 'chat-call-menu-row', role: 'menuitemradio', 'aria-checked': String(!!row.chosen),
        onclick: async () => { await source[spec.choose](row.id); close({ focus: true }); } }, [el('span', { class: 'chat-call-menu-name', text: row.label })]);
      if (row.chosen) { const tick = el('span', { class: 'chat-call-menu-tick', 'aria-hidden': 'true' }); tick.innerHTML = CALL_ICONS.check; item.append(tick); }
      return item;
    }));
    menu.append(el('span', { class: 'chat-call-menu-label', text: spec.title }), list);
    if (kind === 'voice') {
      const percent = el('span', { class: 'chat-call-volume-percent' });
      const slider = el('input', { type: 'range', class: 'chat-call-volume', min: '0', max: '100', step: '1', 'aria-label': 'Volume' });
      const set = value => { slider.value = String(value); slider.style.setProperty('--p', `${value}%`); percent.textContent = `${value}%`; };
      set(Math.round((Number(await source.volume()) || 0) * 100));
      slider.addEventListener('input', () => { const value = Number(slider.value); set(value); source.setVolume(value / 100); });
      const icon = el('span', { class: 'chat-call-volume-icon', 'aria-hidden': 'true' }); icon.innerHTML = CALL_ICONS.voice;
      menu.append(el('span', { class: 'chat-call-menu-rule', 'aria-hidden': 'true' }), el('span', { class: 'chat-call-menu-label', text: 'Volume' }),
        el('div', { class: 'chat-call-volume-row' }, [icon, slider, percent]));
    }
    fill(await source[spec.rows]());
    if (mine !== asked) return;   // the other arrow was pressed meanwhile, or the call ended
    menu.classList.toggle('is-down', !!down());
    (place?.() || groups[kind]).append(menu); page = menu.ownerDocument || document;
    open = { kind, menu, arrow }; paint();
    // Kept on screen: a menu that would leave the left edge hangs from the group's left side instead.
    if (!place && menu.getBoundingClientRect().left < 8) menu.classList.add('is-left');
    page.addEventListener('pointerdown', outside, true); page.addEventListener('keydown', keys, true);
    (list.querySelector('[aria-checked="true"]') || list.querySelector('button'))?.focus({ preventScroll: true });
  }
  paint();
  return { close, paint, isOpen: () => open?.kind || '', arrows, dispose() { asked++; close(); for (const arrow of Object.values(arrows)) arrow.remove(); } };
}
