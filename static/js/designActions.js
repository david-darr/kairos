// What a design's page can do besides draw it, kept once for both of its pages: the Library tab on a desktop
// (libraryDesign.js) and the phone's full-screen page (views/design.js). Start a design chat, Duplicate, Delete to the
// trash, link a chat, and Build in Forge. Each talks to /api/designs (routes/design_routes.py) and tells the person.
import { api, el, toast } from './api.js';

export const go = (tab, options = {}) => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab, ...options } }));

export async function startDesignChat(designId = null, title = 'Design') {
  const result = await api('/api/designs/chat', { method: 'POST', body: JSON.stringify({ design_id: designId, title }) });
  go('chat', { sessionId: result.session_id, openDesign: designId || null, mobileConversation: true });
  return result.session_id;
}

export async function duplicateDesign(designId) {
  const copy = await api(`/api/designs/${designId}/duplicate`, { method: 'POST', body: '{}' }).catch(() => null);
  if (copy) go('library', { section: 'designs', designId: copy.id });
  return copy;
}

// Delete moves the design to the account's trash, as Library > Makes does (makesGallery.js trashAct): the desktop shell asks
// with its own prompt and acts; Recently deleted can restore it for 30 days. Never a hard delete here.
export async function deleteDesign(designId, title) {
  const { trashAct } = await import('./makesGallery.js');
  const done = await trashAct({ action: 'delete', kind: 'design', id: designId });
  if (!done) return false;
  toast(`${title || 'The design'} moved to Recently deleted. You can restore it there for 30 days.`);
  go('library', { section: 'designs' });
  return true;
}

// The chats a design could be linked to (not Forge sessions), and the link itself.
export async function linkableChats() {
  return (await api('/api/sessions').catch(() => [])).filter(s => !s.forge).slice(0, 30);
}
export async function linkChat(designId, session) {
  const data = await api(`/api/designs/${designId}/link`, { method: 'POST', body: JSON.stringify({ session_id: session.id }) }).catch(() => null);
  if (data) toast(`Linked to ${session.title}`, 'success');
  return data;
}

// Phase 4: a Forge session with this design linked; it reads the design through design_read and design_tokens and names the
// board behind each screen. The form (project and agent), returned as a node: the page puts it in a menu or a popover.
export async function forgeForm(designId, { done = () => {} } = {}) {
  const [projects, models] = await Promise.all([api('/api/forge/projects').catch(() => []), api('/api/models/choices').catch(() => [])]);
  if (!projects.length) { toast('Add a project in Forge first.'); return null; }
  const project = el('select', { 'aria-label': 'Project' }, projects.map(p => el('option', { value: p.id, text: p.name })));
  const model = el('select', { 'aria-label': 'Agent' }, models.map(m => el('option', { value: m.id, text: `${m.name} · ${m.model || 'CLI default'}` })));
  const start = el('button', { type: 'button', class: 'btn primary', text: 'Start session', onclick: async () => {
    start.disabled = true;
    try {
      const result = await api(`/api/designs/${designId}/forge`, { method: 'POST', body: JSON.stringify({ project_id: project.value, model_endpoint_id: model.value || null }) });
      done(); go('forgeSession', { sessionId: result.session_id, initialMessage: result.task });
    } catch { start.disabled = false; }
  } });
  return { node: [el('p', { class: 'meta', text: 'A Forge session builds this design in a project, reading its boards and tokens.' }),
    el('label', { class: 'design-field' }, [el('span', { text: 'Project' }), project]),
    el('label', { class: 'design-field' }, [el('span', { text: 'Agent' }), model]), start], focus: project };
}
