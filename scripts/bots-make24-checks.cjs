// The 2.4.0 New bot page as drawn (Designs/Bots/spec.md "Fifth set: making a bot", the canvas's make boards), behind host
// feature bots_redesign. Run by ui-smoke behind --bots-make24-only:
//   node scripts/run-electron-test.cjs ui-smoke --bots-make24-only
//
// Opens "Make a bot" in the desktop app window and walks the drawn states: Start, a bot and a team drafted from a sentence,
// a starting role (simple), every More options section, the ready-made bots, Create with no name, Discard, Create, and
// New-bot defaults. Every state is captured in Night and Parchment (bots-make24-<state>-<night|parchment>.png).
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

module.exports = async ({ js, waitFor, delay, navigate, win, capture, demoState, base, overflow }) => {
  const q = JSON.stringify;
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('missing ' + ${q(selector)}); n.click(); return true; })()`);
  const exists = selector => js(`!!document.querySelector(${q(selector)})`);
  const type = (selector, text) => js(`(() => { const n = document.querySelector(${q(selector)}); n.focus(); n.value = ${q(text)}; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${mode === 'parchment' ? "{ mode: 'default' }" : "{ mode: 'night' }"}))`);
  const size = async (w, h) => { win.setContentSize(w, h); await delay(450); };
  const both = async (name, prepare) => {
    for (const mode of ['night', 'parchment']) {
      await look(mode); await delay(350);
      if (prepare) await prepare();
      await capture(`bots-make24-${name}-${mode}`);
    }
    await look('night'); await delay(200);
  };
  const section = async id => { await click(`.bv-make-seg [data-value="${id}"]`); await delay(400); };
  const openPage = async (how = "m.openNewBot()") => {
    await js(`import('/static/js/botsCreate.js').then(m => ${how}).then(() => true)`);
    await waitFor("!!document.querySelector('.bv-make .bv-make-who')");
    await delay(600);
  };

  const restore = await isolateBotsCheck({ js, demoState }, { botsMake24: undefined });
  try {
    demoState.botsLive = true;
    demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bots_redesign: true };
    demoState.botsMake24 = {
      bot: { profile: { name: 'Scout', role: 'Watches job postings and tells me about real matches', blurb: 'Quiet until something actually changes.', color: '#d9b260',
        soul: 'Check the saved searches every morning. Only tell me about roles that match my level and city. Never apply for me.' },
        routines: [{ name: 'Check saved searches', prompt: 'New postings in my saved searches, and whether any is a real match.', schedule_kind: 'daily', run_time: '08:00', report_when: 'notable', enabled: true }],
        approval_mode: 'ask' },
      team: { draft_id: 'td-orbit', team: 'Orbit team', bots: [
        { key: 'nora', name: 'Nora', role: 'Team lead · plans and hands out the work', color: '#b9d2e3', lead: true },
        { key: 'pia', name: 'Pia', role: 'Designer · covers and pictures', color: '#d99a92' },
        { key: 'milo', name: 'Milo', role: 'Research · checks facts and dates', color: '#b5c7a5' }], rooms: [{ name: 'Orbit team', members: ['nora', 'pia', 'milo'] }] },
    };
    await size(1440, 940);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await js("document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); true");
    await js("import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");
    await waitFor("document.documentElement.dataset.appMode === 'bots'");

    // Start.
    await openPage();
    assert.equal(await js("location.pathname"), '/bots/new', 'Make a bot opens the New bot page');
    assert.ok(await exists('#wt-bar .bv-make-tools.is-in-bar [data-action="create"]'), 'Cancel and Create sit in the top bar');
    assert.ok(await exists('.bv-make-face.is-dim'), 'the character is dim until it has a name');
    assert.equal(await js("document.querySelectorAll('.bv-start').length >= 5"), true, 'Blank and the four starting roles');
    await both('start');

    // The ready-made bots.
    await js("[...document.querySelectorAll('.bv-quiet-link')].find(n => n.textContent === 'Ready-made bots').click(); true");
    await waitFor("!!document.querySelector('.bv-sheet .bv-ready')");
    await delay(500);
    await both('gallery');
    assert.equal(await js("(() => { const r = document.querySelector('.bv-sheet').getBoundingClientRect(); return [[r.left + 12, r.top + 12], [r.left + r.width / 2, r.top + 40]].every(([x, y]) => document.querySelector('.bv-sheet').contains(document.elementFromPoint(x, y))); })()"), true, 'nothing covers the ready-made bots sheet');
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true"); await delay(300);
    assert.ok(!(await exists('.bv-sheet')), 'Escape closes the ready-made bots');

    // From a sentence: a bot, then a team.
    await type('.bv-make-bar textarea', 'Watch job postings for me and only tell me about real matches');
    await click('.bv-make-bar #chat-send');
    await waitFor("!!document.querySelector('.bv-draft[data-draft=\"bot\"]')");
    await delay(400);
    await both('sentence');
    await click('.bv-draft [data-action="discard"]'); await delay(300);
    await type('.bv-make-bar textarea', 'A small team to get the Orbit launch out: plan, design, fact check');
    await click('.bv-make-bar #chat-send');
    await waitFor("document.querySelectorAll('.bv-draft[data-draft=\"team\"] [data-bot]').length === 3");
    await delay(400);
    await both('team');
    await click('.bv-draft [data-action="discard"]'); await delay(300);

    // A starting role: the simple form.
    await click('.bv-start[data-start="starter-watcher"]'); await delay(400);
    await type('.bv-field[data-field="name"] input', 'Scout');
    await type('.bv-field[data-field="role"] input', 'Watches job postings and tells me about real matches');
    await delay(300);
    assert.ok(await exists('.bv-start[data-start="starter-watcher"][aria-pressed="true"]'), 'the picked role is outlined');
    assert.ok(!(await exists('.bv-make-face.is-dim')), 'a named bot is not dim');
    await both('simple');

    // More options: each section.
    await js("[...document.querySelectorAll('.bv-quiet-link')].find(n => n.textContent === 'More options').click(); true"); await delay(400);
    await both('identity');
    await section('soul');
    await click('[data-action="add-note"]'); await delay(200);
    await type('.bv-note:last-child input', 'Backend and platform roles');
    await both('soul');
    await section('model'); await delay(500);
    await both('model');
    await section('routines');
    await click('[data-action="add-routine"]'); await delay(300);
    await both('routines');
    await section('access');
    assert.ok(await exists('.bv-make [data-row="approvals"] [data-value="full"][aria-checked="true"]'), 'a new bot starts at Full approval, as in 2.3.1');
    await both('access');
    await section('delivery');
    await both('delivery');

    // Leave the draft: Cancel asks, Discard draft goes.
    await click('#wt-bar [data-action="cancel"]'); await delay(400);
    await click('.bv-pop [data-action="discard"]'); await delay(700);

    // Create with no name.
    await openPage();
    await click('.bv-start[data-start="blank"]'); await delay(300);
    await type('.bv-field[data-field="name"] input', '');
    await click('#wt-bar [data-action="create"]'); await delay(400);
    assert.ok(await exists('.bv-field[data-field="name"].is-error'), 'Create with no name marks the Name box');
    assert.match(await js("document.querySelector('.bv-field[data-field=\"name\"] .bv-field-error').textContent"), /Give the bot a name/);
    await both('error');

    // Discard.
    await type('.bv-field[data-field="name"] input', 'Rowan');
    assert.equal(await js("document.querySelector('.bv-field[data-field=\"name\"] .bv-field-error').textContent"), '', 'typing a name clears its message');
    await click('#wt-bar [data-action="cancel"]'); await delay(400);
    assert.ok(await exists('.bv-pop [data-action="keep"]'), 'Cancel with changes asks first');
    await both('discard');
    await click('.bv-pop [data-action="keep"]'); await delay(300);

    // Create: the new bot's chat opens.
    await click('#wt-bar [data-action="create"]');
    await waitFor("location.pathname.startsWith('/bots/') && !location.pathname.startsWith('/bots/new')");
    await delay(600);

    // New-bot defaults.
    await openPage("m.openBotDefaults()");
    // The page just left has the same parts, so on a busy machine openPage can see it before the defaults page draws.
    await waitFor("location.pathname === '/bots/new/defaults'", 8000);
    assert.ok(await exists('#wt-bar [data-action="clear-defaults"]'), 'defaults have Clear defaults');
    assert.ok(!(await exists('.bv-make-seg [data-value="model"]')), 'defaults have no Model');
    await both('defaults');

    // Narrow.
    await size(500, 940); await delay(500);
    await both('slim');
    assert.deepEqual(await overflow(), [], 'the slim page overflows nothing');
    await size(1440, 940);
    await js("document.querySelector('#wt-bar [data-action=\"cancel\"]')?.click(); true"); await delay(300);
  } finally {
    await js("document.documentElement.classList.remove('electron-shell'); true").catch(() => {});
    await restore();
  }
};
