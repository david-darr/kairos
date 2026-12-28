// Settings > Models and connections: the profile's Claude and ChatGPT sign-ins (core/cli_sign_ins.py,
// 2026-12-02). Each sign-in has a name (Work, Personal), its own folder and its own connection, so a chat, a
// bot or a task picks it by picking that connection. Shows the email and plan the CLI keeps and the usage of
// each, with Sign in, Sign out, Make default, Rename and Remove (Remove and Sign out ask first).
import { api, el, toast, confirmDialog } from "./api.js";
import { group, row, pill, field } from "./settingsKit.js";
import { desktopOnlyHere, hostName } from "./hostCheck.js";

const TITLES = { claude: "Claude sign-ins", codex: "ChatGPT sign-ins" };
const CLI = { claude: "Claude", codex: "ChatGPT" };
const ENDPOINT_KIND = { claude: "claude_cli", codex: "codex_cli" };
const base = (row) => `/api/model-sign-ins/${row.kind}/${encodeURIComponent(row.id)}`;

function account(row) {
  if (!row.signed_in) return "Not signed in";
  return [row.email || "Signed in", row.plan ? `${row.plan} plan` : null, row.organization].filter(Boolean).join(" · ");
}

function usageText(reading) {
  const windows = reading?.windows || [];
  if (windows.length) return "Usage: " + windows.map((w) => `${w.name} ${Math.round(w.used_percent)}%`).join(" · ");
  return reading?.note ? `Usage: ${reading.note}` : "";
}

// The groups for the page, and each pinned connection's sign-in name (for the connection rows below them).
// `endpoints` is the page's list; a kind gets a group once the profile has connected it or added a sign-in.
export async function signInGroups({ endpoints = [], refresh }) {
  const rows = (await api("/api/model-sign-ins").catch(() => null))?.sign_ins;
  if (!rows) return { groups: [], nameFor: () => null };
  const names = new Map();  // only where a CLI has more than one sign-in
  for (const r of rows) if (rows.filter((o) => o.kind === r.kind).length > 1) for (const id of r.endpoint_ids || []) names.set(id, r.name);
  const groups = [];
  for (const kind of ["claude", "codex"]) {
    const mine = rows.filter((r) => r.kind === kind);
    if (!mine.some((r) => !r.first) && !endpoints.some((e) => e.kind === ENDPOINT_KIND[kind] && !e.shared)) continue;
    groups.push(kindGroup(kind, mine, refresh));
  }
  return { groups, nameFor: (endpointId) => names.get(endpointId) || null };
}

function kindGroup(kind, rows, refresh) {
  const adding = el("div", { class: "sign-in-add", hidden: true });
  const addButton = el("button", { type: "button", class: "btn", text: "Add sign-in", "aria-expanded": "false",
    onclick: () => { adding.hidden = !adding.hidden; addButton.setAttribute("aria-expanded", String(!adding.hidden)); if (!adding.hidden) adding.querySelector("input")?.focus(); } });
  const name = el("input", { placeholder: "Work", maxlength: "40", "aria-label": `Name for the new ${CLI[kind]} sign-in` });
  const error = el("div", { class: "set-error" });
  const save = el("button", { type: "button", class: "btn primary", text: "Add", onclick: async () => {
    error.textContent = ""; save.disabled = true;
    try {
      const added = await api("/api/model-sign-ins", { method: "POST", body: JSON.stringify({ kind, name: name.value.trim() }) });
      toast(`${added.name} added. Sign in to it next.`, "success");
      await refresh();
    } catch (problem) { error.textContent = problem.message; } finally { save.disabled = false; }
  } });
  name.addEventListener("keydown", (event) => { if (event.key === "Enter") save.click(); });
  adding.append(field("Name", name, `A name to tell it apart in the model menu, such as Work or Personal. Each sign-in uses its own ${CLI[kind]} account and its own connectors.`),
    el("div", { class: "set-row-actions" }, [error, save]));
  const section = group({ title: TITLES[kind], cls: "sign-in-group",
    description: rows.length > 1 ? "Pick one per chat in the model menu, or per bot and task in their model setting." : `Add another ${CLI[kind]} account, for example one for work and one for personal use.`,
    actions: [addButton] }, [...rows.map((r) => signInRow(r, rows.length, refresh)), adding]);
  section.dataset.signInKind = kind;
  return section;
}

function signInRow(r, count, refresh) {
  const usage = el("div", { class: "set-row-description sign-in-usage" });
  const rename = el("div", { class: "sign-in-rename", hidden: true });
  const controls = [];
  if (r.default && count > 1) controls.push(pill("Default", "accent"));
  if (!r.default) controls.push(el("button", { type: "button", class: "btn quiet", text: "Make default", onclick: async () => {
    await api(base(r), { method: "PATCH", body: JSON.stringify({ default: true }) }).then(() => refresh()).catch(() => {});
  } }));
  controls.push(el("button", { type: "button", class: "btn quiet", text: "Rename", "aria-expanded": "false", onclick: (event) => {
    rename.hidden = !rename.hidden; event.currentTarget.setAttribute("aria-expanded", String(!rename.hidden));
    if (!rename.hidden) rename.querySelector("input")?.focus();
  } }));
  // A remote account (another computer's Kairos shown here): a sign-in is that computer's login, so it is signed in, out or removed there.
  if (desktopOnlyHere()) controls.push(el("span", { class: "meta", "data-desktop-only": "", text: `Sign in or out on ${hostName()}` }));
  else if (r.signed_in) {
    controls.push(el("button", { type: "button", class: "btn", text: "Sign out", onclick: async () => {
      const ok = await confirmDialog({ title: `Sign out of ${r.name}?`, confirmLabel: "Sign out",
        message: `Chats, bots and tasks on "${r.name}" stop working until you sign in again. Your other sign-ins stay signed in.` });
      if (!ok) return;
      await api(`${base(r)}/sign-out`, { method: "POST" }).then(() => { toast(`Signed out of ${r.name}`, "success"); return refresh(); }).catch(() => {});
    } }));
  } else {
    controls.push(el("button", { type: "button", class: "btn primary", text: "Sign in", onclick: async (event) => {
      const button = event.currentTarget; button.disabled = true;
      try {
        await api(`${base(r)}/sign-in`, { method: "POST" });
        toast("Finish signing in in the window that opened.", "info");
        const done = await api(`${base(r)}/wait?timeout=120`).catch(() => null);
        if (done?.signed_in) toast(`${r.name} is signed in`, "success");
        await refresh();
      } catch (_) { /* api() shows the error */ } finally { button.disabled = false; }
    } }));
  }
  if (!r.first && !desktopOnlyHere()) controls.push(el("button", { type: "button", class: "btn quiet danger", text: "Remove", onclick: async () => {
    const ok = await confirmDialog({ title: `Remove ${r.name}?`, confirmLabel: "Remove sign-in",
      message: `Kairos forgets "${r.name}": its connection and its sign-in folder on this computer. Chats, bots and tasks set to it will need another model. Your other sign-ins are not touched.` });
    if (!ok) return;
    await api(`${base(r)}/remove`, { method: "POST" }).then(() => { toast(`${r.name} removed`, "success"); return refresh(); }).catch(() => {});
  } }));
  const input = el("input", { value: r.name, maxlength: "40", "aria-label": `New name for ${r.name}` });
  const save = el("button", { type: "button", class: "btn primary", text: "Save", onclick: async () => {
    await api(base(r), { method: "PATCH", body: JSON.stringify({ name: input.value.trim() }) }).then(() => refresh()).catch(() => {});
  } });
  input.addEventListener("keydown", (event) => { if (event.key === "Enter") save.click(); });
  rename.append(el("div", { class: "set-row-actions" }, [input, save]));
  if (r.signed_in) {
    api(`${base(r)}/usage`).then((reading) => { usage.textContent = usageText(reading); }).catch(() => {});
  }
  return row({ title: r.name, description: account(r), control: controls, below: [usage, rename], cls: "sign-in-row",
    // Its connections, so a connection's "Signed out" chip can run this row's own Sign in (fieldConnectionChips.js).
    attrs: { "data-sign-in": r.id, "data-sign-in-kind": r.kind, "data-endpoint-ids": (r.endpoint_ids || []).join(" ") } });
}
