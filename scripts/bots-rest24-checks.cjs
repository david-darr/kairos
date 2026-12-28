// The 2.4.0 rest pages as drawn (Designs/Bots/spec.md "Sixth set", the canvas's rest boards), behind host feature
// bots_redesign. Run by ui-smoke behind --bots-rest24-only:
//   node scripts/run-electron-test.cjs ui-smoke --bots-rest24-only
//
// Walks Archived (with bots, then none), Automations (list, New automation, an open automation, calendar), Templates
// (Explore, Import, Share), the Inbox page (Inbox, Notifications, Activity, Inspector) and Team map (tiles, the team menu,
// Team settings). Every state is captured in Night and Parchment (bots-rest24-<state>-<night|parchment>.png).
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

module.exports = async ({ js, waitFor, delay, win, capture, demoState, base }) => {
  const q = JSON.stringify;
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('missing ' + ${q(selector)}); n.click(); return true; })()`);
  const exists = selector => js(`!!document.querySelector(${q(selector)})`);
  const escape = () => js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true").then(() => delay(250));
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${mode === 'parchment' ? "{ mode: 'default' }" : "{ mode: 'night' }"}))`);
  const size = async (w, h) => { win.setContentSize(w, h); await delay(450); };
  const both = async (name, prepare) => {
    for (const mode of ['night', 'parchment']) {
      await look(mode); await delay(350);
      if (prepare) await prepare();
      // The page's own title starts under the top bar with its tabs, on every page drawn here.
      const title = await js("(t => { if (!t || t.closest('.bv-rest, #view-content')?.scrollTop) return null; return t.getBoundingClientRect().top - (document.querySelector('#wt-bar')?.getBoundingClientRect().bottom || 0); })(document.querySelector('#content .bv-rest-title'))");
      assert.ok(title === null || title >= 0, `${name}, ${mode}: the page's title is under the top bar (${title} px)`);
      await capture(`bots-rest24-${name}-${mode}`);
    }
    await look('night'); await delay(200);
  };
  const go = async (tab, ready, extra = {}) => {
    await js(`document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: ${q({ tab, ...extra })} })); true`);
    await waitFor(ready);
    await delay(600);
  };

  const restore = await isolateBotsCheck({ js, demoState }, { botsAutomations: undefined, botsChief: undefined,
    botsAttention: { items: [], feed: [], events: {}, runs: {}, prefs: {}, failNext: null, responses: [] } });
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
    seat('b-nora', { name: 'Nora', role: 'Team lead', color: '#9fb4d8', status: 'working', enabled: true, hidden: false, order: 0, section: 'Orbit team' });
    seat('b-pia', { name: 'Pia', role: 'Designer', color: '#e7a3a0', status: 'working', needs_you: 1, enabled: true, hidden: false, order: 1, section: 'Orbit team' });
    seat('b-milo', { name: 'Milo', role: 'Research', color: '#a8c49a', status: 'idle', enabled: true, hidden: false, order: 2, section: 'Orbit team' });
    seat('b-scout', { name: 'Scout', role: 'Job postings', color: '#d9b260', status: 'idle', enabled: true, hidden: false, order: 3, section: 'Desk' });
    seat('b-arch', { name: 'Archivist', role: 'Files notes', color: '#b9c3d6', status: 'idle', enabled: true, hidden: false, order: 4, section: 'Desk' });
    seat('b-old', { name: 'Old helper', role: 'Inbox sorter', color: '#c9b8a8', enabled: true, hidden: true, hidden_at: Date.now() / 1000 - 9 * 86400, order: 5, section: 'Orbit team' });
    demoState.botsChief = { chiefs: { 'team-orbit-team': 'b-nora', 'team-desk': 'b-scout' }, incidents: [], changes: [], setup: {}, log: [] };
    demoState.botsAutomations = { owning: true, seed: { a: 'b-scout', b: 'b-arch' } };
    await js("document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); true");
    await js("import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");
    await waitFor("document.documentElement.dataset.appMode === 'bots'");

    // Archived.
    await js("import('/static/js/botsArchived.js').then(m => m.openArchivedBots()).then(() => true)");
    await waitFor("!!document.querySelector('.bv-arch')");
    await delay(500);
    assert.equal(await js("location.pathname"), '/bots/archived', 'Archived is a page');
    assert.ok(await exists('#wt-bar .bv-rest-tools.is-in-bar'), 'Restore all and Delete all sit in the top bar');
    await both('archived');
    seat('b-old', { hidden: false });
    await js("document.dispatchEvent(new CustomEvent('jarvis:agents-changed')); true");
    await waitFor("!!document.querySelector('.bv-rest .bv-ib-clear')");
    await delay(400);
    await both('archived-none');

    // Automations.
    await js("localStorage.removeItem('kairos:bots-automations-view'); true");
    await go('botsAutomations', "!!document.querySelector('.bv-auto .bv-rt')");
    assert.ok(await exists('#wt-bar .bots-auto-new'), 'New automation sits in the top bar');
    await both('auto');
    await click('.bots-auto-new');
    await waitFor("!!document.querySelector('.bv-auto .bv-make-barhost')");
    await delay(400);
    const say = await js("(() => { const box = document.querySelector('#bv-auto-say'), bar = box.closest('.chat-input-bar').getBoundingClientRect(), s = getComputedStyle(box); return { share: box.getBoundingClientRect().width / bar.width, border: s.borderTopWidth, ring: s.boxShadow, resize: s.resize, fits: box.scrollHeight <= box.clientHeight + 1 }; })()");
    assert.ok(say.share > .9 && say.border === '0px' && say.ring === 'none' && say.resize === 'none' && say.fits, `the prompt takes the whole bar, as on New bot: ${JSON.stringify(say)}`);
    await both('auto-new');
    await click('.bots-auto-new'); await delay(300);
    await click('.bv-auto .bv-rt .bv-rt-open');
    await waitFor("!!document.querySelector('.bv-auto-side:not([hidden])')");
    await delay(500);
    await both('auto-open');
    await js("[...document.querySelectorAll('.bv-auto .bots-auto-mode button')].find(n => n.textContent === 'Calendar').click(); true");
    await delay(900);
    await both('auto-calendar');

    // Templates.
    await js("import('/static/js/botsTemplates.js').then(m => m.openTemplates()).then(() => true)");
    await waitFor("!!document.querySelector('.bv-tmpl-tile')");
    await delay(500);
    assert.equal(await js("location.pathname"), '/bots/templates', 'Templates is a page');
    await both('templates');
    await click('#wt-bar .bv-seg [data-view="import"]');
    await waitFor("!!document.querySelector('.bv-drop')");
    await delay(300);
    await both('templates-import');
    await click('#wt-bar .bv-seg [data-view="share"]');
    await waitFor("!!document.querySelector('.bv-tmpl [data-agent]')");
    await js("document.querySelectorAll('.bv-tmpl [data-agent] input')[0].click(); document.querySelectorAll('.bv-tmpl [data-agent] input')[1].click(); true");
    await delay(300);
    await both('templates-share');
    // Download shows what travels first; a secret keeps it from being saved and is named; another choice starts over.
    const lifecycle = () => demoState.botsLifecycle, saves = () => lifecycle().log.filter(e => e.route.endsWith('/packages/export')).length;
    const button = '.bv-tmpl [data-action="download"]', words = () => js("document.querySelector('.bv-tmpl > [role=status]').textContent");
    demoState.botsLifecycle = { inspect: null, import: null, log: [], exportPreview: { name: 'Two bots', bots: [{ key: 'nora', name: 'Nora', role: 'Team lead' }], sections: ['departments'],
      redacted: [{ kind: 'API key', location: 'Nora, instructions' }] } };
    await click(button);
    await waitFor("document.querySelector('.bv-tmpl .bots-lifecycle-warning')?.textContent === 'Remove API key at Nora, instructions before sharing.'");
    assert.deepEqual([saves(), await js(`document.querySelector('${button}').disabled`), await words()], [0, true, 'Not saved. Take out what the preview names first.']);
    assert.equal(await js("(() => { const r = document.querySelector('.bv-tmpl .bots-lifecycle-warning').getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight; })()"), true, 'where the secret is stands in the window');
    await both('templates-share-secret');
    lifecycle().exportPreview = { ...lifecycle().exportPreview, redacted: [] };
    await js("document.querySelectorAll('.bv-tmpl [data-agent] input')[1].click(); true");
    assert.deepEqual([await exists('.bv-tmpl .bots-package-preview'), await js(`document.querySelector('${button}').disabled`), await words()], [false, false, ''], 'another choice has not been seen yet');
    await click(button);
    await waitFor("!!document.querySelector('.bv-tmpl .bots-package-preview')");
    assert.deepEqual([saves(), await words()], [0, 'This is what travels. Press Download package again to save it.']);
    await both('templates-share-preview');
    // The second press saves it, once: the file as the server sent it. The save itself is caught, so no window asks where to put it.
    const picked = await js("[...document.querySelectorAll('.bv-tmpl [data-agent]')].filter(r => r.querySelector('input').checked).map(r => r.dataset.agent)");
    assert.ok(picked.length, 'a bot is chosen');
    await js(`(() => { const saved = window.__saved = [], blobs = {}, create = URL.createObjectURL, press = HTMLAnchorElement.prototype.click;
      URL.createObjectURL = blob => { const url = create.call(URL, blob); blobs[url] = blob; return url; };
      HTMLAnchorElement.prototype.click = function () { if (!this.download) return press.call(this); const entry = { name: this.download }; saved.push(entry); blobs[this.href].text().then(text => { entry.text = text; }); };
      window.__savedBack = () => { URL.createObjectURL = create; HTMLAnchorElement.prototype.click = press; }; })()`);
    await click(button);
    await waitFor("window.__saved[0]?.text !== undefined");
    await delay(300);
    const [file, ...more] = await js("window.__saved");
    assert.deepEqual([saves(), more.length, file.name, JSON.parse(file.text), await words()], [1, 0, 'bots.kairos.json', { kairos_package: 1 }, await js("!!window.jarvis") ? 'The file is ready: choose where to save it.' : "The file is ready. Look for it in your browser's downloads."]);
    assert.deepEqual([...lifecycle().log.find(e => e.route.endsWith('/packages/export')).body.bot_ids].sort(), [...picked].sort());
    await js("window.__savedBack(); true");
    demoState.botsLifecycle = undefined;

    // The Inbox page.
    const at = Math.floor(Date.now() / 1000);
    demoState.botsAttention.items = [
      { id: 'item:review', kind: 'review', bot: 'b-pia', subject: 'Cover 4 is ready to review', body: 'The title moved up 18 px.', at: at - 1500, status: 'open', actions: ['approve', 'reply'] },
      { id: 'item:question', kind: 'question', bot: 'b-scout', subject: 'Two new postings match', body: 'Backend roles in the city.', at: at - 3600, status: 'open', actions: ['respond'],
        questions: [{ question: 'Which should I apply for?', options: [{ label: 'Both' }, { label: 'Backend only' }, { label: 'Neither' }] }] },
      { id: 'item:report1', kind: 'report', bot: 'b-arch', subject: 'Weekly summary of notes', body: '14 notes filed, 3 merged', at: at - 7200, status: 'open', actions: [] },
      { id: 'item:report2', kind: 'report', bot: 'b-milo', subject: 'Launch facts checked', body: 'Date and venue match the brief', at: at - 9000, status: 'open', actions: [] },
      { id: 'item:done', kind: 'approval', bot: 'b-pia', subject: 'Save Cover 3 to Brand kit', body: '', at: at - 600, status: 'resolved', actions: [] },
    ];
    // Notifications, Activity and the Inspector, as on the boards.
    demoState.botsAttention.feed = [
      { id: 'n1', kind: 'done', agent_id: 'b-pia', title: 'Pia finished Cover 4', body: '', at: at - 300, read: false, pinned: false, target: null },
      { id: 'n2', kind: 'call', agent_id: 'b-nora', title: 'Nora called while you were away', body: '', at: at - 1400, read: false, pinned: false, target: null, call_back: { ring_id: 'ring-1' } },
      { id: 'n3', kind: 'done', agent_id: 'b-scout', title: 'Scout found 2 matches', body: '', at: at - 2400, read: false, pinned: false, target: null },
      { id: 'n4', kind: 'done', agent_id: 'b-arch', title: 'Archivist filed 14 notes', body: '', at: at - 5000, read: true, pinned: false, target: null }];
    const step = (id, bot, offset, label, detail, extra = {}) => ({ id, bot, at: at - offset, source: 'runtime', data: { label, detail, ...extra } });
    demoState.botsAttention.events = {
      'sess-pia': [step('e1', 'b-pia', 320, 'Read Cover 3', 'Design files', { run_id: 'run-a', duration_s: 0.4 }), step('e2', 'b-pia', 300, 'Drew Cover 4', 'Image tool', { run_id: 'run-a', duration_s: 31, type: 'image' }),
        step('e3', 'b-pia', 280, 'Asked to save to Brand kit', 'Waiting for you', { run_id: 'run-a', type: 'approval' }),
        step('e4', 'b-pia', 1500, 'Drew Cover 2', 'Stopped: the picture tool timed out', { run_id: 'run-b', duration_s: 60, type: 'image', ok: false })],
      'sess-nora': [step('e5', 'b-nora', 1200, 'Handed "Draw the cover" to Pia', 'Orbit team')],
      'sess-scout': [step('e6', 'b-scout', 2200, 'Checked 3 saved searches', 'Routine · 2 matches')] };
    demoState.botsAttention.runs = { 'sess-pia': [{ id: 'run-a', started_at: at - 330, ended_at: at - 289, outcome: 'completed', title: 'Bring the title up', cost_usd: 0.03 },
      { id: 'run-b', started_at: at - 1600, ended_at: at - 1480, outcome: 'failed', title: 'Make a launch cover', cost_usd: 0.11 }] };
    await js("import('/static/js/botsAttentionHost.js').then(m => m.openAttention('inbox')).then(() => true)");
    await waitFor("!!document.querySelector('.bv-attn .bv-ib .bv-ib-line')");
    await delay(700);
    assert.equal(await js("location.pathname"), '/bots/inbox', 'the Inbox is a page');
    assert.ok(await exists('.bv-ib-line[data-id="item:question"] .bv-ib-choices'), 'a question with options shows them as chips');
    await click('.bv-ib-line[data-id="item:question"] .bv-ib-choices .bv-chip');
    await delay(200);
    assert.equal(await js("document.querySelector('[data-action=\"send-answers\"]').disabled"), false, 'a pick readies Send answers');
    assert.ok(await exists('.bv-ib-group[data-group="done"]'), 'Done lists what finished today');
    await both('inbox');
    const ready = { notifications: '.bv-nt', activity: '.bv-act', inspector: '.bv-insp-run' };
    for (const view of ['notifications', 'activity', 'inspector']) {
      await click(`#wt-bar .bv-seg [data-view="${view}"]`);
      if (view === 'inspector') {
        await waitFor("document.querySelector('.bv-attn')?.dataset.view === 'inspector'");
        await js("import('/static/js/botsAttentionHost.js').then(m => m.openAttention('inspector', { sessionId: 'sess-pia', agentId: 'b-pia' })).then(() => true)");
      }
      await waitFor(`document.querySelector('.bv-attn')?.dataset.view === ${q(view)} && !!document.querySelector(${q(ready[view])})`);
      await delay(600);
      assert.equal(await js("document.querySelector('.bv-rest-title').textContent"), 'Inbox', 'the page keeps its title');
      assert.equal(await js("[...document.querySelectorAll('.bv-attn *')].some(n => [...n.childNodes].some(c => c.nodeType === 3 && c.textContent.trim() === 'null'))"), false, `${view}: no stray "null"`);
      assert.equal(await js("!!document.querySelector('.bv-attn .bv-seg [aria-checked=\"true\"]') || " + q(view) + " === 'activity'"), true, `${view}: the chosen option shows`);
      await both(view);
    }

    // Team map.
    await js("localStorage.removeItem('kairos:bots-team-canvas'); true");
    await go('botsTeamMap', "document.querySelectorAll('.bv-map-tile').length >= 2");
    assert.ok(await exists('.bv-map-bot.is-chief'), "a team's chief is outlined");
    await both('map');
    await click('.bv-map-tile .bv-map-head .bots-icon-btn');
    await waitFor("!!document.querySelector('.bv-menu')");
    await delay(300);
    await both('map-menu');
    await js("[...document.querySelectorAll('.bv-menu [role=menuitem], .bv-menu button')].find(n => /Team settings/.test(n.textContent)).click(); true");
    await waitFor("!!document.querySelector('.bv-map-side:not([hidden]) .bots-team-field')");
    await delay(600);
    await both('map-settings');
    await escape();

    // Narrow: the pages in one column at 500 px.
    await size(500, 900);
    await go('botsAutomations', "!!document.querySelector('.bv-auto .bv-auto-bar')");
    await js(`document.querySelector('.bv-auto-bar [data-value="list"]')?.click(); true`);
    await waitFor("!!document.querySelector('.bv-auto .bv-rt')");
    await delay(500);
    await capture('bots-rest24-auto-slim-night');
    await size(1440, 940);
  } finally {
    await look('night').catch(() => {});
    await restore();
  }
};
