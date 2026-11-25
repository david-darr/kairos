import { el } from './api.js';
import { mountChatPane } from './chatPaneLayout.js';
import { mountSharedDesignCanvas } from './sharedDesignCanvas.js';
import { mountDesignModelPicker } from './designModelPicker.js';
import { reviewComposer } from './artifactReview.js';
import { panelHead, iconButton } from './popupKit.js';
import { ICONS } from './icons.js';

let current = null;
export function designPaneOpen(sessionId, id) { return current?.sessionId === sessionId && current?.id === id; }
export function closeForeignChatDesign(sessionId) { if (current && current.sessionId !== sessionId) closeChatDesign(); }
export function closeChatDesign() {
  if (!current) return;
  const pane = current; current = null;
  pane.canvas.dispose(); pane.picker.dispose(); pane.layout.dispose(); pane.panel.remove();
}
export async function openChatDesign(sessionId, id) {
  if (designPaneOpen(sessionId, id)) return;
  const host = document.querySelector('.chat-layout');
  if (!host) return;
  closeChatDesign();
  const body = el('div', { class: 'chat-design-canvas' });
  const model = el('div', { class: 'design-model-host' });
  const expand = iconButton({ label: 'Expand design', text: '\u26F6', className: 'chat-design-expand', onclick: () => pane.layout.setMaximized(!pane.layout.isMaximized()) });
  const openLibrary = iconButton({ label: 'Open in Library', text: '\u2197', onclick: () => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'library', section: 'designs', designId: id } })) });
  // The popup family's header (popupKit.js); the old class names stay on it for the phone's layout rules.
  const head = panelHead({ title: 'Design', sub: 'Design', icon: ICONS.design, actions: [openLibrary, expand], onClose: closeChatDesign, closeLabel: 'Close design' });
  head.head.classList.add('chat-side-pane-header');
  head.head.querySelector('.rd-panel-heading').classList.add('chat-pane-heading');
  const name = head.title, detail = head.sub;
  const panel = el('section', { class: 'artifact-panel chat-design-pane', 'aria-label': 'Design' }, [head.head, model, body]);
  const pane = current = { sessionId, id, panel };
  pane.layout = mountChatPane(host, panel, closeChatDesign, { kind: 'design' });
  panel.addEventListener('pane-maximize', e => { expand.title = e.detail ? 'Restore design' : 'Expand design'; expand.setAttribute('aria-label', expand.title); });
  pane.picker = mountDesignModelPicker(model, { getSession: () => ({ id: sessionId, title: name.textContent }) });
  pane.canvas = mountSharedDesignCanvas(body, { designId: id,
    onLoaded: data => { name.textContent = data.title; detail.textContent = `Design · ${Object.keys(data.boards || {}).length} boards`; },
    onSelection: (item, previous) => { if (item) reviewComposer()?.add(item, previous); },
    onComments: items => items.forEach(item => reviewComposer()?.add(item)),
  });
  pane.picker.update();
  await pane.canvas.ready;
}
