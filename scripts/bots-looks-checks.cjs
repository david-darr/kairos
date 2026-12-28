// Every page of Bots, a bot's chat, a room, Kip, Know-how, the usage popover, the Workspace card and Library in every kind of look
// (field report: with an own dark colour the titles were dark on dark and a team's name white on white; and in Night the Workspace's
// commit message and its Discard question stood on a light ground). Run by ui-smoke behind --bots-looks-only:
//   node scripts/run-electron-test.cjs ui-smoke --bots-looks-only
//
// Every visible word is measured against what is painted behind it (look-contrast.cjs) in Parchment, Night, an own dark colour, an
// own light one, a dark picture and glass, dark and light. The colours themselves are held by scripts/test_look_tokens.cjs, without a window.
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');
const { sweep } = require('./look-contrast.cjs');

const LOOKS = { parchment: { mode: 'default' }, night: { mode: 'night' }, 'own-dark': { mode: 'color', color: '#202127' }, 'own-light': { mode: 'color', color: '#a7aca5' }, picture: { mode: 'image', color: '#23302e' },
  'glass-dark': { mode: 'glass', glassWallpaper: 'lagoon' }, 'glass-light': { mode: 'glass', glassWallpaper: 'parchment' } };
// Drawn a little paler than 4.5:1 in Parchment or Night (the design's own values): page, look, element, how its words start, and the
// least it may have. None may get worse, and nothing may join them unseen.
const DRAWN = [
  ['know-how', 'parchment', 'p', 'How to do things, learned', 4.05], ['know-how', 'parchment', 'b.kh-gold-count', '', 4.2], ['know-how', 'night', 'span.kh-row-line', '', 4.25],
  ['usage', 'parchment', 'span', 'Forge', 3],   // the sidebar's Forge tag
  ['workspace-code', 'parchment', 'span.\u037c', '', 3.05],   // the code editor's own colours for words of a language
];
// Dimmed on purpose, in every look: a paused routine or team, a day outside the month.
const DIMMED = '.bv-rt.is-paused, .bv-map-tile.is-paused, .bv-cal-day.is-out';

module.exports = async ({ js, waitFor, delay, win, capture, demoState, base }) => {
  const q = JSON.stringify, faults = [];
  const before = await js("import('/static/js/appearance.js').then(m => { const a = m.getAppearance(); return { mode: a.mode, color: a.color, glassWallpaper: a.glassWallpaper, artPanels: a.artPanels }; })");
  const update = patch => js(`import('/static/js/appearance.js').then(m => { m.updateAppearance(${q(patch)}); return true; })`);
  const settle = async () => {   // an entrance or a colour on its way is not what a person reads
    await waitFor("!document.getAnimations().some(a => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity)").catch(() => {});
    await delay(120);
  };
  const go = async (detail, ready) => {
    await js(`document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: ${q(detail)} })); true`);
    await waitFor(ready); await delay(500);
  };
  // `named`: what this page must have measured (its title, a card, a name), so a page that drew nothing cannot pass.
  const measure = async (page, named, { root = '#content', shots = ['own-dark', 'own-light'] } = {}) => {
    for (const [look, patch] of Object.entries(LOOKS)) {
      await update(patch); await settle();
      const found = await js(`(${sweep})(${q({ root, skip: DIMMED, named })})`);
      const low = found.low.filter(row => !DRAWN.some(([where, which, name, words, floor]) => where === page && which === look && (name.endsWith('\u037c') ? row.name.startsWith(name) : row.name === name) && row.text.startsWith(words) && row.ratio >= floor));
      faults.push(...low.map(row => `${page}, ${look}: ${row.name} "${row.text}" ${row.ratio}:1`));
      for (const selector of named) assert.ok(found.parts[selector] > 0, `${page}, ${look}: ${selector} was measured`);
      if (shots.includes(look)) await capture(`bots-looks-${page}-${look}`);
    }
  };

  // Words on a red button in the Animated look, whose panels let the art through: as it starts and at its most see-through.
  const onRed = async (page, button) => {
    for (const artPanels of [.6, 1]) {
      const name = `animated-${artPanels * 100}`; await update({ mode: 'animated', artPanels }); await settle();
      const found = await js(`(${sweep})(${q({ root: button, named: [button] })})`);
      assert.ok(found.parts[button] > 0, `${page}, ${name}: ${button} was measured`);
      faults.push(...found.low.map(row => `${page}, ${name}: ${row.name} "${row.text}" ${row.ratio}:1`));
      await capture(`bots-looks-${page}-${name}`);
    }
  };

  // What is drawn on an accent fill, not written: Send's arrow and a box's tick, 3:1 at least in every look (WCAG's measure for a mark).
  const marks = async (page, selector, fill, mark, name = `the mark on ${selector}`) => {
    for (const [look, patch] of Object.entries(LOOKS)) {
      await update(patch); await settle();
      const ratio = await js(`(() => { const node = [...document.querySelectorAll(${q(selector)})].find(n => n.getClientRects().length); if (!node) return 0;
        const rgb = v => v.match(/[\\d.]+/g).map(Number), lum = v => rgb(v).slice(0, 3).map(c => (c /= 255) <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4).reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0);
        const [a, b] = [getComputedStyle(node, ${q(fill)}).backgroundColor, getComputedStyle(node, ${q(mark)})[${q(mark ? 'borderRightColor' : 'color')}]];
        if (rgb(a)[3] === 0) return 0;
        const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); })()`);
      if (ratio < 3) faults.push(`${page}, ${look}: ${name} ${ratio.toFixed(2)}:1`);
    }
  };
  // Send as it stands empty, with something typed, and as Stop while a reply is written: three rules draw it.
  const send = async page => {
    await marks(page, '#chat-send', '::before', null, 'Send');
    await js("(document.querySelector('#chat-send').closest('.chat-input-bar').classList.add('has-text'), true)"); await marks(page, '#chat-send', '::before', null, 'Send with text');
    await js("(document.querySelector('#chat-send').closest('.chat-input-bar').classList.remove('has-text'), document.querySelector('#chat-send').dataset.lookMode = document.querySelector('#chat-send').dataset.mode || '', document.querySelector('#chat-send').dataset.mode = 'stop', true)");
    await marks(page, '#chat-send', '::before', null, 'Stop');
    await js("(b => { if (b.dataset.lookMode) b.dataset.mode = b.dataset.lookMode; else delete b.dataset.mode; delete b.dataset.lookMode; return true; })(document.querySelector('#chat-send'))");
  };

  const restore = await isolateBotsCheck({ js, demoState }, { botsAutomations: undefined, botsChief: undefined, botsLifecycle: undefined, botsRooms: { listRooms: true }, botsFdBot: undefined, botsChat: undefined,
    botsFdWork: { tasks: [{ id: 'kt2', title: 'Inbox sweep', state: 'working', bot_name: 'Scout', turn_count: 1, updated_at: Date.now() / 1000 - 60 },
      { id: 'kt3', title: 'Orbit launch page', state: 'needs_input', bot_name: 'Builder', turn_count: 2, updated_at: Date.now() / 1000 - 300 }], up_next: [], coming_up: [], log: [], watch: { state: 'idle', enabled: true, last_check_at: null, last_result: 'ok' } },
    workspaceRepo: true, workspaceRepoFiles: null, workspaceRepoCommits: [],
    botsAttention: { items: [], feed: [], events: {}, runs: {}, prefs: {}, failNext: null, responses: [] } });
  const knowHow = demoState.knowHow;
  try {
    demoState.botsLive = true;
    demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bots_redesign: true };
    demoState.knowHow = { on: true };
    win.setContentSize(1440, 940); await delay(400);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await js("fetch('/api/agents').then(r => r.json()).then(() => true)");
    // The ruler itself: white on white is a fault, ink on white is not.
    const ruler = await js(`(() => { document.body.insertAdjacentHTML('beforeend', '<div id="look-ruler" style="background:#fff"><b style="color:#fff">lost</b><i style="color:#222">read</i></div>');
      const r = (${sweep})({ root: '#look-ruler' }); document.querySelector('#look-ruler').remove(); return r; })()`);
    assert.deepEqual([ruler.count, ruler.low.map(row => row.text)], [2, ['lost']], 'the ruler finds a lost word');

    const core = demoState.botsCore;
    const seat = (id, fields) => { const found = core.agents.find(a => a.id === id); if (found) Object.assign(found, fields); else core.agents.push({ ...core.agents[0], id, ...fields }); };
    await go({ tab: 'botsHome' }, "!!document.querySelector('.bb-tile-name')");
    await measure('home', ['h1', '.bb-tile-name']);
    seat('b-nora', { name: 'Nora', role: 'Team lead', enabled: true, hidden: false, section: 'Orbit team' });
    seat('b-pia', { name: 'Pia', role: 'Designer', enabled: true, hidden: false, section: 'Orbit team' });
    const room = await js(`fetch('/api/bot-rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${q(q({ name: 'Orbit team', context: 'Orbit launch', bot_ids: ['b-nora', 'b-pia'],
      default_responder: { kind: 'member', bot_id: 'b-nora' }, setup_done: true }))} }).then(r => r.json())`);
    const rows = demoState.botsRooms.messages[room.id] ||= [], at = Math.floor(Date.now() / 1000) - 600;
    for (const [role, bot_id, text, kind, meta] of [['person', null, 'Team, we need the launch cover by Friday.', 'text', {}], ['bot', 'b-nora', 'Pia draws it, I write the caption.', 'text', {}],
      ['system', 'b-pia', 'Drew covers 1 and 2', 'activity', { partner: { bot_id: 'b-pia', name: 'Pia' } }], ['bot', 'b-pia', 'Cover 2 is ready.', 'text', {}]])
      rows.push({ id: `m-looks-${rows.length + 1}`, room_id: room.id, thread_id: room.threads[0].id, seq: rows.length + 1, role, bot_id, text, kind, meta, reply_to_id: null, send_id: null, run_id: null, turn_id: null, created_at: at + rows.length * 60 });
    await go({ tab: 'botsShell', agentId: 'b-nora' }, "!!document.querySelector('.bv-chat .bv-top')");
    await measure('bot-chat', ['.bv-top']);
    await send('bot-chat');
    // A call with the bot: the stage over the page, with its last words.
    const call = snap => js(`import('/static/js/kipCall.js').then(m => { m._slot('b-nora').live.target.surface.update(${q(snap)}); return true; })`);
    await call({ active: true, state: 'listening', startedAt: Date.now() - 134000 }); await call({ active: true, state: 'speaking', busy: true });
    await js("import('/static/js/kipCall.js').then(m => { m._slot('b-nora').live.target.surface.reply('The cover is ready. Shall I write the caption?'); return true; })");
    await waitFor("!!document.querySelector('.bv-chat .kcl:not([hidden]) .kcl-words')?.textContent");
    await measure('call', ['.kcl-status', '.kcl-words'], { root: '.bv-chat .kcl' });
    await call({ active: false, state: 'idle' }); await waitFor("!document.querySelector('.bv-chat .kcl:not([hidden])')");
    // Reduced motion: a side card and the New bot page arrive without moving (a colour or shadow that fades is not motion). Read at once.
    const moving = root => js(`[...document.querySelector(${q('ROOT')}).getAnimations({ subtree: true })].filter(a => !a.effect?.target?.closest?.('kairos-mascot') && (!a.transitionProperty || /^(transform|translate|scale|rotate|top|left|right|bottom|inset|width|height|margin.*)$/.test(a.transitionProperty))).map(a => a.animationName || a.transitionProperty || a.id || 'anim')`.replace('ROOT', root));
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    try {
      await js("document.querySelector('.bv-who').click(); true"); await waitFor("!!document.querySelector('.bv-card .bv-card-face')");
      assert.deepEqual(await moving('.bv-card'), [], 'the side card has no reduced-motion animation');
      await go({ tab: 'botsMake' }, "!!document.querySelector('.bv-make-name')");
      assert.deepEqual(await moving('#view-content'), [], 'the New bot page has no reduced-motion animation');
    } finally { await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] }); }
    await go({ tab: 'botsRoom', roomId: room.id }, "[...document.querySelectorAll('.bv-room *')].some(n => n.textContent === 'Cover 2 is ready.')");
    await measure('room', ['.bv-top', '.bv-room']);
    await go({ tab: 'botsMake' }, "!!document.querySelector('.bv-make-name')");
    await measure('make', ['.bv-make-name']);
    demoState.botsAutomations = { owning: true, seed: { a: 'b-nora', b: 'b-pia' } };
    await go({ tab: 'botsAutomations' }, "!!document.querySelector('.bv-auto .bv-rt')");
    await measure('automations', ['h1', '.bv-row-title']);
    await go({ tab: 'botsInbox' }, "!!document.querySelector('.bv-rest h1')");
    await measure('inbox', ['h1']);
    await go({ tab: 'botsSettings' }, "!!document.querySelector('.bv-set-tile')");
    await measure('settings', ['h1', '.bv-set-tile']);
    await go({ tab: 'botsTeamMap' }, "!!document.querySelector('.bv-map-tile')");
    await measure('team-map', ['.bv-map-tile']);
    // Templates, and a team's preview: the page of the report.
    await go({ tab: 'botsTemplates' }, "document.querySelectorAll('.bv-tmpl-tile').length > 1");
    await measure('templates', ['h1', '.bv-row-title']);
    demoState.botsLifecycle = { log: [], import: null, exportPreview: null, inspect: { token: 't', preview: { name: 'Content Studio', bots: [{ key: 'a', name: 'Producer', role: 'Leads the team' }], skills: [], connections: [], presets: [],
      sections: ['departments', 'rooms'], models: { connected: true, options: [{ value: 'm1', label: 'Claude', tier: 'strong' }], rows: [{ key: 'a', name: 'Producer', tier_label: 'Strong', role: 'Leads the team', value: 'm1', choice: { tier: 'strong' } }] } } } };
    await js("document.querySelector('[data-template=\"Content Studio\"] button').click(); true");
    await waitFor("!!document.querySelector('.bv-tmpl-preview .bots-package-models')");
    await measure('template-preview', ['.bots-package-preview h3', '.bots-lifecycle-row', '.bots-package-model strong']);
    await marks('template-preview', '.bots-package-preview input[type=checkbox]:checked', null, '::after');
    // Kip, his Settings card, Know-how and the usage popover take the same colours.
    const post = (route, body) => js(`fetch(${q(route)}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${q(q(body))} }).then(r => r.json())`);
    await post('/api/front-desk/ensure', {});
    demoState.botsFdBot.page = { designed: true, notices: true, reminders: true, contact_rules: true, prep_status: true };
    await post('/api/front-desk/companion', { name: 'Juniper' });
    await post('/api/front-desk/onboarding', { action: 'skip_all' });
    const thread = await js("fetch('/api/front-desk/companion').then(r => r.json()).then(r => r.main_thread_id)"), now = Math.floor(Date.now() / 1000);
    require('./fixtures/bots-chat-backend.cjs').latest.seed(thread, [
      { role: 'assistant', kind: 'fd_card', type: 'fd_card', fd_kind: 'reminder', fd_key: 'reminder:r1', fd_status: 'open', ts: now - 5400, fd_data: { title: 'Call the venue back', when_label: 'Now', lines: ['They asked you to confirm Thursday.'], reminder_id: 'r1' } },
      { role: 'user', content: 'Can you compare the three venues?', ts: now - 960 }, { role: 'assistant', content: 'On it. I will read each one.', ts: now - 950 }]);
    await js("import('/static/js/kipCompanion.js').then(m => m.refreshCompanion()).then(() => true)");
    await go({ tab: 'kip' }, "!!document.querySelector('#content .is-designed .kc-who') && !!document.querySelector('.is-designed .kn-card')");
    await waitFor("!!document.querySelector('.kd-dock:not([hidden]) .kd-mark')");
    await measure('kip', ['.kc-who', '.kn-kind', '.kn-card', '.bots-msg']);
    // Words on a red fill: Kip's Stop everything, and Know-how's Forget below.
    await js("document.querySelector('.kc-settings').click(); true"); await waitFor("document.querySelector('#kc-panel')?.dataset.view === 'settings'", 8000);
    await js("[...document.querySelectorAll('#kc-panel .ks-list > .ks-row')].find(n => n.querySelector('.ks-title')?.textContent === 'Memory and data').click(); true");
    await waitFor("[...document.querySelectorAll('#kc-panel .ks-row.is-action')].some(n => /Safety/.test(n.textContent))");
    await js("[...document.querySelectorAll('#kc-panel .ks-row.is-action')].find(n => /Safety/.test(n.textContent)).click(); true");
    await waitFor("!!document.querySelector('#kc-panel .ks-danger-btn')");
    await measure('kip-safety', ['.ks-danger-btn'], { root: '#kc-panel', shots: ['night', 'own-dark', 'own-light'] }); await onRed('kip-safety', '.ks-danger-btn');
    await go({ tab: 'settings', section: 'know-how' }, "document.querySelectorAll('.kh-row').length > 0");
    await js("document.querySelector('.kh-row[data-card=\"k3\"]').click(); true");
    await waitFor("!!document.querySelector('.kh-page > .kh-card .kh-card-foot')");
    await measure('know-how', ['h1', '.kh-row', '.kh-card'], { root: '.kh-page' });
    await js("[...document.querySelectorAll('.kh-page > .kh-card .kh-card-foot button')].find(b => b.textContent === 'Forget').click(); true");
    await waitFor("!!document.querySelector('.kh-dialog .kh-btn-danger')");
    await measure('know-how-forget', ['.kh-btn-danger'], { root: '.kh-dialog', shots: ['parchment', 'own-dark', 'own-light'] }); await onRed('know-how-forget', '.kh-btn-danger');
    await js("[...document.querySelectorAll('.kh-dialog button')].find(b => b.textContent === 'Cancel').click(); true");
    await js("document.querySelector('.settings-window .settings-titlebar-btn[title=\"Close\"]')?.click(); true");
    await go({ tab: 'chat', sessionId: 's1' }, "!!document.querySelector('.usage-ring')");
    await js("document.querySelector('.usage-ring').click(); true");
    await waitFor("!!document.querySelector('.usage-ring-rowtext')");
    await measure('usage', ['.usage-ring-rowtext'], { root: 'body' });
    await send('chat');
    // The Workspace card: Code, then Changes with its commit message and the question before Discard all.
    const pane = '.chat-workspace-pane';
    await js("document.body.click(); document.querySelector('.chat-pane-icon[aria-label=\"Workspace\"]').click(); true");
    await waitFor(`!!document.querySelector('${pane} .cw-row[data-group="folder"]')`); await delay(300);
    await measure('workspace-code', ['.cw-row'], { root: '#chat-side-panel' });
    await js("[...document.querySelectorAll('#chat-side-panel .cw-modes [data-id=\"changes\"]')].find(n => n.getClientRects().length).click(); true");
    await waitFor(`!!document.querySelector('${pane} .cw-repo-message')`);
    await js(`(() => { const f = document.querySelector('${pane} .cw-repo-message'); f.value = 'Colours of the card'; f.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await measure('workspace-changes', ['.cw-repo-file', '.cw-repo-message', '.cw-repo-commit'], { root: '#chat-side-panel', shots: ['night', 'own-dark', 'own-light'] });
    await js(`document.querySelector('${pane} .cw-repo-discard-all').click(); true`);
    await waitFor("!!document.querySelector('#chat-side-panel .cw-repo-ask')");
    await measure('workspace-discard', ['.cw-repo-ask h3', '.cw-repo-ask p', '.cw-repo-ask .btn.danger'], { root: '#chat-side-panel .cw-repo-ask', shots: ['night', 'own-dark', 'own-light'] }); await onRed('workspace-discard', '.cw-repo-ask .btn.danger');
    await js("[...document.querySelectorAll('.cw-repo-ask button')].find(b => b.textContent === 'Cancel').click(); true");
    await go({ tab: 'library' }, "!!document.querySelector('.lib-hero-title')");
    await measure('library', ['.lib-hero-title']);
    assert.deepEqual(faults, [], 'every word reads in every look');
  } finally {
    if (knowHow === undefined) delete demoState.knowHow; else demoState.knowHow = knowHow;
    await update(before);
    await restore();
  }
};
