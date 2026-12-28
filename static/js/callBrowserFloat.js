// The call in a browser (2.4.0 Voice §4; Designs\Call setup\Call on top in a browser\spec.md, F87; host feature call_browser_float):
//  - "Keep the call on top": a button on the call bar, the floating call and a bot's call opens the browser's own small window
//    (Document Picture-in-Picture), which stays above every other tab and app. It shows what is said, a card that waits for
//    an answer, and the end of the call (callTopWindow.js draws it, callTopModel.js has its rules).
//  - It opens by itself when you switch tab (the media-session "enter picture in picture" action) where the browser offers
//    that and Call settings › Keep the call on top is on; that one closes when you come back. Closing it never ends the call.
//  - The tab's title is "● Call · 2:14" while a call is on, "● Needs you · 2:14" while a card waits, and then the page's own.
// What a browser can do is found by asking it (topAbility). The desktop app has its own floating call (electron/call-float.js):
// there, nothing here is offered or changed.
import { api, el } from './api.js';
import { callFeature } from './callFeatures.js';
import { callSetting, setCallSetting, callChoice, onCallSetting } from './callSettings.js';
import { CALL_ICONS } from './chatCallIcons.js';
import { drawTopWindow } from './callTopWindow.js';
import { tabTitle, topAbility, openSize, askQueue, askView, answerFailed, endView } from './callTopModel.js';

const FAILED_MS = 5000;
export const TOP_FAILED = 'The window did not open. Press again.';

// Keeps the tab title. `doc` is the document, `now()` the clock; call the returned object's set(state) with
// { active, startedAt } (the kairos:bots-call-state detail), ask(on) when a card starts or stops waiting, and stop() to
// leave the title alone.
export function watchTabTitle({ doc = document, now = () => Date.now(), setTimer = setInterval, clearTimer = clearInterval } = {}) {
  let own = null, timer = null, state = { active: false, startedAt: 0 }, asking = false;
  const paint = () => {
    const title = tabTitle({ active: state.active, seconds: state.startedAt ? (now() - state.startedAt) / 1000 : 0, asking });
    if (title) { if (own === null) own = doc.title; doc.title = title; }
    else if (own !== null) { doc.title = own; own = null; }
  };
  return {
    set(next) {
      state = { active: !!next?.active, startedAt: Number(next?.startedAt) || 0 };
      clearTimer(timer); timer = null;
      if (state.active) timer = setTimer(paint, 1000);
      paint();
    },
    ask(on) { if (asking !== !!on) { asking = !!on; paint(); } },
    stop() { clearTimer(timer); timer = null; state = { active: false, startedAt: 0 }; paint(); },
  };
}
// The page's one tab-title watcher.
let titles = null;
export function startTabTitle(doc = document) {
  if (titles) return titles;
  const watch = watchTabTitle({ doc });
  doc.addEventListener('kairos:bots-call-state', event => watch.set(event.detail));
  return (titles = watch);
}

// The small window looks as the page does, and follows it while it is open: the page's styles, and what the theme and the text
// size write on its root and body. Returns { ready, stop }: ready once the styles have loaded (or after a moment).
export function mirrorLook(from, to, { wait = 1500, timer = setTimeout } = {}) {
  const copies = new Map();
  const loading = [];
  const isStyle = node => node.localName === 'style' || (node.localName === 'link' && /\bstylesheet\b/i.test(node.rel || ''));
  const copy = node => {
    const made = node.cloneNode(true);
    if (node.localName === 'link') { made.href = node.href; loading.push(new Promise(resolve => { made.addEventListener('load', resolve); made.addEventListener('error', resolve); })); }   // the small window has no address of its own to read "/static" from
    copies.set(node, made); to.head.append(made);
  };
  for (const node of from.querySelectorAll('link[rel="stylesheet"], style')) copy(node);
  const attributes = (a, b) => {
    for (const { name } of [...b.attributes]) if (!a.hasAttribute(name)) b.removeAttribute(name);
    for (const { name, value } of [...a.attributes]) if (name !== 'id' && !name.startsWith('on')) b.setAttribute(name, value);
    b.classList.add('call-top-window');
  };
  const root = () => attributes(from.documentElement, to.documentElement), body = () => attributes(from.body, to.body);
  root(); body(); to.title = 'Kairos call';
  const Observer = from.defaultView?.MutationObserver || globalThis.MutationObserver;
  const watch = [];
  const observe = (node, options, fn) => { if (!Observer) return; const seen = new Observer(fn); seen.observe(node, options); watch.push(seen); };
  observe(from.documentElement, { attributes: true }, root); observe(from.body, { attributes: true }, body);
  observe(from.head, { childList: true, characterData: true, subtree: true }, () => {
    for (const [node, made] of copies) {
      if (!node.isConnected) { made.remove(); copies.delete(node); }
      else if (node.localName === 'style' && node.textContent !== made.textContent) made.textContent = node.textContent;
    }
    for (const node of from.head.children) if (isStyle(node) && !copies.has(node)) copy(node);
  });
  return { ready: Promise.race([Promise.all(loading), new Promise(resolve => timer(resolve, wait))]), stop() { for (const seen of watch) seen.disconnect(); } };
}

// The one call that is on, its small window and what waits in its chat. `source` (one lasting object for each call that can be
// on: chatCall.js, kipCall.js) says who it is: name(), face(size, state) or null, faceKey(), sessionId(), line(snap),
// toggleMic(), toggleVoice(), send(text), hangup(), goTo(), devices.
export function createTopCall({ win = window, doc = document, feature = callFeature, request = api, stream = () => import('./chatStream.js'),
  draw = drawTopWindow, mirror = mirrorLook, title = () => titles, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const ability = topAbility(win);
  let on = false, captionsOffered = false;      // the host features
  let call = null;                              // { source, snap, reply, heard, talked, ended }
  let top = null, opening = false;              // { win, auto, ui, look }
  let failedAt = 0, failTimer = null, armed = false, offStream = null, live = null;
  const queue = askQueue({ now });
  const listeners = new Set();
  const app = ability === 'app';
  const features = app ? Promise.resolve() : Promise.all(['call_browser_float', 'call_captions'].map(name => Promise.resolve(feature(name)).catch(() => false)))
    .then(([a, b]) => { on = !!a; captionsOffered = !!b; arm(); if (on && call) follow(); tell(); });
  const can = () => on && (ability === 'auto' || ability === 'hand');
  const active = () => !!call?.snap?.active;
  const captions = () => captionsOffered && callSetting('captions');

  function tell() {
    title()?.ask?.(on && active() && !!queue.first());
    top?.ui?.paint();
    for (const fn of [...listeners]) { try { fn(); } catch { /* one listener's trouble is its own */ } }
  }
  // Opening by itself when the person switches tab: only while a call is on and the setting is on.
  function arm() {
    const want = can() && ability === 'auto' && active() && callSetting('onTop');
    if (want === armed) return;
    try { win.navigator.mediaSession.setActionHandler('enterpictureinpicture', want ? details => { open({ auto: details?.enterPictureInPictureReason !== 'useraction' }); } : null); armed = want; } catch { armed = false; }
  }
  // What waits for an answer in the call's chat, from the same live turn the chat reads.
  function follow() {
    if (offStream || !on) return;
    const mine = {};
    offStream = () => { mine.over = true; mine.off?.(); offStream = null; };
    Promise.resolve(stream()).then(module => {
      if (mine.over) return;
      live = module;
      const see = (sessionId, entry) => { if (call && sessionId && sessionId === call.source.sessionId()) { queue.see(entry); tell(); } };
      mine.off = module.subscribeState(see);
      see(call?.source.sessionId(), module.getInFlight(call?.source.sessionId()));
    }).catch(() => {});
  }
  if (!app) {
    doc.addEventListener('kairos:permission-closed', event => { queue.drop(event.detail?.id); tell(); });
    // The window that opened by itself has done its work when the person is back.
    doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'visible' && top?.auto) close(); });
    onCallSetting(() => { arm(); tell(); });
  }

  const view = () => {
    const { source, snap = {}, reply = '', heard = [], ended = null } = call || {};
    return { snap, line: source?.line(snap) || {}, reply, heard, ended, ask: queue.first(), name: source?.name() || 'Kairos', captions: captions(), captionsOffered, size: callChoice('captionSize'),
      face: source?.face || null, faceKey: source?.faceKey?.() || '' };
  };
  async function answer(ask, choice) {
    const sessionId = call?.source.sessionId(), id = encodeURIComponent(ask.id), post = (path, body) => request(`/api/permissions/${id}/${path}`, { method: 'POST', toast: false, body: JSON.stringify(body) });
    // The same routes, and so the same gate, as the chat's card. A yes this window may not give is never sent.
    if (choice !== 'deny' && choice !== 'skip' && !ask.here) return { gone: false, line: 'Open the chat to check.' };
    try {
      if (ask.question) await post('respond', choice === 'skip' ? { skip: true } : { answers: { [ask.key]: choice.label } });
      else await post('answer', { choice: choice === 'allow' ? ask.allow : ask.deny });
    } catch (error) {
      const failed = answerFailed(error);
      if (failed.gone) { queue.drop(ask.id); setTimer(tell, 0); }
      return failed;
    }
    queue.drop(ask.id); live?.clearPermission?.(sessionId, ask.id);   // the chat's own card goes too
    setTimer(tell, 0);
    return { ok: true };
  }
  // To the call's chat: the tab comes forward first (a press in the small window may do that), then the chat, then the window goes.
  function goBack() { const source = call?.source; try { win.focus(); } catch { /* the browser said no: the chat still opens */ } source?.goTo(); close(); }
  const act = {
    toggleMic: () => call?.source.toggleMic(), toggleVoice: () => call?.source.toggleVoice(), hangup: () => call?.source.hangup(),
    send: text => { if (!call || call.source.send(text) === false) return false; call.talked = true; return true; },
    back: goBack, openChat: goBack, close: () => close(), setCaptions: value => setCallSetting('captions', value), answer,
    // The menus outlive a call when the next one begins in the same window: each press asks for the call that is on.
    devices: Object.fromEntries(['mics', 'speakers', 'chooseMic', 'chooseSpeaker', 'volume', 'setVolume'].map(name => [name, (...args) => call?.source.devices?.[name]?.(...args)])),
  };

  async function open({ auto = false } = {}) {
    if (top) return true;
    if (!can() || !call || opening) return false;
    opening = true;
    let small = null;
    try { small = await win.documentPictureInPicture.requestWindow(openSize(captions())); } catch { /* no press, or the browser said no */ } finally { opening = false; }
    if (!small) return false;
    if (!call) { try { small.close(); } catch { /* closed already */ } return false; }   // the call was over before it was there
    const look = mirror(doc, small.document), ui = draw({ win: small, view, act });
    top = { win: small, auto, ui, look };
    look.ready.then(() => { if (top?.win === small) ui.styled(); });
    small.addEventListener('pagehide', () => { if (top?.win === small) closed(); }, { once: true });
    failedAt = 0; tell();
    // The person came back before it was there. The browser may say "hidden" a moment after it opens the window, so not at once.
    if (auto) setTimer(() => { if (top?.win === small && doc.visibilityState === 'visible') close(); }, 1000);
    return true;
  }
  function closed() {
    const old = top; top = null;
    old?.ui.remove(); old?.look.stop();
    if (call?.ended) call = null;
    tell();
  }
  function close() { const old = top; if (!old) return; closed(); try { old.win.close(); } catch { /* closed already */ } }

  return {
    ability, features, open, close,
    // The setting's place in Call settings and in Settings › Speech and voice: 'auto', 'hand' or 'none' (callTopModel.js topRow
    // says each one's words), or null where there is no such row: the desktop app, or the feature off.
    setting: () => features.then(() => (on && !app ? ability : null)),
    isOpen: () => !!top, canOpen: can,
    // The button: opens it, or closes it. A press that opened nothing is said on the call bar's own line for a while.
    async toggle() {
      if (top) { close(); return true; }
      const opened = await open();
      if (!opened && active()) { failedAt = now(); clearTimer(failTimer); failTimer = setTimer(() => { failedAt = 0; tell(); }, FAILED_MS); tell(); }
      return opened;
    },
    failed: () => !!failedAt,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    // From the call that is on: its state, the reply being said, and the sentences of it that have begun.
    update(source, snap) {
      if (app) return;
      if (snap?.active) {
        if (call?.source !== source || call.ended) { offStream?.(); queue.clear(); call = { source, snap: null, reply: '', heard: [], talked: false, ended: null }; }
        const was = call.snap?.state;
        // Your next words, or the next turn: what was said before is over.
        if (snap.hearing || (snap.state === 'thinking' && was && was !== 'thinking')) { call.reply = ''; call.heard = []; }
        if (snap.hearing) call.talked = true;
        call.snap = snap;
        if (on) follow();
      } else {
        if (!call || call.source !== source || call.ended) return;
        const seconds = call.snap?.startedAt ? (now() - call.snap.startedAt) / 1000 : 0;
        offStream?.(); queue.clear(); failedAt = 0;
        call = top ? { ...call, snap: { ...call.snap, active: false }, ended: endView({ seconds, dropped: !!snap?.dropped, kept: call.talked }) } : null;
      }
      arm(); tell();
    },
    reply(source, text) { if (call?.source !== source || call.ended) return; call.reply = String(text || ''); if (call.reply.trim()) call.talked = true; top?.ui?.paint(); },
    said(source, heard) { if (call?.source !== source || call.ended) return; call.heard = heard || []; top?.ui?.paint(); },
    asking: () => { const first = queue.first(); return first ? askView(first) : null; },
    // For the checks: the window's own document.
    get window() { return top?.win || null; },
  };
}
let shared = null;
/** The page's one small call window. */
export const topCall = () => (shared ||= createTopCall());

// "Keep the call on top": the one button, on the call bar (with its tooltip), the floating call and a bot's call. It is there
// only where the browser has such a window, and lit while it is open. Returns { button, dispose }.
export function topButton({ cls = 'chat-call-icon', tip = false, top = topCall() } = {}) {
  const button = el('button', { type: 'button', class: `${cls} call-top-key`, 'aria-label': 'Keep the call on top', 'aria-pressed': 'false', hidden: true, onclick: () => { top.toggle(); } });
  button.innerHTML = CALL_ICONS.openTop;
  if (tip) button.append(el('span', { class: 'call-top-tip', role: 'tooltip', text: 'Keep the call on top while you use other tabs and apps' }));
  else button.title = 'Keep the call on top';
  const paint = () => { button.hidden = !top.canOpen(); button.setAttribute('aria-pressed', String(top.isOpen())); };
  const off = top.onChange(paint); paint();
  return { button, dispose() { off(); button.remove(); } };
}
// A browser on a phone hides its tabs: nothing to say about a tab's title there.
export const onPhone = (win = window) => !!win.matchMedia?.('(hover: none) and (pointer: coarse)')?.matches;
