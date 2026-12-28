// The screen shot (a beat of kind `screen`): a recording of an app in a window or filling the frame, with its own pointer,
// a ring on each click, zooms, the chapter band under it and the "Sample data" label. Board "Kairos Studio: apps in motion".
// Where things are comes from screen.js; the pictures and the look come from the engine. Sizes are for a 1080 frame.
import { clamp, luminance, rgb } from './kit.js';
import { ZOOM, beatZooms, cursorAt, pictureAt, placeAt } from './screen.js';

const POINTER = 'M4 2.5l15.5 12.2-7 .9 4.1 7.3-3 1.6-4-7.4L4.6 22z', TIP = [4, 2.5];
const SIZE = { small: 63, large: 96 };
const one = (v, list, fallback) => list.includes(v) ? v : fallback;
const number = (v, low, high, fallback) => Number.isFinite(v) ? clamp(v, low, high) : fallback;

// Defensive copy of what the server checked (core/video_screen.py).
export function normalizeScreen(input) {
  const s = input && typeof input === 'object' ? input : {};
  const out = { recording: /^rec-[a-f0-9]{12}$/.test(s.recording) ? s.recording : '', from: number(s.in, 0, 60, 0), to: number(s.out, 0, 60, 60), speed: number(s.speed, .5, 4, 1),
    frame: one(s.frame, ['full', 'window'], 'window'), cursor: one(s.cursor, ['off', 'small', 'large'], 'small'), clicks: s.clicks !== false, band: s.chapter_line !== false, zoom: 'auto' };
  const zoom = value => value === 'none' ? 'none' : !Array.isArray(value) ? 'auto' : value.slice(0, 20).filter(z => z && Number.isFinite(z.at) && Number.isFinite(z.until)).map(z => ({ to: Array.isArray(z.to) ? z.to.map(Number) : String(z.to || ''), at: z.at, until: z.until, ...(Number.isFinite(z.scale) ? { scale: z.scale } : {}) }));
  out.zoom = s.zoom && typeof s.zoom === 'object' && !Array.isArray(s.zoom) ? Object.fromEntries(['16:9', '9:16', '1:1'].filter(shape => shape in s.zoom).map(shape => [shape, zoom(s.zoom[shape])])) : zoom(s.zoom);
  return out;
}
export function normalizeRecording(r) {
  if (!r || typeof r !== 'object' || !Array.isArray(r.index) || !r.index.length || !Array.isArray(r.pointer) || r.pointer.length !== r.index.length || !(r.view?.width > 0) || !(r.view?.height > 0)) return null;
  return { view: r.view, size: Array.isArray(r.size) ? r.size : [r.view.width, r.view.height], fps: r.fps === 60 ? 60 : 30, seconds: r.index.length / (r.fps === 60 ? 60 : 30), index: r.index, pointer: r.pointer, events: Array.isArray(r.events) ? r.events : [], marks: Array.isArray(r.marks) ? r.marks : [], sample: r.sample === true };
}

// The second of the recording a shot shows `seconds` after it began; the last picture holds under a longer spoken line.
export const momentOf = (screen, rec, seconds) => clamp(screen.from + seconds * screen.speed, 0, Math.min(screen.to, rec.seconds) - 1e-4);
export const pictureOf = (screen, rec, seconds) => pictureAt(rec, momentOf(screen, rec, seconds));

// What the band says and how far the film is: the chapter's name and the shot's line, a bar for each chapter. A film without
// chapters names the shot itself and has a bar for each of its screen shots; one bar alone says nothing, so there is none.
// A recording with named moments (its `mark` steps) changes the line with them: the shot's own words until the first one, then the
// name of the one it is at. `at` is the moment of the recording. `all` are the lines the shot has, so that all are set in one size.
export function bandOf(project, beat, t, rec = null, at = 0) {
  if (!beat.screen.band) return null;
  const chapters = project.chapters || [], shots = project.beats.filter(b => b.kind === 'screen');
  const parts = chapters.length ? chapters : shots, now = chapters.length ? chapters.findLastIndex(c => c.start <= beat.start + 1e-6) : shots.indexOf(beat);
  const title = chapters.length ? chapters[Math.max(0, now)].title : '', pair = (name, line) => ({ name: name || line, line: name ? line : '' });
  const own = title ? pair(title, beat.text || beat.sub) : pair(beat.text, beat.sub), marks = (rec?.marks || []).filter(m => m.name && m.t < beat.screen.to - 1e-6), mark = marks.findLast(m => m.t <= at + 1e-6);
  const said = m => title ? pair(title, m.name) : pair(m.name, ''), words = mark ? said(mark) : own;
  if (!own.name && !marks.length) return null;
  return { ...words, ...(marks.length ? { all: [own, ...marks.map(said)].filter(l => l.name), fresh: mark ? clamp((at - mark.t) / beat.screen.speed / .3) : 1 } : {}), bars: parts.length > 1 ? parts.map(p => clamp((t - p.start) / Math.max(.01, p.end - p.start))) : [] };
}
export const bandHeight = (w, h) => h > w * 1.2 ? 285 : 138;

// The look's own dark ground: its background, or its text colour when the look is light; the glow is the same colour, lighter.
export function groundOf(style) {
  if (style.plain) return { ground: style.bg, ink: style.text, deep: style.bg, mid: style.bg, glow: style.bg };      // a film's own direction: as it was chosen
  const dark = luminance(style.bg) <= luminance(style.text), ground = rgb(dark ? style.bg : style.text), ink = dark ? style.text : style.bg;
  const times = k => `rgb(${ground.map(v => Math.round(Math.min(255, v * k + (k > 1 ? 6 : 0)))).join(' ')})`;
  let glow = 2.3; while (glow > 1 && luminance(times(glow)) > .06) glow -= .1;
  return { ground: times(1), ink, deep: times(.8), mid: times(1 + (glow - 1) * .3), glow: times(glow) };
}
const faded = (color, alpha) => { const [r, g, b] = rgb(color); return `rgba(${r},${g},${b},${alpha})`; };

// Name and line fitted into the band: smaller when they are long, the line cut with an ellipsis when that is not enough.
function bandText(band, w, h, measure) {
  const tall = h > w * 1.2, left = tall ? 60 : 66, room = w - left * 2, gap = 24;
  let name = tall ? 63 : 45, line = tall ? 45 : 34.5, title = band.name, text = band.line, cut = false, short = false;
  const wide = (k, a = title, b = text) => tall ? Math.max(measure(a, name * k, 'title'), b ? measure(b, line * k, 'body') : 0) : measure(a, name * k, 'title') + (b ? gap + measure(b, line * k, 'body') : 0);
  const most = k => Math.max(1, ...(band.all || [band]).map(l => wide(k, l.name, l.line)));
  let k = clamp(room / most(1), .72, 1);
  while (k > .72 && most(k) > room) k = Math.max(.72, k - .005);       // type never measures quite in proportion to its size
  while (text && wide(k) > room && text.length > 1) { text = text.slice(0, -1).trimEnd(); cut = true; if (wide(k) + measure('…', line * k, 'body') <= room) break; }
  if (band.all) while (measure(title, name * k, 'title') > room && title.length > 1) { title = title.replace(/…$/, '').slice(0, -1).trimEnd() + '…'; short = true; }
  name *= k; line *= k;
  const bars = band.bars.length ? 6 + (tall ? 24 : 18) : 0, foot = h - (tall ? 69 : 30) - bars;
  const names = { text: title, size: name, x: left, w: measure(title, name, 'title'), short };
  if (tall) { const lineTop = foot - (text ? line * 1.2 : 0); return { left, room, tall, cut, name: { ...names, y: lineTop - (text ? 3 : 0) - name * 1.2 + name * .95 }, line: { text: text + (cut ? '…' : ''), size: line, x: left, y: lineTop + line * .95 } }; }
  const base = foot - name * 1.2 + name * .95;
  return { left, room, tall, cut, name: { ...names, y: base }, line: { text: text + (cut ? '…' : ''), size: line, x: left + names.w + gap, y: base } };
}

// Everything about the shot at `seconds`, for the drawing and for the checks.
export function screenState(project, beat, rec, seconds, t, w, h, measure) {
  const band = bandOf(project, beat, t, rec, rec ? momentOf(beat.screen, rec, seconds) : 0), stage = { w, h: h - (band ? bandHeight(w, h) : 0), window: beat.screen.frame === 'window' };
  const state = { band, stage, words: band && bandText(band, w, h, measure) };
  if (!rec) return state;
  const at = momentOf(beat.screen, rec, seconds), { zooms, missing } = beatZooms(rec, beat.screen.zoom, stage), place = placeAt(rec, zooms, stage, at), cursor = cursorAt(rec, at);
  const on = p => ({ x: place.x + p.x * place.s, y: place.y + p.y * place.s });
  return { ...state, at, place, zooms, missing, picture: pictureAt(rec, at), pointer: { ...on(cursor), size: cursor.size, rings: cursor.rings.map(r => ({ ...on(r), p: r.p })) },
    label: rec.sample ? sampleLabel(beat.screen, rec, zooms, stage, band, w, h, measure) : null };
}

// Where "Sample data" stands: one place for the whole shot, also while the app under it is enlarged. Over the app's lower right corner,
// above where an app's own controls are; when the shot uses or shows something there, over another corner; when none is free, outside
// the app's picture: beside it, or in the band after its words.
const CLEAR = 56, labels = new WeakMap();
function sampleLabel(screen, rec, zooms, stage, band, w, h, measure) {
  const lines = band ? (band.all || [{ name: band.name, line: band.line }]) : [], key = JSON.stringify([screen.from, screen.to, screen.cursor, zooms, stage, lines, w, h]), kept = labels.get(rec) || labels.set(rec, new Map()).get(rec);
  if (kept.has(key)) return kept.get(key);
  const from = screen.from, to = Math.min(screen.to, rec.seconds), rest = placeAt(rec, [], stage, from), size = Math.max(24, 17 * Math.min(rest.s, 1.5)), width = measure('Sample data', size, 'body') + size * 1.65, tallness = size * 2;
  const right = Math.min(w - 48, rest.x + rec.view.width * rest.s - 44 * rest.s) - width, left = Math.max(48, rest.x + 44 * rest.s);
  const low = Math.min(stage.h - 30, rest.y + rec.view.height * rest.s - 152 * rest.s) - tallness, high = Math.max(48, rest.y + 152 * rest.s);
  // What the film shows being used, each moment where it then stands: the clicked and typed parts, what a zoom goes to, the pointer.
  const used = [], app = [];
  for (let t = from; t <= to; t += .1) {
    const p = placeAt(rec, zooms, stage, t), on = box => used.push([p.x + box[0] * p.s, p.y + box[1] * p.s, box[2] * p.s, box[3] * p.s]);
    app.push([p.x, p.y, rec.view.width * p.s, rec.view.height * p.s]);
    for (const e of rec.events) if (e.target?.box && t >= e.t - ZOOM.before && t <= e.t + ZOOM.after) on(e.target.box);
    for (const z of zooms) if (t >= z.at + ZOOM.move / 2 && t <= z.until) on(z.box);
    if (screen.cursor !== 'off') { const c = cursorAt(rec, t); on([c.x, c.y, 1, 1]); }
  }
  const hits = ([x, y], boxes, near) => boxes.filter(b => x < b[0] + b[2] + near && x + width > b[0] - near && y < b[1] + b[3] + near && y + tallness > b[1] - near).length;
  const over = [[right, low], [left, low], [right, high], [left, high]], beside = [[w - 48 - width, stage.h - 30 - tallness], [48, stage.h - 30 - tallness]];
  let spot = over.find(c => !hits(c, used, CLEAR)) || beside.find(c => !hits(c, app, 0));
  if (!spot && band) {
    const words = lines.map(l => bandText({ ...band, ...l }, w, h, measure)), end = Math.max(...words.map(v => Math.max(v.name.x + v.name.w, v.line.text ? v.line.x + measure(v.line.text, v.line.size, 'body') : 0))), x = w - words[0].left - width;
    if (x >= end + 24) spot = [x, (v => v.name.y - v.name.size * .33 - tallness / 2)(words[0])];
  }
  spot ||= over.reduce((a, b) => (hits(b, used, 0) < hits(a, used, 0) ? b : a));
  const label = { text: 'Sample data', size, x: spot[0], y: spot[1], w: width, h: tallness };
  kept.set(key, label); return label;
}

export function drawPointer(g, x, y, k) {
  g.save(); g.translate(x, y); g.scale(k, k); g.translate(-TIP[0], -TIP[1]);
  const path = new Path2D(POINTER);
  g.lineJoin = 'round'; g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = 9; g.shadowOffsetY = 4.5; g.fillStyle = '#ffffff'; g.fill(path);
  g.shadowColor = 'transparent'; g.strokeStyle = '#14201a'; g.lineWidth = 1.3; g.stroke(path); g.restore();
}
export function drawLabel(g, l, style, font) {
  g.fillStyle = '#2a221c'; g.strokeStyle = 'rgba(242,232,216,.18)'; g.lineWidth = 1.5; g.beginPath(); g.roundRect(l.x, l.y, l.w, l.h, l.size * .7); g.fill(); g.stroke();
  g.fillStyle = '#c9bba8'; g.font = font(style, l.size, 'body'); g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.fillText(l.text, l.x + l.w / 2, l.y + l.h * .5 + l.size * .34);
}

export function drawScreen(g, state, beat, rec, img, { w, h, style, font }) {
  const { ground, ink, deep, mid, glow } = groundOf(style), { stage, band } = state;
  // The ground: a wide soft light from the upper left.
  g.save(); g.fillStyle = deep; g.fillRect(0, 0, w, h);
  g.translate(w * .18, 0); g.scale(w * 1.2, h * .9);
  const light = g.createRadialGradient(0, 0, 0, 0, 0, 1); light.addColorStop(0, glow); light.addColorStop(.48, mid); light.addColorStop(1, deep);
  g.fillStyle = light; g.fillRect(-1, -1, 3, 3); g.restore();
  g.save(); g.beginPath(); g.rect(0, 0, w, stage.h); g.clip();
  if (rec) {
    const { x, y, s } = state.place, pw = rec.view.width * s, ph = rec.view.height * s, radius = stage.window ? 18 * Math.min(s, 1.5) : 0;
    if (x > 0 || y > 0 || x + pw < w || y + ph < stage.h) {
      const pale = luminance(ground) > .3;       // on a light ground a dark shadow is a smudge
      g.save(); g.shadowColor = pale ? 'rgba(0,0,0,.16)' : 'rgba(0,0,0,.45)'; g.shadowBlur = 90 * Math.min(s, 1.5); g.shadowOffsetY = 40 * Math.min(s, 1.5); g.fillStyle = ground; g.beginPath(); g.roundRect(x, y, pw, ph, radius); g.fill(); g.restore();
      // Where the ground goes on under the line the shadow fades into it, instead of ending at an edge.
      if (band && style.plain) { const deepest = Math.min(90, stage.h * .1), fade = g.createLinearGradient(0, stage.h - deepest, 0, stage.h); fade.addColorStop(0, faded(ground, 0)); fade.addColorStop(1, ground); g.fillStyle = fade; g.fillRect(0, stage.h - deepest, w, deepest); }
    }
    g.save(); g.beginPath(); g.roundRect(x, y, pw, ph, radius); g.clip();
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    if (img) g.drawImage(img, x, y, pw, ph); else { g.fillStyle = ground; g.fillRect(x, y, pw, ph); }
    g.restore();
    const p = state.pointer;
    if (beat.screen.clicks) for (const r of p.rings) {
      g.globalAlpha = (1 - r.p) ** 3; g.strokeStyle = style.accent; g.lineWidth = 6 * (1.1 - .75 * (1 - r.p) ** 3);
      g.beginPath(); g.arc(r.x, r.y, 42 * (1.1 - .75 * (1 - r.p) ** 3), 0, Math.PI * 2); g.stroke();
    }
    g.globalAlpha = 1;
    if (beat.screen.cursor !== 'off') {
      drawPointer(g, p.x, p.y, SIZE[beat.screen.cursor] / 24 * p.size);
    }
  }
  g.restore();
  const label = () => { if (state.label) drawLabel(g, state.label, style, font); };
  if (!band) return label();
  const { name, line, left, room, tall } = state.words;
  g.save(); g.fillStyle = ground; g.fillRect(0, stage.h, w, h - stage.h);
  g.fillStyle = ink; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  g.font = font(style, name.size, 'title'); g.globalAlpha = line.text ? 1 : band.fresh ?? 1; g.fillText(name.text, name.x, name.y); g.globalAlpha = 1;
  if (line.text) { g.globalAlpha = .86 * (band.fresh ?? 1); g.font = font(style, line.size, 'body'); g.fillText(line.text, line.x, line.y); g.globalAlpha = 1; }
  if (band.bars.length) {
    const gap = Math.min(12, room / band.bars.length * .2), each = (room - gap * (band.bars.length - 1)) / band.bars.length, y = h - (tall ? 69 : 30) - 6;
    band.bars.forEach((k, i) => {
      const x = left + i * (each + gap);
      g.fillStyle = faded(ink, .26); g.beginPath(); g.roundRect(x, y, each, 6, 3); g.fill();
      if (k > 0) { g.save(); g.clip(); g.fillStyle = ink; g.fillRect(x, y, each * k, 6); g.restore(); }
    });
  }
  g.restore(); label();
}

// For the checks (core/video_checks.py): the words on screen with their size, place and colours.
export function screenLayout(state, beat, style) {
  const { ground, ink } = groundOf(style), out = [], text = (role, v, colour, bg, box) => out.push({ beat: beat.id, kind: 'text', role, screen: true, text: v.text, fontSize: v.size, color: colour, bg, opacity: 1, ...box });
  if (state.words) {
    const { name, line, left, room, cut } = state.words;
    text('title', name, ink, ground, { x: name.x, y: name.y - name.size * .95, w: Math.min(room, name.w), h: name.size * 1.2, ...(name.short ? { truncated: true } : {}) });
    if (line.text) text('body', line, ink, ground, { x: line.x, y: line.y - line.size * .95, w: left + room - line.x, h: line.size * 1.2, truncated: cut });
  }
  if (state.label) text('label', state.label, '#c9bba8', '#2a221c', { x: state.label.x, y: state.label.y, w: state.label.w, h: state.label.h });
  out.push({ beat: beat.id, kind: 'screen', recording: beat.screen.recording, sample: !!state.label, ...(state.place ? { picture: state.picture, x: state.place.x, y: state.place.y, scale: state.place.s, missing: state.missing } : { waiting: true }) });
  return out;
}
