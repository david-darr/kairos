// Kip's look picker (Kip K5, 2026-12-05), two views of the one right panel (kipPanel.js hosts them):
//   picker  a large live preview with a pencil (opens the editor on this look), an editable name, and a grid of Kairos's eight ready-made
//           looks (one radio group; arrows move and choose) plus a "+" tile that opens Custom. Save is the ONLY thing that writes: the name
//           and the look are staged in the draft until it is pressed (POST /api/front-desk/companion).
//   custom  a description box and Create. With an image connection saved (GET /api/front-desk/look-options) it asks for a picture
//           (POST /api/agents/{id}/avatar-image/generate: the server wraps the words in Kairos's fixed style line, answers with a staged
//           picture, never fetches a URL and keeps the daily limit); the picture is shown round with the gold point on top and applied
//           only by Save, against the snapshot taken when it was asked for (a late picture gets the server's 409 sentence, not the look).
//           With no connection, or the day's limit used up, the keyword matcher (kipLooksModel.js, pure) builds the nearest look from
//           Kip's own parts and says why it chose it.
// The draft ({ name, look }) is kipPanel's, so it survives a trip to the editor and back. Pure helpers: kipLooksModel.js (tested in Node).
import { panelSection, panelButton, panelNote } from './sidePanel.js';
import { PRESETS, presetOf, sameLook, cleanName, cleanDirection, matchLook, DIRECTION_MAX, NAME_MAX } from './kipLooksModel.js';

const messageOf = error => String(error?.message || error).replace(/^\d+:\s*/, '') || 'Could not save. Try again.';

// ctx: shell (the side panel), make (the element helper), art ({ mascot, parts }), kip() (the companion record), shownName(), draft ({ name, look }),
// request/write (api helpers), go(view), saved() (after a successful save: draft cleared, record read back, Details shown), edit() (open the editor on the draft look).
export function createKipLooks(ctx) {
  const { shell, make, art, draft, request, write } = ctx;
  const { mascot, parts } = art;
  let disposed = false, saving = false, problem = '';
  const savedLook = () => mascot.toAjarSpec(ctx.kip().avatar || ctx.kip().look || mascot.KAIROS_SPEC);
  const currentLook = () => (draft.look ? mascot.toAjarSpec(draft.look) : savedLook());
  const currentName = () => (draft.name !== null ? draft.name : ctx.kip().named ? ctx.kip().name || '' : '');
  const names = { colorNames: parts.KIP_COLOR_NAMES, partNames: {} };
  for (const [category, table] of [['eyes', parts.EYE_NAMES], ['glasses', parts.GLASSES_NAMES], ['extra', parts.EXTRA_NAMES], ['texture', parts.TEXTURE_NAMES], ['shape', mascot.AJAR_SHAPE_NAMES]])
    for (const [key, label] of Object.entries(table)) names.partNames[`${category}:${key}`] = label;

  const arrows = (group, pick) => group.addEventListener('keydown', event => {
    const buttons = [...group.querySelectorAll('button:not(:disabled)')];
    const step = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0;
    if (!step && !['Home', 'End'].includes(event.key) || !buttons.length) return;
    event.preventDefault();
    const at = buttons.indexOf(document.activeElement);
    const next = buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (at + step + buttons.length) % buttons.length];
    next.focus(); pick(next.dataset.value);
  });
  const live = (spec, size) => mascot.createMascot({ spec, size, state: 'idle', label: `${ctx.shownName()}, preview`, decorative: false });
  const pop = node => { node.classList.remove('is-pop'); void node.offsetWidth; node.classList.add('is-pop'); };

  // -- The picker -----------------------------------------------------------------------------------------------------------------
  function picker() {
    problem = '';
    const face = live(currentLook(), 140);
    const preview = make('div', { class: 'kp-look-preview kl-preview' }, [face]);
    const pencil = make('button', { type: 'button', class: 'kl-edit rd-press rd-press-round', 'aria-label': 'Edit this look', title: 'Edit this look', 'data-action': 'edit-look', onclick: () => ctx.edit() });
    pencil.append(ctx.pencilIcon?.() || document.createTextNode('Edit'));
    preview.append(pencil);
    const field = make('input', { type: 'text', class: 'kp-field kl-name', id: 'kl-name', maxlength: String(NAME_MAX), autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Name', placeholder: 'Name your Kip', value: currentName() });
    field.addEventListener('input', () => { draft.name = field.value; sync(); });
    field.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); if (!save.disabled) commit(); } });
    const grid = make('div', { class: 'kl-grid' });
    const radios = make('div', { class: 'kl-radios', role: 'radiogroup', 'aria-label': 'Ready-made looks', id: 'kl-looks' });
    for (const item of PRESETS) {
      radios.append(make('button', { type: 'button', class: 'kp-tile kl-tile rd-press', role: 'radio', 'data-value': item.id, 'aria-label': item.name, title: item.name, onclick: () => choose(item.id) }, [
        make('img', { alt: '', width: '56', height: '56', draggable: 'false', src: mascot.mascotUrl(item.look, 'idle', 'iphone') }), make('span', { class: 'kp-tile-name', text: item.name })]));
    }
    arrows(radios, choose);
    const plus = make('button', { type: 'button', class: 'kp-tile kl-tile kl-plus rd-press', 'aria-label': 'Build your own', title: 'Build your own', 'data-action': 'build-own', onclick: () => ctx.go('custom') }, [
      make('span', { class: 'kl-plus-mark', 'aria-hidden': 'true', text: '+' }), make('span', { class: 'kp-tile-name', text: 'Your own' })]);
    grid.append(radios, plus);
    const hint = make('p', { class: 'sp-note kl-hint' });
    const error = make('p', { class: 'sp-note is-error', role: 'alert', hidden: true });
    const save = panelButton('Save', { kind: 'primary', onClick: () => commit() });
    shell.setActions([save]);
    shell.body.replaceChildren(preview, make('div', { class: 'kl-name-row' }, [make('label', { class: 'kl-name-label', for: 'kl-name', text: 'Name' }), field]), grid, hint, error);

    function choose(id) {
      const item = PRESETS.find(entry => entry.id === id);
      if (!item) return;
      draft.look = { ...item.look };
      face.setAttribute('spec', JSON.stringify(mascot.toAjarSpec(draft.look))); pop(preview); sync();
    }
    function dirty() {
      const look = !!draft.look && !sameLook(mascot.toAjarSpec(draft.look), savedLook());
      const typed = draft.name !== null && draft.name.trim() !== (ctx.kip().named ? ctx.kip().name || '' : '');
      return { look, name: typed && draft.name.trim() !== '' };
    }
    function sync() {
      const now = currentLook(), on = presetOf(now);
      for (const button of radios.children) {
        const checked = button.dataset.value === on;
        button.setAttribute('aria-checked', String(checked));
        button.tabIndex = checked || (!on && button === radios.firstElementChild) ? 0 : -1;
      }
      const changed = dirty();
      save.disabled = saving || !(changed.look || changed.name);
      hint.textContent = on ? 'The bite and the gold point stay on every Kip.' : 'This is your own look. Pick a ready-made one to start again, or press the pencil to change it.';
      error.textContent = problem; error.hidden = !problem;
    }
    async function commit() {
      if (saving) return;
      const changed = dirty(), body = {};
      if (changed.name) {
        const cleaned = cleanName(draft.name);
        if (cleaned.error) { problem = cleaned.error; sync(); field.focus(); return; }
        body.name = cleaned.name;
      }
      if (changed.look) body.look = parts.compactLook(mascot.toAjarSpec(draft.look));
      if (!Object.keys(body).length) return;
      saving = true; problem = ''; sync();
      try { await write('/api/front-desk/companion', 'POST', body); saving = false; await ctx.saved(); }
      catch (failure) { saving = false; problem = messageOf(failure); if (!disposed) sync(); }
    }
    sync();
    const onAppearance = () => { for (const [index, item] of PRESETS.entries()) radios.children[index].querySelector('img').src = mascot.mascotUrl(item.look, 'idle', 'iphone'); };
    document.addEventListener('kairos:appearance', onAppearance);
    return { dispose() { document.removeEventListener('kairos:appearance', onAppearance); } };
  }

  // -- Custom -----------------------------------------------------------------------------------------------------------------------
  function custom() {
    let options = null, busy = false, result = null, notice = '';   // result: { kind: 'look', match } or { kind: 'picture', asset_id, snapshot, url }
    const box = make('textarea', { class: 'kp-text kl-describe', id: 'kl-describe', rows: '4', maxlength: String(DIRECTION_MAX), 'aria-label': 'Describe the look', placeholder: 'A sleepy green Kip with spectacles and a quill', 'aria-describedby': 'kl-count' });
    const count = make('p', { class: 'sp-note kl-count', id: 'kl-count', text: `0 / ${DIRECTION_MAX}` });
    const out = make('div', { class: 'kl-result', 'aria-live': 'polite' });
    const create = panelButton('Create', { kind: 'wide', onClick: () => run() });
    create.dataset.action = 'create-look';
    const apply = panelButton('Save', { kind: 'primary', disabled: true, onClick: () => applyPicture() });
    box.addEventListener('input', () => { count.textContent = `${box.value.length} / ${DIRECTION_MAX}`; });
    box.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); run(); } });
    shell.setActions([apply]);
    shell.body.replaceChildren(panelSection('Describe a look', [
      make('p', { class: 'sp-note', text: 'Say what you picture: a colour, a shape, glasses, something to wear. Ctrl+Enter creates it.' }), box, count, create]), out);
    request('/api/front-desk/look-options').then(value => { options = value?.picture || { available: false }; draw(); }).catch(() => { options = { available: false }; draw(); });

    const canPaint = () => !!options?.available && !options.limit_reached;
    function draw() {
      if (disposed) return;
      apply.disabled = busy || result?.kind !== 'picture';
      create.disabled = busy; create.textContent = busy ? 'Making it' : 'Create';
      const parts_ = [];
      if (options && !canPaint()) parts_.push(panelNote(options.available
        ? 'Today\'s picture limit is used up. It resets tomorrow. I will match your words to my own parts instead.'
        : 'Painting a picture needs an image connection, which is set up in Settings. Until then I match your words to my own parts.'));
      if (notice) parts_.push(panelNote(notice, { error: true }));
      if (result?.kind === 'look') {
        const face = live(result.match.look, 120);
        parts_.push(make('div', { class: 'kp-look-preview kl-preview' }, [face]),
          make('p', { class: 'sp-note kl-why', 'data-role': 'why', text: result.match.line }),
          make('div', { class: 'kp-pic-actions' }, [
            panelButton('Use this look', { kind: 'primary', onClick: () => { draft.look = { ...result.match.look }; ctx.go('picker'); } }),
            panelButton('Edit it', { onClick: () => { draft.look = { ...result.match.look }; ctx.edit(); } })]));
      } else if (result?.kind === 'picture') {
        const img = make('img', { class: 'kl-picture-img', alt: `${ctx.shownName()}, new picture`, src: result.url, draggable: 'false' });
        parts_.push(make('div', { class: 'kl-picture', 'data-role': 'picture' }, [img, make('span', { class: 'kl-point', 'aria-hidden': 'true' })]),
          make('p', { class: 'sp-note', text: 'Shown round, with the gold point on top. Save keeps it as my face; the drawn look stays saved under it.' }),
          make('div', { class: 'kp-pic-actions' }, [panelButton('Try again', { onClick: () => { result = null; notice = ''; draw(); box.focus(); } })]));
      }
      out.replaceChildren(...parts_);
    }
    async function run() {
      if (busy) return;
      const asked = cleanDirection(box.value);
      notice = ''; result = null;
      if (asked.error) { notice = asked.error; draw(); box.focus(); return; }
      if (!canPaint()) { result = { kind: 'look', match: matchLook(asked.text, names) }; draw(); return; }
      busy = true; draw();
      try {
        const id = encodeURIComponent(ctx.kip().bot_id);
        const snapshot = (await request(`/api/agents/${id}`))?.avatar_snapshot || '';
        const staged = await write(`/api/agents/${id}/avatar-image/generate`, 'POST', { direction: asked.text, ...(snapshot ? { snapshot } : {}) });
        result = { kind: 'picture', asset_id: staged.asset_id, snapshot: staged.snapshot || snapshot, url: `/api/agents/${id}/avatar-image/${encodeURIComponent(staged.asset_id)}` };
      } catch (failure) {
        // The server's own sentence (the daily limit, an unreachable connection); the words still become a look from Kip's own parts.
        notice = messageOf(failure);
        result = { kind: 'look', match: matchLook(asked.text, names) };
      }
      busy = false; draw();
    }
    async function applyPicture() {
      if (busy || result?.kind !== 'picture') return;
      busy = true; notice = ''; draw();
      const staged = result;
      try {
        await write(`/api/agents/${encodeURIComponent(ctx.kip().bot_id)}/avatar-image`, 'PUT',
          { asset_id: staged.asset_id, shape: 'circle', zoom: 1, focus_x: 0.5, focus_y: 0.5, ...(staged.snapshot ? { expected_snapshot: staged.snapshot } : {}) });
        busy = false; await ctx.saved({ picture: true });
      } catch (failure) { busy = false; result = null; notice = messageOf(failure); if (!disposed) draw(); }
    }
    draw();
    return { dispose() {} };
  }

  return { picker, custom, dispose() { disposed = true; } };
}
