// What Kairos says about reaching it from elsewhere is true for both ways (2026-12-23): a Kairos address is on the public
// internet, behind a sign-in; Tailscale is not. Plain text checks, no window. Run: node scripts/test_remote_access_words.cjs
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const between = (text, from, to) => { const a = text.indexOf(from); assert.ok(a >= 0, 'missing: ' + from); return text.slice(a, text.indexOf(to, a)); };

const places = {
  setup: between(read('static/js/onboarding.js'), '    remote: () => {', '    finish: (card)'),
  settings: between(read('static/js/views/settings.js'), '{ id: "remote", label: "Remote access"', 'keywords:'),
  website: between(read('docs/index.html'), 'Can I reach it from my phone?', '</details>'),
  guide: between(read('docs/learn/lessons.js'), '"title": "Open Kairos on your phone"', '"image"'),
};
for (const [place, text] of Object.entries(places)) {
  assert.match(text, /Kairos (web )?address/, place + ' names the Kairos address');
  assert.match(text, /Cloudflare/, place + ' says it goes through Cloudflare');
  assert.match(text, /Tailscale/, place + ' names Tailscale');
  assert.match(text, /public internet/, place + ' says which way is on the public internet');
  assert.match(text, /sign-in/, place + ' says a sign-in is needed');
  assert.doesNotMatch(text, /[Nn]othing is exposed|never exposed/, place + ' does not promise what is only true for Tailscale');
}
// The demo is built from static/: the old promise must not live on there either (scripts/build_site_demo.py).
assert.doesNotMatch(read('docs/demo/app.js'), /Nothing is exposed to the public internet/);
console.log('PASS: remote access wording is true for both ways in setup, Settings, the website and the guide.');
