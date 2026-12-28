// The Website view's running-site preview (chat workspace W5 UI, 2026-12-06): plain-Node checks of
// static/js/chatWorkspacePreviewModel.js, which has no DOM, storage or network.
// Run: node scripts/test_chat_workspace_preview_model.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

(async () => {
  const M = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'chatWorkspacePreviewModel.js')).href);

  check('what the server refused with: no folder, a member, anything else', () => {
    assert.deepEqual(M.refusal(new Error('400: Pin a folder to preview a site.')), { kind: 'unpinned', text: 'Pin a folder to preview a site.' });
    assert.deepEqual(M.refusal(new Error('403: Running a site is for admins.')), { kind: 'member', text: 'Running a site is for admins.' }, "the server's own reason");
    assert.equal(M.refusal(new Error('403: ')).kind, 'member');
    assert.equal(M.refusal(new Error('404: Not found')).kind, 'gone');
    assert.deepEqual(M.refusal(new Error('500: boom')), { kind: 'error', text: 'boom' });
    assert.equal(M.refusal(new Error('')).text, 'Could not reach the preview. Try again.');
  });
  check('a write in the pinned folder, and only that', () => {
    const wrote = { sessionId: 'c1', paths: [{ root: 'folder', path: 'src/App.jsx' }] };
    assert.equal(M.folderWrite(wrote, 'c1'), true);
    assert.equal(M.folderWrite(wrote, 'c2'), false, 'another chat');
    assert.equal(M.folderWrite({ sessionId: 'c1', paths: [{ root: 'vault', path: 'n.md' }] }, 'c1'), false, 'a write outside the folder');
    assert.equal(M.folderWrite({ sessionId: 'c1', finished: true, paths: [] }, 'c1'), false, 'a turn end is not a write');
    assert.equal(M.folderWrite(null, 'c1'), false);
  });
  check('reload after changes: on, ready, and the dev server does not reload itself', () => {
    const detail = { sessionId: 'c1', paths: [{ root: 'folder', path: 'a.css' }] };
    const status = { ready: true, auto_reload: false };
    assert.equal(M.wantsReload({ detail, sessionId: 'c1', enabled: true, status }), true);
    assert.equal(M.wantsReload({ detail, sessionId: 'c1', enabled: false, status }), false, 'switched off');
    assert.equal(M.wantsReload({ detail, sessionId: 'c1', enabled: true, status: { ready: true, auto_reload: true } }), false, 'Vite and Next reload themselves');
    assert.equal(M.wantsReload({ detail, sessionId: 'c1', enabled: true, status: { ready: false, auto_reload: false } }), false, 'not up yet');
    assert.equal(M.wantsReload({ detail, sessionId: 'c1', enabled: true, status: null }), false);
    assert.equal(M.RELOAD_MS, 500);
  });
  check('the line under the controls', () => {
    assert.equal(M.runningLine({ running: false, exit_code: 1 }), 'The site stopped (exit code 1).');
    assert.equal(M.runningLine({ running: false, exit_code: null }), 'The site is stopped.');
    assert.equal(M.runningLine({ running: true, ready: false }), 'Starting the site…');
    assert.match(M.runningLine({ running: true, ready: true, auto_reload: true }), /reloads the page itself/);
    assert.equal(M.runningLine({ running: true, ready: true, auto_reload: false }), '');
  });
  check('commands: the suggestion first, each once, nothing empty or oversized', () => {
    assert.deepEqual(M.commandChoices({ command: 'npm run dev', suggestions: ['npm run dev', 'npm run preview', '  ', null] }), ['npm run dev', 'npm run preview']);
    assert.deepEqual(M.commandChoices({ command: '', suggestions: [] }), []);
    assert.deepEqual(M.commandChoices(null), []);
    assert.equal(M.cleanCommand('x'.repeat(4001)), null);
    assert.equal(M.cleanCommand('  vite  '), 'vite');
  });
  check('the preference is on by default and survives a broken store', () => {
    const store = new Map(), storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
    assert.equal(M.readPref(storage), true);
    M.writePref(storage, false); assert.equal(M.readPref(storage), false);
    M.writePref(storage, true); assert.equal(M.readPref(storage), true);
    const broken = { getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); } };
    assert.equal(M.readPref(broken), true); M.writePref(broken, false);
    assert.equal(M.readPref(undefined), true);
  });
  // -- the Website section as drawn (2.4.0 Workspace card) ---------------------------------------------------------------
  check('the command as the card names it, and where it was found', () => {
    assert.equal(M.shownCommand('npm run dev -- --host 127.0.0.1 --port {port}'), 'npm run dev');
    assert.equal(M.shownCommand('pnpm run preview --host 127.0.0.1 --port {port}'), 'pnpm run preview');
    assert.equal(M.shownCommand('  npm run electron  '), 'npm run electron');
    assert.equal(M.shownCommand('python manage.py runserver 127.0.0.1:{port} --noreload'), 'python manage.py runserver 127.0.0.1:{port} --noreload');
    assert.equal(M.shownCommand(null), '');
    assert.equal(M.foundLine('npm run dev -- --host 127.0.0.1 --port {port}'), 'Found in package.json');
    assert.equal(M.foundLine('node node_modules/vite/bin/vite.js --host 127.0.0.1 --port {port}'), 'Found in package.json');
    assert.equal(M.foundLine('python manage.py runserver 127.0.0.1:{port} --noreload'), 'Found in manage.py');
    assert.equal(M.foundLine('python -m flask --app wsgi run --host 127.0.0.1 --port {port}'), 'Found in wsgi.py');
    assert.equal(M.foundLine('python -m uvicorn main:app --host 127.0.0.1 --port {port}'), 'Found in main.py');
    assert.equal(M.foundLine('ruby bin/rails server -b 127.0.0.1 -p {port}'), 'Found in bin/rails');
    assert.equal(M.foundLine('"C:\\Python\\python.exe" -I -S "preview_static.py" {port} --directory dist'), '', 'a command Kairos made up names no file');
    assert.equal(M.foundLine(''), '');
  });
  check('how long it has run, and the foot line', () => {
    const now = Date.UTC(2026, 11, 16, 12, 0, 0), ago = minutes => (now - minutes * 60000) / 1000;
    assert.equal(M.startedLine(ago(0.5), now), 'started just now');
    assert.equal(M.startedLine(ago(1), now), 'started 1 min ago');
    assert.equal(M.startedLine(ago(4.9), now), 'started 4 min ago');
    assert.equal(M.startedLine(ago(59), now), 'started 59 min ago');
    assert.equal(M.startedLine(ago(60), now), 'started 1 h ago');
    assert.equal(M.startedLine(ago(60 * 23), now), 'started 23 h ago');
    assert.equal(M.startedLine(ago(60 * 49), now), 'started 2 d ago');
    assert.equal(M.startedLine(now - 4 * 60000, now), 'started 4 min ago', 'milliseconds are read as milliseconds');
    assert.equal(M.startedLine(ago(-3), now), 'started just now', 'a clock a little ahead never reads as the future');
    assert.equal(M.startedLine(null, now), '');
    assert.equal(M.footLine({ command: 'npm run dev -- --host 127.0.0.1 --port 5173', started_at: ago(4) }, now), 'npm run dev · started 4 min ago');
    assert.equal(M.footLine({ command: 'npm run dev' }, now), 'npm run dev');
    assert.equal(M.footLine(null, now), '');
  });
  check('the address line and the view size', () => {
    assert.equal(M.addressLine({ running: false }), 'Not running');
    assert.equal(M.addressLine(null), 'Not running');
    assert.equal(M.addressLine({ running: true, ready: false, url: 'http://127.0.0.1:5173/' }), 'Starting…');
    assert.equal(M.addressLine({ running: true, ready: true, url: 'http://127.0.0.1:5173/' }), 'localhost:5173');
    assert.equal(M.addressLine({ running: true, ready: true, url: 'http://127.0.0.1:5173/' }, '/pricing?plan=1'), 'localhost:5173/pricing?plan=1');
    assert.equal(M.addressLine({ running: true, ready: true, url: null, port: 4321 }), 'localhost:4321');
    assert.equal(M.addressLine({ running: true, ready: true, url: 'http://127.0.0.1:5173/' }, 'javascript:1'), 'localhost:5173');
    assert.equal(M.viewSize(1280, 800), '1280 × 800');
    assert.equal(M.viewSize(390.4, 843.6), '390 × 844');
    assert.equal(M.viewSize(0, 800), '');
    assert.equal(M.PHONE_WIDTH, 390);
  });
  check('the last lines of a stopped site', () => {
    assert.deepEqual(M.lastLines(['a', 'b  ', '', '  ']), ['a', 'b']);
    assert.deepEqual(M.lastLines(Array.from({ length: 20 }, (_, i) => `line ${i}`)), ['line 14', 'line 15', 'line 16', 'line 17', 'line 18', 'line 19']);
    assert.deepEqual(M.lastLines(null), []);
    assert.deepEqual(M.lastLines(['x', null, 'y'], 2), ['', 'y']);
  });
  check('a desktop app\'s address line', () => {
    assert.equal(M.desktopAddress({ running: true, ready: true, desktop: true, app_name: 'Orbit' }), 'Orbit \u00b7 desktop app');
    assert.equal(M.desktopAddress({ running: true, ready: true, desktop: true, app_name: '  ' }), 'Desktop app');
    assert.equal(M.desktopAddress({ running: true, ready: false, desktop: true, app_name: 'Orbit' }), 'Starting\u2026');
    assert.equal(M.desktopAddress({ running: false }), 'Not running');
    assert.equal(M.desktopAddress(null), 'Not running');
  });
  check('a launch that failed says how and the next step', () => {
    const failed = (kind, recovery) => Object.assign(new Error('x'), { launch: { kind, recovery } });
    assert.deepEqual(M.launchFailure(failed('port_clash', 'Start it again and Kairos picks another one.')),
      { kind: 'port_clash', title: 'The port was already taken', recovery: 'Start it again and Kairos picks another one.',
        text: 'The port was already taken. Start it again and Kairos picks another one.', again: true });
    assert.equal(M.launchFailure(failed('exited', 'Read the logs.')).again, false);
    assert.equal(M.launchFailure(failed('timeout', 'Read the logs.')).title, 'The app did not answer in time');
    assert.equal(M.launchFailure(new Error('400: nope')), null, 'feature off: the server sentence stands');
  });
  console.log(`Chat workspace preview model checks passed (${passed.length}).`);
})().catch(error => { console.error(error); process.exit(1); });
