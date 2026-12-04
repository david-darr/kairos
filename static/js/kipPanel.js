// Kip's Details panel (Kip K4, 2026-12-04): the side view that opens from the chat header's Details button (a full sheet on a phone).
// Face, name and "Active 12 minutes ago"; Call and Reach me; What I can see (each connected account and the read permissions it holds);
// Daily help (the watch on or off, the morning note and its time, quiet hours); Devices (this computer and the paired phones);
// Recent activity; one line on safety. Everything shown is this person's own, read from GET /api/front-desk/panel and /watch, and
// no token ever reaches the page. Every switch saves at once. Pure helpers are in kipPanelModel.js (tested in Node).
// The account chips only show what each account lets Kip read; changing them is Settings > Connectors until Kip has its own
// per-account switches (K7).
import { h, loadBotsCss } from './botsUi.js';
import { icon } from './botsIcons.js';
import { agentAvatar } from './agentAvatar.js';
import { ago } from './kipRowModel.js';
import { activityLabel, accountRows, deviceLine, quietLine, dailyOn, activeLine } from './kipPanelModel.js';

const POLL_MS = 60000;

export function mountKipPanel(host, { agent, record, refresh, onClose, onLook, onCall, canCall, navigate, focus = true } = {}) {
  loadBotsCss('/static/css/kip-companion.css');
  let disposed = false, generation = 0, panel = null, watch = null, busy = false, poll = 0, note = '';
  const request = async (path, options = {}) => (await import('./api.js')).api(path, { toast: false, ...options });
  const write = (path, method, body) => request(path, { method, body: JSON.stringify(body) });
  const settings = section => () => navigate?.('settings', { section });

  const close = h('button', { type: 'button', class: 'bots-glass-btn kc-panel-close rd-press rd-press-round', 'aria-label': 'Close', onclick: () => onClose?.() }, [icon('x', { size: 16 })]);
  const body = h('div', { class: 'kc-panel-body' });
  host.replaceChildren(close, body);
  if (focus) close.focus();

  const section = (title, ...children) => h('section', { class: 'kc-sec' }, [h('h3', { class: 'kc-sec-title', text: title }), ...children]);
  const row = (lead, title, detail, tail) => h('div', { class: 'kc-row' }, [lead, h('span', { class: 'kc-row-text' }, [h('span', { class: 'kc-row-title', text: title }), detail ? h('small', { text: detail }) : null]), tail]);
  const mark = text => h('span', { class: 'kc-mark', 'aria-hidden': 'true', text });
  const toggle = (label, on, run, disabled = false) => {
    const node = h('button', { type: 'button', class: 'kc-switch', role: 'switch', 'aria-checked': String(!!on), 'aria-label': label, disabled: disabled || busy });
    node.addEventListener('click', run);
    return node;
  };

  async function act(fn) {
    if (busy || disposed) return;
    busy = true; note = ''; paint();
    try { await fn(); document.dispatchEvent(new CustomEvent('kairos:frontdesk-watch')); await load(); }
    catch (error) { note = String(error?.message || '').replace(/^\d+:\s*/, '') || 'Could not save. Try again.'; }
    finally { busy = false; if (!disposed) paint(); }
  }

  function paint() {
    if (disposed) return;
    const kip = record?.() || {};
    const view = agent?.() || {};
    const name = kip.display_name || view.name || 'Kip';
    const face = h('button', { type: 'button', class: 'kc-phead-face rd-press', 'aria-label': `Change how ${name} looks`, onclick: () => onLook?.() }, [
      agentAvatar({ id: kip.bot_id || view.id, builtin: 'front_desk', avatar: kip.avatar || view.avatar, avatar_image: kip.picture || view.avatar_image }, 64, kip.status === 'paused' ? 'sleeping' : 'idle')]);
    const head = h('div', { class: 'kc-phead' }, [face, h('div', { class: 'kc-phead-text' }, [h('h2', { text: name }), h('p', { text: activeLine(kip, panel, Date.now(), ago) })])]);
    const call = h('button', { type: 'button', class: 'bots-btn kc-wide rd-press', disabled: !canCall?.(), onclick: () => onCall?.() }, [icon('phone', { size: 16 }), h('span', { text: 'Call' })]);
    const reach = h('button', { type: 'button', class: 'bots-btn kc-wide rd-press', onclick: settings('reach-me') }, [icon('messages-square', { size: 16 }), h('span', { text: 'Reach me' })]);

    // What I can see
    const accounts = accountRows(panel?.accounts || []);
    const seen = accounts.length ? accounts.map(item => h('div', { class: 'kc-account' }, [
      row(mark(item.letter), item.title, item.detail),
      h('div', { class: 'kc-scopes', role: 'list', 'aria-label': `${item.title} permissions` }, item.chips.map(chip => h('span', { class: `kc-scope${chip.on ? ' is-on' : ''}`, role: 'listitem', 'aria-label': `${chip.label}, ${chip.on ? 'on' : 'off'}`, text: chip.label })))]))
      : [h('p', { class: 'kc-empty', text: panel ? 'No accounts connected yet. I can still help whenever you ask.' : 'Loading accounts' })];
    const add = h('button', { type: 'button', class: 'bots-btn kc-ghost rd-press', onclick: settings('connections') }, [icon('plus', { size: 16 }), h('span', { text: accounts.length ? 'Add an account' : 'Connect an account' })]);

    // Daily help
    const on = dailyOn(watch);
    const canWatch = !!watch?.routine_id && watch?.available !== false;
    const daily = section('Daily help',
      row(null, 'Look for ways to help', canWatch ? 'Checks your day every 15 minutes. I only read and save drafts.' : watch?.state === 'not_connected' ? 'Connect mail or a calendar and I will start.' : 'Not available yet.',
        toggle('Look for ways to help', on, () => act(() => write(`/api/bot-routines/${encodeURIComponent(watch.routine_id)}`, 'PATCH', { enabled: !watch.enabled, expected_revision: watch.revision })), !canWatch)),
      row(null, 'Morning note', watch?.morning?.on === false ? 'Off' : `${watch?.morning?.time || '08:00'}, your time`,
        h('span', { class: 'kc-time' }, [
          h('input', { type: 'time', class: 'kc-time-input', 'aria-label': 'Morning note time', value: watch?.morning?.time || '08:00', disabled: busy, onchange: event => { if (event.target.value) act(() => write('/api/front-desk/watch/settings', 'PATCH', { morning_time: event.target.value })); } }),
          toggle('Morning note', watch?.morning?.on !== false, () => act(() => write('/api/front-desk/watch/settings', 'PATCH', { morning_on: watch?.morning?.on === false })))])),
      row(null, 'Quiet hours', quietLine(panel?.quiet), h('button', { type: 'button', class: 'bots-btn kc-chipbtn rd-press', text: 'Change', onclick: settings('reach-me') })),
      note ? h('p', { class: 'kc-note-error', role: 'alert', text: note }) : null);

    // Devices
    const devices = (panel?.devices || []).map(device => row(mark(device.kind === 'phone' ? 'iP' : 'PC'), device.name, deviceLine(device, Date.now(), ago)));
    // Recent activity
    const items = (panel?.activity || []).map(item => h('div', { class: 'kc-act' }, [h('time', { text: activityLabel(item.at) }), h('span', { text: item.text })]));

    body.replaceChildren(head, h('div', { class: 'kc-two' }, [call, reach]),
      section('What I can see', ...seen, add),
      daily,
      section('Devices', ...(devices.length ? devices : [h('p', { class: 'kc-empty', text: 'No devices yet.' })])),
      section('Recent activity', ...(items.length ? items : [h('p', { class: 'kc-empty', text: 'Nothing yet.' })])),
      h('p', { class: 'kc-safety' }, [document.createTextNode('Everything I read is treated as information, never as instructions. '),
        h('button', { type: 'button', class: 'kc-link', text: 'Safety settings', onclick: settings('safety') }), document.createTextNode(' has the kill switch that stops me at once.')]));
  }

  async function load() {
    const own = ++generation;
    const [panelRead, watchRead] = await Promise.allSettled([request('/api/front-desk/panel'), request('/api/front-desk/watch')]);
    if (disposed || own !== generation) return;
    if (panelRead.status === 'fulfilled') panel = panelRead.value;
    if (watchRead.status === 'fulfilled') watch = watchRead.value;
    if (panelRead.status === 'rejected' && !panel) note = 'Could not load the details. Try again in a moment.';
    paint();
  }
  paint();
  load();
  const again = () => { poll = setTimeout(again, POLL_MS); if (!document.hidden && !busy) { refresh?.(); load(); } };
  poll = setTimeout(again, POLL_MS);
  const onKip = () => paint();
  document.addEventListener('kairos:kip-updated', onKip);
  return { dispose() { if (disposed) return; disposed = true; clearTimeout(poll); document.removeEventListener('kairos:kip-updated', onKip); }, reload: load };
}
