// A call inside a chat (2.4.0 step D, Designs/Chats/spec.md "Calls"). Nothing takes over the page: the prompt bar becomes
// the call bar, a soft light behind it follows the voice, what is said is written into the chat as it is said, and one
// "Call ended" card closes it, with the transcript in a side card. The call itself is the bot call engine (agentCall.js)
// run without its call screen; the server side is services/agent_calls.py (host feature chat_calls).
import { api, el, toast } from './api.js';
import { agentCall } from './agentCall.js';
import { CALL_ICONS } from './chatCallIcons.js';
import { deviceMenus, localDevices } from './chatCallDevices.js';
import { mountCallFloat, paintMute } from './chatCallFloat.js';
import { mountCallSetup } from './chatCallSetup.js';
import { callSettingsCard } from './chatCallSettings.js';
import { callSetting, callChoice, onCallSetting } from './callSettings.js';
import { callFeature } from './callFeatures.js';
import { topCall, topButton, TOP_FAILED } from './callBrowserFloat.js';
import { captionLine, mountCaptions } from './chatCallCaptions.js';
import { workingWords, workStep } from './callWork.js';
import { spokenLines } from './chatCallLines.js';
import { getInFlight, subscribe } from './chatStream.js';
import { mountRecapEditor } from './callRecapEditor.js';
import { askKept, keptChip, showKeptBeforeCall } from './callKeptNotice.js';
import { callModelText } from './callSummaryDetails.js';

let featureRead = null;
// Whether this Kairos takes a call from a Chats session (the server decides; an older one has no such route: off).
export function chatCallsOn(request = api) {
  featureRead ||= request('/api/agent-calls/features', { toast: false }).then(found => !!found?.chat_calls, error => { if (!/^404\b/.test(error?.message || '')) featureRead = null; return false; });   // failed: asked again
  return featureRead;
}
export function _forgetFeatures() { featureRead = null; }

// What the call bar's one line says, and which light sits behind it. Pure, so it is tested without a page.
export function callLine(snap, { speakingNow = false } = {}) {
  if (!snap.active) return { state: 'connecting', text: snap.error || 'Connecting…', own: false };
  // The connection is coming back (host feature voice_events): it outranks everything but the call ending.
  if (snap.voiceState === 'reconnecting') return { state: 'connecting', text: 'Reconnecting…', own: false };
  // The speaker or headphones went away (2.4.0 Voice §4; words from the design chat, 2026-12-18): it comes first, since
  // the voice stays off until turned on or an output is chosen.
  if (snap.routeLost && snap.voiceMuted) return { state: 'muted', text: snap.routeLost === 'headphones'
    ? 'Your headphones were disconnected. Turn the voice on to hear Kairos here.' : 'Your speaker was disconnected. Turn the voice on to hear Kairos here.', own: false };
  if (snap.micMuted) return { state: 'muted', text: 'You are muted. Type, or unmute.', own: false };
  if (snap.state === 'speaking') return { state: 'speaking', text: 'Kairos is speaking…', own: false };
  if (snap.hearing && ['listening', 'transcribing'].includes(snap.state)) return { state: 'you', text: snap.hearing, own: true };
  if (['thinking', 'transcribing', 'preparing'].includes(snap.state) || snap.working) return { state: 'working', text: workingWords(snap), own: false };
  return { state: speakingNow ? 'you' : 'listening', text: 'Listening…', own: false };
}

export const callClock = seconds => {
  const whole = Math.max(0, Math.round(Number(seconds) || 0));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

// The summary as the card shows it: the model's sentences, without the "Call summary." lead the bot chats keep.
export const cardSummary = content => String(content || '').replace(/^\s*\*\*Call summary\.\*\*\s*/, '').trim();

const iconButton = (cls, label, icon, onclick) => {
  const node = el('button', { type: 'button', class: cls, 'aria-label': label, title: label, onclick });
  node.innerHTML = icon;
  return node;
};

// The card a finished call leaves in the chat: "4:12 · Call ended", two sentences, "Transcript". A click opens the
// transcript side card.
export function callEndedCard(message, { onOpen } = {}) {
  const details = message?.call_details || {};
  const head = el('span', { class: 'chat-call-ended-head' });
  head.innerHTML = CALL_ICONS.end;
  const length = Number.isFinite(details.seconds) ? `${callClock(details.seconds)} · ` : '';
  // With "Save the transcript" off the server keeps none (design chat, 2026-12-18): the card is the summary only.
  const kept = !!(String(details.transcript || '').trim() || (Array.isArray(details.lines) && details.lines.length) || !message?.call_details);
  head.append(...[el('span', { class: 'chat-call-ended-title', text: `${length}Call ended` }), kept ? el('span', { class: 'chat-call-ended-link', text: 'Transcript' }) : null].filter(Boolean));
  // "Transcript saved" (host feature call_kept_notice, set on the card by the chat view): what the call kept, as a chip.
  if (callEndedCard.keptChips) { const chip = keptChip(message?.call_details || null); head.append(el('span', { class: 'chat-call-kept-chip', 'data-kept': chip.kind, text: chip.text })); }
  const card = kept
    ? el('button', { type: 'button', class: 'chat-call-ended', 'aria-label': 'Open the call transcript', 'data-call-summary': message?.call_summary_id || '',
      onclick: () => onOpen?.(message) }, [head, el('span', { class: 'chat-call-ended-text', text: cardSummary(message?.content) })])
    : el('div', { class: 'chat-call-ended is-summary-only', 'data-call-summary': message?.call_summary_id || '' }, [head, el('span', { class: 'chat-call-ended-text', text: cardSummary(message?.content) })]);
  const wrap = el('div', { class: 'msg assistant chat-call-ended-row' }, [card]);
  if (message?.ts) wrap.dataset.ts = String(message.ts);
  return wrap;
}

const workWords = line => line.commands ? `Ran ${line.commands} command${line.commands === 1 ? '' : 's'}`
  : line.steps ? `Took ${line.steps} step${line.steps === 1 ? '' : 's'}` : (line.title || 'Work');

// The transcript's lines as plain text, for Copy.
export function transcriptText(details) {
  const lines = Array.isArray(details?.lines) ? details.lines : [];
  if (!lines.length) return String(details?.transcript || '').replace(/\*\*/g, '');
  return lines.map(line => line.who === 'work' ? `      ${workWords(line)}`
    : `${callClock(line.at)}  ${line.who === 'you' ? (line.typed ? 'You (typed)' : 'You') : 'Kairos'}: ${line.text}`).join('\n');
}

function whenText(message, details) {
  const stamp = Number(message?.ts) ? new Date(message.ts * 1000 - (Number(details.seconds) || 0) * 1000) : null;
  const parts = [];
  if (stamp && Number.isFinite(stamp.getTime())) {
    const today = stamp.toDateString() === new Date().toDateString();
    const day = today ? 'Today' : stamp.toLocaleDateString([], { month: 'short', day: 'numeric' });
    parts.push(`${day} ${stamp.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
  }
  if (Number.isFinite(details.seconds)) parts.push(callClock(details.seconds));
  return parts.join(' · ');
}

// The transcript side card: a view of the chat's ONE right-side panel (chatSidePanel.js), 380 px, only as tall as its
// content and centred (chat-call.css); under 1101 px the panel floats over the chat as every view there does.
// `side` is the mounted chat side panel. Returns { open(message), close() }.
export function mountCallTranscript(side) {
  let wanted = false, details = {};
  const body = el('div', { class: 'chat-call-transcript-body' });
  const when = el('span', { class: 'chat-call-transcript-when' });
  const copy = iconButton('sp-icon rd-press rd-press-round chat-call-copy', 'Copy the transcript', CALL_ICONS.copy, async () => {
    try { await navigator.clipboard.writeText(transcriptText(details)); toast('Transcript copied'); } catch { toast('Could not copy the transcript', 'error'); }
  });
  const view = side.register('call-transcript', { title: 'Call transcript', label: 'Call transcript', node: body, priority: 4, dim: true,
    actions: [when, copy], wanted: () => wanted, dismiss() { wanted = false; } });
  function fill(message) {
    details = message?.call_details || {};
    when.textContent = whenText(message, details);
    const lines = Array.isArray(details.lines) ? details.lines : [];
    const rows = [];
    for (const line of lines) {
      if (line.who === 'work') { rows.push(el('div', { class: 'chat-call-transcript-work' }, [el('span', { class: 'chat-call-transcript-at' }), el('span', { text: workWords(line) })])); continue; }
      const you = line.who === 'you';
      rows.push(el('div', { class: 'chat-call-transcript-line' }, [
        el('span', { class: 'chat-call-transcript-at', text: Number.isFinite(line.at) ? callClock(line.at) : '' }),
        el('span', { class: 'chat-call-transcript-said' }, [
          el('span', { class: `chat-call-transcript-who${you ? '' : ' is-kairos'}`, text: you ? (line.typed ? 'You · typed' : 'You') : 'Kairos' }),
          el('span', { class: 'chat-call-transcript-words', text: `${line.text}${line.interrupted ? ' (cut off)' : ''}` })])]));
    }
    if (!rows.length) rows.push(el('p', { class: 'chat-call-transcript-plain', text: transcriptText(details) || 'Nothing was said in this call.' }));
    const model = callModelText(details.model);
    if (model) rows.push(el('p', { class: 'chat-call-transcript-plain', text: `Model: ${model}` }));
    body.replaceChildren(...rows);
    // Edit the recap (host feature call_recap): the summary and its lists, in the person's own words.
    if (message?.call_summary_id && details.recap) callFeature('call_recap').then(on => {
      if (!on || details !== (message.call_details || {})) return;
      const editor = mountRecapEditor({ message, onSaved: reply => { message.content = reply.summary; message.call_details = { ...details, recap: reply.recap, edited_at: reply.edited_at }; fill(message); } });
      editor.root.hidden = true;
      const toggle = el('button', { type: 'button', class: 'chat-call-recap-toggle', text: 'Edit the recap', onclick: () => { editor.root.hidden = !editor.root.hidden; toggle.textContent = editor.root.hidden ? 'Edit the recap' : 'Hide the editor'; } });
      body.prepend(toggle, editor.root);
    }).catch(() => {});
  }
  return {
    open(message) { fill(message); wanted = true; side.request('call-transcript'); },
    close() { if (wanted) side.dismiss('call-transcript'); },
    remove() { wanted = false; view.remove(); },
  };
}

const LIGHT_MS = 100;

// The call bar on a chat's prompt bar. `bar` is the prompt bar (chatComposerBar.js), `plus` its + button, `dock` the
// composer dock the light sits in. `hooks`: ensureSession() -> the chat's id, sessionId(), reply(text | null) the
// reply as it is being said, summarySaved(record), goChat(), changed(active), showsReply() whether the chat shows the words
// being said in view, room(change) runs a change of the dock's height so the chat keeps its place.
// "Save the transcript" off (design chat, 2026-12-18): the server deletes the call record's own transcript when the call
// ends, after its summary (host feature voice_transcript_control; the chat's spoken lines stay). The choice is told
// to the server when a call starts with it off, and whenever it changes during a call. A server without it answers
// with an error that is ignored: nothing is lost there, it simply keeps the transcript as before.
let keepWatching = false;
export function keepTranscriptChoice(doc = document, request = api) {
  if (keepWatching) return; keepWatching = true;
  let told = '', current = null;
  const post = body => { if (current) request(`/api/agent-calls/${current}/transcript`, { method: 'POST', toast: false, body: JSON.stringify(body) }).catch(() => {}); };
  const tell = keep => post({ keep });
  // Keep it (30 or 7 days; Four call screens): its own request, so a server that does not know keep_days yet (it
  // refuses fields it does not know) still takes `keep`. Until I delete it is the default and is sent only as a change.
  const tellDays = days => post({ keep_days: days ? Number(days) : null });
  doc.addEventListener('kairos:chat-call-state', event => {
    const snap = event.detail || {};
    current = snap.active && snap.callId ? snap.callId : null;
    if (current && told !== current) {
      told = current;
      if (!callSetting('transcript')) tell(false);
      else if (callChoice('keepDays')) tellDays(callChoice('keepDays'));
    }
  });
  onCallSetting((name, value) => { if (name === 'transcript') tell(value); else if (name === 'keepDays') tellDays(value); });
}

export function mountChatCall({ bar, plus, dock, hooks, button = null }) {
  let call = null, snap = null, speakingUntil = 0, repaintTimer = null, disposed = false;
  const glow = el('div', { class: 'chat-call-glow', 'aria-hidden': 'true' });
  const plusBtn = iconButton('chat-call-icon', 'Add', CALL_ICONS.plus, event => { event.stopPropagation(); plus?.click(); });
  const line = el('input', { class: 'chat-call-line', type: 'text', 'aria-label': 'Type into the call', autocomplete: 'off', spellcheck: 'true', maxlength: '2000' });
  const send = iconButton('chat-call-send', 'Send message', CALL_ICONS.send, () => submit());
  const stop = iconButton('chat-call-icon chat-call-stop', 'Stop', CALL_ICONS.stop, () => call?.controls.stop());
  const mic = iconButton('chat-call-icon chat-call-mute', 'Mute yourself', CALL_ICONS.mic, () => call?.controls.toggleMic());
  const voice = iconButton('chat-call-icon chat-call-mute', 'Mute the voice', CALL_ICONS.voice, () => call?.controls.toggleVoice());
  // Sharing your screen (host feature call_screen_share): one still frame per turn; the pill says so and stops it.
  const share = iconButton('chat-call-icon chat-call-share', 'Share your screen', CALL_ICONS.screen, () => (snap?.sharing ? call?.controls.screen?.stop?.() : call?.controls.screen?.start?.()));
  const sharing = el('span', { class: 'chat-call-sharing', role: 'status', hidden: true }, [el('span', { class: 'chat-call-sharing-dot', 'aria-hidden': 'true' }), el('span', { text: 'Sharing your screen' }),
    el('button', { type: 'button', class: 'chat-call-sharing-stop', text: 'Stop sharing', onclick: () => call?.controls.screen?.stop?.() })]);
  const micGroup = el('span', { class: 'chat-call-device', 'data-device': 'mic' }, [mic]);
  const voiceGroup = el('span', { class: 'chat-call-device', 'data-device': 'voice' }, [voice]);
  // Keep the call on top, in a browser (callBrowserFloat.js): between Mute the voice and Call settings.
  const topKey = topButton({ tip: true });
  // Call settings (the sliders, between Mute the voice and End; chatCallSettings.js).
  const settingsGroup = el('span', { class: 'chat-call-device', 'data-device': 'settings' });
  const end = el('button', { type: 'button', class: 'chat-call-end', 'aria-label': 'End call', title: 'End call', onclick: () => call?.controls.hangup() });
  end.innerHTML = CALL_ICONS.end; end.append(el('span', { class: 'chat-call-end-word', text: 'End' }));
  const callBar = el('div', { class: 'chat-call-bar', role: 'group', 'aria-label': 'Call', hidden: true }, [plusBtn, line, send, stop, sharing, share, micGroup, voiceGroup, topKey.button, settingsGroup, el('span', { class: 'chat-call-gap' }), end]);
  bar.append(callBar);
  dock.prepend(glow);
  // The arrows beside the two mute buttons open the microphones, and the speakers with Volume (chatCallDevices.js).
  const menus = deviceMenus({ groups: { mic: micGroup, voice: voiceGroup }, source: localDevices(() => call?.controls) });
  const settings = callSettingsCard({ group: settingsGroup, onOpen: () => menus.close(), engines: () => snap?.engines || null });
  keepTranscriptChoice();
  // Private captions (host feature call_captions; the "Private captions" switch and Text size in the call settings).
  let captionsFeature = false, saying = null;
  const captions = mountCaptions({ before: bar, on: () => captionsFeature && callSetting('captions'), size: () => callChoice('captionSize'), room: hooks.room,
    seen: said => ({ inChat: !!hooks.showsReply?.(), inBar: said.who === 'you' && !line.value && fitsBar(said.text) }) });
  // Whether the call bar's line holds all of what is heard (its words are a placeholder, which has no width to ask for).
  let pen = null;
  function fitsBar(text) {
    const style = getComputedStyle(line); pen ||= document.createElement('canvas').getContext('2d');
    pen.font = `italic ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return pen.measureText(text).width <= line.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  }
  callFeature('call_captions').then(on => { captionsFeature = on; captions.refresh(); }).catch(() => {});
  const offCaptions = onCallSetting(name => { if (name === 'captions' || name === 'captionSize') captions.refresh(); });
  const paintCaptions = () => captions.say(captionLine(snap || {}, saying));
  callFeature('call_kept_notice').then(on => { callEndedCard.keptChips = on; }).catch(() => {});

  function submit() {
    const text = line.value.trim();
    if (!text || !call?.controls.send(text)) return;
    line.value = ''; paint();
  }
  line.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); submit(); }
    else if (event.key === 'Escape' && line.value) { event.stopPropagation(); line.value = ''; paint(); }
  });
  line.addEventListener('input', () => paint());

  function paint() {
    // While the call setup card is open the prompt bar is as it was: the call bar comes when the call can start.
    const on = !!snap && (snap.active || snap.starting || snap.state === 'preparing') && !snap.revealed && !snap.setup;
    callBar.hidden = !on; bar.classList.toggle('is-in-call', on); dock.classList.toggle('is-in-call', on);
    if (!on) { glow.dataset.state = 'off'; menus.close(); settings.close(); saying = null; captions.clear(); return; }
    const refused = topCall().failed();   // the browser did not open the small window: said here for a while
    const shown = refused ? { ...callLine(snap), text: TOP_FAILED, own: false } : callLine(snap, { speakingNow: Date.now() < speakingUntil });
    const typing = !!line.value;
    callBar.dataset.state = shown.state; glow.dataset.state = shown.state;
    line.placeholder = shown.text; line.classList.toggle('is-own', shown.own);
    callBar.classList.toggle('is-typing', typing);
    send.hidden = !typing;
    stop.hidden = !(snap.active && (snap.busy || snap.state === 'thinking'));
    paintMute(mic, !!snap.micMuted, CALL_ICONS.micOff, CALL_ICONS.mic, 'Mute yourself', 'Unmute yourself'); paintMute(voice, !!snap.voiceMuted, CALL_ICONS.voiceOff, CALL_ICONS.voice, 'Mute the voice', 'Unmute the voice');
    mic.disabled = voice.disabled = !snap.active;
    paintCaptions();
    const screen = call?.controls.screen, shared = !!snap.active && !!snap.sharing;
    share.hidden = !(shared || (snap.active && screen?.available?.()));
    share.setAttribute('aria-pressed', String(shared)); share.setAttribute('aria-label', shared ? 'Stop sharing your screen' : 'Share your screen'); share.title = share.getAttribute('aria-label');
    sharing.hidden = !shared; callBar.classList.toggle('is-sharing', shared);
  }

  const levels = {};
  function light(name, value) {
    const at = levels[name] ||= { shown: 0, next: 0, timer: 0, when: 0 }; at.next = value;
    if (at.timer) return;
    const set = () => { at.timer = 0; if (Math.abs(at.next - at.shown) < .04 && at.next) return; at.when = performance.now(); if (at.next !== at.shown) { at.shown = at.next; glow.style.setProperty(name, at.next.toFixed(2)); } };
    const wait = LIGHT_MS - (performance.now() - at.when);
    if (wait <= 0) set(); else at.timer = setTimeout(set, wait);
  }
  const offTop = topCall().onChange(() => { if (snap) paint(); });
  const surface = {
    update(next) {
      const was = !!snap?.active;
      snap = next; paint(); setup.update(next);
      if (was !== !!next.active) hooks.changed?.(!!next.active, next);
    },
    // The light follows the voice: --level is your microphone, --word the reply being said. The voice reports at every frame;
    // the light is told ten times a second and glides between (chat-call.css), or each frame works the page's styles out again.
    level(name, value) {
      light(name, Number(value) || 0);
      if (name === '--level' && Number(value) > .12 && snap?.active && !snap.micMuted && snap.state === 'listening') {
        const before = Date.now() < speakingUntil; speakingUntil = Date.now() + 700;
        if (!before) paint();
        clearTimeout(repaintTimer); repaintTimer = setTimeout(paint, 720);
      }
    },
    reply(text) { saying = text || null; hooks.reply?.(text); paintCaptions(); },
    summarySaved(record) { return hooks.summarySaved?.(record); },
  };
  // The call setup card (chatCallSetup.js), right above the prompt bar. `button` is the Voice chat button.
  const setup = mountCallSetup({ bar, button, actions: { cancel: () => call?.controls.hangup(), setup: name => call?.controls.setup(name) } });
  // A call that is already on in this chat (the person went to another page and came back) takes this bar again.
  const mine = () => live && live.sessionId === hooks.sessionId?.();
  // This bar lets go of the call, and the floating call has it.
  function drop() { live.target = null; call = null; snap = null; paint(); setup.update({}); syncFloat(); }
  // Another chat is on its way into this view: the call is let go at once. The call of the chat that comes is taken by attach(),
  // once the chat is there: until then the prompt bar cannot be used, and the floating call can. `locked`: this very chat's bar too.
  function letGo({ locked = false } = {}) {
    if (locked && live?.target === surface && live.call.controls.isActive()) drop();
    else if (!mine()) attach();
  }
  function attach() {
    // Another chat opened in this view while the setup card was up: the card closes and the attempt ends.
    if (setup.isOpen() && !mine()) call?.controls.hangup();
    // Another chat opened in this view while its call is on: this bar lets go of the call (the prompt bar is that
    // chat's own again) and the floating call has it until the person is back on the call's chat.
    if (live?.target === surface && !mine()) { drop(); return; }
    if (!mine() || live.target === surface) { placeFloat(); return; }   // another chat: the floating call may sit elsewhere here
    live.target = surface; call = live.call;
    surface.update(call.controls.snapshot()); syncFloat();
  }
  attach();

  const handle = {
    surface, attach, letGo, menus, setup, settings, captions: captions.root,
    /** What the chat shows of the words being said has changed (it was scrolled, or they were drawn). */
    replyMoved() { if (snap?.active) captions.refresh(); },
    sessionId: () => hooks.sessionId?.() || '',
    get bar() { return callBar; }, get glow() { return glow; }, groups: { mic: micGroup, voice: voiceGroup },
    isActive: () => !!call?.controls?.isActive(),
    controls: () => call?.controls || null,
    async start() {
      if (disposed) return;
      // Voice chat pressed again while the card is open: the card closes and no call starts.
      if (setup.isOpen()) { call?.controls.hangup(); return; }
      // What the call keeps, said before it starts (host feature call_kept_notice; the person can turn it off on the card).
      if (!live && showKeptBeforeCall() && await callFeature('call_kept_notice').catch(() => false)) {
        callEndedCard.keptChips = true;
        if (!await askKept({ bar })) return;
      }
      if (live && !live.call.controls.isActive() && !live.call.controls.snapshot().starting) endLive();
      if (live && !mine()) { toast('A call is on in another chat. End it first.'); return; }
      if (!live) {
        const sessionId = await hooks.ensureSession();
        if (!sessionId || disposed) return;
        const made = agentCall({ id: '', name: 'Kairos' }, liveController(sessionId));
        if (!made.controls) { made.dispose?.(); toast('End your other call first.'); return; }
        live = { call: made, sessionId, target: surface };
      }
      attach(); call = live.call; live.target = surface;
      if (call.controls.isActive()) return;
      snap = { active: false, starting: true, state: 'preparing', micMuted: false, voiceMuted: false, hearing: '', working: false, busy: false, error: '', revealed: false };
      paint();
      call.controls.start();
    },
    hangup() { call?.controls?.hangup(); },
    // Leaving the chat keeps a live call going: the floating call holds it until the person is back on this chat.
    dispose() {
      disposed = true; clearTimeout(repaintTimer); for (const at of Object.values(levels)) clearTimeout(at.timer); offTop(); offCaptions(); topKey.dispose(); menus.dispose(); settings.dispose(); setup.remove(); captions.remove();
      if (live?.target === surface) { live.target = null; if (!live.call.controls.isActive() && !live.call.controls.snapshot().starting) endLive(); }
      if (mounted === handle) mounted = null;
      syncFloat();
      callBar.remove(); glow.remove(); bar.classList.remove('is-in-call'); dock.classList.remove('is-in-call');
    },
  };
  mounted = handle; placeFloat();
  return handle;
}

let mounted = null;
/** The call bar of the chat view on screen, or null (the floating call and the UI checks read it). */
export const mountedChatCall = () => mounted;

// The one Chats call that can be on (the engine allows one call at a time). It outlives the chat view that started it,
// so its surface is whichever call bar is mounted on its chat right now, or none.
let live = null;
export const liveChatCall = () => (live?.call.controls.isActive() ? { sessionId: live.sessionId, controls: live.call.controls } : null);
function endLive() { const old = live; live = null; old?.call.dispose?.(); syncFloat(); }

// The floating call (chatCallFloat.js): shown while the call is on and no call bar on screen is showing it, which is
// every other page of Kairos and every other chat. It goes when the person is back on the chat that has the call.
let float = null, floatKey = null;   // floatKey: Keep the call on top, in a browser (callBrowserFloat.js)
// Back to the call's chat. On a desktop Settings is a window over the page: it closes, or the chat would open behind it.
const goToCall = sessionId => {
  if (document.querySelector('.settings-window')) import('./views/settings.js').then(module => module.closeSettings?.()).catch(() => {});
  document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'chat', sessionId } }));
};
const withLine = snap => ({ ...snap, line: callLine(snap) });
/** What a floating call needs of the live call, for the one inside the app and the desktop app's window alike. */
export function liveCallAdapter() {
  return {
    snapshot: () => withLine(live?.call.controls.snapshot() || { active: false }),
    subscribe(fn) { const on = event => fn(event.detail); document.addEventListener('kairos:chat-call-state', on); return () => document.removeEventListener('kairos:chat-call-state', on); },
    toggleMic: () => live?.call.controls.toggleMic(), toggleVoice: () => live?.call.controls.toggleVoice(),
    send: text => !!live?.call.controls.send(text), hangup: () => live?.call.controls.hangup(),
    back: () => { if (live) goToCall(live.sessionId); },
    devices: localDevices(() => live?.call.controls),
  };
}
// In the desktop app the floating window outside the app (electron/call-float.js) says when it is showing: then it is
// the one floating call, and none is drawn in here.
let outsideShown = false;
export const floatOutside = () => outsideShown;   // for Kip's and a bot's call as well (kipCall.js)
// Its first place: with another chat on screen, 8 px under that chat's header; null (bottom right) on every other page. For a call
// with Kip or a bot, which has no chat of its own here (`own` ''), every chat is another one.
export function floatTop({ shown = mounted?.sessionId?.() || '', own = live?.sessionId || '', header = document.querySelector('#chat-main > .chat-mobile-header') } = {}) {
  if (!shown || shown === own) return null;
  const bottom = header?.getBoundingClientRect().bottom || 0;
  return Math.round(bottom > 0 ? bottom : 48) + 8;
}
// Once the page that has just come is laid out.
let placing = 0;
function placeFloat() {
  if (placing) return;
  placing = requestAnimationFrame(() => { placing = 0; float?.refit(); document.dispatchEvent(new CustomEvent('kairos:call-float-place')); });   // Kip's and a bot's floating call too (kipCall.js)
}
// A page fades in slightly small (redesign-shell.css rd-tab-in), so its header is measured again once it stands still.
for (const over of ['animationend', 'animationcancel']) globalThis.document?.addEventListener?.(over, event => { if (event.target?.id === 'view-content') placeFloat(); });
function syncFloat() {
  // One floating call: none in the page while the browser's small window has it.
  const wanted = !!live && !live.target && live.call.controls.isActive() && !outsideShown && !topCall().isOpen();
  if (wanted && !float) {
    float = mountCallFloat({ adapter: liveCallAdapter(), firstTop: floatTop });
    floatKey = topButton(); float.controls.append(floatKey.button);   // the last of the controls, before End
    if (!floatKey.button.hidden) float.refit();   // the row is wider with it
  } else if (!wanted && float) { floatKey.dispose(); floatKey = null; float.remove(); float = null; }
  placeFloat();
  document.dispatchEvent(new CustomEvent('kairos:chat-call-float', { detail: { shown: !!float } }));
}
/** The floating call inside the app, or null (the UI checks read it). */
export const callFloat = () => float;

// The desktop app's floating call window (electron/call-float.js), for when the person leaves the Kairos window: this
// page publishes the call's state and the talk, and carries out what that window asks. Pure wiring; `shell` is
// window.jarvis.callFloat. Returns what a state event publishes, for its test.
export function connectCallShell(shell, doc = document) {
  const publish = snap => shell.publish({ active: !!snap.active, state: callLine(snap).state, micMuted: !!snap.micMuted, voiceMuted: !!snap.voiceMuted,
    appearance: doc.documentElement?.dataset.appearance || '' });
  // The talk, as it happens (David, 2026-12-17): your words while you say them (the same words the call bar shows in
  // italics), Kairos's reply as it is written, and the saved line when it lands. Each turn has a key, so the bubble
  // of a turn is rewritten as it grows and the saved line replaces it, never repeats it.
  const turns = { you: { n: 0, open: false, text: '' }, kairos: { n: 0, open: false, text: '' } };
  let heard = '';
  const say = (who, text, { growing = false, saved = false } = {}) => {
    const turn = turns[who], words = String(text || '').trim();
    if (!words) return;
    // "Fading bubbles when minimised" off: no bubbles at all, just the floating call (design chat, 2026-12-18).
    if (!callSetting('bubbles')) return;
    // A new turn: none is open, or (Kairos) the text is not the open reply grown further.
    if (!turn.open || (growing && who === 'kairos' && !words.startsWith(turn.text))) { turn.n++; turn.open = true; }
    turn.text = words;
    if (saved) turn.open = false;
    shell.bubble({ who, text: words, turn: `${who === 'you' ? 'y' : 'k'}${turn.n}` });
  };
  doc.addEventListener('kairos:chat-call-state', event => {
    publish(event.detail);
    const line = callLine(event.detail || {});
    // Only words newly heard: the words still showing once the line was saved are not a new turn.
    if (line.state === 'you' && line.own && line.text !== heard) { heard = line.text; say('you', line.text, { growing: true }); }
  });
  doc.addEventListener('kairos:call-line', event => {
    const message = event.detail.message || {};
    if (live && event.detail.sessionId === live.sessionId) say(message.role === 'user' ? 'you' : 'kairos', message.content, { saved: true });
  });
  doc.addEventListener('kairos:chat-call-reply', event => { if (event.detail.text) say('kairos', event.detail.text, { growing: true }); });
  shell.onOutside?.(shown => { outsideShown = !!shown; syncFloat(); });
  shell.onAsk((name, value) => {
    const call = liveCallAdapter();
    if (!live?.call.controls.isActive()) return undefined;   // no call here: not this page's to answer
    switch (name) {
      case 'toggleMic': call.toggleMic(); return true;
      case 'toggleVoice': call.toggleVoice(); return true;
      case 'send': return call.send(String(value || ''));
      case 'hangup': call.hangup(); return true;
      case 'back': call.back(); return true;
      case 'mics': return call.devices.mics();
      case 'chooseMic': return Promise.resolve(call.devices.chooseMic(String(value || ''))).then(() => true);
      case 'speakers': return call.devices.speakers();
      case 'chooseSpeaker': call.devices.chooseSpeaker(String(value || '')); return true;
      case 'volume': return call.devices.volume();
      case 'setVolume': return call.devices.setVolume(Number(value));
      default: return undefined;
    }
  });
  return publish;
}
if (typeof window !== 'undefined' && window.jarvis?.callFloat) connectCallShell(window.jarvis.callFloat);
// The browser's small window (callBrowserFloat.js): this chat's call, as it reads and presses it.
function topSource(sessionId) {
  const controls = () => (live?.sessionId === sessionId ? live.call.controls : null);
  return { name: () => 'Kairos', face: null, sessionId: () => sessionId, line: snap => callLine(snap), goTo: () => goToCall(sessionId),
    toggleMic: () => controls()?.toggleMic(), toggleVoice: () => controls()?.toggleVoice(), send: text => !!controls()?.send(text), hangup: () => controls()?.hangup(), devices: localDevices(controls) };
}
// Which of the call's words its chat draws, each once (chatCallLines.js). Kept with the call, since the chat may be left and
// come back: heard here before any chat view (this listener is the older one), which reads `spoken` on the event.
const WORDS_MS = 100;
let spoken = spokenLines();
globalThis.document?.addEventListener?.('kairos:call-line', event => {
  const { sessionId, message = {} } = event.detail || {};
  if (live?.sessionId !== sessionId) return;
  if (message.role !== 'assistant') { spoken.you(); event.detail.spoken = { draw: true, replaces: false }; return; }
  event.detail.spoken = spoken.line(message.content, { result: !!message.work_result, interrupted: !!message.interrupted });
});
let topWatched = false;
function liveController(sessionId) {
  const tell = (name, ...args) => live?.target?.[name]?.(...args), top = topCall(), source = topSource(sessionId);
  if (!topWatched) { topWatched = true; let open = false; top.onChange(() => { if (open !== top.isOpen()) { open = top.isOpen(); syncFloat(); } }); }
  let step = '', offSteps = null;
  const said = { turn: null, when: 0, timer: 0, next: null };
  spoken = spokenLines();
  const controller = {
    localOnly: true,
    surface: {
      setupCard: true,   // what stops the call shows as the call setup card, never the old call screen
      update(engine) {
        // What the chat's own turn is doing now, in words, beside what the engine knows; a new step says it at once.
        const next = { ...engine, workStep: engine.active ? workStep(getInFlight(sessionId)) : '' };
        step = next.workStep;
        if (engine.active && !offSteps) offSteps = subscribe(sessionId, () => { if (live?.sessionId === sessionId && live.call.controls.isActive() && workStep(getInFlight(sessionId)) !== step) controller.surface.update(live.call.controls.snapshot()); });
        else if (!engine.active && !engine.starting) { offSteps?.(); offSteps = null; }
        tell('update', next); top.update(source, next);
        document.dispatchEvent(new CustomEvent('kairos:chat-call-state', { detail: { sessionId, ...next, line: callLine(next) } }));
        syncFloat();
      },
      level(name, value) { tell('level', name, value); document.dispatchEvent(new CustomEvent('kairos:chat-call-level', { detail: { name, value } })); },
      said: heard => top.said(source, heard),
      // The chat first, so the caption knows whether these words are in view there.
      reply(text, { turn = null, result = false } = {}) {
        const now = () => {
          said.when = performance.now(); said.next = null;
          const { draw = false, card = 0 } = text ? spoken.reply(text, { turn, result }) : {};
          document.dispatchEvent(new CustomEvent('kairos:chat-call-reply', { detail: { sessionId, text, turn, result, draw, card } })); tell('reply', text); top.reply(source, text);
        };
        clearTimeout(said.timer);
        if (text && said.turn !== turn) said.next?.();   // the last words of the turn before
        if (!text) { said.next?.(); said.turn = null; now(); return; }
        // The words come one by one; what is on the screen takes them ten times a second, the first of a turn at once.
        const wait = said.turn === turn && turn !== null ? WORDS_MS - (performance.now() - said.when) : 0;
        said.turn = turn;
        if (wait <= 0) now(); else { said.next = now; said.timer = setTimeout(now, wait); }
      },
    },
    ensureSession: async () => sessionId, sessionId: () => sessionId, agentId: () => '',
    summarySaved: record => { document.dispatchEvent(new CustomEvent('kairos:chat-call-summary', { detail: { sessionId, record } })); return tell('summarySaved', record); },
    goChat: () => goToCall(sessionId),
  };
  return controller;
}
