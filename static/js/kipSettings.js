// Kip's settings (2026-12-04): the gear in Kip's header opens this inside the same right-side panel as Details (never a second panel),
// with a way back to Details. Every setting Kip has, grouped (kipSettingsModel.js SETTING_GROUPS):
//   Look                         the face (opens the look editor, where a picture can be uploaded), the name, Kip's style in the app
//   Voice and calls              speak its replies, its voice, the call mode, how to reach me
//   Behaviour                    the model, how much it does without asking, reply style, standing instructions, the daily limit
//   Notifications and proactive  alerts, the watch and the morning note (shared with Details), where reports go, quiet hours
//   Data and memory              what it remembers, the accounts it can read, devices, safety
// Settings that also live in Details (name, model, daily help) are built by the same functions, so the two views cannot disagree; the
// ones that also live in Settings (Reach me, Appearance, Connections, Safety) read and write the same records. Two second levels sit
// under it: Standing instructions and Memory (the notebook, mounted from botsSectionMemory.js), each with Back to Settings.
// A save goes to PATCH /api/agents/{id} (the bot's own settings), one change at a time; nothing here holds a token.
import { panelSection, panelRow, panelSwitch, panelButton, panelNote } from './sidePanel.js';
import { getAppearance, updateAppearance } from './appearance.js';
import { KIP_STYLES, KIP_STYLE_NAMES } from './kipStyle.js';
import { createSettingsGroups } from './kipSettingsGroups.js';
import { calledKip } from './kipCompanion.js';
import { changeLevel } from './botsApprovalModel.js';
import { SETTING_GROUPS, APPROVALS, approvalOf, levelOf, REPLY_STYLES, CALL_MODES, callModeOf, voiceChoices, soulFacts, runsLine, pictureWords } from './kipSettingsModel.js';

const messageOf = error => String(error?.message || error).replace(/^\d+:\s*/, '') || 'Could not save. Try again.';

// d: { shell, make, request, write, agentId(), record(), panelData(), shared: { nameRow, modelRow, dailyRows }, lookWords(), navigate(target, opts), show(view), repaint(), canCall() }
export function createKipSettings(d) {
  const { shell, make } = d;
  let rec = null, soulFile = null, voices = null, realtime = null, channels = null, saving = false, problem = '', loaded = false, disposed = false, memory = null;
  const kipSection = group => SETTING_GROUPS.find(item => item.id === group)?.title || group;
  const settings = (section, extra = {}) => () => d.navigate?.('settings', { section, ...extra });

  async function load() {
    const id = d.agentId();
    if (!id) return;
    const [agent, voiceRead, realtimeRead, channelRead] = await Promise.allSettled([d.request(`/api/agents/${encodeURIComponent(id)}`), d.request('/api/agent-calls/voices'), d.request('/api/agent-calls/realtime-choices'), d.request('/api/channels')]);
    if (disposed) return;
    if (agent.status === 'fulfilled') { rec = agent.value?.agent || rec; soulFile = agent.value?.soul_file || soulFile; }
    voices = voiceRead.status === 'fulfilled' ? voiceChoices(voiceRead.value) : voices || [];
    realtime = realtimeRead.status === 'fulfilled' && Array.isArray(realtimeRead.value) ? realtimeRead.value : realtime || [];
    channels = channelRead.status === 'fulfilled' && Array.isArray(channelRead.value) ? channelRead.value : channels || [];
    if (agent.status === 'rejected' && !rec) problem = 'Could not load the settings. Try again in a moment.';
    loaded = true;
    d.repaint(); groups.redraw();
  }

  // One change at a time: send it, take the saved record back, tell the rest of the app.
  async function save(body) {
    const id = d.agentId();
    if (!id || saving) return false;
    saving = true; problem = ''; rec = { ...rec, ...body }; d.repaint(true);  // shown as chosen while it saves; a refusal reads the stored record back
    let ok = false;
    try {
      const saved = await d.write(`/api/agents/${encodeURIComponent(id)}`, 'PATCH', body);
      rec = { ...rec, ...saved };
      document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: { agentId: id, source: 'kip' } }));
      ok = true;
    } catch (error) {
      problem = messageOf(error);
      try { const again = await d.request(`/api/agents/${encodeURIComponent(id)}`); rec = again?.agent || rec; soulFile = again?.soul_file || soulFile; } catch { /* keeps what it had */ }
    } finally { saving = false; if (!disposed) { d.repaint(true); groups.redraw(true); } }
    return ok;
  }

  // How much Kip does without asking goes through the one path every bot's level takes: a lower one, or the one he already
  // has, at once; a higher one with the desktop app's own confirmation (botsApprovalModel.js).
  async function saveLevel(mode) {
    const id = d.agentId();
    if (!id || saving) return false;
    if (mode === levelOf(rec)) return true;
    const base = `/api/bots-approvals/${encodeURIComponent(id)}`;
    saving = true; problem = ''; d.repaint(true);
    let ok = false;
    try {
      const done = await changeLevel({ desktop: typeof window === 'undefined' ? null : window.jarvis?.botApprovals, post: (tail, body) => d.write(`${base}${tail}`, 'POST', body) },
        { view: await d.request(base), target: mode });
      ok = done.ok;
      if (!ok) problem = messageOf(done);
      rec = (await d.request(`/api/agents/${encodeURIComponent(id)}`))?.agent || rec;
      if (ok) document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: { agentId: id, source: 'kip' } }));
    } catch (error) { problem = messageOf(error); }
    finally { saving = false; if (!disposed) { d.repaint(true); groups.redraw(true); } }
    return ok;
  }

  const choice = (label, options, value, onPick, { disabled = false, id } = {}) => {
    const select = make('select', { class: 'kp-field kp-select', 'aria-label': label, id, disabled: disabled || saving }, options.map(item => make('option', { value: item.value, text: item.label, disabled: item.disabled })));
    select.value = options.some(item => item.value === value) ? value : options[0]?.value ?? '';
    select.addEventListener('change', () => onPick(select.value));
    return select;
  };
  const toggle = (label, on, patch, { disabled = false } = {}) => panelSwitch({ label, on, disabled: disabled || saving || !rec, onToggle: next => save(patch(next)) });

  // -- Settings ------------------------------------------------------------------------------------------------------------------
  // The designed page (kip_page): six lines, each opening its group as a card (kipSettingsGroups.js).
  const groups = createSettingsGroups({ shell, make, request: d.request, write: d.write, record: d.record, rec: () => rec, save, saveLevel, saving: () => saving,
    voices: () => voices, realtime: () => realtime, panelData: d.panelData, watch: d.watch, daily: () => d.daily?.(), dailyPatch: body => d.dailyPatch?.(body),
    reload: () => d.reload?.(), show: d.show, navigate: d.navigate, lookWords: d.lookWords, shownName: () => d.record().display_name || rec?.name || 'Kip' });
  function draw() {
    if (d.record().page?.designed) return groups.home();
    const record = d.record(), data = d.panelData() || {};
    const name = record.display_name || rec?.name || 'Kip', called = calledKip(record);
    const ready = !!rec;
    const sections = [];
    const head = make('p', { class: 'kp-set-intro', text: `Everything ${name} can be set to do, in one place. Changes save as you make them.` });

    // Look
    const style = getAppearance().kip;
    sections.push(panelSection(kipSection('look'), [
      panelRow({ title: 'Face', detail: record.picture ? pictureWords(record.picture) : d.lookWords(), tail: panelButton(record.picture ? 'Change' : 'Edit look', { onClick: () => d.show('look') }) }),
      d.shared.nameRow(),
      panelRow({ title: 'Kip style', detail: 'How Kip is drawn in the app', tail: choice('Kip style', KIP_STYLES.map(value => ({ value, label: KIP_STYLE_NAMES[value] })), style, value => updateAppearance({ kip: value }), { id: 'kp-style' }) })]));

    // Voice and calls
    const voiceList = voices || [];
    const mode = callModeOf(rec, realtime);
    sections.push(panelSection(kipSection('voice'), [
      panelRow({ title: 'Speak its replies', detail: voiceList.length ? 'It reads each reply aloud' : 'Saved. It speaks once a voice is connected', tail: toggle('Speak its replies', !!rec?.speak_replies, next => ({ speak_replies: next })) }),
      panelRow({ title: 'Voice', detail: voiceList.length ? 'Default uses Settings' : 'No voice connected',
        tail: choice('Voice', [{ value: '', label: voiceList.length ? 'Default voice' : 'None' }, ...voiceList.map(voice => ({ value: voice.id, label: voice.name }))], rec?.voice_id || '', value => save({ voice_id: value || null }), { disabled: !ready || !voiceList.length, id: 'kp-voice' }) }),
      panelRow({ title: 'Call mode', detail: mode.realtimeAvailable ? `How a call with ${called} is run` : 'Realtime needs a connected voice',
        tail: choice('Call mode', CALL_MODES.map(item => ({ ...item, disabled: item.value === 'realtime' && !mode.realtimeAvailable })), mode.value, value => save({ call_mode: value }), { disabled: !ready, id: 'kp-call-mode' }) }),
      panelRow({ title: 'Reach me', detail: `Phone, messages and where ${called} can call`, tail: panelButton('Open', { onClick: settings('reach-me') }) })]));

    // Behaviour
    const approval = approvalOf(levelOf(rec));
    const runs = runsLine(rec);
    const instructions = soulFacts(rec?.soul || rec?.instructions || '', soulFile);
    sections.push(panelSection(kipSection('behaviour'), [
      d.shared.modelRow(),
      panelRow({ title: 'Asks before acting', detail: approval.hint, wrap: true,
        tail: choice(`How much ${called} does without asking`, APPROVALS.map(item => ({ value: item.value, label: item.label })), approval.value, value => saveLevel(value), { disabled: !ready, id: 'kp-approval' }) }),
      panelRow({ title: 'Reply style', detail: `How ${called} words its replies`,
        tail: choice('Reply style', REPLY_STYLES, rec?.reply_style || 'default', value => save({ reply_style: value }), { disabled: !ready, id: 'kp-reply-style' }) }),
      panelRow({ title: 'Standing instructions', detail: ready ? instructions.text : 'Loading', tail: panelButton('Edit', { disabled: !ready, onClick: () => d.show('instructions') }) }),
      panelRow({ title: 'Daily limit', detail: ready ? runs.text : 'Loading',
        tail: choice('Runs a day', [6, 12, 24, 50, 100, 200, runs.cap].filter((value, at, list) => list.indexOf(value) === at).sort((a, b) => a - b).map(value => ({ value: String(value), label: String(value) })), String(runs.cap), value => save({ daily_run_cap: Number(value) }), { disabled: !ready, id: 'kp-run-cap' }) })]));

    // Notifications and proactive
    const channelList = (channels || []).map(item => ({ value: item.id, label: item.label || item.id }));
    const chosen = rec?.deliver_to_channel || '';
    sections.push(panelSection(kipSection('notify'), [
      panelRow({ title: 'Tell me when it needs me', detail: `Phone and desktop alerts from ${called}`, tail: toggle('Tell me when it needs me', rec?.notifications !== false, next => ({ notifications: next })) }),
      ...d.shared.dailyRows(),
      panelRow({ title: 'Reports to', detail: channelList.length ? 'Where its reports and questions reach you' : 'No channel connected. Reports stay in the app',
        tail: choice('Report to', [{ value: '', label: 'In the app only' }, ...channelList, ...(chosen && !channelList.some(item => item.value === chosen) ? [{ value: chosen, label: `${chosen} (not connected)` }] : [])], chosen, value => save({ deliver_to_channel: value || null }), { disabled: !ready, id: 'kp-deliver' }) }),
      panelRow({ title: 'App notifications', detail: 'Sounds and banners for the whole app', tail: panelButton('Open', { onClick: settings('notifications') }) })]));

    // Data and memory
    const accounts = (data.accounts || []).length;
    sections.push(panelSection(kipSection('data'), [
      panelRow({ title: 'Remember things', detail: 'Keep notes between chats', tail: toggle('Remember things', rec?.memory_enabled !== false, next => ({ memory_enabled: next })) }),
      panelRow({ title: 'Memory', detail: `What ${called} has written down`, tail: panelButton('Open', { onClick: () => d.show('memory') }) }),
      panelRow({ title: 'Accounts it can read', detail: accounts ? `${accounts} connected, read only` : 'None connected yet', tail: panelButton(accounts ? 'Manage' : 'Connect', { onClick: settings('connections') }) }),
      panelRow({ title: 'Devices', detail: `${(data.devices || []).length || 1} on this account`, tail: panelButton('See', { onClick: () => d.show('details', { section: 'devices' }) }) }),
      panelRow({ title: 'Recent activity', detail: 'What it did lately', tail: panelButton('See', { onClick: () => d.show('details', { section: 'activity' }) }) }),
      panelRow({ title: 'Safety', detail: `The kill switch that stops ${called} at once`, tail: panelButton('Open', { onClick: settings('safety') }) })]));

    shell.body.replaceChildren(...[head, ...sections, problem ? panelNote(problem, { error: true }) : null, loaded ? null : panelNote('Loading the rest of the settings')].filter(Boolean));
  }

  // -- Standing instructions ----------------------------------------------------------------------------------------------------
  function instructions() {
    const text = rec?.soul ?? rec?.instructions ?? '';
    const facts = soulFacts(text, soulFile);
    const area = make('textarea', { class: 'kp-text', id: 'kp-soul', rows: '12', 'aria-label': 'Standing instructions', spellcheck: 'true', disabled: facts.drift !== 'same' || !rec });
    area.value = text;
    const count = make('p', { class: 'sp-note', 'aria-live': 'polite', text: facts.text });
    const send = panelButton('Save', { kind: 'primary', disabled: true, onClick: async () => { if (await save({ soul: area.value })) { send.disabled = true; d.show('settings'); } } });
    area.addEventListener('input', () => {
      const now = soulFacts(area.value, soulFile);
      count.textContent = now.text; count.classList.toggle('is-error', now.over);
      send.disabled = saving || now.over || area.value === text;
    });
    shell.setActions([send]);
    shell.body.replaceChildren(...[
      panelNote(facts.drift === 'same' ? `What ${calledKip(d.record())} is always told, before every conversation. Changes apply to its next reply.` : 'The instructions file on disk was edited outside Kairos and no longer matches. Resolve that in Bots before editing them here.', { error: facts.drift !== 'same' }),
      area, count, problem ? panelNote(problem, { error: true }) : null].filter(Boolean));
  }

  // -- Memory ----------------------------------------------------------------------------------------------------------------------
  function memoryView() {
    memory?.destroy?.(); memory = null;
    const host = make('div', { class: 'kp-memory', 'data-memory-host': '' });
    shell.body.replaceChildren(host);
    const id = d.agentId();
    const ctx = { agentId: id, advanced: false, ensure: async () => [], flush: async () => ({ ok: true }), update: patch => save(patch),
      ui: { api: (path, options = {}) => d.request(path, options), toast: (text, kind) => { if (kind === 'error') { problem = text; } }, confirmDialog: async (...args) => (await import('./api.js')).confirmDialog(...args) } };
    import('./botsSectionMemory.js').then(async module => { if (!disposed && host.isConnected) memory = await module.mount(host, ctx); })
      .catch(() => { if (host.isConnected) host.replaceChildren(panelNote('Memory could not load. Try again.', { error: true })); });
  }

  const onAppearance = () => d.repaint(true);
  document.addEventListener('kairos:appearance', onAppearance);
  return { load, draw, instructions, memoryView, groups, rec: () => rec, saving: () => saving, clearProblem() { problem = ''; groups.reset(); },
    leave() { memory?.destroy?.(); memory = null; },
    dispose() { disposed = true; groups.dispose(); memory?.destroy?.(); document.removeEventListener('kairos:appearance', onAppearance); } };
}
