// Settings > Connectors: a connector's accounts (feat/connector-accounts, 2026-12-03; David: "I want to be able to access
// two of my Atlassian accounts"). Every connector gets "Add account": a name for the account ("Northwind") and, for a
// connector that signs in with a token, that account's own token (write-only, never shown again). An OAuth connector's
// new account opens its sign-in at once. "Rename account" changes the name only; the account's tools keep their names
// (core/connector_accounts.py). botsSectionConnections.js draws the form under the connector's row.
import { api, el } from './api.js';
import { Button } from './botsUi.js';
import { field, textInput, secretInput } from './botsSectionConnections.js';

/** Whether a new account of this connector needs its own token (a token connector, not OAuth, not a local command). */
export const needsToken = server => server.mcp_type === 'http' && server.auth !== 'oauth' && (server.has_api_key || (server.header_names || []).length > 0);

/** The form's state: { mode: 'add' | 'rename', label, token, error, saving }. */
export const accountState = (mode, server) => ({ mode, label: mode === 'rename' ? (server.connector?.account || '') : '', token: '', error: '', saving: false });

/**
 * The form for `server` (a masked MCP record). `done(result)` gets the add or rename answer ({connector, sign_in_url?}).
 */
export function accountForm(state, server, { onCancel, done, redraw }) {
  const product = server.connector?.product || server.name;
  const label = textInput(state.label, { maxlength: '60', placeholder: 'For example: Work, or you@work.com', 'data-field': 'account-label' });
  label.addEventListener('input', () => { state.label = label.value; });
  const token = needsToken(server) && state.mode === 'add' ? secretInput({ maxlength: '8192', placeholder: 'This account’s token', 'data-field': 'account-token' }) : null;
  token?.addEventListener('input', () => { state.token = token.value; });
  const submit = async () => {
    if (!state.label.trim()) { state.error = 'Name the account first.'; redraw(); return; }
    if (token && !state.token.trim()) { state.error = 'Paste this account’s token.'; redraw(); return; }
    state.saving = true; state.error = ''; redraw();
    try {
      const result = state.mode === 'add'
        ? await api(`/api/mcp-connectors/${encodeURIComponent(server.id)}/accounts`, { method: 'POST', toast: false,
          body: JSON.stringify({ label: state.label.trim(), ...(token ? { token: state.token } : {}) }) })
        : await api(`/api/mcp-connectors/${encodeURIComponent(server.id)}/account`, { method: 'PUT', toast: false,
          body: JSON.stringify({ label: state.label.trim() }) });
      state.token = '';
      done(result);
    } catch (error) {
      state.saving = false; state.error = String(error.message || error).replace(/^\d+: /, ''); redraw();
    }
  };
  label.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); submit(); } });
  const save = Button({ label: state.mode === 'add' ? (server.auth === 'oauth' ? 'Add and sign in' : 'Add account') : 'Save name', variant: 'primary', disabled: state.saving, onClick: submit });
  save.setAttribute('data-act', state.mode === 'add' ? 'account-save' : 'account-rename-save');
  const cancel = Button({ label: 'Cancel', disabled: state.saving, onClick: onCancel });
  const first = server.connector?.default ? server.connector.account : 'the first account';
  const intro = state.mode === 'add'
    ? [`Another ${product} account, with its own ${server.auth === 'oauth' ? 'sign-in' : needsToken(server) ? 'token' : 'connection'}. Its tools are named after it, so chats and bots always know which account they use.`,
      `It starts with the same tool settings as ${first}: anything Off there is Off here too (change them under Tools).`,
      'It is off in your chats until you turn it on in a chat’s + > Connectors, or choose Use in every chat.',
      server.auth === 'oauth' ? 'If the sign-in page shows your other account, sign out there first or use another browser profile.' : ''].filter(Boolean)
    : ['The account’s name. Its tools keep their names.'];
  return el('div', { class: 'bots-conn-accountform', 'data-account-form': state.mode, 'data-server': server.name }, [
    ...intro.map(line => el('div', { class: 'bots-row-hint', text: line })),
    field('Account name', label),
    token ? field('Token', token, 'Saved encrypted and never shown again.') : null,
    state.error ? el('div', { class: 'bots-conn-status error', role: 'alert', text: state.error }) : null,
    el('div', { class: 'bots-conn-actions' }, [save, cancel]),
  ].filter(Boolean));
}
