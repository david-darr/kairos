// The 2.4.0 room as drawn (Designs/Bots/spec.md "Third set: a room", the canvas's room boards), behind host feature
// bots_redesign. Run by ui-smoke behind --bots-room24-only:
//   node scripts/run-electron-test.cjs ui-smoke --bots-room24-only
//
// Seeds the canvas's Orbit team (Nora the lead, Pia, Milo, Indigo) in a room with the lead's plan, six updates between
// bots and Pia's message, then captures every drawn state in Night and Parchment
// (bots-room24-<state>-<night|parchment>.png) to be laid beside the boards.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

module.exports = async ({ js, waitFor, delay, navigate, win, capture, demoState, base, overflow }) => {
  const q = JSON.stringify;
  const call = (path, method, body) => js(`fetch(${q(path)}, { method: ${q(method)}, headers: { 'Content-Type': 'application/json' },
    body: ${body === undefined ? 'undefined' : q(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('missing ' + ${q(selector)}); n.click(); return true; })()`);
  const exists = selector => js(`!!document.querySelector(${q(selector)})`);
  const text = selector => js(`document.querySelector(${q(selector)})?.textContent || ''`);
  const escape = () => js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true").then(() => delay(250));
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${mode === 'parchment' ? "{ mode: 'default' }" : "{ mode: 'night' }"}))`);
  const size = async (w, h) => { win.setContentSize(w, h); await delay(450); };
  const both = async (name, prepare) => {
    for (const mode of ['night', 'parchment']) {
      await look(mode); await delay(350);
      if (prepare) await prepare();
      await capture(`bots-room24-${name}-${mode}`);
    }
    await look('night'); await delay(200);
  };

  const restore = await isolateBotsCheck({ js, demoState }, { botsRooms: {}, botsDelegation: undefined, botsRoom24: undefined });
  try {
    demoState.botsLive = true;
    demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bots_redesign: true, bot_model_choice: false };   // on, as shipped, further down
    await size(1440, 940);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await js("fetch('/api/agents').then(r => r.json()).then(() => true)");
    const core = demoState.botsCore;
    // A seated bot's Kip takes its own colour (a copied bot would keep the first bot's look).
    const seat = (id, fields) => { const found = core.agents.find(a => a.id === id); if (fields.color && !fields.avatar) fields = { ...fields, avatar: { ...(found || core.agents[0]).avatar, color: fields.color } };
      if (found) Object.assign(found, fields); else core.agents.push({ ...core.agents[0], id, ...fields }); };
    seat('b-nora', { name: 'Nora', role: 'Team lead', color: '#9fb4d8', status: 'idle', needs_you: 0, enabled: true, hidden: false, order: 0, section: 'Orbit team' });
    seat('b-pia', { name: 'Pia', role: 'Designer', color: '#e7a3a0', status: 'idle', needs_you: 1, enabled: true, hidden: false, order: 1, section: 'Orbit team' });
    seat('b-milo', { name: 'Milo', role: 'Research', color: '#a8c49a', status: 'idle', needs_you: 0, enabled: true, hidden: false, order: 2, section: 'Orbit team' });
    seat('b-indigo', { name: 'Indigo', role: 'Editor', color: '#b7a6dd', status: 'idle', needs_you: 0, enabled: true, hidden: false, order: 3, section: 'Orbit team' });
    await js("document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); true");
    await js("import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");
    await waitFor("document.documentElement.dataset.appMode === 'bots'");

    const made = await call('/api/bot-rooms', 'POST', { name: 'Orbit team', context: 'Orbit launch', bot_ids: ['b-nora', 'b-pia', 'b-milo', 'b-indigo'],
      default_responder: { kind: 'member', bot_id: 'b-nora' }, setup_done: true });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const room = made.body, tid = room.threads[0].id;
    const rows = demoState.botsRooms.messages[room.id] ||= [];
    const at = Math.floor(Date.now() / 1000) - 1200;
    const add = (role, botId, body, kind = 'text', meta = {}) => rows.push({ id: `m-r24-${rows.length + 1}`, room_id: room.id, thread_id: tid, seq: rows.length + 1, role, bot_id: botId,
      text: body, kind, reply_to_id: null, send_id: null, run_id: null, turn_id: null, meta, created_at: at + rows.length * 60 });
    add('person', null, 'Team, we need the launch cover by Friday.');
    add('bot', 'b-nora', 'Milo checks the facts, Pia draws, Indigo edits the caption.');
    add('system', 'b-nora', 'Check launch facts', 'handoff', { mode: 'work', title: 'Launch cover', partner: { bot_id: 'b-milo', name: 'Milo' } });
    add('system', 'b-milo', 'Checked the date and venue', 'activity', { partner: { bot_id: 'b-milo', name: 'Milo' } });
    add('system', 'b-pia', 'Drew covers 1 and 2', 'activity', { partner: { bot_id: 'b-pia', name: 'Pia' } });
    add('system', 'b-pia', 'Drew covers 3 and 4', 'activity', { partner: { bot_id: 'b-pia', name: 'Pia' } });
    add('system', 'b-indigo', 'Read the brief', 'activity', { partner: { bot_id: 'b-indigo', name: 'Indigo' } });
    add('system', 'b-milo', 'Shared the facts with Pia', 'handoff', { mode: 'notify', partner: { bot_id: 'b-milo', name: 'Milo' } });
    add('system', 'b-indigo', 'Waiting on the cover', 'activity', { partner: { bot_id: 'b-indigo', name: 'Indigo' } });
    add('bot', 'b-pia', 'Cover 4 is ready.');
    const requester = { bot_id: 'b-nora', room_id: room.id, thread_id: tid };
    demoState.botsDelegation = { assignments: [
      { id: 'as-facts', title: 'Check launch facts', status: 'completed', assignee_bot_id: 'b-milo', requester, created_at: at },
      { id: 'as-cover', title: 'Draw the cover', status: 'needs_input', assignee_bot_id: 'b-pia', requester, created_at: at + 1 },
      { id: 'as-caption', title: 'Edit the caption', status: 'queued', assignee_bot_id: 'b-indigo', requester, depends_on: ['as-cover'], created_at: at + 2 }] };
    demoState.botsRooms.listRooms = true;
    await js("document.dispatchEvent(new Event('jarvis:agents-changed')); true");
    demoState.botsRoom24 = { memory: { 'team-orbit-team': [
      { id: 'mem-1', name: 'Launch date', kind: 'fact', detail: 'The launch is on Friday, May 9.', status: 'proposed', source_bot_name: 'Milo', expires_at: at + 30 * 86400, revision: 1 },
      { id: 'mem-2', name: 'Palette', kind: 'fact', detail: 'Launch art uses the gold and night palette.', status: 'accepted', source_bot_name: 'Pia', revision: 1 },
      { id: 'mem-3', name: 'Caption length', kind: 'fact', detail: 'Captions stay under 12 words.', status: 'accepted', source_bot_name: 'Indigo', revision: 1 }] } };

    // The mock backend serves no event stream: this room reads the same frames from its replay route.
    await js(`(() => {
      const Real = window.__realEventSource = window.EventSource;
      window.EventSource = function (url) {
        if (!String(url).startsWith('/api/bot-rooms/events')) return new Real(url);
        const handlers = {}, source = { addEventListener: (k, fn) => { handlers[k] = fn; }, close: () => clearInterval(source.timer) };
        let cursor = 0, running = false;
        source.timer = setInterval(async () => {
          if (running) return;
          running = true;
          try {
            const page = await fetch('/api/bot-rooms/_frames?after=' + cursor).then(r => r.json());
            for (const f of page.frames || []) { cursor = f.id; handlers[f.type]?.({ data: JSON.stringify({ room_id: f.room_id, ...f.data }), lastEventId: String(f.id) }); }
          } finally { running = false; }
        }, 60);
        return source;
      };
      return true; })()`);
    await navigate('botsRoom', { roomId: room.id });
    await waitFor("document.querySelectorAll('.bv-room .bots-log .bots-msg').length >= 3");
    await waitFor("!!document.querySelector('.bv-plan [data-assignment-id=\"as-caption\"]')");
    await delay(800);
    assert.equal(await text('.bv-room .bv-convo-name'), 'Orbit launch', 'the project sits on the top line');
    assert.match(await text('.bv-room-btn'), /Orbit team\s*4/, 'the room name and member count');
    assert.ok(await exists('#wt-bar .bv-tools.is-in-bar'), 'the room buttons sit in the top bar');
    assert.match(await text('.bv-plan-head'), /Launch cover\s*1 of 3/, 'the plan tile counts what is done');
    assert.match(await text('.bv-plan [data-assignment-id="as-caption"]'), /After the cover/, 'a blocked line says what it waits for');
    assert.match(await text('.bv-fold'), /6 updates/, 'chatter folds into one chip');
    assert.match(await text('.bv-room-status'), /Waiting on your review/);
    assert.match(await text('.bv-speaker'), /Nora\s*Team lead/, 'a bot message has "name job" above it');
    await both('room');
    assert.deepEqual(await overflow(), [], 'the room overflows nothing');

    // Auto: while a model is asked who should answer, the thread says so where a starting bot's line stands.
    const emit = (type, data) => { const s = demoState.botsRooms; s.frames.push({ id: ++s.cursor, type, room_id: room.id, data: { thread_id: tid, ...data } }); };
    await both('choosing', async () => {
      emit('room.choosing', { choosing: true });
      await waitFor("/^Choosing who answers/.test(document.querySelector('.bv-room .bots-live-line')?.textContent || '')");
    });
    assert.deepEqual(await overflow(), [], 'the line overflows nothing');
    demoState.botsRooms.working[`${room.id}:${tid}`] = { roomId: room.id, bot: 'b-milo' };   // or the page's next read of the room ends the line
    emit('room.turn', { turn_id: 'r24-turn', bot_id: 'b-milo', status: 'working' });
    await waitFor("/Thinking/.test(document.querySelector('.bv-room .bots-live-line')?.textContent || '')");
    delete demoState.botsRooms.working[`${room.id}:${tid}`];
    emit('room.turn', { turn_id: 'r24-turn', bot_id: 'b-milo', status: 'ended' });
    await waitFor("!document.querySelector('.bv-room .bots-live')");
    await js('window.EventSource = window.__realEventSource; true');

    await click('.bv-room-btn'); await delay(300);
    assert.equal(await js("document.querySelectorAll('.bv-members .bv-member').length"), 4);
    assert.match(await text('.bv-members [data-bot-id="b-pia"]'), /Review/);
    await both('members');
    await escape();

    await click('.bv-fold'); await delay(300);
    assert.match(await text('.bv-recap'), /Show all 6/);
    await both('recap');
    await click('.bv-recap .bv-link'); await delay(300);
    await both('recap-all');
    await click('.bv-recap .bv-link'); await delay(200);

    await click('#wt-bar .bv-tools [aria-label="More"]'); await delay(300);
    assert.ok(await js("[...document.querySelectorAll('.bl-menu [role=\"menuitem\"]')].some(n => /Room settings/.test(n.textContent))"), 'More has Room settings');
    await both('dots');
    await escape();

    await click('#wt-bar .bv-panel-btn'); await delay(800);
    assert.ok(await exists('.bv-side .bv-member[data-bot-id="b-nora"]'), 'Team lists the members');
    await both('team');
    await click('.bv-side .bv-seg [data-view="shared"]'); await delay(500);
    await both('shared');
    await click('.bv-side .bv-seg [data-view="memory"]');
    await waitFor("!!document.querySelector('.bv-fact-new[data-entry-id=\"mem-1\"]')");
    await both('memory');
    await click('.bv-fact-new .bv-btn.is-gold');
    await waitFor("!document.querySelector('.bv-fact-new') && document.querySelectorAll('.bv-fact-row').length === 3");
    await click('.bv-side .bv-seg [data-view="team"]'); await delay(300);

    // The group call (kipCall.js with members: the Bots board "Group call in Orbit team" in Kip's call): the faces, a gold ring
    // on the one answering, the line naming the room and the clock; the head keeps the call's two keys; the room steps back.
    await click('.bv-side .sp-close'); await delay(300);
    const group = await js(`(async () => {
      const m = await import('/static/js/kipCall.js'), call = m._slot('room-' + ${JSON.stringify(room.id)}).live.target;
      call.surface.update({ active: true, state: 'listening', startedAt: Date.now() - 341000 });
      call.surface.update({ active: true, state: 'speaking', busy: true, speaker: { id: 'b-nora', name: 'Nora' } });
      call.surface.reply('Pia has the cover. Milo, can you confirm the date before noon?');
      await new Promise(done => setTimeout(done, 450));
      const root = document.querySelector('.bv-room-host .kcl');
      const out = { shown: !root.hidden, members: [...root.querySelectorAll('.kcl-member')].map(n => n.dataset.member), speaking: root.querySelector('.kcl-member.is-speaking')?.dataset.member,
        state: root.querySelector('.kcl-member.is-speaking .kcl-member-state')?.textContent, status: root.querySelector('.kcl-status').textContent,
        keys: [...document.querySelectorAll('.bv-tools .kcl-head-key')].filter(n => n.offsetParent).length, room: getComputedStyle(document.querySelector('.bv-room-host .bots-transcript-host')).visibility };
      return out; })()`);
    assert.ok(group.shown, 'the group call has the page');
    assert.deepEqual(group.members, ['b-nora', 'b-pia', 'b-milo', 'b-indigo'], 'every member on the stage');
    assert.equal(group.speaking, 'b-nora', 'the gold ring is on the one answering'); assert.equal(group.state, 'Speaking');
    assert.match(await js("document.querySelector('#wt-bar .wt-tab.is-active')?.textContent || ''"), /Orbit team/, 'the window tab reads the room\'s name');
    assert.match(group.status, /^Group call in Orbit team · 5:4\d$/); assert.equal(group.keys, 2, 'the head keeps Open the chat and Live captions');
    assert.equal(group.room, 'hidden', 'the room steps back behind the stage');
    assert.ok(await js("document.querySelector('.bv-room-host .kcl-model').hidden"), 'no model line while bot_model_choice is off');
    await both('group-call');
    // With bot_model_choice on the engine hands the stage the model's line, here in the server's words for a room. An update is the whole state.
    const says = line => js(`import('/static/js/kipCall.js').then(m => { m._slot('room-' + ${JSON.stringify(room.id)}).live.target.surface.update({ active: true, state: 'speaking', busy: true,
      startedAt: Date.now() - 341000, speaker: { id: 'b-nora', name: 'Nora' }, modelLine: ${JSON.stringify(line)} }); return true; })`).then(() => delay(200));
    await says("Opus 5.6 · on every bot's list");
    assert.equal(await js("(() => { const n = document.querySelector('.bv-room-host .kcl-model'); return n.hidden ? '' : n.textContent; })()"), "Opus 5.6 · on every bot's list");
    await both('group-call-model-line');
    await says('');
    // The card stands beside the bots, never over them, at every desktop width; the call's keys and Type instead do not move.
    const beside = () => js(`(() => { const at = s => document.querySelector('.bv-room-host ' + s)?.getBoundingClientRect(), card = at('.bv-card[data-view="captions"]'), stage = at('.kcl-stage');
      const open = !!card && card.width > 0, meet = r => open && r.width > 0 && r.right > card.left && r.left < card.right && r.bottom > card.top && r.top < card.bottom;
      const parts = [...document.querySelectorAll('.bv-room-host .kcl-stage :is(.kcl-member, .kcl-member-ring, .kcl-member-name, .kcl-status, .kcl-bars, .kcl-words, .kcl-chip)')].filter(n => n.getClientRects().length);
      const seen = [...document.querySelectorAll('.bv-room-host .kcl-member')].filter(n => { const r = n.getBoundingClientRect(); return r.width > 0 && r.left >= stage.left && r.right <= innerWidth && r.top >= stage.top - 1 && r.bottom <= stage.bottom + 1 && n.checkVisibility({ opacityProperty: true }); }).length;
      let dim = 1; for (let n = document.querySelector('.bv-room-host .kcl-stage'); n; n = n.parentElement) dim *= Number(getComputedStyle(n).opacity);
      const place = s => { const r = at(s); return [r.left, r.top, r.width].map(Math.round).join(' '); };
      const box = document.querySelector('.bv-room-host .kcl-stage'), rows = [...box.children].filter(n => n.getClientRects().length && getComputedStyle(n).position !== 'absolute').map(n => ({ n, r: n.getBoundingClientRect() }));
      const clash = open ? rows.slice(1).filter((x, i) => x.r.top < rows[i].r.top + rows[i].n.scrollHeight - 1).map(x => x.n.className) : [];
      return { open, seen, dim, clash, fits: box.scrollHeight <= box.clientHeight + 1, covered: parts.filter(n => meet(n.getBoundingClientRect())).map(n => n.className), keys: place('.kcl-keys'), type: place('.kcl-type') }; })()`);
    const captionsKey = '#wt-bar .bv-tools .kcl-head-key[aria-label="Live captions"]', before = {};
    const widths = [[1440, 940], [1100, 900], [769, 900]];
    for (const [w, h] of widths) { await size(w, h); await delay(300); before[w] = await beside(); assert.equal(before[w].open, false); }
    await size(1440, 940);
    await click(captionsKey); await delay(500);
    for (const [w, h] of widths) {
      await size(w, h); await delay(300);
      const now = await beside();
      assert.deepEqual({ ...now, keys: '', type: '' }, { open: true, seen: 4, dim: 1, clash: [], fits: true, covered: [], keys: '', type: '' }, `Live captions beside a group call at ${w}`);
      assert.deepEqual([now.keys, now.type], [before[w].keys, before[w].type], `the keys and Type instead stay where they are at ${w}`);
      if (w === 769) { await js("import('/static/js/botsPopout.js').then(m => { m.closeBotsPopout(); return true; })"); await delay(400); }     // the list lies over the call there
      if (w !== 1440) await both(`group-call-captions-${w}`);
    }
    await js("import('/static/js/botsPopout.js').then(m => { m.openBotsPopout(); return true; })");
    await size(1440, 940); await delay(300);
    assert.equal(await js("document.querySelector('.bv-room-host > .bv-card[data-view=\"captions\"] .kcl-cap-who')?.textContent"), 'Nora', 'captions name who spoke');
    await both('group-call-captions');
    // However long the captions are, their card ends above the call's keys, so End call can be pressed (AR65).
    await js(`import('/static/js/kipCall.js').then(m => { const slot = m._slot('room-' + ${JSON.stringify(room.id)});
      for (let i = 0; i < 40; i += 1) slot.live.lines.push({ who: i % 2 ? 'you' : 'kip', text: 'Line ' + i + ' of what was said on the call, long enough to wrap once.' });
      slot.live.target.surface.reply('The last line.'); return true; })`);
    for (const h of [940, 700, 600]) {
      await size(1440, h);
      const clear = await js(`(() => { const at = s => document.querySelector('.bv-room-host ' + s).getBoundingClientRect(), card = at('.bv-card[data-view="captions"]'), end = at('.kcl-end');
        const hits = [.05, .5, .95].every(y => document.elementFromPoint(end.left + end.width / 2, end.top + end.height * y)?.closest('.kcl-end'));
        return { hits: !!hits, gap: Math.round(at('.kcl-keys').top - card.bottom), tall: Math.round(card.height) }; })()`);
      assert.ok(clear.hits && clear.gap >= 0 && clear.tall > 150, `long captions leave End call free at ${h} px: ${JSON.stringify(clear)}`);
      if (h === 700) await both('group-call-captions-long');
    }
    await size(1440, 940);
    await js(`import('/static/js/kipCall.js').then(m => { m._slot('room-' + ${JSON.stringify(room.id)}).live.target.surface.update({ active: false, state: 'idle' }); return true; })`); await delay(300);
    assert.ok(await js("document.querySelector('.bv-room-host .kcl').hidden"), 'the call ends: the stage goes');
    await click('#wt-bar .bv-panel-btn'); await delay(600);

    await size(900, 1040); await delay(500);
    await both('narrow-panel');
    await click('.bv-side .sp-close'); await delay(300);
    await both('narrow');
    assert.deepEqual(await overflow(), [], 'the narrow room overflows nothing');
    await size(800, 1000);
    await both('slim');
    await js("document.documentElement.classList.remove('electron-shell'); true");
    await size(1440, 940); await delay(300);
    await navigate('botsHome', {}); await delay(300);
    await navigate('botsRoom', { roomId: room.id });
    await waitFor("!!document.querySelector('.bv-room .bv-top .bv-tools-slot .bv-tools')");
    await both('remote');

    // A room whose bots keep to their own lists of models and have none in common: no call opens, and the page says whose and why.
    await js("document.documentElement.classList.add('electron-shell'); true");
    demoState.hostFeatures = { ...demoState.hostFeatures, bot_model_choice: true };
    core.agents.filter(a => ['b-nora', 'b-milo'].includes(a.id)).forEach(a => { a.picks_model = true; });
    const refused = 'Nora and Milo have no model in common, so they cannot be in one call. Put the same model on each one\'s list in Access.';
    demoState.botsVoice = { ...demoState.botsVoice, callsEnabled: true, choicesRefused: refused, calls: {} };
    await navigate('botsHome', {}); await delay(300);
    const barTools = "document.querySelectorAll('#wt-bar .bv-tools').length";
    assert.equal(await js(barTools), 0, 'a room that is left takes its buttons out of the top bar');
    await navigate('botsRoom', { roomId: room.id });
    await waitFor(`${barTools} > 0`);
    assert.equal(await js(barTools), 1, 'one room, one set of buttons');
    const callKey = "[...document.querySelectorAll('.agent-call-open')].find(n => n.getClientRects().length)";
    await waitFor(`!!${callKey}`);
    await js(`${callKey}.click(); true`);
    await waitFor(`[...document.querySelectorAll('body *')].some(n => !n.children.length && n.getClientRects().length && n.textContent.trim() === ${JSON.stringify(refused)})`, 15000);
    await both('group-call-refused');
    assert.equal(Object.keys(demoState.botsVoice.calls).length, 0, 'no call was opened');
  } finally {
    await js("document.documentElement.classList.add('electron-shell'); true").catch(() => {});
    await size(1440, 940).catch(() => {});
    await restore();
  }
};
