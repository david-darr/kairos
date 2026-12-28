// Studio's home (2.4.0; David 2026-12-15, Fable's "Studio home and effort knob" canvas with Codex's orbit art): like Home, a
// prompt bar in the middle with its knobs, and nothing else to go to. Above it, Kip in its glowing disc with five bots floating
// round the orbit lines (Codex's "Studio 2.4 - Neutral" art, animated; still under reduced motion). The bar holds the idea,
// Dictate and Send; the row under it (2.4.0 prompt bar, Fable's design approved 2026-12-15) has the knobs, Reference (a video
// file or a link, up to three, shown as chips in the bar), Style (saved, built in, or a new one made here) and Format, then on
// the right the model button and its effort (modelEffortPopup.js). No right panel: a project's details live in it.
// The idea, style, format, model, effort and references are a creation draft (tabs/studio/drafts.py, host feature
// studio_drafts); without that feature the prompt opens a Studio chat with the brief, as New video did.
// Nothing here makes a video until the person sends: a send makes one project, and a retried send reuses its receipt.
// With studio_storyboard on, the new project goes to its Shot plan; otherwise straight to the timeline.
import { api, el, toast } from './api.js';
import { openModelSetup } from './modelSetup.js';
import { createMascot } from './mascot.js';
import { createStudioModel } from './studioModelCard.js';
import { mountUsageRing } from './chatUsageRing.js';
import { createRecorder, transcribeBlob, getSpeechStatus, isRecordingSupported } from './voiceInput.js';
import { call, icon, menu, clock } from './studioPages.js';
import { watchChatVideos, paintChatVideo, arrange, playChatVideo, FROM_CHAT } from './studioChatVideos.js';
import { AJAR_COLORS, AJAR_COLOR_KEYS } from './kipParts.js';
import { startReading, readingRow, loadReferenceStyles } from './studioReferences.js';
import { LINK_NOTE, isContextOnly, referenceProgress } from './studioContentModel.js';
// Kip's own body colours (kipParts.js), so the floating bots stay in step with the look picker.
const kipColor = key => AJAR_COLORS[AJAR_COLOR_KEYS.indexOf(key)];

const BASE = '/api/tab-studio';
const ASPECTS = [['16:9', 'Landscape'], ['9:16', 'Portrait'], ['1:1', 'Square']];
const LENGTHS = [15, 28, 45, 60, 90];
const SAVE_MS = 600;
export const REFERENCE_CAP = 3;
const VIDEO_TYPES = 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm';

export const draftKey = user => `kairos:studio-draft:v1:${user}`;
export const newDraftId = () => { const a = new Uint8Array(12); crypto.getRandomValues(a); return [...a].map(b => b.toString(36).padStart(2, '0')).join('').slice(0, 20); };
export const formatLabel = target => `${target.aspect}${target.seconds ? ` · ${target.seconds} s` : ''}`;
export const linkName = url => { try { const u = new URL(url); return (u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/$/, '')).slice(0, 40); } catch { return url.slice(0, 40); } };
export const isLink = text => /^https?:\/\/[^\s<>"']+$/.test(text) && text.length <= 500;

// The five bots round Kip (approved 2026-12-15): each travels its own flat ellipse round him, all the same way, at its own
// speed and start. rx, ry: the orbit's half width and height in the 440 x 200 art; lap: seconds a lap; start: where it
// begins, as a fraction of a lap. x, y: its resting place (percent of the art) under reduced motion, as Codex drew them.
const BOTS = [
  { name: 'lilac', rx: 150, ry: 46, lap: 30, start: .62, x: 14, y: 14, size: 32, spec: { shape: 'squircle', color: kipColor('cdbfd9') } },
  { name: 'gold', rx: 192, ry: 60, lap: 38, start: .88, x: 86, y: 22, size: 34, spec: { shape: 'wide', color: kipColor('d9b260') } },
  { name: 'sage', rx: 206, ry: 52, lap: 46, start: .48, x: 4, y: 52, size: 36, spec: { shape: 'dome', color: kipColor('b5c7a5'), extra: 'sprig' } },
  { name: 'ghost', rx: 176, ry: 70, lap: 34, start: .02, x: 92, y: 62, size: 34, spec: { shape: 'ghost', color: kipColor('b9d2e3'), extra: 'rays' } },
  { name: 'rose', rx: 128, ry: 40, lap: 26, start: .3, x: 22, y: 86, size: 34, spec: { shape: 'scallop', color: kipColor('d99a92') } },
];
const RINGS = Array.from({ length: 11 }, (_, i) => ({ rx: 168 - i * 3, ry: 58 + (i % 4) * 9, turn: -16 + i * 3.2, sway: 9 + (i * 0.68) }));
const ART_W = 440, ART_H = 200;

// Where a bot is at time t (seconds): its place in percent of the art, its size and whether it is behind Kip. On the far
// half of its lap (the top) it passes behind Kip's disc at about 78%; on the near half it passes in front at about 110%.
export function orbitPlace(bot, t) {
  const a = 2 * Math.PI * (bot.start + t / bot.lap);
  const depth = Math.sin(a);   // -1 far (top), +1 near (bottom)
  return { x: 50 + (bot.rx * Math.cos(a)) / ART_W * 100, y: 50 + (bot.ry * depth) / ART_H * 100,
    scale: 0.94 + 0.16 * depth, behind: depth < 0 };
}

// The orbit art: decorative, so hidden from screen readers; it eases back while the prompt has focus. Kip is live, as in
// the sidebar: he blinks, glances and breathes, and his eyes follow the pointer. Reduced motion: everything stands still,
// the bots at their resting places.
export function orbit() {
  const rings = el('span', { class: 'stu-orbit-rings', 'aria-hidden': 'true' });
  rings.innerHTML = '<svg viewBox="0 0 400 200" preserveAspectRatio="xMidYMid meet"><g fill="none" stroke="currentColor" stroke-width=".7">'
    + RINGS.map((r, i) => `<g class="stu-orbit-ring" style="--turn:${r.turn.toFixed(1)}deg;animation-duration:${r.sway.toFixed(1)}s;animation-delay:${(-i * 1.3).toFixed(1)}s">`
      + `<ellipse cx="200" cy="100" rx="${r.rx}" ry="${r.ry}"/></g>`).join('')
    + '</g></svg>';
  const bots = BOTS.map((bot, i) => el('span', { class: 'stu-orbit-bot', style: `left:${bot.x}%;top:${bot.y}%`, 'data-bot': bot.name },
    [createMascot({ state: 'idle', size: bot.size, spec: { version: 4, character: 'ajar', eyes: 'pill', glasses: 'none', extra: 'none', texture: 'flat', ...bot.spec } })]));
  const kip = el('div', { class: 'stu-orbit-kip' }, [el('span', { class: 'stu-orbit-glow' }), createMascot({ state: 'idle', size: 88, followPointer: true })]);
  const art = el('div', { class: 'stu-orbit', 'aria-hidden': 'true' }, [rings, ...bots, kip]);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let frame = 0;
  const place = () => {
    frame = 0;
    if (!art.isConnected && art.dataset.started) return;   // the page closed: stop
    art.dataset.started = '1';
    const still = reduce.matches;
    const t = performance.now() / 1000;
    BOTS.forEach((bot, i) => {
      const node = bots[i];
      if (still) { node.style.left = `${bot.x}%`; node.style.top = `${bot.y}%`; node.style.scale = ''; node.classList.remove('stu-orbit-behind'); return; }
      const at = orbitPlace(bot, t);
      node.style.left = `${at.x.toFixed(2)}%`; node.style.top = `${at.y.toFixed(2)}%`; node.style.scale = at.scale.toFixed(3);
      node.classList.toggle('stu-orbit-behind', at.behind);
    });
    if (!still) frame = requestAnimationFrame(place);
  };
  reduce.addEventListener('change', () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(place); });
  frame = requestAnimationFrame(place);
  return art;
}

/**
 * Mounts the home into host. ctx: { user, projects, features, thumbnail(project, host), openProject(id), openPlan(draftId),
 * from (a draft whose plan failed: its idea, style, format, model and references start a new one), openLibrary(), openContent(), length(project) in seconds, briefChat(text) }. Returns a cleanup.
 */
export async function mountCreate(host, ctx) {
  let disposed = false, saveTimer = 0, saving = Promise.resolve(), sending = false, uploads = 0;
  const stored = (() => { try { return localStorage.getItem(draftKey(ctx.user)); } catch { return null; } })();
  let draftId = stored && /^[A-Za-z0-9_-]{8,64}$/.test(stored) ? stored : newDraftId();
  let draft = { revision: 0, idea: '', style: { kind: 'auto' }, targets: [{ aspect: '16:9', seconds: 28 }], binding: null, references: [] };
  let connections = [], unread = false, packs = { packs: [], built_in: [] };   // unread: a failed read, never "none connected"
  const drafts = !!ctx.features.studio_drafts, storyboard = drafts && !!ctx.features.studio_storyboard;
  // 2.4.0 gaps: a file reference is read as a job with progress and Cancel (studio_references); links stay context only; a read
  // video's traits are the person's to switch (studio_style_traits). The draft keeps the file, its report and those switches, and the
  // video starts with them (core/studio_style_start.py); a file read before is not read twice.
  const readingsOn = drafts && !!ctx.features.studio_references, traitsOn = readingsOn && !!ctx.features.studio_style_traits, startsOn = readingsOn && !!ctx.features.studio_reference_start;
  const readings = new Map();
  if (readingsOn) loadReferenceStyles();

  const [caps, packList] = await Promise.allSettled([drafts ? call(`${BASE}/capabilities`) : Promise.reject(), api('/api/style-packs', { toast: false })]);
  if (caps.status === 'fulfilled') connections = caps.value.connections || [];
  else unread = drafts;
  if (packList.status === 'fulfilled') packs = { packs: [], built_in: [], ...packList.value };
  let kept = true;                      // the draft remembered here was read, so nothing typed can get lost
  if (drafts && stored) {
    try { const saved = await call(`${BASE}/drafts/${draftId}`); if (saved.video_id) draftId = newDraftId(); else draft = { ...draft, ...saved, references: saved.references || [] }; }
    catch (error) { if (error.status !== 404) { kept = false; toast(error.message, 'error'); } }
  }
  const unsent = (draft.idea || '').trim(), from = drafts && kept && ctx.from?.idea ? ctx.from : null;
  if (from && !unsent) {
    draftId = newDraftId();
    draft = { ...draft, revision: 0, video_id: null, idea: from.idea, style: from.style, targets: from.targets, binding: from.binding, references: from.references || [] };
  } else if (from && unsent !== from.idea.trim()) toast('Your idea that is not sent yet is still here, so the other one was not put in its place.');
  if (disposed) return () => {};

  // "Draft saved" is said, not shown (the 2.4.0 prompt bar mockup has no status under the bar).
  const status = el('span', { class: drafts ? 'stu-status stu-status-quiet' : 'stu-status', role: 'status', text: '' });
  const idea = el('textarea', { class: 'stu-idea', rows: drafts ? 1 : 2, maxlength: 4000, placeholder: 'Describe the video you want to make', 'aria-label': 'Describe the video' });
  idea.value = draft.idea || '';
  const knob = (glyph, cls = '') => el('button', { type: 'button', class: `stu-chip stu-knob ${cls}`.trim(), 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
    [icon(glyph), el('span', { class: 'stu-knob-word' })]);
  const word = (button, text) => { button.querySelector('.stu-knob-word').textContent = text; };
  const refBtn = knob('film'), styleBtn = knob('star'), formatBtn = knob('format');
  // The model button: the model and its effort, Home's (studioModelCard.js): each connection that can plan and edit.
  const model = createStudioModel({ id: 'stu-model-btn', label: 'Model', placement: 'down', clear: () => composer,
    connections: () => connections.filter(c => !c.tasks?.plan_and_edit || c.tasks.plan_and_edit.supported),
    // One that cannot plan and edit is listed with why, instead of missing without a word (host feature studio_model_probes).
    unavailable: () => (ctx.features.studio_model_probes ? connections.filter(c => c.tasks?.plan_and_edit && !c.tasks.plan_and_edit.supported) : []),
    get: () => draft.binding, set: binding => { draft.binding = binding; paint(); save(); },
    unread: () => unread, onRetry: () => readConnections(),
    onSetup: () => openModelSetup({ onConnected: () => readConnections() }) });      // no model connected: the guide, then it is in the menu
  async function readConnections() {
    const now = await call(`${BASE}/capabilities`).catch(() => null);
    if (disposed || !now) return;
    connections = now.connections || []; unread = false; paint();
  }
  // The usage ring and its figures, before the model button (Studio Create spec): the same control as under a chat's bar.
  const ring = drafts ? mountUsageRing({ placement: 'foot' }) : null;
  const mic = el('button', { type: 'button', class: 'stu-icon-btn stu-mic', title: 'Dictate', 'aria-label': 'Dictate the idea', 'aria-pressed': 'false' }, [icon('mic')]);
  mic.hidden = !isRecordingSupported();
  const send = el('button', { type: 'button', class: 'stu-send', 'aria-label': 'Make the video', title: 'Make the video' }, [icon('up')]);
  const fileInput = el('input', { type: 'file', accept: VIDEO_TYPES, hidden: true, 'aria-label': 'Choose a reference video', tabindex: '-1' });
  // More (+): adds a reference video, as + attaches a file in a chat. The references themselves are listed in Reference's popover,
  // so the bar keeps its size (David 2026-12-16: "exactly like our design mockup").
  const plus = el('button', { type: 'button', class: 'stu-icon-btn stu-plus', title: 'Add a reference video', 'aria-label': 'Add a reference video', hidden: !drafts }, [icon('plus')]);
  plus.addEventListener('click', () => { openPop?.close(false); if ((draft.references || []).length < REFERENCE_CAP) fileInput.click(); });
  const left = el('div', { class: 'stu-chips' }, drafts ? [refBtn, styleBtn, formatBtn] : []);
  const right = el('div', { class: 'stu-chips stu-chips-end' }, [mic, send]);
  const composer = el('div', { class: 'stu-composer' }, [idea, el('div', { class: 'stu-composer-row' }, [drafts ? plus : el('span'), right]), fileInput]);

  const connection = () => connections.find(c => c.id === draft.binding?.endpoint_id);
  const styleName = () => {
    const s = draft.style || { kind: 'auto' };
    if (s.kind === 'saved') return packs.packs.find(p => p.id === s.pack_id)?.name || 'Saved style';
    if (s.kind === 'builtin') return packs.built_in.find(p => p.id === s.pack_id)?.name || s.pack_id;
    if (s.kind === 'reference') return 'From a reference';
    if (s.kind === 'free') return 'Free';
    return null;
  };
  const canSend = () => !sending && !uploads && !!idea.value.trim();

  // Recent (approved 2026-12-15): the three most recently changed, each a 16:9 thumbnail with its length and a play mark, the
  // title under it; All videos and Content on the heading's line. With no films, only the two buttons.
  // A finished film from a chat (studioChatVideos.js) takes its place among them by date: the same card, with one line that says so.
  const seconds = p => (p.beats || []).reduce((sum, b) => sum + (Number(b.seconds) || 0), 0) || Number(p.duration) || 0;
  const recentCard = (p, film) => {
    const length = film ? 0 : ctx.length?.(p) ?? seconds(p);     // a film's length and picture: paintChatVideo
    const media = el('div', { class: 'stu-media' }, [icon('play', { class: 'stu-icon stu-recent-play' }),
      ...(length ? [el('span', { class: 'stu-badge stu-badge-right stu-recent-length', text: clock(length) })] : [])]);
    const title = (film || p).title;
    const card = el('button', { type: 'button', class: 'stu-recent-card', 'data-video-id': (film || p).id, 'aria-label': film ? `Play ${title}, from a chat` : `Open ${title}` },
      [media, el('span', { class: 'stu-recent-text' }, [el('strong', { text: title }), ...(film ? [el('span', { class: 'stu-recent-from', text: FROM_CHAT })] : [])])]);
    card.addEventListener('click', () => (film ? playChatVideo(film, card) : ctx.openProject(p.id)));
    if (!film) ctx.thumbnail(p, media);
    return card;
  };
  const cards = el('div', { class: 'stu-recent' }), drawn = new Map();   // a card stays while its video does, so nothing flickers and the focus stays
  function drawRecent(films = []) {
    const newest = [...ctx.projects.map(p => ({ at: p.updated, key: p.id, make: () => recentCard(p) })),
      ...films.map(f => ({ at: f.created, key: `${f.id}|${f.title}`, film: f, make: () => recentCard(null, f) }))].sort((a, b) => b.at - a.at).slice(0, 3);
    const nodes = newest.map(v => {
      if (!drawn.has(v.key)) drawn.set(v.key, v.make());
      const card = drawn.get(v.key);
      if (v.film) paintChatVideo(v.film, card.querySelector('.stu-media'));
      return card;
    });
    arrange(cards, nodes);
    cards.hidden = !nodes.length;
  }
  drawRecent();
  const library = el('button', { type: 'button', class: 'stu-quiet stu-open-library', onclick: ctx.openLibrary, text: 'All videos' });
  const contentLink = el('button', { type: 'button', class: 'stu-quiet stu-open-content', onclick: () => (ctx.openContent || ctx.openLibrary)(), text: 'Content' });
  const main = el('section', { class: 'stu-page-main stu-home-main', 'aria-label': 'Create' }, [
    el('div', { class: 'stu-hero' }, [orbit(), el('p', { class: 'stu-eyebrow', text: 'Studio' }), el('h1', { class: 'stu-title' }, ['What will you ', el('em', { text: 'make?' })])]),
    composer,
    drafts ? el('div', { class: 'stu-under stu-under-knobs' }, [left, status, el('span', { class: 'stu-under-end' }, [...(ring ? [ring.button] : []), model.wrap])])
      : el('div', { class: 'stu-under' }, [el('span', { text: 'Opens a Studio chat with your idea' }), status]),
    el('div', { class: 'stu-section-head' }, [el('h2', { text: 'Recent' }), el('span', { class: 'stu-section-links' }, [library, contentLink])]),
    cards]);
  const frame = el('div', { class: 'stu-page stu-page-wide stu-create stu-home' }, [main]);
  host.replaceChildren(frame);

  function paint() {
    const c = connection();
    const style = styleName();
    word(styleBtn, style || 'Style');
    styleBtn.classList.toggle('stu-knob-set', !!style);
    styleBtn.setAttribute('aria-label', style ? `Style: ${style}. Change` : 'Choose a style');
    word(formatBtn, formatLabel(draft.targets[0]));   // e.g. 16:9 · 28 s (Studio Create spec)
    formatBtn.title = formatLabel(draft.targets[0]);
    formatBtn.setAttribute('aria-label', `Format: ${draft.targets[0].aspect}${draft.targets[0].seconds ? `, ${draft.targets[0].seconds} seconds` : ''}. Change`);
    const refs = draft.references || [];
    const live = [...readings.values()].map(r => referenceProgress(r.ref)).find(p => p.live);
    word(refBtn, live ? `Reading ${live.pct}%` : refs.length ? `${refs.length} reference${refs.length === 1 ? '' : 's'}` : 'Reference');
    refBtn.classList.toggle('stu-knob-set', !!refs.length);
    refBtn.setAttribute('aria-label', refs.length ? `${refs.length} of ${REFERENCE_CAP} references. Add or change` : 'Add a reference video or link');
    plus.disabled = refs.length >= REFERENCE_CAP;
    ring?.setEndpoint(c?.id || null);
    model.paint({ disabled: sending });
    send.disabled = !canSend();
    send.classList.toggle('on', canSend());
  }
  // The references, as chips with a remove button, at the top of Reference's popover.
  function refList(onChange) {
    const refs = draft.references || [];
    return el('div', { class: 'stu-ref-chips', role: 'list', 'aria-label': 'References' }, refs.map((r, i) => {
      const remove = el('button', { type: 'button', class: 'stu-ref-x', 'aria-label': `Remove ${r.kind === 'link' ? r.url : r.filename}`, text: '×' });
      remove.addEventListener('click', () => { draft.references = refs.filter((_, at) => at !== i); paint(); save(); onChange?.(); });
      return el('span', { class: 'stu-ref-chip', role: 'listitem', title: r.kind === 'link' ? r.url : r.filename },
        [icon(r.kind === 'link' ? 'link' : 'film'), el('span', { text: r.kind === 'link' ? linkName(r.url) : r.filename }),
          isContextOnly(r) ? el('span', { class: 'stu-ref-tag', 'data-context-only': '', text: 'Context only' }) : null, remove]);
    }));
  }
  // The readings of the attached files (studio_references): each with its bar, what it covered, Cancel, and Traits when read.
  function readingList() {
    const files = (draft.references || []).filter(r => r.kind === 'file' && readings.has(r.id));
    const node = el('div', { class: 'sref-list', 'data-readings': '' }, files.map(r => readingRow(r.filename, readings.get(r.id),
      { traits: traitsOn, locks: draft.locks || [], take: () => (draft.references || []).find(x => x.id === r.id)?.take, onTraits: (_, take) => keep(r.id, { take }),
        onStartAt: startsOn ? at => readFrom(r.id, at) : null })));
    node.hidden = !files.length;
    return node;
  }
  // What is known about an attached file, kept with it in the draft.
  function keep(id, more) {
    const refs = draft.references || [], ref = refs.find(r => r.id === id);
    if (!ref || Object.entries(more).every(([k, v]) => ref[k] === v)) return;
    draft.references = refs.map(r => r === ref ? { ...r, ...more } : r); save();
  }
  // Read again from another point of the video: the reading so far is dropped, so its style is never used by mistake.
  function readFrom(id, startAt) {
    const before = readings.get(id);
    before?.stop(); before?.cancel();
    keep(id, { report_id: undefined, take: undefined, start_at: startAt || undefined });
    track(id);
    document.querySelector('.stu-popover [data-readings]')?.replaceWith(readingList());
  }
  function track(id) {
    const reading = startReading(id, { startAt: startsOn ? (draft.references || []).find(r => r.id === id)?.start_at || 0 : 0 });
    readings.set(id, reading);
    reading.subscribe(ref => { if (disposed) return; if (ref.status === 'ready' && ref.report_id) keep(id, { report_id: ref.report_id }); paint(); });
  }
  // The style of a video still being read would be missing from the film: Send waits for it. Cancelling the reading sends without it.
  async function readingsDone() {
    const live = () => (draft.references || []).map(r => readings.get(r.id)).filter(r => r && referenceProgress(r.ref).live);
    while (!disposed && live().length) { status.textContent = 'Reading your reference video first...'; await new Promise(done => setTimeout(done, 200)); }
  }

  function remember() { try { localStorage.setItem(draftKey(ctx.user), draftId); } catch { /* kept for this visit */ } }
  function save() {
    if (!drafts) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saving = saving.then(() => saveNow()); }, SAVE_MS);
  }
  // True once the server has the draft as it is here.
  async function saveNow(force = false) {
    if ((disposed && !force) || !drafts) return false;
    const body = { expected_revision: draft.revision, idea: idea.value, style: draft.style, targets: draft.targets, binding: draft.binding,
      references: draft.references || [] };
    try {
      if (!disposed) status.textContent = 'Saving...';
      const had = (draft.references || []).filter(isContextOnly).length;
      const before = { ...draft }, saved = await call(`${BASE}/drafts/${draftId}`, 'PUT', body);
      // What was chosen while it was saving stays chosen; its own save follows.
      const newer = Object.fromEntries(['style', 'targets', 'binding', 'references'].filter(key => draft[key] !== before[key]).map(key => [key, draft[key]]));
      draft = { ...draft, ...saved, ...newer };
      remember();
      // The server marks a pasted link "context only" on read: show it on a chip that is already open.
      if (!disposed && (draft.references || []).filter(isContextOnly).length !== had) document.querySelector('.stu-popover .stu-ref-chips')?.replaceWith(refList(() => { closePopover(refBtn); openReferences(); }));
      if (!disposed) status.textContent = 'Draft saved';
      return true;
    } catch (error) {
      if (disposed) return false;
      if (error.status === 409 && error.current) {
        // Another window saved first: show its draft rather than overwriting it.
        draft = { ...draft, ...error.current, references: error.current.references || [] }; idea.value = draft.idea || ''; paint();
        status.textContent = 'This draft changed in another window. Showing the latest.';
      } else status.textContent = `Not saved: ${error.message}`;
      return false;
    }
  }

  async function make() {
    const text = idea.value.trim();
    if (!text || sending || uploads) return;
    if (!drafts) { ctx.briefChat(text); return; }
    sending = true; paint();
    await readingsDone();
    if (disposed) return;                   // left while it was read: the draft is kept, nothing is made
    clearTimeout(saveTimer); await saving;
    // Not saved (or another window's draft shows now): nothing is made from an older one.
    if (!await saveNow()) { sending = false; if (!disposed) { toast(status.textContent, 'error'); paint(); } return; }
    try {
      // One request id per send and revision: a retried send after a lost reply returns the same project.
      const receipt = await call(`${BASE}/drafts/${draftId}/start`, 'POST', { request_id: `send-${draftId}-${draft.revision}` });
      if (receipt.note) toast(receipt.note);
      const started = draftId;
      draftId = newDraftId(); try { localStorage.removeItem(draftKey(ctx.user)); } catch { /* fine */ }
      if (storyboard) ctx.openPlan(started); else ctx.openProject(receipt.video_id);
    } catch (error) {
      if (!disposed) status.textContent = error.message;
      toast(error.message, 'error');
    } finally { sending = false; if (!disposed) paint(); }
  }

  // -- Reference: a video file (uploaded as a chat attachment) or a pasted link; up to three, all in this bar.
  function addReference(item) {
    const refs = draft.references || [];
    if (refs.length >= REFERENCE_CAP) { toast(`Up to ${REFERENCE_CAP} references for one video.`); return false; }
    if (item.kind === 'link' && refs.some(r => r.kind === 'link' && r.url === item.url)) return false;
    draft.references = [...refs, item]; paint(); save();
    if (item.kind === 'file' && readingsOn && !readings.has(item.id)) track(item.id);
    return true;
  }
  async function uploadReference(file) {
    if (!file) return;
    uploads++; paint(); status.textContent = `Adding ${file.name}...`;
    try {
      const form = new FormData(); form.append('file', file);
      const res = await fetch('/api/chat/attachments', { method: 'POST', body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'That file could not be added.');
      if (!disposed && addReference({ kind: 'file', id: data.id, filename: data.filename })) status.textContent = `${data.filename} added`;
    } catch (error) { if (!disposed) { status.textContent = error.message; toast(error.message, 'error'); } }
    finally { uploads--; if (!disposed) paint(); }
  }
  fileInput.addEventListener('change', () => { const file = fileInput.files?.[0]; fileInput.value = ''; uploadReference(file); });

  // A small popover under a knob (the Reference one); menus use studioPages.js menu().
  let openPop = null;
  function closePopover(anchor, focus = false) {
    if (!openPop) return false;
    const same = openPop.anchor === anchor;
    openPop.close(same && focus);
    return same;
  }
  function popover(anchor, label, children, first) {
    document.querySelector('.stu-menu')?.remove();
    const box = el('div', { class: 'stu-menu stu-popover', role: 'dialog', 'aria-label': label }, children);
    const outside = event => { if (!box.contains(event.target) && !anchor.contains(event.target)) close(false); };
    function close(focus) {
      box.remove(); removeEventListener('pointerdown', outside, true); anchor.setAttribute('aria-expanded', 'false');
      if (openPop?.box === box) { openPop = null; }
      removeEventListener('resize', place); removeEventListener('scroll', place, true);
      if (focus) anchor.focus();
    }
    box.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); } });
    // On the page itself, not beside the chip: the row under the bar is a size container, which would pin a fixed popup
    // to it and clip it where the chips scroll sideways.
    frame.append(box); anchor.setAttribute('aria-expanded', 'true');
    addEventListener('pointerdown', outside, true);
    // Under its chip, left edges aligned; it stays inside the page area (sidebar, side browser and split view change it):
    // it shifts left when there is no room on the right and opens upward when there is none below. Fixed, so a chip row
    // that scrolls sideways on a phone never clips it.
    const place = () => {
      if (!box.isConnected) return;
      const a = anchor.getBoundingClientRect(), area = (anchor.closest('.studio-view') || document.documentElement).getBoundingClientRect();
      const right = Math.min(area.right, innerWidth) - 8, left = Math.max(area.left, 0) + 8;
      box.style.position = 'fixed'; box.style.right = 'auto'; box.style.maxWidth = `${right - left}px`;
      const w = box.offsetWidth, h = box.offsetHeight;
      box.style.left = `${Math.max(left, Math.min(a.left, right - w))}px`;
      const below = innerHeight - a.bottom - 8, up = h > below && a.top - 8 > below;
      box.style.top = `${up ? Math.max(8, a.top - 6 - h) : a.bottom + 6}px`;
      box.classList.toggle('stu-pop-up', up);
    };
    place();
    addEventListener('resize', place); addEventListener('scroll', place, true);
    const unplace = () => { removeEventListener('resize', place); removeEventListener('scroll', place, true); };
    openPop = { anchor, box, place, close: focus => { unplace(); close(focus); } };
    (first && !first.disabled ? first : box.querySelector('input:not([disabled]),button:not([disabled])'))?.focus();
  }
  refBtn.addEventListener('click', () => openReferences());
  function openReferences() {
    if (closePopover(refBtn)) return;
    const full = (draft.references || []).length >= REFERENCE_CAP;
    const field = el('input', { type: 'url', class: 'stu-field', placeholder: 'https://', 'aria-label': 'Paste a link', maxlength: 500, disabled: full });
    const add = el('button', { type: 'button', class: 'stu-btn', text: 'Add', disabled: true });
    const note = el('p', { class: 'stu-pop-note', text: full ? `That is ${REFERENCE_CAP}, the most for one video. Remove one to add another.` : `Up to ${REFERENCE_CAP} for one video, as the look to aim for.` });
    const fileRow = el('button', { type: 'button', class: 'stu-pop-row', disabled: full }, [icon('film'),
      el('span', { class: 'stu-row-text' }, [el('strong', { text: 'Add a video file' }), el('span', { class: 'stu-row-note', text: 'MP4, MOV or WebM, up to 25 MB' })])]);
    fileRow.addEventListener('click', () => { closePopover(refBtn); fileInput.click(); });
    const take = () => { const url = field.value.trim(); if (!isLink(url)) return; if (addReference({ kind: 'link', url })) closePopover(refBtn, true); };
    field.addEventListener('input', () => { add.disabled = !isLink(field.value.trim()); });
    field.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); take(); } });
    add.addEventListener('click', take);
    const listed = (draft.references || []).length ? [refList(() => { closePopover(refBtn); openReferences(); })] : [];
    popover(refBtn, 'Reference', [el('div', { class: 'stu-pop-head', text: listed.length ? 'References' : 'Add a reference' }), ...listed, fileRow,
      ...(readingsOn ? [readingList()] : []),
      el('label', { class: 'stu-pop-label', text: 'Paste a link' }), el('div', { class: 'stu-pop-field' }, [field, add]), note,
      ...(readingsOn ? [el('p', { class: 'stu-pop-note', 'data-link-note': '', text: LINK_NOTE })] : [])], fileRow);
  }

  // -- Style (approved 2026-12-15): "Yours" and "Built in", four tiles a row (a swatch of the style's two colours, its name
  // under it); the chosen one has a gold outline and picking closes the popup. Picking the chosen one again goes back to
  // letting Kairos choose. The last row, + New style, opens the sheet. Free (approved 2026-12-25; studio_free_direction) stands
  // alone above them: no style at all, the film finds its own.
  styleBtn.addEventListener('click', () => {
    if (closePopover(styleBtn)) return;
    openPop?.close(false);
    const current = draft.style || { kind: 'auto' };
    const tile = (kind, p, version, note) => {
      const [a, b] = Array.isArray(p.swatch) && p.swatch.length === 2 ? p.swatch : ['var(--bg-panel-solid)', 'var(--border-strong)'];
      const on = current.kind === kind && current.pack_id === p.id;
      const button = el('button', { type: 'button', class: 'stu-style-tile', 'aria-pressed': String(on), title: note || p.name || p.id, 'data-style': p.id },
        [el('span', { class: 'stu-style-swatch', style: `--sw-a:${a};--sw-b:${b}` }), el('span', { class: 'stu-style-name', text: p.name || p.id })]);
      button.addEventListener('click', () => pick(on ? { kind: 'auto' } : { kind, pack_id: p.id, ...(kind === 'saved' ? { version } : {}) }));
      return button;
    };
    const pick = style => { draft.style = style; paint(); save(); closePopover(styleBtn, true); };
    const free = ctx.features.studio_free_direction ? [el('button', { type: 'button', class: 'stu-style-tile', 'aria-pressed': String(current.kind === 'free'),
      title: 'No style: the film finds its own', 'aria-label': 'Free, no style: the film finds its own', 'data-style': 'free',
      onclick: () => pick({ kind: current.kind === 'free' ? 'auto' : 'free' }) },
    [el('span', { class: 'stu-style-swatch stu-style-free' }, [icon('star')]), el('span', { class: 'stu-style-name', text: 'Free' })])] : [];
    const group = (name, tiles) => tiles.length ? [el('div', { class: 'stu-pop-label', text: name }), el('div', { class: 'stu-style-grid', role: 'group', 'aria-label': name }, tiles)] : [];
    const own = packs.packs.map(p => {
      const version = p.approved_version || p.versions?.at(-1)?.version || 1;
      return tile('saved', p, version, p.approved_version ? `${p.name}, version ${p.approved_version}` : `${p.name}: not approved yet, approve its sample in Content`);
    });
    const builtIn = packs.built_in.map(p => tile('builtin', p));
    const add = el('button', { type: 'button', class: 'stu-pop-row stu-style-new' }, [icon('plus'), el('span', { text: 'New style' })]);
    add.addEventListener('click', () => { closePopover(styleBtn); newStyle(); });
    popover(styleBtn, 'Style', [...(free.length ? [el('div', { class: 'stu-style-grid' }, free)] : []), ...group('Yours', own), ...group('Built in', builtIn), add],
      free.concat(own, builtIn).find(b => b.getAttribute('aria-pressed') === 'true'));
    openPop.box.classList.add('stu-style-pop'); openPop.place();
  });
  function newStyle() {
    const dialog = el('dialog', { class: 'stu-sheet', 'aria-label': 'New style' });
    const name = el('input', { class: 'stu-field', maxlength: 60, placeholder: 'Warm launch', 'aria-label': 'Name' });
    const brief = el('textarea', { class: 'stu-field', rows: 4, maxlength: 2000, placeholder: 'Soft daylight, warm film grain, slow push-ins, hand-lettered titles', 'aria-label': 'Describe the look' });
    const saveBtn = el('button', { type: 'button', class: 'stu-btn stu-primary', text: 'Save', disabled: true });
    const cancel = el('button', { type: 'button', class: 'stu-btn', text: 'Cancel', onclick: () => dialog.close() });
    const note = el('p', { class: 'stu-pop-note', text: 'Needs approval in Content' });
    brief.addEventListener('input', () => { saveBtn.disabled = brief.value.trim().length < 8; });
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true; saveBtn.textContent = 'Saving...';
      try {
        const pack = await call('/api/style-packs', 'POST', { source: 'brief', brief: brief.value.trim(), name: name.value.trim(),
          ...(draft.binding?.endpoint_id ? { endpoint_id: draft.binding.endpoint_id } : {}) });
        packs.packs = [pack, ...packs.packs.filter(p => p.id !== pack.id)];
        draft.style = { kind: 'saved', pack_id: pack.id, version: pack.approved_version || pack.versions?.at(-1)?.version || 1 };
        dialog.close(); paint(); save();
        toast(`${pack.name} saved. Approve its sample in Content to make videos with it.`);
      } catch (error) { saveBtn.textContent = 'Save'; saveBtn.disabled = false; toast(error.message, 'error'); }
    });
    dialog.append(el('h2', { class: 'stu-sheet-title', text: 'New style' }),
      el('label', { class: 'stu-pop-label', text: 'Name' }), name, el('label', { class: 'stu-pop-label', text: 'Look' }), brief, note,
      el('div', { class: 'stu-sheet-foot' }, [cancel, saveBtn]));
    dialog.addEventListener('close', () => { dialog.remove(); styleBtn.focus(); });
    frame.append(dialog); dialog.showModal(); brief.focus();
  }

  // -- Format (approved 2026-12-15): three shape buttons, each a small outline of its shape over its label, then five lengths.
  // The chosen ones have a wash; the popup stays open while choosing.
  formatBtn.addEventListener('click', () => {
    if (closePopover(formatBtn)) return;
    openPop?.close(false);
    const pick = (button, change) => button.addEventListener('click', () => {
      draft.targets = [{ ...draft.targets[0], ...change }]; paint(); save();
      button.parentElement.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === button)));
    });
    const shapes = el('div', { class: 'stu-format-shapes', role: 'group', 'aria-label': 'Shape' }, ASPECTS.map(([aspect, name]) => {
      const [w, h] = aspect.split(':').map(Number), s = 18 / Math.max(w, h);
      const b = el('button', { type: 'button', class: 'stu-format-shape', 'aria-pressed': String(draft.targets[0].aspect === aspect), 'aria-label': `${aspect} ${name}`, title: name },
        [el('span', { class: 'stu-format-outline', style: `width:${Math.round(w * s)}px;height:${Math.round(h * s)}px` }), el('span', { text: aspect })]);
      pick(b, { aspect }); return b;
    }));
    const lengths = el('div', { class: 'stu-format-lengths', role: 'group', 'aria-label': 'Length' }, LENGTHS.map(seconds => {
      const b = el('button', { type: 'button', class: 'stu-format-length', 'aria-pressed': String(draft.targets[0].seconds === seconds), 'aria-label': `${seconds} seconds`, text: `${seconds} s` });
      pick(b, { seconds }); return b;
    }));
    popover(formatBtn, 'Format', [el('div', { class: 'stu-pop-label', text: 'Shape' }), shapes, el('div', { class: 'stu-pop-label', text: 'Length' }), lengths]);
    openPop.box.classList.add('stu-format-pop'); openPop.place();
  });

  // -- Dictate, as in Chats: click to start, click again to stop; the words are added to the idea.
  let recorder = null;
  const micReset = () => { recorder = null; mic.classList.remove('recording', 'busy'); mic.setAttribute('aria-pressed', 'false'); mic.disabled = false; mic.title = 'Dictate'; };
  mic.addEventListener('click', async () => {
    if (recorder) {
      const active = recorder; recorder = null;
      mic.classList.replace('recording', 'busy'); mic.disabled = true; mic.title = 'Transcribing...';
      try {
        const blob = await active.stop();
        const text = blob ? await transcribeBlob(blob) : '';
        if (disposed) return;
        if (text) { idea.value = idea.value.trim() ? `${idea.value.trim()} ${text}` : text; idea.dispatchEvent(new Event('input')); idea.focus(); }
        else toast('No speech was picked up.', 'error');
      } catch (error) { toast(error.message || 'Transcription failed.', 'error'); }
      micReset(); return;
    }
    const speech = await getSpeechStatus();
    if (disposed) return;
    if (!speech?.engine_available) { toast('Speech recognition is not available in this build.', 'error'); return; }
    if (!speech.active_model) { toast('No speech model downloaded yet. Add one in Settings > Models and voice > Speech and voice.', 'error'); return; }
    const active = createRecorder({});
    try { await active.start(); } catch (error) { toast(error.message || 'The microphone could not start.', 'error'); return; }
    if (disposed) { active.cancel?.(); return; }
    recorder = active; mic.classList.add('recording'); mic.setAttribute('aria-pressed', 'true'); mic.title = 'Stop and add the words';
  });

  idea.addEventListener('input', () => { send.disabled = !canSend(); send.classList.toggle('on', canSend()); save(); });
  idea.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); make(); } });
  idea.addEventListener('paste', event => {
    // A link pasted on its own into an empty idea, with room left, becomes a reference chip.
    const text = event.clipboardData?.getData('text')?.trim();
    if (drafts && text && isLink(text) && !idea.value.trim() && (draft.references || []).length < REFERENCE_CAP) { event.preventDefault(); addReference({ kind: 'link', url: text }); }
  });
  idea.addEventListener('focus', () => main.classList.add('stu-typing'));
  idea.addEventListener('blur', () => main.classList.remove('stu-typing'));
  send.addEventListener('click', make);
  if (readingsOn) for (const r of draft.references || []) if (r.kind === 'file') track(r.id);   // read before: ready at once
  paint();
  if (draft.revision) status.textContent = 'Draft saved';

  const stopFilms = watchChatVideos(ctx.features, drawRecent);
  if (from && !unsent) save();
  return () => {
    disposed = true; stopFilms(); clearTimeout(saveTimer); ring?.dispose(); for (const r of readings.values()) r.stop();
    recorder?.cancel?.();
    openPop?.close(false);
    document.querySelector('.stu-menu')?.remove();
    model.close();
    // Leaving with typing still waiting to save: save it now, so a return finds it.
    if (drafts && !sending && idea.value !== (draft.idea || '')) saving.then(() => saveNow(true));
  };
}
