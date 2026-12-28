// A call with Kip, as the Kip boards draw it (Designs/Kip, kc-listen, kc-you, kc-speak, kc-work, kc-muted, kc-type,
// kc-captions, kc-menu, kc-min, kc-min-tab): the call takes Kip's page in its own tab, "Call with Kip", with Kip's face
// in its orbits, a status line with the clock, a line of bars that follows the voice, the words being said, and under
// them the call's keys (microphone and speaker with their menus, captions, minimise, End call) and "Type instead…".
// Minimised, the conversation comes back and the call floats at its bottom right (it can be moved to the top right).
// The call itself is the bot call engine (agentCall.js) with this as its surface, as Chats does (chatCall.js); the
// device menus are Chats' own (chatCallDevices.js). Live captions open in Kip's side card. Styles: ../css/kip-call.css.
import { callFeature } from './callFeatures.js';
import { el } from './api.js';
import { agentCall } from './agentCall.js';
import { CALL_ICONS } from './chatCallIcons.js';
import { deviceMenus, localDevices } from './chatCallDevices.js';
import { callSetting, setCallSetting, onCallSetting } from './callSettings.js';
import { mountCallSetup } from './chatCallSetup.js';
import { callLine, floatTop } from './chatCall.js';
import { topCall, topButton, TOP_FAILED } from './callBrowserFloat.js';

const svg = (body, size = 16, width = 1.8) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const ICONS = {
  ...CALL_ICONS,
  end: svg('<path d="M4 14c5-4.5 11-4.5 16 0l-2.2 2.6-3-1.4v-2.4a9 9 0 0 0-5.6 0v2.4l-3 1.4z"></path>'),
  screen: svg('<path d="M3 5h18v11H3z"></path><path d="M8 20h8"></path><path d="M12 16v4"></path>'),
  captions: svg('<path d="M3 6h18v12H3z"></path><path d="M7 11h4"></path><path d="M13 11h4"></path><path d="M7 14h7"></path>'),
  minimise: svg('<path d="M4 5h16v14H4z"></path><path d="M12 12h6v5h-6z"></path>'),
  chat: svg('<path d="M4 5h16v11H9l-5 4z"></path>', 15),
  panel: svg('<rect x="4" y="5" width="16" height="14" rx="2"></rect><path d="M10 5v14"></path>', 15),
  wave: svg('<path d="M3 8a5 5 0 0 1 0 8"></path><path d="M7 5a9 9 0 0 1 0 14"></path>', 14),
  keyboard: svg('<path d="M3 7h18v10H3z"></path><path d="M7 11h.01"></path><path d="M11 11h.01"></path><path d="M15 11h.01"></path><path d="M8 14h8"></path>'),
  send: svg('<path d="M12 19V5M6 11l6-6 6 6"></path>'),
};
// The bars' resting shape (kc-speak): a voice's outline, scaled by how loud it is.
const SHAPE = [3, 9, 10, 12, 13, 4, 7, 12, 16, 20, 12, 9, 9, 16, 25, 20, 17, 6, 13, 27, 27, 26, 15, 3, 19, 21, 24, 19, 6, 10, 14, 18, 18, 9, 7, 7, 12, 14, 7, 9, 3];
// The orbits (kc-*): size and tilt of each ellipse.
const ORBITS = [[380, 190, -14], [360, 210, 12], [340, 170, 34], [390, 150, -32], [300, 230, 4]];

export const clock = seconds => {
  const whole = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

// What the stage shows for a moment of the call. Pure, so it is tested without a page. `name` is Kip's shown name.
export function stageLine(snap, { name = 'Kip', speakingNow = false, reply = '' } = {}) {
  if (!snap?.active) return { state: 'connecting', status: snap?.error || `Calling ${name}…`, words: '' };
  if (snap.micMuted) return { state: 'muted', status: 'You are muted', words: '' };
  if (snap.state === 'speaking') return { state: 'speaking', status: `${name} is speaking`, words: reply };
  if (snap.hearing && ['listening', 'transcribing'].includes(snap.state)) return { state: 'you', status: 'Listening', words: snap.hearing };
  if (['thinking', 'transcribing', 'preparing'].includes(snap.state) || snap.working) return { state: 'working', status: 'Working', words: '' };
  return { state: speakingNow ? 'you' : 'listening', status: 'Listening', words: '' };
}
// The last sentence of what Kip is saying, as the stage quotes it.
export const lastSentence = text => {
  const parts = String(text || '').replace(/\s+/g, ' ').trim().match(/[^.!?]+[.!?]*/g) || [];
  return (parts.at(-1) || '').trim();
};

// ---- The one live call per bot (as chatCall.js keeps a Chats call) --------------------------------------------------
// The call outlives its page: another tab can take the view mid-call, and the engine (agentCall.js) must not be disposed
// with the page, or it falls back to its old call screen. The engine's surface is this forwarder; the bot's page on screen
// takes it (`target`), and while there is none the call floats as its pill over whatever page is showing (`away`).
// Kip and every bot's chat page (botsChatPage.js, David 2026-12-18) draw their call with this; each bot has its own slot,
// so a bot's page opening never takes or ends another bot's call. The slot '' is the default (and the UI checks').
const slots = new Map();
function slotFor(id = '') {
  let slot = slots.get(id);
  if (slot) return slot;
  const live = { call: null, agentId: '', ctl: null, target: null, last: null, lines: [], linesFor: 0, away: null, opts: null, corner: null, shown: null, toChat: false };
  const proxy = {
    setupCard: true,   // what stops the call (no model, a download, a blocked microphone) is Chats' call setup card, never the old call screen
    update(next) {
      live.last = next;
      shellFeed?.state(slot, next); topCall().update(source, next);
      (live.target || live.away)?.surface.update(next);
      if (!next.active && !next.starting) { live.toChat = false; live.away?.dispose(); live.away = null; }
      else if (!live.target) showAway(slot);
    },
    // The call's conversation is on screen: its page is, with the call minimised over that same conversation (agentCall.js watches
    // for a new message while it is not, and the small call window shows its dot).
    chatSeen: () => !document.hidden && !!live.target?.showsChat() && live.shown?.sessionId?.() === live.ctl?.current.sessionId?.(),
    level: (name, value) => (live.target || live.away)?.surface.level(name, value),
    said: heard => topCall().said(source, heard),
    reply: text => { shellFeed?.reply(slot, text); topCall().reply(source, text); return (live.target || live.away)?.surface.reply(text); },
  };
  // The browser's small window (callBrowserFloat.js): this bot's call, with its face where a Chats call has the light.
  const keys = () => live.call?.controls;
  const answering = () => { const list = live.opts?.members?.(); return list ? list.find(m => m.id === live.last?.speaker?.id) || list[0] || null : null; };
  const source = { name: () => live.opts?.name() || 'Kip', line: snap => callLine(snap), sessionId: () => live.ctl?.current.sessionId?.() || '',
    face: (size, state) => answering()?.face(size) || live.opts?.face(size, state) || el('span'), faceKey: () => answering()?.id || '',
    goTo: () => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: live.opts?.home || { tab: 'kip' } })),
    toggleMic: () => keys()?.toggleMic(), toggleVoice: () => keys()?.toggleVoice(), send: text => !!keys()?.send?.(text), hangup: () => keys()?.hangup(), devices: localDevices(keys) };
  slot = { id, live, proxy };
  slots.set(id, slot);
  return slot;
}
const ongoing = live => { const controls = live.call?.controls; return !!controls && (controls.isActive?.() || !!controls.snapshot?.().starting); };
// For the UI checks (bots-kippage-checks.cjs): the default slot's live call and the engine's surface.
export const _testing = slotFor('');
// For the UI checks: a bot's own slot (its page's call is `live.target`).
export const _slot = id => slotFor(id);
// ---- The floating call outside the app (the desktop shell's own window, electron/call-float.js) ---------------------
// A call with Kip or a bot floats outside the Kairos window when you leave it, as a Chats call does (chatCall.js
// connectCallShell, which only knows Chats calls): this publishes the call's state and its talk, and carries out what
// that window asks while the call is on. `shell` is window.jarvis.callFloat; the UI checks pass a stand-in.
let shellFeed = null;
export function connectKipCallShell(shell, doc = document) {
  let current = null, heard = '';
  const turns = { you: { n: 0, text: '' }, kairos: { n: 0, text: '' } };
  // One bubble per turn, rewritten as it grows (the same turn keys as Chats': y1, k1, ...).
  const say = (who, text) => {
    const words = String(text || '').trim();
    if (!words || !callSetting('bubbles')) return;
    const turn = turns[who], other = turns[who === 'you' ? 'kairos' : 'you'];
    if (!turn.text || !words.startsWith(turn.text)) turn.n++;
    turn.text = words; other.text = '';
    shell.bubble?.({ who, text: words, turn: `${who === 'you' ? 'y' : 'k'}${turn.n}` });
  };
  shellFeed = {
    state(slot, snap) {
      const on = !!(snap?.active || snap?.starting);
      if (!on && current !== slot) return;   // another bot's call ending is not this one's
      current = on ? slot : null;
      const line = callLine(snap || {});
      shell.publish({ active: !!snap?.active, state: line.state, micMuted: !!snap?.micMuted, voiceMuted: !!snap?.voiceMuted,
        appearance: doc.documentElement?.dataset.appearance || '' });
      if (line.state === 'you' && line.own && line.text !== heard) { heard = line.text; say('you', line.text); }
    },
    reply(slot, text) { if (current === slot) say('kairos', text); },
  };
  shell.onAsk?.((name, value) => {
    const controls = current?.live.call?.controls;
    if (!controls?.isActive?.()) return undefined;   // no Kip or bot call: not this page's to answer (a Chats call answers its own)
    const devices = localDevices(() => controls);
    switch (name) {
      case 'toggleMic': controls.toggleMic(); return true;
      case 'toggleVoice': controls.toggleVoice(); return true;
      case 'send': return !!controls.send?.(String(value || ''));
      case 'hangup': controls.hangup(); return true;
      case 'back': doc.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: current.live.opts?.home || { tab: 'kip' } })); return true;
      case 'mics': return devices.mics();
      case 'chooseMic': return Promise.resolve(devices.chooseMic(String(value || ''))).then(() => true);
      case 'speakers': return devices.speakers();
      case 'chooseSpeaker': devices.chooseSpeaker(String(value || '')); return true;
      case 'volume': return devices.volume();
      case 'setVolume': return devices.setVolume(Number(value));
      default: return undefined;
    }
  });
  return shellFeed;
}
if (typeof window !== 'undefined' && window.jarvis?.callFloat) connectKipCallShell(window.jarvis.callFloat);
/** The call engine for a bot's conversation (botsChat.js `callEngine`): one per bot, kept while its call is on. */
export function kipCallEngine(agent, controller) {
  const { live, proxy } = slotFor(agent.id);
  live.shown = controller;
  if (live.call && live.agentId === agent.id && ongoing(live)) {
    if (controller.sessionId?.() === live.ctl.current.sessionId?.()) live.ctl.current = controller;
    live.call.controls.chatShown?.();
  } else {
    live.call?.dispose?.();
    const ctl = live.ctl = { current: controller };
    const forward = {};
    for (const [key, value] of Object.entries(controller)) forward[key] = typeof value === 'function' ? (...args) => ctl.current[key]?.(...args) : value;
    forward.summarySaved = async (...args) => { try { return await ctl.current.summarySaved?.(...args); } catch { return undefined; } };
    live.agentId = agent.id; live.call = agentCall(agent, { ...forward, surface: proxy });
  }
  const call = live.call;
  return { button: call.button, controls: call.controls, update() {},
    dispose() { if (live.call !== call || ongoing(live)) return; live.call = null; call.dispose(); } };
}
// Away from the bot's page: the call's pill, alone, at the window's bottom right, or at the top right under the header while a chat
// is open (F87 row 14), until the person moves it; Back to the call opens the page.
function showAway(slot) {
  const { live } = slot;
  if (live.away || !live.opts || !ongoing(live)) return;
  const host = el('div', { class: 'is-designed kcl-away' });
  document.body.append(host);
  const away = mountKipCall({ ...live.opts, agentId: slot.id, page: host, away: true });
  const dispose = away.dispose;
  away.dispose = () => { dispose(); host.remove(); };
  live.away = away;
}

const button = (cls, label, icon, onclick) => {
  const node = el('button', { type: 'button', class: cls, 'aria-label': label, title: label, onclick });
  node.innerHTML = icon;
  return node;
};

/**
 * Mounts Kip's call on its page. `page` holds the stage and the floating call; `face(size, state)` draws Kip;
 * `controls()` is the live call's controls (agentCall.js `controls`); `start()` presses Call; `onCaptions(open)` opens
 * or closes the Live captions side card; `onChange(calling, minimised)` lets the page hide its own parts.
 * `agentId` picks the bot's call slot; `home` is where Back to the call goes from another tab (a jarvis:navigate detail) and
 * `view` the page's data-view, for the window title; `members()` turns the stage into a group call's (a room's or a team's).
 */
export function mountKipCall({ page, agentId = '', home = { tab: 'kip' }, view = 'kip', name = () => 'Kip', face, controls, start, onCaptions, onChange, onTitle, members = null, away = false }) {
  const slot = slotFor(agentId), live = slot.live;
  if (!away) live.opts = { name, face, home, view, members, controls: () => live.call?.controls || controls?.() || null };
  let snap = null, minimised = false, speakingUntil = 0, reply = '', started = 0, tickTimer = null, disposed = false;
  const lines = live.lines;     // the captions: { who: 'kip' | 'you', text }, the live call's own
  let liveYou = null, liveKip = null;
  const captionsListeners = new Set();
  // Mute the voice: one bot's, or a group call's every voice.
  const voiceLabel = muted => (typeof members === 'function' ? (muted ? 'Unmute the voices' : 'Mute the voices') : `${muted ? 'Unmute' : 'Mute'} ${name()}`);

  // ---- The stage -------------------------------------------------------------------------------------------------
  // The orbits (the boards' five ellipses), each swaying on its own, with a light travelling round it (kip-call.css).
  const orbits = el('span', { class: 'kcl-orbits', 'aria-hidden': 'true' });
  orbits.innerHTML = `<svg viewBox="-200 -125 400 250" overflow="visible">${ORBITS.map(([w, hgt, turn], i) => {
    const rx = w / 2, ry = hgt / 2, path = `M ${-rx} 0 A ${rx} ${ry} 0 1 1 ${rx} 0 A ${rx} ${ry} 0 1 1 ${-rx} 0`;
    return `<g class="kcl-orbit" style="--turn:${turn}deg;--sway:${9 + i * 2.5}s;--i:${i}"><ellipse rx="${rx}" ry="${ry}"></ellipse>`
      + `<circle class="kcl-comet" r="${i % 2 ? 2.2 : 3}"><animateMotion dur="${11 + i * 3.5}s" repeatCount="indefinite" begin="-${i * 2.3}s" path="${path}"${i % 2 ? ' keyPoints="1;0" keyTimes="0;1" calcMode="linear"' : ''}></animateMotion></circle></g>`;
  }).join('')}</svg>`;
  const faceBox = el('span', { class: 'kcl-face', 'aria-hidden': 'true' });
  const halo = el('span', { class: 'kcl-halo', 'aria-hidden': 'true' });
  const ripples = el('span', { class: 'kcl-ripples', 'aria-hidden': 'true' });
  const ring = el('span', { class: 'kcl-ring' }, [faceBox]);
  const hero = el('div', { class: 'kcl-hero' }, [halo, orbits, ripples, ring]);
  // The sky behind the call: three slow blooms in the look's colours, a field of small stars, the edges dimmed. It is the
  // window's, not the page's (David, 2026-12-18): drawn behind the sidebar and the top bar, so the call blends into both.
  const sky = el('div', { class: 'kcl-sky is-window', 'aria-hidden': 'true', hidden: true }, [
    el('span', { class: 'kcl-bloom is-gold' }), el('span', { class: 'kcl-bloom is-blue' }), el('span', { class: 'kcl-bloom is-rose' }),
    el('span', { class: 'kcl-stars' }, Array.from({ length: 42 }, (_, i) => {
      const star = el('i');
      const x = (i * 73.13) % 100, y = (i * 41.7 + (i % 7) * 9.3) % 100;
      star.style.cssText = `left:${x.toFixed(1)}%;top:${y.toFixed(1)}%;--d:${(i % 9) * .7}s;--t:${3 + (i % 5)}s;--s:${i % 6 === 0 ? 3 : i % 3 === 0 ? 2 : 1.5}px`;
      return star;
    })),
    el('span', { class: 'kcl-vignette' }),
  ]);
  const floor = el('span', { class: 'kcl-floor', 'aria-hidden': 'true' });
  const status = el('span', { class: 'kcl-status', role: 'status', 'aria-live': 'polite' });
  // The model the call talks on, one small line under the status that takes no room (AR26); only while bot_model_choice is on.
  const modelLine = el('span', { class: 'kcl-model' });
  const bars = el('span', { class: 'kcl-bars', 'aria-hidden': 'true' }, SHAPE.map(() => el('span', { class: 'kcl-bar' })));
  const words = el('span', { class: 'kcl-words' });
  const stopButton = el('button', { type: 'button', class: 'kcl-chip', onclick: () => controls()?.stop?.() });
  stopButton.innerHTML = ICONS.stop; stopButton.append(el('span', { text: 'Stop' }));
  let finishOn = false;
  callFeature('call_finish_speaking').then(on => { finishOn = on; }).catch(() => {});
  const finishButton = el('button', { type: 'button', class: 'kcl-chip', 'data-action': 'finish', hidden: true, onclick: () => controls()?.finishSpeaking?.() });
  finishButton.innerHTML = ICONS.stop; finishButton.append(el('span', { text: 'Finish speaking' }));
  const sharingPill = el('span', { class: 'kcl-sharing', role: 'status', hidden: true }, [el('span', { class: 'kcl-sharing-dot', 'aria-hidden': 'true' }), el('span', { text: 'Sharing your screen' }),
    el('button', { type: 'button', class: 'kcl-sharing-stop', text: 'Stop sharing', onclick: () => controls()?.screen?.stop?.() })]);
  const action = el('span', { class: 'kcl-action' }, [sharingPill, stopButton, finishButton]);
  // A group call (a room's or a team's; the Bots board "Group call in Orbit team"): the members' faces in a row, a gold ring on
  // the one answering, each with its name and what it is doing; the line over them names the room and the clock.
  const group = typeof members === 'function';
  const crowd = group ? el('div', { class: 'kcl-members', role: 'list' }) : null;
  const stage = el('div', { class: `kcl-stage${group ? ' is-group' : ''}` }, group ? [status, modelLine, crowd, bars, words, action] : [hero, status, modelLine, bars, words, action]);
  let crowdKey = '';
  function paintMembers(line) {
    const list = members() || [], speakerId = snap?.speaker?.id || '';
    const answering = speakerId && ['speaking', 'working'].includes(line.state);
    const key = list.map(m => m.id).join(',');
    if (key !== crowdKey) {
      crowdKey = key;
      crowd.replaceChildren(...list.map(m => el('div', { class: 'kcl-member', role: 'listitem', 'data-member': m.id }, [
        el('span', { class: 'kcl-member-ring' }, [m.face(56)]), el('span', { class: 'kcl-member-name', text: m.name }), el('span', { class: 'kcl-member-state' })])));
    }
    for (const node of crowd.children) {
      const on = answering && node.dataset.member === speakerId;
      node.classList.toggle('is-speaking', !!on);
      node.querySelector('.kcl-member-state').textContent = on ? (line.state === 'speaking' ? 'Speaking' : 'Answering') : 'Listening';
    }
    return list.find(m => m.id === speakerId) || list[0] || null;
  }

  // ---- The keys --------------------------------------------------------------------------------------------------
  const mic = button('kcl-key kcl-mic', 'Mute yourself', ICONS.mic, () => controls()?.toggleMic());
  const voice = button('kcl-key kcl-voice', voiceLabel(false), ICONS.voice, () => controls()?.toggleVoice());
  const micGroup = el('span', { class: 'kcl-pair' }, [mic]);
  const voiceGroup = el('span', { class: 'kcl-pair' }, [voice]);
  const devices = el('span', { class: 'kcl-group' }, [micGroup, voiceGroup]);
  // Share your screen (host feature call_screen_share): one still frame per turn, said plainly while it is on.
  const screen = button('kcl-key', 'Share your screen', ICONS.screen, () => { const share = controls()?.screen; if (share?.isOn()) share.stop(); else share?.start(); });
  screen.disabled = true; screen.title = 'Sharing your screen is not available here';
  const captionsKey = button('kcl-key', 'Live captions', ICONS.captions, () => toggleCaptions());
  const minKey = button('kcl-key', 'Minimise the call', ICONS.minimise, () => minimise(true));
  const topKey = topButton({ cls: 'kcl-key' });   // Keep the call on top, in a browser
  const tools = el('span', { class: 'kcl-group' }, [screen, captionsKey, topKey.button, minKey]);
  const end = el('button', { type: 'button', class: 'kcl-end', 'aria-label': 'End call', onclick: () => controls()?.hangup() });
  end.innerHTML = ICONS.end; end.append(el('span', { text: 'End call' }));
  const keys = el('div', { class: 'kcl-keys' }, [devices, tools, end]);
  const menus = deviceMenus({ groups: { mic: micGroup, voice: voiceGroup }, source: localDevices(controls) });

  // ---- Type instead ----------------------------------------------------------------------------------------------
  const input = el('input', { type: 'text', class: 'kcl-type-input', placeholder: 'Type instead…', 'aria-label': `Type to ${name()}`, maxlength: '2000' });
  const send = button('kcl-send', 'Send message', ICONS.send, () => typed());
  const typeRow = el('form', { class: 'kcl-type', onsubmit: event => { event.preventDefault(); typed(); } }, [input, send]);
  function typed() {
    const text = input.value.trim();
    if (!text || !controls()?.send(text)) return;
    commitLive(); lines.push({ who: 'you', text, typed: true }); paintCaptions();
    input.value = ''; paintSend();
  }
  const paintSend = () => { send.disabled = !input.value.trim(); };
  input.addEventListener('input', paintSend); paintSend();

  const root = el('section', { class: 'kcl', 'aria-label': `Call with ${name()}`, hidden: true }, [floor, stage, keys, typeRow]);
  page.append(root);
  (document.getElementById('app') || document.body).prepend(sky);

  // ---- Minimised: the call floats in the conversation -----------------------------------------------------------
  const pillFace = el('span', { class: 'kcl-pill-face', 'aria-hidden': 'true' });
  const back = el('button', { type: 'button', class: 'kcl-pill-back', 'aria-label': 'Back to the call', title: 'Back to the call', onclick: () => { if (!dragged) backToCall(); } }, [pillFace]);
  // Away from Kip's page, Back to the call (and Type a message) open it; the page then takes the call full size.
  function backToCall() {
    if (!away) { minimise(false); return; }
    live.toChat = false;
    document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: home }));
  }
  // A new message waits in the call's conversation: Type a message carries the app's unread dot and opens the conversation, where it is
  // answered, with the call still floating (2.3's call pill had a dot of its own; David's rule: 2.4.0 keeps what 2.3 had).
  function openChat() { live.toChat = true; controls()?.openChat?.(); }
  back.insertAdjacentHTML('beforeend', `<span class="kcl-pill-wave">${ICONS.wave}</span>`);
  const pillMic = button('kcl-key kcl-mic', 'Mute yourself', ICONS.mic, () => controls()?.toggleMic());
  const pillVoice = button('kcl-key kcl-voice', voiceLabel(false), ICONS.voice, () => controls()?.toggleVoice());
  const pillMicGroup = el('span', { class: 'kcl-pair' }, [pillMic]);
  const pillVoiceGroup = el('span', { class: 'kcl-pair' }, [pillVoice]);
  const pillType = button('kcl-key', 'Type a message', ICONS.keyboard, () => { if (snap?.unread) { openChat(); return; } if (away) { backToCall(); return; } minimise(false); input.focus(); });
  const pillTop = topButton({ cls: 'kcl-key' });
  const pillEnd = button('kcl-end is-small', 'End call', ICONS.end, () => controls()?.hangup());
  const pill = el('div', { class: 'kcl-pill', role: 'group', 'aria-label': `Call with ${name()}`, hidden: true },
    [back, el('span', { class: 'kcl-group is-pill' }, [pillMicGroup, pillVoiceGroup, pillType, pillTop.button]), pillEnd]);
  page.append(pill);
  const pillMenus = deviceMenus({ groups: { mic: pillMicGroup, voice: pillVoiceGroup }, source: localDevices(controls), down: () => pill.dataset.corner === 'top' });
  // Its place: where the person let it go (`live.corner`, kept on every page); until then over a chat its top right, 8 px under the
  // header and 16 px in, as a call in Chats floats; else the bottom right. At the top its menus open downward.
  function placePill() {
    const top = away && !live.corner ? floatTop({ own: '' }) : null, corner = live.corner || (top === null ? 'bottom' : 'top'), was = pill.dataset.corner;
    pill.dataset.corner = corner; pill.classList.toggle('is-over-chat', top !== null);
    if (top === null) pill.style.removeProperty('--kcl-first-top'); else pill.style.setProperty('--kcl-first-top', `${top}px`);
    if (was !== corner) { pillMenus.close(); pillMenus.paint(); }
  }
  if (away) { document.addEventListener('kairos:call-float-place', placePill); window.addEventListener('resize', placePill); }

  // Moved by its face: let go nearer the top and it sits at the top right (kc-min-tab), else at the bottom right.
  let dragged = false, drag = null;
  back.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    drag = { y: event.clientY, top: pill.getBoundingClientRect().top, id: event.pointerId }; dragged = false;
  });
  back.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    const dy = event.clientY - drag.y;
    if (!dragged && Math.abs(dy) < 6) return;
    if (!dragged) { dragged = true; back.setPointerCapture(event.pointerId); pill.classList.add('is-dragging'); }
    pill.style.translate = `0 ${dy}px`;
  });
  const drop = event => {
    if (!drag || event.pointerId !== drag.id) return;
    drag = null;
    if (!dragged) return;
    const box = page.getBoundingClientRect(), mid = pill.getBoundingClientRect().top + pill.offsetHeight / 2;
    live.corner = mid < box.top + box.height / 2 ? 'top' : 'bottom';
    pill.classList.remove('is-dragging'); pill.style.translate = ''; placePill();
    setTimeout(() => { dragged = false; }, 0);
  };
  back.addEventListener('pointerup', drop); back.addEventListener('pointercancel', drop);
  placePill();

  // ---- Captions --------------------------------------------------------------------------------------------------
  function commitLive() {
    if (liveYou?.text) lines.push(liveYou);
    if (liveKip?.text) lines.push(liveKip);
    liveYou = null; liveKip = null;
  }
  function paintCaptions() { for (const fn of [...captionsListeners]) fn(); }
  function captionsOpen() { return captionsKey.getAttribute('aria-pressed') === 'true'; }
  function toggleCaptions(open = !captionsOpen()) { onCaptions?.(open); }
  function setCaptionsPressed(open) { captionsKey.setAttribute('aria-pressed', String(!!open)); }

  // The Live captions side card's body (the page opens it in Kip's side card).
  function drawCaptions(body) {
    const list = el('div', { class: 'kcl-cap-list', role: 'log', 'aria-live': 'polite' });
    const save = el('button', { type: 'button', class: 'sp-switch', role: 'switch', 'aria-label': 'Save the transcript' });
    const paintSave = () => save.setAttribute('aria-checked', String(callSetting('transcript')));
    save.addEventListener('click', () => setCallSetting('transcript', !callSetting('transcript')));
    const offSetting = onCallSetting(paintSave); paintSave();
    const foot = el('div', { class: 'kcl-cap-foot' }, [
      el('span', { class: 'kcl-cap-words' }, [el('span', { class: 'kcl-cap-title', text: 'Save the transcript' }), el('span', { class: 'kcl-cap-sub', text: 'Only you can see it' })]), save]);
    const paint = () => {
      const all = [...lines, ...(liveKip?.text ? [liveKip] : []), ...(liveYou?.text ? [liveYou] : [])];
      if (!all.length) { list.replaceChildren(el('p', { class: 'kcl-cap-empty', text: 'What is said on the call shows here as it is said.' })); return; }
      const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 24;
      list.replaceChildren(...all.map(line => line.who === 'kip'
        ? el('div', { class: 'kcl-cap is-kip' }, [el('span', { class: 'kcl-cap-who', text: line.by || name() }), el('span', { class: 'kcl-cap-bubble', text: line.text })])
        : el('div', { class: 'kcl-cap is-you' }, [el('span', { class: 'kcl-cap-bubble', text: line.text })])));
      if (stick) list.scrollTop = list.scrollHeight;
    };
    captionsListeners.add(paint); paint();
    body.replaceChildren(el('div', { class: 'kcl-captions' }, [list, foot]));
    setCaptionsPressed(true);
    return { dispose() { captionsListeners.delete(paint); offSetting(); setCaptionsPressed(false); } };
  }

  // ---- Painting --------------------------------------------------------------------------------------------------
  let faceNode = null, pillFaceNode = null, faceState = '';
  function paintFace(state) {
    // Kip's own look, never the talking mouth (David, 2026-12-18): its voice shows as the halo's light instead.
    const mood = state === 'working' ? 'thinking' : state === 'you' || state === 'listening' ? 'listening' : 'idle';
    if (mood === faceState && faceNode) return;
    faceState = mood;
    if (faceNode?.setState && pillFaceNode?.setState) { faceNode.setState(mood); pillFaceNode.setState(mood); return; }
    faceNode = face(128, mood); pillFaceNode = face(36, mood);
    faceBox.replaceChildren(faceNode); pillFace.replaceChildren(pillFaceNode);
  }
  // The call setup card (chatCallSetup.js, as in Chats) over Kip's prompt bar, while something stops the call starting.
  let setupCard = null;
  function paintSetup() {
    if (away) return;
    const need = !!snap?.setup && !snap.active;
    if (!need) { setupCard?.update({}); return; }
    const bar = page.querySelector('.chat-input-bar');
    if (setupCard && !setupCard.root.isConnected) { setupCard.remove(); setupCard = null; }
    if (!setupCard && bar) setupCard = mountCallSetup({ bar, button: null, actions: { cancel: () => controls()?.hangup?.(), setup: id => controls()?.setup?.(id) } });
    setupCard?.update(snap);
  }
  function paint() {
    // The page went away without saying so (another tab took the view): the window's sky and frame go with it.
    if (!root.isConnected) { sky.hidden = true; document.documentElement.classList.remove('kip-calling'); stopClock(); return; }
    paintSetup();
    const calling = !!snap && (snap.active || snap.starting || snap.state === 'preparing') && !snap.revealed && !(snap.setup && !snap.active);
    root.hidden = !calling || minimised; pill.hidden = !calling || !minimised;
    pill.style.display = topCall().isOpen() ? 'none' : '';   // the small window has the call: nothing floats in the page
    sky.hidden = root.hidden;
    // While the call has the page the window's frame steps back (kip-call.css :root.kip-calling), so the sky meets the bar and sidebar.
    document.documentElement.classList.toggle('kip-calling', !root.hidden);
    if (!calling) { stopClock(); menus.close(); pillMenus.close(); return; }
    const line = stageLine(snap, { name: group ? snap?.speaker?.name || name() : name(), speakingNow: Date.now() < speakingUntil, reply: lastSentence(reply) });
    root.dataset.state = line.state; pill.dataset.state = line.state; sky.dataset.state = line.state;
    // The gold bloom sits behind Kip, wherever the page puts it.
    if (!root.hidden) { const box = hero.getBoundingClientRect(); if (box.width) { sky.style.setProperty('--cx', `${Math.round(box.left + box.width / 2)}px`); sky.style.setProperty('--cy', `${Math.round(box.top + box.height / 2)}px`); } }
    const time = snap.active && started ? ` · ${clock((Date.now() - started) / 1000)}` : '';
    if (group) {
      const lead = paintMembers(line);
      // The pill shows the one answering (else the first member).
      if (lead && pillFace.dataset.member !== lead.id) { pillFace.dataset.member = lead.id; pillFace.replaceChildren(lead.face(36)); }
      status.textContent = snap.active ? `Group call in ${name()}${time}` : line.status;
    } else {
      paintFace(line.state);
      status.textContent = `${line.status}${time}`;
    }
    const typeLabel = snap.unread ? `New message from ${name()}. Open the chat` : 'Type a message';
    pillType.classList.toggle('has-unread', !!snap.unread);
    if (pillType.getAttribute('aria-label') !== typeLabel) { pillType.setAttribute('aria-label', typeLabel); pillType.title = typeLabel; }
    modelLine.textContent = snap.modelLine || ''; modelLine.hidden = !snap.modelLine;
    if (topCall().failed()) status.textContent = TOP_FAILED;
    words.textContent = line.words ? `“${line.words}”` : '';
    // Sharing your screen: the key is offered where the call allows it; the pill and the gold dot show while it is on.
    const share = controls()?.screen, sharing = !!snap.active && !!snap.sharing;
    screen.disabled = !(snap.active && share?.available?.()) && !sharing; screen.title = sharing ? 'Stop sharing your screen' : screen.disabled ? 'Sharing your screen is not available here' : 'Share your screen';
    screen.setAttribute('aria-pressed', String(sharing)); sharingPill.hidden = !sharing;
    pill.classList.toggle('is-sharing', sharing); page.classList.toggle('is-sharing', sharing);
    // "Finish speaking" while you speak (sends now instead of waiting for a pause); "Stop" while the character speaks or works.
    finishButton.hidden = !(finishOn && snap.active && snap.youSpeaking && !snap.micMuted && line.state !== 'speaking');
    stopButton.hidden = !finishButton.hidden || !(snap.active && (line.state === 'speaking' || line.state === 'working') && (snap.busy || snap.state === 'thinking' || snap.state === 'speaking'));
    for (const key of [mic, pillMic]) {
      key.innerHTML = snap.micMuted ? ICONS.micOff : ICONS.mic; key.setAttribute('aria-pressed', String(!!snap.micMuted));
      key.setAttribute('aria-label', snap.micMuted ? 'Unmute yourself' : 'Mute yourself'); key.title = key.getAttribute('aria-label'); key.disabled = !snap.active;
    }
    for (const key of [voice, pillVoice]) {
      key.innerHTML = snap.voiceMuted ? ICONS.voiceOff : ICONS.voice; key.setAttribute('aria-pressed', String(!!snap.voiceMuted));
      key.setAttribute('aria-label', voiceLabel(snap.voiceMuted)); key.title = key.getAttribute('aria-label'); key.disabled = !snap.active;
    }
    input.disabled = !snap.active;
  }
  function startClock() { if (!tickTimer) tickTimer = setInterval(paint, 1000); }
  function stopClock() { clearInterval(tickTimer); tickTimer = null; }
  function setBars(level) {
    const loud = Math.max(0, Math.min(1, Number(level) || 0));
    const kids = bars.children, shift = Math.floor(Date.now() / 90) % SHAPE.length;
    for (let i = 0; i < kids.length; i += 1) {
      const shape = SHAPE[(i + shift) % SHAPE.length];
      kids[i].style.height = `${Math.max(3, Math.round(3 + (shape - 3) * loud))}px`;
    }
  }
  setBars(0);

  // A ring leaves Kip's face on a strong sound, at most one every 420 ms (kip-call.css kcl-ripple).
  let lastRipple = 0;
  function ripple(level) {
    if (level < .2 || Date.now() - lastRipple < 420 || ripples.childElementCount > 4 || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    lastRipple = Date.now();
    const wave = el('i'); wave.style.setProperty('--r', (1.7 + Math.min(.8, level)).toFixed(2));
    wave.addEventListener('animationend', () => wave.remove());
    ripples.append(wave);
  }
  function minimise(on) {
    minimised = !!on;
    menus.close(); pillMenus.close();
    if (minimised && captionsOpen()) toggleCaptions(false);
    paint(); report();
    if (minimised) live.call?.controls.chatShown?.();
  }
  let reported = '', hadTitle = false;
  function report() {
    const calling = !root.hidden || !pill.hidden;
    const key = `${calling}:${minimised}`;
    if (key === reported) return;
    reported = key;
    onChange?.(calling, minimised);
    // The window title says "Call with Kip" while the call has the page, and goes back to Kip's own when it stops having
    // it. Only while this page is the one showing: never at mount with no call, and never after another tab took the view
    // (it named a new tab "Kip", 2026-12-18).
    const titled = calling && !minimised;
    if (titled !== hadTitle && !away && root.isConnected && document.documentElement.dataset.view === view) { hadTitle = titled; onTitle?.(titled ? `Call with ${name()}` : ''); }
  }

  // ---- The engine's surface (agentCall.js controller.surface) -----------------------------------------------------
  const surface = {
    update(next) {
      const was = snap;
      snap = next;
      if (next.active && !was?.active) {
        started = next.startedAt || Date.now(); minimised = away || live.toChat; if (!away) live.toChat = false; liveYou = null; liveKip = null; reply = ''; startClock();
        if (live.linesFor !== started) { live.linesFor = started; lines.length = 0; }
      }
      if (!next.active && was?.active) { stopClock(); if (captionsOpen()) toggleCaptions(false); minimised = false; setBars(0); }
      // Your words, as they are heard; Kip's turn begins when yours is done.
      if (next.hearing && ['listening', 'transcribing'].includes(next.state)) liveYou = { who: 'you', text: next.hearing };
      if (was && was.state !== next.state && ['thinking', 'speaking'].includes(next.state) && liveYou) { lines.push(liveYou); liveYou = null; }
      if (was?.state === 'speaking' && next.state !== 'speaking' && liveKip) { lines.push(liveKip); liveKip = null; reply = ''; }
      paint(); paintCaptions(); report();
    },
    level(name_, value) {
      if (!snap?.active) return;
      const line = root.dataset.state;
      if (name_ === '--level' && Number(value) > .12 && !snap.micMuted && snap.state === 'listening') {
        const before = Date.now() < speakingUntil; speakingUntil = Date.now() + 700;
        if (!before) paint();
      }
      const loud = (name_ === '--level' && line === 'you') || (name_ === '--word' && line === 'speaking');
      if (loud) { setBars(Number(value) * 2.2); root.style.setProperty('--voice', Math.min(1, Number(value) * 1.6).toFixed(3)); sky.style.setProperty('--voice', root.style.getPropertyValue('--voice')); ripple(Number(value)); }
      else if (line !== 'you' && line !== 'speaking') { setBars(0); root.style.setProperty('--voice', '0'); sky.style.setProperty('--voice', '0'); }
    },
    reply(text) { reply = String(text || ''); liveKip = { who: 'kip', by: snap?.speaker?.name || '', text: reply.trim() }; paint(); paintCaptions(); },
  };

  const offTop = topCall().onChange(() => { if (snap) paint(); });

  const handle = {
    surface, drawCaptions, setCaptionsPressed,
    isCalling: () => !root.hidden || !pill.hidden,
    isMinimised: () => minimised,
    showsChat: () => minimised && [...page.querySelectorAll('.bots-composer, .chat-input-bar')].some(node => node.getClientRects().length > 0),
    minimise, restore: () => minimise(false),
    start: () => start?.(),
    // The header's two keys while the call has the page (kc-captions): Open the chat (minimises) and Live captions.
    headKeys() {
      const chat = button('bots-glass-btn kcl-head-key', 'Open the chat', ICONS.chat, () => minimise(true));
      const caps = button('bots-glass-btn kcl-head-key', 'Live captions', ICONS.panel, () => toggleCaptions());
      return [chat, caps];
    },
    dispose() {
      if (disposed) return;
      disposed = true; document.removeEventListener('kairos:call-float-place', placePill); window.removeEventListener('resize', placePill); offTop(); topKey.dispose(); pillTop.dispose(); stopClock(); setupCard?.remove(); menus.dispose(); pillMenus.dispose(); captionsListeners.clear(); root.remove(); pill.remove(); sky.remove(); document.documentElement.classList.remove('kip-calling');
      if (live.target === handle) { live.target = null; if (ongoing(live)) showAway(slot); }
    },
  };
  // A Kip page takes the live call from wherever it was (the pill away, or an older page), full size.
  if (away) { minimised = true; if (live.last) handle.surface.update(live.last); }
  else {
    live.away?.dispose(); live.away = null;
    live.target = handle;
    if (live.last && (live.last.active || live.last.starting) && ongoing(live)) handle.surface.update(live.last);
  }
  return handle;
}
