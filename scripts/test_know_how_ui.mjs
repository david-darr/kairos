// What the know-how screens say (static/js/knowHowModel.js). Run: node scripts/test_know_how_ui.mjs
import assert from 'node:assert/strict';
import * as model from '../static/js/knowHowModel.js';

let checks = 0;
const eq = (a, b, message) => { assert.deepEqual(a, b, message); checks++; };
const now = new Date(2026, 11, 21, 12);
const card = fields => ({ title: 'Publish it', when_to_use: 'On Tuesdays.', steps: ['One'], gotchas: [], status: 'active', source: { kind: 'chat', date: '2026-12-21' }, ...fields });

eq(model.dayText('2026-12-02', now), '2 December');
eq(model.dayText('2025-03-04', now), '4 March 2025');
eq(model.dayText('', now), '');
eq(model.rowLine(card(), null), 'A chat · On Tuesdays.');
eq(model.rowMark(card({ status: 'private' }), 'Pia').text, 'Only Pia');
eq(model.rowMark(card(), null), null);
eq(model.audienceText(card({ status: 'waiting' })), 'Nobody yet', 'a waiting card is used by nobody');
eq(model.audienceText(card()), 'Every chat and bot');
eq(model.usedText(0), 'Not used yet');
eq(model.learnedText(card(), null, now), 'A chat, 21 December');
eq(model.learnedText(card({ source: { kind: 'person', date: '2026-12-20' } }), null, now), 'You, 20 December');
eq(model.worksWith(['gmail_send', 'read', 'gmail_search']), 'Email, Files');

// The stored wording and the shown wording are two ways of saying one correction.
const stored = 'The person corrected an earlier run: use the other folder';
eq(model.shownWarning(stored), 'You corrected an earlier run: use the other folder');
eq(model.storedWarning(model.shownWarning(stored)), stored);
eq(model.fieldsOf({ title: ' T ', when_to_use: '', steps: ['a', ' '], gotchas: [model.shownWarning(stored)] }),
  { title: 'T', when_to_use: '', steps: ['a'], gotchas: [stored] });
eq(model.draftProblem({ title: '', when_to_use: '', steps: ['a'], gotchas: [] }), 'Give the card a title.');
eq(model.draftProblem({ title: 't', when_to_use: '', steps: [''], gotchas: [] }), 'Add at least one step.');

const list = [card({ status: 'waiting', title: 'Book a room' }), card(), card({ status: 'retired' })];
eq(model.listView(list).counts, { all: 2, waiting: 1, active: 1, private: 0, retired: 1 }, 'All leaves retired cards out');
eq(model.listView(list, 'all', 'book').counts.all, 1);
eq(model.listView(list).waiting.length, 1);

eq(model.callout(card({ status: 'waiting', needs_approval: true }))?.title, 'Waiting for your OK');
eq(model.callout(card()), null);
eq(model.callout(card({ status: 'retired' })).tone, 'gold');
eq(model.lastResultText(card({ last_result: 'failed', updated_at: 0 }), now), 'Failed');
eq(model.lastResultText(card({ last_result: 'corrected', updated_at: 0 }), now), 'Corrected by you');
eq(model.callout(card({ status: 'private', bot_id: 'b' }), 'Pia').action, 'Change');

console.log(`OK: ${checks} checks.`);
