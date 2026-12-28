// A connected app chosen for one message (host feature chat_app_results; static/js/chatApps.js, chatReferences.js, core/turn_apps.py).
// Run with `ui-smoke.cjs --chat-apps-only`; the full run includes it. Pictures go to CHAT_APPS_SHOTS (default
// data/ui-review/chat-apps), beside the boards Mention and Pb-chip of Designs/Chats/Connected apps. The stand-in backend answers
// only while demoState.chatApps is set; the real rules are tested in test_turn_apps.py.
// Checked, Night and Parchment:
//   off      "@" lists every kind as before, and no app
//   list     "@" alone: Apps, Bots, Connect an app; the account or what the app needs at the right; the keys walk it all
//   none     no app connected: Bots and Connect an app
//   chip     in the prompt's first line, the text starts after it; long text wraps under it; Backspace and a press take it off
//   sent     what goes to the server names the app; the sent message shows the chip in its own line and not the name line
//   settings Sign in and Connect an app open Settings > Connectors and choose nothing
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const app = (id, label, detail, account, color, state = 'ready') => ({ kind: 'app', id, label, detail, account, color, mark: id, state, icon: null });
const APPS = [app('higgsfield', 'Higgsfield', 'Pictures, video and sound.', 'Studio North', '#26262B'), app('fernway', 'Fernway', 'Walks and maps.', 'Personal', '#0E7A63'),
  app('notion', 'Notion', 'Pages and databases.', '', '#FFFFFF', 'sign_in')];
const BOTS = [{ kind: 'agent', id: 'pia', label: 'Pia', detail: 'Designer', color: '#8a5' }, { kind: 'agent', id: 'scout', label: 'Scout', detail: 'Research', color: '#58a' }];
const REST = [{ kind: 'skill', id: 'writing', label: 'writing-partner', detail: 'Drafts and edits' }, { kind: 'note', id: 'High.md', label: 'High street notes', detail: 'High.md' }];

function backend({ state, now }) {
  return {
    start() { state.chatApps = { apps: APPS }; state.fieldReports = [...(state.fieldReports || []), 'chat_app_results']; },
    stop() { delete state.chatApps; state.fieldReports = (state.fieldReports || []).filter(n => n !== 'chat_app_results'); },
    serve(url, req, res) {
      if (!state.chatApps) return false;
      const json = value => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); return true; };
      if (url.pathname === '/api/mcp-connectors/use') return json({ apps: [] });   // Settings > Connectors, which a row opens; its own check is connectors-board-checks.cjs
      if (url.pathname === '/api/chat/references') {
        const q = (url.searchParams.get('q') || '').toLowerCase(), kind = url.searchParams.get('kind');
        const on = (state.fieldReports || []).includes('chat_app_results');
        return json([...(on ? state.chatApps.apps : []), ...BOTS, ...REST].filter(r => (!kind || kind === r.kind) && `${r.label} ${r.detail}`.toLowerCase().includes(q)));
      }
      if (url.pathname === '/api/sessions/ap1' && req.method === 'GET') {
        const saved = { kind: 'app', id: 'higgsfield', label: 'Higgsfield', account: 'Studio North', mark: 'higgsfield', color: '#26262B', session_id: null };
        return json({ id: 'ap1', title: 'Winter market', permission_mode: 'base', created_at: now - 900, updated_at: now - 400, messages: [
          { role: 'user', content: 'Which stalls are coming?', ts: now - 800 }, { role: 'assistant', content: 'The stall list is in Drive, with 18 names. Two still owe a deposit.', ts: now - 790 },
          { role: 'user', content: 'Make three posters for the winter market\n\n@app: Higgsfield', references: [saved], ts: now - 700 }, { role: 'assistant', content: 'What should be on them?', ts: now - 690 },
          { role: 'user', content: '@app: Higgsfield', references: [saved], ts: now - 600 }, { role: 'assistant', content: 'Ready when you are.', ts: now - 590 }] });
      }
      return false;
    },
  };
}

module.exports = async ({ js, win, waitFor, delay, navigate, apps, demoState, writes, root }) => {
  const folder = process.env.CHAT_APPS_SHOTS || path.join(root, 'data', 'ui-review', 'chat-apps');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const shot = async name => { await delay(450); fs.writeFileSync(path.join(folder, `${name}.png`), (await win.webContents.capturePage()).toPNG()); };
  const type = value => js(`(() => { const i = document.querySelector('#chat-input'); i.focus(); i.value = ${q(value)}; i.setSelectionRange(i.value.length, i.value.length); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const key = name => js(`document.querySelector('#chat-input').dispatchEvent(new KeyboardEvent('keydown', { key: ${q(name)}, bubbles: true, cancelable: true }))`);
  const list = '#chat-main .chat-reference-picker:not(.slash-command-picker)';
  const rows = () => js(`[...document.querySelectorAll(${q(list + ' [role=group]')})].map(g => [g.getAttribute('aria-label'), ...[...g.querySelectorAll('[role=option]')].map(o => window.__words(o))])`);
  const open = async (value = '@') => { await type(value); await waitFor(`!document.querySelector(${q(list)}).hidden && !!document.querySelector(${q(list + ' [role=option]')})`); };
  // What a row or a message says, without the letter an app's tile may draw (the tile is hidden from screen readers as well).
  const words = () => js(`window.__words = node => { const hidden = [...node.querySelectorAll('[aria-hidden=true]')].map(n => [n, n.style.display]); hidden.forEach(([n]) => { n.style.display = 'none'; }); const said = node.innerText.replace(/\\s+/g, ' ').trim(); hidden.forEach(([n, was]) => { n.style.display = was; }); return said; }; true`);
  const chips = () => js("[...document.querySelectorAll('.chat-app-chips .chat-app-chip')].map(n => window.__words(n))");
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const refresh = () => js("import('/static/js/fieldFeatures.js').then(f => f.fieldFeatures({ fresh: true })).then(s => [...s])");
  // Leaves the chat first, so its prompt is mounted again with the features as they are now.
  const openChat = async id => { await navigate('notes'); await navigate('chat', { sessionId: id }); await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)}`); await delay(200); };
  const settingsOpen = "!!document.querySelector('.settings-window, .settings-modal, #settings-modal, .settings-overlay')";
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");

  try {
    win.setContentSize(1440, 900); await delay(300); await words();
    await js("localStorage.setItem('kairos:chat-rail', 'closed'); localStorage.setItem('kairos:history-keep-open', 'false')");
    // Off: the list as it was, and no app in it.
    apps.start(); demoState.fieldReports = demoState.fieldReports.filter(n => n !== 'chat_app_results'); await refresh();
    await openChat('ap1'); await open();
    assert.deepEqual((await rows()).map(g => g[0]), ['Agents', 'Skills', 'Notes'], 'off: every kind, no app');
    await key('Escape'); await type(''); apps.stop();

    for (const look of (process.env.CHAT_APPS_LOOK || 'night,parchment').split(',')) {
      apps.start(); await refresh(); await setTheme(look === 'night' ? 'night' : 'default'); assert.equal(await js('document.documentElement.dataset.tone'), look === 'night' ? 'dark' : 'light'); await openChat('ap1');

      // The list, as the board draws it.
      await open();
      assert.deepEqual(await rows(), [['Apps', 'Higgsfield Pictures, video and sound Studio North', 'Fernway Walks and maps Personal', 'Notion Pages and databases Sign in'],
        ['Bots', 'Pia Designer', 'Scout Research'], ['Connect an app', 'Connect an app']]);
      await waitFor(`!document.querySelector(${q(list)}).getAnimations().length`);   // it slides up 4 px as it opens (popup-in)
      const box = await js(`(() => { const l = document.querySelector(${q(list)}).getBoundingClientRect(), b = document.querySelector('.chat-input-bar').getBoundingClientRect(), o = document.querySelector(${q(list + ' [role=option]')}).getBoundingClientRect(); return { left: l.left - b.left, right: l.right - b.right, gap: b.top - l.bottom, row: o.height }; })()`);
      assert.ok(Math.abs(box.left) <= 1 && Math.abs(box.right) <= 1, `the list is as wide as the bar: ${JSON.stringify(box)}`);
      assert.ok(box.gap >= 4 && box.gap <= 10, `and sits just above it: ${JSON.stringify(box)}`); assert.equal(box.row, 40, 'a row is 40 px');
      await shot(`mention-${look}`);
      const seen = [];
      for (let i = 0; i < 6; i++) { seen.push(await js("document.getElementById(document.querySelector('#chat-input').getAttribute('aria-activedescendant')).querySelector('.chat-reference-name').innerText.split(' ')[0]")); await key('ArrowDown'); }
      assert.deepEqual(seen, ['Higgsfield', 'Fernway', 'Notion', 'Pia', 'Scout', 'Connect'], 'the keys walk every row');

      // Letters after the @ search every kind.
      await open('@high'); await waitFor(`document.querySelectorAll(${q(list + ' [role=group]')}).length === 2`);
      assert.deepEqual((await rows()).map(g => g[0]), ['Notes', 'Connect an app']); await shot(`search-${look}`);

      // The chip, in the prompt's own line.
      await open('@higg'); await waitFor(`document.querySelector(${q(list + ' .chat-reference-name')})?.innerText === 'Higgsfield'`); await key('Enter');
      assert.deepEqual(await chips(), ['Higgsfield']); assert.equal(await js("document.querySelector('#chat-input').value"), '');
      await type('make three posters');
      const line = await js(`(() => { const c = document.querySelector('.chat-app-chips .chat-app-chip').getBoundingClientRect(), i = document.querySelector('#chat-input'), r = i.getBoundingClientRect(), b = document.querySelector('.chat-input-bar').getBoundingClientRect(); return { indent: parseFloat(i.style.textIndent), chip: c.width, inside: c.left - r.left, middle: (c.top + c.height / 2) - (r.top + parseFloat(getComputedStyle(i).paddingTop) + parseFloat(getComputedStyle(i).lineHeight) / 2), bar: b.height }; })()`);
      assert.ok(Math.abs(line.indent - line.chip - 6) <= 1, `the text starts 6 px after the chip: ${JSON.stringify(line)}`);
      assert.ok(Math.abs(line.middle) <= 1.5, `the chip is centred on the first line: ${JSON.stringify(line)}`); assert.equal(line.bar, 48, 'the bar keeps its height');
      await shot(`chip-${look}`);
      await type('make three posters for the winter market with the date, the place and the name of every stall that has paid its deposit, one in blue, one in red and one in green');
      await delay(200); assert.ok(await js("document.querySelector('.chat-input-bar').getBoundingClientRect().height > 60"), 'long words wrap under the chip'); await shot(`chip-long-${look}`);
      await js("(() => { const i = document.querySelector('#chat-input'); i.setSelectionRange(3, 3); })()"); await key('Backspace');
      assert.deepEqual(await chips(), ['Higgsfield'], 'Backspace inside the words is the words’ own');
      await js("(() => { const i = document.querySelector('#chat-input'); i.setSelectionRange(0, 0); })()"); await key('Backspace');
      assert.deepEqual(await chips(), [], 'Backspace at the start takes it off'); assert.equal(await js("document.querySelector('#chat-input').style.textIndent"), '');
      await open('@fern'); await waitFor(`document.querySelector(${q(list + ' .chat-reference-name')})?.innerText === 'Fernway'`); await key('Enter');
      await js("document.querySelector('.chat-app-chips .chat-app-chip').click()"); assert.deepEqual(await chips(), [], 'a press takes it off');

      // Sent messages: the chip in the line, never the "@app:" line; one with no words is the chip alone.
      const sent = await js("[...document.querySelectorAll('#chat-messages .msg.user .msg-body')].map(b => ({ text: window.__words(b), chip: b.querySelector('.chat-app-chip') ? window.__words(b.querySelector('.chat-app-chip')) : '', shown: !!b.getClientRects().length }))");
      assert.deepEqual(sent, [{ text: 'Which stalls are coming?', chip: '', shown: true }, { text: 'Higgsfield Make three posters for the winter market', chip: 'Higgsfield', shown: true }, { text: 'Higgsfield', chip: 'Higgsfield', shown: true }]);
      await type(''); await shot(`sent-${look}`);

      // Nothing connected yet.
      demoState.chatApps = { apps: [] }; await open();
      assert.deepEqual((await rows()).map(g => g[0]), ['Bots', 'Connect an app']); await shot(`none-${look}`); await key('Escape');
      apps.stop();
    }

    // What the server gets.
    apps.start(); await refresh(); await openChat('ap1');
    await open('@higg'); await waitFor(`document.querySelector(${q(list + ' .chat-reference-name')})?.innerText === 'Higgsfield'`); await key('Enter'); await type('make three posters');
    const before = writes.length; await js("document.querySelector('#chat-send').click()");
    for (let i = 0; i < 60 && !writes.slice(before).some(w => w.path === '/api/chat/live'); i++) await delay(50);
    const body = JSON.parse(writes.slice(before).find(w => w.path === '/api/chat/live').body);
    assert.deepEqual(body.references.map(r => [r.kind, r.id]), [['app', 'higgsfield']]); assert.deepEqual(await chips(), [], 'the prompt is empty again');
    await waitFor("[...document.querySelectorAll('#chat-messages .msg.user .msg-body')].map(b => window.__words(b)).at(-1) === 'Higgsfield make three posters'");

    // Sign in, and Connect an app: to Settings, with nothing chosen and the "@" gone.
    for (const [from, words] of [['@notion', 'Notion'], ['@', 'Connect an app']]) {
      await openChat('ap1'); await open(from); await waitFor(`[...document.querySelectorAll(${q(list + ' [role=option]')})].some(o => o.innerText.includes(${q(words)}))`);
      await js(`[...document.querySelectorAll(${q(list + ' [role=option]')})].find(o => o.innerText.includes(${q(words)})).click()`);
      await waitFor("!!document.querySelector('.bots-conn[data-section=connections]')");
      assert.deepEqual(await chips(), []); assert.equal(await js("document.querySelector('#chat-input').value"), '');
      await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await delay(400);
    }
  } finally {
    apps.stop(); await refresh(); await setTheme(startTheme);
  }
};
module.exports.backend = backend;
