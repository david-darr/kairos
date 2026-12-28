// Unsent words stay with their chat (static/js/chatDrafts.js). Run: node scripts/test_chat_drafts.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
class Store {
  get length() { return Object.keys(this).length; }
  key(i) { return Object.keys(this)[i] ?? null; }
  getItem(k) { return Object.hasOwn(this, k) ? this[k] : null; }
  setItem(k, v) { this[k] = String(v); }
  removeItem(k) { delete this[k]; }
}
class Box extends EventTarget { value = ''; type(text) { this.value = text; this.dispatchEvent(new Event('input')); } }
(async () => {
  const D = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'chatDrafts.js')).href);
  const storage = new Store(), at = (input, chat) => D.chatDraftBox(input, chat, { storage });

  // Leaving for another tab and coming back, at once (before the save timer).
  let input = new Box(), box = at(input, 'a'); box.show();
  input.type('half a thought'); box.dispose();
  input = new Box(); box = at(input, 'a'); box.show();
  assert.equal(input.value, 'half a thought');
  // Another chat has its own words; the first keeps its.
  box.open('b'); assert.equal(input.value, '', 'nothing follows into another chat');
  input.type('for b'); box.open('a'); assert.equal(input.value, 'half a thought');
  box.open('b'); assert.equal(input.value, 'for b');
  // Sent: gone for good, even with no input event and a timer waiting.
  input.type('for b, more'); input.value = ''; box.sent(); box.dispose();
  assert.equal(D.readChatDraft('b', storage), '');

  // A new chat's words go along when it gets its session, and leave no copy behind.
  input = new Box(); box = at(input, null); input.type('first message'); box.open('c', { carry: true });
  assert.equal(input.value, 'first message'); assert.equal(D.readChatDraft(null, storage), ''); assert.equal(D.readChatDraft('c', storage), 'first message');
  // A page opening a chat by id has no chat yet: the new chat's draft is not wiped by it.
  D.writeChatDraft(null, 'kept for new', storage);
  input = new Box(); box = at(input, undefined); box.show(); box.open('a');
  assert.equal(D.readChatDraft(null, storage), 'kept for new'); assert.equal(input.value, 'half a thought');
  box.dispose(); input.type('after it closed'); box.save();
  assert.equal(D.readChatDraft('a', storage), 'half a thought', 'a closed box writes nothing');

  // One account never sees another's; signing out clears only its own.
  D.setDraftPerson('dana'); assert.equal(D.readChatDraft('a', storage), '');
  D.writeChatDraft('a', 'dana here', storage); D.forgetChatDrafts('dana', storage); assert.equal(D.readChatDraft('a', storage), '');
  D.setDraftPerson('local'); assert.equal(D.readChatDraft('a', storage), 'half a thought');
  // Bounded, and blocked storage is quiet.
  for (let i = 0; i < 130; i++) D.writeChatDraft(`n${i}`, 'x', storage);
  assert.equal(storage.length, 100);
  const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
  assert.equal(D.readChatDraft('a', blocked), ''); D.writeChatDraft('a', 'x', blocked);
  console.log('PASS chat drafts'); process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
