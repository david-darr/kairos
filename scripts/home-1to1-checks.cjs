// Home made 1:1 with the Prompt bar boards (David's review, 2026-12-18): ui-smoke.cjs --home-1to1-only.
// Board: Designs\Prompt bar (spec.md, png\home-dark.png, home-light.png, prompt-bar.html).
//   - the heading and the placeholder rotate each time Home opens (homeWords.js), never the same twice in a row;
//   - the permission starts on Full access each time Home opens, and the chat made there starts with it;
//   - the Project menu ends with New project, which makes a project with the app's own dialog and picks it;
//   - the model card ends with All models, which turns the same card into every model (older ones too);
//   - the Project and Permissions menus share the model card's translucent surface, solid when transparency is reduced;
//   - the measures: the bar 680 wide and 106 tall (padding 14/10/8, the prompt's first line under the top padding,
//     the 32 px row), the row under it 8 px below with 28 px chips, the heading in Cormorant Garamond italic 34 px
//     24 px above the bar (David asked for less than the board's 64), the prompt in Jost; every popup opens downward on Home.
// HOME_1TO1_SHOTS=<folder> saves the build's pictures (Night and Parchment, 1440 and 900 wide) for the side-by-sides.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const NEW_PROJECT = { id: 'p-home-new', name: 'Harbor launch' };

// A stand-in for the project routes while the check runs: the demo's fixture answers a new project with no id.
function backend({ state }) {
  const send = (res, value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); return true; };
  return {
    start() { state.home1to1 = { projects: [{ id: 'p1', name: 'Workspace design', instructions: '', document_ids: [] }] }; },
    stop() { delete state.home1to1; },
    data() { return state.home1to1 || {}; },
    serve(url, req, res) {
      const data = state.home1to1;
      if (!data) return false;
      if (url.pathname === '/api/projects' && req.method === 'GET') return send(res, data.projects);
      if (url.pathname === '/api/projects' && req.method === 'POST') {
        (async () => {
          let body = ''; for await (const chunk of req) body += chunk;
          const parsed = body ? JSON.parse(body) : {};
          const project = { ...NEW_PROJECT, name: parsed.name || NEW_PROJECT.name, instructions: parsed.instructions || '', document_ids: [] };
          data.projects.push(project);
          data.created = parsed;
          send(res, project);
        })().catch(error => send(res, { detail: String(error) }, 500));
        return true;
      }
      return false;
    },
  };
}

module.exports = async function home1to1Checks({ js, win, waitFor, delay, navigate, home, writes }) {
  const folder = process.env.HOME_1TO1_SHOTS || '';
  if (folder) fs.mkdirSync(folder, { recursive: true });
  const shot = async name => { if (!folder) return; await delay(500); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const look = patch => js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${JSON.stringify(patch)}))`);
  const settled = () => waitFor("!document.documentElement.classList.contains('tab-transition') && !document.documentElement.classList.contains('tab-fade')");
  const openHome = async () => {
    await navigate('notes'); await settled();
    await navigate('home'); await settled();
    await waitFor("!!document.querySelector('#chat-main.is-empty .rd-chat-idle h2') && !!document.querySelector('#chat-permission-pill')");
    await waitFor("document.querySelector('#chat-permission-pill').dataset.mode === 'auto'", 5000);
  };
  const words = () => js("({ heading: document.querySelector('.rd-chat-idle h2').textContent, placeholder: document.querySelector('#chat-input').placeholder })");
  const lists = await js("import('/static/js/homeWords.js').then(m => ({ headings: m.HOME_HEADINGS, placeholders: m.HOME_PLACEHOLDERS, greetings: ['Up late?', 'Good morning', 'Good afternoon', 'Good evening'] }))");
  assert.ok(lists.headings.length >= 15 && lists.placeholders.length >= 15, 'About 15 to 20 lines in each list');
  assert.ok(lists.placeholders.includes('Create anything you want') && lists.placeholders.includes("Wake up, daddy's home"), "David's two example lines are in the list");

  const state = () => home.data();
  home.start();
  try {
    await look({ mode: 'night' });
    win.setContentSize(1440, 900); await delay(300);

    // -- 1. Rotation: each opening draws a new heading and placeholder, from the lists, never the last one again.
    const seen = [];
    for (let i = 0; i < 5; i++) { await openHome(); seen.push(await words()); }
    for (const [i, w] of seen.entries()) {
      assert.ok(lists.headings.includes(w.heading) || lists.greetings.includes(w.heading), `Heading ${i} is one of the list: ${w.heading}`);
      assert.ok(lists.placeholders.includes(w.placeholder), `Placeholder ${i} is one of the list: ${w.placeholder}`);
      if (i) {
        assert.notEqual(w.heading, seen[i - 1].heading, 'The heading changes each time Home opens');
        assert.notEqual(w.placeholder, seen[i - 1].placeholder, 'The placeholder changes each time Home opens');
      }
    }
    // New chat (Home again from inside it) rolls them too.
    const before = await words();
    await js("document.querySelector('#chat-sessions .chat-new-btn, .chat-new-btn')?.click(), true");
    await waitFor(`document.querySelector('.rd-chat-idle h2').textContent !== ${JSON.stringify(before.heading)}`, 4000);

    // -- 2. Full access by default, every opening; a change holds only for this opening and makes no chat.
    await openHome();
    assert.equal(await js("document.querySelector('#chat-permission-pill .chat-permission-pill-name').textContent"), 'Full access', 'Home opens on Full access');
    const madeBefore = writes.filter(w => w.method === 'POST' && w.path === '/api/sessions').length;
    await js("document.querySelector('#chat-permission-pill').click(), true");
    await waitFor("!document.querySelector('#chat-permission-menu').classList.contains('hidden')");
    await js("document.querySelector('#chat-permission-menu [data-mode=base]').click(), true");
    await waitFor("document.querySelector('#chat-permission-pill').dataset.mode === 'base'");
    assert.equal(writes.filter(w => w.method === 'POST' && w.path === '/api/sessions').length, madeBefore, 'Choosing a mode on Home makes no chat');
    await openHome();
    assert.equal(await js("document.querySelector('#chat-permission-pill').dataset.mode"), 'auto', 'Opening Home again puts Full access back');

    // -- 3. The measures, against the board (home-dark.png; spec.md).
    const m = await js(`(() => {
      const r = s => { const n = document.querySelector(s); if (!n) return null; const b = n.getBoundingClientRect(); return { l: b.left, t: b.top, w: b.width, h: b.height, b: b.bottom, r: b.right }; };
      const bar = r('#chat-main .chat-input-bar'), input = r('#chat-input'), plus = r('#overflow-plus-btn'), mic = r('#chat-mic'), send = r('#chat-send'), under = r('.chat-under'), proj = r('.chat-prompt-project'), model = r('.chat-under .mep-btn'), h2 = r('.rd-chat-idle h2');
      const cs = s => getComputedStyle(document.querySelector(s));
      return { bar, input, plus, mic, send, under, proj, model, h2, inputFont: cs('#chat-input').fontFamily, inputSize: cs('#chat-input').fontSize, inputLine: cs('#chat-input').lineHeight,
        h2Font: cs('.rd-chat-idle h2').fontFamily, h2Size: cs('.rd-chat-idle h2').fontSize, h2Style: cs('.rd-chat-idle h2').fontStyle, h2Weight: cs('.rd-chat-idle h2').fontWeight,
        chipSize: cs('.chat-prompt-project').fontSize, bodyFont: getComputedStyle(document.body).fontFamily,
        fonts: [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family.replace(/"/g, '') + ' ' + f.style) };
    })()`);
    const near = (a, b, tol, label) => assert.ok(Math.abs(a - b) <= tol, `${label}: ${a} (board ${b})`);
    near(m.bar.w, 680, 0.5, 'The bar is 680 wide');
    near(m.bar.h, 106, 1.5, 'The bar is 106 tall');
    near(m.input.t - m.bar.t, 15, 1, 'The prompt starts right under the top padding (border 1 + 14)');
    near(m.input.h, 50, 1, 'The prompt is one 1.35 line with 30 px under it');
    near(m.plus.h, 32, 0.5, 'The row\'s buttons are 32 px'); near(m.mic.h, 32, 0.5, 'Dictate is 32 px');
    near(m.send.h, 36, 0.5, 'Send keeps its round 36 px');
    near(m.plus.t + m.plus.h / 2, m.send.t + m.send.h / 2, 0.5, '+ and Send share one centre line');
    near(m.bar.b - (m.plus.t + m.plus.h), 9, 1, 'The row sits 8 px above the bottom border');
    near(m.under.t - m.bar.b, 8, 1, 'The row under the bar is 8 px below it');
    near(m.proj.h, 28, 0.5, 'The project chip is 28 px'); assert.equal(m.chipSize, '12.5px', 'The chips use 12.5 px text');
    near(m.bar.t - m.h2.b, 24, 2, 'The heading sits 24 px above the bar (David: closer than the board\'s 64)');
    assert.equal(m.h2Size, '34px'); assert.equal(m.h2Style, 'italic'); assert.equal(m.h2Weight, '500');
    assert.match(m.h2Font, /^"Cormorant Garamond"/, 'The heading is Cormorant Garamond');
    assert.match(m.inputFont, /^Jost/, 'The prompt is Jost'); assert.match(m.bodyFont, /^Jost/, 'Home is Jost');
    assert.equal(m.inputSize, '15px'); assert.equal(m.inputLine, '20.25px');
    assert.ok(m.fonts.includes('Jost normal') && m.fonts.includes('Cormorant Garamond italic'), `Both design fonts are loaded: ${m.fonts}`);
    await shot('build-night-1440');

    // -- 4. Translucent cards: the Project and Permissions menus have the model card's surface, open downward.
    const surface = sel => js(`(() => { const n = document.querySelector(${JSON.stringify(sel)}), c = getComputedStyle(n), b = n.getBoundingClientRect(), chip = n.parentElement.getBoundingClientRect();
      return { bg: c.backgroundColor, blur: c.backdropFilter, look: [c.backgroundColor, c.backgroundImage, c.backdropFilter, c.borderTopColor, c.borderTopWidth, c.borderRadius, c.boxShadow].join(' | '),
        down: b.top >= chip.bottom + 6, gap: Math.round(b.top - chip.bottom) }; })()`);
    const translucent = (s, label) => {
      assert.match(s.bg, /\/ 0\.62\)$|, 0\.62\)$/, `${label}: the raised surface at 62% (${s.bg})`);
      assert.equal(s.blur, 'blur(18px) saturate(1.3)', `${label}: blurred behind`);
    };
    await js("document.querySelector('.chat-prompt-project').click(), true");
    await waitFor("!document.querySelector('#chat-project-menu').classList.contains('hidden') && document.querySelectorAll('#chat-project-menu [role^=menuitem]').length >= 3");
    const projectCard = await surface('#chat-project-menu');
    translucent(projectCard, 'Project menu');
    assert.ok(projectCard.down, `The Project menu opens downward on Home (${projectCard.gap})`);
    // -- 5. New project: the last row, the app's own project dialog, and the new project is picked.
    assert.equal(await js("[...document.querySelectorAll('#chat-project-menu [role^=menuitem]')].at(-1).textContent.trim()"), 'New project', 'The Project menu ends with New project');
    await shot('build-night-1440-project');
    await js("document.querySelector('#chat-project-menu .chat-project-new').click(), true");
    await waitFor("!!document.querySelector('.panel-dialog input[aria-label=\"Project name\"]')");
    await js(`(() => { const n = document.querySelector('.panel-dialog input[aria-label="Project name"]'); n.value = ${JSON.stringify(NEW_PROJECT.name)}; n.dispatchEvent(new Event('input')); [...document.querySelectorAll('.panel-dialog button')].find(b => b.textContent === 'Save').click(); return true; })()`);
    try { await waitFor(`document.querySelector('.chat-prompt-project-name').textContent === ${JSON.stringify(NEW_PROJECT.name)}`, 5000); }
    catch (error) { throw new Error(`${error.message}; chip: ${await js("document.querySelector('.chat-prompt-project-name').textContent")}; created: ${JSON.stringify(state().created)}; dialog open: ${await js("!!document.querySelector('.panel-dialog')")}`); }
    assert.strictEqual(state().created?.name, NEW_PROJECT.name, 'It was made through the project API');
    await waitFor("!document.querySelector('.panel-dialog input[aria-label=\"Project name\"]')", 4000);  // the dialog closed

    await js("document.querySelector('#chat-permission-pill').click(), true");
    await waitFor("!document.querySelector('#chat-permission-menu').classList.contains('hidden')");
    const permissionCard = await surface('#chat-permission-menu');
    translucent(permissionCard, 'Permissions menu');
    assert.ok(permissionCard.down, `The Permissions menu opens downward on Home (${permissionCard.gap})`);
    await shot('build-night-1440-permission');
    await js("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.querySelector('#chat-main').click(); true");
    await delay(200);

    // -- 6. All models: the card's last row turns the same card into every model; Newest models goes back.
    await js("document.querySelector('#chat-model-btn').click(), true");
    await waitFor("!!document.querySelector('.mep-pop:not([hidden])')");
    if (await js("document.querySelector('.mep-pop').dataset.face === 'effort'")) await js("document.querySelector('.mep-pop .mep-model').click(), true");
    await waitFor("document.querySelector('.mep-pop').dataset.face === 'models' && [...document.querySelectorAll('.mep-pop .mep-opt')].at(-1)?.textContent === 'All models' && !document.querySelector('.mep-pop').classList.contains('sizing')");
    const card = await js("(() => { const p = document.querySelector('.mep-pop'), c = getComputedStyle(p); return { w: p.getBoundingClientRect().width, bg: c.backgroundColor, blur: c.backdropFilter, rows: document.querySelectorAll('.mep-pop .mep-opt:not(.mep-action)').length, look: [c.backgroundColor, c.backgroundImage, c.backdropFilter, c.borderTopColor, c.borderTopWidth, c.borderRadius, c.boxShadow].join(' | ') }; })()");
    near(card.w, 264, 0.5, 'The model card is 264 wide'); translucent(card, 'Model card');
    // David, 2026-12-18: "the exact same translucent background that model selector popup has".
    assert.equal(projectCard.look, card.look, 'The Project menu has exactly the model card\'s surface');
    assert.equal(permissionCard.look, card.look, 'The Permissions menu has exactly the model card\'s surface');
    await shot('build-night-1440-models');
    await js("document.querySelector('.mep-pop .mep-more').click(), true");
    await waitFor("document.querySelector('.mep-pop').dataset.face === 'all' && !!document.querySelector('.mep-pop .mep-back') && !document.querySelector('.mep-pop .mep-grp')?.textContent.startsWith('Loading')");
    const all = await js("(() => { const p = document.querySelector('.mep-pop'); return { w: p.getBoundingClientRect().width, rows: document.querySelectorAll('.mep-pop .mep-opt:not(.mep-action)').length, old: !document.querySelector('#model-picker-menu:not(.hidden)'), more: [...document.querySelectorAll('.mep-pop .mep-opt')].at(-1).textContent }; })()");
    near(all.w, 264, 0.5, 'All models is the same 264 px card');
    assert.ok(all.rows >= card.rows, `All models lists every model, older ones too (${all.rows} >= ${card.rows})`);
    assert.ok(all.old, 'The old picker stays closed');
    assert.equal(all.more, 'More options', 'The full list ends with More options (custom model ID and set-up)');
    await shot('build-night-1440-all-models');
    await js("document.querySelector('.mep-pop .mep-back').click(), true");
    await waitFor("document.querySelector('.mep-pop').dataset.face === 'models'");
    await js("document.querySelector('.mep-pop').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true");
    await waitFor("document.querySelector('.mep-pop').hidden");

    // -- 7. The chat made on Home starts with Home's mode: picking a model makes it, then applies Full access.
    await openHome();
    const writesAt = writes.length;
    await js("document.querySelector('#chat-model-btn').click(), true");
    await waitFor("!!document.querySelector('.mep-pop:not([hidden])')");
    if (await js("document.querySelector('.mep-pop').dataset.face === 'effort'")) await js("document.querySelector('.mep-pop .mep-model').click(), true");
    await waitFor("document.querySelector('.mep-pop').dataset.face === 'models' && !!document.querySelector('.mep-pop .mep-opt:not(.mep-action):not(.cur)')");
    await js("document.querySelector('.mep-pop .mep-opt:not(.mep-action):not(.cur)').click(), true");
    for (let i = 0; i < 60 && !writes.slice(writesAt).some(w => /\/permission-mode$/.test(w.path)); i++) await delay(50);
    const made = writes.slice(writesAt);
    const createdAt = made.findIndex(w => w.method === 'POST' && w.path === '/api/sessions');
    const modeAt = made.findIndex(w => /^\/api\/sessions\/[^/]+\/permission-mode$/.test(w.path) && JSON.parse(w.body).mode === 'auto');
    assert.ok(createdAt >= 0 && modeAt > createdAt, `The chat made on Home starts on Full access (${made.map(w => w.path)})`);

    // -- 8. Pictures for the side-by-sides: Night and Parchment, 1440 and 900 wide.
    if (folder) {
      for (const [mode, name] of [['night', 'night'], ['default', 'parchment']]) {
        await look({ mode });
        for (const [w, h] of [[1440, 900], [900, 800]]) {
          win.setContentSize(w, h); await delay(400);
          await openHome();
          await shot(`build-${name}-${w}`);
        }
      }
    }
  } finally {
    home.stop();
    await look({ mode: 'night' });
    win.setContentSize(1440, 900);
  }
};
module.exports.backend = backend;
