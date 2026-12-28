// Look and fix's question (static/js/studioLookFix.js; host features studio_model_probes, studio_binding, studio_states,
// studio_evidence), opened over the app with made-up answers through the page's real api(). `ui-smoke.cjs --studio-lookfix-only`:
//   who looks   one row per connection: who can, why another cannot, Test only where it can prove something
//   Test        sends once, on the press only; the tested one is then picked and its own estimate shows
//   Start       quotes the estimate and the picked model; a stale one shows the new estimate and starts nothing by itself
//   failure     the words of a product state, never [object Object], with Open Models where that is the way out
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function checkStudioLookFix({ js, win, waitFor, delay, navigate, output }) {
  const appearance = await js("import('/static/js/appearance.js').then(m => { const a = m.getAppearance(); return { mode: a.mode, color: a.color }; })");
  const look = async value => { await js(`import('/static/js/appearance.js').then(m => { m.updateAppearance(${JSON.stringify(value)}); return true; })`); await delay(300); };
  const shot = async name => { await delay(250); fs.writeFileSync(path.join(output, `studio-lookfix-${name}.png`), (await win.webContents.capturePage()).toPNG()); };
  const text = selector => js(`document.querySelector(${JSON.stringify(selector)})?.textContent || ''`);
  const press = words => js(`(() => { const b = [...document.querySelectorAll('.slf-panel button')].find(n => n.textContent === ${JSON.stringify(words)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
  const open = () => js(`import('/static/js/studioLookFix.js').then(async m => {
    const { api } = await import('/static/js/api.js');
    window.lookJob = 'open'; window.modelsOpened = 0;
    m.askLookFix({ read: p => api(p, { toast: false }), write: (p, b) => api(p, { method: 'POST', body: JSON.stringify(b), toast: false }), endpoint: '/api/videos/abcdef123456', aspect: '16:9',
      features: { studio_model_probes: true, studio_binding: true, studio_evidence: true }, pick: { endpoint_id: 'c2', model: 'picked-model', effort: 'high' }, openModels: () => { window.modelsOpened++; } })
      .then(job => { window.lookJob = job; });
    return true; })`);
  try {
    win.setContentSize(1280, 860); await navigate('home');
    await js(`(() => {
      const row = (id, name, kind, mark, status, source, reason, testable) => ({ id, name, kind, mark, tasks: { plan_and_edit: { supported: true }, frame_review: { status, supported: status === 'supported', source, reason, testable } } });
      const s = window.lookFixture = { sent: [], stale: true, fail: null, agy: 'unverified',
        people: () => [row('c1', 'Claude Code', 'claude_cli', 'claude', 'supported', 'rule', 'r', false), row('c2', 'Codex', 'codex_cli', 'openai', 'unavailable', 'probe', 'It answered, but did not read the test pictures correctly.', true),
          row('c3', 'Antigravity', 'antigravity_cli', 'gemini', s.agy, s.agy === 'supported' ? 'probe' : 'rule', 'It read three test pictures correctly on this computer.', true), row('c4', 'Local model', 'local', '', 'unavailable', 'rule', 'r', false)] };
      window.lookFetch = window.fetch;
      const reply = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
      window.fetch = (url, options = {}) => {
        const u = new URL(url, location.origin), body = options.body && JSON.parse(options.body);
        if (u.pathname.endsWith('/capabilities')) return reply({ connections: s.people() });
        if (u.pathname.endsWith('/capabilities/test')) { s.sent.push(['test', body]); s.agy = 'supported'; return new Promise(r => setTimeout(r, 400)).then(() => reply({ status: 'supported' })); }
        if (u.pathname.endsWith('/evidence')) return reply({ records: [{ current: false }] });
        if (u.pathname.endsWith('/lookfix') && options.method !== 'POST') { const who = u.searchParams.get('endpoint_id') || 'c1'; return reply({ estimate: { estimate_id: 'est_' + who + (s.stale ? '1' : '2'), connection: { ok: true, id: who }, text: (s.stale ? 'At most 4 looks' : 'At most 5 looks') + ' by ' + (who === 'c3' ? 'Antigravity' : 'Claude Code') + '. Included in the plan it is signed in with.' } }); }
        if (u.pathname.endsWith('/lookfix')) { s.sent.push(['start', body]);
          if (s.stale) { s.stale = false; return reply({ detail: { message: 'The estimate is out of date.', state: 'stale_estimate', action: 'refresh_estimate' } }, 409); }
          if (s.fail) return reply({ detail: s.fail }, 409);
          return reply({ id: 'look1', kind: 'lookfix', status: 'queued' }); }
        return window.lookFetch(url, options);
      };
      return true; })()`);
    await open(); await waitFor("document.querySelectorAll('.slf-row').length === 4 && document.querySelector('.slf-cost').textContent.includes('Claude Code')");
    const rows = await js("[...document.querySelectorAll('.slf-row')].map(r => [r.querySelector('.slf-name').textContent, r.querySelector('input').disabled, r.querySelector('input').checked, !!r.querySelector('button')])");
    assert.deepEqual(rows, [['Claude Code', false, true, false], ['Codex', true, false, true], ['Antigravity', true, false, true], ['Local model', true, false, false]]);
    assert.match(await text('.slf-row[data-id=c2] .slf-why'), /did not read the test pictures/);
    assert.match(await text('.slf'), /that one no longer counts/, 'the last look is dated by the file');
    for (const [name, mode] of [['night', { mode: 'night' }], ['parchment', { mode: 'default' }]]) { await look(mode); await shot(name); }
    assert.deepEqual(await js('lookFixture.sent'), [], 'opening it sends nothing');

    await js("document.querySelector('.slf-row[data-id=c3] button').click()");
    await waitFor("document.querySelector('.slf-row[data-id=c3] button')?.textContent === 'Testing...'");
    await waitFor("document.querySelector('.slf-row[data-id=c3] input').checked && document.querySelector('.slf-cost').textContent.includes('Antigravity')");
    assert.deepEqual(await js('lookFixture.sent'), [['test', { endpoint_id: 'c3' }]]);
    assert.equal(await js("!!document.querySelector('.slf-row[data-id=c3] button')"), false, 'proven: nothing left to test');
    await shot('tested');

    assert.ok(await press('Start'));
    await waitFor("document.querySelector('.slf-said').textContent.includes('new estimate') && document.querySelector('.slf-cost').textContent.includes('At most 5')");
    assert.equal(await js('lookJob'), 'open', 'a stale estimate starts nothing');
    await js("lookFixture.fail = { message: 'Antigravity is signed out.', state: 'endpoint_unavailable', action: 'reconnect_or_switch' }");
    assert.ok(await press('Start')); await waitFor("document.querySelector('.slf-said').textContent.includes('signed out')");
    assert.doesNotMatch(await text('.slf-panel'), /object Object|409/);
    await shot('failed');
    assert.ok(await press('Open Models')); await waitFor("!document.querySelector('.slf-panel')");
    assert.deepEqual([await js('modelsOpened'), await js('lookJob')], [1, null]);

    await js('lookFixture.fail = null; lookFixture.sent = []'); await open();
    await waitFor("document.querySelector('.slf-cost')?.textContent.includes('Claude Code')");
    win.setContentSize(390, 800); await delay(300);
    assert.ok(await js("(() => { const p = document.querySelector('.slf-panel'); return p.scrollWidth <= p.clientWidth + 1 && p.getBoundingClientRect().right <= innerWidth; })()"), 'it fits a narrow window');
    await shot('narrow'); win.setContentSize(1280, 860);
    assert.ok(await press('Start')); await waitFor("lookJob && lookJob !== 'open'");
    assert.deepEqual(await js('lookFixture.sent'), [['start', { aspect: '16:9', endpoint_id: 'c1', estimate_id: 'est_c12' }]], 'the start quotes what was read');
  } finally {
    await js("(() => { document.querySelector('.slf-panel .modal-close-btn')?.click(); if (window.lookFetch) { window.fetch = window.lookFetch; delete window.lookFetch; } return true; })()");
    win.setContentSize(1440, 900); await look(appearance);
  }
};
