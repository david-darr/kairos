// A design in its Library tab (2026-12-12; David: "the UI for designs hasn't been updated to match the new UI like for created
// apps"). The frame is the one a make has (libraryMake.js, library-make.css), so the two tabs look and behave alike:
//
//   header   "All makes", the design's name (italic), "Design · v4 · Edited 3 minutes ago · by Claude", the canvas modes
//            (Pan, Select, Comment, Text), then Add board, Fit to format (only for boards from before formats), Focus,
//            Tokens, Comments, Versions, Export, Share, and a "..." menu for the rarely used: the chat that changes the
//            design (and linking another), Build in Forge (admins), Duplicate, Delete to the trash.
//   canvas   the same dotted surface, with the design's own canvas on it (designCanvas.js, shared with the chat's Makes pane):
//            its boards in their own frames, board drag and resize, live updates, the keys. Its own toolbar is not drawn here;
//            these buttons drive the same canvas. Tokens, Comments and Versions open in its side panel, dressed as the make's
//            drawer.
//   footer   Zoom, a "Change this design..." field and Ask Kairos (designComposer.js: selected parts and pinned comments ride
//            along as chips, and the message goes to the design's linked chat), the model of that chat, and what it sends to.
//
// Nothing the old page could do is gone: it is moved, not rewritten. A phone keeps its full-screen page (views/design.js).
import { api, el } from './api.js';
import { mountSharedDesignCanvas } from './sharedDesignCanvas.js';
import { mountDesignComposer } from './designComposer.js';
import { mountDesignModelPicker } from './designModelPicker.js';
import { avatarStack, menuButton, openPopover, select, textButton, toast, tooltip } from './libraryControls.js';
import { segmented } from './kairosParts.js';
import { relativeTime } from './vaultStore.js';
import { openShareSheet } from './libraryShareSheet.js';
import { createMakesControls, fullscreenPane } from './makesPane.js';
import { go, startDesignChat, duplicateDesign, deleteDesign, linkableChats, linkChat, forgeForm } from './designActions.js';

const MODES = [['pan', 'Pan', 'Move around the canvas and arrange boards (H)'], ['select', 'Select', 'Select elements to change in chat (S)'],
  ['comment', 'Comment', 'Pin a comment to an element (C)'], ['text', 'Text', 'Double-click text to edit it (T)']];
const ZOOMS = [{ value: 'fit', text: 'Fit' }, { value: '0.25', text: '25%' }, { value: '0.5', text: '50%' }, { value: '1', text: '100%' }, { value: '2', text: '200%' }];

/**
 * Open design `designId` in `host`. options: onBack(), signal (the Library closing the tab). Returns { dispose, view }.
 */
export async function openLibraryDesign(host, designId, { onBack, signal: closing } = {}) {
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  const cleanups = [];
  closing?.addEventListener('abort', () => dispose(), { once: true });
  let design = null, admin = false, lastBy = { version: null, by: '' }, chosen = null, sessions = [], canvas = null;

  // -- the header ---------------------------------------------------------------------------------------------------
  const back = textButton({ label: 'All makes', kind: 'quiet', iconName: 'chevronLeft', onClick: () => onBack?.() });
  back.classList.add('lib-make-back');
  const title = el('h2', { class: 'lib-make-title', text: 'Design' });
  const detail = el('span', { class: 'lib-make-detail' });
  const owner = el('span', { class: 'lib-make-owner' }, [avatarStack({ people: [{ name: 'You' }], size: 'sm' })]);
  const presence = el('span', { class: 'lib-make-presence', text: 'Live editing with others: coming soon' });

  // The canvas modes. The canvas owns the keys (H, S, C, T) and may refuse a mode (a version being previewed is read only):
  // whichever way the mode changes, this control follows what the canvas says (paint).
  const modes = segmented({ label: 'Canvas mode', value: 'pan', options: MODES.map(([value, text]) => ({ value, text })), onChange: mode => canvas?.setMode(mode) });
  modes.classList.add('lib-design-modes');
  modes.querySelectorAll('button').forEach((button, i) => { button.classList.add('design-mode'); tooltip(button, MODES[i][2]); });

  const tool = (label, iconName, onClick, extra = {}) => {
    const button = textButton({ label, kind: 'secondary', iconName, onClick });
    button.classList.add('lib-make-tool', ...(extra.classes || []));
    if (extra.pressable) button.setAttribute('aria-pressed', 'false');
    if (extra.tip) tooltip(button, extra.tip);
    return button;
  };
  const addBoard = tool('Add board', 'plus', event => canvas?.addBoard(event.currentTarget), { tip: 'Add a board in a format' });
  addBoard.setAttribute('aria-haspopup', 'menu');
  const fitFormat = tool('Fit to format', 'grid', event => canvas?.fitFormatMenu(event.currentTarget), { classes: ['design-fit-format'], tip: 'Put boards made before formats into their nearest natural size' });
  fitFormat.hidden = true; fitFormat.setAttribute('aria-haspopup', 'menu');
  const panelButtons = {
    tokens: tool('Tokens', 'tweak', () => canvas?.togglePanel('tokens'), { pressable: true, tip: 'Design tokens: colours, sizes and the design system' }),
    comments: tool('Comments', 'comment', () => canvas?.togglePanel('comments'), { pressable: true }),
    versions: tool('Versions', 'history', () => canvas?.togglePanel('versions'), { pressable: true }),
  };
  for (const [id, button] of Object.entries(panelButtons)) button.dataset.panel = id;
  const exportButton = tool('Export', 'download', event => canvas?.openExport(event.currentTarget), { classes: ['design-export-btn'], tip: 'Export the design: HTML, PNG, PDF, PowerPoint, Word' });
  exportButton.setAttribute('aria-haspopup', 'menu');
  const shareButton = textButton({ label: 'Share', kind: 'primary', iconName: 'share', onClick: () => share() });
  shareButton.classList.add('lib-make-share'); shareButton.setAttribute('aria-haspopup', 'dialog');
  const more = menuButton({ label: 'More about this design', iconName: 'dots', items: () => moreItems() });
  more.classList.add('lib-design-more');

  const header = el('header', { class: 'lib-make-head' }, [
    el('div', { class: 'lib-make-identity' }, [back, el('div', { class: 'lib-make-name' }, [el('div', { class: 'lib-make-title-line' }, [title]), detail]),
      el('div', { class: 'lib-make-people' }, [owner, presence])]),
    el('div', { class: 'lib-make-tools' }, [modes, el('span', { class: 'lib-make-spacer' }), addBoard, fitFormat, panelButtons.tokens, panelButtons.comments, panelButtons.versions,
      exportButton, shareButton, more]),
  ]);

  // -- the canvas ---------------------------------------------------------------------------------------------------
  const canvasHost = el('div', { class: 'lib-design-canvas' });
  const body = el('div', { class: 'lib-make-body' }, [el('div', { class: 'lib-make-stage' }, [canvasHost])]);

  // -- the footer: zoom, Ask Kairos, the chat's model ------------------------------------------------------------------
  const zoomLabel = el('span', { class: 'lib-design-zoom design-zoom', text: '100%', 'aria-live': 'off' });
  const zoomSelect = select({ label: 'Zoom', options: ZOOMS, value: 'fit', className: 'lib-make-zoom', onChange: value => { if (value === 'fit') canvas?.fit(); else canvas?.zoomTo(Number(value)); } });
  const panHelp = el('span', { class: 'lib-make-pan-help', text: 'Drag the canvas to pan' });
  const askHost = el('div', { class: 'lib-design-ask' });
  const modelHost = el('div', { class: 'design-model-host' });
  const side = el('div', { class: 'lib-make-foot-status lib-design-side' }, [modelHost]);
  const footer = el('footer', { class: 'lib-make-foot lib-design-foot' }, [
    el('div', { class: 'lib-make-foot-zoom' }, [el('span', { class: 'lib-make-foot-label', text: 'Zoom' }), zoomSelect, zoomLabel, panHelp]), askHost, side]);

  const root = el('article', { class: 'lib-make lib-design', 'data-design-id': designId, 'data-type': 'design', 'aria-labelledby': `lib-design-title-${designId}` }, [header, body, footer]);
  title.id = `lib-design-title-${designId}`;
  host.replaceChildren(root);
  host.classList.add('library-design-open');
  cleanups.push(() => host.classList.remove('library-design-open'));
  // Maximize and Full screen are the make's own two buttons (makesPane.js createMakesControls), doing what they do for a make.
  let fullscreen = null;
  const controls = createMakesControls({ onMaximize: () => setMaximized(!root.classList.contains('is-maximized')), onFullscreen: () => fullscreen?.toggle() });
  controls.picker.hidden = true; controls.close.hidden = true; controls.tabs.hidden = true; controls.copy.hidden = true;
  controls.root.querySelectorAll('[title]').forEach(node => { const text = node.getAttribute('title'); node.removeAttribute('title'); tooltip(node, text); });
  controls.root.querySelector('.makes-bar')?.remove();
  header.querySelector('.lib-make-tools').insertBefore(controls.root, exportButton);
  fullscreen = fullscreenPane(root, { onChange: on => {
    const button = controls.fullscreen; button.setAttribute('aria-pressed', String(on));
    const label = on ? 'Leave full screen' : 'Full screen';
    button.setAttribute('aria-label', label); button.setTooltip?.(label);
    requestAnimationFrame(() => canvas?.fit());
  } });
  function setMaximized(on) {
    root.classList.toggle('is-maximized', on);
    host.closest('.library-page')?.classList.toggle('is-make-maximized', on);
    const button = controls.maximize; button.setAttribute('aria-pressed', String(on));
    const label = on ? 'Restore the Library around the design' : 'Maximize the design';
    button.setAttribute('aria-label', label); button.setTooltip?.(label);
  }
  setMaximized(false);
  const onKey = event => {
    if (event.key !== 'Escape' || !fullscreen.isOn()) return;
    if (document.documentElement.classList.contains('panel-dialog-open') || document.querySelector('.modal-backdrop, .kc-popover, .kc-menu')) return;
    event.preventDefault(); fullscreen.leave();
  };
  document.addEventListener('keydown', onKey);
  cleanups.push(() => { document.removeEventListener('keydown', onKey); fullscreen.leave(); host.closest('.library-page')?.classList.remove('is-make-maximized'); });

  // -- chat, model, composer -----------------------------------------------------------------------------------------
  const linked = () => {
    const chat = design?.chats?.find(c => c.id === chosen);
    return chat ? { id: chat.id, title: chat.title || 'Design chat' } : null;
  };
  const picker = mountDesignModelPicker(modelHost, { getSession: linked });
  const sendButton = onClick => {
    const button = textButton({ label: 'Ask Kairos', kind: 'primary', iconName: 'ask', onClick });
    button.classList.add('design-composer-send');
    return button;
  };
  const composer = mountDesignComposer(askHost, {
    getSession: linked, draftKey: designId, placeholder: 'Change this design...', sendButton,
    onStartChat: async () => { await startDesignChat(designId, design?.title || 'Design').catch(() => {}); },
    onOpenChat: () => { const s = linked(); if (s) go('chat', { sessionId: s.id, openDesign: designId, mobileConversation: true }); },
  });
  // What it sends to, and Open chat, sit with the model in the footer's right side.
  side.append(composer.root.querySelector('.design-composer-meta'));

  const shared = mountSharedDesignCanvas(canvasHost, {
    designId,
    onSelection: (item, previous) => composer.setSelection(item, previous),
    onComments: items => { if (!linked()) { toast('Link a chat first, or start a design chat.'); return; } composer.addComments(items); },
    onState: () => paint(),
    onLoaded: data => { design = data; onLoaded(data); },
  });
  canvas = shared;
  canvas.root.classList.add('design-canvas-library');
  cleanups.push(() => canvas.root.classList.remove('design-canvas-library'));

  function onLoaded(data) {
    design = data;
    if (!chosen || !data.chats?.some(c => c.id === chosen)) chosen = data.chats?.at(-1)?.id || null;
    composer.update(); picker.update();
    paint();
  }

  // The meta line: "Design · v4 · Edited 3 minutes ago · by Claude". Who made the version is in the versions list.
  async function paintBy(data) {
    if (lastBy.version === data.version) return lastBy.by;
    lastBy = { version: data.version, by: '' };
    const versions = await api(`/api/designs/${encodeURIComponent(designId)}/versions`, { signal, toast: false }).catch(() => []);
    if (signal.aborted) return '';
    lastBy = { version: data.version, by: versions.find(v => v.n === data.version)?.by || versions.at(-1)?.by || '' };
    paint();
    return lastBy.by;
  }
  function paint() {
    if (signal.aborted || !canvas) return;
    const state = canvas.state();
    const data = canvas.design || design;
    if (data) {
      design = data;
      title.textContent = data.title || 'Design';
      const shown = state.preview || data.version;
      detail.textContent = ['Design', data.version ? `v${shown}${state.preview ? ` of ${data.version}` : ''}` : '', data.updated ? `Edited ${relativeTime(data.updated)}` : '',
        lastBy.by && !state.preview ? `by ${lastBy.by}` : ''].filter(Boolean).join(' · ');
      paintBy(data);
    }
    modes.setValue(state.mode);
    fitFormat.hidden = !canvas.canFitFormat();
    for (const [id, button] of Object.entries(panelButtons)) button.setAttribute('aria-pressed', String(state.panel === id));
    const count = canvas.commentCount();
    panelButtons.comments.querySelector('span:not(.kc-icon)').textContent = count ? `Comments (${count})` : 'Comments';
    zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
    shareButton.disabled = !data;
  }
  paint();

  // -- Share --------------------------------------------------------------------------------------------------------------
  // What works today: Export in each format. "Share with this Kairos" is for the shared library's kinds (services/shared_library.py:
  // its "design" is a design system, not a canvas design), so a canvas design is not there yet; People and Link are coming soon.
  function share() {
    if (!design) return;
    openShareSheet({ opener: shareButton, owner: root, make: { id: designId, title: design.title, kind: 'design' }, shown: design.version, kairosSoon: true,
      exports: canvas.exportChoices().map(choice => ({ label: choice.label, ok: choice.ok, run: () => canvas.exportAs(choice.format) })) });
  }

  // -- "..." -----------------------------------------------------------------------------------------------------------------
  function moreItems() {
    const chats = design?.chats || [];
    const items = [{ heading: 'Chat that changes this design' }];
    if (chats.length) items.push(...chats.map(chat => ({ label: chat.title || 'Chat', checked: chat.id === chosen, onSelect: () => chooseChat(chat.id) })));
    else items.push({ note: 'No chat is linked yet.' });
    items.push({ label: 'Link another chat...', onSelect: () => linkMenu() });
    if (!chats.length) items.push({ label: 'Start a design chat', onSelect: () => startDesignChat(designId, design?.title || 'Design').catch(() => {}) });
    items.push({ separator: true });
    items.push({ label: 'Focus on the selected board', meta: 'F', disabled: !Object.keys(design?.boards || {}).length, onSelect: () => { const slug = canvas?.board(); if (slug) canvas.openFocus(slug); } });
    if (admin) items.push({ label: 'Build in Forge...', onSelect: () => buildInForge() });
    items.push({ label: 'Duplicate', onSelect: () => duplicateDesign(designId) },
      { label: 'Delete', danger: true, onSelect: () => deleteDesign(designId, design?.title) });
    return items;
  }
  function chooseChat(id) { chosen = id; composer.update(); picker.update(); }
  async function linkMenu() {
    sessions = sessions.length ? sessions : await linkableChats();
    const rows = sessions.map(s => {
      const row = el('button', { type: 'button', role: 'menuitem', class: 'design-menu-item lib-design-link-row', text: s.title || 'Chat' });
      row.addEventListener('click', async () => {
        pop.close();
        const data = await linkChat(designId, { id: s.id, title: s.title });
        if (data) { design = { ...design, ...data }; chosen = s.id; composer.update(); picker.update(); }
      });
      return row;
    });
    const pop = openPopover(more, el('div', { class: 'lib-design-link-menu', role: 'menu', 'aria-label': 'Link a chat' }, rows.length ? rows : [el('p', { class: 'lib-make-empty', text: 'No other chats to link.' })]),
      { label: 'Link a chat', prefer: 'below', align: 'end' });
  }
  async function buildInForge() {
    const form = await forgeForm(designId, { done: () => pop?.close() });
    if (!form) return;
    const pop = openPopover(more, el('div', { class: 'design-forge-menu lib-design-forge', role: 'group', 'aria-label': 'Build in Forge' }, form.node), { label: 'Build in Forge', prefer: 'below', align: 'end', focus: false });
    form.focus.focus();
  }
  api('/api/auth/status', { signal, toast: false }).then(s => { admin = !!s.is_admin; }).catch(() => {});

  const view = {
    designId, root, header, footer, canvas, composer, picker, signal,
    get design() { return design; },
    hasUnsaved: () => canvas.hasUnsaved(),
  };

  function dispose() {
    if (signal.aborted) return;
    fullscreen?.leave();
    if (root.parentElement === document.body) root.remove();
    cleanups.forEach(fn => { try { fn(); } catch { /* keep going */ } });
    canvas.dispose(); composer.dispose(); picker.dispose();
    lifetime.abort();
  }
  await canvas.ready;
  if (!signal.aborted) paint();
  return { view, dispose };
}
