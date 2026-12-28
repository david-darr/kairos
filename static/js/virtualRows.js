// A long list drawn as only the rows near the screen (2.4.0 Chats Workspace, host feature workspace_large_repos): the file tree
// of a repository with a hundred thousand paths, and a diff with ten thousand rewritten lines, keep a few dozen rows in the page.
// Pure: which rows to draw and the empty space above and below them. Tested by scripts/test_large_repos.cjs; measured by
// scripts/bench_large_repos.cjs.
export const ROW_HEIGHT = 28;      // a tree row, px (chat-workspace.css .cw-tree.is-virtual)
export const OVERSCAN = 12;        // rows kept above and below the screen, so a quick scroll never shows an empty edge
export const MIN_ROWS = 300;       // below this the plain list is as cheap and keeps its simple behaviour

/** The slice to draw: { start, end } (end exclusive) and the padding that keeps the scroll height right. */
export function windowOf({ count, rowHeight = ROW_HEIGHT, scrollTop = 0, viewHeight = 600, overscan = OVERSCAN } = {}) {
  const total = Math.max(0, count | 0);
  if (!total) return { start: 0, end: 0, padTop: 0, padBottom: 0 };
  const first = Math.min(total - 1, Math.max(0, Math.floor(scrollTop / rowHeight)));
  const last = Math.min(total, Math.ceil((scrollTop + viewHeight) / rowHeight));
  const start = Math.max(0, first - overscan), end = Math.min(total, Math.max(last, first + 1) + overscan);
  return { start, end, padTop: start * rowHeight, padBottom: (total - end) * rowHeight };
}
/** Whether a list of this length is drawn windowed. */
export const worthWindowing = count => count >= MIN_ROWS;
/** The scrollTop that brings row `index` into view (the least movement), for keyboard focus on a row that is not drawn. */
export function scrollFor(index, { scrollTop, viewHeight, rowHeight = ROW_HEIGHT }) {
  const top = index * rowHeight, bottom = top + rowHeight;
  if (top < scrollTop) return top;
  if (bottom > scrollTop + viewHeight) return bottom - viewHeight;
  return scrollTop;
}
