// Library > Makes > Shared with you (Share build, 2026-12-13): makes and designs other people shared with you from their
// own Kairos. The server side is routes/shared_with_me_routes.py over core/shared_with_me.py.
//
//   Add a shared item  paste the invite link, Kairos asks their Kairos to email you a code, you enter it, it is added.
//   A card            title, who shared it, view or edit, and "Sharer offline" or "Ended" when so.
//   Opening one       the item in sandboxed frames (no network, never this app's scripts); Refresh, Remove; an editor
//                     also gets Edit, which sends the change back to the sharer as a new version.
import { api, el, toast } from './api.js';
import { openPanelDialog, textButton, textField } from './libraryControls.js';
import { workspaceEmpty as emptyState } from './workspaceParts.js';

const KIND = { app: 'App', document: 'Document', diagram: 'Diagram', code: 'Code' };

function label(item) {
  const what = item.kind === 'design' ? 'Design' : (KIND[item.type] || 'Make');
  const who = item.sharer ? `from ${item.sharer}` : `from ${item.from}`;
  return `${what} · ${who} · ${item.role === 'editor' ? 'Can edit' : 'Can view'}`;
}

function badge(item) {
  if (item.ended) return el('span', { class: 'swm-badge is-ended', text: 'Ended' });
  if (item.offline) return el('span', { class: 'swm-badge is-offline', text: 'Sharer offline' });
  return null;
}

// The list, drawn into the gallery's grid.
export async function drawSharedWithMe(grid, { onChanged } = {}) {
  let items = [];
  try { items = await api('/api/shared-with-me'); } catch (_) { items = null; }
  const add = textButton({ label: 'Add a shared item', kind: 'primary', iconName: 'plus', onClick: event => openAddDialog(event.currentTarget, onChanged) });
  add.classList.add('swm-add');
  if (items === null) {
    grid.replaceChildren(el('p', { class: 'meta', text: 'Shared items could not load. Open Library again to retry.' }));
    return;
  }
  grid.dataset.count = String(items.length);
  if (!items.length) {
    grid.replaceChildren(emptyState({ title: 'Nothing shared with you yet', hint: 'When someone shares a make or a design with you, paste the link from their invitation here. Kairos emails you a code to confirm it is you.',
      actionLabel: 'Add a shared item', onAction: () => openAddDialog(add, onChanged) }));
    return;
  }
  const cards = items.map(item => {
    const open = el('button', { type: 'button', class: 'swm-card-open', 'aria-label': `Open ${item.title}` }, [
      el('span', { class: 'swm-card-title', text: item.title }),
      el('span', { class: 'swm-card-meta', text: label(item) }), badge(item)].filter(Boolean));
    open.addEventListener('click', () => openSharedItem(item.id, open, onChanged));
    return el('div', { class: 'swm-card', role: 'listitem', 'data-shared-id': item.id }, [open]);
  });
  grid.replaceChildren(el('div', { class: 'swm-bar' }, [add]), ...cards);
}

// Paste the link, then the code.
export function openAddDialog(opener, onChanged) {
  const link = textField({ label: 'Invitation link', placeholder: 'https://.../s/...' });
  const note = el('p', { class: 'lib-make-share-note', text: 'Paste the link from the invitation email. Kairos then asks the sharer’s Kairos to email you a 6-digit code.' });
  const code = textField({ label: 'Code from the email', placeholder: '6-digit code' });
  code.hidden = true;
  let pending = null;
  const next = textButton({ label: 'Send me a code', kind: 'primary' });
  const body = el('div', { class: 'swm-add-body' }, [note, link, code]);
  const dialog = openPanelDialog({ title: 'Add a shared item', body, footer: el('div', { class: 'lib-make-share-foot' }, [next]), opener, className: 'swm-add-dialog', initialFocus: link.input });
  next.addEventListener('click', async () => {
    next.setBusy(true);
    try {
      if (!pending) {
        const started = await api('/api/shared-with-me/add', { method: 'POST', body: JSON.stringify({ link: link.value.trim() }) });
        pending = started.pending;
        note.textContent = `A code was emailed to ${started.sent_to}${started.sharer ? ` by ${started.sharer}'s Kairos` : ''}. It works for 10 minutes.`;
        link.setDisabled(true);
        code.hidden = false;
        next.querySelector('span:last-child').textContent = 'Add';
        code.input.focus();
      } else {
        const added = await api('/api/shared-with-me/confirm', { method: 'POST', body: JSON.stringify({ pending, code: code.value.trim() }) });
        toast(`Added "${added.title}" to Shared with you.`);
        dialog.close();
        onChanged?.();
      }
    } catch (_) { /* api() said why */ } finally { next.setBusy(false); }
  });
  return dialog;
}

function frameFor(item) {
  if (item.kind === 'make') {
    return el('iframe', { class: 'swm-frame', title: item.title, src: `/api/shared-with-me/${item.id}/frame`,
      sandbox: item.type === 'app' ? 'allow-scripts' : '', referrerpolicy: 'no-referrer' });
  }
  return el('div', { class: 'swm-boards' }, (item.boards || []).map(board => el('figure', { class: 'swm-board' }, [
    el('figcaption', { text: board.label ? `${board.title} · ${board.label}` : board.title }),
    el('div', { class: 'swm-board-box', style: `aspect-ratio:${board.w}/${board.h};max-width:${board.w}px` }, [
      el('iframe', { title: board.title, src: `/api/shared-with-me/${item.id}/board/${board.slug}`, sandbox: '', referrerpolicy: 'no-referrer',
        style: `width:${board.w}px;height:${board.h}px`, 'data-w': String(board.w) })])])));
}

function fitBoards(root) {
  root.querySelectorAll('.swm-board-box').forEach(box => {
    const frame = box.querySelector('iframe');
    const scale = Math.min(1, box.clientWidth / Number(frame.dataset.w || 800));
    frame.style.transform = `scale(${scale})`;
  });
}

// One item, in a wide dialog.
export async function openSharedItem(id, opener, onChanged) {
  let item;
  try { item = await api(`/api/shared-with-me/${id}/sync`, { method: 'POST', toast: false }); }
  catch (_) { try { item = await api(`/api/shared-with-me/${id}`); } catch (_) { toast('That shared item could not be opened.', 'error'); return null; } }
  const stage = el('div', { class: 'swm-stage' });
  const status = el('p', { class: 'lib-make-share-note swm-status', role: 'status' });
  const paint = () => {
    status.textContent = item.ended ? 'This share has ended. You can still see the last copy, read only.'
      : item.offline ? "The sharer's computer could not be reached. This is the last copy you received." : `${label(item)} · v${item.version ?? '?'}`;
    stage.replaceChildren(frameFor(item));
    requestAnimationFrame(() => fitBoards(stage));
  };
  const refresh = textButton({ label: 'Refresh', kind: 'secondary', onClick: async () => {
    refresh.setBusy(true);
    try { item = await api(`/api/shared-with-me/${id}/sync`, { method: 'POST' }); paint(); } catch (_) { /* shown */ } finally { refresh.setBusy(false); }
  } });
  const remove = textButton({ label: 'Remove', kind: 'secondary', onClick: async () => {
    try { await api(`/api/shared-with-me/${id}`, { method: 'DELETE' }); toast(`Removed "${item.title}".`); dialog.close(); onChanged?.(); } catch (_) { /* shown */ }
  } });
  const edit = item.role === 'editor' && !item.ended ? textButton({ label: 'Edit', kind: 'primary', onClick: () => openEditor() }) : null;
  const onResize = () => fitBoards(stage);
  const dialog = openPanelDialog({ title: item.title, body: el('div', { class: 'swm-viewer' }, [status, stage]), wide: true, opener, className: 'swm-dialog',
    footer: el('div', { class: 'lib-make-share-foot swm-foot' }, [remove, refresh, edit].filter(Boolean)),
    onClose: () => window.removeEventListener('resize', onResize) });
  dialog.panel.dataset.view = 'library';
  window.addEventListener('resize', onResize);
  paint();

  function openEditor() {
    const boards = item.kind === 'design' ? item.boards || [] : [];
    const board = boards[0]?.slug || null;
    const area = el('textarea', { class: 'swm-editor', spellcheck: 'false', 'aria-label': item.kind === 'make' ? 'The make’s content' : 'The board’s HTML' });
    const loadBoard = async slug => {
      const page = await fetch(`/api/shared-with-me/${id}/board/${slug}`).then(r => r.text());
      const body = page.match(/<body>([\s\S]*)<\/body>/);
      area.value = body ? body[1].replace(new RegExp(`/api/shared-with-me/${id}/asset/`, 'g'), 'assets/') : '';
    };
    let chosen = board;
    const pick = boards.length > 1 ? el('select', { class: 'swm-board-pick', 'aria-label': 'Board' }, boards.map(b => el('option', { value: b.slug, text: b.title }))) : null;
    pick?.addEventListener('change', () => { chosen = pick.value; loadBoard(chosen); });
    if (item.kind === 'make') area.value = item.content || ''; else if (chosen) loadBoard(chosen);
    const save = textButton({ label: 'Save', kind: 'primary', onClick: async () => {
      save.setBusy(true);
      try {
        const payload = item.kind === 'make' ? { base_version: item.version, content: area.value } : { base_version: item.version, board: chosen, html: area.value };
        item = await api(`/api/shared-with-me/${id}/edit`, { method: 'POST', body: JSON.stringify(payload) });
        toast(`Saved as v${item.version} for ${item.sharer || 'the sharer'}.`);
        editor.close();
        paint();
      } catch (_) { /* api() said why: a newer version, or the share ended */ } finally { save.setBusy(false); }
    } });
    const editor = openPanelDialog({ title: `Edit ${item.title}`, wide: true, opener: edit, className: 'swm-edit-dialog',
      body: el('div', { class: 'swm-edit' }, [el('p', { class: 'lib-make-share-note', text: `Your change is saved on ${item.sharer || 'the sharer'}'s Kairos as a new version, under your name.` }), pick, area].filter(Boolean)),
      footer: el('div', { class: 'lib-make-share-foot' }, [save]) });
  }
  return dialog;
}
