// Deleting, restoring and purging characters and styles in the desktop shell (electron/content-trash.js): only the app
// window's own top frame may ask, the prompt's words come from the backend's description of the code (never the page),
// cancelling sends nothing, and the act goes out with the per-launch secret. Run: node scripts/test_content_trash_shell.cjs
const assert = require('node:assert/strict');
const shell = require('../electron/content-trash.js');

(async () => {
  const nonce = 'n'.repeat(32);
  assert.ok(shell.valid({ nonce }));
  for (const bad of [null, {}, { nonce: 'short' }, { nonce: 'x'.repeat(81) }, { nonce: 'a b'.repeat(10) }])
    assert.equal(shell.valid(bad), false, JSON.stringify(bad));

  // The prompt names the item the backend described, and says it can be restored for 30 days.
  const del = shell.promptFor({ action: 'delete', kind: 'style_pack', name: 'Night sky' });
  assert.equal(del.message, 'Delete the style "Night sky"?');
  assert.match(del.detail, /restore it there for 30 days/);
  assert.deepEqual([del.buttons, del.defaultId, del.cancelId], [['Cancel', 'Delete'], 0, 0]);
  assert.equal(shell.promptFor({ action: 'delete', kind: 'character', name: 'Pip' }).message, 'Delete the character "Pip"?');
  const sw = shell.promptFor({ action: 'switch', kind: 'style_pack', name: 'Old', to_name: 'New' });
  assert.match(sw.message, /Switch everything that uses the style "Old" to "New", then delete "Old"\?/);
  assert.match(shell.promptFor({ action: 'purge' }).detail, /30 days or more/);
  // Library > Makes (Makes unit D): a make and a design are named as such, and point back to Library > Makes.
  const make = shell.promptFor({ action: 'delete', kind: 'make', name: 'Tip calculator' });
  assert.equal(make.message, 'Delete the make "Tip calculator"?');
  assert.match(make.detail, /Recently deleted in Library > Makes\. You can restore it there for 30 days/);
  assert.deepEqual([make.buttons, make.defaultId, make.cancelId], [['Cancel', 'Delete'], 0, 0]);
  assert.equal(shell.promptFor({ action: 'delete', kind: 'design', name: 'Habit app' }).message, 'Delete the design "Habit app"?');
  // Delete forever (2026-12-02): its own words, saying it cannot be undone, with Cancel the default.
  const forever = shell.promptFor({ action: 'forever', kind: 'make', name: 'Tip calculator' });
  assert.equal(forever.message, 'Delete the make "Tip calculator" forever?');
  assert.match(forever.detail, /removed now\. This cannot be undone\./);
  assert.deepEqual([forever.buttons, forever.defaultId, forever.cancelId, forever.title], [['Cancel', 'Delete forever'], 0, 0, 'Delete make forever']);
  const foreverDesign = shell.promptFor({ action: 'forever', kind: 'design', name: 'Habit app' });
  assert.equal(foreverDesign.message, 'Delete the design "Habit app" forever?');
  assert.match(foreverDesign.detail, /This cannot be undone\./);

  // A Studio channel (studio_channel_delete): Kairos forgets it, the channel on its platform stays, and both prompts say so.
  const channel = shell.promptFor({ action: 'delete', kind: 'channel', name: '@cooks on Youtube' });
  assert.equal(channel.message, 'Delete the channel "@cooks on Youtube"?');
  assert.match(channel.detail, /stays on its platform.*restore it there for 30 days/);
  assert.equal(channel.defaultId, 0);
  assert.match(shell.promptFor({ action: 'forever', kind: 'channel', name: '@cooks' }).detail, /channel itself and your video files stay\. This cannot be undone/);
  // Studio's Delete forever for a character or a style (studio_delete_forever): names it, says it cannot be undone.
  for (const [kind, word] of [['character', 'character'], ['style_pack', 'style']]) {
    const gone = shell.promptFor({ action: 'forever', kind, name: 'Pip' });
    assert.equal(gone.message, `Delete the ${word} "Pip" forever?`);
    assert.match(gone.detail, /This cannot be undone\./);
    assert.deepEqual([gone.buttons, gone.defaultId, gone.cancelId], [['Cancel', 'Delete forever'], 0, 0]);
  }

  // A chat in Recently deleted (2026-12-06): Delete forever names the chat and says it cannot be undone.
  const chat = shell.promptFor({ action: 'forever', kind: 'chat', name: 'Plan the launch' });
  assert.equal(chat.message, 'Delete the chat "Plan the launch" forever?');
  assert.match(chat.detail, /cannot be undone\./);
  assert.doesNotMatch(chat.detail, /other chat/);
  const family = shell.promptFor({ action: 'forever', kind: 'chat', name: 'Plan the launch', count: 3 });
  assert.match(family.detail, /and 2 other chats that were deleted along with it/);
  assert.match(shell.promptFor({ action: 'forever', kind: 'chat', name: 'x', count: 2 }).detail, /and 1 other chat that was deleted/);
  assert.deepEqual([chat.buttons, chat.defaultId, chat.cancelId, chat.title], [['Cancel', 'Delete forever'], 0, 0, 'Delete chat forever']);

  const calls = [];
  const described = { action: 'delete', kind: 'character', id: 'abcdefabcdef', name: 'Pip from the backend', to_name: null };
  const fetch = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/describe')) return { ok: true, json: async () => described };
    return { ok: true, json: async () => ({ kind: 'character', id: 'abcdefabcdef', name: 'Pip from the backend', days_left: 30 }) };
  };
  const dialog = answer => ({ prompts: [], async showMessageBox(_parent, options) { this.prompts.push(options); return { response: answer }; } });

  // Cancelled at the shell's own prompt: only the description was read, nothing acted.
  let d = dialog(0);
  let out = await shell.createAct({ dialog: d, fetch, backendUrl: 'http://127.0.0.1:1', secret: 's3cret' })({ nonce, name: 'Page text' });
  assert.deepEqual([out.ok, out.cancelled, calls.length, d.prompts.length], [false, true, 1, 1]);
  assert.equal(d.prompts[0].message, 'Delete the character "Pip from the backend"?', 'the backend\'s name, never the page\'s');
  assert.equal(calls[0].url, 'http://127.0.0.1:1/api/content-trash/internal/describe');
  // Confirmed: acted with the secret, sending only the code.
  calls.length = 0;
  d = dialog(1);
  out = await shell.createAct({ dialog: d, fetch, backendUrl: 'http://127.0.0.1:1', secret: 's3cret' })({ nonce, action: 'purge', extra: 'x' });
  assert.equal(out.ok, true);
  assert.deepEqual(calls.map(c => c.url), ['http://127.0.0.1:1/api/content-trash/internal/describe', 'http://127.0.0.1:1/api/content-trash/internal/act']);
  for (const c of calls) {
    assert.equal(c.init.headers['X-Kairos-Desktop'], 's3cret');
    assert.deepEqual(JSON.parse(c.init.body), { nonce });
  }
  // Restore needs no prompt.
  described.action = 'restore';
  d = dialog(0);
  out = await shell.createAct({ dialog: d, fetch, backendUrl: 'http://127.0.0.1:1', secret: 's3cret' })({ nonce });
  assert.deepEqual([out.ok, d.prompts.length], [true, 0]);
  // Delete forever always prompts: cancelled sends nothing, confirmed acts.
  Object.assign(described, { action: 'forever', kind: 'make', name: 'Quiz' });
  calls.length = 0;
  d = dialog(0);
  out = await shell.createAct({ dialog: d, fetch, backendUrl: 'http://127.0.0.1:1', secret: 's3cret' })({ nonce });
  assert.deepEqual([out.ok, out.cancelled, calls.length, d.prompts[0].message], [false, true, 1, 'Delete the make "Quiz" forever?']);
  d = dialog(1);
  out = await shell.createAct({ dialog: d, fetch, backendUrl: 'http://127.0.0.1:1', secret: 's3cret' })({ nonce });
  assert.deepEqual([out.ok, d.prompts.length, calls.at(-1).url], [true, 1, 'http://127.0.0.1:1/api/content-trash/internal/act']);
  Object.assign(described, { action: 'restore', kind: 'character', name: 'Pip from the backend' });
  // A refusal from the backend comes back as its message and uses.
  const refusing = async url => url.endsWith('/describe') ? { ok: true, json: async () => ({ ...described, action: 'delete' }) }
    : { ok: false, json: async () => ({ detail: { message: 'In use: the default style of @cooks.', uses: [{ kind: 'channel', id: 1, label: 'x' }] } }) };
  out = await shell.createAct({ dialog: dialog(1), fetch: refusing, backendUrl: 'x', secret: 's3cret' })({ nonce });
  assert.deepEqual([out.ok, out.message, out.uses.length], [false, 'In use: the default style of @cooks.', 1]);
  // No secret (a copy without the desktop shell): refused before anything is sent.
  calls.length = 0;
  out = await shell.createAct({ dialog: dialog(1), fetch, backendUrl: 'x', secret: null })({ nonce });
  assert.deepEqual([out.ok, calls.length], [false, 0]);

  // Only the app window's own top frame may ask.
  const handlers = {};
  shell.install({ ipcMain: { handle: (name, fn) => { handlers[name] = fn; } }, dialog: dialog(1), BrowserWindow: null, backendUrl: 'http://127.0.0.1:1',
    secret: 's3cret', fromAppTopFrame: event => event.top === true, fetch });
  const before = calls.length;
  assert.deepEqual(await handlers['content-trash:act']({ top: false }, { nonce }), { ok: false, message: 'Not allowed.' });
  assert.equal(calls.length, before, 'a webview or the side browser sends nothing');
  assert.equal((await handlers['content-trash:act']({ top: true }, { nonce })).ok, true);
  console.log('content trash shell ok');
})().catch(error => { console.error(error); process.exit(1); });
