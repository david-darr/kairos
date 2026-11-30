// Settings desk (2026-11-29): the desktop Settings window laid out like the phone app's Settings. Runs alone with
// `--settings-desk-only` and inside the full ui-smoke run. Real settings.js, the mocked backend (demo/fixtures.js).
//
// For each look (Night, Parchment) at desktop width and at 1100 px it checks that:
//   1. the left list is grouped and named like the phone app, every row has an icon, a title and a chevron, rows line up;
//   2. every section opens (page header = row title) from its row, by deep link and by search;
//   3. every setting control the old window had is still on its page (scripts/fixtures/settings-controls-before.json,
//      recorded from `dev` f0e07fd1 before this change): same kind, same name, still visible;
//   4. nothing is cut off at the side of the page, keys reach the rows and controls with a focus ring;
//   5. the window itself still fits and no page throws.
//
// Recording and pictures:
//   SETTINGS_DESK_RECORD=<file>  writes the control list of every page to that file (used once, on dev, to make the fixture)
//   SETTINGS_DESK_SHOTS=<dir>    saves the pictures (the main list and four sections, both looks) to that folder, prefixed
//                                with SETTINGS_DESK_PREFIX (before or after)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const FIXTURE = path.join(__dirname, 'fixtures', 'settings-controls-before.json');
const LOOKS = { night: { mode: 'night' }, parchment: { mode: 'default' } };
const WIDTHS = [['desktop', 1440, 900], ['1100', 1100, 800]];
const SHOT_SECTIONS = ['added-models', 'connections', 'channels', 'bot-usage'];

// What a control is called: its own label, else its text, else its placeholder. Digits are masked so a count or a time of day
// in a label does not make two runs differ.
const COLLECT = `(() => {
  const root = document.querySelector('#settings-content');
  const content = root.getBoundingClientRect();
  const out = [], clipped = [];
  const selector = 'button, input, select, textarea, a[href], [role=switch], [role=button], [role=radio], summary, .custom-select-btn';
  for (const node of root.querySelectorAll(selector)) {
    const type = node.tagName === 'INPUT' ? ':' + (node.type || 'text') : '';
    const name = (node.getAttribute('aria-label') || (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA' ? '' : node.textContent)
      || node.placeholder || node.title || node.name || '').replace(/\\s+/g, ' ').trim().replace(/\\d+/g, '#').slice(0, 60);
    const key = node.tagName.toLowerCase() + type + ' ' + name;
    const rect = node.getBoundingClientRect();
    const visible = node.getClientRects().length > 0 && rect.width > 0;
    out.push({ key, visible });
    if (visible && node.closest('.set-body, .set-header') && (rect.right > content.right + 1 || rect.left < content.left - 1)) clipped.push(key);
  }
  return { controls: out, clipped, scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
})()`;

module.exports = async function settingsDesk({ js, win, waitFor, delay, navigate, capture, demoState, overflow, errors }) {
  const record = process.env.SETTINGS_DESK_RECORD;
  const shotsDir = process.env.SETTINGS_DESK_SHOTS;
  const prefix = process.env.SETTINGS_DESK_PREFIX || 'after';
  const before = !record && fs.existsSync(FIXTURE) ? JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) : null;
  if (!record) assert.ok(before, 'scripts/fixtures/settings-controls-before.json is missing');

  // The window pins itself to the size and place it first had (and is clamped to the screen it was on). Each run of this check starts
  // from the window's own default, as a person who opens Settings for the first time would see it.
  const unpin = () => js(`(() => { const w = document.querySelector('.settings-window'); if (!w) return; delete w.dataset.pinned;
    for (const p of ['position', 'left', 'top', 'width', 'height', 'maxWidth', 'maxHeight']) w.style[p] = ''; })()`);
  const open = (section) => js(`import('/static/js/views/settings.js').then(m => m.openSettingsWindow(${JSON.stringify(section || 'appearance')}))`);
  const close = async () => { if (await js("!!document.querySelector('.modal-backdrop:not(.hidden) .settings-window')")) await js(`document.querySelector('.settings-titlebar-btn[title="Close"]').click()`); await delay(250); };
  const search = (value) => js(`(() => { const i = document.querySelector('.settings-search'); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const setLook = async (look) => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${JSON.stringify(LOOKS[look])}))`); await delay(300); };
  const press = async (key, code, vk, text) => {
    for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, ...(type === 'keyDown' && text ? { text } : {}) });
    await delay(80);
  };
  const shot = async (name) => {
    if (!shotsDir) return;
    fs.mkdirSync(shotsDir, { recursive: true });
    await delay(350);
    fs.writeFileSync(path.join(shotsDir, `${prefix}-${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  // A page is settled when its controls are the same twice in a row, 200 ms apart, and nothing on it is still animating in.
  const settled = async (id) => {
    await waitFor(`document.querySelector('.set-page')?.dataset.page === ${JSON.stringify(id)} && document.querySelector('.set-body')?.children.length > 0`, 20000);
    let last = '';
    for (let i = 0; i < 40; i++) {
      const now = JSON.stringify((await js(COLLECT)).controls);
      if (now === last && !(await js("document.getAnimations().some(a => a.effect?.target?.closest?.('.set-page, .settings-nav'))"))) return;
      last = now; await delay(200);
    }
  };

  const problems = [];
  const errorsFrom = errors.length;  // only what this check causes counts; the full run keeps its own tally
  const expect = (ok, message) => { if (!ok) problems.push(message); };
  const botsLiveBefore = demoState.botsLive;
  demoState.isAdmin = true;
  win.setContentSize(1440, 900); await delay(350);
  await navigate('home');

  const ids = async () => js("[...document.querySelectorAll('.settings-nav-item')].map(n => n.dataset.section)");
  const visitAll = async (each) => {
    for (const id of await ids()) {
      demoState.botsLive = (id === 'bots' || id.startsWith('bot-')) ? true : botsLiveBefore;
      await js(`document.querySelector('.settings-nav-item[data-section="${id}"]').click()`);
      await settled(id);
      if (id.startsWith('bot-') || id === 'bots') await delay(300);
      await each(id);
    }
    demoState.botsLive = botsLiveBefore;
  };

  // -- recording, once, on dev --------------------------------------------------------------------------------------------
  if (record) {
    await setLook('parchment');
    await open('appearance'); await waitFor("document.querySelectorAll('.settings-nav-item').length > 20");
    const labels = {}, controls = {}, clipped = {};
    await visitAll(async (id) => {
      labels[id] = await js(`document.querySelector('.settings-nav-item[data-section="${id}"] .settings-nav-label').textContent`);
      const got = await js(COLLECT);
      controls[id] = got.controls; clipped[id] = got.clipped;
    });
    fs.writeFileSync(record, JSON.stringify({ recordedFrom: 'dev f0e07fd1, admin, 1440x900, Parchment', sections: Object.keys(labels), labels, controls, clipped }, null, 1));
    console.log(`Recorded ${Object.keys(labels).length} sections, ${Object.values(controls).reduce((n, c) => n + c.length, 0)} controls to ${record}`);
  }

  // -- pictures -----------------------------------------------------------------------------------------------------------
  // The main list (top and bottom) and four sections. The Bots-backed pages are drawn with their fixtures on, as a person would see them.
  const shotSet = async (tag) => {
    if (!shotsDir) return;
    await open('appearance'); await waitFor("document.querySelectorAll('.settings-nav-item').length > 20");
    await settled('appearance'); await shot(`${tag}-main`);
    await js("document.querySelector('#settings-nav').scrollTop = 99999"); await delay(200); await shot(`${tag}-main-list-end`);
    await js("document.querySelector('#settings-nav').scrollTop = 0");
    for (const id of SHOT_SECTIONS) {
      demoState.botsLive = (id === 'bots' || id.startsWith('bot-')) || id === 'connections' ? true : botsLiveBefore;
      await js(`document.querySelector('.settings-nav-item[data-section="${id}"]').click()`);
      await settled(id); await delay(400); await shot(`${tag}-${id}`);
    }
    demoState.botsLive = botsLiveBefore;
    await close();
  };
  if (shotsDir && (record || process.env.SETTINGS_DESK_PICTURES_ONLY)) {
    for (const look of Object.keys(LOOKS)) { await setLook(look); win.setContentSize(1440, 900); await delay(350); await unpin(); await shotSet(look); }
  }
  if (record) { await close(); demoState.isAdmin = true; return; }

  // -- the checks, in every look at every width ----------------------------------------------------------------------------
  const PHONE_ORDER = [
    ['You', ['account']],
    ['General', ['appearance', 'layout', 'notifications', 'reach-me', 'shortcuts']],
    ['Models and voice', ['added-models', 'add-models', 'speech', 'bot-voice', 'images']],
    ['Connections', ['channels', 'connections', 'remote', 'phone']],
    ['Bots', ['bots', 'bot-keys', 'bot-logins', 'bot-about-you', 'bot-skill-library', 'bot-usage', 'bot-housekeeping', 'bot-templates', 'bot-computers']],
    ['Your data', ['vault']],
    ['Access', ['permissions', 'agent-tools', 'computer-use', 'forge']],
    ['Administration', ['users', 'logs', 'runs', 'sandbox-changes', 'file-checkpoints', 'hooks', 'system']],
  ];
  const PHONE_NAMES = { account: 'Your account', appearance: 'Appearance', layout: 'Layout', notifications: 'Notifications', 'reach-me': 'Reach me',
    shortcuts: 'Shortcuts', 'added-models': 'Models and connections', 'add-models': 'Add Models', speech: 'Speech and voice', 'bot-voice': 'Bot call voice',
    images: 'Image generation', channels: 'Channels and connectors', connections: 'Integrations', remote: 'Remote access', phone: 'Phone lines',
    bots: 'Bot preferences', 'bot-keys': 'Keys', 'bot-logins': 'Signed-in sites', 'bot-about-you': 'About you', 'bot-skill-library': 'Skill library',
    'bot-usage': 'Usage and spend', 'bot-housekeeping': 'Housekeeping', 'bot-templates': 'Templates', 'bot-computers': 'Bot computers', vault: 'Vault',
    permissions: 'Permissions', 'agent-tools': 'Agent tools', 'computer-use': 'Computer use', forge: 'Forge', users: 'Users', logs: 'Logs', runs: 'Runs',
    'sandbox-changes': 'Sandbox changes', 'file-checkpoints': 'File checkpoints', hooks: 'Hooks', system: 'Backups and system' };

  for (const look of Object.keys(LOOKS)) {
    await setLook(look);
    for (const [size, width, height] of WIDTHS) {
      const label = `${look} ${size}`;
      win.setContentSize(width, height); await delay(400);
      await unpin();
      await open('appearance'); await waitFor("document.querySelectorAll('.settings-nav-item').length > 20");
      await settled('appearance');

      // 1. the list: groups, order, names, rows
      const groups = await js(`[...document.querySelectorAll('.settings-nav-group')].map(g => ({ title: g.textContent, ids: [...g.nextElementSibling.querySelectorAll('.settings-nav-item')].map(n => n.dataset.section) }))`);
      assert.deepEqual(groups.map(g => [g.title, g.ids]), PHONE_ORDER, label + ' the list is grouped and ordered like the phone app');
      const names = await js("Object.fromEntries([...document.querySelectorAll('.settings-nav-item')].map(n => [n.dataset.section, n.querySelector('.settings-nav-label').textContent]))");
      assert.deepEqual(names, PHONE_NAMES, label + ' rows carry the phone app names');
      const rows = await js(`[...document.querySelectorAll('.settings-nav-item')].map(n => {
        const icon = n.querySelector('.settings-nav-icon'), svg = n.querySelector('.settings-nav-icon svg'), text = n.querySelector('.settings-nav-label');
        const r = n.getBoundingClientRect(), i = icon.getBoundingClientRect(), t = text.getBoundingClientRect();
        const chevron = getComputedStyle(n, '::after');
        return { id: n.dataset.section, h: r.height, iconLeft: Math.round(i.left - r.left), iconW: Math.round(i.width), iconShown: !!svg && i.width > 0 && getComputedStyle(icon).display !== 'none',
          textLeft: Math.round(t.left - r.left), clipped: text.scrollWidth > text.clientWidth + 1, chevron: chevron.content !== 'none' && chevron.content !== 'normal' || n.querySelector('.settings-nav-chevron') !== null };
      })`);
      expect(rows.every(r => r.iconShown), label + ' every row has an icon: ' + rows.filter(r => !r.iconShown).map(r => r.id));
      expect(rows.every(r => r.h >= 44), label + ' rows are tall enough to hit: ' + rows.filter(r => r.h < 44).map(r => r.id + ' ' + r.h));
      expect(new Set(rows.map(r => r.iconLeft)).size === 1 && new Set(rows.map(r => r.textLeft)).size === 1, label + ' icons and titles line up: ' + JSON.stringify([...new Set(rows.map(r => r.iconLeft + '/' + r.textLeft))]));
      expect(rows.every(r => !r.clipped), label + ' no title is cut off: ' + rows.filter(r => r.clipped).map(r => r.id));
      expect(rows.every(r => r.chevron), label + ' every row has a chevron');
      const frame = await js(`(() => { const w = document.querySelector('.settings-window').getBoundingClientRect(), n = document.querySelector('#settings-nav').getBoundingClientRect(), c = document.querySelector('#settings-content').getBoundingClientRect();
        return { windowW: w.width, navW: n.width, contentW: c.width, side: Math.abs(n.right - c.left) < 2 && w.right >= c.right - 1 }; })()`);
      expect(frame.side && frame.contentW > 500 && frame.navW >= 240 && frame.navW <= 340, label + ' list on the left, page on the right ' + JSON.stringify(frame));

      // 2. every section opens, from its row, with the page header naming it; nothing is cut off at the side; the controls are all still there
      const seen = {};
      await visitAll(async (id) => {
        const title = await js("document.querySelector('#settings-content .set-title')?.textContent");
        expect(title === names[id], `${label} ${id} page header says "${title}", the row says "${names[id]}"`);
        const got = await js(COLLECT);
        seen[id] = got;
        expect(got.scrollWidth <= got.clientWidth + 2, `${label} ${id} the page scrolls sideways ${got.scrollWidth} > ${got.clientWidth}`);
        const oldClipped = new Set((before.clipped || {})[id] || []);
        const newClip = got.clipped.filter(k => !oldClipped.has(k));
        expect(!newClip.length, `${label} ${id} controls cut off at the side: ${newClip.join(' | ')}`);
      });
      expect(Object.keys(seen).length === PHONE_ORDER.flatMap(g => g[1]).length, label + ' every section was visited');

      // 3. nothing that was a setting is gone: same kind, same name, and still shown where it was shown
      const missing = [];
      for (const id of before.sections) {
        const now = seen[id];
        if (!now) { missing.push(`section ${id}`); continue; }
        const have = new Map();
        for (const c of now.controls) { const k = c.key + (c.visible ? ' +' : ' -'); have.set(k, (have.get(k) || 0) + 1); }
        const need = new Map();
        for (const c of before.controls[id]) { const k = c.key + (c.visible ? ' +' : ' -'); need.set(k, (need.get(k) || 0) + 1); }
        for (const [k, n] of need) if ((have.get(k) || 0) < n) missing.push(`${id}: ${k} (${n} before, ${have.get(k) || 0} now)`);
      }
      assert.deepEqual(missing, [], label + ' every control that was there is still there');

      // 4. deep links, old ids and search reach the same pages
      for (const [old, now] of [['integrations', 'connections'], ['bot-apps', 'connections']]) {
        await open(old); await waitFor(`document.querySelector('.set-page')?.dataset.page === ${JSON.stringify(now)}`, 15000);
        expect(await js("document.querySelector('.settings-nav-item.active')?.dataset.section") === now, `${label} the old id ${old} still lands on ${now}`);
      }
      for (const id of ['permissions', 'remote', 'vault', 'account']) {
        await open(id); await waitFor(`document.querySelector('.set-page')?.dataset.page === ${JSON.stringify(id)}`, 15000);
        expect(await js("document.querySelector('.settings-nav-item.active')?.dataset.section") === id, `${label} deep link ${id} opens it with its row marked`);
      }
      for (const [term, id] of [['2fa', 'account'], ['tailscale', 'remote'], ['usage and spend', 'bot-usage'], ['phone lines', 'phone'], ['models and connections', 'added-models'], ['connected apps', 'connections']]) {
        await search(term);
        expect((await js("[...document.querySelectorAll('.settings-nav-item')].filter(n => !n.hidden).map(n => n.dataset.section)")).includes(id), `${label} searching "${term}" finds ${id}`);
      }
      await search('zzzzzz-nothing');
      expect(await js("[...document.querySelectorAll('.settings-nav-group')].filter(g => !g.hidden).length") === 0, label + ' a search with no match leaves no heading');
      await search('');

      // 5. keys: Tab from the search box reaches a row, which shows a focus ring and opens with Enter; controls on a page ring too
      await js("document.querySelector('.settings-search').focus()");
      await press('Tab', 'Tab', 9);
      const focused = await js(`(() => { const n = document.activeElement; const cs = getComputedStyle(n);
        return { row: n.classList.contains('settings-nav-item'), ring: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2 || /\\d/.test(cs.boxShadow.replace(/rgba?\\([^)]*\\)/g, '')) }; })()`);
      expect(focused.row && focused.ring, label + ' Tab reaches a row and it shows a focus ring ' + JSON.stringify(focused));
      await js("document.querySelector('.settings-nav-item[data-section=notifications]').focus()");
      await press('Enter', 'Enter', 13, '\r');
      await waitFor("document.querySelector('.set-page')?.dataset.page === 'notifications'");
      await js("document.querySelector('.settings-nav-item[data-section=computer-use]').click()");
      await settled('computer-use');
      await press('Tab', 'Tab', 9);  // a key press first, so the next focus counts as keyboard focus and :focus-visible applies
      const control = await js(`(() => { const rings = {};
        for (const [name, node] of [['switch', document.querySelector('#settings-content .set-switch:not(:disabled)')], ['button', document.querySelector('#settings-content .btn:not(:disabled)')], ['field', document.querySelector('#settings-content :is(input:not([type=checkbox]):not([type=hidden]), select, textarea):not(:disabled)')]]) {
          if (!node) { rings[name] = 'none on this page'; continue; }
          node.focus(); const cs = getComputedStyle(node);
          rings[name] = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2 || /\\d/.test(cs.boxShadow.replace(/rgba?\\([^)]*\\)/g, ''));
        }
        return rings; })()`);
      expect(Object.values(control).every(v => v === true || v === 'none on this page') && control.switch === true, label + ' controls on a page show a focus ring ' + JSON.stringify(control));

      // 6. the window still fits on screen
      const fit = await js(`(() => { const w = document.querySelector('.settings-window').getBoundingClientRect(); return w.left >= 0 && w.top >= 0 && w.right <= innerWidth + 1 && w.bottom <= innerHeight + 1; })()`);
      expect(fit, label + ' the window fits the screen');
      await close();
      await unpin();
      await shotSet(`${look}-${size}`);
    }
  }
  assert.deepEqual(errors.slice(errorsFrom), [], 'Settings desk renderer errors');
  assert.deepEqual(problems, [], 'Settings desk problems:\n' + problems.join('\n'));
  win.setContentSize(1440, 900); await delay(350);
};

module.exports.FIXTURE = FIXTURE;
