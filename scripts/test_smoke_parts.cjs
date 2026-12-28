// node scripts/test_smoke_parts.cjs: the full ui-smoke run is split into parts (scripts/ui-smoke-parts.cjs, 2026-11-30).
// Statically, nothing the one-process run loaded was dropped by the split: every check module the flag-less path of
// scripts/ui-smoke.cjs loaded on dev 945e5358 is loaded by exactly one part, nothing loads a check between or after
// the parts, every part ends with its own renderer-error assertion and result.json, and the runner runs every part.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Named by their repo paths, so scripts/test_changed.py picks this test whenever one of them changes.
const root = path.join(__dirname, '..');
const scripts = path.join(root, 'scripts');
const smoke = fs.readFileSync(path.join(root, 'scripts/ui-smoke.cjs'), 'utf8').replace(/\r\n/g, '\n');
const runner = fs.readFileSync(path.join(root, 'scripts/run-electron-test.cjs'), 'utf8');
const { PARTS, isFullRun, partOf, unknownOptions } = require(path.join(root, 'scripts/ui-smoke-parts.cjs'));

// What the flag-less path of scripts/ui-smoke.cjs loaded on dev 945e5358 (before the split), Bots checks aside:
// those load by name, every scripts/bots-*-checks.cjs (runBotsCheck).
const BEFORE_SPLIT = ['agents-appearance-checks.cjs', 'agents-birth-checks.cjs', 'agents-layout-checks.cjs', 'agents-phone-checks.cjs',
  'agents-profile-checks.cjs', 'app-shell-checks.cjs', 'appearance-checks.cjs', 'appearance-migration-checks.cjs',
  'artifact-continuity-checks.cjs', 'artifact-pane-checks.cjs', 'artifact-review-checks.cjs', 'artifact-viewer-checks.cjs',
  'bots-check-support.cjs', 'browse-ui-checks.cjs', 'chat-popups-checks.cjs', 'chat-reference-checks.cjs', 'design-canvas-checks.cjs',
  'forge-first-commit-checks.cjs', 'forge-hunk-revert-checks.cjs', 'forge3-checks.cjs', 'google-workspace-checks.cjs',
  'lifecycle-calendar-checks.cjs', 'makes-app-checks.cjs', 'mascot-checks.cjs', 'media-viewer-checks.cjs', 'mobile-forge-checks.cjs',
  'mobile-shell-checks.cjs', 'mobile-tabs-checks.cjs', 'model-setup-checks.cjs', 'patch-chat-forge-checks.cjs', 'settings-desk-checks.cjs',
  'settings-integrations-checks.cjs', 'settings-patch-checks.cjs', 'shell-speed-checks.cjs', 'slash-help-checks.cjs', 'vault-checks.cjs'];
const botsChecks = fs.readdirSync(scripts).filter(file => /^bots-.+-checks\.cjs$/.test(file)).sort();

// Added to the full run after the split (2026-11-30): typed commands and typed approval answers, in part 3; and Makes
// unit C's live drafts (makes-stream-checks.cjs), in part 2 beside the other Makes checks.
// Microsoft 365 accounts (2026-12-03), in part 1 beside the Google checks. The desktop top bar and the Makes tabs (2026-12-09), in
// part 1 beside the window controls.
// Part 4 (2026-12-22): the popups and the chat screens of 2.4.0, out of part 1.
const ADDED_AFTER_SPLIT = ['setting-change-checks.cjs', 'pair-notices-checks.cjs', 'two-step-checks.cjs', 'setup-remote-checks.cjs', 'know-how-checks.cjs', 'chat-workspace-checks.cjs', 'window-controls-checks.cjs', 'text-controls-checks.cjs', 'makes-stream-checks.cjs', 'microsoft-accounts-checks.cjs', 'top-bar-checks.cjs'];

// The modules a stretch of ui-smoke.cjs loads: require('./x.cjs'), and the three loaded at the top under a name.
function loads(text) {
  const found = new Set([...text.matchAll(/require\('\.\/([\w.-]+\.cjs)'\)/g)].map(m => m[1]));
  if (/\bdesignChecks\.\w+\(/.test(text)) found.add('design-canvas-checks.cjs');
  if (/\bmakesApps\.\w+\(/.test(text)) found.add('makes-app-checks.cjs');
  if (/\btextControls\.run\(/.test(text)) found.add('text-controls-checks.cjs');
  if (/\brunBotsCheck\(file\)/.test(text)) botsChecks.forEach(file => found.add(file));
  return found;
}

// Each part is the stretch between its two markers.
const starts = PARTS.map(({ part }) => smoke.indexOf(`if (inPart(${part})) {  // ==== Part ${part} of the full run`));
const ends = PARTS.map(({ part }) => smoke.indexOf(`}  // ==== End of part ${part}`));
PARTS.forEach(({ part }, i) => {
  assert.ok(starts[i] > 0 && ends[i] > starts[i], `part ${part} has its start and end markers in order`);
  if (i) assert.ok(starts[i] > ends[i - 1], `part ${part} starts after part ${part - 1} ends`);
});
const bodies = PARTS.map((_, i) => smoke.slice(starts[i], ends[i]));
const loaded = bodies.map(loads);

// Every module the one-process run loaded is loaded by exactly one part.
for (const file of [...BEFORE_SPLIT, ...ADDED_AFTER_SPLIT, ...botsChecks]) {
  const owners = PARTS.filter((_, i) => loaded[i].has(file)).map(p => p.part);
  assert.equal(owners.length, 1, `${file} is loaded by exactly one part (found: ${owners.join(', ') || 'none'})`);
}
// Nothing loads a check between the parts or after the last one (up to the run's catch).
const tail = smoke.slice(ends.at(-1), smoke.indexOf('} catch (error) {', ends.at(-1)));
const gaps = [...PARTS.slice(1).map((_, i) => smoke.slice(ends[i], starts[i + 1])), tail];
gaps.forEach((gap, i) => assert.deepEqual([...loads(gap)], [], `nothing is loaded outside the parts (after part ${i + 1})`));
// The Bots checks are part 3.
assert.ok(botsChecks.length > 0 && botsChecks.every(file => loaded[2].has(file)), 'part 3 runs every Bots check');
assert.ok(loaded[2].has('text-controls-checks.cjs'), 'part 3 runs the text controls');

// Each part asserts its own renderer errors and writes its own result.json, so nothing checked at the end is lost.
for (const [i, body] of bodies.entries()) {
  const close = body.slice(body.lastIndexOf('partDone('));
  assert.ok(/partDone\(\d/.test(close), `part ${i + 1} ends with partDone`);
}
assert.ok(/const partDone = [^\n]*\n(?:[^\n]*\n){0,6}?[^\n]*assert\.deepEqual\(errors, \[\]/.test(smoke), 'partDone asserts no renderer errors');
assert.ok(/const partDone[\s\S]{0,900}result\.json/.test(smoke), 'partDone writes result.json');

// The options: the plain run is split; any picked run is not.
assert.equal(isFullRun([]), true);
assert.equal(isFullRun(['--mascot-off', '--record-coverage=x.json']), true);
for (const pick of ['--makes-only', '--bots-only', '--bots-look-only', '--part', '--part=2', '--changed', '--list', '--makes-shots', '--agents-phone-report'])
  assert.equal(isFullRun([pick]), false, pick + ' is not the full run');
assert.equal(partOf(['--part', '2']), 2);
assert.equal(partOf(['--part=3']), 3);
assert.equal(partOf(['--mascot-off']), null);
assert.throws(() => partOf(['--part', '5']), /--part takes/);
// An option nothing reads is refused before a window or a slot is taken; every run an area names is a real one.
assert.deepEqual(unknownOptions(['--chat-smoke-only', '--bots-models-only', '--bots-nothing-only', '--tab-motion-only', '--mascot-off', '--part', '2', '--part=3', '--record-coverage=x.json', '--base=dev', '--changed']), ['--chat-smoke-only', '--bots-nothing-only']);
for (const area of require('./ui-smoke-areas.cjs').AREAS) for (const [name, ...options] of area.runs)
  if (name === 'ui-smoke') assert.deepEqual(unknownOptions(options), [], `the area "${area.name}" names options ui-smoke has`);
const refused = require('node:child_process').spawnSync(process.execPath, [path.join(root, 'scripts/run-electron-test.cjs'), 'ui-smoke', '--chat-smoke-only'], { encoding: 'utf8', timeout: 20000 });
assert.ok(refused.status !== 0 && /ui-smoke has no --chat-smoke-only/.test(refused.stderr), 'the runner refuses an option ui-smoke does not have');
// The limits: about twice the measured time, at least 20 minutes; the stale-lock age stays above the longest one.
for (const p of PARTS) assert.ok(p.limit >= 20 && p.limit >= p.minutes * 1.5, `part ${p.part} limit ${p.limit} min fits its ${p.minutes} min`);
// The stale age lives with the Electron test slots (scripts/electron-slots.json, 2026-12-10).
const staleMinutes = require(path.join(root, 'scripts/electron-slots.cjs')).STALE_MINUTES;
assert.ok(PARTS.every(p => staleMinutes > p.limit), `the stale-lock age (${staleMinutes} min) is longer than every part's limit`);
assert.ok(/for \(const \{ part, name \} of PARTS\)/.test(runner) && runner.includes("'--part', String(part)"), 'the runner runs every part in order');

console.log(`PASS: ${PARTS.length} ui-smoke parts; ${BEFORE_SPLIT.length + ADDED_AFTER_SPLIT.length} check modules and ${botsChecks.length} Bots checks each in exactly one part.`);
