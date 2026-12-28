// The built website demo (docs/demo), opened as the website serves it: Kip, every bot, the Bots pages, every sidebar row and
// All tabs. Fails on an error message, "Not available in the demo", a script error or a bot without its conversation.
//
//   node_modules\electron\dist\electron.exe scripts/site-demo-checks.cjs     (takes one Electron test slot)
//
// The visits do not depend on each other, so several windows share them: each has its own storage and starts from a fresh load.
// SITE_DEMO_ONLY=<pattern> opens only the visits whose name matches, while working on one page.
// Pictures go to SITE_DEMO_SHOTS (default data/ui-review/site-demo). Run scripts/build_site_demo.py first.
const { app, BrowserWindow } = require('electron');
require('./electron-exit.cjs');   // an uncaught error fails the run instead of opening an error box
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const slots = require('./electron-slots.cjs');

const root = path.resolve(__dirname, '..');
const shots = process.env.SITE_DEMO_SHOTS || path.join(root, 'data', 'ui-review', 'site-demo');
const ERRORS = /not available|does not exist|is gone or|could not|couldn.t|went wrong|not found|\bfailed\b|unable to|something broke/i;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json', '.wasm': 'application/wasm' };
// "ResizeObserver loop" names nobody: this says which watched elements had changed again, and where each watcher was made.
function watchSizes() {
  const Real = window.ResizeObserver, seen = new Set();
  let heard = -1e9;   // when any watcher last ran
  const box = n => `${Math.round(n.clientWidth)}x${Math.round(n.clientHeight)}`;
  window.ResizeObserver = class extends Real {
    constructor(callback) {
      super((entries, self) => { heard = performance.now(); for (const e of entries) this.sizes?.set(e.target, box(e.target)); callback(entries, self); });
      this.sizes = new Map(); this.made = (new Error().stack.split('\n')[2] || '').trim().replace(/^.*static\/js\//, ''); seen.add(this);
    }
    observe(node, options) { super.observe(node, options); if (!this.sizes.has(node)) this.sizes.set(node, 'new'); }
    unobserve(node) { super.unobserve(node); this.sizes.delete(node); }
    disconnect() { super.disconnect(); this.sizes.clear(); seen.delete(this); }
  };
  window.addEventListener('error', event => {
    if (!/ResizeObserver/.test(event.message || '')) return;
    // Not a loop (2026-12-22): a loop is a watcher changing a size while watchers run. When the page changes width as the browser
    // takes its picture for the tab fade (a docked list closing), it holds the watchers back a frame and says the same words,
    // with no watcher having run. Only that: a fade is on, and none ran in the last 100 ms.
    if (document.documentElement.classList.contains('tab-fade') && performance.now() - heard > 100) { event.preventDefault(); return; }
    const late = []; for (const o of seen) for (const [n, was] of o.sizes) if (n.isConnected && box(n) !== was) late.push(`${o.made} ${n.id ? '#' + n.id : '.' + String(n.className?.baseVal ?? n.className).split(' ')[0]} ${was} -> ${box(n)}`);
    console.error('size watchers behind: ' + (late.join(' ; ') || 'none'));
  });
}
// Served at /demo/, as the website does: from another folder the app could take the folder's name for a page.
const server = http.createServer((request, response) => {
  const route = decodeURIComponent(new URL(request.url, 'http://x').pathname);
  const file = path.join(root, 'docs', path.normalize(route), route.endsWith('/') ? 'index.html' : '');
  if (!route.startsWith('/demo/') || !file.startsWith(path.join(root, 'docs', 'demo') + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    if (!/service-worker|sw\.js|favicon/.test(route)) missing.add(route);
    return response.writeHead(404).end();
  }
  const body = fs.readFileSync(file);
  response.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' })
    .end(route === '/demo/' ? body.toString('utf8').replace('<head>', `<head><script>(${watchSizes})()</script>`) : body);
});
const WINDOWS = Math.max(2, Math.min(6, Math.floor(os.cpus().length / 3)));
const missing = new Set();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-site-demo-')));
app.commandLine.appendSwitch('no-proxy-server');

async function run() {
  const problems = [], refused = new Set(), outside = [], windows = [];
  try {
    slots.takeSlots({ suite: 'site-demo-checks' });
    fs.mkdirSync(shots, { recursive: true });
    await app.whenReady();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}/`;
    const open = async () => {
    const win = new BrowserWindow({ width: 1440, height: 940, show: false, webPreferences: { backgroundThrottling: false, partition: `site-demo-${windows.length}` } });
    windows.push(win);
    // Nothing in the demo may reach the network.
    win.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (details, done) => { const own = details.url.startsWith(base); if (!own) outside.push(details.url); done({ cancel: !own }); });
    let where = 'start';
    const popups = [];
    win.webContents.setWindowOpenHandler(({ url }) => { popups.push(url); return { action: 'deny' }; });
    win.webContents.on('console-message', event => {
      if (event.level === 'error') problems.push(`${where}: script error: ${event.message.slice(0, 400)}`);
    });
    const js = code => win.webContents.executeJavaScript(code, true);
    const until = async (code, what, ms = 12000) => {
      for (const end = Date.now() + ms; Date.now() < end; await delay(120)) if (await js(code).catch(() => false)) return;
      throw new Error(`${where}: timed out waiting for ${what}`);
    };
    // A hidden window draws only when it is pictured: the first pictures carry its fades to their end.
    const settle = async () => { for (let i = 0; i < 8; i++) { await win.webContents.capturePage(); await delay(60); } };
    const capture = async name => { await settle(); fs.writeFileSync(path.join(shots, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
    const look = async (name, picture = true) => {
      where = name;
      await delay(1300);
      const found = await js(`(() => {
        const text = [...document.querySelectorAll('#content, .toast, [role=dialog], [role=alert], .side-panel, #sidebar')]
          .filter(n => n.getClientRects().length).map(n => n.innerText).join('\\n');
        return { lines: text.split('\\n').filter(line => ${ERRORS}.test(line)).slice(0, 5), refused: window.__refused.splice(0) };
      })()`);
      found.lines.forEach(line => problems.push(`${name}: ${line.trim().slice(0, 160)}`));
      found.refused.forEach(line => refused.add(`${name}: ${line}`));
      if (picture) await capture(name);
    };
    // A visible control by its text or label, inside `scope`.
    const press = (label, scope = 'body') => js(`(() => {
      const want = ${JSON.stringify(label)};
      const node = [...document.querySelectorAll(${JSON.stringify(scope)} + ' button, ' + ${JSON.stringify(scope)} + ' [role=menuitem], ' + ${JSON.stringify(scope)} + ' [role=tab]')]
        .filter(n => n.getClientRects().length).find(n => (n.getAttribute('aria-label') || '') === want || n.textContent.trim() === want || n.textContent.trim().startsWith(want));
      node?.click(); return !!node; })()`);
    const escape = async () => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' }); await delay(350); };
    const load = async () => {
      await win.webContents.session.clearStorageData();   // a first visit each time: Forge would otherwise keep its own sidebar
      await win.loadURL(base + 'demo/');
      await js(`window.__refused = []; const real = window.fetch; window.fetch = async (input, init) => { const answer = await real(input, init);
        if (answer.status >= 400) window.__refused.push((init?.method || 'GET') + ' ' + String(input?.url || input).slice(0, 100) + ' ' + answer.status); return answer; }; true`);
      await until("!!document.querySelector('.rd-kip-row') && !!document.querySelector('.rd-bots-row')", 'the sidebar');
      // The opening screen covers the page: wait until the pointer would reach the sidebar.
      await until("(() => { const row = document.querySelector('.rd-bots-row'), at = row.getBoundingClientRect(); return row.contains(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2)); })()", 'the opening screen to go');
      await delay(600);
    };
    const send = async text => {
      const box = `[...document.querySelectorAll('#content textarea')].find(n => n.getClientRects().length)`;
      await until(`!!${box}`, 'the message box');
      await js(`{ const box = ${box}; box.value = ${JSON.stringify(text)}; box.dispatchEvent(new Event('input', { bubbles: true })); box.focus(); } true`);
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' }); win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
      await until("document.querySelector('#content').innerText.includes('Demo reply')", 'the scripted reply');
    };
    const openKip = async () => { await load(); await js("document.querySelector('.rd-kip-row').click(); true"); await until("!!document.querySelector('.bots-shell.is-companion.is-designed') && document.querySelector('#content').innerText.includes('Held until Monday')", "Kip's page and conversation"); };
    const openList = async () => {
      await load();
      await js("document.querySelector('.rd-bots-row').click(); true");
      await until("[...document.querySelectorAll('[role=dialog]')].some(n => n.getClientRects().length && n.innerText.includes('Archivist'))", 'the Bots list');
      await delay(700);
    };
    const botsHome = async () => {
      await openList();
      assert.ok(await press('Home', '[role=dialog]'), 'the Bots list has Home');
      await until("document.querySelector('#content').innerText.includes('Briefing')", 'Bots home');
    };
    const fromList = async (label, words) => {
      await openList();
      assert.ok(await press(label, '[role=dialog]'), `the Bots list has ${label}`);
      if (words) await until(`document.querySelector('#content').innerText.includes(${JSON.stringify(words)})`, `${label}'s conversation`);
      else await delay(700);
    };
    const steps = async (name, labels) => {
      for (const label of labels) if (!await press(label, '#content') && !await press(label)) problems.push(`${name}: no ${label}`); else { await delay(500); await settle(); }
      await look(name);
    };
    // Calls and the microphone need the desktop app: a sentence, never a fault.
    const appOnly = async () => { if (!await js("document.querySelector('.demo-note')?.textContent.includes('work in the Kairos app') || false")) problems.push(`${where}: no plain sentence`); };
    const allTabs = async () => { await load(); await press('All tabs', '#sidebar'); await delay(700); };
    return { js, popups, look, press, escape, load, send, settle, openKip, openList, botsHome, fromList, steps, appOnly, allTabs, at: name => { where = name; } };
    };

    const BOTS = [['Nora', 'Two things left'], ['Pia', 'light one reads better'], ['Milo', 'single price'], ['Scout', 'new remote roles'], ['Archivist', '14 notes filed']];
    const slug = (text, size) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, size);
    const visits = [];
    const only = process.env.SITE_DEMO_ONLY && new RegExp(process.env.SITE_DEMO_ONLY);
    const visit = (name, walk) => { if (!only || only.test(name)) visits.push([name, walk]); };

    // Kip
    visit('kip', async page => {
      await page.openKip(); await page.look('kip');
      for (const [label, name] of [['Details', 'kip-details'], ['Kip settings', 'kip-settings']]) {
        assert.ok(await page.press(label, '#content') || await page.press(label), `${label} is on Kip's page`);
        await page.look(name); await page.escape();
      }
    });
    for (const item of ['Tasks', 'Make', 'Today', 'Inbox', 'Routines', 'Access', 'Its computer']) visit('kip-more', async page => {
      await page.openKip(); await page.press('More'); await delay(350);
      if (!await page.press(item)) { problems.push(`kip: More has no ${item}`); return; }
      await page.look('kip-' + slug(item));
    });
    visit('kip-reply', async page => { await page.openKip(); await page.send('What is on today?'); await page.look('kip-reply'); });
    visit('kip-call', async page => { await page.openKip(); await page.steps('kip-call', ['Call Juniper']); await page.appOnly(); });
    visit('kip-dictate', async page => { await page.openKip(); await page.steps('kip-dictate', ['Dictate a message']); await page.appOnly(); });
    for (const [name, labels] of [['kip-add', ['Add']], ['kip-draft-a-reply', ['More', 'Today', 'Draft a reply']], ['kip-reminder-done', ['Done']]])
      visit(name, async page => { await page.openKip(); await page.steps(name, labels); });

    // The Bots list, each bot, and the Bots pages.
    visit('bots-list', async page => { await page.openList(); await page.look('bots-list'); });
    visit('bots-home', async page => { await page.botsHome(); await page.look('bots-home'); });
    for (const [name, words] of BOTS) {
      visit('bot-' + slug(name), async page => {
        await page.fromList(name, words); await page.look('bot-' + slug(name));
        if (name === 'Pia') { await page.send('Show me the second picture.'); await page.look('bot-pia-reply'); }
      });
      visit(`bot-${slug(name)}-work`, async page => {
        await page.fromList(name, words);
        assert.ok(await page.press('Work and shared files', '#content'), `${name} has its side card`);
        await page.look(`bot-${slug(name)}-work`);
        assert.ok(await page.press('Shared', '#content'), `${name}'s side card has Shared`);
        await page.look(`bot-${slug(name)}-shared`);
        await page.js("document.querySelector('.bv-side .bv-row').click(); true"); await delay(200);
        if (!page.popups.some(url => url.startsWith('blob:'))) problems.push(`bot-${slug(name)}-shared: its file does not open`);
      });
      for (const tab of ['details', 'Inbox', 'Routines', 'Access']) visit(`bot-${slug(name)}-${slug(tab)}`, async page => {
        await page.fromList(name, words);
        assert.ok(await page.press(tab === 'details' ? `${name}, details` : tab, '#content'), `${name}'s page has ${tab}`);
        await page.look(`bot-${slug(name)}-${slug(tab)}`);
      });
    }
    for (const [label, name] of [['Inbox', 'bots-inbox'], ['New room', 'bots-new-room'], ['Make a bot', 'bots-make'], ['Team map', 'bots-team-map']])
      visit(name, async page => { await page.fromList(label); await page.look(name); });
    for (const [name, labels] of [['bots-automations', ['Automations']], ['bots-open-inbox', ['Open inbox']], ['bots-notifications', ['Open inbox', 'Notifications']],
      ['bots-activity', ['Open inbox', 'Activity']], ['bots-inspector', ['Open inbox', 'Inspector']], ['bots-ready-made', ['Ready-made']], ['bots-review', ['Review']]])
      visit(name, async page => { await page.botsHome(); await page.steps(name, labels); });
    visit('bot-call', async page => { await page.fromList('Nora', BOTS[0][1]); await page.steps('bot-call', ['Call Nora']); await page.appOnly(); });
    visit('chat-call', async page => {
      await page.load(); await page.press('Planning the week ahead', '#sidebar'); await delay(900); await page.steps('chat-call', ['Start a voice chat']); await page.appOnly();
    });
    visit('bot-more', async page => { await page.fromList('Nora', BOTS[0][1]); await page.steps('bot-more', ['More']); });
    // A room, made and written to.
    visit('bots-room-made', async page => {
      await page.fromList('New room'); await page.settle();
      await page.js(`{ const box = [...document.querySelectorAll('#content input')].find(n => n.getClientRects().length && !/checkbox|radio|search/.test(n.type)); box.value = 'Launch room 2'; box.dispatchEvent(new Event('input', { bubbles: true })); } true`);
      await page.js("[...document.querySelectorAll('#content input[type=checkbox], #content [role=checkbox]')].slice(1, 3).forEach(n => n.click()); true"); await delay(300);
      await page.steps('bots-room-made', ['Create room']);
      if (!await page.js("!!document.querySelector('#content textarea') && /Set up this room/i.test(document.querySelector('#content').innerText)")) problems.push('bots-room-made: the new room did not open');
    });
    visit('bots-room', async page => {
      await page.fromList('Launch room', 'Two claims needed a source'); await page.look('bots-room');
      await page.send('What is left?'); await page.look('bots-room-reply');
    });

    // Every sidebar row and every tab under All tabs, as the first window finds them.
    const first = await open();
    const names = `.filter(n => n.getClientRects().length).map(n => n.getAttribute('aria-label') || n.textContent.trim()).filter(Boolean)`;
    await first.load(); await first.look('home');
    const rows = await first.js(`[...document.querySelectorAll('#sidebar button')]${names}`);
    await first.allTabs(); await first.look('all-tabs');
    const tiles = await first.js(`[...document.querySelectorAll('[role=dialog] button, .all-tabs button, .rd-alltabs button')]${names}`);
    assert.ok(rows.length > 10 && tiles.length > 8, 'the sidebar and All tabs have their rows');
    rows.forEach((row, index) => {
      if (/^(Collapse sidebar|Switch app|Bots|All tabs)/.test(row)) return;
      const name = `row-${String(index).padStart(2, '0')}-${slug(row, 30)}`;
      visit(name, async page => { await page.load(); assert.ok(await page.press(row, '#sidebar'), `the sidebar has ${row}`); await page.look(name); });
    });
    for (const tile of new Set(tiles)) {
      if (/close|edit|pin|arrange|done|search/i.test(tile)) continue;
      visit('tab-' + slug(tile, 40), async page => { await page.allTabs(); assert.ok(await page.press(tile, '[role=dialog]') || await page.press(tile), `All tabs has ${tile}`); await page.look('tab-' + slug(tile, 40)); });
    }

    const count = visits.length;
    const work = async page => {
      for (let next; (next = visits.shift());) { page.at(next[0]); await next[1](page).catch(error => problems.push(`${next[0]}: ${error.message}`)); }
    };
    const others = await Promise.all(Array.from({ length: WINDOWS - 1 }, open));
    await Promise.all([first, ...others].map(work));
    console.log(`${count} visits in ${WINDOWS} windows`);
    console.log('sidebar rows:', rows.join(' | '));
    console.log('all tabs:', tiles.join(' | '));
    console.log('refused routes:\n  ' + [...refused].join('\n  '));
    if (missing.size) problems.push('missing files: ' + [...missing].slice(0, 5).join(' '));
    if (outside.length) problems.push('network requests: ' + [...new Set(outside)].slice(0, 5).join(' '));
    assert.deepEqual([...new Set(problems)], [], 'the demo shows no error');
    if (only) console.log(`PASS for ${count} visits matching ${only}; the rest were not opened.`);
    else console.log(`PASS: website demo (Kip, five bots, Bots pages, sidebar and All tabs). Pictures in ${shots}`);
  } catch (error) {
    console.log([...new Set(problems)].join('\n'));
    console.log('refused routes:\n  ' + [...refused].join('\n  '));
    console.error(error.stack || error);
    process.exitCode = 1;
  } finally {
    slots.releaseSlots();
    server.close();
    windows.forEach(win => win.destroy());
    app.exit(process.exitCode || 0);
  }
}
run();
