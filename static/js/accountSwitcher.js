// The account switcher (David's ask 2026-11-11, like Google's): every account signed in on this device, as
// coloured avatars, in the sidebar's foot (the desktop app and a browser alike; the desktop title bar that once held
// them is gone, 2026-11-24) and the phone drawer. One click (or
// Ctrl+Shift+1..9) opens another account with no password; an account with a PIN asks it first. Adding an account
// signs it in once with its password (and two-step code). The server decides what this device may reach
// (routes/auth_routes.py): only accounts signed in on it, from an httponly cookie no page script can read.
//
// Switching reloads the page clean: nothing of the previous account stays on screen, in memory, in the live feed or
// its websocket, in open calls (they end, after asking), in shown notifications, or in this page's storage. Other
// windows of this app (a chat popped out, another browser tab) close or reload too, and the desktop app's Browse and
// side pane reopen on the new account's own browser profile (electron/browser-profiles.js closes them on reload).
//
// Remote accounts (2026-12-10): in the desktop app, accounts on other computers' Kairos sit here too, each marked with
// its computer's name. They come from the app itself (window.jarvis.remoteAccounts, electron/remote-windows.js), never
// from this page's server: choosing one shows that computer's own Kairos in this same place on screen, while this
// computer's keeps running. "+" also offers "Sign in to another Kairos". Inside a remote account's window this page is
// that other computer's; its switcher shows "This computer" and its own account only, and "+" opens this computer's own
// accounts screen (the others, signing in, setting up here) so that page never sees them or a password for them.
import { forgetChatDrafts } from './chatDrafts.js';
import { forgetPanes } from './makesPaneStore.js';
import { api, el, toast, confirmDialog } from './api.js';
import { callInProgress, endOngoingCall } from './agentCall.js';
import { CALL_WORDS, unsavedWords, pageHolds, letPageGo } from './pageLeave.js';

const HEADERS = { 'Content-Type': 'application/json', 'X-Kairos-Switch': '1' };
const CHANNEL = 'kairos-account';
const COLOR = /^[a-z]{2,16}$/;
let device = { enabled: false, accounts: [], max: 9, colors: [] };
let shortcutInstalled = false;
let leaving = false;  // this page is the one switching: its own follower ignores the news
// The desktop app's accounts from other computers: { localOn, active, accounts: [{ id, host, username, color }], max }.
let remote = null;
const shellAccounts = () => window.jarvis?.remoteAccounts || null;
const inRemoteWindow = () => window.jarvis?.mode === 'remote';
let watchingShell = false;

export function deviceAccounts() { return device; }
export function remoteAccounts() { return remote; }

// The open account's colour as a theme variable (css/account-switcher.css): a token name, never a raw colour.
export function paintAccountColor(color) {
  const root = document.documentElement;
  if (typeof color === 'string' && COLOR.test(color)) {
    root.style.setProperty('--account-color', `var(--acct-${color})`);
    root.dataset.accountColor = color;
  } else {
    root.style.removeProperty('--account-color');
    delete root.dataset.accountColor;
  }
}

export async function loadDeviceAccounts() {
  // A remote account's window is signed in as a device of that computer: its own switcher list is not this page's to read.
  if (inRemoteWindow()) device = { enabled: false, accounts: [], max: 9, colors: [] };
  else {
    try { device = await api('/api/auth/device-accounts', { cache: 'no-store' }); }
    catch { device = { enabled: false, accounts: [], max: 9, colors: [] }; }
  }
  await loadRemoteAccounts();
  return device;
}

async function loadRemoteAccounts() {
  const shell = shellAccounts();
  if (!shell) { remote = null; return remote; }
  try { remote = await shell.list(); } catch { remote = null; }
  if (remote && !watchingShell && typeof shell.onChange === 'function') {
    watchingShell = true;
    shell.onChange(async () => { await loadRemoteAccounts(); refreshSwitcher(); });
  }
  return remote;
}

async function send(path, body, method = 'POST') {
  const response = await fetch(path, { method, headers: HEADERS, credentials: 'same-origin', body: JSON.stringify(body || {}) });
  let data = {};
  try { data = await response.json(); } catch { /* an empty answer */ }
  return { ok: response.ok, status: response.status, data };
}

// Everything this page holds of the account that was open goes before the next one loads. `forget`: an account that
// signed out (or '*' for every one): its saved window tabs (chat titles, bot names), unsent chat messages and open makes go too; a switch keeps them.
export async function leaveAccount({ forget = null } = {}) {
  leaving = true;
  try {
    const prefix = forget === '*' ? 'kairos:tabs:' : typeof forget === 'string' && forget ? `kairos:tabs:${forget}:` : null;
    if (prefix) for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key);
    forgetChatDrafts(forget);
    forgetPanes(forget);
  } catch { /* storage blocked */ }
  try { navigator.serviceWorker?.controller?.postMessage({ type: 'kairos:clear-notifications' }); } catch { /* no worker */ }
  try { sessionStorage.clear(); } catch { /* storage blocked */ }
  try { localStorage.removeItem('kairos.questionDrafts.v1'); } catch { /* storage blocked */ }
  try { for (const key of Object.keys(localStorage)) if (key.startsWith('kairos.notNow.v1')) localStorage.removeItem(key); } catch { /* storage blocked */ }
  try { indexedDB.deleteDatabase('kairos-faces'); } catch { /* no IndexedDB */ }
  try { const channel = new BroadcastChannel(CHANNEL); channel.postMessage({ type: 'switched' }); channel.close(); } catch { /* old browser */ }
  // The account is gone, so nothing may keep its page here: a call still on ends, and no question can hold it back.
  letPageGo();
  // The app's start page, not this address: a chat or bot link of the old account must not reopen under the new one.
  location.replace('/');
}

// What this account's other windows and tabs would lose: each answers for itself. One that does not answer in time (a tab the
// browser put to sleep) is not waited for.
const ANSWER_MS = 300;
let asked = null;   // this page's own question: it hears it too, and does not answer it
async function othersHold() {
  const found = { call: false, unsaved: false };
  let channel;
  try { channel = new BroadcastChannel(CHANNEL); } catch { return found; }   // old browser
  const id = asked = `${Date.now()}-${Math.random()}`;
  channel.onmessage = ({ data }) => { if (data?.type === 'holds' && data.id === id) { found.call ||= !!data.holds?.call; found.unsaved ||= !!data.holds?.unsaved; } };
  channel.postMessage({ type: 'leaving?', id });
  await new Promise(resolve => setTimeout(resolve, ANSWER_MS));
  channel.close();
  return found;
}

// Another window of this app switched accounts: this one's page belongs to the old account, so it goes too. Before that it
// says what it would lose (othersHold).
export function followOtherWindows() {
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = event => {
    if (event.data?.type === 'leaving?') { if (event.data.id !== asked) channel.postMessage({ type: 'holds', id: event.data.id, holds: pageHolds() }); return; }
    if (event.data?.type !== 'switched' || leaving) return;
    leaving = true;
    letPageGo();
    if (document.documentElement.classList.contains('single-chat-window')) window.close();
    setTimeout(() => location.replace('/'), 50);
  };
}

// Asked once, before the server is told anything: a call that is on ends, and files in Forge that are not saved are lost,
// here and in this account's other windows, which go with it. A second press while it asks does nothing.
let askingToLeave = false;
async function askToLeave({ call = CALL_WORDS, label }) {
  if (askingToLeave) return false;
  askingToLeave = true;
  try {
    const others = await othersHold();
    const onCall = callInProgress(), { unsaved } = pageHolds(), anyCall = onCall || others.call;
    if (!anyCall && !unsaved && !others.unsaved) return true;
    const ok = await confirmDialog({ title: anyCall ? 'End the call?' : 'Leave without saving?',
      message: [anyCall && call, (unsaved || others.unsaved) && unsavedWords(unsaved, others.unsaved)].filter(Boolean).join(' '),
      confirmLabel: anyCall ? `End call and ${label.toLowerCase()}` : label, danger: true });
    if (ok && onCall) endOngoingCall();   // while still signed in, so the server hears that it ended
    return ok;
  } finally { askingToLeave = false; }
}
const askToSwitch = name => askToLeave({ call: `Switching to ${name} ends the call you are on.`, label: 'Switch' });

// A small sheet that asks an account's PIN; resolves to the PIN, or null when cancelled.
function askPin(name, message = '') {
  return new Promise(resolve => {
    const input = el('input', { type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: '8', pattern: '[0-9]*',
      class: 'acct-pin-input', 'aria-label': `PIN for ${name}`, placeholder: 'PIN' });
    const error = el('div', { class: 'acct-pin-error', role: 'alert', text: message });
    const dialog = el('dialog', { class: 'acct-pin-dialog', 'aria-label': `Enter the PIN for ${name}` });
    const finish = value => { dialog.close(); dialog.remove(); resolve(value); };
    const submit = () => { if (/^[0-9]{4,8}$/.test(input.value)) finish(input.value); else error.textContent = 'Enter 4 to 8 digits.'; };
    input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); submit(); } });
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
    dialog.append(
      el('h2', { text: `Switch to ${name}` }),
      el('p', { class: 'meta', text: 'This account asks its PIN on this device.' }),
      input, error,
      el('div', { class: 'acct-pin-actions' }, [
        el('button', { type: 'button', class: 'btn quiet', text: 'Cancel', onclick: () => finish(null) }),
        el('button', { type: 'button', class: 'btn primary', text: 'Switch', onclick: submit }),
      ]));
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
  });
}

// Opens another account signed in on this device. Answers true when the page is on its way to it.
export async function switchAccount(username, { fromSignIn = false } = {}) {
  const target = device.accounts.find(account => account.username === username);
  if (!target) return false;
  if (target.active && !fromSignIn) return false;
  if (!fromSignIn && !await askToSwitch(username)) return false;
  let pin, note = '';
  for (;;) {
    if (target.pin && pin === undefined) {
      pin = await askPin(username, note);
      if (pin === null) return false;
    }
    const answer = await send('/api/auth/switch', { username, pin: pin || null });
    if (answer.ok) { await leaveAccount(); return true; }
    const code = answer.data.code;
    if (code === 'pin_required' || code === 'pin_wrong') {
      target.pin = true; pin = undefined;
      note = code === 'pin_wrong' ? `That PIN is not right. ${answer.data.tries_left} ${answer.data.tries_left === 1 ? 'try' : 'tries'} left before a short wait.` : '';
      continue;
    }
    if (code === 'password_required') { await addAccount({ username, reason: answer.data.detail, asked: !fromSignIn }); return false; }
    toast(answer.data.detail || 'That account could not be opened.', 'error');
    return false;
  }
}

// Log Out: the open account, on this device.
export async function logOut(forget = null) {
  if (!await askToLeave({ label: 'Sign out' })) return;
  await api('/api/auth/logout', { method: 'POST' });
  await leaveAccount({ forget });
}

export async function signOutAccount(username) {
  const open = device.accounts.find(account => account.username === username)?.active !== false;
  if (open && !await askToLeave({ label: 'Sign out' })) return;
  const answer = await send('/api/auth/sign-out-account', { username });
  if (!answer.ok) { toast(answer.data.detail || 'That account could not be signed out.', 'error'); return; }
  if (answer.data.was_open) await leaveAccount({ forget: username });
  else {
    try { for (const key of Object.keys(localStorage)) if (key.startsWith(`kairos:tabs:${username}:`)) localStorage.removeItem(key); } catch { /* storage blocked */ }
    await loadDeviceAccounts(); refreshSwitcher(); toast(`${username} is signed out of this device.`, 'success'); }
}

export async function signOutAll() {
  if (!await askToLeave({ label: 'Sign out' })) return;
  const answer = await send('/api/auth/logout-all');
  if (!answer.ok) { toast(answer.data.detail || 'Could not sign out.', 'error'); return; }
  await leaveAccount({ forget: '*' });
}

// Signs one more account in on this device (its password, and its two-step code when it has one). `asked`: the question about
// a call and unsaved files was answered on the way here (switchAccount).
export async function addAccount({ username = '', reason = '', asked = false } = {}) {
  if (device.accounts.length >= device.max && !username) {
    toast(`This device already has ${device.max} accounts signed in. Sign out of one first.`, 'error');
    return;
  }
  if (!asked && !await askToSwitch(username || 'another account')) return;
  const overlay = document.getElementById('onboarding-overlay');
  const auth = await import('./auth.js');
  overlay.classList.remove('hidden');
  auth.renderAddAccount(overlay, { username, reason,
    onCancel: () => { overlay.classList.add('hidden'); overlay.replaceChildren(); },
    onDone: () => leaveAccount() });
}

function initialOf(name) { return (name || '?').slice(0, 1).toUpperCase(); }

function chip(account, index, { large = false } = {}) {
  const label = account.active ? `${account.username}, open now`
    : account.expired ? `${account.username}: sign in again` : `Switch to ${account.username}`;
  const keys = index < 9 && !matchMedia('(max-width: 768px)').matches ? ` (Ctrl+Shift+${index + 1})` : '';
  const button = el('button', { type: 'button', class: `acct-chip${large ? ' acct-chip-large' : ''}`, title: label + keys,
    'aria-label': label, 'aria-pressed': String(!!account.active), 'data-account': account.username },
  [el('span', { class: 'acct-chip-initial', 'aria-hidden': 'true', text: initialOf(account.username) })]);
  if (COLOR.test(account.color || '')) button.style.setProperty('--chip-color', `var(--acct-${account.color})`);
  if (account.expired) button.classList.add('is-expired');
  if (account.pin) button.append(el('span', { class: 'acct-chip-lock', 'aria-hidden': 'true' }));
  button.addEventListener('click', event => { event.stopPropagation(); if (!account.active) switchAccount(account.username); });
  return button;
}

// -- accounts on other computers (remote accounts) ------------------------------------------------------------------

const MONITOR = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>';
const remoteActive = id => (inRemoteWindow() ? window.jarvis.accountId : remote?.active) === id;

// This computer's own Kairos, as one avatar: in a remote account's window, or in this window when accounts are off here.
function localChip({ large = false } = {}) {
  const active = !inRemoteWindow();
  const label = active ? 'This computer, open now' : 'Switch to this computer';
  const button = el('button', { type: 'button', class: `acct-chip acct-chip-local${large ? ' acct-chip-large' : ''}`, title: label,
    'aria-label': label, 'aria-pressed': String(active), 'data-account-local': '' });
  const icon = document.createElement('span');
  icon.className = 'acct-chip-initial';
  icon.innerHTML = MONITOR;   // fixed markup above, never data
  button.append(icon);
  button.addEventListener('click', event => { event.stopPropagation(); if (!active) switchRemote('local'); });
  return button;
}

// An account on another computer: its initial on its colour, with that computer's name in its label and a tag.
function remoteChip(account, index, { large = false } = {}) {
  const active = remoteActive(account.id);
  const label = active ? `${account.username} on ${account.host}, open now` : `Switch to ${account.username} on ${account.host}`;
  const keys = index < 9 && !matchMedia('(max-width: 768px)').matches ? ` (Ctrl+Shift+${index + 1})` : '';
  const button = el('button', { type: 'button', class: `acct-chip acct-chip-remote${large ? ' acct-chip-large' : ''}`, title: label + keys,
    'aria-label': label, 'aria-pressed': String(active), 'data-remote-account': account.id },
  [el('span', { class: 'acct-chip-initial', 'aria-hidden': 'true', text: initialOf(account.username) }),
    el('span', { class: 'acct-chip-host', 'aria-hidden': 'true', text: initialOf(account.host) })]);
  if (COLOR.test(account.color || '')) button.style.setProperty('--chip-color', `var(--acct-${account.color})`);
  button.addEventListener('click', event => { event.stopPropagation(); if (!active) switchRemote(account.id); });
  return button;
}

export async function switchRemote(id) {
  const answer = await shellAccounts()?.switchTo(id);
  if (answer && !answer.ok && answer.reason) toast(answer.reason, 'error');
  return !!answer?.ok;
}

// Every avatar this switcher shows, in order: this computer's accounts (or "This computer"), then the other computers'.
function entries() {
  const list = [];
  const localShown = inRemoteWindow() ? remote?.localOn : true;
  if (!inRemoteWindow() && device.enabled) device.accounts.forEach(account => list.push({ kind: 'device', account }));
  else if (localShown && (remote?.accounts.length || inRemoteWindow())) list.push({ kind: 'local' });
  for (const account of remote?.accounts || []) list.push({ kind: 'remote', account });
  return list;
}

function render(entry, index, options) {
  if (entry.kind === 'device') return chip(entry.account, index, options);
  if (entry.kind === 'local') return localChip(options);
  return remoteChip(entry.account, index, options);
}

// What "+" can add here: an account on this computer (its own sign-in, accounts on), an account on another computer
// (the desktop app), or Kairos itself on this computer when it is not set up here.
function addChoices() {
  const choices = [];
  // In another computer's Kairos, this page is that computer's: it sees only its own account here, and signing in to
  // another Kairos or setting one up here happens on this computer's own screen (electron/shell-accounts.html).
  if (inRemoteWindow()) {
    if (typeof shellAccounts()?.manage === 'function') choices.push({ id: 'manage', label: 'Sign in to another Kairos', run: () => shellAccounts().manage() });
    return choices;
  }
  if (!inRemoteWindow() && device.enabled && device.accounts.length < device.max) {
    choices.push({ id: 'local-account', label: 'Add an account on this computer', run: () => addAccount() });
  }
  if (shellAccounts() && remote && remote.accounts.length < remote.max) {
    choices.push({ id: 'remote-account', label: 'Sign in to another Kairos', run: () => signInRemote() });
  }
  if (shellAccounts() && remote && !remote.localOn) {
    choices.push({ id: 'setup-local', label: 'Set up Kairos on this computer', run: () => shellAccounts().setupLocal() });
  }
  return choices;
}

function chooseAdd() {
  const choices = addChoices();
  if (choices.length === 1) return choices[0].run();
  const dialog = el('dialog', { class: 'acct-pin-dialog acct-add-dialog', 'aria-label': 'Add an account' });
  const close = () => { dialog.close(); dialog.remove(); };
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  dialog.append(el('h2', { text: 'Add an account' }),
    el('div', { class: 'acct-add-choices' }, choices.map(choice => el('button', { type: 'button', class: 'btn', text: choice.label,
      'data-add-choice': choice.id, onclick: () => { close(); choice.run(); } }))),
    el('div', { class: 'acct-pin-actions' }, [el('button', { type: 'button', class: 'btn quiet', text: 'Cancel', onclick: close })]));
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector('[data-add-choice]')?.focus();
}

// Signs in to another computer's Kairos: its address, the account's username and password, and its two-step code when
// that computer asks for one. The desktop app sends them from its own process and keeps the sign-in in the system
// keychain; this page never sees it. Resolves true once the new account is open.
export function signInRemote({ address = '', username = '', reason = '' } = {}) {
  const shell = shellAccounts();
  if (!shell || typeof shell.signIn !== 'function') return Promise.resolve(false);
  return new Promise(resolve => {
    const field = (label, input, hint) => el('label', { class: 'acct-remote-field' }, [el('span', { text: label }), input, hint ? el('span', { class: 'meta', text: hint }) : null]);
    const addressInput = el('input', { name: 'address', type: 'text', inputmode: 'url', autocomplete: 'off', spellcheck: 'false', value: address });
    const userInput = el('input', { name: 'username', type: 'text', autocomplete: 'username', spellcheck: 'false', value: username });
    const passwordInput = el('input', { name: 'password', type: 'password', autocomplete: 'current-password' });
    const codeInput = el('input', { name: 'code', type: 'text', autocomplete: 'one-time-code', spellcheck: 'false', maxlength: '9', class: 'acct-pin-input' });
    const codeField = field('Two-step code', codeInput, 'From your authenticator app, or a recovery code.');
    codeField.hidden = true;
    const error = el('div', { class: 'acct-pin-error', role: 'alert', text: reason });
    const submit = el('button', { type: 'submit', class: 'btn primary', text: 'Sign In' });
    const dialog = el('dialog', { class: 'acct-pin-dialog acct-remote-dialog', 'aria-label': 'Sign in to another Kairos' });
    const finish = value => { dialog.close(); dialog.remove(); resolve(value); };
    const form = el('form', { onsubmit: async event => {
      event.preventDefault();
      error.textContent = '';
      submit.disabled = true;
      const answer = await shell.signIn({ address: addressInput.value, username: userInput.value, password: passwordInput.value,
        totpCode: codeField.hidden ? null : codeInput.value });
      submit.disabled = false;
      if (answer?.ok) {
        finish(true);
        toast(`Signed in to ${answer.username} on ${answer.host}.`, 'success');
        await loadRemoteAccounts(); refreshSwitcher();
        await switchRemote(answer.id);
        return;
      }
      if (answer?.code === 'totp_required' || answer?.code === 'totp_wrong') {
        codeField.hidden = false;
        if (answer.code === 'totp_wrong') error.textContent = answer.reason;
        codeInput.value = '';
        codeInput.focus();
        return;
      }
      error.textContent = answer?.reason || 'That did not work. Try again.';
    } }, [
      el('h2', { text: 'Sign in to another Kairos' }),
      el('p', { class: 'meta', text: 'Your account on the Kairos running on another computer. It opens here, beside this computer\'s, and stays signed in until you sign it out.' }),
      field('Address', addressInput, 'As Settings, Remote access shows it on that computer.'),
      field('Username', userInput),
      field('Password', passwordInput),
      codeField,
      el('p', { class: 'meta', text: 'That account must allow it: on that computer, Settings, Your account, "Allow sign-in from other Kairos desktops".' }),
      error,
      el('div', { class: 'acct-pin-actions' }, [el('button', { type: 'button', class: 'btn quiet', text: 'Cancel', onclick: () => finish(false) }), submit]),
    ]);
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(false); });
    dialog.append(form);
    document.body.append(dialog);
    dialog.showModal();
    (address ? (username ? passwordInput : userInput) : addressInput).focus();
  });
}

export async function signOutRemote(account) {
  const ok = await confirmDialog({ title: `Sign out of ${account.username} on ${account.host}?`,
    message: `It leaves this computer, and ${account.host} removes this computer from its devices. Nothing on ${account.host} changes.`,
    confirmLabel: 'Sign out', danger: true });
  if (!ok) return;
  const answer = await shellAccounts()?.signOut(account.id);
  if (!answer?.ok) { toast(answer?.reason || 'That account could not be signed out.', 'error'); return; }
  toast(answer.revoked ? `Signed out of ${account.host}.`
    : `Signed out here. ${account.host} didn't answer, so remove this computer from its devices in Settings, Remote access there.`, answer.revoked ? 'success' : 'info');
  await loadRemoteAccounts(); refreshSwitcher();
}

function addButton() {
  const choices = addChoices();
  const full = !choices.length;
  return el('button', { type: 'button', class: 'acct-chip acct-add', text: '+', disabled: full,
    title: full ? 'No more accounts fit here. Sign out of one first.' : 'Add another account', 'aria-label': 'Add another account',
    onclick: event => { event.stopPropagation(); chooseAdd(); } });
}

function strip(kind) {
  const host = el('div', { class: `acct-switcher acct-switcher-${kind}`, role: 'group', 'aria-label': 'Accounts on this device' });
  entries().forEach((entry, index) => host.append(render(entry, index)));
  host.append(addButton());
  return host;
}

// (Re)draws the switcher wherever this page has a place for it: the sidebar's foot, beside the profile row, in every
// mode and in the desktop app too. With accounts off there is none.
export function refreshSwitcher() {
  document.querySelectorAll('.acct-switcher').forEach(node => node.remove());
  // Shown with accounts on here, and always in the desktop app (where "+" signs in to another computer's Kairos).
  if (!(device.enabled && device.accounts.length) && !remote) return;
  document.getElementById('sidebar-footer')?.prepend(strip('sidebar'));
  const drawerFoot = document.querySelector('.ms-drawer-foot');
  if (drawerFoot) drawerFoot.prepend(strip('drawer'));
}

// The Profile panel's account section: every account here, and the sign-out choices.
export function profileSection() {
  const others = remote?.accounts || [];
  if (!(device.enabled && device.accounts.length) && !others.length) return null;
  const rows = (inRemoteWindow() || !device.enabled ? [] : device.accounts).map((account, index) => {
    const name = el('span', { class: 'acct-row-name', text: account.username });
    const status = el('span', { class: 'meta', text: account.active ? 'Open now' : account.expired ? 'Sign in again' : account.pin ? 'PIN on this device' : 'One click' });
    const out = el('button', { type: 'button', class: 'btn quiet', text: 'Sign out', 'aria-label': `Sign ${account.username} out of this device`,
      onclick: () => signOutAccount(account.username) });
    return el('div', { class: 'acct-row' }, [chip(account, index, { large: true }), el('div', { class: 'acct-row-text' }, [name, status]), out]);
  });
  const offset = rows.length;
  const remoteRows = others.map((account, index) => {
    const active = remoteActive(account.id);
    return el('div', { class: 'acct-row', 'data-remote-row': account.id }, [remoteChip(account, offset + index, { large: true }),
      el('div', { class: 'acct-row-text' }, [el('span', { class: 'acct-row-name', text: account.username }),
        el('span', { class: 'meta', text: `On ${account.host}${active ? ', open now' : ''}` })]),
      el('button', { type: 'button', class: 'btn quiet', text: 'Sign out', 'aria-label': `Sign ${account.username} on ${account.host} out of this computer`,
        onclick: () => signOutRemote(account) })]);
  });
  const localActions = !inRemoteWindow() && device.enabled;
  return el('section', { class: 'acct-profile-section', 'aria-label': 'Accounts on this device' }, [
    rows.length ? el('h3', { text: 'Accounts on this device' }) : null, ...rows,
    remoteRows.length ? el('h3', { text: 'On other computers' }) : null, ...remoteRows,
    el('div', { class: 'acct-profile-actions' }, [
      addChoices().length ? el('button', { type: 'button', class: 'btn', text: 'Add another account', onclick: () => chooseAdd() }) : null,
      localActions ? el('button', { type: 'button', class: 'btn quiet danger', text: 'Sign out of all accounts', onclick: () => signOutAll() }) : null,
    ]),
  ]);
}

// Ctrl+Shift+1..9 (Cmd+Shift on a Mac) on a desktop: the nth account in the switcher.
export function installShortcut() {
  if (shortcutInstalled) return;
  shortcutInstalled = true;
  document.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey) return;
    const match = /^Digit([1-9])$/.exec(event.code || '');
    if (!match || matchMedia('(max-width: 768px)').matches) return;
    const entry = entries()[Number(match[1]) - 1];
    if (!entry) return;
    event.preventDefault();
    if (entry.kind === 'device' && !entry.account.active) switchAccount(entry.account.username);
    else if (entry.kind === 'local' && inRemoteWindow()) switchRemote('local');
    else if (entry.kind === 'remote' && !remoteActive(entry.account.id)) switchRemote(entry.account.id);
  }, true);
}

// The app's start: paint the open account's colour and draw the switcher.
export async function mountAccountSwitcher(identity) {
  paintAccountColor(identity?.auth_enabled ? identity.color : null);
  await loadDeviceAccounts();
  refreshSwitcher();
  installShortcut();
}
