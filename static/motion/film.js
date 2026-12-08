// The Cinematic film pack (Studio Film and Video Upgrade plan, step S3). This module is the shot as data: the choices a
// `shot` beat can make, a defensive copy of one, its keyframed camera path at any moment, and its hand-off to the next
// shot. It imports nothing that draws; static/motion/film3d.js draws it with three.js (built in) and filmworlds.js builds
// the environments. core/video_store.py _shot validates the same fields; a Python test keeps the two lists equal.
//
// A shot is {seconds, environment, seed, tint, subject, camera, lighting, atmosphere, grade, into_next, into_seconds,
// text_at}. Distances are metres in every environment (the eye is life size, the galaxy is a table-top model a few
// metres across) so one thin-lens model gives the depth of field everywhere.

export const ENVIRONMENTS = ['mist', 'mountains', 'clouds', 'galaxy', 'eye', 'river', 'void'];
export const SUBJECTS = ['none', 'hand', 'ruler'];
export const LIGHTING = ['natural', 'dawn', 'day', 'overcast', 'dusk', 'moonlit', 'backlit'];
export const INTO = ['cut', 'dissolve', 'match', 'particles', 'zoomblur', 'fade-black'];
export const CAMERA_EASES = ['linear', 'in', 'out', 'inout'];
export const TONES = ['aces', 'neutral'];
export const ATMOSPHERE = ['mist', 'fog', 'rain', 'snow', 'dust'];
// Quality tiers (film3d.js picks one from a measured frame on this machine): plain is the fallback without depth of
// field or volumetrics, for a GPU that lacks float render targets.
export const TIERS = ['plain', 'low', 'standard', 'high'];
export const LIMITS = { seconds: [1, 20], keys: [2, 4], lens: [12, 200], focus: [.02, 5000], fstop: [.7, 32], pos: 5000,
  bloom: .35, grain: .5, vignette: .6, exposure: [-2, 2], into: [.2, 2], scale: [.25, 4], seed: [0, 999] };
export const SENSOR = 36;   // millimetres across the frame's longer side (a full-frame sensor)

const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const num = (v, fallback) => typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const one = (v, list, fallback) => list.includes(v) ? v : fallback;
const hex = v => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : '';
const vec = (v, fallback) => Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n))
  ? v.map(n => clamp(n, -LIMITS.pos, LIMITS.pos)) : [...fallback];

// Each environment's own starting point: where its subject sits (the match cut's anchor and the auto focus), a camera
// path that frames it, its natural light, air and grade. A shot overrides any of it.
export const DEFAULTS = {
  mist: { anchor: [.02, .03, 0], radius: .09, near: .02, far: 400, lighting: 'backlit', subject: 'hand',
    camera: [{ pos: [.07, -.03, .95], look: [-.01, -.03, 0], lens: 65, fstop: 2.8 }, { pos: [.13, .03, .7], look: [.03, .04, 0], lens: 70, fstop: 2.8 }],
    atmosphere: { mist: .7, fog: .45, dust: .5 }, grade: { tone: 'aces', grain: .22, bloom: .16, vignette: .35 } },
  mountains: { anchor: [0, 560, -4300], radius: 420, near: 2, far: 30000, lighting: 'dawn', subject: 'none',
    camera: [{ pos: [-40, 330, 1100], look: [0, 250, -1400], lens: 24, fstop: 8 }, { pos: [40, 300, -500], look: [0, 330, -3600], lens: 26, fstop: 8 }],
    atmosphere: { mist: .35, fog: .25, snow: .5 }, grade: { tone: 'aces', grain: .18, bloom: .1, vignette: .25 } },
  clouds: { anchor: [300, 1750, -3200], radius: 600, near: .1, far: 40000, lighting: 'overcast', subject: 'none',
    camera: [{ pos: [0, 1480, 0], look: [260, 1640, -3000], lens: 32, fstop: 4 }, { pos: [40, 1500, -160], look: [300, 1680, -3000], lens: 34, fstop: 4 }],
    atmosphere: { rain: .7, fog: .2 }, grade: { tone: 'aces', grain: .2, bloom: .08, vignette: .3 } },
  galaxy: { anchor: [0, 0, 0], radius: .55, near: .05, far: 600, lighting: 'natural', subject: 'none',
    camera: [{ pos: [-.6, 1.5, 8.4], look: [0, 0, 0], lens: 40, fstop: 4 }, { pos: [.5, 1.1, 6.6], look: [0, .05, 0], lens: 42, fstop: 4 }],
    atmosphere: { dust: .15 }, grade: { tone: 'aces', grain: .2, bloom: .2, vignette: .3 } },
  eye: { anchor: [0, 0, .0105], radius: .0062, near: .004, far: 4, lighting: 'natural', subject: 'none',
    camera: [{ pos: [.006, .003, .150], look: [0, 0, .0105], lens: 100, fstop: 16 }, { pos: [.002, .001, .082], look: [0, 0, .0105], lens: 100, fstop: 16 }],
    atmosphere: {}, grade: { tone: 'aces', grain: .18, bloom: .22, vignette: .3 } },
  river: { anchor: [0, 7, -900], radius: 70, near: .2, far: 12000, lighting: 'dusk', subject: 'none',
    camera: [{ pos: [0, 1.7, 70], look: [0, 5, -300], lens: 28, fstop: 5.6 }, { pos: [1.5, 2.1, 22], look: [0, 6, -300], lens: 28, fstop: 5.6 }],
    atmosphere: { mist: .5, fog: .2 }, grade: { tone: 'aces', grain: .2, bloom: .12, vignette: .35 } },
  void: { anchor: [0, 0, 0], radius: .5, near: .05, far: 200, lighting: 'natural', subject: 'none',
    camera: [{ pos: [0, 0, 5], look: [0, 0, 0], lens: 50, fstop: 4 }, { pos: [0, 0, 4.8], look: [0, 0, 0], lens: 50, fstop: 4 }],
    atmosphere: {}, grade: { tone: 'neutral', grain: .16, bloom: 0, vignette: 0 } },
};

function normalizeKeys(input, env) {
  const base = DEFAULTS[env].camera;
  const raw = Array.isArray(input) && input.length >= LIMITS.keys[0] ? input.slice(0, LIMITS.keys[1]) : base;
  const keys = raw.map((k, i) => {
    k = k && typeof k === 'object' ? k : {};
    const fallback = base[Math.min(i, base.length - 1)];
    return { at: clamp(num(k.at, i / (raw.length - 1))), pos: vec(k.pos, fallback.pos), look: vec(k.look, fallback.look),
      lens: clamp(num(k.lens, fallback.lens), ...LIMITS.lens), focus: num(k.focus, 0) > 0 ? clamp(k.focus, ...LIMITS.focus) : 0,
      fstop: clamp(num(k.fstop, fallback.fstop), ...LIMITS.fstop), ease: one(k.ease, CAMERA_EASES, 'linear') };
  });
  keys.sort((a, b) => a.at - b.at);
  keys[0].at = 0; keys[keys.length - 1].at = 1;
  for (let i = 1; i < keys.length; i++) if (keys[i].at <= keys[i - 1].at) keys[i].at = Math.min(1, keys[i - 1].at + 1e-3);
  return keys;
}

// Defensive copy of a shot beat's `shot` (the backend validates it; core/video_store.py _shot).
export function normalizeShot(input) {
  const s = input && typeof input === 'object' ? input : {};
  const environment = one(s.environment, ENVIRONMENTS, 'mist'), d = DEFAULTS[environment];
  const subject = s.subject && typeof s.subject === 'object' ? s.subject : {};
  const air = s.atmosphere && typeof s.atmosphere === 'object' ? s.atmosphere : null, grade = s.grade && typeof s.grade === 'object' ? s.grade : {};
  return { seconds: clamp(num(s.seconds, 4), ...LIMITS.seconds), environment, seed: Math.round(clamp(num(s.seed, 0), ...LIMITS.seed)), tint: hex(s.tint),
    subject: { kind: one(subject.kind, SUBJECTS, d.subject), color: hex(subject.color), scale: clamp(num(subject.scale, 1), ...LIMITS.scale) },
    camera: normalizeKeys(s.camera, environment), lighting: one(s.lighting, LIGHTING, 'natural'),
    atmosphere: Object.fromEntries(ATMOSPHERE.map(k => [k, clamp(num((air || d.atmosphere)[k], 0))])),
    grade: { tone: one(grade.tone, TONES, d.grade.tone), exposure: clamp(num(grade.exposure, 0), ...LIMITS.exposure),
      grain: clamp(num(grade.grain, d.grade.grain), 0, LIMITS.grain),
      // "No excessive glow": bloom has a hard cap here and in the validator, whatever a project asks for.
      bloom: clamp(num(grade.bloom, d.grade.bloom), 0, LIMITS.bloom), vignette: clamp(num(grade.vignette, d.grade.vignette), 0, LIMITS.vignette) },
    into_next: one(s.into_next, INTO, 'cut'), into_seconds: clamp(num(s.into_seconds, .8), ...LIMITS.into),
    text_at: clamp(num(s.text_at, .4), 0, LIMITS.seconds[1]) };
}

const EASE = { linear: p => p, in: p => p * p, out: p => 1 - (1 - p) * (1 - p), inout: p => p < .5 ? 2 * p * p : 1 - 2 * (1 - p) * (1 - p) };
const mix = (a, b, p) => a + (b - a) * p;
const logMix = (a, b, p) => Math.exp(mix(Math.log(a), Math.log(b), p));
// Catmull-Rom through the keys, so a path of three or four keys bends without a corner at the middle ones.
function spline(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return p1.map((_, i) => .5 * (2 * p1[i] + (p2[i] - p0[i]) * t + (2 * p0[i] - 5 * p1[i] + 4 * p2[i] - p3[i]) * t2 + (3 * p1[i] - p0[i] - 3 * p2[i] + p3[i]) * t3));
}
// The camera at u (0 to 1 along the shot's visible span): position, look-at, lens, f-stop and focus distance (0 = focus
// on the environment's subject, which film3d.js measures).
export function cameraAt(shot, u) {
  const keys = shot.camera;
  u = clamp(u);
  let i = 0;
  while (i < keys.length - 2 && u > keys[i + 1].at) i++;
  const a = keys[i], b = keys[i + 1], p = EASE[a.ease](clamp((u - a.at) / Math.max(1e-6, b.at - a.at)));
  const before = keys[Math.max(0, i - 1)], after = keys[Math.min(keys.length - 1, i + 2)];
  return { pos: spline(before.pos, a.pos, b.pos, after.pos, p), look: spline(before.look, a.look, b.look, after.look, p),
    lens: logMix(a.lens, b.lens, p), fstop: logMix(a.fstop, b.fstop, p),
    focus: a.focus > 0 && b.focus > 0 ? logMix(a.focus, b.focus, p) : a.focus > 0 && p < .5 ? a.focus : b.focus > 0 && p >= .5 ? b.focus : 0 };
}
// Vertical field of view (radians) of a lens on the frame: the sensor's 36 mm lie along the longer side.
export function fovOf(lens, w, h) {
  const side = SENSOR * h / Math.max(w, h);
  return 2 * Math.atan(side / 2 / lens);
}
// Circle of confusion (diameter, as a share of the frame's height) of a point d metres away with the lens focused at s.
export function cocOf(lens, fstop, s, d, w, h) {
  const f = Math.min(lens / 1000, s / 2), side = SENSOR / 1000 * h / Math.max(w, h);   // held to s >= 2f close up (film3d.js)
  s = Math.max(s, f * 1.05); d = Math.max(d, 1e-4);
  return f * f * Math.abs(d - s) / (fstop * d * (s - f)) / side;
}

// How a shot hands to the next beat: the window is centred on the cut and never longer than 90% of the shorter of the two.
export function handOff(beat, next) {
  if (beat.kind !== 'shot' || !next || beat.shot.into_next === 'cut') return null;
  const seconds = Math.min(beat.shot.into_seconds, (beat.end - beat.start) * .9, (next.end - next.start) * .9);
  return { kind: beat.shot.into_next, seconds };
}
// Each shot's visible span: its own length plus half of the hand-off windows on either side. The camera path covers the
// whole span, so the picture keeps moving through a dissolve instead of freezing at the cut.
export function spans(beats) {
  beats.forEach((beat, i) => {
    if (beat.kind !== 'shot') return;
    const before = i > 0 ? handOff(beats[i - 1], beat) : null, after = handOff(beat, beats[i + 1]);
    beat.span = { pre: before ? before.seconds / 2 : 0, post: after ? after.seconds / 2 : 0 };
  });
}
// Seconds into the shot (negative before its cut, past its length after) to the camera path's 0 to 1.
export const pathAt = (beat, seconds) => clamp((seconds + beat.span.pre) / Math.max(1e-6, beat.end - beat.start + beat.span.pre + beat.span.post));
export const isFilm = kind => INTO.includes(kind) && kind !== 'cut';
