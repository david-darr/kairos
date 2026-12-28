// Desktop states (2.4.0 Chats item 6), without Electron: node scripts/test_chat_desktop_states.cjs
// (static/js/chatPeekModel.js; the screens are checked by scripts/desktop-states-checks.cjs)
//   - "While you read" lists the three newest steps, newest last, each with its mark, words, detail and time
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

(async () => {
  const M = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'chatPeekModel.js')).href);
  const at = (h, m) => new Date(2026, 11, 18, h, m).getTime() / 1000;

  check('the three newest steps, newest last', () => {
    const steps = [
      { id: 'a', kind: 'read', name: 'Read', target: 'src/App.jsx', ok: true, running: false, at: at(10, 30), seconds: 1 },
      { id: 'b', kind: 'edit', name: 'Edit', target: 'src/Hero.jsx', ok: true, running: false, at: at(10, 38), seconds: 60 },
      { id: 'c', kind: 'shell', name: 'Bash', target: 'npm run build', ok: true, running: false, at: at(10, 40), seconds: 2 },
      { id: 'd', kind: 'shell', name: 'Bash', target: 'npm test -- hero', ok: false, running: false, at: at(10, 41), seconds: 3 },
    ];
    const rows = M.peekRows(steps);
    assert.deepEqual(rows.map(row => row.id), ['b', 'c', 'd']);
    assert.deepEqual(rows.map(row => row.status), ['passed', 'passed', 'failed']);
    assert.equal(rows[0].detail, 'Hero.jsx');
    assert.equal(rows[2].detail, 'npm test -- hero');
    assert.deepEqual(rows.map(row => row.time), ['10:39', '10:40', '10:41']);
  });

  check('a failed step says why: the first line it printed', () => {
    const [row] = M.peekRows([{ id: 'd', kind: 'shell', target: 'npm test -- hero', ok: false, running: false, at: at(10, 41), seconds: 3, output: '\n  Heading wraps at 375 px\n  at hero.test.jsx:12' }]);
    assert.equal(row.detail, 'Heading wraps at 375 px');
  });

  check('a running step shows the checking ring and its start time', () => {
    const [row] = M.peekRows([{ id: 'x', kind: 'edit', name: 'Edit', target: 'src/Ring.jsx', ok: null, running: true, at: at(9, 5), seconds: null }]);
    assert.equal(row.status, 'checking');
    assert.equal(row.time, '09:05');
    assert.match(row.title, /^Editing/);
  });

  check('a long detail is cut to one line', () => {
    const [row] = M.peekRows([{ id: 'y', kind: 'shell', name: 'Bash', target: 'x'.repeat(80), ok: true, running: false, at: at(8, 0) }]);
    assert.equal(row.detail.length, 48);
    assert.ok(row.detail.endsWith('…'));
    assert.deepEqual(M.peekRows([]), []);
  });

  console.log(`PASS ${passed.length} checks`);
})().catch(error => { console.error(error); process.exit(1); });
