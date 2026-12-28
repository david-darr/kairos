// Private captions in a Chats call (2.4.0 audit row 20). Plain node.
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const src = 'const el=()=>null;\n' + fs.readFileSync('static/js/chatCallCaptions.js', 'utf8').replace(/^import .*;\r?\n/gm, '');
  const { captionLine, captionSize } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
  const live = { active: true, state: 'speaking' };
  assert.equal(captionLine({ active: false }, 'hi'), null, 'no call, no captions');
  assert.deepEqual(captionLine(live, 'We could meet on Friday.'), { who: 'kairos', text: 'We could meet on Friday.' });
  assert.deepEqual(captionLine({ active: true, state: 'listening', hearing: 'what about  Monday' }, null), { who: 'you', text: 'what about Monday' });
  assert.equal(captionLine({ active: true, state: 'listening', hearing: 'quiet', micMuted: true }, null), null, 'a muted microphone is not captioned');
  assert.equal(captionLine({ active: true, state: 'thinking', hearing: 'old words' }, null), null);
  assert.equal(captionLine(live, '   '), null);
  assert.equal(captionLine({ active: true, state: 'listening', hearing: 'you' }, 'Kairos speaking').who, 'kairos', 'the voice comes first');
  const long = captionLine(live, 'word '.repeat(200)); assert.ok(long.text.startsWith('…') && long.text.length <= 221, 'only the last words are kept');
  assert.equal(captionSize('large'), 'large'); assert.equal(captionSize('huge'), 'medium'); assert.equal(captionSize(undefined), 'medium');
  const chat = fs.readFileSync('static/js/chatCall.js', 'utf8');
  assert.match(chat, /mountCaptions\(/); assert.match(chat, /callFeature\('call_captions'\)/); assert.match(chat, /callSetting\('captions'\)/);
  // Never stored: the module touches no storage and no network.
  assert.doesNotMatch(src, /localStorage|sessionStorage|fetch\(|api\(/);
  console.log('chat call captions: ok');
})().catch(e => { console.error(e); process.exit(1); });
