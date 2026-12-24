// Remote accounts (2026-12-10), as the web UI and the first launch see them: the real app against the mocked backend
// (demo/fixtures.js), with the desktop app's bridge stubbed (window.jarvis.remoteAccounts, as electron/preload.js and
// preload-remote.js give it), and the shell's own page (electron/shell-accounts.html) in a window of its own with a
// stubbed window.kairosShell. Runs alone with `--remote-accounts-only` and inside the full ui-smoke run (part 1).
//
// Checks: this computer's accounts and another computer's sit side by side, the other marked with its computer; "+"
// offers "Sign in to another Kairos"; the sign-in sheet asks the two-step code only when the host says so, then opens
// the account; in a remote account's window "This computer" switches back and host-only settings say "Change this on
// <host>"; Profile signs a remote account out; Your account has "Allow sign-in from other Kairos desktops" (password
// to turn on); and the first launch offers "Set up Kairos on this computer" or "Sign in to another Kairos". Night and
// Light pictures of each.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REMOTE_ID = 'r_0123456789ab';
const NEW_ID = 'r_abcdefabcdef';
// The bridge's stand-in. `mode` is "host" (this computer's own window) or "remote" (a remote account's window).
const bridge = (mode, { accounts = [{ id: REMOTE_ID, host: 'studio', username: 'david', color: 'teal', address: 'https://studio.example.org:8422' }], localOn = true } = {}) => `(() => {
  const calls = window.__remoteCalls = [];
  const list = { localOn: ${JSON.stringify(localOn)}, active: ${JSON.stringify(mode === 'remote' ? REMOTE_ID : 'local')}, max: 8, accounts: ${JSON.stringify(accounts)} };
  let tries = 0;
  window.jarvis = { mode: ${JSON.stringify(mode)}, hostName: ${JSON.stringify(mode === 'remote' ? 'studio' : null)}, accountId: ${JSON.stringify(mode === 'remote' ? REMOTE_ID : null)},
    shellVersion: '2.3.0-test', openGoogleSignIn: ${mode === 'host' ? 'async () => false' : 'undefined'},
    remoteAccounts: {
      list: async () => JSON.parse(JSON.stringify(list)),
      switchTo: async (id) => { calls.push(['switch', id]); return { ok: true }; },
      signIn: async (form) => {
        calls.push(['sign-in', { ...form, password: form.password ? 'given' : '' }]);
        tries += 1;
        if (!form.totpCode) return { ok: false, code: 'totp_required', reason: 'Enter the two-step code.' };
        if (form.totpCode !== '123456') return { ok: false, code: 'totp_wrong', reason: 'That code is wrong.' };
        list.accounts.push({ id: ${JSON.stringify(NEW_ID)}, host: 'office', username: form.username, color: 'plum', address: 'https://' + form.address });
        return { ok: true, id: ${JSON.stringify(NEW_ID)}, host: 'office', username: form.username };
      },
      signOut: async (id) => { calls.push(['sign-out', id]); list.accounts = list.accounts.filter(a => a.id !== id); return { ok: true, revoked: true, host: 'studio' }; },
      setupLocal: async () => { calls.push(['setup-local']); return { ok: true }; },
      manage: async () => { calls.push(['manage']); return { ok: true }; },
      onChange: () => () => {},
    } };
  // A host's page gets its own account only, and no sign-in or set-up (electron/preload-remote.js).
  if (${JSON.stringify(mode)} === 'remote') { delete window.jarvis.remoteAccounts.signIn; delete window.jarvis.remoteAccounts.setupLocal; }
  else delete window.jarvis.remoteAccounts.manage;
  return true;
})()`;

// The first launch's page, with window.kairosShell given by a test preload (no Electron bridge needed).
const SHELL_PRELOAD = `
window.__shellCalls = [];
window.kairosShell = {
  state: async () => ({ screen: window.__shellScreen || 'choose', localOn: window.__shellScreen === 'accounts', max: 8,
    account: { id: 'r_0123456789ab', host: 'studio', username: 'david', address: 'https://studio.example.org:8422' },
    accounts: [{ id: 'r_0123456789ab', host: 'studio', username: 'david' }, { id: 'r_abcdefabcdef', host: 'office', username: 'sam' }] }),
  setupLocal: async () => { window.__shellCalls.push(['setup-local']); return { ok: true }; },
  firstChoice: async (c) => { window.__shellCalls.push(['first-choice', c]); return { ok: true }; },
  remoteOnly: async (id) => { window.__shellCalls.push(['remote-only', id]); return { ok: true }; },
  signIn: async (form) => { window.__shellCalls.push(['sign-in', form.address, form.username, !!form.password, form.totpCode]);
    if (form.address === 'not an address') return { ok: false, code: 'address', reason: "Type the other computer's address.", fields: ['address'] };
    if (form.username === 'held') return { ok: false, code: 'locked', reason: 'Too many tries. Wait a few minutes.', fields: [] };
    if (!form.totpCode) return { ok: false, code: 'totp_required', reason: 'Enter the two-step code.' };
    return { ok: true, id: 'r_abcdefabcdef', host: 'studio', username: form.username }; },
  retry: async () => { window.__shellCalls.push(['retry']); return { ok: true }; },
  switchTo: async (id) => { window.__shellCalls.push(['switch', id]); return { ok: true }; },
  signOut: async (id) => { window.__shellCalls.push(['sign-out', id]); return { ok: true }; },
};`;

module.exports = async function remoteAccountsChecks({ js, waitFor, delay, capture, demoState, shots = true }) {
  const before = { authOn: demoState.authOn, jarvis: await js('window.jarvis === undefined ? "none" : "kept"'),
    look: await js("import('/static/js/appearance.js').then(m => JSON.stringify({ mode: m.getAppearance().mode }))") };
  const setLook = async (mode) => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)} }))`); await delay(300); };
  const shot = async (name) => { if (!shots) return; for (const [look, mode] of [['night', 'night'], ['light', 'default']]) { await setLook(mode); await capture(`remote-accounts-${name}-${look}`); } };
  const switcher = () => js(`(async () => { const m = await import('/static/js/accountSwitcher.js'); await m.loadDeviceAccounts(); m.refreshSwitcher(); return true; })()`);
  const chips = () => js(`[...document.querySelectorAll('.acct-switcher-sidebar > button')].map(b => b.dataset.remoteAccount ? 'remote:' + b.dataset.remoteAccount + ':' + b.querySelector('.acct-chip-host')?.textContent
    : b.hasAttribute('data-account-local') ? 'local:' + b.getAttribute('aria-pressed') : b.classList.contains('acct-add') ? '+' : 'device:' + b.textContent)`);
  const calls = () => js('JSON.stringify(window.__remoteCalls)').then(JSON.parse);
  const open = (section) => js(`import('/static/js/views/settings.js').then(m => m.openSettingsWindow(${JSON.stringify(section)})).then(() => true)`);
  const close = async () => { if (await js("!!document.querySelector('.modal-backdrop:not(.hidden) .settings-window')")) await js(`document.querySelector('.settings-titlebar-btn[title="Close"]').click()`); await delay(250); };
  const page = (id) => waitFor(`document.querySelector('#settings-content .set-page[data-page="${id}"] .set-body')?.children.length > 0`, 15000);
  const type = (selector, value) => js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); n.value = ${JSON.stringify(value)}; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  try {
    demoState.authOn = true;

    // 1. This computer's window, accounts on: Alex here, david on studio beside it, marked with its computer.
    await js(bridge('host'));
    await switcher();
    assert.deepEqual(await chips(), ['device:A', `remote:${REMOTE_ID}:S`, '+']);
    assert.equal(await js(`document.querySelector('[data-remote-account="${REMOTE_ID}"]').getAttribute('aria-label')`), 'Switch to david on studio');
    await shot('switcher');
    await js(`document.querySelector('[data-remote-account="${REMOTE_ID}"]').click(); true`);
    await waitFor(`JSON.stringify(window.__remoteCalls).includes('"switch","${REMOTE_ID}"')`);

    // "+": an account here, or one on another computer. The sign-in asks the two-step code only when the host says so.
    await js("document.querySelector('.acct-switcher-sidebar .acct-add').click(); true");
    await waitFor("!!document.querySelector('.acct-add-dialog[open]')");
    assert.deepEqual(await js("[...document.querySelectorAll('[data-add-choice]')].map(b => b.dataset.addChoice + ':' + b.textContent)"),
      ['local-account:Add an account on this computer', 'remote-account:Sign in to another Kairos']);
    await js("document.querySelector('[data-add-choice=\"remote-account\"]').click(); true");
    await waitFor("!!document.querySelector('.acct-remote-dialog[open]')");
    assert.ok(await js("document.activeElement?.name === 'address'"), 'the address is asked first');
    assert.ok(await js("document.querySelector('.acct-remote-dialog input[name=code]').closest('label').hidden"), 'no code field until the host asks');
    await type('.acct-remote-dialog input[name=address]', 'office.example.org');
    await type('.acct-remote-dialog input[name=username]', 'david');
    await type('.acct-remote-dialog input[name=password]', 'secret');
    await shot('sign-in-sheet');
    await js("document.querySelector('.acct-remote-dialog form').requestSubmit(); true");
    await waitFor("!document.querySelector('.acct-remote-dialog input[name=code]').closest('label').hidden");
    assert.ok(await js("document.activeElement?.name === 'code'"), 'the code field takes focus when asked');
    await type('.acct-remote-dialog input[name=code]', '000000');
    await js("document.querySelector('.acct-remote-dialog form').requestSubmit(); true");
    await waitFor("document.querySelector('.acct-remote-dialog .acct-pin-error')?.textContent === 'That code is wrong.'");
    await shot('sign-in-sheet-code');
    await type('.acct-remote-dialog input[name=code]', '123456');
    await js("document.querySelector('.acct-remote-dialog form').requestSubmit(); true");
    await waitFor("!document.querySelector('.acct-remote-dialog')");
    await waitFor(`JSON.stringify(window.__remoteCalls).includes('"switch","${NEW_ID}"')`);
    const signIns = (await calls()).filter(c => c[0] === 'sign-in');
    assert.equal(signIns.length, 3);
    assert.deepEqual(signIns[2][1], { address: 'office.example.org', username: 'david', password: 'given', totpCode: '123456' });
    assert.deepEqual(await chips(), ['device:A', `remote:${REMOTE_ID}:S`, `remote:${NEW_ID}:O`, '+'], 'the new account joins the switcher');

    // 2. Accounts off here (a single local user): "+" goes straight to signing in to another Kairos.
    demoState.authOn = false;
    await js(bridge('host', { accounts: [] }));
    await switcher();
    assert.deepEqual(await chips(), ['+']);
    await js("document.querySelector('.acct-switcher-sidebar .acct-add').click(); true");
    await waitFor("!!document.querySelector('.acct-remote-dialog[open]')");
    await js("document.querySelector('.acct-remote-dialog .btn.quiet').click(); true");
    await waitFor("!document.querySelector('.acct-remote-dialog')");
    await js(bridge('host'));
    await switcher();
    assert.deepEqual(await chips(), ['local:true', `remote:${REMOTE_ID}:S`, '+'], 'with accounts off, this computer is one avatar');
    demoState.authOn = true;

    // 3. A remote account's window: "This computer" to go back, the account open, host-only settings point at studio.
    await js(bridge('remote'));
    await switcher();
    assert.deepEqual(await chips(), ['local:false', `remote:${REMOTE_ID}:S`, '+']);
    assert.equal(await js(`document.querySelector('[data-remote-account="${REMOTE_ID}"]').getAttribute('aria-pressed')`), 'true');
    assert.equal(await js("import('/static/js/hostCheck.js').then(m => m.isOnHost())"), false, 'a remote account is not the host');
    await shot('remote-window-switcher');
    // "+" there opens this computer's own accounts screen; the host's page never draws a sign-in for another computer.
    await js("document.querySelector('.acct-switcher-sidebar .acct-add').click(); true");
    await waitFor(`JSON.stringify(window.__remoteCalls).includes('"manage"')`);
    assert.ok(!(await js("!!document.querySelector('.acct-remote-dialog')")), 'no sign-in sheet in another computer\'s page');
    await js("document.querySelector('[data-account-local]').click(); true");
    await waitFor(`JSON.stringify(window.__remoteCalls).includes('"switch","local"')`);
    await open('account');
    await page('account');
    assert.match(await js("document.querySelector('#settings-content .set-body').innerText"), /Change your password, two-factor and account switching on studio/);
    assert.ok(!(await js("!!document.querySelector('#settings-content [data-desktop-sign-in-row]')")), 'the host\'s own setting is not offered from a remote account');
    await shot('remote-window-account');
    await close();
    // Profile: the remote account, with Sign out (asks first, then signs out here and on the host).
    const signedOut = await js(`(async () => {
      const m = await import('/static/js/accountSwitcher.js');
      const section = m.profileSection();
      document.body.append(section);
      section.querySelector('[data-remote-row="${REMOTE_ID}"] .btn').click();
      return true; })()`);
    assert.ok(signedOut);
    await waitFor("!!document.querySelector('.confirm-panel .btn.danger')");
    await js("document.querySelector('.confirm-panel .btn.danger').click(); true");
    await waitFor(`JSON.stringify(window.__remoteCalls).includes('"sign-out","${REMOTE_ID}"')`);
    await js("document.querySelector('.acct-profile-section')?.remove(); true");

    // 4. This computer's own Your account: "Allow sign-in from other Kairos desktops", password to turn it on.
    await js(bridge('host'));
    await open('account');
    await page('account');
    await waitFor("!!document.querySelector('#settings-content [data-desktop-sign-in-row]')");
    assert.match(await js("document.querySelector('[data-desktop-sign-in-row]').innerText"), /Allow sign-in from other Kairos desktops[\s\S]*Off/);
    await js("document.querySelector('[data-desktop-sign-in-row] input[type=password]').value = 'wrong'; document.querySelector('[data-desktop-sign-in=allow]').click(); true");
    await waitFor("document.querySelector('[data-desktop-sign-in-row] .set-error')?.textContent === 'Wrong password.'");
    await js("document.querySelector('[data-desktop-sign-in-row] input[type=password]').value = 'demo'; document.querySelector('[data-desktop-sign-in=allow]').click(); true");
    try { await waitFor("document.querySelector('[data-desktop-sign-in-row] .set-row-control .set-pill')?.textContent === 'On'"); }
    catch (error) {
      const seen = await js("JSON.stringify({ rows: document.querySelectorAll('[data-desktop-sign-in-row]').length, text: document.querySelector('[data-desktop-sign-in-row]')?.textContent, error: document.querySelector('[data-desktop-sign-in-row] .set-error')?.textContent })");
      throw new Error(`${error.message}; the row showed ${seen}`);
    }
    await js("document.querySelector('[data-desktop-sign-in-row]').scrollIntoView({ block: 'center' }); true");
    await shot('allow-setting');
    await close();
  } finally {
    demoState.authOn = before.authOn;
    delete demoState.desktopSignIn;
    await js("document.querySelectorAll('.acct-remote-dialog, .acct-add-dialog').forEach(n => n.remove()); true");
    await js(before.jarvis === 'none' ? 'delete window.jarvis; delete window.__remoteCalls; true' : 'delete window.__remoteCalls; true');
    await js(`(async () => { const m = await import('/static/js/accountSwitcher.js'); await m.loadDeviceAccounts(); m.refreshSwitcher(); return true; })()`);
    await setLook(JSON.parse(before.look).mode);
  }
};

// The first launch's page, alone in its own window (electron/shell-accounts.html), every screen in Night and Light.
module.exports.shellPage = async function shellPageChecks({ BrowserWindow, nativeTheme, root, output, delay, shots = true }) {
  const preload = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-shell-page-')), 'preload.js');
  fs.writeFileSync(preload, SHELL_PRELOAD);
  const win = new BrowserWindow({ width: 1100, height: 760, show: false, useContentSize: true,
    webPreferences: { offscreen: true, contextIsolation: false, sandbox: false, nodeIntegration: false, preload, partition: 'kairos-shell-page-test' } });
  const js = (code) => win.webContents.executeJavaScript(code);
  const waitFor = async (condition, timeout = 8000) => {
    for (const end = Date.now() + timeout; Date.now() < end; await delay(50)) if (await js(condition)) return;
    throw new Error('Timed out: ' + condition);
  };
  const themeBefore = nativeTheme.themeSource;
  const shot = async (name) => {
    if (!shots) return;
    for (const look of ['dark', 'light']) {
      nativeTheme.themeSource = look;
      await delay(300);
      fs.writeFileSync(path.join(output, `remote-accounts-shell-${name}-${look === 'dark' ? 'night' : 'light'}.png`), (await win.webContents.capturePage()).toPNG());
    }
  };
  const load = async (screen) => {
    await win.loadFile(path.join(root, 'electron', 'shell-accounts.html'));
    if (screen !== 'choose') { await js(`window.__shellScreen = ${JSON.stringify(screen)}; start(); true`); }
    await waitFor(`document.body.dataset.screen === ${JSON.stringify(screen)}`);
  };
  try {
    await load('choose');
    assert.deepEqual(await js("[...document.querySelectorAll('[data-choice] strong')].map(n => n.textContent)"),
      ['Set up Kairos on this computer', 'Sign in to another Kairos']);
    await shot('choose');
    await js("document.querySelector('[data-choice=remote]').click(); true");
    await waitFor("document.body.dataset.screen === 'sign-in'");
    assert.ok(await js("document.querySelector('input[name=code]').closest('label').hidden"));
    await js("document.querySelector('input[name=address]').value = 'studio.example.org'; document.querySelector('input[name=username]').value = 'david'; document.querySelector('input[name=password]').value = 'pw'; true");
    await shot('sign-in');
    // A message about a field goes as soon as that field is edited; one about none of them stays until the next try.
    const field = (name, value) => js(`(() => { const n = document.querySelector('input[name=${name}]'); n.value = ${JSON.stringify(value)}; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const errorText = () => js("document.getElementById('error').textContent");
    await field('address', 'not an address');
    await js("document.querySelector('form').requestSubmit(); true");
    await waitFor("document.getElementById('error').textContent !== ''");
    await field('username', 'davidx');
    assert.equal(await errorText(), "Type the other computer's address.", 'an address error stays while another field is edited');
    await field('address', 'studio.example.org');
    assert.equal(await errorText(), '', 'an address error goes as soon as the address is edited');
    await field('username', 'held');
    await js("document.querySelector('form').requestSubmit(); true");
    await waitFor("document.getElementById('error').textContent !== ''");
    await field('username', 'david');
    assert.equal(await errorText(), 'Too many tries. Wait a few minutes.', 'a refusal about no field stays until the next try');
    await js('window.__shellCalls.length = 0; true');
    await js("document.querySelector('form').requestSubmit(); true");
    await waitFor("!document.querySelector('input[name=code]').closest('label').hidden");
    assert.equal(await errorText(), '', 'the next try clears it');
    await js("document.querySelector('input[name=code]').value = '123456'; document.querySelector('form').requestSubmit(); true");
    await waitFor("window.__shellCalls.some(c => c[0] === 'remote-only')");
    assert.deepEqual(await js('window.__shellCalls.map(c => c[0])'), ['sign-in', 'sign-in', 'remote-only'],
      'signing in from the first launch sets nothing up here');
    await load('choose');
    await js("document.querySelector('[data-choice=local]').click(); true");
    await waitFor("window.__shellCalls.some(c => c[0] === 'first-choice' && c[1] === 'local')");
    for (const screen of ['unreachable', 'signed-out', 'keychain']) {
      await load(screen);
      const text = await js('document.body.innerText');
      assert.match(text, /studio/, `${screen} names the host`);
      assert.ok(!/ts\.net/.test(text));
      await shot(screen);
    }
    // The accounts screen a remote window's "+" opens: this computer, every account here, sign in to another.
    await load('accounts');
    assert.deepEqual(await js("[...document.querySelectorAll('.acct > span')].map(n => n.textContent)"),
      ['This computer', 'david on studio (open here)', 'sam on office']);
    await shot('accounts');
    await js("[...document.querySelectorAll('[data-row=r_abcdefabcdef] button')].find(b => b.textContent === 'Switch').click(); true");
    await waitFor("window.__shellCalls.some(c => c[0] === 'switch' && c[1] === 'r_abcdefabcdef')");
    await js("[...document.querySelectorAll('button')].find(b => b.textContent === 'Sign In to Another Kairos').click(); true");
    await waitFor("document.body.dataset.screen === 'sign-in'");
    await js("document.querySelector('input[name=address]').value = 'third.example.org'; document.querySelector('input[name=username]').value = 'david'; document.querySelector('input[name=password]').value = 'pw'; document.querySelector('form').requestSubmit(); true");
    await waitFor("!document.querySelector('input[name=code]').closest('label').hidden");
    await js("document.querySelector('input[name=code]').value = '123456'; document.querySelector('form').requestSubmit(); true");
    await waitFor("window.__shellCalls.filter(c => c[0] === 'switch').length === 2 && window.__shellCalls.some(c => c[0] === 'retry')");
    await load('signed-out');
    await js("[...document.querySelectorAll('button')].find(b => b.textContent === 'Sign In Again').click(); true");
    await waitFor("document.body.dataset.screen === 'sign-in' && document.querySelector('input[name=address]').value === 'https://studio.example.org:8422'");
    assert.equal(await js("document.querySelector('input[name=username]').value"), 'david');
  } finally {
    nativeTheme.themeSource = themeBefore;
    win.destroy();
  }
};
