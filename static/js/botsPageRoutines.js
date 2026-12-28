// A bot's Routines section (round 2, 2026-11-17): the mock's "Bot · Routines" board. Each routine is a card with its schedule sentence
// and next run, a row of run ticks (green done, red failed) from the routine's own run history, and a gold switch. Pressing a card opens
// a side sheet with When, What it does, Asks first for, Last runs and a gold Run now. That gives a bot's own routines a path to their run
// history (the iPhone has none: its run history lives only in the Automations sheet). A month beside the list marks the days the routines
// run, from the same calendar data the Automations page uses.
//
// Every call is one botsSectionRoutines.js (the panel's section, still there) and the Automations page already make:
//   GET   /api/bot-routines?bot_id=          the list, with recent runs
//   PATCH /api/bot-routines/:id              { enabled, expected_revision }
//   POST  /api/bot-routines/:id/run          { request_id }
//   GET   /api/bot-routines?start&end&bot_id the month's occurrences
import { api, toast } from './api.js';
import { h, openMenu } from './botsUi.js';
import { icon } from './botsIcons.js';
import { Group, Caps, Row, openSideSheet, reducedMotion } from './botsPageParts.js';
import { normalizeRoutine, normalizeRun, describeSchedule, nextRunWord, lastRunDot, whenMid, firstLine, refusalOf, RUN_WORDS, localZone, dateKey, zonedParts, zonedWallToMs } from './botsAutomationModel.js';
import { sortRoutines } from './botsSectionRoutines.js';
import { buildEvents, monthGrid } from './botsAutomationCalendar.js';
import { WEEKDAY_LETTERS } from './calendarWeek.js';
import { modelLine, routineModelRow, mountHold } from './botsModelChoice.js';

const POLL_MS = 15000;
const TICKS = 8;
const go = (tab, options = {}) => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab, ...options } }));

// A run's tick colour: done is green, failed or missed is red, anything else is quiet.
export const tickClass = status => (status === 'completed' ? 'is-ok' : status === 'failed' || status === 'missed' ? 'is-bad' : 'is-quiet');
// The oldest of the last runs on the left, so the row reads as a timeline ending in the newest.
export const tickRuns = routine => (routine.runs || []).slice(0, TICKS).reverse();

const accessText = (routine, agent) => {
  const bits = [];
  if (routine.access === 'read-and-draft') bits.push('It only reads and drafts. Anything it would send or change waits for you.');
  else bits.push(`${agent.name} follows its approval setting (${({ ask: 'Ask', edits: 'Edits', auto: 'Auto', full: 'Full', custom: 'Custom' })[agent.approval_mode] || 'Ask'}), so a change or an outside message asks first unless that is set to Full.`);
  if (routine.call) bits.push('It may ring you when it needs you.');
  return bits.join(' ');
};

// ctx: { agent() }
export function mountRoutines(host, ctx) {
  const root = h('div', { class: 'bots-routines-page' });
  host.replaceChildren(root);
  let disposed = false, routines = [], loaded = false, failed = false, version = 0, signature = '', month = null, monthFailed = false, monthVersion = 0, monthMs = Date.now();
  const seen = new Set();
  let timer = 0;
  const agentId = () => ctx.agent().id;

  async function load() {
    const at = ++version;
    try {
      const data = await api(`/api/bot-routines?bot_id=${encodeURIComponent(agentId())}`, { toast: false });
      if (disposed || at !== version) return;
      const list = Array.isArray(data) ? data : data?.routines;
      if (!Array.isArray(list)) throw new Error('no list');   // not an empty one (AR94)
      routines = sortRoutines(list.map(normalizeRoutine).filter(Boolean));
      failed = false; loaded = true;
    } catch {
      if (disposed || at !== version) return;
      failed = !loaded;
    }
    draw();
    loadMonth();
  }

  // The month that was read, while it is the one shown; only the newest read counts, and a failed one keeps it (AR96).
  const monthKey = () => { const p = zonedParts(monthMs, localZone()); return `${p.year}-${p.month}`; };
  const shownMonth = () => (month?.key === monthKey() ? month : null);
  async function loadMonth() {
    const at = ++monthVersion, key = monthKey();
    const zone = localZone(), p = zonedParts(monthMs, zone);
    const from = zonedWallToMs(p.year, p.month, 1, 0, 0, zone), to = zonedWallToMs(p.month === 12 ? p.year + 1 : p.year, p.month === 12 ? 1 : p.month + 1, 1, 0, 0, zone);
    try {
      const data = await api(`/api/bot-routines?start=${from / 1000}&end=${to / 1000}&bot_id=${encodeURIComponent(agentId())}`, { toast: false });
      if (disposed || at !== monthVersion) return;
      const found = Array.isArray(data) ? data : data?.routines;
      if (!Array.isArray(found)) throw new Error('no list');
      const list = found.map(normalizeRoutine).filter(Boolean);
      // Runs come from each routine and from the response's own list, as the Automations page reads them.
      const runs = [...(data?.runs || []).map(normalizeRun).filter(Boolean), ...list.flatMap(r => r.runs.map(run => ({ ...run, routineId: run.routineId || r.id })))];
      const occurrences = Array.isArray(data?.occurrences) ? data.occurrences : (data?.routines || []).flatMap(r => (r.occurrences || []).map(o => ({ ...(typeof o === 'string' ? { at: o } : o), routine_id: r.id })));
      const events = buildEvents(list, { from, to, occurrences, runs, now: Date.now() });
      const days = new Map();
      for (const event of events) days.set(dateKey(event.at, zone), (days.get(dateKey(event.at, zone)) || 0) + 1);
      month = { key, days, zone, events }; monthFailed = false;
    } catch { if (disposed || at !== monthVersion) return; monthFailed = !shownMonth(); }
    if (drawn()) { signature = ''; draw(); } else drawMonth();
  }

  async function setEnabled(routine, enabled, control) {
    try {
      await api(`/api/bot-routines/${encodeURIComponent(routine.id)}`, { method: 'PATCH', body: JSON.stringify({ enabled, expected_revision: String(routine.revision) }), toast: false });
    } catch (error) {
      control?.setAttribute('aria-checked', String(!enabled));
      toast(refusalOf(error).status === 409 ? 'That changed somewhere else. Reloaded.' : refusalOf(error).message, 'error');
    }
    await load();
    document.dispatchEvent(new CustomEvent('kairos:bots-automation-changed', { detail: { routineId: routine.id } }));
  }

  async function openEditor(routine, opener) {
    const editor = await import('./botsAutomationEditor.js');
    editor.openRoutineEditor({ id: routine?.id || '', agentId: agentId(), routine: routine || null, onSaved: () => load(), opener });
  }

  // -- the card -----------------------------------------------------------------------------------
  function schedule(routine) {
    const next = routine.enabled ? (routine.nextRunAt ? `Next ${whenMid(routine.nextRunAt)}` : '') : 'Paused';
    return [describeSchedule(routine.schedule), next].filter(Boolean).join(' · ');
  }

  function card(routine, at) {
    const ticks = tickRuns(routine);
    const trouble = routine.checkTrouble || (routine.lastRun && ['failed', 'missed'].includes(routine.lastRun.status) ? (routine.lastRun.error || routine.lastRun.summary) : '');
    const open = h('button', { type: 'button', class: 'bots-rcard-open rd-press rd-press-row', 'aria-label': `${routine.name}. ${schedule(routine)}. Details` }, [
      h('span', { class: 'bots-grow-ico', 'aria-hidden': 'true' }, [icon('clock', { size: 17 })]),
      h('span', { class: 'bots-grow-main' }, [
        h('span', { class: 'bots-grow-title', text: routine.name }),
        h('span', { class: 'bots-grow-hint', text: schedule(routine) }),
        ticks.length ? h('span', { class: 'bots-runs', 'aria-label': `Last ${ticks.length} runs: ${ticks.filter(r => r.status === 'completed').length} done, ${ticks.filter(r => ['failed', 'missed'].includes(r.status)).length} failed` },
          ticks.map(run => h('i', { class: tickClass(run.status), title: RUN_WORDS[run.status] || run.status }))) : null,
        trouble ? h('span', { class: 'bots-rcard-trouble', text: String(trouble).slice(0, 140) }) : null]),
      h('span', { class: 'bots-grow-chev', 'aria-hidden': 'true' }, [icon('chevron-right', { size: 14 })]),
    ]);
    const toggle = h('button', { type: 'button', role: 'switch', class: 'bots-tog rd-press rd-press-round', 'aria-checked': String(routine.enabled), 'aria-label': `${routine.name} on`, 'data-toggle': '' }, [h('i')]);
    toggle.addEventListener('click', () => { const next = toggle.getAttribute('aria-checked') !== 'true'; toggle.setAttribute('aria-checked', String(next)); setEnabled(routine, next, toggle); });
    open.addEventListener('click', () => openSheet(routine, open));
    const node = h('div', { class: 'bots-rcard', 'data-routine-id': routine.id, 'data-enabled': routine.enabled ? 'true' : 'false' }, [open, toggle]);
    if (!seen.has(routine.id)) { seen.add(routine.id); node.classList.add('rd-arrive'); node.style.setProperty('--i', String(Math.min(at, 8))); }
    return node;
  }

  // -- the side sheet -------------------------------------------------------------------------------
  function openSheet(routine, opener) {
    const agent = ctx.agent();
    // The card list can redraw while the sheet is open, replacing the button that opened it: focus returns to this
    // routine's button as it is now.
    const back = () => opener?.isConnected ? opener : root.querySelector(`.bots-rcard[data-routine-id="${CSS.escape(routine.id)}"] .bots-rcard-open`);
    openSideSheet({ label: `${routine.name}, routine`, opener: back, build(sheet, { close }) {
      const runs = (routine.runs || []).slice(0, 5);
      const runRows = runs.length ? runs.map(run => {
        const when = run.startedAt ? whenMid(run.startedAt).replace(/^./, c => c.toUpperCase()) : 'Not started';
        const word = RUN_WORDS[run.status] || run.status;
        const detail = run.error ? `failed: ${run.error}` : run.summary ? firstLine(run.summary, 70) : '';
        const line = h('span', { class: 'bots-grow-main' }, [h('span', { class: 'bots-grow-title', text: `${when} · ${word}` }), modelLine(run.modelPick), detail ? h('span', { class: 'bots-grow-hint', text: detail }) : null]);
        const dot = h('span', { class: `bots-run-dot ${tickClass(run.status)}`, 'aria-hidden': 'true' });
        if (!run.threadId) return h('div', { class: 'bots-grow', 'data-run-id': run.id }, [dot, line]);
        const row = h('button', { type: 'button', class: 'bots-grow rd-press rd-press-row', 'data-run-id': run.id, 'aria-label': `${when}, ${word}. Open the run`, onclick: () => { close({ restoreFocus: false }); go('botsShell', { agentId: agent.id, sessionId: run.threadId }); } },
          [dot, line, h('span', { class: 'bots-grow-chev', 'aria-hidden': 'true' }, [icon('chevron-right', { size: 14 })])]);
        return row;
      }) : [h('div', { class: 'bots-grow' }, [h('span', { class: 'bots-grow-main' }, [h('span', { class: 'bots-grow-hint', text: 'It has not run yet.' })])])];
      const runNow = h('button', { type: 'button', class: 'bots-btn primary bots-run-now rd-press', 'data-action': 'run' }, [h('span', { class: 'bots-run-fill', 'aria-hidden': 'true' }), h('span', { class: 'bots-run-text', text: 'Run now' })]);
      runNow.addEventListener('click', async () => {
        if (runNow.disabled) return;
        runNow.disabled = true; runNow.classList.add('is-starting'); runNow.querySelector('.bots-run-text').textContent = 'Starting…';
        try {
          await api(`/api/bot-routines/${encodeURIComponent(routine.id)}/run`, { method: 'POST', body: JSON.stringify({ request_id: crypto.randomUUID() }), toast: false });
          runNow.classList.add('is-started');
          await new Promise(resolve => setTimeout(resolve, reducedMotion() ? 0 : 900));
          close(); toast(`${routine.name} started`, 'success');
        } catch (error) {
          runNow.disabled = false; runNow.classList.remove('is-starting'); runNow.querySelector('.bots-run-text').textContent = 'Run now';
          toast(refusalOf(error).message, 'error');
        }
        await load();
      });
      const dry = h('div', { class: 'bv-dry-host' });
      import('./botsRoutineDryRun.js').then(m => m.dryRunCard(routine)).then(node => { if (node) dry.append(node); }).catch(() => {});
      // For a bot that picks its model: one model of its list for this routine, or "Pia picks" (null).
      const modelRow = routine.models ? routineModelRow({ models: routine.models, model: routine.model, botName: agent.name, onPick: async key => {
        try {
          const saved = await api(`/api/bot-routines/${encodeURIComponent(routine.id)}`, { method: 'PATCH', body: JSON.stringify({ model: key, expected_revision: String(routine.revision) }), toast: false });
          const next = normalizeRoutine(saved?.routine || saved);
          routine = { ...routine, model: key, revision: next?.id ? next.revision : routine.revision };
        } catch (error) { toast(refusalOf(error).status === 409 ? 'That changed somewhere else. Close it and try again.' : refusalOf(error).message, 'error'); return false; }
        load();
        return true;
      } }) : null;
      const holdHost = h('div', { class: 'bmc-hold-slot' });
      if (routine.modelHold) mountHold(holdHost, { onChanged: () => load() }).update(routine.modelHold);
      const pending = routine.checkTrouble ? h('p', { class: 'bots-sheet-note', role: 'status', text: `A check had trouble: ${routine.checkTrouble}` }) : null;
      sheet.append(...[
        h('div', { class: 'bots-sheet-head' }, [h('div', {}, [Caps('Routine'), h('h2', { class: 'bots-sheet-title', text: routine.name })]),
          h('button', { type: 'button', class: 'bots-glass-btn rd-press rd-press-round', 'aria-label': 'Close', onclick: () => close() }, [icon('x', { size: 16 })])]),
        pending, routine.modelHold ? holdHost : null,
        Group([
          Row({ iconName: 'clock', title: 'When', hint: schedule(routine) }),
          Row({ iconName: 'file-text', title: 'What it does', hint: firstLine(routine.prompt, 160) || routine.sentence || 'No instructions yet.' }),
          Row({ iconName: 'shield', title: 'Asks first for', hint: accessText(routine, agent) }),
          modelRow,
        ].filter(Boolean)),
        dry,
        Caps('Last runs'),
        Group(runRows),
        h('div', { class: 'bots-sheet-actions' }, [
          runNow,
          h('div', { class: 'bots-sheet-links' }, [
            h('button', { type: 'button', class: 'bots-btn rd-press', text: 'Edit', onclick: () => { close({ restoreFocus: false }); openEditor(routine, opener); } }),
            h('button', { type: 'button', class: 'bots-btn rd-press', text: 'Full history', onclick: () => { close({ restoreFocus: false }); go('botsAutomations', { botId: agent.id, select: `routine:${routine.id}` }); } }),
          ])])
      ].filter(Boolean));
    } });
  }

  // -- the month -----------------------------------------------------------------------------------------
  const monthNode = h('div', { class: 'bots-cal-card', 'aria-label': 'This month' });
  function drawMonth() {
    if (disposed) return;
    const month = shownMonth();
    const zone = month?.zone || localZone();
    const label = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: zone }).format(new Date(monthMs));
    const today = dateKey(Date.now(), zone);
    const cells = [];
    for (const name of ['M', 'T', 'W', 'T', 'F', 'S', 'S']) cells.push(h('span', { class: 'bots-cal-dow', 'aria-hidden': 'true', text: name }));
    for (const week of monthGrid(monthMs, zone)) {
      for (const cell of week) {
        const key = dateKey(cell.ms + 3600000 * 12, zone);
        const count = cell.inMonth ? month?.days?.get(key) || 0 : 0;
        cells.push(h('div', { class: `bots-cal-day${cell.inMonth ? '' : ' is-out'}${key === today ? ' is-today' : ''}`, role: 'gridcell',
          'aria-label': cell.inMonth ? `${key}: ${count ? `${count} routine run${count === 1 ? '' : 's'}` : 'nothing scheduled'}` : undefined, 'aria-hidden': cell.inMonth ? undefined : 'true' },
        [h('span', { text: String(cell.day) }), count ? h('b', { title: `${count}` }) : null]));
      }
    }
    monthNode.replaceChildren(
      h('div', { class: 'bots-cal-head' }, [h('b', { text: label }), h('span', { class: 'bots-cal-count', text: loaded ? `${routines.length} ${routines.length === 1 ? 'routine' : 'routines'}` : '' })]),
      h('div', { class: 'bots-cal-grid', role: 'grid', 'aria-label': `Routine runs in ${label}` }, cells));
  }

  // 2.4.0 as drawn (bots_redesign, Designs/Bots "Fourth set"): List / Calendar and a gold New routine on top; one tile per
  // routine (name, schedule, next run with a dot for the last result, its switch; a paused one dimmed, "Paused"); the
  // calendar is the month, Sunday to Saturday, a dot per run, today outlined in gold, the picked day's runs under it.
  const drawn = () => document.documentElement?.classList?.contains('bots-v24');
  let view24 = 'list', picked = '';
  function tile24(routine) {
    const dot = lastRunDot(routine);
    const open = h('button', { type: 'button', class: 'bv-rt-open rd-press', 'aria-label': `${routine.name}. ${describeSchedule(routine.schedule)}. Details` }, [
      h('span', { class: 'bv-row-icon', 'aria-hidden': 'true' }, [icon('clock', { size: 16 })]),
      h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: routine.name }), h('span', { class: 'bv-row-detail', text: describeSchedule(routine.schedule) })]),
      h('span', { class: 'bv-rt-next' }, [routine.enabled && dot ? h('span', { class: `bv-dot ${dot}`, 'aria-hidden': 'true' }) : null, h('span', { text: nextRunWord(routine) })])]);
    open.addEventListener('click', () => openSheet(routine, open));
    const toggle = h('button', { type: 'button', role: 'switch', class: 'bv-switch rd-press', 'aria-checked': String(routine.enabled), 'aria-label': `${routine.name} on`, 'data-toggle': '' }, [h('i')]);
    toggle.addEventListener('click', () => { const next = toggle.getAttribute('aria-checked') !== 'true'; toggle.setAttribute('aria-checked', String(next)); setEnabled(routine, next, toggle); });
    return h('div', { class: `bv-rt${routine.enabled ? '' : ' is-paused'}`, 'data-routine-id': routine.id }, [open, toggle]);
  }
  function calendar24() {
    const month = shownMonth();
    const zone = month?.zone || localZone();
    const label = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: zone }).format(new Date(monthMs));
    const today = dateKey(Date.now(), zone);
    const shift = dir => { const p = zonedParts(monthMs, zone); monthMs = zonedWallToMs(p.month + dir > 12 ? p.year + 1 : p.month + dir < 1 ? p.year - 1 : p.year, ((p.month - 1 + dir + 12) % 12) + 1, 15, 12, 0, zone); signature = ''; monthFailed = false; loadMonth(); };
    const cells = WEEKDAY_LETTERS.map(d => h('span', { class: 'bv-cal-dow', 'aria-hidden': 'true', text: d }));
    for (const week of monthGrid(monthMs, zone, { sundayFirst: true })) for (const cell of week) {
      const key = dateKey(cell.ms + 3600000 * 12, zone);
      const runs = cell.inMonth ? month?.events?.filter(e => dateKey(e.at, zone) === key) || [] : [];
      cells.push(h('button', { type: 'button', class: `bv-cal-day${cell.inMonth ? '' : ' is-out'}${key === today ? ' is-today' : ''}${key === picked ? ' is-picked' : ''}`, 'data-day': key, disabled: cell.inMonth ? undefined : true,
        'aria-label': `${key}: ${runs.length ? `${runs.length} run${runs.length === 1 ? '' : 's'}` : 'nothing'}`, onclick: () => { picked = key; signature = ''; draw(); } },
      [h('span', { text: String(cell.day) }), h('span', { class: 'bv-cal-dots', 'aria-hidden': 'true' }, runs.slice(0, 3).map(() => h('i')))]));
    }
    const dayRuns = (month?.events || []).filter(e => dateKey(e.at, zone) === (picked || today)).sort((a, b) => a.at - b.at);
    return h('div', { class: 'bv-cal' }, [
      h('div', { class: 'bv-cal-head' }, [h('button', { type: 'button', class: 'bv-icon rd-press', 'aria-label': 'Previous month', onclick: () => shift(-1) }, [icon('chevron-left', { size: 16 })]),
        h('strong', { text: label }), h('button', { type: 'button', class: 'bv-icon rd-press', 'aria-label': 'Next month', onclick: () => shift(1) }, [icon('chevron-right', { size: 16 })])]),
      h('div', { class: 'bv-cal-grid', role: 'grid', 'aria-label': `Routine runs in ${label}` }, cells),
      h('div', { class: 'bv-cal-list' }, dayRuns.length ? dayRuns.map(e => h('div', { class: 'bv-cal-run' }, [h('span', { class: 'bv-faint', text: new Date(e.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) }),
        h('span', { text: e.title || e.name || routines.find(r => r.id === (e.routineId || e.routine_id))?.name || 'Routine' })])) : [month ? h('p', { class: 'bv-quiet', text: 'Nothing that day' })
        : monthFailed ? h('p', { class: 'bv-quiet', role: 'alert', text: 'This month could not load. Try again in a moment.' }) : h('p', { class: 'bv-quiet', role: 'status', text: 'Loading…' })])]);
  }
  function draw24() {
    const next = JSON.stringify(['v24', view24, picked, monthMs, month?.events?.length, routines.map(r => [r.id, r.name, r.enabled, r.revision, r.nextRunAt, r.runs.slice(0, 1).map(x => x.status)]), loaded, failed]);
    if (next === signature) return;
    signature = next;
    const add = h('button', { type: 'button', class: 'bv-btn is-gold rd-press', 'data-action': 'new-routine' }, [icon('plus', { size: 14 }), 'New routine']);
    add.addEventListener('click', () => openEditor(null, add));
    if (loaded && !failed && !routines.length) {
      root.replaceChildren(h('div', { class: 'bv-ib' }, [h('section', { class: 'bv-ib-clear' }, [h('span', { class: 'bv-ib-clear-mark', 'aria-hidden': 'true' }, [icon('clock', { size: 20 })]),
        h('h3', { text: 'No routines' }), h('p', { class: 'bv-faint', text: `A routine has ${ctx.agent().name} do something on a schedule.` }), add])]));
      return;
    }
    const seg = h('div', { class: 'bv-seg', role: 'tablist', 'aria-label': 'Routines view' }, [['list', 'List'], ['calendar', 'Calendar']].map(([v, label]) =>
      h('button', { type: 'button', role: 'tab', class: 'rd-press', 'data-view': v, 'aria-selected': String(view24 === v), text: label, onclick: () => { view24 = v; signature = ''; draw(); } })));
    const body = failed ? [h('p', { class: 'bv-quiet', role: 'alert', text: 'Routines could not load. Try again in a moment.' })]
      : !loaded ? [h('p', { class: 'bv-quiet', role: 'status', text: 'Loading…' })]
      : view24 === 'calendar' ? [calendar24()] : routines.map(tile24);
    root.replaceChildren(h('div', { class: 'bv-ib bv-rts' }, [h('div', { class: 'bv-rt-top' }, [seg, add]), ...body]));
  }

  function draw() {
    if (disposed) return;
    if (drawn()) { draw24(); return; }
    const next = JSON.stringify([routines.map(r => [r.id, r.name, r.enabled, r.revision, r.nextRunAt, r.runs.slice(0, TICKS).map(x => [x.id, x.status]), r.checkTrouble, r.prompt]), loaded, failed, ctx.agent().name]);
    if (next === signature) return;
    signature = next;
    const focused = root.contains(document.activeElement) ? document.activeElement.closest('.bots-rcard')?.dataset.routineId : '';
    const onToggle = !!document.activeElement?.closest?.('.bots-tog');
    const add = h('button', { type: 'button', class: 'bots-btn bots-rnew rd-press', 'data-action': 'new-routine' }, [icon('plus', { size: 15 }), 'New routine']);
    add.addEventListener('click', () => openEditor(null, add));
    const all = h('button', { type: 'button', class: 'bots-btn rd-press', text: 'See all automations', onclick: () => go('botsAutomations', { botId: agentId() }) });
    let list;
    if (failed) list = [h('p', { class: 'bots-routines-note', role: 'alert', text: 'Routines could not load. Try again in a moment.' })];
    else if (!loaded) list = [h('p', { class: 'bots-routines-note', role: 'status', text: 'Loading…' })];
    else if (!routines.length) list = [h('p', { class: 'bots-routines-note', text: 'No routines yet. Add one and this bot works on its own, on a schedule.' })];
    else list = routines.map(card);
    root.replaceChildren(
      h('div', { class: 'bots-routines-list', id: 'routineList' }, [...list, h('div', { class: 'bots-routines-foot' }, [add, routines.length ? all : null])]),
      monthNode);
    drawMonth();
    if (focused) root.querySelector(`.bots-rcard[data-routine-id="${CSS.escape(focused)}"] ${onToggle ? '.bots-tog' : '.bots-rcard-open'}`)?.focus({ preventScroll: true });
  }

  const onChanged = () => load();
  document.addEventListener('kairos:bots-automation-changed', onChanged);
  timer = setInterval(() => { if (!document.hidden && !document.querySelector('.bots-auto-dialog, .bots-side-sheet')) load(); }, POLL_MS);
  draw(); load();
  return {
    dispose() { disposed = true; ++version; clearInterval(timer); document.removeEventListener('kairos:bots-automation-changed', onChanged); document.querySelector('.bots-side-sheet')?.dispatchEvent(new CustomEvent('bots-sheet-close', { detail: { restoreFocus: false } })); root.remove(); },
    refresh: load,
    // The chat page's Routines card shows this month as its Calendar (botsShell.js drawView; David, 2026-12-18).
    showView(view) { view24 = view === 'calendar' ? 'calendar' : 'list'; signature = ''; draw(); },
  };
}
