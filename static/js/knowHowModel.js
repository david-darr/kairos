// What the know-how screens say (Designs/Know-how). No DOM here, so scripts/test_know_how_ui.mjs can run it.

export const LIMITS = Object.freeze({ title: 80, when: 240, step: 220, gotcha: 220, steps: 10, gotchas: 6 });
export const FILTERS = Object.freeze([['all', 'All'], ['waiting', 'Waiting'], ['active', 'Shared'], ['private', 'Private'], ['retired', 'Retired']]);

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// A card's saved day ("2026-12-21") or a time in seconds, as "21 December".
export function dayText(value, now = new Date()) {
  if (!value) return '';
  const date = typeof value === 'number' ? new Date(value * 1000) : new Date(`${value}T12:00:00`);
  if (Number.isNaN(date.getTime())) return '';
  const text = `${date.getDate()} ${MONTHS[date.getMonth()]}`;
  return date.getFullYear() === now.getFullYear() ? text : `${text} ${date.getFullYear()}`;
}

export function whoText(card, botName) {
  const kind = card.source?.kind;
  if (kind === 'person') return 'You';
  if (kind === 'routine') return card.source.name || 'A routine';
  if (kind === 'bot' || kind === 'kip') return botName || card.source.name || 'A bot';
  return 'A chat';
}

// The row's small line under the title.
export function rowLine(card, botName) {
  return [whoText(card, botName), card.when_to_use].filter(Boolean).join(' · ');
}

// The mark on the right of a row: a private card says who alone uses it, else how the last run went.
export function rowMark(card, botName) {
  if (card.status === 'private') return { icon: 'lock', text: `Only ${botName || card.source?.name || 'its bot'}`, tone: 'plain' };
  if (card.last_result === 'failed') return { icon: 'failed', text: 'Failed last time', tone: 'bad' };
  if (card.last_result === 'corrected') return { icon: 'corrected', text: 'Corrected last time', tone: 'plain' };
  if (card.last_result === 'worked') return { icon: 'worked', text: 'Worked', tone: 'dim' };
  return null;
}

export function usedText(times) {
  if (!times) return 'Not used yet';
  return times === 1 ? 'Used once' : `Used ${times} times`;
}

export function audienceText(card, botName) {
  if (card.status === 'waiting') return 'Nobody yet';
  if (card.status === 'retired') return 'Nobody';
  if (card.status === 'private') return `Only ${botName || card.source?.name || 'its bot'}`;
  return 'Every chat and bot';
}

export function learnedText(card, botName, now = new Date()) {
  const who = card.source?.kind === 'person' ? 'You' : whoText(card, botName);
  return [who, dayText(card.source?.date, now)].filter(Boolean).join(', ');
}

export function lastResultText(card, now = new Date()) {
  const word = { worked: 'Worked', failed: 'Failed', corrected: 'Corrected by you' }[card.last_result];
  if (!word) return '';
  const when = dayText(card.last_used || card.updated_at, now);
  return when ? `${word}, ${when}` : word;
}

// Tool names a card was learned with, as the kinds of thing a person knows.
const WORKS = [
  [/mail|gmail|inbox/, 'Email'], [/calendar|event/, 'Calendar'], [/browser|browse|computer_use/, 'Browser'],
  [/web_?search|web_?fetch|search_web|fetch_url/, 'Web'], [/bash|shell|command|terminal|powershell|execute/, 'Commands'],
  [/sheet|spreadsheet|xlsx/, 'Spreadsheets'], [/file|^read$|^write$|^edit$|glob|grep|list_dir|folder|directory/, 'Files'],
];
export function worksWith(tools = []) {
  const found = [];
  for (const tool of tools) {
    const hit = WORKS.find(([pattern]) => pattern.test(String(tool).toLowerCase()));
    if (hit && !found.includes(hit[1])) found.push(hit[1]);
  }
  return found.join(', ');
}

// The store keeps a correction in words about "the person"; the screens say it to them.
const STORED = 'The person corrected an earlier run: ';
const SHOWN = 'You corrected an earlier run: ';
export const shownWarning = text => (text.startsWith(STORED) ? SHOWN + text.slice(STORED.length) : text);
export const storedWarning = text => (text.startsWith(SHOWN) ? STORED + text.slice(SHOWN.length) : text);

function matchesQuery(card, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [card.title, card.when_to_use, ...(card.steps || []), ...(card.gotchas || []), card.source?.name || ''].join(' ').toLowerCase();
  return words.every(word => hay.includes(word));
}

const inFilter = (card, filter) => (filter === 'all' ? card.status !== 'retired' : card.status === filter);

// The page's list: what each filter counts (of the matches, while searching), the waiting cards and the rest.
export function listView(cards, filter = 'all', query = '') {
  const matched = cards.filter(card => matchesQuery(card, query));
  const counts = Object.fromEntries(FILTERS.map(([id]) => [id, matched.filter(card => inFilter(card, id)).length]));
  const shown = matched.filter(card => inFilter(card, filter));
  return { counts, waiting: shown.filter(card => card.status === 'waiting'), rest: shown.filter(card => card.status !== 'waiting') };
}

export const restHeading = filter => (filter === 'private' ? 'Private' : filter === 'retired' ? 'Retired' : 'In use');

// Why a card is marked, for the box at the top of the open card. Null when there is nothing to say.
export function callout(card, botName) {
  const name = botName || card.source?.name || 'its bot';
  if (card.status === 'waiting') return { kind: 'waiting', tone: 'gold', icon: 'clock', title: 'Waiting for your OK',
    text: card.needs_approval ? 'It read a web page, an email or a file while learning this. Nothing uses the card until you approve it.'
      : 'Nothing uses the card until you approve it.' };
  if (card.status === 'retired') return { kind: 'retired', tone: 'gold', icon: 'clock', title: 'Retired', text: 'Kept here, but nothing uses it.' };
  if (card.status === 'private') return { kind: 'private', tone: 'gold', icon: 'lock', title: `Only ${name} uses this`,
    text: `${name} keeps what it learns to itself.`, action: card.bot_id ? 'Change' : '' };
  if (card.last_result === 'failed') return { kind: 'failed', tone: 'bad', icon: 'failed', title: 'It didn’t work last time',
    text: 'Still in use. The mark goes away the next time it works.' };
  if (card.last_result === 'corrected') return { kind: 'corrected', tone: 'gold', icon: 'corrected', title: 'You corrected this last time',
    text: 'Your correction is on the card now.' };
  return null;
}

export const draftOf = card => ({
  title: card?.title || '', when_to_use: card?.when_to_use || '',
  steps: card ? [...card.steps] : [''], gotchas: (card?.gotchas || []).map(shownWarning),
});

// What a save sends: empty lines left out, the store's own wording put back.
export function fieldsOf(draft) {
  const lines = list => list.map(line => line.trim()).filter(Boolean);
  return { title: draft.title.trim(), when_to_use: draft.when_to_use.trim(), steps: lines(draft.steps), gotchas: lines(draft.gotchas).map(storedWarning) };
}

export function draftProblem(draft) {
  const fields = fieldsOf(draft);
  if (!fields.title) return 'Give the card a title.';
  if (!fields.steps.length) return 'Add at least one step.';
  return '';
}

// Another save happened while this draft was open: which parts differ from what is stored now.
export function changedParts(draft, latest) {
  const now = draftOf(latest), out = [];
  if (draft.title.trim() !== now.title) out.push({ field: 'title', label: 'Title', now: now.title });
  if (draft.when_to_use.trim() !== now.when_to_use) out.push({ field: 'when_to_use', label: 'When to use it', now: now.when_to_use });
  for (const [field, label] of [['steps', 'Step'], ['gotchas', 'Watch-out']]) {
    const length = Math.max(draft[field].length, now[field].length);
    for (let index = 0; index < length; index++) {
      const mine = (draft[field][index] || '').trim(), theirs = now[field][index] || '';
      if (mine !== theirs) out.push({ field, index, label: `${label} ${index + 1}`, now: theirs });
    }
  }
  return out;
}

export function changedSentence(parts) {
  if (!parts.length) return 'Your text is still here.';
  const names = parts.map(part => part.label);
  const list = names.length === 1 ? names[0] : names.length > 3 ? 'Several parts' : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `Your text is still here. ${list} ${names.length === 1 ? 'is' : 'are'} different now.`;
}

export function forgetAllText(total) {
  return total === 1 ? 'The card is deleted. Kairos won’t learn the same one again. You can’t undo this.'
    : `All ${total} cards are deleted, retired ones too. Kairos won’t learn the same ones again. You can’t undo this.`;
}
