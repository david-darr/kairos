// The Session Rail is always available, and nothing sits under the Windows window buttons (David, 2026-12-04).
// Run: node scripts/run-electron-test.cjs scripts/ui-smoke.cjs --window-controls-only
//
// The Windows app draws its close, maximize and minimize buttons over the page's top right corner. Checked at 1920x1080,
// 1440x900 and 1100x800, with the page marked as the Windows app: a new chat, a chat, a chat with the Session view, with
// the workspace, with Makes, with the header's Chat tools menu open, a plain chat, and Home keep that corner clear
// (window-controls-support.cjs). And the rail: its button shows in every one of those, also in a new chat with no
// session yet (where it opens when asked); in a chat, with nothing remembered, it is open from 1400 px; while another side surface has the place the button
// still switches to it. Bot chats and Kip assert the same corner in bots-chat-checks.cjs and bots-kip-checks.cjs.
// Pictures go to WINDOW_CONTROLS_SHOTS (default data/ui-review/window-controls).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { underWindowButtons } = require('./window-controls-support.cjs');

module.exports = async ({ js, win, waitFor, delay, navigate, root }) => {
  const q = JSON.stringify;
  const folder = process.env.WINDOW_CONTROLS_SHOTS || path.join(root, 'data', 'ui-review', 'window-controls');
  fs.mkdirSync(folder, { recursive: true });
  const shot = async name => { await delay(350); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw Error('Nothing at ' + ${q(selector)}); n.focus(); n.click(); return true; })()`);
  const railButton = '.chat-family-toggle', panel = '#chat-side-panel';
  const view = () => js(`(() => { const p = document.querySelector(${q(panel)}); return p && !p.hidden ? p.dataset.view : null; })()`);
  // The rail's button is drawn, has a size, and is the thing in front at its own centre.
  const buttonShows = () => js(`(() => { const b = document.querySelector(${q(railButton)}); if (!b || b.hidden) return 'no button';
    const r = b.getBoundingClientRect(); if (r.width < 20 || r.height < 20) return 'no size';
    if (r.right > innerWidth || r.left < 0 || r.top < 0) return 'outside the window';
    return true; })()`);
  const inFront = () => js(`(() => { const b = document.querySelector(${q(railButton)}), r = b.getBoundingClientRect(), top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!top && (top === b || b.contains(top)); })()`);
  const openChat = async id => {
    await navigate('chat', { sessionId: id });
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)} && document.querySelectorAll('#chat-messages .msg').length > 0`);
  };
  // A panel slides in (chat-side-enter, 20 px for .28s): read the corner once what is moving has landed.
  const settled = () => js("Promise.all(document.getAnimations().filter(a => a.effect?.getTiming?.().iterations !== Infinity).map(a => a.finished.catch(() => {}))).then(() => true)");
  const clear = async label => { await settled(); assert.deepEqual(await underWindowButtons(js), [], label + ': nothing under the window buttons'); };

  await js("localStorage.removeItem('kairos:chat-rail'); localStorage.removeItem('kairos:chat-pane-width'); document.documentElement.classList.add('electron-shell'), true");
  try {
    for (const [width, height] of [[1920, 1080], [1440, 900], [1100, 800]]) {
      win.setContentSize(width, height); await delay(600);
      const real = await js('innerWidth');
      const at = `${width}x${height}${real === width ? '' : ` (this screen gives ${real})`}`;
      const roomy = real >= 1400;

      // -- a new chat, before its first message: the button is there and the session opens -----------------------------
      await js("localStorage.removeItem('kairos:chat-rail')");
      await navigate('home'); await delay(200);
      await clear(`${at} Home`);
      await navigate('chat', {});
      await waitFor(`!!document.querySelector(${q(railButton)})`);
      await delay(500);
      assert.equal(await buttonShows(), true, `${at}: a new chat has the rail's button`);
      assert.equal(await view(), null, `${at}: the start screen keeps its own look until the rail is asked for`);
      await clear(`${at} a new chat`);
      await click(railButton);
      await waitFor(`document.querySelector(${q(panel)})?.dataset.view === 'session' && !document.querySelector(${q(panel)}).hidden`);
      assert.ok(await js(`(() => { const p = document.querySelector(${q(panel)}).getBoundingClientRect(), m = document.querySelector('#chat-main').getBoundingClientRect(); return innerWidth <= 1100 || p.left >= m.right - 1; })()`), `${at}: and it opens to the right of the chat`);
      assert.ok(await js(`!!document.querySelector('${panel} [data-rail-section="environment"]')`), `${at}: and it says where the chat will run`);
      await delay(400);
      await clear(`${at} a new chat with the Session view`);
      if (width === 1440) await shot('new-chat-session-1440');

      // -- a chat: open by default from 1400 px, never gone ---------------------------------------------------------
      // Start again with nothing remembered, so what shows is the app's own default at this width.
      await click(`${panel} .sp-close`);
      await waitFor(`document.querySelector(${q(panel)})?.hidden === true`);
      await js("localStorage.removeItem('kairos:chat-rail')");
      await navigate('home'); await delay(200);
      await openChat('s1');
      await delay(600);
      assert.equal(await buttonShows(), true, `${at}: a chat has the rail's button`);
      if (!roomy) {
        assert.equal(await view(), null, `${at}: on a window this narrow the rail waits behind its button`); await click(railButton); await waitFor(`document.querySelector(${q(panel)})?.dataset.view === 'session' && !document.querySelector(${q(panel)}).hidden`); }
      assert.equal(await view(), 'session', `${at}: the Session view is showing${roomy ? ' by itself' : ''}`);
      await clear(`${at} a chat with the Session view`);
      // The panel starts below the top bar's band (2026-12-09): 40 px and the 12 px gap.
      assert.equal(await js(`Math.round(document.querySelector(${q(panel)}).getBoundingClientRect().top)`), 52, `${at}: the Session panel starts below the top bar`);
      await shot(`chat-session-${width}`);
      await click(`${panel} .sp-close`);
      await waitFor(`document.querySelector(${q(panel)})?.hidden === true`);
      await delay(400);
      assert.equal(await buttonShows(), true, `${at}: closed, the rail is still one button away`);
      assert.equal(await inFront(), true, `${at}: and that button is in front, not under anything`);
      await clear(`${at} a chat with no panel`);
      await shot(`chat-${width}`);

      // -- the header's Chat tools menu, anchored at the top right ---------------------------------------------------
      if (await js("(() => { const b = document.querySelector('.chat-mobile-header [aria-label=\"Chat tools\"]'); return !!b && b.getClientRects().length > 0; })()")) {
        await click('.chat-mobile-header [aria-label="Chat tools"]');
        await waitFor("!!document.querySelector('.overflow-menu[aria-label=\"Chat tools\"]:not(.hidden)')");
        await delay(300);
        await clear(`${at} the Chat tools menu`);
        await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.querySelector('.overflow-menu[aria-label=\"Chat tools\"]')?.classList.add('hidden'), true");
      }

      // -- another surface has the place: the button is still there and switches to the session --------------------
      if (real > 1100) {
        await click('.chat-pane-icon[aria-label="Workspace"]');
        await waitFor(`document.querySelector(${q(panel)})?.dataset.view === 'workspace' && !document.querySelector(${q(panel)}).hidden`);
        await delay(500);
        await clear(`${at} a chat with the workspace`);
        assert.equal(await buttonShows(), true, `${at}: beside the workspace the rail's button is still there`);
        await click(railButton);
        await waitFor(`document.querySelector(${q(panel)})?.dataset.view === 'session'`);
        await click('.chat-pane-icon[aria-label^="Makes"]');
        await waitFor("document.querySelector('.chat-layout')?.classList.contains('has-pane')");
        await delay(600);
        await clear(`${at} a chat with Makes`);
        assert.equal(await buttonShows(), true, `${at}: beside Makes the rail's button is still there`);
        await click(railButton);
        await waitFor(`document.querySelector(${q(panel)})?.dataset.view === 'session' && !document.querySelector(${q(panel)}).hidden && !document.querySelector('.chat-layout').classList.contains('has-pane')`);
        await click(`${panel} .sp-close`);
        await waitFor(`document.querySelector(${q(panel)})?.hidden === true`);
      }

      // -- a plain chat ----------------------------------------------------------------------------------------------
      await openChat('s2');
      await delay(500);
      assert.equal(await buttonShows(), true, `${at}: a plain chat has the rail's button`);
      await clear(`${at} a plain chat`);
    }
  } finally {
    await js(`document.documentElement.classList.remove('electron-shell'); document.querySelector('#chat-side-panel .sp-close')?.click(); localStorage.setItem('kairos:chat-rail', 'closed'); localStorage.removeItem('kairos:chat-pane-width'), true`).catch(() => {});
    win.setContentSize(1440, 900); await delay(300);
  }
  console.log('PASS: the Session Rail is always available (a new chat, a chat, a plain chat; open from 1400 px; one button away beside the workspace and Makes) and nothing sits under the Windows window buttons (Home, chats, the Session view, the workspace, Makes, the Chat tools menu; 1920x1080, 1440x900, 1100x800).');
};
