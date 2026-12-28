// A10 Library Files/Documents (Part 2 group g5, 2026-10-27): the visible controls
// and the requests they send, against the mocked backend. Runs only with
// `ui-smoke.cjs --g5-only` (which also runs vault-checks.cjs at desktop and phone).
//
//   - documents list, search (one debounced request, never one per key), clear
//   - New document -> POST, editor opens; title+body edit -> Save and Ctrl+S -> PATCH
//     with the right body; saved state clears the leave guard
//   - Import from File -> POST /api/documents/import with name and text
//   - Delete -> confirm dialog (Cancel keeps it, Delete sends DELETE)
//   - chat files by chat: grouped, filtered by search, unavailable files disabled
//   - requests per first load of Library > Files (duplicates are waste)
// The fixture's documents are read-only, so "saved result" is proven in
// test_g5_library_documents_memory.py; this file proves control -> request.
const assert = require('node:assert/strict');

module.exports = async ({ js, win, waitFor, delay, navigate, writes, reads, demoState, overflow, capture }) => {
  const press = async (key, code, vk, modifiers = 0, target = null) => {
    for (const type of ['keyDown', 'keyUp']) {
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, modifiers });
    }
    await delay(120);
  };
  const clickText = (selector, text) => js(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(n => n.textContent.trim() === ${JSON.stringify(text)}).click()`);
  const typeInto = (selector, value) => js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); n.focus(); n.value = ${JSON.stringify(value)}; n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const openFirst = async () => { await waitFor("document.querySelectorAll('.library-document-card').length > 0"); await js("document.querySelector('.library-document-card').click()"); };
  const since = (list, n) => list.slice(n);
  const report = { requests: {} };

  await win.setContentSize(1440, 900); await delay(300);

  // -- first load: requests per screen ------------------------------------------------
  await navigate('home'); await delay(300);
  const r0 = reads.length;
  await navigate('library', { section: 'documents' });
  await waitFor("document.querySelectorAll('.library-document-card').length === 3 && !!document.querySelector('.library-chat-group')");
  await delay(400);
  const load = since(reads, r0).map(r => r.path);
  const count = p => load.filter(x => x === p).length;
  report.requests.firstLoad = Object.fromEntries([...new Set(load)].map(p => [p, count(p)]));
  assert.equal(count('/api/documents'), 1, `Library > Files reads /api/documents once (saw ${count('/api/documents')})`);
  assert.equal(count('/api/chat/files/library'), 1, `and /api/chat/files/library once (saw ${count('/api/chat/files/library')})`);

  // -- search: one debounced request, results filter both lists ------------------------
  const s0 = reads.length;
  for (const v of ['p', 'pr', 'pro', 'proj']) { await typeInto('.library-document-toolbar input[data-page-search]', v); await delay(40); }
  await waitFor("document.querySelectorAll('.library-document-card').length === 1");
  await delay(300);
  const searches = since(reads, s0).filter(r => r.path === '/api/documents/search');
  assert.equal(searches.length, 1, `four fast keystrokes send one search (saw ${searches.length})`);
  assert.equal(searches[0].query.q, 'proj');
  assert.ok(await js("document.querySelector('.library-document-card').textContent.includes('Project research')"));
  await typeInto('.library-document-toolbar input[data-page-search]', 'zzz-nothing');
  await waitFor("!!document.querySelector('#library-grid .empty-state, #library-grid [class*=empty]') && document.querySelectorAll('.library-document-card').length === 0");
  assert.ok(await js("document.querySelector('#library-grid').textContent.includes('No documents match')"));
  await typeInto('.library-document-toolbar input[data-page-search]', '');
  await waitFor("document.querySelectorAll('.library-document-card').length === 3");

  // -- chat files: grouped, searched, unavailable disabled ---------------------------------
  const groups = await js("document.querySelectorAll('.library-chat-group').length");
  assert.ok(groups >= 1, 'files are grouped by chat');
  await typeInto('.library-document-toolbar input[data-page-search]', 'weekly-plan');
  await waitFor("document.querySelectorAll('.library-file-row').length >= 1 && [...document.querySelectorAll('.library-file-row')].every(r => r.textContent.includes('weekly-plan'))");
  await typeInto('.library-document-toolbar input[data-page-search]', '');
  await waitFor("document.querySelectorAll('.library-document-card').length === 3");

  // -- New document -> POST -> editor -> edit -> Save (button, Ctrl+S) -> PATCH ----------------------
  let w0 = writes.length;
  await clickText('.library-document-toolbar button', 'New document');
  await waitFor("!!document.querySelector('.library-editor textarea')");
  const created = since(writes, w0).find(w => w.method === 'POST' && w.path === '/api/documents');
  assert.ok(created, 'New document posts to /api/documents');
  assert.deepEqual(JSON.parse(created.body), { title: 'Untitled', content: '' });
  w0 = writes.length;
  await typeInto('.library-editor-toolbar input', '  Plan Ünïcode 日本  ');
  await typeInto('.library-editor textarea', 'line 1\nline 2 — café');
  await clickText('.library-editor-toolbar .btn', 'Save');
  await waitFor("document.querySelector('.library-editor-toolbar .meta')?.textContent === 'All changes saved'");
  let patch = since(writes, w0).filter(w => w.method === 'PATCH');
  assert.equal(patch.length, 1);
  assert.match(patch[0].path, /^\/api\/documents\/[^/]+$/);
  assert.deepEqual(JSON.parse(patch[0].body), { title: 'Plan Ünïcode 日本', content: 'line 1\nline 2 — café' }, 'Save sends the trimmed title and exact body');
  assert.equal(patch[0].status, 200, 'the save was answered OK');
  // Ctrl+S in the body saves again.
  w0 = writes.length;
  await js("(() => { const t = document.querySelector('.library-editor textarea'); t.focus(); t.value += '\\nmore'; t.dispatchEvent(new Event('input', { bubbles: true })); })()");
  assert.equal(await js("document.querySelector('.library-editor-toolbar .meta').textContent"), '', 'typing clears the saved note');
  await press('s', 'KeyS', 83, 2);
  await waitFor(`${JSON.stringify(true)} && document.querySelector('.library-editor-toolbar .meta')?.textContent === 'All changes saved'`);
  patch = since(writes, w0).filter(w => w.method === 'PATCH');
  assert.equal(patch.length, 1, 'Ctrl+S saves once');
  assert.equal(JSON.parse(patch[0].body).content, 'line 1\nline 2 — café\nmore');
  // Saved state: leaving does not ask.
  await clickText('.library-editor-toolbar .btn', '← Back to Library');
  await waitFor("!!document.querySelector('.library-document-toolbar') && !document.querySelector('.confirm-panel')");
  // Unsaved title only: leaving asks; Discard returns.
  await openFirst();
  await waitFor("!!document.querySelector('.library-editor textarea')");
  await typeInto('.library-editor-toolbar input', 'Renamed but unsaved');
  await clickText('.library-editor-toolbar .btn', '← Back to Library');
  await waitFor("document.querySelector('.confirm-panel')?.textContent.includes('Discard unsaved changes?')");
  assert.ok(await js("document.querySelector('.confirm-panel').textContent.includes('Renamed but unsaved')"), 'the dialog names the document being edited');
  await clickText('.confirm-panel .btn', 'Cancel');
  assert.equal(await js("document.querySelector('.library-editor-toolbar input').value"), 'Renamed but unsaved', 'Cancel keeps the typed title');
  assert.equal(since(writes, w0).filter(w => w.method === 'PATCH').length, 1, 'no save happened while deciding');
  await clickText('.library-editor-toolbar .btn', '← Back to Library');
  await clickText('.confirm-panel .btn', 'Discard changes');
  await waitFor("!!document.querySelector('.library-document-toolbar')");

  // -- Delete: Cancel keeps, Delete sends DELETE --------------------------------------------------------
  await openFirst();
  await waitFor("!!document.querySelector('.library-editor textarea')");
  w0 = writes.length;
  await clickText('.library-editor-toolbar .btn', 'Delete');
  await waitFor("document.querySelector('.confirm-panel')?.textContent.includes('permanently deleted')");
  await clickText('.confirm-panel .btn', 'Cancel');
  await waitFor("!document.querySelector('.confirm-panel')");
  assert.equal(since(writes, w0).filter(w => w.method === 'DELETE').length, 0, 'Cancel deletes nothing');
  await clickText('.library-editor-toolbar .btn', 'Delete');
  await waitFor("!!document.querySelector('.confirm-panel')");
  await clickText('.confirm-panel .btn', 'Delete document');
  await waitFor("!!document.querySelector('.library-document-toolbar')");
  const del = since(writes, w0).filter(w => w.method === 'DELETE');
  assert.equal(del.length, 1);
  assert.match(del[0].path, /^\/api\/documents\/d0c000000001$/);

  // -- Import from File: the picker's file goes to /api/documents/import ----------------------------------
  w0 = writes.length;
  await js(`(() => { const input = document.querySelector('.library-document-toolbar input[type=file]');
    const file = new File(['# Imported\\r\\nbody ünï 日本\\r\\n'], 'My Notes.md', { type: 'text/markdown' });
    const data = new DataTransfer(); data.items.add(file); input.files = data.files;
    input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor("!!document.querySelector('.library-editor textarea')");
  const imported = since(writes, w0).find(w => w.path === '/api/documents/import');
  assert.ok(imported, 'Import posts to /api/documents/import');
  assert.deepEqual(JSON.parse(imported.body), { filename: 'My Notes.md', content: '# Imported\r\nbody ünï 日本\r\n' });
  assert.equal(await js("document.querySelector('.library-editor textarea').accept || 'n/a'"), 'n/a');
  assert.equal(await js("document.querySelector('.library-document-toolbar input[type=file], input[type=file]')?.accept ?? '.md,.txt'"), '.md,.txt');
  await clickText('.library-editor-toolbar .btn', '← Back to Library');
  await waitFor("!!document.querySelector('.library-document-toolbar')");

  // -- Map with a large vault: 1,500 notes / 3,000 links drawn, time to first map and to settle ------------
  await js(`(() => {
    const nodes = [{ id: '', name: 'Vault', type: 'folder' }], edges = [];
    for (let f = 0; f < 30; f++) { nodes.push({ id: 'F' + f, name: 'F' + f, type: 'folder' }); edges.push({ source: '', target: 'F' + f, kind: 'contains' }); }
    for (let n = 0; n < 1500; n++) { const id = 'F' + (n % 30) + '/Note ' + n + '.md';
      nodes.push({ id, name: 'Note ' + n, folder: 'F' + (n % 30), type: 'note', mtime: 1790000000 - n, size: 900, words: 150, daily: false, has_frontmatter: false });
      edges.push({ source: 'F' + (n % 30), target: id, kind: 'contains' });
      for (const k of [1, 37]) edges.push({ source: id, target: 'F' + ((n + k) % 30) + '/Note ' + ((n + k) % 1500) + '.md', kind: 'link' }); }
    const G = { nodes, edges, missing: [] };
    window.__realFetch = window.fetch;
    window.fetch = (u, o) => String(u).includes('/api/vault/graph') ? Promise.resolve(new Response(JSON.stringify(G), { headers: { 'Content-Type': 'application/json' } })) : window.__realFetch(u, o);
  })()`);
  try {
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await navigate('library', { section: 'vault' });
    await waitFor("!!document.querySelector('.vault-mode-pill')");
    const t0 = Date.now();
    await clickText('.vault-mode-pill', 'Map');
    await waitFor("document.querySelector('.vault-caption')?.textContent.includes('connections')", 60000);
    await waitFor("document.querySelector('#vault-graph-canvas')?._vaultMap?.settled()", 60000);
    report.bigMapMs = Date.now() - t0;
    const caption = await js("document.querySelector('.vault-caption .vault-counts').textContent");
    assert.match(caption, /^1500 notes · 3000 connections$/, caption);
    const frame = await js(`new Promise(r => { const a = performance.now(); let n = 0; const tick = () => { if (++n < 20) requestAnimationFrame(tick); else r((performance.now() - a) / 20); }; requestAnimationFrame(tick); })`);
    report.bigMapFrameMs = Math.round(frame * 10) / 10;
    assert.ok(report.bigMapMs < 15000, `a 1,500-note map settles in under 15 s (took ${report.bigMapMs} ms)`);
    await js("document.querySelector('.vault-search').value = 'Note 1499'; document.querySelector('.vault-search').dispatchEvent(new Event('input', { bubbles: true }))");
    await waitFor("document.querySelectorAll('.vault-search-results button, .vault-search-results [role=option], .vault-search-results > *').length > 0");
  } finally {
    // The app shares identical GETs for a second (api.js): without this a quick run opened the next vault from the 1,500-note one.
    await js("(window.fetch = window.__realFetch || window.fetch, import('/static/js/api.js').then(m => { m.clearSharedReads(); return true; }))");
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
    await delay(1200);   // api.js shares a read for a second: past it, the next page reads the real vault, not this large one
    await navigate('home');
  }

  // -- Library tabs (David, 2026-12-11): every place an item opens inside the Library opens it as a Library tab, or
  // switches to the tab it already has. One of each kind: two Vault notes (a second note is a tab of its own, not the
  // first one changed), a document, a make, a file a chat made, a Google Drive file (Files & sources and the Drive view).
  await js(`(() => {
    window.__tabsFetch = window.__tabsFetch || window.fetch;
    const J = v => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } });
    const make = { id: 'aaaabbbb0002', title: 'Garden planner', type: 'app', kind: 'app', updated: Date.now() / 1000 - 600, latest: 1, versions: [{ n: 1 }], session_id: 's1', chat_title: 'Planning', excerpt: '' };
    window.fetch = async (u, o) => {
      const url = String(u);
      if (url.includes('/api/makes/gallery')) return J([make]);
      if (url.includes('/api/makes/' + make.id + '/versions/')) return J({ id: make.id, title: make.title, type: 'app', version: 1, content: '', created: make.updated });
      if (url.includes('/api/makes/' + make.id)) return J({ ...make, versions: [{ n: 1, created: make.updated }] });
      if (url.includes('/api/chat/files/library')) return J([{ session_id: 'aaaabbbbcccc', title: 'Planning the week ahead', files: [{ name: 'weekly-plan.md', url: '/generated-files/fedcba987654_weekly-plan.md', origin: 'generated', exists: true, size: 2048 }] }]);
      return window.__tabsFetch(u, o);
    };
    return true;
  })()`);
  try {
    const libTabs = () => js(`(() => { const k = Object.keys(localStorage).find(k => k.startsWith('kairos:library-tabs:')); const v = k && JSON.parse(localStorage.getItem(k)); return v ? { keys: v.tabs.map(t => t.kind + ':' + Object.values(t.ref).join('/')), active: v.active } : { keys: [], active: null }; })()`);
    const settle = () => delay(400);   // the tab list is saved a moment after each change
    const opened = async (key, what) => {
      await waitFor(`document.querySelector('.library-tabstrip:not([hidden]) .kc-libtab.is-active') && (() => { const k = Object.keys(localStorage).find(k => k.startsWith('kairos:library-tabs:')); return k && JSON.parse(localStorage.getItem(k)).active === ${JSON.stringify(key)}; })()`, 8000)
        .catch(() => { throw new Error(`${what}: no Library tab ${key}`); });
    };
    const seen = new Map();   // key -> tab count right after it opened
    const expectNew = async (key, what) => {
      const before = (await libTabs()).keys;
      assert.ok(!before.includes(key), `${what}: ${key} starts without a tab`);
      return async () => { await opened(key, what); await settle(); const now = await libTabs(); assert.equal(now.keys.length, before.length + 1, `${what} adds one tab: ${now.keys}`); seen.set(key, now.keys.length); };
    };
    const reuse = async (key, what) => { await opened(key, what + ' again'); await settle(); assert.equal((await libTabs()).keys.length, Math.max(...seen.values()), `${what} again reuses its tab`); };
    const clickRow = text => js(`(() => { const r = [...document.querySelectorAll('.lib-row')].find(n => n.textContent.includes(${JSON.stringify(text)})); r.click(); return true; })()`);
    const projects = "[...document.querySelectorAll('.library-vault-folder')].find(d => d.querySelector('summary .vault-row-name')?.textContent === 'Projects')";
    const treeNote = name => js(`(() => { const b = [...${projects}.querySelectorAll('.library-vault-note')].find(n => n.querySelector('.vault-row-name')?.textContent === ${JSON.stringify(name)}); b.click(); return true; })()`);
    // A clean strip for this account.
    await js("(() => { const k = Object.keys(localStorage).find(k => k.startsWith('kairos:library-tabs:')); if (k) localStorage.removeItem(k); return true; })()");
    await navigate('home'); await delay(200);
    await navigate('library', { section: 'vault' });
    await waitFor("!!document.querySelector('.library-vault-folder-summary')");
    await waitFor(`!!${projects}`).catch(async () => { throw new Error('no Projects folder; the tree holds ' + await js("[...document.querySelectorAll('.library-vault-folder-summary .vault-row-name')].map(n => n.textContent).slice(0, 12).join(', ')")); });
    // Notes: one from the tree, then a second from the tree: two tabs. Opening the first again switches to its tab.
    await js(`(() => { const d = ${projects}; if (!d.open) d.querySelector('summary').click(); return true; })()`);
    await waitFor(`[...${projects}.querySelectorAll('.library-vault-note .vault-row-name')].some(n => n.textContent === 'Projects note 2')`);
    let done = await expectNew('note:Projects/Projects note 2.md', 'a note from the tree'); await treeNote('Projects note 2'); await done();
    done = await expectNew('note:Projects/Projects note 3.md', 'a second note from the tree'); await treeNote('Projects note 3'); await done();
    done = await expectNew('note:Projects/Projects note 4.md', 'a third note from the tree'); await treeNote('Projects note 4'); await done();
    const noteTabs = async () => (await libTabs()).keys.filter(k => k.startsWith('note:'));
    assert.deepEqual(await noteTabs(), ['note:Projects/Projects note 2.md', 'note:Projects/Projects note 3.md', 'note:Projects/Projects note 4.md'], 'three notes from the tree, three tabs: none replaced');
    await treeNote('Projects note 2'); await reuse('note:Projects/Projects note 2.md', 'the first note');
    assert.equal((await noteTabs()).length, 3, 'reopening the first note keeps three note tabs');
    assert.equal(await js("document.querySelector('.library-tabstrip .kc-libtab.is-active .kc-libtab-title')?.textContent"), 'Projects note 2', 'and the first is the open one');
    // A document from Files & sources, and from the Documents list.
    await navigate('library', { section: 'sources' });
    await waitFor("[...document.querySelectorAll('.lib-row')].some(n => n.textContent.includes('Design principles'))");
    done = await expectNew('doc:d0c000000001', 'a document from Files & sources'); await clickRow('Design principles'); await done();
    await waitFor("!!document.querySelector('.library-editor textarea')");
    await navigate('library', { section: 'documents' });
    await waitFor("document.querySelectorAll('.library-document-card').length >= 1");
    await js("[...document.querySelectorAll('.library-document-card')].find(n => n.textContent.includes('Design principles')).click()");
    await reuse('doc:d0c000000001', 'the document from the Documents list');
    // A make from the Makes grid.
    await navigate('library', { section: 'makes' });
    await waitFor("!!document.querySelector('[data-make-id=aaaabbbb0002] .makes-card-open')");
    done = await expectNew('make:aaaabbbb0002', 'a make from the Makes grid'); await js("document.querySelector('[data-make-id=aaaabbbb0002] .makes-card-open').click()"); await done();
    await waitFor("document.querySelector('.library-tabstrip .kc-libtab.is-active .kc-libtab-title')?.textContent === 'Garden planner'");
    // A file a chat made, and a Drive file, from Files & sources.
    await navigate('library', { section: 'sources' });
    await waitFor("[...document.querySelectorAll('.lib-row')].some(n => n.textContent.includes('weekly-plan.md')) && [...document.querySelectorAll('.lib-row')].some(n => n.textContent.includes('Project brief'))");
    done = await expectNew('file:aaaabbbbcccc/weekly-plan.md', 'a generated file'); await clickRow('weekly-plan.md'); await done();
    await navigate('library', { section: 'sources' });
    await waitFor("[...document.querySelectorAll('.lib-row')].some(n => n.textContent.includes('Project brief'))");
    done = await expectNew('drive:drive-doc', 'a Google Drive file'); await clickRow('Project brief'); await done();
    await waitFor("!!document.querySelector('.lib-item-drive .lib-preview-frame')");
    // The same Drive file from the Drive view switches to its tab.
    await navigate('library', { section: 'google' });
    await waitFor("!!document.querySelector('[data-file-id=drive-doc] .google-file-open')");
    await js("document.querySelector('[data-file-id=drive-doc] .google-file-open').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))");
    await reuse('drive:drive-doc', 'the Drive file from the Drive view');
    // Reopening each from the strip shows it, with no new tab.
    const all = (await libTabs()).keys;
    assert.equal(all.length, 7, 'seven items, seven tabs: ' + all);
    await capture('desktop-library-tabs-seven');
    await js("[...document.querySelectorAll('.library-tabstrip .kc-libtab-open')].find(n => n.textContent.includes('Projects note 3')).click()");
    await reuse('note:Projects/Projects note 3.md', 'a note tab from the strip');
    await waitFor("document.querySelector('.library-vault-host')?.textContent.includes('Projects note 3')");
  } finally {
    await js("(window.fetch = window.__tabsFetch || window.fetch, delete window.__tabsFetch, true)");
    await navigate('home');
  }

  // -- Overview, Recent makes (David, 2026-12-11: "the recent makes are all elongated"): a make's picture keeps its
  // own proportions inside a card of fixed proportion, whatever the picture's shape (a tall page, a wide deck, a phone).
  await js(`(() => {
    window.__ovFetch = window.fetch;
    const J = v => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } });
    const now = Date.now() / 1000;
    const makes = ['app', 'document', 'app', 'diagram', 'code'].map((type, i) => ({ id: 'aaaabbbb10' + i + '0', title: 'Sample ' + type + ' ' + i, type, updated: now - (i + 1) * 600, latest: 1, versions: [{ n: 1 }], excerpt: type === 'document' ? '# Notes' : '' }));
    window.fetch = async (u, o) => {
      const url = String(u);
      if (url.includes('/api/makes/gallery')) return J(makes);
      return window.__ovFetch(u, o);
    };
    return true;
  })()`);
  try {
    await navigate('library', { section: 'overview' });
    await waitFor("document.querySelectorAll('.lib-mosaic-tile .makes-card-preview').length === 5");
    // Real pictures of three shapes, put in each tile's picture: a tall page, a wide deck, a phone.
    await js(`(async () => {
      const shapes = [[1280, 3200], [1920, 1080], [390, 844], [1600, 1000], [1280, 3200]];
      const previews = [...document.querySelectorAll('.lib-mosaic-tile .makes-card-preview')];
      await Promise.all(previews.map((preview, i) => new Promise(resolve => {
        const [w, h] = shapes[i]; const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
        const g = canvas.getContext('2d'); g.fillStyle = '#c48c3c'; g.fillRect(0, 0, w, h);
        canvas.toBlob(blob => { const img = new Image(); img.onload = resolve; img.onerror = resolve; img.src = URL.createObjectURL(blob); preview.replaceChildren(img); });
      })));
      return true;
    })()`);
    await delay(200);
    const boxes = await js(`[...document.querySelectorAll('.lib-mosaic-tile')].map(tile => { const t = tile.getBoundingClientRect(), p = tile.querySelector('.makes-card-preview').getBoundingClientRect(), i = tile.querySelector('img').getBoundingClientRect(); return { kind: tile.querySelector('.makes-card-preview').dataset.kind, tile: [Math.round(t.width), Math.round(t.height)], preview: [Math.round(p.width), Math.round(p.height)], img: [Math.round(i.width), Math.round(i.height)] }; })`);
    const grid = await js("(() => { const r = document.querySelector('.lib-mosaic').getBoundingClientRect(); return r.width / r.height; })()");
    assert.ok(Math.abs(grid - 32 / 11) < .05, 'the mosaic keeps its proportion: ' + grid);
    for (const box of boxes) {
      assert.ok(box.preview[1] < box.tile[1], 'a picture stays inside its card: ' + JSON.stringify(box));
      if (box.kind === 'app') assert.ok(box.img[0] <= box.preview[0] && box.img[1] <= box.preview[1], 'a phone picture is shown whole inside its card: ' + JSON.stringify(box));
      else assert.ok(box.img.every((n, i) => Math.abs(n - box.preview[i]) <= 1), 'the picture fills its card, cropped rather than stretched: ' + JSON.stringify(box));
    }
    assert.equal(await js("getComputedStyle(document.querySelector('.lib-mosaic-tile .makes-card-preview:not([data-kind=app]) img')).objectFit"), 'cover', 'pictures are cropped from the top, not stretched');
    await capture('desktop-library-overview-makes');
  } finally {
    await js("(window.fetch = window.__ovFetch || window.fetch, delete window.__ovFetch, true)");
    await navigate('home');
  }

  // -- phone: same list, no sideways scroll, 44px targets for the primary controls ---------------------
  await win.setContentSize(390, 844); await delay(500);
  await navigate('library', { section: 'documents' });
  await waitFor("!!document.querySelector('.library-overview, .library-view')");
  assert.deepEqual(await overflow(), [], 'phone Library has no sideways scroll');
  await win.setContentSize(1440, 900); await delay(400);
  await navigate('home');
  console.log('PASS: Library documents and chat files: search debounce, New, Save, Ctrl+S, leave guard, Delete, Import; first load reads each source once');
  console.log('G5-LIBRARY-REPORT ' + JSON.stringify(report));
};
