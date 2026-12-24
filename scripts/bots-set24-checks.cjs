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
  const look = mode => js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${mode === 'parchment' ? "{ mode: 'color', color: '#f3eadb' }" : "{ mode: 'night' }"}))`);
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
    for (const view of ['voice', 'computers', 'usage', 'backup']) {
      await click(`#wt-bar .bv-seg [data-view="${view}"]`);
      await waitFor(`document.querySelector('.bv-set')?.dataset.view === ${q(view)} && !document.querySelector('.bv-set > .bv-quiet')`);
      await delay(600);
      await both(`settings-${view}`);
    }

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
  } finally {
    await look('night').catch(() => {});
    await restore();
  }
};
