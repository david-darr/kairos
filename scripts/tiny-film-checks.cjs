// Three films of a second each through the real render window: a title in the film's own typeface, the same without one, and a
// drawn shot. A player file, a font or a picture the window does not let through is red here.
//   node scripts/run-electron-test.cjs tiny-film-checks
process.argv.push('--only', 'tiny');
require('./screen-recorder-checks.cjs');
