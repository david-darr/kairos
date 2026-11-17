// The Make a bot look picker (unit 3b, 2026-11-17; the "Make a bot" board of the redesign mock, the
// desktop form of the iPhone's MascotPicker). A live preview of the bot, the six pastels as round
// swatches, all eight shapes as tiles (the five newer ones tagged "New"), the accessories mascot.js
// draws, and Shuffle. Every pick redraws the preview with a 0.9 to 1 pop on the bouncy spring.
//
// One component serves the new-bot dialogs and the bot's look editor. It returns the parts so a
// dialog can lay them out itself: `preview` (the face, an optional name and job, Shuffle) and
// `controls` (Colour, Shape, Accessory); `root` holds both, stacked, for narrow places. The spec it
// reports is the one the backend validates: { version: 3, character: 'ajar', shape, color, acc, finish }.
import { el } from './api.js';
import { AJAR_COLORS, AJAR_COLOR_NAMES, AJAR_SHAPES, AJAR_SHAPE_NAMES, AJAR_ACCESSORIES, AJAR_ACCESSORY_NAMES,
  toAjarSpec, mascotUrl, createMascot } from './mascot.js';
import { NEW_SHAPES } from './kip.js';

const choose = values => values[Math.floor(Math.random() * values.length)];

export function lookPicker(initial, onChange = () => {}, { size = 210, caption = false } = {}) {
  let spec = toAjarSpec(initial), dirty = false;

  // The preview ------------------------------------------------------------------------------------
  const face = el('div', { class: 'blp-face' });
  const mascot = createMascot({ spec, size, state: 'idle', frame: 'iphone' });
  face.append(mascot);
  const name = el('div', { class: 'blp-name' }), job = el('div', { class: 'blp-job' });
  const shuffle = el('button', { type: 'button', class: 'bots-btn blp-shuffle', 'data-action': 'shuffle', text: 'Shuffle' });
  const preview = el('div', { class: 'blp-preview' }, [face, caption ? name : null, caption ? job : null, shuffle]);
  const pop = () => { face.classList.remove('is-pop'); void face.offsetWidth; face.classList.add('is-pop'); };

  // The three groups: one radio group each, one Tab stop, arrows move and choose ------------------
  const groups = new Map();
  const group = (key, title, label, values, build) => {
    const heading = el('div', { class: 'blp-label', text: title });
    const grid = el('div', { class: `blp-grid blp-${key}`, role: 'radiogroup', 'aria-label': `Kip ${key === 'color' ? 'body' : key === 'acc' ? 'accessory' : 'shape'}` });
    const buttons = values.map(value => {
      const button = build(value, label(value));
      button.type = 'button'; button.dataset.value = value; button.setAttribute('role', 'radio');
      button.addEventListener('click', () => change(key, value));
      grid.append(button); return button;
    });
    grid.addEventListener('keydown', event => {
      const step = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0;
      if (!step && !['Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const at = buttons.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (at + step + buttons.length) % buttons.length;
      buttons[next].focus(); change(key, buttons[next].dataset.value);
    });
    groups.set(key, buttons);
    return [heading, grid];
  };
  const swatch = (value, text) => {
    const button = el('button', { class: 'blp-swatch rd-press rd-press-round', 'aria-label': text, title: text, 'data-color': value.slice(1).toLowerCase() });
    button.style.setProperty('--swatch', `var(--m-body-${value.slice(1).toLowerCase()})`);
    return button;
  };
  const tile = (value, text) => el('button', { class: 'blp-tile rd-press', 'aria-label': text }, [
    el('img', { alt: '', width: '56', height: '56', draggable: 'false' }), el('span', { class: 'blp-tile-name', text }),
    NEW_SHAPES.includes(value) ? el('em', { class: 'blp-new', 'aria-hidden': 'true', text: 'New' }) : null]);
  const controls = el('div', { class: 'blp-controls' }, [
    ...group('color', 'Colour', value => AJAR_COLOR_NAMES[value.slice(1).toLowerCase()] || value, AJAR_COLORS, swatch),
    ...group('shape', 'Shape', value => AJAR_SHAPE_NAMES[value], AJAR_SHAPES, tile),
    ...group('acc', 'Accessory', value => AJAR_ACCESSORY_NAMES[value], AJAR_ACCESSORIES, tile)]);
  const root = el('div', { class: 'blp-root' }, [preview, controls]);

  function change(key, value) {
    if (spec[key] === value) return;
    spec = { ...spec, [key]: value }; dirty = true;
    sync(); pop(); onChange({ ...spec });
  }
  shuffle.addEventListener('click', () => {
    let next;
    do next = { ...spec, color: choose(AJAR_COLORS), shape: choose(AJAR_SHAPES), acc: choose(AJAR_ACCESSORIES) };
    while (next.color === spec.color && next.shape === spec.shape && next.acc === spec.acc);
    spec = next; dirty = true; sync(); pop(); onChange({ ...spec });
  });
  // The checked state, the preview and the tile pictures (shapes in the current colour, accessories on the current shape).
  function sync() {
    mascot.setAttribute('spec', JSON.stringify(spec));
    for (const [key, buttons] of groups) for (const button of buttons) {
      const on = button.dataset.value === spec[key];
      button.setAttribute('aria-checked', String(on)); button.tabIndex = on ? 0 : -1;
      const image = button.querySelector('img');
      // Shapes use the iPhone framing; accessories use the whole 140 box so Rays and Quill are not cut at the tile edge.
      if (image) image.src = key === 'shape' ? mascotUrl({ ...spec, shape: button.dataset.value, acc: 'none' }, 'idle', 'iphone') : mascotUrl({ ...spec, acc: button.dataset.value });
    }
  }
  // Static pictures carry the colours of the theme they were drawn in: redraw them when it changes.
  const onAppearance = () => { if (!root.isConnected) { document.removeEventListener('kairos:appearance', onAppearance); return; } sync(); };
  document.addEventListener('kairos:appearance', onAppearance);
  sync();

  return { root, preview, controls,
    getSpec: () => ({ ...spec }), isDirty: () => dirty, markSaved() { dirty = false; },
    // The name and job shown under the face (the dialogs keep them live).
    setCaption(text, line) { name.textContent = text || 'Name your bot'; name.classList.toggle('is-empty', !text); job.textContent = line || ''; },
    // A newer record arrived: take it unless the person is mid-pick (the same rule the old picker had).
    setSpec(next) {
      const clean = toAjarSpec(next);
      if (dirty || root.contains(document.activeElement) || JSON.stringify(spec) === JSON.stringify(clean)) return;
      spec = clean; sync();
    },
    // Replace the look without a pop or an onChange (a starting role or a draft being laid in).
    set(next) { const clean = toAjarSpec(next); if (JSON.stringify(spec) !== JSON.stringify(clean)) { spec = clean; sync(); } } };
}
