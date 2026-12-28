// What a connected app's result says and does in a chat, without a page (Designs/Chats/Connected apps; the record is
// specs/connector-results.md). chatAppResult.js draws it. Pure; scripts/test_chat_app_result.cjs.
//
// Every text in a record is the app's own. Nothing here guesses: a price, a number or a shape that the app did not give is
// left out. A call that got no answer (`uncertain`) may have been made and paid for: the only thing offered is Check.
import { formatBytes, typeLabel, extensionOf } from './mediaItems.js';

export const LARGE = 420;      // the tallest a picture or an app's screen stands in a chat
export const WIDE = 640;       // the widest
export const THUMB = 68;       // how wide a small one is; its height follows the shape
export const GAP = 8;

const REASONS = { too_many: 'Too many to keep here', too_large: 'Too large to keep here', wrong_type: 'Kairos can’t open this kind', private_address: 'Its address isn’t public',
  unreachable: 'Couldn’t be reached', expired: 'The link has run out' };
const count = value => (Number.isInteger(value) && value > 0 && value <= 60 ? value : 0);
const number = value => typeof value === 'number' && Number.isFinite(value);
// What a request says it will make is in the app's words, a file's kind in Kairos's.
const kindOf = kind => ({ picture: 'image', sound: 'audio', '3d': 'file' })[kind] || kind;

export const appName = record => String(record?.app?.name || record?.app?.product || 'The app');

/** Whether this call gets a line and a result of its own. A look-up keeps its chip. `pages`: an app's own page can be shown;
 *  'pictures': no page runs in this browser (appFrame.js pagesRunHere), only the picture of one can be. */
export function showsResult(record, { pages = false } = {}) {
  if (!record || record.dropped) return false;
  return !!(record.makes || record.media?.length || record.need || record.job || record.expects || record.cost || record.state === 'uncertain'
    || (pages === 'pictures' ? record.view?.still : pages && record.view));
}

/**
 * One thing the app makes is one result: a call that only asked after an earlier one's work (`about`) is not shown by itself,
 * and what it brought stands in the earlier one. A call that failed on the way back leaves the earlier one as it was.
 */
export function joined(records) {
  const out = [], at = new Map();
  for (const record of records || []) {
    const first = at.get(record.about);
    if (!first) { const own = { ...record }; at.set(record.id, own); out.push(own); continue; }
    at.set(record.id, first);
    if (record.dropped) continue;
    const have = new Set((first.media || []).map(item => item.url).filter(Boolean));
    first.media = [...(first.media || []), ...(record.media || []).filter(item => !item.url || !have.has(item.url)).map(item => ({ ...item, key: `${record.id} ${item.key}` }))];
    first.links = [...(first.links || []), ...(record.links || [])];
    first.cost ||= record.cost;
    first.left_out = (first.left_out || 0) + (record.left_out || 0) || undefined;
    if (record.state === 'running') { first.state = 'running'; first.progress = record.progress || first.progress; }
    else if (record.need) Object.assign(first, { need: record.need, connector: record.connector });
    // A job that ended without anything: why is the app's own words, wherever they came.
    if (first.job?.state === 'failed' && !readyMedia(first).length && record.state !== 'running') { first.state = 'failed'; first.text ||= record.text; }
  }
  return out;
}

/** Started, answered, and not finished: the app is still at it. */
const waiting = record => record.state === 'done' && record.job?.state === 'pending' && !record.media?.some(item => item.state === 'ready');

/** The chips that stay beside the results: one call is never shown twice, nor one that only asked after it. */
export const chipsBeside = (chips, records, options) => {
  const results = new Set((records || []).filter(record => showsResult(record, options)).map(record => record.id));
  const shown = new Set((records || []).filter(record => results.has(record.id) || results.has(record.about)).map(record => record.at));
  return shown.size ? (chips || []).filter(chip => !shown.has(chip.at)) : chips || [];
};

/** `list` with `record` in the place of the one it replaces, else at the end. */
export function withRecord(list, record) {
  const out = [...(list || [])], at = out.findIndex(one => one.id === record.id);
  if (at < 0) out.push(record); else out[at] = record;
  return out;
}

/** A number as it is: a small price never reads 0, and what is left after it is no rounder than the price. */
function numberWords(value) {
  const text = value.toLocaleString('en-US', { maximumFractionDigits: 6 });
  return /[1-9]/.test(text) || !value ? text : value.toLocaleString('en-US', { maximumSignificantDigits: 3 });
}

export function amountWords({ amount, unit = '' } = {}) {
  if (!number(amount)) return '';
  const word = String(unit || '').trim();
  return [numberWords(amount), amount === 1 ? word.replace(/s$/, '') : word].filter(Boolean).join(' ');
}

export function elapsedWords(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min`;
}

export const readyMedia = record => (record?.media || []).filter(item => item.state === 'ready' && item.url);
const refused = item => item.state === 'refused' || item.state === 'failed';

/** What the app counts itself: {value, total, part}, or null. "2 of 3" only for a few whole things; else the bar alone. */
export function counted(record) {
  const p = record?.progress;
  if (record?.state !== 'running' || !p || !number(p.value) || !number(p.total) || p.total <= 0) return null;
  const part = Math.min(1, Math.max(0, p.value / p.total));
  const things = Number.isInteger(p.value) && Number.isInteger(p.total) && p.total > 1 && p.total <= 20 && p.value <= p.total;
  return { part, words: things ? `${p.value} of ${p.total}` : '' };
}

/** The right side of the app line: {kind, words, tone, ticking, stop}. `words` of a running call is said before its time. */
export function lineState(record) {
  if (record.need === 'sign_in') return { kind: 'signed-out', words: 'Signed out', tone: 'gold' };
  if (record.need === 'connect') return { kind: 'not-connected', words: 'Not connected', tone: '' };
  if (record.state === 'running') return { kind: 'working', words: counted(record)?.words || 'Working', ring: !counted(record)?.words, tone: '', ticking: true, stop: true };
  if (waiting(record)) return { kind: 'working', words: 'Working', ring: true, tone: '', ticking: true, stop: true, ask: true };
  if (record.state === 'failed') return { kind: 'failed', words: 'Not made', tone: 'bad' };
  if (record.state === 'uncertain' && record.answer === 'went') return { kind: 'went', words: 'Went through', tone: '' };
  if (record.state === 'uncertain' && record.answer === 'not') return { kind: 'not-made', words: 'Not made', tone: 'bad' };
  if (record.state === 'uncertain') return { kind: 'uncertain', words: 'No answer', tone: 'gold' };
  if (record.state === 'stopped') return { kind: 'stopped', words: 'Stopped', tone: '' };
  return { kind: 'done', words: amountWords(record.cost), tone: '' };
}

const wasToday = (at, now) => new Date(at * 1000).toDateString() === new Date(now).toDateString();
/** What went out and got no answer, in one line: what was to be made, the price that was named, and when. */
export function askedLine({ asked, at } = {}, now = Date.now()) {
  if (!asked) return '';
  const what = String(asked.what || '').trim(), time = new Date(at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day = number(at) ? `asked ${wasToday(at, now) ? 'today' : `on ${new Date(at * 1000).toLocaleDateString([], { month: 'long', day: 'numeric' })}`} at ${time}` : '';
  return [what && what[0].toUpperCase() + what.slice(1), amountWords(asked.price || {}) || 'price unknown', day].filter(Boolean).join(' · ');
}

/** What stands under the line when the person has something to decide or to know: {text, actions: [{id, label, gold}]}, or null.
 *  `facts`: a line of its own; `pair`: two answers that stand side by side. */
export function stateCard(record) {
  const app = appName(record), { kind } = lineState(record);
  if (kind === 'not-connected') return { text: `Connect ${app} to make this here.`, actions: [{ id: 'later', label: 'Not now' }, { id: 'connect', label: 'Connect', gold: true }] };
  if (kind === 'signed-out') return { text: 'Sign in and it carries on from here.', actions: [{ id: 'connect', label: 'Sign in', gold: true }] };
  if (kind === 'failed') return { text: String(record.text || '').trim() || `${app} didn’t say why.`, actions: [{ id: 'change', label: 'Change it' }, { id: 'again', label: 'Try again' }] };
  // Check looks first. Only when the app shows nothing clear is the person asked, and only their own press answers.
  const look = record.asked?.url ? [{ id: 'look', label: `Look in ${app}` }] : [], undo = record.undo ? [{ id: 'undo', label: 'Undo', quiet: true }] : [];
  if (kind === 'went') return { text: `You said that it went through. The file is in ${app}, not in this chat.`, facts: askedLine(record), actions: [...undo, ...look] };
  if (kind === 'not-made') return { text: 'You said that it didn’t go through. Trying again asks you first, with the price.', facts: askedLine(record),
    actions: [...undo, { id: 'change', label: 'Change it' }, { id: 'again', label: 'Try again' }] };
  if (kind === 'uncertain' && record.looked && record.asked) return { asks: true, text: `${record.looked === 'none' ? `${app} doesn’t show it either.` : `Kairos can’t look it up in ${app}.`} Did it go through?`,
    facts: askedLine(record), actions: look, pair: [{ id: 'not', label: 'It didn’t go through' }, { id: 'went', label: 'It went through' }] };
  if (kind === 'uncertain') return { text: 'It may still be made, and paid for.', actions: [{ id: 'check', label: 'Check', gold: true }] };
  if (kind === 'stopped') {
    const all = count(record.expects?.count), kept = readyMedia(record).length;
    const first = all && kept && kept < all ? `${kept} of ${all} ${kept === 1 ? 'was' : 'were'} ready and ${kept === 1 ? 'is' : 'are'} kept.`
      : kept ? 'What was ready is kept.' : '';
    const paid = record.job ? `${app} may still charge for ${all > 1 ? `all ${all}` : 'it'}.` : '';
    return { text: [first, paid].filter(Boolean).join(' ') || 'Nothing was ready yet.',
      actions: all && kept && kept < all ? [{ id: 'rest', label: 'Make the rest' }] : [{ id: 'again', label: 'Try again' }] };
  }
  return null;
}

/** Its own screen did not open: what the app said and what it gave stay, and the person can look there or try once more. */
const STOPPED = { silent: 'It stopped answering, so Kairos closed it.', busy: 'It kept this computer busy without end, so Kairos stopped it.', memory: 'It used too much memory, so Kairos stopped it.' };
/** `why`: it ran and was stopped (chatAppAwake.js); without it, it never opened. */
export const screenLine = why => ({ kind: 'failed', words: STOPPED[why] ? 'Screen stopped' : 'Screen didn’t open', tone: 'bad' });
export function screenCard(record, why = '') {
  return { text: STOPPED[why] || String(record.text || '').trim() || 'What it gave is kept here.', actions: [...(appLink(record) ? [{ id: 'outside', label: `Open in ${appName(record)}` }] : []), { id: 'reopen', label: 'Try again' }] };
}

export function ratioOf(text) {
  const hit = /^\s*(\d{1,4}(?:\.\d+)?)\s*[:/x×]\s*(\d{1,4}(?:\.\d+)?)\s*$/i.exec(String(text || ''));
  const ratio = hit ? Number(hit[1]) / Number(hit[2]) : 0;
  return ratio >= 0.2 && ratio <= 5 ? ratio : 0;
}

/** The shape of one file: its own size, else what the request asked for; 0 while it is not known. */
export const shapeOf = (item, record) => (item?.width > 0 && item?.height > 0 ? ratioOf(`${item.width}:${item.height}`) : 0) || ratioOf(record?.expects?.ratio);

/**
 * What the result shows, in order: `seen` (pictures and videos side by side), `sounds`, `rows` (files, and what could not be
 * kept). A place still empty is {empty: true}: one for a file on its way, and for each thing the request said would come while it runs.
 */
export function layout(record) {
  const seen = [], sounds = [], rows = [];
  for (const item of record.media || []) {
    if (refused(item) || item.kind === 'file') rows.push(item);
    else if (item.kind === 'audio') (item.state === 'ready' ? sounds : rows).push(item);
    else seen.push(item.state === 'ready' ? item : { ...item, empty: true });
  }
  if (record.left_out > 0) rows.push({ key: 'left-out', kind: 'file', state: 'refused', reason: 'too_many', name: `${record.left_out} more ${record.left_out === 1 ? 'file' : 'files'}` });
  const { count: wanted, ratio } = record.expects || {}, kind = kindOf(record.expects?.kind);
  if ((record.state === 'running' || waiting(record)) && ['image', 'video'].includes(kind) && ratioOf(ratio)) {
    const have = seen.filter(item => item.kind === kind).length + rows.filter(item => item.kind === kind).length;
    for (let i = have; i < count(wanted); i += 1) seen.push({ key: `place-${i + 1}`, kind, empty: true, state: 'fetching' });
  }
  return { seen, sounds, rows };
}

/** The large one's size and the whole block's width, in px, for `n` things of this shape. */
export function sizes(ratio, n) {
  const shape = ratio || 4 / 3, beside = n > 1 ? THUMB + GAP : 0;
  const wide = Math.round(Math.min(WIDE - beside, LARGE * shape));
  return { large: wide, height: Math.round(wide / shape), block: wide + beside };
}

/** A file row: {name, facts, bad}. A refused or failed file keeps its name and says why. */
export function rowWords(item) {
  const size = item.size >= 1024 ** 3 ? `${(item.size / 1024 ** 3).toFixed(item.size < 10 * 1024 ** 3 && item.size % 1024 ** 3 ? 1 : 0)} GB` : item.size > 0 ? formatBytes(item.size).replace('.0 ', ' ') : '';
  const name = String(item.name || 'File');
  if (refused(item)) return { name, facts: [REASONS[item.reason] || 'Couldn’t be kept here', item.reason === 'too_large' ? size : ''].filter(Boolean).join(', '), bad: true };
  if (item.state !== 'ready') return { name, facts: 'Arriving', bad: false, arriving: true };
  const type = typeLabel(name, item.kind), ending = extensionOf(name).toUpperCase();
  return { name, facts: [type === 'File' && ending ? ending : type, size].filter(Boolean).join(', '), bad: false };
}

const THINGS = { image: ['picture', 'pictures'], video: ['video', 'videos'], audio: ['sound', 'sounds'], file: ['file', 'files'] };
export const things = (n, kind) => `${n} ${(THINGS[kindOf(kind)] || THINGS.file)[n === 1 ? 0 : 1]}`;
function made(record) {
  const by = {};
  for (const item of readyMedia(record)) by[item.kind] = (by[item.kind] || 0) + 1;
  return Object.entries(by).map(([kind, n]) => things(n, kind)).join(', ');
}

/** The line's name for a screen reader: "Higgsfield, Studio North, making 3 pictures, 2 ready". */
export function lineLabel(record) {
  const { kind, words } = lineState(record), wanted = count(record.expects?.count), ready = readyMedia(record).length;
  const doing = kind === 'working' ? wanted ? `making ${things(wanted, record.expects.kind)}` : 'working'
    : kind === 'done' ? made(record) || 'done' : words.toLowerCase();
  return [appName(record), record.app?.account, doing, kind === 'working' && ready ? `${ready} ready` : '', kind === 'done' ? words : ''].filter(Boolean).join(', ');
}

/** What is said aloud when a call moves from `before` (a state's kind, or null) to where it is now: once each, never the seconds. */
export function announcement(before, record) {
  const { kind, words } = lineState(record), app = appName(record);
  if (before === kind) return '';
  if (kind === 'working') return `${lineLabel(record)}.`;
  if (kind === 'done') return `${app} is done${made(record) ? `: ${made(record)}` : ''}.`;
  return `${app}: ${words}. ${stateCard(record)?.text || ''}`.trim();
}

/**
 * The message a button sends. Fixed words: nothing an app wrote (its name, a file's name) stands in the person's message; the
 * chosen file goes beside it as a reference. The server knows these words as a button's (core/full_autonomy.py machine_text;
 * scripts/test_app_result_words.py compares the two): change them in both places.
 */
export function requestWords(id, record, item = null) {
  if (id === 'another') return `Make another one${item?.id ? ' like the attached one' : ''} with the same app.`;
  if (id === 'rest') {
    const all = count(record.expects?.count), kept = readyMedia(record).length;
    return `Make the rest with the same app: ${all - kept} more, ${kept} of ${all} ${kept === 1 ? 'is' : 'are'} here already.`;
  }
  return 'Try that again with the same app.';
}
/** What a file is called beside such a message: its kind, since a reference's label is written into it (chatReferenceText.js). */
export const referenceName = item => ({ image: 'Picture', video: 'Video', audio: 'Sound' })[item?.kind] || 'File';

/** Where "Open in the app" goes: only an https link the app itself gave. */
export const appLink = record => (record.links || []).map(link => link?.url).find(url => /^https:\/\//i.test(String(url || ''))) || '';

/** The price question's words, from a permission request that has them (`price`, `makes`, `app`), or null: today's card. */
export function priceWords(request) {
  const price = request?.price;
  if (!price) return null;
  const app = String(request.app?.name || request.tool || 'The app');
  const known = number(price.amount), left = number(price.left) ? price.left : null, short = known && left !== null && left < price.amount;
  // The price and the files have their places on the card: the lines the server names for them (`says`) are left out, each once.
  // Anything else is said as it is, whatever it sounds like.
  const said = (Array.isArray(request.says) ? request.says : []).filter(line => ['price', 'files'].includes(line?.about)).map(line => String(line.text || '').trim());
  const notes = String(request.description || '').split('\n').map(text => text.trim())
    .filter(text => { const at = said.indexOf(text); if (at >= 0) said.splice(at, 1); return text && at < 0; });
  return { app, short, known, notes, title: short ? `Not enough ${price.unit || 'credits'}` : 'Permission needed',
    main: known ? amountWords(price) : 'Price unknown',
    side: !known ? `${app} doesn’t say before it starts` : left === null ? '' : short ? `only ${numberWords(left)} left` : `${numberWords(left - price.amount)} left after this`,
    open: short && /^https:\/\//i.test(String(price.url || '')) ? price.url : '' };
}
