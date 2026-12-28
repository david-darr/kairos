// A bot's page always asks for a conversation that exists (2026-12-23): a bot with none yet starts one, and deleting its only
// conversation starts a new one, in place of asking the server for a conversation with no id.
//   node scripts/run-electron-test.cjs ui-smoke --bots-lastchat-only
const assert = require('node:assert/strict');
const { isolateBotsCheck } = require('./bots-check-support.cjs');

module.exports = async ({ js, waitFor, delay, navigate, demoState, base, win }) => {
  const q = JSON.stringify;
  const restore = await isolateBotsCheck({ js, demoState });
  const asked = () => js('window.__asked.splice(0)');
  const strays = list => list.filter(url => !/^\/api\/bot-chat\/(presence|search|bots-t\d+\/)/.test(url));
  const mine = id => demoState.botsCore.threads.filter(t => t.agent_id === id);
  let botId;
  try {
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await js("(() => { const real = window.fetch; window.__asked = []; window.__realFetch = real; window.fetch = (input, init) => { const url = new URL(typeof input === 'string' ? input : input.url, location.href).pathname; if (url.startsWith('/api/bot-chat/')) window.__asked.push(url); return real(input, init); }; return true; })()");
    botId = await js("fetch('/api/agents', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Only one ' + Date.now() }) }).then(r => r.json()).then(b => b.id)");
    demoState.botsCore.threads = demoState.botsCore.threads.filter(t => t.agent_id !== botId);

    await navigate('botsShell', { agentId: botId });
    await waitFor("window.__asked.some(url => url.endsWith('/messages'))"); await delay(300);
    let list = await asked(); assert.deepEqual(strays(list), [], 'a bot with no conversation asks for none without an id');
    assert.equal(mine(botId).length, 1, 'opening a bot with no conversation starts one');

    const first = mine(botId)[0].id;
    await js(`(() => { document.querySelector('.bots-convo-item[data-session=${q(first)}] .bots-convo-delete').click(); return true; })()`);
    await waitFor("[...document.querySelectorAll('button.danger')].some(b => b.textContent.trim() === 'Delete conversation')");
    await js("[...document.querySelectorAll('button.danger')].find(b => b.textContent.trim() === 'Delete conversation').click()");
    await waitFor(`!document.querySelector('.bots-convo-item[data-session=${q(first)}]')`); await delay(600);
    list = await asked(); assert.deepEqual(strays(list), [], 'deleting the only conversation asks for no conversation without an id');
    assert.equal(mine(botId).length, 1, 'a new one takes its place'); assert.notEqual(mine(botId)[0].id, first);
    assert.equal(await js("!!document.querySelector('.bots-composer')"), true, 'and can be written in');
  } finally {
    await js("(() => { if (window.__realFetch) window.fetch = window.__realFetch; delete window.__realFetch; delete window.__asked; return true; })()").catch(() => {});
    if (botId) await js(`fetch('/api/agents/' + ${q(botId)}, { method: 'DELETE' }).then(() => true)`).catch(() => {});
    await restore();
  }
};
