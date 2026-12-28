// Message bots on the Team map as drawn (F105; host feature bots_message_card;
// Designs/Bots/Message bots and pinned bots). Run by ui-smoke behind --bots-message24-only:
//   node scripts/run-electron-test.cjs ui-smoke --bots-message24-only
//
// With real presses: the card from the top bar and from a team's menu, choosing on the map and by name, one message to five bots
// with one busy and one that fails, Try again for that one only, a second message that reaches nobody, the map's own place kept,
// Team settings in the card's place, a slim window, no bots at all, and the page without the feature. Each state is captured in
// Night and Parchment (bots-message24-<state>-<night|parchment>.png). The rules are in scripts/test_bots_message_card.cjs.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');
const chatBackend = require('./fixtures/bots-chat-backend.cjs');

module.exports = async ({ js, waitFor, delay, win, capture, demoState, base }) => {
  const q = JSON.stringify;
  const exists = selector => js(`!!document.querySelector(${q(selector)})`);
  const text = selector => js(`document.querySelector(${q(selector)})?.textContent || ''`);
  const all = (selector, read = 'n.textContent') => js(`[...document.querySelectorAll(${q(selector)})].map(n => ${read})`);
  // A press where the person would put it: the control must be on top at its own middle.
  const press = async (selector, label = '') => {
    const at = await js(`(() => { const n = [...document.querySelectorAll(${q(selector)})].find(n => !${q(label)} || n.textContent.trim() === ${q(label)}); if (!n) throw new Error('missing ' + ${q(selector)} + ' ' + ${q(label)});
      n.scrollIntoView({ block: 'nearest' }); const r = n.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, top = document.elementFromPoint(x, y);
      if (!(n === top || n.contains(top))) throw new Error('covered: ' + ${q(selector)} + ' by ' + (top?.className || top?.tagName)); return { x: Math.round(x), y: Math.round(y) }; })()`);
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, ...at, button: 'left', clickCount: 1 });
    await delay(180);
  };
  const type = async words => { await win.webContents.insertText(words); await delay(150); };
  const key = async (code, modifiers = []) => { for (const kind of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type: kind, keyCode: code, modifiers }); await delay(150); };
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${mode === 'parchment' ? "{ mode: 'default' }" : "{ mode: 'night' }"}))`);
  // A picture only once the look has changed over: halfway, its colours are neither one's.
  const still = () => waitFor("document.getAnimations().every(a => a.playState !== 'running' || !Number.isFinite(a.effect?.getComputedTiming?.().endTime))");
  const both = async name => {
    for (const mode of ['parchment', 'night']) { await look(mode); await delay(350); await still(); await capture(`bots-message24-${name}-${mode}`); }
  };
  const size = async (w, h) => { win.setContentSize(w, h); await delay(500); };
  const map = async () => {
    await js("document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'botsHome' } })); true"); await delay(300);
    await js("document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'botsTeamMap' } })); true");
    await waitFor("!!document.querySelector('.bots-team-canvas-host')"); await delay(700);
  };
  const askAgain = () => js("import('/static/js/botsRedesign.js').then(m => { m.forgetBotsRedesign(); return m.botsRedesignReady(); }).then(() => true)");
  const chips = () => all('.bm-chip-name');
  const place = () => js("document.querySelector('.bots-team-world').style.transform");
  const sent = () => Object.entries(demoState.botsChat?.sessions || {}).flatMap(([sid, s]) => [...s.messages.filter(m => m.role === 'user').map(m => m.content), ...s.queue.map(item => item.payload.text)].map(words => `${demoState.botsCore.threads.find(t => t.id === sid)?.agent_id || sid}: ${words}`));
  const open = "!!document.querySelector('.bm-card:not([hidden]) .bm-field')";

  const restore = await isolateBotsCheck({ js, demoState }, { botsChief: undefined, botsChat: undefined, botsRuntime: undefined });
  try {
    demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bots_redesign: true, bots_message_card: true };
    await size(1440, 940);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await js("fetch('/api/agents').then(r => r.json()).then(() => true)");
    const core = demoState.botsCore, first = core.agents[0];
    const seat = (id, order, section, name, role, color) => { const fields = { id, order, section, name, role, color, enabled: true, hidden: false, status: 'idle', avatar: { ...first.avatar, color } };
      const found = core.agents.find(a => a.id === id); if (found) Object.assign(found, fields); else core.agents.push({ ...first, ...fields }); };
    for (const agent of core.agents) agent.hidden = true;
    seat('b-nora', 0, 'Orbit team', 'Nora', 'Team lead', '#9fb4d8'); seat('b-pia', 1, 'Orbit team', 'Pia', 'Designer', '#e7a3a0');
    seat('b-milo', 2, 'Orbit team', 'Milo', 'Research', '#a8c49a'); seat('b-indigo', 3, 'Orbit team', 'Indigo', 'Editor', '#b7a9d6');
    seat('b-scout', 4, 'Desk', 'Scout', 'Job postings', '#d9b260'); seat('b-arch', 5, 'Desk', 'Archivist', 'Files notes', '#b9c3d6');
    demoState.botsChief = { chiefs: { 'team-orbit-team': 'b-nora', 'team-desk': 'b-scout' }, incidents: [], changes: [], setup: {}, log: [] };
    // Sends go through the real fetch; the check holds them (slow) or loses them (down) for one bot or for all.
    await js(`(() => { const real = window.fetch; window.__down = []; window.__noStart = []; window.__hold = 0; window.__sends = [];
      window.fetch = async (url, init) => { const path = String(url?.url || url), post = init?.method === 'POST';
        const chat = /\\/api\\/bot-chat\\/([^/]+)\\/send$/.exec(path), chats = /\\/api\\/agents\\/([^/]+)\\/threads$/.exec(path);
        if (chats && window.__noStart.includes(chats[1])) return new Response('{"detail":"no"}', { status: 500, headers: { 'content-type': 'application/json' } });
        if (chat && post) { window.__sends.push({ sid: chat[1], ...JSON.parse(init.body) }); await new Promise(r => setTimeout(r, window.__hold)); if (window.__down.includes(chat[1]) || window.__down.includes('*')) throw new TypeError('Failed to fetch'); }
        return real(url, init); }; return true; })()`);
    const main = id => js(`fetch('/api/agents/${id}/threads').then(r => r.json()).then(r => r.main_id)`);
    // Nora is made to be busy and Scout is looked for by its conversation, so both have one now; the card makes one for the bots that have none.
    for (const id of ['b-nora', 'b-scout']) if (!(await main(id))) assert.ok(await js(`fetch('/api/agents/${id}/threads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then(r => r.ok)`));
    const nora = await main('b-nora'), scout = await main('b-scout');
    await js("document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); true");
    await js("import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");
    await waitFor("document.documentElement.dataset.appMode === 'bots'");
    await js("localStorage.removeItem('kairos:bots-team-canvas'); true");
    await askAgain();
    await map();

    // Closed, then opened from the top bar: the map stands beside it.
    assert.ok(nora && scout, 'both have a conversation');
    await waitFor("document.querySelectorAll('.bv-map-tile').length === 2");
    assert.equal(await js("document.querySelector('.bm-open').getAttribute('aria-expanded')"), 'false');
    await both('closed');
    const before = await place();
    await press('.bm-open'); await waitFor(open);
    assert.ok(await exists('.bm-open[aria-expanded="true"]'));
    assert.deepEqual(await js("(() => { const r = document.querySelector('.bm-card').getBoundingClientRect(); return [Math.round(r.width), innerWidth - Math.round(r.right)]; })()"), [340, 8], 'the card is 340 px, 8 px in');
    assert.ok(await js("(() => { const card = document.querySelector('.bm-card').getBoundingClientRect().left; return [...document.querySelectorAll('.bv-map-tile')].every(n => n.getBoundingClientRect().right <= card); })()"), 'no team is under the card');
    assert.equal(await js("document.querySelector('.bm-send').disabled"), true, 'nothing to send yet');
    assert.equal((await all('.bv-map-bot .bv-pick')).length, 6, 'a box on every bot');
    assert.equal((await all('.bv-map-all')).length, 2, 'and on each team');
    await both('start');

    // On the map, then by name.
    await press('.bv-map-bot[data-bot-id="b-pia"]');
    assert.deepEqual(await chips(), ['Pia']); assert.ok(await js(open), 'choosing does not open the chat');
    assert.equal(await js("document.querySelector('.bv-map-all').getAttribute('aria-checked')"), 'mixed');
    await press('.bv-map-all'); assert.deepEqual(await chips(), ['Orbit team']);
    await press('.bm-who'); await waitFor("!document.querySelector('.bm-list').hidden");
    assert.deepEqual(await all('.bm-option-text > span:first-child'), ['Everyone', 'Orbit team', 'Nora', 'Pia', 'Milo', 'Indigo', 'Desk', 'Scout', 'Archivist']);
    await both('list');
    await type('sco'); assert.deepEqual(await all('.bm-option-text > span:first-child'), ['Scout']); await both('find');
    await key('Return'); assert.deepEqual(await chips(), ['Orbit team', 'Scout']);
    await type('zz'); assert.equal(await text('.bm-list'), 'Nothing found'); await both('nofind');
    await key('Escape'); assert.ok(await js("document.querySelector('.bm-list').hidden")); assert.ok(await js(open), 'Escape closes the list, not the card');
    await press('.bm-field'); await type('What is still open for the launch?');
    assert.deepEqual(await js("(() => { const add = document.querySelector('.bm-who'), a = add.getBoundingClientRect(), c = [...document.querySelectorAll('.bm-chip')].at(-1).getBoundingClientRect(); return [Math.abs((a.top + a.bottom) - (c.top + c.bottom)) < 3, a.left > c.right, getComputedStyle(add).backgroundColor, document.querySelector('.bm-to').offsetHeight]; })()"), [true, true, 'rgba(0, 0, 0, 0)', 40], 'Add stands after the chips, on their line, with no box of its own');
    assert.equal(await text('.bm-number'), '5 bots'); assert.equal(await js("document.querySelector('.bm-send').disabled"), false);
    await both('ready');

    // Five bots: one is busy, one does not get it.
    chatBackend.latest.session(nora).turn = { id: 'busy-1', text: 'Working' };
    await js("window.__noStart = ['b-scout']; window.__hold = 2500; true");
    await press('.bm-send');
    assert.equal(await text('.bm-result h3'), 'Sending to 5 bots'); assert.equal(await js("document.querySelector('.bm-send').disabled"), true);
    await capture('bots-message24-sending-night');
    await waitFor("document.querySelector('.bm-result h3')?.textContent === 'Sent to 4 of 5'");
    assert.deepEqual(await all('.bm-row', "n.querySelector('.bm-row-name').textContent + ': ' + n.querySelector('.bm-row-words').textContent"),
      ['Scout: Not sent. Its chat could not start.', 'Nora: Sent. Answers after this job.', 'Pia: Got it', 'Milo: Got it', 'Indigo: Got it']);
    assert.deepEqual(await all('.bm-again'), ['Try again'], 'one Try again, on the one that failed');
    assert.equal(await js("document.querySelector('.bm-field').value"), ''); assert.deepEqual(await chips(), ['Orbit team', 'Scout'], 'To stays');
    assert.deepEqual([(await all('.bv-map-mark.is-check')).length, (await all('.bv-map-mark.is-clock')).length, (await all('.bv-map-mark.is-circle-alert')).length, (await all('.bv-map-bot .bv-pick')).length], [3, 1, 1, 0], 'marks in place of the boxes');
    assert.equal(await text('.bm-live'), 'Sent to 4 of 5', 'read out once it is known');
    await both('result');
    assert.equal(sent().length, 4);

    // Closing keeps the failed one; trying again goes to it alone, once.
    await press('.bm-card .bv-icon[aria-label="Close"]');
    assert.equal(await place(), before, 'the map is back where it was'); assert.equal((await all('.bv-map-mark, .bv-map-bot .bv-pick')).length, 0);
    await press('.bm-open'); await waitFor(open); assert.equal(await text('.bm-result h3'), 'Sent to 4 of 5');
    await js("window.__noStart = []; window.__hold = 0; window.__sends = []; true");
    await press('.bm-again'); await waitFor("document.querySelector('.bm-result h3')?.textContent === 'Sent to all 5'");
    assert.deepEqual(await js('window.__sends.map(s => s.sid)'), [scout]);
    assert.match(await text('.bm-row'), /Got it on the second try/);
    assert.deepEqual(sent().sort(), ['b-indigo', 'b-milo', 'b-nora', 'b-pia', 'b-scout'].map(id => `${id}: What is still open for the launch?`));
    await both('fixed');

    // The connection drops as it is sent: nobody can know whether it arrived, so it does not say Not sent (AL4). One button for all.
    await js("window.__down = ['*']; true");
    await press('.bm-field'); await type('Send me your notes'); await key('Return', ['control']);
    await waitFor("document.querySelector('.bm-result h3')?.textContent === 'Not confirmed'");
    assert.deepEqual(await all('.bm-result:first-child .bm-again'), ['Try all again']);
    await both('lost');
    await js('window.__down = []; true');
    await press('.bm-result:first-child .bm-again'); await waitFor("document.querySelector('.bm-result h3')?.textContent === 'Sent to all 5'");
    assert.equal(sent().filter(line => line.endsWith('Send me your notes')).length, 5, 'each bot has it once');

    // A team's menu; Team settings takes the card's place, and the other way round.
    await press('.bm-card .bv-icon[aria-label="Close"]');
    await press('.bv-map-tile .bv-map-head .bots-icon-btn'); await waitFor("!!document.querySelector('.bv-menu')"); await delay(300);
    assert.match(await text('.bv-menu [role=menuitem], .bv-menu button'), /Message this team/); await both('menu');
    await press('.bv-menu [role=menuitem], .bv-menu button', 'Message this team'); await waitFor(open);
    assert.deepEqual(await chips(), ['Orbit team']); assert.equal(await js("document.activeElement.className"), 'bm-field');
    await press('.bv-map-tile .bv-map-head .bots-icon-btn'); await waitFor("!!document.querySelector('.bv-menu')"); await delay(300);
    await press('.bv-menu [role=menuitem], .bv-menu button', 'Team settings'); await waitFor("!!document.querySelector('.bv-map-side:not(.bm-card):not([hidden]) .bots-team-field')");
    assert.ok(!(await js(open)), 'one card at a time');
    await press('.bm-open'); await waitFor(open); assert.ok(await exists('.bv-map-side:not(.bm-card)[hidden]'));

    // A result opens that bot's own conversation.
    await js('window.__hold = 0; true'); await press('.bm-field'); await type('Hello'); await press('.bm-send');
    await waitFor("document.querySelector('.bm-result h3')?.textContent === 'Sent to all 4'");
    await press('.bm-row[data-bot-id="b-pia"] .bm-row-main'); await waitFor("location.pathname.includes('b-pia')");

    // A slim window: the card covers the map.
    await js("document.documentElement.classList.remove('electron-shell'); true");   // a phone or a browser: no window buttons up there
    await size(640, 900); await map(); await press('.bm-open'); await waitFor(open);
    assert.deepEqual(await js("(() => { const r = document.querySelector('.bm-card').getBoundingClientRect(); return [r.left, r.top, innerWidth - r.right].map(Math.round); })()"), [8, 8, 8], 'it covers the page, buttons and all');
    assert.ok(await js("document.documentElement.scrollWidth <= innerWidth"), 'nothing runs off the side'); await both('slim');
    await size(1440, 940); await js("document.documentElement.classList.add('electron-shell'); true");

    // No bots, then the page without the feature.
    for (const agent of core.agents) agent.hidden = true;
    await map(); await waitFor("!!document.querySelector('.bm-none:not([hidden])')");
    assert.deepEqual(await all('.bm-none h2, .bm-none button'), ['No bots yet', 'Ready-made', 'Make a bot']);
    assert.ok(!(await js("[...document.querySelectorAll('.bv-rest-tools .bv-btn')].some(n => /Message bots|Manage bots/.test(n.textContent) && n.offsetParent)")), 'no button that needs a bot');
    await both('none');
    for (const agent of core.agents) if (/^b-(nora|pia|milo|indigo|scout|arch)$/.test(agent.id)) agent.hidden = false;
    demoState.hostFeatures = { ...demoState.hostFeatures, bots_message_card: false };
    await askAgain(); await map();
    assert.ok(await exists('.bv-map-bot')); assert.ok(!(await exists('.bm-open, .bm-card')), 'off: today\'s page');
    await press('.bv-map-bot[data-bot-id="b-milo"]'); await waitFor("location.pathname.includes('b-milo')");
  } finally {
    await size(1440, 940).catch(() => {});
    await look('night').catch(() => {});
    demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bots_message_card: false };
    await askAgain().catch(() => {});
    await restore();
  }
};
