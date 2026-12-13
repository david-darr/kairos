import { mountChatPane } from './chatPaneLayout.js';
import { api, el } from './api.js';
import { openArtifact } from './chatContent.js';
import { panelHead, iconButton } from './popupKit.js';

let pane = null;

export function closeChatFiles() {
  if (!pane) return;
  document.removeEventListener('keydown', pane.onKey);
  pane.layout.dispose(); pane.panel.remove();
  pane = null;
}

function sizeLabel(size) {
  if (size == null) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

async function loadFiles(current) {
  const body = current.body;
  body.replaceChildren(el('div', { class: 'meta rd-menu-empty', text: 'Loading files…' }));
  try {
    const files = await api(`/api/chat/files?session_id=${encodeURIComponent(current.sessionId)}`);
    if (pane !== current) return;
    body.replaceChildren();
    if (!files.length) {
      body.append(el('div', { class: 'empty-state rd-menu-empty', text: 'No files in this chat yet' }));
      return;
    }
    for (const [origin, heading] of [['attachment', 'Sent to this chat'], ['created', 'Created by a model'], ['generated', 'Generated files']]) {
      const group = files.filter(file => file.origin === origin);
      if (!group.length) continue;
      body.append(el('div', { class: 'chat-files-group-heading' }, [el('h3', { class: 'chat-files-heading rd-panel-label', text: heading }),
        el('button', { type: 'button', class: 'rd-pill rd-pill-quiet chat-files-open-all', text: 'Open all', onclick: async () => {
          for (const file of group.filter(file => file.exists)) await openArtifact(current.sessionId, file.url, file.name, null, { background: true });
        } })]));
      for (const file of group) {
        const button = el('button', { type: 'button', class: 'chat-file-row rd-press rd-press-row', disabled: !file.exists,
          title: file.exists ? `Preview ${file.name}` : `${file.name} is no longer available` }, [
          el('span', { class: 'chat-file-name', text: file.name }),
          el('span', { class: 'meta', text: file.exists ? sizeLabel(file.size) : 'No longer available' }),
        ]);
        button.onclick = event => {
          openArtifact(current.sessionId, file.url, file.name, button, { background: event.ctrlKey || event.metaKey });
        };
        button.addEventListener('mousedown', event => { if (event.button === 1) event.preventDefault(); });
        button.addEventListener('auxclick', event => {
          if (event.button === 1 && file.exists) { event.preventDefault(); openArtifact(current.sessionId, file.url, file.name, button, { background: true }); }
        });
        body.append(button);
      }
    }
  } catch (error) {
    if (pane === current) body.replaceChildren(el('div', { class: 'meta', text: `Could not load files: ${error.message}` }));
  }
}

export function refreshChatFiles(sessionId) {
  if (pane?.sessionId === sessionId) loadFiles(pane);
}

export function openChatFiles(sessionId) {
  if (!sessionId) return;
  if (pane?.sessionId === sessionId) return;
  const host = document.querySelector('.chat-layout');
  if (!host) return;
  const body = el('div', { class: 'chat-files-body rd-panel-body' });
  const refresh = iconButton({ label: 'Refresh', text: '\u21BB' });
  const head = panelHead({ title: 'Chat files', actions: [refresh], onClose: closeChatFiles, closeLabel: 'Close chat files' });
  head.head.classList.add('artifact-header');
  const panel = el('aside', { class: 'artifact-panel chat-files-panel', role: 'region', 'aria-label': 'Files in this chat' }, [head.head, body]);
  const onKey = event => {
    if (event.defaultPrevented) return;
    const focusedPane = event.target.closest?.('.chat-stacked-pane');
    if (focusedPane && focusedPane !== panel) return;
    if (event.key === 'Escape') { event.preventDefault(); closeChatFiles(); }
  };
  const nextPane = { panel, body, sessionId, onKey };
  // Let the shared mount release the old registration before publishing this
  // pane, so a replacement never clears the split between two paints.
  nextPane.layout = mountChatPane(host, panel, closeChatFiles);
  pane = nextPane;
  refresh.onclick = () => loadFiles(nextPane);
  document.addEventListener('keydown', onKey);
  loadFiles(nextPane);
}
