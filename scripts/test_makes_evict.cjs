// Which hidden makes give up their viewer (2.4.0 Chats item 5B): node scripts/test_makes_evict.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
(async () => {
  const M = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'makesEvictModel.js')).href);
  const t = (id, shownAt, extra = {}) => ({ id, expensive: true, active: false, evicted: false, shownAt, ...extra });
  const now = 100_000;
  assert.deepEqual(M.evictions([t('a', 10_000), t('b', 20_000), t('c', 30_000), t('d', 99_000, { active: true })], now), ['b', 'a'], 'the newest hidden app stays; older ones go');
  assert.deepEqual(M.evictions([t('a', 95_000), t('b', 96_000)], now), [], 'a hidden app shown moments ago is kept');
  assert.deepEqual(M.evictions([t('a', 1, { expensive: false }), t('b', 2, { expensive: false })], now), [], 'documents and code are cheap and stay');
  assert.deepEqual(M.evictions([t('a', 1, { evicted: true }), t('b', 2)], now), [], 'one already let go is not counted again');
  assert.equal(M.thumbFor('abc', 3), '/api/makes/abc/thumb?v=3');
  console.log('PASS 5 checks');
})().catch(e => { console.error(e); process.exit(1); });
