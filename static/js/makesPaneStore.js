// Which makes stand open in the side pane, kept on this device under the account that opened them, as unsent words are
// (chatDrafts.js): each tab with its comments, note and queued words. chatContent.js reads and writes it.
const KEY = 'jarvis:artifact-pane';   // up to 2.4.0 beta 1 one entry for the whole device
let person = 'local', left = false;
const keyOf = who => `${KEY}:${encodeURIComponent(who)}`;

/** Who is signed in, said once at the start. The device's one old entry goes to the first account that opens. */
export function setPanePerson(name, storage = globalThis.localStorage) {
  person = String(name || 'local'); left = false;
  try {
    const old = storage.getItem(KEY);
    if (old === null) return;
    if (storage.getItem(keyOf(person)) === null) storage.setItem(keyOf(person), old);
    storage.removeItem(KEY);
  } catch { /* Device storage is optional. */ }
}
export function readPane(storage = globalThis.localStorage) {
  try { return JSON.parse(storage.getItem(keyOf(person)) || 'null'); } catch { return null; }   // invalid or blocked
}
export function writePane(state, storage = globalThis.localStorage) {
  if (left) return;
  try { storage.setItem(keyOf(person), JSON.stringify(state)); } catch { /* Device storage is optional. */ }
}
/** An account that signed out leaves nothing here ('*': every account), and this page writes nothing more for it. */
export function forgetPanes(who, storage = globalThis.localStorage) {
  if (!who) return;
  if (who === '*' || who === person) left = true;
  for (const key of Object.keys(storage)) if (who === '*' ? key === KEY || key.startsWith(KEY + ':') : key === keyOf(who)) storage.removeItem(key);
}
