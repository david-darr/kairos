import { api, clearSharedReads, el, toast, confirmDialog } from '/static/js/api.js';
import { createMascot } from '/static/js/mascot.js';
import * as M from '/static/js/studioEditorModel.js';
import { createTimeline } from '/static/js/studioTimeline.js';
import { sceneForm } from '/static/js/studioSceneForm.js';
import { stageForm } from '/static/js/studioStageForm.js';
import { voxelForm } from '/static/js/studioVoxelForm.js';
import { storyForm } from '/static/js/studioStoryForm.js';
import { worldForm, NEW_WORLD } from '/static/js/studioWorldForm.js';
import { shotForm, NEW_SHOT } from '/static/js/studioShotForm.js';
import { clipForm } from '/static/js/studioClipForm.js';
import { createShotList } from '/static/js/studioShotList.js';
import * as SL from '/static/js/studioShotListModel.js';
import * as P from '/static/js/studioPages.js';
import * as V from '/static/js/studioVideo.js';
import * as G from '/static/js/studioGaps.js';
import * as FC from '/static/js/studioFileCutsModel.js';
import { createStudioModel } from '/static/js/studioModelCard.js';
import { createScreenShots } from '/static/js/studioScreenShot.js';
import { createShotOffers, kindMenu } from '/static/js/studioShotOffers.js';
import { kindIcon, kindOf, planBefore } from '/static/js/studioShotKinds.js';

// Runtime URLs also work in the generated website demo, which keeps motion modules.
const MOTION_URL = '/static/motion/engine.js';
const LAYOUT_URL = '/static/motion/layout.js';  // read only: the copy safe area and caption band for the guides

const BASE = '/api/tab-studio';
const ASPECTS = ['16:9', '9:16', '1:1'];
const KINDS = ['title', 'statement', 'big-number', 'list', 'image', 'quote', 'split', 'logo', 'end', 'scene', 'stage', 'voxel', 'story', 'shot', 'world', 'screen', 'drawn'];
const NEW_SCENE = { setting: 'meadow', shot: 'medium', cast: [], props: [] };
// Pack B: a 3D studio shot (static/motion/stage.js): set tone, shot, 3D cast, stand-in people, glossy props, labels over heads.
const NEW_STAGE = { set: 'lavender', shot: 'medium', cast: [], people: { count: 0 }, props: [], labels: [] };
// Pack C: a blocky voxel world shot (static/motion/voxel.js): world, time of day, shot, seed, blocky cast, people, props, labels.
const NEW_VOXEL = { world: 'meadow', time: 'day', shot: 'medium', seed: 0, cast: [], people: { count: 0 }, props: [], labels: [] };
// A Story Short shot (Pack C classic): its scene (static/js/studioStoryForm.js edits it).
const NEW_STORY = { place: 'meadow', seed: 0, time: 'day', cast: [], shots: [{ shot: 'medium', on: 0 }], fx: [], props: [], sfx: [], keys: [] };
// A Pack A video's cast: each character's spec at the version the project pins (routes/character_routes.py).
const castCache = new Map();
async function castSpecs(p) {
  const out = {};
  for (const entry of p.cast || []) {
    const key = `${entry.character}:${entry.version}`;
    if (!castCache.has(key)) castCache.set(key, api(`/api/characters/${encodeURIComponent(entry.character)}/versions/${Number(entry.version)}`).catch(e => { castCache.delete(key); throw e; }));
    out[entry.character] = { version: entry.version, spec: (await castCache.get(key)).spec };
  }
  return out;
}
const CAMERAS = ['still', 'push', 'pull', 'pan', 'shake'];
const TRANSITIONS = ['cut', 'whip', 'zoom', 'flip', 'dither', 'mosaic', 'wipe'];
const MOODS = ['energetic', 'calm', 'warm', 'dark', 'playful', 'cinematic'];
const PALETTES = ['dawn', 'mint', 'dusk', 'night', 'paper'];
const clone = value => structuredClone(value);
// A narrated beat lasts as long as its spoken line (the server measures it into `seconds`); others last their bars.
const beatSeconds = (b, p) => Number.isFinite(b.seconds) && b.seconds > 0 ? b.seconds : Number(b.bars) * 240 / p.bpm;
const duration = p => p.beats.reduce((s, b) => s + beatSeconds(b, p), 0);
const maxBeats = p => p.beats.some(b => b.say) ? (p.chapters?.length ? 400 : 100) : 40;
const seconds = n => `${Number(n || 0).toFixed(1)} s`;
const beatId = () => 'b' + crypto.randomUUID().replaceAll('-', '').slice(0, 20);
const jobLabel = status => {
  const frames = /^rendering (\d+)\/(\d+)/.exec(status || '');
  return frames ? `Rendering ${Math.round(Number(frames[1]) / Number(frames[2]) * 100)}%` : status;
};
// A long video (Video Styles unit 4): chapters render one by one, resumably, after the person approves the shot plan.
const megabytes = bytes => `${(Number(bytes || 0) / 1048576).toFixed(bytes > 1048576 * 100 ? 0 : 1)} MB`;
const minutes = secondsLeft => secondsLeft >= 90 ? `about ${Math.round(secondsLeft / 60)} min left` : `about ${Math.max(1, Math.round(secondsLeft))} s left`;
const CHAPTER_STATE = { done: 'Done', rendering: 'Rendering', waiting: 'Waiting' };
const STOPPED = { paused: 'Stopped', interrupted: 'Stopped when the app closed', failed: 'Failed' };
const go = (tab, options = {}) => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab, ...options } }));
const write = (path, body, method = 'POST') => api(path, { method, body: JSON.stringify(body), toast: false });
let lastSection = 'videos';
const sessions = new Map();
const tokenCache = new Map();

// api() flattens FastAPI's structured field errors into a string. Preserve
// those paths for the editor, while using its shared-read invalidation hook.
async function putProject(path, project) {
  clearSharedReads();
  try {
    const response = await fetch(path, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(project) });
    const body = await response.json();
    if (!response.ok) {
      const fields = Array.isArray(body.detail) ? body.detail.map(error => {
        let path = '';
        for (const part of (error.loc || []).filter(p => p !== 'body')) path += typeof part === 'number' ? `[${part}]` : (path ? '.' : '') + part;
        return [path || 'project', error.msg];
      }) : [];
      const error = new Error(fields.length ? fields.map(([path, message]) => `${path}: ${message}`).join('\n') : String(body.detail || 'Video could not save.'));
      error.fields = Object.fromEntries(fields); error.stale = response.status === 409; throw error;
    }
    return body;
  } finally { clearSharedReads(); }
}

function button(text, action, extra = {}) {
  const node = el('button', { type: 'button', class: 'btn', text, ...extra });
  node.addEventListener('click', async () => {
    if (node.disabled) return;
    node.disabled = true;
    try { await action(); } catch (error) { toast(error.message, 'error'); }
    finally { node.disabled = false; }
  });
  return node;
}
function select(label, values, value, action) {
  const node = el('select', { 'aria-label': label }, values.map(v => el('option', { value: Array.isArray(v) ? v[0] : v, text: Array.isArray(v) ? v[1] : v })));
  node.value = value;
  node.addEventListener('change', () => action(node.value));
  return node;
}
function field(label, control, path, hint = '') {
  control.id ||= 'studio-' + crypto.randomUUID();
  const error = el('small', { class: 'studio-error', id: control.id + '-error', 'data-error-path': path || '', role: 'alert' });
  control.setAttribute('aria-describedby', error.id);
  return el('div', { class: 'studio-field', 'data-field-path': path || '' }, [el('label', { for: control.id, text: label }), control,
    el('small', { class: 'meta', text: hint }), error]);
}
// What a film is drawn with: a look's colours and type, or its own when it has a direction instead (core/video_direction.py).
const tokenKey = p => p.direction ? p.id + JSON.stringify(p.direction) : p.look;
const lookName = (p, looks) => p.direction ? 'Its own' : looks.find(l => l.id === p.look)?.name || p.look;
async function lookTokens(p) {
  const key = tokenKey(p);
  if (!tokenCache.has(key)) tokenCache.set(key, api(p.direction ? `${BASE}/films/${p.id}/tokens` : `${BASE}/tokens/${encodeURIComponent(p.look)}`).catch(e => { tokenCache.delete(key); throw e; }));
  return tokenCache.get(key);
}
async function preview(canvas, p, aspect, extra = {}) {
  const [data, { mount }] = await Promise.all([lookTokens(p), import(MOTION_URL)]);
  // Font-face rules are produced by the same server helper as the render player.
  const fontId = 'studio-font-' + (p.direction ? p.direction.type : p.look);
  if (data.font_css && !document.getElementById(fontId)) {
    const style = el('style', { id: fontId, text: data.font_css });
    document.head.append(style);
  }
  const characters = p.cast?.length ? await castSpecs(p) : {};
  // Pack B's 3D shots draw live with three.js: the app page maps its bare name with a hashed import map
  // (static/index.html, core/middleware.py). The preview draws at the video's size without the render's 2x supersampling.
  const options = { aspect, tokens: data.variables, assetsBase: `/api/videos/${p.id}/assets/`, ss: 1, onFrame: extra.onFrame };
  let player;
  try {
    player = mount(canvas, { ...p, characters }, options);
    await player.ready;
    return player;
  } catch (error) {
    player?.dispose?.();
    // A computer whose browser cannot draw WebGL (no GPU, a blocked context) still previews everything else: its 3D
    // shots show as stand-in cards of the same length. Renders are unchanged.
    if (!p.beats.some(b => b.kind === 'stage' || b.kind === 'voxel' || b.kind === 'story' || b.kind === 'shot' || b.kind === 'world') || /replaced before it was ready/.test(error.message)) throw error;
    const flat = { ...p, characters, beats: p.beats.map(b => b.kind !== 'stage' && b.kind !== 'voxel' && b.kind !== 'story' && b.kind !== 'shot' && b.kind !== 'world' ? b
      : { ...b, kind: 'statement', stage: undefined, voxel: undefined, story: undefined, shot: undefined, world: undefined, text: b.text || '3D shot', sub: '3D shot, drawn in the render' }) };
    delete flat.renderer;
    const stand = mount(canvas, flat, options);
    await stand.ready;
    stand.standIn = error.message;
    return stand;
  }
}
function loadJobs(id) {
  try { return JSON.parse(localStorage.getItem('kairos:studio-jobs:' + id) || '[]'); } catch { return []; }
}
function rememberJobs(id, jobs) {
  try { localStorage.setItem('kairos:studio-jobs:' + id, JSON.stringify(jobs.map(j => j.id).filter(Boolean).slice(-50))); } catch { /* Optional device state. */ }
}

// Studio 2.4's pages and their addresses (/tab/studio/<path>): Create is the home (''), the Library holds the videos
// and Content ('library'), a video opens in the editor (<12 hex>), and three pages hang off a project: its Shot plan
// ('plan-<draft id>'), a finished file's Delivery check ('delivery-<video id>') and Compare cuts for a change Kairos is
// waiting on ('compare-<video id>-<run id>'). Each page is its own module; this file keeps the editor.
const ROUTES = [
  ['plan', /^plan-([A-Za-z0-9_-]{8,64})$/], ['delivery', /^delivery-([a-f0-9]{12})$/], ['compare', /^compare-([a-f0-9]{12})-(r[A-Za-z0-9]{1,32})$/],
  ['editor', /^([a-f0-9]{12})$/], ['library', /^library$/]];
export function studioRoute(path) {
  for (const [name, pattern] of ROUTES) { const m = pattern.exec(path || ''); if (m) return { name, args: m.slice(1) }; }
  return { name: 'create', args: [] };
}
function thumbnailInto(p, host, status) {
  const canvas = el('canvas', { 'aria-label': `First frame of ${p.title}`, class: 'studio-thumbnail' });
  host.prepend(canvas);
  return api(`${BASE}/videos/${p.id}/resources`, { toast: false }).then(async resources => {
    if (!host.isConnected) return resources;
    if (resources.thumbnail) canvas.replaceWith(el('img', { src: `/api/videos/${p.id}/renders/${resources.thumbnail}`, alt: `Thumbnail of ${p.title}`, class: 'studio-thumbnail' }));
    else {
      const player = await preview(canvas, { ...p, beats: p.beats.slice(0, 1) }, p.aspects[0]);
      if (host.isConnected) {
        player.drawFrame(Math.min(.8, player.duration / 2));
        // Kept as a still: a canvas the page resizes later (All videos' grid narrows when the panel opens) would clear.
        try { canvas.replaceWith(el('img', { src: canvas.toDataURL('image/png'), alt: `First frame of ${p.title}`, class: 'studio-thumbnail' })); } catch { /* keeps the canvas */ }
      }
      player.dispose?.();   // a 3D first beat frees its GPU context
    }
    return resources;
  }).catch(error => { if (status && host.isConnected) status.textContent = `Preview unavailable: ${error.message}`; return null; });
}
// One planned shot's frame (the Shot plan): the beat alone, in the project's look, drawn once and let go.
async function beatThumbnail(project, beat, host, aspect) {
  const canvas = el('canvas', { 'aria-hidden': 'true' });
  try {
    const player = await preview(canvas, { ...project, beats: [beat], tracks: [] }, aspect || project.aspects?.[0] || '16:9');
    if (host.isConnected) { player.drawFrame(Math.min(.8, player.duration / 2)); host.querySelector('.stu-media-kind')?.remove(); host.prepend(canvas); }
    player.dispose?.();
  } catch { /* the card keeps its kind label */ }
}
const filmStatus = (resources, p) => {
  const job = resources?.jobs?.at(-1);
  if (job && !['ready', 'paused'].includes(job.status) && !String(job.status).startsWith('failed')) return jobLabel(job.status);
  return resources?.renders?.some(f => /-v\d+\.mp4$/.test(f)) ? 'Ready' : 'Draft';
};

export async function render(container, tabId, options = {}) {
  let disposed = false, editorCleanup = () => {}, pageCleanup = () => {}, homeGeneration = 0;
  let looks = [], defaultLook = 'kairos', query = '', sort = 'newest', filter = 'all', features = {}, user = 'local', selectedId = null;
  const root = el('div', { class: 'studio-view view-constrained' });
  const banner = el('div');
  const content = el('div');
  const pageHost = el('div', { class: 'studio-page-host' });
  // Studio 2.4, All videos (approved 2026-12-15): three quiet tabs, Create, All videos and Content, replace the crumbs,
  // the Create button and the Videos / Content switch. Search, Sort and New sit on the right of the same row.
  let section = lastSection, contentControl = null;
  const sectionBar = el('div', { class: 'studio-sections stu-av-tabs', role: 'tablist', 'aria-label': 'Studio' },
    [['create', 'Create'], ['videos', 'All videos'], ['content', 'Content']].map(([id, name]) => {
      const node = el('button', { type: 'button', role: 'tab', class: 'stu-av-tab', 'data-section': id, text: name });
      node.addEventListener('click', () => { if (id === 'create') create(); else { section = lastSection = id; library(); } });
      return node;
    }));
  const libraryMeta = el('p', { class: 'stu-meta', text: '' });
  const pageTitle = el('h2', { class: 'stu-page-title', text: 'All videos' });
  const filterBar = el('div', { class: 'stu-av-filters', role: 'group', 'aria-label': 'Show' });
  const tools = el('div', { class: 'stu-av-tools' });
  const header = el('header', { class: 'view-header stu-library-head' }, [
    el('div', { class: 'stu-av-top' }, [sectionBar, tools]),
    el('div', { class: 'stu-av-titlerow' }, [pageTitle, filterBar]), libraryMeta]);
  const libraryMain = el('section', { class: 'stu-page-main', 'aria-label': 'All videos' }, [banner, content]);
  const librarySide = el('aside', { class: 'stu-side', 'aria-label': 'Video' });
  const libraryPage = el('div', { class: 'stu-page' }, [libraryMain, librarySide]);
  root.append(header, libraryPage, pageHost);
  container.replaceChildren(root);
  let stopFilms = () => {};
  const cleanup = () => { disposed = true; stopFilms(); homeGeneration++; contentControl?.abort(); editorCleanup(); pageCleanup(); };
  options.registerCleanup?.(cleanup);
  const results = await Promise.allSettled([api(`${BASE}/looks`), api('/api/videos/ffmpeg'), P.studioFeatures(), whoAmI(), P.loadPageStyles()]);
  if (disposed) return cleanup;
  if (results[0].status === 'fulfilled') { looks = results[0].value.looks; defaultLook = results[0].value.default; }
  else banner.append(el('p', { role: 'alert', text: results[0].reason.message }));
  features = results[2].value || {}; user = results[3].value || 'local';
  if (results[1].status === 'fulfilled' && !results[1].value.found) {
    const message = results[1].value.message;
    // The server's message names each system's command in backticks: show them as copyable commands, not raw text.
    const notice = el('aside', { class: 'studio-banner', 'aria-label': 'FFmpeg setup' }, [el('strong', { text: 'Rendering needs FFmpeg' }),
      el('p', { text: 'FFmpeg turns your video into an MP4. Install it once with the command for your computer, then render again. You can edit and preview without it. Kairos never installs it for you.' })]);
    const systems = ['Windows', 'macOS', 'Debian or Ubuntu'];
    [...message.matchAll(/`([^`]+)`/g)].forEach((match, i) => notice.append(el('div', { class: 'studio-actions' }, [
      el('span', { class: 'meta', text: systems[i] || 'Command' }), el('code', { text: match[1] }),
      button('Copy command', () => navigator.clipboard.writeText(match[1]))])));
    banner.append(notice);
  }
  const route = path => document.dispatchEvent(new CustomEvent('kairos:tab-route', { detail: { slug: 'studio', path, replace: !path } }));
  // One of the full pages (Create, a Shot plan, a Delivery check, Compare cuts), or the Library.
  function showPage() { header.hidden = true; libraryPage.hidden = true; pageHost.hidden = false; root.classList.remove('stu-lib', 'stu-lib-wide'); }
  function leave() { editorCleanup(); editorCleanup = () => {}; pageCleanup(); pageCleanup = () => {}; contentControl?.abort(); contentControl = null; stopFilms(); return ++homeGeneration; }
  async function mountPage(path, load) {
    const generation = leave(); route(path); showPage();
    pageHost.replaceChildren(el('p', { role: 'status', text: 'Loading...' }));
    try {
      const done = await load();
      if (disposed || generation !== homeGeneration) done?.(); else pageCleanup = done || (() => {});
    } catch (error) { if (!disposed && generation === homeGeneration) pageHost.replaceChildren(el('p', { role: 'alert', text: error.message }), button('Back to Create', create)); }
  }
  async function open(id) {
    const generation = leave(); showPage();
    // The address follows (the app's router.js): /tab/studio/<id>, so a reload or a shared link opens this video.
    route(id);
    const editorHost = el('div');
    pageHost.replaceChildren(banner, editorHost);
    const close = await editor(editorHost, id, looks, library, () => disposed || generation !== homeGeneration,
      { delivery: () => delivery(id), compare: (runId, aspect) => compare(id, runId, aspect), plan, features });
    if (disposed || generation !== homeGeneration) close(); else editorCleanup = close;
  }
  async function chat(videoId, draft) {
    const result = await write(`${BASE}/chat`, { video_id: videoId || null });
    go('chat', { sessionId: result.session_id, mobileDraft: draft, mobileConversation: true });
  }
  const create = from => mountPage('', async () => {
    const [projects, { mountCreate }] = await Promise.all([api('/api/videos'), import('/static/js/studioCreate.js')]);
    return mountCreate(pageHost, { from, user, projects, features, thumbnail: (p, host) => thumbnailInto(p, host), openProject: open,
      openPlan: draftId => plan(draftId), openLibrary: () => { section = lastSection = 'videos'; library(); },
      openContent: () => { section = lastSection = 'content'; library(); }, length: p => duration(p), briefChat: text => chat(null, text) });
  });
  const plan = (draftId, planId) => mountPage(`plan-${draftId}`, async () => (await import('/static/js/studioShotPlan.js')).mountShotPlan(pageHost,
    { user, draftId, planId, thumbBeat: beatThumbnail, openProject: open, openCreate: create }));
  const delivery = videoId => mountPage(`delivery-${videoId}`, async () => (await import('/static/js/studioDelivery.js')).mountDelivery(pageHost,
    { videoId, openProject: open, v2: !!features.studio_editor_v2, features, openContent: () => { section = lastSection = 'content'; library(); } }));
  const compare = (videoId, runId, aspect) => mountPage(`compare-${videoId}-${runId}`, async () => (await import('/static/js/studioCompare.js')).mountCompare(pageHost,
    { videoId, runId, aspect, openProject: open, v2: !!features.studio_editor_v2, features }));

  async function blank() {
    const p = await write('/api/videos', { title: 'Untitled video', look: defaultLook, beats: [
      { id: 'title', kind: 'title', text: 'Your title', bars: 1 }, { id: 'statement', kind: 'statement', text: 'Your message', bars: 1 }, { id: 'end', kind: 'end', text: 'What comes next', bars: 1 }] });
    await open(p.id);
  }
  async function fromDesign(anchor) {
    const designs = await api('/api/designs');
    P.menu(anchor, 'Design to turn into a video', designs.length ? designs.map(d => ({ id: d.id, name: d.title })) : [{ name: 'No designs yet', disabled: true, note: 'Make one in Designs first' }], async item => {
      try { await open((await write(`${BASE}/from-design`, { design_id: item.id })).id); } catch (error) { toast(error.message, 'error'); }
    });
  }
  // New (190 px): the same three ways in as the cards it replaced.
  const NEW_WAYS = [['brief', 'From a brief', () => chat(null, 'Make a video about ...')], ['blank', 'Blank', blank], ['design', 'From a design', anchor => fromDesign(anchor)]];

  async function library() {
    const generation = leave(); route('library');
    header.hidden = false; libraryPage.hidden = false; pageHost.hidden = true; pageHost.replaceChildren();
    root.classList.add('stu-lib'); root.classList.toggle('stu-lib-wide', section === 'content'); root.classList.remove('stu-av-chosen');
    if (banner.parentNode !== libraryMain) libraryMain.insertBefore(banner, content);
    for (const node of sectionBar.children) node.setAttribute('aria-selected', String(node.dataset.section === section));
    banner.hidden = section === 'content';
    libraryPage.classList.toggle('stu-page-wide', section === 'content');
    librarySide.hidden = true;
    tools.replaceChildren(); filterBar.replaceChildren();
    pageTitle.textContent = section === 'content' ? 'Content' : 'All videos';
    libraryMeta.hidden = section !== 'content';
    // The 2.4.0 Content page has no title line: its channel chips sit right under the Studio tabs (studio_content_v2).
    const contentV2 = section === 'content' && !!features.studio_content_v2;
    pageTitle.hidden = contentV2; if (contentV2) libraryMeta.hidden = true;
    if (section === 'content') {
      libraryMeta.textContent = 'Channels, pipeline, approvals, publishing and analytics.';
      content.replaceChildren(el('p', { role: 'status', text: 'Loading Content...' }));
      contentControl = new AbortController();
      try { await (await import('/static/js/studioContent.js')).mountContent(content, { signal: contentControl.signal, openVideos: () => { section = lastSection = 'videos'; library(); },
        v2: contentV2, tools: contentV2 ? tools : null }); }
      catch (error) { if (!disposed && generation === homeGeneration) content.replaceChildren(el('p', { role: 'alert', text: error.message }), button('Try again', library)); }
      return;
    }
    content.replaceChildren(el('p', { role: 'status', text: 'Loading videos...' }));
    try {
      const [projects, chatVideos] = await Promise.all([api('/api/videos'), import('/static/js/studioChatVideos.js')]);
      if (disposed || generation !== homeGeneration) return;
      const filmCards = new Map();
      let films = [];             // finished videos from chats: played, never opened as a project
      const grid = el('div', { class: 'studio-grid stu-av-grid' });
      const states = new Map();   // video id -> its resources, once read
      selectedId = null;          // nothing is chosen when the page opens (David, 2026-12-15)
      const search = el('label', { class: 'stu-search' }, [P.icon('search'), el('input', { type: 'search', value: query, placeholder: 'Search', 'aria-label': 'Search videos',
        oninput: event => { query = event.target.value; drawGrid(); } })]);
      const sortButton = el('button', { type: 'button', class: 'stu-icon-btn stu-av-sort', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': 'Sort videos', title: 'Sort' }, [P.icon('sort')]);
      sortButton.addEventListener('click', () => P.menu(sortButton, 'Sort videos', [['newest', 'Newest'], ['oldest', 'Oldest']].map(([id, name]) => ({ id, name, on: id === sort })),
        item => { sort = item.id; drawGrid(); }));
      const newButton = P.button('New', null, { primary: true, glyph: 'plus', class: 'stu-btn stu-primary stu-av-new', 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
      newButton.addEventListener('click', () => P.menu(newButton, 'New video', NEW_WAYS.map(([id, name]) => ({ id, name })), async item => {
        try { await NEW_WAYS.find(([id]) => id === item.id)[2](newButton); } catch (error) { toast(error.message, 'error'); }
      }));
      tools.replaceChildren(search, el('div', { class: 'stu-sort' }, [sortButton]), el('div', { class: 'stu-sort' }, [newButton]));
      content.replaceChildren(grid);
      // Ready, Rendering or Draft, once its resources are read; unknown until then.
      const kindOf = p => { if (!states.has(p.id)) return null; const s = filmStatus(states.get(p.id), p); return s === 'Ready' ? 'ready' : s === 'Draft' ? 'draft' : 'rendering'; };
      const FILTERS = [['all', 'All'], ['ready', 'Ready'], ['rendering', 'Rendering'], ['draft', 'Drafts']];
      const filterButtons = FILTERS.map(([id, name]) => {
        const node = el('button', { type: 'button', class: 'stu-av-filter', 'data-filter': id, 'aria-pressed': String(id === filter) }, [el('span', { text: name }), el('span', { class: 'stu-av-count', text: '' })]);
        node.addEventListener('click', () => { filter = id; drawGrid(); });
        return node;
      });
      filterBar.replaceChildren(...filterButtons);
      const counts = () => {
        for (const node of filterButtons) {
          const id = node.dataset.filter, n = id === 'all' ? projects.length + films.length : projects.filter(p => kindOf(p) === id).length + (id === 'ready' ? films.length : 0);
          node.querySelector('.stu-av-count').textContent = String(n);
          node.setAttribute('aria-pressed', String(id === filter));
          node.setAttribute('aria-label', `${node.firstChild.textContent}, ${n}`);
        }
      };
      function choose(id) {
        selectedId = selectedId === id ? null : id;
        for (const c of grid.querySelectorAll('.studio-project')) { const on = c.dataset.videoId === selectedId; c.setAttribute('aria-current', String(on)); c.querySelector('.stu-card-hit').setAttribute('aria-pressed', String(on)); }
        drawSide();
      }
      function drawSide() {
        const p = projects.find(x => x.id === selectedId);
        librarySide.hidden = !p; root.classList.toggle('stu-av-chosen', !!p);
        if (!p) { librarySide.replaceChildren(); return; }
        const resources = states.get(p.id), report = resources ? Object.entries(resources.delivery || {}).filter(([f]) => /-v\d+\.mp4$/.test(f)).at(-1)?.[1] : null;
        const look = lookName(p, looks);
        const media = el('div', { class: 'stu-media stu-av-preview', 'data-aspect': '16:9' }, [P.icon('play', { class: 'stu-icon stu-av-play' }), el('span', { class: 'stu-badge stu-badge-right', text: P.clock(duration(p)) })]);
        thumbnailInto(p, media);
        const passed = report ? (report.checks || []).filter(c => c.ok && !c.note).length : 0, failed = report ? (report.checks || []).filter(c => !c.ok).length : 0;
        const fact = (name, value, action) => {
          const v = action ? el('button', { type: 'button', class: 'stu-link stu-av-value', text: value }) : el('span', { class: 'stu-av-value', text: value });
          if (action) v.addEventListener('click', action);
          return el('div', { class: 'stu-av-fact' }, [el('span', { class: 'stu-av-name', text: name }), v]);
        };
        const close = el('button', { type: 'button', class: 'stu-icon-btn stu-av-close', 'aria-label': 'Close', title: 'Close' }, [P.icon('close')]);
        close.addEventListener('click', () => choose(p.id));
        librarySide.replaceChildren(media, el('div', { class: 'stu-av-body' }, [
          el('div', { class: 'stu-side-head' }, [el('h2', { class: 'stu-side-title', text: p.title }), close]),
          el('div', { class: 'stu-av-facts' }, [fact('Status', resources ? filmStatus(resources, p) : '...'),
            fact('Cut', `${p.version || 1} · ${P.ago(p.updated)}`), fact('Format', p.aspects.join(', ')), fact('Style', look),
            fact('Delivery', report ? `${passed} passed${failed ? ` · ${failed} ${failed === 1 ? 'problem' : 'problems'}` : ''}` : 'Not checked yet', report ? () => delivery(p.id) : null)]),
          el('div', { class: 'stu-side-foot stu-av-foot' }, [P.button('Content', () => { section = lastSection = 'content'; library(); }),
            P.button('Open', () => open(p.id), { primary: true, 'aria-label': `Open video ${p.title}`, 'data-open-video': p.id })])]));
      }
      function tagInto(tag, bar, p) {
        const kind = kindOf(p), status = kind ? filmStatus(states.get(p.id), p) : '';
        tag.hidden = !kind || kind === 'ready'; tag.textContent = kind === 'draft' ? 'Draft' : status;
        const job = states.get(p.id)?.jobs?.at(-1), frames = /^rendering (\d+)\/(\d+)/.exec(job?.status || '');
        bar.hidden = kind !== 'rendering';
        bar.style.width = frames ? `${Math.round(Number(frames[1]) / Number(frames[2]) * 100)}%` : '0%';
      }
      const shownFilms = () => (filter === 'all' || filter === 'ready' ? films.filter(f => f.title.toLowerCase().includes(query.toLowerCase())) : []);
      function filmCard(f) {
        const media = el('div', { class: 'stu-media' });
        const hit = el('button', { type: 'button', class: 'stu-card-hit', 'aria-label': `Play ${f.title}, from a chat` });
        hit.addEventListener('click', () => chatVideos.playChatVideo(f, hit));
        return el('article', { class: 'stu-av-card stu-av-film', 'data-film-id': f.id, 'data-at': f.created }, [hit, media, el('h3', {}, [el('span', { class: 'stu-card-title', text: f.title })]),
          el('p', { class: 'stu-av-line', text: `${chatVideos.FROM_CHAT} · ${P.ago(f.created)}` })]);
      }
      // The films' own cards, each put where its date belongs; a card that is there stays, with the focus on it.
      const emptyLine = () => chatVideos.emptyLine(grid, projects.length + films.length > 0);
      function placeFilms() {
        const list = shownFilms(), way = sort === 'newest' ? 1 : -1;
        const nodes = [...grid.children].filter(n => !n.matches('.stu-av-film'));
        for (const f of [...list].sort((a, b) => (b.created - a.created) * way)) {
          const key = `${f.id}|${f.title}`;
          if (!filmCards.has(key)) filmCards.set(key, filmCard(f));
          const card = filmCards.get(key), at = nodes.findIndex(n => (f.created - Number(n.dataset.at)) * way > 0);
          chatVideos.paintChatVideo(f, card.querySelector('.stu-media'));
          nodes.splice(at < 0 ? nodes.length : at, 0, card);
        }
        chatVideos.arrange(grid, nodes); emptyLine();
      }
      function drawGrid() {
        grid.replaceChildren();
        const visible = projects.filter(p => p.title.toLowerCase().includes(query.toLowerCase()) && (filter === 'all' || kindOf(p) === null || kindOf(p) === filter))
          .sort((a, b) => (b.updated - a.updated) * (sort === 'newest' ? 1 : -1));
        if (!visible.some(p => p.id === selectedId)) selectedId = null;
        for (const p of visible) {
          const tag = el('span', { class: 'stu-av-tag', hidden: true });
          const bar = el('span', { class: 'stu-av-bar', hidden: true });
          const media = el('div', { class: 'stu-media' }, [tag, el('span', { class: 'stu-badge stu-badge-right', text: P.clock(duration(p)) }), bar]);
          const hit = el('button', { type: 'button', class: 'stu-card-hit', 'aria-label': `${p.title}. Show details`, 'aria-pressed': String(p.id === selectedId) });
          const card = el('article', { class: 'studio-project stu-av-card', 'data-video-id': p.id, 'data-at': p.updated, 'aria-current': String(p.id === selectedId) }, [hit, media,
            el('h3', {}, [el('span', { class: 'stu-card-title', text: p.title })]),
            el('p', { class: 'stu-av-line', text: `${p.aspects.join(', ')} · ${lookName(p, looks)} · ${P.ago(p.updated)}` })]);
          hit.addEventListener('click', () => choose(p.id));
          hit.addEventListener('dblclick', () => open(p.id));
          grid.append(card);
          if (states.has(p.id)) { tagInto(tag, bar, p); thumbnailInto(p, media, tag); continue; }
          thumbnailInto(p, media, tag).then(resources => {
            if (!resources || generation !== homeGeneration) return;
            states.set(p.id, resources); tagInto(tag, bar, p); counts();
            if (p.id === selectedId) drawSide();
            if (filter !== 'all' && kindOf(p) !== filter) { card.remove(); emptyLine(); }
          });
        }
        placeFilms(); counts(); drawSide();
      }
      drawGrid();
      stopFilms = chatVideos.watchChatVideos(features, found => { if (generation !== homeGeneration) return; films = found; placeFilms(); counts(); });
    } catch (error) { if (!disposed) content.replaceChildren(el('p', { role: 'alert', text: error.message }), button('Try again', library)); }
  }

  const path = options.tabPath || (/^#\/studio\/(.+)$/.exec(location.hash)?.[1] || '');
  const target = options.videoId ? { name: 'editor', args: [options.videoId] } : studioRoute(path);
  if (target.name === 'editor') await open(target.args[0]);
  else if (target.name === 'library') await library();
  else if (target.name === 'plan') await plan(target.args[0]);
  else if (target.name === 'delivery') await delivery(target.args[0]);
  else if (target.name === 'compare') await compare(target.args[0], target.args[1]);
  else await create();
  return cleanup;
}

// The editor (Content Studio Editor build spec, steps 1 and 2): docked panes (beats and assets, the preview with
// safe-area guides, the inspector, the timeline), dense and in Kairos's own tokens, resizable and remembered per person.
// Phone widths stack the same parts. The project stays the beat sheet the server validates; nothing here changes it.
let editorStyles;
function loadEditorStyles() {
  editorStyles ||= Promise.all(['/static/css/studio-editor.css', '/static/css/studio-video.css'].map(href => new Promise(resolve => {
    const link = el('link', { rel: 'stylesheet', href });
    link.addEventListener('load', () => resolve(), { once: true }); link.addEventListener('error', () => resolve(), { once: true });
    document.head.append(link);
  })));
  return editorStyles;
}
let username = null;
async function whoAmI() {
  if (username === null) { try { username = (await api('/api/auth/status')).username || 'local'; } catch { username = 'local'; } }
  return username;
}
function loadPanes(user) { try { return JSON.parse(localStorage.getItem(M.panesKey(user)) || '{}'); } catch { return {}; } }
function storePanes(user, panes) { try { localStorage.setItem(M.panesKey(user), JSON.stringify(panes)); } catch { /* applies for this visit */ } }
function tabs(label, items, onShow) {
  const list = el('div', { class: 'ste-tabs', role: 'tablist', 'aria-label': label });
  const panels = items.map(([key, name, panel]) => {
    panel.setAttribute('role', 'tabpanel'); panel.classList.add('ste-tabpanel'); panel.dataset.panel = key;
    const tab = el('button', { type: 'button', role: 'tab', class: 'ste-tab', 'data-tab': key, text: name });
    tab.addEventListener('click', () => show(key));
    list.append(tab);
    return [key, tab, panel];
  });
  function show(key) {
    if (!panels.some(([k]) => k === key)) key = panels[0][0];
    for (const [k, tab, panel] of panels) { const on = k === key; tab.setAttribute('aria-selected', String(on)); tab.tabIndex = on ? 0 : -1; panel.hidden = !on; }
    onShow(key);
  }
  list.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    const at = panels.findIndex(([, tab]) => tab === document.activeElement); if (at < 0) return;
    const next = panels[(at + (event.key === 'ArrowRight' ? 1 : panels.length - 1)) % panels.length];
    event.preventDefault(); event.stopPropagation(); next[1].focus(); show(next[0]);
  });
  return { list, panels: panels.map(([, , panel]) => panel), show, current: () => panels.find(([, tab]) => tab.getAttribute('aria-selected') === 'true')?.[0] };
}

// pages: the 2.4 pages this editor opens (render's delivery and compare), with the Studio features that are on.
async function editor(host, id, looks, back, parentDisposed, pages = {}) {
  let stopMic = () => {};   // Dictate's microphone, off when the editor is left
  let disposed = false, timer, previewTimer, pollTimer, frame = 0, mountGeneration = 0, lastGroup = '', lastGroupAt = 0;
  let selected = 0, aspect = '16:9', rate = 0, looping = true, time = 0, lastFrame = 0, player, layoutModule = null;
  let resources = { assets: [], renders: [], jobs: [] }, jobs = [], errors = {}, plan = null, peaks = {}, peaksKey = '', accountCharacters = null;
  const book = M.jobBook(() => jobs);     // whichever answer comes first, a stopped render stays stopped
  // Step 3: the selected clip on a track (null when a beat is selected) and the sounds uploaded to this video.
  // Step 4: Ask Kairos's comments, runs and the person's changes since its last turn (core/video_agent.py).
  let selectedClip = null, sounds = {}, review = { comments: [], runs: [], since: { changes: [] }, connection: null, dry_run_over: 5 };
  // The 2.4.0 prompt bar's model card (studioModelCard.js): { endpoint_id, model?, effort? } for Ask Kairos, kept on this
  // device for every video; null asks on the account's default connection, as before.
  const MODEL_KEY = 'kairos.studio.editor-model';
  let modelPick = (() => { try { const b = JSON.parse(localStorage.getItem(MODEL_KEY) || 'null'); return b && typeof b.endpoint_id === 'string' ? b : null; } catch { return null; } })();
  let modelChoices = [];
  let commenting = false, draftPin = null, asking = false;
  // 2.4.0 audit gaps: the id a running Ask takes (so Cancel can name it), the shared clock, and the test frames kept per shot and version.
  let askRunId = null, clockInfo = null;
  const framesKept = new Map();
  // Steps 5 to 7: the video files uploaded to this video, the keyframes picked on the timeline ({clip, owns}), the
  // copied keyframes, and a drag on the preview in progress.
  let media = {}, selectedKeys = null, keyClipboard = null, canvasDrag = null, frameQueued = false;
  // S7: each shot's own video (core/video_shots.py) for the preview aspect, the render route on this computer, and the
  // preview's real soundtrack.
  let shotSegments = {}, route = null, routeAspect = '', soundInfo = null, soundTimer = 0, soundOn = true;
  const shotOpen = new Set();
  const names = {}, forms = {};  // each cast character's name and its form (2d draws scenes, 3d plays stage beats)
  const storySpeakers = new Map();  // a story beat's speaker while its line is cleared, by beat id
  const state = sessions.get(id) || { p: null, undo: [], redo: [], dirty: false, revision: 0, saving: null, error: '' };
  state.view ||= {};
  sessions.set(id, state);
  const view = state.view;
  soundOn = view.sound !== false;
  const endpoint = `/api/videos/${id}`;
  host.replaceChildren(el('p', { role: 'status', text: 'Loading video...' }));
  let user = 'local';
  try {
    // Everything the editor opens with is asked for at once, and the preview's engine is fetched meanwhile: one wait, not
    // one after another (2026-12-22). Only the chapter plan needs the video first. A video that cannot be read says so itself.
    const asked = api(`${BASE}/videos/${id}/resources`), saved = Promise.allSettled(loadJobs(id).map(jobId => api(`/api/video-jobs/${jobId}`)));
    const rest = Promise.all([loadSounds(), loadReview(), loadMedia()]);
    asked.catch(() => {}); import(MOTION_URL).catch(() => {});  // preview() reports an engine that will not load
    const [latest] = await Promise.all([api(endpoint), loadEditorStyles(), whoAmI().then(u => { user = u; })]);
    // The undo steps outlive a closed editor; they end when the video was changed elsewhere meanwhile. An edit that is
    // not saved yet stays, and its save is refused if the video changed.
    if (!state.dirty) { Object.assign(state, M.stepsAfter(state, latest)); state.p = latest; }
    resources = await asked;
    const recovered = await saved;
    jobs = [...new Map([...resources.jobs, ...recovered.filter(r => r.status === 'fulfilled').map(r => r.value)].map(j => [j.id, j])).values()];
    aspect = view.aspect && state.p.aspects.includes(view.aspect) ? view.aspect : state.p.aspects[0];
    await Promise.all([loadPlan(), rest]);
  } catch (error) { host.replaceChildren(el('p', { role: 'alert', text: error.message }), button('Back to projects', back)); return () => { disposed = true; }; }
  if (parentDisposed()) return () => {};
  let panes = M.clampPanes(loadPanes(user), { width: innerWidth, height: innerHeight });
  const savePanes = () => storePanes(user, panes);
  // What the preview and the timeline show: the video, with a new screen recording in its shot before it is used.
  let screens = null, offers = null, screensShown = '', drawnShown = '', drawnAsked = '';
  const shown = () => screens ? screens.shown(state.p) : state.p;
  const total = () => M.totalSeconds(shown());
  const clipList = () => M.clips(shown());

  let rightTabs = null, centreTabs = null, frameOf = null, v2 = null;  // v2: the 2.4.0 video shell (studio_editor_v2), when on
  // -- the parts ------------------------------------------------------------------------------------------------
  const status = el('span', { role: 'status', 'aria-live': 'polite', class: 'ste-status' });
  const summaryError = el('p', { role: 'alert', class: 'studio-error' });
  const typedNode = el('div', { class: 'studio-actions studio-typed', hidden: true });     // what was typed for a refused edit (state.refused)
  const list = el('div', { class: 'studio-beats', role: 'list', 'aria-label': 'Video beats' });
  const inspector = el('div', { class: 'studio-inspector', 'aria-label': 'Beat fields' });
  const projectPanel = el('div', { class: 'ste-project', 'aria-label': 'Project fields' });
  const stage = el('div', { class: 'studio-stage' });
  const frameBox = el('div', { class: 'ste-frame' });
  const guides = el('div', { class: 'ste-guides', 'aria-hidden': 'true' });
  // The selected clip's box, and the comment pins (step 4), over the canvas; never in the video.
  const selectionLayer = el('div', { class: 'ste-selection', 'aria-hidden': 'true' });
  const pinsLayer = el('div', { class: 'ste-pins', role: 'group', 'aria-label': 'Comments on the preview' });
  stage.append(frameBox);
  const previewError = el('p', { role: 'status', class: 'studio-error' });
  const previewNote = el('p', { class: 'meta ste-preview-note', role: 'status' });
  const clock = el('output', { 'aria-label': 'Current preview time', class: 'ste-clock' });
  const rateBadge = el('span', { class: 'ste-rate', 'aria-live': 'polite' });
  const queue = el('section', { class: 'studio-queue', 'aria-label': 'Render queue' });
  const historyHost = el('div', { class: 'ste-history' });
  const undo = button('Undo', () => travel('undo', 'redo'), { title: 'Undo (Ctrl + Z)' });
  const redo = button('Redo', () => travel('redo', 'undo'), { title: 'Redo (Ctrl + Shift + Z)' });
  const play = button('Play', () => togglePlay(), { class: 'btn primary ste-play', title: 'Play or pause (Space)' });
  const guideToggle = button('Guides', () => run('guides'), { 'aria-pressed': String(panes.guides), title: 'Safe area guides (G)' });
  const ask = el('textarea', { placeholder: 'Describe a change', 'aria-label': 'Describe a change', rows: 4, maxlength: 4000 });
  const shell = el('div', { class: 'studio-editor ste-shell', 'data-video-id': id });
  const timeline = createTimeline({
    seek: t => { stop(); time = t; drawFrame(); },
    select: index => selectBeat(index, { seek: true }),
    move: (from, to) => move(from, to),
    trim: (index, bars) => { selected = index; changed(p => { p.beats[index].bars = bars; }); drawInspector(); },
    zoom: (z, anchor, offset) => { view.zoom = z; view.fit = anchor === 0 && offset === undefined && z === M.fitZoom(total(), timeline.width()); refreshTimeline(); timeline.keep(anchor ?? time, offset); },
    toggleSnap: () => run('snap'),
    clearWorkArea: () => run('clear-work-area'),
    selectClip: clipId => selectClip(clipId, { seek: true }),
    moveClip: (clipId, trackId, start) => guarded(() => moveClip(clipId, trackId, start)),
    trimClip: (clipId, result) => guarded(() => { changed(p => { const f = M.findClip(p, clipId); if (f) { Object.assign(f.clip, result); M.sortClips(f.track); } }); if (clipId === selectedClip) drawInspector(); }),
    split: () => guarded(() => run('split')),
    toggleRipple: () => run('ripple'),
    addTrack: kind => guarded(() => addTrack(kind)),
    trackAction: (trackId, action) => guarded(() => trackAction(trackId, action)),
    addClip: kind => guarded(() => addClip(kind)),
    selectComment: commentId => focusComment(commentId),
    // Step 5: keyframes on the timeline, and track names renamed in place.
    selectKey: (clipId, own, add) => selectKey(clipId, own, add),
    moveKey: (clipId, from, to) => guarded(() => moveKey(clipId, from, to)),
    renameTrack: (trackId, name) => guarded(() => renameTrack(trackId, name)),
    // Row 31 (studio_clock): a loupe over the edge being trimmed, its frame and what the trim changes.
    ...(pages.features?.studio_editor_v2 && pages.features?.studio_clock ? { loupe: info => v2?.loupe(info) } : {}),
    // 2.4.0 video shell: a shot clip shows its number (a screen shot its mark), its name and its frame's colour.
    ...(pages.features?.studio_editor_v2 ? { shot: c => { const b = state.p.beats[c.index]; return b && { name: b.name || c.label, plain: b.kind === 'screen' && !b.screen?.recording, colour: b.kind === 'screen' && !b.screen?.recording ? 'var(--stv-lane)' : shotColours.get(b.id) || '', ...(b.kind === 'screen' ? { glyph: V.icon('screen', 13) } : {}) }; } } : {}),
    openZoom: (index, zoom) => screens?.openZoom(index, zoom), zoomGlyph: () => V.icon('magnify', 13),
  });
  const shotColours = new Map();  // a shot's frame colour (the 2.4.0 shell reads it from the shot's thumbnail)
  function guarded(action) { Promise.resolve().then(action).catch(error => toast(error.message, 'error')); }

  // -- saving, undo and the timing of everything ---------------------------------------------------------------
  // The video was saved elsewhere first and `latest` takes this page's place: nothing is unsaved any more, so nothing may stop a later
  // step (Compare, Back, Delivery, Render). The words typed for the refused edit stay to copy until the person closes them.
  function replaced(latest, message = '') {
    const words = [...new Set([...(state.refused?.words || []), ...M.typedWords(state.base, state.p, latest)])];
    state.refused = message || words.length ? { message, words } : null;
    state.error = ''; errors = {};
  }
  function refusalRead() { if (state.refused) state.refused = state.refused.words.length ? { ...state.refused, message: '' } : null; }
  // Why a step did not go on: the save was refused because the video changed elsewhere, or a field needs fixing.
  const refusedWhy = () => state.refused?.message || '';
  function drawTyped() {
    const words = state.refused?.words || [], key = JSON.stringify(words);
    if ((typedNode.dataset.words || '[]') === key) return;
    typedNode.dataset.words = key; typedNode.hidden = !words.length;
    typedNode.replaceChildren(...(words.length ? [el('span', { class: 'meta', text: 'You typed' }), ...words.map(text => el('code', { text })),
      button('Copy', async () => { await navigator.clipboard.writeText(words.join('\n')); toast('Copied.'); }, { 'aria-label': 'Copy what you typed' }),
      button('Close', () => { state.refused = null; renderErrors(); }, { 'aria-label': 'Close what you typed' })] : []));
    layout();
  }
  function renderErrors() {
    const message = state.error || state.refused?.message || '';
    summaryError.textContent = message; drawTyped();
    for (const node of shell.querySelectorAll('[data-error-path]')) {
      const path = node.dataset.errorPath, exact = node.hasAttribute('data-error-exact');
      node.textContent = Object.entries(errors).filter(([key]) => key === path || (!exact && key.startsWith(path + '['))).map(([, value]) => value).join(' ');
      const input = node.parentElement.querySelector('input,textarea,select');
      input?.setAttribute('aria-invalid', String(!!node.textContent));
    }
    status.textContent = state.saving ? 'Saving...' : message ? 'Changes need attention' : state.dirty ? 'Unsaved changes' : 'Saved';
    status.dataset.state = state.saving ? 'saving' : message ? 'error' : state.dirty ? 'dirty' : 'saved';
    undo.disabled = !state.undo.length; redo.disabled = !state.redo.length;
    v2?.status();
  }
  async function save() {
    clearTimeout(timer);
    // The save that is refused answers no, once: the person sees the newer video before anything goes on with it.
    if (state.saving) { const refused = await state.saving; if (!disposed) renderErrors(); if (refused) return false; if (state.dirty && !state.error) return save(); return !state.error; }
    // Nothing is unsaved, so this step goes on: the sentence about the refused edit has been read. The typed words stay.
    if (!state.dirty) { refusalRead(); if (!disposed) renderErrors(); return !state.error; }
    const revision = state.revision, snapshot = clone(state.p);
    let newer = false;
    state.error = ''; errors = {};
    state.saving = (async () => {
      try {
        const saved = await putProject(endpoint, snapshot);
        state.p.version = saved.version; state.p.updated = saved.updated; state.base = clone(saved);
        if (revision === state.revision) { state.p = saved; state.dirty = false; }
      } catch (error) {
        state.error = error.message;
        errors = error.fields || {};
        if (error.stale) {  // Another edit (a model's video_edit, another window) saved first: load it.
          try {
            clearSharedReads(); const latest = await api(endpoint);
            clearTimeout(timer); replaced(latest, error.message);     // no autosave is due any more: it would take the reason away unread
            state.p = latest; state.dirty = false; state.undo = []; state.redo = []; newer = true;
          } catch { /* the message stays, and the edit */ }
        }
        const match = /(?:\d+: )?([\w]+(?:\[\d+\])?(?:\.[\w]+(?:\[\d+\])?)*): (.+)/.exec(error.message);
        if (match) errors[match[1]] = match[2];
      } finally { state.saving = null; if (!disposed) { if (newer) showLoaded(); renderErrors(); timing(); if (!state.dirty && !state.error) afterSave(); } }
      return newer;
    })();
    renderErrors(); if (await state.saving) return false;
    if (state.dirty && !state.error) return save();
    return !state.error;
  }
  // Every edit goes through here. Typing in one field, or dragging one slider, is one undo step, not one per key.
  function changed(action, record = true, group = '') {
    const now = Date.now();
    if (record && !(group && group === lastGroup && now - lastGroupAt < 1500)) { state.undo.push(clone(state.p)); state.undo = state.undo.slice(-30); state.redo = []; }
    lastGroup = record ? group : ''; lastGroupAt = now;
    if (!state.dirty) state.base = clone(state.p);      // the video as saved, to know what was typed since (replaced)
    action(state.p); state.revision++; state.dirty = true; state.error = ''; errors = {}; refusalRead();
    clearTimeout(timer); timer = setTimeout(save, 500);
    clearTimeout(previewTimer); previewTimer = setTimeout(remount, 250);
    drawBeats(); drawShots(); timing(); renderErrors();
  }
  function travel(from, to) {
    if (!state[from].length) return;
    if (!state.dirty) { state.base = clone(state.p); state.dirty = true; }
    state[to].push(clone(state.p)); state.p = M.asNextSave(state[from].pop(), state.p); lastGroup = '';
    selected = Math.min(selected, state.p.beats.length - 1);
    if (selectedClip && !M.findClip(state.p, selectedClip)) selectedClip = null;
    changed(() => {}, false); drawInspector(); drawProject();
  }
  function selectBeat(index, { seek = false } = {}) {
    if (index < 0 || index >= state.p.beats.length) return;
    selected = index; selectedClip = null; selectedKeys = null;
    if (seek) { const c = clipList()[index]; if (time < c.start || time >= c.end) { stop(); time = c.start; } }
    drawBeats(); drawShots(); drawInspector(); refreshTimeline(); timeline.reveal(index); drawFrame();
  }
  function move(from, to) {
    if (from < 0 || from >= state.p.beats.length || to < 0 || to >= state.p.beats.length || from === to) return;
    // With the shared clock on (studio_clock) a reorder is stable: every id kept, the moved shot stays chosen and the
    // playhead stays on the same moment of the same shot instead of jumping to whatever now sits at that time.
    const stable = v2 && pages.features?.studio_clock ? M.reorderShots(state.p, from, to, state.p.beats[from].id, time) : null;
    changed(p => { if (stable) p.beats = stable.beats; else { const [beat] = p.beats.splice(from, 1); p.beats.splice(to, 0, beat); } });
    selected = to; if (stable) { time = Math.min(stable.time, total()); drawFrame(); } drawBeats(); drawInspector(); refreshTimeline();
    if (centreTabs?.current() === 'shots') { drawShots(true); shotsPanel.querySelector(`.ste-shot[data-index="${to}"] .ste-shot-pick`)?.focus(); }
    else list.querySelector(`[data-index="${to}"] button`)?.focus();
  }
  function duplicateBeat() {
    if (state.p.beats.length >= maxBeats(state.p)) throw Error(`A video can have at most ${maxBeats(state.p)} beats.`);
    changed(p => p.beats.splice(selected + 1, 0, { ...clone(p.beats[selected]), id: beatId() })); selected++; drawBeats(); drawInspector(); refreshTimeline();
  }
  function deleteBeat() {
    if (state.p.beats.length === 1) throw Error('Keep at least one beat.');
    changed(p => {
      const [gone] = p.beats.splice(selected, 1), next = p.beats[selected];
      // A chapter that started at the deleted beat now starts at the next one (or ends, when that one starts a chapter).
      if (p.chapters?.length) p.chapters = p.chapters.flatMap(c => c.start !== gone.id ? [c] : next && !p.chapters.some(o => o.start === next.id) ? [{ ...c, start: next.id }] : []);
    }); selected = Math.min(selected, state.p.beats.length - 1); drawBeats(); drawInspector(); refreshTimeline();
  }
  // -- tracks and clips (step 3) --------------------------------------------------------------------------------
  function selectClip(clipId, { seek = false } = {}) {
    const found = M.findClip(state.p, clipId);
    if (!found) return;
    selectedClip = clipId;
    if (selectedKeys && selectedKeys.clip !== clipId) selectedKeys = null;
    if (seek && (time < found.clip.start || time >= M.clipEnd(found.clip))) { stop(); time = found.clip.start; }
    rightTabs.show('beat'); drawBeats(); drawInspector(); refreshTimeline(); timeline.revealTime(found.clip.start); drawFrame();
  }
  const clipCount = p => M.tracksOf(p).reduce((n, t) => n + t.clips.length, 0);
  function addTrack(kind, name, group = '') {
    if (M.tracksOf(state.p).length >= M.MAX_TRACKS) throw Error(`A video can have at most ${M.MAX_TRACKS} tracks.`);
    let trackId;
    changed(p => {
      p.tracks ||= [];
      const n = p.tracks.filter(t => t.kind === kind).length + 1;
      trackId = M.uniqueId(p, 't');
      p.tracks.push({ id: trackId, kind, name: name || (kind === 'audio' ? `Sound ${n}` : `Overlay ${n}`), hidden: false, locked: false, clips: [] });
    }, true, group);
    refreshTimeline();
    return trackId;
  }
  // A new clip at the playhead: on the selected clip's track when it fits there, else the first unlocked track of its
  // kind with room, else a new track.
  function addClip(kind, extra = {}) {
    const newId = addClipWith(kind, M.newClip(state.p, kind, time, extra), 'add-clip-' + Date.now());
    selectClip(newId);
    return newId;
  }
  function addClipWith(kind, made, group, at = time) {
    if (clipCount(state.p) >= M.MAX_CLIPS) throw Error(`A video holds at most ${M.MAX_CLIPS} clips.`);
    const trackKind = kind === 'sound' ? 'audio' : 'overlay', length = M.clipLength(made);
    const current = selectedClip && M.findClip(state.p, selectedClip)?.track;
    const candidates = [current, ...M.tracksOf(state.p)].filter(t => t && t.kind === trackKind && !t.locked && t.clips.length < M.MAX_TRACK_CLIPS);
    const track = candidates.find(t => M.fits(t, at, length)) || null;
    const trackId = track?.id || addTrack(trackKind, undefined, group);   // one undo step
    let newId;
    changed(p => {
      const target = p.tracks.find(t => t.id === trackId), clip = { ...structuredClone(made), id: M.uniqueId(p, 'k') };
      clip.start = M.freeStart(target, at, M.clipLength(clip));
      target.clips.push(clip); M.sortClips(target); newId = clip.id;
    }, true, group);
    return newId;
  }
  function moveClip(clipId, trackId, start) {
    changed(p => {
      const found = M.findClip(p, clipId), target = p.tracks.find(t => t.id === trackId);
      if (!found || !target) return;
      if (target !== found.track) { found.track.clips.splice(found.index, 1); target.clips.push(found.clip); }
      found.clip.start = start; M.sortClips(target);
    });
    selectClip(clipId);
  }
  function splitClip() {
    const found = selectedClip && M.findClip(state.p, selectedClip);
    if (!found) throw Error('Select a clip on a track to split it. Beats change length with their bars.');
    if (found.track.locked) throw Error(`The track ${found.track.name} is locked. Unlock it to split its clips.`);
    if (!(time >= found.clip.start + 1 / 30 && time <= M.clipEnd(found.clip) - 1 / 30)) throw Error('Move the playhead inside the clip to split it there.');
    changed(p => {
      const f = M.findClip(p, selectedClip), second = M.splitClip(f.clip, time, M.uniqueId(p, f.clip.id + '-'));
      if (second) { f.track.clips.splice(f.index + 1, 0, second); M.sortClips(f.track); }
    });
    drawInspector(); refreshTimeline();
  }
  function deleteClip(ripple = !!panes.ripple) {
    const found = M.findClip(state.p, selectedClip);
    if (!found) return;
    if (found.track.locked) throw Error(`The track ${found.track.name} is locked. Unlock it to delete its clips.`);
    const gone = selectedClip;
    changed(p => { const f = M.findClip(p, gone); if (f) M.removeClip(f.track, gone, ripple); });
    selectedClip = null; drawInspector(); refreshTimeline(); drawFrame();
  }
  async function trackAction(trackId, action) {
    const track = M.tracksOf(state.p).find(t => t.id === trackId);
    if (!track) return;
    if (action === 'remove') {
      if (track.locked) throw Error(`The track ${track.name} is locked. Unlock it before removing it.`);
      if (track.clips.length && !await confirmDialog({ title: `Remove ${track.name}?`, message: `Its ${track.clips.length} ${track.clips.length === 1 ? 'clip goes' : 'clips go'} with it. Undo brings them back.`, confirmLabel: 'Remove track', danger: true })) return;
      changed(p => { p.tracks = p.tracks.filter(t => t.id !== trackId); });
      if (selectedClip && !M.findClip(state.p, selectedClip)) selectedClip = null;
    } else changed(p => { const t = p.tracks.find(x => x.id === trackId); t[action] = !t[action]; });
    drawInspector(); refreshTimeline();
  }
  // The selected visual clip on the preview: its box with handles, drawn over the canvas and never into the video
  // (step 5). Drag inside to move (snapping to the frame's centre lines, edges and copy safe area; Alt turns snapping
  // off), a corner to scale around the centre, a side to change the box's width or height, the round knob to turn it
  // (Shift: 15 degree steps). With the box focused, arrows nudge 1 frame pixel (Shift: 10). A property with keyframes
  // gets a key at the playhead; the others change their plain value. Redrawn only when something it shows changes.
  let selectionKey = '';
  const frameSize = () => ({ '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080] }[aspect]);
  function selectedVisual() {
    const found = selectedClip && M.findClip(state.p, selectedClip);
    return found?.clip.box ? found : null;
  }
  function drawSelection(force = false) {
    const found = selectedVisual();
    const clip = canvasDrag?.draft || found?.clip;
    const live = !!found && time >= found.clip.start && time < M.clipEnd(found.clip);
    const v = clip ? M.clipValues(clip, Math.min(Math.max(time, clip.start), M.clipEnd(clip) - 1e-4)) : null;
    const key = clip ? `${clip.id}|${live}|${JSON.stringify(clip.box)}|${JSON.stringify(v)}|${found.track.locked}|${JSON.stringify(canvasDrag?.guides || null)}` : '';
    if (key === selectionKey && !force) return;
    selectionKey = key;
    const focused = selectionLayer.contains(document.activeElement);
    selectionLayer.replaceChildren();
    if (!clip) return;
    const locked = !!found.track.locked;
    const node = el('div', { class: 'ste-selbox' + (live ? '' : ' idle') + (locked ? ' locked' : ''), 'data-guide': 'clip', 'data-clip-box': clip.id, tabindex: '0', role: 'group',
      'aria-label': `${found.clip.kind} clip ${clip.id} on the preview${locked ? ', locked' : ''}. Drag to move; arrows nudge it.`,
      'aria-roledescription': 'clip on the preview' }, [el('span', { class: 'ste-selbox-label', text: `${found.clip.kind} ${found.clip.id}${live ? '' : ' (not on screen now)'}` })]);
    Object.assign(node.style, { left: v.x * 100 + '%', top: v.y * 100 + '%', width: clip.box.w * 100 + '%', height: clip.box.h * 100 + '%',
      transform: `rotate(${v.rotation}deg) scale(${v.scale})` });
    node.style.setProperty('--inv', String(1 / Math.max(.05, v.scale)));
    if (!locked) {
      for (const corner of ['nw', 'ne', 'se', 'sw']) node.append(el('span', { class: `ste-handle corner ${corner}`, 'data-handle': 'scale', 'data-corner': corner, title: 'Drag to scale', 'aria-hidden': 'true' }));
      for (const side of ['e', 's']) node.append(el('span', { class: `ste-handle side ${side}`, 'data-handle': side === 'e' ? 'width' : 'height', title: side === 'e' ? 'Drag to change the width' : 'Drag to change the height', 'aria-hidden': 'true' }));
      node.append(el('span', { class: 'ste-handle rotate', 'data-handle': 'rotate', title: 'Drag to turn (Shift: 15 degree steps)', 'aria-hidden': 'true' }));
    }
    node.addEventListener('keydown', nudgeKey);
    selectionLayer.append(node);
    for (const [axis, line] of Object.entries(canvasDrag?.guides || {})) {
      if (line === null) continue;
      const g = el('div', { class: `ste-snapline ${axis}`, 'data-snapline': axis, 'aria-hidden': 'true' });
      Object.assign(g.style, axis === 'x' ? { left: line * 100 + '%' } : { top: line * 100 + '%' });
      selectionLayer.append(g);
    }
    if (focused) node.focus();
  }
  // Live changes while dragging: the engine draws the draft at once (setTracks), the project changes on release.
  function draftShow(draft) {
    const tracks = clone(state.p.tracks), at = M.findClip({ beats: [], tracks }, draft.id);
    if (at) at.track.clips[at.index] = draft;
    player?.setTracks?.(tracks, mediaFrames());
    try { player?.drawFrame(Math.min(time, player.duration)); } catch { /* drawFrame reports its own errors */ }
    drawSelection();
  }
  function commitClip(clipId, mutate, group = '') {
    changed(p => { const f = M.findClip(p, clipId); if (f) mutate(f.clip); }, true, group);
    drawInspector();
  }
  function canvasTime(clip) { return Math.min(Math.max(time, clip.start), M.clipEnd(clip) - 1e-4); }
  selectionLayer.addEventListener('pointerdown', event => {
    const box = event.target.closest('.ste-selbox');
    const found = selectedVisual();
    if (!box || !found || found.track.locked || event.button !== 0 || commenting) return;
    event.preventDefault(); event.stopPropagation();
    box.focus({ preventScroll: true });
    stop();
    const r = frameBox.getBoundingClientRect(), [fw, fh] = frameSize(), t = canvasTime(found.clip);
    const start = M.clipValues(found.clip, t), handle = event.target.dataset.handle || 'move';
    const cx = r.left + (start.x + found.clip.box.w / 2) * r.width, cy = r.top + (start.y + found.clip.box.h / 2) * r.height;
    canvasDrag = { id: found.clip.id, handle, x0: event.clientX, y0: event.clientY, start, t, rect: r, fw, fh, cx, cy, box0: { ...found.clip.box },
      angle0: M.angleOf(cx, cy, event.clientX, event.clientY), dist0: Math.hypot(event.clientX - cx, event.clientY - cy) || 1, draft: clone(found.clip), moved: false, guides: null };
    try { selectionLayer.setPointerCapture(event.pointerId); } catch { /* a pointer the page did not start */ }
  });
  selectionLayer.addEventListener('pointermove', event => {
    const d = canvasDrag;
    if (!d) return;
    const dx = (event.clientX - d.x0) / d.rect.width, dy = (event.clientY - d.y0) / d.rect.height;
    if (!d.moved && Math.hypot(event.clientX - d.x0, event.clientY - d.y0) < 2) return;
    d.moved = true;
    const draft = clone(M.findClip(state.p, d.id).clip), values = {};
    d.guides = null;
    if (d.handle === 'move') {
      let x = d.start.x + dx, y = d.start.y + dy;
      if (panes.snap && !event.altKey) {
        const lines = M.canvasLines(layoutModule ? (({ x: sx, y: sy, w: sw, h: sh }) => ({ x: sx / d.fw, y: sy / d.fh, w: sw / d.fw, h: sh / d.fh }))(layoutModule.safeArea(aspect, captionedNow())) : null);
        const snapped = M.snapMove({ x, y, w: draft.box.w, h: draft.box.h }, lines, 8 / d.rect.width, 8 / d.rect.height);
        x = snapped.x; y = snapped.y; d.guides = snapped.guides;
      }
      Object.assign(values, { x, y });
    } else if (d.handle === 'scale') {
      values.scale = d.start.scale * Math.hypot(event.clientX - d.cx, event.clientY - d.cy) / d.dist0;
    } else if (d.handle === 'rotate') {
      values.rotation = d.start.rotation + M.angleOf(d.cx, d.cy, event.clientX, event.clientY, event.shiftKey ? 15 : 0) - (event.shiftKey ? Math.round(d.angle0 / 15) * 15 : d.angle0);
    } else {
      // A side handle: the box's own width or height (not keyframed), measured along the clip's turned axis.
      const a = d.start.rotation * Math.PI / 180, along = d.handle === 'width' ? (dx * d.rect.width * Math.cos(a) + dy * d.rect.height * Math.sin(a)) / d.rect.width
        : (-dx * d.rect.width * Math.sin(a) + dy * d.rect.height * Math.cos(a)) / d.rect.height;
      const key = d.handle === 'width' ? 'w' : 'h', pos = key === 'w' ? 'x' : 'y';
      const size = Math.max(.02, Math.min(1 - draft.box[pos], d.box0[key] + along / Math.max(.05, d.start.scale)));
      draft.box = { ...draft.box, [key]: Math.round(size * 10000) / 10000 };
    }
    M.applyValues(draft, d.t, values);
    d.draft = draft;
    draftShow(draft);
  });
  const endCanvasDrag = event => {
    const d = canvasDrag;
    if (!d) return;
    canvasDrag = null;
    try { selectionLayer.releasePointerCapture(event.pointerId); } catch { /* already released */ }
    if (d.moved && event.type === 'pointerup') {
      const draft = d.draft;
      commitClip(d.id, c => { c.box = draft.box; for (const k of ['scale', 'rotation', 'opacity']) { if (k in draft) c[k] = draft[k]; else delete c[k]; } if (draft.keys) c.keys = draft.keys; else delete c.keys; });
    } else { player?.setTracks?.(state.p.tracks, mediaFrames()); drawFrame(); }
    drawSelection(true);
  };
  selectionLayer.addEventListener('pointerup', endCanvasDrag);
  selectionLayer.addEventListener('pointercancel', endCanvasDrag);
  function nudgeKey(event) {
    const found = selectedVisual();
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!found || !step || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault(); event.stopPropagation();
    if (found.track.locked) return toast(`The track ${found.track.name} is locked.`, 'error');
    const [fw, fh] = frameSize(), n = event.shiftKey ? 10 : 1, t = canvasTime(found.clip);
    const v = M.clipValues(found.clip, t), to = M.nudge(v, step[0] * n, step[1] * n, fw, fh);
    commitClip(found.clip.id, c => M.applyValues(c, t, to), `${found.clip.id}.nudge`);
    drawSelection(true);
  }
  // A click on a clip shown on the preview selects it (the top one under the pointer).
  frameBox.addEventListener('pointerdown', event => {
    if (commenting || event.button !== 0 || event.target.closest('.ste-selbox, .ste-pin, .ste-pin-form') || !player?.layout) return;
    const r = frameBox.getBoundingClientRect(), [fw, fh] = frameSize();
    const px = (event.clientX - r.left) / r.width * fw, py = (event.clientY - r.top) / r.height * fh;
    let boxes = [];
    try { boxes = player.layout(Math.min(time, player.duration)).filter(b => b.clip); } catch { return; }
    const hit = boxes.reverse().find(b => px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h);
    if (hit && hit.clip !== selectedClip) { selectClip(hit.clip); event.preventDefault(); }
  });
  const captionedNow = () => state.p.narration?.captions !== false && state.p.beats.some(b => b.spoken?.parts?.length);
  // The video files' frame counts and rates for the engine (core/video_media.py), by hash.
  const mediaFrames = () => M.playerMedia(media);
  async function loadMedia() { try { media = (await api(endpoint + '/media')).media || {}; } catch { media = {}; } }

  // -- keyframes (step 5) -----------------------------------------------------------------------------------------
  function selectKey(clipId, own, add) {
    const found = M.findClip(state.p, clipId);
    if (!found) return;
    if (selectedClip !== clipId) selectClip(clipId);
    const owns = add && selectedKeys?.clip === clipId ? [...selectedKeys.owns] : [];
    const at = owns.findIndex(o => Math.abs(o - own) < 1 / 120);
    if (at >= 0 && add) owns.splice(at, 1); else owns.push(own);
    selectedKeys = owns.length ? { clip: clipId, owns } : null;
    stop(); time = M.timelineTime(found.clip, own);
    refreshTimeline(); drawFrame(); drawInspector();
  }
  function moveKey(clipId, from, to) {
    const found = M.findClip(state.p, clipId);
    if (!found) return;
    if (found.track.locked) throw Error(`The track ${found.track.name} is locked. Unlock it to change its keyframes.`);
    changed(p => { const f = M.findClip(p, clipId); if (f) M.moveKeys(f.clip, from, to); });
    if (selectedKeys?.clip === clipId) selectedKeys.owns = selectedKeys.owns.map(o => Math.abs(o - from) < 1 / 120 ? Math.round(to * 10000) / 10000 : o);
    stop(); time = M.timelineTime(found.clip, to); drawInspector(); refreshTimeline(); drawFrame();
  }
  function keyframeAtPlayhead() {
    const found = selectedVisual();
    if (!found) throw Error('Select a text, image, shape or video clip to add keyframes to it.');
    if (found.track.locked) throw Error(`The track ${found.track.name} is locked. Unlock it to add keyframes.`);
    if (!(time >= found.clip.start && time <= M.clipEnd(found.clip))) throw Error('Move the playhead inside the clip to add a keyframe there.');
    let props = [];
    changed(p => { const f = M.findClip(p, found.clip.id); if (f) props = M.keyAll(f.clip, time); });
    selectedKeys = { clip: found.clip.id, owns: [M.ownTime(found.clip, time)] };
    toast(`Keyframe at ${M.timecode(time)}: ${props.map(k => M.KEY_NAMES[k].toLowerCase()).join(', ')}.`);
    drawInspector(); refreshTimeline(); drawFrame();
  }
  function deleteKeys() {
    const found = M.findClip(state.p, selectedKeys.clip);
    if (!found) { selectedKeys = null; return; }
    if (found.track.locked) throw Error(`The track ${found.track.name} is locked. Unlock it to change its keyframes.`);
    const owns = selectedKeys.owns;
    changed(p => { const f = M.findClip(p, found.clip.id); if (f) M.removeKeys(f.clip, owns); });
    selectedKeys = null; drawInspector(); refreshTimeline(); drawFrame();
  }
  function copyKeys() {
    const found = selectedKeys && M.findClip(state.p, selectedKeys.clip);
    if (!found) throw Error('Pick keyframes on the timeline first (click a diamond; Shift adds more).');
    keyClipboard = M.copyKeys(found.clip, selectedKeys.owns);
    toast(keyClipboard ? `Copied ${selectedKeys.owns.length} ${selectedKeys.owns.length === 1 ? 'keyframe' : 'keyframes'}.` : 'Nothing to copy there.');
  }
  function pasteKeys() {
    const found = selectedVisual();
    if (!keyClipboard) throw Error('Copy keyframes first (Ctrl + C with keyframes picked).');
    if (!found) throw Error('Select a clip to paste the keyframes on.');
    if (found.track.locked) throw Error(`The track ${found.track.name} is locked.`);
    let owns = [];
    changed(p => { const f = M.findClip(p, found.clip.id); if (f) owns = M.pasteKeys(f.clip, keyClipboard, time); });
    selectedKeys = { clip: found.clip.id, owns };
    drawInspector(); refreshTimeline(); drawFrame();
  }
  function jumpKey(direction) {
    const found = selectedVisual();
    if (!found) return;
    const next = M.nextKeyTime(found.clip, time, direction);
    if (next === null) return;
    stop(); time = next; drawFrame(); timeline.revealTime(next); drawInspector();
  }
  function renameTrack(trackId, name) {
    const track = M.tracksOf(state.p).find(t => t.id === trackId), clean = String(name || '').replace(/[<>\r\n\t]/g, ' ').trim().slice(0, 40);
    if (!track || !clean || clean === track.name) return refreshTimeline();
    if (track.locked) { refreshTimeline(); throw Error(`The track ${track.name} is locked. Unlock it to rename it.`); }
    changed(p => { const t = p.tracks.find(x => x.id === trackId); if (t) t.name = clean; });
    drawInspector(); refreshTimeline();
  }

  function refreshTimeline() {
    const clipsNow = clipList(), sum = total();
    // Until the person zooms, the whole video fits, at any pane width.
    if (!Number.isFinite(view.zoom) || view.fit !== false) { view.zoom = M.fitZoom(sum, timeline.width() || 900); view.fit ??= true; }
    if (Number.isFinite(view.inPoint) && view.inPoint > sum) delete view.inPoint;
    if (Number.isFinite(view.outPoint) && view.outPoint > sum) delete view.outPoint;
    timeline.update({ p: state.p, list: clipsNow, total: sum, time, selected, zoom: view.zoom, snap: panes.snap, inPoint: view.inPoint, outPoint: view.outPoint,
      marks: M.chapterMarks(state.p, clipsNow), peaks, spans: M.speechSpans(state.p, clipsNow), music: state.p.music,
      selectedClip, sounds, media, comments: review.comments, ripple: !!panes.ripple, selectedKeys, screen: screens?.lane(clipsNow) || null, screenZoom: screens?.picked() || null });
  }
  function timing() {
    time = Math.min(time, total()); refreshTimeline(); drawFrame(); loadPeaks();
  }
  function drawFrame() {
    try { player?.drawFrame(Math.min(time, player.duration)); } catch (error) { previewError.textContent = error.message; }
    if (v2) { clock.replaceChildren(V.frameClock(time), el('span', { class: 'stv-faint', text: ` / ${V.clockText(total())}` })); v2.cursor(M.cursorWords(clockNow(), time, selected)); }
    else clock.textContent = `${M.timecode(time)} / ${M.timecode(total())}`;
    timeline.setTime(time, rate !== 0);
    drawPins(); drawSelection(); syncSound(); screens?.overlay();
    if (centreTabs?.current() === 'shots') shotList.setPlaying(rate ? M.clipAt(clipList(), time)?.index ?? -1 : -1);
  }
  // The narration lane draws each spoken line's own peak levels (read from its cached audio by the server).
  async function loadPeaks() {
    const key = state.p.beats.map(b => b.spoken?.key || '').join(',');
    if (key === peaksKey) return;
    peaksKey = key;
    if (!state.p.beats.some(b => b.spoken)) { peaks = {}; return; }
    try {
      const result = await api(`${BASE}/videos/${id}/waveform`);
      if (disposed || key !== peaksKey) return;
      peaks = result.beats || {}; refreshTimeline();
    } catch { /* the lane keeps the measured caption spans */ }
  }
  const screenKey = () => screens ? JSON.stringify(shown().beats.filter(b => b.kind === 'screen' || b.show).map(b => b.show || b.screen)) : '';
  // The pictures of the shots Kairos drew itself, by name: another length or line gives other pictures (core/video_drawn.py).
  const drawnKey = () => JSON.stringify([aspect, state.p.beats.filter(b => b.kind === 'drawn').map(b => b.drawn?.made?.[aspect])]);
  // Pictures that are not there yet are asked for once; what could not be drawn is said under the preview.
  async function drawMissing(mounted) {
    if (!mounted.undrawn?.().length || drawnAsked === drawnKey()) return;
    const key = drawnAsked = drawnKey(), draws = M.drawsItself(state.p.beats, mounted.undrawn());
    // Which shot it is at, from the job list, as long as this waits for the answer.
    let asking = true, askTimer = 0;
    const tellShot = async () => {
      let at = '';
      if (pages.features?.studio_jobs) try { at = ((await api(`/api/studio/jobs?project_id=${encodeURIComponent(id)}`, { toast: false })).jobs || []).filter(job => job.kind === 'draw').map(M.drawingWords).find(Boolean) || ''; } catch { /* the plain line stays */ }
      if (!asking || disposed || key !== drawnKey()) return;
      previewNote.textContent = at ? `Kairos is drawing. ${at}. You can work elsewhere meanwhile, or stop it under Render.` : 'Kairos is drawing this film\u2019s shots.';
      askTimer = setTimeout(tellShot, 3000);
    };
    if (draws) { previewNote.textContent = 'Kairos is drawing this film\u2019s shots.'; void tellShot(); }
    else previewNote.textContent = M.undrawnWords(state.p.beats, { waits: mounted.undrawn() });
    let said = '', version = 0;
    try {
      const answer = await api(`${endpoint}/drawn`, { method: 'POST', body: JSON.stringify({ aspect }) });
      version = answer.version || 0;
      said = M.undrawnWords(state.p.beats, answer);
    } catch (error) { said = error.message; }
    asking = false; clearTimeout(askTimer);
    if (disposed) return;
    if (version > state.p.version) { drawnAsked = ''; await takeProject(null); return; }      // its pages were still being written: read the film as it is now
    if (key !== drawnKey()) return;
    await remount();
    if (!disposed && said) previewNote.textContent = said;
  }
  async function remount() {
    const generation = ++mountGeneration; screensShown = screenKey(); drawnShown = drawnKey();
    const canvas = el('canvas', { 'aria-label': 'Live video preview' });
    // The browser can drop a canvas's pixels (a GPU reset); the engine's own buffers go too, so mount it again.
    canvas.addEventListener('contextrestored', () => { if (!disposed && canvas.isConnected) remount(); });
    try {
      const onFrame = () => { if (rate || frameQueued) return; frameQueued = true; requestAnimationFrame(() => { frameQueued = false; if (!disposed && player === next) drawFrame(); }); };
      let next;
      [next] = await Promise.all([preview(canvas, { ...clone(shown()), media: mediaFrames() }, aspect, { onFrame }), layoutModule || import(LAYOUT_URL).then(m => { layoutModule = m; })]);
      if (disposed || generation !== mountGeneration) { next.dispose?.(); return; }
      let named = false;
      for (const [cid, entry] of Object.entries(await castSpecs(state.p).catch(() => ({})))) { const form = ['3d', 'voxel', 'block', 'role'].includes(entry.spec?.form) ? entry.spec.form : '2d'; if ((entry.spec?.name && names[cid] !== entry.spec.name) || forms[cid] !== form) { names[cid] = entry.spec?.name || names[cid]; forms[cid] = form; named = true; } }
      if (named) { drawInspector(); drawProject(); }
      const old = player; player = next; old?.dispose?.();
      // Only the canvas is swapped: taking the layers over it out and back would drop the chosen clip's keyboard focus and
      // end a drag on the preview that is still going.
      const oldCanvas = selectionLayer.parentNode === frameBox && frameBox.querySelector(':scope > canvas');
      if (oldCanvas) oldCanvas.replaceWith(canvas); else frameBox.replaceChildren(canvas, ...(screens ? [screens.layer] : []), guides, selectionLayer, pinsLayer);
      stage.dataset.aspect = aspect; previewError.textContent = '';
      previewNote.textContent = next.standIn ? `The 3D preview could not start here (${next.standIn}), so 3D shots show as stand-in cards of the same length; renders still draw them in 3D.` : '';
      fitFrame(); drawFrame(); scheduleSound(); updateRoutes(); drawMissing(next);
    } catch (error) { if (!disposed && generation === mountGeneration) { player = null; previewError.textContent = 'Preview unavailable: ' + error.message; } }
  }
  // The preview keeps its aspect inside whatever room the pane has; the guides sit over it, never in the video.
  function fitFrame() {
    const [w, h] = { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080] }[aspect];
    const room = stage.getBoundingClientRect();
    if (!(room.width > 0)) return;
    const phone = matchMedia('(max-width: 760px)').matches;
    const scale = Math.max(.05, Math.min((room.width - 16) / w, phone ? 300 / h : (room.height - 16) / h));
    frameBox.style.width = Math.round(w * scale) + 'px'; frameBox.style.height = Math.round(h * scale) + 'px';
    // A resized canvas element can come back blank in some compositors: draw the current frame again.
    if (player) try { player.drawFrame(Math.min(time, player.duration)); } catch { /* drawFrame reports its own errors */ }
    guides.hidden = !panes.guides;
    if (!layoutModule) return;
    const captioned = state.p.narration?.captions !== false && state.p.beats.some(b => b.spoken?.parts?.length);
    const box = (name, r, label) => { const node = el('div', { class: 'ste-guide ' + name, 'data-guide': name }, [el('span', { text: label })]);
      Object.assign(node.style, { left: r.x / w * 100 + '%', top: r.y / h * 100 + '%', width: r.w / w * 100 + '%', height: r.h / h * 100 + '%' }); return node; };
    guides.replaceChildren(box('copy', layoutModule.safeArea(aspect, captioned), 'Copy safe area'));
    if (captioned) guides.append(box('captions', layoutModule.captionBand(aspect), 'Captions'));
  }

  // -- playback -------------------------------------------------------------------------------------------------
  function setRate(next) {
    rate = next; lastFrame = 0;
    play.textContent = rate ? 'Pause' : 'Play';
    rateBadge.textContent = rate && rate !== 1 ? `${rate > 0 ? '' : '-'}${Math.abs(rate)}x` : '';
    syncSound();
    if (!rate) shotList.setPlaying(-1);
    v2?.rate();
  }
  function stop() { if (rate) setRate(0); }
  function togglePlay() {
    if (rate) return setRate(0);
    const range = M.playRange(total(), view.inPoint, view.outPoint);
    if (time >= range.end - 1 / 30 || time < range.start) time = range.start;
    return setRate(1);
  }
  function animate(now) {
    if (disposed) return;
    if (rate && player) {
      const range = M.playRange(Math.min(total(), player.duration), view.inPoint, view.outPoint);
      if (soundLeads()) {
        // The soundtrack is the clock while it plays this version at normal speed: picture follows sound, never drifts.
        let t = sound.currentTime;
        if (t >= range.end - 1e-3) { if (looping) { t = range.start; sound.currentTime = t; } else { t = range.end; setRate(0); } }
        time = t;
      } else if (lastFrame) {
        const out = M.advance(time, Math.min((now - lastFrame) / 1000, .1), rate, range, looping);
        time = out.t; if (out.stopped) setRate(0);
      }
      drawFrame();
    }
    lastFrame = now; frame = requestAnimationFrame(animate);
  }

  // -- the keyboard ---------------------------------------------------------------------------------------------
  const sheet = el('dialog', { class: 'ste-sheet', 'aria-label': 'Keyboard shortcuts' }, [el('h3', { text: 'Keyboard shortcuts' }),
    el('p', { class: 'meta', text: 'They work anywhere in the editor except while you type in a field. Ctrl is Cmd on a Mac. Enter presses a focused button.' }),
    el('dl', {}, M.SHORTCUTS.flatMap(([keys, what]) => [el('dt', {}, [el('kbd', { text: keys })]), el('dd', { text: what })])),
    el('form', { method: 'dialog' }, [el('button', { type: 'submit', class: 'btn primary', text: 'Close' })])]);
  function run(action) {
    const sum = total(), clipsNow = clipList();
    switch (action) {
      case 'play': return togglePlay();
      case 'shuttle-j': case 'shuttle-k': case 'shuttle-l': return setRate(M.shuttle(rate, action.slice(-1)));
      case 'back-1': case 'forward-1': case 'back-10': case 'forward-10':
        stop(); time = M.stepFrames(time, (action.startsWith('back') ? -1 : 1) * (action.endsWith('10') ? 10 : 1), sum); return drawFrame();
      case 'previous-edge': case 'next-edge': stop(); time = M.edgeTime(clipsNow, time, action === 'previous-edge' ? -1 : 1); return drawFrame();
      case 'start': stop(); time = 0; return drawFrame();
      case 'end': stop(); time = M.stepFrames(sum, 0, sum); return drawFrame();
      case 'mark-in': view.inPoint = time; if (Number.isFinite(view.outPoint) && view.outPoint <= time) delete view.outPoint; return refreshTimeline();
      case 'mark-out': view.outPoint = time; if (Number.isFinite(view.inPoint) && view.inPoint >= time) delete view.inPoint; return refreshTimeline();
      case 'clear-work-area': delete view.inPoint; delete view.outPoint; return refreshTimeline();
      case 'delete': return selectedKeys ? deleteKeys() : selectedClip ? deleteClip() : deleteBeat();
      case 'keyframe': return keyframeAtPlayhead();
      case 'previous-key': case 'next-key': return jumpKey(action === 'previous-key' ? -1 : 1);
      case 'copy-keys': return copyKeys();
      case 'paste-keys': return pasteKeys();
      case 'split': return splitClip();
      case 'comment': return setCommenting(!commenting);
      case 'escape': if (commenting || draftPin) { draftPin = null; return setCommenting(false); } if (selectedKeys) { selectedKeys = null; refreshTimeline(); drawInspector(); return undefined; } if (selectedClip) { selectedClip = null; drawInspector(); refreshTimeline(); drawFrame(); } return undefined;
      case 'duplicate': return duplicateBeat();
      case 'move-earlier': return move(selected, selected - 1);
      case 'move-later': return move(selected, selected + 1);
      case 'undo': return travel('undo', 'redo');
      case 'redo': return travel('redo', 'undo');
      case 'zoom-in': case 'zoom-out': view.fit = false; view.zoom = M.zoomBy(view.zoom, action === 'zoom-in' ? 1.5 : 1 / 1.5); refreshTimeline(); return timeline.keep(time);
      case 'zoom-fit': view.fit = true; refreshTimeline(); return timeline.keep(0, 0);
      case 'snap': panes.snap = !panes.snap; savePanes(); v2?.toggles(); return refreshTimeline();
      case 'ripple': panes.ripple = !panes.ripple; savePanes(); v2?.toggles(); return refreshTimeline();
      case 'guides': panes.guides = !panes.guides; savePanes(); guideToggle.setAttribute('aria-pressed', String(panes.guides)); guideToggle.classList.toggle('primary', panes.guides); v2?.toggles(); return fitFrame();
      case 'shortcuts': if (!sheet.open) sheet.showModal(); return undefined;
      case 'shot-list': if (v2) return v2.setSection(v2.section() === 'plan' ? 'tl' : 'plan'); return centreTabs.show(centreTabs.current() === 'shots' ? 'preview' : 'shots');
      default: return undefined;
    }
  }
  let spaceTaken = false;
  function onKey(event) {
    if (disposed || !shell.isConnected || event.defaultPrevented || event.isComposing) return;
    if (M.isTyping(event.target) || M.sliderKey(event) || sheet.open || document.querySelector('.confirm-panel, dialog[open]')) return;
    if (event.target && event.target !== document.body && !shell.contains(event.target)) return;
    const action = M.keyAction(event);
    if (!action) return;
    // Space plays even on a focused button (Enter still presses it), as in other video editors.
    event.preventDefault(); spaceTaken = event.key === ' ';
    try { run(action); } catch (error) { toast(error.message, 'error'); }
  }
  const onKeyUp = event => { if (spaceTaken && event.key === ' ') { event.preventDefault(); spaceTaken = false; } };
  document.addEventListener('keydown', onKey);
  document.addEventListener('keyup', onKeyUp, true);

  // -- the left pane: beats, assets, Ask Kairos ------------------------------------------------------------------
  function drawBeats() {
    list.replaceChildren();
    const starts = new Map((state.p.chapters || []).map((c, n) => [c.start, [c, n]]));
    const clipsNow = clipList();
    state.p.beats.forEach((beat, index) => {
      if (starts.has(beat.id)) { const [c, n] = starts.get(beat.id); list.append(el('h4', { class: 'studio-chapter', role: 'presentation', text: `Chapter ${n + 1}: ${c.title}` })); }
      const row = el('div', { class: 'studio-beat' + (index === selected ? ' selected' : ''), draggable: true, role: 'listitem', 'data-index': index });
      row.append(button(`${index + 1}. ${beat.kind}: ${M.beatLabel(beat)} (${seconds(clipsNow[index].seconds)})`, () => selectBeat(index, { seek: true }), { 'aria-pressed': String(index === selected), class: 'btn studio-beat-pick' }),
        el('div', { class: 'studio-actions ste-move' }, [button('Up', () => move(index, index - 1), { disabled: index === 0, 'aria-label': `Move beat ${index + 1} up` }), button('Down', () => move(index, index + 1), { disabled: index === state.p.beats.length - 1, 'aria-label': `Move beat ${index + 1} down` })]));
      row.addEventListener('dragstart', event => event.dataTransfer.setData('text/plain', String(index)));
      row.addEventListener('dragover', event => event.preventDefault());
      row.addEventListener('drop', event => { event.preventDefault(); const from = Number(event.dataTransfer.getData('text/plain')); if (Number.isInteger(from)) move(from, index); });
      row.addEventListener('keydown', event => { if (event.altKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) { event.preventDefault(); event.stopPropagation(); move(index, index + (event.key === 'ArrowUp' ? -1 : 1)); } });
      list.append(row);
    });
    v2?.beats();
  }
  // A recording of an app is offered with its host feature; a shot that already is one keeps its kind. Only a model can draw a shot.
  const kindsFor = now => KINDS.filter(k => k === now || k !== 'drawn' && (k !== 'screen' || pages.features?.studio_screen_recordings));
  const addKind = select('Kind of beat to add', kindsFor(), 'statement', () => {});
  const beatsPanel = el('div', {}, [list, el('div', { class: 'ste-add' }, [addKind, button('Add beat', () => {
    if (state.p.beats.length >= maxBeats(state.p)) throw Error(`A video can have at most ${maxBeats(state.p)} beats.`);
    changed(p => p.beats.splice(selected + 1, 0, { id: beatId(), kind: addKind.value, text: '', bars: 1, ...(addKind.value === 'scene' ? { scene: structuredClone(NEW_SCENE) } : {}), ...(addKind.value === 'stage' ? { stage: structuredClone(NEW_STAGE) } : {}), ...(addKind.value === 'voxel' ? { voxel: structuredClone(NEW_VOXEL) } : {}), ...(addKind.value === 'shot' ? { shot: structuredClone(NEW_SHOT) } : {}), ...(addKind.value === 'world' ? { world: structuredClone(NEW_WORLD) } : {}), ...(addKind.value === 'screen' ? { screen: {} } : {}) }));
    selectBeat(selected + 1);
  })]), el('p', { class: 'meta', text: 'Drag on the timeline or here to reorder. Alt + Up or Down moves a beat in this list.' })]);
  const assetsPanel = el('div', { class: 'ste-assets' });
  function drawAssets() {
    const beat = selectedClip ? null : state.p.beats[selected], pictured = ['image', 'split', 'logo'].includes(beat?.kind);
    assetsPanel.replaceChildren(el('h4', { text: 'Images' }), el('p', { class: 'meta', text: pictured ? `Choose an image for beat ${selected + 1}, or put one over the video as an overlay clip.` : 'Images in this video. Select an image, split or logo beat to use one there, or put one over the video as an overlay clip.' }));
    const grid = el('div', { class: 'ste-asset-tiles' });
    for (const asset of resources.assets) {
      const on = beat?.image === asset;
      grid.append(el('div', { class: 'ste-asset-cell' }, [el('button', { type: 'button', class: 'ste-asset' + (on ? ' selected' : ''), disabled: !pictured, 'aria-pressed': String(on), 'aria-label': `Use image ${asset.slice(7, 19)} on beat ${selected + 1}`,
        onclick: () => { changed(p => { p.beats[selected].image = asset; }); drawInspector(); drawAssets(); } }, [el('img', { src: `/api/videos/${id}/assets/${asset.slice(7)}`, alt: '' })]),
        button('Overlay', () => addClip('image', { image: asset }), { class: 'btn quiet ste-asset-add', 'aria-label': `Put image ${asset.slice(7, 19)} over the video at the playhead` })]));
    }
    if (!resources.assets.length) grid.append(el('p', { class: 'meta', text: 'No images yet. Upload one below, from the Beat panel of an image beat, or bring one from a design.' }));
    const imageUpload = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', 'aria-label': 'Upload an image' });
    imageUpload.addEventListener('change', () => upload(imageUpload, async result => { resources.assets = [...new Set([...resources.assets, result.asset])]; drawAssets(); }));
    assetsPanel.append(grid, field('Upload an image', imageUpload, '', 'PNG, JPEG, GIF or WebP. Up to 25 MB and 40 megapixels.'));
    // Sounds: the person's own files, for audio clips. Nothing is fetched from anywhere else.
    const soundUpload = el('input', { type: 'file', accept: '.wav,.mp3,.ogg,.oga,.m4a,.aac,.flac,audio/*', 'aria-label': 'Upload a sound' });
    soundUpload.addEventListener('change', () => upload(soundUpload, async result => { await loadSounds(); drawAssets(); refreshTimeline(); toast(`Added ${result.audio?.title || 'the sound'}.`); }));
    const soundList = el('ul', { class: 'ste-sounds', 'aria-label': 'Sounds in this video' });
    for (const [asset, info] of Object.entries(sounds)) soundList.append(el('li', {}, [el('span', { text: `${info.title} (${info.seconds.toFixed(1)} s)` }),
      button('Add at playhead', () => addClip('sound', { audio: asset, out: Math.round(Math.min(info.seconds, 30) * 1000) / 1000 }), { class: 'btn quiet', 'aria-label': `Add ${info.title} at the playhead` })]));
    if (!Object.keys(sounds).length) soundList.append(el('li', { class: 'meta', text: 'No sounds yet.' }));
    assetsPanel.append(el('h4', { text: 'Sounds' }), soundList, field('Upload a sound', soundUpload, '', 'Your own WAV, MP3, OGG, M4A, AAC or FLAC file, up to 50 MB; the first 3 minutes are kept. Needs FFmpeg.'));
    // Videos (step 7): the person's own files, decoded into frames once; a clip shows them over the video.
    const videoUpload = el('input', { type: 'file', accept: '.mp4,.m4v,.mov,.webm,.mkv,video/*', 'aria-label': 'Upload a video file' });
    videoUpload.addEventListener('change', () => upload(videoUpload, async result => {
      await Promise.all([loadMedia(), loadSounds()]); drawAssets(); refreshTimeline();
      const m = result.media || {};
      toast(`Added ${m.title || 'the video'} (${Number(m.seconds || 0).toFixed(1)} s${m.cut ? `, the first ${Math.round(m.seconds)} s of ${Math.round(m.source_seconds)} s` : ''}${m.audio ? ', with its sound' : ''}).`);
    }, 'Decoding the video file...'));
    const videoList = el('ul', { class: 'ste-sounds ste-videos', 'aria-label': 'Video files in this video' });
    for (const [name, info] of Object.entries(media)) videoList.append(el('li', {}, [
      el('img', { class: 'ste-video-thumb', alt: '', src: `/api/videos/${id}/assets/media/${name.slice(6)}/0.jpg` }),
      el('span', { text: `${info.title} (${info.seconds.toFixed(1)} s, ${info.width} x ${info.height}${info.audio ? ', with sound' : ''})` }),
      button('Add at playhead', () => addVideo(name, info), { class: 'btn quiet', 'aria-label': `Add ${info.title} at the playhead` })]));
    if (!Object.keys(media).length) videoList.append(el('li', { class: 'meta', text: 'No video files yet.' }));
    assetsPanel.append(el('h4', { text: 'Videos' }), videoList, field('Upload a video', videoUpload, '', 'Your own MP4, MOV, M4V, WebM or MKV file, up to 200 MB; the first 60 seconds are kept, ' + (pages.features?.studio_smooth_film ? 'at the file\'s own rate up to 60 frames a second and at most 1920 pixels on the long side while there is room. ' : 'at 30 frames a second and at most 1280 pixels on the long side. ') + 'Its sound comes along as a sound. Needs FFmpeg; nothing is fetched.'));
    if (v2) V.shotWords(assetsPanel);
  }
  // A video clip at the playhead, and its sound on an audio track at the same time (one undo step).
  function addVideo(name, info) {
    const group = 'add-video-' + Date.now();
    const clipId = addClipWith('video', M.videoClip(state.p, time, name, info), group);
    const found = M.findClip(state.p, clipId);
    if (info.audio && sounds[info.audio] && found) addClipWith('sound', M.newClip(state.p, 'sound', found.clip.start, { audio: info.audio, out: M.clipLength(found.clip) }), group, found.clip.start);
    selectClip(clipId);
  }
  async function upload(input, then, busy = '') {
    if (!input.files[0]) return;
    const form = new FormData(); form.append('file', input.files[0]); input.disabled = true;
    if (busy) toast(busy);
    try { await then(await api(endpoint + '/assets', { method: 'POST', headers: {}, body: form })); }
    catch (error) { toast(error.message, 'error'); } finally { input.disabled = false; input.value = ''; }
  }
  // A picture or a video of the app that the person has: a picture is the shot; a video covers it, over a plain shot of the same length.
  function screenFile(input) {
    const index = selected;
    return upload(input, async result => {
      selected = index;
      if (result.asset) { resources.assets = [...new Set([...resources.assets, result.asset])]; setKind('image'); changed(p => { p.beats[index].image = result.asset; }); drawInspector(); return; }
      await Promise.all([loadMedia(), loadSounds()]);
      const name = result.media.media, info = media[name];
      setKind('statement');
      const start = clipList()[index].start, made = { ...M.videoClip(state.p, start, name, info), box: { x: 0, y: 0, w: 1, h: 1 } };
      changed(p => { const b = p.beats[index]; b.bars = Math.max(.5, Math.min(8, Math.round(M.clipLength(made) * (p.bpm || 120) / 240 * 2) / 2)); });
      selectClip(addClipWith('video', made, 'screen-file-' + Date.now(), start));
    }, 'Reading the file...');
  }
  async function loadSounds() { try { sounds = (await api(endpoint + '/audio')).sounds || {}; } catch { sounds = {}; } }
  // Ask Kairos (step 4): the request with the selection, comments pinned on the preview, the dry run for big changes,
  // each run's changes in plain words with its own undo, and the person's changes since Kairos's last turn.
  const askMascot = createMascot({ state: 'idle', size: 56 });
  const askConnection = el('p', { class: 'meta' });
  const askSelection = el('p', { class: 'ste-ask-selection', 'aria-live': 'polite' });
  const askStatus = el('p', { class: 'meta ste-ask-status', role: 'status', 'aria-live': 'polite' });
  const commentList = el('ol', { class: 'ste-comments', 'aria-label': 'Comments on the preview' });
  const pendingHost = el('div', { class: 'ste-pending' });
  const runsHost = el('div', { class: 'ste-runs' });
  const sinceHost = el('details', { class: 'disclosure-panel ste-since' });
  const commentToggle = button('Comment on the preview', () => setCommenting(!commenting), { 'aria-pressed': 'false', title: 'Comment mode (C): click the preview to pin a comment' });
  const sendComments = button('Send comments to Kairos', () => askKairos({ commentsOnly: true }));
  const askButton = button('Ask Kairos', () => askKairos(), { class: 'btn primary', title: 'Ask Kairos to change the video' });
  const askPanel = el('div', { class: 'ste-ask' }, [el('div', { class: 'ste-ask-head' }, [askMascot, el('div', {}, [
      el('p', { class: 'meta', text: 'Kairos changes this video with the same tools it uses in chat. More than a few changes wait for your OK, and you can undo each request on its own.' }), askConnection])]),
    askSelection, field('Describe a change', ask, '', 'Kairos sees the whole timeline, your selection, your comments and what you changed since its last turn.'),
    el('div', { class: 'studio-actions' }, [askButton, button('Open in chat', () => openChat(), { class: 'btn quiet', title: 'Open a chat about this video with your words as a draft' })]), askStatus,
    pendingHost,
    el('section', { class: 'ste-group', 'aria-label': 'Comments' }, [el('h4', { text: 'Comments' }), commentList, el('div', { class: 'studio-actions' }, [commentToggle, sendComments])]),
    sinceHost, el('section', { class: 'ste-group', 'aria-label': "Kairos's changes" }, [el('h4', { text: "Kairos's changes" }), runsHost])]);
  async function openChat() {
    if (!await save()) throw Error(refusedWhy() || 'Fix the highlighted fields before asking Kairos.');
    const result = await write(`${BASE}/chat`, { video_id: id });
    go('chat', { sessionId: result.session_id, mobileDraft: `For [Video: ${state.p.title}](/videos/${id}): ${ask.value.trim() || 'Help me with this video.'}`, mobileConversation: true });
  }
  async function loadReview() { try { review = await api(endpoint + '/review'); } catch { /* the panel keeps what it had */ } }
  // What is on screen at a point (shares of the frame) at the playhead: the beat or clip text, a character, a picture.
  function underPoint(fx, fy) {
    if (!player?.layout) return [];
    const { width: w, height: h } = player.info || {}, px = fx * (w || 1920), py = fy * (h || 1080), out = [];
    let elements = [];
    try { elements = player.layout(Math.min(time, player.duration)); } catch { return []; }
    for (const box of elements) {
      if (px < box.x || py < box.y || px > box.x + box.w || py > box.y + box.h) continue;
      if (box.clip) out.push(`clip ${box.clip} (${box.overlay}${box.text ? ` "${box.text}"` : ''})`);
      else if (box.kind === 'text') out.push(`${box.role === 'caption' ? 'caption' : 'text'} "${String(box.text).slice(0, 60)}" (beat ${box.beat})`);
      else if (box.kind === 'character') out.push(`a character (beat ${box.beat})`);
      else if (box.kind === 'image') out.push(`a picture (beat ${box.beat || '?'})`);
    }
    return [...new Set(out)].slice(0, 4);
  }
  function selectionPayload(ids = null) {
    const out = { time: Math.round(time * 1000) / 1000 };
    if (ids) out.beats = ids; else if (selectedClip) out.clips = [selectedClip]; else if (state.p.beats[selected]) out.beats = [state.p.beats[selected].id];
    if (Number.isFinite(view.inPoint) || Number.isFinite(view.outPoint)) out.region = { start: Number.isFinite(view.inPoint) ? view.inPoint : 0, end: Number.isFinite(view.outPoint) ? view.outPoint : total() };
    const under = underPoint(.5, .5); if (under.length) out.under = under;
    return out;
  }
  function drawAskSelection() {
    const found = selectedClip && M.findClip(state.p, selectedClip), beat = state.p.beats[selected];
    const what = found ? `clip ${found.clip.id} (${found.clip.kind}: ${M.clipLabel(found.clip, sounds)}) on ${found.track.name}` : beat ? `beat ${selected + 1} (${beat.kind}: ${M.beatLabel(beat)})` : 'nothing';
    const region = Number.isFinite(view.inPoint) || Number.isFinite(view.outPoint) ? `, the work area ${M.timecode(Number.isFinite(view.inPoint) ? view.inPoint : 0)} to ${M.timecode(Number.isFinite(view.outPoint) ? view.outPoint : total())}` : '';
    askSelection.textContent = `Kairos looks at ${what}${region}, with the playhead at ${M.timecode(time)}.`;
  }
  function openComments() { return review.comments.filter(c => c.status === 'open'); }
  function drawComments() {
    commentList.replaceChildren();
    review.comments.forEach((c, i) => {
      if (c.status !== 'open') return;
      const include = el('input', { type: 'checkbox', checked: c.include !== false, 'aria-label': `Send comment ${i + 1} to Kairos` });
      include.addEventListener('change', () => { c.include = include.checked; drawComments(); });
      commentList.append(el('li', { class: 'ste-comment', 'data-comment': c.id }, [include,
        el('button', { type: 'button', class: 'ste-comment-go', text: `${i + 1}. ${M.timecode(c.t)}`, 'aria-label': `Go to comment ${i + 1} at ${M.timecode(c.t)}`, onclick: () => focusComment(c.id) }),
        el('span', { class: 'ste-comment-text', text: c.text }),
        button('Resolve', async () => { await api(`${endpoint}/comments/${c.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'resolved' }) }); await afterReview(); }, { class: 'btn quiet', 'aria-label': `Resolve comment ${i + 1}` }),
        button('Delete', async () => { await api(`${endpoint}/comments/${c.id}`, { method: 'DELETE' }); await afterReview(); }, { class: 'btn quiet', 'aria-label': `Delete comment ${i + 1}` })]));
    });
    const count = openComments().filter(c => c.include !== false).length;
    if (!openComments().length) commentList.append(el('li', { class: 'meta', text: 'No comments. Turn on comment mode (C) and click the preview to pin one at that moment.' }));
    sendComments.textContent = count ? `Send ${count} ${count === 1 ? 'comment' : 'comments'} to Kairos` : 'Send comments to Kairos';
    sendComments.disabled = !count || asking;
  }
  const RUN_STATUS = { applied: 'Applied', pending: 'Waiting for your OK', undone: 'Undone', discarded: 'Discarded', failed: 'Not applied', answered: 'No changes' };
  function changeList(changes) { return el('ul', { class: 'ste-change-list' }, (changes || []).map(c => el('li', { 'data-change': c.change, text: c.words }))); }
  function drawRuns() {
    pendingHost.replaceChildren(); runsHost.replaceChildren();
    for (const run of review.runs) {
      const card = el('article', { class: 'ste-run', 'data-run': run.id, 'data-status': run.status }, [
        el('div', { class: 'ste-run-head' }, [el('strong', { text: run.request || 'Comments on the preview' }), el('span', { class: 'ste-run-status', text: RUN_STATUS[run.status] || run.status })]),
        ...(run.reply ? [el('p', { class: 'ste-run-reply', text: run.reply })] : []), ...(run.error ? [el('p', { class: 'studio-error', text: run.error })] : [])]);
      if (run.changes?.length) card.append(el('details', { open: run.status === 'pending' }, [el('summary', { text: `${run.changes.length} ${run.changes.length === 1 ? 'change' : 'changes'}` }), changeList(run.changes)]));
      if (run.conflicts?.length) card.append(el('p', { class: 'meta', text: 'Left as you changed them: ' + run.conflicts.join(' ') }));
      if (run.status === 'pending') {
        card.append(el('p', { class: 'meta', text: `This changes more than ${review.dry_run_over} things, so it waits for you. Nothing is saved yet.` }),
          el('div', { class: 'studio-actions' }, [button('Apply these changes', () => runAction(run.id, 'apply'), { class: 'btn primary' }), button('Discard', () => runAction(run.id, 'discard'), { class: 'btn quiet' }),
            // 2.4.0 Compare cuts (studio_compare): the saved cut beside this one, before choosing.
            ...(pages.features?.studio_compare && pages.compare ? [button('Compare cuts', async () => { if (await save()) pages.compare(run.id, aspect); }, { 'aria-label': `Compare cuts: ${run.request || 'comments'}` })] : [])]));
        pendingHost.append(card);
        continue;
      }
      if (run.status === 'applied') card.append(el('div', { class: 'studio-actions' }, [button("Undo Kairos's change", () => runAction(run.id, 'undo'), { 'aria-label': `Undo Kairos's change: ${run.request || 'comments'}` })]));
      runsHost.append(card);
    }
    if (!runsHost.children.length) runsHost.append(el('p', { class: 'meta', text: 'Nothing yet. What Kairos changes shows here, each with its own undo.' }));
    const since = review.since?.changes || [];
    sinceHost.replaceChildren(el('summary', { text: since.length ? `Your changes since Kairos's last turn (${since.length})` : "Your changes since Kairos's last turn" }),
      since.length ? changeList(since) : el('p', { class: 'meta', text: review.since?.since ? 'None. Kairos sees the video as it left it.' : 'Kairos has not changed this video from here yet.' }));
    askConnection.textContent = review.connection ? `Uses your model connection: ${review.connection}.` : 'Add a model connection in Settings > Models and voice > Models and connections to ask Kairos here.';
    v2?.model(review.connection || 'No model connected'); v2?.runs();
  }
  async function afterReview() { await loadReview(); if (disposed) return; drawComments(); drawRuns(); drawPins(true); refreshTimeline(); }
  // The video another device or window saved, on the screen in place of the refused edit.
  function showLoaded() {
    selected = Math.min(selected, state.p.beats.length - 1); lastGroup = '';
    if (selectedClip && !M.findClip(state.p, selectedClip)) selectedClip = null;
    drawBeats(); drawShots(); drawInspector(); drawProject(); remount();
  }
  // The video was changed on the server: load the new version. The editor's own Undo steps back over it only when this
  // page's own action (`own`) made that one version (M.stepsAfter).
  async function takeProject(project, own = false) {
    if (!project) { clearSharedReads(); project = await api(endpoint); }
    if (state.dirty && project.version === state.p.version) return;   // nothing new, and an edit still waits for its save
    const steps = M.stepsAfter(state, project, own);
    if (state.dirty && !steps.undo.length) toast("This video changed since you opened it. Your last change wasn't saved; make the change again.", 'error');
    if (state.dirty) { if (steps.undo.length) { state.error = ''; errors = {}; } else replaced(project); }
    Object.assign(state, steps); state.p = project; state.dirty = false; lastGroup = '';
    selected = Math.min(selected, state.p.beats.length - 1);
    if (selectedClip && !M.findClip(state.p, selectedClip)) selectedClip = null;
    drawBeats(); drawInspector(); drawProject(); timing(); renderErrors(); remount(); loadClock();
  }
  async function runAction(runId, action) {
    // An edit of the last half second is not saved yet: Apply and Undo load the video as the server has it.
    if (action !== 'discard' && !await save()) throw Error(state.error || refusedWhy() || 'Fix the highlighted fields first.');
    const before = planBefore(state.p.beats), out = await write(`${endpoint}/agent/runs/${runId}/${action}`, {});
    if (out.project) await takeProject(out.project, true);
    if (action === 'apply') offers?.turned(runId, before);
    if (action === 'undo') askStatus.textContent = out.run.conflicts?.length ? "Undone, except what you changed again since." : "Kairos's change is undone.";
    if (action === 'apply') askStatus.textContent = `Applied ${out.run.changes.length} changes.`;
    await afterReview();
  }
  // `words`: a request of the editor's own (Fix and record, Vary them) for the chosen shot or `ids`, without what is typed and pinned.
  async function askKairos({ commentsOnly = false, words = '', ids = null } = {}) {
    const request = words || (commentsOnly ? '' : ask.value.trim()), picked = words ? [] : openComments().filter(c => c.include !== false).map(c => c.id);
    if (!request && !picked.length) { ask.focus(); throw Error('Describe a change, or pin a comment on the preview first.'); }
    if (!await save()) throw Error(refusedWhy() || 'Fix the highlighted fields before asking Kairos.');
    asking = true; askButton.disabled = true; sendComments.disabled = true; askMascot.setAttribute('state', 'thinking');
    askStatus.textContent = 'Kairos is working on it...';
    // The scope (studio_scoped_edits) and the run's own id (studio_cancel) come from the 2.4.0 shell's prompt bar.
    const scope = words && pages.features?.studio_scoped_edits ? 'shot' : v2?.scope() || null, runId = v2 && pages.features?.studio_cancel ? M.newRunId() : null;
    askRunId = runId; v2?.runs();
    const before = planBefore(state.p.beats);
    try {
      const pick = modelPick && modelChoices.some(c => c.id === modelPick.endpoint_id) ? modelPick : null;
      const run = await write(`${endpoint}/agent/ask`, { request, selection: selectionPayload(ids), comments: picked,
        ...(scope ? { scope } : {}), ...(runId ? { run_id: runId } : {}),
        ...(pick ? { endpoint_id: pick.endpoint_id, ...(pick.model ? { model_id: pick.model } : {}), ...(pick.effort ? { effort: pick.effort } : {}) } : {}) });
      if (run.status === 'cancelled') askStatus.textContent = 'Cancelled. Nothing was changed.';
      else if (run.status === 'applied') { await takeProject(null, true); if (!words || ids) offers?.turned(run.id, before); askStatus.textContent = `Done: ${run.changes.length} ${run.changes.length === 1 ? 'change' : 'changes'}. ${run.reply}`; if (!commentsOnly && !words) ask.value = ''; }
      else if (run.status === 'pending') askStatus.textContent = `Kairos proposes ${run.changes.length} changes. Look them over, then apply or discard them.`;
      else if (run.status === 'failed') askStatus.textContent = 'Kairos could not make that change: ' + (run.error || run.reply);
      else askStatus.textContent = run.reply || 'Kairos made no changes.';
      return run;
    } catch (error) { askStatus.textContent = error.message; throw error; }
    finally { asking = false; askRunId = null; askButton.disabled = false; askMascot.setAttribute('state', 'idle'); await afterReview(); }
  }
  // Comment pins on the preview: comment mode, a click pins one at that place and moment.
  function setCommenting(on) {
    commenting = on; draftPin = on ? draftPin : null;
    commentToggle.setAttribute('aria-pressed', String(on)); commentToggle.classList.toggle('primary', on);
    stage.classList.toggle('commenting', on); drawPins(true);
    if (on) { leftTabs.show('ask'); stop(); }
  }
  let pinsKey = '';
  function drawPins(force = false) {
    const visible = review.comments.filter(c => c.status === 'open' && M.pinVisible(c, time));
    const key = visible.map(c => c.id).join(',') + '|' + (draftPin ? `${draftPin.x},${draftPin.y}` : '') + '|' + review.comments.length;
    if (!force && key === pinsKey) return;
    pinsKey = key; pinsLayer.replaceChildren();
    for (const c of visible) {
      const number = review.comments.indexOf(c) + 1;
      const pin = el('button', { type: 'button', class: 'ste-pin', 'data-pin': c.id, text: String(number), 'aria-label': `Comment ${number}: ${c.text}`, title: c.text, onclick: event => { event.stopPropagation(); focusComment(c.id); } });
      Object.assign(pin.style, { left: c.x * 100 + '%', top: c.y * 100 + '%' }); pinsLayer.append(pin);
    }
    if (draftPin) {
      const text = el('textarea', { rows: 2, maxlength: 500, 'aria-label': 'Comment for Kairos', placeholder: 'What should change here?' });
      const form = el('form', { class: 'ste-pin-form' }, [text, el('div', { class: 'studio-actions' }, [el('button', { type: 'submit', class: 'btn primary', text: 'Pin comment' }),
        el('button', { type: 'button', class: 'btn quiet', text: 'Cancel', onclick: () => { draftPin = null; drawPins(true); } })])]);
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (!text.value.trim()) { text.focus(); return; }
        try {
          await write(`${endpoint}/comments`, { t: Math.round(time * 1000) / 1000, x: draftPin.x, y: draftPin.y, text: text.value.trim(), under: underPoint(draftPin.x, draftPin.y).join('; ').slice(0, 200) });
          draftPin = null; await afterReview(); askStatus.textContent = 'Comment pinned. Pin more, then send them to Kairos together.';
        } catch (error) { toast(error.message, 'error'); }
      });
      const mark = el('span', { class: 'ste-pin draft', 'aria-hidden': 'true', text: '+' });
      Object.assign(mark.style, { left: draftPin.x * 100 + '%', top: draftPin.y * 100 + '%' });
      Object.assign(form.style, { left: Math.min(draftPin.x * 100, 60) + '%', top: Math.min(draftPin.y * 100 + 4, 70) + '%' });
      pinsLayer.append(mark, form); setTimeout(() => text.focus(), 0);
    }
  }
  pinsLayer.addEventListener('click', event => {
    if (!commenting || event.target !== pinsLayer) return;
    const r = pinsLayer.getBoundingClientRect();
    draftPin = { x: Math.round(Math.min(1, Math.max(0, (event.clientX - r.left) / r.width)) * 10000) / 10000, y: Math.round(Math.min(1, Math.max(0, (event.clientY - r.top) / r.height)) * 10000) / 10000 };
    drawPins(true);
  });
  function focusComment(commentId) {
    const c = review.comments.find(x => x.id === commentId);
    if (!c) return;
    stop(); time = Math.min(c.t, total()); leftTabs.show('ask'); drawFrame(); timeline.revealTime(c.t);
    commentList.querySelector(`[data-comment="${commentId}"] .ste-comment-go`)?.focus();
  }
  const leftTabs = tabs('Beats and assets', [['beats', 'Beats', beatsPanel], ['assets', 'Assets', assetsPanel], ['ask', 'Ask Kairos', askPanel]],
    key => { panes.leftTab = key; savePanes(); if (key === 'assets') drawAssets(); if (key === 'ask') { drawAskSelection(); drawComments(); drawRuns(); } });

  // -- the shot list (Studio Film and Video Upgrade plan, S7) -------------------------------------------------------
  // One card per shot (studioShotList.js): its thumbnail, timing, camera and hand-off. A card opens the Beat form;
  // Regenerate redraws its thumbnail and makes the shot's own short workprint (core/video_shots.py).
  const shotList = createShotList({
    open: index => {
      selectBeat(index, { seek: true }); rightTabs.show('beat');
      if (matchMedia('(max-width: 760px)').matches) shell.querySelector('.ste-right')?.scrollIntoView({ block: 'start' });
    },
    move: (from, to) => move(from, to),
    regenerate: index => guarded(() => regenerateShot(index)),
    thumbnail: (beat, a) => thumbnail(beat, a),
  });
  const shotsPanel = el('div', { class: 'ste-shots' }, [shotList.node]);
  let shotsTimer = 0;
  function drawShots(now = false) {
    if (centreTabs?.current() !== 'shots') return;
    clearTimeout(shotsTimer);
    if (!now) { shotsTimer = setTimeout(() => { if (!disposed) drawShots(true); }, 150); return; }
    const jobsBy = {};
    for (const j of jobs) if (j.kind === 'shot' && j.aspect === aspect) jobsBy[j.beat] = j;
    const r = routes[aspect];
    shotList.draw({ p: state.p, clips: clipList(), selected: selectedClip ? -1 : selected, aspect, segments: shotSegments, jobs: jobsBy, open: shotOpen,
      routeLine: r ? `Regenerate makes a shot's own video as a workprint with its sound. ${SL.routeWords(r, 'workprint', tierNow())}` : '',
      note: state.dirty ? 'Unsaved changes: a shot\'s own video is made from the saved version.' : '' });
  }
  // A shot's thumbnail: that beat alone, in the video's look, drawn by the same engine as the preview and the render.
  async function thumbnail(beat, a, part = 0) {
    const canvas = el('canvas');
    const one = { ...clone(state.p), beats: [clone(beat)], media: mediaFrames() };
    delete one.tracks; delete one.chapters;
    const shot = await preview(canvas, one, a);
    try {
      const t = Math.min(part ? shot.duration * part : SL.thumbTime(shot.duration), Math.max(0, shot.duration - 1 / 30));
      if (shot.drawWhenReady) await shot.drawWhenReady(t); else shot.drawFrame(t);
      const [w, h] = { '16:9': [384, 216], '9:16': [216, 384], '1:1': [300, 300] }[a];
      const small = el('canvas', { width: w, height: h });
      small.getContext('2d').drawImage(canvas, 0, 0, w, h);
      return small.toDataURL('image/jpeg', .82);
    } finally { shot.dispose?.(); }
  }
  async function regenerateShot(index) {
    const beat = state.p.beats[index];
    if (!beat) return;
    shotList.forget(SL.thumbKey(state.p, beat, aspect));
    jobs = jobs.filter(j => !(j.kind === 'shot' && j.beat === beat.id && !j.id));
    drawShots(true);
    if (!await save()) throw Error(refusedWhy() || 'Fix the highlighted fields before making the shot again.');
    try {
      const job = await write(`${endpoint}/shots/${encodeURIComponent(beat.id)}/render`, { aspect });
      const at = jobs.findIndex(j => j.id === job.id); if (at >= 0) jobs[at] = job; else jobs.push(job);
      rememberJobs(id, jobs);
    } catch (error) {
      jobs.push({ id: '', kind: 'shot', beat: beat.id, aspect, status: `failed: ${error.message}`, error: `${error.message} The thumbnail was redrawn.` });
    }
    drawShots(true);
  }
  async function loadSegments() {
    try { const out = await api(`${endpoint}/shots?aspect=${encodeURIComponent(aspect)}`, { toast: false }); if (!disposed) { shotSegments = out.shots || {}; drawShots(); } }
    catch { /* the cards say there is no video of the shot yet */ }
  }

  // -- the route a workprint and a master take on this computer (the plan's every-machine rule) ----------------------
  const routes = {};
  async function loadRoute(a) {
    try { routes[a] = await api(`${endpoint}/render-route?aspect=${encodeURIComponent(a)}`, { toast: false }); } catch { delete routes[a]; }
    if (!disposed) updateRoutes();
  }
  // The quality tier the live preview's player measured on this computer (film3d.js, world3d.js), when it draws 3D.
  function tierNow() {
    if (!player) return null;
    if (player.standIn) return { standIn: true };
    let info = null;
    try { info = player.filmInfo?.() || player.stageInfo?.(); } catch { /* no 3D renderer */ }
    return info?.tier ? { tier: info.tier } : null;
  }
  function routeText(mode, a) {
    const r = routes[a];
    if (!r) return 'Finding the route on this computer...';
    const extra = [];
    if (r.blender.stage_shots && r.blender.installed && !r.blender.picked) extra.push(`Blender ${r.blender.version || ''} is installed: pick it in Project > 3D for the master's stage shots.`.replace('  ', ' '));
    if (r.blender.stage_shots && !r.blender.installed && mode === 'master') extra.push('Blender is not installed, so three.js draws the stage shots.');
    return [SL.routeWords(r, mode, tierNow()), ...(r.notes || []), ...extra].join(' ');
  }
  function updateRoutes() {
    for (const node of shell.querySelectorAll('[data-route-mode]')) node.textContent = routeText(node.dataset.routeMode, node.dataset.routeAspect);
    const line = shotsPanel.querySelector('[data-shots-route]'), r = routes[aspect];
    if (line && r) line.textContent = `Regenerate makes a shot's own video as a workprint with its sound. ${SL.routeWords(r, 'workprint', tierNow())}`;
  }

  // -- the preview's sound: the real soundtrack of the saved version, in sync with picture ---------------------------
  const sound = el('audio', { class: 'ste-sound', preload: 'auto', 'aria-hidden': 'true' });
  const soundNote = el('span', { class: 'meta ste-sound-note', role: 'status' });
  const soundToggle = el('button', { type: 'button', class: 'btn ste-sound-toggle', text: 'Sound', 'aria-pressed': String(soundOn), title: 'Play the soundtrack with the preview',
    'aria-label': 'Play the soundtrack with the preview', onclick: () => { soundOn = view.sound = !soundOn; soundToggle.setAttribute('aria-pressed', String(soundOn)); soundToggle.classList.toggle('primary', soundOn); syncSound(); } });
  soundToggle.classList.toggle('primary', soundOn);
  function scheduleSound() { clearTimeout(soundTimer); soundTimer = setTimeout(loadSound, 600); }
  async function loadSound() {
    if (disposed) return;
    if (state.dirty || state.saving) return scheduleSound();
    try {
      // A soloed sound clip (studio_audio_edit) plays alone here; a render never solos.
      const solo = !!pages.features?.studio_audio_edit && (state.p.tracks || []).some(t => t.kind === 'audio' && (t.clips || []).some(c => c.solo));
      const info = await api(`${endpoint}/preview-sound${solo ? '?solo=true' : ''}`, { toast: false });
      if (disposed) return;
      const fresh = info.key !== soundInfo?.key;
      soundInfo = info;
      if (fresh) {
        sound.src = info.url; sound.dataset.soundKey = info.key;
        sound.addEventListener('loadedmetadata', () => syncSound(), { once: true });
      }
      soundNote.textContent = !!pages.features?.studio_audio_edit && (state.p.tracks || []).some(t => t.kind === 'audio' && (t.clips || []).some(c => c.solo)) ? 'Solo is on: only soloed sounds play here. A render never solos.' : info.missing?.length ? `${info.missing.length} ${info.missing.length === 1 ? 'line is' : 'lines are'} not spoken yet, so silent here (Project > Captions > Narrate).` : '';
    } catch (error) { soundNote.textContent = 'No sound in the preview: ' + error.message.replace(/^\d{3}: /, ''); }
  }
  // Sound follows the playhead: it plays at the preview's rate (forwards only) and is moved when it drifts.
  function syncSound() {
    const want = soundOn && rate > 0 && !!soundInfo && sound.readyState >= 1;
    if (!want) { if (!sound.paused) sound.pause(); return; }
    if (sound.playbackRate !== Math.min(rate, 4)) sound.playbackRate = Math.min(rate, 4);
    const end = Number.isFinite(sound.duration) ? sound.duration : Infinity;
    if (time >= end - .02) { if (!sound.paused) sound.pause(); return; }
    if (Math.abs(sound.currentTime - time) > .12) sound.currentTime = time;
    if (sound.paused) sound.play().catch(() => {});
  }
  // While the sound plays this saved version at normal speed it is the clock (see animate).
  function soundLeads() {
    return soundOn && rate === 1 && !!soundInfo && soundInfo.version === state.p.version && !state.dirty && !sound.paused && !sound.seeking
      && sound.readyState >= 3 && Math.abs(sound.currentTime - time) < .25;
  }
  // After a save: the sound, the shot videos and the route follow the saved version.
  // Row 31 (studio_clock): the one clock, read from the host: frames are half-open ranges, shared by the cursor, the shot
  // list, the inspector and playback. Only trusted while the saved version is the one on screen.
  async function loadClock() {
    if (!v2 || !pages.features?.studio_clock) return;
    try { const got = await api(`${endpoint}/clock`, { toast: false }); if (!disposed) { clockInfo = got; v2.clock(); drawFrame(); } } catch { clockInfo = null; }
  }
  const clockNow = () => clockInfo && !state.dirty && !state.saving && clockInfo.version === state.p.version ? clockInfo : null;
  function afterSave() {
    if (drawnKey() !== drawnShown) remount();
    loadClock(); scheduleSound(); v2?.saved();
    if (centreTabs?.current() === 'shots') { loadSegments(); drawShots(); }
    loadRoute(aspect);
  }

  // -- the right pane: the selected beat, the project, renders, history -------------------------------------------
  const group = (title, children, extra = {}) => el('section', { class: 'ste-group', ...extra }, [el('h4', { text: title }), ...children]);
  const sceneHelpers = { field, select, change: (mutate, g) => changed(mutate, true, g), redraw: () => drawInspector() };
  // A scene needs its scene; another kind must not keep one.
  function setKind(v) {
    changed(p => {
      const b = p.beats[selected]; b.kind = v;
      if (v === 'scene') b.scene ||= structuredClone(NEW_SCENE); else delete b.scene;
      if (v === 'stage') b.stage ||= structuredClone(NEW_STAGE); else delete b.stage;
      if (v === 'voxel') b.voxel ||= structuredClone(NEW_VOXEL); else delete b.voxel;
      if (v === 'world') b.world ||= structuredClone(NEW_WORLD); else delete b.world;
      if (v === 'shot') b.shot ||= structuredClone(NEW_SHOT); else delete b.shot;
      if (v === 'screen') b.screen ||= {}; else delete b.screen;
      if (v !== 'drawn') delete b.drawn;
      // A story beat's sounds live in story.sfx, so it cannot keep a sound design (core/video_sound.py).
      if (v === 'story') { b.story ||= structuredClone(NEW_STORY); delete b.sound; } else for (const k of ['story', 'speaker', 'flashback', 'gap', 'hold']) delete b[k];
    }); drawInspector(); drawProject();
  }
  function drawInspector() {
    inspector.replaceChildren();
    drawAskSelection();
    const beatTab = rightTabs?.list.querySelector('[data-tab=beat]');
    const found = selectedClip && M.findClip(state.p, selectedClip);
    if (beatTab) beatTab.textContent = found ? 'Clip' : 'Beat';
    if (found) {
      const trackIndex = state.p.tracks.indexOf(found.track);
      inspector.append(clipForm({ p: state.p, trackIndex, clipIndex: found.index, images: resources.assets, sounds, media, time, helpers: sceneHelpers,
        selectedKeys: selectedKeys?.clip === found.clip.id ? selectedKeys.owns : [],
        actions: { split: () => run('split'), remove: ripple => deleteClip(ripple), keyAll: () => run('keyframe'), jump: direction => jumpKey(direction),
          seek: t => { stop(); time = t; drawFrame(); timeline.revealTime(t); drawInspector(); },
          redraw: () => { drawInspector(); refreshTimeline(); drawFrame(); }, moveTo: trackId => {
          const target = state.p.tracks.find(t => t.id === trackId);
          if (!target || target === found.track) return;
          if (target.locked) { toast(`${target.name} is locked.`, 'error'); drawInspector(); return; }
          if (!M.fits(target, found.clip.start, M.clipLength(found.clip), found.clip.id)) { toast(`It would overlap a clip on ${target.name}.`, 'error'); drawInspector(); return; }
          moveClip(found.clip.id, trackId, found.clip.start);
        } } }));
      // Row 36 (studio_audio_edit): solo, a fade linked to a shot, snap to a word and the short-source prompt.
      if (v2 && pages.features?.studio_audio_edit && found.clip.kind === 'sound') {
        const clipId = found.clip.id;
        inspector.append(G.soundEdit({ read: path => api(path, { toast: false }), post: (path, body) => write(path, body), endpoint, clip: found.clip, shots: state.p.beats, sounds,
          set: mutate => { changed(p => { const f = M.findClip(p, clipId); if (f) mutate(f.clip); }, true, `clip.${clipId}.sound-edit`); drawInspector(); },
          reload: async () => { await takeProject(null, true); }, baseVersion: () => state.p.version, report: error => toast(error.message, 'error') }));
      }
      renderErrors(); drawSelection();
      if (leftTabs.current() === 'assets') drawAssets();
      v2?.inspector();
      return;
    }
    const beat = state.p.beats[selected], path = `beats[${selected}]`, c = clipList()[selected];
    const setBeat = (key, value) => {
      const b0 = state.p.beats[selected], toggles = key === 'say' && b0.kind === 'story' && !!b0.say !== !!value;
      changed(p => {
        const b = p.beats[selected];
        if ((key === 'image' || key === 'say') && !value) delete b[key]; else b[key] = value;
        // A story shot with a line has a speaker and a gap; without one it holds. Clearing the line keeps its speaker
        // for this session, so typing a line again gives it back.
        if (toggles && !value) { if (b.speaker) storySpeakers.set(b.id, b.speaker); delete b.speaker; delete b.gap; b.hold ??= 1.2; }
        if (toggles && value) {
          delete b.hold;
          b.speaker ||= storySpeakers.get(b.id) || (b.story?.cast || []).map(m => m.character).find(id => forms[id] === 'block') || (p.cast || []).map(c => c.character).find(id => forms[id] === 'block');
          if (!b.speaker) delete b.speaker;
        }
      }, true, path + '.' + key);
      if (toggles) {
        // Redraw the story form (speaker or hold) and give the line's field its focus back.
        drawInspector();
        const line = inspector.querySelector('[aria-label="Narration (the line spoken over this beat)"]');
        if (line) { line.focus(); line.setSelectionRange(line.value.length, line.value.length); }
      }
    };
    const textField = (label, key, limit, multiline = false) => {
      const input = el(multiline ? 'textarea' : 'input', { value: beat[key] ?? '', 'aria-label': label, maxlength: limit, ...(multiline ? { rows: 2 } : {}) });
      input.value = beat[key] ?? '';
      const node = field(label, input, path + '.' + key, `${String(beat[key] ?? '').length}/${limit} characters`);
      input.addEventListener('input', () => { setBeat(key, input.value); node.querySelector('.meta').textContent = `${input.value.length}/${limit} characters`; });
      return node;
    };
    // Show only the fields this kind of beat draws (static/motion/layout.js); the rest stay hidden, not cleared,
    // so switching kinds back keeps what was typed.
    const kind = beat.kind, pictured = ['image', 'split', 'logo'].includes(kind);
    const only = (node, shown) => { node.hidden = !shown; return node; };
    inspector.append(el('div', { class: 'ste-inspector-head' }, [el('h3', { text: `Beat ${selected + 1} of ${state.p.beats.length}` }),
      el('p', { class: 'meta', text: `${M.timecode(c.start)} to ${M.timecode(c.end)}, ${seconds(c.seconds)}${c.narrated ? ', length set by its narration' : ''}` })]));
    const items = el('textarea', { rows: 4, 'aria-label': 'List items, one per line', value: (beat.items || []).join('\n') });
    items.value = (beat.items || []).join('\n');
    const itemField = field('List items, one per line', items, path + '.items', `${(beat.items || []).length}/5 items; 60 characters each`);
    items.addEventListener('input', () => { const lines = items.value ? items.value.split('\n') : []; setBeat('items', lines); itemField.querySelector('.meta').textContent = `${lines.length}/5 items; ${lines.map(s => s.length + '/60').join(', ')} characters`; });
    inspector.append(group('Content', [field('Kind', select('Beat kind', kindsFor(beat.kind), beat.kind, v => setKind(v)), path + '.kind'),
    textField('Text', 'text', 140, true), only(textField('Supporting text', 'sub', 100), !['big-number', 'list'].includes(kind)),
    only(textField('Number', 'number', 140), kind === 'big-number'), only(itemField, kind === 'list')]));
    if (kind === 'scene') inspector.append(group('Scene', [sceneForm({ beat, path, cast: state.p.cast || [], names, forms, helpers: sceneHelpers })], { 'data-group': 'scene' }));
    if (kind === 'stage') inspector.append(group('3D stage', [stageForm({ beat, path, cast: state.p.cast || [], names, forms, helpers: sceneHelpers })], { 'data-group': 'stage' }));
    // Pack C's blocky world shot and Pack C classic's Story Short shot, each in its own form (three.js only).
    if (kind === 'voxel') inspector.append(group('Blocky world', [voxelForm({ beat, path, cast: state.p.cast || [], names, forms, helpers: sceneHelpers })], { 'data-group': 'voxel' }));
    // The 2.5D World pack's shot: flat people in a 3D set, a camera path and actions on words (three.js only).
    if (kind === 'world') inspector.append(group('2.5D world', [worldForm({ beat, path, cast: state.p.cast || [], names, forms, helpers: sceneHelpers })], { 'data-group': 'world' }));
    if (kind === 'story') inspector.append(group('Story shot', [storyForm({ beat, path, cast: state.p.cast || [], names, forms, helpers: sceneHelpers, beats: state.p.beats })], { 'data-group': 'story' }));
    // The Cinematic film pack's shot: environment, subject, camera keys, air, grade and the hand-off to the next shot.
    if (kind === 'shot') inspector.append(group('Film shot', [shotForm({ beat, path, helpers: sceneHelpers })], { 'data-group': 'shot' }));
    // Pictures.
    const upload = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', 'aria-label': 'Upload an image' });
    upload.addEventListener('change', async () => {
      if (!upload.files[0]) return;
      const targetId = beat.id, form = new FormData(); form.append('file', upload.files[0]); upload.disabled = true;
      try {
        const result = await api(endpoint + '/assets', { method: 'POST', headers: {}, body: form });
        resources.assets = [...new Set([...resources.assets, result.asset])];
        changed(p => { const target = p.beats.find(b => b.id === targetId); if (target) target.image = result.asset; }); drawInspector();
      } catch (error) { toast(error.message, 'error'); } finally { upload.disabled = false; }
    });
    const designHost = el('div');
    inspector.append(only(group('Picture', [field('Image', select('Video image', [['', 'No image'], ...resources.assets.map(a => [a, a.slice(7, 23) + '…'])], beat.image || '', v => setBeat('image', v)), path + '.image'),
      textField('Image treatment', 'treatment', 80), field('Upload an image', upload, '', 'PNG, JPEG, GIF or WebP. Up to 25 MB and 40 megapixels.'),
      button('Choose image from a design', async () => {
        const designs = await api('/api/designs');
        const targetId = beat.id;
        const assetsHost = el('div');
        const designPicker = select('Design images', [['', 'Choose a design'], ...designs.map(d => [d.id, d.title])], '', async designId => {
          try {
            assetsHost.replaceChildren();
            if (!designId) return;
            const assets = await api(`${BASE}/designs/${designId}/assets`);
            if (!assets.length) assetsHost.append(el('p', { text: 'This design has no images.' }));
            for (const asset of assets) assetsHost.append(button('Use image ' + asset.slice(7, 19), async () => {
              const result = await write(endpoint + '/assets', { design_id: designId, asset });
              resources.assets = [...new Set([...resources.assets, result.asset])];
              changed(p => { const target = p.beats.find(b => b.id === targetId); if (target) target.image = result.asset; }); drawInspector();
            }), el('img', { src: `/api/designs/${designId}/${asset}`, alt: 'Design image ' + asset.slice(7, 19), class: 'studio-thumbnail' }));
          } catch (error) { toast(error.message, 'error'); }
        });
        designHost.replaceChildren(field('Design images', designPicker), assetsHost); designPicker.focus();
      }), designHost]), pictured));
    // Narration and chapters: a long narrated video (up to 20 minutes) in parts; each chapter starts at a beat.
    const chapter = (state.p.chapters || []).find(ch => ch.start === beat.id);
    const chapterTitle = el('input', { value: chapter?.title || '', maxlength: 80, 'aria-label': 'Chapter that starts at this beat' });
    chapterTitle.value = chapter?.title || '';
    const chapterField = field('Chapter that starts here', chapterTitle, 'chapters', 'Leave empty for none. A long video has 2 to 30 chapters, the first at the first beat; YouTube shows 3 or more, each at least 10 seconds.');
    chapterTitle.addEventListener('input', () => changed(p => {
      const order = new Map(p.beats.map((b, i) => [b.id, i])), title = chapterTitle.value;
      let next = (p.chapters || []).filter(ch => ch.start !== beat.id);
      if (title.trim()) next.push({ ...(chapter ? { id: chapter.id } : { id: 'c' + crypto.randomUUID().replaceAll('-', '').slice(0, 10) }), title, start: beat.id });
      next = next.sort((a, b) => order.get(a.start) - order.get(b.start));
      if (next.length) p.chapters = next; else delete p.chapters;
    }, true, path + '.chapter'));
    inspector.append(group('Narration', [textField('Narration (the line spoken over this beat)', 'say', 400, true), only(chapterField, !!beat.say || !!state.p.chapters?.length)]));
    const bars = el('input', { type: 'number', min: .5, max: 8, step: .5, value: beat.bars, 'aria-label': 'Beat bars', oninput: event => setBeat('bars', Number(event.target.value)) });
    inspector.append(group('Timing and camera', [field('Bars', bars, path + '.bars', beat.say ? 'This beat is narrated, so it lasts as long as its spoken line; bars do not change it.'
      : '0.5 to 8, in half-bar steps, or drag the clip\'s right edge on the timeline. Total: at most 120 seconds, 480 when narrated, or 20 minutes in chapters.'),
    el('div', { class: 'ste-row2' }, [field('Camera', select('Camera', CAMERAS, beat.camera || 'still', v => setBeat('camera', v)), path + '.camera'),
      field('Transition to next beat', select('Transition', TRANSITIONS, beat.transition || 'cut', v => setBeat('transition', v)), path + '.transition')])]));
    inspector.append(el('div', { class: 'studio-actions' }, [button('Duplicate beat', duplicateBeat, { title: 'Duplicate (Ctrl + D)' }), button('Delete beat', deleteBeat, { class: 'btn danger', title: 'Delete (Delete key)' })]));
    renderErrors(); drawSelection();
    if (leftTabs.current() === 'assets') drawAssets();
    v2?.inspector();
  }
  function drawProject() {
    projectPanel.replaceChildren();
    const title = el('input', { value: state.p.title, maxlength: 120, 'aria-label': 'Video title' });
    title.value = state.p.title;
    const titleField = field('Title', title, 'title', `${state.p.title.length}/120 characters`);
    title.addEventListener('input', () => { changed(p => { p.title = title.value; }, true, 'title'); titleField.querySelector('.meta').textContent = `${title.value.length}/120 characters`; titleText.textContent = title.value || 'Untitled video'; });
    const swatches = el('div', { class: 'studio-swatches', 'aria-label': 'Look colours' });
    lookTokens(state.p).then(data => { if (!swatches.isConnected) return; for (const key of ['--ds-bg', '--ds-text', '--ds-accent', '--ds-accent-2']) { const swatch = el('span', { title: `${key}: ${data.variables[key]}`, 'aria-label': `${key}: ${data.variables[key]}` }); swatch.style.background = data.variables[key]; swatches.append(swatch); } }).catch(() => {});
    const aspects = el('fieldset', {}, [el('legend', { text: 'Aspects to render' })]);
    for (const a of ASPECTS) aspects.append(el('label', { class: 'studio-check' }, [el('input', { type: 'checkbox', checked: state.p.aspects.includes(a), onchange: event => {
      changed(p => { p.aspects = event.target.checked ? [...p.aspects, a] : p.aspects.filter(v => v !== a); });
    } }), el('span', { text: a })]));
    // Step 6: the frame rate. 60 is smoother and about twice the frames and render time (measured: see the Render tab).
    const fps = field('Frame rate', select('Frame rate', [['30', '30 frames a second'], ['60', '60 frames a second']], String(state.p.fps || 30), v => changed(p => { p.fps = Number(v); })), 'fps',
      '60 is smoother for fast motion and takes about twice as long to render. YouTube shows both.');
    projectPanel.append(group('Video', [titleField, field('Look', select('Project look', [...(state.p.direction ? [['own', 'Its own']] : []), ...looks.map(l => [l.id, l.name])], state.p.look, v => { changed(p => { p.look = v; if (v !== 'own') delete p.direction; }); drawProject(); }), 'look'), swatches,
      aspects, el('small', { class: 'studio-error', 'data-error-path': 'aspects', role: 'alert' }), fps]),
    group('Music', [el('div', { class: 'ste-row2' }, [field('Tempo (BPM)', el('input', { type: 'number', min: 60, max: 180, value: state.p.bpm, 'aria-label': 'Tempo in beats per minute', oninput: e => changed(p => { p.bpm = Number(e.target.value); }, true, 'bpm') }), 'bpm', '60 to 180 BPM'),
      field('Music mood', select('Music mood', MOODS, state.p.music.mood, v => changed(p => { p.music.mood = v; })), 'music.mood')]),
    field('Music volume', el('input', { type: 'range', min: 0, max: 1, step: .01, value: state.p.music.volume, 'aria-label': 'Music volume', oninput: e => changed(p => { p.music.volume = Number(e.target.value); }, true, 'music.volume') }), 'music.volume', '0 to 1. The music ducks under narration on its own.')]));
    // Pack B: what draws the 3D stage beats. Blender is offered only when this computer has it (Kairos never installs it).
    if (state.p.beats.some(b => b.kind === 'stage')) {
      const choice = select('3D renderer', [['threejs', 'three.js (built in)'], ['blender', 'Blender']], state.p.renderer || 'threejs', v => changed(p => { p.renderer = v; }));
      const host = field('3D renderer', choice, 'renderer', 'three.js is built in and fast.');
      projectPanel.append(group('3D', [host], { 'data-group': 'renderer' }));
      api('/api/video-renderers').then(status => {
        const b = status.blender, option = choice.querySelector('option[value="blender"]');
        option.textContent = b.supported ? `Blender ${b.version} (installed)` : 'Blender (not installed)';
        option.disabled = !b.supported && state.p.renderer !== 'blender';
        host.querySelector('.meta').textContent = b.supported ? `three.js is built in and fast. Blender ${b.version} is installed: softer light, much slower to render.`
          : `three.js is built in and fast. ${b.message}`;
      }).catch(() => {});
    }
    if (state.p.beats.some(b => b.say)) projectPanel.append(captionsGroup());
    projectPanel.append(castGroup());
    v2?.project();
  }
  // Step 7: caption styles. A word style lights the word being said; its times come from aligning each spoken line
  // with the app's own speech recognition (core/video_align.py). A line it cannot align with confidence keeps line captions.
  function captionsGroup() {
    const narration = state.p.narration || { voice: 'af_heart', captions: true };
    const styleNames = [['line', 'Whole line'], ['highlight', 'Line, the word being said in the accent colour'], ['box', 'Line, the word being said on an accent box'],
      ['punch', 'One or two bold words at a time, on the word']];
    const style = select('Caption style', styleNames, narration.caption_style || 'line', v => {
      changed(p => { p.narration = { ...(p.narration || { voice: 'af_heart', captions: true }) }; if (v === 'line') delete p.narration.caption_style; else p.narration.caption_style = v; });
      drawProject();
    });
    style.disabled = narration.captions === false;
    const spoken = state.p.beats.filter(b => b.say && b.spoken), words = spoken.filter(b => b.spoken.words), unsure = spoken.filter(b => b.spoken.align && !b.spoken.words);
    const why = unsure.find(b => b.spoken.align?.note)?.spoken.align.note;
    const facts = narration.caption_style && narration.caption_style !== 'line'
      ? (spoken.length ? `${words.length} of ${state.p.beats.filter(b => b.say).length} lines have word times` + (unsure.length ? `; ${unsure.length} keep line captions (${why || 'the words could not be matched surely'}).` : '.') + (spoken.length > words.length + unsure.length ? ' Narrate to align the rest.' : '')
        : 'Narrate the video to find the word times.') : 'Captions show each spoken line whole.';
    const status = el('p', { class: 'meta', role: 'status', 'data-caption-status': '', text: facts });
    const narrate = button('Narrate and align words', async () => {
      if (!await save()) throw Error(refusedWhy() || 'Fix the highlighted fields first.');
      narrate.disabled = true; status.textContent = 'Narrating and aligning the words...';
      try { const spoken = await write(endpoint + '/narrate', {}); await takeProject(spoken, M.onlyNarrated(state.p, spoken)); toast('Narrated.'); }
      catch (error) { status.textContent = error.message; } finally { narrate.disabled = false; }
    }, { class: 'btn', title: 'Speak any lines not spoken yet and find each word\'s time' });
    return group('Captions', [field('Caption style', style, 'narration.caption_style', 'Word styles use your speech model from Settings > Models and voice > Speech and voice, on this computer.'), status,
      narration.caption_style && narration.caption_style !== 'line' ? el('div', { class: 'studio-actions' }, [narrate]) : null].filter(Boolean), { 'data-group': 'captions' });
  }
  // The project's cast: characters pinned to a version. A scene can only show characters cast here.
  function castGroup() {
    const box = group('Cast', [], { 'data-group': 'cast' });
    const cast = state.p.cast || [];
    const used = new Set(state.p.beats.flatMap(b => b.kind === 'scene' ? (b.scene?.cast || []).map(m => m.character) : b.kind === 'stage' ? (b.stage?.cast || []).map(m => m.character)
      : b.kind === 'voxel' ? (b.voxel?.cast || []).map(m => m.character) : b.kind === 'story' ? [...(b.story?.cast || []).map(m => m.character), ...(b.speaker ? [b.speaker] : [])] : b.kind === 'world' ? (b.world?.cast || []).map(m => m.character) : []));
    if (state.p.beats.some(b => b.kind === 'scene') || cast.length) box.append(field('Scene palette', select('Scene palette', PALETTES, state.p.palette || 'dawn', v => changed(p => { p.palette = v; })), 'palette'));
    cast.forEach((entry, i) => {
      const known = accountCharacters?.find(c => c.id === entry.character), name = names[entry.character] || known?.name || 'Character';
      const versions = known ? known.versions.map(v => [String(v.version), `Version ${v.version}, ${v.status.replaceAll('_', ' ')}`]) : [[String(entry.version), `Version ${entry.version}`]];
      box.append(el('div', { class: 'ste-member', 'data-cast': entry.character }, [el('div', { class: 'ste-member-head' }, [el('strong', { text: name }),
        button('Remove', () => { changed(p => { p.cast.splice(i, 1); if (!p.cast.length) delete p.cast; }); drawProject(); }, { class: 'btn quiet', disabled: used.has(entry.character), 'aria-label': `Remove ${name} from the cast`,
          title: used.has(entry.character) ? 'A scene shows this character; take it out of the scene first.' : 'Remove from the cast' })]),
      field('Version', select(`Version of ${name}`, versions, String(entry.version), v => changed(p => { p.cast[i].version = Number(v); })), `cast[${i}]`, 'A video renders only an approved version.'),
      // A flat person (retired 2026-12-08) never renders: say so, and offer the one-click conversion to a role figure.
      known?.retired ? el('div', { class: 'studio-actions', 'data-retired': entry.character }, [
        el('p', { class: 'meta', role: 'status', text: `${name} is a flat person. Flat people are retired, so this video cannot render with it. Convert it to a role figure, approve its sheet, then pick that version here.` }),
        button(`Convert ${name} to a role figure`, async () => {
          const meta = await write(`/api/characters/${encodeURIComponent(entry.character)}/to-role`, {});
          accountCharacters = accountCharacters.map(c => c.id === meta.id ? meta : c);
          toast(`${name} is now a role figure (version ${meta.versions.at(-1).version}, a draft). Make and approve its sheet in Content > Characters.`); drawProject();
        }, { class: 'btn' })]) : null].filter(Boolean)));
    });
    const add = select('Add a character to the cast', [['', accountCharacters ? 'Add a character' : 'Loading characters...']], '', v => {
      const c = accountCharacters?.find(x => x.id === v); if (!c) return;
      changed(p => { (p.cast ||= []).push({ character: c.id, version: c.approved_version || c.versions.at(-1).version }); }); names[c.id] = c.name; drawProject(); drawInspector();
    });
    box.append(field('Add a character', add, 'cast', 'Characters come from Content > Characters.'));
    if (accountCharacters === null) {
      accountCharacters = undefined;
      api('/api/characters').then(r => { accountCharacters = r.characters || []; if (!disposed) { drawProject(); if (state.p.beats[selected]?.kind === 'scene') drawInspector(); } }).catch(() => { accountCharacters = []; if (!disposed) drawProject(); });
    } else if (accountCharacters) {
      for (const c of accountCharacters) names[c.id] ||= c.name;
      // Retired flat people are not offered for a new video.
      const free = accountCharacters.filter(c => !c.retired && !cast.some(e => e.character === c.id));
      add.replaceChildren(el('option', { value: '', text: free.length ? 'Add a character' : 'No more characters to add' }), ...free.map(c => el('option', { value: c.id, text: `${c.name}${c.approved_version ? '' : ' (not approved yet)'}` })));
    }
    return box;
  }
  async function drawHistory() {
    historyHost.replaceChildren(el('p', { role: 'status', text: 'Loading versions...' }));
    try {
      const history = await api(endpoint + '/history');
      const cuts = v2 && pages.features?.studio_file_cuts ? await api(`${BASE}/videos/${id}/cuts`, { toast: false }).catch(() => null) : null;
      // A cut's name, and with studio_file_cuts the finished files made from it on a second line.
      const cutName = version => {
        const files = cuts ? FC.filesOfCut(cuts, version) : '';
        return el('span', { class: 'stv-cut-name' }, [el('span', { text: `Cut ${version}` }), ...(files ? [el('span', { class: 'stv-cut-files', text: files })] : [])]);
      };
      const restore = p => async () => {
        if (!await confirmDialog({ title: v2 ? `Restore cut ${p.version}?` : 'Restore this version?', message: v2 ? 'This saves the older cut as a new cut. Your current cut stays in History.' : 'This saves the older version as a new version. Your current version stays in history.', confirmLabel: 'Restore', danger: false })) return;
        if (!await save()) throw Error(refusedWhy() || 'Fix the highlighted fields first.');
        state.p = await write(endpoint + `/restore/${p.version}`, {}); state.dirty = false; state.undo = []; state.redo = []; selected = 0;
        drawBeats(); drawInspector(); drawProject(); timing(); remount(); renderErrors();
      };
      // The 2.4.0 shell: the cuts with their age, the current one first; Restore on all the others.
      if (v2) historyHost.replaceChildren(
        el('div', { class: 'stv-cut-row' }, [cutName(state.p.version), el('span', { class: 'stv-cut-age', text: 'now' }), el('span', { class: 'stv-current', text: 'Current' })]),
        ...history.filter(p => p.version !== state.p.version).map(p => el('div', { class: 'stv-cut-row' }, [cutName(p.version),
          el('span', { class: 'stv-cut-age', text: P.ago(p.updated).replace(' ago', '') }),
          button('Restore', restore(p), { class: 'stv-btn stv-small', 'aria-label': `Restore cut ${p.version}` }),
          ...(p.lookfix ? [el('p', { class: 'stv-meta stv-cut-note', 'data-lookfix-version': p.version, text: p.lookfix })] : [])])));
      else historyHost.replaceChildren(...history.map(p => el('div', { class: 'studio-actions' }, [el('span', { text: `Version ${p.version} · ${new Date(p.updated * 1000).toLocaleString()}` }), ...(p.lookfix ? [el('p', { class: 'meta', 'data-lookfix-version': p.version, text: p.lookfix })] : []), button('Restore version ' + p.version, restore(p))])));
      if (!history.length && !v2) historyHost.append(el('p', { text: 'No earlier versions yet.' }));
    } catch (error) { historyHost.textContent = error.message; }
  }
  const deliveryHost = el('div', { class: 'ste-delivery', 'aria-label': 'Delivery report' });
  rightTabs = tabs('Inspector', [['beat', 'Beat', inspector], ['project', 'Project', projectPanel], ['render', 'Render', queue],
    ['delivery', 'Delivery', deliveryHost],
    ['history', 'History', el('div', {}, [el('p', { class: 'meta', text: 'Every save is a version. Restoring one saves it again as the newest.' }), historyHost])]],
  key => { panes.rightTab = key; savePanes(); if (key === 'history') drawHistory(); if (key === 'delivery') drawDelivery(); });

  // -- render queue (unchanged behaviour) -----------------------------------------------------------------------
  function planPanel() {
    if (!state.p.chapters?.length) return null;
    const status = plan?.status || 'none';
    const text = { approved: 'Approved. The long render can start.', awaiting_approval: 'Waiting for your approval.', rejected: 'Rejected. Change it, then approve it when it is right.',
      changed: 'Changed since it was ' + (plan?.was === 'approved' ? 'approved' : 'sent') + '. Approve the plan as it is now to render.', none: 'Not approved yet. A long video renders only after you approve its plan.' }[status] || status;
    const box = el('section', { class: 'card studio-plan', 'aria-label': 'Shot plan approval', 'data-plan-status': status }, [el('h4', { text: 'Shot plan' }), el('p', { class: 'meta', text })]);
    const details = el('details', { class: 'disclosure-panel' }, [el('summary', { text: 'Read the plan' }), el('pre', { class: 'studio-note', text: plan?.current || '' })]);
    box.append(details);
    if (status !== 'approved') box.append(el('div', { class: 'studio-actions' }, [button('Approve plan', approvePlan, { class: 'btn primary' })]));
    return box;
  }
  async function approvePlan() {
    if (!await save()) throw Error(refusedWhy() || 'Fix the highlighted fields before approving the plan.');
    // Name the plan as just saved (2.4.0, R3): if it changes before the approval lands, the desktop refuses it.
    const saved = await api(endpoint + '/plan').catch(() => null);
    try { await write(endpoint + '/plan/approve', saved?.current_hash ? { expected_hash: saved.current_hash } : {}); }
    catch (error) { await loadPlan(); drawJobs(); v2?.beats(); throw error; }
    await loadPlan(); drawJobs(); v2?.beats(); toast('Plan approved. You can render it now.');
  }
  function chapterRows(job) {
    const rows = el('ol', { class: 'studio-chapters', 'aria-label': 'Chapters' });
    for (const c of job.chapters || []) {
      const label = c.state === 'rendering' && c.frames ? `Rendering ${Math.round((c.done || 0) / c.frames * 100)}%` : CHAPTER_STATE[c.state] || c.state;
      const row = el('li', { 'data-chapter-state': c.state }, [el('span', { text: c.title }), el('span', { class: 'meta', text: label })]);
      if (c.state === 'rendering') row.append(el('progress', { max: c.frames, value: c.done || 0, 'aria-label': `Frames rendered in ${c.title}` }));
      rows.append(row);
    }
    return rows;
  }
  function longJob(job) {
    const stopped = job.status === 'paused' || job.status === 'interrupted' || job.status === 'failed' || job.status.startsWith('failed:');
    const done = (job.chapters || []).filter(c => c.state === 'done').length, count = (job.chapters || []).length;
    const overall = job.frames_total ? Math.round((job.frames_done ?? (job.chapters || []).reduce((n, c) => n + (c.state === 'done' ? c.frames : c.done || 0), 0)) / job.frames_total * 100) : 0;
    const head = job.status === 'ready' ? (job.delivered === 'delivered with problems' ? 'Delivered with problems' : 'Ready') : stopped ? (STOPPED[job.status] || 'Failed') : job.status === 'joining' ? 'Joining the chapters' : job.status === 'narrating' ? 'Narrating' : `Rendering ${overall}%`;
    const facts = [`${done} of ${count} chapters done`];
    if (job.fps) facts.push(`${Number(job.fps).toFixed(1)} frames a second`);
    if (!stopped && job.status !== 'ready' && job.eta_seconds) facts.push(minutes(job.eta_seconds));
    if (job.render_seconds) facts.push(`rendered in ${Math.round(job.render_seconds / 60)} min`);
    const item = el('article', { class: 'card studio-job studio-long-job', 'data-job-id': job.id || '', 'data-long-status': job.status }, [
      el('strong', { text: `${job.aspect} · Long video · ${head}` }), el('p', { class: 'meta', text: facts.join(' · ') })]);
    if (!stopped && job.status !== 'ready' && job.frames_total) item.append(el('progress', { max: job.frames_total, value: job.frames_done || 0, 'aria-label': 'Frames rendered in the whole video' }));
    item.append(chapterRows(job));
    if (job.status.startsWith('failed:')) item.append(el('p', { class: 'studio-error', text: job.status.slice(8) }));
    if (job.error) item.append(el('p', { class: 'studio-error', text: job.error }));
    if (stopped) {
      item.append(el('p', { class: 'meta', text: 'Finished chapters are kept. Resume starts at the first unfinished chapter.' }),
        button('Resume render', () => startRender([job.aspect]), { 'aria-label': `Resume the ${job.aspect} render` }));
    } else if (job.status !== 'ready' && job.id) {
      item.append(button('Stop render', () => stopRender(job)));
    }
    for (const note of job.notes || []) item.append(el('p', { text: typeof note === 'string' ? note : JSON.stringify(note), class: 'studio-note' }));
    return item;
  }
  // -- delivery checks (core/video_delivery.py): what was checked on the finished file, as pass and fail rows, with the
  // contact sheets and the stills at the joins. A failed check is an error here, not a note.
  function showPicture(url, caption) {
    const dialog = el('dialog', { class: 'studio-lightbox', 'aria-label': caption });
    const close = el('button', { type: 'button', class: 'btn', text: 'Close' });
    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => dialog.remove());
    dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
    dialog.append(el('div', { class: 'studio-actions' }, [el('strong', { text: caption }), close]), el('img', { src: url, alt: caption }));
    host.append(dialog); dialog.showModal(); close.focus();
  }
  function pictureGrid(items, captionOf) {
    return el('div', { class: 'studio-delivery-pictures' }, items.map(item => {
      const caption = captionOf(item);
      const open = el('button', { type: 'button', class: 'studio-delivery-picture', 'aria-label': `Open ${caption} full size`, title: caption },
        [el('img', { src: item.url, alt: caption, loading: 'lazy' }), el('span', { class: 'meta', text: caption })]);
      open.addEventListener('click', () => showPicture(item.url, caption));
      return open;
    }));
  }
  const timeLabel = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
  function deliveryPanel(report, compact = false) {
    if (!report) return null;
    const failed = (report.checks || []).filter(c => !c.ok).length;
    const box = el('section', { class: 'studio-delivery', 'aria-label': 'Delivery checks', 'data-delivery': report.ok ? 'ok' : 'problems', 'data-delivery-file': report.file || '' }, [
      el('h5', { text: report.ok ? 'Delivery checks passed' : `Delivered with problems (${failed || report.failures.length})` })]);
    const rows = el('ul', { class: 'studio-delivery-rows' });
    for (const check of (report.checks || []).filter(c => !compact || !c.ok || c.note)) rows.append(checkRow(check));
    // The checks themselves could not run: the reason is the only row.
    if (!(report.checks || []).length) for (const text of report.failures || []) rows.append(el('li', { 'data-ok': 'false' }, [
      el('span', { class: 'studio-delivery-mark', text: 'Fail' }), el('strong', { text: 'Checks' }), el('span', { text })]));
    box.append(rows);
    const made = report.made_with;
    const facts = [report.audio_note];
    if (made?.encoder_label) facts.push(`Made at ${made.width} x ${made.height}, encoded on ${made.encoder_label}` +
      ({ blender: ', 3D shots drawn by Blender', threejs: ', 3D shots drawn by three.js' }[made.renderer] || '') + '.');
    if (made?.encoder_note) facts.push(made.encoder_note);
    for (const text of (report.not_checked || []).filter(t => t !== report.audio_note)) facts.push(text);
    box.append(el('p', { class: 'meta', text: facts.filter(Boolean).join(' ') }));
    // The Render tab's file cards show the problems and notes; the whole report, its sheets and whether Content may post
    // the file are in the Delivery tab.
    if (compact) {
      const pub = SL.publishState(report.file, report, publishReason(report.file));
      box.append(el('p', { class: 'studio-publish', 'data-publish': pub.state, text: pub.words }),
        el('div', { class: 'studio-actions' }, [el('button', { type: 'button', class: 'btn', text: 'Open the delivery report', 'aria-label': `Open the delivery report of ${report.file}`,
          onclick: () => { view.deliveryFile = report.file; rightTabs.show('delivery'); } })]));
      return box;
    }
    const keep = (key, summary, body) => {
      const id = `${report.file}:${key}`, details = el('details', { class: 'disclosure-panel' }, [el('summary', { text: summary })]);
      // The pictures load only when the person opens the section, and it stays open across redraws.
      const fill = () => { if (!details.dataset.filled) { details.dataset.filled = '1'; details.append(body()); } };
      view.deliveryOpen ||= {};
      if (view.deliveryOpen[id]) { details.open = true; fill(); }
      details.addEventListener('toggle', () => { view.deliveryOpen[id] = details.open; if (details.open) fill(); });
      return details;
    };
    if (report.sheets?.length) box.append(keep('sheets', `Contact sheets of the whole video (${report.sheets.length})`,
      () => pictureGrid(report.sheets, s => `Contact sheet, ${timeLabel(s.from)} to ${timeLabel(s.to)}`)));
    if (report.stills?.length) box.append(keep('stills', `First, last and join frames (${report.stills.length})`,
      () => pictureGrid(report.stills, s => s.join ? `${s.what === 'before a join' ? 'Before' : 'After'} join ${s.join} at ${timeLabel(s.time)}` : `${s.what === 'first frame' ? 'First' : 'Last'} frame`)));
    return box;
  }
  // A render made before Kairos checked finished files has no report: it cannot be posted until it is checked.
  function uncheckedPanel(file) {
    const status = el('p', { class: 'studio-delivery-note', role: 'status', text: 'This file has not had its delivery checks, so Content cannot post it yet.' });
    const check = el('button', { class: 'btn', type: 'button', text: 'Check this file', 'aria-label': `Check ${file}`, 'data-check-file': file });
    check.addEventListener('click', () => checkFile(file, check, status));
    return el('section', { class: 'studio-delivery', 'data-delivery': 'unchecked', 'aria-label': 'Delivery checks' }, [el('h5', { text: 'Not checked yet' }), status, check]);
  }
  const deliveryOf = file => jobs.find(j => j.file === file && j.status === 'ready' && j.delivery)?.delivery || resources.delivery?.[file] || null;
  // Workprint and master side by side at the same time: one still from each finished file.
  function comparePanel(workprints, masters) {
    if (!workprints.length || !masters.length) return null;
    const pick = view.compare ||= {};
    if (!workprints.includes(pick.work)) pick.work = workprints.at(-1);
    if (!masters.includes(pick.master)) pick.master = masters.find(f => f.split('-v')[0] === pick.work.split('-w')[0]) || masters.at(-1);
    if (!Number.isFinite(pick.t)) pick.t = Math.round(time * 10) / 10;
    const frameUrl = file => `${endpoint}/renders/${file}/frame?t=${Math.max(0, Number(pick.t) || 0).toFixed(3)}`;
    const left = el('img', { alt: 'Workprint frame', 'data-compare': 'workprint' }), right = el('img', { alt: 'Master frame', 'data-compare': 'master' });
    const show = () => { left.src = frameUrl(pick.work); right.src = frameUrl(pick.master); };
    const at = el('input', { type: 'number', min: '0', max: String(Math.max(0, total() - .05).toFixed(2)), step: '0.1', value: String(pick.t), 'aria-label': 'Compare at this time, in seconds' });
    at.addEventListener('change', () => { pick.t = Math.min(Math.max(0, Number(at.value) || 0), Math.max(0, total() - .05)); at.value = String(pick.t); show(); });
    show();
    return el('section', { class: 'ste-group studio-compare', 'aria-label': 'Compare workprint and master', 'data-group': 'compare' }, [el('h4', { text: 'Compare workprint and master' }),
      el('p', { class: 'meta', text: 'The same moment from each file, side by side.' }),
      el('div', { class: 'studio-actions' }, [select('Workprint to compare', workprints, pick.work, value => { pick.work = value; show(); }),
        select('Master to compare', masters, pick.master, value => { pick.master = value; show(); }),
        el('label', { class: 'studio-compare-time' }, [el('span', { class: 'meta', text: 'Time (s)' }), at]),
        button('Use the playhead', () => { pick.t = Math.round(time * 10) / 10; at.value = String(pick.t); show(); })]),
      el('div', { class: 'studio-compare-pair' }, [el('figure', {}, [left, el('figcaption', { class: 'meta', text: 'Workprint' })]), el('figure', {}, [right, el('figcaption', { class: 'meta', text: 'Master' })])])]);
  }
  function checkRow(check) {
    return el('li', { 'data-ok': String(check.ok), ...(check.note ? { 'data-note': 'true' } : {}) }, [
      el('span', { class: 'studio-delivery-mark', text: check.note ? 'Note' : check.ok ? 'Pass' : 'Fail' }), el('strong', { text: check.label }), el('span', { text: check.message })]);
  }
  // Why Content may not post a file, as the server said it (undefined when the server has not said: a new file).
  const publishReason = file => resources.publish && file in resources.publish ? resources.publish[file] : undefined;
  // Check this file (core/video_delivery.check_existing): runs the checks on a finished file and stores its report.
  async function checkFile(file, node, status) {
    node.disabled = true; status.textContent = 'Checking the file. This can take a minute.';
    try {
      const report = await write(endpoint + '/renders/' + file + '/check', {});
      resources.delivery = { ...(resources.delivery || {}), [file]: report };
      try { const fresh = await api(`${BASE}/videos/${id}/resources`, { toast: false }); resources.publish = fresh.publish; resources.delivery = { ...fresh.delivery, [file]: report }; }
      catch { if (resources.publish) delete resources.publish[file]; }
      if (disposed) return;
      drawJobs(); drawDelivery();
      toast(report.ok ? 'The file passed its checks.' : 'The file was checked and has problems.');
    } catch (error) { status.textContent = error?.message || 'The checks could not run.'; node.disabled = false; }
  }
  const finishedFiles = () => [...new Set([...resources.renders, ...jobs.filter(j => j.status === 'ready' && j.kind !== 'shot').map(j => j.file)])].filter(f => /^(16-9|9-16|1-1)-[vw]\d+\.mp4$/.test(f));
  const shotName = beatRef => { const i = state.p.beats.findIndex(b => b.id === beatRef); return i >= 0 ? `shot ${i + 1}` : `"${beatRef}"`; };
  // The Delivery tab (S1's report in Studio): pick a finished file; whether Content may post it; its checks as problems,
  // notes and passes; the contact sheets, the joins sheet (both sides of every join) and the first and last frames;
  // Check this file.
  function drawDelivery() {
    const files = finishedFiles().reverse();
    deliveryHost.replaceChildren(el('h3', { text: 'Delivery report' }),
      // The 2.4 Delivery check page: the same report as a full page, with the stills, the fingerprint and Save a copy.
      ...(pages.delivery ? [el('div', { class: 'studio-actions' }, [button('Open the delivery check', async () => { if (await save()) pages.delivery(); })])] : []));
    if (!files.length) {
      deliveryHost.append(el('p', { class: 'meta', 'data-delivery-empty': '', text: 'No finished files yet. Make a workprint or a master in the Render tab: every finished file is checked, and its report shows here.' }));
      return;
    }
    const file = files.includes(view.deliveryFile) ? view.deliveryFile : files.find(f => /-v\d+\.mp4$/.test(f)) || files[0];
    const report = deliveryOf(file), pub = SL.publishState(file, report, publishReason(file));
    const status = el('p', { class: 'meta', role: 'status' });
    const check = el('button', { type: 'button', class: 'btn' + (report ? '' : ' primary'), text: report ? 'Check this file again' : 'Check this file', 'aria-label': `Check ${file}`, 'data-check-file': file,
      onclick: () => checkFile(file, check, status) });
    const heading = { ok: 'Can be posted', blocked: 'Publishing blocked', unchecked: 'Not checked yet', draft: 'A draft: never posted' }[pub.state];
    deliveryHost.append(field('File', select('File to report on', files.map(f => [f, `${f} · ${/-w\d+\.mp4$/.test(f) ? 'Workprint' : 'Master'}`]), file, v => { view.deliveryFile = v; drawDelivery(); })),
      el('div', { class: 'studio-publish', 'data-publish': pub.state, role: 'status', 'aria-label': 'Publishing' }, [el('strong', { text: heading }), el('span', { text: pub.words })]),
      el('div', { class: 'studio-actions' }, [check]), status);
    if (report) deliveryHost.append(fullReport(report));
  }
  function fullReport(report) {
    const groups = SL.checkGroups(report);
    const box = el('section', { class: 'studio-delivery studio-delivery-full', 'aria-label': 'Delivery checks', 'data-delivery': report.ok ? 'ok' : 'problems', 'data-delivery-file': report.file || '' }, [
      el('h5', { text: report.ok ? 'Delivery checks passed' : `Delivered with problems (${groups.problems.length || (report.failures || []).length})` })]);
    const part = (title, list, kind, empty) => el('div', { class: 'studio-delivery-group', 'data-check-group': kind }, [el('h6', { text: `${title} (${list.length})` }),
      list.length ? el('ul', { class: 'studio-delivery-rows' }, list.map(checkRow)) : el('p', { class: 'meta', text: empty })]);
    const problems = (report.checks || []).length ? groups.problems : (report.failures || []).map(text => ({ ok: false, label: 'Checks', message: text }));
    box.append(part('Problems', problems, 'problems', 'None. Nothing here stops this file.'), part('Notes', groups.notes, 'notes', 'None. Notes never block posting.'),
      part('Passed', groups.passes, 'passes', 'Nothing passed yet.'));
    const made = report.made_with, facts = [report.audio_note];
    if (made?.encoder_label) facts.push(`Made at ${made.width} x ${made.height}, encoded on ${made.encoder_label}` + ({ blender: ', 3D shots drawn by Blender', threejs: ', 3D shots drawn by three.js' }[made.renderer] || '') + '.');
    if (made?.encoder_note) facts.push(made.encoder_note);
    for (const text of (report.not_checked || []).filter(t => t !== report.audio_note)) facts.push(text);
    box.append(el('p', { class: 'meta', text: facts.filter(Boolean).join(' ') }));
    if (report.sheets?.length) box.append(el('h6', { text: `Contact sheets of the whole video (${report.sheets.length})` }),
      pictureGrid(report.sheets, s => `Contact sheet, ${timeLabel(s.from)} to ${timeLabel(s.to)}`));
    const pairs = SL.joinPairs(report);
    if (pairs.length) {
      const sheet = el('div', { class: 'studio-joins', 'aria-label': 'Joins sheet: both sides of every join' });
      for (const pair of pairs) {
        const words = `Join ${pair.join}${pair.from ? `, ${shotName(pair.from)} into ${shotName(pair.to)}` : ''} at ${timeLabel(pair.time ?? pair.before?.time ?? 0)}`;
        const side = (still, which) => {
          if (!still) return el('span', { class: 'meta', text: `No frame ${which} the join` });
          const caption = `${words}, ${which}`;
          return el('button', { type: 'button', class: 'studio-delivery-picture', 'aria-label': `Open ${caption} full size`, title: caption, onclick: () => showPicture(still.url, caption) },
            [el('img', { src: still.url, alt: caption, loading: 'lazy' }), el('span', { class: 'meta', text: which === 'before' ? 'Before' : 'After' })]);
        };
        sheet.append(el('figure', { class: 'studio-join', 'data-join': pair.join }, [el('figcaption', { class: 'meta', text: words }), el('div', { class: 'studio-join-pair' }, [side(pair.before, 'before'), side(pair.after, 'after')])]));
      }
      box.append(el('h6', { text: `Joins sheet (${pairs.length} ${pairs.length === 1 ? 'join' : 'joins'})` }), sheet);
    }
    const ends = (report.stills || []).filter(s => !s.join);
    if (ends.length) box.append(el('h6', { text: 'First and last frames' }), pictureGrid(ends, s => `${s.what === 'first frame' ? 'First' : 'Last'} frame`));
    return box;
  }
  function drawJobs() {
    const chosen = ['all', ...state.p.aspects].includes(view.renderAspect) ? view.renderAspect : state.p.aspects[0];
    const renderAspect = select('Aspect to render', [...state.p.aspects.map(a => [a, a]), ...(state.p.aspects.length > 1 ? [['all', 'All chosen aspects']] : [])], chosen, value => { view.renderAspect = value; });
    const wanted = () => renderAspect.value === 'all' ? state.p.aspects : [renderAspect.value];
    // Workprint or master (S2), as one clear switch that says which route and quality tier this computer will use.
    const mode = view.renderMode === 'master' ? 'master' : 'workprint';
    const routeAspect = renderAspect.value === 'all' ? state.p.aspects[0] : renderAspect.value;
    if (!routes[routeAspect]) loadRoute(routeAspect);
    const modeSwitch = el('div', { class: 'ste-mode', role: 'radiogroup', 'aria-label': 'Make a workprint or a master' }, [['workprint', 'Workprint', 'Half size, fast, real sound: check it first'], ['master', 'Master', 'Full size: the file you post']].map(([m, name, words]) => {
      const input = el('input', { type: 'radio', name: `ste-mode-${id}`, value: m, checked: m === mode, 'aria-label': `${name}: ${words}` });
      input.addEventListener('change', () => { if (!input.checked) return; view.renderMode = m; drawJobs(); queue.querySelector(`.ste-mode input[value=${m}]`)?.focus(); });
      return el('label', { class: 'ste-mode-option', 'data-mode': m }, [input, el('span', { class: 'ste-mode-name', text: name }), el('small', { class: 'meta', text: words })]);
    }));
    renderAspect.addEventListener('change', () => drawJobs());
    queue.replaceChildren(el('h3', { text: 'Render queue and downloads' }), modeSwitch,
      el('p', { class: 'ste-route', role: 'status', 'data-route-mode': mode, 'data-route-aspect': routeAspect, text: routeText(mode, routeAspect) }),
      el('div', { class: 'studio-actions' }, [renderAspect, button(mode === 'master' ? 'Make master' : 'Make workprint', () => startRender(wanted(), mode),
        { class: 'btn primary', 'data-make': mode, title: mode === 'master' ? 'The full-size MP4' : 'The whole video at half size with its real sound, made fast' }),
        button('Look and fix', () => startLookFix(wanted()[0]), { title: 'Kairos makes a workprint, looks at its sheets and joins, fixes what matters and re-renders only the changed shots (up to 3 passes, each a version in History)' })]),
      el('p', { class: 'meta', text: `Make a workprint first: the whole video at half size with its real sound, made fast, to check before the master. The master is the full-size MP4 at ${state.p.fps || 30} frames a second, the file YouTube posting uses. Every finished file is checked; the Delivery tab has each report.` }));
    // Step 6: other formats, encoded from the MP4 of this version (rendered first when it is not there yet).
    const exportAspect = select('Export aspect', state.p.aspects, view.aspect && state.p.aspects.includes(view.aspect) ? view.aspect : state.p.aspects[0], () => {});
    const work = Number.isFinite(view.inPoint) || Number.isFinite(view.outPoint);
    const workRange = () => M.playRange(total(), view.inPoint, view.outPoint), gifRange = workRange();
    queue.append(el('section', { class: 'ste-group ste-exports', 'aria-label': 'Export other formats', 'data-group': 'exports' }, [el('h4', { text: 'Export' }),
      el('p', { class: 'meta', text: 'Made from the MP4 of this version: WebM (VP9 and Opus) for the web, MOV (the same H.264 picture, for editing apps) and a GIF of up to 60 seconds, kept under 15 MB.' }),
      field('Aspect', exportAspect),
      el('div', { class: 'studio-actions' }, [button('Export WebM', () => startExport(exportAspect.value, 'webm')), button('Export MOV', () => startExport(exportAspect.value, 'mov')),
        button(work ? `Export GIF of the work area (${(gifRange.end - gifRange.start).toFixed(1)} s)` : 'Export GIF', () => startExport(exportAspect.value, 'gif', workRange()), { title: 'Set In and Out (I, O) to export part of the video' })])]));
    const panel = planPanel();
    if (panel) queue.append(panel);
    // A long render from an earlier run (before an app restart) shows with Resume until a new job takes over its aspect.
    const liveLong = new Set(jobs.filter(j => j.kind === 'long').map(j => j.aspect));
    for (const stored of resources.long_renders || []) if (!liveLong.has(stored.aspect) && stored.status !== 'ready') queue.append(longJob(stored));
    if (resources.disk && (resources.disk.parts || resources.disk.videos)) {
      const used = el('p', { class: 'meta studio-disk', text: `Renders use ${megabytes(resources.disk.total)}` + (resources.disk.parts ? `, of which saved chapter parts ${megabytes(resources.disk.parts)}.` : '.') });
      const row = el('div', { class: 'studio-actions' }, [used]);
      if (resources.disk.parts) row.append(button('Remove saved chapter parts', async () => {
        if (!await confirmDialog({ title: 'Remove saved chapter parts?', message: 'Finished videos stay. A stopped long render then starts again from its first chapter.', confirmLabel: 'Remove parts', danger: false })) return;
        const out = await write(endpoint + '/parts/clean', {}); resources.disk = out.disk; resources.long_renders = (await api(endpoint + '/long-renders')).renders; drawJobs(); toast(`Freed ${megabytes(out.freed)}.`);
      }));
      queue.append(row);
    }
    for (const job of jobs) {
      if (job.kind === 'shot') continue;      // a shot's own video shows on its card in the shot list
      if (job.kind === 'long') { queue.append(longJob(job)); continue; }
      const what = job.kind === 'export' ? `${job.aspect} · ${String(job.format).toUpperCase()}` : job.kind === 'lookfix' ? `${job.aspect} · Look and fix` : `${job.aspect} · ${job.mode === 'workprint' ? 'Workprint' : 'Master'} MP4 ${job.fps || state.p.fps || 30} fps`;
      const said = job.status === 'ready' && job.delivered === 'delivered with problems' ? 'delivered with problems' : job.status;
      const item = el('article', { class: 'card studio-job', 'data-job-id': job.id, 'data-job-kind': job.kind || 'render', 'data-job-mode': job.mode || '' }, [el('strong', { text: `${what} · ${said}` })]);
      if (job.status === 'ready' && job.kind === 'export') item.append(el('p', { class: 'meta', text: `${megabytes(job.bytes)}${job.fps ? `, ${job.fps} frames a second, ${job.long_side} px` : ''}, made in ${Number(job.seconds_spent || 0).toFixed(1)} s` }),
        el('a', { class: 'btn', href: endpoint + '/renders/' + job.file, download: job.file, text: `Download ${String(job.format).toUpperCase()}` }));
      if (job.status === 'ready' && job.kind !== 'export' && job.capture_seconds) item.append(el('p', { class: 'meta', text: `${job.frames} frames captured in ${job.capture_seconds.toFixed(1)} s (${job.capture_fps} a second).` }));
      const match = /^rendering (\d+)\/(\d+)/.exec(job.status);
      if (match) item.append(el('progress', { max: match[2], value: match[1], 'aria-label': 'Frames rendered' }));
      if (!M.renderOver(job)) item.append(button('Cancel render', () => stopRender(job)));
      for (const note of job.notes || []) item.append(el('p', { text: typeof note === 'string' ? note : JSON.stringify(note), class: 'studio-note' }));
      if (job.kind === 'lookfix' && job.run) item.append(el('a', { class: 'btn', href: `${endpoint}/lookfix/${encodeURIComponent(job.run)}.md`, target: '_blank', rel: 'noopener', 'data-lookfix-run': job.run, text: 'Findings, pass by pass' }));
      // An export's checks show on its job; an MP4's show with its file below.
      if (job.kind === 'export' && job.status === 'ready') { const checks = deliveryPanel(job.delivery); if (checks) item.append(checks); }
      queue.append(item);
    }
    const files = finishedFiles();
    const workprints = files.filter(f => /-w\d+\.mp4$/.test(f)), masters = files.filter(f => /-v\d+\.mp4$/.test(f));
    const compare = comparePanel(workprints, masters);
    if (compare) queue.append(compare);
    for (const file of workprints) {
      const report = deliveryOf(file);
      queue.append(el('article', { class: 'card studio-download studio-workprint', 'data-render-file': file, 'data-render-mode': 'workprint' }, [el('h4', { text: `${file} · Workprint` }),
        el('video', { src: endpoint + '/renders/' + file, controls: true, preload: 'metadata', 'aria-label': `Workprint ${file}` }),
        el('div', { class: 'studio-actions' }, [el('a', { class: 'btn', href: endpoint + '/renders/' + file, download: file, text: 'Download workprint' })]),
        ...[report ? deliveryPanel(report, true) : uncheckedPanel(file)].filter(Boolean)]));
    }
    for (const file of masters) {
      const url = endpoint + '/renders/' + file, slug = file.split('-v')[0];
      const links = el('div', { class: 'studio-actions' });
      const extras = resources.renders.includes(file.replace(/\.mp4$/, '.chapters.txt')) ? [['Download chapter list', file.replace(/\.mp4$/, '.chapters.txt')]] : [];
      for (const fmt of ['webm', 'mov', 'gif']) { const other = file.replace(/\.mp4$/, '.' + fmt); if (resources.renders.includes(other) || jobs.some(j => j.file === other && j.status === 'ready')) extras.push([`Download ${fmt.toUpperCase()}`, other]); }
      for (const [label, name] of [['Download MP4', file], ['Download contact sheet', `sheet-${slug}.png`], ['Download soundtrack (WAV)', 'soundtrack.wav'], ...extras]) links.append(el('a', { class: 'btn', href: endpoint + '/renders/' + name, download: name, text: label }));
      const report = deliveryOf(file);
      queue.append(el('article', { class: 'card studio-download', 'data-render-file': file, 'data-render-mode': 'master' }, [el('h4', { text: `${file} · Master` }), el('video', { src: url, controls: true, preload: 'metadata', 'aria-label': `Rendered video ${file}` }), links,
        ...[report ? deliveryPanel(report, true) : uncheckedPanel(file)].filter(Boolean)]));
    }
    if (rightTabs?.current() === 'delivery') drawDelivery();
    v2?.jobs();
  }
  async function stopRender(job) { await book.stop(job.id, () => write(`/api/video-jobs/${job.id}/cancel`, {})); drawJobs(); }
  async function startRender(aspects, mode = 'master') {
    if (!await save()) throw Error(refusedWhy() || 'Fix the highlighted fields before rendering.');
    if (!aspects.length || aspects.some(a => !state.p.aspects.includes(a))) throw Error('Choose these aspects in the project fields first.');
    if (state.p.chapters?.length) { await loadPlan(); if (plan?.status !== 'approved') { drawJobs(); throw Error('Approve the shot plan first: a long video renders only after you approve it.'); } }
    for (const a of aspects) {
      const job = await write(endpoint + '/render', { aspect: a, mode });
      book.started(job);     // a long render that is already running answers with that job: one card per job
      rememberJobs(id, jobs); drawJobs();
    }
  }
  // The look-and-fix loop (S6, core/video_lookfix.py): its estimate first, then a job in the queue like a render.
  async function startLookFix(aspectChoice) {
    if (!await save()) throw Error(refusedWhy() || 'Fix the highlighted fields before Kairos looks at the video.');
    if (pages.features?.studio_model_probes) {       // who looks, why another cannot, and a Test (studioLookFix.js)
      const { askLookFix } = await import('/static/js/studioLookFix.js');
      const started = await askLookFix({ read: path => api(path, { toast: false }), write, endpoint, aspect: aspectChoice, features: pages.features, pick: v2?.pick() || null, openModels: () => go('settings') });
      if (started && !disposed) { jobs.push(started); rememberJobs(id, jobs); drawJobs(); }
      return;
    }
    const info = await api(endpoint + '/lookfix?aspect=' + encodeURIComponent(aspectChoice));
    if (!await confirmDialog({ title: 'Look and fix?', message: info.estimate.text + ' Nothing is published and no master is made.', confirmLabel: 'Start', danger: false })) return;
    const job = await write(endpoint + '/lookfix', { aspect: aspectChoice });
    jobs.push(job); rememberJobs(id, jobs); drawJobs();
  }
  async function startExport(aspectChoice, format, range = null) {
    if (!await save()) throw Error(refusedWhy() || 'Fix the highlighted fields before exporting.');
    if (format === 'gif' && range && range.end - range.start > 60) throw Error('A GIF holds at most 60 seconds. Set In and Out (I and O) around the part you want.');
    const job = await write(endpoint + '/render', { aspect: aspectChoice, format, ...(format === 'gif' && range ? { start: Math.round(range.start * 1000) / 1000, end: Math.round(range.end * 1000) / 1000 } : {}) });
    jobs.push(job); rememberJobs(id, jobs); drawJobs();
  }
  async function loadPlan() { plan = state.p.chapters?.length ? await api(endpoint + '/plan').catch(() => null) : null; }
  async function poll() {
    const asOf = book.now();
    try {
      const [latest, said] = await Promise.all([api(endpoint).catch(() => null), M.askJobs(jobs, jobId => api(`/api/video-jobs/${jobId}`, { toast: false }))]);
      if (disposed) return;
      if (latest && !state.dirty && !state.saving && latest.version > state.p.version) {   // an older answer, sent before a save, is not news
        state.undo = []; state.redo = []; state.p = latest; selected = Math.min(selected, latest.beats.length - 1);
        if (selectedClip && !M.findClip(state.p, selectedClip)) selectedClip = null;
        resources = await api(`${BASE}/videos/${id}/resources`);
        if (disposed) return;
        drawBeats(); drawInspector(); drawProject(); timing(); remount(); afterSave();
      }
      let jobChanged = false;
      for (const answer of said) if (book.take(answer, asOf)) jobChanged = true;
      if (jobChanged) {
        // A long render that just finished or stopped: refresh the stored renders and the disk use.
        if (jobs.some(j => j.kind === 'long')) { try { resources = await api(`${BASE}/videos/${id}/resources`); } catch { /* the next poll tries again */ } }
        drawJobs();
        // A shot's own video that just finished: its card shows it.
        if (jobs.some(j => j.kind === 'shot')) { await loadSegments(); drawShots(true); }
      }
      v2?.tick(); if (state.p.beats.some(b => b.kind === 'screen')) screens?.refresh();
    } catch (error) { if (!disposed) previewError.textContent = 'Refresh unavailable: ' + error.message; }
    finally { if (!disposed) pollTimer = setTimeout(poll, 3000); }
  }

  // -- 2.4.0: the approved video shell (studio_editor_v2; Designs/Studio - Editor/spec.md) --------------------------
  // Chat, Shot plan and Timeline under one top line, the prompt bar under each, the video or the inspector on the right.
  // Every part it shows is the editor's own (the preview, the timeline, the forms, the render queue); only the frame
  // around them is new.
  function buildV2() {
    const B = V.makeButtons(error => toast(error.message, 'error'));
    const features = pages.features || {};
    let section = ['chat', 'plan', 'tl'].includes(pages.section) ? pages.section : view.section || 'tl';
    let tab = view.inspectorTab || 'shot';
    const root = el('div', { class: 'stv', 'data-section': section });
    // A menu beside its button: over it when there is more room there (the tool row sits low), and always inside the page.
    function menu(anchor, ...rest) {
      const kept = root.scrollTop;
      P.menu(anchor, ...rest);
      root.scrollTop = kept;   // the menu takes the focus before it has its place
      placeMenu(anchor);
    }
    function placeMenu(anchor, most = 320) {
      const list = anchor.nextElementSibling, host = root.getBoundingClientRect(), at = anchor.getBoundingClientRect();
      const under = innerHeight - at.bottom - 14, over = at.top - Math.max(0, host.top) - 14, up = under < list.offsetHeight && over > under;
      list.style.maxHeight = Math.max(120, Math.min(most, up ? over : under)) + 'px';
      list.style.left = Math.max(8, Math.min(at.left - host.left, root.clientWidth - list.offsetWidth - 8)) + 'px';
      list.style.top = (up ? at.top - 6 - list.offsetHeight : at.bottom + 6) - host.top + root.scrollTop + 'px';
    }

    // The top line: back, the title (click to rename), the cut and its saving, the sections, undo, redo, Compare,
    // Delivery and Render.
    const title = el('h1', { class: 'stv-title', tabindex: '0', 'aria-description': 'Click to rename', text: state.p.title || 'Untitled video' });
    const rename = () => {
      const input = el('input', { class: 'stv-title-input', value: state.p.title, maxlength: 120, 'aria-label': 'Video title' });
      input.value = state.p.title;
      const done = keep => { if (keep && input.value.trim() && input.value !== state.p.title) { changed(p => { p.title = input.value.trim(); }); drawProject(); } input.replaceWith(title); title.textContent = state.p.title || 'Untitled video'; };
      input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); done(true); } if (event.key === 'Escape') { event.preventDefault(); done(false); } event.stopPropagation(); });
      input.addEventListener('blur', () => done(true), { once: true });
      title.replaceWith(input); input.focus(); input.select();
    };
    title.addEventListener('click', rename);
    title.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); rename(); } });
    const cutNo = el('span', { class: 'stv-cut-no' });
    const sectionButtons = {};
    const switcher = el('div', { class: 'stv-sections', role: 'tablist', 'aria-label': 'Sections' }, [['chat', 'Chat', 'chat'], ['plan', 'Shot plan', 'plan'], ['tl', 'Timeline', 'film']].map(([key, label, glyph]) => {
      const b = el('button', { type: 'button', role: 'tab', class: 'stv-section', 'data-section': key }, [V.icon(glyph), el('span', { text: label })]);
      b.addEventListener('click', () => setSection(key));
      sectionButtons[key] = b; return b;
    }));
    const undoB = B.iconBtn('undo', 'Undo', () => travel('undo', 'redo'), { title: 'Undo (Ctrl + Z)' });
    const redoB = B.iconBtn('redo', 'Redo', () => travel('redo', 'undo'), { title: 'Redo (Ctrl + Shift + Z)' });
    const pendingRun = () => review.runs.find(r => r.status === 'pending');
    const compareB = B.outline('Compare', async () => { const r = pendingRun(); if (r && await save()) pages.compare(r.id, aspect); }, { glyph: 'compare', title: 'Compare cuts' });
    const deliveryB = B.outline('Delivery', async () => { if (await save()) pages.delivery(); }, { glyph: 'delivery', title: 'Delivery check', disabled: !pages.delivery });
    const renderB = B.gold('Render', () => { if (section === 'chat') setSection('tl'); showTab('render'); });
    const top = el('div', { class: 'stv-top' }, [
      el('div', { class: 'stv-top-left' }, [B.iconBtn('back', 'Back to All videos', async () => { if (await save()) await back(); }), title,
        el('span', { class: 'stv-cut' }, [cutNo, status])]),
      switcher,
      el('div', { class: 'stv-top-right' }, [undoB, redoB, el('span', { class: 'stv-gap' }), compareB, deliveryB, renderB])]);

    // Shot frames: each shot's own thumbnail (the engine draws it), made one at a time and kept by its content.
    const thumbs = new Map(), waiting = [];
    let drawing = false, warmTimer = 0;
    const frameKey = beat => { const { name: _n, direction: _d, ...drawn } = beat; return aspect + JSON.stringify(drawn) + (state.p.look || ''); };
    function shotFrame(beat, { part = 0, ...opts } = {}) {
      const key = frameKey(beat) + (part ? '@' + part : '');
      const node = V.frame(thumbs.get(key), { ratio: aspect.replace(':', ' / '), ...opts });
      if (!thumbs.has(key)) { waiting.unshift([key, beat, node, part]); pump(); }
      return node;
    }
    frameOf = shotFrame;     // the opening and ending tiles draw while this shell is still being built
    // Every shot's frame, in order, for the timeline's colours.
    function warmFrames() {
      for (const beat of state.p.beats) { const key = frameKey(beat); if (!thumbs.has(key) && !waiting.some(w => w[0] === key)) waiting.push([key, beat, null]); }
      pump();
    }
    async function pump() {
      if (drawing || disposed) return;
      drawing = true;
      while (waiting.length && !disposed) {
        const [key, beat, node, part] = waiting.shift();
        if (!thumbs.has(key)) {
          try { thumbs.set(key, await thumbnail(beat, aspect, part)); } catch { thumbs.set(key, ''); }
          if (thumbs.get(key) && !part && !disposed) { const colour = await frameColour(thumbs.get(key)); if (colour && shotColours.get(beat.id) !== colour) { shotColours.set(beat.id, colour); refreshTimeline(); } }
        }
        if (thumbs.get(key) && node?.isConnected) node.style.backgroundImage = `url("${thumbs.get(key)}")`;
      }
      drawing = false;
    }
    // A shot's colour on the timeline: its frame's average, kept dark enough for light text.
    async function frameColour(src) {
      try {
        const image = new Image(); image.src = src; await image.decode();
        const c = document.createElement('canvas'); c.width = 8; c.height = 8; const g = c.getContext('2d'); g.drawImage(image, 0, 0, 8, 8);
        const d = g.getImageData(0, 0, 8, 8).data; let r = 0, gr = 0, b = 0;
        for (let i = 0; i < d.length; i += 4) { r += d[i]; gr += d[i + 1]; b += d[i + 2]; }
        const n = d.length / 4, k = Math.min(1, 92 / Math.max(1, Math.max(r, gr, b) / n));
        return `rgb(${Math.round(r / n * k)}, ${Math.round(gr / n * k)}, ${Math.round(b / n * k)})`;
      } catch { return ''; }
    }
    const shotName = (beat, index) => beat.name || M.beatLabel(beat) || `Shot ${index + 1}`;

    // -- Chat: the one chat of this video, Kip's turns from Ask Kairos.
    const chat = el('section', { class: 'stv-chat', 'aria-label': 'Chat' });
    // Cancel (studio_cancel): the Ask names its own run, so it can be stopped while the model works. Nothing is applied.
    const cancelAsk = B.outline('Cancel', async () => {
      if (!askRunId) return;
      // Said before the call: the cancelled run's own answer can come first, and its last word stays.
      const before = askStatus.textContent, now = 'Cancelling...';
      askStatus.textContent = now;
      try { await write(`${endpoint}/agent/runs/${askRunId}/cancel`, {}); }
      catch (error) { if (askStatus.textContent === now) askStatus.textContent = before; toast(error.message, 'error'); }
    }, { 'aria-label': 'Cancel this ask', 'data-act': 'cancel-ask', class: 'stv-btn stv-small' });
    const chatWorking = el('div', { class: 'stv-kip stv-working', hidden: true }, [el('div', { class: 'stv-kip-head' }, [V.kipMark(), el('span', { text: 'Kip' })]), askStatus, cancelAsk]);
    function changedShot(run) {
      for (const c of run.changes || []) {
        const m = /^beat:(.+)$/.exec(c.item || '');
        const index = m ? state.p.beats.findIndex(b => b.id === m[1]) : -1;
        if (index >= 0) return index;
      }
      return -1;
    }
    function drawChat() {
      const runs = [...review.runs].sort((a, b) => (a.created || 0) - (b.created || 0));
      chat.replaceChildren();
      if (!runs.length && !asking) chat.append(el('p', { class: 'stv-empty', text: 'Nothing yet. Ask Kip to change this video: what it changes shows here, each with its own undo.' }));
      for (const run of runs) {
        chat.append(el('div', { class: 'stv-you', 'data-run': run.id, text: run.request || 'Comments on the preview' }));
        const kip = el('div', { class: 'stv-kip', 'data-run': run.id, 'data-status': run.status }, [el('div', { class: 'stv-kip-head' }, [V.kipMark(), el('span', { text: 'Kip' })])]);
        if (run.reply) kip.append(el('p', { class: 'stv-reply', text: run.reply }));
        if (run.error) kip.append(el('p', { class: 'stv-reply studio-error', text: run.error }));
        if (run.changes?.length && run.status !== 'pending' && run.status !== 'applied') kip.append(el('p', { class: 'stv-meta', text: RUN_STATUS[run.status] || run.status }));
        const index = changedShot(run);
        if (index >= 0) {
          const beat = state.p.beats[index];
          kip.append(el('div', { class: 'stv-shot-card' }, [shotFrame(beat), el('div', { class: 'stv-shot-card-line' }, [
            el('span', { class: 'stv-ell' }, [el('span', { class: 'stv-no', text: V.pad(index + 1) }), shotName(beat, index)]),
            B.outline('Open', () => { selectBeat(index, { seek: true }); setSection('tl'); showTab('shot'); }, { class: 'stv-btn stv-small', 'aria-label': `Open shot ${index + 1} in the timeline` })])]));
        }
        if (run.status === 'pending' && features.studio_compare) kip.append(G.beforeAfter({ read: path => api(path, { toast: false }), endpoint, runId: run.id, aspect, save, refusedWhy,
          label: pair => pair.kind === 'film' ? 'Whole film' : pair.kind === 'clip' ? `Clip ${pair.id}` : (i => i >= 0 ? `Shot ${i + 1}` : `New shot ${pair.id}`)(state.p.beats.findIndex(b => b.id === pair.id)) }));
        if (run.status === 'pending') kip.append(el('div', { class: 'stv-actions' }, [
          B.gold('Apply', () => runAction(run.id, 'apply'), { glyph: 'check', 'aria-label': `Apply: ${run.request || 'comments'}` }),
          B.outline('Discard', () => runAction(run.id, 'discard'), { 'aria-label': `Discard: ${run.request || 'comments'}` })]));
        if (run.status === 'applied') kip.append(el('div', { class: 'stv-actions' }, [B.outline('Undo', () => runAction(run.id, 'undo'), { glyph: 'undo', 'aria-label': `Undo Kip's change: ${run.request || 'comments'}` })]));
        chat.append(kip);
      }
      const recorded = screens?.chatCard(); if (recorded) chat.append(recorded);
      chatWorking.hidden = !asking && !askStatus.textContent;
      cancelAsk.hidden = !(asking && askRunId && features.studio_cancel);
      chat.append(chatWorking);
      chat.scrollTop = chat.scrollHeight;
      compareB.disabled = !(features.studio_compare && pages.compare && pendingRun());
    }

    // -- Shot plan: one row per shot; drag to reorder.
    const planCount = el('span', { class: 'stv-plan-count' });
    const planActions = el('div', { class: 'stv-actions' });
    const planNotice = el('div', { class: 'stv-plan-notice', hidden: true });
    const planRows = el('div', { class: 'stv-plan-rows', role: 'list', 'aria-label': 'Shots' });
    const planSection = el('section', { class: 'stv-plan', 'aria-label': 'Shot plan' }, [el('div', { class: 'stv-plan-head' }, [planCount, planActions]), planNotice, planRows]);
    function addShot() {
      if (state.p.beats.length >= maxBeats(state.p)) throw Error(`A video can have at most ${maxBeats(state.p)} shots.`);
      changed(p => p.beats.splice(selected + 1, 0, { id: beatId(), kind: 'statement', text: '', bars: 1 }));
      selectBeat(selected + 1);
    }
    function drawPlan() {
      const clipsNow = clipList();
      planCount.textContent = `${state.p.beats.length} ${state.p.beats.length === 1 ? 'shot' : 'shots'} · ${V.clockText(total())}`;
      planActions.replaceChildren(B.outline('Shot', addShot, { glyph: 'plus', 'aria-label': 'Add a shot' }));
      // Approve: today's shot plan approval (a long video in chapters renders only after it).
      if (state.p.chapters?.length && plan?.status !== 'approved') planActions.append(B.outline('Approve', approvePlan, { glyph: 'check', class: 'stv-btn stv-approve', 'aria-label': 'Approve the shot plan' }));
      const said = offers?.notice(), marks = offers?.marks(); planNotice.replaceChildren(...(said ? [said] : [])); planNotice.hidden = !said;
      planRows.replaceChildren(...state.p.beats.map((beat, index) => {
        const on = !selectedClip && index === selected, mark = marks?.(beat, index);
        const rowNode = el('button', { type: 'button', class: 'stv-plan-row' + (on ? ' on' : '') + (mark?.on ? ' marked' : ''), role: 'listitem', draggable: 'true', 'data-index': index, 'aria-current': on ? 'true' : 'false',
          'aria-label': `Shot ${index + 1}: ${shotName(beat, index)}, ${mark ? mark.node.textContent + ', ' : ''}${V.clockText(clipsNow[index]?.seconds)}`, ...(clockNow()?.beats[index] ? { title: M.shotRangeWords(clockNow().beats[index]) } : {}) }, [
          el('span', { class: 'stv-grip', title: 'Drag to reorder' }, [V.icon('grip')]), shotFrame(beat, { cls: 'stv-plan-frame' }),
          el('span', { class: 'stv-plan-text' }, [el('span', { class: 'stv-plan-name' }, [el('span', { class: 'stv-no', text: V.pad(index + 1) }), shotName(beat, index)]),
            el('span', { class: 'stv-plan-dir', text: beat.direction || '' })]),
          ...(mark ? [mark.node] : []), el('span', { class: 'stv-len', text: V.clockText(clipsNow[index]?.seconds) })]);
        rowNode.addEventListener('click', () => { selectBeat(index, { seek: true }); showTab('shot'); });
        rowNode.addEventListener('dragstart', event => { event.dataTransfer.setData('text/plain', String(index)); rowNode.classList.add('dragging'); });
        rowNode.addEventListener('dragend', () => rowNode.classList.remove('dragging'));
        rowNode.addEventListener('dragover', event => event.preventDefault());
        rowNode.addEventListener('drop', event => { event.preventDefault(); const from = Number(event.dataTransfer.getData('text/plain')); if (Number.isInteger(from)) move(from, index); });
        rowNode.addEventListener('keydown', event => { if (event.altKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) { event.preventDefault(); event.stopPropagation(); move(index, index + (event.key === 'ArrowUp' ? -1 : 1)); } });
        return rowNode;
      }));
    }

    // -- Timeline: the preview, the transport, the tools and the timeline itself.
    const playB = el('button', { type: 'button', class: 'stv-play', 'aria-label': 'Play', title: 'Play or pause (Space)' }, [V.icon('play')]);
    playB.addEventListener('click', () => togglePlay());
    const aspectButtons = el('span', { class: 'stv-aspects', role: 'group', 'aria-label': 'Preview format' });
    function drawAspects() {
      aspectButtons.replaceChildren(...(state.p.aspects.length > 1 ? state.p.aspects : ['16:9', '9:16']).map(a => B.pill(a, a === aspect, () => setAspect(a), { 'aria-label': `Preview ${a}` })));
    }
    const loopB = B.iconBtn('loop', 'Loop', () => { looping = !looping; drawToggles(); }, { 'aria-pressed': String(looping) });
    const soundB = B.iconBtn('sound', 'Play the soundtrack', () => { soundToggle.click(); drawToggles(); }, { 'aria-pressed': String(soundOn) });
    const guidesB = B.iconBtn('guides', 'Guides', () => { run('guides'); drawToggles(); }, { title: 'Safe area guides (G)' });
    const noteB = B.iconBtn('note', 'Add a note', () => { run('comment'); drawToggles(); }, { title: 'Add a note: click the preview (C)' });
    function drawToggles() {
      loopB.setAttribute('aria-pressed', String(looping)); soundB.setAttribute('aria-pressed', String(soundOn));
      guidesB.setAttribute('aria-pressed', String(!!panes.guides)); noteB.setAttribute('aria-pressed', String(!!commenting));
      snapB.setAttribute('aria-pressed', String(!!panes.snap)); rippleB.setAttribute('aria-pressed', String(!!panes.ripple));
    }
    const cursorLine = el('span', { class: 'stv-cursor-line stv-faint', 'aria-live': 'off', 'data-cursor': '' });
    const loupeNode = el('div', { class: 'stv-loupe', role: 'status', hidden: true, 'aria-label': 'Trim loupe' });
    function drawLoupe(info) {
      if (!info) { loupeNode.hidden = true; return; }
      const w = M.loupeWords(info, clockInfo?.fps || state.p.fps || 30);
      loupeNode.replaceChildren(el('strong', { text: w.line }), el('span', { text: `${w.length} · ${w.change}` }));
      const host = root.getBoundingClientRect();
      loupeNode.style.left = Math.max(8, Math.min(info.x - host.left + 14, host.width - 190)) + 'px'; loupeNode.style.top = Math.max(8, info.y - host.top - 62) + 'px';
      loupeNode.hidden = false;
    }
    const transportBar = el('div', { class: 'stv-transport' }, [
      el('div', { class: 'stv-transport-left' }, [B.iconBtn('start', 'Go to the start', () => run('start'), { title: 'Go to the start (Home)' }),
        B.iconBtn('frameBack', 'One frame back', () => run('back-1'), { title: 'One frame back (Left)' }), playB,
        B.iconBtn('frameForward', 'One frame forward', () => run('forward-1'), { title: 'One frame forward (Right)' }),
        B.iconBtn('end', 'Go to the end', () => run('end'), { title: 'Go to the end (End)' }), clock, rateBadge, cursorLine]),
      el('div', { class: 'stv-transport-right' }, [aspectButtons, el('span', { class: 'stv-gap' }), loopB, soundB, guidesB, noteB])]);
    // Trim: the chosen shot ends at the playhead. Split: it becomes two shots at the playhead (a clip splits as today).
    // Replace: a new picture for a picture shot.
    function shotAtPlayhead() {
      const c = clipList()[selected];
      if (!c) throw Error('Choose a shot first.');
      if (state.p.beats[selected].say) throw Error('This shot is narrated: its line sets its length.');
      if (!(time > c.start + .05 && time < c.end - .05)) throw Error(`Move the playhead inside shot ${selected + 1} first.`);
      const bpm = state.p.bpm || 120;
      return { c, first: Math.round((time - c.start) * bpm / 240 * 2) / 2 };
    }
    function trimShot() {
      if (selectedClip) throw Error('Trim works on a shot. Drag a clip\'s edge to trim it.');
      const { first } = shotAtPlayhead();
      if (first < .5) throw Error('A shot lasts at least half a bar.');
      changed(p => { p.beats[selected].bars = first; }); drawInspector();
    }
    function splitShot() {
      if (selectedClip) return run('split');
      const { first } = shotAtPlayhead(), beat = state.p.beats[selected], rest = beat.bars - first;
      if (first < .5 || rest < .5) throw Error('Each part needs at least half a bar.');
      if (state.p.beats.length >= maxBeats(state.p)) throw Error(`A video can have at most ${maxBeats(state.p)} shots.`);
      changed(p => { const b = p.beats[selected]; b.bars = first; p.beats.splice(selected + 1, 0, { ...clone(b), id: beatId(), bars: rest }); });
      selectBeat(selected + 1);
    }
    const replaceInput = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', hidden: true, 'aria-label': 'Replace the shot\'s image' });
    replaceInput.addEventListener('change', () => upload(replaceInput, async result => {
      resources.assets = [...new Set([...resources.assets, result.asset])];
      const targetId = state.p.beats[selected].id;
      changed(p => { const b = p.beats.find(x => x.id === targetId); if (b) b.image = result.asset; }); drawInspector();
    }));
    function replaceShot() {
      if (selectedClip) throw Error('Replace swaps a shot\'s picture. Choose a shot first.');
      if (!['image', 'split', 'logo'].includes(state.p.beats[selected].kind)) throw Error('Replace swaps the picture of an image, split or logo shot.');
      replaceInput.click();
    }
    const overlayB = B.outline('Overlay', event => menu(event.currentTarget, 'Add an overlay', [['text', 'Text'], ['image', 'Image'], ['shape', 'Shape'], ['sound', 'Sound']].map(([value, name]) => ({ value, name })),
      item => guarded(() => addClip(item.value))), { glyph: 'plus', 'aria-label': 'Add an overlay at the playhead' });
    const snapB = B.iconBtn('magnet', 'Snapping', () => { run('snap'); drawToggles(); });
    const rippleB = B.iconBtn('ripple', 'Ripple delete', () => run('ripple'), { title: 'Ripple: deleting a clip closes the gap on its track' });
    // The rest of the old tool bar: the work area, an empty track, each track's own controls (the lane heads are hidden on a
    // narrow page) and the shortcuts list. A phone shows no tracks.
    const toolsB = B.iconBtn('more', 'More timeline tools', event => {
      const anchor = event.currentTarget, tracks = M.tracksOf(state.p);
      menu(anchor, 'More timeline tools', M.timelineMenu({ inPoint: view.inPoint, outPoint: view.outPoint, total: total(), tracks, showTracks: !matchMedia('(max-width: 760px)').matches }), item => guarded(() => {
        if (item.value === 'add-overlay' || item.value === 'add-audio') return void addTrack(item.value.slice(4));
        if (item.value !== 'track') return run(item.value);
        const track = M.tracksOf(state.p).find(t => t.id === item.track);
        if (track) menu(anchor, `Track ${track.name}`, M.trackMenu(track), ({ value }) => guarded(() => value === 'rename' ? timeline.rename(track.id) : trackAction(track.id, value)));
      }));
    }, { 'aria-haspopup': 'menu' });
    const chapterB = B.iconBtn('chapter', 'Add a chapter here', () => { if (!selectedClip) setChapter(true); });
    const zoomRange = el('input', { type: 'range', class: 'stv-range', min: 0, max: 100, step: 1, 'aria-label': 'Zoom' });
    const zoomBase = () => M.fitZoom(total(), timeline.width() || 900);
    const zoomPaint = () => { const z = Math.max(0, Math.min(100, Math.log(view.zoom / zoomBase()) / Math.log(32) * 100)); zoomRange.value = z; zoomRange.style.setProperty('--fill', z + '%'); };
    zoomRange.addEventListener('input', () => { view.fit = false; view.zoom = zoomBase() * Math.pow(32, Number(zoomRange.value) / 100); zoomRange.style.setProperty('--fill', zoomRange.value + '%'); refreshTimeline(); timeline.keep(time); });
    const tools = el('div', { class: 'stv-tools' }, [
      el('div', { class: 'stv-tools-left' }, [B.outline('Trim', trimShot, { glyph: 'trim', title: 'Trim: the chosen shot ends at the playhead' }),
        B.outline('Split', splitShot, { glyph: 'split', title: 'Split at the playhead (S)' }), B.outline('Replace', replaceShot, { glyph: 'replace', title: 'Replace the shot\'s picture' }), replaceInput,
        overlayB, el('span', { class: 'stv-pair' }, [snapB, rippleB, chapterB, toolsB])]),
      el('div', { class: 'stv-tools-right' }, [B.iconBtn('zoomOut', 'Zoom out', () => { run('zoom-out'); zoomPaint(); }), zoomRange,
        B.iconBtn('plus', 'Zoom in', () => { run('zoom-in'); zoomPaint(); }), B.pill('Fit', false, () => { run('zoom-fit'); zoomPaint(); }, { class: 'stv-pill stv-outline' })])]);
    const preview = el('div', { class: 'stv-preview' }, [stage]);
    const timelineCard = el('div', { class: 'stv-timeline' }, [tools, timeline.node]);
    const tl = el('section', { class: 'stv-tl', 'aria-label': 'Timeline' }, [preview, previewError, previewNote, transportBar, soundNote, timelineCard]);

    // -- The prompt bar: what is typed in any section goes to this video's one chat.
    const box = el('textarea', { class: 'stv-prompt-input', rows: 1, maxlength: 4000, 'aria-label': 'Message Kip about this video' });
    const mic = B.iconBtn('mic', 'Dictate', null);
    const sendB = el('button', { type: 'button', class: 'stv-send', 'aria-label': 'Send', title: 'Send (Enter)' }, [V.icon('send')]);
    // The model button: Home's, with its card of every connection's newest models and All models (the boards draw
    // "Opus 5.5 Medium" here). Until a pick, the account's default connection: the one Ask Kairos uses (review.connection).
    const modelCard = createStudioModel({ id: 'stv-model-btn', label: 'Model for Ask Kairos', placement: 'up', clear: () => prompt,
      connections: () => modelChoices, unread: () => modelsUnread, onRetry: () => readModels(true),
      get: () => { const own = modelChoices.find(c => c.name === review.connection) || modelChoices.find(c => c.default); return modelPick || (own ? { endpoint_id: own.id } : null); },
      set: binding => { modelPick = binding; try { localStorage.setItem(MODEL_KEY, JSON.stringify(binding)); } catch { /* kept for this visit */ } modelCard.paint(); switchNote?.show(binding); },
      onSetup: () => go('settings') });
    modelCard.wrap.classList.add('stv-model-pick');
    // Row 17 (studio_switch): switching models says what is sent and never sent, over the prompt bar.
    const switchNote = features.studio_switch ? G.switchNote({ read: path => api(path, { toast: false }), endpoint }) : null;
    // A failed read is not "no model connected": the button says so and offers Try again, never the setup guide.
    let modelsUnread = false;
    const readModels = again => api('/api/models/choices', { toast: false, ...(again ? { cache: 'no-store' } : {}) }).then(list => { modelChoices = list || []; modelsUnread = false; }, () => { modelsUnread = !modelChoices.length; })
      .then(() => { if (!disposed) modelCard.paint(); });
    readModels();
    const more = B.iconBtn('plus', 'More', event => menu(event.currentTarget, 'More', [
      { value: 'note', name: commenting ? 'Stop adding notes' : 'Add a note on the preview' },
      ...(openComments().length ? [{ value: 'notes', name: `Send ${openComments().length} ${openComments().length === 1 ? 'note' : 'notes'} to Kip` }] : []),
      { value: 'chat', name: 'Open in Chats' }], ({ value }) => guarded(async () => {
      if (value === 'note') { run('comment'); drawToggles(); }
      if (value === 'notes') { setSection('chat'); await askKairos({ commentsOnly: true }); }
      if (value === 'chat') { ask.value = box.value; await openChat(); }
    })));
    // No Voice chat button in Studio's prompt bar (decided 2026-12-19): Dictate and Send only.
    async function sendPrompt() {
      const text = box.value.trim();
      if (!text) { box.focus(); return; }
      ask.value = text; setSection('chat');
      box.value = ''; sizeBox();
      try { await askKairos(); } catch (error) { if (!box.value) box.value = text; sizeBox(); throw error; }
    }
    sendB.addEventListener('click', () => guarded(sendPrompt));
    const sizeBox = () => { box.style.height = 'auto'; box.style.height = Math.min(box.scrollHeight, 180) + 'px'; sendB.setAttribute('aria-disabled', String(!box.value.trim())); };
    box.addEventListener('input', sizeBox);
    box.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); guarded(sendPrompt); } });
    let recorder = null, micStarting = false, micGone = false;
    stopMic();   // only one microphone, should this bar ever be built again
    stopMic = () => { micGone = true; recorder?.cancel?.(); recorder = null; };
    const micReset = () => { recorder = null; mic.classList.remove('recording', 'busy'); mic.setAttribute('aria-pressed', 'false'); mic.disabled = false; mic.title = 'Dictate'; };
    mic.addEventListener('click', () => guarded(async () => {
      const VI = await import('/static/js/voiceInput.js');
      if (recorder) {
        const active = recorder; recorder = null;
        mic.classList.replace('recording', 'busy'); mic.disabled = true; mic.title = 'Transcribing...';
        try {
          const blob = await active.stop();
          const text = blob ? await VI.transcribeBlob(blob) : '';
          if (disposed) return;
          if (text) { box.value = box.value.trim() ? `${box.value.trim()} ${text}` : text; sizeBox(); box.focus(); } else toast('No speech was picked up.', 'error');
        } finally { micReset(); }
        return;
      }
      if (micStarting) return;   // a second press while it starts would open a second microphone
      micStarting = true;
      try {
        const speech = await VI.getSpeechStatus();
        if (micGone) return;
        if (!speech?.engine_available) throw Error('Speech recognition is not available in this build.');
        if (!speech.active_model) throw Error('No speech model downloaded yet. Add one in Settings > Models and voice > Speech and voice.');
        const active = VI.createRecorder({});
        await active.start();
        if (micGone) { active.cancel?.(); return; }
        recorder = active; mic.classList.add('recording'); mic.setAttribute('aria-pressed', 'true'); mic.title = 'Stop and add the words';
      } finally { micStarting = false; }
    }));
    // Row 29 (studio_scoped_edits): what Kip may change. Chat starts on the whole film (which Kip never saves on its own);
    // the other sections start on this shot. A pick stays for the visit; the work area decides whether a range can be used.
    const scopeChoices = () => M.scopeChoices({ hasRange: Number.isFinite(view.inPoint) || Number.isFinite(view.outPoint), hasShot: !!state.p.beats[selected] });
    const scope = features.studio_scoped_edits ? G.scopePick({ menu, choices: scopeChoices, get: () => view.scope || (section === 'chat' ? 'film' : 'shot'), set: id => { view.scope = id; } }) : null;
    const prompt = el('div', { class: 'stv-prompt' }, [...(switchNote ? [switchNote.node] : []), box, el('div', { class: 'stv-prompt-row' }, [
      el('div', { class: 'stv-prompt-left' }, [more, modelCard.wrap, ...(scope ? [scope.node] : [])]), el('div', { class: 'stv-prompt-right' }, [mic, sendB])])]);

    // -- The right panel: the video (Chat) or the inspector (Shot, Project, Assets, Render, History).
    const side = el('aside', { class: 'stv-side' });
    const tabButtons = {};
    const tabList = el('div', { class: 'stv-tabs', role: 'tablist', 'aria-label': 'Inspector' }, [['shot', 'Shot'], ['project', 'Project'], ['assets', 'Assets'], ['render', 'Render'], ['history', 'History']].map(([key, label]) => {
      const b = el('button', { type: 'button', role: 'tab', class: 'stv-tab', 'data-tab': key, text: label });
      b.addEventListener('click', () => showTab(key));
      tabButtons[key] = b; return b;
    }));
    let moreOpen = false;      // a screen shot's further fields, as last left
    const shotBody = el('div', { class: 'stv-body stv-shot' });
    // The Render tab as drawn on the Timeline, Render board (studioGaps.js renderPanel); the editor's own render tools stay
    // under "More render tools".
    const renderTab = G.renderPanel({ read: path => api(path, { toast: false }), post: (path, body) => write(path, body), endpoint, features, legacy: queue, id, version: () => state.p.version,
      report: error => toast(error.message, 'error'), aspects: () => state.p.aspects, jobs: () => jobs, files: () => finishedFiles(), deliveryOf, total,
      make: (mode, aspects) => startRender(aspects || state.p.aspects, mode), exportAs: (a, format) => startExport(a, format),
      cancel: stopRender,
      openDelivery: pages.delivery ? async () => { if (await save()) pages.delivery(); } : null,
      openPlan: pages.plan ? async (draftId, planId) => { if (await save()) pages.plan(draftId, planId); } : null,
      reload: async () => { await takeProject(); } });
    const bodies = { shot: shotBody, project: el('div', { class: 'stv-body' }, [projectPanel]), assets: el('div', { class: 'stv-body' }, [assetsPanel]),
      render: el('div', { class: 'stv-body' }, [renderTab.node]), history: el('div', { class: 'stv-body' }, [historyHost]) };
    const videoBody = el('div', { class: 'stv-body stv-video' });
    function setChapter(on) {
      const beat = state.p.beats[selected], chapter = (state.p.chapters || []).find(ch => ch.start === beat.id);
      if (!!chapter === on) return;
      changed(p => {
        const order = new Map(p.beats.map((b, i) => [b.id, i]));
        let next = (p.chapters || []).filter(ch => ch.start !== beat.id);
        if (on) next.push({ id: 'c' + crypto.randomUUID().replaceAll('-', '').slice(0, 10), title: beat.name || M.beatLabel(beat) || `Chapter ${next.length + 1}`, start: beat.id });
        next = next.sort((a, b) => order.get(a.start) - order.get(b.start));
        if (next.length) p.chapters = next; else delete p.chapters;
      });
      drawInspector(); drawPlan();
    }
    function setShot(key, value, group = key) {
      changed(p => { const b = p.beats[selected]; if (value === '' || value === null || value === undefined) delete b[key]; else b[key] = value; }, true, `beats[${selected}].${key}.${group}`);
    }
    // The shot's test frames stay on screen while the shot and the saved cut stay as they were; an edit or a save drops them.
    function testFramesFor(beat) {
      const key = `${beat.id}@${state.p.version}@${state.dirty ? 'unsaved' : 'saved'}@${aspect}`;
      for (const k of framesKept.keys()) if (!k.startsWith(beat.id + '@')) framesKept.delete(k);
      if (!framesKept.has(key)) { framesKept.clear(); framesKept.set(key, G.testFrames({ read: path => api(path, { toast: false }), endpoint, beatId: beat.id, aspect, save, refusedWhy })); }
      return framesKept.get(key);
    }
    // -- the Shot tab after a save --
    // The saved cut's frames, in a tab with fields: one being typed in is never drawn anew (its next letters would be lost, or
    // act as the editor's keys), and an open menu stays open. The tab is then drawn when the person has left them.
    let shotWaits = false;
    const shotShows = () => !disposed && tab === 'shot' && section !== 'chat';
    function refreshShotTab() {
      const held = document.activeElement;
      shotWaits = shotBody.contains(held) && (held.matches('input, textarea, select') || !!held.closest('.stu-menu'));
      if (!shotWaits) drawShotTab();
    }
    shotBody.addEventListener('focusout', event => {
      if (shotWaits && (!shotBody.contains(event.relatedTarget) || event.target.closest?.('.stu-menu'))) setTimeout(() => { if (shotWaits && shotShows()) refreshShotTab(); }, 0);
    });
    // -- end the Shot tab after a save --
    function drawShotTab() {
      shotWaits = false;
      const found = selectedClip && M.findClip(state.p, selectedClip);
      tabButtons.shot.textContent = found ? 'Clip' : 'Shot';
      if (found) { shotBody.replaceChildren(inspector); inspector.hidden = false; V.shotWords(inspector); return; }
      const beat = state.p.beats[selected], index = selected, c = clipList()[selected];
      if (!beat) return;
      const name = el('input', { class: 'stv-input stv-name', value: beat.name || '', placeholder: M.beatLabel(beat) || `Shot ${index + 1}`, maxlength: 60, 'aria-label': 'Shot name' });
      name.value = beat.name || '';
      name.addEventListener('input', () => { setShot('name', name.value); drawPlan(); });
      const chooseKind = event => { const anchor = event.currentTarget, kept = root.scrollTop, grid = kindMenu(anchor, kindsFor(beat.kind), beat.kind, setKind); placeMenu(anchor, 420); grid.focus(); root.scrollTop = kept; };
      const kindB = offers ? B.outline(kindOf(beat), chooseKind, { class: 'stv-btn stv-small', glyph: kindIcon(beat.kind), 'aria-label': `Kind: ${kindOf(beat)}`, 'aria-haspopup': 'menu' }) : B.outline(beat.kind[0].toUpperCase() + beat.kind.slice(1), event => menu(event.currentTarget, 'Kind of shot', kindsFor(beat.kind).map(k => ({ value: k, name: k, on: k === beat.kind })), item => setKind(item.value)), { class: 'stv-btn stv-small', glyph: beat.kind === 'screen' ? 'screen' : 'image', 'aria-label': `Kind: ${beat.kind}` });
      const bars = V.stepper('Bars', beat.bars, .5, step => { const next = Math.max(.5, Math.min(8, beat.bars + step)); if (next !== beat.bars) { setShot('bars', next); drawInspector(); } });
      const [push, pushOut] = V.slider('Push in', beat.push ?? 0, { min: 0, max: .5, step: .01, words: v => `${Math.round(v * 100)}%` }, v => setShot('push', v || ''));
      const [hold, holdOut] = V.slider('Hold title', beat.hold_title ?? 0, { min: 0, max: 4, step: .1, words: v => `${v.toFixed(1)} s` }, v => setShot('hold_title', v || ''));
      const direction = el('textarea', { class: 'stv-input', rows: 2, maxlength: 300, 'aria-label': 'Direction' }); direction.value = beat.direction || '';
      direction.addEventListener('input', () => { setShot('direction', direction.value); drawPlan(); });
      const say = el('textarea', { class: 'stv-input', rows: 2, maxlength: 400, 'aria-label': 'Narration (the line spoken over this shot)' }); say.value = beat.say || '';
      say.addEventListener('input', () => {
        const value = say.value, toggles = beat.kind === 'story' && !!beat.say !== !!value;
        changed(p => {
          const b = p.beats[selected];
          if (value) b.say = value; else delete b.say;
          if (toggles && !value) { delete b.speaker; delete b.gap; b.hold ??= 1.2; }
          if (toggles && value) delete b.hold;
        }, true, `beats[${selected}].say`);
        if (toggles) { drawInspector(); shotBody.querySelector('[aria-label^="Narration"]')?.focus(); }
      });
      const chapter = !!(state.p.chapters || []).find(ch => ch.start === beat.id);
      const ambience = beat.sound?.ambience && beat.sound.ambience !== 'none' ? beat.sound.ambience : 'Original mix';
      const head = el('div', { class: 'stv-shot-head' }, [el('span', { class: 'stv-no', text: V.pad(index + 1) }), name]);
      const footRow = () => el('div', { class: 'stv-foot' }, [el('div', { class: 'stv-foot-row' }, [
        B.wide('Look and fix', () => startLookFix(aspect), { glyph: 'sparkle', title: 'Kip makes a workprint, looks at it, fixes what matters and re-renders only the changed shots' }),
        B.iconBtn('duplicate', 'Duplicate shot', () => duplicateBeat(), { class: 'stv-icon stv-icon-36', title: 'Duplicate shot (Ctrl + D)' }),
        B.iconBtn('delete', 'Delete shot', () => deleteBeat(), { class: 'stv-icon stv-icon-36', title: 'Delete shot (Delete)' })]),
        ...(section === 'plan' ? [B.wide('Open timeline', () => setSection('tl'), { glyph: 'film', gold: true })] : [])]);
      const screenMore = (...above) => { const node = el('details', { class: 'stv-more-tools', open: moreOpen }, [el('summary', { class: 'stv-btn stv-small', text: 'More' }), ...above, inspector]); node.open = moreOpen; node.addEventListener('toggle', () => { moreOpen = node.open; }); return node; };
      const sideFrame = section === 'plan' ? [shotFrame(beat, { badge: V.clockText(c?.seconds), cls: 'stv-side-frame' })] : [], kindRow = V.row('Kind', kindB);
      const directionField = el('label', { class: 'stv-field' }, ['Direction', direction]), narrationField = el('label', { class: 'stv-field' }, ['Narration', say]);
      const timingRows = () => [V.row('Bars', beat.say ? el('span', { class: 'stv-meta', text: 'Set by its line' }) : bars), V.row('Push in', push, pushOut), V.row('Hold title', hold, holdOut),
        ...(clockNow()?.beats[index] ? [V.row('Frames', el('span', { class: 'stv-frames-range', 'data-frames': '', text: M.shotRangeWords(clockNow().beats[index]) }))] : [])];
      const lastRows = () => [V.row('Audio', el('span', { class: 'stv-btn stv-small stv-static' }, [V.icon('sound'), el('span', { text: ambience })])), V.row('Starts a chapter', V.toggle('Starts a chapter', chapter, on => setChapter(on))),
        ...(features.studio_compare ? [testFramesFor(beat)] : [])];
      const parts = { head, frame: sideFrame, plan: section === 'plan', kind: kindRow, direction: directionField, narration: narrationField, foot: footRow };
      let recorded = screens?.panel({ ...parts, more: screenMore() });
      if (!recorded && offers) {
        const line = el('input', { class: 'stv-input', maxlength: 100, 'aria-label': beat.kind === 'end' ? 'Link' : 'Line' }); line.value = beat.sub || '';
        line.addEventListener('input', () => setShot('sub', line.value));
        recorded = offers.panel({ ...parts, words: line, more: screenMore(...timingRows(), directionField, ...lastRows()) });
      }
      if (recorded) { shotBody.replaceChildren(...recorded); inspector.hidden = false; V.shotWords(inspector); return; }
      shotBody.replaceChildren(
        ...sideFrame, head, kindRow, ...timingRows(), el('div', { class: 'stv-fields' }, [directionField, narrationField]), ...lastRows(),
        el('div', { class: 'stv-more' }, [inspector]),
        footRow());
      inspector.hidden = false; V.shotWords(inspector);
    }
    function drawVideo() {
      const beat = state.p.beats[selected] || state.p.beats[0];
      const running = jobs.filter(j => /^rendering (\d+)\/(\d+)/.test(j.status || '') || j.status === 'queued' || j.status === 'starting');
      const pct = running.map(j => /^rendering (\d+)\/(\d+)/.exec(j.status)).filter(Boolean).map(m => Math.round(Number(m[1]) / Number(m[2]) * 100))[0];
      const files = finishedFiles(), report = files.length ? deliveryOf(files[files.length - 1]) : null;
      const checks = report?.checks || [], passed = checks.filter(c => c.ok).length, problems = checks.length - passed;
      const swatch = el('span', { class: 'stv-swatch' });
      const named = lookName(state.p, looks) || 'Default';
      const styleB = B.outline(named, () => { setSection('tl'); showTab('project'); }, { class: 'stv-btn stv-small', 'aria-label': `Style: ${named}` });
      styleB.prepend(swatch);
      lookTokens(state.p).then(data => { swatch.style.background = data.variables['--ds-accent'] || data.variables['--ds-bg']; }).catch(() => {});
      const hostWords = renderTab.hostWords();
      videoBody.replaceChildren(shotFrame(beat, { badge: `Cut ${state.p.version || 1}`, cls: 'stv-side-frame' }),
        ...(hostWords?.rendering ? [el('p', { class: 'stv-host-line', 'data-state': 'rendering', role: 'status', text: hostWords.rendering })] : []),
        ...(running.length ? [el('div', { class: 'stv-progress-line' }, [el('span', { text: 'Rendering' }), el('span', { class: 'stv-dim', text: Number.isFinite(pct) ? `${pct}%` : 'Waiting' })]),
          el('span', { class: 'stv-bar', 'aria-hidden': 'true' }, [el('span', { style: `width:${pct || 0}%` })])] : []),
        V.row('Length', el('span', { text: V.clockText(total()) })), V.row('Shots', el('span', { text: String(state.p.beats.length) })),
        V.row('Format', el('span', { text: state.p.aspects.join(' · ') })),
        V.row('Style', styleB),
        V.row('Delivery', el('span', { text: renderTab.statusOf(files[files.length - 1])?.label || (!report ? 'Not checked' : problems ? `${problems} ${problems === 1 ? 'problem' : 'problems'} · ${passed} passed` : `${passed} passed`) })),
        el('div', { class: 'stv-foot' }, [B.wide('Shot plan', () => setSection('plan'), { glyph: 'plan' }), B.wide('Open timeline', () => setSection('tl'), { glyph: 'film', gold: true })]));
    }
    function showTab(key) {
      tab = view.inspectorTab = key;
      for (const [k, b] of Object.entries(tabButtons)) { b.setAttribute('aria-selected', String(k === key)); b.tabIndex = k === key ? 0 : -1; }
      drawSide();
      if (key === 'assets') drawAssets();
      if (key === 'history') drawHistory();
      if (key === 'render') { drawJobs(); renderTab.draw(); renderTab.refresh(); }
    }
    function drawSide() {
      if (section === 'chat') { side.setAttribute('aria-label', 'The video'); side.replaceChildren(videoBody); drawVideo(); return; }
      side.setAttribute('aria-label', 'Inspector');
      side.replaceChildren(tabList, bodies[tab]);
      for (const panel of [projectPanel, assetsPanel, queue]) panel.hidden = false;
      if (tab === 'shot') drawShotTab();
    }

    // -- Sections and layout.
    const main = el('div', { class: 'stv-main' });
    const grid = el('div', { class: 'stv-grid' }, [main, side]);
    function setSection(key) {
      section = view.section = key; root.dataset.section = key;
      for (const [k, b] of Object.entries(sectionButtons)) { b.setAttribute('aria-selected', String(k === key)); b.tabIndex = k === key ? 0 : -1; }
      box.placeholder = key === 'chat' ? 'Reply to Kip' : 'Direct this shot';
      main.replaceChildren(key === 'chat' ? chat : key === 'plan' ? planSection : tl, ...(screens && key !== 'chat' ? [screens.ask] : []), prompt);
      if (key === 'chat') { loadReview().then(() => { if (!disposed) drawChat(); }); drawChat(); }
      if (key === 'plan') drawPlan();
      if (key === 'tl') requestAnimationFrame(() => { if (!disposed) { fitFrame(); refreshTimeline(); zoomPaint(); warmFrames(); } });
      drawSide();
    }
    function drawStatus() {
      cutNo.textContent = `Cut ${state.p.version || 1} · `;
      undoB.disabled = !state.undo.length; redoB.disabled = !state.redo.length;
      if (!title.isConnected || document.activeElement !== title) title.textContent = state.p.title || 'Untitled video';
    }
    root.append(top, summaryError, typedNode, grid, loupeNode, sheet, sound);
    modelCard.paint();
    drawAspects(); drawToggles(); sizeBox(); setSection(section);
    function layoutV2() {
      const room = Math.max(560, Math.floor(innerHeight - root.getBoundingClientRect().top - 8));
      root.style.setProperty('--stv-height', room + 'px');
      fitFrame();
    }
    return {
      root, layout: layoutV2, setSection, showTab,
      section: () => section,
      // The editor's own drawing tells the shell what changed.
      beats: () => { if (section === 'plan') drawPlan(); if (section === 'chat') drawVideo(); if (section === 'tl') { clearTimeout(warmTimer); warmTimer = setTimeout(() => { if (!disposed) warmFrames(); }, 800); } },
      inspector: () => { if (section !== 'chat' && tab === 'shot') drawShotTab(); },
      runs: () => { if (section === 'chat') drawChat(); if (section === 'plan' && offers) drawPlan(); compareB.disabled = !(features.studio_compare && pages.compare && pendingRun()); },
      status: drawStatus,
      rate: () => { playB.replaceChildren(V.icon(rate ? 'pause' : 'play')); playB.setAttribute('aria-label', rate ? 'Pause' : 'Play'); },
      saved: () => { if (features.studio_file_cuts && tab === 'render' && section !== 'chat') renderTab.draw(); },
      jobs: () => { V.shotWords(queue); if (tab === 'render' && section !== 'chat') renderTab.draw(); if (section === 'chat') drawVideo(); },
      // Every poll: the host's state (rendering where, behind or not) and the job drawer, while they are on screen.
      tick: () => { if (features.studio_sync || features.studio_jobs) renderTab.refresh().then(() => { if (section === 'chat' && !disposed) drawVideo(); }); },
      scope: () => features.studio_scoped_edits ? M.scopeNow(view.scope || (section === 'chat' ? 'film' : 'shot'), scopeChoices()) : null,
      cursor: text => { cursorLine.textContent = text || ''; },
      loupe: drawLoupe, clock: () => { if (section === 'plan') drawPlan(); if (shotShows()) refreshShotTab(); },
      project: () => { drawAspects(); drawStatus(); V.shotWords(projectPanel); if (section === 'chat') drawVideo(); },
      model: () => modelCard.paint(), pick: () => modelPick, menu,
      toggles: drawToggles,
    };
  }

  // -- the shell: top bar, panes, splitters ---------------------------------------------------------------------
  const titleText = el('h2', { class: 'ste-title', text: state.p.title || 'Untitled video' });
  const setAspect = value => { aspect = view.aspect = value; remount(); loadRoute(aspect); if (centreTabs?.current() === 'shots') { shotSegments = {}; drawShots(true); loadSegments(); } v2?.project(); };
  const aspectPicker = select('Preview aspect', ASPECTS, aspect, setAspect);
  let splits = [], grid = null;
  if (pages.features?.studio_editor_v2 && pages.features?.studio_screen_recordings) screens = createScreenShots({
    endpoint, B: V.makeButtons(error => toast(error.message, 'error')), project: () => state.p, selected: () => selected, clip: index => clipList()[index], time: () => time, aspect: () => aspect,
    alone: () => !selectedClip, save, refusedWhy, changed: (fn, g) => changed(fn, true, g), take: project => takeProject(project, true), select: index => selectBeat(index, { seek: true }),
    seek: t => { stop(); time = t; drawFrame(); }, kind: value => setKind(value), pictures: () => v2.showTab('assets'), file: input => screenFile(input), menu: (...rest) => v2.menu(...rest),
    ask: async (words, beatId) => { const index = state.p.beats.findIndex(b => b.id === beatId); if (index >= 0) selectBeat(index); return askKairos({ words }); },
    name: (beat, index) => beat.name || M.beatLabel(beat) || `Shot ${index + 1}`, report: error => toast(error.message, 'error'),
    draw: () => { timing(); drawInspector(); screens.draw(); v2.runs(); if (screenKey() !== screensShown) remount(); },
  });
  if (screens) offers = createShotOffers({
    B: V.makeButtons(error => toast(error.message, 'error')), project: () => state.p, selected: () => selected, aspect: () => aspect, recording: rec => screens.recording(rec), changed: (fn, g) => changed(fn, true, g),
    draw: () => { drawInspector(); if (screenKey() !== screensShown) remount(); }, plan: () => v2.beats(), ask: async (words, ids) => { const run = await askKairos({ words, ids }); if (run?.status !== 'applied') v2.setSection('chat'); return run; },
    at: part => { const c = clipList()[selected]; if (c) { stop(); time = c.start + (c.end - c.start) * part; drawFrame(); } }, undo: run => runAction(run, 'undo'), runs: () => review.runs, busy: () => asking, frame: (beat, opts) => frameOf(beat, opts), store: `kairos:studio-same:v1:${user || 'local'}:${id}`,
  });
  if (pages.features?.studio_editor_v2) { v2 = buildV2(); shell.classList.add('stv-shell'); shell.append(v2.root); } else {
  const transport = el('div', { class: 'ste-transport' }, [
    button('|<', () => run('start'), { 'aria-label': 'Go to the start (Home)', title: 'Go to the start (Home)' }),
    button('<', () => run('back-1'), { 'aria-label': 'One frame back (Left)', title: 'One frame back (Left)' }), play,
    button('>', () => run('forward-1'), { 'aria-label': 'One frame forward (Right)', title: 'One frame forward (Right)' }),
    button('>|', () => run('end'), { 'aria-label': 'Go to the end (End)', title: 'Go to the end (End)' }), clock, rateBadge,
    el('span', { class: 'ste-tl-spacer' }),
    button('In', () => run('mark-in'), { 'aria-label': 'Set the work area start here (I)', title: 'Work area start (I)' }),
    button('Out', () => run('mark-out'), { 'aria-label': 'Set the work area end here (O)', title: 'Work area end (O)' }),
    el('label', { class: 'studio-check' }, [el('input', { type: 'checkbox', checked: looping, onchange: e => { looping = e.target.checked; } }), el('span', { text: 'Loop' })]),
    soundToggle, soundNote, sound]);
  const top = el('div', { class: 'studio-editor-top ste-top' }, [button('Projects', async () => { if (await save()) await back(); }), titleText, undo, redo, status, button('Save now', save),
    el('span', { class: 'ste-tl-spacer' }), aspectPicker, guideToggle, button('?', () => run('shortcuts'), { 'aria-label': 'Keyboard shortcuts (?)', title: 'Keyboard shortcuts (?)' })]);
  guideToggle.classList.toggle('primary', panes.guides);
  const left = el('aside', { class: 'ste-pane ste-left', 'aria-label': 'Beats and assets' }, [leftTabs.list, ...leftTabs.panels]);
  const right = el('aside', { class: 'ste-pane ste-right', 'aria-label': 'Inspector' }, [rightTabs.list, ...rightTabs.panels]);
  const previewPanel = el('div', { class: 'ste-preview-panel' }, [stage, previewError, previewNote]);
  centreTabs = tabs('Preview or shot list', [['preview', 'Preview', previewPanel], ['shots', 'Shot list', shotsPanel]], key => {
    panes.centreTab = key; savePanes();
    if (key === 'shots') { drawShots(true); loadSegments(); loadRoute(aspect); } else fitFrame();
  });
  centreTabs.list.querySelector('[data-tab=shots]').title = 'Preview or shot list (V)';
  const centre = el('section', { class: 'ste-centre studio-centre', 'aria-label': 'Preview' }, [centreTabs.list, previewPanel, shotsPanel, transport,
    el('small', { class: 'studio-error', 'data-error-path': 'beats', 'data-error-exact': '', role: 'alert' })]);
  function splitter(name, label, orientation) {
    const node = el('div', { class: `ste-split ste-split-${name}`, role: 'separator', tabindex: '0', 'aria-label': label, 'aria-orientation': orientation, 'data-split': name });
    let start = null;
    const apply = () => { panes = M.clampPanes(panes, { width: innerWidth, height: innerHeight }); layout(); };
    node.addEventListener('pointerdown', event => { node.setPointerCapture(event.pointerId); start = { x: event.clientX, y: event.clientY, ...panes }; node.classList.add('active'); event.preventDefault(); });
    node.addEventListener('pointermove', event => {
      if (!start) return;
      if (name === 'left') panes.left = start.left + event.clientX - start.x;
      if (name === 'right') panes.right = start.right - (event.clientX - start.x);
      if (name === 'timeline') panes.timeline = start.timeline - (event.clientY - start.y);
      apply();
    });
    const end = () => { if (!start) return; start = null; node.classList.remove('active'); savePanes(); refreshTimeline(); };
    node.addEventListener('pointerup', end); node.addEventListener('pointercancel', end);
    node.addEventListener('dblclick', () => { panes[name] = M.PANES[name][2]; apply(); savePanes(); refreshTimeline(); });
    node.addEventListener('keydown', event => {
      const step = event.shiftKey ? 48 : 16, sign = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
      if (!sign) return;
      event.preventDefault(); event.stopPropagation();
      if (name === 'left') panes.left += sign * step;
      if (name === 'right') panes.right -= sign * step;
      if (name === 'timeline') panes.timeline -= sign * step;
      apply(); savePanes();
    });
    return node;
  }
  splits = [splitter('left', 'Resize the beats panel', 'vertical'), splitter('right', 'Resize the inspector', 'vertical'), splitter('timeline', 'Resize the timeline', 'horizontal')];
  grid = el('div', { class: 'ste-dock' }, [left, splits[0], centre, splits[1], right, splits[2], timeline.node]);
  shell.append(top, summaryError, typedNode, grid, sheet);
  }
  function layout() {
    if (v2) return v2.layout();
    shell.style.setProperty('--ste-left', panes.left + 'px'); shell.style.setProperty('--ste-right', panes.right + 'px'); shell.style.setProperty('--ste-timeline', panes.timeline + 'px');
    const room = Math.max(560, Math.floor(innerHeight - grid.getBoundingClientRect().top - 12));
    shell.style.setProperty('--ste-height', room + 'px');
    for (const node of splits) { const name = node.dataset.split; node.setAttribute('aria-valuenow', String(panes[name])); node.setAttribute('aria-valuemin', String(M.PANES[name][0])); node.setAttribute('aria-valuemax', String(M.PANES[name][1])); }
    fitFrame();
  }
  const onResize = () => { panes = M.clampPanes(panes, { width: innerWidth, height: innerHeight }); layout(); refreshTimeline(); };
  const stageObserver = new ResizeObserver(() => fitFrame());
  shell.addEventListener('studio-error', event => toast(event.detail, 'error'));
  host.replaceChildren(shell);
  host.closest('.studio-view')?.classList.add('studio-editing');
  layout(); stageObserver.observe(stage); addEventListener('resize', onResize);
  if (v2) v2.showTab(view.inspectorTab || 'shot'); else { leftTabs.show(panes.leftTab || 'beats'); rightTabs.show(panes.rightTab || 'beat'); centreTabs.show(panes.centreTab || 'preview'); }
  drawBeats(); drawInspector(); drawProject(); timing(); drawJobs(); remount();
  screens?.refresh(); frame = requestAnimationFrame(animate); pollTimer = setTimeout(poll, 3000); loadRoute(aspect); loadClock();
  if (state.dirty) timer = setTimeout(save, 500);
  return () => {
    disposed = true; mountGeneration++; rate = 0; stopMic(); player?.dispose?.(); player = null; screens?.dispose();
    clearTimeout(timer); clearTimeout(previewTimer); clearTimeout(pollTimer); clearTimeout(soundTimer); clearTimeout(shotsTimer); cancelAnimationFrame(frame);
    sound.pause(); sound.removeAttribute('src');
    document.removeEventListener('keydown', onKey); document.removeEventListener('keyup', onKeyUp, true); removeEventListener('resize', onResize); stageObserver.disconnect();
    if (sheet.open) sheet.close();
    host.closest('.studio-view')?.classList.remove('studio-editing');
    refusalRead(); rememberJobs(id, jobs); if (state.dirty && !state.error) void save();
  };
}
