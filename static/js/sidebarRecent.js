// The sidebar's Recent list (David, 2026-12-09: "on the sidebar in Recent showcase chats from the past 3 days"). Pure
// rules, no page; sidebarNav.js draws them and scripts/test_sidebar_recent.cjs checks them.
// - A chat is recent when its last activity (updated_at) falls on today or the two calendar days before it, by this
//   device's clock and time zone. The line is a local midnight, worked out from the date (never "now minus 72 hours"),
//   so a daylight-saving change never moves it. A clock a little ahead (a stamp in the future) still counts as recent.
// - Chats working now are listed under Active instead, never twice.
// - Nested chats keep their family (chatFamilyTree.js): a family is ordered by its newest chat and shown whole; only a
//   first family bigger than the cap is cut. The list stops at RECENT_ROWS rows; the rest are a link to the Chats popout.
import { familyBlocks } from './chatFamilyTree.js';

export const RECENT_DAYS = 3;
export const RECENT_ROWS = 7;   // fits under Pinned above the foot at 900 px tall, with room for the link

// The first second of the window: local midnight, RECENT_DAYS - 1 days before today.
export function recentSince(now = new Date(), days = RECENT_DAYS) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1)).getTime() / 1000;
}

// The next local midnight, when the window moves on by a day.
export function nextMidnight(now = new Date()) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
}

const stamp = session => Number(session?.updated_at) || 0;

/**
 * @param {object[]} sessions  the chat list (/api/sessions)
 * @param {{now?: Date, running?: Set<string>, rows?: number, folded?: Set<string>}} [options]
 * @returns {{entries: object[], total: number, more: number}} entries are familyOrder entries to draw, in order; total is
 *   every recent chat; more is how many of them the cap left out.
 */
export function recentChats(sessions, { now = new Date(), running = new Set(), rows = RECENT_ROWS, folded } = {}) {
  const since = recentSince(now);
  const list = (sessions || []).filter(session => session?.id && !running.has(session.id) && stamp(session) >= since)
    .sort((a, b) => stamp(b) - stamp(a));
  const newest = block => Math.max(stamp(block.top.session), ...block.below.map(entry => stamp(entry.session)));
  const blocks = [...familyBlocks(list, folded).values()].sort((a, b) => newest(b) - newest(a));
  const entries = [];
  let drawn = 0, listed = 0;
  for (const block of blocks) {
    let family = [block.top, ...block.below];
    let visible = family.filter(entry => !entry.hidden).length;
    // A family that would run past the cap waits for Chats. The first one always shows, cut at the cap if it is that big
    // (its later chats are counted in `more`), so one large open family can never fill the sidebar.
    if (entries.length && drawn + visible > rows) break;
    if (visible > rows) {
      let seen = 0;
      const cut = family.findIndex(entry => !entry.hidden && ++seen > rows);
      family = family.slice(0, cut); visible = rows;
    }
    entries.push(...family);
    drawn += visible; listed += family.length;
  }
  return { entries, total: list.length, more: list.length - listed };
}
