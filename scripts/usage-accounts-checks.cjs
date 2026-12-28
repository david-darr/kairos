// Model usage per account (feat/usage-accounts, 2026-12-04). Runs behind `--usage-accounts-only` and in the full
// ui-smoke run, on the mocked backend (demo/fixtures.js: two Claude sign-ins, Personal and Work, each with its own
// reading in /api/models/quotas). It checks that:
//   1. Home's Model usage card has one row per account ("Claude · Personal", "Claude · Work", the default first),
//      each with its own two-ring meter, and a provider with one account shows only its name;
//   2. the usage ring under the prompt is the account the chat uses, and its popover lists each account, labelled;
//   3. nothing runs off the side. Pictures in Night and Light (Parchment) of the Home card and the open popover;
//   4. (usage pill, 2026-12-04) the Context pill is gone: the Model usage button is the only meter under the prompt, its
//      ring sits dead centre in the button (computed geometry, within 1px, Night and Light, desktop and phone widths), and
//      the chat's context reading is one line in its popover.
const assert = require('node:assert/strict');

module.exports = async ({ js, win, waitFor, capture, delay, navigate, demoState, overflow }) => {
  const saved = { modelAccounts: demoState.modelAccounts, modelAccountName: demoState.modelAccountName, signIns: demoState.signIns,
    signInDefaults: demoState.signInDefaults, signInNext: demoState.signInNext, setupConnections: demoState.setupConnections, empty: demoState.empty };
  const look = async (mode) => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)} }))`); await delay(300); };
  const before = await js("import('/static/js/appearance.js').then(m => JSON.stringify(m.getAppearance()))");
  const rows = () => js("[...document.querySelectorAll('[data-card=usage] .nc-usage-row')].map(r => r.querySelector('.nc-usage-name').textContent)");
  try {
    win.setContentSize(1440, 900); await delay(150);
    Object.assign(demoState, { modelAccounts: true, modelAccountName: 'Work', empty: false, setupConnections: [] });
    delete demoState.signIns; delete demoState.signInDefaults; delete demoState.signInNext;

    // 1. Home: one row per account, default first, a lone account unlabelled
    await navigate('home');
    await waitFor("document.querySelectorAll('[data-card=usage] .nc-usage-row').length === 4");
    assert.deepEqual(await rows(), ['Claude · Personal', 'Claude · Work', 'Codex', 'Local workspace'], 'one labelled row per Claude account, Codex and the local model unlabelled');
    const aria = await js("[...document.querySelectorAll('[data-card=usage] .nc-ring')].map(n => n.getAttribute('aria-label'))");
    assert.match(aria[0], /Personal: weekly 61 percent, 5-hour 34 percent/);
    assert.match(aria[1], /Work: weekly 90 percent, 5-hour 72 percent/);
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
    assert.deepEqual((await popRows()).slice(0, 3), ['Claude · Personal · this chat *', 'Claude · Work', 'Codex'], 'the popover lists each account, labelled, the chat\'s own flagged');
    assert.equal(await js("(() => { const r = document.querySelector('.usage-ring-pop').getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1; })()"), true, 'the popover stays on screen');
    for (const [name, mode] of [['night', 'night'], ['light', 'default']]) { await look(mode); await capture(`usage-accounts-ring-${name}`); }
    await js("document.querySelector('.usage-ring').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");

    // The chat moves to its Work connection: the ring follows, with that account's own figures.
    const fed = await js("fetch('/api/models').then(r => r.json()).then(list => list.find(m => m.name.includes('Work')).id)");
    await js(`document.dispatchEvent(new CustomEvent('kairos:chat-model', { detail: { endpointId: ${JSON.stringify(fed)} } }))`);
    await waitFor("document.querySelector('.usage-ring .usage-ring-label')?.textContent === '5h 72% · Week 90%'");
    assert.match((await ring()).title, /^Claude · Work:/);
    await js("document.querySelector('.usage-ring').click()");
    await waitFor("!document.querySelector('.usage-ring-pop').hidden");
    assert.deepEqual((await popRows()).slice(0, 2), ['Claude · Personal', 'Claude · Work · this chat *']);
    await js("document.querySelector('.usage-ring').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");

    // 4. The one meter under the prompt: no Context pill, the ring centred in its button, the context line in the popover.
    await js(`document.dispatchEvent(new CustomEvent('kairos:chat-model', { detail: { endpointId: ${JSON.stringify(await js("fetch('/api/models').then(r => r.json()).then(list => list.find(m => m.kind === 'claude_cli' && !m.cli_sign_in).id)"))} } }))`);
    await waitFor("document.querySelector('.usage-ring .usage-ring-label')?.textContent === '5h 34% · Week 61%'");
    assert.equal(await js("document.querySelectorAll('#context-pill, .context-pill').length"), 0, 'there is no Context pill');
    // The ring against its button: the vertical centres always agree; on a phone, where the button is the ring alone, so do
    // the horizontal ones. On a desktop the words sit beside the ring, so the ring is checked against the button's left edge instead.
    const geometry = () => js(`(() => { const b = document.querySelector('.usage-ring'), g = b.querySelector('.usage-ring-svg'), rb = b.getBoundingClientRect(), rg = g.getBoundingClientRect(), c = b.querySelector('circle');
      const circles = [...g.querySelectorAll('circle')].map(n => n.getBoundingClientRect()), box = { l: Math.min(...circles.map(r => r.left)), r: Math.max(...circles.map(r => r.right)), t: Math.min(...circles.map(r => r.top)), b: Math.max(...circles.map(r => r.bottom)) };
      return { dx: (box.l + box.r) / 2 - (rb.left + rb.width / 2), dy: (box.t + box.b) / 2 - (rb.top + rb.height / 2), w: rb.width, h: rb.height, gap: box.l - rb.left, gapTop: box.t - rb.top, gapBottom: rb.bottom - box.b, labelShown: getComputedStyle(b.querySelector('.usage-ring-label')).display !== 'none',
        why: (cs => ({ pad: cs.padding, border: cs.borderTopWidth, align: cs.alignItems, disp: cs.display, glyph: JSON.stringify(b.querySelector('.usage-ring-glyph').getBoundingClientRect()), svg: JSON.stringify(rg), label: JSON.stringify(b.querySelector('.usage-ring-label').getBoundingClientRect()), btn: JSON.stringify(rb) }))(getComputedStyle(b)) }; })()`);
    for (const [name, mode] of [['night', 'night'], ['light', 'default']]) {
      await look(mode);
      for (const [width, height] of [[1440, 900], [390, 844], [320, 700]]) {
        win.setContentSize(width, height); await delay(300);
        await waitFor("!!document.querySelector('.usage-ring:not([hidden])')");
        const g = await geometry();
        assert.ok(Math.abs(g.dy) <= 1, `the ring is vertically centred in its button at ${width} (${name}): ` + JSON.stringify(g));
        if (width <= 768) assert.ok(!g.labelShown && Math.abs(g.dx) <= 1 && g.w >= 44 && g.h >= 44, `on a phone the ring is dead centre in a 44 px button at ${width} (${name}): ` + JSON.stringify(g));
        else assert.ok(Math.abs(g.gap - g.gapTop) <= 1 && Math.abs(g.gapTop - g.gapBottom) <= 1, `the ring is as far from the button's left edge as from its top and bottom at ${width} (${name}): ` + JSON.stringify(g));
        await js("document.querySelector('.usage-ring').click()");
        await waitFor("!document.querySelector('.usage-ring-pop').hidden");
        const line = await js("(() => { const c = document.querySelector('.usage-ring-pop .usage-ring-context'); return c ? [c.querySelector('.usage-ring-ctx-label').textContent, c.querySelector('.usage-ring-ctx-value').textContent, c.querySelector('.usage-ring-ctx-detail').textContent] : null; })()");
        assert.ok(line && line[0] === 'Context' && /^18\.7%$|^19%$/.test(line[1]) && line[2] === '48,200 of 258,400 tokens', 'the popover carries the context line: ' + JSON.stringify(line));
        assert.equal(await js("(() => { const r = document.querySelector('.usage-ring-pop').getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1; })()"), true, `the popover stays on screen at ${width}`);
        assert.deepEqual(await overflow(), [], `nothing overflows at ${width}`);
        await capture(`usage-pill-${name}-${width}-popover`);
        await js("document.querySelector('.usage-ring').click()");
        await waitFor("document.querySelector('.usage-ring-pop').hidden");
        await capture(`usage-pill-${name}-${width}-prompt`);
        // The prompt box is one line high until it is used, so its hint is one line too: at 320 px the tops of a second one showed.
        if (width <= 768) {
          const hint = await js("(() => { const n = document.querySelector('#chat-input'); return { value: n.value, wraps: getComputedStyle(n, '::placeholder').whiteSpace, end: getComputedStyle(n).textOverflow, inner: n.scrollHeight, box: n.clientHeight, free: document.querySelector('.chat-header-model').getClientRects().length ? 0 : Math.round(document.querySelector('#chat-send').getBoundingClientRect().left - n.getBoundingClientRect().right) }; })()");
          assert.ok(hint.value === '' && hint.wraps === 'nowrap' && hint.end === 'ellipsis' && hint.inner <= hint.box + 1, `the prompt's hint is on one line at ${width} (${name}): ` + JSON.stringify(hint));
          assert.ok(hint.free <= 16, `the box reaches the send button while no model button stands between them, at ${width} (${name}): ` + JSON.stringify(hint));
          // In use, the model button is back between them, as wide as its name needs, up to the 72 px the bar gives it.
          await js("(n => { n.focus(); n.value = 'Hello'; n.dispatchEvent(new Event('input', { bubbles: true })); })(document.querySelector('#chat-input'))"); await delay(500);
          const used = await js("(() => { const b = q => { const n = document.querySelector(q), r = n.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right), n.getClientRects().length]; }; return { open: document.querySelector('.ms-composer').classList.contains('ms-composer-expanded'), input: b('#chat-input'), model: b('.chat-header-model'), send: b('#chat-send'), cut: [...document.querySelectorAll('#model-picker-label .model-label-name, #model-picker-label .model-label-version')].some(n => n.scrollWidth > n.clientWidth) }; })()");
          assert.ok(used.open && used.model[2] && used.model[1] - used.model[0] >= (used.cut ? 72 : 44) && used.input[1] <= used.model[0] && used.model[1] <= used.send[0], `the model button keeps its room at ${width} (${name}): ` + JSON.stringify(used));
          await capture(`usage-pill-${name}-${width}-used`);
          await js("(n => { n.value = ''; n.dispatchEvent(new Event('input', { bubbles: true })); n.blur(); })(document.querySelector('#chat-input'))"); await delay(400);
        }
      }
    }
    win.setContentSize(1440, 900); await delay(200);
  } finally {
    await js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${before}))`); await delay(300);
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete demoState[key]; else demoState[key] = value; }
  }
};
