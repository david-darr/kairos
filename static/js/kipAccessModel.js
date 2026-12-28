// "Let Kip look, not touch" (Kip K7 UI, 2026-12-06), as data. Pure: no DOM, no network; tested by scripts/test_kip_access_model.cjs.
// kipAccess.js reads GET /api/front-desk/access (routes/front_desk_watch_routes.py) and draws these.

export const READS = [['mail', 'Mail'], ['calendar', 'Calendar'], ['files', 'Files'], ['contacts', 'Contacts']];
// What is ticked before the person touches anything: Contacts is opt-in.
export const DEFAULT_READS = ['mail', 'calendar', 'files'];
export const PROVIDERS = [
  { id: 'google', title: 'Google', letter: 'G', note: 'Gmail, Google Calendar, Drive and Contacts.' },
  { id: 'microsoft', title: 'Microsoft 365', letter: 'M', note: 'Outlook, Calendar, OneDrive and Contacts.' }];

const label = key => (READS.find(([id]) => id === key) || [key, key])[1];

// "Mail, Calendar" for what Kip may read on an account right now (the provider's permission and Kip's own switch both on).
export function readsLine(account) {
  const on = READS.map(([key]) => key).filter(key => account?.read?.[key] && account?.switches?.[key]);
  return on.length ? on.map(label).join(', ') : 'Nothing switched on';
}

// One card per provider: whether it can be signed in at all, the one-time setup note when it cannot, the admin's pointer, and the accounts
// already connected.
export function providerCards(status) {
  const providers = status?.providers || {};
  return PROVIDERS.map(meta => {
    const item = providers[meta.id] || {};
    const accounts = (Array.isArray(item.accounts) ? item.accounts : []).map(row => ({
      id: String(row.id || ''), address: String(row.address || ''), line: readsLine(row), error: row.error ? String(row.error) : '' }));
    const blocked = (Array.isArray(item.blocked) ? item.blocked : []).map(entry => String(entry?.message || entry || '')).filter(Boolean);
    return { ...meta, configured: item.configured !== false, setupNote: item.configured === false ? String(item.message || 'This needs a one-time setup first') : '',
      adminLink: item.configured === false && item.setup ? String(item.setup) : '', canAsk: item.configured === false && !item.setup, accounts, blocked };
  });
}

// The words on a card's Connect button.
export const connectLabel = card => (card.accounts.length ? 'Add another account' : 'Connect');

// The request body for one Connect: only the ticked boxes, in the card's own order, and never an empty list.
export function startBody(picks) {
  const wanted = new Set(picks || []);
  return { reads: READS.map(([key]) => key).filter(key => wanted.has(key)) };
}

// How many accounts Kip can see across both providers.
export const connectedCount = status => providerCards(status).reduce((sum, card) => sum + card.accounts.length, 0);

// Whether a refreshed status shows something new compared with an earlier count (a sign-in finished in the browser).
export const gained = (before, status) => connectedCount(status) > before;

// Kip's full access (David, 2026-12-17: on by default; the owner's own switch, POST /api/front-desk/companion {full_access}). Kip
// himself cannot change it. Read from GET /api/front-desk/companion: on unless it says false.
// The words name Kip as the person named him, like the rest of the sheet.
export const FULL_ACCESS = {
  title: 'Full access',
  detail: (name = 'Kip') => `${name} can read and prompt your chats, change your settings and your bots' settings, and use every inbox you allow. It still asks about money, deleting for good, sign-ins, public links, calls to other people and a few other things.` };
export const fullAccessOn = companion => companion?.full_access !== false;
