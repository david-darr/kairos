// The team room's "To Nora" chip (static/js/botsRoomToModel.js): who a message goes to, as the server chooses it
// (services/bot_room_turns.py _choose), and a pick from the chip addressing the draft.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const { findMentions, recipient, addressTo } = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'botsRoomToModel.js')).href);
  const members = [{ bot_id: 'b1', name: 'Nora' }, { bot_id: 'b2', name: 'Indigo' }, { bot_id: 'b3', name: 'Scout' }, { bot_id: 'b4', name: 'Scout Two' }];
  const room = { members, default_responder: { kind: 'member', bot_id: 'b1' } };

  // The lead, unless someone is mentioned.
  assert.deepEqual(recipient('', room), { label: 'To Nora', ids: ['b1'], how: 'lead' });
  assert.deepEqual(recipient('Draft the cover', room), { label: 'To Nora', ids: ['b1'], how: 'lead' });
  assert.deepEqual(recipient('@Indigo can you take this', room), { label: 'To Indigo', ids: ['b2'], how: 'mention' });
  assert.equal(recipient('@indigo and @nora, both', room).label, 'To Indigo and Nora', 'in the order they appear, any case');
  assert.equal(recipient('@Nora @Indigo @Scout', room).label, 'To Nora, Indigo and Scout');
  assert.deepEqual(recipient('@Scout Two, go', room).ids, ['b4'], 'the longest name wins');
  assert.deepEqual(recipient('@scout-two go', room).ids, ['b4'], 'a slug spelling');
  assert.deepEqual(recipient('@b2 go', room).ids, ['b2'], 'a bot id');
  assert.equal(recipient('@everyone stand up', room).label, 'To everyone');
  assert.equal(recipient('@all', room).how, 'everyone');
  // Not mentions: an address, a quote, code, @you, an unknown name, a name that runs on.
  assert.equal(recipient('mail nora@indigo.com', room).how, 'lead');
  assert.equal(recipient('> @Indigo said so\nok', room).how, 'lead');
  assert.equal(recipient('run `@Indigo` and\n```\n@Scout\n```', room).how, 'lead');
  assert.equal(recipient('@you decide', room).how, 'lead');
  assert.equal(recipient('@Zed hi', room).how, 'lead');
  assert.equal(recipient('@Noraly hi', room).how, 'lead');
  assert.deepEqual(findMentions('@Nora @Nora', members).ids, ['b1'], 'each once');

  // Rooms without a member lead.
  assert.equal(recipient('hi', { members, default_responder: { kind: 'everyone' } }).label, 'To everyone');
  assert.equal(recipient('hi', { members, default_responder: { kind: 'auto' } }).label, 'To whoever fits');
  assert.equal(recipient('hi', { members, default_responder: { kind: 'mentions' } }).label, 'To no one yet');
  assert.equal(recipient('hi', { members, default_responder: null }).how, 'none');
  assert.equal(recipient('hi', { members, default_responder: { kind: 'member', bot_id: 'gone' } }).how, 'none', 'a lead who left');

  // A pick from the chip leads the draft with one mention, replacing one already leading it.
  assert.equal(addressTo('', members[1], members), '@Indigo ');
  assert.equal(addressTo('take the cover', members[1], members), '@Indigo take the cover');
  assert.equal(addressTo('@Nora take the cover', members[1], members), '@Indigo take the cover');
  assert.equal(addressTo('@Scout Two, take it', members[0], members), '@Nora take it');
  assert.equal(addressTo('@everyone hi', members[2], members), '@Scout hi');
  assert.equal(addressTo('hi @Nora', 'everyone', members), '@everyone hi @Nora', 'a mention later in the text stays');
  assert.deepEqual(recipient(addressTo('hi', members[3], members), room).ids, ['b4'], 'the picked bot is who it goes to');
  console.log('PASS: the room recipient chip follows the server: mentions, everyone, the lead, and a pick from the chip.');
})().catch(error => { console.error(error); process.exit(1); });
