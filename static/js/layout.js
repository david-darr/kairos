// The sidebar's and Home's layout (David, 2026-10-07): which tabs sit in
// which sidebar group and in what order, which are hidden, and the order and
// visibility of the New chat cards (kept under `home` and `hiddenHome`). Set in Settings > Layout (views/layoutPanel.js),
// saved on this device per user like Appearance, and applied live: changes
// fire `kairos:layout`, which app.js (the sidebar) and views/home.js follow.

export const SIDEBAR_GROUPS = [
  { id: "main", label: "" },
  { id: "workspace", label: "Workspace" },
  { id: "intelligence", label: "Intelligence" },
];
// The New chat cards (2026-11-17; they replaced Home's dashboard panels). `on` cards show until switched off,
// the rest start off. The Automations card keeps the tab's internal id `tasks`. Tab cards ("tab:<slug>:<id>")
// join these when an approved tab offers one, and start off.
export const HOME_SECTIONS = [
  { id: "usage", label: "Model usage", hint: "5-hour and weekly rings", group: "builtin", on: true },
  { id: "calendar", label: "Calendar", hint: "This month", group: "builtin", on: true },
  { id: "vault", label: "Vault", hint: "Notes, map, today", group: "builtin", on: true },
  { id: "notes", label: "Notes", hint: "Due and overdue", group: "kairos" },
  { id: "library", label: "Library", hint: "New files", group: "kairos" },
  { id: "mail", label: "Mail", hint: "Needs a reply", group: "kairos" },
  { id: "tasks", label: "Automations", hint: "Runs and failures", group: "kairos" },
];
// Home's old panels that a saved layout may still name, and the card that took each one's place.
const LEGACY_HOME = { models: "usage", schedule: "calendar" };
// Home is never hidden: it's the way back from anywhere.
export const ALWAYS_SHOWN = "home";

const DEFAULT_GROUPS = {
  main: ["home", "chat"],
  workspace: ["notes", "library", "calendar", "email", "tasks"],  // Designs live in Library (2026-10-22).
  intelligence: ["tool-store", "cookbook"],
};
// The desktop sidebar's pinned strip (desktop redesign, 2026-10-28): tab
// icons under Search, chosen in Settings > Layout or the strip's Edit. Bots is a mode of Kairos with its own row
// under Home (2026-11-17, David: Bots gets its own button), so it is no longer a default pin; a layout that
// already pins it keeps the pin saved, and the sidebar draws the row only (app.js adds the tab to the desktop sidebar).
export const DEFAULT_PINS = ["notes", "library", "calendar", "email", "tasks"];
// The top of the desktop sidebar (David, 2026-11-17): Home, Chats, Kip (2026-12-04) and Bots always lead it, and any other tab can join
// them under Bots (CRM, say), up to MAX_TOP. Set from a tab's right-click menu, by dragging a pin up in Edit, or in
// Settings > Layout. A tab up there is drawn once: its pin, if it has one, stays saved and comes back when it leaves.
export const FIXED_TOP = ["home", "chat", "kip", "botsHome"];
export const MAX_TOP = 6;
// How the window's open tabs show (routes plan, 2026-12-09; David chose T1): "t1" browser-style tabs in the top bar,
// "t3" only a tab count that opens a shelf. Saved here with the layout; Settings offers it once the tab strip lands.
export const TAB_STYLES = ["t1", "t3"];
const defaults = () => ({
  tabStyle: "t1",
  groups: structuredClone(DEFAULT_GROUPS), hiddenTabs: [], pinned: DEFAULT_PINS.slice(), top: [],
  home: HOME_SECTIONS.map((s) => s.id), hiddenHome: HOME_SECTIONS.filter((s) => !s.on).map((s) => s.id),
});

let layout = defaults(), storageKey = "", known = [], cards = [];

const ids = (value, maxLength = 80) => Array.isArray(value) ? [...new Set(value.filter((v) => typeof v === "string" && v.length < maxLength))] : [];
const tabCardId = (id) => id.startsWith("tab:");
function normalize(raw = {}) {
  const value = defaults();
  if (raw.groups && typeof raw.groups === "object") {
    for (const { id } of SIDEBAR_GROUPS) value.groups[id] = ids(raw.groups[id]);
    // A tab saved in two groups keeps its first place.
    const seen = new Set();
    for (const { id } of SIDEBAR_GROUPS) value.groups[id] = value.groups[id].filter((tab) => !seen.has(tab) && seen.add(tab));
  }
  if (TAB_STYLES.includes(raw.tabStyle)) value.tabStyle = raw.tabStyle;
  value.hiddenTabs = ids(raw.hiddenTabs).filter((tab) => tab !== ALWAYS_SHOWN);
  // Home is a fixed row above the strip, so it is never pinned. A layout saved
  // before pins existed gets the default strip.
  if (Array.isArray(raw.pinned)) {
    let list = ids(raw.pinned).filter((tab) => tab !== ALWAYS_SHOWN);
    // Over the cap, pins that are kept but cannot be shown (a tab no longer installed) go first, never a newly added one.
    if (list.length > 18 && known.length) {
      const here = new Set([...known.map((t) => t.id), "botsHome"]);
      let over = list.length - 18;
      list = list.filter((id) => !(over > 0 && !here.has(id) && over--));
    }
    value.pinned = list.slice(0, 18);
  }
  if (Array.isArray(raw.top)) value.top = ids(raw.top).filter((tab) => !FIXED_TOP.includes(tab)).slice(0, MAX_TOP);
  // Cards: an old layout's Models and Upcoming panels become Model usage and Calendar; its other panels are
  // gone. A card the saved layout never knew starts as its default (the first three on, the rest off).
  const homeIds = HOME_SECTIONS.map((s) => s.id);
  const knownCard = (id) => homeIds.includes(id) || tabCardId(id);
  const renamed = (list) => ids(list, Infinity).map((id) => LEGACY_HOME[id] || id);
  const saved = renamed(raw.home), savedHidden = renamed(raw.hiddenHome);
  const order = [...new Set(saved.filter(knownCard))];
  value.home = [...order, ...homeIds.filter((id) => !order.includes(id))];
  value.hiddenHome = [...new Set(savedHidden.filter(knownCard))];
  for (const { id, on } of HOME_SECTIONS) {
    if (!saved.includes(id) && !on && !value.hiddenHome.includes(id)) value.hiddenHome.push(id);
  }
  return value;
}

export function initLayout(username) {
  cards = [];
  storageKey = "kairos:layout:v1:" + String(username || "local");
  try { layout = normalize(JSON.parse(localStorage.getItem(storageKey) || "{}")); }
  catch { layout = defaults(); }
}

export function getLayout() { return structuredClone(layout); }
export function tabStyle() { return layout.tabStyle; }
export function setTabStyle(style) { if (TAB_STYLES.includes(style) && style !== layout.tabStyle) saveLayout({ ...layout, tabStyle: style }); }

export function saveLayout(next) {
  layout = normalize(next);
  try { localStorage.setItem(storageKey, JSON.stringify(layout)); } catch { /* applies for this visit */ }
  document.dispatchEvent(new CustomEvent("kairos:layout"));
}
export function resetSidebarLayout() { const d = defaults(); saveLayout({ ...layout, groups: d.groups, hiddenTabs: [], pinned: d.pinned, top: [] }); }

// The pinned tabs that exist and are shown, in their saved order.
export function pinnedTabs(tabIds) { return layout.pinned.filter((id) => tabIds.includes(id) && !layout.hiddenTabs.includes(id)); }
export function setPinned(pinned) { saveLayout({ ...layout, pinned }); }
// The tabs added to the top of the sidebar that exist and are shown, in their saved order.
export function topTabs(tabIds) { return layout.top.filter((id) => tabIds.includes(id) && !layout.hiddenTabs.includes(id)); }
export function setTop(top) { saveLayout({ ...layout, top }); }
export function resetHomeLayout() {
  const tabIds = layout.home.filter(tabCardId);
  saveLayout({ ...layout, home: [...defaults().home, ...tabIds], hiddenHome: [...defaults().hiddenHome, ...tabIds] });
}

// Remember placement even when a tab is off. Only newly discovered cards
// default to hidden; a successful empty response changes availability alone.
export function setHomeCards(next) {
  // A tab's own icon markup is never kept: the cards draw no tab-supplied markup.
  cards = next.map(({ id, title, tab_name, slug, shipped, size }) => ({ id, title, tab_name, slug, shipped: !!shipped, size }));
  const added = cards.map(c => c.id).filter(id => tabCardId(id) && !layout.home.includes(id));
  if (added.length) saveLayout({ ...layout, home: [...layout.home, ...added], hiddenHome: [...layout.hiddenHome, ...added] });
}
export function knownHomeCards() { return cards.slice(); }

// Every tab the sidebar can show ({id, label, svg}), as app.js last built it,
// custom tabs included, for the Layout page and the phone's More sheet to list.
export function setKnownTabs(tabs) { known = tabs.map(({ id, label, svg }) => ({ id, label, svg })); }
export function knownTabs() { return known.slice(); }

// The sidebar's groups with every known tab placed exactly once: where it
// was saved, else in its default group, else (a custom tab) at the end of
// the last group. Hidden tabs are left out unless asked for.
export function sidebarLayout(tabIds, { includeHidden = false } = {}) {
  const placed = new Set();
  const groups = SIDEBAR_GROUPS.map((g) => ({ ...g, ids: layout.groups[g.id].filter((id) => tabIds.includes(id) && !placed.has(id) && placed.add(id)) }));
  for (const id of tabIds) {
    if (placed.has(id)) continue;
    const home = SIDEBAR_GROUPS.find((g) => DEFAULT_GROUPS[g.id].includes(id)) || SIDEBAR_GROUPS.at(-1);
    groups.find((g) => g.id === home.id).ids.push(id);
    placed.add(id);
  }
  if (!includeHidden) for (const g of groups) g.ids = g.ids.filter((id) => id === ALWAYS_SHOWN || !layout.hiddenTabs.includes(id));
  return groups;
}

export function homeLayout() { return { order: layout.home.slice(), hidden: layout.hiddenHome.slice() }; }
