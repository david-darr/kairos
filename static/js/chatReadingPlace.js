// Where the person was reading in a chat whose call goes on while they are elsewhere (a minimized call): back in the
// chat, it opens there and not at its end. Kept for this one return only; a chat left at its end, or with no call, opens
// at its end as before. views/chat.js uses it. Test: scripts/test_gate_05_page.cjs.
const places = new Map();
const AT_END = 100;   // the reach views/chat.js follows a streaming reply within
const cards = list => [...list.children].filter(node => node.classList.contains('msg'));

/** The chat in `list` is left: its place is kept when `called` (its call is on) and the person had scrolled up. */
export function leaveReadingPlace(sessionId, list, called) {
  if (!sessionId) return;
  // No call: nothing to keep, and nothing is measured (it made the browser lay the page out in the middle of a switch).
  if (!called) { if (list.isConnected !== false) places.delete(sessionId); return; }
  if (!list.clientHeight) return;   // already off the screen: nothing to measure
  places.delete(sessionId);
  if (list.scrollHeight - list.scrollTop - list.clientHeight < AT_END) return;
  const top = list.getBoundingClientRect().top, all = cards(list);
  const index = all.findIndex(node => node.getBoundingClientRect().bottom > top + 1);
  if (index < 0) return;
  places.set(sessionId, { index, ts: all[index].dataset.ts, offset: all[index].getBoundingClientRect().top - top });
}

/** Whether the chat has a kept place to go back to. */
export const hasReadingPlace = sessionId => places.has(sessionId);

/** The chat is drawn again: true when it was put back where it was read. */
export function backToReadingPlace(sessionId, list) {
  const place = places.get(sessionId);
  places.delete(sessionId);
  if (!place) return false;
  const all = cards(list);
  const card = all.find(node => node.dataset.ts === place.ts) || all[place.index];   // a reply still being written has a new time
  if (!card) return false;
  const put = () => { list.scrollTop += card.getBoundingClientRect().top - list.getBoundingClientRect().top - place.offset; };
  put();
  // Messages far from the screen have a guessed height until they are laid out: once more when they are.
  requestAnimationFrame(() => { if (card.isConnected) put(); });
  return true;
}
