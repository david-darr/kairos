// Private captions in a Chats call (2.4.0 audit row 20). Plain node.
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const src = 'const el=()=>null;\n' + fs.readFileSync('static/js/chatCallCaptions.js', 'utf8').replace(/^import .*;\r?\n/gm, '');
  const { captionLine, captionNeeded, newestWords, captionSize } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
  const live = { active: true, state: 'speaking' };
  assert.equal(captionLine({ active: false }, 'hi'), null, 'no call, no captions');
  assert.deepEqual(captionLine(live, 'We could meet on Friday.'), { who: 'kairos', text: 'We could meet on Friday.' });
  assert.deepEqual(captionLine({ active: true, state: 'listening', hearing: 'what about  Monday' }, null), { who: 'you', text: 'what about Monday' });
  assert.equal(captionLine({ active: true, state: 'listening', hearing: 'quiet', micMuted: true }, null), null, 'a muted microphone is not captioned');
  assert.equal(captionLine({ active: true, state: 'thinking', hearing: 'old words' }, null), null);
  assert.equal(captionLine(live, '   '), null);
  assert.equal(captionLine({ active: true, state: 'listening', hearing: 'you' }, 'Kairos speaking').who, 'kairos', 'the voice comes first');
  // A long text keeps its newest words, whole ones, with no dots in it: the card shows its last lines.
  const many = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' '), long = captionLine(live, many).text;
  assert.ok(long.length <= 700 && long.endsWith('word399') && /^word\d+ /.test(long) && !long.includes('…'), 'the newest whole words');
  assert.equal(newestWords('a b', 700), 'a b'); assert.equal(newestWords('x'.repeat(20), 10), 'x'.repeat(10)); assert.equal(newestWords(null), '');
  // Only what is not in view already: the chat shows the words, or the call bar holds all of yours.
  const said = { who: 'kairos', text: 'Hi' }, mine = { who: 'you', text: 'Hi' };
  assert.equal(captionNeeded(null), false); assert.equal(captionNeeded(said, { inChat: true }), false); assert.equal(captionNeeded(said, { inChat: false }), true);
  assert.equal(captionNeeded(said, { inChat: true, size: 'large' }), true, 'Large is a choice to read them there');
  assert.equal(captionNeeded(mine, { inBar: true }), false); assert.equal(captionNeeded(mine, { inBar: false }), true);
  assert.equal(captionNeeded(mine, { inBar: true, shownFor: 'you' }), true, 'your words, once there, stay until they are over');
  assert.equal(captionNeeded(said, { inChat: true, shownFor: 'you' }), false);
  assert.equal(captionSize('large'), 'large'); assert.equal(captionSize('huge'), 'medium'); assert.equal(captionSize(undefined), 'medium');
  const chat = fs.readFileSync('static/js/chatCall.js', 'utf8');
  assert.match(chat, /mountCaptions\(/); assert.match(chat, /callFeature\('call_captions'\)/); assert.match(chat, /callSetting\('captions'\)/);
  // Never stored: the module touches no storage and no network.
  assert.doesNotMatch(src, /localStorage|sessionStorage|fetch\(|api\(/);
  console.log('chat call captions: ok');
})().catch(e => { console.error(e); process.exit(1); });
