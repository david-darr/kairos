// A make in its Library tab (Library Redesign build spec section 3; phase 4a, 2026-12-11): an app, document, diagram or
// code that a chat made, opened from the Library on a desktop. A phone keeps makesGallery.js openMakePage().
//
//   header   the make's name, type, version and when it changed, its owner, "Live editing with others: coming soon", and the
//            one set of make controls (makesPane.js createMakesControls: Preview/Code, "vN of M", Copy, Download or Export,
//            Maximize, Full screen), then Compare, Comments, Versions and Share. Not a second set: the same one a chat's
//            Makes pane mounts, so the two never drift apart (spec section 6).
//   canvas   a dotted canvas with the make on a labelled board, a zoom Select (Fit, 50%, 100%, 200%) and pan (drag the
//            background, or the arrow keys on the focused canvas). The make itself is makesViewer.js mountMake, as in the
//            Makes pane: an app runs in its sandboxed frame, unchanged.
//   drawer   Versions (who, when, Show, Compare, Restore) and Comments (add, resolve, delete), beside the canvas, resizable.
//   compare  two versions side by side, or one over the other with a slider.
//   footer   Ask Kairos: the person's words go to the make's own chat with a make_change reference (core/chat_makes.py),
//            and the change arrives as a new version, cross-faded in, with Undo and "Compare with vN".
//   share    the Share sheet (libraryShareSheet.js).
//
// Every control is a Library component (libraryControls.js); colours are kairos-theme.css tokens (library-make.css).
// Element select, Edit text, Tweak and comment pins are phase 4b (libraryMakeEdit.js), mounted on this view's hooks.
import { api, el } from './api.js';
import { mountMake } from './makesViewer.js';
import { createMakesControls, fadeIn, fullscreenPane } from './makesPane.js';
import { avatarStack, confirmDialog, iconButton, resizeHandle, select, textArea, textButton, textField, themedScroll,
  toast, tooltip, segmented, slider } from './libraryControls.js';
import { relativeTime } from './vaultStore.js';
import { go } from './mobileShared.js';
import { openShareSheet } from './libraryShareSheet.js';
import { mountMakeEdit } from './libraryMakeEdit.js';
import { restorePath, stepWords, versionTags } from './makesSideCardModel.js';
import { deliverableKind, revisionName } from './chatDeliverableModel.js';

const TYPE_NAMES = { app: 'App', document: 'Document', diagram: 'Diagram', code: 'Code' };
// Each type's board: the size the make is drawn at on the canvas (it scrolls inside when it is taller).
export const BOARDS = { app: [1280, 800], document: [860, 1100], diagram: [1000, 720], code: [960, 760] };
const ZOOMS = [{ value: 'fit', text: 'Fit' }, { value: '0.5', text: '50%' }, { value: '1', text: '100%' }, { value: '2', text: '200%' }];
const PAN_STEP = 40;
const DRAWER_KEY = 'kairos:library-make-drawer';
const readWidth = () => { try { const n = Number(localStorage.getItem(DRAWER_KEY)); return n >= 0 && n <= 560 ? n : 320; } catch { return 320; } };
const saveWidth = n => { try { localStorage.setItem(DRAWER_KEY, String(n)); } catch { /* kept for this view only */ } };

// A make drawn read-only in `host` at version `n` (Compare's other side). Returns its dispose.
function mountStill(host, makeId, n) {
  const controller = new AbortController();
  const content = el('div', { class: 'artifact-preview lib-make-still-content' });
  const body = el('div', { class: 'artifact-tab-panel lib-make-still' }, [content]);
  host.replaceChildren(body);
  // readOnly: an app shown here gets no storage (review 4a S9), so an older version cannot rewrite the make's data.
  const tab = { url: `/makes/${makeId}`, name: 'Make', controller, container: body, content, title: el('span'), badge: el('span'), detail: el('span'), startVersion: n, readOnly: true };
  mountMake(tab, {});
  return () => controller.abort();
}

/**
 * Open make `makeId` in `host`. options: version (to open at), onTitle(text), onType(type), onBack(), onMakeId(id) for a
 * duplicate. Returns { dispose, view } (view: the hooks phase 4b's editing mounts on).
 */
export async function openLibraryMake(host, makeId, { version = null, onTitle, onType, onBack, onOpenMake, signal: closing } = {}) {
  const controller = new AbortController();
  const signal = controller.signal;
  const cleanups = [];
  // The Library closes the tab through `closing`, at once (review 4a M1): a make in full screen leaves <body> before its
  // host is replaced, and a make still loading never calls onBack afterwards.
  closing?.addEventListener('abort', () => dispose(), { once: true });
  const named = n => revisionName(deliverableKind(meta?.type), n);
  let meta = null, chatTitle = null, drawer = null, compare = null, zoom = 'fit', scale = 1, tx = 0, ty = 0, asking = null;

  // -- the header ---------------------------------------------------------------------------------------------------
  const back = textButton({ label: 'All makes', kind: 'quiet', iconName: 'chevronLeft', onClick: () => onBack?.() });
  back.classList.add('lib-make-back');
  const title = el('h2', { class: 'lib-make-title', text: 'Make' });
  const detail = el('span', { class: 'lib-make-detail' });
  const badge = el('span', { class: 'lib-make-badge', hidden: true });
  const owner = el('span', { class: 'lib-make-owner' });
  const presence = el('span', { class: 'lib-make-presence', text: 'Live editing with others: coming soon' });

  // The one set of make controls. Here they need no picker, close or row of open makes (the Library's own tab strip is
  // that), and their title= tooltips become the Library's tooltip (spec section 4).
  let fullscreen = null;
  const controls = createMakesControls({
    onView: mode => { content.views?.set(mode); fadeIn(content); },
    onStep: async delta => { await make.step(delta); },
    onCopy: () => copyShown(),
    onMaximize: () => setMaximized(!root.classList.contains('is-maximized')),
    onFullscreen: () => fullscreen?.toggle(),
  });
  controls.picker.hidden = true; controls.close.hidden = true; controls.tabs.hidden = true;
  controls.root.querySelectorAll('[title]').forEach(node => { const text = node.getAttribute('title'); node.removeAttribute('title'); tooltip(node, text); });
  controls.setCopy(true);
  const drawerButton = (iconName, label, kind) => {
    const button = textButton({ label, kind: 'secondary', iconName, onClick: () => toggleDrawer(kind) });
    button.classList.add('lib-make-tool'); button.dataset.drawer = kind; button.setAttribute('aria-pressed', 'false');
    return button;
  };
  const compareButton = textButton({ label: 'Compare', kind: 'secondary', iconName: 'compare', onClick: () => (compare ? closeCompare() : openCompare()) });
  compareButton.classList.add('lib-make-tool', 'lib-make-compare-tool'); compareButton.setAttribute('aria-pressed', 'false');
  const tools = { compare: compareButton, comments: drawerButton('comment', 'Comments', 'comments'), versions: drawerButton('history', 'Versions', 'versions') };
  const shareButton = textButton({ label: 'Share', kind: 'primary', iconName: 'share', onClick: () => share() });
  shareButton.classList.add('lib-make-share'); shareButton.setAttribute('aria-haspopup', 'dialog');
  const extraTools = el('div', { class: 'lib-make-extra-tools' });
  const header = el('header', { class: 'lib-make-head' }, [
    el('div', { class: 'lib-make-identity' }, [back, el('div', { class: 'lib-make-name' }, [el('div', { class: 'lib-make-title-line' }, [title, badge]), detail]),
      el('div', { class: 'lib-make-people' }, [owner, presence])]),
    el('div', { class: 'lib-make-tools' }, [controls.switchNode, controls.stepper, el('span', { class: 'lib-make-spacer' }), controls.root,
      extraTools, tools.compare, tools.comments, tools.versions, shareButton]),
  ]);
  // createMakesControls puts the switch and stepper in its own bar: here they lead the row, and its bar is empty.
  controls.root.querySelector('.makes-bar')?.remove();

  // -- the canvas ---------------------------------------------------------------------------------------------------
  const content = el('div', { class: 'artifact-preview makes-page-content lib-make-content' });
  const panel = el('div', { class: 'artifact-tab-panel lib-make-panel' }, [content]);
  const boardName = el('strong', { text: 'Make' });
  const boardSize = el('span', { class: 'lib-make-board-size' });
  const board = el('section', { class: 'lib-make-board', 'aria-label': 'Make' }, [el('div', { class: 'lib-make-board-label' }, [boardName, boardSize]), panel]);
  const world = el('div', { class: 'lib-make-world' }, [board]);
  const overlay = el('div', { class: 'lib-make-overlay' });
  const canvas = el('div', { class: 'lib-make-canvas', tabindex: '0', role: 'region', 'aria-label': 'Make canvas. Drag the background or use the arrow keys to pan.' }, [world, overlay]);
  const compareHost = el('div', { class: 'lib-make-compare', hidden: true });
  const stage = el('div', { class: 'lib-make-stage' }, [canvas, compareHost]);
  const drawerBody = themedScroll(el('div', { class: 'lib-make-drawer-body' }));
  const drawerTitle = el('h3', { class: 'lib-make-drawer-title', id: `lib-make-drawer-${makeId}` });
  const drawerClose = iconButton({ iconName: 'close', label: 'Close the drawer', onClick: () => toggleDrawer(null) });
  const drawerNode = el('aside', { class: 'lib-make-drawer', hidden: true, 'aria-labelledby': drawerTitle.id }, [el('div', { class: 'lib-make-drawer-head' }, [drawerTitle, drawerClose]), drawerBody]);
  let drawerWidth = readWidth() || 320;
  const handle = resizeHandle({ label: 'Drawer width', value: drawerWidth, min: 260, max: 560, defaultValue: 320, collapsible: false, edge: 'end',
    onChange: size => { drawerWidth = size; drawerNode.style.width = `${size}px`; saveWidth(size); fit(); } });
  handle.hidden = true;
  drawerNode.style.width = `${drawerWidth}px`;
  const body = el('div', { class: 'lib-make-body' }, [stage, handle, drawerNode]);

  // -- the footer: zoom and Ask Kairos ---------------------------------------------------------------------------------
  const zoomSelect = select({ label: 'Zoom', options: ZOOMS, value: 'fit', className: 'lib-make-zoom', onChange: value => setZoom(value) });
  const panHelp = el('span', { class: 'lib-make-pan-help', text: 'Drag the canvas to pan' });
  const ask = textField({ label: 'Change this make', placeholder: 'Change this make...', hideLabel: true });
  ask.classList.add('lib-make-ask-field');
  const askButton = textButton({ label: 'Ask Kairos', kind: 'primary', iconName: 'ask', onClick: () => askKairos(ask.value) });
  ask.input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); if (!asking) askKairos(ask.value); } });
  const status = el('span', { class: 'lib-make-status', role: 'status', 'aria-live': 'polite' });
  const after = el('div', { class: 'lib-make-after' });
  const footer = el('footer', { class: 'lib-make-foot' }, [
    el('div', { class: 'lib-make-foot-zoom' }, [el('span', { class: 'lib-make-foot-label', text: 'Zoom' }), zoomSelect, panHelp]),
    el('div', { class: 'lib-make-foot-ask' }, [ask, askButton]),
    el('div', { class: 'lib-make-foot-status' }, [status, after]),
  ]);

  const root = el('article', { class: 'lib-make makes-page', 'data-make-id': makeId, 'aria-labelledby': `lib-make-title-${makeId}` }, [header, body, footer]);
  title.id = `lib-make-title-${makeId}`;
  host.replaceChildren(root);
  fullscreen = fullscreenPane(root, { onChange: on => {
    const button = controls.fullscreen; button.setAttribute('aria-pressed', String(on));
    const label = on ? 'Leave full screen' : 'Full screen';
    button.setAttribute('aria-label', label); button.setTooltip?.(label);
    requestAnimationFrame(fit);
  } });
  // Escape leaves full screen, unless a dialog or popover on top of it takes that Escape (review 4a S5).
  const onKey = event => {
    if (event.key !== 'Escape' || !fullscreen.isOn()) return;
    if (document.documentElement.classList.contains('panel-dialog-open') || document.querySelector('.modal-backdrop, .kc-popover, .kc-menu')) return;
    event.preventDefault(); fullscreen.leave();
  };
  document.addEventListener('keydown', onKey);
  cleanups.push(() => { document.removeEventListener('keydown', onKey); fullscreen.leave(); });

  // -- the make ---------------------------------------------------------------------------------------------------------
  // edit: the frame route adds the element picker (phase 4b, libraryMakeEdit.js), for the make's owner only.
  const tab = { url: `/makes/${makeId}`, name: 'Make', controller, container: panel, content, title: boardName, badge, detail, startVersion: Number(version) || null, edit: true };
  const make = mountMake(tab, {
    onChange: () => sync(),
    onGone: () => { if (signal.aborted) return; toast('That make is no longer available.'); onBack?.(); },
    fixError: report => sendToChat('This app hit an error. Please fix it.', [{ kind: 'make_error', make_id: report.make.id, version: report.version, error: report.error.slice(0, 4000), label: `${report.make.title} v${report.version}` }]),
    draft: () => { toast('This app sent a message. Open its chat to add it to yours.'); return false; },
    onPick: pick => view.onPick?.(pick),
    onPickReady: () => view.onPickReady?.(),
    diagramFrame: (preview, body) => view.diagramFrame?.(preview, body),
  });
  panel.addEventListener('artifact-views', () => sync());

  const view = {
    makeId, root, header, canvas, overlay, board, panel, content, stage, footer, extraTools, signal,
    get make() { return make; }, get meta() { return meta; }, get shown() { return make.shown; }, get scale() { return scale; },
    get chatTitle() { return chatTitle; },
    openDrawer: (kind, title, render) => openDrawerWith(kind, title, render), closeDrawer: () => toggleDrawer(null),
    drawerOpen: () => drawer, setStatus: text => { status.textContent = text; }, askKairos: (text, extra) => askKairos(text, extra),
    onSync: new Set(), onLayout: new Set(), refreshComments: () => { if (drawer === 'comments') renderComments(); },
    addDrawerButton: button => tools.versions.before(button),
    showVersion: n => showVersion(n),
  };

  function sync() {
    meta = make.meta;
    if (!meta) return;
    title.textContent = meta.title; boardName.textContent = meta.title; board.setAttribute('aria-label', meta.title);
    onTitle?.(meta.title); onType?.(meta.type);
    const [w, h] = BOARDS[meta.type] || BOARDS.app;
    board.style.width = `${w}px`; board.style.height = `${h}px`;
    boardSize.textContent = `${w} × ${h}`;
    root.dataset.type = meta.type;
    const v = make.version();
    controls.setVersion(v);
    controls.setView(content.views?.mode ?? null);
    root.classList.toggle('is-code', content.views?.mode === 'code' || meta.type === 'code');
    controls.setDownload(tab.download?.href ? tab.download : null);
    const shownVersion = meta.versions.find(x => x.n === make.shown);
    detail.textContent = [TYPE_NAMES[meta.type], make.shown ? stepWords(make.shown, meta.latest, deliverableKind(meta.type)) : '', meta.updated ? `Edited ${relativeTime(meta.updated)}` : '',
      shownVersion?.by ? `by ${shownVersion.by}` : ''].filter(Boolean).join(' · ');
    if (!owner.firstChild) owner.append(avatarStack({ people: [{ name: 'You' }], size: 'sm' }));
    compareButton.disabled = meta.versions.length < 2;
    if (drawer === 'versions') renderVersions();
    view.onSync.forEach(fn => fn());
    requestAnimationFrame(() => { if (zoom === 'fit') fit(); else applyTransform(); });
  }

  // -- zoom and pan -------------------------------------------------------------------------------------------------------
  function boardBox() { const [w, h] = BOARDS[meta?.type] || BOARDS.app; return { w, h: h + 28 }; }
  function applyTransform() {
    world.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    root.style.setProperty('--lib-make-zoom', String(scale));
    view.onLayout.forEach(fn => fn());
  }
  function center() {
    const r = canvas.getBoundingClientRect(), b = boardBox();
    tx = Math.round((r.width - b.w * scale) / 2); ty = Math.round(Math.max(24, (r.height - b.h * scale) / 2));
  }
  function fit() {
    if (!canvas.isConnected) return;
    if (zoom === 'fit') {
      const r = canvas.getBoundingClientRect(), b = boardBox();
      if (!r.width || !r.height) return;
      scale = Math.min(1, Math.max(0.05, Math.min((r.width - 64) / b.w, (r.height - 64) / b.h)));
      // A tall page (a document, code) at a size too small to read fits its width instead, from the top: pan or scroll
      // down it, as in a document.
      const reading = meta?.type === 'document' || meta?.type === 'code';
      if (reading && scale < 0.7) scale = Math.min(1, (r.width - 64) / b.w);
      center();
      if (reading && b.h * scale > r.height - 48) ty = 24;
    }
    applyTransform();
  }
  function setZoom(value) {
    zoom = value;
    if (value !== 'fit') { scale = Number(value) || 1; center(); }
    fit();
  }
  const observer = new ResizeObserver(() => { if (zoom === 'fit') fit(); else applyTransform(); });
  observer.observe(canvas);
  cleanups.push(() => observer.disconnect());
  // Drag the background to pan; the board's own body (a frame, a document) keeps its pointer.
  let drag = null;
  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || root.classList.contains('is-code') || event.target.closest('.lib-make-panel, .lib-make-pin, .lib-make-pick, .lib-make-pickbar, button')) return;
    drag = { x: event.clientX, y: event.clientY, tx, ty, id: event.pointerId };
    canvas.setPointerCapture(event.pointerId); canvas.classList.add('is-panning');
  });
  canvas.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    tx = drag.tx + event.clientX - drag.x; ty = drag.ty + event.clientY - drag.y; applyTransform();
  });
  const endDrag = event => { if (drag && event.pointerId === drag.id) { drag = null; canvas.classList.remove('is-panning'); } };
  canvas.addEventListener('pointerup', endDrag); canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('keydown', event => {
    if (event.target !== canvas) return;
    const move = { ArrowLeft: [PAN_STEP, 0], ArrowRight: [-PAN_STEP, 0], ArrowUp: [0, PAN_STEP], ArrowDown: [0, -PAN_STEP] }[event.key];
    if (!move) return;
    event.preventDefault();
    const k = event.shiftKey ? 4 : 1;
    tx += move[0] * k; ty += move[1] * k; applyTransform();
  });
  canvas.addEventListener('wheel', event => {
    if (event.target.closest('.lib-make-panel') && !event.ctrlKey) return;
    event.preventDefault();
    if (event.ctrlKey) {
      const r = canvas.getBoundingClientRect(), cx = event.clientX - r.left, cy = event.clientY - r.top;
      const next = Math.min(2, Math.max(0.1, scale * Math.exp(-event.deltaY * 0.002)));
      tx = cx - (cx - tx) * next / scale; ty = cy - (cy - ty) * next / scale; scale = next;
      zoom = 'custom';
    } else { tx -= event.deltaX; ty -= event.deltaY; }
    applyTransform();
  }, { passive: false });

  // -- maximize, copy, share ------------------------------------------------------------------------------------------------
  function setMaximized(on) {
    root.classList.toggle('is-maximized', on);
    host.closest('.library-page')?.classList.toggle('is-make-maximized', on);
    const button = controls.maximize; button.setAttribute('aria-pressed', String(on));
    const label = on ? 'Restore the Library around the make' : 'Maximize the make';
    button.setAttribute('aria-label', label); button.setTooltip?.(label);
    requestAnimationFrame(fit);
  }
  setMaximized(false);
  cleanups.push(() => host.closest('.library-page')?.classList.remove('is-make-maximized'));
  async function copyShown() {
    try { await navigator.clipboard.writeText(String(content.copyText?.() ?? '')); toast('Copied.', 'success'); } catch { toast('Could not copy this make.', 'error'); }
  }
  function share() {
    if (!meta) return;
    openShareSheet({ opener: shareButton, owner: root, make: meta, shown: make.shown, copy: copyShown, download: tab.download,
      exportHref: meta.type === 'app' ? `/api/makes/${makeId}/export?v=${make.shown}` : null });
  }

  // -- the drawer -------------------------------------------------------------------------------------------------------
  function toggleDrawer(kind) {
    if (!kind || drawer === kind) {
      const was = drawer, inside = drawerNode.contains(document.activeElement);
      drawer = null; paintDrawer();
      if (inside) root.querySelector(`.lib-make-tool[data-drawer="${was}"]`)?.focus();
      return;
    }
    if (kind === 'versions') openDrawerWith('versions', 'Versions', renderVersions);
    else if (kind === 'comments') openDrawerWith('comments', 'Comments', renderComments);
    else view.drawers?.[kind]?.();
  }
  function openDrawerWith(kind, text, render) {
    drawer = kind; drawerTitle.textContent = text; render(); paintDrawer();
  }
  function paintDrawer() {
    drawerNode.hidden = !drawer; handle.hidden = !drawer;
    root.querySelectorAll('.lib-make-tool[data-drawer]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.drawer === drawer)));
    view.onSync.forEach(fn => fn());
    requestAnimationFrame(fit);
  }

  function renderVersions() {
    if (!meta) return;
    // Redrawn on every change: the button that had the focus gets it back on its own row (review 4a S8).
    const focused = drawerBody.contains(document.activeElement) ? document.activeElement : null;
    const again = focused ? { n: focused.closest('[data-version]')?.dataset.version, label: focused.textContent } : null;
    const rows = [...meta.versions].reverse().map(v => {
      const shown = v.n === make.shown, latest = v.n === meta.latest;
      const tags = versionTags(v, meta.latest, make.shown);
      const showButton = textButton({ label: 'Show', kind: 'quiet', disabled: shown, onClick: () => showVersion(v.n) });
      const compareThis = textButton({ label: 'Compare', kind: 'quiet', disabled: shown, onClick: () => openCompare(v.n) });
      const restore = textButton({ label: 'Restore', kind: 'quiet', disabled: latest || meta.can_edit === false, onClick: () => restoreVersion(v.n, restore) });
      return el('li', { class: `lib-make-version${shown ? ' is-shown' : ''}`, 'data-version': String(v.n) }, [
        el('div', { class: 'lib-make-version-line' }, [el('strong', { text: v.name ? `${named(v.n)} · ${v.name}` : `Version ${v.n}` }),
          ...tags.map(t => el('span', { class: 'lib-make-tag', text: t }))]),
        el('span', { class: 'lib-make-version-meta', text: [v.by ? `by ${v.by}` : '', relativeTime(v.at), v.bytes ? `${Math.max(1, Math.round(v.bytes / 1024))} KB` : ''].filter(Boolean).join(' · ') }),
        el('div', { class: 'lib-make-version-actions' }, [showButton, compareThis, restore]),
      ]);
    });
    drawerBody.replaceChildren(el('ol', { class: 'lib-make-versions', 'aria-label': 'Versions, newest first' }, rows));
    if (again) {
      const row = drawerBody.querySelector(`[data-version="${again.n}"]`);
      const target = [...(row?.querySelectorAll('button') || [])].find(b => b.textContent === again.label && !b.disabled) || row?.querySelector('button:not(:disabled)') || drawerClose;
      target.focus({ focusVisible: true });
    }
  }
  async function showVersion(n) {
    const at = meta.versions.findIndex(v => v.n === make.shown), to = meta.versions.findIndex(v => v.n === n);
    if (at < 0 || to < 0) return;
    await make.step(to - at);
  }
  async function restoreVersion(n, button) {
    button.setBusy(true);
    try {
      const result = await api(restorePath(makeId, meta.versions.find(v => v.n === n) || { n }), { method: 'POST', body: '{}' });
      if (result.unchanged) toast(`Version ${n} is the same as the latest.`);
      else { await make.refresh({ version: result.version }); await showVersion(result.version); toast(`Restored version ${n} as version ${result.version}.`, 'success'); }
    } catch (error) { toast(error.message || 'Could not restore that version.', 'error'); } finally { if (button.isConnected) button.setBusy(false); }
  }

  let comments = [], commentFilter = 'open';
  async function loadComments() {
    try { comments = await api(`/api/makes/${makeId}/comments`, { signal, toast: false }); } catch { comments = []; }
    return comments;
  }
  view.comments = () => comments;
  view.loadComments = loadComments;
  view.addComment = async (text, pin = null) => {
    const saved = await api(`/api/makes/${makeId}/comments`, { method: 'POST', body: JSON.stringify({ version: make.shown, text, pin }) });
    comments.push(saved);
    if (drawer === 'comments') view.paintComments?.(); view.onSync.forEach(fn => fn());
    return saved;
  };
  async function renderComments() {
    if (meta?.can_edit === false) { drawerBody.replaceChildren(el('p', { class: 'lib-make-empty', text: 'Only the owner of this make, or an admin, can comment on it.' })); return; }
    const area = textArea({ label: 'Add a comment', placeholder: 'Add a comment on this version...', minRows: 2, maxRows: 6, hideLabel: true,
      onSubmit: () => add.click() });
    const add = textButton({ label: 'Comment', kind: 'primary', onClick: async () => {
      const text = area.textarea.value.trim();
      if (!text) { area.textarea.focus(); return; }
      add.setBusy(true);
      try { await view.addComment(text); area.textarea.value = ''; area.grow(); area.textarea.focus(); } catch (error) { toast(error.message || 'Could not save the comment.', 'error'); } finally { add.setBusy(false); }
    } });
    const filter = segmented({ label: 'Show', value: commentFilter, options: [{ value: 'open', text: 'Open' }, { value: 'resolved', text: 'Resolved' }],
      onChange: value => { commentFilter = value; paintList(); } });
    const list = el('ul', { class: 'lib-make-comments', 'aria-label': 'Comments' });
    drawerBody.replaceChildren(el('div', { class: 'lib-make-comment-new' }, [area, el('div', { class: 'lib-make-comment-new-row' }, [add])]), filter, list);
    function paintList() {
      const shown = comments.filter(c => (commentFilter === 'resolved') === !!c.resolved).sort((a, b) => b.at - a.at);
      if (!shown.length) { list.replaceChildren(el('li', { class: 'lib-make-empty', text: commentFilter === 'resolved' ? 'Nothing resolved yet.' : 'No open comments. Add one above, or pick a part of the make.' })); return; }
      list.replaceChildren(...shown.map(c => {
        const resolve = textButton({ label: c.resolved ? 'Reopen' : 'Resolve', kind: 'quiet', onClick: async () => {
          resolve.setBusy(true);
          try { Object.assign(c, await api(`/api/makes/${makeId}/comments/${c.id}`, { method: 'PATCH', body: JSON.stringify({ resolved: !c.resolved }) })); paintList(); view.onSync.forEach(fn => fn()); }
          catch (error) { toast(error.message, 'error'); resolve.setBusy(false); }
        } });
        const remove = textButton({ label: 'Delete', kind: 'quiet', onClick: async () => {
          if (!await confirmDialog({ title: 'Delete this comment?', message: 'It cannot be brought back.', confirmLabel: 'Delete', danger: true })) return;
          try { await api(`/api/makes/${makeId}/comments/${c.id}`, { method: 'DELETE' }); comments = comments.filter(x => x !== c); paintList(); view.onSync.forEach(fn => fn()); }
          catch (error) { toast(error.message, 'error'); }
        } });
        const where = c.pin ? `${c.pin.name || 'A part'} · ` : '';
        const item = el('li', { class: `lib-make-comment${c.pin ? ' has-pin' : ''}`, 'data-comment': c.id }, [
          el('p', { class: 'lib-make-comment-text', text: c.text }),
          el('span', { class: 'lib-make-comment-meta', text: `${where}on ${named(c.version)} · ${c.by} · ${relativeTime(c.at)}` }),
          el('div', { class: 'lib-make-comment-actions' }, [c.pin && view.showPin ? textButton({ label: 'Show', kind: 'quiet', onClick: () => view.showPin(c) }) : null, resolve, remove].filter(Boolean)),
        ]);
        return item;
      }));
    }
    view.paintComments = () => { if (list.isConnected) paintList(); };
    paintList();
    await loadComments();
    if (drawer === 'comments' && list.isConnected) paintList();
  }

  // -- compare ---------------------------------------------------------------------------------------------------------------
  let compareDispose = [];
  function openCompare(other) {
    if (!meta || meta.versions.length < 2) return;
    closeCompare(true);
    const shownN = make.shown;
    const options = meta.versions.filter(v => v.n !== shownN).map(v => ({ value: String(v.n), text: `Version ${v.n}` })).reverse();
    let left = other && other !== shownN ? other : Number(options.find(o => Number(o.value) < shownN)?.value || options[0].value);
    let mode = 'side';
    const leftHost = el('div', { class: 'lib-make-compare-board' }), rightHost = el('div', { class: 'lib-make-compare-board' });
    const leftCaption = el('figcaption'), rightCaption = el('figcaption', { text: `${named(shownN)} · Showing` });
    const leftPane = el('figure', { class: 'lib-make-compare-pane is-left' }, [leftCaption, leftHost]);
    const rightPane = el('figure', { class: 'lib-make-compare-pane is-right' }, [rightCaption, rightHost]);
    const panes = el('div', { class: 'lib-make-compare-panes', 'data-mode': mode }, [leftPane, rightPane]);
    const range = slider({ label: 'Compare position', value: 50, min: 0, max: 100, step: 1, showValue: false, valueText: v => `${v}% of the newer version`,
      onChange: v => panes.style.setProperty('--lib-make-split', `${v}%`) });
    range.classList.add('lib-make-compare-slider'); range.hidden = true;
    const pick = select({ label: 'Version to compare', options, value: String(left), onChange: value => { left = Number(value); draw(); } });
    const modes = segmented({ label: 'Compare as', value: mode, options: [{ value: 'side', text: 'Side by side' }, { value: 'slider', text: 'Slider' }],
      onChange: value => { mode = value; panes.dataset.mode = value; range.hidden = value !== 'slider'; } });
    const closeButton = textButton({ label: 'Close compare', kind: 'quiet', iconName: 'close', onClick: () => closeCompare() });
    compareHost.replaceChildren(el('div', { class: 'lib-make-compare-bar' }, [el('strong', { text: 'Compare' }), pick, el('span', { text: 'with' }), el('span', { class: 'lib-make-tag', text: named(shownN) }), modes, range, el('span', { class: 'lib-make-spacer' }), closeButton]), panes);
    panes.style.setProperty('--lib-make-split', '50%');
    function draw() {
      compareDispose.forEach(fn => fn());
      leftCaption.textContent = `${named(left)}${meta.versions.find(v => v.n === left)?.by ? ` · by ${meta.versions.find(v => v.n === left).by}` : ''}`;
      compareDispose = [mountStill(leftHost, makeId, left), mountStill(rightHost, makeId, shownN)];
    }
    draw();
    compare = true; compareHost.hidden = false; canvas.hidden = true; compareButton.setAttribute('aria-pressed', 'true');
    closeButton.focus({ focusVisible: false });
  }
  function closeCompare(silent = false) {
    compareDispose.forEach(fn => fn()); compareDispose = [];
    compareHost.replaceChildren(); compareHost.hidden = true; canvas.hidden = false; compare = null;
    compareButton.setAttribute('aria-pressed', 'false');
    if (!silent) { compareButton.focus(); requestAnimationFrame(fit); }
  }
  view.openCompare = openCompare;

  // -- Ask Kairos ------------------------------------------------------------------------------------------------------------
  async function sendToChat(text, references) {
    if (!meta?.session_id) { toast('This make has no chat to send that to.'); return false; }
    const { startTurn, getInFlight } = await import('./chatStream.js');
    if (getInFlight(meta.session_id)?.status === 'processing') { toast('Its chat is still replying. Try again when it is done.'); return false; }
    try { startTurn(meta.session_id, chatTitle || 'Chat', text, [], references); } catch (error) { toast(error.message, 'error'); return false; }
    return true;
  }
  async function askKairos(text, { place = null, name = '' } = {}) {
    text = String(text || '').trim();
    if (!text) { ask.input.focus(); return false; }
    if (!meta) return false;
    const before = meta.latest;
    const sent = await sendToChat(text, [{ kind: 'make_change', make_id: makeId, version: make.shown, ...(place ? { place, name } : {}) }]);
    if (!sent) return false;
    if (!place) ask.value = '';
    asking = { before, from: make.shown };
    askButton.setBusy(true);
    watchTurn(asking);
    status.textContent = `Kairos is changing ${name || meta.title}`;
    root.classList.add('is-asking');
    after.replaceChildren(textButton({ label: 'Open its chat', kind: 'quiet', onClick: () => openChat() }));
    return true;
  }
  function openChat() {
    if (!meta?.session_id) return;
    go('chat', { sessionId: meta.session_id, openMake: makeId, mobileConversation: true });
  }
  // The turn may end with no new version (stopped, failed, or Kairos answered in words): then the wait ends too, and says
  // so (review 4a M2). Polled, as chatStream keeps a turn only while it runs.
  let turnTimer = null;
  function watchTurn(request) {
    clearInterval(turnTimer);
    let idle = 0;
    turnTimer = setInterval(async () => {
      if (asking !== request || signal.aborted) { clearInterval(turnTimer); return; }
      const { getInFlight } = await import('./chatStream.js');
      idle = getInFlight(meta.session_id)?.status === 'processing' ? 0 : idle + 1;
      if (idle < 3) return;
      clearInterval(turnTimer);
      if (asking !== request) return;
      asking = null;
      askButton.setBusy(false); root.classList.remove('is-asking');
      status.textContent = 'Kairos replied without a new version.';
      after.replaceChildren(textButton({ label: 'Open its chat', kind: 'quiet', onClick: () => openChat() }));
    }, 1000);
  }
  cleanups.push(() => clearInterval(turnTimer));
  function changeArrived(n) {
    if (!asking) return;
    const from = asking.from;
    asking = null;
    askButton.setBusy(false); root.classList.remove('is-asking');
    status.textContent = `Version ${n} is ready.`;
    const undo = textButton({ label: 'Undo', kind: 'quiet', onClick: async () => { await restoreVersion(from, undo); after.replaceChildren(); status.textContent = ''; } });
    after.replaceChildren(undo, textButton({ label: `Compare with ${named(from)}`, kind: 'quiet', onClick: () => openCompare(from) }));
  }

  // A new version from the chat (Ask Kairos, Try fixing, the model on its own): the make follows the latest it was on.
  const onChanged = event => {
    const packet = event.detail || {};
    if (packet.makeId !== makeId) return;
    make.refresh(packet).then(() => { if (packet.version && asking && packet.version > asking.before) changeArrived(packet.version); });
  };
  document.addEventListener('kairos:make-changed', onChanged);
  cleanups.push(() => document.removeEventListener('kairos:make-changed', onChanged));

  // The chat's title (for its turn and for "Open its chat"), once.
  api(`/api/makes/${makeId}`, { signal, toast: false }).then(async m => {
    const chat = m.session_id ? await api(`/api/sessions/${m.session_id}`, { signal, toast: false }).catch(() => null) : null;
    chatTitle = chat?.title || null;
  }).catch(() => {});

  function dispose() {
    if (signal.aborted) return;
    fullscreen.leave();
    if (root.parentElement === document.body) root.remove();
    closeCompare(true);
    cleanups.forEach(fn => { try { fn(); } catch { /* keep going */ } });
    controller.abort();
  }
  // Phase 4b's editing, once every hook of the view is in place (it draws the diagram frame, so before the make loads).
  const editing = mountMakeEdit(view);
  cleanups.push(() => editing.dispose());
  await make.ready;
  if (!signal.aborted) sync();
  return { view, dispose, duplicate: onOpenMake };
}
