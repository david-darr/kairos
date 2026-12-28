// All videos never stands empty without a word, and never with the wrong one, when a card comes or goes after the grid was drawn
// (static/js/studioChatVideos.js emptyLine, used by tabs/studio/view.js). Run: node scripts/test_studio_empty_line.cjs
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), { pathToFileURL } = require('node:url');
const { Element } = require('./stand-in-page.cjs');
const card = () => { const n = new Element('article'); n.setAttribute('class', 'stu-av-card'); return n; };
const FIRST = 'Your first video starts with New: a brief, a blank project or a design.', NONE = 'No matching videos.';
(async () => {
  const C = await import(pathToFileURL(path.join(__dirname, '../static/js/studioChatVideos.js')));
  const grid = new Element('div'), film = card();
  const lines = () => grid.children.filter(n => n.matches('.stu-av-empty')).map(n => n.textContent);
  C.arrange(grid, [film]); C.emptyLine(grid, true);
  assert.deepEqual(lines(), [], 'a card stands there: no line');
  C.arrange(grid, []); C.emptyLine(grid, false);
  assert.deepEqual(lines(), [FIRST], 'the only film went');
  const line = grid.children[0];
  C.arrange(grid, [line]); C.emptyLine(grid, true);
  assert.deepEqual(lines(), [NONE], 'films came, and none of them matches the search or the filter');
  assert.equal(grid.children[0], line, 'one line, with other words');
  C.arrange(grid, [line, film]); C.emptyLine(grid, true);
  assert.deepEqual(grid.children, [film], 'a card came: the line goes');
  film.remove(); C.emptyLine(grid, true);
  assert.deepEqual(lines(), [NONE], 'the filter removed the last card');
  // The page writes the line through this one function: after the films were placed, and after a filter removed a card.
  const view = fs.readFileSync(path.join(__dirname, '../tabs/studio/view.js'), 'utf8');
  assert.equal(view.match(/stu-av-empty/g), null);
  assert.match(view, /arrange\(grid, nodes\); emptyLine\(\);/);
  assert.match(view, /card\.remove\(\); emptyLine\(\);/);
  console.log('studio empty line: ok');
})().catch(error => { console.error(error); process.exit(1); });
