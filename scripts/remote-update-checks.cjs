// The "Restart to update" card (static/js/remoteUpdate.js) with the app's own styles and a faked backend: hidden with no
// update, the confirm names the version, nothing is asked before it, a refusal says which work is going, and after the
// restart it names the running version. Nothing is downloaded, installed or restarted.
//
//   node_modules\electron\dist\electron.exe scripts/remote-update-checks.cjs     (takes one Electron test slot)
const { app, BrowserWindow } = require('electron');
require('./electron-exit.cjs');   // an uncaught error fails the run instead of opening an error box
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const slots = require('./electron-slots.cjs');

const root = path.resolve(__dirname, '..');
const shots = process.env.UPDATE_SHOTS || path.join(root, 'data', 'ui-review', 'remote-update');
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.json': 'application/json', '.jpg': 'image/jpeg' };
const sheets = fs.readFileSync(path.join(root, 'static/index.html'), 'utf8').match(/<link rel="stylesheet" href="\/static\/[^"]+">/g).join('');

const page = `<!doctype html><html class="kairos-redesign"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${sheets}
<style>html,body{margin:0;min-height:100%}body{padding:16px;background:var(--bg);color:var(--text);overflow:auto}</style>
<body><main id="host" style="max-width:640px"></main>
<script type="module">
  window.server = { state: { enabled: true, current: '2.4.0', ready: null }, posts: [], refuse: null };
  const real = window.fetch, json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (input, init) => {
    const url = new URL(String(input?.url || input), location.origin);
    if (url.pathname === '/api/update/status') return server.down ? Promise.reject(new TypeError('closed')) : json(server.state);
    if (url.pathname === '/api/auth/status') return json({ auth_enabled: true, username: 'demo', totp_enabled: !!server.totp });
    if (url.pathname === '/api/auth/reauth') { const b = JSON.parse(init.body); server.asked = b; return b.password === 'right' ? json({ proof: 'proof-1' }) : json({ detail: 'Check your password.' }, 403); }
    if (url.pathname === '/api/update/restart') { server.proof = new Headers(init.headers).get('X-Kairos-Reauth'); server.posts.push(JSON.parse(init.body)); return server.refuse ? json({ detail: server.refuse }, 409) : json({ ok: true }); }
    return real(input, init);
  };
  const look = await import('/static/js/appearance.js');
  window.setLook = mode => look.updateAppearance({ mode });
  const M = await import('/static/js/remoteUpdate.js');
  window.mount = (extra = {}) => M.mountRemoteUpdate(document.getElementById('host'), { every: 100, reload: () => { window.reloaded = true; }, ...extra });
  window.ready = true;
</script>`;

const server = http.createServer((request, response) => {
  const route = decodeURIComponent(new URL(request.url, 'http://x').pathname);
  if (route === '/') return response.writeHead(200, { 'Content-Type': 'text/html' }).end(page);
  const file = path.join(root, path.normalize(route));
  if (!file.startsWith(path.join(root, 'static') + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return response.writeHead(404).end();
  response.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(fs.readFileSync(file));
});

app.setPath('userData', fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'kairos-remote-update-')));
app.commandLine.appendSwitch('no-proxy-server');
const delay = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  slots.takeSlots({ suite: 'remote-update-checks' });
  try {
    fs.mkdirSync(shots, { recursive: true });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const win = new BrowserWindow({ width: 900, height: 700, show: true, opacity: 0, x: 40, y: 40, focusable: false, webPreferences: { backgroundThrottling: false } });
    win.webContents.debugger.attach('1.3');
    const view = width => win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height: 700, deviceScaleFactor: 1, mobile: false });
    // A new profile's network service can restart under the first load: try again.
    for (let i = 0; ; i++) try { await win.loadURL(`http://127.0.0.1:${server.address().port}/`); break; } catch (error) { if (i === 2) throw error; await delay(1000); }
    const js = code => win.webContents.executeJavaScript(code);
    const until = async (code, label) => { for (let i = 0; i < 100; i++) { if (await js(code)) return; await delay(100); } assert.fail(label); };
    const shot = async name => { await delay(300); const s = await win.webContents.debugger.sendCommand('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(s.data, 'base64')); };
    const line = () => js("document.querySelector('.ru-line')?.textContent || ''");
    await until('!!window.ready', 'loaded');

    await js('mount()');
    assert.equal(await js("document.querySelector('.ru-card')"), null, 'no update, no card');

    const title = () => js("document.querySelector('.ru-title')?.textContent || ''");
    const note = () => js("document.querySelector('.ru-note')?.textContent || ''");
    const under = () => js("document.querySelector('.ru-card > .ds-msg, .ru-busy')?.textContent || ''");
    const gold = "document.querySelector('.ru-card .ds-btn')";
    const base = "server.state = { enabled: true, current: '2.4.0', ready: '2.5.0', busy: [] }; server.posts = []; server.down = false; server.refuse = null;";
    const confirm = async () => {
      await until("!document.querySelector('.confirm-panel')", 'the last confirm closed');
      await js(`${gold}.click()`);
      await until("!!document.querySelector('.confirm-panel')", 'the confirm opens');
      await js("document.querySelector('.confirm-panel input[type=password]').value = 'right'");
      await js("[...document.querySelectorAll('.confirm-panel button')].find(b => b.textContent === 'Restart to update').click()");
    };

    for (const [theme, look] of [['default', 'parchment'], ['night', 'night']]) {
      for (const width of [390, 900]) {
        await view(width);
        await js(`setLook('${theme}'); ${base} mount()`);
        assert.equal(await title(), 'Kairos 2.5.0 is ready');
        assert.equal(await note(), 'Downloaded on the computer Kairos runs on. It is running 2.4.0.');
        await shot(`card-${look}-${width}`);
        const size = await js(`(() => { const b = ${gold}.getBoundingClientRect(), c = document.querySelector('.ru-card').getBoundingClientRect(); return { height: b.height, full: b.width >= c.width - 34, fits: b.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth }; })()`);
        assert.deepEqual(size, { height: width < 640 ? 44 : 30, full: width < 640, fits: true }, `${look} ${width}: the drawn button`);
        await js(`${gold}.click()`);
        await until("!!document.querySelector('.confirm-panel')", 'the confirm opens');
        await delay(500);
        assert.match(await js("document.querySelector('.confirm-panel').textContent"), /Restart into 2\.5\.0\?/, 'the confirm names the version');
        assert.equal(await js('server.posts.length'), 0, 'nothing asked before the confirm');
        const box = await js("(() => { const r = document.querySelector('.confirm-panel').getBoundingClientRect(); return { left: Math.round(r.left), bottom: Math.round(innerHeight - r.bottom), width: Math.round(r.width) }; })()");
        assert.deepEqual(box, width < 640 ? { left: 8, bottom: 8, width: width - 16 } : { left: (width - 440) / 2, bottom: box.bottom, width: 440 }, `${look} ${width}: where the question sits`);
        await shot(`confirm-${look}-${width}`);
        // A wrong password stays in the box and restarts nothing; the box fits with the reason in it.
        await js("document.querySelector('.confirm-panel input[type=password]').value = 'wrong'; [...document.querySelectorAll('.confirm-panel button')].find(b => b.textContent === 'Restart to update').click()");
        await until("document.querySelector('.confirm-panel .set-error')?.textContent === 'Check your password.'", 'a wrong password says so');
        assert.equal(await js('server.posts.length'), 0, 'a wrong password restarts nothing');
        assert.ok(await js("(() => { const r = document.querySelector('.confirm-panel').getBoundingClientRect(), i = document.querySelector('.confirm-panel input[type=password]').getBoundingClientRect(); const l = document.querySelector('.confirm-panel .ds-ask span').getBoundingClientRect(); return i.width > r.width - 60 && l.height < 30 && l.bottom <= i.top && i.left >= r.left && i.right <= r.right && r.right <= innerWidth; })()"), 'the password field fits the box');
        await shot(`wrong-${look}-${width}`);
        await js("[...document.querySelectorAll('.confirm-panel button')].find(b => b.textContent === 'Cancel').click()");
        assert.equal(await js('server.posts.length'), 0, 'Cancel asks nothing');
        await until("!document.querySelector('.confirm-panel')", 'closed');

        // Refused: the card stays, and each kind of work has its line.
        await js("server.state.busy = ['1 chat reply is being written', '2 tasks are running', '1 video is rendering', '1 call is on']; server.refuse = 'Not restarting yet: work. Try again when that is done.'");
        await confirm();
        await until("!!document.querySelector('.ru-busy')", 'the reasons are listed');
        assert.equal(await title(), 'Kairos 2.5.0 is ready', 'the line stays');
        assert.equal(await js("document.querySelectorAll('.ru-busy li').length"), 4);
        assert.match(await under(), /Try again when these are done\./);
        await shot(`refused-${look}-${width}`);
      }
      // One line of work reads "that is".
      await js(`${base} mount()`);
      await js("server.state.busy = ['1 call is on']; server.refuse = 'Not restarting yet: 1 call is on. Try again when that is done.'");
      await confirm();
      await until("!!document.querySelector('.ru-busy')", 'one reason');
      assert.match(await under(), /Try again when that is done\./);

      // A newer download arrived: the message stays, and the card and the next press name the new version.
      await js(`${base} mount()`);
      await js("server.state.ready = '2.5.1'; server.refuse = 'The downloaded update is now 2.5.1. Look again before restarting.'");
      await confirm();
      await until("document.querySelector('.ru-title').textContent === 'Kairos 2.5.1 is ready'", 'the card names the newer download');
      assert.equal(await under(), 'The downloaded update is now 2.5.1. Look again before restarting.');
      await shot(`moved-${look}-900`);
      await js('server.refuse = null');
      await confirm();
      await until("document.querySelector('.ru-title').textContent === 'Restarting into 2.5.1'", 'restarting the newer one');
      assert.equal(await js('server.posts.at(-1).version'), '2.5.1', 'asks for the version on screen');
      assert.equal(await js('server.proof'), 'proof-1', 'the restart carries the password proof');

      // The download is gone.
      await js(`${base} mount()`);
      await js("server.refuse = 'No update is downloaded on that computer.'; delete server.state.ready");
      await confirm();
      await until("!!document.querySelector('.ru-card > .ds-msg')", 'says it is gone');
      assert.equal(await under(), 'No update is downloaded on that computer.');
      await shot(`gone-${look}-900`);

      // Restarting, back, and reload.
      await js(`window.reloaded = false; ${base} mount()`);
      await confirm();
      await until("document.querySelector('.ru-title').textContent === 'Restarting into 2.5.0'", 'restarting');
      assert.equal(await note(), 'This page will say when Kairos is back.');
      assert.equal(await js(`${gold}`), null, 'nothing to press while it restarts');
      await shot(`restarting-${look}-900`);
      await js('server.down = true'); await delay(400);
      assert.match(await title(), /Restarting/, 'Kairos being closed is the restart, not a failure');
      await js("server.down = false; server.state = { enabled: true, current: '2.5.0', ready: null }");
      await until("document.querySelector('.ru-title').textContent === 'Kairos 2.5.0 is running'", 'names the new version');
      assert.equal(await note(), 'Reload to use the new version here.');
      await shot(`running-${look}-900`);
      await js(`${gold}.click()`);
      assert.ok(await js('window.reloaded'), 'Reload this page reloads');

      // Not back in time: "Check again" looks, and never asks for another restart.
      await js(`${base} server.state.requested = '2.5.0'; mount({ giveUp: 300 })`);
      await until("document.querySelector('.ru-title').textContent === 'Kairos has not come back yet'", 'gives up');
      assert.equal(await note(), 'The new version is not answering. Check the computer it runs on.');
      assert.ok(await js("document.querySelector('.ru-card').classList.contains('is-bad')"));
      await shot(`notback-${look}-900`);
      await view(390); await shot(`notback-${look}-390`); await view(900);
      await js(`${gold}.click()`); await delay(400);
      assert.equal(await title(), 'Kairos has not come back yet', 'still not there');
      await js("server.state = { enabled: true, current: '2.5.0', ready: null }");
      await js(`${gold}.click()`);
      await until("document.querySelector('.ru-title').textContent === 'Kairos 2.5.0 is running'", 'found it');
      assert.equal(await js('server.posts.length'), 0, 'no restart was asked');
    }
    console.log('PASS: restart to update states, both themes at 390 and 900 px.');
  } finally { server.close(); slots.releaseSlots(); }
  app.exit(0);
}).catch(error => { slots.releaseSlots(); console.error(error); app.exit(1); });
