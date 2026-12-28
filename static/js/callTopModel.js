// The small call window of a browser: its rules, with no page (Designs\Call setup\Call on top in a browser\spec.md, F87;
// host feature call_browser_float). callTopWindow.js draws it, callBrowserFloat.js opens and closes it.
// Tests: scripts/test_call_top_model.cjs.
export const pad = n => String(n).padStart(2, '0');
// "2:14", "1:02:09".
export function clock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}
// The tab's title while a call is on, or null when the page keeps its own.
export const tabTitle = ({ active = false, seconds = 0, asking = false } = {}) => (active ? `● ${asking ? 'Needs you' : 'Call'} · ${clock(seconds)}` : null);

// The heights of the window, and the two lines under which it shows less.
export const TOP = { width: 340, words: 168, row: 64, menu: 290, read: 246, smallUnder: 124, narrowUnder: 300 };
export const openSize = captions => ({ width: TOP.width, height: captions ? TOP.words : TOP.row });
export const topLayout = ({ width, height }) => ({ small: height < TOP.smallUnder, narrow: width < TOP.narrowUnder });

// What a browser can do, found by asking it (never by its name): 'auto' opens by itself when the person switches tab,
// 'hand' only from a press, 'none' has no such window. 'app': the desktop app, which has its own floating call.
export function topAbility(win = globalThis.window) {
  if (win?.jarvis?.callFloat) return 'app';
  if (typeof win?.documentPictureInPicture?.requestWindow !== 'function') return 'none';
  // An action a browser does not know is refused with an error; taking away a handler that was never set is not.
  try { win.navigator.mediaSession.setActionHandler('enterpictureinpicture', null); return 'auto'; } catch { return 'hand'; }
}
// The setting's row: its second line, and whether it has a switch. `phone`: a browser that hides its tabs.
export function topRow(ability, { phone = false } = {}) {
  if (ability === 'auto') return { sub: 'Opens when you leave this tab', can: true };
  if (ability === 'hand') return { sub: 'This browser opens it only from the call bar', can: false };
  return { sub: `Needs Chrome, Edge or Firefox on a computer. The call keeps going${phone ? '' : ', and its time shows on this tab'}.`, can: false };
}

// ---- The words -------------------------------------------------------------------------------------------------------
const LETTER = /[\p{L}\p{N}]/u;
const letters = text => [...String(text || '')].filter(ch => LETTER.test(ch)).length;
// How far into `reply` the voice is, when the sentences in `heard` have begun. The voice is given the words without their
// marks, and may be given them in other pieces, so both are counted by their letters and digits alone.
export function saidUpTo(reply, heard) {
  const text = String(reply || '');
  let left = letters((heard || []).join(' '));
  if (!left) return 0;
  let at = 0;
  for (const ch of text) {
    if (!left && (LETTER.test(ch) || /\s/.test(ch))) break;
    if (LETTER.test(ch)) left--;
    at += ch.length;
  }
  return at;
}
const ROOM = 130;   // three lines of the window's text
// The part of a reply that fits: the sentence being said, and before it as many whole ones as there is room for; what is not
// said yet comes apart, to be faint.
export function spokenLine(reply, at, room = ROOM) {
  const text = String(reply || ''), upTo = Math.max(0, Math.min(text.length, at));
  const starts = [0, ...[...text.matchAll(/[.!?]["”’)]*\s+|\n+/g)].map(found => found.index + found[0].length), text.length];
  const now = Math.max(0, starts.findLastIndex(start => start < upTo)), ends = starts[now + 1] ?? text.length;
  let from = starts.find(start => ends - start <= room && start <= starts[now]) ?? starts[now];
  if (upTo - from > room) from = text.lastIndexOf(' ', upTo - room) + 1;
  const tidy = part => part.replace(/\*\*|`|^#+ /gm, '').replace(/\s+/g, ' ');
  return { now: tidy(text.slice(from, upTo)).trimStart(), later: tidy(text.slice(upTo, from + room)).trimEnd() };
}
// Your own words: the newest that fit.
export function lastWords(text, room = ROOM) {
  const flat = String(text || '').split(/\s+/).filter(Boolean).join(' ');
  return flat.length > room ? `…${flat.slice(flat.indexOf(' ', flat.length - room) + 1)}` : flat;
}
// What the words' place says: a status line, or who is talking and what. `line` is chatCall.js callLine(snap).
export function topWords({ snap = {}, line = {}, reply = '', heard = [], name = 'Kairos' } = {}) {
  if (line.own) return { kind: 'said', who: 'you', name: 'You', now: lastWords(line.text), later: '' };
  const talking = line.state === 'speaking' || (snap.voiceMuted && ['working', 'listening'].includes(line.state));
  if (talking && String(reply).trim()) {
    // With the voice muted from the start nothing is said aloud: there is no "not said yet", so all of it is plain.
    const silent = snap.voiceMuted && !(heard || []).length;
    const part = spokenLine(reply, silent ? String(reply).length : saidUpTo(reply, heard));
    if (part.now || part.later) return { kind: 'said', who: 'bot', name: snap.speaker?.name || name, ...part };
  }
  return { kind: 'status', text: String(line.text || '').replaceAll('Kairos', snap.speaker?.name || name) };
}

// ---- A card that waits -----------------------------------------------------------------------------------------------
// A request's arguments as the server sends them: one text, the JSON of what the tool was given (core/permissions.py payload).
// What does not read back exactly (cut off, or a number too long to keep every digit) stays that text.
function argumentsOf(given) {
  if (typeof given !== 'string') return { args: given || {}, raw: '' };
  let args = null;
  try { args = JSON.parse(given); } catch { /* cut off, or not JSON */ }
  const digits = value => (typeof value === 'number' ? Number.isInteger(value) && !Number.isSafeInteger(value) : !!value && typeof value === 'object' && Object.values(value).some(digits));
  return args && typeof args === 'object' && !digits(args) ? { args, raw: '' } : { args: {}, raw: given };
}
// Every value with its name, the empty ones too: [["to.0", "bob@example.com"], ["public", "true"]].
const flat = (value, key = '') => {
  if (value && typeof value === 'object' && Object.keys(value).length) return Object.entries(value).flatMap(([name, inner]) => flat(inner, key ? `${key}.${name}` : name));
  return [[key, value === null || value === undefined || value === '' || typeof value === 'object' ? '(empty)' : String(value)]];
};
const LINES = /\r\n|[\n\r\v\f\u2028\u2029]/;
// Signs that turn text around or take no room are written out: what is read here is what runs.
const plain = text => String(text).replace(/[\u0000-\u0008\u000e-\u001f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, sign => `\\u${sign.charCodeAt(0).toString(16).padStart(4, '0')}`);
// The server's `target` is what a standing yes would cover (core/permissions.py derive_target), mostly read off an argument: a
// command's first two words, a file's folder, an address's host. It says nothing the argument does not.
const covers = (target, value) => {
  const words = value.trim().split(/\s+/), file = value.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
  return target === value.trim() || target === words.slice(0, 2).join(' ') || (file.includes('/') && target === file.slice(0, file.lastIndexOf('/'))) || (value.includes('://') && target === value.split('/')[2]);
};
const BARE = new Set(['command', 'cmd']);   // a command is known for what it is
// One waiting request, as this window shows it. `title` and `line` are what the small card holds; `full` is every part of
// the request, one entry a line; `short`: title and line are all there is. Allow is never offered while a part is out of
// sight: a request that is not short is read in full first, and one the server cut (`cut`) is answered in the chat.
export function askView(request) {
  if (request?.kind === 'question') {
    const list = request.questions || [], only = list.length === 1 ? list[0] : null, options = only?.options || [];
    const full = list.flatMap(q => [...(only ? [] : [q.question]), ...(q.options || []).map(o => (o.description ? `${o.label}: ${o.description}` : o.label))]);
    const here = !!only && !only.multiSelect && options.length > 0 && options.length <= 3;
    return { id: request.id, question: true, title: only ? only.question : request.title || 'Kairos has questions', line: '', mono: false, full, here, cut: false,
      short: here && !options.some(o => o.description), choices: here ? options.map(o => o.label) : [], key: only?.question || '' };
  }
  const title = plain(request?.title || request?.tool || ''), target = String(request?.target || '').trim(), description = String(request?.description || '').trim();
  const { args, raw } = argumentsOf(request?.arguments);
  const given = Object.keys(args).length ? flat(args) : [], commands = given.filter(([key]) => BARE.has(key)), rest = given.filter(([key]) => !BARE.has(key));
  // Whole values are compared, never pieces: a value left out because it also occurs inside another one would be out of sight.
  const parts = [
    ...commands.map(([key, value]) => (commands.length === 1 ? value : `${key}: ${value}`)),
    ...(target && target !== title && !given.some(([, value]) => covers(target, value)) ? [target] : []),
    ...(description && description !== title && description !== target ? [description] : []),
    ...rest.filter(([key, value]) => !(key === 'description' && value.trim() === description)).map(([key, value]) => `${key}: ${value}`),
    ...(raw ? [raw] : []),
  ];
  // The later lines of a part are set in, so that none of them can pass for a part of its own.
  const full = parts.flatMap(part => plain(part).split(LINES).filter(text => text.trim()).map((text, at) => (at ? `  ${text}` : text)));
  const allow = (request?.choices || []).find(c => c.behavior === 'allow' && (c.scope || 'once') === 'once') || null;
  const deny = (request?.choices || []).find(c => c.behavior === 'deny') || null;
  const cut = raw.endsWith('…');
  return { id: request?.id, question: false, title, line: full.length > 1 ? `${full[0]} and ${full.length - 1} more` : full[0] || '', mono: commands.length === 1 && full.length === 1,
    full, short: full.length <= 1 && !cut, cut, here: !!allow && !cut, allow: allow?.id || null, deny: deny?.id || 'deny', choices: [] };
}

// The requests waiting in the call's chat, oldest first. The chat's live turn holds one at a time and a newer one takes
// its place, so the older ones are kept here until they are answered, run out or the turn is over.
export function askQueue({ now = () => Date.now() } = {}) {
  let waiting = [], shown = null;
  const over = new Set();
  const drop = id => { if (!id) return; over.add(id); waiting = waiting.filter(item => item.id !== id); if (shown === id) shown = null; };
  return {
    // The live turn's entry: null once the turn is over.
    see(entry) {
      if (!entry || (entry.status && entry.status !== 'processing')) { for (const item of [...waiting]) drop(item.id); shown = null; return; }
      const request = entry.permission || null;
      if (!request) { drop(shown); return; }
      if (request.id && request.id !== shown && !over.has(request.id)) { shown = request.id; if (!waiting.some(item => item.id === request.id)) waiting.push(request); }
    },
    drop,
    first() { waiting = waiting.filter(item => !item.expires_at || item.expires_at * 1000 > now()); return waiting[0] || null; },
    clear() { waiting = []; shown = null; },
  };
}
// How an answer that failed is told. The server's own "no" (a 4xx) means it took nothing; with a broken
// server or no word back at all it may have arrived. Gone (404, 409): answered somewhere else, so the card just leaves.
export function answerFailed(error) {
  const code = Number(/^(\d{3}):/.exec(error?.message || '')?.[1]) || 0;
  return code === 404 || code === 409 ? { gone: true } : { gone: false, line: code >= 400 && code < 500 ? 'Nothing has run.' : 'Open the chat to check.' };
}

// The end of a call.
export function endView({ seconds = 0, dropped = false, kept = true } = {}) {
  return { title: `${clock(seconds)} · ${dropped ? 'The call dropped' : 'Call ended'}`, line: kept ? (dropped ? 'What was said is in the chat.' : 'The recap is in the chat.') : '', dropped, stays: dropped };
}
