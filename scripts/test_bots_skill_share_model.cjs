// The wording and rules of a shared skill's card, Inbox line and Activity line, and of the learning offer.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = file => import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', file)));

(async () => {
  const m = await load('botsSkillShareModel.js');
  const { offerState, offerLine, OFFER_WORDS } = await load('learningOfferModel.js');
  const at = (day, hour, minute) => new Date(2026, 11, day, hour, minute).getTime() / 1000;
  const now = at(21, 11, 20) * 1000;
  const bots = [['n', 'Nora'], ['r', 'Rex'], ['s', 'Scout']].map(([id, name]) => ({ id, name }));
  const card = extra => ({ bot: { id: 'p', name: 'Pia' }, name: 'caption-writer', state: 'shared', shared_by: 'bot', shared_at: at(21, 9, 12), who: bots, own: [], ...extra });

  assert.deepEqual(m.cardRows(card(), now), [['Shared', 'By Pia, today at 9:12'], ['Who has it', 'Nora, Rex, Scout, and every new bot']]);
  assert.deepEqual(m.cardRows(card({ who: [bots[0], bots[2]], own: [bots[1]] }), now).at(-1), ['Not changed', 'Rex keeps its own skill with this name']);
  assert.deepEqual(m.cardRows(card({ shared_at: at(14, 9, 0), updated_at: at(21, 9, 12) }), now), [['Shared', 'By Pia, 14 December'], ['Updated', 'Today at 9:12. Every bot has the new version']]);
  assert.match(m.cardRows(card({ updated_at: at(21, 9, 12), went_back: true }), now)[1][1], /old version$/);
  assert.equal(m.cardRows(card({ who: [], shared_by: 'person', shared_at: at(20, 23, 5) }), now)[0][1], 'By you, yesterday at 11:05');
  assert.equal(m.cardRows(card({ who: [] }), now)[1][1], 'Every new bot');
  const stopped = card({ state: 'stopped', stopped_at: at(21, 11, 15), wont_share_again: true, who: [] });
  assert.deepEqual(m.cardRows(stopped, now), [['Until today', 'Every bot had it for 2 hours'], ['From now on', 'Pia won’t share this version again by itself']]);
  assert.equal(m.cardRows({ ...stopped, wont_share_again: false }, now).length, 1, 'says so only when it is true');
  assert.equal(m.cardStatus(stopped).text, 'Only Pia has it');
  assert.equal(m.cardStatus({ ...stopped, who: [bots[1]] }).text, 'Pia and Rex have it', 'a copy given by hand is not hidden');
  assert.equal(m.outsideWords({ outside: 'Pia read a web page while writing this skill.' }), 'Pia read a web page while writing it, so it waits for you, even at Full.');
  assert.equal(m.outsideWords({ outside: '' }), '');

  const row = (state, actions, extra = {}) => ({ snippet: 'Writes captions.', actions, skill: { state, ...extra } });
  const labels = view => view.buttons.map(b => `${b.gold ? '*' : ''}${b.label}`).join('|');
  assert.equal(labels(m.inboxLine(row('ask', ['read', 'deny', 'share']))), 'Read|Don’t share|*Share');
  const changed = m.inboxLine({ ...row('changed', ['read', 'deny'], { changed_at: at(21, 9, 30) }), snippet: 'Pia changed it. Read the new version first' });
  assert.equal(changed.line, 'Pia changed it at 9:30. Read the new version first');
  assert.equal(labels(changed), 'Don’t share|*Read again', 'a changed skill cannot be shared unread');
  assert.equal(labels(m.inboxLine(row('gone', ['dismiss']))), 'Dismiss');
  const yes = m.inboxLine(row('shared', ['undo'], { answered_on: 'computer' }));
  assert.equal(`${yes.status.text}/${labels(yes)}`, 'Shared/Undo');
  assert.equal(labels(m.inboxLine(row('shared', [], { answered_on: 'computer' }))), '', 'no Undo once it is not shared any more');
  const phone = m.inboxLine(row('shared', ['undo'], { answered_on: 'phone', answered_at: at(21, 9, 20) }));
  assert.deepEqual([phone.line, phone.status.text, labels(phone)], ['Answered on your phone at 9:20', 'Shared', '']);
  const failed = m.inboxLine(row('ask', ['read', 'deny', 'share']), 'share');
  assert.deepEqual([failed.line, failed.tone, labels(failed)], ['Could not share it. Nothing changed.', 'bad', 'Don’t share|*Try again']);

  const entry = share => ({ botName: 'Pia', share });
  assert.equal(m.activityState(entry({ state: 'shared', undo: true })).state, 'undo');
  assert.equal(m.activityState(entry({ state: 'shared', undo: true }), 'going').text, 'Undoing');
  assert.equal(m.activityState(entry({ state: 'shared', undo: true }), 'failed').text, 'Could not undo');
  assert.equal(m.activityState(entry({ state: 'undone', undo: false })).text, 'Undone. Only Pia has it');
  assert.equal(m.activityState(entry({ state: 'replaced', undo: false })).state, '');
  assert.equal(m.activityState({}).state, '');

  const offer = { answered: false, on: false, worked: true, learner: 'ready' };
  assert.equal(offerState(offer), 'ask');
  assert.equal(offerState(null), '', 'feature off');
  assert.equal(offerState(offer, { needs: 1 }), '', 'only when nothing needs you');
  assert.equal(offerState({ ...offer, worked: false }), '');
  assert.equal(offerState({ ...offer, answered: true }), '');
  assert.equal(offerState({ ...offer, on: true }), '');
  for (const [learner, state] of [['ready', 'on'], ['choose', 'helper'], ['connect', 'connect']]) assert.equal(offerState({ ...offer, answered: true, on: true, learner }, { turnedOn: true, needs: 2 }), state);
  assert.equal(offerState(offer, { failed: true }), 'failed');
  for (const state of ['ask', 'going', 'on']) {
    assert.match(offerLine(state, { paid_key: true }), /It uses your API key, which costs money\.$/);
    assert.equal(offerLine(state, { paid_key: false }), OFFER_WORDS[state].line, 'a sign-in costs nothing extra, so nothing is said');
  }
  assert.doesNotMatch(offerLine('connect', { paid_key: true }), /costs money/);
  assert.ok(OFFER_WORDS.connect.line.includes('model on this computer'), 'any model will do');
  console.log('PASS: shared skill and learning offer wording');
})().catch(error => { console.error(error); process.exit(1); });
