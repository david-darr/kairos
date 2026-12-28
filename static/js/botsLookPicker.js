// Shared bot and Kip picker. Each layer is independent and compactLook preserves older records.
import { el } from './api.js';
import { MASCOT_POSES, STATE_WORDS, AJAR_COLORS, AJAR_COLOR_NAMES, KIP_COLORS, KIP_COLOR_NAMES, AJAR_SHAPES, AJAR_SHAPE_NAMES,
  toAjarSpec, mascotUrl, createMascot } from './mascot.js';
import { MATERIAL_KEYS, MATERIALS, EYES, EYE_NAMES, GLASSES, GLASSES_NAMES, EXTRAS, EXTRA_NAMES, TEXTURES, TEXTURE_NAMES, bodyColorToken, compactLook } from './kipParts.js';
import { NEW_SHAPES } from './kip.js';

const choose = values => values[Math.floor(Math.random() * values.length)];
const valueOf = (look, key) => look[key];

// kip: this is Kip's own look (the front desk): Kairos's ink body and the three muted colours join the six pastels.
export function lookPicker(initial, onChange = () => {}, { size = 210, caption = false, kip = false } = {}) {
  const COLORS = kip ? ['ink', ...KIP_COLORS] : AJAR_COLORS;
  let spec = toAjarSpec(initial), dirty = false;

  // The preview ------------------------------------------------------------------------------------
  const face = el('div', { class: 'blp-face' });
  const mascot = createMascot({ spec, size, state: 'idle', frame: 'iphone' });
  mascot.setAttribute('turnable','');
  face.append(mascot);
  const name = el('div', { class: 'blp-name' }), job = el('div', { class: 'blp-job' });
  const shuffle = el('button', { type: 'button', class: 'bots-btn blp-shuffle', 'data-action': 'shuffle', text: 'Shuffle' });
  const pose = el('select', { class: 'bots-btn', 'aria-label': 'Preview animation' },
    MASCOT_POSES.map(value => el('option', { value, text: STATE_WORDS[value][0].toUpperCase() + STATE_WORDS[value].slice(1) })));
  pose.addEventListener('change', () => { mascot.state = pose.value; });
  const preview = el('div', { class: 'blp-preview' }, [face, pose, caption ? name : null, caption ? job : null, shuffle]);
  const pop = () => { face.classList.remove('is-pop'); void face.offsetWidth; face.classList.add('is-pop'); };

  // The three groups: one radio group each, one Tab stop, arrows move and choose ------------------
  const groups = new Map();
  const group = (key, title, label, values, build) => {
    const heading = el('div', { class: 'blp-label', text: title });
    const grid = el('div', { class: `blp-grid blp-${key}`, role: 'radiogroup', 'aria-label': `Kip ${key === 'color' ? 'body' : title.toLowerCase()}` });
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
    const key = value === 'ink' ? 'ink' : value.slice(1).toLowerCase();
    const button = el('button', { class: 'blp-swatch rd-press rd-press-round', 'aria-label': text, title: text, 'data-color': key });
    button.style.setProperty('--swatch', `var(${bodyColorToken(key)})`);
    return button;
  };
  const tile = (value, text) => el('button', { class: 'blp-tile rd-press', 'aria-label': text }, [
    el('img', { alt: '', width: '56', height: '56', draggable: 'false' }), el('span', { class: 'blp-tile-name', text }),
    NEW_SHAPES.includes(value) ? el('em', { class: 'blp-new', 'aria-hidden': 'true', text: 'New' }) : null]);
  const finishes = el('div',{class:'blp-finishes'});
  const selectors = MATERIAL_KEYS.map((key,i)=>{
    const label = ['Eyes','Gold dot','Accessories'][i];
    const select = el('select', {class:'bots-btn', 'aria-label':label+' material'},
      ['auto',...MATERIALS].map(id=>el('option',{value:id,text:id==='auto'?'Match style':TEXTURE_NAMES[id]})));
    select.addEventListener('change',()=>change(key,select.value));
    finishes.append(el('label',{class:'blp-label'},[el('span',{text:label}),select]));
    return select;
  });
  const controls = el('div', { class: 'blp-controls' }, [
    ...group('color', 'Colour', value => (value === 'ink' ? 'Ink' : KIP_COLOR_NAMES[value.slice(1).toLowerCase()] || AJAR_COLOR_NAMES[value.slice(1).toLowerCase()] || value), COLORS, swatch),
    ...group('shape', 'Shape', value => AJAR_SHAPE_NAMES[value], AJAR_SHAPES, tile),
    ...group('texture', 'Style', value => TEXTURE_NAMES[value], TEXTURES, tile), finishes,
    ...group('eyes', 'Eyes', value => EYE_NAMES[value], EYES, tile),
    ...group('glasses', 'Eyewear', value => GLASSES_NAMES[value], GLASSES, tile),
    ...group('extra', 'Accessory', value => EXTRA_NAMES[value], EXTRAS, tile)]);
  const root = el('div', { class: 'blp-root' }, [preview, controls]);

  function change(key, value) {
    if (valueOf(spec, key) === value) return;
    spec = { ...spec, [key]: value };
    if (value === 'auto') delete spec[key];
    if (!MATERIALS.includes(spec.texture)) for (const field of MATERIAL_KEYS) delete spec[field];
    dirty = true;
    sync(); pop(); onChange(compactLook(spec));
  }
  shuffle.addEventListener('click', () => {
    const next = { ...spec, color: choose(COLORS), shape: choose(AJAR_SHAPES.filter(id => id !== spec.shape)),
      eyes: choose(EYES), glasses: choose(GLASSES), extra: choose(EXTRAS), texture: choose(TEXTURES) };
    for (const field of MATERIAL_KEYS) delete next[field];
    spec = next; dirty = true; sync(); pop(); onChange(compactLook(spec));
  });
  // The checked state, the preview and the tile pictures (shapes in the current colour, accessories on the current shape).
  function sync() {
    finishes.hidden = !MATERIALS.includes(spec.texture);
    selectors.forEach((select,i)=>{select.value=spec[MATERIAL_KEYS[i]] || 'auto';});
    mascot.setAttribute('finish', spec.texture);
    mascot.setAttribute('spec', JSON.stringify(spec));
    for (const [key, buttons] of groups) for (const button of buttons) {
      const on = button.dataset.value === valueOf(spec, key);
      button.setAttribute('aria-checked', String(on)); button.tabIndex = on ? 0 : -1;
      const image = button.querySelector('img');
      // Shapes use the iPhone framing; accessories use the whole 140 box so Rays and Quill are not cut at the tile edge.
      if (image) {
        const preview = { ...spec, [key]: button.dataset.value };
        if (key === 'shape') Object.assign(preview, { glasses:'none', extra:'none', texture:'flat' });
        if (key === 'eyes') preview.glasses = 'none';
        image.src = mascotUrl(preview, 'idle', key === 'shape' ? 'iphone' : '', true);
      }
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
