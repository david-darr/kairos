// How a film with a recorded app may open and end (a `title` or `end` beat with `show`): close in, in layers, through the
// name; every scene, desk and phone, one press. Offers, picked by the person or by Kairos: a beat without `show` is the plain
// card, and nothing here is chosen by itself. Board "Kairos Studio: apps in motion". Where things are is showState (pure); the
// app's pictures come from the film's own recordings (screen.js, screenshot.js). Times below are for a five second shot.
import { clamp, contrast, expoOut, lerp, readable, rgb } from './kit.js';
import { fitText } from './layout.js';
import { autoZooms, pictureAt, restScale } from './screen.js';
import { drawLabel, drawPointer, groundOf } from './screenshot.js';

export const OPENINGS = ['close', 'layers', 'name'], ENDINGS = ['scenes', 'two', 'press'];
const smooth = p => { const k = clamp(p); return k * k * k * (k * (k * 6 - 15) + 10); };
const mix = (a, b, k) => `rgb(${rgb(a).map((v, i) => Math.round(v + (rgb(b)[i] - v) * k)).join(' ')})`;
const LENGTH = 5, CELLS = 12;

// Defensive copy of what the server checked (core/video_screen.py show).
export function normalizeShow(input, kind) {
  const list = kind === 'title' ? OPENINGS : kind === 'end' ? ENDINGS : [];
  if (!input || typeof input !== 'object' || !list.includes(input.style)) return null;
  return { style: input.style, recordings: (Array.isArray(input.recordings) ? input.recordings : []).filter(id => /^rec-[a-f0-9]{12}$/.test(id)).slice(0, 6) };
}
// What a way of opening or ending needs of the film's recordings: one press can do without, desk and phone needs one of each.
export const phoneShaped = rec => rec.view.height > rec.view.width * 1.2;
export function canShow(style, recs) {
  return style === 'press' || (style === 'two' ? recs.some(phoneShaped) && recs.some(r => !phoneShaped(r)) : recs.length > 0);
}
const lastOf = rec => pictureAt(rec, rec.seconds);
// The moment a close opening starts at: just before the first thing done in the app.
const opensAt = rec => Math.max(0, ((rec.events || []).find(e => ['down', 'key'].includes(e.kind))?.t ?? .3) - .3);
const cellPicture = (recs, i) => { const rec = recs[i % recs.length], round = Math.floor(i / recs.length), rounds = Math.ceil(CELLS / recs.length); return pictureAt(rec, rec.seconds * (round + .8) / rounds); };

// The pictures the shot needs at `seconds`: [[index into recs, picture]].
export function showPictures(show, recs, seconds) {
  if (!recs.length) return [];
  if (show.style === 'close') return [[0, pictureAt(recs[0], opensAt(recs[0]) + seconds)]];
  if (show.style === 'scenes') return Array.from({ length: CELLS }, (_, i) => [i % recs.length, cellPicture(recs, i)]);
  if (show.style === 'two') return [recs.findIndex(r => !phoneShaped(r)), recs.findIndex(phoneShaped)].map(i => [i, lastOf(recs[i])]);
  return [[0, show.style === 'press' ? lastOf(recs[0]) : pictureAt(recs[0], 0)]];
}

// Named parts of the page that can stand above it: not the whole of it, not one inside another.
export function partsOf(rec) {
  const out = [], area = rec.view.width * rec.view.height;
  for (const box of [...(rec.marks || []).map(m => m.box), ...(rec.events || []).map(e => e.target?.box)]) {
    if (!box || box[2] * box[3] > area * .4 || box[2] < 12 || box[3] < 12) continue;
    if (out.some(o => box[0] < o[0] + o[2] && o[0] < box[0] + box[2] && box[1] < o[1] + o[3] && o[1] < box[1] + box[3])) continue;
    out.push(box);
    if (out.length === 6) break;
  }
  return out;
}
// Between two places: the size grows evenly and the picture keeps to one straight zoom.
function between(a, b, k) {
  const s = Math.exp(lerp(Math.log(a.s), Math.log(b.s), k)), q = Math.abs(b.s - a.s) < 1e-6 ? k : (s - a.s) / (b.s - a.s);
  return { x: lerp(a.x, b.x, q), y: lerp(a.y, b.y, q), s };
}
const centred = (rec, w, h, share, cx = .5, cy = .5) => { const s = Math.min(w / rec.view.width, h / rec.view.height) * share; return { x: w * cx - rec.view.width * s / 2, y: h * cy - rec.view.height * s / 2, s }; };

function words(text, role, box, size, measure, k, more = {}) {
  if (!text || k <= 0) return null;
  const fit = fitText(text, box, { min: size[0], max: size[1], measure: (v, n) => measure(v, n, role) }), tall = fit.lines.length * fit.lineHeight;
  const widths = fit.lines.map(l => measure(l, fit.size, role)), wide = Math.max(...widths);
  return { text: fit.text, lines: fit.lines, size: fit.size, lineHeight: fit.lineHeight, role, k: clamp(k), indent: widths.map(v => box.middle ? (wide - v) / 2 : box.right ? wide - v : 0), truncated: fit.truncated, rise: (1 - clamp(k)) * fit.size * .4,
    x: box.right ? box.x + box.w - wide : box.middle ? box.x + (box.w - wide) / 2 : box.x, y: box.up ? box.y + box.h - tall : box.y, w: wide, h: tall, ...more };
}

// Everything on screen at `seconds` of a shot that lasts `length`. `foot`: where the film's captions begin, or its lower edge.
export function showState(show, beat, recs, seconds, length, { w, h, foot = h, measure }) {
  const u = seconds * Math.max(1, LENGTH / Math.max(.5, length)), wait = Math.max(0, length - LENGTH) * .5, late = u - wait;     // a longer shot holds its words longer
  const tall = h > w * 1.2, wide = w > h * 1.2, left = w * .066, rec = recs[0], out = { style: show.style, apps: [], words: [], u };
  const title = [tall ? 84 : 72, tall ? 170 : 150], body = [tall ? 42 : 34, tall ? 60 : 52], sample = recs.some(r => r.sample);
  const bottom = Math.min(foot, h) - (foot < h ? 24 : h * .07) - (sample && !wide ? 72 : 0);       // clear of the Sample data label
  const stack = (x, y, width, k, k2, more = {}) => {        // the name with its line under it, from y down
    const name = words(beat.text, 'title', { x, y, w: width, h: Math.min(title[1] * 2.3, bottom - y - (beat.sub ? body[1] * 1.6 : 0)), ...more }, [48, title[1]], measure, k), line = words(beat.sub, 'body', { x, y: y + (name ? name.h : title[1]) + body[1] * .35, w: width, h: body[1] * 2.4, ...more }, body, measure, k2);
    return [name, line].filter(Boolean);
  };
  if (show.style === 'close') {
    const zoom = autoZooms(rec, { w, h, window: true })[0], [bx, by, bw, bh] = zoom?.box || [rec.pointer[0][0] - rec.view.width * .15, rec.pointer[0][1] - rec.view.height * .15, rec.view.width * .3, rec.view.height * .3];
    const cover = Math.max(w / rec.view.width, h / rec.view.height), s = clamp(Math.min(w * .8 / bw, h * .5 / bh), cover, Math.max(cover, 1.6 * rec.size[0] / rec.view.width));
    const near = { x: clamp(bw * s > w * .92 ? w * .06 - bx * s : w / 2 - (bx + bw / 2) * s, w - rec.view.width * s, 0), y: clamp(h * .42 - (by + bh / 2) * s, h - rec.view.height * s, 0), s };
    const middle = centred(rec, w, h, .88), side = (wide ? h * .65 : w * (phoneShaped(rec) ? .62 : 1.02)) / (wide ? rec.view.height : rec.view.width);
    const last = wide ? { x: w * (phoneShaped(rec) ? .62 : .5), y: h * .18, s: side } : { x: w * (phoneShaped(rec) ? .19 : .08), y: h * .42, s: side };
    out.apps.push({ rec: 0, picture: pictureAt(rec, opensAt(rec) + seconds), ...(late < 2.6 ? between(near, middle, smooth((late - 1.5) / 1.1)) : between(middle, last, smooth((late - 2.6) / 1.1))) });
    const k = expoOut((late - 3.2) / .7), k2 = expoOut((late - 3.45) / .7);
    out.words.push(...(wide ? stack(left, h * .39, w * .4, k, k2) : stack(w * .08, h * .11, w * .84, k, k2)));
  } else if (show.style === 'layers') {
    const lift = 1 - smooth((late - 1.7) / 2), from = centred(rec, w, h, wide ? .72 : .95, wide ? .74 : .62, wide ? .4 : .36), to = centred(rec, w, h, .9), at = between(from, to, 1 - lift);
    out.apps.push({ rec: 0, picture: pictureAt(rec, 0), ...at, tilt: 52 * lift, turn: (-34 + 5 * Math.min(1, u / 4)) * lift, parts: lift > 0 ? partsOf(rec).map((box, i) => ({ box, up: (90 + 40 * (i % 3)) * lift })) : [], lift });
    const k = expoOut((u - .15) / .7) * (1 - smooth((late - 1.7) / .5)), room = w * (wide ? (foot < h ? .3 : .37) : .84);       // beside the leaning page
    const low = bottom - (beat.sub ? body[1] * 1.6 : 0), name = words(beat.text, 'title', { x: left, y: low - h * .3, w: room, h: h * .3, up: true }, [48, title[1]], measure, k);
    if (name) out.words.push(name, ...[words(beat.sub, 'body', { x: left, y: name.y + name.h + body[1] * .3, w: room, h: body[1] * 1.3 }, body, measure, k)].filter(Boolean));
  } else if (show.style === 'name') {
    const cover = Math.max(w / rec.view.width, h / rec.view.height), rest = restScale(rec, { w, h, window: false }), s = Math.max(rest, cover) * lerp(1.08, 1, smooth(late / 3.4)), k = clamp((late - 1.7) / 1.7);
    out.apps.push({ rec: 0, picture: pictureAt(rec, 0), x: (w - rec.view.width * s) / 2, y: Math.min(0, (h - rec.view.height * s) * .2), s, full: true });
    const high = Math.min(foot, h), under = beat.sub ? body[1] * 1.8 : 0, name = words(beat.text, 'title', { x: w * .08, y: 0, w: w * .84, h: high * .84 - under, middle: true }, [title[0], w * .2], measure, 1);
    if (name && k < 1) {
      name.x = (w - name.w) / 2; name.y = (high - name.h - under) / 2;
      out.mask = { ...name, zoom: k * k * (3 - 2 * k), tint: lerp(.86, 0, clamp(k * 1.7)), ground: 1 - smooth((k - .62) / .38), open: expoOut((u - .1) / .6) };
      if (!k) out.words.push({ ...name, k: out.mask.open, rise: 0, drawn: true });
      const line = words(beat.sub, 'body', { x: w * .1, y: name.y + name.h + body[1] * .5, w: w * .8, h: body[1] * 1.3, middle: true }, body, measure, expoOut((u - .4) / .6) * (1 - clamp(k * 5)));
      if (line) out.words.push(line);
    }
  } else if (show.style === 'scenes') {
    const cw = w * (wide ? .46 : .82), ch = cw * .6, gap = cw * .045, zoom = lerp(1.18, .86, smooth(u / 4.4)), across = 4, down = CELLS / across;
    out.grid = { zoom, turn: -5, tilt: 26, cells: Array.from({ length: CELLS * 2 }, (_, i) => {        // the grid once more below itself, moved along, so a tall frame is full too
      const col = i % across, row = Math.floor(i / across), n = (i * 5 + Math.floor(i / CELLS) * 3) % CELLS;       // neighbours show different moments
      return { rec: n % recs.length, picture: cellPicture(recs, n), x: (col - across / 2 + (row % 2 ? .28 : .12)) * (cw + gap) - u * w * .012, y: (row - down) * (ch + gap), w: cw, h: ch };
    }) };
    out.dim = .74 * smooth((late - 1.5) / 1);
    out.words.push(...stack(w * .1, Math.min(foot, h) * .4, w * .8, expoOut((late - 2) / .7), expoOut((late - 2.3) / .7), { middle: true }));
  } else if (show.style === 'two') {
    const desk = recs.findIndex(r => !phoneShaped(r)), phone = recs.findIndex(phoneShaped), a = recs[desk], b = recs[phone], room = bottom / h;
    const aw = w * (wide ? .58 : .9), as = Math.min(aw / a.view.width, h * .62 * room / a.view.height), bh = h * (wide ? .72 : tall ? .42 : .56) * room, bs = bh / b.view.height;
    const place = { x: w * (wide ? .066 : .05), y: h * .09, s: as }, k = smooth((u - .8) / 1.6), slide = smooth((u - 1.1) / 1.5);
    out.apps.push({ rec: desk, picture: lastOf(a), ...between(centred(a, w, h, .9), place, k) });
    const px = wide ? w * .7 : tall ? w * .56 - b.view.width * bs * .3 : w * .66, py = wide ? h * .075 : (tall ? h * .33 : h * .2) * Math.min(1, room / .9);
    out.apps.push({ rec: phone, picture: lastOf(b), x: px + (1 - slide) * w * .36, y: py, s: bs, phone: true, roll: 9 * (1 - slide) });
    const kn = expoOut((late - 2.5) / .7), kl = expoOut((late - 2.8) / .7);
    if (wide) {
      const name = words(beat.text, 'title', { x: left, y: place.y + a.view.height * as + 24, w: w * .56, h: Math.max(60, bottom - place.y - a.view.height * as - 24), up: true }, [40, 110], measure, kn);
      const line = words(beat.sub, 'body', { x: w * .64, y: 0, w: w * .294, h: bottom - 64, up: true, right: true }, [30, 46], measure, kl);
      out.words.push(...[name, line].filter(Boolean));
    } else {
      const line = words(beat.sub, 'body', { x: w * .08, y: 0, w: w * .84, h: bottom, up: true }, [30, body[1]], measure, kl), top = py + bh + 24, low = bottom - (beat.sub ? body[1] * 1.35 : 0);
      const name = words(beat.text, 'title', { x: w * .08, y: top, w: w * .84, h: Math.max(60, low - top), up: true }, [44, title[1]], measure, kn);
      out.words.push(...[name, line].filter(Boolean));
    }
  } else if (show.style === 'press') {
    const x = w * (wide ? .073 : .08), room = w * (wide ? .5 : .84), y = h * (wide ? .3 : .12), name = words(beat.text, 'title', { x, y, w: room, h: h * (wide ? .3 : .22) }, [title[0], tall ? 180 : 165], measure, expoOut((u - .4) / .8));
    if (name) out.words.push(name);
    const nameH = words(beat.text, 'title', { x, y, w: room, h: h * (wide ? .3 : .22) }, [title[0], tall ? 180 : 165], measure, 1)?.h || 0;
    const link = words(beat.sub, 'body', { x: 0, y: 0, w: room - 96, h: body[1] * 1.3 }, [30, tall ? 56 : 46], measure, expoOut((u - .9) / .7));
    const grown = smooth(u / 1.5);
    out.picture = { grown: lerp(.55, 1, grown), k: clamp(u / .4), box: wide ? { x: w * .6, y: h * .1, w: w * .36, h: h * .9 } : { x: w * .1, y: h * .42, w: w * .8, h: h * .58 } };
    if (rec) out.picture.app = { rec: 0, picture: lastOf(rec), x: wide ? w * .62 : w * .1, y: wide ? h * .2 : h * .46, s: wide ? h * .62 / rec.view.height : Math.max(w * .8 / rec.view.width, h * .36 / rec.view.height) };
    if (link) {
      const pill = { x, y: y + nameH + body[1] * .7, w: link.w + 96, h: link.h + 44 }, down = clamp((late - 3) / .12), dip = Math.sin(Math.PI * clamp((late - 3) / .32));
      out.pill = { ...pill, k: link.k, fill: smooth(down), dip };
      out.words.push({ ...link, x: pill.x + 48, y: pill.y + 22, rise: 0, pill: true, fill: out.pill.fill });
      const go = smooth((late - 1.7) / 1.2), tx = pill.x + pill.w * .78, ty = pill.y + pill.h * .66;
      if (late > 1.7) out.pointer = { x: lerp(w * .78, tx, go), y: lerp(h * 1.08, ty, go) - Math.sin(Math.PI * go) * h * .03, size: 1 - .18 * dip, ring: late > 3 && late < 3.5 ? (late - 3) / .5 : null, at: [tx, ty] };
    }
  }
  if (sample && (out.apps.length || out.grid || out.picture?.app)) {
    const size = tall ? 30 : 25, width = measure('Sample data', size, 'body') + size * 1.65;
    out.label = { text: 'Sample data', size, w: width, h: size * 2, x: w - width - 48, y: Math.min(foot, h) - size * 2 - (foot < h ? 12 : 30) };
  }
  return out;
}

// The turned page: canvas numbers for a flat picture leaned back by `tilt` and turned by `turn` about its middle; `up` lifts it off.
export function leaned(at, view, tilt, turn, up = 0) {
  const a = tilt * Math.PI / 180, b = turn * Math.PI / 180, s = at.s, cx = at.x + view.width * s / 2, cy = at.y + view.height * s / 2;
  const m = [Math.cos(b) * s, Math.sin(b) * Math.cos(a) * s, -Math.sin(b) * s, Math.cos(b) * Math.cos(a) * s];
  return [...m, cx - (m[0] * view.width + m[2] * view.height) / 2, cy - (m[1] * view.width + m[3] * view.height) / 2 - up * s * Math.sin(a)];
}

function drawApp(g, app, view, img, ground) {
  const { x, y, s } = app, w = view.width * s, h = view.height * s, radius = app.full ? 0 : app.phone ? w * .11 : 18 * Math.min(s, 1.5), rim = app.phone ? w * .035 : 0;
  g.save();
  if (app.roll) { g.translate(x + w / 2, y + h / 2); g.rotate(app.roll * Math.PI / 180); g.translate(-x - w / 2, -y - h / 2); }
  if (!app.full) { g.save(); g.shadowColor = 'rgba(0,0,0,.45)'; g.shadowBlur = 90 * Math.min(s, 1.5); g.shadowOffsetY = 40 * Math.min(s, 1.5); g.fillStyle = app.phone ? '#0b0f0d' : ground; g.beginPath(); g.roundRect(x - rim, y - rim, w + rim * 2, h + rim * 2, radius + rim); g.fill(); g.restore(); }
  g.beginPath(); g.roundRect(x, y, w, h, radius); g.clip(); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  if (img) g.drawImage(img, x, y, w, h); else { g.fillStyle = ground; g.fillRect(x, y, w, h); }
  g.restore();
}
function drawLeaned(g, app, rec, img, ground) {
  const { width, height } = rec.view, kx = rec.size[0] / width, ky = rec.size[1] / height;
  g.save(); g.transform(...leaned(app, rec.view, app.tilt, app.turn)); g.imageSmoothingQuality = 'high';
  g.save(); g.shadowColor = 'rgba(0,0,0,.45)'; g.shadowBlur = 80; g.shadowOffsetY = 40; g.fillStyle = ground; g.beginPath(); g.roundRect(0, 0, width, height, 16); g.fill(); g.restore();
  g.save(); g.beginPath(); g.roundRect(0, 0, width, height, 16); g.clip(); if (img) g.drawImage(img, 0, 0, width, height);
  // Where a part has left the page, the page is empty: the colour just beside it, with the part's soft shade.
  for (const { box, up } of app.parts) {
    const x = box[0] >= 8 ? box[0] - 6 : box[0] + box[2] + 4, y = box[1] >= 8 ? box[1] - 6 : box[1] + box[3] + 4;
    if (img) g.drawImage(img, Math.min(rec.size[0] - 2, x * kx), Math.min(rec.size[1] - 2, y * ky), 1, 1, box[0] - 4, box[1] - 4, box[2] + 8, box[3] + 8);
    g.save(); g.shadowColor = `rgba(12,20,16,${.3 * app.lift})`; g.shadowBlur = 50; g.shadowOffsetX = 20000; g.shadowOffsetY = up * .2; g.fillStyle = '#000000'; g.fillRect(box[0] - 20000, box[1], box[2], box[3]); g.restore();
  }
  g.restore(); g.restore();
  for (const { box, up } of [...app.parts].sort((a, b) => a.up - b.up)) {
    g.save(); g.transform(...leaned(app, rec.view, app.tilt, app.turn, up));
    g.shadowColor = 'rgba(0,0,0,.4)'; g.shadowBlur = 40; g.shadowOffsetY = 30; g.fillStyle = ground; g.beginPath(); g.roundRect(box[0], box[1], box[2], box[3], 10); g.fill(); g.shadowColor = 'transparent';
    g.clip(); g.imageSmoothingQuality = 'high'; if (img) g.drawImage(img, box[0] * kx, box[1] * ky, box[2] * kx, box[3] * ky, box[0], box[1], box[2], box[3]);
    g.restore();
  }
}
function drawWords(g, t, colour, style, font) {
  g.save(); g.globalAlpha *= t.k; g.fillStyle = colour; g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.font = font(style, t.size, t.role);
  t.lines.forEach((line, i) => g.fillText(line, t.x + t.indent[i], t.y + t.rise + i * t.lineHeight + t.size * .9)); g.restore();
}
// A place inside a letter with the most colour around it: the name opens there. Looked for once, in a small picture of the name.
export function opening(mask, size, paint) {
  const [w, h] = size, scale = 4, data = paint?.(Math.ceil(w / scale), Math.ceil(h / scale), 1 / scale);
  const fallback = { x: w / 2, y: h / 2, r: mask.size * .05 };
  if (!data?.length) return fallback;
  const cols = Math.ceil(w / scale), rows = Math.ceil(h / scale), far = new Float32Array(cols * rows); let best = null;
  for (let y = 1; y < rows - 1; y++) for (let x = 1; x < cols - 1; x++) { const i = y * cols + x; far[i] = data[i * 4 + 3] > 200 ? Math.min(far[i - 1] + 1, far[i - cols] + 1, far[i - cols - 1] + 1.41, far[i - cols + 1] + 1.41) : 0; }
  for (let y = rows - 2; y > 0; y--) for (let x = cols - 2; x > 0; x--) {
    const i = y * cols + x; far[i] = Math.min(far[i], far[i + 1] + 1, far[i + cols] + 1, far[i + cols + 1] + 1.41, far[i + cols - 1] + 1.41);
    const worth = far[i] - Math.hypot((x - cols / 2) / cols, (y - rows / 2) / rows) * 2;
    if (far[i] > 1 && (!best || worth > best.worth)) best = { worth, x: (x + .5) * scale, y: (y + .5) * scale, r: far[i] * scale };
  }
  return best || fallback;
}

// The colours of a show: the first three stand on the look's dark ground, the name and one press on its own background.
export function coloursOf(show, style) {
  const own = ['name', 'press'].includes(show.style), dark = groundOf(style);
  return own ? { ground: style.bg, ink: readable(style.text, style.bg, style.palette), accent: readable(style.accent, style.bg, style.palette), dark } : { ground: dark.ground, ink: dark.ink, accent: style.accent, dark };
}
const inkOn = colour => contrast('#ffffff', colour) >= contrast('#14201a', colour) ? '#ffffff' : '#14201a';

// `pictureOf(index into recs, n)`: the recording's picture; `image`: the beat's own picture; `scratch(w, h)`: a clear canvas to draw
// on; `remember(key, find)`: keeps where the name opens.
export function drawShow(g, show, state, recs, { w, h, style, font, pictureOf, image, scratch, remember }) {
  const c = coloursOf(show, style), light = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  g.save(); g.fillStyle = show.style === 'name' || show.style === 'press' ? style.bg : c.dark.deep; g.fillRect(0, 0, w, h);
  if (show.style === 'press') { g.save(); g.translate(w * .8, h); g.scale(w * .5, h * .7); light.addColorStop(0, style.plain ? style.bg : mix(style.bg, style.accent, .22)); light.addColorStop(1, style.bg); g.fillStyle = light; g.fillRect(-2, -2, 4, 4); g.restore(); }
  else if (show.style !== 'name') { g.save(); g.translate(w * .18, 0); g.scale(w * 1.2, h * .9); light.addColorStop(0, c.dark.glow); light.addColorStop(.48, c.dark.mid); light.addColorStop(1, c.dark.deep); g.fillStyle = light; g.fillRect(-1, -1, 3, 3); g.restore(); }
  for (const app of state.apps) { const rec = recs[app.rec], img = pictureOf(app.rec, app.picture); if (app.tilt) drawLeaned(g, app, rec, img, c.dark.ground); else drawApp(g, app, rec.view, img, c.dark.ground); }
  if (state.grid) {
    const { zoom, turn, tilt, cells } = state.grid, [a, b, d, e] = leaned({ x: 0, y: 0, s: zoom }, { width: 0, height: 0 }, tilt, turn);
    g.save(); g.transform(a, b, d, e, w / 2, h / 2); g.imageSmoothingQuality = 'high';
    for (const cell of cells) {
      const img = pictureOf(cell.rec, cell.picture), rec = recs[cell.rec];
      g.save(); g.beginPath(); g.roundRect(cell.x, cell.y, cell.w, cell.h, 14); g.clip(); g.fillStyle = c.dark.ground; g.fillRect(cell.x, cell.y, cell.w, cell.h);
      const s = Math.max(cell.w / rec.view.width, cell.h / rec.view.height); if (img) g.drawImage(img, cell.x + (cell.w - rec.view.width * s) / 2, cell.y, rec.view.width * s, rec.view.height * s);
      g.restore();
    }
    g.restore();
    if (state.dim) { g.save(); g.globalAlpha = state.dim; g.fillStyle = c.dark.ground; g.fillRect(0, 0, w, h); g.restore(); }
  }
  if (state.mask && state.mask.ground > 0) {
    const m = state.mask, write = (t, colour) => { t.font = font(style, m.size, 'title'); t.textAlign = 'left'; t.textBaseline = 'alphabetic'; t.fillStyle = colour; m.lines.forEach((line, i) => t.fillText(line, m.x + m.indent[i], m.y + i * m.lineHeight + m.size * .9)); };
    const at = remember(`${m.text}|${m.size}`, () => opening(m, [w, h], scratch && ((cols, rows, k) => { const t = scratch(cols, rows); t.scale(k, k); write(t, '#000000'); t.setTransform(1, 0, 0, 1, 0, 0); return t.getImageData?.(0, 0, cols, rows)?.data; })));
    const most = Math.hypot(w, h) * 1.05 / Math.max(2, at.r), zoom = Math.exp(Math.log(most) * m.zoom), toward = m.zoom, cx = lerp(at.x, w / 2, toward), cy = lerp(at.y, h / 2, toward);
    const t = scratch(w, h); t.save(); t.fillStyle = style.bg; t.fillRect(0, 0, w, h);
    t.translate(cx, cy); t.scale(zoom, zoom); t.translate(-at.x, -at.y);
    t.globalCompositeOperation = 'destination-out'; t.globalAlpha = m.open; write(t, '#000000');
    if (m.tint > 0) { t.globalCompositeOperation = 'source-over'; t.globalAlpha = m.tint * m.open; write(t, c.accent); }
    t.restore();
    g.save(); g.globalAlpha = m.ground; g.drawImage(t.canvas, 0, 0, w, h); g.restore();
  }
  if (state.picture) {
    const { box, grown, k, app } = state.picture;
    g.save(); g.globalAlpha = k; g.translate(box.x + box.w / 2, h); g.scale(grown, grown); g.translate(-box.x - box.w / 2, -h);
    if (image) { const s = Math.min(box.w / image.width, box.h / image.height); g.drawImage(image, box.x + (box.w - image.width * s) / 2, box.y + box.h - image.height * s, image.width * s, image.height * s); }
    else if (app) drawApp(g, app, recs[app.rec].view, pictureOf(app.rec, app.picture), c.dark.ground);
    g.restore();
  }
  if (state.pill) {
    const p = state.pill, s = 1 - .03 * p.dip;
    g.save(); g.globalAlpha = p.k; g.translate(p.x + p.w / 2, p.y + p.h / 2); g.scale(s, s); g.translate(-p.x - p.w / 2, -p.y - p.h / 2);
    g.beginPath(); g.roundRect(p.x, p.y, p.w, p.h, 24); g.lineWidth = 3; g.strokeStyle = c.accent; g.stroke();
    if (p.fill) { g.globalAlpha = p.k * p.fill; g.fillStyle = c.accent; g.fill(); }
    g.restore();
  }
  for (const t of state.words) if (!t.drawn) drawWords(g, t, wordColour(show, t, style).color, style, font);
  if (state.pointer) {
    const { x, y, size, ring, at } = state.pointer;
    if (ring !== null) { const r = 42 * (1.1 - .75 * (1 - ring) ** 3); g.save(); g.globalAlpha = (1 - ring) ** 3; g.strokeStyle = c.accent; g.lineWidth = 6; g.beginPath(); g.arc(at[0], at[1], r, 0, Math.PI * 2); g.stroke(); g.restore(); }
    drawPointer(g, x, y, 96 / 24 * size);
  }
  if (state.label) drawLabel(g, state.label, style, font);
  g.restore();
}
function wordColour(show, t, style) {
  const c = coloursOf(show, style);
  if (t.drawn) return { color: c.accent, bg: style.bg };
  if (t.pill) return t.fill > .5 ? { color: inkOn(c.accent), bg: c.accent } : { color: c.accent, bg: style.bg };
  return { color: c.ink, bg: show.style === 'scenes' ? mix(c.ground, '#ffffff', .26) : c.ground };
}

// For the checks (core/video_checks.py): the words with their size, place and colours, and which recordings are shown.
export function showLayout(show, state, beat, style) {
  const out = state.words.filter(t => t.k > .02).map(t => ({ beat: beat.id, kind: 'text', role: t.role, show: show.style, text: t.text, fontSize: t.size, opacity: t.k, truncated: t.truncated, x: t.x, y: t.y + t.rise, w: t.w, h: t.h, ...wordColour(show, t, style) }));
  if (state.label) out.push({ beat: beat.id, kind: 'text', role: 'label', show: show.style, text: state.label.text, fontSize: state.label.size, opacity: 1, color: '#c9bba8', bg: '#2a221c', x: state.label.x, y: state.label.y, w: state.label.w, h: state.label.h });
  out.push({ beat: beat.id, kind: 'show', style: show.style, sample: !!state.label });
  return out;
}
