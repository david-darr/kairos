// Settings desk (2026-11-29): the desktop Settings window laid out like the phone app's Settings. Runs alone with
// `--settings-desk-only` and inside the full ui-smoke run. Real settings.js, the mocked backend (demo/fixtures.js).
//
// For each look (Night, Parchment) at desktop width and at 1100 px it checks that:
//   1. the left list is grouped and named like the phone app, every row has an icon, a title and a chevron, rows line up;
//   2. every section opens (page header = row title) from its row, by deep link and by search;
//   3. every setting control the old window had is still on its page (scripts/fixtures/settings-controls-before.json,
//      recorded from `dev` f0e07fd1 before this change): same kind, same name, still visible;
//   4. nothing is cut off at the side of the page, keys reach the rows and controls with a focus ring;
//   5. the window itself still fits and no page throws;
//   6. the fields Settings does not own keep their own look (the Integrations search is one pill with one focus ring, the catalog search
//      is a pill, the spend cap sits level with its button), and no field is boxed inside a bordered wrapper;
//   7. the signed-in side (Your account, Users) with sign-in switched on, and the list's own details: a search pill, the theme value
//      following a change, headings and groups for a screen reader, keys going in on open and coming back on close;
//   8. a page that comes up blank FAILS: the recording waits for each page to finish loading, a page that never settles or never
//      reaches its recorded controls throws, and the comparison is shown to fail on an emptied page (section 9 below).
//
// Recording and pictures:
//   SETTINGS_DESK_RECORD=<file>  writes the control list of every page to that file (used on dev, to make the fixture; needs
//                                demo/fixtures.js state.authOn and the --settings-desk-only flag overlaid on a dev checkout)
//   SETTINGS_DESK_SHOTS=<dir>    saves the pictures (the main list and four sections, both looks) to that folder, prefixed
//                                with SETTINGS_DESK_PREFIX (before or after)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const FIXTURE = path.join(__dirname, 'fixtures', 'settings-controls-before.json');
const LOOKS = { night: { mode: 'night' }, parchment: { mode: 'default' } };
const WIDTHS = [['desktop', 1440, 900], ['1100', 1100, 800]];
const SHOT_SECTIONS = ['added-models', 'connections', 'bot-usage'];
// Pages that moved into another since the recording (2026-12-02: Channels and connectors became the Messaging card on Connectors):
// their recorded controls are looked for on the page they moved to.
const MOVED = { channels: 'connections' };
// Controls renamed since the recording: the Connectors page's last filter (2026-12-02) was "Tool servers".
// Kip's flat style is named Soft light (b11b1640, 2026-12-12); the computer steps menu is named by its label, not its value.
// Kip's style buttons (2026-12-19): each preview's sleeping "zz" is read twice since the layered Kip (ccd78419, David approved),
// so the recorded "zzFlat" and "zzPixel" now read "zzzzSoft light" and "zzzzPixel".
const RENAMED = { 'button Tool servers': 'button Connectors', 'button zzFlat': 'button zzzzSoft light', 'button zzPixel': 'button zzzzPixel',
  'button Keep computer steps for # days': 'button Keep computer steps' };
// Controls removed on purpose since the recording: the admin-only Catalog card (2026-12-02), whose servers are the app list now.
const RETIRED = { connections: ['summary Browse the MCP catalog (# servers)', 'input:search Search catalog servers', 'a Documentation', 'a Documentation',
  'button Add', 'button Add and sign in'],
  // Backups no longer carry saved passwords or keys (security H2, 32671cf9, 2026-12-12), so the System page lost its toggle.
  system: ['button Include saved passwords and keys'],
  // Change password asks for the current password in its own confirm step now (security H4, 32671cf9), so the signed-in
  // Account page has one new-password field where it had a current and a new one. "Disable" for two-factor was recorded while it
  // still showed with two-factor off: a hidden button in Settings is off the screen since 42144367 (2026-12-25), as settings.js always meant.
  'auth:account': ['input:password ', 'input:password ', 'button Disable'],
  // The same change gave Users' new-account password a placeholder, so it is recorded under its old, empty name.
  'auth:users': ['input:password '],
  // Halftone is no longer a Kip style (8d9acf40 dropped it from kipStyle.js KIP_STYLES).
  appearance: ['button zzHalftone'] };
const renamed = (list, id) => { const out = (list || []).map(c => ({ ...c, key: RENAMED[c.key] || c.key }));
  for (const key of RETIRED[id] || []) { const at = out.findIndex(c => c.key === key && c.visible); if (at >= 0) out.splice(at, 1); }
  return out; };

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

// The rows of the list whose name, value and chevron need more room than the row has.
const WIDER = `[...document.querySelectorAll('.settings-nav-item')].filter(n => n.getClientRects().length).filter(n => n.scrollWidth > n.clientWidth + 1).map(n => n.dataset.section)`;

// Every visible text field, with how it is drawn: its own border, and any bordered box around it that is nearly the same size (a field
// boxed inside a field: the search pill that gets a second rounded box inside it). Rows, groups and sections are the page's own frame.
const FIELDS = `(() => {
  const root = document.querySelector('#settings-content');
  const own = (n) => { const c = getComputedStyle(n); return ['Top', 'Right', 'Bottom', 'Left'].some(side => parseFloat(c['border' + side + 'Width']) > 0 && c['border' + side + 'Style'] !== 'none' && !/rgba\(.*, 0\)$/.test(c['border' + side + 'Color'])); };
  const frame = /(^| )(set-row|set-group|set-section|set-page|set-body|set-header|bots-settings-host|bots-card|bots-card-body)( |$)/;
  const out = [];
  for (const node of root.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]):not([type=file]):not([type=hidden]), textarea, select')) {
    const r = node.getBoundingClientRect();
    if (!node.getClientRects().length || r.width < 2) continue;
    const boxes = [];
    for (let up = node.parentElement; up && up !== root; up = up.parentElement) {
      if (frame.test(up.className)) break;
      const u = up.getBoundingClientRect();
      if (own(node) && own(up) && Math.abs(u.height - r.height) <= 16) boxes.push(up.className || up.tagName);
    }
    out.push({ name: (node.getAttribute('aria-label') || node.placeholder || node.name || node.className || node.tagName).slice(0, 40), height: Math.round(r.height), bordered: own(node), boxedIn: boxes });
  }
  return out;
})()`;

// What is missing from a page: the recorded controls (same kind, same name, same visibility) that it no longer has. Used for every
// section, and shown below to fail on a page that is blank.
function missingControls(expected, got) {
  const have = new Map(), need = new Map(), missing = [];
  for (const c of got) { const k = c.key + (c.visible ? ' +' : ' -'); have.set(k, (have.get(k) || 0) + 1); }
  for (const c of expected) { const k = c.key + (c.visible ? ' +' : ' -'); need.set(k, (need.get(k) || 0) + 1); }
  for (const [k, n] of need) if ((have.get(k) || 0) < n) missing.push(`${k} (${n} before, ${have.get(k) || 0} now)`);
  return missing;
}

// The fewest visible controls a page may show while recording, when there is no earlier recording to compare with. Every page has some
// except the two that only list things, and the two that need sign-in on; the rest are floors from a full recording (Speech has 29, so 20 cannot be a half-loaded page).
// Your account and Users only say "Sign-in is off" with sign-in off; their controls are checked in the signed-in pass (authControls).
const NO_CONTROLS = new Set(['shortcuts', 'file-checkpoints', 'account', 'users']);
const RECORD_FLOORS = { speech: 20 };

// `quick` (the full ui-smoke run, which has a 30 minute limit on a busy machine): Night at full width and Parchment at 1100 px, so each look
// and each width is still covered, and the signed-in pass in Night only. `--settings-desk-only` runs all four combinations and both looks signed in.
module.exports = async function settingsDesk({ js, win, waitFor, delay, navigate, capture, demoState, overflow, errors, quick = false }) {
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

  // The fewest visible controls a page must show before it counts as loaded: what was recorded from dev for it, or while recording,
  // the floor above (one for every page that has any).
  const floorFor = (id, bag = 'controls') => {
    if (before) return renamed(((before[bag] || {})[id]) || [], bag === 'controls' ? id : '').filter(c => c.visible).length;   // less what was retired on purpose
    return RECORD_FLOORS[id] || (bag === 'authControls' ? 5 : NO_CONTROLS.has(id) ? 0 : 1);
  };
  // A page is settled when its controls are the same three polls in a row (250 ms apart), it shows at least the controls it is meant to
  // have, and nothing on it is still animating in. A page that never gets there THROWS: it is broken or blank, and recording or
  // comparing it would only make a wrong answer look right (the first recording caught Speech half drawn and kept 0 controls).
  const settled = async (id, { bag = 'controls', timeout = 20000 } = {}) => {
    await waitFor(`document.querySelector('.set-page')?.dataset.page === ${JSON.stringify(id)} && document.querySelector('.set-body')?.children.length > 0`, timeout);
    const need = floorFor(id, bag);
    const until = Date.now() + timeout;
    let last = '', same = 0, seen = 0;
    while (Date.now() < until) {
      const got = (await js(COLLECT)).controls;
      seen = got.filter(c => c.visible).length;
      const now = JSON.stringify(got);
      const moving = await js("document.getAnimations().some(a => a.effect?.target?.closest?.('.set-page, .settings-nav'))");
      same = now === last && !moving && seen >= need ? same + 1 : 0;
      if (same >= 3) return;
      last = now; await delay(250);
    }
    throw new Error(`Settings page "${id}" never finished loading: ${seen} visible control(s), expected at least ${need}`);
  };

  const problems = [];
  const errorsFrom = errors.length;  // only what this check causes counts; the full run keeps its own tally
  const expect = (ok, message) => { if (!ok) problems.push(message); };
  const botsLiveBefore = demoState.botsLive;
  const authBefore = demoState.authOn;
  const lookBefore = await js("import('/static/js/appearance.js').then(m => JSON.stringify(m.getAppearance()))");
  demoState.isAdmin = true;
  delete demoState.authOn;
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
  // The signed-in side: Your account and Users with sign-in switched on (they only say "Sign-in is off" otherwise).
  const AUTH_PAGES = ['account', 'users'];
  const visitAuth = async (each) => {
    demoState.authOn = true;
    try {
      await open('account'); await waitFor("document.querySelectorAll('.settings-nav-item').length > 20");
      for (const id of AUTH_PAGES) {
        await js(`document.querySelector('.settings-nav-item[data-section="${id}"]').click()`);
        await settled(id, { bag: 'authControls' });
        await each(id);
      }
      await close();
    } finally { delete demoState.authOn; }
  };

  const restoreLook = async () => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance(${lookBefore}))`); await delay(300); };
  const featuresBefore = demoState.hostFeatures;
  const askBots = () => js("import('/static/js/botsRedesign.js').then(m => { m.forgetBotsRedesign(); return m.botsRedesignReady(); })");
  try {

  // -- recording, once, on dev --------------------------------------------------------------------------------------------
  if (record) {
    await setLook('parchment');
    await open('appearance'); await waitFor("document.querySelectorAll('.settings-nav-item').length > 20");
    const labels = {}, controls = {}, clipped = {}, authControls = {};
    await visitAll(async (id) => {
      labels[id] = await js(`document.querySelector('.settings-nav-item[data-section="${id}"] .settings-nav-label').textContent`);
      const got = await js(COLLECT);
      controls[id] = got.controls; clipped[id] = got.clipped;
    });
    await visitAuth(async (id) => { authControls[id] = (await js(COLLECT)).controls; });
    fs.writeFileSync(record, JSON.stringify({ recordedFrom: 'dev f0e07fd1, admin, 1440x900, Parchment; every page waited for until stable and over its floor; authControls with sign-in on',
      sections: Object.keys(labels), labels, controls, clipped, authControls }, null, 1));
    console.log(`Recorded ${Object.keys(labels).length} sections, ${Object.values(controls).reduce((n, c) => n + c.length, 0)} controls, ${Object.values(authControls).reduce((n, c) => n + c.length, 0)} signed-in controls to ${record}`);
  }

  // -- the Bots rows in the 2.4.0 pages --------------------------------------------------------------------------------------
  // Since the Bots redesign (host feature bots_redesign, on) these rows open the Bots settings page at their tab. The pages this check
  // compares control by control are the ones Kairos shows with the feature off, so the rest of it runs that way. The same goes for
  // two-step sign-in (two_step_signin, on), whose controls moved from Your account to Remote access: two-step-checks.cjs has those.
  await setLook('night'); await unpin();
  if (await js("document.documentElement.classList.contains('bots-v24')")) {
    demoState.botsLive = true;
    for (const [id, tab] of [['bots', 'bots'], ['bot-voice', 'voice'], ['bot-usage', 'usage'], ['bot-housekeeping', 'usage'], ['bot-computers', 'computers']]) {
      await open('appearance'); await waitFor("document.querySelectorAll('.settings-nav-item').length > 20");
      await js(`document.querySelector('.settings-nav-item[data-section="${id}"]').click()`);
      await waitFor(`document.documentElement.dataset.view === 'botsSettings' && document.querySelector('.bv-rest-top [role=tab][aria-selected="true"]')?.dataset.view === ${JSON.stringify(tab)} && !document.querySelector('.bv-rest-col > .bv-quiet') && !!document.querySelector('.bv-rest-col.bv-set > *')`, 15000);
      await delay(400);
      expect(!(await js("!!document.querySelector('.modal-backdrop:not(.hidden) .settings-window')")), `the ${id} row opens the Bots settings page, not covered by the Settings window`);
      await close(); await navigate('home');
    }
    demoState.botsLive = botsLiveBefore;
  }
  demoState.hostFeatures = { ...(demoState.hostFeatures || {}), bots_redesign: false, two_step_signin: false };
  await askBots();

  // -- pictures -----------------------------------------------------------------------------------------------------------
  // The main list (top and bottom) and the sections. The Bots-backed pages are drawn with their fixtures on, as a person would see them.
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
    ['General', ['appearance', 'layout', 'notifications', 'reach-me', 'safety', 'shortcuts']],
    ['Models and voice', ['added-models', 'add-models', 'speech', 'bot-voice', 'images']],
    ['Connections', ['connections', 'remote', 'phone']],
    ['Bots', ['bots', 'bot-keys', 'bot-logins', 'bot-about-you', 'bot-skill-library', 'bot-usage', 'bot-housekeeping', 'bot-templates', 'bot-computers']],
    ['Your data', ['vault']],
    ['Access', ['permissions', 'agent-tools', 'computer-use', 'forge']],
    ['Administration', ['users', 'logs', 'runs', 'sandbox-changes', 'file-checkpoints', 'hooks', 'system']],
  ];
  const PHONE_NAMES = { account: 'Your account', appearance: 'Appearance', layout: 'Layout', notifications: 'Notifications', 'reach-me': 'Reach me', safety: 'Safety',
    shortcuts: 'Shortcuts', 'added-models': 'Models and connections', 'add-models': 'Add Models', speech: 'Speech and voice', 'bot-voice': 'Bot call voice',
    images: 'Image generation', connections: 'Connectors', remote: 'Remote access', phone: 'Phone lines',
    bots: 'Bot preferences', 'bot-keys': 'Keys', 'bot-logins': 'Signed-in sites', 'bot-about-you': 'About you', 'bot-skill-library': 'Skill library',
    'bot-usage': 'Usage and spend', 'bot-housekeeping': 'Housekeeping', 'bot-templates': 'Templates', 'bot-computers': 'Bot computers', vault: 'Vault',
    permissions: 'Permissions', 'agent-tools': 'Agent tools', 'computer-use': 'Computer use', forge: 'Forge', users: 'Users', logs: 'Logs', runs: 'Runs',
    'sandbox-changes': 'Sandbox changes', 'file-checkpoints': 'File checkpoints', hooks: 'Hooks', system: 'Backups and system' };

  // A focus ring is an outline at least 2 px wide, or a shadow that is not the one the control rests with. A resting button shadow is not a ring.
  const RING = `(node) => { node.blur(); const rest = getComputedStyle(node).boxShadow; node.focus(); const cs = getComputedStyle(node);
    return (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2) || (cs.boxShadow !== 'none' && cs.boxShadow !== rest); }`;

  for (const look of Object.keys(LOOKS)) {
    await setLook(look);
    for (const [size, width, height] of WIDTHS) {
      if (quick && (look === 'night') !== (size === 'desktop')) continue;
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

      // 1b. the list's details: the search is 46 px with its magnifier and the pill role's corner (a capsule on the phone,
      //     the brand's soft control corner on desktop, kairos-theme.css --k-r-control); the theme value is whole and the Account row says it is off;
      //     headings and groups are named for a screen reader; the open row is marked; the window is a dialog; keys start inside it.
      const pill = await js(`(() => { const i = document.querySelector('.settings-search'), r = i.getBoundingClientRect(), c = getComputedStyle(i), icon = document.querySelector('.settings-search-icon svg').getBoundingClientRect();
        return { h: Math.round(r.height), radius: parseFloat(c.borderTopLeftRadius), want: Math.min(r.height / 2, parseFloat(getComputedStyle(i).getPropertyValue('--rd-radius-pill'))), iconShown: icon.width > 0, left: parseFloat(c.paddingLeft) }; })()`);
      expect(pill.h >= 46 && Math.abs(pill.radius - pill.want) <= 1 && pill.iconShown && pill.left >= 36, label + ' the search has the pill corner and a magnifier ' + JSON.stringify(pill));
      const values = await js(`(() => { const v = (id) => document.querySelector('.settings-nav-item[data-section="' + id + '"] .settings-nav-value');
        const a = v('appearance'), c = v('account'); return { theme: a?.textContent, themeCut: a ? a.scrollWidth > a.clientWidth + 1 : null, room: a ? [a.scrollWidth, a.clientWidth] : null, account: c?.textContent, accountCut: c ? c.scrollWidth > c.clientWidth + 1 : null }; })()`);
      expect(values.theme === (look === 'night' ? 'Night' : 'Parchment') && !values.themeCut, label + ' the Appearance row names the theme in full ' + JSON.stringify(values));
      expect(values.account === 'Sign-in off' && !values.accountCut, label + ' the Account row says sign-in is off ' + JSON.stringify(values));
      const pushed = await js(WIDER);
      expect(!pushed.length, label + ' a row of the list is wider than the list: ' + pushed.join(', '));
      const aria = await js(`(() => ({
        headings: [...document.querySelectorAll('.settings-nav-group')].map(g => g.getAttribute('role') + g.getAttribute('aria-level') + (g.dataset.group === 'you' ? g.getAttribute('aria-hidden') : '')),
        groups: [...document.querySelectorAll('.settings-nav-block')].map(b => b.dataset.group === 'you' ? b.hasAttribute('role') : b.getAttribute('role') + ':' + (document.getElementById(b.getAttribute('aria-labelledby'))?.textContent === [...document.querySelectorAll('.settings-nav-group')].find(g => g.dataset.group === b.dataset.group).textContent)),
        current: [...document.querySelectorAll('.settings-nav-item[aria-current]')].map(n => n.dataset.section),
        fold: document.querySelector('.settings-nav-fold')?.getAttribute('aria-controls') === document.querySelector('.settings-nav-block[data-group="administration"]')?.id,
        dialog: (w => w.getAttribute('role') + w.getAttribute('aria-modal') + w.getAttribute('aria-label'))(document.querySelector('.settings-window')),
        inside: !!document.activeElement.closest('.settings-window') }))()`);
      expect(aria.headings.every((h, i) => h === (i === 0 ? 'heading2true' : 'heading2')), label + ' every group label is a level-2 heading ' + JSON.stringify(aria.headings));
      expect(aria.groups.every((g, i) => i === 0 ? g === false : g === 'group:true'), label + ' every labelled card is a group named by its heading ' + JSON.stringify(aria.groups));
      expect(aria.current.length === 1 && aria.current[0] === 'appearance', label + ' only the open row is marked current ' + JSON.stringify(aria.current));
      expect(aria.fold && aria.dialog === 'dialogtrueSettings' && aria.inside, label + ' the fold names its card, the window is a dialog, keys start inside it ' + JSON.stringify(aria));
      // Searching "keys" leaves one row in the Bots card: its first visible row draws no separator against the card's top edge.
      await search('keys');
      const topEdge = await js(`[...document.querySelectorAll('.settings-nav-block')].filter(b => !b.hidden).map(b => { const first = [...b.querySelectorAll('.settings-nav-item')].find(n => !n.hidden); return first ? getComputedStyle(first).backgroundImage : 'none'; })`);
      expect(topEdge.length > 0 && topEdge.every(v => v === 'none'), label + ' the first visible row of a card has no separator line ' + JSON.stringify(topEdge));
      await search('');

      // 2. every section opens, from its row, with the page header naming it; nothing is cut off at the side; the controls are all still there
      const seen = {}, fields = {};
      await visitAll(async (id) => {
        const title = await js("document.querySelector('#settings-content .set-title')?.textContent");
        expect(title === names[id], `${label} ${id} page header says "${title}", the row says "${names[id]}"`);
        const got = await js(COLLECT);
        seen[id] = got;
        fields[id] = await js(FIELDS);
        expect(got.scrollWidth <= got.clientWidth + 2, `${label} ${id} the page scrolls sideways ${got.scrollWidth} > ${got.clientWidth}`);
        const oldClipped = new Set([id, ...Object.keys(MOVED).filter(from => MOVED[from] === id)].flatMap(from => (before.clipped || {})[from] || []));
        const newClip = got.clipped.filter(k => !oldClipped.has(k));
        expect(!newClip.length, `${label} ${id} controls cut off at the side: ${newClip.join(' | ')}`);
        // The page says its name once: the module's own heading under the page title is hidden (Usage and spend).
        if (id === 'bot-usage') expect(await js("[...document.querySelectorAll('#settings-content h1, #settings-content h2')].filter(h => h.getClientRects().length && h.textContent.trim() === 'Usage and spend').length") === 1, `${label} bot-usage says "Usage and spend" once`);
      });
      expect(Object.keys(seen).length === PHONE_ORDER.flatMap(g => g[1]).length, label + ' every section was visited');

      // 3. nothing that was a setting is gone: same kind, same name, and still shown where it was shown
      const missing = [];
      for (const id of before.sections) {
        const where = MOVED[id] || id;
        if (!seen[where]) { missing.push(`section ${id}`); continue; }
        for (const m of missingControls(renamed(before.controls[id], id), seen[where].controls)) missing.push(`${id}: ${m}`);
      }
      assert.deepEqual(missing, [], label + ' every control that was there is still there');
      // Every page that has controls has them now: a page that came up blank has none.
      expect(before.sections.every(id => NO_CONTROLS.has(id) || seen[MOVED[id] || id].controls.some(c => c.visible)), label + ' no page is blank: ' + before.sections.filter(id => !NO_CONTROLS.has(id) && !seen[MOVED[id] || id].controls.some(c => c.visible)));

      // 3b. fields: no field is boxed inside another box, and Settings' own fields share one height
      const boxed = Object.entries(fields).flatMap(([id, list]) => list.filter(f => f.boxedIn.length).map(f => `${id}: ${f.name} in ${f.boxedIn.join(', ')}`));
      expect(!boxed.length, label + ' a field is drawn inside another box: ' + boxed.join(' | '));
      const short = Object.entries(fields).filter(([id]) => !(id === 'bots' || id.startsWith('bot-') || id === 'connections')).flatMap(([id, list]) => list.filter(f => f.bordered && !/search|logs-/.test(f.name) && f.height < 40).map(f => `${id}:${f.name}:${f.height}`));
      expect(!short.length, label + ' Settings fields are at least 40 px tall: ' + short);

      // 3c. the Bots pages keep their own fields: one pill and one ring on the Integrations search, a pill catalog search, the cap level with its button
      demoState.botsLive = true;
      await js(`document.querySelector('.settings-nav-item[data-section="connections"]').click()`);
      await settled('connections');
      await waitFor("document.querySelector('.bots-conn-search')", 15000);
      const conn = await js(`(() => { const input = document.querySelector('.bots-conn-search'), box = input.closest('.bots-conn-searchbox'), c = getComputedStyle(input), b = getComputedStyle(box);
        input.focus(); const rings = []; for (let n = input; n && n !== document.body; n = n.parentElement) { const s = getComputedStyle(n); if (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 1) rings.push(n.className); }
        input.blur();
        return { border: c.borderTopWidth, bg: c.backgroundColor, radius: parseFloat(b.borderTopLeftRadius), boxH: box.getBoundingClientRect().height, inputH: input.getBoundingClientRect().height, rings }; })()`);
      expect(conn.border === '0px' && /rgba\(0, 0, 0, 0\)|transparent/.test(conn.bg) && conn.radius === 12 && conn.rings.length === 1,
        label + ' the Integrations search is one field (the 12 px corner) with one ring ' + JSON.stringify(conn));
      const catalog = await js(`(() => { const d = document.querySelector('.mcp-catalog'); if (d) d.open = true; const i = document.querySelector('.mcp-catalog-search'); if (!i) return null;
        const c = getComputedStyle(i), r = i.getBoundingClientRect(); return { radius: parseFloat(c.borderTopLeftRadius), h: r.height }; })()`);
      expect(catalog === null, label + ' the old Catalog card is gone: the app list is the directory ' + JSON.stringify(catalog));
      await js(`document.querySelector('.settings-nav-item[data-section="bot-usage"]').click()`);
      await settled('bot-usage'); await delay(300);
      const cap = await js(`(() => { const i = document.querySelector('input[aria-label="Monthly cap in USD"]'); const save = [...document.querySelectorAll('#settings-content .btn, #settings-content button')].find(b => b.textContent.trim() === 'Save cap');
        if (!i || !save) return null; const a = i.getBoundingClientRect(), b = save.getBoundingClientRect(); return { input: Math.round(a.height), button: Math.round(b.height), level: Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) }; })()`);
      expect(cap && cap.input >= 44 && Math.abs(cap.input - cap.button) <= 3 && cap.level <= 3, label + ' the spend cap field is as tall as its button and level with it ' + JSON.stringify(cap));
      demoState.botsLive = botsLiveBefore;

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
      const focused = await js(`(() => { const n = document.activeElement; const ring = ${RING}; return { row: n.classList.contains('settings-nav-item'), ring: ring(n) }; })()`);
      expect(focused.row && focused.ring, label + ' Tab reaches a row and it shows a focus ring ' + JSON.stringify(focused));
      await js("document.querySelector('.settings-nav-item[data-section=notifications]').focus()");
      await press('Enter', 'Enter', 13, '\r');
      await waitFor("document.querySelector('.set-page')?.dataset.page === 'notifications'");
      await js("document.querySelector('.settings-nav-item[data-section=computer-use]').click()");
      await settled('computer-use');
      await press('Tab', 'Tab', 9);  // a key press first, so the next focus counts as keyboard focus and :focus-visible applies
      const control = await js(`(() => { const ring = ${RING}, rings = {};
        for (const [name, node] of [['switch', document.querySelector('#settings-content .set-switch:not(:disabled)')], ['button', document.querySelector('#settings-content .btn:not(:disabled)')], ['field', document.querySelector('#settings-content :is(input:not([type=checkbox]):not([type=hidden]), select, textarea):not(:disabled)')]]) {
          rings[name] = node ? ring(node) : 'none on this page';
        }
        return rings; })()`);
      expect(Object.values(control).every(v => v === true || v === 'none on this page') && control.switch === true, label + ' controls on a page show a focus ring ' + JSON.stringify(control));

      // 5b. the theme value follows a change made while Settings is open; Escape closes and hands the keys back to what opened it
      const other = look === 'night' ? 'parchment' : 'night';
      await setLook(other);
      expect(await js("document.querySelector('.settings-nav-item[data-section=appearance] .settings-nav-value').textContent") === (other === 'night' ? 'Night' : 'Parchment'), label + ' the Appearance row follows a change of look made beside it');
      await setLook(look);
      expect(await js("document.querySelector('.settings-nav-item[data-section=appearance] .settings-nav-value').textContent") === (look === 'night' ? 'Night' : 'Parchment'), label + ' and follows it back');
      await close();
      await js("(() => { const b = document.createElement('button'); b.id = 'desk-opener'; b.textContent = 'opener'; document.body.append(b); b.focus(); })()");
      await open('appearance'); await waitFor("document.querySelectorAll('.settings-nav-item').length > 20");
      expect(await js("!!document.activeElement.closest('.settings-window')"), label + ' opening Settings from the keyboard moves the keys into the window');
      await press('Escape', 'Escape', 27);
      expect(await js("document.querySelector('.modal-backdrop:has(.settings-window)').classList.contains('hidden')"), label + ' Escape closes Settings');
      expect(await js("!document.querySelector('.settings-window').hasAttribute('role') && !document.querySelector('.settings-window').hasAttribute('aria-modal')"), label + ' a closed Settings window is not a dialog (the Bots notice lane waits on any open dialog)');
      expect(await js("document.activeElement?.id") === 'desk-opener', label + ' the keys go back to what opened Settings');
      await js("document.getElementById('desk-opener').remove()");

      // 6. the window still fits on screen
      await open('appearance'); await waitFor("document.querySelectorAll('.settings-nav-item').length > 20");
      const fit = await js(`(() => { const w = document.querySelector('.settings-window').getBoundingClientRect(); return w.left >= 0 && w.top >= 0 && w.right <= innerWidth + 1 && w.bottom <= innerHeight + 1; })()`);
      expect(fit, label + ' the window fits the screen');
      await close();
      await unpin();
      await shotSet(`${look}-${size}`);
    }
  }

  // -- the signed-in side: Your account and Users, with sign-in on, in both looks ---------------------------------------------------
  for (const look of Object.keys(LOOKS)) {
    if (quick && look !== 'night') continue;
    await setLook(look);
    win.setContentSize(1440, 900); await delay(350); await unpin();
    const label = `${look} signed in`;
    const gotAuth = {};
    demoState.authOn = true;
    try {
      await open('account'); await waitFor("document.querySelectorAll('.settings-nav-item').length > 20");
      expect(await js("document.querySelector('.settings-nav-item[data-section=account] .settings-nav-value')?.textContent") === 'Alex', label + ' the Account row names who is signed in');
      await close();
    } finally { delete demoState.authOn; }
    await visitAuth(async (id) => {
      gotAuth[id] = await js(COLLECT);
      const title = await js("document.querySelector('#settings-content .set-title')?.textContent");
      expect(title === PHONE_NAMES[id], `${label} ${id} page header says "${title}"`);
      expect(gotAuth[id].scrollWidth <= gotAuth[id].clientWidth + 2, `${label} ${id} the page scrolls sideways`);
      const inside = await js(FIELDS);
      expect(!inside.some(f => f.boxedIn.length), `${label} ${id} a field is drawn inside another box: ` + JSON.stringify(inside.filter(f => f.boxedIn.length)));
    });
    // The demo's account has two-factor off, so there is nothing to disable (with it on: settings-panels-checks.cjs).
    expect(gotAuth.account.controls.some(c => c.key === 'button Enable' && c.visible), label + ' account offers Enable while two-factor is off');
    expect(!gotAuth.account.controls.some(c => c.key === 'button Disable' && c.visible), label + ' account shows no Disable while two-factor is off');
    for (const id of AUTH_PAGES) {
      const missed = missingControls(renamed(before.authControls[id], 'auth:' + id), gotAuth[id].controls);
      assert.deepEqual(missed, [], `${label} ${id} every control that was there is still there`);
      expect(gotAuth[id].controls.some(c => c.visible), `${label} ${id} is not blank`);
    }
  }

  // -- the smallest window: the list keeps every row's chevron inside it ---------------------------------------------------------------
  for (const look of Object.keys(LOOKS)) {
    await setLook(look); win.setContentSize(1440, 900); await delay(350); await unpin();
    await open('appearance'); await waitFor("document.querySelectorAll('.settings-nav-item').length > 20"); await settled('appearance');
    const kept = await js("(() => { const w = document.querySelector('.settings-window'), was = w.getAttribute('style') || ''; w.style.width = '600px'; w.style.height = '450px'; return was; })()"); await delay(400);
    const small = await js(WIDER);
    expect(!small.length, `${look} in the smallest window a row of the list is wider than the list: ${small.join(', ')}`);
    const letters = await js("[...document.querySelectorAll('.settings-nav-value')].filter(n => n.getClientRects().length && n.scrollWidth > n.clientWidth + 1).map(n => n.textContent)");
    expect(!letters.length, `${look} in the smallest window a value is cut down to letters: ${letters.join(', ')}`);
    await capture(`settings-desk-smallest-${look}`);
    await js(`document.querySelector('.settings-window').setAttribute('style', ${JSON.stringify(kept)})`); await close();
  }

  // -- a blank page FAILS ---------------------------------------------------------------------------------------------------------------
  // The comparison and the waiting both have to turn red on a page that came up empty, or this whole check proves nothing.
  {
    const speech = before.controls.speech;
    assert.ok(speech.filter(c => c.visible).length >= 20, 'the recording holds the Speech page whole (it was recorded half drawn once)');
    assert.ok(before.authControls.account.some(c => c.visible) && before.authControls.users.some(c => c.visible), 'the recording holds Your account and Users with sign-in on');
    assert.ok(missingControls(speech, []).length === new Set(speech.map(c => c.key + (c.visible ? ' +' : ' -'))).size, 'an emptied Speech page is reported as missing every control');
    assert.ok(missingControls(speech, speech.slice(1)).length === 1, 'one lost control is reported');
    await setLook('parchment'); win.setContentSize(1440, 900); await delay(350); await unpin();
    await open('speech'); await waitFor("document.querySelectorAll('.settings-nav-item').length > 20");
    await settled('speech');
    await js("document.querySelector('#settings-content .set-body').replaceChildren(Object.assign(document.createElement('section'), { className: 'speech-panel' }))");
    let blank = null;
    try { await settled('speech', { timeout: 3000 }); } catch (error) { blank = error; }
    assert.ok(blank && /never finished loading/.test(blank.message), 'a Speech page that is drawn empty makes the wait throw, not pass: ' + (blank?.message || 'it passed'));
    await close();
  }

  assert.deepEqual(errors.slice(errorsFrom), [], 'Settings desk renderer errors');
  assert.deepEqual(problems, [], 'Settings desk problems:\n' + problems.join('\n'));
  win.setContentSize(1440, 900); await delay(350);
  } finally {
    // Leave the app as it was found: the default look, sign-in off, the Bots fixtures as they were (later checks and pictures run in the user's look).
    if (authBefore === undefined) delete demoState.authOn; else demoState.authOn = authBefore;
    if (featuresBefore === undefined) delete demoState.hostFeatures; else demoState.hostFeatures = featuresBefore;
    try { await close(); await askBots(); await restoreLook(); } catch { /* the page is already gone */ }
  }
};

module.exports.FIXTURE = FIXTURE;
