// What a person typed and has not sent, kept per chat: leaving for another tab, another chat or a reload never loses it
// (David, 2026-12-22). The main Chats prompt (views/chat.js), the side chat (sideChat.js) and the chats inside tabs
// (sessionChat.js) use this; bots, Kip and rooms keep theirs with their send receipts (botsDrafts.js).
//
// Only the words are kept, on this device, under the account that typed them: files picked for a message are not.
const PREFIX = 'kairos:chat-draft:', DELAY = 300, KEEP = 100;
let person = 'local';
export function setDraftPerson(name) { person = String(name || 'local'); }

const prefixOf = who => `${PREFIX}${encodeURIComponent(who)}:`;
/** `chat` null is the new chat that has no session yet. */
export const chatDraftKey = chat => prefixOf(person) + encodeURIComponent(chat || 'new');

export function readChatDraft(chat, storage = globalThis.localStorage) {
  try { const saved = JSON.parse(storage.getItem(chatDraftKey(chat)) || 'null'); return typeof saved?.text === 'string' ? saved.text : ''; }
  catch { return ''; }
}
export function writeChatDraft(chat, text, storage = globalThis.localStorage) {
  try {
    const key = chatDraftKey(chat);
    if (!String(text || '').trim()) { storage.removeItem(key); return; }
    const fresh = storage.getItem(key) === null;
    storage.setItem(key, JSON.stringify({ text: String(text), at: Date.now() }));
    if (fresh) prune(storage);
  } catch { /* Storage is full or blocked: the box still holds the text. */ }
}
// The oldest go once there are more than KEEP: chats that were deleted leave theirs behind.
function prune(storage) {
  const mine = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(prefixOf(person))) continue;
    let at = 0; try { at = JSON.parse(storage.getItem(key)).at || 0; } catch { /* unreadable: the first to go */ }
    mine.push([at, key]);
  }
  mine.sort((a, b) => a[0] - b[0]).slice(0, Math.max(0, mine.length - KEEP)).forEach(([, key]) => storage.removeItem(key));
}
/** An account that signed out leaves nothing here ('*': every account). */
export function forgetChatDrafts(who, storage = globalThis.localStorage) {
  const prefix = who === '*' ? PREFIX : who ? prefixOf(who) : null;
  if (prefix) for (const key of Object.keys(storage)) if (key.startsWith(prefix)) storage.removeItem(key);
}

/** Ties a text box to a chat's draft. `chat`: an id, null for a new chat, undefined for none yet (nothing is kept). */
export function chatDraftBox(input, chat, { storage = globalThis.localStorage } = {}) {
  let current = chat, timer = null, disposed = false;
  const save = () => { clearTimeout(timer); timer = null; if (current !== undefined && !disposed) writeChatDraft(current, input.value, storage); };
  const typed = () => { clearTimeout(timer); timer = setTimeout(save, DELAY); };
  const show = () => {
    const text = current === undefined ? '' : readChatDraft(current, storage);
    if (text === input.value) return;
    // Put back, not typed: the / and @ lists stay closed (they would open over the chat and take its next Escape).
    input.value = text; input.dispatchEvent(new CustomEvent('input', { detail: { restored: true } }));
    clearTimeout(timer); timer = null;
  };
  input.addEventListener('input', typed);
  globalThis.addEventListener?.('pagehide', save);
  return {
    save, show,
    // The box moves to another chat: what it held stays with the chat it was typed in. `carry`: the new chat just got its
    // session, so the words go along with it.
    open(next, { carry = false } = {}) {
      if (disposed || next === current) return;
      if (carry) { if (current !== undefined) writeChatDraft(current, '', storage); current = next; save(); return; }
      save(); current = next; show();
    },
    sent() { clearTimeout(timer); timer = null; if (current !== undefined && !disposed) writeChatDraft(current, '', storage); },
    dispose() { if (disposed) return; save(); disposed = true; input.removeEventListener('input', typed); globalThis.removeEventListener?.('pagehide', save); },
  };
}
