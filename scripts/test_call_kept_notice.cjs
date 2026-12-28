// What a call keeps, before and after (2.4.0 audit row 19). Plain node.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const load = async file => import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync(file, 'utf8').replace(/^import .*;\r?\n/gm, '').replace(/^export \{.*\};\r?\n/gm, '')).toString('base64'));

(async () => {
  const prefix = 'const el=()=>null,CALL_ICONS={},callSetting=()=>true,setCallSetting=()=>{},callChoice=()=>"";\n';
  const source = prefix + fs.readFileSync('static/js/callKeptNotice.js', 'utf8').replace(/^import .*;\r?\n/gm, '').replace(/^export \{.*\};\r?\n/gm, '');
  const { keptRows, keptChip, showKeptBeforeCall, setShowKeptBeforeCall } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const say = settings => Object.fromEntries(keptRows(settings).map(r => [r.id, r.text]));
  assert.match(say({}).transcript, /until you delete/i);
  assert.match(say({ keepDays: '30' }).transcript, /30 days/);
  assert.match(say({ keepDays: '7' }).transcript, /7 days/);
  assert.match(say({ transcript: false, keepDays: '30' }).transcript, /^Not saved/, 'off means off, whatever the days say');
  assert.match(say({}).audio, /not saved/i, 'the sound is never kept');
  assert.match(say({ captions: false }).captions, /off/i);
  assert.deepEqual(keptRows({}).map(r => r.id), ['audio', 'transcript', 'summary', 'captions']);
  assert.equal(keptChip({ transcript: 'hello' }).text, 'Transcript saved');
  assert.equal(keptChip({ lines: [{ text: 'hi' }] }).kind, 'saved');
  assert.equal(keptChip({ transcript: '', lines: [] }).text, 'Transcript not saved');
  assert.equal(keptChip({ transcript: 'x', keep_days: 7 }).text, 'Transcript saved for 7 days');
  assert.equal(keptChip(null).kind, 'saved', 'an older call card with no details keeps what it always kept');
  assert.equal(showKeptBeforeCall(), true, 'on until turned off (no storage here: the default)');
  const chat = fs.readFileSync('static/js/chatCall.js', 'utf8');
  assert.match(chat, /askKept\(\{ bar \}\)/); assert.match(chat, /callFeature\('call_kept_notice'\)/); assert.match(chat, /keptChip\(/);
  console.log('call kept notice: ok');
})().catch(error => { console.error(error); process.exit(1); });
