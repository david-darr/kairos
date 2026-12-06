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
  console.log(`Chat workspace preview model checks passed (${passed.length}).`);
})().catch(error => { console.error(error); process.exit(1); });
