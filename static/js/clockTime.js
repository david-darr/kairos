// A message's time of day ("9:41 AM"), as toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) writes it. That call
// builds a new formatter each time, about 0.3 ms on a laptop, once per message as a conversation opens (2026-12-22); this
// keeps one, made again when the computer's time zone changes.
let clock = null, clockZone = null;
export function clockTime(seconds) {
  const zone = new Date().getTimezoneOffset();
  if (!clock || zone !== clockZone) { clock = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' }); clockZone = zone; }
  const at = new Date(seconds * 1000);
  return Number.isNaN(at.getTime()) ? 'Invalid Date' : clock.format(at);
}

// "at 3:00 PM", or "on Friday, Jan 4 at 9:00 AM" when it is not today: when a usage limit is over.
export function atTime(seconds, now = Date.now() / 1000) {
  const day = value => new Date(value * 1000).toDateString();
  const date = day(seconds) === day(now) ? '' : `on ${new Date(seconds * 1000).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })} `;
  return `${date}at ${clockTime(seconds)}`;
}
