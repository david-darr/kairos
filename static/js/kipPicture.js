// Kip's custom face (2026-12-04): inside the look editor, David can upload a picture and use it as Kip's face.
// File pick (PNG, JPEG or WebP, up to 10 MB), a crop (drag the picture, zoom, and a shape: circle, rounded, square or Kip's own
// silhouette), a preview at the sizes Kip's face is shown at, Save, and a reset to the drawn look. It is the same picture record
// every bot has (services/bot_avatar_service.py): the file is decoded and checked on the server (SVG, scripts and files that only
// claim to be pictures are refused), kept in this account's own data, and read back only through Kip's own record. The drawn look is
// never touched, so Reset brings it back. Pure helpers: kipSettingsModel.js, botsAvatarEditor.js (framing maths, tested in Node).
import { panelSection, panelButton, panelNote } from './sidePanel.js';
import { PICTURE_TYPES, PICTURE_SHAPES, FACE_SIZES, checkPicture } from './kipSettingsModel.js';

const messageOf = error => String(error?.message || error).replace(/^\d+:\s*/, '') || 'Could not save the picture. Try again.';

// host: where the section goes. kip: () => { id, look, picture } (the companion record). request/write: kipPanel's api helpers.
// onSaved: called after a save or a reset, with the new record read back.
export function mountKipPicture(host, { make, kip, write, request, onSaved, name = () => 'Kip' }) {
  let disposed = false, busy = '', problem = '', staged = null, art = null;  // staged: { framing, fresh } while an upload is being cropped
  const saved = () => kip().picture || null;
  const framingNow = () => staged?.framing || (saved() ? art?.cleanFraming(saved()) : null);
  const root = make('div', { class: 'kp-picture' });
  host.append(root);

  const asKip = framing => ({ id: kip().id, builtin: 'front_desk', avatar: kip().look, avatar_image: framing ? { ...framing } : null });
  const face = (framing, size) => art.agentAvatar(asKip(framing), size, 'idle');

  async function load() {
    const [editor, avatar] = await Promise.all([import('./botsAvatarEditor.js'), import('./agentAvatar.js')]);
    art = { ...editor, agentAvatar: avatar.agentAvatar, framingStyle: avatar.framingStyle };
    if (!disposed) draw();
  }

  async function upload(file) {
    const refusal = checkPicture(file);
    if (refusal) { problem = refusal; draw(); return; }
    busy = 'upload'; problem = ''; draw();
    try {
      const made = await request(`/api/agents/${encodeURIComponent(kip().id)}/avatar-image`, { method: 'POST', headers: { 'Content-Type': file.type }, body: file });
      staged = { fresh: true, framing: art.cleanFraming({ asset_id: made.asset_id, shape: framingNow()?.shape || 'circle', zoom: 1, focus_x: 0.5, focus_y: 0.5 }) };
    } catch (error) { problem = messageOf(error); }
    busy = ''; if (!disposed) draw();
  }
  async function save() {
    const framing = framingNow();
    if (!framing || busy) return;
    busy = 'save'; problem = ''; draw();
    try {
      await write(`/api/agents/${encodeURIComponent(kip().id)}/avatar-image`, 'PUT', art.applyBody(framing));
      staged = null; document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: { agentId: kip().id, source: 'kip' } }));
      await onSaved?.();
    } catch (error) { problem = messageOf(error); }
    busy = ''; if (!disposed) draw();
  }
  async function reset() {
    if (busy) return;
    busy = 'reset'; problem = ''; draw();
    try {
      await write(`/api/agents/${encodeURIComponent(kip().id)}/avatar-image`, 'PUT', { asset_id: null });
      staged = null; document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: { agentId: kip().id, source: 'kip' } }));
      await onSaved?.();
    } catch (error) { problem = messageOf(error); }
    busy = ''; if (!disposed) draw();
  }

  // Changing the crop edits the pictures already drawn (a redraw would drop the drag in progress); a new shape redraws them.
  const stage = next => { staged = { fresh: staged?.fresh || false, framing: next }; };
  function restyle() {
    const framing = framingNow();
    for (const picture of root.querySelectorAll('.agent-avatar-picture')) {
      const image = picture.querySelector('img');
      if (image && framing) Object.assign(image.style, art.framingStyle(framing));
    }
    for (const [name_, value] of [['zoom', framing?.zoom], ['focus_x', framing?.focus_x], ['focus_y', framing?.focus_y]]) {
      const input = root.querySelector(`[data-control="${name_}"]`); if (input && framing) input.value = String(value);
    }
    const apply = root.querySelector('[data-action="save-picture"]'); if (apply) apply.disabled = !staged || !!busy;
  }
  const move = next => { if (!next) return; stage(next); restyle(); const apply = root.querySelector('[data-action="save-picture"]'); if (apply) apply.disabled = !!busy; };

  function stagePreview(framing) {
    const big = make('div', { class: 'kp-pic-stage', 'data-shape': framing.shape, tabindex: '0', role: 'group',
      'aria-label': 'Picture position. Drag it, or use the arrow keys to move it and plus and minus to zoom.' }, [face(framing, 132)]);
    let drag = null;
    big.addEventListener('pointerdown', event => { drag = { x: event.clientX, y: event.clientY, framing: framingNow() }; big.setPointerCapture?.(event.pointerId); });
    big.addEventListener('pointermove', event => { if (drag) move(art.framingForDrag(drag.framing, event.clientX - drag.x, event.clientY - drag.y, big.clientWidth || 132)); });
    const end = () => { drag = null; };
    big.addEventListener('pointerup', end); big.addEventListener('pointercancel', end);
    big.addEventListener('keydown', event => { const next = art.framingForKey(framingNow(), event.key, { shift: event.shiftKey }); if (next) { event.preventDefault(); move(next); } });
    const sizes = make('div', { class: 'kp-pic-sizes', role: 'group', 'aria-label': 'How it looks smaller' }, FACE_SIZES.map(size =>
      make('span', { class: 'kp-pic-size' }, [face(framing, size), make('small', { text: `${size}` })])));
    return [big, sizes];
  }
  function slider(key, label, min, max, step, value) {
    const input = make('input', { type: 'range', min: String(min), max: String(max), step: String(step), 'aria-label': label, 'data-control': key, disabled: !!busy });
    input.value = String(value);
    input.addEventListener('input', () => { const now = framingNow(); if (now) move({ ...now, [key]: Number(input.value) }); });
    return make('label', { class: 'kp-pic-slider' }, [make('span', { text: label }), input]);
  }
  function shapes(framing) {
    const group = make('div', { class: 'kp-tabs kp-pic-shapes', role: 'radiogroup', 'aria-label': 'Picture shape' });
    for (const [value, label] of PICTURE_SHAPES) {
      const on = framing.shape === value;
      const button = make('button', { type: 'button', class: 'kp-tab rd-press', role: 'radio', 'data-value': value, 'aria-checked': String(on), tabindex: on ? '0' : '-1', disabled: !!busy, text: label });
      button.addEventListener('click', () => { stage({ ...framingNow(), shape: value }); draw(); });
      group.append(button);
    }
    group.addEventListener('keydown', event => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]; if (!step) return;
      event.preventDefault();
      const items = [...group.children], at = items.findIndex(item => item.getAttribute('aria-checked') === 'true'), next = items[(at + step + items.length) % items.length];
      next.focus(); next.click();
      group.querySelector('[aria-checked="true"]')?.focus();
    });
    return group;
  }

  function draw() {
    if (disposed) return;
    const framing = art ? framingNow() : null;
    const hadFocus = root.contains(document.activeElement) ? document.activeElement.getAttribute('data-action') : '';
    const input = make('input', { type: 'file', class: 'kp-pic-file', accept: PICTURE_TYPES.join(','), 'aria-label': `Choose a picture for ${name()}`, hidden: true, tabindex: '-1', 'data-control': 'file' });
    input.addEventListener('change', () => { const file = input.files?.[0]; input.value = ''; if (file) upload(file); });
    const parts = [];
    if (!art) parts.push(panelNote('Loading'));
    else {
      if (framing) parts.push(...stagePreview(framing));
      else parts.push(panelNote(`Use your own picture as ${name()}'s face. It shows wherever the face does. The drawn look stays saved under it.`));
      if (framing) parts.push(shapes(framing), slider('zoom', 'Zoom', 1, 3, 0.05, framing.zoom), slider('focus_x', 'Left to right', 0, 1, 0.01, framing.focus_x), slider('focus_y', 'Top to bottom', 0, 1, 0.01, framing.focus_y));
      if (staged?.fresh) parts.push(panelNote('New picture. Move it into place, then save it.'));
      else if (staged) parts.push(panelNote('Changes are not saved yet.'));
      parts.push(make('div', { class: 'kp-pic-actions' }, [
        panelButton(busy === 'upload' ? 'Uploading' : framing ? 'Replace picture' : 'Upload a picture', { kind: framing ? 'chip' : 'wide', disabled: !!busy, onClick: () => input.click() }),
        staged ? panelButton(busy === 'save' ? 'Saving' : 'Save picture', { kind: 'primary', disabled: !!busy, onClick: save }) : null,
        staged ? panelButton('Cancel', { disabled: !!busy, onClick: () => { staged = null; problem = ''; draw(); } }) : null,
        !staged && saved() ? panelButton(busy === 'reset' ? 'Resetting' : 'Use the drawn faces', { disabled: !!busy, onClick: reset }) : null]));
      for (const button of parts.at(-1).querySelectorAll('button')) {
        const label = button.textContent;
        button.dataset.action = label.startsWith('Save') ? 'save-picture' : label.startsWith('Cancel') ? 'cancel-picture' : label.startsWith('Use the') || label.startsWith('Reset') ? 'reset-picture' : 'upload-picture';
      }
      parts.push(panelNote('PNG, JPEG or WebP, up to 10 MB. Nothing leaves your Kairos data.'));
      if (problem) parts.push(panelNote(problem, { error: true }));
    }
    root.replaceChildren(panelSection('Picture', [...parts, input]));
    if (hadFocus) root.querySelector(`[data-action="${hadFocus}"]`)?.focus();
  }
  draw();
  load().catch(() => { if (!disposed) root.replaceChildren(panelSection('Picture', [panelNote('The picture editor could not load. Try again.', { error: true })])); });
  return {
    root,
    // A newer record arrived: draw what is saved, unless a crop is in progress.
    refresh() { if (!staged && !busy) draw(); },
    dispose() { disposed = true; root.remove(); },
  };
}
