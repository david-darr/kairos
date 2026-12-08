// The 2.5D World pack (world beats): role figures (rolefigures.js) with ink outlines standing in 3D sets built from code
// primitives, a camera that keeps moving, and a background that stays alive. DOM-free and deterministic in (beat, t):
// this file is the data (sets, props, the camera path, who stands where and does what, ambient life); world3d.js draws
// it with three.js, and its plain 2D painter draws it where WebGL2 is missing. The beat's data is checked by
// core/video_world.py; this file only reads it defensively.
//
// Coordinates are metres, Z up: X to the right, Y away from the camera (the camera stands at negative Y). The cast
// plays on x -4..4, y 0..4. Our own sets and people throughout: no channel's characters or worlds.
import { clamp, hash, inOut, range, seededRandom } from './kit.js';
import { blinkAt, mouthAt, poseAt } from './rig.js';
import { roleFromFlat, roleSpec } from './rolefigures.js';
import { fovs, project } from './stage.js';

export const SETS = ['street', 'office', 'hall', 'market', 'countryside'];
export const TIMES = ['day', 'dusk', 'night'];
export const SHOTS = ['wide', 'medium', 'close', 'low', 'high', 'top'];
export const MOVES = ['push', 'orbit', 'dolly', 'crane', 'pull', 'hold'];
export const PROPS = ['lamp', 'coins', 'box', 'papers', 'tree', 'smoke', 'barrel', 'sign', 'bench', 'lantern'];
export const FACINGS = ['camera', 'left', 'right', 'away'];
export const FACES = ['white', 'own'];
export const WORLD_ACTIONS = ['idle', 'wave', 'point', 'walk', 'jump', 'shrug', 'think', 'nod'];
export const WORLD_EXPRESSIONS = ['neutral', 'happy', 'surprised', 'worried', 'thinking'];
export const SFX = ['boom', 'splat', 'sting', 'riser', 'pop', 'whoosh', 'impact', 'steps', 'gasp'];
export const LIMITS = { cast: 6, extras: 8, props: 10, camera: 8, actions: 24 };
export const INK = '#17141c';
const TAU = Math.PI * 2;
const num = (v, fallback) => Number.isFinite(v) ? v : fallback;
const one = (v, list, fallback) => list.includes(v) ? v : fallback;
const smooth = u => { u = clamp(u); return u * u * (3 - 2 * u); };
// A camera ease that never comes to rest: part linear, part smooth, so there is speed at both ends of a move.
export const glide = u => { u = clamp(u); return .35 * u + .65 * smooth(u); };

// -- the beat's data ---------------------------------------------------------------------------------------------

const ref = v => v && typeof v === 'object' ? (Number.isFinite(v.word) ? { word: Math.max(0, Math.floor(v.word)), after: clamp(num(v.after, 0), 0, 3) }
  : { t: clamp(num(v.t, 0), 0, 120) }) : { t: 0 };
export function normalizeWorld(input) {
  const s = input && typeof input === 'object' ? input : {};
  const cast = (Array.isArray(s.cast) ? s.cast : []).slice(0, LIMITS.cast).filter(m => m && typeof m.character === 'string').map((m, i, all) => ({
    character: m.character.slice(0, 12),
    x: clamp(num(m.x, all.length > 1 ? -.6 + 1.2 * i / (all.length - 1) : 0), -1, 1), y: clamp(num(m.y, i % 2 ? .45 : .25), 0, 1),
    facing: Number.isInteger(m.facing) ? clamp(m.facing, 0, all.length - 1) : one(m.facing, FACINGS, 'camera'),
    expression: one(m.expression, WORLD_EXPRESSIONS, 'neutral'), action: one(m.action, WORLD_ACTIONS, 'idle'), speaking: m.speaking === true,
    scale: clamp(num(m.scale, 1), .6, 1.4),
    move: m.move && typeof m.move === 'object' ? { x: clamp(num(m.move.x, 0), -1, 1), y: clamp(num(m.move.y, .3), 0, 1), at: ref(m.move.at), seconds: clamp(num(m.move.seconds, 2), .3, 20) } : null }));
  const camera = (Array.isArray(s.camera) ? s.camera : []).slice(0, LIMITS.camera).filter(k => k && typeof k === 'object').map((k, i) => ({
    at: i === 0 ? { t: 0 } : ref(k.at), shot: one(k.shot, SHOTS, i ? 'medium' : 'wide'),
    on: Number.isInteger(k.on) && k.on >= 0 && k.on < cast.length ? k.on : 'all', side: clamp(num(k.side, 0), -1, 1),
    move: one(k.move, MOVES, MOVES[i % 4]), cut: k.cut === true }));
  if (!camera.length) camera.push({ at: { t: 0 }, shot: 'wide', on: 'all', side: 0, move: 'push', cut: false });
  return { set: one(s.set, SETS, 'street'), time: one(s.time, TIMES, 'day'), seed: clamp(Math.floor(num(s.seed, 1)), 0, 9999), faces: one(s.faces, FACES, 'white'),
    cast, camera,
    extras: clamp(Math.floor(num(s.extras, 3)), 0, LIMITS.extras),
    props: (Array.isArray(s.props) ? s.props : []).slice(0, LIMITS.props).filter(p => p && PROPS.includes(p.kind)).map(p => ({
      kind: p.kind, x: clamp(num(p.x, 0), -1, 1), y: clamp(num(p.y, .5), 0, 1), size: clamp(num(p.size, 1), .5, 2) })),
    actions: (Array.isArray(s.actions) ? s.actions : []).slice(0, LIMITS.actions).filter(a => a && typeof a === 'object').map(a => ({
      at: ref(a.at), on: Number.isInteger(a.on) && a.on >= 0 && a.on < cast.length ? a.on : null,
      action: WORLD_ACTIONS.includes(a.action) ? a.action : null, expression: WORLD_EXPRESSIONS.includes(a.expression) ? a.expression : null,
      sfx: SFX.includes(a.sfx) ? a.sfx : null, seconds: clamp(num(a.seconds, 1.5), .3, 20) })),
    ambient: s.ambient !== false };
}

// When a {word: n} or {t} moment happens, in seconds into the beat (a word at its aligned start; before alignment the
// words share the line by letters, as core/video_world.event_time does).
export function wordTimes(beat) {
  const length = beat.end - beat.start;
  if (Array.isArray(beat.words) && beat.words.length) return beat.words.map(w => w.start - beat.start);
  const words = String(beat.say || '').split(/\s+/).filter(w => /[\p{L}\p{N}_]/u.test(w));
  const lead = beat.lead ?? .25, speech = Math.max(.2, beat.speech || length - lead - .45), total = words.reduce((n, w) => n + w.length + 1, 0) || 1;
  let at = lead;
  return words.map(w => { const s = at; at += speech * (w.length + 1) / total; return s; });
}
export function timeOf(beat, at) {
  const length = beat.end - beat.start;
  if (Number.isFinite(at?.t)) return clamp(at.t, 0, length);
  if (Number.isFinite(at?.word)) { const starts = wordTimes(beat); return clamp((starts[Math.min(at.word, starts.length - 1)] ?? 0) + (at.after || 0), 0, length); }
  return 0;
}

// The ink look of a character in a world beat: ink outlines on every part, and (faces white) a pure white face that takes
// no shade, whatever the set's light (the cards are unlit). The spec itself is not changed. A role figure's line weight is
// set per frame to the sets' own (inkWidth), so a figure's line matches the toon outlines around it. A flat person (retired)
// is drawn as its role figure.
export function inkSpec(spec, faces = 'white') {
  if (!spec || typeof spec !== 'object') return null;
  if (spec.form === 'flat') spec = roleFromFlat(spec);
  const palette = { ...spec.palette, outline: INK };
  if (spec.form !== 'role') return { ...spec, palette, outline: Math.max(spec.outline || 0, 14) };
  const outfit = { ...spec.outfit }, white = faces === 'white' && spec.role !== 'robot';
  if (white) { outfit.skin = '#ffffff'; palette.head = '#ffffff'; }
  return { ...spec, outfit, palette, outline: 12 };
}
// The sets' line weight in output pixels at 1080 wide (world3d.js OUTLINE_PX), and how it thins with distance there: the
// hull shader's clamp(11 / depth, .4, 1.35). A figure `pixels` tall on screen at `depth` metres gets the same line, as
// thousandths of its height (what rig.js reads as spec.outline), kept within what still reads on a tiny or huge figure.
export const OUTLINE_PX = 3.4;
export function inkWidth(pixels, depth, w) {
  const line = OUTLINE_PX * w / 1080 * clamp(11 / Math.max(.01, depth || 11), .4, 1.35);
  return clamp(line / Math.max(1, pixels) * 1000, 2.5, 40);
}

// A passer-by: an original role figure from the seed (everyday roles, with their colours varied from small lists of our own).
const X_ROLES = ['citizen', 'citizen', 'citizen', 'office', 'worker', 'farmer', 'merchant', 'teacher', 'child', 'chef', 'artist', 'elder'];
const X_TOPS = ['#e2574c', '#3f8fd6', '#f2b233', '#4bae7c', '#8d6bd1', '#ef8a3c', '#3c4a6b', '#d9588e'];
const X_PANTS = ['#2f3a57', '#5b4636', '#3d3d45', '#7a6a55', '#26444f'];
const X_HAIR = ['#2a1b16', '#6b3f22', '#c9a04e', '#1d1d24', '#8c8c94', '#a44a2a'];
const X_STYLES = ['short', 'tuft', 'curly', 'long', 'bun', 'ponytail', 'side', 'none'];
export function extraSpec(seed) {
  const r = seededRandom(`extra:${seed}`), pick = list => list[Math.floor(r() * list.length)];
  const name = pick(X_ROLES), build = pick(['slim', 'average', 'broad', 'round']), everyday = name === 'citizen';
  const outfit = { hair: pick(X_HAIR), hair_style: pick(X_STYLES), ...(everyday ? { top: pick(X_TOPS), pants: pick(X_PANTS), costume: pick(['shirt', 'tee', 'cardigan', 'suit']) } : {}),
    ...(everyday ? { facial_hair: r() < .3 ? pick(['moustache', 'beard', 'goatee']) : 'none', prop: 'none' } : {}) };
  return roleSpec(name, { build, outfit, name: 'Passer-by' });
}

// -- sets: lists of primitives ---------------------------------------------------------------------------------
// A primitive: {shape box|cyl|cone|pyramid|sphere, pos (centre), size, rot [rx, ry, rz], color, outline, lit, cast,
// anim}. `lit: false` draws its colour unshaded (glowing windows, lamps, clouds).

function builder() {
  const prims = [], emitters = [];
  const add = (shape, x, y, z0, sx, sy, sz, color, o = {}) => { prims.push({ shape, pos: [x, y, z0 + sz / 2], size: [sx, sy, sz], rot: o.rot || [0, 0, 0], color,
    outline: o.outline !== false, lit: o.lit !== false, cast: o.cast !== false && o.outline !== false, anim: o.anim || null }); return prims.at(-1); };
  return { prims, emitters, add, box: (...a) => add('box', ...a), cyl: (...a) => add('cyl', ...a), cone: (...a) => add('cone', ...a),
    pyramid: (...a) => add('pyramid', ...a),
    // A disc standing up, facing the camera: its centre, diameter and thickness.
    disc: (x, y, zc, d, thick, color, o = {}) => add('cyl', x, y, zc - thick / 2, d, d, thick, color, { ...o, rot: [Math.PI / 2, 0, 0] }), ball: (...a) => add('sphere', ...a), smoke: (x, y, z, rate = 1, color = '#e9e6ee') => emitters.push({ pos: [x, y, z], rate, color }) };
}
const sway = (phase, amp = .06) => ({ kind: 'sway', amp, rate: 1.3, phase });

function tree(b, x, y, s, r, kind = 'round') {
  const phase = r() * TAU;
  b.cyl(x, y, 0, .28 * s, .28 * s, 1.5 * s, '#7a5236');
  if (kind === 'pine') { for (let i = 0; i < 3; i++) b.cone(x, y, (1.1 + i * .8) * s, (2.1 - i * .45) * s, (2.1 - i * .45) * s, 1.3 * s, i % 2 ? '#3f8f5b' : '#357f52', { anim: sway(phase + i * .4, .04 + i * .02) }); return; }
  if (kind === 'palm') { for (let i = 0; i < 5; i++) { const a = i / 5 * TAU; b.cone(x + Math.cos(a) * .7 * s, y + Math.sin(a) * .7 * s, 1.35 * s, 1.5 * s, .5 * s, .5 * s, '#4d9d57', { rot: [0, 0, a], anim: sway(phase + i, .05) }); } return; }
  b.ball(x, y, 1.2 * s, 2.1 * s, 2 * s, 1.8 * s, '#4f9c57', { anim: sway(phase) });
  b.ball(x + .6 * s, y + .1, 1.9 * s, 1.4 * s, 1.4 * s, 1.3 * s, '#5fb064', { anim: sway(phase + .7, .08) });
  b.ball(x - .5 * s, y - .1, 2.1 * s, 1.2 * s, 1.2 * s, 1.1 * s, '#5fb064', { anim: sway(phase + 1.5, .08) });
}
function lamp(b, x, y, s = 1, lit = true) {
  b.cyl(x, y, 0, .3 * s, .3 * s, .25 * s, '#3b3a46'); b.cyl(x, y, .25 * s, .12 * s, .12 * s, 3.4 * s, '#4a4957');
  b.box(x + .35 * s, y, 3.5 * s, .9 * s, .1 * s, .1 * s, '#4a4957');
  b.ball(x + .75 * s, y, 3.12 * s, .42 * s, .42 * s, .42 * s, lit ? '#ffe9a8' : '#f4f1e6', { lit: !lit, anim: lit ? { kind: 'pulse', amp: .05, rate: 7, phase: x } : null });
}
function clouds(b, r, n = 6) {
  for (let i = 0; i < n; i++) {
    const x = -40 + r() * 80, y = 30 + r() * 25, z = 13 + r() * 9, s = 2.5 + r() * 3, anim = { kind: 'drift', speed: .25 + r() * .35, span: 45 };
    for (const [dx, dz, k] of [[0, 0, 1], [1.1, .25, .7], [-1.2, .1, .75], [.3, .55, .6]]) b.ball(x + dx * s, y, z + dz * s, 2 * s * k, 1.2 * s * k, 1.05 * s * k, '#ffffff', { outline: false, lit: false, anim });
  }
}
function crate(b, x, y, z, s, color = '#c8964f') {
  b.box(x, y, z, s, s, s, color); b.box(x, y - s * .51, z + s * .4, s * 1.02, .03, s * .16, '#a8783b', { outline: false });
}

const BUILDINGS = ['#e9b872', '#d98570', '#8fb8d8', '#b7c58a', '#c9a3d0', '#e6d2a8', '#9fc9b5'];
function street(b, r, night) {
  b.box(0, 10.7, -.25, 70, 24.6, .25, '#bdb7aa', { outline: false }); b.box(0, -9.2, -.3, 70, 15, .25, '#55545f', { outline: false });
  b.box(0, -1.75, -.25, 70, .3, .3, '#8d8a84');
  for (let x = -30; x <= 30; x += 4) b.box(x, -6, -.049, 1.8, .22, .01, '#e9e4d2', { outline: false });
  for (let x = -33; x <= 33; x += 3) b.box(x, 2, -.004, .04, 7, .01, '#a8a297', { outline: false });
  let x = -22;
  for (let i = 0; x < 22; i++) {
    const w = 4.5 + r() * 2.5, h = 6 + r() * 7, c = BUILDINGS[Math.floor(r() * BUILDINGS.length)], cx = x + w / 2, y = 5.4;
    b.box(cx, y + 3, 0, w, 6, h, c); b.box(cx, y + 3, h, w + .3, 6.3, .35, '#f4efe2');
    const cols = Math.max(2, Math.floor(w / 1.5));
    for (let row = 0; row < Math.floor((h - 3.6) / 1.9); row++) for (let k = 0; k < cols; k++) {
      const lit = night && r() < .6;
      b.box(cx - w / 2 + (k + .5) * w / cols, y - .05, 3.7 + row * 1.9, .85, .12, 1.15, lit ? '#ffe08a' : night ? '#2d3552' : '#a9d3ee', { lit: !lit, cast: false });
    }
    b.box(cx - w * .22, y - .05, 0, 1.1, .12, 2.2, '#5b4636', { cast: false }); b.box(cx + w * .2, y - .05, .9, w * .34, .1, 1.5, night ? '#ffe9a8' : '#cfe6f2', { lit: !night, cast: false });
    const awning = ['#e2574c', '#3f8fd6', '#4bae7c', '#f2b233'][i % 4];
    b.box(cx, y - .65, 2.75, w * .86, 1.3, .14, awning, { rot: [-.22, 0, 0] });
    for (let k = 0; k < 4; k++) b.box(cx - w * .32 + k * w * .215, y - .68, 2.79, w * .1, 1.3, .12, '#f7f3e8', { rot: [-.22, 0, 0], outline: false, cast: false });
    if (i % 3 === 1) { b.box(cx + w * .3, y + 2, h + .35, .8, .8, 1.4, '#8d6a55'); b.smoke(cx + w * .3, y + 2, h + 1.9, .8); }
    if (i % 2 === 0) b.box(cx, y - .2, 3.25 + .0, w * .5, .12, .55, '#2f3a57', { cast: false });
    x += w + .12;
  }
  for (const lx of [-9, -3, 3.4, 9.5]) lamp(b, lx, 4.5, 1, night);
  tree(b, -6.2, 4.3, .95, r); tree(b, 6.4, 4.4, 1.05, r); tree(b, 13, 4.3, .9, r); tree(b, -14, 4.4, 1, r);
  b.cyl(-1.2, 4.6, 0, .5, .5, .8, '#4a6b5a'); b.cyl(2.2, 4.7, 0, .34, .34, .62, '#e2574c'); b.ball(2.2, 4.7, .55, .36, .36, .3, '#e2574c');
  for (let i = 0; i < 9; i++) b.box(-34 + i * 8.5 + r() * 3, 26, 0, 5 + r() * 3, 4, 10 + r() * 14, night ? '#2b3350' : '#b9c7dc', { outline: false, cast: false, lit: false });
  return { crowd: { y: [4.6, 5], x: [-12, 12] }, spots: [[-7.5, 4.2], [7.6, 4.1], [-10.5, 3.6], [11, 3.8]], motes: 'leaves' };
}
function office(b, r, night) {
  b.box(0, -3, -.25, 22, 24, .25, '#c9a77a', { outline: false });
  for (let x = -10; x <= 10; x += 1.6) b.box(x, -3, -.004, .04, 24, .01, '#b08e62', { outline: false });
  b.box(0, 6.2, 0, 22, .4, 7, '#e8dfd2', { outline: false }); b.box(-10.2, -3, 0, .4, 24, 7, '#dcd2c4', { outline: false }); b.box(10.2, -3, 0, .4, 24, 7, '#dcd2c4', { outline: false });
  b.box(0, -3, 7, 22, 24, .3, '#f1ebe1', { outline: false, cast: false }); b.box(0, 5.95, 0, 22, .12, .3, '#8d6a55');
  for (const wx of [-6.4, -2.2, 2.2, 6.4]) {
    b.box(wx, 5.96, 1.7, 3.2, .14, 3.4, '#6b5646', { cast: false }); b.box(wx, 5.9, 1.85, 2.9, .1, 3.1, night ? '#1f2a4a' : '#bfe2f5', { lit: false, cast: false, outline: false });
    b.box(wx, 5.86, 1.85, .1, .1, 3.1, '#6b5646', { outline: false, cast: false }); b.box(wx, 5.86, 3.35, 2.9, .1, .1, '#6b5646', { outline: false, cast: false });
    if (night) for (let k = 0; k < 5; k++) b.box(wx - 1.1 + r() * 2.2, 5.85, 2 + r() * 2.6, .12, .05, .16, '#ffe08a', { lit: false, outline: false, cast: false });
  }
  for (const [dx, dy] of [[-5.2, 3.9], [0, 4.4], [5.2, 3.9], [-7.6, .6], [7.6, .8]]) {
    b.box(dx, dy, .82, 2.5, 1.15, .1, '#e9dcc6'); for (const sx of [-1.1, 1.1]) b.box(dx + sx, dy, 0, .1, 1, .82, '#7a6a55');
    b.box(dx + .15, dy + .2, 1.12, 1, .08, .62, '#2b2d3a'); b.box(dx + .15, dy + .16, 1.17, .86, .03, .5, night ? '#9fe3ff' : '#7fc4e8', { lit: false, outline: false, cast: false });
    b.box(dx + .15, dy + .25, .92, .12, .12, .2, '#2b2d3a'); b.box(dx - .75, dy - .1, .92, .5, .36, .04 + r() * .12, '#fbf8f0'); b.cyl(dx + .95, dy - .25, .92, .16, .16, .2, ['#e2574c', '#3f8fd6', '#f2b233'][Math.floor(r() * 3)]);
    b.box(dx, dy + 1.05, .5, .7, .7, .12, '#3f8fd6'); b.box(dx, dy + 1.38, .62, .7, .1, .8, '#3f8fd6'); b.cyl(dx, dy + 1.05, 0, .12, .12, .5, '#4a4957');
  }
  b.box(-9.75, 2.4, 0, .5, 3.2, 3.6, '#8d6a55');
  for (let row = 0; row < 3; row++) for (let k = 0; k < 7; k++) b.box(-9.6, 1.05 + k * .42, .5 + row * 1.1, .34, .3, .6 + r() * .3, BUILDINGS[Math.floor(r() * BUILDINGS.length)], { cast: false });
  b.cyl(8.9, 5.1, 0, .8, .8, .8, '#c9744f'); for (let i = 0; i < 4; i++) b.ball(8.9 + (r() - .5) * .9, 5.1 + (r() - .5) * .5, 1 + i * .45, 1.1, 1.1, 1, i % 2 ? '#4f9c57' : '#5fb064', { anim: sway(i, .04) });
  b.cyl(9.2, .2, 0, .5, .5, 1.1, '#f4f1e6'); b.cyl(9.2, .2, 1.1, .46, .46, .6, '#a9d3ee');
  b.box(0, 5.9, 3.3, 3.4, .1, 1.7, '#fbf8f0', { cast: false }); [.5, .8, .65, 1.1, 1.35].forEach((v, i) => b.box(-1.1 + i * .55, 5.83, 3.5, .34, .06, v, ['#e2574c', '#f2b233', '#3f8fd6', '#4bae7c', '#8d6bd1'][i], { outline: false, cast: false }));
  for (const lx of [-5, 0, 5]) { const anim = { kind: 'swing', amp: .05, rate: 1.1, phase: lx, pivot: [lx, 2.6, 7] }; b.cyl(lx, 2.6, 5.4, .05, .05, 1.6, '#3b3a46', { anim, outline: false }); b.cone(lx, 2.6, 5, 1, 1, .5, '#f2b233', { anim }); b.ball(lx, 2.6, 4.9, .3, .3, .3, '#fff3c4', { lit: false, anim, outline: false }); }
  b.cyl(0, -1, 6.6, .3, .3, .4, '#4a4957'); for (let i = 0; i < 3; i++) b.box(0, -1, 6.6, 2.6, .34, .05, '#6b5646', { rot: [0, 0, i * TAU / 6], anim: { kind: 'spin', axis: 'z', rate: 2.4, phase: i * TAU / 6 } });
  b.disc(0, 5.92, 5.45, .9, .08, '#fbf8f0', { cast: false }); b.box(0, 5.85, 5.2, .06, .05, .38, INK, { outline: false, cast: false, anim: { kind: 'spin', axis: 'y', rate: .8, phase: 0, pivot: [0, 5.85, 5.45], arm: .17 } });
  return { enclosed: true, crowd: null, spots: [[-5.2, 4.75], [.1, 5.25], [5.2, 4.75], [-7.6, 1.5], [7.6, 1.7]], motes: 'dust' };
}
// A grand pillared hall open to the sky: columns, banners, braziers and a gold emblem on the back wall, hills behind.
function hall(b, r, night) {
  b.box(0, 6, -.3, 60, 44, .3, '#cfc3ad', { outline: false });
  for (let x = -12; x <= 12; x += 2) b.box(x, 2, -.004, .05, 14, .01, '#b3a78f', { outline: false });
  for (let y = -4; y <= 8; y += 2) b.box(0, y, -.004, 26, .05, .01, '#b3a78f', { outline: false });
  for (let i = 0; i < 3; i++) b.box(0, 9.5 + i * .5, i * .3, 16 - i, 5 - i, .3, '#ddd2bd');
  for (const sx of [-1, 1]) for (const y of [1.2, 4.6, 8]) {
    const x = sx * 5.2;
    b.box(x, y, 0, 1.5, 1.5, .4, '#e6dcc8'); b.cyl(x, y, .4, 1.05, 1.05, 6.4, '#efe6d3'); b.box(x, y, 6.8, 1.6, 1.6, .45, '#e6dcc8');
    for (let k = 0; k < 4; k++) b.box(x + Math.cos(k * TAU / 4 + .78) * .5, y + Math.sin(k * TAU / 4 + .78) * .5, .5, .07, .07, 6.2, '#d4c9b3', { outline: false, cast: false });
  }
  for (const sx of [-1, 1]) b.box(sx * 5.2, 4.6, 7.25, 1.9, 9, .7, '#d98570');
  b.box(0, 8, 7.25, 12.4, 1.6, .7, '#d98570'); b.box(0, 8, 7.95, 13.4, 2.2, .3, '#f2b233');
  b.box(0, 12.2, .9, 13, .6, 8, '#e6dcc8'); b.box(0, 11.85, .9, 3.4, .2, 5, '#3a2f3f', { cast: false }); b.disc(0, 11.8, 5.9, 3.4, .2, '#3a2f3f', { cast: false });
  b.disc(0, 11.6, 5.4, 2, .16, '#f2b233', { lit: false, anim: { kind: 'pulse', amp: .04, rate: 1.4, phase: 0 } });
  for (let i = 0; i < 8; i++) b.box(0, 11.62, 5.4, .16, .1, .7, '#f2b233', { lit: false, outline: false, cast: false, anim: { kind: 'spin', axis: 'y', rate: .25, phase: i * TAU / 8, pivot: [0, 11.62, 5.4], arm: 1.5 } });
  for (const sx of [-1, 1]) {
    const x = sx * 2.6;
    b.cyl(x, 8.6, .9, .34, .34, 1.1, '#8d6a55'); b.cone(x, 8.6, 2, 1.1, 1.1, .5, '#b08e62', { rot: [Math.PI, 0, 0] });
    b.cone(x, 8.6, 2.45, .6, .6, .9, '#ff9d3c', { lit: false, outline: false, anim: { kind: 'pulse', amp: .16, rate: 9, phase: sx } }); b.cone(x, 8.6, 2.45, .32, .32, .55, '#ffe08a', { lit: false, outline: false, anim: { kind: 'pulse', amp: .2, rate: 11, phase: sx + 2 } });
    b.smoke(x, 8.6, 3.2, 1.2, '#d9d3de');
    const anim = { kind: 'swing', amp: .07, rate: .9, phase: sx * 2, pivot: [sx * 5.2, .35, 6.4] };
    b.box(sx * 5.2, .35, 3, 1, .06, 3.4, '#b8413c', { anim }); b.box(sx * 5.2, .31, 4.1, .5, .04, .5, '#f2b233', { anim, outline: false, cast: false });
  }
  for (let i = 0; i < 7; i++) { const x = -42 + i * 14 + r() * 5, h = 14 + r() * 12; b.cone(x, 44 + r() * 8, 0, h * 1.6, h * 1.6, h, i % 2 ? '#8fa7b8' : '#7f98ab', { cast: false }); b.cone(x, 44, h * .72, h * .46, h * .46, h * .3, '#f4f6fb', { outline: false, cast: false, lit: false }); }
  tree(b, -11, 6, 1.4, r, 'pine'); tree(b, 11.5, 7, 1.5, r, 'pine'); tree(b, -15, 2, 1.2, r, 'pine'); tree(b, 15.5, 3, 1.3, r, 'pine');
  clouds(b, r, 5);
  return { crowd: null, spots: [[-3.2, 6.4], [3.4, 6.8], [-7.6, 3.2], [7.8, 3.6], [-1.4, 7.6], [1.8, 7.4]], motes: night ? 'embers' : 'dust' };
}
function market(b, r, night) {
  b.box(0, 8, -.3, 70, 50, .3, '#dcc59a', { outline: false });
  for (let i = 0; i < 40; i++) b.cyl(-16 + r() * 32, -6 + r() * 12, -.004, .5 + r() * .9, .4 + r() * .6, .01, '#cfb686', { outline: false, cast: false });
  const stripes = ['#e2574c', '#3f8fd6', '#4bae7c', '#f2b233', '#8d6bd1'];
  [[-6.2, 5.6], [0, 6.2], [6.2, 5.6], [-12.5, 4.2], [12.6, 4.4]].forEach(([x, y], i) => {
    for (const [px, py] of [[-1.7, -.9], [1.7, -.9], [-1.7, .9], [1.7, .9]]) b.cyl(x + px, y + py, 0, .14, .14, 3.1, '#7a5236');
    b.box(x, y - .5, .0, 3.6, 1.1, .95, '#b08e62'); b.box(x, y - .5, .95, 3.8, 1.3, .1, '#8d6a55');
    b.box(x, y - .25, 3.05, 4.2, 2.8, .14, stripes[i % 5], { rot: [-.16, 0, 0], anim: { kind: 'bob', amp: .02, rate: 1.7, phase: i } });
    for (let k = 0; k < 4; k++) b.box(x - 1.57 + k * 1.05, y - .27, 3.1, .5, 2.8, .13, '#f7f3e8', { rot: [-.16, 0, 0], outline: false, cast: false, anim: { kind: 'bob', amp: .02, rate: 1.7, phase: i } });
    for (let k = 0; k < 3; k++) {
      const cx = x - 1.15 + k * 1.15, fruit = ['#e2574c', '#f2b233', '#7bbf4d', '#ef8a3c', '#8d6bd1'][(i + k) % 5];
      b.box(cx, y - .5, 1.05, .9, .8, .3, '#c8964f');
      for (let f = 0; f < 5; f++) b.ball(cx - .28 + (f % 3) * .28, y - .68 + Math.floor(f / 3) * .3, 1.3 + (f === 4 ? .12 : 0), .3, .3, .28, fruit, { cast: false });
    }
    const anim = { kind: 'swing', amp: .09, rate: 1.2, phase: i * 1.7, pivot: [x + 1.2, y - 1.5, 2.9] };
    b.cyl(x + 1.2, y - 1.5, 2.35, .04, .04, .55, INK, { anim, outline: false, cast: false }); b.cyl(x + 1.2, y - 1.5, 1.95, .36, .36, .42, night ? '#ffd27a' : '#e2574c', { lit: !night, anim });
  });
  for (const [x, y] of [[-3.1, 5.2], [3.2, 5.4], [-9.4, 4.2], [9.3, 4.6]]) { b.cyl(x, y, 0, .8, .8, 1.05, '#8d6a55'); b.cyl(x, y, .3, .84, .84, .08, '#4a4957', { outline: false, cast: false }); b.cyl(x, y, .75, .84, .84, .08, '#4a4957', { outline: false, cast: false }); }
  for (const [x, y] of [[-4.2, 4.6], [4.4, 4.7], [8.2, 3.9]]) { b.ball(x, y, 0, 1, .9, .7, '#e6d2a8'); b.ball(x + .5, y + .2, 0, .9, .8, .62, '#d9c193'); }
  b.cyl(-9.2, 5.8, .95, .7, .7, .25, '#3b3a46'); b.smoke(-9.2, 5.8, 1.3, 1.4, '#e9e3da');
  for (let i = 0; i < 14; i++) { const u = i / 13, x = -13 + u * 26; b.cone(x, 3.4, 4.3 - Math.sin(u * Math.PI) * .7, .34, .06, .42, stripes[i % 5], { rot: [Math.PI, 0, 0], cast: false, anim: sway(i * .9, .05) }); }
  b.cyl(-13.2, 3.4, 0, .16, .16, 4.5, '#7a5236'); b.cyl(13.2, 3.4, 0, .16, .16, 4.5, '#7a5236');
  let x = -24;
  for (let i = 0; x < 24; i++) { const w = 5 + r() * 3, h = 4.5 + r() * 4, cx = x + w / 2; b.box(cx, 12, 0, w, 5, h, ['#f0dfc0', '#e6c9a0', '#f4e8d2', '#e0b98a'][i % 4]);
    if (i % 2) b.ball(cx, 12, h - w * .3, w * .7, w * .7, w * .6, '#d98570'); else b.box(cx, 12, h, w + .3, 5.3, .3, '#c9744f');
    for (let k = 0; k < 2; k++) b.box(cx - w * .22 + k * w * .44, 9.46, h * .45, .8, .1, 1.3, night ? '#ffe08a' : '#6b5646', { lit: !night, cast: false }); x += w + .1; }
  tree(b, -16, 7.5, 1.6, r, 'palm'); tree(b, 16.5, 8, 1.8, r, 'palm'); tree(b, 9.6, 8.6, 1.4, r, 'palm');
  clouds(b, r, 5);
  return { crowd: { y: [3.9, 4.6], x: [-11, 11] }, spots: [[-6.2, 6.6], [0, 7.2], [6.2, 6.6], [-10.4, 3.4], [10.8, 3.2]], motes: 'dust' };
}
function countryside(b, r, night) {
  b.box(0, 20, -.3, 140, 90, .3, '#8fc46a', { outline: false });
  for (let i = 0; i < 9; i++) b.box(-1.5 + Math.sin(i * .7) * 1.6, -8 + i * 3.2, -.004, 2.2, 3.6, .01, '#d9c193', { outline: false, cast: false, rot: [0, 0, Math.cos(i * .7) * .35] });
  for (let i = 0; i < 6; i++) b.ball(-50 + i * 20 + r() * 6, 38 + r() * 14, -6, 34 + r() * 12, 22, 14 + r() * 8, i % 2 ? '#6fae5c' : '#7fba62', { cast: false });
  for (let x = -18; x <= 18; x += 2) { if (Math.abs(x + 1) < 2) continue; b.box(x, 5.4, 0, .16, .16, 1.1, '#f4efe2'); }
  for (const [x0, x1] of [[-18, -3], [1, 18]]) for (const z of [.45, .85]) b.box((x0 + x1) / 2, 5.4, z, x1 - x0, .08, .12, '#f4efe2');
  b.box(9, 11, 0, 6, 5, 3.6, '#c8493f'); b.box(9, 11, 3.6, 4.6, 5.2, 2.4, '#b8413c', { rot: [0, Math.PI / 4, 0] }); b.box(9, 8.46, 0, 2, .1, 2.6, '#f4efe2', { cast: false });
  b.box(8.52, 8.4, 0, .1, .1, 2.6, '#8d2f2a', { outline: false, cast: false }); b.box(9.48, 8.4, 0, .1, .1, 2.6, '#8d2f2a', { outline: false, cast: false });
  b.box(-10, 10, 0, 4.4, 4, 2.8, '#f4e8d2'); b.pyramid(-10, 10, 2.8, 5.4, 5, 2.2, '#8d6a55'); b.box(-8.9, 10.4, 3.2, .6, .6, 1.7, '#c9744f'); b.smoke(-8.9, 10.4, 5, 1, '#f1eef4');
  b.box(-10.6, 7.96, 0, .9, .1, 1.8, '#6b5646', { cast: false }); b.box(-9, 7.96, 1, .9, .1, .9, night ? '#ffe08a' : '#a9d3ee', { lit: !night, cast: false });
  b.cyl(2.4, 15, 0, 2.6, 2.6, 5.6, '#f4efe2'); b.cone(2.4, 15, 5.6, 3.2, 3.2, 1.8, '#c8493f');
  for (let i = 0; i < 4; i++) b.box(2.4, 13.55, 4.6, .5, .1, 3.6, '#f7f3e8', { anim: { kind: 'spin', axis: 'y', rate: .7, phase: i * TAU / 4, pivot: [2.4, 13.55, 4.6], arm: 1.9 } });
  b.disc(2.4, 13.5, 4.6, .36, .3, '#6b5646');
  tree(b, -6, 6.6, 1.2, r); tree(b, 5.6, 6.4, 1.05, r); tree(b, -15.5, 8, 1.5, r); tree(b, 16, 7.4, 1.4, r); tree(b, -3.2, 13, 1.3, r, 'pine'); tree(b, 13.4, 15, 1.6, r, 'pine'); tree(b, -20, 16, 1.7, r, 'pine');
  for (let i = 0; i < 9; i++) { const x = -16 + r() * 32, y = 5.9 + r() * 5; b.ball(x, y, 0, .9 + r() * .7, .8, .6 + r() * .3, '#5fa757', { anim: sway(i, .03) }); }
  // Flowers on short stems in beds either side of the path, clear of where the cast plays (a bare ball close to the lens
  // read as a floating blob).
  for (let i = 0; i < 26; i++) {
    const x = (i % 2 ? 1 : -1) * (4.8 + r() * 8), y = -2 + r() * 7, anim = sway(i, .02);
    b.cyl(x, y, 0, .035, .035, .24, '#4f9c57', { outline: false, cast: false, anim });
    b.ball(x, y, .2, .15, .15, .13, ['#ffffff', '#f2b233', '#e2574c', '#d9588e'][i % 4], { outline: false, cast: false, anim });
  }
  for (const [x, y] of [[6.6, 4.5], [7.9, 4.8], [-12, 4.4]]) b.cyl(x, y, 0, 1.1, 1, 1.1, '#e6c46a', { rot: [0, Math.PI / 2, 0] });
  b.cyl(-7, 1.2, -.02, 5, 3.2, .03, '#7fc4e8', { outline: false, cast: false });
  clouds(b, r, 7);
  return { crowd: { y: [4.7, 5], x: [-13, 13] }, spots: [[-7.5, 4.6], [6, 4.5], [11.5, 4.2], [-12.5, 3.8]], motes: night ? 'fireflies' : 'pollen' };
}
const BUILD = { street, office, hall, market, countryside };

// A prop the beat places itself, at the cast's scale.
function prop(b, p, r, night) {
  const x = p.x * 4, y = .3 + p.y * 3.5, s = p.size;
  if (p.kind === 'lamp') lamp(b, x, y, s * .9, night);
  else if (p.kind === 'tree') tree(b, x, y, s * .8, r);
  else if (p.kind === 'box') { crate(b, x, y, 0, .8 * s); crate(b, x + .75 * s, y + .1, 0, .6 * s, '#b98545'); crate(b, x + .2 * s, y, .8 * s, .55 * s, '#d5a55c'); }
  else if (p.kind === 'barrel') { b.cyl(x, y, 0, .8 * s, .8 * s, 1.05 * s, '#8d6a55'); b.cyl(x, y, .5 * s, .84 * s, .84 * s, .08 * s, '#4a4957', { outline: false, cast: false }); }
  else if (p.kind === 'bench') { b.box(x, y, .42 * s, 1.9 * s, .5 * s, .1 * s, '#a8783b'); b.box(x, y + .24 * s, .6 * s, 1.9 * s, .08 * s, .5 * s, '#a8783b'); for (const sx of [-.8, .8]) b.box(x + sx * s, y, 0, .1 * s, .46 * s, .42 * s, '#3b3a46'); }
  else if (p.kind === 'sign') { b.cyl(x, y, 0, .12 * s, .12 * s, 1.9 * s, '#7a5236'); b.box(x, y - .05, 1.5 * s, 1.5 * s, .1, .8 * s, '#f2b233'); b.box(x, y - .11, 1.78 * s, 1.1 * s, .03, .12 * s, INK, { outline: false, cast: false }); b.box(x - .15 * s, y - .11, 1.58 * s, .8 * s, .03, .1 * s, INK, { outline: false, cast: false }); }
  else if (p.kind === 'lantern') { const anim = { kind: 'bob', amp: .06, rate: 1.4, phase: x }; b.cyl(x, y, 1.5 * s, .44 * s, .44 * s, .56 * s, '#e2574c', { anim }); b.cyl(x, y, 2.06 * s, .2 * s, .2 * s, .1 * s, '#f2b233', { anim, cast: false }); b.ball(x, y, 1.62 * s, .3 * s, .3 * s, .3 * s, '#ffe9a8', { lit: false, outline: false, cast: false, anim }); }
  else if (p.kind === 'coins') {
    for (let i = 0; i < 3; i++) { const n = 3 + Math.floor(r() * 5); for (let k = 0; k < n; k++) b.cyl(x + (i - 1) * .42 * s, y + (i % 2) * .2, k * .07 * s, .36 * s, .36 * s, .07 * s, k % 2 ? '#f2b233' : '#ffd45e', { cast: k === 0 }); }
    for (let i = 0; i < 3; i++) b.disc(x + (i - 1) * .5 * s, y, (1.3 + i * .28) * s, .4 * s, .08 * s, '#ffd45e', { cast: false, anim: { kind: 'coin', rate: 2.6, phase: i * 2.1, amp: .12 } });
  } else if (p.kind === 'papers') {
    b.box(x, y, 0, .5 * s, .66 * s, .22 * s, '#fbf8f0');
    for (let i = 0; i < 5; i++) b.box(x + (r() - .5) * 1.6 * s, y + (r() - .5) * .8, (.6 + r() * 1.3) * s, .34 * s, .44 * s, .012, '#fbf8f0', { cast: false, rot: [r() * 1.2, r() * 1.2, r() * 3], anim: { kind: 'flutter', rate: .7 + r() * .6, phase: r() * TAU, amp: .28 } });
  } else if (p.kind === 'smoke') { b.cyl(x, y, 0, .7 * s, .7 * s, .22 * s, '#4a4957'); b.cone(x, y, .2 * s, .46 * s, .46 * s, .6 * s, '#ff9d3c', { lit: false, outline: false, cast: false, anim: { kind: 'pulse', amp: .18, rate: 9, phase: x } }); b.smoke(x, y, .8 * s, 1.5 * s, '#dcd8e2'); }
}

// The near ground, between the lens and the cast (y from -7 to -.8, where nobody stands): paving, a road crossing,
// flagstones, grass tufts, stones, a rug or a runner. Without it the lower part of a portrait frame, under the punch
// captions, was bare ground. Flat or very low (tufts at most .3 m) where the camera looks; anything taller stands at
// |x| >= 5.5, off to the sides, so a close or low camera never looks through it. Built from its own seed, so the set
// itself (and every earlier world) is unchanged behind it.
function foreground(b, set, r, night) {
  const flat = (x, y, z, w, d, color, rot = 0) => b.box(x, y, z, w, d, .012, color, { outline: false, cast: false, rot: [0, 0, rot] });
  const stone = (x, y, s, color) => b.ball(x, y, -.04, s, s * .8, s * .32, color, { outline: false, cast: false });
  const tuft = (x, y, s, color) => { for (let k = 0; k < 3; k++) b.cone(x + (k - 1) * .1 * s, y + (k % 2) * .06, 0, .15 * s, .15 * s, (.24 + .08 * (k % 2)) * s, color, { outline: false, cast: false, rot: [0, (k - 1) * .4, 0], anim: sway(x * 3 + k, .012) }); };
  const grid = (x0, x1, y0, y1, cw, cd, fn) => { for (let y = y0; y < y1; y += cd) for (let x = x0 + (Math.round((y - y0) / cd) % 2) * cw / 2; x < x1; x += cw) fn(x, y); };
  const side = () => (r() < .5 ? -1 : 1) * (5.6 + r() * 2.5);
  if (set === 'street') {
    // The road shows in front of the kerb now: a zebra crossing, the lane line, a manhole, a drain, a puddle.
    for (let i = 0; i < 6; i++) flat(-2.4 + i * 1, -4.7, -.05, .55, 5, '#ece8dc');
    for (const x of [-9, -6, 6, 9]) flat(x, -3.4, -.05, 1.6, .16, '#f2b233');
    b.cyl(3.7, -3, -.05, 1.05, 1.05, .02, '#3d3c47', { outline: false, cast: false }); b.cyl(3.7, -3, -.04, .8, .8, .02, '#4a4957', { outline: false, cast: false });
    b.box(-3.9, -2.05, -.05, 1, .4, .02, '#2f2e38', { outline: false, cast: false });
    for (let k = 0; k < 5; k++) b.box(-4.3 + k * .2, -2.05, -.04, .06, .34, .02, '#6b6a75', { outline: false, cast: false });
    b.cyl(-2.9, -5.9, -.05, 1.8, .9, .012, night ? '#3c4a78' : '#9fb6c9', { outline: false, cast: false });
    for (let y = -1.2; y < 5.5; y += 1.5) flat(0, y, -.004, 70, .04, '#a8a297');
    for (const x of [-7.2, -5.6, 5.6, 7.2]) { b.cyl(x, -1.35, 0, .24, .24, .72, '#3b3a46'); b.cyl(x, -1.35, .5, .25, .25, .08, '#ece8dc', { outline: false, cast: false }); }
    for (let i = 0; i < 7; i++) flat(-5 + r() * 10, -1.5 + r() * 1.1, .002, .14, .09, ['#e2a23c', '#c9744f'][i % 2], r() * 3);
  } else if (set === 'market') {
    // Flagstones laid in rows, a striped mat, dropped fruit and straw; baskets of fruit off to the sides.
    grid(-7.5, 7.5, -7, -.8, .95, .72, (x, y) => { if (r() < .82) flat(x + (r() - .5) * .08, y + (r() - .5) * .06, -.002, .8, .58, ['#d2b98b', '#e4d0a6', '#c9ad7d'][Math.floor(r() * 3)], (r() - .5) * .08); });
    flat(1.6, -2.9, .012, 2.4, 1.5, '#c8493f'); for (let k = 0; k < 4; k++) flat(.7 + k * .6, -2.9, .026, .18, 1.5, '#f2b233');
    for (let i = 0; i < 6; i++) b.ball(-3 + r() * 6, -1.3 - r() * 4, 0, .17, .17, .15, ['#e2574c', '#f2b233', '#7bbf4d', '#ef8a3c'][i % 4], { outline: false, cast: false });
    for (let i = 0; i < 16; i++) flat(-5 + r() * 10, -1 - r() * 5.5, .03, .3, .03, '#e6c46a', r() * 3);
    for (let i = 0; i < 4; i++) { const x = side(), y = -1.4 - r() * 3; b.cyl(x, y, 0, .8, .8, .42, '#b08e62'); for (let f = 0; f < 4; f++) b.ball(x + (f % 2 - .5) * .3, y + (f < 2 ? -.12 : .12), .38, .3, .3, .26, ['#e2574c', '#f2b233', '#7bbf4d', '#ef8a3c'][(i + f) % 4], { cast: false }); }
  } else if (set === 'countryside') {
    // Grass tufts and darker patches, stones along the path's edge, clover; low bushes off to the sides.
    const pathX = y => -1.5 + Math.sin((y + 8) / 3.2 * .7) * 1.6;
    for (let i = 0; i < 12; i++) b.cyl(-7 + r() * 14, -6.5 + r() * 5.5, -.004, 1.2 + r(), .7 + r() * .5, .01, '#80b85e', { outline: false, cast: false });
    for (let i = 0; i < 70; i++) { const x = -7.5 + r() * 15, y = -7 + r() * 6.2; if (Math.abs(x - pathX(y)) > 1.4) tuft(x, y, .7 + r() * .4, r() < .5 ? '#5fa757' : '#4f9c57'); }
    for (let i = 0; i < 26; i++) { const y = -7 + r() * 6.4, edge = (i % 2 ? 1 : -1) * (1.15 + r() * .2); stone(pathX(y) + edge, y, .16 + r() * .16, r() < .5 ? '#c9c2b5' : '#a9a397'); }
    for (let i = 0; i < 30; i++) { const x = -7 + r() * 14, y = -7 + r() * 6; if (Math.abs(x - pathX(y)) > 1.4) b.ball(x, y, .02, .09, .09, .06, ['#ffffff', '#f2b233', '#d9588e'][i % 3], { outline: false, cast: false }); }
    for (let i = 0; i < 5; i++) { const x = side(), y = -1.5 - r() * 3.5; b.ball(x, y, 0, 1.1 + r() * .4, .9, .7, '#5fa757', { anim: sway(i + 4, .02) }); }
  } else if (set === 'office') {
    // A rug with a border in front of the desks, and a tall plant either side.
    flat(0, -2.6, .002, 6, 3.4, '#3c4a6b'); flat(0, -2.6, .016, 5.5, 2.9, '#d98570'); flat(0, -2.6, .03, 4.8, 2.2, '#3c4a6b');
    for (let k = 0; k < 5; k++) flat(-1.6 + k * .8, -2.6, .044, .22, .22, '#f2b233', Math.PI / 4);
    for (const x of [-6.4, 6.6]) { b.cyl(x, -1.6, 0, .7, .7, .7, '#c9744f'); for (let i = 0; i < 3; i++) b.ball(x + (i - 1) * .25, -1.6, .8 + i * .35, .8, .8, .7, i % 2 ? '#4f9c57' : '#5fb064', { anim: sway(x + i, .03) }); }
  } else if (set === 'hall') {
    // A red runner with gold edges up the middle of the floor, stone inlays and a gold sun set into the floor near the lens.
    flat(0, 1, .002, 2.6, 16, '#b8413c'); for (const sx of [-1, 1]) flat(sx * 1.15, 1, .016, .12, 16, '#f2b233');
    b.cyl(-4, -3.6, -.004, 2.2, 2.2, .012, '#d4b24a', { outline: false, cast: false }); b.cyl(-4, -3.6, .004, 1.5, 1.5, .012, '#cfc3ad', { outline: false, cast: false });
    for (let x = -6; x <= 6; x += 2) for (let y = -6; y <= -2; y += 2) if (Math.abs(x) > 1.4) flat(x, y, .002, .42, .42, '#b3a78f', Math.PI / 4);
    for (const x of [-6.2, 6.2]) { b.box(x, -1.8, 0, .7, .7, .9, '#e6dcc8'); b.cyl(x, -1.8, .9, .8, .8, .25, '#8d6a55'); }
  }
}

const SKY = {
  day: { top: '#4f9be0', horizon: '#cfeaf7', below: '#b9d3c4', key: '#fff6e6', keyPower: 2.6, fill: '#dfeaff', ground: '#b9a98a', fillPower: 1.25, sun: [-.42, -.55, .72], disc: '#fff7d6', fog: '#cfeaf7', far: 95 },
  dusk: { top: '#4b3f86', horizon: '#ffb37a', below: '#c98a6a', key: '#ffc48a', keyPower: 2.3, fill: '#c9b3e6', ground: '#a8806a', fillPower: 1.05, sun: [.6, -.4, .32], disc: '#ffd9a0', fog: '#f2b092', far: 80 },
  night: { top: '#0d1430', horizon: '#34406b', below: '#1d2440', key: '#9fb6ff', keyPower: 1.25, fill: '#6f7fc0', ground: '#2a3050', fillPower: .9, sun: [-.4, -.5, .7], disc: '#f4f6ff', fog: '#2a3458', far: 70 },
};

// A figure's height in metres: a grown role figure 1.7, a robot 1.5, a child 1.25 (a retired flat robot as a robot).
const heightOf = spec => spec?.role === 'child' ? 1.25 : spec?.role === 'robot' || spec?.kind === 'robot' ? 1.5 : 1.7;

// The world of one beat: its primitives, light, cast and passers-by. Beats in the same set, time, seed and props share
// one `key`, so the renderer builds that world once and the camera can travel through it from beat to beat.
export function worldModel(beat, characters = {}) {
  const w = beat.world, night = w.time === 'night', r = seededRandom(`${w.set}:${w.seed}`), b = builder();
  const info = BUILD[w.set](b, r, night);
  const pr = seededRandom(`${w.set}:${w.seed}:props`);
  for (const p of w.props) prop(b, p, pr, night);
  foreground(b, w.set, seededRandom(`${w.set}:${w.seed}:near`), night);
  const sky = { ...SKY[w.time] };
  if (info.enclosed) Object.assign(sky, { top: '#f1ebe1', horizon: '#e8dfd2', below: '#c9a77a', fog: '#e8dfd2', far: 200, keyPower: sky.keyPower * .8, fillPower: sky.fillPower * 1.15 });
  const cast = w.cast.map((m, index) => ({ index, key: `c${index}`, character: m.character, member: m, spec: inkSpec(characters[m.character]?.spec, w.faces),
    home: [m.x * 4, .3 + m.y * 3.5], height: heightOf(characters[m.character]?.spec) * m.scale })).filter(a => a.spec);
  // Passers-by: walkers along the set's path and people standing at its spots, the same people in every beat of the set
  // (each keeps clear of the beat's cast in the picture: extrasFor).
  const xr = seededRandom(`${w.set}:${w.seed}:extras`), extras = [];
  for (let i = 0; i < w.extras; i++) {
    const walker = info.crowd && (i % 2 === 0 || i >= info.spots.length), spot = info.spots[i % info.spots.length];
    const spec = extraSpec(`${w.set}:${w.seed}:${i}`);
    extras.push({ index: i, key: `e${i}`, spec: inkSpec(spec, w.faces), height: (1.55 + xr() * .25) * heightOf(spec) / 1.7, walker,
      y: info.crowd ? info.crowd.y[0] + xr() * (info.crowd.y[1] - info.crowd.y[0]) : 0, speed: (.55 + xr() * .5) * (xr() < .5 ? -1 : 1), offset: xr() * 40,
      span: info.crowd ? info.crowd.x : [0, 0], spot, phase: xr() * 9, habit: ['idle', 'nod', 'think', 'wave', 'idle', 'shrug'][Math.floor(xr() * 6)] });
  }
  const propsKey = w.props.map(p => `${p.kind}${p.x}${p.y}${p.size}`).join('|');
  return { beat: beat.id, key: `${w.set}:${w.time}:${w.seed}:${hash(propsKey)}`, set: w.set, time: w.time, seed: w.seed, enclosed: !!info.enclosed, sky,
    prims: b.prims, emitters: b.emitters, motes: w.ambient ? info.motes : null, birds: w.ambient && !info.enclosed && !night ? 5 : 0, ambient: w.ambient, cast, extras };
}

// A primitive's place at clock seconds: {pos, rot, scale}. Animated ones sway, spin, bob, pulse, swing, drift or flutter.
export function primAt(p, t) {
  const a = p.anim;
  if (!a) return { pos: p.pos, rot: p.rot, scale: 1 };
  let [x, y, z] = p.pos, [rx, ry, rz] = p.rot, scale = 1;
  if (a.kind === 'sway') { const s = Math.sin(a.rate * t + a.phase); x += a.amp * s; y += a.amp * .4 * Math.cos(a.rate * .8 * t + a.phase); ry += a.amp * .5 * s; }
  else if (a.kind === 'bob') z += a.amp * Math.sin(a.rate * t + a.phase);
  else if (a.kind === 'pulse') scale = 1 + a.amp * Math.sin(a.rate * t + a.phase) * Math.sin(a.rate * .37 * t + 1);
  else if (a.kind === 'drift') x = ((x + a.speed * t + a.span) % (a.span * 2) + a.span * 2) % (a.span * 2) - a.span;
  else if (a.kind === 'coin') { rz += a.rate * t + a.phase; z += a.amp * Math.sin(a.rate * .8 * t + a.phase); }
  else if (a.kind === 'flutter') { const s = a.rate * t + a.phase; x += a.amp * Math.sin(s); z += a.amp * .6 * Math.sin(s * 1.7); rx += .7 * Math.sin(s * 1.3); ry += .6 * Math.cos(s); }
  else if (a.kind === 'spin') {
    const angle = a.rate * t + a.phase;
    if (a.axis === 'z') rz += a.rate * t;
    else { ry = angle; if (a.pivot) { const arm = a.arm ?? (p.pos[2] - a.pivot[2]); x = a.pivot[0] + Math.sin(angle) * arm; z = a.pivot[2] + Math.cos(angle) * arm; } }
  } else if (a.kind === 'swing') {
    const angle = a.amp * Math.sin(a.rate * t + a.phase), dx = p.pos[0] - a.pivot[0], dz = p.pos[2] - a.pivot[2];
    x = a.pivot[0] + dx * Math.cos(angle) - dz * Math.sin(angle); z = a.pivot[2] + dx * Math.sin(angle) + dz * Math.cos(angle); ry -= angle;
  }
  return { pos: [x, y, z], rot: [rx, ry, rz], scale };
}

// Smoke puffs and the air's own life (dust, leaves, pollen, embers, fireflies) at clock seconds: [{pos, size, color}].
export function particlesAt(model, t, share = 1) {
  const out = [];
  if (!model.ambient) return out;
  model.emitters.forEach((e, n) => {
    const count = Math.max(2, Math.round(7 * e.rate * share)), life = 3.4;
    for (let i = 0; i < count; i++) {
      const age = ((t + i * life / count) % life + life) % life, u = age / life, born = Math.floor((t + i * life / count) / life);
      const r = seededRandom(`${model.key}:${n}:${i}:${born}`), drift = r() - .5;
      out.push({ pos: [e.pos[0] + drift * .5 * u + .5 * u * u, e.pos[1] + (r() - .5) * .3 * u, e.pos[2] + 2.6 * u * e.rate ** .3],
        size: (.22 + .75 * Math.sin(Math.min(1, u * 1.15) * Math.PI * .5)) * Math.min(1, (1 - u) * 3.2) * (.8 + r() * .5) * Math.min(1.4, e.rate), color: e.color });
    }
  });
  if (model.motes) {
    const kind = model.motes, count = Math.round((kind === 'dust' ? 26 : 30) * share), r = seededRandom(`${model.key}:motes`);
    const colors = { dust: ['#fff6da'], leaves: ['#e2a23c', '#c9744f', '#8fb05a'], pollen: ['#fff4b8', '#ffffff'], embers: ['#ffb14a', '#ff7a3c'], fireflies: ['#e9ff8a'] }[kind];
    for (let i = 0; i < count; i++) {
      const x0 = -9 + r() * 18, y0 = -3 + r() * 10, z0 = .3 + r() * 4.5, ph = r() * TAU, sp = .3 + r() * .5, c = colors[i % colors.length];
      const fall = kind === 'leaves' ? -.45 : kind === 'embers' ? .6 : 0;
      const z = fall ? ((z0 + fall * sp * t) % 5 + 5) % 5 + .1 : z0 + .25 * Math.sin(t * sp + ph);
      const blink = kind === 'fireflies' ? .5 + .5 * Math.sin(t * 2.2 * sp + ph * 3) : 1;
      out.push({ pos: [x0 + .5 * Math.sin(t * sp * .9 + ph) + (kind === 'leaves' ? .35 * t % 18 - 0 : 0), y0 + .35 * Math.cos(t * sp * .7 + ph), z],
        size: (kind === 'leaves' ? .13 : kind === 'dust' ? .045 : .07) * (.6 + .4 * blink), color: c });
      if (kind === 'leaves') out.at(-1).pos[0] = ((out.at(-1).pos[0] + 9) % 18 + 18) % 18 - 9;
    }
  }
  return out;
}
// Birds crossing the sky: [{pos, heading, flap}].
export function birdsAt(model, t) {
  const out = [], r = seededRandom(`${model.key}:birds`);
  for (let i = 0; i < model.birds; i++) {
    const speed = 2.2 + r() * 1.6, dir = r() < .5 ? -1 : 1, y = 12 + r() * 14, z = 7 + r() * 5, off = r() * 60, ph = r() * TAU;
    const x = (((off + speed * t) % 60) + 60) % 60 - 30;
    out.push({ pos: [x * dir, y + Math.sin(t * .4 + ph) * 1.5, z + Math.sin(t * .9 + ph) * .5], heading: dir, flap: Math.sin(t * 9 + ph) * .65, size: .7 + r() * .4 });
  }
  return out;
}

// -- who is where, doing what ------------------------------------------------------------------------------------

function actionOf(beat, index, t, base) {
  let action = base.action, since = 0, expression = base.expression, burst = null;
  for (const a of beat.world.actions) {
    if (a.on !== index) continue;
    const at = timeOf(beat, a.at);
    if (t < at) continue;
    if (a.expression) expression = a.expression;
    if (a.action && (t < at + a.seconds || ['walk', 'think', 'idle'].includes(a.action))) { action = a.action; since = at; }
    else if (a.action) { action = base.action; since = 0; }
    if (t < at + .4) burst = (t - at) / .4;
  }
  return { action, since, expression, burst };
}
function memberAt(model, beat, actor, t) {
  const m = actor.member, state = actionOf(beat, actor.index, t, m);
  let [x, y] = actor.home, walking = false, heading = null;
  if (m.move) {
    const at = timeOf(beat, m.move.at), u = range(t, at, at + m.move.seconds), to = [m.move.x * 4, .3 + m.move.y * 3.5];
    const k = smooth(u); x += (to[0] - x) * k; y += (to[1] - y) * k;
    if (u > 0 && u < 1) { walking = true; heading = [to[0] - actor.home[0], to[1] - actor.home[1]]; }
  }
  return { x, y, walking, heading, ...state };
}
// The passers-by of a beat drawn at w x h. Each keeps out of the part of the picture the cast takes in the beat's own
// camera keys (early, middle and late in each): a walker
// paces up and down a free stretch of its path instead of crossing behind the cast, and one standing there steps aside.
// Worked out once per beat and size; the same at the same moment, so frames stay deterministic.
function extrasFor(model, beat, w, h, frame) {
  const id = `${w}x${h}:${frame.feet}`, cache = model.clear || (Object.defineProperty(model, 'clear', { value: {} }), model.clear);
  if (cache[id]) return cache[id];
  const keys = cameraPath(beat), length = beat.end - beat.start, shots = [];
  keys.forEach((key, i) => {
    const end = Math.max(key.start, Math.min(length, keys[i + 1]?.start ?? length));
    for (const u of [.15, .5, .85]) {
      const t = key.start + (end - key.start) * u, cast = model.cast.map(a => ({ a, ...memberAt(model, beat, a, t) })), places = [];
      for (const c of cast) places[c.a.index] = { x: c.x, y: c.y, height: c.a.height };
      const dense = places.filter(Boolean);
      if (dense.length) shots.push({ camera: keyPose(key, key.n, places.map(p => p || dense[0]), t - key.start, w, h, frame), cast });
    }
  });
  const taken = (y, height) => {
    const out = [];
    for (const { camera, cast } of shots) for (const c of cast) {
      const box = figureBox(camera, { x: c.x, y: c.y, z: 0, height: c.a.height }, w, h);
      if (!box) continue;
      const lo = box.x, hi = box.x + box.w;
      let run = null;
      for (let x = -20; x <= 20.001; x += .1) {
        const e = figureBox(camera, { x, y, z: 0, height }, w, h), hit = !!e && e.x < hi && e.x + e.w > lo && e.y < box.y + box.h && e.y + e.h > box.y;
        if (hit) run = run ? [run[0], x] : [x, x]; else if (run) { out.push(run); run = null; }
      }
      if (run) out.push(run);
    }
    out.sort((p, q) => p[0] - q[0]);
    const merged = [];
    for (const r of out) if (merged.length && r[0] <= merged.at(-1)[1] + .15) merged.at(-1)[1] = Math.max(merged.at(-1)[1], r[1]); else merged.push([r[0] - .05, r[1] + .05]);
    return merged;
  };
  return (cache[id] = clearOf(model.extras.map(e => ({ ...e })), taken));
}
function clearOf(extras, taken) {
  for (const e of extras) {
    const y = e.walker ? e.y : e.spot[1], busy = taken(y, e.height);
    if (e.walker) {
      // The free stretches of the path; the walker keeps to the one it starts in (else the longest), pacing it end to end.
      let free = [[e.span[0] - 3, e.span[1] + 3]];
      for (const [a, b] of busy) free = free.flatMap(([f0, f1]) => [[f0, Math.min(f1, a)], [Math.max(f0, b), f1]]).filter(([f0, f1]) => f1 - f0 > .01);
      const length = e.span[1] - e.span[0] + 6, start = ((e.offset % length) + length) % length + e.span[0] - 3;
      const path = free.find(([a, b]) => start >= a && start <= b) || [...free].sort((p, q) => (q[1] - q[0]) - (p[1] - p[0]))[0];
      if (!path) { e.walker = false; e.spot = [e.span[1] + 6, y]; e.habit = 'idle'; }
      else if (path[1] - path[0] < 2.5) { e.walker = false; e.spot = [(path[0] + path[1]) / 2, y]; }
      else e.path = path;
    } else {
      const inside = busy.find(([a, b]) => e.spot[0] > a && e.spot[0] < b);
      if (inside) e.spot = [e.spot[0] - inside[0] < inside[1] - e.spot[0] ? inside[0] : inside[1], e.spot[1]];
    }
  }
  return extras;
}
function extraAt(e, clock) {
  if (e.walker && e.path) {
    const [a, b] = e.path, length = b - a, u = ((e.offset + Math.abs(e.speed) * clock) % (2 * length) + 2 * length) % (2 * length);
    const out = u < length, x = e.speed > 0 ? (out ? a + u : b - (u - length)) : (out ? b - u : a + (u - length));
    return { x, y: e.y, action: 'walk', heading: [(e.speed > 0) === out ? 1 : -1, 0], since: 0, expression: 'neutral' };
  }
  if (e.walker) {
    const span = e.span[1] - e.span[0] + 6, x = (((e.offset + e.speed * clock) % span) + span) % span + e.span[0] - 3;
    return { x, y: e.y, action: 'walk', heading: [Math.sign(e.speed), 0], since: 0, expression: 'neutral' };
  }
  const cycle = (clock + e.phase) % 9, on = cycle < 2.2 && e.habit !== 'idle';
  return { x: e.spot[0], y: e.spot[1], action: on ? e.habit : 'idle', since: on ? clock - cycle : 0, heading: null, expression: on && e.habit === 'wave' ? 'happy' : 'neutral' };
}

// -- the camera ------------------------------------------------------------------------------------------------------

const SHOT = {
  wide: { lens: 32, share: .27, elevation: .1, anchor: 'feet' }, medium: { lens: 40, share: .46, elevation: .06, anchor: 'feet' },
  close: { lens: 55, share: 1.02, elevation: .02, anchor: 'head' }, low: { lens: 30, share: .52, elevation: -.2, anchor: 'feet' },
  high: { lens: 35, share: .3, elevation: .6, anchor: 'body' }, top: { lens: 35, share: .25, elevation: 1.1, anchor: 'body' },
};
// One camera key's picture at `local` seconds after the key: where it looks, from where. `frame` says where the feet sit.
function keyPose(key, n, places, local, w, h, frame) {
  const shot = SHOT[key.shot], lens = shot.lens * (h > w ? 1.5 : 1), f = fovs(lens, w, h);
  const subjects = key.on === 'all' || !places[key.on] ? places : [places[key.on]];
  const xs = subjects.map(p => p.x), ys = subjects.map(p => p.y);
  const cx = xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0, cy = ys.length ? ys.reduce((a, v) => a + v, 0) / ys.length : 1.5;
  const spread = xs.length ? Math.max(...xs) - Math.min(...xs) : 0, tall = subjects.length ? Math.max(...subjects.map(p => p.height)) : 1.7;
  let view = tall / shot.share;
  if (subjects.length > 1) view = Math.max(view, (spread + 1.7) / Math.tan(f.h / 2) * Math.tan(f.v / 2));
  const dir = key.side < 0 ? -1 : key.side > 0 ? 1 : n % 2 ? -1 : 1;
  let dist = view / 2 / Math.tan(f.v / 2), az = key.side * .6, el = shot.elevation, tx = cx, lift = 0;
  if (key.move === 'push') dist *= Math.max(.62, 1 - .03 * local);
  else if (key.move === 'pull') dist *= 1 + .032 * local;
  else if (key.move === 'orbit') az += dir * .055 * local;
  else if (key.move === 'dolly') tx += dir * .2 * local * Math.min(1.6, view / 4);
  else if (key.move === 'crane') { el += .032 * local; lift = .05 * local; }
  view = dist * 2 * Math.tan(f.v / 2);
  const tz = (shot.anchor === 'head' ? tall * .86 + (.36 - .5) * view : shot.anchor === 'body' ? tall * .5 : (frame.feet - .5) * view) + lift;
  const target = [tx, cy, tz];
  let pos = [tx + dist * Math.sin(az) * Math.cos(el), cy - dist * Math.cos(az) * Math.cos(el), tz + dist * Math.sin(el)];
  if (pos[2] < .3) pos = [pos[0], pos[1], .3];
  return { pos, target, lens };
}
const mix3 = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
const mixPose = (a, b, k) => ({ pos: mix3(a.pos, b.pos, k), target: mix3(a.target, b.target, k), lens: a.lens + (b.lens - a.lens) * k });
export const TRAVEL = 1.1;
// The camera at t seconds into the beat (t may run past the end: the last move simply goes on, which is what a beat that
// follows in the same set travels from).
export function cameraPath(beat) {
  return beat.world.camera.map((key, n) => ({ ...key, n, start: n ? timeOf(beat, key.at) : 0 })).sort((a, b) => a.start - b.start);
}
function cameraIn(beat, t, places, w, h, frame, before) {
  const keys = cameraPath(beat);
  let i = 0;
  for (let k = 0; k < keys.length; k++) if (t >= keys[k].start) i = k;
  const key = keys[i], here = keyPose(key, key.n, places, t - key.start, w, h, frame);
  const from = i > 0 ? keyPose(keys[i - 1], keys[i - 1].n, places, t - keys[i - 1].start, w, h, frame) : before;
  if (!from || key.cut) return { ...here, key: i, move: key.move, travelling: false };
  const next = keys[i + 1]?.start ?? Infinity, travel = Math.min(TRAVEL, Math.max(.3, (next - key.start) * .6)), u = (t - key.start) / travel;
  if (u >= 1) return { ...here, key: i, move: key.move, travelling: false };
  return { ...mixPose(from, here, glide(u)), key: i, move: key.move, travelling: true };
}

// Everything at t seconds into the beat: the camera, every figure's place and drawing state, bursts, ambient life.
// `opts.feet` is where feet sit on screen (a share of the height); `opts.before` the beat this one's camera travels from.
export function worldPose(model, beat, t, w, h, opts = {}) {
  const frame = { feet: opts.feet ?? .82 }, clock = beat.start + t, length = beat.end - beat.start;
  const cast = model.cast.map(a => ({ actor: a, ...memberAt(model, beat, a, t) }));
  const places = []; for (const c of cast) places[c.actor.index] = { x: c.x, y: c.y, height: c.actor.height };
  const dense = places.filter(Boolean);
  let before = null;
  if (opts.before && !beat.world.camera[0].cut) {
    const b = opts.before, past = (b.beat.end - b.beat.start) + t;
    const prior = b.model.cast.map(a => ({ a, ...memberAt(b.model, b.beat, a, past) })), where = [];
    for (const c of prior) where[c.a.index] = { x: c.x, y: c.y, height: c.a.height };
    before = cameraIn(b.beat, past, where.filter(Boolean).length ? where : [], w, h, frame, null);
  }
  const placesFor = places.map((p, i) => p || dense[0] || { x: 0, y: 1.5, height: 1.7 });
  const camera = cameraIn(beat, t, dense.length ? placesFor : [], w, h, frame, before);
  // A hit lands in the picture: a short shake on an impact or boom.
  let shake = 0;
  for (const a of beat.world.actions) if (a.sfx === 'impact' || a.sfx === 'boom') { const d = t - timeOf(beat, a.at); if (d >= 0 && d < .3) shake = Math.max(shake, (1 - d / .3) * (a.sfx === 'boom' ? .07 : .04)); }
  if (shake) { const j = [Math.sin(t * 91) * shake, 0, Math.cos(t * 83) * shake]; camera.pos = camera.pos.map((v, i) => v + j[i]); camera.target = camera.target.map((v, i) => v + j[i] * .6); }
  const forward = [camera.target[0] - camera.pos[0], camera.target[1] - camera.pos[1]], fl = Math.hypot(...forward) || 1, right = [-forward[1] / fl * -1, forward[0] / fl * -1];
  const figure = (key, spec, x, y, height, s, seed, speaking, extra) => {
    // The view of a flat figure: its facing against the direction to the camera.
    const to = [camera.pos[0] - x, camera.pos[1] - y], tl = Math.hypot(...to) || 1;
    let face = s.heading ? s.heading : s.facing === 'left' ? [-1, 0] : s.facing === 'right' ? [1, 0] : s.facing === 'away' ? [0, 1]
      : Number.isInteger(s.facing) && places[s.facing] && (places[s.facing].x !== x || places[s.facing].y !== y) ? [places[s.facing].x - x, places[s.facing].y - y] : to;
    const l = Math.hypot(...face) || 1; face = [face[0] / l, face[1] / l];
    const cos = (face[0] * to[0] + face[1] * to[1]) / tl, angle = Math.acos(clamp(cos, -1, 1));
    const view = angle < .45 ? 'front' : angle < 1.2 ? 'three_quarter' : angle < 2.2 ? 'side' : 'back';
    const mouth = speaking ? mouthAt(beat.mouth, t) : 'rest';
    const pose = poseAt(s.action, Math.max(0, (extra ? clock : t) - s.since) + (extra ? 0 : .37 * seed % 3), { speaking, open: !['rest', 'MBP'].includes(mouth) });
    return { key, character: extra ? null : spec.character, extra, x, y, z: 0, height, action: s.action, expression: s.expression, burst: s.burst ?? null,
      state: { view, facing: face[0] * right[0] + face[1] * right[1] >= 0 ? 'right' : 'left', expression: s.expression, mouth, blink: blinkAt(`${key}:${model.seed}`, clock), pose } };
  };
  const actors = cast.map(c => figure(c.actor.key, { character: c.actor.character }, c.x, c.y, c.actor.height,
    { ...c, action: c.walking ? 'walk' : c.action, facing: c.actor.member.facing }, c.actor.index, c.actor.member.speaking && !!beat.mouth && !c.walking, false));
  for (const e of extrasFor(model, beat, w, h, frame)) { const s = extraAt(e, clock); actors.push(figure(e.key, {}, s.x, s.y, e.height, { ...s, facing: 'camera' }, e.index, false, true)); }
  for (const a of actors) a.box = figureBox(camera, a, w, h);
  return { beat: beat.id, t, clock, length, camera, actors };
}

// A figure's box on screen from its feet and head, and how much of it is inside the frame.
export function figureBox(camera, a, w, h) {
  const [fx, fy, fz] = project(camera, [a.x, a.y, a.z], w, h), [tx, ty] = project(camera, [a.x, a.y, a.z + a.height], w, h);
  if (!Number.isFinite(fx) || !Number.isFinite(tx) || fz <= .2) return null;
  const height = Math.abs(fy - ty), width = height * .42, x = Math.min(fx, tx) - width / 2, y = Math.min(fy, ty);
  const ix = Math.max(0, Math.min(w, x + width) - Math.max(0, x)), iy = Math.max(0, Math.min(h, y + height) - Math.max(0, y));
  return { x, y, w: width, h: height, height, depth: fz, inside: width * height > 0 ? ix * iy / (width * height) : 0 };
}
// A figure counts as on screen when at least 40% of it is inside the frame and it is taller than 3% of the frame.
export const onScreen = (a, h) => !!a.box && a.box.inside >= .4 && a.box.height >= h * .03;

// -- the plan's numbers (core/video_world.py computes the same in Python for the render's notes) -------------------------

// What a world beat does and when, in seconds into the beat: camera keys, word actions, walks, each with its kind.
export function beatEvents(beat) {
  const out = cameraPath(beat).map(k => ({ t: k.start, kind: 'camera', move: k.move }));
  for (const a of beat.world.actions) { const t = timeOf(beat, a.at); if (a.action || a.expression) out.push({ t, kind: 'action' }); if (a.sfx) out.push({ t, kind: 'sfx', sfx: a.sfx }); }
  beat.world.cast.forEach(m => { if (m.move) out.push({ t: timeOf(beat, m.move.at), kind: 'move' }); });
  return out.sort((a, b) => a.t - b.t);
}

// -- punch captions: one or two bold words at a time, on the word ----------------------------------------------------------

// A caption part's words in chunks of one or two: two short words share a chunk when they are said together.
export function punchChunks(part) {
  if (!Array.isArray(part?.words) || !part.words.length) return [];
  const pieces = part.text.split(' '), chunks = [];
  let n = -1;
  for (const piece of pieces) {
    if (!/[\p{L}\p{N}_]/u.test(piece)) { if (chunks.length) chunks.at(-1).text += ' ' + piece; continue; }
    const word = part.words[++n], last = chunks.at(-1);
    if (!word) break;
    if (last && last.count === 1 && !/[.,!?;:]$/.test(last.text) && (last.text + piece).replace(/[^\p{L}\p{N}]/gu, '').length <= 9 && word.start - last.end < .22) {
      last.text += ' ' + piece; last.end = word.end; last.count = 2;
    } else chunks.push({ text: piece, start: word.start, end: word.end, count: 1, index: n });
  }
  return chunks;
}
export function punchAt(part, t) {
  const chunks = punchChunks(part);
  let found = null;
  for (let i = 0; i < chunks.length; i++) if (t >= chunks[i].start - .02) found = { ...chunks[i], until: chunks[i + 1] ? chunks[i + 1].start - .02 : chunks[i].end + .35 };
  return found && t < found.until ? found : null;
}

// -- hardware tiers --------------------------------------------------------------------------------------------------
// The quality a machine gets, from a measured test frame (world3d.js calibrate): supersampling, shadow map, the
// figures' texture height and the share of particles. The picture's content is the same on every tier.
export const TIERS = {
  high: { ss: 2, shadow: 4096, texture: 640, particles: 1 },
  standard: { ss: 1.5, shadow: 2048, texture: 512, particles: 1 },
  low: { ss: 1, shadow: 0, texture: 384, particles: .5 },
};
export function tierFor(ms, current = 'high') {
  if (current === 'high') return ms <= 45 ? 'high' : ms <= 110 ? 'standard' : 'low';
  return current === 'standard' && ms > 70 ? 'low' : current;
}
