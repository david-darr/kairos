// itemsByDay must answer exactly what itemsOnDay answers for each day, in the same order, for every kind of event.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
  const dir = path.join(__dirname, '../static/js');
  // googleCalendar.js imports the app; take only the two pure functions out of it.
  const source = fs.readFileSync(path.join(dir, 'googleCalendar.js'), 'utf8');
  const grab = name => { const at = source.indexOf(`export function ${name}`); let depth = 0, i = source.indexOf('{', at);
    for (let j = i; j < source.length; j++) { if (source[j] === '{') depth++; else if (source[j] === '}' && --depth === 0) return source.slice(at + 7, j + 1); } };
  const code = `${grab('dateOnly')}\n${grab('itemsOnDay')}\n${grab('itemsByDay')}\nreturn { dateOnly, itemsOnDay, itemsByDay };`;
  const { itemsOnDay, itemsByDay } = new Function(code)();

  let seed = 7;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const first = new Date(2026, 9, 25);   // spans the end of daylight time in many zones
  const iso = (d) => d.toISOString();
  const items = [];
  const day0 = first.getTime();
  for (let n = 0; n < 400; n++) {
    const kind = n % 6;
    const start = new Date(day0 + (rnd() * 50 - 4) * 86400000);
    if (kind === 0) { const k = start.toISOString().slice(0, 10); items.push({ all_day: true, start: k, end: k, source: 'note' }); }
    else if (kind === 1) { const s = new Date(start); const e = new Date(start.getTime() + Math.ceil(rnd() * 5) * 86400000);
      items.push({ all_day: true, start: s.toISOString().slice(0, 10), end: e.toISOString().slice(0, 10), source: 'google' }); }
    else if (kind === 2) items.push({ all_day: true, start: start.toISOString().slice(0, 10), end: new Date(start.getTime() + 2 * 86400000).toISOString().slice(0, 10), end_exclusive: true, source: 'calendar' });
    else if (kind === 3) items.push({ start: iso(start), end: iso(new Date(start.getTime() + rnd() * 5 * 86400000)), source: 'calendar' });
    else if (kind === 4) items.push({ start: iso(start), source: 'calendar' });
    else items.push({ start: iso(start), end: iso(start), source: 'google' });
  }
  items.push({ start: 'not a date', source: 'calendar' }, { start: iso(first), end: iso(new Date(first.getTime() - 3600000)), source: 'x' });
  // A moment exactly at midnight, and one ending at it.
  items.push({ start: iso(first), end: iso(first), source: 'x' }, { start: iso(new Date(first.getTime() - 3600000)), end: iso(first), source: 'x' });
  for (const count of [1, 7, 42]) {
    const fast = itemsByDay(items, first, count);
    for (let i = 0; i < count; i++) {
      const day = new Date(first); day.setDate(day.getDate() + i);
      assert.deepEqual(fast[i], itemsOnDay(items, day), `day ${i} of ${count}`);
    }
  }
  console.log('PASS: calendar day index matches the per-day filter for all-day, ranged, open-ended, zero-length and invalid events.');
})().catch(error => { console.error(error); process.exit(1); });
