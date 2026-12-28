import { api, el } from './api.js';
import { mountForgeTerminal } from './forgeTerminal.js';
import { showConversationMenu } from './redesignConversations.js';

// The Terminal section of the chat's Workspace card (2.4.0, Designs/Chats "Terminal"). chatWorkspacePane.js mounts it.
//   Your terminals   tabs, a + for a new one, Clear; each starts in the folder the card shows and keeps it when the card
//                    switches repository. The shells are the server's (services/chat_terminals.py over the Forge terminal
//                    engine, host feature workspace_terminal): they stay while the card is closed and come back with it.
//                    A tab is "Terminal N" until the person renames it (right-click, the context-menu key or Shift+F10:
//                    Rename; only Enter saves; Escape or clicking away cancels; an empty name restores the default). The server keeps the
//                    name for as long as the terminal lives; it never follows the running command.
//   Kairos           one tab after yours, with Kip's mark: what Kairos ran in this chat, newest request first (the
//                    kairos-ran route, host feature workspace_kairos_terminal). Read only: no prompt, no Clear, no close.
// The server says what there is: a refusal from the terminals route (off, not an admin, not this computer) leaves no
// terminals of yours; one from kairos-ran leaves no Kairos tab; both leave no Terminal section (`onAvailable(false)`).

const svg = (size, body) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const CLOSE_ICON = svg(11, '<path d="M6 6l12 12M18 6L6 18"/>');
const PLUS_ICON = svg(14, '<path d="M12 5v14M5 12h14"/>');
export const TERMINAL_ICON = svg(14, '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M8 10l3 2-3 2M13 14h3"/>');
export const KAIROS_FOOT = 'What Kairos ran in this chat · read only';
export const KAIROS_OLDER = "Older commands aren't shown";
export const KAIROS_NONE = 'Commands Kairos runs in this chat show up here';
const NAME_CHARS = 40;   // services/chat_terminals.py NAME_CHARS
const KAIROS = 'kairos';

// "4:12 PM" for today, "Dec 3, 4:12 PM" for an older day: always AM/PM, whatever the system's clock style. The server sends seconds.
export function timeLabel(stamp) {
  const value = Number(stamp);
  if (!value) return '';
  const date = new Date(value < 1e12 ? value * 1000 : value), today = new Date();
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });
  return date.toDateString() === today.toDateString() ? time : `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}
const oneLine = text => String(text || '').replace(/\s+/g, ' ').trim();

/**
 * The lines of the Kairos tab, newest request first: [{ kind: 'request' | 'command' | 'result' | 'failed' | 'gap' | 'note', text }].
 * `more` (the answer left older requests out) adds one quiet line at the end; nothing run yet is one quiet line alone.
 */
export function kairosLines(requests, more = false) {
  const lines = [];
  for (const request of requests || []) {
    if (lines.length) lines.push({ kind: 'gap', text: ' ' });
    lines.push({ kind: 'request', text: `${timeLabel(request.at)}  ${oneLine(request.request)}`.trim() });
    for (const command of request.commands || []) {
      lines.push({ kind: 'command', text: `> ${oneLine(command.command)}` });
      if (command.result) lines.push({ kind: command.ok === false ? 'failed' : 'result', text: `  ${command.result}` });
    }
  }
  if (!lines.length) return [{ kind: 'note', text: KAIROS_NONE }];
  if (more) lines.push({ kind: 'gap', text: ' ' }, { kind: 'note', text: KAIROS_OLDER });
  return lines;
}
const lastPart = folder => String(folder || '').split(/[\\/]/).filter(Boolean).pop() || '';

/**
 * `root()` answers the folder the card shows now ({ id }); `onAvailable(bool)` says whether there is a Terminal section.
 * Returns { node, show(), hide(), refresh(), focus(), dispose() }.
 */
export function createWorkspaceTerminal({ sessionId, root, onAvailable, onRefused = null }) {
  const base = `/api/sessions/${encodeURIComponent(sessionId)}/workspace`;
  const state = { yours: false, kairos: false, terminals: [], active: null, shell: '', shown: false, starting: false, asked: false, emptied: false, renaming: null };
  const panels = new Map();   // terminal id -> its screen
  let disposed = false, ranTicket = 0;

  const tabs = el('div', { class: 'cwt-tabs', role: 'tablist', 'aria-label': 'Terminals' });
  const add = el('button', { type: 'button', class: 'cwt-new', 'aria-label': 'New terminal', title: 'New terminal', hidden: true, onclick: () => start() });
  add.innerHTML = PLUS_ICON;
  const clear = el('button', { type: 'button', class: 'cwt-clear', text: 'Clear', hidden: true, onclick: () => {
    const screen = panels.get(state.active);
    screen?._terminal?.clear(); screen?._terminal?.focus();
  } });
  const bar = el('div', { class: 'cwt-bar' }, [tabs, add, el('span', { class: 'cwt-gap' }), clear]);
  const screens = el('div', { class: 'cwt-screens' });
  const ran = el('div', { class: 'cwt-ran', role: 'log', tabindex: '0', 'aria-label': 'What Kairos ran in this chat', hidden: true });
  const foot = el('div', { class: 'cwt-foot' }, [el('span')]);
  const node = el('div', { class: 'cwt cw-pane', 'data-pane': 'terminal', hidden: true }, [bar, el('div', { class: 'cwt-body' }, [screens, ran]), foot]);

  // xterm's colours, from the card's tokens: the page ground, ink, and a gold cursor.
  const theme = panel => {
    const css = getComputedStyle(panel), color = key => css.getPropertyValue(key).trim();
    return { background: color('--rd-ground') || color('--bg'), foreground: color('--rd-ink') || color('--text'),
      cursor: color('--rd-gold') || color('--point'), cursorAccent: color('--rd-ground') || color('--bg'), selectionBackground: color('--accent-dim') };
  };

  // A tab's menu: at the pointer for a right-click, under the tab from the keyboard.
  function tabMenu(item, main, at) {
    showConversationMenu({ row: main, x: at?.x, y: at?.y, label: `${item.name} actions`,
      actions: [{ label: 'Rename', icon: '\u270E', run: () => { state.renaming = { id: item.id, value: item.name, fresh: true }; paint(); } }] });
  }
  // The name being typed, in the tab itself. Only Enter saves (empty restores "Terminal N"); Escape cancels, and so does
  // leaving the field (David, 2026-12-17: clicking away keeps the old name, nothing is sent).
  function nameField(item) {
    const field = el('input', { type: 'text', class: 'cwt-tab-name', value: state.renaming.value, maxlength: String(NAME_CHARS), spellcheck: 'false', autocomplete: 'off', 'aria-label': `Rename ${item.name}` });
    const fit = () => { field.size = Math.max(8, Math.min(NAME_CHARS, field.value.length + 3)); };
    fit();
    field.addEventListener('input', () => { if (state.renaming?.id === item.id) state.renaming.value = field.value; fit(); });
    field.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.key === 'Enter') { event.preventDefault(); rename(item, field.value, true); }
      else if (event.key === 'Escape') { event.preventDefault(); state.renaming = null; paint(); tabButton(item.id)?.focus({ preventScroll: true }); }
    });
    field.addEventListener('blur', () => { if (field.isConnected && state.renaming?.id === item.id) { state.renaming = null; paint(); } });
    return field;
  }
  const tabButton = id => [...tabs.children].find(tab => tab.dataset.id === id)?.querySelector('.cwt-tab-main');
  async function rename(item, value, refocus) {
    state.renaming = null;
    const name = String(value || '').replace(/\s+/g, ' ').trim();
    if (name ? name !== item.name : item.renamed) {
      try { Object.assign(item, await api(`${base}/terminals/${encodeURIComponent(item.id)}`, { method: 'PATCH', body: JSON.stringify({ name }) })); }
      catch (_) { /* api() says why (the terminal has closed) */ }
      if (disposed) return;
      panels.get(item.id)?.setAttribute('aria-label', item.name);
    }
    paint();
    if (refocus) tabButton(item.id)?.focus({ preventScroll: true });
  }

  function paint() {
    if (state.renaming && !state.terminals.some(item => item.id === state.renaming.id)) state.renaming = null;
    const items = state.terminals.map(item => {
      const on = item.id === state.active;
      const main = el('button', { type: 'button', class: 'cwt-tab-main', role: 'tab', 'aria-selected': String(on), tabindex: on ? '0' : '-1', title: item.folder,
        onclick: () => select(item.id) }, [el('span', { text: item.name })]);
      main.addEventListener('keydown', event => {
        if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
        event.preventDefault(); event.stopPropagation(); tabMenu(item, main, null);
      });
      const shut = el('button', { type: 'button', class: 'cwt-tab-x', 'aria-label': `Close ${item.name}`, title: `Close ${item.name}`, onclick: () => close(item.id) });
      shut.innerHTML = CLOSE_ICON;
      const editing = state.renaming?.id === item.id;
      const tab = el('div', { class: 'cwt-tab' + (on ? ' on' : '') + (editing ? ' is-renaming' : ''), 'data-id': item.id }, [editing ? nameField(item) : main, shut]);
      // Right-click (and the keyboard's own context-menu event) opens the tab's menu; the Kairos tab has none.
      tab.addEventListener('contextmenu', event => {
        event.preventDefault();
        if (editing) return;
        tabMenu(item, main, event.button === 2 || event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : null);
      });
      return tab;
    });
    if (state.kairos) {
      const on = state.active === KAIROS;
      const mark = el('span', { class: 'cwt-kip', 'aria-hidden': 'true' }, [el('span'), el('span')]);
      items.push(el('div', { class: 'cwt-tab cwt-tab-kairos' + (on ? ' on' : ''), 'data-id': KAIROS },
        [el('button', { type: 'button', class: 'cwt-tab-main', role: 'tab', 'aria-selected': String(on), tabindex: on ? '0' : '-1', onclick: () => select(KAIROS) }, [mark, el('span', { text: 'Kairos' })])]));
    }
    tabs.replaceChildren(...items);
    const field = tabs.querySelector('.cwt-tab-name');
    if (field && document.activeElement !== field) { field.focus({ preventScroll: true }); if (state.renaming.fresh) field.select(); state.renaming.fresh = false; }
    add.hidden = !state.yours;
    const own = state.terminals.find(item => item.id === state.active);
    clear.hidden = !own;
    ran.hidden = state.active !== KAIROS;
    screens.hidden = !own;
    for (const [id, screen] of panels) {
      const visible = id === state.active && state.shown;
      screen.hidden = id !== state.active;
      screen._setVisible?.(visible);
    }
    foot.firstChild.textContent = state.active === KAIROS ? KAIROS_FOOT : own ? `${own.shell || state.shell} · starts in ${own.label || lastPart(own.folder) || 'the repository folder'}` : '';
    node.dataset.tab = state.active === KAIROS ? KAIROS : own ? 'yours' : '';
  }

  function screenFor(item) {
    let screen = panels.get(item.id);
    if (screen) return screen;
    screen = el('div', { class: 'cwt-screen', role: 'tabpanel', 'aria-label': item.name });
    panels.set(item.id, screen); screens.append(screen);
    mountForgeTerminal(screen, { sessionId, terminalId: item.id }, null, {
      base: `${base}/terminals/${encodeURIComponent(item.id)}`, toolbar: false, theme, fontSize: 12.5, lineHeight: 1.25,
      onClosed: () => drop(item.id),   // the shell ended by itself (exit): its tab goes with it
    }).then(() => { if (!disposed) screen._setVisible?.(state.shown && state.active === item.id); }, () => {});
    return screen;
  }

  function select(id, { focus = true } = {}) {
    state.active = id;
    const item = state.terminals.find(entry => entry.id === id);
    if (item) screenFor(item);
    paint();
    if (id === KAIROS) loadRan();
    else if (item && focus) panels.get(id)?._terminal?.focus();
  }

  async function start() {
    if (state.starting || !state.yours || disposed) return;
    state.starting = true; add.disabled = true;
    try {
      const made = await api(`${base}/terminals`, { method: 'POST', body: JSON.stringify({ root: root()?.id || null, folder: root()?.path || undefined, rows: 24, cols: 80 }) });
      if (disposed) return;
      state.terminals.push(made); state.emptied = false;
      select(made.id);
    } catch (error) { onRefused?.(error); /* api() says why (a fifth terminal, a folder that is gone, another folder now) */ }
    finally { state.starting = false; add.disabled = false; }
  }

  // Take a terminal's tab away; the next one, the one before, or the Kairos tab is shown.
  function drop(id) {
    const index = state.terminals.findIndex(item => item.id === id);
    if (index < 0 || disposed) return;
    state.terminals.splice(index, 1);
    const screen = panels.get(id);
    screen?._cleanup?.(); screen?.remove(); panels.delete(id);
    if (!state.terminals.length) state.emptied = true;
    if (state.active === id) select((state.terminals[index] || state.terminals[index - 1])?.id || (state.kairos ? KAIROS : null), { focus: state.shown });
    else paint();
  }
  async function close(id) {
    try { await api(`${base}/terminals/${encodeURIComponent(id)}`, { method: 'DELETE' }); } catch (_) { return; }
    drop(id);
  }

  async function loadRan() {
    const ticket = ++ranTicket;
    let body;
    try { body = await api(`${base}/kairos-ran`, { cache: 'no-store' }); } catch (_) { return; }
    if (disposed || ticket !== ranTicket) return;
    ran.replaceChildren(...kairosLines(body.requests, body.more).map(line => el('div', { class: `cwt-line is-${line.kind}`, text: line.text })));
  }

  // What this chat has: its running terminals (and whether it may have any), and whether Kairos's tab is offered.
  const ready = Promise.all([
    api(`${base}/terminals`, { cache: 'no-store' }).then(found => { state.yours = true; state.terminals = found.terminals || []; state.shell = found.shell || ''; }, () => {}),
    api(`${base}/kairos-ran`, { cache: 'no-store' }).then(() => { state.kairos = true; }, () => {}),
  ]).then(() => {
    if (disposed) return;
    onAvailable(state.yours || state.kairos);
    if (state.shown) open(); else paint();
  });

  // The section is on screen: the first terminal starts by itself (once; closing the last one leaves none).
  function open() {
    if (!state.active || (state.active !== KAIROS && !state.terminals.some(item => item.id === state.active))) {
      const first = state.terminals[0];
      if (first) select(first.id);
      else if (state.yours && !state.emptied && !state.asked) { state.asked = true; paint(); start(); }
      else if (state.kairos) select(KAIROS);
      else paint();
      return;
    }
    select(state.active);
  }

  return {
    node, ready,
    show() {
      if (state.shown) { if (state.active === KAIROS) loadRan(); return; }   // already on screen: nothing moves, the Kairos tab reads again
      state.shown = true; node.hidden = false; open();
    },
    hide() { state.shown = false; node.hidden = true; for (const screen of panels.values()) screen._setVisible?.(false); },
    /** The chat wrote or ran something: the Kairos tab reads again when it is the one showing. */
    refresh() { if (state.shown && state.active === KAIROS) loadRan(); },
    focus() {
      if (state.active === KAIROS) { tabs.querySelector('.cwt-tab-kairos .cwt-tab-main')?.focus({ preventScroll: true }); return true; }
      const terminal = panels.get(state.active)?._terminal;
      if (terminal) { terminal.focus(); return true; }
      return false;
    },
    dispose() {
      disposed = true;
      for (const screen of panels.values()) screen._cleanup?.();
      panels.clear();
    },
  };
}
