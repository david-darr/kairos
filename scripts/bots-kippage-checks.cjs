// Kip's page as designed (2.4.0, Designs/Kip "Kairos Kip", host feature kip_page: the companion record's page.designed).
// Run: node scripts/run-electron-test.cjs ui-smoke --bots-kippage-only
//   Page:    the face (52 px) floats at the top centre with its name in a pill; one 720 px column; Kip's bubbles left, yours gold right.
//   Notices: a gold card with a tile, the kind, the time, a thin gold line, the body and up to three buttons (the first one gold).
//   Work:    one outlined line that opens the right side card (steps, the result, Reply about this).
//   A call:  one "Call ended" card on your side; Transcript opens the transcript in the side card.
// Pictures: Night and Parchment, the page, the work card and the transcript card.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

module.exports = async ({ js, waitFor, delay, win, capture, demoState, base }) => {
  const NOW = Math.floor(Date.now() / 1000);
  const TASK = { id: 'kt1', title: 'Compare three venues for the offsite', state: 'ready_for_review', next_step: '', turn_count: 3, thread_id: 'kt1-thread',
    created_at: NOW - 900, updated_at: NOW - 780 };
  // Kip's conversation starts empty (2026-12-19): in a full run, earlier Bots checks (bots-fdbot) left rows in the same front-desk
  // thread (its id is the same each run), and seed() adds to a thread, so this page showed four notice cards for its two.
  const restore = await isolateBotsCheck({ js, demoState }, { botsFdBot: undefined, botsChat: undefined,
    botsFdWork: { tasks: [TASK,
      { id: 'kt2', title: 'Inbox sweep', state: 'working', bot_name: 'Scout', turn_count: 1, created_at: NOW - 360, updated_at: NOW - 60 },
      { id: 'kt3', title: 'Orbit launch page', state: 'needs_input', bot_name: 'Builder', turn_count: 2, created_at: NOW - 1800, updated_at: NOW - 300 }], up_next: [], coming_up: [], log: [], watch: { state: 'idle', enabled: true, last_check_at: NOW - 600, last_result: 'ok' },
      reports: { kt1: { updates: [
        { kind: 'update', text: 'Read the three venue pages', at: NOW - 880 },
        { kind: 'update', text: 'Checked dates against your calendar', at: NOW - 840 },
        { kind: 'update', text: 'The lake house fits all 14 people on the 12th and costs the least.', at: NOW - 780 }] } } } });
  const call = (route, method = 'GET', body) => js(`fetch(${JSON.stringify(route)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' },
    body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  const reread = () => js("import('/static/js/kipCompanion.js').then(m => m.refreshCompanion()).then(() => true)");
  const look = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)} }))`); await delay(400); };
  const style = (selector, props) => js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) return null; const cs = getComputedStyle(n);
    return Object.fromEntries(${JSON.stringify(props)}.map(p => [p, cs[p]])); })()`);
  try {
    demoState.botsLive = true;
    win.setContentSize(1440, 900);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    assert.equal((await call('/api/front-desk/ensure', 'POST', {})).status, 200);
    demoState.botsFdBot.page = { designed: true, notices: true, reminders: true, contact_rules: true, prep_status: true };
    // K1 and the owner's Reach me rules (2.4.0 audit gaps): Kip's pause reason and "Last checked", and the two switches.
    demoState.botsFdBot.prepStatus = { checked_at: NOW - 300, paused: 'Quiet hours: notes wait until they end.' };
    demoState.botsFdBot.contactRules = { sms: false, urgent_call: false };
    demoState.botsFdBot.today = { date_label: 'Friday', sections: [
      { id: 'needs', label: 'Needs you', rows: [{ id: 'm1', text: 'Mara asked for the launch date', note: '', actions: [{ kind: 'draft', label: 'Draft a reply', arg: 'm1' }] }], more: 0, empty: 'Nothing needs you right now.' },
      { id: 'day', label: 'Your day', rows: [{ id: 'event:e1', text: '10:30, Launch check-in', note: 'Video call', actions: [{ kind: 'open_url', label: 'Join', arg: 'https://meet.example.com/x' }] }], more: 0, empty: 'No more meetings today.' },
      { id: 'mail', label: 'Important emails', rows: [], more: 0, empty: 'No important emails right now.' },
      { id: 'routines', label: 'Routines', rows: [], more: 0, empty: '' }, { id: 'ideas', label: 'Ideas', rows: [], more: 0, empty: '' }], tabs: [] };
    demoState.botsFdBot.make = { items: [{ id: 'design:d1', kind: 'document', title: 'Weekly update', updated_at: NOW - 600, open: { tab: 'design', id: 'd1' } },
      { id: 'design:d2', kind: 'table', title: 'Venue options', updated_at: NOW - 90000, open: { tab: 'design', id: 'd2' } }], making: [] };
    demoState.botsFdBot.notices = [{ key: 'n1', kind: 'needs', label: 'Needs you', title: 'Mara is waiting on the launch date', time_label: '9:41', unread: true },
      { key: 'n2', kind: 'reminder', label: 'Reminder', title: 'Call the venue', time_label: 'yesterday', unread: false }];
    demoState.botsFdBot.reminders = [{ id: 'rem_a', title: 'Launch check-in', due_at: NOW + 900, repeat: 'none', when_label: '10:15 · today', status: 'open' }];
    assert.equal((await call('/api/front-desk/companion', 'POST', { name: 'Juniper' })).status, 200);
    assert.equal((await call('/api/front-desk/onboarding', 'POST', { action: 'skip_all' })).status, 200, 'setup is done: the dock may show');
    const main = (await call('/api/front-desk/companion')).body.main_thread_id;
    require('./fixtures/bots-chat-backend.cjs').latest.seed(main, [
      { role: 'assistant', kind: 'fd_card', type: 'fd_card', fd_kind: 'reminder', fd_key: 'reminder:r1', fd_status: 'open', ts: NOW - 5400,
        fd_data: { title: 'Call the dentist back', when_label: 'Now', lines: ['They asked you to confirm Thursday.'], reminder_id: 'r1' } },
      { role: 'user', content: 'Can you compare the three venues for the offsite?', ts: NOW - 960 },
      { role: 'assistant', content: 'On it. I will read each one and check the dates against your calendar.', ts: NOW - 950 },
      { role: 'assistant', kind: 'fd_card', type: 'fd_card', fd_kind: 'task_link', fd_key: 'task:kt1', fd_status: 'open', ts: NOW - 940, fd_data: { task_id: 'kt1' } },
      { role: 'assistant', content: 'We talked about the venues. You will look at the lake house this weekend, and I will hold the 12th until Monday.', ts: NOW - 600,
        call_summary_id: 'call1', call_details: { seconds: 71, transcript: 'You: Which one is best?\nJuniper: The lake house. It fits everyone on the 12th.' } },
      { role: 'assistant', kind: 'fd_card', type: 'fd_card', fd_kind: 'checkin', fd_key: 'checkin:c1', fd_status: 'open', ts: NOW - 120,
        fd_data: { title: 'Dana replied about the venue', lines: ['She can do the 12th and asked whether 14 people is final.'] } }]);
    await reread();
    await waitFor("!!document.querySelector('#rd-primary .rd-kip-row:not([hidden])')");
    // A bot's page loads kip-page.css first (its Routines list and Its computer are Kip's cards, botsShell.js): Kip's page must still
    // put its own sheets after the companion's (views/kip.js designedAfterCompanion), or the old page's rules win.
    await js("import('/static/js/botsUi.js').then(m => m.loadBotsCss('/static/css/kip-page.css')).then(() => true)");
    await js("document.querySelector('.rd-kip-row').click()");
    await waitFor("!!document.querySelector('.bots-shell.is-companion.is-designed #chat-input')", 10000);
    await waitFor("document.querySelectorAll('.is-designed .kn-card').length === 2 && !!document.querySelector('.is-designed .kw-line') && !!document.querySelector('.is-designed .kc-call-card')", 10000);
    await delay(500);
    assert.ok(await js("[...document.styleSheets].some(s => /kip-page\\.css/.test(s.href || ''))"), 'the designed page loads its stylesheet');

    // -- The face: 72 px (David, 2026-12-18), centred at the top, its name in a pill under it, over the chats' top blur.
    const face = await js(`(() => { const who = document.querySelector('.is-designed .kc-who'), face = who.querySelector('.bots-hero-face').getBoundingClientRect(), pill = document.querySelector('.is-designed .kc-name'),
      page = document.querySelector('.is-designed .bots-page').getBoundingClientRect(), p = pill.getBoundingClientRect(), ps = getComputedStyle(pill);
      return { size: Math.round(face.width), centre: Math.abs(face.left + face.width / 2 - (page.left + page.width / 2)), gap: Math.round(p.top - face.bottom), pillH: Math.round(p.height),
        pillRadius: ps.borderRadius, pillFont: ps.fontSize + ' ' + ps.fontWeight, blur: Math.round(document.querySelector('.is-designed .top-blur-layer')?.getBoundingClientRect().height || 0), whoZ: Number(getComputedStyle(who).zIndex) }; })()`);
    assert.equal(face.size, 72, 'the face is 72 px');
    // The gap under the top bar as the Kip boards draw it (Main: the face 10 px under the bar, the pill 6 px under the face), at 1440 and
    // 1920, and hovering the face paints nothing but the face and its pill (David, 2026-12-18: "way too much" space, and a square box on hover).
    const top = () => js(`(() => { const who = document.querySelector('.is-designed .kc-who'), f = who.querySelector('.bots-hero-face').getBoundingClientRect(),
      bar = document.querySelector('.is-designed .kc-head').getBoundingClientRect(), cs = getComputedStyle(who);
      return { bar: Math.round(bar.bottom), face: Math.round(f.top - bar.bottom), margin: cs.marginTop, padding: cs.padding }; })()`);
    // As the desktop app lays it out (the header is the window's top bar: kip-companion.css :root.electron-shell), which this window is not.
    const shellClass = !(await js("document.documentElement.classList.contains('electron-shell')"));
    if (shellClass) { await js("document.documentElement.classList.add('electron-shell')"); await delay(300); }
    const at1440 = await top();
    const hoverAt = await js("(() => { const r = document.querySelector('.is-designed .kc-who .bots-hero-face').getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()");
    win.webContents.sendInputEvent({ type: 'mouseMove', x: hoverAt[0], y: hoverAt[1] }); await delay(350);
    const hover = await js(`(() => { const who = document.querySelector('.is-designed .kc-who'), keep = [who.querySelector('.bots-hero-face'), who.querySelector('.kc-name')].map(n => n.getBoundingClientRect());
      const inside = r => keep.some(k => r.left >= k.left - 1 && r.right <= k.right + 1 && r.top >= k.top - 1 && r.bottom <= k.bottom + 1);
      const painted = n => { const cs = getComputedStyle(n), m = cs.backgroundColor.match(/[\\d.]+/g) || []; return (m.length === 4 ? Number(m[3]) > 0 : m.length === 3) || cs.backgroundImage !== 'none'; };
      const extra = [who, ...who.querySelectorAll('*')].filter(n => n.getClientRects().length && painted(n) && !inside(n.getBoundingClientRect())).map(n => n.className.baseVal ?? n.className);
      return { hovered: who.matches(':hover'), extra, bg: getComputedStyle(who).backgroundColor }; })()`);
    await capture('kippage-face-hover');
    // The picture of the bug, for the report: the companion's sheet last (the order a bot page's card left), hovered; then the fix puts it back.
    await js("(() => { const l = [...document.querySelectorAll('link[rel=stylesheet]')].find(n => n.getAttribute('href') === '/static/css/kip-companion.css'); document.head.append(l); return true; })()"); await delay(600);
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 5, y: 600 }); await delay(100);
    const wrongAt = await js("(() => { const r = document.querySelector('.is-designed .kc-who .bots-hero-face').getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()");
    win.webContents.sendInputEvent({ type: 'mouseMove', x: wrongAt[0], y: wrongAt[1] }); await delay(350);
    await capture('kippage-face-hover-wrong-order');
    const wrong = await top();
    assert.ok(await js("import('/static/js/views/kip.js').then(m => m.designedAfterCompanion())"), 'the fix finds the designed sheets out of order and moves them'); await delay(300);
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 5, y: 600 });
    win.setContentSize(1920, 1080); await delay(500);
    const at1920 = await top();
    win.setContentSize(1440, 900);
    if (shellClass) await js("document.documentElement.classList.remove('electron-shell')");
    await delay(500);
    assert.ok(wrong.face > 10, `out of order, the face drops lower (${JSON.stringify(wrong)})`);
    assert.equal(at1440.face, 10, `the face sits 10 px under the top bar, as drawn (1440: ${JSON.stringify(at1440)})`);
    assert.equal(at1920.face, 10, `the same at 1920 (${JSON.stringify(at1920)})`);
    assert.equal(at1440.margin, '0px'); assert.equal(at1440.padding, '0px', 'the face button adds no room of its own');
    assert.ok(hover.hovered, 'the pointer is on Kip'); assert.deepEqual(hover.extra, [], `hovering Kip paints nothing beyond the face and pill (${JSON.stringify(hover)})`);
    assert.ok(face.centre <= 1.5, `the face is centred (${face.centre})`);
    assert.ok(face.gap >= 5 && face.gap <= 7, `the name pill sits 6 px under the face (${face.gap})`);
    assert.equal(face.pillH, 28); assert.equal(face.pillRadius, '12px'); assert.equal(face.pillFont, '14.5px 600');
    assert.ok(face.blur >= 40, `the conversation blurs under the top bar as a chat's does (${face.blur})`); assert.ok(face.whoZ > 40, 'Kip sits over the blur and the bar');

    // -- A call (kipCall.js, the kc-* boards): the stage, the keys and Type instead at their sizes; minimised, the call floats.
    assert.equal(await js("[...document.querySelectorAll('.is-designed .kcl-head-key')].filter(b => b.offsetParent).length"), 0, 'no call keys in the header before a call');
    const stage = await js(`(async () => {
      const { mountKipCall } = await import('/static/js/kipCall.js');
      const page = document.querySelector('.is-designed .bots-page'), shell = page.closest('.bots-shell');
      const call = mountKipCall({ page, name: () => 'Juniper', face: size => Object.assign(document.createElement('span'), { style: 'display:block;width:' + size + 'px;height:' + size + 'px' }),
        controls: () => ({ toggleMic() {}, toggleVoice() {}, hangup() {}, send: () => true, stop() {} }), onChange: (on, min) => shell.classList.toggle('is-calling', on && !min) });
      call.surface.update({ active: true, state: 'listening' }); call.surface.update({ active: true, state: 'speaking', busy: true }); call.surface.reply('Sure. The venue changed to East Hall.');
      await new Promise(done => setTimeout(done, 450));  // the stage's arrival (kcl-in) has finished
      const root = [...document.querySelectorAll('.kcl')].at(-1), box = sel => { const r = root.querySelector(sel).getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
      const out = { state: root.dataset.state, status: root.querySelector('.kcl-status').textContent, words: root.querySelector('.kcl-words').textContent, ring: box('.kcl-ring'), end: box('.kcl-end'),
        type: box('.kcl-type'), group: box('.kcl-group'), stop: !root.querySelector('.kcl-chip').hidden, heads: [...document.querySelectorAll('.kcl-head-key')].filter(b => b.offsetParent).length,
        convo: getComputedStyle(document.querySelector('.is-designed .bots-secwrap')).opacity };
      call.minimise(true);
      await new Promise(done => setTimeout(done, 450));  // the pill's arrival (kcl-pill-in, .36 s) has finished
      const pill = [...document.querySelectorAll('.kcl-pill')].at(-1).getBoundingClientRect();
      out.pill = [Math.round(pill.height), Math.round(page.getBoundingClientRect().right - pill.right)]; out.after = shell.classList.contains('is-calling');
      call.dispose(); shell.classList.remove('is-calling');
      return out; })()`);
    assert.equal(stage.state, 'speaking'); assert.match(stage.status, /^Juniper is speaking · 0:0\d$/); assert.equal(stage.words, '“The venue changed to East Hall.”', 'the last sentence, quoted');
    assert.deepEqual(stage.ring, [150, 150], 'Kip at 128 px with room round it, no circle'); assert.deepEqual(stage.end, [104, 44]); assert.deepEqual(stage.type, [680, 48]); assert.equal(stage.group[1], 44);
    assert.ok(stage.stop, 'Stop while Kip speaks'); assert.equal(stage.heads, 2, 'Open the chat and Live captions in the header'); assert.equal(stage.convo, '0', 'the conversation steps aside');
    assert.deepEqual(stage.pill, [44, 64], 'minimised: the call floats 64 px from the right'); assert.equal(stage.after, false, 'minimised: the conversation is back');
    // Kip's face is centred with translate, so the press effect (a transform) never moves it from under the pointer.
    assert.equal(await js("getComputedStyle(document.querySelector('.kc-who')).transform"), 'none', 'kc-who: no transform of its own');
    // The call outlives the page (another tab takes the view): its pill floats over the window, and the page takes it back.
    const away = await js(`(async () => {
      const m = await import('/static/js/kipCall.js'), T = m._testing;
      const host = Object.assign(document.createElement('div'), { className: 'is-designed' }), page = document.createElement('div'); host.append(page); document.body.append(host);
      const face = size => Object.assign(document.createElement('span'), { style: 'display:block;width:' + size + 'px;height:' + size + 'px' });
      const first = m.mountKipCall({ page, name: () => 'Juniper', face, controls: () => null });
      const controls = { isActive: () => true, snapshot: () => ({ active: true }), toggleMic() {}, toggleVoice() {}, hangup() {} };
      T.live.call = { button: document.createElement('button'), controls, dispose() {} };
      T.proxy.update({ active: true, state: 'listening', startedAt: Date.now() - 65000 });
      first.dispose();
      const pill = document.querySelector('.kcl-away .kcl-pill'), floating = !!pill && !pill.hidden;
      const again = m.mountKipCall({ page, name: () => 'Juniper', face, controls: () => null });
      const out = { setupCard: T.proxy.setupCard === true, floating, back: !page.querySelector('.kcl').hidden, clock: page.querySelector('.kcl-status').textContent, gone: !document.querySelector('.kcl-away') };
      controls.isActive = () => false; controls.snapshot = () => ({ active: false });
      T.proxy.update({ active: false, state: 'idle' }); out.ended = page.querySelector('.kcl').hidden;
      again.dispose(); host.remove(); T.live.call = null; T.live.last = null;
      return out; })()`);
    assert.ok(away.setupCard, 'what stops a call is the call setup card, never the old call screen');
    assert.ok(away.floating, 'another tab: the call floats as its pill'); assert.ok(away.back && away.gone, 'back on Kip: the page has the call again, the pill goes');
    assert.equal(away.clock, 'Listening · 1:05', 'the clock is the call\'s own'); assert.ok(away.ended, 'the call ends: the stage goes');
    // The page's own call (David, 2026-12-18: "no UI change" on Call): what the engine for Kip's agent sends (kipCall.js
    // kipCallEngine's surface, the slot of Kip's agent id) reaches the stage on Kip's page, and the call is published to the
    // desktop app's floating window, which shows it when the window loses focus (electron/call-float.js `wanted`).
    const real = await js(`(async () => {
      const m = await import('/static/js/kipCall.js'), shell = document.querySelector('.is-designed.bots-shell, .bots-shell.is-designed');
      const slot = m._slot(shell.dataset.agentId), root = shell.querySelector('.kcl');
      const sent = [], asks = [], desk = { publish: s => sent.push(s), bubble() {}, onAsk: fn => asks.push(fn) };
      m.connectKipCallShell(desk);
      let hungUp = false;
      const controls = { isActive: () => true, snapshot: () => ({ active: true }), toggleMic() {}, toggleVoice() {}, hangup() { hungUp = true; }, send: () => true, stop() {} };
      slot.live.call = { button: document.createElement('button'), controls, dispose() {} };
      slot.proxy.update({ active: true, state: 'listening', startedAt: Date.now() });
      await new Promise(done => setTimeout(done, 450));
      const out = { agent: shell.dataset.agentId, onPage: !!root && !root.hidden, isCalling: shell.classList.contains('is-calling'), published: sent.at(-1) || null };
      out.hangup = asks.length ? await asks.at(-1)('hangup') : null; out.hungUp = hungUp;
      controls.isActive = () => false; controls.snapshot = () => ({ active: false });
      slot.proxy.update({ active: false, state: 'idle' }); out.endPublished = sent.at(-1)?.active === false; out.gone = root.hidden;
      slot.live.call = null; slot.live.last = null;
      if (window.jarvis?.callFloat) m.connectKipCallShell(window.jarvis.callFloat);
      return out; })()`);
    assert.ok(real.agent, 'Kip\'s page carries its agent id');
    assert.ok(real.onPage && real.isCalling, `Call on Kip's page: the stage takes the page (${JSON.stringify(real)})`);
    assert.deepEqual(real.published && [real.published.active, real.published.state], [true, 'listening'], 'the call is published to the floating window outside the app');
    assert.ok(real.hangup === true && real.hungUp, 'End in the floating window ends Kip\'s call'); assert.ok(real.endPublished && real.gone, 'the call ends: the floating window and the stage go');

    // -- Bubbles: Kip's on the left (12 px corner, 15/1.6), yours gold on the right; one 720 px column.
    const bot = await style('.is-designed .bots-msg.bot:not(.is-call-ended) .bots-msg-bubble', ['borderRadius', 'fontSize', 'lineHeight', 'paddingTop', 'paddingLeft', 'borderTopWidth']);
    assert.deepEqual(bot, { borderRadius: '12px', fontSize: '15px', lineHeight: '24px', paddingTop: '12px', paddingLeft: '16px', borderTopWidth: '1px' }, "Kip's bubble");
    const mine = await style('.is-designed .bots-msg.user .bots-msg-bubble', ['borderRadius', 'fontSize', 'paddingTop', 'paddingLeft', 'color']);
    assert.equal(mine.borderRadius, '12px'); assert.equal(mine.paddingTop, '10px'); assert.equal(mine.paddingLeft, '16px');
    assert.ok(await js(`(() => { const a = document.querySelector('.is-designed .bots-msg.user').getBoundingClientRect(), b = document.querySelector('.is-designed .bots-msg.bot:not(.is-call-ended)').getBoundingClientRect(); return a.right > b.right && b.left < a.left; })()`), 'yours on the right, Kip\'s on the left');
    const column = await js("Math.round(document.querySelector('.is-designed .is-companion-chat .bots-log').getBoundingClientRect().width)");
    assert.ok(column <= 760, `one 720 px column (${column})`);

    // -- Notices: the gold card.
    const kinds = await js("[...document.querySelectorAll('.is-designed .kn-card')].map(n => [n.dataset.notice, n.querySelector('.kn-kind').textContent])");
    assert.deepEqual(kinds.map(k => k[0]), ['reminder', 'update'], 'a reminder and an update');
    const card = await js(`(() => { const n = document.querySelector('.is-designed .kn-card'), cs = getComputedStyle(n), head = getComputedStyle(n.querySelector('.kn-head')), tile = n.querySelector('.kn-tile').getBoundingClientRect();
      const buttons = [...n.querySelectorAll('.bots-btn')].filter(b => b.getClientRects().length).map(b => ({ text: b.textContent.trim(), primary: b.classList.contains('primary'), h: Math.round(b.getBoundingClientRect().height) }));
      return { radius: cs.borderRadius, border: cs.borderTopWidth, headPad: head.paddingTop + ' ' + head.paddingLeft, headLine: head.borderBottomWidth, tile: Math.round(tile.width), buttons }; })()`);
    assert.equal(card.radius, '12px'); assert.equal(card.border, '1px'); assert.equal(card.headPad, '10px 14px'); assert.equal(card.headLine, '1px'); assert.equal(card.tile, 24);
    assert.ok(card.buttons.length >= 1 && card.buttons.length <= 3, `at most three buttons (${JSON.stringify(card.buttons)})`);
    assert.ok(card.buttons[0].primary && card.buttons.slice(1).every(b => !b.primary), 'the first button is the gold one, only it');
    assert.ok(card.buttons.every(b => b.h === 30), 'buttons are 30 px');
    assert.ok(card.buttons.some(b => b.text === 'In 10 minutes') && card.buttons.some(b => b.text === 'Done'), 'a reminder has In 10 minutes and Done');

    // -- A call that ended: one card on your side.
    assert.equal(await js("document.querySelector('.is-designed .kc-call-head').textContent"), '1:11 · Call ended');
    assert.ok(await js("(() => { const c = document.querySelector('.is-designed .kc-call-card').getBoundingClientRect(), log = document.querySelector('.is-designed .bots-log').getBoundingClientRect(); return log.right - c.right < 40; })()"), 'on your side');

    // -- Work: one line, then the side card.
    await waitFor("document.querySelector('.is-designed .kw-line .kw-title').textContent === 'Compare three venues for the offsite'", 8000);
    assert.equal(await js("document.querySelector('.is-designed .kw-line .kw-who').textContent"), 'Juniper · done');
    assert.equal(await js("Math.round(document.querySelector('.is-designed .kw-line').getBoundingClientRect().height)"), 36);

    // -- The dock: at the page's right edge, centred; the face with the count of running things, a mark per piece of work.
    await waitFor("!document.querySelector('.is-designed .kd-dock').hidden && document.querySelectorAll('.is-designed .kd-mark').length === 3", 8000);
    const dock = await js(`(() => { const d = document.querySelector('.is-designed .kd-card').getBoundingClientRect(), page = document.querySelector('.is-designed .bots-page').getBoundingClientRect(),
      log = document.querySelector('.is-designed .bots-log'), edge = log.getBoundingClientRect().right - parseFloat(getComputedStyle(log).paddingRight);
      return { right: Math.round(page.right - d.right), middle: Math.abs((d.top + d.bottom) / 2 - (page.top + page.bottom) / 2), clear: d.left - edge,
        count: document.querySelector('.kd-count')?.textContent, marks: [...document.querySelectorAll('.kd-mark')].map(m => m.dataset.status) }; })()`);
    assert.equal(dock.right, 8, 'the dock sits 8 px from the page edge'); assert.ok(dock.middle <= 2, `centred (${dock.middle})`);
    assert.ok(dock.clear >= 0, `it never covers the column (${dock.clear})`);
    assert.equal(dock.count, '2', 'the count is what is running or waiting on you');
    assert.deepEqual(dock.marks.sort(), ['done', 'needs', 'working']);
    await js("document.querySelector('.kd-face').click()");
    await waitFor("!document.querySelector('.kd-menu').hidden");
    assert.deepEqual(await js("[...document.querySelectorAll('.kd-row')].map(r => [r.querySelector('.kd-row-title').textContent, r.querySelector('.kd-row-who').textContent, r.querySelector('.kd-row-tail').textContent])"),
      [['Inbox sweep', 'Scout', '6 min'], ['Orbit launch page', 'Builder', 'Needs you'], ['Compare three venues for the offsite', 'Juniper', 'Done']]);
    await look('night'); await capture('kippage-dock-night'); await look('default'); await capture('kippage-dock-parchment');
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); document.querySelector('.kd-row').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await waitFor("document.querySelector('.kd-menu').hidden");
    // Under 700 px of page width the dock hides.
    win.setContentSize(900, 900); await delay(500);
    assert.ok(await js("document.querySelector('.is-designed .kd-dock').hidden"), 'no dock on a narrow page');
    win.setContentSize(1440, 900); await delay(500);

    await look('night'); await capture('kippage-night'); await look('default'); await capture('kippage-parchment');

    await js("document.querySelector('.is-designed .kw-line').click()");
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'work' && !document.querySelector('#kc-panel .kw-result').hidden", 8000);
    assert.equal(await js("document.querySelectorAll('#kc-panel .kw-steps li').length"), 2, 'the steps before the result');
    assert.match(await js("document.querySelector('#kc-panel .kw-result-text').textContent"), /lake house/);
    assert.ok(await js("(() => { const d = document.querySelector('.kd-dock'); if (d.hidden) return true; const log = document.querySelector('.is-designed .bots-log'); return d.getBoundingClientRect().left >= log.getBoundingClientRect().right - parseFloat(getComputedStyle(log).paddingRight); })()"), 'with the side card open the dock never covers the column');
    assert.ok(await js("!!document.querySelector('#kc-panel .kw-reply-field[placeholder=\"Reply about this\"]')"));
    await look('night'); await capture('kippage-work-night'); await look('default'); await capture('kippage-work-parchment');

    await js("document.querySelector('.is-designed .kc-call-link').click()");
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'transcript'", 8000);
    assert.match(await js("document.querySelector('#kc-panel').textContent"), /The lake house\. It fits everyone/);
    await look('night'); await capture('kippage-transcript-night'); await look('default'); await capture('kippage-transcript-parchment');
    // -- Today in the side card: Needs you, Reminders (+ and Done), Your day, Important emails; the card as tall as its content, centred.
    await js("document.querySelector('.bots-hero-more').click()"); await waitFor("!!document.querySelector('[role=menu] [role=menuitem]')");
    await js("[...document.querySelectorAll('[role=menu] [role=menuitem]')].find(n => n.textContent.trim() === 'Today').click()");
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'today' && !!document.querySelector('#kc-panel .kt-row[data-reminder-id]')", 8000);
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .kt-section h3')].map(n => n.textContent)"), ['Needs you', 'Reminders', 'Your day', 'Important emails']);
    assert.equal(await js("document.querySelector('#kc-panel [data-section=day] .kt-btn').textContent"), 'Join');
    const side = await js(`(() => { const p = document.querySelector('#kc-panel').getBoundingClientRect(), shell = document.querySelector('.bots-shell').getBoundingClientRect(), cs = getComputedStyle(document.querySelector('#kc-panel'));
      return { width: Math.round(p.width), right: Math.round(shell.right - p.right), radius: cs.borderRadius, middle: Math.abs((p.top + p.bottom) / 2 - (shell.top + shell.bottom) / 2), short: p.height < shell.height - 40 }; })()`);
    assert.equal(side.width, 360); assert.equal(side.right, 20, 'the side card floats 20 px from the edge'); assert.equal(side.radius, '12px');
    // Centred together with the dock's row under it (52 px): the card sits half that above the middle.
    assert.ok(side.short && side.middle <= 28, `as tall as its content and centred (${JSON.stringify(side)})`);
    await look('night'); await capture('kippage-today-night'); await look('default'); await capture('kippage-today-parchment');
    await js("document.querySelector('#kc-panel .kt-plus').click()");
    await waitFor("!!document.querySelector('#kc-panel .kt-new') && document.activeElement === document.querySelector('#kc-panel .kt-new-title')");
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .kt-chips > *')].map(n => (n.querySelector('.kt-chip') || n).value || (n.querySelector('.kt-chip') || n).textContent)").then(v => [v[0], v[2]]), ['Today', 'Never repeats']);
    await js("(() => { const f = document.querySelector('#kc-panel .kt-new-title'); f.value = 'Send the press kit'; f.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    await look('night'); await capture('kippage-newreminder-night'); await look('default'); await capture('kippage-newreminder-parchment');
    await js("document.querySelector('#kc-panel .kt-new .is-primary').click()");
    await waitFor("!document.querySelector('#kc-panel .kt-new') && document.querySelectorAll('#kc-panel .kt-row[data-reminder-id]').length === 2", 8000);
    const saved = demoState.botsFdBot.writes.filter(w => w.route === '/api/front-desk/reminders' && w.method === 'POST').at(-1);
    assert.equal(saved.body.title, 'Send the press kit'); assert.equal(saved.body.repeat, 'none'); assert.match(saved.body.when, /^\d{4}-\d\d-\d\d \d\d:00$/);
    await js("document.querySelector('#kc-panel .kt-row[data-reminder-id=rem_a] .kt-btn').click()");
    await waitFor("!document.querySelector('#kc-panel .kt-row[data-reminder-id=rem_a]')");
    // -- Details: the face, name and status; Call and Email; Kip's browser and computer; What I can see; Devices; Recent activity behind See.
    await js("document.querySelector('.kc-details').click()");
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'details' && !!document.querySelector('#kc-panel .kd2-ident')", 8000);
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .kd2-reach-btn')].map(b => b.textContent.trim())"), ['Call', 'Email'], 'Call and Email only');
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .kd2-head')].map(n => n.textContent)"), ['What I can see', 'Devices']);
    assert.ok(await js("[...document.querySelectorAll('#kc-panel .kd2-title')].map(n => n.textContent).join('|')").then(t => /Juniper's browser\|Juniper's computer/.test(t)));
    assert.equal(await js("document.querySelectorAll('#kc-panel #kp-name, #kc-panel #kp-model').length"), 0, 'the name and model are in Settings, not Details');
    assert.equal(await js("Math.round(document.querySelector('#kc-panel .kd2-face').getBoundingClientRect().width)"), 60);
    assert.equal(await js("document.querySelector('#kc-panel .kd2-last')?.textContent"), 'Last checked 5 minutes ago', "Details says when Kip last checked");
    assert.equal(await js("document.querySelector('#kc-panel .kd2-paused')?.textContent"), 'Quiet hours: notes wait until they end.', "Details says why Kip is paused");
    await look('night'); await capture('kippage-details-night'); await look('default'); await capture('kippage-details-parchment');
    await js("document.querySelector('#kc-panel .kd2-row[aria-label=\"See recent activity\"]').click()");
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'activity' && !document.querySelector('#kc-panel .sp-back').hidden");
    await js("document.querySelector('#kc-panel .sp-back').click()");
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'details'");
    // -- Settings: six lines with their values, then "Kip is on"; a line opens its group as a card with Back.
    await js("document.querySelector('.kc-settings').click()");
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'settings' && document.querySelectorAll('#kc-panel .ks-list > .ks-row').length === 6", 8000);
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .ks-list .ks-title')].map(n => n.textContent)"), ['Look', 'Model', 'Voice and calls', 'Behaviour', 'Notices and reminders', 'Memory and data']);
    assert.match(await js("document.querySelector('#kc-panel .ks-power').textContent"), /Juniper is on\s*Off: it answers, but picks up no scheduled work/);
    await look('night'); await capture('kippage-settings-night'); await look('default'); await capture('kippage-settings-parchment');
    const openGroup = async (title, view) => {
      await js(`[...document.querySelectorAll('#kc-panel .ks-list > .ks-row')].find(n => n.querySelector('.ks-title').textContent === ${JSON.stringify(title)}).click()`);
      await waitFor(`document.querySelector('#kc-panel')?.dataset.view === ${JSON.stringify(view)} && !document.querySelector('#kc-panel .sp-back').hidden`, 8000);
    };
    const back = async view => { await js("document.querySelector('#kc-panel .sp-back').click()"); await waitFor(`document.querySelector('#kc-panel')?.dataset.view === ${JSON.stringify(view)}`); };
    await openGroup('Behaviour', 'set-behaviour');
    await js("document.querySelector('#kc-panel .ks-row.is-action').click()");
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'set-asks'");
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .ks-pick .ks-title')].map(n => n.textContent)"), ['Full access', 'Auto', 'Ask first', 'Edits', 'Custom'], 'the five choices');
    assert.equal(await js("document.querySelectorAll('#kc-panel .ks-pick .ks-detail').length"), 5, 'each with one line of what it means');
    await look('night'); await capture('kippage-asks-night');
    await back('set-behaviour'); await back('settings');
    for (const [title, view] of [['Voice and calls', 'set-voice'], ['Notices and reminders', 'set-notify'], ['Memory and data', 'set-data'], ['Model', 'set-model']]) {
      await openGroup(title, view);
      await delay(300);
      await capture(`kippage-${view}-night`);
      if (view === 'set-notify') {
        // K1 in Settings: the same pause reason and "Last checked" under Look for ways to help.
        const status = await js("[...document.querySelectorAll('#kc-panel .ks-row')].find(n => n.querySelector('.ks-title')?.textContent === 'Last checked')?.textContent");
        assert.match(status, /Last checked\s*Quiet hours: notes wait until they end\.\s*5 minutes ago/, 'Settings shows the pause reason and Last checked');
        // The owner's rule editor: Reach me opens its own card with the two switches, off by default; each is saved by the owner's own route.
        await js("[...document.querySelectorAll('#kc-panel .ks-row')].find(n => n.querySelector('.ks-title')?.textContent === 'Reach me').click()");
        await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'set-reach' && document.querySelectorAll('#kc-panel .sp-switch').length === 2", 8000);
        assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .ks-title')].map(n => n.textContent).slice(0, 4)"), ['In the app', 'Private texts', 'One urgent call', 'Choose the ways']);
        assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .sp-switch')].map(n => n.getAttribute('aria-checked'))"), ['false', 'false']);
        assert.match(await js("document.querySelector('#kc-panel').textContent"), /The urgent call is off: Kip never calls\./);
        await js("document.querySelector('#kc-panel .sp-switch[aria-label=\"Private texts\"]').click()");
        await waitFor("document.querySelector('#kc-panel .sp-switch[aria-label=\"Private texts\"]')?.getAttribute('aria-checked') === 'true'", 8000);
        assert.match(await js("document.querySelector('#kc-panel').textContent"), /by a private text first/);
        assert.deepEqual(demoState.botsFdBot.writes.filter(w => w.route === '/api/front-desk/contact-rules').at(-1).body, { sms: true });
        await look('night'); await capture('kippage-reach-rules-night'); await look('default'); await capture('kippage-reach-rules-parchment');
        await back('set-notify');
      }
      await back('settings');
    }
    // Kip's own look: Settings > Look > Edit look has every new part, and each 3D material draws a real 3D Kip that turns
    // (David, 2026-12-18: Codex's styles "for Bots and Kip", "make sure all the new 3d styles work perfectly").
    {
      await js(`[...document.querySelectorAll('#kc-panel .ks-list > .ks-row')].find(n => n.querySelector('.ks-title').textContent === 'Look').click()`);
      await delay(600);
      // Look opens the ready looks (Classic, Scholar, ...); the pencil on the current look opens the parts editor.
      await js(`document.querySelector('#kc-panel [data-action="edit-look"]').click()`);
      await waitFor("!!document.querySelector('#kc-panel .kp-tabs')", 15000);
      const counts = {};
      for (const tab of ['shape', 'eyes', 'glasses', 'extra', 'texture']) {
        await js(`document.querySelector('#kc-panel .kp-tab[data-value="${tab}"]').click()`); await delay(300);
        counts[tab] = await js("document.querySelectorAll('#kc-panel .kp-tiles .kp-tile').length");
      }
      assert.deepEqual(counts, { shape: 18, eyes: 11, glasses: 8, extra: 16, texture: 12 }, "Kip's look has every new part");
      let fellBack = 0;
      await js("document.addEventListener('kip-fallback', () => (window.__kipFallback2 = (window.__kipFallback2 || 0) + 1), true); true");
      for (const material of ['soft3d', 'fluffy', 'clay', 'glass', 'plush']) {
        await js(`document.querySelector('#kc-panel .kp-tiles .kp-tile[data-value="${material}"]').click()`);
        await waitFor(`document.querySelector('#kc-panel .kp-look-preview canvas.kip-model')?.style.display === 'block'`, 15000);
        await delay(900);
        const drawn = await js(`(() => { const c = document.querySelector('#kc-panel .kp-look-preview canvas.kip-model'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
          let ink = 0; const tones = new Set(); for (let i = 3; i < d.length; i += 28) if (d[i] > 200) { ink++; tones.add((d[i - 3] >> 4) + ',' + (d[i - 2] >> 4) + ',' + (d[i - 1] >> 4)); } return ink > 200 && tones.size > 12; })()`);
        assert.equal(drawn, true, `Kip in ${material} draws in 3D`);
        await capture(`kippage-look-3d-${material}-night`);
      }
      fellBack = await js('window.__kipFallback2 || 0');
      assert.equal(fellBack, 0, "no 3D Kip fell back to flat");
      // Back leaves the editor unsaved (to the looks, then Details); Settings opens again from there.
      for (let i = 0; i < 4 && await js("!document.querySelector('#kc-panel .sp-back')?.hidden"); i++) {
        await js("document.querySelector('#kc-panel .sp-back').click(); true"); await delay(500);
      }
      if (await js("document.querySelector('#kc-panel')?.dataset.view") !== 'settings') await js("document.querySelector('.kc-settings').click()");
      await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'settings'", 8000);
    }
    await openGroup('Memory and data', 'set-data');
    await js("[...document.querySelectorAll('#kc-panel .ks-row.is-action')].find(n => /Safety/.test(n.textContent)).click()");
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'set-safety' && /Not available yet|Stop everything/.test(document.querySelector('#kc-panel').textContent)");
    assert.ok(await js("!!document.querySelector('#kc-panel .ks-danger-btn')"), 'Stop everything is a red Stop');
    await capture('kippage-safety-night');
    // -- Under More: Tasks, Make, Inbox and Routines open as side cards.
    const more = async label => {
      await js("document.querySelector('.bots-hero-more').click()");
      await waitFor(`[...document.querySelectorAll('[role=menuitem]:not(.kd-dock *)')].some(n => n.textContent.trim().startsWith(${JSON.stringify(label)}))`);
      await js(`[...document.querySelectorAll('[role=menuitem]:not(.kd-dock *)')].find(n => n.textContent.trim().startsWith(${JSON.stringify(label)})).click()`);
    };
    await more('Tasks');
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'tasks' && document.querySelectorAll('#kc-panel .km-row[data-task-id]').length >= 3", 8000);
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .km-head')].map(n => n.textContent)"), ['Open', 'Done today']);
    assert.ok((await js("[...document.querySelectorAll('#kc-panel .km-tail')].map(n => n.textContent)")).includes('Ready for review'));
    await capture('kippage-tasks-night');
    await more('Make');
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'make' && document.querySelectorAll('#kc-panel .km-row[data-make-id]').length === 2", 8000);
    assert.match(await js("document.querySelector('#kc-panel .km-row .km-detail').textContent"), /^Document · today /);
    await capture('kippage-make-night');
    await more('Inbox');
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'inbox' && document.querySelectorAll('#kc-panel .km-row[data-key]').length === 2", 8000)
      .catch(async error => { throw new Error(`${error.message}; the card showed: ${await js("document.querySelector('#kc-panel')?.dataset.view + ' | ' + document.querySelector('#kc-panel .sp-body')?.innerText")}`); });
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .km-filter')].map(n => n.textContent)"), ['All', 'Needs you', 'Reminders', 'Ideas']);
    assert.equal(await js("document.querySelectorAll('#kc-panel .km-tile.is-unread').length"), 1, 'the unread notice has the gold tile');
    await js("[...document.querySelectorAll('#kc-panel .km-filter')][2].click()");
    await waitFor("document.querySelectorAll('#kc-panel .km-row[data-key]').length === 1");
    await capture('kippage-inbox-night');
    await more('Routines');
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'routines' && !!document.querySelector('#kc-panel .km-new')", 8000);
    await capture('kippage-routines-night');
    await more('Access');
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'access' && !!document.querySelector('#kc-panel .kd2-add')", 8000);
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .kd2-head')].map(n => n.textContent)"), ['This computer', 'Safety']);
    assert.match(await js("document.querySelector('#kc-panel .ks-pill.is-action')?.getAttribute('aria-label') || ''"), /^Files and apps: /, 'Files and apps shows Asks before acting');
    await capture('kippage-access-night');
    await look('night');
  } finally {
    await restore();
  }
};
