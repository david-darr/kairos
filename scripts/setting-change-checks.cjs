// A setting changed by asking in a chat (static/js/settingChangeCard.js, deviceSettings.js; host feature settings_from_chat):
// what each card offers, what its buttons ask for, and every setting kept on the device changed and put back through this
// window's own modules, with the values the server's catalogue offers. The server is pretended here.
// ui-smoke --setting-change-only, and the full run.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

// The catalogue's own list, so a choice the window would not keep fails here.
function deviceEntries() {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-setting-change-'));
  const python = [path.join(ROOT, '.venv', 'Scripts', 'python.exe'), path.join(ROOT, '.venv', 'bin', 'python')].find(p => fs.existsSync(p));
  try {
    return JSON.parse(execFileSync(python, ['-B', '-X', 'utf8', '-c',
      'import json; from services import settings_catalog as c; print(json.dumps([{"id": e.id, "type": e.type, "choices": e.choices} for e in c.catalog().values() if e.kind == c.DEVICE and e.gone_with != "bots_redesign"]))'],
    { cwd: ROOT, encoding: 'utf8', env: { ...process.env, JARVIS_DATA_DIR: data, JARVIS_VAULT_DIR: path.join(data, 'vault') } }).trim().split('\n').at(-1));
  } finally { fs.rmSync(data, { recursive: true, force: true }); }
}

module.exports = async ({ js, win, waitFor, delay, capture }) => {
  const entries = deviceEntries();
  assert.ok(entries.length > 40);
  const tried = await js(`(async () => {
    const { DEVICE_SETTINGS, changeDeviceSetting, undoDeviceSetting } = await import('/static/js/deviceSettings.js');
    const lists = { 'layout.hiddenTabs': ['library'], 'layout.pinned': ['calendar', 'notes'], 'layout.hiddenHome': ['mail'] };
    const wrong = []; let count = 0;
    for (const e of ${JSON.stringify(entries)}) {
      const now = () => JSON.stringify(DEVICE_SETTINGS[e.id].get());
      const start = DEVICE_SETTINGS[e.id].get();
      const values = e.type === 'bool' ? [!start] : e.type === 'choice' ? e.choices : e.type === 'int' ? [0, 37, 100] : e.type === 'list' ? [lists[e.id]] : ['#a7aca5'];
      for (const value of values) {
        count++;
        try {
          const before = changeDeviceSetting(e.id, value);
          if (now() !== JSON.stringify(value)) wrong.push(e.id + ' did not take ' + value);
          undoDeviceSetting(e.id, value, before);
          if (now() !== JSON.stringify(before)) wrong.push(e.id + ' did not go back from ' + value);
        } catch (error) { wrong.push(e.id + ' ' + value + ': ' + error.message); }
      }
    }
    const refused = [];
    for (const [id, value] of [['look.mode', 'loud'], ['bots.width', 'huge'], ['look.color', 'red'], ['constructor', 1]]) {
      const start = Object.hasOwn(DEVICE_SETTINGS, id) ? JSON.stringify(DEVICE_SETTINGS[id].get()) : '';
      try { changeDeviceSetting(id, value); refused.push(id + ' was taken'); } catch { /* as it should */ }
      if (start && JSON.stringify(DEVICE_SETTINGS[id].get()) !== start) refused.push(id + ' was left changed');
    }
    return { wrong, refused, count };
  })()`);
  assert.deepEqual(tried.wrong, []); assert.deepEqual(tried.refused, []);
  assert.ok(tried.count > 100, 'every choice was tried: ' + tried.count);

  await js(`(async () => {
    const S = window.__set = { posts: [], rows: {
      done: { id: 'done', setting: 'chat_reply_style', label: 'Reply length', page: 'added-models', kind: 'everyday', here: false, state: 'applied', before: 'Direct', after: 'Detailed', note: '', problem: '', bot: '', device: '' },
      here: { id: 'here', setting: 'computer_use', label: 'Computer use', page: 'computer-use', kind: 'safety', here: true, state: 'waiting', before: 'Off', after: 'On', note: '', problem: '', bot: '', device: '' },
      look: { id: 'look', setting: 'look.chatStyle', label: 'Chat style', page: 'appearance', kind: 'device', here: false, state: 'waiting', before: '', after: 'Terminal', value: 'terminal', note: '', problem: '', bot: '', device: '' },
      other: { id: 'other', setting: 'look.motion', label: 'Background motion', page: 'appearance', kind: 'device', here: false, state: 'waiting', before: '', after: 'Off', value: false, note: '', problem: '', bot: '', device: '', taken: true },
      models: { id: 'models', setting: 'bot_model_list', label: 'Models the bot may use', title: 'Models Pia may use', did: 'Added Opus 5.6 (Claude · Work)', page: 'bots', kind: 'safety', here: false, state: 'applied', before: 'Sonnet 5.6 (Claude · Work)', after: 'Sonnet 5.6 (Claude · Work), Opus 5.6 (Claude · Work)', note: '', problem: '', bot: 'Pia', device: '' },
      page: { id: 'page', setting: 'account', label: 'Sign-in, password and two-factor', page: 'account', kind: 'page', here: false, state: 'page', before: '', after: 'none', note: 'Passwords and sign-ins are changed on the page only.', problem: '', bot: '', device: '' } } };
    const real = window.__realFetch = window.fetch, json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    window.fetch = async (input, init) => {
      const url = new URL(String(input?.url || input), location.origin);
      if (!url.pathname.startsWith('/api/chat-settings/')) return real(input, init);
      const parts = url.pathname.split('/').slice(3), here = parts[0] === 'here' && parts.length === 3, [id, what] = here ? parts.slice(1) : parts, row = S.rows[id];
      if (!what) return json(row);
      const body = init.body ? JSON.parse(init.body) : null; S.posts.push([here, id, what, body, init.headers['X-Kairos-Switch']]);
      if (what === 'claim') { if (row.taken) { Object.assign(row, { state: 'applied', before: 'On', device: 'another-window' }); return json({ detail: 'Already changed.' }, 409); } Object.assign(row, { state: 'changing', device: body.device }); }
      if (what === 'device') Object.assign(row, { state: body.state }, body.state === 'applied' ? { before: String(body.before)[0].toUpperCase() + String(body.before).slice(1), old_value: body.before } : {});
      if (what === 'apply') row.state = 'applied'; if (what === 'undo') row.state = 'undone'; if (what === 'cancel') row.state = 'cancelled';
      return json(row);
    };
    const { renderSettingChangeCard } = await import('/static/js/settingChangeCard.js');
    const host = document.createElement('div'); host.id = 'set-host';
    host.style.cssText = 'position:fixed;inset:0;z-index:99999;overflow:auto;padding:20px;background:var(--bg);display:grid;gap:12px;align-content:start;justify-items:start';
    document.body.append(host);
    for (const id of Object.keys(S.rows)) host.append(renderSettingChangeCard({ type: 'setting_change', id: 'm-' + id, setting_change: { change_id: id } }));
    document.addEventListener('jarvis:navigate', window.__went = event => { event.stopImmediatePropagation(); S.went = event.detail; }, true);
  })()`);
  const card = id => `document.querySelector('#set-host [data-change-id="${id}"]')`;
  const words = id => js(`${card(id)}.textContent.replace(/\\s+/g, ' ')`);
  const offers = id => js(`[...${card(id)}.querySelectorAll('button')].filter(b => b.offsetParent).map(b => b.textContent)`);
  const press = (id, what) => js(`${card(id)}.querySelector('[data-setting-change="${what}"]').click()`);
  const posts = () => js('__set.posts');
  await waitFor(`${card('look')}.dataset.state === 'applied' && ${card('other')}.dataset.state === 'applied' && ${card('page')}.dataset.state === 'page'`);
  for (const [label, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]]) {
    win.setContentSize(width, height); await delay(150);
    assert.ok(await js("[...document.querySelectorAll('#set-host, #set-host .setting-change-card')].every(n => n.scrollWidth <= n.clientWidth + 1)"), label + ' fits');
    await capture(label + '-setting-change');
    // The models card on its own picture, with its Undo in it.
    const seen = await js(`(() => { const node = ${card('models')}; node.scrollIntoView({ block: 'center' }); const b = node.querySelector('[data-setting-change="undo"]').getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; })()`);
    assert.ok(seen, label + ': Undo is in the picture'); await capture(label + '-setting-change-models');
  }
  win.setContentSize(1440, 900);
  // The same cards in Parchment, for the eye.
  const setMode = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: '${mode}' }))`); await delay(300); };
  const startMode = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  await js("document.getElementById('set-host').scrollTop = 0");
  await setMode('default'); await capture('parchment-setting-change'); await setMode(startMode);

  assert.match(await words('done'), /Reply length.*Direct to Detailed.*Changed/); assert.deepEqual(await offers('done'), ['Undo']);
  await press('done', 'undo'); await waitFor(`${card('done')}.dataset.state === 'undone'`);
  assert.deepEqual((await posts()).at(-1).slice(0, 3), [false, 'done', 'undo']); assert.deepEqual(await offers('done'), []);

  assert.match(await words('here'), /Computer use.*Off to On.*Waiting for you.*only on the computer Kairos runs on/); assert.deepEqual(await offers('here'), ['Apply', 'Cancel']);
  await js(`${card('here')}.querySelector('[data-setting-change="apply"]').focus()`);
  await press('here', 'apply'); await waitFor(`${card('here')}.dataset.state === 'applied'`);
  assert.deepEqual((await posts()).at(-1), [true, 'here', 'apply', null, '1'], 'the desktop-only address, with the page guard');
  await waitFor(`document.activeElement === ${card('here')}.querySelector('[data-setting-change="undo"]')`);
  await press('here', 'undo'); await waitFor(`${card('here')}.dataset.state === 'undone'`);
  assert.deepEqual((await posts()).at(-1).slice(0, 3), [true, 'here', 'undo']);

  assert.equal(await js("document.documentElement.dataset.chatStyle || document.body.dataset.chatStyle"), 'terminal', 'this window really changed');
  assert.match(await words('look'), /Chat style.*Standard to Terminal.*Changed/); assert.deepEqual(await offers('look'), ['Undo']);
  await press('look', 'undo'); await waitFor(`${card('look')}.dataset.state === 'undone'`);
  assert.equal(await js("import('/static/js/appearance.js').then(m => m.getAppearance().chatStyle)"), 'standard');
  assert.deepEqual(await offers('other'), [], 'another window made that change, so this one does not offer to undo it');

  assert.match(await words('models'), /Models Pia may use\s*Added Opus 5\.6 \(Claude · Work\)\s*Changed/); assert.deepEqual(await offers('models'), ['Undo']);
  assert.match(await words('page'), /changed on the page only/); assert.deepEqual(await offers('page'), ['Open settings']);
  await press('page', 'open');
  assert.deepEqual(await js('__set.went'), { tab: 'settings', section: 'account' });
  await js("document.removeEventListener('jarvis:navigate', window.__went, true); window.fetch = window.__realFetch; document.getElementById('set-host').remove(); true");
  await hiddenButtons({ js, waitFor, capture, setMode, startMode });
};

// A button a card or a dialog hides is off the screen: the two cards that change bots, where a chat draws them, and
// "Share to store", which stands beside #app (scripts/test_hidden_buttons.cjs is the same rule without a window).
async function hiddenButtons({ js, waitFor, capture, setMode, startMode }) {
  await js(`(async () => {
    const S = window.__hid = { state: 'preview', pulls: 0 }, real = window.__realFetch = window.fetch;
    const json = body => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    window.fetch = async (input, init) => {
      const at = new URL(String(input?.url || input), location.origin).pathname;
      if (at.startsWith('/api/bot-manage/')) { if (at.endsWith('/apply')) S.state = 'applied';
        return json({ state: S.state, costs: '“My key” is an API key: it costs money each time.', items: [{ name: 'Pia', action: 'model', changes: [{ field: 'model', before: 'My sign-in', after: 'My key' }] }] }); }
      if (at.startsWith('/api/connector-grants/')) return json({ state: 'preview', items: [{ kind: 'bot', name: 'Pia', added: ['Calendar'], level: 'read' }] });
      if (at === '/api/store/publish/export') return json({ slug: 'demo_tab', name: 'Demo', description: 'Sample', version: '1.0.0' });
      if (at === '/api/store/publish/prepare') return json({ files: { 'manifest.json': '{}' }, preview_hash: 'x' });
      if (at === '/api/store/publish') { S.pulls++; return json({ url: 'https://example.com/pull/42', number: 42 }); }
      return real(input, init);
    };
    const { renderBotChangesCard } = await import('/static/js/botChangesCard.js'), { renderConnectorGrantCard } = await import('/static/js/connectorGrantCard.js');
    const host = document.createElement('div'); host.id = 'hid-host';
    host.style.cssText = 'position:fixed;inset:0;z-index:99999;overflow:auto;padding:20px;background:var(--bg)';
    host.append(renderBotChangesCard({ type: 'bot_changes', id: 'h1', bot_changes: { batch_id: 'b', count: 1 } }), renderConnectorGrantCard({ type: 'connector_grant', id: 'h2', connector_grant: { batch_id: 'g', count: 1 } }));
    document.getElementById('app').append(host);
  })()`);
  const seen = where => js(`[...document.querySelectorAll('${where} button')].filter(b => b.getClientRects().length).map(b => b.textContent)`);
  await waitFor("document.querySelectorAll('#hid-host [data-state=preview]').length === 2");
  assert.deepEqual(await seen('#hid-host .bot-changes-card'), ['Apply', 'Cancel']); assert.deepEqual(await seen('#hid-host .connector-grant-card'), ['Allow', 'Cancel']);
  await setMode('night'); await capture('night-bot-changes'); await setMode('default'); await capture('parchment-bot-changes');
  await js("document.querySelector('#hid-host [data-bot-changes=apply]').click()"); await waitFor("document.querySelector('#hid-host .bot-changes-card').dataset.state === 'applied'");
  assert.deepEqual(await seen('#hid-host .bot-changes-card'), ['Undo']);
  await js("document.getElementById('hid-host').remove(); import('/static/js/storePublish.js').then(m => m.publishDialog('tab', 'demo_tab', document.body))");
  const press = text => js(`[...document.querySelectorAll('.store-publish-panel button')].find(b => b.textContent === '${text}').click()`);
  await press('Preview'); await waitFor("document.querySelectorAll('.store-publish-preview pre').length === 1");
  await js("document.querySelector('[data-public-confirm]').click()"); await press('Open pull request'); await waitFor("!!document.querySelector('.store-pr-link')");
  assert.deepEqual(await seen('.store-publish-panel .modal-footer'), ['Done'], 'an open pull request cannot be opened again');
  await capture('parchment-store-published'); await setMode('night'); await capture('night-store-published');
  assert.equal(await js('__hid.pulls'), 1); await press('Done'); await setMode(startMode);
  await js('window.fetch = window.__realFetch; true');
}
