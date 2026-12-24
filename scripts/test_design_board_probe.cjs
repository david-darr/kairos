const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { BOARD_MODE_PROBE } = require('./design-canvas-checks.cjs');

test('the board mode probe waits for the document root and viewer mode', () => {
  const document = { documentElement: null };
  const probe = new vm.Script(BOARD_MODE_PROBE);
  assert.equal(probe.runInNewContext({ document }), undefined);

  document.documentElement = { dataset: {} };
  assert.equal(probe.runInNewContext({ document }), undefined);

  document.documentElement.dataset.kdMode = 'select';
  assert.equal(probe.runInNewContext({ document }), 'select');
});
