// Where the floating call's window goes (2.4.0 step D, Designs/Chats/spec.md "Moving it"). Pure functions over plain
// display objects ({ id, workArea: { x, y, width, height } }), with no Electron import, so
// scripts/test_call_float_placement.cjs checks every edge and screen without one. All numbers are DIPs.
//
// The person moves the ROW (the light, the controls, End). The window is a larger transparent box around it that also
// holds what opens from the row: the typing piece, the talk bubbles and the two menus. They open above the row and
// from its right edge; below it when there is no room above, and from its left edge at the far left of a screen.

const ROW = { width: 230, height: 40 };
const WINDOW = { width: 480, height: 440 };
const PAD = 20;          // room for the pieces' shadow between the row and the window's edge
const EDGE = 16;         // the first place: bottom right, this far from the edges
const ROOM_ABOVE = 250;  // the speaker menu's height and a little air

const finite = value => typeof value === 'number' && Number.isFinite(value);
const rowSize = size => ({
  width: finite(size?.width) && size.width >= 120 && size.width <= 400 ? Math.round(size.width) : ROW.width,
  height: finite(size?.height) && size.height >= 24 && size.height <= 80 ? Math.round(size.height) : ROW.height,
});

// The display a row belongs to: the one its centre is on, else the nearest, else the primary.
function displayFor(displays, place, size, primaryId) {
  const cx = place.x + size.width / 2, cy = place.y + size.height / 2;
  const inside = displays.find(d => cx >= d.workArea.x && cx < d.workArea.x + d.workArea.width && cy >= d.workArea.y && cy < d.workArea.y + d.workArea.height);
  if (inside) return inside;
  const far = d => { const a = d.workArea; return Math.hypot(Math.max(a.x - cx, 0, cx - (a.x + a.width)), Math.max(a.y - cy, 0, cy - (a.y + a.height))); };
  return [...displays].sort((a, b) => far(a) - far(b))[0] || displays.find(d => d.id === primaryId) || displays[0];
}

// The row's place: where it was dropped, kept fully on the screen it is on; with none saved, bottom right of the
// primary screen. It never snaps anywhere.
function rowPlace(saved, displays, primaryId, size) {
  const row = rowSize(size);
  if (saved && finite(saved.x) && finite(saved.y)) {
    const area = displayFor(displays, saved, row, primaryId).workArea;
    return { x: Math.round(Math.min(area.x + Math.max(0, area.width - row.width), Math.max(area.x, saved.x))),
      y: Math.round(Math.min(area.y + Math.max(0, area.height - row.height), Math.max(area.y, saved.y))) };
  }
  const area = (displays.find(d => d.id === primaryId) || displays[0]).workArea;
  return { x: area.x + area.width - row.width - EDGE, y: area.y + area.height - row.height - EDGE };
}

// Which way things open from the row at `place` on its screen.
function sidesFor(place, displays, primaryId, size) {
  const row = rowSize(size), area = displayFor(displays, place, row, primaryId).workArea;
  return { down: place.y - area.y < ROOM_ABOVE, left: place.x + row.width + PAD - WINDOW.width < area.x };
}

// The window around a row at `place`: the row sits in the window's corner on the side things do not open toward.
function windowBounds(place, sides, size) {
  const row = rowSize(size);
  return { x: sides.left ? place.x - PAD : place.x + row.width + PAD - WINDOW.width,
    y: sides.down ? place.y - PAD : place.y + row.height + PAD - WINDOW.height, width: WINDOW.width, height: WINDOW.height };
}

module.exports = { ROW, WINDOW, PAD, EDGE, ROOM_ABOVE, rowSize, displayFor, rowPlace, sidesFor, windowBounds };
