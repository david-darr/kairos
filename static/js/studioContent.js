import { api, el, toast, confirmDialog, openPanelDialog, clearSharedReads } from './api.js';
import { group, row, pill, note, empty, hueFor } from './settingsKit.js';
import * as M from './studioContentModel.js';
import { libraryShareButton } from './libraryShare.js';
import { ICONS } from './icons.js';
import * as V2 from './studioContentV2.js';
import { studioFeatures, call } from './studioPages.js';
import { loadReferenceStyles, comparePanel, scorePanel, readCompare } from './studioReferences.js';

// The Content section of the Studio tab: channels, the pipeline board, approvals, the scoreboard, the weekly report
// and the numbers import for the Content Studio team (routes/content_studio_routes.py). Drawn with the Settings kit
// rows and pills. Approving marks a post approved; Publishing is the dashboard from draft to live link: Prepare post
// assembles an approved post for its platform (services/content_studio/prepare.py), Open upload page has the desktop app
// fill the platform's page in the Kairos Browser and stop before the final button, which the person presses. A YouTube
// post can also go out through the person's own Google project when they connect posting (Channels tab). Channels also
// holds the TikTok and Instagram page-read switches (read-only numbers from the person's own signed-in pages).
// Official TikTok and Instagram (services/content_studio/social_auth.py, tiktok_api.py, instagram_api.py): the person's own
// app keys in the Connections library, each channel's sign-in in its Settings tab, an API row in Publishing's "How posts
// go out", and Post to TikTok (the person's own choices each time, as TikTok requires) and Post to Instagram on posts.
// Formats shows the Researcher's format cards and the ports the Evaluator checked; the bots write them, this only reads.
// Characters (Pack A) lists each character's versions with their reference sheets: a sheet waiting for you is also in
// Approvals, and only you approve it (routes/character_routes.py). Only reusable library characters use sheet approval.
// Styles lists the account's own style packs (routes/style_pack_routes.py): make one from a written brief, duplicate one,
// add the starter pack or import a pack file; edit the brief (a new version), render its sample, export it, share it, and
// approve or reject it. A pack waiting for you is also in Approvals. Channels pick their pack in Look.
// Delete (Delete Characters and Styles, 2026-11-15): a character or style card's Delete asks the backend first
// (routes/content_trash_routes.py); one in use shows where, and a style offers to switch those uses to another style; else
// the desktop shell prompts natively naming it and moves it to the account's trash (electron/content-trash.js). Recently
// deleted, under Characters and under Styles, restores an item for 30 days; after that it is removed for good.
// Long videos (Video Styles unit 4): a long video's shot plan waits in Approvals before it renders (approved at
// /api/videos/<id>/plan); a YouTube channel sets its long videos a week in Look (one by default); an approval card shows the
// chapter list that goes into the YouTube description.
// Layout (David, 2026-11-10: a creator-studio dashboard, organised by channel): a left rail with All channels, then each
// channel by niche (its avatar: two letters and a hue no other channel shares, and its platform's glyph), Add channel, and the shared libraries (the editor,
// Formats, Styles, Characters, Connections, Templates). All channels has a dashboard of cards (what needs you, latest posts
// with their numbers, analytics, the weekly report, coming up, the pipeline) and tabs for the overall approvals, pipeline,
// calendar, publishing, analytics (the scoreboard) and report. Each channel has its own dashboard and the same tabs for
// itself, plus Settings (look, style pack, renderer, voice, made for kids, cadence, long videos). On phones the rail
// becomes a channel picker. Only the layout changed: every route and action below is the one the screen always used.

const BASE = '/api/content-studio';
const CHARACTERS = '/api/characters';
const STYLES = '/api/style-packs';
const TRASH = '/api/content-trash';
const sendTo = (path, body = {}) => api(path, { method: 'POST', body: JSON.stringify(body), toast: false });
const get = path => api(BASE + path);
const send = (path, body = {}) => api(BASE + path, { method: 'POST', body: JSON.stringify(body), toast: false });
const put = (path, body) => api(BASE + path, { method: 'PUT', body: JSON.stringify(body), toast: false });
const remove = path => api(BASE + path, { method: 'DELETE', toast: false });
// Google's consent page opens in the system browser (the desktop app) or a new tab.
async function openGoogle(url) {
  if (window.jarvis?.openGoogleSignIn) { if (!await window.jarvis.openGoogleSignIn(url)) throw new Error('Could not open Google sign-in.'); return; }
  window.open(url, '_blank', 'noopener');
}
// TikTok's and Meta's sign-in for the person's own app opens in the system browser (the desktop app checks the address)
// or a new tab; the platform sends them back to Kairos on this computer.
async function openSocialSignIn(url) {
  if (window.jarvis?.openSocialSignIn) { if (!await window.jarvis.openSocialSignIn(url)) throw new Error('Could not open the sign-in page.'); return; }
  window.open(url, '_blank', 'noopener');
}
// A Google Cloud console page (the Content setup's links): the system browser through the desktop app's existing external
// path (https only, checked in the main process), else a new tab. Only ever on the person's click.
async function openOutside(url) {
  const shell = window.jarvis?.browser;
  if (shell?.openExternal) { const out = await shell.openExternal(url); if (out && out.ok === false) throw new Error('Could not open the page in your browser.'); return; }
  window.open(url, '_blank', 'noopener');
}
const SOCIAL_NAMES = { tiktok: 'TikTok', instagram: 'Instagram' };
const say = error => toast(M.loadFailure(error), 'error');
const longDate = seconds => new Date(seconds * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

const stylesheets = new Map();
function loadStyles(v2 = false) {
  const one = href => {
    if (!stylesheets.has(href)) stylesheets.set(href, new Promise(resolve => {
      const link = el('link', { rel: 'stylesheet', href });
      link.addEventListener('load', () => resolve(), { once: true }); link.addEventListener('error', () => resolve(), { once: true });
      document.head.append(link);
    }));
    return stylesheets.get(href);
  };
  return Promise.all([one('/static/css/studio-content.css'), v2 ? one('/static/css/studio-content-v2.css') : null]);
}

function btn(label, action, cls = '', attrs = {}) {
  const node = el('button', { type: 'button', class: `btn ${cls}`.trim(), text: label, ...attrs });
  node.addEventListener('click', async () => {
    if (node.disabled) return;
    node.disabled = true;
    try { await action(node); } catch (error) { say(error); }
    finally { node.disabled = false; }
  });
  return node;
}
const textInput = (label, attrs = {}) => el('input', { type: 'text', 'aria-label': label, autocomplete: 'off', ...attrs });
const selectOf = (label, options, value) => {
  const node = el('select', { 'aria-label': label }, options.map(([v, text]) => el('option', { value: v, text })));
  if (value != null) node.value = value;
  return node;
};

// The Add the team button opens the Bots templates dialog straight on the Content Studio team's preview.
async function openTeamTemplate() {
  const templates = await import('./botsTemplates.js');
  await templates.openTemplates({ tab: 'explore', preview: 'Content Studio' });
}

async function openTeamReport() {
  const found = await api('/api/bot-reports/content-team', { toast: false }).catch(() => ({}));
  const reports = await import('./botsActivityReport.js');
  if (found.team_id) await reports.openTeamReport({ teamId: found.team_id });
  else toast('The Content Studio bots are not in a team yet. Open a bot\'s report from the Bots tab.');
}

// Hands-off posting and Pause team (static/js/studioHandsOff.js, 2026-11-11).
function handsOffHost() {
  const host = el('div', { 'data-handsoff': '' });
  import('./studioHandsOff.js').then(m => m.mountHandsOff(host)).catch(() => {});
  return host;
}

// openVideos: Studio's own switch to its Videos section (the editor), from the rail's Editor item. v2 (host feature
// studio_content_v2): the 2.4.0 layout (studioContentV2.js), with the Libraries menu in tools, the Studio tabs' right end.
export async function mountContent(host, { signal, openVideos, v2 = false, tools = null } = {}) {
  await loadStyles(v2);
  // Which of the 2.4.0 gap parts this Kairos has on: reading a reference and its matched points (studio_references).
  const features = await studioFeatures().catch(() => ({}));
  if (features.studio_references || features.studio_style_traits) loadReferenceStyles();
  // The voices a video can be narrated in, by name (host feature video_kairos_voices); without it the voice stays a typed id.
  const voices = features.video_kairos_voices ? await api('/api/tab-studio/narrator-voices', { toast: false }).catch(() => null) : null;
  const voiceWhy = () => voices.ready || !voices.reason ? 'The voice that narrates videos in this style.' : `The Kairos voices cannot narrate yet: ${voices.reason}.`;
  const voiceField = (current, empty) => {
    if (!voices) return null;
    const node = el('select', { 'aria-label': 'Narrator voice' }, M.voiceGroups(voices, current, empty).flatMap(([group, options]) => {
      const nodes = options.map(([value, text]) => el('option', { value, text }));
      return group ? [el('optgroup', { label: group }, nodes)] : nodes;
    }));
    node.value = current;
    return node;
  };
  // scope: 'all', a channel id, or 'lib:<library>'; tab: the tab inside the scope.
  let disposed = false, tab = null, data = null, scope = 'all', page = null;
  let numbers = new Map(); // post id -> its newest number set (or null), read once per load
  const root = el('div', { class: 'sc', 'data-studio-content': '' });
  host.replaceChildren(root);
  signal?.addEventListener('abort', () => { disposed = true; }, { once: true });
  const alive = () => !disposed && root.isConnected;

  async function loadCore() {
    const names = ['niches', 'channels', 'pipeline', 'approvals', 'watch', 'settings', 'analytics/youtube/status', 'posting/youtube/status', 'publishing', 'decisions', 'social/status', 'setup'];
    const [results, styles] = await Promise.all([Promise.allSettled(names.map(n => get('/' + n))), api(STYLES).catch(() => null)]);
    if (!alive()) return;
    if (results.every(r => r.status === 'rejected')) {
      root.replaceChildren(el('p', { role: 'alert', class: 'sc-error', text: M.loadFailure(results[0].reason) }), btn('Try again', reload));
      data = null; return;
    }
    const value = (name, fallback) => { const r = results[names.indexOf(name)]; return r.status === 'fulfilled' ? r.value : fallback; };
    data = { ...(data || {}), niches: value('niches', { niches: [] }).niches, maxLive: value('niches', {}).max_live,
      channels: value('channels', { channels: [] }).channels, items: value('pipeline', { items: [] }).items,
      approvals: value('approvals', { posts: [] }).posts, sheets: value('approvals', {}).characters || [], packsWaiting: value('approvals', {}).style_packs || [],
      plans: value('approvals', {}).plans || [],
      styles, findings: value('watch', { findings: [] }).findings,
      hasTeam: (value('settings', {}).team_bot_ids || []).length > 0, settings: value('settings', {}),
      yt: value('analytics/youtube/status', null), ytPost: value('posting/youtube/status', null), pub: value('publishing', null),
      decisions: value('decisions', { decisions: [] }).decisions || [], social: value('social/status', null), setup: value('setup', null),
      failed: names.filter((n, i) => results[i].status === 'rejected' && !n.includes('youtube') && !n.startsWith('social') && n !== 'setup') };
    numbers = new Map();
    if (typeof scope === 'number' && !data.channels.some(c => c.id === scope)) { scope = 'all'; tab = null; }
    await draw();
  }
  const reload = () => loadCore();

  // 2.4.0 (spec, fourth set): the confirm prompts are one small sheet with the drawn sentence. Without v2 the older prompt stays.
  async function confirmDrawn(kind, { name = '', title = null, privacy, legacy, opener } = {}) {
    const spec = M.confirmSheet(kind, { privacy });
    if (!v2 || !spec) return confirmDialog(legacy);
    return V2.confirmSheet(title ? { ...spec, title } : spec, { name, opener });
  }

  // The newest numbers of each post (GET /posts/<id>, the same read as the post's details), cached until the next load.
  async function numbersFor(postIds) {
    await Promise.all(postIds.filter(id => !numbers.has(id)).map(async id => {
      try { numbers.set(id, M.latestNumbers((await get(`/posts/${id}`)).metrics)); } catch { numbers.set(id, null); }
    }));
    return postIds.map(id => numbers.get(id) || null);
  }
  const channelOf = id => data.channels.find(c => c.id === id) || null;
  const pubItems = () => data.pub?.items || [];
  const needsInput = () => ({ approvals: data.approvals, plans: data.plans, pubItems: pubItems(), sheets: data.sheets, packs: data.packsWaiting, decisions: data.decisions });
  // A channel's round avatar: two letters and a hue no other channel shares, with its platform's glyph in the corner.
  const avatar = (channel, cls = '') => {
    const a = channel?.id != null ? M.avatarsFor(data.channels).get(channel.id) : null;
    if (!a) { const one = M.avatarFor(channel); return el('span', { class: `sc-avatar ${cls}`.trim(), 'aria-hidden': 'true', style: `--avatar-hue:${hueFor(one.key)}`, text: one.letter }); }
    return el('span', { class: `sc-avatar ${cls}`.trim(), 'aria-hidden': 'true', style: `--avatar-hue:${a.hue}`, 'data-avatar': a.letters }, [
      el('span', { class: 'sc-avatar-letters', text: a.letters }),
      a.glyph ? el('span', { class: `sc-avatar-glyph sc-glyph-${a.platform}`, text: a.glyph }) : null]);
  };
  const platformTag = platform => el('span', { class: `sc-platform sc-platform-${platform}`, text: M.platformName(platform) });

  // -- shared pieces ---------------------------------------------------------------------------

  function addChannelDialog() {
    const live = data.niches.filter(n => n.status === 'live');
    const options = [...live.map(n => [String(n.id), n.name]), ['new', 'A new niche']];
    const niche = selectOf('Niche', options, live.length ? String(live[0].id) : 'new');
    const newName = textInput('New niche name', { placeholder: 'For example, Home cooking' });
    const platform = selectOf('Platform', M.PLATFORMS, 'youtube');
    const handle = textInput('Channel handle', { placeholder: '@yourchannel' });
    const newRow = row({ title: 'New niche name', description: 'A niche is the theme the channels share.', control: newName, stack: true });
    const showNew = () => { newRow.hidden = niche.value !== 'new'; };
    niche.addEventListener('change', showNew); showNew();
    const status = el('p', { class: 'set-error', role: 'alert' });
    const body = el('div', { class: 'sc-dialog' }, [
      note('Add a channel you created yourself. Kairos never creates accounts. The team only makes and prepares posts for channels you register here.'),
      group({}, [row({ title: 'Niche', control: niche }), newRow, row({ title: 'Platform', control: platform }),
        row({ title: 'Handle', description: 'As it appears on the platform.', control: handle })]), status]);
    const submit = btn('Add channel', async () => {
      status.textContent = '';
      try {
        let nicheId = Number(niche.value);
        if (niche.value === 'new') {
          if (!newName.value.trim()) { status.textContent = 'Name the niche first.'; return; }
          nicheId = (await send('/niches', { name: newName.value.trim() })).id;
        }
        if (!handle.value.trim()) { status.textContent = 'Enter the channel handle.'; return; }
        await send('/channels', { niche_id: nicheId, platform: platform.value, handle: handle.value.trim() });
      } catch (error) { status.textContent = M.loadFailure(error); return; }
      dialog.close(); toast('Channel added.'); await reload();
    }, 'primary');
    const dialog = openPanelDialog({ title: 'Add a channel', body, footer: el('div', {}, [submit]), className: 'sc-dialog-panel' });
  }

  async function resolveWarning(channelId, label) {
    const ok = await confirmDrawn('resume', { name: label, legacy: { title: 'Resume this channel?', message: `Read the platform's notice for ${label} and fix what it names first. Resuming lets the team make posts for it again.`, confirmLabel: 'Resume channel', danger: false } });
    if (!ok) return;
    await send(`/channels/${channelId}/resume`); toast('Channel resumed.'); await reload();
  }

  function alerts() {
    const warned = data.channels.filter(c => c.paused && c.status !== 'archived');
    const urgent = M.urgentFindings(data.findings);
    if (!warned.length && !urgent.length) return null;
    return el('div', { class: 'sc-alerts', role: 'alert' }, [
      ...warned.map(c => el('div', { class: 'sc-alert', 'data-channel-id': c.id }, [
        el('div', { class: 'sc-alert-text' }, [el('strong', { text: 'Platform warning. ' }),
          el('span', { text: M.warningFor(c.id, data.findings) || `${M.platformName(c.platform)} paused ${c.handle}. The channel is paused.` })]),
        btn('Resolve warning', () => resolveWarning(c.id, `${M.platformName(c.platform)} ${c.handle}`), '', { 'aria-label': `Resolve warning for ${c.handle}` })])),
      ...urgent.map(f => el('div', { class: 'sc-alert' }, [el('div', { class: 'sc-alert-text', text: f.message })]))]);
  }

  // 2.4.0: the platform warnings as one line under the chips (today's alerts() all open from "N more").
  function warningsV2() {
    const warned = data.channels.filter(c => c.paused && c.status !== 'archived').map(c => {
      const text = M.warningFor(c.id, data.findings), cut = text.indexOf(': ');
      return { id: c.id, handle: c.handle, title: cut > 0 ? text.slice(0, cut) : `${M.platformName(c.platform)} paused ${c.handle}`, reason: cut > 0 ? text.slice(cut + 2) : '',
        resolve: () => resolveWarning(c.id, `${M.platformName(c.platform)} ${c.handle}`) };
    });
    const others = M.urgentFindings(data.findings).map(f => f.message);
    return V2.warningLine(warned, others, opener => { const all = alerts(); if (all) openPanelDialog({ title: 'Platform warnings', body: el('div', { class: 'sc-dialog' }, [all]), className: 'sc-dialog-panel', opener }); });
  }
  // 2.4.0: setup not finished, as one line over the Overview's tiles; Open shows today's whole checklist.
  function setupLineV2() {
    const steps = setupSteps(), left = M.setupLeft(steps), required = steps.filter(s => s.required);
    const next = left[0];
    const action = next ? stepActions(next).filter(Boolean)[0]?.querySelector('button') || null : null;
    if (action) action.classList.add('primary');
    return V2.setupLine({ done: required.length - left.length, total: required.length, next: next?.title, action,
      open: () => { page = { name: 'setup' }; focusAfter = '.sc2-page-title'; draw(); },
      hide: async () => { data.setup = await put('/setup', { dismissed: true }); toast('Setup hidden.'); await draw(); } });
  }

  // -- empty state -----------------------------------------------------------------------------

  function emptyState() {
    return el('section', { class: 'sc-empty', 'aria-label': 'Content Studio' }, [
      el('h3', { text: 'A team that makes short videos for your channels' }),
      el('p', { text: 'Seven bots find topics, write scripts, render videos and prepare posts for the channels you made. A Producer leads them and brings every post to you for approval.' }),
      el('p', { text: 'Nothing is posted without your OK. Kairos never creates accounts.' }),
      el('div', { class: 'sc-actions' }, [
        data.hasTeam ? null : btn('Add the Content Studio team', openTeamTemplate, 'primary'),
        btn('Add a channel', () => addChannelDialog(), data.hasTeam ? 'primary' : '')])]);
  }

  // -- connections (a library: the account's YouTube project, page reads, the niches) --------------------------

  async function connectionsView() {
    const out = [];
    const cap = data.maxLive ? ` At most ${data.maxLive} niches can be live at once.` : '';
    out.push(el('div', { class: 'sc-bar' }, [note('How Kairos reads your numbers and posts for you. Channels you created are in the list on the left. Kairos never creates accounts.' + cap), btn('Add a channel', () => addChannelDialog())]));
    out.push(youtubeGroup(), socialAppGroup('tiktok'), socialAppGroup('instagram'));
    const reads = pageReadsGroup();
    if (reads) out.push(reads);
    const niches = M.groupChannels(data.niches, data.channels).map(({ niche, channels }) => row({ title: niche.name, attrs: { 'data-niche-id': niche.id },
      description: niche.status === 'live' ? `${niche.slots} posting slot${niche.slots === 1 ? '' : 's'}. ${channels.length} channel${channels.length === 1 ? '' : 's'}.` : 'Retired. History kept.',
      control: pill(niche.status === 'live' ? 'Live' : 'Retired', niche.status === 'live' ? 'ok' : 'muted') }));
    out.push(group({ title: 'Niches', description: 'The themes your channels share. The team proposes new ones; you confirm them in Analytics.' }, niches.length ? niches : [empty('No niches yet.')]));
    if (v2) {
      // 2.4.0: each group becomes a tile, two columns; its rows (states, Connect, Settings, Set up, page reads) are today's.
      const tiles = out.slice(1).map(g => ({ title: g.querySelector('.set-section-title')?.textContent || '', key: g.dataset.tile || '', body: g }));
      return V2.connectionTiles(tiles, [V2.outline('Add a channel', () => addChannelDialog()), features.studio_channel_delete ? await trashEntryNode('channel') : null].filter(Boolean));
    }
    if (features.studio_channel_delete) out.push(await trashGroup('channel'));
    return out.filter(Boolean);
  }
  // After Google's consent page, the status is read again when the person comes back to Kairos.
  function reloadOnReturn() { window.addEventListener('focus', () => { if (alive()) reload(); }, { once: true }); }

  // YouTube in the Connections library: analytics and posting, each with one row per YouTube channel, because each
  // channel reads and posts through the Google account that owns it (David, 2026-11-11: his channel's account is not his
  // Library one). Connect and Change open the account chooser; the channel's Settings tab has the same rows.
  function youtubeGroup() {
    const a = data.yt, p = data.ytPost;
    if (!a && !p) return group({ title: 'YouTube' }, [empty('YouTube connections could not load. Try again in a moment.')]);
    const configured = (a || p).configured;
    const rows = [];
    if (!configured) rows.push(row({ title: 'Google first', description: 'Set up Google in Library (your own Google OAuth client), then connect each YouTube channel here or in its Settings.' }));
    const [aLabel, aTone] = M.connectionState(a);
    const aControls = [pill(aLabel, aTone)];
    if (a?.connected) {
      aControls.push(btn('Sync now', async () => { const out = await send('/analytics/youtube/sync'); toast(M.syncText(out.result)); await reload(); }, '', { 'aria-label': 'Sync YouTube numbers now' }));
    }
    rows.push(row({ title: 'Analytics', description: M.analyticsText(a), control: aControls, attrs: { 'data-youtube': 'analytics' } }));
    if (a && configured) rows.push(...youtubeChannelRows('analytics', a));
    const [pLabel, pTone] = M.connectionState(p);
    const pControls = [pill(pLabel, pTone)];
    if (p?.connected) {
      const privacy = selectOf('Privacy of YouTube uploads', M.PRIVACY, p.privacy || 'private');
      privacy.addEventListener('change', async () => {
        try { data.ytPost = await put('/posting/youtube/privacy', { privacy: privacy.value }); toast(`Uploads ask for ${privacy.value}.`); } catch (error) { say(error); privacy.value = data.ytPost.privacy; }
      });
      pControls.push(privacy);
    }
    rows.push(row({ title: 'Posting', description: M.postingText(p), control: pControls, attrs: { 'data-youtube': 'posting' },
      below: p ? el('p', { class: 'sc-dim sc-notice', text: p.notice }) : null }));
    if (p && configured) rows.push(...youtubeChannelRows('posting', p));
    return group({ title: 'YouTube', description: 'Your own Google project. Analytics only reads; posting only sends posts you approved. Each channel uses the Google account that owns it.' }, rows);
  }

  // One row per YouTube channel (live and paused; archived ones keep their link quietly), or a hint when there are none.
  function youtubeChannelRows(kind, status) {
    const links = (status.channels || []).filter(c => c.status !== 'archived');
    if (!links.length) return [row({ title: 'No YouTube channels yet', description: 'Add a YouTube channel, then connect it here.', attrs: { 'data-youtube-channel': '', 'data-youtube-kind': kind } })];
    return links.map(link => youtubeLinkRow(kind, status, link, link.handle));
  }

  // One channel's link for analytics or posting: which Google account it uses, with Connect, or Change and Disconnect.
  function youtubeLinkRow(kind, status, link, title) {
    const what = kind === 'analytics' ? 'YouTube analytics' : 'YouTube posting';
    const [label, tone] = M.linkState(link);
    const controls = [pill(label, tone)];
    if (status.configured) {
      if (link.google_account) {
        controls.push(btn('Change', () => accountChooser(kind, status, link), '', { 'aria-label': `Change the Google account ${link.handle} uses for ${what}` }),
          btn('Disconnect', async () => {
            await remove(`/${kind}/youtube/channels/${link.channel_id}`);
            toast(`${link.handle} disconnected from ${what}.${kind === 'analytics' ? ' Numbers already stored stay.' : ''}`); await reload();
          }, 'quiet', { 'aria-label': `Disconnect ${link.handle} from ${what}` }));
      } else {
        controls.push(btn('Connect', () => accountChooser(kind, status, link), 'primary', { 'aria-label': `Connect ${link.handle} to ${what}` }));
      }
    }
    const problem = link.needs_reconnect && !link.problem ? { kind: 'signed_out' } : link.problem;
    return row({ title, description: M.linkText(link), control: controls, cls: 'sc-yt-link',
      below: problem && status.configured ? youtubeFix(kind, status, link, problem) : null,
      attrs: { 'data-youtube-channel': link.channel_id, 'data-youtube-kind': kind, ...(problem ? { 'data-problem': problem.kind } : {}) } });
  }

  // A link's problem, with the fix right there: what Google said in plain words, the console pages that fix it (opened in
  // the system browser on the person's click) and Check again, which asks Google once and says what it found.
  function youtubeFix(kind, status, link, problem) {
    const fix = M.problemFix(problem, { projectNumber: status.project?.number, account: link.google_account?.email });
    const result = el('p', { class: 'sc-fix-result', role: 'status', 'aria-live': 'polite' });
    const actions = fix.links.map(([label, url]) => btn(label, () => openOutside(url), 'quiet sc-ext', { 'data-href': url, 'aria-label': `${label} (opens in your browser)` }));
    if (fix.check && link.google_account) {
      actions.push(btn('Check again', async () => {
        result.textContent = 'Asking Google...';
        let out;
        try { out = await send(`/${kind}/youtube/check`, { channel_id: link.channel_id }); }
        catch (error) { result.textContent = M.loadFailure(error); return; }
        const found = out.channel?.problem;
        const text = found ? `Google says: ${M.problemFix(found, { projectNumber: status.project?.number }).title}.` : `${link.handle} works: Google answered.`;
        toast(text, found ? 'error' : undefined);
        await reload();
      }, '', { 'aria-label': `Check ${link.handle} again for ${kind === 'analytics' ? 'YouTube analytics' : 'YouTube posting'}`, 'data-check-again': kind }));
    }
    return el('div', { class: `sc-fix sc-fix-${problem.kind}`, 'data-fix': problem.kind }, [
      el('p', { class: 'sc-fix-title', text: fix.title }), el('p', { class: 'sc-fix-text', text: fix.text }),
      actions.length ? el('div', { class: 'sc-actions sc-fix-actions' }, actions) : null, result]);
  }

  // The two Google roles, said once where YouTube is being set up.
  function googleRoles(number) {
    return el('div', { class: 'sc-roles', 'data-google-roles': '' }, [
      el('p', {}, [el('strong', { text: 'Your Kairos Google project. ' }), `The project of the Google OAuth client in Library's Google setup${number ? ` (project ${number})` : ''}. The Google account that owns it turns the YouTube APIs on, once, for every channel. Kairos does not know which account that is.`]),
      el('p', {}, [el('strong', { text: 'This channel\'s Google account. ' }), 'The account that owns the channel on YouTube. It only signs in and needs no project of its own. While the consent screen is in Testing, it must be on the project\'s Test users list.'])]);
  }

  // No Google setup yet: create the Kairos Google project with the person's own choice of Google account, then paste the
  // OAuth client into Library's own Google setup form (reused, not copied).
  function projectGuide() {
    const host = el('div', { class: 'sc-fix sc-project-guide', 'data-project-guide': '' }, [
      el('p', { class: 'sc-fix-title', text: 'Create your Kairos Google project' }),
      el('p', { class: 'sc-fix-text', text: 'One project serves every channel and Library\'s Google features. About ten minutes in Google Cloud; nothing here costs money at this size.' }),
      el('ol', { class: 'sc-guide' }, M.projectSteps().map(step => el('li', { 'data-guide-step': step.id }, [el('span', { text: step.text }),
        ...(step.links || (step.link ? [step.link] : [])).map(([label, url]) => btn(label, () => openOutside(url), 'quiet sc-ext', { 'data-href': url, 'aria-label': `${label} (opens in your browser)` }))])))]);
    const form = el('div', { class: 'sc-client-form' }, [el('p', { class: 'sc-dim', text: 'Loading the Google setup form...' })]);
    host.append(form);
    import('./googleWorkspace.js').then(m => form.replaceChildren(m.googleClientForm({}, () => reload()),
      el('p', { class: 'sc-dim', text: 'Only an admin of this Kairos can save it. Library > Google shows the same form.' })))
      .catch(() => form.replaceChildren(el('p', { class: 'sc-dim', text: 'Open Library > Google to paste the client ID and secret.' })));
    return host;
  }

  // Which Google account a channel uses: one already connected to Kairos, or Use another Google account (Google's chooser,
  // which adds that account for YouTube only). An account that already holds the permission and owns the channel links
  // at once; otherwise Google's window asks for it.
  function accountChooser(kind, status, link) {
    const what = kind === 'analytics' ? 'YouTube analytics' : 'YouTube posting';
    const { items, selected } = M.accountChoices(status, link);
    const name = `sc-yt-account-${kind}-${link.channel_id}`;
    const choices = items.map((item, i) => {
      const input = el('input', { type: 'radio', name, value: item.value, ...(item.note ? { 'aria-describedby': `${name}-note-${i}` } : {}) });
      input.checked = item.value === selected;
      return el('label', { class: 'sc-choice', 'data-account-choice': item.value }, [input,
        el('span', { class: 'sc-choice-text' }, [el('span', { class: 'sc-choice-label', text: item.label }),
          item.note ? el('span', { class: 'sc-dim', id: `${name}-note-${i}`, text: item.note }) : null])]);
    });
    const problem = el('p', { class: 'set-error', role: 'alert' });
    const body = el('div', { class: 'sc-dialog' }, [
      note(`Pick the Google account that owns ${link.handle} on YouTube. Kairos checks that it does before using it.`),
      el('div', { class: 'sc-choices', role: 'radiogroup', 'aria-label': `Google account for ${link.handle}` }, choices), problem]);
    const submit = btn('Continue', async () => {
      problem.textContent = '';
      const value = body.querySelector(`input[name="${name}"]:checked`)?.value;
      if (!value) { problem.textContent = 'Choose a Google account first.'; return; }
      let out;
      try { out = await send(`/${kind}/youtube/connect`, value === 'new' ? { channel_id: link.channel_id, new_account: true } : { channel_id: link.channel_id, account: value }); }
      catch (error) { problem.textContent = M.loadFailure(error); return; }
      dialog.close();
      if (out.url) {
        await openGoogle(out.url); reloadOnReturn();
        toast(value === 'new' ? `In Google's window, choose the account that owns ${link.handle}, then come back here.` : 'Finish in the Google window, then come back here.');
      } else { toast(`${link.handle} connected to ${what}.`); await reload(); }
    }, 'primary', { 'aria-label': `Continue connecting ${link.handle}` });
    const dialog = openPanelDialog({ title: `Google account for ${link.handle}`, body, footer: el('div', {}, [submit]), className: 'sc-dialog-panel' });
  }

  // A YouTube channel's own Settings: its Google account for analytics and for posting.
  function youtubeConnectionGroup(channel) {
    const a = data.yt, p = data.ytPost;
    if (!a && !p) return group({ title: 'YouTube connection' }, [empty('The connection could not load. Try again in a moment.')]);
    const rows = [];
    if (!(a || p).configured) rows.push(row({ title: 'Google first', description: 'Set up Google in Library (your own Google OAuth client), then connect this channel here.' }));
    for (const [kind, status, title] of [['analytics', a, 'Analytics'], ['posting', p, 'Posting']]) {
      const link = status?.channels?.find(c => c.channel_id === channel.id);
      if (link) rows.push(youtubeLinkRow(kind, status, link, title));
    }
    return group({ title: 'YouTube connection', description: 'The Google account that owns this channel. It can differ from your Library account, and each channel can use its own.', cls: 'sc-yt-conn' }, rows);
  }

  // The person's own TikTok or Meta app (services/content_studio/social_auth.py): its key and secret (sealed, never shown
  // again), TikTok's audit switch, Meta's sign-in return, and the redirect URI to register. Each channel then connects
  // in its own Settings tab.
  function socialAppGroup(platform) {
    const app = data.social?.apps?.[platform], tiktok = platform === 'tiktok';
    const title = tiktok ? 'TikTok app' : 'Instagram (Meta) app';
    if (!app) return group({ title }, [empty(`The ${SOCIAL_NAMES[platform]} app settings could not load. Try again in a moment.`)]);
    const keyName = tiktok ? 'Client key' : 'App ID', secretName = tiktok ? 'Client secret' : 'App secret';
    const key = textInput(`${title} ${keyName}`, { value: app.key || '', maxlength: '200' });
    const secret = el('input', { type: 'password', 'aria-label': `${title} ${secretName}`, autocomplete: 'off', maxlength: '300',
      placeholder: app.has_secret ? 'Saved. Paste a new one to replace it.' : '' });
    const status = el('p', { class: 'set-error', role: 'alert' });
    const rows = [
      row({ title: keyName, control: key, stack: true, attrs: { 'data-social-key': platform } }),
      row({ title: secretName, description: app.has_secret ? 'Saved and sealed. Kairos never shows it again.' : 'Sealed as soon as you save it. Kairos never shows it again.', control: secret, stack: true })];
    let audited = null, redirect = null, config = null;
    if (tiktok) {
      audited = el('input', { type: 'checkbox', role: 'switch', class: 'sc2-switch', 'aria-label': 'My app passed TikTok\'s audit' });
      audited.checked = !!app.audited;
      rows.push(row({ title: 'My app passed TikTok\'s audit', control: audited, attrs: { 'data-social-audit': '' },
        description: app.audited ? 'You choose who can see each post. If TikTok still refuses as unaudited, Kairos turns this off and says so.' : app.note }));
    } else {
      redirect = selectOf('Sign-in return', [['loopback', 'Back to Kairos on this computer'], ['paste', 'Paste the address from Facebook']], app.redirect || 'loopback');
      config = textInput('Facebook Login for Business configuration ID', { value: app.config_id || '', maxlength: '40', placeholder: 'Optional' });
      rows.push(row({ title: 'Sign-in return', description: 'If Meta will not save the localhost address, choose Paste: after signing in you paste the address of Facebook\'s Success page here.', control: redirect }),
        row({ title: 'Configuration ID', description: 'Only if Facebook Login for Business asks you for a configuration instead of permissions.', control: config, stack: true }));
    }
    if (app.redirect_uri) rows.push(row({ title: 'Redirect URI to register', description: app.redirect_uri, attrs: { 'data-redirect-uri': platform },
      control: btn('Copy', async () => { await navigator.clipboard.writeText(app.redirect_uri); toast('Redirect URI copied.'); }, 'quiet', { 'aria-label': `Copy the ${SOCIAL_NAMES[platform]} redirect URI` }) }));
    const save = btn('Save app', async () => {
      status.textContent = '';
      const body = { key: key.value.trim() };
      if (secret.value.trim()) body.secret = secret.value.trim();
      if (audited) body.audited = audited.checked;
      if (redirect) { body.redirect = redirect.value; body.config_id = config.value.trim(); }
      if (!body.key) { status.textContent = `Enter the ${keyName.toLowerCase()} first.`; return; }
      if (!app.has_secret && !body.secret) { status.textContent = `Paste the ${secretName.toLowerCase()} too.`; return; }
      try { data.social = await put(`/social/apps/${platform}`, body); } catch (error) { status.textContent = M.loadFailure(error); return; }
      secret.value = ''; toast(`${title} saved.`); await reload();
    }, 'primary', { 'aria-label': `Save the ${title}` });
    const drop = app.key ? btn('Remove app', async () => {
      const ok = await confirmDrawn('remove-app', { name: SOCIAL_NAMES[platform], title: `Remove the ${title}?`, legacy: { title: `Remove the ${title}?`, message: `Kairos forgets its keys and every ${SOCIAL_NAMES[platform]} channel connection made with it. To remove the grant on ${SOCIAL_NAMES[platform]} itself, use its own settings.`, confirmLabel: 'Remove app', danger: true } });
      if (!ok) return;
      await remove(`/social/apps/${platform}`); toast(`${title} removed.`); await reload();
    }, 'quiet', { 'aria-label': `Remove the ${title}` }) : null;
    rows.push(status, el('div', { class: 'sc-actions' }, [save, drop]));
    const description = tiktok ? 'Your own TikTok for Developers app: Kairos posts and reads numbers through TikTok\'s official API. Connect each TikTok channel in its Settings.'
      : 'Your own Meta app (Instagram API with Facebook Login): Kairos posts Reels and reads insights. Connect each Instagram channel in its Settings.';
    return group({ title, description, cls: `sc-social-app sc-social-${platform}` }, rows);
  }

  // One TikTok or Instagram channel's official connection, in its Settings tab: connect (sign in as the channel's own
  // account in the browser), the account it is connected as, renew-by date, Sync numbers now, Disconnect.
  function socialConnectionGroup(channel) {
    const platform = channel.platform, name = SOCIAL_NAMES[platform];
    const app = data.social?.apps?.[platform];
    if (!app) return group({ title: `${name} connection` }, [empty('The connection could not load. Try again in a moment.')]);
    const conn = (data.social.connections || []).find(c => c.channel_id === channel.id) || null;
    const rows = [];
    if (!app.configured) {
      rows.push(row({ title: `Your ${name} app first`, description: `Enter your own ${platform === 'tiktok' ? 'TikTok' : 'Meta'} app's keys in Connections, then connect this channel here.`,
        control: btn('Connections', () => go('lib:connections'), 'quiet', { 'aria-label': `Open ${name} app settings` }) }));
      return group({ title: `${name} connection`, description: 'Optional. Without it, Prepare post fills the upload page and page reads bring the numbers.', cls: 'sc-social-conn' }, rows);
    }
    const connect = async () => {
      const out = await send(`/social/${platform}/connect`, { channel_id: channel.id });
      await openSocialSignIn(out.url);
      if (app.redirect === 'paste' && platform === 'instagram') { pasteDialog(); return; }
      reloadOnReturn(); toast(`Sign in to ${name} as ${channel.handle} in the browser, then come back here.`);
    };
    const controls = [];
    if (conn?.connected) {
      controls.push(pill(`Connected as ${conn.account}`, 'ok'),
        btn('Sync numbers now', async () => { const out = await send('/analytics/social/sync', { platform }); toast(socialSyncText(out.result?.[platform])); await reload(); }, '', { 'aria-label': `Sync ${name} numbers now` }),
        btn('Disconnect', async () => { await remove(`/social/channels/${channel.id}`); toast(`${channel.handle} disconnected from ${name}. Numbers already stored stay.`); await reload(); }, 'quiet', { 'aria-label': `Disconnect ${channel.handle} from ${name}` }));
    } else {
      controls.push(pill(conn ? 'Needs reconnecting' : 'Not connected', conn ? 'warn' : 'muted'),
        btn(conn ? 'Reconnect' : 'Connect', connect, 'primary', { 'aria-label': `Connect ${channel.handle} to ${name}` }));
    }
    const facts = conn ? [conn.error, conn.reconnect_soon ? `Sign in again before ${longDate(conn.reconnect_by)} to keep it working.` : '',
      conn.last_sync ? `Numbers read ${M.timeText(conn.last_sync)}.` : '', conn.last_error && !conn.error ? conn.last_error : ''].filter(Boolean).join(' ') : '';
    rows.push(row({ title: `Official ${name}`, control: controls, attrs: { 'data-social-connection': platform },
      description: (platform === 'tiktok' ? `Posts go through your TikTok app; you choose who can see each one. ${app.audited ? '' : 'Until TikTok audits the app, posts are Only you, on a private account.'}`
        : 'Approved posts go out as Reels through your Meta app, with Meta\'s AI label, and insights come back as official numbers.') + (facts ? ` ${facts}` : '') }));
    return group({ title: `${name} connection`, description: 'Sign in as this channel\'s own account. Kairos keeps the connection only for that account.', cls: 'sc-social-conn' }, rows);
  }

  // Meta's Paste return: the person pastes the address Facebook's Success page showed.
  function pasteDialog() {
    const address = textInput('Address of Facebook\'s Success page', { placeholder: 'https://www.facebook.com/connect/login_success.html?...', maxlength: '4000' });
    const status = el('p', { class: 'set-error', role: 'alert' });
    const save = btn('Connect', async () => {
      status.textContent = '';
      try { const out = await send('/social/instagram/paste', { address: address.value.trim() }); dialog.close(); toast(`Connected ${out.account}.`); await reload(); }
      catch (error) { status.textContent = M.loadFailure(error); }
    }, 'primary');
    const dialog = openPanelDialog({ title: 'Finish connecting Instagram', className: 'sc-dialog-panel', footer: el('div', {}, [save]),
      body: el('div', { class: 'sc-dialog' }, [note('After you sign in, Facebook shows a page that says Success. Copy that page\'s whole address and paste it here.'),
        group({}, [row({ title: 'Address', control: address, stack: true })]), status]) });
    address.focus();
  }

  function socialSyncText(result) {
    if (!result) return 'Nothing to read yet.';
    if (result.stopped === 'rate_limited') return `Stored ${result.stored}; the platform's rate limit stopped the rest until the next sync.`;
    if (result.stopped) return result.error || 'The sync stopped.';
    return `Stored ${result.stored} number set${result.stored === 1 ? '' : 's'}${result.posted_now ? `; ${result.posted_now} post${result.posted_now === 1 ? '' : 's'} now has its link` : ''}.`;
  }

  // -- one channel's Settings: its state (archive, restore, a platform warning), then how its videos are made -----------

  function lookForm(channel, asTiles = false) {
    const look = textInput('Look id', { value: channel.look || '', maxlength: '80', placeholder: 'For example, sport' });
    const aspect = selectOf('Aspect', M.ASPECTS, channel.aspect || '');
    const notes = el('textarea', { rows: 4, 'aria-label': 'Voice notes', maxlength: '1000', placeholder: 'How this channel talks. For example, calm and curious, no hype.' });
    notes.value = channel.notes || '';
    const voice = voiceField(channel.voice || '', 'The first video sets it') || textInput('Narrator voice', { value: channel.voice || '', maxlength: '40', placeholder: 'For example, af_heart' });
    const pack = selectOf('Style pack', M.packOptions(data.styles?.available, features.studio_free_direction), channel.style_pack || '');
    const mascotOptions = (data.styles?.illustrated_mascots || []).map(m => [`${m.id}:${m.version}`, `${m.name} · v${m.version}`]);
    const mascot = selectOf('Recurring mascot', [['', 'New cast in each video'], ...mascotOptions], channel.illustrated_mascot || '');
    const mascotRow = row({ title: 'Recurring mascot', description: 'Optional for Illustrated Stories. The team uses this approved version for the lead role.', control: mascot });
    const usesEpisodeCast = () => data.styles?.built_in?.some(style => style.id === pack.value && style.episode_cast);
    const showMascot = () => { mascotRow.hidden = !usesEpisodeCast(); };
    showMascot(); pack.addEventListener('change', showMascot);
    // Pack B: what renders this channel's 3D videos. Blender is offered only when it is installed on this computer.
    const status3d = data.styles?.renderers;
    const renderer = selectOf('3D renderer', M.rendererOptions(status3d, { inherit: true }), channel.renderer || '');
    if (!status3d?.blender?.supported) renderer.querySelector('option[value="blender"]').disabled = channel.renderer !== 'blender';
    // Step 6: the channel's frame rate; 60 is smoother and takes about twice as long to render.
    const fps = selectOf('Frame rate', [['30', '30 frames a second'], ['60', '60 frames a second']], String(channel.fps || 30));
    // Pack C: whether this channel's videos are made for kids (YouTube asks every upload; a blocky world post needs an answer).
    const kids = selectOf('Made for kids', M.KIDS_OPTIONS, M.kidsValue(channel.made_for_kids));
    const youtube = channel.platform === 'youtube';
    const longWeek = el('input', { type: 'number', min: '0', max: '7', step: '1', 'aria-label': 'Long videos a week', value: String(channel.long_per_week ?? 1) });
    longWeek.value = String(channel.long_per_week ?? 1);
    // Posts a week (host feature studio_posts_per_week): sent only when the person changed it, so a channel without its own number
    // keeps about one a day.
    const postWeek = features.studio_posts_per_week ? el('input', { type: 'number', min: '0', max: String(M.MAX_POSTS_WEEK), step: '1', 'aria-label': 'Posts a week' }) : null;
    if (postWeek) postWeek.value = String(M.postsWeek(channel));
    const niche = data.niches.find(n => n.id === channel.niche_id);
    const status = el('p', { class: 'set-error', role: 'alert' });
    const save = btn('Save settings', async () => {
      status.textContent = '';
      const week = Number(longWeek.value);
      if (youtube && (!Number.isInteger(week) || week < 0 || week > 7)) { status.textContent = 'Long videos a week is a whole number from 0 to 7.'; return; }
      const posts = postWeek && Number(postWeek.value);
      if (postWeek && (!Number.isInteger(posts) || posts < 0 || posts > M.MAX_POSTS_WEEK || postWeek.value.trim() === '')) { status.textContent = `Posts a week is a whole number from 0 to ${M.MAX_POSTS_WEEK}.`; return; }
      try { await send(`/channels/${channel.id}/edit`, { ...(postWeek && posts !== M.postsWeek(channel) ? { posts_per_week: posts } : {}), look: look.value.trim(), aspect: aspect.value, notes: notes.value.trim(), voice: voice.value.trim(), style_pack: pack.value, renderer: renderer.value, fps: Number(fps.value), made_for_kids: kids.value, ...(usesEpisodeCast() ? { illustrated_mascot: mascot.value } : {}), ...(youtube ? { long_per_week: week } : {}) }); }
      catch (error) { status.textContent = M.loadFailure(error); return; }
      toast('Settings saved.'); await reload();
    }, 'primary', { 'aria-label': `Save the settings of ${M.channelName(channel)}` });
    if (asTiles) {
      // 2.4.0: the board's four tiles. Fields the board does not draw (look id, aspect, frame rate, voice notes) stay in
      // "More settings" under them, so nothing a channel has today goes away. Save sends them all, as today.
      const saveV2 = V2.gold('Save', () => save.click(), { 'aria-label': `Save the settings of ${M.channelName(channel)}` });
      save.removeAttribute('aria-label'); save.hidden = true;
      const archive = V2.outline('Archive', async () => {
        const ok = await confirmDrawn('archive', { name: M.channelName(channel), legacy: { title: 'Archive this channel?', message: `${M.channelName(channel)} leaves the rotation. Its history is kept and you can restore it.`, confirmLabel: 'Archive', danger: false } });
        if (!ok) return;
        await send(`/channels/${channel.id}/archive`); toast('Channel archived.'); await reload();
      }, { 'aria-label': `Archive ${M.channelName(channel)}` });
      const conn = channel.platform === 'youtube' ? youtubeConnectionGroup(channel) : SOCIAL_NAMES[channel.platform] ? socialConnectionGroup(channel) : null;
      return V2.channelSettings([
        { title: 'Look', key: 'look', rows: [['Style', pack], ['Renderer', renderer], usesEpisodeCast() || channel.illustrated_mascot ? ['Mascot', mascot] : null] },
        { title: 'Sound', key: 'sound', rows: [['Voice', voice]] },
        { title: 'Audience', key: 'audience', rows: [['Made for kids', kids], ['Posts a week', postWeek ? V2.stepper(postWeek, 'post a week') : el('span', { class: 'sc2-dim', text: 'One a day' }), { 'data-cadence': '' }],
          youtube ? ['Long videos a week', V2.stepper(longWeek, 'long video a week')] : null] },
        conn ? { title: M.platformName(channel.platform), key: 'connection', body: conn.body } : null],
      { start: [archive, deleteChannelButton(channel)], end: [status, save, saveV2] },
      [group({ title: 'More settings', description: 'The rest of how this channel\'s videos look and sound.' }, [
        row({ title: 'Look', description: 'A Studio video look id. Leave it empty to let the Editor choose.', control: look, stack: true }),
        row({ title: 'Aspect', control: aspect }),
        row({ title: 'Frame rate', description: '60 is smoother for fast motion and takes about twice as long to render.', control: fps }),
        row({ title: 'Voice notes', description: 'The Script Writer follows these.', control: notes, stack: true })])]);
    }
    return [
      group({ title: 'How its videos look', description: 'The Editor renders this channel\'s videos in its style pack, look and aspect.' }, [
        row({ title: 'Style pack', description: 'Applied when the team picks a topic. Choose a built-in style or an approved custom pack.', control: pack }),
        mascotRow,
        row({ title: '3D renderer', description: status3d?.blender?.supported ? `For glossy 3D packs. three.js is built in and fast; Blender ${status3d.blender.version} is installed here: softer light, much slower.` : 'For glossy 3D packs. three.js is built in. Blender isn\'t installed on this computer, so it cannot be picked.', control: renderer }),
        row({ title: 'Look', description: 'A Studio video look id. Leave it empty to let the Editor choose.', control: look, stack: true }),
        row({ title: 'Aspect', control: aspect }),
        row({ title: 'Frame rate', description: '60 is smoother for fast motion and takes about twice as long to render. Shorts and most explainers look fine at 30.', control: fps })]),
      group({ title: 'How it sounds', description: 'The Script Writer follows the voice notes; the narrator voice reads every video.' }, [
        row({ title: 'Voice notes', control: notes, stack: true }),
        row({ title: 'Narrator voice', description: voices ? 'The voice that narrates every video on this channel.' : 'The Kokoro voice that narrates every video on this channel. Left empty, the first narrated video sets it.', control: voice, stack: true })]),
      group({ title: 'Audience and cadence' }, [
        row({ title: 'Made for kids', description: 'Answer honestly: YouTube asks this for every upload. A post can answer for itself. Blocky world videos draw children and cannot be prepared until this is set here or on the post. On YouTube, made-for-kids videos have comments and personalised ads turned off (general knowledge, not checked).', control: kids }),
        postWeek ? null : row({ title: 'Cadence', description: `The team makes about one post a day per channel and brings each one to you. ${niche ? `Its niche, ${niche.name}, has ${niche.slots ?? 0} posting slot${niche.slots === 1 ? '' : 's'}; slots move with the scoreboard.` : ''}`.trim(),
          control: pill('Once a day', 'muted'), attrs: { 'data-cadence': '' } }),
        postWeek ? row({ title: 'Posts a week', description: 'The team plans within it, and hands-off posting stops at it. Long videos are counted apart.', control: postWeek, attrs: { 'data-cadence': '' } }) : null,
        youtube ? row({ title: 'Long videos a week', description: 'Longer videos in chapters, on top of the daily Shorts. The team plans within it, and each plan comes to you before it renders.', control: longWeek }) : null]),
      status, el('div', { class: 'sc-actions' }, [save])];
  }

  // Delete (host feature studio_channel_delete): the desktop asks first, naming the channel; a post on its way refuses it.
  function deleteChannelButton(channel) {
    if (!features.studio_channel_delete) return null;
    const name = M.channelName(channel), item = { id: String(channel.id), name }, attrs = { 'aria-label': `Delete ${name}`, 'data-delete-channel': '' };
    if (!v2) return btn('Delete', () => deleteItem('channel', item), 'quiet danger', attrs);
    const node = V2.outline('Delete', () => deleteItem('channel', item), attrs);
    node.classList.add('sc2-red');
    return node;
  }

  function channelStatusGroup(channel) {
    const state = M.channelState(channel), name = M.channelName(channel);
    const warning = channel.paused && channel.status !== 'archived' ? (M.warningFor(channel.id, data.findings) || 'The platform sent a warning.') : '';
    const controls = [pill(state.label, state.tone)];
    if (channel.status === 'archived') controls.push(btn('Restore', async () => { await send(`/channels/${channel.id}/restore`); toast('Channel restored.'); await reload(); }, 'quiet', { 'aria-label': `Restore ${name}` }));
    else {
      if (warning) controls.push(btn('Resolve warning', () => resolveWarning(channel.id, name), '', { 'aria-label': `Resolve warning for ${channel.handle}` }));
      controls.push(btn('Archive', async () => {
        const ok = await confirmDrawn('archive', { name, legacy: { title: 'Archive this channel?', message: `${name} leaves the rotation. Its history is kept and you can restore it.`, confirmLabel: 'Archive', danger: false } });
        if (!ok) return;
        await send(`/channels/${channel.id}/archive`); toast('Channel archived.'); await reload();
      }, 'quiet', { 'aria-label': `Archive ${name}` }));
    }
    const remove = deleteChannelButton(channel);
    if (remove) controls.push(remove);
    const niche = data.niches.find(n => n.id === channel.niche_id);
    return group({ title: 'Channel', description: 'A channel you created yourself. Kairos never creates accounts.' }, [
      row({ icon: avatar(channel), title: channel.handle,
        description: `${M.platformName(channel.platform)}${niche ? `, niche ${niche.name}` : ''}` + (channel.status === 'archived' ? '' : `; ${M.channelLookText(channel, data.styles?.available)}`) + (channel.archive_reason ? `. ${channel.archive_reason}` : ''),
        below: warning ? el('div', { class: 'sc-warning', role: 'alert' }, [el('strong', { text: 'Platform warning: ' }), warning]) : null,
        control: controls, cls: warning ? 'sc-row-warning' : '', attrs: { 'data-channel-id': channel.id } })]);
  }

  function settingsView(channel) {
    // 2.4.0: the platform warning already shows above the chips, with Resolve; Archive sits under the tiles.
    if (v2 && channel.status !== 'archived') return lookForm(channel, true);
    if (channel.status === 'archived') return [channelStatusGroup(channel), note('An archived channel keeps its history. Restore it to change its settings.')];
    return [channelStatusGroup(channel), ...(SOCIAL_NAMES[channel.platform] ? [socialConnectionGroup(channel)] : []),
      ...(channel.platform === 'youtube' ? [youtubeConnectionGroup(channel)] : []), ...lookForm(channel)];
  }

  // -- pipeline --------------------------------------------------------------------------------

  // The board of every channel, or of one (its posts and its niche's topics).
  function pipelineView(channel = null) {
    const items = M.channelItems(data.items, channel);
    const columns = M.boardColumns(items);
    if (!items.length) return [empty(channel ? 'Nothing in this channel\'s pipeline yet. Its topics and posts appear here as the team works.' : 'No ideas in the pipeline yet. Topics and posts appear here as the team works.')];
    return [el('div', { class: 'sc-board', role: 'list', 'aria-label': 'Pipeline' }, columns.map(column =>
      el('section', { class: 'sc-col', role: 'listitem', 'data-column': column.id, 'aria-label': `${column.title}, ${column.items.length}` }, [
        el('h3', { class: 'sc-col-title' }, [column.title, el('span', { class: 'sc-count', text: String(column.items.length) })]),
        ...(column.items.length ? column.items.map(card) : [el('p', { class: 'sc-none', text: 'Nothing here.' })])])))];
  }
  function card(item) {
    const flags = M.cardFlags(item);
    const where = [item.niche_name, item.platform ? M.platformName(item.platform) : null].filter(Boolean).join(' · ');
    const node = el('button', { type: 'button', class: `sc-item${item.overdue ? ' is-overdue' : ''}`, 'data-item': `${item.kind}-${item.id}`,
      'aria-label': `${item.title}, ${where}` }, [
      el('span', { class: 'sc-item-title', text: item.title }), el('span', { class: 'sc-item-meta', text: where }),
      el('span', { class: 'sc-item-foot' }, [el('span', { text: M.ownerName(item.owner) }), el('span', { text: M.formatAge(item.age_h) })]),
      flags.length ? el('span', { class: 'sc-item-flags' }, flags.map(([t, tone]) => pill(t, tone))) : null]);
    node.addEventListener('click', () => openDetails(item, node));
    return node;
  }

  async function openDetails(item, opener) {
    const body = el('div', { class: 'sc-dialog' }, [el('p', { role: 'status', text: 'Loading...' })]);
    const dialog = openPanelDialog({ title: item.title, body, className: 'sc-dialog-panel', opener });
    const facts = [['Step', `${item.step} (${M.ownerName(item.owner)})`], ['Age', M.formatAge(item.age_h)], ['Niche', item.niche_name]];
    if (item.platform) facts.push(['Channel', M.platformName(item.platform)]);
    const factRows = () => group({}, facts.filter(f => f[1]).map(([k, v]) => row({ title: k, control: el('span', { class: 'set-mono', text: v }) })));
    if (item.overdue) facts.push(['Overdue', M.overdueText(item)]);
    if (item.kind === 'topic') {
      facts.push(['Source', item.source || '']);
      body.replaceChildren(factRows(), note('A topic the Researcher found. The Evaluator picks which ones get made.'));
      return;
    }
    let post;
    try { post = await get(`/posts/${item.id}`); } catch (error) { body.replaceChildren(el('p', { role: 'alert', text: M.loadFailure(error) })); return; }
    if (!dialog.backdrop.isConnected) return;
    const parts = [factRows(), postBody(post)];
    if (post.reject_reason) parts.push(note(`Rejected: ${post.reject_reason}`));
    const actions = [];
    if (post.state === 'rejected') actions.push(btn('Redraft', async () => { await send(`/posts/${post.id}/redraft`); dialog.close(); toast('Sent back to drafting.'); await reload(); }, 'primary'));
    if (post.state === 'awaiting_approval') actions.push(btn('Go to Approvals', () => { dialog.close(); select('approvals'); }, 'primary'));
    if (post.state === 'approved') {
      const link = textInput('Link to the live post', { placeholder: 'https://' });
      const listed = data.pub?.items.find(i => i.post_id === post.id);
      if (listed?.prep_id) actions.push(btn('Open in Publishing', () => { dialog.close(); select('publishing'); preparedDialog(listed); }, 'primary'));
      else actions.push(btn('Prepare post', async () => { dialog.close(); await prepareItem({ post_id: post.id }); select('publishing'); }, 'primary'));
      if (post.platform === 'youtube' && !post.direct_post_blocker) {
        actions.push(btn('Post to YouTube', async () => {
          const privacy = data.ytPost?.privacy || 'private';
          const ok = await confirmDrawn('youtube', { name: post.title, privacy, legacy: { title: 'Post to YouTube?', message: `"${post.title}" is uploaded exactly as approved, as ${privacy}, with YouTube's AI-content label. YouTube may keep it private until your Google project passes its API audit.`, confirmLabel: 'Post to YouTube', danger: false } });
          if (!ok) return;
          const out = await send(`/posts/${post.id}/publish-youtube`);
          dialog.close(); toast(M.publishText(out)); await reload();
        }, 'primary'));
      } else if (post.platform === 'youtube' && post.direct_post_blocker) {
        parts.push(note(`Posting straight to YouTube: ${post.direct_post_blocker}`));
      }
      parts.push(note('Prepare post assembles it for its platform; Publishing opens the upload page and fills it for you. After you posted it, paste the link here to mark it posted.'),
        group({}, [row({ title: 'Mark as posted', description: 'Needed before you can import its numbers.', control: [link, btn('Mark posted', async () => {
          if (!link.value.trim()) { toast('Paste the link to the post.', 'error'); return; }
          await send(`/posts/${post.id}/posted`, { url: link.value.trim() }); dialog.close(); toast('Marked as posted.'); await reload();
        })], stack: true })]));
    }
    if (post.state === 'posted') {
      parts.push(group({}, [row({ title: 'Posted', description: post.posted_url || '', control: pill(`${(post.metrics || []).length} number sets`, 'muted') })]));
    }
    if (actions.length) parts.push(el('div', { class: 'sc-actions' }, actions));
    body.replaceChildren(...parts);
  }

  // The preview shared by approval cards and the details dialog.
  function postBody(post) {
    const label = M.aiLabel(post.platform), link = M.renderLink(post.render_ref);
    const renderNode = !link ? el('span', { class: 'sc-dim', text: 'No render yet' })
      : link.href ? el('a', { href: link.href, text: link.label, ...(link.external ? { target: '_blank', rel: 'noopener noreferrer' } : {}) })
      : el('span', { text: link.label });
    const made = M.postFormatText(post);
    return el('div', { class: 'sc-preview' }, [
      post.pick_reason ? el('div', { class: 'sc-block' }, [el('h4', { text: 'Why this topic' }), el('p', { class: 'sc-text', text: post.pick_reason })]) : null,
      made ? el('div', { class: 'sc-block', 'data-post-format': '' }, [el('h4', { text: 'Format' }), el('p', { class: 'sc-text', text: made })]) : null,
      el('div', { class: 'sc-block' }, [el('h4', { text: 'Caption' }), el('p', { class: 'sc-text', text: post.caption || 'No caption yet.' })]),
      post.tags ? el('div', { class: 'sc-block' }, [el('h4', { text: 'Tags' }), el('p', { class: 'sc-text', text: post.tags })]) : null,
      post.thumbnail ? el('div', { class: 'sc-block' }, [el('h4', { text: 'Thumbnail' }), el('p', { class: 'sc-text', text: post.thumbnail })]) : null,
      M.kidsText(post.made_for_kids) ? el('div', { class: 'sc-block', 'data-post-kids': '' }, [el('h4', { text: 'Made for kids' }), el('p', { class: 'sc-text', text: M.kidsText(post.made_for_kids) })]) : null,
      post.long_form ? el('div', { class: 'sc-block', 'data-post-chapters': '' }, [el('h4', { text: 'Chapters (added to the YouTube description)' }),
        el('p', { class: 'sc-text', text: post.chapters || 'The chapter list comes with the render.' })]) : null,
      el('div', { class: 'sc-block' }, [el('h4', { text: 'Script' }), el('p', { class: 'sc-text', text: post.script_ref || 'No script yet.' })]),
      el('div', { class: 'sc-block' }, [el('h4', { text: 'Video' }), renderNode]),
      el('div', { class: 'sc-block', 'data-ai-label': label.required ? 'required' : 'none' }, [el('h4', { text: 'AI label' }),
        el('p', { class: 'sc-text' }, [pill(label.required ? 'Required' : 'Not needed', label.required ? 'accent' : 'muted'), ' ', label.text])])]);
  }

  // -- publishing (Prepare post and the dashboard) -------------------------------------------------

  // Open upload page: the desktop app opens the platform's page in a Browse tab on the person's own sign-in and fills
  // it, stopping before the final button. Without the desktop app the checklist is the way.
  async function openUpload(item) {
    const browse = window.jarvis?.browse;
    if (!browse?.preparePost) { toast('Open upload page needs the Kairos desktop app. The checklist has everything to post it by hand.', 'error'); return; }
    const out = await browse.preparePost(item.prep_id);
    if (!out?.ok) { toast(out?.reason || 'Kairos could not open the upload page.', 'error'); return; }
    toast(`Kairos is filling the ${M.platformName(item.platform)} page. Check it, then press ${M.POST_BUTTONS[item.platform]} yourself.`);
    try { const { switchMode } = await import('./app.js'); await switchMode('browse'); } catch { /* stays here; the tab is open in Browse */ }
  }

  // Check this file: the delivery checks on a render made before Kairos checked finished files. It can take a minute.
  async function checkRender(item) {
    toast('Checking the video file. This can take a minute.');
    const out = await send(`/posts/${item.post_id}/check-render`);
    toast(out.blocker || `The video file passed its checks. ${out.audio_note}`, out.blocker ? 'error' : undefined);
    await reload();
  }

  async function prepareItem(item, schedule) {
    const prep = await send(`/posts/${item.post_id}/prepare`, schedule ? { schedule_at: schedule } : {});
    toast(M.prepareText(prep));
    await reload();
    return prep;
  }

  async function postToYouTube(item) {
    const privacy = data.ytPost?.privacy || 'private';
    const ok = await confirmDrawn('youtube', { name: item.title, privacy, legacy: { title: 'Post to YouTube?', message: `"${item.title}" is uploaded exactly as approved, as ${privacy}, with YouTube's AI-content label${item.scheduled_at ? `, scheduled for ${M.timeText(item.scheduled_at)}` : ''}. YouTube may keep it private until your Google project passes its API audit.`, confirmLabel: 'Post to YouTube', danger: false } });
    if (!ok) return;
    toast(M.publishText(await send(`/posts/${item.post_id}/publish-youtube`))); await reload();
  }

  async function postToInstagram(item) {
    const ok = await confirmDrawn('instagram', { name: item.title, legacy: { title: 'Post to Instagram?', message: `"${item.title}" goes out now as a Reel, exactly as approved, through your own Meta app, with Meta's AI label. Instagram's API has no schedule.`, confirmLabel: 'Post to Instagram', danger: false } });
    if (!ok) return;
    const out = await send(`/posts/${item.post_id}/publish-instagram`);
    toast(out.state === 'posted' ? `Posted on Instagram.${out.note ? ` ${out.note}` : ''}` : out.note); await reload();
  }

  // Post to TikTok: TikTok's own rules for apps that post for a creator. The creator's name; who can see it, picked by the
  // person each time (no default; only Only you while the app is unaudited); comments, Duet and Stitch off until turned on
  // (greyed out when the account has them off); the Music Usage Confirmation; a note that processing takes a few minutes.
  async function tiktokPostDialog(item) {
    const body = el('div', { class: 'sc-dialog sc-tiktok-post' }, [el('p', { role: 'status', text: 'Asking TikTok for this account\'s options...' })]);
    const status = el('p', { class: 'set-error', role: 'alert' });
    let form = null;
    const privacy = el('select', { 'aria-label': 'Who can see this video' });
    const toggles = {};
    const consent = el('input', { type: 'checkbox', 'aria-label': 'I agree to TikTok\'s Music Usage Confirmation' });
    const post = btn('Post to TikTok', async () => {
      status.textContent = '';
      if (!privacy.value) { status.textContent = 'Choose who can see it.'; return; }
      if (!consent.checked) { status.textContent = 'Agree to TikTok\'s Music Usage Confirmation first.'; return; }
      let out;
      try {
        out = await send(`/posts/${item.post_id}/publish-tiktok`, { privacy_level: privacy.value, allow_comment: toggles.comment.checked,
          allow_duet: toggles.duet.checked, allow_stitch: toggles.stitch.checked, consent: true });
      } catch (error) { status.textContent = M.loadFailure(error); return; }
      dialog.close(); toast(out.state === 'posted' ? 'Posted on TikTok.' : out.note); await reload();
    }, 'primary', { disabled: '' });
    const dialog = openPanelDialog({ title: `Post to TikTok: ${item.title}`, className: 'sc-dialog-panel', body, footer: el('div', {}, [post]) });
    try { form = await get(`/posts/${item.post_id}/tiktok-post-form`); } catch (error) { body.replaceChildren(el('p', { role: 'alert', text: M.loadFailure(error) })); return; }
    privacy.replaceChildren(el('option', { value: '', text: 'Choose who can see it' }), ...form.privacy_options.map(o => el('option', { value: o.value, text: o.name })));
    privacy.value = '';
    const interaction = (key, label) => {
      const box = el('input', { type: 'checkbox', 'aria-label': `Allow ${label}` });
      box.checked = false; box.disabled = !!form.interactions[key].disabled; toggles[key] = box;
      return row({ title: `Allow ${label}`, description: box.disabled ? `Off in this TikTok account's settings.` : '', control: box });
    };
    body.replaceChildren(...[
      form.blockers.length ? el('div', { class: 'sc-warning', role: 'alert' }, [el('strong', { text: 'Cannot post through the API now: ' }), form.blockers.join(' ')]) : null,
      note(`Posting as ${form.creator.nickname || form.creator.username} (@${form.creator.username}). ${form.audit_note}`.trim()),
      group({}, [row({ title: 'Who can see this video', control: privacy }), interaction('comment', 'comments'), interaction('duet', 'Duet'), interaction('stitch', 'Stitch'),
        row({ title: 'Caption', description: form.caption || '(none)', stack: true }),
        row({ title: 'AI-generated content', description: 'On: TikTok labels this video as AI-generated.', control: pill('On', 'accent') }),
        row({ title: form.consent, control: consent, attrs: { 'data-tiktok-consent': '' } })]),
      el('p', { class: 'sc-dim', text: form.processing_note }), status].filter(Boolean));
    if (!form.blockers.length) post.removeAttribute('disabled');
  }

  function markPostedDialog(item) {
    const link = textInput('Link to the live post', { placeholder: 'https://', maxlength: '500' });
    const status = el('p', { class: 'set-error', role: 'alert' });
    const save = btn('Mark posted', async () => {
      status.textContent = '';
      if (!link.value.trim()) { status.textContent = 'Paste the link to the post.'; return; }
      try { await send(`/posts/${item.post_id}/posted`, { url: link.value.trim() }); } catch (error) { status.textContent = M.loadFailure(error); return; }
      dialog.close(); toast('Marked as posted. Its numbers can be tracked now.'); await reload();
    }, 'primary');
    const dialog = openPanelDialog({ title: `Mark posted: ${item.title}`, className: 'sc-dialog-panel', footer: el('div', {}, [save]),
      body: el('div', { class: 'sc-dialog' }, [note(`After you pressed ${M.POST_BUTTONS[item.platform]} on ${M.platformName(item.platform)}, paste the post's link.`),
        group({}, [row({ title: 'Live link', control: link, stack: true })]), status]) });
    link.focus();
  }

  function scheduleDialog(item) {
    const when = el('input', { type: 'datetime-local', 'aria-label': 'When to post', value: M.scheduleValue(item.scheduled_at) });
    const status = el('p', { class: 'set-error', role: 'alert' });
    const save = btn('Save schedule', async () => {
      status.textContent = '';
      const at = M.parseSchedule(when.value);
      if (!at) { status.textContent = 'Choose a date and time.'; return; }
      try { await send(`/posts/${item.post_id}/schedule`, { at }); } catch (error) { status.textContent = M.loadFailure(error); return; }
      dialog.close(); toast(`Scheduled for ${M.timeText(at)}.`); await reload();
    }, 'primary');
    const clear = item.scheduled_at ? btn('Clear schedule', async () => { await send(`/posts/${item.post_id}/schedule`, { at: null }); dialog.close(); toast('Schedule cleared.'); await reload(); }, 'quiet') : null;
    const how = item.platform === 'youtube' ? 'With YouTube posting connected, YouTube publishes it at this time. On the upload page you set it under Visibility.'
      : item.platform === 'tiktok' ? 'You set it on TikTok\'s page under Schedule; the checklist reminds you.' : 'Instagram on the web posts at once: press Share at this time, or schedule it in Meta Business Suite.';
    const dialog = openPanelDialog({ title: `Schedule: ${item.title}`, className: 'sc-dialog-panel', footer: el('div', { class: 'sc-actions' }, [save, clear]),
      body: el('div', { class: 'sc-dialog' }, [note(how), group({}, [row({ title: 'When', control: when })]), status]) });
  }

  function itemActions(item, { inDialog = false, close = () => {} } = {}) {
    const out = [], label = `${item.title} on ${M.platformName(item.platform)}`;
    const after = fn => async () => { close(); await fn(); };
    // The delivery checks on the file that would go out: a file with problems, or one never checked, is not posted.
    const held = item.render_check && item.render_check.state !== 'ok';
    if (item.render_check?.state === 'unchecked') out.push(btn('Check this file', after(() => checkRender(item)), 'primary', { 'aria-label': `Check the video file of ${label}`, 'data-check-render': '' }));
    if (item.state === 'awaiting_approval') out.push(btn('Go to Approvals', after(() => select('approvals')), 'primary', { 'aria-label': `Go to Approvals for ${label}` }));
    if (item.state === 'approved' && !held) out.push(btn('Prepare post', after(() => prepareItem(item)), 'primary', { 'aria-label': `Prepare ${label}` }));
    if (['prepared', 'waiting_for_you', 'failed'].includes(item.state)) {
      const blocked = item.problems?.length || held;
      const apiPending = item.fill?.stage === 'api_pending';   // sent through TikTok's API, waiting for its link
      if (item.platform === 'youtube' && item.routes?.includes('api') && !blocked) out.push(btn('Post to YouTube', after(() => postToYouTube(item)), 'primary', { 'aria-label': `Post ${label} to YouTube` }));
      if (item.platform === 'tiktok' && item.routes?.includes('api') && !blocked && !apiPending) out.push(btn('Post to TikTok', after(() => tiktokPostDialog(item)), 'primary', { 'aria-label': `Post ${label} to TikTok` }));
      if (item.platform === 'instagram' && item.routes?.includes('api') && !blocked) out.push(btn('Post to Instagram', after(() => postToInstagram(item)), 'primary', { 'aria-label': `Post ${label} to Instagram` }));
      if (apiPending) {
        out.push(btn('Mark posted', after(() => markPostedDialog(item)), 'primary', { 'aria-label': `Mark ${label} posted` }));
        if (!inDialog) out.push(btn('Checklist', () => preparedDialog(item), '', { 'aria-label': `Checklist for ${label}` }));
        return out;
      }
      if (!blocked) out.push(btn(item.state === 'waiting_for_you' ? 'Open upload page again' : 'Open upload page', after(() => openUpload(item)), item.routes?.includes('api') ? '' : 'primary', { 'aria-label': `Open the upload page for ${label}` }));
      if (!inDialog) out.push(btn('Checklist', () => preparedDialog(item), '', { 'aria-label': `Checklist for ${label}` }));
      out.push(btn('Schedule', after(() => scheduleDialog(item)), 'quiet', { 'aria-label': `Schedule ${label}` }));
      out.push(btn('Mark posted', after(() => markPostedDialog(item)), 'quiet', { 'aria-label': `Mark ${label} posted` }));
      if (item.state === 'failed' || blocked) out.push(btn('Prepare again', after(() => prepareItem(item)), 'quiet', { 'aria-label': `Prepare ${label} again` }));
    }
    if (item.state === 'posted' && item.posted_url) out.push(el('a', { class: 'btn quiet', href: item.posted_url, target: '_blank', rel: 'noopener noreferrer', text: 'Open post', 'aria-label': `Open the live post of ${label}` }));
    return out;
  }

  // The prepared post: the file, the text as it goes on the page, the AI label, cover, schedule and the checklist.
  async function preparedDialog(item) {
    const body = el('div', { class: 'sc-dialog sc-prepared' }, [el('p', { role: 'status', text: 'Loading...' })]);
    const dialog = openPanelDialog({ title: `${M.platformName(item.platform)}: ${item.title}`, body, className: 'sc-dialog-panel' });
    let prep;
    try { prep = await get(`/preparations/${item.prep_id}`); } catch (error) { body.replaceChildren(el('p', { role: 'alert', text: M.loadFailure(error) })); return; }
    const pkg = prep.package || {}, file = pkg.file || {}, fill = prep.fill || {};
    const copyable = (title, text) => el('div', { class: 'sc-block' }, [el('h4', { text: title }), el('p', { class: 'sc-text', text }),
      btn('Copy', async () => { await navigator.clipboard.writeText(text); toast(`${title} copied.`); }, 'quiet sc-copy', { 'aria-label': `Copy the ${title.toLowerCase()}` })]);
    const filled = new Set(fill.filled || []), missing = new Set(fill.missing || []);
    const stateOf = c => c.by !== 'kairos' ? ['You', 'muted'] : filled.has(c.key) ? ['Filled', 'ok'] : missing.has(c.key) ? ['Not found, do it yourself', 'warn'] : ['Kairos', 'accent'];
    body.replaceChildren(...[
      pkg.problems?.length ? el('div', { class: 'sc-warning', role: 'alert' }, [el('strong', { text: 'Fix before posting: ' }), pkg.problems.join(' ')]) : null,
      prep.error ? el('div', { class: 'sc-warning', role: 'alert' }, [el('strong', { text: 'Failed: ' }), prep.error]) : null,
      el('div', { class: 'sc-post-pills' }, [pill(M.stateLabel(item.state), M.stateTone(item.state)), pill(item.handle, 'muted'),
        pkg.ai_label ? pill(`${pkg.ai_label.name}: on`, 'accent') : null]),
      el('div', { class: 'sc-preview' }, [
        el('div', { class: 'sc-block' }, [el('h4', { text: 'Video' }), el('p', { class: 'sc-text', text: `${file.name || ''}, ${file.aspect || 'aspect unknown'}${file.seconds ? `, ${M.clock(file.seconds)}` : ''}${file.approved_file === false ? ' (the editor\'s export of the version you approved)' : ''}` })]),
        ...Object.entries(pkg.text || {}).map(([key, text]) => copyable(M.FILL_NAMES[key] || key, text)),
        pkg.hashtags_left_out?.length ? el('p', { class: 'sc-dim', text: `Left out (over ${M.platformName(item.platform)}'s hashtag count): ${pkg.hashtags_left_out.join(' ')}` }) : null,
        el('div', { class: 'sc-block' }, [el('h4', { text: pkg.cover?.name || 'Cover' }), el('p', { class: 'sc-text', text: pkg.cover?.file ? `${pkg.cover.file}${pkg.cover.what ? `: ${pkg.cover.what}` : ''}` : 'Pick a frame on the page.' })]),
        el('div', { class: 'sc-block' }, [el('h4', { text: 'Schedule' }), el('p', { class: 'sc-text', text: prep.scheduled_at ? M.timeText(prep.scheduled_at) : 'Not scheduled: it goes out when you post it.' })])]),
      el('h4', { class: 'sc-check-title', text: 'Checklist' }),
      el('ol', { class: 'sc-checklist', 'aria-label': 'Checklist' }, (pkg.checklist || []).map(c => {
        const [text, tone] = stateOf(c);
        return el('li', { class: `sc-check by-${c.by}`, 'data-check': c.key }, [pill(text, tone), el('span', { text: c.text })]);
      })),
      M.fillText(fill) ? note(M.fillText(fill)) : null,
      el('p', { class: 'sc-dim', text: pkg.rules_note || '' }),
      el('div', { class: 'sc-actions' }, itemActions(item, { inDialog: true, close: () => dialog.close() }))].filter(Boolean));
  }

  function publishRow(item) {
    const label = `${item.title} on ${M.platformName(item.platform)}`;
    const node = el('article', { class: `sc-pub sc-pub-${item.state}`, 'data-pub': item.post_id, 'aria-label': label }, [
      el('header', { class: 'sc-post-head' }, [
        el('h3', { class: 'sc-post-title', text: item.title }),
        el('div', { class: 'sc-post-pills' }, [pill(M.stateLabel(item.state), M.stateTone(item.state)), platformTag(item.platform),
          el('span', { class: 'sc-dim', text: item.handle }), item.long_form ? pill('Long video', 'muted') : null])]),
      el('p', { class: 'sc-pub-when', text: M.whenText(item) }),
      el('p', { class: `sc-pub-next by-${item.next.who}`, text: M.nextText(item.next) }),
      item.state === 'waiting_for_you' && M.fillText(item.fill) ? el('p', { class: 'sc-dim', text: M.fillText(item.fill) }) : null,
      item.posted_url ? el('p', { class: 'sc-dim sc-pub-link' }, [el('a', { href: item.posted_url, target: '_blank', rel: 'noopener noreferrer', text: item.posted_url })]) : null,
      el('div', { class: 'sc-actions' }, itemActions(item))]);
    return node;
  }

  let pubFilter = 'all', pubWeek = null;
  const pubFailed = () => [el('p', { role: 'alert', class: 'sc-error', text: 'The publishing dashboard did not load. Try again in a moment.' }), btn('Try again', reload)];

  // How one channel's posts leave Kairos, one row per route (data-publish-route). Prepare post works on every platform;
  // YouTube adds direct posting through the person's own Google project; TikTok and Instagram add their official API
  // through the person's own app (first choice once the channel is connected) and page-read numbers as the fallback.
  function publishRoutesGroup(channel) {
    const rows = [row({ title: 'Prepare post', attrs: { 'data-publish-route': 'prepare' }, control: pill('Every post', 'ok'),
      description: `Kairos assembles each approved post for ${M.platformName(channel.platform)} and fills its upload page in the Kairos Browser. You press ${M.POST_BUTTONS[channel.platform] || 'Post'} yourself.` })];
    if (channel.platform === 'youtube') {
      const p = data.ytPost, link = p?.channels?.find(c => c.channel_id === channel.id), [label, tone] = link ? M.linkState(link) : M.connectionState(p);
      rows.push(row({ title: 'Post straight to YouTube', description: link ? M.linkText(link) : M.postingText(p), attrs: { 'data-publish-route': 'youtube-api' }, control: [pill(label, tone),
        btn('Settings', () => go(channel.id, 'settings'), 'quiet', { 'aria-label': `Open the YouTube connection of ${M.channelName(channel)}` })] }));
    }
    const official = SOCIAL_NAMES[channel.platform];
    let connected = false;
    if (official) {
      const app = data.social?.apps?.[channel.platform];
      const conn = (data.social?.connections || []).find(c => c.channel_id === channel.id) || null;
      connected = !!conn?.connected;
      const [label, tone] = !app ? ['Unknown', 'muted'] : connected ? [`Connected as ${conn.account}`, 'ok'] : conn ? ['Needs reconnecting', 'warn'] : app.configured ? ['Not connected', 'muted'] : ['No app yet', 'muted'];
      const description = channel.platform === 'tiktok'
        ? `Post to TikTok through your own TikTok app, first choice once connected; you choose who can see each post. ${app?.audited ? '' : 'Until TikTok audits the app, posts are Only you, on a private account.'} Numbers come from TikTok's API.`
        : 'Post approved Reels through your own Meta app, first choice once connected, with Meta\'s AI label. Insights come back as official numbers.';
      rows.push(row({ title: `Post straight to ${official}`, description, attrs: { 'data-publish-route': `${channel.platform}-api` }, control: [pill(label, tone),
        btn(connected || app?.configured ? 'Settings' : 'Connections', () => (connected || app?.configured ? go(channel.id, 'settings') : go('lib:connections')), 'quiet',
          { 'aria-label': `Open the ${official} connection of ${M.channelName(channel)}` })] }));
    }
    const reads = data.pub?.page_reads?.platforms?.[channel.platform];
    if (reads) rows.push(row({ title: `${reads.name} numbers`, description: connected ? `Not needed: this channel's numbers come from ${official}'s API. Page reads stay as the fallback if you disconnect.` : M.pageReadText(reads), attrs: { 'data-publish-route': 'page-reads' },
      control: [pill(connected ? 'Fallback' : reads.on ? 'On' : 'Off', connected ? 'muted' : reads.on ? 'ok' : 'muted'), btn('Connections', () => go('lib:connections'), 'quiet', { 'aria-label': `Open ${reads.name} connections` })] }));
    return group({ title: 'How posts go out', description: 'Nothing is posted without you.', cls: 'sc-routes' }, rows);
  }

  // Every post (of every channel, or of one) with its state, schedule, link and next action.
  function publishingView(channel = null) {
    const pub = data.pub;
    if (!pub) return pubFailed();
    const all = M.forChannel(pub.items, channel?.id ?? null);
    const counts = {}; for (const i of all) counts[i.state] = (counts[i.state] || 0) + 1;
    const toPost = M.filterItems(all, 'to_post').length;
    const chips = [{ id: 'all', label: 'All', count: all.length }, ...(toPost ? [{ id: 'to_post', label: 'To post', count: toPost }] : []), ...M.stateCounts(counts)];
    if (!chips.some(f => f.id === pubFilter)) pubFilter = 'all';
    const filters = el('div', { class: 'sc-filters', role: 'group', 'aria-label': 'Show posts' }, chips.map(f =>
      btn(`${f.label} ${f.count}`, () => { pubFilter = f.id; draw(); }, pubFilter === f.id ? 'is-on' : 'quiet', { 'aria-pressed': String(pubFilter === f.id), 'data-filter': f.id })));
    const intro = note('Every post, its state and what happens next. Prepare post assembles it for its platform; Open upload page fills the page in the Kairos Browser and stops before Post, which you press yourself.');
    const items = M.filterItems(all, pubFilter);
    const out = [...(channel ? [publishRoutesGroup(channel)] : []), intro, el('div', { class: 'sc-bar sc-pub-bar' }, [filters])];
    if (!all.length) return [...out, empty(channel ? 'No posts on this channel yet. They appear here from the first draft to the live link.' : 'No posts yet. They appear here from the first draft to the live link.')];
    if (!items.length) out.push(empty('No posts in this state.'));
    out.push(...items.map(publishRow));
    return out;
  }

  // The week calendar of every channel, or of one: each post on the day it is scheduled, posted or made.
  function calendarView(channel = null) {
    const pub = data.pub;
    if (!pub) return pubFailed();
    pubWeek ??= pub.this_week;
    const items = M.forChannel(pub.items, channel?.id ?? null);
    const days = M.weekDays(pubWeek), byDay = M.itemsByDay(items, pubWeek);
    const today = M.addDays(Date.now() / 1000, 0);
    return [
      note(channel ? `${M.channelName(channel)}: every post on its day. Open one for its checklist or details.` : 'Every channel\'s posts on their day. Open one for its checklist or details.'),
      el('div', { class: 'sc-week-nav' }, [
        btn('Previous week', () => { pubWeek = M.addDays(pubWeek, -7); draw(); }, 'quiet', { 'aria-label': 'Previous week' }),
        el('h3', { class: 'sc-week-title', text: M.weekLabel(pubWeek, pub.this_week) }),
        pubWeek !== pub.this_week ? btn('This week', () => { pubWeek = pub.this_week; draw(); }, 'quiet') : null,
        btn('Next week', () => { pubWeek = M.addDays(pubWeek, 7); draw(); }, 'quiet', { 'aria-label': 'Next week' })]),
      el('div', { class: 'sc-week', role: 'list', 'aria-label': 'Posts by day' }, days.map((day, i) => el('section', { class: `sc-day${day.at === today ? ' is-today' : ''}`, role: 'listitem', 'aria-label': `${day.label}, ${byDay[i].length} posts` }, [
        el('h4', { class: 'sc-day-title', text: day.label }),
        ...(byDay[i].length ? byDay[i].map(calendarChip) : [el('p', { class: 'sc-none', text: 'Nothing.' })])])))];
  }
  // A compact entry: time and platform glyph, the title on one line, the channel and state on one line; the whole text is
  // its tooltip, so a long title is cut, never wrapped.
  function calendarChip(item) {
    const time = M.timeText(item.when).split(', ')[1], state = M.stateLabel(item.state);
    const full = `${time}, ${item.title}, ${M.platformName(item.platform)} ${item.handle}, ${state}`;
    const chip = el('button', { type: 'button', class: `sc-cal sc-pub-${item.state}`, 'data-pub': item.post_id, title: full, 'aria-label': `${item.title}, ${M.platformName(item.platform)} ${item.handle}, ${state}` }, [
      el('span', { class: 'sc-cal-top' }, [el('span', { class: 'sc-cal-time', text: time }),
        el('span', { class: `sc-cal-glyph sc-glyph-${item.platform}`, text: M.PLATFORM_SHORT[item.platform] || '' }), el('span', { class: 'sc-cal-handle', text: item.handle })]),
      el('span', { class: 'sc-cal-title', text: item.title }),
      el('span', { class: `sc-cal-state tone-${M.stateTone(item.state)}`, text: state })]);
    chip.addEventListener('click', () => openPub(item, chip));
    return chip;
  }
  // A post from the calendar or a dashboard card: its checklist once prepared, else its details.
  function openPub(item, opener) {
    if (item.prep_id) return preparedDialog(item);
    return openDetails({ kind: 'post', id: item.post_id, title: item.title, step: item.state, owner: item.next?.who === 'you' ? 'user' : 'publisher', age_h: 0, niche_name: item.niche, platform: item.platform }, opener);
  }

  // Page-read analytics switches on the Channels tab: TikTok and Instagram, each off until the person turns it on.
  function pageReadsGroup() {
    const reads = data.pub?.page_reads;
    if (!reads) return null;
    const rows = Object.entries(reads.platforms).map(([platform, p]) => {
      const toggle = el('input', { type: 'checkbox', role: 'switch', class: 'sc2-switch', 'aria-label': `Read ${p.name} numbers from your signed-in pages`, ...(p.on ? { checked: '' } : {}) });
      toggle.checked = !!p.on;
      toggle.addEventListener('change', async () => {
        try { await put('/analytics/pages', { [platform]: toggle.checked }); toast(toggle.checked ? `${p.name} page reads on.` : `${p.name} page reads off.`); await reload(); }
        catch (error) { say(error); toggle.checked = !toggle.checked; }
      });
      const controls = [toggle];
      if (p.on && p.paused === 'page_changed') controls.push(btn('Try again', async () => { await send('/analytics/pages/try-again', { platform }); toast('Reading again from now.'); await reload(); }, '', { 'aria-label': `Try ${p.name} page reads again` }));
      else if (p.on) controls.push(btn('Read now', async () => { await send('/analytics/pages/read', { platform }); toast(`Reading ${p.name} pages, 20 seconds apart.`); }, 'quiet', { 'aria-label': `Read ${p.name} numbers now` }));
      return row({ title: p.name, description: M.pageReadText(p), control: controls, attrs: { 'data-page-reads': platform } });
    });
    return group({ title: 'TikTok and Instagram numbers', description: reads.note }, [...rows, el('p', { class: 'sc-dim sc-notice', text: `Read-only, at most ${Object.values(reads.platforms)[0]?.max_per_day || 40} pages a day per platform, each post once a day, only your own posts. ${reads.desktop ? '' : 'Needs the Kairos desktop app open. '}${reads.rules_note}` })]);
  }

  // -- approvals -------------------------------------------------------------------------------

  // A long video's shot plan: its chapters and shots, then Approve (the render may start) or Reject with a note.
  function planCard(v) {
    const node = el('article', { class: 'sc-post sc-plan', 'data-plan': v.video_id, 'aria-label': `Shot plan of ${v.title}` });
    const header = el('header', { class: 'sc-post-head' }, [el('h3', { class: 'sc-post-title', text: `Long video plan: ${v.title}` }),
      el('div', { class: 'sc-post-pills' }, [pill(`${Math.round((v.seconds || 0) / 6) / 10} min`, 'accent'), pill(`${(v.chapters || []).length} chapters`, 'muted')])]);
    const chapters = el('ol', { class: 'sc-chapters' }, (v.chapters || []).map(c => el('li', { text: `${M.clock(c.start)} ${c.title}` })));
    const plan = el('details', { class: 'sc-plan-text' }, [el('summary', { text: 'Every shot' }), el('pre', { class: 'sc-text', text: v.text || '' })]);
    // The decision names the plan shown (2.4.0, R3). If it changed since this card was drawn, the desktop refuses it and
    // the list is read again, so the person sees the plan as it is now before deciding.
    const decide = async (what, body = {}) => {
      try { await sendTo(`/api/videos/${v.video_id}/plan/${what}`, v.hash ? { ...body, expected_hash: v.hash } : body); }
      catch (error) { if (String(error?.message || '').startsWith('409:')) await reload(); throw error; }
    };
    const view = () => node.replaceChildren(header, chapters, plan, note('It renders only after you approve this plan. A change to the plan comes back to you.'),
      el('div', { class: 'sc-actions' }, [
        btn('Approve plan', async () => { await decide('approve'); toast('Plan approved. The team can render it now.'); await reload(); }, 'primary', { 'aria-label': `Approve the plan of ${v.title}` }),
        btn('Reject', () => asking(), 'quiet danger', { 'aria-label': `Reject the plan of ${v.title}` })]));
    const asking = () => {
      const reason = el('textarea', { rows: 3, 'aria-label': 'What should change?', maxlength: '500', placeholder: 'What should change? The team sees this.' });
      node.replaceChildren(header, chapters, plan, reason, el('div', { class: 'sc-actions' }, [
        btn('Reject plan', async () => { await decide('reject', { reason: reason.value.trim() }); toast('Plan rejected.'); await reload(); }, 'danger'),
        btn('Cancel', () => view(), 'quiet')]));
      reason.focus();
    };
    view();
    return node;
  }

  // What waits for the person: every channel's (with the libraries' character sheets and style packs), or one channel's
  // posts and long video plans.
  function approvalsView(channel = null) {
    const owner = M.postChannels(pubItems());
    const plans = channel ? data.plans.filter(p => owner[p.post_id] === channel.id) : data.plans;
    const posts = M.forChannel(data.approvals, channel?.id ?? null);
    const sheets = [...plans.map(planCard), ...(channel ? [] : [...data.packsWaiting.map(v => packCard(v)), ...data.sheets.map(sheetCard)])];
    if (!posts.length) return sheets.length ? sheets : [empty(channel ? 'Nothing from this channel is waiting for you.' : 'Nothing is waiting for you. Posts appear here when the Producer brings them for approval.')];
    const out = [...sheets, note('Approving marks a post approved. Nothing is posted by approving: the Publisher prepares it, and you post it from Publishing.')];
    const count = posts.length;
    if (data.settings?.batch_approval && count > 1) {
      out.push(el('div', { class: 'sc-actions sc-batch' }, [btn(`Approve all ${count}`, async () => {
        const ok = await confirmDialog({ title: `Approve all ${count} posts?`, message: 'Each post shown here is approved as it is now. Nothing is posted by approving.', confirmLabel: 'Approve all', danger: false });
        if (!ok) return;
        const result = await send('/approvals/approve-batch', { post_ids: posts.map(p => p.id) });
        toast(M.batchText(result)); await reload();
      }, 'primary', { 'aria-label': `Approve all ${count} posts` })]));
    }
    return [...out, ...posts.map(approvalCard)];
  }
  function approvalCard(post) {
    const node = el('article', { class: 'sc-post', 'data-post-id': post.id, 'aria-label': post.title });
    const header = () => el('header', { class: 'sc-post-head' }, [el('h3', { class: 'sc-post-title', text: post.title }),
      el('div', { class: 'sc-post-pills' }, [pill(M.platformName(post.platform), 'accent'), post.handle ? pill(post.handle, 'muted') : null, pill(post.niche_name, 'muted'), post.rejection_count ? pill(`Rejected ${post.rejection_count}x before`, 'warn') : null])]);
    const done = async text => { toast(text); await reload(); };
    const view = () => {
      const actions = el('div', { class: 'sc-actions' }, [
        btn('Approve', async () => { await send(`/posts/${post.id}/approve`); await done('Approved. It is in Publishing, ready to prepare.'); }, 'primary', { 'aria-label': `Approve ${post.title}` }),
        btn('Edit', () => node.replaceChildren(header(), editor()), '', { 'aria-label': `Edit ${post.title}` }),
        btn('Reject', () => asking('reject'), 'quiet danger', { 'aria-label': `Reject ${post.title}` }),
        btn('Redraft', () => asking('redraft'), 'quiet', { 'aria-label': `Redraft ${post.title}` })]);
      node.replaceChildren(header(), postBody(post), actions, el('p', { class: 'sc-dim sc-post-note', text: 'After you approve, Publishing prepares it and opens the upload page; you press Post yourself.' }));
    };
    const asking = mode => {
      const reason = el('textarea', { rows: 3, 'aria-label': mode === 'reject' ? 'Why are you rejecting this?' : 'What should change?', maxlength: '500',
        placeholder: mode === 'reject' ? 'Why are you rejecting it? The team sees this.' : 'What should change in the next draft?' });
      const go = btn(mode === 'reject' ? 'Reject post' : 'Send back for redraft', async () => {
        await send(`/posts/${post.id}/reject`, { reason: reason.value.trim() });
        if (mode === 'redraft') await send(`/posts/${post.id}/redraft`);
        await done(mode === 'reject' ? 'Rejected.' : 'Sent back for a new draft.');
      }, mode === 'reject' ? 'danger' : 'primary');
      node.replaceChildren(header(), postBody(post), reason, el('div', { class: 'sc-actions' }, [go, btn('Cancel', () => view(), 'quiet')]));
      reason.focus();
    };
    const editor = () => {
      const title = textInput('Title', { value: post.title, maxlength: '200' });
      const caption = el('textarea', { rows: 4, 'aria-label': 'Caption', maxlength: '5000' }); caption.value = post.caption || '';
      const script = el('textarea', { rows: 4, 'aria-label': 'Script', maxlength: '20000' }); script.value = post.script_ref || '';
      const kids = selectOf('Made for kids', M.POST_KIDS_OPTIONS, M.kidsValue(post.made_for_kids));
      const save = btn('Save changes', async () => {
        const changes = {};
        if (title.value !== post.title) changes.title = title.value;
        if (caption.value !== (post.caption || '')) changes.caption = caption.value;
        if (script.value !== (post.script_ref || '')) changes.script_ref = script.value;
        if (kids.value !== M.kidsValue(post.made_for_kids)) changes.made_for_kids = kids.value;
        if (Object.keys(changes).length) Object.assign(post, await send(`/posts/${post.id}/edit`, changes));
        toast('Saved.'); view();
      }, 'primary');
      return el('div', { class: 'sc-edit' }, [group({}, [row({ title: 'Title', control: title, stack: true }), row({ title: 'Caption', control: caption, stack: true }),
        row({ title: 'Script', control: script, stack: true }),
        row({ title: 'Made for kids', description: 'This post\'s own answer; left as the channel\'s, the channel decides.', control: kids })]), el('div', { class: 'sc-actions' }, [save, btn('Cancel', () => view(), 'quiet')])]);
    };
    view();
    return node;
  }

  // -- deleting and restoring (core/content_trash.py) -------------------------------------------------------

  // The page only asks for a one-time code; the desktop shell shows its own prompt naming the item and acts with its
  // secret. In a plain browser (no shell) it says where to do it instead.
  async function trashAct(body) {
    let asked;
    try { asked = await sendTo(body.action === 'forever' ? `${TRASH}/forever/ask` : `${TRASH}/ask`, body.action === 'forever' ? { kind: body.kind, id: body.id } : body); }
    catch (error) { toast(M.loadFailure(error), 'error'); return null; }
    if (!asked.nonce) return { refused: asked };
    const shell = window.jarvis?.contentTrash;
    if (!shell) { toast('Delete and restore in Studio in the Kairos desktop app or the iPhone app.'); return null; }
    const done = await shell.act({ nonce: asked.nonce });
    clearSharedReads();   // the shell changed things outside api(), so the next read must not reuse a cached one
    if (!done?.ok) {
      if (done?.uses?.length) return { refused: { ...asked, uses: done.uses, switchable: body.kind === 'style_pack' } };
      if (!done?.cancelled) toast(done?.message || 'That did not work.', 'error');
      return null;
    }
    return { done: done.result || {}, asked };
  }

  async function deleteItem(kind, item) {
    const out = await trashAct({ action: 'delete', kind, id: item.id });
    if (out?.refused) { inUseDialog(kind, item, out.refused); return; }
    if (!out) return;
    toast(`${item.name} moved to Recently deleted. You can restore it there for 30 days.`);
    await reload();
  }

  // Where an item is still used; a style can switch those uses to another style and be deleted in one step.
  function inUseDialog(kind, item, refused) {
    const what = { character: 'character', channel: 'channel' }[kind] || 'style';
    const list = el('ul', { class: 'sc-problems', 'data-in-use': item.id }, (refused.uses || []).map(u => el('li', { text: u.label })));
    const parts = [note(`The ${what} ${item.name} is still used here, so it was not deleted.`), list];
    let footer = el('div', {}, [btn('Close', () => dialog.close(), 'quiet')]);
    const targets = kind === 'style_pack' && refused.switchable ? M.switchTargets(data.styles?.available, item.id) : [];
    if (targets.length) {
      const to = selectOf('Switch to', targets, targets[0][0]);
      parts.push(note('Posted posts and rendered videos keep their style. Everything else listed switches.'), group({}, [row({ title: 'Switch to', control: to })]));
      footer = el('div', {}, [btn('Switch and delete', async () => {
        const out = await trashAct({ action: 'switch', kind: 'style_pack', id: item.id, to: to.value });
        if (!out?.done) { if (out?.refused) toast('It is still in use. Reload and try again.', 'error'); return; }
        dialog.close(); toast(`Switched to ${out.asked.to_name} and moved ${item.name} to Recently deleted.`); await reload();
      }, 'danger', { 'aria-label': `Switch the uses of ${item.name} and delete it` })]);
    } else if (kind === 'character') {
      parts.push(note('Take it out of those styles and videos first. A rendered video keeps its files and does not count.'));
    } else if (kind === 'channel') {
      parts.push(note('Post or reject those first. Posts already out do not count.'));
    }
    const dialog = openPanelDialog({ title: `${item.name} is in use`, body: el('div', { class: 'sc-dialog' }, parts), footer, className: 'sc-dialog-panel' });
  }

  // Recently deleted for one kind: each item with its days left and Restore; Remove expired now when something is past 30 days.
  async function trashGroup(kind) {
    let items = [];
    try { items = M.trashOf((await api(TRASH)).items, kind); } catch { return null; }
    if (!items.length) return null;
    const rows = items.map(item => row({ title: item.name, description: M.trashText(item), attrs: { 'data-trash-item': item.id },
      control: btn('Restore', async () => {
        const out = await trashAct({ action: 'restore', kind, id: item.id });
        if (!out?.done) return;
        toast(out.done.message || `Restored ${item.name}.`); await reload();
      }, '', { 'aria-label': `Restore ${item.name}` }) }));
    const actions = items.some(item => !item.days_left) ? [btn('Remove expired now', async () => {
      const out = await trashAct({ action: 'purge' });
      if (!out?.done) return;
      toast('Removed what was past 30 days.'); await reload();
    }, 'quiet danger')] : [];
    return group({ title: 'Recently deleted', description: 'Restore within 30 days. After that it is removed for good.', cls: 'sc-trash', actions }, rows);
  }

  // -- characters (Pack A) -------------------------------------------------------------------------

  // A sheet waiting for the person: the picture, then Approve or Reject with a note.
  function sheetCard(v) {
    const node = el('article', { class: 'sc-post sc-sheet', 'data-sheet': `${v.id}-${v.version}`, 'aria-label': `${v.name} character sheet` });
    const title = `${v.name}, version ${v.version}`;
    const header = el('header', { class: 'sc-post-head' }, [el('h3', { class: 'sc-post-title', text: `Character sheet: ${title}` }),
      el('div', { class: 'sc-post-pills' }, [pill(M.characterStatus(v.status)[0], 'accent'), pill(v.family, 'muted')])]);
    const image = el('img', { class: 'sc-sheet-img', src: M.sheetUrl(v.id, v.version), alt: `Reference sheet of ${title}: every view, expression and mouth shape, and the palette`, loading: 'lazy' });
    const view = () => node.replaceChildren(...[header, image, v.note ? el('p', { class: 'sc-dim', text: v.note }) : null,
      note('Approving lets videos cast this version. Every frame is drawn from the same numbers, so it stays this character.'),
      el('div', { class: 'sc-actions' }, [
        btn('Approve', async () => { await sendTo(`${CHARACTERS}/${v.id}/versions/${v.version}/approve`); toast(`${v.name} version ${v.version} approved.`); await reload(); }, 'primary', { 'aria-label': `Approve ${title}` }),
        btn('Reject', () => asking(), 'quiet danger', { 'aria-label': `Reject ${title}` })])].filter(Boolean));
    const asking = () => {
      const reason = el('textarea', { rows: 3, 'aria-label': 'What should change?', maxlength: '500', placeholder: 'What should change? The next version follows it.' });
      node.replaceChildren(header, image, reason, el('div', { class: 'sc-actions' }, [
        btn('Reject sheet', async () => { await sendTo(`${CHARACTERS}/${v.id}/versions/${v.version}/reject`, { reason: reason.value.trim() }); toast('Rejected.'); await reload(); }, 'danger'),
        btn('Cancel', () => view(), 'quiet')]));
      reason.focus();
    };
    view();
    return node;
  }

  function newCharacterDialog() {
    const design = selectOf('Starting design', M.STARTING_DESIGNS, '2d:round');
    const role = selectOf('Role', M.NEW_ROLE_CHOICES, '');
    const roleRow = row({ title: 'Role', description: 'A role figure\'s costume, headwear and hand prop', control: role });
    const shown = () => { roleRow.hidden = !design.value.startsWith('role:'); };
    design.addEventListener('change', shown); shown();
    const name = textInput('Name', { maxlength: '40', placeholder: 'For example, Pip' });
    const status = el('p', { class: 'set-error', role: 'alert' });
    const body = el('div', { class: 'sc-dialog' }, [
      note('Kairos starts from one of its own designs: a round, square or triangle mascot with dot eyes, or a role figure (a person or robot by role: a farmer, a merchant, a scientist, a guard and more, ink outlined, with a prop in the hand). Change the colours and outfit in a new version. Never another channel\'s characters.'),
      group({}, [row({ title: 'Starting design', control: design }), roleRow, row({ title: 'Name', control: name, stack: true })]), status]);
    const make = btn('Make character', async () => {
      status.textContent = '';
      const [form, family] = design.value.split(':');
      const changes = form === 'role' && role.value ? { role: role.value } : {};
      try { await sendTo(CHARACTERS, { form, family, ...(name.value.trim() ? { name: name.value.trim() } : {}), ...(Object.keys(changes).length ? { changes } : {}) }); }
      catch (error) { status.textContent = M.loadFailure(error); return; }
      dialog.close(); toast('Character made. Make its sheet to send it for approval.'); await draw();
    }, 'primary');
    const dialog = openPanelDialog({ title: 'New character', body, footer: el('div', {}, [make]), className: 'sc-dialog-panel' });
  }

  async function characterForm(character) {
    const got = await api(`${CHARACTERS}/${character.id}`), spec = got.spec;
    // A character with an outfit (role figures, classic block) is changed through its outfit; its palette follows from it.
    const label = key => key[0].toUpperCase() + key.slice(1).replace('_', ' ');
    const colour = (key, title, value) => { const node = el('input', { type: 'color', 'aria-label': title, value }); return [key, title, node]; };
    const colours = spec.outfit ? M.outfitColours(spec).map(key => colour(`outfit.${key}`, label(key), spec.outfit[key]))
      : [colour('body', 'Body', spec.palette.body), colour('body_shade', 'Body shade', spec.palette.body_shade), colour('head', 'Head', spec.palette.head), colour('accent', 'Accent', spec.palette.accent)];
    const styles = spec.outfit ? Object.entries(M.outfitStyles(spec)).filter(([key]) => key in spec.outfit)
      .map(([key, options]) => [`outfit.${key}`, label(key), selectOf(label(key), options, spec.outfit[key])]) : [];
    const build = spec.form === 'flat' || spec.form === 'role' ? selectOf('Build', M.FLAT_BUILDS, spec.build) : null;
    // A role figure's role: a new role starts from that role's own outfit, with the colours and styles changed here on top.
    const roleSelect = spec.form === 'role' ? selectOf('Role', M.ROLE_CHOICES, spec.role) : null;
    // A flat character's shape: head, eyes, nose, mouth, cut, hands (robots: head, eyes, mouth, antenna, body, hands) and two sizes.
    const shapes = Object.entries(M.shapeStyles(spec)).map(([key, { options, value }]) => [`shape.${key}`, label(key), selectOf(label(key), options, value)]);
    if (spec.form === 'flat') {
      for (const [key, [low, high]] of Object.entries(M.FLAT_SIZES)) {
        shapes.push([`shape.${key}`, label(key), el('input', { type: 'number', 'aria-label': label(key), min: String(low), max: String(high), step: '0.05', value: String(M.shapeSize(spec, key)) })]);
      }
    }
    const accessory = spec.outfit ? null : selectOf('Accessory', M.ACCESSORIES, spec.accessory);
    const name = textInput('Name', { value: spec.name, maxlength: '40' });
    const why = textInput('What changed', { maxlength: '300', placeholder: 'For example, warmer orange for the autumn series' });
    const status = el('p', { class: 'set-error', role: 'alert' });
    const save = async () => {
      status.textContent = '';
      const changes = M.characterChanges(spec, { ...Object.fromEntries([...colours, ...styles, ...shapes].map(([key, , node]) => [key, node.value])),
        ...(accessory ? { accessory: accessory.value } : {}), ...(build ? { build: build.value } : {}),
        ...(roleSelect ? { role: roleSelect.value } : {}), name: name.value });
      if (!Object.keys(changes).length) { status.textContent = 'Change something first.'; return false; }
      try { await sendTo(`${CHARACTERS}/${character.id}/versions`, { changes, note: why.value.trim() }); }
      catch (error) { status.textContent = M.loadFailure(error); return false; }
      toast('New version saved as a draft.'); return true;
    };
    return { spec, colours, styles, shapes, build, roleSelect, accessory, name, why, status, save };
  }
  async function versionDialog(character) {
    const { colours, styles, shapes, build, roleSelect, accessory, name, why, status, save: saveForm } = await characterForm(character);
    const body = el('div', { class: 'sc-dialog' }, [note('Any change makes a new version. Older versions stay as they were, and videos keep the version they cast.'),
      group({}, [row({ title: 'Name', control: name, stack: true }), ...[...colours, ...styles, ...shapes].map(([, title, node]) => row({ title, control: node })),
        roleSelect ? row({ title: 'Role', control: roleSelect }) : null,
        build ? row({ title: 'Build', control: build }) : null, accessory ? row({ title: 'Accessory', control: accessory }) : null,
        row({ title: 'What changed', control: why, stack: true })].filter(Boolean)), status]);
    const save = btn('Save new version', async () => {
      if (!await saveForm()) return;
      dialog.close(); await draw();
    }, 'primary');
    const dialog = openPanelDialog({ title: `New version of ${character.name}`, body, footer: el('div', {}, [save]), className: 'sc-dialog-panel' });
  }

  async function charactersView() {
    const got = await api(CHARACTERS);
    const out = [el('div', { class: 'sc-bar' }, [note('Reusable character library. Approve a sheet to cast that version across videos. Characters made for one video render automatically.'),
      btn('New character', () => newCharacterDialog())])];
    const charGroups = new Map();
    if (!got.characters.length) out.push(empty('No reusable characters yet. Characters created for individual videos stay in those projects.'));
    for (const character of got.characters) {
      const rows = [...character.versions].reverse().map(v => {
        const [label, tone] = M.characterStatus(v.status), controls = [pill(label, tone)];
        if (v.status === 'draft' || v.status === 'rejected') controls.push(btn('Make sheet', async () => {
          await sendTo(`${CHARACTERS}/${character.id}/versions/${v.version}/sheet`); toast('Sheet made. It is waiting for your OK in Approvals.'); await reload();
        }, '', { 'aria-label': `Make the sheet of ${character.name} version ${v.version}` }));
        if (v.status === 'awaiting_approval') controls.push(btn('Review', () => select('approvals'), 'primary', { 'aria-label': `Review ${character.name} version ${v.version}` }));
        const below = v.sheet_url ? el('a', { href: v.sheet_url, target: '_blank', rel: 'noopener', class: 'sc-sheet-link' },
          [el('img', { class: 'sc-sheet-thumb', src: v.sheet_url, alt: `Sheet of ${character.name} version ${v.version}`, loading: 'lazy' })]) : null;
        return row({ title: `Version ${v.version}`, description: [v.note, v.reason ? `Rejected: ${v.reason}` : ''].filter(Boolean).join(' ') || ' ',
          control: controls, below, attrs: { 'data-character-version': `${character.id}-${v.version}` } });
      });
      // A retired flat person is never offered for a video: one click makes it a role figure (a new draft version).
      const change = character.retired
        ? btn('Convert to a role figure', async () => {
          await sendTo(`${CHARACTERS}/${character.id}/to-role`); toast(`${character.name} is now a role figure. Make its sheet to send it for approval.`); await draw();
        }, 'primary', { 'aria-label': `Convert ${character.name} to a role figure` })
        : btn('New version', () => versionDialog(character), 'quiet', { 'aria-label': `New version of ${character.name}` });
      const charGroup = group({ title: character.retired ? `${character.name} (flat person, retired)` : character.name, description: `${character.family[0].toUpperCase() + character.family.slice(1)} family. ${M.castableText(character)}`, cls: 'sc-character',
        actions: [change,
          btn('Delete', () => deleteItem('character', character), 'quiet danger', { 'aria-label': `Delete ${character.name}` })] }, rows);
      out.push(charGroup); charGroups.set(character.id, charGroup);
    }
    const deleted = v2 ? null : await trashGroup('character');
    if (deleted) out.push(deleted);
    if (v2) {
      const entry = await trashEntryNode('character');
      // 2.4.0: a card a character; its versions, sheets, New version and Delete open in a panel, as today.
      const panel = (title, node) => event => openPanelDialog({ title, body: el('div', { class: 'sc-dialog' }, [node]), className: 'sc-dialog-panel', opener: event?.currentTarget });
      return V2.characterCards(got.characters.map(c => {
        const latest = c.versions.at(-1), sheet = [...c.versions].reverse().find(v => v.sheet_url)?.sheet_url;
        const approved = c.versions.some(v => v.status === 'approved');
        return { id: c.id, name: c.name, version: latest?.version, sheet, review: latest?.status === 'awaiting_approval',
          state: c.retired ? 'Retired' : approved ? 'Approved' : 'Draft', open: () => openPageNow('character', c.id), reviewNow: () => select('approvals') };
      }), [entry].filter(Boolean));
    }
    return out;
  }

  // -- style packs ---------------------------------------------------------------------------------

  // A pack version waiting for the person: its sample video and contact sheet, then Approve or Reject with a note.
  function packCard(v) {
    const title = `${v.name}, version ${v.version}`;
    const node = el('article', { class: 'sc-post sc-pack', 'data-pack-approval': `${v.id}-${v.version}`, 'aria-label': `${v.name} style pack` });
    const header = el('header', { class: 'sc-post-head' }, [el('h3', { class: 'sc-post-title', text: `Style pack: ${title}` }),
      el('div', { class: 'sc-post-pills' }, [pill(M.packStatus(v)[0], 'accent')])]);
    const base = `${STYLES}/${encodeURIComponent(v.id)}/versions/${Number(v.version)}`;
    const media = el('div', { class: 'sc-pack-media' }, [
      el('video', { class: 'sc-pack-video', src: `${base}/sample.mp4`, controls: '', preload: 'metadata', 'aria-label': `Sample video of ${title}` }),
      el('img', { class: 'sc-sheet-img', src: `${base}/sample-sheet.png`, alt: `Contact sheet of the ${title} sample`, loading: 'lazy' })]);
    const notes = (v.sample?.notes || []).slice(0, 6);
    const view = () => node.replaceChildren(header, media,
      notes.length ? el('ul', { class: 'sc-problems' }, notes.map(n => el('li', { text: n }))) : el('p', { class: 'sc-dim', text: 'The sample passed its checks.' }),
      note('Approving lets channels and videos use this version. Its characters keep their own approved sheets.'),
      el('div', { class: 'sc-actions' }, [
        btn('Approve', async () => { await sendTo(`${base}/approve`); toast(`${v.name} version ${v.version} approved.`); await reload(); }, 'primary', { 'aria-label': `Approve ${title}` }),
        btn('Reject', () => asking(), 'quiet danger', { 'aria-label': `Reject ${title}` })]));
    const asking = () => {
      const reason = el('textarea', { rows: 3, 'aria-label': 'What should change?', maxlength: '500', placeholder: 'What should change? The next version follows it.' });
      node.replaceChildren(header, media, reason, el('div', { class: 'sc-actions' }, [
        btn('Reject pack', async () => { await sendTo(`${base}/reject`, { reason: reason.value.trim() }); toast('Rejected.'); await reload(); }, 'danger'),
        btn('Cancel', () => view(), 'quiet')]));
      reason.focus();
    };
    view();
    return node;
  }

  function briefDialog() {
    const brief = el('textarea', { rows: 12, 'aria-label': 'Brief', maxlength: '12000',
      placeholder: 'Describe the style like notes to a director: the look and colours, the characters, the scenes, the camera, the pacing, the sound and the captions.' });
    const name = textInput('Name', { maxlength: '60', placeholder: 'Optional. For example, Calm space explainer' });
    const status = el('p', { class: 'set-error', role: 'alert' });
    const body = el('div', { class: 'sc-dialog' }, [
      note('A model from your Settings > Models and voice > Models and connections turns the brief into the pack\'s look, scenes, pacing and sound. The brief stays with the pack. Use your own characters and words, never another channel\'s.'),
      group({}, [row({ title: 'Brief', control: brief, stack: true }), row({ title: 'Name', control: name, stack: true })]), status]);
    const make = btn('Make pack', async () => {
      status.textContent = '';
      if (!brief.value.trim()) { status.textContent = 'Write the brief first.'; return; }
      status.textContent = 'Turning the brief into a pack...';
      let made;
      try { made = await sendTo(STYLES, { source: 'brief', brief: brief.value.trim(), name: name.value.trim() }); }
      catch (error) { status.textContent = M.loadFailure(error); return; }
      dialog.close();
      // What the brief asked for that no kit can draw is said plainly, and stays on the pack's card.
      toast(made?.cannot_match?.length ? `Pack made as a draft. It cannot match ${made.cannot_match.length} thing${made.cannot_match.length === 1 ? '' : 's'} in the brief; see its card.`
        : 'Pack made as a draft. Render its sample to send it for your OK.'); await reload();
    }, 'primary');
    const dialog = openPanelDialog({ title: 'New style pack from a brief', body, footer: el('div', {}, [make]), className: 'sc-dialog-panel' });
  }

  function duplicateDialog(pack) {
    const name = textInput('Name', { maxlength: '60', value: `${pack.name.slice(0, 52)} copy` });
    const status = el('p', { class: 'set-error', role: 'alert' });
    const body = el('div', { class: 'sc-dialog' }, [note('The copy is a new pack of your own, starting as a draft. The original stays as it is.'),
      group({}, [row({ title: 'Name', control: name, stack: true })]), status]);
    const go = btn('Duplicate', async () => {
      status.textContent = '';
      try { await sendTo(STYLES, { source: 'duplicate', pack_id: pack.id, name: name.value.trim() }); }
      catch (error) { status.textContent = M.loadFailure(error); return; }
      dialog.close(); toast('Duplicated as a draft.'); await reload();
    }, 'primary');
    const dialog = openPanelDialog({ title: `Duplicate ${pack.name}`, body, footer: el('div', {}, [go]), className: 'sc-dialog-panel' });
  }

  // The style's edit fields and their save; today's dialog and the 2.4.0 edit page share them.
  function styleForm(pack) {
    const spec = pack.spec;
    const name = textInput('Name', { maxlength: '60', value: spec.name });
    const summary = el('textarea', { rows: 2, 'aria-label': 'Summary', maxlength: '300' }); summary.value = spec.summary || '';
    const brief = el('textarea', { rows: 12, 'aria-label': 'Director brief', maxlength: '12000' }); brief.value = spec.director_brief || '';
    const mood = selectOf('Music mood', [['energetic', 'Energetic'], ['calm', 'Calm'], ['warm', 'Warm'], ['dark', 'Dark'], ['playful', 'Playful'], ['cinematic', 'Cinematic']], spec.music.mood);
    const caseSel = selectOf('Caption case', [['sentence', 'Sentence case'], ['upper', 'Upper case']], spec.captions.case);
    const captions = selectOf('Captions', [['on', 'On'], ['off', 'Off']], spec.captions.on ? 'on' : 'off');
    const voice = voiceField(spec.voice.voice) || textInput('Narrator voice', { maxlength: '40', value: spec.voice.voice });
    const three = spec.base === 'glossy-3d', status3d = data.styles?.renderers;
    const renderer = three ? selectOf('3D renderer', M.rendererOptions(status3d), spec.renderer) : null;
    if (renderer && !status3d?.blender?.supported) renderer.querySelector('option[value="blender"]').disabled = spec.renderer !== 'blender';
    const why = textInput('What changed', { maxlength: '300', placeholder: 'For example, calmer music for the night series' });
    const status = el('p', { class: 'set-error', role: 'alert' });
    const save = async () => {
      status.textContent = '';
      const changes = {};
      if (name.value.trim() !== spec.name) changes.name = name.value.trim();
      if (summary.value.trim() !== (spec.summary || '')) changes.summary = summary.value.trim();
      if (brief.value.trim() !== (spec.director_brief || '')) changes.director_brief = brief.value.trim();
      if (mood.value !== spec.music.mood) changes.music = { mood: mood.value };
      const on = captions.value === 'on';
      if (on !== spec.captions.on || caseSel.value !== spec.captions.case) changes.captions = { on, case: caseSel.value };
      if (voice.value.trim() !== spec.voice.voice) changes.voice = { voice: voice.value.trim() };
      if (renderer && renderer.value !== spec.renderer) changes.renderer = renderer.value;
      if (!Object.keys(changes).length) { status.textContent = 'Change something first.'; return false; }
      try { await sendTo(`${STYLES}/${encodeURIComponent(pack.id)}/versions`, { changes, note: why.value.trim() }); }
      catch (error) { status.textContent = M.loadFailure(error); return false; }
      toast('New version saved as a draft.'); return true;
    };
    return { spec, name, summary, brief, mood, caseSel, captions, voice, renderer, three, status3d, why, status, save };
  }
  function editDialog(pack) {
    const { spec, name, summary, brief, mood, caseSel, captions, voice, renderer, three, status3d, why, status, save: saveForm } = styleForm(pack);
    const body = el('div', { class: 'sc-dialog' }, [note('Any change makes a new version, a draft until you approve its sample. Older versions stay as they were.'),
      group({}, [row({ title: 'Name', control: name, stack: true }), row({ title: 'Summary', control: summary, stack: true }),
        row({ title: 'Director brief', description: 'The long notes the team follows when it makes a video in this pack.', control: brief, stack: true }),
        row({ title: 'Music mood', control: mood }), row({ title: 'Captions', control: captions }), row({ title: 'Caption case', control: caseSel }),
        row({ title: 'Narrator voice', description: voices ? voiceWhy() : 'A Kokoro voice id, for example af_heart.', control: voice, stack: true }),
        three ? row({ title: '3D renderer', description: M.rendererText('blender', status3d).startsWith('Blender, but') ? 'three.js is built in. Blender isn\'t installed on this computer; install it yourself from blender.org to pick it.' : 'three.js is built in and fast. Blender is installed here: softer, more realistic light, much slower.', control: renderer }) : null,
        row({ title: 'What changed', control: why, stack: true })]), status]);
    const save = btn('Save new version', async () => {
      if (!await saveForm()) return;
      dialog.close(); await reload();
    }, 'primary');
    const dialog = openPanelDialog({ title: `Edit ${pack.name}`, body, footer: el('div', {}, [save]), className: 'sc-dialog-panel' });
  }

  function importDialog() {
    const file = el('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'Style pack file' });
    const status = el('p', { class: 'set-error', role: 'alert' });
    const body = el('div', { class: 'sc-dialog' }, [
      note('A style pack file holds data only: the look, the rules, the brief and its characters. Nothing in it runs. It arrives as a draft: render its sample and approve it, and approve its characters\' sheets, before any channel uses it.'),
      group({}, [row({ title: 'Pack file', control: file })]), status]);
    const go = btn('Import', async () => {
      status.textContent = '';
      const chosen = file.files?.[0];
      if (!chosen) { status.textContent = 'Choose a pack file first.'; return; }
      const form = new FormData(); form.append('file', chosen);
      const res = await fetch(`${STYLES}/import`, { method: 'POST', body: form });
      if (!res.ok) { let detail = ''; try { detail = (await res.json()).detail; } catch { /* No body. */ } status.textContent = typeof detail === 'string' && detail ? detail : 'That file could not be imported.'; return; }
      dialog.close(); toast('Imported as a draft.'); await reload();
    }, 'primary');
    const dialog = openPanelDialog({ title: 'Import a style pack', body, footer: el('div', {}, [go]), className: 'sc-dialog-panel' });
  }

  function packVersionRow(pack, v) {
    const [label, tone] = M.packStatus(v), controls = [pill(label, tone)];
    const base = `${STYLES}/${encodeURIComponent(pack.id)}/versions/${v.version}`;
    if (v.status === 'draft' || v.status === 'rejected') {
      const rendering = v.sample?.status === 'rendering';
      controls.push(btn(rendering ? 'Rendering' : 'Make sample', async () => {
        const out = await sendTo(`${base}/sample`);
        const now = out.versions?.find(x => x.version === v.version);
        toast(now?.sample?.status?.startsWith('waiting') ? 'Character sheets sent for your OK first. Approve them, then make the sample.' : 'Rendering the sample. It takes a few minutes.');
        await reload();
      }, '', { 'aria-label': `Make the sample of ${pack.name} version ${v.version}`, ...(rendering ? { disabled: '' } : {}) }));
    }
    if (v.status === 'awaiting_approval') controls.push(btn('Review', () => select('approvals'), 'primary', { 'aria-label': `Review ${pack.name} version ${v.version}` }));
    const bits = [v.note, v.reason ? `Rejected: ${v.reason}` : '', v.sample?.status?.startsWith('failed') ? v.sample.status : '',
      v.sample?.waiting?.length ? `Waiting for the sheets of ${v.sample.waiting.join(', ')}.` : ''].filter(Boolean);
    const below = v.sample_url ? el('div', { class: 'sc-pack-links' }, [el('a', { href: v.sample_url, target: '_blank', rel: 'noopener', text: 'Watch the sample' }), ' ',
      el('a', { href: v.sheet_url, target: '_blank', rel: 'noopener', text: 'Contact sheet' })]) : null;
    return row({ title: `Version ${v.version}`, description: bits.join(' ') || ' ', control: controls, below, attrs: { 'data-pack-version': `${pack.id}-${v.version}` } });
  }

  // A reference video's lines, the exact-match choice and the scorecard: the pack card and the 2.4.0 style page share them.
  function packReferenceRows(pack) {
    const rows = [];
    if (pack.origin?.reference) rows.push(row({ title: 'Reference video', description: M.referenceText(pack.origin.reference), stack: true }));
    // An exact match waits for the person's own click here (or in the iPhone app); no tool or chat message makes one.
    for (const v of M.exactRequests(pack)) {
      const choose = choice => async () => {
        // The desktop shell makes the choice (electron/exact-choice.js: its own prompt, its own secret); a web page cannot.
        const shell = window.jarvis?.styleExact;
        if (!shell) { toast('Choose an exact match in the Kairos desktop app or the iPhone app.'); return; }
        const done = await shell.choose({ pack_id: pack.id, version: v.version, choice, nonce: v.exact_request.nonce });
        if (!done?.ok) { if (!done?.cancelled) toast(done?.message || 'That did not work.'); return; }
        clearSharedReads();   // the shell changed the pack outside api(), so the next read must not reuse a cached one
        toast(choice === 'exact' ? 'Exact match made as a new draft version.' : 'Kept original.'); await reload();
      };
      rows.push(row({ title: `Exact match of the reference, version ${v.version}: your choice`, stack: true, attrs: { 'data-exact-choice': String(v.version) },
        below: el('div', { class: 'sc-exact' }, [el('p', { class: 'sc-text', text: v.exact_request.notice || '' }),
          el('p', { class: 'sc-text', text: 'Until you choose, this style is inspired by the reference, with original characters.' }),
          el('div', { class: 'sc-actions' }, [btn('Match exactly', choose('exact'), 'primary'), btn('Keep it original', choose('original'), 'quiet')])]) }));
    }
    for (const grant of pack.origin?.exact_grants || []) rows.push(row({ title: 'Exact match', description: M.exactGrantText(grant), stack: true }));
    const card = [...pack.versions].reverse().find(v => v.sample?.scorecard)?.sample?.scorecard;
    if (card) {
      rows.push(row({ title: 'How close the sample came to the reference', stack: true, below: el('ul', { class: 'sc-limits' }, M.scorecardLines(card).map(text => el('li', { text }))) }));
    }
    return rows;
  }

  async function stylesView() {
    const got = await api(STYLES);
    data.styles = got;
    const hasStarter = id => got.packs.some(p => p.origin?.kind === 'starter' && p.origin?.from === id);
    const actions = [btn('New from a brief', () => briefDialog(), 'primary'), btn('Import', () => importDialog())];
    for (const starter of got.starters || []) {
      if (!hasStarter(starter.id)) actions.push(btn(`Add ${starter.name}`, async () => {
        await sendTo(STYLES, { source: 'starter', starter: starter.id }); toast(`${starter.name} added as a draft. Make its sample to review it.`); await reload();
      }, '', { 'aria-label': `Add the starter pack ${starter.name}` }));
    }
    const out = [el('div', { class: 'sc-bar' }, [note('Choose a built-in style in Channel Settings, or approve a custom style from its sample.'),
      el('div', { class: 'sc-actions' }, actions)])];
    const groups = new Map();
    for (const pack of got.built_in || []) {
      if (pack.episode_cast) out.push(group({ title: pack.name, description: pack.note }, []));
    }
    if (!got.packs.length) out.push(empty('No custom style packs yet.'));
    for (const pack of got.packs) {
      const spec = pack.spec;
      const rows = M.packFacts(spec, got.renderers).map(([k, v]) => row({ title: k, description: v, stack: true }));
      if (pack.origin?.cannot_match?.length) {
        rows.push(row({ title: 'What Kairos cannot draw from the brief', stack: true, below: el('ul', { class: 'sc-limits' }, pack.origin.cannot_match.map(text => el('li', { text }))) }));
      }
      rows.push(...packReferenceRows(pack));
      if (spec?.director_brief) {
        rows.push(row({ title: 'Director brief', stack: true, below: el('details', { class: 'sc-brief' }, [el('summary', { text: 'Show the brief' }), el('p', { class: 'sc-text', text: spec.director_brief })]) }));
      }
      rows.push(...[...pack.versions].reverse().map(v => packVersionRow(pack, v)));
      const latest = pack.versions.at(-1);
      const tools = [btn('Edit', () => editDialog(pack), 'quiet', { 'aria-label': `Edit ${pack.name}` }),
        btn('Duplicate', () => duplicateDialog(pack), 'quiet', { 'aria-label': `Duplicate ${pack.name}` }),
        el('a', { class: 'btn quiet', href: latest.export_url.replace(/v=\d+$/, `v=${pack.approved_version || latest.version}`), download: '', text: 'Export', 'aria-label': `Export ${pack.name}` })];
      if (pack.approved_version) tools.push(libraryShareButton('style_pack', pack.id, { text: 'Share' }));
      tools.push(btn('Delete', () => deleteItem('style_pack', pack), 'quiet danger', { 'aria-label': `Delete ${pack.name}` }));
      const packGroup = group({ title: pack.name, description: [spec?.summary, M.packOriginText(pack.origin), M.packUseText(pack)].filter(Boolean).join(' '), cls: 'sc-style-pack',
        actions: tools }, rows);
      out.push(packGroup); groups.set(pack.id, packGroup);
    }
    const built = got.built_in.map(p => row({ title: p.name, description: p.note, control: pill(p.available ? 'Available' : 'Not built yet', p.available ? 'ok' : 'muted'), attrs: { 'data-pack': p.id } }));
    out.push(group({ title: 'Built into Kairos', description: 'The engines every pack is drawn by.' }, built));
    const deleted = v2 ? null : await trashGroup('style_pack');
    if (deleted) out.push(deleted);
    if (v2) {
      const entry = await trashEntryNode('style_pack');
      // 2.4.0: a swatch card a style. A pack's full card (versions, sample, edit, export, delete) opens in a panel, as today.
      const panel = (title, node) => event => openPanelDialog({ title, body: el('div', { class: 'sc-dialog' }, [node]), className: 'sc-dialog-panel', opener: event?.currentTarget });
      const yours = got.packs.map(pack => {
        const latest = pack.versions.at(-1);
        return { id: pack.id, name: pack.name, palette: (pack.versions.find(v => v.version === pack.approved_version) || latest)?.spec?.look?.palette ?? pack.spec?.look?.palette,
          state: pack.approved_version ? 'Approved' : 'Draft', review: !pack.approved_version && latest?.status === 'awaiting_approval', open: () => openPageNow('style', pack.id) };
      });
      const builtIn = (got.built_in || []).map(p => ({ id: p.id, name: p.name, palette: null, state: p.available ? '' : 'Not built yet',
        open: panel(p.name, group({ title: p.name, description: p.note }, [row({ title: 'Choose it', description: 'Pick it for a channel in that channel\'s Settings.' })])) }));
      const starters = actions.slice(2);
      return V2.styleCards(yours, builtIn, [...starters, V2.outline('Import', () => importDialog())],
        [entry].filter(Boolean));
    }
    return out;
  }

  // -- scoreboard ------------------------------------------------------------------------------

  async function scoreboardView() {
    const [board, decisions] = await Promise.all([get('/scoreboard'), get('/decisions')]);
    const sorted = M.sortDecisions(decisions.decisions);
    const out = [note(`${M.weightsText(board.weights)} ${M.minimumText(board.minimum)}`)];
    if (sorted.awaiting.length) out.push(group({ title: 'Needs your OK', description: 'The Producer confirmed these. They change your channels, so they wait for you.' }, sorted.awaiting.map(decisionAsk)));
    if (sorted.producer.length) out.push(group({ title: 'With the Producer', description: 'Proposed by the Executor. The Producer confirms first.' }, sorted.producer.map(d => decisionRow(d))));
    out.push(group({ title: 'Niches' }, board.niches.length ? M.rankRows(board.niches).map(r => scoreRow(r, r.status !== 'live' ? 'Retired' : '')) : [empty('No niches yet.')]));
    for (const [role, rows] of Object.entries(board.strategies)) {
      out.push(group({ title: M.roleTitle(role) }, rows.length ? M.rankRows(rows).map(r => scoreRow(r, r.status === 'dropped' ? 'Dropped' : r.is_default ? 'Default' : '')) : [empty('No strategies yet.')]));
    }
    if (board.formats.length) out.push(group({ title: 'Formats' }, M.rankRows(board.formats).map(r => scoreRow(r, r.status === 'retired' ? 'Retired' : r.kind === 'card' ? '' : 'No card'))));
    if (board.style_packs?.length) out.push(group({ title: 'Style packs' }, M.rankRows(board.style_packs).map(r => scoreRow(r, r.available === false ? 'Not built yet' : ''))));
    if (board.top_posts?.length) out.push(group({ title: 'Top posts', description: 'The best scored posts across your channels.' }, board.top_posts.slice(0, 5).map(t => row({
      title: t.title, description: `${M.platformName(t.platform)}, ${t.niche}`, attrs: { 'data-top-post': t.post_id },
      control: [el('span', { class: 'sc-score', text: typeof t.score === 'number' ? t.score.toFixed(1) : '' }), t.posted_url ? el('a', { class: 'btn quiet', href: t.posted_url, target: '_blank', rel: 'noopener noreferrer', text: 'Open post', 'aria-label': `Open the live post of ${t.title}` }) : null] }))));
    out.push(group({ title: 'Recent decisions', description: 'Every retirement, promotion and swap is kept with its numbers.' },
      sorted.recent.length ? sorted.recent.slice(0, 12).map(d => decisionRow(d)) : [empty('No decisions yet.')]));
    out.push(settingsGroup());
    return out;
  }

  // Analytics in the 2.4.0 layout keeps today's decisions, strategies and team settings under the drawn tiles.
  // The decisions have their own page now (Analytics' Decisions tile opens it).
  function scoreboardKept(board) {
    const out = [];
    for (const [role, rows] of Object.entries(board.strategies || {})) {
      if (rows.length) out.push(group({ title: M.roleTitle(role) }, M.rankRows(rows).map(r => scoreRow(r, r.status === 'dropped' ? 'Dropped' : r.is_default ? 'Default' : ''))));
    }
    out.push(settingsGroup(), note(`${M.weightsText(board.weights)} ${M.minimumText(board.minimum)}`));
    return out;
  }

  function settingsGroup() {
    const s = data.settings || {};
    const pct = M.weightPercents(s.weights || { views: 0.4, watch: 0.4, engagement: 0.2 });
    const inputs = Object.fromEntries(M.WEIGHTS.map(([k, label]) => [k, el('input', { type: 'number', min: '0', max: '100', step: '1', inputmode: 'numeric', 'aria-label': `${label} weight, percent`, value: String(pct[k]) })]));
    const status = el('p', { class: 'set-error', role: 'alert' });
    const save = btn('Save weights', async () => {
      status.textContent = '';
      const built = M.weightsFromPercents(Object.fromEntries(Object.entries(inputs).map(([k, n]) => [k, n.value])));
      if (built.error) { status.textContent = built.error; return; }
      data.settings = await put('/settings', { weights: built.weights });
      toast('Weights saved. Scores use them from now on.'); draw();
    }, '', { 'aria-label': 'Save score weights' });
    const batch = selectOf('One-tap batch approval', [['off', 'Off'], ['on', 'On']], s.batch_approval ? 'on' : 'off');
    batch.addEventListener('change', async () => {
      try { data.settings = await put('/settings', { batch_approval: batch.value === 'on' }); toast(batch.value === 'on' ? 'Batch approval is on.' : 'Batch approval is off.'); }
      catch (error) { say(error); batch.value = data.settings?.batch_approval ? 'on' : 'off'; }
    });
    return group({ title: 'Team settings', description: 'Each part is ranked within its platform before mixing, so these are shares of the score.' }, [
      ...M.WEIGHTS.map(([k, label]) => row({ title: label, control: inputs[k] })), row({ title: 'Save', description: 'Shares of 100. Scores use them from the next read.', control: save, below: status }),
      row({ title: 'One-tap batch approval', description: 'Approve every post waiting for you with one tap. Off by default: each post gets its own OK.', control: batch })]);
  }
  function scoreRow(r, tag) {
    const enough = r.eligible && r.score != null;
    return row({ title: [r.name, tag ? pill(tag, 'muted') : null], attrs: { 'data-score-row': r.name },
      description: enough ? `${r.posts_scored} posts scored over ${Math.round(r.age_days)} days` : `${r.not_yet || 'No posts yet'}. ${r.posts_posted} posted.`,
      control: enough ? el('span', { class: 'sc-score', text: M.scoreText(r) }) : pill('Needs more data', 'muted') });
  }
  function decisionRow(d, controls) {
    const [label, tone] = M.decisionStatus(d);
    return row({ title: [M.decisionTitle(d)], description: [d.reason, M.decisionNumbers(d) ? ` (${M.decisionNumbers(d)})` : '', M.decisionEvidence(d) ? ` ${M.decisionEvidence(d)}` : ''].join(''),
      control: controls || [pill(label, tone), el('span', { class: 'sc-dim', text: longDate(d.at) })], attrs: { 'data-decision-id': d.id } });
  }
  async function confirmDecision(d) {
    const consequence = d.kind === 'retire' ? ` Its live channels are archived with their history kept. Nothing is deleted.`
      : d.kind === 'add' ? ' The niche starts with no channels. Create them yourself on each platform, then add them in Channels.' : '';
    const ok = await confirmDialog({ title: `${M.decisionTitle(d)}?`, message: `${d.reason}${consequence}`, confirmLabel: 'Confirm', danger: false });
    if (!ok) return;
    await send(`/decisions/${d.id}/confirm`, { actor: 'user' }); toast('Confirmed.'); await reload();
  }
  async function rejectDecision(d) { await send(`/decisions/${d.id}/reject`, { reason: '' }); toast('Rejected. Nothing changed.'); await reload(); }
  function decisionAsk(d) {
    return decisionRow(d, [
      btn('Confirm', () => confirmDecision(d), 'primary', { 'aria-label': `Confirm: ${M.decisionTitle(d)}` }),
      btn('Reject', () => rejectDecision(d), 'quiet danger', { 'aria-label': `Reject: ${M.decisionTitle(d)}` })]);
  }

  // -- format cards and ports ----------------------------------------------------------------------

  async function formatsView() {
    const got = await get('/formats');
    const packs = got.style_packs || [];
    if (v2) {
      // 2.4.0: a card a format; its full card (beats, sources, ports) opens in a panel, exactly as today.
      const board = await get('/scoreboard').catch(() => null);
      const platformsOf = card => {
        const niches = new Set(got.ports.filter(p => p.format_id === card.id && p.status !== 'retired' && p.status !== 'rejected').map(p => p.niche_id));
        const seen = data.channels.filter(c => niches.has(c.niche_id) && c.status !== 'archived').map(c => c.platform);
        if (!seen.length && card.audience?.platform) seen.push(card.audience.platform);
        return [...new Set(seen)].map(M.platformName);
      };
      return V2.formatCards(got.formats.map(card => {
        const ranked = board?.formats?.find(r => r.id === card.id || r.name === card.name);
        // Active once the scoreboard can judge it; Testing while its posts gather numbers.
        return { id: card.id, name: card.name, state: card.status === 'retired' ? 'Retired' : ranked?.eligible && ranked.score != null ? 'Active' : 'Testing',
          score: ranked?.eligible ? ranked.score : null, platforms: platformsOf(card),
          open: event => openPanelDialog({ title: card.name, body: el('div', { class: 'sc-dialog' }, [formatCard(card, got.ports.filter(p => p.format_id === card.id), packs)]), className: 'sc-dialog-panel', opener: event?.currentTarget }) };
      }));
    }
    const out = [note('A format card is the structure of a video that worked somewhere else: its premise, beats, length and audience, with the links and dates behind every number. The Researcher can propose porting it into one of your niches with a new premise, our own mascot, title and look. The Evaluator checks each port before any episode is made, and every post still waits for your OK.')];
    if (!got.formats.length) out.push(empty('No format cards yet. The Researcher writes one when it finds a format that works, with its sources.'));
    for (const card of got.formats) out.push(formatCard(card, got.ports.filter(p => p.format_id === card.id), packs));
    out.push(group({ title: 'Style packs', description: 'How a post looks and is rendered. Only packs that are built can be picked; cost is a planning estimate, not measured.' },
      packs.map(p => row({ title: p.name, description: p.note, control: pill(p.available ? 'Available' : 'Not built yet', p.available ? 'ok' : 'muted'), attrs: { 'data-pack': p.id } }))));
    return out;
  }

  function formatCard(card, ports, packs) {
    const rows = [
      row({ title: 'Beats', description: card.beats.join(', '), stack: true }),
      row({ title: 'Typical length', control: el('span', { class: 'set-mono', text: M.formatLength(card.length_min_s, card.length_max_s) }) }),
      row({ title: 'Audience', description: M.audienceText(card.audience), stack: true }),
      row({ title: 'Seen in', description: card.source_niche || 'Not named', stack: true }),
      ...card.evidence.map(e => row({ title: [el('a', { href: e.url, text: e.title || e.channel, target: '_blank', rel: 'noopener noreferrer' })],
        description: `${e.channel}. ${M.evidenceText(e)}`, stack: true, attrs: { 'data-evidence': e.url } })),
      row({ title: 'Not ours to use', description: card.do_not_use.join(', ') || 'Nothing listed', stack: true }),
    ];
    if (!ports.length) rows.push(row({ title: 'Ports', description: 'Not ported into any of your niches yet.' }));
    for (const port of ports) rows.push(portRow(port, packs));
    return group({ title: card.name, description: card.premise, cls: 'sc-format' }, rows);
  }

  function portRow(port, packs) {
    const [label, tone] = M.portStatus(port);
    const checks = M.portChecks(port.checks);
    const changes = [['New premise', port.premise], ['Subject', port.subject], ['Mascot', port.mascot], ['Style pack', M.packName(port.style_pack, packs)],
      ['Thumbnail', port.thumbnail], ['Example title', port.example_title]];
    const below = el('div', { class: 'sc-port' }, [
      el('p', { class: 'sc-text', text: `Because: ${port.audience_match}` }),
      ...port.audience_evidence.map(e => el('p', { class: 'sc-dim' }, [el('a', { href: e.url, text: e.supports, target: '_blank', rel: 'noopener noreferrer' }), ` Checked ${e.checked}.`])),
      el('dl', { class: 'sc-changes' }, changes.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v || 'None' })])),
      checks.length ? el('div', { class: 'sc-checks', 'data-port-checks': '' }, checks.map(([name, result, t]) => pill(`${name}: ${result}`, t))) : el('p', { class: 'sc-dim', text: 'Not checked yet.' }),
      ...M.portReasons(port.checks).map(r => el('p', { class: 'sc-dim', text: r })),
      port.checks?.cost ? el('p', { class: 'sc-dim', text: M.costText(port.checks.cost) }) : null,
      port.verdict_reason ? el('p', { class: 'sc-dim', text: `The Evaluator: ${port.verdict_reason}` }) : null]);
    return row({ title: `From ${port.source_niche || 'another niche'} into ${port.niche_name}`, control: pill(label, tone), below, stack: true,
      attrs: { 'data-port-id': port.id } });
  }

  // -- report and numbers import -------------------------------------------------------------------

  async function reportView() {
    const [report, posted] = await Promise.all([get('/report'), get('/posts?state=posted')]);
    const lines = String(report.text || '').split('\n').filter(l => l.trim());
    const sendBtn = btn('Send to my Inbox', async () => { await send('/report/send'); toast('Report sent to your Inbox.'); });
    const out = [group({ title: 'Latest report', description: `${longDate(report.from)} to ${longDate(report.to)}`, actions: [sendBtn] }, [
      el('div', { class: 'sc-report', 'data-report': '' }, lines.slice(1).map(l => el('p', { class: l.startsWith('  ') ? 'sc-report-sub' : '', text: l.trim() })))])];
    out.push(importView(posted.posts));
    return out;
  }

  function importView(posts) {
    const paste = el('textarea', { rows: 6, 'aria-label': 'Paste CSV', placeholder: 'Paste the rows exported from the platform, header row first.' });
    const file = el('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv', 'aria-label': 'Upload CSV' });
    const mapHost = el('div'), result = el('div', { role: 'status', 'aria-live': 'polite' });
    const bring = btn('Read columns', () => read(), '', { 'aria-label': 'Read columns' });
    file.addEventListener('change', async () => { const f = file.files[0]; if (f) { paste.value = await f.text(); read(); } });
    let parsed = null, mapping = {};
    const defaultLength = el('input', { type: 'number', min: '1', 'aria-label': 'Video length in seconds', placeholder: 'e.g. 45' });
    defaultLength.addEventListener('input', () => preview());
    function read() {
      parsed = M.parseCsv(paste.value); mapping = M.guessMapping(parsed.headers);
      if (parsed.headers.length < 2 || !parsed.rows.length) { mapHost.replaceChildren(el('p', { class: 'set-error', role: 'alert', text: 'Add a header row and at least one row of numbers.' })); result.replaceChildren(); return; }
      const rows = M.IMPORT_FIELDS.map(field => {
        const choice = selectOf(`Column for ${field.label}`, [['-1', field.required ? 'Choose a column' : 'Not in my file'], ...parsed.headers.map((h, i) => [String(i), h || `Column ${i + 1}`])], String(mapping[field.key]));
        choice.addEventListener('change', () => { mapping[field.key] = Number(choice.value); preview(); });
        return row({ title: field.label + (field.required ? '' : ' (optional)'), control: choice });
      });
      rows.push(row({ title: 'Video length if the file has none', description: 'Seconds. Used for every row without a length.', control: defaultLength }));
      mapHost.replaceChildren(group({ title: 'Match your columns', description: `${parsed.rows.length} row${parsed.rows.length === 1 ? '' : 's'} found.` }, rows));
      preview();
    }
    function preview() {
      if (!parsed) return;
      if (!posts.length) { result.replaceChildren(note('Numbers attach to posted posts. Mark a post as posted from the Pipeline first.')); return; }
      const built = M.buildImport(parsed.rows, mapping, posts, { defaultLength: Number(defaultLength.value) || null });
      const children = [el('p', { class: 'sc-import-count', text: `${built.body.rows.length} of ${parsed.rows.length} rows ready.` })];
      if (built.problems.length) children.push(el('ul', { class: 'sc-problems' }, built.problems.slice(0, 8).map(p => el('li', { text: p.line ? `Line ${p.line}: ${p.text}` : p.text }))));
      if (built.problems.length > 8) children.push(el('p', { class: 'sc-dim', text: `And ${built.problems.length - 8} more.` }));
      if (built.body.rows.length) children.push(btn(`Import ${built.body.rows.length} row${built.body.rows.length === 1 ? '' : 's'}`, async () => {
        const stored = await send('/metrics/import', built.body);
        toast(`Imported ${stored.stored} rows.`); paste.value = ''; parsed = null; mapHost.replaceChildren(); result.replaceChildren(note(`Imported ${stored.stored} rows.`));
      }, 'primary'));
      result.replaceChildren(...children);
    }
    return group({ title: 'Import numbers', description: 'Analytics exported from YouTube, TikTok or Instagram. Each row needs its post, views and average view duration.', cls: 'sc-import' }, [
      row({ title: 'CSV file', control: file }), row({ title: 'Or paste it', control: [paste, bring], stack: true }), mapHost, result]);
  }

  // -- the Content setup (onboarding): a checklist on the All channels dashboard -----------------------------------
  // Each step's real state from the server (services/content_studio/setup.py plus what this screen loads), the action
  // inline, until every required step is done. Hide puts it away; Set up in the rail brings it back.

  const setupSteps = () => M.setupSteps({ own: !!features.studio_free_direction, setup: data.setup || {}, channels: data.channels, styles: data.styles, sheets: data.sheets,
    packsWaiting: data.packsWaiting, yt: data.yt, social: data.social, pubItems: pubItems(), approvals: data.approvals });
  const setupShown = () => !!data.setup && !data.setup.dismissed && !M.setupDone(setupSteps());

  async function openSetup() {
    if (data.setup?.dismissed) { try { data.setup = await put('/setup', { dismissed: false }); } catch (error) { say(error); } }
    scope = 'all'; tab = 'dashboard'; focusSetup = true; await draw();
  }
  let focusSetup = false;

  function setupCard() {
    const steps = setupSteps(), left = M.setupLeft(steps), required = steps.filter(s => s.required).length;
    const hide = btn('Hide setup', async () => { data.setup = await put('/setup', { dismissed: true }); toast('Setup hidden. Set up in the list on the left brings it back.'); await draw(); },
      'quiet', { 'aria-label': 'Hide the Content setup' });
    return el('section', { class: 'sc-setup', 'data-setup': '', 'aria-labelledby': 'sc-setup-title' }, [
      el('header', { class: 'sc-setup-head' }, [
        el('div', {}, [el('h3', { id: 'sc-setup-title', class: 'sc-setup-title', tabindex: '-1', text: 'Content setup' }),
          el('p', { class: 'sc-dim', 'data-setup-left': left.length, text: left.length ? `${required - left.length} of ${required} required steps done. ${M.approvalLine(data.setup)} Kairos never creates accounts.` : 'Every required step is done.' })]),
        data.channels.length || data.niches.length ? hide : null]),
      el('ol', { class: 'sc-steps' }, steps.map(setupStep))]);
  }

  function setupStep(step) {
    const [label, tone] = M.STEP_STATE_TEXT[step.state] || ['', 'muted'];
    const mark = el('span', { class: `sc-step-mark is-${step.state}`, 'aria-hidden': 'true', text: step.state === 'done' ? '' : String(step.n) });
    if (step.state === 'done') mark.innerHTML = ICONS.check || '';
    return el('li', { class: `sc-step is-${step.state}`, 'data-step': step.id, 'data-state': step.state }, [mark,
      el('div', { class: 'sc-step-body' }, [
        el('div', { class: 'sc-step-head' }, [el('span', { class: 'sc-step-title', text: step.title }), pill(step.required ? label : step.state === 'done' ? label : 'Optional', tone)]),
        el('p', { class: 'sc-step-why', text: step.why }),
        el('p', { class: 'sc-step-status', 'data-step-status': '', text: step.text }),
        ...stepActions(step)])]);
  }

  // Run one cycle and the daily routines: setup step 7 and the 2.4.0 Team page share them (each asks first).
  const capText = () => { const c = data.setup?.team?.budget?.monthly_usd; return c != null ? `$${Math.round(c)}` : null; };
  async function runCycle(channelId) {
    const c = channelOf(channelId), cap = capText();
    if (!c) return;
    const ok = await confirmDialog({ title: `Run one cycle for ${c.handle}?`, message: `The Producer runs today's cycle for ${M.channelName(c)} now: a topic, a script, a render and a post draft. ${M.handsOff(data.setup) ? 'Hands-off posting is on, so the Producer approves it and Kairos posts it.' : 'The post waits for your OK in Approvals; nothing is posted.'}${cap ? ` It counts toward the team's ${cap} monthly cap.` : ''}`, confirmLabel: 'Run one cycle', danger: false });
    if (!ok) return;
    const out = await send('/setup/run-cycle', { channel_id: c.id });
    data.setup = out.setup; toast(out.started ? `The Producer started a cycle for ${c.handle}. ${M.handsOff(data.setup) ? 'It approves the post itself (hands-off posting).' : 'Its post comes to Approvals.'}` : 'That cycle is already running.'); await draw();
  }
  async function setRoutines(enabled) {
    if (!enabled) { const out = await send('/setup/routines', { enabled: false }); data.setup = out.setup; toast('Routines paused.'); await draw(); return true; }
    const cap = capText();
    const ok = await confirmDialog({ title: 'Turn on the team\'s daily routines?', message: `The Producer runs the content cycle every day for every live channel, the weekly review on Mondays, and the Executor takes a daily metrics snapshot. ${M.approvalLine(data.setup)} ${cap ? `Spending stops at the ${cap} monthly cap.` : 'No monthly spend cap is set: set one in Bots > Usage first.'}`, confirmLabel: 'Turn on routines', danger: false });
    if (!ok) return false;
    const out = await send('/setup/routines', { enabled: true }); data.setup = out.setup; toast(`Routines on: ${out.changed.join(', ') || 'already on'}.`); await draw();
    return true;
  }

  function stepActions(step) {
    const row = (...nodes) => { const list = nodes.filter(Boolean); return list.length ? el('div', { class: 'sc-actions sc-step-actions' }, list) : null; };
    const firstLive = data.channels.find(c => c.status === 'live' && !c.paused);
    switch (step.id) {
      case 'team': return [step.state === 'done' ? null : row(btn('Add the Content Studio team', openTeamTemplate, 'primary', { 'aria-label': 'Import the Content Studio team template' }))];
      case 'channel': return [row(btn(step.state === 'done' ? 'Add another channel' : 'Add a channel', () => addChannelDialog(), step.state === 'done' ? 'quiet' : 'primary', { 'aria-label': step.state === 'done' ? 'Add another channel' : 'Add your first channel' }))];
      case 'look': {
        const c = step.channel != null ? channelOf(step.channel) : null;
        return [c ? row(btn(`Open ${c.handle} settings`, () => go(c.id, 'settings'), 'primary', { 'aria-label': `Choose the look of ${M.channelName(c)}` })) : null];
      }
      case 'approve': return [step.state === 'done' ? null : row(step.waiting ? btn('Review in Approvals', () => select('approvals'), 'primary') : null,
        btn('Open Styles', () => go('lib:styles'), step.waiting ? 'quiet' : 'primary'), btn('Open Characters', () => go('lib:characters'), 'quiet'))];
      case 'youtube': {
        if (step.stage === 'none' || step.stage === 'unknown') return [];
        if (step.stage === 'done') return [row(btn('Open Connections', () => go('lib:connections'), 'quiet', { 'aria-label': 'Open YouTube connections' }))];
        if (step.stage === 'project') return [googleRoles(null), projectGuide()];
        const out = [googleRoles(step.project)];
        if (step.stage === 'account') {
          const link = data.yt.channels.find(l => l.channel_id === step.channel);
          if (link) out.push(row(btn(`Choose ${link.handle}'s Google account`, () => accountChooser('analytics', data.yt, link), 'primary', { 'aria-label': `Connect ${link.handle} to YouTube analytics` })));
        }
        if (step.stage === 'problem') {
          for (const link of data.yt.channels.filter(l => (l.problem || l.needs_reconnect) && data.channels.some(c => c.id === l.channel_id && c.status !== 'archived'))) {
            const problem = link.needs_reconnect && !link.problem ? { kind: 'signed_out' } : link.problem;
            out.push(el('div', { class: 'sc-step-channel', 'data-step-channel': link.channel_id }, [el('p', { class: 'sc-step-channel-name', text: link.handle }), youtubeFix('analytics', data.yt, link, problem),
              problem.kind === 'signed_out' || problem.kind === 'sign_in_refused' || problem.kind === 'scopes' || problem.kind === 'not_owned'
                ? row(btn(link.google_account ? 'Change account' : 'Connect', () => accountChooser('analytics', data.yt, link), 'quiet', { 'aria-label': `Choose the Google account of ${link.handle}` })) : null]));
          }
        }
        return out;
      }
      case 'social': return [row(btn('Open Connections', () => go('lib:connections'), 'quiet', { 'aria-label': 'Open TikTok and Instagram connections' })),
        el('p', { class: 'sc-dim', text: 'To register your own TikTok and Meta apps, follow the "TikTok and Instagram App Registration (Guide)" note in your Kairos notes. Page reads stay as the fallback.' })];
      case 'start': {
        if (step.state === 'blocked') return [];
        const choices = data.channels.filter(c => c.status === 'live' && !c.paused);
        const pick = choices.length ? selectOf('Channel for one cycle now', choices.map(c => [String(c.id), M.channelName(c)]), String(firstLive?.id ?? choices[0].id)) : null;
        const cap = step.cap != null ? `$${Math.round(step.cap)}` : null;
        const run = pick ? btn(step.running ? 'Cycle running' : 'Run one cycle now', () => runCycle(Number(pick.value)), 'primary', { 'aria-label': 'Run one cycle now', ...(step.running ? { disabled: '' } : {}) }) : null;
        const total = step.routinesTotal;
        const routines = !total ? null : step.routinesOn < total ? btn('Turn on daily routines', () => setRoutines(true), step.ran ? 'primary' : '', { 'aria-label': 'Turn on the team\'s daily routines' })
          : btn('Pause routines', () => setRoutines(false), 'quiet', { 'aria-label': 'Pause the team\'s routines' });
        return [pick ? row(el('label', { class: 'sc-inline-field' }, [el('span', { class: 'sc-dim', text: 'Channel' }), pick]), run) : null, row(routines),
          el('p', { class: 'sc-dim', 'data-cap': '', text: cap ? `Monthly spend cap: ${cap}. The team stops when it is reached.` : 'No monthly spend cap is set yet (Bots > Usage).' })];
      }
      case 'post': return [row(step.toApprove ? btn('Go to Approvals', () => select('approvals'), 'primary') : null, step.ready ? btn('Open Publishing', () => { pubFilter = 'all'; select('publishing'); }, step.toApprove ? 'quiet' : 'primary') : null)];
      default: return [];
    }
  }

  // -- dashboards ----------------------------------------------------------------------------------

  // A dashboard card: a title, its body and a way into the tab it sums up.
  function tile(key, title, body, more = null) {
    return el('section', { class: `sc-tile sc-tile-${key}`, 'data-tile': key, 'aria-label': title }, [
      el('h3', { class: 'sc-tile-title', text: title }), el('div', { class: 'sc-tile-body' }, [].concat(body).filter(Boolean)),
      more ? el('div', { class: 'sc-tile-foot' }, [].concat(more)) : null]);
  }
  const moreBtn = (label, fn, aria) => btn(label, fn, 'quiet sc-more', aria ? { 'aria-label': aria } : {});
  const stat = (value, label, key) => el('div', { class: 'sc-stat', 'data-stat': key }, [el('span', { class: 'sc-stat-value', text: value }), el('span', { class: 'sc-stat-label', text: label })]);
  const numbersLine = n => n ? `${M.compact(n.views)} views, ${M.durationText(n.avg)} average view, ${M.compact(n.likes)} likes` : 'No numbers yet.';

  function needsTile(rows, channel = null) {
    const body = rows.length ? el('ul', { class: 'sc-needs' }, rows.map(r => el('li', {}, [btn(r.text, () => {
      if (r.filter) pubFilter = r.filter;
      if (channel) { tab = r.tab; draw(); } else select(r.tab);
    }, 'quiet sc-need', { 'data-need': r.key })])))
      : el('p', { class: 'sc-dim', text: channel ? 'Nothing from this channel needs you right now.' : 'Nothing needs you right now.' });
    return tile('needs', 'What needs you', body);
  }
  function upcomingTile(items, channel = null) {
    const body = items.length ? el('ul', { class: 'sc-list' }, items.map(item => {
      const open = el('button', { type: 'button', class: 'sc-line', 'data-pub': item.post_id, 'aria-label': `${item.title}, ${M.platformName(item.platform)} ${item.handle}, ${M.timeText(item.scheduled_at)}` }, [
        el('span', { class: 'sc-line-when', text: M.timeText(item.scheduled_at) }), el('span', { class: 'sc-line-title', text: item.title }),
        channel ? null : el('span', { class: 'sc-line-meta', text: `${M.platformName(item.platform)} ${item.handle}` })]);
      open.addEventListener('click', () => openPub(item, open));
      return el('li', {}, [open]);
    })) : el('p', { class: 'sc-dim', text: 'Nothing scheduled yet. A post gets a time in Publishing (Schedule).' });
    return tile('upcoming', 'Coming up', body, moreBtn('Open calendar', () => { tab = 'calendar'; draw(); }));
  }
  function pipelineTile(items) {
    const counts = M.pipelineCounts(items), overdue = items.filter(i => i.overdue).length;
    return tile('pipeline', 'Pipeline', [el('div', { class: 'sc-stats' }, counts.map(c => stat(String(c.count), c.title, c.id))),
      overdue ? el('p', { class: 'sc-dim', text: `${overdue} overdue.` }) : null], moreBtn('Open pipeline', () => { tab = 'pipeline'; draw(); }));
  }

  async function overviewDashboard() {
    const items = pubItems(), latest = M.latestPosted(items, 4);
    const [nums, board, report] = await Promise.all([numbersFor(latest.map(i => i.post_id)), get('/scoreboard').catch(() => null), get('/report').catch(() => null)]);
    const latestBody = latest.length ? el('ul', { class: 'sc-list' }, latest.map((item, i) => el('li', { class: 'sc-latest', 'data-latest': item.post_id }, [
      avatar(channelOf(item.channel_id) || { handle: item.handle }),
      el('div', { class: 'sc-latest-text' }, [el('span', { class: 'sc-line-title', text: item.title }),
        el('span', { class: 'sc-line-meta', text: `${M.platformName(item.platform)} ${item.handle}, posted ${M.timeText(item.posted_at)}` }),
        el('span', { class: 'sc-latest-numbers', text: numbersLine(nums[i]) })]),
      item.posted_url ? el('a', { class: 'btn quiet', href: item.posted_url, target: '_blank', rel: 'noopener noreferrer', text: 'Open', 'aria-label': `Open the live post of ${item.title} on ${M.platformName(item.platform)}` }) : null])))
      : el('p', { class: 'sc-dim', text: 'Nothing posted yet.' });
    const best = board ? M.rankRows(board.niches || []).find(r => r.eligible && r.score != null) : null;
    const analyticsBody = board ? [el('div', { class: 'sc-stats' }, [stat(String(board.posts_posted ?? 0), 'posts posted', 'posted'), stat(String(board.posts_scored ?? 0), 'with 7 day numbers', 'scored'),
      stat(best ? best.score.toFixed(1) : 'None yet', best ? `best niche, ${best.name}` : 'niche scored', 'best')]),
      el('p', { class: 'sc-dim', text: M.minimumText(board.minimum) })] : el('p', { class: 'sc-dim', text: 'The scoreboard did not load.' });
    const lines = report ? String(report.text || '').split('\n').filter(l => l.trim()).slice(1, 5) : [];
    const channels = data.channels.map(c => {
      const open = el('button', { type: 'button', class: 'sc-line sc-channel-line', 'data-open-channel': c.id, 'aria-label': `Open ${M.channelName(c)}` }, [avatar(c),
        el('span', { class: 'sc-line-title', text: c.handle }), el('span', { class: 'sc-line-meta', text: M.platformName(c.platform) }), pill(M.channelState(c).label, M.channelState(c).tone)]);
      open.addEventListener('click', () => go(c.id));
      return el('li', {}, [open]);
    });
    return [setupShown() ? setupCard() : null, el('div', { class: 'sc-tiles' }, [
      needsTile(M.needsYou(needsInput())),
      tile('latest', 'Latest posts', latestBody, moreBtn('Open publishing', () => { pubFilter = 'all'; tab = 'publishing'; draw(); })),
      tile('analytics', 'Analytics', analyticsBody, moreBtn('Open analytics', () => { tab = 'analytics'; draw(); })),
      tile('report', 'Weekly report', lines.length ? lines.map(l => el('p', { class: 'sc-report-line', text: l.trim() })) : el('p', { class: 'sc-dim', text: 'The report did not load.' }),
        moreBtn('Open report', () => { tab = 'report'; draw(); })),
      upcomingTile(M.upcoming(items, Date.now() / 1000, 5)),
      pipelineTile(data.items),
      tile('channels', 'Your channels', channels.length ? el('ul', { class: 'sc-list' }, channels) : el('p', { class: 'sc-dim', text: 'No channels yet.' }),
        moreBtn('Add a channel', () => addChannelDialog()))])];
  }

  async function channelDashboard(channel) {
    const items = pubItems(), posted = M.latestPosted(items, 12, channel.id);
    const nums = await numbersFor(posted.map(i => i.post_id));
    const latest = posted[0], n = nums[0];
    const latestBody = latest ? [el('p', { class: 'sc-latest-title', text: latest.title }),
      el('p', { class: 'sc-dim', text: `Posted ${M.timeText(latest.posted_at)}${n?.at ? `. Numbers from ${M.timeText(n.at)}${n.source ? ` (${n.source})` : ''}` : ''}.` }),
      n ? el('div', { class: 'sc-stats' }, [stat(M.compact(n.views), 'views', 'views'), stat(M.durationText(n.avg), 'average view', 'avg'), stat(M.compact(n.likes), 'likes', 'likes'),
        stat(M.compact(n.comments), 'comments', 'comments'), stat(M.compact(n.shares), 'shares', 'shares'), stat(M.compact(n.follows), 'follows gained', 'follows')])
        : el('p', { class: 'sc-dim', text: 'No numbers yet. They come from the platform once it is read (Analytics).' })]
      : el('p', { class: 'sc-dim', text: 'Nothing posted on this channel yet.' });
    const totals = M.numberTotals(nums);
    const all = M.forChannel(items, channel.id);
    const numbersBody = [el('div', { class: 'sc-stats' }, [stat(String(all.filter(i => i.state === 'posted').length), 'posts posted', 'posted'),
      stat(M.compact(totals.views), 'views', 'views'), stat(M.compact(totals.follows), 'follows gained', 'follows'), stat(M.durationText(totals.avg), 'average view', 'avg')]),
      el('p', { class: 'sc-dim', text: totals.posts ? `Over the ${totals.posts} latest post${totals.posts === 1 ? '' : 's'} with numbers.` : 'No numbers read yet.' })];
    return [el('div', { class: 'sc-tiles' }, [
      tile('latest', 'Latest post performance', latestBody, [latest?.posted_url ? el('a', { class: 'btn quiet sc-more', href: latest.posted_url, target: '_blank', rel: 'noopener noreferrer', text: 'Open post', 'aria-label': `Open the live post of ${latest.title}` }) : null,
        moreBtn('Open analytics', () => { tab = 'analytics'; draw(); })]),
      tile('numbers', 'Channel numbers', numbersBody),
      needsTile(M.needsYou(needsInput(), channel.id), channel),
      upcomingTile(M.upcoming(items, Date.now() / 1000, 5, channel.id), channel),
      pipelineTile(M.channelItems(data.items, channel)),
      tile('look', 'Look and voice', [el('p', { class: 'sc-text', text: M.channelLookText(channel, data.styles?.available) }),
        channel.voice ? el('p', { class: 'sc-dim', text: `Narrator voice ${channel.voice}.` }) : null], moreBtn('Open settings', () => { tab = 'settings'; draw(); }))])];
  }

  // -- one channel's analytics: its numbers post by post, its niche on the scoreboard, its week, where numbers come from ---
  async function channelAnalytics(channel) {
    const items = pubItems(), posted = M.latestPosted(items, 12, channel.id);
    const [nums, board] = await Promise.all([numbersFor(posted.map(i => i.post_id)), get('/scoreboard').catch(() => null)]);
    const totals = M.numberTotals(nums);
    const out = [el('div', { class: 'sc-stats sc-stats-wide' }, [stat(M.compact(totals.views), 'views', 'views'), stat(M.durationText(totals.avg), 'average view', 'avg'),
      stat(M.compact(totals.likes), 'likes', 'likes'), stat(M.compact(totals.comments), 'comments', 'comments'), stat(M.compact(totals.shares), 'shares', 'shares'), stat(M.compact(totals.follows), 'follows gained', 'follows')]),
      note(totals.posts ? `Totals over the ${totals.posts} latest post${totals.posts === 1 ? '' : 's'} with numbers, from each post's newest reading.` : 'No numbers read yet for this channel.')];
    out.push(group({ title: 'Posts', description: 'Newest first, with each post\'s newest numbers.' }, posted.length ? posted.map((item, i) => row({
      title: item.title, description: `Posted ${M.timeText(item.posted_at)}. ${numbersLine(nums[i])}`, attrs: { 'data-post-numbers': item.post_id },
      control: item.posted_url ? el('a', { class: 'btn quiet', href: item.posted_url, target: '_blank', rel: 'noopener noreferrer', text: 'Open post', 'aria-label': `Open the live post of ${item.title}` }) : null })) : [empty('Nothing posted on this channel yet.')]));
    const niche = board?.niches?.find(r => r.id === channel.niche_id);
    const owner = M.postChannels(items);
    const tops = (board?.top_posts || []).filter(t => owner[t.post_id] === channel.id);
    out.push(group({ title: 'Scoreboard', description: board ? M.weightsText(board.weights) : 'The scoreboard did not load.' }, [
      niche ? scoreRow(niche, niche.status !== 'live' ? 'Retired' : '') : empty('Its niche is not on the scoreboard yet.'),
      ...tops.map(t => row({ title: t.title, description: 'One of the team\'s best scored posts.', control: el('span', { class: 'sc-score', text: typeof t.score === 'number' ? t.score.toFixed(1) : '' }), attrs: { 'data-top-post': t.post_id } }))]));
    out.push(group({ title: 'Report', description: 'This channel\'s week.' }, [el('div', { class: 'sc-report', 'data-channel-report': '' }, M.channelWeek(channel, items, Date.now() / 1000, niche).map(l => el('p', { text: l })))]));
    const source = [];
    if (channel.platform === 'youtube') source.push(row({ title: 'YouTube analytics', description: M.analyticsText(data.yt), attrs: { 'data-numbers-source': 'youtube' },
      control: [pill(M.connectionState(data.yt)[0], M.connectionState(data.yt)[1]), data.yt?.connected ? btn('Sync now', async () => { const res = await send('/analytics/youtube/sync'); toast(M.syncText(res.result)); await reload(); }, '', { 'aria-label': 'Sync YouTube numbers now' }) : btn('Connections', () => go('lib:connections'), 'quiet', { 'aria-label': 'Open YouTube connections' })] }));
    const reads = data.pub?.page_reads?.platforms?.[channel.platform];
    if (reads) source.push(row({ title: `${reads.name} page reads`, description: M.pageReadText(reads), attrs: { 'data-numbers-source': channel.platform },
      control: [pill(reads.on ? 'On' : 'Off', reads.on ? 'ok' : 'muted'), btn('Connections', () => go('lib:connections'), 'quiet', { 'aria-label': `Open ${reads.name} connections` })] }));
    source.push(row({ title: 'Import numbers', description: 'Exported a CSV from the platform? Import it in All channels, Report.', control: btn('Open', () => { scope = 'all'; tab = 'report'; draw(); }, 'quiet', { 'aria-label': 'Open the numbers import' }) }));
    out.push(group({ title: 'Where the numbers come from' }, source));
    return out;
  }

  // -- layout ------------------------------------------------------------------------------------

  const LIB_TEXT = { formats: 'Format cards the Researcher found and the ports the Evaluator checked.', styles: 'Style packs: how a channel\'s videos look and sound.',
    characters: 'Characters for the Flat 2D pack, each version with its reference sheet.', connections: 'Your YouTube project, your TikTok and Meta apps, TikTok and Instagram page reads, and the niches.' };
  let focusAfter = null;
  // Go to a scope: 'all', a channel id or 'lib:<library>'. Each scope opens on its first tab.
  function go(next, nextTab = null) { scope = M.parseScope(next); tab = nextTab; page = null; focusAfter = `[data-scope="${scope}"]`; draw(); }
  // A tab of the current scope; from a library it is a tab of All channels.
  function select(next) { if (typeof scope === 'string' && scope !== 'all') scope = 'all'; tab = next; page = null; draw(); }

  function waitingCount(channelId = null) {
    if (channelId == null) return data.approvals.length + data.plans.length + data.sheets.length + data.packsWaiting.length;
    const owner = M.postChannels(pubItems());
    return M.forChannel(data.approvals, channelId).length + data.plans.filter(p => owner[p.post_id] === channelId).length;
  }

  function rail() {
    const item = (value, label, { icon = null, sub = null, count = 0, attrs = {} } = {}) => {
      const on = String(scope) === String(value), { 'aria-label': named = label, ...rest } = attrs;
      const node = el('button', { type: 'button', class: `sc-rail-item${on ? ' is-on' : ''}`, 'data-scope': String(value), ...(on ? { 'aria-current': 'page' } : {}),
        'aria-label': named + (count ? `, ${count} waiting for you` : ''), title: named + (count ? `, ${count} waiting for you` : ''), ...rest }, [
        icon, el('span', { class: 'sc-rail-text' }, [el('span', { class: 'sc-rail-name', text: label }), sub]),
        count ? el('span', { class: 'sc-rail-count', 'aria-hidden': 'true', text: String(count) }) : null]);
      node.addEventListener('click', () => go(value));
      return node;
    };
    const everyone = M.needsCount(M.needsYou(needsInput()));
    const nodes = [item('all', 'All channels', { icon: el('span', { class: 'sc-avatar sc-avatar-all', 'aria-hidden': 'true' }, [el('span'), el('span'), el('span'), el('span')]), count: everyone })];
    for (const { niche, channels } of M.groupChannels(data.niches, data.channels)) {
      if (!channels.length && niche.status !== 'live') continue;
      nodes.push(el('p', { class: 'sc-rail-heading', text: niche.status === 'live' ? niche.name : `${niche.name}, retired` }));
      if (!channels.length) nodes.push(el('p', { class: 'sc-rail-none', text: 'No channels yet.' }));
      for (const c of channels) {
        nodes.push(item(c.id, c.handle, { icon: avatar(c), count: M.needsCount(M.needsYou(needsInput(), c.id)),
          sub: el('span', { class: 'sc-rail-sub' }, [platformTag(c.platform), c.status === 'archived' ? ' Archived' : c.paused ? ' Paused' : '']),
          attrs: { 'aria-label': `${M.channelName(c)}${c.status === 'archived' ? ', archived' : c.paused ? ', paused' : ''}` } }));
      }
    }
    // The app's own line icons (static strings from icons.js).
    const icon = name => { const node = el('span', { class: 'sc-rail-icon', 'aria-hidden': 'true' }); node.innerHTML = ICONS[name] || ''; return node; };
    const withIcon = (node, name) => { node.prepend(icon(name)); return node; };
    const LIB_ICONS = { formats: 'library', styles: 'design', characters: 'agents', connections: 'settings' };
    const add = withIcon(btn('Add channel', () => addChannelDialog(), 'quiet sc-rail-add', { 'aria-label': 'Add a channel', title: 'Add a channel' }), 'plus');
    // Set up: opens the Content setup again (also after Hide); the count is the required steps still open.
    const left = data.setup ? M.setupLeft(setupSteps()).length : 0;
    const setupLabel = left ? `Content setup, ${left} step${left === 1 ? '' : 's'} left` : 'Content setup';
    const setupItem = data.setup ? withIcon(btn('Set up', openSetup, 'quiet sc-rail-add sc-rail-setup', { 'aria-label': setupLabel, title: setupLabel, 'data-rail-setup': String(left) }), 'check') : null;
    if (setupItem && left) setupItem.append(el('span', { class: 'sc-rail-count', 'aria-hidden': 'true', text: String(left) }));
    const libs = [
      withIcon(btn('Editor', () => openVideos ? openVideos() : document.querySelector('.studio-sections [data-section=videos]')?.click(), 'quiet sc-rail-lib', { 'aria-label': 'Open the video editor', title: 'Open the video editor', 'data-lib': 'editor' }), 'play'),
      ...M.LIBRARIES.map(([id, label]) => item(`lib:${id}`, label, { icon: icon(LIB_ICONS[id]), attrs: { 'data-lib': id } })),
      withIcon(btn('Templates', openTeamTemplate, 'quiet sc-rail-lib', { 'aria-label': 'Open team templates', title: 'Open team templates', 'data-lib': 'templates' }), 'store'),
      // Each bot's report and the team's (static/js/botsActivityReport.js, 2026-11-11).
      ...(data.hasTeam ? [withIcon(btn('Bot reports', openTeamReport, 'quiet sc-rail-lib', { 'aria-label': 'Open the team\'s bot reports', title: 'Open the team\'s bot reports', 'data-lib': 'reports' }), 'agents')] : [])];
    return el('nav', { class: 'sc-rail', 'aria-label': 'Channels and libraries' }, [
      el('div', { class: 'sc-rail-top' }, [...nodes, add, setupItem].filter(Boolean)),
      el('div', { class: 'sc-rail-lower' }, [el('p', { class: 'sc-rail-heading', text: 'Libraries' }), ...libs])]);
  }

  // On phones the rail is this picker.
  function picker() {
    const choose = selectOf('Channel or library', M.pickerOptions(data.niches, data.channels), String(scope));
    choose.addEventListener('change', () => go(choose.value));
    return el('div', { class: 'sc-picker' }, [choose, btn('Add channel', () => addChannelDialog(), 'quiet', { 'aria-label': 'Add a channel' }),
      data.setup ? btn('Set up', openSetup, 'quiet', { 'aria-label': 'Open the Content setup' }) : null]);
  }

  function head(channel) {
    if (channel) {
      const state = M.channelState(channel), niche = data.niches.find(n => n.id === channel.niche_id);
      return el('div', { class: 'sc-head', 'data-head': 'channel' }, [avatar(channel, 'sc-avatar-big'),
        el('div', { class: 'sc-head-text' }, [el('h2', { class: 'sc-title', text: channel.handle }),
          el('p', { class: 'sc-head-meta' }, [platformTag(channel.platform), niche ? el('span', { text: `Niche ${niche.name}` }) : null, pill(state.label, state.tone)])])]);
    }
    if (scope === 'all') {
      const live = data.channels.filter(c => c.status !== 'archived').length, niches = data.niches.filter(n => n.status === 'live').length;
      return el('div', { class: 'sc-head', 'data-head': 'all' }, [el('span', { class: 'sc-avatar sc-avatar-big sc-avatar-all', 'aria-hidden': 'true' }, [el('span'), el('span'), el('span'), el('span')]),
        el('div', { class: 'sc-head-text' }, [el('h2', { class: 'sc-title', text: 'All channels' }),
          el('p', { class: 'sc-head-meta', text: `${live} live channel${live === 1 ? '' : 's'} in ${niches} niche${niches === 1 ? '' : 's'}. Nothing is posted without your OK.` })])]);
    }
    const lib = scope.slice(4), label = M.LIBRARIES.find(l => l[0] === lib)?.[1] || lib;
    return el('div', { class: 'sc-head', 'data-head': 'library' }, [el('div', { class: 'sc-head-text' }, [el('h2', { class: 'sc-title', text: label }), el('p', { class: 'sc-head-meta', text: LIB_TEXT[lib] || '' })])]);
  }

  function views(channel) {
    if (typeof scope === 'string' && scope.startsWith('lib:')) return { formats: formatsView, styles: stylesView, characters: charactersView, connections: connectionsView }[scope.slice(4)];
    if (channel) return { dashboard: () => channelDashboard(channel), pipeline: () => pipelineView(channel), calendar: () => calendarView(channel), approvals: () => approvalsView(channel),
      publishing: () => publishingView(channel), analytics: () => channelAnalytics(channel), settings: () => settingsView(channel) }[tab];
    return { dashboard: overviewDashboard, approvals: () => approvalsView(), pipeline: () => pipelineView(), calendar: () => calendarView(), publishing: () => publishingView(),
      analytics: scoreboardView, report: reportView }[tab];
  }

  async function draw() {
    if (!data) return;
    // Before any channel: the team in two lines, then the setup checklist (no rail yet, so it always shows here).
    // 2.4.0: the Setup page stands in for Content until the first channel (no chips or sections yet).
    if (!data.niches.length && !data.channels.length && v2 && data.setup) { page = { name: 'setup' }; return drawV2(); }
    if (!data.niches.length && !data.channels.length) { root.replaceChildren(emptyState(), ...(data.setup ? [setupCard()] : [])); return; }
    if (v2) return drawV2();
    const channel = typeof scope === 'number' ? channelOf(scope) : null;
    if (typeof scope === 'number' && !channel) scope = 'all';
    const tabs = M.tabsFor(scope);
    if (tabs.length && !tabs.some(t => t[0] === tab)) tab = 'dashboard';
    const bar = tabs.length ? el('div', { class: 'sc-tabs', role: 'tablist', 'aria-label': channel ? `${M.channelName(channel)} sections` : 'All channels sections' }, tabs.map(([id, name]) => {
      const waiting = waitingCount(channel?.id ?? null), count = id === 'approvals' && waiting ? ` ${waiting}` : '';
      const node = el('button', { type: 'button', role: 'tab', class: 'sc-tab', id: `sc-tab-${id}`, 'aria-selected': String(id === tab), 'aria-controls': 'sc-body', 'data-tab': id, text: name + count, tabindex: id === tab ? '0' : '-1' });
      node.addEventListener('click', () => { tab = id; draw(); });
      return node;
    })) : null;
    bar?.addEventListener('keydown', event => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key]; if (!step) return;
      const at = tabs.findIndex(t => t[0] === tab); tab = tabs[(at + step + tabs.length) % tabs.length][0]; focusAfter = '.sc-tabs [role=tab][aria-selected=true]'; draw();
    });
    const panel = el('div', { class: 'sc-body', id: 'sc-body', ...(bar ? { role: 'tabpanel', 'aria-labelledby': `sc-tab-${tab}` } : { role: 'region', 'aria-label': head(channel).textContent }) }, [el('p', { role: 'status', text: 'Loading...' })]);
    const main = el('div', { class: 'sc-main' }, [picker(), data.hasTeam ? handsOffHost() : null, alerts(), data.failed.length ? el('p', { class: 'set-error', role: 'alert', text: 'Some parts did not load. Try again in a moment.' }) : null, head(channel), bar, panel].filter(Boolean));
    // On the calendar the rail folds to its avatars and icons, so the week has the width (names stay in the tooltips).
    root.replaceChildren(el('div', { class: `sc-shell${tab === 'calendar' && tabs.length ? ' is-narrow-rail' : ''}`, 'data-scope': String(scope), 'data-tab': tabs.length ? tab : '' }, [rail(), main]));
    // A narrow tab bar scrolls: keep the open tab in view.
    if (bar) { const on = bar.querySelector('[aria-selected=true]'); if (on) bar.scrollLeft = Math.max(0, on.offsetLeft - (bar.clientWidth - on.offsetWidth) / 2); }
    if (focusAfter) { const target = root.querySelector(focusAfter); if (target) { target.focus(); focusAfter = null; } }
    const shown = `${scope}/${tab}`, build = views(channel);
    try {
      const content = await build();
      if (alive() && `${scope}/${tab}` === shown && panel.isConnected) panel.replaceChildren(...content.filter(Boolean));
      if (focusSetup && panel.isConnected) { focusSetup = false; const title = root.querySelector('.sc-setup-title'); title?.focus(); title?.scrollIntoView?.({ block: 'start' }); }
    } catch (error) { if (alive() && panel.isConnected) panel.replaceChildren(el('p', { role: 'alert', class: 'sc-error', text: M.loadFailure(error) }), btn('Try again', () => draw())); }
  }

  // -- the 2.4.0 layout (studio_content_v2) -----------------------------------------------------------
  // Rejecting from a card or the overview: today's reason box, in a small panel.
  function rejectDialog(post, opener) {
    const reason = el('textarea', { rows: 3, 'aria-label': 'Why are you rejecting this?', maxlength: '500', placeholder: 'Why are you rejecting it? The team sees this.' });
    const body = el('div', { class: 'sc-dialog' }, [reason]);
    const dialog = openPanelDialog({ title: `Reject ${post.title}`, body, className: 'sc-dialog-panel', opener });
    body.append(el('div', { class: 'sc-actions' }, [btn('Reject post', async () => {
      await send(`/posts/${post.id}/reject`, { reason: reason.value.trim() }); dialog.close(); toast('Rejected.'); await reload();
    }, 'danger'), btn('Redraft instead', async () => {
      await send(`/posts/${post.id}/reject`, { reason: reason.value.trim() }); await send(`/posts/${post.id}/redraft`); dialog.close(); toast('Sent back for a new draft.'); await reload();
    }, 'quiet'), btn('Cancel', () => dialog.close(), 'quiet')]));
    reason.focus();
  }
  // A reason, then the action (the plan's and the sheet's Reject on their 2.4.0 cards; the reason goes to the team).
  function reasonDialog({ title, confirm, placeholder, run, opener }) {
    const reason = el('textarea', { rows: 3, 'aria-label': 'What should change?', maxlength: '500', placeholder });
    const body = el('div', { class: 'sc-dialog' }, [reason]);
    const dialog = openPanelDialog({ title, body, className: 'sc-dialog-panel', opener });
    body.append(el('div', { class: 'sc-actions' }, [btn(confirm, async () => { await run(reason.value.trim()); dialog.close(); }, 'danger'), btn('Cancel', () => dialog.close(), 'quiet')]));
    reason.focus();
  }
  const cardPanel = (title, node, opener) => openPanelDialog({ title, body: el('div', { class: 'sc-dialog' }, [node]), className: 'sc-dialog-panel', opener });
  // A long video plan and a character sheet as 2.4.0 approval cards: the same calls as today's cards.
  function planOther(v) {
    const decide = async (what, body = {}) => {
      try { await sendTo(`/api/videos/${v.video_id}/plan/${what}`, v.hash ? { ...body, expected_hash: v.hash } : body); }
      catch (error) { if (String(error?.message || '').startsWith('409:')) await reload(); throw error; }
    };
    return { kind: 'plan', key: v.video_id, title: v.title, sub: `Long video plan · ${(v.chapters || []).length} chapters`, minutes: Math.max(1, Math.round((v.seconds || 0) / 60)), at: v.submitted_at,
      open: opener => cardPanel(`Long video plan: ${v.title}`, planCard(v), opener),
      approve: async () => { await decide('approve'); toast('Plan approved. The team can render it now.'); await reload(); },
      reject: opener => reasonDialog({ title: `Reject the plan of ${v.title}`, confirm: 'Reject plan', placeholder: 'What should change? The team sees this.', opener,
        run: async reason => { await decide('reject', { reason }); toast('Plan rejected.'); await reload(); } }) };
  }
  function sheetOther(v) {
    const title = `${v.name}, version ${v.version}`, base = `${CHARACTERS}/${v.id}/versions/${v.version}`;
    return { kind: 'sheet', key: `${v.id}-${v.version}`, title: v.name, sub: `Character · version ${v.version}`, image: M.sheetUrl(v.id, v.version), at: v.submitted_at,
      open: opener => cardPanel(`Character sheet: ${title}`, sheetCard(v), opener),
      approve: async () => { await sendTo(`${base}/approve`); toast(`${v.name} version ${v.version} approved.`); await reload(); },
      reject: opener => reasonDialog({ title: `Reject ${title}`, confirm: 'Reject sheet', placeholder: 'What should change? The next version follows it.', opener,
        run: async reason => { await sendTo(`${base}/reject`, { reason }); toast('Rejected.'); await reload(); } }) };
  }
  // Watching a video that waits for approval (Dark-review board): its notes at their moments, Reject, Send N edits and Approve.
  function openWatch(post) { page = { name: 'watch', arg: post.id }; focusAfter = '.sc2-page-title'; draw(); }
  // Edit post: a sheet over the video with Title, Caption, Script and Made for kids (the post's own edit route).
  function editPostDialog(post, opener, after) {
    const area = (label, value, rows, max) => { const n = el('textarea', { rows, 'aria-label': label, maxlength: max }); n.value = value || ''; return n; };
    const f = { title: textInput('Title', { value: post.title, maxlength: '200' }), caption: area('Caption', post.caption, 4, '5000'), script: area('Script', post.script_ref, 5, '20000'),
      kids: selectOf('Made for kids', M.KIDS_CHOICES, M.kidsValue(post.made_for_kids)) };
    const sheet = V2.editPostSheet(f, { cancel: () => dialog.close(), save: async () => {
      const changes = M.postChanges(post, { title: f.title.value, caption: f.caption.value, script: f.script.value, kids: f.kids.value });
      if (Object.keys(changes).length) Object.assign(post, await send(`/posts/${post.id}/edit`, changes));
      dialog.close(); toast('Saved.'); after?.();
    } });
    const dialog = openPanelDialog({ title: 'Edit post', body: sheet.body, footer: sheet.footer, className: 'sc-dialog-panel sc2-sheet-panel', opener });
    f.title.focus();
  }
  async function watchPageView(ctx) {
    const post = data.approvals.find(p => p.id === page.arg);
    const notes = (await get(`/posts/${post.id}/notes`)).notes || [];   // unread, the page says so: Approve asks about edits not sent
    const backToList = async () => { page = null; await reload(); };
    const sendNow = async count => { await send(`/posts/${post.id}/send-edits`); toast(`${count === 1 ? 'One edit' : `${count} edits`} sent back to the team.`); await backToList(); };
    return V2.watchPage(ctx, { post, notes, src: M.playableSource(post.render_ref), seconds: post.seconds,
      reject: opener => rejectDialog(post, opener),
      approve: async unsent => {
        if (unsent) {
          const pick = await V2.choiceSheet({ title: 'Send your edits first?', sentence: unsent === 1 ? 'One edit is not sent yet.' : `${unsent} edits are not sent yet.`,
            first: { label: 'Approve as it is', value: 'approve' }, second: { label: M.sendEditsLabel(unsent), value: 'send' } });
          if (pick === 'send') return sendNow(unsent);
          if (pick !== 'approve') return;
        }
        await send(`/posts/${post.id}/approve`); toast('Approved. It is in Publishing, ready to prepare.'); await backToList();
      },
      sendEdits: count => sendNow(count),
      addNote: body => send(`/posts/${post.id}/notes`, body),
      resolve: async note => { await remove(`/posts/${post.id}/notes/${note.id}`); },
      edit: opener => editPostDialog(post, opener, () => draw()),
      parts: [['Script', post.script_ref], ['Caption', post.caption], ['Tags', post.tags], ['Thumbnail', post.thumbnail], ['Why this topic', post.pick_reason]] });
  }
  // The style's sample beside the reference it came from, at matched points, each with what was measured and whether to trust it
  // (studio_references). The frames are temporary; the sample must exist.
  function referenceCompareTile(pack, version) {
    const ref = pack.origin?.reference;
    if (!features.studio_references || !ref?.id) return null;
    const host = el('div', { class: 'sc2-compare-host', 'data-compare-host': '', 'aria-live': 'polite' });
    const go = V2.outline('Compare frames', async () => {
      host.replaceChildren(el('p', { class: 'sc2-dim', role: 'status', text: 'Reading the matched points...' }));
      try { const result = await readCompare(ref.id, pack.id, version); host.replaceChildren(...[comparePanel(result), scorePanel(result)].filter(Boolean)); }
      catch (error) { host.replaceChildren(el('p', { class: 'set-error', role: 'alert', text: M.loadFailure(error) })); }
    }, { 'aria-label': `Compare ${pack.name} with its reference video` });
    return V2.sideTile('Matched points', [host], { key: 'matched', link: go });
  }
  // Recently deleted for one library, as a page of its own (Restore, and Remove expired when something is past 30 days).
  async function trashPageView(ctx) {
    const kind = page.arg, label = M.trashLabel(kind);
    const items = M.trashOf((await api(TRASH)).items, kind);
    const features = await studioFeatures().catch(() => ({}));
    // Delete forever (studio_delete_forever): the desktop asks first, naming the item; a use refuses it with its reason.
    const forever = features.studio_delete_forever ? async item => {
      const out = await trashAct({ action: 'forever', kind, id: item.id });
      if (!out?.done) return;
      toast(out.done.message || `Deleted ${item.name} forever.`); await reload();
    } : null;
    return V2.trashPage(ctx, { kind, label, expired: M.trashExpired(items), forever,
      items: items.map(item => ({ id: item.id, name: item.name, hue: hueFor(item.name), text: M.trashRow(item).text })),
      restore: async item => { const out = await trashAct({ action: 'restore', kind, id: item.id }); if (!out?.done) return; toast(out.done.message || `Restored ${item.name}.`); await reload(); },
      removeExpired: async () => { const out = await trashAct({ action: 'purge' }); if (!out?.done) return; toast('Removed what was past 30 days.'); await reload(); } });
  }
  // The button under a library's tiles that opens its Recently deleted page, with how many are in it.
  async function trashEntryNode(kind) {
    let count = 0;
    try { count = M.trashOf((await api(TRASH)).items, kind).length; } catch { return null; }
    return V2.trashEntry(count, () => openPageNow('trash', kind), M.trashLabel(kind));
  }
  // A channel's connection line on its overview: its state and the way to fix or sync it.
  function connectionOf(channel) {
    if (channel.platform === 'youtube') {
      const link = data.ytPost?.channels?.find(c => c.channel_id === channel.id);
      const [label] = link ? M.linkState(link) : M.connectionState(data.ytPost);
      const ok = !!data.yt?.connected;
      return { ok, label: ok ? 'Connected' : label, action: ok ? V2.syncButton(async () => { const res = await send('/analytics/youtube/sync'); toast(M.syncText(res.result)); await reload(); })
        : V2.outline('Settings', () => { tab = 'settings'; draw(); }) };
    }
    const conn = (data.social?.connections || []).find(c => c.channel_id === channel.id);
    return { ok: !!conn?.connected, label: conn?.connected ? 'Connected' : 'Not connected', action: conn?.connected ? null : V2.outline('Settings', () => { tab = 'settings'; draw(); }) };
  }
  const v2ctx = () => ({
    data, scope, tab, tools, channelOf, pubItems, needsInput, numbersFor, waitingCount, connectionOf,
    go: next => go(next), setTab: (next, focus = false) => { if (typeof scope === 'string' && scope.startsWith('lib:')) return go(next); tab = next; page = null; if (focus) focusAfter = '.sc2-tabs [role=tab][aria-selected=true]'; draw(); },
    setPubFilter: f => { pubFilter = f; }, addChannel: () => addChannelDialog(),
    // A page under a section (Decisions, Team, a style, a character); Back returns to the section.
    openPage: (name, arg = null) => { if (['team', 'decisions', 'setup'].includes(name)) { scope = 'all'; tab = null; } page = { name, arg }; focusAfter = '.sc2-page-title'; draw(); },
    back: () => { page = null; draw(); }, teamOn: () => page?.name === 'team', onPage: () => !!page,
    createIn: lib => lib === 'styles' ? briefDialog() : newCharacterDialog(),
    approve: async post => { await send(`/posts/${post.id}/approve`); toast('Approved. It is in Publishing, ready to prepare.'); await reload(); },
    reject: (post, opener) => rejectDialog(post, opener), watch: post => openWatch(post),
    prepareAgain: async item => { await prepareItem(item); },
    openNeed: r => { if (r.filter) pubFilter = r.filter === 'to_post' ? 'ready' : r.filter; tab = r.tab; draw(); },
    openPub: (item, node) => openPub(item, node), openDetails: (item, node) => openDetails(item, node), itemActions: item => itemActions(item),
    styleName: channel => M.channelLookText(channel, data.styles?.available),
  });
  function openPageNow(name, arg) { page = { name, arg }; focusAfter = '.sc2-page-title'; draw(); }
  function pageViews(ctx) {
    return {
      team: async () => {
        const hands = await import('./studioHandsOff.js');
        // Not read is not "off": the page then says so with Try again. Only a Kairos without the route has them off.
        const state = await hands.readHandsOff().catch(error => { if (/^404\b/.test(error?.message || '')) return { on: false, paused: false }; throw error; });
        if (data.failed.includes('settings')) { data.settings = await get('/settings'); data.failed = data.failed.filter(name => name !== 'settings'); }
        const step = setupSteps().find(st => st.id === 'start') || {};
        const bots = data.setup?.team?.bots || [], asking = bots.filter(b => b.mode === 'ask').length;
        const pct = M.weightPercents(data.settings?.weights || { views: 0.4, watch: 0.4, engagement: 0.2 });
        const app = () => import('./app.js');
        return V2.teamPage(ctx, {
          handsOff: state.on, paused: state.paused, batch: !!data.settings?.batch_approval,
          setHandsOff: async on => { if (!await hands.setHandsOff(on)) return false; toast(on ? 'Hands-off posting is on.' : 'Hands-off posting is off. Every post waits for your OK.'); },
          setPaused: async on => { await hands.setTeamPause(on); toast(on ? 'The team is paused.' : 'The team is running again.'); },
          setBatch: async on => { data.settings = await put('/settings', { batch_approval: on }); toast(on ? 'Batch approval is on.' : 'Batch approval is off.'); },
          botCount: bots.length, bots: bots.length ? `${bots.length} · ${asking === bots.length ? 'all at Ask' : `${asking} at Ask`}` : 'Not added',
          openBots: () => app().then(m => m.switchTab('botsHome')),
          routinesOn: step.routinesOn || 0, routinesTotal: step.routinesTotal || 0, setRoutines,
          cap: step.cap ?? null, changeCap: () => app().then(m => m.switchTab('settings', { section: 'bot-usage' })),
          channels: data.channels.filter(c => c.status === 'live' && !c.paused), running: !!step.running, runCycle,
          weights: M.WEIGHTS.map(([k, label]) => [k, { views: 'Views at 7 days', watch: 'Watch time', engagement: 'Follows and engagement' }[k] || label, pct[k]]),
          saveWeights: async values => {
            const built = M.weightsFromPercents(values);
            if (built.error) return built.error;
            data.settings = await put('/settings', { weights: built.weights }); toast('Weights saved. Scores use them from now on.');
          },
          reports: () => openTeamReport(), templates: () => openTeamTemplate(), setup: () => ctx.openPage('setup'),
        });
      },
      setup: () => V2.setupPage(ctx, setupSteps(), { whole: !data.channels.length && !data.niches.length, actionsFor: step => el('span', { class: 'sc-actions' }, stepActions(step).filter(Boolean)),
        hide: data.channels.length || data.niches.length ? async () => { data.setup = await put('/setup', { dismissed: true }); toast('Setup hidden. Team > Setup brings it back.'); page = null; await draw(); } : null }),
      style: async () => {
        const got = await api(STYLES); data.styles = got;
        const pack = got.packs.find(x => x.id === page.arg);
        if (!pack) { page = null; return [empty('That style is gone.')]; }
        const shown = pack.versions.find(v => v.version === pack.approved_version) || pack.versions.at(-1);
        const spec = shown?.spec || pack.spec, base = `${STYLES}/${encodeURIComponent(pack.id)}/versions/${shown.version}`;
        const uses = data.channels.filter(c => c.style_pack === pack.id).length;
        const refs = packReferenceRows(pack);
        return V2.stylePage(ctx, {
          name: pack.name, approved: !!pack.approved_version, state: pack.approved_version ? 'Approved' : M.packStatus(pack.versions.at(-1))[0],
          sub: `Version ${shown.version}${uses ? ` · ${uses} channel${uses === 1 ? '' : 's'}` : ''}`,
          sample: shown.sample_url || (shown.sample?.status === 'ready' ? `${base}/sample.mp4` : null), sheet: shown.sheet_url || null,
          base: spec?.base, palette: V2.paletteOf(spec?.look?.palette), facts: M.packFacts(spec, got.renderers).filter(([k]) => k !== 'Look'),
          versions: [...pack.versions].reverse().map(v => {
            const rendering = v.sample?.status === 'rendering', [label] = M.packStatus(v);
            const action = v.status === 'awaiting_approval' ? V2.gold('Review', () => select('approvals'), { 'aria-label': `Review ${pack.name} version ${v.version}` })
              : v.status === 'draft' || v.status === 'rejected' ? V2.outline(rendering ? 'Rendering' : 'Make sample', async () => {
                const out = await sendTo(`${STYLES}/${encodeURIComponent(pack.id)}/versions/${v.version}/sample`);
                const now = out.versions?.find(x => x.version === v.version);
                toast(now?.sample?.status?.startsWith('waiting') ? 'Character sheets sent for your OK first. Approve them, then make the sample.' : 'Rendering the sample. It takes a few minutes.'); await reload();
              }, { 'aria-label': `Make the sample of ${pack.name} version ${v.version}`, ...(rendering ? { disabled: '' } : {}) }) : null;
            return { version: v.version, state: v.status === 'rejected' ? 'Rejected' : label, approved: v.status === 'approved', rejected: v.status === 'rejected', note: v.reason || v.note || '', action };
          }),
          brief: spec?.director_brief || '', cannot: pack.origin?.cannot_match || [],
          kept: [...(refs.length ? [group({ title: 'Reference', cls: 'sc2-tile-group' }, refs)] : []), referenceCompareTile(pack, shown.version)].filter(Boolean),
          edit: () => openPageNow('style-edit', pack.id), duplicate: () => duplicateDialog(pack),
          exportHref: pack.versions.at(-1)?.export_url?.replace(/v=\d+$/, `v=${pack.approved_version || pack.versions.at(-1).version}`),
          share: pack.approved_version ? libraryShareButton('style_pack', pack.id, { text: '' }) : null,
          remove: () => deleteItem('style_pack', pack),
        });
      },
      character: async () => {
        const got = await api(CHARACTERS);
        const c = got.characters.find(x => x.id === page.arg);
        if (!c) { page = null; return [empty('That character is gone.')]; }
        const approved = [...c.versions].reverse().find(v => v.status === 'approved'), shown = approved || c.versions.at(-1);
        const sheet = shown?.sheet_url || [...c.versions].reverse().find(v => v.sheet_url)?.sheet_url || null;
        // The version's own design (GET /api/characters/{id}/versions/{v}): its family, build, accessory and colours.
        const d = shown ? (await api(`${CHARACTERS}/${encodeURIComponent(c.id)}/versions/${shown.version}`, { toast: false }).catch(() => null))?.spec || {} : {};
        const words = v => (Array.isArray(v) ? v.join(', ') : v == null || typeof v === 'object' ? '' : String(v)).replace(/[-_]/g, ' ').replace(/^./, m => m.toUpperCase());
        const design = [['Starting design', [d.name, d.family].filter(Boolean).join(', ')], ['Build', words(d.build || d.proportions)], ['Accessory', words(d.accessory)]]
          .filter(([, v]) => v);
        const pal = d.palette || d.colours || {};
        const colours = [['body', 'Body'], ['body_shade', 'Shade'], ['head', 'Head'], ['accent', 'Accent'], ['limb', 'Limbs']].filter(([k]) => typeof pal[k] === 'string' && pal[k].startsWith('#'))
          .slice(0, 4).map(([k, label]) => [label, pal[k]]);
        return V2.characterPage(ctx, {
          name: c.name, approved: !!approved, state: c.retired ? 'Retired' : approved ? 'Approved' : M.characterStatus(c.versions.at(-1)?.status)[0],
          sub: [words(c.family), approved ? `videos cast version ${approved.version}` : 'not cast yet'].filter(Boolean).join(' · '),
          sheet, poses: ['Front', 'Side', 'Back', 'Happy'], design, colours, usedIn: c.used_in ? words(c.used_in) : '',
          versions: [...c.versions].reverse().map(v => {
            const [label] = M.characterStatus(v.status);
            const action = v.status === 'awaiting_approval' ? V2.gold('Review', () => select('approvals'), { 'aria-label': `Review ${c.name} version ${v.version}` })
              : v.status === 'draft' || v.status === 'rejected' ? V2.outline('Make sheet', async () => {
                await sendTo(`${CHARACTERS}/${c.id}/versions/${v.version}/sheet`); toast('Sheet made. It is waiting for your OK in Approvals.'); await reload();
              }, { 'aria-label': `Make the sheet of ${c.name} version ${v.version}` }) : null;
            return { version: v.version, state: label, approved: v.status === 'approved', rejected: v.status === 'rejected', note: v.reason || v.note || '', action };
          }),
          newVersion: c.retired ? null : () => openPageNow('character-edit', c.id), remove: () => deleteItem('character', c),
          kept: c.retired ? [V2.outline('Convert to a role figure', async () => { await sendTo(`${CHARACTERS}/${c.id}/to-role`); toast(`${c.name} is now a role figure. Make its sheet to send it for approval.`); await draw(); })] : [],
        });
      },
      'style-edit': async () => {
        const got = await api(STYLES); data.styles = got;
        const pack = got.packs.find(x => x.id === page.arg);
        if (!pack) { page = null; return [empty('That style is gone.')]; }
        const f = styleForm(pack), next = Math.max(...pack.versions.map(v => v.version)) + 1;
        const done = () => { page = { name: 'style', arg: pack.id }; draw(); };
        return V2.editPage(ctx, { title: `Edit ${pack.name}`, sub: `Saves as version ${next}, a draft`, cancel: done, save: async () => { if (await f.save()) done(); }, status: f.status,
          left: [['Name', f.name, true], ['Summary', f.summary, true], ['Music mood', V2.choiceChips(f.mood)], ['Captions', V2.selectSwitch(f.captions, 'Captions')],
            ['Caption case', V2.choiceChips(f.caseSel)], ['Narrator voice', f.voice], f.renderer ? ['3D renderer', V2.choiceChips(f.renderer)] : null],
          right: [['Director brief', f.brief, true], ['What changed', f.why, true]] });
      },
      'character-edit': async () => {
        const got = await api(CHARACTERS);
        const c = got.characters.find(x => x.id === page.arg);
        if (!c) { page = null; return [empty('That character is gone.')]; }
        const f = await characterForm(c), next = Math.max(...c.versions.map(v => v.version)) + 1;
        const sheet = [...c.versions].reverse().find(v => v.sheet_url)?.sheet_url || null;
        const done = () => { page = { name: 'character', arg: c.id }; draw(); };
        return V2.editPage(ctx, { title: `New version of ${c.name}`, sub: `Saves as version ${next}, a draft`, cancel: done, save: async () => { if (await f.save()) done(); }, status: f.status,
          sheet: { src: sheet, name: c.name, poses: ['Front', 'Side', 'Back', 'Happy'] },
          right: [['Name', f.name, true], ['Colours', V2.colourChips(f.colours), true], ...f.styles.map(([, t, n]) => [t, V2.choiceChips(n)]), ...f.shapes.map(([, t, n]) => [t, n.tagName === 'SELECT' ? V2.choiceChips(n) : n]),
            f.roleSelect ? ['Role', f.roleSelect] : null, f.build ? ['Build', V2.choiceChips(f.build)] : null, f.accessory ? ['Accessory', V2.choiceChips(f.accessory), true] : null, ['What changed', f.why, true]] });
      },
      watch: () => watchPageView(ctx),
      trash: () => trashPageView(ctx),
      decisions: async () => V2.decisionsPage(ctx, M.sortDecisions((await get('/decisions')).decisions), { confirm: confirmDecision, reject: rejectDecision }),
    };
  }
  function v2views(channel, ctx) {
    if (typeof scope === 'string' && scope.startsWith('lib:')) return views(channel);
    const ways = () => {
      const seen = [...new Set(M.forChannel(data.channels, null).filter(c => !channel || c.id === channel.id).map(c => c.platform))];
      return V2.postWays(ctx, seen.map(platform => ({ platform, way: platform === 'youtube' ? (data.ytPost?.connected ? 'API' : 'Upload page') : (data.social?.connections || []).some(c => c.connected && channelOf(c.channel_id)?.platform === platform) ? 'API' : 'Upload page',
        open: () => { const c = channel || data.channels.find(x => x.platform === platform); if (c) go(c.id, 'settings'); } })));
    };
    const own = {
      dashboard: async () => channel ? V2.channelOverview(ctx, channel) : [setupShown() ? setupLineV2() : null, ...await V2.overview(ctx)],
      approvals: () => {
        const owner = M.postChannels(pubItems());
        const plans = channel ? data.plans.filter(p => owner[p.post_id] === channel.id) : data.plans;
        const others = [...plans.map(planOther), ...(channel ? [] : data.sheets.map(sheetOther))];
        return V2.approvals(ctx, channel, channel ? [] : data.packsWaiting.map(v => packCard(v)), others);
      },
      pipeline: () => V2.pipeline(ctx, channel),
      calendar: () => { if (!data.pub) return pubFailed(); pubWeek ??= data.pub.this_week; return V2.calendar(ctx, channel, pubWeek, data.pub.this_week, w => { pubWeek = w; draw(); }); },
      publishing: () => data.pub ? V2.publishing(ctx, channel, pubFilter, f => { pubFilter = f; draw(); }, ways()) : pubFailed(),
      analytics: async () => {
        ctx.sync = data.yt?.connected ? async () => { const res = await send('/analytics/youtube/sync'); toast(M.syncText(res.result)); await reload(); } : null;
        if (channel) {
          const [kept, board] = await Promise.all([channelAnalytics(channel), get('/scoreboard').catch(() => null)]);
          return V2.analytics(ctx, channel, board, kept.slice(2).filter(Boolean));
        }
        const [board, decisions] = await Promise.all([get('/scoreboard'), get('/decisions')]);
        ctx.decisions = M.sortDecisions(decisions.decisions);
        return V2.analytics(ctx, null, board, scoreboardKept(board));
      },
      report: async () => {
        const [rep, posted, board] = await Promise.all([get('/report'), get('/posts?state=posted'), get('/scoreboard').catch(() => null)]);
        // A channel's Report: the same, filtered to that channel; its Import brings numbers in for that channel's posts.
        const mine = channel ? posted.posts.filter(p => p.channel_id === channel.id || M.postChannels(pubItems())[p.id] === channel.id) : posted.posts;
        const lines = String(rep.text || '').split('\n').filter(l => l.trim());
        const notes = group({ title: 'The team\'s report', description: `${longDate(rep.from)} to ${longDate(rep.to)}` },
          [el('div', { class: 'sc-report', 'data-report': '' }, lines.slice(1).map(l => el('p', { class: l.startsWith('  ') ? 'sc-report-sub' : '', text: l.trim() })))]);
        return V2.report(ctx, rep, board, { channel, kept: channel ? [] : [notes],
          inbox: async () => { await send('/report/send'); toast('Report sent to your Inbox.'); },
          importNumbers: event => {
            // 2.4.0: the three-step sheet (File, Columns, Check) with today's rules.
            let dialog = null;
            const body = V2.importSheet(mine, { cancel: () => dialog?.close(),
              importRows: async rows => { const stored = await send('/metrics/import', rows); toast(`Imported ${stored.stored} rows.`); return stored.stored; } });
            dialog = openPanelDialog({ title: 'Import numbers', body: el('div', { class: 'sc2' }, [body]), className: 'sc-dialog-panel sc2-sheet-panel', opener: event?.currentTarget });
          } });
      },
    }[tab];
    if (own) return own;
    const kept = views(channel);
    return kept ? async () => [el('div', { class: 'sc2-keep' }, (await kept()).filter(Boolean))] : null;
  }
  async function drawV2() {
    const channel = typeof scope === 'number' ? channelOf(scope) : null;
    if (typeof scope === 'number' && !channel) scope = 'all';
    const lib = typeof scope === 'string' && scope.startsWith('lib:');
    // A channel has its own Report too (design chat, 2026-12-18), between Analytics and Settings.
    const own = M.tabsFor(scope), tabs = lib ? V2.libraryTabs() : V2.sectionOrder(typeof scope === 'number' && !own.some(t => t[0] === 'report') ? [...own, ['report', 'Report']] : own);
    if (!lib && !tabs.some(t => t[0] === tab)) tab = 'dashboard';
    // A page sits under its section: Decisions under Analytics, Team under Overview (All channels only).
    const libPage = page && ['style', 'character', 'style-edit', 'character-edit', 'trash'].includes(page.name);
    // Watching a video can be opened from a channel's Approvals too; it is gone once the post is decided.
    if (page?.name === 'watch' && !data.approvals.some(p => p.id === page.arg)) page = null;
    if (page && ((channel && page.name !== 'watch') || (lib && !libPage) || (!lib && libPage))) page = null;
    if (page) tab = { decisions: 'analytics', team: 'dashboard', setup: 'dashboard', watch: 'approvals' }[page.name] || tab;
    const ctx = v2ctx();
    if (lib) ctx.tab = scope;
    V2.libraries(ctx);
    const panel = el('div', { class: 'sc2-body', id: 'sc-body', role: 'tabpanel', 'aria-labelledby': `sc-tab-${lib ? scope : tab}` }, [el('p', { role: 'status', text: 'Loading...' })]);
    const whole = page?.name === 'setup';
    root.replaceChildren(el('div', { class: 'sc2', 'data-scope': String(scope), 'data-tab': lib ? '' : tab, ...(whole ? { 'data-page': 'setup' } : {}) }, whole ? [panel] : [
      data.failed.length ? el('p', { class: 'set-error', role: 'alert', text: 'Some parts did not load. Try again in a moment.' }) : null,
      V2.chips(ctx), warningsV2(), V2.sections(ctx, tabs, channel), panel].filter(Boolean)));
    if (focusAfter) { const target = root.querySelector(focusAfter); if (target) { target.focus(); focusAfter = null; } }
    const key = () => `${scope}/${tab}/${page?.name || ''}`, shown = key(), build = page ? pageViews(ctx)[page.name] : v2views(channel, ctx);
    try {
      const content = build ? await build() : [];
      if (alive() && key() === shown && panel.isConnected) panel.replaceChildren(...content.filter(Boolean));
      // A page's title is drawn with its content: focus it once it is there.
      if (focusAfter && panel.isConnected) { const target = root.querySelector(focusAfter); if (target) { target.focus(); focusAfter = null; } }
      if (focusSetup && panel.isConnected) { focusSetup = false; const title = root.querySelector('.sc-setup-title'); title?.focus(); title?.scrollIntoView?.({ block: 'start' }); }
    } catch (error) { if (alive() && panel.isConnected) panel.replaceChildren(el('p', { role: 'alert', class: 'sc-error', text: M.loadFailure(error) }), btn('Try again', () => draw())); }
  }

  // The desktop app's fill reports back (electron/studio-prepare.js): refresh the dashboard when a page is filled.
  const stopProgress = window.jarvis?.browse?.onPrepareProgress?.(progress => {
    if (!alive() || !progress || progress.stage === 'filling') return;
    if (progress.stage === 'done') toast('The upload page is filled. Check it and press Post yourself.');
    else if (progress.stage === 'stopped' && progress.missing?.length) toast(`Some fields were not on the page: ${progress.missing.map(k => M.FILL_NAMES[k] || k).join(', ')}. Do those yourself.`);
    reload();
  });
  signal?.addEventListener('abort', () => stopProgress?.(), { once: true });
  await reload();
  return () => { disposed = true; stopProgress?.(); };
}
