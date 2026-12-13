import { api, el, toast } from "../api.js";
import { workspaceConfirm as confirmDialog, workspaceEmpty as emptyState } from '../workspaceParts.js';
import { ICONS } from "../icons.js";
import { createVaultExplorer } from "../vaultExplorer.js";
import { createVaultGraph } from "../vaultGraph.js";
import { createVaultStore } from "../vaultStore.js";
import { renderGoogleWorkspace } from "../googleWorkspace.js";
import { renderMicrosoftLibrary } from "../microsoftAccounts.js";
import { registerLeaveGuard } from "../leaveGuard.js";
import { noteRoute } from "../router.js";
import { buildFrame, libraryTabs, forgetLibraryIndex, resyncFrame, libraryAccount, beginFrames, disposeFrame } from '../libraryFrame.js';
import { routeOptions, sectionOf } from '../libraryTabs.js';
import { disclosure, textField, textButton } from '../libraryControls.js';

// Library tab (Phase 7, David's ask 2026-09-01 "let's move on to the next
// stage") — real document storage + bounded keyword search, deliberately
// scoped far lighter than Odysseus's own documents/RAG system (Chroma
// vector DB, embeddings, PDF/Office extraction, versioning). See
// services/documents_service.py's module docstring for the full reasoning.
//
// Library Redesign phase 2 (2026-12-10, build spec 2.1 to 2.3 and 2.5 to 2.7): one frame on every page (a flat header,
// the section tabs Overview, Vault, Makes and Files & sources, and the Library tab strip of open items, libraryFrame.js),
// the Overview (libraryOverview.js) and Files & sources (librarySources.js). Today's Vault, Makes gallery, Documents,
// Google Drive and Microsoft 365 pages are drawn under the same frame. An open item (a Vault note, a make or design, a
// Drive file, a chat's file, a document) is a Library tab (libraryTabs.js), remembered per account across restarts.
// The phone keeps its own section chips and the "All" overview.

let activeSection = null;            // the section page last shown (null: the first visit picks one)
// A section shown in place (its tab, or Library opened on the last one) is a refinement: its address replaces Library's.
function setSection(section) { activeSection = section; noteRoute('library', { section }, { replace: true }); }
let activeVaultView = null;
let docGuard = null;
let tabsModel = null;
let itemCleanup = null;              // the open item view's own cleanup (a Drive or file preview)
let titleObservers = [];             // a make's or design's page naming its tab (followTitle)
let renderSeq = 0;                   // the newest page drawn: an older async draw that finishes late stops
let mood = 'everything';             // Overview's "Show me my ___"
let sourcesFilter = 'all';           // Files & sources' chip
const phoneLibrary = () => window.matchMedia('(max-width: 768px)').matches;
const ID12 = /^[a-f0-9]{12}$/;
const go = (tab, options = {}) => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab, ...options } }));

// The item an address names (a Library tab), or null for a section page.
function itemFromOptions(options) {
  const title = typeof options.itemTitle === 'string' ? options.itemTitle : undefined;
  if (options.section === 'makes' && ID12.test(options.makeId || '')) return { kind: 'make', title, ref: { makeId: options.makeId }, version: options.version };
  if (options.section === 'designs' && options.designId) return { kind: 'design', title, ref: { designId: options.designId }, options };
  if (options.section === 'vault' && options.vaultPath && !options.vaultMode) return { kind: 'note', title: title || noteName(options.vaultPath), ref: { vaultPath: options.vaultPath } };
  if (options.section === 'sources' && options.driveId) return { kind: 'drive', title, ref: { driveId: options.driveId } };
  if (options.section === 'sources' && options.chatId && options.fileName) return { kind: 'file', title: title || options.fileName, ref: { chatId: options.chatId, fileName: options.fileName } };
  if (options.section === 'documents' && ID12.test(options.docId || '')) return { kind: 'doc', title, ref: { docId: options.docId } };
  return null;
}
const noteName = path => String(path).split('/').pop().replace(/\.md$/i, '');

export async function render(container, tabId, options = {}) {
  const unguard = registerLeaveGuard(canLeave), frames = beginFrames();
  tabsModel = await libraryTabs();
  const item = itemFromOptions(options);
  const known = ["all", "overview", "vault", "documents", "sources", "google", "microsoft", "designs", "makes"];
  if (item) await openItem(container, item, { guarded: false });
  else if (options.section === 'vault' && options.vaultMode) await renderVault(container, null, options.vaultMode);
  else if (known.includes(options.section)) await showSection(container, options.section, { type: options.type });
  else {
    // Library opened on its own: the open item comes back (a restart puts back the account's tabs), else the last section.
    const open = tabsModel.active();
    if (open && !phoneLibrary()) await showTab(container, open);
    else await showSection(container, activeSection || (phoneLibrary() ? 'all' : 'overview'));
  }
  return () => { unguard(); docGuard = null; disposeVault(); closeDesignPage(); closeItem(); disposeFrame(frames); };
}

// Every leave asks the page that would lose something: a Vault note being edited, an unsaved document, an open design.
async function canLeave() {
  if (activeVaultView?.canLeave && !await activeVaultView.canLeave()) return false;
  if (docGuard && !await docGuard()) return false;
  // An open design with an unsent message, chips or unsaved token changes (views/design.js).
  if (designModule?.canLeaveDesign && !await designModule.canLeaveDesign()) return false;
  return true;
}

let designModule = null;
let makesModule = null;
// A make's desktop Library tab (libraryMake.js, phase 4) is disposed with the other item views.
let makeTab = null;
function closeDesignPage() { designModule?.closeDesign(); makesModule?.closeMakePage(); makeTab?.dispose(); makeTab = null; }
function closeItem() { itemCleanup?.(); itemCleanup = null; titleObservers.forEach(o => o.disconnect()); titleObservers = []; }

function disposeVault() {
  activeVaultView?.destroy();
  activeVaultView = null;
  microsoftPanel?.destroy();
  microsoftPanel = null;
  closeDesignPage();
  closeItem();
}

// -- Sections and tabs --------------------------------------------------------------------------------------------

// A section page. Desktop "all" is the Overview; the phone's Overview is its "All" list.
async function showSection(container, section, { type } = {}) {
  renderSeq++;
  tabsModel?.deactivate();
  docGuard = null;
  if (section === 'all' || section === 'overview') { if (phoneLibrary()) await renderAll(container); else await renderOverviewPage(container); }
  else if (section === 'vault') await renderVault(container);
  else if (section === 'makes' || section === 'designs') await renderMakes(container, section === 'designs' ? 'design' : type);
  else if (section === 'google') renderGoogle(container);
  else if (section === 'microsoft') renderMicrosoft(container);
  else if (section === 'sources') { if (phoneLibrary()) await renderList(container); else await renderSourcesPage(container); }
  else await renderList(container);
}

// Opens an item as a Library tab (or switches to its tab) and draws it.
// A user's open adds a history entry (Back returns to the page it was opened from); an address being shown replaces.
async function openItem(container, item, { guarded = true } = {}) {
  if (guarded && !await canLeave()) { resyncFrame(); return; }
  const tab = tabsModel.open(item);
  if (!tab) { toast('That item cannot open here.', 'error'); return; }
  await showTab(container, tab, { ...item, push: guarded });
}

// Draws an open tab's item under the frame, with today's view for it.
async function showTab(container, tab, extra = {}) {
  const seq = ++renderSeq;
  docGuard = null;
  // A document routes once it has loaded (renderEditor): a gone document never takes the address.
  if (tab.kind === 'doc') { await renderEditor(container, tab.ref.docId, { push: extra.push }); return; }
  tabsModel.activate(tab.key);
  noteRoute('library', routeOptions(tab), { replace: !extra.push, title: tab.title });
  if (tab.kind === 'note') { await renderVault(container, tab.ref.vaultPath, null, tab.key); activeSection = 'vault'; return; }
  disposeVault();
  const host = el('div', { class: `library-item-host library-item-${tab.kind}` });
  // On a phone an open make or design is its own full page, as before (it has its own back button).
  const chrome = phoneLibrary() ? [] : libraryChrome(container, sectionOf(tab.kind));
  const page = el('div', { class: 'library-page library-item-page' }, [...chrome, host]);
  container.replaceChildren(page);
  const retitle = title => { if (title) tabsModel.setTitle(tab.key, title); };
  if (tab.kind === 'make' && !phoneLibrary()) {
    const { openLibraryMake } = await import('../libraryMake.js');
    if (seq !== renderSeq) return;
    makeTab?.dispose();
    const closing = new AbortController();
    const opened = openLibraryMake(host, tab.ref.makeId, { version: extra.version, onTitle: retitle, signal: closing.signal,
      onType: type => tabsModel.setIcon(tab.key, MAKE_ICON[{ app: 'App', document: 'Document', diagram: 'Diagram', code: 'Code' }[type]]),
      onBack: () => showSection(container, 'makes') });
    makeTab = { dispose: () => closing.abort() };
    await opened.catch(() => {});
  } else if (tab.kind === 'make') {
    makesModule = await import("../makesGallery.js");
    if (seq !== renderSeq) return;
    await makesModule.openMakePage(host, tab.ref.makeId, { version: extra.version });
    followTitle(host, '.makes-page-header h2', retitle);
    // The tab's icon follows the make's type, read from the page's badge once the make loads.
    followTitle(host, '.makes-page-header .makes-badge', type => tabsModel.setIcon(tab.key, MAKE_ICON[type]), false);
  } else if (tab.kind === 'design') {
    designModule = await import("./design.js");
    if (seq !== renderSeq) return;
    await designModule.openDesignPage(host, tab.ref.designId, extra.options || {});
    // The design's own name (its identity's <strong>), not the phone-only "Library" heading beside it.
    followTitle(host, '.lib-design .lib-make-title, .design-page-identity strong, .design-page-header input', retitle);
  } else if (tab.kind === 'drive' || tab.kind === 'file') {
    const { renderDriveTab, renderFileTab } = await import('../librarySources.js');
    if (seq !== renderSeq) return;
    const nav2 = navFor(container, { retitle });
    itemCleanup = (tab.kind === 'drive' ? renderDriveTab : renderFileTab)(host, tab, nav2);
  }
}

// A make's or design's page names itself once it loads: the tab takes that name.
const MAKE_ICON = { Design: 'design', App: 'app', Document: 'file', Diagram: 'diagram', Code: 'code' };
function followTitle(host, selector, retitle, replaces = true) {
  const read = () => { const node = host.querySelector(selector); const text = (node?.value ?? node?.textContent ?? '').trim(); if (text && text !== 'Make' && text !== 'Design') retitle(text); };
  read();
  if (replaces) { titleObservers.forEach(o => o.disconnect()); titleObservers = []; }
  const observer = new MutationObserver(read);
  titleObservers.push(observer);
  observer.observe(host, { subtree: true, childList: true, characterData: true });
  setTimeout(() => observer.disconnect(), 10000);
}

// The page is drawn again on every move: focus that was on the frame's tabs goes back to the new frame's tabs
// (the open tab, else the first; the selected section tab), so a keyboard user keeps their place.
function focusAfter() {
  const at = document.activeElement;
  const strip = !!at?.closest?.('.library-tabstrip'), sections = !!at?.closest?.('.library-sections');
  return () => {
    if (strip) (document.querySelector('.library-tabstrip:not([hidden]) .kc-libtab.is-active .kc-libtab-open')
      || document.querySelector('.library-tabstrip:not([hidden]) .kc-libtab-open[tabindex="0"]'))?.focus();
    else if (sections) document.querySelector('.library-sections [aria-selected="true"]')?.focus();
  };
}

// What the frame and the pages ask for: a section, a tab, a new thing.
function navFor(container, extra = {}) {
  const nav = {
    section: async id => {
      const focus = focusAfter();
      if (!await canLeave()) { resyncFrame(); return; }
      await showSection(container, id);
      focus();
    },
    open: item => openItem(container, item),
    openTab: async key => {
      const tab = tabsModel.list().find(t => t.key === key);
      if (!tab) return;
      const focus = focusAfter();
      if (!await canLeave()) { resyncFrame(); return; }
      await showTab(container, tab, { push: true });
      focus();
    },
    // Returns true: the frame's strip leaves the list to the model (libraryControls.js libraryTabStrip).
    closeTab: key => { nav.closeTabs([key]); return true; },
    closeTabs: async keys => {
      const wasOpen = keys.includes(tabsModel.activeKey());
      const focus = focusAfter();
      if (wasOpen && !await canLeave()) { resyncFrame(); return; }
      const section = wasOpen ? sectionOf(tabsModel.active().kind) : null;
      for (const key of keys) tabsModel.close(key);
      if (!wasOpen) return;
      const next = tabsModel.active();
      if (next) await showTab(container, next);
      else await showSection(container, section === 'makes' ? 'makes' : section);
      focus();
    },
    makeNew: async (type, anchor) => {
      if (type.id === 'design') { designModule = await import('./design.js'); designModule.newDesign(anchor); return; }
      go('chat', { mobileDraft: type.draft || '' });
    },
    newDocument: async () => {
      const doc = await api("/api/documents", { method: "POST", body: JSON.stringify({ title: "Untitled", content: "" }) });
      forgetLibraryIndex();
      await openItem(container, { kind: 'doc', title: 'Untitled', ref: { docId: doc.id } });
    },
    createItems: () => [
      { label: 'New design', iconName: 'design', meta: 'An empty canvas', onSelect: async () => { designModule = await import('./design.js'); designModule.newDesign(document.querySelector('.lib-head-create')); } },
      { label: 'Design with a model', iconName: 'design', meta: 'Describe it in a chat', onSelect: async () => { designModule = await import('./design.js'); designModule.startDesignChat().catch(() => {}); } },
      { label: 'Make something in a chat', iconName: 'make', meta: 'An app, a document, slides', onSelect: () => go('chat', { mobileDraft: '' }) },
      { separator: true },
      { label: 'New document', iconName: 'notes', onSelect: () => nav.newDocument() },
      { label: 'Import a file', iconName: 'upload', meta: '.md or .txt', onSelect: () => importFile(container) },
    ],
    go: (tab, options) => go(tab, options),
    mood: () => mood,
    setMood: value => { mood = value; },
    setSourcesFilter: value => { sourcesFilter = value; },
    ...extra,
  };
  return nav;
}

function libraryChrome(container, current) {
  container.dataset.librarySection = current;
  const sub = current === "vault" ? "Browse and read the notes in your connected Vault."
    : current === "google" ? "Your connected Google Drive, Sheets, and Forms."
    : current === "microsoft" ? "Your connected Microsoft 365 accounts: Outlook mail, calendar, OneDrive and SharePoint."
    : current === "makes" || current === "designs" ? "Everything your chats made: designs, apps, documents, diagrams and code."
    : "A home for your references, drafts, and ideas worth keeping.";
  // The phone's own section chips (it has no section tabs or tab strip).
  const chips = el('nav', { class: 'library-phone-sections workspace-phone-only', 'aria-label': 'Library sections' });
  const nav = navFor(container);
  for (const [id, text] of [['all', 'All'], ['vault', 'Vault'], ['makes', 'Makes'], ['documents', 'Documents'], ['google', 'Drive'], ['microsoft', 'Microsoft']]) {
    const on = current === id || (id === 'makes' && current === 'designs') || (id === 'all' && current === 'overview') || (id === 'documents' && current === 'sources');
    chips.append(el('button', { type: 'button', class: 'btn library-chip', text, 'data-library-section': id, 'aria-pressed': String(on), onclick: () => nav.section(id) }));
  }
  return buildFrame({ current, sub, tabs: tabsModel, nav, phoneChips: chips });
}

async function importFile(container) {
  const picker = el('input', { type: 'file', accept: '.md,.txt', class: 'lib-file-input', tabindex: '-1', hidden: true, 'aria-label': 'Import a file' });
  picker.addEventListener('change', async () => {
    const file = picker.files[0]; picker.remove();
    if (!file) return;
    try {
      const doc = await api('/api/documents/import', { method: 'POST', body: JSON.stringify({ filename: file.name, content: await file.text() }) });
      forgetLibraryIndex();
      await openItem(container, { kind: 'doc', title: doc.title || file.name, ref: { docId: doc.id } });
      toast(`Imported ${file.name}`, 'success');
    } catch (error) { toast(`Import failed: ${error.message}`, 'error'); }
  });
  document.body.append(picker);
  picker.click();
}

// -- Desktop Overview and Files & sources ------------------------------------------------------------------------------

async function renderOverviewPage(container) {
  disposeVault(); setSection('overview');
  const [header, nav] = libraryChrome(container, 'overview');
  const host = el('div', { class: 'library-section-host' });
  container.replaceChildren(el('div', { class: 'library-page library-overview-page' }, [header, nav, host]));
  const { renderOverview } = await import('../libraryOverview.js');
  await renderOverview(host, navFor(container));
}

async function renderSourcesPage(container) {
  disposeVault(); setSection('sources');
  const [header, nav] = libraryChrome(container, 'sources');
  const host = el('div', { class: 'library-section-host' });
  container.replaceChildren(el('div', { class: 'library-page library-sources-page' }, [header, nav, host]));
  const { renderSources } = await import('../librarySources.js');
  await renderSources(host, navFor(container), { filter: sourcesFilter });
}

// -- Today's pages, under the frame ------------------------------------------------------------------------------------

// The phone overview joins existing sources; unavailable sources stay absent.
async function renderAll(container) {
  disposeVault(); setSection('all');
  const [header, tabs] = libraryChrome(container, 'all');
  const searchField = textField({ label: 'Search library', placeholder: 'Search documents, notes, makes…', search: true });
  const search = searchField.input;
  search.dataset.pageSearch = 'true';
  search.classList.add('library-overview-search');
  const vault = el('div');
  const recent = el('div', { class: 'library-recent-list rd-stagger' });
  const picker = el('input', { type: 'file', accept: '.md,.txt', hidden: true, class: 'lib-file-input', tabindex: '-1', 'aria-label': 'Upload a document' });
  picker.addEventListener('change', async () => {
    const file = picker.files[0]; picker.value = '';
    if (!file) return;
    try {
      const doc = await api('/api/documents/import', { method: 'POST', body: JSON.stringify({ filename: file.name, content: await file.text() }) });
      if (wrap.isConnected) await renderEditor(container, doc.id);
      toast(`Imported ${file.name}`, 'success');
    } catch (error) { toast(`Import failed: ${error.message}`, 'error'); }
  });
  const upload = el('button', { type: 'button', class: 'btn workspace-round library-round', 'aria-label': 'Upload a document', onclick: () => picker.click() });
  upload.innerHTML = ICONS.upload; header.append(upload);
  const wrap = el('div', { class: 'view-constrained library-overview' }, [header, picker, searchField, tabs, vault, el('h3', { text: 'Recent' }), recent]);
  container.replaceChildren(wrap);
  const media = window.matchMedia('(max-width: 768px)');
  const restoreDocuments = () => { if (wrap.isConnected && !phoneLibrary()) showSection(container, 'overview'); };
  media.addEventListener('change', restoreDocuments);
  document.addEventListener('kairos:appearance', restoreDocuments);
  const observer = new MutationObserver(() => {
    if (!wrap.isConnected) {
      media.removeEventListener('change', restoreDocuments);
      document.removeEventListener('kairos:appearance', restoreDocuments);
      observer.disconnect();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  const sources = await Promise.allSettled([api('/api/documents'), api('/api/designs'), api('/api/vault/graph'), api('/api/makes/gallery')]);
  if (!wrap.isConnected) return;
  const value = index => sources[index].status === 'fulfilled' ? sources[index].value : null;
  const docs = value(0) || [], designs = value(1) || [], graph = value(2), makes = Array.isArray(value(3)) ? value(3) : [];
  const notes = (graph?.nodes || []).filter(n => n.type !== 'folder');
  if (graph) {
    const map = el('span', { class: 'vault-overview-map', 'aria-hidden': 'true' });
    const links = (graph.edges || []).filter(edge => edge.kind === 'link');
    const ids = [...new Set(links.flatMap(edge => [edge.source, edge.target]))].slice(0, 6);
    const points = new Map(ids.map((id, i) => [id, [28 + (i % 3) * 48, 24 + Math.floor(i / 3) * 48]]));
    // Only draw links returned by the vault; positions are decorative.
    map.innerHTML = `<svg viewBox="0 0 160 100" width="160" height="100">${links.filter(edge => points.has(edge.source) && points.has(edge.target)).map(edge => {
      const [x1, y1] = points.get(edge.source), [x2, y2] = points.get(edge.target);
      return `<path d="M${x1} ${y1}L${x2} ${y2}"/>`;
    }).join('')}${ids.map((id, i) => { const [cx, cy] = points.get(id); return `<circle cx="${cx}" cy="${cy}" r="${i % 2 ? 6 : 9}"/>`; }).join('')}</svg>`;
    vault.append(el('button', { type: 'button', class: 'vault-overview-card library-vault-card', onclick: () => renderVault(container) }, [
      el('span', { class: 'vault-overview-copy' }, [el('small', { text: 'Vault' }), el('strong', { text: `${notes.length} notes` }), el('span', { text: 'Explore your notes' })]), map,
    ]));
  }
  const items = [
    ...docs.map(d => ({ name: d.title, kind: 'MD', meta: 'Document', time: d.updated_at || 0, open: () => renderEditor(container, d.id) })),
    ...designs.map(d => ({ name: d.title, kind: 'DSN', meta: `Design · ${d.boards} boards`, time: d.updated || 0, open: () => openItem(container, { kind: 'design', title: d.title, ref: { designId: d.id } }) })),
    ...makes.map(m => ({ name: m.title, kind: { app: 'APP', document: 'DOC', diagram: 'SVG', code: 'CODE' }[m.type] || 'MAKE', meta: `Make · v${m.latest}`,
      time: m.updated || 0, open: () => openItem(container, { kind: 'make', title: m.title, ref: { makeId: m.id }, version: m.latest }) })),
    ...notes.map(n => ({ name: n.name || n.id, kind: 'MD', meta: 'Vault', time: n.mtime || 0, open: () => renderVault(container, n.id) })),
  ].sort((a, b) => b.time - a.time);
  const draw = () => {
    const query = search.value.trim().toLocaleLowerCase();
    const matches = items.filter(item => item.name.toLocaleLowerCase().includes(query)).slice(0, query ? 50 : 8);
    recent.replaceChildren(...matches.map(item => el('button', { type: 'button', class: 'library-recent-row', onclick: item.open }, [
      el('span', { class: 'library-file-kind', text: item.kind }), el('span', {}, [el('strong', { text: item.name }), el('small', { text: item.meta })]),
    ])));
    if (!matches.length) recent.append(emptyState({ title: query ? 'No matches' : 'Your library starts here', hint: query ? 'Try another title.' : 'Save your first document.',
      actionLabel: query ? 'Clear search' : 'New document', onAction: () => query ? (searchField.value = '', draw()) : renderList(container) }));
  };
  search.addEventListener('input', draw); draw();
}

// Library > Makes (Makes unit D, 2026-11-30): every make from every chat, designs included (makesGallery.js). `type`
// starts its filter: Library > Designs (old links, a design page's back button) opens it on Designs.
async function renderMakes(container, type = 'all') {
  disposeVault();
  setSection(type === 'design' ? "designs" : "makes");
  const [header, tabs] = libraryChrome(container, "makes");
  const host = el("div", { class: "design-home library-section-host" });
  container.replaceChildren(el('div', { class: 'library-page library-makes-page' }, [header, tabs, host]));
  designModule = await import("./design.js");
  makesModule = await import("../makesGallery.js");
  const starts = { onNewDesign: button => designModule.newDesign(button), onDesignChat: () => designModule.startDesignChat().catch(() => {}) };
  await makesModule.renderMakesGallery(host, { type, ...starts });
  const back = el('button', { type: 'button', class: 'btn workspace-phone-only workspace-round library-round', text: '‹', 'aria-label': 'Back to Library', onclick: () => renderAll(container) });
  // The +: a phone (600px and under) gets one sheet to start a design or a make (makesGallery.js openNewMakeSheet, 2026-12-07); wider, a new design.
  const create = el('button', { type: 'button', class: 'btn workspace-phone-only workspace-round library-round makes-new', 'aria-label': 'New design or make', 'aria-haspopup': 'dialog',
    onclick: () => { if (!makesModule.openNewMakeSheet(create, starts)) host.querySelector('.makes-new-design')?.click(); } });
  create.innerHTML = ICONS.plus;
  header.append(back, create);
  header.classList.add('library-designs-header');
}

function renderGoogle(container) {
  disposeVault();
  setSection("google");
  const [header, tabs] = libraryChrome(container, "google");
  // On desktop a file opens as a Library tab; a folder still opens in place.
  const onOpenFile = phoneLibrary() ? null : file => openItem(container, { kind: 'drive', title: file.name, ref: { driveId: file.id } });
  renderGoogleWorkspace(container, header, tabs, { onOpenFile });
}

// Library > Microsoft 365 (2026-12-03): the person's Microsoft accounts and their switches (microsoftAccounts.js).
let microsoftPanel = null;
function renderMicrosoft(container) {
  disposeVault();
  setSection("microsoft");
  const [header, tabs] = libraryChrome(container, "microsoft");
  microsoftPanel = renderMicrosoftLibrary(container, header, tabs);
}

// `mode` (the New chat Vault card's Map and Today pills): open the map, or today's note. `activeKey`: the note's tab.
// On desktop the Vault is three panes whose widths are kept per account; Home and the Map switch the centre pane only.
async function renderVault(container, open = null, mode = null, activeKey = null) {
  disposeVault();
  if (activeKey) { tabsModel?.activate(activeKey); activeSection = 'vault'; }
  else { tabsModel?.deactivate(); setSection("vault"); }
  const seq = ++renderSeq;
  const widths = phoneLibrary() ? null : await vaultPaneWidths();
  if (seq !== renderSeq) return;
  container.replaceChildren();
  const [header, tabs] = libraryChrome(container, "vault");
  // Library Vault Polish (2026-10-22): one header. Home and Map are pills in
  // the Vault's own sidebar head, and both modes share one loaded vault.
  const host = el("div", { class: "library-vault-host" });
  container.append(el("div", { class: "library-vault-page" }, [header, tabs, host]));
  const store = createVaultStore();
  const panes = widths ? { widths: widths.value, onChange: next => widths.save(next) } : null;
  const browse = (path = null, startMode = null) => {
    disposeVault();
    host.dataset.mode = "browse";
    activeVaultView = createVaultExplorer(host, { store, open: path, onMap: (focus, depth, select) => map(focus, depth, select), onNote: noteOpened,
      panes, mode: startMode, onMode: shown => { host.dataset.mode = shown === 'map' ? 'map' : 'browse'; vaultModeShown(shown); } });
  };
  // A phone's map is a page of its own (the desktop's is the explorer's centre pane).
  const map = (focus = null, depth = 1, select = null) => {
    disposeVault();
    host.dataset.mode = "map";
    activeVaultView = createVaultGraph(host, { store, focus, depth, select, onBrowse: path => browse(path) });
  };
  if (mode === 'map') { if (phoneLibrary()) map(); else browse(null, 'map'); }
  else { browse(open); if (mode === 'today') activeVaultView?.openToday?.(); }
}

// Home or the Map in the Vault's centre pane (desktop): no item is open, so no Library tab is; the address follows.
function vaultModeShown(mode) {
  if (phoneLibrary() || !tabsModel) return;
  tabsModel.deactivate();
  activeSection = 'vault';
  noteRoute('library', mode === 'map' ? { section: 'vault', vaultMode: 'map' } : { section: 'vault' }, { replace: true, title: 'Vault' });
}

// The Vault's pane widths for this account (Library Redesign 2.4: remembered per account).
const PANES_KEY = account => `kairos:vault-panes:${String(account || 'local').slice(0, 120)}`;
async function vaultPaneWidths() {
  const account = await libraryAccount().catch(() => 'local');
  let value = null;
  try {
    const saved = JSON.parse(localStorage.getItem(PANES_KEY(account)) || 'null');
    const ok = n => Number.isFinite(n) && n >= 0 && n <= 2000;
    if (saved && ok(saved.left) && ok(saved.right)) value = { left: Math.round(saved.left), right: Math.round(saved.right) };
  } catch { /* nothing saved, or storage unavailable */ }
  return { value: value || {}, save: next => { try { localStorage.setItem(PANES_KEY(account), JSON.stringify({ left: next.left, right: next.right })); } catch { /* storage is optional */ } } };
}

// A note opened inside the Vault explorer (desktop): tree, Recent, search, a link in a note, Links out, Linked from,
// the local graph. Each note is a Library tab of its own, or switches to the tab it already has (David, 2026-12-11:
// opening a note must make a tab, not change the open one). A user's open adds a history entry; the explorer
// drawing the note its tab already shows replaces.
function noteOpened(path, name) {
  if (phoneLibrary() || !tabsModel || !path) return;
  const prev = tabsModel.activeKey();
  const tab = tabsModel.open({ kind: 'note', title: name || noteName(path), ref: { vaultPath: path } });
  if (!tab) return;
  activeSection = 'vault';
  noteRoute('library', routeOptions(tab), { replace: prev === tab.key, title: tab.title });
}

// A list section as a disclosure (the Kairos part that replaced <details>): its count sits in the header.
function section(title, description, icon, body) {
  const glyph = el("span", { class: "library-section-icon", "aria-hidden": "true" });
  glyph.innerHTML = ICONS[icon];
  const part = disclosure({ title, meta: "0", open: true, content: [el('p', { class: 'library-section-line', text: description }), body] });
  part.classList.add('library-section');
  part.button.classList.add('library-section-summary');
  part.button.prepend(glyph);
  const count = part.querySelector('.kc-disclosure-meta');
  count.classList.add('library-count');
  return { node: part, count, open: () => part.setOpen(true) };
}

function fileSize(size) {
  if (size == null) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

// Library > Documents: the Library's own documents and every chat's files, under Files & sources.
async function renderList(container) {
  disposeVault();
  tabsModel?.deactivate();
  setSection("documents");
  container.innerHTML = "";
  const [header, tabs] = libraryChrome(container, "documents");

  const searchField = textField({ label: 'Search documents and chat files', placeholder: "Search documents and chat files...", search: true });
  const searchInput = searchField.input;
  searchInput.dataset.pageSearch = 'true';
  searchField.classList.add('library-document-search');
  const newBtn = textButton({ label: "New document", kind: 'primary', iconName: 'plus' });
  // Plain file input + FileReader (David's ask 2026-09-01) — works
  // identically in the Electron shell and the plain-HTTP web-access path,
  // so import is no longer gated behind window.jarvis (see skillManager.js's
  // matching change and the real "null" bug it fixed there).
  const fileInput = el("input", { type: "file", accept: ".md,.txt", class: 'lib-file-input', tabindex: '-1', hidden: true, 'aria-label': 'Import a file' });
  const importBtn = textButton({ label: "Import a file", kind: 'secondary', iconName: 'upload', onClick: () => fileInput.click() });
  importBtn.classList.add('library-import');
  const importStatus = el("span", { class: "meta", role: 'status' });

  const toolbar = el("div", { class: "library-document-toolbar" }, [searchField, newBtn, importBtn, fileInput, importStatus]);
  const upload = el('button', { type: 'button', class: 'btn workspace-phone-only workspace-round library-round', 'aria-label': 'Upload a document', onclick: () => fileInput.click() });
  upload.innerHTML = ICONS.upload; header.append(upload);

  const grid = el("div", { id: "library-grid", class: "document-grid rd-stagger" });
  const chatFiles = el("div", { class: "library-chat-files rd-stagger" });
  const documentsSection = section("Documents", "Notes and drafts saved to your Library", "notes", grid);
  const filesSection = section("Files by chat", "Attachments and files created in conversations", "chats", chatFiles);
  const openChats = new Set();

  const back = textButton({ label: 'Files & sources', kind: 'quiet', iconName: 'chevronLeft', onClick: () => showSection(container, 'sources') });
  back.classList.add('library-crumb', 'workspace-desktop-only');
  const wrap = el("div", { class: "view-constrained library-view" }, [header, tabs, back, toolbar, documentsSection.node, filesSection.node]);
  container.append(wrap);

  newBtn.addEventListener("click", async () => {
    const doc = await api("/api/documents", { method: "POST", body: JSON.stringify({ title: "Untitled", content: "" }) });
    forgetLibraryIndex();
    await renderEditor(container, doc.id);
  });

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files[0];
    fileInput.value = "";
    if (!file) return;
    const content = await file.text();
    importStatus.textContent = `Importing ${file.name}…`;
    try {
      const doc = await api("/api/documents/import", { method: "POST", body: JSON.stringify({ filename: file.name, content }) });
      importStatus.textContent = "";
      forgetLibraryIndex();
      await renderEditor(container, doc.id);
      toast(`Imported ${file.name}`, "success");
    } catch (e) {
      importStatus.textContent = "";
      toast(`Import failed: ${e.message}`, "error");
    }
  });

  let searchDebounce = null;
  let searchVersion = 0;
  const refresh = async (query) => {
    const version = ++searchVersion;
    const current = () => version === searchVersion && wrap.isConnected;
    await Promise.all([
      refreshGrid(grid, container, query, documentsSection, current),
      refreshChatFileGroups(chatFiles, query, filesSection, openChats, current, container),
    ]);
  };
  searchInput.addEventListener("input", () => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => refresh(searchInput.value.trim()), 200);
  });

  await refresh("");
}

async function refreshChatFileGroups(host, query, section, openChats, current, container) {
  const groups = await api("/api/chat/files/library");
  if (!current()) return;
  host.replaceChildren();
  const wanted = query.toLowerCase();
  let shown = 0;
  for (const group of groups) {
    const files = group.files.filter(file => !wanted
      || group.title.toLowerCase().includes(wanted) || file.name.toLowerCase().includes(wanted));
    if (!files.length) continue;
    shown += files.length;
    const list = el("div", { class: "library-file-list" });
    for (const file of files) {
      const label = file.origin === "attachment" ? "Sent to chat"
        : file.origin === "created" ? "Created by model" : "Generated";
      const kind = file.name.includes(".") ? file.name.split(".").pop().slice(0, 5).toUpperCase() : "FILE";
      const card = el("button", { type: "button", class: "library-file-row document-card",
        disabled: !file.exists,
        // A file opens as a Library tab (its preview, its chat, Download); a phone opens it in its chat as before.
        onclick: async () => {
          if (!phoneLibrary() && /^[a-f0-9]{12}$/.test(group.session_id)) { await openItem(container, { kind: 'file', title: file.name, ref: { chatId: group.session_id, fileName: file.name } }); return; }
          const { switchTab } = await import("../app.js");
          await switchTab("chat", { sessionId: group.session_id });
          const { openArtifact } = await import("../chatContent.js");
          await openArtifact(group.session_id, file.url, file.name, null);
        } }, [
        el("span", { class: "library-file-kind", "aria-hidden": "true", text: kind }),
        el("span", { class: "library-file-copy" }, [
          el("strong", { text: file.name }),
          el("small", { text: file.exists ? [label, fileSize(file.size)].filter(Boolean).join(" · ") : `${label} · No longer available` }),
        ]),
        el("span", { class: "library-row-arrow", "aria-hidden": "true", text: "→" }),
      ]);
      list.append(card);
    }
    const chat = disclosure({ title: group.title, meta: String(files.length), open: !!wanted || openChats.has(group.session_id), content: list,
      onToggle: open => {
        if (wanted) return;
        if (open) openChats.add(group.session_id);
        else openChats.delete(group.session_id);
      } });
    chat.classList.add('library-chat-group');
    chat.button.classList.add('library-chat-summary');
    chat.button.querySelector('.kc-disclosure-title').classList.add('library-chat-title', 'library-chat-heading');
    chat.button.querySelector('.kc-disclosure-meta')?.classList.add('library-count');
    host.append(chat);
  }
  section.count.textContent = String(shown);
  if (wanted && shown) section.open();
  if (!shown) host.append(emptyState({ title: query ? 'No chat files match' : 'No chat files yet',
    hint: 'Files sent to or created in chats will appear here.', actionLabel: 'Open chats',
    onAction: () => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'chat' } })) }));
}

async function refreshGrid(grid, container, query, section, current) {
  const results = query
    ? await api(`/api/documents/search?q=${encodeURIComponent(query)}`)
    : (await api("/api/documents")).map((d) => ({ ...d, snippet: null }));
  if (!current()) return;
  grid.replaceChildren();
  section.count.textContent = String(results.length);
  if (query && results.length) section.open();

  if (results.length === 0) {
    // Grid is a CSS grid — span the empty state across all columns so it
    // centers on the page rather than sitting in the first cell.
    const empty = query
      ? emptyState({ icon: ICONS.search, title: "No documents match", hint: `No documents match "${query}". Chat files are listed below.` })
      : emptyState({
          icon: ICONS.library,
          title: "No documents yet",
          hint: "Keep reference material here — notes, specs, drafts. You can pull any document straight into a chat from the composer's + menu.",
          actionLabel: "Create a document",
          onAction: async () => {
            const doc = await api("/api/documents", { method: "POST", body: JSON.stringify({ title: "Untitled", content: "" }) });
            await renderEditor(container, doc.id);
          },
        });
    empty.style.gridColumn = "1 / -1";
    grid.appendChild(empty);
    return;
  }

  for (const item of results) {
    const meta = query
      ? (item.snippet || "Title match")
      : `Updated ${new Date(item.updated_at * 1000).toLocaleDateString()}`;
    const card = el("button", {
      type: "button", class: "library-document-card document-card",
      onclick: () => renderEditor(container, item.id),
    }, [
      el("span", { class: "library-document-icon", "aria-hidden": "true", text: "▤" }),
      el("span", { class: "library-document-copy" }, [
        el("strong", { text: item.title }),
        el("small", { text: meta }),
      ]),
      el("span", { class: "library-row-arrow", "aria-hidden": "true", text: "→" }),
    ]);
    grid.appendChild(card);
  }
}

// One document, editable: a Library tab of its own (its address is /library/documents?doc=<id>).
async function renderEditor(container, docId, { push = false } = {}) {
  const seq = ++renderSeq;
  let doc;
  try { doc = await api(`/api/documents/${docId}`, { toast: false }); }
  catch {
    if (seq !== renderSeq) return;
    // Gone (deleted elsewhere) or unreadable: its tab closes and Files & sources shows instead.
    toast('That document could not open. It may have been deleted.', 'error');
    tabsModel?.close(`doc:${docId}`);
    await showSection(container, 'sources');
    return;
  }
  if (seq !== renderSeq) return;   // another page was chosen while this one loaded
  disposeVault();
  const tab = ID12.test(docId) ? tabsModel?.open({ kind: 'doc', title: doc.title || 'Untitled', ref: { docId } }) : null;
  if (tab) noteRoute('library', routeOptions(tab), { replace: !push, title: tab.title });
  else tabsModel?.deactivate();
  container.innerHTML = "";

  const backBtn = el("button", { type: 'button', class: "btn library-editor-back", text: "← Back to Library" });
  const titleInput = el("input", { class: 'library-title-input', value: doc.title, 'aria-label': 'Document title' });
  const saveStatus = el("span", { class: "meta", role: 'status' });
  const saveBtn = el("button", { type: 'button', class: "btn library-editor-save", text: "Save" });
  const delBtn = el("button", { type: 'button', class: "btn danger library-editor-delete", text: "Delete" });

  const header = el("div", { class: "view-header library-editor-toolbar" }, [
    el("div", { class: "card-row library-editor-row" }, [backBtn, titleInput]),
    el("div", { class: "card-row library-editor-row" }, [saveStatus, saveBtn, delBtn]),
  ]);

  const contentArea = el("textarea", { class: 'library-editor-text', 'aria-label': 'Document text', text: doc.content });
  contentArea.value = doc.content; // el() sets textContent via "text", but a <textarea>'s live value needs .value too

  const phoneHeader = el('div', { class: 'view-header workspace-phone-only' }, [
    el('div', {}, [el('h2', { text: 'Library' })]),
    el('button', { type: 'button', class: 'btn workspace-round library-round', text: '‹', 'aria-label': 'Back to Library', onclick: () => backBtn.click() }),
  ]);
  const [frameHeader, frameNav] = libraryChrome(container, 'sources');
  frameHeader.classList.add('workspace-desktop-only');
  container.append(el('div', { class: 'library-page library-editor-page' }, [frameHeader, frameNav,
    el("div", { class: "view-constrained library-editor rd-push-in" }, [phoneHeader, header, contentArea])]));

  // Unsaved-changes guard (audit 2026-09-03) — leaving the editor used to
  // silently discard everything typed since the last save.
  const isDirty = () => titleInput.value !== doc.title || contentArea.value !== doc.content;
  const markSaved = () => { Object.assign(doc, { title: titleInput.value, content: contentArea.value }); };
  const confirmLeave = async () => !isDirty() || await confirmDialog({
    title: "Discard unsaved changes?",
    message: `"${titleInput.value.trim() || "Untitled"}" has changes you haven't saved yet.`,
    confirmLabel: "Discard changes",
  });
  docGuard = () => (contentArea.isConnected ? confirmLeave() : true);

  backBtn.addEventListener("click", async () => {
    if (!await confirmLeave()) return;
    docGuard = null;
    renderList(container);
  });

  const save = async () => {
    saveBtn.disabled = true;
    saveStatus.textContent = "Saving…";
    try {
      await api(`/api/documents/${docId}`, {
        method: "PATCH",
        body: JSON.stringify({ title: titleInput.value.trim() || "Untitled", content: contentArea.value }),
      });
      markSaved();
      if (tab) tabsModel.setTitle(tab.key, titleInput.value.trim() || 'Untitled');
      forgetLibraryIndex();
      // Was a permanent "Saved." string that never cleared — now a toast
      // plus a status line that fades on the next edit.
      saveStatus.textContent = "All changes saved";
      toast("Document saved", "success");
    } finally {
      saveBtn.disabled = false;
    }
  };
  saveBtn.addEventListener("click", save);

  // Ctrl+S / Cmd+S saves, matching every real editor.
  contentArea.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); save(); }
  });
  const clearStatus = () => { if (saveStatus.textContent) saveStatus.textContent = ""; };
  contentArea.addEventListener("input", clearStatus);
  titleInput.addEventListener("input", clearStatus);

  delBtn.addEventListener("click", async () => {
    const ok = await confirmDialog({
      title: "Delete this document?",
      message: `"${doc.title || "Untitled"}" will be permanently deleted. This can't be undone.`,
      confirmLabel: "Delete document",
    });
    if (!ok) return;
    await api(`/api/documents/${docId}`, { method: "DELETE" });
    if (tab) tabsModel.close(tab.key);
    forgetLibraryIndex();
    docGuard = null;
    await renderList(container);
    toast("Document deleted", "success");
  });
}
