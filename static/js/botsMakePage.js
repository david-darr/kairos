// Making a bot as a page (2.4.0, host feature bots_redesign; Designs/Bots spec "Fifth set: making a bot").
//
// The "New bot" window tab (views/botsMake.js) and "New-bot defaults" (views/botsMakeDefaults.js) are this page. The new
// bot's character sits in the centre, dimmed until it has a name, with the name under it; Cancel and a gold Create sit
// in the top bar (in the page on remote). One 720 px column:
//   Start          the approved prompt bar ("Describe the bot or team you want"), then "Or start from": Blank, the four
//                  starting roles and the saved presets as tiles; "Ready-made bots" on the right of that line.
//   From a sentence a bot Draft tile (Discard, Edit, Create) or the 2.3.1 Team draft card (Discard, Install team).
//   Simple         Name (with its count), Job, Look (six colours and Edit look), the starting roles; "More options".
//   More options   Identity / Soul / Model / Routines / Access / Delivery, every field of today's advanced dialog.
// Nothing here is a new setting: the draft and the request are botsCreateModel.js, the request is the same
// POST /api/agents/configured (defaults: PUT /api/agents/defaults) the dialogs in botsCreate.js send.
import { api, el, toast, clearSharedReads } from './api.js';
import { icon } from './botsIcons.js';
import { botKip } from './botsKip.js';
import { agentAvatar } from './agentAvatar.js';
import { agentModelPicker } from './agentModelPicker.js';
import { listButton, hostTools } from './botsFrame.js';
import { createComposerBar, paintSend } from './chatComposerBar.js';
import { attachBarDictate } from './barDictate.js';
import { registerLeaveGuard } from './leaveGuard.js';
import * as M from './botsCreateModel.js';

const h = el;
const go = detail => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail }));
const announce = (name, detail = {}) => document.dispatchEvent(new CustomEvent(name, { detail }));
const SECTIONS = [['identity', 'Identity'], ['soul', 'Soul'], ['model', 'Model'], ['routines', 'Routines'], ['access', 'Access'], ['delivery', 'Delivery']];
const DEFAULTS_SECTIONS = [['identity', 'Identity'], ['soul', 'Soul'], ['routines', 'Routines'], ['access', 'Access']];
const COLOR_NAMES = { d9b260: 'Gold', b9d2e3: 'Powder', e8c39e: 'Sand', d99a92: 'Rose', b5c7a5: 'Sage', cdbfd9: 'Lilac' };
const APPROVALS = [['ask', 'Ask'], ['edits', 'Edits'], ['auto', 'Auto'], ['full', 'Full']];
const squash = text => String(text ?? '').split(/\s+/).filter(Boolean).join(' ');

// What a caller asked for (a ready-made bot, a preset, the gallery) rides to the page here: the page reads it once.
let pendingStart = null;
export function startMakePage(options = {}) { pendingStart = options; }
const takeStart = () => { const start = pendingStart; pendingStart = null; return start || {}; };

async function send(path, method, body) {
  let res;
  try { res = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); }
  catch { return { ok: false, status: 0, data: null }; }   // no connection: each caller says its own words, and its button works again
  finally { clearSharedReads(); }
  let data = null;
  try { data = await res.json(); } catch { /* an empty body */ }
  return { ok: res.ok, status: res.status, data };
}

async function loadBundle(defaultsMode) {
  const read = (path, fallback) => api(path, { toast: false }).catch(() => fallback);
  const [defaults, agents, presets, models, channels, integrations] = await Promise.all([
    // A save replaces every saved default: the defaults page needs them read before it can be drawn.
    read('/api/agents/defaults', defaultsMode ? null : { defaults: {}, suggested_name: '' }), read('/api/agents', []),
    defaultsMode ? [] : read('/api/agents/presets', []), defaultsMode ? [] : read('/api/models', []),
    defaultsMode ? [] : read('/api/channels', []), read('/api/integrations', []),
  ]);
  return { defaults, taken: (agents || []).map(a => a.name), presets: presets || [], models: models || [], channels: channels || [],
    integrations: (integrations || []).filter(i => i.kind === 'mcp_server') };
}

const lookFace = (spec, size) => agentAvatar({ id: 'draft', avatar: spec }, size);

// mode: 'create' | 'defaults'. Returns { dispose }.
export async function mountMakePage(root, { mode = 'create' } = {}) {
  const defaultsMode = mode === 'defaults';
  const start = takeStart();
  root.classList.add('bv-make');
  root.replaceChildren(h('p', { class: 'bv-quiet', role: 'status', text: 'Loading…' }));
  const bundle = await loadBundle(defaultsMode);
  if (!root.isConnected) return { dispose() {} };
  if (!bundle.defaults) {
    let page = null, left = false;
    root.replaceChildren(h('div', { class: 'bv-make-top' }, [listButton(),
      h('button', { type: 'button', class: 'bv-icon bv-page-back rd-press', 'aria-label': 'Back', onclick: () => { if (history.length > 1) history.back(); else go({ tab: 'botsHome' }); } }, [icon('chevron-left', { size: 16 })])]),
      h('p', { class: 'bv-quiet', role: 'alert', text: 'This page could not load.' }),
      h('button', { type: 'button', class: 'bv-btn rd-press', text: 'Try again', onclick: async () => { const made = await mountMakePage(root, { mode }); if (left) made.dispose(); else page = made; } }));
    return { dispose() { left = true; page?.dispose(); }, isDirty: () => !!page?.isDirty?.() };
  }

  const suggested = defaultsMode ? '' : M.freeName(bundle.defaults.suggested_name || '', bundle.taken);
  let draft = M.draftFromDefaults(bundle.defaults.defaults || {}, { suggestedName: '' });
  draft.approval_mode = draft.approval_mode || 'full';
  let view = defaultsMode ? 'more' : 'start', section = 'identity', chosen = 'blank';
  let dirty = false, busy = false, tried = false, sentence = null, disposed = false;
  void suggested;
  if (start.ready) { draft = M.applyReady(draft, start.ready); chosen = start.ready.id || 'ready'; view = 'more'; dirty = true; }
  else if (start.preset) { draft = M.applyStart(draft, start.preset); chosen = start.preset.id; view = 'form'; dirty = true; }
  if (draft.name) draft.name = M.freeName(draft.name, bundle.taken);
  draft.approval_mode = draft.approval_mode || 'full';

  const problems = () => M.validateDraft(draft, { taken: bundle.taken, mode: defaultsMode ? 'defaults' : 'create' });
  const touch = () => { dirty = true; paintHead(); paintTools(); };

  // -- the character and its name ----------------------------------------------------------------
  const faceHost = h('div', { class: 'bv-make-face' });
  const namePill = h('span', { class: 'bv-make-name' });
  let faceSpec = '';
  function paintHead() {
    // While a sentence's bot Draft tile shows, the character above is that draft (as drawn).
    const shown = sentence?.kind === 'bot' ? botDraftFrom(sentence.draft) : draft;
    const spec = JSON.stringify(shown.avatar);
    if (spec !== faceSpec) { faceSpec = spec; faceHost.replaceChildren(botKip({ id: 'draft', name: shown.name, avatar: shown.avatar }, { size: 56, state: 'idle' })); }
    const name = squash(shown.name);
    faceHost.classList.toggle('is-dim', !name && !defaultsMode);
    namePill.textContent = defaultsMode ? 'New-bot defaults' : name || 'New bot';
    namePill.classList.toggle('is-dim', !name && !defaultsMode);
  }

  // -- the top bar: Cancel, gold Create (Clear defaults, Cancel, Save) -------------------------------
  const tools = h('span', { class: 'bv-make-tools' });
  const createBtn = h('button', { type: 'button', class: 'bv-btn is-gold rd-press', 'data-action': 'create' }, [icon('check', { size: 14 }), h('span', { text: defaultsMode ? 'Save' : 'Create' })]);
  const cancelBtn = h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'cancel', text: 'Cancel', onclick: () => leave() });
  const clearBtn = defaultsMode ? h('button', { type: 'button', class: 'bv-btn is-danger rd-press', 'data-action': 'clear-defaults', text: 'Clear defaults', onclick: () => clearDefaults() }) : null;
  tools.append(...[clearBtn, cancelBtn, createBtn].filter(Boolean));
  createBtn.addEventListener('click', () => submit());
  function paintTools() { createBtn.disabled = busy; createBtn.querySelector('span').textContent = busy ? (defaultsMode ? 'Saving…' : 'Creating…') : (defaultsMode ? 'Save' : 'Create'); }
  const toolsSlot = h('span', { class: 'bv-make-slot' });
  const unhost = hostTools(tools, toolsSlot);

  // -- leaving -------------------------------------------------------------------------------------
  function askDiscard() {
    return new Promise(resolve => {
      const pop = h('div', { class: 'bv-pop', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'bv-discard-title' }, [
        h('h3', { id: 'bv-discard-title', text: 'Discard this draft?' }),
        h('p', { text: defaultsMode ? 'Nothing has been saved yet.' : 'Nothing has been created yet.' }),
        h('div', { class: 'bv-actions' }, [
          h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'keep', text: 'Keep editing', onclick: () => done(false) }),
          h('button', { type: 'button', class: 'bv-btn is-danger rd-press', 'data-action': 'discard', text: 'Discard draft', onclick: () => done(true) })])]);
      const scrim = h('div', { class: 'bv-scrim' }, [pop]);
      const key = event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); done(false); } };
      function done(yes) { document.removeEventListener('keydown', key, true); scrim.remove(); resolve(yes); }
      document.addEventListener('keydown', key, true);
      root.append(scrim);
      pop.querySelector('[data-action="keep"]').focus();
    });
  }
  const unguard = registerLeaveGuard(async () => (!dirty || busy ? true : askDiscard().then(yes => { if (yes) dirty = false; return yes; })));
  async function leave() {
    if (dirty && !(await askDiscard())) return;
    dirty = false;
    if (history.length > 1) history.back(); else go({ tab: 'botsHome' });
  }

  // -- fields ----------------------------------------------------------------------------------------
  function field({ title, hint = '', key, maxLength = 0, long = false, rows = 2, placeholder = '', bytes = false, count = false, autofocus = false }) {
    const input = long ? h('textarea', { rows: String(rows), placeholder, 'aria-label': title }) : h('input', { type: 'text', placeholder, 'aria-label': title, maxlength: maxLength ? String(maxLength) : undefined, autocomplete: 'off' });
    input.value = draft[key] || '';
    const counter = count ? h('span', { class: 'bv-field-count' }) : null;
    const limit = maxLength;
    const paintCount = () => { if (counter) { const used = bytes ? M.byteLength(input.value) : input.value.length; counter.textContent = `${used.toLocaleString('en-US')} / ${limit.toLocaleString('en-US')}`; counter.classList.toggle('is-over', used > limit); } };
    const error = h('p', { class: 'bv-field-error', role: 'alert' });
    const node = h('label', { class: 'bv-field', 'data-field': key }, [h('span', { class: 'bv-field-head' }, [h('span', { class: 'bv-field-title' }, [title, hint ? h('span', { class: 'bv-faint', text: ` ${hint}` }) : null]), counter]), input, error]);
    input.addEventListener('input', () => {
      if (bytes) { const clipped = M.clipBytes(input.value, limit); if (clipped !== input.value) input.value = clipped; }
      draft[key] = input.value; if (key === 'name') draft.nameTouched = true;
      paintCount(); node.classList.remove('is-error'); error.textContent = ''; touch();
    });
    node.showError = message => { node.classList.toggle('is-error', !!message); error.textContent = message || ''; };
    paintCount();
    if (autofocus) queueMicrotask(() => input.focus({ preventScroll: true }));
    return node;
  }

  function lookRow() {
    const swatches = M.COLOR_KEYS.map(key => {
      const on = M.colorOf(draft.avatar) === `#${key}`;
      const b = h('button', { type: 'button', role: 'radio', class: 'bv-swatch rd-press', 'data-color': key, 'aria-label': COLOR_NAMES[key], title: COLOR_NAMES[key], 'aria-checked': String(on), tabindex: on ? '0' : '-1',
        onclick: () => { draft.avatar = M.look(key, draft.avatar.shape, draft.avatar.acc, draft.avatar); touch(); paint(); } });
      b.style.setProperty('--swatch', `#${key}`);
      return b;
    });
    const edit = h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'edit-look' }, [icon('pencil', { size: 13 }), 'Edit look']);
    edit.addEventListener('click', () => {
      // The look sheet as drawn; a new bot has only the Kip look rows (no expression or picture yet).
      import('./botsLookSheet.js').then(({ openLookSheet }) => openLookSheet({ agent: { avatar: draft.avatar }, draft: true,
        onSave: ({ avatar }) => { draft.avatar = M.lookOf(avatar); touch(); paint(); } }));
    });
    return h('div', { class: 'bv-tile bv-make-row', 'data-row': 'look' }, [h('span', { class: 'bv-row-title', text: 'Look' }),
      h('span', { class: 'bv-ac-right' }, [h('span', { class: 'bv-swatches', role: 'radiogroup', 'aria-label': 'Body colour' }, swatches), edit])]);
  }

  // -- starting roles ----------------------------------------------------------------------------------
  function pickStart(item) {
    chosen = item?.id || 'blank';
    draft = Object.assign(draft, item ? M.applyStart(draft, item, { kind: 'preset' }) : M.applyStart(draft, { name: '', role: '', blurb: '', soul: '' }, { kind: 'preset' }));
    if (!item) draft.origin = { kind: 'blank' };
    if (!draft.nameTouched && draft.name) draft.name = M.freeName(draft.name, bundle.taken);
    if (view === 'start') view = 'form';
    touch(); paint();
  }
  function startTiles() {
    const tile = (item, { hint, deletable = false } = {}) => {
      const id = item?.id || 'blank';
      const face = item ? (item.avatar || item.color ? lookFace(item.avatar || M.look(String(item.color || '').replace('#', '') || undefined), 26) : botKip({ id, name: item.name }, { size: 26, state: 'idle' })) : h('span', { class: 'bv-make-plus', 'aria-hidden': 'true' }, [icon('plus', { size: 14 })]);
      const pick = h('button', { type: 'button', class: 'bv-start rd-press', 'data-start': id, 'aria-pressed': String(view !== 'start' && chosen === id), onclick: () => pickStart(item) }, [
        face, h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: item?.name || 'Blank' }), h('span', { class: 'bv-row-detail', text: hint ?? (item ? item.role : 'Start from nothing') })])]);
      const node = h('div', { class: 'bv-start-tile' }, [pick]);
      if (deletable) node.append(h('button', { type: 'button', class: 'bv-icon rd-press', 'aria-label': `Delete the ${item.name} preset`, onclick: async () => {
        const result = await send(`/api/agents/presets/${encodeURIComponent(item.id)}`, 'DELETE');
        if (!result.ok) { toast(result.data?.detail || 'The preset could not be deleted.', 'error'); return; }
        bundle.presets = bundle.presets.filter(p => p.id !== item.id); if (chosen === item.id) chosen = 'blank'; paint();
      } }, [icon('x', { size: 14 })]));
      return node;
    };
    return h('div', { class: 'bv-starts' }, [tile(null), ...M.STARTERS.map(s => tile(s)), ...bundle.presets.map(p => tile(p, { hint: p.role || 'Your saved preset', deletable: true }))]);
  }
  const lineHead = (title, linkText, onLink) => h('div', { class: 'bv-make-line' }, [h('h3', { text: title }),
    linkText ? h('button', { type: 'button', class: 'bv-quiet-link rd-press', text: linkText, onclick: onLink }) : null]);

  // -- the prompt bar and a draft from a sentence --------------------------------------------------------
  const bar = createComposerBar({ placeholder: 'Describe the bot or team you want', label: 'Describe the bot or team you want' });
  bar.bar.classList.add('bv-make-bar');
  bar.input.addEventListener('input', () => { bar.input.style.height = 'auto'; bar.input.style.height = `${Math.min(bar.input.scrollHeight, 160)}px`; });
  bar.input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); describe(); } });
  bar.send.addEventListener('click', () => describe());
  bar.plus.addEventListener('click', () => openGallery());
  const stopDictate = attachBarDictate(bar.mic, bar.input);
  let sending = false;
  async function describe() {
    const text = bar.input.value.trim();
    if (!text || sending) return;
    sending = true; paintSend(bar.send, true);
    const result = await send('/api/agents/draft', 'POST', { description: text });
    sending = false; paintSend(bar.send, false);
    if (disposed) return;
    if (result.status === 409) {   // no model is connected: the guide, and the sentence stays to send again
      import('./modelSetup.js').then(m => m.openModelSetup({ onConnected: () => { if (!disposed) describe(); } }));
      return;
    }
    if (!result.ok) { toast(result.status === 404 ? 'Drafting from a sentence is not available on this Kairos yet.' : result.data?.detail || 'No draft came back. Try saying it another way.', 'error'); return; }
    if (result.data?.kind === 'team' && result.data.draft_id) {
      const team = await api(`/api/bot-lifecycle/team-drafts/${encodeURIComponent(result.data.draft_id)}`, { toast: false }).catch(() => null);
      sentence = { kind: 'team', id: result.data.draft_id, team: team || result.data };
    } else if (result.data?.draft) sentence = { kind: 'bot', draft: result.data.draft };
    dirty = true; paint();
  }
  function botDraftFrom(raw) {
    const next = M.applyStart(M.draftFromDefaults(bundle.defaults.defaults || {}), { ...(raw.profile || raw), id: 'sentence' }, { kind: 'preset' });
    next.origin = { kind: 'sentence' };
    if (Array.isArray(raw.routines)) next.routines = raw.routines.map(r => ({ ...M.blankRoutine(), ...r }));
    if (Array.isArray(raw.memory_seed)) next.memory_seed = raw.memory_seed;
    next.approval_mode = APPROVALS.some(([v]) => v === raw.approval_mode) ? raw.approval_mode : 'full';
    if (raw.profile?.color) next.avatar = M.look(String(raw.profile.color).replace('#', ''));
    next.name = M.freeName(next.name || '', bundle.taken);
    return next;
  }
  function sentenceTile() {
    if (sentence.kind === 'bot') {
      const d = botDraftFrom(sentence.draft);
      const routine = d.routines[0];
      const when = routine ? (routine.schedule_kind === 'interval' ? `Every ${routine.hours || 6} hours` : `Every day · ${clock(routine.run_time || '08:00')}`) : '';
      return h('section', { class: 'bv-tile bv-draft', 'data-draft': 'bot' }, [
        h('div', { class: 'bv-draft-head' }, [lookFace(d.avatar, 28), h('span', {}, [h('span', { class: 'bv-gold-word', text: 'Draft' }), h('strong', { text: d.name || 'New bot' })])]),
        h('div', { class: 'bv-ac-row' }, [h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: 'Job' }), h('span', { class: 'bv-row-detail', text: d.role || '' })])]),
        routine ? h('div', { class: 'bv-ac-row' }, [h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: 'Routine' }), h('span', { class: 'bv-row-detail', text: routine.name || routine.prompt || '' })]), h('span', { class: 'bv-chip is-on', text: when })]) : null,
        h('div', { class: 'bv-ac-row' }, [h('span', { class: 'bv-row-title', text: 'Approvals' }), h('span', { class: 'bv-chip is-on', text: APPROVALS.find(([v]) => v === d.approval_mode)?.[1] || 'Full' })]),
        h('div', { class: 'bv-actions' }, [
          h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'discard', text: 'Discard', onclick: () => { sentence = null; paint(); } }),
          h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'edit', onclick: () => { draft = d; chosen = ''; sentence = null; view = 'more'; section = 'identity'; touch(); paint(); } }, [icon('pencil', { size: 13 }), 'Edit']),
          h('button', { type: 'button', class: 'bv-btn is-gold rd-press', 'data-action': 'create-draft', onclick: () => { draft = d; submit(); } }, [icon('check', { size: 14 }), 'Create'])])]);
    }
    const team = sentence.team || {};
    const bots = Array.isArray(team.bots) ? team.bots : [];
    const rooms = Array.isArray(team.rooms) ? team.rooms : [];
    const install = h('button', { type: 'button', class: 'bv-btn is-gold rd-press', 'data-action': 'install' }, [icon('check', { size: 14 }), 'Install team']);
    install.addEventListener('click', async () => {
      install.disabled = true;
      try {
        const status = await api(`/api/bot-lifecycle/team-drafts/${encodeURIComponent(sentence.id)}/install`, { method: 'POST' });
        dirty = false; announce('jarvis:agents-changed');
        const room = status?.rooms?.[0]?.id || status?.room_id;
        go(room ? { tab: 'botsRoom', roomId: room } : { tab: 'botsTeamMap' });
      } catch { install.disabled = false; }
    });
    return h('section', { class: 'bv-tile bv-draft', 'data-draft': 'team' }, [
      h('div', { class: 'bv-draft-head' }, [h('span', {}, [h('span', { class: 'bv-gold-word', text: 'Team draft' }), h('strong', { text: team.team || rooms[0]?.name || 'New team' })]),
        h('span', { class: 'bv-faint', text: `${bots.length} bot${bots.length === 1 ? '' : 's'} · ${rooms.length} room${rooms.length === 1 ? '' : 's'}` })]),
      ...bots.map(bot => h('div', { class: 'bv-ac-row', 'data-bot': bot.key || bot.name }, [lookFace(bot.avatar || M.look(String(bot.color || '').replace('#', '') || undefined), 28),
        h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: bot.name }), h('span', { class: 'bv-row-detail', text: bot.role || '' })])])),
      h('div', { class: 'bv-actions' }, [h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'discard', text: 'Discard', onclick: () => { sentence = null; paint(); } }), install])]);
  }

  // -- the ready-made bots ---------------------------------------------------------------------------------
  let closeGallery = null;
  async function openGallery() {
    const { loadReadyBots } = await import('./botsGallery.js');
    let data;
    try { data = await loadReadyBots(); } catch (error) { toast(error.message, 'error'); return; }
    let active = 'all';
    const chips = h('div', { class: 'bv-chips', role: 'tablist', 'aria-label': 'Categories' });
    const grid = h('div', { class: 'bv-ready-grid' });
    const sheet = h('div', { class: 'bv-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Ready-made bots' }, [
      h('div', { class: 'bv-sheet-head' }, [h('h2', { text: 'Ready-made bots' }), h('button', { type: 'button', class: 'bv-icon rd-press', 'aria-label': 'Close', onclick: () => close() }, [icon('x', { size: 16 })])]),
      chips, grid]);
    const scrim = h('div', { class: 'bv-scrim is-top' }, [sheet]);
    const key = event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } };
    function close() { document.removeEventListener('keydown', key, true); scrim.remove(); closeGallery = null; }
    closeGallery = close;
    function paintGallery() {
      chips.replaceChildren(...[{ id: 'all', label: 'All' }, ...data.categories].map(c => h('button', { type: 'button', role: 'tab', class: 'bv-chip rd-press', 'data-category': c.id, 'aria-selected': String(c.id === active), text: c.label, onclick: () => { active = c.id; paintGallery(); } })));
      grid.replaceChildren(...data.bots.filter(p => active === 'all' || p.category === active).map(persona => h('article', { class: 'bv-ready', 'data-ready': persona.id }, [
        h('div', { class: 'bv-ready-top' }, [agentAvatar({ id: persona.id, avatar: M.look(persona.look?.color, persona.look?.shape, persona.look?.acc, persona.look) }, 30),
          h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: persona.name }), h('span', { class: 'bv-row-detail', text: persona.role })]),
          h('button', { type: 'button', class: 'bv-btn rd-press', 'aria-label': `Add ${persona.name}`, onclick: () => { close(); draft = M.applyReady(draft, persona); draft.name = M.freeName(draft.name, bundle.taken); chosen = persona.id; view = 'form'; touch(); paint(); } }, [icon('plus', { size: 13 }), 'Add'])]),
        persona.try_asking ? h('p', { class: 'bv-ready-try' }, [h('span', { class: 'bv-faint', text: 'Try asking' }), h('span', { text: `“${persona.try_asking}”` })]) : null])));
    }
    paintGallery();
    document.addEventListener('keydown', key, true);
    scrim.addEventListener('click', event => { if (event.target === scrim) close(); });
    // Above the whole window (the Bots list card included), like the look sheet.
    const page = root.getBoundingClientRect();
    if (page.width > 820) scrim.style.paddingLeft = `${Math.round(page.left)}px`;
    document.body.append(scrim);
    sheet.querySelector('.bv-chip')?.focus();
  }

  // -- More options -------------------------------------------------------------------------------------------
  const seg = (label, options, value, onPick, attrs = {}) => h('div', { class: 'bv-seg', role: 'radiogroup', 'aria-label': label, ...attrs }, options.map(([v, text]) =>
    h('button', { type: 'button', role: 'radio', class: 'rd-press', 'data-value': v, 'aria-checked': String(v === value), text, onclick: () => onPick(v) })));
  const switchBtn = (label, on, onFlip) => { const b = h('button', { type: 'button', role: 'switch', class: 'bv-switch rd-press', 'aria-label': label, 'aria-checked': String(!!on) }, [h('i')]);
    b.addEventListener('click', () => { const next = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', String(next)); onFlip(next); }); return b; };
  const switchRow = (title, detail, on, onFlip) => h('div', { class: 'bv-ac-row' }, [h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: title }), detail ? h('span', { class: 'bv-row-detail', text: detail }) : null]), switchBtn(title, on, onFlip)]);
  const subHead = title => h('div', { class: 'bv-make-line' }, [h('h3', { text: title })]);
  const clock = hhmm => { const [hh, mm] = String(hhmm || '08:00').split(':').map(Number); const d = new Date(2000, 0, 1, hh || 0, mm || 0); return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).toLowerCase(); };

  let modelPicker = null;
  function modelSection() {
    if (!modelPicker) modelPicker = agentModelPicker(bundle.models, draft.model, () => { draft.model = modelPicker.get(); draft.modelTouched = true; touch(); paintModel(); });
    const [connection, version] = modelPicker.root.querySelectorAll('select');
    const effortSelect = modelPicker.root.querySelectorAll('select')[2];
    const custom = modelPicker.root.querySelector('input');
    const list = h('div', { class: 'bv-tile bv-models' });
    const effortRow = h('div', { class: 'bv-tile bv-make-row', 'data-row': 'effort' });
    const customRow = h('div', { class: 'bv-tile bv-make-row', 'data-row': 'custom', hidden: true }, [h('span', { class: 'bv-row-title', text: 'Exact model ID' }), custom]);
    const set = (select, value) => { select.value = value; select.dispatchEvent(new Event('change')); };
    function paintModel() {
      const groups = [...connection.options].map(option => {
        const on = option.value === connection.value;
        const rows = on ? [...version.options].map(v => h('button', { type: 'button', class: `bv-model rd-press${version.value === v.value ? ' is-on' : ''}`, 'data-model': v.value, 'aria-pressed': String(version.value === v.value), onclick: () => set(version, v.value) },
          [icon('sparkles', { size: 14 }), h('span', { text: v.textContent }), v.title ? h('span', { class: 'bv-faint', text: v.title }) : null, version.value === v.value ? icon('check', { size: 14 }) : null])) : [];
        return h('div', { class: 'bv-model-group' }, [h('button', { type: 'button', class: `bv-model-head rd-press${on ? ' is-on' : ''}`, 'aria-pressed': String(on), text: option.textContent, onclick: () => { if (!on) set(connection, option.value); } }), ...rows]);
      });
      list.replaceChildren(...groups);
      const levels = [...effortSelect.options].filter(o => o.value).map(o => [o.value, o.textContent.replace(/^./, c => c.toUpperCase())]);
      effortRow.hidden = !levels.length;
      effortRow.replaceChildren(h('span', { class: 'bv-row-title', text: 'Thinking effort' }), seg('Thinking effort', levels, effortSelect.value, v => set(effortSelect, effortSelect.value === v ? '' : v)));
      customRow.hidden = version.value !== '__custom__';
    }
    new MutationObserver(() => paintModel()).observe(version, { childList: true });
    paintModel();
    return [list, customRow, effortRow];
  }

  const nameFrom = text => { const words = String(text || '').replace(/\s+/g, ' ').trim().replace(/[.,;:!?].*$/, '').split(' ').slice(0, 6).join(' '); return words.length > 60 ? `${words.slice(0, 59)}…` : words; };
  function routinesSection() {
    const tiles = draft.routines.map((r, index) => {
      const time = h('input', { type: 'time', value: r.run_time || '08:00', 'aria-label': `Routine ${index + 1} time`, class: 'bv-chip-input' });
      const hours = h('input', { type: 'number', min: '1', value: String(r.hours || 6), 'aria-label': `Routine ${index + 1} hours`, class: 'bv-chip-input' });
      time.hidden = r.schedule_kind === 'interval'; hours.hidden = r.schedule_kind !== 'interval';
      time.addEventListener('input', () => { r.run_time = time.value; touch(); });
      hours.addEventListener('input', () => { r.hours = Number(hours.value) || 0; touch(); });
      // The board has no Name field: a routine you write is named from what it checks (a ready-made one keeps its name).
      const what = h('input', { type: 'text', 'aria-label': `Routine ${index + 1}: what to check`, placeholder: 'What to check, and what counts as worth telling you' }); what.value = r.prompt || '';
      what.addEventListener('input', () => { r.prompt = what.value; if (r.autoName || !r.name) { r.name = nameFrom(what.value); r.autoName = true; } touch(); });
      return h('section', { class: 'bv-tile bv-routine', 'data-routine': r.key }, [
        h('div', { class: 'bv-ac-row' }, [h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: 'Create this routine' }), h('span', { class: 'bv-row-detail', text: r.enabled !== false ? 'Made together with the bot' : 'Left off, it is not made' })]),
          h('span', { class: 'bv-ac-right' }, [switchBtn('Create this routine', r.enabled !== false, v => { r.enabled = v; touch(); paint(); }),
            r.added ? h('button', { type: 'button', class: 'bv-icon rd-press', 'aria-label': `Remove routine ${index + 1}`, onclick: () => { draft.routines.splice(index, 1); touch(); paint(); } }, [icon('x', { size: 14 })]) : null])]),
        h('label', { class: 'bv-field' }, [h('span', { class: 'bv-field-title', text: 'What to check' }), what]),
        h('div', { class: 'bv-ac-row' }, [h('span', { class: 'bv-row-title', text: 'Schedule' }), h('span', { class: 'bv-ac-right' }, [
          seg('Schedule', [['daily', 'Every day at'], ['interval', 'Every N hours']], r.schedule_kind, v => { r.schedule_kind = v; touch(); paint(); }), time, hours])]),
        h('div', { class: 'bv-ac-row' }, [h('span', { class: 'bv-row-title', text: 'Report' }), seg('Report', [['always', 'Every time'], ['notable', 'Only when notable']], r.report_when, v => { r.report_when = v; touch(); paint(); })])]);
    });
    const add = h('button', { type: 'button', class: 'bv-btn rd-press bv-make-add', 'data-action': 'add-routine', onclick: () => {
      if (draft.routines.length >= M.LIMITS.routines) { toast(`A bot can start with ${M.LIMITS.routines} routines at most.`, 'error'); return; }
      draft.routines.push({ ...M.blankRoutine(), added: true }); touch(); paint(); } }, [icon('calendar-clock', { size: 13 }), 'Add a routine']);
    return [...tiles, add];
  }

  function soulSection() {
    const notes = draft.memory_seed.map((note, index) => {
      const pick = h('select', { class: 'bv-chip', 'aria-label': `Note ${index + 1} section` }, M.SEED_SECTIONS.map(s => h('option', { value: s, text: s })));
      pick.value = M.SEED_SECTIONS.includes(note.section) ? note.section : M.SEED_SECTIONS[0]; note.section = pick.value;
      pick.addEventListener('change', () => { note.section = pick.value; touch(); });
      const text = h('input', { type: 'text', 'aria-label': `Note ${index + 1}`, placeholder: 'Something it should already know' }); text.value = note.text || '';
      text.addEventListener('input', () => { note.text = text.value; touch(); });
      return h('div', { class: 'bv-ac-row bv-note' }, [pick, text, h('button', { type: 'button', class: 'bv-icon rd-press', 'aria-label': `Remove note ${index + 1}`, onclick: () => { draft.memory_seed.splice(index, 1); touch(); paint(); } }, [icon('x', { size: 14 })])]);
    });
    return [field({ title: 'Standing instructions', key: 'soul', long: true, rows: 6, maxLength: M.LIMITS.soulBytes, bytes: true, count: true }),
      h('section', { class: 'bv-tile' }, [h('div', { class: 'bv-ac-row' }, [h('span', { class: 'bv-row-title', text: 'Starting notes' }),
        h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'add-note', onclick: () => { draft.memory_seed.push({ section: M.SEED_SECTIONS[0], text: '' }); touch(); paint(); root.querySelector('.bv-note:last-child input')?.focus(); } }, [icon('plus', { size: 13 }), 'Add a note'])]),
      ...notes])];
  }

  function accessSection() {
    const out = [];
    if (!defaultsMode) out.push(subHead('Approval'), h('div', { class: 'bv-tile bv-make-row', 'data-row': 'approvals' }, [h('span', { class: 'bv-row-title', text: 'Approvals' }),
      seg('Approvals', APPROVALS, draft.approval_mode, v => { draft.approval_mode = v; touch(); paint(); })]));
    out.push(subHead('Habits'), h('section', { class: 'bv-tile' }, [
      switchRow('Stay signed in', 'Keep the sites it logs into between runs', draft.keep_signed_in, v => { draft.keep_signed_in = v; touch(); }),
      switchRow('Keep its own notes tidy', 'It reviews and cleans up what it remembers', draft.memory_upkeep, v => { draft.memory_upkeep = v; touch(); })]));
    if (!defaultsMode) {
      const servers = bundle.integrations;
      const all = draft.integration_ids === null || draft.integration_ids === undefined;
      out.push(subHead('Tool servers'), h('section', { class: 'bv-tile' }, [
        switchRow('Every connected tool server', servers.length ? 'Turn off to pick which ones this bot may use' : 'None are connected yet. Add one in Settings > Connectors', all, v => { draft.integration_ids = v ? null : servers.map(s => s.id); touch(); paint(); }),
        ...(all ? [] : servers.map(s => h('div', { class: 'bv-ac-row' }, [h('span', { class: 'bv-row-icon', 'aria-hidden': 'true' }, [icon(/mail|gmail/i.test(s.id + s.name) ? 'inbox' : 'folder', { size: 14 })]), h('span', { class: 'bv-row-title', text: s.name }),
          switchBtn(s.name, draft.integration_ids.includes(s.id), v => { const set = new Set(draft.integration_ids); if (v) set.add(s.id); else set.delete(s.id); draft.integration_ids = [...set]; touch(); })])))]));
    }
    return out;
  }

  function deliverySection() {
    const options = [['', 'In the app only'], ...bundle.channels.map(c => [c.id, c.label || c.id])];
    // As drawn: one row, the places as a switch beside "Reports go to". A long list of channels keeps the list form.
    if (options.length <= 4) return [h('section', { class: 'bv-tile' }, [h('div', { class: 'bv-ac-row bv-deliver' }, [h('span', { class: 'bv-row-title', text: 'Reports go to' }),
      seg('Reports go to', options, draft.deliver_to_channel || '', v => { draft.deliver_to_channel = v; touch(); paint(); }, { 'data-delivery': 'true' })])])];
    return [h('section', { class: 'bv-tile' }, [h('div', { class: 'bv-ac-row' }, [h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: 'Reports go to' }), h('span', { class: 'bv-row-detail', text: 'Where its reports and questions reach you' })])]),
      ...options.map(([id, label]) => h('button', { type: 'button', class: `bv-model rd-press${(draft.deliver_to_channel || '') === id ? ' is-on' : ''}`, 'data-channel': id || 'app', 'aria-pressed': String((draft.deliver_to_channel || '') === id),
        onclick: () => { draft.deliver_to_channel = id; touch(); paint(); } }, [icon(id ? 'hash' : 'monitor', { size: 14 }), h('span', { text: label }), (draft.deliver_to_channel || '') === id ? icon('check', { size: 14 }) : null]))])];
  }

  function identitySection() {
    return [
      defaultsMode ? null : field({ title: 'Name', key: 'name', maxLength: M.LIMITS.name, count: true, autofocus: !draft.name }),
      field({ title: 'Job', hint: defaultsMode ? '' : 'What is this bot for?', key: 'role', maxLength: M.LIMITS.role, placeholder: defaultsMode ? 'What is this bot for?' : '' }),
      field({ title: 'Introduction', hint: 'A short line about who it is.', key: 'blurb', long: true, rows: 2, maxLength: M.LIMITS.blurb }),
      field({ title: 'Group', hint: defaultsMode ? '' : 'Optional', key: 'section', maxLength: M.LIMITS.section, placeholder: defaultsMode ? 'Optional' : 'e.g. New postings' }),
      lookRow()].filter(Boolean);
  }

  // -- drawing ------------------------------------------------------------------------------------------------
  const body = h('div', { class: 'bv-make-body' });
  function paint() {
    if (disposed) return;
    paintHead();
    const list = defaultsMode ? DEFAULTS_SECTIONS : SECTIONS;
    let nodes;
    if (view === 'start') {
      nodes = [h('div', { class: 'bv-make-barhost' }, [bar.bar]), sentence ? sentenceTile() : null,
        sentence ? null : lineHead('Or start from', 'Ready-made bots', () => openGallery()), sentence ? null : startTiles()];
    } else if (view === 'form') {
      nodes = [field({ title: 'Name', key: 'name', maxLength: M.LIMITS.name, count: true, autofocus: true }),
        field({ title: 'Job', hint: 'What is this bot for?', key: 'role', maxLength: M.LIMITS.role }),
        lookRow(), lineHead('Started from', 'More options', () => { view = 'more'; section = 'identity'; paint(); }), startTiles()];
    } else {
      const switcher = seg('Sections', list, section, v => { section = v; paint(); }, { class: 'bv-seg bv-make-seg' });
      const parts = { identity: identitySection, soul: soulSection, model: modelSection, routines: routinesSection, access: accessSection, delivery: deliverySection }[section]();
      nodes = [switcher, ...parts];
    }
    body.replaceChildren(...nodes.filter(Boolean));
    if (tried) showProblems();
  }
  function showProblems() {
    const list = problems();
    body.querySelectorAll('.bv-field').forEach(node => node.showError?.(list.find(p => p.field === node.dataset.field)?.message || ''));
    return list;
  }

  // -- Create / Save / Clear defaults ------------------------------------------------------------------------
  async function submit() {
    if (busy) return;
    tried = true;
    const list = problems();
    if (list.length) {
      const first = list[0];
      if (first.field === 'name' && view === 'start') view = 'form';
      const where = { name: 'identity', role: 'identity', blurb: 'identity', section: 'identity', soul: 'soul', memory_seed: 'soul' }[first.field];
      if (view === 'more' && where) section = where;
      paint();
      const shown = showProblems();
      if (!body.querySelector('.bv-field.is-error')) toast(shown[0]?.message || first.message, 'error');
      body.querySelector('.bv-field.is-error input, .bv-field.is-error textarea')?.focus();
      return;
    }
    busy = true; paintTools();
    try {
      if (defaultsMode) {
        const result = await send('/api/agents/defaults', 'PUT', { defaults: M.defaultsFromDraft(draft, bundle.defaults.defaults) });
        if (!result.ok) throw new Error(result.data?.detail || 'The defaults could not be saved.');
        dirty = false; toast('Saved. New bots start with these.', 'success');
        go({ tab: 'botsHome' });
        return;
      }
      const payload = M.buildPayload(draft, { advanced: true });
      payload.approval_mode = APPROVALS.some(([v]) => v === draft.approval_mode) ? draft.approval_mode : 'full';
      const result = await send('/api/agents/configured', 'POST', payload);
      if (!result.ok) {
        const failure = M.describeFailure(result.status, result.data || {});
        toast(failure.text, 'error');
        if (failure.partial) announce('jarvis:agents-changed');
        return;
      }
      const { agent, warnings = [] } = result.data;
      dirty = false;
      announce('jarvis:agents-changed', { agentId: agent.id });
      toast(warnings.length ? `${agent.name} was created. ${warnings.join(' ')}` : `${agent.name} is ready`, warnings.length ? 'error' : 'success');
      // After Create, the new bot's chat opens on a new chat.
      go({ tab: 'botsShell', agentId: agent.id });
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      busy = false; if (!disposed) paintTools();
    }
  }
  async function clearDefaults() {
    const result = await send('/api/agents/defaults', 'PUT', { defaults: {} });
    if (!result.ok) { toast(result.data?.detail || 'The defaults could not be cleared.', 'error'); return; }
    dirty = false; toast('New bots start blank again', 'success'); go({ tab: 'botsHome' });
  }

  root.replaceChildren(h('div', { class: 'bv-make-top' }, [listButton(),
    // Back, as drawn (no title beside it); it leaves as Cancel does, asking first when there are changes.
    h('button', { type: 'button', class: 'bv-icon bv-page-back rd-press', 'aria-label': 'Back', onclick: () => leave() }, [icon('chevron-left', { size: 16 })]), toolsSlot]),
    h('div', { class: 'bv-make-col' }, [h('div', { class: 'bv-make-who' }, [faceHost, namePill]), body]));
  paint(); paintTools();
  if (start.gallery) openGallery();
  return {
    dispose() { disposed = true; stopDictate(); closeGallery?.(); unguard(); unhost(); },
    isDirty: () => dirty,
  };
}
