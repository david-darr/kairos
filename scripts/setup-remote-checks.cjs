// First-run setup's "Reach Kairos from anywhere" step (static/js/onboarding.js): both ways are offered, each says what
// is true for it, nothing is changed by looking, and a choice opens Settings > Remote access once setup is done.
// ui-smoke --setup-remote-only, and the full run.
const assert = require('node:assert/strict');

module.exports = async ({ js, win, waitFor, delay, capture, writes }) => {
  const button = text => `[...document.querySelectorAll('.onboarding-card .btn')].find(b => b.textContent === ${JSON.stringify(text)})`;
  const words = way => js(`document.querySelector('.welcome-way[data-way=${way}]').textContent.replace(/\\s+/g, ' ')`);
  await js(`(async () => { const overlay = document.getElementById('onboarding-overlay'); overlay.classList.remove('hidden');
    window.__next = undefined;
    await import('/static/js/onboarding.js').then(m => m.run(overlay, next => { window.__next = next; })); })()`);
  const press = async text => { await waitFor(`!!(${button(text)})`); await js(`(${button(text)}).click()`); };
  const toRemote = async () => { await press('Get Started'); await press('Skip for now'); await press('Continue'); await press('Skip / Continue'); await waitFor("document.querySelectorAll('.welcome-way').length === 2"); };
  const before = writes.length;
  await toRemote();
  await waitFor("![...document.querySelectorAll('.welcome-way .meta')].some(n => /Checking/.test(n.textContent))");
  const address = await words('address'), tailscale = await words('tailscale');
  assert.match(address, /Cloudflare/); assert.match(address, /on the public internet/); assert.match(address, /needs your Kairos sign-in/);
  assert.match(tailscale, /private network/); assert.match(tailscale, /not on the public internet/); assert.match(tailscale, /needs your Kairos sign-in/);
  assert.equal(writes.length, before, 'the step only reads');
  for (const [label, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]]) {
    win.setContentSize(width, height); await delay(150);
    assert.ok(await js("[...document.querySelectorAll('.onboarding-card, .welcome-way')].every(n => n.scrollWidth <= n.clientWidth + 1)"), label + ' the two ways fit');
    await capture(label + '-setup-remote');
  }
  win.setContentSize(1440, 900); await delay(150);
  // Pick one, change to the other: one choice at a time.
  await js("document.querySelector('.welcome-way[data-way=tailscale] button').click(); document.querySelector('.welcome-way[data-way=address] button').click()");
  assert.deepEqual(await js("[...document.querySelectorAll('.welcome-way button')].map(b => b.getAttribute('aria-pressed'))"), ['true', 'false']);
  await press('Skip / Continue');
  await press('Enter Kairos');
  await waitFor('window.__next !== undefined');
  assert.deepEqual(await js('window.__next'), { settings: 'remote' }, 'the choice opens Remote access after setup');
  await js("(() => { const o = document.getElementById('onboarding-overlay'); o.classList.add('hidden'); o.innerHTML = ''; })()");
};
