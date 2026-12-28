// Page addresses (routes plan, 2026-12-09): every page and item has its own address, so a reload, a restart or a
// remote browser stays where it was. Pure: no DOM, no storage, no fetch, so Node tests it (scripts/test_routes.cjs).
//
//   parseRoute(url, origin)  -> what an address opens: { kind, tab, options, settings, chatWindow, canonical, ... }
//   formatRoute(tab, options) -> the address of a page (a path plus maybe a query), or null for one with none
//
// Built-in pages sit at the root; installed tabs under /tab/<slug>, so a tab can never shadow a page or a server path.
// Old links (?chat=, ?agent=, ?ring=, ?view=, ?window=chat&session=, #/library/makes/<id>, ...) keep working forever:
// parseRoute reads them as kind 'legacy' with the new address in `canonical`.
import { normalizeBotsTarget, notificationTarget, panelSection, targetId } from './botsNavigation.js';

export const ID12 = /^[a-f0-9]{12}$/;
const RING = /^[0-9a-f]{32}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SLUG = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;           // an installed tab (core/custom_tabs.py _TAB_SLUG)
const SETTINGS_SECTION = /^[a-z0-9][a-z0-9-]{0,47}$/;  // a Settings page id (views/settings.js SECTION_GROUPS)
const TAB_PATH = /^[A-Za-z0-9_-]{1,128}$/;             // what an installed tab puts after its slug (one segment)
export const LIBRARY_SECTIONS = ['all', 'overview', 'documents', 'sources', 'vault', 'google', 'microsoft', 'makes', 'designs'];
// A Library tab's item (Library Redesign phase 2, 2026-12-10): a Vault note, a Drive doc, a chat's file or a Library document,
// carried in the section's query so each open item keeps an address.
const VAULT_PATH = /^[^\0\\]{1,400}$/;           // a note's path inside the Vault (the server checks it stays inside)
const DRIVE_ID = /^[A-Za-z0-9_-]{1,160}$/;
const FILE_NAME = /^[^\0/\\]{1,200}$/;
const LEGACY_VIEWS = ['chat', 'home', 'library', 'notes', 'tasks', 'calendar'];

// The simple pages: id <-> path. Aliases are the old or other words people may type.
const SIMPLE = { notes: '/notes', email: '/email', tasks: '/automations', cookbook: '/cookbook', browse: '/browse',
  botsHome: '/bots', botsAutomations: '/bots/automations', botsMake: '/bots/new', botsMakeDefaults: '/bots/new/defaults', botsArchived: '/bots/archived', botsTemplates: '/bots/templates', botsInbox: '/bots/inbox', botsSettings: '/bots/settings', botsNewRoom: '/bots/rooms/new', forgeHome: '/forge' };
const ALIASES = { '/mail': 'email', '/tasks': 'tasks', '/home': 'home' };
// Tab ids that are built in. Anything else slug-shaped is an installed tab.
export const BUILT_IN = new Set(['home', 'chat', 'notes', 'library', 'calendar', 'email', 'tasks', 'tool-store', 'cookbook', 'kip',
  'botsHome', 'botsShell', 'botsAutomations', 'botsMake', 'botsMakeDefaults', 'botsArchived', 'botsTemplates', 'botsInbox', 'botsSettings', 'botsNewRoom', 'botsRoom', 'botsTeamMap', 'swarm', 'forgeHome', 'forgeShell', 'forgeSession',
  'browse', 'mobileLaunch', 'design', 'agents', 'settings']);

const clean = (value, pattern) => typeof value === 'string' && pattern.test(value) ? value : undefined;
const query = pairs => {
  const search = new URLSearchParams();
  for (const [key, value] of pairs) if (value) search.set(key, value);
  const text = search.toString();
  return text ? `?${text}` : '';
};

// The address of a page, or null when it has none (Settings is an overlay: settingsRoute below).
export function formatRoute(tab, options = {}) {
  options = options && typeof options === 'object' ? options : {};
  if (tab === 'agents') { const { tab: next, ...rest } = normalizeBotsTarget('agents', options); return formatRoute(next, rest); }
  if (tab === 'design') return formatRoute('library', { ...options, section: 'designs' });
  if (tab === 'forgeSession') tab = 'forgeShell';
  if (Object.hasOwn(SIMPLE, tab)) return SIMPLE[tab];
  switch (tab) {
    case 'home': return '/';
    case 'chat': case 'mobileLaunch': {
      const session = clean(options.sessionId, ID12), project = clean(options.projectId, ID12);
      // No ?message= here on purpose: a plain chat's messages have no ids to land on (only a bot's do: bot_message_id),
      // so a chat's address is the chat. A message id on a link is still read (below) and kept for a bot's chat.
      if (session) return `/chats/${session}`;
      if (project) return `/projects/${project}`;
      return '/chats';
    }
    case 'calendar': return clean(options.day, DAY) ? `/calendar/${options.day}` : '/calendar';
    case 'tool-store': return '/tool-store' + query([['q', typeof options.query === 'string' ? options.query.slice(0, 200) : ''],
      ['category', typeof options.category === 'string' ? options.category.slice(0, 80) : '']]);
    case 'library': {
      const section = LIBRARY_SECTIONS.includes(options.section) ? options.section : '';
      if (section === 'makes' && clean(options.makeId, ID12)) return `/library/makes/${options.makeId}`;
      if (section === 'designs' && clean(options.designId, ID12)) return `/library/designs/${options.designId}`;
      if (section === 'vault' && clean(options.vaultPath, VAULT_PATH)) return `/library/vault${query([['note', options.vaultPath]])}`;
      if (section === 'vault' && options.vaultMode === 'map') return '/library/vault/map';
      if (section === 'sources' && clean(options.driveId, DRIVE_ID)) return `/library/sources${query([['drive', options.driveId]])}`;
      if (section === 'sources' && clean(options.chatId, ID12) && clean(options.fileName, FILE_NAME))
        return `/library/sources${query([['chat', options.chatId], ['file', options.fileName]])}`;
      if (section === 'documents' && clean(options.docId, ID12)) return `/library/documents${query([['doc', options.docId]])}`;
      return section ? `/library/${section}` : '/library';
    }
    case 'kip': return clean(options.sessionId, TAB_PATH) ? `/kip/chats/${options.sessionId}` : '/kip';
    case 'botsShell': {
      const agent = targetId(options.agentId);
      if (!agent) return '/bots';
      const panel = options.panel === true ? '' : panelSection(options.panel);
      if (options.panel && panel !== undefined) return `/bots/${agent}/settings${panel ? `/${panel}` : ''}`;
      const session = targetId(options.sessionId);
      return `/bots/${agent}` + (session ? `/chats/${session}` : '') + query([['message', session && targetId(options.messageId)]]);
    }
    case 'botsRoom': {
      const room = targetId(options.roomId), thread = targetId(options.threadId);
      if (!room) return '/bots';
      return `/bots/rooms/${room}` + (thread ? `/threads/${thread}` : '') + query([['message', targetId(options.messageId)]]);
    }
    case 'botsTeamMap': return targetId(options.departmentId) ? `/bots/team/${options.departmentId}` : '/bots/team';
    case 'forgeShell': {
      if (clean(options.sessionId, ID12)) return `/forge/sessions/${options.sessionId}`;
      if (clean(options.projectId, ID12)) return `/forge/projects/${options.projectId}`;
      return '/forge';
    }
    case 'swarm': return targetId(options.systemId) && options.systemId !== 'new' ? `/teams/${options.systemId}` : '/teams';
    default: break;
  }
  if (typeof tab !== 'string' || BUILT_IN.has(tab) || !SLUG.test(tab)) return null;
  const rest = clean(options.tabPath, TAB_PATH) || (tab === 'studio' ? clean(options.videoId, ID12) : undefined);
  return `/tab/${tab}` + (rest ? `/${rest}` : '');
}

export function settingsRoute(section) {
  return clean(section, SETTINGS_SECTION) ? `/settings/${section}` : '/settings';
}

// A pop-out chat window's address (electron/chat-windows.js loads it; its guard accepts only this shape).
export const chatWindowRoute = sessionId => clean(sessionId, ID12) ? `/chats/${sessionId}?window=chat` : null;

const page = (tab, options = {}) => ({ kind: 'page', tab, options });

// One address (path and query, no origin) -> the page it names, or null when the path is not a page we know.
function parsePath(pathname, params) {
  if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.slice(0, -1);
  if (Object.hasOwn(ALIASES, pathname)) return page(ALIASES[pathname]);
  for (const [tab, path] of Object.entries(SIMPLE)) if (path === pathname) return page(tab);
  const parts = pathname.split('/').slice(1);
  const [head, a, b, c, d] = parts;
  const n = parts.length;
  const message = targetId(params.get('message'));
  switch (head) {
    case '': return n === 1 ? page('home') : null;
    case 'chats':
      if (n === 1) return page('chat');
      if (n === 2 && ID12.test(a)) return page('chat', { sessionId: a, ...(message ? { messageId: message } : {}) });
      return null;
    case 'projects': return n === 2 && ID12.test(a) ? page('chat', { projectId: a }) : null;
    case 'calendar':
      if (n === 1) return page('calendar');
      return n === 2 && DAY.test(a) ? page('calendar', { day: a }) : null;
    case 'tool-store': {
      if (n !== 1) return null;
      const options = {};
      const q = params.get('q'), category = params.get('category');
      if (q) options.query = q.slice(0, 200);
      if (category) options.category = category.slice(0, 80);
      return page('tool-store', options);
    }
    case 'library':
      if (n === 1) return page('library');
      if (n === 2 && LIBRARY_SECTIONS.includes(a)) {
        const item = {};
        const note = params.get('note'), drive = params.get('drive'), chat = params.get('chat'), file = params.get('file'), doc = params.get('doc');
        if (a === 'vault' && VAULT_PATH.test(note || '')) item.vaultPath = note;
        if (a === 'sources' && DRIVE_ID.test(drive || '')) item.driveId = drive;
        else if (a === 'sources' && ID12.test(chat || '') && FILE_NAME.test(file || '')) Object.assign(item, { chatId: chat, fileName: file });
        if (a === 'documents' && ID12.test(doc || '')) item.docId = doc;
        return page('library', { section: a, ...item });
      }
      if (n === 3 && a === 'makes' && ID12.test(b)) return page('library', { section: 'makes', makeId: b });
      if (n === 3 && a === 'vault' && b === 'map') return page('library', { section: 'vault', vaultMode: 'map' });
      if (n === 3 && a === 'designs' && ID12.test(b)) return page('library', { section: 'designs', designId: b });
      return null;
    case 'kip':
      if (n === 1) return page('kip');
      return n === 3 && a === 'chats' && TAB_PATH.test(b) ? page('kip', { sessionId: b }) : null;
    case 'bots': {
      if (a === 'rooms') {
        if (!targetId(b) || !(n === 3 || (n === 5 && c === 'threads' && targetId(d)))) return null;
        return page('botsRoom', { roomId: b, ...(n === 5 ? { threadId: d } : {}), ...(message ? { messageId: message } : {}) });
      }
      if (a === 'team') {
        if (n === 2) return page('botsTeamMap');
        return n === 3 && targetId(b) ? page('botsTeamMap', { departmentId: b }) : null;
      }
      if (!targetId(a)) return null;
      if (n === 2) return page('botsShell', { agentId: a });
      if (n === 4 && b === 'chats' && targetId(c)) return page('botsShell', { agentId: a, sessionId: c, ...(message ? { messageId: message } : {}) });
      if (b === 'settings' && (n === 3 || n === 4)) {
        const panel = n === 4 ? panelSection(c) : 'overview';
        return panel ? page('botsShell', { agentId: a, panel }) : null;
      }
      return null;
    }
    case 'forge':
      if (n === 3 && a === 'sessions' && ID12.test(b)) return page('forgeShell', { sessionId: b });
      if (n === 3 && a === 'projects' && ID12.test(b)) return page('forgeShell', { projectId: b });
      return null;
    case 'teams':
      if (n === 1) return page('swarm');
      return n === 2 && targetId(a) ? page('swarm', { systemId: a }) : null;
    case 'settings':
      if (n === 1) return { kind: 'settings', settings: '' };
      return n === 2 && SETTINGS_SECTION.test(a) ? { kind: 'settings', settings: a } : null;
    case 'tab': {
      if (!SLUG.test(a || '') || BUILT_IN.has(a) || n > 3 || (n === 3 && !TAB_PATH.test(b))) return null;
      const options = n === 3 ? { tabPath: b } : {};
      if (a === 'studio' && n === 3 && ID12.test(b)) options.videoId = b;
      return page(a, options);
    }
    default: return null;
  }
}

// The old link forms, all on "/" with a query, or a hash. Returns null when the address carries none of them.
function parseLegacy(link, origin) {
  const params = link.searchParams;
  const hash = link.hash;
  if (link.pathname === '/' && params.get('window') === 'chat') {
    const id = clean(params.get('session'), ID12);
    return id ? { kind: 'legacy', tab: 'chat', options: { sessionId: id }, chatWindow: true } : { kind: 'unknown' };
  }
  let match;
  if ((match = /^#\/(?:design|library\/designs)\/([a-f0-9]{12})$/.exec(hash))) return { kind: 'legacy', tab: 'library', options: { section: 'designs', designId: match[1] } };
  if ((match = /^#\/library\/makes\/([a-f0-9]{12})$/.exec(hash))) return { kind: 'legacy', tab: 'library', options: { section: 'makes', makeId: match[1] } };
  if ((match = /^#\/studio(?:\/([a-f0-9]{12}))?$/.exec(hash))) return { kind: 'legacy', tab: 'studio', options: match[1] ? { videoId: match[1] } : {} };
  if (link.pathname !== '/' || !link.search) return null;
  // A ringing bot: answered once by the app (ringHost.js); then the bot opens like any bot link.
  const ring = params.get('ring');
  if (ring !== null) {
    const exp = params.get('exp');
    const rest = new URL(link.href); rest.searchParams.delete('ring'); rest.searchParams.delete('exp');
    const then = parseLegacy(rest, origin);
    return { kind: 'legacy', ring: RING.test(ring) ? ring : null, exp: exp && /^\d{1,12}$/.test(exp) ? exp : null,
      tab: then?.tab || 'home', options: then?.options || {}, ...(then?.lookup ? { lookup: then.lookup } : {}) };
  }
  const bots = notificationTarget(link.href, origin);
  if (bots && bots.tab !== 'chat') { const { tab, ...options } = bots; return { kind: 'legacy', tab, options }; }
  // A plain chat link: the app looks the chat up, since a bot's or Forge's chat opens in its own place.
  if (bots && bots.tab === 'chat') return ID12.test(bots.sessionId) ? { kind: 'legacy', tab: 'chat', options: { sessionId: bots.sessionId }, lookup: bots.sessionId } : { kind: 'unknown' };
  if (params.get('newchat') === '1') return { kind: 'legacy', tab: 'chat', options: { mobileNew: true } };
  if (params.has('view')) {
    const view = params.get('view');
    return LEGACY_VIEWS.includes(view) ? { kind: 'legacy', tab: view, options: {} } : { kind: 'legacy', tab: 'home', options: {}, unknown: true };
  }
  if (['chat', 'agent', 'room', 'department', 'thread', 'message', 'session'].some(key => params.has(key))) return { kind: 'unknown' };
  return null;
}

// What an address opens. `url` may be absolute or relative to `origin`.
//   kind 'page':     a page address; `canonical` is its tidy form (aliases and trailing slashes folded)
//   kind 'settings': Settings over the page underneath (`settings` = section id or '')
//   kind 'legacy':   an old link form; `canonical` is the new address to show once it has opened
//   kind 'unknown':  nothing we know (the app opens Home with a note); `foreign` when not this origin at all
// `chatWindow` is true for a popped-out chat window (/chats/<id>?window=chat or the old form).
export function parseRoute(url, origin) {
  let link;
  try { link = new URL(url, origin); } catch { return { kind: 'unknown', foreign: true }; }
  if (link.origin !== origin || link.username || link.password) return { kind: 'unknown', foreign: true };
  const legacy = parseLegacy(link, origin);
  if (legacy) {
    if (legacy.kind === 'unknown') return { kind: 'unknown', canonical: '/' };
    const canonical = legacy.chatWindow ? chatWindowRoute(legacy.options.sessionId) : formatRoute(legacy.tab, legacy.options) || '/';
    return { chatWindow: false, ...legacy, canonical };
  }
  const found = parsePath(link.pathname, link.searchParams);
  if (!found) return { kind: 'unknown', canonical: '/' };
  if (found.kind === 'settings') return { ...found, chatWindow: false, canonical: settingsRoute(found.settings) };
  const chatWindow = link.searchParams.get('window') === 'chat' && found.tab === 'chat' && !!found.options.sessionId;
  const canonical = chatWindow ? chatWindowRoute(found.options.sessionId) : formatRoute(found.tab, found.options);
  return { ...found, chatWindow, canonical };
}

// The path and query of an address, for comparing two of them.
export function routeKey(url, origin = 'http://kairos.invalid') {
  try { const link = new URL(url, origin); return link.pathname + link.search; } catch { return ''; }
}

// A window tab's look from its address (the strip draws these): a label and an icon kind. Views refine the label
// (a chat's title, a bot's name) once the page has loaded.
const LABELS = { home: 'Home', chat: 'Chats', notes: 'Notes', library: 'Library', calendar: 'Calendar', email: 'Email', tasks: 'Automations',
  'tool-store': 'Tool Store', cookbook: 'Cookbook', kip: 'Kip', botsHome: 'Bots', botsShell: 'Bot', botsAutomations: 'Bot automations', botsMake: 'New bot', botsMakeDefaults: 'New-bot defaults', botsArchived: 'Archived', botsTemplates: 'Templates', botsInbox: 'Inbox', botsSettings: 'Bots settings', botsNewRoom: 'New room',
  botsRoom: 'Room', botsTeamMap: 'Team map', swarm: 'Teams', forgeHome: 'Forge', forgeShell: 'Forge', browse: 'Browse' };
// The window was opened on the address another account left it on (the desktop app restores its last address; a
// session that ended leaves its address under the sign-in screen): that page is not this account's, so it opens Home.
// `saved` is { address, account } as router.js keeps it. A link someone opened on purpose is a different address.
export function foreignRestore(saved, canonical, account) {
  if (!saved || typeof saved.address !== 'string' || typeof saved.account !== 'string') return false;
  if (!canonical || canonical === '/' || saved.address !== canonical) return false;
  return saved.account !== account;
}

export function routeLook(url, origin = 'http://kairos.invalid') {
  const route = parseRoute(url, origin);
  if (route.kind === 'settings') return { label: 'Settings', icon: 'settings' };
  if (route.kind !== 'page' && route.kind !== 'legacy') return { label: 'Home', icon: 'home' };
  const { tab, options } = route;
  if (tab === 'chat' && options.sessionId) return { label: 'Chat', icon: 'chat' };
  if (tab === 'chat' && options.projectId) return { label: 'Project', icon: 'project' };
  if (tab === 'library' && options.makeId) return { label: 'Make', icon: 'make' };
  if (tab === 'library' && options.designId) return { label: 'Design', icon: 'design' };
  if (tab === 'botsShell') return { label: 'Bot', icon: 'bot' };
  if (tab === 'forgeShell') return { label: 'Forge', icon: 'forge' };
  if (!BUILT_IN.has(tab)) return { label: tab.charAt(0).toUpperCase() + tab.slice(1), icon: 'tab' };
  return { label: LABELS[tab] || 'Home', icon: tab === 'chat' ? 'chats' : tab };
}
