// "Pair the iPhone app" says plainly whether phone notifications work (static/js/iphonePairing.js, host feature
// phone_push_default): on with nothing to set up, off, an admin's own relay, and each phone's own state. The server is
// pretended here, so nothing leaves the window. ui-smoke --pair-notices-only, and the full run.
const assert = require('node:assert/strict');

module.exports = async ({ js, win, waitFor, delay, capture }) => {
  await js(`(async () => {
    const S = window.__relay = { mode: 'default', url: '', puts: [], old: false, phones: ['on', 'not_allowed', 'refused'] };
    const real = window.__realFetch = window.fetch, json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    const view = () => S.old ? { url: S.url } : { url: S.mode === 'own' ? S.url : '', mode: S.mode, default_available: true };
    window.fetch = async (input, init) => {
      const url = new URL(String(input?.url || input), location.origin);
      if (url.pathname === '/api/phone/push/relay') {
        if (init?.method === 'PUT') { const b = JSON.parse(init.body); S.puts.push(b); if (/bad/.test(b.url || '')) return json({ detail: 'The relay address must start with https://' }, 400); S.mode = b.mode; S.url = b.url || ''; }
        return json(view());
      }
      if (url.pathname === '/api/phone/devices') return json({ devices: S.phones.map((n, i) => ({ id: 'p' + i, kind: 'phone', name: ['Alex’s phone', 'Work phone', 'Old phone'][i], model: 'iPhone', created_at: '2026-12-01T10:00:00Z', last_seen_at: '2026-12-01T10:00:00Z', ...(S.old ? {} : { notifications: S.mode === 'off' ? 'off' : n }) })) });
      return real(input, init);
    };
    const { iphonePairing } = await import('/static/js/iphonePairing.js');
    const host = document.createElement('div'); host.id = 'pair-host';
    host.style.cssText = 'position:fixed;inset:0;z-index:99999;overflow:auto;padding:20px;background:var(--bg)';
    document.body.appendChild(host);
    window.__mountPair = () => host.replaceChildren(...iphonePairing({ ready: true, address: 'https://kairos.example' }));
    __mountPair();
  })()`);
  const text = "document.getElementById('pair-host').textContent.replace(/\\s+/g, ' ')";
  const sw = "document.querySelector('#pair-host [role=switch]')";
  const input = "document.querySelector('#pair-host input[type=url]')";
  const save = "[...document.querySelectorAll('#pair-host button')].find(b => b.textContent === 'Save')";
  await waitFor(`!!${sw} && /Work phone/.test(${text})`);
  let words = await js(text);
  for (const line of [/On, with nothing to set up here/, /Notifications are on\./, /open Kairos on the phone, then You, Notifications/, /the relay did not accept this phone/, /the chat's title/])
    assert.match(words, line);
  assert.equal(await js(`${sw}.getAttribute('aria-checked')`), 'true');
  assert.equal(await js(`${input}.value`), '', 'nothing to type');
  for (const [label, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]]) {
    win.setContentSize(width, height); await delay(150);
    assert.ok(await js("[...document.querySelectorAll('#pair-host, #pair-host .set-row')].every(n => n.scrollWidth <= n.clientWidth + 1)"), label + ' fits');
    await capture(label + '-pair-notices');
  }
  win.setContentSize(1440, 900); await delay(150);
  // Off is a choice, and every phone says so.
  await js(`${sw}.focus(); ${sw}.click()`);
  await waitFor(`${sw}.getAttribute('aria-checked') === 'false' && /Notifications are off for this Kairos/.test(${text})`);
  assert.deepEqual(await js('__relay.puts.at(-1)'), { mode: 'off' });
  assert.ok(await js(`document.activeElement === ${sw}`), 'the switch keeps the keyboard');
  assert.doesNotMatch(await js(text), /Notifications are on\./);
  await js(`${sw}.click()`);
  await waitFor(`${sw}.getAttribute('aria-checked') === 'true'`);
  assert.deepEqual(await js('__relay.puts.at(-1)'), { mode: 'default' });
  // Their own relay: a refused address changes nothing and stays typed; a good one is kept through off and on.
  await js(`${input}.value = 'http://bad.example'; ${save}.click()`);
  await waitFor(`__relay.puts.at(-1).url === 'http://bad.example' && !${save}.disabled`);
  assert.equal(await js(`${input}.value`), 'http://bad.example');
  assert.equal(await js('__relay.mode'), 'default');
  await js(`${input}.value = 'https://relay.example'; ${save}.click()`);
  await waitFor(`/On, through your own relay/.test(${text})`);
  await js(`${sw}.click()`); await waitFor(`${sw}.getAttribute('aria-checked') === 'false'`);
  await js(`${sw}.click()`); await waitFor(`${sw}.getAttribute('aria-checked') === 'true'`);
  assert.deepEqual(await js('__relay.puts.at(-1)'), { mode: 'own', url: 'https://relay.example' });
  await js(`${input}.value = ''; ${save}.click()`);
  await waitFor(`/On, with nothing to set up here/.test(${text})`);
  // Feature off: the page is what it was, an address to type and no word on notifications beside a phone.
  await delay(1500);   // past api.js SHARE_MS, so the page reads the phones again instead of reusing the last answer
  await js("__relay.old = true; __relay.url = ''; __mountPair()");
  await waitFor(`/Work phone/.test(${text})`);
  assert.equal(await js(`!!${sw}`), false);
  words = await js(text);
  assert.match(words, /Leave it empty and no phone notifications are sent/); assert.doesNotMatch(words, /Notifications are on/);
  await js("window.fetch = window.__realFetch; document.getElementById('pair-host').remove()");
};
