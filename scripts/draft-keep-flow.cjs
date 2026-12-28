// Unsent words stay in the prompt (David, 2026-12-22): type in a chat, in a new chat, in Kip and in a bot, go to another tab,
// come back, and they are there; another chat never shows them; sending clears them. Also the app's own scrollbar on every
// scrolling part of those pages. Called by bots-kip-checks.cjs.
const assert = require('node:assert/strict');

module.exports = async ({ js, waitFor, delay, navigate, demoState }) => {
  // The words come back with the box; typed at once before leaving, so nothing waits for the save timer.
  const box = "document.querySelector('#chat-input')";
  const type = text => js(`(() => { const i = ${box}; i.focus(); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const ready = () => waitFor(`!!${box} && ${box}.getClientRects().length > 0`, 10000);
  const shows = (text, why) => waitFor(`${box}?.value === ${JSON.stringify(text)}`, 6000).catch(async () => assert.equal(await js(`${box}?.value ?? null`), text, why));
  const away = async () => { await navigate('calendar'); await waitFor("document.documentElement.dataset.view === 'calendar'", 8000); await delay(150); };
  const stock = () => js(`(() => { const out = []; for (const n of document.querySelectorAll('body, body *')) { const s = getComputedStyle(n);
    if (!/auto|scroll/.test(s.overflowX + s.overflowY)) continue; if (s.scrollbarColor !== 'auto' || s.scrollbarWidth === 'thin') out.push(n.id || n.className || n.tagName); } return out; })()`);
  const open = id => js(`import('/static/js/views/chat.js').then(m => m.openSessionById(${JSON.stringify(id)}))`);

  // A new chat with no session yet.
  await navigate('chat'); await ready();
  await type('a new chat, half typed'); await away();
  await navigate('chat'); await ready(); await shows('a new chat, half typed', 'the new chat keeps its words');
  assert.deepEqual(await stock(), [], 'every scrolling part of Chats has the app scrollbar');
  // Two chats, each with its own.
  await waitFor("document.querySelectorAll('.session-item[data-session-id]').length >= 2", 8000);
  // Ordinary chats only: a Forge or bot chat in the list opens on its own page.
  const plain = await js(`(async () => { const out = []; for (const n of document.querySelectorAll('.session-item[data-session-id]')) { const id = n.dataset.sessionId;
    const r = await fetch('/api/sessions/' + id); if (!r.ok) continue; const s = await r.json(); if (!s.forge && !s.bots_target && !s.agent_id) out.push(id); if (out.length === 2) break; } return out; })()`);
  assert.equal(plain.length, 2, 'two ordinary chats to try');
  const [first, second] = plain;
  await open(first); await shows('', 'nothing follows into a chat');
  await type('for the first chat'); await open(second); await shows('', 'nor from one chat into another');
  await type('for the second chat'); await away();
  await navigate('chat', { sessionId: first }); await ready(); await shows('for the first chat', 'the first chat keeps its words');
  await open(second); await shows('for the second chat', 'and the second its own');
  await navigate('chat'); await ready(); await shows('a new chat, half typed', 'and the new chat still has its own');
  // A half-typed @ or / comes back with its list closed: opened over the chat, it took the next Escape (2026-12-22).
  for (const text of ['@', '/']) {
    await type(text); await away(); await navigate('chat'); await ready(); await shows(text, `${text} comes back`); await delay(500);
    assert.equal(await js("[...document.querySelectorAll('.chat-reference-picker')].some(n => n.getClientRects().length)"), false, `the ${text} list stays closed until something is typed`);
  }
  await type(''); await open(first); await type(''); await open(second); await type(''); await away();
  await navigate('chat', { sessionId: first }); await ready(); await delay(300);
  assert.equal(await js(`${box}.value`), '', 'an emptied box stays empty');

  // Kip, then a bot.
  await navigate('kip'); await ready(); await type('for Kip, later'); await away();
  await navigate('kip'); await ready(); await shows('for Kip, later', 'Kip keeps the words');
  assert.deepEqual(await stock(), [], "every scrolling part of Kip's page has the app scrollbar");
  await type(''); await away();
  const kip = await js("fetch('/api/front-desk/companion').then(r => r.json()).then(r => r.bot_id)");
  const bot = await js(`fetch('/api/agents').then(r => r.json()).then(list => list.find(a => a.id !== ${JSON.stringify(kip)})?.id)`);
  await navigate('botsShell', { agentId: bot }); await ready(); await type('for this bot, later'); await away();
  await navigate('botsShell', { agentId: bot }); await ready(); await shows('for this bot, later', 'a bot keeps the words');
  assert.deepEqual(await stock(), [], "every scrolling part of a bot's page has the app scrollbar");
  await type(''); await away();
};
