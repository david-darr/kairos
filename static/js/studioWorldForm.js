// The 2.5D World pack's world beat in the inspector: the set, time of day, variation, faces and background life; role
// figures (and 2D characters) on screen (across and depth, size, facing, expression, action, who speaks, a walk on a word); props; the
// camera path (keys on the line's words: shot, move, whom it frames, side, travel or cut); and the word-timed actions
// with their sound effects. It replaces editing the world as raw JSON and writes exactly what core/video_world.py
// validate_world checks, so field errors land on the field. Fields the form does not show are left as they are.
// static/motion/world.js and world3d.js draw it.
import { el } from './api.js';
import * as M from './studioEditorModel.js';
import { options, rangeField, across, errorSlot } from './studioStageForm.js';

export const NEW_WORLD = { set: 'street', time: 'day', seed: 1, extras: 3, cast: [], props: [], camera: [{ shot: 'wide', move: 'push' }], actions: [] };
const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const percent = v => `${Math.round(v * 100)}%`;

// helpers: field(label, control, path, hint), select(label, values, value, onChange), change(mutate, group), redraw()
export function worldForm({ beat, path, cast, names, forms = {}, helpers }) {
  const { field, select, change, redraw } = helpers;
  const world = beat.world || {}, where = path + '.world';
  const words = M.clauseWords(beat.say || '');
  const put = (mutate, group) => change(p => { const b = p.beats.find(x => x.id === beat.id); b.world ||= structuredClone(NEW_WORLD); mutate(b.world); }, group);
  const range = (...args) => rangeField(field, ...args);
  const nameOf = id => names[id] || `Character ${String(id).slice(0, 6)}`;
  // Role figures and 2D characters play world beats (3D, blocky and classic block characters do not; a retired flat person
  // is drawn as its role figure, so it arrives here as one).
  const flatIds = (cast || []).map(c => c.character).filter(id => ['2d', 'role'].includes(forms[id] || '2d'));
  const remove = (label, action) => el('button', { type: 'button', class: 'btn quiet', text: 'Remove', 'aria-label': label, onclick: () => { put(action); redraw(); } });
  const check = (aria, text, on, write) => {
    const input = el('input', { type: 'checkbox', checked: !!on, 'aria-label': aria });
    input.addEventListener('change', () => write(input.checked));
    return el('label', { class: 'studio-check' }, [input, el('span', { text })]);
  };
  const number = (aria, value, min, max, step, write) => {
    const input = el('input', { type: 'number', min, max, step, 'aria-label': aria });
    input.value = String(value);
    input.addEventListener('input', () => { if (input.value !== '') write(Number(input.value)); });
    return input;
  };
  const members = Array.isArray(world.cast) ? world.cast : [];
  const memberOptions = members.map((m, i) => [String(i), `${i + 1}. ${nameOf(m.character)}`]);
  // A moment on this beat's line: a word ({word: n}) or, for a beat without a line, seconds into it ({t}).
  const moment = (aria, ref, at, write) => {
    if (!words.length) return field('Seconds in', number(`${aria}, seconds into the shot`, num(ref?.t, 0), 0, 60, .1, v => write({ t: v })), at + '.t');
    const current = Number.isInteger(ref?.word) ? ref.word : 0;
    const choices = words.map((w, i) => [String(i), `Word ${i + 1}: ${w}`]);
    if (current >= words.length) choices.unshift([String(current), `Word ${current + 1} (past the line's end)`]);
    return field('On the word', select(aria, choices, String(current), v => write({ word: Number(v) })), at + '.word');
  };
  const firstMoment = () => words.length ? { word: Math.min(words.length - 1, 2) } : { t: 1 };
  const box = el('div', { class: 'ste-scene', 'data-world-form': '' });

  // The set.
  const seed = number('Set variation', num(world.seed, 1), 0, 9999, 1, v => put(w => { w.seed = Math.round(v); }, where + '.seed'));
  box.append(el('div', { class: 'ste-row2' }, [
    field('Set', select('World set', options(M.WORLD_SETS), world.set || 'street', v => put(w => { w.set = v; })), where + '.set'),
    field('Time of day', select('World time of day', options(M.WORLD_TIMES), world.time || 'day', v => put(w => { w.time = v; })), where + '.time'),
    field('Faces', select('World faces', [['white', 'Pure white'], ['own', 'Each character\'s own']], world.faces || 'white', v => put(w => { w.faces = v; })), where + '.faces'),
    field('Set variation', seed, where + '.seed', '0 to 9999: the same number builds the same set.')]),
  range('Passers-by', 'World passers-by', num(world.extras, 3), 0, M.WORLD_MAX_EXTRAS, 1, v => `${v} ${v === 1 ? 'person' : 'people'}`, where + '.extras',
    v => put(w => { w.extras = v; }, where + '.extras')),
  check('Background life', 'Background life: smoke, dust, birds and swaying leaves', world.ambient !== false, on => put(w => { if (on) delete w.ambient; else w.ambient = false; })));

  // Characters on screen.
  const castBox = el('fieldset', { class: 'ste-group' }, [el('legend', { text: `Characters on screen (${members.length} of ${M.WORLD_MAX_CAST})` })]);
  members.forEach((m, i) => {
    const n = i + 1, at = `${where}.cast[${i}]`;
    const free = flatIds.filter(id => id === m.character || !members.some(o => o.character === id));
    const choices = free.includes(m.character) ? free : [m.character, ...free];
    const facings = [...options(M.WORLD_FACINGS), ...memberOptions.filter(([v]) => Number(v) !== i).map(([v, text]) => [v, `Towards ${text}`])];
    // Removing a member renumbers the camera keys and actions that point at members after it, and drops its own.
    const drop = w => {
      w.cast.splice(i, 1);
      const shift = v => (Number.isInteger(v) && v > i ? v - 1 : v);
      w.cast.forEach(o => { if (o.facing === i) o.facing = 'camera'; else o.facing = shift(o.facing); });
      (w.camera || []).forEach(k => { if (k.on === i) k.on = 'all'; else k.on = shift(k.on); });
      w.actions = (w.actions || []).filter(a => a.on !== i || !('action' in a || 'expression' in a)).map(a => {
        const out = { ...a }; if (a.on === i) delete out.on; else if ('on' in a) out.on = shift(a.on); return out; });
    };
    const row = el('div', { class: 'ste-member', 'data-world-member': n }, [
      el('div', { class: 'ste-member-head' }, [el('strong', { text: `${n}. ${nameOf(m.character)}` }), remove(`Remove character ${n}`, drop)]),
      field('Character', select(`World character ${n}`, choices.map(id => [id, nameOf(id)]), m.character, v => { put(w => { w.cast[i].character = v; }); redraw(); }), at + '.character'),
      el('div', { class: 'ste-row2' }, [
        range('Across', `Across of character ${n}`, num(m.x, 0), -1, 1, .01, across, at + '.x', v => put(w => { w.cast[i].x = v; }, `${at}.x`)),
        range('Depth', `Depth of character ${n}`, num(m.y, .25), 0, 1, .01, v => `${percent(v)} back`, at + '.y', v => put(w => { w.cast[i].y = v; }, `${at}.y`)),
        range('Size', `Size of character ${n}`, num(m.scale, 1), .6, 1.4, .05, percent, at + '.scale', v => put(w => { w.cast[i].scale = v; }, `${at}.scale`))]),
      el('div', { class: 'ste-row2' }, [
        field('Facing', select(`Facing of character ${n}`, facings, String(m.facing ?? 'camera'), v => put(w => { w.cast[i].facing = /^\d+$/.test(v) ? Number(v) : v; })), at + '.facing'),
        field('Expression', select(`Expression of character ${n}`, options(M.EXPRESSIONS), m.expression || 'neutral', v => put(w => { w.cast[i].expression = v; })), at + '.expression'),
        field('Action', select(`Action of character ${n}`, options(M.ACTIONS), m.action || 'idle', v => put(w => { w.cast[i].action = v; })), at + '.action')]),
      check(`Character ${n} speaks the narration`, 'Speaks the narration (one at a time)', m.speaking,
        on => put(w => { w.cast.forEach((o, j) => { o.speaking = j === i ? on : on ? false : o.speaking; }); })),
      check(`Character ${n} walks somewhere`, 'Walks somewhere during the shot', !!m.move, on => {
        put(w => { if (on) w.cast[i].move = { x: num(m.x, 0) > 0 ? -.4 : .4, y: num(m.y, .25), at: firstMoment(), seconds: 2 }; else delete w.cast[i].move; }); redraw();
      })]);
    if (m.move) {
      const mv = m.move, mat = at + '.move';
      row.append(el('div', { class: 'ste-row2', 'data-world-walk': n }, [
        range('Walks to, across', `Character ${n} walks to, across`, num(mv.x, 0), -1, 1, .01, across, mat + '.x', v => put(w => { w.cast[i].move.x = v; }, `${mat}.x`)),
        range('Walks to, depth', `Character ${n} walks to, depth`, num(mv.y, num(m.y, .25)), 0, 1, .01, v => `${percent(v)} back`, mat + '.y', v => put(w => { w.cast[i].move.y = v; }, `${mat}.y`)),
        moment(`Character ${n} sets off`, mv.at, mat + '.at', v => put(w => { w.cast[i].move.at = v; })),
        field('Takes (seconds)', number(`Character ${n} walk seconds`, num(mv.seconds, 2), .3, 20, .1, v => put(w => { w.cast[i].move.seconds = v; }, `${mat}.seconds`)), mat + '.seconds')]));
    }
    castBox.append(row);
  });
  const addable = flatIds.filter(id => !members.some(m => m.character === id));
  if (!flatIds.length) castBox.append(el('p', { class: 'meta', text: 'This video has no role figure in its cast yet. Add one (a role figure or a 2D character) in Project > Cast first.' }));
  castBox.append(el('button', { type: 'button', class: 'btn', text: 'Add a character', disabled: !addable.length || members.length >= M.WORLD_MAX_CAST, onclick: () => {
    put(w => { w.cast ||= []; const k = w.cast.length; w.cast.push({ character: addable[0], x: [0, -.5, .5, -.8, .8, .25][k % 6], y: k % 2 ? .45 : .25, facing: 'camera', expression: 'neutral', action: 'idle', speaking: false }); }); redraw();
  } }), errorSlot(where + '.cast'));
  box.append(castBox);

  // Props.
  const props = Array.isArray(world.props) ? world.props : [];
  const propBox = el('fieldset', { class: 'ste-group' }, [el('legend', { text: `Props (${props.length} of ${M.WORLD_MAX_PROPS})` })]);
  props.forEach((prop, i) => {
    const n = i + 1, at = `${where}.props[${i}]`;
    propBox.append(el('div', { class: 'ste-member', 'data-world-prop': n }, [
      el('div', { class: 'ste-member-head' }, [el('strong', { text: `${n}. ${prop.kind}` }), remove(`Remove world prop ${n}`, w => { w.props.splice(i, 1); })]),
      field('Kind', select(`World prop ${n}`, options(M.WORLD_PROPS), prop.kind, v => { put(w => { w.props[i].kind = v; }); redraw(); }), at + '.kind'),
      el('div', { class: 'ste-row2' }, [
        range('Across', `World prop ${n} across`, num(prop.x, 0), -1, 1, .01, across, at + '.x', v => put(w => { w.props[i].x = v; }, `${at}.x`)),
        range('Depth', `World prop ${n} depth`, num(prop.y, .5), 0, 1, .01, v => `${percent(v)} back`, at + '.y', v => put(w => { w.props[i].y = v; }, `${at}.y`)),
        range('Size', `World prop ${n} size`, num(prop.size, 1), .5, 2, .05, percent, at + '.size', v => put(w => { w.props[i].size = v; }, `${at}.size`))])]));
  });
  propBox.append(el('button', { type: 'button', class: 'btn', text: 'Add a prop', disabled: props.length >= M.WORLD_MAX_PROPS, onclick: () => {
    put(w => { w.props ||= []; const k = w.props.length; w.props.push({ kind: M.WORLD_PROPS[k % M.WORLD_PROPS.length], x: k % 2 ? .8 : -.8, y: .7, size: 1 }); }); redraw();
  } }), errorSlot(where + '.props'));
  box.append(propBox);

  // The camera path: the first key starts the shot; each later key lands on a word, and the camera travels to it.
  const keys = Array.isArray(world.camera) && world.camera.length ? world.camera : [{ shot: 'wide', move: 'push' }];
  const on = [['all', 'Everyone'], ...memberOptions];
  const camBox = el('fieldset', { class: 'ste-group' }, [el('legend', { text: `Camera path (${keys.length} of ${M.WORLD_MAX_CAMERA} keys)` })]);
  keys.forEach((k, i) => {
    const n = i + 1, at = `${where}.camera[${i}]`;
    const ensure = w => { if (!Array.isArray(w.camera) || !w.camera.length) w.camera = [{ shot: 'wide', move: 'push' }]; return w.camera; };
    camBox.append(el('div', { class: 'ste-member', 'data-world-camera': n }, [
      el('div', { class: 'ste-member-head' }, [el('strong', { text: i ? `Key ${n}` : 'Key 1, the start' }), i ? remove(`Remove camera key ${n}`, w => { ensure(w).splice(i, 1); }) : null].filter(Boolean)),
      i ? moment(`Camera key ${n} lands`, k.at, at + '.at', v => put(w => { ensure(w)[i].at = v; })) : null,
      el('div', { class: 'ste-row2' }, [
        field('Shot', select(`Camera key ${n} shot`, options(M.WORLD_SHOTS), k.shot || (i ? 'medium' : 'wide'), v => put(w => { ensure(w)[i].shot = v; })), at + '.shot'),
        field('Move', select(`Camera key ${n} move`, options(M.WORLD_MOVES), k.move || M.WORLD_MOVES[i % 4], v => put(w => { ensure(w)[i].move = v; })), at + '.move'),
        field('Frames', select(`Camera key ${n} frames`, on, String(k.on ?? 'all'), v => put(w => { ensure(w)[i].on = v === 'all' ? 'all' : Number(v); })), at + '.on')]),
      range('Side', `Camera key ${n} side`, num(k.side, 0), -1, 1, .05, across, at + '.side', v => put(w => { ensure(w)[i].side = v; }, `${at}.side`)),
      i ? check(`Camera key ${n} cuts`, 'Cut to this key (the camera travels to it otherwise)', k.cut, c => put(w => { if (c) ensure(w)[i].cut = true; else delete ensure(w)[i].cut; })) : null].filter(Boolean)));
  });
  camBox.append(el('button', { type: 'button', class: 'btn', text: 'Add a camera key', disabled: keys.length >= M.WORLD_MAX_CAMERA, onclick: () => {
    put(w => { if (!Array.isArray(w.camera) || !w.camera.length) w.camera = [{ shot: 'wide', move: 'push' }]; const k = w.camera.length;
      w.camera.push({ at: words.length ? { word: Math.min(words.length - 1, k * 3) } : { t: k * 1.5 }, shot: ['medium', 'close', 'wide'][k % 3], move: M.WORLD_MOVES[k % 4] }); }); redraw();
  } }), errorSlot(where + '.camera'));
  box.append(camBox);

  // Word-timed actions: who does what on which word, and the sound effect that lands with it.
  const actions = Array.isArray(world.actions) ? world.actions : [];
  const none = [['', 'None']];
  const actBox = el('fieldset', { class: 'ste-group' }, [el('legend', { text: `Actions on words (${actions.length} of ${M.WORLD_MAX_ACTIONS})` })]);
  actions.forEach((a, i) => {
    const n = i + 1, at = `${where}.actions[${i}]`;
    const pick = (name, value) => put(w => { if (value === '') delete w.actions[i][name]; else w.actions[i][name] = value; });
    actBox.append(el('div', { class: 'ste-member', 'data-world-action': n }, [
      el('div', { class: 'ste-member-head' }, [el('strong', { text: `Action ${n}` }), remove(`Remove action ${n}`, w => { w.actions.splice(i, 1); })]),
      moment(`Action ${n} happens`, a.at, at + '.at', v => put(w => { w.actions[i].at = v; })),
      el('div', { class: 'ste-row2' }, [
        field('Who', select(`Action ${n} who`, [['', 'Nobody (a sound only)'], ...memberOptions], a.on === undefined ? '' : String(a.on), v => { put(w => { if (v === '') delete w.actions[i].on; else w.actions[i].on = Number(v); }); }), at + '.on'),
        field('Does', select(`Action ${n} does`, [...none, ...options(M.ACTIONS)], a.action || '', v => pick('action', v)), at + '.action'),
        field('Looks', select(`Action ${n} expression`, [...none, ...options(M.EXPRESSIONS)], a.expression || '', v => pick('expression', v)), at + '.expression'),
        field('Sound', select(`Action ${n} sound`, [...none, ...options(M.WORLD_SFX)], a.sfx || '', v => pick('sfx', v)), at + '.sfx')]),
      errorSlot(at)]));
  });
  actBox.append(el('button', { type: 'button', class: 'btn', text: 'Add an action', disabled: actions.length >= M.WORLD_MAX_ACTIONS, onclick: () => {
    put(w => { w.actions ||= []; const k = w.actions.length;
      w.actions.push({ at: words.length ? { word: Math.min(words.length - 1, k * 2) } : { t: k + .5 }, ...(w.cast?.length ? { on: k % w.cast.length, action: M.ACTIONS[1 + k % 7] } : {}), sfx: M.WORLD_SFX[k % M.WORLD_SFX.length] }); }); redraw();
  } }), errorSlot(where + '.actions'));
  box.append(actBox, errorSlot(where));
  return box;
}
