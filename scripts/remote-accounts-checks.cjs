// Remote accounts, end to end in the real app (2026-12-10): the actual electron/main.js, as an isolated named instance
// with its own temp profiles and ports, against a real Kairos backend acting as the other computer
// (scripts/fixtures/remote-host-backend.cjs: TLS with a certificate made for this run, accounts on). Driven over the
// DevTools protocol.
//
//   node scripts/run-electron-test.cjs remote-accounts-checks        (takes the shared Electron lock)
//
// 1. A computer with its own Kairos: no question at start, as before. Signing in to the other computer is refused until
//    that account allows other Kairos desktops; then it gives a desktop token (listed on the host as a desktop, never
//    as a Mac), kept encrypted, never in the store. Switching shows the host's own app in a window of its own, signed in
//    by the header the main process adds (fetch, EventSource; a page's own Authorization is replaced), while this
//    computer's backend keeps running. The window stays on the host's origin. Removed on the host, it says "signed this
//    computer out"; Sign In Again brings it back. Sign out removes it here and on the host.
// 2. A new computer (KAIROS_FIRST_CHOICE=1, as a packaged first launch): the question comes first and nothing starts;
//    "Sign in to another Kairos" opens that account and starts no backend here, now or on the next launch; "Set up
//    Kairos on this computer" from the switcher starts it.
// 3. A computer that already has Kairos data never sees the question, even asked to.
// 4. The host goes away: "Can't reach <host>".
//
// R1_SHOTS=<folder> saves the pictures (Night and Light) there. A hidden window gives the DevTools protocol no frame to
// capture (Page.captureScreenshot never answers), so with R1_SHOTS the app starts with its window shown; without it, it
// starts with --background and takes no pictures.
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fixture = require('./fixtures/remote-host-backend.cjs');

const ROOT = path.resolve(__dirname, '..');
const ELECTRON = require(path.join(ROOT, 'electron', 'node_modules', 'electron'));
const NAME = 'remoteacct';
const SHOTS = process.env.R1_SHOTS || '';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const profiles = [];
let passed = 0;
const ok = (value, message) => { assert.ok(value, message); passed += 1; console.log(`ok - ${message}`); };
const same = (a, b, message) => { assert.deepEqual(a, b, message); passed += 1; console.log(`ok - ${message}`); };

async function until(probe, timeoutMs, what) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try { const value = await probe(); if (value) return value; } catch { /* not yet */ }
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(250);
  }
}

class Cdp {
  static async connect(url) {
    const cdp = new Cdp(); cdp.ws = new WebSocket(url); cdp.id = 0; cdp.waiting = new Map();
    cdp.ws.onmessage = ({ data }) => { const msg = JSON.parse(data); cdp.waiting.get(msg.id)?.(msg); cdp.waiting.delete(msg.id); };
    cdp.ws.onclose = () => { for (const resolve of cdp.waiting.values()) resolve({ error: { message: 'closed' } }); cdp.waiting.clear(); };
    await new Promise((resolve, reject) => { cdp.ws.onopen = resolve; cdp.ws.onerror = reject; });
    return cdp;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise(resolve => { this.waiting.set(id, resolve); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async evaluate(expression) {
    const { result, error } = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (error) throw new Error(error.message);
    if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result?.result?.value;
  }
  close() { try { this.ws.close(); } catch { /* gone */ } }
}

function newProfile(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `kairos-remote-${label}-`));
  profiles.push(dir);
  return dir;
}

function launch({ profile, port, debugPort, env = {} }) {
  const args = ['-r', path.join(ROOT, 'scripts', 'electron-no-boxes.cjs'), path.join(ROOT, 'electron'), `--instance=${NAME}`, `--user-data-dir=${profile}`, ...(SHOTS ? [] : ['--background']), `--remote-debugging-port=${debugPort}`];
  const childEnv = { ...process.env, JARVIS_PORT: String(port), ...env };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'JARVIS_INSTANCE', 'JARVIS_DATA_DIR', 'JARVIS_UI_SECRET', 'JARVIS_BACKEND_URL']) delete childEnv[key];
  if (!('KAIROS_FIRST_CHOICE' in env)) delete childEnv.KAIROS_FIRST_CHOICE;
  const child = spawn(ELECTRON, args, { cwd: ROOT, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  child.log = '';
  child.stdout.on('data', d => { child.log += d; });
  child.stderr.on('data', d => { child.log += d; });
  child.exited = new Promise(resolve => child.on('exit', code => resolve(code)));
  return { child, profile, port, debugPort, pages: [] };
}

const health = port => fetch(`http://127.0.0.1:${port}/api/health`).then(r => r.ok).catch(() => false);
const targets = debugPort => fetch(`http://127.0.0.1:${debugPort}/json/list`).then(r => r.json());
async function pageWhere(app, match, what, timeoutMs = 120000) {
  const target = await until(async () => (await targets(app.debugPort)).find(t => t.type === 'page' && match(t.url)), timeoutMs, what);
  const page = await Cdp.connect(target.webSocketDebuggerUrl);
  await page.send('Runtime.enable');
  app.pages.push(page);
  return page;
}
const isShell = url => url.startsWith('file:') && url.includes('shell-accounts.html');
const shellPage = (app, screen, timeoutMs = 60000) => pageWhere(app, isShell, 'the shell page', timeoutMs)
  .then(async page => { await until(() => page.evaluate(`document.body.dataset.screen === ${JSON.stringify(screen)} && document.querySelector('h1') !== null`), timeoutMs, `the ${screen} screen`); return page; });

// The first usable screen: Home, or onboarding on a profile never set up, or the sign-in card.
const LANDED = `(() => {
  if (document.querySelector('.welcome-auth-card')?.getClientRects().length) return 'sign-in';
  if (document.querySelector('.onboarding-card')?.getClientRects().length) return 'onboarding';
  const view = document.querySelector('#view-content');
  return view?.children.length && !view.textContent.includes('Loading...') && document.querySelector('#sidebar .nav-item[data-tab=home]') ? 'home' : '';
})()`;

// Pictures are a by-product: every step has a time limit, and a page that cannot be captured (hidden, or navigating
// away) is named in the log instead of failing or holding up the check.
async function shoot(page, name, { appLook = false } = {}) {
  if (!SHOTS) return;
  const limit = (work, what) => Promise.race([work, sleep(15000).then(() => { throw new Error(`${what} took over 15 s`); })]);
  try {
    for (const [look, scheme, mode] of [['night', 'dark', 'night'], ['light', 'light', 'default']]) {
      if (appLook) await limit(page.evaluate(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)} })).then(() => true)`), 'the look');
      else await limit(page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] }), 'the look');
      await sleep(400);
      const { result, error } = await limit(page.send('Page.captureScreenshot', { format: 'png' }), 'the capture');
      if (!result?.data) throw new Error(error?.message || 'no image');
      fs.writeFileSync(path.join(SHOTS, `${name}-${look}.png`), Buffer.from(result.data, 'base64'));
    }
    if (!appLook) await limit(page.send('Emulation.setEmulatedMedia', { features: [] }), 'the look');
  } catch (error) { console.log(`# no picture of ${name}: ${error.message}`); }
}

async function quit(app) {
  for (const page of app.pages) page.close();
  app.pages = [];
  const version = await fetch(`http://127.0.0.1:${app.debugPort}/json/version`).then(r => r.json()).catch(() => null);
  if (version) {
    const browser = await Cdp.connect(version.webSocketDebuggerUrl);
    browser.send('Browser.close');
    await sleep(500);
    browser.close();
  }
  await until(async () => !(await fetch(`http://127.0.0.1:${app.debugPort}/json/version`).then(() => true).catch(() => false)), 30000, 'the app to quit');
  await until(async () => !(await health(app.port)), 20000, 'its backend to stop').catch(() => {});
}

const store = profile => JSON.parse(fs.readFileSync(path.join(profile, 'remote-accounts.json'), 'utf8'));
const signInFrom = (page, host, extra = {}) => page.evaluate(`window.jarvis.remoteAccounts.signIn(${JSON.stringify({
  address: `127.0.0.1:${host.port}`, username: host.username, password: host.password, ...extra })})`);

async function signedInBesideOwnKairos(host) {
  const profile = newProfile('own');
  const localPort = await fixture.freePort();
  const env = { KAIROS_REMOTE_TEST_CERT: host.fingerprint, KAIROS_FIRST_CHOICE: '1' };
  // A profile with its own Kairos data, as a computer that already hosts has (an earlier launch's folder).
  fs.mkdirSync(path.join(profile, 'data'), { recursive: true });
  fs.writeFileSync(path.join(profile, 'data', 'settings.json'), '{}');
  const app = launch({ profile, port: localPort, debugPort: await fixture.freePort(), env });
  try {
    const main = await pageWhere(app, url => url.startsWith(`http://127.0.0.1:${localPort}`), 'this computer\'s app', 180000);
    ok(['home', 'onboarding'].includes(await until(() => main.evaluate(LANDED), 90000, 'this computer\'s app')),
      'a computer with its own Kairos starts it as before, no question (even with KAIROS_FIRST_CHOICE=1)');
    ok(!(await targets(app.debugPort)).some(t => isShell(t.url)), 'the first launch\'s page never showed');
    same(await main.evaluate('window.jarvis.mode'), 'host', 'this computer\'s window is the host');

    const refused = await signInFrom(main, host);
    same([refused.ok, refused.code], [false, 'not_allowed'], 'the host refuses until the account allows other Kairos desktops');
    ok(/Allow sign-in from other Kairos desktops/.test(refused.reason), `and says where to allow it: ${refused.reason}`);
    const wrong = await signInFrom(main, host, { password: 'not-it' });
    same(wrong.code, 'wrong', 'a wrong password is refused');
    await host.allowDesktops(true);
    const signed = await signInFrom(main, host);
    same([signed.ok, signed.host, signed.username], [true, '127.0.0.1', host.username], 'signed in to the other computer');
    const saved = store(profile);
    same(saved.accounts.map(a => [a.id, a.origin, a.username]), [[signed.id, host.origin, host.username]], 'the store has the account');
    ok(!fs.readFileSync(path.join(profile, 'remote-accounts.json'), 'utf8').includes('kph_'), 'never its token');
    ok(!fs.readFileSync(path.join(profile, 'remote-tokens', `${signed.id}.bin`)).toString('latin1').includes('kph_'), 'the token is kept encrypted by the system keychain');
    let devices = await host.devices();
    const mine = devices.find(d => d.id === saved.accounts[0].deviceId);
    same([mine?.kind, !!mine?.source_mac], ['desktop', false], 'the host lists it as another Kairos desktop, never as a Mac');

    // The switcher in this computer's window shows it, marked with its computer.
    await main.evaluate("import('/static/js/accountSwitcher.js').then(async m => { await m.loadDeviceAccounts(); m.refreshSwitcher(); return true; })");
    same(await main.evaluate(`[...document.querySelectorAll('.acct-switcher-sidebar > button')].map(b => b.dataset.remoteAccount ? 'remote' : b.hasAttribute('data-account-local') ? 'local' : b.classList.contains('acct-add') ? '+' : 'device')`),
      ['local', 'remote', '+'], 'the switcher: this computer, the other computer\'s account, and +');
    await shoot(main, 'switcher-with-remote', { appLook: true });

    same(await main.evaluate(`window.jarvis.remoteAccounts.switchTo(${JSON.stringify(signed.id)})`), { ok: true }, 'one click switches');
    const remote = await pageWhere(app, url => url.startsWith(host.origin), 'the other computer\'s page', 120000);
    ok(['home', 'onboarding'].includes(await until(() => remote.evaluate(LANDED), 90000, 'the other computer\'s app')),
      'the window shows the other computer\'s own app, signed in, not a sign-in page');
    same(await remote.evaluate('[window.jarvis.mode, window.jarvis.hostName, window.jarvis.accountId]'), ['remote', '127.0.0.1', signed.id], 'its bridge says remote, names the host and the account');
    same(await remote.evaluate("fetch('/api/phone/session').then(r => r.json()).then(s => [s.device_id, s.device_kind || s.kind || null])").then(v => v[0]),
      saved.accounts[0].deviceId, 'fetch reaches the host as this computer\'s device (the header the main process adds)');
    same(await remote.evaluate("fetch('/api/auth/status').then(r => r.json()).then(s => s.username)"), host.username, 'as the account');
    same(await remote.evaluate("fetch('/api/phone/session', { headers: { Authorization: 'Bearer kph_' + 'x'.repeat(43) } }).then(r => r.status)"), 200,
      'a page\'s own Authorization is replaced, never sent');
    same(await remote.evaluate(`new Promise(resolve => { const s = new EventSource('/api/chat/live/events'); const t = setTimeout(() => { s.close(); resolve('none'); }, 15000);
      s.onmessage = e => { clearTimeout(t); s.close(); resolve(JSON.parse(e.data).type); }; s.onerror = () => { clearTimeout(t); s.close(); resolve('refused'); }; })`), 'snapshot', 'EventSource reaches the host signed in');
    same(await remote.evaluate("fetch('/api/remote/status').then(r => r.status)"), 403, 'host-only routes stay refused: a desktop has a device\'s rights');
    ok(await health(localPort), 'this computer\'s own backend keeps running underneath');
    ok(await remote.evaluate("import('/static/js/hostCheck.js').then(m => !m.isOnHost())"), 'isOnHost() is false in a remote account');
    await remote.evaluate("location.href = 'https://example.com/'; true").catch(() => {});
    await sleep(1500);
    const pagesNow = await targets(app.debugPort);
    ok(pagesNow.some(t => t.type === 'page' && t.url.startsWith(host.origin)) && !pagesNow.some(t => t.url.startsWith('https://example.com')), 'the window stays on the host\'s origin');
    await remote.evaluate("import('/static/js/accountSwitcher.js').then(async m => { await m.loadDeviceAccounts(); m.refreshSwitcher(); return true; })");
    same(await remote.evaluate(`[...document.querySelectorAll('.acct-switcher-sidebar > button')].map(b => b.dataset.remoteAccount ? 'remote:' + b.getAttribute('aria-pressed') : b.hasAttribute('data-account-local') ? 'local' : '+')`),
      ['local', 'remote:true', '+'], 'in the remote window: This computer to go back, this account open');
    await shoot(remote, 'remote-window', { appLook: true });
    // The host's page is trusted with its own account only.
    same(await remote.evaluate("window.jarvis.remoteAccounts.list().then(l => [l.full, l.accounts.length, Object.keys(l.accounts[0]).sort().join(',')])"),
      [false, 1, 'color,host,id,username'], 'the host\'s page sees only its own account, without an address');
    same(await remote.evaluate("[typeof window.jarvis.remoteAccounts.signIn, typeof window.jarvis.remoteAccounts.setupLocal]"), ['undefined', 'undefined'],
      'and cannot sign in to another computer or set Kairos up here');
    same(await remote.evaluate("window.jarvis.remoteAccounts.switchTo('r_000000000000')").then(a => a.ok), false, 'nor switch to an account it was not shown');
    await remote.evaluate('window.jarvis.remoteAccounts.manage(); true');
    const manage = await shellPage(app, 'accounts', 20000);
    same(await manage.evaluate("[...document.querySelectorAll('.acct > span')].map(n => n.textContent)"),
      ['This computer', `${host.username} on 127.0.0.1 (open here)`], '"+" there opens this computer\'s own accounts screen');
    await shoot(manage, 'accounts-screen');
    await manage.evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === 'Back').click(); true");
    const remoteAgain = await pageWhere(app, url => url.startsWith(host.origin), 'the account again after Back', 60000);
    await until(() => remoteAgain.evaluate(LANDED), 90000, 'the account after Back');
    ok(true, 'Back returns to the account');
    same(await remoteAgain.evaluate("window.jarvis.remoteAccounts.switchTo('local')"), { ok: true }, 'This computer switches back');
    same(store(profile).active, 'local', 'this computer\'s window is in front again');

    // Removed on the host: the account says so, and signs in again.
    const removed = await host.request('DELETE', `/api/phone/devices/${saved.accounts[0].deviceId}`, { cookie: host.cookie, headers: await host.proof() });
    same(removed.status, 204, 'the host removes the device from its list');
    await main.evaluate(`window.jarvis.remoteAccounts.switchTo(${JSON.stringify(signed.id)})`);
    await remoteAgain.send('Page.reload');
    const out = await shellPage(app, 'signed-out', 30000);
    same(await out.evaluate("document.querySelector('h1').textContent"), '127.0.0.1 signed this computer out', 'a removed device says so plainly');
    same(await out.evaluate("[...document.querySelectorAll('button')].map(b => b.textContent)"), ['Sign In Again', 'Remove from This Computer', 'Switch to This Computer'],
      'with Sign In Again, Remove and This Computer');
    await shoot(out, 'signed-out');
    await out.evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === 'Sign In Again').click(); true");
    await until(() => out.evaluate("document.body.dataset.screen === 'sign-in' && document.querySelector('input[name=username]').value !== ''"), 10000, 'the sign-in, filled in');
    await out.evaluate(`(() => { document.querySelector('input[name=password]').value = ${JSON.stringify(host.password)}; document.querySelector('form').requestSubmit(); return true; })()`);
    const back = await pageWhere(app, url => url.startsWith(host.origin), 'the other computer\'s page again', 60000);
    ok(['home', 'onboarding'].includes(await until(() => back.evaluate(LANDED), 90000, 'the account again')), 'Sign In Again opens it again');
    const again = store(profile).accounts[0];
    same([again.id, again.deviceId !== saved.accounts[0].deviceId], [signed.id, true], 'the same account here, with a new device on the host');

    // Sign out from the account's own window: removed here, and on the host with its own token. The window closes
    // before the answer could come back, so the result is read from the store and the host.
    await back.evaluate(`window.jarvis.remoteAccounts.signOut(${JSON.stringify(signed.id)}); true`).catch(() => {});
    await until(() => store(profile).accounts.length === 0, 30000, 'the account to be signed out');
    same(store(profile).active, 'local', 'sign out from its own window goes back to this computer');
    ok((await targets(app.debugPort)).some(t => t.type === 'page' && t.url.startsWith(`http://127.0.0.1:${localPort}`))
      && !(await targets(app.debugPort)).some(t => t.url.startsWith(host.origin)), 'and its window is gone');
    devices = await host.devices();
    ok(!devices.some(d => d.id === again.deviceId), 'the host no longer lists it');
    same(store(profile).accounts, [], 'it is gone from this computer');
    ok(!fs.existsSync(path.join(profile, 'remote-tokens', `${signed.id}.bin`)), 'and so is its token');
    ok(await health(localPort), 'this computer\'s Kairos was untouched');
    await quit(app);
  } catch (error) { console.log(app.child.log.slice(-3000)); throw error; }
}

async function newComputerSignsInOnly(host) {
  const profile = newProfile('new');
  const localPort = await fixture.freePort();
  const env = { KAIROS_REMOTE_TEST_CERT: host.fingerprint, KAIROS_FIRST_CHOICE: '1' };
  let app = launch({ profile, port: localPort, debugPort: await fixture.freePort(), env });
  try {
    let page = await shellPage(app, 'choose');
    ok(!(await health(localPort)), 'nothing starts before the question: no backend yet');
    same(await page.evaluate("[...document.querySelectorAll('[data-choice] strong')].map(n => n.textContent)"),
      ['Set up Kairos on this computer', 'Sign in to another Kairos'], 'a new computer is asked: set up here, or sign in to another');
    await shoot(page, 'first-launch');
    await page.evaluate("document.querySelector('[data-choice=remote]').click(); true");
    await until(() => page.evaluate("document.body.dataset.screen === 'sign-in'"), 10000, 'the sign-in');
    await page.evaluate(`(() => { const set = (n, v) => { const f = document.querySelector('input[name=' + n + ']'); f.value = v; f.dispatchEvent(new Event('input', { bubbles: true })); };
      set('address', 'not an address'); set('username', 'x'); set('password', 'y'); document.querySelector('form').requestSubmit(); return true; })()`);
    await until(() => page.evaluate("/Type the other computer's address/.test(document.getElementById('error').textContent)"), 10000, 'a bad address refused in words');
    ok(true, 'a bad address is refused in plain words');
    await page.evaluate(`(() => { const set = (n, v) => { const f = document.querySelector('input[name=' + n + ']'); f.value = v; f.dispatchEvent(new Event('input', { bubbles: true })); };
      set('address', ${JSON.stringify(`127.0.0.1:${host.port}`)}); set('username', ${JSON.stringify(host.username)}); set('password', ${JSON.stringify(host.password)});
      return true; })()`);
    same(await page.evaluate("document.getElementById('error').textContent"), '', 'correcting the address clears its error at once');
    await shoot(page, 'first-launch-sign-in');   // filled in; signing in closes this window
    await page.evaluate("document.querySelector('form').requestSubmit(); true");
    const remote = await pageWhere(app, url => url.startsWith(host.origin), 'the other computer\'s page', 120000);
    ok(['home', 'onboarding'].includes(await until(() => remote.evaluate(LANDED), 90000, 'the other computer\'s app')), 'the account opens');
    same(store(profile).localOff, true, 'the choice is kept: nothing set up here');
    await sleep(3000);
    ok(!(await health(localPort)), 'no backend starts on this computer');
    ok(!(await targets(app.debugPort)).some(t => t.url.startsWith(`http://127.0.0.1:${localPort}`)), 'and no window of its own');
    await quit(app);

    app = launch({ profile, port: localPort, debugPort: await fixture.freePort(), env });
    const next = await pageWhere(app, url => url.startsWith(host.origin), 'the account on the next launch', 120000);
    ok(['home', 'onboarding'].includes(await until(() => next.evaluate(LANDED), 90000, 'the account')), 'the next launch opens the account straight away');
    ok(!(await targets(app.debugPort)).some(t => isShell(t.url) && t.url.includes('choose')), 'no question again');
    await sleep(2000);
    ok(!(await health(localPort)), 'still no backend here');
    await next.evaluate("import('/static/js/accountSwitcher.js').then(async m => { await m.loadDeviceAccounts(); m.refreshSwitcher(); return true; })");
    same(await next.evaluate(`[...document.querySelectorAll('.acct-switcher-sidebar > button')].map(b => b.dataset.remoteAccount ? 'remote' : b.hasAttribute('data-account-local') ? 'local' : '+')`),
      ['remote', '+'], 'the switcher has no This Computer yet');
    same(await next.evaluate("window.jarvis.remoteAccounts.list().then(l => l.localOn)"), false, 'the host\'s page knows Kairos is not set up here');
    // The host's page cannot set Kairos up here itself: its "+" opens this computer's own accounts screen, which can.
    await next.evaluate('window.jarvis.remoteAccounts.manage(); true');
    const accountsScreen = await shellPage(app, 'accounts', 20000);
    const setUp = "[...document.querySelectorAll('button')].find(b => b.textContent === 'Set Up Kairos on This Computer')";
    ok(await accountsScreen.evaluate(`!!${setUp}`), '"+" opens the accounts screen, which offers Set Up Kairos on This Computer');
    await accountsScreen.evaluate(`${setUp}.click(); true`);
    await pageWhere(app, url => url.startsWith(`http://127.0.0.1:${localPort}`), 'this computer\'s own app', 180000);
    await until(() => health(localPort), 120000, 'this computer\'s backend');
    ok(true, 'Set up Kairos on this computer starts its own backend and window');
    same(store(profile).localOff, false, 'and remembers it');
    await quit(app);
  } catch (error) { console.log(app.child.log.slice(-3000)); throw error; }
}

async function hostGoesAway(host) {
  const profile = newProfile('away');
  const localPort = await fixture.freePort();
  const env = { KAIROS_REMOTE_TEST_CERT: host.fingerprint };
  const app = launch({ profile, port: localPort, debugPort: await fixture.freePort(), env });
  try {
    const main = await pageWhere(app, url => url.startsWith(`http://127.0.0.1:${localPort}`), 'this computer\'s app', 180000);
    await until(() => main.evaluate(LANDED), 90000, 'this computer\'s app');
    const signed = await signInFrom(main, host);
    same(signed.ok, true, 'signed in');
    await main.evaluate(`window.jarvis.remoteAccounts.switchTo(${JSON.stringify(signed.id)})`);
    const remote = await pageWhere(app, url => url.startsWith(host.origin), 'the other computer\'s page', 120000);
    await until(() => remote.evaluate(LANDED), 90000, 'the account');
    fixture.stop(host);
    await remote.send('Page.reload');
    const gone = await shellPage(app, 'unreachable', 45000);
    same(await gone.evaluate("document.querySelector('h1').textContent"), "Can't reach 127.0.0.1", 'Can\'t reach <host> when it stops answering');
    same(await gone.evaluate("[...document.querySelectorAll('button')].map(b => b.textContent)"), ['Try Again', 'Switch to This Computer'], 'with Try Again and This Computer');
    await shoot(gone, 'cant-reach');
    await gone.evaluate("document.querySelector('button.primary').click(); true");
    await sleep(2500);
    await shellPage(app, 'unreachable', 30000);
    ok(true, 'Try Again with the host still away stays on Can\'t reach');
    await gone.evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === 'Switch to This Computer').click(); true");
    same(await until(() => store(profile).active === 'local' && 'local', 10000, 'back'), 'local', 'This Computer works from there');
    await quit(app);
  } catch (error) { console.log(app.child.log.slice(-3000)); throw error; }
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  let failed = false;
  let host = null;
  try {
    host = await fixture.start();
    await signedInBesideOwnKairos(host);
    await newComputerSignsInOnly(host);
    await hostGoesAway(host);
    host = null;
  } catch (error) {
    failed = true;
    console.error(`FAIL: ${error.stack || error.message}`);
  } finally {
    if (host) fixture.stop(host);
    if (process.platform === 'win32') {
      for (const profile of profiles) {
        spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${profile.replace(/'/g, "''")}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`]);
      }
    }
    await sleep(1000);
    for (const profile of profiles) { try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* still in use: the temp folder is cleaned later */ } }
  }
  if (SHOTS) console.log(`pictures: ${SHOTS}`);
  console.log(failed ? `FAILED after ${passed} checks` : `PASS: ${passed} checks`);
  process.exit(failed ? 1 : 0);
})();
