// Weeks run Sunday to Saturday (David, 2026-11-17): the Calendar tab's month and week views and the
// New chat Calendar card share these few rules, so a Monday-start assumption lives nowhere else.
// Pure: no DOM, tested by scripts/test_calendar_week.cjs.

export const WEEK_STARTS_ON = 0;  // Date#getDay(): 0 is Sunday
export const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const WEEKDAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

// The column (0 is the first, Sunday) a date sits in.
export const weekColumn = date => (date.getDay() - WEEK_STARTS_ON + 7) % 7;

// Midnight of the first day of the week a date is in.
export function weekStart(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - weekColumn(date));
}

// One month as rows of 7 cells: null before the 1st, the day number after, null after the last day to
// finish the final week. `columnOf(day)` is the column a day number lands in.
export function monthGrid(year, month) {
  const lead = weekColumn(new Date(year, month, 1));
  const days = new Date(year, month + 1, 0).getDate();
  const cells = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
  while (cells.length % 7) cells.push(null);
  return { lead, days, weeks: cells.length / 7, cells, columnOf: day => (lead + day - 1) % 7 };
}
