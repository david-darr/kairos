// Electron test slots (2026-12-10; David: "Yes, build it"). Up to N Electron test runs at once machine-wide, one per
// slot; N is KAIROS_ELECTRON_SLOTS, else defaultSlots in electron-slots.json (2). Each slot is a folder lock in the main
// checkout's data/, shared by every worktree: slot 1 is data/electron.lock (the old single lock, so a runner on an
// older branch, which knows only that folder, still waits for it), slot 2 is data/electron.lock.2, and so on.
//
// A run tries each slot in turn (mkdir, then owner.json naming its process, start time, worktree and suite) and waits
// only when every slot is taken. A serial-only run (electron-slots.json serialOnly: real cursor, focus, timing or GPU
// work) takes every slot, in slot order, so two such runs never hold part each (no deadlock); while one waits, other
// runs leave the free slots to it. Each slot has its own stale check: its owner process is gone, or (no owner.json)
// it is older than staleMinutes. A run removes only a slot whose owner.json names its own process.
// scripts/test_changed.py follows the same rules in Python (take_lock, release_lock).
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./electron-slots.json');

const DEFAULT_SLOTS = config.defaultSlots;
const STALE_MINUTES = config.staleMinutes;
const SERIAL_ONLY = config.serialOnly;
const WORKTREE = path.resolve(__dirname, '..');

function slotCount(env = process.env) {
  const n = parseInt(env.KAIROS_ELECTRON_SLOTS, 10);
  return n >= 1 ? n : DEFAULT_SLOTS;
}

// Slot 1's folder: KAIROS_ELECTRON_LOCK if set, else data/electron.lock in the main checkout.
function lockBase(env = process.env) {
  if (env.KAIROS_ELECTRON_LOCK) return path.resolve(env.KAIROS_ELECTRON_LOCK);
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: __dirname, encoding: 'utf8', windowsHide: true }).trim();
    return path.join(path.dirname(common), 'data', 'electron.lock');
  } catch { return path.join(WORKTREE, 'data', 'electron.lock'); }
}
const slotPath = (base, slot) => slot === 1 ? base : `${base}.${slot}`;

// Whether a suite (with its options) must run alone: in the list, and for ui-smoke only its full run or a --part run.
function isSerialOnly(suite, args = []) {
  if (!SERIAL_ONLY.includes(suite)) return false;
  if (suite !== 'ui-smoke') return true;
  const { isFullRun, partOf } = require('./ui-smoke-parts.cjs');
  return isFullRun(args) || partOf(args) !== null;
}

function readOwner(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'owner.json'), 'utf8')); } catch { return null; }
}
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}
function isStale(dir) {
  const owner = readOwner(dir);
  if (owner && Number.isInteger(owner.pid)) return !pidAlive(owner.pid);
  try { return Date.now() - fs.statSync(dir).mtimeMs > STALE_MINUTES * 60000; } catch { return false; }
}
// Clear a stale slot. Checked again just before, so a slot another run has just retaken is left alone.
function clearIfStale(dir, slot, log) {
  if (!isStale(dir)) return false;
  const owner = readOwner(dir);
  log(`Clearing stale Electron test slot ${slot} (${dir}${owner ? ', process ' + owner.pid : ''}; its run is no longer going).`);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* another runner cleared it */ }
  return true;
}
function describe(dir, slot) {
  const owner = readOwner(dir);
  if (!owner) return `slot ${slot} (${dir}, no owner named)`;
  return `slot ${slot} (process ${owner.pid}, started ${owner.started}` + (owner.suite ? `, ${owner.suite}` : '') +
    (owner.worktree ? `, ${owner.worktree}` : '') + (owner.serial ? ', serial-only' : '') + ')';
}

// One attempt at one slot: true when this process now owns it.
function takeSlot(base, slot, info) {
  const dir = slotPath(base, slot);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  try { fs.mkdirSync(dir); } catch (error) { if (error.code === 'EEXIST') return false; throw error; }
  fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify({ pid: process.pid, started: new Date().toISOString(),
    worktree: WORKTREE, slot, of: info.count, serial: !!info.serial, suite: info.suite || null }));
  return true;
}
// Remove a slot only if its owner.json names this process (or `pid`).
function releaseSlot(base, slot, pid = process.pid) {
  const dir = slotPath(base, slot);
  const owner = readOwner(dir);
  if (!owner || owner.pid !== pid) return false;
  try { fs.rmSync(dir, { recursive: true, force: true }); return true; } catch { return false; }
}

// One pass for a one-slot run, without waiting: the slot number taken, or null when every slot is taken or a waiting
// serial-only run has first claim on the free ones. `waiting` (optional) collects what it is waiting for.
function tryTakeOne({ base = lockBase(), count = slotCount(), suite = null, log = say, waiting = [] } = {}) {
  const serialAhead = [];
  for (let slot = 1; slot <= count; slot++) {
    const dir = slotPath(base, slot);
    const owner = readOwner(dir);
    if (owner && owner.serial && owner.pid !== process.pid && pidAlive(owner.pid)) serialAhead.push(describe(dir, slot));
  }
  if (serialAhead.length) { waiting.push(...serialAhead.map(s => s + ': a serial-only run, which gets every slot first')); return null; }
  for (let slot = 1; slot <= count; slot++) {
    if (takeSlot(base, slot, { count, suite })) return slot;
    if (clearIfStale(slotPath(base, slot), slot, log) && takeSlot(base, slot, { count, suite })) return slot;
  }
  for (let slot = 1; slot <= count; slot++) waiting.push(describe(slotPath(base, slot), slot));
  return null;
}

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// Written at once: console.log to a pipe is asynchronous on Windows, so a message logged before a synchronous wait
// would not show until the wait ended (a waiting run looked silent to test_changed.py and to agents).
const say = line => { try { fs.writeSync(1, line + '\n'); } catch { console.log(line); } };
let held = null;  // { base, slots }

// Take one slot, or every slot when `all`, waiting (synchronously) as long as needed. Sets JARVIS_ELECTRON_LOCK_HELD and
// JARVIS_ELECTRON_SLOT (the slot numbers, comma separated) for the suites it starts, and releases on exit.
// Does nothing when this process already holds slots or a parent passed JARVIS_ELECTRON_LOCK_HELD.
function takeSlots({ all = false, suite = null, base = lockBase(), count = slotCount(), log = say, pollMs = 3000 } = {}) {
  if (held || process.env.JARVIS_ELECTRON_LOCK_HELD) return held ? held.slots : null;
  const slots = [];
  let told = '';
  const tell = (text) => { if (text !== told) { log(text); told = text; } };
  if (all) {
    for (let slot = 1; slot <= count; slot++) {
      for (;;) {
        if (takeSlot(base, slot, { count, suite, serial: true })) { slots.push(slot); break; }
        if (clearIfStale(slotPath(base, slot), slot, log)) continue;
        tell(`Serial-only run${suite ? ' (' + suite + ')' : ''} needs all ${count} Electron test slots: ` +
          (slots.length ? `holding slot ${slots.join(', ')}, ` : '') + `waiting for ${describe(slotPath(base, slot), slot)}.`);
        sleep(pollMs);
      }
    }
  } else {
    for (;;) {
      const waiting = [];
      const slot = tryTakeOne({ base, count, suite, log, waiting });
      if (slot) { slots.push(slot); break; }
      tell(`Waiting for an Electron test slot (${count} in all); taken: ${waiting.join('; ')}. Remove a slot folder only if no run is going.`);
      sleep(pollMs);
    }
  }
  log(`${told ? 'Got' : 'Took'} Electron test slot ${slots.join(', ')} of ${count}` + (suite ? ` for ${suite}` : '') + '.');
  held = { base, slots };
  process.env.JARVIS_ELECTRON_LOCK_HELD = '1';
  process.env.JARVIS_ELECTRON_SLOT = slots.join(',');
  process.on('exit', releaseSlots);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(signal, () => { releaseSlots(); process.exit(130); });
  return slots;
}
function releaseSlots() {
  if (!held) return;
  for (const slot of held.slots) releaseSlot(held.base, slot);
  held = null;
}

module.exports = { DEFAULT_SLOTS, STALE_MINUTES, SERIAL_ONLY, slotCount, lockBase, slotPath, isSerialOnly, readOwner, isStale,
  takeSlot, releaseSlot, tryTakeOne, takeSlots, releaseSlots };
