// The 2.4.0 seventh set as drawn (Designs/Bots/spec.md "Seventh set", the canvas's more-set, more-room and voice-note
// boards), behind host feature bots_redesign. Run by ui-smoke behind --bots-set24-only:
//   node scripts/run-electron-test.cjs ui-smoke --bots-set24-only
//
// Walks Bots settings (Bots, Voice, Computers, Usage, Backup), New room (picked bots), and the voice note tile (playable,
// transcript open, unavailable). Every state is captured in Night and Parchment (bots-set24-<state>-<night|parchment>.png).
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

module.exports = async ({ js, waitFor, delay, win, capture, demoState, base }) => {
  const q = JSON.stringify;
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw new Error('missing ' + ${q(selector)}); n.click(); return true; })()`);
  const exists = selector => js(`!!document.querySelector(${q(selector)})`);
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${mode === 'parchment' ? "{ mode: 'default' }" : "{ mode: 'night' }"}))`);
  const size = async (w, h) => { win.setContentSize(w, h); await delay(450); };
  const both = async (name, prepare) => {
    for (const mode of ['night', 'parchment']) {
      await look(mode); await delay(350);
      if (prepare) await prepare();
      await capture(`bots-set24-${name}-${mode}`);
    }
    await look('night'); await delay(200);
  };
  const go = async (tab, ready, extra = {}) => {
    await js(`document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: ${q({ tab, ...extra })} })); true`);
    await waitFor(ready);
    await delay(600);
  };

  const restore = await isolateBotsCheck({ js, demoState }, { botsWorkbench: undefined, botsUsage: undefined });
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
    seat('b-nora', { name: 'Nora', role: 'Team lead', color: '#9fb4d8', enabled: true, hidden: false, order: 0, section: 'Orbit team' });
    seat('b-pia', { name: 'Pia', role: 'Designer', color: '#e7a3a0', enabled: true, hidden: false, order: 1, section: 'Orbit team' });
    seat('b-milo', { name: 'Milo', role: 'Research', color: '#a8c49a', enabled: true, hidden: false, order: 2, section: 'Orbit team' });
    seat('b-scout', { name: 'Scout', role: 'Job postings', color: '#d9b260', enabled: true, hidden: false, order: 3, section: 'Desk' });
    const machine = (name, running) => ({ phase: running ? 'ready' : 'asleep', running, lease_id: null, taken_over: false, url: 'about:blank', help: null, settled: [],
      browser_enabled: true, browser_profile: 'own', sites: [], name });
    demoState.botsUsage = { runs: [['b-pia', 5.1], ['b-nora', 3.2], ['b-scout', 2.3], ['b-milo', 1.8]].map(([bot_id, cost_usd], i) => ({ id: `run-${i}`, bot_id, cost_usd, tokens: 1000, steps: 1, tools: 0, errors: 0, duration_s: 10 })),
      budget: { monthly_usd: 40, warn_percent: 80 }, prices_override: {}, housekeeping: { event_retention_days: 30, event_size_cap_mb: 500 }, plan: { providers: [] }, writes: [] };
    demoState.botsWorkbench = { bots: { 'b-pia': machine('Pia', true), 'b-scout': machine('Scout', false) }, profiles: [], settings: { max_running: 2, idle_minutes: 30 }, counter: 0, log: [] };
    await js("document.documentElement.classList.add('electron-shell'); document.documentElement.classList.remove('platform-mac'); true");
    await js("import('/static/js/app.js').then(m => m.switchMode('bots')).then(() => true)");
    await waitFor("document.documentElement.dataset.appMode === 'bots'");

    // Bots settings: each tab.
    await go('botsSettings', "!!document.querySelector('.bv-set .bv-set-row')");
    assert.equal(await js("location.pathname"), '/bots/settings', 'Bots settings is a page');
    assert.ok(await exists('#wt-bar .bv-seg [data-view="backup"]'), 'the five tabs sit in the top bar');
    assert.ok(!(await js("[...document.querySelectorAll('.bv-set .bv-row-title')].some(n => n.textContent === 'Interface')")), 'no Simple / Advanced switch');
    await both('settings-bots');
    // The hourly cap on bots made from chats (field item 28): the row is there only while the feature is on.
    const capRow = "[...document.querySelectorAll('.bv-set .bv-set-row')].find(r => r.textContent.includes('Bots a chat can make in an hour'))";
    assert.equal(await js(`!!(${capRow})`), false, 'off: no cap row');
    demoState.botCap = { cap_per_hour: 5, min: 1, max: 50, writes: [] };
    await click('#wt-bar .bv-seg [data-view="voice"]'); await waitFor("document.querySelector('.bv-set')?.dataset.view === 'voice'");
    await click('#wt-bar .bv-seg [data-view="bots"]');
    await waitFor(`!!(${capRow})`);
    await js(`(() => { const f = (${capRow}).querySelector('input'); f.value = '12'; f.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await waitFor(`(${capRow}).querySelector('.ds-msg.is-good')?.textContent === 'Saved.'`);
    assert.deepEqual(demoState.botCap.writes, [{ cap_per_hour: 12 }], 'the number is saved');
    await js(`(() => { const f = (${capRow}).querySelector('input'); f.value = '500'; f.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await waitFor("document.querySelector('.bv-set').textContent.includes('Choose a whole number from 1 to 50.')");
    assert.equal(await js(`(${capRow}).querySelector('input').value`), '12', 'an impossible number is not kept');
    // A valid number takes the refusal away.
    await js(`(() => { const f = (${capRow}).querySelector('input'); f.value = '5'; f.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await waitFor(`(${capRow}).querySelector('.ds-msg')?.textContent === 'Saved.'`);
    assert.equal(await js(`(${capRow}).querySelectorAll('.ds-msg.is-bad, input[aria-invalid]').length`), 0, 'a saved number clears the refusal');
    // Reopened, the row is at rest: no message.
    await click('#wt-bar .bv-seg [data-view="voice"]'); await waitFor("document.querySelector('.bv-set')?.dataset.view === 'voice'");
    await click('#wt-bar .bv-seg [data-view="bots"]');
    await waitFor(`!!(${capRow})`);
    assert.equal(await js(`(${capRow}).querySelectorAll('.ds-msg, input[aria-invalid]').length`), 0, 'reopened, the row says nothing');
    await js(`(${capRow}).scrollIntoView({ block: 'center' }), true`);
    await both('settings-bots-cap');
    await size(700, 900); await delay(500);
    assert.equal(await js('document.documentElement.scrollWidth <= innerWidth + 1'), true, 'the cap row fits a narrow window');
    await both('settings-bots-cap-narrow');
    await size(1440, 940); await delay(400);
    // The row's other answers (Designs/Undrawn screens §5): each sits under the field.
    const again = async seed => {
      delete demoState.botCap;
      await click('#wt-bar .bv-seg [data-view="voice"]'); await waitFor("document.querySelector('.bv-set')?.dataset.view === 'voice'");
      demoState.botCap = seed;
      await click('#wt-bar .bv-seg [data-view="bots"]');
      await waitFor(`!!(${capRow})`);
    };
    const type = value => js(`(() => { const f = (${capRow}).querySelector('input'); f.value = '${value}'; f.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    const said = () => js(`(${capRow}).querySelector('.ds-msg')?.textContent || ''`);
    const show = async name => { await js(`(${capRow}).scrollIntoView({ block: 'center' }), true`); await both(name); };
    await again({ cap_per_hour: 5, min: 1, max: 50, writes: [] });
    await type('12'); await waitFor(`!!(${capRow}).querySelector('.ds-msg.is-good')`); await show('settings-bots-cap-saved');
    await type('500'); await waitFor(`!!(${capRow}).querySelector('.ds-msg.is-bad')`); await show('settings-bots-cap-wrong');
    demoState.botCap.fail = true;
    await type('20'); await waitFor(`(${capRow}).querySelector('.ds-msg')?.textContent === 'The limit could not save. Try again.'`);
    await show('settings-bots-cap-fail');
    await again({ cap_per_hour: 5, min: 1, max: 50, writes: [], can_edit: false });
    assert.equal(await said(), 'Only an admin can change this.');
    assert.equal(await js(`(${capRow}).querySelector('input').disabled`), true, 'someone who cannot change it sees it dimmed');
    await show('settings-bots-cap-admin');
    delete demoState.botCap;
    for (const view of ['voice', 'computers', 'usage', 'backup']) {
      await click(`#wt-bar .bv-seg [data-view="${view}"]`);
      await waitFor(`document.querySelector('.bv-set')?.dataset.view === ${q(view)} && !document.querySelector('.bv-set > .bv-quiet')`);
      await delay(600);
      // A value is one filled pill as drawn: the field inside it has no ground or edge of its own.
      if (view === 'usage') assert.deepEqual(await js(`[...document.querySelectorAll('.bv-set .bv-pill-unit .bv-pill-input')].map(n => { const s = getComputedStyle(n); return [s.backgroundColor, s.borderTopWidth === '0px' || s.borderTopColor === 'rgba(0, 0, 0, 0)']; })`),
        Array(3).fill(['rgba(0, 0, 0, 0)', true]), 'the cap, the days and the size are each one pill');
      await both(`settings-${view}`);
    }
    // The password for a restore is as wide as its row allows: 12 characters or more are typed there unseen.
    const passRow = "(() => { const n = document.querySelector('.bv-set-row > .bv-set-pass'), row = n.parentElement.getBoundingClientRect(), b = n.getBoundingClientRect(), t = row.width - (b.top < n.previousElementSibling.getBoundingClientRect().bottom ? n.previousElementSibling.getBoundingClientRect().width + 12 : 0); return { width: Math.round(b.width), free: Math.round(t), over: b.right > row.right + 1 }; })()";
    for (const [w, h, name] of [[1440, 940, ''], [390, 844, 'phone']]) {
      await size(w, h); await waitFor("!!document.querySelector('.bv-set-row > .bv-set-pass')"); await delay(400);
      const field = await js(passRow);
      assert.ok(field.width >= 200 && Math.abs(field.width - field.free) <= 2 && !field.over, `the password for a restore fills its row at ${w}: ${JSON.stringify(field)}`);
      if (name) await both(`settings-backup-${name}`, async () => { await js("document.querySelector('.bv-set-row > .bv-set-pass').scrollIntoView({ block: 'center' }); true"); await delay(150); });
    }
    await size(1440, 940);

    // New room.
    await js("import('/static/js/botsNewRoom.js').then(m => m.openNewRoom()).then(() => true)");
    await waitFor("document.querySelectorAll('.bv-newroom [data-bot-id]').length >= 3");
    await delay(400);
    assert.equal(await js("location.pathname"), '/bots/rooms/new', 'New room is a page');
    await js(`(() => { const name = document.querySelector('.bv-newroom input.bv-input'); name.value = 'Orbit team'; name.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.bv-newroom-context').value = 'Launch the Orbit app on Dec 20.';
      for (const id of ['b-nora', 'b-pia', 'b-milo']) document.querySelector('.bv-newroom [data-bot-id="' + id + '"]').click(); return true; })()`);
    await delay(300);
    assert.equal(await js("document.querySelector('#wt-bar [data-action=\"create\"]').disabled"), false, 'Create room is ready with a name and bots');
    await both('room');

    // The look sheet (Kip look rows; Picture tab).
    await js(`import('/static/js/botsLookSheet.js').then(m => { window.__look = m.openLookSheet({ agent: { id: 'b-pia', name: 'Pia', avatar: { color: '#e7a3a0', shape: 'bean' } }, onSave: () => {} }); return true; })`);
    await waitFor("!!document.querySelector('.bv-look-sheet .blp-grid')");
    await delay(500);
    // The look's parts are in sections now (5b31c75d, David's review, 2026-12-18; Codex's new parts from 8d9acf40): a switch
    // shows Body (Colour and Shape), Style, Eyes, Eyewear, Extras and, for a bot that exists, Expression, one at a time.
    const sections = await js("[...document.querySelectorAll('.bv-look-sheet .bv-look-sections [role=tab]')].map(n => n.textContent.trim()).join(',')");
    assert.equal(sections, 'Body,Style,Eyes,Eyewear,Extras,Expression', 'the look sheet\'s sections');
    const shownRows = "[...document.querySelectorAll('.bv-look-sheet .bv-look-row:not(.is-off)')].map(r => r.querySelector('.blp-label, .bv-look-label')?.textContent.trim()).join(',')";
    assert.equal(await js(shownRows), 'Colour,Shape', 'Body shows the Colour and Shape rows');
    await click('.bv-look-sections [data-section="expression"]');
    assert.equal(await js(shownRows), 'Expression', 'Expression shows its own row');
    await click('.bv-look-row [data-value="thinking"]');
    assert.equal(await js("document.querySelector('.bv-look-note').textContent"), 'Changes are not saved yet.', 'a change says it is not saved');
    assert.equal(await js("document.querySelector('.bv-look-sheet .blp-preview select').selectedOptions[0].textContent"), 'Thinking', 'the preview menu names the look that shows');
    await both('look');
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true");
    await waitFor("!document.querySelector('.bv-look-sheet')");

    // The voice note tile, drawn in a page of its own (playable; transcript open; gone).
    await js(`(async () => {
      const { renderVoiceNoteRow } = await import('/static/js/botsVoiceNote.js');
      const host = document.querySelector('.bv-newroom') || document.body;
      const box = document.createElement('div'); box.className = 'bv-check-vn'; box.style.cssText = 'display:flex;flex-direction:column;gap:14px;margin-top:20px';
      const url = '/api/bot-voice/notes/' + 'a'.repeat(32) + '/audio';
      box.append(renderVoiceNoteRow({ voice_note: { url, transcript_url: url.replace('audio', 'transcript'), duration_s: 42 } }),
        renderVoiceNoteRow({ voice_note: { url, duration_s: 42 } }), renderVoiceNoteRow({ voice_note: {} }));
      host.replaceChildren(box);
      return true;
    })()`);
    await waitFor("document.querySelectorAll('.bv-vn').length === 3");
    await delay(300);
    assert.ok(await exists('.bv-vn.is-gone'), 'a missing note says so');
    await both('voice-note');
    // Its transcript open: read from the note's own address, once.
    await js(`(() => { const real = window.__set24fetch = window.fetch; window.__set24asked = 0; window.fetch = async (input, init) => {
      if (!/\\/api\\/bot-voice\\/notes\\/a{32}\\/transcript$/.test(new URL(typeof input === 'string' ? input : input.url, location.href).pathname)) return real(input, init);
      window.__set24asked++; return new Response(JSON.stringify({ transcript: 'The supplier sent the new prices. The order can go out on Monday.' }), { headers: { 'Content-Type': 'application/json' } }); }; return true; })()`);
    await js("[...document.querySelectorAll('.bv-vn button')].find(b => b.textContent === 'Show transcript').click(); true");
    await waitFor("document.querySelector('.bv-vn-text:not([hidden])')?.textContent.startsWith('The supplier sent')");
    assert.equal(await js("document.querySelector('.bv-vn button[aria-expanded=\"true\"]')?.textContent"), 'Hide transcript');
    await both('voice-note-transcript');
    assert.equal(await js('window.__set24asked'), 1, 'the transcript is read once');
  } finally {
    await js('if (window.__set24fetch) { window.fetch = window.__set24fetch; delete window.__set24fetch; } true').catch(() => {});
    await look('night').catch(() => {});
    await restore();
  }
};
