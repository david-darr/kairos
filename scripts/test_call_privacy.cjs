// Notification previews during a call say only "Call in progress" (2.4.0 audit row 22). Plain node.
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const source = fs.readFileSync('static/js/callPrivacy.js', 'utf8').replace(/^import .*;\r?\n/gm, '');
  const { noticeText, REDACTED } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  assert.deepEqual(noticeText('Kip needs you', 'Approve the transfer', { callActive: true, featureOn: true }), REDACTED);
  assert.equal(REDACTED.title, 'Call in progress'); assert.equal(REDACTED.body, '');
  assert.deepEqual(noticeText('Kip needs you', 'Approve', { callActive: false, featureOn: true }), { title: 'Kip needs you', body: 'Approve' }, 'no call: shown as written');
  assert.deepEqual(noticeText('Kip needs you', 'Approve', { callActive: true, featureOn: false }), { title: 'Kip needs you', body: 'Approve' }, 'feature off: shown as written');
  for (const file of ['static/js/app.js', 'static/js/botsAttentionHost.js']) assert.match(fs.readFileSync(file, 'utf8'), /noticeDuringCall\(/, file);
  console.log('call privacy: ok');
})().catch(e => { console.error(e); process.exit(1); });
