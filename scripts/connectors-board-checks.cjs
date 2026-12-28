// Settings > Connectors as drawn for connected apps (static/js/connectorsBoard.js, host feature chat_app_results;
// Designs/Chats/Connected apps, boards Settings, Set-none, Set-wait and Set-two), in the window against the Bots fixtures.
// Run: node scripts/run-electron-test.cjs ui-smoke --connectors-board-only (and the full run). Pictures: data/ui-review/connectors-board.
// Covers: off, the page is as it was; a card per category with Creative first; an open row's lines, what each press sends and
// shows; what costs credits is words, never a button; two accounts and "Use first"; connecting, waiting, cancelling and an end that
// opens the row; new tools looked over before any is used; "More" holds everything the page did before; the search beside the
// title; the notice that Kairos cannot tell whether an app charges, beside its tool while that is Allowed; "This app costs credits", which the
// person sets and takes back, and which is only words where Kairos sees it itself; opened from a chat for one app; in Night and Parchment and at a phone's width.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

const HIGGS = 'aaaaaaaaaaa1', FERN = 'aaaaaaaaaaa2', NOTION = 'aaaaaaaaaaa3', PRIVATE = 'aaaaaaaaaaa4';
const server = (id, name, extra = {}) => ({ id, name, transport: 'http', url: `https://mcp.${name.toLowerCase()}.test/mcp`, command: '', args: [], headers: {}, env: {}, oauth: null, auth: 'oauth', signedIn: true,
  enabled: true, call_timeout_minutes: 10, result_budget: 8000, status: { state: 'working', tools: 9, checked_at: 1, error: null }, ...extra });

module.exports = async ({ js, win, waitFor, delay, navigate, demoState, writes, root }) => {
  const folder = path.join(root, 'data', 'ui-review', 'connectors-board');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const shot = async name => { await delay(450); fs.writeFileSync(path.join(folder, `${name}.png`), (await win.webContents.capturePage()).toPNG()); };
  const refresh = () => js("import('/static/js/fieldFeatures.js').then(f => f.fieldFeatures({ fresh: true })).then(s => [...s])");
  const look = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(200); };
  const close = async () => { await js("import('/static/js/views/settings.js').then(m => m.closeSettings())"); await delay(250); };
  const row = name => `[...document.querySelectorAll('.conn-app')].find(n => n.querySelector('.conn-app-name')?.innerText === ${q(name)})`;
  const press = (name, act, line = '') => js(`(() => { const r = ${row(name)}; const b = (${line ? `r.querySelector(${q(line)})` : 'r'})?.querySelector('[data-act=${act}]'); if (!b) throw new Error('no ${act} in ${name} ${line}'); if (b.disabled) throw new Error('${act} is off'); b.click(); })()`);
  const lines = name => js(`[...${row(name)}.querySelectorAll('.conn-open > .conn-line')].map(n => [n.dataset.line, n.querySelector('.conn-line-name').innerText, n.querySelector('.conn-line-hint')?.innerText || '', ...[...n.children].slice(1).map(c => c.getAttribute('role') === 'switch' ? 'switch ' + c.getAttribute('aria-checked') : c.innerText)])`);
  const head = name => js(`(() => { const r = ${row(name)}.querySelector('.conn-app-row'); return [r.querySelector('.conn-app-hint').innerText, r.querySelector('.bots-conn-chip')?.innerText || (r.querySelector('.conn-ring') ? 'ring' : ''), r.querySelector(':scope > .bots-btn')?.innerText || '']; })()`);
  const said = (name, words) => waitFor(`[...${row(name)}.querySelectorAll('[data-line=account] .conn-line-hint')].some(n => n.innerText.startsWith(${q(words)}))`);
  const sections = () => js("[...document.querySelectorAll('.conn-section')].map(s => [s.getAttribute('aria-label'), ...[...s.querySelectorAll('.conn-app-name')].map(n => n.innerText)])");
  const last = pattern => { const w = [...writes].reverse().find(x => pattern.test(x.path)); return w && [w.method, w.path, w.body ? JSON.parse(w.body) : null]; };
  const settled = () => waitFor("!document.querySelector('.bots-conn')?.hasAttribute('aria-busy')");
  const seed = () => {
    const store = demoState.botsConnections;
    store.servers.splice(0, store.servers.length,
      server(HIGGS, 'Higgsfield', { category: 'Creative', color: '#26262B', description: 'Pictures, video and sound.', account_label: 'Studio North', balance: 220, counts: true, makes: ['picture', 'video', 'sound'] }),
      server(FERN, 'Fernway', { category: 'Outdoors', color: '#0E7A63', description: 'Walks and maps.', change: 'ask' }),
      server(NOTION, 'Notion', { category: 'Productivity', description: 'Pages and databases.', signedIn: false, status: null, catalog_id: 'notion' }));
    store.google.accounts = [{ id: 'g1', email: 'one@example.test' }, { id: 'g2', email: 'two@example.test' }];
  };
  const open = async () => {
    await js("import('/static/js/views/settings.js').then(m => m.openSettingsWindow('connections'))");
    await waitFor("document.querySelectorAll('.conn-app').length > 4 && !!document.querySelector('.conn-messaging .channel-list')", 15000);
    // The window grows into place as it opens: until it stands, everything in it measures a little small.
    await waitFor("(() => { const n = document.querySelector('.conn-card'); return Math.abs(n.getBoundingClientRect().width - n.offsetWidth) < 0.6 && !document.getAnimations().some(a => a.playState === 'running' && a.effect?.target?.contains?.(n)); })()");
  };

  const before = [...(demoState.fieldReports || [])], start = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const restore = await isolateBotsCheck({ js, demoState }, { botsConnections: undefined });
  try {
    demoState.botsLive = true; demoState.isAdmin = true;
    win.setContentSize(1440, 900);
    await navigate('notes');
    await js(`window.__board = []; window.__boardBrowser = window.jarvis?.browser; window.jarvis = window.jarvis || {}; window.jarvis.browser = { ...(window.jarvis.browser || {}), openExternal: async url => { window.__board.push(String(url)); return { ok: true }; } }; true`);
    await js("fetch('/api/bots/connections').then(r => r.json())"); seed();

    // Off: the page of before, with its toolbar and its card of connectors, and nothing asked of the new route.
    demoState.fieldReports = before.filter(n => n !== 'chat_app_results'); await refresh();
    await js("import('/static/js/views/settings.js').then(m => m.openSettingsWindow('connections'))");
    await waitFor("!!document.querySelector('.bots-conn [data-server=Higgsfield] [data-act=tools]')", 15000);
    assert.deepEqual(await js("[!!document.querySelector('.bots-conn-toolbar'), !!document.querySelector('.conn-app'), !!document.querySelector('.conn-head-end'), !!document.querySelector('.set-page.has-conn-board')]"), [true, false, false, false]);
    await close();

    demoState.fieldReports = [...demoState.fieldReports, 'chat_app_results']; await refresh();
    for (const [name, mode] of [['night', 'night'], ['parchment', 'default']]) {
      seed(); await look(mode); await open();
      assert.equal(await js('document.documentElement.dataset.tone'), name === 'night' ? 'dark' : 'light');
      const found = await sections();
      assert.deepEqual(found.slice(0, 2).map(s => s.slice(0, 3)), [['Creative', 'Higgsfield'], ['Productivity', 'Google Workspace', 'Notion']]);
      assert.ok(found.some(s => s[0] === 'Outdoors' && s[1] === 'Fernway'));
      assert.deepEqual(await head('Higgsfield'), ['Pictures, video and sound.', 'Connected', 'Open']);
      assert.deepEqual(await head('Notion'), ['Pages and databases.', 'Signed out', 'Sign in']);
      assert.match((await head('Google Workspace')).join(' | '), /, 2 accounts\. \| Connected \| Open$/);
      assert.deepEqual((await head('Linear')).slice(1), ['Not added', 'Connect']);

      // The open row, as the board draws it.
      const asks = () => demoState.botsConnections.creditAsks || 0, askedBefore = asks();
      await press('Higgsfield', 'open'); await said('Higgsfield', '220 credits');
      assert.equal(asks(), askedBefore + 1, 'the app is asked once, when its row opens');
      assert.deepEqual(await lines('Higgsfield'), [['account', 'Studio North', '220 credits', 'Rename', 'Sign out'], ['look', 'Look things up', '', 'Allowed'],
        ['makes', 'Make pictures, video and sound', '', 'Asks with the price, every time'], ['new-chats', 'Use in new chats', '', 'switch true']]);
      assert.equal(await js(`${row('Higgsfield')}.querySelectorAll('[data-line=makes] :is(button, input, a, [role=switch])').length`), 0, 'what costs credits is not a setting');
      const box = await js(`(() => { const r = ${row('Higgsfield')}, h = s => r.querySelector(s).getBoundingClientRect(); return { row: h('.conn-app-row').height, mark: h('.connector-mark').width, name: h('.conn-app-name').left - r.getBoundingClientRect().left, line: h('[data-line=account] .conn-line-name').left - r.getBoundingClientRect().left, account: h('[data-line=account]').height, button: h('.conn-app-row > .bots-btn').height, pill: h('.bots-conn-chip').height, sw: [h('[role=switch]').width, h('[role=switch]').height] }; })()`);
      assert.deepEqual(box, { row: 66, mark: 34, name: 61, line: 61, account: 55, button: 30, pill: 24, sw: [40, 24] }, 'the board’s sizes');
      assert.deepEqual(await js(`[...new Set(['.conn-app-name', '.conn-line-name', '.conn-app-hint', '.conn-app-row > .bots-btn', '.conn-add', '.conn-section-name'].map(s => getComputedStyle(${row('Higgsfield')}.querySelector(s) || document.querySelector(s)).fontFamily.split(',')[0].replace(/"/g, '')))]`), ['Jost'], 'the design’s font');
      assert.deepEqual(await js(`[...${row('Higgsfield')}.querySelectorAll('.conn-open :is(button, input)')].filter(n => n.disabled).map(n => n.innerText)`), [], 'nothing in it is greyed out');
      assert.deepEqual(await js(`[...${row('Higgsfield')}.querySelectorAll('.conn-app-row > .bots-btn, .conn-line > .bots-btn')].map(n => getComputedStyle(n).fontWeight)`), ['400', '400', '400'], 'plain buttons are regular');
      const sw = await js(`(() => { const n = ${row('Higgsfield')}.querySelector('[role=switch]'), at = (v, on = 'backgroundColor') => { const d = document.createElement('i'); d.style.background = 'var(' + v + ')'; n.parentNode.append(d); const c = getComputedStyle(d)[on]; d.remove(); return c; }; return [getComputedStyle(n).backgroundColor === at('--rd-gold'), getComputedStyle(n, '::after').backgroundColor === at('--rd-on-gold')]; })()`);
      assert.deepEqual(sw, [true, true], 'gold with the dark knob, in both themes');
      await shot(`settings-${name}`);

      // An app that counts credits: renaming and a look nobody can be sure of ask as well. Each says so, and neither hides under Make.
      const app = demoState.botsConnections.servers.find(s => s.id === HIGGS), reopen = async () => { await close(); await open(); await press('Higgsfield', 'open'); };
      Object.assign(app, { change: 'ask', may_cost: true, unsure: 3 }); await reopen();
      assert.deepEqual((await lines('Higgsfield')).slice(1, 4), [['look', 'Look things up', '3 look-ups may cost credits and ask every time.', 'Allowed'],
        ['change', 'Change things', 'This app counts credits, and these may use some too.', 'Asks every time'], ['makes', 'Make pictures, video and sound', '', 'Asks with the price, every time']]);
      assert.equal(await js(`${row('Higgsfield')}.querySelectorAll('[data-line=change] :is(button, input, a, [role=switch])').length`), 0, 'nor is this a setting'); await shot(`asks-${name}`);
      app.unsure = 1; await reopen(); assert.equal((await lines('Higgsfield'))[1][2], 'One look-up may cost credits and asks every time.');
      app.change = null; app.may_cost = false; app.unsure = 0; await reopen();

      // Each press: what goes out, and what shows.
      await press('Higgsfield', 'look'); await settled(); await waitFor(`${row('Higgsfield')}.querySelector('[data-act=look]').innerText === 'Ask'`);
      assert.deepEqual(last(/\/use$/), ['PUT', `/api/mcp-connectors/${HIGGS}/use`, { look: 'ask' }]);
      await press('Higgsfield', 'look'); await settled(); await waitFor(`${row('Higgsfield')}.querySelector('[data-act=look]').innerText === 'Allowed'`);
      for (const from of ['some', 'off']) {   // never straight to Allowed: that would allow what a person had set to Ask or Off
        demoState.botsConnections.servers.find(s => s.id === HIGGS).look = from; await close(); await open(); await press('Higgsfield', 'open');
        assert.equal(await js(`${row('Higgsfield')}.querySelector('[data-act=look]').innerText`), from === 'off' ? 'Off' : 'Some ask');
        await press('Higgsfield', 'look'); await settled(); await waitFor(`${row('Higgsfield')}.querySelector('[data-act=look]').innerText === 'Ask'`);
      }
      await press('Higgsfield', 'look'); await settled(); await waitFor(`${row('Higgsfield')}.querySelector('[data-act=look]').innerText === 'Allowed'`);
      await js(`${row('Higgsfield')}.querySelector('[role=switch]').click()`); await settled();
      await waitFor(`${row('Higgsfield')}.querySelector('.conn-open [role=switch]').getAttribute('aria-checked') === 'false'`);
      assert.deepEqual(last(/\/use$/), ['PUT', `/api/mcp-connectors/${HIGGS}/use`, { new_chats: false }]);
      const off = (await lines('Higgsfield')).at(-1);
      assert.deepEqual(off, ['new-chats', 'Use in new chats', 'Chats and bots that use every connector do not have it either. Chats with their own choice of connectors keep it.', 'switch false'], 'off says how far it reaches');
      assert.equal(await js(`document.getElementById(${row('Higgsfield')}.querySelector('[role=switch]').getAttribute('aria-describedby'))?.className`), 'conn-line-hint'); await shot(`off-${name}`);
      await js(`${row('Higgsfield')}.querySelector('[role=switch]').click()`); await settled();
      await press('Fernway', 'open'); assert.deepEqual((await lines('Fernway')).map(l => l[1]), ['Account 1', 'Look things up', 'Change things', 'Use in new chats'], 'an app that spends nothing has no such line');

      // Everything the page did before is under More.
      await press('Higgsfield', 'more');
      assert.deepEqual(await js(`[...${row('Higgsfield')}.querySelectorAll('.conn-more .bots-conn-actions [data-act]')].map(b => b.dataset.act)`), ['tools', 'test', 'sign-out', 'edit', 'add-account', 'rename-account', 'remove']);
      await press('Higgsfield', 'tools', '.conn-more'); await waitFor(`!!${row('Higgsfield')}.querySelector('.conn-more .conn-tool')`); await shot(`more-${name}`);
      // It counts credits by its own word: that is said, and is no switch.
      const costs = name => js(`(() => { const n = ${row(name)}.querySelector('.conn-more > [data-line=credits]'); return [n.querySelector('.conn-line-name').innerText, n.querySelector('.conn-line-hint').innerText, n.querySelector('[role=switch]')?.getAttribute('aria-checked') || n.querySelector('.conn-line-end').innerText]; })()`);
      const COSTS = 'This app costs credits: ask me every time';
      assert.deepEqual(await costs('Higgsfield'), [COSTS, 'Kairos sees itself that this app counts credits.', 'Always']);
      await press('Higgsfield', 'more');

      // Fernway says nothing of cost. The first tool that makes something, set to Allowed: one quiet sentence under it while it stays so.
      const setTool = (tool, word) => js(`(() => { const t = ${row('Fernway')}.querySelector('.conn-tool[data-tool=${tool}]'); [...t.querySelectorAll('button')].find(b => b.innerText === ${q(word)}).click(); })()`);
      const cannotTell = () => js(`[...${row('Fernway')}.querySelectorAll('.conn-tool-notice')].map(n => [n.closest('.conn-tool').dataset.tool, n.innerText])`);
      const stands = (tool, now) => waitFor(`${row('Fernway')}.querySelector('.conn-tool[data-tool=${tool}]').dataset.mode === ${q(now)} && ![...${row('Fernway')}.querySelectorAll('.conn-tool button')].some(b => b.disabled)`);
      await press('Fernway', 'more'); await press('Fernway', 'tools', '.conn-more'); await waitFor(`!!${row('Fernway')}.querySelector('.conn-tool')`);
      assert.deepEqual(await costs('Fernway'), [COSTS, 'For an app that charges and does not say so.', 'false']);
      const told = () => writes.filter(w => /\/tools$/.test(w.path) && /notice_shown/.test(w.body || '')).length, toldBefore = told();
      const toasts = await js("document.querySelectorAll('.toast, [role=alertdialog], dialog[open]').length");
      await setTool('get_item', 'Ask'); await stands('get_item', 'ask'); assert.deepEqual(await cannotTell(), [], 'a look says nothing');
      await setTool('create_item', 'Allowed'); await stands('create_item', 'allow'); await waitFor(`!!${row('Fernway')}.querySelector('.conn-tool-notice')`);
      assert.deepEqual(await cannotTell(), [['create_item', "Kairos can't tell whether this app charges for what it does. Allowed runs it without asking."]]);
      assert.equal(await js("document.querySelectorAll('.toast, [role=alertdialog], dialog[open]').length"), toasts, 'no popup');
      await js(`${row('Fernway')}.querySelector('.conn-tool-notice').scrollIntoView({ block: 'center' })`); await shot(`cannot-tell-${name}`);
      assert.equal(told(), toldBefore + 1, 'in sight: said to be seen, once');
      await setTool('create_item', 'Ask'); await stands('create_item', 'ask'); await waitFor(`!${row('Fernway')}.querySelector('.conn-tool-notice')`);
      await setTool('create_item', 'Allowed'); await stands('create_item', 'allow'); await waitFor(`!!${row('Fernway')}.querySelector('.conn-tool-notice')`);
      await close(); await open(); await press('Fernway', 'open'); await press('Fernway', 'more'); await press('Fernway', 'tools', '.conn-more'); await waitFor(`!!${row('Fernway')}.querySelector('.conn-tool')`);
      await delay(200); assert.deepEqual(await cannotTell(), [], 'seen once, it does not come again');
      demoState.botsConnections.servers.find(s => s.id === FERN).told = false; await close(); await open(); await press('Fernway', 'open'); await press('Fernway', 'more'); await press('Fernway', 'tools', '.conn-more');   // an answer nobody saw: it is there when the page is opened
      await waitFor(`!!${row('Fernway')}.querySelector('.conn-tool-notice')`); assert.deepEqual((await cannotTell()).map(n => n[0]), ['create_item']);

      // The person's own mark: on for the whole app, and off again.
      const flip = () => js(`${row('Fernway')}.querySelector('[data-line=credits] [role=switch]').click()`);
      await flip(); await settled(); await waitFor(`${row('Fernway')}.querySelector('[data-line=credits] [role=switch]').getAttribute('aria-checked') === 'true'`);
      assert.deepEqual(last(/\/use$/), ['PUT', `/api/mcp-connectors/${FERN}/use`, { credits: true }]);
      assert.deepEqual(await costs('Fernway'), [COSTS, 'Everything asks, except what surely only looks something up.', 'true']);
      await waitFor(`!${row('Fernway')}.querySelector('.conn-tool-notice') && !!${row('Fernway')}.querySelector('.conn-tool')`);   // now it asks, so the sentence would be wrong
      await js(`${row('Fernway')}.querySelector('[data-line=credits]').scrollIntoView({ block: 'center' })`); await shot(`marked-${name}`);
      await flip(); await settled(); await waitFor(`${row('Fernway')}.querySelector('[data-line=credits] [role=switch]').getAttribute('aria-checked') === 'false'`);
      assert.deepEqual(last(/\/use$/)[2], { credits: false });
      await press('Fernway', 'tools', '.conn-more'); await press('Fernway', 'more');

      // An app where only single tools cost something says that, and speaks of no credits.
      const fern = demoState.botsConnections.servers.find(s => s.id === FERN); Object.assign(fern, { change: 'some', may_cost: true, unsure: 1 });
      await close(); await open(); await press('Fernway', 'open');
      assert.deepEqual((await lines('Fernway')).slice(1, 3), [['look', 'Look things up', 'One look-up may cost something and asks every time.', 'Allowed'], ['change', 'Change things', 'Some of these may cost something and ask every time.', 'Some ask, some do not']]);
      // A search that may use credits and runs all the same is said in the same line, before what asks.
      for (const [unasked, said] of [[true, 'Searches may use Rovo Credits and run without asking. One look-up may cost something and asks every time.'], [false, 'Searches may use Rovo Credits. One look-up may cost something and asks every time.']]) {
        fern.look_uses = { what: 'Rovo Credits', unasked }; await close(); await open(); await press('Fernway', 'open');
        assert.equal((await lines('Fernway'))[1][2], said); if (unasked) await shot(`searches-${name}`);
      }
      delete fern.look_uses;
      Object.assign(fern, { change: 'ask', may_cost: false, unsure: 0 }); await close(); await open(); await press('Higgsfield', 'open');

      // Two accounts.
      const store = demoState.botsConnections;
      store.servers.push(server(PRIVATE, 'Higgsfield-Private', { url: 'https://mcp.higgsfield.test/mcp', category: 'Creative', description: 'Pictures, video and sound.', connector_name: 'Higgsfield', account_label: 'Private', added_account: true, chat_opt_in: true, balance: 35 }));
      await close(); await open(); await press('Higgsfield', 'open'); await said('Higgsfield', '35 credits');
      assert.deepEqual((await lines('Higgsfield')).slice(0, 2), [['account', 'Studio North', '220 credits · used first', 'Sign out'], ['account', 'Private', '35 credits', 'Use first', 'Sign out']]);
      assert.equal(await js(`${row('Higgsfield')} && [...document.querySelectorAll('.conn-app-name')].filter(n => n.innerText.startsWith('Higgsfield')).length`), 1, 'one row for both');
      await shot(`two-${name}`);
      await press('Higgsfield', 'use-first'); await settled();
      await waitFor(`${row('Higgsfield')}.querySelector('[data-line=account] .conn-line-name').innerText === 'Private'`);
      assert.deepEqual(last(/\/first$/).slice(0, 2), ['POST', `/api/mcp-connectors/${PRIVATE}/first`]);
      assert.deepEqual((await lines('Higgsfield')).slice(0, 2).map(l => l[2]), ['35 credits · used first', '220 credits']);
      store.servers.at(-1).signedIn = false; await close(); await open(); await press('Higgsfield', 'open'); await said('Higgsfield', '220 credits');   // signed out: the other one is first, and it cannot be chosen
      assert.deepEqual((await lines('Higgsfield')).slice(0, 2).map(l => l.slice(1)), [['Studio North', '220 credits · used first', 'Sign out'], ['Private', 'Signed out', 'Sign in']]);
      await press('Higgsfield', 'add-account'); await waitFor(`!!${row('Higgsfield')}.querySelector('.bots-conn-accountform input')`); await close();

      // Not added, signing in, cancelled; then finished: the row opens, and its new tools wait to be looked over.
      seed(); store.servers.splice(0, 1); store.servers.at(-1).signedIn = true; store.servers.at(-1).status = { state: 'working', tools: 9, checked_at: 1, error: null };
      await open(); await press('Linear', 'primary'); await settled();
      await waitFor(`${row('Linear')}.dataset.state === 'waiting'`);
      assert.deepEqual(await head('Linear'), ['Finish signing in in your browser.', 'ring', 'Cancel']);
      assert.match(await js('window.__board.at(-1)'), /^https:\/\/auth\.linear\.test\//);
      const notices = await js("[...document.querySelectorAll('.bots-conn-status')].map(n => n.innerText)");   // other cards (Claude Code's) have their own
      assert.deepEqual(notices.filter(t => /Linear|Finish signing in/.test(t)), [], 'the row says it; no second notice'); if (notices.length) console.log('Notices of other cards: ' + JSON.stringify(notices)); await shot(`wait-${name}`);
      await press('Linear', 'reopen'); assert.equal(await js('window.__board.length >= 2 && window.__board.at(-1) === window.__board.at(-2)'), true);
      await press('Linear', 'cancel'); assert.deepEqual((await head('Linear')).slice(1), ['Signed out', 'Sign in']);
      assert.equal(await js(`${row('Linear')}.dataset.open`), 'false', 'cancelled: as it was');
      const linear = store.servers.at(-1);
      Object.assign(linear, { signedIn: true, status: { state: 'working', tools: 0, checked_at: 1, error: null }, held_tools: [{ name: 'list_issues', kind: 'new', description: 'Lists issues.' }, { name: 'create_issue', kind: 'new', description: 'Makes an issue.' }] });
      Object.assign(linear, { id: 'aaaaaaaaaaa9', signedIn: false }); await close(); await open(); const linearName = 'Linear';
      await press(linearName, 'primary'); await waitFor(`${row(linearName)}.dataset.state === 'waiting'`);
      assert.equal(await js(`!!${row(linearName)}.querySelector('.conn-open')`), false, 'nothing under it while it waits');
      linear.signedIn = true; await waitFor(`${row(linearName)}.dataset.open === 'true'`, 12000);   // finished in the browser: the row opens by itself
      assert.deepEqual((await head(linearName)).slice(1), ['Connected', 'Hide']);
      assert.equal(await js("[...document.querySelectorAll('.bots-conn-status')].some(n => /is connected/.test(n.innerText))"), false, 'the open row says it');
      assert.deepEqual((await lines(linearName)).map(l => l[1]), ['Account 1', '2 tools to look over', 'Use in new chats'], 'held: nothing else to set yet');
      await press(linearName, 'look-over');
      assert.deepEqual(await js(`[...${row(linearName)}.querySelectorAll('.conn-held [data-tool]')].map(n => n.dataset.tool)`), ['list_issues', 'create_issue']); await shot(`held-${name}`);
      await press(linearName, 'accept'); await settled(); await waitFor(`!${row(linearName)}.querySelector('[data-line=held]') && !!${row(linearName)}.querySelector('[data-line=look]')`);
      assert.deepEqual(last(/tools\/accept$/), ['POST', '/api/integrations/aaaaaaaaaaa9/tools/accept', { names: ['list_issues', 'create_issue'] }]);

      // The search stands beside the title.
      assert.equal(await js("!!document.querySelector('.bots-conn-toolbar')"), false);
      await js("document.querySelector('.conn-head-end .bots-icon-btn').click()"); await waitFor("document.activeElement?.classList.contains('bots-conn-search')");
      await js("(() => { const i = document.querySelector('.bots-conn-search'); i.value = 'walks'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
      assert.deepEqual(await sections(), [['Outdoors', 'Fernway']]);
      await js("document.querySelector('.conn-head-end .bots-icon-btn').click()"); await waitFor("!document.querySelector('.bots-conn-toolbar')"); assert.ok((await sections()).length > 3);
      await js("document.querySelector('.conn-head-end .bots-conn-add').click()"); await waitFor("!document.querySelector('.conn-head-end .bots-conn-menu').classList.contains('hidden')");
      assert.ok(await js("(() => { const m = document.querySelector('.conn-head-end .bots-conn-menu').getBoundingClientRect(); return m.right <= innerWidth && m.left >= 0 && m.width >= 200; })()"), 'the Add menu is whole'); await shot(`add-${name}`);
      await close();
    }

    // From a chat: one app's row, open and in sight; and "Connect an app" at the search.
    seed(); await js(`import('/static/js/connectorOpen.js').then(m => m.openConnector(${q(FERN)}))`);
    await waitFor(`${row('Fernway')}?.dataset.open === 'true'`, 15000); await delay(200);
    assert.ok(await js(`(() => { const r = ${row('Fernway')}.getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight - 60; })()`), 'its row is in sight');
    await close(); await js("import('/static/js/connectorOpen.js').then(m => m.openConnector('higgsfield'))"); await waitFor(`${row('Higgsfield')}?.dataset.open === 'true'`, 15000);   // by its product
    await js("import('/static/js/connectorOpen.js').then(m => m.openConnector('', { add: true }))"); await waitFor("document.activeElement?.classList.contains('bots-conn-search')", 15000);
    await close();

    // A phone's width: the full page, not the window; the app's row open, nothing cut, everything big enough for a finger.
    win.setContentSize(390, 844); await delay(500); await js("import('/static/js/connectorOpen.js').then(m => m.openConnector('higgsfield'))");
    await waitFor(`!!document.querySelector('.settings-mobile-page') && ${row('Higgsfield')}?.dataset.open === 'true'`, 15000); await said('Higgsfield', '220 credits'); await delay(300);
    assert.equal(await js("[...document.querySelectorAll('.settings-mobile-page .settings-mobile-title, .settings-mobile-page .set-title')].filter(n => n.innerText === 'Connectors' && n.getClientRects().length).length"), 1, 'its name stands there once');
    assert.equal(await js("!!document.querySelector('.settings-window') && document.querySelector('.settings-window').getBoundingClientRect().width > 0"), false, 'no window on a phone');
    const wide = await js("[...document.querySelectorAll('.conn-card, .conn-line, .conn-app-row, .conn-foot')].filter(n => n.scrollWidth > n.clientWidth + 1 || n.getBoundingClientRect().right > innerWidth + 1 || n.getBoundingClientRect().left < 0).length"); assert.equal(wide, 0, 'nothing runs out of the page');
    assert.deepEqual(await js(`[...${row('Higgsfield')}.querySelectorAll('.bots-btn, .conn-text, .conn-add')].filter(n => n.getBoundingClientRect().height < 43.5).map(n => n.innerText)`), [], 'a finger can hit each');
    await shot('phone'); await js("document.querySelector('.settings-mobile-back').click()"); await delay(300);
  } finally {
    await js("if (window.__boardBrowser) window.jarvis.browser = window.__boardBrowser; true").catch(() => {});
    win.setContentSize(1440, 900); demoState.fieldReports = before; await refresh(); await look(start); await restore();
  }
};
