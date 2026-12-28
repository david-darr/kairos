// Kip as the rest of the app sees it (Kip K2, 2026-12-04): one shared read of GET /api/front-desk/companion, so the
// sidebar row, the phone drawer and the chat header agree and the server is asked once, not once per piece.
// The read is repeated on a timer (paused while Settings is open), when a bot changes (jarvis:agents-changed) and when someone says Kip changed
// (kairos:kip-changed); every watcher is told only when the answer really differs.
import { api } from './api.js';
import { settingsOpen } from './settingsOpen.js';

const POLL_MS = 30000;
let value = null, loaded = false, unread = false, timer = 0, inflight = null, started = false;
const watchers = new Set();

export const companion = () => value;
export const kipBotId = () => value?.bot_id || '';
// What a line calls Kip: the name the person gave him, else "Kip" ("Your Kip" is his row's name, not a word for the middle of a sentence).
export const calledKip = (record = value) => (record?.named && record.display_name) || 'Kip';
export const kipLoaded = () => loaded;
// The last read failed (no connection, a fault): then `companion()` being null does not mean that there is no Kip.
export const kipUnread = () => unread;
const kipRecordThread = () => value?.main_thread_id || '';

function publish(next) {
  const before = JSON.stringify(value), after = JSON.stringify(next);
  loaded = true;
  if (before === after) return;
  value = next;
  for (const fn of [...watchers]) { try { fn(value); } catch (error) { console.error('Kip watcher failed', error); } }
  document.dispatchEvent(new CustomEvent('kairos:kip-updated', { detail: { companion: value } }));
}

// Ask the server now. A second ask while one is running shares it. No Kip (a 404, or not this account's) gives null; a failed read,
// or a server that is not ready yet (503), the last known answer (null the first time). Never an error toast.
export function refreshCompanion() {
  if (inflight) return inflight;
  inflight = api('/api/front-desk/companion', { toast: false, cache: 'no-store' })
    .then(next => { unread = false; publish(next && next.bot_id ? next : null); return value; })
    .catch(error => { const none = /^(403|404)\b/.test(String(error?.message || '')); unread = !none; if (none || !loaded) publish(none ? null : value); return value; })
    .finally(() => { inflight = null; });
  return inflight;
}

// Call `fn` with the companion now (if known) and after every change; returns the stop function.
export function onCompanion(fn) {
  watchers.add(fn);
  start();
  if (loaded) fn(value);
  return () => watchers.delete(fn);
}

function start() {
  if (started) return;
  started = true;
  // The timer pauses while Settings covers the app and catches up with one read when it closes, as settingsOpen.js
  // promises (2026-12-07: g7's idle check caught this read behind Settings). Reads a change asks for still go out.
  let missed = false;
  const again = () => {
    clearTimeout(timer); timer = setTimeout(again, POLL_MS);
    if (document.hidden) return;
    if (settingsOpen()) { missed = true; return; }
    refreshCompanion();
  };
  const soon = () => { refreshCompanion(); };
  document.addEventListener('kairos:settings-visibility', event => { if (!event.detail?.open && missed) { missed = false; if (!document.hidden) soon(); } });
  document.addEventListener('jarvis:agents-changed', soon);
  document.addEventListener('kairos:kip-changed', soon);
  document.addEventListener('kairos:frontdesk-finished', soon);
  document.addEventListener('kairos:bot-read', event => { if (!kipRecordThread() || event.detail?.sessionId === kipRecordThread()) soon(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) soon(); });
  refreshCompanion();
  timer = setTimeout(again, POLL_MS);
}

// Tests only: forget everything.
export function resetCompanionForTest() { value = null; loaded = false; unread = false; inflight = null; watchers.clear(); }

// A save from the picker or the panel hands over the new record at once, so no one waits for the next read.
export function setCompanion(next) { if (next && next.bot_id) publish(next); }
