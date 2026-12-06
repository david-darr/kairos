// The chat workspace and the chat's ONE right-side panel (2026-12-03; one panel and four views, 2026-12-04).
// Files: static/js/chatSidePanel.js, chatWorkspacePane.js, chatWorkspaceTree.js, chatSessionRail.js, static/css/chat-workspace.css.
// Run with `ui-smoke.cjs --chat-workspace-only`; the full run includes it.
//
// The demo backend (demo/fixtures.js, workspaceDemo) stands in for a chat's workspace: a small project called "capstone"
// with six files changed in the chat (a JSX page, two SQL files, a Markdown write-up, an HTML page and its style sheet).
// Chat s1 has a workspace (its family and rail answers say so); chat s2 is a plain chat and has none.
// Checked, in Night and Parchment at the desktop width and at 1100 px:
//   Code      the Workspace button opens it in the side panel beside the chat; the tree lists "Changed in this chat" first,
//             then the folder, one level at a time; the newest changed file opens in a tab with line numbers and syntax
//             colours, green lines it added and a red line it removed; read only; tabs close (button and Ctrl+W); arrow
//             keys move in the tree; Escape closes it and focus goes back to the button; no sideways scroll.
// And once, at the desktop width:
//   one panel the Session view and the workspace are the same box: same element, same top, right and bottom edge, same
//             56 px header, the close button in the same place; a trigger switches what is inside; never two at once; the
//             chat's other side panes (Makes) take the same place with the same header; the header lines up with the chat's.
//   reason    a plain chat offers no workspace (no button, no Changes section); a chat with one shows Changes in its
//             Session view, and "View changes" opens the Changes view.
//   views     Changes (each file, its diff), Document (a Markdown file as a page, new blocks tinted, Source goes to the
//             code), Website (an HTML file in a locked frame: no script, no link, its style sheet put in; three widths).
//   cards     a reply's file card (kairos:open-workspace-file) opens the workspace at that file in a chat that has one,
//             and is left alone in a chat that has none.
//   top blur  the shared top blur is on the chat with the workspace open.
//   live      a file written in a chat never opens the workspace by itself: it only offers the Workspace button.
//   phone     the workspace is a full sheet with its views in a bar under the header.
// Pictures go to CHAT_WORKSPACE_SHOTS (default data/ui-review/chat-workspace).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ js, win, waitFor, delay, navigate, demoState, root }) => {
  const folder = process.env.CHAT_WORKSPACE_SHOTS || path.join(root, 'data', 'ui-review', 'chat-workspace');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const shot = async name => { await delay(350); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const key = async (name, code, vk, modifiers = 0) => {
    const base = { key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw Error('Nothing at ' + ${q(selector)}); n.focus(); n.click(); return true; })()`);
  const active = () => js("(() => { const a = document.activeElement; return a ? (a.getAttribute('aria-label') || a.dataset.path || a.className || a.tagName) : ''; })()");
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const openChat = async id => {
    await navigate('chat', { sessionId: id });
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)} && document.querySelectorAll('#chat-messages .msg').length > 0`);
  };
  // Above 1100 px the header has a Workspace button; at 1100 and below it is a row in the Chat tools menu.
  const button = '.chat-pane-icon[aria-label="Workspace"]';
  const tools = '.chat-phone-tools > button[aria-label="Chat tools"]';
  const railButton = '.chat-family-toggle';
  const pane = '.chat-workspace-pane';
  const panel = '#chat-side-panel';
  const view = () => js(`(() => { const p = document.querySelector(${q(panel)}); return p && !p.hidden ? p.dataset.view : null; })()`);
  const mode = () => js(`document.querySelector(${q(pane)})?.dataset.mode || null`);
  const offered = () => waitFor(`(() => { const b = document.querySelector(${q(button)}); return !!b && !b.hidden; })()`);
  const menuRow = "[...document.querySelectorAll('.chat-phone-tools .overflow-menu button')].find(b => b.textContent.trim() === 'Workspace')";
  const openPane = async narrow => {
    if (!narrow) { await offered(); await click(button); return; }
    await delay(400);   // the family answer says whether the chat has a workspace
    await click(tools);
    await waitFor(`(() => { const b = ${menuRow}; return !!b && b.getClientRects().length > 0; })()`);
    await js(`${menuRow}.click()`);
  };
  const pickMode = id => js(`(() => { const b = [...document.querySelectorAll('${panel} .cw-modes [data-id=${q(id)}]')].find(n => n.getClientRects().length); if (!b) throw Error('No view button ' + ${q(id)}); b.focus(); b.click(); return true; })()`);
  const tabs = () => js(`[...document.querySelectorAll('${pane} .cw-filebar .cw-tab')].map(t => t.querySelector('.cw-tab-name').textContent + (t.classList.contains('on') ? '*' : ''))`);
  const rows = group => js(`[...document.querySelectorAll('${pane} .cw-row[data-group=${q(group)}]')].map(r => r.dataset.path)`);
  const rect = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) return null; const r = n.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; })()`);
  // How many right-side surfaces the chat shows at this moment: the side panel and any stacked pane outside it (since 2026-12-05
  // a side pane is shown inside the panel, so it stays one).
  const surfaces = () => js("[...document.querySelectorAll('.chat-layout > .side-panel, .chat-layout .chat-stacked-pane:not(#chat-side-panel *)')].filter(n => !n.hidden && n.getClientRects().length).length");
  // Nothing in the workspace sticks out sideways: the page does not scroll across, and no box wider than its own width is left showing.
  const sideways = () => js(`(() => { const out = []; if (document.documentElement.scrollWidth > innerWidth + 1) out.push('page ' + document.documentElement.scrollWidth + ' > ' + innerWidth);
    for (const n of document.querySelectorAll('${panel}, ${panel} *')) { if (n.closest('.cm-scroller, .cw-tabs, .cw-tree-wrap, .cw-diff, .cw-viewport, .artifact-document') || !n.getClientRects().length) continue;
      if (n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX === 'visible') out.push((n.className || n.tagName) + ' ' + n.scrollWidth + ' > ' + n.clientWidth); }
    return out.slice(0, 5); })()`);
  // Closing the pane keeps its tabs for the window's life; each check here starts the workspace fresh.
  const forget = () => js("import('/static/js/chatWorkspacePane.js').then(m => (m.forgetWorkspaceTabs(), true))");
  const gone = async () => { await waitFor(`!document.querySelector(${q(pane)})`); await forget(); };
  const closePane = async () => { await key('Escape', 'Escape', 27); await gone(); };
  const CHANGED = ['src/CoursePage.jsx', 'db/schema.sql', 'db/seed.sql', 'docs/SQL-02 write-up.md', 'site/index.html', 'site/style.css'];

  try {
    await js("localStorage.setItem('kairos:chat-rail', 'closed'); localStorage.removeItem('kairos:chat-pane-width')");
    for (const width of [1440, 1100]) {
      win.setContentSize(width, 900); await delay(400);
      for (const [theme, look] of [['default', 'parchment'], ['night', 'night']]) {
        const label = `${look} ${width}px`;
        await setTheme(theme);
        await openChat('s1');
        const narrow = width <= 1100, opener = narrow ? tools : button;
        await waitFor(`!!document.querySelector(${q(opener)})`);
        if (!narrow) { await offered(); assert.equal(await js(`document.querySelector(${q(button)}).getAttribute('aria-pressed')`), 'false'); }
        await openPane(narrow);
        await waitFor(`!!document.querySelector('${pane} .cm-editor .cm-line')`);
        assert.equal(await view(), 'workspace', `${label}: the workspace is a view of the chat's side panel`);
        assert.equal(await js(`document.querySelector('${panel} .sp-title').textContent`), 'capstone', `${label}: the panel is titled with the folder`);
        if (!narrow) assert.equal(await js(`document.querySelector(${q(button)}).getAttribute('aria-pressed')`), 'true', `${label}: the button shows the workspace open`);
        // The tree: the changed files first (newest first), then the folder, read one level at a time.
        assert.deepEqual(await rows('changed'), CHANGED, `${label}: Changed in this chat, newest first: ${await rows('changed')}`);
        assert.deepEqual(await rows('folder'), ['db', 'docs', 'site', 'src', 'src/api.js', 'src/App.jsx', 'src/CoursePage.jsx', 'package.json', 'README.md'],
          `${label}: the folder lists one level at a time, folders first, and shows the open file inside its folder: ${await rows('folder')}`);
        assert.equal(await js(`document.querySelector('${pane} .cw-row[data-path="db"]').getAttribute('aria-expanded')`), 'false', `${label}: other folders stay shut, unread`);
        const labels = await js(`[...document.querySelectorAll('${pane} .cw-tree .cw-label')].map(n => n.textContent)`);
        assert.deepEqual(labels, ['Changed in this chat', 'capstone'], `${label}: group labels: ${labels}`);
        const marks = await js(`[...document.querySelectorAll('${pane} .cw-row[data-group="changed"] .cw-status')].map(n => n.textContent)`);
        assert.deepEqual(marks, ['M', 'M', 'A', 'M', 'A', 'A'], `${label}: status marks: ${marks}`);
        // The newest changed file is open in a tab.
        assert.deepEqual(await tabs(), ['CoursePage.jsx*'], `${label}: the newest changed file opens: ${await tabs()}`);
        const viewer = await js(`(() => { const pane = document.querySelector(${q(pane)});
          return { numbers: pane.querySelectorAll('.cm-lineNumbers .cm-gutterElement').length > 1, added: pane.querySelectorAll('.cm-line.cw-line-add').length,
            removed: [...pane.querySelectorAll('.cw-line-del')].map(n => n.textContent), colours: new Set([...pane.querySelectorAll('.cm-line span')].map(n => getComputedStyle(n).color)).size > 2,
            status: pane.querySelector('.cw-body .cw-status-bar')?.textContent || '' }; })()`);
        assert.ok(viewer.numbers, `${label}: line numbers`);
        assert.equal(viewer.added, 5, `${label}: the five lines the chat added are green`);
        assert.deepEqual(viewer.removed, ['      <p>Enrollment opens soon.</p>'], `${label}: the removed line is shown in red`);
        assert.ok(viewer.colours, `${label}: syntax colours`);
        assert.ok(/Read only/.test(viewer.status) && /JSX/.test(viewer.status) && /Green: added/.test(viewer.status), `${label}: status bar: ${viewer.status}`);
        // Read only: the editor refuses typing.
        const readOnly = await js(`import('/static/js/vendor/forge-vendor.js').then(cm => { const view = cm.EditorView.findFromDOM(document.querySelector('${pane} .cm-editor')); const before = view.state.doc.toString();
          view.contentDOM.focus(); view.dispatch({ changes: { from: 0, insert: 'x' }, filter: true }); return [view.state.readOnly, view.state.doc.toString() === before]; })`);
        assert.ok(readOnly[0], `${label}: the viewer is read only`);
        assert.equal(await js(`document.querySelector('${pane} .cm-content').getAttribute('aria-readonly')`), 'true', `${label}: and says so to a screen reader`);
        assert.deepEqual(await sideways(), [], `${label}: no sideways scroll`);
        // The header: the branch, and the four views with Code chosen and the lines added on Changes.
        const head = await js(`(() => { const p = document.querySelector(${q(panel)}), shown = n => !!n && n.getClientRects().length > 0;
          const modes = [...p.querySelectorAll('.cw-modes')].find(shown);
          return { branch: shown(p.querySelector('.cw-branch')) ? p.querySelector('.cw-branch').textContent : '', live: shown(p.querySelector('.sp-actions .cw-live')),
            modes: [...modes.children].map(b => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')), inHead: !!modes.closest('.sp-head') }; })()`);
        assert.deepEqual(head.modes, ['Code*', 'Changes+40', 'Document', 'Website'], `${label}: the four views: ${head.modes}`);
        assert.ok(!head.live, `${label}: nothing is being written, so no Live mark`);
        if (!narrow) { assert.ok(head.inHead, `${label}: the views sit in the header`); assert.equal(head.branch, 'feature/enrollments', `${label}: the branch is named`); }
        await shot(`code-${look}-${width}`);

        // Folder rows fold with a click; open a file from the folder in a second tab.
        await click(`${pane} .cw-row[data-group="folder"][data-path="src"]`);
        await waitFor(`!document.querySelector('${pane} .cw-row[data-group="folder"][data-path="src/App.jsx"]')`);
        assert.equal(await js(`document.querySelector('${pane} .cw-row[data-path="src"]').getAttribute('aria-expanded')`), 'false');
        await click(`${pane} .cw-row[data-group="folder"][data-path="src"]`);
        await waitFor(`!!document.querySelector('${pane} .cw-row[data-group="folder"][data-path="src/App.jsx"]')`);
        await click(`${pane} .cw-row[data-group="folder"][data-path="src/App.jsx"]`);
        await waitFor(`document.querySelectorAll('${pane} .cw-filebar .cw-tab').length === 2`);
        assert.deepEqual(await tabs(), ['CoursePage.jsx', 'App.jsx*'], `${label}: a second tab, selected: ${await tabs()}`);
        await waitFor(`!document.querySelector('${pane} .cw-cm').hidden && document.querySelector('${pane} .cm-content')?.textContent.includes('function App()')`);
        assert.equal(await js(`document.querySelectorAll('${pane} .cm-line.cw-line-add').length`), 0, `${label}: a file the chat did not change has no green`);
        assert.ok(await js(`document.querySelector('${pane} .cw-row[data-path="src/App.jsx"][data-group="folder"]').getAttribute('aria-selected') === 'true'`), `${label}: the tree marks the open file`);
        // Back to the first tab: its green lines are still there. A changed file opened from the changed list is the same tab.
        await click(`${pane} .cw-filebar .cw-tab:first-child .cw-tab-main`);
        await waitFor(`document.querySelectorAll('${pane} .cm-line.cw-line-add').length === 5`);
        await click(`${pane} .cw-row[data-group="changed"][data-path="src/CoursePage.jsx"]`);
        assert.equal((await tabs()).length, 2, `${label}: opening a file that is open does not add a tab`);
        // Ctrl+W closes the selected tab; the other one is selected.
        await key('w', 'KeyW', 87, 2);
        await waitFor(`document.querySelectorAll('${pane} .cw-filebar .cw-tab').length === 1`);
        assert.deepEqual(await tabs(), ['App.jsx*'], `${label}: Ctrl+W closed the tab: ${await tabs()}`);
        // The close button closes the last one; the viewer says what to do and focus lands on the tree.
        await click(`${pane} .cw-tab-x`);
        await waitFor(`document.querySelectorAll('${pane} .cw-filebar .cw-tab').length === 0`);
        assert.ok(/Choose a file/.test(await js(`document.querySelector('${pane} .cw-view .cw-message').textContent`)), `${label}: nothing open says so`);
        assert.ok(await js("document.activeElement?.classList.contains('cw-row')"), `${label}: focus goes to the tree: ${await active()}`);
        // Arrow keys move in the tree; Right opens a folder, Enter opens a file.
        await js(`document.querySelector('${pane} .cw-row[data-group="changed"]').focus()`);
        await key('ArrowDown', 'ArrowDown', 40);
        assert.equal(await js("document.activeElement?.dataset.path"), 'db/schema.sql', `${label}: ArrowDown moves to the next row: ${await active()}`);
        await key('End', 'End', 35);
        assert.equal(await js("document.activeElement?.dataset.path"), 'README.md', `${label}: End moves to the last row: ${await active()}`);
        await js(`document.querySelector('${pane} .cw-row[data-group="folder"][data-path="docs"]').focus()`);
        await key('ArrowRight', 'ArrowRight', 39);
        await waitFor(`!!document.querySelector('${pane} .cw-row[data-path="docs/notes.md"]')`);
        await key('ArrowRight', 'ArrowRight', 39);
        assert.equal(await js("document.activeElement?.dataset.path"), 'docs/notes.md', `${label}: Right again enters the folder: ${await active()}`);
        await key('Enter', 'Enter', 13);
        await waitFor(`document.querySelectorAll('${pane} .cw-filebar .cw-tab').length === 1`);
        assert.deepEqual(await tabs(), ['notes.md*'], `${label}: Enter opens the file: ${await tabs()}`);
        await waitFor(`document.querySelector('${pane} .cm-content')?.textContent.includes('Week 1')`);
        assert.ok(/Markdown/.test(await js(`document.querySelector('${pane} .cw-body .cw-status-bar').textContent`)), `${label}: the language is named`);
        assert.deepEqual(await sideways(), [], `${label}: no sideways scroll after opening files`);

        // Escape closes the workspace and gives focus back to what opened it.
        await closePane();
        assert.ok(await js(`document.activeElement === document.querySelector(${q(opener)})`), `${label}: Escape closes the workspace and focus goes back to what opened it: ${await active()}`);
        if (!narrow) {
          assert.equal(await js(`document.querySelector(${q(button)}).getAttribute('aria-pressed')`), 'false');
          // Once the workspace has read the chat, the button says it has changed files (opening or switching to a chat reads nothing extra).
          assert.ok(await js(`document.querySelector(${q(button)}).classList.contains('has-changes')`), `${label}: the Workspace button says this chat has changed files`);
          assert.ok(/6 changed/.test(await js(`document.querySelector(${q(button)}).title`)), `${label}: and how many`);
        }
      }
    }

    win.setContentSize(1440, 900); await delay(400);
    for (const [theme, look] of [['default', 'parchment'], ['night', 'night']]) {
      await setTheme(theme);
      // -- one panel: the Session view and the workspace are the same box --------------------------------------------
      await openChat('s1');
      await offered();
      await click(railButton);
      await waitFor(`!!document.querySelector('${panel}:not([hidden]) [data-rail-section="changes"]')`);
      assert.equal(await view(), 'session');
      await delay(500);   // the panel has slid in
      assert.equal(await surfaces(), 1, `${look}: one right-side surface`);
      const session = { box: await rect(panel), head: await rect(`${panel} .sp-head`), close: await rect(`${panel} .sp-close`), title: await js(`document.querySelector('${panel} .sp-title').textContent`) };
      assert.equal(session.title, 'Session');
      assert.equal(session.box.w, 360, `${look}: the Session view is the shell's width`);
      assert.equal(session.head.h, 56, `${look}: the shell's 56 px header`);
      // The header of the panel and the header of the chat sit on one line.
      const chatHead = await rect('#chat-main .chat-mobile-header');
      const offBy = Math.abs((chatHead.y + chatHead.h / 2) - (session.head.y + session.head.h / 2));
      assert.ok(offBy <= 2, `${look}: the panel's header lines up with the chat's (centres ${offBy}px apart; chat ${JSON.stringify(chatHead)}, panel ${JSON.stringify(session.head)})`);
      assert.equal(session.box.bottom, (await rect('.chat-layout')).bottom - 12, `${look}: the panel keeps 12 px from the bottom`);
      assert.equal(session.box.right, (await rect('.chat-layout')).right - 12, `${look}: and 12 px from the right`);
      // The Session view on the shell's grid: every section starts 18 px from the panel's edge.
      const lefts = await js(`[...document.querySelectorAll('${panel} .csr-label, ${panel} .csr-env-row')].map(n => Math.round(n.getBoundingClientRect().left - document.querySelector(${q(panel)}).getBoundingClientRect().left))`);
      assert.ok(lefts.length > 4 && lefts.every(x => x === 19), `${look}: the Session view's rows share one left edge (18 px inside the border): ${lefts}`);
      assert.deepEqual(await js(`[...document.querySelectorAll('${panel} .csr-label > :first-child')].map(n => n.textContent)`), ['Environment', 'Context', 'Connectors', 'Changes'],
        `${look}: the sections of a chat with a workspace`);
      await shot(`session-${look}`);
      // The Workspace button switches what is inside: the same box, wider to the left, nothing else moves.
      await click(button);
      await waitFor(`!!document.querySelector('${pane} .cm-editor .cm-line')`);
      assert.equal(await view(), 'workspace');
      assert.equal(await surfaces(), 1, `${look}: still one right-side surface`);
      assert.equal(await js("document.querySelectorAll('.side-panel').length"), 1, `${look}: one panel element`);
      const work = { box: await rect(panel), head: await rect(`${panel} .sp-head`), close: await rect(`${panel} .sp-close`) };
      assert.deepEqual([work.box.y, work.box.right, work.box.bottom], [session.box.y, session.box.right, session.box.bottom], `${look}: the same top, right and bottom edge`);
      assert.deepEqual([work.head.y, work.head.h], [session.head.y, session.head.h], `${look}: the same header`);
      assert.deepEqual(work.close, session.close, `${look}: the close button is in the same place`);
      assert.ok(work.box.w > 600, `${look}: the workspace is the wide view: ${work.box.w}`);
      const main = await rect('#chat-main');
      assert.ok(main.w >= 380 && main.right <= work.box.x, `${look}: the chat keeps its own column beside it: ${JSON.stringify(main)}`);
      assert.equal(await js(`document.querySelector(${q(railButton)}).getAttribute('aria-expanded')`), 'false', `${look}: the Session button is no longer pressed`);
      assert.equal(Math.round((await rect(`${pane} .cw-tree-wrap`)).w), 172, `${look}: the tree is the concept's 172 px`);
      // The shared top blur is on the chat with the workspace open.
      assert.equal(await js("document.querySelectorAll('#chat-main .chat-mobile-header > .top-blur-layer').length"), 1, `${look}: the chat has the shared top blur with the workspace open`);
      assert.ok(await js("document.getElementById('chat-messages').classList.contains('top-blur-scroll')"), `${look}: and its messages carry the fade`);
      await shot(`workspace-${look}`);

      // -- Changes ------------------------------------------------------------------------------------------------
      await pickMode('changes');
      await waitFor(`document.querySelectorAll('${pane} .cw-chg').length === 6`);
      assert.equal(await mode(), 'changes');
      assert.equal(await js(`document.querySelector('${pane} .cw-chg-head').textContent`), 'Since this chat started+40−26 files');
      assert.deepEqual(await js(`[...document.querySelectorAll('${pane} .cw-chg-path')].map(n => n.textContent)`), CHANGED);
      const first = await js(`(() => { const d = document.querySelector('${pane} .cw-chg'); return { open: d.open, add: d.querySelectorAll('.cw-diff-line.is-add').length, del: [...d.querySelectorAll('.cw-diff-line.is-del .cw-diff-text')].map(n => n.textContent),
        hunk: d.querySelector('.cw-diff-hunk')?.textContent || '', when: d.querySelector('.cw-chg-when')?.textContent || '', others: [...document.querySelectorAll('${pane} .cw-chg')].slice(1).filter(n => n.open).length }; })()`);
      assert.ok(first.open && first.others === 0, `${look}: the newest change is open, the rest are folded`);
      assert.equal(first.add, 5); assert.deepEqual(first.del, ['      <p>Enrollment opens soon.</p>']);
      assert.ok(first.hunk.startsWith('@@ ') && /^reply at /.test(first.when), `${look}: the diff has its hunk line and says when: ${first.hunk} / ${first.when}`);
      assert.deepEqual(await js(`[...document.querySelectorAll('${pane} .cw-chg-pill')].map(n => n.textContent)`), ['new', 'new', 'new'], `${look}: new files say so`);
      assert.deepEqual(await sideways(), [], `${look}: Changes: no sideways scroll`);
      await shot(`changes-${look}`);
      // "Open the file" goes to the code.
      await click(`${pane} .cw-chg[open] .cw-chg-foot .cw-link`);
      await waitFor(`document.querySelector(${q(pane)}).dataset.mode === 'code' && document.querySelectorAll('${pane} .cm-line.cw-line-add').length === 5`);

      // -- Document ------------------------------------------------------------------------------------------------
      await pickMode('document');
      await waitFor(`!!document.querySelector('${pane} .cw-doc-page h1')`);
      const page = await js(`(() => { const p = document.querySelector('${pane} .cw-doc-page'); return { h1: p.querySelector('h1').textContent, table: p.querySelectorAll('table tr').length, tinted: [...p.querySelectorAll('.cw-doc-new')].map(n => n.textContent.trim().slice(0, 24)),
        tabs: [...document.querySelectorAll('${pane} .cw-filebar .cw-tab.on')].map(t => t.textContent + '*'), status: document.querySelector('${pane} .cw-doc .cw-status-bar').textContent,
        toggle: [...document.querySelectorAll('${pane} .cw-doc .cw-switch button')].map(b => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')) }; })()`);
      assert.equal(page.h1, 'SQL-02: Relational modeling', `${look}: the Markdown file is shown as a page`);
      assert.equal(page.table, 3, `${look}: its table is a table`);
      assert.ok(page.tinted.length === 3 && page.tinted[0] === 'New relationships', `${look}: the blocks this chat added are tinted: ${page.tinted}`);
      assert.deepEqual(page.tabs, ['SQL-02 write-up.md*'], `${look}: the document's tab`);
      assert.deepEqual(page.toggle, ['Preview*', 'Source']);
      assert.ok(/Read only/.test(page.status) && /Tinted: added in this chat/.test(page.status), `${look}: the page's status bar: ${page.status}`);
      await shot(`document-${look}`);
      await click(`${pane} .cw-doc .cw-switch [data-id="source"]`);
      await waitFor(`document.querySelector(${q(pane)}).dataset.mode === 'code'`);
      assert.deepEqual((await tabs()).filter(t => t.endsWith('*')), ['SQL-02 write-up.md*'], `${look}: Source opens the same file as code`);
      assert.ok(/Show as a page/.test(await js(`document.querySelector('${pane} .cw-body .cw-status-bar').textContent`)), `${look}: and the code offers the way back`);

      // -- Website -------------------------------------------------------------------------------------------------
      await pickMode('website');
      await waitFor(`!!document.querySelector('${pane} iframe.cw-site')`);
      const site = await js(`(() => { const f = document.querySelector('${pane} iframe.cw-site'), doc = f.srcdoc; return { sandbox: f.getAttribute('sandbox'), address: document.querySelector('${pane} .cw-addr').textContent,
        text: doc.includes('Intro to Databases'), script: /<script/i.test(doc) || doc.includes('script ran'), link: doc.includes('example.com') || /<a[ >]/i.test(doc), sheet: doc.includes('grid-template-columns'),
        policy: doc.includes("default-src 'none'"), reach: (() => { try { return !!f.contentDocument; } catch { return false; } })(),
        status: document.querySelector('${pane} .cw-web .cw-status-bar').textContent, devices: [...document.querySelectorAll('${pane} .cw-devices button')].map(b => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')) }; })()`);
      assert.equal(site.address, 'site/index.html', `${look}: the page this chat wrote is shown`);
      assert.ok(site.text, `${look}: with its content`);
      assert.equal(site.sandbox, '', `${look}: in a frame with nothing allowed`);
      assert.ok(!site.script && !site.link && site.policy && !site.reach, `${look}: no script, no link, a locked policy, and the frame is out of the app's reach: ${JSON.stringify(site)}`);
      assert.ok(site.sheet, `${look}: its own style sheet is put in`);
      // Its own pictures (2026-12-05): a local image is read through preview-image and put in as data:; a web address is not.
      const pics = await js(`(() => { const doc = new DOMParser().parseFromString(document.querySelector('${pane} iframe.cw-site').srcdoc, 'text/html');
        return [...doc.querySelectorAll('img')].map(i => (i.getAttribute('src') || '').slice(0, 19)); })()`);
      assert.deepEqual(pics, ['data:image/svg+xml;', ''], `${look}: the page's own picture shows, a web one does not: ${JSON.stringify(pics)}`);
      assert.ok(/1 of its own picture shown/.test(site.status), `${look}: the status counts it: ${site.status}`);
      assert.deepEqual(site.devices, ['Desktop*', 'Tablet', 'Phone']);
      assert.ok(/still preview/.test(site.status), `${look}: it says it is a still preview: ${site.status}`);
      await shot(`website-${look}`);
      await click(`${pane} .cw-devices [data-id="phone"]`);
      await delay(450);
      assert.equal((await rect(`${pane} .cw-site-frame`)).w, 390, `${look}: Phone is 390 px wide`);
      await shot(`website-phone-${look}`);
      await click(`${pane} .cw-devices [data-id="desktop"]`);

      // -- Website: running the site (Wave 4, W5): suggested command, approval, running, Stop, Restart, Reload, Phone ----------
      const app = `${pane} .cw-app`, appState = () => js(`document.querySelector('${app}')?.hidden ? 'hidden' : document.querySelector('${app}')?.dataset.state || ''`);
      const approve = async () => {
        await waitFor("!!document.querySelector('.forge-app-approval .forge-app-command')", 6000);
        assert.match(await js("document.querySelector('.forge-app-approval .forge-app-command').textContent"), /npm run dev -- --host 127\.0\.0\.1 --port 5173/, `${look}: the approval says the command and the folder`);
        await js("[...document.querySelectorAll('.forge-app-approval button')].find(b => b.textContent === 'Approve command').click(), true");
        await waitFor("!document.querySelector('.forge-app-approval')", 6000);
      };
      demoState.chatApp = {}; demoState.chatAppApproved = {}; demoState.chatAppRefusal = null; demoState.chatAppStatic = false;
      await click(`${pane} .cw-run-site`);
      await waitFor(`document.querySelector('${app}')?.dataset.state === 'idle' && !document.querySelector('${app}').hidden && !!document.querySelector('${app} .cw-app-command')?.value`, 8000);
      assert.equal(await js(`document.querySelector('${app} .cw-app-command').value`), 'npm run dev -- --host 127.0.0.1 --port {port}', `${look}: the suggested command is filled in`);
      assert.deepEqual(await js(`[...document.querySelectorAll('${app} .cw-chip')].map(n => n.textContent)`), ['npm run dev -- --host 127.0.0.1 --port {port}', 'npm run preview'], `${look}: the other suggestions are one tap away`);
      assert.equal(await js(`document.querySelector('${app} .cw-app-start').disabled`), false);
      assert.match(await js(`document.querySelector('${app}').textContent`), /asks before it runs this, every time/, `${look}: it says it will ask`);
      await shot(`website-idle-${look}`);
      await click(`${app} .cw-app-start`);
      await approve();
      await waitFor(`document.querySelector('${app}')?.dataset.state === 'running' && !!document.querySelector('${app} .forge-preview-viewport iframe')`, 8000);
      assert.deepEqual(await js(`[...document.querySelectorAll('${app} .cw-app-bar button')].map(n => n.textContent)`), ['Restart', 'Stop']);
      assert.equal(await js(`document.querySelector('${app} #cw-app-auto').checked`), true, `${look}: Reload after changes is on by default`);
      await shot(`website-running-${look}`);
      // Reload after changes: a write inside the pinned folder reloads the page once, a switch that is off does not.
      const write = path => js(`document.dispatchEvent(new CustomEvent('kairos:workspace-changed', { detail: { sessionId: 's1', paths: [{ root: 'folder', path: ${q(path)} }] } })), true`);
      await js(`(() => { window.__appLoads = 0; document.querySelector('${app} .forge-preview-viewport iframe').addEventListener('load', () => { window.__appLoads++; }); return true; })()`);
      await write('site/index.html');
      await waitFor('window.__appLoads === 1', 4000);
      await js(`document.dispatchEvent(new CustomEvent('kairos:workspace-changed', { detail: { sessionId: 's1', paths: [{ root: 'vault', path: 'notes.md' }] } })), true`);
      await js(`document.dispatchEvent(new CustomEvent('kairos:workspace-changed', { detail: { sessionId: 's1', finished: true } })), true`);
      await delay(900);
      assert.equal(await js('window.__appLoads'), 1, `${look}: a write outside the folder, and the end of a turn, reload nothing`);
      await click(`${app} #cw-app-auto`);
      await write('site/index.html'); await delay(900);
      assert.equal(await js('window.__appLoads'), 1, `${look}: with the switch off nothing reloads`);
      assert.equal(await js("localStorage.getItem(" + q('kairos:workspace-reload-after-changes') + ")"), 'off', `${look}: the choice is remembered`);
      await click(`${app} #cw-app-auto`);
      // Phone: a device frame around the page.
      await click(`${app} [data-preview-width="phone"]`);
      assert.equal(await js(`document.querySelector('${app} .forge-preview-viewport').dataset.width`), 'phone');
      assert.equal(await js(`getComputedStyle(document.querySelector('${app} .forge-preview-viewport'), '::before').content`), '""', `${look}: Phone draws its frame`);
      await shot(`website-running-phone-${look}`);
      await click(`${app} [data-preview-width="desktop"]`);
      // Restart asks again; Stop ends it and the view goes back to the command.
      demoState.chatAppApproved = {};
      await click(`${app} .cw-app-restart`);
      await approve();
      await waitFor(`document.querySelector('${app}')?.dataset.state === 'running'`, 8000);
      await click(`${app} .cw-app-stop`);
      await waitFor(`document.querySelector('${app}')?.dataset.state === 'idle'`, 8000);
      assert.equal(await js(`!!document.querySelector('${app} .forge-preview-viewport iframe')`), false, `${look}: Stop takes the page away`);
      demoState.chatApp = {}; demoState.chatAppApproved = {}; demoState.chatAppStatic = undefined;

      // -- the Session button switches back: one panel, the Session inside; closing it leaves none -----------------------
      await click(railButton);
      await waitFor(`document.querySelector(${q(panel)})?.dataset.view === 'session'`);
      await gone();
      assert.equal(await surfaces(), 1);
      assert.deepEqual(await rect(`${panel} .sp-close`), session.close, `${look}: back in the Session view the close button has not moved`);
      // "View changes" in the Session view opens the workspace at its Changes view.
      await click(`${panel} [data-rail-section="changes"] .csr-pill`);
      await waitFor(`document.querySelector(${q(pane)})?.dataset.mode === 'changes' && document.querySelectorAll('${pane} .cw-chg').length === 6`);
      assert.equal(await view(), 'workspace');
      // Closing the workspace brings the Session back (it is still wanted); closing that leaves the chat alone.
      await click(`${panel} .sp-close`);
      await waitFor(`document.querySelector(${q(panel)})?.dataset.view === 'session'`);
      assert.match(await js(`document.querySelector('${panel} [data-rail-section="changes"]').textContent`), /\+40.*−2.*6 files/, `${look}: the Session view shows what the workspace read`);
      await click(`${panel} .sp-close`);
      await waitFor(`document.querySelector(${q(panel)})?.hidden === true`);
      assert.equal(await surfaces(), 0);

      // -- the chat's other side panes take the same place with the same header ------------------------------------------
      await click(button);
      await waitFor(`!!document.querySelector('${pane} .cm-editor .cm-line')`);
      await click('.chat-pane-icon[aria-label="Makes"]');
      await waitFor("[...document.querySelectorAll('.chat-stacked-pane')].some(p => !p.hidden && p.getClientRects().length)");
      await waitFor(`document.querySelector(${q(panel)}).dataset.view === 'pane' && !!document.querySelector('${panel} .chat-stacked-pane')`);
      await delay(500);
      assert.equal(await surfaces(), 1, `${look}: Makes takes the workspace's place, never beside it`);
      // Makes is a view of the one panel (2026-12-05): the panel's own box, with Makes' header where the panel's is.
      const stack = { box: await rect(panel), close: await rect('.chat-stacked-pane:not([hidden]) :is(.rd-panel-close, .makes-close)') };
      assert.deepEqual([stack.box.y, stack.box.right, stack.box.bottom], [work.box.y, work.box.right, work.box.bottom], `${look}: Makes has the panel's top, right and bottom edge`);
      assert.deepEqual(stack.close, work.close, `${look}: and its close button is the panel's, in the same place: ${JSON.stringify(stack.close)} / ${JSON.stringify(work.close)}`);
      await shot(`makes-${look}`);
      // The Workspace button takes the place back; the button closes it; another chat does not keep it.
      await click(button);
      await waitFor(`document.querySelector(${q(panel)})?.dataset.view === 'workspace' && !document.querySelector(${q(panel)}).hidden`);
      assert.equal(await surfaces(), 1, `${look}: the workspace takes Makes' place`);
      await click(button);
      await gone();
      await click(button);
      await waitFor(`!!document.querySelector('${pane} .cm-editor')`);
      await openChat('s2');
      assert.ok(await js(`!document.querySelector(${q(pane)})`), 'another chat does not keep the workspace');

      // -- a plain chat has no workspace ------------------------------------------------------------------------------
      await delay(500);
      assert.ok(await js(`document.querySelector(${q(button)}).hidden`), `${look}: a plain chat has no Workspace button`);
      await click(tools);
      await waitFor("!document.querySelector('.chat-phone-tools .overflow-menu').classList.contains('hidden')");
      assert.ok(await js(`${menuRow}.hidden`), `${look}: and no Workspace row in its tools menu`);
      await key('Escape', 'Escape', 27);
      await click(railButton);
      await waitFor(`!!document.querySelector('${panel}:not([hidden]) [data-rail-section="connectors"]')`);
      assert.ok(await js(`!document.querySelector('${panel} [data-rail-section="changes"]')`), `${look}: its Session view has no Changes section`);
      await shot(`plain-chat-session-${look}`);
      await click(`${panel} .sp-close`);
      await waitFor(`document.querySelector(${q(panel)})?.hidden === true`);
      await shot(`plain-chat-${look}`);
      // Chat files (one of the chat's other side panes) opens in the same place, with the same header and close button.
      await js("import('/static/js/chatFilesPane.js').then(m => m.openChatFiles('s2')).then(() => true)");
      await waitFor("!!document.querySelector('.chat-stacked-pane:not([hidden]) > .rd-panel-head')");
      await delay(500);
      assert.equal(await js(`document.querySelector(${q(panel)}).dataset.view`), 'pane', `${look}: Chat files is a view of the one panel`);
      const files = { box: await rect(panel), head: await rect('.chat-stacked-pane:not([hidden]) > .rd-panel-head'), close: await rect('.chat-stacked-pane:not([hidden]) .rd-panel-close'),
        title: await js("parseFloat(getComputedStyle(document.querySelector('.chat-stacked-pane:not([hidden]) .rd-panel-title')).fontSize)") };
      assert.deepEqual([files.box.y, files.box.right, files.box.bottom], [work.box.y, work.box.right, work.box.bottom], `${look}: Chat files has the panel's top, right and bottom edge`);
      assert.deepEqual([files.head.y, files.head.h, files.title], [work.head.y, 56, 16], `${look}: the panel's header: ${JSON.stringify(files.head)}`);
      assert.deepEqual(files.close, work.close, `${look}: and its close button in the same place: ${JSON.stringify(files.close)} / ${JSON.stringify(work.close)}`);
      await shot(`chat-files-${look}`);
      await click('.chat-stacked-pane:not([hidden]) .rd-panel-close');
      await waitFor("![...document.querySelectorAll('.chat-stacked-pane')].some(p => !p.hidden && p.getClientRects().length)");
      // A file card always opens the workspace at that file (2026-12-04): Chat files is for attachments and uploads.
      const fire = (id, file) => js(`document.dispatchEvent(new CustomEvent('kairos:open-workspace-file', { detail: { sessionId: ${q(id)}, path: ${q(file)} }, cancelable: true }))`);
      await openChat('s1');
      await offered();
      assert.equal(await fire('s1', 'db/schema.sql'), false, `${look}: a chat with a workspace takes the file card`);
      await waitFor(`document.querySelector(${q(pane)})?.dataset.mode === 'code' && document.querySelector('${pane} .cm-content')?.textContent.includes('capstone schema')`);
      assert.deepEqual((await tabs()).filter(t => t.endsWith('*')), ['schema.sql*'], `${look}: opened at that file`);
      assert.equal(await fire('s1', 'C:\\Users\\you\\capstone\\docs\\SQL-02 write-up.md'), false);
      await waitFor(`document.querySelector(${q(pane)})?.dataset.mode === 'document' && !!document.querySelector('${pane} .cw-doc-page h1')`);
      assert.equal(await fire('s1', 'C:\\Users\\you\\elsewhere\\notes.txt'), false, `${look}: a file the server cannot place still opens the workspace, never Chat files`);
      await waitFor(`/could not|not in this chat|Missing/i.test(document.querySelector('${pane} .cw-message')?.textContent || '')`);
      assert.ok(await js("![...document.querySelectorAll('.chat-stacked-pane')].some(p => !p.hidden && p.getClientRects().length)"), `${look}: no Chat files pane`);
      // Roots follow the files: the chat also wrote a vault note. Its card opens the vault at the note, as a page; the
      // header switches between the two folders; the tab strip keeps both files, with + for a quick picker.
      demoState.workspaceTwoRoots = true;
      await click(`${panel} .sp-close`);
      await gone();
      assert.equal(await fire('s1', 'C:\\Users\\you\\Vault\\12 - School\\Week 1\\W1 SQL-02 Deliverable - Model the Enrollments.md'), false);
      await waitFor(`document.querySelector(${q(pane)})?.dataset.mode === 'document' && document.querySelector('${pane} .cw-doc-page h1')?.textContent === 'W1 SQL-02 Deliverable'`);
      assert.equal(await js(`document.querySelector('${panel} .cw-root-name')?.textContent`), 'Vault', `${look}: the root switcher names the vault`);
      assert.ok(await js(`!document.querySelector('${panel} .cw-root-pick').hidden`));
      await shot(`outside-card-${look}`);
      await click(`${panel} .cw-root-btn`);
      await waitFor(`document.querySelectorAll('${panel} .cw-root-item').length === 2`);
      await shot(`roots-${look}`);
      await click(`${panel} .cw-root-item[aria-checked="false"]`);
      await waitFor(`document.querySelector('${panel} .cw-root-name')?.textContent === 'capstone'`);
      await click(`${pane} .cw-tab-plus`);
      await waitFor(`document.querySelectorAll('${pane} .cw-pick-item').length >= 2`);
      await shot(`tabs-picker-${look}`);
      await click(`${pane} .cw-pick-item`);
      await waitFor(`document.querySelectorAll('${pane} .cw-filebar .cw-tab').length >= 2`);
      await shot(`tabs-${look}`);
      // Middle-click closes a tab, as in a browser.
      const before = (await tabs()).length;
      await js(`document.querySelector('${pane} .cw-filebar .cw-tab .cw-tab-main').dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true }))`);
      await waitFor(`document.querySelectorAll('${pane} .cw-filebar .cw-tab').length === ${before - 1}`);
      demoState.workspaceTwoRoots = false;
      await click(`${panel} .sp-close`);
      await gone();
    }

    // -- the Windows app: the window's own buttons sit at the top right, so every right-side surface starts below them, at one height ----
    await js("document.documentElement.classList.add('electron-shell'), true");
    try {
      await openChat('s1');
      await offered();
      await click(railButton);
      await waitFor(`document.querySelector(${q(panel)})?.dataset.view === 'session' && !document.querySelector(${q(panel)}).hidden`);
      await delay(500);
      const shellSession = await rect(panel);
      // 2026-12-05: the panel's header lines up with the chat's, as on every other system (it sat 28 px low), and its own
      // buttons stop short of the window's buttons (window-controls-checks.cjs asserts nothing is under them).
      const chatTop = await rect('#chat-main .chat-mobile-header'), panelTop = await rect(`${panel} .sp-head`);
      assert.ok(Math.abs((chatTop.y + chatTop.h / 2) - (panelTop.y + panelTop.h / 2)) <= 2, 'Windows app: the panel header lines up with the chat header: ' + JSON.stringify([chatTop, panelTop]));
      assert.equal(shellSession.y, 12, 'Windows app: the panel keeps the same 12 px top as everywhere: ' + JSON.stringify(shellSession));
      assert.ok((await rect(`${panel} .sp-close`)).right <= (await js('innerWidth')) - 148, 'Windows app: the close button stops short of the window buttons');
      assert.equal(await js("getComputedStyle(document.querySelector('#chat-main .chat-mobile-header')).paddingRight"), '12px', 'Windows app: the chat header keeps its own padding while the panel owns the corner');
      await shot('windows-app-session-night');
      await click(button);
      await waitFor(`!!document.querySelector('${pane} .cm-editor .cm-line')`);
      assert.equal((await rect(panel)).y, shellSession.y, 'Windows app: the workspace starts at the same height');
      await shot('windows-app-workspace-night');
      await click('.chat-pane-icon[aria-label="Makes"]');
      await waitFor("[...document.querySelectorAll('.chat-stacked-pane')].some(p => !p.hidden && p.getClientRects().length)");
      await delay(500);
      assert.equal((await rect(panel)).y, shellSession.y, 'Windows app: and so does Makes');
      assert.ok((await rect('.chat-stacked-pane:not([hidden]) :is(.rd-panel-close, .makes-close)')).right <= (await js('innerWidth')) - 148, 'Windows app: the Makes close stops short of the window buttons');
      await click('.chat-pane-icon[aria-label="Makes"]');
      await waitFor(`document.querySelector(${q(panel)})?.dataset.view === 'workspace' && !document.querySelector(${q(panel)}).hidden`);
      await click(`${panel} .sp-close`);
      await waitFor(`document.querySelector(${q(panel)})?.dataset.view === 'session'`);
      await click(`${panel} .sp-close`);
      await waitFor(`document.querySelector(${q(panel)})?.hidden === true`);
      await forget();
    } finally { await js("document.documentElement.classList.remove('electron-shell'), true"); }

    // -- a file written in a chat never opens its workspace (2026-12-04, David): it only offers the button --------------
    await openChat('s3');
    await delay(500);
    assert.ok(await js(`document.querySelector(${q(button)}).hidden`), 'a chat that has written nothing offers no workspace');
    await js("document.querySelector('#chat-input, .chat-composer textarea, textarea')?.focus(), true");
    const wrote = () => js("document.dispatchEvent(new CustomEvent('kairos:workspace-changed', { detail: { type: 'workspace_changed', sessionId: 's3', paths: ['db/schema.sql'] } })), true");
    await wrote();
    await waitFor(`!document.querySelector(${q(button)}).hidden`);
    await delay(900);
    assert.ok(await js(`!document.querySelector(${q(pane)})`), 'a write does not open the workspace by itself');
    assert.ok(await js(`!document.querySelector(${q(panel)})?.contains(document.activeElement)`), 'nor take focus: ' + await active());

    // -- a chat that has changed nothing: no dot, and the views say so ---------------------------------------------------
    demoState.workspaceEmpty = true;
    await openChat('s1');
    await offered();
    await delay(300);
    await click(button);
    await waitFor(`!!document.querySelector('${pane} .cw-row[data-group="folder"]')`);
    await waitFor(`!document.querySelector(${q(button)}).classList.contains('has-changes')`);
    assert.deepEqual(await rows('changed'), [], 'no changed group');
    assert.ok(/Nothing has changed/.test(await js(`document.querySelector('${pane} .cw-view .cw-message').textContent`)), 'the empty workspace says so');
    await pickMode('changes');
    await waitFor(`/Nothing has changed/.test(document.querySelector('${pane} .cw-changes')?.textContent || '')`);
    await pickMode('document');
    await waitFor(`/No document in this chat yet/.test(document.querySelector('${pane} .cw-doc-page')?.textContent || '')`);
    demoState.chatAppRefusal = { status: 400, text: 'Pin a folder to preview a site.' };
    await pickMode('website');
    await waitFor(`document.querySelector('${pane} .cw-app')?.dataset.state === 'unpinned' && /Pin a folder to preview a site\\./.test(document.querySelector('${pane} .cw-app-note')?.textContent || '')`);
    assert.equal(await js(`document.querySelectorAll('${pane} .cw-app-start').length`), 0, 'no Start without a folder');
    await shot('website-unpinned-night');
    // A member sees it switched off, with the server's own reason.
    await closePane();
    demoState.chatAppRefusal = { status: 403, text: 'Only admins of this Kairos can run a site.' };
    await click(button);
    await waitFor(`!!document.querySelector('${pane} .cw-row[data-group="folder"]')`);
    await pickMode('website');
    await waitFor(`document.querySelector('${pane} .cw-app')?.dataset.state === 'member'`);
    assert.equal(await js(`document.querySelector('${pane} .cw-app-note').textContent`), 'Only admins of this Kairos can run a site.');
    assert.equal(await js(`document.querySelectorAll('${pane} .cw-app-start, ${pane} .cw-app-command').length`), 0, 'nothing to press');
    await shot('website-member-night');
    demoState.chatAppRefusal = null;
    await pickMode('code');
    await shot('empty-night');
    await closePane();
    demoState.workspaceEmpty = false;

    // -- the project's folder (PJ1, 2026-12-05): the project dialog's field, admins only; a new chat in the project ---------
    // The page's fetch answers the folder's writes (and a refusal), and notes what a new chat is created with.
    await js(`(() => { window.__pj = { puts: [], creates: [], getStatus: 200 }; const real = window.__pjFetch ||= window.fetch;
      window.fetch = async (input, init = {}) => { const url = String(input?.url || input), method = (init.method || 'GET').toUpperCase();
        if (/\\/api\\/projects\\/p1\\/folder$/.test(url) && method === 'GET' && window.__pj.getStatus !== 200) return new Response(JSON.stringify({ detail: 'Admin only' }), { status: window.__pj.getStatus, headers: { 'Content-Type': 'application/json' } });
        if (/\\/api\\/projects\\/p1\\/folder$/.test(url) && method === 'PUT') { const body = JSON.parse(init.body); window.__pj.puts.push(body.path);
          if (body.path && /missing/.test(body.path)) return new Response(JSON.stringify({ detail: 'Not a folder' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
          return new Response(JSON.stringify({ workspace_dir: body.path ? 'C:\\\\Users\\\\demo\\\\Projects\\\\capstone' : null }), { headers: { 'Content-Type': 'application/json' } }); }
        if (/\\/api\\/sessions$/.test(url) && method === 'POST') window.__pj.creates.push(JSON.parse(init.body || '{}'));
        return real(input, init); }; return true; })()`);
    const projectDialog = async () => { await js("import('/static/js/views/chat.js').then(m => (m.openProjectSettings('p1'), true))"); await waitFor("!!document.querySelector('.panel-dialog .project-folder')"); await delay(400); };
    const folderState = () => js(`(() => { const row = document.querySelector('.panel-dialog .project-folder'), err = row.querySelector('.project-folder-error');
      return { shown: !row.hidden, value: row.querySelector('input').value, error: err.hidden ? '' : err.textContent, open: !!document.querySelector('.panel-dialog .project-folder') }; })()`);
    const setFolder = value => js(`(() => { const i = document.querySelector('.panel-dialog .project-folder-input'); i.value = ${q(value)}; i.dispatchEvent(new Event('input')); return true; })()`);
    const save = () => js("[...document.querySelectorAll('.panel-dialog button')].find(b => b.textContent === 'Save').click(), true");
    for (const [theme, look] of [['night', 'night'], ['default', 'parchment']]) {
      await setTheme(theme);
      await openChat('s1');
      await projectDialog();
      assert.deepEqual(await folderState(), { shown: true, value: '', error: '', open: true }, `${look}: an admin sees the folder field, empty while the project has none`);
      await setFolder('C:\\nowhere\\missing');
      await save();
      await waitFor("!document.querySelector('.panel-dialog .project-folder-error')?.hidden || !document.querySelector('.panel-dialog .project-folder')");
      assert.ok(await js("!!document.querySelector('.panel-dialog .project-folder')"), `${look}: the dialog stays on a refused folder: ` + JSON.stringify(await js('({ pj: window.__pj, same: window.fetch !== window.__pjFetch, toasts: [...document.querySelectorAll(".toast")].map(t => t.textContent) })')));
      assert.match((await folderState()).error, /can't use that folder/, `${look}: a refused folder says why, and the dialog stays`);
      await shot(`project-folder-error-${look}`);
      await setFolder('c:/users/demo/projects/capstone/');
      await save();
      await waitFor("!document.querySelector('.panel-dialog .project-folder')");
      demoState.projectFolder = 'C:\\Users\\demo\\Projects\\capstone';
      await projectDialog();
      assert.equal((await folderState()).value, 'C:\\Users\\demo\\Projects\\capstone', `${look}: the field shows the folder as Kairos keeps it`);
      await shot(`project-folder-${look}`);
      await click('.panel-dialog .project-folder-clear');
      assert.equal((await folderState()).value, '', `${look}: Clear empties it`);
      await save();
      await waitFor("!document.querySelector('.panel-dialog .project-folder')");
      demoState.projectFolder = null;
      assert.deepEqual((await js('window.__pj.puts')).slice(-3), ['C:\\nowhere\\missing', 'c:/users/demo/projects/capstone/', null], `${look}: Clear saves no folder`);
    }
    // Someone who is not an admin does not see the field (the read answers 403).
    await js('window.__pj.getStatus = 403, true');
    await js("import('/static/js/views/chat.js').then(m => (m.openProjectSettings('p1'), true))");
    await waitFor("!!document.querySelector('.panel-dialog .project-folder')"); await delay(500);
    assert.equal((await folderState()).shown, false, 'a member sees no folder field');
    await key('Escape', 'Escape', 27);
    await waitFor("!document.querySelector('.panel-dialog .project-folder')");
    // A new chat inside the project is created in it (project_id on creation), so it starts in the project's folder.
    await navigate('chat', { projectId: 'p1' }); await delay(800);
    await js("(() => { const i = document.getElementById('chat-input'); i.value = 'Start the enrollment page'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    await js("document.getElementById('chat-send').click(), true");
    await waitFor('window.__pj.creates.length > 0');
    assert.equal((await js('window.__pj.creates'))[0].project_id, 'p1', 'a new chat in a project is created with project_id');
    await js('window.fetch = window.__pjFetch, true');
    await navigate('chat', { projectId: null }).catch(() => {});

    // -- a phone (chat P1, 2026-12-05): 390 and 320 px, Night and Parchment. The workspace is a full sheet with its views in a
    // bar under the header; no sideways scroll; one sheet at a time; Tab stays in the sheet; the Website view shows a page
    // only when the phone is the computer running Kairos, else "Open on your computer".
    for (const width of [390, 320]) {
      win.setContentSize(width, 844); await delay(500);
      for (const [theme, look] of [['night', 'night'], ['default', 'parchment']]) {
        const label = `${look} ${width}px`;
        await setTheme(theme);
        await openChat('s1');
        await openPane(true);
        await waitFor(`!!document.querySelector('${pane} .cm-editor .cm-line')`);
        const sheet = await js(`(() => { const p = document.querySelector(${q(panel)}), r = p.getBoundingClientRect(), bar = p.querySelector('.cw-modebar'); return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), role: p.getAttribute('role'),
          bar: bar.getClientRects().length > 0, head: p.querySelector('.sp-actions .cw-modes').getClientRects().length > 0, close: Math.round(p.querySelector('.sp-close').getBoundingClientRect().width) }; })()`);
        assert.deepEqual([sheet.w, sheet.x, sheet.role], [width, 0, 'dialog'], `${label}: the workspace is a full sheet: ` + JSON.stringify(sheet));
        assert.ok(sheet.bar && !sheet.head, `${label}: its views sit in a bar under the header`);
        assert.ok(sheet.close >= 44, `${label}: a 44 px close button`);
        assert.deepEqual(await sideways(), [], `${label}: no sideways scroll`);
        assert.equal(await js("[...document.querySelectorAll('.side-panel.is-sheet, .chat-family-sheet, [role=dialog]')].filter(n => !n.hidden && n.getClientRects().length).length"), 1, `${label}: one sheet at a time`);
        // Tab and Shift+Tab go round inside the sheet.
        for (let i = 0; i < 40; i++) await key('Tab', 'Tab', 9);
        assert.ok(await js(`document.querySelector(${q(panel)}).contains(document.activeElement)`), `${label}: Tab stays in the sheet`);
        for (let i = 0; i < 40; i++) await key('Tab', 'Tab', 9, 8);
        assert.ok(await js(`document.querySelector(${q(panel)}).contains(document.activeElement)`), `${label}: Shift+Tab stays in the sheet`);
        if (width === 390) await shot(`phone-code-${look}`);
        await pickMode('changes');
        await waitFor(`document.querySelectorAll('${pane} .cw-chg').length === 6`);
        assert.deepEqual(await sideways(), [], `${label}: no sideways scroll in Changes`);
        await shot(`phone-changes-${look}-${width}`);
        // The Website view: on the computer running Kairos it is the page; from a phone elsewhere it says where to open it.
        await pickMode('website');
        await waitFor(`!!document.querySelector('${pane} .cw-site-frame')`).catch(async () => assert.fail(`${label}: the phone that is the computer shows the page, not: ` + await js(`document.querySelector('${pane} .cw-web')?.textContent`)));
        await js("window.__kairosOnHost = false, true");
        await pickMode('code'); await pickMode('website');
        await waitFor(`/Open on your computer/.test(document.querySelector('${pane} .cw-web .cw-message')?.textContent || '')`);
        assert.ok(!(await js(`!!document.querySelector('${pane} .cw-site-frame')`)), `${label}: a far phone shows no page`);
        assert.deepEqual(await sideways(), [], `${label}: no sideways scroll in Website`);
        await shot(`phone-website-far-${look}-${width}`);
        await js("delete window.__kairosOnHost, true");
        // The running site on a phone: the command, Start and the chips are 44 px; the running page sits in a phone frame.
        demoState.chatApp = {}; demoState.chatAppApproved = {}; demoState.chatAppStatic = false;
        await pickMode('code'); await pickMode('website');
        await waitFor(`!!document.querySelector('${pane} .cw-run-site')`, 8000);
        await click(`${pane} .cw-run-site`);
        await waitFor(`document.querySelector('${pane} .cw-app')?.dataset.state === 'idle' && !!document.querySelector('${pane} .cw-app .cw-app-command')?.value`, 8000);
        assert.deepEqual(await js(`[...document.querySelectorAll('${pane} .cw-app-start, ${pane} .cw-app-command, ${pane} .cw-chip')].filter(n => n.getClientRects().length).filter(n => n.getBoundingClientRect().height < 43.5).map(n => n.className)`), [], `${label}: the site's controls are 44 px`);
        assert.deepEqual(await sideways(), [], `${label}: no sideways scroll in the site's setup`);
        await shot(`phone-website-idle-${look}-${width}`);
        await click(`${pane} .cw-app-start`);
        await waitFor("!!document.querySelector('.forge-app-approval .forge-app-command')", 6000);
        await js("[...document.querySelectorAll('.forge-app-approval button')].find(b => b.textContent === 'Approve command').click(), true");
        await waitFor(`document.querySelector('${pane} .cw-app')?.dataset.state === 'running' && !!document.querySelector('${pane} .cw-app .forge-preview-viewport iframe')`, 8000);
        assert.deepEqual(await js(`[...document.querySelectorAll('${pane} .cw-app-bar button, ${pane} .cw-app-bar label, ${pane} .cw-app .forge-preview-widths button')].filter(n => n.getClientRects().length).filter(n => n.getBoundingClientRect().height < 43.5).map(n => n.className || n.textContent)`), [], `${label}: the running site's controls are 44 px`);
        assert.deepEqual(await sideways(), [], `${label}: no sideways scroll while the site runs`);
        await click(`${pane} .cw-app [data-preview-width="phone"]`);
        await shot(`phone-website-running-${look}-${width}`);
        await click(`${pane} .cw-app-stop`);
        await waitFor(`document.querySelector('${pane} .cw-app')?.dataset.state === 'idle'`, 8000);
        demoState.chatApp = {}; demoState.chatAppApproved = {}; demoState.chatAppStatic = undefined;
        await js("delete window.__kairosOnHost, true");
        await click(`${panel} .sp-close`);
        await gone();
      }
    }
  } finally {
    demoState.workspaceEmpty = false;
    await js("delete window.__kairosOnHost, true").catch(() => {});
    await js("window.__pjFetch && (window.fetch = window.__pjFetch), true").catch(() => {});
    demoState.projectFolder = null;
    await js(`document.documentElement.classList.remove('electron-shell'); document.querySelector('#chat-side-panel .sp-close')?.click(), true`).catch(() => {});
    await js("localStorage.setItem('kairos:chat-rail', 'closed'); localStorage.removeItem('kairos:chat-pane-width')");
    await setTheme(startTheme);
    win.setContentSize(1440, 900);
  }
};
