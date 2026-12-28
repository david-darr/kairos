// The room's Work card as drawn (Designs/Bots/spec.md room boards, a fourth tab of the side card), behind host feature
// bots_room_work. Run by ui-smoke behind --bots-roomwork-only:
//   node scripts/run-electron-test.cjs ui-smoke --bots-roomwork-only
// Seeds the Orbit team with one job: a cover in review (two versions), a blocked caption waiting on the person and a
// facts card that finished with part of it; then checks the rows, the compare pair, the brief receipt's links, the
// takeover and the actions the card sends, and captures each state in Night and Parchment (bots-roomwork-<state>-<mode>.png).
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

module.exports = async ({ js, waitFor, delay, navigate, win, capture, demoState, base, overflow }) => {
  const q = JSON.stringify;
  const call = (path, method, body) => js(`fetch(${q(path)}, { method: ${q(method)}, headers: { 'Content-Type': 'application/json' },
    body: ${body === undefined ? 'undefined' : q(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('missing ' + ${q(selector)}); n.click(); return true; })()`);
  const exists = selector => js(`!!document.querySelector(${q(selector)})`);
  const text = selector => js(`document.querySelector(${q(selector)})?.textContent || ''`);
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${mode === 'parchment' ? "{ mode: 'default' }" : "{ mode: 'night' }"}))`);
  const both = async name => {
    for (const mode of ['night', 'parchment']) { await look(mode); await delay(350); await capture(`bots-roomwork-${name}-${mode}`); }
    await look('night'); await delay(200);
  };

  const restore = await isolateBotsCheck({ js, demoState }, { botsRooms: {}, botsDelegation: undefined, botsRoom24: undefined, botsRoomWork: undefined });
  try {
    demoState.botsLive = true;
    demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bots_redesign: true };
    win.setContentSize(1440, 940); await delay(450);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await js("fetch('/api/agents').then(r => r.json()).then(() => true)");
    const core = demoState.botsCore;
    const seat = (id, fields) => { const found = core.agents.find(a => a.id === id); if (found) Object.assign(found, fields); else core.agents.push({ ...core.agents[0], id, ...fields }); };
    seat('b-nora', { name: 'Nora', role: 'Team lead', status: 'idle', needs_you: 0, enabled: true, hidden: false, order: 0, section: 'Orbit team' });
    seat('b-pia', { name: 'Pia', role: 'Designer', status: 'idle', needs_you: 1, enabled: true, hidden: false, order: 1, section: 'Orbit team' });
    seat('b-milo', { name: 'Milo', role: 'Research', status: 'idle', needs_you: 0, enabled: true, hidden: false, order: 2, section: 'Orbit team' });
    await js("document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); true");
    await js("import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");
    await waitFor("document.documentElement.dataset.appMode === 'bots'");
    const made = await call('/api/bot-rooms', 'POST', { name: 'Orbit team', context: 'Orbit launch', bot_ids: ['b-nora', 'b-pia', 'b-milo'],
      default_responder: { kind: 'member', bot_id: 'b-nora' }, setup_done: true });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const room = made.body;
    demoState.botsRooms.listRooms = true;
    demoState.botsDelegation = { assignments: [] };
    const rev = n => ({ n, url: `/api/bot-assignments/as-cover/files/${n}?path=cover.png`, changed: n > 1 ? 'Bigger title' : null });
    const none = { reassign: false, finish_partial: false };
    demoState.botsRoomWork = { calls: [], candidates: [{ bot_id: 'b-milo', name: 'Milo', state: 'available' }], view: { room_id: room.id, unread: 0, quiet: null,
      takeover: { active: false, held_by_takeover: [], since: null },
      jobs: [{ root_id: 'as-job', cost: { ceiling_usd: 5, spent_usd: 1.5, floor: false },
        brief_receipts: [{ revision: 2, changed: ['date'], invalidated: ['c-caption'], kept: [{ card_id: 'c-cover', assignment_id: 'as-cover', links: [{ name: 'cover.png', revision: 2, url: '/api/bot-assignments/as-cover/files/2?path=cover.png' }] }] }],
        assignments: [
          { id: 'as-cover', title: 'Draw the cover', assignee_bot_id: 'b-pia', state: 'review', generation: 0, blocked: null, due_at: Math.floor(Date.now() / 1000) + 86400,
            status: 'reviewing', review_state: 'awaiting_person', files: [{ name: 'cover.png', path: 'cover.png', revision: 2, url: '/x', revisions: [rev(1), rev(2)] }], notes: 1, declined: 0, partial: false, options: { ...none, reassign: true } },
          { id: 'as-caption', title: 'Edit the caption', assignee_bot_id: 'b-milo', state: 'blocked', generation: 0, blocked: { reason: 'Which launch date?', party: { kind: 'person' } },
            status: 'needs_input', files: [], notes: 0, declined: 0, partial: false, options: { ...none, reassign: true, finish_partial: true } }] }] } };
    const tid = room.threads[0].id, seeded = demoState.botsRooms.messages[room.id] ||= [], at = Math.floor(Date.now() / 1000) - 300;
    seeded.push({ id: 'm-ask-1', room_id: room.id, thread_id: tid, seq: 1, role: 'person', bot_id: null, text: 'Look up news about the harbour hall', kind: 'text', meta: {}, created_at: at },
      { id: 'm-ask-2', room_id: room.id, thread_id: tid, seq: 2, role: 'system', bot_id: null, text: 'Who should take this? Pick a bot, or mention one with @.', kind: 'chip', reply_to_id: null, send_id: null, run_id: null, turn_id: null,
        meta: { kind_hint: 'lead_ask', suggestions: [{ bot_id: 'b-milo', why: 'Can use web search' }, { bot_id: 'b-pia', why: 'Free now' }] }, created_at: at + 1 });
    await navigate('botsRoom', { roomId: room.id });
    await waitFor("!!document.querySelector('#wt-bar .bv-panel-btn')");
    await waitFor("document.querySelectorAll('.bv-ask-pick').length === 2");
    assert.match(await text('.bv-ask'), /Who should take this/, 'a room with no lead asks once');
    assert.match(await text('.bv-ask-pick[data-bot-id="b-milo"]'), /Milo\s*Can use web search/, 'the first pick says why');
    await click('.bv-ask-pick[data-bot-id="b-milo"]'); await delay(300);
    assert.match(await js("document.querySelector('.bots-composer textarea')?.value || ''"), /^@Milo /, 'a pick puts the mention in the prompt bar');
    await both('ask');
    await click('#wt-bar .bv-panel-btn'); await delay(800);
    await waitFor("!document.querySelector('.bv-side .bv-seg [data-view=\"work\"]')?.hidden");
    await click('.bv-side .bv-seg [data-view="work"]');
    await waitFor("!!document.querySelector('.bv-work-card')");
    assert.equal(await js("document.querySelectorAll('.bv-work-card').length"), 2);
    assert.match(await text('.bv-work-card[data-assignment="as-cover"] .bv-work-state'), /Review/);
    assert.match(await text('.bv-work-card[data-assignment="as-caption"]'), /Blocked/);
    assert.match(await text('.bv-work-card[data-assignment="as-caption"]'), /You · Which launch date\?/, 'a blocked card says who must act and why');
    assert.match(await text('.bv-work-card[data-assignment="as-cover"]'), /Due /);
    assert.equal(await js("document.querySelectorAll('.bv-work-card[data-assignment=\"as-cover\"] .bv-work-rev').length"), 2, 'the newest two versions sit side by side');
    assert.match(await text('.bv-caps'), /\$1\.50 of \$5\.00/, 'the money ceiling reads beside the job');
    assert.match(await text('[data-receipt="2"]'), /Brief changed: date · 1 sent back · 1 kept/);
    assert.equal(await js("document.querySelector('[data-receipt=\"2\"] a')?.getAttribute('href')"), '/api/bot-assignments/as-cover/files/2?path=cover.png', 'a kept card links to its accepted version');
    await both('card');
    assert.deepEqual(await overflow(), [], 'the Work card overflows nothing');

    await js("(() => { const n = document.querySelector('.bv-work-card[data-assignment=\"as-cover\"] .bv-work-note'); n.value = 'Make the title bigger'; return true; })()");
    await click('.bv-work-card[data-assignment="as-cover"] .bv-actions .bv-btn:nth-child(1)');   // Send back

    await delay(400);
    const calls = demoState.botsRoomWork.calls;
    assert.ok(calls.some(c => c.route === '/api/bot-assignments/as-cover/decline' && c.body.feedback === 'Make the title bigger'), 'Send back posts the decline with its words');
    await click('.bv-work-card[data-assignment="as-caption"] .bv-actions .bv-btn:nth-child(1)');   // Reassign: the person chooses who takes it
    await waitFor("!!document.querySelector('.bots-menu:not([data-closing]) .bots-menu-row')"); assert.ok(!demoState.botsRoomWork.calls.some(c => c.route.endsWith('/reassign')), 'nothing moves before that');
    await click('.bots-menu:not([data-closing]) .bots-menu-row'); await delay(300);
    assert.ok(demoState.botsRoomWork.calls.some(c => c.route === '/api/bot-assignments/as-caption/reassign' && c.body.to_bot_id === 'b-milo'), 'the screen calls /reassign');
    await click('.bv-work-card[data-assignment="as-caption"] .bv-actions .bv-btn:nth-child(2)'); await delay(300);   // Finish with what is done
    assert.ok(demoState.botsRoomWork.calls.some(c => c.route.endsWith('/as-caption/finish-partial')), 'Finish with what is done posts finish-partial');
    await click('.bv-side .bv-row'); await delay(500);   // Take over the room
    assert.ok(demoState.botsRoomWork.calls.some(c => c.route.endsWith('/takeover') && c.method === 'POST'), 'Take over posts the takeover');
    assert.match(await text('.bv-side .bv-row'), /You have the room/);
    await both('takeover');

    // A bot's profile on its Work card, and what an archived bot still has.
    demoState.botsRoomWork.profile = { bot_id: 'b-pia', name: 'Pia', role: 'Designer', last_verified: { assignment_id: 'as-cover', title: 'Draw the cover', excerpt: 'Four covers in the launch palette.', at: Math.floor(Date.now() / 1000) - 86400, verified_by: 'reviewer' },
      voice: { id: null }, current_task: null, pending_decisions: 1, spend_this_month: { cost_usd: 3.2, runs: 9, floor: true },
      outward: { post: { label: 'Post publicly', on: false }, spend: { label: 'Spend money', on: false }, delete: { label: 'Delete for good', on: false } }, outward_enforced: true };
    demoState.botsRoomWork.archived = [{ bot_id: 'b-old', name: 'Old helper', conversations: 4, routines: 2, rooms: 0 }];
    await navigate('botsShell', { agentId: 'b-pia' });
    await waitFor("!!document.querySelector('.bots-log, .bv-chat-empty, .bots-empty') || document.querySelectorAll('.bv-panel-btn').length > 0");
    await delay(1500);
    assert.deepEqual(await js("[...document.querySelectorAll('#wt-bar .bl-tools')].map(n => n.querySelectorAll('.bv-panel-btn').length)"), [1], 'leaving a room takes its buttons out of the top bar');
    if (!(await exists('.bv-side'))) { await js("[...document.querySelectorAll('.bv-panel-btn')].filter(n => n.offsetParent).at(-1).click(); true"); await delay(800); }
    await waitFor("/this month/.test(document.querySelector('.bv-side')?.textContent || '')");
    assert.match(await js("document.querySelector('.bv-side').textContent"), /\$3\.20 this month or more/, 'spend reads as a floor');
    assert.match(await js("document.querySelector('.bv-side').textContent"), /Draw the cover · checked by a teammate · yesterday/);
    assert.match(await js("document.querySelector('.bv-side').textContent"), /A change reaches2 jobs · 1 routine/, 'the card says what a change reaches');
    assert.ok(await exists('.bv-side [data-action="hear-voice"]'), 'the voice it speaks with can be heard, the default one too');
    assert.doesNotMatch(await js("document.querySelector('.bv-side').textContent"), /Post publicly|Spend money|Delete for good/, 'what it may do outside is on its Access');
    await both('profile');
    // Its Access has them, held to allow.
    const section = name => js(`[...document.querySelectorAll('.bots-sections-switch button, .bots-sections-switch [role=tab]')].find(n => n.textContent.includes('${name}')).click(); true`);
    await section('Access');
    await waitFor("!!document.querySelector('.bv-ac [data-row=\"post\"] .bv-ac-hold')");
    await js(`(async () => { const n = document.querySelector('.bv-ac [data-row="post"] .bv-ac-hold'); n.focus(); n.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
      await new Promise(done => setTimeout(done, 1000)); n.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 })); return true; })()`);
    await waitFor("document.querySelector('.bv-ac [data-row=\"post\"] .bv-ac-state')?.textContent === 'Allowed'");
    assert.ok(demoState.botsRoomWork.calls.some(c => c.route === '/api/agents/b-pia/outward-switches' && c.body.post === true), 'a switch is the person\'s PUT');
    await section('Chat'); await delay(400);
    // Choosing a team for a bot saves outside the Settings queue: it says what it reached all the same (withReach).
    await js(`import('/static/js/botsSectionTeam.js').then(m => {
      const host = document.createElement('div'); host.id = 'team-under-test'; document.body.append(host); window.__teamSaves = [];
      m.mount(host, { agentId: 'b-pia', agent: { id: 'b-pia', name: 'Pia', section: '' }, api: async (path, init) => {
        if (init?.method === 'PATCH') { window.__teamSaves.push([path, init.body]); return { agent: { id: 'b-pia', section: init.body.section } }; }
        return [{ id: 't1', name: 'Launch', chief_bot_id: null }]; } }); return true; })`);
    await waitFor("!!document.querySelector('#team-under-test select')");
    await js("(() => { const s = document.querySelector('#team-under-test select'); s.value = 'Launch'; s.dispatchEvent(new Event('change')); return true; })()");
    await waitFor("document.body.textContent.includes('Saved. This change reaches 2 jobs and 1 routine.')");
    assert.deepEqual(await js('window.__teamSaves'), [['/api/agents/b-pia', { section: 'Launch' }]], 'saved once, after the check');
    await js("(document.querySelector('#team-under-test').remove(), true)");
    core.agents.find(a => a.id === 'b-old') ? Object.assign(core.agents.find(a => a.id === 'b-old'), { hidden: true, hidden_at: Date.now() / 1000 - 9 * 86400 }) : core.agents.push({ ...core.agents[0], id: 'b-old', name: 'Old helper', role: 'Inbox sorter', enabled: true, hidden: true, hidden_at: Date.now() / 1000 - 9 * 86400 });
    await js("import('/static/js/botsArchived.js').then(m => m.openArchivedBots()).then(() => true)");
    await waitFor("!!document.querySelector('.bv-arch')");
    assert.match(await text('.bv-arch[data-agent="b-old"] .bv-row-detail'), /4 chats · 2 routines/, 'Archived shows what the bot still has');
    await both('archived');
  } finally {
    await js("document.documentElement.classList.add('electron-shell'); true").catch(() => {});
    await win.setContentSize(1440, 940);
    await restore();
  }
};
