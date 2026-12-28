// Finished videos from chats in Studio (host feature studio_chat_videos; GET /api/videos/finished): a film a model made its own
// way and handed over as a file, in Recent and All videos beside the projects. It is not a project: a click plays it in the media
// viewer (Save, and Open chat), and nothing here edits it.
import { api, el } from './api.js';
import { openMediaViewer, closeMediaViewer } from './mediaViewer.js';
import { sessionTarget } from './botsNavigation.js';
import { clock } from './studioPages.js';

export const FROM_CHAT = 'From a chat';
const WAITS = [1500, 2500, 4000, 6000, 10000, 15000];   // while the host makes lengths and pictures; then the placeholders stay

const read = () => api('/api/videos/finished', { toast: false }).then(r => ({ videos: Array.isArray(r?.videos) ? r.videos : [], pending: !!r?.pending }));

// Calls draw(videos) with the films, and again while their pictures are being made. Returns the function that stops it.
// Without the feature, or on an older Kairos, draw is never called.
export function watchChatVideos(features, draw) {
  let timer = null, stopped = !features?.studio_chat_videos;
  const next = async turn => {
    let found;
    try { found = await read(); } catch { return; }
    if (stopped) return;
    draw(found.videos);
    if (found.pending && turn < WAITS.length) timer = setTimeout(() => next(turn + 1), WAITS[turn]);
  };
  if (!stopped) next(0);
  return () => { stopped = true; clearTimeout(timer); };
}

// The picture and the length on a film's card, now or once the host has made them. The card itself stays, so whoever stands on
// it, or closes the player over it, keeps their place.
export function paintChatVideo(video, host) {
  let img = host.querySelector('.studio-thumbnail'), length = host.querySelector('.stu-badge');
  if (!video.picture) img?.remove();
  else if (img?.getAttribute('src') !== video.picture) {
    if (!img) host.prepend(img = el('img', { alt: '', class: 'studio-thumbnail', loading: 'lazy', decoding: 'async' }));
    img.src = video.picture;
  }
  if (!video.seconds) length?.remove();
  else {
    if (!length) host.append(length = el('span', { class: 'stu-badge stu-badge-right stu-recent-length' }));
    length.textContent = clock(video.seconds);
  }
}

// Puts `nodes` in the host in this order; a node that is already in its place is not touched, so it keeps the focus.
export function arrange(host, nodes) {
  for (const old of [...host.children]) if (!nodes.includes(old)) old.remove();
  let at = host.firstChild;
  for (const node of nodes) if (node === at) at = at.nextSibling; else host.insertBefore(node, at);
}

// The line of an All videos grid with nothing in it, from what the grid holds now: gone when a card stands there, and with the
// words for "nothing yet" or "nothing that matches" (`known`: is there any video at all). Call it after any card comes or goes.
export function emptyLine(grid, known) {
  const cards = [...grid.children].some(n => n.matches('.stu-av-card')), line = [...grid.children].find(n => n.matches('.stu-av-empty'));
  if (cards) { line?.remove(); return; }
  const words = known ? 'No matching videos.' : 'Your first video starts with New: a brief, a blank project or a design.';
  if (!line) grid.append(el('p', { class: 'stu-av-empty', text: words }));
  else if (line.textContent !== words) line.textContent = words;
}

export function openVideoChat(video) {
  const { chat } = video;
  const target = chat.room_id ? { tab: 'botsRoom', roomId: chat.room_id } : sessionTarget({ agent_id: chat.agent_id, forge: chat.forge }, chat.id);
  document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { ...target, mobileConversation: true } }));
}

export function playChatVideo(video, opener) {
  return openMediaViewer([{ kind: 'video', name: video.filename, title: video.title, src: video.url, size: video.bytes }], 0,
    { opener, onOpenChat: () => { closeMediaViewer({ handOff: true }); openVideoChat(video); } });
}
