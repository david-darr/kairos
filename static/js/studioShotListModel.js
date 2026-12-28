// Studio's shot list (Studio Film and Video Upgrade plan, S7) as plain data: what each card says about its shot (the
// camera and the hand-off to the next shot, in words), the key its thumbnail is cached under, and the route line a
// workprint or master takes. Nothing here draws; static/js/studioShotList.js builds the cards. Every beat kind is a
// shot here: a film shot and a 2.5D world shot describe their own camera; the older kinds their camera move.
import { DEFAULTS, ENVIRONMENTS } from '../motion/film.js';

export const CAMERA_WORDS = { still: 'Still', push: 'Push in', pull: 'Pull out', pan: 'Pan', shake: 'Shake' };
export const TRANSITION_WORDS = { cut: 'Cut', whip: 'Whip pan', zoom: 'Zoom', flip: 'Flip', dither: 'Dither', mosaic: 'Mosaic', wipe: 'Wipe' };
export const INTO_WORDS = { cut: 'Cut', dissolve: 'Dissolve', match: 'Match cut', particles: 'Particle dissolve', zoomblur: 'Zoom blur', 'fade-black': 'Fade through black' };
export const KIND_WORDS = { title: 'Title', statement: 'Statement', 'big-number': 'Big number', list: 'List', image: 'Image', quote: 'Quote', split: 'Split',
  logo: 'Logo', end: 'End card', scene: '2D scene', stage: '3D stage', voxel: 'Blocky world', story: 'Story shot', shot: 'Film shot', world: '2.5D world', screen: 'Screen' };
const FILM_ONLY = ['match', 'particles', 'zoomblur'];
const mm = (a, b) => a === b ? `${a} mm` : `${a} to ${b} mm`;
const round1 = v => Math.round(v * 10) / 10;

// The camera, in a few words. A film shot: its lens (and how it changes), the f-stop and whose move it is. A world shot:
// each camera key's framing and move. A story shot: its framings. A scene, stage or blocky shot: its framing and move.
export function cameraWords(beat) {
  const kind = beat?.kind;
  if (kind === 'shot') {
    const s = beat.shot || {}, env = ENVIRONMENTS.includes(s.environment) ? s.environment : 'mist';
    const own = Array.isArray(s.camera) && s.camera.length >= 2, keys = own ? s.camera : DEFAULTS[env].camera;
    const lenses = keys.map(k => Math.round(k.lens ?? 35)), stops = keys.map(k => k.fstop ?? 4);
    const stop = Math.min(...stops) === Math.max(...stops) ? `f/${round1(stops[0])}` : `f/${round1(Math.min(...stops))} to f/${round1(Math.max(...stops))}`;
    return `${mm(lenses[0], lenses.at(-1))}, ${stop}, ${own ? `${keys.length} keys set by hand` : 'the environment\'s own move'}`;
  }
  if (kind === 'world') {
    const keys = Array.isArray(beat.world?.camera) && beat.world.camera.length ? beat.world.camera : [{ shot: 'wide', move: 'push' }];
    const one = k => `${k.shot || 'wide'} ${k.move || 'push'}`;
    return keys.map((k, i) => (i ? (k.cut ? 'cut to ' : 'then ') : '') + one(k)).join(', ').replace(/^./, c => c.toUpperCase());
  }
  if (kind === 'story') {
    const shots = beat.story?.shots?.length ? beat.story.shots : [{ shot: 'medium' }];
    return shots.map((s, i) => (i ? 'cut to ' : '') + (s.shot || 'medium') + (s.push ? ' with a push' : '') + (s.shake ? ', shaking' : '')).join(', ').replace(/^./, c => c.toUpperCase());
  }
  const framing = { scene: beat.scene?.shot, stage: beat.stage?.shot, voxel: beat.voxel?.shot }[kind];
  const move = CAMERA_WORDS[beat.camera] || 'Still';
  return framing ? `${framing[0].toUpperCase() + framing.slice(1)} shot, ${move.toLowerCase()}` : move;
}

// How the shot hands to the next one. A film shot's match, particle and zoom blur hand-offs join two film shots;
// into any other beat they cross-fade (core/video_store.py, static/motion/film.js).
export function intoWords(beat, next) {
  if (!next) return 'Ends the video';
  if (beat.kind === 'shot') {
    const into = beat.shot?.into_next || 'cut';
    if (into === 'cut') return 'Cut';
    const words = `${INTO_WORDS[into] || into}, ${round1(beat.shot?.into_seconds ?? .8)} s`;
    return FILM_ONLY.includes(into) && next.kind !== 'shot' ? `${words} (a cross-fade: the next beat is not a film shot)` : words;
  }
  return TRANSITION_WORDS[beat.transition || 'cut'] || beat.transition;
}

// A short hash of a value's JSON (FNV-1a, twice with different seeds): cache keys, not security.
export function hashOf(value) {
  const text = JSON.stringify(value) ?? '';
  let a = 0x811c9dc5, b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}
// What a shot's thumbnail shows: the beat alone, drawn in the video's look, cast, palette and caption settings at an aspect.
export function thumbKey(p, beat, aspect) {
  const { id, ...rest } = beat || {};
  return hashOf({ beat: rest, aspect, look: p.look, palette: p.palette || null, cast: p.cast || null, narration: p.narration || null,
    style_pack: p.style_pack || null, bpm: p.bpm, fps: p.fps || 30 });
}
// The moment a thumbnail shows: the middle of the shot (its text has settled, its camera is on its way).
export const thumbTime = seconds => Math.max(0, Number(seconds || 0) * .5);

// A route (core/video_shots.py render_route) in one line, with the quality tier the player measured on this computer.
// tier: {tier, plain, standIn} from the live preview, or null when the video has no 3D shots.
export function routeWords(route, mode, tier) {
  const r = route?.[mode];
  if (!r) return '';
  const parts = [`${r.width} x ${r.height} at ${route.fps} frames a second`];
  if (route.three_d) {
    let three = `3D shots drawn by ${r.renderer_label}`;
    if (r.renderer === 'threejs') {
      if (tier?.standIn) three += ', quality tier measured when the render starts (this preview could not start 3D)';
      else if (tier?.tier) three += `, quality tier ${tier.tier}${tier.tier === 'plain' ? ' (the fallback without depth of field or volumetrics)' : ''}, measured on this computer`;
      three += r.supersampled ? ', supersampled' : ', no supersampling';
    }
    parts.push(three);
  } else parts.push('drawn by Kairos\'s 2D engine');
  parts.push(r.encoder_label ? `encoded on ${r.encoder_label}` : 'needs FFmpeg to encode');
  return `${mode === 'master' ? 'Master' : 'Workprint'}: ${parts.join('; ')}.`;
}

// Whether Content may post a finished file, from the server's answer (core/video_delivery.publish_block) when it has one,
// else from the file's report: {state: ok | blocked | unchecked | draft, words}.
export function publishState(file, report, serverReason) {
  const work = /-w\d+\.mp4$/.test(file || '');
  if (serverReason === null && !work) return { state: 'ok', words: 'Content can post this file.' };
  if (typeof serverReason === 'string') {
    const state = /workprint/.test(serverReason) ? 'draft' : /not had its delivery checks/.test(serverReason) ? 'unchecked' : 'blocked';
    return { state, words: serverReason };
  }
  if (!report) return { state: 'unchecked', words: 'This file has not had its delivery checks, so Content cannot post it yet. Check this file first.' };
  if (work || report.kind === 'workprint') return { state: 'draft', words: 'A workprint is a half-size draft and is never posted. Make the master and post that.' };
  if (!report.ok) return { state: 'blocked', words: 'Publishing is blocked: this file was delivered with problems. Fix them in Studio and render it again.' };
  return { state: 'ok', words: 'Content can post this file.' };
}

// A report's checks in three groups: problems (failed), notes (never block) and passes.
export function checkGroups(report) {
  const checks = report?.checks || [];
  return { problems: checks.filter(c => !c.ok && !c.note), notes: checks.filter(c => c.note), passes: checks.filter(c => c.ok && !c.note) };
}
// The join stills of a report as pairs: [{join, before, after, time, from, to}], in order.
export function joinPairs(report) {
  const pairs = new Map();
  for (const s of report?.stills || []) {
    if (!s.join) continue;
    const pair = pairs.get(s.join) || { join: s.join, from: s.before, to: s.after };
    pair[s.what === 'before a join' ? 'before' : 'after'] = s;
    if (s.what === 'after a join') pair.time = s.time;
    pairs.set(s.join, pair);
  }
  return [...pairs.values()].sort((a, b) => a.join - b.join);
}
