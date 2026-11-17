// Home lifecycle and data-gating checks without Electron or network requests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
class Node {
  constructor(tag, attrs = {}, children = []) {
    this.tag = tag; this.parentElement = null; this.children = []; this.dataset = {}; this.hidden = false; this.textContent = '';
    const classes = new Set((attrs.class || '').split(' ').filter(Boolean));
    this.classList = { contains: c => classes.has(c), add: c => classes.add(c), remove: (...cs) => cs.forEach(c => classes.delete(c)), toggle: (c, on) => on ? classes.add(c) : classes.delete(c) };
    this.properties = new Map(); this.attributes = new Map();
    this.style = { setProperty: (k, v) => this.properties.set(k, v), removeProperty: k => this.properties.delete(k) };
    Object.assign(this, Object.fromEntries(Object.entries(attrs).filter(([k]) => k !== 'class')));
    for (const [key, value] of Object.entries(attrs)) if (key.startsWith('data-')) this.dataset[key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
    this.append(...children);
  }
  append(...nodes) { for (const node of nodes) { node.remove(); this.children.push(node); node.parentElement = this; } }
  prepend(...nodes) { this.append(...nodes); this.children = [...nodes, ...this.children.filter(n => !nodes.includes(n))]; }
  replaceChildren(...nodes) { this.children.forEach(n => n.parentElement = null); this.children = []; this.append(...nodes); }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(n => n !== this); this.parentElement = null; }
  before(node) { const p = this.parentElement, i = p.children.indexOf(this); node.remove(); p.children.splice(i, 0, node); node.parentElement = p; }
  after(node) { const p = this.parentElement, i = p.children.indexOf(this); node.remove(); p.children.splice(i + 1, 0, node); node.parentElement = p; }
  matches(selector) { return selector.split(',').some(s => { s = s.trim(); if (s.startsWith('[data-home-section=')) return this.dataset.homeSection === s.slice(19, -1); return s[0] === '.' ? this.classList.contains(s.slice(1)) : this.tag === s; }); }
  querySelector(selector) {
    if (selector.includes(' ')) { const [first, ...rest] = selector.split(' '); return this.querySelector(first)?.querySelector(rest.join(' ')); }
    for (const child of this.children) { if (child.matches(selector)) return child; const result = child.querySelector(selector); if (result) return result; }
    return null;
  }
  addEventListener(type, fn) { (this.listeners ||= new Map()).set(type, fn); }
  focus() { document.activeElement = this; }
  get childElementCount() { return this.children.length; }
  get isConnected() { return this === document.body || !!this.parentElement?.isConnected; }
  setAttribute(k, v) { this.attributes.set(k, v); }
  removeAttribute(k) { this.attributes.delete(k); }
}
const el = (tag, attrs, children) => new Node(tag, attrs, children);
let on = true, listener;
const phone = { matches: false, addEventListener() {}, removeEventListener() {} };
// 2026-11-17: each media query answers for itself, so the reduced-motion query is false and the real fold runs.
const reduced = { matches: false, addEventListener() {}, removeEventListener() {} };
const document = new EventTarget();
document.documentElement = { classList: { contains: () => on } };
document.createComment = () => el('comment');
const order = ['needs', 'botfeed', 'working', 'models', 'chats', 'schedule', 'system', 'stats', 'projects', 'agents', 'activity', 'store'];
let layout = { home: order, hiddenHome: order.slice(6) };
const data = {};
const content = el('div'), banner = el('div', { class: 'dashboard-core' }), mascot = el('kairos-mascot'), header = el('header', { class: 'dashboard-header' }), next = el('span', { class: 'dashboard-next' }), hero = el('section', { class: 'dashboard-hero' }, [banner, header, mascot, next]), grid = el('div');
document.body = el('body'); document.body.append(content);
content.append(hero, grid);
const parts = {};
for (const id of order.filter(id => !['needs', 'working', 'botfeed'].includes(id))) parts[id] = el('section', { 'data-home-section': id }, [el('div', { class: 'dashboard-section-header' }, [el('h2'), el('button', { textContent: 'arrow' })])]);
const stored = new Map();
const context = {
  document, el, console, CustomEvent, setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame: cb => setTimeout(cb, 0), Date, Set, Map, WeakSet, Number, JSON, matchMedia: query => (/max-width/.test(query) ? phone : reduced),
  localStorage: { getItem: k => stored.get(k), setItem: (k, v) => stored.set(k, v), removeItem: k => stored.delete(k) },
  HOME_SECTIONS: order.map(id => ({ id })), getLayout: () => structuredClone(layout), saveLayout: x => { layout = x; },
  homeLayout: () => ({ order: layout.home, hidden: layout.hiddenHome }), resetHomeLayout() {},
  knownHomeCards: () => ['tab:crm:follow-ups', 'tab:crm:open-count'].map(id => ({ id, title: id, tab_name: 'CRM' })),
  subscribeActivity: cb => { listener = cb; cb({ need: [], work: [] }); return () => { listener = null; }; },
  createMascot: () => el('kip'), agentAvatar: () => el('bot-kip'),
  getAppearance: () => ({ kip: 'halftone' }), openKipMenu() {}, showKip() {}, KIP_STYLE_NAMES: { halftone: 'Halftone' },
  ICONS: { calendar: '', settings: '', plus: '', bell: '', more: '', chats: '', tasks: '' },
  chatStream: { listInFlight: () => [], subscribeAll: () => () => {} },
  pill: x => el('button', { textContent: x.text, kind: x.kind, onclick: x.onClick }),
  dotMatrix: x => el('matrix', { cells: x.cells }),
  usageCard: x => el('usage', { models: x.models }),
};
let source = fs.readFileSync('static/js/redesignHome.js', 'utf8').replace(/^import .*;\r?\n/gm, '').replace(/export function /g, 'function ');
// Expose internal arrangement operations for contract checks using the real code.
source = source.replace('return { arrange, update(key)', 'return { arrange, swap, sheetRows, update(key)');
vm.createContext(context);
// Home's usage chips read quotas through quotaReadings.js (no imports of its own), run here as the real code.
vm.runInContext(fs.readFileSync('static/js/quotaReadings.js', 'utf8').replace(/^export /gm, ''), context);
// Not now is kept by needsSnooze.js (no imports of its own), run here as the real code against this page's storage.
vm.runInContext(fs.readFileSync('static/js/needsSnooze.js', 'utf8').replace(/^export /gm, ''), context);
vm.runInContext('this.isSnoozed = isSnoozed; this.reloadSnoozes = reloadForTest; this.snoozeKey = storageKey;', context);
vm.runInContext(source + '\nthis.mount = mountRedesignHome; this.ensure = ensureArrangement; this.legacySnapshot = legacySnapshot; this.snapshot = snapshot;', context);
const initialLayout = structuredClone(layout);
layout = { home: ['tab:crm:follow-ups', ...order], hiddenHome: [] };
stored.set('kairos:redesign-home-auto', context.legacySnapshot(layout));
const oldMixed = structuredClone(layout); context.ensure();
assert.deepEqual(layout, oldMixed, 'Legacy auto marker cannot overwrite a saved mixed tab arrangement');
stored.clear(); layout = initialLayout;
let ui;
const arrange = () => ui.arrange(layout.home, layout.hiddenHome);
ui = context.mount({ content, hero, grid, parts, data: () => data, rearrange: arrange });
arrange();
// 2026-11-17: Home is two columns (main, side; This week sits in the side column) and the Systems strip. There is no hero card.
const inGrid = node => { for (let n = node; n; n = n.parentElement) if (n === grid) return true; return false; };
const colMain = () => grid.children[0], colSide = () => grid.children[1];
assert.equal(hero.parentElement, null, 'Desktop has no hero card');
assert.deepEqual(grid.children.map(n => n === parts.system ? 'system' : n.classList.contains('hm-col-main') ? 'main' : n.classList.contains('hm-col-side') ? 'side' : '?'),
  ['main', 'side', 'system'], 'Desktop grid: the two columns, then the Systems strip');
assert.equal(header.parentElement, null); assert.equal(next.parentElement, null, 'No Classic status or next line inside redesigned hero');
assert.ok(!mascot.attributes.has('follow-pointer'), 'No hero, so no pointer tracking');
assert.ok(banner.parentElement && banner.parentElement !== hero && banner.parentElement.hidden === true, 'The halftone banner is parked out of sight, still connected for its painter');
assert.equal(content.children[2]?.classList.contains('hm-tiles'), true, 'The stat tiles sit under the title row and the chips');
assert.equal(parts.system.parentElement, grid, 'Systems is always present, even if hidden in saved layout');
assert.equal(grid.querySelector('usage'), null, 'No usage placeholder');
assert.ok(!inGrid(parts.chats), 'No recent-chats placeholder');
data.quotas = { providers: [], models: [] }; ui.update('quotas');
assert.equal(grid.querySelector('usage'), null, 'No connected model, no usage card');
data.quotas.models.push({ id: 'l1', name: 'qwen3', kind: 'local', status: 'connected', quota: null, recorded: { today_tokens: 0, week_tokens: 0, total_tokens: 0 } });
ui.update('quotas');
assert.equal(grid.querySelector('usage').models.length, 1, 'A local model without usage is still listed');
data.quotas.models.unshift({ id: 'g1', name: 'Antigravity', kind: 'antigravity_cli', provider: 'antigravity', status: 'connected', quota: { provider: 'antigravity', status: 'no_quota', windows: [] } });
data.quotas.models.unshift({ id: 'x1', name: 'Codex', kind: 'codex_cli', provider: 'codex', status: 'needs_sign_in', quota: { provider: 'codex', status: 'needs_sign_in', windows: [] } });
ui.update('quotas');
assert.deepEqual(grid.querySelector('usage').models.map(m => m.id), ['x1', 'g1', 'l1'], 'Signed-out and quota-less subscriptions are items, in the order the route gives');
listener({ need: [{ title: 'Question', detail: 'Please choose', action: 'Reply', go() {}, agent: { id: 'a' } }], work: [] });
assert.equal(hero.parentElement, null, 'Live need still draws no hero');
assert.equal(grid.querySelector('.hm-needrow').children[0].children[0].children[1].text, 'Kairos', 'A need names who it is from (the card header already says Needs you)');
assert.deepEqual(grid.querySelector('.hm-need-actions').children.map(b => b.kind), ['primary', 'soft'], 'Needs row: the action first in tab order, then Not now (drawn left of it)');
{ // One card, at most three rows; a report also offers Mark done after the two buttons.
  const rowsOf = () => grid.querySelector('[data-home-section=needs]').querySelector('.dashboard-section-body').children;
  const many = n => Array.from({ length: n }, (_, i) => ({ key: 'n' + i, title: 'Q' + i, detail: 'd', action: i === 1 ? 'Review' : 'Reply', go() {}, ...(i === 1 ? { done() {} } : {}) }));
  listener({ need: many(5), work: [] });
  assert.equal(rowsOf().length, 3, 'At most three needs rows are shown');
  assert.deepEqual(rowsOf()[1].querySelector('.hm-need-actions').children.map(b => b.text || b.textContent), ['Review', 'Not now', 'Mark done'], 'Review, Not now, then Mark done');
  assert.deepEqual(rowsOf()[0].querySelector('.hm-need-actions').children.map(b => b.text || b.textContent), ['Answer', 'Not now'], 'A question has Answer and Not now only');
  listener({ need: [{ title: 'Question', detail: 'Please choose', action: 'Reply', go() {}, agent: { id: 'a' } }], work: [] });
}
assert.equal(grid.querySelector('.hm-week'), null, 'A failed week read is hidden');
data.week = { start: '2026-10-19', end: '2026-10-25', totals: { chats: 3, agent_runs: 2, notes_done: 0 }, unavailable: ['notes_done'], busiest: 'Mon', slots: Array.from({ length: 14 }, (_, i) => ({ chats: i ? 0 : 3, agent_runs: i ? 0 : 2 })) };
ui.update('week');
const matrix = grid.querySelector('matrix');
assert.equal(matrix.cells.length, 84);
assert.equal(matrix.cells[0], 'empty');
assert.equal(matrix.cells[1], 'dim', 'Empty cells alternate sunk tones across columns');
assert.equal(matrix.cells[15], 'empty', 'Empty tones alternate across rows too');
assert.equal(matrix.cells[14], 'b');
assert.equal(matrix.cells[42], 'a', 'Chats stack from the bottom, agents above');
assert.equal(grid.querySelector('.hm-week-stats').children.length, 2, 'Unavailable notes are omitted');
const week = grid.querySelector('.hm-week');
assert.deepEqual(week.querySelector('.hm-week-days').children.map(n => n.text), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
assert.equal(week.querySelector('.hm-busiest').text, 'Busiest: Monday');
assert.equal(week.querySelector('.hm-week-range').text, 'Oct 19 \u2013 25');
data.week.unavailable = []; ui.update('week');
assert.equal(week.querySelector('.hm-week-stats').children.length, 3, 'Available notes done appear, including a real zero');
data.week.unavailable = ['notes_done']; ui.update('week');
grid.classList.remove('rd-stagger'); ui.update('week');
{ // Entrances play once per node, on arrival: a refresh adds the class to nothing that was already shown.
  const shown = () => [grid.querySelector('.hm-week'), ...colMain().children, ...colSide().children].filter(Boolean);
  shown().forEach(n => n.classList.remove('rd-arrive'));
  ui.update('week');
  assert.deepEqual(shown().filter(n => n.classList.contains('rd-arrive')), [], 'A data refresh never replays an entrance');
}
data.sessions = [{ id: 'chat' }]; ui.update('sessions');
assert.ok(inGrid(parts.chats) && colMain().children.includes(parts.chats), 'Recent chats appear with data, in the main column');
parts.schedule.append(el('button', { class: 'dashboard-row' })); ui.update('events');
assert.ok(colSide().children.includes(parts.schedule), 'Only filtered upcoming calendar rows appear, in the side column');
// 2026-11-17: the chips under the title, the bot faces, and the icon and working dot on Conversations.
{
  const chipsBox = content.querySelector('.hm-chips'), tilesBox = () => content.querySelector('.hm-tiles');
  assert.equal(chipsBox.hidden, true, 'No reading and no CRM task: no chips');
  data.quotas.models.unshift({ id: 'c1', name: 'Claude Code', kind: 'claude_cli', provider: 'claude', status: 'connected',
    quota: { provider: 'claude', status: 'ok', updated_at: Date.now() / 1000, windows: [{ name: '5-hour', used_percent: 22, resets_at: 0 }, { name: 'Weekly', used_percent: 64, resets_at: 0 }] } });
  ui.update('quotas');
  assert.equal(chipsBox.hidden, false);
  assert.equal(chipsBox.children.length, 1, 'One chip per subscription that has a reading (signed-out and quota-less ones are left out)');
  assert.deepEqual(chipsBox.children[0].children.map(n => n.text), [undefined, 'Claude', '64%'], 'The chip shows the window closest to its limit');
  data.events = [{ title: 'Report due', start: '2999-01-05', all_day: true }, { title: 'Old', start: '2000-01-01', all_day: true, completed: true }];
  ui.update('events');
  assert.equal(chipsBox.children.length, 1, 'The next event is a stat tile now, not a chip');
  assert.equal(tilesBox().children.find(t => t.dataset.tile === 'event').children[1].text, 'Next event');
  // Counted from the CRM card's own total (every open task due today), not from its five list rows.
  const overdueRows = Array.from({ length: 5 }, () => ({ badge: 'Overdue' }));
  data.tabCards = { cards: [{ slug: 'crm', kind: 'list', tab_name: 'CRM', rows: overdueRows }, { slug: 'crm', kind: 'stat', tab_name: 'CRM', value: 9, due_today: 7 }] };
  ui.update('tabCards');
  assert.equal(chipsBox.children[1].children[1].text, '7 due today · CRM', 'Even with five overdue rows, the count of tasks due today shows');
  // Any tab can report items due today; Home names no tab (test_tab_boundaries.py). One chip per tab.
  data.tabCards = { cards: [{ slug: 'crm', kind: 'stat', tab_name: 'CRM', value: 9, due_today: 7 }, { slug: 'school', kind: 'stat', tab_name: 'School', value: 3, due_today: 2 }] };
  ui.update('tabCards');
  assert.deepEqual([chipsBox.children[1].children[1].text, chipsBox.children[2].children[1].text], ['7 due today · CRM', '2 due today · School'], 'Each tab with items due today gets its own chip');
  data.tabCards = { cards: [{ slug: 'crm', kind: 'stat', tab_name: 'CRM', value: 9, due_today: 0 }] };
  ui.update('tabCards');
  assert.equal(chipsBox.children.length, 1, 'No CRM task due today: no CRM chip');
  data.events = null; data.tabCards = null; data.quotas.models.shift(); ui.update('events'); ui.update('tabCards'); ui.update('quotas');
  assert.equal(chipsBox.hidden, true, 'Chips hide again when their data goes');

  const chiprow = content.querySelector('.hm-chiprow');
  assert.equal(chiprow.hidden, true, 'No chips and no bots: the row is hidden');
  assert.ok(!colMain().children.some(n => n.classList.contains('hm-botrow')), 'The bot faces are not in the main column');
  const botBox = () => chiprow.children.find(n => n.classList.contains('hm-botrow') && !n.hidden);
  let botNode;
  let opened = null;
  document.addEventListener('jarvis:navigate', e => { opened = JSON.parse(JSON.stringify(e.detail)); });
  data.agents = [{ id: 'a3', name: 'Ledger', status: 'idle' }, { id: 'k', name: 'Kip', builtin: 'front_desk', status: 'idle' }, { id: 'a2', name: 'Scout', status: 'needs_you' }];
  ui.update('agents');
  botNode = botBox();
  assert.equal(botNode.hidden, false);
  assert.deepEqual(chiprow.children.map(n => n.classList.contains('hm-chips') ? 'chips' : 'bots'), ['chips', 'bots'], 'The bot faces follow the chips, in the same row');
  assert.equal(chiprow.hidden, false, 'Bots alone show the row');
  assert.deepEqual(botBox().children.map(b => b.children[1].text), ['Kip', 'Scout', 'Ledger', 'All bots'], 'Kip first, then who needs you, then the rest, then All bots');
  botBox().children[1].onclick();
  assert.deepEqual(opened, { tab: 'botsShell', agentId: 'a2' }, 'A face opens that bot’s page');
  botBox().children[3].onclick();
  assert.equal(opened.tab, 'botsHome', 'All bots opens the bots list');
  data.agents = []; ui.update('agents');
  assert.equal(botNode.hidden, true);
  assert.ok(!botBox() && chiprow.hidden, 'and the faces leave the row');

  // Conversations: each row gets a round icon, and a chat that is running gets a working dot.
  const chatRow = title => el('button', { class: 'dashboard-row' }, [el('span', { class: 'dashboard-row-title', textContent: title })]);
  const rows = [chatRow('Live one'), chatRow('Quiet one')];
  parts.chats.querySelectorAll = () => rows;
  data.sessions = [{ id: 's-live', title: 'Live one', updated_at: 20 }, { id: 's-quiet', title: 'Quiet one', updated_at: 10 }];
  context.chatStream.listInFlight = () => [{ sessionId: 's-live', status: 'processing' }];
  ui.update('sessions');
  assert.ok(rows.every(r => r.querySelector('.hm-row-ico')), 'Each conversation has its icon');
  assert.ok(rows[0].querySelector('.hm-row-dot') && !rows[1].querySelector('.hm-row-dot'), 'Only the running chat has the working dot');
  context.chatStream.listInFlight = () => [];
  ui.update('sessions');
  assert.ok(!rows[0].querySelector('.hm-row-dot'), 'The dot goes when the chat stops');
  data.sessions = [{ id: 'chat' }]; delete parts.chats.querySelectorAll;
}
phone.matches = true; arrange();
assert.equal(hero.parentElement, null, 'Phone has no hero or slogan');
assert.ok(!mascot.attributes.has('follow-pointer'), 'Phone disables following eyes');
assert.equal(grid.children[0], week, 'Phone starts directly with This week');
assert.equal(banner.parentElement, week, 'Phone week owns the original Home banner');
assert.deepEqual(grid.children.slice(1).map(node => node.dataset.homeSection), ['needs', 'models', 'chats', 'schedule', 'system'], 'Phone DOM follows section order');
ui.update('week');
assert.equal(banner.parentElement, week, 'Week refresh retains the mounted phone background');
data.week = null; ui.update('week');
assert.equal(grid.querySelector('.hm-week'), null, 'Failed week data has no placeholder');
assert.equal(hero.parentElement, null, 'Failed week data never adds a phone hero');
data.week = { start: '2026-10-19', end: '2026-10-25', slots: Array.from({ length: 14 }, () => ({ chats: 0, agent_runs: 0 })), totals: { chats: 0, agent_runs: 0 }, unavailable: ['notes_done'] }; ui.update('week');
assert.equal(banner.parentElement, week, 'Recovered phone week restores the same banner');
phone.matches = false; arrange();
assert.ok(banner.parentElement !== week && banner.parentElement.hidden === true, 'Desktop parks the banner out of sight again');
assert.equal(week.querySelector('.dashboard-core'), null, 'Desktop week is plain');
assert.ok(!mascot.attributes.has('follow-pointer'), 'Desktop has no hero Kip to follow the pointer');
layout.home = ['chats', ...order.filter(id => id !== 'chats')]; arrange();
assert.ok(grid.classList.contains('hm-custom-order'), 'A custom arrangement retains packing');
assert.equal(colMain().children[0], parts.chats, 'A moved card leads its column');
listener({ need: [], work: [] });
assert.equal(hero.parentElement, null, 'All clear draws no hero either');
assert.ok(grid.querySelector('.hm-week'), 'All clear preserves This week');
assert.equal(grid.querySelector('[data-home-section=needs]'), null);
assert.ok(colMain().children.includes(parts.chats), 'All clear preserves recent chats with items');
assert.ok(colSide().children.includes(parts.schedule), 'All clear preserves calendar with items');
assert.ok(grid.querySelector('usage'), 'All clear preserves usage with items');
layout = { home: order, hiddenHome: order.slice(6) }; stored.set('kairos:redesign-home-auto', context.snapshot(layout)); arrange();
assert.ok(colMain().children.includes(parts.chats) && colSide().children[0] === parts.schedule, 'The automatic default: Conversations in the main column, Coming up leads the side column');
stored.clear(); arrange();
assert.ok(colSide().children[0] !== parts.schedule, 'A saved order is shown as saved (no re-sorting)');
layout.hiddenHome = [...order.slice(6)];
assert.equal(grid.children.at(-1), parts.system, 'Systems is the strip at the very bottom');
assert.ok(grid.querySelector('usage'));
layout.hiddenHome.push('models'); arrange();
assert.equal(grid.querySelector('usage'), null, 'Customize can hide usage');
assert.ok(!grid.classList.contains('hm-no-side'), 'Coming up still fills the side column');
const savedLayout = structuredClone(layout);
layout = { home: order, hiddenHome: [] }; arrange();
assert.ok(grid.querySelector('[data-home-section=stats]'), 'Desktop retains enabled summary in default relative order');
assert.ok(colMain().children.includes(parts.projects), 'Desktop retains enabled legacy Projects section');
layout = { home: ['tab:crm:follow-ups', 'needs', 'tab:crm:open-count', ...order.filter(id => id !== 'needs')], hiddenHome: [] };
for (const id of ['tab:crm:follow-ups', 'tab:crm:open-count']) parts[id] = el('section', { 'data-home-section': id });
listener({ need: [{ title: 'Question', action: 'Reply', go() {} }], work: [] });
assert.deepEqual(colMain().children.filter(n => n.dataset.homeSection).slice(0, 3).map(n => n.dataset.homeSection),
  ['tab:crm:follow-ups', 'needs', 'tab:crm:open-count'], 'Saved tab cards remain interleaved with built-ins');
assert.deepEqual(Array.from(ui.sheetRows().main).slice(0, 3), layout.home.slice(0, 3), 'Customize lists visible cards in mixed saved order');
ui.swap('tab:crm:follow-ups', 1);
assert.deepEqual(layout.home.slice(0, 3), ['needs', 'tab:crm:follow-ups', 'tab:crm:open-count'], 'Customize moves tab cards past built-ins');
ui.swap('tab:crm:follow-ups', -1);
assert.deepEqual(layout.home.slice(0, 3), ['tab:crm:follow-ups', 'needs', 'tab:crm:open-count'], 'Customize restores mixed order');
// Customize lists two columns, and any order a person picks is the order Home shows.
{
  listener({ need: [], work: [{ key: 'w', kind: 'agent', agent: { id: 'a2', name: 'Scout' }, title: 't', detail: 'd', go() {} }] });
  const sideIds = () => colSide().children.map(n => n.dataset.homeSection).filter(id => ['working', 'models', 'schedule'].includes(id));
  const sheetSide = () => Array.from(ui.sheetRows().side).filter(id => ['working', 'models', 'schedule'].includes(id));
  layout = { home: [...order], hiddenHome: [] }; stored.clear(); arrange();
  assert.deepEqual(sideIds(), ['working', 'models', 'schedule'], 'A saved side order is shown as saved');
  assert.deepEqual(sheetSide(), sideIds(), 'The sheet lists the side column in the order Home shows');
  const lists = ui.sheetRows();
  assert.ok(!lists.main.some(id => lists.side.includes(id)), 'A card is in one list only');
  for (const id of order.filter(id => id !== 'system')) assert.ok(lists.main.includes(id) || lists.side.includes(id), id + ' is in a list');
  // A non-default side order: Coming up, Model usage, Working now (each press moves within the side list only).
  ui.swap('schedule', -1); ui.swap('schedule', -1); arrange();
  assert.deepEqual(sideIds(), ['schedule', 'working', 'models'], 'Coming up moves up within the side column');
  ui.swap('models', -1); arrange();
  assert.deepEqual(sideIds(), ['schedule', 'models', 'working']);
  assert.deepEqual(sheetSide(), sideIds(), 'The sheet and Home agree after every press');
  assert.deepEqual(Array.from(ui.sheetRows().main), Array.from(lists.main), 'The main list is untouched by side moves');
  // The automatic default shows the mock's side order; the first change keeps what is displayed.
  layout = { home: [...order], hiddenHome: [] }; stored.set('kairos:redesign-home-auto', context.snapshot(layout)); arrange();
  assert.deepEqual(sideIds(), ['schedule', 'working', 'models']);
  assert.deepEqual(sheetSide(), sideIds(), 'The sheet lists what Home shows in the automatic default too');
  ui.swap('working', -1); arrange();
  assert.deepEqual(sideIds(), ['working', 'schedule', 'models'], 'Working now moves up from where it is shown');
  assert.deepEqual(sheetSide(), sideIds());
  layout = { home: [...order], hiddenHome: [] }; stored.set('kairos:redesign-home-auto', context.snapshot(layout)); arrange();
  ui.swap('models', -1); layout.hiddenHome.push('chats'); arrange();
  assert.deepEqual(sideIds(), ['schedule', 'models', 'working'], 'Hiding a card does not reshuffle the side column');
  listener({ need: [], work: [] });
}
// An entrance is remembered by card id: a refresh that rebuilds a tab card never replays it.
{
  const id = 'tab:crm:follow-ups';
  layout = { home: [id, ...order], hiddenHome: [] }; arrange();
  assert.ok(colMain().children.includes(parts[id]) && parts[id].classList.contains('rd-arrive'), 'A tab card arrives the first time it is shown');
  parts[id].classList.remove('rd-arrive');
  parts[id] = el('section', { 'data-home-section': id });
  arrange();
  assert.ok(colMain().children.includes(parts[id]) && !parts[id].classList.contains('rd-arrive'), 'A rebuilt tab card does not arrive again');
}
layout = savedLayout;
phone.matches = true; arrange();
// Programmatic/touch activation can leave focus on a different element.
// Closing Customize must return to the actual opener on either surface.
// 2026-11-17: the sheet now plays a 200ms exit and its own 220ms timer removes the root; these checks wait for it.
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const sheetRoots = () => document.body.children.filter(n => n.classList.contains('hm-sheet-root'));
(async () => {
for (const selector of ['.hm-phone-customize', '.hm-customize']) {
  const opener = content.querySelector(selector);
  document.activeElement = document.body;
  opener.onclick({ currentTarget: opener });
  const done = document.body.querySelector('.hm-sheet-top button');
  assert.equal(document.activeElement, done, 'Customize focuses Done when opened');
  done.onclick();
  assert.equal(document.activeElement, opener, `Customize restores focus to ${selector} after an unfocused click`);
  const leaving = sheetRoots()[0];
  assert.ok(leaving.classList.contains('is-leaving') && leaving.attributes.has('inert'), 'Customize plays its exit on Done');
  await wait(300);
  assert.equal(sheetRoots().length, 0, 'The exit timer removes the sheet root by itself');
}
{ // Opening it again during the exit: the old root finishes leaving, the new one stays.
  const opener = content.querySelector('.hm-customize');
  opener.onclick({ currentTarget: opener });
  document.body.querySelector('.hm-sheet-top button').onclick();
  opener.onclick({ currentTarget: opener });
  assert.equal(sheetRoots().length, 2, 'A second sheet opens while the first is still leaving');
  await wait(300);
  const [only] = sheetRoots();
  assert.equal(sheetRoots().length, 1, 'Only the new sheet is left after the exit');
  assert.ok(!only.classList.contains('is-leaving'), 'The new sheet is not leaving');
  only.querySelector('.hm-sheet-top button').onclick();
  await wait(300);
  assert.equal(sheetRoots().length, 0, 'The reopened sheet closes and is removed too');
}
// 2026-11-17: a "needs you" row that appears later arrives (.rd-arrive); rows already there keep their node.
{
  const row = (key) => ({ key, title: 'Row ' + key, detail: 'detail', action: 'Review', go() {} });
  const body = () => grid.querySelector('[data-home-section=needs]').children[1];
  listener({ need: [row('a')], work: [] });
  const first = body().children[0];
  listener({ need: [row('a'), row('b')], work: [] });
  assert.equal(body().children[0], first, 'An existing needs-you row is kept, so it never replays');
  assert.ok(body().children[1].classList.contains('rd-arrive'), 'A row that appears later arrives');
  assert.equal(body().children[1].properties.get('--i'), '0', 'Arrivals are staggered from the first new row');
  // A renamed bot (same id and text) redraws its card; a child's animationend does not end the entrance.
  const second = body().children[1];
  second.listeners?.get('animationend')?.({ target: el('span'), animationName: 'kip-swap' });
  assert.ok(second.classList.contains('rd-arrive'), "A child's animation does not end the row's entrance");
  data.agents = [{ id: 'g', name: 'Old' }];
  listener({ need: [{ ...row('c'), agentId: 'g' }], work: [] });
  const withName = body().children[0];
  assert.equal(withName.children[0].children[0].children[1].text, 'Old');
  data.agents = [{ id: 'g', name: 'New' }];
  listener({ need: [{ ...row('c'), agentId: 'g' }], work: [] });
  assert.notEqual(body().children[0], withName, 'A card redraws when its bot is renamed');
  assert.equal(body().children[0].children[0].children[0].children[1].text, 'New');
}
// 2026-11-17: Not now sets one Needs you card aside (it folds away on the real fold path, then stays off Home
// until the page reloads); Mark done runs the item's own done once, after the fold. Focus moves on.
{
  const body = () => grid.querySelector('[data-home-section=needs]')?.children[1];
  const actions = card => card.children[1].children;
  let went = 0, done = 0;
  const A = { key: 'a', title: 'Card A', detail: 'detail', action: 'Review', go() { went++; } };
  const B = { key: 'b', title: 'Card B', detail: 'detail', action: 'Review', go() {}, done() { done++; listener({ need: [], work: [] }); } };
  listener({ need: [A, B], work: [] });
  const [cardA, cardB] = body().children;
  assert.deepEqual(Array.from(actions(cardA)).map(b => b.textContent), ['Review', 'Not now']);
  actions(cardA)[0].onclick(); assert.equal(went, 1, 'The gold button opens the item');
  actions(cardA)[1].onclick(); actions(cardA)[1].onclick();
  assert.ok(cardA.classList.contains('is-folding') && body().children.length === 2, 'Not now starts the fold (the card is still there)');
  await wait(550);
  assert.deepEqual(Array.from(body().children), [cardB], 'Not now sets aside only that card');
  assert.equal(document.activeElement, cardB.querySelector('.hm-need-actions button'), 'Focus moves to the next row’s action');
  listener({ need: [A, B], work: [] });
  assert.equal(body().children.length, 1, 'A card set aside stays off Home when the activity refreshes');
  // 2026-11-17: it also survives a reload (the set-aside is in storage under the account's key, read again on load).
  assert.ok(String(stored.get(context.snoozeKey())).includes('"a"'), 'Not now is written to storage');
  context.reloadSnoozes();
  assert.equal(context.isSnoozed(A), true, 'A card set aside is still set aside after a reload');
  assert.equal(context.isSnoozed({ ...A, detail: 'changed' }), false, 'but a changed item shows again');
  // Mark done twice (a double click or a repeated Enter) files once, and with no card left focus goes to the page title.
  const doneButton = cardB.children[1].children[2];
  doneButton.onclick(); doneButton.onclick();
  assert.equal(doneButton.attributes.get('aria-disabled'), 'true', 'Mark done is disabled once clicked');
  await wait(550);
  assert.equal(done, 1, 'Mark done files once');
  assert.equal(document.activeElement, content.querySelector('h1'), 'With no card left, focus goes to the page title');
  // A set-aside is that one item: a finished chat set aside does not hide its later approval request.
  const finished = { key: 'chat:1', kind: 'chat', title: 'Garden chat', detail: 'Chat · finished', action: 'Open', go() {} };
  const approval = { ...finished, detail: 'Chat · waiting for your approval', action: 'Review' };
  listener({ need: [finished], work: [] });
  actions(body().children[0])[1].onclick(); await wait(550);
  assert.equal(grid.querySelector('[data-home-section=needs]'), null, 'The finished chat is set aside');
  listener({ need: [approval], work: [] });
  assert.ok(grid.querySelector('[data-home-section=needs]'), 'The same chat’s later approval request shows');
  actions(body().children[0])[1].onclick(); await wait(550);
  listener({ need: [], work: [] }); listener({ need: [approval], work: [] });
  assert.ok(grid.querySelector('[data-home-section=needs]'), 'A new request under the same key shows once the old one has gone');
  listener({ need: [], work: [{ key: 'w', kind: 'agent', agent: { id: 'a2', name: 'Scout' }, title: 'Scout is working', detail: 'Reading prices', go() {} }] });
  const block = grid.querySelector('[data-home-section=working]').children[1].children[0];
  assert.deepEqual(block.children.map(n => n.text ?? n.children[1]?.text), ['Scout', 'Reading prices'], 'Working now: who, then what it is doing');
}
// Leaving Home with the sheet open removes it at once (no exit to wait for).
{
  const opener = content.querySelector('.hm-customize');
  opener.onclick({ currentTarget: opener });
  assert.equal(sheetRoots().length, 1);
  // A fold still running when Home is left must not wake a detached Home (its timer is cancelled).
  listener({ need: [{ key: 'late', title: 'Late', detail: 'd', action: 'Review', go() {} }], work: [] });
  grid.querySelector('[data-home-section=needs]').children[1].children[0].children[1].children[1].onclick();
  ui.dispose();
  assert.equal(sheetRoots().length, 0, 'Leaving Home removes an open sheet at once');
  await wait(550);
  assert.equal(content.querySelector('.hm-heading'), null, 'A fold finishing after Home is left does not mount it again');
  assert.equal(ui.arrange(layout.home, layout.hiddenHome), false, 'A disposed Home never arranges');
}
assert.equal(listener, null, 'Activity subscription is disposed');
})().catch(error => { console.error(error); process.exit(1); });
console.log('PASS: Home gates, week matrix, live transitions, refresh motion, custom order and cleanup.');

// Account startup must not overwrite an appearance choice made before auth resolves.
(async () => {
  const source = fs.readFileSync('static/js/appearance.js', 'utf8');
  const startup = source.slice(source.indexOf('export async function initAppearance'), source.indexOf('// Validate, decode'))
    .replace(/export /g, '');
  const saved = new Map([
    ['jarvis:appearance:v1:alex', JSON.stringify({ motion: true, color: '#abcdef' })],
    ['jarvis:appearance:v1:other', JSON.stringify({ motion: true })],
  ]);
  const state = {
    localStorage: { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) },
    normalize: value => ({ motion: true, ...value }),
    ensureCanvases() {}, apply() {}, imageStore: async () => null, Blob, URL,
    // The Animated style's own animation, which startup also reloads (none stored here).
    dropOwnArt() {}, artDbKey: () => 'art', openArt: async () => null,
  };
  vm.createContext(state);
  vm.runInContext(`let settings = {}, storageKey = '', startupPatch = null, identityRevision = 0,
    imageRevision = 0, imageBitmap = null, storageIssue = '', artRevision = 0, ownArt = null, artColorsKey = '',
    overridePatch = null, saved = null;  // Browse's look layer (appearance.js setAppearanceOverride)
    const HALFTONE_SLOTS = [], halftoneUrl = {}, halftoneRevision = {}, DEFAULTS = {};
    ${startup}
    this.update = updateAppearance; this.init = initAppearance; this.welcome = restoreWelcomeAppearance;
    this.current = () => settings;`, state);
  state.update({ motion: false });
  state.welcome();
  assert.equal(state.current().motion, false, 'Welcome loading preserves an explicit pending selection');
  assert.ok(!saved.has(''), 'Pending settings are not saved under an empty account key');
  await state.init('alex');
  assert.equal(state.current().motion, false, 'Account loading preserves the motion choice');
  assert.equal(state.current().color, '#abcdef', 'Unchanged account preferences survive');
  assert.equal(JSON.parse(saved.get('jarvis:appearance:v1:alex')).motion, false, 'The choice persists on the correct account');
  await state.init('other');
  assert.equal(state.current().motion, true, 'The pending patch is consumed and cannot cross accounts');
  
// 2026-11-17 (round 2): the stat tiles draw only from sources that answered, and Bots activity lists the latest results.
{
  const tiles = () => content.querySelector('.hm-tiles');
  const ids = () => tiles().children.map(t => t.dataset.tile);
  const value = id => tiles().children.find(t => t.dataset.tile === id).children[0].text;
  phone.matches = false; arrange();
  data.events = null; data.agents = null; data.glance = undefined; delete data.botFeed;
  listener({ need: [], work: [] });
  ui.update('events');
  assert.deepEqual(ids(), ['needs'], 'With no other source answering, only the needs-you tile (its data is local) shows');
  data.agents = [{ id: 'a1', name: 'Scout', status: 'working', runs_today: 3 }, { id: 'a2', name: 'Ledger', status: 'idle', runs_today: 1 }, { id: 'a3', name: 'Gone', hidden: true, status: 'working', runs_today: 9 }];
  ui.update('agents');
  assert.deepEqual(ids(), ['needs', 'working']);
  assert.equal(value('working'), '1', 'Working counts visible bots only');
  assert.equal(tiles().children[1].children[2].text, '4 runs today', 'and sums their runs today');
  data.glance = { notes_week: 2, due_today: 0, overdue: 3, docs_week: 1 }; ui.update('glance');
  assert.deepEqual(ids(), ['needs', 'working', 'due', 'added'], 'The glance read adds due today and new this week, no mail without a mail source');
  assert.equal(tiles().children[2].children[2].text, '3 overdue');
  assert.equal(value('added'), '3', 'Notes and documents are summed');
  data.glance.mail_flagged = 5; ui.update('glance');
  assert.deepEqual(ids(), ['needs', 'working', 'due', 'mail', 'added']);
  data.glance = { ...data.glance, due_today: 'x' }; ui.update('glance');
  assert.ok(!ids().includes('due'), 'A value that is not a number draws no tile');
  data.glance = null; ui.update('glance');
  assert.deepEqual(ids(), ['needs', 'working'], 'A failed glance read draws no glance tiles');
  data.events = [{ title: 'Standup', start: new Date(Date.now() + 90 * 60000).toISOString() }]; ui.update('events');
  assert.equal(value('event'), '1h 30m', 'The next event counts down');
  let went = null;
  document.addEventListener('jarvis:navigate', e => { went = e.detail.tab; });
  tiles().children.find(t => t.dataset.tile === 'event').onclick();
  assert.equal(went, 'calendar', 'A tile opens its tab');
  // Bots activity: reports and finished work, newest first, four at most, each opening its report.
  const feed = () => grid.querySelector('[data-home-section=botfeed]');
  const rows = n => Array.from({ length: n }, (_, i) => ({ id: 'item:r' + i, kind: i % 2 ? 'review' : 'report', sender: { id: 'a1', name: 'Scout' }, subject: 'Result ' + i, at: 100 + i, status: 'resolved' }));
  data.botFeed = { rows: [...rows(6), { id: 'item:q', kind: 'question', sender: { id: 'a1', name: 'Scout' }, subject: 'Q', at: 999, status: 'open' }] };
  ui.update('botFeed'); arrange();
  const body = () => feed().querySelector('.dashboard-section-body');
  assert.equal(body().children.length, 4, 'Four results at most, and questions are not results');
  assert.deepEqual(body().children.map(r => r.dataset.sourceId), ['item:r5', 'item:r4', 'item:r3', 'item:r2'], 'Newest first');
  let opened2 = null;
  document.addEventListener('jarvis:navigate', e => { opened2 = JSON.parse(JSON.stringify(e.detail)); });
  body().children[0].onclick();
  assert.deepEqual(opened2, { tab: 'botsShell', agentId: 'a1', attention: 'inbox', sourceId: 'item:r5' }, 'A result opens its report');
  data.botFeed = { rows: [] }; ui.update('botFeed'); arrange();
  assert.equal(grid.querySelector('[data-home-section=botfeed]'), null, 'No results, no card');
  delete data.botFeed; data.agents = []; data.glance = undefined; data.events = null; ui.update('agents'); ui.update('events');
}
console.log('PASS: Motion selection survives startup and stays scoped to its account.');
})().catch(error => { console.error(error); process.exitCode = 1; });

