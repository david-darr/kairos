// The Workspace card when the chat's folder is gone (host feature workspace_reconnect; static/js/chatWorkspaceReconnect.js).
// Run by chat-workspace-checks.cjs (`ui-smoke.cjs --chat-workspace-only`). The demo backend plays the folder:
// demoState.workspaceGone = true while missing. Both themes, at 1440 and 700 px wide. Pictures: reconnect-*.
// Then the card away from the Kairos computer (demoState.workspaceAway, the server's refusal): it says where the Workspace
// works, and offers nothing to press, whether the folder is there or gone. Pictures: away-*.
// Last a browser on another computer over Tailscale (demoState.workspaceFar, the repository refused): the files read, and
// nothing offers to save, make a file, commit or discard. Picture: far-changes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ js, win, waitFor, delay, navigate, demoState, root }) => {
  const folder = process.env.CHAT_WORKSPACE_SHOTS || path.join(root, 'data', 'ui-review', 'chat-workspace');
  fs.mkdirSync(folder, { recursive: true });
  const shot = async name => { await delay(350); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: '${mode}' }))`); await delay(250); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const card = '.chat-workspace-pane .cw-gone';
  const open = async () => {
    await navigate('chat', { sessionId: 's1' });
    await waitFor("document.querySelector('#chat-messages')?.dataset.sessionId === 's1' && document.querySelectorAll('#chat-messages .msg').length > 0");
    await js("import('/static/js/chatWorkspacePane.js').then(m => (m.closeChatWorkspace(), m.openChatWorkspace('s1'), true))");
    await waitFor(`!!document.querySelector('${card}')`, 8000);
  };
  const press = selector => js(`(() => { const n = document.querySelector('${selector}'); n.focus(); n.click(); return true; })()`);
  try {
    win.setContentSize(1440, 900); await delay(400);
    for (const [theme, look] of [['default', 'parchment'], ['night', 'night']]) {
      demoState.workspaceGone = true; demoState.workspaceReconnects = [];
      await setTheme(theme);
      await open();
      assert.match(await js(`document.querySelector('${card} .cw-gone-text').textContent`), /\u201ccapstone\u201d was moved, renamed or deleted/, `${look}: names the folder, never its path`);
      await shot(`reconnect-${look}`);
      await press(`${card} .cw-gone-check`);
      await waitFor(`!!document.querySelector('${card} .cw-gone-note')`, 6000);
      assert.equal(await js(`document.querySelector('${card} .cw-gone-note').textContent`), 'The folder is still missing. Choose another one.', `${look}: the server's own words`);
      await shot(`reconnect-missing-${look}`);
      // A browser (no folder picker): the path is typed.
      if (!await js('!!window.jarvis?.pickVaultFolder')) {
        await press(`${card} .cw-gone-pick`);
        await js(`(() => { const f = document.querySelector('${card} .cw-gone-path'); f.value = 'C:\\\\Projects\\\\capstone-new'; return true; })()`);
        await shot(`reconnect-web-${look}`);
        win.setContentSize(700, 800); await delay(500);
        assert.equal(await js(`(() => { const n = document.querySelector('${card}'); return n.scrollWidth <= n.clientWidth + 1; })()`), true, `${look}: fits a narrow window`);
        await shot(`reconnect-narrow-${look}`);
        await press(`${card} .cw-gone-go`);
        await waitFor(`!document.querySelector('${card}')`, 8000);
        assert.equal(demoState.workspaceReconnects.at(-1), 'C:\\Projects\\capstone-new');
        win.setContentSize(1440, 900); await delay(400);
      }
      await js("import('/static/js/chatWorkspacePane.js').then(m => (m.closeChatWorkspace(), true))");
    }
    for (const [theme, look] of [['default', 'parchment'], ['night', 'night']]) for (const gone of [false, true]) {
      demoState.workspaceGone = gone; demoState.workspaceAway = 'This can only be done on the computer Kairos runs on.';
      await setTheme(theme);
      await navigate('chat', { sessionId: 's1' });
      await waitFor("document.querySelector('#chat-messages')?.dataset.sessionId === 's1' && document.querySelectorAll('#chat-messages .msg').length > 0");
      await js("import('/static/js/chatWorkspacePane.js').then(m => (m.closeChatWorkspace(), m.openChatWorkspace('s1'), true))");
      const said = ".chat-workspace-pane .cw-body.is-gone .cw-message";
      await waitFor(`/works only at the Kairos computer/.test(document.querySelector('${said}')?.textContent || '')`, 8000);
      const offered = await js(`[...document.querySelectorAll('.chat-workspace-pane .cw-body button, .chat-workspace-pane .cw-body input')].filter(n => n.getClientRects().length).map(n => n.className)`);
      assert.deepEqual(offered, [], `${look}: nothing to press away from the Kairos computer (folder ${gone ? 'gone' : 'there'})`);
      if (!gone) await shot(`away-${look}`);
      delete demoState.workspaceAway;
      await js("import('/static/js/chatWorkspacePane.js').then(m => (m.closeChatWorkspace(), true))");
    }
    demoState.workspaceGone = false; demoState.workspaceFar = 'This can only be done on the computer Kairos runs on.';
    await navigate('chat', { sessionId: 's1' });
    await waitFor("document.querySelector('#chat-messages')?.dataset.sessionId === 's1' && document.querySelectorAll('#chat-messages .msg').length > 0");
    await js("import('/static/js/chatWorkspacePane.js').then(m => (m.closeChatWorkspace(), m.openChatWorkspace('s1'), true))");
    const changes = "[...document.querySelectorAll('#chat-side-panel .cw-modes [data-id=\"changes\"]')].find(n => n.getClientRects().length)";
    await waitFor(`!!${changes}`, 8000);
    await js(`${changes}.click(), true`); await delay(600);
    // The whole card, header and repository menu included.
    const acts = () => js("[...document.querySelectorAll('#chat-side-panel :is(.cw-new-file, .cw-repo-commit, .cw-repo-message, .cw-repo-discard-all, .cw-discard-file, .cw-root-open)')].filter(n => n.getClientRects().length).map(n => n.className)");
    assert.deepEqual(await acts(), [], 'over Tailscale nothing offers to change the folder');
    assert.equal(await js("!!document.querySelector('.chat-workspace-pane .cw-body.is-gone')"), false, 'and the card still shows its files');
    await shot('far-changes');
    const repo = "[...document.querySelectorAll('#chat-side-panel .cw-root-btn')].find(n => n.getClientRects().length)";
    assert.ok(await js(`!!${repo}`), 'the card still names its folder, in the repository button');
    await js(`${repo}.click(), true`);
    await waitFor(`${repo}.getAttribute('aria-expanded') === 'true'`); await delay(300);
    assert.deepEqual(await acts(), [], 'nor does the repository menu');
    await shot('far-menu');
    await js(`${repo}.click(), true`);
  } finally {
    delete demoState.workspaceFar;
    delete demoState.workspaceAway;
    delete demoState.workspaceGone; delete demoState.workspaceReconnects;
    win.setContentSize(1440, 900);
    await setTheme(startTheme);
  }
};
