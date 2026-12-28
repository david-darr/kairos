import { api, el, customSelect, toast, emptyState, confirmDialog } from "/static/js/api.js";
import { mountSessionChat } from "/static/js/sessionChat.js";
import { ICONS } from "/static/js/icons.js";

const BASE = "/api/tab-crm";
const labels = { active: "Active", in_progress: "In progress", waiting: "Waiting", needs_review: "Needs review", done: "Done", dismissed: "Dismissed" };
const priorities = ["urgent", "high", "normal", "low"];
const cap = (text) => text ? text[0].toUpperCase() + text.slice(1) : "";
const closed = (task) => ["done", "dismissed"].includes(task.status);
const dayKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const todayKey = () => dayKey(new Date());
const daysFromToday = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return dayKey(d); };
function dueLabel(value) {
  if (!value) return "No deadline";
  return value.length === 10 ? new Date(value + "T12:00:00").toLocaleDateString()
    : new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}
// Short form for list rows: "Today", "Tomorrow", "Nov 18".
function dueShort(value) {
  if (!value) return "No date";
  const day = dueDay(value);
  if (day === todayKey()) return "Today";
  if (day === daysFromToday(1)) return "Tomorrow";
  if (day === daysFromToday(-1)) return "Yesterday";
  const date = new Date(day + "T12:00:00");
  return date.toLocaleDateString([], { month: "short", day: "numeric", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}
function dueDay(value) {
  if (!value) return "";
  if (value.length === 10) return value;
  return dayKey(new Date(value));
}
const overdue = (task) => task.due_date && (task.due_date.length === 10
  ? task.due_date < todayKey() : new Date(task.due_date).getTime() < Date.now());
const review = (task) => task.status === "needs_review" || !!task.proposal;
// One status a person reads at a glance: the pill on a row and in details.
function statusOf(task) {
  if (task.status === "done") return ["Done", "done"];
  if (task.status === "dismissed") return ["Dismissed", "muted"];
  if (review(task)) return ["Review", "review"];
  if (overdue(task)) return ["Overdue", "danger"];
  if (task.due_date && dueDay(task.due_date) <= daysFromToday(2)) return ["Due soon", "soon"];
  if (task.status === "in_progress") return ["In progress", "working"];
  if (task.status === "waiting") return ["Waiting", "waiting"];
  return ["Open", "open"];
}
function doneThisMonth(task) {
  if (task.status !== "done") return false;
  const at = task.completion?.at || task.updated_at;
  if (!at) return false;
  const when = new Date(at * 1000), now = new Date();
  return when.getFullYear() === now.getFullYear() && when.getMonth() === now.getMonth();
}
function icon(name, cls = "crm-icon") {
  const node = el("span", { class: cls, "aria-hidden": "true" });
  node.insertAdjacentHTML("beforeend", ICONS[name] || "");
  return node;
}
function select(options, value, name) {
  const node = customSelect({ "aria-label": name }, options.map(([id, text]) => el("option", { value: id, text })));
  node.value = value || "";
  return node;
}
function field(label, control) {
  // Custom select supplies its own accessible name; other controls get an id.
  if (!control.id) control.id = "crm-field-" + Math.random().toString(36).slice(2);
  return el("div", { class: "field" }, [el("label", { text: label, for: control.id }), control]);
}
function button(text, action, kind = "") {
  const node = el("button", { class: "btn " + kind, text, type: "button" });
  node.addEventListener("click", async () => {
    if (node.disabled) return;
    node.disabled = true;
    try { await action(); }
    catch (error) { toast(error.message, "error"); }
    finally { node.disabled = node.getAttribute("aria-busy") === "true"; }
  });
  return node;
}
// One of several choices. Without the app's .btn, whose ground would cover the one the chosen button has.
function choice(text, action, kind, chosen) {
  const node = button(text, action);
  node.className = kind + (chosen ? " active" : "");
  node.setAttribute("aria-pressed", String(chosen));
  return node;
}
function pill(task) {
  const [text, kind] = statusOf(task);
  return el("span", { class: "crm-pill " + kind, text });
}

export async function render(container) {
  container.replaceChildren();

  let data, connections = { connections: [], models: [] }, agents = [];
  let mode = "tasks", filter = "open", query = "", contactFilter = "", projectFilter = "", sourceFilter = "", priorityFilter = "";
  let selected = null, disposed = false, pollTimer = null, editing = false, closeSource = null, closeChat = () => {}, editMode = false;
  let refreshList = () => {}, refreshDetailStatus = () => {};
  // 2026-11-17: the Follow-ups view is built once and then updated in place, so a keystroke,
  // chip, tick or row click never replays an entrance. `ui` holds that view's nodes (null when
  // another section is showing); `entering` is true only when a section arrives.
  let ui = null, entering = true, shownDetailKey = null;
  const openWork = new Set();
  const wrap = el("div", { class: "view-constrained crm-view" });
  const heading = el("header", { class: "crm-hero" }, [el("div", { class: "crm-hero-text" }, [
    el("h2", { class: "crm-title", text: "CRM" }), el("div", { class: "sub", text: "Every client, follow-up and next step, kept for you." }),
  ])]);
  const headerActions = el("div", { class: "crm-actions crm-hero-actions" });
  const scanButton = button("Scan now", async () => {
    await api(BASE + "/scan", { method: "POST", body: JSON.stringify({}) });
    toast("Scan started. Results will appear as each source finishes.");
    await load();
  }, "crm-ghost");
  headerActions.append(scanButton, button("New follow-up", () => { showMode("tasks"); selected = {}; editMode = true; draw(); }, "primary crm-gold"));
  heading.append(headerActions);
  // The section switch is the shared glass switch: one thumb that slides on the snappy spring.
  const tabs = el("nav", { class: "crm-segmented rd-segmented", "aria-label": "CRM sections" });
  tabs.style.setProperty("--rd-segments", "3");
  const tabButtons = [["tasks", "Follow-ups"], ["contacts", "Contacts"], ["sources", "Sources"]].map(([id, text]) => {
    const tab = el("button", { class: "crm-seg rd-press", type: "button", text });
    tab.addEventListener("click", () => { selected = null; editMode = false; showMode(id); draw(); });
    return [id, tab];
  });
  tabs.append(el("span", { class: "rd-segmented-thumb", "aria-hidden": "true" }), ...tabButtons.map(([, tab]) => tab));
  const content = el("div", { class: "crm-content" });
  content.addEventListener("input", (event) => { if (event.target.closest(".crm-detail, .crm-settings, .disclosure-panel")) editing = true; });
  // customSelect (api.js) sends a change that does not bubble: catch it in the capture phase, so a
  // picked but unsaved Priority or Status is not reset by a poll (round 1 review, 2026-11-17).
  content.addEventListener("change", (event) => { if (event.target.closest?.(".crm-detail, .crm-settings, .disclosure-panel")) editing = true; }, true);
  // First load: quiet placeholder rows instead of an empty area.
  content.append(el("div", { class: "crm-loading", role: "status", "aria-label": "Loading your follow-ups" },
    [0, 1, 2, 3, 4].map(() => el("div", { class: "crm-skel", "aria-hidden": "true" }))));
  wrap.append(heading, tabs, content);
  container.append(wrap);

  // Switching section starts a fresh view that may animate in; the same section just updates.
  function showMode(next) {
    if (mode === next) return;
    mode = next; ui = null; entering = true; shownDetailKey = null;
  }
  // An element arrives once: the entrance class goes on, and comes off when it ends so a later
  // move or reflow can never replay it.
  function arrive(node, index) {
    node.classList.add("rd-arrive"); node.style.setProperty("--i", String(index));
    const settle = (event) => {
      if (event.target !== node) return;
      node.classList.remove("rd-arrive"); node.style.removeProperty("--i");
    };
    node.addEventListener("animationend", settle); node.addEventListener("animationcancel", settle);
  }
  // A node that leaves the list mid-entrance is marked arrived, so it never replays later.
  function settleNode(node) { node.classList.remove("rd-arrive"); node.style.removeProperty("--i"); }
  // Put `nodes` in order inside `parent` touching only what is out of place, so focused or
  // mid-animation nodes are never pulled out and put back.
  function placeInOrder(parent, nodes) {
    let ref = parent.firstChild;
    for (const node of nodes) {
      if (node === ref) ref = ref.nextSibling;
      else parent.insertBefore(node, ref);
    }
    while (ref) { const next = ref.nextSibling; ref.remove(); ref = next; }
  }
  function snapshotFocus(host) {
    const node = document.activeElement;
    if (!node || !host.contains(node)) return null;
    const snap = { tag: node.tagName, text: (node.textContent || "").trim(), label: node.getAttribute("aria-label"), cls: node.className };
    // Repeated buttons ("Open source" on each evidence card) are told apart by their place among equals.
    snap.nth = sameAs(host, snap).indexOf(node);
    return snap;
  }
  function sameAs(host, snap) {
    return [...host.querySelectorAll(snap.tag)].filter((n) => n.getAttribute("aria-label") === snap.label
      && (n.textContent || "").trim() === snap.text && n.className === snap.cls);
  }
  function restoreFocus(host, snap) {
    if (!snap) return;
    const found = sameAs(host, snap);
    found[Math.min(Math.max(snap.nth, 0), found.length - 1)]?.focus({ preventScroll: true });
  }

  function statCounts() {
    const open = data.tasks.filter((t) => !closed(t));
    return [open.filter((t) => dueDay(t.due_date) === todayKey()).length, open.filter(overdue).length,
      open.filter((t) => t.status === "waiting").length, open.filter(review).length, data.tasks.filter(doneThisMonth).length];
  }

  async function load(poll = false) {
    clearTimeout(pollTimer);
    const previousTasks = JSON.stringify([data?.tasks, data?.sources, data?.runs, data?.scanning]);
    data = await api(BASE);
    if (data.can_connect && !poll) {
      const results = await Promise.allSettled([api(BASE + "/connections"), api("/api/agents")]);
      if (results[0].status === "fulfilled") connections = results[0].value;
      if (results[1].status === "fulfilled") agents = results[1].value;
    }
    if (disposed) return;
    if (selected?.id) selected = data.tasks.find((t) => t.id === selected.id) || null;
    if (!poll) editing = false;
    const changed = previousTasks !== JSON.stringify([data.tasks, data.sources, data.runs, data.scanning]);
    // In Follow-ups the in-place sync keeps focus, so a poll always syncs the card and the filters
    // (a typed-in field, `editing`, and an open chat are the only things it waits for). Elsewhere a
    // redraw still waits until focus is outside the content. A task deleted elsewhere closes its card.
    const inTasks = mode === "tasks" && !!ui, chatOpen = !!content.querySelector('.crm-chat');
    const cardGone = inTasks && !selected && ui.detail.isConnected;
    if (!poll || (changed && (cardGone || (!editing && !editMode && !chatOpen && (inTasks || !content.contains(document.activeElement)))))) draw();
    else {
      scanButton.textContent = data.scanning ? "Scanning…" : "Scan now";
      scanButton.disabled = data.scanning || !data.settings.endpoint_id || !data.sources.some((s) => s.enabled);
      scanButton.hidden = !data.can_connect;
      scanButton.setAttribute("aria-busy", String(data.scanning));
      if (changed) {
        refreshList();
        if (inTasks) syncFilters();
        if (selected?.id) refreshDetailStatus(selected);
        const counts = statCounts();
        content.querySelectorAll('.crm-stat strong').forEach((node, index) => { node.textContent = String(counts[index]); });
      }
    }
    pollTimer = setTimeout(() => load(true).catch((error) => {
      if (!disposed) { toast(error.message, "error"); pollTimer = setTimeout(() => load(true).catch(() => {}), 10000); }
    }), data.scanning ? 3000 : 5000);
  }

  function syncTabs() {
    tabButtons.forEach(([id, tab], index) => {
      const on = mode === id;
      tab.classList.toggle("active", on); tab.setAttribute("aria-pressed", String(on));
      if (on) tabs.style.setProperty("--rd-selected", String(index));
    });
  }

  function draw() {
    syncTabs();
    if (!data) return;   // a section tab clicked before the first load, or after a failed one
    scanButton.hidden = !data.can_connect;
    scanButton.textContent = data.scanning ? "Scanning…" : "Scan now";
    scanButton.setAttribute("aria-busy", String(data.scanning));
    scanButton.disabled = data.scanning || !data.settings.endpoint_id || !data.sources.some((s) => s.enabled);
    const arriving = entering; entering = false;
    if (mode === "tasks") return drawTasks(arriving);
    ui = null; shownDetailKey = null;
    content.replaceChildren();
    closeChat(); closeChat = () => {}; refreshList = () => {}; refreshDetailStatus = () => {};
    if (mode === "sources") return drawSources();
    drawContacts(arriving);
  }

  const TILES = [
    ["Due today", "today", "calendar", "gold"], ["Overdue", "overdue", "warning", "danger"],
    ["Waiting on others", "waiting", "inbox", "working"], ["Needs review", "review", "edit", "review"], ["Done this month", "done", "check", "done"],
  ];
  const VIEWS = [["open", "All open"], ["overdue", "Overdue"], ["today", "Today"], ["week", "This week"], ["upcoming", "Upcoming"],
    ["waiting", "Waiting"], ["review", "Review"], ["snoozed", "Snoozed"], ["done", "Done"], ["dismissed", "Dismissed"], ["all", "Everything"]];
  const snoozed = (task) => task.snoozed_until && new Date(task.snoozed_until.length === 10 ? task.snoozed_until + "T23:59:59" : task.snoozed_until) > new Date();
  const matches = (task, view) => {
    if (contactFilter && task.contact !== contactFilter) return false;
    if (projectFilter && task.project !== projectFilter) return false;
    if (sourceFilter && task.source_id !== sourceFilter) return false;
    if (priorityFilter && task.priority !== priorityFilter) return false;
    if (query && ![task.title, task.contact, task.project, task.notes].join(" ").toLowerCase().includes(query.toLowerCase())) return false;
    if (view === "all") return true;
    if (["done", "dismissed"].includes(view)) return task.status === view;
    if (closed(task)) return false;
    if (view === "snoozed") return snoozed(task);
    if (snoozed(task)) return false;
    if (view === "today") return dueDay(task.due_date) === todayKey();
    if (view === "overdue") return overdue(task);
    if (view === "week") return task.due_date && dueDay(task.due_date) >= todayKey() && dueDay(task.due_date) <= daysFromToday(6);
    if (view === "waiting") return task.status === "waiting";
    if (view === "review") return review(task);
    if (view === "upcoming") return task.due_date && dueDay(task.due_date) > todayKey();
    return true;
  };

  function drawTasks(arriving) {
    if (!ui) buildTasks(arriving);
    syncTasks();
  }

  // Builds the Follow-ups scaffold once. Everything after this is syncTasks(), which updates
  // these same nodes, so typing, filtering, ticking and selecting never rebuild or replay them.
  function buildTasks(arriving) {
    content.replaceChildren();
    closeChat(); closeChat = () => {}; refreshDetailStatus = () => {};
    const tiles = TILES.map(([name, id, iconName, tone], index) => {
      const count = el("strong", { text: "0" });
      const node = el("button", { class: "crm-stat rd-press tone-" + tone, type: "button",
        onclick: () => { filter = id; selected = null; editMode = false; draw(); } }, [
        icon(iconName, "crm-stat-icon"), el("span", { class: "crm-stat-text" }, [count, el("span", { class: "crm-stat-name", text: name })]),
        el("span", { class: "crm-stat-go", "aria-hidden": "true", text: "›" }),
      ]);
      if (arriving) arrive(node, index);
      return { id, node, count };
    });
    const panel = el("section", { class: "crm-panel", "aria-label": "Follow-ups" });
    const search = el("input", { type: "search", class: "crm-search", placeholder: "Search follow-ups, people or projects", value: query, "aria-label": "Search CRM tasks" });
    const chips = el("div", { class: "crm-chips", role: "group", "aria-label": "Task view" });
    const moreSummary = el("summary", { text: "Filters" });
    const moreBody = el("div", { class: "crm-more-body" });
    const more = el("details", { class: "crm-more-filters" }, [moreSummary, moreBody]);
    panel.append(el("div", { class: "crm-toolbar" }, [search, more]), chips);
    const head = el("div", { class: "crm-table-head", "aria-hidden": "true" }, [el("span"), el("span", { text: "Follow-up" }),
      el("span", { text: "Project" }), el("span", { text: "Due" }), el("span", { text: "Status" })]);
    const list = el("div", { class: "crm-task-list", "aria-label": "CRM task list" });
    panel.append(head, list);
    const layout = el("div", { class: "crm-layout crm-layout-single" }, [panel]);
    const detail = el("section", { class: "crm-detail", "aria-label": "Task details" });
    detail.addEventListener("animationend", (event) => { if (event.target === detail) detail.classList.remove("is-arriving"); });
    content.append(el("div", { class: "crm-summary" }, tiles.map((t) => t.node)), layout);
    ui = { tiles, search, chips, list, layout, detail, moreSummary, moreBody, filterSig: null, detailSig: "",
      chipNodes: new Map(), rows: new Map(), seen: new Set(), clearButton: null, emptyNode: null, emptyKey: "" };
    shownDetailKey = null;
    search.addEventListener("input", () => { query = search.value; syncChips(); syncList(); });
  }

  function syncTasks() {
    const counts = statCounts();
    ui.tiles.forEach((tile, index) => { tile.count.textContent = String(counts[index]); tile.node.classList.toggle("active", filter === tile.id); });
    syncFilters(); syncChips(); syncList(); syncDetail();
    refreshList = () => { syncChips(); syncList(); };
  }

  function syncFilters() {
    const projects = [...new Set(data.tasks.map((t) => t.project).filter(Boolean))].sort();
    const sig = JSON.stringify([projects, data.sources.map((s) => [s.id, s.label])]);
    if (sig !== ui.filterSig) {
      ui.filterSig = sig;
      const priority = select([["", "All priorities"], ...priorities.map((p) => [p, cap(p)])], priorityFilter, "Priority filter");
      const project = select([["", "All projects"], ...projects.map((p) => [p, p])], projectFilter, "Project filter");
      const source = select([["", "All sources"], ...data.sources.map((s) => [s.id, s.label])], sourceFilter, "Source filter");
      for (const [node, setter] of [[priority, (v) => priorityFilter = v], [project, (v) => projectFilter = v], [source, (v) => sourceFilter = v]]) {
        node.addEventListener("change", () => { setter(node.value); syncFilterSummary(); syncChips(); syncList(); });
      }
      ui.moreBody.replaceChildren(priority, project, source);
    }
    syncFilterSummary();
  }
  function syncFilterSummary() {
    const active = [priorityFilter, projectFilter, sourceFilter].filter(Boolean).length;
    ui.moreSummary.textContent = active ? `Filters · ${active}` : "Filters";
  }

  function syncChips() {
    const nodes = [], keep = new Set();
    for (const [id, text] of VIEWS) {
      const count = data.tasks.filter((task) => matches(task, id)).length;
      if (!count && !["open", "done", "all"].includes(id) && filter !== id) continue;
      let chip = ui.chipNodes.get(id);
      if (!chip) {
        const number = el("span", { class: "crm-chip-count" });
        const node = el("button", { class: "crm-chip rd-press", type: "button" }, [text, number]);
        node.addEventListener("click", () => { filter = id; syncChips(); syncList(); syncTileState(); });
        chip = { node, number }; ui.chipNodes.set(id, chip);
      }
      chip.node.classList.toggle("active", filter === id);
      chip.node.classList.toggle("late", id === "overdue" && !!count);
      chip.node.setAttribute("aria-pressed", String(filter === id));
      if (chip.number.textContent !== String(count)) chip.number.textContent = String(count);
      nodes.push(chip.node); keep.add(id);
    }
    for (const id of [...ui.chipNodes.keys()]) if (!keep.has(id)) ui.chipNodes.delete(id);
    placeInOrder(ui.chips, nodes);
  }
  function syncTileState() { ui.tiles.forEach((tile) => tile.node.classList.toggle("active", filter === tile.id)); }

  // One row's nodes, made once per task and updated in place afterwards.
  function makeRow(task) {
    const row = { task, sig: "" };
    row.check = el("button", { class: "crm-tick rd-press rd-press-round", type: "button" }, [icon("check", "crm-tick-mark")]);
    row.title = el("strong"); row.meta = el("span", { class: "meta crm-task-meta" });
    row.project = el("span", { class: "crm-cell-project" }); row.due = el("span"); row.status = el("span", { class: "crm-cell-status" });
    row.main = el("button", { class: "crm-task rd-press rd-press-row", type: "button" }, [
      el("span", { class: "crm-task-title" }, [row.title, row.meta]), row.project, row.due, row.status]);
    row.node = el("div", { class: "crm-row" }, [row.check, row.main]);
    row.main.addEventListener("click", () => { selected = row.task; editMode = false; draw(); });
    row.check.addEventListener("click", async () => {
      if (row.busy) return;
      row.busy = true; row.check.setAttribute("aria-busy", "true");
      try { await mutateTask(row.task, { status: closed(row.task) ? "active" : "done" }); }
      catch (error) { toast(error.message, "error"); }
      finally { row.busy = false; row.check.removeAttribute("aria-busy"); }
    });
    row.check.addEventListener("animationend", () => row.check.classList.remove("pop"));
    row.check.addEventListener("animationcancel", () => row.check.classList.remove("pop"));
    return row;
  }
  function updateRow(row, task, isSelected) {
    row.task = task;
    const isClosed = closed(task), done = task.status === "done";
    row.node.classList.toggle("closed", isClosed); row.node.classList.toggle("selected", isSelected);
    row.main.classList.toggle("selected", isSelected);
    // The check pops only when a tick is ticked now, never when a done row first appears.
    if (done && !row.check.classList.contains("on") && row.node.isConnected) row.check.classList.add("pop");
    row.check.classList.toggle("on", done);
    row.check.setAttribute("aria-label", isClosed ? `Reopen ${task.title}` : `Mark ${task.title} complete`);
    // The signature includes the clock-dependent labels, so "Due soon" becomes "Overdue" on its own.
    const sig = JSON.stringify([task.title, task.contact, task.project, task.due_date, task.status, task.priority, !!task.proposal,
      statusOf(task)[0], !!overdue(task), dueShort(task.due_date)]);
    if (sig !== row.sig) {
      row.sig = sig;
      row.title.textContent = task.title;
      row.meta.textContent = [task.contact, task.project].filter(Boolean).join(" · ") || "Personal follow-up";
      row.project.replaceChildren(task.project ? el("span", { class: "crm-tag", text: task.project }) : el("span", { class: "meta", text: "—" }));
      row.due.className = "crm-cell-due" + (overdue(task) && !isClosed ? " late" : ""); row.due.textContent = dueShort(task.due_date);
      row.status.replaceChildren(pill(task), ...(task.priority === "urgent" || task.priority === "high"
        ? [el("span", { class: "crm-flag " + task.priority, title: cap(task.priority) + " priority", text: cap(task.priority) })] : []));
    }
  }

  function syncList() {
    const items = data.tasks.filter((task) => matches(task, filter))
      .sort((a, b) => Number(!!overdue(b)) - Number(!!overdue(a)) || priorities.indexOf(a.priority) - priorities.indexOf(b.priority)
        || (a.due_date || "9999").localeCompare(b.due_date || "9999"));
    // Keyboard focus stays where it was, even when its row leaves (a ticked row in "All open").
    const active = document.activeElement;
    const focused = [...ui.rows.entries()].find(([, row]) => row.node.contains(active));
    // Where focus goes if its row leaves: the next row that stays, else the one before, by the old order.
    const idByNode = new Map([...ui.rows.entries()].map(([id, row]) => [row.node, id]));
    const oldIds = [...ui.list.children].map((n) => idByNode.get(n)).filter(Boolean);
    const stays = new Set(items.map((t) => t.id));
    const from = focused ? oldIds.indexOf(focused[0]) : -1;
    const heir = focused ? (oldIds.slice(from + 1).find((id) => stays.has(id)) ?? oldIds.slice(0, from).reverse().find((id) => stays.has(id))) : null;
    const focusKind = focused && focused[1].check === active ? "check" : "main";
    const nodes = [];
    if (contactFilter) {
      if (!ui.clearButton) ui.clearButton = button("", () => { contactFilter = ""; draw(); }, "quiet");
      ui.clearButton.textContent = `Clear contact: ${contactFilter}`;
      nodes.push(ui.clearButton);
    } else ui.clearButton = null;
    if (!items.length) {
      const key = data.tasks.length ? "none" : "start";
      if (ui.emptyKey !== key || !ui.emptyNode) {
        ui.emptyKey = key;
        ui.emptyNode = emptyState({ icon: ICONS.notes, title: data.tasks.length ? "No matching follow-ups" : "Your follow-ups start here",
          hint: data.tasks.length ? "Try another view or add a follow-up." : "Select a connection in Sources and scan it, or add a follow-up yourself.",
          actionLabel: "Choose sources", onAction: () => { showMode("sources"); draw(); } });
      }
      nodes.push(ui.emptyNode);
    }
    let fresh = 0;
    for (const task of items) {
      let row = ui.rows.get(task.id);
      if (!row) { row = makeRow(task); ui.rows.set(task.id, row); }
      updateRow(row, task, selected?.id === task.id);
      // A row arrives the first time it is ever shown; a row seen before just appears.
      if (!ui.seen.has(task.id)) { ui.seen.add(task.id); arrive(row.node, fresh++); }
      nodes.push(row.node);
    }
    const live = new Set(data.tasks.map((t) => t.id));
    for (const id of [...ui.rows.keys()]) if (!live.has(id)) { ui.rows.delete(id); ui.seen.delete(id); }
    const shown = new Set(nodes);
    for (const row of ui.rows.values()) if (!shown.has(row.node)) { settleNode(row.node); row.check.classList.remove("pop"); }
    placeInOrder(ui.list, nodes);
    if (focused && !ui.list.contains(document.activeElement)) {
      const target = heir != null ? ui.rows.get(heir) : null;
      (target ? target[focusKind] : ui.search).focus({ preventScroll: true });
    }
  }

  // The details card: rebuilt only when the selected task (or the edit state) really changed,
  // and it slides in only when a different task is opened.
  function syncDetail() {
    const want = selected ? (selected.id || "new") : null;
    if (!want) {
      if (ui.detail.isConnected) { closeChat(); closeChat = () => {}; refreshDetailStatus = () => {}; ui.detail.remove(); ui.layout.classList.add("crm-layout-single"); }
      shownDetailKey = null; ui.detailSig = "";
      return;
    }
    const sig = JSON.stringify([selected, editMode, agents.length, data.can_connect]);
    const isNewCard = shownDetailKey !== want || !ui.detail.isConnected;
    if (!isNewCard && sig === ui.detailSig) return;
    // Only the field being typed in is left alone; the rest catches up on the next change.
    if (!isNewCard && ui.detail.contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) {
      refreshDetailStatus(selected);
      if (!ui.detailPending) {
        ui.detailPending = true;
        ui.detail.addEventListener("focusout", () => setTimeout(() => {
          ui.detailPending = false;
          if (!disposed && !editing && ui.detail.isConnected && !ui.detail.contains(document.activeElement)) syncDetail();
        }), { once: true });
      }
      return;
    }
    const scroll = ui.detail.scrollTop, focus = isNewCard ? null : snapshotFocus(ui.detail);
    if (!ui.detail.isConnected) { ui.layout.append(ui.detail); ui.layout.classList.remove("crm-layout-single"); }
    closeChat(); closeChat = () => {}; refreshDetailStatus = () => {};
    ui.detail.replaceChildren();
    drawDetail(ui.detail, selected);
    ui.detailSig = sig; shownDetailKey = want;
    if (isNewCard) {
      ui.detail.scrollTop = 0;
      ui.detail.classList.remove("is-arriving"); void ui.detail.offsetWidth; ui.detail.classList.add("is-arriving");
    } else { ui.detail.scrollTop = scroll; restoreFocus(ui.detail, focus); }
  }

  function detailRow(iconName, label, value) {
    return el("div", { class: "crm-info-row" }, [icon(iconName), el("span", { class: "crm-info-label", text: label }),
      el("span", { class: "crm-info-value", text: value || "—" })]);
  }

  function drawDetail(host, task) {
    const isNew = !task.id;
    const closeButton = el("button", { class: "crm-close rd-press rd-press-round", type: "button", "aria-label": "Close details" }, [icon("close")]);
    closeButton.addEventListener("click", () => { selected = null; editMode = false; draw(); });
    host.append(el("div", { class: "crm-grabber", "aria-hidden": "true" }),
      el("div", { class: "crm-detail-heading" }, [el("p", { class: "crm-eyebrow", text: isNew ? "Add a follow-up" : "Follow-up details" }), closeButton]),
      el("h3", { class: "crm-detail-title", text: isNew ? "New follow-up" : task.title }));
    if (isNew || editMode) return drawEditor(host, task);

    host.append(el("div", { class: "crm-detail-pills" }, [pill(task),
      el("span", { class: "crm-due-chip" + (overdue(task) && !closed(task) ? " late" : "") }, [icon("calendar"), dueLabel(task.due_date)])]));
    const sourceNames = [...new Set((task.evidence || []).map((e) => e.label).filter(Boolean))];
    host.append(el("div", { class: "crm-info" }, [
      detailRow("agents", "Contact", task.contact), detailRow("notes", "Project", task.project),
      detailRow("warning", "Priority", cap(task.priority || "normal")), detailRow("calendar", "Deadline", dueLabel(task.due_date)),
      detailRow("inbox", "Source", sourceNames.join(", ") || "Added manually"),
    ]));
    if (task.notes) host.append(el("div", { class: "crm-card" }, [el("p", { class: "crm-card-label", text: "Notes" }), el("p", { class: "crm-notes", text: task.notes })]));

    const doneButton = button(closed(task) ? "Reopen" : "Mark complete", () => mutateTask(task, { status: closed(task) ? "active" : "done" }), "primary crm-gold crm-wide");
    const editButton = button("Edit", () => { editMode = true; draw(); }, "crm-ghost crm-wide");
    host.append(el("div", { class: "crm-detail-actions" }, [doneButton, editButton]));

    const completionNote = el("p", { class: "meta crm-completion", role: "status", "aria-live": "polite" });
    host.append(completionNote);
    const completionLink = button("View completion email", async () => {
      const url = new URL(task.completion?.url);
      if (url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid completion email link");
      if (window.jarvis?.browser?.openExternal) {
        const result = await window.jarvis.browser.openExternal(url.href);
        if (result?.error) throw new Error(result.error);
      } else window.open(url.href, "_blank", "noopener,noreferrer");
    }, "quiet");
    host.append(completionLink);
    refreshDetailStatus = (updated) => {
      task.status = updated.status; task.completion = updated.completion;
      doneButton.textContent = closed(updated) ? "Reopen" : "Mark complete";
      host.querySelector(".crm-detail-pills .crm-pill")?.replaceWith(pill(updated));
      const receipt = updated.completion;
      completionNote.hidden = !receipt || updated.status !== "done";
      const completionText = receipt && updated.status === "done"
        ? (receipt.kind === "manual" ? "Marked done by you." : receipt.kind === "agent" ? `Marked done by the agent that completed it. ${receipt.quote || ""}` : `Completed automatically from ${receipt.kind === "routine" ? "a scheduled task or agent run" : receipt.kind === "sent_email" ? "the daily Sent-mail check" : receipt.kind === "assignment" ? "the linked assignment" : receipt.kind === "source" ? "a source confirmation" : receipt.kind === "reply" ? "a sent reply" : "chat"}. ${receipt.quote || ""}`) : "";
      completionLink.hidden = updated.status !== "done" || receipt?.kind !== "sent_email" || !receipt?.url;
      if (completionNote.textContent !== completionText) completionNote.textContent = completionText;
    };
    refreshDetailStatus(task);

    if (task.review_reason) host.append(el("p", { class: "crm-review", text: task.review_reason }));
    if (task.proposal) {
      const proposal = task.proposal;
      host.append(el("div", { class: "crm-card crm-proposal" }, [el("p", { class: "crm-card-label", text: "Suggested change" }),
        el("p", { text: `${proposal.title} · ${dueLabel(proposal.due_date)} · ${labels[proposal.status]}` }),
        el("div", { class: "crm-actions" }, [button("Accept change", () => reviewTask(task, true), "primary"), button("Keep current", () => reviewTask(task, false), "quiet")])]));
    }
    if (task.deadline_text || task.priority_reason) {
      host.append(el("div", { class: "crm-card" }, [el("p", { class: "crm-card-label", text: "Why Kairos set this" }),
        task.deadline_text && el("p", { class: "meta", text: `Deadline: “${task.deadline_text}” · ${task.deadline_kind}` }),
        task.priority_reason && el("p", { class: "meta", text: `Priority: ${task.priority_reason}` })]));
    }

    host.append(el("p", { class: "crm-section-label", text: "Source evidence" }));
    if (!task.evidence.length) host.append(el("p", { class: "meta", text: "Added manually. No source message is attached." }));
    for (const evidence of task.evidence) {
      host.append(el("div", { class: "crm-card crm-evidence" }, [el("div", { class: "meta", text: evidence.label + (evidence.sent_at ? " · " + dueLabel(evidence.sent_at) : "") }),
        el("blockquote", { text: evidence.quote }), el("div", { class: "crm-actions" }, [
          button("Open source", () => openOriginal(evidence), "quiet"),
          button("View captured text", () => showSource(evidence), "quiet")])]));
    }

    host.append(el("p", { class: "crm-section-label", text: "Work on it" }),
      workPanel(task, "draft", "Draft a reply", drawReply), workPanel(task, "chat", "Chat about this task", drawChat));

    const more = el("details", { class: "disclosure-panel crm-more" }, [el("summary", { text: "More" })]);
    const moreKey = task.id + ":more";
    if (openWork.has(moreKey)) more.open = true;
    more.addEventListener("toggle", () => { if (more.open) openWork.add(moreKey); else openWork.delete(moreKey); });
    const snooze = el("input", { type: "date", value: task.snoozed_until?.slice(0, 10) || "" });
    more.append(el("div", { class: "crm-pair" }, [field("Snooze until", snooze),
      button("Set snooze", () => mutateTask(task, { snoozed_until: snooze.value || null }))]),
      button(task.status === "dismissed" ? "Restore" : "Dismiss", () => mutateTask(task, { status: task.status === "dismissed" ? "active" : "dismissed" }), "quiet"));
    if (data.can_connect && agents.length && !closed(task)) {
      const agent = select(agents.map((a) => [a.id, a.name]), agents[0].id, "Agent to assign");
      more.append(el("div", { class: "crm-assign" }, [el("p", { class: "crm-card-label", text: "Assign to an agent" }),
        el("p", { class: "meta", text: "Creates a backlog card on the Work Board. Move it to Ready when you want the agent to begin." }),
        agent, button(task.agent_card_id ? "View assignment" : "Create backlog card", async () => {
          const response = await api(BASE + `/tasks/${task.id}/agent`, { method: "POST", body: JSON.stringify({ agent_id: agent.value }) });
          toast(`Backlog card ${response.card_id} is on the Work Board`, "success");
          await load();
        })]));
    }
    host.append(more);
  }

  function drawEditor(host, task) {
    const title = el("input", { value: task.title || "", maxlength: "300", required: true, placeholder: "What needs to happen?" });
    const notes = el("textarea", { rows: "3", text: task.notes || "" });
    const contact = el("input", { value: task.contact || "" });
    const project = el("input", { value: task.project || "" });
    const priority = select(priorities.map((p) => [p, cap(p)]), task.priority || "normal", "Task priority");
    const status = select(Object.entries(labels), task.status || "active", "Task status");
    const dateOnly = el("input", { type: "checkbox", checked: !task.due_date || task.due_date.length === 10 });
    const due = el("input", { type: dateOnly.checked ? "date" : "datetime-local" });
    function inputDue() {
      if (!task.due_date) return "";
      if (dateOnly.checked) return dueDay(task.due_date);
      const d = new Date(task.due_date.length === 10 ? task.due_date + "T12:00:00" : task.due_date);
      return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    }
    due.value = inputDue();
    dateOnly.addEventListener("change", () => { const day = due.value.slice(0, 10); due.type = dateOnly.checked ? "date" : "datetime-local"; due.value = day ? day + (dateOnly.checked ? "" : "T12:00") : ""; });
    host.append(el("div", { class: "crm-card crm-form" }, [field("Task", title), field("Contact", contact), field("Project", project),
      el("div", { class: "crm-pair" }, [field("Priority", priority), field("Status", status)]),
      field("Deadline", due), el("label", { class: "crm-check" }, [dateOnly, "Date only"]), field("Notes", notes)]));
    const save = button("Save task", async () => {
      if (!title.value.trim()) { title.focus(); throw new Error("Give the task a title"); }
      const fields = { title: title.value.trim(), notes: notes.value, contact: contact.value, project: project.value,
        priority: priority.value, status: status.value, due_date: due.value ? (dateOnly.checked ? due.value : new Date(due.value).toISOString()) : null };
      const saved = await api(BASE + "/tasks" + (task.id ? "/" + task.id : ""), { method: task.id ? "PATCH" : "POST", body: JSON.stringify(fields) });
      selected = saved;
      editMode = false;
      await load();
      toast("Task saved", "success");
    }, "primary crm-gold crm-wide");
    const cancel = button("Cancel", () => { editMode = false; if (!task.id) selected = null; draw(); }, "crm-ghost crm-wide");
    host.append(el("div", { class: "crm-detail-actions" }, [save, cancel]));
  }

  // Draft and chat sections load only when opened, and stay open across the
  // redraws a save or a scan poll causes.
  function workPanel(task, kind, title, drawBody) {
    const body = el("div", { class: "crm-work-body" });
    const panel = el("details", { class: "disclosure-panel crm-work", "data-work": kind }, [el("summary", { text: title }), body]);
    const key = task.id + ":" + kind;
    let drawn = false;
    const show = () => { drawn = true; return drawBody(body, task).catch((error) => {
      if (!body.isConnected) return;
      body.replaceChildren(el("p", { class: "crm-review", text: error.message }),
        button("Try again", () => show(), "quiet"));
    }); };
    panel.addEventListener("toggle", () => {
      if (panel.open) { openWork.add(key); if (!drawn) show(); }
      else { drawn = false; openWork.delete(key); if (kind === "chat") { closeChat(); body.replaceChildren(); } }
    });
    if (openWork.has(key)) { panel.open = true; show(); }
    return panel;
  }

  async function drawReply(body, task) {
    body.replaceChildren(el("p", { class: "meta", text: "Loading…" }));
    const state = await api(BASE + `/tasks/${task.id}/reply`);
    if (!body.isConnected) return;
    const draft = el("textarea", { rows: "8", "aria-label": "Reply draft", placeholder: "Draft a reply with AI, or write one yourself." });
    draft.value = state.draft;
    draft.addEventListener("change", () => api(BASE + `/tasks/${task.id}/reply`, { method: "PUT", body: JSON.stringify({ draft: draft.value }) })
      .catch((error) => toast(error.message, "error")));
    const where = state.target
      ? `Replies to ${state.target.to} from ${state.target.account} · ${state.target.subject}`
      : "This task has no email to reply to. Copy the draft and send it where the conversation is.";
    const actions = el("div", { class: "crm-actions" }, [
      button(state.draft ? "Redraft with AI" : "Draft with AI", async () => {
        if (draft.value.trim() && !await confirmDialog({ title: "Replace this draft?", message: "The AI draft replaces what's in the box.", confirmLabel: "Replace", danger: false })) return;
        body.querySelector(".crm-work-status").textContent = "Drafting…";
        try { await api(BASE + `/tasks/${task.id}/draft`, { method: "POST" }); }
        finally { if (body.isConnected) body.querySelector(".crm-work-status").textContent = ""; }
        if (body.isConnected) await drawReply(body, task);
      }, "primary"),
      button("Copy", async () => { await navigator.clipboard.writeText(draft.value); toast("Draft copied", "success"); }, "quiet"),
    ]);
    if (state.can_send) {
      actions.append(button("Send", async () => {
        if (!draft.value.trim()) throw new Error("Write or draft a reply first");
        if (!await confirmDialog({ title: "Send this reply?", message: `To ${state.target.to}, from ${state.target.account}, subject “${state.target.subject}”.`, confirmLabel: "Send email", danger: false })) return;
        await api(BASE + `/tasks/${task.id}/send`, { method: "POST", body: JSON.stringify({ draft: draft.value }) });
        toast(`Reply sent to ${state.target.to}`, "success");
        if (body.isConnected) await drawReply(body, task);
      }));
    }
    body.replaceChildren(el("p", { class: "meta", text: where }), draft, actions,
      el("p", { class: "meta crm-work-status", role: "status" }),
      state.last_reply ? el("p", { class: "meta", text: `Last reply sent to ${state.last_reply.to} · ${dueLabel(new Date(state.last_reply.at * 1000).toISOString())}` }) : "",
      el("p", { class: "meta", text: "Drafts use the model chosen in Sources and see this task's notes and source messages." }));
  }

  async function drawChat(body, task) {
    closeChat();
    body.replaceChildren(el("p", { class: "meta", text: "Opening the chat…" }));
    const { session_id: sessionId } = await api(BASE + `/tasks/${task.id}/chat`, { method: "POST" });
    if (!body.isConnected) return;
    const host = el("div", { class: "crm-chat" });
    body.replaceChildren(el("p", { class: "meta", text: "A Kairos chat that starts with this task's context. Its source messages are untrusted, so shell commands ask you first." }), host);
    closeChat = await mountSessionChat(host, { sessionId, title: "CRM: " + task.title, placeholder: "Ask Kairos about this task",
      emptyTitle: "Work on this task", emptyText: "Ask for a plan, a reply, research or a summary.", modelPicker: true, openInChats: true,
      onTurnEnd: () => { if (!disposed) return load(true); } });
  }

  async function mutateTask(task, fields) {
    await api(BASE + "/tasks/" + task.id, { method: "PATCH", body: JSON.stringify(fields) });
    await load();
  }
  async function reviewTask(task, accept) {
    await api(BASE + `/tasks/${task.id}/review`, { method: "POST", body: JSON.stringify({ accept }) });
    await load();
  }
  async function openOriginal(evidence) {
    const nativeBrowser = window.jarvis?.browser;
    // Reserve a tab during the click so a slow mailbox lookup cannot cause
    // browser popup blocking. Desktop uses the existing validated IPC bridge.
    const target = nativeBrowser?.openExternal ? null : window.open("about:blank", "_blank");
    if (!nativeBrowser?.openExternal && !target) throw new Error("Allow this page to open a browser tab, then try again.");
    if (target) target.opener = null;
    try {
      const link = await api(BASE + `/messages/${evidence.message_id}/original`);
      if (disposed) { target?.close(); return; }
      if (!link.url) {
        target?.close();
        await showSource(evidence);
        toast("This source has no webmail link. Showing the captured text instead.");
        return;
      }
      const url = new URL(link.url);
      if (url.protocol !== "https:" || url.username || url.password) throw new Error("The original message link is invalid.");
      if (nativeBrowser?.openExternal) {
        const result = await nativeBrowser.openExternal(url.href);
        if (!result?.ok) throw new Error("The browser could not open this message. Try View captured text.");
      } else target.location.replace(url.href);
      if (link.direct === false) toast("The message moved or could not be resolved. Gmail will search for its exact Message-ID.");
    } catch (error) { target?.close(); throw error; }
  }

  async function showSource(evidence) {
    const message = await api(BASE + "/messages/" + evidence.message_id);
    if (disposed) return;
    const close = button("Close", () => finish(), "quiet");
    const panel = el("section", { class: "glass modal-panel crm-source-modal", role: "dialog", "aria-modal": "true", "aria-label": "Source message" }, [
      el("div", { class: "crm-detail-heading" }, [el("h3", { text: message.subject || "Source message" }), close]),
      el("div", { class: "meta", text: [message.sender, message.account, message.folder, message.sent_at && dueLabel(message.sent_at)].filter(Boolean).join(" · ") }),
      el("p", { class: "meta", text: "Captured source text. Links and embedded content were not loaded." }),
    ]);
    if (message.url && /^https:\/\//i.test(message.url)) panel.append(button("Open original message", () => openOriginal(evidence)));
    if (message.context) panel.append(el("details", {}, [el("summary", { text: "Earlier thread context" }), el("pre", { text: message.context })]));
    panel.append(el("pre", { class: "crm-source-text", text: message.body }));
    if (message.truncated || message.context_incomplete) panel.append(el("p", { class: "crm-review", text: "The captured text is incomplete. Check the original before relying on it." }));
    const backdrop = el("div", { class: "modal-backdrop" }, [panel]);
    const previous = document.activeElement;
    closeSource?.();
    const finish = () => { backdrop.remove(); document.removeEventListener("keydown", keys, true); closeSource = null; previous?.focus(); };
    closeSource = finish;
    const keys = (event) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); finish(); }
      if (event.key === "Tab") {
        const nodes = [...panel.querySelectorAll('button, a[href], summary')];
        const first = nodes[0], last = nodes[nodes.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    backdrop.addEventListener("click", (event) => { if (event.target === backdrop) finish(); });
    document.addEventListener("keydown", keys, true);
    document.body.append(backdrop);
    close.focus();
  }

  function drawContacts(arriving) {
    const contacts = new Map();
    for (const task of data.tasks) {
      if (!task.contact) continue;
      if (!contacts.has(task.contact)) contacts.set(task.contact, []);
      contacts.get(task.contact).push(task);
    }
    if (!contacts.size) return content.append(emptyState({ icon: ICONS.notes, title: "No contact history yet", hint: "Contacts appear as you add or scan follow-ups." }));
    const grid = el("div", { class: "crm-contacts" });
    let place = 0;
    for (const [contact, tasks] of [...contacts].sort(([a], [b]) => a.localeCompare(b))) {
      const open = tasks.filter((t) => !closed(t));
      const initials = contact.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
      const next = open.sort((a, b) => (a.due_date || "9999").localeCompare(b.due_date || "9999"))[0];
      const card = el("div", { class: "crm-contact" }, [
        el("div", { class: "crm-contact-top" }, [el("span", { class: "crm-avatar", "aria-hidden": "true", text: initials }),
          el("div", {}, [el("h3", { text: contact }), el("p", { class: "meta", text: [...new Set(tasks.map((t) => t.project).filter(Boolean))].join(", ") || "No project" })])]),
        el("div", { class: "crm-contact-stats" }, [
          el("span", {}, [el("strong", { text: String(open.length) }), " open"]),
          el("span", {}, [el("strong", { text: String(tasks.filter((t) => t.status === "waiting").length) }), " waiting"]),
          el("span", {}, [el("strong", { text: String(tasks.filter((t) => t.status === "done").length) }), " done"])]),
        next ? el("div", { class: "crm-contact-next" }, [el("span", { class: "crm-card-label", text: "Next" }), el("span", { text: next.title }), pill(next)]) : el("p", { class: "meta", text: "Nothing open." }),
        button("View follow-ups", () => { showMode("tasks"); filter = "all"; contactFilter = contact; selected = null; draw(); }, "crm-ghost")]);
      if (arriving) arrive(card, place++);
      grid.append(card);
    }
    content.append(grid);
  }

  function drawSources() {
    content.append(el("p", { class: "meta", text: "Scan only the connections you select. Messaging sources capture new messages admitted by Kairos; they do not import private account history." }));
    if (data.can_connect) {
      // One already chosen stays in the list, so what is set is never hidden; the line under it says why it cannot read.
      const offered = connections.models.filter((m) => !m.left_out || m.id === data.settings.endpoint_id);
      const leftOut = connections.models.find((m) => m.left_out)?.left_out;
      const model = select([["", "Choose an extraction model"], ...offered.map((m) => [m.id, m.name])], data.settings.endpoint_id, "Extraction model");
      let specificModel = select([["", "Connection default"]], "", "Model");
      const modelField = el("div", {}, [field("Model", specificModel)]);
      const modelStatus = el("p", { class: "meta", role: "status" });
      let modelRequest = 0;
      async function loadModels(selected = null) {
        const request = ++modelRequest;
        const endpointId = model.value;
        specificModel = select([["", "Connection default"]], "", "Model");
        specificModel.disabled = !!endpointId;
        modelField.replaceChildren(field("Model", specificModel), modelStatus);
        modelStatus.textContent = endpointId ? "Loading models…" : "Choose a connection to see its models.";
        if (!endpointId) return;
        try {
          const choices = await api(BASE + "/models/" + encodeURIComponent(endpointId));
          if (disposed || !modelField.isConnected || request !== modelRequest) return;
          specificModel = select([["", "Connection default"], ...choices.map((m) => [m.id, m.name])],
            choices.some((m) => m.id === selected) ? selected : "", "Model");
          specificModel.addEventListener("change", () => { editing = true; });
          modelField.replaceChildren(field("Model", specificModel), modelStatus);
          const kind = connections.models.find((m) => m.id === endpointId)?.kind;
          modelStatus.textContent = ["local", "api"].includes(kind) ? "Local/API model selection is configured in Settings." : "";
        } catch {
          if (disposed || !modelField.isConnected || request !== modelRequest) return;
          specificModel.disabled = false;
          modelStatus.textContent = "The model list couldn't load. Using Connection default; reselect the connection to retry.";
        }
      }
      model.addEventListener("change", () => { editing = true; void loadModels(); });
      const timezone = el("input", { value: data.settings.endpoint_id ? data.settings.timezone : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });
      const lookback = el("input", { type: "number", min: "1", max: "90", value: String(data.settings.lookback_days) });
      const cadence = el("input", { type: "number", min: "5", max: "1440", value: String(data.settings.interval_minutes) });
      const review = el("input", { type: "checkbox", checked: data.settings.review_all });
      const auto = el("input", { type: "checkbox", checked: data.settings.auto_scan });
      const dailyCompletion = el("input", { type: "checkbox", checked: data.settings.daily_completion !== false });
      const dailyStatus = data.daily_completion_status || {};
      let scheduleMode = data.settings.schedule_mode || "interval";
      let scheduleTimes = [...(data.settings.schedule_times || ["09:00"])];
      const scheduleDays = new Set(data.settings.schedule_days || [0, 1, 2, 3, 4, 5, 6]);
      const dayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
      const schedule = el("div");
      const scheduleSummary = el("p", { class: "meta", "aria-live": "polite" });
      const settingsError = el("p", { class: "crm-review", role: "alert" });
      function summary() {
        const clocks = [...scheduleTimes].sort().map((t) => {
          if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) return "an unset time";
          const [h, m] = t.split(":").map(Number);
          return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
        });
        const days = [...scheduleDays].sort();
        const when = days.length === 7 ? "every day" : days.join() === "0,1,2,3,4" ? "on weekdays" : "on " + days.map((d) => dayNames[d]).join(", ");
        scheduleSummary.textContent = scheduleMode === "interval" ? `Scans every ${cadence.value} minutes while Kairos is running` :
          `Scans at ${clocks.join(clocks.length === 2 ? " and " : ", ")} ${when} (${timezone.value})`;
      }
      function drawSchedule() {
        schedule.replaceChildren();
        const modes = el("div", { class: "segmented-tabs", role: "group", "aria-label": "Scan schedule" });
        for (const [value, label] of [["interval", "Every N minutes"], ["times", "At set times"]]) {
          modes.append(choice(label, () => { editing = true; scheduleMode = value; drawSchedule(); }, "segmented-tab", scheduleMode === value));
        }
        schedule.append(modes);
        if (scheduleMode === "interval") schedule.append(field("Check every (minutes)", cadence));
        else {
          const times = el("div", { class: "crm-schedule-times" });
          scheduleTimes.forEach((value, index) => {
            const input = el("input", { type: "time", value, required: true, "aria-label": `Scan time ${index + 1}` });
            input.addEventListener("input", () => { scheduleTimes[index] = input.value; summary(); });
            const remove = button("Remove", () => { editing = true; scheduleTimes.splice(index, 1); drawSchedule(); }, "quiet");
            remove.disabled = scheduleTimes.length === 1;
            times.append(el("div", { class: "crm-actions" }, [input, remove]));
          });
          const add = button("Add time", () => { editing = true; scheduleTimes.push(""); drawSchedule(); }, "quiet");
          add.disabled = scheduleTimes.length >= 6;
          schedule.append(times, add);
          const days = el("div", { class: "tab-build-chips", role: "group", "aria-label": "Scan days" });
          dayNames.forEach((label, index) => {
            days.append(choice(label, () => {
              editing = true;
              if (scheduleDays.has(index)) scheduleDays.delete(index); else scheduleDays.add(index);
              drawSchedule();
            }, "tab-build-chip", scheduleDays.has(index)));
          });
          days.append(button("Every day", () => { editing = true; dayNames.forEach((_, i) => scheduleDays.add(i)); drawSchedule(); }, "quiet"));
          schedule.append(el("p", { class: "meta", text: "Days and times use the timezone above." }), days);
        }
        summary();
      }
      cadence.addEventListener("input", summary);
      timezone.addEventListener("input", summary);
      drawSchedule();
      content.append(el("div", { class: "glass card crm-settings" }, [el("h3", { text: "Scanning" }),
        el("div", { class: "crm-pair" }, [field("Extraction model", model), modelField, field("Timezone", timezone), field("Email lookback (days)", lookback)]),
        leftOut && el("p", { class: "meta", text: leftOut }),
        el("label", { class: "crm-check" }, [auto, "Auto scan"]), schedule, scheduleSummary,
        el("label", { class: "crm-check" }, [review, "Review every extracted task before adding it to active work"]),
        el("label", { class: "crm-check" }, [dailyCompletion, "Check Sent mail daily for completed tasks"]),
        el("p", { class: "meta", text: "At 9:00 AM in the timezone above, reviews Sent mail from your selected email accounts within Email lookback. Catches up when Kairos next runs. Only clear matches close a task; uncertain work stays open. This runs independently of Auto scan." }),
        el("p", { class: "meta", role: "status", text: dailyStatus.running ? "Daily completion check is running." : dailyStatus.last_success ? `Last daily check: ${new Date(dailyStatus.last_success * 1000).toLocaleString()} · ${dailyStatus.completed || 0} tasks completed.` : "No successful daily completion check yet. Select an email source and extraction model to begin." }),
        dailyStatus.error && el("p", { class: "crm-review", role: "alert", text: dailyStatus.error + " Retries in an hour while enabled." }),
        el("p", { class: "meta", text: "Your selected model scans sources and checks matching chat and assignment results for completed work without action tools. Other work completed outside connected sources needs a report in chat or a manual status change." }),
        settingsError, button("Save scanning settings", async () => {
          settingsError.textContent = "";
          if (scheduleMode === "times" && (!scheduleDays.size || scheduleTimes.length < 1 || scheduleTimes.length > 6 ||
              scheduleTimes.some((t) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) || new Set(scheduleTimes).size !== scheduleTimes.length)) {
            settingsError.textContent = "Choose at least one day and 1 to 6 unique scan times.";
            return;
          }
          try {
            await api(BASE + "/settings", { method: "PUT", body: JSON.stringify({ endpoint_id: model.value || null, model: specificModel.value || null,
              timezone: timezone.value, lookback_days: Number(lookback.value), interval_minutes: Number(cadence.value), auto_scan: auto.checked, review_all: review.checked, daily_completion: dailyCompletion.checked,
              schedule_mode: scheduleMode, schedule_times: [...scheduleTimes].sort(), schedule_days: [...scheduleDays].sort() }) });
            await load(); toast("Scanning settings saved", "success");
          } catch (error) { settingsError.textContent = error.message; }
        }, "primary")]));
      void loadModels(data.settings.model);
      const connection = select([["", "Select a connected account or document"], ...connections.connections.map((c) => [c.kind + ":" + c.id, c.label])], "", "CRM connection");
      const folder = el("input", { value: "INBOX" });
      const scope = el("input", { placeholder: "Optional channel/chat IDs, separated by commas" });
      content.append(el("details", { class: "disclosure-panel", open: !data.sources.length }, [el("summary", { text: "Add a source" }),
        field("Connection", connection), field("Email folder", folder), field("Messaging conversations", scope),
        button("Add selected source", async () => {
          if (!connection.value) throw new Error("Select a connected account or document first");
          const [kind, connection_id] = connection.value.split(":");
          await api(BASE + "/sources", { method: "POST", body: JSON.stringify({ kind, connection_id, folder: kind === "email" ? folder.value : "INBOX",
            conversations: scope.value.split(",").map((v) => v.trim()).filter(Boolean) }) });
          await load(); toast("Source added", "success");
        }), el("p", { class: "meta", text: "Connect accounts through Email or Settings > Connections > Channels and connectors, or add a document to Library, then select it here." })]));
    } else content.append(el("p", { class: "meta", text: "An administrator manages shared connection access. You can still create and manage your own follow-ups." }));
    for (const source of data.sources) {
      content.append(el("div", { class: "glass card crm-source" }, [el("div", {}, [el("strong", { text: source.label }),
        el("div", { class: "meta", text: source.last_scan_at ? "Last checked " + new Date(source.last_scan_at * 1000).toLocaleString() : "No scan yet" }),
        source.error && el("p", { class: "crm-review", text: source.error })]),
        button(source.enabled ? "Pause source" : "Enable source", async () => {
          await api(BASE + "/sources/" + source.id, { method: "PATCH", body: JSON.stringify({ enabled: !source.enabled }) });
          await load();
        }, "quiet")]));
    }
    if (data.failed_messages && data.can_connect) content.append(button(`Retry ${data.failed_messages} failed message${data.failed_messages === 1 ? "" : "s"}`, async () => {
      await api(BASE + "/scan", { method: "POST", body: JSON.stringify({ retry: true }) }); await load();
    }));
    if (data.runs.length) content.append(el("details", { class: "disclosure-panel" }, [el("summary", { text: "Scan history" }),
      ...data.runs.slice(0, 15).map((r) => el("div", { class: "crm-run" }, [el("strong", { text: r.source }),
        el("div", { class: "meta", text: `${new Date(r.at * 1000).toLocaleString()} · ${r.scanned} extracted · ${r.created} created · ${r.remaining} remaining` }),
        r.skipped > 0 && el("p", { class: "meta", text: `${r.skipped} message${r.skipped === 1 ? " was" : "s were"} skipped after three unsuccessful read attempts.` }),
        r.error && el("p", { class: "crm-review", text: r.error })]))]));
  }

  // Labels that depend on the time of day (Due soon, Overdue, Today) refresh once a minute.
  const clock = setInterval(() => { if (!disposed && data && mode === "tasks" && ui) syncTasks(); }, 60000);
  try { await load(); }
  catch (error) { content.replaceChildren(el("p", { class: "crm-review", text: "Could not load CRM: " + error.message }), button("Retry", load)); }
  return () => { disposed = true; clearTimeout(pollTimer); clearInterval(clock); closeSource?.(); closeChat(); };
}
