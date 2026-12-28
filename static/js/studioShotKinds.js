// The shot plan's kinds and its two notices, as plain data (studioVideo.js and tabs/studio/view.js draw them): the Kind grid,
// which shots in a row look the same, and what a turn of Kairos changed. The same rule for "the same" as the plan check
// (core/video_smooth.py layout_of). A notice, never a rule: Keep puts it away. Pure. Test: scripts/test_studio_shot_kinds.cjs.
export const KINDS = [['screen', 'Screen'], ['title', 'Title'], ['statement', 'Statement'], ['list', 'List'], ['big-number', 'Number'], ['quote', 'Quote'], ['image', 'Image'],
  ['split', 'Split'], ['logo', 'Logo'], ['shot', 'Film'], ['stage', 'Stage'], ['world', 'World'], ['scene', 'Scene'], ['voxel', 'Blocks'], ['story', 'Story'], ['end', 'End']];
const NAMES = { ...Object.fromEntries(KINDS), drawn: 'Drawn by Kairos' };      // no one picks that kind: only a model can draw a shot
export const kindName = kind => NAMES[kind] || kind;
export const kindOf = beat => beat.kind !== 'drawn' || !beat.drawn?.filmed ? kindName(beat.kind) : beat.drawn.filmed.by ? 'Filmed by AI' : 'Waits to be filmed by AI';
export const kindIcon = kind => 'kind-' + (NAMES[kind] && kind !== 'drawn' ? kind : 'image');

export const IN_A_ROW = 3, ASK_MOST = 10;       // a request may name ten shots (core/video_scope.py)
const BUILT = ['scene', 'stage', 'voxel', 'story', 'shot', 'world'];
const LAYOUT_WORDS = { words: 'Words alone', split: 'Words beside a picture', screen: 'The same recording', 'big-number': 'A big figure', list: 'A list', image: 'One picture',
  logo: 'The logo', end: 'The end card' };
const steady = v => Array.isArray(v) ? v.map(steady) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, steady(v[k])])) : v ?? null;
export function layoutOf(beat) {
  const kind = beat.kind;
  if (['title', 'statement', 'quote'].includes(kind)) return 'words';
  if (kind === 'screen') return `screen ${beat.screen?.recording || beat.id}`;
  if (kind === 'drawn') return `drawn ${beat.drawn?.filmed?.clip || beat.drawn?.page || beat.id}`;
  if (!BUILT.includes(kind)) return kind;
  const scene = beat[kind] && typeof beat[kind] === 'object' && !Array.isArray(beat[kind]) ? beat[kind] : {};
  const places = ['place', 'set', 'setting', 'world', 'environment', 'time'].filter(k => scene[k]).map(k => String(scene[k]));
  return `${kind} ${JSON.stringify([places, ['shot', 'camera', 'shots'].map(k => steady(scene[k]))])}`;
}
// The first stretch of shots with one layout that nobody chose to keep: {from, to, count, key, ids} or null. `kept`: keys.
export function sameShots(beats, kept = []) {
  const layouts = (beats || []).map(layoutOf);
  for (let i = 0; i < layouts.length;) {
    let end = i + 1;
    while (end < layouts.length && layouts[end] === layouts[i]) end++;
    if (end - i >= IN_A_ROW) {
      const ids = beats.slice(i, end).map(b => b.id), key = `${beats[i].kind}:${ids.join(',')}`;
      if (!kept.includes(key)) return { from: i, to: end - 1, count: end - i, key, ids };
    }
    i = end;
  }
  return null;
}
const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
export const numberWord = n => NUMBERS[n] || String(n);
const capital = s => s.replace(/^./, c => c.toUpperCase()), pad = n => String(n).padStart(2, '0');
// `portrait`: the format on show, where a split shot stands its words under its picture.
export function sameWords(same, beats, portrait = false) {
  const kind = beats[same.from].kind, layout = ['title', 'statement', 'quote'].includes(kind) ? 'words' : kind;
  const look = layout === 'split' ? (portrait ? 'Picture above, words below' : 'Words left, picture right') : LAYOUT_WORDS[layout] || 'The same place and framing';
  return { title: `Shots ${pad(same.from + 1)} to ${pad(same.to + 1)} look the same`, line: `${look}, ${numberWord(same.count)} times.` };
}
// What the button asks: the choice stays with Kairos and with what each shot says, not with a list of ours.
export function varyRequest(same, beats) {
  const w = sameWords(same, beats);
  return `${w.title}: ${w.line.replace(/\.$/, '').replace(/^./, c => c.toLowerCase())}. Change some of them so that they no longer look alike. Decide from what each shot has to say how it is best shown. `
    + 'Keep their order, what they claim and their narration.';
}

// What a turn changed, shot by shot: `before` is kindsBefore() of the plan as it was.
export const planBefore = beats => new Map((beats || []).map(b => [b.id, { kind: b.kind, text: JSON.stringify(steady({ ...b, spoken: null })) }]));
export function changedShots(before, beats) {
  const out = new Map();
  for (const b of beats || []) {
    const was = before.get(b.id), now = JSON.stringify(steady({ ...b, spoken: null }));
    if (!was) out.set(b.id, { from: null, to: b.kind }); else if (was.text !== now) out.set(b.id, { from: was.kind, to: b.kind });
  }
  return out;
}
export const changedWords = n => `${capital(numberWord(n))} ${n === 1 ? 'shot' : 'shots'} changed`;
export const changeWords = c => c.from && c.from !== c.to ? `${kindName(c.from)} → ${kindName(c.to)}` : '';
