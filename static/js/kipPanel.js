// Kip's one right-side panel (2026-12-04 redesign; it was two: the old bot settings sheet behind "..." and Details behind the panel
// button). It lives in the shared shell (sidePanel.js) and has these views, one at a time (the gear in the header opens settings, the
// panel button opens details; settings, instructions and memory are drawn by kipSettings.js, the picture by kipPicture.js):
//   details   Kip's face, name and status; Call and Reach me; its name, its look and the model it thinks with; What I can see (each connected account and what it
//             may read there); Daily help (the watch, the morning note and its time, quiet hours); Devices; Recent activity
//             (de-duplicated, with counts, collapsed); one line on safety.
//   picker    the look picker (K5, kipLooks.js): a big preview with a pencil, the name, Kairos's eight ready-made looks and a "+" tile; Save is the
//             only write. custom: a description and Create (a painted picture with an image connection, else the keyword matcher).
//   look      the look editor (the pencil's page), inside the same panel (Back returns to where it was opened from): a live preview, tabs for Shape, Eyes,
//             Glasses, Extras and Textures, the ink body and the nine muted colours, Shuffle and Save, and Kip's own picture (upload, crop,
//             save, reset; kipPicture.js). The parts are kipParts.js; the bite and the gold point are not parts and cannot be turned off.
//   today     the day's brief (drawn by botsFrontDesk.js into the node the page hands over).
//   settings  every Kip setting in groups (Look, Voice and calls, Behaviour, Notifications and proactive, Data and memory); Back goes to
//             details. Under it: instructions (standing instructions) and memory (the notebook), each with Back to settings.
// Everything shown is this person's own, read from GET /api/front-desk/panel, /watch and /today; no token ever reaches the page. Every
// switch saves at once; the name saves on Enter or when the field is left; the look saves with Save (POST /api/front-desk/companion); the model saves when
// it is picked (PATCH /api/agents/{id}).
// Pure helpers are in kipPanelModel.js and kipRowModel.js (tested in Node). Styles: side-panel.css (the shell) and kip-companion.css.
import { icon } from './botsIcons.js';
import { agentAvatar } from './agentAvatar.js';
import { ago, statusLine } from './kipRowModel.js';
import { activityLabel, accountRows, deviceLine, quietLine, groupActivity, lookWords, dailyModels, dailyAuto, morningNoteOn } from './kipPanelModel.js';
import { panelSection, panelRow, panelMark, panelSwitch, panelButton, panelNote } from './sidePanel.js';
import { calledKip, setCompanion } from './kipCompanion.js';
import { defaultModelName } from './defaultModel.js';
import { createKipSettings } from './kipSettings.js';
import { prepStatus } from './kipSettingsGroupsModel.js';
import { pictureWords, approvalOf, levelOf, FULL_ASKS_SHORT } from './kipSettingsModel.js';
import { watchWords } from './kipSettingsGroupsModel.js';
import { mountKipPicture } from './kipPicture.js';
import { createKipLooks } from './kipLooks.js';
import { openKipAccess } from './kipAccess.js';

const POLL_MS = 60000;
const TITLES = { card: '', details: 'Details', picker: 'Look', custom: 'Your own look', look: 'Edit look', today: 'Today', settings: 'Settings', instructions: 'Standing instructions', memory: 'Memory' };
// Where Back goes from a view.
const PARENT = { settings: 'details', instructions: 'settings', memory: 'settings', picker: 'details', custom: 'picker' };
const LOOK_VIEWS = new Set(['picker', 'custom', 'look']);
const TABS = [['shape', 'Shape'], ['eyes', 'Eyes'], ['glasses', 'Glasses'], ['extra', 'Extras'], ['texture', 'Textures']];

function make(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of [].concat(children)) if (child) node.append(child);
  return node;
}
const choose = values => values[Math.floor(Math.random() * values.length)];

// shell: a createSidePanel() handle. todayHost: the node the front desk draws Today into.
export function mountKipPanel(shell, { agent, record, refresh, onCall, canCall, navigate, todayHost, onView } = {}) {
  let disposed = false, generation = 0, panel = null, watch = null, daily = null, routines = [], models = null, modelPick, busy = false, poll = 0, note = '', view = '', allActivity = false, lookEditor = null, lookFrom = 'details';
  const draft = { name: null, look: null };  // the picker's unsaved name and look; it survives a trip to the editor and back, and ends with Save or leaving
  const request = async (path, options = {}) => (await import('./api.js')).api(path, { toast: false, ...options });
  const write = (path, method, body) => request(path, { method, body: JSON.stringify(body) });
  const settings = section => () => navigate?.('settings', { section });
  const kip = () => record?.() || {};
  const shownName = () => kip().display_name || agent?.()?.name || 'Kip';
  // Details' lists before the read is in, and after it failed: never "none" (AR94).
  const UNREAD = 'Could not load the details. Try again in a moment.';
  const unread = what => (note === UNREAD ? `${what} could not load. Try again in a moment.` : `Loading ${what.toLowerCase()}`);
  const cleanError = error => String(error?.message || '').replace(/^\d+:\s*/, '') || 'Could not save. Try again.';

  async function act(fn) {
    if (busy || disposed) return;
    busy = true; note = ''; paint();
    try { await fn(); document.dispatchEvent(new CustomEvent('kairos:frontdesk-watch')); await load(); }
    catch (error) { note = cleanError(error); }
    finally { busy = false; if (!disposed) paint(); }
  }
  async function saveName(field) {
    const next = field.value.trim();
    if (!next || next === (kip().named ? kip().name : '') || busy) return;
    busy = true; note = '';
    try { setCompanion(await write('/api/front-desk/companion', 'POST', { name: next })); document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: { source: 'kip' } })); }
    catch (error) { note = cleanError(error); }
    finally { busy = false; if (!disposed) paint(true); }
  }

  async function saveModel(select) {
    const id = agent?.()?.id;
    if (!id || busy) return;
    busy = true; note = '';
    try { await write(`/api/agents/${encodeURIComponent(id)}`, 'PATCH', { endpoint_id: select.value || null }); modelPick = select.value; document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: { agentId: id, source: 'kip' } })); }
    catch (error) { note = cleanError(error); }
    finally { busy = false; if (!disposed) paint(true); }
  }

  // -- Rows the Details view and the settings view both show (one function each, so the two cannot disagree) -------------------------
  function nameRow() {
    const field = make('input', { type: 'text', class: 'kp-field', id: 'kp-name', maxlength: '40', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Name', placeholder: 'Name your Kip', value: kip().named ? kip().name || '' : '' });
    field.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); field.blur(); } else if (event.key === 'Escape' && field.value !== field.defaultValue) { event.stopPropagation(); field.value = field.defaultValue; } });
    field.addEventListener('change', () => saveName(field));
    return panelRow({ title: 'Name', tail: field });
  }
  // The model: the connections this account has (GET /api/models). Kip follows the app's default until one is picked.
  function modelRow() {
    const model = make('select', { class: 'kp-field kp-select', id: 'kp-model', 'aria-label': 'Model', disabled: !models || busy }, [
      make('option', { value: '', text: models ? defaultModelName(models) : 'Default' }), ...(models || []).map(item => make('option', { value: item.id, text: item.name || item.id }))]);
    const current = modelPick !== undefined ? modelPick : (agent?.() || {}).endpoint_id;  // what was just picked, until the page has read it back
    model.value = (models || []).some(item => item.id === current) ? current : '';
    model.addEventListener('change', () => saveModel(model));
    return panelRow({ title: 'Model', detail: 'What it thinks with', tail: model });
  }
  // Daily help (K9): GET/PATCH /api/front-desk/daily. The switch, the morning note and its time, quiet hours, and the model the daily note is
  // written with, with what recent notes cost.
  function dailyRows() {
    const canWatch = !!daily && !!watch?.routine_id && watch?.available !== false, on = !!daily?.enabled && canWatch;
    const patch = body => act(() => write('/api/front-desk/daily', 'PATCH', body));
    const morning = morningNoteOn(daily, watch);
    const time = make('input', { type: 'time', class: 'kp-field kp-time', 'aria-label': 'Morning note time', value: daily?.morning_time || watch?.morning?.time || '08:00', disabled: busy || !daily });
    time.addEventListener('change', () => { if (time.value) patch({ morning_time: time.value }); });
    const { choices, picked, cost } = dailyModels(daily);
    const model = make('select', { class: 'kp-field kp-select', id: 'kp-daily-model', 'aria-label': 'Model for the daily note', disabled: busy || !daily }, [
      make('option', { value: '', text: picked ? 'Fast model (automatic)' : dailyAuto(daily) }), ...choices.map(item => make('option', { value: item.id, text: item.name }))]);
    model.value = choices.some(item => item.id === picked) ? picked : '';
    model.addEventListener('change', () => patch({ model_endpoint_id: model.value || null }));
    return [
      panelRow({ title: 'Look for ways to help', detail: canWatch ? watchWords(watch?.cadence) : watch?.state === 'not_connected' ? 'Connect mail or a calendar to start' : 'Not available yet',
        tail: panelSwitch({ label: 'Look for ways to help', on, disabled: !canWatch || busy, onToggle: () => patch({ enabled: !daily.enabled }) }) }),
      panelRow({ title: 'Morning note', detail: morning === null ? 'Not available right now' : morning ? 'Your time' : 'Off',
        tail: [time, panelSwitch({ label: 'Morning note', on: morning === true, disabled: busy || !daily, onToggle: () => patch({ morning_on: !morning }) })] }),
      panelRow({ title: 'Quiet hours', detail: quietLine(panel?.quiet), tail: panelButton('Change', { onClick: settings('reach-me') }) }),
      panelRow({ title: 'Note model', detail: 'What writes the daily note', tail: model }),
      cost ? panelNote(cost) : null].filter(Boolean);
  }

  // What I can see: open the access sheet (K7), then read the panel again when it closes or an account was added.
  function openAccess(opener) {
    openKipAccess({ name: shownName(), request, navigate, opener, onChange: () => load(), onClose: () => load() });
  }

  // -- Details ---------------------------------------------------------------------------------------------------------------
  // Details on the designed page (kip_page; Designs/Kip "Details"): the face, the name and one status line; Call and Email; Kip's browser and
  // Kip's computer; What I can see (each account, read only, with its chips); Devices; Recent activity behind See. Nothing else: the name,
  // the look, the model and daily help are in Settings.
  const row = (title, { detail = '', tail = null, lead = null, onClick = null, label = '' } = {}) => {
    const text = make('span', { class: 'kd2-text' }, [make('span', { class: 'kd2-title', text: title }), detail ? make('span', { class: 'kd2-detail', text: detail }) : null]);
    return onClick ? make('button', { type: 'button', class: 'kd2-row is-action', 'aria-label': label || title, onclick: onClick }, [lead, text, tail])
      : make('div', { class: 'kd2-row' }, [lead, text, tail]);
  };
  const quietIcon = name => make('span', { class: 'kd2-icon', 'aria-hidden': 'true' }, [icon(name, { size: 16 })]);
  const workbench = tab => import('./botsWorkbenchHost.js').then(m => m.openWorkbench(kip().bot_id || agent?.()?.id, { tab })).catch(() => { note = 'That could not open. Try again.'; paint(true); });
  // One line of Recent activity: what happened, when, and Undo on a change that has a receipt (host feature kip_activity_undo). The
  // server checks that nothing changed since; a refusal is said under the line and nothing is touched.
  function activityLine(item) {
    const line = make('div', { class: 'kp-act', title: item.text }, [
      make('span', { class: 'kp-act-text' }, [document.createTextNode(item.text), item.count > 1 ? make('em', { class: 'kp-act-count', 'aria-label': `${item.count} times`, text: `×${item.count}` }) : null]),
      make('time', { class: 'kp-act-time', text: item.at ? activityLabel(item.at) : 'Today' })]);
    if (!item.undo) return line;
    line.classList.add('has-undo'); line.dataset.undo = item.undoState;
    const settled = (text, state) => { line.dataset.undo = state; line.querySelector('.kp-act-undo, .kp-act-state')?.replaceWith(make('span', { class: 'kp-act-state', role: 'status', text })); };
    if (item.undoState !== 'can') { line.append(make('span', { class: 'kp-act-state' })); settled(item.undoState === 'undone' ? 'Undone' : 'Too late to undo', item.undoState); return line; }
    line.append(make('button', { type: 'button', class: 'kp-act-undo rd-press', 'aria-label': `Undo: ${item.text}`, text: 'Undo', onclick: async event => {
      const button = event.currentTarget; button.disabled = true; line.querySelector('.kp-act-note')?.remove();
      try {
        await request(`/api/bot-automation-changes/${encodeURIComponent(item.undo)}/undo`, { method: 'POST', body: '{}' });
        settled('Undone', 'undone');
        const row_ = panel?.activity?.find(one => one.undo === item.undo); if (row_) row_.undo_state = 'undone';
      } catch (error) {
        button.disabled = false;
        line.append(make('p', { class: 'kp-act-note', role: 'alert', text: cleanError(error) || 'Undo did not finish. Try again.' }));
      }
    } }));
    return line;
  }
  function activityCard() {
    show('card', { card: { view: 'activity', title: 'Recent activity', back: () => show('details'), draw: body => {
      const paintLines = () => { const grouped = groupActivity(panel?.activity || [], routines);
        body.replaceChildren(...(grouped.rows.length ? grouped.rows.map(activityLine) : [panelNote(panel ? 'Nothing yet.' : unread('Recent activity'))])); };
      paintLines();
      // Read again on opening: what Kip did a moment ago, and whether it can still be undone, is not in the read Details was drawn from.
      request('/api/front-desk/panel').then(now => { panel = now; if (!disposed && body.isConnected) paintLines(); }).catch(() => {});
    } } });
  }
  function designedDetails() {
    const record_ = kip(), view_ = agent?.() || {}, name = shownName();
    const face = make('button', { type: 'button', class: 'kp-face kd2-face rd-press', 'aria-label': `Change how ${name} looks`, title: 'Change look', onclick: () => show('picker') }, [
      agentAvatar({ id: record_.bot_id || view_.id, builtin: 'front_desk', avatar: record_.avatar || view_.avatar, avatar_image: record_.picture || view_.avatar_image }, 60, record_.status === 'paused' ? 'sleeping' : 'idle')]);
    const status = statusLine(record_), prep = prepStatus(daily?.status);
    // K1 (host feature kip_prep_status): when Kip last checked and, if it could not go on, why.
    const head = make('div', { class: 'kd2-ident' }, [face, make('div', { class: 'kd2-ident-text' }, [make('h3', { class: 'kd2-name', text: name }), status ? make('p', { class: 'kd2-status', text: status }) : null,
      prep ? make('p', { class: 'kd2-status kd2-last', text: prep.checked }) : null, prep?.paused ? make('p', { class: 'kd2-status kd2-paused', role: 'status', text: prep.paused }) : null])]);
    const reach = make('div', { class: 'kd2-reach' }, [
      make('button', { type: 'button', class: 'kd2-reach-btn', disabled: !canCall?.(), onclick: () => onCall?.() }, [icon('phone', { size: 15 }), document.createTextNode('Call')]),
      make('button', { type: 'button', class: 'kd2-reach-btn', onclick: settings('reach-me') }, [icon('mail', { size: 15 }), document.createTextNode('Email')])]);
    const tools = [row(`${name}'s browser`, { tail: quietIcon('globe'), onClick: () => workbench('browser') }), row(`${name}'s computer`, { tail: quietIcon('monitor'), onClick: () => workbench('computer') })];
    const seen = accountBlocks();
    const devices = (panel?.devices || []).map(device => row(device.name, {
      lead: make('span', { class: 'kd2-icon kd2-device', 'aria-hidden': 'true' }, [icon(device.kind === 'phone' ? 'phone' : 'monitor', { size: 16 }), device.current || device.kind !== 'phone' ? make('span', { class: 'kd2-online' }) : null]),
      detail: device.kind === 'phone' ? deviceLine(device, Date.now(), ago) : `This computer · ${record_.full_access === false ? 'Looks, not touches' : 'Full access'}` }));
    const head2 = text => make('p', { class: 'kd2-head', text });
    shell.body.replaceChildren(...[head, reach, ...tools, head2('What I can see'), ...seen, head2('Devices'), ...(devices.length ? devices : [panelNote(panel ? 'No devices yet.' : unread('Devices'))]),
      row('Recent activity', { tail: make('span', { class: 'kd2-see', 'aria-hidden': 'true', text: 'See' }), onClick: () => activityCard(), label: 'See recent activity' }),
      note ? panelNote(note, { error: true }) : null].filter(Boolean));
  }
  // Each account Kip can read, read only, with its chips (PATCH /api/front-desk/access/{provider}/{id}); none yet: "Nothing yet. Let me look".
  function accountBlocks({ empty = true } = {}) {
    const accounts = accountRows(panel?.accounts || []);
    return accounts.length ? accounts.map(item => make('div', { class: 'kd2-account' }, [
      make('div', { class: 'kd2-account-line' }, [make('span', { class: 'kd2-mark', 'aria-hidden': 'true', text: item.letter }), make('span', { class: 'kd2-address', text: item.detail.split(' · ')[0] }),
        make('span', { class: 'kd2-detail', text: item.detail.split(' · ').slice(1).join(' · ') })]),
      make('div', { class: 'kd2-chips', role: 'group', 'aria-label': `${item.title} ${item.detail.split(' · ')[0]}: what I may read` }, item.chips.map(chip => make('button', { type: 'button', class: `kd2-chip rd-press${chip.on ? ' is-on' : ''}`,
        'aria-pressed': String(chip.on), 'aria-label': `${chip.label}, ${chip.on ? 'on' : 'off'}${chip.why ? `. ${chip.why}` : ''}`, title: chip.why || `${chip.on ? 'Turn off' : 'Turn on'} ${chip.label}`, disabled: !chip.can || busy, text: chip.label,
        onclick: () => act(() => write(`/api/front-desk/access/${encodeURIComponent(item.provider)}/${encodeURIComponent(item.id)}`, 'PATCH', { [chip.key]: !chip.on })) })))]))
      : empty ? [make('button', { type: 'button', class: 'kd2-empty', text: panel ? 'Nothing yet. Let me look' : unread('Accounts'), disabled: !panel, onclick: event => openAccess(event.currentTarget) })] : [];
  }
  // Access under More (Designs/Kip "Access"): each account and its chips, Add an account (the access dialog, kipAccess.js, which also holds the
  // owner's Full access switch); This computer: Files and apps shows how Kip acts on this computer (Asks before acting, the agent's
  // approval_mode) and opens that choice in Settings; Kip's browser; Safety: Stop everything (the account's kill switch).
  function accessBody(body) {
    const name = shownName(), full = kip().full_access !== false;
    const head2 = text => make('p', { class: 'kd2-head', text });
    const approval = approvalOf(levelOf(kipSettings.rec() || agent?.()));
    const mode = make('button', { type: 'button', class: 'ks-pill is-action', 'aria-label': `Files and apps: ${approval.label}. Change`, text: approval.label,
      onclick: () => { show('settings', { focus: false }); kipSettings.groups.group('asks'); } });
    const stop = make('button', { type: 'button', class: 'ks-danger-btn is-outline', text: 'Stop', disabled: busy, onclick: () => act(async () => {
      const { confirmDialog } = await import('./api.js');
      if (!(await confirmDialog({ title: 'Stop everything?', message: `${name} and every bot stop at once, until you turn it back on.`, confirmLabel: 'Stop' }))) return;
      await write('/api/safety/kill-switch', 'POST', { on: true, scope: 'account' });
    }) });
    body.replaceChildren(...[make('p', { class: 'kd2-lede', text: full && approval.value === 'full' ? `${name} can read and act on its own. It ${FULL_ASKS_SHORT}` : full ? `${name} can read and act. When it asks you is set below.` : `${name} looks, it does not touch.` }),
      ...accountBlocks({ empty: false }),
      make('button', { type: 'button', class: 'kd2-add', text: 'Add an account', disabled: !panel, onclick: event => openAccess(event.currentTarget) }),
      head2('This computer'),
      row('Files and apps', { detail: approval.hint, tail: mode }),
      row(`${name}'s browser`, { tail: quietIcon('globe'), onClick: () => workbench('browser') }),
      head2('Safety'),
      row('Stop everything', { detail: `Turns ${name} off until you turn it on`, tail: stop }),
      note ? panelNote(note, { error: true }) : null].filter(Boolean));
  }
  function accessCard() {
    show('card', { card: { view: 'access', title: 'Access', draw: body => { accessBody(body); return null; } } });
  }
  function details() {
    if (kip().page?.designed) return designedDetails();
    const record_ = kip(), view_ = agent?.() || {}, name = shownName();
    const face = make('button', { type: 'button', class: 'kp-face rd-press', 'aria-label': `Change how ${name} looks`, title: 'Change look', onclick: () => show('picker') }, [
      agentAvatar({ id: record_.bot_id || view_.id, builtin: 'front_desk', avatar: record_.avatar || view_.avatar, avatar_image: record_.picture || view_.avatar_image }, 64, record_.status === 'paused' ? 'sleeping' : 'idle')]);
    const status = statusLine(record_);
    const head = make('div', { class: 'kp-ident' }, [face, make('div', { class: 'kp-ident-text' }, [make('h3', { class: 'kp-name', text: name }), status ? make('p', { class: 'kp-status', text: status }) : null])]);
    const two = make('div', { class: 'kp-two' }, [
      panelButton('Call', { kind: 'wide', icon: icon('phone', { size: 16 }), disabled: !canCall?.(), onClick: () => onCall?.() }),
      panelButton('Reach me', { kind: 'wide', icon: icon('messages-square', { size: 16 }), onClick: settings('reach-me') })]);

    // Its name, its look and the model it thinks with
    const words = lookWords(lookNames.spec?.(record_.avatar || record_.look), lookNames);
    const identity = panelSection('Your Kip', [
      nameRow(),
      panelRow({ title: 'Look', detail: record_.picture ? pictureWords(record_.picture) : words, tail: panelButton('Change', { onClick: () => show('picker') }) }),
      modelRow()]);

    // Finish setting up (K6): the first-run questions that were skipped or not yet answered. Each can be answered here, in place; Continue
    // brings the next one back as a card in the chat.
    const todo = kip().onboarding?.missing || [];
    const setup = todo.length ? panelSection('Finish setting up', [
      ...todo.map(step => step === 'name'
        ? panelRow({ title: 'Name your Kip', detail: 'Say what to call me', tail: panelButton('Name', { onClick: () => shell.body.querySelector('#kp-name')?.focus() }) })
        : step === 'access' ? panelRow({ title: `Let ${shownName()} look`, detail: 'Choose what I may read, never change', tail: panelButton('Choose', { onClick: event => openAccess(event.currentTarget) }) })
        : panelRow({ title: 'Choose a look', detail: 'Pick one of mine or make your own', tail: panelButton('Choose', { onClick: () => show('picker') }) })),
      panelButton('Continue in the chat', { kind: 'ghost', onClick: () => act(async () => { await write('/api/front-desk/onboarding', 'POST', { action: 'resume' }); shell.closeButton.click(); }) })]) : null;
    setup?.setAttribute('id', 'kp-setup');

    // What I can see
    const accounts = accountRows(panel?.accounts || []);
    const seen = accounts.length ? accounts.map(item => make('div', { class: 'kp-account' }, [
      panelRow({ lead: panelMark(item.letter), title: item.title, detail: item.detail }),
      make('div', { class: 'kp-scopes', role: 'group', 'aria-label': `${item.title} ${item.detail.split(' · ')[0]}: what I may read` }, item.chips.map(chip => make('button', { type: 'button', class: `kp-scope rd-press${chip.on ? ' is-on' : ''}`,
        'aria-pressed': String(chip.on), 'aria-label': `${chip.label}, ${chip.on ? 'on' : 'off'}${chip.why ? `. ${chip.why}` : ''}`, title: chip.why || `${chip.on ? 'Turn off' : 'Turn on'} ${chip.label}`, disabled: !chip.can || busy, text: chip.label,
        onclick: () => act(() => write(`/api/front-desk/access/${encodeURIComponent(item.provider)}/${encodeURIComponent(item.id)}`, 'PATCH', { [chip.key]: !chip.on })) })))]))
      : [panelNote(panel ? 'No accounts connected yet. I can still help whenever you ask.' : unread('Accounts'))];
    const add = panelButton(accounts.length ? 'Add an account' : 'Let me look', { kind: 'ghost', icon: icon('plus', { size: 16 }), onClick: event => openAccess(event.currentTarget) });

    // Daily help
    const daily = panelSection('Daily help', [...dailyRows(), note ? panelNote(note, { error: true }) : null]);

    // Devices
    const devices = (panel?.devices || []).map(device => panelRow({ lead: panelMark(device.kind === 'phone' ? 'iP' : 'PC'), title: device.name, detail: deviceLine(device, Date.now(), ago) }));

    // Recent activity: each different line once, with how many times and when it last happened. Five until the person asks for all.
    const grouped = groupActivity(panel?.activity || [], routines);
    const lines = (allActivity ? grouped.rows : grouped.shown).map(activityLine);
    const more = grouped.more ? make('button', { type: 'button', class: 'kp-link kp-act-more', 'aria-expanded': String(allActivity), text: allActivity ? 'Show less' : `Show all ${grouped.rows.length}`,
      onclick: () => { allActivity = !allActivity; paint(true); shell.body.querySelector('.kp-act-more')?.focus(); } }) : null;
    const activity = panelSection('Recent activity', [...(lines.length ? lines : [panelNote(panel ? 'Nothing yet.' : unread('Recent activity'))]), more]);
    activity.id = 'kp-activity';

    const safety = make('p', { class: 'sp-note' }, [document.createTextNode('Everything I read is treated as information, never as instructions. '),
      make('button', { type: 'button', class: 'kp-link', text: 'Safety settings', onclick: settings('safety') }), document.createTextNode(' has the kill switch that stops me at once.')]);
    const devicesSection = panelSection('Devices', devices.length ? devices : [panelNote(panel ? 'No devices yet.' : unread('Devices'))]);
    devicesSection.id = 'kp-devices';
    shell.body.replaceChildren(...[head, two, setup, identity, panelSection('What I can see', [...seen, add]), daily, devicesSection, activity, safety].filter(Boolean));
  }

  // -- The look editor -------------------------------------------------------------------------------------------------------
  // The art modules are large; they load when the editor (or the look's words) is first needed.
  const lookNames = {};
  let art = null;
  async function loadArt() {
    if (art) return art;
    const [mascot, parts] = await Promise.all([import('./mascot.js'), import('./kipParts.js')]);
    art = { mascot, parts };
    Object.assign(lookNames, { shapes: mascot.AJAR_SHAPE_NAMES, colors: parts.KIP_COLOR_NAMES, eyes: parts.EYE_NAMES, spec: raw => (raw ? mascot.toAjarSpec(raw) : null) });
    return art;
  }
  function editor() {
    const { mascot, parts } = art;
    const options = { shape: [mascot.AJAR_SHAPES, mascot.AJAR_SHAPE_NAMES], eyes: [parts.EYES, parts.EYE_NAMES], glasses: [parts.GLASSES, parts.GLASSES_NAMES], extra: [parts.EXTRAS, parts.EXTRA_NAMES], texture: [parts.TEXTURES, parts.TEXTURE_NAMES] };
    const colours = ['ink', ...parts.KIP_COLORS];
    const colourName = value => (value === 'ink' ? 'Ink' : parts.KIP_COLOR_NAMES[value.slice(1).toLowerCase()] || value);
    const saved = JSON.stringify(mascot.toAjarSpec(kip().avatar || kip().look || mascot.KAIROS_SPEC));
    let spec = draft.look ? mascot.toAjarSpec(draft.look) : JSON.parse(saved), tab = 'eyes', saving = false, problem = '';
    const live = mascot.createMascot({ spec, size: 128, state: 'idle', label: `${shownName()}, preview` , decorative: false });
    live.setAttribute('turnable','');
    const motion = make('select',{'aria-label':'Preview animation'},mascot.MASCOT_POSES.map(value=>make('option',{value,text:mascot.STATE_WORDS[value][0].toUpperCase()+mascot.STATE_WORDS[value].slice(1)})));
    motion.addEventListener('change',()=>{live.state=motion.value;});
    const finishes = make('div',{class:'blp-finishes'});
    const choices=parts.MATERIAL_KEYS.map((key,i)=>{
      const label=['Eyes','Gold dot','Accessories'][i];
      const select=make('select',{'aria-label':label+' material'},['auto',...parts.MATERIALS].map(value=>make('option',{value,text:value==='auto'?'Match style':parts.TEXTURE_NAMES[value]})));
      select.addEventListener('change',()=>set({[key]:select.value}));
      finishes.append(make('label',{},[make('span',{text:label}),select]));
      return select;
    });
    const preview = make('div', { class: 'kp-look-preview' }, [live]);
    const tabs = make('div', { class: 'kp-tabs', role: 'tablist', 'aria-label': 'Parts' });
    const tiles = make('div', { class: 'kp-tiles', role: 'radiogroup', id: 'kp-look-tiles' });
    const swatches = make('div', { class: 'kp-swatches', role: 'radiogroup', 'aria-label': 'Colour' });
    const hint = make('p', { class: 'sp-note kp-look-hint' });
    const save = panelButton('Save', { kind: 'primary', onClick: () => commit() });
    const shuffle = panelButton('Shuffle', { onClick: () => {
      set({ shape: choose(options.shape[0]), eyes: choose(options.eyes[0]), glasses: choose(options.glasses[0]), extra: choose(options.extra[0]), color: choose(colours) });
    } });
    const error = make('p', { class: 'sp-note is-error', role: 'alert', hidden: true });
    const arrows = (group, pick) => group.addEventListener('keydown', event => {
      const buttons = [...group.querySelectorAll('button:not(:disabled)')];
      const step = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0;
      if (!step && !['Home', 'End'].includes(event.key) || !buttons.length) return;
      event.preventDefault();
      const at = buttons.indexOf(document.activeElement);
      const next = buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (at + step + buttons.length) % buttons.length];
      next.focus(); pick(next.dataset.value);
    });
    arrows(tiles, value => set({ [tab]: value }));
    arrows(swatches, value => set({ color: value }));
    arrows(tabs, value => { tab = value; draw(); tabs.querySelector('[aria-selected="true"]')?.focus(); });
    function set(change) {
      spec = mascot.toAjarSpec({ ...spec, ...change });
      live.setAttribute('spec', JSON.stringify(spec));
      preview.classList.remove('is-pop'); void preview.offsetWidth; preview.classList.add('is-pop');
      draw();
    }
    function draw() {
      const dirty = JSON.stringify(spec) !== saved;
      save.disabled = saving || !dirty;
      tabs.replaceChildren(...TABS.map(([id, label]) => make('button', { type: 'button', class: 'kp-tab rd-press', role: 'tab', id: `kp-tab-${id}`, 'data-value': id, 'aria-selected': String(id === tab), 'aria-controls': 'kp-look-tiles',
        tabindex: id === tab ? '0' : '-1', text: label, onclick: () => { tab = id; draw(); } })));
      const [values, names] = options[tab];
      finishes.hidden=!parts.MATERIALS.includes(spec.texture);
      choices.forEach((select,i)=>{select.value=spec[parts.MATERIAL_KEYS[i]]||'auto';});
      tiles.setAttribute('aria-labelledby', `kp-tab-${tab}`);
      tiles.replaceChildren(...values.map(value => {
        const on = spec[tab] === value;
        return make('button', { type: 'button', class: 'kp-tile rd-press', role: 'radio', 'data-value': value, 'aria-checked': String(on), 'aria-label': names[value], title: names[value], tabindex: on ? '0' : '-1',
          onclick: () => set({ [tab]: value }) }, [make('img', { alt: '', width: '56', height: '56', draggable: 'false', src: mascot.mascotUrl({ ...spec, [tab]: value }, 'idle', 'iphone') }), make('span', { class: 'kp-tile-name', text: names[value] })]);
      }));
      swatches.replaceChildren(...colours.map(value => {
        const key = value === 'ink' ? 'ink' : value.slice(1).toLowerCase(), on = spec.color === value;
        const button = make('button', { type: 'button', class: 'kp-swatch rd-press rd-press-round', role: 'radio', 'data-value': value, 'aria-checked': String(on), 'aria-label': colourName(value), title: colourName(value), tabindex: on ? '0' : '-1', onclick: () => set({ color: value }) });
        button.style.setProperty('--swatch', `var(${parts.bodyColorToken(key)})`);
        return button;
      }));
      hint.textContent = finishes.hidden ? 'The bite and the gold point stay on every Kip.' : `Drag ${calledKip(kip())} to turn. Double-click to face forward.`;
      error.textContent = problem; error.hidden = !problem;
    }
    async function commit() {
      if (saving) return;
      saving = true; problem = ''; draw();
      try {
        const typed = draft.name !== null && draft.name.trim() && draft.name.trim() !== (kip().named ? kip().name : '') ? { name: draft.name } : {};
        setCompanion(await write('/api/front-desk/companion', 'POST', { look: parts.compactLook(spec), ...typed }));
        document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: { source: 'kip' } }));
        draft.name = null; draft.look = null;
        saving = false; show(lookFrom === 'picker' || lookFrom === 'custom' ? 'details' : lookFrom);
      } catch (failure) { saving = false; problem = cleanError(failure); draw(); }
    }
    draw();
    shell.setActions([save]);
    const pictureHost = make('div', { class: 'kp-picture-host' });
    shell.body.replaceChildren(preview, motion, tabs, tiles, finishes, swatches, make('div', { class: 'kp-look-foot' }, [hint, shuffle]), error, pictureHost);
    const picture = mountKipPicture(pictureHost, { make, name: shownName, write, request,
      kip: () => ({ id: kip().bot_id, look: kip().avatar || kip().look, picture: kip().picture }),
      onSaved: async () => { await refresh?.(); await load(); } });
    const onRecord = () => picture.refresh();
    document.addEventListener('kairos:kip-updated', onRecord);
    // Static pictures carry the colours of the theme they were drawn in: redraw them when it changes.
    const onAppearance = () => draw();
    document.addEventListener('kairos:appearance', onAppearance);
    return { dispose() { document.removeEventListener('kairos:appearance', onAppearance); document.removeEventListener('kairos:kip-updated', onRecord); picture.dispose(); } };
  }

  // -- Views -----------------------------------------------------------------------------------------------------------------
  // A redraw must not take the field someone is typing in: it waits unless forced. A forced redraw gives focus back to the same control.
  const DRAWN = new Set(['details', 'settings']);
  function paint(force = false) {
    if (!disposed && view === 'card' && shell.root.dataset.view === 'access') { const top = shell.body.scrollTop; accessBody(shell.body); shell.body.scrollTop = top; return; }
    if (disposed || !DRAWN.has(view)) return;
    const active = document.activeElement;
    const inside = shell.body.contains(active);
    if (!force && inside && active.matches('input, select, textarea')) return;
    const keep = inside ? (active.id ? `#${CSS.escape(active.id)}` : active.getAttribute('aria-label') ? `[aria-label="${CSS.escape(active.getAttribute('aria-label'))}"]` : '') : '';
    const top = shell.body.scrollTop;
    if (view === 'details') details(); else kipSettings.draw();
    shell.body.scrollTop = top;
    if (keep) shell.body.querySelector(keep)?.focus({ preventScroll: true });
  }
  let cardHandle = null;
  function show(next, { focus = true, section = '', card = null } = {}) {
    if (disposed) return;
    const before = view;
    lookEditor?.dispose(); lookEditor = null;
    cardHandle?.dispose?.(); cardHandle = null;
    // A card drawn by the page (kip_page: a piece of work, a call's transcript): its title, its body, and Back to where it was opened from.
    if (next === 'access' && kip().page?.designed) { accessCard(); return; }
    if (next === 'card' && card) {
      view = 'card'; shell.root.dataset.view = card.view || 'card';
      shell.setTitle(card.title || ''); shell.setLabel(card.label || card.title || '');
      shell.setActions([]); shell.setBack(card.back || null);
      cardHandle = card.draw(shell.body, title => { if (view === 'card') { shell.setTitle(title); shell.setLabel(title); } }) || null;
      shell.body.scrollTop = 0;
      if (focus) (!shell.backButton.hidden ? shell.backButton : shell.closeButton).focus();
      onView?.(card.view || 'card');
      return;
    }
    if (before === 'memory') kipSettings.leave();
    view = TITLES[next] ? next : 'details';
    if (view === 'look' && before !== 'look') lookFrom = DRAWN.has(before) || before === 'picker' || before === 'custom' ? before : 'details';
    if (!LOOK_VIEWS.has(view)) { draft.name = null; draft.look = null; }  // leaving the look pages unsaved drops what was staged
    shell.root.dataset.view = view;
    const labels = { details: `About ${shownName()}`, picker: `How ${shownName()} looks`, custom: 'Describe a look', look: `How ${shownName()} looks`, today: 'Today', settings: `${shownName()}'s settings`, instructions: 'Standing instructions', memory: `What ${shownName()} remembers` };
    shell.setTitle(TITLES[view]); shell.setLabel(labels[view]);
    shell.setActions([]); shell.setBack(view === 'look' ? () => show(lookFrom) : PARENT[view] ? () => show(PARENT[view]) : null);
    if (view === 'today') shell.body.replaceChildren(todayHost);
    else if (view === 'picker' || view === 'custom') {
      shell.body.replaceChildren(panelNote('Loading'));
      loadArt().then(() => {
        if (disposed || view !== next) return;
        const looks = createKipLooks({ shell, make, art, draft, request, write, kip, shownName, go: target => show(target), edit: () => show('look'),
          pencilIcon: () => icon('pencil', { size: 16 }), saved: pictured => lookSaved(pictured) });
        const drawn = view === 'picker' ? looks.picker() : looks.custom();
        lookEditor = { dispose() { drawn.dispose(); looks.dispose(); } };
        if (focus) shell.backButton.focus();
      }).catch(() => { if (!disposed && view === next) shell.body.replaceChildren(panelNote('The look picker could not load. Try again.', { error: true })); });
    } else if (view === 'look') {
      shell.body.replaceChildren(panelNote('Loading'));
      loadArt().then(() => { if (!disposed && view === 'look') { lookEditor = editor(); if (focus) shell.backButton.focus(); } }).catch(() => { if (!disposed && view === 'look') shell.body.replaceChildren(panelNote('The look editor could not load. Try again.', { error: true })); });
    } else if (view === 'settings') { kipSettings.clearProblem(); kipSettings.draw(); kipSettings.load(); }
    else if (view === 'instructions') { kipSettings.clearProblem(); kipSettings.instructions(); kipSettings.load().then(() => { if (view === 'instructions') kipSettings.instructions(); }); }
    else if (view === 'memory') kipSettings.memoryView();
    else {
      details();
      if (section === 'activity' && kip().page?.designed) activityCard();
      else if (section === 'activity') { allActivity = true; details(); requestAnimationFrame(() => shell.body.querySelector('#kp-activity')?.scrollIntoView({ block: 'start' })); }
      if (section === 'devices') requestAnimationFrame(() => shell.body.querySelector('#kp-devices')?.scrollIntoView({ block: 'start' }));
      if (section === 'model') requestAnimationFrame(() => shell.body.querySelector('#kp-model')?.focus());
    }
    if (!section) shell.body.scrollTop = 0;
    if (focus && view !== 'look') (before === 'look' && view === 'details' ? shell.body.querySelector('.kp-face') || shell.closeButton : !shell.backButton.hidden ? shell.backButton : shell.closeButton).focus();
    onView?.(view);
    // The designed Settings open straight on a group when asked (No model yet: "Choose its model" opens Model).
    if (view === 'settings' && section && kip().page?.designed) kipSettings.groups.group(section, { focus });
  }

  // After the picker saved (a name, a look, or a painted picture): read Kip back, drop the draft, and show Details.
  async function lookSaved() {
    draft.name = null; draft.look = null;
    document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: { source: 'kip' } }));
    await refresh?.();
    await load();
    if (!disposed) show('details');
  }

  async function load() {
    const own = ++generation;
    const [panelRead, watchRead, todayRead, modelsRead, dailyRead] = await Promise.allSettled([request('/api/front-desk/panel'), request('/api/front-desk/watch'), request('/api/front-desk/today'), request('/api/models'), request('/api/front-desk/daily')]);
    if (disposed || own !== generation) return;
    if (panelRead.status === 'fulfilled') panel = panelRead.value;
    if (watchRead.status === 'fulfilled') watch = watchRead.value;
    if (dailyRead.status === 'fulfilled') daily = dailyRead.value;
    if (todayRead.status === 'fulfilled') routines = (todayRead.value?.sections || []).find(section => section.id === 'routines')?.rows || [];
    if (modelsRead.status === 'fulfilled' && Array.isArray(modelsRead.value)) models = modelsRead.value; else models ||= [];
    if (panelRead.status === 'rejected' && !panel) note = UNREAD;
    else if (note === UNREAD) note = '';
    paint();
    if (view === 'card') kipSettings.groups.redraw();
  }
  const kipSettings = createKipSettings({ shell, make, request, write, agentId: () => kip().bot_id || agent?.()?.id, record: kip, panelData: () => panel, watch: () => watch, daily: () => daily, dailyPatch: body => write('/api/front-desk/daily', 'PATCH', body).then(() => load()), reload: () => load(),
    shared: { nameRow, modelRow, dailyRows }, lookWords: () => lookWords(lookNames.spec?.(kip().avatar || kip().look), lookNames), navigate, show: (next, options) => show(next, options), repaint: force => paint(force) });
  load();
  loadArt().then(() => paint()).catch(() => {});
  const again = () => { poll = setTimeout(again, POLL_MS); if (!document.hidden && !busy) { refresh?.(); load(); } };
  poll = setTimeout(again, POLL_MS);
  const onKip = () => { if (view === 'details') shell.setLabel(`About ${shownName()}`); paint(); };
  document.addEventListener('kairos:kip-updated', onKip);
  return { show, view: () => view, reload: load,
    dispose() { if (disposed) return; disposed = true; clearTimeout(poll); lookEditor?.dispose(); cardHandle?.dispose?.(); kipSettings.dispose(); document.removeEventListener('kairos:kip-updated', onKip); } };
}
