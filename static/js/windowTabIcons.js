// The window tabs' icons (2026-12-10): one small line icon per kind of page, in the top bar's own 16 px, 1.7 line. A tab's
// kind comes from routes.js routeLook (its `icon`): a page id (calendar, notes, ...) or an item kind (chat, make, bot, ...).
// Static markup only: never a tab's or a page's own markup.
const svg = body => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const CHAT = svg('<path d="M5 5h14a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 17h-8l-4.5 3.5V17H5a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 5 5z"/>');
const ICONS = {
  home: svg('<path d="M4 11 12 4l8 7"/><path d="M6 9.5V20h12V9.5"/>'),
  chat: CHAT,
  chats: CHAT,
  project: svg('<path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2h8a1.5 1.5 0 0 1 1.5 1.5V18a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18z"/>'),
  calendar: svg('<rect x="4" y="5.5" width="16" height="14.5" rx="2"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>'),
  notes: svg('<path d="M6.5 3.5h8l4 4V20a.5.5 0 0 1-.5.5H6.5A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1.5-1.5z"/><path d="M14 3.5V8h4.5M8.5 12.5h7M8.5 16h5"/>'),
  library: svg('<path d="M5 4.5v15M9.5 4.5v15M14 5.2l4.6 14.1"/>'),
  email: svg('<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="m4 7 8 6 8-6"/>'),
  tasks: svg('<path d="M9 6.5h11M9 12h11M9 17.5h11"/><path d="M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01"/>'),
  make: svg('<path d="m12 3 9 5-9 5-9-5 9-5z"/><path d="m3 13 9 5 9-5"/>'),
  design: svg('<path d="m12 3 9 5-9 5-9-5 9-5z"/><path d="m3 13 9 5 9-5"/>'),
  bot: svg('<rect x="4.5" y="8" width="15" height="11" rx="3"/><path d="M12 4.5V8M9 13h.01M15 13h.01"/>'),
  botsHome: svg('<rect x="4.5" y="8" width="15" height="11" rx="3"/><path d="M12 4.5V8M9 13h.01M15 13h.01"/>'),
  archived: svg('<rect x="3.5" y="4.5" width="17" height="4.5" rx="1"/><path d="M5 9v9.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V9M10 13h4"/>'),
  inbox: svg('<path d="M3.5 13.5h5l1.5 2.5h4l1.5-2.5h5"/><path d="M5.5 5.5h13l2 8v4.5a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5v-4.5z"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  kip: svg('<rect x="4.5" y="6" width="15" height="13" rx="5"/><path d="M9.5 12v1.5M14.5 12v1.5"/>'),
  forge: svg('<path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14"/>'),
  'tool-store': svg('<path d="M5 8h14l-1 11.5H6z"/><path d="M9 8V6.5a3 3 0 0 1 6 0V8"/>'),
  cookbook: svg('<path d="M6 4.5h11a1 1 0 0 1 1 1V20H7a1.5 1.5 0 0 1-1.5-1.5v-13a1 1 0 0 1 .5-1z"/><path d="M5.5 17.5A1.5 1.5 0 0 1 7 16h11"/>'),
  browse: svg('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.6 3.5 5.5 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.5-3.5-8.5s1-5.9 3.5-8.5z"/>'),
  sparkles: svg('<path d="M12 4l1.6 4.4L18 10l-4.4 1.6L12 16l-1.6-4.4L6 10l4.4-1.6z"/><path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>'),
  clock: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
  users: svg('<circle cx="9" cy="8" r="3.5"/><path d="M3 19.5c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M15.5 4.8a3.5 3.5 0 0 1 0 6.4M18 14.5c1.8.7 3 2.4 3 5"/>'),
  sliders: svg('<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>'),
  settings: svg('<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3.9a7 7 0 0 0-2-1.2L14.2 3h-4l-.4 2.6a7 7 0 0 0-2 1.2l-2.3-.9-2 3.4 2 1.5a7 7 0 0 0 0 2.4l-2 1.5 2 3.4 2.3-.9a7 7 0 0 0 2 1.2l.4 2.6h4l.4-2.6a7 7 0 0 0 2-1.2l2.3.9 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z"/>'),
  tab: svg('<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M3.5 9h17"/>'),
};
const ALIASES = { botsAutomations: 'tasks', botsMake: 'plus', botsMakeDefaults: 'plus', botsArchived: 'archived', botsTemplates: 'sparkles', botsInbox: 'inbox', botsSettings: 'sliders', botsNewRoom: 'users', botsShell: 'bot', botsRoom: 'bot', botsTeamMap: 'bot', agents: 'bot', forgeHome: 'forge', forgeShell: 'forge', forgeSession: 'forge', swarm: 'bot' };

// 2.4.0 Bots pages as drawn (bots_redesign): Automations wears a clock.
const DRAWN = { botsAutomations: 'clock' };
const drawn = () => typeof document !== 'undefined' && document.documentElement?.classList?.contains('bots-v24');
export const tabIcon = kind => ICONS[kind] || (drawn() && ICONS[DRAWN[kind]]) || ICONS[ALIASES[kind]] || ICONS.tab;

export const ICON_CLOSE = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
export const ICON_PLUS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
export const ICON_CHEVRON = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
export const ICON_TABS = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="8" width="18" height="12" rx="2"/><path d="M6 8V5.5A1.5 1.5 0 0 1 7.5 4h9A1.5 1.5 0 0 1 18 5.5V8"/></svg>';
export const ICON_GRIP = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>';
export const ICON_GO = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
export const ICON_COPY = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg>';
// What a tab's state dot says, in words (the hover card, the shelf, the switcher).
export const STATE_WORDS = { working: 'Working', attention: 'Needs you' };

// A tab's name. Library's sections all title themselves "Library", so two Library tabs would read the same: a section's tab
// takes the section's name instead (Library itself, its documents and All keep "Library").
const LIBRARY_NAMES = { makes: 'Makes', designs: 'Designs', vault: 'Vault', google: 'Google Drive', microsoft: 'Microsoft 365' };
export function tabName(tab) {
  const section = /^\/library\/([a-z]+)\/?$/.exec(tab?.route || '')?.[1];
  if (section && LIBRARY_NAMES[section] && (!tab.title || tab.title === 'Library')) return LIBRARY_NAMES[section];
  return tab?.title || tab?.route || '';
}
