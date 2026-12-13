// An exported app's window.kairos.storage (fix/makes-export-storage, 2026-12-01): the real static/js/makesExportStorage.js,
// run in a bare page context with a stand-in localStorage. Run: node scripts/test_makes_export_storage.cjs
// (scripts/test_makes_gallery.py runs it too; scripts/makes-gallery-checks.cjs opens a real exported file from disk).
//
//   kept      a value set in one page load is there after a reload (a new context on the same localStorage)
//   per make  another make's export (another namespace) sees nothing; one localStorage entry per make
//   limits    the same as in Kairos: 5 MB counted as compact UTF-8 JSON, 1000 keys, keys 1-200 characters, 32 deep,
//             1 MB per call, plain data only; a refused call saves nothing
//   fail soft private mode (localStorage throws), a browser that refuses every write, a full browser store, and an
//             entry that is not this app's JSON: memory for the visit, a console warning, never a crash or an overwrite
//   tabs      another tab's change arrives through the storage event
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

// Values made in the page's context have its own Object and Array, so they are compared as JSON.
const same = (actual, expected, message) => assert.deepStrictEqual(actual === undefined ? actual : JSON.parse(JSON.stringify(actual)), expected, message);
const QUOTA = 5 * 1024 * 1024;
const LIMITS = { quota: QUOTA, maxKeys: 1000, keyChars: 200, maxDepth: 32, maxMessage: 1_000_000 };

function fakeStorage({ refuse = null, capacity = Infinity } = {}) {
  const map = new Map();
  const size = () => [...map].reduce((n, [k, v]) => n + k.length + v.length, 0);
  return {
    map,
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem(k, v) {
      if (refuse) { const e = new Error('refused'); e.name = refuse; throw e; }
      const before = map.get(k);
      map.set(k, String(v));
      if (size() > capacity) { if (before === undefined) map.delete(k); else map.set(k, before); const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; }
    },
    removeItem: k => { map.delete(k); },
    get length() { return map.size; },
  };
}

(async () => {
  const { exportShim } = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'makesExportStorage.js')).href);
  // One page load: a fresh window running the shim. `storage` is the browser's localStorage (shared across loads),
  // or a function that throws (private mode / blocked).
  function page(ns, storage, { encoder = true } = {}) {
    const warnings = [];
    const listeners = {};
    const window = { addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); } };
    Object.defineProperty(window, 'localStorage', { get() { if (typeof storage === 'function') return storage(); return storage; } });
    const context = { window, console: { warn: t => warnings.push(String(t)) }, JSON, Promise, Object, Array, Error, Math, String, unescape, encodeURIComponent };
    if (encoder) context.TextEncoder = TextEncoder;
    vm.createContext(context);
    vm.runInContext(exportShim({ ns, ...LIMITS }), context);
    return { kairos: window.kairos, warnings, fire: event => (listeners.storage || []).forEach(fn => fn(event)) };
  }
  const NS = 'kairos-make:0123456789abcdef';

  // -- kept across a reload --------------------------------------------------------------------------------------------
  const ls = fakeStorage();
  let p = page(NS, ls);
  same(p.warnings, [], 'no warning when storage works');
  same(Object.keys(p.kairos).sort(), ['open', 'send', 'storage', 'theme']);
  assert.ok(Object.isFrozen(p.kairos.storage));
  assert.equal(await p.kairos.storage.get('notes'), null, 'empty at first: nothing is seeded');
  same(await p.kairos.storage.set('notes', { text: 'Buy milk', n: 2 }), { ok: true, used: 35, quota: QUOTA });
  const stored = { text: 'Buy milk', n: 2 };
  const got = await p.kairos.storage.get('notes');
  same(got, stored);
  got.text = 'changed'; same(await p.kairos.storage.get('notes'), stored, 'a read is a copy');
  p = page(NS, ls);                                                    // reload
  same(await p.kairos.storage.get('notes'), stored, 'the value survives a reload');
  same([...ls.map.keys()], [NS], 'one localStorage entry, the make\'s own (the probe is removed)');
  assert.equal(ls.map.get(NS), '{"notes":{"text":"Buy milk","n":2}}', 'kept as compact JSON');
  await p.kairos.storage.set('a', 1);
  same(await p.kairos.storage.keys(), ['a', 'notes']);
  same(await p.kairos.storage.remove('a'), { ok: true, used: 35, quota: QUOTA });
  same(await p.kairos.storage.keys(), ['notes']);
  assert.equal(await p.kairos.storage.set('u', undefined).then(() => p.kairos.storage.get('u')), null, 'undefined is kept as null, as in Kairos');
  await p.kairos.storage.remove('u');

  // -- per make --------------------------------------------------------------------------------------------------------
  const other = page('kairos-make:fedcba9876543210', ls);
  assert.equal(await other.kairos.storage.get('notes'), null, 'another make does not see it');
  await other.kairos.storage.set('notes', 'mine');
  same(await page(NS, ls).kairos.storage.get('notes'), stored, 'and cannot change it');

  // -- bytes counted as UTF-8, as the server counts them ---------------------------------------------------------------
  const utf = page('kairos-make:utf', fakeStorage());
  assert.equal((await utf.kairos.storage.set('a', 'é')).used, 10, '{"a":"é"} is 10 bytes');
  const noEncoder = page('kairos-make:utf2', fakeStorage(), { encoder: false });
  assert.equal((await noEncoder.kairos.storage.set('a', 'é')).used, 10, 'the same without TextEncoder');

  // -- the 5 MB quota --------------------------------------------------------------------------------------------------
  const big = 'x'.repeat(900000);
  const qls = fakeStorage();
  let q = page(NS, qls);
  const steps = [];
  for (let i = 0; i < 6; i++) { try { await q.kairos.storage.set('big' + i, big); steps.push('ok'); } catch (e) { steps.push('refused: ' + e.message); } }
  same(steps.slice(0, 5), ['ok', 'ok', 'ok', 'ok', 'ok']);
  assert.equal(steps[5], "refused: This app's storage is full (5 MB per app). Remove something first.");
  const kept = qls.map.get(NS);
  assert.ok(!kept.includes('big5'), 'the refused write saved nothing');
  q = page(NS, qls);
  same(await q.kairos.storage.keys(), ['big0', 'big1', 'big2', 'big3', 'big4'], 'after a reload the earlier writes are all there');
  assert.equal((await q.kairos.storage.get('big4')).length, 900000);
  await assert.rejects(q.kairos.storage.set('big5', big), /5 MB/, 'still full after a reload');
  assert.ok((await q.kairos.storage.remove('big0')).ok);
  assert.ok((await q.kairos.storage.set('big5', big)).ok, 'freeing room works');
  // Right at the edge: exactly 5 MB is allowed, one byte more is not.
  // One key per chunk, sized so the whole map is QUOTA bytes.
  const chunk = 999000;
  const e2 = page('kairos-make:edge', fakeStorage());
  const fill = [];
  let used = 2;                                                        // {}
  for (let i = 0; ; i++) {
    const k = 'k' + i, cost = (i ? 1 : 0) + k.length + 5;            // ,"k":"..."
    const room = QUOTA - used - cost;
    if (room <= 0) break;
    const n = Math.min(chunk, room);
    fill.push([k, n]); used += cost + n;
    if (n < chunk) break;
  }
  for (const [k, n] of fill) await e2.kairos.storage.set(k, 'y'.repeat(n));
  assert.equal((await e2.kairos.storage.set(fill.at(-1)[0], 'y'.repeat(fill.at(-1)[1]))).used, QUOTA, 'exactly 5 MB is allowed');
  await assert.rejects(e2.kairos.storage.set(fill.at(-1)[0], 'y'.repeat(fill.at(-1)[1] + 1)), /5 MB/, 'one byte more is not');

  // -- the other limits, each refusing with Kairos's own words and saving nothing --------------------------------------
  const lls = fakeStorage();
  const l = page(NS, lls).kairos.storage;
  for (const k of ['', 'k'.repeat(201), 'a\u0000b']) {
    await assert.rejects(l.set(k, 1), /A storage key is text, 1 to 200 characters\./, JSON.stringify(k));
    await assert.rejects(l.get(k), /A storage key is text/);
    await assert.rejects(l.remove(k), /A storage key is text/);
  }
  assert.ok((await l.set('k'.repeat(200), 1)).ok, 'a 200-character key is fine');
  await assert.rejects(l.set('f', () => 1), /plain data/);
  await assert.rejects(l.set('big', 'z'.repeat(1_000_001)), /That message is too large\./);
  let deep = 0; for (let i = 0; i < 32; i++) deep = [deep];
  assert.ok((await l.set('deep', deep)).ok, '32 deep is fine');
  await assert.rejects(l.set('deeper', [deep]), /at most 32 deep/);
  await l.clear();
  assert.equal(lls.map.has(NS), false, 'clear removes the entry');
  for (let i = 0; i < 1000; i++) await l.set('n' + i, i);
  await assert.rejects(l.set('one more', 1), /An app keeps at most 1000 keys\./);
  assert.ok((await l.set('n5', 'replaced')).ok, 'replacing a key at the limit is fine');
  same(await l.clear(), { ok: true, used: 0, quota: QUOTA });

  // -- fail soft -------------------------------------------------------------------------------------------------------
  // Private mode or blocked site data: reading localStorage throws.
  const blocked = page(NS, () => { const e = new Error('denied'); e.name = 'SecurityError'; throw e; });
  assert.equal(blocked.warnings.length, 1);
  assert.match(blocked.warnings[0], /^kairos\.storage: this browser will not keep data for this file \(SecurityError\).*until the page is closed/);
  assert.ok((await blocked.kairos.storage.set('notes', stored)).ok, 'still works, in memory');
  same(await blocked.kairos.storage.get('notes'), stored);
  // A browser that refuses every write (old Safari private mode: a zero quota).
  const zls = fakeStorage({ refuse: 'QuotaExceededError' });
  const zero = page(NS, zls);
  assert.match(zero.warnings[0], /will not keep data for this file \(QuotaExceededError\)/);
  assert.ok((await zero.kairos.storage.set('notes', stored)).ok, 'memory for the visit');
  assert.equal(zls.map.size, 0);
  // The browser's store fills up later (every local file can share it): the write is refused, nothing changes.
  const fls = fakeStorage({ capacity: 200 });
  const full = page(NS, fls);
  same(full.warnings, []);
  assert.ok((await full.kairos.storage.set('a', 'short')).ok);
  await assert.rejects(full.kairos.storage.set('b', 'w'.repeat(300)), /^Error: The browser would not keep that \(QuotaExceededError\).*Nothing was saved\.$/);
  same(await full.kairos.storage.keys(), ['a'], 'memory matches what was kept');
  assert.equal(fls.map.get(NS), '{"a":"short"}');
  // An entry that is not this app's JSON is left exactly as it is.
  for (const junk of ['not json', '[1,2]', 'null', '"text"']) {
    const jls = fakeStorage(); jls.map.set(NS, junk);
    const j = page(NS, jls);
    assert.match(j.warnings[0], /could not be read, so it is left as it is/, junk);
    assert.ok((await j.kairos.storage.set('x', 1)).ok);
    assert.equal(jls.map.get(NS), junk, `never overwritten: ${junk}`);
  }

  // -- another tab -------------------------------------------------------------------------------------------------
  const tls = fakeStorage();
  const tab1 = page(NS, tls), tab2 = page(NS, tls);
  await tab1.kairos.storage.set('shared', 1);
  assert.equal(await tab2.kairos.storage.get('shared'), null, 'before the event');
  tab2.fire({ key: NS });
  assert.equal(await tab2.kairos.storage.get('shared'), 1, 'the storage event brings the other tab\'s change');
  tab2.fire({ key: 'kairos-make:someone-else' });
  await tab2.kairos.storage.set('two', 2);
  same(JSON.parse(tls.map.get(NS)), { shared: 1, two: 2 }, 'and its next write keeps it');

  console.log('PASS makes export storage');
})().catch(error => { console.error(error); process.exit(1); });
