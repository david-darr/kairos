// The card for a setting changed by asking in a chat (services/chat_settings.py; host feature settings_from_chat). The tool
// saves an assistant message {type: 'setting_change', setting_change: {change_id}}; the card reads the change and shows what
// it was and is. Undo on a change that was made; Apply and Cancel on one only the computer Kairos runs on makes; Open
// settings where a chat changes nothing. A setting kept on each device is changed here, by the first window that shows the
// card. Same warm card as a bot's changes (botChangesCard.js), one 12 px corner, sentence-case words.
import { el, toast } from './api.js';

const STATUS = { waiting: 'Waiting for you', changing: 'Changing', applied: 'Changed', undone: 'Undone', cancelled: 'Cancelled',
  failed: 'Not changed', expired: 'Not changed: this is too old now', page: 'Changed on its own page' };

// What the card says and offers, from the server's view. Pure, for the Node tests.
export function settingCardModel(view, device = '') {
  if (!view) return { state: 'gone', status: 'Not found', line: '', note: '', apply: false, cancel: false, undo: false, open: false };
  const { state, kind, here } = view;
  const local = kind === 'device';
  const line = state === 'page' ? '' : view.did ? view.did : view.before && !(local && state === 'waiting') ? `${view.before} to ${view.after}` : view.after;
  return { state, title: view.title || (view.bot ? `${view.label}, ${view.bot}` : view.label), line,
    status: local && state === 'waiting' ? 'Changing in this window' : STATUS[state] || state,
    note: view.problem || view.note || (here && state === 'waiting' ? 'Changed only on the computer Kairos runs on.' : ''),
    apply: here && state === 'waiting', cancel: here && state === 'waiting', undo: state === 'applied' && (!local || view.device === device),
    open: state === 'page' };
}

// Makes a change that waits for a window, without its card: a call goes on beside another page (appReach.js). The server gives it
// to one window; a card drawn later shows what was done.
export async function changeWhatWaits(id, { local = null, request = (...a) => fetch(...a) } = {}) {
  const at = `/api/chat-settings/${encodeURIComponent(id)}`;
  const send = async (path, body) => {
    const res = await request(`${at}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Kairos-Switch': '1' }, body: JSON.stringify(body) });
    return res.ok ? res.json() : null;
  };
  const here = local || await import('./deviceSettings.js'), device = here.thisDevice();
  const taken = await send('claim', { device });
  if (!taken) return false;
  let said;
  try { said = { state: 'applied', before: here.changeDeviceSetting(taken.setting, taken.value) ?? null }; }
  catch (error) { said = { state: 'failed', problem: error.message }; }
  await send('device', { device, ...said });
  document.dispatchEvent(new CustomEvent('kairos:setting-changed', { detail: { setting: taken.setting, changeId: id } }));
  return said.state === 'applied';
}

export function renderSettingChangeCard(message) {
  const id = message?.setting_change?.change_id;
  if (!id) return null;
  const node = el('div', { class: 'msg assistant bot-made-card setting-change-card', 'data-change-id': id,
    'data-handoff-key': message.id || `setting:${id}`, 'data-handoff-signature': JSON.stringify(message), role: 'group', tabindex: '-1', 'aria-label': 'A setting' });
  const name = el('strong', { class: 'bot-made-name' }), line = el('span', { class: 'bot-made-role' });
  const status = el('span', { class: 'bot-made-detail', role: 'status' }), note = el('span', { class: 'bot-made-detail' });
  const button = (text, what, kind) => el('button', { type: 'button', class: `btn ${kind}`.trim(), text, 'data-setting-change': what });
  const apply = button('Apply', 'apply', 'primary'), cancel = button('Cancel', 'cancel', 'quiet');
  const undo = button('Undo', 'undo', ''), open = button('Open settings', 'open', '');
  const actions = el('div', { class: 'bot-made-actions' }), all = [apply, cancel, undo, open];
  node.append(el('div', { class: 'bot-made-text' }, [el('span', { class: 'bot-made-label', text: 'Setting' }), name, line, status, note]));
  let view = null, local = null;
  const paint = () => {
    const model = settingCardModel(view, local?.thisDevice() || '');
    name.textContent = model.title || ''; line.textContent = model.line; status.textContent = model.status; note.textContent = model.note;
    line.hidden = !model.line; note.hidden = !model.note;
    // Only the buttons on offer are on the card: .btn sets its own display, so a `hidden` one would still show.
    const offered = all.filter(b => model[b.dataset.settingChange]);
    actions.replaceChildren(...offered);
    if (offered.length) node.append(actions); else actions.remove();
    node.dataset.state = model.state;
  };
  const send = async (path, body) => {
    // X-Kairos-Switch: the account page's own guard, which an account setting's route looks for on the press itself.
    const res = await fetch(`/api/chat-settings/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Kairos-Switch': '1' },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    const answer = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(typeof answer.detail === 'string' ? answer.detail : 'That did not go through.'), { status: res.status });
    view = answer; paint();
    document.dispatchEvent(new CustomEvent('kairos:setting-changed', { detail: { setting: view.setting } }));
    return answer;
  };
  const read = async () => {
    const res = await fetch(`/api/chat-settings/${encodeURIComponent(id)}`, { cache: 'no-store' });
    view = res.ok ? await res.json() : null;
  };
  const press = async (work) => {
    const inside = node.contains(document.activeElement);
    for (const b of all) b.disabled = true;
    try { await work(); }
    catch (error) { toast(error.message, 'error'); }
    finally {
      for (const b of all) b.disabled = false;
      if (inside && !actions.contains(document.activeElement)) (actions.querySelector('button') || node).focus();   // the keyboard stays on the card
    }
  };
  const at = view => (view?.here ? `here/${encodeURIComponent(id)}` : encodeURIComponent(id));
  apply.addEventListener('click', () => press(() => send(`${at(view)}/apply`)));
  cancel.addEventListener('click', () => press(() => send(`${encodeURIComponent(id)}/cancel`)));
  undo.addEventListener('click', () => press(async () => {
    if (view.kind !== 'device') { await send(`${at(view)}/undo`); return; }
    local.undoDeviceSetting(view.setting, view.value, view.old_value);
    await send(`${encodeURIComponent(id)}/device`, { device: local.thisDevice(), state: 'undone' });
  }));
  open.addEventListener('click', () => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'settings', section: view.page } })));
  // The first window to show it takes the change; another window reads what that one did.
  const changeHere = async () => {
    const taken = await send(`${encodeURIComponent(id)}/claim`, { device: local.thisDevice() });
    let said;
    try { said = { state: 'applied', before: local.changeDeviceSetting(taken.setting, taken.value) ?? null }; }
    catch (error) { said = { state: 'failed', problem: error.message }; }
    await send(`${encodeURIComponent(id)}/device`, { device: local.thisDevice(), ...said });
  };
  paint();
  read().then(async () => {
    if (view?.kind === 'device') local = await import('./deviceSettings.js');
    if (view?.kind === 'device' && view.state === 'waiting') await changeHere().catch(async error => { if (error.status !== 409) throw error; await read(); if (view?.state === 'changing') { await new Promise(done => setTimeout(done, 1000)); await read(); } });
    paint();
  }).catch(() => { status.textContent = 'This could not be read. Open the chat again.'; });
  return node;
}
