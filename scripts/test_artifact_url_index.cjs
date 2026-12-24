// The artifact version scan reads a streamed reply's text, not every earlier message again: with 400 earlier replies
// and a stream of 200 chunks, the old scan ran the link search 80,400 times; the index runs it 600 times (once per
// message, then once per chunk). Run: node scripts/test_artifact_url_index.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
  const code = fs.readFileSync(path.join(__dirname, '../static/js/artifactUrlIndex.js'), 'utf8');
  const { collectArtifactUrls, urlsInText } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  assert.deepEqual(urlsInText('a ![x](/generated-images/a.png) and [f](</generated-files/b.csv>) and [n](/other/c)'),
    ['/generated-images/a.png', '/generated-files/b.csv'], 'finds generated images and files only');

  let scans = 0;
  const scan = text => { scans++; return urlsInText(text); };
  const bodies = Array.from({ length: 400 }, (_, i) => ({ _rawText: `reply ${i} [f](/generated-files/f${i % 50}.txt)` }));
  const live = { _rawText: '' };
  bodies.push(live);
  collectArtifactUrls(bodies, scan);
  assert.equal(scans, 401, 'the first pass reads each message once');
  scans = 0;
  let urls;
  for (let i = 0; i < 200; i++) { live._rawText += 'chunk '; urls = collectArtifactUrls(bodies, scan); }
  assert.equal(scans, 200, 'each streamed chunk re-reads only the streaming message');
  assert.equal(urls.length, 50, 'repeats collapse, in first-seen order');
  assert.equal(urls[0], '/generated-files/f0.txt');
  live._rawText += ' ![p](/generated-images/new.png)';
  assert.equal(collectArtifactUrls(bodies, scan).at(-1), '/generated-images/new.png', 'a link arriving in the stream is found');
  bodies[3]._rawText = 'edited [g](/generated-files/zz.txt)';
  assert.ok(collectArtifactUrls(bodies, scan).includes('/generated-files/zz.txt'), 'an edited message is read again');
  console.log('PASS: artifact URL index reads changed messages only (200 chunks over 401 messages: 200 scans, was 80,200).');
})().catch(error => { console.error(error); process.exit(1); });
