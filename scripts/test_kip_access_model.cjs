// "Let Kip look, not touch" (Kip K7 UI, 2026-12-06): plain-Node checks of static/js/kipAccessModel.js, which has no DOM, storage or network.
// Run: node scripts/test_kip_access_model.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

(async () => {
  const M = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'kipAccessModel.js')).href);
  const status = {
    providers: {
      google: { configured: true, accounts: [{ id: 'g1', address: 'ada@example.com', read: { mail: true, calendar: true, files: true, contacts: false }, switches: { mail: true, calendar: false, files: true, contacts: false } }] },
      microsoft: { configured: false, message: 'Google needs a one-time setup', setup: 'Settings > Connectors', accounts: [], blocked: [{ message: 'Your school needs an admin to approve this.' }] } },
    default_reads: ['mail', 'calendar', 'files'], local_accounts: [] };

  check('four boxes, Contacts unticked by default', () => {
    assert.deepEqual(M.READS.map(([, label]) => label), ['Mail', 'Calendar', 'Files', 'Contacts']);
    assert.deepEqual(M.DEFAULT_READS, ['mail', 'calendar', 'files']);
    assert.equal(M.DEFAULT_READS.includes('contacts'), false);
  });
  check('a card per provider, with the accounts already connected and what Kip may read there', () => {
    const cards = M.providerCards(status);
    assert.deepEqual(cards.map(c => [c.id, c.title]), [['google', 'Google'], ['microsoft', 'Microsoft 365']]);
    assert.deepEqual(cards[0].accounts, [{ id: 'g1', address: 'ada@example.com', line: 'Mail, Files', error: '' }], 'only what the provider allows AND Kip has on');
    assert.equal(M.connectLabel(cards[0]), 'Add another account');
    assert.equal(M.connectLabel(cards[1]), 'Connect');
    assert.deepEqual(cards[1].blocked, ['Your school needs an admin to approve this.'], 'the existing admin-consent note is kept');
  });
  check('the one-time setup note, with the admin pointer only when the server sends one', () => {
    const [, ms] = M.providerCards(status);
    assert.equal(ms.configured, false);
    assert.equal(ms.setupNote, 'Google needs a one-time setup');
    assert.equal(ms.adminLink, 'Settings > Connectors');
    assert.equal(ms.canAsk, false);
    const member = M.providerCards({ providers: { google: { configured: false, message: 'Google needs a one-time setup', setup: null, accounts: [] } } })[0];
    assert.deepEqual([member.adminLink, member.canAsk], ['', true], 'a member is told to ask an admin');
  });
  check('Full access: on unless the companion says false, with the agreed words', () => {
    assert.equal(M.fullAccessOn({}), true);
    assert.equal(M.fullAccessOn(null), true);
    assert.equal(M.fullAccessOn({ full_access: true }), true);
    assert.equal(M.fullAccessOn({ full_access: false }), false);
    assert.equal(M.FULL_ACCESS.title, 'Full access');
    assert.equal(M.FULL_ACCESS.detail(), "Kip can read and prompt your chats, change your settings and your bots' settings, and use every inbox you allow. It still asks about money, deleting for good, sign-ins, public links, calls to other people and a few other things.");
    assert.match(M.FULL_ACCESS.detail('Pip'), /^Pip can read and prompt your chats/, 'his own name, like the rest of the sheet');
  });
  check('Connect sends only the ticked boxes, in order, once each', () => {
    assert.deepEqual(M.startBody(['files', 'mail', 'mail']), { reads: ['mail', 'files'] });
    assert.deepEqual(M.startBody(new Set(['contacts'])), { reads: ['contacts'] });
    assert.deepEqual(M.startBody(['write', 'send']), { reads: [] }, 'nothing but the four read boxes can be asked for');
    assert.deepEqual(M.startBody(undefined), { reads: [] });
  });
  check('counting accounts, and noticing a sign-in that finished', () => {
    assert.equal(M.connectedCount(status), 1);
    assert.equal(M.connectedCount(null), 0);
    const more = JSON.parse(JSON.stringify(status)); more.providers.microsoft.accounts.push({ id: 'm1', address: 'a@b.example', read: {}, switches: {} });
    assert.equal(M.gained(1, more), true);
    assert.equal(M.gained(2, more), false);
    assert.equal(M.readsLine({ read: {}, switches: {} }), 'Nothing switched on');
  });
  check('nothing sensitive reaches the page model', () => {
    assert.equal(/token|secret|refresh/i.test(JSON.stringify(M.providerCards(status))), false);
  });
  console.log(`Kip access model checks passed (${passed.length}).`);
})().catch(error => { console.error(error); process.exit(1); });
