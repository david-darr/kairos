// Kip's sidebar row, its page and its one right-side panel (Kip K2 to K4, redesigned 2026-12-04).
// Run: node scripts/run-electron-test.cjs scripts/ui-smoke.cjs --kip-only   (the same as --bots-kip-only; part 3 of the full run does it too)
//   Row:    between Chats and Bots, one line, the same height, icon column and text edge as Home, Chats and Bots; the dot, the count.
//   Page:   one floating header (face, name, one true status line); a conversation of bubbles, where the brief is a message and routine
//           runs are one quiet line; the prompt bar is the Chats prompt bar itself; the shared top blur.
//   Panel:  ONE panel (the shared shell, sidePanel.js) with Details, Look and Today. The name and the look are changed in it; switches
//           save at once; Recent activity is de-duplicated and never wraps; no "Make chief", "Team" or "Job".
//   Phone:  the drawer row lines up, the page fits, the panel is a full sheet.
// Pictures: Night and Light (Parchment), desktop and phone, of the page, the panel and the look editor.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');
const { underWindowButtons } = require('./window-controls-support.cjs');

module.exports = async ({ js, waitFor, delay, navigate, win, capture, demoState, base }) => {
  const NOW = Math.floor(Date.now() / 1000);
  const watch = () => ({ state: 'working', enabled: true, routine_id: 'kw1', revision: 3, available: true, last_check_at: NOW - 720, last_result: 'NOTHING NEW',
    morning: { on: true, time: '08:00', zone: 'UTC' }, connected: { mail: true, calendar: true } });
  // The page before the 2.4.0 design (host feature kip_page off); the designed page is bots-kippage-checks.cjs.
  const restore = await isolateBotsCheck({ js, demoState }, { botsFdBot: undefined, hostFeatures: { ...(demoState.hostFeatures || {}), kip_page: false },
    botsFdWork: { tasks: [], up_next: [], coming_up: [], watch: watch(), log: [] } });
  const call = (route, method = 'GET', body) => js(`fetch(${JSON.stringify(route)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' },
    body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  const visible = selector => js(`[...document.querySelectorAll(${JSON.stringify(selector)})].filter(n => n.getClientRects().length && getComputedStyle(n).visibility !== 'hidden').length`);
  // The desktop app's top bar only exists with the window's own chrome (html.electron-shell, as in window-tabs-checks.cjs): read it as the app.
  const inApp = async read => {
    await js("document.documentElement.classList.add('electron-shell'), true"); await delay(350);
    try { return await read(); } finally { await js("document.documentElement.classList.remove('electron-shell'), true"); await delay(250); }
  };
  const reread = () => js("import('/static/js/kipCompanion.js').then(m => m.refreshCompanion()).then(() => true)");
  const look = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)} }))`); await delay(350); };
  const lane = () => demoState.botsFdBot;
  const panelText = () => js("document.querySelector('#kc-panel').textContent");
  const ROUTINES = Array.from({ length: 6 }, (_, i) => ({ id: `run${i}`, text: 'Daily content cycle', note: 'Finished' }));
  try {
    demoState.botsLive = true;
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    // The day's brief has no fixture lane; answer it here. Six runs of one routine: the panel must show them as one line.
    await js(`(() => { const real = window.fetch.bind(window); window.fetch = (input, init) => window.__kipLimit && String(input?.url || input).includes('/api/bot-limit-resets')
      ? Promise.resolve(new Response(JSON.stringify({ endpoints: [{ endpoint_id: 'codex', name: 'Codex', blocked: true, used_percent: 100 }] }), { headers: { 'Content-Type': 'application/json' } }))
      : String(input?.url || input).includes('/api/front-desk/today')
      ? Promise.resolve(new Response(JSON.stringify({ date_label: 'Friday', sections: [{ id: 'needs', label: 'Needs you', rows: [], more: 0, empty: 'Nothing needs you right now.' },
        { id: 'routines', label: 'Routines', rows: ${JSON.stringify(ROUTINES)}, more: 0 }], tabs: [] }), { headers: { 'Content-Type': 'application/json' } })) : real(input, init); return true; })()`);

    // -- The row: no Kip yet, no row ---------------------------------------------------------------------------------------------
    await reread();
    assert.equal(await visible('#rd-primary .rd-kip-row'), 0, 'no row while this account has no Kip');
    const ensured = await call('/api/front-desk/ensure', 'POST', {});
    assert.equal(ensured.status, 200);
    const bot = ensured.body.agent;
    lane().last_check_at = NOW - 720;  // Kip last looked at the day 12 minutes ago
    await reread();
    await waitFor("!!document.querySelector('#rd-primary .rd-kip-row:not([hidden])')");

    assert.deepEqual(await js("[...document.querySelectorAll('#rd-primary > .nav-item')].map(n => n.dataset.tab || n.classList.contains('rd-history-trigger') && 'chats')"),
      ['home', 'chats', 'kip', 'botsHome'], 'Home, Chats, Kip, Bots');
    assert.equal(await js("document.querySelector('.rd-kip-row .rd-kip-name').textContent"), 'Your Kip', 'a new Kip is "Your Kip" until it is named');
    assert.equal(await js("document.querySelectorAll('.rd-kip-row kairos-mascot, .rd-kip-row svg').length"), 0, 'the face is a static image, never a live mascot');
    assert.match(await js("document.querySelector('.rd-kip-row .rd-kip-face img').getAttribute('src')"), /^data:image\/svg\+xml/);
    assert.equal(await js("document.querySelector('.rd-kip-row').getAttribute('aria-label')"), 'Your Kip');

    // It lines up: the same height as Home, Chats and Bots, the face centred in their icon column, the name on their text edge, one line.
    const rows = await js(`(() => {
      const edge = node => { const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT); let t; while ((t = walk.nextNode())) if (t.textContent.trim()) { const r = document.createRange(); r.selectNodeContents(t); return Math.round(r.getBoundingClientRect().left); } return -1; };
      return [...document.querySelectorAll('#rd-primary > .nav-item')].map(row => { const box = row.getBoundingClientRect(), mark = (row.querySelector('.rd-kip-face') || row.querySelector('svg')).getBoundingClientRect();
        return { tab: row.dataset.tab || 'chats', height: Math.round(box.height), left: Math.round(box.left), icon: Math.round(mark.left + mark.width / 2), text: edge(row) }; }); })()`);
    const [home, , kipRow] = rows;
    assert.equal(kipRow.tab, 'kip');
    for (const row of rows) {
      assert.equal(row.height, home.height, `${row.tab} row is as tall as Home (${home.height})`);
      assert.equal(row.left, home.left, `${row.tab} row starts where Home starts`);
      assert.ok(Math.abs(row.icon - home.icon) <= 1, `${row.tab} icon sits in Home's icon column (${row.icon} vs ${home.icon})`);
      assert.ok(Math.abs(row.text - home.text) <= 1, `${row.tab} label sits on Home's text edge (${row.text} vs ${home.text})`);
    }
    assert.equal(await js("document.querySelectorAll('.rd-kip-row .rd-kip-sub, .rd-kip-row .rd-kip-text').length"), 0, 'no second line in the row');

    // It shows the saved name and look within one refresh of a change; what the second line said is the tooltip.
    assert.equal((await call('/api/front-desk/companion', 'POST', { name: 'Juniper', look: { shape: 'squircle', color: 'ink' } })).status, 200);
    await reread();
    await waitFor("document.querySelector('.rd-kip-row .rd-kip-name').textContent === 'Juniper'");
    assert.equal(await js("document.querySelector('.rd-kip-row').title"), 'Your Kip');
    assert.match(await js("document.querySelector('.rd-kip-row .agent-avatar').dataset.avatarSpec"), /"shape":"squircle"/, 'the new look is drawn');
    // A note: the gold dot; read it and it goes. What needs the person: a count, which wins over the dot.
    lane().unread = 1; await reread();
    await waitFor("!!document.querySelector('.rd-kip-row .rd-kip-dot')");
    assert.equal(await js("document.querySelector('.rd-kip-row').getAttribute('aria-label')"), 'Juniper, left you a note');
    lane().needs = 2; lane().status = 'needs'; await reread();
    await waitFor("document.querySelector('.rd-kip-row .rd-kip-count')?.textContent === '2'");
    assert.equal(await visible('.rd-kip-row .rd-kip-dot'), 0, 'the count replaces the dot');
    assert.equal(await js("document.querySelector('.rd-kip-row').getAttribute('aria-label')"), 'Juniper, 2 things need you', 'a screen reader hears the name and the state');
    assert.equal(await js("Math.round(document.querySelector('.rd-kip-row').getBoundingClientRect().height)"), home.height, 'the row keeps its height with a count');
    lane().unread = 0; lane().needs = 0; lane().status = 'paused'; await reread();
    await waitFor("document.querySelector('.rd-kip-row').title === 'Paused'");
    lane().status = 'idle'; await reread();
    await waitFor("document.querySelector('.rd-kip-row').title === 'Your Kip'");
    // It is fixed: no tab menu, and it is not a tab to add to the top or hide.
    await js("document.querySelector('.rd-kip-row').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 160 }))");
    await delay(200);
    assert.equal(await visible('.rd-conv-menu, .rd-ctx, [role=menu]'), 0, 'no tab menu on Kip\'s row');
    assert.ok(await js("import('/static/js/layout.js').then(m => m.FIXED_TOP.includes('kip'))"), 'kip is a fixed top row');
    await capture('desktop-kip-row');
    // The rail keeps the face, with the dot on its corner.
    lane().unread = 1; await reread();
    await js("document.getElementById('sidebar-toggle').click()");
    await waitFor("document.documentElement.classList.contains('sidebar-collapsed')");
    await delay(400);
    assert.equal(await visible('.rd-kip-row .rd-kip-face'), 1, 'the rail shows Kip\'s face');
    assert.equal(await visible('.rd-kip-row .rd-kip-dot'), 1, 'and the dot');
    await capture('desktop-kip-rail');
    await js("document.getElementById('sidebar-toggle').click()");
    await waitFor("!document.documentElement.classList.contains('sidebar-collapsed')");
    lane().unread = 0; await reread();

    // -- What the Chats prompt bar is, read from Chats itself ----------------------------------------------------------------------
    const barShape = `(() => { const bar = document.querySelector('.chat-input-bar'); if (!bar) return null;
      const style = (node, keys) => { const c = getComputedStyle(node); return Object.fromEntries(keys.map(k => [k, c[k]])); };
      return { tree: [...bar.querySelectorAll('.chat-input-top, .chat-input-bottom, .chat-input-left, .chat-input-right, #chat-input, #overflow-plus-btn, #chat-mic, #chat-send')].map(n => n.parentElement.className.split(' ')[0] + '>' + (n.id || n.className.split(' ')[0])),
        classes: bar.className.split(' ').filter(c => !/^(ms-|is-|forge)/.test(c)).sort().join(' '), dock: !!bar.closest('.chat-composer-dock'),
        bar: style(bar, ['borderRadius', 'backgroundColor', 'borderTopWidth', 'borderTopColor', 'paddingTop', 'paddingLeft', 'paddingRight', 'paddingBottom', 'boxShadow', 'display']),
        send: style(bar.querySelector('#chat-send'), ['width', 'height', 'borderRadius', 'backgroundColor', 'color']),
        mic: style(bar.querySelector('#chat-mic'), ['width', 'height', 'borderRadius', 'backgroundColor', 'borderTopColor', 'color']),
        plus: style(bar.querySelector('#overflow-plus-btn'), ['width', 'height', 'borderRadius', 'backgroundColor']),
        text: style(bar.querySelector('#chat-input'), ['fontSize', 'fontFamily', 'color', 'backgroundColor']) }; })()`;
    await navigate('chat', { sessionId: 's1' });
    await waitFor("!!document.querySelector('#chat-main #chat-input')", 15000);
    await delay(400);
    const chatsBar = await js(barShape);
    assert.equal(await js("document.querySelectorAll('#chat-main .top-blur-layer').length"), 1, 'Chats draws the shared top blur');
    // What a Chats page looks like (2026-12-12): its column, margins, gap, your turn's bubble, a reply's text and its own backdrop. Kip's page matches these.
    const chatLook = await js(`(() => { const msgs = document.querySelector('#chat-messages'); if (!msgs) return null; const cs = getComputedStyle(msgs), root = getComputedStyle(document.documentElement);
      const probe = document.createElement('i'); probe.style.cssText = 'background: var(--rd-gold-fill); color: var(--rd-on-gold)'; document.body.append(probe); const gold = { background: getComputedStyle(probe).backgroundImage, color: getComputedStyle(probe).color }; probe.remove();
      const user = msgs.querySelector('.msg.user .msg-body'), uc = user && getComputedStyle(user), prose = msgs.querySelector('.msg.assistant .chat-prose'), pc = prose && getComputedStyle(prose), backdrop = document.querySelector('.chat-layout > .chat-backdrop');
      return { column: root.getPropertyValue('--chat-column').trim(), padding: cs.padding, gap: cs.rowGap, gold, backdrop: backdrop ? { opacity: getComputedStyle(backdrop).opacity, position: getComputedStyle(backdrop).position } : null,
        user: uc && { background: uc.backgroundImage, color: uc.color, padding: uc.padding, radius: uc.borderRadius, maxWidth: uc.maxWidth, font: uc.fontSize + '/' + uc.lineHeight },
        prose: pc && { font: pc.fontSize + '/' + pc.lineHeight, family: pc.fontFamily, textShadow: pc.textShadow } }; })()`);
    assert.ok(chatLook && chatLook.gold.background.includes('linear-gradient'), 'read the Chats look');

    // -- The page ----------------------------------------------------------------------------------------------------------------
    // Seed the conversation: a brief (two things that need the person, six runs of one routine), a question and its answer.
    const main = (await call('/api/front-desk/companion')).body.main_thread_id;
    assert.ok(main, 'Kip has one main thread');
    require('./fixtures/bots-chat-backend.cjs').latest.seed(main, [
      { role: 'assistant', kind: 'fd_card', type: 'fd_card', fd_kind: 'brief', fd_status: 'open', ts: NOW - 3600, fd_data: { date_label: 'Friday', greeting: 'Good morning.', morning_line: 'Two things could use you today.', sections: [
        { id: 'needs', label: 'Needs you', rows: [
          { id: 'n1', text: 'Reply to Dana about the venue', note: 'She asked for an answer by noon.', actions: [{ kind: 'draft', label: 'Draft a reply', arg: 'n1' }] },
          { id: 'n2', text: 'Dentist moved to 3:30', note: 'It now overlaps your team sync.', actions: [] }], more: 0 },
        { id: 'day', label: 'Your day', rows: [], more: 0 },
        { id: 'routines', label: 'Routines', rows: ROUTINES, more: 0 }] } },
      { role: 'user', content: 'Thanks. What does the afternoon look like?', ts: NOW - 1800 },
      { role: 'assistant', content: 'After the dentist at 3:30 you are free until dinner. I kept 5:00 clear in case the sync runs over.', ts: NOW - 1790 }]);
    await js("document.querySelector('.rd-kip-row').click()");
    await waitFor(`!!document.querySelector('.bots-shell.is-companion[data-agent-id="${bot.id}"] #chat-input')`, 8000);
    await waitFor("document.querySelectorAll('.is-companion .bots-msg').length >= 2 && !!document.querySelector('.is-companion .fd-talk')", 8000);
    assert.equal(await js("document.documentElement.dataset.appMode"), 'kairos', 'Kip opens inside Kairos mode, not Bots mode');
    assert.equal(await js("document.documentElement.dataset.view"), 'kip');
    assert.deepEqual(await underWindowButtons(js, { delay }), [], 'Kip: nothing under the Windows window buttons');
    assert.ok(await js("document.querySelector('.rd-kip-row').classList.contains('active')"), 'the selection sits on Kip\'s row');
    assert.equal(await js("localStorage.getItem('jarvis:agent-chat:' + document.querySelector('.bots-shell').dataset.agentId)"), main, 'the page opened Kip\'s main thread');

    // One header, and Kip's identity under it (2026-12-12): the header is the window's top bar, as a chat's is; the face and the name sit
    // centred below it, the face over the name. No status line in the page (it is in Details).
    assert.equal(await visible('.kc-head'), 1, 'one header');
    assert.equal(await js("document.querySelectorAll('.kc-who kairos-mascot, .kc-who .agent-avatar, .kc-head kairos-mascot, .kc-head .agent-avatar').length"), 1, 'one live face');
    assert.equal(await js("document.querySelector('.kc-name').textContent"), 'Juniper');
    assert.equal(await js("document.querySelectorAll('.kc-status').length"), 0, 'no status line under the name');
    assert.equal(await js("document.querySelector('.kc-who').getAttribute('aria-label')"), 'Juniper, Checked your day 12 minutes ago, Details', 'the status is still read out, on the button');
    assert.equal(await js("[...document.querySelectorAll('.kc-hero, .bots-topbar, .bots-hero, .bots-sections-switch, .bots-hero-switch, .fd-tabs, .fd-header, .bots-chat-toolbar, .bots-fd-status, .fd-watching')].filter(n => n.getClientRects().length).length"), 0, 'no second header, toolbar, tab bar or status strip');
    assert.equal(await js("[...document.querySelectorAll('.bots-msg-face')].filter(n => n.getClientRects().length).length"), 0, 'no face on each message');
    // The four buttons are in the top bar (the header, fixed at the window's top like a chat's), in this order, and none under the window's buttons.
    assert.deepEqual(await js("[...document.querySelectorAll('.kc-head > button')].filter(b => b.getClientRects().length && !b.classList.contains('kc-who')).map(b => b.getAttribute('aria-label'))"),
      ['More', 'Call Juniper', 'Kip settings', 'Details'], 'the header buttons (the gear beside Details)');
    const bar = await inApp(() => js(`(() => { const head = document.querySelector('.kc-head'), box = head.getBoundingClientRect(), style = getComputedStyle(head), barH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--top-bar-h')) || 0;
      return { fixed: style.position === 'fixed', top: Math.round(box.top), height: Math.round(box.height), barH, zIndex: style.zIndex, right: Math.round(box.right), inner: innerWidth,
        buttons: [...head.querySelectorAll(':scope > button')].filter(b => b.getClientRects().length && !b.classList.contains('kc-who')).map(b => { const r = b.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom), Math.round(r.right)]; }) }; })()`));
    assert.ok(bar.fixed && bar.top === 0 && bar.height >= 40 && bar.height <= 48, `the header is the window's top bar, as a chat's (${JSON.stringify(bar)})`);
    assert.ok(bar.buttons.every(([top, bottom]) => top >= 0 && bottom <= bar.height), 'the four buttons sit inside the bar');
    const whoRead = () => js(`(() => { const who = document.querySelector('.kc-who').getBoundingClientRect(), head = document.querySelector('.kc-head').getBoundingClientRect(), page = document.querySelector('.is-companion .bots-page').getBoundingClientRect(),
      face = document.querySelector('.kc-who .bots-hero-face').getBoundingClientRect(), name = document.querySelector('.kc-name').getBoundingClientRect(), log = document.querySelector('.is-companion .bots-transcript, .is-companion .bots-log').getBoundingClientRect();
      return { whoTop: who.top, headBottom: head.bottom, faceTop: face.top, faceBottom: face.bottom, faceW: Math.round(face.width), nameTop: name.top, centre: Math.abs((who.left + who.width / 2) - (page.left + page.width / 2)), faceCentre: Math.abs((face.left + face.width / 2) - (name.left + name.width / 2)), logTop: log.top, whoBottom: who.bottom }; })()`);
    const who = await inApp(whoRead), whoPlain = await whoRead();
    assert.ok(whoPlain.whoTop >= whoPlain.headBottom - 1 && whoPlain.faceTop >= whoPlain.headBottom, `outside the app too (a browser, a phone) the identity is under the header row (${JSON.stringify(whoPlain)})`);
    assert.ok(who.whoTop >= who.headBottom - 1 && who.faceTop >= who.headBottom, `Kip's face and name sit fully below the top bar (${JSON.stringify(who)})`);
    assert.ok(who.faceBottom <= who.nameTop + 1, 'the name is under the face');
    assert.ok(who.faceW >= 60, `the face is bigger than before (${who.faceW})`);
    assert.ok(who.centre <= 1 && who.faceCentre <= 1.5, 'the face and name are centred, one over the other');
    assert.ok(who.logTop >= who.whoBottom - 1, 'the conversation starts under the identity');
    assert.deepEqual(await underWindowButtons(js, { delay }), [], 'Kip: nothing under the window buttons');
    // The window's tabs take the bar's left (one bar shared with the four buttons), and the page is in the tabs' notch like a chat.
    // Read as the app, always: out here there is no strip, or one the window has not yet put away since the reading above.
    const tabsIn = await inApp(async () => {
      await waitFor("document.documentElement.classList.contains('wt-on')");
      return js("({ inHeader: !!document.querySelector('.kc-head > .rd-bar-lead > .wt-strip'), marked: document.documentElement.classList.contains('wt-in-chat'), ownBars: document.querySelectorAll('#wt-bar:not([hidden])').length })");
    });
    assert.ok(tabsIn.inHeader && tabsIn.marked, `the tab strip is in Kip's top bar (${JSON.stringify(tabsIn)})`);
    assert.equal(tabsIn.ownBars, 0, 'so the strip has no bar of its own');
    // The status is never stale (it is in Details now): a check from an earlier day says so plainly, and a Kip that never checked says nothing.
    lane().last_check_at = NOW - 29 * 86400; await reread();
    await waitFor("document.querySelector('.kc-who').getAttribute('aria-label') === 'Juniper, Not checked today, Details'");
    lane().last_check_at = null; await reread();
    await waitFor("document.querySelector('.kc-who').getAttribute('aria-label') === 'Juniper, Details'");
    lane().last_check_at = NOW - 720; await reread();
    await waitFor("document.querySelector('.kc-who').getAttribute('aria-label') === 'Juniper, Checked your day 12 minutes ago, Details'");

    // A conversation, not a stack of run cards: the brief is one message; six routine runs are one quiet line.
    assert.equal(await js("document.querySelectorAll('.is-companion .fd-card').length"), 1, 'one brief');
    assert.equal(await js("document.querySelector('.fd-talk .fd-talk-lead').textContent"), 'Good morning. Two things could use you today.');
    assert.equal(await js("document.querySelectorAll('.fd-talk .fd-brief-row').length"), 2, 'only the two things that need the person are listed');
    assert.equal(await js("/Daily content cycle/.test(document.querySelector('.is-companion .bots-log').textContent)"), false, 'no routine run is drawn in the chat');
    assert.equal(await js("document.querySelector('.fd-talk-quiet').textContent"), '6 routine runs finished. See recent activity');
    assert.equal(await js("/Your day/.test(document.querySelector('.fd-talk').textContent)"), false, 'a section with nothing in it is left out');
    assert.equal(await js("document.querySelectorAll('.is-companion .bots-msg.user').length"), 1);
    assert.ok(await js("(() => { const mine = document.querySelector('.is-companion .bots-msg.user').getBoundingClientRect(), its = document.querySelector('.is-companion .bots-msg.bot').getBoundingClientRect(); return mine.right > its.right && its.left < mine.left; })()"), 'mine on the right, Kip\'s on the left');

    // The page looks like a chat (2026-12-12): the same backdrop, column, margins, gap, your turn's bubble and plain replies.
    const kipLook = await js(`(() => { const log = document.querySelector('.is-companion .bots-log'), cs = getComputedStyle(log), root = getComputedStyle(document.documentElement), backdrop = document.querySelector('.kip-view > .chat-backdrop');
      const user = document.querySelector('.is-companion .bots-msg.user .bots-msg-bubble'), uc = getComputedStyle(user), bot = document.querySelector('.is-companion .bots-msg.bot:not(.fd-talk) .bots-msg-bubble'), bc = bot && getComputedStyle(bot);
      const days = [...document.querySelectorAll('.is-companion .bots-day')].map(n => ({ text: n.textContent, size: getComputedStyle(n).fontSize, bg: getComputedStyle(n).backgroundColor }));
      return { column: root.getPropertyValue('--chat-column').trim(), logMax: cs.maxWidth, padding: cs.padding, gap: cs.rowGap, shared: getComputedStyle(document.querySelector('.kairos-redesign-backdrop') || document.body).display,
        backdrop: backdrop ? { opacity: getComputedStyle(backdrop).opacity, position: getComputedStyle(backdrop).position } : null,
        user: { background: uc.backgroundImage, color: uc.color, padding: uc.padding, radius: uc.borderRadius, maxWidth: getComputedStyle(user.closest('.bots-msg')).maxWidth, font: uc.fontSize + '/' + uc.lineHeight },
        bot: bc && { background: bc.backgroundColor + ' ' + bc.backgroundImage, shadow: bc.boxShadow, padding: bc.padding, font: bc.fontSize + '/' + bc.lineHeight, textShadow: bc.textShadow }, days }; })()`);
    assert.equal(kipLook.column, chatLook.column, 'the same column width as Chats');
    assert.equal(kipLook.logMax, chatLook.column, 'the conversation uses it');
    assert.equal(kipLook.padding, chatLook.padding, 'the same margins as Chats');
    assert.equal(kipLook.gap, chatLook.gap, 'the same gap between messages as Chats');
    assert.ok(kipLook.backdrop && chatLook.backdrop && kipLook.backdrop.opacity === chatLook.backdrop.opacity, `the same background as Chats: its own backdrop at the same strength (${JSON.stringify([kipLook.backdrop, chatLook.backdrop])})`);
    assert.equal(await js("document.querySelectorAll('.kip-view > .chat-backdrop').length"), 1, 'one chat backdrop on the page');
    assert.equal(await js("getComputedStyle(document.querySelector('.kairos-redesign-backdrop')).display"), 'none', 'the shared page backdrop is not drawn behind it');
    assert.equal(kipLook.user.background, chatLook.gold.background, 'your turn is the same gold fill as in Chats');
    assert.equal(kipLook.user.color, chatLook.gold.color, 'with the same ink on it');
    if (chatLook.user) for (const key of ['background', 'color', 'padding', 'radius', 'font']) assert.equal(kipLook.user[key], chatLook.user[key], `your turn's ${key} is Chats' (${kipLook.user[key]} vs ${chatLook.user[key]})`);
    assert.equal(kipLook.user.padding, '12px 16px'); assert.equal(kipLook.user.radius, '22px 22px 8px');  // 22 22 8 22 as the computed style writes it
    assert.equal(kipLook.user.maxWidth.replace(/\s/g, ''), chatLook.user ? chatLook.user.maxWidth.replace(/\s/g, '') : 'min(78%,640px)', 'and the same widest it gets');
    assert.deepEqual([kipLook.bot.background, kipLook.bot.shadow, kipLook.bot.padding], ['rgba(0, 0, 0, 0) none', 'none', '0px'], 'a reply is plain text, no bubble');
    if (chatLook.prose) { assert.equal(kipLook.bot.font, chatLook.prose.font, 'a reply is set as Chats sets it'); assert.equal(kipLook.bot.textShadow, chatLook.prose.textShadow, 'with the same halo'); }
    assert.ok(kipLook.bot.textShadow !== 'none', 'a reply carries the halo');
    assert.ok(kipLook.days.every(day => day.bg === 'rgba(0, 0, 0, 0)' && parseFloat(day.size) <= 12.5), `day names are one quiet line (${JSON.stringify(kipLook.days)})`);
    // The prompt bar IS the Chats prompt bar: the same elements, classes and ids, and the same look, rule for rule.
    const kipBar = await js(barShape);
    assert.deepEqual(kipBar.tree, chatsBar.tree, 'the same elements in the same places');
    assert.equal(kipBar.classes, chatsBar.classes, 'the same classes on the bar');
    assert.ok(kipBar.dock && chatsBar.dock, 'both sit in the composer dock');
    for (const part of ['bar', 'send', 'mic', 'plus', 'text']) assert.deepEqual(kipBar[part], chatsBar[part], `the ${part} looks the same as in Chats`);
    assert.equal(await js("document.querySelectorAll('.bots-composer-row, .bots-composer-input, .kc-composer').length"), 0, 'no second composer');
    // Kip spec: the approved Chat bar, one 48 px line (+ | text | Dictate, Send), 680 px at most.
    assert.deepEqual(await js("(() => { const r = document.querySelector('.chat-input-bar').getBoundingClientRect(); return [Math.round(r.height), r.width <= 680.5]; })()"), [48, true], 'one 48 px line, 680 px at most');
    assert.equal(await js("document.querySelector('#chat-input').placeholder"), 'Message Juniper');
    assert.ok(await js("document.querySelector('.chat-input-bar').getBoundingClientRect().bottom > innerHeight - 60"), 'the bar sits at the bottom');
    assert.equal(await js("document.querySelectorAll('.chat-input-bar .agent-call-open, .bots-composer-call .agent-call-open, .bots-composer-call button').length"), 0, 'no Call button in the prompt bar (Call is in the header)');
    // The shared top blur: one layer behind the header, nothing while the chat is at its top, growing as it scrolls.
    assert.equal(await js("document.querySelectorAll('.kc-head > .top-blur-layer').length"), 1, 'the top blur layer sits in the header');
    assert.equal(await js("document.querySelectorAll('.is-companion .top-blur-layer').length"), 1, 'and there is only one');
    assert.ok(await js("document.querySelector('.is-companion .bots-log, .is-companion .top-blur-scroll').closest('.bots-page').querySelector('.top-blur-scroll') !== null"), 'the scroller carries the fade');
    await capture('desktop-kip-chat');

    // "See recent activity" opens the one panel at Recent activity, where the six runs are ONE line with a count.
    lane().panel = {
      active_at: NOW - 720,
      accounts: [{ provider: 'google', id: 'g1', address: 'ada@example.com', error: null, read: { mail: true, calendar: true, files: true } },
        { provider: 'microsoft', id: 'm1', address: 'ada@school.example', error: null, read: { mail: true, calendar: false, files: false } }],
      quiet: { enabled: true, start: '22:00', end: '07:00' },
      devices: [{ id: 'this-computer', kind: 'computer', name: 'Ada\'s PC', current: true, access: false }, { id: 'p1', kind: 'phone', name: 'Ada\'s iPhone', current: false, last_seen_at: NOW - 3 * 3600 }],
      activity: [{ at: NOW - 600, text: 'Sorted 14 emails' }, { at: NOW - 900, text: 'Sorted 14 emails' }, { at: NOW - 86400 - 600, text: 'Drafted 1 reply. Saved in Kairos, not sent.' },
        { at: NOW - 86400 - 900, text: 'Read the long thread about the spring offsite venue, the caterer and the bus, and wrote a short summary of it for you' }],
    };
    await js("document.querySelector('.fd-talk-link').click()");
    await waitFor("!document.querySelector('#kc-panel').hidden && !!document.querySelector('#kc-panel #kp-activity .kp-act')");
    assert.deepEqual(await js("[...document.querySelectorAll('#kp-activity .kp-act')].map(n => n.querySelector('.kp-act-text').textContent)"),
      ['Sorted 14 emails×2', 'Drafted 1 reply. Saved in Kairos, not sent.', 'Read the long thread about the spring offsite venue, the caterer and the bus, and wrote a short summary of it for you', 'Daily content cycle: Finished×6'],
      'each different line once, with its count');
    assert.ok(await js("[...document.querySelectorAll('#kp-activity .kp-act')].every(n => n.getBoundingClientRect().height <= 34)"), 'no activity line wraps');
    assert.ok(await js("[...document.querySelectorAll('#kp-activity .kp-act-time')].every(n => n.getBoundingClientRect().right <= document.querySelector('#kc-panel .sp-body').getBoundingClientRect().right - 17)"), 'the times sit in one column inside the panel');
    await js("document.querySelector('#kc-panel .sp-close').click()");
    await waitFor("document.querySelector('#kc-panel').hidden");

    // -- ONE panel ---------------------------------------------------------------------------------------------------------------
    // Every way in opens the same panel: the name and face, Details, and More > Today. The old settings sheet never opens here.
    const onePanel = async why => {
      assert.equal(await js("[...document.querySelectorAll('.side-panel, #bots-panel, .bots-panel, .kc-panel')].filter(n => n.getClientRects().length).map(n => n.id).join()"), 'kc-panel', `one panel (${why})`);
      assert.deepEqual(await js("(() => { const p = document.querySelector('#kc-panel'); return [Math.round(p.getBoundingClientRect().width), p.querySelectorAll('.sp-head').length, p.querySelectorAll('.sp-close').length]; })()"), [360, 1, 1], `one width, one header, one close (${why})`);
    };
    await js("document.querySelector('.kc-who').click()");
    await waitFor("document.querySelector('#kc-panel[data-view=details]') && !document.querySelector('#kc-panel').hidden && !!document.querySelector('#kc-panel .kp-account')");
    await onePanel('the name');
    assert.equal(await js("document.querySelector('#kc-panel .sp-title').textContent"), 'Details');
    assert.deepEqual(await underWindowButtons(js, { delay }), [], 'Kip with Details open: nothing under the Windows window buttons');
    assert.equal(await js("document.querySelector('.kc-details').getAttribute('aria-pressed')"), 'true');
    await js("document.querySelector('.kc-who').click()");
    await waitFor("document.querySelector('#kc-panel').hidden");
    const more = async () => { await js("document.querySelector('.bots-hero-more').click()"); await waitFor("!!document.querySelector('[role=menu] [role=menuitem]')"); };
    const pick = label => js(`[...document.querySelectorAll('[role=menu] [role=menuitem]')].find(n => n.textContent.trim() === ${JSON.stringify(label)}).click()`);
    await more();
    const items = await js("[...document.querySelectorAll('[role=menu] [role=menuitem]')].map(n => n.textContent.trim())");
    assert.deepEqual(items.slice(0, 6), ['Tasks', 'Make', 'Today', 'Inbox', 'Routines', 'Access']);
    assert.equal(items.some(label => /chief|team|job|panel|settings/i.test(label)), false, `no way into a second panel, and no Make chief (${items.join(', ')})`);
    await pick('Today');
    await waitFor("document.querySelector('#kc-panel[data-view=today]') && !document.querySelector('#kc-panel').hidden && !!document.querySelector('#kc-panel .fd-today-section')");
    await onePanel('Today');
    assert.equal(await js("document.querySelector('#kc-panel .sp-title').textContent"), 'Today');
    assert.match(await panelText(), /Needs you[\s\S]*Nothing needs you right now/, 'the brief is reachable from More');
    lane().ob = { step: 'done', done_at: 1, mode: 'existing', answered: { name: 'named', look: 'chosen', access: 'chosen' } };  // setup is finished: no "Finish setting up"
    await reread();
    await js("document.querySelector('.kc-details').click()");
    await waitFor("!!document.querySelector('#kc-panel[data-view=details] .kp-account')");
    await onePanel('Details');

    // Details: who it is, what it can see, daily help, devices, activity. No "Make chief", no "Team", no "Job".
    assert.equal(await js("document.querySelector('#kc-panel .kp-name').textContent"), 'Juniper');
    assert.equal(await js("document.querySelector('#kc-panel .kp-status').textContent"), 'Checked your day 12 minutes ago');
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .kp-two button')].map(n => n.textContent.trim())"), ['Call', 'Reach me']);
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .sp-sec-title')].map(n => n.textContent)"), ['Your Kip', 'What I can see', 'Daily help', 'Devices', 'Recent activity']);
    assert.equal(/make chief|\bteam\b|\bjob\b/i.test(await panelText()), false, 'no Make chief, Team or Job');
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .kp-account')].map(a => a.querySelector('.sp-row-title').textContent + ' ' + [...a.querySelectorAll('.kp-scope.is-on')].map(c => c.textContent).join('+'))"),
      ['Google Mail+Calendar+Files', 'Microsoft 365 Mail'], 'each account and what Kip may read there');
    assert.match(await panelText(), /ada@example\.com · read only/);
    assert.match(await panelText(), /Quiet hours22:00 to 07:00/);
    assert.match(await panelText(), /Ada's iPhonePaired · seen 3 hours ago/);
    assert.equal(await js("/token|secret|refresh/i.test(document.querySelector('#kc-panel').innerHTML)"), false, 'nothing in the panel shows a token');
    // One grid: every row starts on the same left edge, every lead mark is in one column, nothing is wider than the panel.
    const grid = await js(`(() => { const body = document.querySelector('#kc-panel .sp-body'), left = Math.round(body.getBoundingClientRect().left) + 18;
      return { left, rows: [...body.querySelectorAll('.sp-row, .sp-sec-title, .kp-act, .kp-ident, .kp-two')].map(n => Math.round(n.getBoundingClientRect().left)), marks: [...new Set([...body.querySelectorAll('.sp-mark')].map(n => Math.round(n.getBoundingClientRect().left)))],
        heights: [...body.querySelectorAll('.sp-row')].map(n => Math.round(n.getBoundingClientRect().height)), wide: body.scrollWidth > body.clientWidth }; })()`);
    assert.ok(grid.rows.every(x => x === grid.left), `every row starts on one left edge (${[...new Set(grid.rows)].join(', ')} vs ${grid.left})`);
    assert.deepEqual(grid.marks, [grid.left], 'the lead marks share one column');
    assert.ok(grid.heights.every(height => height === 44), `every row is 44 px (${[...new Set(grid.heights)].join(', ')})`);
    assert.equal(grid.wide, false, 'nothing is wider than the panel');
    await capture('desktop-kip-panel');

    // The name is changed here and saves at once.
    await js("(() => { const i = document.querySelector('#kp-name'); i.focus(); i.value = 'Sage'; i.dispatchEvent(new Event('change', { bubbles: true })); })()");
    await waitFor("document.querySelector('.kc-name').textContent === 'Sage' && document.querySelector('.rd-kip-row .rd-kip-name').textContent === 'Sage' && document.querySelector('#kc-panel .kp-name').textContent === 'Sage'", 6000);
    assert.equal((await call('/api/front-desk/companion')).body.name, 'Sage', 'the name was saved');
    await waitFor("document.querySelector('#chat-input').placeholder === 'Message Sage'", 6000);

    // So is the model it thinks with: one of this account's connections, saved when it is picked.
    const picked = await js("(() => { const select = document.querySelector('#kp-model'), option = [...select.options].find(o => o.value && o.value !== select.value); if (!option) return ''; select.value = option.value; select.dispatchEvent(new Event('change', { bubbles: true })); return option.value; })()");
    assert.ok(picked, 'the model row lists this account\'s connections');
    await waitFor(`fetch('/api/agents/${bot.id}').then(r => r.json()).then(d => (d.agent || d).endpoint_id === ${JSON.stringify(picked)})`, 6000);
    await waitFor(`document.querySelector('#kp-model') && !document.querySelector('#kp-model').disabled && document.querySelector('#kp-model').value === ${JSON.stringify(picked)}`, 6000);

    // The look is changed here too: the same panel, a second view, Kip's own parts. Save writes the look.
    await js("[...document.querySelectorAll('#kc-panel .sp-row')].find(n => n.querySelector('.sp-row-title').textContent === 'Look').querySelector('button').click()");
    await waitFor("document.querySelector('#kc-panel[data-view=picker]') && document.querySelectorAll('#kc-panel .kl-radios .kl-tile').length === 8", 8000);
    await js("document.querySelector('#kc-panel .kl-edit').click()");
    await waitFor("document.querySelector('#kc-panel[data-view=look]') && document.querySelectorAll('#kp-look-tiles .kp-tile').length > 3", 8000);
    await onePanel('Look');
    assert.equal(await js("document.querySelector('#kc-panel .sp-title').textContent"), 'Edit look');
    assert.equal(await visible('#kc-panel .sp-back'), 1, 'a way back to Details');
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .kp-tab')].map(n => n.textContent)"), ['Shape', 'Eyes', 'Glasses', 'Extras', 'Textures']);
    assert.equal(await js("document.querySelectorAll('#kc-panel .kp-swatch').length"), 10, 'ink and the nine muted colours');
    const partNames = async tab => { await js(`document.querySelector('#kp-tab-${tab}').click()`); await delay(120); return js("[...document.querySelectorAll('#kp-look-tiles .kp-tile')].map(n => n.getAttribute('aria-label'))"); };
    const allParts = [...await partNames('glasses'), ...await partNames('extra')];
    // David, 2026-12-18: Headphones and Bow tie (back with the Codex looks handoff) stay; the rest are still ruled out.
    assert.equal(allParts.some(name => /frog|cloud|beret|sunglass/i.test(name) || (/bow/i.test(name) && !/^bow tie$/i.test(name))), false, `none of the parts David ruled out (${allParts.join(', ')})`);
    assert.ok(await js("document.querySelector('#kc-panel .sp-btn-primary').disabled"), 'Save waits for a change');
    const eyes = await partNames('eyes');
    assert.ok(eyes.length >= 4, 'Kip\'s own eye styles');
    await capture('desktop-kip-look');
    await js("[...document.querySelectorAll('#kp-look-tiles .kp-tile')].find(n => n.getAttribute('aria-checked') === 'false').click()");
    await js("[...document.querySelectorAll('#kc-panel .kp-swatch')].find(n => n.dataset.value !== 'ink').click()");
    await waitFor("!document.querySelector('#kc-panel .sp-btn-primary').disabled");
    const chosen = await js("({ eyes: document.querySelector('#kp-look-tiles .kp-tile[aria-checked=true]').dataset.value, color: document.querySelector('#kc-panel .kp-swatch[aria-checked=true]').dataset.value })");
    await js("document.querySelector('#kc-panel .sp-btn-primary').click()");
    await waitFor("!!document.querySelector('#kc-panel[data-view=details] .kp-ident')", 6000);
    const savedLook = (await call('/api/front-desk/companion')).body.look;
    assert.equal(savedLook.eyes, chosen.eyes, 'the eyes were saved');
    assert.equal(String(savedLook.color).toLowerCase(), chosen.color.toLowerCase(), 'the colour was saved');
    await waitFor(`document.querySelector('.rd-kip-row .agent-avatar').dataset.avatarSpec.includes(${JSON.stringify(`"eyes":"${chosen.eyes}"`)})`, 6000);
    // Back from the editor without saving changes nothing; Escape in the editor goes back one level, not out.
    await js("document.querySelector('#kc-panel .kp-face').click()");
    await waitFor("document.querySelector('#kc-panel[data-view=picker]') && document.querySelectorAll('#kc-panel .kl-radios .kl-tile').length === 8");
    await js("document.querySelector('#kc-panel .kl-edit').click()");
    await waitFor("document.querySelector('#kc-panel[data-view=look]') && document.querySelectorAll('#kp-look-tiles .kp-tile').length > 3");
    await js("document.querySelector('#kc-panel .sp-back').focus()");
    win.webContents.focus();
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await waitFor("document.querySelector('#kc-panel[data-view=picker]') && !document.querySelector('#kc-panel').hidden", 6000);  // back one level: the picker it came from
    await js("document.querySelector('#kc-panel .sp-back').focus()");
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await waitFor("!!document.querySelector('#kc-panel[data-view=details] .kp-ident') && !document.querySelector('#kc-panel').hidden");

    // Every switch saves at once and survives a reload of the panel.
    const switchOf = label => `document.querySelector('#kc-panel [role=switch][aria-label="${label}"]')`;
    assert.equal(await js(`${switchOf('Look for ways to help')}.getAttribute('aria-checked')`), 'true');
    await js(`${switchOf('Look for ways to help')}.click()`);
    await waitFor(`${switchOf('Look for ways to help')}.getAttribute('aria-checked') === 'false'`);
    assert.equal(demoState.botsFdWork.watch.enabled, false, 'pausing saved to the routine');
    await js(`${switchOf('Look for ways to help')}.click()`);
    await waitFor(`${switchOf('Look for ways to help')}.getAttribute('aria-checked') === 'true'`);
    await js(`${switchOf('Morning note')}.click()`);
    await waitFor(`${switchOf('Morning note')}.getAttribute('aria-checked') === 'false'`);
    assert.equal(demoState.botsFdWork.watch.morning.on, false, 'the morning note is off');
    await js("(() => { const i = document.querySelector('#kc-panel .kp-time'); i.value = '07:30'; i.dispatchEvent(new Event('change', { bubbles: true })); })()");
    await waitFor("document.querySelector('#kc-panel .kp-time').value === '07:30'");
    await delay(300);
    assert.equal(demoState.botsFdWork.watch.morning.time, '07:30', 'the time was saved');
    assert.ok(lane().writes.some(w => w.body.morning_time === '07:30'));
    await js("document.querySelector('#kc-panel .sp-close').click()");
    await waitFor("document.querySelector('#kc-panel').hidden");
    await js("document.querySelector('.kc-details').click()");
    await waitFor("!!document.querySelector('#kc-panel .kp-time') && document.querySelector('#kc-panel .kp-time').value === '07:30'");
    await waitFor(`${switchOf('Morning note')}.getAttribute('aria-checked') === 'false'`, 6000).catch(() => {});
    assert.equal(await js(`${switchOf('Morning note')}.getAttribute('aria-checked')`), 'false', 'the switch survived');
    // Escape closes it and focus returns to the button that opened it.
    await js("document.querySelector('#kc-panel .sp-close').focus()");
    win.webContents.focus();
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });  // a real key press
    await waitFor("document.querySelector('#kc-panel').hidden");
    assert.equal(await js("document.activeElement === document.querySelector('.kc-details')"), true, 'focus is back on Details');

    // -- Settings: the gear in the header, the same panel, every Kip setting in a group -------------------------------------------------------
    assert.equal(await visible('.kc-settings'), 1, 'the gear is in Kip\'s header');
    assert.ok(await js("(() => { const g = document.querySelector('.kc-settings').getBoundingClientRect(), d = document.querySelector('.kc-details').getBoundingClientRect(); return g.right <= d.left + 1 && d.left - g.right <= 8 && Math.abs(g.top - d.top) < 1 && g.width === d.width; })()"), 'the gear sits next to Details');
    assert.equal(await js("document.querySelector('.kc-settings').getAttribute('aria-label')"), 'Kip settings');
    await js("document.querySelector('.kc-settings').click()");
    await waitFor("document.querySelector('#kc-panel[data-view=settings]') && !document.querySelector('#kc-panel').hidden && document.querySelectorAll('#kc-panel .sp-sec').length === 5", 8000);
    await waitFor("document.querySelector('#kp-approval') && !document.querySelector('#kp-approval').disabled", 8000);
    await onePanel('Settings');
    assert.equal(await js("document.querySelector('#kc-panel .sp-title').textContent"), 'Settings');
    assert.equal(await visible('#kc-panel .sp-back'), 1, 'a way back to Details');
    assert.equal(await js("document.querySelector('.kc-settings').getAttribute('aria-pressed') + document.querySelector('.kc-details').getAttribute('aria-pressed')"), 'truefalse');
    assert.deepEqual(await underWindowButtons(js, { delay }), [], 'Kip with settings open: nothing under the Windows window buttons');
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .sp-sec-title')].map(n => n.textContent)"), ['Look', 'Voice and calls', 'Behaviour', 'Notifications and proactive', 'Data and memory']);
    const rowsOf = group => js(`[...[...document.querySelectorAll('#kc-panel .sp-sec')].find(n => n.querySelector('.sp-sec-title').textContent === ${JSON.stringify(group)}).querySelectorAll('.sp-row-title')].map(n => n.textContent)`);
    assert.deepEqual(await rowsOf('Look'), ['Face', 'Name', 'Kip style']);
    assert.deepEqual(await rowsOf('Voice and calls'), ['Speak its replies', 'Voice', 'Call mode', 'Reach me']);
    assert.deepEqual(await rowsOf('Behaviour'), ['Model', 'Asks before acting', 'Reply style', 'Standing instructions', 'Daily limit']);
    assert.deepEqual(await rowsOf('Notifications and proactive'), ['Tell me when it needs me', 'Look for ways to help', 'Morning note', 'Quiet hours', 'Note model', 'Reports to', 'App notifications']);
    assert.deepEqual(await rowsOf('Data and memory'), ['Remember things', 'Memory', 'Accounts it can read', 'Devices', 'Recent activity', 'Safety']);
    // One grid again: every row on one left edge, nothing wider than the panel, no row shorter than 44 px.
    const sgrid = await js(`(() => { const body = document.querySelector('#kc-panel .sp-body'), left = Math.round(body.getBoundingClientRect().left) + 18;
      return { left, rows: [...body.querySelectorAll('.sp-row, .sp-sec-title')].map(n => Math.round(n.getBoundingClientRect().left)), heights: [...body.querySelectorAll('.sp-row')].map(n => Math.round(n.getBoundingClientRect().height)), wide: body.scrollWidth > body.clientWidth,
        tails: [...body.querySelectorAll('.sp-tail')].every(t => t.getBoundingClientRect().right <= body.getBoundingClientRect().right - 17) }; })()`);
    assert.ok(sgrid.rows.every(x => x === sgrid.left), `settings rows share one left edge (${[...new Set(sgrid.rows)].join(', ')} vs ${sgrid.left})`);
    assert.ok(sgrid.heights.every(height => height >= 44), `no settings row is under 44 px (${[...new Set(sgrid.heights)].join(', ')})`);
    assert.equal(sgrid.wide, false, 'nothing in settings is wider than the panel');
    assert.ok(sgrid.tails, 'every control stays inside the panel');
    await capture('desktop-kip-settings');
    const stored = async () => (await call(`/api/agents/${bot.id}`)).body.agent || (await call(`/api/agents/${bot.id}`)).body;
    // A switch shows its new state before the save lands; wait for the bot's record, not the switch.
    const savedAs = async (key, want) => { for (let i = 0; i < 30 && (await stored())[key] !== want; i++) await new Promise(r => setTimeout(r, 200)); return (await stored())[key]; };
    const setSelect = (id, value) => js(`(() => { const s = document.querySelector(${JSON.stringify(id)}); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); return s.value; })()`);
    const settle = () => waitFor("!!document.querySelector('#kp-approval') && !document.querySelector('#kp-approval').disabled", 6000);
    // Each setting saves to the bot's own record, the one the old settings sheet wrote.
    await setSelect('#kp-approval', 'ask'); await settle();
    assert.equal((await stored()).approval_mode, 'ask', 'asks before acting saved');
    await setSelect('#kp-reply-style', 'conversational'); await settle();
    assert.equal((await stored()).reply_style, 'conversational', 'reply style saved');
    await setSelect('#kp-run-cap', '24'); await settle();
    assert.equal((await stored()).daily_run_cap, 24, 'daily limit saved');
    await setSelect('#kp-call-mode', 'local'); await settle();
    assert.equal((await stored()).call_mode, 'local', 'call mode saved');
    const sw = label => `document.querySelector('#kc-panel [role=switch][aria-label="${label}"]')`;
    await js(`${sw('Speak its replies')}.click()`);
    await waitFor(`${sw('Speak its replies')}.getAttribute('aria-checked') === 'true'`, 6000);
    assert.equal(await savedAs('speak_replies', true), true, 'speak its replies saved');
    await js(`${sw('Tell me when it needs me')}.click()`);
    await waitFor(`${sw('Tell me when it needs me')}.getAttribute('aria-checked') === 'false'`, 6000);
    assert.equal(await savedAs('notifications', false), false, 'alerts off saved');
    await js(`${sw('Remember things')}.click()`);
    await waitFor(`${sw('Remember things')}.getAttribute('aria-checked') === 'false'`, 6000);
    assert.equal(await savedAs('memory_enabled', false), false, 'memory off saved');
    // The app-wide Kip style is the Appearance setting itself.
    await setSelect('#kp-style', 'pixel');
    assert.equal(await js("import('/static/js/appearance.js').then(m => m.getAppearance().kip)"), 'pixel', 'Kip style is the Appearance setting');
    await setSelect('#kp-style', 'flat');  // back to the default; Halftone is retired (8d9acf40, 2026-12-18)
    // Settings that live in Details too are the same settings: the daily help switch and the name.
    await js(`${sw('Look for ways to help')}.click()`);
    await waitFor(`${sw('Look for ways to help')}.getAttribute('aria-checked') === 'false'`, 6000);
    assert.equal(demoState.botsFdWork.watch.enabled, false, 'the watch paused from settings');
    await js("document.querySelector('.kc-details').click()");
    await waitFor("document.querySelector('#kc-panel[data-view=details] .kp-ident') && !!document.querySelector('#kc-panel [role=switch][aria-label=\"Look for ways to help\"]')");
    assert.equal(await js(`${sw('Look for ways to help')}.getAttribute('aria-checked')`), 'false', 'Details shows the same switch');
    assert.equal(await js("document.querySelector('.kc-settings').getAttribute('aria-pressed') + document.querySelector('.kc-details').getAttribute('aria-pressed')"), 'falsetrue', 'Details switched the panel over, without a second one');
    await onePanel('Details after settings');
    await js(`${sw('Look for ways to help')}.click()`);
    await waitFor(`${sw('Look for ways to help')}.getAttribute('aria-checked') === 'true'`, 6000);
    await js("document.querySelector('.kc-settings').click()");
    await waitFor("document.querySelector('#kc-panel[data-view=settings]') && document.querySelectorAll('#kc-panel .sp-sec').length === 5");
    assert.equal(await js(`${sw('Look for ways to help')}.getAttribute('aria-checked')`), 'true', 'and settings sees it back on');
    // Back goes to Details; the gear closes the panel from settings.
    await js("document.querySelector('#kc-panel .sp-back').click()");
    await waitFor("!!document.querySelector('#kc-panel[data-view=details] .kp-ident')");
    await js("document.querySelector('.kc-settings').click()");
    await waitFor("!!document.querySelector('#kc-panel[data-view=settings]') && document.querySelectorAll('#kc-panel .sp-sec').length === 5");
    // Standing instructions: a second level, with Back to settings; saved to the bot.
    await js("[...document.querySelectorAll('#kc-panel .sp-row')].find(n => n.querySelector('.sp-row-title').textContent === 'Standing instructions').querySelector('button').click()");
    await waitFor("document.querySelector('#kc-panel[data-view=instructions]') && !!document.querySelector('#kp-soul') && !document.querySelector('#kp-soul').disabled", 8000);
    await onePanel('Standing instructions');
    assert.equal(await js("document.querySelector('#kc-panel .sp-title').textContent"), 'Standing instructions');
    await js("(() => { const t = document.querySelector('#kp-soul'); t.value = t.value + ' Keep it short.'; t.dispatchEvent(new Event('input', { bubbles: true })); })()");
    await waitFor("!document.querySelector('#kc-panel .sp-btn-primary').disabled");
    assert.match(await panelText(), /\d+ \/ 24,000 bytes/);
    await js("document.querySelector('#kc-panel .sp-btn-primary').click()");
    await waitFor("!!document.querySelector('#kc-panel[data-view=settings]')", 8000);
    assert.match((await stored()).soul || '', /Keep it short\.$/, 'standing instructions saved');
    // Memory: the notebook is mounted in the same panel.
    await js("[...document.querySelectorAll('#kc-panel .sp-row')].find(n => n.querySelector('.sp-row-title').textContent === 'Memory').querySelector('button').click()");
    await waitFor("document.querySelector('#kc-panel[data-view=memory]') && !!document.querySelector('#kc-panel [data-memory-root]')", 8000);
    await onePanel('Memory');
    assert.equal(await js("document.querySelector('#kc-panel .sp-title').textContent"), 'Memory');
    await js("document.querySelector('#kc-panel .sp-back').click()");
    await waitFor("!!document.querySelector('#kc-panel[data-view=settings]')");

    // -- Kip's own picture, in the look editor ------------------------------------------------------------------------------------------
    demoState.kipPicture = true;  // the fixture serves a real picture for it
    await js("[...document.querySelectorAll('#kc-panel .sp-row')].find(n => n.querySelector('.sp-row-title').textContent === 'Face').querySelector('button').click()");
    await waitFor("document.querySelector('#kc-panel[data-view=look]') && !!document.querySelector('#kc-panel .kp-pic-file, #kc-panel .kp-picture .sp-btn')", 8000);
    await waitFor("!!document.querySelector('#kc-panel .kp-picture [data-action=upload-picture]')", 8000);
    await onePanel('Look with a picture section');
    assert.equal(await js("document.querySelector('#kc-panel .sp-back').getAttribute('aria-label')"), 'Back');
    const file = (name, type, size) => `new File([new Uint8Array(${size})], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} })`;
    const choose = made => js(`(() => { const input = document.querySelector('#kc-panel .kp-pic-file'), data = new DataTransfer(); data.items.add(${made}); input.files = data.files; input.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    assert.equal(await js("document.querySelector('#kc-panel .kp-pic-file').accept"), 'image/png,image/jpeg,image/webp', 'the file picker offers PNG, JPEG and WebP');
    const uploads = () => js("performance.getEntriesByType('resource').filter(e => /avatar-image$/.test(e.name)).length");
    const before = await uploads();
    // Hostile or wrong input is refused on the page with a sentence, and nothing is sent.
    for (const [name, type, size, words] of [['face.svg', 'image/svg+xml', 200, /PNG, JPEG or WebP/], ['face.gif', 'image/gif', 200, /PNG, JPEG or WebP/], ['face.html', 'text/html', 90, /PNG, JPEG or WebP/],
      ['huge.png', 'image/png', 11 * 1024 * 1024, /larger than 10 MB/], ['empty.png', 'image/png', 0, /empty/]]) {
      await choose(file(name, type, size));
      await waitFor("!!document.querySelector('#kc-panel .kp-picture .sp-note.is-error')");
      assert.match(await js("document.querySelector('#kc-panel .kp-picture .sp-note.is-error').textContent"), words, `${name} is refused`);
      assert.equal(await js("document.querySelectorAll('#kc-panel .kp-pic-stage').length"), 0, `${name} stages nothing`);
    }
    assert.equal(await uploads(), before, 'a refused file is never sent');
    // A good one is staged: crop, preview at three sizes, Save.
    await choose(file('face.png', 'image/png', 90));
    await waitFor("!!document.querySelector('#kc-panel .kp-pic-stage img') && !!document.querySelector('#kc-panel [data-action=save-picture]')", 8000);
    assert.equal(await js("document.querySelectorAll('#kc-panel .kp-pic-size .agent-avatar').length"), 3, 'the preview also shows it small');
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .kp-pic-size .agent-avatar')].map(n => n.getBoundingClientRect().width)"), [64, 44, 22]);
    assert.equal(await js("document.querySelector('#kc-panel .kp-pic-stage img').naturalWidth > 0"), true, 'the picture loads');
    await js("document.querySelector('#kc-panel [data-control=zoom]').value = '2'; document.querySelector('#kc-panel [data-control=zoom]').dispatchEvent(new Event('input', { bubbles: true }))");
    assert.match(await js("document.querySelector('#kc-panel .kp-pic-stage img').style.transform"), /scale\(2\)/, 'zoom crops the preview');
    await js("[...document.querySelectorAll('#kc-panel .kp-pic-shapes [role=radio]')].find(n => n.dataset.value === 'rounded').click()");
    await waitFor("document.querySelector('#kc-panel .kp-pic-stage .agent-avatar-picture').dataset.shape === 'rounded'");
    assert.match(await js("document.querySelector('#kc-panel .kp-pic-stage img').style.transform"), /scale\(2\)/, 'the crop survives a new shape');
    assert.equal((await call('/api/front-desk/companion')).body.picture, null, 'nothing is Kip\'s face until Save');
    await capture('desktop-kip-picture-crop');
    await js("document.querySelector('#kc-panel [data-action=save-picture]').click()");
    await waitFor("(document.querySelector('#kc-panel .kp-picture [data-action=reset-picture]'))", 8000);
    const face = (await call('/api/front-desk/companion')).body.picture;
    assert.ok(face && face.shape === 'rounded' && face.zoom === 2, 'the picture and its crop were saved to this Kip');
    assert.match(face.url, new RegExp(`^/api/agents/${bot.id}/avatar-image/[0-9a-f]{32}$`), 'it is read back only through Kip\'s own record');
    // It is Kip's face everywhere the face shows: the header, the sidebar row, the panel (here) and the Bots home card.
    await waitFor("!!document.querySelector('.rd-kip-row .agent-avatar-picture') && !!document.querySelector('.kc-who .agent-avatar-picture')", 8000);
    for (const where of ['.rd-kip-row .rd-kip-face', '.kc-who .bots-hero-face']) {
      assert.equal(await js(`(() => { const n = document.querySelector(${JSON.stringify(where)} + ' .agent-avatar-picture'); return !!n && n.dataset.shape === 'rounded' && n.getBoundingClientRect().width > 0 && n.querySelector('img').naturalWidth > 0; })()`), true, `${where} shows the picture`);
    }
    // Where Kip's state shows on a picture: dimmed when paused, ringed when it needs you.
    lane().status = 'paused'; lane().needs = 0; await reread();
    await waitFor("document.querySelector('.rd-kip-row .agent-avatar-picture')?.dataset.pose === 'sleeping'", 8000);
    assert.notEqual(await js("getComputedStyle(document.querySelector('.rd-kip-row .agent-avatar-picture img')).filter"), 'none', 'a paused Kip\'s picture is dimmed');
    lane().status = 'needs'; lane().needs = 2; await reread();
    await waitFor("document.querySelector('.rd-kip-row .agent-avatar-picture')?.dataset.pose === 'needs'", 8000);
    assert.notEqual(await js("getComputedStyle(document.querySelector('.rd-kip-row .agent-avatar-picture')).boxShadow"), 'none', 'a Kip that needs you has a gold ring on its picture');
    lane().status = 'idle'; lane().needs = 0; await reread();
    await waitFor("document.querySelector('.rd-kip-row .agent-avatar-picture')?.dataset.pose === 'idle'", 8000);
    await capture('desktop-kip-picture-saved');
    // The Look row in settings and Details says it, and Back returns to settings (where the look editor was opened from).
    await js("document.querySelector('#kc-panel .sp-back').click()");
    await waitFor("!!document.querySelector('#kc-panel[data-view=settings]')");
    assert.match(await panelText(), /FaceA picture, rounded/);
    await js("[...document.querySelectorAll('#kc-panel .sp-row')].find(n => n.querySelector('.sp-row-title').textContent === 'Face').querySelector('button').click()");
    await waitFor("!!document.querySelector('#kc-panel [data-action=reset-picture]')", 8000);
    // Reset to the built-in faces: the drawn look is back, the picture is gone.
    await js("document.querySelector('#kc-panel [data-action=reset-picture]').click()");
    await waitFor("!document.querySelector('#kc-panel [data-action=reset-picture]') && !document.querySelector('.rd-kip-row .agent-avatar-picture')", 8000);
    assert.equal((await call('/api/front-desk/companion')).body.picture, null, 'reset removed the picture');
    assert.ok((await call('/api/front-desk/companion')).body.look, 'and the drawn look is still there');
    assert.equal(await js("document.querySelector('.rd-kip-row .rd-kip-face img').getAttribute('src').startsWith('data:image/svg+xml')"), true, 'the row is back to the drawn Kip');
    demoState.kipPicture = false;
    await js("document.querySelector('#kc-panel .sp-close').click()");
    await waitFor("document.querySelector('#kc-panel').hidden");

    // More > Tasks leaves the chat and offers the way back; a link to the bot page lands on this same page.
    await more(); await pick('Tasks');
    await waitFor("!!document.querySelector('.fd-page-tasks') && !document.querySelector('.fd-page-tasks').hidden && document.querySelector('.fd-page-chat').hidden");
    assert.equal(await visible('.kc-sectionbar'), 1, 'a way back to the chat');
    assert.equal(await js("document.querySelector('.kc-section-title').textContent"), 'Tasks');
    assert.ok(await js("document.querySelector('.kc-sectionbar').getBoundingClientRect().top >= document.querySelector('.kc-head').getBoundingClientRect().bottom - 1"), 'the header does not cover it');
    await js("document.querySelector('.kc-back').click()");
    await waitFor("!document.querySelector('.fd-page-chat').hidden && document.querySelector('.kc-sectionbar').hidden");
    await navigate('botsShell', { agentId: bot.id });
    await waitFor("document.documentElement.dataset.view === 'kip' && !!document.querySelector('.bots-shell.is-companion #chat-input')", 8000);
    assert.equal(await js("document.documentElement.dataset.appMode"), 'kairos', 'a link to the bot page lands on the same Kip page');

    // -- Pictures: Night and Light, desktop -----------------------------------------------------------------------------------------
    await waitFor("document.querySelectorAll('.is-companion .bots-msg').length >= 2", 8000);
    for (const [mode, name] of [['night', 'night'], ['default', 'light']]) {
      await look(mode);
      if (!(await js("document.querySelector('#kc-panel').hidden"))) { await js("document.querySelector('#kc-panel .sp-close').click()"); await waitFor("document.querySelector('#kc-panel').hidden"); }
      await delay(300);
      await capture(`kip-desktop-${name}-chat`);
      await js("document.querySelector('.kc-details').click()");
      await waitFor("!!document.querySelector('#kc-panel[data-view=details] .kp-account')");
      await delay(300);
      await capture(`kip-desktop-${name}-details`);
      await js("document.querySelector('#kc-panel .kp-face').click()");
      await waitFor("document.querySelector('#kc-panel[data-view=picker]') && document.querySelectorAll('#kc-panel .kl-radios .kl-tile').length === 8", 8000);
      await delay(400);
      await capture(`kip-desktop-${name}-picker`);
      await js("document.querySelector('#kc-panel .kl-edit').click()");
      await waitFor("document.querySelector('#kc-panel[data-view=look]') && document.querySelectorAll('#kp-look-tiles .kp-tile img').length > 3", 8000);
      await delay(400);
      await capture(`kip-desktop-${name}-look`);
      await js("document.querySelector('#kc-panel .sp-back').click()");
      await waitFor("!!document.querySelector('#kc-panel[data-view=picker]')");
      await js("document.querySelector('#kc-panel .sp-back').click()");
      await waitFor("!!document.querySelector('#kc-panel[data-view=details] .kp-ident')");
      await js("document.querySelector('#kc-panel .sp-close').click()");
      await waitFor("document.querySelector('#kc-panel').hidden");
    }

    // -- Pictures of settings and of the custom face: Night and Light, at 1440 and 1920 ---------------------------------------------------
    demoState.kipPicture = true;
    const givePicture = async () => {
      const staged = await js(`fetch('/api/agents/${bot.id}/avatar-image', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: new Uint8Array(90) }).then(r => r.json())`);
      await call(`/api/agents/${bot.id}/avatar-image`, 'PUT', { asset_id: staged.asset_id, shape: 'circle', zoom: 1.4, focus_x: 0.5, focus_y: 0.4 });
      await js("document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: { source: 'check' } })), true");
      await reread();
    };
    for (const [width, height] of [[1440, 900], [1920, 1080]]) {
      await win.setContentSize(width, height); await delay(500);
      for (const [mode, name] of [['night', 'night'], ['default', 'light']]) {
        await look(mode);
        await js("document.querySelector('.kc-settings').click()");
        await waitFor("document.querySelector('#kc-panel[data-view=settings]') && !document.querySelector('#kc-panel').hidden && document.querySelectorAll('#kc-panel .sp-sec').length === 5", 8000);
        await waitFor("!!document.querySelector('#kp-approval') && !document.querySelector('#kp-approval').disabled", 8000);
        await delay(300);
        await capture(`kip-settings-${width}-${name}-settings`);
        await givePicture();
        await waitFor("!!document.querySelector('.rd-kip-row .agent-avatar-picture') && !!document.querySelector('.kc-who .agent-avatar-picture')", 8000);
        await js("[...document.querySelectorAll('#kc-panel .sp-row')].find(n => n.querySelector('.sp-row-title').textContent === 'Face').querySelector('button').click()");
        await waitFor("!!document.querySelector('#kc-panel [data-action=reset-picture]') && !!document.querySelector('#kc-panel .kp-pic-stage img')", 8000);
        await js("document.querySelector('#kc-panel .kp-picture').scrollIntoView({ block: 'start' })");
        await delay(500);
        await capture(`kip-settings-${width}-${name}-face-editor`);
        await js("document.querySelector('#kc-panel .sp-back').click()"); await waitFor("!!document.querySelector('#kc-panel[data-view=settings]')");
        await js("document.querySelector('.kc-settings').click()"); await waitFor("document.querySelector('#kc-panel').hidden");
        await delay(300);
        await capture(`kip-settings-${width}-${name}-face-in-page`);
        await js("document.querySelector('.kc-details').click()");
        await waitFor("!!document.querySelector('#kc-panel[data-view=details] .kp-ident .agent-avatar-picture')", 8000);
        await delay(300);
        await capture(`kip-settings-${width}-${name}-face-in-details`);
        await js("document.querySelector('.kc-details').click()"); await waitFor("document.querySelector('#kc-panel').hidden");
        await call(`/api/agents/${bot.id}/avatar-image`, 'PUT', { asset_id: null });
        await js("document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: { source: 'check' } })), true");
        await reread();
        await waitFor("!document.querySelector('.rd-kip-row .agent-avatar-picture')", 8000);
      }
    }
    demoState.kipPicture = false;
    await win.setContentSize(1440, 900); await delay(400);
    await look('night');

    // -- A phone: the drawer row, the page at full width, the panel as a full sheet ---------------------------------------------------
    await win.setContentSize(390, 844); await delay(700);
    assert.equal(await js("document.querySelector('.kc-menu').getClientRects().length > 0"), true, 'the menu button is there on a phone');
    assert.ok(await js("document.documentElement.scrollWidth <= innerWidth + 1"), 'no sideways scroll');
    assert.ok(await js("[...document.querySelectorAll('.kc-head > button')].filter(b => b.getClientRects().length && !b.classList.contains('kc-who')).every(b => b.getBoundingClientRect().width >= 44 && b.getBoundingClientRect().height >= 44)"), '44 px touch targets in the header');
    // A phone: the menu at the left, the four buttons (More, Call, Settings, Details) at the right in one row, then Kip centred under them, face over name.
    assert.deepEqual(await js("[...document.querySelectorAll('.kc-head > button')].filter(b => b.getClientRects().length).map(b => b.getAttribute('aria-label'))"), ['Open menu', 'More', 'Call Sage', 'Kip settings', 'Details'], 'the header on a phone');
    assert.ok(await js("(() => { const head = document.querySelector('.kc-head').getBoundingClientRect(), who = document.querySelector('.kc-who').getBoundingClientRect(), face = document.querySelector('.kc-who .bots-hero-face').getBoundingClientRect(), name = document.querySelector('.kc-name').getBoundingClientRect(); return who.top >= head.bottom - 1 && face.bottom <= name.top + 1 && Math.abs((who.left + who.width / 2) - innerWidth / 2) <= 1 && Math.abs((face.left + face.width / 2) - (name.left + name.width / 2)) <= 1.5 && face.width >= 52; })()"), 'Kip is centred under the header row, the face over its name');
    assert.ok(await js("(() => { const c = document.querySelector('.chat-input-bar').getBoundingClientRect(); return c.bottom <= innerHeight && c.top > 0 && c.left >= 0 && c.right <= innerWidth; })()"), 'the prompt bar is on screen');
    assert.ok(await js("[...document.querySelectorAll('.chat-input-bar #overflow-plus-btn, .chat-input-bar #chat-send')].every(b => b.getBoundingClientRect().width >= 44 && b.getBoundingClientRect().height >= 44)"), '44 px targets in the bar');
    assert.equal(await visible('.chat-input-bar #chat-mic'), 0, 'Dictate is in the + menu on a phone, as in Chats');
    for (const [mode, name] of [['night', 'night'], ['default', 'light']]) {
      await look(mode);
      await capture(`kip-phone-${name}-chat`);
      await js("document.querySelector('.kc-details').click()");
      await waitFor("!!document.querySelector('#kc-panel[data-view=details] .kp-account')");
      assert.deepEqual(await js("(() => { const r = document.querySelector('#kc-panel').getBoundingClientRect(); return [r.left, r.top, r.width >= innerWidth - 1, r.height >= innerHeight - 1]; })()"), [0, 0, true, true], 'the panel is a full sheet');
      assert.equal(await js("document.querySelector('#kc-panel .sp-body').scrollWidth > document.querySelector('#kc-panel .sp-body').clientWidth"), false, 'nothing is wider than the sheet');
      await delay(300);
      await capture(`kip-phone-${name}-details`);
      await js("document.querySelector('#kc-panel .kp-face').click()");
      await waitFor("document.querySelector('#kc-panel[data-view=picker]') && document.querySelectorAll('#kc-panel .kl-radios .kl-tile').length === 8", 8000);
      await delay(400);
      await capture(`kip-phone-${name}-picker`);
      await js("document.querySelector('#kc-panel .kl-edit').click()");
      await waitFor("document.querySelector('#kc-panel[data-view=look]') && document.querySelectorAll('#kp-look-tiles .kp-tile img').length > 3", 8000);
      await delay(400);
      await capture(`kip-phone-${name}-look`);
      await js("document.querySelector('#kc-panel .sp-back').click()");
      await waitFor("!!document.querySelector('#kc-panel[data-view=picker]')");
      await js("document.querySelector('#kc-panel .sp-back').click()");
      await waitFor("!!document.querySelector('#kc-panel[data-view=details] .kp-ident')");
      await js("document.querySelector('#kc-panel .sp-close').click()");
      await waitFor("document.querySelector('#kc-panel').hidden");
    }
    await look('night');
    // The drawer: Kip's row is as tall as the others, its face in their icon column, its name on their text edge.
    await js("document.querySelector('.kc-menu').click()");
    await waitFor("document.documentElement.classList.contains('ms-drawer-open')");
    await delay(500);
    assert.equal(await js("document.querySelector('.ms-drawer-row[data-drawer=kip] .ms-drawer-label').textContent"), 'Sage');
    assert.equal(await js("document.querySelector('.ms-drawer-row[data-drawer=kip]').getAttribute('aria-current')"), 'page');
    const drawer = await js(`[...document.querySelectorAll('.ms-drawer-row')].filter(n => n.getClientRects().length && n.querySelector('.ms-drawer-label')).slice(0, 5).map(row => { const mark = (row.querySelector('.ms-drawer-face, .agent-avatar') || row.querySelector('svg')).getBoundingClientRect();
      return { id: row.dataset.drawer, height: Math.round(row.getBoundingClientRect().height), icon: Math.round(mark.left + mark.width / 2), text: Math.round(row.querySelector('.ms-drawer-label').getBoundingClientRect().left) }; })`);
    const kipDrawer = drawer.find(row => row.id === 'kip'), other = drawer.find(row => row.id !== 'kip');
    assert.ok(kipDrawer && other, 'the drawer lists Kip beside the other rows');
    assert.equal(kipDrawer.height, other.height, 'the drawer row is as tall as the others');
    assert.ok(Math.abs(kipDrawer.icon - other.icon) <= 1, `the face sits in the drawer's icon column (${kipDrawer.icon} vs ${other.icon})`);
    assert.ok(Math.abs(kipDrawer.text - other.text) <= 1, `the name sits on the drawer's text edge (${kipDrawer.text} vs ${other.text})`);
    await capture('mobile-kip-drawer');
    await win.setContentSize(1440, 900); await delay(400);
    await js("import('/static/js/mobileSidebar.js').then(m => m.closeDrawer?.())"); await delay(300);
    // A limit that is reached is one quiet line above the prompt bar, never a loose banner over the chat.
    assert.equal(await visible('.is-companion .bots-chat-notices'), 0, 'nothing to say, no line');
    await js("window.__kipLimit = true");
    await navigate('home'); await delay(200);
    await js("document.querySelector('.rd-kip-row').click()");
    // The limit reading redraws its pill when it arrives, and the page it replaced leaves a moment later: wait for one settled page.
    await waitFor("document.querySelectorAll('.bots-shell.is-companion').length === 1 && !!document.querySelector('.is-companion .bots-chat-notices .bots-limit-pill') && !!document.querySelector('.is-companion #chat-input')", 10000);
    await delay(400);
    assert.equal(await js("document.querySelector('.is-companion .bots-limit-pill').textContent"), 'Codex: limit reached');
    assert.deepEqual(await js(`(() => { const line = document.querySelector('.is-companion .bots-limit-pill').closest('.bots-chat-notices'), bar = document.querySelector('.chat-input-bar').getBoundingClientRect(), box = line.getBoundingClientRect(), pill = getComputedStyle(line.querySelector('.bots-limit-pill'));
      return [box.height <= 28, box.bottom <= bar.top + 1, bar.top - box.bottom < 12, Math.round(box.left) === Math.round(bar.left), pill.backgroundColor, pill.borderTopWidth]; })()`), [true, true, true, true, 'rgba(0, 0, 0, 0)', '0px'], 'one plain line, on the left edge of the prompt bar, directly above it');
    assert.equal(await js("document.querySelectorAll('.is-companion .bots-chat-toolbar:not([hidden]), .is-companion .kc-head .bots-limit').length"), 0, 'and nowhere else');
    await capture('desktop-kip-limit');
    await js("window.__kipLimit = false");
    await require('./kip-looks-flow.cjs')({ js, waitFor, delay, win, capture, demoState, call, visible, look, reread });
    await require('./kip-access-flow.cjs')({ js, waitFor, delay, win, capture, demoState, call, visible, look, reread, navigate });
    await require('./kip-full-access-flow.cjs')({ js, waitFor, delay, win, capture, demoState, call, look });
    // Last, because a turn then runs: typing wakes Send, and sending adds a bubble.
    await js("(() => { const i = document.querySelector('#chat-input'); i.focus(); i.value = 'Move the sync to 4'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
    await waitFor("!document.querySelector('#chat-send').disabled");
    await js("document.querySelector('#chat-send').click()");
    await waitFor("[...document.querySelectorAll('.is-companion .bots-msg.user')].some(n => n.textContent.includes('Move the sync to 4'))", 8000);
    await waitFor("document.querySelector('#chat-send').dataset.mode !== 'stop'", 15000).catch(() => {});
    await require('./draft-keep-flow.cjs')({ js, waitFor, delay, navigate, demoState });

  } catch (error) {
    await capture('kip-failure').catch(() => {});  // the page as it was, before the clean-up below reloads it
    throw error;
  } finally {
    await win.setContentSize(1440, 900);
    await look('night').catch(() => {});  // the look every check starts from
    await win.loadURL(base).catch(() => {});
    await waitFor("!!document.querySelector('.nc-cards')").catch(() => {});
    await restore();
  }
};
