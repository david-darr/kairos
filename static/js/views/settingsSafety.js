import { api, el, toast } from '../api.js';
import { group, row, note, pill, toggle, empty } from '../settingsKit.js';
import { SAFETY_CHANGED } from '../safetyBanner.js';
import { renderSendSafety } from './settingsSendSafety.js';

// Settings > General > Safety (field-report list, item 41, 2026-12-02; core/safety_controls.py): the kill switch and the
// blocked-recipient list for this account, and for an admin the same two for every account on this Kairos.

const errorText = (error) => String((error && error.message) || 'That could not be saved.').replace(/^\d+: /, '');
const when = (at) => new Date(at * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function blockedEditor(entries, scope, save) {
  const input = el('input', { type: 'text', class: 'safety-blocked-input', placeholder: 'name@example.com or @example.com',
    'aria-label': scope === 'all' ? 'Add an address or domain for every account' : 'Add an address or domain', 'data-safety-input': scope,
    autocomplete: 'off', spellcheck: 'false' });
  const add = async () => {
    const value = input.value.trim();
    if (!value) return;
    await save(scope, [...entries, value]);
  };
  input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); add().catch(() => {}); } });
  const rows = entries.map(entry => row({
    title: entry.startsWith('@') ? `Everyone at ${entry.slice(1)}` : entry,
    description: entry.startsWith('@') ? 'The whole domain and its subdomains' : 'This exact address',
    attrs: { 'data-safety-entry': entry },
    control: el('button', { type: 'button', class: 'btn quiet danger safety-remove', text: 'Remove', 'aria-label': `Remove ${entry}`,
      onclick: () => save(scope, entries.filter(item => item !== entry)).catch(() => {}) }),
  }));
  return [
    ...(rows.length ? rows : [empty('Nobody is blocked.')]),
    row({ title: 'Add', cls: 'safety-add-row', control: [input, el('button', { type: 'button', class: 'btn safety-add', text: 'Add',
      'data-safety-add': scope, onclick: () => add().catch(() => {}) })] }),
  ];
}

export async function renderSafetyPanel(content) {
  const root = el('section', { class: 'safety-panel' });
  content.replaceChildren(root);
  const status = el('p', { class: 'set-note', role: 'status', 'aria-live': 'polite' });
  let state;
  try { state = await api('/api/safety'); } catch (error) { root.append(note(errorText(error), 'set-error')); return; }
  if (!root.isConnected) return;

  const announce = () => document.dispatchEvent(new CustomEvent(SAFETY_CHANGED, { detail: state }));
  async function setSwitch(scope, on) {
    status.textContent = '';
    try {
      state = await api('/api/safety/kill-switch', { method: 'POST', toast: false, body: JSON.stringify({ on, scope }) });
    } catch (error) { status.textContent = errorText(error); throw error; }
    toast(on ? `Kill switch on. ${state.stopped ? `Stopped ${state.stopped} run${state.stopped === 1 ? '' : 's'}. ` : ''}Bots, tasks and sends are held.`
      : 'Kill switch off. Bots, tasks and sends may go again.', on ? 'error' : 'success');
    announce(); draw();
  }
  async function saveList(scope, entries) {
    status.textContent = '';
    try {
      state = await api('/api/safety/blocked', { method: 'PUT', toast: false, body: JSON.stringify({ entries, scope }) });
    } catch (error) { status.textContent = errorText(error); throw error; }
    draw();
  }

  function switchRow(scope) {
    const record = scope === 'all' ? state.all_accounts : state.kill_switch;
    const on = !!record?.on;
    return row({
      title: scope === 'all' ? 'Every account on this Kairos' : 'Hold everything',
      description: on ? `On since ${when(record.at)}${record.by ? ` (${record.by})` : ''}. Nothing new starts and nothing is sent until you turn it off.`
        : scope === 'all' ? 'Stops and holds bots, tasks and sends for every person on this computer. Only an admin turns it off.'
          : 'Stops your running bots and tasks, holds new ones and holds every send and outside action, until you turn it off.',
      attrs: { 'data-safety-switch': scope, 'data-on': String(on) },
      control: [on ? pill('On', 'error') : null, toggle({ checked: on, label: scope === 'all' ? 'Kill switch for every account' : 'Kill switch',
        onChange: (next) => setSwitch(scope, next) })],
    });
  }

  function draw() {
    const allOn = !!state.all_accounts?.on;
    root.replaceChildren(...[
      note('Two hard limits Kairos checks in code for every model, chat, bot and task. They never depend on a model following instructions.'),
      group({ title: 'Kill switch', description: 'One switch to stop and hold all automated work.' }, [
        switchRow('account'),
        state.is_admin ? switchRow('all') : (allOn ? row({ title: 'An admin turned it on for every account', description: 'Ask an admin to turn it off.' }) : null),
      ]),
      group({ title: 'Blocked recipients', description: 'Kairos never sends or drafts email to these, whichever model or bot asks. A blocked send fails with a clear message and is written to Permissions > Recent decisions.' },
        blockedEditor(state.blocked || [], 'account', saveList)),
      state.is_admin ? group({ title: 'Blocked for every account', description: 'An admin\'s list, added to every person\'s own.' },
        blockedEditor(state.blocked_all || [], 'all', saveList))
        : (state.blocked_all || []).length ? group({ title: 'Blocked for every account' }, [note(`Your admin also blocks: ${state.blocked_all.join(', ')}`)]) : null,
      status,
      sendHost,
    ].filter(Boolean));
  }
  const sendHost = el('div', { class: 'safety-send' });
  draw();
  renderSendSafety(sendHost).catch(() => {});
}
