// A screen shot in the video editor: recording the app, looking at the recording, using it, its zooms and its look (board
// "Kairos Studio: apps in motion"; host feature studio_screen_recordings). The rules are in studioScreenModel.js, the
// server's side in core/video_screen_takes.py. tabs/studio/view.js owns the project and passes itself in as `editor`.
import { api, el } from './api.js';
import * as S from './studioScreenModel.js';
import * as V from './studioVideo.js';
import { normalizeRecording } from '../motion/screenshot.js';
import { pictureAt } from '../motion/screen.js';

const GLYPH = { open: 'globe', click: 'press', move: 'press', type: 'keys', key: 'keys', scroll: 'scroll', wait: 'wait', mark: 'chapter' };
const post = (path, body = {}) => api(path, { method: 'POST', body: JSON.stringify(body) });

// editor: { endpoint, B, project(), selected(), clip(index), time(), aspect(), alone() (no clip of a track is chosen), save(), changed(fn, group),
// take(project), draw(), select(index), seek(t), kind(name), pictures(), file(input), menu(anchor, label, items, pick), ask(words) => run, name(beat, index), report(error) }
export function createScreenShots(editor) {
  const { endpoint, B } = editor;
  let takes = [], sources = [], plain = [], read = false, disposed = false, timer = 0, page = null, drawing = null, layerKey = '', lastSeen = '';
  const recordings = new Map();       // id → what the player draws from; null while it is read or when it cannot be
  const layer = el('div', { class: 'stv-screen-layer' }), ask = el('section', { class: 'stv-screen-ask', role: 'status', hidden: true });

  const now = () => { const index = editor.selected(), beat = editor.project().beats[index]; return beat?.kind === 'screen' && editor.alone() ? { index, beat, take: S.takeOf(takes, beat.id) } : null; };
  const recording = id => {
    if (!recordings.has(id)) {
      recordings.set(id, null);
      api(`${endpoint}/assets/recording/${id}`, { toast: false }).then(body => { recordings.set(id, normalizeRecording(body)); if (!disposed) editor.draw(); }, () => { setTimeout(() => recordings.delete(id), 5000); });
    }
    return recordings.get(id);
  };
  const zoomed = () => { const c = page && now(); return c && c.beat.id === page.beat && S.stateOf(c.beat, c.take) === 'done' ? c : null; };
  const set = (fn, group = '') => editor.changed(p => {
    const beat = p.beats[editor.selected()], rec = beat.screen.recording && recordings.get(beat.screen.recording); fn(beat.screen, beat);
    // The server measures it again when it saves; until then the timeline is right too.
    if (rec && !beat.spoken) beat.seconds = S.lengthOf(beat.screen, rec.seconds);
  }, group);

  // -- what the server knows --
  async function refresh() {
    clearTimeout(timer);
    try {
      const said = await api(`${endpoint}/takes`, { toast: false });
      if (disposed) return;
      ({ takes, sources, plain = [] } = said); read = true;
      const seen = JSON.stringify([takes, sources]);
      if (seen !== lastSeen) { lastSeen = seen; editor.draw(); }
    } catch { /* the next look tells */ }
    if (!disposed && takes.some(t => ['asking', 'waiting', 'filming'].includes(t.state))) timer = setTimeout(refresh, 1000);
  }
  async function record() {
    const { beat } = now();
    if (!beat.screen.source && sources.length) set(screen => { const { kind, id } = chosen(beat); screen.source = { kind, ...(id ? { id } : {}) }; });
    if (!await editor.save()) throw Error(editor.refusedWhy?.() || 'Fix the highlighted fields first.');
    await post(`${endpoint}/takes`, { beat_id: beat.id }); await refresh();
  }
  const act = async (take, action) => { const out = await post(`${endpoint}/takes/${take.id}/${action}`); if (out?.beats) await editor.take(out); await refresh(); };
  const stop = async take => { await post(`${endpoint}/takes/${take.id}/stop`); await act(take, 'dismiss'); };
  const use = async list => { if (!await editor.save()) throw Error(editor.refusedWhy?.() || 'Fix the highlighted fields first.'); await editor.take(await post(`${endpoint}/takes/use`, { takes: list.map(t => t.id) })); await refresh(); };
  async function picture(take) {
    if (take.picture) return act(take, 'picture');
    await act(take, 'dismiss'); editor.kind('image'); editor.pictures();
  }
  // Kairos corrects the steps (the server adds what the page really has), then the shot is recorded again.
  async function fix(take) {
    const run = await editor.ask(`Correct the steps of this recording and leave the rest as it is. ${S.failedWords(take)}. ${take.error || ''}`.trim(), take.beat_id);
    if (run?.status !== 'applied') return;
    const index = editor.project().beats.findIndex(b => b.id === take.beat_id);
    if (index >= 0 && editor.project().beats[index].kind === 'screen') { editor.select(index); await record(); }
  }
  const answer = async (take, choice) => { await post(`/api/permissions/${encodeURIComponent(take.request.id)}/answer`, { choice }); await refresh(); };

  // -- the inspector --
  const chosen = beat => { const s = beat.screen.source; return s ? sources.find(x => x.kind === s.kind && x.id === s.id) : sources[0]; };
  const heading = (text, ...more) => el('div', { class: 'stv-sub' }, [el('span', { text }), ...more]);
  const pickRow = (glyph, name, on, pick, extra = {}) => { const node = el('button', { type: 'button', role: 'radio', class: 'stv-pick', 'aria-checked': String(on), ...extra }, [V.icon(glyph, 15), el('span', { class: 'stv-pick-name', text: name }), ...(on ? [V.icon('check', 14)] : [])]); node.addEventListener('click', () => { try { Promise.resolve(pick()).catch(editor.report); } catch (error) { editor.report(error); } }); return node; };
  function steps(beat, take) {
    return el('ol', { class: 'stv-steps', 'aria-label': 'What happens' }, S.stepsOf(beat, take, plain).map(s => el('li', { 'data-at': s.at || 'todo', ...(s.at === 'now' ? { 'aria-current': 'step' } : {}) }, [
      V.icon(s.at === 'done' ? 'check' : s.at === 'failed' ? 'problem' : GLYPH[s.do] || 'press', 15), el('span', { class: 'stv-step-words', text: s.words, title: s.words }), ...(s.note ? [el('span', { class: 'stv-step-note', text: s.note })] : [])])));
  }
  const text = (words, tone = '') => el('span', { class: 'stv-figures', ...(tone ? { 'data-tone': tone } : {}), text: words });
  const bar = (at, of) => { const share = of ? Math.min(100, Math.round(at / of * 100)) : 0; return el('span', { class: 'stv-bar', role: 'progressbar', 'aria-label': 'Recording', 'aria-valuenow': String(share), 'aria-valuemin': '0', 'aria-valuemax': '100' }, [el('span', { style: `width:${share}%` })]); };
  // A value that is read as text and can be typed over.
  function value(label, shown, take) {
    const node = el('input', { type: 'text', class: 'stv-value', 'aria-label': label, style: `width: calc(${Math.max(2, shown.length - (shown.match(/[:. ]/g) || []).length * .5)}ch + 10px)`, value: shown, spellcheck: 'false' }); node.value = shown;
    const put = () => { const t = S.readTime(node.value); if (t !== null && node.value !== shown) take(t); editor.draw(); };
    node.addEventListener('change', put);
    node.addEventListener('keydown', event => { event.stopPropagation(); if (event.key === 'Enter') { event.preventDefault(); node.blur(); } if (event.key === 'Escape') { node.value = shown; node.blur(); } });
    return node;
  }

  function setup(beat) {
    const file = el('input', { type: 'file', hidden: true, accept: 'image/png,image/jpeg,image/gif,image/webp,.mp4,.m4v,.mov,.webm,.mkv,video/*', 'aria-label': 'A picture or a video of the app' });
    file.addEventListener('change', () => Promise.resolve(editor.file(file)).catch(editor.report));
    const picked = chosen(beat);
    const choose = source => { if (source !== picked) { set(screen => { screen.source = { kind: source.kind, ...(source.id ? { id: source.id } : {}) }; delete screen.steps; }); editor.draw(); } };
    return [heading('What to show'), el('div', { role: 'radiogroup', 'aria-label': 'What to show' }, [
      ...sources.map(s => pickRow(s.kind === 'demo' ? 'own' : 'app', s.kind === 'demo' ? 'Kairos, with sample data' : `${s.name}, from this chat`, s === picked, () => choose(s))),
      pickRow('folder', 'A file', false, () => file.click()), file])];
  }
  function look(beat, rec) {
    const s = beat.screen, end = Math.min(s.out ?? rec.seconds, rec.seconds), short = t => Math.abs(t - Math.round(t)) < .05 || t === rec.seconds ? V.clockText(t) : S.fineTime(t);
    const choice = (label, key, options, fallback) => V.row(label, V.segments(label, options, s[key] || fallback, v => { set(x => { x[key] = v; }); editor.draw(); }));
    const onOff = (label, key) => V.row(label, V.toggle(label, s[key] !== false, on => set(x => { x[key] = on; })));
    const speed = el('button', { type: 'button', class: 'stv-value', 'aria-label': `Speed: ${S.speedWords(s.speed || 1)}`, text: S.speedWords(s.speed || 1) });
    speed.addEventListener('click', () => editor.menu(speed, 'Speed', S.SPEEDS.map(v => ({ value: v, name: S.speedWords(v), on: v === (s.speed || 1) })), item => { set(x => { x.speed = Number(item.value); }); editor.draw(); }));
    return [heading('Look'),
      V.row('From, to', value('From', short(s.in || 0), t => set(x => { x.in = Math.max(0, Math.min(t, end - .2)); })), el('span', { 'aria-hidden': 'true', text: '–' }), value('To', short(end), t => set(x => { x.out = Math.min(rec.seconds, Math.max(t, (x.in || 0) + .2)); }))),
      V.row('Speed', speed), choice('Frame', 'frame', [['full', 'Full'], ['window', 'Window']], 'window'), choice('Cursor', 'cursor', [['off', 'Off'], ['small', 'Small'], ['large', 'Large']], 'small'),
      onOff('Clicks', 'clicks'), onOff('Chapter line', 'chapter_line')];
  }
  const scene = beat => { const p = editor.project(), aspect = editor.aspect(), rec = beat.screen.recording && recording(beat.screen.recording); return { rec, stage: S.stageOf(p, beat, aspect, rec), frame: S.frameOf(aspect), aspect }; };
  // The film's shape on show has its own zooms: a change is for that shape.
  const zoomTo = (x, value) => S.setZoom(x, value, editor.aspect(), editor.project().aspects);
  const partName = z => z.name || (typeof z.to === 'string' ? z.to : 'A part');
  function zoomRows(beat, rec, stage) {
    const now = S.zoomMode(beat, stage), mode = Array.isArray(now) ? 'own' : now, zooms = S.zoomsOf(beat, rec, stage);
    const change = v => { set((x, b) => { zoomTo(x, v === 'own' ? S.ownZooms({ ...b, screen: { ...x, zoom: 'auto' } }, rec, stage) : v); }); editor.draw(); };
    const add = () => {
      const made = S.addZoom(S.ownZooms(beat, rec, stage), S.recordingTime(beat, Math.max(0, editor.time() - editor.clip(editor.selected()).start)), S.placesOf(rec)[0]?.name || [0, 0, Math.round(rec.view.width / 2), Math.round(rec.view.height / 2)], rec);
      if (!made) throw Error('There is a zoom here already. Move the playhead to where nothing is zoomed.');
      set(x => zoomTo(x, made.zooms)); openZoom(editor.selected(), made.index);
    };
    return [heading('Zoom', V.segments('Zoom', [['auto', 'Auto'], ['own', 'Own'], ['none', 'None']], mode, change)),
      ...zooms.map((z, i) => { const node = el('button', { type: 'button', class: 'stv-zoom-row', 'data-zoom': i, 'aria-label': `Zoom ${i + 1}: ${partName(z)}, at ${V.clockText(z.at)}, ${z.scale.toFixed(1)} times` }, [V.icon('magnify', 15), el('span', { class: 'stv-pick-name', text: partName(z) }), el('span', { class: 'stv-zoom-at', text: V.clockText(z.at) }), el('span', { class: 'stv-zoom-scale', text: `${z.scale.toFixed(1)}×` })]); node.addEventListener('click', () => openZoom(editor.selected(), i)); return node; }),
      ...(mode === 'own' && zooms.length < 20 ? [(() => { const node = el('button', { type: 'button', class: 'stv-zoom-row' }, [V.icon('plus', 15), el('span', { class: 'stv-pick-name', text: 'Zoom at the playhead' })]); node.addEventListener('click', () => { try { add(); } catch (error) { editor.report(error); } }); return node; })()] : [])];
  }
  // One zoom: what it goes to, how close, when and how long. The first change makes the automatic zooms the shot's own.
  function zoomPage(c) {
    const { beat } = c, { rec, stage, frame } = scene(beat), zooms = rec ? S.zoomsOf(beat, rec, stage) : [], z = zooms[page.zoom];
    if (!z) { page = null; return null; }
    const own = () => S.ownZooms(beat, rec, stage), raw = own()[page.zoom], byItself = !Array.isArray(S.zoomMode(beat, stage)) && S.placesOf(rec).some(x => x.name === z.name) ? z.name : '';
    const put = (patch, group = '') => set(x => zoomTo(x, S.changeZoom(S.ownZooms({ ...beat, screen: x }, rec, stage), page.zoom, patch, rec)), group);
    const back = el('div', { class: 'stv-zoom-head' }, [B.iconBtn('back', 'Back to the shot', () => { page = null; drawing = null; editor.draw(true); }), el('span', { text: 'Zoom' })]);
    const [close, closeOut] = V.slider('Close', z.scale, { min: 1, max: 2, step: .1, words: v => `${v.toFixed(1)}×` }, v => { put({ scale: Math.round(v * 10) / 10 }, 'zoom-close'); layerNow(); });
    const to = name => { drawing = null; set(x => { const list = S.ownZooms({ ...beat, screen: x }, rec, stage); list[page.zoom].to = name; delete list[page.zoom].scale; zoomTo(x, list); }); editor.draw(); };
    return [back, heading('Zoom to'), el('div', { role: 'radiogroup', 'aria-label': 'Zoom to' }, [
      ...S.placesOf(rec).map(x => pickRow('magnify', x.name, !drawing && (raw?.to === x.name || byItself === x.name), () => to(x.name))),
      pickRow('draw', 'Draw a part', !!drawing || (Array.isArray(raw?.to) && !byItself), () => { drawing = { frame }; editor.draw(); })]),
      ...(drawing ? [el('p', { class: 'stv-meta', role: 'status', text: 'Draw it on the picture.' })] : []),
      heading('How'), V.row('Close', close, closeOut), V.row('Starts', value('Starts', S.fineTime(z.at), t => put({ at: t, until: t + (z.until - z.at) }))),
      V.row('Stays', value('Stays', `${(z.until - z.at).toFixed(1)} s`, t => put({ until: z.at + t }))),
      el('div', { class: 'stv-foot' }, [B.wide('Remove zoom', () => { set(x => zoomTo(x, own().filter((_, i) => i !== page.zoom))); page = null; editor.draw(true); }, { glyph: 'delete' })])];
  }
  // The inspector's content for the chosen shot. `parts` are the editor's own: head, kind, narration, foot (Look and fix, copy, delete), more.
  function panel(parts) {
    const c = now(); if (!c) return null;
    const { beat, take } = c, state = S.stateOf(beat, take), foot = (...nodes) => el('div', { class: 'stv-foot' }, nodes), top = [parts.head, parts.kind];
    const row = (...shown) => V.row('Recording', ...shown), happens = [heading('What happens'), steps(beat, take)];
    if (zoomed()) { const nodes = zoomPage(c); if (nodes) return nodes; }
    if (!read) return [...top, parts.foot()];
    if (state === 'empty') return [...top, ...setup(beat), ...happens, foot(B.wide('Record', record, { glyph: 'record', gold: true }))];
    if (state === 'asking') return [...top, ...happens];
    if (state === 'going') return [...top, row(text(take.state === 'filming' ? `${V.clockText(take.at)} of ${V.clockText(take.seconds)}` : 'Starting')), bar(take.at || 0, take.seconds), el('span', { class: 'stv-left', text: S.leftWords(take.left) }),
      ...happens, foot(B.wide('Stop', () => stop(take), { glyph: 'stop' }))];
    if (state === 'review') return [...top, row(text(`${V.clockText(take.seconds)} · new`)), ...happens, foot(B.wide('Use this', () => use([take]), { glyph: 'check', gold: true }), B.wide('Record again', record, { glyph: 'again' }))];
    if (state === 'failed') return [...top, row(text(take.at ? `Stopped at ${V.clockText(take.at)}` : 'Not recorded', 'problem')), ...happens,
      foot(B.wide('Fix and record', () => fix(take), { glyph: 'own', gold: true }), B.wide('Use a picture', () => picture(take), { glyph: 'image' }))];
    if (state === 'off') return [...top, row(text('Not allowed')), ...happens, foot(B.wide('Use a picture', () => picture(take), { glyph: 'image', gold: true }), B.wide('Ask me again', () => act(take, 'dismiss')))];
    const { rec, stage } = scene(beat);
    // In the shot plan: what the recording is and what it is for; its zooms and its look are the timeline's.
    if (parts.plan) return [...parts.frame, ...top, row(text(V.clockText(rec?.seconds ?? 0)), B.outline('Record again', record, { class: 'stv-btn stv-small' })), ...(rec ? [V.row('Zoom', text(String(S.zoomsOf(beat, rec, stage).length))),
      V.row('Chapter line', V.toggle('Chapter line', beat.screen.chapter_line !== false, on => set(x => { x.chapter_line = on; })))] : []), parts.direction, parts.narration, parts.more, parts.foot()];
    return [...top, row(text(V.clockText(rec?.seconds ?? 0)), B.outline('Record again', record, { class: 'stv-btn stv-small' })), ...(rec ? [...zoomRows(beat, rec, stage), ...look(beat, rec)] : []), parts.narration, parts.more, parts.foot()];
  }
  function openZoom(index, zoom) {
    if (index !== editor.selected()) editor.select(index);
    const c = now(); if (!c) return;
    // A new recording is looked at first: its zooms can be set when it is used.
    page = S.stateOf(c.beat, c.take) === 'done' ? { beat: c.beat.id, zoom } : null; drawing = null;
    const beat = S.previewOf(editor.project(), takes).beats[index], { rec, stage } = scene(beat), z = rec && S.zoomsOf(beat, rec, stage)[zoom], clip = editor.clip(index);
    if (z) editor.seek(Math.min(clip.end - .05, Math.max(clip.start, clip.start + S.filmTime(beat, Math.min(z.until, z.at + .7)))));
    editor.draw(true);
  }

  // -- over the preview --
  const pill = (words, dot) => el('span', { class: 'stv-screen-pill' + (dot ? ' live' : '') }, [...(dot ? [el('span', { class: 'stv-live-dot', 'aria-hidden': 'true' })] : []), words]);
  const live = take => take.picture ? el('img', { class: 'stv-screen-picture', alt: '', src: `${endpoint}/takes/${take.id}/picture?n=${Math.round((take.at || 0) * 10)}` }) : el('span', { class: 'stv-screen-picture' });
  const empty = (title, line = '') => el('div', { class: 'stv-screen-empty' }, [V.icon('screen', 34), el('strong', { text: title }), ...(line ? [el('span', { text: line })] : [])]);
  function layerNow() {
    const c = now(), clip = c && editor.clip(c.index), inside = clip && editor.time() >= clip.start - 1e-6 && editor.time() <= clip.end + 1e-6, state = inside ? S.stateOf(c.beat, c.take) : '';
    const page = zoomed(), key = !inside ? '' : page ? zoomKey(c) : JSON.stringify([state, c.beat.id, c.take?.id, state === 'going' && [Math.floor(c.take.at || 0), c.take.picture], c.take?.error]);
    if (key === layerKey) return;
    layerKey = key; layer.dataset.state = page ? 'zoom' : state;
    if (!key) return layer.replaceChildren();
    if (page) return drawZoom(c);
    layer.classList.remove('drawing');
    layer.replaceChildren(...({ empty: () => [empty('Nothing recorded yet')], asking: () => c.beat.screen.recording ? [] : [empty('Nothing recorded yet')], off: () => [empty('Not recorded', 'You said no to this recording.')],
      going: () => [live(c.take), el('span', { class: 'stv-screen-edge', 'aria-hidden': 'true' }), pill(c.take.state === 'filming' ? `Recording · ${V.clockText(c.take.at)}` : 'Starting', true)],
      review: () => [pill('New recording')], done: () => [],
      failed: () => [live(c.take), el('span', { class: 'stv-screen-shade', 'aria-hidden': 'true' }), el('div', { class: 'stv-screen-failed' }, [V.icon('problem', 30), el('strong', { text: S.failedWords(c.take) }), el('span', { text: c.take.error || '' })])] })[state]());
  }
  const recTime = c => S.recordingTime(c.beat, Math.max(0, editor.time() - editor.clip(c.index).start));
  const zoomKey = c => { const { rec, stage, frame } = scene(c.beat), z = rec && S.zoomsOf(c.beat, rec, stage)[page.zoom]; return JSON.stringify(['zoom', page.zoom, !!drawing, z && S.partOf(rec, z, stage, frame, recTime(c)), z && partName(z)]); };
  const place = (node, r) => Object.assign(node.style, { left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%' });
  const hole = r => { const [a, b, c, d] = [r.x, r.y, r.x + r.w, r.y + r.h].map(v => `${Math.max(0, Math.min(1, v)) * 100}%`); return `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${a} ${b}, ${c} ${b}, ${c} ${d}, ${a} ${d}, ${a} ${b})`; };
  function drawZoom(c) {
    const { rec, stage, frame } = scene(c.beat), z = rec && S.zoomsOf(c.beat, rec, stage)[page.zoom];
    layer.classList.toggle('drawing', !!drawing);
    if (!z) return layer.replaceChildren();
    const part = S.partOf(rec, z, stage, frame, recTime(c)), shade = el('span', { class: 'stv-zoom-shade', 'aria-hidden': 'true' });
    const box = el('span', { class: 'stv-zoom-box', role: 'img', 'aria-label': 'The part that fills the picture' }, [...['nw', 'ne', 'sw', 'se'].map(k => el('span', { class: 'stv-zoom-corner', 'data-corner': k })), el('span', { class: 'stv-zoom-tag', text: `${partName(z)} · ${z.scale.toFixed(1)}×` })]);
    place(box, part); shade.style.clipPath = hole(part);
    layer.replaceChildren(shade, box);
  }
  // A drag on the preview: a corner makes the part larger or smaller around its middle, a drawing makes a new one.
  let drag = null;
  const at = event => { const r = layer.getBoundingClientRect(); return { x: Math.max(0, Math.min(1, (event.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (event.clientY - r.top) / r.height)) }; };
  layer.addEventListener('pointerdown', event => {
    const c = zoomed(), corner = event.target.closest('.stv-zoom-corner'); if (!c || event.button || !(corner || drawing)) return;
    const { rec, stage, frame } = scene(c.beat), z = S.zoomsOf(c.beat, rec, stage)[page.zoom]; event.preventDefault(); event.stopPropagation(); try { layer.setPointerCapture(event.pointerId); } catch { /* a pointer the page did not start */ }
    drag = { c, rec, stage, frame, z, corner: !!corner && !drawing, from: at(event), part: S.partOf(rec, z, stage, frame, recTime(c)) };
  });
  layer.addEventListener('pointermove', event => {
    if (!drag) return;
    const p = at(event), { from, part } = drag;
    if (drag.corner) { const cx = part.x + part.w / 2, cy = part.y + part.h / 2, k = Math.max(Math.abs(p.x - cx) / (part.w / 2), Math.abs(p.y - cy) / (part.h / 2)), scale = Math.max(1, Math.min(2, drag.z.scale / Math.max(.1, k))), r = drag.z.scale / scale; drag.scale = Math.round(scale * 10) / 10; drag.now = { x: cx - part.w * r / 2, y: cy - part.h * r / 2, w: part.w * r, h: part.h * r }; }
    else drag.now = { x: Math.min(from.x, p.x), y: Math.min(from.y, p.y), w: Math.abs(p.x - from.x), h: Math.abs(p.y - from.y) };
    const box = layer.querySelector('.stv-zoom-box'), shade = layer.querySelector('.stv-zoom-shade'); if (box) { place(box, drag.now); shade.style.clipPath = hole(drag.now); }
  });
  const drop = event => {
    if (!drag) return;
    const d = drag; drag = null; layerKey = ''; const done = event.type === 'pointerup' && d.now && page;
    if (done && d.corner) set(x => zoomTo(x, S.changeZoom(S.ownZooms({ ...d.c.beat, screen: x }, d.rec, d.stage), page.zoom, { scale: d.scale }, d.rec)));
    else if (done && d.now.w > .02 && d.now.h > .02) { drawing = null; set(x => zoomTo(x, S.changeZoom(S.ownZooms({ ...d.c.beat, screen: x }, d.rec, d.stage), page.zoom, S.zoomFromPart(d.rec, d.now, d.stage, d.frame, recTime(d.c)), d.rec))); }
    editor.draw();
  };
  layer.addEventListener('pointerup', drop); layer.addEventListener('pointercancel', drop);

  // -- Kairos asks, over the prompt bar; and in the video's chat --
  function askParts(take, list) {
    const words = S.askWords(take), open = take.request ? {} : { disabled: true };
    return { words: el('span', { class: 'stv-ask-words' }, [el('strong', { text: words.title }), el('span', { text: words.line })]),
      no: B.outline('Don’t record', () => answer(take, 'reject'), open), yes: B.gold('Record', () => answer(take, 'once'), open), steps: list ? steps(null, take) : null };
  }
  let stepsOpen = false;
  function drawAsk() {
    const take = takes.find(t => t.state === 'asking'), key = take ? JSON.stringify([take.id, take.request?.id, stepsOpen]) : '';
    if (ask.dataset.key === key) return;
    ask.dataset.key = key; ask.hidden = !take;
    if (!take) { stepsOpen = false; ask.replaceChildren(); return; }
    const a = askParts(take, stepsOpen), list = el('button', { type: 'button', class: 'stv-btn stv-quiet', 'aria-expanded': String(stepsOpen), text: 'Steps' });
    list.addEventListener('click', () => { stepsOpen = !stepsOpen; drawAsk(); ask.querySelector('.stv-quiet')?.focus(); });
    ask.replaceChildren(V.icon('record', 16), a.words, el('span', { class: 'stv-ask-actions' }, [list, a.no, a.yes]), ...(a.steps ? [a.steps] : []));
  }
  const shotOf = take => { const index = editor.project().beats.findIndex(b => b.id === take.beat_id), beat = editor.project().beats[index]; return { index, no: V.pad(index + 1), name: beat ? editor.name(beat, index) : take.title }; };
  const still = take => { const rec = take.recording && recording(take.recording); return rec ? el('img', { class: 'stv-screen-still', alt: '', src: `${endpoint}/assets/recording/${take.recording}/${pictureAt(rec, rec.seconds * .6)}.jpg` }) : take.picture ? el('img', { class: 'stv-screen-still', alt: '', src: `${endpoint}/takes/${take.id}/picture?n=${Math.round((take.at || 0) * 10)}` }) : el('span', { class: 'stv-screen-still' }); };
  // What is being recorded, as the last thing in the video's chat; null when nothing is.
  function chatCard() {
    const mine = takes.filter(t => ['asking', 'waiting', 'filming', 'new', 'failed'].includes(t.state)).map(t => ({ t, ...shotOf(t) })).filter(x => x.index >= 0).sort((a, b) => a.index - b.index);
    if (!mine.length) return null;
    const of = (...states) => mine.filter(x => states.includes(x.t.state)), asking = of('asking')[0], going = of('filming')[0] || of('waiting')[0], fresh = of('new'), failed = of('failed');
    const line = (x, ...right) => el('span', { class: 'stv-shot-card-line' }, [el('span', { class: 'stv-ell' }, [el('span', { class: 'stv-no', text: x.no }), x.name]), ...right]);
    const kip = (words, ...nodes) => el('div', { class: 'stv-kip', 'data-recording': '' }, [el('div', { class: 'stv-kip-head' }, [V.kipMark(), el('span', { text: 'Kip' })]), ...(words ? [el('p', { class: 'stv-reply', text: words })] : []), ...nodes]);
    if (asking) { const a = askParts(asking.t, true); return kip('', el('section', { class: 'stv-chat-ask', role: 'status' }, [el('div', { class: 'stv-chat-ask-top' }, [a.words, el('span', { class: 'stv-ask-actions' }, [a.no, a.yes])]), a.steps])); }
    if (going) { const parts = mine.filter(x => x.t.state !== 'failed'); return kip('', el('div', { class: 'stv-shot-card stv-going-card' }, [el('span', { class: 'stv-going-picture' }, [still(going.t), el('span', { class: 'stv-screen-edge', 'aria-hidden': 'true' })]),
      el('span', { class: 'stv-going-line' }, [el('span', { text: parts.length > 1 ? `Recording, ${parts.indexOf(going) + 1} of ${parts.length}` : 'Recording' }), el('span', { class: 'stv-dim', text: S.leftWords(going.t.left) })]), bar(going.t.at || 0, going.t.seconds), line(going, B.outline('Stop', () => stop(going.t), { class: 'stv-btn stv-small' }))])); }
    const list = [...failed, ...fresh].sort((a, b) => a.index - b.index), count = fresh.length;
    const words = [...failed.map(x => `Shot ${x.no}: ${S.failedWords(x.t).replace(/^./, c => c.toLowerCase())}. ${x.t.error || ''}`.trim()), failed.length && count ? `${fresh.map(x => `Shot ${x.no}`).join(', ')} ${count === 1 ? 'is' : 'are'} recorded.` : count === 1 ? 'It is recorded.' : count === 2 ? 'Both are recorded.' : count ? `All ${count} are recorded.` : ''].filter(Boolean).join(' ');
    return kip(words, el('div', { class: 'stv-takes' }, list.map(x => el('div', { class: 'stv-shot-card' }, [still(x.t), line(x, x.t.state === 'failed' ? text(S.failedWords(x.t), 'problem') : text(V.clockText(x.t.seconds)))]))),
      el('div', { class: 'stv-ask-actions' }, failed.length ? [B.gold('Fix and record', () => fix(failed[0].t), { glyph: 'own' }), B.outline('Use a picture', () => picture(failed[0].t))]
        : [B.gold(count === 1 ? 'Use it' : count === 2 ? 'Use both' : 'Use all', () => use(fresh.map(x => x.t)), { glyph: 'check' }), B.outline('Record again', async () => { for (const x of fresh) await post(`${endpoint}/takes`, { beat_id: x.t.beat_id }); await refresh(); })]));
  }

  return {
    layer, ask, refresh, panel, openZoom, chatCard, recording,
    // Every part that is on screen, after anything changed.
    draw: () => { drawAsk(); layerNow(); }, overlay: layerNow,
    // The film as the preview and the timeline show it now.
    shown: p => S.previewOf(p, takes, zoomed()?.beat.id),
    lane: clips => S.laneOf(S.previewOf(editor.project(), takes), clips, recording, editor.aspect()), picked: () => zoomed() ? { index: editor.selected(), zoom: page.zoom } : null,
    left: () => { page = null; drawing = null; }, dispose: () => { disposed = true; clearTimeout(timer); },
  };
}
