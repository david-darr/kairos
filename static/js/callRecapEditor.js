// Edit a finished call's recap (2.4.0, Four call screens; host feature call_recap; PUT /api/agent-calls/{id}/recap).
// The summary, what was decided, what is still open, what was saved and the links are written in the person's own words
// and saved into the same summary message in the chat. Pure helpers first, then the small form the transcript card shows.
import { api, el, toast } from './api.js';

const PREFIX = /^\*\*Call summary\.\*\*\s*/;
export const summaryText = content => String(content || '').replace(PREFIX, '').trim();
const lines = text => String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
const pair = (line, sep = '|') => { const at = line.indexOf(sep); return at < 0 ? ['', line.trim()] : [line.slice(0, at).trim(), line.slice(at + 1).trim()]; };

// The form's starting text from the saved message. Pure.
export function recapDraft(message) {
  const recap = message?.call_details?.recap || {};
  const list = value => (Array.isArray(value) ? value : []);
  return {
    summary: summaryText(message?.content),
    decided: list(recap.decided).join('\n'), open: list(recap.open).join('\n'),
    saved: list(recap.saved).map(item => (item.path ? `${item.title} | ${item.path}` : item.title)).join('\n'),
    links: list(recap.links).map(item => (item.title ? `${item.title} | ${item.url}` : item.url)).join('\n'),
  };
}
// The request body for what changed, or null when nothing did. Pure. Throws a plain sentence for a bad link.
export function recapPatch(before, after) {
  const body = {};
  const summary = String(after.summary || '').split(/\s+/).filter(Boolean).join(' ');
  if (summary !== String(before.summary || '').split(/\s+/).filter(Boolean).join(' ')) {
    if (!summary) throw new Error('Write the summary, or put it back as it was.');
    body.summary = summary;
  }
  for (const kind of ['decided', 'open']) if (lines(after[kind]).join('\n') !== lines(before[kind]).join('\n')) body[kind] = lines(after[kind]).slice(0, 12);
  if (lines(after.saved).join('\n') !== lines(before.saved).join('\n')) body.saved = lines(after.saved).slice(0, 12).map(line => { if (!line.includes('|')) return { title: line.trim() }; const [title, path] = pair(line); return path ? { title: title || path, path } : { title }; });
  if (lines(after.links).join('\n') !== lines(before.links).join('\n')) {
    body.links = lines(after.links).slice(0, 12).map(line => {
      const [title, url] = /^https?:\/\//i.test(line) ? ['', line] : pair(line);
      if (!/^https?:\/\/\S+$/i.test(url)) throw new Error(`"${line}" is not a link. A link starts with http:// or https://.`);
      return { title, url };
    });
  }
  return Object.keys(body).length ? body : null;
}

const FIELDS = [['summary', 'Summary', 3], ['decided', 'Decided', 3], ['open', 'Still open', 3], ['saved', 'Saved (name | path)', 2], ['links', 'Links (name | https://…)', 2]];
// The form. `message` is the call's summary message, `request` the api function (a test passes its own), `onSaved(reply)`.
export function mountRecapEditor({ message, request = api, onSaved = () => {} } = {}) {
  const before = recapDraft(message), id = message?.call_summary_id || '';
  const boxes = {}, error = el('p', { class: 'chat-call-recap-error', role: 'alert', hidden: true });
  const rows = FIELDS.map(([name, label, rowsCount]) => {
    boxes[name] = el('textarea', { class: 'chat-call-recap-box', rows: String(rowsCount), 'aria-label': label, spellcheck: 'true' }); boxes[name].value = before[name];
    return el('label', { class: 'chat-call-recap-row' }, [el('span', { class: 'chat-call-recap-label', text: label }), boxes[name]]);
  });
  const save = el('button', { type: 'button', class: 'chat-call-setup-button is-gold', 'data-action': 'save', text: 'Save changes' });
  const root = el('form', { class: 'chat-call-recap', 'aria-label': 'Edit the recap' }, [...rows, error, el('div', { class: 'chat-call-setup-buttons' }, [save])]);
  save.addEventListener('click', async () => {
    error.hidden = true;
    let body;
    try { body = recapPatch(before, Object.fromEntries(Object.entries(boxes).map(([k, box]) => [k, box.value]))); } catch (problem) { error.textContent = problem.message; error.hidden = false; return; }
    if (!body) { toast('Nothing changed'); return; }
    save.disabled = true;
    try { const reply = await request(`/api/agent-calls/${id}/recap`, { method: 'PUT', toast: false, body: JSON.stringify(body) }); toast('Recap saved'); onSaved(reply); }
    catch (problem) { error.textContent = problem?.message || 'The recap could not be saved.'; error.hidden = false; }
    finally { save.disabled = false; }
  });
  return { root, save, boxes, id };
}
