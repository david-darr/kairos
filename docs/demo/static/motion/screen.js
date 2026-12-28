// A screen recording in a film: where the pointer, a click's ring and the zoom are at a time. Pure arithmetic on what
// the recording stored (core/video_recordings.py), so the same recording always gives the same picture; nothing here draws.
// Places are in the page's own units (rec.view); times are seconds of the recording.
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = p => { const k = clamp(p); return k * k * k * (k * (k * 6 - 15) + 10); };   // starts and ends at rest

const MARGIN = 110;     // film pixels the pointer keeps from the edge before a hidden strip comes in
export const PRESS = .16, RING = .5;
export const ZOOM = { before: .5, after: 1.2, move: .7, fill: .77, narrow: .87, most: 2, soft: 1.25, near: .35, together: 1, readable: 1.6 };

// The number of the picture a recording shows at time t. The last one holds.
export function pictureAt(rec, t) {
  return rec.index[clamp(Math.floor(t * rec.fps + 1e-6), 0, rec.index.length - 1)];
}

// The pointer between two recorded frames, so a slowed stretch still moves evenly.
export function pointerAt(rec, t) {
  const at = clamp(t * rec.fps, 0, rec.pointer.length - 1), n = Math.floor(at + 1e-6), a = rec.pointer[n], b = rec.pointer[Math.min(n + 1, rec.pointer.length - 1)], k = Math.max(0, at - n);
  return { x: a[0] + (b[0] - a[0]) * k, y: a[1] + (b[1] - a[1]) * k };
}

// How the pointer looks: `size` dips while a button is down, `rings` are clicks fading out (p 0 to 1).
export function cursorAt(rec, t) {
  const rings = [], clicks = (rec.events || []).filter(e => e.kind === 'down' && e.t <= t), last = clicks[clicks.length - 1];
  for (const e of clicks) if (t - e.t < RING) rings.push({ x: e.x, y: e.y, p: (t - e.t) / RING });
  const size = last && t - last.t < PRESS * 2 ? 1 - .18 * Math.sin(Math.PI * clamp((t - last.t) / (PRESS * 2))) : 1;
  return { ...pointerAt(rec, t), size, rings };
}

const middle = box => [box[0] + box[2] / 2, box[1] + box[3] / 2];
const joined = (a, b) => { const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]); return [x, y, Math.max(a[0] + a[2], b[0] + b[2]) - x, Math.max(a[1] + a[3], b[1] + b[3]) - y]; };

// Where the app stands. `stage` is {w, h, window}: the film's pixels it has for itself (above the chapter band), and whether it
// is shown as a window or fills them. A scale is film pixels for one of the page's own units.
const fits = (rec, stage) => Math.min(stage.w / rec.view.width, stage.h / rec.view.height);
const fills = (rec, stage) => Math.max(stage.w / rec.view.width, stage.h / rec.view.height);
export function restScale(rec, stage) {
  const whole = fits(rec, stage), tall = stage.h > stage.w * 1.2 ? .673 : .9;
  // A page much taller or wider than the film is shown whole: less than a third of it would not be recognised.
  if (!stage.window) return fills(rec, stage) > whole * 3 ? whole : fills(rec, stage);
  return fills(rec, stage) > whole * 3 ? whole * .917 : Math.max(whole * .917, tall * stage.h / rec.view.height);
}
// Enlarged at most twice, and never far past the recording's own pixels.
const mostScale = (rec, stage) => { const rest = restScale(rec, stage); return Math.max(1, Math.min(ZOOM.most, ZOOM.soft * rec.size[0] / rec.view.width / rest)); };

// How many times larger than at rest the app is shown so that `box` takes about ZOOM.fill of the frame, more of a narrow one.
export function scaleFor(rec, box, stage) {
  const fill = stage.w > stage.h * 1.3 ? ZOOM.fill : ZOOM.narrow;
  return clamp(Math.min(stage.w * fill / Math.max(1, box[2]), stage.h * fill / Math.max(1, box[3])) / restScale(rec, stage), 1, mostScale(rec, stage));
}

// The zooms a recording asks for by itself: what is clicked or typed in, ones close in time or place as one. [{at, until, box, scale, name}]
// The last thing that changes stays in view and large until its line has gone, which is the end: the last named moment's part, or
// what is used after it.
export function autoZooms(rec, stage) {
  const out = [], said = (rec.marks || []).findLast(m => m.name);
  for (const e of rec.events || []) {
    const box = e.target?.box;
    if (!box || !['down', 'key'].includes(e.kind)) continue;
    const at = Math.max(0, e.t - ZOOM.before), until = Math.min(rec.seconds, e.t + ZOOM.after), last = out[out.length - 1];
    if (last) {
      const [ax, ay] = middle(last.box), [bx, by] = middle(box);
      const near = Math.abs(ax - bx) < rec.view.width * ZOOM.near && Math.abs(ay - by) < rec.view.height * ZOOM.near;
      // Two that overlap in time share one zoom wide enough for both, also when they are far apart: the picture never races across.
      if (at < last.until || (near && at <= last.until + ZOOM.together)) { last.box = joined(last.box, box); last.until = Math.max(last.until, until); continue; }
    }
    out.push({ at, until, box: [...box], name: e.target.name || '' });
  }
  const used = (rec.events || []).findLast(e => e.target?.box && ['down', 'key'].includes(e.kind)), last = out[out.length - 1];
  if (said && used && used.t >= said.t) last.until = rec.seconds;
  else if (said?.box && scaleFor(rec, said.box, stage) > 1.04) {
    if (last) last.until = said.t < last.until ? said.t + ZOOM.move : last.until;        // straight there, without drawing back in between
    out.push({ at: said.t, until: rec.seconds, box: [...said.box], name: said.name });
  }
  return out.map(z => ({ ...z, scale: scaleFor(rec, z.box, stage) })).filter(z => z.scale > 1.04);
}

// What a shot's `zoom` says for the film's shape it is drawn in: one value for every shape, or one for each ({'16:9': 'auto',
// '9:16': 'none'}), where a shape it does not name chooses for itself.
export const shapeOf = (w, h) => h > w * 1.2 ? '9:16' : w > h * 1.2 ? '16:9' : '1:1';
export const zoomIn = (zoom, shape) => (zoom && typeof zoom === 'object' && !Array.isArray(zoom) ? zoom[shape] : zoom) ?? 'auto';

// A page that is seen from edge to edge and large enough to read needs no zoom: a phone's page in a tall film. In a wide film the
// same page is small, and lives from its zooms.
const readable = (rec, stage) => { const s = restScale(rec, stage); return s >= ZOOM.readable && rec.view.width * s <= stage.w + .5; };

// The zooms of a shot in one shape: 'auto', 'none', or its own list, where `to` names a mark or an event's part, or is a box. A
// name the recording does not have is returned in `missing` and its zoom is left out.
export function beatZooms(rec, given, stage) {
  const zoom = zoomIn(given, shapeOf(stage.w, stage.h));
  if (zoom === 'none') return { zooms: [], missing: [] };
  if (!Array.isArray(zoom)) return { zooms: readable(rec, stage) ? [] : autoZooms(rec, stage), missing: [] };
  const missing = [], zooms = [];
  for (const z of zoom) {
    const box = Array.isArray(z.to) ? z.to : (rec.marks || []).find(m => m.name === z.to && m.box)?.box || (rec.events || []).find(e => e.target?.name === z.to && e.target.box)?.target.box;
    if (!box) { missing.push(String(z.to)); continue; }
    zooms.push({ at: z.at, until: z.until, box: [...box], name: Array.isArray(z.to) ? '' : z.to, scale: z.scale ? clamp(z.scale, 1, mostScale(rec, stage)) : scaleFor(rec, box, stage) });
  }
  return { zooms: zooms.sort((a, b) => a.at - b.at), missing };
}

// Where the page's corner is on the stage and how large the page is at time t: {x, y, s}. At rest it is centred. Where it
// is much larger than the stage it follows the pointer softly, where only a strip is hidden it stands at its top left until
// the pointer goes there; enlarged it turns to the zoom's part, but keeps its middle the way it is wholly seen anyway. Its edge never comes into the
// stage where it is larger than that.
export function placeAt(rec, zooms, stage, t) {
  const put = (s, c, turn) => { const [x, y] = [[stage.w, rec.view.width, c.x], [stage.h, rec.view.height, c.y]].map(([room, size, at]) => {
    const free = room - size * s, strip = !turn && free < 0 && free > -size * s * .25;
    if (strip) return clamp(room - MARGIN - at * s, free, 0);
    return free > 0 ? free / 2 : clamp(room / 2 - at * s, free, 0); }); return { x, y, s }; };
  const base = restScale(rec, stage), rest = put(base, base * rec.view.width > stage.w + .5 || base * rec.view.height > stage.h + .5 ? follow(rec, t) : { x: 0, y: 0 }, false);
  let from = rest;
  for (const z of zooms) {
    if (z.at > t) break;
    const [x, y] = middle(z.box);
    from = blend(from, put(base * z.scale, { x, y }, true), smooth((t - z.at) / ZOOM.move));
    if (t > z.until) from = blend(from, rest, smooth((t - z.until) / ZOOM.move));
  }
  return from;
}
const blend = (a, b, k) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, s: a.s + (b.s - a.s) * k });
function follow(rec, t) {
  let x = 0, y = 0;
  for (let i = -10; i <= 10; i++) { const p = pointerAt(rec, t + i * .08); x += p.x; y += p.y; }      // the pointer's middle over 1.6 seconds
  return { x: x / 21, y: y / 21 };
}

// The way of the pointer from one place to another, one place a frame: 0.45 to 0.9 seconds by distance, at rest at both ends,
// on a slight curve as a hand moves. The recorder moves the real pointer along it.
export function pathOf(from, to, fps) {
  const dx = to[0] - from[0], dy = to[1] - from[1], far = Math.hypot(dx, dy);
  if (far < .5) return [[...to]];
  const n = Math.max(1, Math.round(clamp(.45 + far / 2000, .45, .9) * fps)), bend = Math.min(24, far * .06);
  return Array.from({ length: n }, (_, i) => { const k = smooth((i + 1) / n), b = Math.sin(Math.PI * k) * bend; return [from[0] + dx * k - dy / far * b, from[1] + dy * k + dx / far * b]; });
}
