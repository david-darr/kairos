// Gold text you can read (F110, 2026-12-23): every word on screen drawn in the look's gold for text (--k-gold-text, or
// Night's --k-night-gold-hi) is held against the ground it really sits on. 4.5 to 1, or 3 to 1 for large text (WCAG AA:
// from 24 px, or 18.66 px when bold). Used by gold-text-checks.cjs and, at their own pictures, by the checks that already open
// the other places. `need`: selectors of which at least one gold word must be on screen, so that nothing passes by being away.
const assert = require('node:assert/strict');

// Parchment's gold is a hair under the bar on two of its darker grounds. F110 changes nothing in Parchment, so both are named
// here with what they measure today: they may not get worse, and no third place may join them.
const PARCHMENT_TODAY = [[/\bbg-task-status-(running|waiting)\b/, '237,226,208', 4.48], [/^bv-new$/, '239,224,202', 4.43]];

const read = `(() => {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
  const ink = canvas.getContext('2d', { willReadFrequently: true });
  const rgba = colour => { ink.clearRect(0, 0, 1, 1); ink.fillStyle = colour; ink.fillRect(0, 0, 1, 1); const d = ink.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (a, b) => [0, 1, 2].map(i => a[i] * a[3] + b[i] * (1 - a[3])).concat(1);
  const light = c => { const [r, g, b] = c.map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
  const root = getComputedStyle(document.documentElement);
  const golds = ['--k-gold-text', '--k-night-gold-hi'].map(n => root.getPropertyValue(n).trim()).filter(Boolean).concat('#83601F').map(c => rgba(c).slice(0, 3).join());
  const found = [];
  for (const node of document.querySelectorAll('body *')) {
    if (node.closest('svg') || ![...node.childNodes].some(t => t.nodeType === 3 && t.data.trim()) || node.closest(':disabled, [aria-disabled="true"]')) continue;
    if (!node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const box = node.getBoundingClientRect(); if (!box.width || !box.height || box.bottom < 0 || box.right < 0 || box.top > innerHeight || box.left > innerWidth) continue;
    const look = getComputedStyle(node), colour = rgba(look.color);
    if (!golds.includes(colour.slice(0, 3).join())) continue;
    const layers = []; let opacity = 1, picture = false;
    for (let at = node; at; at = at.parentElement) {
      const css = getComputedStyle(at); opacity *= Number(css.opacity);
      const ground = rgba(css.backgroundColor); if (ground[3]) layers.push(ground);
      if (css.backgroundImage !== 'none' && ground[3] < 1) picture = true;
      if (ground[3] > .99) break;
    }
    let ground = [...rgba(root.getPropertyValue('--bg').trim() || '#fff').slice(0, 3), 1];
    for (const layer of layers.reverse()) ground = over(layer, ground);
    const word = over([colour[0], colour[1], colour[2], colour[3] * opacity], ground), a = light(word), b = light(ground);
    const px = parseFloat(look.fontSize), large = px >= 24 || (px >= 18.66 && Number(look.fontWeight) >= 700);
    found.push({ words: node.textContent.trim().slice(0, 40), at: node.className?.baseVal ?? node.className ?? '', ratio: Math.round((Math.max(a, b) + .05) / (Math.min(a, b) + .05) * 100) / 100,
      least: large ? 3 : 4.5, ground: ground.slice(0, 3).map(Math.round).join(), ...(picture ? { picture } : {}) });
  }
  return found;
})()`;

module.exports = async (js, where, need = []) => {
  const found = await js(read);
  for (const selector of need) {
    const there = await js(`[...document.querySelectorAll(${JSON.stringify(selector)})].filter(n => n.getClientRects().length).map(n => n.className)`);
    assert.ok(there.length && found.some(f => there.includes(f.at)), `${where}: ${selector} shows gold words (${JSON.stringify(found.map(f => f.at))})`);
  }
  if (process.env.GOLD_TEXT_LOG) for (const f of found) console.log('GOLD', where, JSON.stringify(f));
  assert.deepEqual(found.filter(f => f.ratio < f.least && !PARCHMENT_TODAY.some(([at, ground, ratio]) => at.test(f.at) && f.ground === ground && f.ratio >= ratio)), [], `${where}: gold words are readable`);
  return found;
};
