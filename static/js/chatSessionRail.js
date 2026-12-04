// The Session Rail (nested chats, 2026-12-02; chat workspace R1, 2026-12-04; like Claude Code's Session Rail). A button
// in every chat's header opens a rail beside the chat (a sheet over it on a phone) with sections for the session:
// Environment (where it runs, the folder, the branch, project, model and permission), Chats in this session (the chat
// that started this one above, the chats it started below, with live status; a running child has its own Stop),
// Connectors and Background tasks. The sections are chatRailSections.js; this file is the shell: the button, the
// column or sheet, the data, and when it is open.
//
// Open or not: remembered on this device. With nothing remembered it is open on a desktop window 1400 px wide or
// more. While a side pane (documents, files, Makes, the workspace) is open on a window under 1500 px it steps aside so
// the pane has room, and comes back when the pane closes; its button always works. David asked for it always there
// (the old button hid on a chat with no family): a chat with no family shows one quiet line in its Chats section.
// A closed rail costs no extra request: it reads the family as before, an open one reads /rail (which carries it).
import { api, el } from './api.js';
import { ICONS } from './icons.js';
import * as chatStream from './chatStream.js';
import { registry } from './chatRailSections.js';

const ICON_FAMILY = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3.5" width="7" height="5" rx="1.2"/><rect x="14" y="10" width="7" height="5" rx="1.2"/><rect x="14" y="17" width="7" height="4.5" rx="1.2"/><path d="M6.5 8.5v11h7.5M6.5 12.5h7.5"/></svg>';
const phone = () => matchMedia('(max-width: 768px)').matches;
const STORE = 'kairos:chat-rail';        // 'open' | 'closed', per device
const OPEN_FROM = 1400;                   // open by default from this window width
const ROOM_FROM = 1500;                   // under this, an open side pane takes the rail's place
const remembered = () => { try { return localStorage.getItem(STORE); } catch { return null; } };
const remember = open => { try { localStorage.setItem(STORE, open ? 'open' : 'closed'); } catch { /* optional */ } };

export function mountSessionRail({ header, host, main, getSessionId, open, tasks = null, openConnectors = null, openSettings = null }) {
  let family = null, data = null, isOpen = false, shown = false, forced = false, disposed = false, request = 0, timer = 0, poll = 0, liveKey = '', expandTasks = false;
  const toggle = el('button', { type: 'button', class: 'chat-pane-icon chat-family-toggle',
    'aria-expanded': 'false', 'aria-controls': 'chat-session-rail', 'aria-label': 'Session rail', title: 'Session rail' });
  toggle.innerHTML = ICON_FAMILY;
  header.insertBefore(toggle, header.querySelector('.chat-pane-toolbar') || header.querySelector('.chat-phone-tools'));

  const heading = el('h2', { id: 'chat-session-rail-title', text: 'Session' });
  const close = el('button', { type: 'button', class: 'csr-close', 'aria-label': 'Close session rail', title: 'Close' });
  close.innerHTML = ICONS.close;
  const body = el('div', { class: 'csr-body' });
  const rail = el('aside', { id: 'chat-session-rail', class: 'chat-session-rail', 'aria-labelledby': 'chat-session-rail-title', hidden: true }, [
    el('header', { class: 'csr-head' }, [el('div', { class: 'csr-heading' }, [heading]), close]), body]);
  const backdrop = el('div', { class: 'chat-session-rail-backdrop', hidden: true });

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
    if (!at || !rail.contains(at)) return null;
    const row = at.closest('.csr-row'), task = at.closest('.csr-task');
    return row ? `.csr-row[data-session-id="${CSS.escape(row.dataset.sessionId)}"] .csr-open`
      : task?.dataset.taskId ? `.csr-task[data-task-id="${CSS.escape(task.dataset.taskId)}"]` : null;
  }

  function draw() {
    const back = focusKey();
    const ctx = { data, family, tasks: tasks?.getItems?.() || [], phone: phone(), expandTasks,
      jump, stop, showMoreTasks: () => { expandTasks = true; draw(); },
      openConnectors: () => { if (phone() || !openConnectors) { leaveSheet(); openSettings?.(); } else openConnectors(); },
      openSettings: () => { leaveSheet(); openSettings?.(); },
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
    toggle.setAttribute('aria-expanded', String(shown));
    toggle.setAttribute('aria-pressed', String(shown));
    if (shown) draw();
    clearTimeout(poll);
    // An approval waiting in the Inbox sends nothing on the live feed: while a child works, look again now and then.
    if (has && busy() && !disposed) poll = setTimeout(load, 5000);
  }

  async function load() {
    const sessionId = getSessionId();
    const ticket = ++request;
    if (!sessionId) { family = null; data = null; paint(); return; }
    const wide = shown;   // an open rail reads /rail, which carries the family: still one request
    const next = await api(`/api/sessions/${encodeURIComponent(sessionId)}/${wide ? 'rail' : 'family'}`, { toast: false }).catch(() => null);
    if (disposed || ticket !== request || getSessionId() !== sessionId) return;
    if (wide) { data = next?.folder ? next : null; family = data?.family?.self ? data.family : null; }
    else { data = null; family = next?.self ? next : null; }   // an older server answers /family with something else: no family
    paint();
  }
  const soon = (wait = 300) => { clearTimeout(timer); timer = setTimeout(load, wait); };

  function place() {
    if (phone()) {
      rail.classList.add('is-sheet'); rail.setAttribute('role', 'dialog'); rail.setAttribute('aria-modal', 'true');
      if (rail.parentNode !== document.body) document.body.append(backdrop, rail);
    } else {
      rail.classList.remove('is-sheet'); rail.setAttribute('role', 'complementary'); rail.removeAttribute('aria-modal');
      backdrop.remove();
      if (rail.previousElementSibling !== main) main.after(rail);
    }
    backdrop.hidden = !shown || !phone();
  }

  // A side pane open on a window under ROOM_FROM wide (or maximized) has the rail's room. Asked for by the button, it opens over the
  // pane's edge instead (is-over) rather than squeezing the pane.
  // A maximized pane has the whole row at any width.
  const tight = () => !phone() && host.classList.contains('has-pane') && (window.innerWidth < ROOM_FROM || host.classList.contains('pane-maximized'));
  const crowded = () => tight() && !forced;
  // A chat with no session yet (Home, a new chat before its first message) has nothing to show: no button, no rail.
  const here = () => !!getSessionId();
  function apply({ focus = false } = {}) {
    toggle.hidden = !here();
    const next = isOpen && !crowded() && here();
    const was = shown;
    shown = next;
    if (shown || was) place();
    rail.classList.toggle('is-over', shown && tight());
    rail.hidden = !shown; host.classList.toggle('has-session-rail', shown);
    toggle.setAttribute('aria-expanded', String(shown)); toggle.setAttribute('aria-pressed', String(shown));
    if (shown && !was) { draw(); load(); if (focus) (body.querySelector('.csr-open:not(.is-here)') || close).focus({ preventScroll: true }); }
    else if (!shown && was) { clearTimeout(poll); load(); }   // back to the cheaper family read
  }
  function show() { isOpen = true; if (!phone()) remember(true); forced = tight(); apply({ focus: true }); }
  function hide(restore = true) {
    if (!isOpen && !shown) return;
    const inside = rail.contains(document.activeElement);
    isOpen = false; forced = false; if (!phone()) remember(false);
    apply();
    if (restore || inside) toggle.focus({ preventScroll: true });
  }
  // Leaving a phone sheet for something else (a chat, a task, Settings) closes it without forgetting the choice.
  function leaveSheet() { if (phone() && shown) { isOpen = false; apply(); } }

  function jump(id) { leaveSheet(); open(id); }

  async function stop(id) {
    await api('/api/chat/live/stop', { method: 'POST', body: JSON.stringify({ session_id: id }) }).catch(() => null);
    soon(150);
  }

  const onKey = event => {
    if (!shown || !rail.contains(document.activeElement)) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); hide(true); return; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const rows = [...rail.querySelectorAll('.csr-open:not(.is-here)')];
      const at = rows.indexOf(document.activeElement);
      if (at < 0 || !rows.length) return;
      event.preventDefault();
      rows[(at + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length].focus();
    }
    if (event.key === 'Tab' && rail.classList.contains('is-sheet')) {
      // The sheet keeps Tab inside it, like the app's other sheets.
      const stops = [...rail.querySelectorAll('button:not([disabled])')].filter(node => node.getClientRects().length);
      if (!stops.length) return;
      const first = stops[0], last = stops[stops.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  };

  toggle.hidden = true;
  toggle.addEventListener('click', () => (shown ? hide(true) : show()));
  close.addEventListener('click', () => hide(true));
  backdrop.addEventListener('click', () => hide(true));
  document.addEventListener('keydown', onKey, true);
  // Another chat opened: read its rail (it stays open and follows the chat).
  const onSession = () => { apply(); soon(0); };
  document.addEventListener('kairos:chat-session', onSession);
  // Window width and side panes decide whether there is room; background tasks and the clock redraw their section.
  const layout = () => { if (!host.classList.contains('has-pane')) forced = false; apply(); };
  window.addEventListener('resize', layout);
  const classes = new MutationObserver(layout);
  classes.observe(host, { attributes: true, attributeFilter: ['class'] });
  const onTasks = () => { toggle.classList.toggle('has-running', (hasFamily() && busy()) || live()); if (shown) draw(); };
  document.addEventListener('kairos:background-ui', onTasks);
  const clock = setInterval(() => { if (shown && live()) draw(); }, 30000);
  // A turn starting or ending anywhere may be one of this family's: read the family again (once, shortly after).
  const detach = chatStream.subscribeAll(() => {
    const key = chatStream.listInFlight().map(run => `${run.sessionId}:${run.status}:${run.permission ? 1 : 0}`).sort().join('|');
    if (key !== liveKey) { liveKey = key; soon(); }
  });

  // Where it starts: what this device remembers, else open on a wide desktop window. It never takes focus by itself.
  isOpen = remembered() ? remembered() === 'open' : window.innerWidth >= OPEN_FROM && !phone();
  if (phone()) isOpen = false;
  apply();
  if (!shown) load();

  return {
    refresh: () => soon(0),
    dispose() {
      disposed = true; clearTimeout(timer); clearTimeout(poll); clearTimeout(watching); clearInterval(clock); detach(); classes.disconnect();
      document.removeEventListener('visibilitychange', onVisible);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('kairos:chat-session', onSession);
      document.removeEventListener('kairos:background-ui', onTasks);
      window.removeEventListener('resize', layout);
      host.classList.remove('has-session-rail');
      toggle.remove(); rail.remove(); backdrop.remove();
    },
  };
}
