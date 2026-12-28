// Home's rotating words (David, 2026-12-18): each time Home opens, the heading over the prompt bar and the prompt's
// placeholder are drawn from these lists, plain lines mixed with playful ones. Pure: views/chat.js paints them.
// A pick never repeats the line shown last time (kept per list in localStorage), so every visit looks fresh.

export const HOME_HEADINGS = [
  'What should we work on?',
  '{greeting}',
  'Where were we?',
  'Ready when you are',
  "What's the plan?",
  'Back at it',
  "Let's make something",
  'What are we shipping today?',
  'The workshop is open',
  'Your wish, my backlog',
  'Fresh page, big ideas',
  'Coffee first, or straight to it?',
  'Suit up',
  "Let's break something, then fix it",
  'Somewhere, a deadline trembles',
  'Good to see you',
];

export const HOME_PLACEHOLDERS = [
  'Ask, build, or describe a change…',
  'Create anything you want',
  "Wake up, daddy's home",
  'What are we building today?',
  "Describe it. I'll make it.",
  'Go on, make it weird',
  'Your move, boss',
  'Ask me anything. Within reason. Mostly.',
  "I read the docs so you don't have to",
  "One more feature can't hurt, right?",
  'Ship it before the coffee gets cold',
  "Tell me what to fix, I'll pretend it was easy",
  'Draft it, design it, debug it',
  'No meetings. Just results.',
  'Plans, code, emails, chaos: I take all kinds',
  'Say the word',
  "Start with a sentence, I'll handle the rest",
  "Let's make the boring part disappear",
];

// The time of day's greeting, for the {greeting} heading (the board's "Good evening").
export function greeting(date = new Date()) {
  const hour = date.getHours();
  return hour < 5 ? 'Up late?' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}

// One line from `list`, never the index in `last` (unless the list has one line). `random` is [0, 1).
export function pickIndex(length, last = -1, random = Math.random()) {
  if (length <= 1) return 0;
  const usable = last >= 0 && last < length ? length - 1 : length;
  const at = Math.min(usable - 1, Math.floor(random * usable));
  return last >= 0 && last < length && at >= last ? at + 1 : at;
}

function storedIndex(storage, key) {
  try { const value = Number.parseInt(storage?.getItem(key) ?? '', 10); return Number.isInteger(value) ? value : -1; } catch { return -1; }
}

// Draws the next line of one list and remembers it. `storage` is localStorage (or a stand-in in tests).
export function nextLine(list, key, { storage = globalThis.localStorage, random = Math.random(), date = new Date() } = {}) {
  const at = pickIndex(list.length, storedIndex(storage, key), random);
  try { storage?.setItem(key, String(at)); } catch { /* private mode: it still rotates, just without memory */ }
  const line = list[at] || list[0];
  return line === '{greeting}' ? greeting(date) : line;
}

// Both at once, for one opening of Home.
export function homeWords(options = {}) {
  return {
    heading: nextLine(HOME_HEADINGS, 'kairos:home-heading', options),
    placeholder: nextLine(HOME_PLACEHOLDERS, 'kairos:home-placeholder', options),
  };
}

// This opening's words, shared by the chat view (the placeholder) and its parts (the heading).
let current = null;
export function rollHomeWords(options) { current = homeWords(options); return current; }
export function currentHomeWords() { return current || rollHomeWords(); }
