// Connections: apps and MCP servers (Phase 2, unit U5). Settings mounts it as the one "Connectors" page (2026-11-17: it
// replaced both "Connected apps" and "Integrations"; ctx.legacy brings in the chat and calendar half, settingsIntegrations.js).
// Connectors page (feat/connectors-page, 2026-12-02): the app list is the directory; each connector's tools are set to
// Allowed / Ask / Off (connectorTools.js); "Add custom connector" takes an https address and a sign-in
// (connectorsCustom.js); ctx.messaging brings in the messaging channels (connectorsMessaging.js); the import shows a
// local command whole and saves it only once the person confirms it; connectorsClaude.js lists what Claude's own sign-in brings.
// mount(host, ctx) -> {destroy, refresh, flush}; safe to destroy while requests are pending. ctx: agentId (optional),
// state.agent, advanced, flush(), refresh(), go(section), legacy (true to include integrations), close() (closes Settings).
//
// What it shows: the apps a bot can be given (MCP servers and their sign-ins, Google accounts, mailboxes, HighLevel, X
// research, Whop) with search, categories, account aliases, reconnect and disconnect and which bots use each; the
// MCP servers themselves (on/off, test, edit, remove, sign in and out, a probe strip); the editor that reads a pasted
// link, setup command or config block (botsMcpPaste.js); and the import from this computer's other AI tools.
// Secrets are write-only everywhere: a saved header or variable shows as "saved" and is never read back.
import { api, el, confirmDialog, toast } from './api.js';
import { Card, Segmented, SwitchRow, Button, IconButton, PageHeader, loadBotsCss } from './botsUi.js';
import { icon } from './botsIcons.js';
import { segmented } from './kairosParts.js';
import { openOutside } from './browserPane.js';
import { readMcpPaste } from './botsMcpPaste.js';
import { loadTools, toolsPanel, toolsState } from './connectorTools.js';
import { customCard, emptyCustom } from './connectorsCustom.js';
import { createMessaging } from './connectorsMessaging.js';
import { createClaudeConnectors } from './connectorsClaude.js';
import { createMicrosoftCard } from './microsoftAccounts.js';
import { accountForm, accountState } from './connectorsAccounts.js';
import { connectorMark } from './connectorMarks.js';
import { createBoard } from './connectorsBoard.js';
import { appsOn } from './chatApps.js';
import { takeWantedConnector } from './connectorOpen.js';
import {
  STATE_LABEL, accountLabel, aliasNeeded, appAction, appSections, diagnostic, draftFromPaste, draftFromServer, draftToBody, emptyDraft,
  FILTERS, filterApps, importKey, importSummary, limitedLabel, messageOf, probeAction, probeText, probeTone, selectable, serverBadges,
  NAME_RE, serverConnected, serverHealth, stateTone, usedByLabel, validateDraft,
} from './botsConnectionsModel.js';

export const CONNECTIONS_CSS = '/static/css/bots-connections.css';

// -- small shared pieces (the Keys and Logins pages use them too) ---------------------------------------------------
export function statusBox(text, kind = '') {
  return el('div', { class: `bots-conn-status ${kind}`.trim(), role: kind === 'error' ? 'alert' : 'status', text });
}
export function chip(text, tone = '') { return el('span', { class: `bots-conn-chip ${tone}`.trim(), text }); }
let fieldId = 0;
export function field(label, input, hint = '') {
  const id = `bots-conn-f${++fieldId}`;
  input.id = id;
  return el('div', { class: 'bots-conn-field' }, [el('label', { for: id, text: label }), input, hint ? el('div', { class: 'bots-row-hint', text: hint }) : null]);
}
export function textInput(value = '', attrs = {}) {
  const node = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', ...attrs });
  node.value = value;
  return node;
}
// A write-only box: autocomplete off, never filled from a saved value, shown as dots.
export function secretInput(attrs = {}) {
  return el('input', { type: 'password', autocomplete: 'new-password', spellcheck: 'false', 'data-secret': 'true', ...attrs });
}
export function openLink(url) { window.open(url, '_blank', 'noopener'); }

const initials = label => String(label || '?').trim().slice(0, 1).toUpperCase();
// A connector's own mark (connectorMarks.js) when the record says which product it is; the initial as before otherwise.
function markFor(label, connector, icon) {
  const box = el('span', { class: 'bots-conn-mark', 'aria-hidden': 'true' });
  if (connector) { box.classList.add('has-connector-mark'); box.append(connectorMark({ mark: connector.mark, color: connector.color, icon, name: connector.product }, 30)); }
  else box.textContent = initials(label);
  return box;
}

export function mount(host, ctx = {}) {
  loadBotsCss('/static/css/bots.css');
  loadBotsCss(CONNECTIONS_CSS);
  const root = el('div', { class: 'bots-conn', 'data-section': 'connections' });
  host.append(root);

  let destroyed = false, loading = true, loadError = '', generation = 0, busy = '', notice = '', formError = '';
  let inventory = { apps: [], categories: [], bots_without_apps: [] };
  let servers = [], limit = 20;
  const view = { query: '', category: '', mode: 'all' };
  const openApps = new Set(), probes = new Map(), pendingAlias = new Map();
  let editor = null;            // { draft, found, error, pasted, saving }
  let custom = null;            // the "Add custom connector" form's draft (connectorsCustom.js), or null
  const openTools = new Set(), toolStates = new Map();   // connectors whose tools are open, and what each has loaded
  const accountForms = new Map();   // connector id -> its open Add account / Rename account form (connectorsAccounts.js)
  // The page as drawn for connected apps (connectorsBoard.js, host feature chat_app_results): null while the feature is off or not
  // read yet. Its search and Add stand beside the page's title, so a page that takes the title over (a channel's) gives them back.
  let board = null, boardRead = null, finding = false;
  const headEnd = el('div', { class: 'conn-head-end', 'data-app-mode': 'bots' });
  const pageHead = ctx.page && Object.create(ctx.page, { actions: { value: nodes => ctx.page.actions(nodes?.length ? nodes : board ? [headEnd] : []) } });
  const messaging = ctx.messaging ? createMessaging(pageHead) : null;
  const claudeOwn = createClaudeConnectors(() => draw(true));   // connectors through Claude's own sign-in (connectorsClaude.js)
  // Microsoft 365's app registration and accounts (microsoftAccounts.js), only on the Settings page, not inside a bot.
  const microsoft = ctx.messaging ? createMicrosoftCard() : null;
  let imported = { scan: null, scanning: false, error: '', picks: new Set(), confirmed: new Set(), outcome: null };
  let waiting = null, pollTimer = 0;
  let appsError = '';           // set when the apps could not be read but the chat and calendar half still shows
  // The chat and calendar half of the page, when Settings asks for it. Loaded on demand so the standalone page does not pay for it.
  let integ = null, integLoaded = false;
  let legacyError = '', legacyTries = 0, legacyLoading = null;
  // Animate only on arrival: a row rises once, and only when its record is NEW since the last read. A filter or a search that
  // reveals a row that was already there, and any redraw, never replays an entrance.
  let knownKeys = null;
  const fresh = new Set();
  let arrivalIndex = 0, justOpened = '';
  function noteKeys() {
    const keys = new Set([...inventory.apps.map(a => `app:${a.id}`), ...servers.map(s => `server:${s.id}`), ...(integ ? integ.keys() : [])]);
    if (knownKeys) for (const key of keys) if (!knownKeys.has(key)) fresh.add(key);
    knownKeys = keys;
  }
  function arrive(node, key) {
    if (fresh.delete(key)) { node.classList.add('rd-arrive'); node.style.setProperty('--i', String(Math.min(arrivalIndex++, 6))); }
    return node;
  }
  // The chat and calendar half is a separate module. A failed import is not kept: the next load (Retry) imports it again, with a
  // changed address the second time on, because a browser may remember a failed module address.
  function ensureLegacy() {
    if (!ctx.legacy || integ) return Promise.resolve();
    // The first try is a literal import, so the website demo's bundle includes the module (2026-11-25).
    legacyLoading ||= (legacyTries++ ? import(`./settingsIntegrations.js?retry=${legacyTries}`) : import('./settingsIntegrations.js')).then(module => {
      if (destroyed) return;
      legacyError = '';
      integ = module.createIntegrations({ arrive, closeSettings: ctx.close, onRedraw: () => draw(),
        beforeForm: () => { editor = null; custom = null; },
        // A change through the integrations routes can add, change or remove a tool server, so both halves are read again.
        onChange: async (options) => { integLoaded = false; await load(true, !!options?.background); } });
    }).catch(() => { legacyError = 'The calendar, contact and API service part of this page could not be loaded.'; }).finally(() => { legacyLoading = null; });
    return legacyLoading;
  }

  const stop = () => { clearTimeout(pollTimer); pollTimer = 0; waiting = null; };

  // -- data -----------------------------------------------------------------------------------------------------------
  async function load(quiet = false, background = false) {
    const mine = ++generation;
    loading = !inventory.apps.length && !quiet; loadError = ''; appsError = '';
    if (loading) draw();
    try {
      await (boardRead ||= appsOn().then(on => { if (on && ctx.embedded && !destroyed) startBoard(); }));
      await ensureLegacy();
      // The chat and calendar half reads once, and again only when it changes itself or the page is refreshed; a bots action
      // (quiet) does not re-read it. It never rejects: it keeps its own error for the page to show.
      const legacy = integ && (!quiet || !integLoaded) ? integ.load().then(() => { integLoaded = true; }) : null;
      let apps, mcp;
      try { [apps, mcp] = await Promise.all([api('/api/bots/connections', { toast: false }), api('/api/bots/mcp', { toast: false }), board?.load()]); }
      finally { await legacy; }
      if (destroyed || mine !== generation) return;
      inventory = apps; servers = mcp.servers || []; limit = mcp.limit || 20;
      noteKeys();
      openWanted();
    } catch (error) {
      if (destroyed || mine !== generation) return;
      // With the chat and calendar half present, a failure to read the apps must not hide it (the old Integrations page did
      // not depend on the apps' requests): say so above it and keep going.
      if (integ) appsError = messageOf(error); else loadError = messageOf(error);
    }
    loading = false;
    draw(background);
  }

  async function run(label, call, { done = '' } = {}) {
    if (busy || destroyed) return false;
    busy = label; formError = ''; notice = '';
    draw();
    try {
      await ctx.flush?.();
      await call();
      if (!destroyed && done) notice = done;
      return true;
    } catch (error) {
      if (!destroyed) formError = messageOf(error);
      return false;
    } finally {
      busy = '';
      if (!destroyed) draw();
    }
  }

  // After a sign-in link opens, look for the account for up to five minutes.
  function watchFor(service, url = '') {
    stop();
    waiting = { service, url, until: Date.now() + 5 * 60 * 1000 };
    const tick = async () => {
      if (destroyed || !waiting || Date.now() > waiting.until) { stop(); if (!destroyed) draw(true); return; }
      // A tool server's own sign-in says when it failed (core/mcp_oauth.py): show that, never a wait that goes nowhere.
      const mcpId = /^[0-9a-f]{12}$/.test(service) ? service : '';
      const signIn = mcpId ? await api(`/api/integrations/${encodeURIComponent(mcpId)}/oauth`, { toast: false }).catch(() => null) : null;
      if (destroyed || !waiting) return;
      if (signIn && !signIn.pending && signIn.error && !signIn.signed_in) {
        stop(); formError = `Signing in did not finish: ${signIn.error}`; notice = ''; await load(true, true); draw(true); return;
      }
      await load(true, true);
      const found = inventory.apps.find(a => a.id === service || a.integration_id === service);
      if (found && ['connected', 'added'].includes(found.state)) { stop(); notice = board ? '' : `${found.label} is connected.`; draw(true); return; }   // the board opens its row
      if (signIn && !signIn.pending && signIn.error) { stop(); formError = `Signing in did not finish: ${signIn.error}`; notice = ''; draw(true); return; }
      pollTimer = setTimeout(tick, 3000);
    };
    pollTimer = setTimeout(tick, 3000);
  }

  // -- app actions ----------------------------------------------------------------------------------------------------
  async function authorize(app, account = null) {
    const alias = pendingAlias.get(app.id) || '';
    return run('authorize', async () => {
      const body = {}; if (alias) body.alias = alias; if (account) body.account = account;
      const result = await api(`/api/bots/connections/${encodeURIComponent(app.id)}/authorize`, { method: 'POST', toast: false, body: JSON.stringify(body) });
      pendingAlias.delete(app.id);
      if (result.url) {
        // The provider sends the browser back to Kairos's own address, so the sign-in happens in the system browser (openOutside), as
        // the old chat-side row did; the app's own windows refuse that redirect.
        openOutside(result.url);
        notice = `Finish signing in to ${app.label} in the window that opened.`;
        watchFor(result.integration_id || app.id, result.url);
      } else if (result.signed_in) notice = `Already signed in to ${app.label}.`;
      else notice = result.note || `${app.label} was added.`;
      if (board && result.added) { notice = ''; probes.set(result.added, await api(`/api/bots/mcp/${encodeURIComponent(result.added)}/test`, { method: 'POST', toast: false })); }   // no sign-in: seen to work at once
      await load(true);
    });
  }
  async function addWhop() {
    const spec = { name: 'whop', transport: 'http', url: 'https://mcp.whop.com/mcp', enabled: false };
    return run('whop', async () => {
      await api('/api/bots/mcp', { method: 'POST', toast: false, body: JSON.stringify(spec) });
      await load(true);
    }, { done: 'Whop was added switched off. Review it under MCP servers, then turn it on.' });
  }
  function primary(app) {
    const action = appAction(app);
    if (action.kind === 'authorize' || action.kind === 'reconnect' || action.kind === 'sign-in') {
      if (action.kind === 'sign-in' || (app.kind === 'mcp' && !app.id.startsWith('catalog:'))) return signIn(app);
      return authorize(app);
    }
    if (action.kind === 'test') return testServer(app.id);
    if (action.kind === 'add-whop') return addWhop();
    if (action.kind === 'keys') return ctx.go ? ctx.go('keys') : toast('Open Keys to add it.', 'info');
    if (action.kind === 'setup') return document.querySelector('.nav-item[data-tab="email"]')?.click();
    return undefined;
  }
  async function disconnect(app, account) {
    if (!await confirmDialog({ title: `Disconnect ${accountLabel(account)}?`, message: ['google', 'microsoft'].includes(app.id) ? 'Bots lose access to this account. You can connect it again later.' : 'You will need to sign in again to use it.', confirmLabel: 'Disconnect' })) return;
    await run('disconnect', async () => {
      await api(`/api/bots/connections/${encodeURIComponent(app.id)}/accounts/${encodeURIComponent(account.id)}`, { method: 'DELETE', toast: false });
      await load(true);
    }, { done: 'Disconnected.' });
  }
  const saveAlias = (app, account, value) => run('alias', async () => {
    await api(`/api/bots/connections/${encodeURIComponent(app.id)}/accounts/${encodeURIComponent(account.id)}/alias`, { method: 'PUT', toast: false, body: JSON.stringify({ alias: value }) });
    await load(true);
  }, { done: 'Alias saved.' });

  // -- server actions -------------------------------------------------------------------------------------------------
  async function testServer(id) {
    probes.set(id, { state: 'testing' });
    draw();
    await run('test', async () => {
      const result = await api(`/api/bots/mcp/${encodeURIComponent(id)}/test`, { method: 'POST', toast: false });
      probes.set(id, result);
      await load(true);
    });
    if (probes.get(id)?.state === 'testing') probes.delete(id);
    draw();
  }
  async function signIn(app) {
    const id = app.id;
    return run('sign-in', async () => {
      const result = await api(`/api/bots/mcp/${encodeURIComponent(id)}/sign-in`, { method: 'POST', toast: false });
      if (result.url) { openOutside(result.url); notice = `Finish signing in to ${app.label || 'the server'} in the window that opened.`; watchFor(id, result.url); }
      else notice = 'Already signed in.';
      await load(true);
    });
  }
  const signOut = server => run('sign-out', async () => { await api(`/api/bots/mcp/${encodeURIComponent(server.id)}/sign-out`, { method: 'POST', toast: false }); await load(true); }, { done: 'Signed out.' });
  const toggle = (server, on) => run('toggle', async () => {
    await api(`/api/bots/mcp/${encodeURIComponent(server.id)}`, { method: 'PATCH', toast: false, body: JSON.stringify({ enabled: on }) });
    await load(true);
  });
  async function removeServer(server) {
    if (!await confirmDialog({ title: `Disconnect ${server.name}?`, message: 'Bots and chats both lose this connector, and its sign-in and saved keys are deleted.', confirmLabel: 'Disconnect' })) return;
    await run('remove', async () => {
      await api(`/api/bots/mcp/${encodeURIComponent(server.id)}`, { method: 'DELETE', toast: false });
      probes.delete(server.id); openTools.delete(server.id); toolStates.delete(server.id);
      if (editor?.draft.id === server.id) editor = null;
      await load(true);
    }, { done: `${server.name} was removed.` });
  }
  async function saveEditor() {
    const draft = editor.draft, editing = !!draft.id;
    const problem = validateDraft(draft, { editing });
    if (problem) { editor.error = problem; draw(); return; }
    editor.error = '';
    const body = draftToBody(draft);
    const ok = await run('save-server', async () => {
      const saved = editing
        ? await api(`/api/bots/mcp/${encodeURIComponent(draft.id)}`, { method: 'PATCH', toast: false, body: JSON.stringify(body) })
        : await api('/api/bots/mcp', { method: 'POST', toast: false, body: JSON.stringify(body) });
      editor = null;
      await load(true);
      // A new server is tested at once, so the person sees whether it works.
      if (saved?.id && saved.enabled) { probes.set(saved.id, { state: 'testing' }); draw(); probes.set(saved.id, await api(`/api/bots/mcp/${encodeURIComponent(saved.id)}/test`, { method: 'POST', toast: false })); await load(true); }
    }, { done: editing ? `${draft.name} was saved.` : `${draft.name} was added.` });
    if (!ok && editor) { editor.error = formError; formError = ''; draw(); }
  }

  // -- setup import -----------------------------------------------------------------------------------------------------
  async function scan() {
    imported = { scan: null, scanning: true, error: '', picks: new Set(), confirmed: new Set(), outcome: null };
    draw();
    try { imported.scan = await api('/api/bots/setup-import', { toast: false }); } catch (error) { imported.error = messageOf(error); }
    imported.scanning = false;
    if (!destroyed) draw();
  }
  async function applyImport() {
    const scanned = imported.scan; if (!scanned) return;
    const chosen = selectable(scanned.mcp).filter(r => imported.picks.has(importKey(r)));
    const mcp = chosen.map(r => ({ tool: r.tool, name: r.name }));
    const skills = selectable(scanned.skills).filter(r => imported.picks.has(importKey({ tool: r.tool, name: r.folder }))).map(r => ({ tool: r.tool, folder: r.folder }));
    if (!mcp.length && !skills.length) { formError = 'Choose something to import first.'; draw(); return; }
    // A local command is imported only with its whole command line confirmed, exactly as shown (the server checks it too).
    const unread = chosen.filter(r => r.command_line && !imported.confirmed.has(importKey(r)));
    if (unread.length) { formError = `Read and confirm the command of ${unread.map(r => r.name).join(', ')} first.`; draw(); return; }
    const confirm = chosen.filter(r => r.command_line).map(r => ({ tool: r.tool, name: r.name, command_line: r.command_line }));
    await run('import', async () => {
      imported.outcome = await api('/api/bots/setup-import', { method: 'POST', toast: false, body: JSON.stringify(confirm.length ? { mcp, skills, confirm } : { mcp, skills }) });
      imported.picks = new Set(); imported.confirmed = new Set();
      await load(true);
    });
  }

  // -- the page as drawn for connected apps (connectorsBoard.js) ---------------------------------------------------------
  function startBoard() {
    board = createBoard({
      chip, run, reload: () => load(true), redraw: () => draw(), tools: row => row.apps.forEach(app => toolStates.has(app.id) && loadTools(app.id, toolStates.get(app.id), () => draw(true))), busy: () => !!busy, full: limitBlock, servers: () => servers, waiting: () => waiting,
      stateLabel: state => STATE_LABEL[state] || state,
      describe: row => {
        const words = (row.use && row.app.description === 'An MCP tool server.' ? servers.find(s => s.id === row.app.id)?.url || 'Runs on this computer.' : row.app.description || '').replace(/^https:\/\/([^/]+).*$/, '$1');
        const n = row.use ? row.use.accounts.length : (row.app.accounts || []).length;
        return n > 1 ? `${words.replace(/\.$/, '')}, ${n} accounts.` : words;
      },
      cancel: () => { stop(); notice = ''; draw(); }, reopen: () => waiting?.url && openOutside(waiting.url),
      connect: app => primary(app), signIn, signOut, detail: appDetail,
      account: (server, mode) => openAccount(server, mode, 'board'),
      form: server => accountForms.get(server.id)?.where === 'board' ? accountForm(accountForms.get(server.id), server, { redraw: () => draw(),
        onCancel: () => { accountForms.delete(server.id); draw(); }, done: result => accountSaved(server, result) }) : null,
      more: row => [el('div', { class: 'bots-row-hint', text: usedByLabel(row.app) }), ...servers.filter(s => row.apps.some(app => app.id === s.id)).map(serverRow)],
    });
    root.classList.add('is-board');
    root.closest('.set-page')?.classList.add('has-conn-board');
    ctx.page?.actions([headEnd]);
  }
  // Opened for one app, from a chat's "@" list (connectorOpen.js): its row, or the search when an app is to be added.
  function openWanted() {
    const wanted = board && takeWantedConnector();
    if (!wanted) return;
    const id = wanted.id ? board.show(inventory, wanted.id) : '';
    if (!id) finding = true;
    setTimeout(() => {
      if (destroyed) return;
      const node = id ? root.querySelector(`[data-app="${CSS.escape(id)}"]`) : root.querySelector('.bots-conn-search');
      node?.scrollIntoView({ block: id ? 'center' : 'nearest' });
      (id ? node?.querySelector('.bots-btn, button') : node)?.focus({ preventScroll: true });
    }, 60);
  }

  // -- drawing: apps ----------------------------------------------------------------------------------------------------
  function appRow(app) {
    const isOpen = openApps.has(app.id);
    const action = appAction(app);
    const toggleOpen = () => { if (isOpen) openApps.delete(app.id); else { openApps.add(app.id); justOpened = app.id; } draw(); justOpened = ''; };
    const row = arrive(el('div', { class: 'bots-conn-item', 'data-app': app.id, 'data-state': app.state }, [
      el('div', { class: 'bots-row bots-conn-row' }, [
        markFor(app.label, app.connector, servers.find(x => x.id === app.id)?.server_icon),
        el('button', { type: 'button', class: 'bots-conn-main', 'aria-expanded': isOpen ? 'true' : 'false', onclick: toggleOpen }, [
          el('span', { class: 'bots-row-title', text: app.label }),
          el('span', { class: 'bots-row-hint', text: app.reason && ['unavailable', 'failed', 'expired'].includes(app.state) ? app.reason : app.description }),
        ]),
        chip(STATE_LABEL[app.state] || app.state, stateTone(app.state)),
        action.kind !== 'none' ? Button({ label: action.label, variant: app.state === 'available' ? '' : 'primary', disabled: !!busy, onClick: () => primary(app) }) : null,
        // The chevron repeats the row's own button for the mouse; the keyboard and screen readers use the named button.
        el('button', { type: 'button', class: `bots-conn-chev${justOpened === app.id ? ' is-turning' : ''}`, tabindex: '-1', 'aria-hidden': 'true', 'data-open': isOpen ? 'true' : 'false', onclick: toggleOpen }, [icon('chevron-down', { size: 16 })]),
      ]),
    ]), `app:${app.id}`);
    row.querySelector('.bots-conn-row button.bots-btn')?.setAttribute('data-act', 'primary');
    if (isOpen) row.append(appDetail(app));
    return row;
  }

  function appDetail(app) {
    const box = el('div', { class: `bots-conn-detail${justOpened === app.id ? ' is-entering' : ''}` });
    box.append(el('div', { class: 'bots-row-hint', text: usedByLabel(app) }));
    const limited = limitedLabel(app); if (limited) box.append(el('div', { class: 'bots-row-hint', text: limited }));
    if (app.docs) box.append(el('a', { class: 'bots-row-hint', href: app.docs, target: '_blank', rel: 'noopener', text: 'About this app' }));
    if (aliasNeeded(app)) box.append(statusBox('Give each account an alias so a bot can tell them apart.', 'warn'));
    for (const account of app.accounts || []) {
      const alias = textInputFor(account.alias || '', 'Alias');
      const line = el('div', { class: 'bots-conn-account', 'data-account': account.id }, [
        el('span', { class: 'bots-conn-name', text: account.label }),
        chip(account.status === 'connected' ? 'Connected' : account.status === 'needs_reconnect' ? 'Reconnect' : account.status === 'error' ? 'Problem' : 'Waiting', account.status === 'connected' ? 'good' : 'warn'),
        app.multi_account || app.accounts.length > 1 ? alias : null,
        app.multi_account || app.accounts.length > 1 ? Button({ label: 'Save alias', disabled: !!busy, onClick: () => alias.value.trim() ? saveAlias(app, account, alias.value.trim()) : (formError = 'Type an alias first.', draw()) }) : null,
        account.status !== 'connected' && ['google', 'microsoft'].includes(app.id) ? Button({ label: 'Reconnect', disabled: !!busy, onClick: () => authorize(app, account.id) }) : null,
        app.id !== 'email' && !['highlevel', 'x'].includes(app.id) ? Button({ label: 'Disconnect', variant: 'danger', disabled: !!busy, onClick: () => disconnect(app, account) }) : null,
      ]);
      line.querySelectorAll('.bots-btn')[0]?.setAttribute('data-act', 'alias');
      line.querySelectorAll('.bots-btn').forEach(b => { const t = b.textContent; if (t === 'Reconnect') b.setAttribute('data-act', 'reconnect'); if (t === 'Disconnect') b.setAttribute('data-act', 'disconnect'); });
      box.append(line);
    }
    const asServer = app.kind === 'mcp' && !app.id.startsWith('catalog:') ? servers.find(x => x.id === app.id) : null;
    if (asServer && !asServer.rea_managed && asServer.mcp_type === 'http') {
      const add = Button({ label: 'Add another account', iconName: 'plus', disabled: !!busy || servers.length >= limit, onClick: () => openAccount(asServer, 'add', 'app') });
      add.setAttribute('data-act', 'add-account');
      box.append(el('div', { class: 'bots-conn-account' }, [el('span', { class: 'bots-row-hint', text: asServer.connector?.accounts > 1
        ? `${asServer.connector.product} has ${asServer.connector.accounts} accounts. This is "${asServer.connector.account}".` : `Use another ${asServer.connector?.product || app.label} account too.` }), add]));
      if (accountForms.get(asServer.id)?.where === 'app') box.append(accountForm(accountForms.get(asServer.id), asServer, { redraw: () => draw(),
        onCancel: () => { accountForms.delete(asServer.id); draw(); }, done: result => accountSaved(asServer, result) }));
    }
    if (app.multi_account && ['google', 'microsoft'].includes(app.id) && app.accounts?.length && app.state !== 'unavailable') {
      const next = textInputFor(pendingAlias.get(app.id) || '', 'Alias for the next account');
      next.addEventListener('input', () => pendingAlias.set(app.id, next.value));
      box.append(el('div', { class: 'bots-conn-account' }, [next, Button({ label: 'Add another account', disabled: !!busy, onClick: () => authorize(app) })]));
    }
    return box;
  }
  function textInputFor(value, label) { const input = textInput(value, { 'aria-label': label, placeholder: label, maxlength: '64' }); return input; }

  // -- drawing: servers -------------------------------------------------------------------------------------------------
  function serverRow(server) {
    const health = serverHealth(server), probe = probes.get(server.id);
    const item = arrive(el('div', { class: 'bots-conn-item', 'data-server': server.name }, [
      el('div', { class: 'bots-row bots-conn-row' }, [
        markFor(server.name, server.connector, server.server_icon),
        el('span', { class: 'bots-conn-main static' }, [
          el('span', { class: 'bots-row-title', text: server.connector?.display || server.name }),
          el('span', { class: 'bots-row-hint', text: (server.mcp_type === 'stdio' ? [server.command, ...(server.args || [])].join(' ') : server.url) }),
        ]),
        ...serverBadges(server).map(b => chip(b.text, b.tone)),
        server.address_moved ? chip('Address moved: sign in again', 'warn') : null,
        chip(health.text, health.tone),
        el('button', { type: 'button', role: 'switch', class: 'bots-switch', 'aria-checked': server.enabled ? 'true' : 'false', 'aria-label': `${server.enabled ? 'Turn off' : 'Turn on'} ${server.name}`, disabled: !!busy, onclick: () => toggle(server, !server.enabled) }),
      ]),
      el('div', { class: 'bots-row bots-conn-row' }, [el('div', { class: 'bots-conn-actions' }, [
        Button({ label: openTools.has(server.id) ? 'Hide tools' : 'Tools', iconName: 'wrench', onClick: () => toggleTools(server) }),
        Button({ label: 'Test', iconName: 'refresh-cw', disabled: !!busy, onClick: () => testServer(server.id) }),
        server.auth === 'oauth' ? (server.signed_in ? Button({ label: 'Sign out', disabled: !!busy, onClick: () => signOut(server) }) : Button({ label: 'Sign in', disabled: !!busy, onClick: () => signIn({ id: server.id, label: server.name }) })) : null,
        Button({ label: 'Edit', iconName: 'pencil', disabled: !!busy, onClick: () => editServer(server) }),
        accountable(server) ? Button({ label: 'Add account', iconName: 'plus', disabled: !!busy || servers.length >= limit, onClick: () => openAccount(server, 'add', 'server') }) : null,
        accountable(server) ? Button({ label: 'Rename account', disabled: !!busy, onClick: () => openAccount(server, 'rename', 'server') }) : null,
        server.opt_in ? Button({ label: 'Use in every chat', disabled: !!busy, onClick: () => everywhere(server) }) : null,
        Button({ label: 'Disconnect', variant: 'danger', iconName: 'trash-2', disabled: !!busy, onClick: () => removeServer(server) }),
      ].filter(Boolean))]),
    ]), `server:${server.id}`);
    const labels = ['tools', 'test', server.auth === 'oauth' ? (server.signed_in ? 'sign-out' : 'sign-in') : null, 'edit',
      accountable(server) ? 'add-account' : null, accountable(server) ? 'rename-account' : null, server.opt_in ? 'everywhere' : null, 'remove'].filter(Boolean);
    item.querySelectorAll('.bots-conn-actions .bots-btn').forEach((b, i) => b.setAttribute('data-act', labels[i]));
    if (accountForms.get(server.id)?.where === 'server') item.append(accountForm(accountForms.get(server.id), server, { redraw: () => draw(),
      onCancel: () => { accountForms.delete(server.id); draw(); }, done: result => accountSaved(server, result) }));
    if (probe) item.append(probeStrip(server, probe));
    if (openTools.has(server.id)) item.append(toolsPanel(server, toolStates.get(server.id), () => draw(true)));
    return item;
  }
  // Accounts are for connectors reached over the network; a local command has none (connector_accounts.add_account).
  const accountable = server => !server.rea_managed && server.mcp_type === 'http';
  const everywhere = server => run('everywhere', async () => {
    await api(`/api/mcp-connectors/${encodeURIComponent(server.id)}/everywhere`, { method: 'POST', toast: false });
    await load(true);
  }, { done: `${server.connector?.display || server.name} is now on in every chat that uses all connectors.` });
  function openAccount(server, mode, where) {
    accountForms.set(server.id, { ...accountState(mode, server), where });
    draw();
    setTimeout(() => root.querySelector(`.bots-conn-accountform[data-server="${CSS.escape(server.name)}"] input`)?.focus(), 0);
  }
  function accountSaved(server, result) {
    const state = accountForms.get(server.id);
    accountForms.delete(server.id);
    const item = result.connector || {};
    const name = item.connector?.display || item.name || server.name;
    if (state?.mode === 'rename') notice = `Renamed to ${name}.`;
    else if (result.sign_in_url) { openOutside(result.sign_in_url); notice = `Finish signing in to ${name} in the window that opened.`; watchFor(item.id, result.sign_in_url); }
    else notice = result.sign_in_error ? `${name} was added. Its sign-in did not start: ${result.sign_in_error}` : `${name} was added.`;
    load(true);
  }
  function toggleTools(server) {
    if (openTools.delete(server.id)) { draw(); return; }
    openTools.add(server.id);
    if (!toolStates.has(server.id)) { toolStates.set(server.id, toolsState(() => board?.load().then(() => draw(true)).catch(() => {}))); loadTools(server.id, toolStates.get(server.id), () => draw(true)); }
    draw();
  }

  // A server the bots editor can store is edited there. One it cannot (a name with capitals from the catalog, GitHub or REA, a plain
  // http:// address on another machine, a token sent to a local command, a sign-in server with no client block) is edited in the
  // older form, which stores it through /api/integrations as before and keeps its sign-in. A member has only the bots editor.
  const SAFE_URL = /^(https:\/\/[^\s/]+|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$))/i;
  const editorCanStore = server => NAME_RE.test(server.name || '')
    && (server.mcp_type === 'stdio' ? !server.has_api_key : SAFE_URL.test(server.url || ''))
    && (server.auth !== 'oauth' || !!server.oauth_client);
  function editServer(server) {
    if (integ && !editorCanStore(server)) { editor = null; custom = null; integ.editServer(server); return; }
    integ?.closeForm(); custom = null; editor = { draft: draftFromServer(server), found: '', error: '', pasted: '' }; draw(); scrollEditor();
  }

  function probeStrip(server, probe) {
    if (probe.state === 'testing') return el('div', { class: 'bots-conn-probe', 'data-server': server.name, role: 'status', text: 'Testing...' });
    const text = probeText(probe), next = probeAction(probe);
    const strip = el('div', { class: `bots-conn-probe ${probeTone(probe)}`, 'data-server': server.name, role: 'status' }, [el('span', { text })]);
    if (next) strip.append(Button({ label: next, disabled: !!busy, onClick: () => next === 'Sign in' ? signIn({ id: server.id, label: server.name }) : next === 'Fix keys' ? editServer(server) : testServer(server.id) }));
    strip.append(Button({ label: 'Copy details', iconName: 'copy', onClick: async () => { try { await navigator.clipboard.writeText(diagnostic(server, probe)); toast('Copied. It holds no keys.', 'success'); } catch { toast('Could not copy.', 'error'); } } }));
    return strip;
  }

  // -- drawing: the editor ----------------------------------------------------------------------------------------------
  function scrollEditor() { setTimeout(() => root.querySelector('.bots-conn-editor')?.scrollIntoView?.({ block: 'nearest' }), 0); }

  function pairRows(kind, rows, label) {
    const group = el('div', { class: 'bots-conn-group', 'data-kind': kind });
    rows.forEach((row, index) => {
      const name = textInput(row.name, { 'aria-label': `${label} name`, placeholder: kind === 'header' ? 'Header name' : 'Variable name', readonly: !!row.saved });
      name.addEventListener('input', () => { row.name = name.value; });
      const value = secretInput({ 'aria-label': `${row.name || label} value`, placeholder: row.saved ? 'Saved. Type to replace.' : 'Value' });
      if (row.value) value.value = row.value;   // what was typed or pasted stays in its masked box across a redraw
      value.addEventListener('input', () => { row.value = value.value; });
      group.append(el('div', { class: 'bots-conn-pair', 'data-kind': kind }, [name, value, Button({ label: 'Remove', iconName: 'x', onClick: () => { rows.splice(index, 1); draw(); } })]));
    });
    group.append(Button({ label: kind === 'header' ? 'Add a header' : 'Add a variable', iconName: 'plus', onClick: () => { rows.push({ name: '', value: '', saved: false }); draw(); } }));
    return group;
  }

  function editorCard() {
    const draft = editor.draft, editing = !!draft.id;
    const sync = (key, input, parse = v => v) => { input.addEventListener('input', () => { draft[key] = parse(input.value); }); return input; };
    const parts = [];
    if (!editing) {
      const paste = el('textarea', { 'data-field': 'paste', rows: '3', placeholder: 'Paste a link, a setup command or a config block', 'aria-label': 'Paste a link, setup command or config block', spellcheck: 'false' });
      paste.value = editor.pasted || '';
      paste.addEventListener('input', () => { editor.pasted = paste.value; });
      const read = () => {
        const result = readMcpPaste(editor.pasted);
        if (!result.ok) { editor.error = result.error; editor.found = ''; draw(); return; }
        editor.draft = draftFromPaste(result.servers[0]);
        editor.found = result.servers[0].found + (result.servers.length > 1 ? `. ${result.servers.length - 1} more in that text; add them one at a time.` : '') + (result.ignored ? ' Only the first command was read.' : '');
        editor.error = '';
        editor.pasted = '';
        draw();
      };
      parts.push(field('Paste to fill in the form', paste, 'Read as text only. Nothing is run.'), el('div', { class: 'bots-conn-buttons' }, [Button({ label: 'Read it', iconName: 'search', onClick: read })]));
      parts[parts.length - 1].querySelector('.bots-btn').setAttribute('data-act', 'read');
      if (editor.found) parts.push(el('div', { class: 'bots-conn-found', role: 'status', 'data-found': 'true', text: editor.found }));
    }
    const name = sync('name', textInput(draft.name, { 'data-field': 'name', maxlength: '32', readonly: !!editing }));
    parts.push(field('Name', name, editing ? 'The name cannot change once added.' : 'Lowercase letters, digits, - or _.'));
    const transport = Segmented({ label: 'Where it runs', value: draft.transport === 'stdio' ? 'stdio' : 'remote', options: [{ value: 'remote', label: 'Remote link' }, { value: 'stdio', label: 'Local command' }],
      onChange: v => { draft.transport = v === 'stdio' ? 'stdio' : (draft.transport === 'sse' ? 'sse' : 'http'); draw(); } });
    parts.push(el('div', { class: 'bots-conn-field' }, [el('span', { class: 'bots-conn-label', text: 'Where it runs' }), transport]));
    if (draft.transport === 'stdio') {
      parts.push(field('Command', sync('command', textInput(draft.command, { 'data-field': 'command', class: 'bots-conn-mono' }))));
      const args = el('textarea', { 'data-field': 'args', rows: '3', class: 'bots-conn-mono', spellcheck: 'false' }); args.value = draft.argsText;
      sync('argsText', args);
      parts.push(field('Arguments', args, 'One per line.'));
      parts.push(el('div', { class: 'bots-conn-field' }, [el('span', { class: 'bots-conn-label', text: 'Variables' }), el('div', { class: 'bots-row-hint', text: 'Values are saved encrypted and are never shown again.' }), pairRows('env', draft.env, 'Variable')]));
    } else {
      parts.push(field('Address', sync('url', textInput(draft.url, { 'data-field': 'url', class: 'bots-conn-mono', placeholder: 'https://' }))));
      parts.push(el('div', { class: 'bots-conn-field' }, [el('span', { class: 'bots-conn-label', text: 'Connection type' }), Segmented({ label: 'Connection type', value: draft.transport === 'sse' ? 'sse' : 'http', options: [{ value: 'http', label: 'HTTP' }, { value: 'sse', label: 'Stream (SSE)' }], onChange: v => { draft.transport = v; } })]));
      parts.push(el('div', { class: 'bots-conn-field' }, [el('span', { class: 'bots-conn-label', text: 'Headers' }), el('div', { class: 'bots-row-hint', text: 'Values are saved encrypted and are never shown again.' }), pairRows('header', draft.headers, 'Header')]));
      const oauth = draft.oauth;
      parts.push(SwitchRow({ title: 'Sign in with your own client', hint: 'For servers that need a client id you registered yourself.', checked: oauth.on, onChange: on => { oauth.on = on; draw(); } }));
      if (oauth.on) {
        const idInput = textInput(oauth.client_id, { 'data-field': 'client_id' });
        idInput.addEventListener('input', () => { oauth.client_id = idInput.value; });
        parts.push(field('Client id', idInput));
        const secret = secretInput({ 'data-field': 'client_secret', placeholder: oauth.hasSecret ? 'Saved. Type to replace.' : 'Client secret (optional)' });
        if (oauth.client_secret) secret.value = oauth.client_secret;
        secret.addEventListener('input', () => { oauth.client_secret = secret.value; });
        parts.push(field('Client secret', secret));
        const scopes = textInput(oauth.scopes, { 'data-field': 'scopes' }); scopes.addEventListener('input', () => { oauth.scopes = scopes.value; });
        parts.push(field('Scopes', scopes, 'Optional, separated by spaces.'));
      }
    }
    const timeout = textInput(String(draft.call_timeout_minutes), { inputmode: 'numeric', 'data-field': 'timeout' }); timeout.addEventListener('input', () => { draft.call_timeout_minutes = timeout.value === '' ? '' : Number(timeout.value); });
    const budget = textInput(String(draft.result_budget), { inputmode: 'numeric', 'data-field': 'budget' }); budget.addEventListener('input', () => { draft.result_budget = budget.value === '' ? '' : Number(budget.value); });
    parts.push(el('details', { class: 'bots-conn-details' }, [el('summary', { text: 'Limits' }), el('div', { class: 'bots-conn-editor' }, [
      field('Longest call (minutes)', timeout, 'From 1 to 60. The default is 10.'),
      field('Result size (characters)', budget, 'How much of a result a bot reads at once, from 0 to 2,000,000. The rest is kept for 24 hours and read with a query.')])]));
    if (editor.error) parts.push(statusBox(editor.error, 'error'));
    parts.push(el('div', { class: 'bots-conn-buttons' }, [
      Button({ label: editing ? 'Save changes' : 'Add server', variant: 'primary', disabled: !!busy, onClick: saveEditor }),
      Button({ label: 'Cancel', disabled: !!busy, onClick: () => { editor = null; draw(); } })]));
    const buttons = parts[parts.length - 1].querySelectorAll('.bots-btn'); buttons[0].setAttribute('data-act', 'save-server'); buttons[1].setAttribute('data-act', 'cancel-server');
    return Card({ label: editing ? `Edit ${draft.name}` : 'Add an MCP server', className: 'bots-conn-editor-card', children: [el('div', { class: 'bots-conn-editor' }, parts)] });
  }

  // -- drawing: the import ----------------------------------------------------------------------------------------------
  function importCard() {
    const children = [el('div', { class: 'bots-conn-editor' }, [
      el('div', { class: 'bots-row-hint', text: 'Kairos looks in the usual places for MCP servers and skills that Claude Desktop, Claude Code, Cursor and Codex saved. It only reads and runs nothing. You pick what comes in; a local command is shown in full and needs your OK. Everything comes in switched off, with no keys.' }),
      el('div', { class: 'bots-conn-buttons' }, [Button({ label: imported.scanning ? 'Looking...' : 'Look on this computer', iconName: 'search', disabled: imported.scanning || !!busy, onClick: scan })]),
    ])];
    children[0].querySelector('.bots-btn').setAttribute('data-act', 'scan');
    if (imported.error) children[0].append(statusBox(imported.error, 'error'));
    const scanned = imported.scan;
    if (scanned) {
      const rows = [...(scanned.mcp || []).map(r => ({ ...r, kindLabel: 'MCP server', key: importKey(r), title: r.name })),
        ...(scanned.skills || []).map(r => ({ ...r, kindLabel: 'Skill', key: importKey({ tool: r.tool, name: r.folder }), title: r.name || r.folder }))];
      const box = el('div', { class: 'bots-conn-checks' });
      for (const row of rows) {
        const ready = row.status === 'ready';
        const input = el('input', { type: 'checkbox', disabled: !ready, 'aria-label': `Import ${row.title}` });
        input.checked = imported.picks.has(row.key);
        input.addEventListener('change', () => { input.checked ? imported.picks.add(row.key) : imported.picks.delete(row.key); });
        const note = ready ? (row.warnings || []).join(' ') : (row.reason || (row.status === 'exists' ? 'Already added.' : row.status));
        const shown = row.command_line ? '' : (row.url || row.summary);
        box.append(el('label', { class: 'bots-conn-check', 'data-import': row.key }, [input, el('span', {}, [`${row.title} `, chip(`${row.kindLabel} from ${row.tool}`), shown ? el('span', { class: 'bots-row-hint', text: shown }) : null, note ? el('span', { class: 'bots-row-hint', text: note }) : null])]));
        // A local command is shown whole, and needs its own tick before it can come in (it is still saved off, and never run here).
        if (row.command_line && ready) {
          const read = el('input', { type: 'checkbox', 'aria-label': `I have read the command of ${row.title}` });
          read.checked = imported.confirmed.has(row.key);
          read.addEventListener('change', () => { read.checked ? imported.confirmed.add(row.key) : imported.confirmed.delete(row.key); });
          box.append(el('div', { class: 'conn-import-command', 'data-command': row.key }, [
            el('span', { class: 'bots-row-hint', text: 'This runs on this computer when you turn it on:' }),
            el('code', { class: 'bots-conn-mono', text: row.command_line }),
            el('label', { class: 'bots-conn-check' }, [read, el('span', { text: 'I have read this command and trust it' })])]));
        }
      }
      const empty = !rows.length;
      children[0].append(empty ? el('div', { class: 'bots-row-hint', text: 'Nothing found to import.' }) : box);
      if (scanned.skills_note) children[0].append(el('div', { class: 'bots-row-hint', text: scanned.skills_note }));
      if (scanned.limited) children[0].append(el('div', { class: 'bots-row-hint', text: 'The search stopped early. Run it again for more.' }));
      if (!empty) { children[0].append(el('div', { class: 'bots-conn-buttons' }, [Button({ label: 'Import chosen', variant: 'primary', iconName: 'upload', disabled: !!busy, onClick: applyImport })])); children[0].querySelector('.bots-conn-buttons:last-child .bots-btn')?.setAttribute('data-act', 'apply-import'); }
    }
    if (imported.outcome) children[0].append(statusBox(importSummary(imported.outcome), 'good'));
    return Card({ label: 'Import from Claude Desktop, Claude Code and other tools', children });
  }

  // -- the page ------------------------------------------------------------------------------------------------------------
  const openEditor = () => { integ?.closeForm(); custom = null; editor = { draft: emptyDraft(), found: '', error: '', pasted: '' }; draw(); scrollEditor(); };
  const openCustom = () => { integ?.closeForm(); editor = null; custom = emptyCustom(); draw(); scrollEditor(); };
  function customSaved(result) {
    custom = null;
    const item = result.connector || {};
    if (result.sign_in_url) { openOutside(result.sign_in_url); notice = `Finish signing in to ${item.name} in the window that opened.`; watchFor(item.id, result.sign_in_url); }
    else notice = result.sign_in_error ? `${item.name} was added. Its sign-in did not start: ${result.sign_in_error}` : `${item.name} was added.`;
    load(true);
  }

  // The Add menu: every kind the old Integrations page offered, plus the paste-a-link editor for bot tool servers. It is the app's
  // own .overflow-menu under its button (the same one the old Add integration used), not the Bots body-level menu, because
  // Settings does not put the Bots tokens on <body>.
  let addButton = null, addMenu = null;
  const closeAdd = () => { if (addMenu && !addMenu.classList.contains('hidden')) { addMenu.classList.add('hidden'); addButton?.setAttribute('aria-expanded', 'false'); } };
  const onDocClick = event => { if (!event.target.closest?.('.bots-conn-addwrap')) closeAdd(); };
  const onDocKey = event => { if (event.key === 'Escape' && addMenu && !addMenu.classList.contains('hidden')) { event.stopPropagation(); closeAdd(); addButton?.focus(); } };
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKey, true);
  const limitReason = () => `Kairos keeps up to ${limit} tool servers (${servers.length} now). Remove one first.`;
  // Why a tool server cannot be added right now, or '' when it can.
  const limitBlock = () => servers.length >= limit ? limitReason() : '';
  const serverAddBlock = () => appsError ? 'Tool servers could not be read, so none can be added right now.' : servers.length >= limit ? limitReason() : '';
  function buildAdd() {
    const button = Button({ label: 'Add', iconName: 'plus', variant: 'primary' });
    button.classList.add('bots-conn-add'); button.setAttribute('data-act', 'add');
    addButton = button;
    const serverBlock = serverAddBlock();
    if (!integ) {
      // A member: Add opens the one tool server editor, and is off (with the reason) when it cannot.
      button.disabled = !!serverBlock;
      if (serverBlock) button.title = serverBlock;
      button.addEventListener('click', () => { if (!busy && !serverBlock) openEditor(); });
      addMenu = null;
      return button;
    }
    const entries = [
      { heading: 'Connectors' },
      { label: 'Custom connector (address and sign-in)', iconName: 'plug', disabled: !!busy || !!serverBlock, reason: serverBlock, onSelect: openCustom },
      { label: 'Tool server (paste a link or command)', iconName: 'wrench', disabled: !!busy || !!serverBlock, reason: serverBlock, onSelect: openEditor },
      ...integ.advancedItems().map(item => ({ ...item, disabled: !!busy || !!limitBlock(), reason: limitBlock(), })),
      { heading: 'Calendars, contacts and services' },
      ...integ.addItems(),
    ];
    const menu = el('div', { class: 'overflow-menu below hidden bots-conn-menu', role: 'menu' });
    addMenu = menu;
    for (const entry of entries) {
      // A heading inside a menu is not an item: role=presentation keeps it out of the menu's items for assistive technology.
      if (entry.heading) menu.append(el('div', { class: 'overflow-menu-heading', role: 'presentation', text: entry.heading }));
      else {
        const item = el('button', { type: 'button', role: 'menuitem', class: 'overflow-menu-item', disabled: !!entry.disabled,
          onclick: () => { closeAdd(); entry.onSelect(); } }, [icon(entry.iconName, { size: 16 }), entry.label]);
        if (entry.reason) { item.title = entry.reason; item.append(el('span', { class: 'bots-conn-menu-reason', text: entry.reason })); }
        menu.append(item);
      }
    }
    button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false');
    button.addEventListener('click', event => {
      event.stopPropagation();
      const opening = menu.classList.contains('hidden');
      menu.classList.toggle('hidden', !opening);
      button.setAttribute('aria-expanded', String(opening));
      // It opens leftward from the button; in a narrow window that would run off the page's left edge, so it opens rightward instead.
      if (opening) { menu.style.left = ''; menu.style.right = ''; if (menu.getBoundingClientRect().left < root.getBoundingClientRect().left) { menu.style.left = '0'; menu.style.right = 'auto'; } }
      if (opening) menu.querySelector('.overflow-menu-item:not([disabled])')?.focus();
    });
    menu.addEventListener('keydown', event => {
      const items = [...menu.querySelectorAll('.overflow-menu-item:not([disabled])')];
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (!step || !items.length) return;
      event.preventDefault();
      items[(items.indexOf(document.activeElement) + step + items.length) % items.length].focus();
    });
    return el('div', { class: 'bots-conn-addwrap' }, [button, menu]);
  }

  // What is under the toolbar: app cards, the bot MCP servers, the chat and calendar cards, the import. Redrawn alone when the
  // search or the filter changes, so typing keeps its place.
  function bodyNodes() {
    const q = view.query.trim().toLowerCase();
    const nodes = [];
    const shown = filterApps(inventory.apps, { query: view.query, category: view.category, view: view.mode });
    const shownIds = new Set(shown.map(app => app.id));
    if (board) nodes.push(...board.sections(inventory, row => row.apps.some(app => shownIds.has(app.id))));
    else nodes.push(...appSections(shown, inventory.categories).map(s => Card({ label: s.label, children: s.apps.map(appRow) })));
    // While the apps and servers could not be read, say nothing about them: "none yet" would be false.
    const showServers = appsError ? [] : servers.filter(server => (!q || `${server.name} ${server.url || ''}`.toLowerCase().includes(q))
      && (view.mode === 'connected' ? serverConnected(server) : view.mode === 'not_connected' ? !serverConnected(server) : true));
    const wantServers = ['all', 'mcp'].includes(view.mode) || showServers.length;
    if (!board && !appsError && wantServers && (showServers.length || (!q && !servers.length))) {
      const children = showServers.length ? showServers.map(serverRow) : [el('div', { class: 'bots-conn-empty' }, [icon('wrench', { size: 18 }), el('div', {}, [
        el('div', { class: 'bots-row-title', text: 'No tool servers yet' }), el('div', { class: 'bots-row-hint', text: 'Add one, or connect an app above.' })])])];
      if (!editor && !custom && ['all', 'mcp'].includes(view.mode) && !q) {
        const addCustom = Button({ label: 'Add custom connector', iconName: 'plug', variant: 'primary', disabled: !!busy || servers.length >= limit, onClick: openCustom });
        addCustom.setAttribute('data-act', 'add-custom');
        const add = Button({ label: 'Add a tool server', iconName: 'plus', disabled: !!busy || servers.length >= limit, onClick: openEditor });
        if (servers.length >= limit) { add.title = limitReason(); addCustom.title = limitReason(); }
        add.setAttribute('data-act', 'add-server');
        children.push(el('div', { class: 'bots-conn-addrow' }, [addCustom, add]));
      }
      nodes.push(Card({ label: `Connectors (${servers.length} of ${limit})`, children }));
    }
    if (microsoft && !appsError && view.mode === 'all' && !q) nodes.push(microsoft.card());
    if (!appsError && ['all', 'mcp'].includes(view.mode) && !q) nodes.push(claudeOwn.card());
    if (integ) nodes.push(...integ.cards({ query: view.query, mode: view.mode, hideMcp: !appsError }));
    if (messaging && view.mode === 'all' && !q) nodes.push(messaging.card());
    if (!appsError && ['all', 'mcp'].includes(view.mode) && !q) nodes.push(importCard());
    if (!nodes.length && !appsError) nodes.push(Card({ children: [el('div', { class: 'bots-conn-empty' }, [icon('plug', { size: 18 }), el('div', {}, [
      el('div', { class: 'bots-row-title', text: integ ? 'No connections match' : inventory.apps.length ? 'No apps match' : 'No apps yet' }), el('div', { class: 'bots-row-hint', text: 'Try another search or filter.' })])])] }));
    return nodes;
  }

  // A redraw from the background (the sign-in watch, the end of a sign-in) must not replace a box someone is typing in: it waits
  // until focus leaves the page's boxes, then draws. Draws the person asked for (a click, a filter) never wait.
  let drawPending = false;
  const typingNow = () => { const a = document.activeElement; return !!a && root.contains(a) && !!a.matches?.('input:not([type=checkbox]):not([type=radio]), textarea'); };
  root.addEventListener('focusout', () => { setTimeout(() => { if (drawPending && !destroyed && !typingNow()) { drawPending = false; draw(); } }, 0); });
  function draw(background = false) {
    if (destroyed) return;
    if (background && typingNow()) { drawPending = true; return; }
    drawPending = false;
    if (loading) { root.replaceChildren(statusBox('Loading your connections…')); return; }
    if (loadError) { root.replaceChildren(statusBox(loadError, 'error'), Button({ label: 'Retry', iconName: 'refresh-cw', onClick: () => load() })); return; }
    arrivalIndex = 0;
    const parts = ctx.embedded ? [] : [PageHeader({ title: 'Connectors', intro: 'The apps and tool servers your bots, chats and calendars can use. Each bot is given only the ones you choose in its Access settings.' })];
    if (appsError) { const warn = statusBox(`Apps and bot tool servers could not be read: ${appsError}`, 'error'); warn.append(Button({ label: 'Retry', iconName: 'refresh-cw', onClick: () => load() })); parts.push(warn); }
    if (ctx.legacy && !integ && legacyError) { const warn = statusBox(legacyError, 'warn'); warn.append(Button({ label: 'Retry', iconName: 'refresh-cw', onClick: () => load() })); parts.push(warn); }
    if (notice && !(board && waiting)) parts.push(statusBox(notice, 'good'));
    if (formError && !editor) parts.push(statusBox(formError, 'error'));
    if (waiting && !board) {
      const line = statusBox('Waiting for you to finish signing in...');
      // The link stays in case no window appeared.
      if (waiting.url) line.append(' ', el('a', { class: 'mcp-signin-link', href: waiting.url, rel: 'noopener', text: 'Open the sign-in page', onclick: event => { event.preventDefault(); openOutside(waiting.url); } }));
      parts.push(line);
    }
    if (inventory.bots_without_apps?.length) {
      const note = statusBox(`${inventory.bots_without_apps.length} bot${inventory.bots_without_apps.length === 1 ? ' has' : 's have'} no apps. Allow them in their Access settings.`, 'warn');
      if (ctx.go) note.append(Button({ label: 'Open Access', onClick: () => ctx.go('access') }));
      parts.push(note);
    }
    const search = el('input', { type: 'search', class: 'bots-conn-search', placeholder: 'Search connections', 'aria-label': 'Search connections' });
    search.value = view.query;
    const bodyHost = el('div', { class: 'bots-conn-sections' });
    const drawBody = () => bodyHost.replaceChildren(...bodyNodes());
    search.addEventListener('input', () => { view.query = search.value; drawBody(); });
    const addControl = buildAdd();
    // The shared glass switch (kairosParts.js): its thumb slides on the snappy spring.
    const modeBar = segmented({ label: 'Show', value: view.mode, options: FILTERS.map(([value, text]) => ({ value, text })), onChange: v => { view.mode = v; drawBody(); } });
    const chips = el('div', { class: 'bots-conn-chips', role: 'group', 'aria-label': 'Filter by category' }, [...new Set(inventory.apps.map(a => a.category))].map(category => el('button', {
      type: 'button', class: 'bots-conn-chip', 'aria-pressed': view.category === category ? 'true' : 'false', text: category,
      onclick: () => { view.category = view.category === category ? '' : category; draw(); } })));
    const finds = !board || finding || view.query || view.category || view.mode !== 'all';
    if (finds) parts.push(el('div', { class: 'bots-conn-toolbar' }, [el('div', { class: 'bots-conn-searchrow' }, [el('label', { class: 'bots-conn-searchbox' }, [icon('search', { size: 16 }), search]), board ? null : addControl].filter(Boolean)), el('div', { class: 'bots-conn-filterrow' }, [modeBar, chips])]));
    if (board) {
      const find = IconButton({ iconName: 'search', label: finds ? 'Close the search' : 'Search connectors', onClick: () => {
        finding = !finds; if (!finding) Object.assign(view, { query: '', category: '', mode: 'all' });
        draw(); if (finding) root.querySelector('.bots-conn-search')?.focus(); } });
      find.setAttribute('aria-expanded', String(!!finds));
      headEnd.replaceChildren(find, addControl);
    }
    // An open form sits right under the toolbar, where the Add button put it.
    if (editor) parts.push(editorCard());
    else if (custom) parts.push(customCard(custom, { redraw: () => draw(), onCancel: () => { custom = null; draw(); }, onSaved: customSaved }));
    else if (integ?.formCard()) parts.push(integ.formCard());
    drawBody();
    parts.push(bodyHost);
    root.replaceChildren(...parts);
    if (busy) root.setAttribute('aria-busy', 'true'); else root.removeAttribute('aria-busy');
  }

  load();
  return {
    destroy() { destroyed = true; generation++; stop(); integ?.destroy(); microsoft?.destroy(); document.removeEventListener('click', onDocClick); document.removeEventListener('keydown', onDocKey, true); root.remove(); },
    refresh: () => { integLoaded = false; return load(true); },
    flush: () => Promise.resolve(true),
  };
}
