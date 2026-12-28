import { el, openPanelDialog, toast } from './api.js';
import { ICONS } from './icons.js';
import * as M from './studioContentModel.js';

// 2.4.0 Studio Content (Designs/Studio - Content/spec.md, approved 2026-12-15), behind host feature studio_content_v2.
// studioContent.js keeps every route, action and rule; this module only draws its first set the boards' way: the channels
// as chips along the top (they replace the left rail), the sections of the chosen scope under them, a Libraries menu at
// the right of the Studio tabs, the Overview's six tiles, Approvals as cards, the Pipeline's six columns, the Calendar's
// seven days and Publishing's rows. ctx is the page's own state and actions, handed in by studioContent.js.

// The boards' own eye and heart (Latest posts' figures); icons.js has neither.
const OWN = { copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>', eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.6"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.2 5.6L20 9.5l-4.5 3.8 1.4 5.7L12 16l-4.9 3 1.4-5.7L4 9.5l5.8-.9z"/></svg>',
  person: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8.5" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>',
  send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M21 3 10 14"/><path d="M21 3l-7 18-4-7-7-4 18-7z"/></svg>',
  chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/></svg>',
  heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>' };
// The watch page's pause and send arrow (icons.js has neither).
const SVG = body => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
Object.assign(OWN, { pause: SVG('<path d="M8 5v14M16 5v14"/>'), up: SVG('<path d="M12 19V5M6 11l6-6 6 6"/>') });
// Figures the boards' way: 12.4k, 1.2m.
const num = n => M.compact(n).toLowerCase();
const icon = (name, size = 15) => { const node = el('span', { class: 'sc2-i', 'aria-hidden': 'true' }); node.innerHTML = OWN[name] || ICONS[name] || ''; node.firstElementChild?.setAttribute('width', size); node.firstElementChild?.setAttribute('height', size); return node; };
const button = (cls, content, onClick, attrs = {}) => {
  const node = el('button', { type: 'button', class: cls, ...attrs }, [].concat(content).filter(c => c != null).map(c => typeof c === 'string' ? el('span', { text: c }) : c));
  node.addEventListener('click', async event => {
    if (node.dataset.busy) return;
    node.dataset.busy = '1';
    try { await onClick?.(event); } catch (error) { say(error); } finally { delete node.dataset.busy; }
  });
  return node;
};
// A press that failed says why, as studioContent.js's own buttons do.
const say = error => toast(M.loadFailure(error), 'error');
// The board's three tiers of button.
export const gold = (label, fn, attrs) => button('sc2-gold', label, fn, attrs);
export const outline = (label, fn, attrs) => button('sc2-outline sc2-hov', label, fn, attrs);
export const quiet = (label, fn, attrs) => button('sc2-quiet', label, fn, attrs);
const withClass = (node, ...names) => { node.classList.add(...names); return node; };

// A channel's round avatar: one letter on its own hue (the boards' flat chips; the full two letters stay in its name).
export function avatar(ctx, channel, size = '') {
  const a = channel?.id != null ? M.avatarsFor(ctx.data.channels).get(channel.id) : null;
  const letter = (a?.letters || M.avatarFor(channel || {}).letter || '?').slice(0, 1).toUpperCase();
  return el('span', { class: `sc2-av${size ? ' is-' + size : ''}`, 'aria-hidden': 'true', style: `--sc2-hue:${a?.hue ?? 40}`, text: letter });
}
// A flat stand-in frame in the channel's colour family (a post has no picture of its own until it renders).
const thumbStyle = (ctx, channelId) => {
  const a = channelId != null ? M.avatarsFor(ctx.data.channels).get(channelId) : null;
  return `--sc2-thumb:hsl(${a?.hue ?? 30} 24% 26%)`;
};
// A post has no frame of its own yet: the flat frame in the channel's colour with its avatar faint in the centre
// (design chat, 2026-12-18); the length badge only when the post has a length.
const faint = (ctx, channelId) => { const a = avatar(ctx, ctx.channelOf(channelId) || {}); a.classList.add('sc2-faint'); return a; };
function thumb(ctx, channelId, length = '', play = false) {
  return el('span', { class: 'sc2-thumb', style: thumbStyle(ctx, channelId), 'aria-hidden': 'true' }, [play ? icon('play', 12) : faint(ctx, channelId), length ? el('span', { class: 'sc2-len', text: length }) : null]);
}
const byLine = (ctx, channelId, handle, extra = '') => el('span', { class: 'sc2-by' }, [avatar(ctx, ctx.channelOf(channelId) || { handle }, 'small'),
  el('span', { class: 'sc2-ell', text: (handle || ctx.channelOf(channelId)?.handle || '') + extra })]);
const lengthOf = seconds => typeof seconds === 'number' && seconds > 0 ? M.clock(seconds) : '';

function tile(title, body, { link = null, wide = false, count = 0, key = '' } = {}) {
  return el('section', { class: `sc2-tile${wide ? ' is-wide' : ''}`, 'data-tile': key, 'aria-label': title }, [
    el('div', { class: 'sc2-tile-head' }, [el('h2', {}, [title, count ? el('span', { class: 'sc2-count', text: String(count) }) : null]), link]),
    ...[].concat(body).filter(Boolean)]);
}
export { tile as sideTile };
const tileLink = (label, fn, aria) => button('sc2-link', label, fn, aria ? { 'aria-label': aria } : {});
const stat = (value, label, gold = false) => el('div', { class: 'sc2-stat' }, [el('span', { class: `sc2-stat-value${gold ? ' is-gold' : ''}`, text: value }), el('span', { class: 'sc2-stat-label', text: label })]);
const empty = text => el('p', { class: 'sc2-empty', text });

// -- the page's chrome --------------------------------------------------------------------------------

// The Libraries button and its menu, at the right of the Studio tabs (ctx.tools).
export function libraries(ctx) {
  if (!ctx.tools) return;
  const on = typeof ctx.scope === 'string' && ctx.scope.startsWith('lib:');
  const host = el('div', { class: 'sc2-libs-host' });
  const open = button(`sc2-libs${on ? ' is-on' : ''}`, [icon('library'), 'Libraries'], () => toggle(), { 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
  let menu = null;
  const LIB_ICONS = { formats: 'slides', styles: 'star', characters: 'person', connections: 'link' };
  const close = () => { menu?.remove(); menu = null; open.setAttribute('aria-expanded', 'false'); document.removeEventListener('pointerdown', outside, true); };
  const outside = event => { if (!host.contains(event.target)) close(); };
  const toggle = () => {
    if (menu) return close();
    menu = el('div', { class: 'sc2-menu', role: 'menu', 'aria-label': 'Libraries' }, M.LIBRARIES.map(([id, label]) =>
      button('sc2-hov', [icon(LIB_ICONS[id]), label], () => { close(); ctx.go(`lib:${id}`); }, { role: 'menuitem', 'data-lib': id })));
    menu.addEventListener('keydown', event => { if (event.key === 'Escape') { close(); open.focus(); } });
    host.append(menu); open.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true);
    menu.querySelector('button')?.focus();
  };
  host.append(open);
  // The Team page's way in: a gear left of Libraries, on every Content page (spec, second set).
  const team = ctx.openPage ? button(`sc2-libs sc2-sq${ctx.teamOn?.() ? ' is-on' : ''}`, icon('settings', 16), () => ctx.openPage('team'), { 'aria-label': 'Team', title: 'Team', 'data-team-open': '' }) : null;
  ctx.tools.replaceChildren(...[team, host].filter(Boolean));
}

// The channels as round-ended chips: All channels, one per channel, a dashed + for Add channel.
export function chips(ctx) {
  const chip = (value, label, { av = null, count = 0, aria = label } = {}) => {
    const on = String(ctx.scope) === String(value);
    return button(`sc2-chip sc2-hov${av ? ' has-avatar' : ''}`, [av, label, count ? el('span', { class: 'sc2-chip-count', 'aria-hidden': 'true', text: String(count) }) : null],
      () => ctx.go(value), { 'aria-pressed': String(on), 'data-scope': String(value), 'aria-label': aria + (count ? `, ${count} waiting for you` : '') });
  };
  const channels = M.groupChannels(ctx.data.niches, ctx.data.channels).flatMap(g => g.channels);
  return el('div', { class: 'sc2-chips', role: 'group', 'aria-label': 'Channels' }, [
    chip('all', 'All channels'),
    ...channels.map(c => chip(c.id, c.handle, { av: avatar(ctx, c), aria: `${M.channelName(c)}${c.status === 'archived' ? ', archived' : c.paused ? ', paused' : ''}` })),
    button('sc2-add sc2-hov', icon('plus', 14), () => ctx.addChannel(), { 'aria-label': 'Add channel', title: 'Add channel' })]);
}

const SECTION_NAMES = { dashboard: 'Overview', analytics: 'Analytics' };
// The sections of the chosen scope, Approvals with its count in gold; a library's row ends with a gold New.
export function sections(ctx, tabs, channel) {
  const bar = el('div', { class: 'sc2-tabs', role: 'tablist', 'aria-label': channel ? `${M.channelName(channel)} sections` : 'Sections' }, tabs.map(([id, name]) => {
    const waiting = id === 'approvals' ? ctx.waitingCount(channel?.id ?? null) : 0;
    const node = button('sc2-tab sc2-hov', [SECTION_NAMES[id] || name, waiting ? el('span', { class: 'sc2-count', text: String(waiting) }) : null], () => ctx.setTab(id),
      { role: 'tab', id: `sc-tab-${id}`, 'aria-selected': String(id === ctx.tab), 'aria-controls': 'sc-body', 'data-tab': id, tabindex: id === ctx.tab ? '0' : '-1' });
    return node;
  }));
  bar.addEventListener('keydown', event => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key]; if (!step) return;
    const at = tabs.findIndex(t => t[0] === ctx.tab); ctx.setTab(tabs[(at + step + tabs.length) % tabs.length][0], true);
  });
  const lib = typeof ctx.scope === 'string' && ctx.scope.startsWith('lib:') ? ctx.scope.slice(4) : null;
  const create = (lib === 'styles' || lib === 'characters') && !ctx.onPage?.() ? gold([icon('plus', 13), 'New'], () => ctx.createIn(lib), { 'aria-label': lib === 'styles' ? 'New style' : 'New character' }) : null;
  return el('div', { class: 'sc2-sections' }, [bar, create]);
}
// A library's own row of sections (Formats, Styles, Characters, Connections), the chosen one on.
export const libraryTabs = () => M.LIBRARIES.map(([id, label]) => [`lib:${id}`, label]);

// -- Overview ---------------------------------------------------------------------------------------

// Times the boards' way: 9 am, 5:30 pm; Today, Fri, Dec 22.
const clock12 = at => { const d = new Date(at * 1000), h = d.getHours(), m = d.getMinutes();
  return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'am' : 'pm'}`; };
const dayWord = at => {
  const d = new Date(at * 1000), today = new Date(); today.setHours(0, 0, 0, 0);
  const days = Math.floor((new Date(d).setHours(0, 0, 0, 0) - today.getTime()) / 86400000);
  if (days === 0) return 'Today';
  if (days > 0 && days < 7) return d.toLocaleDateString('en-US', { weekday: 'short' });
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};
const PIPE_NAMES = { approval: 'Awaiting' };
// How long an item has been in the pipeline, the boards' way: 20 m, 2 h, 1 d.
const age = hours => hours == null ? '' : hours < 1 ? `${Math.max(1, Math.round(hours * 60))} m` : hours < 24 ? `${Math.round(hours)} h` : `${Math.floor(hours / 24)} d`;
// Needs you (design chat, 2026-12-18): every kind is a row of the same shape. A post shows its frame; other kinds a 44 px
// square with their icon and their own button. Failures first, then approvals of every kind, then the rest; the tile shows three.
function needsTile(ctx, channel) {
  const id = channel?.id ?? null;
  const posts = M.forChannel(ctx.data.approvals, id);
  const total = ctx.waitingCount(id);
  const square = name => el('span', { class: 'sc2-sqicon', 'aria-hidden': 'true' }, [icon(name, 18)]);
  const row = (key, mark, title, sub, action) => el('div', { class: 'sc2-row', 'data-need-row': key }, [mark,
    el('div', { class: 'sc2-text' }, [el('span', { class: 'sc2-title', text: title }), sub]), ...[].concat(action)]);
  const faintSub = text => el('span', { class: 'sc2-by sc2-dim', text });
  const pub = M.forChannel(ctx.pubItems(), id);
  const failed = pub.filter(i => i.state === 'failed').map(item => row(`failed-${item.post_id}`, square('warning'), item.title, faintSub("Couldn't prepare"),
    outline('Try again', () => ctx.prepareAgain(item), { 'aria-label': `Prepare ${item.title} again` })));
  const approve = posts.map(post => { const node = row(`post-${post.id}`, button('sc2-thumb-btn', thumb(ctx, post.channel_id, lengthOf(post.seconds)), event => ctx.watch(post, event.currentTarget), { 'aria-label': `Watch ${post.title}` }), post.title, byLine(ctx, post.channel_id, post.handle), [
    button('sc2-outline sc2-sq sc2-hov', icon('close', 14), event => ctx.reject(post, event.currentTarget), { 'aria-label': `Reject ${post.title}` }),
    button('sc2-gold sc2-sq', icon('check', 14), () => ctx.approve(post), { 'aria-label': `Approve ${post.title}` })]); node.dataset.needPost = post.id; return node; });
  const ready = pub.filter(i => M.TO_POST.includes(i.state)).map(item => row(`ready-${item.post_id}`, square('send'), item.title, faintSub('Ready to post'),
    gold('Post', event => ctx.openPub(item, event.currentTarget), { 'aria-label': `Post ${item.title}` })));
  const owner = M.postChannels(ctx.pubItems());
  const review = (label, fn) => outline('Review', fn, { 'aria-label': `Review ${label}` });
  const plans = (id == null ? ctx.data.plans : ctx.data.plans.filter(p => owner[p.post_id] === id)).map(v => row(`plan-${v.video_id}`, square('file'), v.title, faintSub('Long video plan'),
    review(`the plan of ${v.title}`, () => ctx.setTab('approvals'))));
  // Failures, then approvals (posts, plans, styles, sheets), then the rest (ready to post, team decisions).
  const others = id != null ? [] : [
    ...ctx.data.packsWaiting.map(v => row(`pack-${v.id}-${v.version}`, square('star'), v.name, faintSub('Style'), review(`the style ${v.name}`, () => ctx.setTab('approvals')))),
    ...ctx.data.sheets.map(v => row(`sheet-${v.id}-${v.version}`, square('person'), v.name, faintSub('Character'), review(`the character ${v.name}`, () => ctx.setTab('approvals'))))];
  const decisions = id != null ? [] : ctx.data.decisions.filter(d => d.status === 'awaiting_user').map(d => row(`decision-${d.id}`, square('chart'), M.decisionTitle(d), faintSub('Team decision'),
    review(M.decisionTitle(d), () => ctx.openPage('decisions'))));
  const rows = [...failed, ...approve, ...plans, ...others, ...ready, ...decisions].slice(0, 3);
  return tile('Needs you', rows.length ? rows : empty(channel ? 'Nothing from this channel needs you right now.' : 'Nothing needs you right now.'),
    { wide: true, count: total, key: 'needs', link: tileLink('All', () => ctx.setTab('approvals'), 'All approvals') });
}
function comingTile(ctx, channel) {
  const items = M.upcoming(ctx.pubItems(), Date.now() / 1000, 3, channel?.id ?? null);
  const rows = items.map(item => {
    const day = dayWord(item.scheduled_at), time = clock12(item.scheduled_at);
    const node = button('sc2-line sc2-hov', [el('span', { class: 'sc2-when' }, [day || '', ' ', el('span', { text: time || '' })]),
      el('span', { class: 'sc2-title', text: item.title }), avatar(ctx, ctx.channelOf(item.channel_id) || { handle: item.handle }, 'mid')],
    () => ctx.openPub(item, node), { 'data-pub': item.post_id, 'aria-label': `${item.title}, ${item.handle}, ${M.timeText(item.scheduled_at)}` });
    return node;
  });
  return tile('Coming up', rows.length ? rows : empty('Nothing scheduled yet.'), { key: 'upcoming', link: tileLink('Calendar', () => ctx.setTab('calendar')) });
}
function pipelineTile(ctx, channel) {
  const counts = M.pipelineCounts(M.channelItems(ctx.data.items, channel));
  return tile('Pipeline', el('div', { class: 'sc2-stats' }, counts.slice(0, 6).map(c => stat(String(c.count), PIPE_NAMES[c.id] || c.title, c.id === 'approval' && c.count > 0))),
    { wide: true, key: 'pipeline', link: tileLink('Board', () => ctx.setTab('pipeline')) });
}
// Seven bars, one per day of the last week, today last and in gold: posts posted that day (the views per day are not
// stored, so the bars count posts; the figure is the views of the week's posts that have numbers).
// The last seven days, today last: each day's height is the views of the posts posted that day (their newest reading),
// or, before any numbers, how many posts went out (views per day are not stored).
function dayValues(items, nums, channelId) {
  const now = Date.now() / 1000, start = new Date(); start.setHours(0, 0, 0, 0);
  const day0 = start.getTime() / 1000 - 6 * 86400;
  const views = Array(7).fill(0), counts = Array(7).fill(0);
  M.forChannel(items, channelId).forEach(i => {
    if (i.state !== 'posted' || !(i.posted_at >= day0 && i.posted_at <= now)) return;
    const d = Math.min(6, Math.floor((i.posted_at - day0) / 86400));
    counts[d]++; views[d] += nums?.get(i.post_id)?.views || 0;
  });
  return { values: views.some(Boolean) ? views : counts, day0 };
}
function weekBars(items, channelId, nums = null) {
  const { values } = dayValues(items, nums, channelId), max = Math.max(1, ...values);
  return el('div', { class: 'sc2-bars', 'aria-hidden': 'true' }, values.map((n, i) => el('span', { class: i === 6 ? 'is-today' : '', style: `height:${Math.round(14 + 36 * n / max)}px` })));
}
async function weekTile(ctx, channel) {
  const now = Date.now() / 1000, week = now - 7 * 86400, before = now - 14 * 86400;
  const posted = M.latestPosted(ctx.pubItems(), 200, channel?.id ?? null).filter(i => i.posted_at >= before);
  const nums = await ctx.numbersFor(posted.map(i => i.post_id));
  const views = from => posted.reduce((t, i, n) => t + (i.posted_at >= from && (from === before ? i.posted_at < week : true) ? nums[n]?.views || 0 : 0), 0);
  const now7 = views(week), last7 = views(before);
  // No numbers read yet (design chat, 2026-12-18): the figure is this week's posts and the bars count posts per day;
  // with no last-week figure the change is left out entirely.
  const counted = !nums.some(Boolean), posts7 = posted.filter(i => i.posted_at >= week).length;
  const delta = !counted && last7 ? `${now7 >= last7 ? '+' : ''}${Math.round(100 * (now7 - last7) / last7)}%` : '';
  return tile('This week', el('div', { class: 'sc2-week' }, [el('div', {}, [el('div', { class: 'sc2-big', text: counted ? String(posts7) : num(now7) }),
    el('div', { class: 'sc2-stat-label' }, [counted ? (posts7 === 1 ? 'post' : 'posts') : 'views', delta ? el('span', { class: delta.startsWith('+') ? 'sc2-up' : '', text: ` ${delta}` }) : ''])]),
  weekBars(ctx.pubItems(), channel?.id ?? null, new Map(posted.map((i, n) => [i.post_id, nums[n]])))]),
  { key: 'week', link: tileLink('Analytics', () => ctx.setTab('analytics')) });
}
async function latestTile(ctx, channel) {
  const latest = M.latestPosted(ctx.pubItems(), 3, channel?.id ?? null);
  const nums = await ctx.numbersFor(latest.map(i => i.post_id));
  // A row opens its live post (the boards draw no Open button; the whole row is the link).
  const rows = latest.map((item, i) => el(item.posted_url ? 'a' : 'div', { class: `sc2-row${item.posted_url ? ' sc2-hov' : ''}`, 'data-latest': item.post_id,
    ...(item.posted_url ? { href: item.posted_url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `${item.title}, open the live post` } : {}) }, [thumb(ctx, item.channel_id, '', true),
    el('div', { class: 'sc2-text' }, [el('span', { class: 'sc2-title', text: item.title }),
      el('span', { class: 'sc2-by' }, [avatar(ctx, ctx.channelOf(item.channel_id) || { handle: item.handle }, 'small'),
        ...(nums[i] ? [el('span', { class: 'sc2-fig', 'aria-label': `${nums[i].views} views` }, [icon('eye', 12), num(nums[i].views)]),
          el('span', { class: 'sc2-fig', 'aria-label': `${nums[i].likes} likes` }, [icon('heart', 12), num(nums[i].likes)])] : [el('span', { text: item.handle })])])])]));
  return tile('Latest posts', rows.length ? rows : empty('Nothing posted yet.'), { wide: true, key: 'latest', link: tileLink('Publishing', () => { ctx.setPubFilter('all'); ctx.setTab('publishing'); }) });
}
async function reportTile(ctx) {
  const week = Date.now() / 1000 - 7 * 86400;
  const posted = M.latestPosted(ctx.pubItems(), 50).filter(i => i.posted_at >= week);
  const nums = await ctx.numbersFor(posted.map(i => i.post_id));
  let best = null; nums.forEach((n, i) => { if (n && (!best || n.views > best.n.views)) best = { n, item: posted[i] }; });
  const follows = M.numberTotals(nums).follows;
  return tile('Report', [el('div', { class: 'sc2-pair' }, [el('span', { text: 'Posted' }), el('span', { text: String(posted.length) })]),
    el('div', { class: 'sc2-pair' }, [el('span', { text: 'Best' }), el('span', { text: best ? best.item.title : 'None yet' })]),
    el('div', { class: 'sc2-pair' }, [el('span', { text: 'Followers' }), el('span', { text: follows ? `+${num(follows)}` : '0' })])],
  { key: 'report', link: tileLink('Open', () => ctx.setTab('report'), 'Open the report') });
}

export async function overview(ctx) {
  const [week, latest, report] = await Promise.all([weekTile(ctx, null), latestTile(ctx, null), reportTile(ctx)]);
  return [el('div', { class: 'sc2-tiles' }, [needsTile(ctx, null), comingTile(ctx, null), pipelineTile(ctx, null), week, latest, report])];
}

// A channel's overview: Latest post, Channel, Needs you, Coming up, Latest posts, Look and voice.
export async function channelOverview(ctx, channel) {
  const posted = M.latestPosted(ctx.pubItems(), 1, channel.id), latest = posted[0];
  const [n] = await ctx.numbersFor(latest ? [latest.post_id] : []);
  // The board's big frame on the left, the title and three figures on the right.
  const latestBody = latest ? [el('div', { class: 'sc2-feature' }, [el('span', { class: 'sc2-thumb is-big', style: thumbStyle(ctx, channel.id), 'aria-hidden': 'true' }, [icon('play', 16)]),
    el('div', { class: 'sc2-feature-text' }, [el('span', { class: 'sc2-card-title', text: latest.title }),
      el('div', { class: 'sc2-stats is-3' }, [stat(n ? num(n.views) : '0', 'Views'), stat(n ? num(n.likes) : '0', 'Likes'), stat(n ? num(n.comments) : '0', 'Comments')])])])]
    : empty('Nothing posted on this channel yet.');
  const all = M.forChannel(ctx.pubItems(), channel.id);
  const recent = M.latestPosted(ctx.pubItems(), 12, channel.id);
  const totals = M.numberTotals(await ctx.numbersFor(recent.map(i => i.post_id)));
  const conn = ctx.connectionOf(channel);
  const channelBody = [el('div', { class: 'sc2-stats is-3' }, [stat(totals.follows ? `+${num(totals.follows)}` : '0', 'Followers'), stat(num(totals.views), 'Views'),
    stat(String(all.filter(i => i.state === 'posted').length), 'Posts')]),
  el('div', { class: 'sc2-pair' }, [el('span', { text: M.platformName(channel.platform) }), el('span', { class: 'sc2-pair-end' }, [el('span', { class: `sc2-state${conn.ok ? ' is-gold' : ' is-outline'}`, text: conn.label }), conn.action])])];
  const [latestList] = await Promise.all([latestTile(ctx, channel)]);
  return [el('div', { class: 'sc2-tiles' }, [
    tile('Latest post', latestBody, { wide: true, key: 'latest-post', link: latest?.posted_url ? el('a', { class: 'sc2-link', href: latest.posted_url, target: '_blank', rel: 'noopener noreferrer', text: 'Open', 'aria-label': `Open the live post of ${latest.title}` }) : null }),
    tile('Channel', channelBody, { key: 'channel' }),
    needsTile(ctx, channel), comingTile(ctx, channel), latestList,
    tile('Look and voice', [el('div', { class: 'sc2-pair' }, [el('span', { text: 'Style' }), el('span', { text: ctx.styleName(channel) })]),
      el('div', { class: 'sc2-pair' }, [el('span', { text: 'Voice' }), el('span', { text: channel.voice || 'Default' })])],
    { key: 'look', link: tileLink('Settings', () => ctx.setTab('settings'), 'Open settings') })])];
}

// -- Approvals ----------------------------------------------------------------------------------------

const KIND = { post: 'Post', plan: 'Shot plan', sheet: 'Character', pack: 'Style' };
export function approvalCard(ctx, post) {
  const preview = button('sc2-preview', [icon('play', 16), lengthOf(post.seconds) ? el('span', { class: 'sc2-len', text: lengthOf(post.seconds) }) : null], event => ctx.watch(post, event.currentTarget),
    { style: thumbStyle(ctx, post.channel_id), 'aria-label': `Watch ${post.title}` });
  return el('article', { class: 'sc2-tile sc2-card', 'data-post-id': post.id, 'aria-label': post.title }, [preview,
    el('div', { class: 'sc2-text' }, [el('span', { class: 'sc2-card-title', text: post.title }), byLine(ctx, post.channel_id, post.handle, ` · ${KIND.post}`)]),
    el('div', { class: 'sc2-pair-btns' }, [outline('Reject', event => ctx.reject(post, event.currentTarget), { 'aria-label': `Reject ${post.title}` }),
      gold('Approve', () => ctx.approve(post), { 'aria-label': `Approve ${post.title}` })])]);
}
// A long video plan or a character sheet as the same card as a post (design chat, 2026-12-18): the plan's first page
// (a paper sheet with heading lines) with "Plan · 12 min", or the sheet's front pose on the paper tone; Reject and Approve.
// other: {kind: 'plan'|'sheet', key, title, sub, minutes, image, at, open(opener), approve(), reject(opener)}
function otherCard(ctx, o) {
  const face = o.kind === 'plan'
    ? [el('span', { class: 'sc2-paper' }, [el('span', { class: 'sc2-paper-h' }), ...[1, 2, 3, 4, 5].map(i => el('span', { class: `sc2-paper-l${i % 3 ? '' : ' is-short'}` }))]),
      el('span', { class: 'sc2-len', text: `Plan · ${o.minutes} min` })]
    : [el('img', { class: 'sc2-pose', src: o.image, alt: '', loading: 'lazy' })];
  const preview = button(`sc2-preview is-${o.kind}`, face, event => o.open(event.currentTarget), { 'aria-label': `Open ${o.title}` });
  return el('article', { class: 'sc2-tile sc2-card', [`data-${o.kind}`]: o.key, 'aria-label': o.title }, [preview,
    el('div', { class: 'sc2-text' }, [el('span', { class: 'sc2-card-title', text: o.title }), el('span', { class: 'sc2-by' }, [el('span', { class: 'sc2-ell', text: o.sub })])]),
    el('div', { class: 'sc2-pair-btns' }, [outline('Reject', event => o.reject(event.currentTarget), { 'aria-label': `Reject ${o.title}` }),
      gold('Approve', () => o.approve(), { 'aria-label': `Approve ${o.title}` })])]);
}
// Posts, plans and character sheets as cards in one grid, the longest waiting first; style packs keep today's card.
export function approvals(ctx, channel, kept, others = []) {
  const posts = M.forChannel(ctx.data.approvals, channel?.id ?? null);
  const out = [];
  const cards = [...posts.map(p => ({ at: p.submitted_at || p.updated_at || p.created_at || 0, node: approvalCard(ctx, p) })),
    ...others.map(o => ({ at: o.at || 0, node: otherCard(ctx, o) }))].sort((a, b) => a.at - b.at);
  if (cards.length) out.push(el('div', { class: 'sc2-cards' }, cards.map(c => c.node)));
  if (kept.length) out.push(el('div', { class: 'sc2-keep' }, kept));
  return out.length ? out : [empty(channel ? 'Nothing from this channel is waiting for you.' : 'Nothing is waiting for you. Posts appear here when the Producer brings them for approval.')];
}

// -- Pipeline -----------------------------------------------------------------------------------------

export function pipeline(ctx, channel) {
  const items = M.channelItems(ctx.data.items, channel);
  if (!items.length) return [empty(channel ? 'Nothing in this channel\'s pipeline yet.' : 'No ideas in the pipeline yet. Topics and posts appear here as the team works.')];
  return [el('div', { class: 'sc2-board', role: 'list', 'aria-label': 'Pipeline' }, M.boardColumns(items).map(column => {
    const title = PIPE_NAMES[column.id] || column.title;
    return el('section', { class: 'sc2-tile sc2-col', role: 'listitem', 'data-column': column.id, 'aria-label': `${title}, ${column.items.length}` }, [
      el('div', { class: `sc2-col-head${column.id === 'approval' ? ' is-gold' : ''}` }, [el('h3', { text: title }), el('span', { text: String(column.items.length) })]),
      ...column.items.map(item => {
        const node = button('sc2-item sc2-hov', [el('span', { class: 'sc2-item-title', text: item.title }),
          el('span', { class: 'sc2-item-meta' }, [item.channel_id != null ? avatar(ctx, ctx.channelOf(item.channel_id), 'small') : el('span', { class: 'sc2-ell', text: item.niche_name || '' }),
            el('span', { text: age(item.age_h) })])],
        () => ctx.openDetails(item, node), { 'data-item': `${item.kind}-${item.id}`, 'aria-label': `${item.title}, ${age(item.age_h)} old` });
        return node;
      })]);
  }))];
}

// -- Calendar -----------------------------------------------------------------------------------------

export function calendar(ctx, channel, week, thisWeek, setWeek) {
  const items = M.forChannel(ctx.pubItems(), channel?.id ?? null);
  const days = M.weekDays(week), byDay = M.itemsByDay(items, week);
  const today = M.addDays(Date.now() / 1000, 0);
  const first = new Date(days[0].at * 1000), last = new Date(days[6].at * 1000);
  const month = d => d.toLocaleString(undefined, { month: 'short' });
  const range = first.getMonth() === last.getMonth() ? `${month(first)} ${first.getDate()} to ${last.getDate()}` : `${month(first)} ${first.getDate()} to ${month(last)} ${last.getDate()}`;
  return [el('div', { class: 'sc2-weekline' }, [
    button('sc2-quiet sc2-sq', icon('back', 15), () => setWeek(M.addDays(week, -7)), { 'aria-label': 'Previous week' }),
    button('sc2-quiet sc2-sq', icon('forward', 15), () => setWeek(M.addDays(week, 7)), { 'aria-label': 'Next week' }),
    el('span', { class: 'sc2-range', text: range }),
    outline('Today', () => setWeek(thisWeek), { 'aria-label': 'This week' })]),
  el('div', { class: 'sc2-cal', role: 'list', 'aria-label': 'Posts by day' }, days.map((day, i) => el('section', { class: 'sc2-tile sc2-day', role: 'listitem', 'aria-label': `${day.label}, ${byDay[i].length} posts` }, [
    el('div', { class: `sc2-day-head${day.at === today ? ' is-today' : ''}` }, [el('span', { text: day.name }), el('b', { text: String(new Date(day.at * 1000).getDate()) })]),
    el('div', { class: 'sc2-day-body' }, byDay[i].map(item => {
      const time = clock12(item.when);
      const node = button('sc2-item sc2-ev sc2-hov', [el('span', { class: 'sc2-item-title', text: item.title }),
        el('span', { class: 'sc2-item-meta' }, [avatar(ctx, ctx.channelOf(item.channel_id) || { handle: item.handle }, 'small'), el('span', { text: time })])],
      () => ctx.openPub(item, node), { 'data-pub': item.post_id, title: `${time}, ${item.title}, ${item.handle}, ${M.stateLabel(item.state)}`, 'aria-label': `${item.title}, ${item.handle}, ${M.stateLabel(item.state)}` });
      return node;
    }))])))];
}

// -- Publishing ---------------------------------------------------------------------------------------

const FILTERS = [['all', 'All'], ['ready', 'Ready'], ['scheduled', 'Scheduled'], ['posted', 'Posted'], ['failed', 'Failed']];
const READY = ['approved', 'prepared', 'waiting_for_you'];
const filterOf = (item, id) => id === 'all' ? true : id === 'ready' ? READY.includes(item.state) && !item.scheduled_at
  : id === 'scheduled' ? !!item.scheduled_at && !['posted', 'rejected', 'failed'].includes(item.state) : item.state === id;
const STATE_SHORT = { awaiting_approval: 'Waiting', waiting_for_you: 'Ready', prepared: 'Prepared' };
export function publishing(ctx, channel, filter, setFilter, routes) {
  const all = M.forChannel(ctx.pubItems(), channel?.id ?? null);
  if (!FILTERS.some(f => f[0] === filter)) filter = 'all';
  const filters = el('div', { class: 'sc2-filters', role: 'group', 'aria-label': 'Show posts' }, FILTERS.map(([id, label]) =>
    button('sc2-filter sc2-hov', [label, String(all.filter(i => filterOf(i, id)).length)], () => setFilter(id), { 'aria-pressed': String(id === filter), 'data-filter': id })));
  const items = all.filter(i => filterOf(i, filter));
  const rows = items.map(item => {
    const tone = item.state === 'failed' ? ' is-bad' : ['approved', 'prepared', 'waiting_for_you', 'awaiting_approval'].includes(item.state) ? ' is-gold' : '';
    const scheduled = !!item.scheduled_at && !['posted', 'rejected', 'failed'].includes(item.state);
    // One action per row, as drawn; the rest stay in the row's details (its title opens them).
    // Gold for the next step of a post that is ready (Prepare post, Open upload page), outlined for every other.
    const ready = !scheduled && ['approved', 'prepared', 'waiting_for_you'].includes(item.state);
    const actions = ctx.itemActions(item).slice(0, 1).map(node => {
      node.classList.remove('btn', 'primary', 'quiet', 'danger', 'link');
      node.classList.add(ready ? 'sc2-gold' : 'sc2-outline', 'sc2-act');
      return node;
    });
    return el('div', { class: 'sc2-pub', 'data-pub': item.post_id, 'aria-label': `${item.title} on ${M.platformName(item.platform)}` }, [
      thumb(ctx, item.channel_id, '', true),
      button('sc2-text sc2-open', [el('span', { class: 'sc2-title', text: item.title }), byLine(ctx, item.channel_id, item.handle)], event => ctx.openPub(item, event.currentTarget),
        { 'aria-label': `${item.title}, ${item.handle}, details` }),
      el('span', { class: 'sc2-pub-when', text: item.state === 'posted' && item.posted_at ? age((Date.now() / 1000 - item.posted_at) / 3600)
        : item.scheduled_at ? `${dayWord(item.scheduled_at)} ${clock12(item.scheduled_at)}` : '' }),
      el('span', { class: 'sc2-pub-state' }, [el('span', { class: `sc2-state${scheduled || item.state === 'posted' ? ' is-outline' : tone}`, text: scheduled ? 'Scheduled' : STATE_SHORT[item.state] || M.stateLabel(item.state) })]),
      el('span', { class: 'sc2-pub-act' }, actions)]);
  });
  return [filters, el('section', { class: 'sc2-tile' }, rows.length ? rows : [empty(all.length ? 'No posts in this state.' : 'No posts yet. They appear here from the first draft to the live link.')]),
    routes].filter(Boolean);
}
// "How posts go out": one row per platform with its way and Settings.
export function postWays(ctx, platforms) {
  if (!platforms.length) return null;
  return tile('How posts go out', platforms.map(p => el('div', { class: 'sc2-way', 'data-publish-way': p.platform }, [
    el('span', { text: M.platformName(p.platform) }), el('span', { class: `sc2-state${p.way === 'API' ? ' is-gold' : ' is-outline'}`, text: p.way }),
    outline('Settings', p.open, { 'aria-label': `${M.platformName(p.platform)} settings` })])), { key: 'ways' });
}
// The boards' order of sections: Overview, Approvals, Pipeline, Calendar, Publishing, Analytics, Report, Settings.
const ORDER = ['dashboard', 'approvals', 'pipeline', 'calendar', 'publishing', 'analytics', 'report', 'settings'];
export const sectionOrder = tabs => [...tabs].sort((a, b) => (ORDER.indexOf(a[0]) + 99) % 99 - (ORDER.indexOf(b[0]) + 99) % 99);
// The Channel tile's round-cornered square Sync.
export const syncButton = fn => button('sc2-quiet sc2-sq sc2-hov', icon('history', 14), fn, { 'aria-label': 'Sync the numbers now', title: 'Sync now' });

// -- Analytics ----------------------------------------------------------------------------------------

// A ranked list: name, a small bar (the leader's gold) and its figure.
function ranked(title, rows, key) {
  const max = Math.max(1e-9, ...rows.map(r => r.value || 0));
  return tile(title, rows.length ? rows.map((r, i) => el('div', { class: 'sc2-rank', 'data-rank': r.name }, [
    el('span', { class: 'sc2-rank-name', text: r.name, title: r.name }),
    el('span', { class: 'sc2-rank-bar', 'aria-hidden': 'true' }, [el('span', { class: i === 0 ? 'is-lead' : '', style: `width:${Math.max(4, Math.round(100 * (r.value || 0) / max))}%` })]),
    el('span', { class: 'sc2-rank-fig', text: r.text })])) : empty('Not enough posts to rank yet.'), { key });
}
const scored = rows => M.rankRows(rows || []).filter(r => r.eligible && r.score != null).slice(0, 5).map(r => ({ name: r.name, value: r.score, text: String(Math.round(r.score)) }));
const watchText = seconds => seconds >= 3600 ? `${Math.round(seconds / 3600)} h` : seconds >= 60 ? `${Math.round(seconds / 60)} min` : `${Math.round(seconds)} s`;

// This week (two columns wide) and Top posts; then Formats, Styles and Niches. kept: today's decisions and team settings.
export async function analytics(ctx, channel, board, kept = []) {
  const week = Date.now() / 1000 - 7 * 86400;
  const posted = M.latestPosted(ctx.pubItems(), 200, channel?.id ?? null);
  const nums = await ctx.numbersFor(posted.map(i => i.post_id));
  const byId = new Map(posted.map((i, n) => [i.post_id, nums[n]]));
  const thisWeek = posted.map((i, n) => [i, nums[n]]).filter(([i]) => i.posted_at >= week);
  const totals = M.numberTotals(thisWeek.map(([, n]) => n));
  const watch = thisWeek.reduce((t, [, n]) => t + (n?.views || 0) * (n?.avg || 0), 0);
  const { values, day0 } = dayValues(ctx.pubItems(), byId, channel?.id ?? null), max = Math.max(1, ...values);
  const bars = el('div', { class: 'sc2-bars is-tall', 'aria-hidden': 'true' }, values.map((n, i) => el('span', { class: 'sc2-bar-day' }, [
    el('span', { class: i === 6 ? 'is-today' : '', style: `height:${Math.round(12 + 88 * n / max)}px` }),
    el('span', { class: 'sc2-bar-label', text: new Date((day0 + i * 86400) * 1000).toLocaleDateString('en-US', { weekday: 'narrow' }) })])));
  const weekTile = tile('This week', [el('div', { class: 'sc2-stats is-4' }, [stat(num(totals.views), 'Views'), stat(watch ? watchText(watch) : '0', 'Watch time'),
    stat(totals.follows ? `+${num(totals.follows)}` : '0', 'Followers'), stat(String(thisWeek.length), 'Posts')]), bars],
  { wide: true, key: 'week', link: ctx.sync ? syncButton(ctx.sync) : null });
  const owner = M.postChannels(ctx.pubItems());
  const tops = (board?.top_posts || []).filter(t => !channel || owner[t.post_id] === channel.id).slice(0, 5);
  const topNums = await ctx.numbersFor(tops.map(t => t.post_id));
  const topRows = tops.map((t, i) => topNums[i] ? { name: t.title, value: topNums[i].views, text: num(topNums[i].views) }
    : { name: t.title, value: t.score || 0, text: typeof t.score === 'number' ? String(Math.round(t.score)) : '' });
  const grid = [weekTile, ranked('Top posts', topRows, 'top')];
  if (!channel) grid.push(ranked('Formats', scored(board?.formats), 'formats'), ranked('Styles', scored(board?.style_packs), 'styles'), ranked('Niches', scored(board?.niches), 'niches'));
  if (!channel && ctx.decisions) grid.push(decisionsTile(ctx, ctx.decisions));
  return [el('div', { class: 'sc2-tiles' }, grid), kept.length ? el('div', { class: 'sc2-keep' }, kept) : null];
}

// -- Report -------------------------------------------------------------------------------------------

const range = (from, to) => {
  const a = new Date(from * 1000), b = new Date((to - 1) * 1000), m = d => d.toLocaleDateString('en-US', { month: 'short' });
  return a.getMonth() === b.getMonth() ? `${m(a)} ${a.getDate()} to ${b.getDate()}` : `${m(a)} ${a.getDate()} to ${m(b)} ${b.getDate()}`;
};
const change = (now, before) => before ? `${now >= before ? '+' : ''}${Math.round(100 * (now - before) / before)}%` : '';
// The latest week (from the team's report period) and four earlier ones, figured from each post's newest numbers.
export async function report(ctx, rep, board, { inbox, importNumbers, kept = [], channel = null } = {}) {
  const posted = M.latestPosted(ctx.pubItems(), 500, channel?.id ?? null);
  const nums = await ctx.numbersFor(posted.map(i => i.post_id));
  const to = rep?.to || Date.now() / 1000, span = 7 * 86400;
  const weekOf = k => { const end = to - k * span, start = end - span; const rows = posted.map((i, n) => [i, nums[n]]).filter(([i]) => i.posted_at >= start && i.posted_at < end);
    return { start, end, rows, views: rows.reduce((t, [, n]) => t + (n?.views || 0), 0), follows: rows.reduce((t, [, n]) => t + (n?.follows || 0), 0) }; };
  const weeks = [0, 1, 2, 3, 4, 5].map(weekOf), w = weeks[0];
  const best = w.rows.filter(([, n]) => n).sort((a, b) => b[1].views - a[1].views)[0];
  const format = scored(board?.formats)[0];
  const next = M.upcoming(ctx.pubItems(), Date.now() / 1000, 99, channel?.id ?? null).filter(i => i.scheduled_at < Date.now() / 1000 + span).length;
  const delta = change(w.views, weeks[1].views);
  const latest = el('section', { class: 'sc2-tile is-wide', 'data-tile': 'report-week', 'aria-label': `Report, ${range(w.start, w.end)}` }, [
    el('div', { class: 'sc2-tile-head' }, [el('h2', { text: range(w.start, w.end) }), el('span', { class: 'sc2-pair-end' }, [
      outline([icon('inbox', 14), 'Inbox'], inbox, { 'aria-label': 'Send the report to my Inbox' }), outline([icon('upload', 14), 'Import'], importNumbers, { 'aria-label': 'Import numbers' })])]),
    el('div', { class: 'sc2-stats is-4' }, [stat(num(w.views), 'Views'), stat(delta || '0%', 'Change', delta.startsWith('+') && delta !== '+0%'), stat(String(w.rows.length), 'Posted'),
      stat(w.follows ? `+${num(w.follows)}` : '0', 'Followers')]),
    el('div', { class: 'sc2-pair is-line' }, [el('span', { text: 'Best post' }), el('span', { text: best ? best[0].title : 'None yet' })]),
    el('div', { class: 'sc2-pair is-line' }, [el('span', { text: 'Best format' }), el('span', { text: format ? format.name : 'None yet' })]),
    el('div', { class: 'sc2-pair is-line' }, [el('span', { text: 'Next week' }), el('span', { text: next ? `${next} scheduled` : 'Nothing scheduled' })])]);
  const earlier = tile('Earlier', weeks.slice(1, 5).map((k, i) => el('div', { class: 'sc2-pair is-line sc2-earlier' }, [el('span', { text: range(k.start, k.end) }),
    el('b', { text: num(k.views) }), el('span', { class: 'sc2-dim', text: change(k.views, weeks[i + 2].views) })])), { key: 'earlier' });
  return [el('div', { class: 'sc2-tiles' }, [latest, earlier]), kept.length ? el('div', { class: 'sc2-keep' }, kept) : null];
}

// -- A channel's Settings -----------------------------------------------------------------------------

// The board's −/+ stepper around today's number field.
export function stepper(input, label, by = 1) {
  const step = d => () => {
    const min = Number(input.min || 0), max = Number(input.max || 99), v = Math.min(max, Math.max(min, (Number(input.value) || 0) + d));
    input.value = String(v); input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  input.classList.add('sc2-step-num');
  return el('span', { class: 'sc2-step' }, [button('sc2-step-btn', '-', step(-by), { 'aria-label': `One fewer ${label}` }), input,
    button('sc2-step-btn', '+', step(by), { 'aria-label': `One more ${label}` })]);
}
// Look, Sound, Audience and the platform's connection as tiles of label and control; Archive and Save under them.
// tiles: [{title, key, rows: [[label, control, attrs?]], body?}]. foot: {start: [nodes], end: [nodes]}.
export function channelSettings(tiles, foot, kept = []) {
  const grid = el('div', { class: 'sc2-tiles is-two' }, tiles.filter(Boolean).map(t => tile(t.title,
    t.body || t.rows.filter(Boolean).map(([label, control, attrs]) => el('div', { class: 'sc2-pair is-line sc2-set', ...(attrs || {}) }, [el('span', { text: label }), el('span', { class: 'sc2-set-ctl' }, [].concat(control))])),
  { key: t.key })));
  return [grid, el('div', { class: 'sc2-set-foot' }, [el('span', { class: 'sc2-pair-end' }, foot.start), el('span', { class: 'sc2-pair-end' }, foot.end)]),
    kept.length ? el('div', { class: 'sc2-keep' }, kept) : null];
}

// -- Libraries: Formats ---------------------------------------------------------------------------------

// One card a format: its name and state, its score and the platforms it runs on. Opening it shows today's full card.
// formats: [{id, name, state: 'Active'|'Testing'|'Retired', score, platforms: [names], open(event)}]
export function formatCards(formats, kept = []) {
  const cards = formats.map(f => {
    const node = el('button', { type: 'button', class: 'sc2-tile sc2-fmt sc2-hov', 'data-format': f.id, 'aria-label': `${f.name}, ${f.state}${f.score != null ? `, score ${Math.round(f.score)}` : ''}` }, [
      el('span', { class: 'sc2-tile-head' }, [el('span', { class: 'sc2-fmt-name', text: f.name }),
        el('span', { class: `sc2-state${f.state === 'Active' ? ' is-gold is-fill' : ' is-outline'}`, text: f.state })]),
      el('span', { class: 'sc2-fmt-score' }, [el('b', { text: f.score != null ? String(Math.round(f.score)) : '–' }), el('span', { text: f.score != null ? 'score' : 'no score yet' })]),
      el('span', { class: 'sc2-fmt-where', text: f.platforms.join(' · ') || 'No channel yet' })]);
    node.addEventListener('click', event => f.open(event));
    return node;
  });
  return [cards.length ? el('div', { class: 'sc2-fmts' }, cards) : empty('No format cards yet. The Researcher writes one when it finds a format that works, with its sources.'),
    kept.length ? el('div', { class: 'sc2-keep' }, kept) : null];
}

// -- Libraries: Styles ----------------------------------------------------------------------------------

// The pack's own colours: the first is the card, the second its dot. A pack without colours keeps the tile's own.
const hexes = value => typeof value === 'string' ? (/^#[0-9a-f]{3,8}$/i.test(value) ? [value] : [])
  : Array.isArray(value) ? value.flatMap(hexes) : value && typeof value === 'object' ? Object.values(value).flatMap(hexes) : [];
// Yours and Built in, a swatch card each; state pill (Review is a gold button). styles: [{id, name, palette, state, review, open}]
export function styleCards(yours, builtIn, actions, kept = []) {
  const card = s => {
    const [bg, dot] = hexes(s.palette);
    const frame = el('button', { type: 'button', class: 'sc2-swatch sc2-hov', 'data-style': s.id, 'aria-label': `Open ${s.name}`, style: bg ? `background:${bg}` : '' },
      [el('span', { class: 'sc2-swatch-dot', style: dot ? `background:${dot}` : '' })]);
    frame.addEventListener('click', event => s.open(event));
    const state = s.review ? gold('Review', event => s.open(event), { 'aria-label': `Review ${s.name}` })
      : s.state ? el('span', { class: `sc2-state${s.state === 'Approved' ? ' is-fill' : ' is-outline'}`, text: s.state }) : null;
    return el('div', { class: 'sc2-style' }, [frame, el('div', { class: 'sc2-style-foot' }, [el('span', { text: s.name }), state])]);
  };
  return [el('div', { class: 'sc2-style-bar' }, actions),
    el('h3', { class: 'sc2-group-title', text: 'Yours' }),
    yours.length ? el('div', { class: 'sc2-styles' }, yours.map(card)) : empty('No styles of your own yet. Make one from a brief or import one.'),
    builtIn.length ? el('h3', { class: 'sc2-group-title', text: 'Built in' }) : null,
    builtIn.length ? el('div', { class: 'sc2-styles' }, builtIn.map(card)) : null,
    kept.length ? el('div', { class: 'sc2-keep' }, kept) : null];
}

// -- Libraries: Characters ------------------------------------------------------------------------------

// A card a character: its newest reference sheet, name, version and state, or a gold Review when a sheet waits for you.
// characters: [{id, name, version, sheet, state, review, open, reviewNow}]
export function characterCards(characters, kept = []) {
  const card = c => {
    const frame = el('button', { type: 'button', class: 'sc2-swatch sc2-sheet sc2-hov', 'data-character': c.id, 'aria-label': `Open ${c.name}` },
      [c.sheet ? el('img', { src: c.sheet, alt: '', loading: 'lazy' }) : el('span', { class: 'sc2-sheet-none', text: 'No sheet yet' })]);
    frame.addEventListener('click', event => c.open(event));
    const state = c.review ? gold('Review', event => c.reviewNow(event), { 'aria-label': `Review ${c.name}` })
      : el('span', { class: `sc2-state${c.state === 'Approved' ? ' is-fill' : ' is-outline'}`, text: c.state });
    return el('div', { class: 'sc2-style' }, [frame, el('div', { class: 'sc2-style-foot' }, [
      el('span', {}, [c.name, el('span', { class: 'sc2-dim', text: c.version ? `  v${c.version}` : '' })]), state])]);
  };
  return [characters.length ? el('div', { class: 'sc2-styles' }, characters.map(card)) : empty('No reusable characters yet. Characters made for one video stay in that video.'),
    kept.length ? el('div', { class: 'sc2-keep' }, kept) : null];
}

// -- Libraries: Connections -----------------------------------------------------------------------------

// A tile per platform, page reads and Niches, two columns: each tile holds today's rows of that group.
export function connectionTiles(groups, actions = []) {
  return [actions.length ? el('div', { class: 'sc2-style-bar' }, actions) : null,
    el('div', { class: 'sc2-tiles is-two' }, groups.filter(Boolean).map(g => tile(g.title, g.body, { key: g.key })))];
}

// -- Undrawn states (design chat, 2026-12-18) ------------------------------------------------------------

// Platform warning: one line under the channel chips, a card tinted with the danger colour: the failed mark, "YouTube
// warned @cooks", the platform's reason in one faint line, Resolve. It cannot be dismissed. With several, the first and
// "N more", which opens them all. Other urgent findings follow as plain outlined lines with nothing to press.
// warnings: [{id, title, reason, resolve(opener)}]; others: [text]; showAll(opener)
export function warningLine(warnings, others, showAll) {
  if (!warnings.length && !others.length) return null;
  const first = warnings[0];
  return el('div', { class: 'sc2-warns', role: 'alert' }, [
    first ? el('div', { class: 'sc2-warn', 'data-channel-id': first.id }, [el('span', { class: 'sc2-warn-mark', 'aria-hidden': 'true' }, [icon('warning', 16)]),
      el('div', { class: 'sc2-text' }, [el('span', { class: 'sc2-title', text: first.title }), first.reason ? el('span', { class: 'sc2-by sc2-dim', text: first.reason }) : null]),
      warnings.length > 1 ? button('sc2-link', `${warnings.length - 1} more`, event => showAll(event.currentTarget), { 'aria-label': `Show all ${warnings.length} platform warnings` }) : null,
      outline('Resolve', event => first.resolve(event.currentTarget), { 'aria-label': `Resolve warning for ${first.handle}` })]) : null,
    ...others.map(text => el('div', { class: 'sc2-warn is-plain' }, [el('span', { class: 'sc2-title', text })]))]);
}

// Setup not finished, on the Overview: one full-width line over the tiles, gold-tinted: "Set up Content", "4 of 7" with
// a thin gold bar, the next step's name with its own button in gold, Open (the whole checklist) and Hide.
export function setupLine({ done, total, next, action, open, hide }) {
  return el('section', { class: 'sc2-setup', 'data-setup-line': '', 'aria-label': 'Set up Content' }, [
    el('span', { class: 'sc2-title', text: 'Set up Content' }),
    el('span', { class: 'sc2-setup-count' }, [`${done} of ${total}`, el('span', { class: 'sc2-setup-bar', 'aria-hidden': 'true' }, [el('span', { style: `width:${Math.round(100 * done / Math.max(1, total))}%` })])]),
    el('span', { class: 'sc2-setup-next' }, [next ? el('span', { class: 'sc2-ell', text: next }) : null, action]),
    tileLink('Open', event => open(event.currentTarget), 'Open the Content setup'),
    button('sc2-quiet sc2-sq sc2-hov', icon('close', 14), () => hide(), { 'aria-label': 'Hide the Content setup' })]);
}

// -- Second set: pages under a section (spec "Second set", approved 2026-12-15) ------------------------

// A page's head: back, the name, its state, a faint line, and its own buttons at the right.
export function pageHead(ctx, title, { sub = '', state = null, actions = [] } = {}) {
  return el('div', { class: 'sc2-page-head' }, [
    button('sc2-quiet sc2-sq sc2-hov sc2-back', icon('back', 16), () => ctx.back(), { 'aria-label': 'Back' }),
    el('h2', { class: 'sc2-page-title', tabindex: '-1', text: title }), state, sub ? el('span', { class: 'sc2-dim sc2-page-sub', text: sub }) : null,
    el('span', { class: 'sc2-page-actions' }, [].concat(actions).filter(Boolean))]);
}
const listCard = (rows, key) => el('div', { class: 'sc2-list', 'data-list': key }, rows);
const listTitle = text => el('h3', { class: 'sc2-list-title', text });

// A decision's numbers in one short line: "Score 21 · median 58 · 14 posts · 6 weeks".
export function decisionLine(d) {
  const n = d.numbers || {}, p = d.payload || {}, bits = [], has = v => typeof v === 'number' && isFinite(v);
  if (has(n.score)) bits.push(`Score ${Math.round(n.score)}`);
  if (n.winner && has(n.winner.score)) bits.push(`${n.winner.name || 'Winner'} ${Math.round(n.winner.score)}`);
  else if (has(n.team_median)) bits.push(`median ${Math.round(n.team_median)}`);
  if (has(n.posts_scored)) bits.push(`${n.posts_scored} post${n.posts_scored === 1 ? '' : 's'}`);
  if (has(n.age_days) && n.age_days >= 14) bits.push(`${Math.round(n.age_days / 7)} weeks`);
  if (has(n.freed_slots)) bits.push(`${n.freed_slots} slot${n.freed_slots === 1 ? '' : 's'} freed`);
  if (!bits.length && p.source) bits.push(p.source);
  return bits.join(' · ') || d.reason || '';
}
// Decisions: Needs you (Reject, gold Confirm), With the Producer, Recent with Confirmed or Rejected and the date.
export function decisionsPage(ctx, sorted, { confirm, reject }) {
  const line = (d, end) => el('div', { class: 'sc2-row', 'data-decision-id': d.id }, [
    el('div', { class: 'sc2-text' }, [el('span', { class: 'sc2-title', text: M.decisionTitle(d) }), el('span', { class: 'sc2-by sc2-dim', text: decisionLine(d), title: d.reason || '' })]),
    ...[].concat(end)]);
  const date = at => at ? new Date(at * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
  const out = [pageHead(ctx, 'Decisions', { sub: sorted.awaiting.length ? `${sorted.awaiting.length} need${sorted.awaiting.length === 1 ? 's' : ''} you` : '' })];
  if (sorted.awaiting.length) out.push(listTitle('Needs you'), listCard(sorted.awaiting.map(d => line(d, [
    outline('Reject', () => reject(d), { 'aria-label': `Reject: ${M.decisionTitle(d)}` }),
    gold([icon('check', 13), 'Confirm'], () => confirm(d), { 'aria-label': `Confirm: ${M.decisionTitle(d)}` })])), 'awaiting'));
  if (sorted.producer.length) out.push(listTitle('With the Producer'), listCard(sorted.producer.map(d => line(d, el('span', { class: 'sc2-state is-outline', text: 'With the Producer' }))), 'producer'));
  out.push(listTitle('Recent'), sorted.recent.length ? listCard(sorted.recent.slice(0, 20).map(d => line(d, el('span', { class: 'sc2-pair-end' }, [
    el('span', { class: `sc2-state${d.status === 'confirmed' ? ' is-fill' : ' is-outline'}`, text: M.decisionStatus(d)[0] }), el('span', { class: 'sc2-dim sc2-date', text: date(d.at) })]))), 'recent')
    : empty('No decisions yet.'));
  return out;
}
// Analytics' way in: a Decisions tile with its count.
export function decisionsTile(ctx, sorted) {
  const n = sorted.awaiting.length;
  return tile('Decisions', [el('p', { class: 'sc2-dim', text: n ? `${n} team decision${n === 1 ? '' : 's'} to confirm.` : sorted.producer.length ? `${sorted.producer.length} with the Producer.` : 'Nothing to decide right now.' })],
    { key: 'decisions', count: n, link: tileLink('Open', () => ctx.openPage('decisions'), 'Open decisions') });
}

// A switch the boards' way: a pill with a knob, gold when on. change(on) runs on the person's click; a refusal puts it back.
export function toggle(label, on, change, attrs = {}) {
  const box = el('input', { type: 'checkbox', role: 'switch', class: 'sc2-switch', 'aria-label': label, ...attrs });
  box.checked = !!on;
  box.addEventListener('change', async () => {
    const want = box.checked; box.disabled = true;
    try { if (await change(want) === false) box.checked = !want; } catch (error) { box.checked = !want; say(error); } finally { box.disabled = false; }
  });
  return box;
}
const setRow = (label, control, attrs = {}) => el('div', { class: 'sc2-pair is-line sc2-set', ...attrs }, [el('span', { text: label }), el('span', { class: 'sc2-set-ctl' }, [].concat(control).filter(Boolean))]);

// Team: Posting, Running and Score in one page (they were the hands-off bar, setup step 7 and the bottom of Analytics).
// t: { handsOff, paused, batch, bots, botCount, routinesOn, routinesTotal, cap, channels, running, weights, and the actions }
export function teamPage(ctx, t) {
  const posting = tile('Posting', [
    setRow('Hands-off posting', toggle('Hands-off posting', t.handsOff, t.setHandsOff), { 'data-team': 'hands-off' }),
    setRow('Pause team', toggle('Pause team', t.paused, t.setPaused), { 'data-team': 'pause' }),
    setRow('Approve all at once', toggle('Approve all at once', t.batch, t.setBatch), { 'data-team': 'batch' })], { key: 'posting' });
  const pick = t.channels.length ? el('select', { class: 'sc2-pick', 'aria-label': 'Channel for one cycle' }, t.channels.map(c => el('option', { value: String(c.id), text: c.handle }))) : null;
  const running = tile('Running', [
    setRow('Bots', [el('span', { class: 'sc2-set-value', text: t.bots }), outline('Open', t.openBots, { 'aria-label': "Open the team's bots" })], { 'data-team': 'bots' }),
    t.routinesTotal ? setRow('Daily routines', [el('span', { class: 'sc2-set-value', text: `${t.routinesOn} of ${t.routinesTotal}` }),
      toggle('Daily routines', t.routinesOn > 0, t.setRoutines)], { 'data-team': 'routines' }) : null,
    setRow('Monthly cap', [el('span', { class: 'sc2-set-value', text: t.cap != null ? `$${Math.round(t.cap)}` : 'None' }),
      outline(t.cap != null ? 'Change' : 'Set', t.changeCap, { 'aria-label': 'Change the monthly spend cap' })], { 'data-team': 'cap' }),
    pick ? setRow('Run one cycle', [pick, outline(t.running ? 'Running' : 'Run', event => t.runCycle(Number(pick.value), event.currentTarget),
      { 'aria-label': 'Run one cycle now', ...(t.running ? { disabled: '' } : {}) })], { 'data-team': 'cycle' }) : null], { key: 'running' });
  const inputs = Object.fromEntries(t.weights.map(([k, label, v]) => [k, el('input', { type: 'number', min: '0', max: '100', step: '5', inputmode: 'numeric', value: String(v), 'aria-label': `${label}, percent of the score` })]));
  const total = el('span', { class: 'sc2-dim', 'data-total': '' });
  const sum = () => { const n = Object.values(inputs).reduce((a, i) => a + (Number(i.value) || 0), 0); total.textContent = String(n); total.classList.toggle('is-bad', n !== 100); };
  Object.values(inputs).forEach(i => i.addEventListener('input', sum)); sum();
  const status = el('p', { class: 'set-error', role: 'alert' });
  const save = gold('Save', async () => {
    status.textContent = '';
    const err = await t.saveWeights(Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value])));
    if (err) status.textContent = err;
  }, { 'aria-label': 'Save score weights' });
  const score = el('section', { class: 'sc2-tile', 'data-tile': 'score', 'aria-label': 'Score' }, [
    el('div', { class: 'sc2-tile-head' }, [el('h2', { text: 'Score' }), total]),
    ...t.weights.map(([k, label]) => setRow(label, stepper(inputs[k], `${label} share`, 5), { 'data-weight': k })),
    status, el('div', { class: 'sc2-tile-foot' }, [save])]);
  return [pageHead(ctx, 'Team', { sub: t.botCount ? `${t.botCount} bots` : '', actions: [outline('Bot reports', t.reports), outline('Templates', t.templates), outline('Setup', t.setup)] }),
    el('div', { class: 'sc2-tiles is-two sc2-team' }, [posting, running, score])];
}

// Setup: "Set up Content", "N of 7" and a thin gold bar, then the eight steps as one list: a numbered mark (a gold check
// when done), the step, its live status line, its state and its buttons; only the next step's first button is gold.
// steps: setupSteps() output; actionsFor(step) gives today's controls for a step; hide() hides setup.
const STEP_STATE = { done: ['Done', 'is-fill'], todo: ['To do', 'is-outline'], blocked: ['Waiting', 'is-outline'], optional: ['Optional', 'is-outline'], warn: ['Needs a fix', 'is-bad'] };
const STEP_LABELS = { 'Add another channel': 'Add another', 'Run one cycle now': 'Run one cycle', 'Turn on daily routines': 'Turn on routines', 'Add the Content Studio team': 'Add the team',
  'Open Connections': 'Connections' };
// The steps' short names on the board; today's longer ones stay in the setup checklist of the old layout.
const STEP_TITLES = { team: 'Add the team', channel: 'Add a channel', look: 'Choose the look', approve: 'Approve a style', youtube: 'Connect YouTube', social: 'TikTok and Instagram',
  start: 'Start the team', post: 'First post' };
export function setupPage(ctx, steps, { actionsFor, hide, whole = false }) {
  const required = steps.filter(st => st.required), left = required.filter(st => st.state !== 'done');
  const next = left[0]?.id;
  const list = el('ol', { class: 'sc2-steps' }, steps.map(step => {
    const [label, tone] = STEP_STATE[step.state] || ['', 'is-outline'];
    const mark = el('span', { class: `sc2-step-mark${step.state === 'done' ? ' is-done' : ''}`, 'aria-hidden': 'true' }, [step.state === 'done' ? icon('check', 12) : String(step.n)]);
    // Only the step's controls (its buttons and the channel pick); today's explaining notes are gone (spec, second set).
    const found = [...actionsFor(step).querySelectorAll('button, label.sc-inline-field')].filter(n => !n.closest('label.sc-inline-field') || n.matches('label'));
    const controls = el('span', { class: 'sc-actions' }, found);
    controls.querySelectorAll('button').forEach((b, i) => {
      const text = b.textContent.trim(), short = step.id === 'youtube' && i === 0 ? 'Connect' : STEP_LABELS[text];
      if (short) { if (!b.getAttribute('aria-label')) b.setAttribute('aria-label', text); b.textContent = short; }
      b.className = step.id === next && i === 0 ? 'sc2-gold' : 'sc2-outline sc2-hov';
    });
    return el('li', { class: 'sc2-row sc2-setup-step', 'data-step': step.id, 'data-state': step.state }, [mark,
      el('div', { class: 'sc2-text' }, [el('span', { class: 'sc2-title', text: STEP_TITLES[step.id] || step.title }), el('span', { class: 'sc2-by sc2-dim', 'data-step-status': '', text: String(step.text || '').replace(/\.$/, '') })]),
      el('span', { class: 'sc2-step-end' }, [el('span', { class: `sc2-state ${tone}`, text: step.state === 'optional' && step.required ? 'To do' : label }), controls])]);
  }));
  const done = required.length - left.length;
  return [el('section', { class: `sc2-setup-page${whole ? ' is-whole' : ''}`, 'aria-labelledby': 'sc2-setup-title' }, [
    el('div', { class: 'sc2-setup-top' }, [
      whole ? null : button('sc2-quiet sc2-sq sc2-hov sc2-back', icon('back', 16), () => ctx.back(), { 'aria-label': 'Back' }),
      el('h2', { class: 'sc2-page-title', id: 'sc2-setup-title', tabindex: '-1', text: 'Set up Content' }),
      el('span', { class: 'sc2-dim sc2-setup-of', 'data-setup-left': left.length, text: `${done} of ${required.length}` })]),
    el('div', { class: 'sc2-setup-track', 'aria-hidden': 'true' }, [el('span', { style: `width:${Math.round(100 * done / Math.max(1, required.length))}%` })]),
    el('div', { class: 'sc2-list sc2-setup-list' }, [list]),
    el('div', { class: 'sc2-setup-foot' }, [el('span', { class: 'sc2-dim', text: 'Nothing is posted without your OK. Kairos never creates accounts.' }),
      hide ? quiet('Hide setup', () => hide(), { 'aria-label': 'Hide the Content setup' }) : null])])];
}

// Import numbers: a sheet in three steps, File, Columns, Check, shown as a switch at the top. The rules are today's
// (M.parseCsv, M.guessMapping, M.buildImport); importRows(body) sends them and returns how many were stored.
const FIELD_SHORT = { post: 'Post', views: 'Views', avg_view_duration_s: 'Average view duration', video_length_s: 'Video length', likes: 'Likes', comments: 'Comments',
  shares: 'Shares', follows_gained: 'Follows gained', taken_at: 'Date' };
export function importSheet(posts, { importRows, cancel }) {
  let step = 'file', parsed = null, mapping = {}, built = null;
  const paste = el('textarea', { class: 'sc2-paste', rows: 4, 'aria-label': 'Paste rows', placeholder: '' });
  const file = el('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv', 'aria-label': 'Choose a CSV file', class: 'sc2-file' });
  const length = el('input', { type: 'number', min: '1', inputmode: 'numeric', class: 'sc2-len-in', 'aria-label': 'Length when the file has none, in seconds', value: '' });
  const error = el('p', { class: 'set-error', role: 'alert' });
  const body = el('div', { class: 'sc2-import' });
  const steps = [['file', '1', 'File'], ['columns', '2', 'Columns'], ['check', '3', 'Check']];
  const go = next => { step = next; draw(); };
  const read = () => {
    parsed = M.parseCsv(paste.value);
    if (parsed.headers.length < 2 || !parsed.rows.length) { error.textContent = 'Add a header row and at least one row of numbers.'; return false; }
    mapping = M.guessMapping(parsed.headers); error.textContent = ''; return true;
  };
  file.addEventListener('change', async () => { const f = file.files[0]; if (f) { paste.value = await f.text(); if (read()) go('columns'); } });
  const switcher = () => el('div', { class: 'sc2-seg', role: 'tablist', 'aria-label': 'Import steps' }, steps.map(([id, n, label]) =>
    el('span', { class: `sc2-seg-item${id === step ? ' is-on' : ''}`, role: 'tab', 'aria-selected': String(id === step), 'data-import-step': id }, [el('span', { class: 'sc2-dim', text: n }), label])));
  const foot = (...nodes) => el('div', { class: 'sc2-import-foot' }, nodes.filter(Boolean));
  function draw() {
    const top = el('div', { class: 'sc2-import-top' }, [switcher()]);
    if (step === 'file') {
      const pick = outline('Choose file', () => file.click(), { 'aria-label': 'Choose a CSV file' });
      body.replaceChildren(top, el('div', { class: 'sc2-drop', 'data-drop': '' }, [icon('upload', 16), el('span', { text: 'CSV from YouTube, TikTok or Instagram' }), pick, file]),
        el('label', { class: 'sc2-paste-label' }, [el('span', { class: 'sc2-dim', text: 'Or paste rows' }), paste]), error,
        foot(el('span'), el('span', { class: 'sc2-pair-end' }, [outline('Cancel', () => cancel()), gold('Next', () => { if (read()) go('columns'); }, { 'aria-label': 'Next: columns' })])));
      const drop = body.querySelector('[data-drop]');
      drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('is-over'); });
      drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
      drop.addEventListener('drop', async event => { event.preventDefault(); drop.classList.remove('is-over'); const f = event.dataTransfer?.files?.[0]; if (f) { paste.value = await f.text(); if (read()) go('columns'); } });
    } else if (step === 'columns') {
      const rows = M.IMPORT_FIELDS.map(field => {
        const pick = el('select', { class: 'sc2-col', 'aria-label': `Column for ${FIELD_SHORT[field.key] || field.label}` },
          [el('option', { value: '-1', text: field.required ? 'Choose' : 'Not in file' }), ...parsed.headers.map((h, i) => el('option', { value: String(i), text: h || `Column ${i + 1}` }))]);
        pick.value = String(mapping[field.key] ?? -1);
        const mark = () => pick.classList.toggle('is-missing', pick.value === '-1');
        pick.addEventListener('change', () => { mapping[field.key] = Number(pick.value); mark(); }); mark();
        return el('div', { class: 'sc2-pair is-line sc2-set', 'data-field': field.key }, [el('span', { text: FIELD_SHORT[field.key] || field.label }), el('span', { class: 'sc2-set-ctl' }, [pick])]);
      });
      body.replaceChildren(top, el('div', { class: 'sc2-cols' }, rows),
        el('div', { class: 'sc2-pair sc2-set sc2-len-row' }, [el('span', { text: 'Length when the file has none' }), el('span', { class: 'sc2-set-ctl' }, [length, el('span', { class: 'sc2-dim', text: 's' })])]),
        error, foot(el('span', { class: 'sc2-dim', text: `${parsed.rows.length} row${parsed.rows.length === 1 ? '' : 's'}` }),
          el('span', { class: 'sc2-pair-end' }, [outline('Back', () => go('file')), gold('Next', () => {
            const missing = M.IMPORT_FIELDS.filter(f => f.required && !(mapping[f.key] >= 0));
            if (missing.length) { error.textContent = `Choose a column for ${missing.map(f => FIELD_SHORT[f.key]).join(', ')}.`; return; }
            error.textContent = ''; go('check');
          }, { 'aria-label': 'Next: check' })])));
    } else {
      built = posts.length ? M.buildImport(parsed.rows, mapping, posts, { defaultLength: Number(length.value) || null }) : null;
      const ready = built ? built.body.rows.length : 0;
      const problems = built ? built.problems : [{ line: 0, text: 'Numbers attach to posted posts. Mark a post as posted first.' }];
      body.replaceChildren(...[top, el('div', { class: 'sc2-import-count' }, [el('span', { class: 'sc2-big', text: String(ready) }), el('span', { class: 'sc2-dim', text: ` of ${parsed.rows.length} rows ready` })]),
        problems.length ? el('div', { class: 'sc2-problems' }, problems.slice(0, 8).map(p => el('div', { class: 'sc2-pair is-line' }, [el('span', { class: 'sc2-dim', text: p.line ? `Line ${p.line}` : '' }), el('span', { class: 'sc2-bad', text: p.text.charAt(0).toUpperCase() + p.text.slice(1) })]))) : null,
        problems.length > 8 ? el('p', { class: 'sc2-dim', text: `And ${problems.length - 8} more.` }) : null, error,
        foot(el('span'), el('span', { class: 'sc2-pair-end' }, [outline('Back', () => go('columns')),
          ready ? gold([icon('check', 13), `Import ${ready} row${ready === 1 ? '' : 's'}`], async () => {
            try { const stored = await importRows(built.body); body.replaceChildren(top, el('p', { role: 'status', text: `Imported ${stored} rows.` }), foot(el('span'), gold('Done', () => cancel()))); }
            catch (e) { error.textContent = e?.message || 'The import did not go through.'; }
          }) : null]))].filter(Boolean));
    }
    body.querySelector('textarea, select, .sc2-gold')?.focus?.();
  }
  draw();
  return body;
}

// A style, a page of its own (opened from its card). Top: back, name, state, "Version 3 · 2 channels", Edit and icons for
// Duplicate, Export, Share, Delete. Left: the sample, then Look with Contact sheet. Right: Versions, Director brief (shown,
// not folded), Cannot draw; a reference video's lines and the exact-match choice stay under them as today.
// st: { name, state, sub, sample, sheet, base, palette, facts: [[label, text]], versions: [{version, state, approved, note, action}],
//   brief, cannot: [text], kept: [nodes], edit, duplicate, exportHref, share (node), remove }
const BASE_NAMES = { 'glossy-3d': 'Glossy 3D', 'voxel-3d': 'Blocky 3D', 'world-25d': 'Flat in 3D sets', 'flat-2d': 'Flat 2D', 'motion-type': 'Motion type' };
const iconButton = (name, label, fn) => button('sc2-quiet sc2-sq sc2-hov', icon(name, 15), fn, { 'aria-label': label, title: label });
const versionRow = v => el('div', { class: 'sc2-row sc2-version', 'data-version': String(v.version) }, [
  el('span', { class: 'sc2-title', text: `Version ${v.version}` }),
  el('span', { class: `sc2-state ${v.approved ? 'is-fill' : v.rejected ? 'is-bad' : 'is-outline'}`, text: v.state }),
  v.note ? el('span', { class: 'sc2-dim sc2-ell sc2-version-note', text: v.note, title: v.note }) : el('span', { class: 'sc2-version-note' }), v.action || null]);
export function stylePage(ctx, st) {
  // Today's Share button (libraryShare.js), drawn as the board's icon button.
  if (st.share) { st.share.className = 'sc2-quiet sc2-sq sc2-hov library-share'; st.share.replaceChildren(icon('share', 15)); st.share.setAttribute('aria-label', `Share ${st.name} with this Kairos`); }
  const exp = st.exportHref ? el('a', { class: 'sc2-quiet sc2-sq sc2-hov', href: st.exportHref, download: '', 'aria-label': `Export ${st.name}`, title: 'Export' }, [icon('download', 15)]) : null;
  const head = pageHead(ctx, st.name, { state: el('span', { class: `sc2-state ${st.approved ? 'is-fill' : 'is-outline'}`, text: st.state }), sub: st.sub,
    actions: [outline([icon('edit', 13), 'Edit'], st.edit, { 'aria-label': `Edit ${st.name}` }), iconButton('copy', `Duplicate ${st.name}`, st.duplicate), exp, st.share,
      iconButton('trash', `Delete ${st.name}`, st.remove)] });
  const player = st.sample ? el('video', { class: 'sc2-player', src: st.sample, controls: '', preload: 'metadata', 'aria-label': `Sample video of ${st.name}` })
    : el('div', { class: 'sc2-player is-empty', style: st.palette[0] ? `background:${st.palette[0]}` : '' }, [el('span', { class: 'sc2-dim', text: 'No sample yet' })]);
  const look = tile('Look', [
    el('div', { class: 'sc2-pair is-line sc2-set' }, [el('span', { text: 'Base' }), el('span', { text: BASE_NAMES[st.base] || st.base || '' })]),
    st.palette.length ? el('div', { class: 'sc2-pair is-line sc2-set', 'data-palette': '' }, [el('span', { text: 'Palette' }),
      el('span', { class: 'sc2-pal' }, st.palette.slice(0, 6).map(c => el('span', { class: 'sc2-pal-dot', style: `background:${c}` })))]) : null,
    ...st.facts.map(([label, text]) => el('div', { class: 'sc2-pair is-line sc2-set sc2-fact' }, [el('span', { text: label }), el('span', { class: 'sc2-fact-text', text })]))],
  { key: 'look', link: st.sheet ? el('a', { class: 'sc2-link', href: st.sheet, target: '_blank', rel: 'noopener', text: 'Contact sheet' }) : null });
  const side = [tile('Versions', st.versions.map(versionRow), { key: 'versions' }),
    st.brief ? tile('Director brief', [el('p', { class: 'sc2-brief', text: st.brief })], { key: 'brief' }) : null,
    st.cannot.length ? tile('Cannot draw', st.cannot.map(text => el('p', { class: 'sc2-plain', text })), { key: 'cannot' }) : null, ...st.kept];
  return [head, el('div', { class: 'sc2-detail' }, [el('div', { class: 'sc2-detail-main' }, [player, look]), el('div', { class: 'sc2-detail-side' }, side.filter(Boolean))])];
}

// A character, a page of its own: back, name, state, "Mascot · videos cast version 3"; New version, Delete. Left: the
// sheet's poses, then Design. Right: Versions. ch: { name, state, approved, sub, sheet, poses: [label], design: [[label, value]],
// colours: [[label, hex]], versions, newVersion, remove, kept }
export function characterPage(ctx, ch) {
  const head = pageHead(ctx, ch.name, { state: el('span', { class: `sc2-state ${ch.approved ? 'is-fill' : 'is-outline'}`, text: ch.state }), sub: ch.sub,
    actions: [ch.newVersion ? outline([icon('plus', 13), 'New version'], ch.newVersion, { 'aria-label': `New version of ${ch.name}` }) : null, iconButton('trash', `Delete ${ch.name}`, ch.remove)] });
  const sheet = el('div', { class: 'sc2-tile sc2-poses', 'data-tile': 'sheet' }, ch.sheet
    ? [el('img', { class: 'sc2-sheet-full', src: ch.sheet, alt: `Character sheet of ${ch.name}: ${ch.poses.join(', ')}`, loading: 'lazy' }),
      el('div', { class: 'sc2-pose-names', 'aria-hidden': 'true' }, ch.poses.map(p => el('span', { text: p })))]
    : [el('p', { class: 'sc2-dim', text: 'No sheet yet' })]);
  const design = tile('Design', [...ch.design.map(([label, value]) => el('div', { class: 'sc2-pair is-line sc2-set sc2-fact' }, [el('span', { text: label }), el('span', { class: 'sc2-fact-text', text: value })])),
    ch.colours.length ? el('div', { class: 'sc2-pair is-line sc2-set', 'data-colours': '' }, [el('span', { text: 'Colours' }),
      el('span', { class: 'sc2-colours' }, ch.colours.map(([label, hex]) => el('span', { class: 'sc2-colour' }, [el('span', { class: 'sc2-pal-dot', style: `background:${hex}` }), label])))]) : null,
    ch.usedIn ? el('div', { class: 'sc2-pair is-line sc2-set' }, [el('span', { text: 'Used in' }), el('span', { text: ch.usedIn })]) : null], { key: 'design' });
  return [head, el('div', { class: 'sc2-detail' }, [el('div', { class: 'sc2-detail-main' }, [sheet, design]),
    el('div', { class: 'sc2-detail-side' }, [tile('Versions', ch.versions.map(versionRow), { key: 'versions' }), ...ch.kept])])];
}

export const paletteOf = value => [...new Set(hexes(value))];

// The edit modes of a style and a character: "Edit Orbit", "Saves as version 4, a draft", Cancel and gold Save new
// version. Fields: [label, control, stacked?]. A character's sheet stays on the left (the saved sheet: Kairos draws a new
// one when its version's sheet is made).
export function editPage(ctx, { title, sub, cancel, save, status, left = [], right = [], sheet = null }) {
  const field = f => {
    if (!f) return null;
    const [label, control, stacked] = f;
    if (control?.setAttribute && !control.getAttribute('aria-label')) control.setAttribute('aria-label', label);
    return el('div', { class: `sc2-field${stacked ? ' is-stacked' : ''}` }, [el('span', { class: 'sc2-field-label', text: label }), el('span', { class: 'sc2-field-ctl' }, [control])]);
  };
  const head = pageHead(ctx, title, { sub, actions: [outline('Cancel', () => cancel()), gold([icon('check', 13), 'Save new version'], () => save(), { 'aria-label': 'Save new version' })] });
  const card = fields => el('div', { class: 'sc2-tile sc2-form' }, fields.map(field).filter(Boolean));
  const main = sheet ? el('div', { class: 'sc2-tile sc2-poses', 'data-tile': 'sheet' }, sheet.src
    ? [el('img', { class: 'sc2-sheet-full', src: sheet.src, alt: `Character sheet of ${sheet.name}`, loading: 'lazy' }), el('div', { class: 'sc2-pose-names', 'aria-hidden': 'true' }, sheet.poses.map(p => el('span', { text: p })))]
    : [el('p', { class: 'sc2-dim', text: 'No sheet yet' })]) : card(left);
  return [head, status, el('div', { class: `sc2-detail${sheet ? '' : ' is-even'}`, 'data-edit': '' }, [main, card(right)])];
}
// One-of choices as pills, driving a select that stays the value (hidden).
export function choiceChips(select) {
  const wrap = el('span', { class: 'sc2-choices', role: 'radiogroup', 'aria-label': select.getAttribute('aria-label') || '' });
  const draw = () => wrap.replaceChildren(select, ...[...select.options].map(o => {
    const b = button(`sc2-choice sc2-hov${o.value === select.value ? ' is-on' : ''}`, o.textContent.replace(/ \(built in\)$/, '').replace(/^(Sentence|Upper) case$/, '$1'), () => { select.value = o.value; select.dispatchEvent(new Event('change', { bubbles: true })); draw(); wrap.querySelector('.is-on')?.focus(); },
      { role: 'radio', 'aria-checked': String(o.value === select.value), ...(o.disabled ? { disabled: '' } : {}) });
    return b;
  }));
  select.hidden = true; draw();
  return wrap;
}
// An on/off select as a switch.
export function selectSwitch(select, label) {
  select.hidden = true;
  return el('span', { class: 'sc2-set-ctl' }, [select, toggle(label, select.value === 'on', on => { select.value = on ? 'on' : 'off'; })]);
}
// Colour pickers as chips: the swatch (the native picker, transparent over it) and the name. colours: [[key, label, input]]
export function colourChips(colours) {
  return el('span', { class: 'sc2-choices' }, colours.map(([, label, input]) => {
    const dot = el('span', { class: 'sc2-pal-dot', style: `background:${input.value}` });
    input.classList.add('sc2-colour-in'); input.addEventListener('input', () => { dot.style.background = input.value; });
    return el('label', { class: 'sc2-choice sc2-colour-chip' }, [dot, label === 'Body shade' ? 'Shade' : label, input]);
  }));
}


// -- Gaps: watching a video, the drawn confirm sheet, Edit post and Recently deleted (spec: first, third and fourth sets) -----------

// Watching a video that waits for approval (Dark-review board): back, the title and channel, then Reject, "Send 2 edits" (only
// when there is an edit) and a gold Approve. Left: the player, one line with play, the time and the scrubber (a dot for every
// note at its moment: gold for an edit, grey for a comment), then the post's other parts. Right (340 px): Notes in time order,
// each its moment (click to jump), its text and a tag; the composer at the bottom takes the moment when typing starts.
// w: { post, notes, src, seconds, reject(opener), approve(), sendEdits(), addNote({at_s, kind, text}) -> note, resolve(note),
//   edit(opener), parts: [[label, text]] }
export function watchPage(ctx, w) {
  const post = w.post;
  let notes = M.sortNotes(w.notes), mode = 'edit', typedAt = null, now = 0, seconds = Number(w.seconds) || 0;
  const video = w.src ? el('video', { class: 'sc2-watch-video', src: w.src, preload: /^https?:/.test(w.src) ? 'none' : 'metadata', playsinline: '', 'aria-label': `Video: ${post.title}` }) : null;
  const total = () => seconds || Math.max(0, ...notes.map(n => n.at_s));
  const play = button('sc2-quiet sc2-sq sc2-hov', icon('play', 15), () => { if (video) video.paused ? video.play() : video.pause(); }, { 'aria-label': 'Play', ...(video ? {} : { disabled: '' }) });
  const time = el('span', { class: 'sc2-watch-time', 'data-watch-time': '' });
  const scrub = el('input', { type: 'range', class: 'sc2-scrub-input', min: '0', max: '1000', step: '1', value: '0', 'aria-label': 'Position in the video' });
  const dots = el('span', { class: 'sc2-scrub-dots', 'aria-hidden': 'true' });
  const track = el('div', { class: 'sc2-scrub' }, [scrub, dots]);
  const chip = el('span', { class: 'sc2-note-chip', 'data-note-moment': '' });
  const list = el('div', { class: 'sc2-notes-list', 'data-notes': '' });
  const count = el('span', { class: 'sc2-dim sc2-notes-count' });
  const input = el('input', { type: 'text', class: 'sc2-note-input', 'aria-label': 'Note', maxlength: '2000', autocomplete: 'off' });
  const modeButtons = M.NOTE_KINDS.map(([kind, label]) => button('sc2-mode sc2-hov', label, () => { mode = kind; paintMode(); input.focus(); }, { role: 'radio', 'data-mode': kind }));
  const send = button('sc2-note-send', icon('up', 14), () => add(), { 'aria-label': 'Add note' });
  const sendEdits = withClass(outline([icon('edit', 13), ''], () => w.sendEdits(M.unsentEdits(notes).length)), 'sc2-gold-outline');
  const paintTime = () => {
    time.textContent = `${M.moment(now)} / ${M.moment(total())}`;
    scrub.value = String(total() ? Math.round(1000 * Math.min(1, now / total())) : 0); scrub.style.setProperty('--p', `${Number(scrub.value) / 10}%`);
    chip.textContent = M.moment(typedAt ?? now);
  };
  const paintMode = () => { for (const b of modeButtons) { const on = b.dataset.mode === mode; b.classList.toggle('is-on', on); b.setAttribute('aria-checked', String(on)); } input.placeholder = mode === 'edit' ? 'Ask for a change at this moment' : 'Leave a comment at this moment'; };
  const paintNotes = () => {
    const unsent = M.unsentEdits(notes).length;
    count.textContent = String(notes.length);
    sendEdits.hidden = !unsent; sendEdits.lastChild && (sendEdits.lastChild.textContent = M.sendEditsLabel(unsent));
    sendEdits.setAttribute('aria-label', M.sendEditsLabel(unsent));
    dots.replaceChildren(...M.noteDots(notes, total()).map(d => el('span', { class: `sc2-dot is-${d.kind}`, style: `left:${d.left}%`, 'data-dot': String(d.id) })));
    list.replaceChildren(...(notes.length ? notes.map(n => el('div', { class: 'sc2-note', 'data-note-id': String(n.id), 'data-kind': n.kind }, [
      button('sc2-note-at sc2-hov', M.moment(n.at_s), () => seek(n.at_s), { 'aria-label': `Jump to ${M.moment(n.at_s)}` }),
      el('span', { class: 'sc2-note-text', text: n.text }),
      el('span', { class: `sc2-note-tag is-${n.kind}`, text: n.kind === 'edit' && n.sent_at != null ? 'Sent' : M.noteTag(n.kind) }),
      button('sc2-quiet sc2-sq sc2-hov sc2-note-x', icon('check', 13), async () => { await w.resolve(n); notes = notes.filter(x => x.id !== n.id); paintNotes(); }, { 'aria-label': `Resolve the note at ${M.moment(n.at_s)}`, title: 'Resolve' })]))
      : [el('p', { class: 'sc2-dim sc2-notes-empty', text: 'No notes yet. Play the video and leave one at any moment.' })]));
  };
  function seek(t) { now = Math.max(0, Math.min(total() || t, t)); if (video) video.currentTime = now; paintTime(); }
  async function add() {
    const text = input.value.trim();
    if (!text) return;
    const made = await w.addNote({ at_s: typedAt ?? now, kind: mode, text });
    notes = M.sortNotes([...notes, made]); input.value = ''; typedAt = null; paintNotes(); paintTime();
  }
  if (video) {
    video.addEventListener('timeupdate', () => { now = video.currentTime; paintTime(); });
    video.addEventListener('loadedmetadata', () => { if (Number.isFinite(video.duration) && video.duration > 0) { seconds = video.duration; paintTime(); paintNotes(); } });
    const state = () => { const paused = video.paused; play.replaceChildren(icon(paused ? 'play' : 'pause', 15)); play.setAttribute('aria-label', paused ? 'Play' : 'Pause'); };
    video.addEventListener('play', state); video.addEventListener('pause', state);
  }
  scrub.addEventListener('input', () => seek(total() * Number(scrub.value) / 1000));
  input.addEventListener('input', () => { typedAt = input.value ? (typedAt ?? now) : null; paintTime(); });
  input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); add(); } });
  paintMode(); paintNotes(); paintTime();

  const channel = ctx.channelOf(post.channel_id);
  const head = el('div', { class: 'sc2-watch-head' }, [
    el('span', { class: 'sc2-watch-who' }, [button('sc2-quiet sc2-sq sc2-hov sc2-back', icon('back', 16), () => ctx.back(), { 'aria-label': 'Back to Approvals' }),
      el('h2', { class: 'sc2-page-title', tabindex: '-1', text: post.title }), avatar(ctx, channel || { handle: post.handle }, 'mid'), el('span', { class: 'sc2-dim sc2-ell', text: post.handle || channel?.handle || '' })]),
    el('span', { class: 'sc2-page-actions' }, [outline('Reject', event => w.reject(event.currentTarget), { 'aria-label': `Reject ${post.title}` }), sendEdits,
      gold([icon('check', 13), 'Approve'], () => w.approve(M.unsentEdits(notes).length), { 'aria-label': `Approve ${post.title}` })])]);
  const stage = el('div', { class: 'sc2-watch-stage', style: thumbStyle(ctx, post.channel_id) }, video ? [video] : [faint(ctx, post.channel_id), el('span', { class: 'sc2-dim', text: 'No video to play yet' })]);
  const reader = el('div', { class: 'sc2-part', 'data-part-reader': '', hidden: '' });
  let openPart = null;
  const parts = el('div', { class: 'sc2-watch-parts' }, [...w.parts.map(([label, text]) => button('sc2-outline sc2-hov sc2-part-btn', label, () => {
    openPart = openPart === label ? null : label;
    for (const b of parts.querySelectorAll('[data-part]')) b.setAttribute('aria-pressed', String(b.dataset.part === openPart));
    reader.hidden = !openPart; reader.replaceChildren(...(openPart ? [el('h3', { class: 'sc2-list-title', text: label }), el('p', { class: 'sc2-part-text', text: text || 'Nothing yet.' })] : []));
  }, { 'data-part': label, 'aria-pressed': 'false' })), w.edit ? outline([icon('edit', 13), 'Edit post'], event => w.edit(event.currentTarget), { 'aria-label': `Edit ${post.title}` }) : null]);
  const left = el('div', { class: 'sc2-watch-main' }, [stage, el('div', { class: 'sc2-watch-bar' }, [play, time, track]), parts, reader]);
  const composer = el('div', { class: 'sc2-composer' }, [input, el('div', { class: 'sc2-composer-row' }, [
    el('span', { class: 'sc2-composer-left' }, [chip, el('span', { class: 'sc2-modes', role: 'radiogroup', 'aria-label': 'Kind of note' }, modeButtons)]), send])]);
  const aside = el('aside', { class: 'sc2-watch-notes', 'aria-label': 'Notes' }, [el('div', { class: 'sc2-tile-head' }, [el('h2', {}, ['Notes ', count])]), list, composer]);
  return [head, el('div', { class: 'sc2-watch', 'data-watch': String(post.id) }, [left, aside])];
}

// A small confirm sheet (420 px): the question as the title with the item's name beside it, one sentence, Cancel and the action
// (gold when it can be undone or is the normal next step, a danger outline when something is lost). Resolves true or false.
export function confirmSheet(spec, { name = '', opener } = {}) {
  return new Promise(resolve => {
    let settled = false;
    const done = value => { if (!settled) { settled = true; resolve(value); } };
    const sentence = el('p', { class: 'sc2-confirm-text', text: spec.sentence });
    const cancel = outline('Cancel', () => { done(false); dialog.close(); });
    const action = spec.tone === 'danger' ? withClass(outline(spec.action, () => { done(true); dialog.close(); }), 'sc2-red') : gold(spec.action, () => { done(true); dialog.close(); });
    const dialog = openPanelDialog({ title: spec.title, body: el('div', { class: 'sc2 sc2-confirm', 'data-confirm': spec.action }, [sentence]), describe: true,
      footer: el('div', { class: 'sc2 sc2-confirm-foot' }, [cancel, action]), className: 'sc-dialog-panel sc2-sheet-panel sc2-confirm-panel', initialFocus: spec.tone === 'danger' ? cancel : action, opener,
      onClose: () => done(false) });
    if (name) dialog.panel.querySelector('.modal-header > span')?.after(el('span', { class: 'sc2-confirm-name', 'data-confirm-name': '', text: name }));
  });
}

// A sheet with a sentence and two ways on (approving with edits not sent: send them, or approve as it is). Resolves the pick's
// value, or null when it is closed.
export function choiceSheet({ title, sentence, first, second, opener }) {
  return new Promise(resolve => {
    let settled = false;
    const done = value => { if (!settled) { settled = true; resolve(value); } };
    const pick = value => () => { done(value); dialog.close(); };
    const a = outline(first.label, pick(first.value)), b = gold(second.label, pick(second.value));
    const dialog = openPanelDialog({ title, body: el('div', { class: 'sc2 sc2-confirm', 'data-choice': '' }, [el('p', { class: 'sc2-confirm-text', text: sentence })]), describe: true,
      footer: el('div', { class: 'sc2 sc2-confirm-foot' }, [a, b]), className: 'sc-dialog-panel sc2-sheet-panel sc2-confirm-panel', initialFocus: b, opener, onClose: () => done(null) });
  });
}

// Edit post (a sheet over the video): Title, Caption, Script, Made for kids (As the channel, Yes, No), Cancel and gold Save.
// f: { title, caption, script, kids } controls; returns { body, footer }.
export function editPostSheet(f, { save, cancel }) {
  const field = (label, control, stacked = true) => el('div', { class: `sc2-field${stacked ? ' is-stacked' : ''}` }, [el('span', { class: 'sc2-field-label', text: label }), el('span', { class: 'sc2-field-ctl' }, [control])]);
  const body = el('div', { class: 'sc2 sc2-edit-post', 'data-edit-post': '' }, [field('Title', f.title), field('Caption', f.caption), field('Script', f.script), field('Made for kids', choiceChips(f.kids), false)]);
  return { body, footer: el('div', { class: 'sc2 sc2-confirm-foot' }, [quiet('Cancel', () => cancel()), gold('Save', () => save(), { 'aria-label': 'Save the post' })]) };
}

// Recently deleted, a page of its own (from the button under a library's tiles): back, the title, "Kept for 30 days", a danger
// outline "Remove expired" only when something is past 30 days; one row each: swatch, name, when and days left, Restore.
// t: { kind, label, items: [{id, name, hue, text}], expired, restore(item), removeExpired(), forever(item)|null }
export function trashPage(ctx, t) {
  const rows = t.items.map(item => el('div', { class: 'sc2-row sc2-trash-row', 'data-trash-item': item.id }, [
    el('span', { class: 'sc2-trash-swatch', 'aria-hidden': 'true', style: `--sc2-hue:${item.hue}` }),
    el('div', { class: 'sc2-text' }, [el('span', { class: 'sc2-title', text: item.name }), el('span', { class: 'sc2-by sc2-dim', text: item.text })]),
    el('span', { class: 'sc2-pair-btns' }, [t.forever ? withClass(outline('Delete forever', () => t.forever(item), { 'aria-label': `Delete ${item.name} forever` }), 'sc2-red') : null,
      outline('Restore', () => t.restore(item), { 'aria-label': `Restore ${item.name}` })])]));
  return [pageHead(ctx, 'Recently deleted', { sub: 'Kept for 30 days', actions: [t.expired ? withClass(outline('Remove expired', () => t.removeExpired(), { 'aria-label': 'Remove everything past 30 days' }), 'sc2-red') : null] }),
    t.items.length ? listCard(rows, 'trash') : empty(`No deleted ${t.label}.`)];
}
// The button under a library's tiles that opens it, with how many are in it.
export const trashEntry = (count, open, label) => withClass(outline(`Recently deleted${count ? ` ${count}` : ''}`, open, { 'aria-label': `Recently deleted ${label}${count ? `, ${count}` : ''}`, 'data-trash-entry': '' }), 'sc2-trash-entry');
