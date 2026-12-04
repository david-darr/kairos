// The chat workspace pane (2026-12-03; static/js/chatWorkspacePane.js, chatWorkspaceTree.js, static/css/chat-workspace.css).
// Run with `ui-smoke.cjs --chat-workspace-only`; the full run includes it.
//
// The demo backend (demo/fixtures.js, workspaceDemo) stands in for a chat's workspace: a small project called "capstone"
// with three files changed in the chat (CoursePage.jsx, schema.sql, seed.sql).
// Checked, in Night and Parchment at the desktop width and at 1100 px: the Workspace button opens the
// pane beside the chat (and says the chat has changes once read; at 1100 px a row in the Chat tools menu); the tree lists "Changed in this chat" first, then the folder, one level at a time; the newest changed file
// opens in a tab with line numbers and syntax colours, green lines it added and a red line it removed; the viewer is read only;
// files open in tabs that close (button and Ctrl+W) and the next tab is chosen; arrow keys move in the tree; Escape closes the pane and focus
// goes back to the button; opening Makes replaces the pane and the reverse; no sideways scroll. Pictures go to
// CHAT_WORKSPACE_SHOTS (default data/ui-review/chat-workspace).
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
  const openPane = async narrow => {
    if (!narrow) { await click(button); return; }
    await click(tools);
    await waitFor("[...document.querySelectorAll('.chat-phone-tools .overflow-menu button')].some(b => b.textContent.trim() === 'Workspace' && b.getClientRects().length)");
    await js("[...document.querySelectorAll('.chat-phone-tools .overflow-menu button')].find(b => b.textContent.trim() === 'Workspace').click()");
  };
  const tabs = () => js("[...document.querySelectorAll('.chat-workspace-pane .cw-tab')].map(t => t.querySelector('.cw-tab-name').textContent + (t.classList.contains('on') ? '*' : ''))");
  const rows = group => js(`[...document.querySelectorAll('.chat-workspace-pane .cw-row[data-group=${q(group)}]')].map(r => r.dataset.path)`);
  // Nothing in the pane sticks out sideways: the page does not scroll across, and no box wider than its own width is left showing.
  const sideways = () => js(`(() => { const out = []; if (document.documentElement.scrollWidth > innerWidth + 1) out.push('page ' + document.documentElement.scrollWidth + ' > ' + innerWidth);
    for (const n of document.querySelectorAll('.chat-workspace-pane, .chat-workspace-pane *')) { if (n.closest('.cm-scroller, .cw-tabs, .cw-tree-wrap')) continue;
      if (n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX === 'visible') out.push((n.className || n.tagName) + ' ' + n.scrollWidth + ' > ' + n.clientWidth); }
    return out.slice(0, 5); })()`);
  const closePane = async () => {
    await key('Escape', 'Escape', 27);
    await waitFor("!document.querySelector('.chat-workspace-pane')");
  };

  try {
    for (const width of [1440, 1100]) {
      win.setContentSize(width, 900); await delay(400);
      for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) {
        const label = `${look} ${width}px`;
        await setTheme(mode);
        await openChat('s1');
        const narrow = width <= 1100, opener = narrow ? tools : button;
        await waitFor(`!!document.querySelector(${q(opener)})`);
        if (!narrow) assert.equal(await js(`document.querySelector(${q(button)}).getAttribute('aria-pressed')`), 'false');
        await openPane(narrow);
        await waitFor("!!document.querySelector('.chat-workspace-pane .cm-editor .cm-line')");
        if (!narrow) assert.equal(await js(`document.querySelector(${q(button)}).getAttribute('aria-pressed')`), 'true', `${label}: the button shows the pane open`);
        // The tree: the changed files first (newest first), then the folder, read one level at a time.
        assert.deepEqual(await rows('changed'), ['src/CoursePage.jsx', 'db/schema.sql', 'db/seed.sql'], `${label}: Changed in this chat, newest first: ${await rows('changed')}`);
        assert.deepEqual(await rows('folder'), ['db', 'docs', 'src', 'src/api.js', 'src/App.jsx', 'src/CoursePage.jsx', 'package.json', 'README.md'],
          `${label}: the folder lists one level at a time, folders first, and shows the open file inside its folder: ${await rows('folder')}`);
        assert.equal(await js("document.querySelector('.chat-workspace-pane .cw-row[data-path=\"db\"]').getAttribute('aria-expanded')"), 'false', `${label}: other folders stay shut, unread`);
        const labels = await js("[...document.querySelectorAll('.chat-workspace-pane .cw-label')].map(n => n.textContent)");
        assert.deepEqual(labels, ['Changed in this chat', 'capstone'], `${label}: group labels: ${labels}`);
        const marks = await js("[...document.querySelectorAll('.chat-workspace-pane .cw-row[data-group=\"changed\"] .cw-status')].map(n => n.textContent)");
        assert.deepEqual(marks, ['M', 'M', 'A'], `${label}: status marks: ${marks}`);
        // The newest changed file is open in a tab.
        assert.deepEqual(await tabs(), ['CoursePage.jsx*'], `${label}: the newest changed file opens: ${await tabs()}`);
        const viewer = await js(`(() => { const pane = document.querySelector('.chat-workspace-pane');
          return { numbers: pane.querySelectorAll('.cm-lineNumbers .cm-gutterElement').length > 1, added: pane.querySelectorAll('.cm-line.cw-line-add').length,
            removed: [...pane.querySelectorAll('.cw-line-del')].map(n => n.textContent), colours: new Set([...pane.querySelectorAll('.cm-line span')].map(n => getComputedStyle(n).color)).size > 2,
            status: pane.querySelector('.cw-status-bar')?.textContent || '' }; })()`);
        assert.ok(viewer.numbers, `${label}: line numbers`);
        assert.equal(viewer.added, 5, `${label}: the five lines the chat added are green`);
        assert.deepEqual(viewer.removed, ['      <p>Enrollment opens soon.</p>'], `${label}: the removed line is shown in red`);
        assert.ok(viewer.colours, `${label}: syntax colours`);
        assert.ok(/Read only/.test(viewer.status) && /JSX/.test(viewer.status) && /Green: added/.test(viewer.status), `${label}: status bar: ${viewer.status}`);
        // Read only: the editor refuses typing.
        const readOnly = await js(`import('/static/js/vendor/forge-vendor.js').then(cm => { const view = cm.EditorView.findFromDOM(document.querySelector('.chat-workspace-pane .cm-editor')); const before = view.state.doc.toString();
          view.contentDOM.focus(); view.dispatch({ changes: { from: 0, insert: 'x' }, filter: true }); return [view.state.readOnly, view.state.doc.toString() === before]; })`);
        assert.ok(readOnly[0], `${label}: the viewer is read only`);
        const typed = await js("document.querySelector('.chat-workspace-pane .cm-content').getAttribute('aria-readonly')");
        assert.equal(typed, 'true', `${label}: and says so to a screen reader`);
        assert.deepEqual(await sideways(), [], `${label}: no sideways scroll`);
        await shot(`code-${look}-${width}`);

        // Folder rows fold with a click; open a file from the folder in a second tab.
        await click('.chat-workspace-pane .cw-row[data-group="folder"][data-path="src"]');
        await waitFor("!document.querySelector('.chat-workspace-pane .cw-row[data-group=\"folder\"][data-path=\"src/App.jsx\"]')");
        assert.equal(await js("document.querySelector('.chat-workspace-pane .cw-row[data-path=\"src\"]').getAttribute('aria-expanded')"), 'false');
        await click('.chat-workspace-pane .cw-row[data-group="folder"][data-path="src"]');
        await waitFor("!!document.querySelector('.chat-workspace-pane .cw-row[data-group=\"folder\"][data-path=\"src/App.jsx\"]')");
        await click('.chat-workspace-pane .cw-row[data-group="folder"][data-path="src/App.jsx"]');
        await waitFor("document.querySelectorAll('.chat-workspace-pane .cw-tab').length === 2");
        assert.deepEqual(await tabs(), ['CoursePage.jsx', 'App.jsx*'], `${label}: a second tab, selected: ${await tabs()}`);
        await waitFor("document.querySelector('.chat-workspace-pane .cm-content')?.textContent.includes('CoursePage')");
        assert.equal(await js("document.querySelectorAll('.chat-workspace-pane .cm-line.cw-line-add').length"), 0, `${label}: a file the chat did not change has no green`);
        assert.ok(await js("document.querySelector('.chat-workspace-pane .cw-row[data-path=\"src/App.jsx\"][data-group=\"folder\"]').getAttribute('aria-selected') === 'true'"), `${label}: the tree marks the open file`);
        // Back to the first tab: its green lines are still there. A changed file opened from the changed list is the same tab.
        await click('.chat-workspace-pane .cw-tab:first-child .cw-tab-main');
        await waitFor("document.querySelectorAll('.chat-workspace-pane .cm-line.cw-line-add').length === 5");
        await click('.chat-workspace-pane .cw-row[data-group="changed"][data-path="src/CoursePage.jsx"]');
        assert.equal((await tabs()).length, 2, `${label}: opening a file that is open does not add a tab`);
        // Ctrl+W closes the selected tab; the other one is selected.
        await key('w', 'KeyW', 87, 2);
        await waitFor("document.querySelectorAll('.chat-workspace-pane .cw-tab').length === 1");
        assert.deepEqual(await tabs(), ['App.jsx*'], `${label}: Ctrl+W closed the tab: ${await tabs()}`);
        // The close button closes the last one; the pane says what to do and focus lands on the tree.
        await click('.chat-workspace-pane .cw-tab-x');
        await waitFor("document.querySelectorAll('.chat-workspace-pane .cw-tab').length === 0");
        assert.ok(/Choose a file/.test(await js("document.querySelector('.chat-workspace-pane .cw-message').textContent")), `${label}: nothing open says so`);
        assert.ok(await js("document.activeElement?.classList.contains('cw-row')"), `${label}: focus goes to the tree: ${await active()}`);
        // Arrow keys move in the tree; Right opens a folder, Enter opens a file.
        await js("document.querySelector('.chat-workspace-pane .cw-row[data-group=\"changed\"]').focus()");
        await key('ArrowDown', 'ArrowDown', 40);
        assert.equal(await js("document.activeElement?.dataset.path"), 'db/schema.sql', `${label}: ArrowDown moves to the next row: ${await active()}`);
        await key('End', 'End', 35);
        assert.equal(await js("document.activeElement?.dataset.path"), 'README.md', `${label}: End moves to the last row: ${await active()}`);
        await js("document.querySelector('.chat-workspace-pane .cw-row[data-group=\"folder\"][data-path=\"docs\"]').focus()");
        await key('ArrowRight', 'ArrowRight', 39);
        await waitFor("!!document.querySelector('.chat-workspace-pane .cw-row[data-path=\"docs/notes.md\"]')");
        await key('ArrowRight', 'ArrowRight', 39);
        assert.equal(await js("document.activeElement?.dataset.path"), 'docs/notes.md', `${label}: Right again enters the folder: ${await active()}`);
        await key('Enter', 'Enter', 13);
        await waitFor("document.querySelectorAll('.chat-workspace-pane .cw-tab').length === 1");
        assert.deepEqual(await tabs(), ['notes.md*'], `${label}: Enter opens the file: ${await tabs()}`);
        await waitFor("document.querySelector('.chat-workspace-pane .cm-content')?.textContent.includes('Week 1')");
        assert.ok(/Markdown/.test(await js("document.querySelector('.chat-workspace-pane .cw-status-bar').textContent")), `${label}: the language is named`);
        assert.deepEqual(await sideways(), [], `${label}: no sideways scroll after opening files`);

        // Escape closes the pane and gives focus back to the button.
        await closePane();
        assert.ok(await js(`document.activeElement === document.querySelector(${q(opener)})`), `${label}: Escape closes the pane and focus goes back to what opened it: ${await active()}`);
        if (!narrow) {
          assert.equal(await js(`document.querySelector(${q(button)}).getAttribute('aria-pressed')`), 'false');
          // Once the pane has read the chat, the button says it has changed files (opening or switching to a chat reads nothing extra).
          assert.ok(await js(`document.querySelector(${q(button)}).classList.contains('has-changes')`), `${label}: the Workspace button says this chat has changed files`);
          assert.ok(/3 changed/.test(await js(`document.querySelector(${q(button)}).title`)), `${label}: and how many`);
        }
      }
    }

    // Makes and the workspace replace each other (one exclusive pane). The stack names each pane's kind.
    win.setContentSize(1440, 900); await delay(400);
    await openChat('s1');
    const kinds = () => js("[...document.querySelectorAll('.chat-stacked-pane')].filter(p => !p.hidden).map(p => p.dataset.paneKind)");
    await click(button);
    await waitFor("!!document.querySelector('.chat-workspace-pane')");
    assert.deepEqual(await kinds(), ['workspace']);
    await click('.chat-pane-icon[aria-label="Makes"]');
    await waitFor("!document.querySelector('.chat-workspace-pane')");
    assert.ok(!(await kinds()).includes('workspace'), 'Makes replaces the workspace: ' + await kinds());
    await click(button);
    await waitFor("!!document.querySelector('.chat-workspace-pane')");
    assert.deepEqual(await kinds(), ['workspace'], 'the workspace replaces Makes: ' + await kinds());
    // The button closes it too; switching chats closes it.
    await click(button);
    await waitFor("!document.querySelector('.chat-workspace-pane')");
    await click(button);
    await waitFor("!!document.querySelector('.chat-workspace-pane .cm-editor')");
    await openChat('s2');
    assert.ok(await js("!document.querySelector('.chat-workspace-pane')"), 'another chat does not keep the pane');

    // A chat that has changed nothing: no dot, and the pane says so.
    demoState.workspaceEmpty = true;
    await openChat('s1');
    await waitFor(`!!document.querySelector(${q(button)})`);
    await delay(300);
    await click(button);
    await waitFor("!!document.querySelector('.chat-workspace-pane .cw-row[data-group=\"folder\"]')");
    await waitFor(`!document.querySelector(${q(button)}).classList.contains('has-changes')`);
    assert.deepEqual(await rows('changed'), [], 'no changed group');
    assert.ok(/Nothing has changed/.test(await js("document.querySelector('.chat-workspace-pane .cw-message').textContent")), 'the empty pane says so');
    await shot('empty-night');
    await closePane();
  } finally {
    demoState.workspaceEmpty = false;
    await js("document.querySelector('.chat-workspace-pane')?.remove(), true");
    await setTheme(startTheme);
    win.setContentSize(1440, 900);
  }
};
