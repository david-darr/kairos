// The lines that name a message's chips (static/js/chatReferenceText.js): sent and saved, left out of the bubble and of Edit's box.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), { pathToFileURL } = require('node:url');
const root = path.join(__dirname, '..');

(async () => {
  const { withReferenceLines: add, withoutReferenceLines: words } = await import(pathToFileURL(path.join(root, 'static/js/chatReferenceText.js')));
  const note = { kind: 'note', label: 'Active Priorities' }, change = { kind: 'make_change', label: 'Launch plan' }, app = { kind: 'make_message', label: 'Counter' };
  const comment = { kind: 'artifact_comment', label: 'plan.md · line 3' };

  // What is sent is as it was: the model reads the lines.
  assert.equal(add('Summarize', [note, change]), 'Summarize\n\n@note: Active Priorities\n@make_change: Launch plan');
  assert.equal(add('', [app]), '@make_message: Counter');
  assert.equal(add('Hello', []), 'Hello');

  for (const typed of ['Summarize', 'Two\nlines', 'A gap\n\nand more', 'Mine:\n\n@note: typed by me', '']) {
    for (const refs of [[note], [note, change], [change, app, note]]) assert.equal(words(add(typed, refs), refs), typed, JSON.stringify([typed, refs]));
  }
  // The server's own name for an app message, and a make renamed since.
  assert.equal(words('go on\n\n@make_message: App message', [app]), 'go on');
  assert.equal(words('go on\n\n@make_change: Launch plan', [{ ...change, label: 'Launch plan 2' }]), 'go on');
  assert.equal(words(add('x', [{ kind: 'note', label: 'two\nlines' }]), [{ kind: 'note', label: 'two\nlines' }]), 'x');

  // Nothing of the person's own goes.
  assert.equal(words('@note: typed by me', []), '@note: typed by me');
  assert.equal(words('@note: typed by me', undefined), '@note: typed by me');
  assert.equal(words('No lines at all', [note]), 'No lines at all');
  assert.equal(words('about\n@note: typed by me', [note]), 'about\n@note: typed by me', 'a line right under the words was not put there by the composer');
  assert.equal(words('x\n\n@file: other', [note]), 'x\n\n@file: other', 'another kind than the chip');
  assert.equal(words('@note: a', [note, change]), '@note: a');

  // A comment on a file has no chip in the bubble, so there its line stays.
  assert.equal(words(add('fix', [comment, note]), [comment, note], ['artifact_comment']), 'fix\n\n@artifact_comment: plan.md · line 3');
  assert.equal(words(add('fix', [comment, note]), [comment, note]), 'fix');

  const chat = fs.readFileSync(path.join(root, 'static/js/views/chat.js'), 'utf8');
  assert.match(chat, /withoutReferenceLines\(text, failure\?\.references, \['artifact_comment'\]\)/, 'the bubble');
  assert.match(chat, /input\.value = withoutReferenceLines\(userMessage\.content, references\)/, 'Edit and resend');
  // A turn begun in another window, and one not saved yet when the chat is opened: drawn from the live turn, with its chips.
  assert.match(chat, /liveMessageCard = entry => messageCard\('user', entry\.prompt, .*\{ references: entry\.references \}/, 'the live turn has its chips');
  assert.equal(chat.match(/appendChild\(liveMessageCard\((entry|current)\)\)/g).length, 2);
  assert.doesNotMatch(chat, /messageCard\('user', (entry|current)\.prompt\)/);
  assert.match(chat, /const text = withReferenceLines\(draft, references\)/, 'what is sent');
  console.log('PASS: the lines that name a message\'s chips');
})().catch(error => { console.error(error); process.exit(1); });
