// Designs in Library (vault: Design Canvas (Build Spec); David 2026-10-22
// moved them out of their own tab): Library > Makes lists every design as a
// card among the chats' other makes (makesGallery.js, Makes unit D), and a
// design opens full page inside Library (openDesignPage) on the canvas, with
// its own composer and the model picker for its linked chat. The old Design tab
// and #/design/<id> links redirect to Library > Makes on its Designs filter (app.js).
import { api, el, toast, openPanelDialog } from '../api.js';
import { workspaceConfirm as confirmDialog } from '../workspaceParts.js';
import { mountSharedDesignCanvas as mountDesignCanvas } from '../sharedDesignCanvas.js';
import { mountDesignComposer } from '../designComposer.js';
import { mountDesignModelPicker } from '../designModelPicker.js';
import { mobileOn } from '../mobileShared.js';
import { createMakesPhoneBar, openMakesSheet } from '../makesPane.js';

const go = (tab, options = {}) => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab, ...options } }));
let cleanup = () => {};

// Library calls these (views/library.js): one design open at a time.
export function closeDesign() { cleanup(); }
let openParts = null;  // {canvas, composer} of the design on screen
// Library's leave guard (leaveGuard.js): a comment being written or token
// changes not yet saved are asked about before leaving. (An unsent message is
// kept with the design, as a chat keeps its draft; every other change is
// already saved as a version.)
export async function canLeaveDesign() {
  if (!openParts?.canvas.hasUnsaved()) return true;
  return confirmDialog({ title: 'Leave this design?', message: 'The comment you are writing or your unsaved token changes will be lost.', confirmLabel: 'Leave', danger: false });
}
export function openDesignPage(container, designId, options = {}) { cleanup(); return openDesign(container, designId, options); }

export async function render(container, tabId, options = {}) {
  cleanup();
  if (options.designId) return openDesign(container, options.designId, options);
  go('library', { section: 'designs' });   // the list of designs is Library > Makes (makesGallery.js)
  return () => cleanup();
}

export async function startDesignChat(designId = null, title = 'Design') {
  const result = await api('/api/designs/chat', { method: 'POST', body: JSON.stringify({ design_id: designId, title }) });
  go('chat', { sessionId: result.session_id, openDesign: designId || null, mobileConversation: true });
  return result.session_id;
}

export async function newDesign(button) {
  button.disabled = true;
  try {
    const design = await api('/api/designs', { method: 'POST', body: JSON.stringify({ title: 'Untitled design', frame: 'phone' }) });
    go('library', { section: 'designs', designId: design.id });
  } catch { button.disabled = false; }
}

async function openDesign(container, designId, options) {
  let design = null, sessions = [], admin = false;
  const back = el('button', { type: 'button', class: 'btn quiet design-back', text: 'All designs', 'aria-label': 'All designs, in Library',
    onclick: () => go('library', { section: 'designs' }) });
  const chatPick = el('select', { 'aria-label': 'Chat that changes this design' });
  const forge = el('button', { type: 'button', class: 'btn quiet', text: 'Build in Forge', hidden: true, onclick: event => buildInForge(event.currentTarget) });
  const more = el('button', { type: 'button', class: 'btn quiet', text: 'Duplicate', onclick: async () => {
    const copy = await api(`/api/designs/${designId}/duplicate`, { method: 'POST', body: '{}' }).catch(() => null);
    if (copy) go('library', { section: 'designs', designId: copy.id });
  } });
  // Delete moves the design to the account's trash, as Library > Makes does (makesGallery.js trashAct): the desktop
  // shell asks with its own prompt and acts; Recently deleted can restore it for 30 days. Never a hard delete here.
  const remove = el('button', { type: 'button', class: 'btn quiet danger', text: 'Delete', onclick: async () => {
    const { trashAct } = await import('../makesGallery.js');
    const done = await trashAct({ action: 'delete', kind: 'design', id: designId });
    if (!done) return;
    toast(`${design?.title || 'The design'} moved to Recently deleted. You can restore it there for 30 days.`);
    go('library', { section: 'designs' });
  } });
  const modelHost = el('div', { class: 'design-model-host' });
  const header = el('div', { class: 'design-page-header' }, [back, el('span', { class: 'design-spacer' }),
    el('label', { class: 'design-chat-pick' }, [el('span', { class: 'meta', text: 'Chat' }), chatPick]), modelHost, forge, more, remove]);
  const controls = el('div', { class: 'design-page-options' });
  // Keep the model picker on the page when phone-only options move into a sheet.
  controls.append(header.querySelector('.design-chat-pick'), forge, more, remove);
  const optionsButton = el('button', { type: 'button', class: 'btn workspace-phone-only workspace-round', text: '…', 'aria-label': 'Design options', onclick: () => {
    const dialog = openPanelDialog({ title: 'Design options', body: controls, owner: container, opener: optionsButton,
      onClose: () => header.append(controls) });
    dialog.panel.dataset.view = 'library';
  } });
  header.append(optionsButton, controls);
  const canvasHost = el('div', { class: 'design-page-canvas' });
  const composerHost = el('div', { class: 'design-page-composer' });
  const identity = el('div', { class: 'design-page-identity' });
  header.insertBefore(identity, header.children[1]);
  // A phone (600px and under) shows the design full screen under floating pills, as the chat's Makes pane does (makesPane.js, 2026-12-07).
  const phone = createMakesPhoneBar({ picker: false,
    onClose: () => go('library', { section: 'designs' }),
    onComments: () => canvas.togglePanel('comments'),
    onVersions: () => canvas.togglePanel('versions'),
    onZoom: direction => { if (!direction) canvas.fit(); else canvas.zoomTo(canvas.state().zoom * (direction > 0 ? 1.25 : 0.8)); paintPhone(); },
    onShare: anchor => openMakesSheet({ title: 'Share and export', kind: 'share', opener: anchor, note: design?.title || '', empty: 'Nothing to export yet.',
      rows: canvas.exportChoices().map(choice => ({ id: `export-${choice.format}`, text: choice.label, hint: choice.ok ? '' : 'Needs the Kairos desktop app', disabled: !choice.ok,
        run: () => canvas.exportAs(choice.format) })) }),
    onMore: anchor => {
      const listed = canvas.state().view === 'list';
      openMakesSheet({ title: 'More', kind: 'more', opener: anchor, rows: [
        { id: 'versions', text: 'Version history', run: () => canvas.togglePanel('versions') },
        { id: 'canvas', text: listed ? 'Show the canvas' : 'Show the board list', hint: listed ? 'Pan and pinch to zoom' : '', run: () => { canvas.setView(listed ? 'canvas' : 'list'); paintPhone(); } },
        { id: 'fit', text: 'Fit all boards', run: () => { canvas.setView('canvas'); canvas.fit(); paintPhone(); } },
        { id: 'board', text: 'Add a board', run: () => canvas.addBoard() },
        { id: 'tokens', text: 'Tokens', run: () => canvas.togglePanel('tokens') },
        { id: 'options', text: 'Design options', hint: 'Its chat, Duplicate, Delete', run: () => optionsButton.click() },
      ] });
    },
  });
  // The canvas can report (onLoaded, onState) while it is still being mounted: nothing to paint until it is there.
  let mounted = null;
  const paintPhone = () => {
    if (!mounted) return;
    const state = mounted.state();
    phone.set({ name: design?.title || 'Design', badge: 'Design', version: design?.version ? `v${state.preview || design.version}` : null, view: null,
      comments: design ? mounted.commentCount() : null, share: !!design, zoom: state.view === 'canvas' ? state.zoom * 100 : null });
  };
  const page = el('div', { class: 'design-page rd-push-in', 'data-design-id': designId }, [phone.root, header, canvasHost, composerHost]);
  page.addEventListener('design-view', () => paintPhone());
  container.replaceChildren(page);
  container.classList.add('library-design-open');
  try { history.replaceState(null, '', `#/library/designs/${designId}`); } catch { /* Not essential. */ }

  const linked = () => {
    const id = chatPick.value;
    return id ? { id, title: chatPick.selectedOptions[0]?.textContent || 'Design chat' } : null;
  };
  // The model of the linked chat (designModelPicker.js): the composer's sends use it.
  const picker = mountDesignModelPicker(modelHost, { getSession: linked });
  const composer = mountDesignComposer(composerHost, {
    getSession: linked, draftKey: designId,
    onStartChat: async () => { await startDesignChat(designId, design?.title || 'Design').catch(() => {}); },
    onOpenChat: () => { const s = linked(); if (s) go('chat', { sessionId: s.id, openDesign: designId, mobileConversation: true }); },
  });
  const canvas = mountDesignCanvas(canvasHost, {
    designId,
    onSelection: (item, previous) => composer.setSelection(item, previous),
    onComments: items => { if (!linked()) { toast('Link a chat first, or start a design chat.'); return; } composer.addComments(items); },
    onState: () => paintPhone(),
    onLoaded: data => { design = data; paintPhone(); identity.replaceChildren(el('h2', { class: 'workspace-phone-only', text: 'Library' }), el('strong', { text: data.title }), el('small', { text: `Library · v${data.version}` })); paintChats(data); },
  });
  openParts = { canvas, composer };
  mounted = canvas; paintPhone();
  cleanup = () => {
    openParts = null;
    canvas.dispose(); composer.dispose(); picker.dispose(); container.classList.remove('library-design-open');
    try { if (/^#\/(design|library\/designs)\//.test(location.hash)) history.replaceState(null, '', location.pathname); } catch { /* Not essential. */ }
    cleanup = () => {};
  };

  function paintChats(data) {
    const linkedChats = data.chats || [];
    const options = [el('option', { value: '', text: linkedChats.length ? 'No chat' : 'No chat linked' }),
      ...linkedChats.map(c => el('option', { value: c.id, text: c.title })),
      el('option', { value: '__link', text: 'Link another chat...' })];
    chatPick.replaceChildren(...options);
    chatPick.value = linkedChats.at(-1)?.id || '';
    composer.update(); picker.update();
  }
  chatPick.addEventListener('change', async () => {
    if (chatPick.value !== '__link') { composer.update(); picker.update(); return; }
    sessions = sessions.length ? sessions : await api('/api/sessions').catch(() => []);
    const menu = el('div', { class: 'design-menu rd-menu-in', role: 'menu', 'aria-label': 'Link a chat' }, sessions.filter(s => !s.forge).slice(0, 30).map(s =>
      el('button', { type: 'button', role: 'menuitem', class: 'design-menu-item', text: s.title || 'Chat', onclick: async () => {
        menu.remove();
        const data = await api(`/api/designs/${designId}/link`, { method: 'POST', body: JSON.stringify({ session_id: s.id }) }).catch(() => null);
        if (data) { design = { ...design, ...data }; paintChats(data); chatPick.value = s.id; composer.update(); picker.update(); toast(`Linked to ${s.title}`, 'success'); }
      } })));
    chatPick.value = design?.chats?.at(-1)?.id || '';
    header.append(menu);
    const off = e => { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('pointerdown', off, true); } };
    document.addEventListener('pointerdown', off, true);
    menu.querySelector('button')?.focus();
  });
  api('/api/auth/status').then(s => { admin = !!s.is_admin; forge.hidden = !admin || mobileOn(); }).catch(() => {});

  // Phase 4: a Forge session with this design linked; it reads the design
  // through design_read and design_tokens and names the board behind each screen.
  async function buildInForge(button) {
    const [projects, models] = await Promise.all([api('/api/forge/projects').catch(() => []), api('/api/models/choices').catch(() => [])]);
    if (!projects.length) { toast('Add a project in Forge first.'); return; }
    const project = el('select', { 'aria-label': 'Project' }, projects.map(p => el('option', { value: p.id, text: p.name })));
    const model = el('select', { 'aria-label': 'Agent' }, models.map(m => el('option', { value: m.id, text: `${m.name} · ${m.model || 'CLI default'}` })));
    const start = el('button', { type: 'button', class: 'btn primary', text: 'Start session', onclick: async () => {
      start.disabled = true;
      try {
        const result = await api(`/api/designs/${designId}/forge`, { method: 'POST', body: JSON.stringify({ project_id: project.value, model_endpoint_id: model.value || null }) });
        menu.remove(); go('forgeSession', { sessionId: result.session_id, initialMessage: result.task });
      } catch { start.disabled = false; }
    } });
    const menu = el('div', { class: 'design-menu design-forge-menu rd-menu-in', role: 'dialog', 'aria-label': 'Build in Forge' }, [
      el('p', { class: 'meta', text: 'A Forge session builds this design in a project, reading its boards and tokens.' }),
      el('label', { class: 'design-field' }, [el('span', { text: 'Project' }), project]),
      el('label', { class: 'design-field' }, [el('span', { text: 'Agent' }), model]), start]);
    header.querySelectorAll('.design-forge-menu').forEach(n => n.remove());
    header.append(menu); project.focus();
    const off = e => { if (!menu.contains(e.target) && e.target !== button) { menu.remove(); document.removeEventListener('pointerdown', off, true); } };
    document.addEventListener('pointerdown', off, true);
  }
  await canvas.ready;
  return () => cleanup();
}
