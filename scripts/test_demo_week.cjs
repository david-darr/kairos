// The demo's Weekly plan is a plan: seven days from today, two or three short lines each, with what the demo's own calendar holds.
const assert = require('node:assert/strict');
const factory = require('../demo/fixtures.js');
const RealDate = Date, url = new URL('http://localhost/api/chat/artifacts/content?url=/generated-files/fedcba987654_weekly-plan.md');
const day = d => d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }), clock = d => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

for (const at of ['2026-12-25T09:20:00', '2026-12-25T21:40:00', '2027-02-28T12:00:00', '2027-03-12T23:59:00']) {
  global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [at])); } static now() { return new RealDate(at).getTime(); } };
  try {
    const demo = factory(), body = demo.media(url).body, days = body.split(/^## /m).slice(1).map(part => { const [head, ...rest] = part.trim().split('\n'); return { head, lines: rest.filter(l => l.startsWith('- ')).map(l => l.slice(2)) }; });
    assert.ok(body.startsWith('# Planning the week\n'), at);
    assert.deepEqual(days.map(d => d.head), Array.from({ length: 7 }, (_, n) => { const d = new RealDate(at); d.setDate(d.getDate() + n); return day(d); }), at);
    for (const d of days) { assert.ok(d.lines.length >= 2 && d.lines.length <= 3, `${at} ${d.head}: ${d.lines}`); for (const l of d.lines) assert.ok(l.length <= 60, l); }
    assert.equal(new Set(days.flatMap(d => d.lines.filter(l => !l.includes('Google planning days')))).size, days.flatMap(d => d.lines.filter(l => !l.includes('Google planning days'))).length, 'no line twice');
    for (const e of [...demo.data.events, ...demo.data.googleEvents].filter(e => !e.completed && !e.all_day)) {
      const d = new RealDate(e.start), on = days.find(x => x.head === day(d));
      assert.ok(on.lines.includes(`${clock(d)} ${e.title}`), `${at}: ${e.title} stands on its own day at its own time`);
    }
  } finally { global.Date = RealDate; }
}
console.log('demo week: ok');
