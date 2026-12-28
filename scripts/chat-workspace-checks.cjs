// The chat workspace and the chat's ONE right-side panel (2026-12-03; one panel and four views, 2026-12-04).
// Files: static/js/chatSidePanel.js, chatWorkspacePane.js, chatWorkspaceTree.js, chatSessionRail.js, static/css/chat-workspace.css.
// Run with `ui-smoke.cjs --chat-workspace-only`; the full run includes it.
//
// The demo backend (demo/fixtures.js, workspaceDemo) stands in for a chat's workspace: a small project called "capstone"
// with six files changed in the chat (a JSX page, two SQL files, a Markdown write-up, an HTML page and its style sheet).
// Chat s1 has a workspace (its family and rail answers say so); chat s2 is a plain chat and has none.
// Checked, in Night and Parchment at the desktop width and at 1100 px:
//   Code      the Workspace button opens it in the side panel beside the chat; as the Workspace boards draw it (2026-12-16):
//             a 48 px header (the section switch with icons, Changes with its count in gold; the repository button; Fill
//             the window; Close), "Files" with Find a file over one tree (no arrows) whose changed files are marked where
//             they are, their folders opened; the newest changed file opens in a tab with line numbers and syntax
//             colours, green lines it added and a red line it removed; read only; tabs close (button and Ctrl+W); arrow
//             keys move in the tree; Escape closes it and focus goes back to the button; no sideways scroll.
//             Its colours are the side panel's own (2026-12-16, David): the card on the shell's surface, the code and the
//             open tab on the ground, the tab strip and the tree with no fill of their own; gold on the count and marks.
//   splits    the Files tree's width is dragged by a thin handle (a separator: pointer, ArrowLeft and ArrowRight by 24 px,
//             double-click back to 208 px), kept inside its limits and remembered in this browser; none on a phone.
//             The Documents list has its own handle and its own remembered width.
//   documents Document has "Documents" on the left under the tab strip (208 px; rows as the tree's: the changed documents
//             first, then the open ones); a row opens that document; on a phone the strip's button opens the list.
//   long name a folder or branch longer than the repository button scrolls sideways (a thin bar, the wheel, the arrow
//             keys; focus stays on the button) and is never cut; so do long names and paths in its menu.
//   as shipped every later part on at once: the marks of both kinds, an editable file, nothing over anything else.
// And once, at the desktop width:
//   one panel the Session view and the workspace are the same box: same element, same top, right and bottom edge, same
//             56 px header, the close button in the same place; a trigger switches what is inside; never two at once; the
//             chat's other side panes (Makes) take the same place with the same header; the header lines up with the chat's.
//   reason    a plain chat offers no workspace (no button, no Changes section); a chat with one shows Changes in its
//             Session view, and "View changes" opens the Changes view.
//   views     Changes (each file, its diff), Document (the open files' tab strip at its top, a Markdown file as a page,
//             new blocks tinted, Source goes to the code, where the strip is over the code only), Website (an HTML file in a locked frame: no script, no link, its style sheet put in; three widths).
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
  // One state in Parchment and in Night, for the comparison with the design boards; the theme is left as it was.
  const bothThemes = async name => {
    const was = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
    for (const [mode, look] of [['default', 'parchment'], ['night', 'night']]) { await setTheme(mode); await shot(`${name}-${look}`); }
    await setTheme(was);
  };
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
  // A real pointer: `held` is whether the left button is down while it moves.
  const mouse = (type, x, y, held = type === 'mousePressed') => win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !held ? 'none' : 'left',
    buttons: held ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'mouse' });
  // The Files tree's split: its width on screen, what the handle says, and what this browser remembers (per account:
  // chatPaneStack.js paneStorageKey adds the account to the key, as it does for the chat's own divider).
  const SPLIT_KEY = 'kairos:workspace-split:tree';
  const forgetSplit = "Object.keys(localStorage).filter(k => k.startsWith('kairos:workspace-split:')).forEach(k => localStorage.removeItem(k))";
  const splitOf = (id, side) => js(`(() => { const h = document.querySelector('${pane} .cw-split[data-split=${q(id)}]'), t = document.querySelector('${pane} ${side}'), name = 'kairos:workspace-split:' + ${q(id)};
    return { tree: Math.round(t.getBoundingClientRect().width), now: h.getAttribute('aria-valuenow'), kept: Object.keys(localStorage).filter(k => k === name || k.startsWith(name + ':')).map(k => localStorage.getItem(k)).join('|') || null }; })()`);
  const split = () => splitOf('tree', '.cw-tree-wrap');
  const wheel = (x, y, deltaY) => win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY, button: 'none', buttons: 0, pointerType: 'mouse' });
  // The Documents list: its heading, its rows (name, mark, * on the one shown) and where it sits.
  const docList = () => js(`(() => { const d = document.querySelector('${pane} .cw-doc'), l = d.querySelector('.cw-doc-list'), r = n => n.getBoundingClientRect();
    return { head: l.querySelector('.cw-tree-title').textContent, rows: [...l.querySelectorAll('.cw-doc-row')].map(n => n.querySelector('.cw-name').textContent + (n.querySelector('.cw-status')?.textContent ? ' ' + n.querySelector('.cw-status').textContent : '') + (n.classList.contains('on') ? '*' : '')),
      w: Math.round(r(l).width), shown: l.getClientRects().length > 0 }; })()`);
  // The card's colours, each beside the token it must come from (read through a probe, so every look answers for itself).
  const tones = () => js(`(() => { const p = document.querySelector(${q(panel)}), probe = document.createElement('i'); p.append(probe);
    const fill = n => getComputedStyle(n).backgroundColor, ink = n => getComputedStyle(n).color;
    const token = value => { probe.style.background = value; return fill(probe); };
    const modes = [...p.querySelectorAll('.cw-modes')].find(n => n.getClientRects().length), on = p.querySelector('.cw-filebar .cw-tab.on');
    const out = { card: fill(p), surface: token('var(--rd-surface-solid, var(--rd-surface))'), board: token('var(--sidebar-bg)'), ground: token('var(--rd-ground)'), wash: token('var(--rd-surface-2)'),
      gold: token('var(--rd-gold-ink, var(--accent))'), line: token('var(--rd-line)'), strip: fill(p.querySelector('.cw-filebar')), tab: fill(on), underline: getComputedStyle(on).boxShadow, view: fill(p.querySelector('.cw-view')),
      tree: fill(p.querySelector('.cw-tree-wrap')), row: fill(p.querySelector('.cw-row.on')), switch: fill(modes), chosen: fill(modes.querySelector('[aria-pressed="true"]')), border: getComputedStyle(p).borderTopColor,
      count: ink(modes.querySelector('.cw-count')), mark: ink(p.querySelector('.cw-row .cw-status')) };
    probe.remove(); return out; })()`);
  const CLEAR = 'rgba(0, 0, 0, 0)';
  const CHANGED = ['src/CoursePage.jsx', 'db/schema.sql', 'db/seed.sql', 'docs/SQL-02 write-up.md', 'site/index.html', 'site/style.css'];
  const TREE = ['db', 'db/schema.sql', 'db/seed.sql', 'docs', 'docs/notes.md', 'docs/SQL-02 write-up.md', 'site', 'site/index.html', 'site/style.css',
    'src', 'src/api.js', 'src/App.jsx', 'src/CoursePage.jsx', 'package.json', 'README.md'];

  // The parts of the card that came later have a host feature each, all on as shipped (2026-12-23). The card under them is checked
  // with them off, said here; each part has its own check or section, and `shipped` puts all of them back together.
  const LATER = ['workspace_repo_actions', 'workspace_website', 'workspace_launch_app', 'workspace_line_ranges', 'workspace_desktop_app', 'workspace_following', 'workspace_file_marks', 'workspace_line_notes',
    'workspace_fill_window', 'workspace_turn_changes', 'chat_turn_card', 'chat_peek'];
  const hostWas = demoState.hostFeatures;
  const parts = async on => { demoState.hostFeatures = on ? hostWas : { ...(hostWas || {}), ...Object.fromEntries(LATER.map(name => [name, false])) };
    for (const key of ['workspaceRepo', 'workspaceWebsite', 'workspaceLaunchApp', 'workspaceLineRanges', 'workspaceDesktopApp']) demoState[key] = undefined;
    await js("Promise.all([import('/static/js/chatWorkingFiles.js').then(m => m.forgetWorkingFeatures()), import('/static/js/chatWorkspaceFill.js').then(m => m.forgetDesktopStates()), import('/static/js/chatTurnCard.js').then(m => m.forgetTurnHistory())]).then(() => true)"); };

  try {
    await js("localStorage.setItem('kairos:chat-rail', 'closed'); localStorage.removeItem('kairos:chat-pane-width'); " + forgetSplit);
    // The Terminal section (2.4.0): its own file, chat-workspace-terminal-checks.cjs.
    await require('./chat-workspace-terminal-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, root });
    // The Website section as drawn and the card's width rules (2.4.0): their own file, chat-workspace-website-checks.cjs.
    await require('./chat-workspace-website-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, root });
    await require('./chat-workspace-reconnect-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, root });
    await parts(false);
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
        // The tree (Chats spec, Code): "Files", then one tree, folders first, no arrows; each changed file marked where it is,
        // its folder opened. No "Changed in this chat" group and no folder-name heading.
        assert.equal(await js(`document.querySelector('${pane} .cw-tree-head .cw-tree-title').textContent`), 'Files', `${label}: the tree is headed Files`);
        assert.ok(await js(`!!document.querySelector('${pane} .cw-tree-head .cw-find-file[aria-label="Find a file"]')`), `${label}: Find a file sits beside Files`);
        assert.deepEqual(await js(`[...document.querySelectorAll('${pane} .cw-tree .cw-label, ${pane} .cw-tree .cw-caret')].length`), 0, `${label}: no group headings and no arrows`);
        assert.deepEqual(await rows('changed'), [], `${label}: no separate changed list`);
        assert.deepEqual(await rows('folder'), TREE, `${label}: one tree with the changed files' folders open: ${await rows('folder')}`);
        const marks = await js(`Object.fromEntries([...document.querySelectorAll('${pane} .cw-row .cw-status')].map(n => [n.closest('.cw-row').dataset.path, n.textContent]))`);
        assert.deepEqual(marks, { 'db/schema.sql': 'M', 'db/seed.sql': 'A', 'docs/SQL-02 write-up.md': 'M', 'site/index.html': 'A', 'site/style.css': 'A', 'src/CoursePage.jsx': 'M' },
          `${label}: each changed file is marked where it is: ${JSON.stringify(marks)}`);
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
        assert.ok(/Read only/.test(viewer.status) && /JSX/.test(viewer.status) && /\+ added in this chat · \u2212 removed/.test(viewer.status), `${label}: status bar: ${viewer.status}`);
        // Read only: the editor refuses typing.
        const readOnly = await js(`import('/static/js/vendor/forge-vendor.js').then(cm => { const view = cm.EditorView.findFromDOM(document.querySelector('${pane} .cm-editor')); const before = view.state.doc.toString();
          view.contentDOM.focus(); view.dispatch({ changes: { from: 0, insert: 'x' }, filter: true }); return [view.state.readOnly, view.state.doc.toString() === before]; })`);
        assert.ok(readOnly[0], `${label}: the viewer is read only`);
        assert.equal(await js(`document.querySelector('${pane} .cm-content').getAttribute('aria-readonly')`), 'true', `${label}: and says so to a screen reader`);
        // With the caret in it the code keeps the card's look: no dotted frame of the editor library's own.
        const frame = await js(`(() => { const n = document.querySelector('${pane} .cm-editor.cm-focused'); return n && getComputedStyle(n).outlineStyle; })()`);
        assert.equal(frame, 'none', `${label}: the open code has no frame of the library's own: ${frame}`);
        assert.deepEqual(await sideways(), [], `${label}: no sideways scroll`);
        // The header: the branch, and the five views with Code chosen and the lines added on Changes.
        const head = await js(`(() => { const p = document.querySelector(${q(panel)}), shown = n => !!n && n.getClientRects().length > 0;
          const modes = [...p.querySelectorAll('.cw-modes')].find(shown);
          return { branch: shown(p.querySelector('.cw-root-btn .cw-root-branch')) ? p.querySelector('.cw-root-btn .cw-root-branch').textContent : '', live: shown(p.querySelector('.sp-actions .cw-live')),
            modes: [...modes.children].map(b => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')), inHead: !!modes.closest('.sp-head') }; })()`);
        assert.deepEqual(head.modes, ['Code*', 'Changes6', 'Document', 'Terminal', 'Website'], `${label}: the five views, Changes with its file count: ${head.modes}`);
        if (!narrow) {
          const look = await js(`(() => { const p = document.querySelector(${q(panel)}), h = p.querySelector('.sp-head'), acts = [...p.querySelector('.sp-actions').children].filter(n => n.getClientRects().length);
            const r = n => Math.round(n.getBoundingClientRect().height);
            return { head: r(h), title: p.querySelector('.sp-title').getClientRects().length && p.querySelector('.sp-title').getBoundingClientRect().width > 2,
              order: acts.map(n => n.classList.contains('cw-modes') ? 'switch' : n.classList.contains('cw-root-pick') ? 'repo' : n.classList.contains('cw-fill') ? 'fill' : n.classList.contains('cw-head-gap') ? 'gap' : n.className),
              icons: [...p.querySelectorAll('.sp-head .cw-modes button')].every(b => !!b.querySelector('svg')), count: getComputedStyle(p.querySelector('.sp-head .cw-count')).color,
              gold: getComputedStyle(document.documentElement).getPropertyValue('--rd-gold-ink').trim(), tab: r(p.querySelector('.cw-filebar')), tree: Math.round(p.querySelector('.cw-tree-wrap').getBoundingClientRect().width),
              row: r(p.querySelector('.cw-tree .cw-row')), foot: r(p.querySelector('.cw-editor .cw-status-bar')), close: r(p.querySelector('.sp-close')) }; })()`);
          assert.equal(look.head, 48, `${label}: the header is 48 px`);
          assert.ok(!look.title, `${label}: no title in the header`);
          assert.deepEqual(look.order, ['switch', 'gap', 'repo', 'fill'], `${label}: switch left; repository and Fill right: ${look.order}`);
          assert.ok(look.icons, `${label}: each section has its icon`);
          assert.deepEqual([look.tab, look.tree, look.row, look.foot, look.close], [34, 208, 26, 28, 32], `${label}: tabs 34, tree 208, rows 26, foot 28, close 32: ${JSON.stringify(look)}`);
        }
        // Colours (2026-12-16, David: back to the side panel's own): the card is the shell's surface, not the board's fill; the tab
        // strip and the tree have no fill of their own; the open tab and the code sit on the ground, the tab underlined in gold;
        // the section switch is a ground pill with the chosen one washed; the count and the marks stay gold.
        const tone = await tones();
        assert.equal(tone.card, tone.surface, `${label}: the card is the side panel's surface: ${JSON.stringify(tone)}`);
        if (tone.board !== tone.surface) assert.notEqual(tone.card, tone.board, `${label}: not the board's sidebar fill`);
        assert.equal(tone.border, tone.line, `${label}: its edge is the shared line`);
        assert.deepEqual([tone.strip, tone.tree], [CLEAR, CLEAR], `${label}: the tab strip and the tree have no fill of their own: ${JSON.stringify(tone)}`);
        assert.deepEqual([tone.tab, tone.view], [tone.ground, tone.ground], `${label}: the open tab and the code sit on the ground: ${JSON.stringify(tone)}`);
        assert.notEqual(tone.underline, 'none', `${label}: the open tab keeps its gold underline`);
        assert.deepEqual([tone.switch, tone.chosen], [tone.ground, tone.wash], `${label}: the section switch is a ground pill, the chosen one washed: ${JSON.stringify(tone)}`);
        assert.ok(tone.row !== CLEAR && tone.row !== tone.wash, `${label}: the open file's row has its ink wash: ${tone.row}`);
        assert.deepEqual([tone.count, tone.mark], [tone.gold, tone.gold], `${label}: the count and the marks stay gold: ${JSON.stringify(tone)}`);
        // The tab strip is over the code only, beside the tree; the tree's handle sits between them.
        const strip = await js(`(() => { const p = document.querySelector(${q(pane)}), bar = p.querySelector('.cw-filebar'), r = n => n.getBoundingClientRect(), h = p.querySelector('.cw-split[data-split="tree"]');
          return { count: p.querySelectorAll('.cw-filebar').length, inEditor: bar.parentElement.classList.contains('cw-editor') && bar === bar.parentElement.firstElementChild,
            besideTree: Math.round(r(bar).left) >= Math.round(r(p.querySelector('.cw-tree-wrap')).right), handle: [h.getAttribute('role'), h.getAttribute('aria-orientation'), h.getAttribute('aria-valuenow'), h.getAttribute('aria-valuemin'), h.tabIndex, !!h.getAttribute('aria-label'), h.getAttribute('aria-controls') === p.querySelector('.cw-tree-wrap').id],
            between: h.previousElementSibling === p.querySelector('.cw-tree-wrap') && h.nextElementSibling === p.querySelector('.cw-editor'), grip: Math.round(r(h).width), cursor: getComputedStyle(h).cursor }; })()`);
        assert.deepEqual(strip, { count: 1, inEditor: true, besideTree: true, handle: ['separator', 'vertical', '208', '140', 0, true, true], between: true, grip: 7, cursor: 'col-resize' },
          `${label}: one tab strip, over the code; the tree's handle is a separator at 208 px: ${JSON.stringify(strip)}`);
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
        // Back to the first tab: its green lines are still there. Opening an open file from the tree is the same tab.
        await click(`${pane} .cw-filebar .cw-tab:first-child .cw-tab-main`);
        await waitFor(`document.querySelectorAll('${pane} .cm-line.cw-line-add').length === 5`);
        await click(`${pane} .cw-row[data-group="folder"][data-path="src/CoursePage.jsx"]`);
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
        // Arrow keys move in the tree; Left shuts a folder, Right opens it, Enter opens a file.
        await js(`document.querySelector('${pane} .cw-row[data-group="folder"][data-path="db"]').focus()`);
        await key('ArrowDown', 'ArrowDown', 40);
        assert.equal(await js("document.activeElement?.dataset.path"), 'db/schema.sql', `${label}: ArrowDown moves to the next row: ${await active()}`);
        await key('End', 'End', 35);
        assert.equal(await js("document.activeElement?.dataset.path"), 'README.md', `${label}: End moves to the last row: ${await active()}`);
        await js(`document.querySelector('${pane} .cw-row[data-group="folder"][data-path="docs"]').focus()`);
        await key('ArrowLeft', 'ArrowLeft', 37);
        await waitFor(`!document.querySelector('${pane} .cw-row[data-path="docs/notes.md"]')`);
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
      // The Workspace board (2026-12-16) draws its own 48 px header with a 32 px close: same top, the close at the same right edge.
      assert.deepEqual([work.head.y, work.head.h], [session.head.y, 48], `${look}: the header starts at the same top; the Workspace's is 48 px`);
      assert.ok(Math.abs(work.close.right - session.close.right) <= 4, `${look}: the close button keeps its right edge: ${work.close.right} vs ${session.close.right}`);
      assert.ok(work.box.w > 600, `${look}: the workspace is the wide view: ${work.box.w}`);
      const main = await rect('#chat-main');
      assert.ok(main.w >= 380 && main.right <= work.box.x, `${look}: the chat keeps its own column beside it: ${JSON.stringify(main)}`);
      assert.equal(await js(`document.querySelector(${q(railButton)}).getAttribute('aria-expanded')`), 'false', `${look}: the Session button is no longer pressed`);
      assert.equal(Math.round((await rect(`${pane} .cw-tree-wrap`)).w), 208, `${look}: the tree is the board's 208 px`);
      // The shared top blur is on the chat with the workspace open.
      assert.equal(await js("document.querySelectorAll('#chat-main .chat-mobile-header > .top-blur-layer').length"), 1, `${look}: the chat has the shared top blur with the workspace open`);
      assert.ok(await js("document.getElementById('chat-messages').classList.contains('top-blur-scroll')"), `${look}: and its messages carry the fade`);
      await shot(`workspace-${look}`);

      // -- the Files tree's split: dragged, moved with the arrow keys, kept inside its limits, remembered -------------------
      assert.deepEqual(await split(), { tree: 208, now: '208', kept: null }, `${look}: the tree starts at the board's 208 px, nothing remembered`);
      const grip = await js(`(() => { const r = document.querySelector('${pane} .cw-split[data-split="tree"]').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
      const editorBefore = await rect(`${pane} .cw-editor`);
      await mouse('mouseMoved', grip.x, grip.y);
      await mouse('mousePressed', grip.x, grip.y);
      assert.ok(await js(`document.querySelector('${pane} .cw-body').classList.contains('cw-splitting') && document.activeElement.classList.contains('cw-split')`), `${look}: a drag holds the handle`);
      await mouse('mouseMoved', grip.x + 30, grip.y, true);
      await mouse('mouseMoved', grip.x + 60, grip.y, true);
      assert.equal((await split()).tree, 268, `${look}: the tree follows the pointer`);
      await mouse('mouseReleased', grip.x + 60, grip.y);
      assert.deepEqual(await split(), { tree: 268, now: '268', kept: '268' }, `${look}: dragged 60 px wider, said and remembered: ${JSON.stringify(await split())}`);
      assert.ok(await js(`!document.querySelector('${pane} .cw-body').classList.contains('cw-splitting')`), `${look}: letting go ends the drag`);
      const editorAfter = await rect(`${pane} .cw-editor`);
      assert.deepEqual([editorAfter.x - editorBefore.x, editorAfter.right], [60, editorBefore.right], `${look}: the code gives the room, the card's edge stays`);
      assert.deepEqual(await sideways(), [], `${look}: no sideways scroll with a wider tree`);
      await mouse('mouseMoved', grip.x + 300, grip.y + 200);
      await js(`document.querySelector('${pane} .cw-split[data-split="tree"]').focus()`);
      await key('ArrowRight', 'ArrowRight', 39);
      assert.deepEqual(await split(), { tree: 292, now: '292', kept: '292' }, `${look}: ArrowRight widens it 24 px`);
      for (let i = 0; i < 8; i++) await key('ArrowLeft', 'ArrowLeft', 37);
      assert.deepEqual(await split(), { tree: 140, now: '140', kept: '140' }, `${look}: ArrowLeft narrows it, never under 140 px: ${JSON.stringify(await split())}`);
      assert.ok(await js("document.activeElement.classList.contains('cw-split')"), `${look}: the arrow keys stay on the handle (the tree does not take them)`);
      for (let i = 0; i < 40; i++) await key('ArrowRight', 'ArrowRight', 39);
      const widest = await split(), room = (await rect(`${pane} .cw-body`)).w;
      assert.deepEqual([widest.tree, widest.now, widest.kept], [Math.min(480, room - 240), String(Math.min(480, room - 240)), String(Math.min(480, room - 240))], `${look}: never over 480 px, and the code keeps 240 px: ${JSON.stringify(widest)} in ${room}`);
      for (let i = 0; i < 40; i++) await key('ArrowLeft', 'ArrowLeft', 37);
      for (let i = 0; i < 3; i++) await key('ArrowRight', 'ArrowRight', 39);
      assert.deepEqual(await split(), { tree: 212, now: '212', kept: '212' }, `${look}: left at 212 px for the next opening`);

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
        tabs: [...document.querySelectorAll('${pane} .cw-doc > .cw-filebar .cw-tab.on')].map(t => t.textContent + '*'), status: document.querySelector('${pane} .cw-doc .cw-status-bar').textContent,
        toggle: [...document.querySelectorAll('${pane} .cw-doc .cw-switch button')].map(b => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')) }; })()`);
      assert.equal(page.h1, 'SQL-02: Relational modeling', `${look}: the Markdown file is shown as a page`);
      assert.equal(page.table, 3, `${look}: its table is a table`);
      assert.ok(page.tinted.length === 3 && page.tinted[0] === 'New relationships', `${look}: the blocks this chat added are tinted: ${page.tinted}`);
      assert.deepEqual(page.tabs, ['SQL-02 write-up.md*'], `${look}: the document's tab`);
      // The tab strip is at the top of the Document view (2026-12-16, David), the same 34 px strip, across the whole view;
      // there is still one strip, and the Preview and Source switch and the page come under it.
      const docStrip = await js(`(() => { const p = document.querySelector(${q(pane)}), d = p.querySelector('.cw-doc'), bar = d.querySelector(':scope > .cw-filebar'), r = n => n.getBoundingClientRect();
        if (!bar) return null;
        return { first: bar === d.firstElementChild, count: p.querySelectorAll('.cw-filebar').length, top: Math.round(r(bar).top - r(d).top), h: Math.round(r(bar).height), wide: Math.round(r(bar).width) === Math.round(r(d).width),
          names: [...bar.querySelectorAll('.cw-tab-name')].map(n => n.textContent), order: [...d.children].filter(n => n.getClientRects().length).map(n => n.className.split(' ').pop()),
          fill: getComputedStyle(bar).backgroundColor, toggle: bar.querySelector('.cw-files-toggle').getClientRects().length }; })()`);
      assert.ok(docStrip, `${look}: Document shows the tab strip`);
      assert.deepEqual([docStrip.first, docStrip.count, docStrip.top, docStrip.h, docStrip.wide, docStrip.toggle], [true, 1, 0, 34, true, 0], `${look}: the one 34 px tab strip is the top row of Document: ${JSON.stringify(docStrip)}`);
      assert.deepEqual(docStrip.order, ['cw-filebar', 'cw-doc-body'], `${look}: the strip, then the list beside the page: ${docStrip.order}`);
      // "Documents" (the Document board): the list on the left under the strip, 208 px, rows as the Files tree's; the page beside it.
      const docSide = await js(`(() => { const p = document.querySelector(${q(pane)}), b = p.querySelector('.cw-doc-body'), r = n => n.getBoundingClientRect(), vis = n => n.getClientRects().length > 0, l = b.querySelector('.cw-doc-list'), row = l.querySelector('.cw-doc-row'), treeRow = p.querySelector('.cw-tree .cw-row') || row;
        return { body: [...b.children].filter(vis).map(n => n.className.split(' ').pop()), main: [...b.querySelector('.cw-doc-main').children].filter(vis).map(n => n.className.split(' ').pop()),
          under: Math.round(r(l).top) === Math.round(r(p.querySelector('.cw-doc > .cw-filebar')).bottom), left: Math.round(r(l).left) === Math.round(r(b).left), beside: Math.round(r(b.querySelector('.cw-doc-page')).left) >= Math.round(r(l).right),
          rowH: Math.round(r(row).height), icon: !!row.querySelector('.cw-icon svg'), fill: getComputedStyle(l).backgroundColor, on: getComputedStyle(row).backgroundColor, role: [l.querySelector('.cw-doc-rows').getAttribute('role'), row.getAttribute('role'), row.getAttribute('aria-selected')],
          mark: getComputedStyle(row.querySelector('.cw-status')).color, font: getComputedStyle(row).fontSize }; })()`);
      assert.deepEqual(await docList(), { head: 'Documents', rows: ['SQL-02 write-up.md M*'], w: 208, shown: true }, `${look}: the Documents list: the document this chat changed, marked and chosen: ${JSON.stringify(await docList())}`);
      assert.deepEqual([docSide.body, docSide.main], [['cw-doc-list', 'cw-split', 'cw-doc-main'], ['cw-doc-bar', 'cw-doc-page', 'cw-status-bar']], `${look}: list, handle, then switch, page and foot: ${JSON.stringify(docSide)}`);
      assert.ok(docSide.under && docSide.left && docSide.beside, `${look}: the list sits under the tab strip, at the left, beside the page: ${JSON.stringify(docSide)}`);
      assert.deepEqual([docSide.rowH, docSide.icon, docSide.font, docSide.role], [26, true, '13px', ['listbox', 'option', 'true']], `${look}: its rows are the tree's rows: ${JSON.stringify(docSide)}`);
      const docTone = await tones();
      assert.equal(docSide.fill, CLEAR, `${look}: the list has no fill of its own (the panel's surface shows)`);
      assert.equal(docSide.on, docTone.row, `${look}: the chosen document has the tree's chosen wash`);
      assert.equal(docSide.mark, docTone.gold, `${look}: its mark is gold`);
      assert.ok(docStrip.names.includes('CoursePage.jsx') && docStrip.names.includes('SQL-02 write-up.md'), `${look}: it holds every open file: ${docStrip.names}`);
      assert.equal(docStrip.fill, CLEAR, `${look}: with no fill of its own`);
      assert.deepEqual(await sideways(), [], `${look}: Document: no sideways scroll`);
      assert.deepEqual(page.toggle, ['Preview*', 'Source']);
      assert.ok(/Read only/.test(page.status) && /\+ added in this chat/.test(page.status), `${look}: the page's status bar: ${page.status}`);
      await shot(`document-${look}`);
      await click(`${pane} .cw-doc .cw-switch [data-id="source"]`);
      await waitFor(`document.querySelector(${q(pane)}).dataset.mode === 'code'`);
      assert.deepEqual((await tabs()).filter(t => t.endsWith('*')), ['SQL-02 write-up.md*'], `${look}: Source opens the same file as code`);
      assert.deepEqual(await js(`(() => { const p = document.querySelector(${q(pane)}), bar = p.querySelector('.cw-filebar'); return [p.querySelectorAll('.cw-filebar').length, bar.parentElement.className, bar === bar.parentElement.firstElementChild,
        Math.round(bar.getBoundingClientRect().left) >= Math.round(p.querySelector('.cw-tree-wrap').getBoundingClientRect().right)]; })()`), [1, 'cw-editor', true, true], `${look}: back in Code the strip is over the code only, beside the tree`);
      // The arrow keys walk the tabs across both places: from the page's tab to a code file (the strip goes back over the code)
      // and back to the page (the strip goes to the top of Document); the keyboard's place stays on the tab each time.
      await click(`${pane} .cw-body .cw-status-bar .cw-link`);
      await waitFor(`document.querySelector(${q(pane)}).dataset.mode === 'document' && !!document.querySelector('${pane} .cw-doc > .cw-filebar .cw-tab.on')`);
      await js(`document.querySelector('${pane} .cw-filebar .cw-tab.on .cw-tab-main').focus()`);
      await key('ArrowLeft', 'ArrowLeft', 37);
      await waitFor(`document.querySelector(${q(pane)}).dataset.mode === 'code' && document.querySelector('${pane} .cw-editor > .cw-filebar .cw-tab.on .cw-tab-name')?.textContent === 'CoursePage.jsx'`);
      assert.ok(await js(`!!document.activeElement?.closest('.cw-editor > .cw-filebar .cw-tab.on') && document.activeElement.classList.contains('cw-tab-main')`), `${look}: ArrowLeft lands on the code file's tab, over the code: ${await active()}`);
      await key('ArrowRight', 'ArrowRight', 39);
      await waitFor(`document.querySelector(${q(pane)}).dataset.mode === 'document' && document.querySelector('${pane} .cw-doc > .cw-filebar .cw-tab.on .cw-tab-name')?.textContent === 'SQL-02 write-up.md'`);
      assert.ok(await js(`!!document.activeElement?.closest('.cw-doc > .cw-filebar .cw-tab.on') && document.activeElement.classList.contains('cw-tab-main')`), `${look}: ArrowRight lands on the page's tab, at the top of Document: ${await active()}`);
      await click(`${pane} .cw-doc .cw-switch [data-id="source"]`);
      await waitFor(`document.querySelector(${q(pane)}).dataset.mode === 'code'`);
      // A document opened from the tree joins the list after the changed ones; a row opens its document as a page; the
      // arrow keys move in the list; the list's own handle sizes it and remembers its own width.
      await click(`${pane} .cw-row[data-group="folder"][data-path="docs/notes.md"]`);
      await waitFor(`document.querySelector('${pane} .cw-filebar .cw-tab.on .cw-tab-name')?.textContent === 'notes.md'`);
      await pickMode('document');
      await waitFor(`document.querySelectorAll('${pane} .cw-doc-row').length === 2 && !!document.querySelector('${pane} .cw-doc-page h1')`);
      assert.deepEqual((await docList()).rows, ['SQL-02 write-up.md M*', 'notes.md'], `${look}: changed documents first, then the open ones: ${(await docList()).rows}`);
      await click(`${pane} .cw-doc-row[data-path="docs/notes.md"]`);
      await waitFor(`/Week 1/.test(document.querySelector('${pane} .cw-doc-page')?.textContent || '') && document.querySelector('${pane} .cw-doc-row.on')?.dataset.path === 'docs/notes.md'`);
      assert.deepEqual([(await docList()).rows, await js(`document.querySelector('${pane} .cw-doc > .cw-filebar .cw-tab.on .cw-tab-name').textContent`), await mode(), await js("document.activeElement?.dataset.path")],
        [['SQL-02 write-up.md M', 'notes.md*'], 'notes.md', 'document', 'docs/notes.md'], `${look}: a row opens its document as a page, in its tab, and keeps the focus`);
      await shot(`document-list-${look}`);
      await key('ArrowUp', 'ArrowUp', 38);
      assert.equal(await js("document.activeElement?.dataset.path"), 'docs/SQL-02 write-up.md', `${look}: ArrowUp moves in the list: ${await active()}`);
      await key('Enter', 'Enter', 13);
      await waitFor(`document.querySelector('${pane} .cw-doc-page h1')?.textContent === 'SQL-02: Relational modeling' && document.querySelector('${pane} .cw-doc-row.on')?.dataset.path === 'docs/SQL-02 write-up.md'`);
      const docHandle = await js(`(() => { const h = document.querySelector('${pane} .cw-split[data-split="docs"]'), l = document.querySelector('${pane} .cw-doc-list');
        return [h.getAttribute('role'), h.getAttribute('aria-valuenow'), h.getAttribute('aria-valuemin'), h.tabIndex, h.getAttribute('aria-label'), h.getAttribute('aria-controls') === l.id, h.previousElementSibling === l, Math.round(h.getBoundingClientRect().width)]; })()`);
      assert.deepEqual(docHandle, ['separator', '208', '140', 0, 'Resize the documents list', true, true, 7], `${look}: the list has its own handle: ${JSON.stringify(docHandle)}`);
      const docGrip = await js(`(() => { const r = document.querySelector('${pane} .cw-split[data-split="docs"]').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
      await mouse('mouseMoved', docGrip.x, docGrip.y);
      await mouse('mousePressed', docGrip.x, docGrip.y);
      await mouse('mouseMoved', docGrip.x + 48, docGrip.y, true);
      await mouse('mouseReleased', docGrip.x + 48, docGrip.y);
      assert.deepEqual(await splitOf('docs', '.cw-doc-list'), { tree: 256, now: '256', kept: '256' }, `${look}: the Documents list is dragged 48 px wider and remembered: ${JSON.stringify(await splitOf('docs', '.cw-doc-list'))}`);
      assert.equal((await split()).kept, '212', `${look}: the Files tree keeps its own width`);
      await mouse('mouseMoved', docGrip.x + 300, docGrip.y + 100);
      await js(`document.querySelector('${pane} .cw-split[data-split="docs"]').focus()`);
      await key('ArrowLeft', 'ArrowLeft', 37);
      assert.deepEqual(await splitOf('docs', '.cw-doc-list'), { tree: 232, now: '232', kept: '232' }, `${look}: ArrowLeft narrows it 24 px`);
      assert.deepEqual(await sideways(), [], `${look}: Document with a wider list: no sideways scroll`);
      await js(`document.querySelector('${pane} .cw-split[data-split="docs"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
      assert.deepEqual(await splitOf('docs', '.cw-doc-list'), { tree: 208, now: '208', kept: null }, `${look}: a double-click resets the list to 208 px`);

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
      // Makes keeps the shell's 56 px header and round close (the Session view's); the Workspace draws its own 48 px one.
      assert.deepEqual(stack.close, session.close, `${look}: and its close button is the panel's, in the same place: ${JSON.stringify(stack.close)} / ${JSON.stringify(session.close)}`);
      await shot(`makes-${look}`);
      // The Workspace button takes the place back; the button closes it; another chat does not keep it.
      await click(button);
      await waitFor(`document.querySelector(${q(panel)})?.dataset.view === 'workspace' && !document.querySelector(${q(panel)}).hidden`);
      assert.equal(await surfaces(), 1, `${look}: the workspace takes Makes' place`);
      await click(button);
      await gone();
      await click(button);
      await waitFor(`!!document.querySelector('${pane} .cm-editor')`);
      // Opened again, the tree is as wide as it was left; a double-click on its handle goes back to the board's 208 px.
      assert.deepEqual(await split(), { tree: 212, now: '212', kept: '212' }, `${look}: the tree's width is remembered: ${JSON.stringify(await split())}`);
      await js(`document.querySelector('${pane} .cw-split[data-split="tree"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
      assert.deepEqual(await split(), { tree: 208, now: '208', kept: null }, `${look}: a double-click resets it and forgets the width`);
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
      assert.deepEqual([files.close.y, files.close.w, files.close.h, files.close.right], [session.close.y, session.close.w, session.close.h, session.close.right], `${look}: and its close button where the Session view's is: ${JSON.stringify(files.close)} / ${JSON.stringify(session.close)}`);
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
      await pickMode('code');
      await click(`${pane} .cw-find-file`);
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
      // 2026-12-09 (the desktop top bar): the chat's header is the window's top bar (40 px), across the panel's column too; the panel starts
      // below it with the sidebar card's 12 px gap, so nothing in it sits under the window's buttons, and the bar keeps their room.
      const chatTop = await rect('#chat-main .chat-mobile-header'), panelTop = await rect(`${panel} .sp-head`);
      assert.deepEqual([chatTop.y, chatTop.h], [0, 40], 'Windows app: the chat header is the 40 px top bar: ' + JSON.stringify(chatTop));
      assert.ok(panelTop.y >= chatTop.bottom + 12, 'Windows app: the panel header starts below the bar: ' + JSON.stringify([chatTop, panelTop]));
      assert.equal(shellSession.y, 52, 'Windows app: the panel starts below the bar, 12 px under it: ' + JSON.stringify(shellSession));
      assert.ok(parseFloat(await js("getComputedStyle(document.querySelector('#chat-main .chat-mobile-header')).paddingRight")) >= 148, 'Windows app: the bar keeps the window buttons room while the panel is open');
      await shot('windows-app-session-night');
      await click(button);
      await waitFor(`!!document.querySelector('${pane} .cm-editor .cm-line')`);
      assert.equal((await rect(panel)).y, shellSession.y, 'Windows app: the workspace starts at the same height');
      await shot('windows-app-workspace-night');
      await click('.chat-pane-icon[aria-label="Makes"]');
      await waitFor("[...document.querySelectorAll('.chat-stacked-pane')].some(p => !p.hidden && p.getClientRects().length)");
      await delay(500);
      assert.equal((await rect(panel)).y, shellSession.y, 'Windows app: and so does Makes');
      assert.ok((await rect('.chat-stacked-pane:not([hidden]) :is(.rd-panel-close, .makes-close)')).y >= 40, 'Windows app: the Makes close sits below the window buttons band');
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

    // -- a long folder and branch name: the repository button scrolls it sideways, never cuts it (2026-12-16, David) -------
    demoState.workspaceLongRoot = true;
    try {
      await openChat('s1');
      await offered();
      await click(button);
      await waitFor(`!!document.querySelector('${pane} .cw-row[data-group="folder"]') && /monorepo/.test(document.querySelector('${panel} .cw-root-name')?.textContent || '')`);
      const LONG = 'capstone-enrollments-service-and-admin-dashboard-monorepo', LONG_BRANCH = 'feature/enrollments-waitlist-and-seat-limits';
      const long = () => js(`(() => { const b = document.querySelector('${panel} .cw-root-btn'), s = b.querySelector('.cw-root-scroll'), n = s.querySelector('.cw-root-name'), br = s.querySelector('.cw-root-branch-name'), r = x => x.getBoundingClientRect();
        return { button: Math.round(r(b).width), height: Math.round(r(b).height), name: n.textContent, branch: br.textContent, cut: [getComputedStyle(n).textOverflow, getComputedStyle(br).textOverflow], whole: Math.round(r(n).width) >= n.scrollWidth && n.scrollWidth > 260,
          over: s.scrollWidth > s.clientWidth, at: Math.round(s.scrollLeft), end: s.scrollWidth - s.clientWidth, bar: s.offsetHeight - s.clientHeight, x: Math.round(r(s).left + r(s).width / 2), y: Math.round(r(s).top + r(s).height / 2),
          lastSeen: Math.round(r(br).right) <= Math.round(r(s).right) + 1, focus: document.activeElement === b, stop: s.tabIndex, inHead: Math.round(r(b).right) <= Math.round(r(document.querySelector('${panel} .cw-fill')).left) }; })()`);
      const first = await long();
      assert.deepEqual([first.name, first.branch, first.cut], [LONG, LONG_BRANCH, ['clip', 'clip']], 'the long folder and branch are whole, with no ellipsis: ' + JSON.stringify(first));
      assert.ok(first.button <= 260 && first.height === 30 && first.inHead, 'the repository button keeps its size and place: ' + JSON.stringify(first));
      assert.ok(first.whole && first.over && first.at === 0, 'the name is not shortened; its part of the button scrolls: ' + JSON.stringify(first));
      assert.deepEqual([first.bar, first.stop], [5, -1], 'a thin 5 px bar; the scrolling part is not a tab stop: ' + JSON.stringify(first));
      await shot('repo-long-night');
      // The wheel is turned sideways.
      await mouse('mouseMoved', first.x, first.y);
      await wheel(first.x, first.y, 120);
      await waitFor(`document.querySelector('${panel} .cw-root-scroll').scrollLeft > 0`);
      await wheel(first.x, first.y, -2000);
      await waitFor(`document.querySelector('${panel} .cw-root-scroll').scrollLeft === 0`);
      assert.equal(await js(`document.querySelector('${panel} .cw-root-menu').hidden`), true, 'scrolling the name opens nothing');
      // The keyboard: focus stays on the button; ArrowRight and ArrowLeft move the name; the end of the branch can be reached.
      await js(`document.querySelector('${panel} .cw-root-btn').focus()`);
      await key('ArrowRight', 'ArrowRight', 39);
      const moved = await long();
      assert.ok(moved.at === 48 && moved.focus, 'ArrowRight scrolls the name 48 px with the focus on the button: ' + JSON.stringify(moved));
      for (let i = 0; i < 30; i++) await key('ArrowRight', 'ArrowRight', 39);
      const atEnd = await long();
      assert.ok(atEnd.at >= atEnd.end - 1 && atEnd.lastSeen && atEnd.focus, 'the end of the branch name can be reached: ' + JSON.stringify(atEnd));
      await key('ArrowLeft', 'ArrowLeft', 37);
      assert.ok((await long()).at < atEnd.at, 'ArrowLeft goes back');
      // The menu: a long name and path scroll in their row; the menu itself never scrolls sideways.
      await click(`${panel} .cw-root-btn`);
      await waitFor(`!document.querySelector('${panel} .cw-root-menu').hidden`);
      // Each row is two lines: the name across the row, then the path and " · branch" as one faint line. Each line scrolls by itself.
      const row = () => js(`(() => { const m = document.querySelector('${panel} .cw-root-menu'), i = m.querySelector('.cw-root-item'), t = i.querySelector('.cw-root-item-text'), n = t.querySelector('.cw-root-item-name'), s = t.querySelector('.cw-root-item-sub'),
          p = s.querySelector('.cw-root-item-path'), br = s.querySelector('.cw-root-item-branch'), c = i.querySelector('.cw-root-item-check'), r = x => x.getBoundingClientRect(), R = x => Math.round(x);
        return { name: n.textContent, path: p.textContent, branch: br.textContent, dot: getComputedStyle(br, '::before').content, cut: [getComputedStyle(n).textOverflow, getComputedStyle(s).textOverflow, getComputedStyle(p).textOverflow, getComputedStyle(br).textOverflow],
          lines: R(r(s).top) >= R(r(n).bottom) && R(r(n).left) === R(r(s).left), full: R(r(n).width) === R(r(t).width) && R(r(s).width) === R(r(t).width) && R(r(t).right) <= R(r(c).left), room: R(r(n).width),
          oneLine: R(r(p).top) === R(r(br).top) && R(r(br).left) >= R(r(p).right), faint: getComputedStyle(p).color === getComputedStyle(br).color && getComputedStyle(p).fontSize === getComputedStyle(br).fontSize,
          over: [n.scrollWidth > n.clientWidth, s.scrollWidth > s.clientWidth], at: [R(n.scrollLeft), R(s.scrollLeft)], end: [n.scrollWidth - n.clientWidth, s.scrollWidth - s.clientWidth], bar: [n.offsetHeight - n.clientHeight, s.offsetHeight - s.clientHeight],
          height: R(r(i).height), menu: m.scrollWidth <= m.clientWidth, inside: R(r(i).right) <= R(r(m).right), check: c.querySelector('svg')?.getClientRects().length > 0 && R(r(c).right) <= R(r(i).right), focus: document.activeElement === i,
          ends: R(r(br).right) <= R(r(s).right) + 1, x: R(r(n).left + r(n).width / 2), y: R(r(n).top + 6), subY: R(r(s).top + 6) }; })()`);
      const menuRow0 = await row();
      assert.deepEqual([menuRow0.name, menuRow0.path, menuRow0.branch, menuRow0.cut], [LONG, 'C:/Users/you/Projects/school/2026/' + LONG, LONG_BRANCH, ['clip', 'clip', 'clip', 'clip']], 'the menu shows the whole name, path and branch, no ellipsis: ' + JSON.stringify(menuRow0));
      assert.ok(menuRow0.lines && menuRow0.full && menuRow0.room >= 200, 'the name has its own line across the row (up to the check); the path and branch are the line under it: ' + JSON.stringify(menuRow0));
      assert.ok(menuRow0.oneLine && menuRow0.faint && /\u00b7/.test(menuRow0.dot), 'the path, then " · branch", on one line in the same faint style: ' + JSON.stringify(menuRow0));
      assert.deepEqual([menuRow0.over, menuRow0.at, menuRow0.bar], [[true, true], [0, 0], [5, 5]], 'each line scrolls by itself with a thin bar: ' + JSON.stringify(menuRow0));
      assert.ok(menuRow0.height >= 44 && menuRow0.menu && menuRow0.inside && menuRow0.check && menuRow0.focus, 'the row keeps 44 px; the menu does not scroll sideways; the check stays at the right: ' + JSON.stringify(menuRow0));
      await shot('repo-long-menu-night');
      // The wheel moves the line under the pointer only; the arrow keys move both, to their ends.
      await mouse('mouseMoved', menuRow0.x, menuRow0.y);
      await wheel(menuRow0.x, menuRow0.y, 120);
      await waitFor(`document.querySelector('${panel} .cw-root-item-name').scrollLeft > 0`);
      assert.equal((await row()).at[1], 0, 'the wheel over the name leaves the path where it was');
      await mouse('mouseMoved', menuRow0.x, menuRow0.subY);
      await wheel(menuRow0.x, menuRow0.subY, 120);
      await waitFor(`document.querySelector('${panel} .cw-root-item-sub').scrollLeft > 0`);
      for (let i = 0; i < 30; i++) await key('ArrowRight', 'ArrowRight', 39);
      const menuEnd = await row();
      assert.ok(menuEnd.at[0] >= menuEnd.end[0] - 1 && menuEnd.at[1] >= menuEnd.end[1] - 1 && menuEnd.ends && menuEnd.focus, 'the ends of the name and of the branch can be reached with the keyboard, the focus on the row: ' + JSON.stringify(menuEnd));
      await key('ArrowLeft', 'ArrowLeft', 37);
      assert.ok((await row()).at[1] < menuEnd.at[1], 'ArrowLeft goes back');
      await key('Escape', 'Escape', 27);
      await waitFor(`document.querySelector('${panel} .cw-root-menu').hidden`);
      await closePane();
    } finally { demoState.workspaceLongRoot = false; }

    // -- the repository's changes (2.4.0 Workspace card, workspace_repo_actions): Commit and Discard all ----------------
    // Off (the route answers 404), Changes keeps this chat's own changes; on, it lists the repository's uncommitted files.
    await openChat('s1');
    await offered();
    await click(button);
    await waitFor(`!!document.querySelector('${pane} .cw-row[data-group="folder"]')`);
    await pickMode('changes');
    await waitFor(`!!document.querySelector('${pane} .cw-changes .cw-chg, ${pane} .cw-changes .cw-message:not(:empty)') && !/Loading/.test(document.querySelector('${pane} .cw-changes').textContent)`);
    assert.equal(await js(`document.querySelectorAll('${pane} .cw-repo').length`), 0, 'with repository actions off, Changes is this chat\'s own');
    await click(`${panel} .cw-root-btn`);
    await waitFor(`!document.querySelector('${panel} .cw-root-menu').hidden`);
    assert.equal(await js(`document.querySelectorAll('${panel} .cw-root-open').length`), 0, 'with repository actions off, no Open a folder');
    await click(`${panel} .cw-root-btn`);
    await closePane();
    demoState.workspaceRepo = true; demoState.workspaceRepoFiles = null; demoState.workspaceRepoCommits = [];
    await click(button);
    await waitFor(`!!document.querySelector('${pane} .cw-row[data-group="folder"]')`);
    await pickMode('changes');
    // On a miss, say what Changes showed instead (the full run reaches here after other checks have used the window).
    await waitFor(`document.querySelectorAll('${pane} .cw-repo-file').length === 3`).catch(async error => {
      const seen = await js(`(() => { const p = document.querySelector(${q(pane)}); return JSON.stringify({ mode: p?.dataset.mode, root: document.querySelector('${panel} .cw-root-name')?.textContent,
        changes: p?.querySelector('.cw-changes')?.textContent.slice(0, 200), width: innerWidth }); })()`);
      throw new Error(`${error.message} (Changes showed ${seen})`);
    });
    assert.deepEqual(await js(`[...document.querySelectorAll('${pane} .cw-row[data-path="src/App.jsx"] .cw-status')].map(n => [n.textContent, n.title])`), [['M', 'Changed since the last commit']], 'the tree marks a file the repository has changed');
    const repoView = await js(`(() => { const v = document.querySelector('${pane} .cw-changes');
      return { head: v.querySelector('.cw-repo-head').textContent, rows: [...v.querySelectorAll('.cw-repo-file')].map(r => [r.querySelector('.cw-repo-tile').textContent, r.querySelector('.cw-repo-name').textContent, r.querySelector('.cw-repo-dir')?.textContent || '', r.querySelector('.cw-repo-lines').textContent]),
        where: v.querySelector('.cw-repo-where').textContent, commitOff: v.querySelector('.cw-repo-commit').disabled, rowHeight: Math.round(v.querySelector('.cw-repo-file').getBoundingClientRect().height) }; })()`);
    assert.deepEqual(repoView, { head: 'Not committed yet3 files · +57 −6Discard all', rows: [['M', 'App.jsx', 'src', '+6 −4'], ['M', 'tokens.css', 'src', '+3 −2'], ['A', 'Ring.jsx', 'src / components', '+48 −0']],
      where: 'capstone · feature/enrollments', commitOff: true, rowHeight: 44 }, 'the repository\'s uncommitted files, as drawn; Commit waits for a message');
    await shot('repo-changes-night');
    // Picking a file opens it in Code, editable, with its uncommitted changes shown and Discard beside Hide changes.
    await click(`${pane} .cw-repo-file[data-path="src/App.jsx"]`);
    await waitFor(`document.querySelector(${q(pane)})?.dataset.mode === 'code' && !!document.querySelector('${pane} .cm-editor') && document.querySelector('${pane} .cw-show-changes')?.textContent === 'Hide changes'`);
    await waitFor(`!!document.querySelector('${pane} .cm-editor .cw-line-del') && !!document.querySelector('${pane} .cm-editor .cw-line-add')`);
    assert.deepEqual(await js(`(() => { const p = document.querySelector(${q(pane)}); return [p.querySelector('.cm-content').getAttribute('contenteditable'), !p.querySelector('.cw-discard-file').hidden,
      [...p.querySelectorAll('.cw-status-bar:not([hidden]) > span')].filter(n => n.getClientRects().length).map(n => n.textContent).slice(0, 2)]; })()`),
      ['true', true, ['src / App.jsx', 'Saved']], 'editable, its changes shown, Discard beside Hide changes, the foot line says Saved');
    await shot('repo-code-diff-night');
    // Type: the tab gets its gold dot and the foot says Unsaved; Ctrl+S saves with the blob it read.
    await js(`(() => { const content = document.querySelector('${pane} .cm-content'); content.focus(); document.execCommand('insertText', false, '// saved from Kairos\\n'); return true; })()`);
    await waitFor(`!!document.querySelector('${pane} .cw-tab.on .cw-tab-dot') && /Unsaved · Ctrl\\+S/.test(document.querySelector('${pane} .cw-foot-saved')?.textContent || '')`);
    await shot('repo-code-unsaved-night');
    await js(`document.querySelector('${pane} .cm-content').dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await waitFor(`!document.querySelector('${pane} .cw-tab.on .cw-tab-dot') && document.querySelector('${pane} .cw-foot-saved')?.textContent === 'Saved'`);
    assert.deepEqual(demoState.workspaceSaves, [{ path: 'src/App.jsx', base: 'b1' }], 'Ctrl+S saved once, with the blob it read');
    // A stale read is refused (the file changed on disk): the edit stays unsaved.
    demoState.workspaceBase['src/App.jsx'] = 'b9';
    await js(`(() => { document.querySelector('${pane} .cm-content').focus(); document.execCommand('insertText', false, 'x'); return true; })()`);
    await js(`document.querySelector('${pane} .cm-content').dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await delay(500);
    assert.ok(await js(`!!document.querySelector('${pane} .cw-tab.on .cw-tab-dot')`), 'a refused save leaves the tab unsaved');
    // Discard asks first; confirmed, the file goes back and leaves the repository's list.
    await click(`${pane} .cw-discard-file`);
    await waitFor(`document.querySelector('${panel} .cw-repo-ask h3')?.textContent === 'Discard changes to App.jsx?'`);
    await click(`${panel} .cw-repo-confirm`);
    await waitFor(`!document.querySelector('${panel} .cw-repo-ask') && !document.querySelector('${pane} .cw-tab.on .cw-tab-dot') && document.querySelector('${pane} .cw-show-changes').hidden`);
    assert.ok(!demoState.workspaceRepoFiles.some(f => f.path === 'src/App.jsx'), 'the file left the uncommitted list');
    demoState.workspaceRepoFiles = null; demoState.workspaceSaved = {}; demoState.workspaceBase = {}; demoState.workspaceSaves = [];
    await pickMode('changes');
    await waitFor(`document.querySelectorAll('${pane} .cw-repo-file').length === 3`);
    // Discard all asks first; Cancel keeps everything.
    await click(`${pane} .cw-repo-discard-all`);
    await waitFor(`!!document.querySelector('${panel} .cw-repo-ask')`);
    assert.deepEqual(await js(`(() => { const c = document.querySelector('${panel} .cw-repo-ask'); return [c.querySelector('h3').textContent, c.querySelector('p').textContent, [...c.querySelectorAll('button')].map(b => b.textContent), document.activeElement.textContent]; })()`),
      ['Discard all changes?', '3 files go back to the last commit. This cannot be undone.', ['Cancel', 'Discard all'], 'Cancel'], 'Discard all asks first, with Cancel focused');
    await shot('repo-discard-ask-night');
    await js(`document.querySelector('${panel} .cw-repo-ask').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await waitFor(`!document.querySelector('${panel} .cw-repo-ask') && document.querySelectorAll('${pane} .cw-repo-file').length === 3`);
    // Commit: a message turns it on; it commits every listed file and the list empties.
    await js(`(() => { const m = document.querySelector('${pane} .cw-repo-message'); m.focus(); m.value = 'Raise the hero title 18 px'; m.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    assert.equal(await js(`document.querySelector('${pane} .cw-repo-commit').disabled`), false, 'a message turns Commit on');
    await click(`${pane} .cw-repo-commit`);
    await waitFor(`/No changes since the last commit\./.test(document.querySelector('${pane} .cw-changes').textContent)`);
    assert.deepEqual(demoState.workspaceRepoCommits, ['Raise the hero title 18 px'], 'Commit sent the message once');
    // The "no changes" board: the line in the middle and the foot, no commit line.
    assert.deepEqual(await js(`[!!document.querySelector('${pane} .cw-repo-commitbar'), !!document.querySelector('${pane} .cw-repo-status')]`), [false, true], 'with nothing to commit, no commit line; the foot stays');
    await shot('repo-changes-none-night');
    // Discard all, confirmed: the files go back.
    demoState.workspaceRepoFiles = null;
    await pickMode('code'); await pickMode('changes');
    await waitFor(`document.querySelectorAll('${pane} .cw-repo-file').length === 3`);
    await click(`${pane} .cw-repo-discard-all`);
    await waitFor(`!!document.querySelector('${panel} .cw-repo-confirm')`);
    await click(`${panel} .cw-repo-confirm`);
    await waitFor(`!document.querySelector('${panel} .cw-repo-ask') && /No changes since the last commit\./.test(document.querySelector('${pane} .cw-changes').textContent)`);
    // The repository button: folder, name and branch, no arrow; its menu lists the repositories, then Open a folder.
    assert.deepEqual(await js(`(() => { const b = document.querySelector('${panel} .cw-root-btn'); return [b.querySelector('.cw-root-name').textContent, b.querySelector('.cw-root-branch').textContent, !!b.querySelector('.cw-root-chev'), b.closest('.cw-root-pick').hidden]; })()`),
      ['capstone', 'feature/enrollments', false, false], 'one folder still shows its button, with the branch and no arrow');
    await click(`${panel} .cw-root-btn`);
    await waitFor(`!document.querySelector('${panel} .cw-root-menu').hidden`);
    assert.deepEqual(await js(`(() => { const m = document.querySelector('${panel} .cw-root-menu');
      return [m.querySelector('.cw-root-heading').textContent, [...m.querySelectorAll('.cw-root-item')].map(r => [r.querySelector('.cw-root-item-name').textContent, r.querySelector('.cw-root-item-path').textContent, r.querySelector('.cw-root-item-branch')?.textContent || '', r.getAttribute('aria-checked'), !!r.querySelector('.cw-root-item-check svg')]),
        m.querySelector('.cw-root-open')?.textContent || '', document.activeElement.classList.contains('cw-root-item')]; })()`),
      ['Repositories', [['capstone', 'C:/Users/you/capstone', 'feature/enrollments', 'true', true]], 'Open a folder', true], 'the repository menu as drawn, the current one checked and focused');
    await shot('repo-menu-night');
    // Open a folder (no desktop folder picker here): the path, typed; it joins the list and the card switches to it.
    await click(`${panel} .cw-root-open`);
    await waitFor(`document.activeElement?.classList.contains('cw-root-path')`);
    await js(`(() => { const f = document.activeElement; f.value = 'C:\\\\Users\\\\you\\\\Projects\\\\site'; f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
    await waitFor(`document.querySelector('${panel} .cw-root-name')?.textContent === 'site' && document.querySelector('${panel} .cw-root-menu').hidden`);
    assert.equal(demoState.workspaceOpened, 'C:\\Users\\you\\Projects\\site', 'the typed folder was opened');
    await click(`${panel} .cw-root-btn`);
    await waitFor(`document.querySelectorAll('${panel} .cw-root-item').length === 2`);
    assert.equal(await js(`document.querySelector('${panel} .cw-root-item[aria-checked="true"] .cw-root-item-name').textContent`), 'site', 'the opened folder is the current one');
    await js(`document.querySelector('${panel} .cw-root-item[aria-checked="true"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    demoState.workspaceOpened = null;
    await closePane();
    demoState.workspaceRepo = false; demoState.workspaceRepoFiles = null;

    // -- The Code view's notices (2.4.0, Chat §2) ----------------------------------------------------------------------------
    // Text beside colour: every tint has its + or − (the Code view, Changes) and the foot line says it in words. A binary
    // file is named, with its size, in the text's place and the foot line. A file too large to read whole: as before
    // while workspace_line_ranges is off; on, it reads 2,000 lines at a time, read only, with its line numbers, "Cut off
    // here" while it goes on, and Earlier lines / Next lines in the foot line.
    demoState.workspaceLargeFiles = true;
    try {
      await click(button);
      await waitFor(`document.querySelectorAll('${pane} .cm-line.cw-line-add').length === 5`);
      await waitFor(`document.querySelectorAll('${pane} .cw-sign.is-add').length === 5`);
      // The Working on files boards: the sign in its own column between the numbers and the text, level with its line,
      // the row's tint across the gutters, and the text not moved by it.
      const beside = await js(`(() => { const p = document.querySelector(${q(pane)}), r = n => n.getBoundingClientRect(), mid = n => Math.round(r(n).top + r(n).height / 2);
        const adds = [...p.querySelectorAll('.cm-line.cw-line-add')], dels = [...p.querySelectorAll('.cw-line-del')];
        const addSigns = [...p.querySelectorAll('.cw-sign.is-add')], delSigns = [...p.querySelectorAll('.cw-sign.is-del')];
        const plain = p.querySelector('.cm-line:not(.cw-line-add)'), numbers = p.querySelector('.cm-lineNumbers'), column = p.querySelector('.cw-sign-gutter'), content = p.querySelector('.cm-content');
        return { add: addSigns.map(n => n.textContent), del: delSigns.map(n => n.textContent), dels: dels.length,
          level: addSigns.every((n, k) => Math.abs(mid(n) - mid(adds[k])) <= 1) && delSigns.every((n, k) => Math.abs(mid(n) - mid(dels[k])) <= 1),
          order: r(numbers).right <= r(column).left + 1 && r(column).right <= r(content).left + 1, width: Math.round(r(column).width),
          text: Math.round(r(adds[0]).left) === Math.round(r(plain).left) && Math.round(r(dels[0]).left) === Math.round(r(plain).left),
          tint: [p.querySelectorAll('.cm-gutterElement.cw-gut-add').length >= 5, p.querySelectorAll('.cm-gutterElement.cw-gut-del').length >= dels.length],
          before: getComputedStyle(adds[0], '::before').content, foot: p.querySelector('.cw-body .cw-status-bar').textContent }; })()`);
      assert.deepEqual([beside.add, beside.del.length, beside.del.every(t => t === '−'), beside.level, beside.order, beside.width, beside.text, beside.tint, beside.before],
        [['+', '+', '+', '+', '+'], beside.dels, true, true, true, 14, true, [true, true], 'none'],
        `the Code view's tints carry + and − in a 14 px column after the line numbers, level with their lines, tinted, the text unmoved: ${JSON.stringify(beside)}`);
      assert.ok(beside.dels > 0, 'the file has a removed line to mark');
      await bothThemes('notice-signs');
      assert.ok(/\+ added in this chat · \u2212 removed/.test(beside.foot), `and the foot line says what they mean: ${beside.foot}`);
      await pickMode('changes');
      await waitFor(`!!document.querySelector('${pane} .cw-chg[open] .cw-diff-line.is-add')`);
      const diff = await js(`(() => { const d = document.querySelector('${pane} .cw-chg[open]'), signs = kind => [...d.querySelectorAll('.cw-diff-line.is-' + kind + ' .cw-diff-sign')].map(n => [n.textContent, n.getAttribute('aria-label')]);
        return { add: signs('add'), del: signs('del'), plain: [...d.querySelectorAll('.cw-diff-line:not(.is-add):not(.is-del) .cw-diff-sign')].every(n => n.textContent.trim() === '' && n.getAttribute('aria-hidden') === 'true') }; })()`);
      assert.ok(diff.add.length === 5 && diff.add.every(([t, l]) => t === '+' && l === 'Added'), `Changes: an added line says + and Added: ${JSON.stringify(diff.add)}`);
      assert.ok(diff.del.length === 1 && diff.del.every(([t, l]) => t === '\u2212' && l === 'Removed'), `a removed line says \u2212 and Removed: ${JSON.stringify(diff.del)}`);
      assert.ok(diff.plain, 'an unchanged line has no sign');
      await pickMode('code');
      const openRow = async file => {
        await waitFor(`!!document.querySelector('${pane} .cw-row[data-group="folder"][data-path=${q(file.split('/')[0])}]')`);
        if (!(await js(`!!document.querySelector('${pane} .cw-row[data-group="folder"][data-path=${q(file)}]')`))) await click(`${pane} .cw-row[data-group="folder"][data-path=${q(file.split('/')[0])}]`);
        await waitFor(`!!document.querySelector('${pane} .cw-row[data-group="folder"][data-path=${q(file)}]')`);
        await click(`${pane} .cw-row[data-group="folder"][data-path=${q(file)}]`);
      };
      const shown = () => js(`(() => { const p = document.querySelector(${q(pane)}), m = p.querySelector('.cw-message');
        return { message: m && !m.hidden ? m.textContent : null, code: !p.querySelector('.cw-cm').hidden, foot: p.querySelector('.cw-body .cw-status-bar').textContent,
          links: [...p.querySelectorAll('.cw-body .cw-status-bar .cw-link')].map(n => n.textContent),
          numbers: [...p.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].filter(n => n.style.visibility !== 'hidden').map(n => n.textContent).filter(t => /^\\d+$/.test(t)).slice(0, 2),
          first: p.querySelector('.cm-content .cm-line')?.textContent || '', readOnly: p.querySelector('.cm-content')?.getAttribute('aria-readonly') }; })()`);
      await openRow('assets/logo.bin');
      await waitFor(`/binary file/.test(document.querySelector('${pane} .cw-message')?.textContent || '')`);
      const binary = await shown();
      assert.deepEqual([binary.message, binary.code, binary.foot], ['logo.bin is a binary file, so it isn\'t shown here.', false, 'Binary file47.1 KB'],
        `a binary file is named in the text's place and in the foot line, the size only there (Chats spec, Undrawn Workspace states): ${JSON.stringify(binary)}`);
      await bothThemes('notice-binary');
      await openRow('logs/build.log');
      await waitFor(`/too large/.test(document.querySelector('${pane} .cw-message')?.textContent || '')`);
      assert.equal((await shown()).message, 'build.log is too large to show here (3.0 MB).', 'workspace_line_ranges off: the file is named as too large, as before');
      await click(`${panel} .sp-close`); await gone();
      demoState.workspaceLineRanges = true;
      await click(button);
      await waitFor(`!!document.querySelector('${pane} .cm-editor .cm-line')`);
      await openRow('logs/build.log');
      await waitFor(`/Lines 1/.test(document.querySelector('${pane} .cw-body .cw-status-bar')?.textContent || '') && [...document.querySelectorAll('${pane} .cm-lineNumbers .cm-gutterElement')].some(n => n.textContent === '2')`);
      const first = await shown();
      assert.deepEqual([first.code, first.first, first.numbers, first.readOnly], [true, '[build] step 1: ok', ['1', '2'], 'true'], `the first 2,000 lines, read only: ${JSON.stringify(first)}`);
      assert.ok(/^Read only \u00b7 Lines 1\u20132,000 of 4,501Next linesText \u00b7 UTF-8 \u00b7 3\.0 MB$/.test(first.foot), `the foot line: Read only, the lines of how many, Next lines, the file: ${first.foot}`);
      assert.deepEqual(first.links, ['Next lines'], 'only Next lines at the start');
      // Where the range stops: one faint centred line saying which lines follow, with Next lines; it reads them.
      // CodeMirror draws only what is in view: scroll to the end of the range, as a person reading on would.
      await js(`(() => { const sc = document.querySelector('${pane} .cm-scroller'); sc.scrollTop = sc.scrollHeight; return true; })()`);
      await waitFor(`(() => { const sc = document.querySelector('${pane} .cm-scroller'); sc.scrollTop = sc.scrollHeight; return !!document.querySelector('${pane} .cm-content .cw-range-more'); })()`);
      const follow = await js(`(() => { const n = document.querySelector('${pane} .cm-content .cw-range-more'), r = n && n.getBoundingClientRect(), c = document.querySelector('${pane} .cm-content').getBoundingClientRect();
        return n ? { text: n.textContent, last: n === [...document.querySelectorAll('${pane} .cm-content > *')].pop(), centred: Math.abs((r.left + r.right) / 2 - (c.left + c.right) / 2) < 30 } : null; })()`);
      assert.deepEqual(follow, { text: 'Lines 2,001\u20134,501 followNext lines', last: true, centred: true }, `the text ends with the lines that follow: ${JSON.stringify(follow)}`);
      await js(`document.querySelector('${pane} .cm-content .cw-range-more .cw-link').click(), true`);
      await waitFor(`/Lines 2,001/.test(document.querySelector('${pane} .cw-body .cw-status-bar')?.textContent || '') && [...document.querySelectorAll('${pane} .cm-lineNumbers .cm-gutterElement')].some(n => n.textContent === '2002')`);
      const second = await shown();
      assert.deepEqual([second.first, second.numbers, second.links], ['[build] step 2001: ok', ['2001', '2002'], ['Earlier lines', 'Next lines']], `the next 2,000, numbered as in the file: ${JSON.stringify(second)}`);
      await js(`[...document.querySelectorAll('${pane} .cw-body .cw-status-bar .cw-link')].find(n => n.textContent === 'Next lines').click(), true`);
      await waitFor(`/Lines 4,001/.test(document.querySelector('${pane} .cw-body .cw-status-bar')?.textContent || '')`);
      const last = await shown();
      assert.ok(/Lines 4,001\u20134,501 of 4,501/.test(last.foot), `the last lines, with the total: ${last.foot}`);
      assert.deepEqual(last.links, ['Earlier lines'], 'only Earlier lines at the end');
      assert.equal(await js(`!!document.querySelector('${pane} .cw-range-more')`), false, 'nothing follows the last lines');
      await js(`[...document.querySelectorAll('${pane} .cw-body .cw-status-bar .cw-link')].find(n => n.textContent === 'Earlier lines').click(), true`);
      await waitFor(`/Lines 2,001/.test(document.querySelector('${pane} .cw-body .cw-status-bar')?.textContent || '')`);
      assert.deepEqual(await sideways(), [], 'a range: no sideways scroll');
      await bothThemes('notice-range');
      // A line too long to show whole ends in a faint "… cut off"; the foot line names it while the cursor is on it.
      await openRow('assets/bundle.min.js');
      await waitFor(`!!document.querySelector('${pane} .cm-content .cw-cut')`);
      const cut = await js(`(() => { const p = document.querySelector(${q(pane)}), n = p.querySelector('.cm-content .cw-cut');
        return { text: n.textContent, inLine: !!n.closest('.cm-line'), faint: getComputedStyle(n).color !== getComputedStyle(n.closest('.cm-line')).color, follow: !!p.querySelector('.cw-range-more'),
          foot: p.querySelector('.cw-body .cw-status-bar').textContent, links: [...p.querySelectorAll('.cw-body .cw-status-bar .cw-link')].map(b => b.textContent) }; })()`);
      assert.deepEqual([cut.text, cut.inLine, cut.faint, cut.follow, cut.links], ['\u2026 cut off', true, true, false, []], `a cut-off line, the rest of it not offered as more lines: ${JSON.stringify(cut)}`);
      assert.ok(/^Read only \u00b7 Line 1 of 1Line 1 is too long to show whole/.test(cut.foot), `the cursor is on the cut-off line, so the foot line says so: ${cut.foot}`);
      await bothThemes('notice-cut');
      await click(`${panel} .sp-close`); await gone();
    } finally { demoState.workspaceLargeFiles = false; demoState.workspaceLineRanges = false; }

    // -- as shipped: every part on at once -----------------------------------------------------------------------------------
    await parts(true);
    for (const width of [1440, 1100]) {
      win.setContentSize(width, 900); await delay(400);
      for (const [theme, look] of [['default', 'parchment'], ['night', 'night']]) {
        const label = `as shipped, ${look} ${width}px`, narrow = width <= 1100;
        await setTheme(theme); await openChat('s1'); await openPane(narrow);
        await waitFor(`!!document.querySelector('${pane} .cm-content[contenteditable="true"]') && !!document.querySelector('${pane} .cw-row[data-path="src/App.jsx"] .cw-status')`, 8000);
        // The tree marks what this chat changed and what is not committed yet, each where it is.
        assert.deepEqual(await js(`Object.fromEntries([...document.querySelectorAll('${pane} .cw-row .cw-status')].map(n => [n.closest('.cw-row').dataset.path, n.textContent]))`),
          { 'db/schema.sql': 'M', 'db/seed.sql': 'A', 'docs/SQL-02 write-up.md': 'M', 'site/index.html': 'A', 'site/style.css': 'A', 'src/App.jsx': 'M', 'src/CoursePage.jsx': 'M' }, `${label}: the marks`);
        assert.equal(await js(`document.querySelector('${pane} .cm-content').getAttribute('aria-readonly')`), null, `${label}: the file can be edited`);
        // Nothing in the header or over the text lies on something else, and nothing sticks out.
        const over = () => js(`(() => { const out = []; for (const sel of ['${panel} .sp-actions', '${pane} .cw-filebar']) { const kids = [...(document.querySelector(sel)?.children || [])].filter(n => n.getClientRects().length && n.getBoundingClientRect().width > 0).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
          kids.forEach((n, i) => { const next = kids[i + 1]; if (next && n.getBoundingClientRect().right > next.getBoundingClientRect().left + 1) out.push(n.className + ' over ' + next.className); }); } return out; })()`);
        assert.deepEqual(await over(), [], `${label}: nothing overlaps in Code`); assert.deepEqual(await sideways(), [], `${label}: no sideways scroll in Code`);
        await shot(`shipped-code-${look}-${width}`);
        await pickMode('changes'); await waitFor(`document.querySelectorAll('${pane} .cw-repo-file').length === 3`, 6000);
        assert.deepEqual(await over(), [], `${label}: nothing overlaps in Changes`); assert.deepEqual(await sideways(), [], `${label}: no sideways scroll in Changes`);
        assert.deepEqual(await js(`(b => [b.querySelector('.cw-count').textContent, b.getAttribute('aria-label')])([...document.querySelectorAll('${panel} .cw-modes [data-id="changes"]')].find(n => n.getClientRects().length))`), ['3', 'Changes, 3 files'], `${label}: the number drawn is the number read out`);
        await shot(`shipped-changes-${look}-${width}`);
        await pickMode('website'); await delay(700); assert.deepEqual(await sideways(), [], `${label}: no sideways scroll in Website`); await shot(`shipped-website-${look}-${width}`);
        await closePane();
      }
    }
    win.setContentSize(1440, 900); await setTheme('night'); await parts(false);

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
        // All five on the screen at once, each named though its word is not drawn.
        const bar = await js(`[...document.querySelectorAll('${pane} .cw-modebar .cw-modes button')].map(n => { const r = n.getBoundingClientRect(); return { name: n.getAttribute('aria-label') || n.title, whole: r.left >= 0 && r.right <= innerWidth, icon: !!n.querySelector('svg')?.getClientRects().length, big: r.height >= 43.5 && r.width >= 43.5, level: (i => Math.abs((i.top + i.bottom) / 2 - (r.top + r.bottom) / 2) <= 1)(n.querySelector('svg').getBoundingClientRect()) }; })`);
        assert.deepEqual(bar.map(b => b.name), ['Code', 'Changes, 6 files', 'Document', 'Terminal', 'Website'], `${label}: the five views, named`);
        assert.ok(bar.every(b => b.whole && b.icon && b.big && b.level), `${label}: every view is on the screen, with its icon in its middle, 44 px: ${JSON.stringify(bar)}`);
        assert.equal(await js(`document.querySelector('${pane} .cw-split').getClientRects().length`), 0, `${label}: no split handle on a phone (the tree is a sheet over the code)`);
        if (width === 320) await shot(`phone-code-320-${look}`);
        assert.deepEqual(await sideways(), [], `${label}: no sideways scroll`);
        assert.equal(await js("[...document.querySelectorAll('.side-panel.is-sheet, .chat-family-sheet, [role=dialog]')].filter(n => !n.hidden && n.getClientRects().length).length"), 1, `${label}: one sheet at a time`);
        // Tab and Shift+Tab go round inside the sheet.
        for (let i = 0; i < 40; i++) await key('Tab', 'Tab', 9);
        const where = () => js(`(() => { const a = document.activeElement, d = n => n ? (n.tagName + '.' + String(n.className).split(' ').slice(0, 2).join('.') + (n.getAttribute('aria-label') ? '[' + n.getAttribute('aria-label') + ']' : '')) : 'none';
          const stops = [...document.querySelector(${q(panel)}).querySelectorAll('button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(n => n.getClientRects().length);
          return 'focus on ' + d(a) + ' in ' + d(a?.parentElement) + '; last stops ' + stops.slice(-3).map(d).join(', '); })()`);
        assert.ok(await js(`document.querySelector(${q(panel)}).contains(document.activeElement)`), `${label}: Tab stays in the sheet (${await where()})`);
        for (let i = 0; i < 40; i++) await key('Tab', 'Tab', 9, 8);
        assert.ok(await js(`document.querySelector(${q(panel)}).contains(document.activeElement)`), `${label}: Shift+Tab stays in the sheet`);
        if (width === 390) await shot(`phone-code-${look}`);
        // Document on a phone: the list is behind the strip's button (as the Files tree is in Code); a row opens and shuts it.
        await pickMode('document');
        await waitFor(`!!document.querySelector('${pane} .cw-doc-page h1')`);
        const docToggle = `${pane} .cw-doc > .cw-filebar .cw-files-toggle`;
        assert.deepEqual([(await docList()).shown, await js(`document.querySelector(${q(docToggle)}).getClientRects().length > 0`), await js(`document.querySelector(${q(docToggle)}).getAttribute('aria-label')`), await js(`document.querySelector(${q(docToggle)}).getAttribute('aria-expanded')`),
          await js(`document.querySelector('${pane} .cw-split[data-split="docs"]').getClientRects().length`)], [false, true, 'Documents', 'false', 0], `${label}: the Documents list is behind its button, with no handle`);
        await click(docToggle);
        await waitFor(`document.querySelector('${pane} .cw-doc-list').getClientRects().length > 0`);
        const cover = await js(`(() => { const l = document.querySelector('${pane} .cw-doc-list').getBoundingClientRect(), b = document.querySelector('${pane} .cw-doc-body').getBoundingClientRect(), row = document.querySelector('${pane} .cw-doc-row');
          return [Math.round(l.width) === Math.round(b.width), Math.round(row.getBoundingClientRect().height) >= 44, document.activeElement === row, document.querySelector(${q(docToggle)}).getAttribute('aria-expanded')]; })()`);
        assert.deepEqual(cover, [true, true, true, 'true'], `${label}: the list opens over the page with 44 px rows and takes the focus: ${cover}`);
        assert.deepEqual(await sideways(), [], `${label}: no sideways scroll with the Documents list open`);
        if (width === 390) await shot(`phone-document-list-${look}`);
        await click(`${pane} .cw-doc-row`);
        await waitFor(`document.querySelector('${pane} .cw-doc-list').getClientRects().length === 0 && !!document.querySelector('${pane} .cw-doc-page h1')`);
        assert.equal(await js(`document.querySelector(${q(docToggle)}).getAttribute('aria-expanded')`), 'false', `${label}: picking a document shuts the list`);
        await pickMode('code');
        assert.equal(await js(`document.querySelector('${pane} .cw-editor > .cw-filebar .cw-files-toggle').getAttribute('aria-label')`), 'Files', `${label}: back in Code the button is Files again`);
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
    await parts(true).catch(() => {});
    demoState.workspaceEmpty = false;
    await js("delete window.__kairosOnHost, true").catch(() => {});
    await js("window.__pjFetch && (window.fetch = window.__pjFetch), true").catch(() => {});
    demoState.projectFolder = null;
    await js(`document.documentElement.classList.remove('electron-shell'); document.querySelector('#chat-side-panel .sp-close')?.click(), true`).catch(() => {});
    await js("localStorage.setItem('kairos:chat-rail', 'closed'); localStorage.removeItem('kairos:chat-pane-width'); " + forgetSplit);
    await setTheme(startTheme);
    win.setContentSize(1440, 900);
  }
};
