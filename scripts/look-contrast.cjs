// Runs inside the page (pass it to js() or the browser pane as `(${sweep})(options)`): every visible piece of text under
// `root`, with its contrast against what is really painted behind it. A translucent surface is laid over what sits behind
// it, down to `under`, the colour behind the page (the look's base, or a bloom of its glass). Returns the ones under 4.5:1,
// or under 3:1 for large text (24 px, or 18.66 px and bold), worst first, one row per look of element. `named`: how many words
// stood in each of these parts.
function sweep({ root = 'body', under = null, skip = '', all = false, named = [] } = {}) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true }), seen = new Map();
  const parse = value => {   // any CSS colour, as [r, g, b, a] with a from 0 to 1
    if (seen.has(value)) return seen.get(value);
    let out; const plain = /^rgba?\(([^)]+)\)$/.exec(value), wide = /^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.e-]+))?\)$/.exec(value);
    if (plain) { const n = plain[1].split(/[ ,/]+/).filter(Boolean).map(Number); out = [n[0], n[1], n[2], n[3] ?? 1]; }
    else if (wide) out = [wide[1] * 255, wide[2] * 255, wide[3] * 255, wide[4] === undefined ? 1 : Number(wide[4])];
    else { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = value; canvas.fillRect(0, 0, 1, 1); const d = canvas.getImageData(0, 0, 1, 1).data; out = [d[0], d[1], d[2], d[3] / 255]; }
    seen.set(value, out); return out;
  };
  const over = (top, below) => below.map((v, i) => top[i] * top[3] + v * (1 - top[3]));
  const light = c => c.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
  const ratio = (a, b) => { const x = light(a), y = light(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
  const base = parse(under || getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()).slice(0, 3);
  const above = node => node.assignedSlot || node.parentElement || node.getRootNode()?.host || null;
  // The surfaces behind an element, from the page up; a gradient counts as each of its colours (the worst one is kept).
  const behind = el => {
    const stack = []; let opacity = 1;
    for (let n = el; n; n = above(n)) {
      const s = getComputedStyle(n), layer = [];
      const stops = /gradient/.test(s.backgroundImage) ? s.backgroundImage.match(/rgba?\([^)]+\)|color\([^)]+\)/g) || [] : [];
      if (/url\(/.test(s.backgroundImage)) return null;   // text on a picture is looked at, not measured
      layer.push(parse(s.backgroundColor)); stack.push([layer[0], stops.map(parse)]);
      opacity *= Number(s.opacity);
      if (layer[0][3] >= 1) break;
    }
    let under = [base];
    for (const [colour, stops] of stack.reverse()) {
      under = under.map(b => over(colour, b));
      if (stops.length) under = under.flatMap(b => stops.map(s => over(s, b))).slice(0, 24);
    }
    return { grounds: under, opacity };
  };
  const rows = new Map(), parts = Object.fromEntries(named.map(selector => [selector, 0])); let count = 0;
  for (const el of document.querySelectorAll(`${root}, ${root} *`)) {
    if (['SCRIPT', 'STYLE', 'OPTION', 'CANVAS', 'TITLE', 'DESC'].includes(el.tagName) || (skip && el.closest(skip))) continue;
    const field = el.matches('input:not([type=checkbox], [type=radio], [type=range], [type=color], [type=hidden]), textarea, select');
    const text = field ? (el.value || el.placeholder || '').trim() : [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.data).join('').trim();
    if (!text || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const box = el.getBoundingClientRect(); if (box.width < 2 || box.height < 2) continue;
    if (el.closest(':disabled, [aria-disabled=true], [inert]')) continue;
    const s = getComputedStyle(el, field && !el.value ? '::placeholder' : null), found = behind(el); if (!found) continue;
    const ink = parse(s.webkitTextFillColor || s.color); if (ink[3] === 0) continue;
    count++; for (const selector of named) if (el.closest(selector)) parts[selector]++;
    const worst = Math.min(...found.grounds.map(g => ratio(over([ink[0], ink[1], ink[2], ink[3] * found.opacity], g), g)));
    const size = parseFloat(s.fontSize), need = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700) ? 3 : 4.5;
    if (worst >= need && !all) continue;
    const name = `${el.tagName.toLowerCase()}${[...el.classList].slice(0, 3).map(c => '.' + c).join('')}`, key = `${name}|${s.color}`;
    if (!rows.has(key) || rows.get(key).ratio > worst) rows.set(key, { name, text: text.slice(0, 40), ratio: Math.round(worst * 100) / 100, need, color: s.color, ground: `rgb(${found.grounds[0].map(Math.round).join(', ')})`, parent: el.parentElement?.className?.toString?.().slice(0, 40) || '' });
  }
  return { count, parts, low: [...rows.values()].sort((a, b) => a.ratio - b.ratio) };
}
module.exports = { sweep };
