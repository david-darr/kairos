import { api, el, customSelect, toast, emptyState } from "/static/js/api.js";
import { mountSessionChat } from "/static/js/sessionChat.js";
import { ICONS } from "/static/js/icons.js";

// School: Canvas assignments grouped by course, in the same look as the CRM tab (stat tiles that filter,
// view chips with counts, a table with one-tap ticks and status pills, and a details sheet).
// Three states in one view (no routing): the overview (every open assignment across courses, plus the
// course list), one course's assignments, and an assignment workspace (details sheet, a text editor and a
// real chat session scoped to that course, memory built server-side, see this tab's service.py).
// Draft edits autosave (debounced) and push a context note into the course's chat session on save, so the
// assistant's memory of "what I'm working on" tracks the editor without spending a model turn on every
// keystroke (see sync-memory's docstring).

const BASE = "/api/tab-school";
let state = { view: "overview", course: null, assignmentId: null };
let draftSaveTimer = null;

const dayKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const todayKey = () => dayKey(new Date());
const daysFromToday = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return dayKey(d); };
// A due value is a day ("2026-11-20") or a moment. A bare day is due at the end of that day.
const dueMs = (a) => !a.due ? null : a.due.length === 10 ? new Date(a.due + "T23:59:59").getTime() : new Date(a.due).getTime();
const dueDay = (a) => !a.due ? "" : a.due.length === 10 ? a.due : dayKey(new Date(a.due));
const overdue = (a) => !a.completed && a.due && dueMs(a) < Date.now();

function formatDue(iso) {
  if (!iso) return "No due date";
  if (!iso.includes("T")) {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  }
  return new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
// Short form for list rows: "Today", "Tomorrow", "Nov 18", with the time when there is one.
function dueShort(a) {
  if (!a.due) return "No date";
  const day = dueDay(a);
  let text;
  if (day === todayKey()) text = "Today";
  else if (day === daysFromToday(1)) text = "Tomorrow";
  else if (day === daysFromToday(-1)) text = "Yesterday";
  else {
    const date = new Date(day + "T12:00:00");
    text = date.toLocaleDateString([], { month: "short", day: "numeric", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
  }
  return a.due.length === 10 ? text : `${text}, ${new Date(a.due).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
}
// One status a person reads at a glance: the pill on a row and in details.
function statusOf(a) {
  if (a.completed) return ["Done", "done"];
  if (!a.due) return ["No date", "muted"];
  if (overdue(a)) return ["Overdue", "danger"];
  if (dueDay(a) <= daysFromToday(2)) return ["Due soon", "soon"];
  return ["Upcoming", "open"];
}
function icon(name, cls = "school-icon") {
  const node = el("span", { class: cls, "aria-hidden": "true" });
  node.insertAdjacentHTML("beforeend", ICONS[name] || "");
  return node;
}
const pill = (a) => { const [text, kind] = statusOf(a); return el("span", { class: "school-pill " + kind, text }); };
function button(text, action, kind = "") {
  const node = el("button", { class: "btn " + kind, text, type: "button" });
  node.addEventListener("click", async () => {
    if (node.disabled) return;
    node.disabled = true;
    try { await action(); }
    catch (error) { toast(error.message, "error"); }
    finally { node.disabled = false; }
  });
  return node;
}
function field(label, control) {
  if (!control.id) control.id = "school-field-" + Math.random().toString(36).slice(2);
  return el("div", { class: "field" }, [el("label", { text: label, for: control.id }), control]);
}
const setCompleted = (a, completed) => api(`${BASE}/assignments/${a.id}`, { method: "PATCH", body: JSON.stringify({ completed }) });

export async function render(container) {
  // This tab supplies its own workspace styles instead of the generic skin.
  delete container.dataset.customTab;
  container.replaceChildren();
  state = { view: "overview", course: null, assignmentId: null };
  let disposed = false, closeChat = () => {};

  const wrap = el("div", { class: "view-constrained school-view" });
  const actions = el("div", { class: "school-actions" });
  const heading = el("header", { class: "view-header school-hero" }, [el("div", {}, [
    el("h2", { class: "school-title", text: "School" }), el("div", { class: "sub", text: "Your courses, deadlines, and a little more room to think." })]), actions]);
  const body = el("div", { id: "school-body" });
  wrap.append(heading, body);
  container.append(wrap);

  // A newer navigation makes an older, slower one stale: it keeps filling its own detached node and never reaches the page.
  let navigation = 0;
  async function show() {
    if (disposed) return;
    const mine = ++navigation, alive = () => !disposed && mine === navigation;
    closeChat(); closeChat = () => {};
    body.replaceChildren(el("div", { class: "school-loading", role: "status", "aria-label": "Loading your assignments" },
      [0, 1, 2, 3].map(() => el("div", { class: "school-skel", "aria-hidden": "true" }))));
    actions.replaceChildren();
    const next = el("div", { class: "school-content" });
    // Called once a view has its first data: puts the view on the page, with its header buttons.
    const attach = (...buttons) => { if (alive()) { actions.replaceChildren(...buttons); body.replaceChildren(next); } };
    const ctx = { attach, alive };
    try {
      if (state.view === "overview") await renderOverview(next, ctx);
      else if (state.view === "course") await renderCourseView(next, ctx);
      else await renderAssignmentWorkspace(next, ctx);
    } catch (error) {
      if (!alive()) return;
      next.replaceChildren(el("p", { class: "school-review", text: "Could not load School: " + error.message }), button("Retry", show));
      attach();
    }
  }
  const go = (next) => { state = next; return show(); };

  // -- the assignments table: tiles, chips, search and rows, shared by the overview and a course -----------------
  const TILES = [["Due today", "today", "calendar", "gold"], ["Overdue", "overdue", "warning", "danger"],
    ["Due this week", "week", "calendar", "working"], ["Completed", "done", "check", "done"]];
  const VIEWS = [["open", "All open"], ["overdue", "Overdue"], ["today", "Today"], ["week", "This week"], ["later", "Later"],
    ["nodate", "No date"], ["done", "Completed"], ["all", "Everything"]];
  const inView = (a, view) => {
    if (view === "all") return true;
    if (view === "done") return !!a.completed;
    if (a.completed) return false;
    const day = dueDay(a);
    if (view === "overdue") return !!overdue(a);
    if (view === "today") return day === todayKey();
    if (view === "week") return !!day && day >= todayKey() && day <= daysFromToday(6);
    if (view === "later") return !!day && day > daysFromToday(6);
    if (view === "nodate") return !day;
    return true;
  };

  // An element arrives once: the entrance class goes on, and comes off when it ends so a later move can never replay it.
  function arrive(node, index) {
    node.classList.add("rd-arrive"); node.style.setProperty("--i", String(index));
    const settle = (event) => { if (event.target === node) { node.classList.remove("rd-arrive"); node.style.removeProperty("--i"); } };
    node.addEventListener("animationend", settle); node.addEventListener("animationcancel", settle);
  }
  // Put `nodes` in order inside `parent`, touching only what is out of place.
  function placeInOrder(parent, nodes) {
    let ref = parent.firstChild;
    for (const node of nodes) {
      if (node === ref) ref = ref.nextSibling;
      else parent.insertBefore(node, ref);
    }
    while (ref) { const next = ref.nextSibling; ref.remove(); ref = next; }
  }

  // `items` is every assignment in scope (all courses, or one course). Ticking changes it in place.
  function assignmentsPanel(items, { course = null, onConnect } = {}) {
    let filter = "open", query = "", courseFilter = "";
    const rows = new Map(), seen = new Set(), chipNodes = new Map();
    const scoped = () => items.filter((a) => !courseFilter || a.course === courseFilter);
    const counts = () => TILES.map(([, id]) => scoped().filter((a) => inView(a, id)).length);

    const tiles = TILES.map(([name, id, iconName, tone], index) => {
      const count = el("strong", { text: "0" });
      const node = el("button", { class: "school-stat rd-press tone-" + tone, type: "button", onclick: () => { filter = id; sync(); } }, [
        icon(iconName, "school-stat-icon"), el("span", { class: "school-stat-text" }, [count, el("span", { class: "school-stat-name", text: name })]),
        el("span", { class: "school-stat-go", "aria-hidden": "true", text: "›" })]);
      arrive(node, index);
      return { id, node, count };
    });
    const summary = el("div", { class: "school-summary" }, tiles.map((t) => t.node));

    const search = el("input", { type: "search", class: "school-search", placeholder: "Search assignments or courses", "aria-label": "Search assignments" });
    const toolbar = el("div", { class: "school-toolbar" }, [search]);
    const chips = el("div", { class: "school-chips", role: "group", "aria-label": "Assignment view" });
    const list = el("div", { class: "school-task-list", "aria-label": "Assignment list" });
    const head = el("div", { class: "school-table-head", "aria-hidden": "true" }, [el("span"), el("span", { text: "Assignment" }), el("span", { text: "Due" }), el("span", { text: "Status" })]);
    const panel = el("section", { class: "school-panel", "aria-label": "Assignments" }, [toolbar, chips, head, list]);
    if (!course) {
      const names = [...new Set(items.map((a) => a.course))].sort();
      if (names.length > 1) {
        const picker = customSelect({ "aria-label": "Course filter" }, [["", "All courses"], ...names.map((n) => [n, n])].map(([id, text]) => el("option", { value: id, text })));
        picker.value = "";
        picker.addEventListener("change", () => { courseFilter = picker.value; sync(); });
        toolbar.append(el("details", { class: "school-more-filters" }, [el("summary", { text: "Filters" }), el("div", { class: "school-more-body" }, [picker])]));
        const summaryNode = toolbar.querySelector("summary");
        picker.addEventListener("change", () => { summaryNode.textContent = courseFilter ? "Filters · 1" : "Filters"; });
      }
    }
    search.addEventListener("input", () => { query = search.value; syncChips(); syncList(); });

    function visible(view) {
      const q = query.trim().toLowerCase();
      return scoped().filter((a) => inView(a, view) && (!q || [a.title, a.course].join(" ").toLowerCase().includes(q)));
    }
    function syncChips() {
      const nodes = [], keep = new Set();
      for (const [id, text] of VIEWS) {
        const count = visible(id).length;
        if (!count && !["open", "done", "all"].includes(id) && filter !== id) continue;
        let chip = chipNodes.get(id);
        if (!chip) {
          const number = el("span", { class: "school-chip-count" });
          const node = el("button", { class: "school-chip rd-press", type: "button" }, [text, number]);
          node.addEventListener("click", () => { filter = id; sync(); });
          chip = { node, number }; chipNodes.set(id, chip);
        }
        chip.node.classList.toggle("active", filter === id);
        chip.node.classList.toggle("late", id === "overdue" && !!count);
        chip.node.setAttribute("aria-pressed", String(filter === id));
        if (chip.number.textContent !== String(count)) chip.number.textContent = String(count);
        nodes.push(chip.node); keep.add(id);
      }
      for (const id of [...chipNodes.keys()]) if (!keep.has(id)) chipNodes.delete(id);
      placeInOrder(chips, nodes);
    }

    function makeRow(a) {
      const row = { a, sig: "" };
      row.check = el("button", { class: "school-tick rd-press rd-press-round", type: "button" }, [icon("check", "school-tick-mark")]);
      row.title = el("strong"); row.meta = el("span", { class: "meta school-task-meta" });
      row.due = el("span"); row.status = el("span", { class: "school-cell-status" });
      row.main = el("button", { class: "school-task rd-press rd-press-row", type: "button" }, [el("span", { class: "school-task-title" }, [row.title, row.meta]), row.due, row.status]);
      row.links = el("div", { class: "school-row-links" });
      row.node = el("div", { class: "school-row" }, [row.check, row.main, row.links]);
      row.main.addEventListener("click", () => go({ view: "assignment", course: row.a.course, assignmentId: row.a.id }));
      row.check.addEventListener("click", async () => {
        if (row.busy) return;
        row.busy = true; row.check.setAttribute("aria-busy", "true");
        try { const done = !row.a.completed; await setCompleted(row.a, done); row.a.completed = done; sync(); }
        catch (error) { toast(error.message, "error"); }
        finally { row.busy = false; row.check.removeAttribute("aria-busy"); }
      });
      row.check.addEventListener("animationend", () => row.check.classList.remove("pop"));
      row.check.addEventListener("animationcancel", () => row.check.classList.remove("pop"));
      return row;
    }
    function updateRow(row, a) {
      row.a = a;
      row.node.classList.toggle("closed", !!a.completed);
      // The check pops only when a tick is ticked now, never when a done row first appears.
      if (a.completed && !row.check.classList.contains("on") && row.node.isConnected) row.check.classList.add("pop");
      row.check.classList.toggle("on", !!a.completed);
      row.check.setAttribute("aria-label", a.completed ? `Mark ${a.title} not done` : `Mark ${a.title} done`);
      const sig = JSON.stringify([a.title, a.course, a.due, !!a.completed, statusOf(a)[0], dueShort(a), a.attachment_links || []]);
      if (sig === row.sig) return;
      row.sig = sig;
      row.title.textContent = a.title;
      row.meta.textContent = a.course;
      row.due.className = "school-cell-due" + (overdue(a) ? " late" : ""); row.due.textContent = dueShort(a);
      row.status.replaceChildren(pill(a));
      const links = a.attachment_links || [];
      row.links.replaceChildren(...links.map((href, i) => el("a", { href, target: "_blank", rel: "noopener", text: links.length > 1 ? `Attachment ${i + 1} ↗` : "Attachment ↗" })));
      row.links.hidden = !links.length;
    }
    let emptyNode = null, emptyKey = "";
    function syncList() {
      const shown = visible(filter).sort((a, b) => Number(!!overdue(b)) - Number(!!overdue(a)) || (dueMs(a) ?? Infinity) - (dueMs(b) ?? Infinity));
      const active = document.activeElement;
      const focused = [...rows.entries()].find(([, row]) => row.node.contains(active));
      const idByNode = new Map([...rows.entries()].map(([id, row]) => [row.node, id]));
      const oldIds = [...list.children].map((n) => idByNode.get(n)).filter(Boolean);
      const stays = new Set(shown.map((a) => a.id));
      const from = focused ? oldIds.indexOf(focused[0]) : -1;
      const heir = focused ? (oldIds.slice(from + 1).find((id) => stays.has(id)) ?? oldIds.slice(0, from).reverse().find((id) => stays.has(id))) : null;
      const focusKind = focused && focused[1].check === active ? "check" : "main";
      const nodes = [];
      if (!shown.length) {
        const key = items.length ? "none" : "start";
        if (emptyKey !== key || !emptyNode) {
          emptyKey = key;
          emptyNode = items.length
            ? emptyState({ icon: ICONS.tasks, title: "Nothing in this view", hint: "Try another view or clear the search." })
            : emptyState({ icon: ICONS.notes, title: "Your classes belong here", hint: "Connect Canvas and sync your assignments.",
              actionLabel: onConnect && "Connect Canvas", onAction: onConnect });
        }
        nodes.push(emptyNode);
      }
      let fresh = 0;
      for (const a of shown) {
        let row = rows.get(a.id);
        if (!row) { row = makeRow(a); rows.set(a.id, row); }
        updateRow(row, a);
        if (!seen.has(a.id)) { seen.add(a.id); arrive(row.node, fresh++); }
        nodes.push(row.node);
      }
      const shownNodes = new Set(nodes);
      for (const row of rows.values()) if (!shownNodes.has(row.node)) { row.node.classList.remove("rd-arrive"); row.node.style.removeProperty("--i"); row.check.classList.remove("pop"); }
      placeInOrder(list, nodes);
      head.hidden = !shown.length;
      if (focused && !list.contains(document.activeElement)) {
        const target = heir != null ? rows.get(heir) : null;
        (target ? target[focusKind] : search).focus({ preventScroll: true });
      }
    }
    function sync() {
      const now = counts();
      tiles.forEach((tile, i) => { tile.count.textContent = String(now[i]); tile.node.classList.toggle("active", filter === tile.id); });
      syncChips(); syncList();
    }
    sync();
    // Nothing synced yet: only the empty state, with no zero tiles, chips or search to look at.
    if (!items.length) { summary.hidden = true; toolbar.hidden = true; chips.hidden = true; }
    return { summary, panel };
  }

  // -- settings: the Canvas connection -------------------------------------------------------------------------
  async function renderSettings(onSynced) {
    const settings = await api(BASE + "/settings");
    const card = el("details", { class: "disclosure-panel school-settings" });
    const baseUrlInput = el("input", { placeholder: "https://school.instructure.com", value: settings.canvas_base_url });
    const tokenInput = el("input", { type: "password", placeholder: settings.canvas_api_token_configured ? "API token saved (leave blank to keep)" : "Canvas API access token (optional)" });
    const icsInput = el("input", { placeholder: "Canvas calendar feed URL", value: settings.ics_url });
    const saveBtn = el("button", { class: "btn school-ghost", text: "Save", type: "button" });
    const syncBtn = el("button", { class: "btn school-ghost school-sync", text: "Sync Now", type: "button" });
    const statusEl = el("p", { class: "meta school-status", role: "status" });

    saveBtn.addEventListener("click", async () => {
      await api(BASE + "/settings", {
        method: "PUT",
        body: JSON.stringify({ canvas_base_url: baseUrlInput.value, canvas_api_token: tokenInput.value || null, ics_url: icsInput.value }),
      });
      tokenInput.value = "";
      statusEl.textContent = "Saved.";
    });
    syncBtn.addEventListener("click", async () => {
      syncBtn.disabled = true;
      statusEl.textContent = "Syncing...";
      try {
        const res = await api(BASE + "/sync", { method: "POST" });
        const message = `Synced ${res.count} assignments from ${res.source === "canvas_api" ? "the Canvas API" : "the iCal feed"}.`;
        statusEl.textContent = message;
        toast(message, "success");
        await onSynced();
      } catch (e) {
        statusEl.textContent = "Sync failed: " + e.message;
        toast("Sync failed: " + e.message, "error");
      }
      syncBtn.disabled = false;
    });

    card.append(
      el("summary", { text: "Canvas connection" }),
      el("p", { class: "meta", text: "Use the API (real descriptions and links) if you have a token, or just the iCal feed URL otherwise." }),
      el("div", { class: "school-pair" }, [field("Canvas base URL", baseUrlInput), field("API access token", tokenInput)]),
      field("Or the Canvas calendar feed (Calendar, Calendar Feed)", icsInput),
      el("div", { class: "school-actions" }, [saveBtn, syncBtn]),
      statusEl,
    );
    if (settings.last_synced_at) {
      const when = new Date(settings.last_synced_at * 1000).toLocaleString();
      const sourceLabel = settings.last_sync_source === "canvas_api" ? "Canvas API" : "iCal feed";
      card.append(el("p", { class: "meta", text: `Last synced ${when} via ${sourceLabel}` }));
    }
    return card;
  }

  // -- overview: tiles, the assignments table, the course list --------------------------------------------------
  async function renderOverview(host, ctx) {
    const settings = await renderSettings(() => show());
    const all = await api(`${BASE}/assignments?include_completed=true`);
    const openConnect = () => { settings.open = true; settings.scrollIntoView({ block: "center" }); settings.querySelector("input")?.focus(); };
    const sync = button("Sync Canvas", async () => { settings.querySelector(".school-sync")?.click(); }, "school-ghost");
    host.append(settings);

    const now = new Date();
    const next = all.filter((a) => !a.completed && a.due && dueMs(a) >= now.getTime()).sort((a, b) => dueMs(a) - dueMs(b))[0];
    const parts = assignmentsPanel(all, { onConnect: openConnect });
    ctx.attach(sync);
    host.append(parts.summary);
    if (next) {
      host.append(el("section", { class: "school-next" }, [
        el("div", { class: "school-next-text" }, [el("p", { class: "school-eyebrow", text: "Next due" }), el("h3", { text: next.title }),
          el("p", { class: "meta", text: `${next.course} · ${formatDue(next.due)}` })]),
        button("Start with Kairos", () => go({ view: "assignment", course: next.course, assignmentId: next.id }), "primary school-gold")]));
    }
    host.append(parts.panel);

    const courses = [...new Set(all.map((a) => a.course))].sort().map((name) => {
      const items = all.filter((a) => a.course === name);
      return { name, total: items.length, overdue: items.filter(overdue).length,
        upcoming: items.filter((a) => !a.completed && !overdue(a)).length };
    });
    if (courses.length) {
      const grid = el("div", { class: "school-course-list" });
      const more = courses.length > 3 ? el("button", { type: "button", class: "school-see-all", text: "See all", onclick: () => {
        grid.classList.toggle("school-show-all");
        more.textContent = grid.classList.contains("school-show-all") ? "Show less" : "See all";
      } }) : null;
      host.append(el("section", { class: "school-panel school-courses", "aria-label": "Courses" }, [
        el("div", { class: "school-courses-head" }, [el("p", { class: "school-section-title", text: window.matchMedia("(max-width: 768px)").matches ? "Classes" : "Courses" }), more]), grid]));
      for (const c of courses) {
        const bits = [`${c.upcoming} upcoming`];
        if (c.overdue > 0) bits.push(`${c.overdue} overdue`);
        bits.push(`${c.total} total`);
        grid.append(el("button", { type: "button", class: "school-course-row rd-press rd-press-row", onclick: () => go({ view: "course", course: c.name, assignmentId: null }) }, [
          el("strong", { text: c.name }), el("span", { class: "meta" + (c.overdue > 0 ? " late" : ""), text: bits.join(" · ") }),
          el("span", { class: "school-stat-go", "aria-hidden": "true", text: "›" })]));
      }
    }
  }

  // -- course view: back + that course's assignments -------------------------------------------------------------
  async function renderCourseView(host, ctx) {
    const items = await api(`${BASE}/assignments?course=${encodeURIComponent(state.course)}&include_completed=true`);
    host.append(el("p", { class: "school-eyebrow", text: "Course" }), el("h3", { class: "school-course-title", text: state.course }));
    const parts = assignmentsPanel(items, { course: state.course, onConnect: () => go({ view: "overview", course: null, assignmentId: null }) });
    host.append(parts.summary, parts.panel);
    ctx.attach(button("‹ All courses", () => go({ view: "overview", course: null, assignmentId: null }), "school-ghost"));
  }

  // -- assignment workspace: details sheet, editor and course chat -----------------------------------------------
  async function renderAssignmentWorkspace(host, ctx) {
    const a = await api(`${BASE}/assignments/${state.assignmentId}`);
    state.course = a.course;

    const links = a.attachment_links || [];
    const link = (href, text) => el("a", { href, target: "_blank", rel: "noopener", text });
    const infoRow = (iconName, label, value) => el("div", { class: "school-info-row" }, [icon(iconName), el("span", { class: "school-info-label", text: label }),
      el("span", { class: "school-info-value" }, Array.isArray(value) ? value : [value || "None"])]);
    const pills = el("div", { class: "school-detail-pills" });
    const toggle = button("", async () => {
      const done = !a.completed;
      await setCompleted(a, done);
      a.completed = done; paint();
    }, "primary school-gold school-wide");
    function paint() {
      toggle.textContent = a.completed ? "Reopen" : "Mark complete";
      pills.replaceChildren(pill(a), el("span", { class: "school-due-chip" + (overdue(a) ? " late" : "") }, [icon("calendar"), formatDue(a.due)]));
    }
    paint();
    const closeButton = el("button", { class: "school-close rd-press rd-press-round", type: "button", "aria-label": "Back to " + a.course }, [icon("close")]);
    closeButton.addEventListener("click", () => go({ view: "course", course: a.course, assignmentId: null }));
    const sheet = el("section", { class: "school-detail", "aria-label": "Assignment details" }, [
      el("div", { class: "school-grabber", "aria-hidden": "true" }),
      el("div", { class: "school-detail-heading" }, [el("p", { class: "school-eyebrow", text: "Assignment details" }), closeButton]),
      el("h3", { class: "school-detail-title", text: a.title }), pills,
      el("div", { class: "school-info" }, [
        infoRow("notes", "Course", a.course), infoRow("calendar", "Due", formatDue(a.due)),
        infoRow("inbox", "Attachments", links.length ? links.map((href, i) => link(href, `Attachment ${i + 1} ↗`)) : "None")]),
    ]);
    if (a.description) sheet.append(el("div", { class: "school-card" }, [el("p", { class: "school-card-label", text: "Description" }), el("p", { class: "school-notes", text: a.description })]));
    sheet.append(el("div", { class: "school-detail-actions" }, [toggle,
      ...(a.url ? [el("a", { class: "btn school-ghost school-wide", href: a.url, target: "_blank", rel: "noopener", text: "Open assignment ↗" })] : [])]));
    host.append(sheet);
    ctx.attach(button(`‹ ${a.course}`, () => go({ view: "course", course: a.course, assignmentId: null }), "school-ghost"));

    // This is an inline section: a full-width horizontal push escapes the page while entering.
    // Rise in place and let both panes shrink with their tracks.
    const workspace = el("div", { class: "school-assignment-workspace rd-enter-rise" });
    host.append(workspace);

    // -- editor pane --
    const saveStatus = el("span", { class: "meta", role: "status" });
    const editorCard = el("div", { class: "school-pane card" });
    const editor = el("textarea", { class: "school-editor", placeholder: "Start your work on this assignment...", "aria-label": "Your work" });
    const draft = await api(`${BASE}/assignments/${a.id}/draft`);
    editor.value = draft.content;
    editor.addEventListener("input", () => {
      saveStatus.textContent = "Unsaved...";
      clearTimeout(draftSaveTimer);
      draftSaveTimer = setTimeout(async () => {
        await api(`${BASE}/assignments/${a.id}/draft`, { method: "PUT", body: JSON.stringify({ content: editor.value }) });
        await api(`${BASE}/assignments/${a.id}/sync-memory`, { method: "POST" });
        saveStatus.textContent = "Saved";
      }, 1200);
    });
    editorCard.append(el("div", { class: "school-pane-head" }, [el("p", { class: "school-card-label", text: "Your work" }), saveStatus]), editor);
    workspace.append(editorCard);

    // -- chat pane --
    const chatCard = el("div", { class: "school-pane card" });
    workspace.append(chatCard);
    await api(`${BASE}/assignments/${a.id}/sync-memory`, { method: "POST" });
    await renderCoursePanel(chatCard, a.course, a.id, ctx.alive);
  }

  // The course's persistent chat, on the app's shared embedded chat (/static/js/sessionChat.js): streaming,
  // Stop, model choice and the permission prompts a course chat needs, since its history carries Canvas
  // text and so asks before shell commands. Sync memory pushes the current draft into the chat right away
  // instead of waiting for the autosave.
  async function renderCoursePanel(chatCard, course, assignmentId, alive) {
    const { session_id: sessionId } = await api(`${BASE}/courses/session?course=${encodeURIComponent(course)}`);
    const syncBtn = el("button", { type: "button", class: "btn quiet", text: "Sync memory" });
    const host = el("div", { class: "school-course-chat" });
    const mount = async () => {
      closeChat();
      const close = await mountSessionChat(host, { sessionId, title: `School: ${course}`, placeholder: "Ask about this course...",
        emptyTitle: `${course} chat`, emptyText: "Ask about this assignment or the course. Your work syncs in as you write.",
        modelPicker: true, openInChats: true });
      if (alive()) closeChat = close; else close();
    };
    syncBtn.addEventListener("click", async () => {
      syncBtn.disabled = true;
      const original = syncBtn.textContent;
      try {
        const res = await api(`${BASE}/assignments/${assignmentId}/sync-memory`, { method: "POST" });
        syncBtn.textContent = res.updated ? "Synced" : "Already current";
        if (res.updated) await mount();
      } catch (error) { syncBtn.textContent = "Sync failed"; }
      setTimeout(() => { syncBtn.textContent = original; syncBtn.disabled = false; }, 1500);
    });
    chatCard.append(el("div", { class: "school-pane-head" }, [el("p", { class: "school-card-label", text: `${course} course chat` }), syncBtn]), host);
    await mount();
  }

  await show();
  // A draft still waiting to save is left to save itself after leaving the tab, as before.
  return () => { disposed = true; closeChat(); };
}
