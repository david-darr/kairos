// The notch when another account signs in, in the real desktop app: the actual electron/main.js, its own backend with
// accounts on, a throwaway profile (never the installed app or the dev copy). Ana's notch is open, being typed in, when
// the window switches to Ben: the notch starts again as Ben's, closed, the keyboard given back, with nothing of Ana's.
// Run by electron-main-checks.cjs (which starts the app), alone with:
//   node scripts/run-electron-test.cjs electron-main-checks --notch-only
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PASS = { ana: 'ana-password-1', ben: 'ben-password-2' };
const CHAT = { ana: 'Ana plans the garden', ben: 'Ben books the ferry' };
const TYPED = 'words Ana has not sent';
const text = value => JSON.stringify(value);

async function run({ launch, connect, until, health, freePort, quit, output }) {
  const ctx = { port: await freePort(), debugPort: await freePort() };
  const base = `http://127.0.0.1:${ctx.port}`;
  const targets = () => fetch(`http://127.0.0.1:${ctx.debugPort}/json`).then(r => r.json());
  const isNotch = target => target.type === 'page' && target.url === `${base}/usage-overlay`;
  const call = async (route, { body, cookie, method } = {}) => {
    const response = await fetch(base + route, { method: method || 'POST',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body || {}) });
    assert.ok(response.ok, `${route}: ${response.status}`);
    return (response.headers.getSetCookie?.() || []).find(c => c.startsWith('jarvis_session='))?.split(';')[0] || cookie;
  };
  fs.mkdirSync(output, { recursive: true });
  let notch = null;
  try {
    ctx.app = launch({ port: ctx.port, debugPort: ctx.debugPort, env: { AUTH_ENABLED: 'true' } });
    await until(() => health(ctx.port), 120000, 'the backend with accounts on');
    const ana = await call('/api/auth/setup', { body: { username: 'ana', password: PASS.ana } });
    await call('/api/settings/onboarding-complete', { cookie: ana });
    await call('/api/auth/users', { body: { username: 'ben', password: PASS.ben }, cookie: ana });
    const ben = await call('/api/auth/login', { body: { username: 'ben', password: PASS.ben } });
    await call('/api/auth/onboarding-complete', { cookie: ben });
    await call('/api/sessions', { body: { title: CHAT.ana }, cookie: ana });
    await call('/api/sessions', { body: { title: CHAT.ben }, cookie: ben });

    const page = await until(async () => (await targets()).find(t => t.type === 'page' && t.url.startsWith(base) && !isNotch(t)), 120000, 'the main window');
    ctx.page = await connect(page.webSocketDebuggerUrl);
    const app = ctx.page;
    const signIn = async name => {
      await until(() => app.evaluate("!!document.querySelector('.welcome-auth-card input[autocomplete=current-password]')"), 30000, 'the sign-in card');
      await app.evaluate(`(() => { const card = document.querySelector('.welcome-auth-card');
        card.querySelector('input[autocomplete=username]').value = ${text(name)};
        card.querySelector('input[autocomplete=current-password]').value = ${text(PASS[name])};
        [...card.querySelectorAll('button')].find(b => b.textContent === 'Log In').click(); return true; })()`);
      await openAs(name);
    };
    const openAs = name => until(() => app.evaluate(`!!document.querySelector('.acct-switcher .acct-chip[aria-pressed=true][data-account=${text(name)}]')`), 30000, `the window open as ${name}`);
    const switchTo = async name => {
      await app.evaluate(`(document.querySelector('.acct-switcher .acct-chip[data-account=${text(name)}]').click(), true)`);
      await openAs(name);
    };
    await signIn('ana');
    await app.evaluate("(document.querySelector('.acct-switcher .acct-add').click(), true)");
    // In the desktop app "+" first asks where the account is.
    await until(() => app.evaluate("(() => { const here = [...document.querySelectorAll('.acct-add-choices button')].find(b => b.textContent === 'Add an account on this computer'); here?.click(); return !!here; })()"), 10000, 'the choice of an account on this computer');
    await until(() => app.evaluate("(document.querySelector('.welcome-auth-card h2')?.textContent || '').includes('Add another account')"), 20000, 'Add another account');
    await signIn('ben');
    await switchTo('ana');

    // The notch, turned on as Appearance does, and opened to write a message.
    await app.evaluate('window.jarvis.usageOverlay.setVisible(true).then(() => true)');
    notch = await connect((await until(async () => (await targets()).find(isNotch), 30000, 'the notch')).webSocketDebuggerUrl);
    const shows = () => notch.evaluate("document.getElementById('root')?.textContent || ''");
    const greets = name => until(async () => { const seen = await shows(); return new RegExp(`Good \\w+, ${name}`).test(seen) && seen.includes(CHAT[name]); }, 30000, `the notch's greeting and last chat of ${name}`);
    const isOpen = () => notch.evaluate("document.getElementById('notch-shell').classList.contains('expanded')");
    const write = async words => {
      await notch.evaluate("(document.getElementById('notch-kip').dispatchEvent(new MouseEvent('click', { bubbles: true })), true)");
      await until(() => notch.evaluate("!!document.querySelector('#notch-shell textarea')"), 10000, 'the notch open for a message');
      if (words) await notch.evaluate(`(() => { const box = document.querySelector('#notch-shell textarea'); box.value = ${text(words)}; box.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    };
    const picture = async name => {   // once it has its size: the notch grows into each state
      await until(() => notch.evaluate("!document.getAnimations().some(a => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity)"), 5000, 'the notch to settle').catch(() => {});
      const shot = await notch.send('Page.captureScreenshot', { format: 'png' });
      if (shot.result?.data) fs.writeFileSync(path.join(output, `${name}.png`), Buffer.from(shot.result.data, 'base64'));
    };
    const unlike = async (name, when) => {
      const seen = await notch.evaluate("document.documentElement.outerHTML + [...document.querySelectorAll('input,textarea')].map(n => n.value).join(' ')");
      const other = name === 'ana' ? 'ben' : 'ana';
      assert.ok(!seen.includes(CHAT[other]) && !new RegExp(`Good \\w+, ${other}`).test(seen), `${when}: nothing of ${other}'s in the notch`);
      if (other === 'ana') assert.ok(!seen.includes(TYPED), `${when}: not the words ana was writing`);
    };
    await greets('ana'); await unlike('ana', 'as ana');
    await write(TYPED);
    assert.equal(await isOpen(), true);
    await notch.evaluate('(window.checkMark = 1, true)');
    await picture('notch-ana-writing');

    // The switch, with the notch open.
    await switchTo('ben');
    await until(() => notch.evaluate("!window.checkMark && !!document.getElementById('notch-shell')"), 15000, 'the notch to start again');
    await greets('ben'); await unlike('ben', 'after the switch');
    assert.equal(await isOpen(), false, 'closed again');
    assert.equal(await notch.evaluate("!!document.querySelector('#notch-shell textarea') || document.hasFocus()"), false, 'the keyboard is given back');
    console.log("PASS: switching account with the notch open starts it again as the other account's, closed, the keyboard given back");
    await notch.evaluate("(document.getElementById('notch-shell').click(), true)");   // its first view: the greeting, the last chat
    await picture('notch-ben-open');
    await write('');
    await unlike('ben', 'opened by ben'); await picture('notch-ben-writing');
    console.log('PASS: opened again, the notch is the new account\'s alone');

    // Nobody signed in: the notch keeps nothing of either.
    await app.evaluate("fetch('/api/auth/logout-all', { method: 'POST', headers: { 'X-Kairos-Switch': '1' } }).then(r => r.ok)");
    await until(async () => { const seen = await shows(); return seen && ![...Object.values(CHAT), ', ana', ', ben'].some(word => seen.includes(word)); }, 30000, 'the notch without either account');
    await picture('notch-signed-out');
    console.log('PASS: signing out leaves nothing of either account in the notch');
    notch.close(); notch = null;
    const stopped = await quit(ctx);
    assert.equal(stopped.backendDown, true, 'quitting stops the backend');
  } catch (error) {
    if (ctx.app?.log) error.stack += '\n--- app output (last 2000 chars) ---\n' + ctx.app.log.slice(-2000);
    throw error;
  } finally { notch?.close(); }
  return ctx;
}
module.exports = { run };
