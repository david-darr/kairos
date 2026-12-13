// The exact-match choice in the desktop shell (Reference Video Styles, fifth review): only the app window's own top frame
// may ask, the shell prompts natively with its own copy before an exact match, and it sends the choice with the per-launch
// secret the page never sees. Run: node scripts/test_exact_choice.cjs
const assert = require('node:assert/strict');
const shell = require('../electron/exact-choice.js');

(async () => {
  const request = { pack_id: 'abcdefabcdef', version: 1, choice: 'exact', nonce: 'n'.repeat(32) };
  assert.ok(shell.valid(request));
  for (const bad of [null, { ...request, pack_id: 'ABC' }, { ...request, version: 0 }, { ...request, choice: 'copy' }, { ...request, nonce: 'short' }])
    assert.equal(shell.valid(bad), false, JSON.stringify(bad));
  assert.equal(shell.promptFor({ ...request, notice: 'page text' }).detail, shell.NOTICE, 'the shell\'s own notice, never text from the page');

  const calls = [];
  const fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => ({}) }; };
  const dialog = answer => ({ prompts: [], async showMessageBox(_parent, options) { this.prompts.push(options); return { response: answer }; } });

  // Cancelled at the shell's own prompt: nothing is sent.
  let d = dialog(0);
  let out = await shell.createChoice({ dialog: d, fetch, backendUrl: 'http://127.0.0.1:1', secret: 's3cret' })(request);
  assert.deepEqual([out.ok, out.cancelled, calls.length, d.prompts.length], [false, true, 0, 1]);
  // Confirmed: sent with the secret, to the internal route, with only the request's own fields.
  d = dialog(1);
  out = await shell.createChoice({ dialog: d, fetch, backendUrl: 'http://127.0.0.1:1', secret: 's3cret' })({ ...request, extra: 'x' });
  assert.equal(out.ok, true);
  assert.equal(calls[0].url, 'http://127.0.0.1:1/api/style-packs/internal/exact-choice');
  assert.equal(calls[0].init.headers['X-Kairos-Desktop'], 's3cret');
  assert.deepEqual(JSON.parse(calls[0].init.body), { pack_id: 'abcdefabcdef', version: 1, choice: 'exact', nonce: 'n'.repeat(32) });
  // Keep it original needs no prompt; a copy without the secret refuses.
  d = dialog(0);
  out = await shell.createChoice({ dialog: d, fetch, backendUrl: 'http://127.0.0.1:1', secret: 's3cret' })({ ...request, choice: 'original' });
  assert.deepEqual([out.ok, d.prompts.length], [true, 0]);
  out = await shell.createChoice({ dialog: dialog(1), fetch, backendUrl: 'x', secret: null })(request);
  assert.equal(out.ok, false);

  // Only the app window's own top frame may ask.
  const handlers = {};
  shell.install({ ipcMain: { handle: (name, fn) => { handlers[name] = fn; } }, dialog: dialog(1), BrowserWindow: null, backendUrl: 'http://127.0.0.1:1',
    secret: 's3cret', fromAppTopFrame: event => event.top === true, fetch });
  const before = calls.length;
  assert.deepEqual(await handlers['style-packs:exact-choice']({ top: false }, request), { ok: false, message: 'Not allowed.' });
  assert.equal(calls.length, before, 'a webview or the side browser sends nothing');
  assert.equal((await handlers['style-packs:exact-choice']({ top: true }, request)).ok, true);
  console.log('exact choice shell ok');
})().catch(error => { console.error(error); process.exit(1); });
