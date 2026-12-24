// Home's rotating words (static/js/homeWords.js): a pick is always in the list, never the last one again, every line can
// come up, and the greeting follows the clock. node scripts/test_home_words.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const m = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'homeWords.js')).href);
  const store = () => { const data = new Map(); return { getItem: k => data.has(k) ? data.get(k) : null, setItem: (k, v) => data.set(k, String(v)) }; };

  // pickIndex: in range, skips `last`, reaches every other index.
  for (const length of [2, 3, 16, 18]) {
    for (let last = -1; last < length; last++) {
      const reached = new Set();
      for (let i = 0; i < 400; i++) {
        const at = m.pickIndex(length, last, i / 400);
        assert.ok(at >= 0 && at < length, `in range (${length}, ${last}): ${at}`);
        assert.notEqual(at, last, `never the last one (${length})`);
        reached.add(at);
      }
      assert.equal(reached.size, last >= 0 ? length - 1 : length, `every other line can come up (${length}, ${last})`);
    }
  }
  assert.equal(m.pickIndex(1, 0, 0.5), 0, 'a one-line list keeps its line');

  // nextLine: remembered per list, so two openings in a row differ.
  const s = store();
  let previous = null;
  for (let i = 0; i < 50; i++) {
    const line = m.nextLine(m.HOME_PLACEHOLDERS, 'p', { storage: s, random: Math.random() });
    assert.ok(m.HOME_PLACEHOLDERS.includes(line));
    assert.notEqual(line, previous, 'two openings in a row never show the same placeholder');
    previous = line;
  }
  // A storage that throws still gives a line.
  const broken = { getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); } };
  assert.ok(m.HOME_HEADINGS.includes(m.nextLine(m.HOME_HEADINGS.filter(h => h !== '{greeting}'), 'h', { storage: broken })));

  // The {greeting} heading follows the time of day.
  const at = hour => new Date(2026, 11, 18, hour);
  assert.equal(m.greeting(at(3)), 'Up late?'); assert.equal(m.greeting(at(9)), 'Good morning');
  assert.equal(m.greeting(at(14)), 'Good afternoon'); assert.equal(m.greeting(at(20)), 'Good evening');
  const g = m.HOME_HEADINGS.indexOf('{greeting}');
  const s2 = store(); s2.setItem('h', '-1');
  const pickG = m.nextLine(m.HOME_HEADINGS, 'h', { storage: s2, random: (g + 0.5) / m.HOME_HEADINGS.length, date: at(20) });
  assert.equal(pickG, 'Good evening', 'the greeting line is drawn as the time of day');

  // The lists: 15 to 20 lines each, David's examples in, the first heading is today's one.
  assert.ok(m.HOME_HEADINGS.length >= 15 && m.HOME_HEADINGS.length <= 20);
  assert.ok(m.HOME_PLACEHOLDERS.length >= 15 && m.HOME_PLACEHOLDERS.length <= 20);
  assert.equal(new Set(m.HOME_HEADINGS).size, m.HOME_HEADINGS.length, 'no heading twice');
  assert.equal(new Set(m.HOME_PLACEHOLDERS).size, m.HOME_PLACEHOLDERS.length, 'no placeholder twice');
  for (const line of ['Create anything you want', "Wake up, daddy's home", 'Ask, build, or describe a change…']) assert.ok(m.HOME_PLACEHOLDERS.includes(line), line);
  console.log('test_home_words: ok');
})().catch(error => { console.error(error); process.exit(1); });
