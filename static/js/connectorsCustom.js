// "Add custom connector" on Settings > Connectors (feat/connectors-page, 2026-12-02), as Claude and ChatGPT offer it:
// paste the server's https address, name it, and choose how it signs in: OAuth (a browser sign-in), a token sent in a
// header, or none. The token box is write-only (type=password, autocomplete off); after saving, the token is dropped
// from the page and never read back. The server checks everything again (services/connector_page.py).
// For a local command, a config block or headers and variables, the page's paste editor stays ("Tool server (paste...)").
import { api, el } from './api.js';
import { Button, Card, Segmented } from './botsUi.js';
import { field, secretInput, statusBox, textInput } from './botsSectionConnections.js';

export const emptyCustom = () => ({ name: '', url: '', auth: 'oauth', token: '', header: '', error: '', saving: false });

// The first problem with the form, or '' (the server says the same things, and has the last word).
export function customProblem(draft) {
  const name = String(draft.name || '').trim();
  if (!name) return 'Give the connector a name.';
  if (name.length > 40) return 'Keep the name to 40 characters.';
  const url = String(draft.url || '').trim();
  if (!/^https:\/\/[^\s/]+/i.test(url)) return 'The address must start with https://.';
  if (draft.auth === 'token' && !String(draft.token || '').trim()) return 'Paste the token, or choose another way to sign in.';
  return '';
}

export function customBody(draft) {
  const body = { name: draft.name.trim(), url: draft.url.trim(), auth: draft.auth };
  if (draft.auth === 'token') {
    body.token = draft.token;
    if (draft.header.trim()) body.header_name = draft.header.trim();
  }
  return body;
}

// The form card. `draft` lives in the page; `redraw` draws the page again; `onSaved(result)` gets the route's answer.
export function customCard(draft, { redraw, onCancel, onSaved }) {
  const sync = (key, input) => { input.addEventListener('input', () => { draft[key] = input.value; }); return input; };
  const name = sync('name', textInput(draft.name, { 'data-field': 'custom-name', maxlength: '40', placeholder: 'My connector' }));
  const url = sync('url', textInput(draft.url, { 'data-field': 'custom-url', class: 'bots-conn-mono', placeholder: 'https://', inputmode: 'url' }));
  const parts = [
    el('div', { class: 'bots-row-hint', text: 'Add a remote MCP server by its address. Only connect to servers you trust: a connector can read what you give it and act where you allow it.' }),
    field('Name', name),
    field('Address', url, 'https only.'),
    el('div', { class: 'bots-conn-field' }, [el('span', { class: 'bots-conn-label', text: 'How it signs in' }),
      Segmented({ label: 'How it signs in', value: draft.auth,
        options: [{ value: 'oauth', label: 'Sign in (OAuth)' }, { value: 'token', label: 'Token' }, { value: 'none', label: 'None' }],
        onChange: value => { draft.auth = value; redraw(); } })]),
  ];
  if (draft.auth === 'token') {
    const token = secretInput({ 'data-field': 'custom-token', placeholder: 'Token', 'aria-label': 'Token' });
    if (draft.token) token.value = draft.token;   // what was typed stays in its masked box across a redraw
    token.addEventListener('input', () => { draft.token = token.value; });
    const header = sync('header', textInput(draft.header, { 'data-field': 'custom-header', placeholder: 'Authorization' }));
    parts.push(field('Token', token, 'Saved encrypted and never shown again.'),
      field('Header', header, 'Leave empty to send it as "Authorization: Bearer <token>".'));
  } else if (draft.auth === 'oauth') {
    parts.push(el('div', { class: 'bots-row-hint', text: 'After adding, a sign-in page opens in your browser.' }));
  }
  if (draft.error) parts.push(statusBox(draft.error, 'error'));
  const save = Button({ label: draft.saving ? 'Adding...' : 'Add connector', variant: 'primary', disabled: draft.saving, onClick: async () => {
    draft.error = customProblem(draft);
    if (draft.error) { redraw(); return; }
    draft.saving = true; redraw();
    try {
      const result = await api('/api/mcp-connectors/custom', { method: 'POST', toast: false, body: JSON.stringify(customBody(draft)) });
      draft.token = '';
      onSaved(result);
    } catch (problem) {
      draft.error = (problem?.message || String(problem)).replace(/^\d+: /, '');
      draft.saving = false; redraw();
    }
  } });
  save.setAttribute('data-act', 'save-custom');
  const cancel = Button({ label: 'Cancel', disabled: draft.saving, onClick: onCancel });
  cancel.setAttribute('data-act', 'cancel-custom');
  parts.push(el('div', { class: 'bots-conn-buttons' }, [save, cancel]));
  return Card({ label: 'Add custom connector', className: 'bots-conn-editor-card conn-custom', children: [el('div', { class: 'bots-conn-editor' }, parts)] });
}
