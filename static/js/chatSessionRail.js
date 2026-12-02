// The Session Rail (nested chats, 2026-12-02; like Claude Code's Session Rail). A button in the chat header opens a
// narrow rail beside the chat with this chat's family: the chat that started it above, the chats it started below,
// each with its live status (working, waiting on you, done, failed, stopped) and its last line. A row opens that
// chat; a running child has its own Stop. On a phone the rail is a sheet over the chat.
//
// The button is hidden while a chat has no family (David asked "hidden or quiet; say why"): most chats never start
// another, and a button that opens an empty rail would sit in every header for nothing. It appears the moment a
// chat has a parent or a child, with a dot while one of its children is working.
import { api, el } from './api.js';
import { ICONS } from './icons.js';
import * as chatStream from './chatStream.js';

const ICON_FAMILY = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3.5" width="7" height="5" rx="1.2"/><rect x="14" y="10" width="7" height="5" rx="1.2"/><rect x="14" y="17" width="7" height="4.5" rx="1.2"/><path d="M6.5 8.5v11h7.5M6.5 12.5h7.5"/></svg>';
const LABEL = { working: 'Working', waiting: 'Waiting on you', done: 'Done', failed: 'Failed', stopped: 'Stopped', idle: 'Not started' };
const phone = () => matchMedia('(max-width: 768px)').matches;

export function mountSessionRail({ header, host, main, getSessionId, open }) {
  let family = null, isOpen = false, disposed = false, request = 0, timer = 0, poll = 0, liveKey = '';
  const toggle = el('button', { type: 'button', class: 'chat-pane-icon chat-family-toggle', hidden: true,
    'aria-expanded': 'false', 'aria-controls': 'chat-session-rail', 'aria-label': 'Session family', title: 'Session family' });
  toggle.innerHTML = ICON_FAMILY;
  header.insertBefore(toggle, header.querySelector('.chat-pane-toolbar') || header.querySelector('.chat-phone-tools'));

  const heading = el('h2', { id: 'chat-session-rail-title', text: 'Session family' });
  const level = el('span', { class: 'csr-level' });
  const close = el('button', { type: 'button', class: 'csr-close', 'aria-label': 'Close session family', title: 'Close' });
  close.innerHTML = ICONS.close;
  const body = el('div', { class: 'csr-body' });
  const rail = el('aside', { id: 'chat-session-rail', class: 'chat-session-rail', 'aria-labelledby': 'chat-session-rail-title', hidden: true }, [
    el('header', { class: 'csr-head' }, [el('div', { class: 'csr-heading' }, [heading, level]), close]), body]);
  const backdrop = el('div', { class: 'chat-session-rail-backdrop', hidden: true });

  function row(node, { current = false, depth = 0 } = {}) {
    const status = node.status || 'idle';
    const line = node.line || '';
    const copy = el('span', { class: 'csr-copy' }, [
      el('span', { class: 'csr-title', text: node.title || 'Chat' }),
      el('span', { class: 'csr-state' }, [el('span', { class: `csr-dot is-${status}`, 'aria-hidden': 'true' }), el('span', { text: LABEL[status] || status })]),
      line ? el('span', { class: 'csr-line', text: line }) : null]);
    const item = el('div', { class: `csr-row${current ? ' is-current' : ''}`, role: 'listitem', 'data-session-id': node.id, 'data-status': status });
    item.style.setProperty('--csr-depth', String(depth));
    if (current) item.append(el('div', { class: 'csr-open is-here', 'aria-current': 'page' }, [copy]));
    else item.append(el('button', { type: 'button', class: 'csr-open', 'aria-label': `Open ${node.title || 'chat'}: ${LABEL[status] || status}${line ? `. ${line}` : ''}`,
      onclick: () => jump(node.id) }, [copy]));
    if (!current && (status === 'working' || status === 'waiting')) {
      item.append(el('button', { type: 'button', class: 'csr-stop', text: 'Stop', 'aria-label': `Stop ${node.title || 'chat'}`,
        onclick: () => stop(node.id) }));
    }
    return item;
  }

  function section(label, nodes) {
    return el('section', { class: 'csr-section' }, [el('h3', { class: 'csr-label', text: label }), el('div', { class: 'csr-list', role: 'list' }, nodes)]);
  }

  function draw() {
    if (!family) { body.replaceChildren(); return; }
    const focused = document.activeElement?.closest?.('.csr-row')?.dataset.sessionId;
    const below = [];
    const walk = (node, depth) => { for (const child of node.children || []) { below.push(row(child, { depth })); walk(child, depth + 1); } };
    walk(family.self, 0);
    level.textContent = `Level ${family.level} of ${family.max_depth}`;
    body.replaceChildren(...[
      family.parent ? section('Started by', [row(family.parent)]) : null,
      section('This chat', [row(family.self, { current: true })]),
      section('Started here', below.length ? below : [el('p', { class: 'csr-empty', text: 'Nothing started from this chat yet.' })]),
    ].filter(Boolean));
    if (focused) body.querySelector(`.csr-row[data-session-id="${CSS.escape(focused)}"] .csr-open`)?.focus({ preventScroll: true });
  }

  const busy = () => {
    const nodes = [];
    const walk = node => { for (const child of node?.children || []) { nodes.push(child); walk(child); } };
    walk(family?.self);
    return nodes.some(node => node.status === 'working' || node.status === 'waiting');
  };

  // A chat in a family that is open here says so, so a turn its family starts asks here, not in the Inbox
  // (core/chat_watch.py). Only while the window is visible.
  let watching = 0, watched = null;
  const watch = () => {
    clearTimeout(watching);
    const sessionId = getSessionId();
    if (disposed || !sessionId || !family || document.visibilityState === 'hidden') return;
    watched = sessionId;
    api('/api/chat/live/watch', { method: 'POST', toast: false, body: JSON.stringify({ session_id: sessionId }) }).catch(() => null);
    watching = setTimeout(watch, 15000);
  };
  const onVisible = () => { if (document.visibilityState === 'visible') watch(); };
  document.addEventListener('visibilitychange', onVisible);

  function paint() {
    const has = !!(family && (family.parent || family.self.children?.length));
    if (has && watched !== getSessionId()) watch();
    if (!has) { clearTimeout(watching); watching = 0; watched = null; }
    toggle.hidden = !has;
    toggle.classList.toggle('has-running', has && busy());
    toggle.setAttribute('aria-expanded', String(isOpen));
    toggle.setAttribute('aria-pressed', String(isOpen));
    if (!has && isOpen) hide(false);
    if (isOpen) draw();
    clearTimeout(poll);
    // An approval waiting in the Inbox sends nothing on the live feed: while a child works, look again now and then.
    if (has && busy() && !disposed) poll = setTimeout(load, 5000);
  }

  async function load() {
    const sessionId = getSessionId();
    const ticket = ++request;
    if (!sessionId) { family = null; paint(); return; }
    const next = await api(`/api/sessions/${encodeURIComponent(sessionId)}/family`, { toast: false }).catch(() => null);
    if (disposed || ticket !== request || getSessionId() !== sessionId) return;
    family = next?.self ? next : null;   // an older server answers this route with something else: no family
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
    backdrop.hidden = !isOpen || !phone();
  }

  function show() {
    isOpen = true; place(); rail.hidden = false; host.classList.add('has-session-rail');
    paint(); load();
    (body.querySelector('.csr-open:not(.is-here)') || close).focus({ preventScroll: true });
  }
  function hide(restore = true) {
    if (!isOpen) return;
    const inside = rail.contains(document.activeElement);
    isOpen = false; rail.hidden = true; backdrop.hidden = true; host.classList.remove('has-session-rail');
    toggle.setAttribute('aria-expanded', 'false'); toggle.setAttribute('aria-pressed', 'false');
    if ((restore || inside) && !toggle.hidden) toggle.focus({ preventScroll: true });
  }

  function jump(id) {
    if (phone()) hide(false);
    open(id);
  }

  async function stop(id) {
    await api('/api/chat/live/stop', { method: 'POST', body: JSON.stringify({ session_id: id }) }).catch(() => null);
    soon(150);
  }

  const onKey = event => {
    if (!isOpen || !rail.contains(document.activeElement)) return;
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

  toggle.addEventListener('click', () => (isOpen ? hide(true) : show()));
  close.addEventListener('click', () => hide(true));
  backdrop.addEventListener('click', () => hide(true));
  document.addEventListener('keydown', onKey, true);
  // Another chat opened: read its family (the rail stays open and follows it, unless that chat has none).
  const onSession = () => soon(0);
  document.addEventListener('kairos:chat-session', onSession);
  const width = matchMedia('(max-width: 768px)');
  const onWidth = () => { if (isOpen) place(); };
  width.addEventListener('change', onWidth);
  // A turn starting or ending anywhere may be one of this family's: read the family again (once, shortly after).
  const detach = chatStream.subscribeAll(() => {
    const key = chatStream.listInFlight().map(run => `${run.sessionId}:${run.status}:${run.permission ? 1 : 0}`).sort().join('|');
    if (key !== liveKey) { liveKey = key; soon(); }
  });
  load();

  return {
    refresh: () => soon(0),
    dispose() {
      disposed = true; clearTimeout(timer); clearTimeout(poll); clearTimeout(watching); detach();
      document.removeEventListener('visibilitychange', onVisible);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('kairos:chat-session', onSession);
      width.removeEventListener('change', onWidth);
      host.classList.remove('has-session-rail');
      toggle.remove(); rail.remove(); backdrop.remove();
    },
  };
}
