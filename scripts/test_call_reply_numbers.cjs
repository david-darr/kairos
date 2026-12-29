// Reports of finished work and a call's first words are replies too: an interruption names the one that was heard.
// Run: node scripts/test_call_reply_numbers.cjs
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('static/js/callTransport.js', 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '');

test('interrupt a streamed work report', async () => {
  const record = { id: 'c', jobs: [], voice: { generation: 0 } };
  const sent = [];
  const callTransport = vm.runInNewContext(source + '\ncallTransport', {
    window: { addEventListener() {}, removeEventListener() {} }, crypto, AbortController, TextDecoder,
    clearTimeout, setTimeout: () => 0,
    api: async (path, options) => {
      if (path.endsWith('/interrupt')) sent.push(JSON.parse(options.body));
      return record;
    },
    fetch: async path => new Response(JSON.stringify({ type: 'text', delta: 'Ready.', generation: path.endsWith('/turn') ? 1 : 2 }) + '\n'),
  });
  const t = callTransport({ ensureSession: async () => 'session' });
  await t.start({ id: 'agent' });
  await t.turn('Check the file.', () => {});
  await t.update('file', event => assert.equal(event.generation, 2));
  t.interrupt(true, ['Ready.']);
  t.dispose();
  assert.equal(sent[0].generation, 2);
});
