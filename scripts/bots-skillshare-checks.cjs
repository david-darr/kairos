// The "Last screens" boards, rows 7 to 9 (2.4.0; host features skill_sharing_by_level and learning_offer): a bot at Full shares a
// skill (the Activity line with Undo, the skill's side card), a lower level asks first (the Inbox line and the card to read), and
// the one offer to turn learning on (Bots home and first run's last step). Every drawn state, in Night and Parchment.
//   node scripts/run-electron-test.cjs ui-smoke --bots-skillshare-only
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

module.exports = async ({ js, waitFor, delay, win, demoState, base, root = path.join(__dirname, '..') }) => {
  const q = JSON.stringify;
  const folder = process.env.SKILLSHARE_SHOTS || path.join(root, 'data', 'ui-review', 'skill-share');
  fs.mkdirSync(folder, { recursive: true });
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('missing ' + ${q(selector)}); n.click(); return true; })()`);
  const press = (scope, label) => js(`(() => { const n = [...document.querySelectorAll(${q(scope)} + ' button')].find(b => b.textContent.trim() === ${q(label)}); if (!n) throw new Error('no button ' + ${q(label)}); n.click(); return true; })()`);
  const text = selector => js(`document.querySelector(${q(selector)})?.innerText.replace(/\\s+/g, ' ').replace(/(^| )z z(?= )/g, '$1').replace(/  +/g, ' ').trim() || ''`);   // z z: a resting face
  const labels = selector => js(`[...document.querySelectorAll(${q(selector)} + ' button')].map(b => b.textContent.trim())`);
  const exists = selector => js(`!!document.querySelector(${q(selector)})`);
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode === 'night' ? 'night' : 'default')} }))`);
  const size = async (w, h = 900) => { win.setContentSize(w, h); await delay(450); };
  const shot = async (name, selector = '') => {
    await js("(document.querySelectorAll('#toast-host > .toast').forEach(t => t.remove()), document.activeElement?.blur?.(), true)");
    await delay(100);
    const box = selector ? await js(`(() => { const r = document.querySelector(${q(selector)}).getBoundingClientRect(); return { x: Math.max(0, Math.floor(r.x) - 20), y: Math.max(0, Math.floor(r.y) - 20), width: Math.ceil(r.width) + 40, height: Math.ceil(r.height) + 40 }; })()`) : undefined;
    fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage(box)).toPNG());
  };
  const both = async (name, selector) => { for (const mode of ['night', 'parchment']) { await look(mode); await delay(150); await shot(`${name}-${mode}`, selector); } await look('night'); };
  // Hold the page's next POST to a path until released, so the "going" states can be seen.
  const hold = part => js(`(() => { const real = window.fetch; window.__release = null; window.fetch = function (url, options) { if (String(url).includes(${q(part)}) && options?.method === 'POST') { window.fetch = real; return new Promise(done => { window.__release = () => done(real.call(window, url, options)); }); } return real.apply(window, arguments); }; return true; })()`);
  const release = () => js('(window.__release(), true)');
  const go = async (panel, ready, args = {}) => {
    await js(`(document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'botsHome' } })), true)`);
    await waitFor("document.getElementById('view-content')?.dataset.view === 'botsHome'");
    await js(`(document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'botsInbox', attentionPanel: ${q(panel)}, attentionArgs: ${q(args)} } })), true)`);
    await waitFor(ready); await delay(400);
  };
  const clean = async where => assert.equal(await js("[...document.querySelectorAll('.bv-rest *, .bss *, .bss-learn *')].some(n => [...n.childNodes].some(c => c.nodeType === 3 && /^(null|undefined|NaN)$/.test(c.textContent.trim())))"), false, `${where}: no stray null`);

  const saved = { botsSectionModules: demoState.botsSectionModules, knowHow: demoState.knowHow, fieldReports: demoState.fieldReports, skillShares: demoState.skillShares };
  const restore = await isolateBotsCheck({ js, demoState }, { botsSkills: undefined, botsAutomations: undefined });
  const startMode = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const today = (h, m) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.getTime() / 1000; };
  const steps = ['Look at each picture and name what is in it.', 'Write one line, under 90 characters.', 'Keep the same voice across the set.', 'Leave out names unless you were given them.'];
  const card = (extra = {}) => ({ bot: { id: 'b-pia', name: 'Pia' }, name: 'caption-writer', description: 'Writes short picture captions in one voice.', state: 'shared', sha256: 'a'.repeat(64), skill_md: '',
    sections: [{ title: 'When to use it', text: 'Someone asks for captions for one or more pictures.' }, { title: 'Steps', steps }, { title: 'Watch out for', text: 'No jokes about people in the picture.' }],
    shared_at: today(0, 5), shared_by: 'bot', updated_at: null, stopped_at: null, who: [{ id: 'b-nora', name: 'Nora' }, { id: 'b-rex', name: 'Rex' }, { id: 'b-scout', name: 'Scout' }], own: [],
    can_use_old: false, can_share: true, sharing_off: false, outside: '', wont_share_again: false, ...extra });
  const line = '.bss-act[data-id="share1"]', ask = '.bv-ib-line[data-id="skill:r1"]', side = '.bss-side';
  const request = (extra = {}) => ({ id: 'r1', bot_id: 'b-pia', name: 'caption-writer', state: 'ask', at: today(0, 5), card: card({ state: 'private' }), who: 'Nora, Rex, Scout and every new bot', ...extra });
  const seedInbox = extra => { demoState.skillShares = { cards: { 'b-pia/caption-writer': card({ state: 'private' }) }, requests: [request(extra)], fail: {} }; };
  const start = async () => { await js("(localStorage.setItem('kairos:app-mode', 'kairos'), true)"); await win.loadURL(base); await waitFor("!!document.querySelector('.nc-cards')"); await js("import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)"); await waitFor("document.documentElement.dataset.appMode === 'bots'"); };
  try {
    demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bots_redesign: true };
    await size(1440);
    await js("fetch('/api/agents').then(r => r.json()).then(() => true)");
    const agents = demoState.botsCore.agents;
    for (const [id, name, role, color] of [['b-nora', 'Nora', 'Team lead', '#9fb4d8'], ['b-pia', 'Pia', 'Designer', '#e7a3a0'], ['b-rex', 'Rex', 'Stock and receipts', '#a8c49a'], ['b-scout', 'Scout', 'Research', '#d9b260']]) {
      const fields = { ...agents[0], id, name, role, color, avatar: { ...agents[0].avatar, color }, enabled: true, hidden: false, status: 'idle', needs_you: 0 };
      const found = agents.find(a => a.id === id); if (found) Object.assign(found, fields); else agents.push(fields);
    }
    for (const bot of agents) if (!['b-nora', 'b-pia', 'b-rex', 'b-scout'].includes(bot.id)) bot.hidden = true;
    const event = (id, bot, at, label, detail, extra = {}) => ({ id, bot, at, source: 'kairos-runtime', data: { label, detail }, ...extra });
    const events = () => ({
      'sess-pia': [event('share1', 'b-pia', today(0, 5), 'Shared /caption-writer with every bot', 'Skill · Pia’s own idea', { share: { bot_id: 'b-pia', name: 'caption-writer', state: 'shared', undo: true, undone_at: null } }),
        event('e2', 'b-pia', today(0, 4), 'Wrote captions for 6 pictures', 'Orbit team')],
      'sess-rex': [event('e1', 'b-rex', today(0, 6), 'Sorted 14 receipts', 'Routine · 2 need a date'), event('e5', 'b-rex', today(0, 0) - 3600, 'Updated the stock sheet', 'Routine · 41 lines')],
      'sess-scout': [event('e3', 'b-scout', today(0, 3), 'Checked 3 saved searches', 'Routine · 2 matches')], 'sess-nora': [event('e4', 'b-nora', today(0, 2), 'Handed “Draw the cover” to Pia', 'Orbit team')] });
    const others = [
      { id: 'item:q', kind: 'question', bot: 'b-scout', subject: 'Which postings should I keep?', body: 'Two new ones match', at: today(0, 4), status: 'open', actions: ['respond'] },
      { id: 'item:rep', kind: 'report', bot: 'b-rex', subject: 'Receipts, week 51', body: '14 sorted, 2 need a date', at: today(0, 6), status: 'open', actions: [] },
      { id: 'item:done', kind: 'approval', bot: 'b-nora', subject: 'Send the cover to the printer', body: 'Allowed once', at: today(0, 1), status: 'resolved', actions: [] }];

    // -- features off: the pages are today's ----------------------------------------------------------------------------
    delete demoState.skillShares; delete demoState.knowHow; demoState.fieldReports = [];
    demoState.botsAttention.events = events(); demoState.botsAttention.items = others.map(o => ({ ...o }));
    await start();
    await go('activity', "!!document.querySelector('.bv-act')");
    assert.equal(await exists('.bss-act, .bss-btn'), false, 'off: the Activity page as it was, no Undo');
    await go('inbox', "!!document.querySelector('.bv-ib-line')");
    assert.equal(await text('#wt-bar .bv-seg [data-view="inbox"]') || await text('.bv-seg [data-view="inbox"]'), 'Inbox', 'off: no count in the switch');
    assert.equal(await exists('.bss-learn, .bss-line'), false, 'off: nothing new');
    assert.equal(await js("performance.getEntriesByType('resource').some(r => /know-how\\/offer|skill-shares/.test(r.name))"), false, 'off: nothing new is asked of the server');

    // -- row 7: the Activity line ----------------------------------------------------------------------------------------
    demoState.fieldReports = ['skill_sharing_by_level', 'learning_offer'];
    demoState.skillShares = { cards: { 'b-pia/caption-writer': card() }, requests: [], fail: {} };
    await start();
    await go('activity', `!!document.querySelector('${line}')`);
    assert.deepEqual(await js("[...document.querySelectorAll('.bss-day > h3')].map(n => n.textContent)"), ['Today', 'Yesterday']);
    assert.equal(await text(`${line} .bss-act-text`), 'Shared /caption-writer with every bot Skill · Pia’s own idea');
    await clean('activity');
    await both('Share-activity'); await both('Share-line-before', line);
    await hold('/skill-shares/'); demoState.skillShares.fail.stop = 1;
    await press(line, 'Undo'); await waitFor(`document.querySelector('${line}').textContent.includes('Undoing')`);
    await both('Share-line-going', line);
    await release(); await waitFor(`!!document.querySelector('${line} [role="alert"]')`);
    assert.match(await text(line), /Could not undo Try again/);
    await both('Share-line-failed', line);

    // -- row 7: the skill's card -----------------------------------------------------------------------------------------
    await click(`${line} [data-action="skill"]`); await waitFor(`!!document.querySelector('${side} .bss-foot')`);
    assert.match(await text(side), /^\/caption-writer Shared with every bot Writes short picture captions in one voice\. Shared By Pia, today at .* Who has it Nora, Rex, Scout, and every new bot Read the skill Stop sharing$/);
    await both('Share-skill', side); await both('Share-page');
    const overlap = await js(`document.querySelector('.bv-rest-col').getBoundingClientRect().right <= document.querySelector('${side}').getBoundingClientRect().left`);
    assert.ok(overlap, 'the page keeps to the room beside the card');
    assert.ok(await exists(`${side} [data-action="read"]`)); await press(side, 'Read the skill'); assert.match(await text(`${side} .bss-text`), /When to use it .* Steps 1\. Look at .* Watch out for/);
    await press(side, 'Read the skill');
    demoState.skillShares.fail.stop = 1;
    await press(side, 'Stop sharing'); await waitFor(`!!document.querySelector('${side} .bss-bad')`);
    assert.deepEqual(await labels(`${side} .bss`), ['Stop sharing']); assert.equal(await text(`${side} .bss-bad`), 'Could not stop sharing. Try again.');
    await both('Share-card-fail', side);
    await press(side, 'Stop sharing'); await waitFor(`document.querySelector('${side} .bss-status').dataset.state === 'stopped'`);
    assert.match(await text(side), /Only Pia has it .* Until today Every bot had it for .* From now on Pia won’t share this version again by itself Read the skill Share again$/);
    await both('Share-card-undone', side);
    await waitFor(`document.querySelector('${line}').textContent.includes('Undone. Only Pia has it')`);
    await both('Share-line-undone', line);
    await press(side, 'Share again'); await waitFor(`document.querySelector('${side} .bss-status').dataset.state === 'shared'`);
    assert.match(await text(side), /By you, today/);
    await js(`(document.querySelector('${side} .sp-close').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)`);
    assert.equal(await exists(side), false, 'Escape closes the card');
    const reopen = async (name, extra) => { demoState.skillShares.cards['b-pia/caption-writer'] = card(extra); await click(`${line} [data-action="skill"]`); await waitFor(`!!document.querySelector('${side} .bss-foot')`); await both(name, side); };
    await reopen('Share-card-own', { who: [{ id: 'b-nora', name: 'Nora' }, { id: 'b-scout', name: 'Scout' }], own: [{ id: 'b-rex', name: 'Rex' }] });
    assert.match(await text(side), /Not changed Rex keeps its own skill with this name/);
    await reopen('Share-card-update', { shared_at: today(0, 5) - 7 * 86400, updated_at: today(0, 5), can_use_old: true });
    assert.deepEqual((await labels(`${side} .bss-foot`)), ['Use the old version', 'Stop sharing']);
    await press(side, 'Use the old version'); await waitFor(`document.querySelector('${side}').textContent.includes('has the old version')`);
    assert.deepEqual((await labels(`${side} .bss-foot`)), ['Stop sharing'], 'only while an older version is kept');
    demoState.botsAttention.events = events();
    await size(900); await go('activity', `!!document.querySelector('${line}')`); await both('Share-activity-narrow');
    assert.equal(await js("document.querySelector('.bv-rest').scrollWidth <= document.querySelector('.bv-rest').clientWidth + 1"), true, '900 px: nothing runs out sideways');
    await click(`${line} [data-action="skill"]`); await waitFor(`!!document.querySelector('${side} .bss-foot')`); await both('Share-card-narrow');
    await size(1440);

    // -- row 8: the Inbox line -------------------------------------------------------------------------------------------
    seedInbox(); await go('inbox', `!!document.querySelector('${ask}')`);
    assert.match(await text(`${ask} .bv-ib-text`), /^Pia · Skill · \S+ Share \/caption-writer with every bot\? Writes short picture captions in one voice\.$/);
    assert.deepEqual(await labels(ask), ['Read', 'Don’t share', 'Share']);
    assert.match(await js("document.querySelector('.bv-seg [data-view=\"inbox\"]').textContent"), /^Inbox 2$/);
    await clean('inbox'); await both('Ask-inbox');
    demoState.skillShares.fail.share = 1;
    await press(ask, 'Share'); await waitFor(`!!document.querySelector('${ask} [role="alert"]')`);
    assert.match(await text(ask), /Could not share it\. Nothing changed\. Don’t share Try again$/);
    await both('Ask-line-failed', ask);
    await press(ask, 'Try again'); await waitFor(`document.querySelector('${ask}').dataset.state === 'shared'`);
    assert.match(await text(ask), /Nora, Rex, Scout and every new bot have it Shared Undo$/);
    assert.ok(await exists(`[data-group="needs"] ${ask}`), 'the answered line stays where it was');
    await both('Ask-line-yes', ask);
    await press(ask, 'Undo'); await waitFor(`document.querySelector('${ask}').dataset.state === 'not-shared'`);
    assert.match(await text(ask), /Pia won’t ask again about this version Not shared$/); assert.ok(await exists(`${ask} [data-action="undo"][aria-label="Undo"]`));
    await both('Ask-line-no', ask);
    await go('inbox', `!!document.querySelector('${ask}')`);
    assert.ok(await exists(`[data-group="done"] ${ask}`), 'after leaving the page it is under Done');
    for (const [name, extra, said] of [['changed', { state: 'changed', changed_at: today(0, 6) }, /Pia changed it at .*Read the new version first Don’t share Read again$/], ['gone', { state: 'gone' }, /Pia no longer has this skill Dismiss$/]]) {
      seedInbox(extra); await go('inbox', `document.querySelector('${ask}')?.dataset.state === '${name}'`);
      assert.match(await text(ask), said); await both(`Ask-line-${name}`, ask);
    }
    await press(ask, 'Dismiss'); await waitFor(`!document.querySelector('[data-group="needs"] ${ask}')`);
    // Answered on the phone while this page is open.
    seedInbox(); await go('inbox', `document.querySelector('${ask}')?.dataset.state === 'ask'`);
    Object.assign(demoState.skillShares.requests[0], { state: 'shared', answered_at: today(0, 6), answered_on: 'phone' });
    await js("(document.dispatchEvent(new CustomEvent('jarvis:agents-changed')), true)");
    await waitFor(`document.querySelector('${ask}')?.dataset.state === 'shared'`);
    assert.match(await text(`[data-group="needs"] ${ask}`), /Answered on your phone at \S+ Shared$/);
    await both('Ask-line-answered', ask);

    // -- row 8: reading it -----------------------------------------------------------------------------------------------
    seedInbox(); await go('inbox', `document.querySelector('${ask}')?.dataset.state === 'ask'`);
    await press(ask, 'Read'); await waitFor(`!!document.querySelector('${side} .bss-foot')`); await delay(300);
    assert.match(await text(side), /^\/caption-writer Writes short.* A skill is only instructions\. It gives no new access\. Don’t share Share with every bot$/);
    await both('Ask-read'); await both('Ask-read-card', side);
    await press(side, 'Don’t share'); await waitFor(`!document.querySelector('${side}') && document.querySelector('${ask}').dataset.state === 'not-shared'`);
    seedInbox({ state: 'changed', line: 'Pia read a web page while writing this skill.', card: card({ state: 'private', outside: 'Pia read a web page while writing this skill.' }) });
    await go('inbox', `document.querySelector('${ask}')?.dataset.state === 'changed'`);
    await press(ask, 'Read again'); await waitFor(`!!document.querySelector('${side} .bss-outside')`); await delay(300);
    assert.equal(await text(`${side} .bss-outside`), 'It came from outside Pia read a web page while writing it, so it waits for you, even at Full.');
    assert.match(await text(ask), /Pia read a web page while writing this skill\. Read Don’t share Share$/);
    await both('Ask-outside');
    await press(side, 'Share with every bot'); await waitFor(`document.querySelector('${ask}').dataset.state === 'shared'`);
    seedInbox(); await size(900); await go('inbox', `document.querySelector('${ask}')?.dataset.state === 'ask'`); await both('Ask-narrow'); await size(1440);

    // Bots home opens the same card; the skill is in no chat, on no Home and in no pop-up.
    await go('inbox', `!!document.querySelector('${side} .bss-foot')`, { skillId: 'skill:r1' });
    await js("import('/static/js/app.js').then(m => m.switchMode('kairos')).then(() => true)");
    await js("(document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'home' } })), true)");
    await waitFor("!!document.querySelector('.nc-cards')"); await delay(500);
    assert.equal(await js("document.body.innerText.includes('caption-writer') || !!document.querySelector('.bss-side, .bss-learn')"), false, 'Home says nothing about it');
    await js("import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");

    // -- a bot's own Skills ------------------------------------------------------------------------------------------------
    demoState.skillShares = { cards: { 'b-pia/caption-writer': card() }, requests: [], fail: {} };
    demoState.knowHow = { shares: [] };
    demoState.botsSectionModules = ['Skills', 'SkillLibrary'];
    const kept = { name: 'caption-writer', description: 'Writes short picture captions in one voice.', skill_md: '---\nname: caption-writer\n---\nWrite.', references: {}, tags: [], sha256: 'b', warnings: [], storage_revision: 'rev-1',
      enabled: true, reviewed_sha256: 'b', retired: false, changed_after_review: false, source: 'learned:chat', origin: 'learned', skipped_files: [] };
    demoState.botsSkills = { counter: 2, library: {}, assignments: { revision: 0, every: [], bots: {} }, shares: [],
      bots: { 'b-pia': { skills: { 'caption-writer': kept }, requests: [], receipts: {}, settings: { enabled: true, steps: 10, sharing: 'auto' } } } };
    const botPage = async section => {
      await js("(document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'botsHome' } })), true)"); await waitFor("document.getElementById('view-content')?.dataset.view === 'botsHome'");
      await js(`(document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'botsShell', agentId: 'b-pia', section: '${section}' } })), true)`);
    };
    await botPage('access');
    await waitFor("!!document.querySelector('.bv-ac .bv-ac-links [data-section=\"skills\"]')"); await click('.bv-ac .bv-ac-links [data-section="skills"]');
    await waitFor("!!document.querySelector('.bv-card .bots-skill-main')");
    assert.match(await text('.bv-card .bots-skill-item'), /Shared with every bot/);
    await click('.bv-card .bots-skill-main'); await waitFor("[...document.querySelectorAll('.bv-card button')].some(b => b.textContent.trim() === 'Sharing')");
    await press('.bv-card', 'Sharing'); await waitFor("!!document.querySelector('.bv-card .bss-foot')"); await delay(300);
    assert.match(await text('.bv-card .bss'), /Shared with every bot .* Stop sharing$/); assert.equal(await text('.bv-card .sp-title'), '/caption-writer');
    await both('Share-skill-in-bot');
    // The bot's own Inbox: the same line, read in the page's side card, and back to the Inbox after the answer.
    seedInbox(); await botPage('inbox');
    await waitFor(`!!document.querySelector('.bv-card ${ask}')`); await delay(300); await both('Ask-bot-inbox');
    await press(`.bv-card ${ask}`, 'Read'); await waitFor("!!document.querySelector('.bv-card .bss-foot')"); await delay(300);
    assert.equal(await text('.bv-card .sp-title'), '/caption-writer'); await both('Ask-bot-read');
    await press('.bv-card .bss', 'Share with every bot'); await waitFor(`!!document.querySelector('.bv-card ${ask}[data-state="shared"]')`);
    assert.equal(await exists('.bv-card .bss-face'), false, 'the card has its own head again');

    // -- row 9: Bots home ----------------------------------------------------------------------------------------------------
    demoState.skillShares = { cards: {}, requests: [], fail: {} };
    demoState.botsAttention.items = [others[1]];
    const learn = '.bss-learn';
    const home = async (offer, know = {}) => { demoState.knowHow = { on: false, offer: { worked: true, ...offer }, ...know };
      await js("(document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'botsInbox' } })), true)"); await waitFor("document.getElementById('view-content')?.dataset.view === 'botsInbox'");
      await js("(document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'botsHome' } })), true)"); await waitFor("!!document.querySelector('.bb-story')"); await delay(500); };
    await home({}); assert.match(await text(learn), /^Kairos can learn from work that goes well When work goes well.* No thanks Turn on$/);
    await both('Learn-home'); await both('Learn-card-ask', learn);
    demoState.knowHow.offer.fail = 1; await hold('/know-how/offer');
    await press(learn, 'Turn on'); await waitFor(`document.querySelector('${learn}').dataset.state === 'going'`); await both('Learn-card-going', learn);
    await release(); await waitFor(`document.querySelector('${learn}').dataset.state === 'failed'`);
    assert.match(await text(learn), /Could not turn it on\. Try again\. No thanks Try again$/); await both('Learn-card-fail', learn);
    await press(learn, 'Try again'); await waitFor(`document.querySelector('${learn}').dataset.state === 'on'`);
    assert.match(await text(learn), /^Learning is on What it learns is in Settings › Know-how\. Open$/); await both('Learn-card-on', learn);
    await js("(document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'botsInbox' } })), true)"); await waitFor("document.getElementById('view-content')?.dataset.view === 'botsInbox'");
    await js("(document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'botsHome' } })), true)"); await waitFor("!!document.querySelector('.bb-story')"); await delay(500);
    assert.equal(await exists(learn), false, 'answered: gone after leaving the page');
    await home({}, { paidKey: true }); assert.match(await text(learn), /It uses your API key, which costs money\. No thanks Turn on$/); await both('Learn-card-paid', learn);
    await home({ learner: 'choose' }); await press(learn, 'Turn on'); await waitFor(`document.querySelector('${learn}').dataset.state === 'helper'`);
    assert.match(await text(learn), /needs a helper model .* Choose a model$/); await both('Learn-card-helper', learn);
    await home({ learner: 'connect' }); await press(learn, 'Turn on'); await waitFor(`document.querySelector('${learn}').dataset.state === 'connect'`);
    await both('Learn-card-connect', learn);
    await press(learn, 'Connect a model'); await waitFor("!!document.querySelector('.model-setup, .model-setup-dialog, [class*=\"model-setup\"]')");
    await js("([...document.querySelectorAll('.modal-backdrop, dialog[open]')].forEach(n => n.remove()), true)");
    await home({}); await press(learn, 'No thanks'); await waitFor(`!document.querySelector('${learn}')`);
    for (let i = 0; i < 40 && !demoState.knowHow.offer.answered; i++) await delay(50);   // the card goes at once, the answer is saved after
    assert.equal(demoState.knowHow.offer.answer, 'no'); assert.equal(demoState.knowHow.on, false);
    await home({ worked: false }); assert.equal(await exists(learn), false, 'nothing finished yet: no card');
    demoState.botsAttention.items = [others[0], others[1]];
    await home({}); assert.equal(await exists(learn), false, 'something needs you: no card');
    demoState.botsAttention.items = [others[1]];
    await size(900); await home({}); await both('Learn-narrow'); await size(1440);

    // -- row 9: first run ------------------------------------------------------------------------------------------------------
    const welcome = async know => {
      demoState.knowHow = know;
      await js("(async () => { window.__done = false; const o = document.getElementById('onboarding-overlay'); o.innerHTML = ''; o.classList.remove('hidden'); document.getElementById('app').style.display = 'none'; await import('/static/js/onboarding.js').then(m => m.run(o, { is_admin: true }, () => { window.__done = true; })); return true; })()");
      for (let i = 0; i < 5; i++) { await js("(() => { const list = [...document.querySelectorAll('.onboarding-actions .btn')]; list[list.length - 1].click(); return true; })()"); await delay(250); }
      await waitFor("document.querySelector('.onboarding-card')?.dataset.step === 'finish'");
    };
    await welcome({ on: false, offer: { worked: false } });
    assert.equal(await js("document.querySelector('.bss-switch').getAttribute('aria-checked')"), 'true', 'already on for a new person');
    await both('Learn-setup-on'); await click('.bss-switch'); await delay(250); await both('Learn-setup'); await click('.bss-switch');
    await press('.onboarding-card', 'Enter Kairos'); await waitFor('window.__done === true');
    assert.equal(demoState.knowHow.offer.answer, 'yes'); assert.equal(demoState.knowHow.on, true);
    await welcome({ on: false, paidKey: true, offer: { worked: false } });
    assert.equal(await js("document.querySelector('.bss-switch').getAttribute('aria-checked')"), 'false', 'learning that costs money starts off');
    assert.match(await js("document.querySelector('.bss-first').textContent"), /It uses your API key, which costs money\./); await both('Learn-setup-paid');
    await press('.onboarding-card', 'Enter Kairos'); await waitFor('window.__done === true');
    assert.equal(!!demoState.knowHow.offer.answered, false, 'not touched is no answer: Bots home can still ask');
    await welcome({ on: false, offer: { worked: false, fail: 1 } }); await click('.bss-switch');
    await press('.onboarding-card', 'Enter Kairos'); await waitFor('window.__done === true');
    assert.equal(demoState.knowHow.offer.answered, undefined, 'a failed save lets them in and leaves the offer open');
    demoState.fieldReports = [];
    await welcome({ on: false });
    assert.equal(await exists('.bss-switch, .has-learn'), false, 'off: the last step as it was');
    assert.match(await text('.onboarding-card'), /A local download can keep running/);
    console.log(`Skill sharing pictures: ${folder}`);
  } finally {
    await js("(() => { const o = document.getElementById('onboarding-overlay'); o.classList.add('hidden'); o.innerHTML = ''; document.getElementById('app').style.display = ''; return true; })()").catch(() => {});
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete demoState[key]; else demoState[key] = value; }
    await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(startMode)} }))`).catch(() => {});
    await restore(); await size(1440);
  }
};
