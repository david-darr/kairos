// Where the minimized call's pill goes while a sheet is open (botsCallBar.js). Pure: rectangles in, a place out
// (scripts/test_call_pill_place.cjs). A call must always be endable, so there is always an answer, and it never covers
// the window's own buttons (`busy`: Windows draws them over the page) or anything on the sheet that can be pressed.
//   1. a corner off the sheet, the person's own first;  2. the strip above or below the sheet;
//   3. the same places, small;  4. small, on an empty stretch of the sheet's own title row;  5. small, at the very top.
export const hits = (a, b, air = 0) => a.right > b.left - air && a.left < b.right + air && a.bottom > b.top - air && a.top < b.bottom + air;
const at = (left, top, size) => ({ left, top, right: left + size.width, bottom: top + size.height });

/** `spots(size)`: the corners' places for that size, best first. `controls()`: read only when the sheet leaves no room. */
export function pillPlace({ win, corner, spots, size, small, panels, busy = [], controls = () => [], gap = 16 }) {
  const free = (box, rects, air = 0) => box.left >= 0 && box.top >= 0 && box.right <= win.width && box.bottom <= win.height && !rects.some(rect => hits(box, rect, air));
  // Along a row from the pill's own side to the other, the first free place.
  const row = (top, one, rects, air = 0, from = gap, to = win.width - gap) => {
    const last = to - one.width, right = corner.endsWith('right');
    for (let step = 0; from + step <= last; step += 8) {
      const left = right ? last - step : from + step;
      if (free(at(left, top, one), rects, air)) return { left: Math.round(left), top: Math.round(top) };
    }
    return null;
  };
  const off = [...panels, ...busy];
  const above = Math.min(...panels.map(panel => panel.top)), below = Math.max(...panels.map(panel => panel.bottom));
  for (const one of [size, small]) {
    const tiny = one === small;
    const spot = spots(one).find(place => free(at(place.left, place.top, one), off));
    if (spot) return { ...spot, small: tiny };
    // Where only just the pill fits, it sits in the middle of the strip.
    const over = above - one.height, under = win.height - below - one.height;
    const strip = (over >= 0 && row(Math.floor(over - Math.min(8, over / 2)), one, off)) || (under >= 0 && row(Math.ceil(below + Math.min(8, under / 2)), one, off));
    if (strip) return { ...strip, small: tiny };
  }
  const sheet = panels.at(-1), taken = [...controls(), ...busy];
  for (let top = Math.max(0, sheet.top + 3); top + small.height <= Math.min(sheet.bottom, win.height); top += 8) {
    const place = row(top, small, taken, 4, Math.max(0, sheet.left) + 8, Math.min(win.width, sheet.right) - 8);
    if (place) return { ...place, small: true };
  }
  return { ...(row(8, small, busy) || { left: gap, top: 8 }), small: true };
}
