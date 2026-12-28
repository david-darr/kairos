// The work strip (chat workspace A2, 2026-12-04; header and steps 2026-12-07, after David's reference of a phone chat
// showing its work). While a reply runs it is one live header, "Working · Editing App.jsx", with a spinner, a small icon
// for each kind of step so far and a chevron, over a short list of the steps: a muted icon and a plain past-tense label
// each ("Read 3 files", "Ran npm test", "Used a skill"), repeats in a row folded into one line. When the reply ends it
// closes to one quiet line of plain words, no card, no pills, no icons ("Read 3 files, edited App.jsx  ›"), which opens
// to the same list. A step opens to what it did; a file an edit wrote is a link that opens the workspace at it. The
// model's own notes between tools ("Let me check…") are quiet lines in that list, and the reply below shows only the
// answer. Under the answer, a small card for each file the reply wrote opens it in the workspace.
//
// Live (liveWorkStrip) it is fed the feed's tool steps and the reply text; saved (savedWorkStrip) it is drawn from the
// reply's `work` (core/work_steps.py: names, kinds, targets and outcomes, never what a tool returned) and reads a step's
// detail from its run only when that step is opened. Every string goes in through textContent. The rules are
// chatWorkModel.js.
import { api, el } from './api.js';
import { stepRow } from './runTimeline.js';
import { builtinMark, connectorMark } from './connectorMarks.js';
import * as model from './chatWorkModel.js';

// Drawn here, nothing fetched: the header's spinner (eight dots, the last the strongest) and the chevrons.
const SPINNER = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">${Array.from({ length: 8 }, (_, i) =>
  `<circle cx="8" cy="2.4" r="1.25" fill="currentColor" opacity="${(0.2 + 0.8 * i / 7).toFixed(2)}" transform="rotate(${i * 45} 8 8)"/>`).join('')}</svg>`;
const CHEVRON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';
const glyph = (cls, svg) => { const node = el('span', { class: cls, 'aria-hidden': 'true' }); node.innerHTML = svg; return node; };
// One kind of step's icon: a connector's own mark, else the built-in glyph for the kind (an edit is a pen here; the
// page glyph is the file cards').
const kindIcon = (kind, chip) => el('span', { class: 'work-ico', 'data-kind': kind }, [kind === 'connector' && chip ? connectorMark(chip, 16) : builtinMark(kind === 'edit' ? 'pen' : kind, 16)]);
// A <details> whose summary says whether it is open, for a screen reader that does not read the element's own state.
function disclosure(node, summary) {
  const sync = () => summary.setAttribute('aria-expanded', String(node.open));
  node.addEventListener('toggle', sync); sync();
  return node;
}

function stepDetail(step, detailFor) {
  const box = el('div', { class: 'work-step-detail' });
  let loaded = false;
  return { box, load() { if (loaded) return; loaded = true; detailFor(step, box); } };
}

// One step: its icon (none inside a folded group), its verb, its target (a file an edit wrote is a link to the
// workspace), whether it failed, its time.
function stepNode(step, detailFor, key, onOpenFile, { icon = true } = {}) {
  const label = model.stepVerb(step, { running: step.running });
  const target = step.kind === 'connector' ? '' : step.target;
  const files = onOpenFile ? model.stepFiles(step) : [];
  const targetNode = !target ? null : files.length
    ? el('span', { class: 'work-step-target' }, files.map(file => el('button', { type: 'button', class: 'work-step-file', text: file, title: `Open ${file} in the workspace`,
      onclick: event => { event.preventDefault(); event.stopPropagation(); onOpenFile(file); } })).flatMap((node, index) => (index ? [document.createTextNode(', '), node] : [node])))
    : el('code', { class: 'work-step-target', text: target, title: target });
  const summary = el('summary', {}, [
    icon ? kindIcon(step.kind, step.chip) : null,
    el('span', { class: 'work-step-verb', text: label }), targetNode,
    step.running ? el('span', { class: 'work-live', 'aria-label': 'running' }) : null,
    step.ok === false ? el('span', { class: 'work-step-failed', text: 'failed' }) : null,
    step.seconds != null ? el('span', { class: 'work-step-dur', text: `${step.seconds}s` }) : null].filter(Boolean));
  const node = el('details', { class: `work-step${step.ok === false ? ' is-error' : ''}`, 'data-key': key });
  const detail = stepDetail(step, detailFor);
  node.append(summary, detail.box);
  node.addEventListener('toggle', () => { if (node.open) detail.load(); });
  return disclosure(node, summary);
}

// Repeats in a row, folded: "Read 3 files  ›", open for each of them.
function groupNode(group, detailFor, onOpenFile) {
  const summary = el('summary', {}, [
    kindIcon(group.kind, group.steps[0].chip), el('span', { class: 'work-step-verb', text: group.label }),
    group.running ? el('span', { class: 'work-live', 'aria-label': 'running' }) : null,
    group.failed ? el('span', { class: 'work-step-failed', text: `${group.failed} failed` }) : null,
    glyph('work-chev', CHEVRON)].filter(Boolean));
  const inner = el('div', { class: 'work-group-steps' }, group.steps.map(step => stepNode(step, detailFor, `s${step.id}`, onOpenFile, { icon: false })));
  return disclosure(el('details', { class: `work-group${group.failed ? ' is-error' : ''}`, 'data-key': group.key }, [summary, inner]), summary);
}

// The first lines of a long turn, folded into one: "264 earlier steps". They are drawn when it is opened.
function earlierNode(groups, rowOf, open) {
  const steps = groups.flatMap(group => group.steps), failed = steps.filter(step => step.ok === false).length;
  const summary = el('summary', {}, [kindIcon(groups[0].kind, steps[0].chip), el('span', { class: 'work-step-verb', text: `${steps.length} earlier steps` }),
    failed ? el('span', { class: 'work-step-failed', text: `${failed} failed` }) : null, glyph('work-chev', CHEVRON)].filter(Boolean));
  const inner = el('div', { class: 'work-earlier-steps' });
  const node = el('details', { class: 'work-group work-earlier', 'data-key': 'earlier' }, [summary, inner]);
  node.draw = () => { if (!inner.childElementCount) inner.append(...groups.map(rowOf)); };
  if (open) node.draw();
  node.addEventListener('toggle', () => { if (node.open) node.draw(); });
  return disclosure(node, summary);
}

/** The file cards under a reply: `onOpen(path)` opens one. On a phone (chat P1, 2026-12-05) one card stands for them all,
 * "3 files changed · View", and opens the workspace at its Changes view (`onOpen(path, 'changes')`): it never opens by itself. */
export function fileCardsNode(steps, onOpen) {
  const cards = model.fileCards(steps);
  if (!cards.length) return null;
  const count = `${cards.length} ${cards.length === 1 ? 'file' : 'files'} changed`;
  const summary = el('button', { type: 'button', class: 'work-files-summary', 'aria-label': `${count}. View them in the workspace`, onclick: () => onOpen?.(cards[0].path, 'changes') },
    [builtinMark('edit', 16), el('span', { class: 'work-file-name', text: count }), el('span', { class: 'work-files-view', text: '· View' })]);
  const many = cards.length > model.MOST_CARDS;
  return el('div', { class: `work-files${many ? ' is-many' : ''}`, role: 'group', 'aria-label': 'Files this reply wrote' }, [summary, ...(many ? [] : cards).map(card =>
    el('button', { type: 'button', class: 'work-file', title: card.path, 'aria-label': `Open ${card.path}`, onclick: () => onOpen?.(card.path) },
      [builtinMark('edit', 16), el('span', { class: 'work-file-name', text: card.name })]))]);
}

function frame() {
  const spin = glyph('work-spin', SPINNER); spin.hidden = true;
  const text = el('span', { class: 'work-sum' });
  const kinds = el('span', { class: 'work-kinds', 'aria-hidden': 'true' });
  const tail = el('span', { class: 'work-sum-tail' });
  const summary = el('summary', {}, [spin, text, kinds, tail, glyph('work-chev', CHEVRON)]);
  const body = el('div', { class: 'work-body' });
  const node = disclosure(el('details', { class: 'work-strip', hidden: true }, [summary, body]), summary);
  return { node, body, text, spin, kinds, tail, kindsKey: '' };
}

function paintHeader(parts, line, steps) {
  const running = line.state === 'running';
  parts.node.dataset.state = line.state;
  if (parts.text.textContent !== line.text) parts.text.textContent = line.text;
  parts.text.title = line.text;
  parts.spin.hidden = !running;
  // The icons of the kinds of step so far ride the live header only; over, the line is plain words.
  const kinds = running ? model.stepKinds(steps) : [];
  const key = kinds.map(k => k.kind + (k.chip?.name || '')).join('|');
  if (key !== parts.kindsKey) { parts.kindsKey = key; parts.kinds.replaceChildren(...kinds.slice(0, 6).map(k => kindIcon(k.kind, k.chip))); }
  parts.tail.textContent = [line.tail, line.failed ? `${line.failed} failed` : ''].filter(Boolean).join(' · ');
  parts.node.classList.toggle('is-failed', line.state === 'failed');
}

function drawBody(parts, steps, notes, detailFor, interim = [], onOpenFile = null) {
  const opened = new Set([...parts.body.querySelectorAll('details[open]')].map(n => n.dataset.key));
  const rowOf = group => (group.steps.length > 1 ? groupNode(group, detailFor, onOpenFile)
    : stepNode(group.steps[0], detailFor, `s${group.steps[0].id}`, onOpenFile));
  const { earlier, shown } = model.foldEarlier(model.stepGroups(steps));
  const rows = [...(earlier.length ? [earlierNode(earlier, rowOf, opened.has('earlier'))] : []), ...shown.map(rowOf)];
  // What the model said between tools and the server marked as narration (an `interim` packet): one quiet line each.
  const said = interim.map(line => el('div', { class: 'work-interim', text: line, title: line }));
  parts.body.replaceChildren(...said, ...(notes ? [el('div', { class: 'work-notes', text: notes })] : []), ...rows);
  for (const node of parts.body.querySelectorAll('details[data-key]')) if (opened.has(node.dataset.key)) node.open = true;
}

/**
 * A live reply's strip. `update(entry)` on every repaint returns { answer } (the text the reply body should show). It
 * opens at its first step, so the steps show while the reply works, and closes to its one line when the reply ends;
 * a person who opened or closed it by hand keeps what they chose.
 */
export function liveWorkStrip({ onOpenFile } = {}) {
  const parts = frame();
  const files = el('div', { class: 'work-files-host' });
  let signature = '', frozen = null, timer = null, current = [], last = null, answering = false, chose = null, shownOnce = false, ended = false;
  parts.text.setAttribute('aria-live', 'polite');
  // A click or a key on the header is the person's own choice; `open` set from here is not.
  parts.node.firstChild.addEventListener('click', () => { chose = !parts.node.open; });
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
    paintHeader(parts, model.summaryLine(current, { running, elapsed, answering }), current);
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
    answering = !!split.answer.trim();
    const interim = entry.interim || [];
    const next = `${current.length}|${current.map(s => `${s.running ? 1 : 0}${s.ok}`).join('')}|${split.notes.length}|${running ? 1 : 0}|${interim.length}`;
    if (next !== signature) { signature = next; drawBody(parts, current, split.notes, detailFor, interim, onOpenFile); }
    if (current.length) header(entry);
    if (running && current.length && !shownOnce) { shownOnce = true; if (chose == null) parts.node.open = true; }
    if (!running && !ended) { ended = true; if (chose !== true) parts.node.open = false; }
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
  paintHeader(parts, model.summaryLine(steps, { running: false }), steps);
  // The steps are drawn the first time the strip is opened, so a long chat opens without building every list.
  parts.node.addEventListener('toggle', () => {
    if (!parts.node.open || drawn) return;
    drawn = true;
    drawBody(parts, steps, notes, detailFor, [], onOpenFile);
  });
  return { node: parts.node, steps, files: fileCardsNode(steps, onOpenFile) };
}
