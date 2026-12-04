// Model usage per account (feat/usage-accounts, 2026-12-04). Runs behind `--usage-accounts-only` and in the full
// ui-smoke run, on the mocked backend (demo/fixtures.js: two Claude sign-ins, Personal and FedStack, each with its own
// reading in /api/models/quotas). It checks that:
//   1. Home's Model usage card has one row per account ("Claude · Personal", "Claude · FedStack", the default first),
//      each with its own two-ring meter, and a provider with one account shows only its name;
//   2. the usage ring under the prompt is the account the chat uses, and its popover lists each account, labelled;
//   3. nothing runs off the side. Pictures in Night and Light (Parchment) of the Home card and the open popover.
const assert = require('node:assert/strict');

module.exports = async ({ js, win, waitFor, capture, delay, navigate, demoState, overflow }) => {
  const saved = { modelAccounts: demoState.modelAccounts, modelAccountName: demoState.modelAccountName, signIns: demoState.signIns,
    signInDefaults: demoState.signInDefaults, signInNext: demoState.signInNext, setupConnections: demoState.setupConnections, empty: demoState.empty };
  const look = async (mode) => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)} }))`); await delay(300); };
  const before = await js("import('/static/js/appearance.js').then(m => JSON.stringify(m.getAppearance()))");
  const rows = () => js("[...document.querySelectorAll('[data-card=usage] .nc-usage-row')].map(r => r.querySelector('.nc-usage-name').textContent)");
  try {
    win.setContentSize(1440, 900); await delay(150);
    Object.assign(demoState, { modelAccounts: true, modelAccountName: 'FedStack', empty: false, setupConnections: [] });
    delete demoState.signIns; delete demoState.signInDefaults; delete demoState.signInNext;

    // 1. Home: one row per account, default first, a lone account unlabelled
    await navigate('home');
    await waitFor("document.querySelectorAll('[data-card=usage] .nc-usage-row').length === 4");
    assert.deepEqual(await rows(), ['Claude · Personal', 'Claude · FedStack', 'Codex', 'Local workspace'], 'one labelled row per Claude account, Codex and the local model unlabelled');
    const aria = await js("[...document.querySelectorAll('[data-card=usage] .nc-ring')].map(n => n.getAttribute('aria-label'))");
    assert.match(aria[0], /Personal: weekly 61 percent, 5-hour 34 percent/);
    assert.match(aria[1], /FedStack: weekly 90 percent, 5-hour 72 percent/);
    assert.equal(await js("document.querySelectorAll('[data-card=usage] .nc-usage-row')[1].querySelectorAll('.nc-ring circle[stroke-dasharray]').length"), 2, 'the same two-ring meter');
    assert.deepEqual(await overflow(), [], 'Home fits');
    for (const [name, mode] of [['night', 'night'], ['light', 'default']]) { await look(mode); await capture(`usage-accounts-home-${name}`); }

    // 2. The chat's ring: the account the chat uses, and a popover naming each account
    await navigate('chat', { sessionId: 's1' });
    await waitFor("!!document.querySelector('.usage-ring:not([hidden])')");
    const ring = () => js("(() => { const b = document.querySelector('.usage-ring'); return { label: b.querySelector('.usage-ring-label').textContent, title: b.title, aria: b.getAttribute('aria-label') }; })()");
    const own = await ring();
    assert.equal(own.label, '5h 34% · Week 61%');
    assert.match(own.title, /^Claude · Personal:/, 'the tooltip names the account this chat uses');
    await js("document.querySelector('.usage-ring').click()");
    await waitFor("!document.querySelector('.usage-ring-pop').hidden");
    const popRows = () => js("[...document.querySelectorAll('.usage-ring-pop .usage-ring-row')].map(r => r.querySelector('b').textContent + (r.classList.contains('is-here') ? ' *' : ''))");
    assert.deepEqual((await popRows()).slice(0, 3), ['Claude · Personal · this chat *', 'Claude · FedStack', 'Codex'], 'the popover lists each account, labelled, the chat\'s own flagged');
    assert.equal(await js("(() => { const r = document.querySelector('.usage-ring-pop').getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1; })()"), true, 'the popover stays on screen');
    for (const [name, mode] of [['night', 'night'], ['light', 'default']]) { await look(mode); await capture(`usage-accounts-ring-${name}`); }
    await js("document.querySelector('.usage-ring').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");

    // The chat moves to its FedStack connection: the ring follows, with that account's own figures.
    const fed = await js("fetch('/api/models').then(r => r.json()).then(list => list.find(m => m.name.includes('FedStack')).id)");
    await js(`document.dispatchEvent(new CustomEvent('kairos:chat-model', { detail: { endpointId: ${JSON.stringify(fed)} } }))`);
    await waitFor("document.querySelector('.usage-ring .usage-ring-label')?.textContent === '5h 72% · Week 90%'");
    assert.match((await ring()).title, /^Claude · FedStack:/);
    await js("document.querySelector('.usage-ring').click()");
    await waitFor("!document.querySelector('.usage-ring-pop').hidden");
    assert.deepEqual((await popRows()).slice(0, 2), ['Claude · Personal', 'Claude · FedStack · this chat *']);
    await js("document.querySelector('.usage-ring').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  } finally {
    await js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${before}))`); await delay(300);
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete demoState[key]; else demoState[key] = value; }
  }
};
