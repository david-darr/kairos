// 2.4.0 audit gaps, Studio editor (studio_editor_v2): the small parts the video shell adds, each shown only when its host
// feature is on (GET /api/tab-studio/features). Test frames and before/after of a pending change (studio_compare), the
// scope an Ask may touch (studio_scoped_edits), Cancel on a running Ask (studio_cancel), what a model switch sends
// (studio_switch), the sound clip's solo, linked fade, snap to word and short-source prompt (studio_audio_edit), the
// Render tab with status labels (studio_delivery_status), the job drawer (studio_jobs), the host line (studio_sync),
// camera checks and the reviewer packet. The logic that decides things is in studioEditorModel.js; this draws it.
import { el } from './api.js';
import * as M from './studioEditorModel.js';
import { askedLine } from './chatAppResultModel.js';
import { icon, chip } from './studioVideo.js';
import { dataPicture } from './studioPages.js';
import * as C from './studioFileCutsModel.js';
import { calledKip } from './kipCompanion.js';
import { openMoney, priceParts } from './permissionPrice.js';

// A small outlined or quiet button that runs an action once at a time and says what went wrong.
function act(label, action, { cls = 'stv-btn stv-small', glyph = null, report = null, ...attrs } = {}) {
  const node = el('button', { type: 'button', class: cls, ...attrs }, [...(glyph ? [icon(glyph)] : []), ...(label ? [el('span', { text: label })] : [])]);
  node.addEventListener('click', async event => {
    if (node.disabled) return;
    node.disabled = true;
    try { await action(event); } catch (error) { report?.(error); } finally { if (node.isConnected) node.disabled = false; }
  });
  return node;
}
const sayError = (error, off = 'This is not turned on in this Kairos.') =>
  error?.status === 404 ? off : error?.status === 503 ? 'The desktop app is not rendering right now, so nothing could be drawn.' : (error?.message || 'That did not work.');

// Rows 21 and 30: three frames of one shot, drawn from the saved cut without saving anything.
export function testFrames({ read, endpoint, beatId, aspect, save, refusedWhy }) {
  const body = el('div', { class: 'stv-frames-body' });
  const note = el('p', { class: 'stv-meta', role: 'status', text: 'Start, middle and end of this shot, from the saved cut.' });
  const go = act('Draw test frames', async () => {
    note.textContent = 'Drawing...'; body.replaceChildren();
    if (save && !await save()) { note.textContent = refusedWhy?.() || 'Fix the highlighted fields first: the frames are drawn from the saved cut.'; return; }
    const result = await read(`${endpoint}/shots/${encodeURIComponent(beatId)}/frames?aspect=${encodeURIComponent(aspect)}`);
    const names = ['Start', 'Middle', 'End'];
    body.replaceChildren(...(result.frames || []).map((picture, i) => el('figure', { class: 'stv-testframe', 'data-at': names[i]?.toLowerCase() }, [
      el('span', { class: 'stv-frame', style: `aspect-ratio:${aspect.replace(':', ' / ')}${picture ? `;background-image:url("${dataPicture(picture)}")` : ''}` }, picture ? [] : [el('span', { class: 'stv-frame-empty', text: 'Not drawn' })]),
      el('figcaption', {}, [el('span', { text: names[i] || `Frame ${i + 1}` }), el('span', { class: 'stv-dim', text: M.frameWords(result.times?.[i]) })])])));
    note.textContent = 'Drawn without saving. Nothing in the video changed.' + (result.notes?.length ? ' ' + result.notes.join(' ') : '');
  }, { report: error => { note.textContent = sayError(error, 'Test frames are not turned on in this Kairos.'); }, 'data-act': 'test-frames' });
  return el('section', { class: 'stv-group stv-testframes', 'aria-label': 'Test frames', 'data-group': 'test-frames' }, [
    el('div', { class: 'stv-group-head' }, [el('span', { class: 'stv-group-title', text: 'Test frames' }), go]), body, note]);
}

// Row 30: the saved cut beside a pending change, each changed shot at its own middle in both. Saves nothing.
export function beforeAfter({ read, endpoint, runId, aspect, label, save, refusedWhy }) {
  const body = el('div', { class: 'stv-ba-body' });
  const note = el('p', { class: 'stv-meta', role: 'status' });
  const go = act('See before and after', async () => {
    note.textContent = 'Drawing both cuts...'; body.replaceChildren();
    if (save && !await save()) { note.textContent = refusedWhy?.() || 'Fix the highlighted fields first: the saved cut is what is compared.'; return; }
    const result = await read(`${endpoint}/agent/runs/${encodeURIComponent(runId)}/compare?aspect=${encodeURIComponent(aspect)}`);
    const tile = (picture, side) => el('span', { class: 'stv-frame', 'data-side': side, style: `aspect-ratio:${aspect.replace(':', ' / ')}${picture ? `;background-image:url("${dataPicture(picture)}")` : ''}` },
      picture ? [] : [el('span', { class: 'stv-frame-empty', text: side === 'before' ? 'Not in the saved cut' : 'Not in the change' })]);
    body.replaceChildren(...(result.pairs || []).map(pair => el('figure', { class: 'stv-ba-pair', 'data-kind': pair.kind }, [
      el('div', { class: 'stv-ba-tiles' }, [tile(pair.before_frame, 'before'), tile(pair.after_frame, 'after')]),
      el('figcaption', {}, [el('span', { text: label ? label(pair) : pair.kind }), el('span', { class: 'stv-dim', text: 'Before, then after' })])])));
    note.textContent = 'Drawn without saving. Apply or Discard decides what stays.' + (result.would_apply === false ? ` ${calledKip()} would refuse to save this change now.` : '');
  }, { report: error => { note.textContent = sayError(error, 'Before and after is not turned on in this Kairos.'); }, 'data-act': 'before-after' });
  return el('div', { class: 'stv-ba', 'data-run': runId }, [go, body, note]);
}

// Row 29: the scope pill in the prompt bar. `choices()` are M.scopeChoices; the pick is the caller's.
export function scopePick({ menu, choices, get, set }) {
  const title = `What ${calledKip()} may change`;
  const node = el('button', { type: 'button', class: 'stv-pill stv-scope', 'aria-haspopup': 'menu', 'aria-label': title, title });
  const paint = () => { node.textContent = M.scopeWords(M.scopeNow(get(), choices())); };
  node.addEventListener('click', event => menu(event.currentTarget, title, choices().map(c => ({ value: c.id, name: c.name, note: c.why, disabled: c.disabled, on: c.id === M.scopeNow(get(), choices()) })),
    item => { set(item.value); paint(); }));
  paint();
  return { node, paint };
}

// Row 17: what switching to this model sends and never sends. Shown over the prompt bar until dismissed.
export function switchNote({ read, endpoint }) {
  const node = el('aside', { class: 'stv-switch-note', 'aria-label': 'What a model switch sends', hidden: true, role: 'status' });
  let generation = 0;
  async function show(pick) {
    const mine = ++generation;
    if (!pick?.endpoint_id) { node.hidden = true; return; }
    const query = `endpoint_id=${encodeURIComponent(pick.endpoint_id)}${pick.model ? `&model_id=${encodeURIComponent(pick.model)}` : ''}`;
    let words = null;
    try { words = M.switchWords(await read(`${endpoint}/agent/switch?${query}`)); } catch { words = null; }
    if (mine !== generation) return;
    if (!words) { node.hidden = true; return; }
    const list = (title, items) => el('div', { class: 'stv-switch-col' }, [el('strong', { text: title }), el('ul', {}, items.map(t => el('li', { text: t })))]);
    node.replaceChildren(el('div', { class: 'stv-switch-head' }, [el('strong', { text: words.title }), act('', () => { node.hidden = true; }, { cls: 'stv-icon', glyph: 'close', 'aria-label': 'Dismiss' })]),
      el('div', { class: 'stv-switch-cols' }, [list('Sends', words.sends), list('Never sends', words.never)]),
      ...(words.dropped.length ? [el('p', { class: 'stv-meta', text: words.dropped.join('. ') + '.' })] : []));
    node.hidden = false;
  }
  return { node, show, hide: () => { generation++; node.hidden = true; } };
}

// Row 36: the sound clip's extras. `ctx.clip` is the saved clip; `ctx.set(fn)` edits it through the editor's own undoable
// change; `ctx.reload()` re-reads the project after the short-source answer (which the server saves as a version).
// What the last snap said, per clip: a snap moves the clip, which redraws the inspector, and the words must outlive that.
const snapSaid = new Map();
export function soundEdit({ read, post, endpoint, clip, shots, sounds, set, reload, baseVersion, report }) {
  const box = el('section', { class: 'ste-group stv-sound-edit', 'aria-label': 'Sound edit', 'data-group': 'sound-edit' }, [el('h4', { text: 'Sound edit' })]);
  const say = el('p', { class: 'stv-meta', role: 'status', text: snapSaid.get(clip.id) || '' });
  const line = (label, ...nodes) => el('div', { class: 'stv-sound-row' }, [el('span', { class: 'stv-row-label', text: label }), el('span', { class: 'stv-sound-controls' }, nodes)]);
  // Solo: only the soloed clips are heard in the editor's preview; a render never solos.
  const solo = el('button', { type: 'button', role: 'switch', class: 'stv-switch', 'aria-checked': String(!!clip.solo), 'aria-label': 'Solo this sound' }, [el('span')]);
  solo.addEventListener('click', () => { const next = solo.getAttribute('aria-checked') !== 'true'; solo.setAttribute('aria-checked', String(next)); set(c => { if (next) c.solo = true; else delete c.solo; }); });
  // Linked fade: the fade follows a shot's edge, so moving the shot moves the fade.
  const linked = clip.link || null;
  const shotPick = el('select', { class: 'stv-input', 'aria-label': 'Shot the fade follows' }, shots.map((b, i) => el('option', { value: b.id, text: `Shot ${i + 1}${b.name ? ' · ' + b.name : ''}` })));
  const edgePick = el('select', { class: 'stv-input', 'aria-label': 'Edge of the shot' }, [['start', 'Its start'], ['end', 'Its end']].map(([v, t]) => el('option', { value: v, text: t })));
  const fadePick = el('select', { class: 'stv-input', 'aria-label': 'Which fade' }, [['out', 'Fade out'], ['in', 'Fade in']].map(([v, t]) => el('option', { value: v, text: t })));
  if (linked) { shotPick.value = linked.to; edgePick.value = linked.edge; fadePick.value = linked.fade; }
  const linkWords = el('span', { class: 'stv-meta', text: M.linkWords(linked, shots) });
  const link = act(linked ? 'Update link' : 'Link fade', () => { const body = M.linkBody(shotPick.value, edgePick.value, fadePick.value); set(c => { c.link = body; }); }, { 'data-act': 'link-fade' });
  const unlink = linked ? act('Unlink', () => set(c => { delete c.link; }), { cls: 'stv-btn stv-small', 'data-act': 'unlink-fade' }) : null;
  // Snap to word: the nearest word or cut to where the clip starts.
  const snap = act('Snap start to a word', async () => {
    const found = await read(`${endpoint}/audio-edit?snap=${encodeURIComponent(clip.start)}`);
    say.textContent = M.snapWords(found.snap); snapSaid.set(clip.id, say.textContent);
    if (found.snap?.snapped && Math.abs(found.snap.t - clip.start) > 1e-4) set(c => { const length = c.out - c.in; c.start = found.snap.t; c.out = Math.round((c.in + length) * 10000) / 10000; });
  }, { report, 'data-act': 'snap-word' });
  box.append(line('Solo', solo), line('Fade', fadePick, edgePick, shotPick, link, ...(unlink ? [unlink] : [])), line('', linkWords), line('Start', snap), say);
  // A sound that runs short of the film: four honest answers and no default.
  const prompt = el('div', { class: 'stv-short', hidden: true, role: 'group', 'aria-label': 'This sound runs short' });
  box.append(prompt);
  (async () => {
    let state;
    try { state = (await read(`${endpoint}/audio-edit?clip=${encodeURIComponent(clip.id)}`)).short; } catch { return; }
    if (!state?.short) return;
    const replacement = el('select', { class: 'stv-input', 'aria-label': 'A longer sound' }, Object.entries(sounds || {}).filter(([, info]) => info.seconds >= clip.in + state.need).map(([a, info]) => el('option', { value: a, text: `${info.title} (${info.seconds.toFixed(1)} s)` })));
    const answer = async (choice, extra = {}) => {
      try {
        const out = await post(`${endpoint}/audio-edit/short`, { clip: clip.id, choice, base_version: baseVersion?.(), ...extra });
        say.textContent = `Saved as cut ${out.version}.`; await reload?.();
      } catch (error) { say.textContent = sayError(error); }
    };
    prompt.replaceChildren(el('p', { class: 'stv-short-words', text: M.shortWords(state) }), el('div', { class: 'stv-actions' }, state.options.map(option => {
      if (option.choice === 'replace') return replacement.options.length
        ? el('span', { class: 'stv-short-replace' }, [replacement, act(M.SHORT_NAMES.replace, () => answer('replace', { replacement: replacement.value }), { 'data-choice': 'replace', title: option.needs })])
        : act(M.SHORT_NAMES.replace, () => {}, { 'data-choice': 'replace', disabled: true, title: 'Upload ' + option.needs + ' in Assets first' });
      return act(M.SHORT_NAMES[option.choice], () => answer(option.choice), { 'data-choice': option.choice, title: option.result });
    })));
    prompt.hidden = false;
  })();
  return box;
}

// Rows 41, 42, 43, 48: the Render tab as drawn on the Timeline, Render board. Workprint (outlined) and Master (gold), the
// queue with its percentage, bar and cancel, finished files with their status label and a download, Export, the delivery
// status, then the job drawer, camera checks and the reviewer packet where their host features are on. The editor's
// full render tools (plan approval, long renders, compare, Look and fix) stay under "More render tools".
export function renderPanel(ctx) {
  const { read, post, endpoint, features, legacy } = ctx;
  const node = el('div', { class: 'stv-render' });
  const reports = new Map(), asked = new Set();   // file -> delivery report with its status label
  const retryNotes = new Map();
  let drawer = null, drawerNode = null, camera = null, packets = new Map(), sync = null, seen = null;
  let cuts = null, cutsKey = '';                 // which cut each file shows (studio_file_cuts), and what it was read for
  const modes = el('div', { class: 'stv-render-modes' });
  const hostLine = el('p', { class: 'stv-host-line', role: 'status', hidden: true });
  const cutLine = el('section', { class: 'stv-cut-line', role: 'status', hidden: true });
  const queueHost = el('div', { class: 'stv-render-queue', role: 'list', 'aria-label': 'Renders' });
  const exportRow = el('div', { class: 'stv-render-row stv-render-export' });
  const deliveryRow = el('div', { class: 'stv-render-row stv-render-delivery' });
  const checksHost = el('div', { class: 'stv-render-checks' });
  const drawerHost = el('div', { class: 'stv-render-drawer' });
  const more = el('details', { class: 'stv-more-tools' }, [el('summary', { text: 'More render tools' }), legacy]);
  node.append(modes, hostLine, cutLine, queueHost, exportRow, deliveryRow, checksHost, drawerHost, more);

  const jobName = job => job.kind === 'export' ? `${String(job.format).toUpperCase()} · ${job.aspect}` : job.kind === 'lookfix' ? `Look and fix · ${job.aspect}` : job.kind === 'long' ? `Master · ${job.aspect}` : `${job.mode === 'workprint' ? 'Workprint' : 'Master'} · ${job.aspect}`;
  async function statusOf(file) {
    if (!features.studio_delivery_status || !file || asked.has(file)) return reports.get(file) || null;
    asked.add(file);
    try { reports.set(file, await read(`${endpoint}/renders/${file}/delivery`)); draw(); } catch { /* the file has no report yet: its row says so */ }
    return reports.get(file) || null;
  }
  const latest = (files, re, aspect) => files.filter(f => re.test(f) && f.startsWith(aspect.replace(':', '-') + '-')).at(-1);
  function download(file, label) { return el('a', { class: 'stv-icon', href: `${endpoint}/renders/${file}`, download: file, 'aria-label': label, title: label }, [icon('download')]); }

  // Read again when the video was saved, or a file was finished or went away; what is shown stays until the answer is there.
  async function loadCuts() {
    if (!features.studio_file_cuts) return;
    const done = ctx.jobs().filter(j => j.status === 'ready').map(j => j.id), key = JSON.stringify([ctx.version(), ctx.files(), done]);
    if (key === cutsKey) return;
    cutsKey = key;
    let found = null;
    try { found = await read(`/api/tab-studio/videos/${ctx.id}/cuts`); } catch { /* the rows say what they say without it */ }
    if (key === cutsKey) { cuts = found; draw(); }
  }
  const currentLine = () => C.renderLine(cuts, ctx.aspects().map(a => latest(ctx.files(), /-v\d+\.mp4$/, a)).filter(Boolean), ctx.jobs());
  function drawCutLine() {
    const line = currentLine();
    const key = line ? JSON.stringify(line) : '';
    if (cutLine.dataset.key === key) return;      // the same words are not said again, and the button keeps the focus
    cutLine.dataset.key = key; cutLine.hidden = !line;
    cutLine.replaceChildren(...(line ? [el('span', { class: 'stv-cut-line-words' }, [el('strong', { text: line.title }), ...(line.sub ? [el('span', { text: line.sub })] : [])]),
      act(line.action, () => ctx.make('master', line.aspects), { cls: 'stv-btn stv-gold', report: ctx.report, 'data-act': 'render-cut' })] : []));
  }
  function cutButton(file, name, row) {
    const label = `Download ${name}${row.spoken}`;
    return el('a', { class: 'stv-btn stv-small stv-cut-file', 'data-quiet': String(row.quiet), href: `${endpoint}/renders/${file}`, download: file, 'aria-label': label, title: label }, [el('span', { text: row.button }), icon('download')]);
  }
  function drawModes() {
    const make = mode => () => ctx.make(mode);
    modes.replaceChildren(act('Workprint', make('workprint'), { cls: 'stv-btn', report: ctx.report, 'data-make': 'workprint', title: 'The whole video at half size with its real sound, made fast' }),
      act('Master', make('master'), { cls: currentLine() ? 'stv-btn' : 'stv-btn stv-gold', report: ctx.report, 'data-make': 'master', title: 'Full size: the file you post' }),
      el('span', { class: 'stv-dim stv-render-aspects', text: ctx.aspects().join(' · ') }));
  }
  function drawQueue() {
    const rows = [];
    for (const job of ctx.jobs().filter(j => j.kind !== 'shot')) {
      const match = /^rendering (\d+)\/(\d+)/.exec(job.status || ''), pct = match ? Math.round(Number(match[1]) / Number(match[2]) * 100) : null;
      if (!C.liveJob(job)) { if (String(job.status).startsWith('failed')) rows.push(el('div', { class: 'stv-render-job', role: 'listitem', 'data-job': job.id, 'data-state': 'failed' }, [
        el('div', { class: 'stv-render-line' }, [el('span', { class: 'stv-ell', text: jobName(job) }), chip('Failed', 'problem')]), el('p', { class: 'stv-meta', text: String(job.status).slice(8) || job.error || '' })])); else if (job.status !== 'ready') rows.push(el('div', { class: 'stv-render-job', role: 'listitem', 'data-job': job.id, 'data-state': 'stopped' }, [
        el('div', { class: 'stv-render-line' }, [el('span', { class: 'stv-ell', text: jobName(job) }), chip('Stopped', 'note')])])); continue; }
      rows.push(el('div', { class: 'stv-render-job', role: 'listitem', 'data-job': job.id, 'data-state': 'live' }, [
        el('div', { class: 'stv-render-line' }, [el('span', { class: 'stv-ell' }, [el('span', { text: jobName(job) }), ...(cuts && Number.isFinite(job.version) ? [el('span', { class: 'stv-dim', text: ` · Cut ${job.version}` })] : [])]), el('span', { class: 'stv-dim', text: pct === null ? (job.status === 'queued' ? 'Waiting' : job.status) : `${pct}%` }),
          act('', () => ctx.cancel(job), { cls: 'stv-icon', glyph: 'close', 'aria-label': `Cancel ${jobName(job)}`, title: 'Cancel', report: ctx.report })]),
        el('span', { class: 'stv-bar', 'aria-hidden': 'true' }, [el('span', { style: `width:${pct || 0}%` })])]));
    }
    const files = ctx.files();
    const kinds = [[/-v\d+\.mp4$/, 'Master'], [/-w\d+\.mp4$/, 'Workprint']], formats = ctx.aspects();
    // With the cuts shown the masters come first, as the line above speaks of them; before that, each format's files together.
    for (const [aspect, [re, name]] of cuts ? kinds.flatMap(k => formats.map(a => [a, k])) : formats.flatMap(a => kinds.map(k => [a, k]))) {
      const file = latest(files, re, aspect);
      if (!file) continue;
      const report = reports.get(file) || ctx.deliveryOf(file), mark = M.statusLine(reports.get(file));
      statusOf(file);
      const filmed = C.filmedLine(C.entryOf(cuts, file)), row = C.fileRow(C.entryOf(cuts, file), mark, cuts?.now), chips = row ? row.chips : mark ? [mark] : [];
      rows.push(el('div', { class: 'stv-render-file', role: 'listitem', 'data-file': file, 'data-mode': name.toLowerCase() }, [
        el('div', { class: 'stv-render-line' }, [el('span', { class: 'stv-ell', text: `${name} · ${aspect}` }), el('span', { class: 'stv-dim', text: M.shortClock(report?.expected?.seconds ?? ctx.total()) }),
          row ? cutButton(file, `${name} · ${aspect}`, row) : download(file, `Download ${name.toLowerCase()} ${aspect}`)]),
        ...(chips.length ? [el('div', { class: 'stv-render-status' }, chips.map(c => chip(c.label, c.tone, { 'data-status': c.label })))] : []),
        ...(filmed ? [el('p', { class: 'stv-meta', 'data-filmed': '', text: filmed })] : [])]));
    }
    queueHost.replaceChildren(...(rows.length ? rows : [el('p', { class: 'stv-meta', text: 'Nothing rendered yet. Make a workprint to check the whole video first.' })]));
  }
  function drawExport() {
    const aspect = ctx.aspects()[0];
    exportRow.replaceChildren(el('span', { class: 'stv-row-label', text: 'Export' }), el('span', { class: 'stv-render-actions' }, ['mov', 'webm'].map(format =>
      act(format === 'mov' ? 'MOV' : 'WebM', () => ctx.exportAs(aspect, format), { report: ctx.report, 'data-export': format, title: `Make a ${format.toUpperCase()} of the ${aspect} master` }))));
  }
  function drawDelivery() {
    const files = ctx.files(), file = files.filter(f => /-v\d+\.mp4$/.test(f)).at(-1) || files.at(-1);
    const mark = M.statusLine(reports.get(file)), report = file ? ctx.deliveryOf(file) : null;
    const words = !file ? 'No file yet' : mark ? mark.label : !report ? 'Not checked' : report.ok ? 'Checked' : 'Has problems';
    const counted = cuts && file ? C.checksWords(report) : '';
    if (counted) {        // the files' own rows carry the status words, so this one says how the checks went
      deliveryRow.replaceChildren(el('span', { class: 'stv-row-label', text: 'Delivery' }), el('span', { class: 'stv-render-actions' }, [
        el('span', { class: 'stv-dim', 'data-delivery-status': counted, text: counted }),
        ...(ctx.openDelivery ? [act('Open', () => ctx.openDelivery(), { 'data-act': 'open-delivery', 'aria-label': 'Open the delivery check' })] : [])]));
    } else deliveryRow.replaceChildren(el('span', { class: 'stv-row-label', text: 'Delivery' }), el('span', { class: 'stv-render-actions' }, [
      chip(words, mark ? mark.tone : !report ? 'quiet' : report.ok ? 'ok' : 'problem', { 'data-delivery-status': words }),
      ...(ctx.openDelivery ? [act('Open check', () => ctx.openDelivery(), { 'data-act': 'open-delivery' })] : [])]));
    if (mark?.reasons.length) deliveryRow.append(el('ul', { class: 'stv-render-reasons' }, mark.reasons.map(r => el('li', { text: r }))));
  }
  function drawHost() {
    const words = M.syncWords(sync, seen);
    const lines = [];
    if (words?.rendering) lines.push(words.rendering);
    if (words?.behind) lines.push(words.behindWords);
    hostLine.hidden = !lines.length; hostLine.textContent = lines.join(' · ');
    hostLine.dataset.state = words?.behind ? 'behind' : words?.rendering ? 'rendering' : '';
    if (words?.behind) hostLine.append(' ', act('Reload', () => ctx.reload(), { cls: 'stv-btn stv-small', 'data-act': 'reload-behind' }));
  }
  async function loadChecks() {
    if (!features.studio_camera_checks && !features.studio_reviewer_packet) { checksHost.replaceChildren(); return; }
    const rows = [];
    if (features.studio_camera_checks) {
      try { camera = M.cameraWords(await read(`${endpoint}/camera-checks?aspect=${encodeURIComponent(ctx.aspects()[0])}`)); } catch { camera = null; }
      if (camera) rows.push(el('div', { class: 'stv-render-row' }, [el('span', { class: 'stv-row-label', text: 'Camera' }), el('span', { class: 'stv-dim', 'data-camera': camera.bad ? 'look' : 'ok', text: camera.line })]));
    }
    const master = ctx.files().filter(f => /-v\d+\.mp4$/.test(f)).at(-1);
    if (features.studio_reviewer_packet && master && ctx.deliveryOf(master)) {
      if (!packets.has(master)) { try { packets.set(master, await read(`${endpoint}/renders/${master}/reviewer-packet`)); } catch { packets.set(master, null); } }
      const packet = packets.get(master);
      if (packet) rows.push(el('div', { class: 'stv-render-row stv-render-packet' }, [el('span', { class: 'stv-row-label', text: 'Reviewer' }), el('span', { class: 'stv-dim', 'data-packet': '', text: M.packetWords(packet) })]));
    }
    checksHost.replaceChildren(...rows);
  }
  // A filmed shot nobody knows the end of: what was asked, and the person's own answer.
  function askedShot(row) {
    const said = M.filmAsk(row, askedLine({ asked: { price: row.price }, at: row.at }));
    const answer = went => async () => { await post(`/api/videos/${ctx.id}/filmed/${encodeURIComponent(row.beat)}/answer`, { went }); await loadDrawer(); drawerHost.querySelector(`[data-shot="${CSS.escape(row.beat)}"]`)?.focus(); };
    const line = buttons => el('div', { class: 'stv-actions' }, buttons);
    return el('div', { class: 'stv-film-ask', role: 'group', tabindex: '-1', 'aria-label': `${said.title}: ${said.state}`, 'data-shot': row.beat, 'data-answer': row.answer || '' }, [
      el('div', { class: 'stv-render-line' }, [el('span', { class: 'stv-ell', text: said.title }), chip(said.state, said.tone)]),
      el('p', { text: said.text }), ...(said.undo ? [] : said.lines.map(text => el('p', { class: 'stv-meta', text }))),
      ...(said.look ? [line([act(said.look.label, async () => (await import('./chatAppResult.js')).openAppLink(said.look.url), { 'data-act': 'look-film' })])] : []),
      ...(said.answers.length ? [line(said.answers.map(one => act(one.label, answer(one.went), { report: ctx.report, 'data-act': one.went ? 'film-went' : 'film-not' })))] : []),
      ...(said.undo ? [line([act('Undo', answer(null), { report: ctx.report, cls: 'stv-btn stv-small stv-quiet', 'data-act': 'film-undo' })])] : [])]);
  }
  // The question before a paid call, in the job's own row: the Permission card's parts (permissionPrice.js) and its answer route, so it
  // is one request wherever it shows. Kept while it waits: what is unfolded and where the focus is stays when the list is drawn again.
  const cards = new Map();
  let pressed = false;      // the person pressed Retry here: its question comes into view
  function questionHere(ask) {
    if (cards.has(ask.id)) return cards.get(ask.id);
    const parts = priceParts(ask);
    if (!parts) return null;
    const lock = on => buttons.forEach(node => { node.disabled = on; });
    const answer = async choice => {
      lock(true);
      try { await post(`/api/permissions/${encodeURIComponent(ask.id)}/answer`, { choice }); }
      catch (error) { await loadDrawer(); lock(false); throw error; }      // one answered elsewhere is gone from the list then
      await loadDrawer(); import('./botsAttentionHost.js').then(m => m.attentionHost()?.refresh()).catch(() => {});
      drawerHost.querySelector('.stv-job[data-job]')?.focus();
    };
    const button = (label, choice, first, before) => act(label, () => { before?.(); return answer(choice); }, { report: ctx.report, cls: `stv-btn ${first ? 'stv-gold' : ''}`.trim(), 'data-choice': before ? 'open-app' : choice });
    const no = parts.choices.find(choice => choice.behavior === 'deny');
    const order = [...parts.choices].sort((a, b) => (a.behavior !== 'deny') - (b.behavior !== 'deny'));      // Deny first, as on the card
    const buttons = [...order.map(choice => button(choice.label, choice.id, choice.behavior !== 'deny')),
      ...(parts.open && no ? [button(`Open ${parts.name}`, no.id, true, () => openMoney(parts.open))] : [])];
    const title = `stv-asked-${ask.id}`, fold = (label, children) => el('details', { class: 'permission-args' }, [el('summary', { text: label }), ...children]);
    const card = el('section', { class: 'bots-cards-panel bv-ok bv-paid stv-asked', role: 'group', tabindex: '-1', 'aria-labelledby': title, 'data-asked': ask.id }, [
      el('div', { class: 'bv-paid-head' }, [icon('delivery'), el('strong', { class: 'bv-ok-title', id: title, text: parts.title }), parts.app]),
      ...(parts.well.length ? [el('div', { class: 'bv-paid-well' }, parts.well)] : []), ...parts.notes, ...(parts.line ? [parts.line] : []),
      fold('Full request', [el('pre', { text: typeof ask.arguments === 'string' ? ask.arguments : JSON.stringify(ask.arguments, null, 2) })]),
      ...(ask.whole?.length ? [fold('Show all', ask.whole.flatMap(one => [...(one.label ? [el('p', { class: 'stv-meta', text: one.label })] : []), el('pre', { text: one.value, tabindex: '0' })]))] : []),
      ...(ask.expires_at ? [el('p', { class: 'stv-meta', text: `Answer before ${new Date(ask.expires_at * 1000).toLocaleTimeString()}.` })] : []),
      el('div', { class: 'bots-cards-actions' }, buttons)]);
    // It comes up where the last press may still be under way: for a second no button takes one (permissionPrompt.js).
    lock(true); setTimeout(() => lock(false), 1000);
    cards.set(ask.id, card);
    return card;
  }
  const jobFacts = row => [row.machine, `${row.elapsed} so far`, row.eta].filter(Boolean).join(' · ');
  let drawerKey = '';
  async function loadDrawer() {
    if (!features.studio_jobs) return;
    let list = [], open = [], asks = [];
    try { const found = await read(`/api/studio/jobs?project_id=${encodeURIComponent(ctx.id)}`); list = found.jobs || []; open = found.unanswered || []; asks = found.asks || []; } catch { list = []; }
    const film = list.slice(0, 8).find(job => job.kind === 'film');      // what is asked of the person stands with the newest filming
    const host = sync?.host?.name || '';
    // The list is read again every few seconds: one that did not change stays, so a press or the focus on a button is not lost.
    // Of one that waits for the person only the time goes on, and that is written into the row it has.
    const key = JSON.stringify([list.map(job => job.state === 'asking' ? { ...job, elapsed: 0 } : job), open, asks, host, [...retryNotes]]);
    if (drawerHost.childElementCount && key === drawerKey) {
      for (const job of list.filter(one => one.state === 'asking')) { const at = drawerHost.querySelector(`[data-job="${CSS.escape(job.id)}"] .stv-job-facts`); if (at) at.textContent = jobFacts(M.jobRow(job, host)); }
      return;
    }
    drawerKey = key;
    for (const id of cards.keys()) if (!asks.some(ask => ask.id === id)) cards.delete(id);
    const fresh = asks.filter(ask => !cards.has(ask.id)), standing = asks.map(questionHere).filter(Boolean), held = document.activeElement;
    const rows = list.slice(0, 8).map(job => M.jobRow(job, host)).map((row, i) => {
      const job = list[i];
      const said = retryNotes.get(job.id), retryNote = el('p', { class: 'stv-meta', hidden: !said, role: 'status', text: said || '' });
      const buttons = [];
      if (row.cancel && features.studio_cancel) buttons.push(act('Cancel', async () => { await post(`/api/studio/jobs/${job.id}/cancel`, {}); await loadDrawer(); }, { report: ctx.report, 'data-act': 'cancel-job' }));
      if (row.retry) buttons.push(act('Retry', async () => {
        retryNote.hidden = false; retryNote.textContent = M.retryWords(job); retryNotes.set(job.id, retryNote.textContent);
        const out = await post(`/api/studio/jobs/${job.id}/retry`, {});
        if (out.plan_request_id && ctx.openPlan) { ctx.openPlan(out.draft_id, out.plan_request_id); return; }   // a creation: its shot plan, being made again
        retryNote.textContent = out.costs_provider_call ? 'Started again. This used your model connection once more.' : 'Started again. No model was asked.'; retryNotes.set(job.id, retryNote.textContent);
        pressed = job.kind === 'film';
        await loadDrawer();
      }, { report: ctx.report, 'data-act': 'retry-job', title: M.retryWords(job) }));
      const here = job === film ? standing : [];
      return el('li', { class: 'stv-job', tabindex: '-1', 'data-job': job.id, 'data-state': job.state }, [
        el('div', { class: 'stv-render-line' }, [el('span', { class: 'stv-ell', text: row.title }), chip(row.state, row.tone)]),
        el('p', { class: 'stv-meta stv-job-facts' }, [jobFacts(row)]),
        ...(here.length ? here : [el('p', { class: 'stv-meta stv-job-last', text: row.last })]), ...(job === film ? open.map(askedShot) : []), ...(buttons.length ? [el('div', { class: 'stv-actions' }, buttons)] : []), retryNote]);
    });
    drawerHost.replaceChildren(el('div', { class: 'stv-group-head' }, [el('span', { class: 'stv-group-title', text: 'Jobs' })]),
      ...(film ? [] : open.map(askedShot)), rows.length ? el('ul', { class: 'stv-jobs', 'aria-label': 'Jobs' }, rows) : el('p', { class: 'stv-meta', text: 'No jobs yet.' }));
    if (held?.closest?.('.stv-asked') && held.isConnected) held.focus({ preventScroll: true });
    if (pressed && fresh.length && standing.length) {      // never out of the hands of somebody who types elsewhere by now
      pressed = false;
      if (document.activeElement === document.body || drawerHost.contains(document.activeElement)) standing[0].focus({ preventScroll: true });
      standing[0].scrollIntoView({ block: 'nearest' });
    } else if (film && !M.JOB_LIVE.includes(film.state)) pressed = false;
  }
  async function refresh() {
    if (!cuts) cutsKey = '';
    loadCuts();
    seen = ctx.version?.() ?? seen;
    if (features.studio_sync) { try { sync = await read(`${endpoint}/sync${Number.isFinite(seen) ? `?seen=${seen}` : ''}`); } catch { sync = null; } }
    drawHost(); await Promise.all([loadDrawer(), loadChecks()]);
  }
  function draw() { loadCuts(); drawModes(); drawCutLine(); drawQueue(); drawExport(); drawDelivery(); drawHost(); }
  return { node, draw, refresh, statusOf: file => M.statusLine(reports.get(file)), sync: () => sync,
    seen: version => { seen = version; }, hostWords: () => M.syncWords(sync, seen) };
}
