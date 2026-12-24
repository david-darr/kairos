// scripts/ui-smoke-parts.cjs: the full ui-smoke run in three parts (David, 2026-11-30: "can we not split it up so
// its shorter"). The flag-less run had grown to about 30 minutes in one Electron process, the runner's single
// limit, so one slow step failed the whole run and forced a full rerun. Now:
//
//   node scripts/run-electron-test.cjs ui-smoke            parts 1, 2 and 3, one after the other, each its own Electron
//   node scripts/run-electron-test.cjs ui-smoke --part 2   that part alone (to rerun the one that failed)
//
// Each part starts the app fresh (server, window, fixtures, its own renderer-error list) and ends with its own
// "no renderer errors" assertion and result.json. Where each part starts and ends is marked in ui-smoke.cjs
// ("Part N of the full run"); scripts/test_smoke_parts.cjs checks every check module is in exactly one part.
// Electron started directly on ui-smoke.cjs with no --part still runs all three parts in one process.

// minutes: measured on 2026-11-30 (Electron 43, this machine). limit: about twice that, never under 20 minutes.
const PARTS = [
  { part: 1, name: 'chat, Home cards, appearance, artifacts, Settings, Forge, sidebar, every tab, conversation, layout', minutes: 13.4, limit: 27 },
  { part: 2, name: 'empty states, builders, mentions, website and demo, Agents, Design, Makes, phone, app shell, Browse, shell speed', minutes: 14.1, limit: 28 },
  { part: 3, name: 'every Bots check, text controls', minutes: 6.3, limit: 20 },  // 4.7 before the text controls joined
];

// Options that pick something other than the full run. Anything else (--mascot-off, --update-doc-images,
// --record-coverage=..., a check's own --*-stage=) is passed to every part.
const SELECTORS = [/^--.+-only$/, /^--part(=.*)?$/, /^--(changed|list|dry|makes-shots|agents-phone-report|agents-layout-captures|agents-layout-before)$/];
const isFullRun = args => !args.some(arg => SELECTORS.some(re => re.test(arg)));

// --part 2 or --part=2; null when absent.
function partOf(argv) {
  const at = argv.findIndex(arg => arg === '--part' || arg.startsWith('--part='));
  if (at < 0) return null;
  const value = argv[at].includes('=') ? argv[at].slice('--part='.length) : argv[at + 1];
  const part = PARTS.find(p => String(p.part) === value);
  if (!part) throw new Error('--part takes ' + PARTS.map(p => p.part).join(', ') + ' (got ' + value + ')');
  return part.part;
}

module.exports = { PARTS, isFullRun, partOf };
