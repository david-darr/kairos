// "This message is too big for what is left in this chat", over the prompt bar (static/js/chatFitCard.js; host feature fit_offer),
// with made-up answers through the page's real api(). `ui-smoke.cjs --chat-fit-only`:
//   off       one ask, a 404, and the message goes as today; none is asked again
//   card      the words stay in the box, nothing is sent; Escape, Enter's second ask, and changing the words close it
//   parts     go in order, each when the last reply is done; the rest wait in the queue, ahead of what waited there
//   pick      only the ticked references go
//   whole     goes as it was written
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function checkChatFit({ js, win, waitFor, delay, navigate, demoState, output, writes }) {
  const appearance = await js("import('/static/js/appearance.js').then(m => { const a = m.getAppearance(); return { mode: a.mode, color: a.color }; })");
  const look = async value => { await js(`import('/static/js/appearance.js').then(m => { m.updateAppearance(${JSON.stringify(value)}); return true; })`); await delay(300); };
  const shot = async name => { await delay(300); fs.writeFileSync(path.join(output, `chat-fit-${name}.png`), (await win.webContents.capturePage()).toPNG()); };
  const sent = () => writes.filter(w => w.path === '/api/chat/live').map(w => JSON.parse(w.body));
  const until = async (test, why) => { for (let i = 0; i < 150; i++) { if (test()) return; await delay(40); } assert.fail(why); };
  const type = words => js(`(() => { const i = document.querySelector('#chat-input'); i.value = ${JSON.stringify(words)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.focus(); return true; })()`);
  const enter = () => js("(() => { document.querySelector('#chat-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()");
  const press = words => js(`(() => { const b = [...document.querySelectorAll('.cfit button')].find(n => n.textContent === ${JSON.stringify(words)}); b?.click(); return !!b; })()`);
  const box = () => js("document.querySelector('#chat-input').value");
  const cardUp = "!!document.querySelector('.cfit')", cardGone = "!document.querySelector('.cfit') && document.querySelector('.chat-fit').hidden";
  const idle = () => waitFor("document.querySelector('#chat-send').dataset.mode !== 'stop'");
  const words = ['First', 'Second', 'Third'].map(n => `${n} part. ` + 'The minutes of the garden meeting go on. '.repeat(40)), LONG = words.join('\n\n');
  const holds = demoState.liveHoldIds;
  try {
    win.setContentSize(1280, 860); await navigate('home'); await navigate('chat', { sessionId: 's1' });
    await waitFor("!!document.querySelector('#chat-input') && !!document.querySelector('.chat-fit')");
    await js(`(() => {
      const f = window.fitFixture = { asks: [], off: true, answer: null };
      window.fitFetch = window.fetch;
      window.fetch = (url, options = {}) => {
        if (!new URL(url, location.origin).pathname.endsWith('/context/fit')) return window.fitFetch(url, options);
        f.asks.push(JSON.parse(options.body));
        return Promise.resolve(new Response(JSON.stringify(f.off ? { detail: 'This is not available on this Kairos.' } : f.answer), { status: f.off ? 404 : 200, headers: { 'Content-Type': 'application/json' } }));
      };
      return import('/static/js/chatFitCard.js').then(m => { m.resetFit(); return true; }); })()`);
    const answer = value => js(`(() => { fitFixture.off = false; fitFixture.answer = ${JSON.stringify(value)}; return true; })()`);

    // ---- Off, and a short message ------------------------------------------------------------------------------------
    let before = sent().length;
    await type(LONG); await enter(); await until(() => sent().length === before + 1, 'off: a big message goes as today'); await idle();
    await type(LONG); await enter(); await until(() => sent().length === before + 2, 'off: and the next'); await idle();
    assert.equal(await js('fitFixture.asks.length'), 1, 'off: asked once, then never again');
    assert.equal(sent().at(-1).message, LONG.trim());
    await js("import('/static/js/chatFitCard.js').then(m => { m.resetFit(); fitFixture.asks = []; return true; })");
    const tooBig = { fits: false, estimated: true, capacity_tokens: 200000, used_tokens: 196000, room_tokens: 4000, needs_tokens: 11200, choices: [{ kind: 'split', parts: 3, texts: words.map(w => w.trim()) }] };
    await answer(tooBig);
    before = sent().length; await type('A short one'); await enter(); await until(() => sent().length === before + 1, 'a short message goes at once'); await idle();
    assert.equal(await js('fitFixture.asks.length'), 0, 'a short message is never asked about');

    // ---- The card ---------------------------------------------------------------------------------------------------
    before = sent().length;
    await type(LONG); await enter(); await waitFor(cardUp);
    assert.equal(await box(), LONG, 'the words stay in the box'); assert.equal(sent().length, before, 'nothing is sent by itself');
    assert.equal(await js("document.activeElement.id"), 'chat-input', 'the caret stays, so a held Enter presses nothing');
    assert.equal(await js("document.querySelectorAll('.cfit .is-gold').length"), 1, 'one gold button');
    assert.deepEqual(await js("[...document.querySelectorAll('.cfit-name')].map(n => n.textContent)"), ['Send it whole', 'Send it in 3 parts']);
    for (const [name, mode] of [['night', { mode: 'night' }], ['parchment', { mode: 'default' }]]) { await look(mode); await shot(name); }
    await enter(); await waitFor(cardUp); await delay(200);
    assert.equal(await js("document.querySelectorAll('.cfit').length"), 1, 'Enter asks again: still one card'); assert.equal(sent().length, before);
    await js("(() => { document.querySelector('#chat-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()");
    await waitFor(cardGone); assert.equal(await box(), LONG, 'Escape keeps the words'); assert.equal(sent().length, before);
    await enter(); await waitFor(cardUp); await type(LONG + ' More.'); await waitFor(cardGone); assert.equal(sent().length, before, 'changed words: the offer is gone');
    win.setContentSize(390, 800); await delay(500);
    await js("document.querySelector('#chat-send').click()"); await waitFor(cardUp);   // on a phone-wide window Enter is a new line
    assert.ok(await js("(() => { const c = document.querySelector('.cfit'); return c.scrollWidth <= c.clientWidth + 1 && c.getBoundingClientRect().right <= innerWidth + 1; })()"), 'it fits a phone-wide window');
    await shot('narrow'); await js("document.querySelector('.cfit-close').click()"); await waitFor(cardGone); win.setContentSize(1280, 860); await delay(500);

    // ---- Parts ------------------------------------------------------------------------------------------------------
    demoState.liveHoldIds = ['s1'];
    before = sent().length; await type(LONG); await enter(); await waitFor(cardUp); assert.ok(await press('Send 3 parts'));
    await until(() => sent().length === before + 1, 'the first part goes');
    await waitFor("document.querySelectorAll('.chat-queue-item').length === 2"); assert.equal(await box(), '');
    await type('And one of mine'); await enter(); await waitFor("document.querySelectorAll('.chat-queue-item').length === 3"); await shot('parts');
    demoState.liveHoldIds = holds;
    await js("document.querySelector('.chat-queue-resume').click()");
    await until(() => sent().length === before + 4, 'the rest follow in order'); await idle();
    const got = sent().slice(before).map(s => s.message);
    assert.deepEqual(got.map(m => m.split('\n')[0].slice(0, 12)), ['Part 1 of 3.', 'Part 2 of 3.', 'Part 3 of 3.', 'And one of m']);
    assert.equal(got.slice(0, 3).map(m => m.slice(m.indexOf('\n\n') + 2)).join('\n\n'), words.map(w => w.trim()).join('\n\n'), 'every word, once, in order');
    assert.equal(await js(cardUp), false, 'a part is not asked about again');

    // ---- Picking references, then whole -----------------------------------------------------------------------------
    const add = async name => { await type('@' + name); await waitFor("!!document.querySelector('.chat-reference-option')"); await js(`[...document.querySelectorAll('.chat-reference-option')].find(o => o.textContent.includes(${JSON.stringify(name)})).click()`); };
    await add('brief.md'); await add('Earlier design'); await type('Compare these.');
    await answer({ ...tooBig, needs_tokens: 260000, choices: [{ kind: 'split', parts: null }, { kind: 'pick_references', keep: ['demo-brief'], leave_out: ['s2'], fits_then: true }] });
    before = sent().length; await enter(); await waitFor(cardUp);
    assert.deepEqual(await js("[...document.querySelectorAll('.cfit-refs label')].map(l => [l.textContent, l.querySelector('input').checked])"), [['brief.md', true], ['Earlier design chat', false]]);
    assert.deepEqual(await js("[...document.querySelectorAll('.cfit-name')].map(n => n.textContent)"), ['Choose what goes with it', 'Send it whole'], 'too big for the model at all: sending it whole comes last');
    await shot('references'); assert.ok(await press('Send with these'));
    await until(() => sent().length === before + 1, 'it goes with what was ticked'); await idle();
    assert.deepEqual(sent().at(-1).references.map(r => r.id), ['demo-brief']); assert.match(sent().at(-1).message, /^Compare these\./);
    await answer(tooBig); before = sent().length; await type(LONG); await enter(); await waitFor(cardUp); assert.ok(await press('Send whole'));
    await until(() => sent().length === before + 1, 'whole'); assert.equal(sent().at(-1).message, LONG.trim()); await idle();
  } finally {
    demoState.liveHoldIds = holds;
    await js("(() => { document.querySelector('.cfit-close')?.click(); if (window.fitFetch) { window.fetch = window.fitFetch; delete window.fitFetch; } return import('/static/js/chatFitCard.js').then(m => { m.resetFit(); return true; }); })()");
    win.setContentSize(1440, 900); await look(appearance);
  }
};
