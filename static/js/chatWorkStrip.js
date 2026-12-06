// The work strip (chat workspace A2, 2026-12-04; redrawn the same day after David: "I don't like the design of the
// 'Read 3 files' and 'Edited 1 file' along with the whole 'Worked' card and visual icons"). One quiet line of plain
// words per reply, no card, no pills, no icons: "Read 3 files, edited App.jsx  ›", or while it runs the same line with
// the step running now and a small live dot. Open it for a plain indented list of the steps (verb, target, time); a file
// an edit wrote is a link that opens the workspace at it. The model's own notes between tools ("Let me check…") are quiet
// lines in that list, and the reply below shows only the answer. Under the answer, a small card for each file the reply
// wrote opens it in the workspace.
//
// Live (liveWorkStrip) it is fed the feed's tool steps and the reply text; saved (savedWorkStrip) it is drawn from the
// reply's `work` (core/work_steps.py: names, kinds, targets and outcomes, never what a tool returned) and reads a step's
// detail from its run only when that step is opened. Every string goes in through textContent. The rules are
// chatWorkModel.js.
import { api, el } from './api.js';
import { stepRow } from './runTimeline.js';
import { builtinMark } from './connectorMarks.js';
import * as model from './chatWorkModel.js';

function stepDetail(step, detailFor) {
  const box = el('div', { class: 'work-step-detail' });
  let loaded = false;
  return { box, load() { if (loaded) return; loaded = true; detailFor(step, box); } };
}

// One step: its verb, its target (a file an edit wrote is a link to the workspace), whether it failed, its time.
function stepNode(step, detailFor, key, onOpenFile) {
  const label = model.stepVerb(step, { running: step.running });
  const target = step.kind === 'connector' ? '' : step.target;
  const files = onOpenFile ? model.stepFiles(step) : [];
  const targetNode = !target ? null : files.length
    ? el('span', { class: 'work-step-target' }, files.map((file, index) => el('button', { type: 'button', class: 'work-step-file', text: file, title: `Open ${file} in the workspace`,
      onclick: event => { event.preventDefault(); event.stopPropagation(); onOpenFile(file); } })).flatMap((node, index) => (index ? [document.createTextNode(', '), node] : [node])))
    : el('code', { class: 'work-step-target', text: target, title: target });
  const summary = el('summary', {}, [
    el('span', { class: 'work-step-verb', text: label }), targetNode,
    step.running ? el('span', { class: 'work-live', 'aria-label': 'running' }) : null,
    step.ok === false ? el('span', { class: 'work-step-failed', text: 'failed' }) : null,
    step.seconds != null ? el('span', { class: 'work-step-dur', text: `${step.seconds}s` }) : null].filter(Boolean));
  const node = el('details', { class: `work-step${step.ok === false ? ' is-error' : ''}`, 'data-key': key });
  const detail = stepDetail(step, detailFor);
  node.append(summary, detail.box);
  node.addEventListener('toggle', () => { if (node.open) detail.load(); });
  return node;
}

/** The file cards under a reply: `onOpen(path)` opens one. On a phone (chat P1, 2026-12-05) one card stands for them all,
 * "3 files changed · View", and opens the workspace at its Changes view (`onOpen(path, 'changes')`): it never opens by itself. */
export function fileCardsNode(steps, onOpen) {
  const cards = model.fileCards(steps);
  if (!cards.length) return null;
  const count = `${cards.length} ${cards.length === 1 ? 'file' : 'files'} changed`;
  const summary = el('button', { type: 'button', class: 'work-files-summary', 'aria-label': `${count}. View them in the workspace`, onclick: () => onOpen?.(cards[0].path, 'changes') },
    [builtinMark('edit', 16), el('span', { class: 'work-file-name', text: count }), el('span', { class: 'work-files-view', text: '· View' })]);
  return el('div', { class: 'work-files', role: 'group', 'aria-label': 'Files this reply wrote' }, [summary, ...cards.map(card =>
    el('button', { type: 'button', class: 'work-file', title: card.path, 'aria-label': `Open ${card.path}`, onclick: () => onOpen?.(card.path) },
      [builtinMark('edit', 16), el('span', { class: 'work-file-name', text: card.name })]))]);
}

function frame() {
  const text = el('span', { class: 'work-sum' });
  const live = el('span', { class: 'work-live', 'aria-hidden': 'true', hidden: true });
  const tail = el('span', { class: 'work-sum-tail' });
  const chev = el('span', { class: 'work-chev', 'aria-hidden': 'true', text: '›' });
  const summary = el('summary', {}, [text, live, tail, chev]);
  const body = el('div', { class: 'work-body' });
  const node = el('details', { class: 'work-strip', hidden: true }, [summary, body]);
  return { node, body, text, live, tail };
}

function paintHeader(parts, line) {
  parts.node.dataset.state = line.state;
  parts.text.textContent = line.text;
  parts.text.title = line.text;
  parts.live.hidden = line.state !== 'running';
  parts.tail.textContent = [line.tail, line.failed ? `${line.failed} failed` : ''].filter(Boolean).join(' · ');
  parts.node.classList.toggle('is-failed', line.state === 'failed');
}

function drawBody(parts, steps, notes, detailFor, interim = [], onOpenFile = null) {
  const opened = new Set([...parts.body.querySelectorAll('details[open]')].map(n => n.dataset.key));
  const rows = steps.map(step => stepNode(step, detailFor, `s${step.id}`, onOpenFile));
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
    paintHeader(parts, model.summaryLine(current, { running, elapsed }));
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
    if (next !== signature) { signature = next; drawBody(parts, current, split.notes, detailFor, interim, onOpenFile); }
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
  paintHeader(parts, model.summaryLine(steps, { running: false }));
  // The steps are drawn the first time the strip is opened, so a long chat opens without building every list.
  parts.node.addEventListener('toggle', () => {
    if (!parts.node.open || drawn) return;
    drawn = true;
    drawBody(parts, steps, notes, detailFor, [], onOpenFile);
  });
  return { node: parts.node, steps, files: fileCardsNode(steps, onOpenFile) };
}
