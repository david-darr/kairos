// The minimized call's pill over a sheet (static/js/callPillPlace.js): always somewhere, never on a control or under the
// window's own buttons. Plain node, the rules only; the drawn pill: ui-smoke --bots-voice-only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const { pillPlace, hits } = await import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync('static/js/callPillPlace.js', 'utf8')).toString('base64'));
  const size = { width: 420, height: 58 }, small = { width: 196, height: 46 }, rect = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height });
  const run = (width, height, sheet, { corner = 'bottom-right', controls = [], app = false, mac = false } = {}) => {
    const win = { width, height }, busy = [app && rect(width - 148, 0, 148, 40), mac && rect(0, 0, 78, 40)].filter(Boolean); let read = 0;
    const spots = one => [corner, ...['bottom-right', 'bottom-left', 'top-right', 'top-left'].filter(at => at !== corner)].map(at => ({ left: at.endsWith('left') ? 16 : width - one.width - 16, top: at.startsWith('top') ? 72 : height - one.height - 16 }));
    const place = pillPlace({ win, corner, spots, size, small, panels: [sheet], busy, controls: () => { read++; return controls; } });
    const box = rect(place.left, place.top, (place.small ? small : size).width, (place.small ? small : size).height);
    assert.ok(box.left >= 0 && box.top >= 0 && box.right <= width && box.bottom <= height, `inside the window at ${width}x${height}`);
    assert.ok(!busy.some(b => hits(b, box)), `clear of the window's own buttons at ${width}x${height}`);
    assert.ok(!controls.some(c => hits(c, box)), `on no control at ${width}x${height}`);
    return { ...place, on: hits(box, sheet), read };
  };
  const settings = (width, height) => { const w = Math.min(1200, width * .94), h = Math.min(820, height * .86); return rect((width - w) / 2, (height - h) / 2, w, h); };
  // The title row, as Settings has it: its words at the left, minimize and close at the right, search and pages below.
  const parts = s => [rect(s.left + 20, s.top + 16, 90, 20), rect(s.right - 90, s.top + 8, 36, 36), rect(s.right - 48, s.top + 8, 36, 36), rect(s.left + 20, s.top + 70, 260, 40), rect(s.left + 300, s.top + 70, 500, 300)];

  let got = run(1440, 900, rect(620, 350, 200, 200));
  assert.deepEqual([got.left, got.top, got.small, got.on], [1004, 826, false, false], 'a small sheet: the person’s own corner');
  got = run(1440, 900, rect(600, 0, 840, 900));
  assert.deepEqual([got.left, got.small, got.on], [16, false, false], 'that corner taken: another one');
  got = run(1440, 900, settings(1440, 900));
  assert.deepEqual([got.small, got.on, got.read], [false, false, 0], 'Settings: whole, in the strip above it');
  got = run(1440, 900, settings(1440, 900), { app: true });
  assert.ok(!got.on && got.left + size.width <= 1440 - 148, 'in the Windows app Hang up is never under the window’s Close');
  got = run(1440, 900, settings(1440, 900), { corner: 'bottom-left', app: true, mac: true });
  assert.ok(!got.on && got.left >= 78, 'nor under a Mac’s lights');
  got = run(1300, 700, settings(1300, 700));
  assert.deepEqual([got.small, got.on], [true, false], 'a lower window: small, still off Settings');
  for (const [width, height] of [[1300, 640], [1100, 540], [900, 420], [800, 360]]) for (const app of [false, true]) for (const corner of ['bottom-right', 'top-left']) {
    const sheet = settings(width, height); got = run(width, height, sheet, { app, corner, controls: parts(sheet) });
    assert.ok(got.small && got.on && got.top < sheet.top + 8, `${width}x${height}: small, on the empty stretch of the title row`);
  }
  for (const app of [false, true]) {
    const full = rect(0, app ? 40 : 0, 1100, app ? 500 : 540); got = run(1100, 540, full, { app, controls: parts(full) });
    assert.ok(got.small && got.on, 'Settings pulled over the whole window');
  }
  got = run(1100, 540, rect(0, 180, 1100, 360));
  assert.deepEqual([got.small, got.on], [false, false], 'a sheet pulled down: the room above it');
  got = run(1100, 540, rect(0, 0, 1100, 470));
  assert.deepEqual([got.small, got.on, got.top], [false, false, 476], 'a sheet pushed up: the room below it');
  // Nothing on the sheet is free: still in the window, whole, and pressable (it is drawn over the sheet).
  const packed = rect(0, 0, 600, 300), place = pillPlace({ win: { width: 600, height: 300 }, corner: 'bottom-right', spots: () => [{ left: 164, top: 226 }], size, small, panels: [packed], controls: () => [packed] });
  assert.deepEqual([place.small, place.top, place.left], [true, 8, 388], 'and with no free place at all it is at the very top');
  console.log('call pill place: ok');
})().catch(error => { console.error(error); process.exit(1); });
