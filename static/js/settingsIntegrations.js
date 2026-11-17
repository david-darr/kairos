// The chat and calendar side of Settings > Connections (moved out of views/settings.js on 2026-11-17, when "Integrations" and
// "Connected apps" became one page). These are the same things the old Integrations page offered, with the same requests:
// API services, CalDAV calendars, iCal feeds, CardDAV contacts, MCP tool servers kept for chats (sign-in, sync, remove), the
// GitHub token row, synced contacts and the MCP catalog. Nothing here changed what is sent or when; only the rows are drawn
// in the Bots row kit so both halves of the page look alike.
//
// createIntegrations({ onChange, closeSettings }) returns a controller the page (botsSectionConnections.js) drives:
//   load()              reads /api/integrations, /api/integrations/contacts (only when there are items) and /api/integrations/catalog
//   cards({query,mode,hideMcp}) the cards to show for the page's one search and filter; hideMcp leaves tool servers to the bots
//                       half (one row per server: /api/bots/mcp and /api/integrations read the same records by id)
//   keys()              the ids of what it lists, so the page can tell what is new
//   formCard()          the open "Add ..." form, or null
//   addItems()          the Add menu's rows for the kinds this page offers (API service, CalDAV, iCal, CardDAV, Email). Tool servers
//                       are added by the page's one "tool server" editor, which writes the same store.
//   destroy()           stops the sign-in polling
// Secrets stay masked: every key, token and password box is type=password with autocomplete off, never filled back in.
import { api, el, customSelect, toast, confirmDialog } from './api.js';
import { openOutside } from './browserPane.js';
import { addReaIntegration } from './reaSetup.js';
import { Button, Card } from './botsUi.js';
import { chip, field, statusBox } from './botsSectionConnections.js';

const errorText = problem => (problem?.message || String(problem)).replace(/^\d+: /, '');

export const INTEGRATION_KIND_LABELS = {
  api_service: 'API service',
  mcp_server: 'MCP tool server',
  caldav_calendar: 'CalDAV calendar',
  carddav_contacts: 'Contacts (CardDAV)',
  ical_feed: 'iCal feed',
};

const G = body => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
// Generic per-kind glyphs: brand logos would mean faking icons for services we do not actually connect to, or fetching them.
const CONNECTOR_ICONS = {
  api_service: G('<path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71"/>'),
  mcp_server: G('<path d="M9 2v6M15 2v6M12 17v5"/><path d="M6 8h12a2 2 0 012 2v2a6 6 0 01-6 6h-4a6 6 0 01-6-6v-2a2 2 0 012-2z"/>'),
  caldav_calendar: G('<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>'),
  ical_feed: G('<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M8 15h.01M12 15h.01M16 15h.01"/>'),
  carddav_contacts: G('<path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"/><circle cx="12" cy="7" r="4"/>'),
};

export function connectorIsConnected(item) {
  if (item.kind === 'api_service') return item.has_api_key || !!item.base_url;
  if (item.kind === 'mcp_server') return item.auth === 'oauth' ? item.signed_in : true; // sign-in servers count once signed in
  return item.last_synced_count != null; // dav/ical: connected once it has synced at least once
}

const GITHUB_URL = 'https://api.githubcopilot.com/mcp/';
const mark = kind => { const node = el('span', { class: 'bots-conn-mark', 'aria-hidden': 'true' }); node.innerHTML = CONNECTOR_ICONS[kind] || ''; return node; };
const rowMain = (title, hint) => el('span', { class: 'bots-conn-main static' }, [el('span', { class: 'bots-row-title', text: title }), hint ? el('span', { class: 'bots-row-hint' }, [].concat(hint)) : null]);

export function createIntegrations({ onChange, onRedraw, closeSettings, arrive = node => node, beforeForm } = {}) {
  let destroyed = false;
  const state = { items: [], contacts: [], catalog: [], error: '', form: null, catalogOpen: false, catalogQuery: '', github: null };
  const signing = new Map();   // item id -> the sign-in link while its browser sign-in is being waited on
  const changed = async (options) => { if (!destroyed) await onChange?.(options); };

  async function load() {
    state.error = '';
    try {
      state.items = await api('/api/integrations');
      const [contacts, catalog] = await Promise.all([state.items.length ? api('/api/integrations/contacts') : [], api('/api/integrations/catalog')]);
      state.contacts = contacts; state.catalog = catalog;
    } catch (problem) { state.error = errorText(problem); }
  }

  // -- sign in to a sign-in MCP server (core/mcp_oauth.py) -------------------------------------------------------------
  // The provider's page opens in a browser, the provider sends that browser back to this backend, and this polls until the
  // sign-in lands, fails, or times out. The link stays in the row in case no window appeared.
  async function signIn(itemId, name) {
    let started;
    try { started = await api(`/api/integrations/${itemId}/oauth/start`, { method: 'POST' }); }
    catch (problem) { toast(errorText(problem), 'error'); return; }
    if (started.signed_in) { toast(`Already signed in to ${name}`, 'success'); await changed(); return; }
    // The provider sends the browser back to Kairos's own address, so this sign-in happens in the system browser (browserPane.js openOutside).
    openOutside(started.url);
    signing.set(itemId, started.url);
    await changed();
    const deadline = Date.now() + 5 * 60 * 1000;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      if (destroyed) return; // the page was left
      let result;
      try { result = await api(`/api/integrations/${itemId}/oauth`); } catch { continue; }
      if (result.signed_in) { toast(`Signed in to ${name}`, 'success'); break; }
      if (!result.pending) { toast(result.error ? `Sign-in failed: ${result.error}` : 'Sign-in did not finish', 'error'); break; }
    }
    signing.delete(itemId);
    await changed({ background: true });
  }
  const signInLine = (itemId, url) => el('span', { class: 'bots-conn-actions' }, [el('span', { class: 'bots-row-hint', text: 'Waiting for sign-in…' }),
    el('a', { class: 'bots-row-hint mcp-signin-link', href: url, rel: 'noopener', text: 'Open the sign-in page', onclick: event => { event.preventDefault(); openOutside(url); } })]);

  // -- the rows -----------------------------------------------------------------------------------------------------
  function itemRow(item) {
    const connected = connectorIsConnected(item);
    const actions = [];
    if (item.kind === 'mcp_server' && item.auth === 'oauth') {
      if (signing.has(item.id)) actions.push(signInLine(item.id, signing.get(item.id)));
      else {
        actions.push(Button({ label: item.signed_in ? 'Sign in again' : 'Sign in', onClick: () => signIn(item.id, item.name) }));
        if (item.signed_in) actions.push(Button({ label: 'Sign out', onClick: async () => {
          await api(`/api/integrations/${item.id}/oauth`, { method: 'DELETE' });
          toast(`Signed out of ${item.name}`, 'success');
          await changed();
        } }));
      }
    }
    if (['caldav_calendar', 'carddav_contacts', 'ical_feed'].includes(item.kind)) {
      const sync = Button({ label: 'Sync now', onClick: async () => {
        sync.textContent = 'Syncing…';
        try { await api(`/api/integrations/${item.id}/sync`, { method: 'POST' }); toast(`${item.name} synced`, 'success'); }
        catch (problem) { toast(errorText(problem), 'error'); }
        await changed();
      } });
      actions.push(sync);
    }
    actions.push(Button({ label: 'Remove', variant: 'danger', onClick: async () => {
      const ok = await confirmDialog({
        title: 'Remove this integration?',
        message: `"${item.name}" will be disconnected and its stored credentials deleted.`,
        confirmLabel: 'Remove integration',
      });
      if (!ok) return;
      await api(`/api/integrations/${item.id}`, { method: 'DELETE' });
      toast('Integration removed', 'success');
      await changed();
    } }));
    const status = connected ? chip(item.auth === 'oauth' ? 'Signed in' : 'Connected', 'good') : chip(item.auth === 'oauth' ? 'Needs sign-in' : 'Not connected', 'quiet');
    return arrive(el('div', { class: 'bots-conn-item integration-row', 'data-integration': item.name, 'data-kind': item.kind }, [
      el('div', { class: 'bots-row bots-conn-row' }, [mark(item.kind), rowMain(item.name, INTEGRATION_KIND_LABELS[item.kind]), status, el('div', { class: 'bots-conn-actions' }, actions)]),
    ]), `integration:${item.id}`);
  }

  // GitHub: only its remote MCP server's automatic sign-in fails (no dynamic client registration, confirmed live), but GitHub
  // documents a personal-access-token fallback that works with the bearer-token field. Services with no such fallback are not
  // offered as fake "Connect" buttons. The token box and its state live here so a redraw of the page does not empty it.
  function githubRow() {
    if (!state.github) {
      const pat = el('input', { type: 'password', placeholder: 'GitHub personal access token', autocomplete: 'off', 'aria-label': 'GitHub personal access token', 'data-secret': 'true' });
      pat.hidden = true;
      const err = el('div', { class: 'bots-conn-status error', role: 'alert' });
      err.hidden = true;
      const connect = Button({ label: 'Connect' });
      connect.addEventListener('click', async () => {
        if (pat.hidden) { pat.hidden = false; pat.focus(); connect.textContent = 'Save'; return; }
        if (!pat.value.trim()) { err.textContent = 'A token is required.'; err.hidden = false; return; }
        try {
          await api('/api/integrations/mcp-server', { method: 'POST',
            body: JSON.stringify({ name: 'GitHub', mcp_type: 'http', url: GITHUB_URL, api_key: pat.value.trim() }) });
          state.github = null;
          await changed();
        } catch (problem) { err.textContent = errorText(problem); err.hidden = false; }
      });
      state.github = { pat, err, connect };
    }
    const { pat, err, connect } = state.github;
    return el('div', { class: 'bots-conn-item', 'data-github': 'true' }, [
      el('div', { class: 'bots-row bots-conn-row' }, [mark('mcp_server'),
        rowMain('GitHub', "GitHub's remote MCP server. Needs a personal access token: GitHub Settings, Developer settings, Personal access tokens."),
        chip('Not connected', 'quiet'), el('div', { class: 'bots-conn-actions' }, [pat, connect])]),
      err,
    ]);
  }

  // The MCP catalog (Hermes track 2026-09-23): known servers from core/mcp_catalog.json. Those needing no sign-in add in one
  // step; the rest are added as sign-in servers and go straight to signing in.
  function catalogCard() {
    const details = el('details', { class: 'mcp-catalog' });
    details.open = state.catalogOpen;
    details.addEventListener('toggle', () => { state.catalogOpen = details.open; });
    const search = el('input', { type: 'search', class: 'mcp-catalog-search', placeholder: 'Search servers', 'aria-label': 'Search catalog servers', value: state.catalogQuery });
    const list = el('div', { class: 'mcp-catalog-list' });
    const draw = () => {
      const q = search.value.trim().toLowerCase();
      state.catalogQuery = search.value;
      const shown = state.catalog
        .filter(s => !q || `${s.name} ${s.description}`.toLowerCase().includes(q))
        .sort((a, b) => (a.auth === 'none' ? 0 : 1) - (b.auth === 'none' ? 0 : 1) || a.name.localeCompare(b.name));
      list.replaceChildren(...shown.map(server => {
        let action;
        if (server.added) action = chip('Added', 'good');
        else if (server.id === 'rea') {
          action = Button({ label: 'Add', onClick: async event => {
            const button = event.currentTarget;
            button.disabled = true;
            try {
              const item = await addReaIntegration();
              if (item) { toast('REA added', 'success'); await changed(); }
              else button.disabled = false;
            } catch (problem) { toast(errorText(problem), 'error'); button.disabled = false; }
          } });
        } else if (server.auth === 'none') {
          action = Button({ label: 'Add', onClick: async event => {
            const button = event.currentTarget;
            button.disabled = true;
            try {
              await api('/api/integrations/mcp-server', { method: 'POST', body: JSON.stringify({ name: server.name, mcp_type: 'http', url: server.url }) });
              toast(`${server.name} added`, 'success');
              await changed();
            } catch (problem) { toast(problem.message, 'error'); button.disabled = false; }
          } });
        } else {
          action = el('span', { class: 'bots-conn-actions' });
          action.append(Button({ label: 'Add and sign in', onClick: async event => {
            const button = event.currentTarget;
            button.disabled = true;
            let item;
            try {
              item = await api('/api/integrations/mcp-server', { method: 'POST', body: JSON.stringify({ name: server.name, mcp_type: 'http', url: server.url, auth: 'oauth' }) });
            } catch (problem) { toast(problem.message, 'error'); button.disabled = false; return; }
            await signIn(item.id, server.name);
          } }));
        }
        return el('div', { class: 'bots-conn-item mcp-catalog-row', 'data-server': server.id }, [el('div', { class: 'bots-row bots-conn-row' }, [
          mark('mcp_server'),
          rowMain(server.name, [server.description, server.docs ? el('a', { class: 'bots-row-hint', href: server.docs, target: '_blank', rel: 'noopener', text: ' Documentation' }) : null]),
          action])]);
      }));
      if (!shown.length) list.append(el('div', { class: 'bots-conn-empty' }, [el('div', { class: 'bots-row-hint', text: 'No server matches.' })]));
    };
    search.addEventListener('input', draw);
    details.append(
      el('summary', { text: `Browse the MCP catalog (${state.catalog.length} servers)` }),
      el('p', { class: 'bots-row-hint mcp-catalog-note', text: 'Added tool servers are available in chats: Claude directly, and local and API models through Kairos. Codex can use REA through Kairos\'s bridge. Select REA in each chat or Forge session. Tool calls follow the chat\'s permission mode. Sign-in, when needed, happens in a browser on this computer.' }),
      el('div', { class: 'mcp-catalog-tools' }, [search]), list,
    );
    draw();
    return Card({ label: 'Catalog', children: [details] });
  }

  // -- forms --------------------------------------------------------------------------------------------------------------
  // One open form at a time. The form's node is kept in state, so a redraw of the page moves it and does not empty its boxes.
  function openForm({ title, description, fields, submit, label = 'Add' }) {
    const err = el('div', { class: 'bots-conn-status error', role: 'alert' });
    err.hidden = true;
    const cancel = Button({ label: 'Cancel', onClick: () => { state.form = null; onRedraw?.(); } });
    const save = Button({ label, variant: 'primary' });
    save.addEventListener('click', async () => {
      err.hidden = true; err.textContent = '';
      const problem = fields.check?.();
      if (problem) { err.textContent = problem; err.hidden = false; return; }
      save.disabled = true;
      const before = save.textContent;
      if (label.includes('Sync')) save.textContent = 'Syncing…';
      try { await submit(); state.form = null; }
      catch (problem2) { err.textContent = errorText(problem2); err.hidden = false; save.disabled = false; save.textContent = before; }
    });
    const node = Card({ label: title, className: 'bots-conn-editor-card integration-form', children: [el('div', { class: 'bots-conn-editor' }, [
      description ? el('div', { class: 'bots-row-hint', text: description }) : null,
      ...fields.rows, err, el('div', { class: 'bots-conn-buttons' }, [save, cancel])])] });
    beforeForm?.();
    state.form = { node };
    onRedraw?.();
    node.querySelector('input')?.focus();
  }
  const plain = (attrs = {}) => el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', ...attrs });
  const secret = (attrs = {}) => el('input', { type: 'password', autocomplete: 'off', 'data-secret': 'true', ...attrs });
  const done = async () => { await changed(); };

  function davForm(kind) {
    const isCal = kind === 'caldav_calendar';
    const name = plain({ placeholder: 'Name', 'aria-label': 'Name' });
    const url = plain({ placeholder: isCal ? 'Calendar collection URL' : 'Address book collection URL' });
    const user = plain({ placeholder: 'Username' });
    const pass = secret({ placeholder: 'Password' });
    openForm({
      title: isCal ? 'Add a CalDAV calendar' : 'Add contacts (CardDAV)',
      description: 'One-way read sync into Kairos, nothing written back. Use a specific calendar or address-book collection URL, not the server root.',
      label: 'Add and sync',
      fields: { rows: [field('Name', name), field('URL', url), field('Username', user), field('Password', pass)],
        check: () => (!name.value.trim() || !url.value.trim() || !user.value.trim() || !pass.value) ? 'All fields are required.' : null },
      submit: async () => {
        await api(`/api/integrations/${isCal ? 'caldav' : 'carddav'}`, { method: 'POST',
          body: JSON.stringify({ name: name.value.trim(), url: url.value.trim(), username: user.value.trim(), password: pass.value }) });
        state.form = null; await done();
      },
    });
  }
  function icalForm() {
    const name = plain({ placeholder: 'Name' });
    const url = plain({ placeholder: 'https://… or webcal://… .ics feed URL' });
    const user = plain({ placeholder: 'Only if the feed needs it' });
    const pass = secret({ placeholder: 'Optional' });
    openForm({
      title: 'Add an iCal feed',
      description: "A single .ics subscription URL, such as Google Calendar's secret iCal address or an Apple share link. One-way read sync.",
      label: 'Add and sync',
      fields: { rows: [field('Name', name), field('Feed URL', url), field('Username', user), field('Password', pass)],
        check: () => (!name.value.trim() || !url.value.trim()) ? 'Name and URL are required.' : null },
      submit: async () => {
        await api('/api/integrations/ical', { method: 'POST', body: JSON.stringify({
          name: name.value.trim(), url: url.value.trim(), username: user.value.trim() || null, password: pass.value || null }) });
        state.form = null; await done();
      },
    });
  }
  function apiServiceForm() {
    const name = plain({ placeholder: 'Name' });
    const url = plain({ placeholder: 'Base URL' });
    const key = secret({ placeholder: 'Optional' });
    openForm({
      title: 'Add an API service',
      fields: { rows: [field('Name', name), field('Base URL', url), field('API key', key)],
        check: () => (!name.value.trim() || !url.value.trim()) ? 'Name and URL are required.' : null },
      submit: async () => {
        await api('/api/integrations/api-service', { method: 'POST',
          body: JSON.stringify({ name: name.value.trim(), base_url: url.value.trim(), api_key: key.value.trim() || null }) });
        state.form = null; await done();
      },
    });
  }
  // The old chat-side tool server form, kept for what the bots editor cannot store: a name as typed (the catalog, GitHub and REA use
  // capitals), a plain http:// address on another machine, a token sent to a local command as MCP_API_KEY, a sign-in server with no
  // client block. It posts to /api/integrations/mcp-server exactly as before; when editing it adds replace_id (and keep_api_key when
  // the token box is left blank) and keeps auth "oauth", so a sign-in is never silently dropped.
  function mcpServerForm(server = null) {
    const editing = !!server;
    const name = plain({ placeholder: 'Name', value: server?.name || '' });
    const type = customSelect({}, [el('option', { value: 'stdio', text: 'Local command (stdio)' }), el('option', { value: 'http', text: 'Remote URL (http)' })]);
    type.value = server ? (server.mcp_type === 'stdio' ? 'stdio' : 'http') : 'stdio';
    const cmd = plain({ placeholder: 'npx @scope/server', value: server?.mcp_type === 'stdio' ? [server.command, ...(server.args || [])].filter(Boolean).join(' ') : '' });
    const url = plain({ placeholder: 'https://example.com/mcp', value: server?.url || '' });
    const key = secret({ placeholder: server?.has_api_key ? 'Saved; leave blank to keep' : 'Optional' });
    const oauth = el('input', { type: 'checkbox', 'aria-label': 'Signs in with the provider (OAuth)' });
    oauth.checked = server?.auth === 'oauth';
    const cmdRow = field('Command', cmd), urlRow = field('URL', url);
    const oauthRow = el('label', { class: 'bots-conn-check' }, [oauth, el('span', { text: 'Signs in with the provider (OAuth). Kairos asks you to sign in once it is saved.' })]);
    // Where this server points now, as saved: a saved token follows the server, never a new address.
    const sameTarget = () => {
      if (!editing || (type.value === 'stdio') !== (server.mcp_type === 'stdio')) return false;
      return type.value === 'stdio' ? cmd.value.trim().split(/\s+/).join(' ') === [server.command, ...(server.args || [])].filter(Boolean).join(' ') : url.value.trim() === (server.url || '');
    };
    const sync = () => { const stdio = type.value === 'stdio'; cmdRow.hidden = !stdio; urlRow.hidden = stdio; oauthRow.hidden = stdio; };
    sync();
    type.addEventListener('change', sync);
    openForm({
      title: editing ? `Edit ${server.name}` : 'Add an advanced tool server',
      description: 'The older form: any name, a token, and an http address. A registered server widens what the models can really do. Open chats pick up a change on their next message.',
      label: editing ? 'Save changes' : 'Add',
      fields: { rows: [field('Name', name), field('Type', type), cmdRow, urlRow, field('Auth token', key), oauthRow],
        check: () => {
          if (!name.value.trim()) return 'Name is required.';
          if (type.value === 'stdio' && !cmd.value.trim()) return 'A command is required for a local server.';
          if (type.value !== 'stdio' && !url.value.trim()) return 'A URL is required for a remote server.';
          if (editing && server.has_api_key && !key.value.trim() && !sameTarget()) return "Enter the token again: the server's address changed.";
          return null;
        } },
      submit: async () => {
        const isStdio = type.value === 'stdio';
        const parts = cmd.value.trim().split(/\s+/);
        const body = { name: name.value.trim(), mcp_type: type.value, command: isStdio ? parts[0] : null, args: isStdio ? parts.slice(1) : null,
          url: isStdio ? null : url.value.trim(), api_key: key.value.trim() || null };
        if (!isStdio && oauth.checked) body.auth = 'oauth';
        if (editing) { body.replace_id = server.id; if (!body.api_key && server.has_api_key && sameTarget()) body.keep_api_key = true; }
        await api('/api/integrations/mcp-server', { method: 'POST', body: JSON.stringify(body) });
        state.form = null; await done();
      },
    });
  }

  // -- what the page asks for ----------------------------------------------------------------------------------------------
  const matches = (item, query) => !query || item.name.toLowerCase().includes(query.toLowerCase());
  const shows = (item, mode) => {
    if (mode === 'mcp') return item.kind === 'mcp_server';
    const connected = connectorIsConnected(item);
    return mode === 'connected' ? connected : mode === 'not_connected' ? !connected : true;
  };

  function cards({ query = '', mode = 'all', hideMcp = false } = {}) {
    const out = [];
    if (state.error) out.push(statusBox(`Integrations could not be read: ${state.error}`, 'error'));
    const githubAdded = state.items.some(i => i.kind === 'mcp_server' && i.url === GITHUB_URL);
    if (!githubAdded && ['all', 'not_connected', 'mcp'].includes(mode) && (!query || 'github'.includes(query.toLowerCase()))) {
      out.push(Card({ label: 'Popular', children: [githubRow()] }));
    }
    const own = hideMcp ? state.items.filter(item => item.kind !== 'mcp_server') : state.items;
    const list = own.filter(item => matches(item, query) && shows(item, mode));
    const total = own.length;
    // Nothing to show for a search or filter means no card at all, so the page can say once that nothing matches.
    if (total === 0 ? mode === 'all' && !query : list.length) {
      out.push(Card({ label: `Your integrations${total ? ` (${total})` : ''}`, className: 'integrations-list', children: total === 0
        ? [el('div', { class: 'bots-conn-empty' }, [el('div', { class: 'bots-row-hint', text: 'No integrations yet. Add one, or pick a server from the catalog below.' })])]
        : list.map(itemRow) }));
    }
    if (mode === 'all' && state.contacts.length) {
      const contacts = state.contacts.filter(c => !query || String(c.name).toLowerCase().includes(query.toLowerCase()));
      if (contacts.length) out.push(Card({ label: 'Synced contacts', children: [el('div', { class: 'bots-row-hint bots-conn-card-note', text: 'There is no Contacts tab yet, so they are listed here.' }),
        ...contacts.map(c => el('div', { class: 'bots-conn-item' }, [el('div', { class: 'bots-row bots-conn-row' }, [
          rowMain(c.name, [c.email, c.phone].filter(Boolean).join(' · '))])]))] }));
    }
    if (['all', 'mcp'].includes(mode) && !query) out.push(catalogCard());
    return out;
  }

  const advancedItems = () => [{ label: 'Advanced tool server (token, http address)', iconName: 'wrench', onSelect: () => mcpServerForm() }];
  const addItems = () => [
    { label: 'API service', iconName: 'plug', onSelect: apiServiceForm },
    { label: 'CalDAV calendar', iconName: 'calendar-clock', onSelect: () => davForm('caldav_calendar') },
    { label: 'iCal feed', iconName: 'calendar-clock', onSelect: icalForm },
    { label: 'Contacts (CardDAV)', iconName: 'user', onSelect: () => davForm('carddav_contacts') },
    { label: 'Email (IMAP/SMTP)', iconName: 'send', onSelect: () => {
      // Email has full account management as its own tab; jump there.
      closeSettings?.();
      document.querySelector('.nav-item[data-tab="email"]')?.click();
    } },
  ];

  return {
    load, cards, addItems, advancedItems, editServer: mcpServerForm,
    formCard: () => state.form?.node || null,
    closeForm() { state.form = null; },
    keys: () => state.items.map(item => `integration:${item.id}`),
    get itemCount() { return state.items.length; },
    destroy() { destroyed = true; signing.clear(); },
  };
}
