// The Session Rail (nested chats, 2026-12-02; chat workspace R1, 2026-12-04; like Claude Code's Session Rail). A button
// in every chat's header shows the session in the chat's ONE right-side panel (chatSidePanel.js, the shared shell; a
// sheet from the bottom on a phone): Environment (where it runs, the folder, the branch, project, model and permission),
// Chats in this session (the chat that started this one above, the chats it started below, with live status; a running
// child has its own Stop), Connectors, Changes and Background tasks. The sections are chatRailSections.js; this file is
// the button, the data, and whether the session is wanted.
//
// Wanted or not: remembered on this device. With nothing remembered it is wanted on a desktop window 1400 px wide or
// more. The panel shows one thing at a time: while the workspace or another side pane (Makes, Browser, Files) is open the
// session steps aside, and comes back when that closes; its button always switches the panel to it. David asked for it
// always there (2026-12-04: also in a new chat before its first message, where it shows where the chat will run and
// nothing is read): the button never hides, and a chat with no family shows one quiet line in its Chats section.
// A session that is not showing costs no extra request: it reads the family as before, a showing one reads /rail (which
// carries it). Both answers say whether the chat has a reason to offer its workspace (`workspace`), passed on as
// `kairos:workspace-reason` so the Workspace button costs no request of its own.
import { api, atHand, el } from './api.js';
import * as chatStream from './chatStream.js';
import { registry } from './chatRailSections.js';
import './chatRailContext.js';   // the Context section (R2) registers itself

const ICON_FAMILY = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3.5" width="7" height="5" rx="1.2"/><rect x="14" y="10" width="7" height="5" rx="1.2"/><rect x="14" y="17" width="7" height="4.5" rx="1.2"/><path d="M6.5 8.5v11h7.5M6.5 12.5h7.5"/></svg>';
const phone = () => matchMedia('(max-width: 768px)').matches;
const STORE = 'kairos:chat-rail';        // 'open' | 'closed', per device
const OPEN_FROM = 1400;                   // open by default from this window width
const remembered = () => { try { return localStorage.getItem(STORE); } catch { return null; } };
const remember = open => { try { localStorage.setItem(STORE, open ? 'open' : 'closed'); } catch { /* optional */ } };

export function mountSessionRail({ header, side, getSessionId, open, tasks = null, openConnectors = null, openSettings = null, openWorkspace = null, workspaceInfo = null, compact = null }) {
  // Background tasks stopped from the rail in this window: id -> 'stopping' | 'stopped' | 'failed' (chatRailSections.js background).
  const stops = new Map();
  let contextPending = false;   // the context chip asked for the Context section: bring it into view once drawn
  let family = null, data = null, reason = null, isOpen = false, disposed = false, request = 0, timer = 0, poll = 0, liveKey = '', expandTasks = false, focusPending = false, askedBlank = false;
  const toggle = el('button', { type: 'button', class: 'chat-pane-icon chat-family-toggle',
    'aria-expanded': 'false', 'aria-controls': 'chat-side-panel', 'aria-label': 'Session rail', title: 'Session rail' });
  toggle.innerHTML = ICON_FAMILY;
  header.insertBefore(toggle, header.querySelector(':scope > .chat-pane-toolbar') || header.querySelector(':scope > .chat-phone-tools'));

  const body = el('div', { id: 'chat-session-rail', class: 'csr-body' });
  const shown = () => side.isShowing('session');

  const hasFamily = () => !!(family && (family.parent || family.self.children?.length));
  const busy = () => {
    const nodes = [];
    const walk = node => { for (const child of node?.children || []) { nodes.push(child); walk(child); } };
    walk(family?.self);
    return nodes.some(node => node.status === 'working' || node.status === 'waiting');
  };
  const live = () => (tasks?.getItems?.() || []).some(task => ['running', 'queued', 'waiting'].includes(task.status));

  function focusKey() {
    const at = document.activeElement;
    if (!at || !body.contains(at)) return null;
    const row = at.closest('.csr-row'), task = at.closest('.csr-task');
    return row ? `.csr-row[data-session-id="${CSS.escape(row.dataset.sessionId)}"] .csr-open`
      : task?.dataset.taskId ? `.csr-task[data-task-id="${CSS.escape(task.dataset.taskId)}"]` : null;
  }

  function draw() {
    const back = focusKey();
    const ctx = { data, family, tasks: tasks?.getItems?.() || [], phone: phone(), expandTasks, sessionId: getSessionId(), stops,
      workspace: reason, changes: workspaceInfo?.(getSessionId()) || null,
      jump, stop, stopTask, compact: compact ? button => { leaveSheet(); return compact(button); } : null, redraw: () => draw(), showMoreTasks: () => { expandTasks = true; draw(); },
      openConnectors: () => { if (phone() || !openConnectors) { leaveSheet(); openSettings?.(); } else openConnectors(); },
      openSettings: () => { leaveSheet(); openSettings?.(); },
      openWorkspace: view => { leaveSheet(); openWorkspace?.(view); },
      openTask: id => { leaveSheet(); tasks?.open?.(id); } };
    body.replaceChildren(...registry.map(section => section.draw(ctx)).filter(Boolean));
    if (back) body.querySelector(back)?.focus({ preventScroll: true });
  }

  // A chat in a family that is open here says so, so a turn its family starts asks here, not in the Inbox
  // (core/chat_watch.py). Only while the window is visible.
  let watching = 0, watched = null;
  const watch = () => {
    clearTimeout(watching);
    const sessionId = getSessionId();
    if (disposed || !sessionId || !hasFamily() || document.visibilityState === 'hidden') return;
    watched = sessionId;
    api('/api/chat/live/watch', { method: 'POST', toast: false, body: JSON.stringify({ session_id: sessionId }) }).catch(() => null);
    watching = setTimeout(watch, 15000);
  };
  const onVisible = () => { if (document.visibilityState === 'visible') watch(); };
  document.addEventListener('visibilitychange', onVisible);

  function paint() {
    const has = hasFamily();
    if (has && watched !== getSessionId()) watch();
    if (!has) { clearTimeout(watching); watching = 0; watched = null; }
    toggle.classList.toggle('has-running', (has && busy()) || live());
    toggle.setAttribute('aria-expanded', String(shown()));
    toggle.setAttribute('aria-pressed', String(shown()));
    if (shown()) draw();
    clearTimeout(poll);
    // An approval waiting in the Inbox sends nothing on the live feed: while a child works, look again now and then.
    if (has && busy() && !disposed) poll = setTimeout(load, 5000);
  }

  async function load() {
    const sessionId = getSessionId();
    const ticket = ++request;
    if (!sessionId) { family = null; data = null; reason = null; paint(); return; }
    const wide = shown();   // a showing session reads /rail, which carries the family: still one request
    const asked = performance.now();
    const next = await api(`/api/sessions/${encodeURIComponent(sessionId)}/${wide ? 'rail' : 'family'}`, { toast: false }).catch(() => null);
    if (disposed || ticket !== request || getSessionId() !== sessionId) return;
    if (wide) { data = next?.folder ? next : null; family = data?.family?.self ? data.family : null; }
    else { data = null; family = next?.self ? next : null; }   // an older server answers /family with something else: no family
    if (next && typeof next === 'object' && 'workspace' in next) {
      reason = next.workspace || null;
      document.dispatchEvent(new CustomEvent('kairos:workspace-reason', { detail: { sessionId, reason } }));
    }
    // How many designs and makes the chat has, for the toolbar's buttons (chatPaneToolbar.js), in the same answer.
    if (next?.outputs && typeof next.outputs === 'object') {
      document.dispatchEvent(new CustomEvent('kairos:chat-outputs', { detail: { sessionId, asked, ...next.outputs } }));
    }
    paint();
    if (contextPending && wide && shown()) { contextPending = false; body.querySelector('[data-rail-section="context"]')?.scrollIntoView({ block: 'nearest' }); }
    // Asked for by the person: once its rows are drawn, focus goes from the panel's header to the first chat in the list.
    if (focusPending && wide) {
      focusPending = false;
      if (shown() && side.panel.root.contains(document.activeElement)) body.querySelector('.csr-open:not(.is-here)')?.focus({ preventScroll: true });
    }
  }
  const soon = (wait = 300) => { clearTimeout(timer); timer = setTimeout(load, wait); };

  const view = side.register('session', {
    title: 'Session', label: 'Session rail', node: body, priority: 1, sheet: true, yields: true,
    // A chat with a session shows it as remembered. The start screen (Home, a new chat before its first message) keeps
    // its own look: the button is there, and the session opens when the person asks for it.
    wanted: () => isOpen && (!!getSessionId() || askedBlank),
    dismiss() { isOpen = false; askedBlank = false; focusPending = false; if (!phone()) remember(false); },
    opener: () => toggle,
    focus: () => { const row = body.querySelector('.csr-open:not(.is-here)'); row?.focus({ preventScroll: true }); return !!row; },
    onShow() { paint(); load(); },
    onHide() { clearTimeout(poll); paint(); if (!disposed) load(); },   // back to the cheaper family read
  });

  function show() { isOpen = true; askedBlank = !getSessionId(); focusPending = true; if (!phone()) remember(true); side.request('session'); }
  // Leaving a phone sheet for something else (a chat, a task, Settings) closes it without forgetting the choice.
  function leaveSheet() { if (phone() && shown()) { isOpen = false; side.sync(); } }

  function jump(id) { leaveSheet(); open(id); }

  // The stop square on a background task (2026-12-05): the task's own stop route (stopRouteFor). Stopping shows at once;
  // the row keeps a Stopped mark once the list says so, and a refused stop says it could not.
  async function stopTask(task, route) {
    const sessionId = getSessionId();
    if (!route || stops.get(task.id) === 'stopping') return;
    stops.set(task.id, 'stopping'); draw();
    const ok = await api(route, { method: 'POST', toast: false }).then(() => true, () => false);
    if (disposed || getSessionId() !== sessionId) return;
    stops.set(task.id, ok ? 'stopped' : 'failed');
    if (ok) await tasks?.refresh?.();
    draw();
    // Focus stays on the row, not on a stop button that is gone.
    if (ok && document.activeElement === document.body) body.querySelector(`.csr-task[data-task-id="${CSS.escape(task.id)}"]`)?.focus({ preventScroll: true });
  }

  async function stop(id) {
    await api('/api/chat/live/stop', { method: 'POST', body: JSON.stringify({ session_id: id }) }).catch(() => null);
    soon(150);
  }

  const onKey = event => {
    if (!shown() || !body.contains(document.activeElement)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const rows = [...body.querySelectorAll('.csr-open:not(.is-here)')];
      const at = rows.indexOf(document.activeElement);
      if (at < 0 || !rows.length) return;
      event.preventDefault();
      rows[(at + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length].focus();
    }
  };

  toggle.addEventListener('click', () => (shown() ? side.dismiss('session') : show()));
  document.addEventListener('keydown', onKey, true);
  // Another chat opened: read its session (the panel stays and follows the chat).
  // What the chat before had is not left standing while this one's answer is on its way; an answer that is here comes in its place at once.
  let session = getSessionId();
  const onSession = () => {
    const sid = getSessionId(), late = sid !== session && !atHand(`/api/sessions/${sid}/${shown() ? 'rail' : 'family'}`); session = sid;
    reason = null; stops.clear(); side.sync(); if (late) { ++request; family = data = null; paint(); } soon(0);
  };
  document.addEventListener('kairos:chat-session', onSession);
  // The panel changed what it shows (the workspace opened or closed, a side pane took the place): the button follows.
  const onPanel = () => { toggle.setAttribute('aria-expanded', String(shown())); toggle.setAttribute('aria-pressed', String(shown())); };
  document.addEventListener('kairos:chat-side-panel', onPanel);
  const onTasks = () => { toggle.classList.toggle('has-running', (hasFamily() && busy()) || live()); if (shown()) draw(); };
  document.addEventListener('kairos:background-ui', onTasks);
  // What the workspace has read about this chat's changes shows in the Changes section.
  const onCount = () => { if (shown()) draw(); };
  document.addEventListener('kairos:workspace-count', onCount);
  const clock = setInterval(() => { if (shown() && live()) draw(); }, 30000);
  // A turn starting or ending anywhere may be one of this family's: read the family again (once, shortly after).
  const detach = chatStream.subscribeAll(() => {
    const key = chatStream.listInFlight().map(run => `${run.sessionId}:${run.status}:${run.permission ? 1 : 0}`).sort().join('|');
    if (key !== liveKey) { liveKey = key; soon(); }
  });

  // Where it starts: what this device remembers, else wanted on a wide desktop window. It never takes focus by itself.
  isOpen = remembered() ? remembered() === 'open' : window.innerWidth >= OPEN_FROM && !phone();
  if (phone()) isOpen = false;
  side.sync();
  if (!shown()) load();

  // The context chip under the prompt: show the session and bring its Context section into view.
  const revealContext = () => { const node = body.querySelector('[data-rail-section="context"]'); if (!node) return false; node.scrollIntoView({ block: 'nearest' }); return true; };
  return {
    refresh: () => soon(0),
    showContext() {
      if (shown()) { revealContext(); return; }
      contextPending = true; show();
    },

    dispose() {
      disposed = true; clearTimeout(timer); clearTimeout(poll); clearTimeout(watching); clearInterval(clock); detach();
      document.removeEventListener('visibilitychange', onVisible);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('kairos:chat-session', onSession);
      document.removeEventListener('kairos:chat-side-panel', onPanel);
      document.removeEventListener('kairos:background-ui', onTasks);
      document.removeEventListener('kairos:workspace-count', onCount);
      view.remove(); toggle.remove();
    },
  };
}
