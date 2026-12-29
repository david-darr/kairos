// A line of a call stands in its chat once (static/js/chatCallLines.js). Run: node scripts/test_chat_call_lines.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
(async () => {
  const file = path.join(__dirname, '..', 'static', 'js', 'chatCallLines.js');
  const { spokenLines } = await import('data:text/javascript;base64,' + fs.readFileSync(file).toString('base64'));
  const said = (lines, text, extra) => lines.reply(text, extra).draw, card = lines => lines.card();
  const line = (lines, text, extra) => { const { draw, replaces } = lines.line(text, extra); return { draw, replaces }; };
  // Words, then the line: the line takes their place, and words that come late add nothing.
  let lines = spokenLines();
  assert.equal(said(lines, 'The beds', { turn: 1 }), true); assert.equal(said(lines, 'The beds are dry.', { turn: 1 }), true);
  assert.deepEqual(line(lines, 'The beds are dry.'), { draw: true, replaces: true });
  assert.equal(said(lines, 'The beds are dry.', { turn: 1 }), false, 'late words of a line that stands');
  // The same words in the next turn are a line of their own.
  assert.equal(said(lines, 'The beds are dry.', { turn: 2 }), true); assert.deepEqual(line(lines, 'The beds are dry.'), { draw: true, replaces: true });
  // The line first (a ready-made sentence is saved before it is said).
  assert.deepEqual(line(lines, 'The shed is locked.'), { draw: true, replaces: false });
  assert.equal(said(lines, 'The shed', { turn: 3 }), false); assert.equal(said(lines, 'The shed is locked.', { turn: 3 }), false);
  // A line whose words never came does not swallow another reply that begins alike.
  lines.line('Good, the pots are next.'); assert.equal(said(lines, 'Good', { turn: 4 }), false); assert.equal(said(lines, 'Good, the hose', { turn: 4 }), true);
  lines.line('Yes, all of them.'); lines.you(); assert.equal(said(lines, 'Yes', { turn: 5 }), true, 'after the person spoke it is over');
  // An interruption keeps only what was heard; the line still takes the place of the longer words.
  assert.equal(said(lines, 'First the beans. Then the peas.', { turn: 6 }), true);
  assert.deepEqual(line(lines, 'First the beans.'), { draw: true, replaces: true });
  // As the server saves it (services/agent_calls.py interrupted_content): cut to what was heard, and marked; or nothing was heard.
  const cut = { interrupted: true };
  assert.equal(said(lines, 'First the beans. Then the peas.', { turn: 20 }), true);
  assert.deepEqual(line(lines, 'First the beans. [interrupted]', cut), { draw: true, replaces: true }, 'cut off, with its marker');
  lines.you(); assert.equal(said(lines, 'The shed is locked.', { turn: 21 }), true);
  assert.deepEqual(line(lines, '[interrupted before any of this reply was heard]', cut), { draw: true, replaces: true }, 'cut off with nothing heard');
  // What was heard may be written as it was spoken; a cut-off line still belongs to the turn it cut off.
  lines.you(); said(lines, 'It costs $5. Shall I?', { turn: 22 });
  assert.deepEqual(line(lines, 'It costs five dollars. [interrupted]', cut), { draw: true, replaces: true });
  // Every turn has a card of its own, also when the line of the one before is late or never comes.
  lines.you(); said(lines, 'The hose is old.', { turn: 23 }); const old = card(lines);
  assert.equal(said(lines, 'The hose is old. It leaks.', { turn: 23 }), true); assert.equal(card(lines), old, 'one turn, one card');
  lines.you(); assert.equal(said(lines, 'Water is off.', { turn: 24 }), true); const now = card(lines); assert.notEqual(now, old, 'the next reply is not written into it');
  assert.deepEqual(lines.line('The hose is old. [interrupted]', cut), { draw: true, replaces: false, card: old }, 'late: it takes the place of its own words');
  assert.equal(said(lines, 'Water is off now.', { turn: 24 }), true); assert.equal(card(lines), now);
  assert.deepEqual(lines.line('Water is off now.'), { draw: true, replaces: true, card: now });
  said(lines, 'One lost line.', { turn: 25 }); lines.you(); said(lines, 'And on.', { turn: 26 }); assert.deepEqual(line(lines, 'And on.'), { draw: true, replaces: true }, 'the lost one never comes');
  assert.deepEqual(lines.line('One lost line.'), { draw: true, replaces: false, card: 0 }, 'nor is it waited for any longer');
  // An older line that arrives while the next reply is being said does not take its place.
  assert.equal(said(lines, 'A new thought', { turn: 7 }), true); assert.deepEqual(line(lines, 'Something older.'), { draw: true, replaces: false });
  assert.equal(said(lines, 'A new thought begins', { turn: 7 }), true);
  // Finished work: the chat shows its answer, so neither the words nor the line are drawn, in either order.
  assert.equal(said(lines, "That's done: The list.", { turn: 8, result: true }), false);
  assert.deepEqual(line(lines, "That's done: The list.", { result: true }), { draw: false, replaces: false });
  assert.deepEqual(line(lines, "That's done: The other list.", { result: true }), { draw: false, replaces: false });
  assert.equal(said(lines, "That's done: The other list.", { turn: 9, result: true }), false);
  assert.equal(said(lines, 'And now the pots.', { turn: 10 }), true);
  // An engine that gives no turn numbers: words that do not go on from the last ones are a new turn.
  lines = spokenLines();
  assert.equal(said(lines, 'One'), true); lines.line('One two.'); assert.equal(said(lines, 'One two.'), false); assert.equal(said(lines, 'Three'), true);
  const third = card(lines); lines.you(); said(lines, 'Three more'); assert.notEqual(card(lines), third, 'what follows the person is a new turn, even if it begins alike');
  console.log('test_chat_call_lines.cjs passed');
})().catch(error => { console.error(error); process.exit(1); });
