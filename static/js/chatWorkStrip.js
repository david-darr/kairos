// The work strip (chat workspace A2, 2026-12-04; David: the model's narration and tool calls were "word vomit"). One
// collapsed row per reply instead of a stream of tool lines: "Worked 48s · 9 steps" (or the step running now, with a
// spinner) plus a chip for each kind of work (Terminal ×3, Edited 3 files, a connector's own logo chip). Open it for the
// steps; open a step for what it was given and what it returned. The model's own notes between tools ("Let me check…")
// are folded inside it, and the reply below shows only the answer. Under the answer, a small card for each file the reply
// wrote opens it in the workspace (or Chat files while the workspace is not there).
//
// Live (liveWorkStrip) it is fed the feed's tool steps and the reply text; saved (savedWorkStrip) it is drawn from the
// reply's `work` (core/work_steps.py: names, kinds, targets and outcomes, never what a tool returned) and reads a step's
// detail from its run only when that step is opened. Every string goes in through textContent. The rules are
// chatWorkModel.js; connector calls keep their product chip (connectorMarks.js), built-in kinds their own mark.
import { api, el } from './api.js';
import { stepRow } from './runTimeline.js';
import { connectorMark, builtinMark } from './connectorMarks.js';
import * as model from './chatWorkModel.js';

const SPIN = 'work-spinner';
const markFor = step => (step.kind === 'connector' && step.chip ? connectorMark({ mark: step.chip.mark, color: step.chip.color, name: step.chip.name }, 16) : builtinMark(step.kind, 16));

function chipNode(chip) {
  const mark = chip.chip ? connectorMark({ mark: chip.chip.mark, color: chip.chip.color, name: chip.chip.name }, 16) : builtinMark(chip.kind, 16);
  return el('span', { class: `work-chip${chip.failed ? ' is-error' : ''}${chip.running ? ' is-running' : ''}`, title: chip.label }, [mark, el('span', { class: 'work-chip-text', text: chip.label })]);
}

function stepDetail(step, detailFor) {
  const box = el('div', { class: 'work-step-detail' });
  let loaded = false;
  return { box, load() { if (loaded) return; loaded = true; detailFor(step, box); } };
}

function stepNode(step, detailFor, key) {
  const label = model.stepVerb(step, { running: step.running });
  const target = step.kind === 'connector' ? '' : step.target;
  const summary = el('summary', {}, [
    step.running ? el('span', { class: SPIN, 'aria-hidden': 'true' }) : markFor(step),
    el('span', { class: 'work-step-verb', text: label }),
    target ? el('code', { class: 'work-step-target', text: target, title: target }) : null,
    step.ok === false ? el('span', { class: 'work-step-failed', text: 'failed' }) : null,
    step.seconds != null ? el('span', { class: 'work-step-dur', text: `${step.seconds}s` }) : null].filter(Boolean));
  const node = el('details', { class: `work-step${step.ok === false ? ' is-error' : ''}`, 'data-key': key });
  const detail = stepDetail(step, detailFor);
  node.append(summary, detail.box);
  node.addEventListener('toggle', () => { if (node.open) detail.load(); });
  return node;
}

function rowNode(row, index, detailFor) {
  if (!row.group) return stepNode(row.steps[0], detailFor, `s${row.steps[0].id}`);
  const node = el('details', { class: 'work-group', 'data-key': `g${row.steps[0].id}` });
  node.append(el('summary', {}, [builtinMark(row.kind, 16), el('span', { class: 'work-step-verb', text: model.groupLabel(row) }),
    el('span', { class: 'work-step-dur', text: `${row.steps.length}` })]),
  el('div', { class: 'work-group-steps' }, row.steps.map(step => stepNode(step, detailFor, `s${step.id}`))));
  return node;
}

/** The file cards under a reply: `onOpen(path)` opens one. */
export function fileCardsNode(steps, onOpen) {
  const cards = model.fileCards(steps);
  if (!cards.length) return null;
  return el('div', { class: 'work-files', role: 'group', 'aria-label': 'Files this reply wrote' }, cards.map(card =>
    el('button', { type: 'button', class: 'work-file', title: card.path, 'aria-label': `Open ${card.path}`, onclick: () => onOpen?.(card.path) },
      [builtinMark('edit', 16), el('span', { class: 'work-file-name', text: card.name })])));
}

function frame() {
  const lead = el('span', { class: 'work-lead', 'aria-hidden': 'true' });
  const text = el('span', { class: 'work-sum' });
  const target = el('code', { class: 'work-sum-target' });
  const tail = el('span', { class: 'work-sum-tail' });
  const chips = el('span', { class: 'work-chips' });
  const chev = el('span', { class: 'work-chev', 'aria-hidden': 'true', text: '⌄' });
  const summary = el('summary', {}, [lead, el('span', { class: 'work-head' }, [text, target, tail]), chips, chev]);
  const body = el('div', { class: 'work-body' });
  const node = el('details', { class: 'work-strip', hidden: true }, [summary, body]);
  return { node, body, lead, text, target, tail, chips };
}

function paintHeader(parts, steps, header, state) {
  parts.node.dataset.state = state;
  parts.lead.className = `work-lead ${header.lead === 'running' ? SPIN : header.lead === 'failed' ? 'is-failed' : 'is-done'}`;
  parts.lead.textContent = header.lead === 'failed' ? '!' : header.lead === 'done' ? '✓' : '';
  parts.text.textContent = header.text; parts.target.textContent = header.target; parts.target.hidden = !header.target;
  parts.tail.textContent = header.tail;
  const chips = model.chipsOf(steps);
  parts.chips.replaceChildren(...chips.shown.map(chipNode), ...(chips.more ? [el('span', { class: 'work-chip work-chip-more', text: `+${chips.more}` })] : []));
  parts.node.classList.toggle('is-failed', header.lead === 'failed');
}

function drawBody(parts, steps, notes, detailFor, interim = []) {
  const opened = new Set([...parts.body.querySelectorAll('details[open]')].map(n => n.dataset.key));
  const rows = model.groupSteps(steps).map((row, index) => rowNode(row, index, detailFor));
  // What the model said between tools and the server marked as narration (an `interim` packet): one quiet line each.
  const said = interim.map(line => el('div', { class: 'work-interim', text: line, title: line }));
  parts.body.replaceChildren(...said, ...(notes ? [el('div', { class: 'work-notes', text: notes })] : []), ...rows);
  for (const node of parts.body.querySelectorAll('details[data-key]')) if (opened.has(node.dataset.key)) node.open = true;
}

/** A live reply's strip. `update(entry)` on every repaint returns { answer } (the text the reply body should show). */
export function liveWorkStrip({ onOpenFile } = {}) {
  const parts = frame();
  const files = el('div', { class: 'work-files-host' });
  let signature = '', frozen = null, timer = null, current = [], last = null;
  const detailFor = (step, box) => {
    const packets = last?.toolSteps || [];
    const started = packets.find(s => s.id === step.id && s.phase === 'started');
    const finished = packets.find(s => s.id === step.id && s.phase === 'finished');
    if (started) box.append(stepRow({ kind: 'tool_started', name: started.name, at: started.at, detail: started.summary || '' }));
    if (finished) box.append(stepRow({ kind: 'tool_finished', name: finished.name, at: finished.at, ok: finished.ok, detail: finished.output || '', seconds: finished.seconds }));
    if (!box.childElementCount) box.append(el('div', { class: 'meta', text: 'Still starting.' }));
  };
  const tick = () => { if (last) header(last); };
  function header(entry) {
    const running = entry.status === 'processing';
    const elapsed = frozen ?? Math.max(0, Date.now() / 1000 - (entry.startedAt || Date.now() / 1000));
    paintHeader(parts, current, model.headerText(current, { running, elapsed }), running ? 'running' : entry.status === 'done' ? 'done' : entry.status);
  }
  function update(entry) {
    last = entry;
    current = model.stepsFromLive(entry.toolSteps || []);
    parts.node.hidden = !current.length;
    const running = entry.status === 'processing';
    if (!running && frozen == null && entry.startedAt) frozen = Math.max(0, Date.now() / 1000 - entry.startedAt);
    if (running && !timer) timer = setInterval(() => { if (!parts.node.isConnected) { clearInterval(timer); timer = null; } else tick(); }, 1000);
    if (!running && timer) { clearInterval(timer); timer = null; }
    const split = model.splitLive(entry.text, current, { finished: !running });
    const interim = entry.interim || [];
    const next = `${current.length}|${current.map(s => `${s.running ? 1 : 0}${s.ok}`).join('')}|${split.notes.length}|${running ? 1 : 0}|${interim.length}`;
    if (next !== signature) { signature = next; drawBody(parts, current, split.notes, detailFor, interim); }
    if (current.length) header(entry);
    // The reply is over: a file card for each file it wrote.
    if (!running && current.length && !files.childElementCount) { const cards = fileCardsNode(current, onOpenFile); if (cards) files.append(cards); }
    return { answer: current.length ? split.answer : entry.text, has: current.length > 0 };
  }
  return { node: parts.node, files, update, dispose() { clearInterval(timer); timer = null; } };
}

/**
 * A saved reply's strip and file cards, or null for a reply that kept no steps. `notes` is the reply's text before its
 * answer, `runId` finds a step's detail when that step is opened.
 */
export function savedWorkStrip(work, { runId, notes = '', onOpenFile } = {}) {
  if (!work?.steps?.length) return null;
  const parts = frame();
  const steps = model.stepsFromWork(work);
  let run = null, drawn = false;
  const readRun = () => (run ||= api(`/api/runs/${encodeURIComponent(runId)}`).then(r => r.steps || []).catch(() => null));
  const detailFor = async (step, box) => {
    if (!runId) { box.append(el('div', { class: 'meta', text: 'No details were kept for this reply.' })); return; }
    box.append(el('div', { class: 'meta', text: 'Loading details…' }));
    const all = await readRun();
    box.replaceChildren();
    if (!all) { box.append(el('div', { class: 'meta is-error', text: "Couldn't load this reply's steps." })); return; }
    const at = all.findIndex(s => s.kind === 'tool_started' && s.at === step.at && s.name === step.name);
    if (at >= 0) {
      box.append(stepRow(all[at]));
      const done = all.slice(at + 1).find(s => s.kind === 'tool_finished' && s.name === step.name);
      if (done) box.append(stepRow(done));
    }
    if (!box.childElementCount) box.append(el('div', { class: 'meta', text: 'The details of this step were not kept.' }));
  };
  parts.node.hidden = false;
  paintHeader(parts, steps, model.headerText(steps, { running: false, seconds: work.seconds }), work.steps.some(s => s.ok === false) ? 'failed' : 'done');
  // The steps are drawn the first time the strip is opened, so a long chat opens without building every list.
  parts.node.addEventListener('toggle', () => {
    if (!parts.node.open || drawn) return;
    drawn = true;
    drawBody(parts, steps, notes, detailFor);
  });
  return { node: parts.node, steps, files: fileCardsNode(steps, onOpenFile) };
}
