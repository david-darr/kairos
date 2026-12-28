// The Session Rail's sections (chat workspace R1, redrawn 2026-12-04 to read like Claude Code's rail), in its order and
// in Kairos's words: Environment, Context, Connectors, Changes, Chats in this session, Background tasks. One row is one
// line: a 16 px icon, the words, and what belongs at the right end (a count, an age, a button). A section with nothing
// to say leaves itself out. Connectors is one row until it is opened. chatSessionRail.js owns the button and the data,
// chatSidePanel.js the panel they are shown in; each section here is a function of one `ctx` and returns a node or null.
//
// ctx: { data, family, tasks, workspace, changes, jump(id), stop(id), stopTask(task), compact(button), openConnectors(), openSettings(), openWorkspace(view), openTask(id), redraw(), phone }
// `data` is GET /api/sessions/{id}/rail (services/chat_rail.py), `family` its family, `tasks` the background list
// (backgroundTasks.js). Everything is drawn with textContent: names come from other people's connectors and chats.
import { el } from './api.js';
import { connectorMark } from './connectorMarks.js';

const LABEL = { working: 'Working', waiting: 'Waiting on you', done: 'Done', failed: 'Failed', stopped: 'Stopped', idle: 'Not started' };
const SVG = d => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const GLYPH = {
  computer: SVG('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>'),
  folder: SVG('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  branch: SVG('<circle cx="6" cy="5.5" r="2"/><circle cx="6" cy="18.5" r="2"/><circle cx="17" cy="8.5" r="2"/><path d="M6 7.5v9M17 10.5c0 4-5 3.5-9.5 6.5"/>'),
  project: SVG('<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>'),
  model: SVG('<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>'),
  task: SVG('<rect x="3.5" y="4" width="17" height="16" rx="2.5"/><path d="M7.5 10l3 2.5-3 2.5M12.5 15h4"/>'),
  changes: SVG('<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8v5M9.5 10.5h5M9.5 16h5"/>'),
};

export const registry = [];
/** Add (or replace, by id) a section. Lower `order` draws higher: 10 Environment, 20 Context, 30 Connectors, 40 Changes, 50 Chats, 60 Background. */
export function registerRailSection(section) {
  const at = registry.findIndex(item => item.id === section.id);
  if (at >= 0) registry.splice(at, 1);
  registry.push(section);
  registry.sort((a, b) => a.order - b.order);
}

/** The frame every section shares: a title, an optional right-hand note, then the content. */
export function railSection(id, title, content, { note = '', tone = '', action = null } = {}) {
  const head = el('h3', { class: 'csr-label' }, [action || el('span', { text: title }), note ? el('small', { class: tone ? `is-${tone}` : '', text: note }) : null].filter(Boolean));
  return el('section', { class: 'csr-section', 'data-rail-section': id }, [head, ...content]);
}

const icon = (svg, cls) => { const node = el('span', { class: cls, 'aria-hidden': 'true' }); node.innerHTML = svg; return node; };

const line = (glyph, text, { title = '', extra = null } = {}) => {
  return el('div', { class: 'csr-env-row', title: title || text }, [icon(GLYPH[glyph], 'csr-env-icon'), el('span', { class: 'csr-env-text', text }), extra].filter(Boolean));
};

function environment({ data }) {
  const rows = [line('computer', data?.where || 'This computer')];
  if (data) {
    const folder = data.folder;
    // The folder's name, then where it is, quieter (as "Projects · C:/Users/you/Documents").
    const where = folder.kind === 'vault' ? '' : parentOf(folder.path, folder.name);
    const row = line('folder', folder.kind === 'vault' ? 'Vault' : folder.name, { title: folder.path });
    if (where) row.querySelector('.csr-env-text').append(el('span', { class: 'csr-path', text: ` · ${where}` }));
    rows.push(row);
    if (data.branch) rows.push(line('branch', data.branch));
    if (data.project) rows.push(line('project', `Project: ${data.project.name}`));
    const model = [data.model?.name, data.model?.model && data.model.model !== data.model.name ? data.model.model : '', data.permission].filter(Boolean);
    if (model.length) rows.push(line('model', model.join(' · ')));
  }
  return railSection('environment', 'Environment', rows);
}

const SLASH = String.fromCharCode(92);
/** The folder a path sits in, as the person's system writes it. Empty when the path is only a name. */
function parentOf(path, name) {
  const text = String(path || '');
  const cut = Math.max(text.lastIndexOf('/'), text.lastIndexOf(SLASH));
  if (cut <= 0) return '';
  const tail = text.slice(cut + 1);
  return !name || tail === name ? text.slice(0, cut) : text;
}

/** 676400 as "676.4k", 1000000 as "1M": the short figures the context line uses. */
export function shortTokens(count) {
  const n = Number(count);
  if (!Number.isFinite(n)) return '';
  if (n >= 1e6) return `${+(n / 1e6).toFixed(n % 1e6 ? 2 : 0)}M`;
  if (n >= 1000) return `${+(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}

function row(node, ctx, { current = false, depth = 0 } = {}) {
  const status = node.status || 'idle';
  const label = node.held ? 'Waiting' : LABEL[status] || status;   // held: its bot has to come back to it, not the person
  const text = node.line || '';
  const copy = el('span', { class: 'csr-copy' }, [
    el('span', { class: 'csr-title', text: node.title || 'Chat' }),
    el('span', { class: 'csr-state' }, [el('span', { class: `csr-dot is-${status}`, 'aria-hidden': 'true' }), el('span', { text: label })]),
    text ? el('span', { class: 'csr-line', text }) : null]);
  const item = el('div', { class: `csr-row${current ? ' is-current' : ''}`, role: 'listitem', 'data-session-id': node.id, 'data-status': status });
  item.style.setProperty('--csr-depth', String(depth));
  if (current) item.append(el('div', { class: 'csr-open is-here', 'aria-current': 'page' }, [copy]));
  else item.append(el('button', { type: 'button', class: 'csr-open', 'aria-label': `Open ${node.title || 'chat'}: ${label}${text ? `. ${text}` : ''}`,
    onclick: () => ctx.jump(node.id) }, [copy]));
  if (!current && (status === 'working' || status === 'waiting')) {
    item.append(el('button', { type: 'button', class: 'csr-stop', text: 'Stop', 'aria-label': `Stop ${node.title || 'chat'}`, onclick: () => ctx.stop(node.id) }));
  }
  return item;
}

function chats(ctx) {
  const { family } = ctx;
  const has = !!(family && (family.parent || family.self.children?.length));
  if (!has) return null;   // nothing started from this chat: the section leaves itself out
  const rows = [];
  if (family.parent) rows.push(row(family.parent, ctx));
  const base = family.parent ? 1 : 0;
  rows.push(row(family.self, ctx, { current: true, depth: base }));
  const walk = (node, depth) => { for (const child of node.children || []) { rows.push(row(child, ctx, { depth })); walk(child, depth + 1); } };
  walk(family.self, base + 1);
  return railSection('chats', 'Chats in this session', [el('div', { class: 'csr-list', role: 'list' }, rows)],
    { note: `Level ${family.level} of ${family.max_depth}` });
}

function connectors(ctx) {
  const data = ctx.data?.connectors;
  if (!data) return null;
  // One row until it is opened: "Connectors >" with what needs doing at the right. Opened, it lists them and offers
  // the place they are chosen. Open or not is kept for this window.
  const open = el('button', { type: 'button', class: 'csr-link', 'aria-expanded': String(connectorsOpen),
    'aria-label': `Connectors, ${connectorsOpen ? 'hide' : 'show'} the list`, onclick: () => { connectorsOpen = !connectorsOpen; ctx.redraw?.(); } }, [el('span', { text: 'Connectors' })]);
  const note = data.reconnect ? `${data.reconnect} to reconnect` : data.on ? `${data.on} on` : 'None on';
  if (!connectorsOpen) return railSection('connectors', 'Connectors', [], { note, tone: data.reconnect ? 'warn' : '', action: open });
  const manage = el('button', { type: 'button', class: 'csr-more csr-manage', text: 'Choose connectors', 'aria-label': 'Choose this chat\'s connectors', onclick: () => ctx.openConnectors() });
  const body = data.items.length ? data.items.map(item => {
    const needs = item.state === 'signed_out' || item.state === 'down';
    const label = item.accounts > 1 ? `${item.product} · ${item.accounts} accounts` : item.product;
    const action = needs
      ? el('button', { type: 'button', class: 'csr-pill', text: item.state === 'signed_out' ? 'Sign in' : 'Check', 'aria-label': `${item.state === 'signed_out' ? 'Sign in to' : 'Check'} ${item.product}`, onclick: () => ctx.openSettings() })
      : el('span', { class: 'csr-ok', text: 'On' });
    return el('div', { class: 'csr-env-row csr-connector', 'data-product': item.key, title: label }, [
      connectorMark({ mark: item.mark, color: item.color, name: item.product }, 18), el('span', { class: 'csr-env-text', text: label }), action]);
  }) : [el('p', { class: 'csr-empty', text: 'No connectors on in this chat.' })];
  return railSection('connectors', 'Connectors', [...body, manage], { note, tone: data.reconnect ? 'warn' : '', action: open });
}

let connectorsOpen = false;
/** Whether the Connectors list is open (checks read and set it). */
export const connectorsListOpen = next => { if (typeof next === 'boolean') connectorsOpen = next; return connectorsOpen; };

const active = task => ['running', 'queued', 'waiting'].includes(task.status);
const age = task => {
  if (task.startedAt == null) return '';
  const end = task.endedAt ?? (active(task) ? Date.now() / 1000 : null);
  if (end == null) return '';
  const seconds = Math.max(0, Math.floor(end - task.startedAt));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${Math.floor(minutes / 1440)}d`;
};
const SHOWN = 4;
const STOP_ICON = '<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>';

/** The existing route that stops one background task by itself, or null when the task has none (a Claude Code subagent or
 *  command runs inside the chat's turn: the chat's own Stop ends it). Computer: its owner's stop; a card or a running
 *  scheduled task: Tasks' stop; the chat's app server: its app stop. Pure (scripts/test_chat_rail_context.cjs). */
export function stopRouteFor(task, sessionId) {
  if (!task || !sessionId || !active(task)) return null;
  const id = String(task.id || ''), cut = id.indexOf(':'), prefix = id.slice(0, cut), rest = id.slice(cut + 1);
  if (task.kind === 'computer') return `/api/computer/${encodeURIComponent(`chat:${sessionId}`)}/stop`;
  if (prefix === 'card' && (task.kind === 'agent' || task.kind === 'task') && ['running', 'waiting'].includes(task.status) && rest) return `/api/tasks/${encodeURIComponent(rest)}/stop`;
  if (prefix === 'task' && task.kind === 'scheduled' && task.status === 'running' && rest) return `/api/tasks/${encodeURIComponent(rest)}/stop`;
  if (task.kind === 'app_server' && task.status === 'running') return `/api/forge/sessions/${encodeURIComponent(sessionId)}/app/stop`;
  return null;
}

function background(ctx) {
  const tasks = ctx.tasks || [];
  if (!tasks.length) return null;
  const stops = ctx.stops || new Map();   // id -> 'stopping' | 'stopped' | 'failed' (asked from this rail, this window)
  const live = tasks.filter(active), done = tasks.filter(task => !active(task));
  // A task stopped from here stays in the list, marked Stopped, rather than dropping into the finished count unseen.
  const stoppedHere = done.filter(task => stops.get(task.id) === 'stopped' || (stops.has(task.id) && task.status === 'stopped'));
  const expanded = ctx.expandTasks;
  const shown = expanded ? live : live.slice(0, SHOWN);
  const line = task => {
    const state = stops.get(task.id), stopped = state === 'stopped' || (!active(task) && stoppedHere.includes(task));
    const row = el('button', { type: 'button', class: `csr-task${stopped ? ' is-stopped' : ''}`, 'data-task-id': task.id, title: task.label,
      'aria-label': `${task.label}, ${stopped ? 'stopped' : state === 'stopping' ? 'stopping' : task.status === 'waiting' ? 'waiting on you' : 'running'}. Open`, onclick: () => ctx.openTask(task.id) }, [
      icon(GLYPH.task, 'csr-task-icon'), el('span', { class: 'csr-env-text', text: task.label }),
      el('em', { class: 'csr-task-age', text: stopped ? 'Stopped' : state === 'stopping' ? 'Stopping…' : state === 'failed' ? 'Could not stop' : age(task) })]);
    const route = !stopped && ctx.stopTask ? stopRouteFor(task, ctx.sessionId) : null;
    if (!route) return stopped ? el('div', { class: 'csr-task-line is-stopped', 'data-task-id': task.id }, [row]) : row;
    const stop = el('button', { type: 'button', class: 'csr-task-stop', 'data-task-id': task.id, disabled: state === 'stopping',
      title: state === 'failed' ? 'Could not stop this task. Try again' : `Stop ${task.label}`, 'aria-label': state === 'stopping' ? `Stopping ${task.label}` : `Stop ${task.label}`,
      onclick: () => ctx.stopTask(task, route) });
    stop.innerHTML = STOP_ICON;
    return el('div', { class: `csr-task-line${state ? ` is-${state}` : ''}`, 'data-task-id': task.id }, [row, stop]);
  };
  const rows = [...shown, ...stoppedHere].map(line);
  if (live.length > shown.length) rows.push(el('button', { type: 'button', class: 'csr-more', text: 'Show more', onclick: () => ctx.showMoreTasks() }));
  const others = done.length - stoppedHere.length;
  if (others > 0) rows.push(el('button', { type: 'button', class: 'csr-task is-finished', title: 'Open the list of background tasks',
    'aria-label': `${others} finished. Open the list`, onclick: () => ctx.openTask(null) }, [
    icon(SVG('<path d="M12 3l9 9-9 9-9-9z"/><path d="M9 12l2 2 4-4"/>'), 'csr-task-icon'),
    el('span', { class: 'csr-env-text', text: `${others} finished` })]));
  return railSection('background', 'Background tasks', rows, { note: live.length ? `${live.length} running` : '' });
}

// Changes: only in a chat that has a reason for a workspace (it made or changed files, or works in a folder). The numbers
// are what the workspace has read in this window; before that the line says so in words. The button opens the workspace.
function changes(ctx) {
  if (!ctx.workspace?.show) return null;
  const known = ctx.changes;
  const row = el('div', { class: 'csr-env-row csr-changes' }, [icon(GLYPH.changes, 'csr-env-icon')]);
  if (known?.files) {
    const files = `${known.files} ${known.files === 1 ? 'file' : 'files'}`;
    row.append(el('span', { class: 'csr-env-text' }, [
      known.added != null ? el('span', { class: 'csr-plus', text: `+${known.added}` }) : null,
      known.removed != null ? el('span', { class: 'csr-minus', text: `−${known.removed}` }) : null,
      el('span', { text: files })].filter(Boolean)));
  } else {
    const made = ctx.workspace.made || 0;
    row.append(el('span', { class: 'csr-env-text', text: made ? `${made} ${made === 1 ? 'file' : 'files'} made in this chat`
      : ctx.workspace.why?.includes('files') ? 'This chat has changed files' : 'Nothing changed yet' }));
  }
  row.append(el('button', { type: 'button', class: 'csr-pill', text: 'View changes', 'aria-label': 'View the changes in the workspace', onclick: () => ctx.openWorkspace('changes') }));
  return railSection('changes', 'Changes', [row]);
}

registerRailSection({ id: 'environment', order: 10, draw: environment });
// Context (order 20) is chatRailContext.js.
registerRailSection({ id: 'connectors', order: 30, draw: connectors });
registerRailSection({ id: 'changes', order: 40, draw: changes });
registerRailSection({ id: 'chats', order: 50, draw: chats });
registerRailSection({ id: 'background', order: 60, draw: background });
