// Nested chats' list order and the sibling flag behind the elbow line, without Electron:
//   node scripts/test_chat_family_tree.cjs
//   - familyOrder: children follow their parent, oldest first, levels 1-3, folded parents hide their family
//   - hasNextSibling: true for every child but the last one of the same parent, false for top chats
//   - placeRow: marks nested rows, sets the level, and adds has-next-sibling only to a child with a later sibling
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

(async () => {
  const saved = new Map();
  global.localStorage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
  global.document = new EventTarget();
  global.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  global.CustomEvent = class extends Event { constructor(name) { super(name); } };
  const T = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'chatFamilyTree.js')).href);

  const chat = (id, parent, at) => ({ id, parent_id: parent, created_at: at });
  const sessions = [chat('top', null, 1), chat('b', 'top', 3), chat('a', 'top', 2), chat('a2', 'a', 5), chat('a1', 'a', 4), chat('c', 'top', 6), chat('solo', null, 7)];
  const byId = out => Object.fromEntries(out.map(e => [e.session.id, e]));

  check('children follow their parent, oldest first, with their level', () => {
    const out = T.familyOrder(sessions, new Set());
    assert.deepEqual(out.map(e => e.session.id), ['top', 'a', 'a1', 'a2', 'b', 'c', 'solo']);
    assert.deepEqual(out.map(e => e.level), [1, 2, 3, 3, 2, 2, 1]);
  });
  check('only a child with a later sibling has the flag', () => {
    const e = byId(T.familyOrder(sessions, new Set()));
    assert.equal(e.top.hasNextSibling, false);
    assert.equal(e.solo.hasNextSibling, false);
    assert.equal(e.a.hasNextSibling, true);
    assert.equal(e.b.hasNextSibling, true);
    assert.equal(e.c.hasNextSibling, false, 'the last child of its parent');
    assert.equal(e.a1.hasNextSibling, true);
    assert.equal(e.a2.hasNextSibling, false);
  });
  check('a folded parent hides its family but keeps the flags', () => {
    const e = byId(T.familyOrder(sessions, new Set(['a'])));
    assert.equal(e.a1.hidden, true);
    assert.equal(e.a.hidden, false);
    assert.equal(e.a1.hasNextSibling, true);
  });
  check('a parent missing from the list stands at the top level with no flag', () => {
    const e = byId(T.familyOrder([chat('x', 'gone', 1), chat('y', 'gone', 2)], new Set()));
    assert.deepEqual([e.x.level, e.y.level, e.x.hasNextSibling, e.y.hasNextSibling], [1, 1, false, false]);
  });
  check('placeRow marks nested rows and the sibling flag', () => {
    const makeRow = () => { const set = new Set(); return { classList: { toggle: (name, on) => (on ? set.add(name) : set.delete(name)), has: name => set.has(name) },
      style: { props: {}, setProperty(k, v) { this.props[k] = v; } }, dataset: {}, hidden: false }; };
    const e = byId(T.familyOrder(sessions, new Set()));
    const a = T.placeRow(makeRow(), e.a), c = T.placeRow(makeRow(), e.c), top = T.placeRow(makeRow(), e.top);
    assert.ok(a.classList.has('is-nested-chat') && a.classList.has('has-next-sibling') && a.style.props['--family-level'] === '1' && a.dataset.parentId === 'top');
    assert.ok(c.classList.has('is-nested-chat') && !c.classList.has('has-next-sibling'));
    assert.ok(!top.classList.has('is-nested-chat') && !top.classList.has('has-next-sibling') && top.style.props['--family-level'] === '0');
  });
  console.log(`PASS: ${passed.length} checks\n - ${passed.join('\n - ')}`);
})().catch(error => { console.error(error); process.exit(1); });
