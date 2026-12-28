// Presses an element with a real mouse press, as a person does, not with click(). After one the browser draws no focus ring by
// itself, so a check sees whether an item that is opened and focused still shows its frame (`framed`).
const assert = require('node:assert/strict');
module.exports = ({ js, win, delay }) => ({
  press: async (expression, what) => {
    await js(`${expression}.scrollIntoView({ block: 'center', behavior: 'instant' })`); await delay(400);
    const spot = await js(`(() => { const n = ${expression}, r = n.getBoundingClientRect(), x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2); return { x, y, hit: n.contains(document.elementFromPoint(x, y)) }; })()`);
    assert.ok(spot.hit, `${what} can be pressed (${JSON.stringify(spot)})`);
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: spot.x, y: spot.y, button: 'left', clickCount: 1 });
  },
  // As the browser's own ring or, on a .btn, as the drawn one (a shadow).
  framed: async what => assert.equal(await js("(() => { const n = document.activeElement, s = getComputedStyle(n); return n.matches(':focus-visible') && (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 1 || s.boxShadow !== 'none'); })()"), true, `${what} shows its frame after a mouse press`),
});
