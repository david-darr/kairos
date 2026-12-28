// A button that is hidden is not on the screen. Inside #app one rule sees to that ("#app [hidden]"); a dialog and the
// Settings window stand beside #app, and there .btn's own display would win over the hidden attribute
// ("Share to store" kept its Open pull request after the pull request was open).
// Run: node scripts/test_hidden_buttons.cjs. In a window: ui-smoke's Tool Store part looks at that dialog.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'static', 'css');
const order = [...fs.readFileSync(path.join(__dirname, '..', 'static', 'index.html'), 'utf8').matchAll(/href="\/static\/css\/([\w-]+\.css)"/g)].map(m => m[1]);
assert.ok(order.includes('interface.css'), 'the page still loads interface.css');

// Every rule that reaches a plain .btn anywhere on the page, in the order the page reads them.
const rules = [];
for (const file of order) {
  const text = fs.readFileSync(path.join(DIR, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, selectors, body] of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const display = /(?:^|;)\s*display\s*:\s*([\w-]+)\s*(!important)?/.exec(body);
    if (!display) continue;
    for (const selector of selectors.split(',').map(s => s.trim())) {
      if (/^(button)?\.btn(\.(primary|quiet|danger))?(\[hidden\])?$/.test(selector)) {
        rules.push({ file, selector, display: display[1], weight: (selector.match(/[.[]/g) || []).length + (selector.startsWith('button') ? 0.1 : 0) + (display[2] ? 100 : 0) });
      }
    }
  }
}
const wins = classes => rules.filter(rule => !/\.(primary|quiet|danger)/.test(rule.selector) || classes.some(c => rule.selector.includes('.' + c)))
  .reduce((best, rule) => !best || rule.weight >= best.weight ? rule : best, null);
assert.ok(rules.some(rule => rule.display === 'inline-flex'), 'the rule that shows .btn is still found by this test');
for (const kind of ['', 'primary', 'quiet', 'danger']) {
  const rule = wins([kind].filter(Boolean));
  assert.equal(rule.display, 'none', `a hidden .btn${kind ? '.' + kind : ''} outside #app is shown by ${rule.file}: ${rule.selector}`);
}
console.log('hidden buttons: ok');
