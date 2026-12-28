// The look editor as drawn (2.4.0, bots_redesign; Designs/Bots spec "Seventh set" and "Undrawn states, sets 6 and 7"): a
// sheet "Edit look" with a Kip look / Picture switch. Kip look: the preview on the left, updating live, and rows for Colour
// (six), Shape (the eight Kip shapes, the newer ones marked New), Accessory (six) and Expression (Automatic, then the fixed
// ones as chips); "Changes are not saved yet.", Cancel, gold Save. Picture: today's picture editor (upload, make a picture,
// frame shape, zoom and focus, Reset to Kip), which saves itself.
//
// The parts are today's: the look picker (botsLookPicker.js) and the avatar editor (botsAvatarEditor.js). A new bot (draft)
// has no expression or picture yet, so its sheet shows the Kip look rows without Expression and no Picture tab.
import { h } from './botsUi.js';
import { icon } from './botsIcons.js';

// openLookSheet({ agent, draft, onSave({avatar, mascot_expression}), avatarCtx }) -> { close }
export async function openLookSheet({ agent = {}, draft = false, onSave = () => {}, avatarCtx = null } = {}) {
  const [{ lookPicker }, { EXPRESSION_LABELS }] = await Promise.all([import('./botsLookPicker.js'), import('./botsAvatarEditor.js')]);
  const opener = document.activeElement;
  let spec = agent.avatar || { id: agent.id, color: agent.color }, expression = agent.mascot_expression || '', dirty = false, pictureEditor = null;
  const picker = lookPicker(spec, next => { spec = next; dirty = true; paintDirty(); }, { size: 176, kip: agent.builtin === 'front_desk' });
  const mascot = () => picker.preview.querySelector('kairos-mascot');
  const caption = h('div', { class: 'bv-look-caption' });
  const showExpression = name => { caption.textContent = EXPRESSION_LABELS[name] || 'Calm'; const m = mascot(); if (m) m.state = name || 'idle'; if (motion) motion.value = name || 'idle'; };
  // The preview's own menu uses the chips' words and follows them.
  const motion = picker.preview.querySelector('select');
  for (const option of motion?.options || []) option.textContent = EXPRESSION_LABELS[option.value] || option.textContent;

  const expressionRow = draft ? null : h('div', { class: 'bv-look-row is-stacked' }, [h('div', { class: 'bv-look-label', text: 'Expression' }),
    h('div', { class: 'bv-chips', role: 'radiogroup', 'aria-label': 'Expression' }, [['', 'Automatic'], ...Object.entries(EXPRESSION_LABELS)].map(([value, label]) => {
      const chip = h('button', { type: 'button', role: 'radio', class: 'bv-chip rd-press', 'data-value': value, 'aria-checked': String(value === expression), text: label });
      chip.addEventListener('click', () => {
        expression = value; dirty = true; paintDirty();
        chip.parentNode.querySelectorAll('[role="radio"]').forEach(n => n.setAttribute('aria-checked', String(n === chip)));
        showExpression(value || 'idle');
      });
      return chip;
    }))]);

  // The look's parts in sections (David, 2026-12-18: Codex's new shapes, styles, eyes, eyewear and extras): a switch over the
  // controls shows one section at a time. Body is the colour and the shape; Style the 2D styles and 3D materials (with the
  // per-part finishes); then Eyes, Eyewear, Extras and, for a bot that exists, Expression. Each part's label sits over its
  // pictures, which show that choice on this bot.
  const SECTIONS = [['body', 'Body', ['color', 'shape']], ['style', 'Style', ['texture', 'finish']], ['eyes', 'Eyes', ['eyes']],
    ['eyewear', 'Eyewear', ['glasses']], ['extras', 'Extras', ['extra']], ...(draft ? [] : [['expression', 'Expression', ['expression']]])];
  const rows = new Map();
  for (const label of [...picker.controls.querySelectorAll(':scope > .blp-label')]) {
    const grid = label.nextElementSibling;
    const key = [...grid.classList].find(c => c.startsWith('blp-') && c !== 'blp-grid')?.slice(4) || '';
    const row = h('div', { class: 'bv-look-row is-stacked', 'data-part': key });
    label.before(row); row.append(label, grid); rows.set(key, row);
  }
  const finishRow = picker.controls.querySelector(':scope > .blp-finishes');
  if (finishRow) { finishRow.dataset.part = 'finish'; rows.set('finish', finishRow); }
  if (expressionRow) { expressionRow.dataset.part = 'expression'; rows.set('expression', expressionRow); }
  const hint = h('p', { class: 'bv-faint bv-look-hint' });
  const paintHint = () => {
    const three = !!mascot()?.matches?.('[finish="soft3d"],[finish="fluffy"],[finish="clay"],[finish="glass"],[finish="plush"]');
    hint.textContent = three ? 'Drag to turn it · double-click to face front' : '';
  };
  let section = 'body';
  const sectionSwitch = h('div', { class: 'bv-seg bv-look-sections', role: 'tablist', 'aria-label': 'Look parts' }, SECTIONS.map(([id, label]) =>
    h('button', { type: 'button', role: 'tab', class: 'rd-press', 'data-section': id, 'aria-selected': String(id === section), text: label, onclick: () => showSection(id) })));
  function showSection(id) {
    section = id;
    const parts = SECTIONS.find(s => s[0] === id)?.[2] || [];
    sectionSwitch.querySelectorAll('[role="tab"]').forEach(n => { const on = n.dataset.section === id; n.setAttribute('aria-selected', String(on)); n.tabIndex = on ? 0 : -1; });
    for (const [key, row] of rows) row.classList.toggle('is-off', !parts.includes(key));
  }
  sectionSwitch.addEventListener('keydown', event => {
    const ids = SECTIONS.map(s => s[0]), at = ids.indexOf(section);
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: ids.length - 1 }[event.key];
    if (next == null) return;
    event.preventDefault(); const id = ids[(next + ids.length) % ids.length]; showSection(id); sectionSwitch.querySelector(`[data-section="${id}"]`)?.focus();
  });
  picker.controls.addEventListener('click', () => queueMicrotask(paintHint));
  const kipPane = h('div', { class: 'bv-look-pane', 'data-pane': 'kip' }, [h('div', { class: 'bv-look-preview' }, [picker.preview, caption, hint]),
    h('div', { class: 'bv-look-controls' }, [sectionSwitch, h('div', { class: 'bv-look-parts' }, [picker.controls, expressionRow])])]);
  showSection('body'); paintHint();
  const foot = h('div', { class: 'bv-look-foot' });
  const picturePane = h('div', { class: 'bv-look-pane', 'data-pane': 'picture', hidden: '' });
  const note = h('span', { class: 'bv-faint bv-look-note' });
  const cancel = h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'cancel', text: 'Cancel' });
  const save = h('button', { type: 'button', class: 'bv-btn is-gold rd-press', 'data-action': 'save' }, [icon('check', { size: 14 }), 'Save']);
  foot.append(note, cancel, save);
  const paintDirty = () => { note.textContent = dirty ? 'Changes are not saved yet.' : ''; };

  const tabs = draft ? null : h('div', { class: 'bv-seg bv-look-tabs', role: 'tablist', 'aria-label': 'Look' }, [['kip', 'Kip look'], ['picture', 'Picture']].map(([id, label]) =>
    h('button', { type: 'button', role: 'tab', class: 'rd-press', 'data-view': id, 'aria-selected': String(id === 'kip'), text: label, onclick: () => tab(id) })));
  async function tab(id) {
    tabs.querySelectorAll('[role="tab"]').forEach(n => n.setAttribute('aria-selected', String(n.dataset.view === id)));
    kipPane.hidden = id !== 'kip'; picturePane.hidden = id !== 'picture'; foot.hidden = id !== 'kip';
    if (id === 'picture' && !pictureEditor && avatarCtx) {
      const { mountAvatarEditor } = await import('./botsAvatarEditor.js');
      pictureEditor = mountAvatarEditor(picturePane, { agent, draft: false, ctx: avatarCtx });
    }
  }

  const closeX = h('button', { type: 'button', class: 'bv-icon rd-press', 'aria-label': 'Close' }, [icon('x', { size: 16 })]);
  const sheet = h('div', { class: 'bv-look-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Edit look' }, [
    h('div', { class: 'bv-look-head' }, [h('h2', { text: 'Edit look' }), closeX]), tabs, kipPane, picturePane, foot]);
  const scrim = h('div', { class: 'bv-scrim bv-look-scrim' }, [sheet]);
  document.body.append(scrim);
  showExpression(expression || 'idle');
  paintDirty();

  function close() {
    try { pictureEditor?.destroy?.(); } catch { /* going */ }
    scrim.remove(); document.removeEventListener('keydown', onKey, true);
    if (opener?.isConnected) opener.focus?.();
  }
  const onKey = event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  scrim.addEventListener('click', event => { if (event.target === scrim) close(); });
  closeX.addEventListener('click', close);
  cancel.addEventListener('click', close);
  save.addEventListener('click', async () => {
    save.disabled = true;
    try { await onSave(draft ? { avatar: spec } : { avatar: spec, mascot_expression: expression || null }); close(); }
    catch (error) { note.textContent = error?.message || 'The look could not save. Try again.'; save.disabled = false; }
  });
  queueMicrotask(() => (tabs || sectionSwitch).querySelector('button')?.focus());
  return { close };
}
