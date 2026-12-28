// The model button under the prompt bar and its popup (2.4.0 prompt bar, Fable's design approved by David 2026-12-15).
// One button for every prompt bar: Chats and Home (views/chat.js) and Studio's home (studioCreate.js). It replaces the
// separate model pill and effort knob.
//
//   button:  [mark] Model name  Effort        (no container, no arrow)
//   popup:   one element with two faces. Effort: the level, the model's name (a button), a slider with one dot per level
//            and a reset to the model's default. Clicking the name turns the same popup into the model card (wider, its
//            height easing), which lists models by connection; picking one turns it back into the effort face.
//
// It draws and never decides: the owner passes the model's published levels (core/model_catalog.py) and saves picks through
// its callbacks. The button always opens the effort face; a model with no levels shows only its name there (no level, no
// slider, no reset), and the name still opens the card.
import { effortWord, effortIndex, indexAt, buttonWords } from './modelEffortModel.js';

const NS = 'http://www.w3.org/2000/svg';
const ICONS = {
  reset: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
};
function icon(name, size) {
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, String(v));
  svg.innerHTML = ICONS[name];
  return svg;
}
function make(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') node.textContent = value; else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children) if (child) node.append(child);
  return node;
}
// A provider's single-colour mark (static/img/model-marks/, chosen by core/model_marks.py), as api.js modelMark draws it.
function mark(id, size) {
  if (!id || !/^[a-z0-9-]+$/.test(id)) return null;
  const node = make('span', { class: 'model-mark mep-mark', 'aria-hidden': 'true' });
  node.style.setProperty('--mark', `url('/static/img/model-marks/${id}.svg')`);
  node.style.width = node.style.height = `${size}px`;
  return node;
}
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * createModelButton({ id, placement: 'up'|'down'|() => 'up'|'down', clear: () => Element|null, onEffort(effort|null), loadModels() -> groups,
 *   onPick(item), onSetup() }) -> { wrap, button, pop, update(state), close(), open(face) }
 * update({ mark, name, levels: [{effort, description}], current, defaultEffort, disabled, setup, choose })
 *   choose: models exist but none is chosen yet; the button opens the model list, not the effort card.
 * groups: [{ label, items: [{ key, name, mark, current }] }, ...]; a group may carry `action: true` for a plain row, or `note`: words
 *   in place of models (why none of them can be picked).
 * `loadAllModels() -> groups`: every model, older ones too. When given, the card ends with an "All models" row that turns
 *   the same card into that full list (David, 2026-12-18; spec open question 2), with "Newest models" at its top to go back.
 * `clear`: the bar the popup must not cover when it opens upward (Chats) or flips up (Home, Studio).
 */
export function createModelButton({ id = '', placement = 'up', clear = () => null, onEffort, loadModels, loadAllModels, onPick, onSetup, label = 'Model' } = {}) {
  const markSlot = make('span', { class: 'mep-btn-mark' });
  const nameText = make('span', { class: 'mep-btn-name' });
  const effText = make('span', { class: 'mep-btn-eff' });
  const button = make('button', { type: 'button', id: id || undefined, class: 'mep-btn', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
    [markSlot, nameText, effText]);
  const pop = make('div', { class: 'mep-pop', role: 'dialog', 'aria-label': label, hidden: true });
  const wrap = make('span', { class: 'mep' }, [button, pop]);
  let state = { mark: '', name: '', levels: [], current: null, defaultEffort: '', disabled: false, setup: false, choose: false };
  let face = '', groups = null, allGroups = null, loadToken = 0;

  // -- the closed button
  function paint() {
    const words = buttonWords(state);
    markSlot.replaceChildren(...[mark(state.mark, 14)].filter(Boolean));
    markSlot.hidden = !markSlot.firstChild;
    nameText.textContent = words.name;
    effText.textContent = words.effort;
    effText.hidden = !words.effort;
    button.disabled = !!state.disabled;
    button.title = [words.name, words.effort].filter(Boolean).join(' · ');
    button.setAttribute('aria-label', state.setup ? words.name : button.title ? `${label}: ${button.title}. Change` : label);
    const held = pop.contains(document.activeElement);
    if (face === 'effort') drawEffort(held);
    else if (face === 'models' || face === 'all') drawModels(held);
  }

  // -- the effort face
  const trackPad = 14;
  function drawEffort(focus = true) {
    const { levels } = state;
    const at = effortIndex(levels, state.current, state.defaultEffort);
    const word = effortWord(levels[at]?.effort);
    const none = !levels.length;
    const reset = make('button', { type: 'button', class: 'mep-reset', title: 'Default effort', 'aria-label': 'Use the model\'s default effort', hidden: none }, [icon('reset', 14)]);
    reset.disabled = !state.current;
    reset.addEventListener('click', () => { if (state.current) onEffort?.(null); });
    const model = make('button', { type: 'button', class: 'mep-model', title: 'Choose a model' }, [mark(state.mark, 12), make('span', { text: state.name })]);
    model.addEventListener('click', () => show('models'));
    const fill = make('span', { class: 'mep-fill' });
    const knob = make('span', { class: 'mep-knob' });
    const dots = levels.map(() => make('i', { class: 'mep-dot' }));
    const slider = make('div', { class: 'mep-slider', role: 'slider', tabindex: '0', 'aria-label': 'Thinking effort', hidden: none,
      'aria-valuemin': '0', 'aria-valuemax': String(Math.max(0, levels.length - 1)) }, [fill, ...dots, knob]);
    let shown = at;
    const place = index => {
      shown = index;
      const width = slider.clientWidth || 204;
      const step = levels.length > 1 ? (width - trackPad * 2) / (levels.length - 1) : 0;
      const x = trackPad + index * step;
      knob.style.left = `${x}px`;
      fill.style.width = `${x + trackPad}px`;
      dots.forEach((dot, i) => { dot.style.left = `${trackPad + i * step}px`; dot.classList.toggle('in', i < index); });
      slider.setAttribute('aria-valuenow', String(index));
      slider.setAttribute('aria-valuetext', effortWord(levels[index]?.effort));
      lvl.textContent = effortWord(levels[index]?.effort);
    };
    const commit = index => {
      place(index);
      const effort = levels[index]?.effort;
      if (effort && effort !== (state.current || state.defaultEffort)) onEffort?.(effort);
    };
    let dragging = false;
    const fromPointer = event => indexAt(event.clientX - slider.getBoundingClientRect().left, slider.clientWidth, levels.length, trackPad);
    slider.addEventListener('pointerdown', event => {
      if (state.disabled) return;
      dragging = true; slider.setPointerCapture?.(event.pointerId); slider.classList.add('dragging'); place(fromPointer(event));
    });
    slider.addEventListener('pointermove', event => { if (dragging) place(fromPointer(event)); });
    const end = event => {
      if (!dragging) return;
      dragging = false; slider.classList.remove('dragging');
      if (event.type !== 'pointercancel') commit(fromPointer(event)); else place(at);
    };
    slider.addEventListener('pointerup', end);
    slider.addEventListener('pointercancel', end);
    slider.addEventListener('keydown', event => {
      const keys = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 };
      let next = null;
      if (event.key in keys) next = Math.max(0, Math.min(levels.length - 1, shown + keys[event.key]));
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = levels.length - 1;
      if (next === null || state.disabled) return;
      event.preventDefault();
      if (next !== shown) commit(next);
    });
    const lvl = make('div', { class: 'mep-lvl', 'aria-live': 'polite', hidden: none });
    const body = make('div', { class: 'mep-face mep-effort' + (none ? ' no-levels' : '') }, [reset, lvl, model, slider]);
    pop.replaceChildren(body);
    pop.dataset.face = 'effort';
    if (none) { if (focus) model.focus({ preventScroll: true }); return; }
    place(at);
    requestAnimationFrame?.(() => place(shown));  // the track's width is known once it is laid out
    if (focus) slider.focus({ preventScroll: true });
  }

  // -- the model card: the newest models (face 'models') or every model (face 'all')
  function actionRow(text, onClick) {
    const row = make('button', { type: 'button', class: 'mep-opt mep-action', text });
    row.addEventListener('click', onClick);
    return row;
  }
  function drawModels(focus = true) {
    const rows = [];
    const all = face === 'all';
    const list = all ? allGroups : groups;
    const body = make('div', { class: 'mep-face mep-models' + (all ? ' mep-all' : '') });
    if (all) { const back = actionRow('Newest models', () => show('models')); back.classList.add('mep-back'); body.append(back); rows.push(back); }
    if (!list) body.append(make('div', { class: 'mep-grp', text: 'Loading models' }));
    for (const group of list || []) {
      if (group.action) {
        const row = make('button', { type: 'button', class: 'mep-opt mep-action' + (group.className ? ` ${group.className}` : ''), text: group.label });
        row.addEventListener('click', () => { close(); group.onClick?.(button); });
        body.append(row); rows.push(row); continue;
      }
      if (group.note) { body.append(make('div', { class: 'mep-grp', text: group.label }), make('div', { class: 'mep-note', text: group.note })); continue; }
      if (!group.items?.length) continue;
      body.append(make('div', { class: 'mep-grp', text: group.label }));
      for (const item of group.items) {
        const row = make('button', { type: 'button', class: 'mep-opt' + (item.current ? ' cur' : ''), 'aria-current': item.current ? 'true' : undefined },
          [mark(item.mark, 14), make('span', { class: 'mep-opt-name', text: item.name }), item.current ? make('span', { class: 'mep-ck' }, [icon('check', 14)]) : null]);
        row.addEventListener('click', async () => {
          if (state.disabled) return;
          if (item.current) { show('effort'); return; }
          await onPick?.(item);
          if (!pop.hidden) show('effort');
        });
        body.append(row); rows.push(row);
      }
    }
    // `only`: this list is all there is to pick from (a bot's own).
    if (!all && list && loadAllModels && !list.only) { const more = actionRow('All models', () => show('all')); more.classList.add('mep-more'); body.append(more); rows.push(more); }
    pop.replaceChildren(body);
    pop.dataset.face = face;
    if (focus) (rows.find(row => row.classList.contains('cur')) || rows[0])?.focus({ preventScroll: true });
  }

  async function fetchModels() {
    const token = ++loadToken;
    try {
      const next = await loadModels?.();
      if (token !== loadToken) return;
      groups = next || [];
    } catch { if (token === loadToken) groups = []; }
    if (face === 'models') drawModels(pop.contains(document.activeElement) || document.activeElement === button || document.activeElement === document.body);
  }
  async function fetchAllModels() {
    const token = loadToken;
    try {
      const next = await loadAllModels?.();
      if (token !== loadToken) return;
      allGroups = next || [];
    } catch { if (token === loadToken) allGroups = []; }
    if (face === 'all') drawModels(pop.contains(document.activeElement) || document.activeElement === button || document.activeElement === document.body);
  }

  // -- switching faces: one element, its size eases (220 ms) unless motion is reduced
  function show(next) {
    if (!next) { close(true); return; }
    // Only a switch between faces eases; opening shows the face at its size at once.
    const before = pop.hidden || !face ? null : { w: pop.offsetWidth, h: pop.offsetHeight };
    face = next;
    pop.classList.toggle('wide', next === 'models' || next === 'all');
    if (next === 'models') { drawModels(); if (!groups) fetchModels(); }
    else if (next === 'all') { drawModels(); if (!allGroups) fetchAllModels(); }
    else drawEffort();
    position();
    if (before && !reduced()) {
      const h = pop.offsetHeight;
      pop.style.height = `${before.h}px`;
      pop.getBoundingClientRect();
      pop.classList.add('sizing');
      pop.style.height = `${h}px`;
      const done = () => { pop.classList.remove('sizing'); pop.style.height = ''; };
      pop.addEventListener('transitionend', done, { once: true });
      setTimeout(done, 300);
    }
  }

  // Upward (Chats): its bottom clears the bar. Downward (Home, Studio): under the button, flipping up when there is no room.
  function position() {
    pop.classList.remove('up', 'down');
    pop.style.bottom = pop.style.top = '';
    // Hidden while a bot answers in the chat (chatBot.js): its button beside this one stands in.
    const b = (button.getClientRects().length ? button : wrap.parentElement || button).getBoundingClientRect();
    const box = wrap.getBoundingClientRect();  // the popup's bottom offset counts from the wrapper's bottom edge
    const bar = clear?.()?.getBoundingClientRect?.();
    const above = bar && bar.top < b.top ? box.bottom - bar.top + 8 : box.bottom - b.top + 8;
    const vh = document.documentElement.clientHeight || innerHeight;
    const roomBelow = vh - b.bottom - 12;
    const where = typeof placement === 'function' ? placement() : placement;
    const down = where === 'down' && roomBelow >= pop.offsetHeight + 8;
    pop.classList.add(down ? 'down' : 'up');
    if (!down) pop.style.bottom = `${above}px`;
  }

  function open(first) {
    if (state.setup) { onSetup?.(); return; }
    if (state.disabled) return;
    pop.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    button.classList.add('open');
    groups = null; allGroups = null;
    document.addEventListener('pointerdown', outside, true);
    show(first || (state.choose ? 'models' : 'effort'));
    if (face === 'models') return;
    fetchModels();  // ready by the time the name is clicked
  }
  function close(focus = false) {
    if (pop.hidden) return;
    pop.hidden = true; face = ''; loadToken++;
    pop.replaceChildren();
    pop.classList.remove('wide', 'sizing');
    button.setAttribute('aria-expanded', 'false');
    button.classList.remove('open');
    document.removeEventListener('pointerdown', outside, true);
    if (focus) button.focus({ preventScroll: true });
  }
  const outside = event => { if (!wrap.contains(event.target)) close(); };

  button.addEventListener('click', event => { event.stopPropagation(); pop.hidden ? open() : close(); });
  button.addEventListener('keydown', event => { if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { event.preventDefault(); if (pop.hidden) open(); } });
  pop.addEventListener('click', event => event.stopPropagation());
  pop.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); return; }
    if ((face !== 'models' && face !== 'all') || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const rows = [...pop.querySelectorAll('.mep-opt')];
    const at = rows.indexOf(document.activeElement);
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : (at + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length;
    rows[next]?.focus();
  });

  paint();
  return {
    wrap, button, pop, open, close,
    get face() { return face; },
    update(next) {
      state = { ...state, ...next, name: next.name ?? state.name, levels: Array.isArray(next.levels) ? next.levels : state.levels };
      if (state.disabled) close();
      paint();
    },
    // The owner's models changed (a pick, a new connection): the card reads them again when shown.
    refreshModels() { groups = null; allGroups = null; if (face === 'models') fetchModels(); else if (face === 'all') fetchAllModels(); },
  };
}
