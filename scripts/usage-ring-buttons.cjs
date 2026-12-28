// Every button in the Model usage popover does something, wherever the ring is (chatUsageRing.js): a chat, a bot's chat, a
// room, Studio. `opens` is what each button must open there, by its words: { 'Chat details': '.us-pane' }; {} where the
// popover only tells. A button that is not named fails, so a new one cannot be left without a job. `ring` is the place's ring.
const assert = require('node:assert/strict');

module.exports = async function checkRingButtons({ js, waitFor, where, ring, opens = {} }) {
  const q = JSON.stringify, pop = `document.querySelector(${q(ring)}).closest('.usage-ring-root').querySelector('.usage-ring-pop')`;
  // Every model has a plan here, so the ring shows whatever model the place's sample data has, also when it names it again.
  // The page shares one read for a second (api.js), so that share is dropped first.
  await js("import('/static/js/api.js').then(m => { m.clearSharedReads(); return true; })");
  await js(`(() => { const old = window.ringFetch = window.fetch;
    window.fetch = (input, init) => new URL(String(input?.url || input), location.origin).pathname !== '/api/models/quotas' ? old(input, init)
      : old(input, init).then(r => r.json()).catch(() => ({})).then(said => new Response(JSON.stringify({ models: ['ring-check', ...(said.models || []).map(m => m.id)].map(id => ({ id, name: 'Sample plan',
        kind: 'claude_cli', provider: 'claude', status: 'ok', recorded: {}, quota: { provider: 'claude', status: 'ok', windows: [{ name: '5-hour', used_percent: 20 }, { name: 'Weekly', used_percent: 40 }] } })) }),
        { headers: { 'Content-Type': 'application/json' } }));
    document.dispatchEvent(new CustomEvent('kairos:chat-model', { detail: { endpointId: 'ring-check' } })); return true; })()`);
  try {
    await waitFor(`document.querySelector(${q(ring)})?.dataset.meter === 'limits' && document.querySelector(${q(ring)}).getClientRects().length > 0`);
    const open = async () => { await js(`${pop}.hidden && document.querySelector(${q(ring)}).click()`); await waitFor(`!${pop}.hidden`); };
    await open();
    assert.ok(await js(`${pop}.querySelectorAll('.usage-ring-row').length >= 1`), `${where}: the popover shows the usage`);
    const names = await js(`[...${pop}.querySelectorAll('button, a, [role=button]')].map(b => b.textContent.trim())`);
    assert.deepEqual(names, Object.keys(opens), `${where}: only buttons that do something`);
    assert.equal(await js(`!!${pop}.querySelector('.usage-ring-actions')`), names.length > 0, `${where}: no empty line where the buttons would be`);
    for (const [name, target] of Object.entries(opens)) {
      await open();
      assert.equal(await js(`!!document.querySelector(${q(target)})?.getClientRects().length`), false, `${where}: ${name} has not been pressed yet`);
      await js(`[...${pop}.querySelectorAll('button')].find(b => b.textContent.trim() === ${q(name)}).click()`);
      await waitFor(`!!document.querySelector(${q(target)})?.getClientRects().length`);
    }
    await js(`${pop}.hidden || document.querySelector(${q(ring)}).click()`);
  } finally { await js('window.fetch = window.ringFetch; delete window.ringFetch; true'); }
};
