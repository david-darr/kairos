// Runs scripts/design-bench.cjs in Electron in one Electron test slot (scripts/electron-slots.cjs, the same slots
// scripts/run-electron-test.cjs takes; slot 1 is data/electron.lock in the main checkout): it waits while every slot is
// taken and releases only the slot it took. Arguments pass straight through to design-bench.cjs.
const { spawnSync } = require('node:child_process');
const path = require('node:path');

require('./electron-slots.cjs').takeSlots({ suite: 'design-bench' });
const result = spawnSync(require('../electron/node_modules/electron'), [path.join(__dirname, 'design-bench.cjs'), ...process.argv.slice(2)],
  { stdio: 'inherit', windowsHide: true, timeout: 60 * 60000 });
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
