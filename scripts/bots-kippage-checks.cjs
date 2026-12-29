// Kip's page as designed (2.4.0, Designs/Kip "Kairos Kip", host feature kip_page: the companion record's page.designed).
// Run: node scripts/run-electron-test.cjs ui-smoke --bots-kippage-only
//   Page:    the face (52 px) floats at the top centre with its name in a pill; one 720 px column; Kip's bubbles left, yours gold right.
//   Notices: a gold card with a tile, the kind, the time, a thin gold line, the body and up to three buttons (the first one gold).
//   Work:    one outlined line that opens the right side card (steps, the result, Reply about this).
//   A call:  one "Call ended" card on your side; Transcript opens the transcript in the side card.
// Pictures: Night and Parchment, the page, the work card and the transcript card.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

// Every word a person can read, by the font the page asks for: what is neither the design's (Jost, Cormorant Garamond for titles) nor
// code. A list of "font | element | words", empty when all is right (David: the design font everywhere).
const FONTS = `() => { const out = new Set(), code = 'code, pre, kbd, samp, .katex', own = /^["']?(Jost|Cormorant Garamond)\\b/i, mono = /mono|consolas|cascadia code/i;
  const read = (n, words) => { if (!n || !words || n.closest(code)) return; const cs = getComputedStyle(n), r = n.getBoundingClientRect(); if (!n.getClientRects().length || r.width < 2 || r.height < 2 || cs.visibility === 'hidden') return;
    const first = cs.fontFamily.split(',')[0]; if (!own.test(first) && !mono.test(first)) out.add([first, n.tagName.toLowerCase() + (typeof n.className === 'string' && n.className ? '.' + n.className.trim().split(/\\s+/).join('.') : ''), words.slice(0, 40)].join(' | ')); };
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let t; (t = walk.nextNode());) if (/[\\p{L}\\d]/u.test(t.data)) read(t.parentElement, t.data.trim());
  for (const n of document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea, select')) read(n, n.value || n.placeholder);
  return [...out]; }`;

// Every line that still says "Kip" to a person who gave him another name: text, labels and placeholders. What names the feature stays: his
// settings' own title, "Your Kip", and Kip style (the drawing on Kairos's own pages).
const KIPS = `() => { const out = new Set(), keep = /Your Kip|Kip settings|Kip style|every Kip/g, shown = n => n?.getClientRects().length && getComputedStyle(n).visibility !== 'hidden';
  const read = (n, words) => { if (words && /\\bKip\\b/.test(words.replace(keep, '')) && shown(n)) out.add(words.trim().slice(0, 120)); };
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let t; (t = walk.nextNode());) read(t.parentElement, t.data);
  for (const n of document.querySelectorAll('[aria-label], [title], [placeholder]')) if (!n.closest('kairos-mascot')) for (const a of ['aria-label', 'title', 'placeholder']) read(n, n.getAttribute(a));
  return [...out]; }`;
// The longest name allowed, in one piece: a line that carries it wraps and is never cut.
const LONG = 'Juniperwintergreenofthenorthernlakeshore';

module.exports = async ({ js, waitFor, delay, win, capture: take, demoState, base }) => {
  // Each picture's page has its fonts read too; the place each stray one was first seen at (asserted at the end, all at once).
  const strays = new Map(), stray = (list, place) => list.forEach(f => strays.has(f) || strays.set(f, place));
  const kips = new Map();
  const capture = async name => { await take(name); stray(await js(`(${FONTS})()`), name); (await js(`(${KIPS})()`)).forEach(l => kips.has(l) || kips.set(l, name)); };
  const rename = async name => { await js(`fetch('/api/front-desk/companion', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '${name}' }) }).then(() => document.dispatchEvent(new CustomEvent('kairos:kip-changed')))`); };
  const whole = selector => js(`(() => { const n = document.querySelector('${selector}'), s = getComputedStyle(n), r = n.getBoundingClientRect(), t = document.createRange(); t.selectNodeContents(n); const w = t.getBoundingClientRect(); return { words: n.textContent, inside: n.scrollWidth <= n.clientWidth + 1 && w.right <= r.right + 1 && w.right <= innerWidth, cut: s.textOverflow === 'ellipsis' }; })()`);
  const NOW = Math.floor(Date.now() / 1000);
  const TASK = { id: 'kt1', title: 'Compare three venues for the offsite', state: 'ready_for_review', next_step: '', turn_count: 3, thread_id: 'kt1-thread',
    created_at: NOW - 900, updated_at: NOW - 780 };
  // Kip's conversation starts empty (2026-12-19): in a full run, earlier Bots checks (bots-fdbot) left rows in the same front-desk
  // thread (its id is the same each run), and seed() adds to a thread, so this page showed four notice cards for its two.
  // So do his approvals: bots-kip-checks.cjs lowers the same Kip, and raising him again is the desktop app's own confirmation.
  const restore = await isolateBotsCheck({ js, demoState }, { botsFdBot: undefined, botsChat: undefined, botsApprovals: undefined,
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
      out.fonts = (${FONTS})();
      call.minimise(true);
      await new Promise(done => setTimeout(done, 450));  // the conversation is back
      localStorage.removeItem('kairos:call-float:inside'); call.float()?.refit();
      const pill = document.querySelector('.chat-call-float-row').getBoundingClientRect();
      out.pill = [Math.round(pill.height), Math.round(page.getBoundingClientRect().right - pill.right)]; out.after = shell.classList.contains('is-calling');
      call.dispose(); shell.classList.remove('is-calling');
      return out; })()`);
    stray(stage.fonts, 'the call'); assert.equal(stage.state, 'speaking'); assert.match(stage.status, /^Juniper is speaking · 0:0\d$/); assert.equal(stage.words, '“The venue changed to East Hall.”', 'the last sentence, quoted');
    assert.deepEqual(stage.ring, [150, 150], 'Kip at 128 px with room round it, no circle'); assert.deepEqual(stage.end, [104, 44]); assert.deepEqual(stage.type, [680, 48]); assert.equal(stage.group[1], 44);
    assert.ok(stage.stop, 'Stop while Kip speaks'); assert.equal(stage.heads, 2, 'Open the chat and Live captions in the header'); assert.equal(stage.convo, '0', 'the conversation steps aside');
    assert.deepEqual(stage.pill, [40, 64], 'minimised: the one floating call, 64 px from the right'); assert.equal(stage.after, false, 'minimised: the conversation is back');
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
      const floating = !!document.querySelector('.chat-call-float');
      const again = m.mountKipCall({ page, name: () => 'Juniper', face, controls: () => null });
      const out = { setupCard: T.proxy.setupCard === true, floating, back: !page.querySelector('.kcl').hidden, clock: page.querySelector('.kcl-status').textContent, gone: !document.querySelector('.chat-call-float') };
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
    // The menu's title carries his name, also one of 40 letters without a break: it wraps, and nothing is cut.
    assert.equal(await js("document.querySelector('.kd-menu-head').textContent"), 'Juniper has going');
    assert.deepEqual(await js("[document.querySelector('.kd-menu').getAttribute('aria-label'), document.querySelector('.kd-card').getAttribute('aria-label')]"), ['Juniper has going', 'What Juniper has going']);
    await rename(LONG);
    await js(`document.querySelector('.kd-menu').hidden && document.querySelector('.kd-face').click()`);
    await js("document.dispatchEvent(new CustomEvent('kairos:frontdesk-finished'))");
    await waitFor("/lakeshore/.test(document.querySelector('.kd-menu-head')?.textContent || '')", 40000);
    assert.deepEqual(await whole('.kd-menu-head'), { words: `${LONG} has going`, inside: true, cut: false });
    await capture('kippage-dock-long-name');
    await rename('Juniper');
    await js("document.dispatchEvent(new CustomEvent('kairos:frontdesk-finished'))");
    await waitFor("document.querySelector('.kd-menu-head')?.textContent === 'Juniper has going'", 40000);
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
    // Decision cards (kip_contact_intents): the exact words, who gets them and what happens, first in Today.
    demoState.botsFdBot.decisions = [
      { id: 'ap_text', title: 'Text Sam about the launch time', preview: 'The launch call moved to 10:30. Can you still make it?', recipients: ['+1 555 0100'], effects: ['Sends one text message'], state: 'open', expires_at: NOW + 3600 },
      { id: 'ap_call', title: 'Call you about the venue', preview: 'The venue needs an answer before 5 pm.', recipients: ['you'], effects: ['Rings your phone once'], state: 'open', expires_at: NOW + 3600 }];
    demoState.botsFdBot.decisionNames = { '+1 555 0100': 'Sam Ortiz' };
    const openToday = async () => {
      await js("document.querySelector('.bots-hero-more').click()"); await waitFor("!!document.querySelector('[role=menu] [role=menuitem]')");
      await js("[...document.querySelectorAll('[role=menu] [role=menuitem]')].find(n => n.textContent.trim() === 'Today').click()");
    };
    await js("document.querySelector('.kc-details').click()"); await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'details'");
    await openToday();
    await waitFor("document.querySelectorAll('#kc-panel .kt-ask').length === 2", 8000);
    assert.equal(await js("document.querySelector('#kc-panel .kt-section h3').textContent"), 'Waiting for your yes', 'cards come first');
    assert.equal(await js("document.querySelector('#kc-panel .kt-ask-preview').textContent"), 'The launch call moved to 10:30. Can you still make it?');
    assert.equal(await js("document.querySelector('#kc-panel .kt-ask-to').textContent"), 'To Sam Ortiz \u00b7\u00a0+1\u00a0555\u00a00100', 'the name sits beside the number');
    assert.equal(await js("[...document.querySelectorAll('#kc-panel .kt-ask')].every(n => n.scrollWidth <= n.clientWidth + 1)"), true, 'the cards fit the side card');
    await look('night'); await capture('kippage-decision-night'); await look('default'); await capture('kippage-decision-parchment');
    win.setContentSize(700, 900); await delay(600);
    assert.equal(await js("[...document.querySelectorAll('.kt-ask')].every(n => n.scrollWidth <= n.clientWidth + 1) && document.documentElement.scrollWidth <= innerWidth + 1"), true, 'a narrow window: the cards fit');
    await capture('kippage-decision-narrow');
    win.setContentSize(1440, 900); await delay(600);
    if (!await js("!!document.querySelector('#kc-panel .kt-ask')")) { await openToday(); await waitFor("document.querySelectorAll('#kc-panel .kt-ask').length === 2", 8000); }
    await js("document.querySelector('#kc-panel [data-decision-id=ap_text] .is-gold').click()");
    await waitFor("document.querySelector('#kc-panel [data-decision-id=ap_text] .kt-ask-result')?.textContent === 'Approved.'");
    const sent = demoState.botsFdBot.writes.filter(w => w.route === '/api/front-desk/decisions/ap_text').at(-1);
    assert.deepEqual(sent.body, { approve: true, preview: 'The launch call moved to 10:30. Can you still make it?', recipients: ['+1 555 0100'] }, 'approval sends back what was on screen');
    await js("[...document.querySelectorAll('#kc-panel [data-decision-id=ap_call] .ds-btn')].find(b => b.textContent === 'Decline').click()");
    await waitFor("document.querySelector('#kc-panel [data-decision-id=ap_call] .kt-ask-result')?.textContent === 'Declined. Nothing was sent.'");
    delete demoState.botsFdBot.decisions;
    // Prepared for you (kip_private_prep; kipPrepared.js): what Kip got ready and kept private. Nothing is sent from here.
    const at = h => { const d = new Date(); d.setHours(h, 0, 0, 0); return Math.floor(d / 1000) + 86400; };
    demoState.botsFdBot.prepared = [
      { id: 'p_slots', kind: 'slots', state: 'ready', title: 'Design review and Dentist overlap', due_at: at(10), lines: ['Two open times:'], slots: [{ label: 'Thu 24 Dec, 14:00\u201315:00' }, { label: 'Mon 28 Dec, 09:00\u201310:00' }] },
      { id: 'p_brief', kind: 'brief', state: 'ready', title: 'Brief: Venue walk-through', due_at: at(11), lines: [{ text: 'When: Thu 24 Dec, 11:00', uncertain: false }, { text: 'Agenda: none was shared with the invitation', uncertain: false }, { text: 'Possibly related: Floor plan v2', uncertain: true }] },
      { id: 'p_reply', kind: 'reply', state: 'ready', title: 'Which day suits you for the tasting?', due_at: at(12), summary: 'The caterer asks for a day next week.', draft: 'Hello,\n\nTuesday afternoon works for us. Could we say 3 pm?\n\nThank you' },
      { id: 'p_none', kind: 'reply', state: 'reminder', title: 'Can you confirm the headcount?', lines: ['Unanswered: Can you confirm the headcount?', 'Juniper could not prepare a reply; open the thread to answer.'] }];
    demoState.botsFdBot.dryRun = { held: null, channel: 'app' };
    await js("document.querySelector('.kc-details').click()"); await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'details'");
    await openToday(); await waitFor("document.querySelectorAll('#kc-panel .kt-prep-host').length === 4", 8000);
    assert.equal(await js("document.querySelector('#kc-panel .kt-section h3').textContent"), 'Prepared for you', 'with nothing waiting for a yes it comes first');
    const prepOpen = async id => { await js(`document.querySelector('#kc-panel [data-prepared-id=${id}] .kt-btn').click()`); await waitFor(`!!document.querySelector('#kc-panel [data-prepared-id=${id}] .kt-prep')`); };
    await look('night'); await capture('kippage-prepared-list-night');
    await prepOpen('p_reply');
    assert.match(await js("document.querySelector('#kc-panel [data-prepared-id=p_reply] .kt-ask-preview').textContent"), /Tuesday afternoon works/);
    assert.match(await js("document.querySelector('#kc-panel [data-prepared-id=p_reply]').textContent"), /Nothing was sent\./);
    assert.doesNotMatch(await js("document.querySelector('#kc-panel [data-prepared-id=p_reply]').textContent"), /reach out|cannot yet/, 'one line about sending is enough');
    await prepOpen('p_brief');
    assert.equal(await js("document.querySelectorAll('#kc-panel [data-prepared-id=p_brief] .is-unsure').length"), 1, 'what is not certain says so');
    assert.equal(await js("[...document.querySelectorAll('#kc-panel .kt-prep')].every(n => n.scrollWidth <= n.clientWidth + 1)"), true, 'the cards fit the side card');
    assert.deepEqual(await js("[...new Set([...document.querySelectorAll('#kc-panel .kt-prep .ds-btn')].map(b => b.textContent))]"), ['Close', 'Copy', 'Done'], 'nothing here can send');
    await capture('kippage-prepared-night'); await look('default'); await capture('kippage-prepared-parchment');
    await js("[...document.querySelectorAll('#kc-panel [data-prepared-id=p_brief] .ds-btn')].find(b => b.textContent === 'Close').click()");
    await waitFor("!!document.querySelector('#kc-panel [data-prepared-id=p_brief] .kt-row')");
    await js("document.querySelector('#kc-panel [data-prepared-id=p_reply] .is-gold').click()");
    await waitFor("document.querySelectorAll('#kc-panel .kt-prep-host').length === 3");
    assert.equal(demoState.botsFdBot.writes.at(-1).route, '/api/front-desk/prepared/p_reply/done', 'Done puts it away, and that is all');
    delete demoState.botsFdBot.prepared; delete demoState.botsFdBot.dryRun;
    // The steps above take a while: "Last checked 5 minutes ago" is counted from now again.
    demoState.botsFdBot.prepStatus.checked_at = Math.floor(Date.now() / 1000) - 300;
    // -- Details: the face, name and status; Call and Email; Kip's browser and computer; What I can see; Devices; Recent activity behind See.
    const change = (action, more) => call('/api/bot-automation-changes/__fixture/apply', 'POST', { action, bot_id: 'kip', thread_id: main, ...more }).then(r => r.body);
    const made = await change('create', { name: 'Friday tidy' }), changed = await change('create', { name: 'Morning brief' });
    await change('update', { target_id: changed.target_id, patch: { run_time: '07:30' } });   // someone changed it afterwards
    demoState.botsFdBot.panel = { activity: [{ at: NOW - 300, text: `${made.summary} (you asked)`, undo: made.id, undo_state: 'can' },
      { at: NOW - 600, text: `${changed.summary} (its own idea)`, undo: changed.id, undo_state: 'can' }, { at: NOW - 900, text: 'Checked your day. Nothing new.' },
      { at: NOW - 90000, text: 'Changed routine "Weekly recap". (from a routine)', undo: 'gone-1', undo_state: 'undone' },
      { at: NOW - 900000, text: 'Added routine "Old brief": every day at 08:00. (you asked)', undo: 'gone-2', undo_state: 'expired' }] };
    await js("document.querySelector('.kc-details').click()");
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'details' && !!document.querySelector('#kc-panel .kd2-ident')", 8000);
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .kd2-reach-btn')].map(b => b.textContent.trim())"), ['Call', 'Email'], 'Call and Email only');
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .kd2-head')].map(n => n.textContent)"), ['What I can see', 'Devices']);
    assert.ok(await js("[...document.querySelectorAll('#kc-panel .kd2-title')].map(n => n.textContent).join('|')").then(t => /Juniper's browser\|Juniper's computer/.test(t)));
    assert.equal(await js("document.querySelectorAll('#kc-panel #kp-name, #kc-panel #kp-model').length"), 0, 'the name and model are in Settings, not Details');
    assert.equal(await js("Math.round(document.querySelector('#kc-panel .kd2-face').getBoundingClientRect().width)"), 60);
    assert.match(await js("document.querySelector('#kc-panel .kd2-last')?.textContent || ''"), /^Last checked [5-8] minutes ago$/, "Details says when Kip last checked");
    assert.equal(await js("document.querySelector('#kc-panel .kd2-paused')?.textContent"), 'Quiet hours: notes wait until they end.', "Details says why Kip is paused");
    await look('night'); await capture('kippage-details-night'); await look('default'); await capture('kippage-details-parchment');
    // "Let Kip look, not touch": the sheet to choose what Kip may read, opened from Details.
    await js("document.querySelector('#kc-panel .kd2-empty').click()");
    await waitFor("!!document.querySelector('.kip-access-dialog .ka-card-head h3')?.getClientRects().length", 8000); await delay(400);
    await look('night'); await capture('kippage-sheet-night'); await look('default'); await capture('kippage-sheet-parchment');
    await js("document.querySelector('.kip-access-dialog .ka-done').click()");
    await waitFor("!document.querySelector('.kip-access-dialog') && !!document.querySelector('#kc-panel .kd2-row[aria-label=\"See recent activity\"]')", 8000);
    await js("document.querySelector('#kc-panel .kd2-row[aria-label=\"See recent activity\"]').click()");
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'activity' && !document.querySelector('#kc-panel .sp-back').hidden");
    // Undo on a change that has a receipt (host feature kip_activity_undo): can undo, undone, too late, and a refusal that touches nothing.
    await waitFor("document.querySelectorAll('#kc-panel .kp-act.has-undo').length === 4");
    const undoLines = () => js("[...document.querySelectorAll('#kc-panel .kp-act.has-undo')].map(n => [n.dataset.undo, n.querySelector('.kp-act-undo, .kp-act-state').textContent])");
    assert.deepEqual(await undoLines(), [['can', 'Undo'], ['can', 'Undo'], ['undone', 'Undone'], ['expired', 'Too late to undo']]);
    assert.equal(await js("document.querySelectorAll('#kc-panel .kp-act:not(.has-undo) .kp-act-undo').length"), 0, 'a line without a receipt offers no Undo');
    await js("document.querySelectorAll('#kc-panel .kp-act-undo')[0].click()");
    await waitFor("document.querySelectorAll('#kc-panel .kp-act.has-undo')[0].dataset.undo === 'undone'");
    await js("document.querySelectorAll('#kc-panel .kp-act-undo')[0].click()");
    await waitFor("!!document.querySelector('#kc-panel .kp-act-note')");
    assert.match(await js("document.querySelector('#kc-panel .kp-act-note').textContent"), /Undo left it alone/);
    assert.equal(await js("document.querySelector('#kc-panel .kp-act-undo').disabled"), false, 'and it can be tried again');
    assert.equal(await js("[...document.querySelectorAll('#kc-panel .kp-act')].every(n => n.scrollWidth <= n.clientWidth + 1)"), true, 'every line fits');
    await look('night'); await capture('kippage-activity-night'); await look('default'); await capture('kippage-activity-parchment');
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
    // The level shown is the one in force (Full until the person picks), with what still asks there; picking Edits really lowers Kip.
    const picked = () => js("document.querySelector('#kc-panel .ks-pick[aria-checked=\"true\"] .ks-title')?.textContent");
    const pickLevel = async label => { await js(`[...document.querySelectorAll('#kc-panel .ks-pick')].find(n => n.querySelector('.ks-title').textContent === ${JSON.stringify(label)}).click()`);
      await waitFor(`document.querySelector('#kc-panel .ks-pick[aria-checked="true"] .ks-title')?.textContent === ${JSON.stringify(label)}`, 8000); };
    assert.equal(await picked(), 'Full access');
    assert.match(await js("document.querySelector('#kc-panel').textContent"), /It asks before it spends or moves money, deletes something for good.*new tool servers/s, 'the kinds that still ask are named');
    await look('night'); await capture('kippage-asks-night'); await look('default'); await capture('kippage-asks-parchment');
    await pickLevel('Edits');
    const kipId = demoState.botsFdBot.bot_id, level = () => call(`/api/bots-approvals/${kipId}`).then(r => r.body.bot_mode);
    assert.equal(await level(), 'edits', 'the bot is lowered, not only its record');
    assert.doesNotMatch(await js("document.querySelector('#kc-panel').textContent"), /new tool servers/, 'below Full that list is not there');
    await back('set-behaviour');
    assert.match(await js("document.querySelector('#kc-panel .ks-row.is-action').textContent"), /Asks before acting.*Edits/s);
    demoState.botsApprovals.bots[kipId].mode = demoState.botsCore.agents.find(a => a.id === kipId).approval_mode = 'full';    // as he started, for what follows
    await back('settings');
    demoState.botsFdBot.prepStatus.checked_at = Math.floor(Date.now() / 1000) - 300;   // counted from now, not from the start of the run
    for (const [title, view] of [['Voice and calls', 'set-voice'], ['Notices and reminders', 'set-notify'], ['Memory and data', 'set-data'], ['Model', 'set-model']]) {
      await openGroup(title, view);
      await delay(300);
      await look('night'); await capture(`kippage-${view}-night`); await look('default');
      if (view === 'set-notify') {
        // What Kip watches and how often: three sources (nothing reads chats in the background) and three choices, each saved and shown.
        const chips = () => js("[...document.querySelectorAll('#ks-watch .ks-chip')].map(n => [n.textContent, n.getAttribute('aria-pressed')])");
        assert.deepEqual(await chips(), [['Mail', 'true'], ['Calendar', 'true'], ['Files', 'true'], ['As things happen', 'true'], ['Every hour', 'false'], ['Morning note only', 'false']]);
        assert.doesNotMatch(await js("document.querySelector('#kc-panel').textContent"), /Not available yet/, 'nothing here is still to come');
        await js("[...document.querySelectorAll('#ks-watch .ks-chip')].find(n => n.textContent === 'Files').click()");
        await waitFor("[...document.querySelectorAll('#ks-watch .ks-chip')].find(n => n.textContent === 'Files')?.getAttribute('aria-pressed') === 'false'", 8000);
        await js("[...document.querySelectorAll('#ks-watch .ks-chip')].find(n => n.textContent === 'Every hour').click()");
        await waitFor("[...document.querySelectorAll('#ks-watch .ks-chip')].find(n => n.textContent === 'Every hour')?.getAttribute('aria-pressed') === 'true'", 8000);
        await look('night'); await capture('kippage-watch-chosen-night'); await look('default'); await capture('kippage-watch-chosen-parchment');
        // K1 in Settings: the same pause reason and "Last checked" under Look for ways to help.
        const status = await js("[...document.querySelectorAll('#kc-panel .ks-row')].find(n => n.querySelector('.ks-title')?.textContent === 'Last checked')?.textContent");
        // The panel read it when it opened, and the minutes since then count too.
        assert.match(status, /Last checked\s*Quiet hours: notes wait until they end\.\s*[5-8] minutes ago/, 'Settings shows the pause reason and Last checked');
        // The owner's rule editor: Reach me opens its own card with the two switches, off by default; each is saved by the owner's own route.
        await js("[...document.querySelectorAll('#kc-panel .ks-row')].find(n => n.querySelector('.ks-title')?.textContent === 'Reach me').click()");
        await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'set-reach' && document.querySelectorAll('#kc-panel .sp-switch').length === 2", 8000);
        assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .ks-title')].map(n => n.textContent).slice(0, 4)"), ['In the app', 'Private texts', 'One urgent call', 'Choose the ways']);
        assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .sp-switch')].map(n => n.getAttribute('aria-checked'))"), ['false', 'false']);
        assert.match(await js("document.querySelector('#kc-panel').textContent"), /The urgent call is off: Juniper never calls\./);
        await js("document.querySelector('#kc-panel .sp-switch[aria-label=\"Private texts\"]').click()");
        await waitFor("document.querySelector('#kc-panel .sp-switch[aria-label=\"Private texts\"]')?.getAttribute('aria-checked') === 'true'", 8000);
        assert.match(await js("document.querySelector('#kc-panel').textContent"), /by a private text first/);
        assert.deepEqual(demoState.botsFdBot.writes.filter(w => w.route === '/api/front-desk/contact-rules').at(-1).body, { sms: true });
        await look('night'); await capture('kippage-reach-rules-night'); await look('default'); await capture('kippage-reach-rules-parchment');
        // The same lines with a name of 40 letters: they wrap inside the card.
        await back('set-notify'); await rename(LONG); await delay(600);
        await js("[...document.querySelectorAll('#kc-panel .ks-row')].find(n => n.querySelector('.ks-title')?.textContent === 'Reach me').click()");
        await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'set-reach' && /lakeshore calls once/.test(document.querySelector('#kc-panel').textContent)", 8000);
        assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel :is(.ks-detail, .ks-title)')].filter(n => n.scrollWidth > n.clientWidth + 1 || getComputedStyle(n).textOverflow === 'ellipsis').map(n => n.textContent)"), [], 'a long name wraps in Reach me');
        await capture('kippage-reach-rules-long-name');
        await rename('Juniper'); await delay(600);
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
        await look('night'); await capture(`kippage-look-3d-${material}-night`); await look('default');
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
    await waitFor("document.querySelectorAll('#kc-panel .sp-switch:not([disabled])').length >= 3", 8000);
    assert.doesNotMatch(await js("document.querySelector('#kc-panel').textContent"), /Not available yet/, 'every safety setting is there');
    assert.match(await js("document.querySelector('#kc-panel').textContent"), /Never spend moneyOff: it still asks you first/, 'at Full an open switch still asks');
    await js("document.querySelector('#kc-panel .sp-switch[aria-label=\"Never spend money\"]').click()");
    await waitFor("document.querySelector('#kc-panel .sp-switch[aria-label=\"Never spend money\"]')?.getAttribute('aria-checked') === 'true'", 8000);
    assert.deepEqual(demoState.botsFdBot.writes.filter(w => w.route === '/api/front-desk/safety').at(-1).body, { never_spend: true });
    // Post publicly is his to have switched on or off here too: no other page shows it for Kip.
    const posts = "#kc-panel .sp-switch[aria-label=\"Post publicly\"]";
    await waitFor(`document.querySelector('${posts}')?.getAttribute('aria-checked') === 'true'`, 8000);
    await js(`document.querySelector('${posts}').click()`);
    await waitFor(`document.querySelector('${posts}')?.getAttribute('aria-checked') === 'false'`, 8000);
    assert.deepEqual(Object.values(demoState.botsOutward || {}).at(-1), { post: false }, 'saved for Kip, and only that one');
    await look('night'); await capture('kippage-safety-night'); await look('default');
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
    await look('night'); await capture('kippage-tasks-night'); await look('default');
    await more('Make');
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'make' && document.querySelectorAll('#kc-panel .km-row[data-make-id]').length === 2", 8000);
    assert.match(await js("document.querySelector('#kc-panel .km-row .km-detail').textContent"), /^Document · today /);
    await look('night'); await capture('kippage-make-night'); await look('default');
    await more('Inbox');
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'inbox' && document.querySelectorAll('#kc-panel .km-row[data-key]').length === 2", 8000)
      .catch(async error => { throw new Error(`${error.message}; the card showed: ${await js("document.querySelector('#kc-panel')?.dataset.view + ' | ' + document.querySelector('#kc-panel .sp-body')?.innerText")}`); });
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .km-filter')].map(n => n.textContent)"), ['All', 'Needs you', 'Reminders', 'Ideas']);
    assert.equal(await js("document.querySelectorAll('#kc-panel .km-tile.is-unread').length"), 1, 'the unread notice has the gold tile');
    await js("[...document.querySelectorAll('#kc-panel .km-filter')][2].click()");
    await waitFor("document.querySelectorAll('#kc-panel .km-row[data-key]').length === 1");
    await look('night'); await capture('kippage-inbox-night'); await look('default');
    await more('Routines');
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'routines' && !!document.querySelector('#kc-panel .km-new')", 8000);
    await look('night'); await capture('kippage-routines-night'); await look('default');
    await more('Access');
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'access' && !!document.querySelector('#kc-panel .kd2-add')", 8000);
    assert.deepEqual(await js("[...document.querySelectorAll('#kc-panel .kd2-head')].map(n => n.textContent)"), ['This computer', 'Safety']);
    assert.match(await js("document.querySelector('#kc-panel .ks-pill.is-action')?.getAttribute('aria-label') || ''"), /^Files and apps: /, 'Files and apps shows Asks before acting');
    await look('night'); await capture('kippage-access-night');
    demoState.botsFdBot.decisionNames = { '+1 555 0100': 'Sam Ortiz' };
    // Every other state the card can end in (Designs/Undrawn screens §2), each from the server's own answer.
    const ask = (id, extra = {}) => ({ id, title: 'Text Sam about the launch time', preview: 'The launch call moved to 10:30. Can you still make it?',
      recipients: ['+1 555 0100'], effects: ['Sends one text message'], state: 'open', expires_at: NOW + 3600, ...extra });
    for (const [name, reply, words] of [['failed', 'error', 'The text could not be sent.'], ['late', { ok: false, reason: 'expired' }, 'This card ran out of time. Nothing was sent.'],
      ['changed', { ok: false, reason: 'changed' }, 'It changed since you saw it, so it needs a fresh look. Nothing was sent.'],
      ['used', { ok: false, reason: 'used', state: 'approved' }, /^This was already/], ['closed', { ok: false, reason: 'unknown' }, 'This card is no longer open. Nothing was sent.'],
      ['long', null, null]]) {
      const long = name === 'long';
      demoState.botsFdBot.decisions = [ask(`ap_${name}`, long ? { title: 'Text the whole catering team about the new delivery window for Saturday',
        preview: 'The delivery window moved. '.repeat(24), recipients: ['+1 555 0100', '+1 555 0101', '+1 555 0102'] } : { reply })];
      await js("document.querySelector('.kc-details').click()"); await delay(300);
      await openToday();
      await waitFor(`!!document.querySelector('#kc-panel [data-decision-id=ap_${name}]')`, 8000);
      const card = `#kc-panel [data-decision-id=ap_${name}]`;
      if (!long) {
        await js(`document.querySelector('${card} .is-gold').click()`);
        await waitFor(`!!document.querySelector('${card} .kt-ask-result')`);
        const said = await js(`document.querySelector('${card} .kt-ask-result').textContent`);
        if (words instanceof RegExp) assert.match(said, words, name); else assert.equal(said, words, name);
      }
      assert.equal(await js(`document.querySelector('${card}').scrollWidth <= document.querySelector('${card}').clientWidth + 1`), true, `${name}: the card fits`);
      await capture(`kippage-decision-${name}`);
    }
    delete demoState.botsFdBot.decisions; delete demoState.botsFdBot.decisionNames;

    // -- A phone (2026-12-23, on by default now): the header's buttons and Kip's name are apart and big enough to touch, the prompt bar is
    // on screen, nothing scrolls sideways, and a side card is a full sheet.
    await js("document.querySelector('#kc-panel:not([hidden]) .sp-close')?.click()"); await delay(300);
    await win.setContentSize(390, 844); await delay(700);
    const phone = await js(`(() => { const box = n => { const r = n.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) }; };
      return { wide: document.documentElement.scrollWidth, inner: innerWidth, who: box(document.querySelector('.kc-who')), bar: box(document.querySelector('.chat-input-bar')),
        buttons: [...document.querySelectorAll('.kc-head > button')].filter(b => b.getClientRects().length && !b.classList.contains('kc-who')).map(b => ({ label: b.getAttribute('aria-label'), ...box(b) })) }; })()`);
    await look('night'); await capture('kippage-phone-night'); await look('default'); await capture('kippage-phone-parchment');
    assert.ok(phone.wide <= phone.inner + 1, 'a phone: no sideways scroll');
    assert.deepEqual(phone.buttons.map(b => b.label), ['Open menu', 'More', 'Call Juniper', 'Kip settings', 'Details'], 'a phone: the header row');
    for (const b of phone.buttons) {
      assert.ok(b.w >= 44 && b.h >= 44, `a phone: ${b.label} is 44 px (${b.w} x ${b.h})`);
      assert.ok(b.l >= 0 && b.r <= phone.inner, `a phone: ${b.label} is in the window`);
      assert.ok(b.r <= phone.who.l || b.l >= phone.who.r || b.b <= phone.who.t + 1, `a phone: Kip's face is not over ${b.label} (${JSON.stringify([b, phone.who])})`);
    }
    assert.ok(phone.bar.b <= 844 && phone.bar.l >= 0 && phone.bar.r <= phone.inner, 'a phone: the prompt bar is on screen');
    // Scrolled to the start, the first thing in the conversation begins under Kip's name.
    const first = await js(`(async () => { const log = document.querySelector('.is-companion-chat .bots-log');
      let box = log; while (box && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
      box.style.scrollBehavior = 'auto'; box.scrollTop = 0; await new Promise(r => setTimeout(r, 400));
      const top = [...log.children].filter(n => n.getClientRects().length && n.getBoundingClientRect().height > 1)[0];
      const out = { scroll: box.scrollTop, top: Math.round(top.getBoundingClientRect().top), what: top.className, name: Math.round(document.querySelector('.kc-who').getBoundingClientRect().bottom) };
      box.style.scrollBehavior = ''; return out; })()`);
    assert.ok(first.scroll === 0 && first.top >= first.name - 1, `a phone: the first message is clear of the name (${JSON.stringify(first)})`);
    await js("document.querySelector('.kc-details').click()");
    await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'details' && !!document.querySelector('#kc-panel .kd2-ident')", 8000); await delay(400);
    // On a slow machine something around the sheet can still be moving after 400 ms (once: 0.005 px off), so its place is read
    // when that is over; what it was is printed, and told when the sheet is still not in its place.
    const moving = "document.getAnimations().filter(a => a.playState === 'running' && a.effect.getComputedTiming().endTime !== Infinity && a.effect.target?.contains(document.querySelector('#kc-panel')))";
    const before = await js(`(() => { const r = document.querySelector('#kc-panel').getBoundingClientRect(); return { left: r.left, top: r.top, moving: ${moving}.map(a => [a.animationName || a.transitionProperty || 'script', a.effect.target.id || a.effect.target.className, a.currentTime, a.effect.getComputedTiming().endTime]),
      transforms: (() => { const out = []; for (let n = document.querySelector('#kc-panel'); n; n = n.parentElement) { const s = getComputedStyle(n), t = [s.transform, s.translate, s.scale, s.zoom].join(' '); if (t !== 'none none none 1') out.push([n.id || n.className || n.tagName, t]); } return out; })() }; })()`);
    if (before.left || before.top || before.moving.length) console.log('The phone sheet was not at rest at first: ' + JSON.stringify(before));
    // Waiting is for a slow machine, not for a slow sheet: what moves is planned to be over within a second.
    assert.deepEqual(before.moving.filter(([, , , planned]) => !(planned <= 1000)), [], 'a phone: nothing around the side card moves for longer than a second');
    await waitFor(`!${moving}.length`, 8000);
    assert.deepEqual(await js("(() => { const p = document.querySelector('#kc-panel'), r = p.getBoundingClientRect(), b = p.querySelector('.sp-body'); return [r.left, r.top, r.width >= innerWidth - 1, r.height >= innerHeight - 1, b.scrollWidth > b.clientWidth]; })()"), [0, 0, true, true, false], 'a phone: a side card is a full sheet and fits; at first ' + JSON.stringify(before));
    assert.ok(await js("(() => { const r = document.querySelector('#kc-panel .sp-close').getBoundingClientRect(); return r.width >= 44 && r.height >= 44 && r.top >= 0 && r.right <= innerWidth; })()"), 'a phone: Close is 44 px and whole');
    await look('night'); await capture('kippage-phone-details-night'); await look('default');
    await js("document.querySelector('#kc-panel .sp-close').click()"); await delay(300);
    await win.setContentSize(1440, 900); await delay(400);
    // -- A step that waits for the person's answer: listed in Kip's Inbox, opened in the Bots Inbox at its own line, never answered by the press.
    const waiting = i => ({ id: `step:0f${i}`, kind: 'approval', bot: 'b-core', subject: i === 7 ? 'Send the invoice to the client' : `Post update ${i}`, body: 'The rest of the work went on without it. Approve to have it done now.',
      at: NOW - 60 * i, status: 'open', actions: ['allow', 'deny'], parked: true });
    demoState.botsAttention = { items: [...Array(12).keys()].map(waiting), feed: [], events: {}, runs: {}, responses: [] };
    demoState.botsFdBot.notices.push({ key: 'step:0f7', kind: 'needs', label: 'Needs you', title: 'Send the invoice to the client', time_label: '9:44', unread: true, waiting: true },
      { key: 'step:gone', kind: 'needs', label: 'Needs you', title: 'Answered meanwhile', time_label: '9:45', unread: true, waiting: true });
    const openWaiting = async key => {
      await js("document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'kip' } }))");
      await waitFor("!!document.querySelector('.bots-hero-more')", 8000); await delay(400);
      await more('Inbox');
      await waitFor(`!!document.querySelector('#kc-panel .km-row[data-key="${key}"]')`, 8000);
      // A real mouse press: after one the browser draws no focus ring by itself, and the found item needs its frame all the same.
      const row = `document.querySelector('#kc-panel .km-row[data-key="${key}"]')`;
      await js(`${row}.scrollIntoView({ block: 'center', behavior: 'instant' })`); await delay(400);
      const spot = await js(`(() => { const r = ${row}.getBoundingClientRect(), x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2); return { x, y, hit: ${row}.contains(document.elementFromPoint(x, y)) }; })()`);
      assert.ok(spot.hit, `the waiting step ${key} can be pressed (${JSON.stringify(spot)})`);
      for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: spot.x, y: spot.y, button: 'left', clickCount: 1 });
      await waitFor("location.pathname === '/bots/inbox' && !!document.activeElement?.matches('[data-id], [data-asked-gone]')", 8000)
        .catch(async error => { throw new Error(`${error.message}; at ${await js("location.pathname + ' | ' + document.activeElement?.outerHTML.slice(0, 200) + ' | ' + document.querySelector('.bv-attn')?.innerText.slice(0, 300)")}`); });
      await delay(700);
    };
    const line = () => js("(() => { const n = document.activeElement, r = n.getBoundingClientRect(); return { id: n.dataset.id || '', gone: 'askedGone' in n.dataset, in: r.top >= 0 && r.bottom <= innerHeight && r.width > 0, words: n.innerText, ring: getComputedStyle(n).outlineStyle, corner: getComputedStyle(n).borderRadius }; })()");
    for (const [size, name] of [[[1440, 900], 'night'], [[390, 844], 'phone-night']]) {
      await win.setContentSize(...size); await look('night'); await delay(300);
      await openWaiting('step:0f7');
      const at = await line();
      assert.ok(at.id === 'step:0f7' && at.in && /Send the invoice to the client/.test(at.words) && /Allow once/.test(at.words), `${name}: that item is in view with its answers (${JSON.stringify(at)})`);
      assert.deepEqual([at.ring, at.corner], ['solid', '12px'], `${name}: the found item's frame has the 12 px corner`);
      assert.deepEqual(demoState.botsAttention.responses, [], 'the press answered nothing');
      await capture(`kippage-waiting-${name}`);
    }
    await win.setContentSize(1440, 900); await delay(300);
    await openWaiting('step:gone');
    const gone = await line();
    assert.ok(gone.gone, 'one answered meanwhile is said, not a blank page');
    assert.equal(gone.corner, '12px', 'its frame has the same corner');
    await look('default'); await capture('kippage-waiting-gone-parchment');
    // Its place (F87 row 14, for Kip and bots too): over a chat top right, 16 px in and 8 px under the header, menus downward; on
    // another page bottom right; and where the person let it go, on both.
    const places = await js(`(async () => {
      const m = await import('/static/js/kipCall.js'), c = await import('/static/js/chatCall.js'), T = m._testing, wait = ms => new Promise(done => setTimeout(done, ms)), out = {};
      const go = async detail => { document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail })); for (let i = 0; i < 100 && !!c.mountedChatCall()?.sessionId?.() !== !!detail.sessionId; i++) await wait(50); await wait(500); };
      const id = await fetch('/api/sessions').then(r => r.json()).then(list => (list.sessions || list).map(s => s.id).find(Boolean));
      const host = Object.assign(document.createElement('div'), { className: 'is-designed' }), page = document.createElement('div'); host.append(page); document.body.append(host);
      const face = size => Object.assign(document.createElement('span'), { style: 'display:block;width:' + size + 'px;height:' + size + 'px' });
      const first = m.mountKipCall({ page, name: () => 'Juniper', face, controls: () => null });
      const controls = { isActive: () => true, snapshot: () => ({ active: true }), toggleMic() {}, toggleVoice() {}, hangup() {} };
      localStorage.removeItem('kairos:call-float:inside'); T.live.call = { button: document.createElement('button'), controls, dispose() {} };
      T.proxy.update({ active: true, state: 'listening', startedAt: Date.now() }); first.dispose();
      const pill = () => document.querySelector('.chat-call-float'), at = () => { const r = pill().querySelector('.chat-call-float-row').getBoundingClientRect(); return { right: Math.round(innerWidth - r.right), top: Math.round(r.top), bottom: Math.round(innerHeight - r.bottom) }; };
      const drag = async y => { const node = pill().querySelector('.chat-call-float-light'), r = node.getBoundingClientRect(), send = (type, cy) => node.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, screenX: r.left + 9, screenY: cy })); node.setPointerCapture = () => {}; send('pointerdown', r.top + 9); send('pointermove', y); send('pointerup', y); await wait(80); };
      await go({ tab: 'home' }); out.home = at();
      await go({ tab: 'chat', sessionId: id }); out.under = Math.round(document.querySelector('#chat-main > .chat-mobile-header').getBoundingClientRect().bottom); out.chat = at();
      // The menu comes once the devices are listed: made-up ones, and it is waited for.
      const media = navigator.mediaDevices, list = media.enumerateDevices; media.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'a', groupId: 'g', label: 'Headset' }];
      pill().querySelector('.chat-call-arrow').click(); for (let i = 0; i < 100 && !pill().querySelector('.chat-call-menu'); i++) await wait(50); media.enumerateDevices = list;
      const menu = pill().querySelector('.chat-call-menu')?.getBoundingClientRect();
      out.menu = menu ? { below: menu.top >= pill().getBoundingClientRect().bottom - 2, inside: menu.left >= 0 && menu.right <= innerWidth } : null;
      window.__pillPlaces = { go, at, drag, id, host, controls, T, out }; return out; })()`);
    await look('night'); await capture('kippage-call-over-a-chat-night'); await look('default');
    const moved = await js(`(async () => {
      const { go, at, drag, id, host, controls, T, out } = window.__pillPlaces; document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await go({ tab: 'home' }); out.homeAgain = at(); await go({ tab: 'chat', sessionId: id });
      await drag(innerHeight - 60); out.put = at(); await go({ tab: 'home' }); out.putHome = at(); await go({ tab: 'chat', sessionId: id }); out.putChat = at();
      controls.isActive = () => false; controls.snapshot = () => ({ active: false }); T.proxy.update({ active: false, state: 'idle' });
      T.live.call = null; T.live.last = null; localStorage.removeItem('kairos:call-float:inside'); host.remove(); delete window.__pillPlaces;
      return out; })()`);
    assert.deepEqual([moved.home.right, moved.home.bottom], [16, 16], 'another page: bottom right, as a chat\'s call'); assert.deepEqual(moved.homeAgain, moved.home);
    assert.deepEqual([moved.chat.right, moved.chat.top], [16, moved.under + 8], 'over a chat: top right, under its header');
    assert.deepEqual(moved.menu, { below: true, inside: true }, 'over a chat its menus open downward, on screen');
    assert.ok(moved.put.top > moved.chat.top + 300 && moved.put.right === 16, `it stays where it is let go: ${JSON.stringify(moved.put)}`);
    assert.deepEqual([moved.putHome, moved.putChat], [moved.put, moved.put], 'where the person let it go wins everywhere');

    // -- Pictures for the design kit (scripts/build_design_kit.py --shots): the page as people get it, at rest. A short conversation that is
    // whole on the page, read, with nothing focused, no menu, card, toast or call over it, at the kit's two sizes in Night and Parchment.
    const kitChat = [
      { role: 'assistant', kind: 'fd_card', type: 'fd_card', fd_kind: 'reminder', fd_key: 'reminder:kit', fd_status: 'open',
        fd_data: { title: 'Call the dentist back', when_label: 'Now', lines: ['They asked you to confirm Thursday.'], reminder_id: 'kit' } },
      { role: 'user', content: 'What does the afternoon look like?' },
      { role: 'assistant', content: 'After the dentist at 3:30 you are free until dinner. I kept 5:00 clear in case the sync runs over.' },
      { role: 'user', content: 'Can you compare the three venues for the offsite?' },
      { role: 'assistant', content: 'On it. I will read each one and check the dates against your calendar.' },
      { role: 'assistant', kind: 'fd_card', type: 'fd_card', fd_kind: 'task_link', fd_key: 'task:kt1', fd_status: 'open', fd_data: { task_id: 'kt1' } }];
    delete demoState.botsAttention; if (demoState.botsCards) demoState.botsCards.changes = [];   // the change cards of the steps above
    const stored = require('./fixtures/bots-chat-backend.cjs').latest;
    for (const [size, device, rows] of [[[1440, 900], 'desktop', kitChat], [[390, 844], 'phone', [kitChat[0], ...kitChat.slice(3)]]]) {
      const talk = stored.session(main); talk.messages = []; talk.leaf = null;
      stored.seed(main, rows.map((row, i) => ({ ...row, ts: NOW - 960 + i * 10 }))); talk.read = talk.leaf;
      await win.setContentSize(...size); await win.loadURL(base);
      await waitFor("!!document.querySelector('.nc-cards, #chat-input')"); await delay(500);
      await js("document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'kip' } }))");
      await waitFor(`document.querySelectorAll('.is-designed .bots-log .kn-card').length === 1 && !!document.querySelector('.is-designed .kw-line .kw-title')?.textContent`, 10000);
      win.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: Math.round(size[1] / 2) });
      for (const [mode, name] of [['night', 'night'], ['default', 'parchment']]) {
        await look(mode); await js('document.activeElement?.blur()'); await delay(700);
        const rest = await js(`(() => { const shown = n => !!n && n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden' && Number(getComputedStyle(n).opacity) > .02;
          const log = document.querySelector('.is-designed .bots-log'), top = document.querySelector('.is-designed .kc-name').getBoundingClientRect().bottom, bar = document.querySelector('.is-designed .chat-input-bar').getBoundingClientRect().top;
          return { focused: document.activeElement === document.body ? '' : document.activeElement.outerHTML.slice(0, 120), hovered: [...document.querySelectorAll('button:hover')].map(n => n.className),
            over: [...document.querySelectorAll('#kc-panel, [role=menu], .jump-latest[data-shown=true], #toast-host > *, .chat-call-float, [role=dialog]')].filter(shown).map(n => n.id || n.className),
            cut: [...log.querySelectorAll('.kn-card, .kw-line, .bots-msg-bubble, .bots-change-card')].filter(shown).map(n => [n.className, n.getBoundingClientRect()]).filter(([, r]) => r.top < top - 1 || r.bottom > bar + 1).map(([c, r]) => [c, Math.round(r.top), Math.round(r.bottom), Math.round(top), Math.round(bar)]) }; })()`);
        assert.deepEqual(rest, { focused: '', hovered: [], over: [], cut: [] }, `the design kit's ${device} picture is at rest and whole`);
        await capture(`kit-${device}-${name}`);
      }
    }
    await win.setContentSize(1440, 900); await delay(300);
    assert.deepEqual([...kips].map(([l, place]) => `${place}: ${l}`), [], 'a line never says "Kip" to a person who gave him another name');
    assert.deepEqual([...strays].map(([f, place]) => `${place}: ${f}`), [], 'the design font everywhere on the designed page: Jost, Cormorant Garamond for titles (code excepted)');
  } finally {
    delete demoState.botsAttention;
    await restore();
  }
};
