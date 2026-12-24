// The Cinematic film pack's shot beat in the inspector (Studio Film and Video Upgrade plan, step S3): how long the shot
// runs, its environment and subject, the light, the camera path as two to four keys (where the camera stands, what it
// looks at, the lens, the f-stop, the focus distance and the ease to the next key), the air, the grade and how the shot
// hands to the next one. It writes exactly what core/video_store.py _shot checks, so field errors land on the field.
// The choices and limits are the player's own (static/motion/film.js); film3d.js draws the shot and is not touched here.
// Whatever a shot leaves out takes its environment's default, so the form stores a part only once it is edited.
import { el } from './api.js';
import { ENVIRONMENTS, SUBJECTS, LIGHTING, INTO, CAMERA_EASES, TONES, ATMOSPHERE, LIMITS, DEFAULTS } from '../motion/film.js';
import { rangeField, options, errorSlot } from './studioStageForm.js';

export const NEW_SHOT = { seconds: 4, environment: 'mist', lighting: 'natural', into_next: 'dissolve' };
const ENVIRONMENT_NAMES = { mist: 'Mist', mountains: 'Snowy mountains', clouds: 'Rain clouds', galaxy: 'Spiral galaxy', eye: 'Macro eye', river: 'Twilight river', void: 'Black (for a wordmark)' };
const SUBJECT_NAMES = { none: 'None', hand: 'Reaching hand', ruler: 'Ruler' };
const INTO_NAMES = { cut: 'Cut', dissolve: 'Dissolve', match: 'Match cut (subjects line up)', particles: 'Particle dissolve', zoomblur: 'Zoom blur', 'fade-black': 'Fade through black' };
const EASE_NAMES = { linear: 'Even', in: 'Starts slow', out: 'Ends slow', inout: 'Slow at both ends' };
const AIR_NAMES = { mist: 'Ground mist', fog: 'Fog', rain: 'Rain', snow: 'Snow', dust: 'Dust in the light' };
const percent = v => `${Math.round(v * 100)}%`;
const round = (v, places = 4) => Math.round(v * 10 ** places) / 10 ** places;

// helpers: field(label, control, path, hint), select(label, values, value, onChange), change(mutate, group), redraw()
export function shotForm({ beat, path, helpers }) {
  const { field, select, change, redraw } = helpers;
  const shot = beat.shot || {}, where = path + '.shot';
  const environment = ENVIRONMENTS.includes(shot.environment) ? shot.environment : 'mist', D = DEFAULTS[environment];
  const set = (mutate, group) => change(p => { const b = p.beats.find(x => x.id === beat.id); b.shot ||= structuredClone(NEW_SHOT); mutate(b.shot); }, group);
  const range = (...args) => rangeField(field, ...args);
  const number = (label, value, min, max, step, write, at, hint) => {
    const input = el('input', { type: 'number', min, max, step, value, 'aria-label': label });
    input.value = String(value);
    input.addEventListener('input', () => { if (input.value !== '' && Number.isFinite(Number(input.value))) write(Number(input.value)); });
    return field(label, input, at, hint);
  };
  const colour = (label, value, fallback, write, clear, at, hint) => {
    const input = el('input', { type: 'color', value: value || fallback, 'aria-label': label });
    input.value = value || fallback;
    input.addEventListener('input', () => write(input.value));
    const reset = el('button', { type: 'button', class: 'btn quiet', text: 'Use its own', 'aria-label': `${label}: use the environment's own`, disabled: !value, onclick: () => { clear(); redraw(); } });
    return field(label, el('div', { class: 'ste-range' }, [input, reset]), at, hint);
  };
  const box = el('div', { class: 'ste-scene', 'data-shot-form': '' });

  // The shot: length, place, light.
  box.append(el('div', { class: 'ste-row2' }, [
    field('Environment', select('Shot environment', ENVIRONMENTS.map(v => [v, ENVIRONMENT_NAMES[v]]), environment, v => {
      // Another environment has another scale (an eye is millimetres, mountains kilometres): its own camera, air and grade.
      set(s => { s.environment = v; delete s.camera; delete s.atmosphere; delete s.grade; }); redraw();
    }), where + '.environment', 'Built in code; nothing is downloaded.'),
    number('Seconds', shot.seconds ?? 4, LIMITS.seconds[0], LIMITS.seconds[1], .1, v => set(s => { s.seconds = v; }, where + '.seconds'), where + '.seconds',
      beat.say ? 'A shot with narration lasts as long as its line.' : `${LIMITS.seconds[0]} to ${LIMITS.seconds[1]} seconds.`)]),
  el('div', { class: 'ste-row2' }, [
    field('Light', select('Shot lighting', options(LIGHTING), shot.lighting || 'natural', v => set(s => { s.lighting = v; })), where + '.lighting', 'Natural is the environment\'s own light.'),
    number('Variation', shot.seed ?? 0, LIMITS.seed[0], LIMITS.seed[1], 1, v => set(s => { s.seed = Math.round(v); }, where + '.seed'), where + '.seed', 'A number from 0 to 999 that varies the environment.')]),
  colour('Tint', shot.tint, '#8a3df0', v => set(s => { s.tint = v; }, where + '.tint'), () => set(s => { delete s.tint; }), where + '.tint', 'Colours a galaxy or an eye\'s iris.'));

  // Subject.
  const subject = shot.subject || { kind: D.subject };
  const subjectBox = el('fieldset', { class: 'ste-group' }, [el('legend', { text: 'Subject' })]);
  subjectBox.append(field('Subject', select('Shot subject', SUBJECTS.map(v => [v, SUBJECT_NAMES[v]]), subject.kind || 'none', v => { set(s => { s.subject = { ...(s.subject || {}), kind: v }; }); redraw(); }), where + '.subject.kind'));
  if ((subject.kind || 'none') !== 'none') subjectBox.append(
    range('Size', 'Subject size', subject.scale ?? 1, LIMITS.scale[0], LIMITS.scale[1], .05, v => `${round(v, 2)} x`, where + '.subject.scale', v => set(s => { s.subject = { kind: subject.kind, ...(s.subject || {}), scale: v }; }, where + '.subject.scale')),
    colour('Colour', subject.color, subject.kind === 'ruler' ? '#ff4f9e' : '#c08a6c', v => set(s => { s.subject = { kind: subject.kind, ...(s.subject || {}), color: v }; }, where + '.subject.color'),
      () => set(s => { if (s.subject) delete s.subject.color; }), where + '.subject.color'));
  subjectBox.append(errorSlot(where + '.subject'));
  box.append(subjectBox);

  // Camera path.
  const own = Array.isArray(shot.camera), keys = own ? shot.camera : [];
  const cameraBox = el('fieldset', { class: 'ste-group' }, [el('legend', { text: own ? `Camera path (${keys.length} of ${LIMITS.keys[1]} keys)` : 'Camera path' })]);
  const custom = el('input', { type: 'checkbox', checked: own, 'aria-label': 'Set the camera path by hand' });
  custom.addEventListener('change', () => {
    // Start from the environment's own move, so the first edit is a small one.
    set(s => { if (custom.checked) s.camera = D.camera.map((k, i) => ({ at: i / (D.camera.length - 1), pos: [...k.pos], look: [...k.look], lens: k.lens, fstop: k.fstop, ease: 'linear' })); else delete s.camera; });
    redraw();
  });
  cameraBox.append(el('label', { class: 'studio-check' }, [custom, el('span', { text: 'Set the camera path by hand (otherwise the environment\'s own move)' })]));
  if (own) cameraBox.append(el('p', { class: 'meta', text: 'Distances are metres; y is up and the default camera looks along -z. Focus 0 follows the subject.' }));
  keys.forEach((key, i) => {
    const n = i + 1, at = `${where}.camera[${i}]`, first = i === 0, last = i === keys.length - 1;
    const point = (name, label) => el('div', { class: 'ste-row2' }, ['x', 'y', 'z'].map((axis, j) => number(`Key ${n} ${label} ${axis}`, round((key[name] || [0, 0, 0])[j], 5), -LIMITS.pos, LIMITS.pos, 'any',
      v => set(s => { s.camera[i][name][j] = v; }, `${at}.${name}[${j}]`), `${at}.${name}[${j}]`)));
    const row = el('div', { class: 'ste-member', 'data-shot-key': n }, [
      el('div', { class: 'ste-member-head' }, [el('strong', { text: `Key ${n}${first ? ' (start)' : last ? ' (end)' : ''}` }),
        el('button', { type: 'button', class: 'btn quiet', text: 'Remove', 'aria-label': `Remove camera key ${n}`, disabled: keys.length <= LIMITS.keys[0], onclick: () => {
          set(s => { s.camera.splice(i, 1); s.camera[0].at = 0; s.camera[s.camera.length - 1].at = 1; }); redraw();
        } })]),
      el('p', { class: 'meta', text: 'Camera stands at' }), point('pos', 'position'), errorSlot(at + '.pos'),
      el('p', { class: 'meta', text: 'Looks at' }), point('look', 'look-at'), errorSlot(at + '.look'),
      range('Lens', `Key ${n} lens`, key.lens ?? 35, LIMITS.lens[0], LIMITS.lens[1], 1, v => `${v} mm`, at + '.lens', v => set(s => { s.camera[i].lens = v; }, at + '.lens')),
      el('div', { class: 'ste-row2' }, [
        number(`Key ${n} f-stop`, key.fstop ?? 4, LIMITS.fstop[0], LIMITS.fstop[1], .1, v => set(s => { s.camera[i].fstop = v; }, at + '.fstop'), at + '.fstop', 'Lower blurs more.'),
        number(`Key ${n} focus distance`, key.focus ?? 0, 0, LIMITS.focus[1], 'any', v => set(s => { if (v > 0) s.camera[i].focus = v; else delete s.camera[i].focus; }, at + '.focus'), at + '.focus', '0 follows the subject.'),
        field('Move to the next key', select(`Key ${n} ease`, CAMERA_EASES.map(v => [v, EASE_NAMES[v]]), key.ease || 'linear', v => set(s => { s.camera[i].ease = v; })), at + '.ease')])]);
    if (!first && !last) row.append(range('When', `Key ${n} time along the shot`, key.at ?? i / (keys.length - 1), .01, .99, .01, percent, at + '.at', v => set(s => { s.camera[i].at = v; }, at + '.at')));
    cameraBox.append(row);
  });
  if (own) cameraBox.append(el('button', { type: 'button', class: 'btn', text: 'Add a camera key', disabled: keys.length >= LIMITS.keys[1], onclick: () => {
    // A new key goes halfway between the last two, in time and in space.
    set(s => {
      const c = s.camera, a = c[c.length - 2], b = c[c.length - 1], mid = (x, y) => x.map((v, j) => round((v + y[j]) / 2, 5));
      c.splice(c.length - 1, 0, { at: round((a.at + b.at) / 2, 3), pos: mid(a.pos, b.pos), look: mid(a.look, b.look), lens: Math.round((a.lens + b.lens) / 2), fstop: a.fstop, ease: 'linear' });
    }); redraw();
  } }));
  cameraBox.append(errorSlot(where + '.camera'));
  box.append(cameraBox);

  // Air: an amount from 0 to 1 for each kind. The environment's own until one is moved.
  const air = shot.atmosphere || D.atmosphere;
  const airBox = el('fieldset', { class: 'ste-group' }, [el('legend', { text: 'Air' })]);
  for (const kind of ATMOSPHERE) airBox.append(range(AIR_NAMES[kind], `Air: ${AIR_NAMES[kind]}`, air[kind] ?? 0, 0, 1, .01, percent, `${where}.atmosphere.${kind}`,
    v => set(s => { s.atmosphere = { ...(s.atmosphere || D.atmosphere), [kind]: v }; }, `${where}.atmosphere.${kind}`)));
  airBox.append(errorSlot(where + '.atmosphere'));
  box.append(airBox);

  // Grade. Bloom stops at its cap: no excessive glow.
  const grade = { ...D.grade, exposure: 0, ...(shot.grade || {}) };
  const setGrade = (key, v) => set(s => { s.grade = { ...(s.grade || {}), [key]: v }; }, `${where}.grade.${key}`);
  const gradeBox = el('fieldset', { class: 'ste-group' }, [el('legend', { text: 'Grade' })]);
  gradeBox.append(
    field('Tone curve', select('Shot tone curve', [['aces', 'Filmic (ACES-like)'], ['neutral', 'Neutral']].filter(([v]) => TONES.includes(v)), grade.tone, v => setGrade('tone', v)), where + '.grade.tone'),
    range('Exposure', 'Shot exposure', grade.exposure, LIMITS.exposure[0], LIMITS.exposure[1], .05, v => `${v > 0 ? '+' : ''}${round(v, 2)} stops`, where + '.grade.exposure', v => setGrade('exposure', v)),
    range('Film grain', 'Shot film grain', grade.grain, 0, LIMITS.grain, .01, percent, where + '.grade.grain', v => setGrade('grain', v)),
    range('Bloom', 'Shot bloom', grade.bloom, 0, LIMITS.bloom, .01, percent, where + '.grade.bloom', v => setGrade('bloom', v)),
    range('Vignette', 'Shot vignette', grade.vignette, 0, LIMITS.vignette, .01, percent, where + '.grade.vignette', v => setGrade('vignette', v)),
    errorSlot(where + '.grade'));
  box.append(gradeBox);

  // The hand-off to the next shot, and when the beat's text (a white wordmark) fades in.
  const into = shot.into_next || 'cut';
  const joinBox = el('fieldset', { class: 'ste-group' }, [el('legend', { text: 'Into the next shot' })]);
  joinBox.append(field('Transition', select('Shot transition', INTO.map(v => [v, INTO_NAMES[v]]), into, v => { set(s => { s.into_next = v; if (v === 'cut') delete s.into_seconds; }); redraw(); }), where + '.into_next',
    'Match, particles and zoom blur join two film shots; into another kind of beat they cross-fade.'));
  if (into !== 'cut') joinBox.append(range('Length', 'Shot transition length', shot.into_seconds ?? .8, LIMITS.into[0], LIMITS.into[1], .05, v => `${round(v, 2)} s`, where + '.into_seconds', v => set(s => { s.into_seconds = v; }, where + '.into_seconds')));
  if (beat.text) joinBox.append(number('Text fades in at (seconds)', shot.text_at ?? .4, 0, LIMITS.seconds[1], .1, v => set(s => { s.text_at = v; }, where + '.text_at'), where + '.text_at', 'The beat\'s text shows as a white wordmark.'));
  box.append(joinBox, errorSlot(where));
  return box;
}
