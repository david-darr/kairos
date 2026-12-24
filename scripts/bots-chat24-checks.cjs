// The 2.4.0 bot chat as drawn (Designs/Bots/spec.md "Second set: a bot's private chat", the canvas's chat boards), behind
// host feature bots_redesign. Run by ui-smoke behind --bots-chat24-only:
//   node scripts/run-electron-test.cjs ui-smoke --bots-chat24-only
//
// Seeds the canvas's Pia (Designer) with three conversations and opens her page in the desktop app window. Every drawn
// state is captured in Night and Parchment (bots-chat24-<state>-<night|parchment>.png) to be laid beside the boards.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');
const chatBackend = require('./fixtures/bots-chat-backend.cjs');

module.exports = async ({ js, waitFor, delay, navigate, win, capture, demoState, base, overflow, liveRuns, liveBroadcast, liveFinish, liveChange }) => {
  const q = JSON.stringify;
  const call = (path, method, body) => js(`fetch(${q(path)}, { method: ${q(method)}, headers: { 'Content-Type': 'application/json' },
    body: ${body === undefined ? 'undefined' : q(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('missing ' + ${q(selector)}); n.click(); return true; })()`);
  const exists = selector => js(`!!document.querySelector(${q(selector)})`);
  const escape = () => js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true").then(() => delay(250));
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${mode === 'parchment' ? "{ mode: 'color', color: '#f3eadb' }" : "{ mode: 'night' }"}))`);
  const size = async (w, h) => { win.setContentSize(w, h); await delay(450); };
  const both = async (name, prepare) => {
    for (const mode of ['night', 'parchment']) {
      await look(mode); await delay(350);
      if (prepare) await prepare();
      await capture(`bots-chat24-${name}-${mode}`);
    }
    await look('night'); await delay(200);
  };
  const store = () => chatBackend.latest;
  chatBackend.hooks.live = {
    start(sid, turnId, prompt) {
      liveRuns[sid] = { turnId, sessionTitle: 'Chat', prompt, text: '', startedAt: Date.now() / 1000, status: 'processing', stopping: false, permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
      liveBroadcast({ type: 'started', sessionId: sid, run: structuredClone(liveRuns[sid]) });
    },
    finish(sid, status) { liveFinish(sid, status); },
    text: sid => liveRuns[sid]?.text || '',
  };

  const restore = await isolateBotsCheck({ js, demoState }, { botsChat: undefined, botsAttention: { items: [], feed: [], events: {}, runs: {}, prefs: {}, failNext: null, responses: [] }, botsRoutines: undefined });
  try {
    demoState.botsLive = true;
    demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bots_redesign: true };
    await size(1440, 940);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await js("fetch('/api/agents').then(r => r.json()).then(() => true)");
    const core = demoState.botsCore;
    // A seated bot's Kip takes its own colour (a copied bot would keep the first bot's look).
    const seat = (id, fields) => { const found = core.agents.find(a => a.id === id); if (fields.color && !fields.avatar) fields = { ...fields, avatar: { ...(found || core.agents[0]).avatar, color: fields.color } };
      if (found) Object.assign(found, fields); else core.agents.push({ ...core.agents[0], id, ...fields }); };
    seat('b-nora', { name: 'Nora', role: 'Team lead', color: '#9fb4d8', status: 'working', needs_you: 0, enabled: true, hidden: false, order: 0, section: 'Orbit team' });
    seat('b-pia', { name: 'Pia', role: 'Designer', color: '#e7a3a0', status: 'working', needs_you: 1, status_detail: 'Refining cover', enabled: true, hidden: false, order: 1, section: 'Orbit team' });
    seat('b-milo', { name: 'Milo', role: 'Research', color: '#a8c49a', status: 'idle', needs_you: 0, enabled: true, hidden: false, order: 2, section: 'Orbit team' });
    await js("document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); true");
    await js("import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");
    await waitFor("document.documentElement.dataset.appMode === 'bots'");

    const thread = async title => (await call('/api/agents/b-pia/threads', 'POST', { title })).body.id;
    const sid = await thread('Launch cover');
    const older = await thread('Pitch deck pictures');
    await thread('Story tiles');
    store().root();
    store().seed(sid, [
      ...Array.from({ length: 8 }, (_, i) => [{ role: 'user', content: `Earlier idea ${i + 1}: a warmer ring?` }, { role: 'assistant', content: `Noted, idea ${i + 1} kept for later.` }]).flat(),
      { role: 'user', content: 'Can you make a launch cover for Kairos?' },
      { role: 'assistant', content: "Here's a first pass. I kept the ring clear and used the launch palette.",
        attachments: [{ id: 'att-cover3', name: 'Cover 3.png', filename: 'Cover 3.png', mime: 'image/png', url: '/chat-files/aaaaaaaaaaaaaaaaaaaaaaaa', created_at: Math.floor(Date.now() / 1000) - 600 }] },
      { role: 'user', content: 'Can you bring the title up a little?' },
      { role: 'assistant', content: "Yes. I'll keep the ring clear and leave the colour alone." },
    ]);
    store().seed(older, [{ role: 'user', content: 'Pictures for the deck' }, { role: 'assistant', content: 'Six pictures, one per slide.' }]);

    await navigate('botsShell', { agentId: 'b-pia', sessionId: sid });
    await waitFor("document.querySelectorAll('.bots-log .bots-msg').length >= 4");
    await delay(800);
    assert.ok(await exists('.bv-chat .bv-top .bv-convo'), 'the top line has the conversation button');
    assert.equal(await js("document.querySelector('.bv-convo-name').textContent"), 'Launch cover');
    assert.ok(await exists('#wt-bar .bv-tools.is-in-bar'), 'the page buttons sit in the top bar');
    assert.ok(await exists('.bots-msg.bot.bv-latest .bots-msg-tray [data-act="pin"]'), 'the latest bot message shows Pin');
    await waitFor("!!document.querySelector('.bv-made .bots-gallery-image img') && document.querySelector('.bv-made .bots-gallery-image img').complete");
    await both('chat');
    assert.deepEqual(await overflow(), [], 'the bot chat overflows nothing');

    // While it works: one status line, and Send becomes Stop. Then an approval tile in the stream.
    await js(`(() => { const n = document.querySelector('#chat-input'); n.value = 'Can you bring the title up a little more?'; n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
    await waitFor("!!document.querySelector('.bots-live')");
    liveChange(sid, { toolSteps: [{ id: 's1', label: 'Adjusting the title', status: 'running' }], toolEvents: [{ type: 'tool', name: 'edit_image', status: 'running', label: 'Adjusting the title' }] });
    await delay(700);
    await both('working');
    const asked = (await call('/api/bot-cards/__fixture/open', 'POST', { kind: 'approval', thread_id: sid, bot_id: 'b-pia', title: 'Save Cover 4 to Brand kit',
      details: { summary: 'Writes 1 file', target: 'Design files', tool: 'write_file', lines: [] } })).body;
    liveChange(sid, { permission: { id: 'perm-24', tool: 'write_file', title: 'Save Cover 4 to Brand kit', description: 'Writes 1 file', target: 'Design files' } });
    await js("document.dispatchEvent(new CustomEvent('kairos:bot-card')); true");
    await waitFor("document.querySelector('.bots-card-composer')?.textContent.includes('Save Cover 4')");
    await delay(500);
    // Kip's gold notice card (David, 2026-12-18): the head reads "Needs your OK" over the thin gold line; Deny and gold Allow once.
    const notice = await js("(() => { const c = document.querySelector('.bots-card-composer .kn-card.bv-notice'); return c && { kind: c.querySelector('.kn-head .kn-kind').textContent, border: getComputedStyle(c).borderTopColor, allow: !!c.querySelector('.kn-inner [data-action=\"allow-once\"]'), words: c.querySelectorAll('.bv-ok-word').length }; })()");
    assert.ok(notice, 'the approval is a gold notice card'); assert.equal(notice.kind, 'Needs your OK'); assert.ok(notice.allow, 'it keeps Allow once');
    assert.equal(notice.words, 0, 'the head says it once');
    assert.equal(await js("[...document.querySelectorAll('.bots-card-row')].filter(n => n.offsetParent && n.textContent.includes('Save Cover 4')).length"), 0, 'no grey line repeats the card');
    await both('approval');
    liveChange(sid, { permission: null });
    if (asked?.id) await call(`/api/bot-cards/__fixture/expire/${asked.id}`, 'POST', {});
    await js("document.dispatchEvent(new CustomEvent('kairos:bot-card')); true");
    store().complete(sid, 'done', 'Done. The title sits 18 px higher.');
    await waitFor("!document.querySelector('.bots-live')");
    await delay(400);

    // Reading earlier: the face shrinks to 44 px; the jump back to the latest sits above the prompt bar.
    await js("(() => { const t = document.querySelector('.bv-chat .bots-transcript'); t.scrollTop = 0; t.dispatchEvent(new Event('scroll')); return true; })()");
    await delay(700);
    assert.ok(await js("document.querySelector('.bots-shell').classList.contains('bv-reading')"), 'reading earlier shrinks the face');
    await both('earlier', () => js("(() => { const t = document.querySelector('.bv-chat .bots-transcript'); t.scrollTop = 0; t.dispatchEvent(new Event('scroll')); return true; })()").then(() => delay(400)));
    await js("(() => { const t = document.querySelector('.bv-chat .bots-transcript'); t.scrollTop = t.scrollHeight; return true; })()"); await delay(500);

    // The conversations menu, the bot's card, More.
    await click('.bv-convo'); await delay(400);
    assert.ok(await js("[...document.querySelectorAll('.bv-menu [role=menuitemradio]')].some(n => n.getAttribute('aria-checked') === 'true' && n.textContent.includes('Launch cover'))"), 'the open conversation is checked');
    await capture('bots-chat24-chats-night');
    await escape();
    await click('.bv-who'); await delay(500);
    assert.ok(await exists('.bv-card .bv-card-name'), 'the name opens the card');
    await both('card', async () => { if (!(await exists('.bv-card'))) { await click('.bv-who'); await delay(400); } });
    await escape();
    // The face in the details card opens the look sheet with every part, one section at a time (David, 2026-12-18).
    await click('.bv-who'); await delay(500);
    await click('.bv-card .bv-card-face');
    await waitFor("!!document.querySelector('.bv-look-sheet .bv-look-sections')");
    await delay(700);
    assert.deepEqual(await js("[...document.querySelectorAll('.bv-look-sections [role=tab]')].map(n => n.textContent)"), ['Body', 'Style', 'Eyes', 'Eyewear', 'Extras', 'Expression']);
    assert.equal(await js("document.querySelectorAll('.bv-look-parts .blp-shape .blp-tile').length"), 18, 'all eighteen shapes');
    await both('look-body');
    for (const [id, part, count] of [['style', 'texture', 12], ['eyes', 'eyes', 11], ['eyewear', 'glasses', 8], ['extras', 'extra', 16]]) {
      await click(`.bv-look-sections [data-section="${id}"]`); await delay(400);
      assert.equal(await js(`document.querySelectorAll('.bv-look-parts .blp-${part} .blp-tile').length`), count, `${id}: every choice`);
      assert.equal(await js(`[...document.querySelectorAll('.bv-look-parts .bv-look-row:not(.is-off)')].map(n => n.dataset.part).join()`), id === 'style' ? 'texture' : part);
      await capture(`bots-chat24-look-${id}-night`);
    }
    await click('.bv-look-sections [data-section="style"]'); await delay(300);
    await click('.bv-look-parts .blp-texture [data-value="clay"]'); await delay(1800);
    assert.equal(await js("document.querySelector('.bv-look-hint')?.textContent"), 'Drag to turn it · double-click to face front');
    await capture('bots-chat24-look-clay-night');
    await click('.bv-look-foot [data-action="cancel"]'); await delay(400);
    assert.equal(await exists('.bv-look-sheet'), false, 'Cancel closes the sheet');
    // Every 3D material draws a real 3D picture (WebGL into its canvas, not the flat fallback), turns, and after Save the page's
    // face draws it too (David, 2026-12-18: "make sure all the new 3d styles work perfectly").
    const painted = sel => js(`(() => { const host = document.querySelector(${JSON.stringify(sel)}); const c = host?.querySelector('canvas.kip-model');
      if (!c || c.style.display !== 'block' || !c.width) return 'no 3D canvas';
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let ink = 0, tones = new Set();
      for (let i = 3; i < d.length; i += 4 * 7) if (d[i] > 200) { ink++; tones.add((d[i - 3] >> 4) + ',' + (d[i - 2] >> 4) + ',' + (d[i - 1] >> 4)); }
      return ink > 200 && tones.size > 12 ? 'ok' : 'blank or flat: ' + ink + ' px, ' + tones.size + ' tones'; })()`);
    const fallbacks = [];
    await js("document.addEventListener('kip-fallback', e => (window.__kipFallback = (window.__kipFallback || 0) + 1), true); true");
    for (const material of ['soft3d', 'fluffy', 'clay', 'glass', 'plush']) {
      await click('.bv-who'); await delay(400);
      await click('.bv-card .bv-card-face');
      await waitFor("!!document.querySelector('.bv-look-sheet .bv-look-sections')");
      await click('.bv-look-sections [data-section="style"]'); await delay(250);
      await click(`.bv-look-parts .blp-texture [data-value="${material}"]`);
      await waitFor(`document.querySelector('.bv-look-preview kairos-mascot canvas.kip-model')?.style.display === 'block'`, 15000);
      await delay(900);
      assert.equal(await painted('.bv-look-preview kairos-mascot'), 'ok', `${material}: the sheet's preview draws in 3D`);
      // It turns: a quarter turn changes the picture.
      const before = await js("document.querySelector('.bv-look-preview canvas.kip-model').toDataURL().length");
      await js("document.querySelector('.bv-look-preview kairos-mascot').dispatchEvent(new CustomEvent('kip-turn', { detail: Math.PI / 2 })); true");
      await delay(700);
      assert.notEqual(await js("document.querySelector('.bv-look-preview canvas.kip-model').toDataURL().length"), before, `${material}: it turns`);
      await capture(`bots-chat24-look-3d-${material}-night`);
      await click('.bv-look-foot [data-action="save"]');
      await waitFor("!document.querySelector('.bv-look-sheet')");
      await waitFor(`document.querySelector('.bv-face kairos-mascot svg.ajar')?.dataset.finish === '${material}'`, 15000);
      await waitFor(`document.querySelector('.bv-face kairos-mascot canvas.kip-model')?.style.display === 'block'`, 15000);
      await delay(1200);
      assert.equal(await painted('.bv-face kairos-mascot'), 'ok', `${material}: the page's face draws in 3D after Save`);
      if (material === 'clay') await both('face-3d-clay');
    }
    assert.equal(await js('window.__kipFallback || 0'), 0, 'no 3D face fell back to flat');
    await click('#wt-bar .bv-tools > .bv-icon[aria-label="More"]'); await delay(500);
    await capture('bots-chat24-dots-night');
    await escape();

    // The panel: Work, then Shared.
    await click('.bv-panel-btn'); await delay(700);
    assert.ok(await exists('.bv-side .bv-seg'), 'the panel opens');
    await both('work');
    await click('.bv-seg [data-view="shared"]'); await delay(700);
    await both('shared', () => click('.bv-seg [data-view="shared"]').then(() => delay(500)));
    await click('.bv-side .sp-close'); await delay(300);

    // A call (kipCall.js, Kip's call with the bot's face; David 2026-12-18): the stage, the head's two keys, captions in the side card.
    const botCall = await js(`(async () => {
      const m = await import('/static/js/kipCall.js'), call = m._slot('b-pia').live.target;
      call.surface.update({ active: true, state: 'listening', startedAt: Date.now() - 134000 });
      call.surface.update({ active: true, state: 'speaking', busy: true }); call.surface.reply('The title sits 18 px higher now. Want the ring a touch smaller too?');
      await new Promise(done => setTimeout(done, 450));
      const root = document.querySelector('.bv-chat .kcl');
      return { shown: !root.hidden, status: root.querySelector('.kcl-status').textContent, words: root.querySelector('.kcl-words').textContent,
        keys: [...document.querySelectorAll('.bv-tools .kcl-head-key')].filter(n => n.offsetParent).length, barCall: !!document.querySelector('.bv-chat .bots-composer-call')?.offsetParent }; })()`);
    assert.ok(botCall.shown, 'the call has the page'); assert.match(botCall.status, /^Pia is speaking · 2:1\d$/);
    assert.equal(botCall.words, '“Want the ring a touch smaller too?”'); assert.equal(botCall.keys, 2, 'the head keeps the call\'s two keys');
    assert.equal(botCall.barCall, false, 'no Call in the prompt bar: the head has it');
    await both('call');
    await click('#wt-bar .bv-tools .kcl-head-key[aria-label="Live captions"]'); await delay(500);
    assert.ok(await exists('.bv-chat > .bv-card[data-view="captions"] .kcl-captions'), 'Live captions open in the side card');
    await both('call-captions');
    // Captions longer than the card scroll with the wheel (David, 2026-12-18: "i cant scroll in the live captions sidebar").
    const capBox = await js(`(async () => {
      const m = await import('/static/js/kipCall.js'), slot = m._slot('b-pia');
      for (let i = 0; i < 40; i += 1) slot.live.lines.push({ who: i % 2 ? 'you' : 'kip', text: 'Line ' + i + ' of what was said on the call, long enough to wrap once.' });
      slot.live.target.surface.reply('The last line.');
      await new Promise(done => setTimeout(done, 300));
      const list = document.querySelector('.bv-card[data-view="captions"] .kcl-cap-list');
      const box = (list.scrollHeight > list.clientHeight + 4 ? list : list.closest('.sp-body'));
      box.scrollTop = box.scrollHeight;
      const r = box.getBoundingClientRect();
      window.__capBox = box;
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(r.height / 2, 120)), long: box.scrollHeight > box.clientHeight + 40, top: box.scrollTop,
        hit: document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 120))?.className || '' }; })()`);
    assert.ok(capBox.long, 'the captions are longer than the card');
    assert.ok(capBox.top > 0, 'the captions start at their newest line');
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: capBox.x, y: capBox.y, button: 'none' });
    for (let i = 0; i < 4; i += 1) { await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x: capBox.x, y: capBox.y, deltaX: 0, deltaY: -120, button: 'none', buttons: 0, pointerType: 'mouse' }); await delay(60); }
    await delay(300);
    const capAfter = await js('window.__capBox.scrollTop');
    assert.ok(capAfter < capBox.top - 100, `the wheel scrolls the Live captions (${capBox.top} -> ${capAfter}, under the pointer: ${capBox.hit})`);
    // End call ends the call and gives the bot's page back (David, 2026-12-18: "i cant leave the call").
    assert.ok(await js("!!document.querySelector('.bv-chat .kcl:not([hidden]) .kcl-end')"), 'the stage has End call');
    await click('.bv-chat .kcl .kcl-end'); await delay(600);
    const ended = await js(`(() => { const page = document.querySelector('.bv-chat'), shell = page.closest('.is-calling, .has-kip-call');
      return { stage: !!page.querySelector('.kcl:not([hidden])'), pill: !!page.querySelector('.kcl-pill:not([hidden])'), calling: !!shell,
        captions: !!document.querySelector('.bv-card[data-view="captions"]:not([hidden])'), head: !document.querySelector('#wt-bar .bv-tools.is-calling'),
        prompt: !!document.querySelector('.bv-chat .chat-input-bar, .bv-chat .bots-composer')?.offsetParent }; })()`);
    assert.deepEqual(ended, { stage: false, pill: false, calling: false, captions: false, head: true, prompt: true }, 'End call ends the call and the bot\'s page comes back');
    // The call again, for the minimised view.
    await js(`import('/static/js/kipCall.js').then(m => { m._slot('b-pia').live.target.surface.update({ active: true, state: 'listening', startedAt: Date.now() - 134000 }); return true; })`); await delay(400);
    await click('#wt-bar .bv-tools .kcl-head-key[aria-label="Open the chat"]'); await delay(500);
    assert.ok(await js("!document.querySelector('.bv-chat .kcl-pill').hidden && document.querySelector('.bv-chat .kcl').hidden"), 'minimised: the call floats over the chat');
    await both('call-min');
    await js("import('/static/js/kipCall.js').then(m => { m._slot('b-pia').live.target.surface.update({ active: false, state: 'idle' }); return true; })"); await delay(300);

    // A new chat.
    // (The core fixture has no POST /api/agents/{id}/chat for these bots: the check makes the empty thread itself.)
    await click('.bv-convo'); await delay(400);
    assert.ok(await js("[...document.querySelectorAll('.bv-menu [role=menuitem]')].some(n => n.textContent.includes('New chat'))"), 'the menu starts a new chat');
    await escape();
    await navigate('botsShell', { agentId: 'b-pia', sessionId: await thread('New chat') });
    await waitFor("!!document.querySelector('.bots-empty-thread.bv-new')");
    await delay(500);
    await both('new');
    await navigate('botsShell', { agentId: 'b-pia', sessionId: sid });
    await waitFor("document.querySelectorAll('.bots-log .bots-msg').length >= 4");
    await delay(600);

    // Fourth set: Inbox, Routines, Access (the same page; the face 56 px, no conversation name).
    const at = Math.floor(Date.now() / 1000);
    demoState.botsAttention.items = [
      { id: 'item:review', kind: 'review', bot: 'b-pia', subject: 'Cover 4 is ready to review', body: 'The title moved up 18 px.', at: at - 1500, status: 'open', actions: ['approve', 'reply'], session: sid },
      { id: 'item:approval', kind: 'approval', bot: 'b-pia', subject: 'Save Cover 4 to Brand kit', body: 'Writes 1 file · Design files', at: at - 1400, status: 'open', actions: ['deny', 'allow'], session: sid },
      { id: 'item:report1', kind: 'report', bot: 'b-pia', subject: 'Story tiles, week 50', body: '6 images made\nSaved to Story tiles\n1 skipped: no source photo', at: at - 7200, status: 'open', actions: [], session: sid },
      { id: 'item:report2', kind: 'report', bot: 'b-pia', subject: 'Brand kit tidy', body: '2 duplicates removed', at: at - 86400 - 3600, status: 'open', actions: [], session: sid },
      { id: 'item:report3', kind: 'report', bot: 'b-pia', subject: 'Pitch deck pictures', body: 'Stopped: a logo file was missing', at: at - 3 * 86400, status: 'open', actions: [], session: older },
    ];
    demoState.botsAttention.prefs = { 'item:report3': { read: true } };
    await js("document.dispatchEvent(new Event('jarvis:agents-changed')); true");
    await click('.bots-sections-switch [data-section="inbox"], .bots-sections-switch [data-value="inbox"]').catch(() => js("[...document.querySelectorAll('.bots-sections-switch button, .bots-sections-switch [role=tab]')].find(n => /Inbox/.test(n.textContent)).click()"));
    await waitFor("!!document.querySelector('.bv-ib [data-id=\"item:approval\"]')");
    await delay(500);
    assert.ok(await exists('.bv-ib [data-id="item:approval"] [data-action="allow"]'), 'an approval line has Allow once');
    assert.ok(await exists('.bv-ib [data-id="item:review"] [data-action="later"]'), 'a decision line has Later');
    await both('inbox');
    await click('.bv-ib [data-id="item:report1"] [data-action="read"]');
    await waitFor("!!document.querySelector('.bv-side[data-view=\"report\"] .bv-report-from')");
    await delay(400);
    await both('report');
    await click('.bv-side .sp-close'); await delay(300);
    for (const [name, schedule, enabled] of [['Morning cover check', { kind: 'daily', time: '09:00', weekdays: [1, 2, 3, 4, 5] }, true], ['Story tiles refresh', { kind: 'daily', time: '08:00', weekdays: [1] }, true],
      ['Brand kit tidy', { kind: 'daily', time: '21:00' }, true], ['Pitch deck pictures', { kind: 'daily', time: '14:00', weekdays: [5] }, false]]) {
      const made = await call('/api/bot-routines', 'POST', { bot_id: 'b-pia', name, instructions: name, schedule, enabled });
      assert.equal(made.status, 200, JSON.stringify(made.body));
    }
    await js("[...document.querySelectorAll('.bots-sections-switch button, .bots-sections-switch [role=tab]')].find(n => /Routines/.test(n.textContent)).click(); true");
    // Routines, Inbox and Access open in the page's side card, as on Kip's page (David, 2026-12-18); Routines is Kip's routines card.
    await waitFor("document.querySelectorAll('.bv-card[data-view=\"routines\"] .km-row[data-routine-id]').length === 4");
    await delay(400);
    assert.equal(await js("document.querySelectorAll('.bv-card .km-row[data-routine-id] .sp-switch[aria-checked=\"false\"]').length"), 1, 'a paused routine is switched off');
    assert.ok(await exists('.bots-log .bots-msg'), 'the conversation stays beside the card');
    await both('routines');
    // Calendar, beside List (David, 2026-12-18): the page's month in the card, without its own switch, then back to the list.
    await click('.bv-card[data-view="routines"] .bv-rt-seg [data-view="calendar"]');
    await waitFor("!!document.querySelector('.bv-card[data-view=\"routines\"] .bv-cal-grid')");
    await delay(400);
    assert.equal(await js("[...document.querySelectorAll('.bv-card[data-view=\"routines\"] .bv-seg')].filter(n => n.offsetParent).length"), 1, 'one List / Calendar switch');
    await both('routines-calendar');
    await click('.bv-card[data-view="routines"] .bv-rt-seg [data-view="list"]');
    await waitFor("document.querySelectorAll('.bv-card[data-view=\"routines\"] .km-row[data-routine-id]').length === 4");
    await js("[...document.querySelectorAll('.bots-sections-switch button, .bots-sections-switch [role=tab]')].find(n => /Access/.test(n.textContent)).click(); true");
    await waitFor("!!document.querySelector('.bv-ac [data-row=\"approvals\"] .bv-seg') || !!document.querySelector('.bv-ac [data-row=\"approvals\"] .bv-faint')");
    await delay(800);
    assert.ok(await exists('.bv-ac .bv-ac-links [data-section="memory"]'), 'Everything else links to Memory');
    await both('access');
    assert.equal(await js("document.querySelectorAll('.bv-card.side-panel:not([hidden])').length"), 1, 'one side card at a time');
    // A setting from Access opens in the same side card, never the older panel beside the page; closing it goes back to Access (David, 2026-12-18).
    await click('.bv-ac .bv-ac-links [data-section="memory"]');
    await waitFor("!!document.querySelector('.bv-card[data-view=\"settings\"] .bots-acc-item[data-open=\"true\"] .bots-acc-body')");
    await delay(700);
    assert.equal(await js("document.querySelector('.bv-card[data-view=\"settings\"] .sp-title')?.textContent"), 'Memory');
    assert.equal(await exists('#bots-panel'), false, 'no older settings panel');
    await both('access-memory');
    await click('.bv-card[data-view="settings"] .sp-close'); await delay(500);
    assert.ok(await exists('.bv-card[data-view="access"] .bv-ac'), 'back to Access');
    // Every other setting from Access opens the same way, alone in the card with its own title (Computer is Kip's computer card).
    for (const [sec, title] of [['soul', 'Instructions'], ['skills', 'Skills'], ['permissions', 'Permissions and limits'], ['voice', 'Voice and alerts'], ['library', 'Library'], ['usage', 'Usage']]) {
      await click(`.bv-ac .bv-ac-links [data-section="${sec}"]`);
      await waitFor(`document.querySelector('.bv-card[data-view="settings"] .sp-title')?.textContent === '${title}' && !!document.querySelector('.bv-card[data-view="settings"] .bv-set-body .bots-panel > :not(.bots-panel-top)')`);
      await delay(900);
      assert.equal(await js("[...document.querySelectorAll('.bv-card[data-view=\"settings\"] :is(.bots-panel-top, .bots-tabs, .bots-acc-head)')].filter(n => n.offsetParent).length"), 0, `${sec}: only the setting itself shows`);
      await capture(`bots-chat24-set-${sec}-night`);
      await click('.bv-card[data-view="settings"] .sp-close'); await delay(400);
    }
    await click('.bv-ac .bv-ac-links [data-section="computer"]');
    await waitFor("!!document.querySelector('.bv-card[data-view=\"computer\"] .kx-screen')");
    await click('.bv-card[data-view="computer"] .sp-close'); await delay(400);
    await click('.bv-ac .bv-ac-links [data-section="its-computer"]');
    // Its computer is Kip's computer card (David, 2026-12-18), never the older workbench beside the page.
    await waitFor("!!document.querySelector('.bv-card[data-view=\"computer\"] .kx-screen')");
    await delay(900);
    assert.equal(await js("document.querySelector('.bv-card[data-view=\"computer\"] .sp-title')?.textContent"), 'Its computer');
    assert.equal(await exists('.bots-workbench'), false, 'no older workbench beside the page');
    await both('access-computer');
    await click('.bv-card[data-view="computer"] .sp-close'); await delay(500);
    await js("[...document.querySelectorAll('.bots-sections-switch button, .bots-sections-switch [role=tab]')].find(n => /Chat/.test(n.textContent)).click(); true");
    await delay(600);

    // Narrow: the list folds, the switch drops to its own line.
    await size(900, 940); await delay(500);
    await both('narrow');
    await click('.bv-panel-btn'); await delay(600);
    await both('narrow-panel');
    await click('.bv-side .sp-close'); await delay(300);
    await size(800, 940); await delay(500);
    await both('slim');
    assert.deepEqual(await overflow(), [], 'the slim chat overflows nothing');
    await size(1440, 940); await delay(400);

    // In a browser tab: the page's buttons on the top line.
    await js("document.documentElement.classList.remove('electron-shell'); true"); await delay(500);
    await both('browser');
    await js("document.documentElement.classList.add('electron-shell'); true");
  } finally {
    await js("document.documentElement.classList.remove('electron-shell'); true").catch(() => {});
    await restore();
  }
};
