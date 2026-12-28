// Chat details' next context (screen 03; static/js/usageRebuild.js; host feature context_rebuild_queue) where a person meets it:
// the chat's own side panel in the whole app, with made-up answers. `ui-smoke.cjs --usage-panel-only`; pictures in the run folder.
// (usage-screens-width-checks.cjs measures the same screens alone on an empty page: never judge the look from its pictures.)
// Night and Parchment, a wide and a narrow window: the design font, Kairos's own scrollbar, the chosen tab seen, gold words
// readable on their ground, nothing sticking out, and queue, Undo and back.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const checkRingButtons = require('./usage-ring-buttons.cjs');

const DATA = {
  '/api/usage-screens/features': { on: ['usage_screens', 'context_inspector', 'context_rebuild_queue'] },
  '/api/sessions/s1/context': { available: true, used_tokens: 137400, capacity_tokens: 200000, percent: 68.7 },
  '/api/sessions/s1/context/inspect': { estimated: true, parts: [{ part: 'system prompt and tools', measured: true, size: { tokens: 25000 } },
    { part: 'conversation', measured: true, size: { tokens: 111000 }, replay_budget: { tokens: 40000 } }, { part: 'saved tool results', count: 34, groups: [{ label: 'run_shell_command', count: 21 }] }] },
  '/api/sessions/s1/context/rebuild': { available: true, queued: false, revision: 'r1', kind: 'trim', current: 137400, capacity: 200000, projected: 66400, results: 21, messages_kept: 12,
    request: 'Update the type scale across the site and check the phone layout, too. Keep the mobile title on two lines' },
};

// Text against what is really behind it: the first opaque ground up the tree, translucent ones laid over it.
const LOOK = `(() => {
  const rgb = c => { const n = document.createElement('canvas').getContext('2d', { willReadFrequently: true }); n.fillStyle = c; n.fillRect(0, 0, 1, 1); const d = n.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const ground = node => { const stack = []; for (let n = node; n; n = n.parentElement) { const c = rgb(getComputedStyle(n).backgroundColor); if (c[3]) stack.push(c); if (c[3] === 1) break; }
    let at = [128, 128, 128]; for (const c of stack.reverse()) at = at.map((v, i) => v * (1 - c[3]) + c[i] * c[3]); return at; };
  const light = c => { const [r, g, b] = c.map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
  const ratio = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
  const pane = document.querySelector('.us-pane'), out = { words: [], fonts: [], tab: 0, over: [], bar: '' };
  let scroller = pane; while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  out.bar = scroller ? getComputedStyle(scroller, '::-webkit-scrollbar').width + ' ' + getComputedStyle(scroller).scrollbarWidth + ' ' + getComputedStyle(scroller).scrollbarColor : 'none';
  for (const n of pane.querySelectorAll('.us-link, .us-tab, .us-row-title, .us-row-detail, .us-sub, .us-note, .us-big, .us-h, .us-intact, .us-ring-pct')) {
    if (!n.getClientRects().length) continue;
    const s = getComputedStyle(n), g = ground(n), c = rgb(s.color), a = c[3] * Number(s.opacity), seen = c.slice(0, 3).map((v, i) => v * a + g[i] * (1 - a));
    out.words.push([n.className + ' ' + n.textContent.slice(0, 24), +ratio(seen, g).toFixed(2)]); if (!n.matches('.us-ring-pct')) out.fonts.push(s.fontFamily.split(',')[0].replace(/["']/g, ''));
    const r = n.getBoundingClientRect(), p = scroller?.getBoundingClientRect(); if (p && (r.right > p.right + 1 || r.left < p.left - 1)) out.over.push(n.className);
  }
  const tabs = [...pane.querySelectorAll('.us-tab')], on = tabs.find(t => t.getAttribute('aria-selected') === 'true'), off = tabs.find(t => t !== on);
  out.tab = +ratio(ground(on), ground(off)).toFixed(3); out.tabLine = getComputedStyle(on).boxShadow; out.fonts = [...new Set(out.fonts)];
  return out; })()`;

module.exports = async function checkUsagePanel({ js, win, waitFor, delay, navigate, output }) {
  const appearance = await js("import('/static/js/appearance.js').then(m => { const a = m.getAppearance(); return { mode: a.mode }; })");
  const look = mode => js(`import('/static/js/appearance.js').then(m => { m.updateAppearance({ mode: '${mode}' }); return true; })`);
  const shot = async name => { await delay(350); fs.writeFileSync(path.join(output, `${name}.png`), (await win.webContents.capturePage()).toPNG()); };
  const press = what => js(`document.querySelector('.us-pane [data-rebuild="${what}"]').click()`);
  const wrong = [];
  const judge = async where => {
    const seen = await js(LOOK);
    for (const [what, ratio] of seen.words) if (ratio < 4.5) wrong.push(`${where}: ${what} is ${ratio} to 1`);
    if (seen.fonts.some(f => !/jost/i.test(f))) wrong.push(`${where}: fonts ${seen.fonts}`);
    if (seen.tab < 1.12 && seen.tabLine === 'none') wrong.push(`${where}: the chosen tab does not show (${seen.tab})`);
    if (seen.over.length) wrong.push(`${where}: sticks out: ${seen.over}`);
    return seen.bar;
  };
  try {
    win.setContentSize(1440, 900); await navigate('home');
    await js(`(() => { const data = window.usageFixture = ${JSON.stringify(DATA)}; window.usageFetch = window.fetch;
      window.fetch = (input, init = {}) => { const p = new URL(String(input?.url || input), location.origin).pathname, found = data[p]; if (!found) return window.usageFetch(input, init);
        if (p.endsWith('/context/rebuild') && (init.method || 'GET') !== 'GET') found.queued = init.method === 'POST';
        return Promise.resolve(new Response(JSON.stringify(found), { headers: { 'Content-Type': 'application/json' } })); }; return true; })()`);
    await js("import('/static/js/usageScreens.js').then(m => m.usageFeatures({ fresh: true })).then(() => true)");
    for (const mode of ['night', 'parchment']) {
      await look(mode === 'night' ? 'night' : 'default');
      for (const [size, width, height] of [['wide', 1440, 900], ['narrow', 900, 760]]) {
        win.setContentSize(width, height); await js('usageFixture["/api/sessions/s1/context/rebuild"].queued = false'); await navigate('home'); await navigate('chat', { sessionId: 's1' });
        await waitFor("!!document.querySelector('#chat-input')"); await delay(500);
        await waitFor("!!document.querySelector('.usage-ring-root button.usage-ring-btn, .usage-ring-root > button:not(.usage-ring-ctx-chip)')"); await js("document.querySelector('.usage-ring-root button.usage-ring-btn, .usage-ring-root > button:not(.usage-ring-ctx-chip)').click()");
        await waitFor("!!document.querySelector('.usage-ring-details')"); await js("document.querySelector('.usage-ring-details').click()");
        await waitFor("!!document.querySelector('.us-pane .us-ring-key')"); await shot(`E16-0-now-${size}-${mode}`); await judge(`${mode} ${size} now`);
        await js("document.querySelector('.us-pane .us-ring-key').click()"); await waitFor("!!document.querySelector('[data-rebuild=apply]')"); await shot(`E16-1-next-${size}-${mode}`); 
        const at = await js("(() => { const panel = document.querySelector('.us-pane').closest('.side-panel'), foot = document.querySelector('.us-foot').getBoundingClientRect(), box = panel.getBoundingClientRect(); return { title: panel.querySelector('.sp-title').textContent, back: !!panel.querySelector('.sp-back').getClientRects().length, ring: document.querySelector('.us-ring-wrap').getBoundingClientRect().width, low: box.bottom - foot.bottom }; })()");
        assert.equal(at.title, 'Next context'); assert.ok(at.back, 'Back is in the header'); assert.ok(at.ring >= 110, 'the large ring'); assert.ok(at.low >= 0 && at.low < 30, `the actions are at the panel's foot: ${at.low}`);
        console.log(mode, size, 'scrollbar', await judge(`${mode} ${size} next`));
        await press('apply'); await waitFor("!!document.querySelector('[data-rebuild=undo]')"); await js("document.querySelector('[data-rebuild=undo]').scrollIntoView({ block: 'center' })"); await shot(`E16-2-queued-${size}-${mode}`); await judge(`${mode} ${size} queued`);
        await press('undo'); await waitFor("!!document.querySelector('[data-rebuild=apply]')");
        // Work still running in the chat: the screen says the rebuild waits for it, queued and not (AR17).
        await js('usageFixture["/api/sessions/s1/context/rebuild"].waits_for = 1'); await press('apply'); await waitFor("!!document.querySelector('[data-rebuild=undo]')");
        assert.match(await js("document.querySelector('.us-queued').innerText"), /Waits until the work still running in this chat is done/);
        await js("document.querySelector('[data-rebuild=undo]').scrollIntoView({ block: 'center' })"); await shot(`E16-3-waits-queued-${size}-${mode}`); await judge(`${mode} ${size} waits, queued`);
        await press('undo'); await waitFor("!!document.querySelector('[data-rebuild=apply]')"); assert.match(await js("document.querySelector('.us-when').innerText"), /^It waits until the work/);
        await js("document.querySelector('.us-when').scrollIntoView({ block: 'center' })"); await shot(`E16-3-waits-${size}-${mode}`); await judge(`${mode} ${size} waits`); await js('usageFixture["/api/sessions/s1/context/rebuild"].waits_for = 0');
        if (size === 'wide') await press('cancel'); else await js("document.querySelector('.us-pane').closest('.side-panel').querySelector('.sp-back').click()"); await waitFor("!document.querySelector('[data-rebuild=apply]')");
        assert.deepEqual(await js("(() => { const p = document.querySelector('.us-pane').closest('.side-panel'); return [p.querySelector('.sp-title').textContent, !!p.querySelector('.sp-back').getClientRects().length, p.contains(document.activeElement)]; })()"), ['Chat details', false, true], 'back to the first level, the focus kept in the panel');
      }
    }
    // The last turn is the person's own, not the summary written after it, in plain words; and each tab leads to the recorded figures.
    win.setContentSize(1440, 900); await look('night'); await js('usageFixture["/api/sessions/s1/context/rebuild"].queued = false'); await navigate('home'); await navigate('chat', { sessionId: 's1' });
    await waitFor("!!document.querySelector('.usage-ring-root .usage-ring')"); await js("document.querySelector('.usage-ring-root .usage-ring').click()");
    await waitFor("!!document.querySelector('.usage-ring-details')"); await js("document.querySelector('.usage-ring-details').click()");
    await waitFor("!!document.querySelector('.us-pane .us-ring-head')");
    await js("document.querySelector('.us-tab[data-tab=usage]').click()"); await waitFor("document.querySelectorAll('.us-pane .us-row').length === 3");
    const turn = await js("document.querySelector('.us-pane .us-body').innerText");
    assert.match(turn, /3 requests/); assert.match(turn, /Your message · 4\.2\u00a0s/); assert.match(turn, /After a tool/); assert.doesNotMatch(turn, /tool_round|compact/);
    await shot('C14-last-turn'); await judge('last turn');
    for (const tab of ['context', 'usage', 'controls']) {
      await js(`document.querySelector('.us-tab[data-tab=${tab}]').click()`); await js("document.querySelector('.us-pane [data-details]').click()");
      await waitFor("!!document.querySelector('#usage-meter .usage-meter-rows')");
      const seen = await js("(() => { const m = document.querySelector('#usage-meter'), r = m.getBoundingClientRect(), top = document.elementFromPoint(r.left + r.width / 2, r.top + 12); return { text: m.innerText, inside: r.top >= 0 && r.left >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1, front: m.contains(top) }; })()");
      assert.ok(/Session total/i.test(seen.text) && /Context compacted/.test(seen.text) && /Cost/.test(seen.text), tab); assert.ok(seen.inside && seen.front, `${tab}: the figures are whole and in front`);
      if (tab === 'usage') await shot('C14-session-usage');
      await js("document.querySelector('#usage-meter .usage-meter-close').click()"); await waitFor("!document.querySelector('#usage-meter')");
    }
    // F104: a chat on a model with no plan limit (an API model, a local one) keeps its way to usage and Chat details: one ring,
    // how full it is; the word Context where no window is known; nothing where nothing was recorded.
    const seenMeter = () => js(`(() => { const b = document.querySelector('.chat-under .usage-ring'), r = b.getBoundingClientRect(), g = b.querySelector('.usage-ring-glyph');
      const dash = g.querySelector('.usage-ring-full')?.getAttribute('stroke-dasharray').split(' ').map(Number);
      return { meter: b.dataset.meter, fill: dash ? +(dash[0] / dash[1]).toFixed(2) : null, shown: r.width > 0 && r.height > 0, text: b.innerText.trim(), rings: g.getClientRects().length ? g.querySelectorAll('circle[stroke-dasharray]').length : 0, w: Math.round(r.width), h: Math.round(r.height), name: b.getAttribute('aria-label'),
        inside: r.right <= innerWidth && r.bottom <= innerHeight, clear: r.right <= document.querySelector('.chat-under .mep-btn, .chat-under .chat-header-model').getBoundingClientRect().left + 1 }; })()`);
    const usual = DATA['/api/sessions/s1/context'], noWindow = { available: true, used_tokens: 4200, capacity_tokens: null, percent: null };
    for (const kind of ['api', 'local']) for (const mode of ['night', 'parchment']) {
      await look(mode === 'night' ? 'night' : 'default');
      for (const [state, reading, want] of [['ring', usual, { meter: 'context', text: '', rings: 1, fill: .69 }], ['word', noWindow, { meter: 'word', text: 'Context', rings: 0, fill: null }]]) {
        await js(`usageFixture['/api/models/quotas'] = { models: [{ id: 'm1', name: 'Sample model', kind: '${kind}', model: 'sample', status: 'connected', quota: null, recorded: { today_tokens: 4000, week_tokens: 12000, total_tokens: 90000 } }] };
          usageFixture['/api/sessions/s1/context'] = ${JSON.stringify(reading)}; true`);
        await navigate('home'); await navigate('chat', { sessionId: 's1' });
        await waitFor(`document.querySelector('.chat-under .usage-ring:not([hidden])')?.dataset.meter === '${want.meter}'`); await delay(300);
        const meter = await seenMeter(), where = `${kind} ${mode} ${state}: ${JSON.stringify(meter)}`;
        assert.deepEqual({ meter: meter.meter, text: meter.text, rings: meter.rings, fill: meter.fill }, want, where);
        assert.ok(meter.shown && meter.inside && meter.clear && meter.h === 28 && (state === 'word' || meter.w === 28) && /^Model usage\. Context /.test(meter.name), where);
        await shot(`F104-${state}-${kind}-${mode}`);
        // Pressed as a person does, not by a script that would also reach a hidden button.
        await js("document.querySelector('.chat-under .usage-ring').focus()");
        assert.ok(await js("document.activeElement.matches('.chat-under .usage-ring')"), `${where}: the keyboard reaches it`);
        await js("document.activeElement.click()"); await waitFor("!document.querySelector('.usage-ring-pop').hidden");
        assert.match(await js("document.querySelector('.usage-ring-pop').innerText"), /12K tokens this week/, `${where}: its own usage`);
        await js("document.querySelector('.usage-ring-details').click()"); await waitFor("!!document.querySelector('.us-pane .us-ring-head')");
        assert.equal(await js("document.querySelector('.us-pane').closest('.side-panel').querySelector('.sp-title').textContent"), 'Chat details');
      }
    }
    await js(`usageFixture['/api/sessions/s1/context'] = { available: false }; usageFixture['/api/sessions/s1/usage'] = { runs: 0 }; true`);
    await navigate('home'); await navigate('chat', { sessionId: 's1' });
    await waitFor("document.querySelector('.chat-under .usage-ring:not([hidden])')?.dataset.meter === 'none'"); assert.equal((await seenMeter()).shown, false, 'nothing recorded, nothing shown');
    await checkRingButtons({ js, waitFor, where: 'a chat', ring: '.chat-under .usage-ring', opens: { 'Chat details': '.us-pane' } });
    assert.deepEqual(wrong, []);
  } finally {
    await js("if (window.usageFetch) { window.fetch = window.usageFetch; delete window.usageFetch; delete window.usageFixture; }"); await js("import('/static/js/usageScreens.js').then(m => m.usageFeatures({ fresh: true })).then(() => true)"); await look(appearance.mode); win.setContentSize(1440, 900); await navigate('home');
  }
};
