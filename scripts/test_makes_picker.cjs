// The element picker's door on the host side (Library phase 4b, 2026-12-11): the real static/js/makesBridge.js.
// Run: node scripts/test_makes_picker.cjs   (scripts/test_makes_gallery.py runs it too)
//
//   readPick   takes only pick/hover, pick/select and pick/boxes, each with this frame's nonce, an element path in the
//              picker's own grammar (body>... for an app, svg>... for a diagram) and finite boxes; names and words are
//              cut to size and stripped of control characters. Anything else is null.
//   bridge     hears picks only when it was made with onPick and a nonce, only from its frame's window and channel,
//              and rate limits them; a pick never answers the page.
//   template   the picker's page script parses, and its channel and root are written in as JSON, never raw.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const { readPick, createMakesBridge, pagePicker, PICK_METHODS, newNonce } = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'makesBridge.js')).href);
  assert.deepEqual(PICK_METHODS, ['pick/hover', 'pick/select', 'pick/boxes']);
  const nonce = 'a'.repeat(32);
  const box = { x: 10, y: 20, w: 100, h: 30 };
  const select = { nonce, path: 'body>main:nth-of-type(1)>h1:nth-of-type(1)', name: 'Heading: Tips', box, leaf: true, text: 'Tips', x: 0.25, y: 2 };

  // -- readPick ---------------------------------------------------------------------------------------------------------
  assert.deepEqual(readPick('pick/select', select, { nonce }),
    { type: 'select', path: select.path, box, name: 'Heading: Tips', leaf: true, text: 'Tips', x: 0.25, y: 1, look: null });
  // The part's current look (Tweak starts from it): a browser colour, sizes in bounds, a known alignment; nothing else.
  const look = { color: 'rgb(204, 153, 0)', 'font-size': 36, 'letter-spacing': 1.25, 'border-radius': 4, 'text-align': 'start', extra: 'x' };
  assert.deepEqual(readPick('pick/select', { ...select, look }, { nonce }).look,
    { color: 'rgb(204, 153, 0)', 'font-size': 36, 'letter-spacing': 1.3, 'border-radius': 4, 'text-align': 'left' });
  assert.deepEqual(readPick('pick/select', { ...select, look: { color: 'red;background:url(x)', 'font-size': 1e9, 'letter-spacing': 'x', 'text-align': 'inherit' } }, { nonce }).look,
    { 'font-size': 2000 }, 'a look that is not a plain colour, size or alignment is dropped; a size too big is held to its bound');
  assert.equal(readPick('pick/select', { ...select, nonce: 'b'.repeat(32) }, { nonce }), null, 'a wrong nonce');
  assert.equal(readPick('pick/select', { ...select, nonce: undefined }, { nonce }), null, 'no nonce');
  assert.equal(readPick('pick/select', select, { nonce: 'short' }), null, 'a host with no real nonce hears nothing');
  assert.equal(readPick('pick/select', select, {}), null);
  for (const method of ['pick/mode', 'pick/preview', 'pick/locate', 'storage/set', 'pick/eval', '__proto__'])
    assert.equal(readPick(method, select, { nonce }), null, `${method} is not a pick`);
  for (const bad of ['html>h1', 'body', 'body>h1', 'body>h1:nth-of-type(0)', 'body>H1:nth-of-type(1)', 'body>h1:nth-of-type(1);x', 'body>img:nth-of-type(1) onerror',
    'svg>g:nth-of-type(1)', `body${'>div:nth-of-type(1)'.repeat(41)}`, 42, null])
    assert.equal(readPick('pick/select', { ...select, path: bad }, { nonce }), null, `path ${bad}`);
  assert.ok(readPick('pick/select', { ...select, path: 'svg>g:nth-of-type(1)>linearGradient:nth-of-type(2)' }, { nonce, root: 'svg' }));
  assert.equal(readPick('pick/select', select, { nonce, root: 'svg' }), null, 'a diagram takes only svg paths');
  for (const badBox of [null, {}, { ...box, x: NaN }, { ...box, w: Infinity }, { ...box, h: '30' }, { ...box, w: -1 }].slice(0, 5))
    assert.equal(readPick('pick/select', { ...select, box: badBox }, { nonce }), null, `box ${JSON.stringify(badBox)}`);
  assert.equal(readPick('pick/select', { ...select, box: { ...box, w: -1 } }, { nonce }).box.w, 0, 'a negative size is clamped');
  const long = readPick('pick/select', { ...select, name: `A\u0000b\u001b${'x'.repeat(200)}`, text: 'y'.repeat(5000), leaf: 'yes' }, { nonce });
  assert.equal(long.name.length, 80); assert.ok(!/[\u0000-\u001f]/.test(long.name));
  assert.equal(long.leaf, false, 'leaf is true only when it is true'); assert.equal(long.text, '', 'no words without a leaf');
  assert.deepEqual(readPick('pick/hover', { nonce, path: null }, { nonce }), { type: 'hover', path: null });
  const hover = readPick('pick/hover', { nonce, path: select.path, name: 'Heading', box, text: 'dropped', x: 1 }, { nonce });
  assert.deepEqual(hover, { type: 'hover', path: select.path, box, name: 'Heading' });
  assert.deepEqual(readPick('pick/boxes', { nonce, boxes: [{ path: select.path, box }, { path: 'evil', box }, { path: select.path, box: null }] }, { nonce }),
    { type: 'boxes', boxes: [{ path: select.path, box }] });
  assert.equal(readPick('pick/boxes', { nonce, boxes: Array(201).fill({ path: select.path, box }) }, { nonce }), null);

  // -- the bridge -------------------------------------------------------------------------------------------------------
  let now = 0;
  const sent = [], picks = [];
  const frame = { postMessage: message => sent.push(message) };
  const make = extra => createMakesBridge({ getWindow: () => frame, channel: 'chan1234', clock: () => now, ...extra });
  const msg = (method, params, extra = {}) => ({ source: frame, data: { jsonrpc: '2.0', method, params, channel: 'chan1234', ...extra } });
  const host = make({ onPick: pick => picks.push(pick), pickNonce: nonce });
  await host.handle(msg('pick/select', select));
  assert.equal(picks.length, 1); assert.equal(picks[0].path, select.path);
  assert.equal(sent.length, 0, 'a pick is not answered');
  await host.handle({ ...msg('pick/select', select), source: {} });
  await host.handle(msg('pick/select', select, { channel: 'other123' }));
  await host.handle(msg('pick/select', { ...select, nonce: 'c'.repeat(32) }));
  assert.equal(picks.length, 1, 'another window, channel or nonce is not heard');
  const plain = make({});
  await plain.handle(msg('pick/select', select));
  assert.equal(picks.length, 1, 'a frame not opened for editing hears no picks');
  assert.equal(sent.length, 0, 'and sends nothing back');
  for (let i = 0; i < 700; i++) await host.handle(msg('pick/hover', { nonce, path: null }));
  assert.ok(picks.length <= 601, `picks are rate limited (${picks.length})`);
  now += 11_000;
  await host.handle(msg('pick/select', select));
  assert.equal(picks.at(-1).type, 'select', 'and heard again later');

  // -- the page script --------------------------------------------------------------------------------------------------
  const script = pagePicker('chan1234"+alert(1)+"', 'svg');
  assert.doesNotThrow(() => new Function(script));
  assert.ok(script.includes('C="chan1234alert1"'), 'the channel keeps only its own characters');
  assert.ok(script.includes('R="svg"') && pagePicker('x', 'other').includes('R="body"'));
  assert.ok(!/PICKER-(START|END)|__CHANNEL__|__ROOT__/.test(script));
  assert.match(newNonce(), /^[0-9a-f]{32}$/);
  assert.notEqual(newNonce(), newNonce());
  console.log('PASS: the element picker is heard only from its frame, channel and nonce, with checked paths, boxes and names; its page script is built from data.');
})().catch(error => { console.error(error); process.exit(1); });
