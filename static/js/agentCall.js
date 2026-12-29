// Native Kairos calls: call-owned dialogue, streamed speech and delegated agent work.
import { api, el, toast } from './api.js';
import { realtimeVoice } from './realtimeVoice.js';
import { callTransport, callDevice } from './callTransport.js';
import { voiceSettings, neuralSpeaker } from './callVoice.js';
import { transcribeBlob, transcribePartial, refreshSpeechStatus, encodeWav, setInputDevice } from './voiceInput.js';
import { createPartialTranscriber } from './partialTranscript.js';
import { createCallRecorder, isCallRecordingSupported } from './callRecorder.js';
import { createTurnEndpoint, postTurn, leavesOpen, OPEN_WAIT_MS } from './turnEndpoint.js';
import { createSpeaker, isSpeechOutputSupported, whenVoicesReady, resolveVoice } from './voiceOutput.js';
import { createMascot } from './mascot.js';
import { createVoiceTrace } from './voiceTrace.js';
import { takePendingRing } from './ringHost.js';
import { registerTyped } from './callTyped.js';
import { isBackchannel, endsInQuestion } from './backchannel.js';
import { bargeVerdict, unheardPart } from './bargeConfirm.js';
import { BARGE_CALL } from './speechSegments.js';
import { callIcon } from './callIcons.js';
import { callFeature } from './callFeatures.js';
import { stopWords } from './callVoiceStatus.js';
import { createScreenShare, supported as screenSupported } from './callScreenShare.js';
import { duplexAssessment, interruptKey, supportsEchoCancellation } from './callDuplex.js';
import { outputSupported, listOutputs, chooseOutput, chosenOutput, routeContext, callVolume, volumeNode, watchRoute, routeKind } from './callOutput.js';
import { pickConversation, pickSpeechModel, pickCallMode, pickVoice, voiceLost, voiceOffer, consentKey, conversationLabel, isCliKind } from './callDefaults.js';
import { callModelLine } from './callSummaryDetails.js';

// In a call the bot's Kip replaces the orb (Kairos Mascot build spec,
// 2026-10-22). It reads the orb's --level (microphone) and --word (speech)
// by inheritance: eyes widen while listening, squash and the point pulses
// while speaking, and a halo swells with the level. The orb core stays as
// the fallback when Show Kip is off.
const UNREAD_POLL_MS = 6000;
const CALL_MASCOT = { setup: 'idle', preparing: 'thinking', listening: 'listening', transcribing: 'thinking', thinking: 'thinking', speaking: 'speaking', paused: 'sleeping' };
// How long a call waits for the bot's voice (its AudioContext) to start before it asks for a tap (2026-11-11). On a phone
// a call opened with no fresh tap, like a ring answered from its notification, finds audio locked: WebKit holds
// resume() until the person touches the page (or refuses it), and the call used to wait on it forever.
export const AUDIO_WAIT_MS = 1500;
const PHONE_SVG = '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1z"/></svg>';
let ongoingCall = null;
// Whether a call is on, and ending it: the account switcher asks before switching away from a call, then ends it
// (accountSwitcher.js).
export function callInProgress() { return !!ongoingCall?.isActive(); }
// Who the live call is with (the hero Call says "Return to call with <name>").
export const ongoingCallName = () => (ongoingCall?.isActive() ? ongoingCall.botName || '' : '');
// The chat the live call belongs to: what the call asks of the app is done in this window (appReach.js).
export const ongoingCallSession = () => (ongoingCall?.isActive() ? ongoingCall.sessionId?.() || '' : '');
export function endOngoingCall() { ongoingCall?.hangup?.(); }

export function agentCall(agent, controller) {
  if (ongoingCall?.isActive()) {
    const current = ongoingCall;
    const button = el('span', { class: 'agent-call-slot' });
    button.append(el('button', { type: 'button', class: 'agent-call-open btn quiet', text: 'Return to call', onclick: () => current.restore() }));
    let replacement = null, dead = false, summaryTimer = null;
    let linesShown = '';
    const refreshSummary = async (id, attempt = 0) => {
      if (dead || attempt > 90) return;
      try {
        const record = await api(`/api/agent-calls/${id}`, { toast: false });
        if (dead) return;
        if (record.summary_state === 'saved') { await controller.summarySaved?.(record); return; }
        if (record.lines_saved && linesShown !== id) { linesShown = id; await controller.summarySaved?.(record); }
        if (record.summary_state === 'failed') return;
      } catch { /* a later check can recover a pending summary */ }
      summaryTimer = setTimeout(() => refreshSummary(id, attempt + 1), 2000);
    };
    const ended = event => {
      if (dead || event.detail.active || current.isActive()) return;
      document.removeEventListener('kairos:bots-call-state', ended);
      replacement = agentCall(agent, controller); button.replaceChildren(replacement.button);
      if (event.detail.callId && event.detail.agentId === agent.id && event.detail.sessionId === controller.sessionId()) refreshSummary(event.detail.callId);
    };
    document.addEventListener('kairos:bots-call-state', ended);
    return { button, update() {}, dispose() { dead = true; clearTimeout(summaryTimer); document.removeEventListener('kairos:bots-call-state', ended); replacement?.dispose(); button.remove(); } };
  }
  let recorder = null, active = false, disposed = false, starting = false, epoch = 0;
  let minimized = false, detached = false, callBar = null, lastActivity = Date.now();
  let livePrefs = { voice: 'marin', read_typed: false, idle_minutes: 5 };
  let readingTyped = false;
  // A Chats call (2.4.0 step D) has no call screen: the chat's call bar (chatCall.js) is its surface. The dialog is kept
  // open but out of sight, and comes forward only when the person must do something (a download, a tap, settings).
  const surface = controller.surface || null;
  let revealed = false, hearing = '', typedTurn = false;
  // What stops a Chats call from starting without the person (a download, a blocked microphone, ...). With a surface
  // that draws the call setup card (chatCallSetup.js; surface.setupCard) the old call screen never comes forward: the
  // need is part of the snapshot, and the card's buttons come back through controls.setup(). `builtInOnce`: "Use the
  // built-in voice", for this call only.
  const cards = !!surface?.setupCard;
  let need = null, needFix = null, builtInOnce = false;
  let dropped = false;   // the last call ended by itself: neither the person nor the bot ended it (the browser's small window says so)
  function ask(kind, detail = {}, fix = null) { need = { kind, ...detail }; needFix = fix; tellSurface(); }
  function clearNeed() { if (!need) return; need = null; needFix = null; }
  function openDialog() {
    if (dialog.open) return;
    if (surface && !revealed) { dialog.classList.add('is-headless'); dialog.show(); return; }
    dialog.showModal(); dialog.focus({ preventScroll: true });
  }
  function reveal() {
    if (!surface || revealed) return;
    revealed = true; dialog.classList.remove('is-headless');
    if (dialog.open) dialog.close();
    dialog.showModal(); dialog.focus({ preventScroll: true });
  }
  const runningJob = record => record?.jobs?.findLast?.(job => ['ready', 'running'].includes(job.status)) || null;
  const working = record => !!runningJob(record);
  // Read only once the call's parts exist (the first paint runs before the transport is made).
  const snapshot = () => { const record = transport.record; return { active, starting, state, micMuted: microphoneMuted, voiceMuted: assistantMuted, routeLost: routePaused, hearing,
    working: active && working(record), workTitle: active ? String(runningJob(record)?.title || '') : '', busy: voiceBusy || state === 'speaking', callId: record?.id || null, startedAt, modelLine: callModelLine(record), sharing: screenShare?.isOn() || false, unread, voiceState: record?.voice?.state || '', engines: record?.voice?.engines || null, youSpeaking: !!speechActive && !microphoneMuted, dropped: !active && dropped,
    error: error.textContent || '', revealed, setup: need ? { ...need } : null,
    // A group call: the member answering now ({ id, name }), for the stage's gold ring (kipCall.js group stage).
    speaker: speaking ? { ...speaking } : null }; };
  let surfaceReady = false;
  const tellSurface = () => { if (surface?.update && surfaceReady) surface.update(snapshot()); };
  const emitState = () => {
    tellSurface();
    document.documentElement.dataset.botsCallActive = String(active);
    dialog.toggleAttribute('data-live', active); paintKeys();
    document.dispatchEvent(new CustomEvent('kairos:bots-call-state', { detail: { agentId: agent.id, sessionId: controller.sessionId(), callId: transport.record?.id || null, active, minimized, muted: microphoneMuted, startedAt } }));
    callBar?.refresh();
  };
  const restore = () => { minimized = false; unread = false; clearInterval(unreadTimer); unreadTimer = null; openDialog(); emitState(); };
  // Minimized (2026-11-10, David: "minimize the call so you can still utilize other kairos features"): the call keeps
  // running in its pill (botsCallBar.js) on every screen, and the pill shows a dot when the bot posts in its chat.
  const minimize = async () => {
    if (!active) return;
    minimized = true; cancelHold(); openSheet(false); dialog.close();
    try {
      const { mountCallBar } = await import('./botsCallBar.js');
      if (!active || disposed) return;
      callBar ||= mountCallBar({ agent, members: room ? room.memberIds().map(id => room.memberName(id)) : null,
        snapshot: () => ({ active, minimized, muted: microphoneMuted, startedAt, state: CALL_MASCOT[state] || 'idle', unread, kind: kindText() }),
        mute: () => setMicrophoneMuted(!microphoneMuted), hangup, restore, openChat: () => { unread = false; callBar?.refresh(); goChat(); } });
      unreadBase = undefined; checkUnread();
      clearInterval(unreadTimer); unreadTimer = setInterval(checkUnread, UNREAD_POLL_MS);
      emitState();
    } catch { minimized = false; openDialog(); error.textContent = 'Call bar could not load. The call is still open.'; }
  };
  // The bot's (or the room's) conversation: on screen now, and where the pill's dot and Back to chat lead.
  const chatVisible = () => !document.hidden && !!document.querySelector(room
    ? `.bots-room[data-room-id="${CSS.escape(String(controller.roomId()))}"] .bots-composer`
    : `[data-agent-id="${CSS.escape(String(agent.id))}"] .bots-composer`);
  const goChat = () => controller.goChat ? controller.goChat() : document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: room
    ? { tab: 'botsRoom', roomId: controller.roomId() } : { tab: 'botsShell', agentId: agent.id, sessionId: controller.sessionId() } }));
  let unread = false, unreadBase, unreadTimer = null;
  async function latestPost() {
    const url = room ? `/api/bot-rooms/${encodeURIComponent(controller.roomId())}/messages?limit=1` : `/api/bot-chat/${encodeURIComponent(controller.sessionId())}/messages?limit=1`;
    const last = (await api(url, { toast: false }))?.messages?.at?.(-1);
    return last ? { id: String(last.id ?? last.seq ?? ''), bot: ['assistant', 'bot'].includes(last.role) } : { id: '', bot: false };
  }
  // One light read every few seconds while minimized. With the conversation on screen, what is there counts as read;
  // otherwise a newer post by the bot lights the pill's dot. A reply the open chat announces (kairos:bots-typed-reply, with the conversation it was given in)
  // marks it at once.
  // A bot's call on its 2.4.0 page (kipCall.js, a surface with `chatSeen`) is never minimized here: it is watched for as long as it
  // goes on, and its surface says whether the conversation is on screen. Its small window shows the dot (snapshot.unread).
  const watched = () => active && (minimized || !!surface?.chatSeen);
  const seenNow = () => (surface?.chatSeen ? surface.chatSeen() : chatVisible());
  const markUnread = value => { if (unread === value) return; unread = value; callBar?.refresh(); tellSurface(); };
  async function checkUnread() {
    if (!watched() || !controller.sessionId?.()) return;
    const seen = seenNow();   // what was on screen when it was read is seen, also when the person left before the answer came
    try {
      const last = await latestPost();
      if (!watched()) return;
      if (seen || seenNow()) { unreadBase = last.id; markUnread(false); return; }
      if (unreadBase === undefined || !last.bot) unreadBase = last.id;
      else if (last.id !== unreadBase) markUnread(true);
    } catch { /* the next read tries again */ }
  }
  const replied = event => { if (watched() && event.detail?.agentId === agent.id && event.detail.sessionId === controller.sessionId?.() && !seenNow()) markUnread(true); };
  document.addEventListener('kairos:bots-typed-reply', replied);
  let microphoneMuted = false, assistantMuted = false, state = 'setup';
  // The audio route (2.4.0 Voice §4): when the headphones or speaker being heard go away, the voice stops, as Mute the
  // voice does, and stays off until the person turns it back on (the deliberate choice before a public speaker).
  let routePaused = '', stopRouteWatch = null;   // '' or the kind of device that went away: headphones or speaker
  let pending = null, startedAt = 0, timer = null, downloadTimer = null;
  const turnEndpoint = createTurnEndpoint({ post: postTurn, encode: pcm => encodeWav(pcm, 16000) });
  let voices = [], speech = null, wordTimer = null, speechFlushTimer = null;
  let speechActive = false, audioQueue = [], texts = [], transcribing = false, reading = null, dispatching = false, revision = 0;
  let response = null, deferredReply = null, recognitionTiming = {}, replyTurn = 0;
  let holding = false, holdPointer = null, voiceBusy = false, utteranceEnded = 0;
  let workUpdates=[], announcedWork=new Set();
  // Latency of each spoken turn, kept in memory for this call (see voiceTrace.js).
  const voiceTrace=createVoiceTrace({label:'call'});let turnTrace=null, currentTrace=null, flushQueued=false;
  // Rolling transcription while the user talks (partialTranscript.js): captions the words as they come and lets the end of
  // the turn send only a tail, or nothing. Any failure there falls back to the whole clip.
  const partials=createPartialTranscriber({send:(wav,signal)=>transcribePartial(wav,{signal,model:model.value,backend:acceleration.value}),
    onText:text=>{if(active&&!microphoneMuted&&text){heard.textContent=`Hearing: ${text}`;if(surface){hearing=text;tellSurface();}}}});
  let bargeIns=0, backchannels=0, utterance={during:false,asked:false};
  // A barge-in waiting for its words: Kairos's voice is paused, nothing is cancelled yet (bargeConfirm.js decides).
  let bargePending=null, falseBarges=0, spokenAt=0, openTimer=null, overVoice=false;
  // A call that answers a ring (ringHost.js): the bot opens with the reason it rang. Taken by the first call screen that opens.
  let ring = null, ringOpening = null;
  const announceWork=id=>{if(active&&callMode.value==='local'&&!announcedWork.has(id)){announcedWork.add(id);workUpdates.push(id);scheduleFlush();}};
  let endpoints = [];
  // A group call (a room's controller has roomId): each reply names the member who spoke, and on device voices
  // every member gets a different voice. Its summary goes to the room, so "chat" reads "room" in the copy.
  const room = controller.roomId?.() ? controller : null;
  // A group call, and a Chats call (its lines are written into the chat by the local engine), use local recognition only.
  const localOnly = !!room || !!controller.localOnly;
  let speaking = null;
  const who = () => speaking?.name || agent.name;
  const savedIn = room ? 'the room' : 'chat';
  const conversationKey = `kairos:call-conversation:${agent.id}`;
  const conversation = el('select', {'aria-label':'Conversation model connection'});
  const conversationModel = el('input', {type:'text','aria-label':'Conversation model version',placeholder:'Exact model ID'});
  // A sign-in needs no version (Claude Code then talks on Haiku, see core/cli_dialogue.py); an API or local model does.
  const conversationKind = () => endpoints.find(e => e.id === conversation.value)?.kind || '';
  const needsVersion = () => !isCliKind(conversationKind());
  // A bot with its own list of models (host feature bot_model_choice) needs none named: it picks from the list.
  const botPicks = () => endpoints.some(e => e.listed);
  const versionHint = () => conversationKind() !== 'claude_cli' ? 'Exact model ID' : botPicks() ? 'The model named on its list' : 'Haiku unless you type a model ID';
  const noModel = () => conversation.value ? needsVersion() && !conversationModel.value.trim() : !botPicks();
  const modelSuggestions=el('datalist',{id:`call-models-${agent.id}`});conversationModel.setAttribute('list',modelSuggestions.id);
  const workList = el('div', {class:'agent-call-work','aria-label':'Call work'});
  const summaryStatus = el('div', {class:'agent-call-summary',role:'status'});
  const modelText = el('p', { class: 'agent-call-model-line' });   // the model the call talks on, while bot_model_choice is on
  const transport = callTransport(controller, record => {
    workList.replaceChildren(...record.jobs.map(job => el('div',{},[el('span',{text:`${job.title}: ${job.status}`}), ...(['ready','running'].includes(job.status)?[el('button',{type:'button',class:'btn quiet',text:'Stop work',onclick:()=>transport.stopWork(job.task_id)})]:[])])));
    if(record.live_error)error.textContent=record.live_error;
    if(active&&callMode.value==='local')for(const job of record.jobs)if(!['ready','running'].includes(job.status))announceWork(job.task_id);
    if(record.ended&&active)hangup({dropped:!!record.voice?.dropped});
    if(record.ended) { summaryStatus.textContent = record.summary_state==='saved'?`Call summary saved in ${savedIn}.`:record.summary_state==='failed'?record.summary_error:'Saving call summary?'; }
    if (record.latency) drawLatency(record.latency);
    modelText.textContent = callModelLine(record);
    tellSurface();
  }, event => {
    if (event.type === 'work' && event.task_id) { announceWork(event.task_id); transport.refresh(); }
    // The call took a step itself (services/call_reach.py): what it left in the chat shows at once.
    else if (event.type === 'step' && event.state === 'done') document.dispatchEvent(new CustomEvent('kairos:call-step', { detail: { sessionId: controller.sessionId() } }));
    // Text typed in this conversation during the call (callTyped.js): answered aloud as the next turn.
    else if (event.type === 'typed' && typeof event.text === 'string' && active && callMode.value === 'local') { texts.push(event.text.slice(0, 2000)); heard.textContent = `You typed: ${event.text.replace(/^\(typed\) /, '')}`; scheduleFlush(); }
    // The bot asked to end the call (an ask_me_by_call answered; the server already refused it after a question).
    else if (event.type === 'end' && active) { endWhenQuiet = true; if (state !== 'speaking' && !voiceBusy) setTimeout(() => { if (endWhenQuiet && active && state !== 'speaking' && !voiceBusy) hangup(); }, 1200); }
  });
  let endWhenQuiet = false, typedUndo = null, firstAudioPending = false, callStartedAt = 0;
  const callMode=el('select',{'aria-label':'Call mode'},[el('option',{value:'local',text:'Local recognition + conversation model'}),...(localOnly?[]:[el('option',{value:'realtime',text:'Realtime speech-to-speech (your OpenAI, GPT-Live, Grok or Gemini key)'})])]);
  const liveEndpoint=el('select',{'aria-label':'Cloud voice API connection'});
  const liveVoiceChoice=el('select',{'aria-label':'Cloud voice'});
  const paid=el('input',{type:'checkbox','aria-label':'Use paid cloud voice for this call'});
  const consentText=el('span',{text:'Use realtime voice for this call. Audio is sent to the provider you chose and billed to your API account.'});
  const realtimeChoice=()=>callMode.value==='realtime'?(liveChoicesByMode.realtime||[]).find(e=>e.id===liveEndpoint.value):null;
  const cloudSetup=el('div',{hidden:true,class:'agent-call-cloud-setup'},[el('label',{},[el('span',{text:'Voice API connection'}),liveEndpoint]),el('label',{},[el('span',{text:'Live voice'}),liveVoiceChoice]),el('label',{class:'agent-call-consent'},[paid,consentText])]);
  // No realtime connection yet: offer the free Gemini key setup right here (freeVoiceSetup.js).
  const freeVoice=el('button',{type:'button',class:'btn agent-call-free-voice',text:'Set up free Gemini voice',hidden:true});
  freeVoice.onclick=async()=>{const {openFreeVoiceSetup}=await import('./freeVoiceSetup.js');openFreeVoiceSetup({onConnected:async()=>{try{const found=await api('/api/agent-calls/realtime-choices',{toast:false});liveChoicesByMode.realtime=Array.isArray(found)?found:[];}catch{}fillLiveChoices();syncModel();}});};
  const liveCallbacks=[next=>{if(!active)return;if(next==='ended'){hangup({dropped:!endWhenQuiet});return;}setState(next,next==='speaking'?`${agent.name} is speaking. You can interrupt naturally.`:'Listening...');},(role,delta)=>{heard.textContent=(heard.dataset.speaker===role?heard.textContent:`${role}: `)+delta;heard.dataset.speaker=role;},level=>voiceLevel('--word',String(level)),message=>{error.textContent=message;}];
  let realtimeInfo=null;
  const realtimeLive=realtimeVoice(...liveCallbacks,info=>{if(info.work){announceRealtimeWork(info.work);return;}realtimeInfo=info;},{makeContext:options=>{const context=new AudioContext(options);if(!options?.sampleRate)routeContext(context);return context;}});
  const live={start(...args){realtimeInfo=null;return realtimeLive.start(...args);},muteMicrophone:value=>realtimeLive.muteMicrophone(value),muteAssistant:value=>realtimeLive.muteAssistant(value),stop(){realtimeLive.stop();}};
  const isCloud=()=>callMode.value==='realtime';
  let liveChoicesByMode={realtime:[]};
  function fillLiveChoices(){const choices=liveChoicesByMode[callMode.value]||[];liveEndpoint.replaceChildren(...choices.map(e=>el('option',{value:e.id,text:e.provider?`${e.name} (${e.label})`:e.name})));fillLiveVoices();}
  function fillLiveVoices(){const choice=liveChoicesByMode.realtime.find(e=>e.id===liveEndpoint.value);liveVoiceChoice.replaceChildren(...(choice?.voices||[]).map(name=>el('option',{value:name,text:name})));if(choice)liveVoiceChoice.value=choice.default_voice;}
  function announceRealtimeWork(work){transport.refresh();if(work.status!=='running'&&work.task_id)announceWork(work.task_id);}
  // The call screen shows who is speaking and a running cost estimate (the provider's own bill is the truth).
  function drawRealtimeCost(seconds){if(callMode.value!=='realtime'||!realtimeInfo)return;if(realtimeInfo.free_tier){timing.textContent=`${realtimeInfo.label} (${realtimeInfo.model}) on your free key: no charge, within Google's free-tier limits`;return;}const cost=seconds/60*realtimeInfo.price_per_minute;timing.textContent=`${realtimeInfo.label} (${realtimeInfo.model}): about $${cost.toFixed(2)} so far, an estimate at $${realtimeInfo.price_per_minute.toFixed(2)} a minute${realtimeInfo.verified?'':'; not yet checked against the live service'}`;}
  const modelKey = `kairos:call-model:v2:${agent.id}`;
  const modeKey = `kairos:call-input:${agent.id}`;
  const heard = el('p', { class: 'agent-call-heard', 'aria-live': 'polite' });
  const timing = el('p', { class: 'agent-call-timing', role: 'status' });
  const voiceKey = `kairos:agent-voice:${agent.id}`;
  const dialog = el('dialog', { class: 'agent-call', 'aria-label': room ? `Group call in ${agent.name}` : `Voice call with ${agent.name}` });
  dialog.dataset.state = 'setup';
  // The dialog itself takes focus when it opens, so no key looks selected before the person touches one.
  dialog.setAttribute('autofocus', ''); dialog.tabIndex = -1;
  const clock = el('time', { class: 'agent-call-clock', text: '00:00' });
  const status = el('div', { class: 'agent-call-status', role: 'status', text: 'Ready when you are' });
  const callMascot = createMascot({ agent, state: 'idle' });
  const orb = el('div', { class: 'agent-call-orb', 'aria-hidden': 'true' }, [el('div', { class: 'agent-call-orb-core' }), callMascot]);
  const error = el('p', { class: 'agent-call-error', role: 'alert' });
  const readiness = el('p', { class: 'agent-call-readiness', role: 'status', text: 'Checking speech on this device...' });
  const voice = el('select', { 'aria-label': 'Call voice', disabled: true });
  const model = el('select', { 'aria-label': 'Speech recognition model' });
  const inputMode = el('select', { 'aria-label': 'Call input mode' }, [el('option', { value: 'automatic', text: 'Automatic' }), el('option', { value: 'hold', text: 'Hold to talk (complete sentences)' })]);
  try { inputMode.value = localStorage.getItem(modeKey) === 'hold' ? 'hold' : 'automatic'; } catch {}
  inputMode.onchange = () => { try { localStorage.setItem(modeKey, inputMode.value); } catch {} };
  const acceleration = el('select', { 'aria-label': 'Speech acceleration' }, [el('option', { value: 'auto', text: 'GPU when configured, otherwise CPU' }), el('option', { value: 'cpu', text: 'Built-in CPU' })]);
  const engineStatus = el('p', { class: 'agent-call-engine', role: 'status' });
  const runtimeFolder = el('input', { type: 'text', placeholder: 'Installed whisper.cpp CUDA folder', 'aria-label': 'Whisper CUDA runtime folder' });
  const runtimeStatus = el('p', { role: 'status' });
  const connectRuntime = el('button', { class: 'btn quiet', type: 'button', text: 'Use runtime', onclick: async () => {
    connectRuntime.disabled = true; runtimeStatus.textContent = 'Checking runtime files...';
    try { await api('/api/speech/runtime', { method: 'POST', body: JSON.stringify({ folder: runtimeFolder.value.trim() }) }); runtimeStatus.textContent = 'Runtime registered. GPU availability is checked when the call starts.'; refreshSpeechStatus(); }
    catch (problem) { runtimeStatus.textContent = problem.message; }
    finally { connectRuntime.disabled = false; }
  } });
  const browseRuntime = el('button', { class: 'btn quiet', type: 'button', text: 'Choose folder', hidden: !window.jarvis?.pickVaultFolder, onclick: async () => {
    const folder = await window.jarvis.pickVaultFolder(); if (folder) runtimeFolder.value = folder;
  } });
  const removeRuntime = el('button', { class: 'btn quiet', type: 'button', text: 'Disconnect runtime', onclick: async () => {
    removeRuntime.disabled = true;
    try { await api('/api/speech/runtime', { method: 'DELETE' }); runtimeStatus.textContent = 'Disconnected. Built-in CPU recognition is available.'; refreshSpeechStatus(); }
    catch (problem) { runtimeStatus.textContent = problem.message; }
    finally { removeRuntime.disabled = false; }
  } });
  const runtimeSetup = el('details', { class: 'agent-call-runtime' }, [el('summary', { text: 'Optional GPU acceleration' }),
    el('p', { text: 'Select an installed whisper.cpp CUDA folder. Kairos manages recognition locally; nothing downloads. Setup requires an administrator.' }), runtimeFolder, browseRuntime, connectRuntime, removeRuntime, runtimeStatus]);
  const modelBox = el('div', { class: 'agent-call-model', hidden: true }, [el('label', {}, [el('span', { text: 'Speech recognition' }), model])]);
  const download = el('button', { class: 'btn quiet', type: 'button', text: 'Download speech model', hidden: true, onclick: downloadModel });
  const start = el('button', { class: 'btn primary', type: 'submit', text: 'Start call', disabled: true });
  // Call settings (one-tap calls, 2026-11-10): pressing Call starts at once with the defaults in callDefaults.js. Every
  // choice lives in this form, closed until Call settings opens it; Start call there starts with what it shows.
  const setup = el('form', { class: 'agent-call-setup', hidden: true, 'aria-label': 'Call settings' }, [readiness, freeVoice,
    el('label', {}, [el('span', { text: 'Voice' }), voice]), modelBox,
    el('label', {}, [el('span', { text: 'Input' }), inputMode]),
    el('label', {}, [el('span', { text: 'Recognition processor' }), acceleration]), runtimeSetup, download, start]);
  const neural = voiceSettings(agent, voice, {changed:()=>{if(speech)syncModel();}});
  setup.prepend(el('label',{},[el('span',{text:'Conversation model'}),conversation]),el('label',{},[el('span',{text:'Model version'}),conversationModel]),el('p',{text:'The model the call talks through. Your bot keeps its own model for real work. A connection marked slower takes a few seconds to answer.'}),neural.node);
  setup.prepend(el('label',{},[el('span',{text:'Call mode'}),callMode]),cloudSetup);
  callMode.onchange=()=>{cloudSetup.hidden=!isCloud();fillLiveChoices();if(isCloud())paid.checked=consented();syncModel();};
  paid.onchange=()=>{remember(paid.checked);syncModel();};liveEndpoint.onchange=()=>{fillLiveVoices();paid.checked=consented();syncModel();};
  // Paid realtime voice is agreed once per bot and connection (callDefaults.js consentKey), never assumed.
  const consented=()=>{try{return !!liveEndpoint.value&&localStorage.getItem(consentKey(agent.id,liveEndpoint.value))==='yes';}catch{return false;}};
  const remember=yes=>{try{if(!liveEndpoint.value)return;if(yes)localStorage.setItem(consentKey(agent.id,liveEndpoint.value),'yes');else localStorage.removeItem(consentKey(agent.id,liveEndpoint.value));}catch{}};
  conversation.onchange = () => { const chosen=endpoints.find(e=>e.id===conversation.value); conversationModel.value=chosen?.kind==='claude_cli'&&!chosen.listed?'':chosen?.model||''; conversationModel.placeholder=versionHint(); saveConversation();loadConversationModels(); };
  setup.append(modelSuggestions);
  async function loadConversationModels(){const ident=conversation.value;modelSuggestions.replaceChildren();if(!ident)return;const listed=endpoints.find(e=>e.id===ident)?.models;if(listed){modelSuggestions.replaceChildren(...listed.filter(Boolean).map(id=>el('option',{value:id})));return;}try{const models=await api(`/api/models/${encodeURIComponent(ident)}/catalog`);if(conversation.value===ident)modelSuggestions.replaceChildren(...models.map(m=>el('option',{value:m.id,label:m.label||m.id})));}catch{}}
  conversationModel.onchange = saveConversation;
  function saveConversation(){try{localStorage.setItem(conversationKey,JSON.stringify({endpoint:conversation.value,model:conversationModel.value}));}catch{}syncModel();}
  const action = (title, click, cls = '') => el('button', { type: 'button', class: `btn quiet agent-call-action ${cls}`, text: title, onclick: click });
  // The three round keys (call screen redesign, 2026-11-10): Speaker (the bot's voice on or off), Mute (your
  // microphone) and Hang up. Everything else lives in the More sheet.
  const key = (name, label, click, cls = '') => {
    const node = el('button', { type: 'button', class: `agent-call-key ${cls}`, 'data-call': name, 'aria-label': label, onclick: click });
    node.append(el('span', { class: 'agent-call-key-disc' }), el('span', { class: 'agent-call-key-label', text: label }));
    return node;
  };
  const keyFace = (node, icon, caption) => { node.firstChild.replaceChildren(callIcon(icon, 28)); node.lastChild.textContent = caption; };
  const assistant = key('speaker', 'Speaker', () => {
    if (routePaused && assistantMuted) { routePaused = ''; transport.route('resume'); }
    assistantMuted = !assistantMuted; paintKeys();
    if(isCloud())live.muteAssistant(assistantMuted);
    if (assistantMuted) hushVoice();
  });
  const microphone = key('mute', 'Mute', () => setMicrophoneMuted(!microphoneMuted));
  const hangupKey = key('hangup', 'End call', () => hangup(), 'is-end');
  function paintKeys() {
    assistant.setAttribute('aria-pressed', String(!assistantMuted)); keyFace(assistant, assistantMuted ? 'speakerOff' : 'speaker', assistantMuted ? 'Speaker off' : 'Speaker');
    microphone.setAttribute('aria-pressed', String(microphoneMuted)); keyFace(microphone, microphoneMuted ? 'micOff' : 'mic', microphoneMuted ? 'Muted' : 'Mute');
    keyFace(hangupKey, 'hangup', active ? 'End call' : 'Close');
    hangupKey.setAttribute('aria-label', active ? 'End call' : 'Close');
    assistant.disabled = microphone.disabled = !active;
  }
  const controls = el('div', { class: 'agent-call-controls' }, [assistant, microphone, hangupKey]);
  // Voice §2 (host feature voice_stop_results): Stop reports the audio and the job apart, and says a job is cancelled only
  // once its own run acknowledged it.
  // Voice §1 and §2 (host feature voice_events): which recognition and voice this call uses, said once to the call so its view
  // names each job apart, and the connection going and coming back so "Reconnecting…" shows everywhere the call is seen.
  // Sharing your screen (host feature call_screen_share; Kip, bot and Chats calls): one still frame per turn, taken just before the turn goes out.
  let screenShare = null, screenFeature = false;
  callFeature('call_screen_share').then(on => { screenFeature = on; }).catch(() => {});
  const screenControls = {
    available: () => screenFeature && screenSupported() && !room && !isCloud() && active,
    isOn: () => !!screenShare?.isOn(),
    async start() { if (!screenControls.available()) return false; screenShare ||= createScreenShare({ request: api, callId: () => transport.record?.id || '' }); screenShare.onChange(() => emitState()); const ok = await screenShare.start(); emitState(); return ok; },
    async stop() { await screenShare?.stop(); emitState(); },
  };
  let voiceEventsOn = false, enginesTold = '';
  callFeature('voice_events').then(on => { voiceEventsOn = on; }).catch(() => {});
  function reportEngines() {
    const record = transport.record;
    if (!voiceEventsOn || !record || record.ended || enginesTold === record.id) return;
    enginesTold = record.id;
    const speech = model.selectedOptions?.[0]?.textContent?.replace(/\s*\(.*$/, '') || model.value || '';
    const spoken = (isCloud() ? liveVoiceChoice?.value : voice.value) || '';
    api(`/api/agent-calls/${record.id}/engines`, { method: 'POST', toast: false, body: JSON.stringify({ transcription: speech.slice(0, 80), speaker: spoken.slice(0, 80) }) }).catch(() => {});
  }
  const tellConnection = event => {
    const record = transport.record;
    if (!voiceEventsOn || !active || !record || record.ended) return;
    api(`/api/agent-calls/${record.id}/connection`, { method: 'POST', toast: false, body: JSON.stringify({ state: event }) }).catch(() => {});
  };
  const offline = () => tellConnection('lost'), online = () => tellConnection('back');
  window.addEventListener('offline', offline); window.addEventListener('online', online);
  let stopResultsOn = false;
  callFeature('voice_stop_results').then(on => { stopResultsOn = on; }).catch(() => {});
  function stopResults() {
    const record = transport.record;
    if (!stopResultsOn || !record || record.ended) return;
    const job = (record.jobs || []).find(item => ['running', 'ready'].includes(item.status));
    api(`/api/agent-calls/${record.id}/stop`, { method: 'POST', toast: false, body: JSON.stringify(job ? { task_id: job.task_id } : {}) })
      .then(result => { const words = stopWords(result); if (words) toast(words); }).catch(() => {});
  }
  const interruptButton = action('Interrupt', interrupt);
  function interrupt() {
      if(isCloud()){toast('Speak to interrupt the live conversation. Delegated work keeps running.');return;}
      transport.interrupt(false, state === 'speaking' || voiceBusy ? speaker.heard() : null); voiceBusy=false; partials.cancel();
      revision++; pending?.abort(); audioQueue = []; texts = []; deferredReply = null; speechActive = false;
      cancelHold(); recorder?.setEnabled(false); stopPlayback(); listen(); scheduleFlush();
  }
  const hold = action('Hold to talk', () => {}, 'agent-call-hold');
  hold.hidden = true; hold.setAttribute('aria-pressed', 'false');
  const holdHint = el('p', { class: 'agent-call-hold-hint', text: 'Hold the button or F9. Release to send. You can pause within a sentence.', hidden: true });
  function cancelHold() { holding = false; holdPointer = null; hold.setAttribute('aria-pressed', 'false'); hold.textContent = 'Hold to talk'; recorder?.cancelHold(); }
  function beginHold() {
    if (!active || microphoneMuted || inputMode.value !== 'hold' || holding || !dialog.open || !recorder) return;
    if (state === 'speaking' || voiceBusy) interrupt();
    holding = true; speechActive = true; hold.setAttribute('aria-pressed', 'true'); hold.textContent = 'Recording. Release to send';
    recorder.beginHold(); status.textContent = 'Recording your full sentence...';
  }
  function endHold() { if (!holding) return; holding = false; holdPointer = null; hold.setAttribute('aria-pressed', 'false'); hold.textContent = 'Hold to talk'; recorder?.endHold(); }
  hold.addEventListener('pointerdown', event => { if (event.button !== 0) return; event.preventDefault(); hold.focus(); holdPointer = event.pointerId; hold.setPointerCapture(event.pointerId); beginHold(); });
  hold.addEventListener('pointerup', endHold);
  hold.addEventListener('pointercancel', () => { cancelHold(); speechActive = false; scheduleFlush(); });
  hold.addEventListener('lostpointercapture', () => { if (holding && holdPointer != null) endHold(); });
  // Voice §3 (host feature voice_duplex_fallback): Escape interrupts, and a call that cannot listen over the voice turns to hold to talk.
  let duplexFallbackOn = false, duplexFellBack = false;
  callFeature('voice_duplex_fallback').then(on => { duplexFallbackOn = on; }).catch(() => {});
  function checkDuplex(captureFailed = false) {
    if (!duplexFallbackOn || duplexFellBack || !active || isCloud() || inputMode.value !== 'automatic') return;
    const result = duplexAssessment({ echoCancellation: supportsEchoCancellation(), captureFailed, falseBarges, bargeIns });
    if (!result.fallback) return;
    duplexFellBack = true;
    inputMode.value = 'hold';                        // for this call only: the saved choice is not changed
    dialog.dataset.inputMode = 'hold'; dialog.dataset.duplexFallback = result.why;
    hold.hidden = holdHint.hidden = false; holdHint.textContent = result.line; status.textContent = result.line;
    recorder?.cancelHold?.(); applyMicrophone(state);
  }
  function keyDown(event) { if (duplexFallbackOn && interruptKey(event, { speaking: state === 'speaking', busy: voiceBusy })) { event.preventDefault(); interrupt(); return; }
    if (event.code === 'F9' || event.target === hold && ['Space','Enter'].includes(event.code)) { event.preventDefault(); if (!event.repeat) beginHold(); } }
  function keyUp(event) { if (event.code === 'F9' || event.target === hold && ['Space','Enter'].includes(event.code)) { event.preventDefault(); endHold(); } }
  function loseFocus() { if (holding) { cancelHold(); speechActive = false; if (active) listen(); scheduleFlush(); } }
  dialog.addEventListener('keydown', keyDown); dialog.addEventListener('keyup', keyUp); window.addEventListener('blur', loseFocus);
  document.addEventListener('visibilitychange', visibilityChanged);
  function visibilityChanged() { if (document.hidden) loseFocus(); }
  // Back to chat (More): the call shrinks to its pill and the bot's conversation opens.
  const chat = action('Back to chat', () => { if (!active) { hangup(); goChat(); return; } minimize().then(() => { if (!chatVisible()) goChat(); }); });
  const minimizer = el('button', { type: 'button', class: 'agent-call-minimize', 'aria-label': 'Minimize call', title: 'Minimize call', onclick: () => { if (!active) { hangup(); return; } minimize(); } }, [callIcon('minimize', 26)]);
  // One plain line: a fallback the call made for you (notice), or the one thing that stops it, with its fix (blocker).
  const notice = el('p', { class: 'agent-call-notice', role: 'status', hidden: true });
  const blockerText = el('p', { role: 'alert' });
  const blockerAction = el('button', { type: 'button', class: 'btn primary agent-call-blocker-action' });
  const blocker = el('div', { class: 'agent-call-blocker', hidden: true }, [blockerText, blockerAction]);
  // One tap to start (2026-11-11, David's phone: a ring answered from its notification gave a dead call). When the call's
  // audio is locked (no fresh tap on this page), the call waits here with one big key instead of sitting silent; the tap
  // starts the voice and the microphone inside the touch, which is what a phone needs.
  const gateLabel = el('span', { class: 'agent-call-key-label' });
  const gateDisc = el('span', { class: 'agent-call-key-disc', 'aria-hidden': 'true' }); gateDisc.innerHTML = PHONE_SVG;
  const gateButton = el('button', { type: 'button', class: 'agent-call-key agent-call-gate-key', 'data-call': 'answer' }, [gateDisc, gateLabel]);
  const gate = el('div', { class: 'agent-call-gate', hidden: true }, [gateButton, el('p', { text: 'One tap lets Kairos use your microphone and speaker.' })]);
  const settingsToggle = el('button', { type: 'button', class: 'agent-call-action agent-call-settings-toggle', text: 'Call settings', 'aria-expanded': 'false', onclick: () => {
    // In a live call the settings in use cannot change underneath it: this ends the call and opens them here.
    if (active) { hangup({ keepOpen: true }); say1('Call ended. Change what you need, then press Start call.'); showSettings(true); return; }
    showSettings(setup.hidden);
  } });
  // -- The call screen (2026-11-10, David: "more like" a phone's audio call, with the bot's animated mascot) -------------
  // One centred column on a dark ground: the call kind, the mascot in a round avatar, the name, the timer, level bars
  // for whoever is speaking, and three round keys. Minimize (top left) shrinks the call to its pill (botsCallBar.js);
  // every other action lives in the More sheet (top right, or a swipe up), never on the main view.
  const kind = el('p', { class: 'agent-call-kind' });
  const sheetId = `agent-call-sheet-${String(agent.id).replace(/[^a-z0-9_-]/gi, '')}`;
  const moreToggle = el('button', { type: 'button', class: 'agent-call-more-toggle', 'aria-label': 'More call options', title: 'More', 'aria-expanded': 'false', 'aria-controls': sheetId, onclick: () => openSheet(sheet.hidden) }, [callIcon('more', 26)]);
  const meter = el('div', { class: 'agent-call-meter', 'aria-hidden': 'true' }, Array.from({ length: 5 }, () => el('i')));
  const membersLine = el('p', { class: 'agent-call-members' });
  const drawMembers = () => { membersLine.textContent = `With ${room.memberIds().map(id => room.memberName(id)).join(', ')}. Say a name to choose who answers.`; };
  const ringNote = el('p', { class: 'agent-call-ring', role: 'status', hidden: true });
  const outputs = el('select', { 'aria-label': 'Audio output' });
  const outputBox = el('label', { class: 'agent-call-output', hidden: true }, [el('span', { text: 'Audio output' }), outputs]);
  outputs.onchange = () => chooseOutput(outputs.value);
  async function drawOutputs() {
    if (!outputSupported()) { outputBox.hidden = true; return; }
    const found = await listOutputs();
    outputBox.hidden = found.length < 2;
    outputs.replaceChildren(el('option', { value: '', text: 'System default' }), ...found.map(d => el('option', { value: d.id, text: d.label })));
    outputs.value = found.some(d => d.id === chosenOutput()) ? chosenOutput() : '';
  }
  // Per-call latency (Hermes audit): first audio after pick-up, and how soon replies began, as the server keeps them.
  const latencyLine = el('p', { class: 'agent-call-latency', role: 'status', hidden: true });
  const transcript = el('section', { class: 'agent-call-transcript', 'aria-label': 'Live transcript' }, [el('h2', { text: 'Live transcript' }), heard, timing, latencyLine, engineStatus]);
  const privacy = el('p', { class: 'agent-call-privacy', text: `Recognition stays on this device. Dialogue goes to your selected conversation model. A summary and the transcript are saved in ${savedIn} after the call.` });
  const sheet = el('section', { class: 'agent-call-sheet', id: sheetId, hidden: true, 'aria-label': 'More call options' }, [
    el('div', { class: 'agent-call-sheet-grab', 'aria-hidden': 'true' }),
    el('div', { class: 'agent-call-sheet-actions' }, [chat, interruptButton, hold, settingsToggle]), holdHint, outputBox,
    transcript, membersLine, workList, summaryStatus, setup, privacy]);
  for (const [name, node] of [['chat', chat], ['interrupt', interruptButton], ['hold', hold], ['settings', settingsToggle]]) node.dataset.call = name;
  const scene = el('div', { class: 'agent-call-scene' }, [el('div', { class: 'agent-call-avatar' }, [orb]), el('h1', { text: agent.name }), clock, meter, status, modelText, ringNote, gate, notice, blocker, error]);
  dialog.append(el('header', { class: 'agent-call-top' }, [minimizer, kind, moreToggle]), scene, sheet, controls);
  if (room) drawMembers();
  document.body.append(dialog);
  // The bot's face for its ring notifications (ringFaces.js keeps a small picture of its Kip on this device).
  if (!room) import('./ringFaces.js').then(module => module.rememberFace(agent)).catch(() => {});
  function drawLatency(view) {
    if (!view) return;
    const parts = [];
    if (view.first_audio_ms != null) parts.push(`First audio ${view.first_audio_ms} ms after pick-up`);
    if (view.turns) parts.push(`replies began ${view.median_gap_ms} ms after you stopped (median of ${view.turns}), slowest ${view.longest_gap_ms} ms`);
    latencyLine.textContent = parts.length ? `Call latency: ${parts.join('; ')}.` : ''; latencyLine.hidden = !parts.length;
  }
  function openSheet(open) {
    sheet.hidden = !open; moreToggle.setAttribute('aria-expanded', String(open));
    if (open) { dialog.dataset.sheet = 'open'; drawOutputs(); } else delete dialog.dataset.sheet;
  }
  // Swipe up on the scene opens More; swipe down on the sheet's grab closes it. A press on a button is never a swipe.
  let swipe = null;
  dialog.addEventListener('pointerdown', event => { if (event.target.closest('select,input,textarea') || event.button !== 0) return; if (event.target.closest('.agent-call-scene,.agent-call-sheet-grab') && !event.target.closest('button')) swipe = { y: event.clientY, id: event.pointerId }; });
  dialog.addEventListener('pointerup', event => {
    if (!swipe || swipe.id !== event.pointerId) return;
    const dy = event.clientY - swipe.y; swipe = null;
    if (dy < -48 && sheet.hidden) openSheet(true); else if (dy > 48 && !sheet.hidden) openSheet(false);
  });
  dialog.addEventListener('pointercancel', () => { swipe = null; });
  // Levels: the mascot reads --level (you) and --word (the bot) by inheritance, the bars and the pill read the same.
  function voiceLevel(name, value) { orb.style.setProperty(name, value); scene.style.setProperty(name, value); callBar?.level(name, value); surface?.level?.(name, value); }
  const kindText = () => room ? 'Group call' : isCloud() ? (realtimeChoice()?.provider === 'openai_live' ? 'GPT-Live call' : 'Realtime voice') : 'Kairos call';
  paintKeys(); kind.textContent = kindText();
  const button = el('button', { type: 'button', class: 'agent-call-open btn quiet', 'aria-label': `Call ${agent.name}`, title: `Call ${agent.name}`, text: 'Call', onclick: async () => {
    if (disposed) return;
    if (room) drawMembers();
    if (active) { restore(); return; }
    // Inside the tap: start the bot's voice now, so a phone lets it play once the call is ready (a ring answered with no
    // tap comes here too; its audio stays locked and the call asks for one tap).
    primeAudio();
    openDialog();
    if (starting || preparingVoice) return;
    error.textContent = ''; hideGate(); showSettings(false); openSheet(false); clearLines();
    setState('preparing', `Calling ${agent.name}...`);
    if (await loadSetup()) autoStart();
  } });
  // -- One-tap start ------------------------------------------------------------------------------------------------
  let autoRun = 0, preparingVoice = false;
  function clearLines() { notice.hidden = true; notice.textContent = ''; blocker.hidden = true; blockerText.textContent = ''; }
  function say1(text) { notice.textContent = text; notice.hidden = !text; }
  function block(text, label, fix, kind = 'other') {
    if (cards) { hideGate(); setState('setup', 'Not connected yet'); ask(kind, { text }, fix); return; }
    hideGate(); reveal();
    // The fix is a tap, so it also unlocks the call's audio (a refused microphone on a phone is often a missing tap).
    blockerText.textContent = text; blockerAction.textContent = label; blockerAction.onclick = () => { primeAudio(true); fix(); }; blocker.hidden = false;
    setState('setup', 'Not connected yet');
  }
  // Unlock the call's audio inside a tap: the bot's voice (its AudioContext) always; with `full`, the device voice too,
  // which on a phone speaks only after one line was started inside a tap (an empty, silent one here).
  function primeAudio(full = false) {
    try { localSpeaker.unlock(); } catch { /* no Web Audio in this window: the call says so when it starts */ }
    if (full && neural.selection().provider !== 'neural' && isSpeechOutputSupported()) {
      try { const line = new SpeechSynthesisUtterance(''); line.volume = 0; window.speechSynthesis.speak(line); } catch { /* optional */ }
    }
  }
  // The bot's voice must be able to play before the call goes to the server. resume() can wait for a tap forever (WebKit)
  // or be refused (NotAllowedError); either way, after AUDIO_WAIT_MS the call asks for one tap instead of hanging.
  async function prepareAudio() {
    const ready = localSpeaker.prepare().then(() => true, () => false);
    const started = await Promise.race([ready, new Promise(resolve => setTimeout(() => resolve(false), AUDIO_WAIT_MS))]);
    if (!started || localSpeaker.state !== 'running') throw Object.assign(new Error('Tap to start the call.'), { name: 'AudioLocked' });
  }
  function showGate() {
    const answering = !!ringOpening;
    gateLabel.textContent = answering ? 'Answer' : 'Tap to start';
    gateButton.setAttribute('aria-label', answering ? `Answer ${agent.name}` : `Start the call with ${agent.name}`);
    if (cards) { setState('setup', 'Tap to start the call.'); ask('tap', {}, () => gateButton.onclick()); return; }
    reveal(); blocker.hidden = true; gate.hidden = false; dialog.dataset.gate = 'open';
    setState('setup', answering ? 'Tap Answer to start the call.' : 'Tap to start the call.');
    gateButton.focus({ preventScroll: true });
  }
  function hideGate() { gate.hidden = true; delete dialog.dataset.gate; }
  gateButton.onclick = () => {
    if (active || starting || disposed) return;
    clearNeed(); hideGate(); primeAudio(true); error.textContent = '';
    setState('preparing', `Calling ${agent.name}...`); autoStart();
  };
  function showSettings(open) {
    setup.hidden = !open; settingsToggle.setAttribute('aria-expanded', String(open));
    settingsToggle.textContent = open ? 'Hide call settings' : 'Call settings';
    if (open) { reveal(); openSheet(true); dialog.dataset.settings = 'open'; autoRun++; blocker.hidden = true; if (!starting && !active) setState('setup', 'Ready when you are'); syncModel(); }
    else delete dialog.dataset.settings;
  }
  const goSettings = section => { hangup(); document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'settings', section } })); };
  // Pressing Call: the defaults are already chosen (loadSetup); this clears what would stop the call, then starts it.
  async function autoStart() {
    const mine = ++autoRun, token = epoch;
    const stale = () => mine !== autoRun || token !== epoch || disposed || !dialog.open || active || starting;
    if (stale()) return;
    clearNeed();
    if (modelRefusal) { block(modelRefusal, 'Try again', async () => { blocker.hidden = true; setState('preparing', `Calling ${agent.name}...`); if (await loadSetup()) autoStart(); }); return; }
    if (!endpoints.length) { block('Calls need a model to talk to. Add one, then call again.', 'Add a model', () => goSettings('add-models'), 'no-model'); return; }
    if (isCloud()) {
      if (!paid.checked) {
        const choice = realtimeChoice();
        const line = choice?.free_tier ? `Realtime voice sends your audio to Google on your free Gemini key. There is no charge within Google's free limits.`
          : choice?.provider === 'openai_live' ? 'GPT-Live sends your audio to OpenAI on your key, about $0.05 a minute.'
          : `Realtime voice sends your audio to ${choice?.label || 'the provider you chose'} and bills your API account by the minute.`;
        block(line, 'Continue', () => { remember(true); paid.checked = true; blocker.hidden = true; setState('preparing', `Calling ${agent.name}...`); autoStart(); }, 'realtime');
        return;
      }
    } else {
      if (!isCallRecordingSupported()) { block('This window cannot use a microphone. Open Kairos in the desktop app to call.', 'Try again', () => { blocker.hidden = true; autoStart(); }, 'no-mic-window'); return; }
      if (!speech?.engine_available) { block('Voice recognition is missing from this copy of Kairos. Update Kairos to call.', 'Call settings', () => showSettings(true), 'speech-missing'); return; }
      if (!speech.models?.find(item => item.name === model.value)?.downloaded) {
        const ready = await getVoiceReady();
        if (stale()) return;
        if (!ready) return;
      }
      // The voice the person chose (their saved engine, or a voice server someone connected) does not answer: with the
      // setup card, say so and offer the built-in voice for this call; without it, the built-in voice as before.
      const lost = cards && !builtInOnce && voiceLost(neural.saved(), neural.catalog());
      if (lost) { setState('setup', 'Not connected yet'); ask('voice', { ...lost, gpuLink: !!speech?.acceleration?.supported && !speech?.acceleration?.configured }, () => { builtInOnce = true; autoStart(); }); return; }
      // The built-in voice is Kairos's own when it is on this computer; the device voice only when nothing else can speak.
      if (builtInOnce && !await neural.builtIn()) neural.use({ provider: 'device' });
      if (stale()) return;
      const offer = cards && !ringOpening && voiceOffer(neural.catalog(), voiceOfferSeen());
      if (offer) { voiceOfferDone(); setState('setup', 'Not connected yet'); ask('voice-offer', offer, () => downloadVoices(offer)); return; }
      if (!neural.ready()) neural.use({ provider: 'device' });
      if (neural.selection().provider === 'device' && (!isSpeechOutputSupported() || !voices.length)) {
        block('This device has no voice to speak with. Add one in your system speech settings, then call again.', 'Call settings', () => showSettings(true), 'no-voice'); return;
      }
    }
    await beginCall();
  }
  const OFFER_KEY = 'kairos:voice-offer:v1';
  const voiceOfferSeen = () => { try { return !!localStorage.getItem(OFFER_KEY); } catch { return true; } };
  // Offered once, whatever the answer: afterwards the voices wait in Settings.
  const voiceOfferDone = () => { try { localStorage.setItem(OFFER_KEY, '1'); } catch {} };
  // The person pressed Download: the voices come with their progress, then the call starts with them. "Call now" starts it at
  // once with the voice that is here, and the download goes on.
  async function downloadVoices(offer) {
    const token = epoch, wanted = () => !disposed && token === epoch && dialog.open && need?.kind === 'voice-download';
    ask('voice-download', { ...offer, completed: 0, total: 0 }, () => autoStart()); setState('setup', 'Not connected yet');
    try {
      await api(`/api/speech/optional/${offer.name}/download`, { method: 'POST', toast: false });
      while (wanted()) {
        const progress = await api(`/api/speech/optional/${offer.name}/progress`, { toast: false });
        if (progress.error) throw new Error(progress.error);
        if (progress.done) break;
        if (wanted()) ask('voice-download', { ...offer, completed: Number(progress.completed) || 0, total: Number(progress.total) || 0 }, () => autoStart());
        await new Promise(resolve => setTimeout(resolve, 700));
      }
      if (!wanted()) return;
      await neural.load(); const fresh = neural.catalog();
      if (!fresh?.error && fresh?.voices?.length) { if (neural.saved().provider === 'device') { neural.use({ provider: 'neural', model: fresh.models[0], voice: fresh.voices[0].id }); neural.keep(); } else neural.use(pickVoice(agent, neural.saved(), fresh)); }
      autoStart();
    } catch { if (wanted()) ask('voice-download-failed', {}, () => autoStart()); }
  }
  // No speech model on this device yet: download the call's default once, saying so in one line, then carry on.
  async function getVoiceReady() {
    const name = model.value, token = epoch;
    preparingVoice = true; setState('preparing', 'Getting voice ready, one time only');
    const size = Number(speech?.models?.find(item => item.name === name)?.size_mb) || 0;
    const gpuLink = !!speech?.acceleration?.supported && !speech?.acceleration?.configured;
    try {
      // The card only once the download is allowed to start: an account that may not download it gets its own words.
      await api(`/api/speech/models/${encodeURIComponent(name)}/download`, { method: 'POST', toast: false });
      if (cards) ask('download', { model: name, sizeMb: size, completed: 0, total: 0, gpuLink });
      for (;;) {
        if (disposed || token !== epoch || !dialog.open) return false;
        const progress = await api(`/api/speech/models/${encodeURIComponent(name)}/progress`, { toast: false });
        if (progress.error || progress.stopped) throw new Error('The voice download stopped.');
        if (progress.done) break;
        if (cards && need?.kind === 'download') ask('download', { model: name, sizeMb: size, completed: Number(progress.completed) || 0, total: Number(progress.total) || 0, gpuLink });
        if (state === 'preparing') status.textContent = progress.total ? `Getting voice ready, one time only (${Math.round(progress.completed / progress.total * 100)}%)` : 'Getting voice ready, one time only';
        await new Promise(resolve => setTimeout(resolve, 700));
      }
      refreshSpeechStatus();
      preparingVoice = false; clearNeed();
      return await loadSetup();
    } catch (problem) {
      if (cards && !disposed && token === epoch && /^403\b/.test(problem?.message || '')) block('Ask an administrator for this computer to download the voice.', 'Try again', () => autoStart(), 'need-admin');
      else if (!disposed && token === epoch) block(`${problem.message || 'The voice download stopped.'} Check your internet connection.`, 'Try again', () => { blocker.hidden = true; autoStart(); }, 'download-failed');
      return false;
    } finally { preparingVoice = false; }
  }
  // Answering a ring (ringHost.js) opens this call screen with the reason it rang; the bot says it first.
  const adoptRing = () => {
    const found = takePendingRing(agent.id);
    if (!found || active || disposed) return;
    ring = found; ringOpening = found.id; ringNote.textContent = `${agent.name} is calling: ${found.reason}`; ringNote.hidden = false;
    // Answering goes straight into the call, like pressing Call.
    button.click();
  };
  document.addEventListener('kairos:ring-answered', adoptRing);
  setTimeout(adoptRing, 0);
  // Phone (Kairos Mobile v2): the call button is a round phone icon; the word stays for a desktop.
  const openIcon = el('span', { class: 'agent-call-open-icon', 'aria-hidden': 'true' });
  openIcon.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1z"/></svg>';
  // A caller that draws its own Call icon (the Bots composer's waveform, 2026-11-30) hands it in; everyone else keeps the phone.
  if (controller.openIcon) openIcon.replaceChildren(controller.openIcon());
  button.replaceChildren(openIcon, el('span', { class: 'agent-call-open-label', text: 'Call' }));
  const speakerOptions = {
    onContext: routeContext,   // the Kairos Voice plays on the chosen audio output (callOutput.js)
    outputNode: volumeNode, getVolume: callVolume,   // and at the call's volume (the speaker menu)
    onSentenceReady: () => { voiceTrace.mark(currentTrace, 'first_sentence'); },
    onSentenceStart: index => { setTimeout(() => { if (active) surface?.said?.(speaker.heard()); }, 30); voiceTrace.sentenceStart(currentTrace); if (index > 0) drawTiming(); },
    onLevel:level=>{if(active&&state==='speaking')voiceLevel('--word',String(level));},
    getVoice: () => {
      const chosen = voices.find(item => item.name === voice.value) || resolveVoice(voices);
      if (!room || !speaking || !voices.length) return chosen;
      const at = Math.max(0, room.memberIds().indexOf(speaking.id)), base = Math.max(0, voices.indexOf(chosen));
      return voices[(base + at) % voices.length];
    },
    onStart: () => { refreshRoute(); reportEngines(); if (active) { setState('speaking', `${who()} is speaking. Interrupt to speak.`);
      const sinceStart = firstAudioPending ? Math.round(performance.now() - callStartedAt) : null; firstAudioPending = false;
      let report = sinceStart != null ? { since_start_ms: sinceStart } : null;
      if (response && response.first_audio_ms == null) { response.first_audio_ms=Math.round(performance.now()-response.submitted); response.end_to_audio_ms=utteranceEnded?Math.round(performance.now()-utteranceEnded):null; drawTiming();if(response.end_to_audio_ms!=null)report={...(report||{}),end_to_audio_ms:response.end_to_audio_ms,first_audio_ms:response.first_audio_ms,trace:{...voiceTrace.offsets(currentTrace),...voiceTrace.clientMarks(currentTrace)},...(transport.lastRequestId?{request_id:transport.lastRequestId}:{}),device:callDevice(),route:outputRoute}; }
      if(transport.record&&report)api(`/api/agent-calls/${transport.record.id}/timing`,{method:'POST',toast:false,body:JSON.stringify(report)}).then(reply=>drawLatency(reply?.latency)).catch(()=>{}); } },
    onEnd: () => { voiceTrace.report(currentTrace); if (readingTyped) { readingTyped = false; if (isCloud()) live.muteMicrophone(microphoneMuted); } if (active && state === 'speaking') { if(voiceBusy)setState('thinking',`${who()} is finishing the reply...`);else listen(); scheduleFlush(); } else if (active && state === 'thinking' && !voiceBusy) { listen(); scheduleFlush(); } if (endWhenQuiet && active && !voiceBusy) setTimeout(() => { if (endWhenQuiet && active && state !== 'speaking' && !voiceBusy) hangup(); }, 400); },
    onBoundary: () => {
      // OS speech exposes word timing, not its PCM amplitude. This pulse
      // follows real word events; microphone energy is measured separately.
      if (!active || state !== 'speaking') return;
      voiceLevel('--word', '1'); clearTimeout(wordTimer);
      wordTimer = setTimeout(() => voiceLevel('--word', '0'), 180);
    },
    onError: () => { if (active) { error.textContent = 'Voice playback failed. Check the selected device voice or mute the assistant to continue.'; if (readingTyped) { stopPlayback(); listen(); } } },
  };
  const deviceSpeaker=createSpeaker(speakerOptions), localSpeaker=neuralSpeaker(speakerOptions,neural.selection);
  const selectedSpeaker=()=>neural.selection().provider==='neural'?localSpeaker:deviceSpeaker;
  // voice_natural: the server cuts the reply for a neural voice and sends the pieces; the OS voice keeps reading the text.
  const plans=()=>selectedSpeaker()===localSpeaker;
  const speaker={say:(text,extra)=>selectedSpeaker().say?.(text,extra),reset:()=>{clearTimeout(speechFlushTimer);selectedSpeaker().reset();},feed:text=>{selectedSpeaker().feed(text);clearTimeout(speechFlushTimer);speechFlushTimer=setTimeout(()=>selectedSpeaker().flushSentence(),100);},finish:()=>{clearTimeout(speechFlushTimer);selectedSpeaker().finish();},cancel:()=>{clearTimeout(speechFlushTimer);deviceSpeaker.cancel();localSpeaker.cancel();},
    pause:()=>selectedSpeaker().pause?.(),resume:()=>selectedSpeaker().resume?.(),waiting:()=>!!selectedSpeaker().waiting?.(),heard:()=>selectedSpeaker().heard?.()||[]};
  // No thinking filler ("Mm, let me think.", removed 2026-11-11): the call stays quiet until the answer's first sentence.
  const preview=el('button',{type:'button',class:'btn quiet',text:'Preview voice',onclick:async()=>{try{await localSpeaker.prepare();speaker.reset();speaker.feed(`Hi, I'm ${agent.name}. How can I help today?`);speaker.finish();}catch(problem){error.textContent=problem.message;}}});
  setup.insertBefore(preview,modelBox);
  voice.onchange = () => { try { localStorage.setItem(voiceKey, voice.value); } catch {} };
  function setState(next, text) {
    state = next; dialog.dataset.state = next; status.textContent = text; kind.textContent = kindText();
    if (!['listening', 'transcribing'].includes(next)) hearing = '';
    meter.dataset.who = next === 'speaking' ? 'bot' : next === 'listening' && !microphoneMuted ? 'you' : '';
    if (['speaking', 'thinking', 'transcribing'].includes(next)) lastActivity = Date.now();
    emitState();
    callMascot.setAttribute('state', CALL_MASCOT[next] || 'idle');
    if (next !== 'listening') voiceLevel('--level', '0');
    if (next !== 'speaking') voiceLevel('--word', '0');
    applyMicrophone(next);
  }
  // The microphone is on in every state but speaking/paused/preparing/setup. While Kairos SPEAKS (local, automatic input) it
  // stays open in barge-in mode instead: echo-cancelled capture that only watches for the user's voice over the echo
  // (speechSegments.js BargeIn) and interrupts. Hold-to-talk stays deaf while speaking: pressing the button already interrupts.
  function applyMicrophone(at = state, resume = false) {
    const duplex = active && !microphoneMuted && at === 'speaking' && callMode.value === 'local' && inputMode.value === 'automatic';
    recorder?.setEnabled(active && !microphoneMuted && (duplex || !['speaking', 'paused', 'preparing', 'setup'].includes(at)), duplex, resume);
  }
  // What the call may talk through. A bot, or a room's members, with their own lists of models: only what is on all of them;
  // members with none in common get the server's reason, which names them.
  let modelRefusal = '';
  async function loadChoices() {
    modelRefusal = '';
    if (!(controller.picksModel?.() ?? agent.model_choice === 'on')) return api('/api/agent-calls/choices');
    const query = room ? `room_id=${encodeURIComponent(controller.roomId())}` : `agent_id=${encodeURIComponent(agent.id)}`;
    try { return await api(`/api/agent-calls/choices?${query}`, { toast: false }); }
    catch (problem) {
      const said = /^409: ([\s\S]+)$/.exec(problem?.message || '');
      if (!said) throw problem;
      modelRefusal = said[1]; return [];
    }
  }
  async function loadSetup() {
    const token = epoch; start.disabled = true;
    try {
      const [nextSpeech, available, choices, _, prefs, realtimeChoices, realtimePrefs, voiceSetting] = await Promise.all([api('/api/speech/status'), whenVoicesReady(), loadChoices(), neural.load(), api('/api/bot-voice/live-settings', { toast: false }).catch(() => null), api('/api/agent-calls/realtime-choices', { toast: false }).catch(() => []), api('/api/agent-calls/realtime-settings', { toast: false }).catch(() => null), api('/api/voice-engines', { toast: false }).catch(() => null)]);
      if (disposed || epoch !== token || active || !dialog.open) return false;
      const asList = value => Array.isArray(value) ? value : [];
      liveChoicesByMode = { realtime: asList(realtimeChoices) };
      fillLiveChoices();
      if (prefs) livePrefs = prefs;
      // Call mode: the bot's own (its panel's Local or Realtime), else the Voice in Settings > Models and voice > Speech and voice (GPT-Live there is a
      // GPT-Live call). Realtime with no key falls back to Local, said in one line.
      const mode = pickCallMode(agent, liveChoicesByMode.realtime, localOnly, voiceSetting?.choice || '');
      callMode.value = mode.mode; cloudSetup.hidden = mode.mode !== 'realtime';
      say1(mode.fellBack && !room ? (mode.source === 'voice' ? 'GPT-Live needs your OpenAI key, so this call uses Kairos Voice.' : 'Realtime voice needs an API key, so this call uses Local.') : '');
      if (mode.mode === 'realtime') {
        fillLiveChoices();
        const mine = (realtimePrefs && typeof realtimePrefs === 'object' && (realtimePrefs.bots?.[agent.id] || realtimePrefs)) || {};
        // GPT-Live (the Voice, or the older "live" bot mode) is GPT-Live's realtime choice; else the bot's own realtime choice.
        if (mode.endpoint) { liveEndpoint.value = mode.endpoint; fillLiveVoices(); }
        else if (mine.endpoint_id && liveChoicesByMode.realtime.some(e => e.id === mine.endpoint_id)) { liveEndpoint.value = mine.endpoint_id; fillLiveVoices(); }
        if (mine.voice && [...liveVoiceChoice.options].some(o => o.value === mine.voice)) liveVoiceChoice.value = mine.voice;
        // Choosing GPT-Live in Settings > Models and voice > Speech and voice, beside its price, is the paid consent; a bot's own Realtime asks once.
        paid.checked = mode.source === 'voice' || consented();
      }
      // Voice: the bot's saved voice, else Kokoro when it is ready, else the device voice (callDefaults.js pickVoice).
      neural.use(pickVoice(agent, neural.saved(), neural.catalog()));
      // Conversation model: last used for this bot if it still exists, else the bot's own connection, else the quickest that costs nothing (a key only alone).
      endpoints = asList(choices); let savedConversation = {}; try { savedConversation = JSON.parse(localStorage.getItem(conversationKey) || '{}'); } catch {}
      const picked = pickConversation(endpoints, savedConversation, agent);
      conversation.replaceChildren(el('option', { value: '', text: botPicks() ? room ? 'A model on every list' : `${agent.name} picks from its own models` : 'Choose a connection' }), ...endpoints.map(e => el('option', { value: e.id, text: conversationLabel(e, picked) })));
      conversation.value = picked?.endpoint || ''; conversationModel.value = picked?.model || '';
      conversationModel.placeholder = versionHint();
      loadConversationModels();
      await loadPendingSummaries();
      if (disposed || epoch !== token || active || !dialog.open) return false;
      start.textContent = 'Start call'; speech = nextSpeech; voices = available.filter(item => item.localService === true);
      let saved = ''; try { saved = localStorage.getItem(voiceKey) || ''; } catch {}
      voice.replaceChildren(...voices.map(item => el('option', { value: item.name, text: `${item.name} (${item.lang})` })));
      voice.value = voices.some(item => item.name === saved) ? saved : resolveVoice(voices)?.name || '';
      voice.disabled = !voices.length;
      // Speech recognition: a model already on this device, else the call default (downloaded once when the call starts).
      let savedModel = model.value; try { savedModel ||= localStorage.getItem(modelKey) || ''; } catch {}
      model.replaceChildren(...(speech.models || []).map(item => el('option', { value: item.name, text: `${item.label} (${item.size_mb} MB${item.downloaded ? ', ready' : ', download needed'})` })));
      model.value = pickSpeechModel(speech, savedModel)?.name || speech.call_model || 'small.en';
      inputMode.value = (() => { try { return localStorage.getItem(modeKey) === 'hold' ? 'hold' : 'automatic'; } catch { return 'automatic'; } })();
      modelBox.hidden = !speech.engine_available;
      runtimeSetup.hidden = !speech.acceleration?.supported;
      runtimeStatus.textContent = speech.acceleration?.configured ? 'Runtime registered. GPU availability is checked when the call starts.' : 'No GPU runtime configured. CPU recognition is available.';
      neural.sync(); syncModel();
      return true;
    } catch (problem) {
      if (disposed || token !== epoch) return false;
      readiness.textContent = 'Speech could not load.';
      start.textContent = 'Retry'; start.disabled = false;
      block('The call could not get ready. Check that Kairos is running, then try again.', 'Try again', async () => { blocker.hidden = true; setState('preparing', `Calling ${agent.name}...`); if (await loadSetup()) autoStart(); }, 'not-answering');
      return false;
    }
  }
  function syncModel() {
    const cloud=isCloud();
    const privacy=dialog.querySelector('.agent-call-privacy');
    const free=realtimeChoice()?.free_tier;
    freeVoice.hidden=!(callMode.value==='realtime'&&!liveEndpoint.value);
    consentText.textContent=free?'Use realtime voice for this call. Audio is sent to Google on your free Gemini key: no charge within Google\'s free-tier limits, and Google may use it to improve its products.':realtimeChoice()?.provider==='openai_live'?'Use GPT-Live for this call. Audio is sent to OpenAI on your key: about $0.05 a minute, billed per second, and the work it hands to this agent is billed by the agent\'s own model.':'Use realtime voice for this call. Audio is sent to the provider you chose and billed to your API account.';
    if(privacy)privacy.textContent=callMode.value==='realtime'&&free?'Realtime voice sends your audio, through Kairos, to Google on your free Gemini key. Real work still goes to this agent. A summary and the transcript are saved in chat afterwards.':callMode.value==='realtime'?'Realtime voice sends your audio, through Kairos, to the provider you chose and incurs API charges on your key. Real work still goes to this agent. A summary and the transcript are saved in chat afterwards.':`Recognition stays on this device. Dialogue goes to your selected conversation model. A summary and the transcript are saved in ${savedIn} afterwards.`;
    neural.node.hidden=cloud;preview.hidden=cloud;
    inputMode.closest('label').hidden=cloud;acceleration.closest('label').hidden=cloud;
    modelBox.hidden=cloud||!speech?.engine_available;runtimeSetup.hidden=cloud||!speech?.acceleration?.supported;
    voice.closest('label').hidden=cloud||neural.selection().provider!=='device';
    const chosen = speech?.models?.find(item => item.name === model.value);
    download.hidden = !!chosen?.downloaded || !speech?.engine_available;
    download.disabled = !chosen;
    start.disabled = true;
    if(cloud){
      download.hidden=true;
      start.disabled=!liveEndpoint.value||!paid.checked||noModel();
      readiness.textContent=!liveEndpoint.value?'Add an API connection with a key for OpenAI, xAI or Google in Settings > Models and voice > Models and connections (mark it for realtime voice if its address is custom). An OpenAI key offers both OpenAI Realtime and GPT-Live.':noModel()&&!conversation.value?'Choose a conversation model below for post-call summaries.':'Realtime voice uses its own recognition and voice. Your selected conversation model generates the summary.';return;
    }
    if (!isCallRecordingSupported()) readiness.textContent = 'Calls need microphone access and AudioWorklet support. Use the Kairos desktop app or an up-to-date secure browser.';
    else if (!speech?.engine_available) readiness.textContent = 'Speech recognition is unavailable in this build. Install the latest Kairos runtime to enable calls.';
    else if (!chosen?.downloaded) readiness.textContent = 'This speech model is not on this device yet. Download it below, or press Call and it downloads once.';
    else if (noModel()) readiness.textContent=modelRefusal||'Choose a conversation connection and its model version. Add connections in Settings > Models and voice > Models and connections.';
    else if (!neural.ready()) readiness.textContent='Connect a local voice server and choose an installed engine and profile.';
    else if (neural.selection().provider==='device' && (!isSpeechOutputSupported() || !voices.length)) readiness.textContent = 'No device voice is available. Add a voice in your operating system Speech settings, then reopen calls.';
    else { readiness.textContent = `${chosen.label} recognition selected. ${chosen.description || 'Ready on this device.'}`; start.disabled = false; }
  }
  model.onchange = () => { try { localStorage.setItem(modelKey, model.value); } catch {} syncModel(); };
  async function downloadModel() {
    if (download.disabled || !model.value || !dialog.open) return;
    const name = model.value, token = epoch;
    download.disabled = true; model.disabled = true; error.textContent = '';
    try {
      await api(`/api/speech/models/${encodeURIComponent(name)}/download`, { method: 'POST' });
      if (disposed || token !== epoch || !dialog.open) return;
      readiness.textContent = 'Downloading speech model...';
      const poll = async () => {
        try {
          const progress = await api(`/api/speech/models/${encodeURIComponent(name)}/progress`);
          if (disposed || epoch !== token || !dialog.open) return;
          if (progress.error) throw new Error('Speech model download failed. Try again.');
          if (progress.done) { refreshSpeechStatus(); model.disabled = false; await loadSetup(); return; }
          readiness.textContent = progress.total ? `Downloading speech model: ${Math.round(progress.completed / progress.total * 100)}%` : 'Downloading speech model...';
          downloadTimer = setTimeout(poll, 700);
        } catch (problem) { if (!disposed && token === epoch) { error.textContent = problem.message; download.disabled = false; model.disabled = false; } }
      };
      await poll();
    } catch (problem) { if (!disposed && token === epoch) { error.textContent = problem.message; download.disabled = false; model.disabled = false; } }
  }
  // Where the sound goes, for the voice timing's route (kept fresh at the start of each spoken turn, never blocks it).
  let outputRoute = 'unknown';
  const refreshRoute = () => { listOutputs().then(outs => { const hit = outs.find(o => o.id === chosenOutput()) || outs[0]; outputRoute = routeKind(hit?.label); }).catch(() => {}); };
  // The person talked over the voice: the clock starts at the stop request and ends when the speaker has drained, then
  // the pair is sent as its own timing report for that turn (interruption_to_silence_ms).
  function traceInterruption() {
    const trace = currentTrace || voiceTrace.last;
    if (!trace || !voiceTrace.markInterruption(trace)) return () => {};
    return () => {
      if (!voiceTrace.markDrained(trace)) return;
      const id = transport.lastRequestId, record = transport.record;
      if (id && record) api(`/api/agent-calls/${record.id}/timing`, { method: 'POST', toast: false, body: JSON.stringify({ request_id: id, trace: voiceTrace.clientMarks(trace), device: callDevice(), route: outputRoute }) }).catch(() => {});
    };
  }
  function stopPlayback() {
    const drained = state === 'speaking' ? traceInterruption() : null;
    clearTimeout(wordTimer); wordTimer = null; voiceLevel('--word', '0');
    // Change state first so the speaker's cancel callback cannot resume capture.
    if (state === 'speaking') state = 'paused';
    bargePending = null; delete dialog.dataset.bargePending;
    speaker.cancel();
    if (drained) requestAnimationFrame(() => drained());   // the next frame: the audio output has been told to stop
    if (readingTyped) { readingTyped = false; if (isCloud()) live.muteMicrophone(microphoneMuted); }
  }
  // The voice was switched off: also what is ready and has not begun to sound yet.
  function hushVoice() {
    const wasSpeaking = state === 'speaking';
    if (!wasSpeaking && !speaker.waiting?.()) return;
    stopPlayback(); if (wasSpeaking || !voiceBusy) listen();
  }
  // The device being heard went away mid-call: stop the voice now, before anything comes out of another speaker.
  function routeWentAway(kind = 'speaker') {
    if (!active || routePaused) return;
    routePaused = kind === 'headphones' ? 'headphones' : 'speaker';
    if (!assistantMuted) {
      assistantMuted = true;
      if (isCloud()) live.muteAssistant(true);
      hushVoice();
    }
    paintKeys(); transport.route('lost');
    status.textContent = `Your ${routePaused} ${routePaused === 'headphones' ? 'were' : 'was'} disconnected. Turn the voice on to hear ${agent.name} here.`;
    emitState();
  }
  const watchTheRoute = () => { stopRouteWatch?.(); routePaused = ''; stopRouteWatch = watchRoute({ onLost: routeWentAway }); };
  // Picking an output in the speaker menu is a deliberate choice too: the voice comes back on there (design chat, 2026-12-18).
  const outputChosen = () => { if (active && routePaused && assistantMuted) assistant.click(); };
  document.addEventListener('kairos:call-output-chosen', outputChosen);
  async function setMicrophoneMuted(value) {
    microphoneMuted = value;
    // The microphone stops here first; the server then records it (Voice §4), so a spoken turn still in flight is refused.
    if (active) transport.capture(value ? 'muted' : 'open');
    emitState();
    if(isCloud()){live.muteMicrophone(value);paintKeys();return;}
    paintKeys();
    if (value) { cancelHold(); partials.cancel(); recorder?.close(); recorder = null; speechActive = false; voiceLevel('--level', '0');
      // The voice may be holding for a sound this microphone just heard: nobody else would let it go on.
      if (bargePending) bargeCleared('muted'); else if (active) speaker.resume();
      if (state === 'listening') status.textContent = 'Microphone muted'; scheduleFlush(); }
    else if (active) {
      try { await openMicrophone(); if (state === 'listening') status.textContent = 'Listening...'; }
      catch (problem) { microphoneMuted = true; transport.capture('muted'); paintKeys(); error.textContent = problem.message; emitState(); }
    }
  }
  async function openMicrophone() {
    if (recorder || !active || microphoneMuted) return;
    const token = epoch;
    const next = createCallRecorder({
      mode: inputMode.value, bargeTune: BARGE_CALL,
      onLevel: level => { if (active && !microphoneMuted && state !== 'speaking') voiceLevel('--level', String(level)); },
      onChunk: pcm => { if (active && !microphoneMuted && epoch === token) partials.push(pcm); },
      // Smart Turn: at a short pause, ask whether the sentence is finished. No answer (not set up, slow) = today's silence wait.
      onPause: (id, pcm) => { turnEndpoint.ask(pcm).then(verdict => { if (verdict && active && epoch === token && recorder === next) next.verdict(id, verdict.complete); else if (turnEndpoint.off && recorder === next) next.setSmartTurn(false); }); },
      onBargeIn: () => { if (epoch === token) bargeHeld(); },
      // A pause that can be taken back: the user's voice just started over Kairos. A nod ("mm-hm") ends before it counts.
      onBargeDuck: () => { if (epoch === token && active && state === 'speaking') speaker.pause(); },
      onBargeClear: () => { if (epoch === token && !bargePending) speaker.resume(); },
      // Too short to hold the voice back for ("mm-hm", but also "no" and "stop"): the voice has already gone on, its words decide.
      onBargeShort: (blob, pcm) => {
        if (!active || microphoneMuted || epoch !== token || state !== 'speaking' || callMode.value !== 'local' || bargePending || audioQueue.length >= 3) return;
        const said = speaker.heard(), trace = voiceTrace.begin(performance.now());
        audioQueue.push({ blob, measured: {}, ended: performance.now(), revision, trace, pcm, session: null, during: true, asked: endsInQuestion(said), barge: { began: performance.now(), heard: said, short: true } }); processAudio();
      },
      onSpeechStart: () => { if (active && !microphoneMuted) { if (!utterance.during) utterance = { during: state === 'speaking' || state === 'thinking' || voiceBusy, asked: false }; partials.begin(); speechActive = true; tellSurface(); status.textContent = inputMode.value === 'hold' ? 'Recording your full sentence...' : voiceBusy ? 'Listening to your next sentence...' : 'Listening...'; } },
      onSegment: (blob, measured, pcm) => {
        speechActive = false; tellSurface();
        const spoke = utterance; utterance = { during: false, asked: false };   // whatever this utterance was said over, it is used up
        const session = partials.take();
        if (inputMode.value === 'hold') { holding = false; hold.setAttribute('aria-pressed', 'false'); hold.textContent = 'Hold to talk'; }
        if (!active || microphoneMuted || epoch !== token || !blob) session?.cancel();
        if (!active || microphoneMuted || epoch !== token) return;
        if (blob) {
          if (audioQueue.length >= 6) { setMicrophoneMuted(true); error.textContent = 'Speech is arriving faster than recognition can process it. The microphone is muted while the queued sentences finish.'; return; }
          if (measured.limit) error.textContent = 'The 60-second recording limit was reached. Hold again to continue.';
          utteranceEnded=performance.now()-(measured.endpoint_ms||0);
          const trace=voiceTrace.begin(utteranceEnded); voiceTrace.mark(trace,'endpoint');
          audioQueue.push({ blob, measured, ended:utteranceEnded, revision, trace, pcm, session, during: spoke.during, asked: spoke.asked, barge: bargePending }); processAudio();
        } else if (bargePending) bargeCleared('noise');
        scheduleFlush();
      },
      onError: problem => { cancelHold(); speechActive = false; microphoneMuted = true; paintKeys(); recorder = null; error.textContent = problem.message; if (state === 'listening') status.textContent = 'Microphone stopped'; scheduleFlush(); },
    });
    recorder = next;
    try { await next.start(); } catch (problem) { next.close(); if (recorder === next) recorder = null; throw problem; }
    if (!active || disposed || epoch !== token || microphoneMuted || recorder !== next) { next.close(); return; }
    if (inputMode.value === 'automatic' && speech?.turn_detect?.ready && !turnEndpoint.off) next.setSmartTurn(true);
    applyMicrophone();
  }
  // Sound held over Kairos speaking (the worklet decided; see speechSegments.js for the thresholds). The voice is already
  // paused (onBargeDuck) and stays paused; the worklet keeps recording what was said as a normal utterance. Nothing is
  // cancelled until its words are known (bargeConfirm.js): a cough, a door or Kairos's own voice heard back used to stop
  // the reply for good.
  function bargeHeld() {
    if (!active || state !== 'speaking' || callMode.value !== 'local' || bargePending) return;
    const heardNow = speaker.heard();
    bargePending = { began: performance.now(), heard: heardNow };
    utterance = { during: true, asked: endsInQuestion(heardNow) };
    speaker.pause(); dialog.dataset.bargePending = 'true';
  }
  // Real words: stop the speech now. The speaker's cancel aborts every queued and prefetched sentence and the server
  // marks the reply as cut off where the person stopped hearing it.
  function bargeIn(barge) {
    if (barge.short && !bargePending && state === 'speaking') { bargePending = barge; barge.heard = speaker.heard(); }   // it spoke on meanwhile
    if (!active || bargePending !== barge) return false;
    bargePending = null; delete dialog.dataset.bargePending;
    bargeIns++; dialog.dataset.bargeIns = String(bargeIns);
    transport.interrupt(true, barge.heard); voiceBusy = false; revision++; texts = []; deferredReply = null;
    for (const queued of audioQueue) queued.revision = revision;   // what was said after it is still the person's turn
    stopPlayback(); listen();
    dialog.dataset.bargeStopMs = String(Math.round(performance.now() - barge.began));
    return true;
  }
  // Not words (noise, a nod, Kairos's own voice): the voice carries on where it paused and the watch starts again.
  function bargeCleared(why, barge = bargePending) {
    if (why === 'echo' || why === 'noise') recorder?.bargeHarder(why === 'echo');
    if (barge?.short) { dialog.dataset.lastBarge = why; return; }   // nothing was held back for it
    if (!barge || bargePending !== barge) return;
    bargePending = null; delete dialog.dataset.bargePending;
    if (why !== 'nod' && why !== 'muted') falseBarges++; dialog.dataset.falseBarges = String(falseBarges); dialog.dataset.lastBarge = why;
    checkDuplex();
    if (active && state === 'speaking') { speaker.resume(); applyMicrophone(state, true); }
  }
  function listen() {
    if (!active) return;
    setState('listening', microphoneMuted ? 'Microphone muted' : inputMode.value === 'hold' ? 'Ready. Hold to talk.' : 'Listening...');
  }
  function drawTiming() {
    if (recognitionTiming.engine) showEngine(recognitionTiming);
    const parts = [];
    if (recognitionTiming.endpoint_ms != null) parts.push(`Pause ${recognitionTiming.endpoint_ms} ms`);
    if(response?.end_to_audio_ms!=null)parts.push(`First audio ${response.end_to_audio_ms} ms after speech`);
    if(response?.first_output_ms!=null)parts.push(`First text ${response.first_output_ms} ms`);
    if (recognitionTiming.upload_ms != null) parts.push(`Recognition ${recognitionTiming.upload_ms} ms${recognitionTiming.partial ? ` (rolling: ${recognitionTiming.partial})` : ''}`);
    if (response?.reply_ms != null) parts.push(`Agent ${(response.reply_ms/1000).toFixed(1)} s`);
    if (response?.playback_ms != null) parts.push(`Voice ${response.playback_ms} ms`);
    const stages = voiceTrace.format(response?.trace);
    timing.textContent = parts.join(' / ') + (stages ? ` | ${stages}` : '');
    dialog.dataset.callTimings = JSON.stringify({ ...recognitionTiming, ...(response || {}), trace: response?.trace ? voiceTrace.offsets(response.trace) : undefined });
  }
  function showEngine(info) {
    engineStatus.textContent = `${model.value === 'small.en' ? 'Small' : model.value} / ${info.engine === 'cuda' ? 'GPU accelerated' : 'CPU recognition'}${info.fallback ? `. ${info.fallback}` : ''}`;
  }
  // Called from every event that can make a flush possible (an utterance ending, a transcript arriving, speech or a
  // reply finishing, finished work). It runs at the end of the current event instead of on a 180 ms poll; flushText
  // itself does not re-arm, so each of those events is the trigger.
  function scheduleFlush() {
    if (!active || flushQueued) return;
    flushQueued = true;
    queueMicrotask(() => { flushQueued = false; flushText(); });
  }
  // Final transcript of one finished utterance: the rolling session's text when it has one (nothing to send, or only the
  // tail), otherwise, or if anything about that goes wrong, the whole clip exactly as before.
  async function recognize(item, signal, onTiming) {
    const options = { pcm: true, model: model.value, backend: acceleration.value, signal, onTiming };
    if (item.session && item.pcm) {
      try {
        const rolled = await item.session.finalize(item.pcm, wav => transcribeBlob(wav, options), item.measured?.voice_end);
        if (rolled) { item.rolled = rolled.mode; return rolled.text; }
      } catch (problem) { if (problem.name === 'AbortError') throw problem; }
    }
    return transcribeBlob(item.blob, options);
  }
  async function processAudio() {
    if (transcribing || !active) return;
    transcribing = true; const callToken = epoch;
    try {
      while (active && epoch === callToken && audioQueue.length) {
        const item = audioQueue.shift(), mine = item.revision;
        if (mine !== revision) continue;
        if (!voiceBusy && !item.barge) setState('transcribing', 'Transcribing. You can keep speaking...');
        const started = performance.now(); pending = new AbortController(); reading = item;
        try {
          voiceTrace.mark(item.trace, 'upload_sent');
          const text = await recognize(item, pending.signal, value => { recognitionTiming = { ...value }; });
          if (!active || epoch !== callToken || revision !== mine) continue;
          voiceTrace.mark(item.trace, 'transcript_back');
          recognitionTiming = { ...recognitionTiming, ...item.measured, upload_ms: Math.round(performance.now()-started), capture_queue_ms: Math.round(started-item.ended), partial: item.rolled || undefined };
          drawTiming();
          // Said over Kairos's voice while it waits paused: words interrupt, anything else lets it carry on.
          if (item.barge) {
            const verdict = bargeVerdict(text, { asked: item.asked, spoken: item.barge.heard, names: [agent.name, 'Kairos'], short: !!item.barge.short });
            if (verdict !== 'turn') { if (verdict === 'nod') { backchannels++; dialog.dataset.backchannels = String(backchannels); } if (text.trim()) heard.textContent = `Heard (not a turn): ${text.trim()}`; bargeCleared(verdict, item.barge); continue; }
            bargeIn(item.barge);   // (already stopped some other way, the words are still the person's turn)
          }
          // A nod over Kairos's voice ("mm-hm", "yeah") is not a turn: nothing is sent, nothing interrupts.
          else if (text.trim() && item.during && isBackchannel(text.trim(), item.asked)) { backchannels++; dialog.dataset.backchannels = String(backchannels); heard.textContent = `Heard (not a turn): ${text.trim()}`; continue; }
          if (text.trim()) {
            texts.push(text.trim()); spokenAt = item.ended; overVoice = !!item.barge; turnTrace = item.trace; heard.textContent = `Heard: ${text.trim()}`;
            if (state === 'speaking') { stopPlayback(); listen(); }
          }
        } catch (problem) { if (item.barge) bargeCleared('failed', item.barge); if (active && epoch === callToken && mine === revision && problem.name !== 'AbortError') error.textContent = problem.message; }
      }
    } finally {
      transcribing = false; reading = null;
      if (active && epoch === callToken) { if (!voiceBusy && !speechActive && state !== 'speaking') listen(); scheduleFlush(); }
      else if (active && audioQueue.length) processAudio();
    }
  }
  async function flushText() {
    if (!active || disposed) return;
    if (!texts.length && !workUpdates.length && !deferredReply && !transcribing && !audioQueue.length) return;
    if (speechActive || transcribing || audioQueue.length || dispatching || voiceBusy || state==='speaking') return;
    // The last answer is ready but has not begun to sound: finished work waits for it, or nobody would hear the answer.
    if (!texts.length && speaker.waiting?.()) return;
    if (!texts.length && !workUpdates.length) {
      if (deferredReply) { const text = deferredReply; deferredReply = null; say(text); }
      return;
    }
    // Stopped in the middle of a sentence: the person is thinking. What they say next joins it; if nothing comes, it goes as it is.
    // Over the voice a sound counts as finished sooner than a turn does (OVER_VOICE_SILENCE_MS): the rest of that wait is kept here.
    const pause = !texts.length || typedTurn || inputMode.value !== 'automatic' ? 0 : leavesOpen(texts.at(-1)) ? OPEN_WAIT_MS : overVoice ? 700 : 0;
    const thinking = pause && spokenAt + pause - performance.now();
    clearTimeout(openTimer);
    if (thinking > 0) { openTimer = setTimeout(scheduleFlush, thinking); return; }
    const text = texts.join(' '), workId=text?null:workUpdates.shift(); texts = []; deferredReply = null;
    currentTrace = (text && turnTrace) || voiceTrace.begin(); turnTrace = null; voiceTrace.mark(currentTrace, 'turn_started');
    const token = epoch, mine = revision; dispatching = true;
    try {
      speaking = null;
      setState('thinking', `${room ? 'The room' : agent.name} is thinking. You can keep speaking...`);
      response = { submitted: performance.now(), trace: currentTrace };
      voiceBusy=true; speaker.reset();
      let output='', deferred=false, told=[]; const thisTurn=++replyTurn;
      // A sound too short to stop the voice (its words are being looked at) is not the person talking on.
      const hold = () => {
        const waiting = audioQueue.filter(item => !item.barge?.short), last = waiting.at(-1) || (reading && !reading.barge?.short ? reading : null);
        if (bargePending || !(speechActive || texts.length || last)) return;
        // Already sounding: it waits like for any voice over it, and goes on from there if that was only a nod.
        if (state === 'speaking' && !texts.length && !deferred) { bargeHeld(); if (bargePending) { if (!speechActive) last.barge = bargePending; return; } }
        if (!deferred) told = speaker.heard();
        deferred = true; stopPlayback();
      };
      const consume = event => {
        if(!active||epoch!==token||revision!==mine)return;
        if(event.type==='error')throw new Error(event.message);
        if(event.type==='speaker') { speaking = { id: event.id, name: event.name }; dialog.dataset.speaker = event.id; setState('thinking', `${event.name} is answering...`); return; }
        if(event.type==='text') {
          output+=event.delta; heard.textContent=`${who()}: ${output}`; surface?.reply?.(output,{turn:thisTurn,result:!!event.work_result});
          if(event.first_output_ms!=null)response.first_output_ms=event.first_output_ms;
          voiceTrace.mark(currentTrace, 'first_token');
          // If the caller is already continuing, retain the reply until the
          // next utterance can be considered instead of talking over them.
          hold();
          if(!assistantMuted&&!deferred&&!event.planned)speaker.feed(event.delta);
        }
        if(event.type==='speech') { hold(); if(!assistantMuted&&!deferred)speaker.say(event.text,{offer:!!event.offer,pace:event.pace||null}); return; }
        if(event.type==='job') { transport.refresh(); return; }   // what was started shows at once, not at the next look at the record
        if(event.type==='notice') { error.textContent=String(event.message||''); return; }
        if(event.type==='done') { response.reply_ms=event.reply_ms; drawTiming(); }
      };
      if (screenShare?.isOn() && !workId) {
        await screenShare.beforeTurn();
        if (!active || epoch !== token || revision !== mine) return;   // hung up while the picture was taken: nothing goes into the next call
      }
      if(workId==='ring-opening')await transport.opening(consume);else if(workId)await transport.update(workId,consume);else { const typed = typedTurn; typedTurn = false; await transport.turn(text,consume,{typed,planned:plans()}); }
      if (!active || epoch !== token || revision !== mine) return;
      voiceBusy=false;
      if(deferred){deferredReply=unheardPart(output,told);listen();}
      else if(!assistantMuted)speaker.finish();else listen();

    } catch (problem) {
      if (active && epoch === token && revision === mine) {
        if(problem.name!=='AbortError')error.textContent=problem.message; voiceBusy=false; stopPlayback();listen();
      }
    } finally { dispatching = false;if(epoch===token&&revision===mine){voiceBusy=false;}scheduleFlush(); }
  }
  function say(text) {
    if (!active || assistantMuted || !text?.trim()) { listen(); return; }
    currentTrace = null;
    setState('speaking', `${who()} is speaking...`);
    try { speaker.reset(); speaker.feed(text); speaker.finish(); }
    catch { stopPlayback(); error.textContent = 'Voice playback failed. Check the selected device voice.'; listen(); }
  }
  // Start call in Call settings: exactly what the form shows (it asks for a download or a voice instead of choosing one).
  setup.addEventListener('submit', async event => {
    event.preventDefault(); if (active || starting) return;
    if (notice.textContent.startsWith('Call ended.')) say1('');
    if (callMode.value==='local' && (!speech?.models?.some(item => item.name === model.value && item.downloaded) || !neural.ready() || (neural.selection().provider==='device'&&!voices.length))) { start.textContent = 'Start call'; await loadSetup(); return; }
    await beginCall();
  });
  async function beginCall() {
    if (active || starting) return;
    if (ongoingCall?.isActive()) { ongoingCall.restore(); return; }
    starting = true; settingsToggle.disabled = true; start.disabled = true; error.textContent = ''; blocker.hidden = true;
    const token = ++epoch;
    workUpdates=[];announcedWork=new Set();
    try {
      if (callMode.value==='local'&&!isCallRecordingSupported()) throw new Error('Microphone access is unavailable. Check your device permissions.');
      if(isCloud()&&(!navigator.mediaDevices?.getUserMedia||!window.AudioWorkletNode))throw new Error('Realtime voice requires a secure browser with microphone access and AudioWorklet.');
      await prepareAudio();
      if (disposed || epoch !== token || !dialog.open) return;
      stopPlayback();
      await transport.start(agent,conversation.value,conversationModel.value.trim(),ringOpening,isCloud());
      if(disposed||epoch!==token||!dialog.open){transport.end();return;}
      voiceTrace.reset(); partials.reset(); turnTrace = currentTrace = null; bargeIns = 0; backchannels = 0; falseBarges = 0; bargePending = null; utterance = { during: false, asked: false }; delete dialog.dataset.bargeIns; delete dialog.dataset.backchannels;
      setState('preparing','Preparing the conversation model...');
      // The model, the recognizer and the voice load side by side while it rings.
      const hearingReady = isCloud() ? null : api('/api/speech/prepare', { method: 'POST', body: JSON.stringify({ model: model.value, backend: acceleration.value }) });
      hearingReady?.catch(() => {});   // read below; a refused model comes first
      await api(`/api/agent-calls/${transport.record.id}/prepare`,{method:'POST',toast:false});
      if(disposed||epoch!==token||!dialog.open){transport.end();return;}
      if(isCloud()){
        setState('preparing','Connecting realtime voice...');active=true;microphoneMuted=false;assistantMuted=false;watchTheRoute();
        await live.start(transport.record.id,liveEndpoint.value,liveVoiceChoice.value,paid.checked);
        if(!active||epoch!==token){live.stop();transport.end();return;}
        transport.refresh();
      } else {
      setState('preparing', 'Preparing the selected speech model...');
      const ready = await hearingReady;
      if (disposed || epoch !== token || !dialog.open) return;
      recognitionTiming = { prepare_ms: ready.prepare_ms }; drawTiming();
      showEngine(ready);
      if (ready.engine !== 'cuda') partials.disable('cpu'); dialog.dataset.partials = partials.state.disabled || 'on';
      active = true; microphoneMuted = false; assistantMuted = false; watchTheRoute();
      if (surface?.chatSeen) { unread = false; unreadBase = undefined; checkUnread(); clearInterval(unreadTimer); unreadTimer = setInterval(checkUnread, UNREAD_POLL_MS); }
      dialog.dataset.inputMode = inputMode.value;
      paintKeys();
      await openMicrophone();
      if (!active || epoch !== token) return;
      }
      firstAudioPending = true; callStartedAt = performance.now(); endWhenQuiet = false;
      if (!room) { typedUndo?.(); typedUndo = registerTyped(controller.sessionId(), async text => { if (!active || !transport.record) return false; const sent = await api(`/api/agent-calls/${transport.record.id}/typed`, { method: 'POST', toast: false, body: JSON.stringify({ text }) }); return sent?.ok === true; }); }
      showSettings(false); openSheet(false); settingsToggle.textContent = 'End call and change settings'; duplexFellBack = false; hold.hidden = holdHint.hidden = isCloud()||inputMode.value !== 'hold'; button.classList.add('is-call-active'); if (!isCloud() && inputMode.value === 'automatic') setTimeout(() => checkDuplex(false), 0); startedAt = lastActivity = Date.now(); ongoingCall = { isActive: () => active, restore, hangup, botName: agent.name, sessionId: () => controller.sessionId?.() || '' }; listen();
      if (ringOpening && callMode.value === 'local') { ringOpening = null; workUpdates.push('ring-opening'); scheduleFlush(); }
      timer = setInterval(() => { const seconds = Math.floor((Date.now() - startedAt) / 1000); clock.textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`; drawRealtimeCost(seconds); if (Date.now() - lastActivity > livePrefs.idle_minutes * 60000 && !voiceBusy && !speechActive) hangup(); }, 1000);
    } catch (problem) {
      if (epoch === token) {
        active = false; live.stop();transport.end();recorder?.close(); recorder = null; paintKeys(); emitState();
        // Audio waits for a tap (a ring answered from a notification, a phone): one big key starts it.
        if (problem?.name === 'AudioLocked') { showGate(); return; }
        // One plain sentence and the button that fixes it. A refused microphone is the common one.
        if (['NotAllowedError','SecurityError'].includes(problem?.name)) block('Kairos needs your microphone for calls. Allow it, then try again.', 'Allow microphone', () => { blocker.hidden = true; autoStart(); }, 'mic-blocked');
        else if (problem?.name === 'NotFoundError') block('No microphone was found. Plug one in, then try again.', 'Try again', () => { blocker.hidden = true; autoStart(); }, 'no-mic');
        else { block(problem?.message || 'The call could not start.', 'Try again', () => { blocker.hidden = true; autoStart(); }); }
        setState('setup','Call could not start');
      }
    }
    // Only this attempt's own end clears `starting`: hang-up already cleared it, and a newer attempt owns it now.
    finally { if (token === epoch) { starting = false; start.disabled = false; settingsToggle.disabled = false; } }
  }
  function hangup(options) {
    const keepOpen = options?.keepOpen === true; dropped = active && options?.dropped === true;
    active = false; epoch++; revision++; audioQueue = []; texts = []; workUpdates=[];deferredReply = null; flushQueued = false; clearInterval(timer); timer = null; clearTimeout(downloadTimer); downloadTimer = null;
    cancelHold(); partials.cancel(); recorder?.close(); recorder = null; speechActive = false; pending?.abort(); pending = null; stopPlayback();
    // End releases everything here first (the microphone and voice above, the route watch, timers), whatever the server
    // answers: transport.end() is sent after and never awaited (2.4.0 Voice §4).
    stopRouteWatch?.(); stopRouteWatch = null; routePaused = '';
    screenShare?.stop({ tell: false }); live.stop();transport.end();voiceBusy=false;paid.checked=false;
    showSettings(false); openSheet(false); clearLines(); clock.textContent = '00:00'; model.disabled = false; unread = false; unreadBase = undefined; clearInterval(unreadTimer); unreadTimer = null;
    response = null; recognitionTiming = {}; timing.textContent = ''; heard.textContent = ''; latencyLine.textContent = ''; latencyLine.hidden = true;
    endWhenQuiet = false; firstAudioPending = false; typedUndo?.(); typedUndo = null;
    // A start still waiting (on audio, the server or the microphone) is abandoned, never left holding `starting`: the next
    // Call in this page load starts clean (2026-11-11: a ring answer that waited on locked audio blocked every later call
    // until a refresh). The voice's context is dropped unless it is running, so the next tap makes a fresh one.
    starting = false; start.disabled = false; settingsToggle.disabled = false; autoRun++; hideGate();
    ring = null; ringOpening = null; ringNote.hidden = true; ringNote.textContent = '';
    localSpeaker.release();
    engineStatus.textContent = ''; hold.hidden = holdHint.hidden = true;
    setState('setup', 'Ready when you are'); if (!keepOpen) dialog.close(); button.classList.remove('is-call-active');
    revealed = false; hearing = ''; typedTurn = false; dialog.classList.remove('is-headless'); need = null; needFix = null; builtInOnce = false;
    minimized = false; ongoingCall = null; speaking = null; delete dialog.dataset.speaker; callBar?.destroy(); callBar = null; emitState();
    if (detached) cleanup();
  }
  dialog.addEventListener('cancel', event => { event.preventDefault(); if (!sheet.hidden) { openSheet(false); moreToggle.focus(); return; } hangup(); });
  async function loadPendingSummaries() {
    const parent=controller.sessionId();if(!parent)return;
    const records=await api(`/api/agent-calls/pending/${parent}`);
    summaryStatus.replaceChildren(...records.map(record=>el('div',{},[el('span',{text:record.summary_state==='failed'?'Call summary needs retry.':'Call summary is being saved.'}),el('button',{type:'button',class:'btn quiet',text:'Retry summary',onclick:async()=>{await api(`/api/agent-calls/${record.id}/summary`,{method:'POST'});watchSummary(record.id);}})])));
    for(const record of records)if(record.summary_state==='pending')watchSummary(record.id);
  }
  function watchSummary(id,attempt=0) {
    if(disposed||attempt>90)return;
    setTimeout(async()=>{if(disposed)return;try{const record=await api(`/api/agent-calls/${id}`);if(record.summary_state==='saved'){await controller.summarySaved(record);summaryStatus.textContent='Call summary saved in chat.';}else if(record.summary_state==='pending')watchSummary(id,attempt+1);else await loadPendingSummaries();}catch{}},2000);
  }
  const settingsChanged = event => { livePrefs = event.detail; };
  const botSaved = event => { if (event.detail?.agentId === agent.id && event.detail.agent) Object.assign(agent, event.detail.agent); };
  const typedReply = async event => {
    if (room || !active || assistantMuted || !livePrefs.read_typed || event.detail.agentId !== agent.id || voiceBusy || state === 'speaking') return;
    const mine = epoch;
    try {
      const prepared = await api('/api/bot-voice/speak/prepare', { method: 'POST', toast: false, body: JSON.stringify({ text: event.detail.text.slice(0, 100000), voice_id: null }) });
      if (!active || epoch !== mine || assistantMuted || voiceBusy || state === 'speaking' || !livePrefs.read_typed || prepared.withheld) return;
      const text = prepared.blocks.slice(0, 3).join(' ') + (prepared.blocks.length > 3 ? ' The full answer is in the chat.' : '');
      if (!text) return;
      readingTyped = true; if (isCloud()) live.muteMicrophone(true); say(text);
    } catch { if (active && epoch === mine) error.textContent = 'Typed reply speech could not load. The reply is in chat.'; }
  };
  document.addEventListener('kairos:bots-live-settings', settingsChanged);
  document.addEventListener('kairos:bots-typed-reply', typedReply);
  document.addEventListener('kairos:bots-saved', botSaved);
  function cleanup() { if (disposed) return; disposed = true; document.removeEventListener('kairos:call-output-chosen', outputChosen); transport.dispose(); localSpeaker.dispose(); deviceSpeaker.cancel(); callBar?.destroy(); document.removeEventListener('kairos:bots-live-settings', settingsChanged); document.removeEventListener('kairos:bots-typed-reply', typedReply); document.removeEventListener('kairos:bots-saved', botSaved); document.removeEventListener('kairos:ring-answered', adoptRing); document.removeEventListener('kairos:bots-typed-reply', replied); clearInterval(unreadTimer); window.removeEventListener('blur', loseFocus); window.removeEventListener('offline', offline); window.removeEventListener('online', online); document.removeEventListener('visibilitychange', visibilityChanged); dialog.remove(); button.remove(); }
  // Leaving the conversation (another bot, another tab, another mode) keeps a live call going in its pill, which is on
  // every screen, so a microphone never runs without a visible way to mute or hang up. Hanging up there cleans up.
  // What the Chats call bar presses (chatCall.js): the same paths the call screen's own keys take.
  surfaceReady = true;
  const surfaceControls = {
    start: () => button.click(), hangup: () => hangup(), isActive: () => active, sessionId: () => controller.sessionId(), snapshot,
    toggleMic: () => active && setMicrophoneMuted(!microphoneMuted),
    toggleVoice: () => { if (active) assistant.click(); emitState(); },
    stop: () => { if (active && (state === 'speaking' || voiceBusy)) { interrupt(); stopResults(); } },
    // "Finish speaking" (Kip's call page): send what has been said now, instead of waiting for a pause. Nothing is sent when nothing is being said.
    screen: screenControls,
    finishSpeaking: () => { if (!active || microphoneMuted || !speechActive || !recorder) return false; recorder.finishNow(); return true; },
    // The call setup card's buttons (chatCallSetup.js). `retry` is the need's own fix (Try again, Continue, Start, Use
    // the built-in voice), run inside the press so it also unlocks the call's audio. `stopDownload` stops the download
    // on the server, which keeps what has arrived, and ends the attempt. Cancel is hangup(): a download carries on.
    setup: async action => {
      if (!need || active) return false;
      if (action === 'retry') { const fix = needFix; if (!fix) return false; primeAudio(true); error.textContent = ''; setState('preparing', `Calling ${agent.name}...`); fix(); return true; }
      if (action === 'skip') { clearNeed(); primeAudio(true); setState('preparing', `Calling ${agent.name}...`); autoStart(); return true; }
      if (action === 'stopDownload') {
        const name = need.kind === 'download' ? need.model : '';
        hangup();
        if (name) await api(`/api/speech/models/${encodeURIComponent(name)}/stop`, { method: 'POST', toast: false }).catch(() => null);
        return true;
      }
      return false;
    },
    // The microphone menu: the choice is kept on this device (voiceInput.js) and an open microphone is reopened on it.
    setMic: async id => {
      setInputDevice(id || '');
      if (!active || microphoneMuted || isCloud() || !recorder) return;
      cancelHold(); partials.cancel(); recorder.close(); recorder = null; speechActive = false; voiceLevel('--level', '0');
      try { await openMicrophone(); } catch (problem) { microphoneMuted = true; paintKeys(); error.textContent = problem.message; emitState(); }
    },
    // The bot's conversation came on screen, or is asked for from the small call window (kipCall.js).
    chatShown: () => { if (watched() && seenNow()) markUnread(false); checkUnread(); }, openChat: () => goChat(),
    // A line typed into the call bar: sent into the call like a spoken one, marked typed in the transcript.
    send: text => {
      const said = String(text || '').trim().slice(0, 2000);
      if (!active || !said || isCloud()) return false;
      if (state === 'speaking' || voiceBusy) interrupt();
      texts.push(said); typedTurn = true; scheduleFlush(); return true;
    },
  };
  return { button, minimize, restore, controls: surfaceControls, update() {}, dispose() {
    if (active) { detached = true; button.remove(); if (!minimized) minimize(); }
    else { hangup(); cleanup(); }
  } };
}
