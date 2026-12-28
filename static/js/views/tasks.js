import { api, el, customSelect, toast, iconButton } from "../api.js";
import { workspaceConfirm as confirmDialog, workspaceEmpty as emptyState } from '../workspaceParts.js';
import { renderTaskActivity } from '../taskActivity.js';
import { runNow, runGoing, runResult, runWaits, resetWords } from '../taskRunNow.js';
import { phoneDetails } from '../phoneRowDetails.js';
import { taskDefaultKind, taskDefaultName } from '../defaultModel.js';
import { ICONS } from "../icons.js";
import { renderBoard } from "./taskBoard.js";
import { renderTriggers } from "./taskTriggers.js";
import { shareButton } from "../storePublish.js";
import { libraryShareButton } from "../libraryShare.js";

// Only a plain scheduled automation can go to the shared library; a bot's routine travels with the bot.
const plainSchedule = (task) => ["once", "interval", "daily"].includes(task.schedule_kind) && !task.agent_id && !task.routine && !task.trigger && !task.builtin_action;
import { openBuilderBrief } from "../builderBrief.js";
import { runHistory, outcomeLabel, formatDuration, runTime, deliveryState } from "../runHistory.js";
import { accessPausedCard, runFailureCard, failedWord, pausedWord } from '../fieldRunCards.js';
import { checkedAgain } from '../botsAutomationModel.js';
import { fieldFeatureOn } from '../fieldFeatures.js';

// Built-in tasks gallery (David's ask 2026-08-31, matching Odysseus's
// premade-action preset picker — src/builtin_actions.py's tidy_sessions/
// daily_brief/summarize_emails/audit_skills/etc.) — a real, scoped-down
// subset (core/builtin_tasks.py) with a one-click Enable/Disable instead of
// filling out the custom name/prompt/schedule form by hand.

// The Schedule form's unsent draft, kept while Kairos stays open so leaving Automations
// and coming back doesn't lose it (2026-11-05, found by g6-checks.cjs). Cleared
// once the task is scheduled. Not saved to disk: it is a draft, not a setting.
// readDraft reads the last form's fields (they stay readable once the view is gone).
let readDraft = null;
// 2026-11-05: a task can deliver to a channel that is no longer in /api/channels
// (removed, or never set up here). Keep it as its own option so the menu says
// where it goes instead of showing a blank label.
const missingChannel = (channels, id) => id && !channels.some((c) => c.id === id)
  ? el("option", { value: id, text: `${id} (not set up)` }) : null;
// The same for a model connection that is gone, also when it was the only one; its id says nothing to a person. A list that
// could not be read (null) does not say that it is gone.
const missingModel = (read, id) => id && !read?.some((m) => m.id === id)
  ? el("option", { value: id, text: read ? "Model not set up" : "Model could not be read" }) : null;

export async function render(container, _tab, options = {}) {
  container.innerHTML = "";

  const header = el("div", { class: "view-header" }, [
    el("div", {}, [
      el("h2", { text: "Automations" }),
      el("div", { class: "sub", text: "Give recurring work a rhythm. Schedule it once, keep moving." }),
    ]),
  ]);

  const builtinCard = el("div", { class: "glass card automation-library" });
  const buildButton = el("button", { type: "button", class: "btn primary", text: "Build with Kairos", "data-build-kind": "automation", "aria-haspopup": "dialog" });
  header.append(buildButton);
  buildButton.addEventListener("click", () => openBuilderBrief(buildButton, "automation", "Automation brief", container));
  await refreshBuiltins(builtinCard);

  const form = el("details", { class: "disclosure-panel" });
  const nameInput = el("input", { placeholder: "e.g. Morning summary" });
  const promptInput = el("input", { placeholder: "e.g. Summarize my open notes" });
  const kindSelect = customSelect({}, [
    el("option", { value: "once", text: "Once, at a time" }),
    el("option", { value: "daily", text: "Every day at…" }),
    el("option", { value: "interval", text: "Every N minutes" }),
  ]);
  const runAtInput = el("input", { type: "datetime-local" });
  const intervalInput = el("input", { type: "number", placeholder: "30" });
  // "Every day at 6:00 am" (David's ask 2026-09-04) — an interval can't
  // express it: its next run is computed from now at each run, so a 24h
  // interval is anchored to whenever you created it and drifts from there.
  const dailyInput = el("input", { type: "time", value: "06:00" });
  const channels = await api("/api/channels");
  const channelSelect = customSelect({ style: "font-size:12.5px;" }, [
    el("option", { value: "", text: "Automations tab only" }),
    ...channels.map((c) => el("option", { value: c.id, text: `${c.label}${c.configured ? "" : " (not configured)"}` })),
  ]);
  const [models, runsOn] = await Promise.all([api("/api/models").catch(() => []), tasksDefault()]);
  const formModelSelect = customSelect({ class: "task-model", style: "font-size:12.5px;" }, [
    el("option", { value: "", text: taskDefaultName(models, runsOn) }),
    ...models.map((m) => el("option", { value: m.id, text: m.name })),
  ]);
  const addBtn = el("button", { class: "btn", text: "Schedule" });

  // Labeled fields instead of seven bare placeholder-only inputs crammed
  // into one wrapping row (audit 2026-09-03).
  const runAtField = el("div", { class: "field" }, [el("label", { text: "Run at" }), runAtInput]);
  const intervalField = el("div", { class: "field field-sm" }, [el("label", { text: "Every (min)" }), intervalInput]);
  const dailyField = el("div", { class: "field field-sm" }, [el("label", { text: "At (time)" }), dailyInput]);
  intervalField.style.display = "none";
  dailyField.style.display = "none";

  kindSelect.addEventListener("change", () => {
    const kind = kindSelect.value;
    runAtField.style.display = kind === "once" ? "" : "none";
    intervalField.style.display = kind === "interval" ? "" : "none";
    dailyField.style.display = kind === "daily" ? "" : "none";
  });

  // One line under the whole form, so a narrow field (Every (min)) doesn't wrap it or shift the row.
  const refusal = el("div", { class: "field-error", id: "tasks-form-error", role: "alert", hidden: true });
  form.append(
    el("summary", { text: "+ Schedule a task" }),
    el("div", { class: "form-grid" }, [
      el("div", { class: "field field-grow" }, [el("label", { text: "Name" }), nameInput]),
      el("div", { class: "field field-grow" }, [el("label", { text: "Prompt to run" }), promptInput]),
      el("div", { class: "field" }, [el("label", { text: "Schedule" }), kindSelect]),
      runAtField,
      dailyField,
      intervalField,
      el("div", { class: "field" }, [el("label", { text: "Model" }), formModelSelect]),
      el("div", { class: "field" }, [el("label", { text: "Deliver to" }), channelSelect]),
      addBtn,
      refusal,
    ])
  );
  // A refused Schedule says what is missing next to the field (2026-11-05: it used to do nothing).
  const fieldInputs = [nameInput, promptInput, runAtInput, dailyInput, intervalInput];
  const clearRefusal = (input) => {
    if (input.getAttribute("aria-invalid") !== "true") return;
    input.removeAttribute("aria-invalid"); input.removeAttribute("aria-describedby");
    refusal.hidden = true; refusal.textContent = "";
  };
  const refuse = (input, message) => {
    for (const other of fieldInputs) clearRefusal(other);
    input.setAttribute("aria-invalid", "true"); input.setAttribute("aria-describedby", refusal.id);
    refusal.textContent = message; refusal.hidden = false;
    input.focus();
  };

  for (const input of fieldInputs) input.addEventListener("input", () => clearRefusal(input));
  const d = readDraft?.();
  readDraft = () => ({ open: form.open, name: nameInput.value, prompt: promptInput.value, kind: kindSelect.value, runAt: runAtInput.value,
    daily: dailyInput.value, interval: intervalInput.value, channel: channelSelect.value, model: formModelSelect.value });
  if (d && (d.name || d.prompt)) {
    nameInput.value = d.name; promptInput.value = d.prompt; runAtInput.value = d.runAt; dailyInput.value = d.daily; intervalInput.value = d.interval;
    kindSelect.value = d.kind; kindSelect.dispatchEvent(new Event("change"));
    if (d.channel && channels.some((c) => c.id === d.channel)) channelSelect.value = d.channel;
    if (d.model && models.some((m) => m.id === d.model)) formModelSelect.value = d.model;
    form.open = d.open;
  }

  const create = el('button', { type: 'button', class: 'btn workspace-phone-only workspace-round', 'aria-label': 'New task', onclick: () => { form.open = true; nameInput.focus(); } });
  create.innerHTML = ICONS.plus;
  header.append(create);
  buildButton.classList.add('tasks-build-button');
  const list = el("div", { id: "tasks-list", class: 'rd-stagger', style: "margin-top:14px;" });
  const activity = el('section', { class: 'task-activity', hidden: false });
  list.activity = activity;
  list.builtinCard = builtinCard;
  const boardCard = el("div", { class: "glass card task-board-card" });
  // Webhook triggers (2026-10-05): outside events that start work.
  const triggersCard = el("div", { class: "glass card triggers-card" });
  const routinesHeading = el('h3', { class: 'workspace-phone-only tasks-routines-heading', text: 'Routines' });
  routinesHeading.append(el('button', { type: 'button', class: 'phone-section-link', text: 'See all', onclick: () => {
    list.classList.toggle('tasks-show-all');
    routinesHeading.lastElementChild.textContent = list.classList.contains('tasks-show-all') ? 'Show less' : 'See all';
  } }));
  const wrap = el("div", { class: "view-constrained tasks-workspace" }, [header, activity, boardCard, form, routinesHeading, list, triggersCard, builtinCard]);
  container.append(wrap);
  await renderBoard(boardCard);
  await renderTriggers(triggersCard).catch(() => triggersCard.remove()); // admin only

  addBtn.addEventListener("click", async () => {
    const name = nameInput.value.trim();
    const prompt = promptInput.value.trim();
    if (!name) return refuse(nameInput, "Name: give the task a name.");
    if (!prompt) return refuse(promptInput, "Prompt to run: say what the task should do.");
    const body = { name, prompt, schedule_kind: kindSelect.value, deliver_to_channel: channelSelect.value || null,
                   endpoint_id: formModelSelect.value || null };
    if (kindSelect.value === "once") {
      if (!runAtInput.value) return refuse(runAtInput, "Run at: pick when it runs.");
      body.run_at = new Date(runAtInput.value).toISOString();
    } else if (kindSelect.value === "daily") {
      if (!dailyInput.value) return refuse(dailyInput, "At (time): pick a time of day.");
      body.run_time = dailyInput.value; // "HH:MM", local — the backend anchors to it
    } else {
      const minutes = parseInt(intervalInput.value, 10);
      if (!(minutes > 0)) return refuse(intervalInput, "Every (min): use a whole number of minutes, 1 or more.");
      body.interval_seconds = minutes * 60;
    }
    for (const input of fieldInputs) clearRefusal(input);
    await api("/api/tasks", { method: "POST", body: JSON.stringify(body) });
    nameInput.value = ""; promptInput.value = ""; runAtInput.value = ""; intervalInput.value = "";
    await refresh(list);
  });

  await refresh(list);
  // Opened for one task (a link in the Inbox): bring it into view, with the keys on it.
  const asked = options.taskId && [...list.querySelectorAll("[data-task]")].find((card) => card.dataset.task === options.taskId);
  if (asked) { asked.tabIndex = -1; asked.scrollIntoView({ block: "center" }); asked.focus({ preventScroll: true, focusVisible: true }); }   // framed after a mouse press too
}

// "06:00" -> "6:00 AM", using the viewer's own locale conventions. The stored
// value stays 24-hour "HH:MM" — this is display only.
function formatTime(hhmm) {
  if (!hhmm) return "";
  const [h, m] = String(hhmm).split(":").map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

async function refreshBuiltins(card) {
  const [builtins, channels] = await Promise.all([api("/api/tasks/builtin"), api("/api/channels")]);
  card.innerHTML = "";
  card.append(
    el("div", { class: "title", text: "Automation library" }),
    el("div", { class: "meta", style: "margin:4px 0 18px;", text: "Useful routines, ready to make your own." }),
  );
  const grid = el("div", { class: "automation-grid rd-stagger" });
  // One that Kairos paused is said as in the list above, with the same way out: Allow for an API key, else Check again.
  const isUp = (b) => Boolean(b.enabled || pausedBy(b));
  for (const b of builtins.sort((a, b) => Number(isUp(b)) - Number(isUp(a)))) {
    const paused = pausedBy(b), up = isUp(b), task = { id: b.task_id, name: b.label }, list = () => document.getElementById("tasks-list");
    const channelSelect = customSelect({ style: "font-size:11px;", disabled: up }, [
      el("option", { value: "", text: "Automations tab only" }),
      ...channels.map((c) => el("option", { value: c.id, text: c.label })),
      missingChannel(channels, b.deliver_to_channel),
    ]);
    channelSelect.value = b.deliver_to_channel || "";
    channelSelect.disabled = Boolean(b.task_id);
    const toggleBtn = el("button", { class: up ? "btn danger" : "btn", text: up ? "Disable" : "Enable" });
    toggleBtn.addEventListener("click", async () => {
      toggleBtn.disabled = true;
      try {
        if (up) {
          await api(`/api/tasks/${b.task_id}`, { method: "PATCH", body: JSON.stringify({ enabled: false }) });
          toast(`${b.label} turned off. History kept.`, "success");
        } else {
          const made = await api(`/api/tasks/builtin/${b.action_id}/enable`, { method: "POST", body: JSON.stringify({ deliver_to_channel: channelSelect.value || null }) });
          toast(...turnedOn(made, `${b.label} turned on`));
        }
        await refreshBuiltins(card);
        if (list()) await refresh(list());
      } catch (error) {
        toast(error.message, "error"); toggleBtn.disabled = false;
      }
    });
    const answer = paused ? el("button", { type: "button", class: "btn", text: needsOk(b) ? "Allow" : "Check again", "aria-label": `${needsOk(b) ? "Allow" : "Check again"}: ${b.label}`,
      onclick: () => (needsOk(b) ? allowKey(task, list()) : checkAgain(task, list())) }) : null;
    grid.appendChild(el("div", { class: "automation-card", "data-mobile-row": "" }, [
      el("div", {}, [
        el("div", { class: "title", style: "font-size:12.5px;", text: b.label }),
        el("div", { class: "meta", style: "margin-top:3px;", text: b.description }),
        el("div", { class: "meta", style: "margin-top:3px;color:var(--text-faint);", text: `${b.uses_model ? "Uses model" : "No model call"} · ${b.default_daily_time ? `every day at ${formatTime(b.default_daily_time)}` : `every ${Math.round(b.default_interval_seconds / 3600)}h`}${paused ? ` · ${paused}` : ""}` }),
      ]),
      el("div", { class: answer ? "automation-answers" : "", style: "display:flex;flex-direction:column;gap:6px;align-items:stretch;" },
        [channelSelect, answer ? el("span", {}, [answer, toggleBtn]) : toggleBtn]),
    ]));
  }
  card.appendChild(grid);
}

const POLL_MS = 5000;

// On, or off with a run still to come (a one-time task whose time is used, or one started by hand or a webhook while it is
// kept off): Turn off calls that off.
const isOn = (task) => Boolean(task.enabled || runWaits(task));

// Paused by Kairos, not turned off by anybody: it waits for your OK (an API key), or for something it needs
// (services/routine_access.py). It stays among the tasks that are on, says why in place of its next time, and Turn off
// calls it off. The words are the Automations page's.
const needsOk = (task) => (task.access_check?.problems || []).some((problem) => problem.fix_kind === "key");
const pausedBy = (task) => (task.access_paused && !task.enabled) || (task.access_runs?.length && runWaits(task) && needsOk(task)) ? pausedWord(task.access_check) : "";
const stays = (task) => Boolean(isOn(task) || pausedBy(task));

// What turning one on came to: with something missing the server keeps it paused, so it is not said to be on.
const turnedOn = (saved, words) => (saved && pausedBy(saved) ? [pausedWord(saved.access_check), "info"] : [words, "success"]);

// The list, and the Automation library under it: one change shows in both.
async function redraw(list) {
  if (!list) return;
  if (list.builtinCard) await refreshBuiltins(list.builtinCard);
  await refresh(list);
}

async function allowKey(task, list) {
  try { await api(`/api/tasks/${task.id}/allow-key`, { method: "POST" }); }
  catch (error) { toast(error.message, "error"); }
  await redraw(list);
}

// Looks again at once at what it waits for, and turns it back on when that is fixed: the Automations page's Check again.
async function checkAgain(task, list) {
  try { toast(...checkedAgain(task.name, await api(`/api/tasks/${task.id}/access-check`, { method: "POST" }))); }
  catch (error) { toast(error.message, "error"); }
  await redraw(list);
}

// Channels, models and the sign-in state change on other pages, not while a run goes on: a poll reuses them for a minute.
const META_MS = 60000;

const tasksDefault = () => api("/api/models/tasks-default", { toast: false }).catch(() => null);

// `poll`: the timer's own refresh (not one a person's action asked for). It leaves the list as it is when nothing in it changed.
async function refresh(list, poll = false) {
  clearTimeout(list.pollTimer);
  const meta = poll && list.meta && Date.now() - list.meta.at < META_MS ? list.meta : null;
  const [allTasks, channels, modelsRead, auth, runsOn] = meta ? [await api("/api/tasks"), meta.channels, meta.modelsRead, meta.auth, meta.runsOn]
    : await Promise.all([api("/api/tasks"), api("/api/channels"), api("/api/models").catch(() => null), api("/api/auth/status").catch(() => ({})), tasksDefault()]);
  if (!meta) list.meta = { at: Date.now(), channels, modelsRead, auth, runsOn };
  const models = modelsRead || [];
  // Cards live on the work board above, not in the scheduled list.
  const tasks = allTasks.filter((t) => t.schedule_kind !== "card").sort((a, b) => Number(!stays(a)) - Number(!stays(b)));
  const recordedRuns = [];
  // While something runs, keep the list current so its Stop button and then
  // its result appear without a reload (roadmap phase 4).
  // A Run now answered at once (taskRunNow.js): when its run is over, say how it went, as the wait used to.
  for (const [id, name] of list.watching || []) {
    if (tasks.some((t) => t.id === id && t.run_started_at)) continue;
    list.watching.delete(id);
    api(`/api/tasks/${id}/runs`).then((runs) => { const run = runs?.[0]; if (run && !runGoing(run)) toast(...runResult(name, run)); }).catch(() => {});
  }
  if (tasks.some((t) => t.run_started_at) || list.watching?.size) {
    list.pollTimer = setTimeout(() => { if (document.body.contains(list)) refresh(list, true); }, POLL_MS);
  }
  // Every task's run history is asked for at once and the list is drawn when they are all here (they were asked for one after
  // another, with the list already emptied).
  const history = await Promise.all(tasks.map((task) => task.last_run_at ? api(`/api/tasks/${task.id}/runs`) : null));
  const snapshot = JSON.stringify([tasks, channels, auth, history]);
  if (poll && list.drawn === snapshot && list.childElementCount) return;
  list.drawn = snapshot;
  list.innerHTML = "";
  if (!list.activity.childElementCount) list.activity.append(el('p', { class: 'meta', role: 'status', text: 'Loading recorded runs…' }));
  if (tasks.length === 0) {
    renderTaskActivity(list.activity, recordedRuns);
    list.appendChild(emptyState({
      icon: ICONS.tasks, mascot: "sleeping",
      title: "No scheduled tasks",
      hint: "Choose a routine from the library below, or schedule your own prompt. Output can be delivered straight to Discord.",
      actionLabel: 'Schedule a task', onAction: () => {
        const form = list.parentElement.querySelector('details.disclosure-panel'); form.open = true; form.querySelector('input')?.focus();
      },
    }));
    return;
  }
  let offHeading = false;
  for (const [taskIndex, task] of tasks.entries()) {
    const paused = pausedBy(task), on = stays(task);
    if (!on && !offHeading) {
      list.append(el("h3", { class: "tool-store-heading", text: "Turned off", "data-disabled-tasks": "" }));
      offHeading = true;
    }
    const canEnable = task.schedule_kind !== "once" || (task.next_run_at && new Date(task.next_run_at) > new Date());
    const toggleBtn = el("button", { type: "button", class: "btn quiet", text: on ? "Turn off" : "Turn on",
      disabled: !on && !canEnable, title: !canEnable && !on ? "This one-time schedule has ended. Use Run now or schedule a new task." : "",
      onclick: async () => {
        toggleBtn.disabled = true;
        try {
          const saved = await api(`/api/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ enabled: !on }) });
          toast(...(!task.enabled && isOn(task) ? ["Called off: what waited to run again will not run.", "success"]
            : on ? ["Schedule turned off. History kept; an active run can finish.", "success"] : turnedOn(saved, "Schedule turned on for its next time.")));
          await redraw(list);
        } catch (error) { toast(error.message, "error"); toggleBtn.disabled = false; }
      } });
    const againBtn = paused && task.access_paused ? el("button", { type: "button", class: "btn quiet", text: "Check again", onclick: async () => {
      againBtn.disabled = true;
      await checkAgain(task, list);
    } }) : null;
    const waits = resetWords(task);
    const schedText = (task.schedule_kind === "once"
      ? `Once at ${task.next_run_at ? new Date(task.next_run_at).toLocaleString() : "(done)"}`
      : task.schedule_kind === "daily"
        ? `Every day at ${formatTime(task.run_time)}${paused ? "" : ` — next ${new Date(task.next_run_at).toLocaleString()}`}`
        : `Every ${Math.round(task.interval_seconds / 60)}m${paused ? "" : ` — next ${new Date(task.next_run_at).toLocaleTimeString()}`}`)
      + (paused || waits ? ` · ${paused || waits}` : "");

    const runBtn = el("button", { class: "btn", text: "Run now", onclick: async () => {
      runBtn.disabled = true;
      runBtn.textContent = "Running...";
      runBtn.after(stopBtn);
      const run = await runNow(task.id).catch((problem) => {
        toast(problem.message, "error");
        return null;
      });
      // Still going: this list re-reads itself while a run is on, and says how it went when it ends.
      if (runGoing(run)) (list.watching ||= new Map()).set(task.id, task.name);
      else if (run) toast(...runResult(task.name, run));
      await refresh(list);
    }});
    // Stop (roadmap phase 4): whoever started the run, it can be stopped.
    const stopBtn = el("button", { class: "btn danger", text: "Stop", onclick: async () => {
      stopBtn.disabled = true;
      try {
        await api(`/api/tasks/${task.id}/stop`, { method: "POST" });
        toast(`Stopping ${task.name}`, "success");
      } catch (problem) { toast(problem.message, "error"); }
      setTimeout(() => refresh(list), 800);
    }});
    const delBtn = iconButton(ICONS.trash, "Delete task", async () => {
      const ok = await confirmDialog({
        title: "Delete this task?",
        message: `"${task.name}" and its run history will be permanently deleted.`,
        confirmLabel: "Delete task",
      });
      if (!ok) return;
      await api(`/api/tasks/${task.id}`, { method: "DELETE" });
      await refresh(list);
      toast("Task deleted", "success");
    }, { danger: true });

    // Delivery target (David's ask 2026-08-31: task output sent to a
    // Settings > Connectors > Messaging destination instead of only sitting here).
    const deliverySelect = customSelect({ style: "font-size:11.5px;" }, [
      el("option", { value: "", text: "Automations tab only" }),
      ...channels.map((c) => el("option", { value: c.id, text: `${c.label}${c.configured ? "" : " (not configured)"}` })),
      missingChannel(channels, task.deliver_to_channel),
    ]);
    deliverySelect.value = task.deliver_to_channel || "";
    deliverySelect.addEventListener("change", async () => {
      await api(`/api/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ deliver_to_channel: deliverySelect.value }) });
    });
    // The model it runs on (Hermes track 2026-09-23): tasks always ran on
    // Claude before, whatever models were added.
    const modelSelect = customSelect({ class: "task-model", style: "font-size:11.5px;" }, [
      el("option", { value: "", text: taskDefaultName(models, runsOn) }),
      ...models.map((m) => el("option", { value: m.id, text: m.name })),
      missingModel(modelsRead, task.endpoint_id),
    ]);
    modelSelect.value = task.endpoint_id || "";
    modelSelect.addEventListener("change", async () => {
      const saved = await api(`/api/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ endpoint_id: modelSelect.value }) });
      if (!paused) return;
      // Another model may be all it waited for: the server looked again with the change.
      toast(...checkedAgain(task.name, { ...saved.access_check, turned_on: !pausedBy(saved), task: saved }));
      await redraw(list);
    });

    // Real bug found live (David: "i didn't get any response") — Run now
    // actually executes and GET /api/tasks/{id}/runs records real output,
    // but nothing in this view ever displayed it. Fixed by showing the
    // most recent run's output/error directly in the card.
    const runsHost = el("div", { style: "margin-top:8px;" });
    // The Claude connectors this task may use when nobody is watching (field report item 41, 2026-12-02): none by default, so a
    // run cannot reach claude.ai Gmail and the like; named ones load, but never their send or forward (core/brain.py).
    if (!task.builtin_action && task.schedule_kind !== "card" && !task.agent_id) {
      const names = (task.allowed_connectors || []).join(", ");
      const connectors = el("input", { type: "text", class: "task-connectors", value: names, placeholder: "None",
        "aria-label": `Claude connectors ${task.name} may use`, "data-task-connectors": task.id, autocomplete: "off", spellcheck: "false" });
      connectors.addEventListener("change", async () => {
        const list = connectors.value.split(",").map((s) => s.trim()).filter(Boolean);
        try {
          await api(`/api/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ allowed_connectors: list }) });
          toast(list.length ? `${task.name} may use ${list.join(", ")}` : `${task.name} uses no Claude connectors`, "success");
        } catch (problem) { toast(problem.message, "error"); connectors.value = names; }
      });
      // Only a task that runs on Claude (Claude Code) has connectors; on another model the field would promise nothing.
      const onClaude = (id) => (id ? models.find((m) => m.id === id)?.kind : taskDefaultKind(models, runsOn)) === "claude_cli";
      const connectorsRow = el("label", { class: "meta task-connectors-row", style: "display:flex;gap:8px;align-items:center;flex-wrap:wrap;" }, [
        el("span", { text: "Claude connectors it may use (comma-separated, e.g. Gmail). It reads freely; anything that sends, shares or changes waits for your OK in the Inbox:" }), connectors]);
      connectorsRow.hidden = !onClaude(task.endpoint_id);
      modelSelect.addEventListener("change", () => { connectorsRow.hidden = !onClaude(modelSelect.value); });
      runsHost.append(connectorsRow);
      // "Allowed connectors run unattended" (2.4.0 field runs, host feature task_connectors_unattended): tools set to
      // Allowed in Settings > Connectors run without asking; sends and deletes still wait for your OK.
      // "Tools it needs" (host feature task_declared_tools): a missing one makes the run fail and tells you.
      fieldFeatureOn('task_declared_tools').then((on) => {
        if (!on) return;
        const needs = (task.needs || []).join(", ");
        const field = el("input", { type: "text", class: "task-needs", value: needs, placeholder: "None",
          "aria-label": `Tools ${task.name} needs`, "data-task-needs": task.id, autocomplete: "off", spellcheck: "false" });
        field.addEventListener("change", async () => {
          const list = field.value.split(",").map((s) => s.trim()).filter(Boolean);
          try {
            await api(`/api/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ needs: list }) });
            task.needs = list;
            toast(list.length ? `${task.name} fails and tells you if ${list.join(", ")} is missing` : `${task.name} declares no needs`, "success");
          } catch (problem) { toast(problem.message, "error"); field.value = needs; }
        });
        const needsRow = el("label", { class: "meta task-needs-row", style: "display:flex;gap:8px;align-items:center;flex-wrap:wrap;" }, [
          el("span", { text: "Tools or connectors it needs (comma-separated). If one is missing the run fails and you are told, instead of finishing as nothing new:" }), field]);
        connectorsRow.after(needsRow);
      });
      fieldFeatureOn('task_connectors_unattended').then((on) => {
        if (!on) return;
        const box = el("input", { type: "checkbox", "data-task-unattended": task.id });
        box.checked = Boolean(task.connectors_run_unattended);
        box.addEventListener("change", async () => {
          try {
            await api(`/api/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ connectors_run_unattended: box.checked }) });
            task.connectors_run_unattended = box.checked;
          } catch (problem) { toast(problem.message, "error"); box.checked = !box.checked; }
        });
        const row = el("label", { class: "meta task-unattended-row", style: "display:flex;gap:8px;align-items:center;" }, [
          box, el("span", { text: "Allowed connectors run unattended. Sends still ask." })]);
        row.hidden = connectorsRow.hidden;
        modelSelect.addEventListener("change", () => { row.hidden = connectorsRow.hidden; });
        connectorsRow.after(row);
      });
    }

    // A failed run the server explained (2.4.0 field reports, host feature task_run_recovery: failure_cause and the rest
    // are only ever on a run while it is on): the red line under the name, and the card in place of the bare error.
    const lastRun = task.last_run_at ? history[taskIndex]?.[0] : null;
    const failed = lastRun && lastRun.failure_cause && lastRun.outcome !== "ok" ? lastRun : null;
    const failedLine = failed ? failedWord({ lastRun: { at: failed.started_at || failed.ran_at }, retry_at: task.retry_at }) : "";
    const card = el("div", { class: "glass bracket card has-row-actions", "data-task": task.id, "data-enabled": String(on), "data-mobile-row": "" }, [
      el("div", { class: "card-row" }, [
        el("div", {}, [
          el("div", { class: "title", text: task.name + (task.builtin_action ? " · built-in" : "") }), // ones turned off sit under "Turned off"
          el("div", { class: "meta", text: schedText }),
          failed ? el("div", { class: "meta field-failed-word", text: failedLine }) : null,
        ]),
        el("div", { class: "card-row", style: "gap:6px;" }, [modelSelect, deliverySelect, againBtn, toggleBtn, task.run_started_at ? stopBtn : runBtn,
          plainSchedule(task) ? libraryShareButton("automation", task.id, { text: "Share with this Kairos" }) : null,
          auth.is_admin && !task.builtin_action ? shareButton("automation", task.id) : null,
          el("div", { class: "row-actions" }, [delBtn])]),
      ]),
      runsHost,
    ]);
    list.appendChild(card);
    const details = el('div', { class: 'task-row-details' });
    details.append(...card.children); card.append(details);
    const next = paused || (task.next_run_at ? new Date(task.next_run_at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : waits || 'Not scheduled');
    const row = el('button', { type: 'button', class: 'workspace-phone-only task-routine-row', 'aria-haspopup': 'dialog',
      'aria-label': `${task.name}. ${paused ? `${paused}. ` : ''}Open task controls`, onclick: () => phoneDetails(task.name, [details], row) }, [
      el('span', { class: 'task-schedule-icon', 'aria-hidden': 'true' }),
      el('span', { class: 'task-routine-name', text: task.name }),
      el('span', { class: `task-routine-next${failed && !paused ? ' field-failed-word' : ''}`, text: failed && !paused ? failedLine : next }),
    ]);
    row.firstElementChild.innerHTML = ICONS.calendar || ICONS.tasks;
    card.prepend(row);

    // Why it is paused, with what puts it right: the person's OK to an API key (services/key_consent.py), a sign-in.
    if (paused && task.access_check?.problems?.length) {
      runsHost.append(accessPausedCard(task.access_check, { onFix: async (problem) => {
        if (problem.fix_kind !== "key") { (await import("./settings.js")).openSettingsWindow("connections"); return; }
        await allowKey(task, list);
      } }));
    }
    if (task.run_started_at) {
      runsHost.append(el("div", { class: "meta", style: "margin-top:4px;color:var(--accent);",
        text: `Running now, started ${new Date(task.run_started_at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` }));
    }
    if (task.last_run_at) {
      const runs = history[taskIndex];
      recordedRuns.push(...runs);
      const last = runs[0];
      if (last) {
        const chan = channels.find((c) => c.id === task.deliver_to_channel);
        const deliveryLabel = chan ? chan.label : task.deliver_to_channel;
        const historyPanel = el("details", { class: "run-history-panel" }, [
          el("summary", { text: `Run history (${runs.length})` }),
          runHistory(runs, { deliveryLabel }),
        ]);
        if (failed) runsHost.append(runFailureCard(failed, {
          retryAt: task.retry_at || null,
          waiting: 1 + (task.retry_more?.length || 0),
          onDontRetry: async () => {
            try { await api(`/api/tasks/${task.id}/retry/cancel`, { method: "POST" }); toast("It won’t try again on its own", "info"); }
            catch (problem) { toast(problem.message, "error"); }
            await refresh(list);
          },
          onTryNow: () => runBtn.click(),
          onSteps: () => { historyPanel.open = true; historyPanel.scrollIntoView({ block: "nearest", behavior: "smooth" }); },
        }));
        else runsHost.append(
          el("div", { class: "meta", style: "margin-top:4px;color:var(--text-faint);",
            text: `Last run: ${runTime(last)} · ${outcomeLabel(last.outcome)} · ${formatDuration(last.duration_seconds)}` }),
          el("div", {
            class: "meta",
            style: `margin-top:4px;white-space:pre-wrap;color:${last.error ? "var(--danger)" : "var(--text)"};`,
            text: last.error ? `Error: ${last.error}` : last.output,
          }),
        );
        // Delivery outcome was previously silent everywhere but the server
        // log (David found this live 2026-09-02 — a Discord bot with no
        // allowed_user_id set failed delivery with no visible error at all).
        // Since phase 4 a failed send is retried, and the history says so.
        const state = deliveryState(last, deliveryLabel);
        if (state && (state.error || last.delivery?.attempts)) {
          runsHost.append(el("div", {
            class: "meta",
            style: `margin-top:4px;color:${state.error ? "var(--danger)" : "var(--text-dim)"};`,
            text: state.error ? `${state.text[0].toUpperCase()}${state.text.slice(1)} — check Settings > Connectors > Messaging.`
              : `${state.text[0].toUpperCase()}${state.text.slice(1)}.`,
          }));
        }
        runsHost.append(historyPanel);
      }
    }
  }
  if (list.isConnected) renderTaskActivity(list.activity, recordedRuns);
}
