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
import { h } from './botsUi.js';
import { icon } from './botsIcons.js';
import { Group, Caps, Row, openSideSheet, reducedMotion } from './botsPageParts.js';
import { normalizeRoutine, normalizeRun, describeSchedule, whenMid, firstLine, refusalOf, RUN_WORDS, localZone, dateKey, zonedParts, zonedWallToMs } from './botsAutomationModel.js';
import { sortRoutines } from './botsSectionRoutines.js';
import { buildEvents, monthGrid } from './botsAutomationCalendar.js';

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
  let disposed = false, routines = [], loaded = false, failed = false, version = 0, signature = '', month = null, monthMs = Date.now();
  const seen = new Set();
  let timer = 0;
  const agentId = () => ctx.agent().id;

  async function load() {
    const at = ++version;
    try {
      const data = await api(`/api/bot-routines?bot_id=${encodeURIComponent(agentId())}`, { toast: false });
      if (disposed || at !== version) return;
      routines = sortRoutines((Array.isArray(data) ? data : data?.routines || []).map(normalizeRoutine).filter(Boolean));
      failed = false;
    } catch {
      if (disposed || at !== version) return;
      failed = !loaded;
    }
    loaded = true;
    draw();
    loadMonth();
  }

  async function loadMonth() {
    const zone = localZone(), p = zonedParts(monthMs, zone);
    const from = zonedWallToMs(p.year, p.month, 1, 0, 0, zone), to = zonedWallToMs(p.month === 12 ? p.year + 1 : p.year, p.month === 12 ? 1 : p.month + 1, 1, 0, 0, zone);
    try {
      const data = await api(`/api/bot-routines?start=${from / 1000}&end=${to / 1000}&bot_id=${encodeURIComponent(agentId())}`, { toast: false });
      if (disposed) return;
      const list = (Array.isArray(data) ? data : data?.routines || []).map(normalizeRoutine).filter(Boolean);
      // Runs come from each routine and from the response's own list, as the Automations page reads them.
      const runs = [...(data?.runs || []).map(normalizeRun).filter(Boolean), ...list.flatMap(r => r.runs.map(run => ({ ...run, routineId: run.routineId || r.id })))];
      const occurrences = Array.isArray(data?.occurrences) ? data.occurrences : (data?.routines || []).flatMap(r => (r.occurrences || []).map(o => ({ ...(typeof o === 'string' ? { at: o } : o), routine_id: r.id })));
      const events = buildEvents(list, { from, to, occurrences, runs, now: Date.now() });
      const days = new Map();
      for (const event of events) days.set(dateKey(event.at, zone), (days.get(dateKey(event.at, zone)) || 0) + 1);
      month = { days, zone };
    } catch { if (disposed) return; month = null; }
    drawMonth();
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
        const line = h('span', { class: 'bots-grow-main' }, [h('span', { class: 'bots-grow-title', text: `${when} · ${word}` }), detail ? h('span', { class: 'bots-grow-hint', text: detail }) : null]);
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
      const pending = routine.checkTrouble ? h('p', { class: 'bots-sheet-note', role: 'status', text: `A check had trouble: ${routine.checkTrouble}` }) : null;
      sheet.append(...[
        h('div', { class: 'bots-sheet-head' }, [h('div', {}, [Caps('Routine'), h('h2', { class: 'bots-sheet-title', text: routine.name })]),
          h('button', { type: 'button', class: 'bots-glass-btn rd-press rd-press-round', 'aria-label': 'Close', onclick: () => close() }, [icon('x', { size: 16 })])]),
        pending,
        Group([
          Row({ iconName: 'clock', title: 'When', hint: schedule(routine) }),
          Row({ iconName: 'file-text', title: 'What it does', hint: firstLine(routine.prompt, 160) || routine.sentence || 'No instructions yet.' }),
          Row({ iconName: 'shield', title: 'Asks first for', hint: accessText(routine, agent) }),
        ]),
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
      h('div', { class: 'bots-cal-head' }, [h('b', { text: label }), h('span', { class: 'bots-cal-count', text: `${routines.length} ${routines.length === 1 ? 'routine' : 'routines'}` })]),
      h('div', { class: 'bots-cal-grid', role: 'grid', 'aria-label': `Routine runs in ${label}` }, cells));
  }

  function draw() {
    if (disposed) return;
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
  };
}
