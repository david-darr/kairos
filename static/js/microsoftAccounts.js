// Microsoft 365 accounts (core/microsoft_graph.py, 2026-12-03): Outlook mail, calendar, OneDrive and SharePoint on a
// person's work, school or personal Microsoft accounts. One panel, drawn in two places: Library > Microsoft 365 (next
// to Google Drive) and Settings > Connectors (a card). It shows the app registration (admin: Application (client) ID
// and tenant), each account with its Read / Write / Send switches per area, "needs admin approval" notes that name the
// account, and "Add account" with the browser sign-in or a code sign-in. Never a token: the server sends none.
import { api, el, toast, confirmDialog } from './api.js';
import { loadBotsCss } from './botsUi.js';
import { openOutside } from './browserPane.js';

const BASE = '/api/microsoft';
export const MICROSOFT_LOGO = '/static/img/connectors/microsoft.svg';
const AREAS = [
  ['Mail', [['mail_read', 'Read'], ['mail_write', 'Write'], ['mail_send', 'Send']]],
  ['Calendar', [['calendar_read', 'Read'], ['calendar_write', 'Write']]],
  ['Files', [['files_read', 'Read'], ['files_write', 'Write']]],
];
const FIRST = ['mail_read', 'calendar_read', 'files_read'];
const message = error => String(error?.message || error || 'Microsoft 365 action failed').replace(/^\d+: /, '');

function logo(size = 20) {
  return el('img', { class: 'ms365-logo', src: MICROSOFT_LOGO, alt: '', width: String(size), height: String(size), 'aria-hidden': 'true' });
}

// One panel's state and drawing. `host` is replaced on every draw; `place` is 'library' or 'settings'.
export function createMicrosoftPanel(host, place = 'library') {
  loadBotsCss('/static/css/microsoft-accounts.css');
  const state = { status: null, error: '', busy: '', editApp: false, hint: '', picks: new Set(FIRST), device: null, waiting: '' };
  let timer = 0, alive = true;
  const stop = () => { clearTimeout(timer); timer = 0; };

  async function load() {
    try { state.status = await api(`${BASE}/status`, { toast: false }); state.error = ''; }
    catch (error) { state.error = message(error); }
    if (alive) draw();
  }
  async function run(label, work) {
    state.busy = label; draw();
    try { await work(); }
    catch (error) { toast(message(error), 'error'); }
    finally { state.busy = ''; if (alive) await load(); }
  }
  // Waits for a browser sign-in to land: the account appears, or the switch turns on, or the admin note arrives.
  function watch(done, label) {
    stop();
    state.waiting = label;
    const started = Date.now();
    const tick = async () => {
      if (!alive || !host.isConnected || Date.now() - started > 10 * 60 * 1000) { state.waiting = ''; if (alive) draw(); return; }
      try {
        const next = await api(`${BASE}/status`, { toast: false });
        if (done(next)) { state.status = next; state.waiting = ''; draw(); return; }
      } catch { /* keep waiting */ }
      timer = setTimeout(tick, 1800);
    };
    timer = setTimeout(tick, 1800);
    draw();
  }
  const signature = status => JSON.stringify([(status?.accounts || []).map(a => [a.id, a.switches, a.error, a.needs_admin?.code]), (status?.blocked || []).map(b => b.id)]);

  async function signIn() {
    const before = signature(state.status);
    await run('sign-in', async () => {
      const result = await api(`${BASE}/oauth/start`, { method: 'POST', toast: false, body: JSON.stringify({ capabilities: [...state.picks], login_hint: state.hint.trim() || null }) });
      await openOutside(result.url);
    });
    watch(next => signature(next) !== before, 'Waiting for Microsoft…');
  }
  async function codeSignIn() {
    await run('code', async () => {
      state.device = await api(`${BASE}/device/start`, { method: 'POST', toast: false, body: JSON.stringify({ capabilities: [...state.picks], login_hint: state.hint.trim() || null }) });
    });
    if (state.device) pollDevice();
  }
  function pollDevice() {
    stop();
    const device = state.device;
    const tick = async () => {
      if (!alive || state.device !== device) return;
      try {
        const answer = await api(`${BASE}/device/${encodeURIComponent(device.id)}`, { toast: false });
        if (answer.state === 'done') { state.device = null; toast(`Connected ${answer.email}`, 'success'); await load(); return; }
      } catch (error) { state.device = null; toast(message(error), 'error'); await load(); return; }
      timer = setTimeout(tick, Math.max(2, device.interval || 5) * 1000);
    };
    timer = setTimeout(tick, Math.max(2, device.interval || 5) * 1000);
  }
  async function toggle(account, capability, on) {
    const before = signature(state.status);
    let url = '';
    await run(`switch:${account.id}:${capability}`, async () => {
      const result = await api(`${BASE}/accounts/${encodeURIComponent(account.id)}/switch`, { method: 'POST', toast: false, body: JSON.stringify({ capability, enabled: on }) });
      if (result.url) { url = result.url; await openOutside(result.url); }
    });
    if (url) watch(next => signature(next) !== before, 'Waiting for Microsoft…');
  }
  async function saveApp(clientId, tenant) {
    await run('app', async () => {
      await api(`${BASE}/app`, { method: 'PUT', toast: false, body: JSON.stringify({ client_id: clientId.trim(), tenant: tenant.trim() || 'common' }) });
      state.editApp = false;
      toast('Microsoft app registration saved', 'success');
    });
  }
  async function disconnect(account) {
    if (!await confirmDialog({ title: `Disconnect ${account.email}?`, message: 'Kairos forgets this account\'s sign-in. Its mail, calendar and files stay in Microsoft 365, and your other accounts stay connected.', confirmLabel: 'Disconnect' })) return;
    await run(`disconnect:${account.id}`, () => api(`${BASE}/accounts/${encodeURIComponent(account.id)}`, { method: 'DELETE', toast: false }));
  }
  const reconnect = account => run(`reconnect:${account.id}`, async () => {
    const before = signature(state.status);
    const result = await api(`${BASE}/oauth/start`, { method: 'POST', toast: false, body: JSON.stringify({ capabilities: FIRST, account: account.id }) });
    await openOutside(result.url);
    watch(next => signature(next) !== before, 'Waiting for Microsoft…');
  });
  const makeDefault = account => run(`default:${account.id}`, () => api(`${BASE}/accounts/default`, { method: 'POST', toast: false, body: JSON.stringify({ account: account.id }) }));
  const dismiss = note => run(`dismiss:${note.id}`, () => api(`${BASE}/blocked/${encodeURIComponent(note.id)}`, { method: 'DELETE', toast: false }));

  // -- drawing ---------------------------------------------------------------------------------------------------------
  function appForm(status) {
    const client = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', 'data-field': 'ms-client-id',
      placeholder: 'Application (client) ID', 'aria-label': 'Application (client) ID', value: status.client_id || '' });
    const tenant = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', 'data-field': 'ms-tenant',
      placeholder: 'common', 'aria-label': 'Tenant (common, organizations, or a tenant ID or domain)', value: status.tenant || 'common' });
    const save = el('button', { type: 'button', class: 'btn primary', text: 'Save registration', 'data-act': 'ms-save-app', disabled: !!state.busy,
      onclick: () => client.value.trim() ? saveApp(client.value, tenant.value) : toast('Paste the Application (client) ID first.', 'error') });
    return el('div', { class: 'ms365-app-form' }, [
      el('ol', { class: 'ms365-steps' }, [
        el('li', { text: 'In the Azure portal, open App registrations and choose New registration (free). Accounts: any organizational directory and personal Microsoft accounts.' }),
        el('li', {}, ['Redirect URI: platform "Public client/native (mobile & desktop)", address ', el('code', { text: status.redirect_uri || 'http://localhost/api/microsoft/oauth/callback' }), '.']),
        el('li', { text: 'Authentication: turn on "Allow public client flows" (for the code sign-in). No client secret is needed.' }),
        el('li', { text: 'API permissions: Microsoft Graph, delegated only. Kairos asks for each one when you turn it on.' }),
        el('li', { text: 'Copy the Application (client) ID from Overview and paste it here. Tenant stays "common" unless you want one organization only.' }),
      ]),
      el('div', { class: 'meta', text: 'Step-by-step guide with pictures of each page: docs/microsoft-365-setup.md in the Kairos folder.' }),
      el('div', { class: 'ms365-row' }, [client, tenant, save]),
    ]);
  }
  function switchButton(account, capability, text) {
    const info = account.switches?.[capability] || {};
    const key = `switch:${account.id}:${capability}`;
    return el('button', { type: 'button', role: 'switch', class: `ms365-switch${info.on ? ' on' : ''}`, 'data-capability': capability,
      'aria-checked': String(!!info.on), disabled: !!state.busy,
      'aria-label': `${text} ${capability.split('_')[0]} for ${account.email}${info.granted ? '' : ' (Microsoft asks you first)'}`,
      title: info.granted ? '' : 'Microsoft asks you to allow this first', onclick: () => toggle(account, capability, !info.on) },
    [el('span', { class: 'ms365-switch-dot', 'aria-hidden': 'true' }), el('span', { text: state.busy === key ? '…' : text })]);
  }
  function accountCard(account, many) {
    const kind = account.kind === 'personal' ? 'Personal account' : account.kind === 'work' ? 'Work or school account' : 'Microsoft account';
    const problems = [account.needs_admin?.message, account.error].filter(Boolean);
    return el('div', { class: 'ms365-account', 'data-account': account.id }, [
      el('div', { class: 'ms365-account-head' }, [
        logo(18),
        el('div', { class: 'ms365-account-name' }, [el('strong', { text: account.email }), el('small', { text: [account.name, kind].filter(Boolean).join(' · ') })]),
        account.default && many ? el('span', { class: 'ms365-chip', text: 'Default' }) : null,
      ]),
      ...problems.map(text => el('div', { class: 'ms365-note warn', role: 'status', 'data-note': account.needs_admin ? 'admin' : 'error', text })),
      el('div', { class: 'ms365-areas' }, AREAS.map(([area, switches]) => el('div', { class: 'ms365-area', role: 'group', 'aria-label': `${area}, ${account.email}` }, [
        el('span', { class: 'ms365-area-name', text: area }), ...switches.map(([capability, text]) => switchButton(account, capability, text))]))),
      el('div', { class: 'ms365-row ms365-actions' }, [
        many && !account.default ? el('button', { type: 'button', class: 'btn quiet', text: 'Make default', disabled: !!state.busy, onclick: () => makeDefault(account) }) : null,
        problems.length ? el('button', { type: 'button', class: 'btn', text: 'Reconnect', 'data-act': 'ms-reconnect', disabled: !!state.busy, onclick: () => reconnect(account) }) : null,
        el('button', { type: 'button', class: 'btn danger', text: 'Disconnect', 'data-act': 'ms-disconnect', disabled: !!state.busy, onclick: () => disconnect(account) }),
      ]),
    ]);
  }
  function addForm(status) {
    const hint = el('input', { type: 'email', autocomplete: 'off', spellcheck: 'false', 'data-field': 'ms-hint', value: state.hint,
      placeholder: 'name@example.edu (optional)', 'aria-label': 'Account address (optional)' });
    hint.addEventListener('input', () => { state.hint = hint.value; });
    const picks = el('div', { class: 'ms365-picks', role: 'group', 'aria-label': 'Ask Microsoft for' }, [['mail_read', 'Read mail'], ['calendar_read', 'Read calendar'], ['files_read', 'Read files']].map(([capability, text]) => {
      const box = el('input', { type: 'checkbox', 'data-pick': capability });
      box.checked = state.picks.has(capability);
      box.addEventListener('change', () => { if (box.checked) state.picks.add(capability); else state.picks.delete(capability); });
      return el('label', { class: 'ms365-pick' }, [box, el('span', { text })]);
    }));
    const signInButton = el('button', { type: 'button', class: 'btn primary', 'data-act': 'ms-sign-in', disabled: !!state.busy || !!state.waiting || !status.configured,
      onclick: () => state.picks.size ? signIn() : toast('Choose at least one thing Kairos may read.', 'error') }, [logo(16), el('span', { text: state.waiting || (status.accounts?.length ? 'Add another Microsoft account' : 'Sign in with Microsoft') })]);
    const code = el('button', { type: 'button', class: 'btn', text: 'Use a code instead', 'data-act': 'ms-code', disabled: !!state.busy || !!state.waiting || !status.configured,
      onclick: () => state.picks.size ? codeSignIn() : toast('Choose at least one thing Kairos may read.', 'error') });
    const children = [el('div', { class: 'ms365-subtitle', text: 'Add an account' }),
      el('div', { class: 'meta', text: 'Work, school (like @example.edu) and personal accounts. Kairos asks only to read at first; writing, sending and file changes are asked for when you turn them on.' }),
      el('div', { class: 'ms365-row' }, [hint]), picks, el('div', { class: 'ms365-row' }, [signInButton, code,
        state.waiting ? el('button', { type: 'button', class: 'btn quiet', text: 'Stop waiting', 'data-act': 'ms-stop-waiting',
          onclick: () => { stop(); state.waiting = ''; draw(); } }) : null])];
    if (state.device) {
      children.push(el('div', { class: 'ms365-device', role: 'status', 'data-device': state.device.id }, [
        el('div', {}, ['Open ', el('a', { href: state.device.verification_uri, target: '_blank', rel: 'noopener noreferrer', text: state.device.verification_uri }), ' on any device and enter:']),
        el('div', { class: 'ms365-code', text: state.device.user_code }),
        el('button', { type: 'button', class: 'btn quiet', text: 'Cancel', onclick: () => { stop(); state.device = null; draw(); } }),
      ]));
    }
    return el('div', { class: 'ms365-add' }, children);
  }
  function draw() {
    if (!alive) return;
    const status = state.status;
    const head = el('div', { class: 'ms365-head' }, [logo(22), el('div', {}, [
      el('div', { class: 'ms365-title', text: 'Microsoft 365' }),
      el('div', { class: 'meta', text: 'Outlook mail, calendar, OneDrive and SharePoint. Chats, runs and the bots you allow use each account only as far as its switches say. Deleting, sharing and invitations ask you. A bot at Full does this without asking: moving things to the trash, inviting people and sharing with someone you named. Sends ask too, unless that chat or bot is set to act on its own, and after reading outside content, except a bot at Full answering in the same conversation.' })])]);
    const body = [head];
    if (!status) body.push(el('div', { class: 'meta', role: state.error ? 'alert' : 'status', text: state.error || 'Loading…' }));
    else {
      if (!status.configured || state.editApp) body.push(el('div', { class: 'ms365-subtitle', text: status.configured ? 'App registration' : 'Set up Microsoft 365 (one time)' }), appForm(status));
      else body.push(el('div', { class: 'ms365-row ms365-app-line' }, [el('span', { class: 'meta', text: `App registration ${status.client_id.slice(0, 8)}… · tenant ${status.tenant}` }),
        el('button', { type: 'button', class: 'btn quiet', text: 'Change', 'data-act': 'ms-edit-app', onclick: () => { state.editApp = true; draw(); } })]));
      for (const note of status.blocked || []) {
        body.push(el('div', { class: 'ms365-note warn', role: 'status', 'data-note': 'admin' }, [el('strong', { text: 'Needs admin approval. ' }), el('span', { text: note.message }),
          el('button', { type: 'button', class: 'btn quiet', text: 'Dismiss', onclick: () => dismiss(note) })]));
      }
      const many = (status.accounts || []).length > 1;
      body.push(...(status.accounts || []).map(account => accountCard(account, many)));
      if (status.configured) body.push(addForm(status));
    }
    host.replaceChildren(el('section', { class: `ms365 ms365-${place}`, 'aria-label': 'Microsoft 365 accounts' }, body));
  }
  draw();
  load();
  return { refresh: load, destroy() { alive = false; stop(); } };
}

// Library > Microsoft 365.
export function renderMicrosoftLibrary(container, header, tabs) {
  const host = el('div', { class: 'ms365-library-host' });
  container.replaceChildren(el('div', { class: 'view-constrained library-view' }, [header, tabs, host]));
  return createMicrosoftPanel(host, 'library');
}

// Settings > Connectors: the same panel as a card, mounted once and kept across the page's redraws.
export function createMicrosoftCard() {
  const host = el('div', { class: 'ms365-card', 'data-card': 'microsoft' });
  let panel = null;
  return {
    card() { if (!panel) panel = createMicrosoftPanel(host, 'settings'); return host; },
    destroy() { panel?.destroy(); },
  };
}
