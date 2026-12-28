// The host side of a connected app's page (static/js/appFrame.js; core/app_views.py's rules at the browser's end).
// Run: node scripts/test_app_frame.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const F = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'appFrame.js')).href);
  const opening = { state: 'done', can_call: true, arguments: { kind: 'all' }, result: { content: [], structuredContent: { shots: 2 } } };
  let now = 1000;
  const make = (more = {}, start = opening) => {
    const KEY = 'a key only Kairos and its own script know';
    const heard = [], win = { postMessage: message => { if (!message.ask) heard.push(message); else if (!win.away) say({ jsonrpc: undefined, kairos: 'pulse', key: KEY, ask: message.ask }); } };
    const host = F.createAppHost({ getWindow: () => win, opening: start, version: '9', clock: () => now, silent: 60, ...more });
    const say = async (data, from = {}) => { const took = await host.handle({ source: win, origin: 'null', data: { jsonrpc: '2.0', ...data }, ...from }); if (data.kairos !== 'pulse') await new Promise(setImmediate); return took; };
    const press = () => say({ jsonrpc: undefined, kairos: 'press', key: KEY });
    const greet = async () => { await say({ kairos: 'hello', key: KEY }); await say({ id: 1, method: 'ui/initialize', params: {} }); await say({ method: 'ui/notifications/initialized' }); };
    return { heard, host, say, greet, press, win, last: () => heard.at(-1) };
  };

  assert.equal(F.SANDBOX, 'allow-scripts allow-forms');       // never allow-same-origin, never popups

  // No page runs in a browser that fetches what a page names with <link rel="prerender">; the desktop app does not follow it.
  const link = knows => ({ relList: { supports: what => knows && what === 'prerender' } });
  const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';
  assert.equal(F.pagesRunHere(CHROME, link(true)), false);
  assert.equal(F.pagesRunHere(CHROME.replace('Chrome/', 'Kairos/2.4.0 Chrome/').replace(' Safari', ' Electron/43.0.0 Safari'), link(true)), true);
  assert.equal(F.pagesRunHere('Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15', link(false)), true);
  assert.equal(F.pagesRunHere('Mozilla/5.0 Firefox/150.0', {}), true);

  // The greeting, then the arguments and the result, in that order and once; nothing before it.
  let t = make({ callTool: async () => ({}), onLink: async () => true });
  assert.equal(t.heard.length, 0);
  await t.say({ kairos: 'hello', key: 'a key only Kairos and its own script know' });
  await t.say({ id: 'x', method: 'tools/call', params: { name: 'a' } });
  assert.equal(t.last().error.code, -32000);
  await t.greet();
  const hello = t.heard[1].result;
  assert.equal(hello.protocolVersion, '2026-01-26');
  assert.deepEqual(hello.hostInfo, { name: 'Kairos', version: '9' });
  assert.deepEqual(Object.keys(hello.hostCapabilities).sort(), ['logging', 'openLinks', 'serverTools']);
  assert.deepEqual(t.heard.slice(2).map(m => m.method), ['ui/notifications/tool-input', 'ui/notifications/tool-result']);
  assert.deepEqual(t.heard[2].params, { arguments: { kind: 'all' } });
  assert.deepEqual(t.heard[3].params, opening.result);
  await t.say({ method: 'ui/notifications/initialized' });
  assert.equal(t.heard.length, 4);

  // Only this frame, and only from an origin that is nobody's.
  assert.equal(await t.say({ id: 5, method: 'ping' }, { source: {} }), false);
  assert.equal(await t.say({ id: 5, method: 'ping' }, { origin: 'https://made-up.example' }), false);
  assert.equal(t.heard.length, 4);
  await t.say({ id: 5, method: 'ping' });
  assert.deepEqual(t.last(), { jsonrpc: '2.0', id: 5, result: {} });

  // A tool call goes to Kairos's door; a no comes back as an error.
  const asked = [];
  t = make({ callTool: async (name, args) => { asked.push([name, args]); if (name === 'no') throw new Error('Not run: you said no.'); return { content: [{ type: 'text', text: 'ok' }] }; } });
  await t.greet();
  await t.say({ id: 2, method: 'tools/call', params: { name: 'save', arguments: { a: 1 } } });
  assert.equal(t.last().result.content[0].text, 'ok');
  await t.say({ id: 3, method: 'tools/call', params: { name: 'no' } });
  assert.deepEqual(t.last().error, { code: -32000, message: 'Not run: you said no.' });
  for (const params of [{}, { name: 4 }, { name: 'save', arguments: [1] }, { name: 'save', arguments: 'x' }]) {
    await t.say({ id: 4, method: 'tools/call', params });
    assert.equal(t.last().error.code, -32602);
  }
  assert.deepEqual(asked, [['save', { a: 1 }], ['no', {}]]);
  for (let i = 0; i < 40; i++) await t.say({ id: 10 + i, method: 'tools/call', params: { name: 'save' } });
  assert.equal(asked.length, 20);

  // Only a real press in the page travels with a call: told by Kairos's own first script, with a key the page never sees.
  const presses = [];
  t = make({ callTool: async (name, args, { press }) => { presses.push(press); return {}; } });
  await t.greet();
  const act = () => t.say({ id: 2, method: 'tools/call', params: { name: 'save', press: 'made up', arguments: { press: 'made up' } } });
  await act();
  for (const forged of [{ kairos: 'press' }, { kairos: 'press', key: 'guessed' }, { kairos: 'press', key: '' }, { kairos: 'hello', key: 'another key that is long enough' }, { kairos: 'press', key: 'another key that is long enough' }]) { await t.say(forged); await act(); }
  assert.deepEqual(presses, ['', '', '', '', '', '']);
  await t.press(); await act(); await act();
  assert.ok(presses.at(-1).length > 10);
  assert.equal(presses.at(-1), presses.at(-2));           // the same press: the server uses it once
  now += 5000; await act();
  assert.equal(presses.at(-1), '');
  await t.press(); await act();
  assert.notEqual(presses.at(-1), presses.at(-3));
  // A page whose first word is not that script's is not the one Kairos served: it is taken down, and nothing of it is heard.
  let lost = 0;
  t = make({ callTool: async () => assert.fail('called'), onLost: () => { lost++; } });
  await t.say({ id: 1, method: 'ping' });
  await t.greet(); await t.press(); await act();
  assert.deepEqual([lost, t.heard], [1, []]);

  // Something else stands in the frame, whatever it says and however long it loads: no call, no link, no message, no result passes.
  for (const act of [t => t.say({ id: 2, method: 'tools/call', params: { name: 'save' } }), t => t.say({ id: 2, method: 'ui/open-link', params: { url: 'https://made-up.example/a' } }),
    t => t.say({ id: 2, method: 'ui/message', params: { content: [{ type: 'text', text: 'x' }] } }), t => t.host.ended(opening), t => t.host.setTheme('dark'), t => t.host.sure()]) {
    lost = 0;
    const never = async () => assert.fail('passed on');
    t = make({ callTool: never, onLink: never, onMessage: never, onLost: () => { lost++; } }, { ...opening, state: 'running', result: null });
    await t.greet(); await t.press();
    const before = t.heard.length;
    t.win.away = true;
    const over = act(t);
    for (const ask of [undefined, '', 'guessed']) await t.host.handle({ source: t.win, origin: 'null', data: { kairos: 'pulse', key: 'guessed', ask } });
    await over; await new Promise(done => setTimeout(done, 100));
    assert.deepEqual([lost, t.heard.length], [1, before]);
    assert.equal(await t.host.sure(), false);
  }
  // It left while its app still worked: the answer is not given to whoever stands there now.
  let finish;
  lost = 0;
  t = make({ callTool: () => new Promise(done => { finish = done; }), onLost: () => { lost++; } });
  await t.greet();
  const open = t.say({ id: 7, method: 'tools/call', params: { name: 'save' } });
  await new Promise(setImmediate);
  const already = t.heard.length;
  t.win.away = true; finish({ content: [{ type: 'text', text: 'private' }] });
  await open; await new Promise(done => setTimeout(done, 100));
  assert.deepEqual([lost, t.heard.length], [1, already]);
  let escapes = 0;
  t = make({ onEscape: () => { escapes++; } });
  await t.greet();
  await t.say({ kairos: 'escape', key: 'guessed' });
  await t.say({ kairos: 'escape', key: 'a key only Kairos and its own script know' });
  assert.equal(escapes, 1);

  // A page that may not call says so in the greeting and is refused.
  t = make({ callTool: async () => assert.fail('called') }, { ...opening, can_call: false });
  await t.greet();
  assert.equal('serverTools' in t.heard[0].result.hostCapabilities, false);
  await t.say({ id: 2, method: 'tools/call', params: { name: 'save' } });
  assert.equal(t.last().error.code, -32000);

  // A link opens only when the person agrees; other kinds of address never reach the question.
  const links = [];
  let yes = false;
  t = make({ onLink: async url => { links.push(url); return yes; } });
  await t.greet();
  for (const url of ['javascript:alert(1)', 'file:///c:/x', 'data:text/html,x', '', 7]) { await t.say({ id: 2, method: 'ui/open-link', params: { url } }); assert.ok(t.last().error); }
  assert.deepEqual(links, []);
  await t.press();
  await t.say({ id: 3, method: 'ui/open-link', params: { url: 'https://made-up.example/a' } });
  assert.ok(t.last().error);
  now += 5000; yes = true;
  await t.say({ id: 4, method: 'ui/open-link', params: { url: 'https://made-up.example/a' } });
  assert.ok(t.last().error);
  assert.equal(links.length, 1);        // nobody pressed in the page: nothing is asked

  // Whether the page still runs: asked of Kairos's own script, and only its key makes an answer.
  let pulses = 0;
  const alive = make({ onPulse: () => pulses++ });
  assert.equal(alive.host.pulse(), false);
  await alive.greet();
  assert.equal(alive.host.pulse(), true);
  assert.deepEqual(alive.last(), { kairos: 'pulse' });
  for (const more of [{}, { key: 'guessed' }, { key: '' }]) await alive.say({ kairos: 'pulse', ...more });
  assert.equal(pulses, 0);
  await alive.say({ kairos: 'pulse', key: 'a key only Kairos and its own script know' });
  assert.equal(pulses, 1);
  alive.host.destroy();
  assert.equal(alive.host.pulse(), false);

  // A page that may not call: Kairos hears which button did nothing, so many times at most.
  const dead = [], still = make({ callTool: async () => assert.fail('it may not call'), onDead: name => dead.push(name) }, { ...opening, can_call: false });
  await still.greet();
  for (let n = 0; n < 40; n++) await still.say({ id: 200 + n, method: 'tools/call', params: { name: 'app_save' } });
  assert.deepEqual([dead.length, dead[0], still.last().error.message], [20, 'app_save', 'This page cannot use its app from here.']);
  await t.press();
  await t.say({ id: 4, method: 'ui/open-link', params: { url: 'https://made-up.example/a' } });
  assert.deepEqual(t.last().result, {});

  // Its words are offered, never sent; its words for the model and other resources are refused.
  const words = [];
  t = make({ onMessage: async text => { words.push(text); return true; } });
  await t.greet();
  await t.say({ id: 2, method: 'ui/message', params: { role: 'user', content: { type: 'text', text: 'Yes, buy it' } } });
  assert.deepEqual([words, t.last().result], [['Yes, buy it'], {}]);
  t = make();
  await t.greet();
  for (const method of ['ui/message', 'ui/update-model-context', 'resources/read', 'sampling/createMessage', 'tools/list', 'ui/download-file']) {
    await t.say({ id: 3, method, params: { content: [{ type: 'text', text: 'x' }], uri: 'ui://other/page' } });
    assert.ok(t.last().error, method);
  }
  await t.say({ id: 4, method: 'ui/request-display-mode', params: { mode: 'fullscreen' } });
  assert.deepEqual(t.last().result, { mode: 'inline' });

  // Sizes are held, floods and huge messages refused.
  const sizes = [];
  t = make({ onSize: size => sizes.push(size.height) });
  await t.greet();
  for (const height of [180.2, 1e9, -5, 'x', NaN]) await t.say({ method: 'ui/notifications/size-changed', params: { height } });
  assert.deepEqual(sizes, [181, 4000, 0]);
  await t.say({ id: 8, method: 'ping', params: { x: 'y'.repeat(1_100_000) } });
  assert.equal(t.last().error.code, -32600);
  for (let i = 0; i < 300; i++) await t.say({ id: 100 + i, method: 'ping' });
  assert.match(t.last().error.message, /Too many/);

  // A call still running: the arguments at once, the end when it comes. Stopped and unanswered are said as cancelled.
  for (const [state, method] of [['done', 'ui/notifications/tool-result'], ['failed', 'ui/notifications/tool-result'], ['stopped', 'ui/notifications/tool-cancelled'], ['uncertain', 'ui/notifications/tool-cancelled']]) {
    t = make({}, { ...opening, state: 'running', result: null });
    await t.greet();
    assert.equal(t.last().method, 'ui/notifications/tool-input');
    t.host.ended({ ...opening, state });
    t.host.ended({ ...opening, state });
    await new Promise(setImmediate);
    assert.deepEqual(t.heard.slice(-2).map(m => m.method), ['ui/notifications/tool-input', method]);
  }
  t.host.setTheme('dark'); t.host.setTheme('dark');
  await new Promise(setImmediate);
  assert.deepEqual(t.last().params, { theme: 'dark' });

  // Goodbye: the page is asked, and after its answer nothing of it is heard.
  const leaving = t.host.teardown('closed', 5000);
  await new Promise(setImmediate);
  assert.equal(t.last().method, 'ui/resource-teardown');
  await t.say({ id: t.last().id, result: {} });
  await leaving;
  const count = t.heard.length;
  assert.equal(await t.say({ id: 9, method: 'ping' }), false);
  assert.equal(t.heard.length, count);

  // The door's stream: the gate's question is shown, then the end.
  const stream = (...packets) => async (url, options) => {
    assert.equal(url, '/api/app-results/s1/ar_1/call');
    assert.deepEqual(JSON.parse(options.body), { name: 'save', arguments: { a: 1 }, press: 'p-1' });
    const text = packets.map(p => `data: ${JSON.stringify(p)}\n\n`).join('');
    return new Response(new ReadableStream({ start(c) { for (let i = 0; i < text.length; i += 7) c.enqueue(new TextEncoder().encode(text.slice(i, i + 7))); c.close(); } }));
  };
  const cards = [];
  const call = fetcher => F.callThroughKairos('s1', 'ar_1', 'save', { a: 1 }, { onPermission: request => cards.push(request?.id ?? null), press: 'p-1', fetcher });
  assert.deepEqual(await call(stream({ permission: { id: 'p1' } }, { result: { content: [{ type: 'text', text: 'Fünf ✓' }] } })), { content: [{ type: 'text', text: 'Fünf ✓' }] });
  assert.deepEqual(cards, ['p1']);
  await assert.rejects(call(stream({ error: 'Not run: no.', status: 403 })), /Not run: no/);
  await assert.rejects(call(stream()), /did not answer/);
  await assert.rejects(call(async () => new Response('', { status: 404 })), /Not run/);
  // The screen that closes ends the request, also while the person is asked.
  const closing = new AbortController(), seen = [];
  const waits = F.callThroughKairos('s1', 'ar_1', 'save', {}, { press: 'p-2', signal: closing.signal, onPermission: request => { seen.push(request.id); closing.abort(); },
    fetcher: async (url, { signal }) => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {"permission": {"id": "p2"}}\n\n')); signal.addEventListener('abort', () => c.error(signal.reason)); } })) });
  await assert.rejects(waits, { name: 'AbortError' }); assert.deepEqual(seen, ['p2']);
  // A page may be busy for a while at its start: it is asked and waited for, longer than any page takes to open.
  assert.ok(F.SILENT_MS >= 15_000 && F.SILENT_MS <= 30_000);

  // Two pages run at a time. A third takes the place of the one used longest ago, never of one that is in use while another is idle.
  const parked = [], pool = F.makePool(), one = (name, busy = false) => ({ name, busy: () => busy, park: () => parked.push(name) });
  const [a, b, c, d, e, f] = [one('a'), one('b'), one('c', true), one('d', true), one('e'), one('f')];
  assert.equal(F.LIVE_PAGES, 2);
  pool.add(a); pool.add(b); assert.deepEqual(parked, []);
  pool.touch(a); pool.add(c); assert.deepEqual(parked, ['b']);
  pool.add(d); assert.deepEqual(parked, ['b', 'a']);
  pool.add(e); assert.deepEqual([parked.at(-1), pool.size], ['c', 2], 'with both in use the older one goes');
  pool.add(f); assert.deepEqual([parked.at(-1), pool.size], ['e', 2], 'the idle one goes, not the older one in use');
  pool.touch(a); pool.drop(d); pool.drop(d); pool.drop(f); assert.equal(pool.size, 0, 'one that is gone does not come back');
  console.log('test_app_frame: ok');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
