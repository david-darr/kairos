// The Session Rail's sections (chat workspace R1, 2026-12-04), in the order Claude Code's rail has them, in Kairos's words:
// Environment, Chats in this session, Connectors, Background tasks. chatSessionRail.js is the shell (the button, the
// column or sheet, the data); each section here is a function of one `ctx` and returns a node, or null to leave itself
// out. Later units add theirs (Context, Changes) with registerRailSection and an `order`, without touching the shell.
//
// ctx: { data, family, tasks, here, jump(id), stop(id), openConnectors(), openSettings(), openTask(id), phone }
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
};

export const registry = [];
/** Add (or replace, by id) a section. Lower `order` draws higher: 10 Environment, 20 Chats, 30 Context, 40 Connectors, 50 Changes, 60 Background. */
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
    rows.push(line('folder', folder.kind === 'vault' ? 'Vault' : folder.name, { title: folder.path }));
    if (data.branch) rows.push(line('branch', data.branch));
    if (data.project) rows.push(line('project', `Project: ${data.project.name}`));
    const model = [data.model?.name, data.model?.model && data.model.model !== data.model.name ? data.model.model : '', data.permission].filter(Boolean);
    if (model.length) rows.push(line('model', model.join(' · ')));
  }
  return railSection('environment', 'Environment', rows);
}

function row(node, ctx, { current = false, depth = 0 } = {}) {
  const status = node.status || 'idle';
  const text = node.line || '';
  const copy = el('span', { class: 'csr-copy' }, [
    el('span', { class: 'csr-title', text: node.title || 'Chat' }),
    el('span', { class: 'csr-state' }, [el('span', { class: `csr-dot is-${status}`, 'aria-hidden': 'true' }), el('span', { text: LABEL[status] || status })]),
    text ? el('span', { class: 'csr-line', text }) : null]);
  const item = el('div', { class: `csr-row${current ? ' is-current' : ''}`, role: 'listitem', 'data-session-id': node.id, 'data-status': status });
  item.style.setProperty('--csr-depth', String(depth));
  if (current) item.append(el('div', { class: 'csr-open is-here', 'aria-current': 'page' }, [copy]));
  else item.append(el('button', { type: 'button', class: 'csr-open', 'aria-label': `Open ${node.title || 'chat'}: ${LABEL[status] || status}${text ? `. ${text}` : ''}`,
    onclick: () => ctx.jump(node.id) }, [copy]));
  if (!current && (status === 'working' || status === 'waiting')) {
    item.append(el('button', { type: 'button', class: 'csr-stop', text: 'Stop', 'aria-label': `Stop ${node.title || 'chat'}`, onclick: () => ctx.stop(node.id) }));
  }
  return item;
}

function chats(ctx) {
  const { family } = ctx;
  const has = !!(family && (family.parent || family.self.children?.length));
  if (!has) return railSection('chats', 'Chats in this session', [el('p', { class: 'csr-empty', text: 'No chats started from this one yet.' })]);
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
  const open = el('button', { type: 'button', class: 'csr-link', 'aria-label': 'Choose this chat\'s connectors', onclick: () => ctx.openConnectors() }, [el('span', { text: 'Connectors' })]);
  const note = data.reconnect ? `${data.reconnect} to reconnect` : data.on ? `${data.on} on` : '';
  const body = data.items.length ? data.items.map(item => {
    const needs = item.state === 'signed_out' || item.state === 'down';
    const label = item.accounts > 1 ? `${item.product} · ${item.accounts} accounts` : item.product;
    const action = needs
      ? el('button', { type: 'button', class: 'csr-pill', text: item.state === 'signed_out' ? 'Sign in' : 'Check', 'aria-label': `${item.state === 'signed_out' ? 'Sign in to' : 'Check'} ${item.product}`, onclick: () => ctx.openSettings() })
      : el('span', { class: 'csr-ok', text: 'On' });
    return el('div', { class: 'csr-env-row csr-connector', 'data-product': item.key, title: label }, [
      connectorMark({ mark: item.mark, color: item.color, name: item.product }, 18), el('span', { class: 'csr-env-text', text: label }), action]);
  }) : [el('p', { class: 'csr-empty', text: 'No connectors on in this chat.' })];
  return railSection('connectors', 'Connectors', body, { note, tone: data.reconnect ? 'warn' : '', action: open });
}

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

function background(ctx) {
  const tasks = ctx.tasks || [];
  if (!tasks.length) return null;
  const live = tasks.filter(active), done = tasks.filter(task => !active(task));
  const expanded = ctx.expandTasks;
  const shown = expanded ? live : live.slice(0, SHOWN);
  const rows = shown.map(task => el('button', { type: 'button', class: 'csr-task', 'data-task-id': task.id, title: task.label,
    'aria-label': `${task.label}, ${task.status === 'waiting' ? 'waiting on you' : 'running'}. Open`, onclick: () => ctx.openTask(task.id) }, [
    icon(GLYPH.task, 'csr-task-icon'), el('span', { class: 'csr-env-text', text: task.label }),
    el('em', { class: 'csr-task-age', text: age(task) })]));
  if (live.length > shown.length) rows.push(el('button', { type: 'button', class: 'csr-more', text: 'Show more', onclick: () => ctx.showMoreTasks() }));
  if (done.length) rows.push(el('button', { type: 'button', class: 'csr-task is-finished', title: 'Open the list of background tasks',
    'aria-label': `${done.length} finished. Open the list`, onclick: () => ctx.openTask(null) }, [
    icon(SVG('<path d="M12 3l9 9-9 9-9-9z"/><path d="M9 12l2 2 4-4"/>'), 'csr-task-icon'),
    el('span', { class: 'csr-env-text', text: `${done.length} finished` })]));
  return railSection('background', 'Background tasks', rows, { note: live.length ? `${live.length} running` : '' });
}

registerRailSection({ id: 'environment', order: 10, draw: environment });
registerRailSection({ id: 'chats', order: 20, draw: chats });
registerRailSection({ id: 'connectors', order: 40, draw: connectors });
registerRailSection({ id: 'background', order: 60, draw: background });
