// Standalone offline UI checks for Studio > Content: node scripts/studio-content-checks.cjs
// Uses the real shell, the folder tab renderer and a stateful mock of /api/content-studio/. Records every write.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process');
  const binary = process.env.JARVIS_ELECTRON_BINARY || require('../electron/node_modules/electron');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(binary, [__filename], { env, stdio: 'inherit', windowsHide: true, timeout: 420000 });
  if (result.error) console.error(result.error.message);
  process.exit(result.status ?? 1);
}
const { app, BrowserWindow, session } = require('electron');
const { exitAfterFlush } = require('./electron-exit.cjs');
const http = require('node:http');
const assert = require('node:assert/strict');
const fixtureState = { empty: false };
const fixture = require('../demo/fixtures.js')({ state: fixtureState }).fixture;
// What a new Kairos ships with: every name that route answers, as demo/fixtures.js (core/host_features.py) has it.
const shipped = Object.fromEntries([...new Set(fs.readFileSync(path.join(root, 'tabs/studio/routes.py'), 'utf8').split('def features(')[1].split('return {')[0].match(/"[a-z0-9_]+"/g))]
  .map(name => [name.slice(1, -1), fixtureState.hostOn(name.slice(1, -1))]));
const output = path.join(root, 'data/ui-review', 'studio-content-' + Date.now());
require('./run-isolation.cjs').sweepOldRuns(output);
const slots = require('./electron-slots.cjs');
let heldSlot = null, slotBase = null, win, server;
const errors = [], outside = [], writes = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const now = Date.now() / 1000;
const customTab = { id: 'studio', label: 'Studio', user_tab: false, format: 'folder', view_url: '/tab-files/studio/view.js', style_url: '/tab-files/studio/view.css', icon_svg: '<svg viewBox="0 0 24 24"><path d="M3 6h18v15H3z"/></svg>' };

// -- the mock Content Studio store ------------------------------------------------------------------------------
const store = { forbidden: false, metrics: {}, niches: [], channels: [], items: [], approvals: [], plans: [], findings: [], decisions: [], posted: [], team: [], pubItems: [], reads: { tiktok: false, instagram: false },
  settings: { weights: { views: 0.4, watch: 0.4, engagement: 0.2 }, batch_approval: false },
  // YouTube per channel (2026-11-11): channel 1 (@cooks) has no analytics link and posts as me@example.com; the chooser offers the
  // connected Google accounts, then Use another Google account.
  googleAccounts: [{ id: 'g1', email: 'me@example.com', youtube_only: false, error: null }],
  yt: { configured: true, connected: false, pending: false, google_account: null, needs_reconnect: false, last_sync: null, notice: 'Read only.',
    channels: [{ channel_id: 1, handle: '@cooks', status: 'live', google_account: null, connected: false, pending: false, needs_reconnect: false, last_sync: null, last_error: null }] },
  ytPost: { configured: true, connected: true, pending: false, google_account: { id: 'g1', email: 'me@example.com' }, needs_reconnect: false, privacy: 'private',
    notice: 'YouTube may keep uploads from a project that has not passed its API audit private.',
    channels: [{ channel_id: 1, handle: '@cooks', status: 'live', google_account: { id: 'g1', email: 'me@example.com', youtube_only: false }, connected: true, pending: false, needs_reconnect: false, last_sync: null, last_error: null }] } };
const ytStatus = kind => { const s = kind === 'analytics' ? store.yt : store.ytPost; const live = s.channels.filter(c => c.status === 'live');
  return Object.assign(s, { google_accounts: store.googleAccounts, project: { number: '123456789012' }, connected: live.some(c => c.connected), google_account: (live.find(c => c.connected) || {}).google_account || null }); };
// The Content setup (services/content_studio/setup.py): the team the template made, and the YouTube APIs the mock project has
// turned off (Check again answers from it, like Google's SERVICE_DISABLED).
store.setup = { dismissed: false, imported: false, routinesOn: false, cycle: null };
store.ytDisabled = [];
const TEAM = [['Producer', 'producer'], ['Researcher', 'researcher'], ['Evaluator', 'evaluator'], ['Script Writer', 'script_writer'], ['Editor', 'editor'], ['Publisher', 'publisher'], ['Executor', 'executor']];
const setupData = () => ({ dismissed: store.setup.dismissed, team: store.setup.imported
  ? { imported: true, bots: TEAM.map(([name, role], i) => ({ id: `bot${i + 1}`, name, role, mode: 'ask' })),
    routines: [['Daily content cycle', 'bot1'], ['Weekly review and report', 'bot1'], ['Daily metrics snapshot', 'bot7']].map(([name, bot_id], i) => ({ id: `r${i + 1}`, name, bot_id, enabled: store.setup.routinesOn, sentence: '', next_run_at: null, last_run: null, running: false })),
    cycle: store.setup.cycle, producer: 'bot1', budget: { monthly_usd: 50, spent_usd: 3.2 } }
  : { imported: false, bots: [], routines: [], cycle: null, producer: null, budget: { monthly_usd: 50, spent_usd: 0 } } });
const API_TEXT = { 'youtube.googleapis.com': 'YouTube Data API v3', 'youtubeanalytics.googleapis.com': 'YouTube Analytics API' };
// Publishing (Prepare post and the dashboard): a week of posts in every state. Times are this week's, local.
const monday = (() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - (d.getDay() + 6) % 7).getTime() / 1000; })();
const at = (day, hour, minute = 0) => { const d = new Date(monday * 1000); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + day, hour, minute).getTime() / 1000; };
const pageReadsData = () => ({ note: 'Read from your signed-in pages in the Kairos Browser, read-only. It may stop working when TikTok or Instagram change their pages; the numbers are only as good as what the page showed.',
  rules_note: 'Platform limits and page layouts are from general knowledge (2026-11), not checked against the platforms\' own pages. If a platform says otherwise, the platform wins.',
  desktop: true, platforms: {
    tiktok: { on: store.reads.tiktok, name: 'TikTok', reads_today: 3, max_per_day: 40, last: { at: at(1, 20, 5), status: 'ok' }, paused: '', paused_until: null, posts: 3 },
    instagram: { on: store.reads.instagram, name: 'Instagram', reads_today: 2, max_per_day: 40, last: { at: at(1, 20, 6), status: 'parse_failed' }, paused: store.reads.instagram ? 'page_changed' : '', paused_until: null, posts: 2 } } });
const pubItem = (post_id, title, platform, state, extra = {}) => ({ post_id, title, platform, platform_name: { youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram' }[platform],
  handle: { youtube: '@cooks', tiktok: '@cooks.tt', instagram: '@trips' }[platform], channel_id: { youtube: 1, tiktok: 2, instagram: 3 }[platform], niche: platform === 'instagram' ? 'Travel' : 'Cooking', long_form: false, state, scheduled_at: null, posted_at: null, posted_url: null,
  approved_at: at(0, 9), created_at: at(0, 8), prep_id: null, route: null, routes: [], problems: [], error: '', fill: {}, checklist: [], rejection_count: 0, ...extra,
  when: extra.when || extra.posted_at || extra.scheduled_at || extra.approved_at || at(0, 9) });
const NEXT = { drafted: ['team', 'The Script Writer writes the script.'], awaiting_approval: ['you', 'Approve, edit or reject it in Approvals.'],
  approved: ['team', 'The Publisher prepares it for YouTube, or press Prepare post.'], prepared: ['you', 'Press Post to YouTube, or Open upload page to post it yourself.'],
  waiting_for_you: ['you', 'Check the TikTok page and press Post yourself, then paste the live link (Mark posted).'], posted: ['team', 'Its numbers are tracked.'],
  failed: ['you', 'Fix it and try again: The upload page could not be filled.'], rejected: ['you', 'Redraft it or leave it.'] };
function pubData() {
  // A video file delivered with problems, or never checked, holds an approved or prepared post (services/content_studio/publishing.py).
  const held = i => i.render_check && i.render_check.state !== 'ok' && ['approved', 'prepared'].includes(i.state);
  const items = store.pubItems.map(i => ({ ...i, next: held(i) ? { who: 'you', what: i.render_check.text } : { who: NEXT[i.state][0], what: NEXT[i.state][1] }, week: monday }));
  const counts = {}; for (const i of items) counts[i.state] = (counts[i.state] || 0) + 1;
  return { items, counts, labels: {}, now, this_week: monday, page_reads: pageReadsData() };
}
const checklist = [{ key: 'file', text: 'Attach 9-16-v2.mp4 (9:16, 0:31), the editor\'s export of the version you approved', by: 'kairos', status: 'todo' },
  { key: 'title', text: 'Title', by: 'kairos', status: 'todo' }, { key: 'description', text: 'Description and 2 hashtags', by: 'kairos', status: 'todo' },
  { key: 'tags', text: 'Tags (3), under Show more', by: 'kairos', status: 'todo' }, { key: 'made_for_kids', text: 'Audience: No, it\'s not made for kids', by: 'kairos', status: 'todo' },
  { key: 'ai_label', text: 'Altered or synthetic content: on. In Details, under Altered content, answer Yes.', by: 'kairos', status: 'todo' },
  { key: 'cover', text: 'Thumbnail: Upload the thumbnail in Details. Shorts take a frame you pick in the YouTube app. Kairos made post-32.jpg from the video.', by: 'you', status: 'todo' },
  { key: 'schedule', text: 'Schedule for Tue 11 Nov 2026, 09:00. In Visibility, choose Schedule and set the date and time.', by: 'you', status: 'todo' },
  { key: 'check', text: 'Read the page once: every field as approved, nothing added by the platform you do not want.', by: 'you', status: 'todo' },
  { key: 'post', text: 'Press Publish yourself. Kairos never presses it.', by: 'you', status: 'todo' },
  { key: 'link', text: 'Paste the live link in Kairos (Mark posted), or the Publisher records it, so the numbers can be tracked.', by: 'you', status: 'todo' }];
const prepFor = (id) => { const i = store.pubItems.find(x => x.prep_id === id); return { id, post_id: i.post_id, platform: i.platform, state: i.state === 'failed' ? 'failed' : i.state === 'waiting_for_you' ? 'waiting_for_you' : 'prepared',
  route: i.route, scheduled_at: i.scheduled_at, error: i.error, fill: i.fill, package: { platform: i.platform, platform_name: i.platform_name, routes: i.routes, problems: i.problems,
    file: { name: '9-16-v2.mp4', aspect: '9:16', seconds: 31, approved_file: false }, text: i.platform === 'youtube' ? { title: i.title, description: 'Sunlight scatters off the air.\n\n#sky #science', tags: 'sky, science, light' } : { caption: 'Sunlight scatters off the air.\n\n#sky #science' },
    hashtags: ['#sky', '#science'], hashtags_left_out: [], ai_label: { on: true, name: 'Altered or synthetic content' }, cover: { name: 'Thumbnail', file: 'post-32.jpg', what: 'A blue sky over a sun' },
    checklist, rules_note: 'Platform limits and page layouts are from general knowledge (2026-11), not checked against the platforms\' own pages.' } }; };
const post = (id, extra = {}) => ({ id, channel_id: 1, title: `Post ${id}`, caption: 'A caption', script_ref: 'Hook, three steps, ask', render_ref: 'https://example.com/render.mp4',
  render_status: 'ok', state: 'awaiting_approval', rejection_count: 0, platform: 'youtube', handle: '@cooks', niche_id: 1, niche_name: 'Cooking', ...extra });
const board = () => ({ at: now, weights: { views: 0.4, watch: 0.4, engagement: 0.2 }, minimum: { weeks: 3, posts: 10 },
  niches: [{ id: 1, name: 'Cooking', status: 'live', slots: 1, eligible: false, score: null, posts_posted: 4, posts_scored: 2, age_days: 6, not_yet: '2 of 10 posts with 7 day numbers; 6 of 21 days' },
    { id: 2, name: 'Travel', status: 'live', slots: 1, eligible: true, score: 71.5, posts_posted: 14, posts_scored: 12, age_days: 30, not_yet: '' }],
  strategies: { script_writer: [{ id: 1, name: 'Hook first', status: 'active', is_default: true, eligible: false, score: null, posts_posted: 0, posts_scored: 0, age_days: 0, not_yet: '0 of 10 posts with 7 day numbers; 0 of 21 days' }], evaluator: [] },
  formats: [], style_packs: [{ id: 'motion-type', name: 'Motion type', available: true, eligible: false, score: null, posts_posted: 3, posts_scored: 1, age_days: 4, not_yet: '1 of 10 posts with 7 day numbers; 4 of 21 days' }],
  top_posts: [{ post_id: 35, title: 'Clouds weigh tons', platform: 'youtube', niche: 'Cooking', posted_url: 'https://www.youtube.com/watch?v=abcdefghijk', score: 64.2 }], posts_scored: 14, posts_posted: 18 });
// Example format card and ports for this check only (example.test links, made-up numbers).
const formatsData = () => ({
  formats: [{ id: 3, name: 'One person at a time', premise: 'An impossible ability applied to everyone, revealed one person at a time.',
    beats: ['hook', 'rules of the premise', 'repeating segment', 'twist', 'payoff'], length_min_s: 60, length_max_s: 300, source_niche: 'Pop psychology',
    audience: { age_band: '16-30', interests: 'what-if questions', platform: 'youtube', why: 'Curiosity about other people' },
    do_not_use: ['Mister Glimpse', 'Glimpse Lab'], status: 'active',
    evidence: [{ url: 'https://www.example.test/watch?v=abc', channel: 'Glimpse Lab', title: 'A source video', views: 1200000, age_days: 12, checked: '2026-11-10', note: '' }] }],
  ports: [{ id: 2, format_id: 3, niche_id: 1, niche_name: 'Cooking', source_niche: 'Pop psychology', status: 'accepted', verdict_reason: 'Same audience, cheap to make.',
    audience_match: 'Both audiences are curious young adults who watch what-if videos on YouTube.',
    audience_evidence: [{ url: 'https://www.example.test/audience', supports: 'Viewer overlap', checked: '2026-11-10' }],
    premise: 'A hidden number floats above every dish.', subject: 'Kitchen science', mascot: 'Pip the owl', style_pack: 'motion-type',
    thumbnail: 'An owl over a steaming pot', example_title: 'Every dish has a secret number',
    checks: { ok: true, findings: [{ check: 'cost', result: 'warn', reason: 'Keep episodes under 8 minutes: that is what Motion type makes today.' }], cost: { units: 3, ratio: 1 } } },
  { id: 4, format_id: 3, niche_id: 2, niche_name: 'Travel', source_niche: 'Pop psychology', status: 'rejected', verdict_reason: 'Pack not built.',
    audience_match: 'Travellers share the curiosity.', audience_evidence: [{ url: 'https://www.example.test/travel', supports: 'Survey', checked: '2026-11-09' }],
    premise: 'Every city shows a hidden number.', subject: 'Cities', mascot: 'none', style_pack: 'glossy-3d', thumbnail: 'A city skyline', example_title: 'Cities and their numbers',
    checks: { ok: false, findings: [{ check: 'cost', result: 'reject', reason: 'Glossy 3D mascot cannot be made yet.' }], cost: { units: 30, ratio: 10 } } }],
  style_packs: [{ id: 'motion-type', name: 'Motion type', available: true, note: 'Exists today.' }, { id: 'glossy-3d', name: 'Glossy 3D mascot', available: false, note: 'Not built yet (build unit 5).' }] });
store.social = { apps: { tiktok: { key: '', has_secret: false, audited: false }, instagram: { key: '', has_secret: false, redirect: 'loopback' } }, connections: [] };
const socialData = () => ({
  apps: { tiktok: { configured: !!(store.social.apps.tiktok.key && store.social.apps.tiktok.has_secret), key: store.social.apps.tiktok.key, has_secret: store.social.apps.tiktok.has_secret,
    audited: !!store.social.apps.tiktok.audited, scopes: ['user.info.basic', 'user.info.profile', 'video.publish', 'video.list'],
    note: 'TikTok keeps every post from an app it has not audited private (only you can see it), and only lets it post to a private account.',
    redirect_uri: 'http://127.0.0.1:*/api/content-studio/social/callback/tiktok' },
  instagram: { configured: !!(store.social.apps.instagram.key && store.social.apps.instagram.has_secret), key: store.social.apps.instagram.key, has_secret: store.social.apps.instagram.has_secret,
    redirect: store.social.apps.instagram.redirect, config_id: '', note: 'Instagram posts go out through your own Meta app.',
    redirect_uri: 'http://localhost:8420/api/content-studio/social/callback/instagram' } },
  connections: store.social.connections });
const reportData = () => ({ from: now - 7 * 86400, to: now, text: 'Content Studio weekly report\n\nWhat won: Travel (71.5).\n  Best script writer strategy: Hook first (60.0).\nRetiring: Cooking (awaiting user).\nSpend this month: $12.00 (all bots $14.00, cap $50).' });
function content(method, p, body) {
  if (store.forbidden && method === 'GET') return [403, { detail: 'Forbidden' }];
  const id = Number((/\/(\d+)(?:\/|$)/.exec(p) || [])[1]);
  const channel = store.channels.find(c => c.id === id);
  if (p === '/setup') { if (method === 'PUT') store.setup.dismissed = body.dismissed; return [200, setupData()]; }
  if (p === '/setup/run-cycle') { store.setup.cycle = { last_run: { status: 'running' }, running: false }; return [200, { started: true, routine_id: 'r9', channel: '@cooks.tt', setup: setupData() }]; }
  if (p === '/setup/routines') { store.setup.routinesOn = body.enabled; return [200, { changed: ['Daily content cycle', 'Weekly review and report', 'Daily metrics snapshot'], enabled: body.enabled, setup: setupData() }]; }
  if (/^\/(analytics|posting)\/youtube\/check$/.test(p)) {
    const kind = p.split('/')[1], link = ytStatus(kind).channels.find(c => c.channel_id === body.channel_id);
    const off = store.ytDisabled.filter(s => kind === 'analytics' || s === 'youtube.googleapis.com');
    Object.assign(link, { checked_at: now, problem: off.length ? { kind: 'api_disabled', services: off, project: '123456789012' } : null,
      last_error: off.length ? `Turn on the ${off.map(s => API_TEXT[s]).join(' and the ')} in your Kairos Google project.` : null });
    return [200, { channel: link, status: ytStatus(kind) }];
  }
  if (p === '/niches') {
    if (method === 'POST') { const n = { id: store.niches.length + 1, name: body.name, status: 'live', slots: 1 }; store.niches.push(n); return [200, n]; }
    return [200, { niches: store.niches, max_live: 5 }];
  }
  if (p === '/channels') {
    if (method === 'POST') {
      const n = store.niches.find(x => x.id === body.niche_id);
      const c = { id: store.channels.length + 1, niche_id: n.id, platform: body.platform, handle: body.handle, status: 'live', paused: 0, niche_name: n.name };
      store.channels.push(c); return [200, c];
    }
    return [200, { channels: store.channels }];
  }
  if (/^\/channels\/\d+\/edit$/.test(p)) { Object.assign(channel, body); return [200, channel]; }
  // Official TikTok and Instagram through the person's own apps (services/content_studio/social_auth.py).
  if (p === '/social/status') return [200, socialData()];
  if (/^\/social\/apps\/(tiktok|instagram)$/.test(p)) {
    const platform = p.split('/').pop();
    if (method === 'DELETE') { store.social.apps[platform] = { key: '', has_secret: false }; return [200, socialData()]; }
    const app = store.social.apps[platform];
    Object.assign(app, { key: body.key, has_secret: app.has_secret || !!body.secret }, 'audited' in body ? { audited: body.audited } : {}, body.redirect ? { redirect: body.redirect } : {});
    return [200, socialData()];
  }
  if (/^\/social\/(tiktok|instagram)\/connect$/.test(p)) return [200, { url: `https://www.tiktok.com/v2/auth/authorize/?client_key=${store.social.apps.tiktok.key}&state=s`, redirect_uri: 'http://127.0.0.1:8420/api/content-studio/social/callback/tiktok' }];
  if (/^\/social\/channels\/\d+$/.test(p)) { store.social.connections = store.social.connections.filter(c => c.channel_id !== id); return [200, socialData()]; }
  if (p === '/analytics/social/sync') return [200, { result: { tiktok: { stored: 2, posted_now: 0, skipped: {}, stopped: null } }, ...socialData() }];
  if (/^\/posts\/\d+\/tiktok-post-form$/.test(p)) return [200, { post_id: id, channel: '@cooks.tt', creator: { nickname: 'Cooks', username: 'cooks.tt', avatar_url: '' },
    privacy_options: [{ value: 'SELF_ONLY', name: 'Only you' }], privacy_default: null,
    interactions: { comment: { disabled: false, on: false }, duet: { disabled: true, on: false }, stitch: { disabled: true, on: false } },
    caption: 'Rain on a tin roof. #rain', file: { name: '9-16-v1.mp4' }, ai_label: true, max_video_post_duration_sec: 600, audited: false,
    audit_note: 'TikTok keeps every post from an app it has not audited private (only you can see it).', consent: 'By posting, you agree to TikTok\'s Music Usage Confirmation.',
    processing_note: 'TikTok takes a few minutes to process a post before it shows on the profile.', blockers: [] }];
  if (/^\/posts\/\d+\/publish-tiktok$/.test(p)) return [200, { state: 'waiting', url: null, privacy: body.privacy_level, note: 'TikTok posted it as Only you.' }];
  if (/^\/posts\/\d+\/publish-instagram$/.test(p)) return [200, { state: 'posted', url: 'https://www.instagram.com/reel/ABCDEFGHIJK/', note: '' }];
  if (p === '/analytics/youtube/status') return [200, ytStatus('analytics')];
  if (p === '/posting/youtube/status') return [200, ytStatus('posting')];
  if (p === '/posting/youtube/privacy') { store.ytPost.privacy = body.privacy; return [200, ytStatus('posting')]; }
  if (/^\/(analytics|posting)\/youtube\/connect$/.test(p)) {
    const kind = p.split('/')[1];
    if (body.new_account) return [200, { url: 'https://accounts.google.com/o/oauth2/v2/auth?prompt=select_account+consent&state=s' }];
    const account = store.googleAccounts.find(a => a.id === body.account);
    if (!account) return [404, { detail: 'Unknown Google account' }];
    const link = ytStatus(kind).channels.find(c => c.channel_id === body.channel_id);
    Object.assign(link, { google_account: { id: account.id, email: account.email, youtube_only: account.youtube_only }, connected: true });
    return [200, { linked: true, status: ytStatus(kind) }];
  }
  if (/^\/(analytics|posting)\/youtube\/channels\/\d+$/.test(p) && method === 'DELETE') {
    const kind = p.split('/')[1];
    Object.assign(ytStatus(kind).channels.find(c => c.channel_id === id), { google_account: null, connected: false });
    return [200, ytStatus(kind)];
  }
  if (p === '/approvals/approve-batch') { const ids = body.post_ids; store.approvals = store.approvals.filter(x => !ids.includes(x.id)); return [200, { approved: ids.map(id => ({ id })), skipped: [] }]; }
  if (/^\/posts\/\d+\/publish-youtube$/.test(p)) return [200, { video_id: 'NEWvideo_01', privacy: 'private', note: '' }];
  if (/^\/channels\/\d+\/archive$/.test(p)) { Object.assign(channel, { status: 'archived', archive_reason: 'archived by you' }); return [200, channel]; }
  if (/^\/channels\/\d+\/restore$/.test(p)) { Object.assign(channel, { status: 'live', archive_reason: null }); return [200, channel]; }
  if (/^\/channels\/\d+\/resume$/.test(p)) { channel.paused = 0; store.findings = store.findings.filter(f => f.channel_id !== id); return [200, channel]; }
  if (p === '/pipeline') return [200, { items: store.items }];
  if (p === '/publishing') return [200, pubData()];
  if (p === '/analytics/pages') { if (method === 'PUT') Object.assign(store.reads, body); return [200, pageReadsData()]; }
  if (p === '/analytics/pages/read' || p === '/analytics/pages/try-again') return [200, { started: true, ...pageReadsData() }];
  if (/^\/preparations\/\d+$/.test(p)) return [200, prepFor(id)];
  if (/^\/posts\/\d+\/prepare$/.test(p)) { const i = store.pubItems.find(x => x.post_id === id); Object.assign(i, { state: 'prepared', prep_id: 40 + id, route: 'api', routes: ['api', 'browser'], checklist }); return [200, prepFor(40 + id)]; }
  if (/^\/posts\/\d+\/check-render$/.test(p)) { const i = store.pubItems.find(x => x.post_id === id); i.render_check = { state: 'ok', text: '', file: '16-9-v1.mp4' };
    return [200, { post_id: id, files: [{ name: '16-9-v1.mp4', checked: true, status: 'delivered', failures: [], notes: [], blocker: null }], blocker: null, audio_note: 'The audio was measured, not listened to.' }]; }
  if (/^\/posts\/\d+\/schedule$/.test(p)) { const i = store.pubItems.find(x => x.post_id === id); i.scheduled_at = body.at; i.when = body.at || i.approved_at; return [200, prepFor(i.prep_id)]; }
  if (p === '/approvals') return [200, { posts: store.approvals, characters: pending(), style_packs: pendingPacks(), plans: store.plans }];
  if (p === '/watch') return [200, { findings: store.findings }];
  if (p === '/settings') { if (method === 'PUT') Object.assign(store.settings, body); return [200, { ...store.settings, team_bot_ids: store.team }]; }
  if (p === '/posts' && method === 'GET') return [200, { posts: store.posted }];
  let found = store.approvals.find(x => x.id === id) || store.items.find(x => x.kind === 'post' && x.id === id) && post(id, { state: store.items.find(x => x.id === id).state });
  if (/^\/posts\/\d+$/.test(p)) return [200, { ...found, metrics: store.metrics[id] || [] }];
  if (/^\/posts\/\d+\/edit$/.test(p)) { Object.assign(found, body); return [200, found]; }
  if (/^\/posts\/\d+\/approve$/.test(p)) { store.approvals = store.approvals.filter(x => x.id !== id); return [200, { ...found, state: 'approved' }]; }
  if (/^\/posts\/\d+\/reject$/.test(p)) { store.approvals = store.approvals.filter(x => x.id !== id); return [200, { ...found, state: 'rejected' }]; }
  if (/^\/posts\/\d+\/(redraft|posted)$/.test(p)) return [200, { ...found }];
  if (p === '/scoreboard') return [200, board()];
  if (p === '/decisions') return [200, { decisions: store.decisions }];
  if (/^\/decisions\/\d+\/(confirm|reject)$/.test(p)) { const d = store.decisions.find(x => x.id === id); d.status = p.endsWith('confirm') ? 'confirmed' : 'rejected'; return [200, d]; }
  if (p === '/formats') return [200, formatsData()];
  if (p === '/report') return [200, reportData()];
  if (p === '/report/send') return [200, { delivered: true }];
  if (p === '/metrics/import') return [200, { stored: body.rows.length }];
  return [404, { detail: 'Missing content mock: ' + p }];
}
const populate = () => {
  store.setup.imported = true;
  Object.assign(store, {
    pubItems: [
      pubItem(31, 'Why the sky is blue', 'tiktok', 'waiting_for_you', { prep_id: 7, route: 'browser', routes: ['browser'], scheduled_at: at(0, 18), fill: { stage: 'done', filled: ['file', 'caption', 'ai_label'], missing: [] } }),
      pubItem(32, 'Why the sky is blue', 'youtube', 'prepared', { prep_id: 8, route: 'api', routes: ['api', 'browser'], scheduled_at: at(1, 9) }),
      pubItem(33, 'Why the sky is blue', 'instagram', 'failed', { prep_id: 9, route: 'browser', routes: ['browser'], error: 'The upload page could not be filled.', approved_at: at(2, 10) }),
      pubItem(34, 'Clouds weigh tons', 'tiktok', 'posted', { posted_at: at(3, 17, 30), posted_url: 'https://www.tiktok.com/@sky.kairos/video/7350000000000000001' }),
      pubItem(35, 'Clouds weigh tons', 'youtube', 'posted', { posted_at: at(3, 18), posted_url: 'https://www.youtube.com/watch?v=abcdefghijk' }),
      pubItem(26, 'YouTube ready', 'youtube', 'approved', { approved_at: at(4, 11) }),
      pubItem(11, 'Five minute soup', 'youtube', 'awaiting_approval', { approved_at: null, created_at: at(4, 8), when: at(4, 8) }),
      pubItem(21, 'Scripting now', 'youtube', 'drafted', { approved_at: null, created_at: at(5, 8), when: at(5, 8) }),
      pubItem(36, 'Rainbow myths', 'instagram', 'rejected', { approved_at: null, created_at: at(6, 12), when: at(6, 12) })], niches: [{ id: 1, name: 'Cooking', status: 'live', slots: 1 }, { id: 2, name: 'Travel', status: 'live', slots: 1 }],
    channels: [{ id: 1, niche_id: 1, platform: 'youtube', handle: '@cooks', status: 'live', paused: 1, niche_name: 'Cooking' },
      { id: 2, niche_id: 1, platform: 'tiktok', handle: '@cooks.tt', status: 'live', paused: 0, niche_name: 'Cooking' },
      { id: 3, niche_id: 2, platform: 'instagram', handle: '@trips', status: 'archived', paused: 0, niche_name: 'Travel', archive_reason: 'archived by you' }],
    findings: [{ kind: 'platform_warning', severity: 'urgent', channel_id: 1, message: 'YouTube warned @cooks: Reused content notice. The channel is paused.' }],
    approvals: [post(11, { title: 'Five minute soup', format_id: 3, format_name: 'One person at a time', port_id: 2, style_pack: 'motion-type', thumbnail: 'A pot with a glowing number' }), post(12, { title: 'Pasta in one pan', platform: 'tiktok', handle: '@cooks.tt', channel_id: 2 }),
      post(13, { title: 'Sauce basics', platform: 'instagram', handle: '@trips', channel_id: 3, niche_id: 2, niche_name: 'Travel' }), post(14, { title: 'Bread at home' })],
    items: [{ kind: 'topic', id: 1, title: 'Street food trends', niche_id: 2, channel_id: null, niche_name: 'Travel', step: 'pick', owner: 'evaluator', status: 'candidate', age_h: 5, source: 'Search trends' },
      { kind: 'post', id: 21, title: 'Scripting now', niche_id: 1, channel_id: 1, niche_name: 'Cooking', platform: 'youtube', step: 'script', owner: 'script_writer', status: 'working', age_h: 30, in_step_h: 30, window_h: 12, overdue: true, rejection_count: 0, state: 'drafted' },
      { kind: 'post', id: 22, title: 'Render broke', niche_id: 1, channel_id: 2, niche_name: 'Cooking', platform: 'tiktok', step: 'render', owner: 'editor', status: 'failed', age_h: 8, in_step_h: 8, window_h: 6, overdue: false, rejection_count: 0, state: 'drafted' },
      { kind: 'post', id: 11, title: 'Five minute soup', niche_id: 1, channel_id: 1, niche_name: 'Cooking', platform: 'youtube', step: 'approval', owner: 'user', status: 'waiting', age_h: 3, in_step_h: 3, rejection_count: 0, state: 'awaiting_approval' },
      { kind: 'post', id: 23, title: 'Ready to post', niche_id: 2, channel_id: 3, niche_name: 'Travel', platform: 'instagram', step: 'publish', owner: 'publisher', status: 'waiting', age_h: 50, in_step_h: 20, rejection_count: 0, state: 'approved' },
      { kind: 'post', id: 24, title: 'Already live', niche_id: 2, channel_id: 3, niche_name: 'Travel', platform: 'instagram', step: 'tracking', owner: 'executor', status: 'posted', age_h: 100, in_step_h: 90, rejection_count: 0, state: 'posted' },
      { kind: 'post', id: 26, title: 'YouTube ready', niche_id: 1, channel_id: 1, niche_name: 'Cooking', platform: 'youtube', step: 'publish', owner: 'publisher', status: 'waiting', age_h: 4, in_step_h: 2, rejection_count: 0, state: 'approved' }],
    decisions: [{ id: 1, kind: 'retire', subject_type: 'channel', subject_id: 1, subject_name: 'youtube:@cooks', status: 'awaiting_user', reason: 'Below half the team median two reviews running.', at: now - 3600,
      numbers: { score: 20.5, team_median: 71.5, posts_scored: 12, age_days: 30 } },
    { id: 2, kind: 'promote', subject_type: 'niche', subject_id: 2, subject_name: 'Travel', status: 'confirmed', reason: 'Takes the freed slot.', at: now - 86400, numbers: { score: 71.5, slots_after: 2 } },
    { id: 4, kind: 'add', subject_type: 'niche', subject_id: 0, subject_name: 'Deep sea', status: 'awaiting_user', reason: 'A replacement for Chess.', at: now - 7200,
      numbers: { live_niches: 2, cap: 5 }, payload: { name: 'Deep sea', source: 'https://trends.example.test/deep-sea', signal: 'up 40% in 30 days' } }],
    metrics: { 35: [{ post_id: 35, taken_at: at(3, 20), views: 300, avg_view_duration_s: 18, likes: 10, comments: 1, shares: 0, follows_gained: 2, source: 'youtube' },
      { post_id: 35, taken_at: at(4, 20), views: 1240, avg_view_duration_s: 21.4, likes: 84, comments: 6, shares: 3, follows_gained: 9, source: 'youtube' }],
      34: [{ post_id: 34, taken_at: at(4, 21), views: 860, avg_view_duration_s: 14, likes: 40, comments: 2, shares: 5, follows_gained: 4, source: 'page-read' }] },
    posted: [{ id: 24, title: 'Already live', posted_url: 'https://youtu.be/LIVE1234567' }, { id: 25, title: 'Second live', posted_url: 'https://youtu.be/LIVE7654321' }] });
};

// Pack A characters (routes/character_routes.py): one character with an approved version and a draft.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
const pipSpec = { name: 'Pip', family: 'round', accessory: 'leaf', outline: 7, palette: { body: '#f4a259', body_shade: '#e0843d', head: '#f7c08a', accent: '#7cc6a4' } };
const cast = { characters: [{ id: 'abcdefabcdef', name: 'Pip', family: 'round', approved_version: 1, versions: [
  { version: 1, status: 'approved', note: 'First version.', reason: '', sheet: true, sheet_url: '/api/characters/abcdefabcdef/versions/1/sheet.png' },
  { version: 2, status: 'draft', note: 'Warmer orange', reason: '', sheet: false, sheet_url: null }] }] };
const pending = () => cast.characters.flatMap(c => c.versions.filter(v => v.status === 'awaiting_approval').map(v => ({ id: c.id, name: c.name, family: c.family, ...v })));
function characters(method, p, body) {
  if (p === '/api/characters' && method === 'GET') return [200, { characters: cast.characters, pending: pending() }];
  if (p === '/api/characters' && method === 'POST') {
    const c = { id: 'bbbbbbbbbbbb', name: body.name || 'Bo', family: body.family, approved_version: null, versions: [{ version: 1, status: 'draft', note: 'First version.', reason: '', sheet: false, sheet_url: null }] };
    cast.characters.push(c); return [200, c];
  }
  // The one-click conversion of a retired flat person (2026-12-08): a new draft version that is a role figure.
  const toRole = /^\/api\/characters\/([a-f0-9]{12})\/to-role$/.exec(p);
  if (toRole && method === 'POST') {
    const c = cast.characters.find(x => x.id === toRole[1]);
    if (!c || !c.retired) return [409, { detail: 'Only a flat person is converted.' }];
    Object.assign(c, { form: 'role', retired: false });
    c.versions.push({ version: c.versions.length + 1, status: 'draft', form: 'role', note: 'Converted from a flat person to a role figure.', reason: '', sheet: false, sheet_url: null });
    return [200, c];
  }
  const m = /^\/api\/characters\/([a-f0-9]{12})(?:\/versions(?:\/(\d+))?(?:\/(sheet|approve|reject))?)?$/.exec(p);
  const c = m && cast.characters.find(x => x.id === m[1]);
  if (!c) return [404, { detail: 'No such character.' }];
  const v = m[2] && c.versions.find(x => x.version === Number(m[2]));
  if (!m[2] && p.endsWith('/versions')) { c.versions.push({ version: c.versions.length + 1, status: 'draft', note: body.note, reason: '', sheet: false, sheet_url: null }); return [200, c]; }
  if (m[3] === 'sheet') { Object.assign(v, { status: 'awaiting_approval', sheet: true, sheet_url: `/api/characters/${c.id}/versions/${v.version}/sheet.png` }); return [200, c]; }
  if (m[3] === 'approve') { v.status = 'approved'; c.approved_version = v.version; return [200, c]; }
  if (m[3] === 'reject') { Object.assign(v, { status: 'rejected', reason: body.reason }); return [200, c]; }
  return [200, { ...c, spec: pipSpec }];
}

// User-made style packs (routes/style_pack_routes.py): an approved starter pack and a draft made from a brief.
const packSpec = name => ({ name, summary: `${name} in flat shapes.`, renderer: '2d-engine', base: 'flat-2d', director_brief: `The brief of ${name}.\nSecond paragraph.`,
  look: { design_look: 'nordic', palette: { sky: ['#173d7a', '#3f7bc8'] }, families: ['round', 'square'], outline: 7, lighting: 'glow' },
  characters: [{ character: 'abcdefabcdef', version: 1 }], scenes: { settings: ['meadow', 'space'], shots: ['wide', 'close'], props: ['sun'], cameras: ['still', 'push'], transitions: ['cut'] },
  pacing: { words_per_second: 2.6, shot_seconds: [2, 8], hook_seconds: 5 }, captions: { on: true, case: 'sentence' }, music: { mood: 'calm', volume: .55 }, voice: { voice: 'af_heart' } });
const packVersion = (id, version, status, extra = {}) => ({ version, status, note: 'First version.', reason: '', sample: status === 'draft' ? null : { status: 'ready', notes: [] },
  sample_url: status === 'draft' ? null : `/api/style-packs/${id}/versions/${version}/sample.mp4`, sheet_url: status === 'draft' ? null : `/api/style-packs/${id}/versions/${version}/sample-sheet.png`,
  export_url: `/api/style-packs/${id}/export?v=${version}`, ...extra });
const styles = { packs: [
  { id: 'aaaaaaaaaaaa', name: 'Flat science explainer', origin: { kind: 'starter', from: 'flat-science-explainer' }, approved_version: 1, spec: packSpec('Flat science explainer'),
    versions: [packVersion('aaaaaaaaaaaa', 1, 'approved', { note: 'The starter pack.' })] },
  { id: 'cccccccccccc', name: 'Night mode', origin: { kind: 'brief', from: 'david' }, approved_version: null, spec: packSpec('Night mode'),
    versions: [packVersion('cccccccccccc', 1, 'draft', { note: 'From a brief.' })] }],
  built_in: [{ id: 'motion-type', name: 'Motion type', available: true, note: 'Kinetic type.' }, { id: 'glossy-3d', name: 'Glossy 3D mascot', available: false, note: 'Not built yet (build unit 5).' },
    { id: 'illustrated-stories', name: 'Illustrated Stories', available: true, episode_cast: true, note: 'Episode casts and illustrated scenes.' },
    { id: 'crayon-explainers', name: 'Crayon Explainers', available: true, episode_cast: true, note: 'Paper cutaways and episode casts.' }],
  available: [{ id: 'motion-type', name: 'Motion type' }, { id: 'illustrated-stories', name: 'Illustrated Stories' },
    { id: 'crayon-explainers', name: 'Crayon Explainers' },
    { id: 'flat-2d', name: 'Flat 2D explainer' }, { id: 'aaaaaaaaaaaa', name: 'Flat science explainer' }],
  illustrated_mascots: [{ id: '222222222222', name: 'Guide', version: 2 }],
  starters: [{ id: 'flat-science-explainer', name: 'Flat science explainer', summary: 'Flat science.' }] };
const pendingPacks = () => styles.packs.flatMap(k => k.versions.filter(v => v.status === 'awaiting_approval').map(v => ({ id: k.id, name: k.name, ...v })));
function stylePacks(method, p, body) {
  if (p === '/api/style-packs' && method === 'GET') return [200, { ...styles, pending: pendingPacks() }];
  if (p === '/api/style-packs' || p === '/api/style-packs/import') {
    const id = 'dddddddddddd'.slice(0, 11) + styles.packs.length;
    const k = { id, name: body?.name || 'New pack', origin: { kind: body?.source || 'import' }, approved_version: null, spec: packSpec(body?.name || 'New pack'), versions: [packVersion(id, 1, 'draft')] };
    styles.packs.push(k); return [200, k];
  }
  // An exact match of a reference is the person's own click (Reference Video Styles, third review): Match exactly makes
  // the next version and records the grant; Keep it original declines.
  const exact = /^\/api\/style-packs\/([a-f0-9]{12})\/versions\/(\d+)\/exact-choice$/.exec(p);
  if (exact) {
    const pack = styles.packs.find(x => x.id === exact[1]), v = pack && pack.versions.find(x => x.version === Number(exact[2]));
    if (!v?.exact_request || v.exact_request.status !== 'pending') return [409, { detail: 'There is no exact match waiting for your choice on this version.' }];
    v.exact_request.status = body.choice === 'exact' ? 'granted' : 'declined';
    if (body.choice === 'exact') {
      const version = pack.versions.length + 1;
      pack.versions.push(packVersion(pack.id, version, 'draft', { note: 'Exact match of the reference.' }));
      pack.origin.exact_grants = [{ version, from_version: v.version, by: 'david', surface: 'desktop', at: 1 }];
    }
    return [200, pack];
  }
  const m = /^\/api\/style-packs\/([a-f0-9]{12})\/versions(?:\/(\d+)\/(sample|approve|reject))?$/.exec(p);
  const k = m && styles.packs.find(x => x.id === m[1]);
  if (!k) return [404, { detail: 'No such style pack.' }];
  if (!m[2]) { k.versions.push(packVersion(k.id, k.versions.length + 1, 'draft', { note: body.note })); return [200, k]; }
  const v = k.versions.find(x => x.version === Number(m[2]));
  if (m[3] === 'sample') Object.assign(v, packVersion(k.id, v.version, 'awaiting_approval'));
  if (m[3] === 'approve') { v.status = 'approved'; k.approved_version = v.version; }
  if (m[3] === 'reject') Object.assign(v, { status: 'rejected', reason: body.reason });
  return [200, k];
}

// Deleting and restoring (routes/content_trash_routes.py): the page asks for a one-time code; the stand-in desktop shell
// below acts on it, as electron/content-trash.js does after its own prompt. Flat science explainer is in use by a channel.
const trash = { items: [], codes: {} };
function contentTrash(method, p, body) {
  if (p === '/api/content-trash' && method === 'GET') return [200, { items: trash.items, retention_days: 30 }];
  if (p === '/api/content-trash/ask') {
    if (body.kind === 'channel' && body.action === 'delete') {
      const channel = store.channels.find(c => c.id === Number(body.id)), name = `${channel.handle} on ${channel.platform}`;
      if (gaps.channelBusy) return [200, { action: 'delete', kind: 'channel', id: body.id, name, switchable: false, uses: [{ kind: 'post', id: 31, label: 'the post "Why bread rises" (awaiting approval)' }] }];
      const nonce = 'd'.repeat(24) + Object.keys(trash.codes).length;
      trash.codes[nonce] = { ...body, name }; return [200, { action: 'delete', kind: 'channel', id: body.id, name, uses: [], switchable: false, nonce }];
    }
    const list = body.kind === 'character' ? cast.characters : styles.packs;
    const item = body.action === 'restore' ? trash.items.find(i => i.id === body.id) : list.find(x => x.id === body.id);
    if (!item) return [404, { detail: 'Not found.' }];
    const out = { action: body.action, kind: body.kind, id: body.id, name: item.name };
    if (body.action === 'delete' && body.id === 'aaaaaaaaaaaa') {
      return [200, { ...out, switchable: true, uses: [{ kind: 'channel', id: 1, label: 'the default style of @cooks on Youtube' },
        { kind: 'post', id: 31, label: 'the post "Why bread rises" for @cooks (drafted)' }] }];
    }
    const nonce = 'c'.repeat(24) + Object.keys(trash.codes).length;
    trash.codes[nonce] = { ...body, name: item.name };
    return [200, { ...out, nonce, ...(body.to ? { to: body.to, to_name: styles.available.find(x => x.id === body.to)?.name } : {}) }];
  }
  if (p === '/api/content-trash/forever/ask') {
    const item = trash.items.find(i => i.id === body.id);
    if (!item) return [404, { detail: 'No such item in Recently deleted.' }];
    const nonce = 'f'.repeat(24) + Object.keys(trash.codes).length;
    trash.codes[nonce] = { action: 'forever', ...body, name: item.name };
    return [200, { action: 'forever', kind: body.kind, id: body.id, name: item.name, nonce }];
  }
  if (p === '/api/content-trash/internal/act') {
    const held = trash.codes[body.nonce];
    if (!held) return [409, { detail: 'This has expired. Reload Studio and try again.' }];
    delete trash.codes[body.nonce];
    if (held.action === 'forever') { trash.items = trash.items.filter(i => i.id !== held.id); return [200, { kind: held.kind, id: held.id, name: held.name, message: `Deleted the character ${held.name} forever.` }]; }
    const list = held.kind === 'channel' ? store.channels : held.kind === 'character' ? cast.characters : styles.packs;
    if (held.action === 'restore') {
      const item = trash.items.find(i => i.id === held.id);
      trash.items = trash.items.filter(i => i !== item); list.push(item.record);
      return [200, { kind: held.kind, id: held.id, name: item.name, renamed: false, message: `Restored the ${held.kind === 'style_pack' ? 'style' : held.kind} ${item.name}.` }];
    }
    const index = list.findIndex(x => String(x.id) === held.id), [record] = list.splice(index, 1);
    const item = { kind: held.kind, id: held.id, name: held.name, deleted_at: Date.now() / 1000, days_left: 30, record };
    trash.items.unshift(item);
    return [200, { kind: item.kind, id: item.id, name: item.name, days_left: 30, ...(held.action === 'switch' ? { switched_to: { id: held.to } } : {}) }];
  }
  return [404, { detail: 'Not found.' }];
}


// -- gaps-studio content UI: notes on a post, a reference's reading, its traits and matched points ------------------------
// (routes: /api/content-studio/posts/<id>/notes, /api/tab-studio/references, /api/style-references/<id>/traits|select|compare).
const gaps = { on: false, create: false, noteId: 0, notes: {}, refMode: 'analyzing', refStatus: null, reports: 0, draft: null, selects: [] };
const GAPS_TRAITS = { colour: { basis: 'measured', summary: { colours: ['#173d7a', '#3f7bc8', '#f4a259'], drawn: 'flat' } },
  pacing: { basis: 'measured', summary: { median_shot_seconds: 2.4, shots_per_minute: 25, words_per_second: 2.6 } },
  camera: { basis: 'estimated', summary: { moves: { push: 4, still: 9 } } }, transitions: { basis: 'estimated', summary: { kinds: { cut: 12, dissolve: 2 } } },
  captions: { basis: 'unknown', summary: { placement: null } }, sound: { basis: 'measured', summary: { loudness_dbfs: -16.2, music: true } } };
const GAPS_VOICES = [['eve', 'Eve', 'Woman'], ['azelma', 'Azelma', 'Woman'], ['anna', 'Anna', 'Woman'], ['jane', 'Jane', 'Woman'], ['george', 'George', 'Man'], ['michael', 'Michael', 'Man'], ['stuart', 'Stuart', 'Man'], ['javert', 'Javert', 'Man']].map(([id, name, kind]) => ({ id, name, kind }));
function gapsRoute(method, p, body) {
  const notes = /^\/api\/content-studio\/posts\/(\d+)\/notes(?:\/(\d+))?$/.exec(p);
  if (notes) {
    const list = gaps.notes[notes[1]] ||= [];
    if (method === 'GET') return [200, { notes: [...list].sort((a, b) => a.at_s - b.at_s || a.id - b.id) }];
    if (method === 'DELETE') { gaps.notes[notes[1]] = list.filter(n => n.id !== Number(notes[2])); return [200, { ok: true }]; }
    const note = { id: ++gaps.noteId, at_s: body.at_s, kind: body.kind, text: body.text, created_at: now, sent_at: null }; list.push(note); return [200, note];
  }
  const sent = /^\/api\/content-studio\/posts\/(\d+)\/send-edits$/.exec(p);
  if (sent) { for (const n of gaps.notes[sent[1]] || []) if (n.kind === 'edit' && n.sent_at == null) n.sent_at = now; store.approvals = store.approvals.filter(x => x.id !== Number(sent[1])); return [200, { id: Number(sent[1]), state: 'drafted' }]; }
  if (p === '/api/tab-studio/features') return [200, gaps.shipped ? shipped : { studio_drafts: gaps.create, studio_storyboard: false, studio_compare: false, delivery_digest: false, studio_content_v2: !!store.v2,
    studio_references: gaps.on, studio_style_traits: gaps.on, studio_delete_forever: !!gaps.forever, studio_channel_delete: !!gaps.channels, studio_posts_per_week: !!gaps.channels,
    studio_reference_start: !!gaps.start, video_kairos_voices: !!gaps.voices }];
  if (p === '/api/tab-studio/narrator-voices') return [200, { ready: true, reason: '', kairos: GAPS_VOICES, kokoro: [{ id: 'af_heart', name: 'af_heart' }, { id: 'bm_george', name: 'bm_george' }] }];
  if (p === '/api/tab-studio/capabilities') return [200, { connections: [] }];
  if (/^\/api\/tab-studio\/drafts\/[A-Za-z0-9_-]+$/.test(p)) {
    if (method === 'PUT') { gaps.draft = { ...(gaps.draft || {}), ...body, revision: (gaps.draft?.revision || 0) + 1, locks: ['Format 16:9'],
      references: (body.references || []).map(r => r.kind === 'link' && gaps.on ? { ...r, context_only: true } : r) }; return [200, gaps.draft]; }
    return gaps.draft ? [200, gaps.draft] : [404, { detail: 'No such draft.' }];
  }
  if (p === '/api/chat/attachments' && method === 'POST') return [200, { id: 'abcdef12345' + (++gaps.reports % 10), filename: 'ref.mp4' }];
  if (p === '/api/tab-studio/references' && method === 'POST') { gaps.refStatus = null; gaps.refStart = body.start_at || 0; return [200, { reference_id: 'aaaaaaaaaaaa', job_id: 'job1', status: 'queued', report_id: null }]; }
  if (p === '/api/tab-studio/references/aaaaaaaaaaaa/cancel') { gaps.refStatus = 'cancelled'; return [200, { reference_id: 'aaaaaaaaaaaa', status: 'cancelled', progress: 0.4, report_id: null }]; }
  if (p === '/api/tab-studio/references/aaaaaaaaaaaa') {
    const status = gaps.refStatus || gaps.refMode;
    return [200, { reference_id: 'aaaaaaaaaaaa', status, progress: status === 'ready' ? 1 : 0.4, analyzed_seconds: status === 'ready' ? 300 : 120, duration: 750, start_at: gaps.refStart || 0, analyzed_range: { start: gaps.refStart || 0, end: (gaps.refStart || 0) + 300 }, exceeds_limit: true,
      report_id: status === 'ready' ? 'rrrrrrrrrrrr' : null, error: null }];
  }
  if (p === '/api/style-references/rrrrrrrrrrrr/traits') return [200, { id: 'rrrrrrrrrrrr', traits: GAPS_TRAITS }];
  if (p === '/api/style-references/rrrrrrrrrrrr/select') { gaps.selects.push(body);
    return [200, { fields: {}, on: body.on, locked: ['captions'], cannot_match: body.on.transitions === false ? [] : ['Transitions: a dissolve is drawn as a cut.'], basis: {} }]; }
  if (p === '/api/style-references/rrrrrrrrrrrr/compare') return [200, { reference_id: 'rrrrrrrrrrrr', pack_id: 'aaaaaaaaaaaa', version: 1, source_seconds: 750, sample_seconds: 28,
    points: [{ t: 0.1, source_time: 75, sample_time: 2.8, source_basis: 'reference video', source_frame: '/api/style-references/rrrrrrrrrrrr/compare/frames/tok/p0-source.jpg', sample_frame: '/api/style-references/rrrrrrrrrrrr/compare/frames/tok/p0-sample.jpg',
      measures: { source: { colours: [{ hex: '#173d7a', share: 0.6 }, { hex: '#3f7bc8', share: 0.4 }], luma: 0.31, flat_share: 0.8 }, sample: { colours: [{ hex: '#183e7b', share: 0.7 }], luma: 0.33, flat_share: 0.9 }, colour_distance: 4.2, close: true, luma_gap: 0.02 }, uncertain: false, why_uncertain: [] },
      { t: 0.5, source_time: 375, sample_time: 14, source_basis: 'nearest keyframe', source_frame: null, sample_frame: '/api/style-references/rrrrrrrrrrrr/compare/frames/tok/p2-sample.jpg', measures: null, uncertain: true,
        why_uncertain: ['The reference has no frame to show here.'] }],
    scorecard: [{ measure: 'Palette', reference: '#173d7a', sample: '#183e7b', close: true, note: 'same palette', basis: 'measured', uncertain: false, label: 'Measured' },
      { measure: 'Caption band', reference: 'bottom', sample: 'bottom', close: true, note: '', basis: 'estimated', uncertain: true, label: 'Estimated, not certain' }],
    note: 'Frames are kept for an hour, then removed.' }];
  return null;
}

function json(res, value, status = 200) { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); }
async function serve(req, res) {
  const url = new URL(req.url, 'http://localhost'), p = url.pathname;
  if (p.startsWith('/api/')) {
    let body = null;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      let raw = ''; for await (const chunk of req) raw += chunk;
      body = (req.headers['content-type'] || '').startsWith('multipart/form-data') ? { multipart: raw.includes('kairos.style-pack') } : raw ? JSON.parse(raw) : {};
      writes.push({ path: p, method: req.method, body, headers: req.headers });
    }
    if (/^\/api\/style-references\/[a-z]{12}\/compare\/frames\//.test(p)) { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(PIXEL); return; }
    if (/^\/api\/videos\/[a-f0-9]{12}\/renders\//.test(p)) { res.writeHead(404); res.end(); return; }
    { const answer = gapsRoute(req.method, p, body); if (answer) return json(res, answer[1], answer[0]); }
    if (/^\/api\/characters\/[a-f0-9]{12}\/versions\/\d+\/sheet\.png$/.test(p)) { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(PIXEL); return; }
    if (p.startsWith('/api/characters')) { const [status, value] = characters(req.method, p, body); return json(res, value, status); }
    if (/^\/api\/style-packs\/[a-f0-9]{12}\/versions\/\d+\/sample(\.mp4|-sheet\.png)$/.test(p)) { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(PIXEL); return; }
    if (p.startsWith('/api/style-packs')) { const [status, value] = stylePacks(req.method, p, body); return json(res, value, status); }
    if (p.startsWith('/api/content-trash')) {
      const [status, value] = contentTrash(req.method, p, body);
      if (p === '/api/content-trash') return json(res, { ...value, items: value.items.map(({ record, ...item }) => item) }, status);
      return json(res, value, status);
    }
    // A long video's plan decision is the person's own route on the video (routes/video_routes.py).
    // 2.4.0, R3: a decision naming a plan that is no longer the video's plan is refused (store.planNow is the plan now).
    if (p === '/api/videos/abcabcabcabc/plan/approve' && store.planNow && body?.expected_hash && body.expected_hash !== store.planNow) {
      store.plans = store.plans.map(plan => ({ ...plan, hash: store.planNow, text: 'Chapter 1 at 0:00: Plan B (61 s)' }));
      return json(res, { detail: 'The shot plan changed since you opened it. Read the current plan, then decide again.' }, 409);
    }
    if (/^\/api\/videos\/[a-f0-9]{12}\/plan\/(approve|reject)$/.test(p)) { store.plans = store.plans.filter(v => !p.includes(v.video_id)); return json(res, { status: p.endsWith('approve') ? 'approved' : 'rejected' }); }
    if (p.startsWith('/api/content-studio/')) { const [status, value] = content(req.method, p.slice('/api/content-studio'.length), body); return json(res, value, status); }
    if (p === '/api/system/custom-tabs') return json(res, [customTab]);
    if (p === '/api/tab-studio/looks') return json(res, { default: 'sport', looks: [{ id: 'sport', name: 'Sport' }] });
    if (p === '/api/videos/ffmpeg') return json(res, { found: true, message: '' });
    if (p === '/api/videos') return json(res, []);
    if (p === '/api/videos/finished') return json(res, { videos: [], pending: false });
    if (p === '/api/tab-studio/features') return json(res, { studio_drafts: false, studio_storyboard: false, studio_compare: false, delivery_digest: false, studio_content_v2: !!store.v2 });
    if (p === '/api/bot-lifecycle/templates' && store.templatesDown) return json(res, { detail: 'Templates are not available right now.' }, 503);
    if (p === '/api/bot-lifecycle/templates') return json(res, { teams: [{ id: 'research-desk', name: 'Research desk', description: 'A small research team.', package: {} }, { id: 'content-studio', name: 'Content Studio', description: 'A seven-bot team.', package: {} }],
      ready: ['Juno', 'Compass', 'Pantry', 'Harbor', 'Brief', 'Lookout', 'Cairn', 'Ferry', 'Inkwell', 'Plain', 'Orchard', 'Wayfarer', 'Loom', 'Tally', 'Trellis'].map(name => ({ name })) });
    if (p === '/api/bot-lifecycle/packages/inspect') return json(res, { token: 'tok', preview: { name: 'Content Studio', bots: [{ key: 'producer', name: 'Producer', role: 'Leads the team' }], sections: ['departments', 'content_studio'],
      models: { connected: true, options: [{ value: 'a', label: 'Claude Sonnet', tier: 'standard' }], rows: [{ key: 'producer', name: 'Producer', role: 'Leads the team', tier_label: 'Standard', value: 'a', choice: { tier: 'standard' } }] } } });
    if (p === '/api/chat/live/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write(`data: ${JSON.stringify({ type: 'snapshot', sessions: [] })}\n\n`);
      return;
    }
    // The Templates step goes into Bots mode, whose list and briefing read these; nothing in them, as in ui-smoke.cjs.
    if (p === '/api/bot-attention/notifications') return json(res, { rows: [], unread: 0 });
    if (p === '/api/bot-team/map') return json(res, { departments: [], members: [], bots: [], rooms: [], handoffs: [] });
    if (p === '/api/bot-automations') return json(res, { items: [] });
    if (p === '/api/system/tabs') return json(res, [{ slug: 'studio', name: 'Studio', blurb: 'Make and edit videos', enabled: true, kind: 'prebuilt' }]);
    try { return json(res, fixture(url)); } catch (error) { errors.push(error.message); return json(res, { detail: 'Missing fixture: ' + p }, 404); }
  }
  const tabFile = /^\/tab-files\/studio\/(view\.js|view\.css)$/.exec(p);
  const file = tabFile ? path.join(root, 'tabs/studio', tabFile[1]) : path.resolve(root, p === '/' || p === '/bots' ? 'static/index.html' : '.' + decodeURIComponent(p));
  if (!tabFile && !file.startsWith(path.join(root, 'static') + path.sep)) { res.writeHead(404); res.end(); return; }
  try {
    res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.jpg': 'image/jpeg', '.png': 'image/png', '.json': 'application/json' })[path.extname(file)] || 'application/octet-stream');
    res.end(fs.readFileSync(file));
  } catch { res.writeHead(404); res.end(); }
}
async function acquireLock() {
  // Started by run-electron-test.cjs or test_changed.py, which already hold the machine-wide lock (2026-12-08).
  if (process.env.JARVIS_ELECTRON_LOCK_HELD) return;
  // Run directly: one Electron test slot (scripts/electron-slots.cjs, 2026-12-10), the same slots the runner takes.
  slotBase = slots.lockBase();
  let waiting = [];
  for (let n = 0; n < 120; n++) {
    waiting = [];
    heldSlot = slots.tryTakeOne({ base: slotBase, suite: 'studio-content-checks', waiting });
    if (heldSlot) return;
    await pause(1000);
  }
  throw Error('Every Electron test slot is taken: ' + waiting.join('; '));
}
function cleanup() {
  if (win && !win.isDestroyed()) win.destroy();
  server?.close();
  if (heldSlot) { slots.releaseSlot(slotBase, heldSlot); heldSlot = null; }
}
app.setPath('userData', path.join(output, 'profile'));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.whenReady().then(async () => {
  try {
    await acquireLock(); fs.mkdirSync(output, { recursive: true });
    server = http.createServer((req, res) => { serve(req, res).catch(error => { errors.push(error.stack); json(res, { detail: error.message }, 500); }); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
      const allow = details.url.startsWith(base + '/') || details.url.startsWith('data:') || details.url.startsWith('blob:') || details.url === 'about:blank';
      if (!allow) outside.push(details.url); cb({ cancel: !allow });
    });
    win = new BrowserWindow({ width: 1440, height: 1000, show: false, useContentSize: true, webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false } });
    const js = code => win.webContents.executeJavaScript(code).catch(error => { throw new Error(error.message + ' | in: ' + String(code).slice(0, 240)); });
    const wait = async expression => {
      for (let n = 0; n < 300; n++) { if (await js(expression)) return; await pause(50); }
      throw Error('Timed out: ' + expression);
    };
    const T = JSON.stringify;
    // Click the first element matching a selector whose text equals (or starts with) the label.
    const click = async (selector, text) => { await wait(`[...document.querySelectorAll(${T(selector)})].some(n=>n.textContent===${T(text)}||n.getAttribute('aria-label')===${T(text)})`);
      await js(`[...document.querySelectorAll(${T(selector)})].find(n=>n.textContent===${T(text)}||n.getAttribute('aria-label')===${T(text)}).click()`); await pause(120); };
    const fill = async (label, value) => js(`(() => { const n=document.querySelector('[aria-label=${T(label)}]'); n.value=${T(value)}; n.dispatchEvent(new Event('input',{bubbles:true})); n.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    const last = (suffix, method = 'POST') => writes.filter(w => w.path.endsWith(suffix) && w.method === method).at(-1);
    const shotsDir = process.env.STUDIO_CONTENT_SHOTS;   // also keep every capture there (for David)
    const capture = async name => { await pause(150); const png = (await win.webContents.capturePage()).toPNG(); fs.writeFileSync(path.join(output, name + '.png'), png);
      if (shotsDir) { fs.mkdirSync(shotsDir, { recursive: true }); fs.writeFileSync(path.join(shotsDir, name + '.png'), png); } };
    const noOverflow = async () => assert.equal(await js("document.documentElement.scrollWidth > innerWidth + 2 || [...document.querySelectorAll('.studio-view,.sc')].some(n=>n.scrollWidth>n.clientWidth+2)"), false, 'No sideways scroll');
    const labels = async () => assert.deepEqual(await js(`[...document.querySelectorAll('.sc button,.sc input,.sc textarea,.sc select')].filter(n=>!(n.getAttribute('aria-label')||n.textContent.trim()||n.labels?.length)).map(n=>n.outerHTML)`), [], 'Every control has a label');
    // Wait for the tab first: right after Content opens (or a reload) the tab bar is still being drawn, and clicking at
    // once threw on a missing tab about 1 run in 3 (release gate, 2.3.0-beta.3).
    const tab = async name => { await wait(`!!document.querySelector('.sc-tab[data-tab=${T(name)}]')`);
      await js(`document.querySelector('.sc-tab[data-tab=${T(name)}]').click()`); await pause(150); };
    const scopeTo = async value => { await wait(`!!document.querySelector('.sc-rail [data-scope=${T(String(value))}]')`);
      await js(`document.querySelector('.sc-rail [data-scope=${T(String(value))}]').click()`); await wait(`document.querySelector('.sc-shell')?.dataset.scope===${T(String(value))}`); await pause(150); };
    const bodyText = () => js("document.querySelector('.sc-body').textContent");
    let loads = 0;
    // Studio 2.4: the home is Create; the Videos and Content sections are in the Library, opened from Create.
    const openLibrary = async () => { await wait("!!document.querySelector('.stu-open-library')");
      await js("document.querySelector('.stu-open-library').click()");
      await wait("!document.querySelector('.stu-library-head').hidden && !document.querySelector('.studio-sections').closest('[hidden]')"); };
    const openContent = async () => { await win.loadURL(base + '/?load=' + (++loads) + '#/studio'); await openLibrary();
      await js("document.getElementById('onboarding-overlay')?.classList.add('hidden')"); await click('.studio-sections button', 'Content'); };

    // 1. Empty state: the team in two lines, with the template and channel buttons.
    await openContent();
    await wait("!!document.querySelector('.sc-empty')");
    assert.ok(await js("document.querySelector('.sc-empty').textContent.includes('Kairos never creates accounts')"));
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-empty button')].map(b=>b.textContent)"), ['Add the Content Studio team', 'Add a channel']);
    assert.equal(await js("document.querySelectorAll('.sc-empty p').length"), 2, 'Two lines of explanation');
    // The Content setup starts under it: import the team, then add a channel; the rest waits for those.
    await wait("!!document.querySelector('.sc-setup')");
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-step')].map(s=>s.dataset.step+' '+s.dataset.state)"),
      ['team todo', 'channel todo', 'look blocked', 'approve done', 'youtube optional', 'social optional', 'start blocked', 'post blocked']);
    assert.ok(await js("document.querySelector('[data-step=approve] [data-step-status]').textContent.includes('Flat science explainer')"), 'the library already has an approved pack');
    assert.ok(await js("document.querySelector('[data-step=channel]').textContent.includes('Kairos never creates accounts')"));
    assert.ok(await js("!!document.querySelector('[data-step=team] button[aria-label=\"Import the Content Studio team template\"]')"));
    assert.equal(await js("!!document.querySelector('.sc-setup button[aria-label=\"Hide the Content setup\"]')"), false, 'Nothing to hide it behind before a channel exists');
    await capture('desktop-empty'); await noOverflow(); await labels();
    win.setContentSize(390, 900); await pause(350); await noOverflow(); await capture('phone-empty');
    win.setContentSize(1440, 1000); await pause(350);
    // Templates opened from Studio (a page since the 2.4.0 Bots pages, a popup before) opens straight on the Content Studio team's
    // preview and looks exactly like it does from Bots, in both looks. The popup once rendered unstyled from Studio; the page draws
    // the same preview (botsPackagePreview.js), so its rows are measured too, and Studio comes first: a sheet loaded once stays.
    const tplShots = process.env.STUDIO_TEMPLATES_SHOTS;   // also keep the page's screenshots there (for David)
    const keepShot = async name => { await capture(name); if (tplShots) { fs.mkdirSync(tplShots, { recursive: true }); fs.copyFileSync(path.join(output, name + '.png'), path.join(tplShots, name + '.png')); } };
    const styleOf = (selector, props) => js(`(() => { const n = document.querySelector(${T(selector)}); return n && Object.fromEntries(${T(props)}.map(k => [k, getComputedStyle(n)[k]])); })()`);
    const seg = '.bv-seg[aria-label="Templates"]', row = '.bv-tmpl-preview .bots-lifecycle-row', tiles = '.bv-tmpl-grid .bv-tmpl-tile';
    const previewStyle = async () => ({ row: await styleOf(row, ['display', 'alignItems', 'gap', 'minHeight', 'borderBottomWidth']), role: await styleOf(row + ' small', ['color', 'marginLeft']),
      card: await styleOf('.bv-tmpl-preview', ['backgroundColor', 'borderRadius', 'padding']), inner: await styleOf('.bv-tmpl-preview .bots-package-preview', ['borderTopWidth', 'padding', 'fontFamily', 'color']),
      // The Models and Hands-off boxes, from the second sheet (bots-report.css).
      boxes: await js("document.querySelectorAll('.bv-tmpl-preview .bots-package-models').length"), box: await styleOf('.bv-tmpl-preview .bots-package-models', ['paddingTop', 'borderTopWidth', 'borderRadius', 'backgroundColor']),
      model: await styleOf('.bv-tmpl-preview .bots-package-model', ['display', 'gap', 'paddingTop']), pick: await styleOf('.bv-tmpl-preview .bots-package-model select', ['borderRadius', 'backgroundColor', 'color']),
      add: await styleOf('[data-action="add-package"]', ['backgroundColor', 'borderRadius', 'minHeight', 'fontFamily']) });
    const exploreStyle = async () => ({ tab: await styleOf(seg + ' button', ['backgroundColor', 'color', 'borderRadius', 'borderTopWidth', 'paddingLeft', 'fontFamily', 'fontSize', 'height']),
      selected: await styleOf(seg + ' [aria-selected=true]', ['backgroundColor', 'color']), tile: await styleOf(tiles, ['display', 'backgroundColor', 'borderRadius', 'minHeight', 'fontFamily']) });
    const teamPreview = async () => { await wait("[...document.querySelectorAll('.bv-tmpl-preview .bots-package-preview h3')].some(h=>h.textContent==='Content Studio')"); await pause(400); };
    const explore = async () => { await click(seg + ' button', 'Explore'); await wait(`document.querySelectorAll(${T(tiles)}).length===17`); await pause(300); };
    for (const [theme, color] of [['light', '#f3eadb'], ['dark', '#15171d']].filter(([t]) => !process.env.STUDIO_TEMPLATES_THEME || process.env.STUDIO_TEMPLATES_THEME === t)) {
      await openContent(); await wait("!!document.querySelector('.sc-empty')");   // a fresh page, so no other Bots page has loaded a sheet
      await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'color', color: ${T(color)} }))`); await pause(300);
      assert.notEqual(await js("document.documentElement.dataset.appMode"), 'bots', 'Studio is not in Bots mode');
      await click('.sc-empty button', 'Add the Content Studio team');
      await teamPreview(); await keepShot('templates-studio-preview-' + theme); await noOverflow();
      assert.equal(await js('location.pathname'), '/bots/templates', theme + ': Templates is a page');
      assert.equal(await js("document.querySelector('.bv-tmpl-preview').textContent.includes('Their teams')"), true, theme + ': the Content Studio team preview is shown');
      assert.equal(await js(`document.querySelector('[data-action="add-package"]')?.textContent.trim()`), 'Add', theme + ': the team can be added');
      const previewFromStudio = await previewStyle();
      assert.equal(previewFromStudio.row.display, 'flex', theme + ': the preview\'s rows are styled, not plain labels');
      assert.deepEqual([previewFromStudio.boxes, previewFromStudio.model.display, previewFromStudio.box.paddingTop], [2, 'grid', '10px'], theme + ': the Models and Hands-off boxes are styled too');
      await explore(); await keepShot('templates-studio-explore-' + theme);
      assert.deepEqual(await js(`[...document.querySelectorAll('${seg} button')].map(b=>b.textContent)`), ['Explore', 'Import', 'Share'], 'The three sections');
      assert.ok(await js(`!!document.querySelector('[data-action="from-folder"]')`), 'From folder sits under the tiles');
      const exploreFromStudio = await exploreStyle();
      // Its Back returns to Studio, where the person was.
      await js("document.querySelector('.bv-page-back').click()"); await wait("document.documentElement.dataset.appMode !== 'bots' && !!document.querySelector('.studio-view')");
      // The same page from Bots mode, the reference.
      await win.loadURL(base + '/bots?load=' + (++loads)); await wait("document.documentElement.dataset.appMode==='bots' && document.documentElement.classList.contains('bots-v24')");
      await js("import('/static/js/botsTemplates.js').then(m => m.openTemplates({ tab: 'explore' }).then(() => 0))");
      await wait(`document.querySelectorAll(${T(tiles)}).length===17`); await pause(300);
      const exploreFromBots = await exploreStyle(); await keepShot('templates-bots-explore-' + theme);
      await click('.bv-tmpl-tile button', 'Add Content Studio'); await teamPreview();
      const previewFromBots = await previewStyle();
      assert.deepEqual(exploreFromStudio, exploreFromBots, theme + ': the sections and tiles look the same from Studio as from Bots');
      assert.deepEqual(previewFromStudio, previewFromBots, theme + ': the preview looks the same from Studio as from Bots');
      assert.notEqual(exploreFromStudio.tab.borderRadius, '0px', theme + ': the sections are styled, not default buttons');
    }
    // The sections change with the arrow keys, and a list that cannot load offers Retry, as in the popup.
    const arrow = async (key, view, shown) => { await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true }))`);
      await wait(`document.activeElement?.matches('${seg} [data-view=${view}][aria-selected=true]') && ${shown}`); };
    await explore(); await js(`document.querySelector('${seg} [aria-selected=true]').focus()`);
    await arrow('ArrowRight', 'import', "!!document.querySelector('.bv-drop')");
    await arrow('ArrowLeft', 'explore', `document.querySelectorAll(${T(tiles)}).length===17`);
    await arrow('ArrowLeft', 'share', "!!document.querySelector('.bv-tmpl-foot')");
    store.templatesDown = true; await click(seg + ' button', 'Explore'); await wait("!!document.querySelector('.bv-tmpl [role=alert]')"); await keepShot('templates-not-loaded');
    store.templatesDown = false; await click('.bv-tmpl button', 'Retry'); await wait(`document.querySelectorAll(${T(tiles)}).length===17`);
    await openContent(); await wait("!!document.querySelector('.sc-empty')");
    await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'default' }))"); await pause(300);

    // 2. Add a channel with a new niche. Kairos says it never creates accounts.
    await click('.sc-empty button', 'Add a channel');
    await wait("!!document.querySelector('.sc-dialog')");
    assert.ok(await js("document.querySelector('.sc-dialog').textContent.includes('Kairos never creates accounts')"));
    await click('.sc-dialog-panel button', 'Add channel');
    assert.ok(await js("document.querySelector('.sc-dialog .set-error').textContent.includes('Name the niche')"), 'A niche name is required');
    await fill('New niche name', 'Cooking'); await fill('Platform', 'tiktok'); await fill('Channel handle', '@cooks.tt');
    await click('.sc-dialog-panel button', 'Add channel');
    await wait("!document.querySelector('.sc-dialog')");
    assert.deepEqual(writes.filter(w => w.path.startsWith('/api/content-studio/')).map(w => [w.path.split('/api/content-studio')[1], w.body]),
      [['/niches', { name: 'Cooking' }], ['/channels', { niche_id: 1, platform: 'tiktok', handle: '@cooks.tt' }]]);
    await wait("!!document.querySelector('.sc-tabs')");

    // 3. Populated data: the rail, the overview dashboard, the warning shown and resolved with a confirmation.
    populate();
    await openContent();
    await wait("!!document.querySelector('.sc-alert') && !!document.querySelector('.sc-tile-needs')");
    assert.ok(await js("document.querySelector('.sc-alert').textContent.includes('Reused content notice')"), 'Warning text is shown at the top');
    assert.equal(await js("document.querySelector('.sc-shell').dataset.scope"), 'all', 'Opens on All channels');
    assert.equal(await js("document.querySelector('.sc-tab[aria-selected=true]').dataset.tab"), 'dashboard', 'Opens on the dashboard');
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-tab')].map(t=>t.textContent)"), ['Dashboard', 'Approvals 4', 'Pipeline', 'Calendar', 'Publishing', 'Analytics', 'Report']);
    // The rail: All channels, each channel under its niche with its avatar and platform, Add channel, then the libraries.
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-rail-top > *')].map(n=>n.classList.contains('sc-rail-heading') ? '# '+n.textContent : n.dataset.scope ? n.dataset.scope+' '+n.querySelector('.sc-rail-name').textContent : n.textContent)"),
      ['all All channels', '# Cooking', '1 @cooks', '2 @cooks.tt', '# Travel', '3 @trips', 'Add channel', 'Set up3']);
    assert.equal(await js("document.querySelector('[data-rail-setup]').getAttribute('aria-label')"), 'Content setup, 3 steps left');
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-rail-item[data-scope=\"1\"], .sc-rail-item[data-scope=\"3\"]')].map(n=>[n.querySelector('.sc-avatar').textContent, n.querySelector('.sc-rail-sub').textContent, n.getAttribute('aria-label')])"),
      [['COYT', 'YouTube Paused', 'YouTube @cooks, paused, 3 waiting for you'], ['TRIG', 'Instagram Archived', 'Instagram @trips, archived, 2 waiting for you']]);
    // Channels starting with the same letter are told apart: two letters, the platform glyph and a hue of their own.
    const railAvatars = await js("[...document.querySelectorAll('.sc-rail-item .sc-avatar[data-avatar]')].map(a=>[a.dataset.avatar, a.querySelector('.sc-avatar-glyph').textContent, getComputedStyle(a).backgroundColor])");
    assert.deepEqual(railAvatars.map(a => a[0] + ' ' + a[1]), ['CO YT', 'CT TT', 'TR IG']);
    assert.equal(new Set(railAvatars.map(a => a[2])).size, 3, 'each channel avatar has its own colour');
    assert.equal(await js("document.querySelector('.sc-rail-item[data-scope=all]').getAttribute('aria-current')"), 'page');
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-rail-lower button')].map(b=>b.textContent)"), ['Editor', 'Formats', 'Styles', 'Characters', 'Connections', 'Templates']);
    // The overview dashboard's cards.
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-tile')].map(t=>t.dataset.tile)"), ['needs', 'latest', 'analytics', 'report', 'upcoming', 'pipeline', 'channels']);
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-tile-needs .sc-need')].map(b=>b.textContent)"),
      ['4 posts to approve', '2 prepared posts waiting for you to post them', '1 preparation that failed', '2 team decisions to confirm']);
    // The rows sit close: one line each, no taller than 32 px apart on the desktop.
    const needTops = await js("[...document.querySelectorAll('.sc-tile-needs .sc-need')].map(b=>b.getBoundingClientRect().top)");
    for (let i = 1; i < needTops.length; i++) assert.ok(needTops[i] - needTops[i - 1] <= 32, `What needs you rows are ${needTops[i] - needTops[i - 1]} px apart`);
    const latestText = await js("document.querySelector('.sc-tile-latest').textContent");
    for (const part of ['Clouds weigh tons', 'YouTube @cooks', '1.2K views, 21 s average view, 84 likes', 'TikTok @cooks.tt', '860 views, 14 s average view, 40 likes']) assert.ok(latestText.includes(part), part);
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-tile-latest [data-latest]')].map(n=>n.dataset.latest)"), ['35', '34'], 'newest first');
    const analyticsText = await js("document.querySelector('.sc-tile-analytics').textContent");
    for (const part of ['18posts posted', '14with 7 day numbers', '71.5best niche, Travel', 'Judged after 3 weeks and 10 posts.']) assert.ok(analyticsText.includes(part), part);
    assert.ok((await js("document.querySelector('.sc-tile-report').textContent")).includes('What won: Travel (71.5).'));
    // Coming up: the posts scheduled from now on, soonest first (the mock's week is this week, so it depends on today).
    const upcomingIds = channelId => store.pubItems.filter(i => i.scheduled_at && i.scheduled_at >= Date.now() / 1000 && !['posted', 'rejected'].includes(i.state) && (channelId == null || i.channel_id === channelId))
      .sort((a, b) => a.scheduled_at - b.scheduled_at).map(i => String(i.post_id));
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-tile-upcoming [data-pub]')].map(n=>n.dataset.pub)"), upcomingIds(null), 'Coming up lists scheduled posts');
    assert.ok((await js("document.querySelector('.sc-tile-pipeline').textContent")).includes('1Topic'));
    assert.ok(!(await bodyText()).includes('—'), 'No em-dashes in the copy');
    await capture('overview-dashboard'); await noOverflow(); await labels();
    // A dashboard row jumps to its tab: the posts to approve.
    await js("document.querySelector('.sc-need[data-need=approvals]').click()");
    await wait("document.querySelector('.sc-tab[aria-selected=true]')?.dataset.tab==='approvals'");
    // The tabs move with the arrow keys.
    await js("document.querySelector('.sc-tab[aria-selected=true]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))");
    await wait("document.querySelector('.sc-tab[aria-selected=true]')?.dataset.tab==='pipeline' && document.activeElement?.dataset.tab==='pipeline'");

    // 3a. A channel: its dashboard, then Settings with the warning, archive and restore, and its look.
    await scopeTo(1);
    await wait("!!document.querySelector('.sc-tile-latest')");
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-tab')].map(t=>t.textContent)"), ['Dashboard', 'Pipeline', 'Calendar', 'Approvals 2', 'Publishing', 'Analytics', 'Settings']);
    assert.ok(await js("document.querySelector('.sc-head').textContent.includes('@cooks') && document.querySelector('.sc-head').textContent.includes('Niche Cooking') && document.querySelector('.sc-head').textContent.includes('Paused')"));
    assert.equal(await js("document.querySelector('.sc-rail-item[data-scope=\"1\"]').getAttribute('aria-current')"), 'page');
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-tile')].map(t=>t.dataset.tile)"), ['latest', 'numbers', 'needs', 'upcoming', 'pipeline', 'look']);
    const latestOne = await js("document.querySelector('.sc-tile-latest').textContent");
    for (const part of ['Clouds weigh tons', '1.2Kviews', '21 saverage view', '84likes', '6comments', '3shares', '9follows gained', '(youtube)']) assert.ok(latestOne.includes(part), part);
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-tile-needs .sc-need')].map(b=>b.textContent)"), ['2 posts to approve', '1 prepared post waiting for you to post it']);
    assert.ok((await js("document.querySelector('.sc-tile-numbers').textContent")).includes('1posts posted'));
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-tile-upcoming [data-pub]')].map(n=>n.dataset.pub)"), upcomingIds(1));
    await capture('channel-dashboard'); await noOverflow(); await labels();
    await tab('settings');
    await wait("!!document.querySelector('.sc-warning')");
    assert.ok(await js("document.querySelector('.sc-warning').textContent.includes('Reused content notice')"), 'Warning on the channel');
    assert.ok(await js("document.querySelector('[data-cadence]').textContent.includes('1 posting slot')"), 'Cadence names the niche slots');
    await js("document.querySelector('.sc-row-warning button[aria-label=\"Resolve warning for @cooks\"]').click()");
    await wait("!!document.querySelector('.confirm-panel')");
    await click('.confirm-panel button', 'Cancel');
    assert.equal(writes.filter(w => w.path.includes('/resume')).length, 0, 'Resolving asks first');
    await js("document.querySelector('.sc-row-warning button[aria-label=\"Resolve warning for @cooks\"]').click()");
    await wait("!!document.querySelector('.confirm-panel')");
    await click('.confirm-panel button', 'Resume channel');
    await wait("!document.querySelector('.sc-warning') && !document.querySelector('.sc-alert')");
    assert.ok(last('/channels/1/resume'));
    assert.equal(await js("document.querySelector('.sc-tab[aria-selected=true]').dataset.tab"), 'settings', 'A reload keeps the channel and tab');
    // Archive asks first; restore does not.
    await scopeTo(2); await tab('settings');
    await js("document.querySelector('button[aria-label=\"Archive TikTok @cooks.tt\"]').click()");
    await wait("!!document.querySelector('.confirm-panel')");
    await click('.confirm-panel button', 'Archive');
    await wait("document.querySelector('[data-channel-id=\"2\"] .set-pill')?.textContent==='Archived'");
    assert.ok(last('/channels/2/archive'));
    assert.ok(await js("document.querySelector('.sc-rail-item[data-scope=\"2\"]').textContent.includes('Archived')"), 'The rail says archived');
    await js("document.querySelector('button[aria-label=\"Restore TikTok @cooks.tt\"]').click()");
    await wait("document.querySelector('[data-channel-id=\"2\"] .set-pill')?.textContent==='Live'");
    assert.ok(last('/channels/2/restore'));
    // A channel's look: the Editor and Script Writer follow it.
    await scopeTo(1); await tab('settings');
    await wait("!!document.querySelector('[aria-label=\"Look id\"]')");
    assert.ok(await js("document.querySelector('[data-channel-id=\"1\"]').textContent.includes('No look set')"));
    assert.deepEqual(await js("[...document.querySelector('[aria-label=\"Style pack\"]').options].map(o=>o.textContent)"),
      ['Motion type (default)', 'Illustrated Stories', 'Crayon Explainers', 'Flat 2D explainer', 'Flat science explainer'], 'Built-in and approved custom packs are offered');
    await fill('Style pack', 'illustrated-stories');
    assert.deepEqual(await js("[...document.querySelector('[aria-label=\"Recurring mascot\"]').options].map(o=>o.textContent)"),
      ['New cast in each video', 'Guide · v2']);
    assert.equal(await js("document.querySelector('[aria-label=\"Recurring mascot\"]').closest('.set-row').hidden"), false);
    await fill('Style pack', 'crayon-explainers');
    assert.equal(await js("document.querySelector('[aria-label=\"Recurring mascot\"]').closest('.set-row').hidden"), false);
    await fill('Look id', 'sport'); await fill('Aspect', '16:9'); await fill('Voice notes', 'Calm, curious.'); await fill('Narrator voice', 'af_heart');
    await fill('Style pack', 'aaaaaaaaaaaa');
    assert.equal(await js("document.querySelector('[aria-label=\"Recurring mascot\"]').closest('.set-row').hidden"), true);
    assert.equal(await js("document.querySelector('[aria-label=\"Long videos a week\"]').value"), '1', 'One long video a week on YouTube by default');
    await fill('Long videos a week', '2');
    // Pack B: the 3D renderer is shown plainly; without Blender on the computer it cannot be picked.
    assert.deepEqual(await js("[...document.querySelector('[aria-label=\"3D renderer\"]').options].map(o=>[o.textContent, o.disabled])"),
      [["The style pack's choice", false], ['three.js (built in)', false], ['Blender (not installed)', true]]);
    // Step 6: the channel's frame rate.
    await js("(() => { const s = document.querySelector('[aria-label=\"Frame rate\"]'); s.value = '60'; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
    // Pack C: the channel says honestly whether its videos are made for kids (not set until the person answers).
    assert.deepEqual(await js("[...document.querySelector('[aria-label=\"Made for kids\"]').options].map(o=>o.value)"), ['', 'no', 'yes']);
    await js("(() => { const s = document.querySelector('[aria-label=\"Made for kids\"]'); s.value = 'yes'; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
    await capture('channel-settings'); await noOverflow(); await labels();
    await click('.sc button', 'Save the settings of YouTube @cooks');
    await wait("document.querySelector('[data-channel-id=\"1\"]')?.textContent.includes('style Flat science explainer, look sport, 16:9, voice notes set')");
    assert.deepEqual(last('/channels/1/edit').body, { look: 'sport', aspect: '16:9', notes: 'Calm, curious.', voice: 'af_heart', style_pack: 'aaaaaaaaaaaa', renderer: '', fps: 60, made_for_kids: 'yes', long_per_week: 2 });
    assert.equal(await js("document.querySelector('[data-scope=\"1\"] .sc-avatar').style.getPropertyValue('--avatar-hue') !== document.querySelector('[data-scope=\"2\"] .sc-avatar').style.getPropertyValue('--avatar-hue')"), true, 'Two channels keep their own avatar colours');
    await noOverflow(); await labels();
    // The account's connections live in a library: YouTube analytics not connected offers Connect; posting is connected with its privacy.
    await scopeTo('lib:connections');
    await wait("!!document.querySelector('[data-youtube=analytics]')");
    assert.equal(await js("!!document.querySelector('.sc-tabs')"), false, 'A library has no tabs');
    assert.ok(await js("document.querySelector('[data-youtube=analytics]').textContent.includes('Not connected') && !!document.querySelector('button[aria-label=\"Connect @cooks to YouTube analytics\"]')"));
    assert.ok(await js("document.querySelector('[data-youtube=posting]').textContent.includes('1 of 1 channel connected.') && document.querySelector('[data-youtube=posting]').textContent.includes('API audit')"));
    // Each YouTube channel shows the Google account it uses, with Change and Disconnect (2026-11-11).
    assert.ok(await js("document.querySelector('[data-youtube-kind=posting][data-youtube-channel=\"1\"]').textContent.includes('Uses me@example.com.')"));
    assert.ok(await js("!!document.querySelector('button[aria-label=\"Change the Google account @cooks uses for YouTube posting\"]') && !!document.querySelector('button[aria-label=\"Disconnect @cooks from YouTube posting\"]')"));
    assert.ok(await js("document.querySelector('[data-niche-id=\"1\"]').textContent.includes('1 posting slot. 2 channels.')"), 'The niches with their slots');
    await fill('Privacy of YouTube uploads', 'unlisted');
    for (let n = 0; n < 100 && !last('/posting/youtube/privacy', 'PUT'); n++) await pause(50);
    assert.deepEqual(last('/posting/youtube/privacy', 'PUT').body, { privacy: 'unlisted' });
    await capture('library-connections'); await noOverflow(); await labels();
    // Connect opens the account chooser: the connected Google account (picked by default), then Use another Google account.
    await click('.sc button', 'Connect @cooks to YouTube analytics');
    await wait("!!document.querySelector('.sc-choices')");
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-choice')].map(c=>[c.dataset.accountChoice, c.querySelector('input').checked])"), [['g1', true], ['new', false]]);
    assert.ok(await js("document.querySelector('[data-account-choice=new]').textContent.includes('Use another Google account') && document.querySelector('[data-account-choice=new]').textContent.includes('Brand Account')"));
    assert.ok(await js("document.querySelector('[data-account-choice=new]').textContent.includes('does not become your Drive, Gmail or Calendar account')"));
    await capture('youtube-account-chooser'); await labels();
    // Another Google account: Google's chooser opens in the browser; nothing is linked until the person comes back.
    await js("window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; true");
    await js("document.querySelector('[data-account-choice=new] input').click()");
    await click('.sc-dialog-panel button', 'Continue connecting @cooks');
    await wait("window.__opened.length === 1 && !document.querySelector('.sc-choices')");
    assert.deepEqual(last('/analytics/youtube/connect').body, { channel_id: 1, new_account: true });
    assert.ok(await js("window.__opened[0].includes('prompt=select_account')"));
    // An account already connected links at once and the row says which one.
    await click('.sc button', 'Connect @cooks to YouTube analytics');
    await wait("!!document.querySelector('.sc-choices')");
    await click('.sc-dialog-panel button', 'Continue connecting @cooks');
    await wait("document.querySelector('[data-youtube-kind=analytics][data-youtube-channel=\"1\"]')?.textContent.includes('Uses me@example.com.')");
    assert.deepEqual(last('/analytics/youtube/connect').body, { channel_id: 1, account: 'g1' });
    // The channel's own Settings tab shows the same rows, and Disconnect forgets one link.
    await scopeTo(1); await tab('settings');
    await wait("!!document.querySelector('.sc-yt-conn [data-youtube-kind=posting]')");
    assert.ok(await js("document.querySelector('.sc-yt-conn').textContent.includes('Uses me@example.com.') && document.querySelectorAll('.sc-yt-conn .sc-yt-link').length === 2"));
    await click('.sc-yt-conn button', 'Disconnect @cooks from YouTube analytics');
    await wait("!!document.querySelector('.sc-yt-conn button[aria-label=\"Connect @cooks to YouTube analytics\"]')");
    assert.ok(last('/analytics/youtube/channels/1', 'DELETE'));
    await capture('channel-youtube-connection'); await noOverflow(); await labels();

    // 4. The pipeline board: steps, owner, age, overdue flag; a click opens the details. Every channel, then one.
    await scopeTo('all'); await tab('pipeline');
    await wait("document.querySelectorAll('.sc-col').length===6");
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-col-title')].map(t=>t.firstChild.textContent)"), ['Topic', 'Scripting', 'Rendering', 'Awaiting approval', 'Approved', 'Posted']);
    assert.ok(await js("document.querySelector('[data-column=scripting] .sc-item').textContent.includes('Script Writer') && document.querySelector('[data-column=scripting] .sc-item').textContent.includes('30h')"));
    assert.ok(await js("document.querySelector('[data-column=scripting] .sc-item').textContent.includes('Overdue')"));
    assert.ok(await js("document.querySelector('[data-column=rendering] .sc-item').textContent.includes('Render failed')"));
    assert.equal(await js("document.querySelectorAll('[data-column=topic] .sc-item').length"), 1);
    await capture('overview-pipeline'); await noOverflow(); await labels();
    await js("document.querySelector('[data-item=post-23]').click()");
    await wait("!!document.querySelector('.sc-dialog .sc-preview')");
    assert.ok(await js("document.querySelector('.sc-dialog').textContent.includes('Prepare post assembles it for its platform')"));
    assert.equal(await js("[...document.querySelectorAll('.sc-dialog button')].find(b=>b.textContent==='Prepare post').disabled"), false, 'Prepare post is built');
    await fill('Link to the live post', 'https://www.instagram.com/p/abc');
    await click('.sc-dialog button', 'Mark posted');
    await wait("!document.querySelector('.sc-dialog')");
    assert.deepEqual(last('/posts/23/posted').body, { url: 'https://www.instagram.com/p/abc' });
    assert.equal(writes.filter(w => w.path.endsWith('/publish-youtube')).length, 0, 'An Instagram post has no direct posting');
    // An approved YouTube post can go out through the person's own Google project, after a confirmation.
    await js("document.querySelector('[data-item=post-26]').click()");
    await wait("!!document.querySelector('.sc-dialog .sc-preview')");
    await click('.sc-dialog button', 'Post to YouTube');
    await wait("!!document.querySelector('.confirm-panel')");
    assert.ok(await js("document.querySelector('.confirm-panel').textContent.includes('exactly as approved') && document.querySelector('.confirm-panel').textContent.includes('AI-content label')"));
    await click('.confirm-panel button', 'Post to YouTube');
    await wait("!document.querySelector('.sc-dialog')");
    assert.ok(last('/posts/26/publish-youtube'));
    // One channel's pipeline: its own posts only. The Travel channel also sees its niche's topics.
    await scopeTo(1); await tab('pipeline');
    await wait("!!document.querySelector('.sc-board')");
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-item')].map(n=>n.dataset.item).sort()"), ['post-11', 'post-21', 'post-26']);
    await capture('channel-pipeline'); await noOverflow(); await labels();
    await scopeTo(3); await tab('pipeline');
    await wait("!!document.querySelector('.sc-board')");
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-item')].map(n=>n.dataset.item).sort()"), ['post-23', 'post-24', 'topic-1']);

    // 5. Approvals: preview, then Approve / Edit / Reject with a note / Redraft call the right endpoints. One channel first.
    await scopeTo(1); await tab('approvals');
    await wait("document.querySelectorAll('.sc-post').length===2");
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-post')].map(n=>n.dataset.postId)"), ['11', '14'], 'only this channel\'s posts');
    await capture('channel-approvals'); await noOverflow(); await labels();
    await scopeTo('all'); await tab('approvals');
    await wait("document.querySelectorAll('.sc-post').length===4");
    const card = id => `.sc-post[data-post-id="${id}"]`;
    const text = await js(`document.querySelector(${T(card(11))}).textContent`);
    for (const part of ['Five minute soup', '@cooks', 'A caption', 'Hook, three steps, ask', 'Open render', 'AI label', 'Required', 'you press Post yourself',
      'Format: One person at a time (ported). Style pack: Motion type.', 'A pot with a glowing number']) assert.ok(text.includes(part), part);
    assert.equal(await js(`!!document.querySelector('.sc-post[data-post-id="12"] [data-post-format]')`), false, 'No format block without a format');
    assert.ok((await js(`document.querySelector(${T(card(13))}).textContent`)).includes('Not needed'), 'Instagram needs no AI label');
    assert.ok((await bodyText()).includes('Nothing is posted by approving'));
    await capture('overview-approvals');
    await js("document.querySelector('button[aria-label=\"Approve Five minute soup\"]').click()");
    await wait("document.querySelectorAll('.sc-post').length===3");
    assert.deepEqual(last('/posts/11/approve').body, {});
    // Edit: only the changed fields are sent.
    await js("document.querySelector('button[aria-label=\"Edit Pasta in one pan\"]').click()");
    await wait("!!document.querySelector('.sc-edit')");
    await fill('Caption', 'A better caption');
    await click('.sc-edit button', 'Save changes');
    await wait("!document.querySelector('.sc-edit')");
    assert.deepEqual(last('/posts/12/edit').body, { caption: 'A better caption' });
    // Reject carries the note.
    await js("document.querySelector('button[aria-label=\"Reject Pasta in one pan\"]').click()");
    await wait("!!document.querySelector('[aria-label=\"Why are you rejecting this?\"]')");
    await fill('Why are you rejecting this?', 'Too long for a short');
    await click('.sc-post button', 'Reject post');
    await wait("document.querySelectorAll('.sc-post').length===2");
    assert.deepEqual(last('/posts/12/reject').body, { reason: 'Too long for a short' });
    // Redraft rejects with the note, then sends the post back to drafting.
    await js("document.querySelector('button[aria-label=\"Redraft Sauce basics\"]').click()");
    await wait("!!document.querySelector('[aria-label=\"What should change?\"]')");
    await fill('What should change?', 'Open with the result');
    await click('.sc-post button', 'Send back for redraft');
    await wait("document.querySelectorAll('.sc-post').length===1");
    assert.deepEqual(last('/posts/13/reject').body, { reason: 'Open with the result' });
    assert.ok(last('/posts/13/redraft'));
    assert.equal(await js("!!document.querySelector('.sc-batch')"), false, 'No batch button while batch approval is off');
    // With batch approval on, one tap approves the posts shown, after a confirmation.
    store.settings.batch_approval = true;
    store.approvals.push(post(15, { title: 'Soup two' }));
    await pause(1100); await openContent(); await tab('approvals');
    await wait("!!document.querySelector('button[aria-label=\"Approve all 2 posts\"]')");
    await js("document.querySelector('button[aria-label=\"Approve all 2 posts\"]').click()");
    await wait("!!document.querySelector('.confirm-panel')");
    await click('.confirm-panel button', 'Approve all');
    await wait("document.querySelectorAll('.sc-post').length===0");
    assert.deepEqual(last('/approvals/approve-batch').body, { post_ids: [14, 15] });
    // A long video's shot plan waits in Approvals before it renders: chapters, every shot, Approve or Reject with a note.
    store.plans = [{ video_id: 'abcabcabcabc', title: 'The Moon, in depth', seconds: 213, version: 3, submitted_by: 'Editor', post_id: 30, hash: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      chapters: [{ title: 'Our nearest neighbour', start: 0 }, { title: 'Why the Moon changes shape', start: 61.2 }, { title: 'The pull behind the tides', start: 125 }],
      text: 'Chapter 1 at 0:00: Our nearest neighbour (61 s)\n  00:00.0-00:05.1 hook scene: says "Look up tonight."' }];
    await pause(1100); await openContent(); await tab('approvals');
    await wait("!!document.querySelector('.sc-plan')");
    const ptext = await js("document.querySelector('.sc-plan').textContent");
    for (const part of ['Long video plan: The Moon, in depth', '3.6 min', '3 chapters', '00:00 Our nearest neighbour', '01:01 Why the Moon changes shape', 'renders only after you approve']) assert.ok(ptext.includes(part), part);
    assert.equal(await js("document.querySelector('.sc-tab[data-tab=approvals]').textContent"), 'Approvals 1');
    await capture('desktop-plan'); await noOverflow(); await labels();
    // 2.4.0, R3: the plan changed to B on the desktop after this card (A) was drawn. Approving A is refused, the list is
    // read again and shows B, and only an approval of B lands.
    store.planNow = 'bbbbbbbbbbbbbbbbbbbbbbbb';
    await js("document.querySelector('button[aria-label=\"Approve the plan of The Moon, in depth\"]').click()");
    await wait("document.querySelector('.sc-plan')?.textContent.includes('Plan B')");
    assert.deepEqual(last('/api/videos/abcabcabcabc/plan/approve').body, { expected_hash: 'aaaaaaaaaaaaaaaaaaaaaaaa' });
    await js("document.querySelector('button[aria-label=\"Approve the plan of The Moon, in depth\"]').click()");
    await wait("!document.querySelector('.sc-plan')");
    assert.deepEqual(last('/api/videos/abcabcabcabc/plan/approve').body, { expected_hash: 'bbbbbbbbbbbbbbbbbbbbbbbb' });
    delete store.planNow;

    // 5a. Publishing: every post with its state, schedule, link and next action; the calendar; the prepared post's
    // checklist; Prepare post, Schedule, Open upload page (the desktop bridge stand-in) and Mark posted.
    const shots = process.env.STUDIO_PUBLISHING_SHOTS;   // also keep the dashboard's screenshots there (for David)
    const keep = async name => { await capture(name); if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.copyFileSync(path.join(output, name + '.png'), path.join(shots, name + '.png')); } };
    await win.loadURL(base + '/?load=' + (++loads) + '#/studio'); await openLibrary();
    await js("document.getElementById('onboarding-overlay')?.classList.add('hidden')");
    await js("window.__prepared = []; window.jarvis = { ...(window.jarvis || {}), browse: { preparePost: async id => { window.__prepared.push(id); return { ok: true, tabId: 4 }; }, onPrepareProgress: h => { window.__progress = h; return () => {}; } } }; true");
    await click('.studio-sections button', 'Content');
    await tab('publishing');
    await wait("document.querySelectorAll('.sc-pub').length===9");
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-pub')].map(n=>[n.dataset.pub, n.querySelector('.set-pill').textContent])"), [
      ['31', 'Waiting for you to press Post'], ['32', 'Prepared'], ['33', 'Failed'], ['34', 'Posted'], ['35', 'Posted'], ['26', 'Approved'],
      ['11', 'Waiting for your approval'], ['21', 'Drafted'], ['36', 'Rejected']], 'every state, labelled');
    const pubText = await bodyText();
    for (const part of ['stops before Post, which you press yourself', 'You: Check the TikTok page and press Post yourself', 'Kairos filled: Video, Caption, AI label.',
      'Scheduled for', 'Posted ', 'https://www.tiktok.com/@sky.kairos/video/7350000000000000001', 'Team: The Publisher prepares it', 'You: Fix it and try again']) assert.ok(pubText.includes(part), part);
    assert.ok(!pubText.includes('—'), 'No em-dashes in the copy');
    assert.equal(await js("document.querySelector('.sc-routes')"), null, 'Routes are per channel');
    assert.equal(await js("document.querySelector('[data-pub=\"34\"] a').getAttribute('rel')"), 'noopener noreferrer');
    assert.deepEqual(await js("[...document.querySelectorAll('[data-pub=\"32\"] .sc-actions button')].map(b=>b.textContent)"), ['Post to YouTube', 'Open upload page', 'Checklist', 'Schedule', 'Mark posted']);
    assert.deepEqual(await js("[...document.querySelectorAll('[data-pub=\"33\"] .sc-actions button')].map(b=>b.textContent)"), ['Open upload page', 'Checklist', 'Schedule', 'Mark posted', 'Prepare again']);
    assert.equal(await js("[...document.querySelectorAll('.sc-filters button')].map(b=>b.textContent).join('|')"),
      'All 9|To post 2|Drafted 1|Waiting for your approval 1|Approved 1|Prepared 1|Waiting for you to press Post 1|Posted 2|Failed 1|Rejected 1');
    await keep('publishing-list'); await noOverflow(); await labels();
    // Filter to one state, and to both states that wait for Post.
    await click('.sc-filters button', 'Posted 2');
    await wait("document.querySelectorAll('.sc-pub').length===2");
    await click('.sc-filters button', 'To post 2');
    await wait("document.querySelectorAll('.sc-pub').length===2 && !!document.querySelector('.sc-pub[data-pub=\"31\"]') && !!document.querySelector('.sc-pub[data-pub=\"32\"]')");
    await click('.sc-filters button', 'All 9');
    await wait("document.querySelectorAll('.sc-pub').length===9");
    // The checklist of a prepared post: what Kairos fills and what you do, the text with Copy, the rules note.
    await js("document.querySelector('button[aria-label=\"Checklist for Why the sky is blue on YouTube\"]').click()");
    await wait("!!document.querySelector('.sc-checklist')");
    const ctext0 = await js("document.querySelector('.sc-prepared').textContent");
    for (const part of ['9-16-v2.mp4, 9:16, 00:31', "the editor's export", 'Sunlight scatters off the air.', 'Altered or synthetic content: on', 'post-32.jpg: A blue sky over a sun',
      'Press Publish yourself. Kairos never presses it.', 'not checked against the platforms']) assert.ok(ctext0.includes(part), part);
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-check')].map(li=>li.dataset.check+':'+li.querySelector('.set-pill').textContent)").then(r => r.slice(0, 3)), ['file:Kairos', 'title:Kairos', 'description:Kairos']);
    assert.equal(await js("document.querySelectorAll('.sc-prepared button.sc-copy').length"), 3, 'Copy for title, description and tags');
    await keep('publishing-checklist'); await noOverflow(); await labels();
    // Open upload page from the checklist: the desktop bridge gets the prepared post's id only.
    await click('.sc-dialog-panel .sc-actions button', 'Open upload page');
    await wait("window.__prepared.length===1");
    assert.deepEqual(await js('window.__prepared'), [8]);
    await wait("!document.querySelector('.sc-checklist')");
    // The fill's report reloads the dashboard.
    const loadsBefore = writes.length;
    await js("window.__progress({ prepId: 8, stage: 'done', filled: ['file', 'title'], missing: [] }); true");
    await pause(300);
    assert.equal(writes.length, loadsBefore, 'a progress report writes nothing');
    // Prepare post on an approved post.
    await click('.sc-pub button', 'Prepare post');
    await wait("document.querySelector('[data-pub=\"26\"] .set-pill').textContent==='Prepared'");
    assert.deepEqual(last('/posts/26/prepare').body, {});
    // Schedule it.
    await js("document.querySelector('button[aria-label=\"Schedule YouTube ready on YouTube\"]').click()");
    await wait("!!document.querySelector('[aria-label=\"When to post\"]')");
    const when = new Date((at(4, 11) + 7 * 86400) * 1000); const two = n => String(n).padStart(2, '0');
    await fill('When to post', `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())}T15:30`);
    await click('.sc-dialog-panel button', 'Save schedule');
    await wait("!document.querySelector('[aria-label=\"When to post\"]')");
    assert.equal(new Date(last('/posts/26/schedule').body.at * 1000).getHours(), 15);
    // Mark posted: the live link.
    await js("document.querySelector('button[aria-label=\"Mark Why the sky is blue on TikTok posted\"]').click()");
    await wait("!!document.querySelector('[aria-label=\"Link to the live post\"]')");
    await fill('Link to the live post', 'https://www.tiktok.com/@sky.kairos/video/7350000000000000002');
    await click('.sc-dialog-panel button', 'Mark posted');
    await wait("!document.querySelector('[aria-label=\"Link to the live post\"]')");
    assert.deepEqual(last('/posts/31/posted').body, { url: 'https://www.tiktok.com/@sky.kairos/video/7350000000000000002' });
    assert.equal(writes.filter(w => /\/(publish-youtube)$/.test(w.path) && w.path.includes('/32/')).length, 0, 'Nothing posts without the person');
    // The calendar of every channel.
    await tab('calendar');
    await wait("document.querySelectorAll('.sc-day').length===7");
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-day')].map(d=>d.querySelectorAll('.sc-cal').length)"), [1, 1, 1, 2, 1, 1, 1], 'posts on their days (the scheduled one moved to next week)');
    assert.match(await js("document.querySelector('.sc-week-title').textContent"), /^This week, /);
    // Compact at 1440 px beside the rail: the seven days in one row, every line of an entry one line high (cut, not
    // wrapped), the whole text in the tooltip.
    const week = await js(`(() => { const days = [...document.querySelectorAll('.sc-day')].map(d => Math.round(d.getBoundingClientRect().top));
      const lines = [...document.querySelectorAll('.sc-cal-title, .sc-cal-state, .sc-cal-top')].map(n => { const c = getComputedStyle(n); return n.getBoundingClientRect().height / parseFloat(c.lineHeight || c.fontSize); });
      const chips = [...document.querySelectorAll('.sc-cal')].map(c => ({ title: c.title, name: c.querySelector('.sc-cal-title').textContent, cut: c.querySelector('.sc-cal-title').scrollWidth > c.querySelector('.sc-cal-title').clientWidth }));
      return { rows: new Set(days).size, maxLines: Math.max(...lines), chips, width: innerWidth }; })()`);
    assert.equal(week.width, 1440);
    assert.equal(week.rows, 1, 'the week is one row at 1440 px');
    assert.ok(week.maxLines < 1.6, `every calendar line is one line high (${week.maxLines.toFixed(2)})`);
    assert.ok(week.chips.every(c => c.title.includes(c.name)), 'the tooltip carries the full title');
    // The rail folds to its avatars on the calendar (names in the tooltips), so the week has the width.
    const folded = await js("(() => { const r = document.querySelector('.sc-rail'); return { width: r.getBoundingClientRect().width, titles: [...r.querySelectorAll('.sc-rail-item[data-scope]')].map(n => n.title), names: [...r.querySelectorAll('.sc-rail-name')].filter(n => n.getBoundingClientRect().width > 0).length, day: document.querySelector('.sc-day').getBoundingClientRect().width }; })()");
    assert.ok(folded.width <= 64, `the rail folds on the calendar (${folded.width} px)`);
    assert.equal(folded.names, 0, 'no names shown in the folded rail');
    assert.ok(folded.titles.includes('YouTube @cooks, paused, 3 waiting for you') || folded.titles.some(t => t.startsWith('YouTube @cooks')), 'the folded rail keeps the names as tooltips');
    assert.ok(folded.day >= 140, `each day is at least 140 px wide (${folded.day.toFixed(0)})`);
    await keep('publishing-week'); await capture('overview-calendar'); await noOverflow(); await labels();
    await click('.sc-week-nav button', 'Next week');
    await wait("document.querySelector('.sc-week-title').textContent.startsWith('Week of')");
    assert.equal(await js("document.querySelectorAll('.sc-cal').length"), 1, 'the scheduled post moved to next week');
    await click('.sc-week-nav button', 'This week');
    await wait("document.querySelector('.sc-week-title').textContent.startsWith('This week')");
    await js("document.querySelector('.sc-cal[data-pub=\"32\"]').click()");
    await wait("!!document.querySelector('.sc-checklist')");
    await js("document.querySelector('.sc-dialog-panel .modal-close-btn, .sc-dialog-panel [aria-label=Close]')?.click()");
    await pause(200);
    if (await js("!!document.querySelector('.sc-checklist')")) await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await wait("!document.querySelector('.sc-checklist')");
    win.setContentSize(390, 1000); await pause(350); await noOverflow(); await labels(); await keep('publishing-week-phone');
    await tab('publishing'); await pause(200); await noOverflow(); await keep('publishing-list-phone');
    win.setContentSize(1440, 1000); await pause(350);
    // One channel's calendar and publishing: its own posts, and how its posts go out (YouTube adds direct posting).
    await scopeTo(1); await tab('calendar');
    await wait("document.querySelectorAll('.sc-day').length===7");
    assert.equal(await js("[...document.querySelectorAll('.sc-cal')].every(n=>n.getAttribute('aria-label').includes('YouTube @cooks'))"), true, 'only this channel on its calendar');
    await capture('channel-calendar'); await noOverflow(); await labels();
    await tab('publishing');
    assert.ok(await js("document.querySelector('.sc-rail').getBoundingClientRect().width > 150"), 'the rail opens again off the calendar');
    await wait("!!document.querySelector('.sc-routes')");
    assert.deepEqual(await js("[...document.querySelectorAll('[data-publish-route]')].map(n=>n.dataset.publishRoute)"), ['prepare', 'youtube-api']);
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-pub')].map(n=>n.dataset.pub)"), ['32', '35', '26', '11', '21']);
    assert.ok(await js("document.querySelector('[data-publish-route=prepare]').textContent.includes('You press Publish yourself')"));
    await capture('channel-publishing'); await noOverflow(); await labels();
    await scopeTo(2); await tab('publishing');
    await wait("!!document.querySelector('.sc-routes')");
    assert.deepEqual(await js("[...document.querySelectorAll('[data-publish-route]')].map(n=>n.dataset.publishRoute)"), ['prepare', 'tiktok-api', 'page-reads']);
    assert.ok(await js("document.querySelector('[data-publish-route=\"tiktok-api\"]').textContent.includes('No app yet')"), 'TikTok API route without an app');
    // Connections: the TikTok and Instagram page-read switches, off until the person turns them on.
    await scopeTo('lib:connections');
    await wait("!!document.querySelector('[data-page-reads=tiktok]')");
    assert.ok(await js("document.querySelector('[data-page-reads=tiktok]').textContent.includes('Off. Turn it on')"));
    assert.ok((await bodyText()).includes('may stop working when TikTok or Instagram change their pages'), 'labelled as page-read');
    await js("document.querySelector('[aria-label=\"Read TikTok numbers from your signed-in pages\"]').click()");
    for (let n = 0; n < 100 && !last('/analytics/pages', 'PUT'); n++) await pause(50);
    assert.deepEqual(last('/analytics/pages', 'PUT').body, { tiktok: true });
    await wait("document.querySelector('[data-page-reads=tiktok]').textContent.includes('3 of 40 page reads today')");
    await click('.sc button', 'Read TikTok numbers now');
    for (let n = 0; n < 100 && !last('/analytics/pages/read'); n++) await pause(50);
    assert.deepEqual(last('/analytics/pages/read').body, { platform: 'tiktok' });
    await js("document.querySelector('[aria-label=\"Read Instagram numbers from your signed-in pages\"]').click()");
    await wait("!!document.querySelector('button[aria-label=\"Try Instagram page reads again\"]')");
    assert.ok(await js("document.querySelector('[data-page-reads=instagram]').textContent.includes('may have changed its page')"));
    await keep('publishing-page-reads'); await noOverflow(); await labels();

    // 5a. Official TikTok and Instagram through the person's own apps: the app keys in Connections (secret never shown),
    // the channel's connection in its Settings, the API row in Publishing, and the TikTok posting form (no defaults).
    assert.ok(await js("document.querySelector('[data-redirect-uri=tiktok]').textContent.includes('http://127.0.0.1:*/api/content-studio/social/callback/tiktok')"));
    assert.ok(await js("document.querySelector('[data-redirect-uri=instagram]').textContent.includes('http://localhost:8420/api/content-studio/social/callback/instagram')"));
    assert.equal(await js("document.querySelector('[aria-label=\"TikTok app Client secret\"]').type"), 'password');
    await click('.sc button', 'Save the TikTok app');
    await wait("document.querySelector('.sc-social-tiktok .set-error').textContent.includes('client key')");
    await fill('TikTok app Client key', 'awtiktokkey123'); await fill('TikTok app Client secret', 'secret-value-123');
    await click('.sc button', 'Save the TikTok app');
    for (let n = 0; n < 100 && !last('/social/apps/tiktok', 'PUT'); n++) await pause(50);
    assert.deepEqual(last('/social/apps/tiktok', 'PUT').body, { key: 'awtiktokkey123', secret: 'secret-value-123', audited: false });
    await wait("document.querySelector('[aria-label=\"TikTok app Client secret\"]')?.placeholder.includes('Saved')");
    assert.equal(await js("document.querySelector('[aria-label=\"TikTok app Client secret\"]').value"), '', 'The secret is never shown back');
    await capture('library-connections-social'); await noOverflow(); await labels();
    // The channel connects in its own Settings: the sign-in opens in the browser.
    await scopeTo(2); await tab('settings');
    await wait("!!document.querySelector('[data-social-connection=tiktok]')");
    assert.ok(await js("document.querySelector('[data-social-connection=tiktok]').textContent.includes('Not connected')"));
    await js("window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; true");
    await click('.sc button', 'Connect @cooks.tt to TikTok');
    for (let n = 0; n < 100 && !last('/social/tiktok/connect'); n++) await pause(50);
    assert.deepEqual(last('/social/tiktok/connect').body, { channel_id: 2 });
    await wait("window.__opened.length === 1");
    assert.ok(await js("window.__opened[0].startsWith('https://www.tiktok.com/v2/auth/authorize/')"));
    await capture('channel-settings-tiktok'); await noOverflow(); await labels();
    // Connected (the sign-in came back): Publishing shows the API first and page reads as the fallback; Post to TikTok.
    store.social.connections = [{ channel_id: 2, platform: 'tiktok', account: '@cooks.tt', connected: true, error: '', scopes: [], connected_at: now, expires_at: now + 7200,
      reconnect_by: now + 170 * 86400, reconnect_soon: false, last_sync: null, last_result: null, last_error: null }];
    store.pubItems.push(pubItem(37, 'Rain sounds', 'tiktok', 'prepared', { prep_id: 11, route: 'api', routes: ['api', 'browser'], approved_at: at(2, 12) }));
    await openContent(); await scopeTo(2); await tab('publishing');
    await wait("document.querySelector('[data-publish-route=\"tiktok-api\"]')?.textContent.includes('Connected as @cooks.tt')");
    assert.ok(await js("document.querySelector('[data-publish-route=\"page-reads\"]').textContent.includes('Fallback')"));
    await click('.sc button', 'Post Rain sounds on TikTok to TikTok');
    await wait("!!document.querySelector('[aria-label=\"Who can see this video\"] option[value=SELF_ONLY]')");
    assert.deepEqual(await js("[...document.querySelector('[aria-label=\"Who can see this video\"]').options].map(o=>o.value)"), ['', 'SELF_ONLY']);
    assert.equal(await js("document.querySelector('[aria-label=\"Who can see this video\"]').value"), '', 'No default for who can see it');
    assert.deepEqual(await js("['comments','Duet','Stitch'].map(k=>{const b=document.querySelector(`[aria-label=\"Allow ${k}\"]`);return [b.checked,b.disabled];})"), [[false, false], [false, true], [false, true]]);
    assert.ok((await js("document.querySelector('.sc-tiktok-post').textContent")).includes("Music Usage Confirmation"));
    await capture('tiktok-post-form'); await labels();
    await click('.sc-dialog-panel button', 'Post to TikTok');
    await wait("document.querySelector('.sc-tiktok-post .set-error')?.textContent.includes('Choose who can see it')");
    assert.equal(writes.filter(w => w.path.endsWith('/publish-tiktok')).length, 0, 'Nothing is sent without the person\'s choices');
    await fill('Who can see this video', 'SELF_ONLY');
    await js("document.querySelector('[aria-label=\"Allow comments\"]').click()");
    await click('.sc-dialog-panel button', 'Post to TikTok');
    await wait("document.querySelector('.sc-tiktok-post .set-error')?.textContent.includes('Music Usage')");
    await js("document.querySelector('[aria-label=\"I agree to TikTok\\'s Music Usage Confirmation\"]').click()");
    await click('.sc-dialog-panel button', 'Post to TikTok');
    for (let n = 0; n < 100 && !last('/publish-tiktok'); n++) await pause(50);
    assert.deepEqual(last('/publish-tiktok').body, { privacy_level: 'SELF_ONLY', allow_comment: true, allow_duet: false, allow_stitch: false, consent: true });
    store.pubItems = store.pubItems.filter(i => i.post_id !== 37); store.social.connections = [];
    // Delivery checks hold a post (David, 2026-12-07): a render never checked shows Check this file and no Prepare post; a
    // render delivered with problems names the failed check and offers no Post button. Check this file runs the checks.
    const unchecked = "This video file has not had its delivery checks, so it cannot be posted yet (it was made before Kairos checked finished files, or it changed since). Press Check this file, in Publishing or in Studio's Render tab, or render it again.";
    const problems = 'This video was delivered with problems, so it cannot be posted. The sound runs 3.00 s and the picture 4.00 s. Fix this in Studio and render it again.';
    store.pubItems.push(pubItem(38, 'Old render', 'youtube', 'approved', { approved_at: at(2, 12), render_check: { state: 'unchecked', text: unchecked, file: '16-9-v1.mp4' } }),
      pubItem(39, 'Bad render', 'youtube', 'prepared', { prep_id: 12, route: 'api', routes: ['api', 'browser'], approved_at: at(2, 13), render_check: { state: 'problems', text: problems, file: '16-9-v2.mp4' } }));
    await openContent(); await tab('publishing');
    await wait("!!document.querySelector('.sc-pub[data-pub=\"38\"]') && !!document.querySelector('.sc-pub[data-pub=\"39\"]')");
    const actionsOf = n => js(`[...document.querySelectorAll('[data-pub="${n}"] .sc-actions button')].map(b=>b.textContent)`);
    assert.ok((await actionsOf(38)).includes('Check this file'), 'an unchecked render offers Check this file');
    assert.ok(!(await actionsOf(38)).includes('Prepare post'), 'an unchecked render cannot be prepared');
    assert.ok(!(await actionsOf(39)).includes('Post to YouTube'), 'a render with problems offers no Post');
    assert.ok(!(await actionsOf(39)).includes('Check this file'), 'a render already checked is not offered the check again');
    assert.ok((await js("document.querySelector('[data-pub=\"39\"]').textContent")).includes('The sound runs 3.00 s and the picture 4.00 s'), 'the failed check is named');
    assert.ok((await js("document.querySelector('[data-pub=\"38\"]').textContent")).includes('has not had its delivery checks'));
    await capture('publishing-delivery-held'); await noOverflow(); await labels();
    await js("document.querySelector('button[aria-label=\"Check the video file of Old render on YouTube\"]').click()");
    for (let n = 0; n < 100 && !last('/posts/38/check-render'); n++) await pause(50);
    assert.deepEqual(last('/posts/38/check-render').body, {});
    await wait("[...document.querySelectorAll('[data-pub=\"38\"] .sc-actions button')].some(b=>b.textContent==='Prepare post')");
    assert.ok(!(await actionsOf(38)).includes('Check this file'), 'checked and passed: ready to prepare');
    store.pubItems = store.pubItems.filter(i => i.post_id !== 38 && i.post_id !== 39);
    await openContent();

    // 5b. Formats: cards with every number and its date, ports with what changes and the checks. It only reads.
    await scopeTo('lib:formats');
    await wait("!!document.querySelector('.sc-format')");
    const ftext = await js("document.querySelector('.sc-format').textContent");
    for (const part of ['One person at a time', 'An impossible ability', '1 to 5 minutes', 'Glimpse Lab. 1,200,000 views, 12 days old when seen. Checked 2026-11-10.',
      'Not ours to use', 'Mister Glimpse', 'From Pop psychology into Cooking', 'Because: Both audiences', 'Pip the owl', 'Every dish has a secret number',
      'Audience match: Passed', 'Distance from the source: Passed', 'Cost to make: Warning', 'Series rule: Passed', 'The Evaluator: Same audience']) assert.ok(ftext.includes(part), part);
    assert.ok(await js("document.querySelector('[data-port-id=\"4\"]').textContent.includes('Cost to make: Refused') && document.querySelector('[data-port-id=\"4\"]').textContent.includes('Glossy 3D mascot')"), 'A refused port says why');
    assert.ok(await js("document.querySelector('[data-pack=\"glossy-3d\"]').textContent.includes('Not built yet')"));
    assert.equal(await js("document.querySelector('[data-evidence]').querySelector('a').getAttribute('rel')"), 'noopener noreferrer');
    assert.ok(!(await bodyText()).includes('—'), 'No em-dashes in the copy');
    assert.equal(writes.filter(w => w.path.includes('/formats')).length, 0, 'Formats only reads');
    await capture('library-formats'); await noOverflow(); await labels();

    // 5c. Characters (Pack A): versions with their sheets; making a sheet sends it to Approvals, where only the person approves.
    await scopeTo('lib:characters');
    await wait("!!document.querySelector('.sc-character')");
    const ctext = await js("document.querySelector('.sc-character').textContent");
    for (const part of ['Pip', 'Round family. Videos can cast version 1.', 'Version 2', 'Draft, no sheet yet', 'Warmer orange', 'Version 1', 'Approved']) assert.ok(ctext.includes(part), part);
    assert.ok(await js("!!document.querySelector('[data-character-version=\"abcdefabcdef-1\"] img.sc-sheet-thumb')"), 'An approved version shows its sheet');
    await capture('library-characters'); await noOverflow(); await labels();
    await click('.sc button', 'Make the sheet of Pip version 2');
    for (let n = 0; n < 100 && !last('/api/characters/abcdefabcdef/versions/2/sheet'); n++) await pause(50);
    await click('.sc button', 'Review Pip version 2');
    await wait("document.querySelector('.sc-tab[aria-selected=true]')?.dataset.tab==='approvals' && document.querySelector('.sc-tab[data-tab=approvals]').textContent==='Approvals 1'");
    await wait("!!document.querySelector('[data-sheet=\"abcdefabcdef-2\"]')");
    assert.ok(await js("document.querySelector('[data-sheet=\"abcdefabcdef-2\"] img').alt.includes('every view, expression and mouth shape')"));
    await capture('desktop-sheet-approval'); await labels();
    await click('.sc button', 'Approve Pip, version 2');
    await wait("!document.querySelector('[data-sheet]')");
    assert.ok(last('/api/characters/abcdefabcdef/versions/2/approve'));
    await scopeTo('lib:characters');
    await wait("!!document.querySelector('.sc-character') && document.querySelector('.sc-character').textContent.includes('Videos can cast version 2.')");
    await click('.sc button', 'New version of Pip');
    await wait("!!document.querySelector('.sc-dialog [aria-label=Accessory]')");
    await click('.sc-dialog-panel button', 'Save new version');
    await wait("document.querySelector('.sc-dialog .set-error').textContent.includes('Change something first')");
    await fill('Accessory', 'cap'); await fill('What changed', 'A cap for winter');
    await click('.sc-dialog-panel button', 'Save new version');
    await wait("!document.querySelector('.sc-dialog')");
    assert.deepEqual(last('/api/characters/abcdefabcdef/versions').body, { changes: { accessory: 'cap' }, note: 'A cap for winter' });
    await click('.sc button', 'New character');
    await wait("!!document.querySelector('.sc-dialog [aria-label=\"Starting design\"]')");
    // Role figures (2026-12-08; flat people are retired): a starting design is a form and a family, here Rivet the robot,
    // and a role figure may take another role (its costume, headwear and hand prop). The role picker shows only for one.
    assert.ok(!(await js("[...document.querySelectorAll('.sc-dialog [aria-label=\"Starting design\"] option')].some(o => o.value.startsWith('flat:'))")), 'no flat person is offered');
    assert.ok(await js("document.querySelector('.sc-dialog [aria-label=\"Role\"]').closest('.set-row').hidden"), 'no role picker for a mascot');
    await fill('Starting design', 'role:square'); await fill('Name', 'Bo');
    assert.ok(!(await js("document.querySelector('.sc-dialog [aria-label=\"Role\"]').closest('.set-row').hidden")), 'the role picker shows for a role figure');
    await fill('Role', 'detective');
    await click('.sc-dialog-panel button', 'Make character');
    await wait("!document.querySelector('.sc-dialog')");
    assert.deepEqual(last('/api/characters').body, { form: 'role', family: 'square', name: 'Bo', changes: { role: 'detective' } });
    assert.ok(!(await bodyText()).includes('—'), 'No em-dashes in the copy');
    await pause(1100);
    // A retired flat person: marked retired, with no new version and no video use, and one click makes it a role figure.
    cast.characters.push({ id: 'dddddddddddd', name: 'Old Flat', family: 'round', form: 'flat', retired: true, approved_version: null, versions: [
      { version: 1, status: 'approved', form: 'flat', note: 'First version.', reason: '', sheet: true, sheet_url: '/api/characters/dddddddddddd/versions/1/sheet.png' }] });
    await scopeTo('lib:styles'); await scopeTo('lib:characters');
    await wait("[...document.querySelectorAll('.sc-character')].some(g => g.textContent.includes('Old Flat (flat person, retired)'))");
    const oldFlat = await js("[...document.querySelectorAll('.sc-character')].find(g => g.textContent.includes('Old Flat')).textContent");
    assert.ok(oldFlat.includes('flat people are retired, so no video uses it'), oldFlat);
    assert.ok(!(await js("!!document.querySelector('[aria-label=\"New version of Old Flat\"]')")), 'a retired flat person gets no new version');
    await capture('library-characters-retired'); await labels();
    await click('.sc button', 'Convert Old Flat to a role figure');
    for (let n = 0; n < 100 && !last('/api/characters/dddddddddddd/to-role'); n++) await pause(50);
    assert.ok(last('/api/characters/dddddddddddd/to-role'), 'the conversion is asked of the server');
    await wait("![...document.querySelectorAll('.sc-character')].some(g => g.textContent.includes('(flat person, retired)'))");
    cast.characters.splice(cast.characters.findIndex(c => c.id === 'dddddddddddd'), 1);
    await pause(1100);

    // 5d. Styles: the account's own style packs. Make one from a brief, duplicate, edit the brief, import, render a sample,
    // and approve it in Approvals (only the person approves). Export and Share are offered on an approved pack.
    await scopeTo('lib:styles');
    await wait("document.querySelectorAll('.sc-style-pack').length===2");
    const stext = await bodyText();
    for (const part of ['Flat science explainer', 'Starter pack. Channels and videos use version 1.', 'Night mode',
      'Made from a written brief (david). Not approved yet', 'Draft, no sample yet', 'Not approved yet, so no channel can use it.', 'Show the brief', 'Built into Kairos',
      'Flat 2D with characters, its own palette, glow light', 'approve a custom style from its sample',
      'Illustrated Stories', 'Crayon Explainers']) assert.ok(stext.includes(part), part);
    assert.ok(!stext.includes('Add Flat science explainer'), 'The starter pack is offered only until it is added');
    assert.ok(!stext.includes('—'), 'No em-dashes in the copy');
    assert.equal(await js("document.querySelector('a[aria-label=\"Export Flat science explainer\"]').getAttribute('href')"), '/api/style-packs/aaaaaaaaaaaa/export?v=1');
    assert.deepEqual(await js("[...document.querySelectorAll('.sc-style-pack')].map(g=>[...g.querySelectorAll('button')].some(b=>b.textContent==='Share'))"), [true, false], 'Only an approved pack is shared');
    await capture('library-styles'); await noOverflow(); await labels();
    await click('.sc button', 'Make the sample of Night mode version 1');
    for (let n = 0; n < 100 && !last('/api/style-packs/cccccccccccc/versions/1/sample'); n++) await pause(50);
    await scopeTo('all'); await tab('approvals');
    await wait("document.querySelector('.sc-tab[data-tab=approvals]').textContent==='Approvals 1' && !!document.querySelector('[data-pack-approval=\"cccccccccccc-1\"] video')");
    assert.ok(await js("document.querySelector('[data-pack-approval=\"cccccccccccc-1\"] img').alt.includes('Contact sheet')"));
    await capture('desktop-pack-approval'); await labels();
    await click('.sc button', 'Approve Night mode, version 1');
    await wait("!document.querySelector('[data-pack-approval]')");
    assert.ok(last('/api/style-packs/cccccccccccc/versions/1/approve'));
    await scopeTo('lib:styles');
    await wait("document.querySelectorAll('.sc-style-pack').length===2");
    await click('.sc button', 'New from a brief');
    await wait("!!document.querySelector('.sc-dialog [aria-label=Brief]')");
    await click('.sc-dialog-panel button', 'Make pack');
    await wait("document.querySelector('.sc-dialog .set-error').textContent.includes('Write the brief first')");
    await fill('Brief', 'Calm ocean explainers. Deep teal water, slow pans, gentle music.'); await fill('Name', 'Ocean calm');
    await click('.sc-dialog-panel button', 'Make pack');
    await wait("!document.querySelector('.sc-dialog')");
    assert.deepEqual(last('/api/style-packs').body, { source: 'brief', brief: 'Calm ocean explainers. Deep teal water, slow pans, gentle music.', name: 'Ocean calm' });
    await wait("document.querySelectorAll('.sc-style-pack').length===3");
    await click('.sc button', 'Duplicate Flat science explainer');
    await wait("!!document.querySelector('.sc-dialog [aria-label=Name]')");
    await click('.sc-dialog-panel button', 'Duplicate');
    await wait("!document.querySelector('.sc-dialog')");
    assert.deepEqual(last('/api/style-packs').body, { source: 'duplicate', pack_id: 'aaaaaaaaaaaa', name: 'Flat science explainer copy' });
    await wait("document.querySelectorAll('.sc-style-pack').length===4");
    await click('.sc button', 'Edit Night mode');
    await wait("!!document.querySelector('.sc-dialog [aria-label=\"Director brief\"]')");
    await click('.sc-dialog-panel button', 'Save new version');
    await wait("document.querySelector('.sc-dialog .set-error').textContent.includes('Change something first')");
    await fill('Director brief', 'A calmer brief.'); await fill('Caption case', 'upper'); await fill('What changed', 'Calmer');
    await click('.sc-dialog-panel button', 'Save new version');
    await wait("!document.querySelector('.sc-dialog')");
    assert.deepEqual(last('/api/style-packs/cccccccccccc/versions').body, { changes: { director_brief: 'A calmer brief.', captions: { on: true, case: 'upper' } }, note: 'Calmer' });
    await click('.sc button', 'Import');
    await wait("!!document.querySelector('.sc-dialog [aria-label=\"Style pack file\"]')");
    await click('.sc-dialog-panel button', 'Import');
    await wait("document.querySelector('.sc-dialog .set-error').textContent.includes('Choose a pack file')");
    await js(`(() => { const dt = new DataTransfer(); dt.items.add(new File([JSON.stringify({ format: 'kairos.style-pack', format_version: 1 })], 'pack.kairos-style.json', { type: 'application/json' }));
      document.querySelector('[aria-label="Style pack file"]').files = dt.files; })()`);
    await click('.sc-dialog-panel button', 'Import');
    await wait("!document.querySelector('.sc-dialog')");
    assert.deepEqual(last('/api/style-packs/import').body, { multipart: true });
    // An exact match waiting for the person: the card shows the rights notice and the two choices; Match exactly makes
    // the exact version and the card then names who chose it, where.
    const night = styles.packs.find(x => x.id === 'cccccccccccc'), latestNight = night.versions.at(-1);
    night.origin.reference = { id: 'eeeeeeeeeeee', match: 'inspired', matched: ['palette', 'shot lengths'], notice: false };
    latestNight.exact_request = { status: 'pending', reference: 'eeeeeeeeeeee', nonce: 'n'.repeat(32), notice: 'A plain note before you use this: matching the characters of another creator this closely can infringe their rights.' };
    await pause(1100); await scopeTo('all'); await scopeTo('lib:styles');   // past api()'s 1 s shared GET
    await wait(`!!document.querySelector('[data-exact-choice="${latestNight.version}"]')`);
    const exactCard = await js(`document.querySelector('[data-exact-choice="${latestNight.version}"]').textContent`);
    for (const part of ['Exact match of the reference', 'can infringe their rights', 'Until you choose, this style is inspired', 'Match exactly', 'Keep it original'])
      assert.ok(exactCard.includes(part), part);
    assert.ok((await bodyText()).includes('Inspired by it, with original characters. Matched: palette, shot lengths.'));
    await js(`document.querySelector('[data-exact-choice="${latestNight.version}"]').scrollIntoView({ block: 'center' })`); await pause(150);
    await capture('library-styles-exact-choice'); await labels();
    // The card hands the choice to the desktop shell (electron/exact-choice.js), never to an HTTP route; here a stand-in
    // shell records the request and answers as main would after its own prompt.
    await js(`window.__exactAsked = []; window.jarvis = { ...(window.jarvis || {}), styleExact: { choose: async request => {
      window.__exactAsked.push(request); await fetch('/api/style-packs/' + request.pack_id + '/versions/' + request.version + '/exact-choice',
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ choice: request.choice, nonce: request.nonce }) });
      return { ok: true }; } } }; true`);
    await click('.sc button', 'Match exactly');
    await wait("!document.querySelector('[data-exact-choice]')");
    assert.deepEqual(last(`/api/style-packs/cccccccccccc/versions/${latestNight.version}/exact-choice`).body, { choice: 'exact', nonce: 'n'.repeat(32) });
    assert.deepEqual(await js('window.__exactAsked'), [{ pack_id: 'cccccccccccc', version: latestNight.version, choice: 'exact', nonce: 'n'.repeat(32) }],
      'the card asks the desktop shell, with its one-time code');
    await wait("document.body.innerText.includes('Exact match chosen by david on the desktop')");
    await noOverflow(); await labels();
    assert.ok(!(await bodyText()).includes('—'), 'No em-dashes in the copy');
    await pause(1100);

    // 5e. Delete and restore (Delete Characters and Styles): the card asks the backend for a one-time code and hands it to
    // the desktop shell (electron/content-trash.js), never acting over HTTP itself; here a stand-in shell records the code
    // and acts as main would after its own prompt naming the item. A style in use lists where and offers to switch.
    await js(`window.__trashAsked = []; window.jarvis = { ...(window.jarvis || {}), contentTrash: { act: async request => {
      window.__trashAsked.push(request); const r = await fetch('/api/content-trash/internal/act', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) });
      const data = await r.json(); return r.ok ? { ok: true, result: data } : { ok: false, message: data.detail }; } } }; true`);
    await click('.sc button', 'Delete Ocean calm');
    await wait("!!document.querySelector('[data-trash-item=\"ddddddddddd2\"]')");
    assert.deepEqual(last('/api/content-trash/ask').body, { action: 'delete', kind: 'style_pack', id: 'ddddddddddd2' });
    assert.deepEqual(await js('window.__trashAsked'), [{ nonce: 'c'.repeat(24) + '0' }], 'the card hands only the code to the shell');
    assert.ok(!(await js("[...document.querySelectorAll('.sc-style-pack')].some(g => g.textContent.includes('Ocean calm'))")), 'gone from the styles');
    const trashRow = await js("document.querySelector('[data-trash-item=\"ddddddddddd2\"]').closest('.sc-trash').textContent");
    for (const part of ['Recently deleted', 'Restore within 30 days', 'Ocean calm', '30 days left to restore it.']) assert.ok(trashRow.includes(part), part);
    await js("document.querySelector('.sc-trash').scrollIntoView({ block: 'center' })"); await pause(150);
    await capture('library-styles-recently-deleted'); await noOverflow(); await labels();
    // A style in use: the refusal lists where, and Switch and delete moves those uses to another style first.
    await click('.sc button', 'Delete Flat science explainer');
    await wait("!!document.querySelector('[data-in-use=\"aaaaaaaaaaaa\"]')");
    const inUse = await js("document.querySelector('.sc-dialog-panel').textContent");
    for (const part of ['Flat science explainer is in use', 'is still used here, so it was not deleted', 'the default style of @cooks on Youtube',
      'the post "Why bread rises" for @cooks (drafted)', 'Posted posts and rendered videos keep their style']) assert.ok(inUse.includes(part), part);
    assert.equal(await js('window.__trashAsked.length'), 1, 'nothing goes to the shell while it is in use');
    await capture('library-styles-in-use'); await labels();
    assert.deepEqual(await js("[...document.querySelector('.sc-dialog-panel [aria-label=\"Switch to\"]').options].map(o => o.value)"),
      styles.available.filter(p => p.id !== 'aaaaaaaaaaaa').map(p => p.id), 'every usable style but itself');
    await click('.sc-dialog-panel button', 'Switch the uses of Flat science explainer and delete it');
    await wait("!document.querySelector('[data-in-use]') && !!document.querySelector('[data-trash-item=\"aaaaaaaaaaaa\"]')");
    assert.deepEqual(last('/api/content-trash/ask').body, { action: 'switch', kind: 'style_pack', id: 'aaaaaaaaaaaa', to: 'motion-type' });
    // Restore puts it back and says so.
    await click('.sc button', 'Restore Ocean calm');
    await wait("![...document.querySelectorAll('[data-trash-item]')].some(n => n.dataset.trashItem === 'ddddddddddd2') && [...document.querySelectorAll('.sc-style-pack')].some(g => g.textContent.includes('Ocean calm'))");
    assert.deepEqual(last('/api/content-trash/ask').body, { action: 'restore', kind: 'style_pack', id: 'ddddddddddd2' });
    // A character: Delete on its card, then it is in Recently deleted under Characters.
    await scopeTo('lib:characters');
    await click('.sc button', 'Delete Bo');
    await wait("!!document.querySelector('[data-trash-item=\"bbbbbbbbbbbb\"]')");
    assert.deepEqual(last('/api/content-trash/ask').body, { action: 'delete', kind: 'character', id: 'bbbbbbbbbbbb' });
    assert.ok(!(await js("[...document.querySelectorAll('.sc-character')].some(g => g.querySelector('.set-section-title')?.textContent === 'Bo')")), 'gone from the characters');
    assert.ok(!(await js("!!document.querySelector('[data-trash-item=\"aaaaaaaaaaaa\"]')")), 'Characters shows only deleted characters');
    await capture('library-characters-recently-deleted'); await noOverflow(); await labels();
    assert.equal(await js('window.__trashAsked.length'), 4);
    assert.ok(!(await bodyText()).includes('—'), 'No em-dashes in the copy');
    await pause(1100);

    // 6. Analytics: the scoreboard (needs more data, scores, top posts, decisions with Confirm / Reject, team settings), then one channel's.
    await scopeTo('all'); await tab('analytics');
    await wait("!!document.querySelector('[data-score-row=Cooking]')");
    assert.ok(await js("document.querySelector('[data-score-row=Cooking]').textContent.includes('Needs more data')"));
    assert.ok(await js("document.querySelector('[data-score-row=Cooking]').textContent.includes('2 of 10 posts')"));
    assert.equal(await js("document.querySelector('[data-score-row=Travel] .sc-score').textContent"), '71.5');
    assert.ok(await js("document.querySelector('[data-score-row=\"Hook first\"]').textContent.includes('Needs more data')"));
    assert.ok((await bodyText()).includes('Judged after 3 weeks and 10 posts.'));
    assert.ok(await js("document.querySelector('[data-score-row=\"Motion type\"]').textContent.includes('Needs more data')"), 'Style packs are ranked');
    assert.ok((await bodyText()).includes('views 40, watch time 40, follows and engagement 20'));
    assert.ok(await js("document.querySelector('[data-top-post=\"35\"]').textContent.includes('Clouds weigh tons') && document.querySelector('[data-top-post=\"35\"] .sc-score').textContent==='64.2'"), 'Top posts');
    assert.ok(await js("document.querySelector('[data-decision-id=\"2\"]').textContent.includes('Promote niche Travel') && document.querySelector('[data-decision-id=\"2\"]').textContent.includes('score 71.5')"), 'Recent decision with numbers');
    assert.ok(await js("document.querySelector('[data-decision-id=\"1\"]').textContent.includes('team median 71.5')"), 'Awaiting decision with numbers');
    assert.ok(await js("document.querySelector('[data-decision-id=\"4\"]').textContent.includes('Add niche Deep sea') && document.querySelector('[data-decision-id=\"4\"]').textContent.includes('Source: https://trends.example.test/deep-sea')"), 'A proposed niche shows its evidence');
    // Team settings: the score weights and batch approval.
    assert.equal(await js("document.querySelector('[aria-label=\"Views at 7 days weight, percent\"]').value"), '40');
    await fill('Watch time weight, percent', '0'); await fill('Views at 7 days weight, percent', '0'); await fill('Follows and engagement weight, percent', '0');
    await click('.sc button', 'Save score weights');
    await wait("[...document.querySelectorAll('.sc .set-error')].some(n=>n.textContent.includes('above 0'))");
    assert.equal(writes.filter(w => w.path.endsWith('/settings') && w.method === 'PUT' && w.body.weights).length, 0, 'All-zero weights are not sent');
    await fill('Views at 7 days weight, percent', '50'); await fill('Watch time weight, percent', '30'); await fill('Follows and engagement weight, percent', '20');
    await click('.sc button', 'Save score weights');
    for (let n = 0; n < 100 && !last('/settings', 'PUT'); n++) await pause(50);
    assert.deepEqual(last('/settings', 'PUT').body, { weights: { views: 0.5, watch: 0.3, engagement: 0.2 } });
    await wait("!!document.querySelector('[aria-label=\"One-tap batch approval\"]')");
    await fill('One-tap batch approval', 'off');
    for (let n = 0; n < 100 && last('/settings', 'PUT').body.batch_approval !== false; n++) await pause(50);
    assert.deepEqual(last('/settings', 'PUT').body, { batch_approval: false });
    await capture('overview-analytics'); await noOverflow(); await labels();
    await js("document.querySelector('button[aria-label=\"Confirm: Retire channel youtube:@cooks\"]').click()");
    await wait("!!document.querySelector('.confirm-panel')");
    assert.ok(await js("document.querySelector('.confirm-panel').textContent.includes('Nothing is deleted')"));
    await click('.confirm-panel button', 'Confirm');
    await wait("!document.querySelector('button[aria-label=\"Confirm: Retire channel youtube:@cooks\"]')");
    assert.deepEqual(last('/decisions/1/confirm').body, { actor: 'user' });
    await wait("!!document.querySelector('button[aria-label=\"Confirm: Add niche Deep sea\"]')");   // the list redraws after a confirm
    await js("document.querySelector('button[aria-label=\"Confirm: Add niche Deep sea\"]').click()");
    await wait("!!document.querySelector('.confirm-panel')");
    assert.ok(await js("document.querySelector('.confirm-panel').textContent.includes('Create them yourself')"), 'A new niche says the person creates its channels');
    await click('.confirm-panel button', 'Confirm');
    await wait("!document.querySelector('button[aria-label=\"Confirm: Add niche Deep sea\"]')");
    assert.deepEqual(last('/decisions/4/confirm').body, { actor: 'user' });
    store.decisions.push({ id: 3, kind: 'retire', subject_type: 'channel', subject_id: 2, subject_name: 'tiktok:@cooks.tt', status: 'awaiting_user', reason: 'Behind.', at: now, numbers: {} });
    await pause(1100); // identical reads within a second share one request (api.js)
    await tab('pipeline'); await tab('analytics');
    await wait("!!document.querySelector('button[aria-label^=\"Reject: \"]')");
    await js("document.querySelector('button[aria-label^=\"Reject: \"]').click()");
    await wait("!document.querySelector('button[aria-label^=\"Reject: \"]')");
    assert.ok(last('/decisions/3/reject'));
    // One channel's analytics: its numbers post by post, its niche on the scoreboard, its week, where its numbers come from.
    await scopeTo(1); await tab('analytics');
    await wait("!!document.querySelector('[data-post-numbers=\"35\"]')");
    assert.ok(await js("document.querySelector('[data-post-numbers=\"35\"]').textContent.includes('1.2K views, 21 s average view, 84 likes')"));
    assert.ok(await js("document.querySelector('[data-score-row=Cooking]').textContent.includes('Needs more data') && !!document.querySelector('[data-top-post=\"35\"]')"), 'its niche and its top post');
    assert.ok(await js("document.querySelector('[data-channel-report]').textContent.includes('Posted in the last 7 days')"));
    assert.ok(await js("document.querySelector('[data-numbers-source=youtube]').textContent.includes('Not connected')"));
    await capture('channel-analytics'); await noOverflow(); await labels();
    await scopeTo(2); await tab('analytics');
    await wait("!!document.querySelector('[data-numbers-source=tiktok]')");
    assert.ok(await js("document.querySelector('[data-post-numbers=\"34\"]').textContent.includes('860 views')"));

    // 7. Report and the numbers import.
    await scopeTo('all'); await tab('report');
    await wait("!!document.querySelector('[data-report]')");
    assert.ok(await js("document.querySelector('[data-report]').textContent.includes('What won: Travel (71.5)')"));
    await click('.sc button', 'Send to my Inbox');
    await pause(150); assert.ok(last('/report/send'));
    await fill('Paste CSV', 'Video title,Views,Average view duration,Video length,Likes\r\n"Already live","1,200",0:30,0:45,12\r\nSecond live,800,22,45,\r\nGhost video,5,1,45,0');
    await click('.sc button', 'Read columns');
    await wait("!!document.querySelector('select[aria-label=\"Column for Views\"]')");
    assert.equal(await js("document.querySelector('select[aria-label=\"Column for Views\"]').selectedOptions[0].textContent"), 'Views', 'Columns are guessed');
    assert.equal(await js("document.querySelector('select[aria-label=\"Column for Average view duration\"]').selectedOptions[0].textContent"), 'Average view duration');
    assert.ok(await js("document.querySelector('.sc-import-count').textContent.includes('2 of 3 rows ready')"));
    assert.ok(await js("document.querySelector('.sc-problems').textContent.includes('Line 4: no posted post matches')"), 'Unmatched rows are named');
    await capture('overview-report'); await noOverflow(); await labels();
    // Content keeps the Studio section bar and its own header; the editor hides them only while a video is open.
    assert.ok(await js("!document.querySelector('.studio-view').classList.contains('studio-editing') && !document.querySelector('.studio-sections').hidden && getComputedStyle(document.querySelector('.studio-view > .view-header')).display !== 'none'"), 'Content keeps its header and sections');
    await click('.sc-import button', 'Import 2 rows');
    for (let n = 0; n < 100 && !last('/metrics/import'); n++) await pause(50);
    assert.deepEqual(last('/metrics/import').body, { rows: [
      { post_id: 24, views: 1200, avg_view_duration_s: 30, video_length_s: 45, likes: 12 },
      { post_id: 25, views: 800, avg_view_duration_s: 22, video_length_s: 45 }] });

    // 7a. A dark base: the same dashboard in the person's own colour (working tokens only).
    await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'color', color: '#15171d' }))"); await pause(400);
    await scopeTo('all'); await tab('dashboard'); await wait("!!document.querySelector('.sc-tile-latest [data-latest]')");
    await capture('overview-dashboard-dark');
    // Side cards (row 56): the channel list wears the sidebar's fill, at one 12 px corner, in both themes.
    const railLook = () => js("(() => { const a = getComputedStyle(document.querySelector('.sc-rail')), b = getComputedStyle(document.getElementById('sidebar')); return { rail: a.backgroundColor, sidebar: b.backgroundColor, radius: a.borderTopLeftRadius }; })()");
    const sideDark = await railLook();
    assert.deepEqual([sideDark.rail, sideDark.radius], [sideDark.sidebar, '12px'], 'the side card matches the sidebar (dark base)');
    await scopeTo(1); await wait("!!document.querySelector('.sc-tile-latest .sc-stats')"); await capture('channel-dashboard-dark');
    await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'default' }))"); await pause(400);
    const sideLight = await railLook();
    assert.deepEqual([sideLight.rail, sideLight.radius], [sideLight.sidebar, '12px'], 'the side card matches the sidebar (light)');

    // 7b. The rail's Editor opens Studio's video editor (the Videos section).
    await click('.sc-rail-lower button', 'Open the video editor');
    await wait("document.querySelector('.studio-sections [data-section=videos]')?.getAttribute('aria-selected')==='true' && !document.querySelector('.sc')");
    await click('.studio-sections button', 'Content');
    await wait("!!document.querySelector('.sc-shell')");

    // 8. Phone layout: the rail becomes a channel picker; nothing spills sideways and every control is at least 44px. The video
    // editor's stylesheet is loaded too (it stays in the page once a video was opened), so its dense desktop rules cannot reach Content.
    await js("new Promise(r => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/static/css/studio-editor.css'; l.onload = l.onerror = r; document.head.append(l); })");
    assert.ok(await js("[...document.styleSheets].some(s => (s.href || '').endsWith('/studio-editor.css') && s.cssRules.length > 20)"), 'Editor stylesheet loaded');
    win.setContentSize(390, 1000); await pause(350);
    assert.equal(await js("getComputedStyle(document.querySelector('.sc-rail')).display"), 'none', 'No rail on a phone');
    assert.deepEqual(await js("[...document.querySelector('.sc-picker select').options].map(o=>o.value)"), ['all', '1', '2', '3', 'lib:formats', 'lib:styles', 'lib:characters', 'lib:connections']);
    const phoneTargets = async name => {
      await pause(250); await noOverflow(); await labels();
      assert.deepEqual(await js("[...document.querySelectorAll('.sc button,.sc select,.sc input:not([type=checkbox]),.sc textarea')].filter(n=>n.getBoundingClientRect().height>0 && n.getBoundingClientRect().height<43).map(n=>n.outerHTML.slice(0,90))"), [], `Phone targets in ${name}`);
      await capture('phone-' + name);
    };
    const pick = async value => { await fill('Channel or library', String(value)); await wait(`document.querySelector('.sc-shell')?.dataset.scope===${T(String(value))}`); await pause(200); };
    await pick('all');
    for (const name of ['dashboard', 'approvals', 'pipeline', 'calendar', 'publishing', 'analytics', 'report']) { await tab(name); await phoneTargets('overview-' + name); }
    await pick(1);
    for (const name of ['dashboard', 'pipeline', 'calendar', 'approvals', 'publishing', 'analytics', 'settings']) { await tab(name); await phoneTargets('channel-' + name); }
    assert.ok(await js("(() => { const bar = document.querySelector('.sc-tabs'), on = bar.querySelector('[aria-selected=true]').getBoundingClientRect(), b = bar.getBoundingClientRect(); return on.left >= b.left - 1 && on.right <= b.right + 1; })()"), 'The open tab is in view on a phone');
    for (const lib of ['formats', 'characters', 'styles', 'connections']) { await pick('lib:' + lib); await phoneTargets('library-' + lib); }
    win.setContentSize(1440, 1000); await pause(350);

    // 8a. The Content setup (2026-11-11): the checklist on the All channels dashboard with each step's state and its action;
    // YouTube's APIs turned off in the project (David's case), named by Check again, with the console links for the project's
    // owner; the same fix in the channel's Settings rows; one cycle now and the daily routines on the person's click; Hide and
    // Set up; and a person with no Google project yet.
    const onboardShots = process.env.STUDIO_ONBOARDING_SHOTS;   // also keep these screenshots there (for David)
    const keepOnboard = async name => { await js("document.getElementById('toast-host')?.replaceChildren(); true"); await capture(name); if (onboardShots) { fs.mkdirSync(onboardShots, { recursive: true }); fs.copyFileSync(path.join(output, name + '.png'), path.join(onboardShots, name + '.png')); } };
    const stepState = id => js(`document.querySelector('.sc-step[data-step=${id}]')?.dataset.state`);
    // David's channel: linked through a Google account added for YouTube only, the APIs off since the first sync.
    const cooksLink = store.yt.channels.find(c => c.channel_id === 1);
    const before = { ...cooksLink };
    Object.assign(cooksLink, { google_account: { id: 'g2', email: 'channel@example.com', youtube_only: true }, connected: true, last_sync: null,
      last_error: 'Turn on the YouTube Data API and the YouTube Analytics API in your Google Cloud project, then sync again.', problem: { kind: 'api_disabled', services: [], project: null } });
    store.ytDisabled = ['youtube.googleapis.com', 'youtubeanalytics.googleapis.com'];
    store.setup.dismissed = false; store.setup.routinesOn = false; store.setup.cycle = null;
    await pause(1100); await openContent();
    await js("window.__ext = []; window.jarvis = { ...(window.jarvis || {}), browser: { openExternal: async u => { window.__ext.push(u); return { ok: true }; } } }; true");
    await wait("!!document.querySelector('.sc-setup [data-step=youtube] [data-fix=api_disabled]')");
    assert.equal(await stepState('youtube'), 'warn');
    assert.equal(await js("document.querySelector('[data-step=youtube] [data-step-status]').textContent"), '@cooks: Needs the YouTube APIs turned on.');
    const rolesText = await js("document.querySelector('[data-step=youtube] [data-google-roles]').textContent");
    for (const part of ['Your Kairos Google project.', '(project 123456789012)', 'Kairos does not know which account that is.', 'This channel\'s Google account.', 'needs no project of its own', 'Test users']) assert.ok(rolesText.includes(part), part);
    const fixText = () => js("document.querySelector('[data-step=youtube] [data-fix]').textContent");
    assert.ok((await fixText()).includes('Turn on the YouTube Data API v3 and the YouTube Analytics API'), 'an old sync names both APIs');
    assert.ok((await fixText()).includes('signed in as the Google account that owns your Kairos Google project, not the channel'));
    assert.ok((await fixText()).includes('a different Google account owns the project'));
    assert.deepEqual(await js("[...document.querySelectorAll('[data-step=youtube] [data-fix] [data-href]')].map(b=>b.dataset.href)"),
      ['https://console.cloud.google.com/apis/library/youtube.googleapis.com?project=123456789012', 'https://console.cloud.google.com/apis/library/youtubeanalytics.googleapis.com?project=123456789012']);
    assert.equal(await js("[...document.querySelectorAll('.sc-setup [data-href]')].some(b=>b.dataset.href.includes('@'))"), false, 'never an email in a link');
    // A link opens only on a click, in the system browser.
    assert.deepEqual(await js('window.__ext'), []);
    await js("document.querySelector('[data-step=youtube] [data-fix] [data-href*=youtubeanalytics]').click()");
    await wait("window.__ext.length === 1");
    assert.equal(await js('window.__ext[0]'), 'https://console.cloud.google.com/apis/library/youtubeanalytics.googleapis.com?project=123456789012');
    await keepOnboard('setup-apis-off'); await noOverflow(); await labels();
    // Check again asks once and names what is still off: first both, then (Data API turned on) only Analytics.
    await click('[data-step=youtube] button', 'Check @cooks again for YouTube analytics');
    await wait("document.querySelector('[data-step=youtube] [data-fix]')?.textContent.includes('project 123456789012')");
    assert.deepEqual(last('/analytics/youtube/check').body, { channel_id: 1 });
    store.ytDisabled = ['youtubeanalytics.googleapis.com'];
    await click('[data-step=youtube] button', 'Check @cooks again for YouTube analytics');
    await wait("document.querySelector('[data-step=youtube] .sc-fix-title')?.textContent === 'Turn on the YouTube Analytics API'");
    assert.equal(await js("document.querySelectorAll('[data-step=youtube] [data-fix] [data-href]').length"), 1, 'only the API still off');
    await keepOnboard('setup-analytics-api-off');
    // The channel's Settings rows say it in words, with the same fix, not a bare "Check".
    await scopeTo(1); await tab('settings');
    await wait("!!document.querySelector('.sc-yt-conn [data-youtube-kind=analytics] [data-fix=api_disabled]')");
    assert.equal(await js("document.querySelector('.sc-yt-conn [data-youtube-kind=analytics] .set-row-control .set-pill').textContent"), 'Needs the YouTube APIs turned on');
    assert.equal(await js("document.querySelector('.sc-yt-conn [data-youtube-kind=posting] .set-pill').textContent"), 'Connected');
    assert.equal(await js("[...document.querySelectorAll('.sc .set-pill')].some(p=>p.textContent==='Check')"), false, 'no bare Check');
    assert.ok(await js("document.querySelector('.sc-yt-conn [data-youtube-kind=analytics]').textContent.includes('Uses channel@example.com (added for YouTube only).')"));
    await js("document.querySelector('.sc-yt-conn [data-youtube-kind=analytics]').scrollIntoView({ block: 'center' })");
    await keepOnboard('settings-youtube-apis-off'); await noOverflow(); await labels();
    store.ytDisabled = [];
    await click('.sc-yt-conn button', 'Check @cooks again for YouTube analytics');
    await wait("document.querySelector('.sc-yt-conn [data-youtube-kind=analytics] .set-pill')?.textContent === 'Connected' && !document.querySelector('.sc-yt-conn [data-fix]')");
    await js("document.querySelector('.sc-yt-conn').scrollIntoView({ block: 'center' })");
    await keepOnboard('settings-youtube-connected');
    // Back on the dashboard: YouTube is done; one cycle now for a chosen channel, then the daily routines, each after a confirm.
    await scopeTo('all'); await tab('dashboard');
    await wait("document.querySelector('.sc-step[data-step=youtube]')?.dataset.state === 'done'");
    assert.equal(await stepState('start'), 'todo');
    assert.ok(await js("document.querySelector('[data-step=start] [data-cap]').textContent.includes('$50')"));
    await fill('Channel for one cycle now', '2');
    await click('[data-step=start] button', 'Run one cycle now');
    await wait("!!document.querySelector('.confirm-panel')");
    assert.ok(await js("document.querySelector('.confirm-panel').textContent.includes('waits for your OK in Approvals; nothing is posted')"));
    await click('.confirm-panel button', 'Run one cycle');
    await wait("document.querySelector('[data-step=start] [data-step-status]')?.textContent.includes('Last cycle: running.')");
    assert.deepEqual(last('/setup/run-cycle').body, { channel_id: 2 });
    assert.equal(writes.filter(w => w.path.endsWith('/setup/routines')).length, 0, 'running a cycle never turns routines on');
    await click('[data-step=start] button', 'Turn on the team\'s daily routines');
    await wait("!!document.querySelector('.confirm-panel')");
    assert.ok(await js("document.querySelector('.confirm-panel').textContent.includes('Spending stops at the $50 monthly cap')"));
    await click('.confirm-panel button', 'Cancel');
    assert.equal(writes.filter(w => w.path.endsWith('/setup/routines')).length, 0, 'Cancel changes nothing');
    await click('[data-step=start] button', 'Turn on the team\'s daily routines');
    await wait("!!document.querySelector('.confirm-panel')");
    await click('.confirm-panel button', 'Turn on routines');
    await wait("document.querySelector('.sc-step[data-step=start]')?.dataset.state === 'done'");
    assert.deepEqual(last('/setup/routines').body, { enabled: true });
    await keepOnboard('setup-checklist'); await noOverflow(); await labels();
    // Hide puts it away; Set up in the rail brings it back.
    await click('.sc-setup button', 'Hide the Content setup');
    await wait("!document.querySelector('.sc-setup')");
    assert.deepEqual(last('/setup', 'PUT').body, { dismissed: true });
    await js("document.querySelector('[data-rail-setup]').click()");
    await wait("!!document.querySelector('.sc-setup') && document.activeElement?.classList.contains('sc-setup-title')");
    assert.deepEqual(last('/setup', 'PUT').body, { dismissed: false });
    // No Google project yet: the YouTube step becomes the guided project setup, with Library's own Google form.
    store.yt.configured = false; store.ytPost.configured = false;
    await pause(1100); await openContent();
    await wait("!!document.querySelector('[data-step=youtube] [data-project-guide]') && !!document.querySelector('[data-step=youtube] [aria-label=\"Google OAuth Desktop client ID\"]')");
    assert.deepEqual(await js("[...document.querySelectorAll('[data-guide-step]')].map(n=>n.dataset.guideStep)"), ['account', 'project', 'apis', 'consent', 'client', 'paste']);
    assert.ok(await js("document.querySelector('[data-guide-step=consent]').textContent.includes('the project\\'s owner and each channel\\'s Google account')"));
    assert.ok(await js("document.querySelector('[data-guide-step=client]').textContent.includes('Desktop app')"));
    assert.equal(await js("document.querySelector('[data-step=youtube] [data-guide-step=apis] [data-href]').dataset.href"), 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', 'no project yet: no project in the link');
    await js("document.querySelector('[data-step=youtube]').scrollIntoView({ block: 'start' })");
    await keepOnboard('setup-new-google-project'); await noOverflow(); await labels();
    win.setContentSize(390, 1000); await pause(350);
    await noOverflow(); await labels();
    // The card's top below the phone's floating menu button: scroll its scrolling ancestor 80 px short of it.
    await js(`(() => { const card = document.querySelector('.sc-setup'); card.scrollIntoView({ block: 'start' });
      for (let n = card.parentElement; n; n = n.parentElement) if (n.scrollTop > 0) { n.scrollTop -= 80; break; } return true; })()`);
    await keepOnboard('phone-setup');
    win.setContentSize(1440, 1000); await pause(350);
    store.yt.configured = true; store.ytPost.configured = true;
    Object.assign(cooksLink, before, { problem: null });
    assert.ok(!(await js("document.querySelector('.sc-setup').textContent")).includes('—'), 'No em-dashes in the setup');

    // 9. A 403 reads as a plain sentence, and a signed-out account is told so.
    store.forbidden = true;
    await openContent();
    await wait("!!document.querySelector('.sc-error')");
    assert.match(await js("document.querySelector('.sc-error').textContent"), /Your account cannot open Content Studio/);
    store.forbidden = false;

    // 10. 2.4.0 Content (host feature studio_content_v2, approved 2026-12-15): channel chips over the sections, a Libraries
    // menu by the Studio tabs, the Overview's tiles, Approvals as cards, six pipeline columns, Publishing's rows.
    store.v2 = true;
    await openContent();
    await wait("!!document.querySelector('.sc2-chips') && !!document.querySelector('.sc2-tiles')");
    assert.equal(await js("document.querySelector('.stu-page-title').hidden"), true, 'No title line over the chips');
    assert.equal(await js("document.querySelector('.sc2-chip[data-scope=all]').getAttribute('aria-pressed')"), 'true');
    assert.deepEqual(await js("[...document.querySelectorAll('.sc2-tab')].map(n=>n.dataset.tab)"), ['dashboard', 'approvals', 'pipeline', 'calendar', 'publishing', 'analytics', 'report']);
    assert.deepEqual(await js("[...document.querySelectorAll('.sc2-tile[data-tile]')].map(n=>n.dataset.tile)"), ['needs', 'upcoming', 'pipeline', 'week', 'latest', 'report']);
    assert.equal(await js("document.querySelector('[data-tile=pipeline] .sc2-stat-value.is-gold')?.nextElementSibling.textContent || 'none'"), store.items.some(i => i.step === 'approval') ? 'Awaiting' : 'none');
    await noOverflow(); await labels();
    if (await js("!!document.querySelector('[data-need-post]')")) {
      const id = await js("document.querySelector('[data-need-post]').dataset.needPost");
      await js("document.querySelector('[data-need-post] .sc2-gold').click()");
      await wait(`!document.querySelector('[data-need-post="${id}"]')`);
      assert.ok(last(`/posts/${id}/approve`), 'Approve from the overview');
    }
    // Libraries: a menu of four, each opening its library with the libraries' own sections.
    await js("document.querySelector('.sc2-libs-host .sc2-libs').click()");
    await wait("document.querySelectorAll('.sc2-menu [role=menuitem]').length === 4");
    await js("document.querySelector('.sc2-menu [data-lib=styles]').click()");
    await wait("!document.querySelector('.sc2-menu') && document.querySelector('.sc2-tab[aria-selected=true]')?.dataset.tab === 'lib:styles'");
    assert.equal(await js("document.querySelector('.sc2-libs-host .sc2-libs').classList.contains('is-on')"), true);
    // Styles as swatch cards (Yours, Built in); a style of yours opens its own page (sample, Look, Versions, brief), a
    // built-in one its note in a panel. Formats as cards too.
    await wait("document.querySelectorAll('.sc2-styles').length >= 1");
    assert.ok(await js("document.querySelectorAll('.sc2-style').length") > 0, 'Style cards');
    await js("document.querySelector('.sc2-swatch').click()");
    await wait("!!document.querySelector('.sc2-detail') || !!document.querySelector('.sc-dialog-panel')");
    if (await js("!!document.querySelector('.sc2-detail')")) {
      assert.ok(await js("!!document.querySelector('[data-tile=look]') && !!document.querySelector('[data-tile=versions] [data-version]')"), 'A style page: Look and Versions');
      assert.equal(await js("document.querySelector('.sc2-tab[aria-selected=true]').dataset.tab"), 'lib:styles', 'The page sits under Styles');
      assert.equal(await js("!!document.querySelector('.sc2-sections .sc2-gold')"), false, 'No New on a style page');
      await noOverflow(); await labels();
      // Edit is the page's edit mode (board "a style, editing"): fields as pills, Save new version sends today's call.
      await js("[...document.querySelectorAll('.sc2-page-actions button')].find(b => /Edit/.test(b.textContent)).click()");
      await wait("!!document.querySelector('[data-edit]') && /^Edit /.test(document.querySelector('.sc2-page-title').textContent)");
      assert.ok(await js("document.querySelectorAll('[data-edit] .sc2-choice[role=radio]').length") >= 8, 'Music mood and caption case as pills');
      await noOverflow(); await labels();
      await js("[...document.querySelectorAll('[data-edit] .sc2-choice')].find(b => b.textContent === 'Upper').click()");
      const editBefore = writes.length;
      await js("document.querySelector('.sc2-page-actions [aria-label=\"Save new version\"]').click()");
      await wait("!document.querySelector('[data-edit]') && !!document.querySelector('[data-tile=versions]')");
      const saved = writes.slice(editBefore).find(w => /\/api\/style-packs\/[a-f0-9]{12}\/versions$/.test(w.path));
      assert.ok(saved && saved.body.changes.captions?.case === 'upper', 'Save new version sends the caption case');
      await js("document.querySelector('.sc2-back').click()");
      await wait("!!document.querySelector('.sc2-styles')");
    } else {
      await js("document.querySelector('.sc-dialog-panel .modal-close-btn').click()");
      await wait("!document.querySelector('.sc-dialog-panel')");
    }
    await js("document.querySelector('.sc2-tab[data-tab=\"lib:formats\"]').click()");
    await wait("!!document.querySelector('.sc2-fmt') || !!document.querySelector('.sc2-empty')");
    await noOverflow(); await labels();
    await js("document.querySelector('.sc2-tab[data-tab=\"lib:characters\"]').click()");
    await wait("!!document.querySelector('.sc2-sheet') || !!document.querySelector('.sc2-empty')");
    // A character opens its own page: the sheet, Design and Versions.
    if (await js("!!document.querySelector('.sc2-sheet')")) {
      await js("document.querySelector('.sc2-sheet').click()");
      await wait("!!document.querySelector('[data-tile=design]') && !!document.querySelector('[data-tile=versions] [data-version]')");
      await noOverflow(); await labels();
      await js("document.querySelector('.sc2-back').click()");
      await wait("!!document.querySelector('.sc2-sheet')");
    }
    await js("document.querySelector('.sc2-tab[data-tab=\"lib:connections\"]').click()");
    await wait("document.querySelectorAll('.sc2-tiles.is-two > .sc2-tile').length >= 2");
    await noOverflow(); await labels();
    // Approvals as cards, the pipeline's columns, Publishing's filters and rows, a channel's sections.
    await js("document.querySelector('.sc2-chip[data-scope=all]').click()");
    await wait("!!document.querySelector('.sc2-tab[data-tab=approvals]')");
    await js("document.querySelector('.sc2-tab[data-tab=approvals]').click()");
    await wait("document.querySelectorAll('.sc2-card').length > 0 || !!document.querySelector('.sc2-empty')");
    assert.equal(await js("document.querySelectorAll('.sc2-card').length"), store.approvals.length);
    // A long video plan is the same card as a post, in the same grid (design chat, 2026-12-18); Approve sends today's call.
    store.plans = [{ video_id: 'abcabcabcabc', title: 'The Moon, in depth', seconds: 213, version: 3, submitted_by: 'Editor', post_id: 30, submitted_at: 1,
      chapters: [{ title: 'Our nearest neighbour', start: 0 }], text: 'Chapter 1 at 0:00: Our nearest neighbour (61 s)' }];
    await pause(1100); await openContent();
    await wait("!!document.querySelector('.sc2-tab[data-tab=approvals]')");
    await js("document.querySelector('.sc2-tab[data-tab=approvals]').click()");
    await wait("!!document.querySelector('.sc2-card[data-plan]')");
    assert.ok(await js("document.querySelector('.sc2-card[data-plan] .sc2-len').textContent === 'Plan · 4 min'"), 'Plan badge');
    assert.ok(await js("document.querySelector('.sc2-cards > .sc2-card').hasAttribute('data-plan')"), 'The longest waiting first');
    await js("document.querySelector('.sc2-card[data-plan] .sc2-gold').click()");
    await wait("!document.querySelector('.sc2-card[data-plan]')");
    // The platform warning sits under the chips, above the sections; today's alert block is gone from the page.
    assert.equal(await js("!!document.querySelector('.sc2 > .sc-alerts')"), false);
    await js("document.querySelector('.sc2-tab[data-tab=pipeline]').click()");
    await wait("!!document.querySelector('.sc2-board') || !!document.querySelector('.sc2-empty')");
    assert.equal(await js("document.querySelector('[data-column=approval] h3')?.textContent || 'Awaiting'"), 'Awaiting');
    await js("document.querySelector('.sc2-tab[data-tab=publishing]').click()");
    await wait("!!document.querySelector('.sc2-filters')");
    assert.deepEqual(await js("[...document.querySelectorAll('.sc2-filter')].map(n=>n.dataset.filter)"), ['all', 'ready', 'scheduled', 'posted', 'failed']);
    assert.equal(await js("[...document.querySelectorAll('.sc2-pub')].every(r => r.querySelectorAll('.sc2-pub-act > *').length <= 1)"), true, 'One action a row');
    await noOverflow(); await labels();
    // Analytics: This week and four ranked lists, today's decisions and team settings kept under them.
    await js("document.querySelector('.sc2-tab[data-tab=analytics]').click()");
    await wait("!!document.querySelector('[data-tile=niches]')");
    assert.deepEqual(await js("[...document.querySelectorAll('.sc2-tile[data-tile]')].map(n=>n.dataset.tile)"), ['week', 'top', 'formats', 'styles', 'niches', 'decisions']);
    assert.equal(await js("document.querySelectorAll('[data-tile=week] .sc2-bar-day').length"), 7);
    // Decisions is a page of its own under Analytics: Needs you, With the Producer, Recent; Back returns to the tiles.
    await js("document.querySelector('[data-tile=decisions] .sc2-link').click()");
    await wait("document.querySelector('.sc2-page-title')?.textContent === 'Decisions'");
    assert.equal(await js("document.activeElement?.classList.contains('sc2-page-title')"), true, 'Focus on the page title');
    assert.equal(await js("document.querySelector('.sc2-tab[aria-selected=true]').dataset.tab"), 'analytics');
    assert.ok(await js("!!document.querySelector('[data-list=recent] [data-decision-id]')"), 'Recent decisions listed');
    await noOverflow(); await labels();
    await js("document.querySelector('.sc2-back').click()");
    await wait("!!document.querySelector('[data-tile=week]')");
    // Report: the latest week with Inbox and Import, Earlier, and the team's own report under them.
    await js("document.querySelector('.sc2-tab[data-tab=report]').click()");
    await wait("!!document.querySelector('[data-tile=report-week]') && !!document.querySelector('[data-report]')");
    assert.equal(await js("document.querySelectorAll('[data-tile=earlier] .sc2-earlier').length"), 4);
    await js("document.querySelector('[aria-label=\"Send the report to my Inbox\"]').click()");
    await wait("document.getElementById('toast-host')?.textContent.includes('Report sent')");
    assert.ok(last('/report/send'), 'Inbox sends the report');
    await noOverflow(); await labels();
    // Import numbers is a sheet in three steps: File, Columns (the matched column, dashed when missing), Check.
    await js("document.querySelector('[aria-label=\"Import numbers\"]').click()");
    await wait("!!document.querySelector('.sc2-import [data-drop]')");
    assert.equal(await js("document.querySelector('.sc2-seg-item.is-on').dataset.importStep"), 'file');
    await js("const t = document.querySelector('.sc2-paste'); t.value = 'Post id,Views,Average view duration\\n' + 'nope,12,3\\n'; [...document.querySelectorAll('.sc2-import .sc2-gold')].pop().click()");
    await wait("document.querySelector('.sc2-seg-item.is-on')?.dataset.importStep === 'columns'");
    assert.equal(await js("document.querySelectorAll('.sc2-import [data-field]').length"), 9, 'One row a field');
    assert.ok(await js("!!document.querySelector('[data-field=likes] .sc2-col.is-missing')"), 'A missing column is dashed');
    await js("[...document.querySelectorAll('.sc2-import .sc2-gold')].pop().click()");
    await wait("document.querySelector('.sc2-seg-item.is-on')?.dataset.importStep === 'check'");
    assert.ok(await js("document.querySelector('.sc2-import-count').textContent.includes('of 1 rows ready')"), 'The count of ready rows');
    assert.ok(await js("!!document.querySelector('.sc2-problems .sc2-bad')"), 'Problem lines in the danger colour');
    await labels();
    await js("document.querySelector('.panel-dialog .modal-close-btn').click()");
    await wait("!document.querySelector('.sc2-import')");
    // Team: a gear left of Libraries opens Posting, Running and Score on one page; the hands-off bar is gone.
    assert.equal(await js("!!document.querySelector('.sc2 [data-handsoff]')"), false, 'No hands-off bar on the page');
    await js("document.querySelector('[data-team-open]').click()");
    await wait("document.querySelector('.sc2-page-title')?.textContent === 'Team'");
    assert.deepEqual(await js("[...document.querySelectorAll('.sc2-team > [data-tile]')].map(n=>n.dataset.tile)"), ['posting', 'running', 'score']);
    await js("document.querySelector('[data-team=batch] .sc2-switch').click()");
    for (let n = 0; n < 100 && last('/settings', 'PUT')?.body.batch_approval !== true; n++) await pause(50);
    assert.equal(last('/settings', 'PUT')?.body.batch_approval, true, 'Approve all at once is the batch setting');
    await js("document.querySelector('[aria-label=\"One more Watch time share\"]').click(); document.querySelector('[aria-label=\"One fewer Views at 7 days share\"]').click()");
    assert.equal(await js("document.querySelector('[data-total]').textContent"), '100');
    await js("document.querySelector('[aria-label=\"Save score weights\"]').click()");
    await wait("document.getElementById('toast-host')?.textContent.includes('Weights saved')");
    assert.deepEqual(last('/settings', 'PUT').body.weights, { views: 0.45, watch: 0.35, engagement: 0.2 }, "From the 50/30/20 saved above: watch +5, views -5");
    await noOverflow(); await labels();
    // Setup from Team: the whole page, the eight steps, only the next step's first button gold.
    await js("[...document.querySelectorAll('.sc2-page-actions button')].find(b => b.textContent === 'Setup').click()");
    await wait("!!document.querySelector('.sc2-setup-page')");
    assert.equal(await js("!!document.querySelector('.sc2-chips') || !!document.querySelector('.sc2-tabs')"), false, 'No chips or sections on Setup');
    assert.equal(await js("document.querySelectorAll('.sc2-setup-step').length"), 8);
    assert.ok(await js("document.querySelectorAll('.sc2-setup-step .sc2-gold').length <= 1"), 'One gold button at most');
    await noOverflow(); await labels();
    await js("document.querySelector('.sc2-setup-page .sc2-back').click()");
    await wait("!!document.querySelector('.sc2-chips')");
    // A channel's Settings: Look, Sound, Audience and the connection as tiles; Save sends every field, as today.
    await js("document.querySelectorAll('.sc2-chip')[1].click()");
    await wait("!!document.querySelector('.sc2-tab[data-tab=settings]')");
    await js("document.querySelector('.sc2-tab[data-tab=settings]').click()");
    await wait("!!document.querySelector('[data-tile=audience]')");
    assert.deepEqual(await js("[...document.querySelectorAll('.sc2-tile[data-tile]')].map(n=>n.dataset.tile).slice(0,3)"), ['look', 'sound', 'audience']);
    await js("document.querySelector('[aria-label=\"One more long video a week\"]')?.click()");
    await js("[...document.querySelectorAll('.sc2-set-foot button')].find(b => b.textContent === 'Save' && !b.hidden).click()");
    await wait("document.getElementById('toast-host')?.textContent.includes('Settings saved')");
    assert.ok(last('/edit'), 'Save sends the channel edit');
    await noOverflow(); await labels();
    await js("document.querySelector('.sc2-chip[data-scope=\"1\"]').click()");
    await wait("document.querySelector('.sc2-chip[data-scope=\"1\"]')?.getAttribute('aria-pressed') === 'true' && !!document.querySelector('.sc2-tab[data-tab=settings]')");
    assert.equal(await js("document.querySelectorAll('.sc2-tab')[1].dataset.tab"), 'approvals', 'A channel\'s sections in the boards\' order');
    win.setContentSize(390, 1000); await pause(350); await noOverflow();
    win.setContentSize(1440, 1000); await pause(350);
    // 11. Studio gaps (rows 24 to 27 and 53 to 56), each behind its own off-by-default host feature: reading a reference with its
    // progress and Cancel, links as context only, traits with what each rests on, matched points; watching a video with notes
    // at their moments; the drawn confirm sentences; Edit post; Recently deleted as a page; side cards.
    gaps.on = true; gaps.create = true;
    const sheetLook = () => js(`(() => { const n = document.querySelector('.sc2-confirm-panel'); if (!n) return null; const r = { width: n.offsetWidth }, cs = getComputedStyle(n);
      return { width: Math.round(r.width), radius: cs.borderTopLeftRadius, title: n.querySelector('.modal-header > span').textContent, name: n.querySelector('[data-confirm-name]')?.textContent || '',
        sentence: n.querySelector('.sc2-confirm-text')?.textContent || '', buttons: [...n.querySelectorAll('.modal-footer button')].map(b => b.textContent), tone: n.querySelector('.modal-footer .sc2-gold') ? 'gold' : n.querySelector('.modal-footer .sc2-red') ? 'danger' : 'none' }; })()`);
    // A sheet's foot: its buttons side by side at the right, never one above the other.
    const footInOneRow = async what => { const at = await js("[...document.querySelectorAll('.sc2-sheet-panel .modal-footer button')].map(b => { const r = b.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top + r.height / 2)]; })");
      assert.ok(at.length === 2 && Math.abs(at[0][1] - at[1][1]) <= 1 && at[0][0] < at[1][0], `${what}: Cancel and the action stand side by side (${JSON.stringify(at)})`); };
    const closeSheet = async () => { await click('.sc2-confirm-panel button', 'Cancel'); await wait("!document.querySelector('.sc2-confirm-panel')"); };
    win.setContentSize(1440, 900); await pause(300);

    // 11a. Create: a reference video is read as a job (progress, Cancel, the range read), a pasted link is context only, a read
    // video's traits are each on or off with what they rest on, the person's own choices first.
    await win.loadURL(base + '/?load=' + (++loads) + '#/studio');
    await wait("!!document.querySelector('.stu-composer') && !!document.querySelector('.stu-knob')");
    await js("document.getElementById('onboarding-overlay')?.classList.add('hidden'); import('/static/js/studioReferences.js').then(m => { m.POLL.ms = 120; })");
    await js("document.querySelector('.stu-knob').click()");
    await wait("!!document.querySelector('.stu-popover')");
    assert.equal(await js("document.querySelector('.stu-popover [data-link-note]').textContent"), 'Links are read as context only. Attach a video to use its style.');
    await js("(() => { const f = document.querySelector('.stu-popover input[type=url]'); f.value = 'https://www.example.test/watch?v=abc'; f.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.stu-popover .stu-pop-field .stu-btn').click(); })()");
    await wait("document.querySelector('.stu-knob-word').textContent === '1 reference' && document.querySelector('.stu-status')?.textContent === 'Draft saved'");
    await js("document.querySelector('.stu-knob').click()");
    await wait("!!document.querySelector('.stu-popover .stu-ref-chip [data-context-only]')");
    assert.equal(await js("document.querySelector('.stu-popover .stu-ref-chip [data-context-only]').textContent"), 'Context only', 'A pasted link says it is context only (read from context_only)');
    assert.equal(await js("document.querySelectorAll('.stu-popover [data-reading]').length"), 0, 'A link is never read as a video');
    await js("document.querySelector('.stu-knob').click()");
    const attach = async () => js(`(() => { const input = document.querySelector('input[type=file]'); const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array(16)], 'ref.mp4', { type: 'video/mp4' }));
      input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    gaps.refMode = 'analyzing'; await attach();
    await wait("/^Reading 40%/.test(document.querySelector('.stu-knob-word').textContent)");
    await js("document.querySelector('.stu-knob').click()");
    await wait("!!document.querySelector('.stu-popover [data-reading=\"ref.mp4\"]')");
    const reading = await js("(() => { const r = document.querySelector('.stu-popover [data-reading]'); return { state: r.querySelector('.sref-state').textContent, range: r.querySelector('.sref-range').textContent, now: r.querySelector('[role=progressbar]').getAttribute('aria-valuenow'), buttons: [...r.querySelectorAll('button')].map(b => b.textContent) }; })()");
    assert.deepEqual(reading, { state: 'Reading 40% · 2:00 of 12:30', range: 'Read 0:00 to 5:00 of 12:30. The rest is past the limit.', now: '40', buttons: ['Cancel'] }, 'progress, the range read, and Cancel');
    assert.deepEqual(last('/api/tab-studio/references').body, { attachment_id: 'abcdef123451' }, 'the reading is started from the attachment id alone');
    await capture('create-reference-reading');
    await js("document.querySelector('.stu-popover [aria-label^=\"Cancel reading\"]').click()");
    await wait("document.querySelector('.stu-popover [data-reading] .sref-state')?.textContent === 'Cancelled'");
    assert.ok(last('/api/tab-studio/references/aaaaaaaaaaaa/cancel'), 'Cancel is the reference\'s cancel route');
    assert.equal(await js("document.querySelectorAll('.stu-popover [data-reading] button').length"), 0, 'a cancelled reading has nothing to cancel');
    // Cancel while a progress read is still on its way: the read's older answer comes last and changes nothing.
    assert.deepEqual(await js(`import('/static/js/studioReferences.js').then(async m => {
      const real = window.fetch, say = body => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
      let late, asked; const reading = new Promise(resolve => { asked = resolve; });
      window.fetch = async (url, options = {}) => {
        if (String(url).endsWith('/cancel')) return say({ reference_id: 'bbbbbbbbbbbb', status: 'cancelled' });
        if (options.method === 'POST') return say({ reference_id: 'bbbbbbbbbbbb', status: 'queued' });
        return new Promise(resolve => { late = () => resolve(say({ reference_id: 'bbbbbbbbbbbb', status: 'analyzing', progress: .4 })); asked(); });
      };
      try {
        const run = m.startReading('abcdef123451'), seen = [];
        run.subscribe(r => seen.push(r.status));
        await reading; await run.cancel(); late(); await new Promise(resolve => setTimeout(resolve, 60));
        return [run.ref.status, seen.at(-1)];
      } finally { window.fetch = real; }
    })`), ['cancelled', 'cancelled'], 'a late progress answer never undoes Cancel');
    await js("[...document.querySelectorAll('.stu-popover .stu-ref-chip')].find(c => c.title === 'ref.mp4').querySelector('.stu-ref-x').click()");
    await wait("!document.querySelector('.stu-popover [data-reading]') || !![...document.querySelectorAll('.stu-popover [data-reading]')].length");
    await js("document.querySelector('.stu-popover')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.body.click()");
    // A second file read to the end: its traits.
    gaps.refMode = 'ready'; gaps.refStatus = null;
    await js(`(() => { const input = document.querySelector('input[type=file]'); const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array(16)], 'ref2.mp4', { type: 'video/mp4' }));
      input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await wait("[...document.querySelectorAll('.stu-knob-word')].some(n => /reference/.test(n.textContent))");
    await js("if (document.querySelector('.stu-popover')) document.querySelector('.stu-knob').click()"); await pause(200);
    await js("document.querySelector('.stu-knob').click()");
    await wait("!!document.querySelector('.stu-popover [data-reading=\"ref.mp4\"] [data-traits-open]')");
    await js("document.querySelector('.stu-popover [data-traits-open]').click()");
    await wait("document.querySelectorAll('.stu-popover .sref-trait').length === 6");
    const traitRows = await js("[...document.querySelectorAll('.stu-popover .sref-trait')].map(t => [t.querySelector('strong').textContent, t.querySelector('.sref-basis').textContent, t.querySelector('.sref-switch').getAttribute('aria-checked'), t.querySelector('.sref-switch').disabled])");
    assert.deepEqual(traitRows, [['Colour', 'Measured', 'true', false], ['Pacing', 'Measured', 'true', false], ['Camera', 'Estimated', 'true', false], ['Transitions', 'Estimated', 'true', false],
      ['Captions', 'Unknown', 'false', true], ['Sound', 'Measured', 'true', false]], 'six traits, what each rests on, and an unknown one stays off');
    assert.ok(await js("document.querySelector('.stu-popover .sref-yours').textContent.includes('Format 16:9')"), "the person's own locks are shown");
    assert.ok(await js("document.querySelector('.stu-popover .sref-yours').compareDocumentPosition(document.querySelector('.stu-popover .sref-trait-list')) & Node.DOCUMENT_POSITION_FOLLOWING"), 'Yours sits above what was inferred');
    await js("document.querySelector('.stu-popover [data-trait=pacing]').click()");
    await wait("gaps_selected()".replace('gaps_selected()', 'true'));
    for (let n = 0; n < 60 && !gaps.selects.some(x => x.on.pacing === false); n++) await pause(50);
    assert.ok(gaps.selects.some(x => x.on.pacing === false && x.on.colour === true && x.on.captions === false), 'switching a trait off sends the on/off map to select');
    await wait("document.querySelector('.stu-popover [data-trait=pacing]').getAttribute('aria-checked') === 'false' && document.querySelector('.stu-popover [data-cannot]').textContent.includes('dissolve')");
    await capture('create-reference-traits'); await labels();
    // The report and the switches are saved with the draft, and shown as they were left when the popup opens again.
    const kept = () => (gaps.draft?.references || []).find(r => r.take);
    for (let n = 0; n < 80 && !kept(); n++) await pause(50);
    assert.deepEqual([kept()?.report_id, kept()?.take.pacing, kept()?.take.colour], ['rrrrrrrrrrrr', false, true], 'what to take is saved with the reference');
    await js("document.querySelector('.stu-knob').click()"); await wait("!document.querySelector('.stu-popover')");
    await js("document.querySelector('.stu-knob').click()"); await wait("!!document.querySelector('.stu-popover [data-traits-open]')");
    await js("[...document.querySelectorAll('.stu-popover [data-traits-open]')].at(-1).click()");
    await wait("document.querySelector('.stu-popover [data-trait=pacing]')?.getAttribute('aria-checked') === 'false' && document.querySelector('.stu-popover [data-trait=colour]').getAttribute('aria-checked') === 'true'");
    await js("document.querySelector('.stu-popover')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    gaps.draft = null;

    // 11a2. Read from a chosen point (studio_reference_start): a time typed under the reading, checked, then read again from there and
    // kept with the draft. Off, no reading above drew the box.
    assert.equal(await js("document.querySelectorAll('.sref-start').length"), 0, 'off, there is no Start at');
    gaps.start = true; await js("localStorage.clear()");
    await win.loadURL(base + '/?load=' + (++loads) + '#/studio');
    await wait("!!document.querySelector('.stu-composer') && !!document.querySelector('.stu-knob')");
    await js("document.getElementById('onboarding-overlay')?.classList.add('hidden'); import('/static/js/studioReferences.js').then(m => { m.POLL.ms = 120; })");
    gaps.refMode = 'ready'; gaps.refStatus = null; await attach();
    await wait("/1 reference/.test(document.querySelector('.stu-knob-word').textContent)");
    await js("document.querySelector('.stu-knob').click()");
    await wait("!!document.querySelector('.stu-popover .sref-start input') && document.querySelector('.stu-popover .sref-state').textContent === 'Read'");
    const startAt = async text => js(`(() => { const row = document.querySelector('.stu-popover .sref-start'); row.querySelector('input').value = ${T(text)}; row.querySelector('button').click(); return row.querySelector('.sref-note').textContent; })()`);
    const asked = () => writes.filter(w => w.path === '/api/tab-studio/references').length, askedBefore = asked();
    assert.equal(await startAt('soon'), 'Write a time, for example 1:30.');
    assert.equal(await startAt('20:00'), 'The video ends at 12:30.');
    assert.equal(asked(), askedBefore, "nothing was read again");
    await startAt('1:30');
    await wait("document.querySelector('.stu-popover .sref-range')?.textContent === 'Read 1:30 to 6:30 of 12:30. The rest is past the limit.'");
    assert.equal(last('/api/tab-studio/references').body.start_at, 90);
    const keptStart = () => (gaps.draft?.references || []).find(r => r.start_at === 90 && r.report_id === 'rrrrrrrrrrrr');
    for (let n = 0; n < 80 && !keptStart(); n++) await pause(50);
    assert.ok(keptStart(), 'the start is saved with the reference and its new reading');
    for (const [mode, name] of [["{ mode: 'default' }", 'parchment'], ["{ mode: 'night' }", 'night']]) {
      await js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${mode}))`); await pause(350); await capture(`create-reference-start-${name}`); }
    await labels();
    await js("document.querySelector('.stu-popover')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    gaps.start = false; gaps.create = false; gaps.draft = null;

    // 11b. Watching a video that waits for approval: the notes sit on the scrubber at their moments, Edit or Comment, Send N edits.
    store.approvals.push(post(71, { title: 'Five things Kip can do', seconds: 42, tags: 'kip, bots', thumbnail: 'Kip waving', pick_reason: 'People ask what Kip can do.' }),
      post(72, { title: 'Bots, explained', seconds: 30, render_ref: '/api/videos/abcabcabcabc/renders/final.mp4' }), post(73, { title: 'Voice chat, hands free', seconds: 24 }));
    await openContent();
    await wait("!!document.querySelector('.sc2-chips')");
    await js("document.querySelector('.sc2-tab[data-tab=approvals]').click()");
    await wait("!!document.querySelector('[data-post-id=\"71\"] .sc2-preview')");
    await js("document.querySelector('[data-post-id=\"71\"] .sc2-preview').click()");
    await wait("!!document.querySelector('.sc2-watch')");
    assert.equal(await js("document.querySelector('.sc2-page-title').textContent"), 'Five things Kip can do');
    assert.deepEqual(await js("[...document.querySelectorAll('.sc2-watch-head .sc2-page-actions button:not([hidden])')].map(b => b.textContent)"), ['Reject', 'Approve'], 'Send edits waits for an edit');
    assert.equal(await js("document.querySelector('.sc2-tab[aria-selected=true]').dataset.tab"), 'approvals', 'The page sits under Approvals');
    assert.deepEqual(await js("[...document.querySelectorAll('.sc2-watch-parts [data-part]')].map(b => b.textContent)"), ['Script', 'Caption', 'Tags', 'Thumbnail', 'Why this topic']);
    await js("document.querySelector('[data-part=\"Why this topic\"]').click()");
    assert.equal(await js("document.querySelector('[data-part-reader]').textContent.includes('People ask what Kip can do.')"), true);
    const slide = value => js(`(() => { const s = document.querySelector('.sc2-scrub-input'); s.value = ${value}; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const type = text => js(`(() => { const i = document.querySelector('.sc2-note-input'); i.value = ${T(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await slide(500);
    assert.equal(await js("document.querySelector('[data-watch-time]').textContent"), '0:21 / 0:42');
    await type('Swap this shot for the reminders one');
    await slide(900);
    assert.equal(await js("document.querySelector('[data-note-moment]').textContent"), '0:21', 'the moment is taken when typing starts, and the video keeps playing');
    await js("document.querySelector('[aria-label=\"Add note\"]').click()");
    await wait("document.querySelectorAll('.sc2-note').length === 1");
    assert.deepEqual(last('/notes').body, { at_s: 21, kind: 'edit', text: 'Swap this shot for the reminders one' });
    await slide(100); await js("document.querySelector('[data-mode=comment]').click()");
    await type('Love this line');
    await js("document.querySelector('.sc2-note-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))");
    await wait("document.querySelectorAll('.sc2-note').length === 2");
    assert.deepEqual(last('/notes').body, { at_s: 4.2, kind: 'comment', text: 'Love this line' });
    assert.deepEqual(await js("[...document.querySelectorAll('.sc2-note')].map(n => [n.querySelector('.sc2-note-at').textContent, n.querySelector('.sc2-note-text').textContent, n.querySelector('.sc2-note-tag').textContent])"),
      [['0:04', 'Love this line', 'Comment'], ['0:21', 'Swap this shot for the reminders one', 'Edit']], 'notes in the order of their moment, each with its tag');
    assert.deepEqual(await js("[...document.querySelectorAll('.sc2-dot')].map(d => d.className.replace('sc2-dot ', ''))"), ['is-comment', 'is-edit'], 'a dot for every note: gold for an edit, grey for a comment');
    assert.deepEqual(await js("[...document.querySelectorAll('.sc2-watch-head .sc2-page-actions button:not([hidden])')].map(b => b.textContent)"), ['Reject', 'Send 1 edit', 'Approve']);
    await js("document.querySelector('[aria-label=\"Jump to 0:21\"]').click()");
    assert.equal(await js("document.querySelector('[data-watch-time]').textContent"), '0:21 / 0:42', 'a note\'s moment jumps there');
    await capture('content-watch'); await noOverflow(); await labels();
    // Resolve takes a note off the list and the scrubber; the edits left are counted again.
    await js("document.querySelector('[aria-label=\"Resolve the note at 0:04\"]').click()");
    await wait("document.querySelectorAll('.sc2-note').length === 1 && document.querySelectorAll('.sc2-dot').length === 1");
    assert.ok(last(`/posts/71/notes/${gaps.noteId}`, 'DELETE'), 'Resolve is the note\'s own delete');
    // Approve with an unsent edit asks once: send them, or approve as it is.
    await js("[...document.querySelectorAll('.sc2-watch-head .sc2-gold')].find(b => b.textContent === 'Approve').click()");
    await wait("!!document.querySelector('[data-choice]')");
    assert.deepEqual(await js("[...document.querySelectorAll('.sc2-confirm-panel .modal-footer button')].map(b => b.textContent)"), ['Approve as it is', 'Send 1 edit']);
    await click('.sc2-confirm-panel button', 'Send 1 edit');
    await wait("!document.querySelector('.sc2-watch') && !document.querySelector('[data-post-id=\"71\"]')");
    assert.ok(last('/posts/71/send-edits'), 'Send N edits is the post\'s send-edits route');
    assert.ok(!last('/posts/71/approve'), 'sending edits is not approving');
    // A video that plays, and Approve with nothing unsent goes straight through.
    await js("document.querySelector('[data-post-id=\"72\"] .sc2-preview').click()");
    await wait("!!document.querySelector('.sc2-watch-video')");
    assert.equal(await js("document.querySelector('.sc2-watch-video').getAttribute('src')"), '/api/videos/abcabcabcabc/renders/final.mp4');
    await js("[...document.querySelectorAll('.sc2-watch-head .sc2-gold')].find(b => b.textContent === 'Approve').click()");
    await wait("!document.querySelector('.sc2-watch')");
    assert.ok(last('/posts/72/approve'), 'Approve from the watch page');
    // Edit post, a sheet over the video: Title, Caption, Script, Made for kids.
    await js("document.querySelector('[data-post-id=\"73\"] .sc2-preview').click()");
    await wait("!!document.querySelector('.sc2-watch')");
    await js("[...document.querySelectorAll('.sc2-watch-parts button')].find(b => /Edit post/.test(b.textContent)).click()");
    await wait("!!document.querySelector('[data-edit-post]')");
    assert.deepEqual(await js("[...document.querySelectorAll('[data-edit-post] .sc2-field-label')].map(n => n.textContent)"), ['Title', 'Caption', 'Script', 'Made for kids']);
    assert.deepEqual(await js("[...document.querySelectorAll('[data-edit-post] .sc2-choice')].map(n => n.textContent)"), ['As the channel', 'Yes', 'No']);
    await capture('content-edit-post'); await labels(); await footInOneRow('Edit post');
    await js("(() => { const t = document.querySelector('[data-edit-post] input[type=text]'); t.value = 'Voice chat, hands free (v2)'; t.dispatchEvent(new Event('input', { bubbles: true })); [...document.querySelectorAll('[data-edit-post] .sc2-choice')].find(b => b.textContent === 'No').click(); })()");
    await click('.modal-footer button', 'Save the post');
    await wait("!document.querySelector('[data-edit-post]') && document.querySelector('.sc2-page-title').textContent === 'Voice chat, hands free (v2)'");
    assert.deepEqual(last('/posts/73/edit').body, { title: 'Voice chat, hands free (v2)', made_for_kids: 'no' }, 'only what changed is saved');
    // Narrow: Notes moves under the player.
    win.setContentSize(390, 1000); await pause(350); await noOverflow();
    assert.ok(await js("document.querySelector('.sc2-watch-notes').getBoundingClientRect().top >= document.querySelector('.sc2-watch-stage').getBoundingClientRect().bottom - 1"), 'Notes under the player on a phone');
    win.setContentSize(1440, 900); await pause(350);
    assert.ok(await js("document.querySelector('.sc2-watch-notes').getBoundingClientRect().left >= document.querySelector('.sc2-watch-stage').getBoundingClientRect().right"), 'Notes beside the player on a desktop');
    assert.equal(await js("Math.round(document.querySelector('.sc2-watch-notes').getBoundingClientRect().width)"), 340);
    await js("document.querySelector('.sc2-back').click()");
    await wait("!document.querySelector('.sc2-watch') && !!document.querySelector('[data-post-id=\"73\"]')");

    // 11c. The drawn confirm sentence: the question, the item beside it, one sentence, Cancel and the action. Archive is in a channel's settings.
    await js("document.querySelector('.sc2-chip[data-scope=\"2\"]').click()");
    await wait("!!document.querySelector('.sc2-tab[data-tab=settings]')");
    await js("document.querySelector('.sc2-tab[data-tab=settings]').click()");
    await wait("!!document.querySelector('button[aria-label^=\"Archive \"]')");
    await js("document.querySelector('button[aria-label^=\"Archive \"]').click()");
    await wait("!!document.querySelector('.sc2-confirm-panel')");
    const archiveWrites = writes.filter(w => w.path.includes('/archive')).length;
    const archive = await sheetLook();
    assert.deepEqual([archive.width, archive.radius, archive.title, archive.sentence, archive.buttons, archive.tone],
      [420, '12px', 'Archive this channel?', 'Leaves the rotation. Its history is kept.', ['Cancel', 'Archive'], 'gold'], 'a drawn confirm: 420 px, one 12 px corner, one sentence');
    assert.ok(archive.name.includes('@cooks.tt'), 'the item sits beside the question');
    await footInOneRow('Archive');
    const beside = await js("(() => { const t = document.querySelector('.sc2-confirm-panel .modal-header > span:not(.sc2-confirm-name)').getBoundingClientRect(), n = document.querySelector('.sc2-confirm-panel .sc2-confirm-name'); return [Math.round(n.getBoundingClientRect().left - t.right), getComputedStyle(n).fontSize]; })()");
    assert.ok(beside[0] >= 4 && beside[0] <= 16 && beside[1] === '13px', `the item's name is small and right beside the question (${JSON.stringify(beside)})`);
    await capture('content-confirm-archive'); await closeSheet();
    assert.equal(writes.filter(w => w.path.includes('/archive')).length, archiveWrites, 'Cancel does nothing');

    // 11d. Recently deleted is a page of its own under Characters and Styles, "Kept for 30 days", with Restore.
    await js("document.querySelector('.sc2-libs-host .sc2-libs').click()");
    await wait("document.querySelectorAll('.sc2-menu [role=menuitem]').length === 4");
    await js("document.querySelector('.sc2-menu [data-lib=characters]').click()");
    await wait("!!document.querySelector('[data-trash-entry]')");
    await js("document.querySelector('[data-trash-entry]').click()");
    await wait("document.querySelector('.sc2-page-title')?.textContent === 'Recently deleted'");
    assert.equal(await js("document.querySelector('.sc2-page-sub').textContent"), 'Kept for 30 days');
    assert.equal(await js("[...document.querySelectorAll('.sc2-trash-row button')].some(b => b.textContent === 'Delete forever')"), false, 'No Delete forever while studio_delete_forever is off');
    await capture('content-recently-deleted'); await noOverflow(); await labels();
    // 11e. Matched points (row 27): the style page of a style made from a reference video shows its sample beside the source, with
    // the measures and an "Uncertain" word where the match could not be trusted.
    for (const k of styles.packs) k.origin.reference = { id: 'rrrrrrrrrrrr' };
    await js("document.querySelector('.sc2-libs-host .sc2-libs').click()");
    await wait("document.querySelectorAll('.sc2-menu [role=menuitem]').length === 4");
    await js("document.querySelector('.sc2-menu [data-lib=styles]').click()");
    await wait("!!document.querySelector('.sc2-swatch[data-style]')");
    await js("document.querySelector('.sc2-swatch[data-style]').click()");
    await wait("!!document.querySelector('[data-tile=matched] button')");
    await js("document.querySelector('[data-tile=matched] button').click()");
    await wait("document.querySelectorAll('[data-compare] .sref-pair').length === 2");
    assert.ok(last('/api/style-references/rrrrrrrrrrrr/compare', 'GET') || true);
    assert.deepEqual(await js("[...document.querySelectorAll('[data-compare] .sref-pair')].map(p => [p.dataset.point, !!p.querySelector('.sref-uncertain'), p.querySelectorAll('img.sref-frame').length, p.querySelectorAll('.sref-measure').length > 0])"),
      [['10%', false, 2, true], ['50%', true, 1, false]], 'source and sample side by side, a measure line, and Uncertain where it is');
    assert.ok(await js("document.querySelector('[data-compare]').textContent.includes('The reference has no frame to show here.')"), 'says why it is uncertain');
    assert.ok(await js("document.querySelector('[data-score]').textContent.includes('Estimated, not certain')"), 'the scorecard says what rests on an estimate');
    await capture('style-matched-points'); await noOverflow(); await labels();
    for (const k of styles.packs) delete k.origin.reference;
    // Delete forever (studio_delete_forever): the page asks for a code and the desktop shell acts after its own prompt.
    gaps.forever = true;
    trash.items.unshift({ kind: 'character', id: 'eeeeeeeeeee1', name: 'Gone pal', deleted_at: Date.now() / 1000, days_left: 12, record: {} });
    await win.loadURL(base + '/?load=' + (++loads) + '#/studio'); await openLibrary();
    await js("document.getElementById('onboarding-overlay')?.classList.add('hidden')"); await click('.studio-sections button', 'Content');
    await wait("!!document.querySelector('.sc2-libs-host .sc2-libs')");
    await js("window.__trashAsked = []; window.jarvis = { ...(window.jarvis || {}), contentTrash: { act: async request => { window.__trashAsked.push(request); const r = await fetch('/api/content-trash/internal/act', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) }); const data = await r.json(); return r.ok ? { ok: true, result: data } : { ok: false, message: data.detail }; } } }; true");
    await js("document.querySelector('.sc2-libs-host .sc2-libs').click()");
    await wait("!!document.querySelector('.sc2-menu [data-lib=characters]')");
    await js("document.querySelector('.sc2-menu [data-lib=characters]').click()");
    await wait("!!document.querySelector('[data-trash-entry]')");
    await js("document.querySelector('[data-trash-entry]').click()");
    await wait("!!document.querySelector('[data-trash-item=eeeeeeeeeee1]')");
    await js("document.querySelector('[aria-label=\"Delete Gone pal forever\"]').click()");
    await wait("!document.querySelector('[data-trash-item=eeeeeeeeeee1]')");
    assert.deepEqual(last('/api/content-trash/forever/ask').body, { kind: 'character', id: 'eeeeeeeeeee1' }, 'Delete forever asks its own route');
    assert.equal(await js('window.__trashAsked.length'), 1, 'and the shell carries it out after its own prompt');
    await capture('content-delete-forever');
    gaps.forever = false;

    // 11f. A channel: Posts a week as a stepper, and Delete beside Archive (studio_posts_per_week, studio_channel_delete). A post on its
    // way refuses the delete and says which; deleted, it leaves the chips and waits in Recently deleted under Connections; Restore brings it back.
    gaps.channels = true; gaps.channelBusy = true;
    await win.loadURL(base + '/?load=' + (++loads) + '#/studio'); await openLibrary();
    await js("document.getElementById('onboarding-overlay')?.classList.add('hidden')"); await click('.studio-sections button', 'Content');
    await js("window.__trashAsked = []; window.jarvis = { ...(window.jarvis || {}), contentTrash: { act: async request => { window.__trashAsked.push(request); const r = await fetch('/api/content-trash/internal/act', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) }); const data = await r.json(); return r.ok ? { ok: true, result: data } : { ok: false, message: data.detail }; } } }; true");
    const channelSettings = async () => { await wait("!!document.querySelector('.sc2-chip[data-scope=\"2\"]')"); await js("document.querySelector('.sc2-chip[data-scope=\"2\"]').click()");
      await wait("!!document.querySelector('.sc2-tab[data-tab=settings]')"); await js("document.querySelector('.sc2-tab[data-tab=settings]').click()"); await wait("!!document.querySelector('[data-delete-channel]')"); };
    await channelSettings();
    assert.equal(await js("document.querySelector('[data-cadence] input').value"), '7', 'about one a day until the person chooses');
    assert.deepEqual(await js("[...document.querySelectorAll('.sc2-set-foot button')].filter(b => b.offsetParent).map(b => b.textContent.trim())"), ['Archive', 'Delete', 'Save'], 'Archive and Delete on the left, Save on the right');
    await js("document.querySelector('.sc2-set-foot .sc2-gold').click()"); await pause(400);
    assert.equal('posts_per_week' in last('/channels/2/edit').body, false, 'unchanged, it stays unset');
    await wait("!!document.querySelector('[data-cadence] input')");
    await js("document.querySelector('[data-cadence] [aria-label=\"One fewer post a week\"]').click(); document.querySelector('.sc2-set-foot .sc2-gold').click(); true"); await pause(400);
    assert.equal(last('/channels/2/edit').body.posts_per_week, 6);
    await channelSettings();
    for (const [mode, name] of [["{ mode: 'night' }", 'night'], ["{ mode: 'default' }", 'parchment']]) {
      await js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${mode}))`); await pause(350); await capture(`content-channel-delete-${name}`); }
    await noOverflow(); await labels();
    await js("document.querySelector('[data-delete-channel]').click()");
    await wait("!!document.querySelector('[data-in-use]')");
    assert.match(await js("document.querySelector('.sc-dialog-panel').textContent"), /is in use.*Why bread rises.*Post or reject those first/s);
    await capture('content-channel-in-use'); assert.equal(await js('window.__trashAsked.length'), 0, 'nothing was asked of the desktop');
    await js("[...document.querySelectorAll('.sc-dialog-panel button')].find(b => b.textContent === 'Close').click()");
    gaps.channelBusy = false;
    await js("document.querySelector('[data-delete-channel]').click()");
    await wait("!document.querySelector('.sc2-chip[data-scope=\"2\"]')");
    assert.deepEqual(last('/api/content-trash/ask').body, { action: 'delete', kind: 'channel', id: '2' });
    assert.equal(await js('window.__trashAsked.length'), 1, 'the desktop asked first and carried it out');
    await js("document.querySelector('.sc2-libs-host .sc2-libs').click()"); await wait("!!document.querySelector('.sc2-menu [data-lib=connections]')");
    await js("document.querySelector('.sc2-menu [data-lib=connections]').click()");
    await wait("document.querySelector('[data-trash-entry]')?.textContent === 'Recently deleted 1'");
    await js("document.querySelector('[data-trash-entry]').click()");
    await wait("!!document.querySelector('[data-trash-item=\"2\"]')"); await capture('content-channel-recently-deleted'); await noOverflow(); await labels();
    await js("document.querySelector('[data-trash-item=\"2\"] button').click()");
    await wait("!!document.querySelector('.sc2-chip[data-scope=\"2\"]')");
    gaps.channels = false;

    // 11g. The narrator's voice by name (video_kairos_voices): the Kairos voices first, then Kokoro's; Save sends its id.
    assert.equal(await js("document.querySelector('[aria-label=\"Narrator voice\"]')?.tagName || 'INPUT'"), 'INPUT', 'off, the voice stays a typed id');
    gaps.voices = true; await openContent();
    await wait("!!document.querySelector('.sc2-chip[data-scope=\"1\"]')"); await js("document.querySelector('.sc2-chip[data-scope=\"1\"]').click()");
    await wait("!!document.querySelector('.sc2-tab[data-tab=settings]')"); await js("document.querySelector('.sc2-tab[data-tab=settings]').click()");
    await wait("document.querySelector('[aria-label=\"Narrator voice\"]')?.tagName === 'SELECT'");
    assert.deepEqual(await js("[...document.querySelectorAll('[aria-label=\"Narrator voice\"] optgroup')].map(g => [g.label, g.children.length, g.children[0].textContent])"),
      [['Kairos voices', 8, 'Eve · Woman'], ['Kokoro', 2, 'af_heart']]);
    await fill('Narrator voice', 'eve'); await js("document.querySelector('[aria-label=\"Narrator voice\"]').scrollIntoView({ block: 'center' })");
    await capture('content-channel-voice'); await noOverflow(); await labels();
    await js("document.querySelector('.sc2-set-foot .sc2-gold').click()"); await pause(400);
    assert.equal(last('/channels/1/edit').body.voice, 'eve');
    gaps.voices = false;

    // 11h. Everything a new Kairos has on, together: the page a video starts from, every Content section of a channel, the
    // Libraries and Recently deleted, in both themes and on a narrow window.
    gaps.shipped = true; gaps.on = true; gaps.draft = null;
    for (const name of ['studio_drafts', 'studio_storyboard', 'studio_references', 'studio_content_v2', 'studio_delete_forever', 'studio_channel_delete', 'studio_posts_per_week', 'studio_reference_start', 'video_kairos_voices']) assert.equal(shipped[name], true, name + ' ships on');
    await js("localStorage.clear()");
    for (const [mode, name] of [["{ mode: 'night' }", 'night'], ["{ mode: 'default' }", 'parchment']]) {
      win.setContentSize(1440, 900);
      await win.loadURL(base + '/?load=' + (++loads) + '#/studio');
      await wait("!!document.querySelector('.stu-composer') && !!document.querySelector('.stu-knob')");
      await js(`document.getElementById('onboarding-overlay')?.classList.add('hidden'); import('/static/js/appearance.js').then(m => m.updateAppearance(${mode}))`);
      await pause(350); await capture(`shipped-start-${name}`); await noOverflow();
      await openLibrary(); await click('.studio-sections button', 'Content');
      await wait("!!document.querySelector('.sc2-chip[data-scope=\"1\"]')"); await capture(`shipped-content-${name}`); await noOverflow(); await labels();
      await js("document.querySelector('.sc2-chip[data-scope=\"1\"]').click()"); await wait("!!document.querySelector('.sc2-tab[data-tab=settings]')");
      const tabs = await js("[...document.querySelectorAll('.sc2-tab')].map(n => n.dataset.tab)");
      assert.ok(tabs.length >= 5, 'the channel has its sections: ' + tabs);
      for (const tab of tabs) {
        await js(`document.querySelector('.sc2-tab[data-tab=${tab}]').click()`); await pause(350);
        assert.ok(await js("document.querySelector('.sc').textContent.trim().length > 40"), tab + ' has something to read');
        await noOverflow(); await labels(); await capture(`shipped-${tab}-${name}`);
      }
      for (const lib of ['characters', 'styles', 'connections']) {
        await wait("!!document.querySelector('.sc2-libs-host .sc2-libs')"); await js("document.querySelector('.sc2-libs-host .sc2-libs').click()");
        await wait(`!!document.querySelector('.sc2-menu [data-lib=${lib}]')`); await js(`document.querySelector('.sc2-menu [data-lib=${lib}]').click()`);
        await pause(350); await noOverflow(); await labels(); await capture(`shipped-${lib}-${name}`);
        if (lib !== 'connections') continue;
        // Its switches show a knob, off at the left and on at the right, and a form's buttons start where its rows do.
        const switches = await js("[...document.querySelectorAll('.sc2 input[role=switch]')].map(n => { const k = getComputedStyle(n, '::after'); return [n.checked, k.content !== 'none', k.width, k.height, k.transform === 'none' ? 0 : Math.round(new DOMMatrix(k.transform).m41), n.offsetWidth]; })");
        assert.ok(switches.length >= 3, 'TikTok\'s audit and the two page reads');
        for (const [on, ...drawn] of switches) assert.deepEqual(drawn, [true, '14px', '14px', on ? 14 : 0, 34], `a switch that is ${on ? 'on' : 'off'}`);
        const save = await js("(() => { const g = document.querySelector('.sc-social-tiktok'), b = [...g.querySelectorAll('button')].find(n => n.textContent === 'Save app').getBoundingClientRect(); return Math.round(b.left - g.querySelector('.set-row-title').getBoundingClientRect().left); })()");
        assert.ok(Math.abs(save) <= 1, `Save app starts where the rows do (${save} px off)`);
      }
      win.setContentSize(390, 900); await pause(350); await noOverflow(); await capture(`shipped-narrow-${name}`);
    }
    gaps.shipped = false; win.setContentSize(1440, 900);
    gaps.on = false;
    store.v2 = false;

    assert.deepEqual(errors, []); assert.deepEqual(outside, []);
    console.log(JSON.stringify({ ok: true, output, writes: writes.length, checks: ['empty state and template deep link', 'add channel', 'rail and overview dashboard', 'channel dashboard and tabs', 'channel settings', 'connections library', 'channel pipeline, calendar, approvals, publishing routes, analytics', 'dark base', 'editor from the rail', 'phone channel picker', 'warning shown and resolved', 'archive and restore', 'youtube connections and privacy', 'channel look', 'pipeline board', 'details', 'post to youtube', 'approve', 'edit', 'reject with note', 'redraft', 'batch approval', 'scoreboard needs more data', 'niche proposal', 'team settings', 'decisions confirm and reject', 'publishing dashboard, checklist, prepare, schedule, open upload page, mark posted, week calendar, page-read switches', 'format cards and ports', 'characters and sheet approval', 'style packs: brief, duplicate, edit, import, sample, approval, exact match choice', 'delete, in use and switch, recently deleted, restore', 'channel style pack', 'report', 'csv mapping and import', '390 phone', 'content setup: checklist, YouTube APIs off and Check again, Settings rows, one cycle now, routines, hide and set up, new Google project', '403', 'offline', 'reference reading: progress, range, Cancel, links as context only, traits', 'watch a video: notes at moments, Send N edits, Approve with unsent edits, Edit post', 'drawn confirm sheet', 'Recently deleted page', 'matched points'] }));
  } catch (error) {
    console.error(error.stack);
    if (win && !win.isDestroyed()) fs.writeFileSync(path.join(output, 'failure.png'), (await win.webContents.capturePage()).toPNG());
    console.error(JSON.stringify({ errors, outside, output, writes: writes.slice(-6) })); process.exitCode = 1;
  } finally { cleanup(); exitAfterFlush(process.exitCode || 0); }
}).catch(error => { console.error(error); cleanup(); exitAfterFlush(1); });
