// The rules and words of a connected app's own screen in a chat (chatAppScreen.js; Designs/Chats/Connected apps, section 4).
// Pure: scripts/test_chat_app_screen.cjs.
export const TALLEST = 420;          // in the chat; a taller screen is cut there and Larger is offered
export const SHORTEST = 80;
export const EMPTY = 190;            // while it opens
const FRESH_SECONDS = 12 * 3600;     // a reply older than this shows the still picture, live on a press

export const appOf = record => String(record?.app?.name || record?.app?.product || 'App');
export const frameTitle = record => `${appOf(record)}, app screen`;
/** Whether Kairos has a screen of the app's own for this record. */
export const hasScreen = record => record?.view?.state === 'ready' && record.state !== 'running';
/** Nothing of the app can be done from here (a claude.ai connector). */
export const viewOnly = record => record?.view?.can_call === false;
export const isOld = (record, now = Date.now()) => now / 1000 - (record?.at || 0) > FRESH_SECONDS;
export const dayWords = (at, now = new Date()) => {
  const day = new Date(at * 1000);
  return day.toLocaleDateString([], { day: 'numeric', month: 'long', ...(day.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
};
/** How tall the screen stands in the chat, and whether something of it is cut off. */
export function fit(height) {
  const whole = Number.isFinite(height) && height > 0 ? Math.ceil(height) : 0;
  return { height: whole ? Math.max(SHORTEST, Math.min(TALLEST, whole)) : EMPTY, whole: Math.max(SHORTEST, whole), cut: whole > TALLEST };
}
export function loadsFrom(domains = []) {
  const hosts = [...new Set((domains || []).map(one => { try { return new URL(/^\w+:\/\//.test(one) ? one : `https://${one}`).host; } catch { return ''; } }).filter(Boolean))];
  if (!hosts.length) return 'Loads nothing from the internet';
  return `Loads from ${hosts.length > 3 ? `${hosts.slice(0, 2).join(', ')} and ${hosts.length - 2} more` : hosts.join(', ')}`;
}
/** What the app's face says about itself (press its name). */
export const aboutLines = record => [
  { icon: 'lock', text: 'Sees only what Kairos sends it' },
  viewOnly(record) ? { icon: 'eye', text: 'View only' } : { icon: 'shield', text: 'Changes ask you first' },
  { icon: 'globe', text: loadsFrom(record?.view?.domains), title: (record?.view?.domains || []).join('\n') },
];
const plain = name => { const words = String(name || '').replace(/^mcp__.+?__/, '').replace(/[_-]+/g, ' ').trim(); return words ? words[0].toUpperCase() + words.slice(1) : 'Use the app'; };
/** What a press inside the app asks for, in the words of the request itself: its name, then its plain values. */
export function pressWords(tool, args = {}) {
  const values = Object.entries(args || {}).filter(([, value]) => ['string', 'number'].includes(typeof value) && String(value).trim() && String(value).length <= 80)
    .slice(0, 5).map(([key, value]) => (typeof value === 'number' ? `${value} ${key.replace(/[_-]+/g, ' ')}` : value));
  return [plain(tool), ...values].join(', ');
}
/** What the person is told when a question ended because its screen, or the card itself, was not there to be seen. */
export const unseenWords = record => `${appOf(record)}’s question was closed because it was out of view. That counts as a no.`;
export const lateWords = record => `${appOf(record)}’s question ran out because nobody answered. That counts as a no.`;
/** The card for what the server asks through a page's call. Only a question that Kairos marks as this page's own gets the page's
    words; any other shows its real title: a person says yes to what is written there. */
export const askedCard = (request, record, press) => (request?.from_page === true ? pressRequest(request, record, press) : request);
/** The gate's request with the app's face and what was pressed. `mine`: the person had just pressed something in the frame. */
export function pressRequest(request, record, { tool, args = {}, mine = true } = {}) {
  const app = appOf(record), did = plain(tool);
  return { ...request, app: request.app || record.app, from_page: true, makes: request.makes?.what || request.makes?.words ? request.makes : { what: pressWords(tool, args) },
    pressed: mine ? `You pressed “${did}” in ${app}.` : `${app}’s screen asks for “${did}”.` };
}
