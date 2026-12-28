// "You were signed out. Reload Kairos to sign in again." (static/js/api.js): said when the sign-in ends under the page, once
// a minute at most, and never beside a sign-in card, where one signs in without a reload. The real module in a small page.
// Run: node scripts/test_signed_out_notice.cjs
const assert = require('node:assert/strict');
const { relaunch, makePage, settle } = require('./fixtures/tiny-dom.cjs');
relaunch(__filename);

// `screen`: what fills the overlay that stands over the app (index.html #onboarding-overlay), null while it is away.
async function notices(screen, { status = { auth_enabled: true, username: null }, reads = 1, appears = null } = {}) {
  const answer = (code, body) => ({ ok: code < 400, status: code, statusText: 'Unauthorized', headers: { get: () => 'application/json' }, clone() { return this; }, json: async () => body });
  const page = makePage({ stubs: { 'mobileSheet.js': {}, 'mascot.js': {} }, globals: { fetch: async path => {
    if (path !== '/api/auth/status') return answer(401, { detail: 'Not signed in' });
    if (appears) fill(appears);         // the card is drawn while this read is on its way
    return answer(200, status);
  } } });
  const overlay = page.document.createElement('div'); overlay.id = 'onboarding-overlay'; overlay.className = 'onboarding-overlay hidden'; page.document.body.append(overlay);
  const fill = name => { overlay.classList.remove('hidden'); overlay.replaceChildren(); if (name) { const card = page.document.createElement('div'); card.className = name; overlay.append(card); } };
  if (screen !== null) fill(screen);
  const { api } = await page.run('api.js');
  for (let i = 0; i < reads; i++) { await assert.rejects(api('/api/notes?n=' + i)); await settle(); }
  return [...page.document.querySelectorAll('.toast')].map(n => n.textContent);
}
const SAID = ['You were signed out. Reload Kairos to sign in again.'];

(async () => {
  assert.deepEqual(await notices(null, { reads: 3 }), SAID, 'signed out in the middle of the work: said, once');
  assert.deepEqual(await notices('card onboarding-card'), SAID, 'the first set-up has no way to sign in: said');
  assert.deepEqual(await notices('card onboarding-card welcome-auth-card'), [], 'the sign-in card is there: nothing to reload');
  assert.deepEqual(await notices(''), [], 'the page is only starting and its sign-in card is on its way');
  assert.deepEqual(await notices(null, { appears: 'card welcome-auth-card' }), [], 'the card came while Kairos asked who is signed in');
  assert.deepEqual(await notices(null, { status: { auth_enabled: true, username: 'ana' } }), [], 'still signed in: not said');
  assert.deepEqual(await notices(null, { status: { auth_enabled: false, username: null } }), [], 'no accounts: not said');
  console.log('7 checks passed: the signed-out notice');
})().catch(error => { console.error(error); process.exit(1); });
