// The pages under More on Kip's designed page (2.4.0, Designs/Kip "Under More", host feature kip_page). Each opens as a right side card:
//   Tasks     Open (who has it, how long, and its state: Ready for review, Needs input, Working, Failed) and Done today; a row opens the
//             piece of work in the same card, with Back to Tasks. /api/front-desk/work.
//   Make      the things Kip made, with kind and date; a row opens it. /api/front-desk/make.
//   Inbox     every notice in one list, with All, Needs you, Reminders, Ideas; unread ones have the gold tile. /api/front-desk/notices
//             (host feature kip_notices; without it the card says the Inbox is not on yet).
//   Routines  each with its schedule and a switch; New routine. /api/bot-routines.
//   Computer  (Its computer) the screen, what it is doing with Take over and Stop, and what it may use. /api/bot-workbench/{id}.
// Styles: ../css/kip-page.css. The pure half is kipPageModel.js (taskRows, makeRows).
import { h } from './botsUi.js';
import { icon } from './botsIcons.js';
import { KIND_ICONS } from './kipPage.js';
import { taskRows, makeRows, NOTICE_FILTERS } from './kipPageModel.js';

const sharedApi = async (...args) => (await import('./api.js')).api(...args);
const glyph = name => { const span = h('span', { class: 'km-icon', 'aria-hidden': 'true' }); span.innerHTML = KIND_ICONS[name] || ''; return span; };
const lead = name => h('span', { class: 'km-icon', 'aria-hidden': 'true' }, [icon(name, { size: 15 })]);
const row = ({ title, detail, tail = '', tailKind = '', leadNode = null, onClick = null, attrs = {} }) => {
  const parts = [leadNode, h('span', { class: 'km-text' }, [h('span', { class: 'km-title', text: title }), detail ? h('span', { class: 'km-detail', text: detail }) : null]),
    tail ? h('span', { class: `km-tail${tailKind ? ` is-${tailKind}` : ''}`, text: tail }) : null];
  return onClick ? h('button', { type: 'button', class: 'km-row is-action', onclick: onClick, ...attrs }, parts) : h('div', { class: 'km-row', ...attrs }, parts);
};
const put = (node, ...children) => node.replaceChildren(...children.filter(Boolean));
const head = text => h('p', { class: 'km-head', text });
const quiet = text => h('p', { class: 'km-empty', text });
const failed = error => String(error?.message || '').replace(/^\d+:\s*/, '') || 'This could not load. Try again.';

// -- Tasks -----------------------------------------------------------------------------------------------------------------------------------
export function drawTasks(body, { api = sharedApi, kipName = () => 'Kip', openWork, now = () => Date.now() / 1000 } = {}) {
  let disposed = false, timer = 0, earlier = false;
  const paint = work => {
    const { open, done, older } = taskRows(work, kipName(), now());
    const shown = earlier ? [...done, ...older] : done;
    put(body, 
      head('Open'), ...(open.length ? open.map(item => row({ title: item.title, detail: item.detail, tail: item.state, tailKind: item.tone, leadNode: lead(item.bot ? 'users' : 'sparkles'),
        onClick: event => openWork?.(item.id, event.currentTarget), attrs: { 'data-task-id': item.id } })) : [quiet('Nothing open.')]),
      head(earlier ? 'Done' : 'Done today'), ...(shown.length ? shown.map(item => row({ title: item.title, detail: item.detail, tail: 'Resolved', leadNode: lead('check'),
        onClick: event => openWork?.(item.id, event.currentTarget), attrs: { 'data-task-id': item.id } })) : [quiet('Nothing finished today.')]),
      older.length && !earlier ? h('button', { type: 'button', class: 'km-more', text: 'Show earlier', onclick: () => { earlier = true; paint(work); } }) : null);
  };
  const load = async () => {
    clearTimeout(timer);
    try { const work = await api('/api/front-desk/work', { cache: 'no-store', toast: false }); if (!disposed) paint(work); }
    catch (error) { if (!disposed) put(body, quiet(failed(error))); }
    if (!disposed) timer = setTimeout(load, 15000);
  };
  put(body, quiet('Loading'));
  load();
  return { dispose() { disposed = true; clearTimeout(timer); } };
}

// -- Make ------------------------------------------------------------------------------------------------------------------------------------
export function drawMake(body, { api = sharedApi, navigate, now = () => Date.now() / 1000 } = {}) {
  let disposed = false, all = false;
  const KIND_ICON = { design: 'image', slides: 'layout-grid', website: 'globe', files: 'file-text', document: 'file-text', image: 'image', table: 'layout-grid' };
  const paint = data => {
    const items = makeRows(data, now());
    const shown = all ? items : items.slice(0, 6);
    put(body, ...(shown.length ? shown.map(item => row({ title: item.title, detail: item.detail, leadNode: lead(KIND_ICON[item.kind] || 'file-text'),
      onClick: item.open ? () => navigate?.(item.open.tab, item.open) : null, attrs: { 'data-make-id': item.id } })) : [quiet('Nothing made yet. Ask for a document, a page or a picture.')]),
      !all && items.length > shown.length ? h('button', { type: 'button', class: 'km-more', text: `Show all ${items.length}`, onclick: () => { all = true; paint(data); } }) : null);
  };
  put(body, quiet('Loading'));
  api('/api/front-desk/make', { cache: 'no-store', toast: false }).then(data => { if (!disposed) paint(data); }, error => { if (!disposed) put(body, quiet(failed(error))); });
  return { dispose() { disposed = true; } };
}

// -- Inbox -----------------------------------------------------------------------------------------------------------------------------------
export function drawInbox(body, { api = sharedApi, onPick } = {}) {
  let disposed = false, filter = 'all', all = false, data = null;
  const filters = h('div', { class: 'km-filters', role: 'radiogroup', 'aria-label': 'Show' });
  const list = h('div', { class: 'km-list' });
  put(body, filters, list);
  const paint = () => {
    put(filters, ...NOTICE_FILTERS.map(([id, label]) => h('button', { type: 'button', role: 'radio', class: `km-filter${filter === id ? ' is-on' : ''}`, 'aria-checked': String(filter === id),
      text: label, onclick: () => { filter = id; all = false; load(); } })));
    const notices = data?.notices || [];
    const shown = all ? notices : notices.slice(0, 8);
    put(list, ...(shown.length ? shown.map(item => row({ title: item.title || item.label, detail: [item.label, item.time_label].filter(Boolean).join(' · '),
      leadNode: h('span', { class: `km-tile${item.unread ? ' is-unread' : ''}`, 'aria-hidden': 'true' }, [glyph(item.kind)]),
      onClick: () => onPick?.(item), attrs: { 'data-key': item.key, 'data-unread': String(!!item.unread), 'aria-label': `${item.title || item.label}, ${item.label}${item.unread ? ', unread' : ''}` } }))
      : [quiet(filter === 'all' ? 'No notices yet.' : 'None here.')]),
      !all && notices.length > shown.length ? h('button', { type: 'button', class: 'km-more', text: 'Show earlier', onclick: () => { all = true; paint(); } }) : null);
  };
  const load = async () => {
    try { data = await api(`/api/front-desk/notices?filter=${encodeURIComponent(filter)}`, { cache: 'no-store', toast: false }); }
    catch (error) { data = null; if (!disposed) { put(list, quiet(/^404\b/.test(String(error?.message)) ? 'The Inbox is not on yet.' : failed(error))); put(filters, ); } return; }
    if (!disposed) paint();
  };
  put(list, quiet('Loading'));
  load();
  return { dispose() { disposed = true; }, refresh: load };
}

// -- Routines --------------------------------------------------------------------------------------------------------------------------------
export function drawRoutines(body, { api = sharedApi, agentId } = {}) {
  let disposed = false, routines = [], problem = '';
  const editor = (routine, opener) => import('./botsAutomationEditor.js').then(m => m.openRoutineEditor({ id: routine?.id || '', agentId: agentId(), routine: routine?.raw || null, opener, onSaved: load }));
  const paint = async () => {
    const model = await import('./botsAutomationModel.js');
    if (disposed) return;
    put(body, ...routines.map(item => {
      const line = item.schedule ? model.describeSchedule(item.schedule) : '';
      const toggle = h('button', { type: 'button', role: 'switch', class: 'sp-switch', 'aria-checked': String(!!item.enabled), 'aria-label': `${item.name}, ${item.enabled ? 'on' : 'off'}`,
        onclick: async () => {
          toggle.disabled = true;
          try { await api(`/api/bot-routines/${encodeURIComponent(item.id)}`, { method: 'PATCH', body: JSON.stringify({ enabled: !item.enabled, expected_revision: String(item.revision) }), toast: false }); }
          catch (error) { problem = failed(error); }
          load();
        } });
      return h('div', { class: 'km-row', 'data-routine-id': item.id }, [
        h('button', { type: 'button', class: 'km-text km-link', onclick: event => editor(item, event.currentTarget) }, [h('span', { class: 'km-title', text: item.name }), line ? h('span', { class: 'km-detail', text: line }) : null]), toggle]);
    }), routines.length ? null : quiet('No routines yet.'), problem ? h('p', { class: 'km-empty is-error', role: 'alert', text: problem }) : null,
    h('button', { type: 'button', class: 'km-new', onclick: event => editor(null, event.currentTarget) }, [icon('plus', { size: 15 }), h('span', { text: 'New routine' })]));
  };
  async function load() {
    try {
      const [data, model] = await Promise.all([api(`/api/bot-routines?bot_id=${encodeURIComponent(agentId())}`, { cache: 'no-store', toast: false }), import('./botsAutomationModel.js')]);
      routines = (Array.isArray(data) ? data : data?.routines || []).map(raw => ({ ...(model.normalizeRoutine(raw) || {}), raw })).filter(item => item.id);
    } catch (error) { problem = failed(error); }
    if (!disposed) paint();
  }
  put(body, quiet('Loading'));
  load();
  return { dispose() { disposed = true; } };
}

// Kip's computer (Designs/Kip "Kip's computer", from More): the screen it works on, what it is doing with Take over and Stop, and what it
// may use: its own browser (a switch) and where it works (Let it choose, Computer, Browser, Off). The same routes as the bot workbench
// (/api/bot-workbench/{id}/status, /computer/control, /computer/sleep, /browser; the place is the agent's own, PATCH /api/agents/{id}).
const COMPUTER_STATE = { busy: 'Working', taken: 'You have it', ready: 'Ready', browser_only: 'Working in its browser', starting: 'Starting',
  asleep: 'Asleep', off: 'Off', image_needed: 'Not prepared', docker_missing: 'Not ready', error: 'Could not start' };
const STOP_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
export function drawComputer(body, { api = sharedApi, agentId, threadId = () => '', kipName = () => 'Kip' } = {}) {
  let disposed = false, timer = 0, screen = null, lease = null, status = null, places = [], problem = '', busy = false;
  const base = () => `/api/bot-workbench/${encodeURIComponent(agentId())}`;
  const query = () => (threadId() ? `?thread_id=${encodeURIComponent(threadId())}` : '');
  const frame = h('div', { class: 'kx-screen' });
  const live = h('div', { class: 'kx-live' });
  const act = async (path, payload) => {
    if (busy) return; busy = true; problem = '';
    try {
      const result = await api(base() + path + (path === '/computer/start' ? query() : ''), { method: path === '/browser' ? 'PUT' : 'POST', body: payload ? JSON.stringify(payload) : undefined, toast: false });
      if (payload?.action === 'take') lease = result?.lease_id || null;
      if (payload?.action === 'release') lease = null;
    } catch (error) { problem = failed(error); }
    busy = false; load();
  };
  const setPlace = async value => {
    problem = '';
    try { await api(`/api/agents/${encodeURIComponent(agentId())}`, { method: 'PATCH', body: JSON.stringify({ place: value }), toast: false }); }
    catch (error) { problem = failed(error); }
    load();
  };
  const paint = () => {
    if (!status) return;
    const running = !!status.computer?.running;
    if (running) {
      if (!screen) import('./computerPanel.js').then(({ mountComputerPanel }) => {
        if (disposed || screen || !status?.computer?.running) return;
        screen = mountComputerPanel(live, `agent:${agentId()}`, status.computer);
      });
      else screen.update(status.computer);
    } else if (screen) { screen.dispose(); screen = null; live.replaceChildren(); }
    const caption = status.computer?.title || status.message || '';
    frame.replaceChildren(h('span', { class: 'kx-dots', 'aria-hidden': 'true' }, [h('span'), h('span'), h('span')]), running ? live : h('span', { class: 'kx-caption', text: caption }));
    const phase = status.phase;
    const primary = phase === 'taken' ? { text: 'Hand back', run: () => act('/computer/control', { action: 'release', lease_id: lease }) }
      : ['busy', 'ready', 'browser_only'].includes(phase) ? { text: 'Take over', run: () => act('/computer/control', { action: 'take' }) }
      : ['asleep', 'error'].includes(phase) ? { text: phase === 'error' ? 'Try again' : 'Start', run: () => act('/computer/start') }
      : ['docker_missing', 'image_needed'].includes(phase) ? { text: 'Open Settings', run: () => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'settings', section: 'computer-use' } })) }
      : null;
    const stop = running ? h('button', { type: 'button', class: 'kx-btn', onclick: () => act('/computer/sleep') }) : null;
    if (stop) stop.innerHTML = `${STOP_SVG}<span>Stop</span>`;
    const browserOn = status.browser?.enabled !== false;
    const toggle = h('button', { type: 'button', role: 'switch', class: 'sp-switch', 'aria-checked': String(browserOn), 'aria-label': `${kipName()}'s browser, ${browserOn ? 'on' : 'off'}`,
      onclick: () => act('/browser', { enabled: !browserOn }) });
    const current = places.find(place => place.id === status.place?.effective) || places[0];
    const where = h('button', { type: 'button', class: 'kx-pill', 'aria-haspopup': 'menu', text: current?.label || 'Let it choose',
      onclick: event => import('./botsUi.js').then(({ openMenu }) => openMenu(event.currentTarget, places.map(place => ({ label: place.label, disabled: !place.available,
        checked: place.id === status.place?.effective, onSelect: () => setPlace(place.id) })), { align: 'end' })) });
    put(body, h('div', { class: 'kx-card' }, [frame,
      h('div', { class: 'kx-now' }, [h('span', { class: 'km-text' }, [h('span', { class: 'km-title', text: COMPUTER_STATE[phase] || 'Computer' }), h('span', { class: 'km-detail', text: status.message || '' })]),
        primary ? h('button', { type: 'button', class: 'kx-btn', text: primary.text, onclick: primary.run }) : null, stop]),
      problem ? h('p', { class: 'km-empty is-error', role: 'alert', text: problem }) : null,
      head('It may use'),
      h('div', { class: 'km-row' }, [h('span', { class: 'km-text' }, [h('span', { class: 'km-title', text: `${kipName()}'s browser` }), h('span', { class: 'km-detail', text: 'Its own window, signed in as you allow' })]), toggle]),
      h('div', { class: 'km-row' }, [h('span', { class: 'km-text' }, [h('span', { class: 'km-title', text: 'This computer' }), h('span', { class: 'km-detail', text: 'Where it clicks and types' })]), where])]));
  };
  async function load() {
    clearTimeout(timer);
    try {
      [status, places] = await Promise.all([api(base() + '/status' + query(), { cache: 'no-store', toast: false }), api(base() + '/places', { cache: 'no-store', toast: false }).catch(() => places)]);
      if (status?.computer?.taken_over && status.computer.lease_id) lease = status.computer.lease_id;
    } catch (error) { if (!status) { if (!disposed) put(body, quiet(failed(error))); } else problem = failed(error); }
    if (disposed) return;
    paint();
    const phase = status?.phase;
    timer = setTimeout(load, ['starting', 'taken', 'busy'].includes(phase) ? 1000 : ['ready', 'browser_only'].includes(phase) ? 4000 : 30000);
  }
  put(body, quiet('Loading'));
  load();
  return { dispose() { disposed = true; clearTimeout(timer); screen?.dispose(); } };
}
