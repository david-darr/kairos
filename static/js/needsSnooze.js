// "Not now" on a needs-you card (Home, and the sidebar's updates pill that reads the same items). It hides the
// card only: nothing is answered, filed or marked read, and the Bots Inbox still lists the item.
//
// 2026-11-17: it used to live in a Map and was lost on every reload. It is kept in localStorage now, under one key
// named by the account (initNeedsSnooze) and removed with the rest when an account is left (accountSwitcher.leaveAccount). Storage can be blocked or full: every access is wrapped, and the in-memory copy still works.
//
// A set-aside is that one thing, by the item's key, its kind, what it asks (action) and what it says (detail): a
// chat's "finished" card does not hide the same chat's later approval request.
export const KEY = 'kairos.notNow.v1';   // + ':' + the account's username: another account never reads these ids
let account = 'local';
export const storageKey = () => `${KEY}:${account}`;
const MAX_AGE_MS = 30 * 86400000;   // reports leave the inbox after 30 days; so does what was set aside for them
const memory = new Map();            // item id -> { sig, at }
let loaded = false;

export const needId = item => String(item.key ?? item.id ?? item.title);
export const needSignature = item => JSON.stringify([item.kind || '', item.action || '', item.detail || '']);

function load() {
  if (loaded) return;
  loaded = true;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey()) || '{}') || {};
    const now = Date.now();
    for (const [id, entry] of Object.entries(saved)) {
      if (entry && typeof entry.sig === 'string' && now - Number(entry.at || 0) < MAX_AGE_MS && !memory.has(id)) memory.set(id, entry);
    }
  } catch { /* storage unavailable: memory only */ }
}
function persist() {
  try {
    if (memory.size) localStorage.setItem(storageKey(), JSON.stringify(Object.fromEntries(memory)));
    else localStorage.removeItem(storageKey());
  } catch { /* blocked or full: the in-memory set-aside still works */ }
}
const changed = () => { if (typeof document !== 'undefined') document.dispatchEvent(new CustomEvent('kairos:not-now')); };

export function isSnoozed(item) {
  load();
  return memory.get(needId(item))?.sig === needSignature(item);
}
export function snooze(item) {
  load();
  memory.set(needId(item), { sig: needSignature(item), at: Date.now() });
  persist(); changed();
}
export function snoozedIds() { load(); return [...memory.keys()]; }
export function forget(id) {
  load();
  if (memory.delete(id)) { persist(); changed(); }
}
// The signed-in account (app.js, with initLayout): its set-asides are the only ones read.
export function initNeedsSnooze(username) { account = String(username || 'local'); memory.clear(); loaded = false; }
// Tests: drop the in-memory copy so the next read comes from storage again, as after a reload.
export function reloadForTest() { memory.clear(); loaded = false; }
