// Makes unit D in the app (2026-11-30): Library > Makes, copies, the trash and an app's storage. Run by scripts/ui-smoke.cjs
// behind --makes-only and in part 2 of the full run, after makes-app-checks.cjs, holding the renderer to no console error.
//
//   makes-gallery-list    every make from every chat (and the demo's designs) shows as a card with its type, chat and
//                         picture (a diagram's own SVG, a document's text, a placeholder for an app without the desktop
//                         render worker); an app's picture from the render worker (electron/designRender.js renderMake) is
//                         a real drawing made in the make partition; open shows the make full page at the card's version
//                         (a link at an older version opens that one); Open its chat opens the chat with the make beside it.
//                         Night and Parchment at 1440 and 1100, and a phone width. Fix pass: an app that loops forever,
//                         never readies its fonts or never runs an animation frame gives up at the worker's deadline with
//                         its window destroyed, and the next app still draws (review M2); a drawn app has no user gesture (L1).
//   makes-gallery-filter  the type filter, search (title and chat) and the sort by last update.
//   makes-remix           Remix in a new chat opens a new chat with a copy beside it, seeded with a reply naming the copy;
//                         the source, its versions and its chat are untouched; Duplicate adds an independent copy.
//   makes-delete-restore  Delete goes through the real trash routes and a stand-in desktop shell (the real describe and act
//                         with the shell's secret, as electron/content-trash.js does): the card goes, Recently deleted lists
//                         it, Restore brings it back with its storage. Without the shell (a browser) nothing is deleted.
//                         The design page's own Delete asks the trash too and never sends DELETE /api/designs.
//   makes-delete-forever  (2026-12-02) Recently deleted's Delete forever: a danger button, 44px on a phone, reached by Tab
//                         and pressed with Enter; Cancel at the shell's prompt keeps it with focus back on the button;
//                         confirmed, the real routes remove it for good and focus moves to the next row or the toggle.
//   makes-app-storage     an app keeps data with window.kairos.storage: a value survives the app being closed and opened
//                         again, another make does not see it, and a write past 5 MB is refused while earlier ones stay.
//   makes-export-storage  (fix/makes-export-storage) the same app exported as one HTML file and opened from disk in a plain
//                         browser window: a value it saves is there after a reload and in a new window, another exported
//                         make does not see it, Kairos's saved values are not in it, a write past 5 MB is refused while
//                         the earlier ones stay (after a reload too), and inside a sandboxed frame (no browser storage)
//                         it says so in the console and keeps working in memory.
//
// Every /api/makes and /api/content-trash request goes to the REAL routes (makes-app-checks.cjs serve, makes_frame_server.py).
const assert = require('node:assert/strict');
const apps = require('./makes-app-checks.cjs');

const STORE_APP = `<!doctype html><html><head><title>Keeper</title></head><body><p id="out">loading</p><button id="save">Save</button><script>
kairos.storage.get('notes').then(function (v) { document.getElementById('out').textContent = 'notes:' + JSON.stringify(v); }, function (e) { document.getElementById('out').textContent = 'error:' + e.message; });
document.getElementById('save').onclick = function () { kairos.storage.set('notes', { text: 'Buy milk', n: 2 }).then(function () { document.getElementById('out').textContent = 'saved'; }, function (e) { document.getElementById('out').textContent = 'error:' + e.message; }); };
window.fill = async function () { var big = new Array(900001).join('x'), r = []; for (var i = 0; i < 6; i++) { try { await kairos.storage.set('big' + i, big); r.push('ok'); } catch (e) { r.push('refused: ' + e.message); } } document.getElementById('out').textContent = JSON.stringify(r); };
</script></body></html>`;
const HABIT = v => `<!doctype html><html><head><title>Habits</title><style>body{padding:24px;font:18px system-ui}h1{color:var(--k-accent,#c90)}</style></head><body><h1 id="h">Habit tracker v${v}</h1><ul><li>Walk</li><li>Read</li></ul></body></html>`;
const DOC = '# Release notes\n\n- Faster start\n- New gallery';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60" width="120" height="60"><rect x="4" y="4" width="60" height="30" rx="6" fill="none" stroke="black"/><text x="12" y="24">Start</text></svg>';
const CODE = 'def tip(bill, pct):\n    return round(bill * pct / 100, 2)\n';
// Fix pass (review M2): apps that would hold the render worker forever; and (L1) one that paints red once it has a user gesture.
const HANGS = {
  loop: '<!doctype html><html><body><p>spin</p><script>while (true) {}</script></body></html>',
  fonts: "<!doctype html><html><body><p>fonts</p><script>Object.defineProperty(document, 'fonts', { value: { ready: new Promise(function () {}) } });</script></body></html>",
  frames: '<!doctype html><html><body><p>frames</p><script>window.requestAnimationFrame = function () { return 0; };</script></body></html>',
};
const GESTURE = `<!doctype html><html><head><style>html,body{margin:0;height:100%}</style></head><body><script>
function paint() { document.body.style.background = navigator.userActivation && navigator.userActivation.hasBeenActive ? 'rgb(255, 0, 0)' : 'rgb(0, 128, 0)'; }
paint(); setInterval(paint, 20);
</script></body></html>`;

async function run({ js, win, waitFor, capture, delay, navigate, errors, base }) {
  const { webContents: allContents, nativeImage } = require('electron');
  const q = s => JSON.stringify(s);
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('no ' + ${q(selector)}); n.click(); return true; })()`);
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const frameOf = id => allContents.getAllWebContents().filter(wc => !wc.isDestroyed())
    .flatMap(wc => { try { return wc.mainFrame.framesInSubtree; } catch { return []; } })
    .find(f => f.url.includes(`/api/makes/${id}/frame`));
  const inFrame = async (id, code) => { for (let i = 0; i < 100 && !frameOf(id); i++) await delay(50); const f = frameOf(id); if (!f) throw new Error('no frame for ' + id); return f.executeJavaScript(code); };
  const frameText = async (id, sel, want) => { let text = ''; for (let i = 0; i < 100; i++) { text = await inFrame(id, `document.querySelector(${q(sel)})?.textContent || ''`).catch(() => ''); if (want(text)) return text; await delay(80); } return text; };
  const card = id => `.makes-grid .makes-card[data-make-id="${id}"]`;
  const cards = () => js("[...document.querySelectorAll('.makes-grid .makes-card')].map(c => ({ id: c.dataset.makeId, kind: c.dataset.makeKind, text: c.textContent }))");
  const gallery = async (count) => {
    await navigate('library', { section: 'makes' });
    await waitFor(`document.querySelectorAll('.makes-grid .makes-card').length === ${count}`, 15000);
  };
  const menu = async (id, action) => {
    await click(`${card(id)} .makes-card-more`);
    await waitFor(`!!document.querySelector('${card(id)} .makes-card-menu [data-action="${action}"]')`);
    await click(`${card(id)} .makes-card-menu [data-action="${action}"]`);
  };
  const search = text => js(`(() => { const s = document.querySelector('.makes-search'); s.value = ${q(text)}; s.dispatchEvent(new Event('input')); return true; })()`);
  const shots = [];
  const shot = async name => { await capture(name); shots.push(name); };
  const closePane = () => js("import('/static/js/chatContent.js').then(m => m.closeArtifact())").catch(() => {});

  // A clean slate: the app checks before this left their makes in the same server.
  await apps.call('POST', '/__test/reset', {});
  const habit = await apps.addMake('s1', 'app', 'Habit tracker', HABIT(1));
  await apps.addVersion(habit, 's1', HABIT(2));
  await apps.addVersion(habit, 's1', HABIT(3));
  const notes = await apps.addMake('s1', 'document', 'Release notes', DOC);
  const flow = await apps.addMake('s1', 'diagram', 'Flow', SVG);
  const fn = await apps.addMake('s2', 'code', 'Tip function', CODE, { language: 'python' });
  const quiz = await apps.addMake('s2', 'app', 'Quiz', HABIT(1).replace('Habit tracker', 'Quiz'));
  const designCount = (await js("fetch('/api/designs').then(r => r.json()).then(d => d.length)"));
  const total = 5 + designCount;
  try {
    // -- makes-gallery-list -------------------------------------------------------------------------------------------
    for (const [look, mode] of [['night', 'night'], ['parchment', 'default']]) {
      await setTheme(mode);
      for (const [width, height] of [[1440, 900], [1100, 800]]) {
        const where = `${look} ${width}`;
        const failures = errors.length;
        win.setContentSize(width, height); await delay(300);
        await gallery(total);
        assert.equal(await js("document.querySelector('[data-library-section=makes][aria-checked=true]')?.textContent"), 'Makes', `Library's Makes section is on (${where})`);
        const listed = await cards();
        assert.deepEqual(listed.filter(c => c.kind !== 'design').map(c => c.id), [quiz, fn, flow, notes, habit], `every make from both chats, the most recently changed first (${where})`);
        assert.equal(listed.filter(c => c.kind === 'design').length, designCount, `the designs are in the same gallery (${where})`);
        assert.match(listed.find(c => c.id === quiz).text, /App.*Quiz.*v1.*From Chat s2/, `a card names its type, version and chat (${where})`);
        assert.match(listed.find(c => c.id === habit).text, /v3/, `a card shows its latest version (${where})`);
        await waitFor(`document.querySelector('${card(flow)} .makes-card-preview')?.dataset.picture === 'image'`);
        assert.ok(await js(`document.querySelector('${card(flow)} .makes-card-preview img').src.startsWith('blob:')`), `a diagram's picture is its own SVG (${where})`);
        assert.ok((await js(`document.querySelector('${card(notes)} .makes-card-excerpt')?.textContent || ''`)).includes('# Release notes'), `a document shows its text (${where})`);
        assert.ok((await js(`document.querySelector('${card(habit)} .makes-card-placeholder')?.textContent || ''`)).includes('desktop app'), `without the render worker an app shows a placeholder (${where})`);
        assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true, `no sideways scroll (${where})`);
        if (width === 1440) await shot(`makes-d-gallery-${look}`);
        // Open: the make full page at the card's version; the stepper walks the others.
        await click(card(habit));
        await waitFor(`!!document.querySelector('.makes-page[data-make-id="${habit}"] .makes-view[data-ready="true"]')`, 15000);
        assert.equal(await js('location.hash'), `#/library/makes/${habit}`);
        assert.equal(await js("document.querySelector('.makes-page .makes-step-label').textContent"), 'v3 of 3', `open shows the card's version (${where})`);
        assert.equal(await frameText(habit, '#h', t => t === 'Habit tracker v3'), 'Habit tracker v3', `the app runs on its page (${where})`);
        if (width === 1440) await shot(`makes-d-page-${look}`);
        await click('.makes-page .makes-step-prev');
        await waitFor("document.querySelector('.makes-page .makes-step-label').textContent === 'v2 of 3'");
        assert.equal(await frameText(habit, '#h', t => t === 'Habit tracker v2'), 'Habit tracker v2');
        await click('.makes-page .design-back');
        await waitFor(`!!document.querySelector('${card(habit)}')`);
        // A link at an older version opens that version.
        await navigate('library', { section: 'makes', makeId: habit, version: 1 });
        await waitFor("document.querySelector('.makes-page .makes-step-label')?.textContent === 'v1 of 3'", 15000);
        // A document on its page has Preview and Code.
        await navigate('library', { section: 'makes', makeId: notes });
        await waitFor("!!document.querySelector('.makes-page .artifact-document h1')", 15000);
        assert.equal(await js("document.querySelector('.makes-page .makes-switch').hidden"), false);
        await click('.makes-page .makes-switch [aria-label="Code"]');
        await waitFor("!!document.querySelector('.makes-page .makes-code:not([hidden]) .artifact-source')");
        // Open its chat: the chat, with the make beside it.
        await gallery(total);
        await menu(quiz, 'chat');
        await waitFor(`!!document.querySelector('.makes-pane .artifact-tab-panel:not([hidden]) h2') && document.querySelector('.makes-pane .artifact-tab-panel:not([hidden]) h2').textContent === 'Quiz'`, 15000);
        await closePane();
        assert.deepEqual(errors.slice(failures), [], `no console errors (${where})`);
        console.log(`PASS makes gallery ${where}`);
      }
    }
    // A phone width: one column of cards, the More button a 44px target, no sideways scroll.
    await setTheme('night');
    win.setContentSize(390, 844); await delay(500);
    await gallery(total);
    const phone = await js("(() => { const b = document.querySelector('.makes-card-more').getBoundingClientRect(); const xs = new Set([...document.querySelectorAll('.makes-grid .makes-card')].map(c => Math.round(c.getBoundingClientRect().left))); return { w: b.width, h: b.height, columns: xs.size, fits: document.documentElement.scrollWidth <= innerWidth }; })()");
    assert.ok(phone.w >= 43.5 && phone.h >= 43.5 && phone.fits && phone.columns <= 2, `the phone gallery fits with 44px targets: ${JSON.stringify(phone)}`);
    await shot('makes-d-gallery-phone');
    await click(card(notes));
    await waitFor("!!document.querySelector('.makes-page .artifact-document h1')", 15000);
    assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true, 'the phone make page fits');
    await shot('makes-d-page-phone');
    // -- makes-phone (2026-12-07): at a phone's width a make or a design covers the screen under floating pills, and its comments,
    // share and export, versions and more are bottom sheets (makesPane.js createMakesPhoneBar, openMakesSheet).
    {
      const box = sel => js(`(() => { const n = document.querySelector(${q(sel)}); if (!n) return null; const r = n.getBoundingClientRect(); return { x: Math.round(r.left) + 0, y: Math.round(r.top) + 0, w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom) }; })()`);
      const sheetRows = () => js("[...document.querySelectorAll('dialog.ms-sheet[open] .makes-sheet-row')].map(r => r.querySelector('strong').textContent)");
      const openSheet = async (button, kind) => {
        await click(button);
        await waitFor(`!!document.querySelector('dialog.ms-sheet[open] [data-makes-sheet="${kind}"]')`);
        await delay(450);
      };
      const closeSheet = async () => {
        await click('dialog.ms-sheet[open] .ms-sheet-header button[aria-label="Close"]');
        await waitFor("!document.querySelector('dialog.ms-sheet[open]')");
      };
      const small = sel => js(`[...document.querySelectorAll(${q(sel)})].filter(b => b.getBoundingClientRect().width > 0).map(b => [b.getAttribute('aria-label') || b.textContent, Math.round(b.getBoundingClientRect().width), Math.round(b.getBoundingClientRect().height)]).filter(([, w, h]) => w < 44 || h < 44)`);
      const covers = async (sel, what) => {
        const r = await box(sel), top = await js("parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--window-controls-h')) || 0");
        assert.deepEqual([r.x, r.y, r.w, r.bottom], [0, top, 390, 844], `${what} covers the phone screen: ${JSON.stringify(r)}`);
      };
      // Library's make page: the page header gives way to the pills.
      await covers('.makes-page', 'a make opened from Library');
      assert.equal(await js("getComputedStyle(document.querySelector('.makes-page-header')).display"), 'none', 'the page header gives way to the pills');
      assert.deepEqual(await js("[...document.querySelectorAll('.makes-page .makes-phone-bar button')].filter(b => b.getBoundingClientRect().width > 0).map(b => b.getAttribute('aria-label'))"),
        ['Close', 'Share and export', 'More', 'Show the code'], 'a one-version document: close, share, more and its view (no comments, no version)');
      assert.deepEqual(await small('.makes-page .makes-phone-bar button'), [], 'every pill control is a 44px target');
      await openSheet('.makes-page .makes-phone-share', 'share');
      assert.deepEqual(await sheetRows(), ['Download', 'Copy'], 'share and export is a bottom sheet');
      assert.ok(/\/api\/makes\/[a-f0-9]{12}\/download\?v=1$/.test(await js("document.querySelector('dialog.ms-sheet[open] a.makes-sheet-row').getAttribute('href')")), 'Download is the version on show');
      await shot('makes-phone-share-sheet');
      await closeSheet();
      await openSheet('.makes-page .makes-phone-more', 'more');
      assert.deepEqual(await sheetRows(), ['Version history', 'Open its chat', 'Duplicate', 'Remix in a new chat', 'Delete'], 'More holds the card\'s actions');
      await shot('makes-phone-more-sheet');
      await closeSheet();
      await click('.makes-page .makes-phone-view');
      await waitFor("!!document.querySelector('.makes-page .makes-code:not([hidden])')");
      assert.equal(await js("document.querySelector('.makes-page .makes-phone-view').getAttribute('aria-label')"), 'Show the preview');
      await click('.makes-page .makes-phone-close');
      await waitFor(`document.querySelectorAll('.makes-grid .makes-card').length === ${total}`, 15000);
      // An app with three versions: the version pill opens the Versions sheet, and a row shows that version.
      await click(card(habit));
      await waitFor("document.querySelector('.makes-page .makes-phone-version')?.textContent === 'v3'", 15000);
      await shot('makes-phone-viewer');
      await openSheet('.makes-page .makes-phone-version', 'versions');
      assert.deepEqual(await sheetRows(), ['Version 3', 'Version 2', 'Version 1'], 'versions, newest first');
      assert.equal(await js("document.querySelector('dialog.ms-sheet[open] .makes-sheet-row[aria-current]').textContent.includes('Version 3')"), true, 'the version on show is marked');
      await shot('makes-phone-versions-sheet');
      await click('dialog.ms-sheet[open] .makes-sheet-row:last-child');
      await waitFor("!document.querySelector('dialog.ms-sheet[open]') && document.querySelector('.makes-page .makes-phone-version')?.textContent === 'v1'", 15000);
      await click('.makes-page .makes-phone-close');
      await waitFor(`document.querySelectorAll('.makes-grid .makes-card').length === ${total}`, 15000);
      // The gallery's +: one sheet to start a design or a make.
      assert.equal(await js("getComputedStyle(document.querySelector('.makes-search')).display !== 'none' && document.querySelector('.makes-order').value"), 'newest', 'the phone gallery has its search, newest first');
      await openSheet('.makes-new', 'new');
      assert.deepEqual(await sheetRows(), ['New design', 'Design with a model', 'Make something in a chat']);
      await shot('makes-phone-new-sheet');
      await closeSheet();
      await shot('makes-phone-library');
      // In a chat: the Makes pane covers the screen, and a card or the picker opens it there.
      await navigate('chat', { sessionId: 's1', mobileConversation: true });
      await js(`import('/static/js/chatContent.js').then(m => m.openArtifact('s1', '/makes/${habit}', 'Make', null))`);
      await waitFor("document.querySelector('.makes-pane .makes-phone-version')?.textContent === 'v3'", 15000);
      await delay(500);
      await covers('.makes-pane', 'a make opened in a chat');
      assert.equal(await js("getComputedStyle(document.querySelector('.makes-pane .artifact-tab-panel:not([hidden]) .makes-head')).display"), 'none', 'the pane header gives way to the pills');
      assert.deepEqual(await small('.makes-pane button'), [], 'every control of the phone pane is a 44px target');
      assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true, 'the phone pane fits');
      await shot('makes-phone-chat-viewer');
      await openSheet('.makes-pane .makes-phone-version', 'versions');
      assert.deepEqual(await sheetRows(), ['Version 3', 'Version 2', 'Version 1']);
      await click('dialog.ms-sheet[open] .makes-sheet-row:nth-child(2)');
      await waitFor("!document.querySelector('dialog.ms-sheet[open]') && document.querySelector('.makes-pane .makes-phone-version')?.textContent === 'v2'", 15000);
      await openSheet('.makes-pane .makes-phone-more', 'more');
      assert.deepEqual(await sheetRows(), ['Version history', 'Show the code', 'Open in Library', 'Makes in this chat', 'Close this make']);
      await closeSheet();
      // A file has comments: the sheet lists them, and its + starts one.
      await js("import('/static/js/chatContent.js').then(m => m.openArtifact('s1', '/generated-files/012345abcdef_project-brief.md', 'project-brief.md', null))");
      await waitFor("!!document.querySelector('.makes-pane .artifact-tab-panel:not([hidden]) .artifact-document') && !document.querySelector('.makes-pane .makes-phone-comments').hidden", 15000);
      await openSheet('.makes-pane .makes-phone-comments', 'comments');
      assert.equal(await js("document.querySelector('dialog.ms-sheet[open] .makes-sheet-empty p').textContent"), 'No comments yet');
      await shot('makes-phone-comments-sheet');
      await click('dialog.ms-sheet[open] .makes-sheet-add');
      await waitFor("!document.querySelector('dialog.ms-sheet[open]') && document.querySelector('.makes-pane .artifact-tab-panel:not([hidden]) .artifact-select')?.getAttribute('aria-pressed') === 'true'");
      await click('.makes-pane .makes-phone-close');
      await waitFor("!document.querySelector('.chat-layout .makes-pane')");
      await closePane();
      // A design: the same pills, with its comments and versions in the canvas's own sheets and its exports in Share and export.
      const designId = await js("fetch('/api/designs').then(r => r.json()).then(d => d[0]?.id || '')");
      if (designId) {
        await navigate('chat', { sessionId: 's1', mobileConversation: true });
        await js(`import('/static/js/chatContent.js').then(m => m.openDesignTab('s1', ${q(designId)}, null))`);
        await waitFor("!!document.querySelector('.makes-pane .design-canvas') && document.querySelector('.makes-pane .makes-phone-comments')?.hidden === false && document.querySelector('.makes-pane .makes-phone-badge')?.textContent === 'Design'", 15000);
        await delay(600);
        await covers('.makes-pane', 'a design opened in a chat');
        assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true, 'the phone design fits');
        await shot('makes-phone-design');
        await openSheet('.makes-pane .makes-phone-share', 'share');
        assert.equal((await sheetRows())[0], 'HTML zip (opens offline)', 'a design exports from the sheet');
        await shot('makes-phone-design-export-sheet');
        await closeSheet();
        await click('.makes-pane .makes-phone-comments');
        await waitFor("!!document.querySelector('dialog.ms-sheet[open] .design-panel-sheet')");
        await delay(450);
        assert.equal(await js("document.querySelector('dialog.ms-sheet[open] .ms-sheet-header h2').textContent"), 'Comments');
        await shot('makes-phone-design-comments-sheet');
        await closeSheet();
        await click('.makes-pane .makes-phone-close');
        await waitFor("!document.querySelector('.chat-layout .makes-pane')");
        await closePane();
        await navigate('library', { section: 'designs', designId });
        await waitFor("!!document.querySelector('.design-page .design-canvas') && document.querySelector('.design-page .makes-phone-badge')?.textContent === 'Design'", 15000);
        await delay(600);
        await covers('.design-page', 'a design opened from Library');
        assert.equal(await js("(() => { const m = document.querySelector('.ms-menu-btn'); return !m || m.hidden || !m.getClientRects().length; })()"), true, 'no sidebar menu button over a full-screen design');
        assert.deepEqual(await small('.design-page .makes-phone-bar button'), [], 'every pill control of the design page is a 44px target');
        await shot('makes-phone-design-library');
        await click('.design-page .makes-phone-close');
        await waitFor("!document.querySelector('.design-page')", 15000);
        await navigate('chat', { sessionId: 's1', mobileConversation: true });
      }
      // Wider than a phone, the pills are not shown at all.
      win.setContentSize(1440, 900); await delay(300);
      await js(`import('/static/js/chatContent.js').then(m => m.openArtifact('s1', '/makes/${habit}', 'Make', null))`);
      await waitFor("!!document.querySelector('.makes-pane .makes-stepper:not([hidden])')", 15000);
      assert.equal(await js("getComputedStyle(document.querySelector('.makes-pane .makes-phone-bar')).display"), 'none', 'the desktop pane has no phone pills');
      assert.notEqual(await js("getComputedStyle(document.querySelector('.makes-pane .artifact-tab-panel:not([hidden]) .makes-head')).display"), 'none', 'the desktop pane keeps its header');
      await closePane();
      win.setContentSize(390, 844); await delay(300);
      await gallery(total);
      await click(card(notes));
      await waitFor("!!document.querySelector('.makes-page .artifact-document h1')", 15000);
      console.log('PASS makes phone (full screen under pills; share, more, versions, comments and new as bottom sheets; desktop unchanged)');
    }
    win.setContentSize(1440, 900); await delay(300);

    // An app's picture from the render worker: drawn only in the make partition, under the guards an app has in the pane.
    const designRender = require('../electron/designRender.js');
    const png = (await designRender.renderMake(base, { id: 'check', make: true, kind: 'png', w: 960, h: 600,
      path: `/api/makes/${habit}/frame?v=3&channel=kthumb${habit.slice(0, 6)}` })).body;
    const picture = nativeImage.createFromBuffer(png);
    const size = picture.getSize();
    const bitmap = picture.toBitmap();
    const colours = new Set();
    for (let i = 0; i < bitmap.length; i += 4 * 97) colours.add(bitmap.readUInt32LE(i));
    assert.ok(size.width === 960 && size.height === 600 && colours.size > 3, `the app's picture is a real drawing: ${JSON.stringify(size)}, ${colours.size} colours`);
    await assert.rejects(designRender.renderMake(base, { id: 'bad', make: true, kind: 'png', w: 960, h: 600, path: `/api/makes/${habit}/frame?v=3&channel=other123` }), /refused/);
    // Review M2: an app that never finishes loading, never readies its fonts or never runs an animation frame gives up
    // at the deadline (shortened here), its window destroyed, and the worker draws the next app normally.
    const job = id => ({ id: `check-${id}`, make: true, kind: 'png', w: 960, h: 600, deadline_ms: 3000, path: `/api/makes/${id}/frame?v=1&channel=kthumb${id.slice(0, 6)}` });
    const extraIds = [];
    for (const [name, html] of Object.entries(HANGS)) {
      const id = await apps.addMake('s1', 'app', `Hangs ${name}`, html);
      extraIds.push(id);
      const started = Date.now();
      // Raced against 12 s so a worker without the deadline (8b1c3c57) fails here instead of hanging the run.
      const outer = new Promise((_, reject) => setTimeout(() => reject(new Error('still drawing after 12 s')), 12000));
      await assert.rejects(Promise.race([designRender.renderMake(base, job(id)), outer]), /did not draw within/, `the ${name} app gives up at the deadline`);
      assert.ok(Date.now() - started < 9000, `the ${name} app was given up on in time (${Date.now() - started} ms)`);
      const alive = () => allContents.getAllWebContents().filter(wc => !wc.isDestroyed() && wc.getURL().includes(`/api/makes/${id}/`)).length;
      for (let i = 0; i < 40 && alive(); i++) await delay(50);    // destroying a page stuck in a loop finishes on a later tick
      assert.equal(alive(), 0, `the ${name} app's window is gone`);
    }
    const after = nativeImage.createFromBuffer((await designRender.renderMake(base, job(habit))).body);
    assert.equal(after.getSize().width, 960, 'the worker draws the next app after a hung one');
    // Review L1: drawing gives the app no user gesture (it would paint itself red with one).
    const gestureId = await apps.addMake('s1', 'app', 'Gesture', GESTURE);
    const gesture = nativeImage.createFromBuffer((await designRender.renderMake(base, job(gestureId))).body).toBitmap();
    const middle = (300 * 960 + 480) * 4;     // BGRA
    assert.ok(gesture[middle + 2] < 60 && gesture[middle + 1] > 90, `the app drawn has no user activation (red ${gesture[middle + 2]}, green ${gesture[middle + 1]})`);
    for (const id of [...extraIds, gestureId]) await apps.call('POST', `/__test/makes/${id}/delete`, {});   // the gallery's counts below stay as they were

    // -- makes-gallery-filter -----------------------------------------------------------------------------------------
    await gallery(total);
    const ids = () => cards().then(list => list.map(c => c.id));
    await click('.makes-filter [data-make-type="app"]');
    await waitFor("document.querySelectorAll('.makes-grid .makes-card').length === 2");
    assert.deepEqual(await ids(), [quiz, habit], 'Apps');
    await click('.makes-filter [data-make-type="document"]');
    await waitFor("document.querySelectorAll('.makes-grid .makes-card').length === 1");
    assert.deepEqual(await ids(), [notes], 'Documents');
    await click('.makes-filter [data-make-type="design"]');
    await waitFor(`document.querySelectorAll('.makes-grid .makes-card').length === ${designCount}`);
    assert.ok((await cards()).every(c => c.kind === 'design'), 'Designs');
    await click('.makes-filter [data-make-type="all"]');
    await search('chat s2');
    await waitFor("document.querySelectorAll('.makes-grid .makes-card').length === 2");
    assert.deepEqual(await ids(), [quiz, fn], 'search finds a make by its chat');
    await search('flow');
    await waitFor("document.querySelectorAll('.makes-grid .makes-card').length === 1");
    await search('no such make anywhere');
    await waitFor("!!document.querySelector('.makes-grid .empty-state-title') && document.querySelector('.makes-grid .empty-state-title').textContent === 'No makes match'");
    await search('');
    await js("(() => { const s = document.querySelector('.makes-order'); s.value = 'oldest'; s.dispatchEvent(new Event('change')); return true; })()");
    await waitFor(`document.querySelectorAll('.makes-grid .makes-card').length === ${total}`);
    const oldest = (await cards()).filter(c => c.kind !== 'design').map(c => c.id);
    assert.deepEqual(oldest, [habit, notes, flow, fn, quiz], 'sorted by last update, oldest first');
    await shot('makes-d-filter');
    console.log('PASS makes gallery filter');

    // -- makes-remix ----------------------------------------------------------------------------------------------------
    const before = await apps.call('GET', `/api/makes/${habit}`);
    const s1Before = (await apps.call('GET', '/api/makes?chat=s1')).map(m => m.id).sort();
    await gallery(total);
    await menu(habit, 'remix');
    await waitFor("!!document.querySelector('.makes-pane .artifact-tab-panel:not([hidden]) h2') && document.querySelector('.makes-pane .artifact-tab-panel:not([hidden]) h2').textContent === 'Habit tracker'", 15000);
    const listedNow = await apps.call('GET', '/api/makes/gallery');
    const copy = listedNow.find(m => m.title === 'Habit tracker' && m.id !== habit);
    assert.ok(copy, 'the remix is a new make');
    assert.notEqual(copy.session_id, 's1');
    const seeded = await apps.call('GET', `/__test/sessions/${copy.session_id}`);
    assert.equal(seeded.title, 'Remix of Habit tracker');
    assert.ok(seeded.messages.length === 1 && seeded.messages[0].role === 'assistant' && seeded.messages[0].content.includes(`(/makes/${copy.id})`), 'the new chat is seeded with a reply naming the copy');
    assert.equal(copy.latest, 1);
    assert.deepEqual(await apps.call('GET', `/api/makes/${habit}`), before, 'the source is untouched');
    assert.deepEqual((await apps.call('GET', '/api/makes?chat=s1')).map(m => m.id).sort(), s1Before, 'its chat is untouched');
    assert.equal(await frameText(copy.id, '#h', t => t === 'Habit tracker v3'), 'Habit tracker v3', 'the copy runs beside the new chat');
    await shot('makes-d-remix');
    await closePane();
    // Duplicate: an independent copy in the same chat.
    await gallery(total + 1);
    await menu(notes, 'duplicate');
    await waitFor(`document.querySelectorAll('.makes-grid .makes-card').length === ${total + 2}`);
    assert.ok((await cards()).some(c => /Release notes \(copy\)/.test(c.text) && c.id !== notes), 'Duplicate adds a copy');
    console.log('PASS makes remix');

    // -- makes-delete-restore ------------------------------------------------------------------------------------------
    await apps.call('POST', `/api/makes/${quiz}/storage`, { op: 'set', key: 'best', value: 42 });
    // A browser (no desktop shell): nothing is asked or deleted, and the page says where to do it.
    await gallery(total + 2);
    await js("delete window.jarvis; true");
    await menu(quiz, 'delete');
    await waitFor("[...document.querySelectorAll('#toast-host .toast')].some(t => t.textContent.includes('desktop app or the iPhone app'))");
    assert.ok(await apps.call('GET', `/api/makes/${quiz}`), 'nothing was deleted without the shell');
    // The desktop way, with a stand-in shell that does what electron/content-trash.js does after its prompt.
    const secret = apps.state.desktop;
    await js(`window.__trashAsked = []; window.jarvis = { contentTrash: { act: async request => {
      window.__trashAsked.push(request);
      const post = (step) => fetch('/api/content-trash/internal/' + step, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Kairos-Desktop': ${q(secret)} }, body: JSON.stringify({ nonce: request.nonce }) });
      const described = await (await post('describe')).json();
      window.__trashAsked.push(described);
      // Delete forever: the shell's own prompt (electron/content-trash.js promptFor) answered Cancel or Delete forever.
      if (described.action === 'forever' && !window.__confirm) return { ok: false, cancelled: true, message: 'Nothing was changed.' };
      const done = await post('act');
      const answer = await done.json().catch(() => null);
      window.__trashAsked.push({ status: done.status, answer });
      return done.ok ? { ok: true, result: answer } : { ok: false, message: String(answer?.detail?.message || answer?.detail || 'refused') };
    } } }; true`);
    await menu(quiz, 'delete');
    await waitFor(`!document.querySelector('${card(quiz)}')`, 15000).catch(async error => {
      throw new Error(`${error.message}: asked ${JSON.stringify(await js('window.__trashAsked'))}, toasts ${JSON.stringify(await js("[...document.querySelectorAll('#toast-host .toast')].map(t => t.textContent)"))}`);
    });
    const asked = await js('window.__trashAsked');
    assert.equal(asked[1].kind, 'make'); assert.equal(asked[1].name, 'Quiz');
    assert.equal((await apps.call('GET', '/api/makes/gallery')).some(m => m.id === quiz), false, 'gone from the gallery');
    await click('.makes-trash-toggle');
    await waitFor(`!!document.querySelector('.makes-trash-card[data-make-id="${quiz}"]')`);
    assert.match(await js(`document.querySelector('.makes-trash-card[data-make-id="${quiz}"]').textContent`), /Quiz.*30 days left/);
    await shot('makes-d-recently-deleted');
    await click(`.makes-trash-card[data-make-id="${quiz}"] .makes-restore`);
    await waitFor(`!document.querySelector('.makes-trash-card[data-make-id="${quiz}"]')`, 15000);
    await click('.makes-trash-toggle');
    await waitFor(`!!document.querySelector('${card(quiz)}')`);
    assert.equal((await apps.call('POST', `/api/makes/${quiz}/storage`, { op: 'get', key: 'best' })).value, 42, 'restored with its storage');
    assert.ok((await apps.call('GET', '/api/makes?chat=s2')).some(m => m.id === quiz), 'its chat lists it again');

    // -- makes-delete-forever (2026-12-02) ------------------------------------------------------------------------------
    // Recently deleted's Delete forever: a danger button, a 44px target on a phone, reached and pressed with the keyboard;
    // the shell's prompt says it cannot be undone; Cancel keeps it (focus back on the button), Delete forever removes it
    // through the real routes (its versions and storage gone, not restorable) and focus moves on sensibly.
    const promptWords = require('../electron/content-trash.js').promptFor({ action: 'forever', kind: 'make', name: 'Scratch' });
    assert.deepEqual([promptWords.message, promptWords.buttons, promptWords.cancelId], ['Delete the make "Scratch" forever?', ['Cancel', 'Delete forever'], 0]);
    assert.match(promptWords.detail, /This cannot be undone\./, 'the confirm says it cannot be undone');
    const scratch = await apps.addMake('s2', 'app', 'Scratch', HABIT(1).replace('Habit tracker', 'Scratch'));
    await apps.addVersion(scratch, 's2', HABIT(2).replace('Habit tracker', 'Scratch'));
    await apps.call('POST', `/api/makes/${scratch}/storage`, { op: 'set', key: 'k', value: 1 });
    // Made behind the page's back: drop the page's cached reads, then open Library > Makes afresh.
    await js("import('/static/js/api.js').then(m => { m.clearSharedReads(); return true; })");
    await navigate('chat', { sessionId: 's1' });
    await waitFor("!!document.querySelector('.chat-layout')");
    await navigate('library', { section: 'makes' });
    await waitFor(`!!document.querySelector('${card(scratch)}')`, 15000).catch(async error => {
      throw new Error(`${error.message}: cards ${JSON.stringify((await cards()).map(c => c.text.slice(0, 40)))}`);
    });
    await menu(scratch, 'delete');
    await waitFor(`!document.querySelector('${card(scratch)}')`, 15000);
    await click('.makes-trash-toggle');
    const row = `.makes-trash-card[data-make-id="${scratch}"]`;
    const purge = `${row} .makes-purge`;
    await waitFor(`!!document.querySelector(${q(purge)})`);
    const look = await js(`(() => { const b = document.querySelector(${q(purge)}); const probe = document.createElement('span'); probe.style.color = 'var(--danger)'; document.body.append(probe);
      const danger = getComputedStyle(probe).color; probe.remove();
      return { tag: b.tagName, type: b.type, danger: b.classList.contains('danger'), colour: getComputedStyle(b).color === danger, label: b.getAttribute('aria-label'), text: b.textContent, tab: b.tabIndex }; })()`);
    assert.deepEqual(look, { tag: 'BUTTON', type: 'button', danger: true, colour: true, label: 'Delete Scratch forever', text: 'Delete forever', tab: 0 }, 'a danger button named for its make');
    await shot('makes-purge-recently-deleted');
    win.setContentSize(390, 844); await delay(500);
    const targets = await js(`[...document.querySelectorAll(${q(row + ' :is(.makes-restore, .makes-purge)')})].map(b => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })`);
    assert.ok(targets.length === 2 && targets.every(([w, h]) => w >= 44 && h >= 44), `Restore and Delete forever are 44px targets on a phone: ${JSON.stringify(targets)}`);
    assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true, 'the phone Recently deleted fits');
    await shot('makes-purge-recently-deleted-phone');
    // The keyboard: Tab from Restore reaches Delete forever; Enter presses it.
    // Enter needs its char event too, as a real key press sends, for the button to click.
    const key = async code => {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: code });
      if (code === 'Enter') win.webContents.sendInputEvent({ type: 'char', keyCode: String.fromCharCode(13) });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: code });
      await delay(150);
    };
    win.focus(); win.webContents.focus();
    await js(`document.querySelector(${q(row + ' .makes-restore')}).focus(); true`);
    await key('Tab');
    assert.equal(await js(`document.activeElement === document.querySelector(${q(purge)})`), true, 'Tab reaches Delete forever');
    // Cancel at the prompt: nothing removed, focus back on the button.
    await js('window.__confirm = false; window.__trashAsked = []; true');
    await key('Enter');
    await waitFor("window.__trashAsked.some(a => a && a.action === 'forever')", 15000);
    await delay(300);
    const cancelled = await js('window.__trashAsked');
    assert.equal(cancelled.length, 2, `cancelled after describe, nothing acted: ${JSON.stringify(cancelled)}`);
    assert.deepEqual([cancelled[1].action, cancelled[1].kind, cancelled[1].name], ['forever', 'make', 'Scratch'], 'the shell is told what it is for by the backend');
    assert.ok(await js(`!!document.querySelector(${q(row)})`), 'Cancel keeps the row');
    assert.equal(await js(`document.activeElement === document.querySelector(${q(purge)})`), true, 'focus is back on Delete forever after Cancel');
    const inTrash = async () => (await apps.call('GET', '/api/content-trash?area=makes')).items.some(i => i.id === scratch);
    assert.equal(await inTrash(), true, 'still in Recently deleted');
    // Delete forever at the prompt: gone for good.
    await js('window.__confirm = true; window.__trashAsked = []; true');
    await key('Enter');
    await waitFor(`!document.querySelector(${q(row)})`, 15000).catch(async error => {
      throw new Error(`${error.message}: asked ${JSON.stringify(await js('window.__trashAsked'))}, toasts ${JSON.stringify(await js("[...document.querySelectorAll('#toast-host .toast')].map(t => t.textContent)"))}`);
    });
    const acted = await js('window.__trashAsked');
    assert.equal(acted[2]?.status, 200, `acted: ${JSON.stringify(acted)}`);
    assert.equal(acted[2].answer.message, 'Deleted the make Scratch forever.');
    assert.equal(await inTrash(), false, 'gone from Recently deleted');
    await assert.rejects(apps.call('GET', `/api/makes/${scratch}`), /404/, 'and not back in the gallery');
    await waitFor("[...document.querySelectorAll('#toast-host .toast')].some(t => t.textContent.includes('Deleted the make Scratch forever.'))");
    assert.equal(await js("document.activeElement === document.querySelector('.makes-trash-toggle')"), true, 'with no rows left, focus goes to the Recently deleted toggle');
    win.setContentSize(1440, 900); await delay(300);
    await click('.makes-trash-toggle');
    await waitFor(`!!document.querySelector('${card(quiz)}') && !document.querySelector('${card(scratch)}')`);
    console.log('PASS makes delete forever');
    // The design page's own Delete goes to the trash too (fix pass): it asks the trash routes for a code, never DELETE /api/designs.
    const designId = await js("fetch('/api/designs').then(r => r.json()).then(d => d[0].id)");
    await navigate('library', { section: 'designs', designId });
    await waitFor(`!!document.querySelector('.design-page[data-design-id="${designId}"]')`, 15000);
    await js("window.__requests = []; window.__realFetch = window.fetch; window.fetch = (url, init = {}) => { window.__requests.push({ url: String(url), method: (init && init.method) || 'GET', body: (init && init.body) || null }); return window.__realFetch(url, init); }; true");
    const beforeDesign = errors.length;
    await js("[...document.querySelectorAll('.design-page button.danger')].find(b => b.textContent === 'Delete').click(); true");
    await waitFor("window.__requests.some(r => r.url.includes('/api/content-trash/ask'))");
    await delay(600);
    const sentByPage = await js('window.__requests');
    await js('window.fetch = window.__realFetch; delete window.__realFetch; delete window.__requests; true');
    const designAsk = sentByPage.find(r => r.url.includes('/api/content-trash/ask'));
    assert.deepEqual(JSON.parse(designAsk.body), { action: 'delete', kind: 'design', id: designId }, 'the design page asks the trash for a code');
    assert.ok(!sentByPage.some(r => r.method === 'DELETE'), `the design page never hard-deletes: ${JSON.stringify(sentByPage)}`);
    // The demo's design lives in the fake UI server, not in the real trash routes' store, so the ask answers 404: only that is logged.
    const designLogged = errors.splice(beforeDesign);
    assert.ok(designLogged.every(line => /status of 404/.test(line)), `only the ask's 404 was logged: ${designLogged}`);
    await js('delete window.jarvis; delete window.__trashAsked; true');
    console.log('PASS makes delete and restore');

    // -- makes-app-storage ---------------------------------------------------------------------------------------------
    const keeper = await apps.addMake('s1', 'app', 'Keeper', STORE_APP);
    const other = await apps.addMake('s1', 'app', 'Other keeper', STORE_APP);
    const openMake = async id => {
      await closePane();
      await js(`import('/static/js/chatContent.js').then(m => m.openArtifact('s1', '/makes/${id}', 'Make', null))`);
      await waitFor("document.querySelector('.makes-pane .artifact-tab-panel:not([hidden]) .makes-view')?.dataset.ready === 'true'", 15000);
    };
    await navigate('chat', { sessionId: 's1' });
    await waitFor("!!document.querySelector('.chat-layout')");
    await openMake(keeper);
    assert.equal(await frameText(keeper, '#out', t => t.startsWith('notes:')), 'notes:null', 'empty at first');
    await inFrame(keeper, "document.getElementById('save').click(); true");
    assert.equal(await frameText(keeper, '#out', t => t === 'saved' || t.startsWith('error')), 'saved');
    await openMake(other);
    assert.equal(await frameText(other, '#out', t => t.startsWith('notes:') || t.startsWith('error')), 'notes:null', 'another make does not see it');
    await openMake(keeper);
    assert.equal(await frameText(keeper, '#out', t => t.startsWith('notes:')), 'notes:{"text":"Buy milk","n":2}', 'the value survives the app being opened again');
    assert.equal(await inFrame(keeper, "(() => { try { localStorage.length; return 'open'; } catch (e) { return 'blocked'; } })()"), 'blocked', 'browser storage stays closed');
    const before413 = errors.length;
    await inFrame(keeper, 'window.fill(); true');
    const filled = await frameText(keeper, '#out', t => t.startsWith('['));
    const steps = JSON.parse(filled);
    assert.deepEqual(steps.slice(0, 5), ['ok', 'ok', 'ok', 'ok', 'ok'], filled);
    assert.match(steps[5], /^refused: .*5 MB/, 'a write past 5 MB is refused');
    // The refused write is an HTTP 413 from the storage route, which the renderer logs as a failed load: that one only.
    const logged = errors.splice(before413);
    assert.ok(logged.every(line => /status of 413/.test(line)), `only the refused write was logged: ${logged}`);
    assert.equal((await apps.call('POST', `/api/makes/${keeper}/storage`, { op: 'get', key: 'big4' })).value.length, 900000, 'the earlier writes stay');
    await shot('makes-d-app-storage');
    await closePane();
    console.log('PASS makes app storage');

    // -- makes-export-storage --------------------------------------------------------------------------------------------
    {
      const fs = require('node:fs');
      const os = require('node:os');
      const pathMod = require('node:path');
      const { BrowserWindow } = require('electron');
      const { pathToFileURL } = require('node:url');
      const dir = fs.mkdtempSync(pathMod.join(os.tmpdir(), 'kairos-export-check-'));
      const save = async (id, name) => {
        const text = await js(`fetch('/api/makes/${id}/export').then(r => r.ok ? r.text() : Promise.reject(new Error('export ' + r.status)))`);
        const file = pathMod.join(dir, name);
        fs.writeFileSync(file, text, 'utf8');
        return { file, url: pathToFileURL(file).href, text };
      };
      const keeperFile = await save(keeper, 'Keeper-v1.html');
      const otherFile = await save(other, 'Other-keeper-v1.html');
      assert.ok(!keeperFile.text.includes('big4') && !keeperFile.text.includes(keeper), "Kairos's saved values and the make's id are not in the file");
      // A plain browser window: its own throwaway partition, file:// as a person double-clicking the file gets.
      const partition = `kairos-export-check-${Date.now()}`;
      const windows = [];
      const logs = [];
      const open = async url => {
        const w = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false } });
        windows.push(w);
        w.webContents.on('console-message', (...args) => { const e = args[0]; logs.push(String(e && typeof e === 'object' && 'message' in e ? e.message : args[2])); });
        await w.loadURL(url);
        return w;
      };
      const textIn = async (w, want, inFrame = false) => {
        let text = '';
        for (let i = 0; i < 150; i++) {
          const target = inFrame ? w.webContents.mainFrame.frames[0] : w.webContents;
          text = target ? await target.executeJavaScript("document.getElementById('out')?.textContent || ''").catch(() => '') : '';
          if (want(text)) return text;
          await delay(80);
        }
        return text;
      };
      const reload = async w => { const done = new Promise(r => w.webContents.once('did-finish-load', r)); w.webContents.reload(); await done; };
      try {
        let w = await open(keeperFile.url);
        assert.equal(await textIn(w, t => t.startsWith('notes:') || t.startsWith('error')), 'notes:null', 'the exported app starts empty');
        await w.webContents.executeJavaScript("document.getElementById('save').click(); true");
        assert.equal(await textIn(w, t => t === 'saved' || t.startsWith('error')), 'saved');
        await reload(w);
        assert.equal(await textIn(w, t => t.startsWith('notes:')), 'notes:{"text":"Buy milk","n":2}', 'the value survives a reload of the file');
        w.destroy();
        w = await open(keeperFile.url);
        assert.equal(await textIn(w, t => t.startsWith('notes:')), 'notes:{"text":"Buy milk","n":2}', 'and a new window on the same file');
        const o = await open(otherFile.url);
        assert.equal(await textIn(o, t => t.startsWith('notes:') || t.startsWith('error')), 'notes:null', 'another exported make does not see it');
        const entries = await w.webContents.executeJavaScript('Object.keys(localStorage).sort()');
        assert.equal(entries.length, 1, `one localStorage entry per make that saved: ${entries}`);
        assert.match(entries[0], /^kairos-make:[0-9a-f]{16}$/);
        // The quota, as in Kairos: six 900 KB writes, the sixth refused with "5 MB"; the five are there after a reload.
        await w.webContents.executeJavaScript('window.fill(); true');
        const filledOut = JSON.parse(await textIn(w, t => t.startsWith('[')));
        assert.deepEqual(filledOut.slice(0, 5), ['ok', 'ok', 'ok', 'ok', 'ok'], JSON.stringify(filledOut));
        assert.match(filledOut[5], /^refused: This app's storage is full \(5 MB per app\)/, 'a write past 5 MB is refused');
        await reload(w);
        await textIn(w, t => t.startsWith('notes:'));
        const after = await w.webContents.executeJavaScript("Promise.all([kairos.storage.keys(), kairos.storage.get('big4')]).then(([k, v]) => ({ keys: k, big4: v && v.length }))");
        assert.deepEqual(after, { keys: ['big0', 'big1', 'big2', 'big3', 'big4', 'notes'], big4: 900000 }, 'after a reload the earlier writes are all kept and the refused one is not');
        assert.deepEqual(logs.filter(l => /kairos\.storage/.test(l)), [], 'no storage warning where the browser keeps data');
        // No browser storage (a sandboxed frame has an opaque origin, like a locked-down or private viewer): the console
        // says so and the app works in memory.
        const host = pathMod.join(dir, 'sandboxed.html');
        fs.writeFileSync(host, `<!doctype html><iframe sandbox="allow-scripts" src="${pathMod.basename(keeperFile.file)}"></iframe>`, 'utf8');
        const s = await open(pathToFileURL(host).href);
        assert.equal(await textIn(s, t => t.startsWith('notes:') || t.startsWith('error'), true), 'notes:null', 'no browser storage: it still runs, empty');
        await s.webContents.mainFrame.frames[0].executeJavaScript("document.getElementById('save').click(); true");
        assert.equal(await textIn(s, t => t === 'saved' || t.startsWith('error'), true), 'saved', 'and saves in memory');
        assert.equal(await s.webContents.mainFrame.frames[0].executeJavaScript("kairos.storage.get('notes').then(v => v.text)"), 'Buy milk');
        for (let i = 0; i < 40 && !logs.some(l => /kairos\.storage: this browser will not keep data/.test(l)); i++) await delay(50);
        assert.ok(logs.some(l => /^kairos\.storage: this browser will not keep data for this file \(SecurityError\)/.test(l)), `the console says so: ${JSON.stringify(logs)}`);
        console.log('PASS makes export storage');
      } finally {
        for (const w of windows) if (!w.isDestroyed()) w.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  } finally {
    await js('delete window.jarvis; true').catch(() => {});
    await setTheme(startTheme === 'night' ? 'night' : 'default');
    win.setContentSize(1440, 900); await delay(250);
  }
  return shots;
}

module.exports = { run };
