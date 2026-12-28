// Every spelling of this computer's own address is known to the side browser and to Forge's viewer, and a name that only looks
// like one is an ordinary site. node scripts/test_loopback_names.cjs
const assert = require('node:assert/strict');
const Module = require('node:module');
const load = Module._load;
Module._load = (name, ...rest) => (name === 'electron' ? {} : load(name, ...rest));
const { createGate, isLoopback } = require('../electron/browser-gate');
const viewer = require('../electron/forgePreview');

const OWN = ['localhost', 'LOCALHOST', 'app.localhost', 'localhost.', 'app.localhost.', '127.0.0.1', '127.0.0.1.', '127.9.9.9', '0.0.0.0', '[::1]', '[::]',
  '[::ffff:127.0.0.1]', '[::ffff:7f09:909]', '[0:0:0:0:0:ffff:127.0.0.1]', '[::ffff:0.0.0.0]', '2130706433', '0x7f.1'];
const OTHERS = ['example.com', 'example.com.', 'localhost.example.com', 'notlocalhost', '127.0.0.1.example.test', '8.8.8.8', '[::ffff:8.8.8.8]', '[2001:db8::1]', '192.168.1.4'];

const gate = createGate();
gate.setReservedPorts([8420]);
for (const host of OWN) {
  const url = `http://${host}:8420/api/settings`;
  assert.equal(isLoopback(new URL(url).hostname), true, host);
  assert.equal(gate.safeUrl(url), null, `side browser: ${host}`);
  assert.equal(gate.safeUrl(url, { allowLoopback: true }), null, `Browse, on Kairos's own port: ${host}`);
  assert.ok(gate.safeUrl(`http://${host}:5173/`, { allowLoopback: true }), `Browse, the person's own server: ${host}`);
  for (const scheme of ['http', 'https', 'ws', 'wss']) assert.equal(viewer._requestAllowed(`${scheme}://${host}:8420/`, 'xhr'), false, `Forge's viewer: ${scheme} ${host}`);
}
for (const host of OTHERS) {
  assert.equal(isLoopback(new URL(`http://${host}/`).hostname), false, host);
  assert.ok(gate.safeUrl(`https://${host}/`), host);
  assert.equal(viewer._requestAllowed(`https://${host}/a.css`, 'stylesheet'), true, host);
}
console.log(`own address: ${OWN.length} spellings refused, ${OTHERS.length} other addresses open`);
