// The call in a browser (2.4.0 Voice §4, Designs/Chats "The floating call", host feature call_browser_float):
//  - "Keep the call on top": the floating call moves into a Document Picture-in-Picture window, which stays above every
//    other tab and window, and comes back into the page when that window closes. Where the browser has no such window
//    the key is not offered.
//  - It opens by itself when you switch to another browser tab (the media-session "enter picture in picture" action,
//    which Chrome allows for a page with a live microphone), so the call is still in front of you.
//  - The tab's title is "● Call · 2:14" while a call is on, and goes back to the page's own title when it ends.
import { callFeature } from './callFeatures.js';

export const pad = n => String(n).padStart(2, '0');
// "2:14", "1:02:09". Pure.
export function clock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}
// The tab title while a call is on, or null when the page keeps its own. Pure.
export const tabTitle = ({ active = false, seconds = 0 } = {}) => (active ? `● Call · ${clock(seconds)}` : null);
export const pipSupported = (win = globalThis.window) => !!win?.documentPictureInPicture && typeof win.documentPictureInPicture.requestWindow === 'function';

// Keeps the tab title. `doc` is the document, `now()` the clock; call the returned object's set(state) with
// { active, startedAt } (the kairos:bots-call-state detail) and stop() to leave the title alone.
export function watchTabTitle({ doc = document, now = () => Date.now(), setTimer = setInterval, clearTimer = clearInterval } = {}) {
  let own = null, timer = null, state = { active: false, startedAt: 0 };
  const paint = () => {
    const title = tabTitle({ active: state.active, seconds: state.startedAt ? (now() - state.startedAt) / 1000 : 0 });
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
    stop() { clearTimer(timer); timer = null; state = { active: false, startedAt: 0 }; paint(); },
  };
}

// The picture-in-picture window around a mounted floating call. `float` is what mountCallFloat returns ({ root }), `host`
// where the root goes back to. Returns { open(), close(), isOpen() }. Never throws: a refusal (no user gesture) is just no.
export function pipFloat({ float, host = document.body, win = globalThis.window, size = { width: 360, height: 120 } } = {}) {
  let pip = null;
  const back = () => { if (float?.root && host && float.root.parentNode !== host) host.append(float.root); pip = null; };
  return {
    isOpen: () => !!pip,
    async open() {
      if (pip || !pipSupported(win) || !float?.root) return false;
      try {
        pip = await win.documentPictureInPicture.requestWindow(size);
        for (const sheet of win.document.querySelectorAll('link[rel="stylesheet"], style')) pip.document.head.append(sheet.cloneNode(true));
        pip.document.documentElement.dataset.appearance = win.document.documentElement.dataset.appearance || '';
        pip.document.body.append(float.root);
        pip.addEventListener('pagehide', back, { once: true });
        return true;
      } catch { pip = null; return false; }
    },
    close() { const old = pip; back(); try { old?.close(); } catch { /* already closed */ } },
  };
}

// Wires the three pieces for a floating call. Returns a remover.
export async function mountBrowserFloat({ float, win = window, doc = document, feature = () => callFeature('call_browser_float') } = {}) {
  if (!float || !await Promise.resolve(feature()).catch(() => false)) return () => {};
  const pip = pipFloat({ float, host: doc.body, win });
  const offs = [];
  if (pipSupported(win)) {
    const key = doc.createElement('button');
    key.type = 'button'; key.className = 'chat-call-icon chat-call-float-top'; key.title = key.ariaLabel = 'Keep the call on top';
    key.textContent = '⧉';
    key.addEventListener('click', () => (pip.isOpen() ? pip.close() : pip.open()));
    float.row?.append(key); offs.push(() => key.remove());
    try { win.navigator.mediaSession.setActionHandler('enterpictureinpicture', () => pip.open()); offs.push(() => win.navigator.mediaSession.setActionHandler('enterpictureinpicture', null)); } catch { /* not offered here */ }
    const hidden = () => { if (doc.visibilityState === 'hidden') pip.open(); };
    doc.addEventListener('visibilitychange', hidden); offs.push(() => doc.removeEventListener('visibilitychange', hidden));
  }
  offs.push(() => pip.close());
  return () => offs.splice(0).reverse().forEach(off => off());
}

// The page's one tab-title watcher.
let titles = null;
export function startTabTitle(doc = document) {
  if (titles) return titles;
  const watch = watchTabTitle({ doc });
  doc.addEventListener('kairos:bots-call-state', event => watch.set(event.detail));
  return (titles = watch);
}
