// Pure logic for Studio's video editor (no DOM): beat timing on the timeline, timecodes, frame steps, zoom and ruler
// maths, snapping, trimming in half bars, shuttle speeds, the keyboard table and the remembered pane sizes.
// tabs/studio/view.js and static/js/studioTimeline.js draw it; scripts/test_studio_editor_model.cjs checks it.
// Written for Kairos (Content Studio Editor build spec, steps 1 to 7); no third-party code. Steps 5 to 7 add the canvas
// handles' maths (snapping to the safe area and centre lines, nudges), keyframes (add at the playhead, move, copy and
// paste; the values come from the engine's own interpolation in static/motion/overlay.js) and video clips.
import { valueAt, KEY_PROPS, EASES, KEY_RANGES } from '../motion/overlay.js';
export { KEY_PROPS, EASES };

export const FPS = 30;
// The scene schema's choices (core/style_packs.py, core/character_store.py, core/video_store.py); a Python test
// compares these lists with the server's own.
export const SETTINGS = ['meadow', 'city', 'space', 'room', 'ocean', 'lab', 'paper'];
export const SHOTS = ['wide', 'medium', 'close'];
export const PROPS = ['sun', 'moon', 'star', 'cloud', 'lightbulb', 'heart', 'book', 'planet', 'drop', 'leaf', 'gear', 'arrow',
  'question', 'coin', 'clock', 'rocket', 'tree', 'house', 'magnifier', 'atom', 'chart', 'document'];
export const VIEWS = ['front', 'three_quarter', 'side', 'back'];
export const EXPRESSIONS = ['neutral', 'happy', 'surprised', 'worried', 'thinking'];
export const ACTIONS = ['idle', 'wave', 'point', 'walk', 'jump', 'shrug', 'think', 'nod'];
export const MAX_ON_SCREEN = 3, MAX_PROPS = 6;
// Pack B's 3D stage shot (core/video_store.py _stage, core/style_packs.py; static/motion/stage.js draws it).
export const STAGE_SETS = ['lavender', 'peach', 'mint', 'sky', 'night'];
export const STAGE_PROPS = ['ball', 'block', 'pillar', 'ring', 'coin'];
export const STAGE_FACINGS = ['camera', 'left', 'right'];
export const STAGE_COLORS = ['mint', 'violet', 'gold', 'coral', 'blue'];
export const MAX_PEOPLE = 8, MAX_LABELS = 8;
// Pack C's voxel shot (core/video_store.py _voxel; static/motion/voxel.js, classic.js for the classic look).
export const VOXEL_WORLDS = ['meadow', 'cave', 'village', 'sky-island', 'ocean'];
export const VOXEL_TIMES = ['day', 'dusk', 'night'];
export const VOXEL_PROPS = ['gem', 'lantern', 'crate', 'flag', 'ball', 'star'];
export const VOXEL_LOOKS = ['pastel', 'classic'];
export const VOXEL_MAX_PEOPLE = 6;
// Pack C classic's Story Short shot (core/video_store.py _story_beat; static/motion/classic.js, story.js).
export const STORY_PLACES = ['meadow', 'cliff', 'village', 'party', 'cave', 'beach', 'sky-island'];
export const STORY_TIMES = ['day', 'dusk'];
export const STORY_POSES = ['idle', 'walk', 'run', 'hips', 'despair', 'flail', 'hang', 'wave', 'shove', 'nod', 'point', 'cheer', 'cry', 'laugh',
  'shrug', 'think', 'sit', 'slip'];
export const STORY_MOODS = ['neutral', 'happy', 'smug', 'angry', 'scared', 'sad', 'crying', 'shocked', 'laughing', 'splat'];
export const STORY_SHOTS = ['close', 'medium', 'wide', 'low', 'top', 'orbit'];
export const STORY_FX = ['fuse', 'blast', 'splat', 'fall', 'pop'];
export const STORY_PROPS = ['crate', 'cake', 'lantern', 'balloon', 'table'];
export const STORY_SFX = ['boom', 'splat', 'sting', 'riser', 'pop', 'whoosh', 'impact', 'steps', 'gasp'];
export const STORY_MAX_CAST = 4, STORY_MAX_SHOTS = 3, STORY_MAX_FX = 4, STORY_MAX_PROPS = 6, STORY_MAX_SFX = 6, STORY_MAX_KEYS = 8;
// The 2.5D World pack's world shot (core/video_world.py validate_world; static/motion/world.js, world3d.js).
export const WORLD_SETS = ['street', 'office', 'hall', 'market', 'countryside'];
export const WORLD_TIMES = ['day', 'dusk', 'night'];
export const WORLD_SHOTS = ['wide', 'medium', 'close', 'low', 'high', 'top'];
export const WORLD_MOVES = ['push', 'orbit', 'dolly', 'crane', 'pull', 'hold'];
export const WORLD_PROPS = ['lamp', 'coins', 'box', 'papers', 'tree', 'smoke', 'barrel', 'sign', 'bench', 'lantern'];
export const WORLD_FACINGS = ['camera', 'left', 'right', 'away'];
export const WORLD_SFX = ['boom', 'splat', 'sting', 'riser', 'pop', 'whoosh', 'impact', 'steps', 'gasp'];
export const WORLD_MAX_CAST = 6, WORLD_MAX_EXTRAS = 8, WORLD_MAX_PROPS = 10, WORLD_MAX_CAMERA = 8, WORLD_MAX_ACTIONS = 24;
export const STORY_GAP = [.1, 1.6], STORY_HOLD = [.4, 4];
export const STORY_FACES = ['camera', 'left', 'right', 'away'];
// The words of a line as the captions show them (core/video_store.py clause_words): a word cue {word: n} counts these.
export const clauseWords = say => String(say || '').split(/\s+/).filter(w => /[\p{L}\p{N}_]/u.test(w));
// A moment in a story shot ({word: n, after?} or {t}) in words: "word 3 (help)", "word 3 (help) + 0.4 s", "1.2 s in".
export function momentText(ref, say) {
  if (!ref || typeof ref !== 'object') return '';
  if ('t' in ref) return `${Number(ref.t)} s in`;
  const w = clauseWords(say)[ref.word];
  return `word ${Number(ref.word) + 1}${w ? ` (${w})` : ''}${ref.after ? ` + ${ref.after} s` : ''}`;
}
// Comma-separated key words to the stored list, and back.
export const keysFrom = text => String(text || '').split(',').map(k => k.trim()).filter(Boolean);
export const keysText = keys => (keys || []).join(', ');
export const LEAD = .25;   // seconds of picture before a narrated line starts (core/video_store.py LEAD)

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// A narrated beat lasts as long as its spoken line (the server measures it into `seconds`); others last their bars.
export const beatSeconds = (b, p) => Number.isFinite(b.seconds) && b.seconds > 0 ? b.seconds : Number(b.bars) * 240 / (p.bpm || 120);
// An undo or redo step as the next save of the video on the screen. A step was copied before later saves, so it still
// names an older version, and the server refuses a save made from one (another device's change must never be replaced).
export const asNextSave = (step, current) => ({ ...step, version: current.version, updated: current.updated });
// The undo and redo steps after the editor takes `next` from the server in place of its own video. A step may only be
// carried over versions this page made itself: `own` says this page's own action saved `next`, and exactly one version
// higher says nothing else was saved between. Otherwise both lists end, or Undo would replace another device's change.
export function stepsAfter({ p, undo, redo }, next, own = false) {
  if (p && next.version === p.version) return { undo, redo };
  if (p && own && next.version === p.version + 1) return { undo: [...undo, structuredClone(p)].slice(-30), redo: [] };
  return { undo: [], redo: [] };
}
// Whether `next` is `p` with lines spoken and nothing else changed. Narrate saves nothing when every line is spoken, and
// then answers with whatever is newest, which can be another device's change.
export function onlyNarrated(p, next) {
  const plain = value => Array.isArray(value) ? value.map(plain) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, plain(value[key])])) : value;
  const rest = ({ version, updated, ...video }) => JSON.stringify(plain({ ...video, beats: video.beats.map(({ spoken, seconds, ...beat }) => beat) }));
  return rest(p) === rest(next);
}
// The words a person typed in `mine` since `base`, for an edit that was refused: none that `latest` has, and no choice (a camera, a look).
const TYPED = new Set(['title', 'text', 'sub', 'number', 'items', 'treatment', 'say', 'name', 'direction', 'idea']);
function wordsIn(value, key = '') {
  if (Array.isArray(value)) return value.flatMap(item => wordsIn(item, key));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([name, inner]) => wordsIn(inner, name));
  const words = TYPED.has(key) && ['string', 'number'].includes(typeof value) ? String(value).trim() : '';
  return words && !(key === 'name' && /^(Overlay|Sound) \d+$/.test(words)) ? [words] : [];      // a new track names itself
}
export function typedWords(base, mine, latest) {
  if (!base) return [];
  const known = new Set([...wordsIn(base), ...wordsIn(latest)]);
  return [...new Set(wordsIn(mine))].filter(words => !known.has(words));
}
export const totalSeconds = p => p.beats.reduce((s, b) => s + beatSeconds(b, p), 0);
export const isNarrated = b => typeof b.say === 'string' && b.say.length > 0;

// Each beat as a clip: where it starts and ends, and whether its length comes from its narration.
export function clips(p) {
  let start = 0;
  return p.beats.map((b, index) => {
    const seconds = beatSeconds(b, p), clip = { index, id: b.id, kind: b.kind, start, end: start + seconds, seconds,
      narrated: isNarrated(b), measured: !!b.spoken, label: beatLabel(b) };
    start += seconds;
    return clip;
  });
}
export function beatLabel(b) {
  const text = b.text || (b.number !== undefined && b.number !== '' ? String(b.number) : '') || (b.items || []).filter(Boolean).join(', ');
  if (text) return text;
  if (b.kind === 'scene') return b.scene?.setting ? `${b.scene.setting}, ${b.scene.shot || 'medium'} shot` : 'Scene';
  if (b.kind === 'stage') return b.stage?.set ? `3D ${b.stage.set} set, ${b.stage.shot || 'medium'} shot` : '3D stage';
  if (b.kind === 'voxel') return b.voxel?.world ? `Blocky ${b.voxel.world.replace('-', ' ')}, ${b.voxel.time || 'day'}, ${b.voxel.shot || 'medium'} shot` : 'Blocky world';
  if (b.kind === 'world') return `${(b.world?.set || 'street')} world, ${b.world?.time || 'day'}`;
  if (b.kind === 'shot') return `Film shot, ${(b.shot?.environment || 'mist')}${b.shot?.subject?.kind && b.shot.subject.kind !== 'none' ? ' with a ' + b.shot.subject.kind : ''}`;
  if (b.kind === 'screen') return b.screen?.source?.kind === 'demo' ? 'Kairos, recorded' : 'An app, recorded';
  if (b.kind === 'drawn') return filmedWords(b) || 'Drawn by Kairos';
  if (b.kind === 'story') return b.say ? `${b.flashback ? 'Flashback: ' : ''}${b.say}` : `Story shot, ${b.story?.place || 'meadow'}`;
  return 'No text';
}
// A shot an AI camera filmed says so, and with which model (core/video_filmed.py).
export const filmedWords = b => { const f = b?.drawn?.filmed; return !f ? '' : f.by ? `Filmed by AI (${f.by.service}, ${f.by.model})` : 'Waits to be filmed by AI'; };
const waitsForFilm = b => b?.kind === 'drawn' && !!b.drawn?.filmed && !b.drawn.filmed.clip;
/** Of the shots without pictures (`ids`), are there any that Kairos draws itself? The others wait for the AI camera. */
export const drawsItself = (beats, ids) => ids.some(id => !waitsForFilm(beats.find(b => b.id === id)));
// Chapters (long-form) as markers at the start of their beat.
export function chapterMarks(p, list = clips(p)) {
  const at = new Map(list.map(c => [c.id, c.start]));
  return (p.chapters || []).filter(c => at.has(c.start)).map((c, n) => ({ id: c.id, title: c.title, number: n + 1, time: at.get(c.start) }));
}
// The clip under time t (the last one at the very end).
export function clipAt(list, t) {
  return list.find(c => t < c.end) || list.at(-1) || null;
}

// mm:ss.ff with frames, as editors show it; hours only when needed.
export function timecode(t, fps = FPS) {
  const frames = Math.max(0, Math.round((Number(t) || 0) * fps));
  const f = frames % fps, s = Math.floor(frames / fps) % 60, m = Math.floor(frames / fps / 60) % 60, h = Math.floor(frames / fps / 3600);
  const two = n => String(n).padStart(2, '0');
  return (h ? `${h}:${two(m)}` : two(m)) + `:${two(s)}.${two(f)}`;
}
// Plain words for screen readers and labels.
export function spokenTime(t) {
  const s = Math.max(0, Number(t) || 0), m = Math.floor(s / 60), rest = s - m * 60;
  return m ? `${m} min ${rest.toFixed(1)} s` : `${rest.toFixed(1)} s`;
}
export const toFrame = (t, fps = FPS) => Math.round((Number(t) || 0) * fps);
export function stepFrames(t, frames, total, fps = FPS) {
  const last = Math.max(0, Math.floor(total * fps - 1e-6));
  return clamp(toFrame(t, fps) + frames, 0, last) / fps;
}

// Zoom is pixels per second of video.
export const ZOOM = { min: 4, max: 480, start: 60 };
export const clampZoom = z => clamp(Number(z) || ZOOM.start, ZOOM.min, ZOOM.max);
export const zoomBy = (z, factor) => clampZoom(z * factor);
export function fitZoom(total, width) { return clampZoom((Math.max(120, width) - 24) / Math.max(1, total)); }
// The zoom slider moves on a log scale so every step feels the same.
export const zoomToSlider = z => Math.round(Math.log(clampZoom(z) / ZOOM.min) / Math.log(ZOOM.max / ZOOM.min) * 1000);
export const sliderToZoom = v => clampZoom(ZOOM.min * Math.pow(ZOOM.max / ZOOM.min, clamp(Number(v) || 0, 0, 1000) / 1000));

// Ruler ticks: the smallest "nice" step that keeps labels at least minPx apart, with minor ticks in between.
const STEPS = [1 / FPS, 2 / FPS, 5 / FPS, .5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
export function rulerStep(z, minPx = 72) {
  const major = STEPS.find(s => s * z >= minPx) || STEPS.at(-1);
  const minor = major >= 60 ? major / 6 : major >= 10 ? major / 5 : major >= 1 ? major / (major === 2 ? 4 : major === 15 ? 3 : 5) : major / 2;
  return { major, minor };
}
export function rulerTicks(z, total, minPx = 72) {
  const { major, minor } = rulerStep(z, minPx), ticks = [];
  const count = Math.floor(total / minor + 1e-6);
  for (let i = 0; i <= count && ticks.length < 6000; i++) {
    const t = i * minor, isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
    ticks.push({ t, major: isMajor, label: isMajor ? rulerLabel(t, major) : '' });
  }
  return ticks;
}
export function rulerLabel(t, major) {
  if (major < 1) return timecode(t).replace(/^00:/, '');
  const m = Math.floor(t / 60), s = Math.round(t - m * 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

// Snapping: the nearest target within `px` pixels at zoom z, or the time unchanged.
export function snapTargets(list, { playhead, inPoint, outPoint, marks = [] } = {}) {
  const out = new Set([0]);
  for (const c of list) { out.add(c.start); out.add(c.end); }
  for (const t of [playhead, inPoint, outPoint]) if (Number.isFinite(t)) out.add(t);
  for (const m of marks) out.add(m.time);
  return [...out].sort((a, b) => a - b);
}
export function snap(t, targets, z, px = 8) {
  let best = null;
  for (const target of targets) {
    const d = Math.abs(target - t) * z;
    if (d <= px && (best === null || d < Math.abs(best - t) * z)) best = target;
  }
  return best === null ? { t, snapped: false } : { t: best, snapped: true };
}

// Trimming a beat that lasts its bars: a length in seconds becomes half-bar steps from 0.5 to 8.
export function barsFor(seconds, bpm) {
  const bars = Math.round((Number(seconds) || 0) / (240 / (bpm || 120)) * 2) / 2;
  return clamp(bars, .5, 8);
}
// Where a dragged clip lands: before the first clip whose middle is after the pointer.
export function dropIndex(list, t, from) {
  let to = list.findIndex(c => t < (c.start + c.end) / 2);
  if (to < 0) to = list.length;
  return to > from ? to - 1 : to;
}

// J, K and L: each press of L doubles forward speed (up to 8x), J the same backwards, K stops.
export function shuttle(rate, key) {
  if (key === 'k') return 0;
  if (key === 'l') return rate <= 0 ? 1 : Math.min(rate * 2, 8);
  if (key === 'j') return rate >= 0 ? -1 : Math.max(rate * 2, -8);
  return rate;
}
// Playback inside the work area (I to O) when both are set, else the whole video.
export function playRange(total, inPoint, outPoint) {
  const a = Number.isFinite(inPoint) ? clamp(inPoint, 0, total) : 0, b = Number.isFinite(outPoint) ? clamp(outPoint, 0, total) : total;
  return b - a > 1 / FPS ? { start: a, end: b } : { start: 0, end: total };
}
export function advance(t, dt, rate, range, loop) {
  let next = t + dt * rate, stopped = false;
  if (rate > 0 && next >= range.end) { if (loop) next = range.start + (next - range.end) % Math.max(1e-6, range.end - range.start); else { next = range.end; stopped = true; } }
  if (rate < 0 && next <= range.start) { if (loop) next = range.end - (range.start - next) % Math.max(1e-6, range.end - range.start); else { next = range.start; stopped = true; } }
  return { t: next, stopped };
}

// The keyboard. Returns the action for a key event, or null. Fields and menus keep their own keys.
export const SHORTCUTS = [
  ['Space', 'Play or pause'],
  ['J / K / L', 'Play backwards, stop, play forwards (press again to go faster)'],
  ['Left / Right', 'One frame back or forward (Shift: 10 frames)'],
  ['Up / Down', 'Previous or next beat edge'],
  ['Home / End', 'Start or end of the video'],
  ['I / O', 'Set the start or end of the work area at the playhead'],
  ['Alt + X', 'Clear the work area'],
  ['Delete', 'Delete the selected keyframes, clip or beat (with Ripple on, later clips on its track move up)'],
  ['A', 'Add keyframes at the playhead to the selected clip (its animated properties, or all of them)'],
  ['[ / ]', 'Previous or next keyframe of the selected clip'],
  ['Ctrl + C / Ctrl + V', 'Copy the selected keyframes; paste them at the playhead on the selected clip'],
  ['Arrows on the preview', 'With the clip box focused: nudge the clip 1 pixel (Shift: 10)'],
  ['S', 'Split the selected clip at the playhead'],
  ['C', 'Comment mode: click the preview to pin a comment for Kairos'],
  ['Ctrl + D', 'Duplicate the selected beat'],
  ['Alt + Left / Right', 'Move the selected beat earlier or later'],
  ['Ctrl + Z', 'Undo'],
  ['Ctrl + Shift + Z or Ctrl + Y', 'Redo'],
  ['= / -', 'Zoom the timeline in or out'],
  ['\\', 'Fit the whole video in the timeline'],
  ['N', 'Snapping on or off'],
  ['G', 'Safe area guides on or off'],
  ['V', 'Preview or shot list'],
  ['?', 'Show these shortcuts'],
];
export function keyAction(e) {
  const mod = e.ctrlKey || e.metaKey, key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (mod && !e.altKey) {
    if (key === 'z') return e.shiftKey ? 'redo' : 'undo';
    if (key === 'y') return 'redo';
    if (key === 'd') return 'duplicate';
    if (key === 'c' && !e.shiftKey) return 'copy-keys';
    if (key === 'v' && !e.shiftKey) return 'paste-keys';
    return null;
  }
  if (e.altKey) {
    if (key === 'ArrowLeft') return 'move-earlier';
    if (key === 'ArrowRight') return 'move-later';
    if (key === 'x') return 'clear-work-area';
    return null;
  }
  switch (key) {
    case ' ': return 'play';
    case 'j': case 'k': case 'l': return 'shuttle-' + key;
    case 'ArrowLeft': return e.shiftKey ? 'back-10' : 'back-1';
    case 'ArrowRight': return e.shiftKey ? 'forward-10' : 'forward-1';
    case 'ArrowUp': return 'previous-edge';
    case 'ArrowDown': return 'next-edge';
    case 'Home': return 'start';
    case 'End': return 'end';
    case 's': return 'split';
    // Keyframes (step 5): A adds them at the playhead. K stays the shuttle's stop, as in other editors' J/K/L.
    case 'a': return 'keyframe';
    case '[': return 'previous-key';
    case ']': return 'next-key';
    case 'c': return 'comment';
    case 'Escape': return 'escape';
    case 'i': return 'mark-in';
    case 'o': return 'mark-out';
    case 'Delete': case 'Backspace': return 'delete';
    case '=': case '+': return 'zoom-in';
    case '-': case '_': return 'zoom-out';
    case '\\': return 'zoom-fit';
    case 'n': return 'snap';
    case 'g': return 'guides';
    case 'v': return 'shot-list';
    case '?': return 'shortcuts';
    default: return null;
  }
}
// Keys typed into a field, a menu or a dialog are not shortcuts.
export function isTyping(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toLowerCase();
  if (target.isContentEditable || tag === 'textarea' || tag === 'select') return true;
  if (tag === 'input') return !['checkbox', 'radio', 'button', 'range'].includes(String(target.type || '').toLowerCase());
  return false;
}
// A focused slider keeps its own keys (arrows, Home, End, Page Up and Down move it); other shortcuts still work there.
const SLIDER_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'];
export function sliderKey(event) {
  const t = event?.target;
  return !!t && String(t.tagName || '').toLowerCase() === 'input' && String(t.type || '').toLowerCase() === 'range' && SLIDER_KEYS.includes(event.key) && !event.altKey;
}
export function edgeTime(list, t, direction) {
  const edges = [...new Set([0, ...list.map(c => c.end)])].sort((a, b) => a - b), eps = .5 / FPS;
  return direction < 0 ? [...edges].reverse().find(e => e < t - eps) ?? 0 : edges.find(e => e > t + eps) ?? edges.at(-1);
}

// The panes: sizes in pixels, remembered per person on this device.
export const PANES = { left: [180, 520, 248], right: [260, 620, 340], timeline: [150, 520, 236] };
export function clampPanes(raw = {}, viewport = { width: 1440, height: 900 }) {
  const out = {};
  for (const [name, [lo, hi, start]] of Object.entries(PANES)) out[name] = Math.round(clamp(Number.isFinite(raw[name]) ? raw[name] : start, lo, hi));
  // The preview keeps at least 320 px across and 200 px down.
  const spare = viewport.width - 320 - 12;
  if (out.left + out.right > spare) { const scale = Math.max(0, spare) / (out.left + out.right); out.left = Math.max(PANES.left[0], Math.round(out.left * scale)); out.right = Math.max(PANES.right[0], Math.round(out.right * scale)); }
  out.timeline = Math.min(out.timeline, Math.max(PANES.timeline[0], viewport.height - 260));
  for (const key of ['leftTab', 'rightTab']) if (typeof raw[key] === 'string' && /^[a-z]{2,12}$/.test(raw[key])) out[key] = raw[key];
  for (const key of ['guides', 'snap']) out[key] = typeof raw[key] === 'boolean' ? raw[key] : true;
  out.ripple = raw.ripple === true;   // ripple delete for track clips: off until the person turns it on
  return out;
}
export const panesKey = username => 'kairos:studio-editor:v1:' + String(username || 'local');

// The narration lane: peak levels from the server (0..255 at `rate` a second, from the line's start), placed on the
// beat. Without them (not narrated yet) the measured caption parts show as speech spans.
export function speechSpans(p, list = clips(p)) {
  const out = [];
  p.beats.forEach((b, i) => {
    for (const part of b.spoken?.parts || []) if (Array.isArray(part)) out.push({ beat: b.id, start: list[i].start + part[0], end: list[i].start + part[1] });
  });
  return out;
}
// The music bed's level over time, as the mix makes it: the bed sits under the voice and ducks while a line plays
// (core/video_audio.py: 12 dB more, opening 120 ms early, releasing over 400 ms). Returns 0..1 at `t`.
export function musicLevel(t, spans, volume = .7) {
  let duck = 0;
  for (const s of spans) {
    if (t >= s.start - .12 && t <= s.end) duck = Math.max(duck, t < s.start ? (t - (s.start - .12)) / .12 : 1);
    else if (t > s.end && t < s.end + .4) duck = Math.max(duck, 1 - (t - s.end) / .4);
  }
  const level = clamp(Number(volume) || 0, 0, 1);
  return level * (1 - duck * .75);   // -12 dB is about a quarter of the amplitude
}

// -- Tracks and clips (Content Studio Editor build spec, step 3; core/video_tracks.py checks the same rules) ------------
// Overlay tracks hold text, image and shape clips drawn over the beats (the last track on top, captions above all);
// audio tracks hold sound clips. A clip starts at `start` on the timeline and plays its own time from `in` to `out`.
export const TRACK_KINDS = ['overlay', 'audio'];
export const CLIP_KINDS = { overlay: ['text', 'image', 'shape', 'video'], audio: ['sound'] };
export const CLIP_COLORS = ['text', 'dim', 'accent', 'accent-2', 'bg', 'surface', 'white', 'black'];
export const CLIP_SHAPES = ['rect', 'ellipse', 'line', 'arrow'];
// What the new editor's "More timeline tools" menu offers (tabs/studio/view.js): the work area, the tracks and the
// shortcuts list, each also a key or a control of the old tool bar. A track's own row opens trackMenu.
export function timelineMenu({ inPoint, outPoint, total = 0, tracks = [], showTracks = true } = {}) {
  const has = Number.isFinite(inPoint) || Number.isFinite(outPoint), full = tracks.length >= MAX_TRACKS;
  return [
    { heading: has ? `Work area ${timecode(Number.isFinite(inPoint) ? inPoint : 0)} to ${timecode(Number.isFinite(outPoint) ? outPoint : total)}` : 'Work area' },
    { value: 'mark-in', name: 'Start it at the playhead (I)' }, { value: 'mark-out', name: 'End it at the playhead (O)' },
    { value: 'clear-work-area', name: 'Clear it (Alt + X)', disabled: !has },
    ...(showTracks ? [{ heading: 'Tracks' },
      { value: 'add-overlay', name: 'Add an overlay track', note: full ? `A video holds at most ${MAX_TRACKS} tracks` : 'Text, images and shapes', disabled: full },
      { value: 'add-audio', name: 'Add a sound track', disabled: full },
      ...tracks.map(t => ({ value: 'track', track: t.id, name: t.name, note: trackState(t) || (t.kind === 'audio' ? 'Mute, lock, rename or remove' : 'Hide, lock, rename or remove') }))] : []),
    { heading: 'Help' }, { value: 'shortcuts', name: 'Keyboard shortcuts (?)' }];
}
const trackState = t => [t.hidden && (t.kind === 'audio' ? 'Muted' : 'Hidden'), t.locked && 'Locked'].filter(Boolean).join(', ');
export function trackMenu(track) {
  const audio = track.kind === 'audio';
  return [{ heading: track.name }, { value: 'hidden', name: track.hidden ? (audio ? 'Unmute' : 'Show') : (audio ? 'Mute' : 'Hide') },
    { value: 'locked', name: track.locked ? 'Unlock' : 'Lock' }, { value: 'rename', name: 'Rename', disabled: !!track.locked },
    { value: 'remove', name: 'Remove', disabled: !!track.locked }];
}

export const MAX_TRACKS = 8, MAX_TRACK_CLIPS = 60, MAX_CLIPS = 200;
const FRAME = 1 / FPS;
const r4 = v => Math.round(v * 10000) / 10000;
export const clipLength = c => c.out - c.in;
export const clipEnd = c => c.start + clipLength(c);
export const tracksOf = p => Array.isArray(p.tracks) ? p.tracks : [];
export function findClip(p, id) {
  for (const track of tracksOf(p)) { const index = track.clips.findIndex(c => c.id === id); if (index >= 0) return { track, clip: track.clips[index], index }; }
  return null;
}
// Ids are unique across beats, tracks and clips (the server refuses a clip id a beat has).
export function uniqueId(p, base) {
  const taken = new Set([...p.beats.map(b => b.id), ...tracksOf(p).flatMap(t => [t.id, ...t.clips.map(c => c.id)])]);
  let n = 1; while (taken.has(`${base}${n}`)) n++;
  return `${base}${n}`;
}
export const sortClips = track => { track.clips.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1)); return track; };
// Does a clip of this length fit at `start` on the track without overlapping another clip (except `ignore`)?
export function fits(track, start, length, ignore = null) {
  if (start < -1e-6) return false;
  return track.clips.every(c => c.id === ignore || start + length <= c.start + 1e-6 || start >= clipEnd(c) - 1e-6);
}
// The first free start at or after `at` on a track for a clip of `length` (moving past any clip in the way).
export function freeStart(track, at, length, ignore = null) {
  let start = Math.max(0, at);
  for (let guard = 0; guard < 200 && !fits(track, start, length, ignore); guard++) {
    const blocker = track.clips.filter(c => c.id !== ignore && start < clipEnd(c) - 1e-6 && start + length > c.start + 1e-6).sort((a, b) => clipEnd(a) - clipEnd(b))[0];
    if (!blocker) break;
    start = clipEnd(blocker);
  }
  return r4(start);
}
// A new clip with the defaults the inspector shows. `at` is the playhead; text and shapes last 3 s, a sound its length.
export function newClip(p, kind, at, extra = {}) {
  const id = uniqueId(p, 'k'), base = { id, kind, start: r4(Math.max(0, at)), in: 0, out: 3, fade_in: 0, fade_out: 0 };
  if (kind === 'text') return { ...base, opacity: 1, fade_in: .3, fade_out: .3, text: 'Your text', box: { x: .1, y: .08, w: .8, h: .16 }, role: 'title', style: 'card', color: 'text', align: 'center', ...extra };
  if (kind === 'image') return { ...base, opacity: 1, image: '', box: { x: .62, y: .08, w: .3, h: .3 }, fit: 'contain', ...extra };
  if (kind === 'shape') return { ...base, opacity: 1, shape: 'rect', box: { x: .1, y: .7, w: .3, h: .06 }, color: 'accent', fill: true, stroke: .006, ...extra };
  return { ...base, volume: .8, audio: '', ...extra };
}
// Cut a clip at timeline time `at`: the clip keeps the part before; returns the part after (a fade in stays with the
// first part, a fade out with the second), or null when `at` is not at least a frame inside it.
export function splitClip(clip, at, newId) {
  if (!(at >= clip.start + FRAME - 1e-6 && at <= clipEnd(clip) - FRAME + 1e-6)) return null;
  const cut = r4(clip.in + at - clip.start);
  const second = { ...structuredClone(clip), id: newId, start: r4(at), in: cut, fade_in: 0 };
  clip.out = cut; clip.fade_out = 0; clip.fade_in = Math.min(clip.fade_in, clipLength(clip));
  second.fade_out = Math.min(second.fade_out, clipLength(second));
  return second;
}
// Drag an edge to timeline time t. The left edge moves the clip's start and its `in` together (in stays >= 0); the
// right edge moves `out`. A clip keeps at least one frame, a sound stays inside its file (`limit` seconds), and the
// edge stops at the next clip on its track.
export function trimClip(clip, edge, t, { track = null, limit = Infinity } = {}) {
  const out = { start: clip.start, in: clip.in, out: clip.out };
  const others = track ? track.clips.filter(c => c.id !== clip.id) : [];
  if (edge === 'left') {
    const floor = Math.max(clip.start - clip.in, ...others.filter(c => clipEnd(c) <= clip.start + 1e-6).map(clipEnd), 0);
    const start = clamp(t, floor, clipEnd(clip) - FRAME), delta = start - clip.start;
    out.start = r4(start); out.in = r4(clip.in + delta);
  } else {
    const ceiling = Math.min(clip.start + (limit - clip.in), ...others.filter(c => c.start >= clipEnd(clip) - 1e-6).map(c => c.start));
    out.out = r4(clip.in + clamp(t, clip.start + FRAME, ceiling) - clip.start);
  }
  out.fade_in = Math.min(clip.fade_in || 0, out.out - out.in); out.fade_out = Math.min(clip.fade_out || 0, out.out - out.in - out.fade_in);
  return out;
}
// Remove a clip; with ripple, later clips on the same track move left by its length (closing the gap).
export function removeClip(track, id, ripple = false) {
  const at = track.clips.findIndex(c => c.id === id);
  if (at < 0) return track;
  const [gone] = track.clips.splice(at, 1);
  if (ripple) for (const c of track.clips) if (c.start >= gone.start - 1e-6) c.start = r4(Math.max(0, c.start - clipLength(gone)));
  return track;
}
// Where a clip is on screen in plain words, for the timeline and for screen readers.
export function clipLabel(c, sounds = {}, media = {}) {
  if (c.kind === 'text') return c.text || 'Text';
  if (c.kind === 'image') return c.image ? `Image ${c.image.slice(7, 15)}` : 'Image (choose one)';
  if (c.kind === 'video') return media[c.video]?.title || (c.video ? `Video ${c.video.slice(6, 14)}` : 'Video (choose one)');
  if (c.kind === 'shape') return `${c.color || 'accent'} ${c.shape || 'rect'}`;
  return sounds[c.audio]?.title || (c.audio ? `Sound ${c.audio.slice(7, 15)}` : 'Sound (choose one)');
}
// Snapping targets for clips: beat edges, every other clip's edges, the playhead, the work area and chapters.
export function clipSnapTargets(p, list, extra = {}, ignore = null) {
  const out = new Set(snapTargets(list, extra));
  for (const t of tracksOf(p)) for (const c of t.clips) if (c.id !== ignore) { out.add(c.start); out.add(clipEnd(c)); }
  return [...out].sort((a, b) => a - b);
}
// Comment pins show on the preview near their time.
export const pinVisible = (pin, t, near = 1.5) => Math.abs(pin.t - t) <= near;

// -- Keyframes and the canvas (Content Studio Editor build spec, step 5; core/video_tracks.py checks the same rules) -----
// A clip's keys are per property, in the clip's own time (the clock of `in` and `out`): own = in + (t - start).
export const KEY_NAMES = { x: 'Left', y: 'Top', scale: 'Size', rotation: 'Turn', opacity: 'Opacity' };
export const EASE_NAMES = { linear: 'Linear', in: 'Ease in', out: 'Ease out', 'in-out': 'Ease in and out', back: 'Overshoot', hold: 'Hold' };
const KEY_EPS = 1 / 120;
export const ownTime = (clip, t) => r4((clip.in || 0) + t - clip.start);
export const timelineTime = (clip, own) => r4(clip.start + own - (clip.in || 0));
export const animatedProps = clip => KEY_PROPS.filter(prop => clip.keys?.[prop]?.length);
const plain = (clip, prop) => prop === 'x' ? clip.box.x : prop === 'y' ? clip.box.y : prop === 'scale' ? (clip.scale ?? 1) : prop === 'rotation' ? (clip.rotation ?? 0) : (clip.opacity ?? 1);
// Every keyable value of a visual clip at timeline time t, as the engine draws it.
// What the player is told of the video files (core/video_media.py player_media gives the render page the same), by hash.
export function playerMedia(media) {
  return Object.fromEntries(Object.entries(media).map(([name, info]) => [name.slice(6), Object.fromEntries(['frames', 'width', 'height', 'fps'].filter(k => k in info).map(k => [k, info[k]]))]));
}
export function clipValues(clip, t) {
  const own = ownTime(clip, t), out = {};
  for (const prop of KEY_PROPS) {
    const keys = clip.keys?.[prop];
    out[prop] = keys?.length ? valueAt([...keys].sort((a, b) => a.t - b.t).map(k => ({ ...k, ease: k.ease || 'linear' })), own) : plain(clip, prop);
  }
  return out;
}
const fit = (prop, v) => { const [lo, hi] = KEY_RANGES[prop]; return Math.round(clamp(v, lo, hi) * 10000) / 10000; };
// Set (or replace) one key at timeline time t; an existing key there keeps its ease unless one is given.
export function setKey(clip, prop, t, value, ease) {
  const own = ownTime(clip, t), keys = (clip.keys ||= {})[prop] ||= [];
  const at = keys.findIndex(k => Math.abs(k.t - own) < KEY_EPS);
  const key = { t: own, v: fit(prop, value), ease: ease || (at >= 0 ? keys[at].ease : 'linear') || 'linear' };
  if (at >= 0) keys[at] = key; else keys.push(key);
  keys.sort((a, b) => a.t - b.t);
  return key;
}
// Keys for every animated property (or all of them when none is) at t, holding the values the clip shows there.
export function keyAll(clip, t) {
  const values = clipValues(clip, t), props = animatedProps(clip).length ? animatedProps(clip) : KEY_PROPS;
  for (const prop of props) setKey(clip, prop, t, values[prop]);
  return props;
}
function tidy(clip) {
  for (const prop of KEY_PROPS) if (clip.keys && !clip.keys[prop]?.length) delete clip.keys[prop];
  if (clip.keys && !Object.keys(clip.keys).length) delete clip.keys;
  return clip;
}
// Remove the keys at these own times (every property's, or `props`). Returns how many went.
export function removeKeys(clip, owns, props = KEY_PROPS) {
  let gone = 0;
  for (const prop of props) {
    const keys = clip.keys?.[prop];
    if (!keys) continue;
    const kept = keys.filter(k => !owns.some(o => Math.abs(k.t - o) < KEY_EPS));
    gone += keys.length - kept.length; clip.keys[prop] = kept;
  }
  tidy(clip);
  return gone;
}
// Turn a property's animation off: its value at t becomes the plain value and its keys go.
export function unanimate(clip, prop, t) {
  const v = clipValues(clip, t)[prop];
  if (clip.keys) delete clip.keys[prop];
  setPlain(clip, prop, v);
  return tidy(clip);
}
export function setPlain(clip, prop, v) {
  if (prop === 'x' || prop === 'y') {
    const size = prop === 'x' ? clip.box.w : clip.box.h;
    clip.box = { ...clip.box, [prop]: Math.round(clamp(v, 0, 1 - size) * 10000) / 10000 };
  } else if (prop === 'scale') { if (fit('scale', v) === 1) delete clip.scale; else clip.scale = fit('scale', v); }
  else if (prop === 'rotation') { if (fit('rotation', v) === 0) delete clip.rotation; else clip.rotation = fit('rotation', v); }
  else clip.opacity = fit('opacity', v);
}
// A change made on the canvas or in a field: an animated property gets a key at the playhead (auto-record stays off
// for the rest); a plain one changes its plain value.
export function applyValues(clip, t, values) {
  for (const [prop, v] of Object.entries(values)) {
    if (!KEY_PROPS.includes(prop) || !Number.isFinite(v)) continue;
    if (clip.keys?.[prop]?.length) setKey(clip, prop, t, v); else setPlain(clip, prop, v);
  }
  return clip;
}
// The distinct key times of a clip (own time) with the properties keyed at each, sorted.
export function keyMoments(clip) {
  const out = new Map();
  for (const prop of KEY_PROPS) for (const k of clip.keys?.[prop] || []) {
    const near = [...out.keys()].find(o => Math.abs(o - k.t) < KEY_EPS);
    const at = near ?? k.t;
    if (!out.has(at)) out.set(at, []);
    out.get(at).push(prop);
  }
  return [...out.entries()].sort((a, b) => a[0] - b[0]).map(([own, props]) => ({ own, t: timelineTime(clip, own), props }));
}
// Move every key at own time `from` to own time `to` (a key already at `to` on the same property is replaced).
export function moveKeys(clip, from, to) {
  to = r4(Math.max(0, to));
  for (const prop of KEY_PROPS) {
    const keys = clip.keys?.[prop];
    const key = keys?.find(k => Math.abs(k.t - from) < KEY_EPS);
    if (!key) continue;
    clip.keys[prop] = keys.filter(k => k === key || Math.abs(k.t - to) >= KEY_EPS);
    key.t = to;
    clip.keys[prop].sort((a, b) => a.t - b.t);
  }
  return clip;
}
// Copy the keys at these own times; paste them with their spacing kept, the first at timeline time t.
export function copyKeys(clip, owns) {
  const base = Math.min(...owns), keys = {};
  for (const prop of KEY_PROPS) {
    const picked = (clip.keys?.[prop] || []).filter(k => owns.some(o => Math.abs(k.t - o) < KEY_EPS));
    if (picked.length) keys[prop] = picked.map(k => ({ dt: r4(k.t - base), v: k.v, ease: k.ease || 'linear' }));
  }
  return Object.keys(keys).length ? { keys } : null;
}
export function pasteKeys(clip, clipboard, t) {
  const own = ownTime(clip, t), pasted = new Set();
  for (const [prop, list] of Object.entries(clipboard?.keys || {})) {
    if (!KEY_PROPS.includes(prop)) continue;
    for (const k of list) { setKey(clip, prop, timelineTime(clip, own + k.dt), k.v, k.ease); pasted.add(r4(own + k.dt)); }
  }
  return [...pasted].sort((a, b) => a - b);
}
// The previous or next key moment of a clip from timeline time t, inside the clip, or null.
export function nextKeyTime(clip, t, direction) {
  const times = keyMoments(clip).map(m => m.t).filter(x => x >= clip.start - 1e-6 && x <= clipEnd(clip) + 1e-6);
  return direction < 0 ? [...times].reverse().find(x => x < t - 1e-4) ?? null : times.find(x => x > t + 1e-4) ?? null;
}

// Snapping a box (shares of the frame) while it moves on the canvas: its left edge, centre and right edge to the
// vertical lines, its top, middle and bottom to the horizontal ones, within `reach` (a share). Returns the snapped x
// and y and the lines it snapped to, for the guides.
export function canvasLines(safe) {
  const xs = [0, .5, 1], ys = [0, .5, 1];
  if (safe) { xs.push(safe.x, safe.x + safe.w); ys.push(safe.y, safe.y + safe.h); }
  return { xs, ys };
}
export function snapMove(box, lines, reachX, reachY) {
  const pick = (start, size, targets, reach) => {
    let best = null;
    for (const [offset, edge] of [[0, 'start'], [size / 2, 'centre'], [size, 'end']]) for (const line of targets) {
      const d = Math.abs(start + offset - line);
      if (d <= reach && (!best || d < best.d)) best = { d, value: line - offset, line, edge };
    }
    return best;
  };
  const sx = pick(box.x, box.w, lines.xs, reachX), sy = pick(box.y, box.h, lines.ys, reachY);
  return { x: sx ? sx.value : box.x, y: sy ? sy.value : box.y, guides: { x: sx?.line ?? null, y: sy?.line ?? null } };
}
// A nudge on the canvas: `dx` and `dy` in frame pixels.
export function nudge(values, dx, dy, w, h) {
  return { x: values.x + dx / w, y: values.y + dy / h };
}
// The angle (degrees) of a point around a centre, for the rotate handle; with `step` it rounds to that many degrees.
export function angleOf(cx, cy, px, py, step = 0) {
  const a = Math.atan2(py - cy, px - cx) * 180 / Math.PI + 90;
  return step ? Math.round(a / step) * step : a;
}
// Video clips (step 7): a clip from an uploaded file starts at the playhead, as long as the file (at most 30 s).
export function videoClip(p, at, media, info) {
  return { id: uniqueId(p, 'k'), kind: 'video', start: r4(Math.max(0, at)), in: 0, out: r4(Math.min(info?.seconds || 3, 30)), fade_in: 0, fade_out: 0,
    opacity: 1, video: media, box: { x: .55, y: .1, w: .4, h: .4 }, fit: 'cover' };
}

// -- 2.4.0 audit gaps (Studio editor): the plain logic behind the scope pick, the shared clock, the job drawer, the sound
// clip's extras, the delivery status labels and the model switch note. studioGaps.js draws them; every one is shown only
// when its host feature is on (GET /api/tab-studio/features).

// Row 29: what an Ask may touch. The words are the pick's; `scope` is what POST agent/ask takes (null: as before).
export const SCOPES = [['shot', 'This shot'], ['range', 'Selected range'], ['film', 'Whole film']];
export function scopeChoices({ hasRange = false, hasShot = true } = {}) {
  return SCOPES.map(([id, name]) => ({ id, name, disabled: id === 'range' ? !hasRange : id === 'shot' ? !hasShot : false,
    why: id === 'range' && !hasRange ? 'Set In and Out on the timeline first' : id === 'shot' && !hasShot ? 'Choose a shot first' : '' }));
}
// The pick that holds now: a pick that cannot be used falls back to the first that can.
export function scopeNow(pick, options) {
  const ok = options.filter(o => !o.disabled).map(o => o.id);
  return ok.includes(pick) ? pick : ok.includes('shot') ? 'shot' : ok[0] || 'film';
}
export function scopeWords(id) { return SCOPES.find(s => s[0] === id)?.[1] || 'Whole film'; }
// Row 15: the id an Ask takes before it answers, so Cancel can name it (core/video_agent.py: r and ten hex digits).
export function newRunId(random = Math.random) { let out = 'r'; for (let i = 0; i < 10; i++) out += Math.floor(random() * 16).toString(16); return out; }

// Row 31: one clock (GET /api/videos/{id}/clock). Frames are half-open: a shot owns [first_frame, end_frame).
export function frameOfTime(clock, t) {
  if (!clock?.frames) return 0;
  return Math.max(0, Math.min(clock.frames - 1, Math.floor(Math.max(0, t) * clock.fps + 1e-7)));
}
export function shotAtFrame(clock, frame) { return (clock?.beats || []).findIndex(b => frame >= b.first_frame && frame < b.end_frame); }
export function shotRangeWords(beat) { return beat ? `Frames ${beat.first_frame} to ${beat.end_frame - 1} (${beat.frames} ${beat.frames === 1 ? 'frame' : 'frames'})` : ''; }
// The transport's second line: the frame under the playhead and the shot that owns it.
export function cursorWords(clock, t, index) {
  if (!clock?.frames) return '';
  const frame = frameOfTime(clock, t), owner = shotAtFrame(clock, frame);
  return `Frame ${frame}${owner >= 0 ? `, shot ${owner + 1}` : ''}${owner >= 0 && index >= 0 && owner !== index ? ` (shot ${index + 1} chosen)` : ''}`;
}
// A reorder that keeps every id and every selection: the chosen shot stays chosen (by id) and the playhead stays on the
// same moment of the same shot, wherever that shot goes.
export function reorderShots(p, from, to, selectedId, time = 0) {
  const n = p.beats.length;
  if (from === to || from < 0 || to < 0 || from >= n || to >= n) return { beats: p.beats.slice(), selected: Math.max(0, p.beats.findIndex(b => b.id === selectedId)), time };
  const before = clips(p), at = before.find(c => time >= c.start && time < c.end) || before[before.length - 1], offset = at ? time - at.start : 0;
  const beats = p.beats.slice(), [moved] = beats.splice(from, 1); beats.splice(to, 0, moved);
  const after = clips({ ...p, beats }), target = at && after.find(c => c.id === at.id);
  return { beats, selected: Math.max(0, beats.findIndex(b => b.id === selectedId)), time: target ? Math.round((target.start + Math.min(offset, target.end - target.start - 1 / FPS)) * 1000) / 1000 : time };
}
// Row 31: the loupe over a trimmed edge: the edge's time and frame, the new length and how much it changed.
export function loupeWords({ edge, time, start, length, was }, fps = FPS) {
  const frame = Math.round(time * fps), delta = Math.round((length - was) * fps);
  return { frame, line: `${edge === 'left' ? 'Start' : 'End'} at frame ${frame}`, length: `${length.toFixed(2)} s`,
    change: delta === 0 ? 'No change' : `${delta > 0 ? '+' : '-'}${Math.abs(delta)} ${Math.abs(delta) === 1 ? 'frame' : 'frames'}` };
}

// A time as the frames and the clock lines show it: "00:01.50" (frame accurate), and the short "1:05".
export function frameWords(t) { return Number.isFinite(t) ? timecode(t) : ''; }
export function shortClock(s) { const n = Math.max(0, Math.round(Number(s) || 0)); return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`; }

// Row 41: the one label a person reads first on a finished file, and its tone.
export const STATUS_LABELS = ['Ready to preview', 'Master checked', 'Review incomplete', 'Posting blocked'];
export function statusTone(label) { return label === 'Posting blocked' ? 'problem' : label === 'Review incomplete' ? 'note' : label === 'Master checked' ? 'ok' : 'quiet'; }
export function statusLine(report) {
  if (!report?.status_label) return null;
  return { label: report.status_label, tone: statusTone(report.status_label), reasons: (report.status_reasons || []).filter(r => typeof r === 'string') };
}

// The editor's list of renders (`list()` gives it), told by three kinds of answers that can overtake each other: a start, a stop
// and the poll every few seconds. An answer that was asked for before a stop or a start says what was, so it is not taken.
export const renderOver = job => ['ready', 'paused', 'interrupted', 'failed'].includes(job.status) || String(job.status).startsWith('failed:');
/** What the server says about the renders that are not over; `read(id)` asks for one. One it no longer knows (Kairos was
 *  restarted) was interrupted; one that could not be asked is left out, so it stays as it was. */
export const askJobs = async (jobs, read) => (await Promise.all(jobs.filter(j => !renderOver(j)).map(j =>
  read(j.id).catch(error => /^404:/.test(error.message) ? { ...j, status: 'interrupted' } : null)))).filter(Boolean);
export function jobBook(list) {
  const turns = new Map(), turn = id => turns.set(id, (turns.get(id) || 0) + 1), at = id => list().findIndex(j => j.id === id);
  return {
    now: () => new Map(turns),          // keep this when asking; take() needs it with the answer
    take(said, asOf) {                  // the poll's answer about one job: was anything new taken?
      const i = at(said.id);
      if (i < 0 || asOf.get(said.id) !== turns.get(said.id) || JSON.stringify(list()[i]) === JSON.stringify(said)) return false;
      list()[i] = said; return true;
    },
    started(job) { turn(job.id); const i = at(job.id); if (i < 0) list().push(job); else list()[i] = job; },
    async stop(id, ask) {
      turn(id);
      try { const said = await ask(), i = at(id); if (i >= 0 && !renderOver(list()[i])) list()[i] = { ...list()[i], ...said }; }
      finally { turn(id); }
    },
  };
}

// Row 42 and 43: the job drawer. A job's machine is the host's name; the ETA is a measured range or nothing.
const JOB_STATES = { queued: 'Waiting', preparing: 'Getting ready', planning: 'Planning', needs_input: 'Needs you', proposed: 'Needs you', applying: 'Applying', drawing: 'Drawing the shots', asking: 'Needs you', filming: 'Filming the shots',
  workprint: 'Making the workprint', checking: 'Checking', ready: 'Done', failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Stopped' };
export const JOB_LIVE = ['queued', 'preparing', 'planning', 'applying', 'drawing', 'asking', 'filming', 'workprint', 'checking'];
export const JOB_ENDED = ['ready', 'failed', 'cancelled', 'interrupted'];
export function elapsedWords(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}
export function etaWords(eta) {
  if (!eta || !Number.isFinite(eta.low) || !Number.isFinite(eta.high)) return 'No estimate yet';
  const w = s => s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`;
  return w(eta.low) === w(eta.high) ? `About ${w(eta.low)}` : `${w(eta.low)} to ${w(eta.high)}`;
}
// A film's drawn shots: which one a model is at, and beforehand how long all of them take (core/studio_jobs.py draw_time).
export const drawingWords = job => ['draw', 'film'].includes(job?.kind) && job.progress && JOB_LIVE.includes(job.state) ? `Shot ${job.progress.shot} of ${job.progress.of}` : '';
// What stands under the preview once drawing ended: shots nobody has written yet wait, others say why they could not be drawn.
export function undrawnWords(beats, answer) {
  const number = id => beats.findIndex(b => b.id === id) + 1, all = (answer.waits || []).map(number).filter(Boolean).sort((a, b) => a - b);
  const waits = all.filter(n => !waitsForFilm(beats[n - 1])), films = all.filter(n => waitsForFilm(beats[n - 1]));
  const named = (list, still = '') => list.length > 1 ? `Shots ${list.slice(0, -1).join(', ')} and ${list.at(-1)} ${still}wait` : `Shot ${list[0]} ${still}waits`;
  return [...(waits.length ? [`${named(waits, 'still ')} to be drawn. Ask Kairos for ${waits.length > 1 ? 'them' : 'it'}; a drawing that was stopped goes on with Retry under Render.`] : []),
    ...(films.length ? [`${named(films)} to be filmed by AI. Under Render you see how far that is; filming that was stopped goes on with Retry there.`] : []),
    ...Object.entries(answer.failed || {}).map(([id, why]) => `Shot ${number(id)} could not be drawn: ${why}`)].join(' ');
}
const minutesWords = time => etaWords(time).replace(/^(\d+) min to (\d+ min)$/, '$1 to $2').replace(/^About /, '');
export function drawTimeWords(time) {
  if (!time?.shots) return null;
  return { time: `About ${minutesWords(time)} for ${time.shots === 1 ? 'one shot' : `${time.shots} shots`}`,
    from: time.from ? `Measured on ${time.from} shots drawn here with this model` : 'Measured with Claude, not yet on this computer' };
}
export function jobRow(job, host = '') {
  const live = JOB_LIVE.includes(job.state), waiting = job.state === 'needs_input' || job.state === 'proposed';
  const kind = job.kind === 'create' ? 'Create' : job.kind === 'draw' ? 'Drawn shots' : job.kind === 'film' ? 'Filmed shots' : job.mode === 'master' ? 'Master' : job.mode === 'workprint' ? 'Workprint' : 'Render';
  return { id: job.id, title: `${kind}${job.aspect ? ' · ' + job.aspect : ''}`, state: JOB_STATES[job.state] || job.state, tone: job.state === 'failed' ? 'problem' : job.state === 'ready' ? 'ok' : live || waiting ? 'live' : 'quiet',
    machine: host ? `On ${host}` : '', elapsed: elapsedWords(job.elapsed), eta: !live ? '' : job.kind === 'draw' && job.eta ? `${minutesWords(job.eta)} left` : etaWords(job.eta),
    last: job.kind === 'film' && job.state === 'asking' ? 'Answer the question in the chat or in the Inbox.' : job.error?.message || job.error?.detail || (typeof job.error === 'string' && job.error) || drawingWords(job) || (job.last_verified ? `Last step done: ${JOB_STATES[job.last_verified] || job.last_verified}` : `Now: ${JOB_STATES[job.step] || job.step || JOB_STATES[job.state] || ''}`),
    cancel: live || waiting, retry: ['failed', 'cancelled', 'interrupted'].includes(job.state), live };
}
/** A filmed shot that got no answer and that Retry did not find either: {title, state, tone, lines, text, look, answers, undo}. Only the
 *  person's own press says what became of it (core/video_filmed.py `answer`); it sends nothing. */
export function filmAsk(row, asked) {
  const service = row.service || 'the service', undo = !!row.answer;
  const facts = [`${row.seconds} seconds${row.aspect ? `, ${row.aspect}` : ''}`, row.model, asked].filter(Boolean).join(' · ');
  const state = row.answer === 'went' ? ['Went through', 'quiet'] : row.answer === 'not' ? ['Not made', 'quiet'] : ['No answer', 'live'];
  const text = row.answer === 'went' ? `You said that it went through. ${row.looked === 'cannot' ? `The clip is in ${service}, not in this film.` : `Retry looks for it in ${service} and brings it in.`} It is not sent or paid for again.`
    : row.answer === 'not' ? 'You said that it didn’t go through. Retry asks for it again, with the price.'
      : `${row.looked === 'cannot' ? 'Kairos can’t look in the account it was sent with.' : `${service} doesn’t show it either.`} Did it go through?`;
  return { title: row.shot, state: state[0], tone: state[1], text, lines: [row.words, facts].filter(Boolean), look: !undo && row.url ? { label: `Look in ${service}`, url: row.url } : null,
    answers: undo ? [] : [{ went: false, label: 'It didn’t go through' }, { went: true, label: 'It went through' }], undo };
}
// A retry that spends a provider call says so before it is made; the server says it again after (costs_provider_call).
export function retryWords(job) { return job.kind === 'film' ? 'What is already paid for is brought in and not paid again. For shots that were never sent Kairos asks you first, with the price.' : job.kind === 'draw' ? 'The shots that are there stay. For the others Kairos asks the model again, so it uses your model connection once more.' : job.kind === 'create' && [null, undefined, 'queued', 'preparing', 'planning'].includes(job.last_verified) ? 'This asks the model again, so it uses your model connection once more.' : 'This renders again on this computer. No model is asked.'; }
// Row 43: the host's state for this video.
export function syncWords(sync, seen) {
  if (!sync) return null;
  const name = sync.host?.name || 'this computer', running = (sync.rendering || []).length;
  const behind = Number.isFinite(seen) ? seen !== sync.version : !!sync.behind;
  return { host: name, rendering: running ? `Rendering on ${name}` : '', behind, behindWords: behind ? `This copy is behind. ${name} has cut ${sync.version}.` : '' };
}

// Row 36: the sound clip's extras. A link is a fade anchored to a shot's edge (core/studio_audio_edit.py check_link).
export function linkBody(to, edge, fade, offset = 0) { return { to, edge, fade, ...(offset ? { offset: Math.round(offset * 100) / 100 } : {}) }; }
export function linkWords(link, shots) {
  if (!link) return 'Not linked';
  const i = shots.findIndex(b => b.id === link.to);
  return i < 0 ? 'Linked to a shot that is gone: the fade stays as it was' : `Fade ${link.fade} ${link.edge === 'start' ? 'from the start of' : 'at the end of'} shot ${i + 1}`;
}
export function snapWords(snap) {
  if (!snap) return '';
  return snap.snapped ? `Snapped to ${snap.to.kind === 'word' ? `the ${snap.to.edge} of a word` : 'a cut'} at ${snap.t.toFixed(2)} s` : 'No word or cut within a quarter second';
}
export function shortWords(state) {
  if (!state?.short) return '';
  return state.message;
}
export const SHORT_NAMES = { replace: 'Use a longer sound', shorten: 'End it early', silence: 'Leave silence', loop: 'Repeat on purpose' };

// Row 17: what a model switch sends and never sends.
export function switchWords(preview) {
  if (!preview) return null;
  return { title: `Switching to ${preview.connection || 'this model'}`, sends: preview.sends || [], never: preview.never_sends || [],
    dropped: (preview.resume?.dropped || []).map(n => `${n} from the other model is not reused`) };
}

// Camera checks (GET camera-checks: {joins:[{join, findings:[{severity}]}], major, noticeable, measured}) and the reviewer
// packet (GET reviewer-packet: covered and omitted are lists of {from, to}), one line each for the Render tab.
export function cameraWords(result) {
  const joins = result?.joins || [], bad = joins.filter(j => (j.findings || []).some(f => f.severity === 'major' || f.severity === 'noticeable'));
  const line = !joins.length ? 'One shot: no joins to check' : bad.length ? `${bad.length} of ${joins.length} ${joins.length === 1 ? 'join' : 'joins'} to look at` : `${joins.length} ${joins.length === 1 ? 'join' : 'joins'} checked`;
  return { count: joins.length, bad: bad.length, line: line + (result && result.measured === false && joins.length ? ' (from the numbers: no frames measured)' : '') };
}
const span = list => (list || []).reduce((sum, x) => sum + Math.max(0, (x.to ?? 0) - (x.from ?? 0)), 0);
export function packetWords(packet) {
  if (!packet) return '';
  const covered = span(packet.covered), omitted = span(packet.omitted);
  const bits = [covered ? `${Math.round(covered)} s shown to the reviewer` : 'Nothing shown to the reviewer', omitted ? `${Math.round(omitted)} s left out` : ''].filter(Boolean);
  return `${bits.join(', ')}. ${packet.inspected_all === false || packet.statement ? 'Not every frame was inspected.' : ''}`.trim();
}
