// Which hidden makes give up their running viewer (2.4.0 Chats item 5B, host feature makes_evict_hidden): a make that is not showing
// and is expensive to keep (an app: a sandboxed frame running its own page) is let go and replaced by its picture. Pure: makesEvict
// in chatContent.js applies it. Tested by scripts/test_makes_evict.cjs.
export const KEEP_HIDDEN = 1;         // the most recently shown hidden app stays live, so a quick switch back costs nothing
export const IDLE_MS = 30_000;        // a hidden app younger than this is never let go

/** The tabs to evict. A tab: { id, expensive, active, evicted, shownAt }. */
export function evictions(tabs, now, { keep = KEEP_HIDDEN, idle = IDLE_MS } = {}) {
  const hidden = tabs.filter(tab => tab.expensive && !tab.active && !tab.evicted)
    .sort((a, b) => (b.shownAt || 0) - (a.shownAt || 0));
  return hidden.slice(keep).filter(tab => now - (tab.shownAt || 0) >= idle).map(tab => tab.id);
}
/** The picture a let-go app leaves behind: its thumbnail at the revision it showed. */
export const thumbFor = (makeId, version) => `/api/makes/${makeId}/thumb?v=${version}`;
