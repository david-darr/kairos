// The 2.4.0 Bots pages as drawn (Designs/Bots/spec.md, the "Kairos Bots" canvas), in the renderer, behind host feature
// bots_redesign. Run by ui-smoke behind --bots-redesign-only:
//   node scripts/run-electron-test.cjs ui-smoke --bots-redesign-only
//
// The window is marked as the desktop app (no preload here, as window-tabs-checks.cjs does), so the Bots pages host the
// window's top bar. Every drawn state is captured in Night and Parchment (bots-redesign-<state>-<night|parchment>.png) to be
// laid beside the canvas's boards. Sample data copies the canvas's names (Nora, Pia, Milo, Indigo, Scout, Archivist).
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

module.exports = async ({ js, waitFor, delay, navigate, win, capture, demoState, base, overflow }) => {
  const q = JSON.stringify;
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('missing ' + ${q(selector)}); n.click(); return true; })()`);
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${mode === 'parchment' ? "{ mode: 'default' }" : "{ mode: 'night' }"}))`);
  const size = async (w, h) => { win.setContentSize(w, h); await delay(400); };
  // Both looks of one state. `prepare` (optional) puts the state back after a look change redraws.
  const both = async (name, prepare) => {
    for (const mode of ['night', 'parchment']) {
      await look(mode); await delay(350);
      if (prepare) await prepare();
      await capture(`bots-redesign-${name}-${mode}`);
    }
    await look('night'); await delay(200);
  };
  const now = Math.floor(Date.now() / 1000);

  const restore = await isolateBotsCheck({ js, demoState });
  try {
    demoState.botsLive = true;
    demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bots_redesign: true };
    await size(1440, 1040);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await js("fetch('/api/agents').then(r => r.json()).then(() => true)");
    const store = demoState.botsCore;
    const seat = (id, fields) => { const found = store.agents.find(a => a.id === id); if (found) Object.assign(found, fields); else store.agents.push({ ...store.agents[0], id, ...fields }); };
    seat('a1', { name: 'Scout', role: 'Job postings', color: '#d9b260', status: 'needs_you', needs_you: 1, enabled: true, hidden: false, order: 4 });
    seat('a2', { name: 'Archivist', role: 'Files notes', color: '#b9d2e3', status: 'working', needs_you: 0, status_detail: 'Sorting inbox notes', enabled: true, hidden: false, order: 5 });
    seat('b-nora', { name: 'Nora', role: 'Team lead', color: '#9fb4d8', status: 'working', needs_you: 0, status_detail: 'Orbit launch', progress: { title: 'Orbit launch', done: 2, total: 3 }, enabled: true, hidden: false, order: 0 });
    seat('b-pia', { name: 'Pia', role: 'Designer', color: '#e7a3a0', status: 'needs_you', needs_you: 1, enabled: true, hidden: false, order: 1 });
    seat('b-milo', { name: 'Milo', role: 'Research', color: '#a8c49a', status: 'idle', needs_you: 0, enabled: true, hidden: false, order: 2 });
    seat('b-indigo', { name: 'Indigo', role: 'Editor', color: '#8d86b8', status: 'off', needs_you: 0, enabled: false, hidden: false, order: 3 });
    // Electron's own window marks: the desktop app at desktop width, Windows, tabs in the bar.
    await js("document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); true");
    await js("import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");
    await waitFor("document.documentElement.dataset.appMode === 'bots'");
    // The canvas's teams: Orbit team (Nora, Pia, Milo) and Desk (Scout, Archivist); a room that needs the person.
    for (const id of ['b-nora', 'b-pia', 'b-milo']) seat(id, { section: 'Orbit team' });
    for (const id of ['a1', 'a2']) seat(id, { section: 'Desk' });
    demoState.botsRooms = { rooms: { 'room-orbit': { id: 'room-orbit', name: 'Orbit team', members: ['b-nora', 'b-pia', 'b-milo'], unread_count: 1, created_at: now - 86400 } } };
    demoState.botsAutomations = { owning: true, seed: { a: 'a1', b: 'a2' } };
    const item = (id, kind, bot, subject, body, ago, actions, status = 'open') => ({ id, kind, bot, subject, body, at: now - ago, status, actions });
    const inbox = [
      item('item:cover', 'review', 'b-pia', 'Cover 4 is ready to review', 'The title moved up 18 px. Nora checked the date and colours.', 600, ['approve', 'reply']),
      item('item:postings', 'question', 'a1', 'Two new postings match', 'Backend Engineer at Acme, Platform Engineer at Initech', 2400, ['reply', 'close']),
      item('item:ring', 'approval', 'b-nora', 'Keep the ring clear in every cover?', 'From cover 4 · expires after launch', 4200, ['allow', 'deny']),
      item('item:weekly', 'report', 'a2', 'Weekly summary of notes', '14 notes filed, 3 merged', 8000, ['reply', 'open']),
      item('item:facts', 'report', 'b-milo', 'Launch facts checked', 'Date and venue match the brief', 90000, ['reply', 'open']),
      item('item:apps', 'report', 'a1', 'Applications this week', '', 95000, ['reply', 'open']),
      item('item:brief', 'review', 'b-nora', 'Launch brief, page 1', '', 100000, [], 'resolved'),
      item('item:cover3', 'review', 'b-pia', 'Cover 3', 'Move the title up slightly', 110000, [], 'resolved'),
      item('item:remote', 'question', 'a1', 'Remote roles only?', '', 300000, [], 'resolved'),
    ];
    // The cover under review carries its picture, as the board draws it (services/bots_briefing.py picture_for).
    const cover = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 152"><rect width="240" height="152" fill="#211a15"/><circle cx="172" cy="76" r="52" fill="#b86a2c"/><circle cx="172" cy="76" r="44" fill="#e9a04a"/><circle cx="172" cy="76" r="36" fill="#f6dfaa"/></svg>';
    inbox[0].picture = { url: 'data:image/svg+xml,' + encodeURIComponent(cover), alt: 'Cover 4' };
    demoState.botsAttention.items = inbox;
    demoState.botsAttention.prefs = { 'item:apps': { read: true } };
    // The Bots row opens the Bots list as a dock over any tab, as Chats' row does its list (David, 2026-12-18): from Notes it
    // stays on Notes, the dock is the main sidebar's height, and its Home row opens Bots home.
    await navigate('notes'); await delay(400);
    await click('#rd-primary .rd-bots-row');
    await waitFor("!!document.querySelector('#rd-bots-popout.is-on .bl-bot')");
    await waitFor("document.querySelector('#rd-bots-popout .bl-inbox .bl-count')?.textContent === '3'");
    assert.equal(await js("document.documentElement.dataset.view"), 'notes', 'the Bots row opens the list, not Bots home');
    assert.ok(await js("(() => { const a = document.getElementById('sidebar').getBoundingClientRect(), b = document.getElementById('rd-bots-popout').getBoundingClientRect(); return Math.abs(a.top - b.top) < 1 && Math.abs(a.bottom - b.bottom) < 1; })()"), 'the dock is the main sidebar\'s height');
    assert.equal(await js("getComputedStyle(document.querySelector('#view-content')).fontFamily.split(',')[0]"), 'Jost', 'the open dock leaves the page its type');
    assert.equal(await js("document.querySelectorAll('#rd-bots-popout .bl-bot').length"), 6, 'the list shows every bot');
    assert.equal(await js("document.querySelector('#rd-bots-popout .bl-inbox .bl-count')?.textContent"), '3', 'Inbox counts what needs you');
    await capture('bots-redesign-dock-night');
    await click('#rd-bots-popout .bl-home');
    await waitFor("document.documentElement.dataset.view === 'botsHome' && !!document.querySelector('.bb-title')");
    await waitFor("!document.querySelector('#rd-bots-popout')");
    await delay(600);
    const text = sel => js(`document.querySelector(${q(sel)})?.textContent.trim() || ''`);
    assert.equal(await text('.bb-title'), '3 things need you');
    // The row toggles it; Keep open keeps it across pages.
    await click('#rd-primary .rd-bots-row'); await waitFor("!!document.querySelector('#rd-bots-popout.is-on .bl-bot')");
    assert.ok(await js("!!document.querySelector('#wt-bar .bl-tools.is-in-bar') || !document.querySelector('#wt-bar:not([hidden])')"), 'Make a bot sits in the top bar when there is one');
    await both('home');
    assert.deepEqual(await overflow(), [], 'Bots home overflows nothing');

    const tab = value => click(`.bb-switch [data-value="${value}"]`).then(() => delay(250));
    await tab('needs'); await both('needs', () => tab('needs'));
    await tab('reports'); await both('reports', () => tab('reports'));
    await tab('done'); await both('done', () => tab('done'));
    await tab('brief');

    // The list's menus and Find.
    await click('#rd-bots-popout .bl-icon[aria-label="New"]'); await delay(300);
    await capture('bots-redesign-plus-night');
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true"); await delay(200);
    await click('#rd-bots-popout .bl-icon[aria-label="More"]'); await delay(300);
    await capture('bots-redesign-more-night');
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true"); await delay(200);
    await js("(() => { const f = document.querySelector('#rd-bots-popout .bl-find-input'); f.focus(); f.value = 'pi'; f.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    await delay(800);
    assert.ok(await js("[...document.querySelectorAll('#rd-bots-popout .bl-caps')].some(n => n.textContent === 'Bots')"), 'Find shows a Bots group');
    await both('search');
    await js("(() => { const f = document.querySelector('#rd-bots-popout .bl-find-input'); f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()");
    await delay(300);

    await click('#rd-bots-popout .bl-keep');
    await click('#rd-bots-popout [data-agent-id="b-nora"], #rd-bots-popout .bl-bot');
    await waitFor("document.documentElement.dataset.view === 'botsShell'"); await delay(400);
    assert.ok(await js("!!document.querySelector('#rd-bots-popout.is-on')"), 'Keep open keeps the dock across pages');
    await click('#rd-bots-popout .bl-keep');
    await click('#rd-primary .rd-bots-row'); await waitFor("!document.querySelector('#rd-bots-popout')");
    await navigate('botsHome'); await waitFor("!!document.querySelector('.bb-title')"); await delay(400);

    // Narrow: the list button under 860 px of Bots area opens the dock too.
    await size(900, 1040); await delay(500);
    await both('narrow');
    await click('.bb-head .bl-listbtn'); await waitFor("!!document.querySelector('#rd-bots-popout.is-on')");
    await both('narrow-list', async () => { if (!(await js("!!document.querySelector('#rd-bots-popout.is-on')"))) await click('.bb-head .bl-listbtn'); await delay(400); });
    await click('#rd-primary .rd-bots-row'); await waitFor("!document.querySelector('#rd-bots-popout')");
    // Slim: the narrow desktop window just above 769 px; the Bots area under 560 px drops the lead picture and wraps.
    await size(800, 1040); await delay(500);
    assert.ok(await js("document.querySelector('#content').classList.contains('bw-560')"), 'an 800 px window leaves a Bots area under 560 px');
    await both('slim');
    assert.deepEqual(await overflow(), [], 'the slim page overflows nothing');
    // A phone: the same page in one column, the list behind its button (design chat, set 1 undrawn states).
    await size(420, 900); await delay(700);
    assert.ok(await js("!!document.querySelector('.bb-title') && getComputedStyle(document.querySelector('.bb-head .bl-listbtn')).display !== 'none'"), 'a phone shows the briefing with the list button');
    await both('phone');
    await size(1440, 1040); await delay(500);

    // All caught up: nothing open.
    demoState.botsAttention.items = inbox.filter(row => row.status !== 'open' || row.kind === 'report').map(row => (row.kind === 'report' ? { ...row, status: 'resolved' } : row));
    await js("document.dispatchEvent(new CustomEvent('jarvis:agents-changed')); true"); await delay(900);
    assert.equal(await text('.bb-title'), 'Nothing needs you');
    await both('clear');
    demoState.botsAttention.items = inbox;

    // In a browser tab: no top bar, the page's own Make a bot.
    await js("document.documentElement.classList.remove('electron-shell'); true");
    await js("document.dispatchEvent(new CustomEvent('jarvis:agents-changed')); true"); await delay(900);
    await both('browser');
    await js("document.documentElement.classList.add('electron-shell'); true");

    // No bots yet.
    const kept = store.agents.slice();
    store.agents.splice(0, store.agents.length);
    await js("document.dispatchEvent(new CustomEvent('jarvis:agents-changed')); true"); await delay(1000);
    await both('empty');
    assert.deepEqual(await js("[[...document.querySelectorAll('.bb-empty-tools button')].filter(n => n.getClientRects().length).map(n => n.textContent.trim()), document.querySelectorAll('.bb-tile:not(.bb-tile-new), .bl-bot').length]"), [['Ready-made', 'Make a bot'], 0], 'with no bots, the page offers to make one and draws none');
    store.agents.push(...kept);
  } finally {
    await js("document.documentElement.classList.remove('electron-shell'); true").catch(() => {});
    delete demoState.botsRooms; delete demoState.botsAutomations;
    await restore();
    void now;
  }
};
