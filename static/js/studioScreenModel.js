// The rules behind a screen shot in the video editor (studioScreenShot.js draws them): what state a shot is in while its app
// is recorded, its steps, its zooms, and the timeline's Screen lane. Pure; where things stand in the film is
// static/motion/screen.js. Board "Kairos Studio: apps in motion". Test: scripts/test_studio_screen_model.cjs.
import { autoZooms, beatZooms, placeAt, restScale, shapeOf, zoomIn } from '../motion/screen.js';
import { bandHeight } from '../motion/screenshot.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), round = (v, n = 3) => Math.round(v * 10 ** n) / 10 ** n;
const FRAME = { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080] };
const SHORTEST = .3, STAYS = 1.7;
export const SPEEDS = [.5, .75, 1, 1.5, 2, 3, 4], frameOf = aspect => { const [w, h] = FRAME[aspect] || FRAME['16:9']; return { w, h }; };

// -- being recorded --
const STATES = { asking: 'asking', waiting: 'going', filming: 'going', new: 'review', failed: 'failed', refused: 'off' };
export const takeOf = (takes, beatId) => (takes || []).find(t => t.beat_id === beatId) || null;
// A "no" to recording again leaves the shot with the recording it has.
export const stateOf = (beat, take) => {
  const has = !!beat?.screen?.recording, state = STATES[take?.state];
  return !state || (state === 'off' && has) ? (has ? 'done' : 'empty') : state;
};

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
// As core/video_screen_takes.py says them.
export function stepWords(s) {
  const name = s.target?.name || '';
  return { open: 'Open it', move: `Move to ${name}`, click: `Click ${name}`, type: `Type “${s.text || ''}”`, scroll: `Scroll ${(s.by ?? 1) > 0 ? 'down' : 'up'}`,
    key: `Press ${s.key}`, wait: `Wait ${plural(s.seconds, 'second')}`, mark: `Name this moment “${s.name || ''}”` }[s.do] || s.do;
}
// Each step with how far it is: done, now, failed or nothing yet. `plain`: what Record does when the shot has no steps of its own.
export function stepsOf(beat, take, plain) {
  const steps = take?.steps?.length ? take.steps : (beat.screen?.steps?.length ? beat.screen.steps : plain || []).map(s => ({ do: s.do, words: stepWords(s) }));
  const live = take?.state, step = take?.step ?? -1;
  return steps.map((s, i) => ({ ...s, note: live === 'failed' && i === step && /was not on the page/.test(take.error || '') ? 'Not found' : '',
    at: live === 'new' ? 'done' : !['filming', 'failed'].includes(live) || step < 0 ? '' : i < step ? 'done' : i > step ? '' : live === 'failed' ? 'failed' : 'now' }));
}
export const failedWords = take => Number.isInteger(take?.step) ? `Stopped at step ${take.step + 1}` : 'Not recorded';
export const sourceName = source => source?.name || (source?.kind === 'demo' ? 'Kairos' : 'this app');
export function askWords(take) {
  const typed = (take.steps || []).filter(s => s.do === 'type').map(s => s.words.replace(/^Type /, ''));
  const length = plural(Math.max(1, Math.round(take.seconds || 0)), 'second');
  return { title: `Record ${sourceName(take.source)}?`, line: `${take.title ? `“${take.title}”, ` : ''}${length}. Offline.${typed.length ? ` Types ${typed.join(', ')}.` : ''}` };
}
export const leftWords = left => !Number.isFinite(left) ? 'Starting' : left < 60 ? `About ${plural(Math.max(1, Math.round(left)), 'second')} left` : `About ${plural(Math.round(left / 60), 'minute')} left`;

// -- times --
export const fineTime = t => { const tenths = Math.round(t * 10); return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.${tenths % 10}`; };
export function readTime(text) {
  const found = /^\s*(?:(\d+):)?(\d+(?:[.,]\d+)?)\s*s?\s*$/.exec(String(text || ''));
  return found ? Number(found[1] || 0) * 60 + Number(found[2].replace(',', '.')) : null;
}
export const speedWords = v => `${round(v, 2)}×`;
const from = screen => screen.in || 0;
export const recordingTime = (beat, seconds) => from(beat.screen) + seconds * (beat.screen.speed || 1);
export const filmTime = (beat, t) => (t - from(beat.screen)) / (beat.screen.speed || 1);
// As core/video_screen.py `seconds`.
export const lengthOf = (screen, recorded) => Math.ceil(((screen.out ?? recorded) - from(screen)) / (screen.speed || 1) * 30 - 1e-6) / 30;

// -- where the app stands, and its zooms --
export function stageOf(p, beat, aspect, rec = null) {
  const { w, h } = frameOf(aspect), band = beat.screen.chapter_line !== false && !!(p.chapters?.length || beat.text || beat.sub || rec?.marks?.some(m => m.name));
  return { w, h: h - (band ? bandHeight(w, h) : 0), window: beat.screen.frame !== 'full' };
}
export function placesOf(rec) {
  const out = new Map(), take = (name, box) => { if (name && box && !out.has(name)) out.set(name, box); };
  for (const m of rec.marks || []) take(m.name, m.box);
  for (const e of rec.events || []) take(e.target?.name, e.target?.box);
  return [...out].map(([name, box]) => ({ name, box }));
}
// A shot's zoom may differ by the film's shape: `zoomMode` is what holds in the one on show, `setZoom` changes that one alone.
export const zoomMode = (beat, stage) => zoomIn(beat.screen.zoom, shapeOf(stage.w, stage.h));
const perShape = zoom => !!zoom && typeof zoom === 'object' && !Array.isArray(zoom);
export function setZoom(screen, value, aspect, aspects) {
  const shapes = new Set([...(aspects || []), ...(perShape(screen.zoom) ? Object.keys(screen.zoom) : []), aspect]);
  const each = Object.fromEntries([...shapes].map(shape => [shape, shape === aspect ? value : zoomIn(screen.zoom, shape)]));
  screen.zoom = new Set(Object.values(each).map(v => JSON.stringify(v))).size === 1 ? value : each;
}
// Another recording has other times and parts: a list made for the old one starts again, in every shape.
const forNewRecording = zoom => Array.isArray(zoom) ? 'auto' : perShape(zoom) ? Object.fromEntries(Object.entries(zoom).map(([shape, v]) => [shape, forNewRecording(v)])) : zoom ?? 'auto';
export const zoomsOf = (beat, rec, stage) => beatZooms(rec, beat.screen.zoom, stage).zooms;
// The zooms as the shot's own list, which a first change turns the automatic ones into.
export function ownZooms(beat, rec, stage) {
  const zoom = zoomMode(beat, stage);
  if (Array.isArray(zoom)) return structuredClone(zoom);
  const places = placesOf(rec);
  return (zoom === 'none' ? [] : autoZooms(rec, stage)).map(z => ({ to: places.find(x => x.name === z.name && x.box.every((v, i) => v === z.box[i]))?.name || whole(rec, z.box),
    at: round(z.at), until: round(z.until), scale: round(clamp(z.scale, 1, 2), 2) }));
}
function whole(rec, [x, y, w, h]) {
  const left = Math.floor(clamp(x, 0, rec.view.width - 1)), top = Math.floor(clamp(y, 0, rec.view.height - 1));
  return [left, top, Math.max(1, Math.min(rec.view.width - left, Math.round(w))), Math.max(1, Math.min(rec.view.height - top, Math.round(h)))];
}
// One zoom changed, kept between the ones beside it and inside the recording.
export function changeZoom(zooms, index, patch, rec) {
  const next = structuredClone(zooms), z = Object.assign(next[index], patch);
  if (!('at' in patch) && !('until' in patch)) return next;
  const low = next[index - 1]?.until ?? 0, high = next[index + 1]?.at ?? rec.seconds, both = 'at' in patch && 'until' in patch, asked = z.until - z.at;
  const at = clamp(z.at, low, Math.max(low, high - SHORTEST)), length = clamp(both ? asked : z.until - at, Math.min(SHORTEST, high - low), high - low);
  z.at = round(clamp(at, low, high - length)); z.until = round(Math.min(high, z.at + length));
  return next;
}
export function addZoom(zooms, t, to, rec) {
  const index = zooms.filter(z => z.at <= t).length, low = zooms[index - 1]?.until ?? 0, high = zooms[index]?.at ?? rec.seconds;
  if (high - low < SHORTEST) return null;
  const at = round(clamp(t, low, high - Math.min(STAYS, high - low)));
  return { index, zooms: [...zooms.slice(0, index), { to, at, until: round(Math.min(high, at + STAYS)) }, ...zooms.slice(index)] };
}
// The part of the app at rest that a zoom fills the picture with, in shares of the frame; and the zoom for a part drawn there.
export function partOf(rec, zoom, stage, frame, t = 0) {
  const rest = placeAt(rec, [], stage, t), near = placeAt(rec, [{ at: -9, until: 1e9, box: zoom.box, scale: zoom.scale }], stage, t), k = rest.s / near.s;
  return { x: (rest.x - near.x * k) / frame.w, y: (rest.y - near.y * k) / frame.h, w: stage.w * k / frame.w, h: stage.h * k / frame.h };
}
export function zoomFromPart(rec, part, stage, frame, t = 0) {
  const rest = placeAt(rec, [], stage, t), w = part.w * frame.w, h = part.h * frame.h;
  return { to: whole(rec, [(part.x * frame.w - rest.x) / rest.s, (part.y * frame.h - rest.y) / rest.s, w / rest.s, h / rest.s]),
    scale: round(clamp(Math.min(stage.w / Math.max(1, w), stage.h / Math.max(1, h)), 1, 2), 2) };
}
export { restScale };

// -- the timeline and the preview --
// {zooms: [{index, zoom, name, start, end}], clicks: [seconds]}, or null for a film without a screen shot. `recording(id)` is what is read so far.
export function laneOf(p, clips, recording, aspect) {
  if (!p.beats.some(b => b.kind === 'screen')) return null;
  const zooms = [], clicks = [];
  for (const c of clips) {
    const beat = p.beats[c.index], rec = beat.kind === 'screen' && beat.screen?.recording && recording(beat.screen.recording);
    if (!rec) continue;
    const at = t => c.start + filmTime(beat, t), end = Math.min(c.end, at(Math.min(beat.screen.out ?? rec.seconds, rec.seconds)));
    zoomsOf(beat, rec, stageOf(p, beat, aspect, rec)).forEach((z, zoom) => {
      const start = Math.max(c.start, at(z.at)), stop = Math.min(end, at(z.until));
      if (stop > start) zooms.push({ index: c.index, zoom, name: z.name || 'A part', start: round(start), end: round(stop) });
    });
    for (const e of rec.events) if (e.kind === 'down' && at(e.t) >= c.start && at(e.t) < end) clicks.push(round(at(e.t)));
  }
  return { zooms, clicks };
}
// The film as the preview shows it: a new recording is looked at in its shot before it is used, and while a zoom is set
// (`whole`: that shot) the app stands whole. The film itself is not changed.
export function previewOf(p, takes, whole) {
  const seen = new Map((takes || []).filter(t => t.state === 'new' && t.recording).map(t => [t.beat_id, t]));
  if (!p.beats.some(b => b.kind === 'screen' && (seen.has(b.id) || b.id === whole))) return p;
  return { ...p, beats: p.beats.map(b => {
    if (b.kind !== 'screen' || !(seen.has(b.id) || b.id === whole)) return b;
    const take = seen.get(b.id), screen = { ...b.screen };
    if (take) { delete screen.in; delete screen.out; screen.zoom = forNewRecording(screen.zoom); screen.recording = take.recording; }
    if (b.id === whole) screen.zoom = 'none';
    return { ...b, screen, ...(take && !b.spoken ? { seconds: lengthOf(screen, take.seconds) } : {}) };
  }) };
}
