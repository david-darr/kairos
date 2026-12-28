// Jump to latest (static/js/jumpLatest.js, 2026-12-17): plain-Node checks of its pure parts. The control itself is
// checked in Electron by jump-latest-checks.cjs (ui-smoke --jump-latest-only).
// Run: node scripts/test_jump_latest.cjs
//   - the label: "2 new", "99+ new" at the most
//   - the screen-reader name for every state, "1 new reply" in the singular
//   - the face's width: a 36 px square with the arrow alone; 10 px left, 12 px right, 8 px between parts
//   - the keys: End alone, Ctrl+End, Cmd+Down only on a Mac; nothing else
//   - what counts as a text field (End there moves the caret, as ever)
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = file => import(pathToFileURL(path.join(__dirname, '..', ...file.split('/'))).href);
const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

(async () => {
  const J = await load('static/js/jumpLatest.js');

  check('the count reads "N new", "99+ new" at the most', () => {
    assert.equal(J.countText(1), '1 new');
    assert.equal(J.countText(2), '2 new');
    assert.equal(J.countText(99), '99 new');
    assert.equal(J.countText(100), '99+ new');
    assert.equal(J.countText(4000), '99+ new');
  });

  check('the screen-reader name for every state', () => {
    assert.equal(J.labelFor({}), 'Jump to latest');
    assert.equal(J.noticeText({ review: 1 }), 'Review needed · 1 issue'); assert.equal(J.noticeText({ review: 3 }), 'Review needed · 3 issues');
    assert.equal(J.noticeText({ review: 0, done: true }), 'Done · View result'); assert.equal(J.noticeText({ review: 0, done: false }), ''); assert.equal(J.noticeText(null), '');
    assert.equal(J.labelFor({ working: true }), 'Jump to latest, working');
    assert.equal(J.labelFor({ streaming: true }), 'Jump to latest, a reply is arriving');
    assert.equal(J.labelFor({ count: 2 }), 'Jump to latest, 2 new replies');
    assert.equal(J.labelFor({ count: 1 }), 'Jump to latest, 1 new reply');
    assert.equal(J.labelFor({ count: 2, streaming: true }), 'Jump to latest, 2 new replies, another is arriving');
    assert.equal(J.labelFor({ count: 1, streaming: true }), 'Jump to latest, 1 new reply, another is arriving');
    assert.equal(J.labelFor({ count: 2, working: true }), 'Jump to latest, 2 new replies');
    assert.equal(J.labelFor({ count: 120 }), 'Jump to latest, more than 99 new replies');
    assert.equal(J.spokenCount(2), '2 new replies');
    assert.equal(J.spokenCount(1), '1 new reply');
  });

  check('the face is a 36 px square with the arrow alone and grows by the drawn spacing', () => {
    assert.equal(J.faceWidth({}), 36);
    // 1 + 10 + 16 (arrow) + 8 + 18 (three 4 px dots, 3 px apart) + 12 + 1
    assert.equal(J.faceWidth({ dots: true }), 66);
    assert.equal(J.faceWidth({ labelWidth: 40 }), 2 + 10 + 16 + 8 + 40 + 12);
    assert.equal(J.faceWidth({ dots: true, labelWidth: 40 }), 2 + 10 + 16 + 8 + 18 + 8 + 40 + 12);
  });

  check('End, Ctrl+End and Cmd+Down on a Mac, nothing else', () => {
    const key = (k, mods = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
    assert.equal(J.jumpKey(key('End'), false), 'end');
    assert.equal(J.jumpKey(key('End', { ctrlKey: true }), false), 'strong');
    assert.equal(J.jumpKey(key('End', { ctrlKey: true }), true), 'strong');
    assert.equal(J.jumpKey(key('ArrowDown', { metaKey: true }), true), 'strong');
    assert.equal(J.jumpKey(key('ArrowDown', { metaKey: true }), false), '');
    assert.equal(J.jumpKey(key('End', { shiftKey: true }), false), '', 'Shift+End selects text');
    assert.equal(J.jumpKey(key('End', { ctrlKey: true, shiftKey: true }), false), '', 'Ctrl+Shift+End selects text');
    assert.equal(J.jumpKey(key('End', { altKey: true }), false), '');
    assert.equal(J.jumpKey(key('ArrowDown'), false), '');
    assert.equal(J.jumpKey(key('Home', { ctrlKey: true }), false), '');
  });

  check('text fields keep End for their caret', () => {
    const node = (tagName, extra = {}) => ({ nodeType: 1, tagName, isContentEditable: false, getAttribute: name => extra[name] ?? null, ...extra });
    assert.equal(J.isTextField(node('TEXTAREA')), true);
    assert.equal(J.isTextField(node('INPUT')), true);
    assert.equal(J.isTextField(node('INPUT', { type: 'search' })), true);
    assert.equal(J.isTextField(node('INPUT', { type: 'checkbox' })), false);
    assert.equal(J.isTextField(node('INPUT', { type: 'range' })), false);
    assert.equal(J.isTextField(node('SELECT')), true);
    assert.equal(J.isTextField(node('DIV', { isContentEditable: true })), true);
    assert.equal(J.isTextField(node('BUTTON')), false);
    assert.equal(J.isTextField(null), false);
  });

  assert.equal(J.THRESHOLD, 160, "the Chats threshold, on every surface");
  console.log(`PASS test_jump_latest: ${passed.length} checks`);
  for (const name of passed) console.log(`  - ${name}`);
})().catch(error => { console.error(error); process.exit(1); });
