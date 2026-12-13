// Connector chips in a chat reply (feat/connector-accounts, 2026-12-03; David: "whenever a connection like atlassian,
// google products, etc, are being used they should show up in line with their logo similar to how chatgpt works").
// Each connector call a turn makes is a compact chip above the reply: the product's mark, its name, the account when it
// has more than one, and what the call did ("Atlassian · Northwind · Searched issues"). Repeats in a row fold into one chip
// with a count. A chip opens to the call's own detail: the run timeline's steps (runTimeline.js stepRow), from the live
// feed while the reply streams and from the saved run afterwards.
//
// The server decides what a chip says (core/connector_products.py): a live tool_step carries `connector`, a saved reply
// keeps `connectors` (names and outcomes only, never what a call returned). All text goes in through textContent.
import { api, el } from './api.js';
import { stepRow } from './runTimeline.js';
import { connectorMark } from './connectorMarks.js';

const label = chip => [chip.name, chip.account, chip.action].filter(Boolean).join(' · ');
const same = (a, b) => a && b && a.product === b.product && a.account === b.account && a.action === b.action && a.name === b.name;

function fold(list) {
  const out = [];
  for (const item of list) {
    const last = out[out.length - 1];
    if (last && same(last.chip, item.chip)) last.items.push(item);
    else out.push({ chip: item.chip, items: [item] });
  }
  return out;
}

function chipButton(group, open, onToggle) {
  const { chip, items } = group;
  const failed = items.some(i => i.ok === false), running = items.some(i => i.ok == null && i.live);
  const text = el('span', { class: 'connector-chip-text' }, [
    el('strong', { text: chip.name }),
    chip.account ? el('span', { class: 'connector-chip-account', text: chip.account }) : null,
    el('span', { class: 'connector-chip-action', text: chip.action }),
    items.length > 1 ? el('span', { class: 'connector-chip-count', text: `×${items.length}` }) : null,
  ].filter(Boolean));
  const button = el('button', { type: 'button', class: `connector-chip${failed ? ' is-error' : ''}${running ? ' is-running' : ''}`,
    'aria-expanded': String(open), 'data-product': chip.product || '',
    'aria-label': `${label(chip)}${items.length > 1 ? `, ${items.length} times` : ''}${failed ? ', failed' : running ? ', running' : ''}. Show details` });
  button.append(connectorMark(chip, 16), text);
  button.title = label(chip);
  button.addEventListener('click', onToggle);
  return button;
}

function strip(groups, detailFor) {
  const node = el('div', { class: 'msg-connectors', role: 'group', 'aria-label': 'Connectors used' });
  const opened = new Set();
  const draw = list => {
    node.replaceChildren();
    list.forEach((group, index) => {
      const key = `${index}:${group.chip.product}:${group.chip.account}:${group.chip.action}`;
      const open = opened.has(key);
      node.append(chipButton(group, open, () => { if (opened.has(key)) opened.delete(key); else opened.add(key); draw(list); }));
      if (open) {
        const box = el('div', { class: 'connector-chip-detail' });
        node.append(box);
        detailFor(group, box);
      }
    });
    node.hidden = !list.length;
  };
  draw(groups);
  return { node, draw };
}

/** A saved reply's chips. `list` is the message's `connectors`; `runId` its run, read only when a chip is opened. */
export function savedConnectorChips(list, { runId } = {}) {
  let run = null;
  const steps = async () => (run ||= api(`/api/runs/${encodeURIComponent(runId)}`).then(r => r.steps || []).catch(() => null));
  const view = strip(fold((list || []).filter(c => c && c.name).map(c => ({ chip: c, at: c.at, tool: c.tool, ok: c.ok }))), async (group, box) => {
    if (!runId) { box.append(el('div', { class: 'meta', text: 'No details were kept for this reply.' })); return; }
    box.append(el('div', { class: 'meta', text: 'Loading details…' }));
    const all = await steps();
    box.replaceChildren();
    if (!all) { box.append(el('div', { class: 'meta is-error', text: "Couldn't load this reply's steps." })); return; }
    for (const item of group.items) {
      const at = all.findIndex(s => s.kind === 'tool_started' && s.at === item.at && s.name === item.tool);
      if (at < 0) continue;
      box.append(stepRow(all[at]));
      const done = all.slice(at + 1).find(s => s.kind === 'tool_finished' && s.name === item.tool);
      if (done) box.append(stepRow(done));
    }
    if (!box.childElementCount) box.append(el('div', { class: 'meta', text: 'The details of this call were not kept.' }));
  });
  return view.node;
}

/** A live reply's chips: `update(toolSteps)` with the live feed's steps (chatStream.js) on every repaint. */
export function liveConnectorChips() {
  let seen = -1, steps = [];
  const view = strip([], (group, box) => {
    for (const item of group.items) {
      const started = steps.find(s => s.id === item.id && s.phase === 'started');
      const finished = steps.find(s => s.id === item.id && s.phase === 'finished');
      if (started) box.append(stepRow({ kind: 'tool_started', name: started.name, at: started.at, detail: started.summary || '' }));
      if (finished) box.append(stepRow({ kind: 'tool_finished', name: finished.name, at: finished.at, ok: finished.ok, detail: finished.output || '', seconds: finished.seconds }));
    }
  });
  function update(toolSteps = []) {
    if (toolSteps.length === seen) return;
    seen = toolSteps.length; steps = toolSteps;
    const calls = [];
    for (const step of toolSteps) {
      if (step.phase === 'started' && step.connector) calls.push({ id: step.id, chip: step.connector, live: true, ok: null });
      else if (step.phase === 'finished') { const call = calls.find(c => c.id === step.id); if (call) call.ok = step.ok; }
    }
    view.draw(fold(calls));
  }
  view.node.hidden = true;
  return { node: view.node, update };
}
