// node scripts/test_electron_slots.cjs: the Electron test slots (scripts/electron-slots.cjs, 2026-12-10) on a temporary
// lock folder, never the real data/electron.lock. Slot names, the one-slot pass, serial-only runs taking every slot in
// order, stale slots, releasing only one's own slot, and the per-run folders and free ports (scripts/run-isolation.cjs).
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const slots = require(path.join(root, 'scripts/electron-slots.cjs'));
const config = require(path.join(root, 'scripts/electron-slots.json'));
const { perRunDir, sweepOldRuns, freePortsSync } = require(path.join(root, 'scripts/run-isolation.cjs'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-slots-test-'));
const base = path.join(tmp, 'data', 'electron.lock');
const quiet = [];
const log = line => quiet.push(line);
const owner = slot => slots.readOwner(slots.slotPath(base, slot));
// A live process that is not this one, to own a slot.
const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
// A process id that is gone.
const deadPid = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout * 1;
// A promise that never settles would end the process quietly with code 0: count that as a failure.
let finished = false;
process.on('exit', code => { if (!code && !finished) { console.error('FAIL: the test stopped before the end.'); process.exitCode = 1; } });
const plant = (slot, extra = {}) => {
  const dir = slots.slotPath(base, slot);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify({ pid: sleeper.pid, started: 'x', ...extra }));
};
const clear = () => { for (let s = 1; s <= 4; s++) fs.rmSync(slots.slotPath(base, s), { recursive: true, force: true }); };

try {
  // The shared config and its defaults.
  assert.equal(config.defaultSlots, 2);
  assert.equal(slots.slotCount({}), 2);
  assert.equal(slots.slotCount({ KAIROS_ELECTRON_SLOTS: '3' }), 3);
  assert.equal(slots.slotCount({ KAIROS_ELECTRON_SLOTS: 'x' }), 2);
  assert.equal(slots.lockBase({ KAIROS_ELECTRON_LOCK: base }), base);
  assert.equal(path.basename(slots.lockBase({})), 'electron.lock', 'slot 1 keeps the old folder name');
  assert.equal(slots.slotPath(base, 1), base);
  assert.equal(slots.slotPath(base, 2), base + '.2');

  // Serial-only: the listed suites; ui-smoke only for its full run or a --part run.
  for (const s of ['usage-overlay-smoke', 'electron-main-checks', 'chat-speed-checks', 'chat-typing-latency-checks', 'motion-engine-checks', 'video-render-smoke'])
    assert.equal(slots.isSerialOnly(s, []), true, s);
  assert.equal(slots.isSerialOnly('context-menu-checks', []), false);
  assert.equal(slots.isSerialOnly('ui-smoke', []), true, 'the full ui-smoke');
  assert.equal(slots.isSerialOnly('ui-smoke', ['--part', '2']), true, 'a ui-smoke part');
  assert.equal(slots.isSerialOnly('ui-smoke', ['--boot-only']), false, 'an area run');

  // A one-slot run takes slot 1, then the next run slot 2, then nobody.
  assert.equal(slots.tryTakeOne({ base, count: 2, log }), 1);
  assert.equal(owner(1).pid, process.pid);
  assert.equal(owner(1).worktree, root);
  assert.equal(owner(1).serial, false);
  fs.writeFileSync(path.join(base, 'owner.json'), JSON.stringify({ ...owner(1), pid: sleeper.pid }));  // as if another run held it
  assert.equal(slots.tryTakeOne({ base, count: 2, log }), 2, 'slot 1 taken: slot 2');
  const waiting = [];
  fs.writeFileSync(path.join(base + '.2', 'owner.json'), JSON.stringify({ ...owner(2), pid: sleeper.pid }));
  assert.equal(slots.tryTakeOne({ base, count: 2, log, waiting }), null, 'both taken: wait');
  assert.equal(waiting.length, 2);
  assert.ok(waiting[0].startsWith('slot 1 (process ' + sleeper.pid) && waiting[1].startsWith('slot 2'), waiting.join('; '));

  // Release removes only a slot whose owner.json names this process.
  assert.equal(slots.releaseSlot(base, 1), false, 'another process owns slot 1');
  assert.ok(fs.existsSync(base));
  clear();

  // Stale: an owner process that is gone is cleared and taken; one alive is not.
  plant(1, { pid: deadPid });
  assert.equal(slots.isStale(base), true);
  assert.equal(slots.tryTakeOne({ base, count: 2, log }), 1, 'the stale slot 1 is cleared and taken');
  assert.ok(quiet.some(line => /Clearing stale Electron test slot 1/.test(line)));
  assert.equal(slots.releaseSlot(base, 1), true);
  assert.equal(fs.existsSync(base), false);
  plant(2, { pid: deadPid }); plant(1);
  assert.equal(slots.tryTakeOne({ base, count: 2, log }), 2, 'each slot has its own stale check');
  clear();
  // No owner.json: stale only after staleMinutes.
  fs.mkdirSync(base, { recursive: true });
  assert.equal(slots.isStale(base), false);
  const old = new Date(Date.now() - (config.staleMinutes + 1) * 60000);
  fs.utimesSync(base, old, old);
  assert.equal(slots.isStale(base), true);
  clear();

  // A waiting serial-only run has first claim: a one-slot run does not take the free slot 2.
  plant(1, { serial: true });
  const behind = [];
  assert.equal(slots.tryTakeOne({ base, count: 2, log, waiting: behind }), null);
  assert.match(behind[0], /serial-only/);
  clear();

  // takeSlots in a child process: a serial-only run waits for every slot, in order, and holds them all; it exports the
  // slots; at exit it removes only its own.
  const child = (args) => spawnSync(process.execPath, ['-e', `
    const s = require(${JSON.stringify(path.join(root, 'scripts/electron-slots.cjs'))});
    const got = s.takeSlots({ ${args}, base: ${JSON.stringify(base)}, count: 2, pollMs: 100 });
    console.log(JSON.stringify({ got, env: process.env.JARVIS_ELECTRON_SLOT, held: process.env.JARVIS_ELECTRON_LOCK_HELD,
      owners: [1, 2].map(n => s.readOwner(s.slotPath(${JSON.stringify(base)}, n))) }));`], { encoding: 'utf8', env: { ...process.env, JARVIS_ELECTRON_LOCK_HELD: '' } });
  let run = child("all: true, suite: 'chat-typing-latency-checks'");
  let out = JSON.parse(run.stdout.trim().split('\n').pop());
  assert.deepEqual(out.got, [1, 2]);
  assert.equal(out.env, '1,2');
  assert.equal(out.held, '1');
  assert.ok(out.owners.every(o => o.serial && o.suite === 'chat-typing-latency-checks'));
  assert.equal(fs.existsSync(base) || fs.existsSync(base + '.2'), false, 'released at exit');
  // Slot 1 held by another live run: a one-slot run takes slot 2 and leaves slot 1 alone at exit.
  plant(1);
  run = child("suite: 'context-menu-checks'");
  out = JSON.parse(run.stdout.trim().split('\n').pop());
  assert.deepEqual(out.got, [2]);
  assert.equal(out.env, '2');
  assert.equal(owner(1).pid, sleeper.pid, 'slot 1 untouched');
  assert.equal(fs.existsSync(base + '.2'), false);
  // A serial-only run holding slot 1 waits for slot 2 and says so; when slot 2 frees, it gets it.
  clear(); plant(2);
  const waiter = spawn(process.execPath, ['-e', `
    const s = require(${JSON.stringify(path.join(root, 'scripts/electron-slots.cjs'))});
    console.log('got ' + s.takeSlots({ all: true, suite: 'video-render-smoke', base: ${JSON.stringify(base)}, count: 2, pollMs: 100 }).join(','));`],
  { env: { ...process.env, JARVIS_ELECTRON_LOCK_HELD: '' } });
  let text = '';
  waiter.stdout.on('data', d => { text += d; });
  const waiterExit = new Promise(r => waiter.on('exit', r));
  const until = async (probe, ms) => { const end = Date.now() + ms; while (!probe()) { if (Date.now() > end) throw new Error('timed out: ' + text); await new Promise(r => setTimeout(r, 50)); } };
  (async () => {
    await until(() => /holding slot 1, waiting for slot 2/.test(text), 10000);
    assert.equal(owner(1).serial, true, 'it holds slot 1 while it waits');
    fs.rmSync(base + '.2', { recursive: true, force: true });
    await until(() => /got 1,2/.test(text), 10000);
    await waiterExit;
    clear();

    // Per-run folders: own name per process; a dead run's folder is swept; a live one's kept.
    const dirBase = path.join(tmp, 'data', 'chat-smoke-profile');
    fs.mkdirSync(`${dirBase}-${deadPid}`, { recursive: true });
    fs.mkdirSync(`${dirBase}-${sleeper.pid}`, { recursive: true });
    const mine = perRunDir(dirBase);
    assert.equal(mine, `${dirBase}-${process.pid}`);
    assert.equal(fs.existsSync(`${dirBase}-${deadPid}`), false, 'a dead run\'s folder is swept');
    assert.equal(fs.existsSync(`${dirBase}-${sleeper.pid}`), true, 'a live run\'s folder is kept');
    // Timed output folders: the newest and the recent stay, only this suite's own kind goes, a chosen folder is never swept.
    const review = path.join(tmp, 'data', 'ui-review'), now = Date.now(), hour = 3600e3, own = path.join(review, `run-${now}`);
    const old = [1, 7, 8, 9].map(h => `run-${now - h * hour}`), others = [`studio-content-${now - 90 * hour}`, 'run-notes', 'window-controls'];
    for (const name of [...old, ...others, `run-${now}`]) { fs.mkdirSync(path.join(review, name, 'profile'), { recursive: true }); fs.writeFileSync(path.join(review, name, 'a.png'), 'x'); }
    assert.equal(sweepOldRuns(own, { keep: 2, now, home: review }), 2);
    assert.deepEqual(fs.readdirSync(review).sort(), [old[0], old[1], `run-${now}`, ...others].sort());
    assert.equal(sweepOldRuns(own, { keep: 0, now, home: review }), 1, 'a run of the last six hours stays, however few are kept');
    assert.ok(fs.existsSync(path.join(review, old[0])));
    // Never swept: a folder the person chose, even one called ui-review; a link, a file and a name with 12 digits.
    const aged = now - 90 * hour, chosen = path.join(tmp, 'mine', 'ui-review'); fs.mkdirSync(path.join(chosen, `run-${aged}`), { recursive: true });
    assert.equal(sweepOldRuns(path.join(chosen, `run-${now}`), { keep: 0, now }), 0);
    assert.equal(fs.readdirSync(chosen).length, 1, 'only this repository\'s data/ui-review is swept');
    const linked = path.join(tmp, 'linked'); fs.mkdirSync(linked); fs.writeFileSync(path.join(linked, 'keep.txt'), 'x');
    fs.symlinkSync(linked, path.join(review, `run-${aged}`), 'junction');
    fs.writeFileSync(path.join(review, `run-${aged - 1}`), 'x'); fs.mkdirSync(path.join(review, `run-${String(aged).slice(1)}`));
    assert.equal(sweepOldRuns(own, { keep: 0, now, home: review }), 0);
    assert.ok(fs.existsSync(path.join(linked, 'keep.txt')) && fs.existsSync(path.join(review, `run-${aged - 1}`)));
    // Free ports: distinct, none next to another.
    const ports = freePortsSync(4);
    assert.equal(new Set(ports).size, 4);
    for (const a of ports) for (const b of ports) if (a !== b) assert.ok(Math.abs(a - b) > 1, ports.join(','));

    finished = true;
    console.log('PASS: Electron test slots (names, one-slot pass, serial-only order and wait, stale, own release), per-run folders, old run folders, free ports.');
  })().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { waiter.kill(); sleeper.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });
} catch (error) {
  sleeper.kill(); fs.rmSync(tmp, { recursive: true, force: true });
  throw error;
}
