// The 2.4.0 Bots pages on a phone (390 x 844, host feature bots_redesign, on by default). Run by ui-smoke:
//   node scripts/run-electron-test.cjs ui-smoke --bots-phone24-only
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

module.exports = async ({ js, waitFor, delay, navigate, win, capture, demoState, base }) => {
  const q = JSON.stringify, original = win.getContentSize();
  const restore = await isolateBotsCheck({ js, demoState }, { botsChat: undefined, botsRooms: {}, botsRoomWork: undefined });
  const call = (path, method = 'GET', body) => js(`fetch(${q(path)}, {method:${q(method)},headers:{'Content-Type':'application/json'},body:${body ? q(JSON.stringify(body)) : 'undefined'}}).then(async r=>({status:r.status,body:await r.json().catch(()=>null)}))`);
  const survey = () => js(`(() => {
    const seen = n => { const r = n.getBoundingClientRect(); return n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && r.width > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth; };
    const name = n => (n.getAttribute('aria-label') || n.textContent.trim() || n.className).slice(0, 40);
    const all = [...document.querySelectorAll('#content button, #content a[href], #content [role=switch], .ms-menu-btn')].filter(seen);
    const box = n => { const r = n.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join(','); };
    const menu = document.querySelector('.ms-menu-btn'), m = menu && !menu.hidden && menu.getBoundingClientRect();
    return { view: document.documentElement.dataset.view, menu: m ? box(menu) : null, wide: document.documentElement.scrollWidth,
      off: all.filter(n => { const r = n.getBoundingClientRect(); return r.right > innerWidth + 1 || r.left < -1; }).map(n => name(n) + ' ' + box(n)),
      small: all.filter(n => n.getBoundingClientRect().height + (n.matches('.bv-switch') ? 24 : 0) < 43.5).map(n => name(n) + ' ' + box(n)),
      under: m ? [...document.querySelectorAll('#content :is(button, h1, h2, input)')].filter(seen).filter(n => { const r = n.getBoundingClientRect(); return r.left < m.right && r.right > m.left && r.top < m.bottom && r.bottom > m.top && !n.classList.contains('ms-menu-indent'); }).map(n => name(n) + ' ' + box(n)) : [] };
  })()`);
  const fine = async (name, width = 390) => {
    const found = await survey();
    assert.deepEqual({ wide: found.wide, off: found.off, small: found.small, under: found.under }, { wide: width, off: [], small: [], under: [] }, `${name}: nothing off the screen, under the menu button or smaller than 44 px`);
    return found;
  };
  const press = selector => js(`(() => { const n = [...document.querySelectorAll(${q(selector)})].find(x => x.getClientRects().length); if (!n) throw new Error('missing ' + ${q(selector)}); n.click(); return true; })()`);
  // What a finger at the middle of an element really touches.
  const reach = selector => js(`(() => { const n = document.querySelector(${q(selector)}), r = n.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!at && (n === at || n.contains(at)); })()`);
  try {
    win.setContentSize(390, 844);
    await win.loadURL(base); await waitFor("!!document.querySelector('.nc-cards')");
    const ids = [];
    for (const name of ['Ada', 'Bo']) ids.push((await call('/api/agents', 'POST', { name })).body.id);
    const room = (await call('/api/bot-rooms', 'POST', { name: 'Launch room', bot_ids: ids, setup_done: true })).body.id;

    // Bots home: the phone's menu button is beside the headline and opens the sidebar; the list's button is at the other end.
    await navigate('botsHome'); await waitFor("!!document.querySelector('.bb-title') && !document.querySelector('.ms-menu-btn').hidden"); await delay(700);
    await capture('bots-phone24-home'); await fine('Bots home');
    assert.ok(await reach('.ms-menu-btn') && await reach('.bb-head .bl-listbtn'), 'both buttons of the head can be pressed');
    // The list opens over its dimming: a finger on a bot reaches the bot, and opens it.
    await press('.bb-head .bl-listbtn'); await waitFor("!!document.querySelector('#bots-list.is-over .bl-bot') && document.querySelector('.ms-menu-btn').hidden"); await delay(500);
    await capture('bots-phone24-list');
    assert.ok(await reach('#bots-list .bl-bot') && await reach('#bots-list .bl-home') && await reach('#bots-list .bl-find-input'), 'the open list takes the press, not the dimming under it');
    assert.deepEqual(await js("[...document.querySelectorAll('#bots-list button')].filter(n => n.getClientRects().length && n.getBoundingClientRect().height < 43.5).map(n => n.textContent)"), []);
    await js("document.querySelector('.bl-scrim').click()"); await waitFor("!document.querySelector('#bots-list.is-over') && !document.querySelector('.ms-menu-btn').hidden");

    // Every other page: its own Back in place of the menu button, nothing off the screen, nothing too small.
    const pages = [['botsShell', { agentId: ids[0] }, '.bv-chat .bots-composer'], ['botsRoom', { roomId: room }, '.bots-room .bots-composer'], ['botsAutomations', {}, '.bv-rest-top'], ['botsTeamMap', {}, '.bv-map-bot'],
      ['botsMake', {}, '.bv-start'], ['botsMakeDefaults', {}, '.bv-swatch'], ['botsArchived', {}, '.bv-rest-top'], ['botsTemplates', {}, '.bv-rest-top'], ['botsInbox', {}, '.bv-rest-top'], ['botsNewRoom', {}, '.bv-rest-top'], ['botsSettings', {}, '.bv-set-group']];
    for (const [view, options, ready] of pages) {
      await navigate(view, options); await waitFor(`!!document.querySelector(${q(ready)})`); await delay(900);
      // One field, one box: the words of a prompt have no edge, ring or grip of their own, focused or not.
      if (view === 'botsShell' || view === 'botsRoom') for (const focused of [false, true]) {
        await js(`document.querySelector('.bots-composer textarea').${focused ? 'focus' : 'blur'}()`); await delay(250);
        assert.deepEqual(await js("(() => { const s = getComputedStyle(document.querySelector('.bots-composer textarea')); return [s.borderTopWidth, s.outlineStyle, s.boxShadow, s.resize]; })()"), ['0px', 'none', 'none', 'none'], `${view}, focused ${focused}: the prompt is one box`);
      }
      await capture(`bots-phone24-${view}`);
      assert.equal((await fine(view)).menu, null, `${view} has Back, not the menu button`);
      assert.ok(await reach('.bv-page-back'), `${view}: Back can be pressed`);
    }

    // The conversation menu: inside the screen, every row a finger's size, and Escape puts the focus back on its button.
    await navigate('botsShell', { agentId: ids[0] }); await waitFor("!!document.querySelector('.bv-chat .bots-composer') && !!document.querySelector('.bv-convo')?.getClientRects().length"); await delay(600);
    const menu = "[...document.querySelectorAll('.bots-menu:not([data-closing])')].at(-1)";
    await js("(() => { const n = document.querySelector('.bv-convo'); n.focus(); n.click(); return true; })()"); await waitFor(`!!${menu}?.querySelector('.bots-menu-row')`); await delay(400);
    await capture('bots-phone24-conversations');
    const menuFits = async name => assert.deepEqual(await js(`(() => { const m = ${menu}, r = m.getBoundingClientRect(); return { inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
      small: [...m.querySelectorAll('button')].filter(n => n.getClientRects().length && n.getBoundingClientRect().height < 43.5).map(n => n.textContent + ' ' + Math.round(n.getBoundingClientRect().height)), focus: m.contains(document.activeElement) }; })()`),
      { inside: true, small: [], focus: true }, `${name} fits a phone and takes the focus`);
    const leaveMenu = async opener => {
      await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true"); await waitFor(`!${menu}`);
      assert.ok(await js(`document.activeElement === document.querySelector(${q(opener)})`), `Escape puts the focus back on ${opener}`);
    };
    await menuFits('the conversation menu');
    // What can be done to one conversation: the longest of these menus.
    await js(`[...${menu}.querySelectorAll('.bots-menu-row')].find(n => n.querySelector('.bots-menu-row-label').textContent === 'This conversation').click(); true`);
    await waitFor(`[...(${menu}?.querySelectorAll('.bots-menu-row-label') || [])].some(n => n.textContent === 'Rename')`); await delay(400);
    await capture('bots-phone24-conversation-menu'); await menuFits('the menu of one conversation'); await leaveMenu('.bv-convo');
    const more = '.bv-tools button[aria-label="More"]';
    await js(`(() => { const n = document.querySelector(${q(more)}); n.focus(); n.click(); return true; })()`); await waitFor(`!!${menu}?.querySelector('.bots-menu-row')`); await delay(400);
    await capture('bots-phone24-more'); await menuFits('More'); await leaveMenu(more);
    // A smaller phone, 360 x 740: Bots home, a conversation and the New bot page.
    win.setContentSize(360, 740); await delay(500);
    for (const [view, options, ready] of [['botsHome', {}, '.bb-title'], ['botsShell', { agentId: ids[0] }, '.bv-chat .bots-composer'], ['botsMake', {}, '.bv-start']]) {
      await navigate(view, options); await waitFor(`!!document.querySelector(${q(ready)})`); await delay(900);
      await fine(`${view} at 360`, 360);
    }
    win.setContentSize(390, 844); await delay(500);

    // A bot's side cards: each opens whole, with a Close a finger can press.
    // Access is a page of its own while a bot can pick its model (bot_model_choice, on by default since 2026-12-24), and a card like the
    // others while it is off. (Outdated check, corrected: it knew the card only.)
    const features = demoState.hostFeatures;
    await navigate('home'); await navigate('botsShell', { agentId: ids[0] }); await waitFor("!!document.querySelector('.bv-chat .bots-composer')"); await delay(500);
    await press('.bots-sections-switch [aria-label^="Access"], .bots-sections-switch [title^="Access"]');
    await waitFor("[...document.querySelectorAll('.bv-ac [data-row=\"approvals\"]')].some(n => n.getClientRects().length)"); await delay(700);
    assert.equal(await js("[...document.querySelectorAll('.bv-card.side-panel')].filter(n => n.getClientRects().length).length"), 0, 'Access as a page has no card');
    await capture('bots-phone24-access-page'); await fine('Access page');
    // The three outward switches off, as below Full: their "Hold to allow" is a finger's size too.
    await call(`/api/agents/${ids[0]}/outward-switches`, 'PUT', { post: false, spend: false, delete: false });
    const access = async () => { await navigate('home'); await navigate('botsShell', { agentId: ids[0], section: 'access' }); await waitFor("[...document.querySelectorAll('.bv-ac [data-row=\"approvals\"]')].some(n => n.getClientRects().length)"); await delay(700); };
    await access();
    await waitFor("[...document.querySelectorAll('.bv-ac .bv-ac-hold')].filter(n => n.getClientRects().length).length === 3");
    await js("document.querySelector('.bv-ac [data-row=\"post\"]').scrollIntoView({ block: 'center', behavior: 'instant' })"); await delay(200);
    await capture('bots-phone24-access-holds'); await fine('Access page with the three switches off');
    await call(`/api/agents/${ids[0]}/outward-switches`, 'PUT', { post: true, spend: true, delete: true }); await access();
    assert.deepEqual(await js("[...document.querySelectorAll('.bv-ac .bv-row-title')].filter(n => n.getClientRects().length && n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).display !== 'inline').map(n => n.textContent)"), [], 'Access page: every row has its whole name'); assert.ok(await reach('.bv-page-back'), 'Access page: Back can be pressed');
    for (const name of ['Inbox', 'Routines', 'Access']) {
      if (name === 'Access') { demoState.hostFeatures = { ...(features || {}), bot_model_choice: false }; await win.loadURL(base); await waitFor("!!document.documentElement.dataset.appMode && !!document.querySelector('#view-content > *')"); await delay(600); }
      await navigate('home'); await navigate('botsShell', { agentId: ids[0] }); await waitFor("!!document.querySelector('.bv-chat .bots-composer')"); await delay(500);
      await press(`.bots-sections-switch [aria-label^="${name}"], .bots-sections-switch [title^="${name}"]`);
      await waitFor("[...document.querySelectorAll('.bv-card .sp-icon')].some(n => n.getClientRects().length)"); await delay(700);
      await capture(`bots-phone24-card-${name.toLowerCase()}`); await fine(`${name} card`);
    }
    demoState.hostFeatures = features; await win.loadURL(base); await waitFor("!!document.documentElement.dataset.appMode && !!document.querySelector('#view-content > *')"); await delay(600);
    for (const [name, view, options] of [['work', 'botsShell', { agentId: ids[0] }], ['team', 'botsRoom', { roomId: room }]]) {
      await navigate('home'); await navigate(view, options); await waitFor("!!document.querySelector('.bv-panel-btn')"); await delay(900);
      await press('.bv-panel-btn'); await delay(900);
      await capture(`bots-phone24-card-${name}`); await fine(`${name} card`);
      const head = await js("(() => { const card = [...document.querySelectorAll('.bv-card')].find(n => n.getClientRects().length), top = card.getBoundingClientRect().top, h = card.querySelector('.sp-head').getBoundingClientRect(), tabs = [...card.querySelectorAll('.sp-head .bv-seg > button')]; return { lines: new Set(tabs.map(n => Math.round(n.getBoundingClientRect().top))).size, inside: tabs.every(n => { const r = n.getBoundingClientRect(); return r.top >= top && r.bottom <= h.bottom; }), whole: tabs.every(n => n.scrollWidth <= n.clientWidth) }; })()");
      assert.deepEqual(head, { lines: 1, inside: true, whole: true }, `${name} card: its tabs stand on one line in its head`);
    }
    // The room's Work tab: with no jobs, taking the room over and back, then with one job in review and one that waits.
    const work = '.bv-side .bv-seg [data-view="work"]';
    await waitFor(`!!document.querySelector(${q(work)}) && !document.querySelector(${q(work)}).hidden`);
    await press(work); await waitFor("/No jobs in this room yet/.test(document.querySelector('.bv-work')?.textContent || '')"); await delay(300);
    await fine('Work with no jobs');
    const take = async (from, to) => { await js(`[...document.querySelectorAll('.bv-work button')].find(n => n.textContent.includes(${q(from)})).click()`);
      await waitFor(`(document.querySelector('.bv-work')?.textContent || '').includes(${q(to)})`); };
    await take('Take over the room', 'You have the room'); await take('Hand back', 'Take over the room');
    const none = { reassign: false, finish_partial: false }, file = n => ({ n, url: `/x/${n}`, changed: n > 1 ? 'Bigger title' : null });
    demoState.botsRoomWork = { calls: [], view: { room_id: room, unread: 0, quiet: null, takeover: { active: false, held_by_takeover: [], since: null },
      jobs: [{ root_id: 'as-1', cost: { ceiling_usd: 5, spent_usd: 1.5, floor: false }, brief_receipts: [], assignments: [
        { id: 'as-1', title: 'Draw the cover for the winter issue of the newsletter', assignee_bot_id: ids[0], state: 'review', generation: 0, blocked: null, due_at: null, status: 'reviewing', review_state: 'awaiting_person',
          files: [{ name: 'cover.png', path: 'cover.png', revision: 2, url: '/x', revisions: [file(1), file(2)] }], notes: 1, declined: 0, partial: false, options: none },
        { id: 'as-2', title: 'Edit the caption', assignee_bot_id: ids[1], state: 'blocked', generation: 0, blocked: { reason: 'Which launch date?', party: { kind: 'person' } }, due_at: null, status: 'needs_input',
          files: [], notes: 0, declined: 0, partial: false, options: { reassign: true, finish_partial: true } }] }] } };
    await press('.bv-side .bv-seg [data-view="team"]'); await delay(200); await press(work);
    await waitFor("document.querySelectorAll('.bv-work-card').length === 2"); await delay(300);
    await capture('bots-phone24-room-work'); await fine('Work with jobs');
    // Back leaves a bot for Bots home.
    await navigate('botsHome'); await navigate('botsShell', { agentId: ids[0] }); await waitFor("!!document.querySelector('.bv-chat .bv-page-back')"); await delay(400);
    await press('.bv-page-back'); await waitFor("document.documentElement.dataset.view === 'botsHome' && !document.querySelector('.ms-menu-btn').hidden");
  } finally {
    win.setContentSize(...original); await restore();
  }
};
