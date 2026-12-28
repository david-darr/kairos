// Library > Files & sources (Library Redesign build spec 2.6, phase 2, 2026-12-10): the files Kairos made in chats (each
// with the chat it came from), the Library's documents, Google Drive, and Microsoft 365 (Outlook attachments only, never
// mail, per David 2026-12-10; plus OneDrive and SharePoint). Each source shows connected or not connected, and an empty
// state that says how to connect. Today's full Drive and Microsoft 365 pages stay one click away (sections 'google' and
// 'microsoft'). Also the Library tab views of a Drive file and of a chat's file.
//
// Every control is a Kairos part (libraryControls.js); scripts/library-controls-checks.cjs scans this file.
import { FRAME_SCROLLBARS } from './frameScrollbars.js';
import { api, el, toast } from './api.js';
import { textButton, segmented, disclosure, spinner } from './libraryControls.js';
import { libraryIcon as icon, libraryIndex } from './libraryFrame.js';
import { openOutside } from './browserPane.js';

const GOOGLE = '/api/google';
const GOOGLE_ACCOUNT_KEY = 'kairos.google.driveAccount';   // the Drive googleWorkspace.js last browsed
const MIME = {
  'application/vnd.google-apps.folder': 'Folder', 'application/vnd.google-apps.document': 'Google Doc',
  'application/vnd.google-apps.spreadsheet': 'Google Sheet', 'application/vnd.google-apps.presentation': 'Google Slides',
  'application/vnd.google-apps.form': 'Google Form', 'application/pdf': 'PDF',
};
const FILTERS = [
  { value: 'all', text: 'All sources' }, { value: 'generated', text: 'Generated files' }, { value: 'documents', text: 'Documents' },
  { value: 'google', text: 'Google Drive' }, { value: 'microsoft', text: 'Microsoft 365' },
];
const SHOWN = 6;

const bytes = size => {
  if (size == null) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
};
const shortDate = value => {
  if (!value) return '';
  const date = typeof value === 'number' ? new Date(value * 1000) : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return 'Today';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
};
const extension = name => (String(name).includes('.') ? String(name).split('.').pop().toLowerCase() : '');
const IMAGE = /^(png|jpe?g|gif|webp|svg|bmp|avif)$/;
const TEXT = /^(md|markdown|txt|csv|tsv|json|ya?ml|toml|xml|html?|css|js|mjs|ts|tsx|jsx|py|rb|go|rs|java|c|cpp|h|sh|ps1|sql|log|ini)$/;
const fileKind = name => {
  const ext = extension(name);
  if (IMAGE.test(ext)) return { label: 'Image', icon: 'image' };
  if (ext === 'pdf') return { label: 'PDF', icon: 'file' };
  if (/^(xlsx?|csv|tsv|ods)$/.test(ext)) return { label: 'Spreadsheet', icon: 'grid' };
  if (/^(pptx?|key|odp)$/.test(ext)) return { label: 'Slides', icon: 'slides' };
  if (/^(zip|tar|gz|7z|rar)$/.test(ext)) return { label: ext.toUpperCase(), icon: 'folder' };
  return { label: ext ? ext.toUpperCase() : 'File', icon: 'file' };
};
const driveAccount = status => {
  let saved = null;
  try { saved = localStorage.getItem(GOOGLE_ACCOUNT_KEY); } catch { /* storage unavailable */ }
  return (status?.accounts || []).some(a => a.id === saved) ? saved : status?.default_account || null;
};
const scoped = (path, account) => account ? `${path}${path.includes('?') ? '&' : '?'}account=${encodeURIComponent(account)}` : path;

// A list row: an icon, a name, a line under it, a meta on the right and a chevron. One button.
function row({ iconName, title, line, meta, onClick, disabled = false }) {
  const button = el('button', { type: 'button', class: 'lib-row' }, [
    icon(iconName, 'lib-row-icon'),
    el('span', { class: 'lib-row-copy' }, [el('strong', { text: title }), line ? el('small', { text: line }) : null]),
    meta ? el('span', { class: 'lib-row-meta', text: meta }) : null,
    icon('chevronRight', 'lib-row-chevron')]);
  if (disabled) button.disabled = true;
  if (onClick) button.addEventListener('click', onClick);
  return button;
}

// A source card: its head (icon, name, line, a state or count, its actions), then its body.
function card({ id, iconName, title, line, state, count, actions = [], body }) {
  const head = el('div', { class: 'lib-card-head' }, [
    icon(iconName, 'lib-card-icon'),
    el('div', { class: 'lib-card-copy' }, [el('h3', { text: title }), line ? el('p', { text: line }) : null]),
    state ? el('span', { class: `lib-state${state.on ? ' is-on' : ''}`, text: state.text }) : null,
    count != null ? el('span', { class: 'lib-card-count', text: count }) : null,
    actions.length ? el('div', { class: 'lib-card-actions' }, actions) : null]);
  return el('section', { class: 'lib-card', 'data-source': id, 'aria-label': title }, [head, body]);
}

// The empty state inside a card: what is missing and the one step to fix it.
function emptyNote({ title, hint, action }) {
  return el('div', { class: 'lib-card-empty' }, [el('strong', { text: title }), el('p', { text: hint }), action || null]);
}

// The first rows, then "Show all N" as a disclosure that reveals the rest.
function rowsWithMore(rows, noun) {
  if (rows.length <= SHOWN) return el('div', { class: 'lib-rows' }, rows);
  return el('div', { class: 'lib-rows' }, [...rows.slice(0, SHOWN),
    disclosure({ title: `Show all ${rows.length} ${noun}`, content: el('div', { class: 'lib-rows' }, rows.slice(SHOWN)) })]);
}

function generatedCard(data, nav) {
  const groups = data.groups;
  const rows = [];
  for (const group of groups) {
    for (const file of group.files || []) {
      if (file.origin === 'attachment') continue;            // sent by a person, not made by Kairos
      const kind = fileKind(file.name);
      rows.push(row({ iconName: kind.icon, title: file.name, line: `From ${group.title || 'a chat'}`,
        meta: file.exists === false ? 'No longer available' : [kind.label, bytes(file.size)].filter(Boolean).join(' · '),
        disabled: file.exists === false,
        // A chat without a Kairos id cannot keep a file tab: its file opens in the chat instead.
        onClick: () => /^[a-f0-9]{12}$/.test(group.session_id || '') ? nav.open({ kind: 'file', title: file.name, ref: { chatId: group.session_id, fileName: file.name } })
          : nav.go('chat', { sessionId: group.session_id }) }));
    }
  }
  const body = data.failed.groups ? emptyNote({ title: 'Files from chats could not load', hint: 'Open Files & sources again to retry.' })
    : rows.length ? rowsWithMore(rows, 'files')
      : emptyNote({ title: 'No files yet', hint: 'Files Kairos makes in a chat (a PDF, an image, a spreadsheet) appear here with the chat they came from.',
        action: textButton({ label: 'Open chats', kind: 'secondary', onClick: () => nav.go('chat') }) });
  return card({ id: 'generated', iconName: 'file', title: 'Generated files', line: 'Files Kairos made in your chats', count: data.failed.groups ? null : `${rows.length} file${rows.length === 1 ? '' : 's'}`, body });
}

function documentsCard(data, nav) {
  const docs = data.docs.slice().sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
  const rows = docs.map(doc => row({ iconName: 'notes', title: doc.title || 'Untitled', line: `Updated ${shortDate(doc.updated_at) || 'earlier'}`,
    onClick: () => nav.open({ kind: 'doc', title: doc.title || 'Untitled', ref: { docId: doc.id } }) }));
  const actions = [
    textButton({ label: 'New document', kind: 'quiet', iconName: 'plus', onClick: () => nav.newDocument() }),
    textButton({ label: 'All documents', kind: 'quiet', iconName: 'arrowRight', onClick: () => nav.section('documents') }),
  ];
  const body = data.failed.docs ? emptyNote({ title: 'Documents could not load', hint: 'Open Files & sources again to retry.' })
    : rows.length ? rowsWithMore(rows, 'documents')
      : emptyNote({ title: 'No documents yet', hint: 'Keep notes, specs and drafts here, and pull any of them into a chat from the composer\'s + menu.',
        action: textButton({ label: 'New document', kind: 'secondary', iconName: 'plus', onClick: () => nav.newDocument() }) });
  return card({ id: 'documents', iconName: 'notes', title: 'Documents', line: 'Notes and drafts saved to your Library', actions, body });
}

async function googleCard(data, nav) {
  const status = data.google;
  const on = !!(status?.configured && status?.connected);
  const open = textButton({ label: on ? 'Open Google Drive' : 'Set up', kind: 'quiet', iconName: 'arrowRight', onClick: () => nav.section('google') });
  const state = { on, text: on ? 'Connected' : 'Not connected' };
  const line = on ? `${status.email || 'Google'} · My Drive and shared files` : 'Docs, Sheets, Slides and files from your Drive';
  if (!on) {
    const admin = data.failed.google;
    const body = emptyNote({ title: admin ? 'Google Drive is not available' : 'Connect Google Drive',
      hint: admin ? 'Only an admin can connect a Google account on this Kairos.' : 'Sign in to a Google account and its Drive files show here. A doc opens as a Library tab.',
      action: admin ? null : textButton({ label: 'Connect Google Drive', kind: 'primary', iconName: 'drive', onClick: () => nav.section('google') }) });
    return card({ id: 'google', iconName: 'drive', title: 'Google Drive', line, state, actions: [open], body });
  }
  const list = el('div', { class: 'lib-rows' }, [el('div', { class: 'lib-card-loading' }, [spinner('Loading Drive files')])]);
  const node = card({ id: 'google', iconName: 'drive', title: 'Google Drive', line, state, actions: [open], body: list });
  const account = driveAccount(status);
  api(scoped(`${GOOGLE}/drive/files?${new URLSearchParams({ section: 'recent', kind: 'all' })}`, account), { toast: false }).then(result => {
    const files = (result?.files || []).filter(f => !f.trashed);
    if (!files.length) { list.replaceWith(emptyNote({ title: 'Nothing recent in Drive', hint: 'Files you open or change in Google Drive show here.' })); return; }
    list.replaceWith(rowsWithMore(files.map(file => {
      const folder = file.mimeType === 'application/vnd.google-apps.folder';
      const where = (file.parents || []).includes('root') ? 'My Drive' : file.shared ? 'Shared with me' : 'Drive';
      return row({ iconName: folder ? 'folder' : file.mimeType?.startsWith('image/') ? 'image' : file.mimeType?.includes('presentation') ? 'slides' : file.mimeType?.includes('spreadsheet') ? 'grid' : 'file',
        title: file.name, line: where, meta: [MIME[file.mimeType] || fileKind(file.name).label, shortDate(file.modifiedTime)].filter(Boolean).join(' · '),
        onClick: () => folder ? nav.section('google') : nav.open({ kind: 'drive', title: file.name, ref: { driveId: file.id } }) });
    }), 'files'));
  }, () => list.replaceWith(emptyNote({ title: 'Drive could not load', hint: 'Open Google Drive to check the account.' })));
  return node;
}

function microsoftCard(microsoft, nav) {
  const accounts = microsoft?.accounts || [];
  const on = accounts.length > 0;
  const open = textButton({ label: on ? 'Open Microsoft 365' : 'Set up', kind: 'quiet', iconName: 'arrowRight', onClick: () => nav.section('microsoft') });
  const state = { on, text: on ? 'Connected' : 'Not connected' };
  const line = 'Outlook attachments, OneDrive and SharePoint files';
  if (!on) {
    const body = emptyNote({ title: 'Connect Microsoft 365',
      hint: microsoft?.configured === false
        ? 'An admin first adds the Microsoft app registration, then you sign in to a work, school or personal account.'
        : 'Sign in to a work, school or personal Microsoft account. Its Outlook attachments, OneDrive and SharePoint files belong here; mail stays in the Mail tab.',
      action: textButton({ label: 'Connect Microsoft 365', kind: 'primary', iconName: 'mail', onClick: () => nav.section('microsoft') }) });
    return card({ id: 'microsoft', iconName: 'mail', title: 'Microsoft 365', line, state, actions: [open], body });
  }
  const files = account => account.switches?.files_read?.on;
  const rows = accounts.map(account => row({ iconName: 'mail', title: account.email || account.name || 'Microsoft account',
    line: account.error ? 'Needs a new sign-in' : files(account) ? 'Files on' : 'Files off: turn on Files in Microsoft 365',
    meta: account.default ? 'Default' : '', onClick: () => nav.section('microsoft') }));
  const note = el('p', { class: 'lib-card-note', text: 'Listing Outlook attachments, OneDrive and SharePoint files here is coming soon. Mail stays in the Mail tab.' });
  return card({ id: 'microsoft', iconName: 'mail', title: 'Microsoft 365', line, state, actions: [open], body: el('div', { class: 'lib-rows' }, [...rows, note]) });
}

// Draws Files & sources into `host`. `filter` is the chip shown first.
export async function renderSources(host, nav, { filter = 'all' } = {}) {
  host.replaceChildren(el('div', { class: 'lib-ov-loading', role: 'status', text: 'Loading files and sources' }));
  const [data, microsoft] = await Promise.all([libraryIndex({ fresh: true }), api('/api/microsoft/status', { toast: false }).catch(() => null)]);
  if (!host.isConnected) return;
  const cards = el('div', { class: 'lib-cards' }, [generatedCard(data, nav), documentsCard(data, nav), await googleCard(data, nav), microsoftCard(microsoft, nav)]);
  if (!host.isConnected) return;
  const apply = value => { for (const node of cards.children) node.hidden = value !== 'all' && node.dataset.source !== value; };
  const chips = segmented({ label: 'Show', value: filter, options: FILTERS, onChange: value => { apply(value); nav.setSourcesFilter?.(value); } });
  chips.classList.add('lib-chips');
  host.replaceChildren(el('div', { class: 'lib-sources' }, [
    el('div', { class: 'lib-page-head' }, [el('h2', { class: 'lib-page-title', text: 'Files and sources' }), el('p', { class: 'lib-page-sub', text: 'Files from your chats, your documents and connected accounts' })]),
    chips, cards]));
  apply(filter);
}

// -- A Library tab's own view ---------------------------------------------------------------------------------------

function itemHead({ title, meta, actions }) {
  return el('div', { class: 'lib-item-head' }, [
    el('div', { class: 'lib-item-copy' }, [el('h2', { class: 'lib-page-title', text: title }), el('p', { class: 'lib-page-sub', text: meta })]),
    el('div', { class: 'lib-item-actions' }, actions)]);
}

// Draws `url`'s file into `paper`: a picture, text, a PDF, or a note saying it has no preview here.
async function preview(paper, url, name, controller, mimeHint = '') {
  const ext = extension(name);
  paper.replaceChildren(el('div', { class: 'lib-card-loading' }, [spinner('Loading the preview')]));
  try {
    if (ext === 'pdf' || mimeHint === 'application/pdf' || mimeHint === 'application/vnd.google-apps.presentation') {
      const { renderPDF } = await import('./pdfViewer.js');
      await renderPDF(paper, el('div'), url, name, controller);
      return;
    }
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).detail || 'No preview for this file.');
    const mime = response.headers.get('content-type') || '';
    if (controller.signal.aborted || !paper.isConnected) return;
    if (mime.startsWith('image/') || IMAGE.test(ext)) {
      const blob = await response.blob();
      const src = URL.createObjectURL(blob);
      controller.signal.addEventListener('abort', () => URL.revokeObjectURL(src), { once: true });
      paper.replaceChildren(el('img', { class: 'lib-preview-image', src, alt: name }));
    } else if (mime.startsWith('text/html')) {
      // A Drive doc as read-only HTML, in a frame that runs nothing and loads nothing.
      const text = await response.text();
      const theme = getComputedStyle(document.documentElement);
      const ink = theme.getPropertyValue('--rd-ink').trim() || theme.getPropertyValue('--text').trim();
      const frame = el('iframe', { sandbox: '', class: 'lib-preview-frame', referrerpolicy: 'no-referrer', 'aria-label': name });
      // The frame takes the app's colour scheme, or Chromium paints it white behind the page's ink in Night.
      const scheme = getComputedStyle(document.documentElement).colorScheme || 'normal';
      frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><meta name="color-scheme" content="${scheme === 'normal' ? 'light' : scheme}"><style>${FRAME_SCROLLBARS}:root{color-scheme:${scheme === 'normal' ? 'light' : scheme}}body{margin:32px 40px;font-family:system-ui;line-height:1.6;color:${ink};background:transparent}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid currentColor;padding:8px;text-align:left}pre{white-space:pre-wrap}</style>${text}`;
      paper.replaceChildren(frame);
    } else if (mime.startsWith('text/') || mime.includes('json') || TEXT.test(ext)) {
      const text = (await response.text()).slice(0, 200000);
      paper.replaceChildren(el('pre', { class: 'lib-preview-text', text }));
    } else {
      paper.replaceChildren(emptyNote({ title: 'No preview here', hint: 'This kind of file opens in its own app. Download it, or open it where it came from.' }));
    }
  } catch (error) {
    if (error.name === 'AbortError' || !paper.isConnected) return;
    paper.replaceChildren(emptyNote({ title: 'No preview here', hint: error.message || 'The preview could not load.' }));
  }
}

// A Google Drive file as a Library tab: a doc preview and "Open in Google Drive". Returns a cleanup.
export function renderDriveTab(host, tab, nav) {
  const controller = new AbortController();
  const paper = el('div', { class: 'lib-paper' });
  const head = itemHead({ title: tab.title, meta: 'Google Drive', actions: [] });
  host.replaceChildren(el('div', { class: 'lib-item lib-item-drive' }, [head, paper]));
  (async () => {
    let status = null, file = null;
    try { status = await api(`${GOOGLE}/status`, { toast: false }); } catch { /* shown below */ }
    if (!status?.connected) {
      paper.replaceChildren(emptyNote({ title: 'Google Drive is not connected', hint: 'Connect it again in Files & sources to open this file.',
        action: textButton({ label: 'Open Files & sources', kind: 'secondary', onClick: () => nav.section('sources') }) }));
      return;
    }
    const account = driveAccount(status);
    try { file = await api(scoped(`${GOOGLE}/drive/files/${encodeURIComponent(tab.ref.driveId)}`, account), { toast: false }); } catch { /* shown below */ }
    if (controller.signal.aborted || !host.isConnected) return;
    if (!file) { paper.replaceChildren(emptyNote({ title: 'This file is gone', hint: 'It may have been moved to the trash or unshared.' })); return; }
    nav.retitle?.(file.name);
    const where = (file.parents || []).includes('root') ? 'My Drive' : file.shared ? 'Shared with me' : 'Drive';
    const actions = [];
    if (file.webViewLink) actions.push(textButton({ label: 'Open in Google Drive', kind: 'primary', iconName: 'external', onClick: () => openOutside(file.webViewLink) }));
    head.replaceWith(itemHead({ title: file.name, meta: [MIME[file.mimeType] || fileKind(file.name).label, shortDate(file.modifiedTime), where].filter(Boolean).join(' · '), actions }));
    await preview(paper, scoped(`${GOOGLE}/drive/files/${encodeURIComponent(file.id)}/preview`, account), file.name, controller, file.mimeType);
  })();
  return () => controller.abort();
}

// A file from a chat as a Library tab: its preview, the chat it came from, Open in its chat and Download.
export function renderFileTab(host, tab, nav) {
  const controller = new AbortController();
  const paper = el('div', { class: 'lib-paper' });
  host.replaceChildren(el('div', { class: 'lib-item lib-item-file' }, [itemHead({ title: tab.title, meta: 'From a chat', actions: [] }), paper]));
  (async () => {
    const data = await libraryIndex();
    if (controller.signal.aborted || !host.isConnected) return;
    const group = data.groups.find(g => g.session_id === tab.ref.chatId);
    const file = group?.files?.find(f => f.name === tab.ref.fileName);
    if (!file || file.exists === false) { paper.replaceChildren(emptyNote({ title: 'This file is gone', hint: 'Its chat or the file was deleted.' })); return; }
    const kind = fileKind(file.name);
    const openChat = textButton({ label: 'Open in its chat', kind: 'primary', iconName: 'chats', onClick: async () => {
      try {
        const { switchTab } = await import('./app.js');
        await switchTab('chat', { sessionId: group.session_id });
        const { openArtifact } = await import('./chatContent.js');
        await openArtifact(group.session_id, file.url, file.name, null);
      } catch { toast('That chat could not open.', 'error'); }
    } });
    const download = textButton({ label: 'Download', kind: 'secondary', iconName: 'download', onClick: () => {
      const link = el('a', { class: 'lib-hidden-link', href: file.url, download: file.name, tabindex: '-1' });
      document.body.append(link); link.click(); link.remove();
    } });
    host.querySelector('.lib-item-head').replaceWith(itemHead({ title: file.name,
      meta: [`From ${group.title || 'a chat'}`, kind.label, bytes(file.size)].filter(Boolean).join(' · '), actions: [download, openChat] }));
    await preview(paper, file.url, file.name, controller);
  })();
  return () => controller.abort();
}
